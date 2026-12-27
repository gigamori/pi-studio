import {
  CURSOR_MARKER,
  Editor,
  Input,
  matchesKey,
  parseKey,
  SelectList,
  stripTerminalSequences,
  type KeyId,
} from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const showInformationMessage = vi.fn();
const showWarningMessage = vi.fn();
const showErrorMessage = vi.fn();
const writeClipboardText = vi.fn();

vi.mock("vscode", () => ({
  window: {
    showInformationMessage,
    showWarningMessage,
    showErrorMessage,
  },
  env: { clipboard: { writeText: writeClipboardText } },
}));

vi.mock("@earendil-works/pi-coding-agent", () => ({
  Theme: class {},
}));

await import("./vscode-platform.ts");
const { createExtensionUIContext, OVERLAY_MIN_COLUMNS, withDialogLink } =
  await import("./extension-ui-context.ts");
const { splitReverseVideo } = await import("./webview/ansi-strip.ts");

interface RecordedBridge {
  confirmCalls: { message: string; buttons: string[] }[];
  inputCalls: { message: string; placeholder?: string }[];
  editorCalls: { message: string; value: string }[];
  selectCalls: { pickerId: string; title: string; items: { id: string; label: string }[] }[];
  blockedKinds: { confirm: unknown[]; input: unknown[]; select: unknown[] };
  postEventCalls: any[];
  titleCalls: string[];
  confirmResult: string | null;
  inputResult: string | null;
  editorResult: string | null;
  selectResult: string | null;
}

function makeBridge(initial?: Partial<RecordedBridge>): {
  bridge: Parameters<typeof createExtensionUIContext>[0];
  state: RecordedBridge;
} {
  const state: RecordedBridge = {
    confirmCalls: [],
    inputCalls: [],
    editorCalls: [],
    selectCalls: [],
    blockedKinds: { confirm: [], input: [], select: [] },
    postEventCalls: [],
    titleCalls: [],
    confirmResult: null,
    inputResult: null,
    editorResult: null,
    selectResult: null,
    ...initial,
  };
  const bridge = {
    confirmViaWebView: vi.fn(
      async (message: string, buttons: string[], _signal?: AbortSignal, blockedKind?: unknown) => {
        state.confirmCalls.push({ message, buttons });
        state.blockedKinds.confirm.push(blockedKind);
        return state.confirmResult;
      },
    ),
    inputViaWebView: vi.fn(
      async (
        message: string,
        placeholder?: string,
        _allowEmpty?: boolean,
        _secret?: boolean,
        _signal?: AbortSignal,
        blockedKind?: unknown,
      ) => {
        state.inputCalls.push({ message, placeholder });
        state.blockedKinds.input.push(blockedKind);
        return state.inputResult;
      },
    ),
    editorViaWebView: vi.fn(async (message: string, value: string) => {
      state.editorCalls.push({ message, value });
      return state.editorResult;
    }),
    selectViaWebView: vi.fn(
      async (
        pickerId: string,
        title: string,
        items: { id: string; label: string }[],
        _signal?: AbortSignal,
        blockedKind?: unknown,
      ) => {
        state.selectCalls.push({ pickerId, title, items });
        state.blockedKinds.select.push(blockedKind);
        return state.selectResult;
      },
    ),
    postEvent: vi.fn((msg: any) => {
      state.postEventCalls.push(msg);
    }),
    setWebViewTitle: vi.fn((title: string) => {
      state.titleCalls.push(title);
    }),
  };
  return { bridge: bridge as unknown as Parameters<typeof createExtensionUIContext>[0], state };
}

describe("createExtensionUIContext — dialog wiring", () => {
  it("refuses shared extension dialogs before opening UI or building a blocked overlay", async () => {
    const { bridge } = makeBridge({ confirmResult: "Yes", inputResult: "answer" });
    const refuseDialog = vi.fn();
    const context = createExtensionUIContext({ ...bridge, refuseDialog });
    const overlay = vi.fn();
    await expect(context.confirm("Confirm", "Details")).resolves.toBe(false);
    await expect(context.select("Select", ["Yes"])).resolves.toBeUndefined();
    await expect(context.input("Input")).resolves.toBeUndefined();
    await expect(context.editor("Editor")).resolves.toBeUndefined();
    await expect(
      context.custom(overlay, { blocked: { kind: "question", message: "Overlay" } }),
    ).resolves.toBeUndefined();
    expect(refuseDialog.mock.calls).toEqual([
      ["confirm", "Confirm"],
      ["select", "Select"],
      ["input", "Input"],
      ["editor", "Editor"],
      ["custom", "Overlay"],
    ]);
    expect(bridge.confirmViaWebView).not.toHaveBeenCalled();
    expect(bridge.selectViaWebView).not.toHaveBeenCalled();
    expect(bridge.inputViaWebView).not.toHaveBeenCalled();
    expect(bridge.editorViaWebView).not.toHaveBeenCalled();
    expect(overlay).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    showInformationMessage.mockClear();
    showWarningMessage.mockClear();
    showErrorMessage.mockClear();
  });

  it("select converts string[] to ListEntry[] and forwards to selectViaWebView", async () => {
    const { bridge, state } = makeBridge({ selectResult: "B" });
    const ctx = createExtensionUIContext(bridge);
    const result = await ctx.select("Pick", ["A", "B", "C"]);
    expect(result).toBe("B");
    expect(state.selectCalls).toHaveLength(1);
    expect(state.selectCalls[0]!.title).toBe("Pick");
    expect(state.selectCalls[0]!.items).toEqual([
      { id: "A", label: "A" },
      { id: "B", label: "B" },
      { id: "C", label: "C" },
    ]);
    expect(state.selectCalls[0]!.pickerId).toMatch(/^ext-select-/);
  });

  it("select resolves to undefined when bridge returns null", async () => {
    const { bridge } = makeBridge({ selectResult: null });
    const ctx = createExtensionUIContext(bridge);
    expect(await ctx.select("Pick", ["A"])).toBeUndefined();
  });

  it("confirm returns true only when user picks Yes", async () => {
    const ctx1 = createExtensionUIContext(makeBridge({ confirmResult: "Yes" }).bridge);
    expect(await ctx1.confirm("Title", "Body")).toBe(true);

    const ctx2 = createExtensionUIContext(makeBridge({ confirmResult: "No" }).bridge);
    expect(await ctx2.confirm("Title", "Body")).toBe(false);

    const ctx3 = createExtensionUIContext(makeBridge({ confirmResult: null }).bridge);
    expect(await ctx3.confirm("Title", "Body")).toBe(false);
  });

  it("confirm passes Yes/No buttons", async () => {
    const { bridge, state } = makeBridge({ confirmResult: "Yes" });
    const ctx = createExtensionUIContext(bridge);
    await ctx.confirm("T", "M");
    expect(state.confirmCalls[0]!.buttons).toEqual(["Yes", "No"]);
    expect(state.confirmCalls[0]!.message).toContain("T");
    expect(state.confirmCalls[0]!.message).toContain("M");
  });

  it("input returns string or undefined", async () => {
    const ctx1 = createExtensionUIContext(makeBridge({ inputResult: "hello" }).bridge);
    expect(await ctx1.input("T")).toBe("hello");

    const ctx2 = createExtensionUIContext(makeBridge({ inputResult: null }).bridge);
    expect(await ctx2.input("T")).toBeUndefined();
  });

  it("confirm gives the bridge permission, which pi gives it when the extension names no kind", async () => {
    const { bridge, state } = makeBridge({ confirmResult: "Yes" });
    const ctx = createExtensionUIContext(bridge);
    await ctx.confirm("T", "M");
    await ctx.confirm("T", "M", {});
    expect(state.blockedKinds.confirm).toEqual(["permission", "permission"]);
  });

  it("select and input give the bridge question when the extension names no kind", async () => {
    const { bridge, state } = makeBridge({ selectResult: "A", inputResult: "x" });
    const ctx = createExtensionUIContext(bridge);
    await ctx.select("Pick", ["A"]);
    await ctx.input("Name");
    expect(state.blockedKinds.select).toEqual(["question"]);
    expect(state.blockedKinds.input).toEqual(["question"]);
  });

  it("gives each dialog the kind the extension names, a different one for each of the three", async () => {
    const { bridge, state } = makeBridge({
      confirmResult: "Yes",
      selectResult: "A",
      inputResult: "x",
    });
    const ctx = createExtensionUIContext(bridge);
    await ctx.confirm("T", "M", { blockedKind: "auth" });
    await ctx.confirm("T", "M", { blockedKind: "question" });
    await ctx.confirm("T", "M", { blockedKind: "permission" });
    await ctx.select("Pick", ["A"], { blockedKind: "permission" });
    await ctx.select("Pick", ["A"], { blockedKind: "auth" });
    await ctx.input("Name", undefined, { blockedKind: "auth" });
    await ctx.input("Name", undefined, { blockedKind: "permission" });
    expect(state.blockedKinds.confirm).toEqual(["auth", "question", "permission"]);
    expect(state.blockedKinds.select).toEqual(["permission", "auth"]);
    expect(state.blockedKinds.input).toEqual(["auth", "permission"]);
  });

  it.each([["urgent"], [""], [7], [null], ["Permission"]])(
    "falls back to pi's default for a blockedKind that is not one of the three (%j)",
    async (bad) => {
      const { bridge, state } = makeBridge({
        confirmResult: "Yes",
        selectResult: "A",
        inputResult: "x",
      });
      const ctx = createExtensionUIContext(bridge);
      const opts = { blockedKind: bad } as never;
      await ctx.confirm("T", "M", opts);
      await ctx.select("Pick", ["A"], opts);
      await ctx.input("Name", undefined, opts);
      expect(state.blockedKinds.confirm).toEqual(["permission"]);
      expect(state.blockedKinds.select).toEqual(["question"]);
      expect(state.blockedKinds.input).toEqual(["question"]);
    },
  );

  it("editor passes the bridge no kind, as pi's editor is always question", async () => {
    const { bridge } = makeBridge({ editorResult: "edited" });
    const ctx = createExtensionUIContext(bridge);
    await ctx.editor("Edit", "prefill");
    expect((bridge.editorViaWebView as any).mock.calls[0]).toEqual(["Edit", "prefill"]);
  });

  it("editor delegates to editorViaWebView with pre-filled value (not placeholder)", async () => {
    const { bridge, state } = makeBridge({ editorResult: "edited" });
    const ctx = createExtensionUIContext(bridge);
    expect(await ctx.editor("Edit", "prefill")).toBe("edited");
    expect(state.editorCalls[0]).toEqual({ message: "Edit", value: "prefill" });
    expect(state.inputCalls).toHaveLength(0);
  });
});

