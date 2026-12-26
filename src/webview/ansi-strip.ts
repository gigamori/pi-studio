/**
 * Strip terminal control sequences (DCS / OSC / APC / CSI) from TUI-rendered text.
 *
 * Used by every WebView sink that displays `Component.render()` output from a pi extension but
 * cannot show a color: it removes every escape sequence and keeps the text. The sinks that can
 * (ExtRegion, OverlayCustom, the widgets) read the sequences with `parseAnsiRuns()` instead.
 * Left unstripped, the sequences show up as literal garbage characters in the WebView.
 *
 * APC covers the cursor marker (`\x1b_pi:c\x07`) that a focused pi-tui component writes at its
 * cursor position, and the fake cursor markers around the cell a pi-tui `Input` or `Editor` draws
 * as its cursor (see `resolveFakeCursors`).
 */
export function stripAnsiControl(text: string): string {
  // oxlint-disable no-control-regex -- intentionally stripping terminal escapes
  return text
    .replace(/\x1bP[^\x1b]*(?:\x1b\\)/g, "") // DCS sequences
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "") // OSC sequences
    .replace(/\x1b_[^\x07\x1b]*(?:\x07|\x1b\\)/g, "") // APC sequences (cursor marker)
    .replace(/\x1b\[[0-9;:?]*[ -/]*[@-~]/g, ""); // CSI (SGR color etc., incl. colon-form SGR)
  // oxlint-enable no-control-regex
}

/** A color an SGR sequence sets: an index into the 256-color palette, or an RGB triple. */
export type AnsiColor =
  | { kind: "palette"; index: number }
  | { kind: "rgb"; r: number; g: number; b: number };

/** A stretch of text that shares one set of attributes and one hyperlink target. */
export interface StyledRun {
  text: string;
  reverse: boolean;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  fg?: AnsiColor;
  bg?: AnsiColor;
  /** The target of the OSC 8 hyperlink the text is inside, as the terminal would take it. */
  href?: string;
}

interface SgrState {
  reverse: boolean;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  fg?: AnsiColor;
  bg?: AnsiColor;
}

const PLAIN: SgrState = {
  reverse: false,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  strike: false,
};

// oxlint-disable no-control-regex -- intentionally reading terminal escapes
/**
 * One escape sequence: DCS, OSC (group 1 is its payload), APC, or CSI (groups 2 to 4: parameters,
 * intermediates, final byte). A sequence that is not terminated does not match, so it stays text
 * as `stripAnsiControl` leaves it.
 */
