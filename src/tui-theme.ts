import { initTheme } from "@earendil-works/pi-coding-agent";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { setCapabilityOverrides } from "@earendil-works/pi-tui";

/**
 * The Theme a pi extension's TUI code gets (`ctx.ui.theme`, the `theme` argument of `custom()`,
 * widget, header and footer factories, and the global `theme` the SDK's own components read).
 *
 * A VS Code light or dark color theme gets pi's own `light` or `dark` theme, built for truecolor, so
 * pi's components draw their emphasis (the selected item, an error line). A high contrast theme gets
 * no color at all: the identity stub below, which returns the text it is given. Until the host has
 * said which kind is active the stub is used too.
 */

export type UiThemeKind = "light" | "dark" | "high-contrast";

/** The kind for a VS Code `ColorThemeKind` (Light = 1, Dark = 2, HighContrast = 3, HighContrastLight = 4). */
export function uiThemeKindForVscode(kind: number): UiThemeKind {
  if (kind === 1) return "light";
  if (kind === 2) return "dark";
  return "high-contrast";
}

/**
 * Stub Theme: all styling methods are identity functions (no ANSI output).
 * Component factories see plain text in the WebView environment.
 */
export function createStubTheme(): unknown {
  return new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "name") return "pi-studio-stub";
        if (prop === "sourcePath") return undefined;
        if (prop === "getColorMode") return () => "none";
        if (prop === "getFgAnsi" || prop === "getBgAnsi") return () => "";
        if (prop === "getThinkingBorderColor" || prop === "getBashModeBorderColor") {
          return () => (s: string) => s;
        }
        // Styling methods: return the last string argument (identity)
        return (...args: unknown[]) => {
          for (let i = args.length - 1; i >= 0; i--) {
            if (typeof args[i] === "string") return args[i];
          }
          return "";
        };
      },
    },
  );
}

const GLOBAL_THEME_KEYS = [
  Symbol.for("@earendil-works/pi-coding-agent:theme"),
  Symbol.for("@mariozechner/pi-coding-agent:theme"),
] as const;

/** Run `run` and put the SDK's global theme slots back as they were. */
function keepingGlobalTheme<T>(run: () => T): T {
  const scope = globalThis as Record<symbol, unknown>;
  const saved = GLOBAL_THEME_KEYS.map(
    (key) => [key, Object.hasOwn(scope, key), scope[key]] as const,
  );
  try {
    return run();
  } finally {
    for (const [key, had, value] of saved) {
      if (had) scope[key] = value;
      else delete scope[key];
    }
  }
}

function isTheme(value: unknown, name: string): value is Theme {
  const candidate = value as { name?: unknown; fg?: unknown } | null | undefined;
  return typeof candidate?.fg === "function" && candidate.name === name;
}

/**
 * pi's built-in theme `name`, built by the SDK's own `initTheme` (the only public way to get one;
 * the themes are read from the theme JSON files shipped next to the bundle). `initTheme` falls back
 * to the system theme when it fails, so the result is checked by name. It writes the SDK's global
 * theme and remembers `name` as the current theme (which HTML export reads), so both are put back:
 * the global slots as they were, the current theme as the default `initTheme()` leaves it.
 * Truecolor is asked for, since the extension host has no terminal to detect it from (off Windows,
 * pi-tui would take 256 colors).
 */
function buildPiTheme(name: "dark" | "light"): Theme | undefined {
  try {
    setCapabilityOverrides({ trueColor: true });
    return keepingGlobalTheme(() => {
      try {
        initTheme(name);
        const built = (globalThis as Record<symbol, unknown>)[GLOBAL_THEME_KEYS[0]];
        return isTheme(built, name) ? built : undefined;
      } finally {
        initTheme();
      }
    });
  } catch {
    return undefined;
  }
}

let currentKind: UiThemeKind | undefined;
const piThemes = new Map<"dark" | "light", Theme | null>();
const recolorMaps = new Map<"dark" | "light", ReadonlyMap<string, string>>();
const stubTheme = createStubTheme();
const listeners = new Set<() => void>();

function piTheme(name: "dark" | "light"): Theme | undefined {
  let built = piThemes.get(name);
  if (built === undefined) {
    built = buildPiTheme(name) ?? null;
    piThemes.set(name, built);
  }
  return built ?? undefined;
}

function currentTheme(): object {
  if (currentKind === "dark" || currentKind === "light") {
    const built = piTheme(currentKind);
    if (built) return built;
  }
  return stubTheme as object;
}