describe("createExtensionUIContext — the link of an input dialog", () => {
  const URL_HERE = "https://auth.example.com/authorize";

  it("hands the bridge the link withDialogLink put into the options, and keeps the other options", async () => {
    const { bridge } = makeBridge({ inputResult: "answer" });
    const context = createExtensionUIContext(bridge);
    const aborted = new AbortController();
    aborted.abort();

    await context.input("T", "P", withDialogLink({ blockedKind: "auth" }, URL_HERE));
    const unasked = await context.input(
      "T",
      "P",
      withDialogLink({ signal: aborted.signal }, URL_HERE),
    );

    expect(vi.mocked(bridge.inputViaWebView).mock.calls).toEqual([
      ["T", "P", undefined, undefined, expect.any(AbortSignal), "auth", { url: URL_HERE }],
    ]);
    expect(unasked).toBeUndefined();
  });

  it("hands the bridge no link for options without one", async () => {
    const { bridge } = makeBridge({ inputResult: "answer" });
    const context = createExtensionUIContext(bridge);

    await context.input("T", "P");

    expect(vi.mocked(bridge.inputViaWebView).mock.calls[0]?.[6]).toBeUndefined();
  });
});

describe("createExtensionUIContext — notify routing", () => {
  beforeEach(() => {
    showInformationMessage.mockClear();
    showWarningMessage.mockClear();
    showErrorMessage.mockClear();
  });

  it("info / undefined routes to showInformationMessage", () => {
    const ctx = createExtensionUIContext(makeBridge().bridge);
    ctx.notify("hello");
    ctx.notify("hello again", "info");
    expect(showInformationMessage).toHaveBeenCalledTimes(2);
    expect(showWarningMessage).not.toHaveBeenCalled();
    expect(showErrorMessage).not.toHaveBeenCalled();
  });

  it("warning routes to showWarningMessage", () => {
    const ctx = createExtensionUIContext(makeBridge().bridge);
    ctx.notify("warn", "warning");
    expect(showWarningMessage).toHaveBeenCalledWith("warn");
    expect(showInformationMessage).not.toHaveBeenCalled();
  });

  it("error routes to showErrorMessage", () => {
    const ctx = createExtensionUIContext(makeBridge().bridge);
    ctx.notify("err", "error");
    expect(showErrorMessage).toHaveBeenCalledWith("err");
  });
});

describe("createExtensionUIContext — editor pipe-through", () => {
  it("setEditorText posts inject_text", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    ctx.setEditorText("hello");
    expect(state.postEventCalls).toEqual([{ kind: "inject_text", text: "hello" }]);
  });

  it("pasteToEditor posts inject_text", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    ctx.pasteToEditor("paste");
    expect(state.postEventCalls).toEqual([{ kind: "inject_text", text: "paste" }]);
  });

  it("getEditorText returns an empty string", () => {
    const ctx = createExtensionUIContext(makeBridge().bridge);
    expect(ctx.getEditorText()).toBe("");
  });
});

describe("createExtensionUIContext — timeout / signal (Step A3)", () => {
  it("select resolves with undefined when signal is already aborted", async () => {
    const { bridge, state } = makeBridge({ selectResult: "would-be-selected" });
    const ctx = createExtensionUIContext(bridge);
    const ctrl = new AbortController();
    ctrl.abort();
    const result = await ctx.select("T", ["A"], { signal: ctrl.signal });
    expect(result).toBeUndefined();
    expect(state.selectCalls.length).toBeLessThanOrEqual(1);
  });

  it("input resolves with undefined when signal aborts before the bridge resolves", async () => {
    let resolveBridge: ((v: string | null) => void) | undefined;
    const slowBridge = {
      confirmViaWebView: vi.fn(),
      inputViaWebView: vi.fn(
        () =>
          new Promise<string | null>((resolve) => {
            resolveBridge = resolve;
          }),
      ),
      selectViaWebView: vi.fn(),
      postEvent: vi.fn(),
    };
    const ctx = createExtensionUIContext(
      slowBridge as unknown as Parameters<typeof createExtensionUIContext>[0],
    );
    const ctrl = new AbortController();
    const promise = ctx.input("T", undefined, { signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 5);
    const result = await promise;
    expect(result).toBeUndefined();
    resolveBridge?.("late");
  });

  it("confirm resolves to false when timeout elapses before the bridge responds", async () => {
    const slowBridge = {
      confirmViaWebView: vi.fn(() => new Promise<string | null>(() => {})),
      inputViaWebView: vi.fn(),
      selectViaWebView: vi.fn(),
      postEvent: vi.fn(),
    };
    const ctx = createExtensionUIContext(
      slowBridge as unknown as Parameters<typeof createExtensionUIContext>[0],
    );
    const result = await ctx.confirm("T", "M", { timeout: 20 });
    expect(result).toBe(false);
  });

  it("aborts the bridge call's own signal when a dialog's signal aborts (#7 cancel wiring)", async () => {
    const slowBridge = {
      confirmViaWebView: vi.fn(() => new Promise<string | null>(() => {})),
      inputViaWebView: vi.fn(),
      selectViaWebView: vi.fn(),
      postEvent: vi.fn(),
    };
    const ctx = createExtensionUIContext(
      slowBridge as unknown as Parameters<typeof createExtensionUIContext>[0],
    );
    const ctrl = new AbortController();
    const promise = ctx.confirm("T", "M", { signal: ctrl.signal });
    ctrl.abort();
    const result = await promise;
    expect(result).toBe(false);
    const calls = slowBridge.confirmViaWebView.mock.calls as unknown as unknown[][];
    const passedSignal = calls[0]?.[2] as AbortSignal | undefined;
    expect(passedSignal).toBeDefined();
    expect(passedSignal?.aborted).toBe(true);
    expect(slowBridge.postEvent).not.toHaveBeenCalledWith({ kind: "dismiss_dialog" });
  });

  it("dispose resolves both active and queued custom() overlays (#7 promise-leak fix)", async () => {
    const { bridge } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    const comp = () => ({ render: () => [] as string[], invalidate: () => {}, dispose: () => {} });
    const p1 = ctx.custom(comp);
    const p2 = ctx.custom(comp);
    await Promise.resolve();
    ctx.dispose();
    await expect(Promise.all([p1, p2])).resolves.toEqual([undefined, undefined]);
  });
});

describe("createExtensionUIContext — overlay done() idempotency (B5-a)", () => {
  it("a second done() call is a no-op: promise settles once and ext_custom_close posts once", async () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    let capturedDone: ((result: unknown) => void) | undefined;
    const comp = (
      _tui: unknown,
      _theme: unknown,
      _kb: unknown,
      done: (result: unknown) => void,
    ) => {
      capturedDone = done;
      return { render: () => [] as string[], invalidate: () => {}, dispose: () => {} };
    };
    const promise = ctx.custom(comp);
    capturedDone?.("first");
    capturedDone?.("second");
    await expect(promise).resolves.toBe("first");
    const closeEvents = state.postEventCalls.filter(
      (m: { kind?: string }) => m.kind === "ext_custom_close",
    );
    expect(closeEvents).toHaveLength(1);
  });
});

