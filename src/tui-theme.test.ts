import {
  getTerminalColorMode,
  resetCapabilitiesCache,
  setCapabilityOverrides,
} from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";

const ESC = String.fromCharCode(27);
const SLOT = Symbol.for("@earendil-works/pi-coding-agent:theme");

async function freshModule() {
  vi.resetModules();
  return await import("./tui-theme.ts");
}

describe("uiThemeKindForVscode", { timeout: 30_000 }, () => {
  it("maps light and dark, and every other kind (the high contrast ones) to high contrast", async () => {
    const { uiThemeKindForVscode } = await freshModule();
    expect(uiThemeKindForVscode(1)).toBe("light");
    expect(uiThemeKindForVscode(2)).toBe("dark");
    expect(uiThemeKindForVscode(3)).toBe("high-contrast");
    expect(uiThemeKindForVscode(4)).toBe("high-contrast");
  });
});

describe("uiTheme", () => {
  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[SLOT];
  });

  it("is the identity stub until the host says which VS Code color theme is active", async () => {
    const { uiTheme } = await freshModule();
    expect(uiTheme.name).toBe("pi-studio-stub");
    expect(uiTheme.fg("accent", "text")).toBe("text");
    expect(uiTheme.getColorMode()).toBe("none");
  });

  it("is pi's dark theme in a dark VS Code theme, with colors as truecolor", async () => {
    const { uiTheme, setUiThemeKind } = await freshModule();
    setUiThemeKind("dark");
    expect(uiTheme.name).toBe("dark");
    expect(uiTheme.getColorMode()).toBe("truecolor");
    const styled = uiTheme.fg("accent", "text");
    expect(styled.startsWith(`${ESC}[38;2;`)).toBe(true);
    expect(styled.endsWith(`text${ESC}[39m`)).toBe(true);
    expect(uiTheme.bg("selectedBg", "text").startsWith(`${ESC}[48;2;`)).toBe(true);
  });

  it("is pi's light theme in a light VS Code theme, and differs from the dark one", async () => {
    const { uiTheme, setUiThemeKind } = await freshModule();
    setUiThemeKind("dark");
    const dark = uiTheme.fg("accent", "text");
    setUiThemeKind("light");
    expect(uiTheme.name).toBe("light");
    expect(uiTheme.fg("accent", "text")).not.toBe(dark);
  });

  it("draws no color in a high contrast VS Code theme", async () => {
    const { uiTheme, setUiThemeKind } = await freshModule();
    setUiThemeKind("high-contrast");
    expect(uiTheme.fg("accent", "text")).toBe("text");
    expect(uiTheme.bg("selectedBg", "text")).toBe("text");
    expect(uiTheme.name).toBe("pi-studio-stub");
  });

  it("follows a change of kind through the same object a component kept", async () => {
    const { uiTheme, setUiThemeKind } = await freshModule();
    const kept = uiTheme;
    setUiThemeKind("dark");
    const colored = kept.fg("accent", "text");
    setUiThemeKind("high-contrast");
    const plain = kept.fg("accent", "text");
    setUiThemeKind("dark");
    expect(colored).not.toBe(plain);
    expect(plain).toBe("text");
    expect(kept.fg("accent", "text")).toBe(colored);
  });

  it("asks for truecolor whatever pi-tui detected", async () => {
    const before = process.env.PI_TRUE_COLOR;
    process.env.PI_TRUE_COLOR = "0";
    try {
      setCapabilityOverrides({});
      resetCapabilitiesCache();
      expect(getTerminalColorMode(), "pi-tui is made to detect 256 colors").toBe("256color");
      const { uiTheme, setUiThemeKind } = await freshModule();
      setUiThemeKind("light");
      expect(uiTheme.getColorMode()).toBe("truecolor");
    } finally {
      if (before === undefined) delete process.env.PI_TRUE_COLOR;
      else process.env.PI_TRUE_COLOR = before;
      setCapabilityOverrides({});
      resetCapabilitiesCache();
    }
  });

  it("leaves the SDK's global theme slot as it found it", async () => {
    const scope = globalThis as Record<symbol, unknown>;
    const marker = { name: "marker" };
    scope[SLOT] = marker;
    const { uiTheme, setUiThemeKind } = await freshModule();
    setUiThemeKind("dark");
    expect(uiTheme.name).toBe("dark");
    expect(scope[SLOT]).toBe(marker);
  });

  it("does not create the SDK's global theme slot when there was none", async () => {
    const scope = globalThis as Record<symbol, unknown>;
    delete scope[SLOT];
    const { uiTheme, setUiThemeKind } = await freshModule();
    setUiThemeKind("light");
    expect(uiTheme.name).toBe("light");
    expect(Object.hasOwn(scope, SLOT)).toBe(false);
  });
});