/** A truecolor foreground or background sequence, the form pi's themes draw with in truecolor. */
// oxlint-disable-next-line no-control-regex -- the sequence starts with ESC
const COLOR_SEQUENCE = /\x1b\[(?:38|48);2;\d+;\d+;\d+m/g;

/**
 * The color sequence of each of `theme`'s tokens: the first truecolor sequence of `getFgAnsi()` for
 * a foreground token and of `getBgAnsi()` for a background one. The tokens are the keys of
 * `theme.colors`; each of the two methods throws for a token of the other slot. A token whose
 * sequence has no truecolor color (one set to the terminal's default) is left out.
 */
export function tokenColorSequences(
  theme: Pick<Theme, "colors" | "getFgAnsi" | "getBgAnsi">,
): Map<string, string> {
  const sequences = new Map<string, string>();
  for (const token of Object.keys(theme.colors)) {
    let ansi: string;
    try {
      ansi = theme.getFgAnsi(token as Parameters<Theme["getFgAnsi"]>[0]);
    } catch {
      try {
        ansi = theme.getBgAnsi(token as Parameters<Theme["getBgAnsi"]>[0]);
      } catch {
        continue;
      }
    }
    const color = ansi.match(new RegExp(COLOR_SEQUENCE.source))?.[0];
    if (color) sequences.set(token, color);
  }
  return sequences;
}

export interface RecolorTable {
  /** Color sequence of the other theme → the sequence of the same token in the current theme. */
  map: Map<string, string>;
  /** Sequences of the other theme left out because their tokens go to different current colors. */
  ambiguous: string[];
}

/**
 * How to bring colors of the theme `from` into the theme `to`, given each theme's token sequences.
 * A sequence `to` itself draws is never rewritten, so text already in the current theme's colors
 * stays as it is. A sequence that several tokens of `from` share is rewritten only when all those
 * tokens have the same sequence in `to`; otherwise it is left out (only that sequence; the rest of
 * the table stays). So is one whose token `to` draws with no truecolor color.
 */
export function buildRecolorTable(
  from: ReadonlyMap<string, string>,
  to: ReadonlyMap<string, string>,
): RecolorTable {
  const current = new Set(to.values());
  const targets = new Map<string, Set<string | undefined>>();
  for (const [token, sequence] of from) {
    if (current.has(sequence)) continue;
    let set = targets.get(sequence);
    if (!set) {
      set = new Set();
      targets.set(sequence, set);
    }
    set.add(to.get(token));
  }
  const map = new Map<string, string>();
  const ambiguous: string[] = [];
  for (const [sequence, set] of targets) {
    const [target] = set;
    if (set.size === 1 && target !== undefined) map.set(sequence, target);
    else if (set.size > 1) ambiguous.push(sequence);
  }
  return { map, ambiguous };
}

function recolorMap(kind: "dark" | "light"): ReadonlyMap<string, string> {
  let map = recolorMaps.get(kind);
  if (!map) {
    const to = piTheme(kind);
    const from = piTheme(kind === "dark" ? "light" : "dark");
    map =
      to && from
        ? buildRecolorTable(tokenColorSequences(from), tokenColorSequences(to)).map
        : new Map<string, string>();
    recolorMaps.set(kind, map);
  }
  return map;
}

/**
 * `line` with the colors of pi's other built-in theme (dark when light is current, light when dark
 * is) changed to the current theme's color for the same token. A component may color text when it
 * builds it and keep that string, which a theme change cannot rebuild; this keeps no state, so it
 * gives the same result for each draw, and whichever theme the text was colored in. Colors the
 * current theme draws, colors from neither theme, and sequences other than a lone truecolor color
 * are left as they are. Nothing changes when no pi theme is current (high contrast, or before the
 * host has said).
 */
export function adaptToCurrentTheme(line: string): string {
  if (currentKind !== "dark" && currentKind !== "light") return line;
  if (!line.includes("\x1b[")) return line;
  const map = recolorMap(currentKind);
  if (map.size === 0) return line;
  return line.replace(COLOR_SEQUENCE, (sequence) => map.get(sequence) ?? sequence);
}

/**
 * The theme to hand out. It forwards to whichever theme is current when a method is called, so a
 * component that kept it from its factory follows a change of the VS Code color theme.
 */
export const uiTheme: Theme = new Proxy({} as Theme, {
  get(_target, prop) {
    const current = currentTheme();
    const value = Reflect.get(current, prop);
    return typeof value === "function" ? value.bind(current) : value;
  },
});

export function getUiThemeKind(): UiThemeKind | undefined {
  return currentKind;
}

/** Say which kind of VS Code color theme is active; listeners run when the kind changes. */
export function setUiThemeKind(kind: UiThemeKind | undefined): void {
  if (kind === currentKind) return;
  currentKind = kind;
  for (const listener of [...listeners]) listener();
}

/** Call `listener` after the kind changes. Returns the function that removes it. */
export function onUiThemeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