describe("createExtensionUIContext — category B WebView wiring (Step 4)", () => {
  it("setStatus posts ext_status with the value, and undefined to clear", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    ctx.setStatus("git", "main");
    ctx.setStatus("git", undefined);
    expect(state.postEventCalls).toEqual([
      { kind: "ext_status", key: "git", text: "main" },
      { kind: "ext_status", key: "git", text: undefined },
    ]);
  });

  it("setWorkingMessage posts ext_working_message (with and without value)", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    ctx.setWorkingMessage("Compacting…");
    ctx.setWorkingMessage();
    expect(state.postEventCalls).toEqual([
      { kind: "ext_working_message", message: "Compacting…" },
      { kind: "ext_working_message", message: undefined },
    ]);
  });

  it("setWidget posts ext_widget for string[], undefined, and component factory", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    ctx.setWidget("k", ["line a", "line b"]);
    ctx.setWidget("k", undefined);
    ctx.setWidget("k", ((_tui: unknown, _theme: unknown) => ({
      render: (width: number) => ["widget " + width],
      invalidate() {},
    })) as unknown as string[]);
    expect(state.postEventCalls).toEqual([
      { kind: "ext_widget", key: "k", lines: ["line a", "line b"] },
      { kind: "ext_widget", key: "k", lines: undefined },
      { kind: "ext_widget", key: "k", lines: ["widget 80"] },
    ]);
  });

  it("setWidget carries the placement it was given, for lines and for a component", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    ctx.setWidget("a", ["x"], { placement: "belowEditor" });
    ctx.setWidget("b", ["y"], { placement: "aboveEditor" });
    ctx.setWidget("c", ["z"]);
    ctx.setWidget(
      "d",
      (() => ({
        render: () => ["w"],
        invalidate() {},
      })) as unknown as string[],
      { placement: "belowEditor" },
    );
    expect(state.postEventCalls).toEqual([
      { kind: "ext_widget", key: "a", lines: ["x"], placement: "belowEditor" },
      { kind: "ext_widget", key: "b", lines: ["y"], placement: "aboveEditor" },
      { kind: "ext_widget", key: "c", lines: ["z"] },
      { kind: "ext_widget", key: "d", lines: ["w"], placement: "belowEditor" },
    ]);
  });

  it("setWidget keeps the placement when a component renders again, and forgets it when cleared", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    ctx.setWidget(
      "k",
      (() => ({
        render: (width: number) => ["w " + width],
        invalidate() {},
      })) as unknown as string[],
      { placement: "belowEditor" },
    );
    ctx.setViewportWidth(50);
    ctx.setWidget("k", undefined);
    ctx.setWidget("k", ["again"]);
    expect(state.postEventCalls).toEqual([
      { kind: "ext_widget", key: "k", lines: ["w 80"], placement: "belowEditor" },
      { kind: "ext_widget", key: "k", lines: ["w 50"], placement: "belowEditor" },
      { kind: "ext_widget", key: "k", lines: undefined },
      { kind: "ext_widget", key: "k", lines: ["again"] },
    ]);
  });

  it("setWidget ignores a placement that is not one of the two", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    ctx.setWidget("k", ["x"], { placement: "sideways" } as never);
    expect(state.postEventCalls).toEqual([{ kind: "ext_widget", key: "k", lines: ["x"] }]);
  });

  it("setTitle calls bridge.setWebViewTitle (not postEvent)", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    ctx.setTitle("Pi · branch X");
    expect(state.titleCalls).toEqual(["Pi · branch X"]);
    expect(state.postEventCalls).toEqual([]);
  });
});

describe("createExtensionUIContext — noOp surface (category C TUI)", () => {
  it("TUI / Theme / Tools methods exist and do not throw", () => {
    const ctx = createExtensionUIContext(makeBridge().bridge);
    expect(() => ctx.setEditorComponent(undefined)).not.toThrow();
    expect(() => ctx.setFooter(undefined)).not.toThrow();
    expect(() => ctx.setHeader(undefined)).not.toThrow();
    expect(ctx.getAllThemes()).toEqual([]);
    expect(ctx.getTheme("any")).toBeUndefined();
    expect(ctx.setTheme("any")).toEqual({
      success: false,
      error: "Theme switching not supported in pi-studio",
    });
    expect(ctx.getToolsExpanded()).toBe(false);
    expect(() => ctx.setToolsExpanded(true)).not.toThrow();
    expect(typeof ctx.onTerminalInput(() => undefined)).toBe("function");
  });

  it("theme stub returns Theme-shaped Proxy without throwing on property access", () => {
    const ctx = createExtensionUIContext(makeBridge().bridge);
    const t = ctx.theme;
    expect(t).toBeDefined();
    const fgPrimary = (t as unknown as Record<string, unknown>).fgPrimary;
    expect(typeof fgPrimary).toBe("function");
    expect((fgPrimary as (s: string) => string)("x")).toBe("x");
  });
});

