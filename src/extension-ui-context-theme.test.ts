import { Container, Text } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const showInformationMessage = vi.fn();
const showWarningMessage = vi.fn();
const showErrorMessage = vi.fn();

vi.mock("vscode", () => ({
  window: { showInformationMessage, showWarningMessage, showErrorMessage },
  env: { clipboard: { writeText: vi.fn() } },
}));

await import("./vscode-platform.ts");
const { createExtensionUIContext } = await import("./extension-ui-context.ts");
const { setUiThemeKind, uiTheme } = await import("./tui-theme.ts");

const ESC = String.fromCharCode(27);

interface Recorded {
  posted: any[];
  titles: string[];
  confirms: string[];
  inputs: { message: string; placeholder?: string }[];
  editors: string[];
  selects: { title: string; items: { id: string; label: string }[] }[];
}

function makeBridge() {
  const state: Recorded = {
    posted: [],
    titles: [],
    confirms: [],
    inputs: [],
    editors: [],
    selects: [],
  };
  const bridge = {
    confirmViaWebView: vi.fn(async (message: string) => {
      state.confirms.push(message);
      return null;
    }),
    inputViaWebView: vi.fn(async (message: string, placeholder?: string) => {
      state.inputs.push({ message, placeholder });
      return null;
    }),
    editorViaWebView: vi.fn(async (message: string) => {
      state.editors.push(message);
      return null;
    }),
    selectViaWebView: vi.fn(
      async (_id: string, title: string, items: { id: string; label: string }[]) => {
        state.selects.push({ title, items });
        return null;
      },
    ),
    postEvent: vi.fn((message: unknown) => {
      state.posted.push(message);
    }),
    setWebViewTitle: vi.fn((title: string) => {
      state.titles.push(title);
    }),
  };
  return { bridge, state };
}

const component = (render: () => string[]) => ({ render, invalidate: () => {} });

