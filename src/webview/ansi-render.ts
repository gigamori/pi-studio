import { openableExternalUrl } from "./external-url.ts";
import { parseAnsiRuns, type AnsiColor, type StyledRun } from "./ansi-strip.ts";

/**
 * Show TUI-rendered text (pi-tui `Component.render()` output) as DOM: SGR colors and attributes
 * become inline styles on spans. Built from text nodes and elements only, so a line's content is
 * never read as markup.
 */

export interface AnsiRenderOptions {
  /**
   * Draw no foreground or background color and no dimming: the text keeps its attributes. Left
   * unset, this follows the VS Code color theme: no color in a high contrast theme.
   */
  noColor?: boolean;
  /**
   * Draw reverse video (default true). A region that only displays text leaves it out: a reversed
   * cell there would read as a cursor, and nothing in it takes input.
   */
  reverse?: boolean;
}

/**
 * VS Code's terminal colors for the 16 ANSI colors, so the text follows the color theme.
 * The fallback is VS Code's own default (Dark+) for the id, for a host that sets no such variable.
 */
const ANSI_16: readonly (readonly [string, string])[] = [
  ["ansiBlack", "#000000"],
  ["ansiRed", "#cd3131"],
  ["ansiGreen", "#0dbc79"],
  ["ansiYellow", "#e5e510"],
  ["ansiBlue", "#2472c8"],
  ["ansiMagenta", "#bc3fbc"],
  ["ansiCyan", "#11a8cd"],
  ["ansiWhite", "#e5e5e5"],
  ["ansiBrightBlack", "#666666"],
  ["ansiBrightRed", "#f14c4c"],
  ["ansiBrightGreen", "#23d18b"],
  ["ansiBrightYellow", "#f5f543"],
  ["ansiBrightBlue", "#3b8eea"],
  ["ansiBrightMagenta", "#d670d6"],
  ["ansiBrightCyan", "#29b8db"],
  ["ansiBrightWhite", "#e5e5e5"],
];

/** Component levels of the xterm 6x6x6 color cube (palette 16 to 231). */
const CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;

/** The CSS color for `color`: a terminal variable for palette 0 to 15, `rgb()` for the rest. */
export function ansiColorCss(color: AnsiColor): string {
  if (color.kind === "rgb") return `rgb(${color.r},${color.g},${color.b})`;
  const index = color.index;
  const named = ANSI_16[index];
  if (named) return `var(--vscode-terminal-${named[0]}, ${named[1]})`;
  if (index >= 232) {
    const level = 8 + 10 * (index - 232);
    return `rgb(${level},${level},${level})`;
  }
  const cube = index - 16;
  const r = CUBE_LEVELS[Math.floor(cube / 36) % 6] ?? 0;
  const g = CUBE_LEVELS[Math.floor(cube / 6) % 6] ?? 0;
  const b = CUBE_LEVELS[cube % 6] ?? 0;
  return `rgb(${r},${g},${b})`;
}

/** The colors a reversed run swaps: the overlay card's text and background. */
const CARD_FOREGROUND = "var(--foreground, oklch(0.9 0 0))";
const CARD_BACKGROUND = "var(--card, oklch(0.15 0 0))";

/**
 * The inline style of a run, or "" for plain text. A pi-tui `Input` draws its cursor as one
 * reversed cell, so a reversed run swaps the card's text and background colors (`currentColor`
 * would not do, since on the span itself it is the span's own color); a reversed run that also
 * has colors swaps those instead.
 */
export function runStyle(run: StyledRun, options: AnsiRenderOptions = {}): string {
  const { noColor = false } = options;
  const fg = noColor ? undefined : run.fg;
  const bg = noColor ? undefined : run.bg;
  const declarations: string[] = [];
  if (run.reverse) {
    declarations.push(`color:${bg ? ansiColorCss(bg) : CARD_BACKGROUND}`);
    declarations.push(`background-color:${fg ? ansiColorCss(fg) : CARD_FOREGROUND}`);
  } else {
    if (fg) declarations.push(`color:${ansiColorCss(fg)}`);
    if (bg) declarations.push(`background-color:${ansiColorCss(bg)}`);
  }
  if (run.bold) declarations.push("font-weight:bold");
  if (run.italic) declarations.push("font-style:italic");
  const decorations = [run.underline ? "underline" : "", run.strike ? "line-through" : ""].filter(
    Boolean,
  );
  if (decorations.length > 0) declarations.push(`text-decoration:${decorations.join(" ")}`);
  if (run.dim && !noColor) declarations.push("opacity:0.6");
  return declarations.length > 0 ? `${declarations.join(";")};` : "";
}

/**
 * Whether VS Code shows the WebView in a high contrast theme. It marks the WebView's `<body>` with
 * the class `vscode-high-contrast` (also `vscode-high-contrast-light` for the light one) and a
 * `data-vscode-theme-kind` attribute of the same name. A high contrast theme sets its own colors to
 * keep the text readable, so extension output is not colored on top of them.
 */
export function isHighContrast(doc: Document = document): boolean {
  const body = doc.body;
  if (!body) return false;
  const kind = body.getAttribute("data-vscode-theme-kind");
  return (
    body.classList.contains("vscode-high-contrast") ||
    body.classList.contains("vscode-high-contrast-light") ||
    kind === "vscode-high-contrast" ||
    kind === "vscode-high-contrast-light"
  );
}

/**
 * The nodes that show `text`: text nodes for plain runs, spans for the others, and an `a` for the
 * text of an OSC 8 hyperlink to an http or https URL. The `a` has no `href` (the WebView may not
 * navigate): it carries the target in `data-href`, which the click handler of
 * `installExternalLinkClick()` hands to the host, and in `title`, so the user sees where it goes.
 * A hyperlink to anything else is shown as its text.
 */
export function ansiNodes(text: string, options: AnsiRenderOptions = {}): Node[] {
  const { reverse = true, noColor = isHighContrast() } = options;
  const drawing = { ...options, noColor };
  return parseAnsiRuns(text).map((parsed) => {
    const run = reverse ? parsed : { ...parsed, reverse: false };
    const target = openableExternalUrl(run.href);
    const style = runStyle(target === undefined ? run : { ...run, underline: true }, drawing);
    if (style === "" && !run.reverse && target === undefined) {
      return document.createTextNode(run.text);
    }
    const el = document.createElement(target === undefined ? "span" : "a");
    const classes = [run.reverse ? "ansi-reverse" : "", target === undefined ? "" : "ansi-link"];
    el.className = classes.filter(Boolean).join(" ");
    if (target !== undefined) {
      el.setAttribute("data-href", target);
      el.setAttribute("title", target);
      el.setAttribute("role", "link");
    }
    el.style.cssText = target === undefined ? style : `${style}cursor:pointer;`;
    el.textContent = run.text;
    return el;
  });
}

/** Replace the children of `el` with `text`, shown as `ansiNodes()` builds it. */
export function renderAnsi(el: HTMLElement, text: string, options: AnsiRenderOptions = {}): void {
  el.replaceChildren(...ansiNodes(text, options));
}