describe("createExtensionUIContext — stub terminal", () => {
  interface TerminalProbe {
    rows: number;
    columns: number;
    write(data: string): void;
  }
  interface TuiProbe {
    terminal: TerminalProbe;
  }
  type Context = ReturnType<typeof createExtensionUIContext>;
  type Opener = (ctx: Context, grab: (tui: TuiProbe) => void) => void;
  type EditorTui = ConstructorParameters<typeof Editor>[0];

  const identity = (s: string) => s;
  const editorTheme = {
    borderColor: identity,
    selectList: {
      selectedPrefix: identity,
      selectedText: identity,
      description: identity,
      scrollInfo: identity,
      noMatch: identity,
    },
  };
  const inertComponent = () => ({ render: () => ["row"], invalidate: () => {} });
  const noModifiers = { ctrl: false, alt: false, shift: false, meta: false };

  const openers: Record<
    "custom" | "setWidget" | "setFooter" | "setHeader" | "setEditorComponent",
    Opener
  > = {
    custom: (ctx, grab) => {
      void ctx.custom((tui: TuiProbe) => {
        grab(tui);
        return inertComponent();
      });
    },
    setWidget: (ctx, grab) => {
      ctx.setWidget("probe", ((tui: TuiProbe) => {
        grab(tui);
        return inertComponent();
      }) as unknown as string[]);
    },
    setFooter: (ctx, grab) => {
      ctx.setFooter(((tui: TuiProbe) => {
        grab(tui);
        return inertComponent();
      }) as never);
    },
    setHeader: (ctx, grab) => {
      ctx.setHeader(((tui: TuiProbe) => {
        grab(tui);
        return inertComponent();
      }) as never);
    },
    setEditorComponent: (ctx, grab) => {
      ctx.setEditorComponent(((tui: TuiProbe) => {
        grab(tui);
        return inertComponent();
      }) as never);
    },
  };
  const surfaces = Object.entries(openers);

  const grabTui = (open: Opener, ctx: Context): TuiProbe => {
    const seen: TuiProbe[] = [];
    open(ctx, (tui) => {
      seen.push(tui);
    });
    const tui = seen[0];
    if (!tui) throw new Error("the factory did not receive a tui");
    return tui;
  };

  const lastEvent = (state: RecordedBridge, kind: string) =>
    [...state.postEventCalls].reverse().find((m: { kind?: string }) => m.kind === kind) as
      | { overlayId?: string; lines: string[] }
      | undefined;

  const visibleText = (lines: string[] | undefined) => (lines ?? []).map(stripTerminalSequences);

  beforeEach(() => {
    writeClipboardText.mockClear();
  });

  it.each(surfaces)("%s: the terminal reports finite, positive rows and columns", (_name, open) => {
    const tui = grabTui(open, createExtensionUIContext(makeBridge().bridge));

    expect(Number.isFinite(tui.terminal.rows), "rows").toBe(true);
    expect(Number.isFinite(tui.terminal.columns), "columns").toBe(true);
    expect(tui.terminal.rows).toBeGreaterThan(0);
    expect(tui.terminal.columns).toBeGreaterThan(0);
  });

  it.each(surfaces)("%s: the terminal columns follow the viewport width", (_name, open) => {
    const ctx = createExtensionUIContext(makeBridge().bridge);
    const terminal = grabTui(open, ctx).terminal;

    ctx.setViewportWidth(132);
    expect(terminal.columns, "a terminal object read before the resize").toBe(132);
    ctx.setViewportWidth(90);
    expect(terminal.columns, "a terminal object read before the resize").toBe(90);
  });

  it("renders the text of a pi-tui Editor opened with custom()", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);

    void ctx.custom((tui: unknown) => {
      const editor = new Editor(tui as EditorTui, editorTheme);
      editor.setText("alpha beta");
      return editor;
    });

    const body = visibleText(lastEvent(state, "ext_custom_open")?.lines);
    expect(
      body.some((line) => line.includes("alpha beta")),
      "the border lines alone are what an Editor renders when its terminal has no rows",
    ).toBe(true);
  });

  it("renders the text of an Editor subclass installed with setEditorComponent()", () => {
    class PromptEditor extends Editor {}
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);

    ctx.setEditorComponent(((tui: unknown, theme: unknown) => {
      const editor = new PromptEditor(tui as EditorTui, theme as typeof editorTheme);
      editor.setText("gamma delta");
      return editor;
    }) as never);

    const body = visibleText(lastEvent(state, "ext_editor_component")?.lines);
    expect(body.some((line) => line.includes("gamma delta"))).toBe(true);
  });

  it("moves the cursor of a pi-tui Editor by a page on PageUp", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    const rowsText = Array.from({ length: 40 }, (_, i) => "row " + (i + 1)).join("\n");
    let opened: Editor | undefined;

    void ctx.custom((tui: unknown) => {
      opened = new Editor(tui as EditorTui, editorTheme);
      opened.setText(rowsText);
      return opened;
    });
    const overlayId = lastEvent(state, "ext_custom_open")?.overlayId ?? "";
    const before = opened?.getCursor().line;
    ctx.handleOverlayKey(overlayId, "PageUp", noModifiers);
    const after = opened?.getCursor().line;

    expect(before).toBe(39);
    expect(Number.isInteger(after), "the cursor line stays an integer").toBe(true);
    expect(after).toBeLessThan(39);
    expect(after).toBeGreaterThanOrEqual(0);
  });

  it("keeps the cursor of a pi-tui Editor in place on Ctrl+Home and Ctrl+End", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    const ctrl = { ctrl: true, alt: false, shift: false, meta: false };
    let opened: Editor | undefined;

    void ctx.custom((tui: unknown) => {
      opened = new Editor(tui as EditorTui, editorTheme);
      opened.setText("abcdef");
      return opened;
    });
    const overlayId = lastEvent(state, "ext_custom_open")?.overlayId ?? "";
    const column = () => opened?.getCursor().col;
    const steps: [string, typeof ctrl, number][] = [
      ["Home", noModifiers, 0],
      ["End", ctrl, 0],
      ["End", noModifiers, 6],
      ["Home", ctrl, 6],
    ];

    expect(column(), "the cursor starts after the last character").toBe(6);
    for (const [key, modifiers, expected] of steps) {
      ctx.handleOverlayKey(overlayId, key, modifiers);
      expect(column(), key + (modifiers.ctrl ? " with Ctrl" : "")).toBe(expected);
    }
  });

  it("copies the payload of an OSC 52 write to the clipboard", () => {
    const tui = grabTui(openers.custom, createExtensionUIContext(makeBridge().bridge));

    tui.terminal.write("\x1b]52;c;" + Buffer.from("copied text").toString("base64") + "\x07");

    expect(writeClipboardText).toHaveBeenCalledTimes(1);
    expect(writeClipboardText).toHaveBeenCalledWith("copied text");
  });

  it("accepts the string terminator of an OSC 52 write", () => {
    const tui = grabTui(openers.setEditorComponent, createExtensionUIContext(makeBridge().bridge));

    tui.terminal.write("\x1b]52;c;" + Buffer.from("other text").toString("base64") + "\x1b\\");

    expect(writeClipboardText).toHaveBeenCalledTimes(1);
    expect(writeClipboardText).toHaveBeenCalledWith("other text");
  });

  it("ignores a write that is not OSC 52", () => {
    const tui = grabTui(openers.custom, createExtensionUIContext(makeBridge().bridge));

    tui.terminal.write("plain text");
    tui.terminal.write("\x1b[2J");

    expect(writeClipboardText).not.toHaveBeenCalled();
  });
});

describe("createExtensionUIContext — overlay key conversion (D-r)", () => {
  const mods = (over: Partial<{ ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }>) => ({
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    ...over,
  });

  it("swallows Ctrl + a non-alpha key instead of forwarding the raw key", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    const inputs: string[] = [];
    const comp = (
      _tui: unknown,
      _theme: unknown,
      _kb: unknown,
      _done: (result: unknown) => void,
    ) => ({
      render: () => [] as string[],
      invalidate: () => {},
      dispose: () => {},
      handleInput: (data: string) => inputs.push(data),
    });
    void ctx.custom(comp);
    const open = state.postEventCalls.find(
      (m: { kind?: string }) => m.kind === "ext_custom_open",
    ) as { overlayId: string };
    const overlayId = open.overlayId;

    ctx.handleOverlayKey(overlayId, "1", mods({ ctrl: true }));
    expect(inputs).toEqual([]);

    ctx.handleOverlayKey(overlayId, "a", mods({ ctrl: true }));
    expect(inputs).toEqual(["\x01"]);

    ctx.handleOverlayKey(overlayId, "x", mods({}));
    expect(inputs).toEqual(["\x01", "x"]);
  });
});

describe("createExtensionUIContext — overlay special keys with modifiers", () => {
  interface Modifiers {
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
    meta: boolean;
  }
  const none: Modifiers = { ctrl: false, alt: false, shift: false, meta: false };
  const ctrl: Modifiers = { ...none, ctrl: true };

  const specialKeys: Record<string, { id: string; plain: string }> = {
    Enter: { id: "enter", plain: "\r" },
    Escape: { id: "escape", plain: "\x1b" },
    Backspace: { id: "backspace", plain: "\x7f" },
    Tab: { id: "tab", plain: "\t" },
    ArrowUp: { id: "up", plain: "\x1b[A" },
    ArrowDown: { id: "down", plain: "\x1b[B" },
    ArrowRight: { id: "right", plain: "\x1b[C" },
    ArrowLeft: { id: "left", plain: "\x1b[D" },
    Home: { id: "home", plain: "\x1b[H" },
    End: { id: "end", plain: "\x1b[F" },
    Delete: { id: "delete", plain: "\x1b[3~" },
    PageUp: { id: "pageUp", plain: "\x1b[5~" },
    PageDown: { id: "pageDown", plain: "\x1b[6~" },
  };

  const withModifiers: Modifiers[] = Array.from({ length: 15 }, (_, i) => i + 1).map((bits) => ({
    shift: (bits & 1) !== 0,
    ctrl: (bits & 2) !== 0,
    alt: (bits & 4) !== 0,
    meta: (bits & 8) !== 0,
  }));

  const keyId = (name: string, m: Modifiers) =>
    [m.shift && "shift", m.ctrl && "ctrl", m.alt && "alt", m.meta && "super", name]
      .filter(Boolean)
      .join("+");

  const openRecorder = () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    const received: string[] = [];
    void ctx.custom(() => ({
      render: () => [] as string[],
      invalidate: () => {},
      handleInput: (data: string) => received.push(data),
    }));
    const open = state.postEventCalls.find(
      (m: { kind?: string }) => m.kind === "ext_custom_open",
    ) as { overlayId: string };
    return { ctx, received, overlayId: open.overlayId };
  };

  it.each(Object.keys(specialKeys))(
    "%s reaches the component as the key pi-tui reads for every modifier combination",
    (key) => {
      const { ctx, received, overlayId } = openRecorder();

      for (const modifiers of withModifiers) {
        received.length = 0;
        ctx.handleOverlayKey(overlayId, key, modifiers);
        expect(
          received.map((data) => parseKey(data)),
          key + " with " + JSON.stringify(modifiers),
        ).toEqual([keyId(specialKeys[key]!.id, modifiers)]);
      }
    },
  );

  it("keeps the plain sequence of a special key pressed without modifiers", () => {
    const { ctx, received, overlayId } = openRecorder();

    for (const [key, { plain }] of Object.entries(specialKeys)) {
      received.length = 0;
      ctx.handleOverlayKey(overlayId, key, none);
      expect(received, key).toEqual([plain]);
    }
  });

  it("sends Shift+Tab as the back-tab sequence", () => {
    const { ctx, received, overlayId } = openRecorder();

    ctx.handleOverlayKey(overlayId, "Tab", { ...none, shift: true });

    expect(received).toEqual(["\x1b[Z"]);
  });

  it("tells Ctrl+Home and Ctrl+End from Home and End by the keybindings the component asks", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    const seen: Record<string, boolean>[] = [];
    void ctx.custom((_tui: unknown, _theme: unknown, kb: any) => ({
      render: () => [] as string[],
      invalidate: () => {},
      handleInput: (data: string) =>
        seen.push({
          lineStart: kb.matches(data, "tui.editor.cursorLineStart"),
          lineEnd: kb.matches(data, "tui.editor.cursorLineEnd"),
          top: kb.matches(data, "tui.altScreen.top"),
          bottom: kb.matches(data, "tui.altScreen.bottom"),
        }),
    }));
    const overlayId = (
      state.postEventCalls.find((m: { kind?: string }) => m.kind === "ext_custom_open") as {
        overlayId: string;
      }
    ).overlayId;

    ctx.handleOverlayKey(overlayId, "Home", none);
    ctx.handleOverlayKey(overlayId, "End", none);
    ctx.handleOverlayKey(overlayId, "Home", ctrl);
    ctx.handleOverlayKey(overlayId, "End", ctrl);

    expect(seen).toEqual([
      { lineStart: true, lineEnd: false, top: false, bottom: false },
      { lineStart: false, lineEnd: true, top: false, bottom: false },
      { lineStart: false, lineEnd: false, top: true, bottom: false },
      { lineStart: false, lineEnd: false, top: false, bottom: true },
    ]);
  });
});