describe("an extension's theme in the UI context", () => {
  beforeEach(() => {
    setUiThemeKind("dark");
  });

  afterEach(() => {
    setUiThemeKind(undefined);
    vi.clearAllMocks();
  });

  it("is the object the factories are given and the global theme is read through", () => {
    const { bridge } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    let given: unknown;
    ctx.setWidget("w", ((_tui: unknown, theme: unknown) => {
      given = theme;
      return component(() => ["row"]);
    }) as unknown as string[]);
    expect(ctx.theme).toBe(uiTheme);
    expect(given).toBe(uiTheme);
  });

  it("colors what an overlay's component draws with it", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    void ctx.custom(((_tui: unknown, theme: typeof uiTheme) =>
      component(() => [theme.fg("accent", "hello")])) as never);
    return vi.waitFor(() => {
      const open = state.posted.find((m) => m.kind === "ext_custom_open");
      expect(open.lines[0].startsWith(`${ESC}[38;2;`)).toBe(true);
      expect(open.lines[0]).toContain("hello");
    });
  });

  it("draws an overlay again with the colors of a new VS Code theme", async () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    void ctx.custom(((_tui: unknown, theme: typeof uiTheme) =>
      component(() => [theme.fg("accent", "hello")])) as never);
    await vi.waitFor(() =>
      expect(state.posted.some((m) => m.kind === "ext_custom_open")).toBe(true),
    );
    const first = state.posted.find((m) => m.kind === "ext_custom_open").lines[0];

    setUiThemeKind("light");

    const updates = state.posted.filter((m) => m.kind === "ext_custom_update");
    expect(updates).toHaveLength(1);
    expect(updates[0].lines[0]).toContain("hello");
    expect(updates[0].lines[0]).not.toBe(first);
  });

  it("has every component drop what it cached before it is drawn again with a new theme", async () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    const background = (text: string) => uiTheme.bg("selectedBg", text);
    void ctx.custom(
      ((_tui: unknown, _theme: typeof uiTheme) => new Text("hello", 1, 0, background)) as never,
    );
    ctx.setWidget(
      "w",
      ((_tui: unknown, _theme: typeof uiTheme) =>
        new Text("widget", 1, 0, background)) as unknown as string[],
    );
    await vi.waitFor(() =>
      expect(state.posted.some((m) => m.kind === "ext_custom_open")).toBe(true),
    );
    const opened = state.posted.find((m) => m.kind === "ext_custom_open").lines[0];
    const widget = state.posted.find((m) => m.kind === "ext_widget").lines[0];
    expect(opened.startsWith(`${ESC}[48;2;`), "the first draw carries the theme's background").toBe(
      true,
    );

    setUiThemeKind("light");

    const update = state.posted.filter((m) => m.kind === "ext_custom_update").at(-1);
    const widgetAfter = state.posted.filter((m) => m.kind === "ext_widget").at(-1);
    expect(update.lines[0], "a Text keeps its lines until invalidate() is called").not.toBe(opened);
    expect(widgetAfter.lines[0]).not.toBe(widget);
  });

  it("calls invalidate before the draw, not after", async () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    const order: string[] = [];
    void ctx.custom((() => ({
      render: () => {
        order.push("render");
        return ["row"];
      },
      invalidate: () => {
        order.push("invalidate");
      },
    })) as never);
    await vi.waitFor(() =>
      expect(state.posted.some((m) => m.kind === "ext_custom_open")).toBe(true),
    );
    order.length = 0;

    setUiThemeKind("light");

    expect(order.indexOf("invalidate")).toBe(0);
    expect(order.filter((step) => step === "invalidate")).toHaveLength(1);
    expect(order.length).toBeGreaterThan(1);
  });

  it("keeps drawing the other components when one cannot be invalidated", async () => {
    const { bridge, state } = makeBridge();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = createExtensionUIContext(bridge as never);
    ctx.setWidget("broken", (() => ({
      render: () => ["broken"],
      invalidate: () => {
        throw new Error("invalidate failed");
      },
    })) as unknown as string[]);
    ctx.setWidget("missing", (() => ({ render: () => ["missing"] })) as unknown as string[]);
    ctx.setWidget("plain", (() => component(() => ["plain"])) as unknown as string[]);
    state.posted.length = 0;

    setUiThemeKind("light");

    expect(state.posted.map((m) => [m.key, m.lines])).toEqual([
      ["broken", ["broken"]],
      ["missing", ["missing"]],
      ["plain", ["plain"]],
    ]);
    warn.mockRestore();
  });

  it("recolors text a component colored when it built it, which invalidate does not rebuild", async () => {
    const menuFactory = (_tui: unknown, theme: typeof uiTheme) => {
      const menu = new Container();
      menu.addChild(new Text(theme.fg("accent", "baked heading"), 1, 0));
      menu.addChild(new Text(theme.bg("selectedBg", "baked selection"), 1, 0));
      menu.addChild(new Text(theme.fg("dim", "baked hint that wraps ".repeat(8)), 1, 0));
      menu.addChild({ render: () => [theme.fg("accent", "live row")], invalidate: () => {} });
      return menu;
    };
    const openedIn = async (kind: "dark" | "light") => {
      setUiThemeKind(kind);
      const fresh = makeBridge();
      const freshCtx = createExtensionUIContext(fresh.bridge as never);
      void freshCtx.custom(menuFactory as never);
      await vi.waitFor(() =>
        expect(fresh.state.posted.some((m) => m.kind === "ext_custom_open")).toBe(true),
      );
      freshCtx.dispose();
      return fresh.state.posted.find((m) => m.kind === "ext_custom_open").lines as string[];
    };
    const openedLight = await openedIn("light");
    const openedDark = await openedIn("dark");
    setUiThemeKind("light");
    const lightAccent = uiTheme.getFgAnsi("accent");
    const lightSelected = uiTheme.getBgAnsi("selectedBg");
    setUiThemeKind("dark");
    expect(openedDark.length, "the hint wraps onto more than one line").toBeGreaterThan(4);

    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    void ctx.custom(menuFactory as never);
    await vi.waitFor(() =>
      expect(state.posted.some((m) => m.kind === "ext_custom_open")).toBe(true),
    );
    expect(state.posted.find((m) => m.kind === "ext_custom_open").lines).toEqual(openedDark);

    setUiThemeKind("light");

    const toLight = state.posted.filter((m) => m.kind === "ext_custom_update").at(-1).lines;
    expect(toLight[0], "the heading colored at construction").toContain(lightAccent);
    expect(toLight[1], "the background colored at construction").toContain(lightSelected);
    expect(toLight, "every line as the menu draws when it is opened in the new theme").toEqual(
      openedLight,
    );

    setUiThemeKind("dark");

    const backToDark = state.posted.filter((m) => m.kind === "ext_custom_update").at(-1).lines;
    expect(backToDark, "every line as the menu draws when it is opened in dark").toEqual(
      openedDark,
    );
    ctx.dispose();
  });

  it("draws widgets, headers and footers again with a new VS Code theme", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    ctx.setWidget("w", ((_tui: unknown, theme: typeof uiTheme) =>
      component(() => [theme.fg("accent", "widget")])) as unknown as string[]);
    ctx.setHeader(((_tui: unknown, theme: typeof uiTheme) =>
      component(() => [theme.fg("accent", "header")])) as never);
    ctx.setFooter(((_tui: unknown, theme: typeof uiTheme) =>
      component(() => [theme.fg("accent", "footer")])) as never);
    state.posted.length = 0;

    setUiThemeKind("high-contrast");

    expect(state.posted.map((m) => [m.kind, m.lines])).toEqual([
      ["ext_footer", ["footer"]],
      ["ext_header", ["header"]],
      ["ext_widget", ["widget"]],
    ]);
  });

  it("stops drawing again for a theme change once the context is disposed", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    ctx.setHeader(((_tui: unknown, theme: typeof uiTheme) =>
      component(() => [theme.fg("accent", "header")])) as never);
    ctx.dispose();
    state.posted.length = 0;

    setUiThemeKind("light");

    expect(state.posted).toEqual([]);
  });

  it("draws a widget a theme asks for with no color in a high contrast theme", () => {
    setUiThemeKind("high-contrast");
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    ctx.setWidget("w", ((_tui: unknown, theme: typeof uiTheme) =>
      component(() => [theme.fg("accent", "plain")])) as unknown as string[]);
    expect(state.posted).toEqual([{ kind: "ext_widget", key: "w", lines: ["plain"] }]);
  });
});