describe("setUiThemeKind", () => {
  it("tells listeners about a change, not about a repeat, and stops after unsubscribe", async () => {
    const { setUiThemeKind, onUiThemeChange, getUiThemeKind } = await freshModule();
    const listener = vi.fn();
    const off = onUiThemeChange(listener);

    setUiThemeKind("dark");
    setUiThemeKind("dark");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getUiThemeKind()).toBe("dark");

    setUiThemeKind("light");
    expect(listener).toHaveBeenCalledTimes(2);

    off();
    setUiThemeKind("high-contrast");
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("buildRecolorTable", () => {
  const seq = (n: number) => `${ESC}[38;2;${n};${n};${n}m`;

  it("maps a color of the other theme to the same token's color in the current one", async () => {
    const { buildRecolorTable } = await freshModule();
    const table = buildRecolorTable(
      new Map([
        ["accent", seq(1)],
        ["muted", seq(2)],
      ]),
      new Map([
        ["accent", seq(11)],
        ["muted", seq(12)],
      ]),
    );
    expect([...table.map]).toEqual([
      [seq(1), seq(11)],
      [seq(2), seq(12)],
    ]);
    expect(table.ambiguous).toEqual([]);
  });

  it("maps a color several tokens share when they all go to one color", async () => {
    const { buildRecolorTable } = await freshModule();
    const table = buildRecolorTable(
      new Map([
        ["border", seq(1)],
        ["mdHr", seq(1)],
      ]),
      new Map([
        ["border", seq(11)],
        ["mdHr", seq(11)],
      ]),
    );
    expect([...table.map]).toEqual([[seq(1), seq(11)]]);
  });

  it("leaves out only a shared color whose tokens go to different colors", async () => {
    const { buildRecolorTable } = await freshModule();
    const table = buildRecolorTable(
      new Map([
        ["border", seq(1)],
        ["mdHr", seq(1)],
        ["accent", seq(2)],
      ]),
      new Map([
        ["border", seq(11)],
        ["mdHr", seq(12)],
        ["accent", seq(13)],
      ]),
    );
    expect([...table.map]).toEqual([[seq(2), seq(13)]]);
    expect(table.ambiguous).toEqual([seq(1)]);
  });

  it("never rewrites a color the current theme draws, even for another token", async () => {
    const { buildRecolorTable } = await freshModule();
    const table = buildRecolorTable(
      new Map([
        ["thinkingText", seq(5)],
        ["accent", seq(2)],
      ]),
      new Map([
        ["thinkingText", seq(15)],
        ["scrollbarThumb", seq(5)],
        ["accent", seq(12)],
      ]),
    );
    expect(table.map.has(seq(5))).toBe(false);
    expect([...table.map]).toEqual([[seq(2), seq(12)]]);
  });

  it("leaves out a color whose token the current theme draws with no truecolor color", async () => {
    const { buildRecolorTable } = await freshModule();
    const table = buildRecolorTable(new Map([["text", seq(1)]]), new Map());
    expect(table.map.size).toBe(0);
    expect(table.ambiguous).toEqual([]);
  });
});

describe("pi's built-in dark and light themes", () => {
  const ansiOf = (
    theme: { getFgAnsi(t: never): string; getBgAnsi(t: never): string },
    t: string,
  ) => {
    try {
      return theme.getFgAnsi(t as never);
    } catch {
      return theme.getBgAnsi(t as never);
    }
  };

  async function palettes() {
    const mod = await freshModule();
    const read = (kind: "dark" | "light") => {
      mod.setUiThemeKind(kind);
      const tokens = Object.keys(mod.uiTheme.colors);
      return {
        tokens,
        ansi: new Map(tokens.map((t) => [t, ansiOf(mod.uiTheme as never, t)])),
        sequences: mod.tokenColorSequences(mod.uiTheme),
      };
    };
    return { mod, dark: read("dark"), light: read("light") };
  }

  it("start every token with a truecolor color, in both themes", async () => {
    const { dark, light } = await palettes();
    expect(dark.tokens).toHaveLength(56);
    expect([...light.tokens].sort()).toEqual([...dark.tokens].sort());
    for (const palette of [dark, light]) {
      expect(palette.sequences.size).toBe(palette.tokens.length);
      for (const token of palette.tokens) {
        expect(palette.ansi.get(token)!.startsWith(palette.sequences.get(token)!), token).toBe(
          true,
        );
      }
    }
  });

  it("have no color whose tokens go to different colors in the other theme, either way", async () => {
    const { mod, dark, light } = await palettes();
    expect(new Set(dark.sequences.values()).size).toBe(30);
    expect(new Set(light.sequences.values()).size).toBe(30);
    expect(mod.buildRecolorTable(dark.sequences, light.sequences).ambiguous).toEqual([]);
    expect(mod.buildRecolorTable(light.sequences, dark.sequences).ambiguous).toEqual([]);
  });

  it("make no token faint in one theme and not in the other", async () => {
    const { dark, light } = await palettes();
    const faint = (ansi: string | undefined) => ansi!.includes(`${ESC}[2m`);
    const differing = dark.tokens.filter(
      (t) => faint(dark.ansi.get(t)) !== faint(light.ansi.get(t)),
    );
    expect(differing).toEqual([]);
  });
});

describe("adaptToCurrentTheme", () => {
  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[SLOT];
  });

  async function withBoth() {
    const mod = await freshModule();
    mod.setUiThemeKind("dark");
    const dark = {
      accent: mod.uiTheme.fg("accent", "x"),
      selected: mod.uiTheme.bg("selectedBg", "x"),
    };
    mod.setUiThemeKind("light");
    const light = {
      accent: mod.uiTheme.fg("accent", "x"),
      selected: mod.uiTheme.bg("selectedBg", "x"),
    };
    return { mod, dark, light };
  }

  it("turns the dark theme's colors into the light theme's while light is current, and back", async () => {
    const { mod, dark, light } = await withBoth();
    expect(mod.adaptToCurrentTheme(dark.accent + dark.selected)).toBe(
      light.accent + light.selected,
    );
    mod.setUiThemeKind("dark");
    expect(mod.adaptToCurrentTheme(light.accent + light.selected)).toBe(
      dark.accent + dark.selected,
    );
  });

  it("leaves the current theme's colors alone in a line that mixes both, and gives the same line again", async () => {
    const { mod, dark, light } = await withBoth();
    const once = mod.adaptToCurrentTheme(`${light.accent} ${dark.accent}`);
    expect(once).toBe(`${light.accent} ${light.accent}`);
    expect(mod.adaptToCurrentTheme(once)).toBe(once);
  });

  it("leaves a color from neither theme and a color combined with another attribute alone", async () => {
    const { mod, dark } = await withBoth();
    const other = `${ESC}[38;2;1;2;3mx${ESC}[39m`;
    const darkColor = dark.accent.slice(0, dark.accent.indexOf("m") + 1);
    const combined = `${ESC}[1;${darkColor.slice(2)}x`;
    expect(mod.adaptToCurrentTheme(other)).toBe(other);
    expect(mod.adaptToCurrentTheme(combined)).toBe(combined);
  });

  it("changes nothing in a high contrast theme or before the host has said", async () => {
    const { mod, dark } = await withBoth();
    mod.setUiThemeKind("high-contrast");
    expect(mod.adaptToCurrentTheme(dark.accent)).toBe(dark.accent);
    mod.setUiThemeKind(undefined);
    expect(mod.adaptToCurrentTheme(dark.accent)).toBe(dark.accent);
  });
});