describe("createExtensionUIContext — overlay function keys", () => {
  const none = { ctrl: false, alt: false, shift: false, meta: false };
  const functionKeys = Array.from({ length: 12 }, (_, i) => `F${i + 1}`);

  const openRecorder = () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    const received: string[] = [];
    void ctx.custom(() => ({
      render: () => [] as string[],
      invalidate: () => {},
      handleInput: (data: string) => received.push(data),
    }));
    const open = state.postEventCalls.find(
      (m: { kind?: string }) => m.kind === "ext_custom_open",
    ) as { overlayId: string };
    return { ctx, received, overlayId: open.overlayId };
  };

  it.each(functionKeys)("%s reaches the component as the key pi-tui reads", (key) => {
    const { ctx, received, overlayId } = openRecorder();

    ctx.handleOverlayKey(overlayId, key, none);

    expect(received.map((data) => parseKey(data))).toEqual([key.toLowerCase()]);
    expect(received.every((data) => matchesKey(data, key.toLowerCase() as KeyId))).toBe(true);
  });

  it("delivers nothing for a function key pressed with a modifier, which pi-tui never reads", () => {
    const { ctx, received, overlayId } = openRecorder();

    for (const modifier of ["ctrl", "alt", "shift", "meta"] as const) {
      ctx.handleOverlayKey(overlayId, "F5", { ...none, [modifier]: true });
    }

    expect(received).toEqual([]);
  });

  it("keeps ignoring a key name it does not know", () => {
    const { ctx, received, overlayId } = openRecorder();

    ctx.handleOverlayKey(overlayId, "F13", none);
    ctx.handleOverlayKey(overlayId, "Process", none);

    expect(received).toEqual([]);
  });
});

describe("createExtensionUIContext — overlay render width", () => {
  const identity = (s: string) => s;
  const selectTheme = {
    selectedPrefix: identity,
    selectedText: identity,
    description: identity,
    scrollInfo: identity,
    noMatch: identity,
  };
  const menuItems = [
    { value: "signin", label: "Sign in", description: "opens the browser" },
    { value: "reconnect", label: "Reconnect" },
    { value: "disable", label: "Disable in this project", description: "saved to the project" },
  ];

  const renderedWidths = (
    viewport: number,
    open: (
      ctx: ReturnType<typeof createExtensionUIContext>,
      render: (w: number) => string[],
    ) => void,
  ) => {
    const ctx = createExtensionUIContext(makeBridge().bridge);
    ctx.setViewportWidth(viewport);
    const widths: number[] = [];
    open(ctx, (width) => {
      widths.push(width);
      return ["row"];
    });
    return [widths[0], widths.at(-1)];
  };

  const openCustom = (
    ctx: ReturnType<typeof createExtensionUIContext>,
    render: (w: number) => string[],
  ) => {
    void ctx.custom(() => ({ render, invalidate: () => {} }));
  };

  it.each([
    [80, 72],
    [100, 92],
    [200, 96],
  ])(
    "renders an overlay at the margin-adjusted width up to 96 columns: viewport %i -> %i",
    (viewport, width) => {
      expect(renderedWidths(viewport, openCustom)).toEqual([width, width]);
    },
  );

  it("renders an overlay at least wide enough for pi-tui to show a select item's description", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    ctx.setViewportWidth(40);

    void ctx.custom(() => {
      const list = new SelectList(menuItems, menuItems.length, selectTheme);
      return { render: (width: number) => list.render(width), invalidate: () => {} };
    });

    const open = state.postEventCalls.find((m: { kind?: string }) => m.kind === "ext_custom_open");
    expect(open.lines.join("\n")).toContain("opens the browser");
  });

  it.each([40, 50, OVERLAY_MIN_COLUMNS + 8])(
    "renders an overlay at the minimum width while the viewport leaves less: viewport %i",
    (viewport) => {
      expect(renderedWidths(viewport, openCustom)).toEqual([
        OVERLAY_MIN_COLUMNS,
        OVERLAY_MIN_COLUMNS,
      ]);
    },
  );

  it("renders an overlay wider than the minimum once the viewport leaves more", () => {
    expect(renderedWidths(OVERLAY_MIN_COLUMNS + 9, openCustom)).toEqual([
      OVERLAY_MIN_COLUMNS + 1,
      OVERLAY_MIN_COLUMNS + 1,
    ]);
  });

  it("does not render widgets, headers and footers wider than the viewport", () => {
    const ctx = createExtensionUIContext(makeBridge().bridge);
    ctx.setViewportWidth(40);
    const widths: number[] = [];
    const render = (width: number) => {
      widths.push(width);
      return ["row"];
    };

    ctx.setWidget("w", (() => ({ render, invalidate: () => {} })) as unknown as string[]);
    ctx.setHeader((() => ({ render, invalidate: () => {} })) as never);
    ctx.setFooter((() => ({ render, invalidate: () => {} })) as never);

    expect(widths).toEqual([40, 40, 40]);
  });
});

describe("createExtensionUIContext — overlay queue without a delivery surface", () => {
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const settlement = (promise: Promise<unknown>) =>
    Promise.race([
      promise,
      new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 0)),
    ]);

  const makeOverlayComponent = (tag: string) => ({
    render: () => [tag],
    invalidate: () => {},
    dispose: vi.fn(),
  });

  const openedTags = (state: RecordedBridge): string[] =>
    state.postEventCalls
      .filter((m: { kind?: string }) => m.kind === "ext_custom_open")
      .map((m: { lines: string[] }) => m.lines[0]!);

  let warnSpy: any;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("G4a: a custom() with no delivery surface resolves undefined without running its factory, and the next custom() opens", async () => {
    const { bridge, state } = makeBridge();
    let hasSurface = false;
    (bridge as any).hasOverlaySurface = vi.fn(() => hasSurface);
    const ctx = createExtensionUIContext(bridge);
    const factory1 = vi.fn(() => makeOverlayComponent("f1"));

    const first = ctx.custom(factory1);
    await tick();
    const firstOutcome = await settlement(first);
    const factory1Calls = factory1.mock.calls.length;
    const openedAfterFirst = openedTags(state);
    hasSurface = true;
    const factory2 = vi.fn(() => makeOverlayComponent("f2"));
    void ctx.custom(factory2);
    await tick();

    expect.soft(firstOutcome).toBeUndefined();
    expect.soft(factory1Calls).toBe(0);
    expect.soft(openedAfterFirst).toEqual([]);
    expect.soft(factory2).toHaveBeenCalledTimes(1);
    expect.soft(openedTags(state)).toEqual(["f2"]);
  });

  it("G4b: a delivery surface lost while the factory runs disposes the component, never opens it, and leaves the queue running", async () => {
    const { bridge, state } = makeBridge();
    let hasSurface = true;
    (bridge as any).hasOverlaySurface = vi.fn(() => hasSurface);
    const ctx = createExtensionUIContext(bridge);
    let lateDone: ((result: unknown) => void) | undefined;
    const component1 = makeOverlayComponent("f1");
    const factory1 = vi.fn(
      async (_tui: unknown, _theme: unknown, _kb: unknown, done: (result: unknown) => void) => {
        lateDone = done;
        await Promise.resolve();
        return component1;
      },
    );

    const first = ctx.custom(factory1);
    hasSurface = false;
    await tick();
    const firstOutcome = await settlement(first);
    const disposedBeforeLateDone = component1.dispose.mock.calls.length;
    const openedBeforeLateDone = openedTags(state);
    hasSurface = true;
    const factory2 = vi.fn(() => makeOverlayComponent("f2"));
    const factory3 = vi.fn(() => makeOverlayComponent("f3"));
    void ctx.custom(factory2);
    void ctx.custom(factory3);
    await tick();
    const factory2CallsBeforeLateDone = factory2.mock.calls.length;
    lateDone?.("late");
    await tick();

    expect.soft(disposedBeforeLateDone).toBeGreaterThan(0);
    expect.soft(openedBeforeLateDone).toEqual([]);
    expect.soft(firstOutcome).toBeUndefined();
    expect.soft(factory2CallsBeforeLateDone).toBe(1);
    expect.soft(factory3).not.toHaveBeenCalled();
    expect.soft(openedTags(state)).toEqual(["f2"]);
  });

  it("G4c: control arm -- a bridge without hasOverlaySurface opens a custom(), settles it, then opens the next", async () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    let done1: ((result: unknown) => void) | undefined;
    const factory1 = vi.fn(
      (_tui: unknown, _theme: unknown, _kb: unknown, done: (result: unknown) => void) => {
        done1 = done;
        return makeOverlayComponent("f1");
      },
    );

    const first = ctx.custom(factory1);
    done1?.("r");
    const firstOutcome = await first;
    const factory2 = vi.fn(() => makeOverlayComponent("f2"));
    void ctx.custom(factory2);
    await tick();

    expect(firstOutcome).toBe("r");
    expect(factory2).toHaveBeenCalledTimes(1);
    expect(openedTags(state)).toEqual(["f1", "f2"]);
  });
});