describe("text shown where ANSI cannot be drawn", () => {
  beforeEach(() => {
    setUiThemeKind("dark");
  });

  afterEach(() => {
    setUiThemeKind(undefined);
    vi.clearAllMocks();
  });

  const colored = (text: string) => uiTheme.fg("accent", text);

  it("has the escape sequences of a themed string removed from a status", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    expect(colored("busy").includes(ESC)).toBe(true);

    ctx.setStatus("k", colored("busy"));
    ctx.setStatus("k", undefined);

    expect(state.posted).toEqual([
      { kind: "ext_status", key: "k", text: "busy" },
      { kind: "ext_status", key: "k", text: undefined },
    ]);
  });

  it("has them removed from the working message", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    ctx.setWorkingMessage(colored("Compacting"));
    ctx.setWorkingMessage();
    expect(state.posted).toEqual([
      { kind: "ext_working_message", message: "Compacting" },
      { kind: "ext_working_message", message: undefined },
    ]);
  });

  it("has them removed from a notification of every kind", () => {
    const { bridge } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    ctx.notify(colored("info"));
    ctx.notify(colored("warn"), "warning");
    ctx.notify(colored("fail"), "error");
    expect(showInformationMessage).toHaveBeenCalledWith("info");
    expect(showWarningMessage).toHaveBeenCalledWith("warn");
    expect(showErrorMessage).toHaveBeenCalledWith("fail");
  });

  it("has them removed from the window title", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    ctx.setTitle(colored("Title"));
    expect(state.titles).toEqual(["Title"]);
  });

  it("has them removed from the text of the dialogs, and a select still answers with the option as given", async () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);

    await ctx.select(colored("Pick"), [colored("one"), "two"]);
    await ctx.confirm(colored("Sure?"), colored("really"));
    await ctx.input(colored("Name"), colored("here"));
    await ctx.editor(colored("Edit"), "keep");

    expect(state.selects[0]?.title).toBe("Pick");
    expect(state.selects[0]?.items).toEqual([
      { id: colored("one"), label: "one" },
      { id: "two", label: "two" },
    ]);
    expect(state.confirms).toEqual(["Sure?\n\nreally"]);
    expect(state.inputs).toEqual([{ message: "Name", placeholder: "here" }]);
    expect(state.editors).toEqual(["Edit"]);
  });

  it("leaves an input without a placeholder without one", async () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge as never);
    await ctx.input("Name");
    expect(state.inputs).toEqual([{ message: "Name", placeholder: undefined }]);
  });
});