const ANSI_TOKEN =
  /\x1bP[^\x1b]*(?:\x1b\\)|\x1b\]([^\x07\x1b]*)(?:\x07|\x1b\\)|\x1b_[^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[([0-9;:?]*)([ -/]*)([@-~])/g;
// oxlint-enable no-control-regex

// PARITY SOURCE: pi tui tui.ts (FAKE_CURSOR_START, FAKE_CURSOR_END, TuiBase.resolveFakeCursors), v1.5.2.
// pi-tui's index exports neither marker, so the literals are copied. The WebView has no hardware
// cursor, so only the branch for showHardwareCursor off is kept.
const FAKE_CURSOR_START = "\x1b_pi:fc\x07";
const FAKE_CURSOR_END = "\x1b_pi:/fc\x07";

/**
 * Turn pi-tui's fake cursor markers into reverse video, as pi-tui's TUI does before it writes a
 * line. Since pi-tui 1.2 an `Input` or `Editor` wraps the cell it draws as its cursor in these
 * zero-width APC markers instead of `ESC[7m` and `ESC[27m`, and leaves the conversion to the TUI.
 */
export function resolveFakeCursors(text: string): string {
  if (!text.includes(FAKE_CURSOR_START)) return text;
  return text.replaceAll(FAKE_CURSOR_START, "\x1b[7m").replaceAll(FAKE_CURSOR_END, "\x1b[27m");
}

/**
 * Split TUI-rendered text into runs of one style: SGR attributes (bold, dim, italic, underline,
 * strike, reverse), foreground and background colors, and the OSC 8 hyperlink the text is inside.
 *
 * The runs' text, joined, is exactly `stripAnsiControl(text)`. pi-tui's fake cursor markers are read
 * as reverse video (`resolveFakeCursors`). Every other sequence (cursor movement, the cursor marker,
 * a title) is dropped as `stripAnsiControl` does. All state ends at the end of a line, as pi-tui
 * ends it: each line a component renders is self-contained.
 */
export function parseAnsiRuns(input: string): StyledRun[] {
  const text = resolveFakeCursors(input);
  const runs: StyledRun[] = [];
  let state: SgrState = PLAIN;
  let href: string | undefined;

  const push = (value: string, style: SgrState, link: string | undefined): void => {
    if (value === "") return;
    const last = runs[runs.length - 1];
    if (last && sameStyle(last, style) && last.href === link) last.text += value;
    else runs.push({ text: value, ...style, ...(link !== undefined ? { href: link } : {}) });
  };

  const pushText = (value: string): void => {
    value.split("\n").forEach((line, index) => {
      if (index > 0) {
        push("\n", PLAIN, undefined);
        state = PLAIN;
        href = undefined;
      }
      push(line, state, href);
    });
  };

  let position = 0;
  for (const match of text.matchAll(ANSI_TOKEN)) {
    pushText(text.slice(position, match.index));
    position = match.index + match[0].length;
    const [, osc, params, intermediates, final] = match;
    if (osc !== undefined) {
      href = readHyperlink(osc, href);
    } else if (final === "m" && intermediates === "" && params !== undefined) {
      if (/^[0-9;:]*$/.test(params)) state = applySgr(state, params);
    }
  }
  pushText(text.slice(position));
  return runs;
}

function sameStyle(run: StyledRun, state: SgrState): boolean {
  return (
    run.reverse === state.reverse &&
    run.bold === state.bold &&
    run.dim === state.dim &&
    run.italic === state.italic &&
    run.underline === state.underline &&
    run.strike === state.strike &&
    sameColor(run.fg, state.fg) &&
    sameColor(run.bg, state.bg)
  );
}

function sameColor(a: AnsiColor | undefined, b: AnsiColor | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "palette" && b.kind === "palette") return a.index === b.index;
  return a.kind === "rgb" && b.kind === "rgb" && a.r === b.r && a.g === b.g && a.b === b.b;
}

/**
 * The hyperlink target after an OSC sequence with payload `payload`: `8;<params>;<uri>` opens a
 * link, an empty uri closes it, and any other OSC leaves the link as it was.
 */
function readHyperlink(payload: string, current: string | undefined): string | undefined {
  if (!payload.startsWith("8;")) return current;
  const rest = payload.slice(2);
  const split = rest.indexOf(";");
  if (split < 0) return current;
  const uri = rest.slice(split + 1);
  return uri === "" ? undefined : uri;
}

/** The state after the SGR parameters `params` (the text between `ESC[` and `m`). */
function applySgr(previous: SgrState, params: string): SgrState {
  const state: SgrState = { ...previous };
  const list = params === "" ? ["0"] : params.split(";");
  for (let i = 0; i < list.length; i++) {
    const param = list[i] ?? "";
    if (param.includes(":")) {
      applyColonSgr(state, param.split(":"));
      continue;
    }
    const code = param === "" ? 0 : Number(param);
    if (code === 38 || code === 48) {
      const mode = list[i + 1];
      let color: AnsiColor | undefined;
      if (mode === "5") {
        color = paletteColor(list[i + 2]);
        i += 2;
      } else if (mode === "2") {
        color = rgbColor(list[i + 2], list[i + 3], list[i + 4]);
        i += 4;
      }
      if (color) {
        if (code === 38) state.fg = color;
        else state.bg = color;
      }
      continue;
    }
    if (code === 58) {
      const mode = list[i + 1];
      if (mode === "5") i += 2;
      else if (mode === "2") i += 4;
      continue;
    }
    applySimpleSgr(state, code);
  }
  return state;
}

function applySimpleSgr(state: SgrState, code: number): void {
  if (code === 0) {
    state.reverse = false;
    state.bold = false;
    state.dim = false;
    state.italic = false;
    state.underline = false;
    state.strike = false;
    delete state.fg;
    delete state.bg;
  } else if (code === 1) state.bold = true;
  else if (code === 2) state.dim = true;
  else if (code === 3) state.italic = true;
  else if (code === 4) state.underline = true;
  else if (code === 7) state.reverse = true;
  else if (code === 9) state.strike = true;
  else if (code === 22) {
    state.bold = false;
    state.dim = false;
  } else if (code === 23) state.italic = false;
  else if (code === 24) state.underline = false;
  else if (code === 27) state.reverse = false;
  else if (code === 29) state.strike = false;
  else if (code >= 30 && code <= 37) state.fg = { kind: "palette", index: code - 30 };
  else if (code === 39) delete state.fg;
  else if (code >= 40 && code <= 47) state.bg = { kind: "palette", index: code - 40 };
  else if (code === 49) delete state.bg;
  else if (code >= 90 && code <= 97) state.fg = { kind: "palette", index: code - 90 + 8 };
  else if (code >= 100 && code <= 107) state.bg = { kind: "palette", index: code - 100 + 8 };
}

/**
 * A colon-form parameter (`38:2::r:g:b`, `38:5:n`, `4:3`) is self-contained: its sub-values are
 * not SGR codes, so a 7 inside a color never reads as reverse video.
 */
function applyColonSgr(state: SgrState, parts: string[]): void {
  const code = Number(parts[0]);
  if (code === 4) {
    state.underline = parts[1] !== "0";
    return;
  }
  if (code !== 38 && code !== 48) return;
  let color: AnsiColor | undefined;
  if (parts[1] === "5") color = paletteColor(parts[2]);
  else if (parts[1] === "2") {
    // The color space id between the mode and the components is optional.
    const offset = parts.length >= 6 ? 3 : 2;
    color = rgbColor(parts[offset], parts[offset + 1], parts[offset + 2]);
  }
  if (!color) return;
  if (code === 38) state.fg = color;
  else state.bg = color;
}

function byte(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d{1,3}$/.test(value)) return undefined;
  const n = Number(value);
  return n <= 255 ? n : undefined;
}