describe("createExtensionUIContext — custom() blocked", () => {
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const component = (tag: string) => ({
    render: () => [tag],
    invalidate: () => {},
    dispose: vi.fn(),
  });

  const BLOCKED = { kind: "question", message: "Approve?" } as const;

  function makeCounted() {
    const { bridge } = makeBridge();
    const counts: number[] = [];
    const byKind: Array<Record<string, number | undefined>> = [];
    (bridge as any).setBlockedOverlays = vi.fn((reported: Record<string, number | undefined>) => {
      counts.push(Object.values(reported).reduce<number>((sum, n) => sum + (n ?? 0), 0));
      byKind.push(reported);
    });
    return { ctx: createExtensionUIContext(bridge), bridge: bridge as any, counts, byKind };
  }

  function opener() {
    const dones: Array<(result: unknown) => void> = [];
    const factory = vi.fn(
      (_tui: unknown, _theme: unknown, _kb: unknown, done: (result: unknown) => void) => {
        dones.push(done);
        return component(`c${dones.length}`);
      },
    );
    return { factory, dones };
  }

  it.each(["permission", "question", "auth"] as const)(
    "counts an overlay opened with blocked kind %s under that kind, and stops at done",
    async (kind) => {
      const { ctx, byKind } = makeCounted();
      const { factory, dones } = opener();

      const result = ctx.custom(factory, { blocked: { kind, message: "m" } });
      await tick();
      dones[0]!(undefined);
      await result;

      const zero = { permission: 0, question: 0, auth: 0 };
      expect(byKind).toEqual([{ ...zero, [kind]: 1 }, zero]);
    },
  );

  it("counts an overlay whose blocked kind is not one of the three as question", async () => {
    const { ctx, byKind } = makeCounted();
    const { factory, dones } = opener();

    void ctx.custom(factory, { blocked: { kind: "urgent" as never, message: "m" } });
    await tick();
    dones[0]!(undefined);
    await tick();

    expect(byKind[0]).toEqual({ permission: 0, question: 1, auth: 0 });
  });

  it("counts a blocked overlay with no kind at all as question", async () => {
    const { ctx, byKind } = makeCounted();
    const { factory, dones } = opener();

    void ctx.custom(factory, { blocked: { message: "m" } } as never);
    await tick();
    dones[0]!(undefined);
    await tick();

    expect(byKind[0]).toEqual({ permission: 0, question: 1, auth: 0 });
  });

  it("reports each report as its own object, so one that the host keeps is not changed later", async () => {
    const { ctx, byKind } = makeCounted();
    const { factory, dones } = opener();

    void ctx.custom(factory, { blocked: { kind: "auth", message: "m" } });
    await tick();
    dones[0]!(undefined);
    await tick();

    expect(byKind[0]).toEqual({ permission: 0, question: 0, auth: 1 });
    expect(byKind[0]).not.toBe(byKind[1]);
  });

  it("drops the count of the kind that was open to 0 on dispose", async () => {
    const { ctx, byKind } = makeCounted();
    const { factory } = opener();

    void ctx.custom(factory, { blocked: { kind: "permission", message: "m" } });
    await tick();
    ctx.dispose();
    await tick();

    expect(byKind.at(-1)).toEqual({ permission: 0, question: 0, auth: 0 });
  });

  it("counts an overlay opened with blocked from when it is drawn, and stops at done", async () => {
    const { ctx, counts } = makeCounted();
    const { factory, dones } = opener();

    const result = ctx.custom(factory, { blocked: BLOCKED });
    await tick();
    const whileOpen = [...counts];
    dones[0]!("r");

    expect(await result).toBe("r");
    expect(whileOpen).toEqual([1]);
    expect(counts).toEqual([1, 0]);
  });

  it("does not count an overlay opened without blocked, or with options that carry none", async () => {
    const { ctx, counts } = makeCounted();
    const plain = opener();
    const empty = opener();
    const notAnObject = opener();

    void ctx.custom(plain.factory);
    await tick();
    plain.dones[0]!(undefined);
    void ctx.custom(empty.factory, { overlay: true });
    await tick();
    empty.dones[0]!(undefined);
    void ctx.custom(notAnObject.factory, { blocked: true } as never);
    await tick();
    notAnObject.dones[0]!(undefined);
    await tick();

    expect(counts).toEqual([]);
  });

  it("counts the queued blocked overlays one after the other, never above one at a time", async () => {
    const { ctx, counts } = makeCounted();
    const { factory, dones } = opener();

    void ctx.custom(factory, { blocked: BLOCKED });
    void ctx.custom(factory, { blocked: BLOCKED });
    await tick();
    dones[0]!(undefined);
    await tick();
    dones[1]!(undefined);
    await tick();

    expect(counts).toEqual([1, 0, 1, 0]);
  });

  it("leaves the count alone for a plain overlay that opens between blocked ones", async () => {
    const { ctx, counts } = makeCounted();
    const blocked = opener();
    const plain = opener();

    void ctx.custom(blocked.factory, { blocked: BLOCKED });
    void ctx.custom(plain.factory);
    await tick();
    blocked.dones[0]!(undefined);
    await tick();
    const afterBlockedClosed = [...counts];
    plain.dones[0]!(undefined);
    await tick();

    expect(afterBlockedClosed).toEqual([1, 0]);
    expect(counts).toEqual([1, 0]);
  });

  it("counts a done that runs twice once", async () => {
    const { ctx, counts } = makeCounted();
    const { factory, dones } = opener();

    void ctx.custom(factory, { blocked: BLOCKED });
    await tick();
    dones[0]!(undefined);
    dones[0]!(undefined);
    await tick();

    expect(counts).toEqual([1, 0]);
  });

  it("counts nothing when no surface shows the session, and the factory does not run", async () => {
    const { ctx, bridge, counts } = makeCounted();
    bridge.hasOverlaySurface = vi.fn(() => false);
    const { factory } = opener();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = ctx.custom(factory, { blocked: BLOCKED });
    await tick();
    warn.mockRestore();

    expect(await result).toBeUndefined();
    expect(factory).not.toHaveBeenCalled();
    expect(counts).toEqual([]);
  });

  it("counts nothing when the surface goes away while the factory runs", async () => {
    const { ctx, bridge, counts } = makeCounted();
    let hasSurface = true;
    bridge.hasOverlaySurface = vi.fn(() => hasSurface);
    const factory = vi.fn(async () => {
      await Promise.resolve();
      return component("late");
    });

    const result = ctx.custom(factory, { blocked: BLOCKED });
    hasSurface = false;
    await tick();

    expect(await result).toBeUndefined();
    expect(counts).toEqual([]);
  });

  it("drops the count to 0 on dispose while an overlay is open, and reports it once", async () => {
    const { ctx, counts } = makeCounted();
    const { factory } = opener();

    const result = ctx.custom(factory, { blocked: BLOCKED });
    await tick();
    ctx.dispose();

    expect(await result).toBeUndefined();
    expect(counts).toEqual([1, 0]);
  });

  it("does not report on dispose when nothing is counted", async () => {
    const { ctx, counts } = makeCounted();

    ctx.dispose();

    expect(counts).toEqual([]);
  });

  it("does not count an overlay whose async factory finishes after dispose", async () => {
    const { ctx, counts } = makeCounted();
    const factory = vi.fn(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
      return component("late");
    });

    void ctx.custom(factory, { blocked: BLOCKED });
    await tick();
    ctx.dispose();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    expect(counts).toEqual([]);
  });

  it("works on a bridge without setBlockedOverlays", async () => {
    const { bridge } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    const { factory, dones } = opener();

    const result = ctx.custom(factory, { blocked: BLOCKED });
    await tick();
    dones[0]!("ok");

    expect(await result).toBe("ok");
  });
});

describe("createExtensionUIContext — dismissOverlaysOn", () => {
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const settlement = (promise: Promise<unknown>) =>
    Promise.race([
      promise,
      new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 0)),
    ]);

  const makeOverlayComponent = (tag: string) => ({
    render: () => [tag],
    invalidate: () => {},
    dispose: vi.fn(),
  });

  const eventsOf = (state: RecordedBridge, kind: string): any[] =>
    state.postEventCalls.filter((m: { kind?: string }) => m.kind === kind);

  function pinnedBridge(pinnedSurface: string | undefined = "s1") {
    const made = makeBridge();
    const asked: string[] = [];
    (made.bridge as any).overlaysPinnedTo = vi.fn((surfaceId: string) => {
      asked.push(surfaceId);
      const open = eventsOf(made.state, "ext_custom_open").at(-1);
      const closed = eventsOf(made.state, "ext_custom_close").some(
        (m: { overlayId: string }) => m.overlayId === open?.overlayId,
      );
      return open && !closed && surfaceId === pinnedSurface ? [open.overlayId] : [];
    });
    return { ...made, asked };
  }

  it("resolves a custom() pinned to the surface with undefined, disposes its component, and posts ext_custom_close once", async () => {
    const { bridge, state, asked } = pinnedBridge();
    const ctx = createExtensionUIContext(bridge);
    const component = makeOverlayComponent("f1");
    const factory = vi.fn(() => component);

    const result = ctx.custom(factory);
    expect(eventsOf(state, "ext_custom_open")).toHaveLength(1);
    ctx.dismissOverlaysOn("s1");

    await expect(result).resolves.toBeUndefined();
    expect(asked).toEqual(["s1"]);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(component.dispose).toHaveBeenCalledTimes(1);
    const close = eventsOf(state, "ext_custom_close");
    expect(close).toEqual([
      { kind: "ext_custom_close", overlayId: eventsOf(state, "ext_custom_open")[0].overlayId },
    ]);
  });

  it("leaves a custom() open when the bridge pins nothing to that surface", async () => {
    const { bridge, state, asked } = pinnedBridge("s1");
    const ctx = createExtensionUIContext(bridge);

    const result = ctx.custom(() => makeOverlayComponent("f1"));
    ctx.dismissOverlaysOn("s2");
    const outcome = await settlement(result);

    expect(asked).toEqual(["s2"]);
    expect(outcome).toBe("pending");
    expect(eventsOf(state, "ext_custom_close")).toEqual([]);
    ctx.dispose();
  });

  it("leaves a custom() open when the bridge has no overlaysPinnedTo", async () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);

    const result = ctx.custom(() => makeOverlayComponent("f1"));
    ctx.dismissOverlaysOn("s1");
    const outcome = await settlement(result);

    expect(outcome).toBe("pending");
    expect(eventsOf(state, "ext_custom_close")).toEqual([]);
    ctx.dispose();
  });

  it("does nothing for an id the bridge lists that is no longer an active overlay", async () => {
    const { bridge, state } = makeBridge();
    (bridge as any).overlaysPinnedTo = vi.fn(() => ["gone"]);
    const ctx = createExtensionUIContext(bridge);

    const result = ctx.custom(() => makeOverlayComponent("f1"));
    ctx.dismissOverlaysOn("s1");
    const outcome = await settlement(result);

    expect(outcome).toBe("pending");
    expect(eventsOf(state, "ext_custom_close")).toEqual([]);
    ctx.dispose();
  });

  it("is idempotent: a second call finds nothing to resolve", async () => {
    const { bridge, state } = pinnedBridge();
    const ctx = createExtensionUIContext(bridge);

    const result = ctx.custom(() => makeOverlayComponent("f1"));
    ctx.dismissOverlaysOn("s1");
    ctx.dismissOverlaysOn("s1");
    await result;

    expect(eventsOf(state, "ext_custom_close")).toHaveLength(1);
  });

  it("opens the next queued custom() once the pinned one is resolved", async () => {
    const { bridge, state } = pinnedBridge();
    const ctx = createExtensionUIContext(bridge);
    const factory2 = vi.fn(() => makeOverlayComponent("f2"));

    const first = ctx.custom(() => makeOverlayComponent("f1"));
    void ctx.custom(factory2);
    expect(factory2).not.toHaveBeenCalled();
    ctx.dismissOverlaysOn("s1");
    await first;
    await tick();

    expect(factory2).toHaveBeenCalledTimes(1);
    expect(eventsOf(state, "ext_custom_open").map((m: { lines: string[] }) => m.lines[0])).toEqual([
      "f1",
      "f2",
    ]);
    ctx.dispose();
  });
});

describe("createExtensionUIContext — custom overlay focus", () => {
  interface FocusProbe {
    focused: boolean;
    focusAtRender: boolean[];
    render(width: number): string[];
    invalidate(): void;
    dispose(): void;
  }

  const makeFocusProbe = (): FocusProbe => {
    const probe: FocusProbe = {
      focused: false,
      focusAtRender: [],
      render: () => {
        probe.focusAtRender.push(probe.focused);
        return ["row"];
      },
      invalidate: () => {},
      dispose: () => {},
    };
    return probe;
  };

  const openEvent = (state: RecordedBridge) =>
    state.postEventCalls.find((m: { kind?: string }) => m.kind === "ext_custom_open") as
      | { overlayId: string; lines: string[] }
      | undefined;

  it("sets focused on a Focusable component before its first render and leaves other components untouched", () => {
    const probe = makeFocusProbe();
    const plain = { render: () => ["row"], invalidate: () => {}, dispose: () => {} };
    const plainBridge = makeBridge();

    void createExtensionUIContext(makeBridge().bridge).custom(() => probe);
    void createExtensionUIContext(plainBridge.bridge).custom(() => plain);

    expect(probe.focused).toBe(true);
    expect(probe.focusAtRender[0]).toBe(true);
    expect(openEvent(plainBridge.state)).toBeDefined();
    expect("focused" in plain).toBe(false);
  });

  it("makes a pi-tui Input emit its cursor marker in the lines of ext_custom_open", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    const input = new Input();

    void ctx.custom(() => input);

    expect(input.focused).toBe(true);
    expect(openEvent(state)?.lines.join("\n")).toContain(CURSOR_MARKER);
  });

  it("draws a pi-tui Input without focus at one width and shows its cursor as one reversed cell", () => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    const input = new Input();
    for (const ch of "typed") input.handleInput(ch);
    const widths: number[] = [];

    void ctx.custom(() => ({
      render: (width: number) => {
        widths.push(width);
        return input.render(width);
      },
      invalidate: () => {},
    }));

    expect(input.focused).toBe(false);
    expect(new Set(widths).size).toBe(1);
    const reversed = (openEvent(state)?.lines ?? []).flatMap((line) =>
      splitReverseVideo(line)
        .filter((run) => run.reverse)
        .map((run) => run.text),
    );
    expect(reversed).toEqual([" "]);
  });

  it("moves focus when the factory's tui.setFocus targets another component and clears it on null", () => {
    const ctx = createExtensionUIContext(makeBridge().bridge);
    const first = makeFocusProbe();
    const second = makeFocusProbe();
    let tui: { setFocus(component: unknown): void } | undefined;

    void ctx.custom((stubTui: { setFocus(component: unknown): void }) => {
      tui = stubTui;
      return first;
    });
    expect(first.focused).toBe(true);

    tui?.setFocus(second);
    expect(first.focused).toBe(false);
    expect(second.focused).toBe(true);

    tui?.setFocus(null);
    expect(second.focused).toBe(false);
  });

  it("clears focus when the overlay closes", async () => {
    const ctx = createExtensionUIContext(makeBridge().bridge);
    const probe = makeFocusProbe();
    let done: ((result: unknown) => void) | undefined;

    const result = ctx.custom((_tui: unknown, _theme: unknown, _kb: unknown, d: typeof done) => {
      done = d;
      return probe;
    });
    expect(probe.focused).toBe(true);

    done?.("closed");
    await expect(result).resolves.toBe("closed");
    expect(probe.focused).toBe(false);
  });
});