function paletteColor(value: string | undefined): AnsiColor | undefined {
  const index = byte(value);
  return index === undefined ? undefined : { kind: "palette", index };
}

function rgbColor(
  r: string | undefined,
  g: string | undefined,
  b: string | undefined,
): AnsiColor | undefined {
  const red = byte(r);
  const green = byte(g);
  const blue = byte(b);
  if (red === undefined || green === undefined || blue === undefined) return undefined;
  return { kind: "rgb", r: red, g: green, b: blue };
}

export interface AnsiRun {
  text: string;
  reverse: boolean;
}

/**
 * Split TUI-rendered text into runs by reverse video (SGR 7 on, SGR 27 or a reset off).
 *
 * The runs' text, joined, is exactly `stripAnsiControl(text)`; only the reverse-video state is
 * kept. A pi-tui `Input` draws its cursor as one reversed cell (the character under it, or a blank
 * at the end, between the fake cursor markers that `resolveFakeCursors` turns into `ESC[7m` and
 * `ESC[27m`), so showing these runs inverted shows the cursor. Every other sequence (colors,
 * hyperlinks, the cursor marker) is dropped as `stripAnsiControl` does.
 * Reverse video ends at the end of a line, as a terminal's row ends it.
 */
export function splitReverseVideo(text: string): AnsiRun[] {
  const runs: AnsiRun[] = [];
  for (const run of parseAnsiRuns(text)) {
    const last = runs[runs.length - 1];
    if (last && last.reverse === run.reverse) last.text += run.text;
    else runs.push({ text: run.text, reverse: run.reverse });
  }
  return runs;
}