describe("createExtensionUIContext — overlay paste", () => {
  const BEGIN = "\x1b[200~";
  const END = "\x1b[201~";
  const noMods = { ctrl: false, alt: false, shift: false, meta: false };

  const openOverlay = (component: Record<string, unknown>) => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    void ctx.custom(() => component as never);
    const open = state.postEventCalls.find(
      (m: { kind?: string }) => m.kind === "ext_custom_open",
    ) as { overlayId: string };
    return { ctx, state, overlayId: open.overlayId };
  };

  const recorder = () => {
    const inputs: string[] = [];
    const component = {
      render: () => ["row"],
      invalidate: () => {},
      dispose: () => {},
      handleInput: (data: string) => inputs.push(data),
    };
    return { inputs, component };
  };

  it("delivers pasted text to handleInput as one bracketed paste", () => {
    const { inputs, component } = recorder();
    const { ctx, overlayId } = openOverlay(component);

    ctx.handleOverlayPaste(overlayId, "hello world");

    expect(inputs).toEqual([`${BEGIN}hello world${END}`]);
  });

  it("keeps newlines and tabs of the pasted text", () => {
    const { inputs, component } = recorder();
    const { ctx, overlayId } = openOverlay(component);

    ctx.handleOverlayPaste(overlayId, "a\nb\r\nc\td");

    expect(inputs).toEqual([`${BEGIN}a\nb\r\nc\td${END}`]);
  });

  it("drops escape and other control characters from the pasted text", () => {
    const { inputs, component } = recorder();
    const { ctx, overlayId } = openOverlay(component);

    ctx.handleOverlayPaste(overlayId, "a\x07b\x00c\x7fd\x9be\x1b[201~f");

    expect(inputs).toEqual([`${BEGIN}abcde[201~f${END}`]);
  });

  it("ignores an empty paste and a paste that is empty after cleaning", () => {
    const { inputs, component } = recorder();
    const { ctx, state, overlayId } = openOverlay(component);
    const postsBefore = state.postEventCalls.length;

    ctx.handleOverlayPaste(overlayId, "");
    ctx.handleOverlayPaste(overlayId, "\x1b\x07");

    expect(inputs).toEqual([]);
    expect(state.postEventCalls).toHaveLength(postsBefore);
  });

  it("ignores a paste for an unknown overlay and for a component without handleInput", () => {
    const { inputs, component } = recorder();
    const { ctx } = openOverlay(component);
    const bare = openOverlay({ render: () => ["row"], invalidate: () => {}, dispose: () => {} });

    expect(() => ctx.handleOverlayPaste("no-such-overlay", "x")).not.toThrow();
    expect(() => bare.ctx.handleOverlayPaste(bare.overlayId, "x")).not.toThrow();
    expect(inputs).toEqual([]);
  });

  it("re-renders the overlay after a paste", () => {
    const { component } = recorder();
    const { ctx, state, overlayId } = openOverlay(component);

    ctx.handleOverlayPaste(overlayId, "x");

    const last = state.postEventCalls[state.postEventCalls.length - 1];
    expect(last).toMatchObject({ kind: "ext_custom_update", overlayId });
  });

  it("does not re-render an overlay that the paste closed", () => {
    let done: ((result: unknown) => void) | undefined;
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    void ctx.custom((_tui: unknown, _theme: unknown, _kb: unknown, d: typeof done) => {
      done = d;
      return {
        render: () => ["row"],
        invalidate: () => {},
        dispose: () => {},
        handleInput: () => done?.("closed"),
      };
    });
    const open = state.postEventCalls.find(
      (m: { kind?: string }) => m.kind === "ext_custom_open",
    ) as { overlayId: string };

    ctx.handleOverlayPaste(open.overlayId, "x");

    const kinds = state.postEventCalls.map((m: { kind?: string }) => m.kind);
    expect(kinds).toContain("ext_custom_close");
    expect(kinds).not.toContain("ext_custom_update");
  });

  it("puts pasted text into the value of a pi-tui Input", () => {
    const input = new Input();
    const { ctx, overlayId } = openOverlay(input as never);

    ctx.handleOverlayPaste(overlayId, "https://example.com/a?b=1");

    expect(input.getValue()).toBe("https://example.com/a?b=1");
  });

  it("puts a multi-line paste into a pi-tui Input without typing Enter", () => {
    const input = new Input();
    const onSubmit = vi.fn();
    input.onSubmit = onSubmit;
    const { ctx, overlayId } = openOverlay(input as never);

    ctx.handleOverlayPaste(overlayId, "line1\nline2\r\nline3");

    expect(input.getValue()).toBe("line1line2line3");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("inserts a paste that contains an end marker as one piece of text", () => {
    const input = new Input();
    const { ctx, overlayId } = openOverlay(input as never);

    ctx.handleOverlayPaste(overlayId, "ab\x1b[201~cd");

    expect(input.getValue(), "an embedded end marker must not split the paste").toBe("ab[201~cd");
  });

  it("leaves the Input accepting typed keys after a paste", () => {
    const input = new Input();
    const { ctx, overlayId } = openOverlay(input as never);

    ctx.handleOverlayPaste(overlayId, "ab");
    ctx.handleOverlayKey(overlayId, "c", noMods);

    expect(input.getValue()).toBe("abc");
  });
});

describe("createExtensionUIContext — overlay text from an IME", () => {
  const openOverlay = (component: Record<string, unknown>) => {
    const { bridge, state } = makeBridge();
    const ctx = createExtensionUIContext(bridge);
    void ctx.custom(() => component as never);
    const open = state.postEventCalls.find(
      (m: { kind?: string }) => m.kind === "ext_custom_open",
    ) as { overlayId: string };
    return { ctx, state, overlayId: open.overlayId };
  };

  const recorder = () => {
    const inputs: string[] = [];
    return {
      inputs,
      component: {
        render: () => ["row"],
        invalidate: () => {},
        dispose: () => {},
        handleInput: (data: string) => inputs.push(data),
      },
    };
  };

  it("hands the committed text to handleInput as it is, in one piece", () => {
    const { inputs, component } = recorder();
    const { ctx, overlayId } = openOverlay(component);

    ctx.handleOverlayText(overlayId, "日本語");

    expect(inputs).toEqual(["日本語"]);
  });

  it("removes every control character, including a line feed, a carriage return and a tab", () => {
    const { inputs, component } = recorder();
    const { ctx, overlayId } = openOverlay(component);

    ctx.handleOverlayText(overlayId, "あ\nい\rう\tえ\x1b[31mお\x7fか\x9bき");

    expect(inputs).toEqual(["あいうえ[31mおかき"]);
  });

  it("ignores empty text and text that is empty once cleaned", () => {
    const { inputs, component } = recorder();
    const { ctx, state, overlayId } = openOverlay(component);
    const postsBefore = state.postEventCalls.length;

    ctx.handleOverlayText(overlayId, "");
    ctx.handleOverlayText(overlayId, "\r\n\x1b");

    expect(inputs).toEqual([]);
    expect(state.postEventCalls).toHaveLength(postsBefore);
  });

  it("ignores text for an unknown overlay and for a component without handleInput", () => {
    const { component } = recorder();
    const { ctx } = openOverlay(component);
    const bare = openOverlay({ render: () => ["row"], invalidate: () => {}, dispose: () => {} });

    expect(() => ctx.handleOverlayText("no-such-overlay", "あ")).not.toThrow();
    expect(() => bare.ctx.handleOverlayText(bare.overlayId, "あ")).not.toThrow();
  });

  it("re-renders the overlay after the text", () => {
    const { component } = recorder();
    const { ctx, state, overlayId } = openOverlay(component);

    ctx.handleOverlayText(overlayId, "あ");

    const last = state.postEventCalls[state.postEventCalls.length - 1];
    expect(last).toMatchObject({ kind: "ext_custom_update", overlayId });
  });

  it("puts the text into the value of a pi-tui Input and shows it", () => {
    const input = new Input();
    const { ctx, state, overlayId } = openOverlay(input as never);

    ctx.handleOverlayText(overlayId, "日本語");

    expect(input.getValue()).toBe("日本語");
    const last = state.postEventCalls[state.postEventCalls.length - 1] as { lines: string[] };
    expect(stripTerminalSequences(last.lines.join("\n"))).toContain("日本語");
  });

  it("does not submit a pi-tui Input when the text ends in a line break", () => {
    const input = new Input();
    const onSubmit = vi.fn();
    input.onSubmit = onSubmit;
    const { ctx, overlayId } = openOverlay(input as never);

    ctx.handleOverlayText(overlayId, "あい\r\n");

    expect(input.getValue()).toBe("あい");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("inserts text after typed keys, at the cursor", () => {
    const input = new Input();
    const { ctx, overlayId } = openOverlay(input as never);

    ctx.handleOverlayKey(overlayId, "a", { ctrl: false, alt: false, shift: false, meta: false });
    ctx.handleOverlayText(overlayId, "あ");
    ctx.handleOverlayKey(overlayId, "b", { ctrl: false, alt: false, shift: false, meta: false });

    expect(input.getValue()).toBe("aあb");
  });
});
