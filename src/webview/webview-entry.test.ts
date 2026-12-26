// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MsgBus,
  KIND_OWNER,
  PRESTAGE_KINDS,
  BRIDGE_HANDLED_KINDS,
  EXPECTED_HANDLED_KINDS,
  assertBusCoverage,
  processMessage,
  setInputPreservingAttachments,
  createNoModeOption,
  splitPrefixBody,
  inputAcceptsInjection,
  buildPrefixString,
  makeTurnCopyBtn,
  makeCopySessionIdBtn,
  syncCopySessionIdBtn,
  seedSurfaceState,
  createSurfaceFocusReporter,
  wireSurfaceFocusReporting,
  createItemPickerClose,
  dismissItemPicker,
  routeRelayKey,
  applyRelayKey,
  modelPickerDetail,
  modelPickerRow,
  buildStatusBar,
  refreshStatusBar,
  applyWorktreeBindings,
  buildCheckpointBar,
  buildTodolist,
  renderItemPickerRow,
  buildExtWidgetAboveContainer,
  clearCacheWarmingLabel,
  buildExtWidgetContainer,
  EXT_WIDGET_MAX_ROWS,
  refreshExtWidget,
  registerCustomOverlay,
  type RelayKeyTarget,
  type KindOwner,
  type PipelineDeps,
} from "./webview-entry.ts";
import type { ViewBoundMsg, HostBoundMsg } from "./protocol.ts";
import { OverlayCustom } from "./overlays.ts";
import { setDisplayedSession } from "./renderers.ts";
import { mergeInjectedText } from "./composer-prefix.ts";

describe("inputAcceptsInjection", () => {
  it("always accepts an injection that is not marked ifEmpty", () => {
    expect(inputAcceptsInjection("draft", false)).toBe(true);
    expect(inputAcceptsInjection("draft", undefined)).toBe(true);
  });

  it("accepts an ifEmpty injection only when nothing but selector prefixes is typed", () => {
    expect(inputAcceptsInjection("", true)).toBe(true);
    expect(inputAcceptsInjection("   ", true)).toBe(true);
    expect(inputAcceptsInjection("pj:docs mode:plan ", true)).toBe(true);
    expect(inputAcceptsInjection("pj:docs a question", true)).toBe(false);
    expect(inputAcceptsInjection("a question", true)).toBe(false);
  });
});

function noopDeps(over: Partial<PipelineDeps> = {}): PipelineDeps {
  return {
    bus: new MsgBus(),
    bridgeDispatch: () => {},
    requestUpdate: () => {},
    cacheToolPreRendered: () => {},
    ensurePreRenderedFallback: () => {},
    onUnhandled: () => {},
    ...over,
  };
}

describe("MsgBus", () => {
  it("runs multiple handlers for one kind in registration order", () => {
    const bus = new MsgBus();
    const seen: number[] = [];
    bus.register("snapshot", () => seen.push(1));
    bus.register("snapshot", () => seen.push(2));
    bus.dispatch({ kind: "snapshot" } as ViewBoundMsg);
    expect(seen).toEqual([1, 2]);
  });

  it("has()/kinds() reflect registrations and dispatch no-ops for unknown kinds", () => {
    const bus = new MsgBus();
    bus.register("tabs", () => {});
    expect(bus.has("tabs")).toBe(true);
    expect(bus.has("confirm")).toBe(false);
    expect(bus.kinds()).toEqual(["tabs"]);
    expect(() => bus.dispatch({ kind: "confirm" } as ViewBoundMsg)).not.toThrow();
  });
});

describe("processMessage pipeline", () => {
  it("is a no-op for a missing / kind-less message", () => {
    const bridgeDispatch = vi.fn();
    processMessage(undefined, noopDeps({ bridgeDispatch }));
    processMessage({} as ViewBoundMsg, noopDeps({ bridgeDispatch }));
    expect(bridgeDispatch).not.toHaveBeenCalled();
  });

  it("runs the fixed order cache → bridge → bus → requestUpdate for tool_begin", () => {
    const order: string[] = [];
    const bus = new MsgBus();
    bus.register("tool_begin", () => order.push("bus"));
    processMessage(
      { kind: "tool_begin" } as ViewBoundMsg,
      noopDeps({
        bus,
        cacheToolPreRendered: () => order.push("cache"),
        bridgeDispatch: () => order.push("bridge"),
        requestUpdate: () => order.push("requestUpdate"),
      }),
    );
    expect(order).toEqual(["cache", "bridge", "bus", "requestUpdate"]);
  });

  it("calls ensurePreRenderedFallback only when a preRendered payload is present", () => {
    const withPayload: string[] = [];
    processMessage(
      { kind: "tool_done", preRenderedResult: {}, tool: "read" } as unknown as ViewBoundMsg,
      noopDeps({ ensurePreRenderedFallback: (t) => withPayload.push(t) }),
    );
    expect(withPayload).toEqual(["read"]);

    const without: string[] = [];
    processMessage(
      { kind: "tool_done", tool: "read" } as unknown as ViewBoundMsg,
      noopDeps({ ensurePreRenderedFallback: (t) => without.push(t) }),
    );
    expect(without).toEqual([]);
  });

  it("hands tool_delta to the cache pre-stage, which is a pre-stage kind, and does not ask for a fallback renderer", () => {
    expect(PRESTAGE_KINDS.has("tool_delta")).toBe(true);
    const cached: unknown[] = [];
    const fallback = vi.fn();
    const msg = { kind: "tool_delta", tool: "codemode" } as unknown as ViewBoundMsg;
    processMessage(
      msg,
      noopDeps({
        cacheToolPreRendered: (m) => cached.push(m),
        ensurePreRenderedFallback: fallback,
      }),
    );
    expect(cached).toEqual([msg]);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("fires requestUpdate for a RERENDER kind but not for a non-RERENDER kind", () => {
    const rerender = vi.fn();
    processMessage({ kind: "snapshot" } as ViewBoundMsg, noopDeps({ requestUpdate: rerender }));
    expect(rerender).toHaveBeenCalledTimes(1);
    rerender.mockClear();
    processMessage({ kind: "confirm" } as ViewBoundMsg, noopDeps({ requestUpdate: rerender }));
    expect(rerender).not.toHaveBeenCalled();
  });

  it("warns (S4) only for a kind neither the bus nor a bridge handles", () => {
    const bus = new MsgBus();
    const warned: string[] = [];
    const deps = () => noopDeps({ bus, onUnhandled: (k) => warned.push(k) });

    processMessage({ kind: "confirm" } as ViewBoundMsg, deps());
    processMessage({ kind: "chunk_start" } as ViewBoundMsg, deps());
    bus.register("confirm", () => {});
    processMessage({ kind: "confirm" } as ViewBoundMsg, deps());

    expect(warned).toEqual(["confirm"]);
  });
});

describe("kind classification", () => {
  it("every KIND_OWNER value is a valid owner (structural — no absolute totals)", () => {
    const valid: ReadonlySet<KindOwner> = new Set([
      "entry",
      "tabs",
      "auth",
      "tools",
      "providers",
      "settings",
      "completion",
      "bridge-only",
    ]);
    for (const owner of Object.values(KIND_OWNER)) {
      expect(valid.has(owner)).toBe(true);
    }
  });

  it("EXPECTED_HANDLED_KINDS = kinds whose owner is not bridge-only and not pre-stage", () => {
    for (const k of EXPECTED_HANDLED_KINDS) {
      expect(KIND_OWNER[k as keyof typeof KIND_OWNER]).not.toBe("bridge-only");
      expect(PRESTAGE_KINDS.has(k)).toBe(false);
    }
    for (const k of Object.keys(KIND_OWNER) as (keyof typeof KIND_OWNER)[]) {
      const shouldHandle = KIND_OWNER[k] !== "bridge-only" && !PRESTAGE_KINDS.has(k);
      expect(EXPECTED_HANDLED_KINDS.has(k)).toBe(shouldHandle);
    }
  });

  it("BRIDGE_HANDLED_KINDS covers every bridge-only kind and every pre-stage kind", () => {
    for (const [k, owner] of Object.entries(KIND_OWNER)) {
      if (owner === "bridge-only") expect(BRIDGE_HANDLED_KINDS.has(k)).toBe(true);
    }
    for (const k of PRESTAGE_KINDS) expect(BRIDGE_HANDLED_KINDS.has(k)).toBe(true);
  });
});

describe("assertBusCoverage", () => {
  const fullBus = () => {
    const bus = new MsgBus();
    for (const k of EXPECTED_HANDLED_KINDS) bus.register(k as ViewBoundMsg["kind"], () => {});
    return bus;
  };

  it("passes when exactly the expected kinds are registered", () => {
    expect(() => assertBusCoverage(fullBus())).not.toThrow();
  });

  it("throws (missing) when an expected kind is not registered", () => {
    const bus = new MsgBus();
    for (const k of [...EXPECTED_HANDLED_KINDS].slice(1)) {
      bus.register(k as ViewBoundMsg["kind"], () => {});
    }
    expect(() => assertBusCoverage(bus)).toThrow(/missing/);
  });

  it("throws (unexpected) when a bridge-only kind leaks into the bus", () => {
    const bus = fullBus();
    bus.register("chunk_start", () => {});
    expect(() => assertBusCoverage(bus)).toThrow(/unexpected/);
  });
});

describe("seedSurfaceState (P4 U-P2)", () => {
  it("W4: calls setState({v:1, tabId}) once for a non-empty tabId", () => {
    const setState = vi.fn();
    seedSurfaceState({ setState }, "tab-B");
    expect(setState).toHaveBeenCalledTimes(1);
    expect(setState).toHaveBeenCalledWith({ v: 1, tabId: "tab-B" });
  });

  it("W4: does not call setState for an empty tabId (sidebar face)", () => {
    const setState = vi.fn();
    seedSurfaceState({ setState }, "");
    expect(setState).not.toHaveBeenCalled();
  });
});

describe("setInputPreservingAttachments", () => {
  it("passes rebuilt text and the editor attachment array", () => {
    const attachments = [{ id: "image-1" }];
    const editor = document.createElement("message-editor") as HTMLElement & {
      attachments: typeof attachments;
    };
    const textarea = document.createElement("textarea");
    editor.attachments = attachments;
    editor.appendChild(textarea);
    const setInput = vi.fn();

    expect(setInputPreservingAttachments(textarea, "rebuilt text", { setInput })).toBe(true);
    expect(setInput).toHaveBeenCalledOnce();
    expect(setInput.mock.calls[0]![0]).toBe("rebuilt text");
    expect(setInput.mock.calls[0]![1]).toBe(attachments);
  });

  it("calls the after-write hook once, after setInput", () => {
    const editor = document.createElement("message-editor") as HTMLElement & {
      attachments: unknown[];
    };
    const textarea = document.createElement("textarea");
    editor.attachments = [];
    editor.appendChild(textarea);
    const order: string[] = [];
    const setInput = vi.fn(() => order.push("setInput"));
    const afterWrite = vi.fn(() => order.push("afterWrite"));

    expect(setInputPreservingAttachments(textarea, "rebuilt text", { setInput }, afterWrite)).toBe(
      true,
    );
    expect(order).toEqual(["setInput", "afterWrite"]);
  });

  it("does not call the after-write hook when nothing was written", () => {
    const textarea = document.createElement("textarea");
    const afterWrite = vi.fn();

    expect(
      setInputPreservingAttachments(textarea, "rebuilt text", { setInput: vi.fn() }, afterWrite),
    ).toBe(false);
    expect(afterWrite).not.toHaveBeenCalled();
  });

  it("does not update when the textarea has no message-editor ancestor", () => {
    const textarea = document.createElement("textarea");
    const setInput = vi.fn();

    expect(setInputPreservingAttachments(textarea, "rebuilt text", { setInput })).toBe(false);
    expect(setInput).not.toHaveBeenCalled();
  });

  it("passes the editor-owned empty attachment array unchanged", () => {
    const attachments: unknown[] = [];
    const editor = document.createElement("message-editor") as HTMLElement & {
      attachments: typeof attachments;
    };
    const textarea = document.createElement("textarea");
    editor.attachments = attachments;
    editor.appendChild(textarea);
    const setInput = vi.fn();

    expect(setInputPreservingAttachments(textarea, "rebuilt text", { setInput })).toBe(true);
    expect(setInput).toHaveBeenCalledOnce();
    expect(setInput.mock.calls[0]![1]).toBe(attachments);
  });
});

describe("mode prefix selection", () => {
  it("creates a selectable empty-value no-mode option", () => {
    const option = createNoModeOption();

    expect(option.value).toBe("");
    expect(option.textContent).toBe("(none)");
    expect(option.disabled).toBe(false);
  });

  it("omits only the leading mode prefix for no-mode", () => {
    const { prefixes, body } = splitPrefixBody(
      "pj:pi-studio-dev mode:plan role:reviewer inspect mode:debug",
    );
    const rebuilt = buildPrefixString("pi-studio-dev", "", prefixes.get("role")) + body;

    expect(rebuilt).toBe("pj:pi-studio-dev role:reviewer inspect mode:debug");
  });

  it("adds the selected mode prefix", () => {
    expect(buildPrefixString("pi-studio-dev", "plan", "reviewer")).toBe(
      "pj:pi-studio-dev mode:plan role:reviewer ",
    );
  });
});

describe("mergeInjectedText", () => {
  it("takes each injected prefix over the base's, keeps the base's role, and joins the bodies with one space", () => {
    const { prefixes, body } = mergeInjectedText(
      "pj:aa mode:ask role:rev draft",
      "mode:plan pj:bb hello",
      false,
    );

    expect([...prefixes]).toEqual([
      ["pj", "bb"],
      ["mode", "plan"],
      ["role", "rev"],
    ]);
    expect(body).toBe("draft hello");
  });

  it("drops the base's role and body when the injected text replaces the draft", () => {
    const { prefixes, body } = mergeInjectedText("pj:aa mode:ask role:rev draft", "hello", true);

    expect([...prefixes]).toEqual([
      ["pj", "aa"],
      ["mode", "ask"],
    ]);
    expect(body).toBe("hello");
  });

  it("takes an injected role when the injected text replaces the draft", () => {
    const { prefixes } = mergeInjectedText("pj:aa ", 'role:"code reviewer" hello', true);

    expect([...prefixes]).toEqual([
      ["pj", "aa"],
      ["role", "code reviewer"],
    ]);
  });

  it("adds no space after a body that already ends in one, and none when either body is empty", () => {
    expect(mergeInjectedText("pj:aa look ", "here", false).body).toBe("look here");
    expect(mergeInjectedText("pj:aa ", "here", false).body).toBe("here");
    expect(mergeInjectedText("pj:aa look", "pj:bb ", false).body).toBe("look");
  });
});

describe("copy-turn recalculation (B6-a)", () => {
  function makeAssistantMsg(content: string): HTMLElement {
    const el = document.createElement("assistant-message");
    (el as any).message = { role: "assistant", content: [] };
    const container = document.createElement("div");
    container.className = "flex flex-col gap-3";
    const mb = document.createElement("markdown-block") as any;
    mb.content = content;
    container.appendChild(mb);
    el.appendChild(container);
    return el;
  }

  it("recomputes the turn at click time, picking up tool-loop growth added after the button was created", () => {
    document.body.innerHTML = "";
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);

    const a1 = makeAssistantMsg("first");
    document.body.appendChild(a1);

    const btn = makeTurnCopyBtn(a1);
    a1.appendChild(btn);

    const a2 = makeAssistantMsg("second");
    const a3 = makeAssistantMsg("third");
    document.body.appendChild(a2);
    document.body.appendChild(a3);

    btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0]![0] as string;
    expect(copied).toContain("first");
    expect(
      copied,
      'the button was created while the turn was still just [a1]; a stale-closure implementation captures that single-element turn and copies only "first"',
    ).toContain("second");
    expect(copied).toContain("third");
  });
});

describe("the Copy session ID button", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete (navigator as any).clipboard;
    setDisplayedSession("");
  });

  it("writes the id of the session shown once, and opens no card", async () => {
    setDisplayedSession("session-7");
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const showCard = vi.fn();
    const btn = makeCopySessionIdBtn(showCard);

    btn.click();
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledExactlyOnceWith("session-7");
    expect(showCard).not.toHaveBeenCalled();
  });

  it("reads the session shown when it is clicked, not the one shown when it was made", async () => {
    setDisplayedSession("session-1");
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const btn = makeCopySessionIdBtn(vi.fn());

    setDisplayedSession("session-2");
    btn.click();

    expect(writeText).toHaveBeenCalledExactlyOnceWith("session-2");
  });

  it("shows a check for a moment after the write, then the icon again", async () => {
    vi.useFakeTimers();
    setDisplayedSession("session-7");
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const btn = makeCopySessionIdBtn(vi.fn());
    expect(btn.querySelector("svg")).not.toBeNull();

    btn.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(btn.textContent).toBe("✓");
    expect(btn.querySelector("svg")).toBeNull();
    await vi.advanceTimersByTimeAsync(1200);
    expect(btn.textContent).toBe("");
    expect(btn.querySelector("svg")).not.toBeNull();
  });

  it("hands the id to the card when the clipboard refuses the write", async () => {
    setDisplayedSession("session-7");
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    const showCard = vi.fn();
    const btn = makeCopySessionIdBtn(showCard);

    btn.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(showCard).toHaveBeenCalledExactlyOnceWith("session-7");
    expect(btn.querySelector("svg")).not.toBeNull();
  });

  it("hands the id to the card when there is no clipboard", () => {
    setDisplayedSession("session-7");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const showCard = vi.fn();
    const btn = makeCopySessionIdBtn(showCard);

    btn.click();

    expect(showCard).toHaveBeenCalledExactlyOnceWith("session-7");
  });

  it("does nothing while no session is shown", () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const showCard = vi.fn();
    const btn = makeCopySessionIdBtn(showCard);

    btn.click();

    expect(writeText).not.toHaveBeenCalled();
    expect(showCard).not.toHaveBeenCalled();
  });

  it("is hidden when made, shown while a session is shown, and hidden again without one", () => {
    const btn = makeCopySessionIdBtn(vi.fn());
    expect(btn.style.display).toBe("none");

    setDisplayedSession("session-7");
    syncCopySessionIdBtn(btn);
    expect(btn.style.display).toBe("inline-flex");

    setDisplayedSession("");
    syncCopySessionIdBtn(btn);
    expect(btn.style.display).toBe("none");
  });
});

describe("createSurfaceFocusReporter", () => {
  it("posts on the leading edge and drops a call that lands inside the throttle window", () => {
    const posted: unknown[] = [];
    let t = 0;
    const report = createSurfaceFocusReporter(
      (msg) => posted.push(msg),
      () => t,
    );

    report();
    t = 100;
    report();
    t = 150;
    report();

    expect(posted).toEqual([{ kind: "surface_focus" }, { kind: "surface_focus" }]);
  });
});

describe("wireSurfaceFocusReporting", () => {
  it("registers on both window focus and document pointerdown (capture), each posting surface_focus", () => {
    const winHandlers: Record<string, () => void> = {};
    const docHandlers: Record<string, (() => void) | undefined> = {};
    const win = {
      addEventListener: (kind: string, fn: () => void) => {
        winHandlers[kind] = fn;
      },
    };
    const capturePassed: unknown[] = [];
    const doc = {
      addEventListener: (kind: string, fn: () => void, capture?: unknown) => {
        docHandlers[kind] = fn;
        capturePassed.push(capture);
      },
    };
    const posted: unknown[] = [];
    let t = 0;

    wireSurfaceFocusReporting(
      win as unknown as Window,
      doc as unknown as Document,
      (msg) => posted.push(msg),
      () => t,
    );

    expect(winHandlers.focus).toBeTypeOf("function");
    expect(docHandlers.pointerdown).toBeTypeOf("function");
    expect(capturePassed).toEqual([true]);

    winHandlers.focus?.();
    t = 1000;
    docHandlers.pointerdown?.();

    expect(posted).toEqual([{ kind: "surface_focus" }, { kind: "surface_focus" }]);
  });
});

describe("createItemPickerClose", () => {
  function pickerDeps(pendingId: string) {
    const posts: HostBoundMsg[] = [];
    const takePickerId = vi.fn(() => pendingId);
    const resetPosition = vi.fn();
    const focusInput = vi.fn();
    const close = createItemPickerClose({
      post: (m) => posts.push(m),
      takePickerId,
      resetPosition,
      focusInput,
    });
    return { posts, takePickerId, resetPosition, focusInput, close };
  }

  it("posts overlay_focus with active false exactly once", () => {
    const { posts, close } = pickerDeps("resume-3");

    close();

    expect(posts.filter((m) => m.kind === "overlay_focus")).toEqual([
      { kind: "overlay_focus", active: false },
    ]);
  });

  it("posts overlay_focus false even when no pick is pending", () => {
    const { posts, close } = pickerDeps("");

    close();

    expect(posts.filter((m) => m.kind === "overlay_focus")).toEqual([
      { kind: "overlay_focus", active: false },
    ]);
  });

  it("posts the pending cancel pick and calls each dependency once", () => {
    const { posts, takePickerId, resetPosition, focusInput, close } = pickerDeps("resume-3");

    close();

    expect(posts.filter((m) => m.kind === "pick_item")).toEqual([
      { kind: "pick_item", pickerId: "resume-3", itemId: "__cancel__" },
    ]);
    expect(takePickerId).toHaveBeenCalledTimes(1);
    expect(resetPosition).toHaveBeenCalledTimes(1);
    expect(focusInput).toHaveBeenCalledTimes(1);
  });
});

describe("relayed overlay keys", () => {
  function target(): RelayKeyTarget & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      moveDown: () => calls.push("moveDown"),
      moveUp: () => calls.push("moveUp"),
      accept: () => calls.push("accept"),
      close: () => calls.push("close"),
    };
  }
  function deps(over: Partial<Parameters<typeof routeRelayKey>[0]> = {}) {
    return {
      itemPickerOpen: false,
      itemPicker: target(),
      modalOpen: false,
      slashActive: false,
      slash: target(),
      fileActive: false,
      file: target(),
      modelPickerOpen: false,
      modelPicker: target(),
      ...over,
    };
  }

  it("routes to the item picker when it is open, so a picker raised over the tree overlay still takes the key", () => {
    const d = deps({ itemPickerOpen: true, modalOpen: true });
    expect(routeRelayKey(d)).toBe(d.itemPicker);
  });

  it("drops the key while a modal overlay is up and no item picker is open, since modals handle their own keyboard", () => {
    expect(routeRelayKey(deps({ modalOpen: true, modelPickerOpen: true }))).toBeNull();
  });

  it("prefers the slash completion over the file completion and the model picker", () => {
    const d = deps({ slashActive: true, fileActive: true, modelPickerOpen: true });
    expect(routeRelayKey(d)).toBe(d.slash);
  });

  it("drops the key when nothing is open", () => {
    expect(routeRelayKey(deps())).toBeNull();
  });

  it("maps each relayed key name onto the matching action", () => {
    const t = target();
    for (const k of ["ArrowDown", "ArrowUp", "Accept", "Escape"]) applyRelayKey(k, t);
    expect(t.calls).toEqual(["moveDown", "moveUp", "accept", "close"]);
  });

  it("does nothing for an unknown key name or a dropped route", () => {
    const t = target();
    applyRelayKey("PageDown", t);
    applyRelayKey("Escape", null);
    expect(t.calls).toEqual([]);
  });
});

describe("host-driven item picker dismissal", () => {
  function make(pending: string) {
    let id = pending;
    const seenAtClose: string[] = [];
    const dismiss = dismissItemPicker({
      pendingPickerId: () => id,
      clearPendingPickerId: () => {
        id = "";
      },
      close: () => seenAtClose.push(id),
    });
    return { dismiss, seenAtClose, current: () => id };
  }

  it("clears the pending pick before closing, so the close cannot echo a cancel back to the host", () => {
    const { dismiss, seenAtClose } = make("resume");
    dismiss("resume");
    expect(seenAtClose).toEqual([""]);
  });

  it("closes an unnamed dismissal against whatever picker is pending", () => {
    const { dismiss, seenAtClose, current } = make("resume");
    dismiss(undefined);
    expect(seenAtClose).toHaveLength(1);
    expect(current()).toBe("");
  });

  it("leaves a picker opened by another flow alone when the dismissal names a different dialog", () => {
    const { dismiss, seenAtClose, current } = make("resume");
    dismiss("tree");
    expect(seenAtClose).toEqual([]);
    expect(current()).toBe("resume");
  });

  it("does nothing when no pick is pending", () => {
    const { dismiss, seenAtClose } = make("");
    dismiss(undefined);
    expect(seenAtClose).toEqual([]);
  });
});

describe("modelPickerDetail", () => {
  it.each([
    [undefined, "unknown"],
    [0, "unknown"],
    [4096, "4K"],
    [200000, "200K"],
    [1048576, "1049K"],
  ])("renders a context window of %s as %s", (contextWindow, expected) => {
    expect(modelPickerDetail({ id: "m", provider: "p", contextWindow })).toBe(expected);
  });

  it("keeps the reasoning and unavailable suffixes after the size", () => {
    expect(
      modelPickerDetail({ id: "m", provider: "p", contextWindow: 128000, reasoning: true }),
    ).toBe("128K · reasoning");
    expect(modelPickerDetail({ id: "m", provider: "p", reasoning: true, unavailable: true })).toBe(
      "unknown · reasoning · unavailable now",
    );
  });
});

describe("modelPickerRow", () => {
  const rowText = (el: HTMLElement) => Array.from(el.children).map((child) => child.textContent);

  it("prints the size of the window, and unknown for a model that declares none", () => {
    expect(rowText(modelPickerRow({ id: "m", provider: "p" }, undefined, false))).toEqual([
      "m",
      "unknown",
    ]);
    expect(
      rowText(modelPickerRow({ id: "m", provider: "p", contextWindow: 0 }, undefined, false)),
    ).toEqual(["m", "unknown"]);
    expect(
      rowText(modelPickerRow({ id: "m", provider: "p", contextWindow: 200000 }, undefined, false)),
    ).toEqual(["m", "200K"]);
  });

  it("marks the active model, but not an active model that is unavailable", () => {
    const model = { id: "m", provider: "p", contextWindow: 128000 };
    expect(rowText(modelPickerRow(model, "m", false))[0]).toBe("● m");
    expect(rowText(modelPickerRow(model, "other", false))[0]).toBe("m");
    expect(rowText(modelPickerRow({ ...model, unavailable: true }, "m", false))[0]).toBe("m");
  });

  it("follows the id with a name that has words the id lacks", () => {
    const named = { id: "minimax/minimax-m3", provider: "openrouter", contextWindow: 128000 };
    const el = modelPickerRow(
      { ...named, name: "MiniMax M3 [rasmus@openrouter, parasail]" },
      undefined,
      false,
    );
    expect(rowText(el)).toEqual([
      "minimax/minimax-m3 (MiniMax M3 [rasmus@openrouter, parasail])",
      "128K",
    ]);
    expect(el.firstElementChild?.children).toHaveLength(1);
  });

  it("keeps the active marker before the id and the name after it", () => {
    const model = {
      id: "gemini-3.1-flash-lite-image",
      provider: "google",
      name: "Nano Banana 2 Lite",
    };
    expect(rowText(modelPickerRow(model, model.id, false))[0]).toBe(
      "● gemini-3.1-flash-lite-image (Nano Banana 2 Lite)",
    );
  });

  it("shows nothing extra for a name that only restates the id", () => {
    const el = modelPickerRow(
      { id: "claude-sonnet-4-5", provider: "anthropic", name: "Claude Sonnet 4.5" },
      undefined,
      false,
    );
    expect(rowText(el)[0]).toBe("claude-sonnet-4-5");
    expect(el.firstElementChild?.children).toHaveLength(0);
    expect(rowText(modelPickerRow({ id: "m", provider: "p", name: "" }, undefined, false))[0]).toBe(
      "m",
    );
  });

  it("keeps the detail visible and ellipsizes the id and name when the row is narrow", () => {
    const el = modelPickerRow({ id: "m", provider: "p", name: "Work model" }, undefined, false);
    const label = el.children[0] as HTMLElement;
    expect(label.style.overflow).toBe("hidden");
    expect(label.style.textOverflow).toBe("ellipsis");
    expect((el.children[1] as HTMLElement).style.flexShrink).toBe("0");
    const plain = modelPickerRow({ id: "m", provider: "p" }, undefined, false);
    expect((plain.children[1] as HTMLElement).style.flexShrink).toBe("");
  });

  it("follows the id, and a distinct name, with the label", () => {
    const labelled = modelPickerRow(
      { id: "qwen3-8b", provider: "llama.cpp", label: "hf cache" },
      undefined,
      false,
    );
    expect(rowText(labelled)[0]).toBe("qwen3-8b · hf cache");
    expect(labelled.firstElementChild?.children).toHaveLength(1);
    expect((labelled.children[0] as HTMLElement).style.textOverflow).toBe("ellipsis");

    const both = modelPickerRow(
      { id: "m", provider: "p", name: "Work model", label: "preset" },
      "m",
      false,
    );
    expect(rowText(both)[0]).toBe("● m (Work model) · preset");
    expect(both.firstElementChild?.children).toHaveLength(2);
  });

  it("shows a label that contains markup as text", () => {
    const label = "<img src=x onerror=alert(1)>";
    const el = modelPickerRow({ id: "m", provider: "p", label }, undefined, false);
    expect(el.querySelector("img")).toBeNull();
    expect(rowText(el)[0]).toBe(`m · ${label}`);
  });

  it("shows a name that contains markup as text", () => {
    const name = "<img src=x onerror=alert(1)> <script>alert(2)</script>";
    const el = modelPickerRow({ id: "m", provider: "p", name }, undefined, false);
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("script")).toBeNull();
    expect(rowText(el)[0]).toBe(`m (${name})`);
  });

  it("shows the name of an unavailable model too", () => {
    const el = modelPickerRow(
      { id: "m", provider: "p", name: "Work model", unavailable: true },
      undefined,
      false,
    );
    expect(rowText(el)[0]).toBe("m (Work model)");
    expect(el.style.opacity).toBe("0.5");
  });

  it("dims an unavailable model and shows it is not selectable", () => {
    const el = modelPickerRow({ id: "m", provider: "p", unavailable: true }, undefined, false);
    expect(el.style.opacity).toBe("0.5");
    expect(el.style.cursor).toBe("not-allowed");
    expect(rowText(el)[1]).toBe("unknown · unavailable now");
  });
});

describe("status bar routed model", () => {
  const routed = { provider: "anthropic", id: "claude-sonnet-4-5" };

  function routedText(bar: HTMLElement): string {
    return bar.querySelector("#sdk-routed-model")?.textContent ?? "missing";
  }

  it("shows the physical model a virtual model routed to", () => {
    const bar = buildStatusBar();
    refreshStatusBar({ cwd: "/work", routedModel: routed });
    expect(routedText(bar)).toBe("→ anthropic/claude-sonnet-4-5");
  });

  it("shows no arrow when the snapshot has no routed model", () => {
    const bar = buildStatusBar();
    refreshStatusBar({ cwd: "/work" });
    expect(routedText(bar)).toBe("");
    expect(bar.textContent).not.toContain("→");
  });

  it("clears the label when a later snapshot has no routed model", () => {
    const bar = buildStatusBar();
    refreshStatusBar({ cwd: "/work", routedModel: routed });
    refreshStatusBar({ cwd: "/work" });
    expect(routedText(bar)).toBe("");
    expect(bar.querySelector<HTMLElement>("#sdk-routed-model")?.title).toBe("");
  });

  it("follows a change of the routed model", () => {
    const bar = buildStatusBar();
    refreshStatusBar({ cwd: "/work", routedModel: routed });
    refreshStatusBar({ cwd: "/work", routedModel: { provider: "openai", id: "gpt-x" } });
    expect(routedText(bar)).toBe("→ openai/gpt-x");
  });

  it("keeps the path, branch and context meter beside the label", () => {
    const bar = buildStatusBar();
    refreshStatusBar({
      cwd: "/work",
      branch: "main",
      context: { tokens: 10, window: 200000, percent: 12.5 },
      routedModel: routed,
    });
    expect(bar.textContent).toContain("/work (main)");
    expect(bar.textContent).toContain("12.5%/200K");
    expect(routedText(bar)).toBe("→ anthropic/claude-sonnet-4-5");
  });
});

describe("status bar worktree binding", () => {
  const bound = (extra: object = {}) => ({
    root: "/path/to/wt-b",
    name: "wt-b",
    branch: "feat",
    redirects: 2,
    stopped: false,
    ...extra,
  });
  const spanOf = (bar: HTMLElement) => bar.querySelector<HTMLElement>("#sdk-worktree")!;

  it("shows the name, branch and count of the session's worktree, with the path as title", () => {
    const bar = buildStatusBar();
    refreshStatusBar({ cwd: "/work", branch: "main", sessionId: "s1", worktree: bound() });
    expect(spanOf(bar).textContent).toBe("wt: wt-b (feat) · 2 redirected");
    expect(spanOf(bar).title).toBe("/path/to/wt-b");
    expect(spanOf(bar).style.display).toBe("");
  });

  it("keeps the working folder and branch of the window", () => {
    const bar = buildStatusBar();
    refreshStatusBar({ cwd: "/work", branch: "main", sessionId: "s1", worktree: bound() });
    expect(bar.textContent).toContain("/work (main)");
  });

  it("hides the span when the snapshot has no worktree", () => {
    const bar = buildStatusBar();
    refreshStatusBar({ cwd: "/work", sessionId: "s1", worktree: bound() });
    refreshStatusBar({ cwd: "/work", sessionId: "s1" });
    expect(spanOf(bar).style.display).toBe("none");
    expect(spanOf(bar).textContent).toBe("");
  });

  it("says a stopped binding's worktree was not found", () => {
    const bar = buildStatusBar();
    refreshStatusBar({
      cwd: "/work",
      sessionId: "s1",
      worktree: bound({ stopped: true, branch: undefined }),
    });
    expect(spanOf(bar).textContent).toBe("wt: wt-b (not found)");
  });

  it("follows session_bindings for the session it shows, ignores other sessions, and hides when its entry goes", () => {
    const bar = buildStatusBar();
    refreshStatusBar({ cwd: "/work", sessionId: "s1", worktree: bound({ redirects: 0 }) });

    applyWorktreeBindings({ s1: bound({ redirects: 3 }) });
    expect(spanOf(bar).textContent).toBe("wt: wt-b (feat) · 3 redirected");

    applyWorktreeBindings({ s2: bound({ name: "other", redirects: 9 }) });
    expect(spanOf(bar).style.display).toBe("none");

    applyWorktreeBindings({ s1: bound({ redirects: 4 }), s2: bound({ name: "other" }) });
    expect(spanOf(bar).textContent).toBe("wt: wt-b (feat) · 4 redirected");

    applyWorktreeBindings({});
    expect(spanOf(bar).style.display).toBe("none");
  });
});

describe("rows below the status bar ellipsize instead of cutting text off", () => {
  it("lets the checkpoint count shrink with an ellipsis while the button keeps its width", () => {
    const row = buildCheckpointBar();
    const count = row.querySelector<HTMLElement>("#sdk-checkpoint-count")!;
    const button = row.querySelector<HTMLElement>("#sdk-checkpoint-create")!;
    expect(count.style.textOverflow, "count ellipsizes").toBe("ellipsis");
    expect(count.style.overflow, "count clips its own text").toBe("hidden");
    expect(parseFloat(count.style.minWidth), "count can shrink below its text").toBe(0);
    expect(button.style.flexShrink, "button keeps its width").toBe("0");
  });

  it("lets the todolist status shrink with an ellipsis while the label keeps its width", () => {
    const row = buildTodolist();
    const status = row.querySelector<HTMLElement>("#sdk-todolist-status")!;
    const label = row.firstElementChild as HTMLElement;
    expect(status.style.textOverflow, "status ellipsizes").toBe("ellipsis");
    expect(status.style.overflow, "status clips its own text").toBe("hidden");
    expect(parseFloat(status.style.minWidth), "status can shrink below its text").toBe(0);
    expect(label.style.flexShrink, "label keeps its width").toBe("0");
  });

  it("caps an item picker description at half the row so the label stays readable", () => {
    const el = renderItemPickerRow(
      { id: "a", label: "Restore", description: "auto pre-restore and a long explanation" },
      false,
    );
    const description = el.firstElementChild!.children[1] as HTMLElement;
    expect(description.style.maxWidth, "description takes at most half the row").toBe("50%");
    expect(description.style.textOverflow, "description ellipsizes").toBe("ellipsis");
    expect(description.style.overflow, "description clips its own text").toBe("hidden");
    expect(description.style.flexShrink, "description may shrink").not.toBe("0");
  });
});

describe("status bar cache warming label", () => {
  const T0 = 1_700_000_000_000;

  function mount() {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const bar = buildStatusBar();
    const label = bar.querySelector<HTMLElement>("#sdk-cache-warming")!;
    return { bar, label };
  }

  const scheduled = (inMs: number) => ({
    observedAt: 5_000,
    mode: "idle" as const,
    state: "scheduled" as const,
    nextWarmAt: 5_000 + inMs,
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("shows nothing for a snapshot without cache warming, and starts no timer", () => {
    const { label } = mount();
    refreshStatusBar({ cwd: "/work" });
    expect(label.textContent).toBe("");
    expect(label.title).toBe("");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("counts down from the snapshot and ticks once a second", () => {
    const { label } = mount();
    refreshStatusBar({ cwd: "/work", cacheWarming: scheduled(252_000) });
    expect(label.textContent).toBe("cache: warm 4:12");
    expect(label.title).toContain("Next refresh in 4:12.");
    vi.advanceTimersByTime(12_000);
    expect(label.textContent).toBe("cache: warm 4:00");
    expect(vi.getTimerCount()).toBe(1);
  });

  it("shows a refresh at the due time and removes the label with its timer once the grace window ends", () => {
    const { label } = mount();
    refreshStatusBar({ cwd: "/work", cacheWarming: scheduled(3_000) });
    vi.advanceTimersByTime(3_000);
    expect(label.textContent).toBe("cache: refreshing");
    vi.advanceTimersByTime(60_000);
    expect(label.textContent).toBe("cache: refreshing");
    vi.advanceTimersByTime(1_000);
    expect(label.textContent).toBe("");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("replaces the countdown when a later snapshot arrives", () => {
    const { label } = mount();
    refreshStatusBar({ cwd: "/work", cacheWarming: scheduled(100_000) });
    vi.advanceTimersByTime(10_000);
    refreshStatusBar({ cwd: "/work", cacheWarming: scheduled(300_000) });
    expect(label.textContent).toBe("cache: warm 5:00");
    expect(vi.getTimerCount()).toBe(1);
  });

  it("clears the label and the timer when a later snapshot has no cache warming", () => {
    const { label } = mount();
    refreshStatusBar({ cwd: "/work", cacheWarming: scheduled(100_000) });
    refreshStatusBar({ cwd: "/work" });
    expect(label.textContent).toBe("");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows that warming is stopped without keeping a timer", () => {
    const { label } = mount();
    refreshStatusBar({
      cwd: "/work",
      cacheWarming: {
        observedAt: 5_000,
        mode: "idle",
        state: "inactive",
        reason: "expected savings below threshold",
      },
    });
    expect(label.textContent).toBe("cache: not warming");
    expect(label.title).toContain("expected savings below threshold");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("hides the label until the next snapshot when a run starts", () => {
    const { label } = mount();
    refreshStatusBar({ cwd: "/work", cacheWarming: scheduled(100_000) });
    clearCacheWarmingLabel();
    expect(label.textContent).toBe("");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sits beside the routed model and the context meter without disturbing them", () => {
    const { bar, label } = mount();
    refreshStatusBar({
      cwd: "/work",
      branch: "main",
      context: { tokens: 10, window: 200000, percent: 12.5 },
      routedModel: { provider: "anthropic", id: "claude-sonnet-4-5" },
      cacheWarming: scheduled(60_000),
    });
    expect(label.textContent).toBe("cache: warm 1:00");
    expect(bar.querySelector("#sdk-routed-model")?.textContent).toBe(
      "→ anthropic/claude-sonnet-4-5",
    );
    expect(bar.textContent).toContain("12.5%/200K");
    expect(bar.textContent).toContain("/work (main)");
  });

  it("a rebuilt status bar starts empty and leaves no timer from the old one", () => {
    mount();
    refreshStatusBar({ cwd: "/work", cacheWarming: scheduled(100_000) });
    const rebuilt = buildStatusBar();
    expect(rebuilt.querySelector("#sdk-cache-warming")?.textContent).toBe("");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("status bar cache hit rate", () => {
  function mount() {
    const bar = buildStatusBar();
    const label = bar.querySelector<HTMLElement>("#sdk-cache-hit")!;
    return { bar, label };
  }

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("shows nothing for a snapshot without cache hit figures", () => {
    const { label } = mount();
    refreshStatusBar({ cwd: "/work" });
    expect(label.textContent).toBe("");
    expect(label.title).toBe("");
  });

  it("shows the rate and its tooltip from the snapshot", () => {
    const { label } = mount();
    refreshStatusBar({ cwd: "/work", cacheHit: { input: 30, cacheRead: 970, cacheWrite: 0 } });
    expect(label.textContent).toBe("cache: hit 97%");
    expect(label.title).toContain("Read from cache: 970 tokens");
  });

  it("shows the not-reported state when neither reads nor writes were reported", () => {
    const { label } = mount();
    refreshStatusBar({ cwd: "/work", cacheHit: { input: 500, cacheRead: 0, cacheWrite: 0 } });
    expect(label.textContent).toBe("cache: hit –");
    expect(label.title).toContain("Not reported");
  });

  it("removes the label when a later snapshot has no cache hit figures", () => {
    const { label } = mount();
    refreshStatusBar({ cwd: "/work", cacheHit: { input: 30, cacheRead: 970, cacheWrite: 0 } });
    refreshStatusBar({ cwd: "/work" });
    expect(label.textContent).toBe("");
    expect(label.title).toBe("");
  });

  it("stays when a run starts, while the warming label is hidden, and takes over `cache: `", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const { bar, label } = mount();
    const warming = bar.querySelector<HTMLElement>("#sdk-cache-warming")!;
    refreshStatusBar({
      cwd: "/work",
      cacheHit: { input: 30, cacheRead: 970, cacheWrite: 0 },
      cacheWarming: { observedAt: 5_000, mode: "idle", state: "scheduled", nextWarmAt: 65_000 },
    });
    expect(warming.textContent, "the warming label is shown before the run").toBe(
      "cache: warm 1:00",
    );
    expect(label.textContent, "after the warming label it starts with a comma").toBe(", hit 97%");
    clearCacheWarmingLabel();
    expect(warming.textContent).toBe("");
    expect(label.textContent).toBe("cache: hit 97%");
  });

  it("starts no timer", () => {
    vi.useFakeTimers();
    mount();
    refreshStatusBar({ cwd: "/work", cacheHit: { input: 30, cacheRead: 970, cacheWrite: 0 } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is part of the `cache:` phrase on row 2, beside the context meter, without changing the other labels", () => {
    const { bar, label } = mount();
    refreshStatusBar({
      cwd: "/work",
      branch: "main",
      context: { tokens: 10, window: 200000, percent: 12.5 },
      routedModel: { provider: "anthropic", id: "claude-sonnet-4-5" },
      cacheHit: { input: 30, cacheRead: 970, cacheWrite: 0 },
    });
    expect(label.textContent).toBe("cache: hit 97%");
    expect(bar.querySelector("#sdk-routed-model")?.textContent).toBe(
      "→ anthropic/claude-sonnet-4-5",
    );
    expect(bar.textContent).toContain("12.5%/200K");
    expect(bar.textContent).toContain("/work (main)");
    const bottom = bar.querySelector("#sdk-status-row-bottom")!;
    expect(bottom.contains(label)).toBe(true);
    expect(bar.querySelector("#sdk-status-row-top")!.contains(label)).toBe(false);
  });

  it("a rebuilt status bar starts empty", () => {
    mount();
    refreshStatusBar({ cwd: "/work", cacheHit: { input: 30, cacheRead: 970, cacheWrite: 0 } });
    const rebuilt = buildStatusBar();
    expect(rebuilt.querySelector("#sdk-cache-hit")?.textContent).toBe("");
    refreshStatusBar({ cwd: "/work" });
    expect(rebuilt.querySelector("#sdk-cache-hit")?.textContent).toBe("");
  });
});

describe("status bar cache phrase", () => {
  const T0 = 1_700_000_000_000;
  const hitFigures = { input: 30, cacheRead: 970, cacheWrite: 0 };
  const notReported = { input: 500, cacheRead: 0, cacheWrite: 0 };
  const inactive = { observedAt: 5_000, mode: "idle" as const, state: "inactive" as const };
  const scheduled = (inMs: number) => ({
    observedAt: 5_000,
    mode: "idle" as const,
    state: "scheduled" as const,
    nextWarmAt: 5_000 + inMs,
  });

  function mount() {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const bar = buildStatusBar();
    const phrase = bar.querySelector<HTMLElement>("#sdk-cache-phrase")!;
    const warming = bar.querySelector<HTMLElement>("#sdk-cache-warming")!;
    const hit = bar.querySelector<HTMLElement>("#sdk-cache-hit")!;
    return { bar, phrase, warming, hit };
  }

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it.each([
    ["warming (not warming) and hit N%", inactive, hitFigures, "cache: not warming, hit 97%"],
    ["warming (not warming) and hit –", inactive, notReported, "cache: not warming, hit –"],
    ["warming (not warming) and no hit", inactive, undefined, "cache: not warming"],
    ["warming (countdown) and hit N%", scheduled(252_000), hitFigures, "cache: warm 4:12, hit 97%"],
    ["warming (countdown) and hit –", scheduled(252_000), notReported, "cache: warm 4:12, hit –"],
    ["warming (countdown) and no hit", scheduled(252_000), undefined, "cache: warm 4:12"],
    ["no warming and hit N%", undefined, hitFigures, "cache: hit 97%"],
    ["no warming and hit –", undefined, notReported, "cache: hit –"],
    ["no warming and no hit", undefined, undefined, ""],
  ])("reads as one phrase for %s", (_name, cacheWarming, cacheHit, text) => {
    const { phrase } = mount();
    refreshStatusBar({ cwd: "/work", cacheWarming, cacheHit });
    expect(phrase.textContent).toBe(text);
  });

  it("keeps each span's own tooltip when both are shown", () => {
    const { warming, hit } = mount();
    refreshStatusBar({ cwd: "/work", cacheWarming: inactive, cacheHit: hitFigures });
    expect(warming.title).toContain("Prompt cache warming");
    expect(warming.title).not.toContain("Read from cache");
    expect(hit.title).toContain("Read from cache: 970 tokens");
    expect(hit.title).not.toContain("Prompt cache warming");
  });

  it("switches the separator when only the warming label appears or goes away", () => {
    const { phrase } = mount();
    refreshStatusBar({ cwd: "/work", cacheHit: hitFigures });
    expect(phrase.textContent).toBe("cache: hit 97%");
    refreshStatusBar({ cwd: "/work", cacheWarming: inactive, cacheHit: hitFigures });
    expect(phrase.textContent).toBe("cache: not warming, hit 97%");
    refreshStatusBar({ cwd: "/work", cacheHit: hitFigures });
    expect(phrase.textContent).toBe("cache: hit 97%");
  });

  it("drops the separator after the warming label when the label removes itself on its timer", () => {
    const { phrase, warming, hit } = mount();
    refreshStatusBar({ cwd: "/work", cacheWarming: scheduled(3_000), cacheHit: hitFigures });
    expect(phrase.textContent).toBe("cache: warm 0:03, hit 97%");
    vi.advanceTimersByTime(3_000);
    expect(phrase.textContent).toBe("cache: refreshing, hit 97%");
    vi.advanceTimersByTime(60_000);
    expect(phrase.textContent, "still inside the grace window").toBe("cache: refreshing, hit 97%");
    vi.advanceTimersByTime(1_000);
    expect(warming.textContent).toBe("");
    expect(hit.textContent).toBe("cache: hit 97%");
    expect(phrase.textContent).toBe("cache: hit 97%");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not rewrite the hit span on the countdown's ticks while its text is unchanged", () => {
    const { hit } = mount();
    refreshStatusBar({ cwd: "/work", cacheWarming: scheduled(5_000), cacheHit: hitFigures });
    const observer = new MutationObserver(() => {});
    observer.observe(hit, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    vi.advanceTimersByTime(3_000);
    expect(observer.takeRecords(), "three ticks changed nothing in the hit span").toHaveLength(0);
    refreshStatusBar({
      cwd: "/work",
      cacheWarming: scheduled(5_000),
      cacheHit: { input: 500, cacheRead: 500, cacheWrite: 0 },
    });
    expect(hit.textContent).toBe(", hit 50%");
    expect(
      observer.takeRecords().length,
      "control: the observer sees a real change",
    ).toBeGreaterThan(0);
    observer.disconnect();
  });

  it("shows nothing at all when the warming label removes itself and there is no hit rate", () => {
    const { phrase } = mount();
    refreshStatusBar({ cwd: "/work", cacheWarming: scheduled(3_000) });
    vi.advanceTimersByTime(64_000);
    expect(phrase.textContent).toBe("");
  });

  it("puts the working folder and the routed model on row 1, the phrase and the meter on row 2", () => {
    const { bar, phrase } = mount();
    refreshStatusBar({
      cwd: "/work",
      branch: "main",
      context: { tokens: 10, window: 200000, percent: 12.5 },
      routedModel: { provider: "anthropic", id: "claude-sonnet-4-5" },
      cacheWarming: inactive,
      cacheHit: hitFigures,
    });
    expect(Array.from(bar.children).map((el) => el.id)).toEqual([
      "sdk-status-row-top",
      "sdk-status-row-bottom",
    ]);
    const [top, bottom] = Array.from(bar.children) as [HTMLElement, HTMLElement];
    expect(top.textContent).toBe("/work (main)→ anthropic/claude-sonnet-4-5");
    expect(top.lastElementChild?.id).toBe("sdk-routed-model");
    expect(Array.from(bottom.children).map((el) => el.textContent)).toEqual([
      "cache: not warming, hit 97%",
      "12.5%/200K",
    ]);
    expect(bottom.firstElementChild).toBe(phrase);
  });

  it("has both rows even when nothing is shown, and no routed model takes no room", () => {
    const { bar } = mount();
    refreshStatusBar({ cwd: "/work" });
    expect(bar.children).toHaveLength(2);
    const routed = bar.querySelector<HTMLElement>("#sdk-routed-model")!;
    expect(routed.style.display).toBe("none");
    refreshStatusBar({ cwd: "/work", routedModel: { provider: "p", id: "m" } });
    expect(routed.style.display).toBe("");
    refreshStatusBar({ cwd: "/work" });
    expect(routed.style.display).toBe("none");
  });

  it("shrinks the working folder and the phrase with an ellipsis, never the meter or the routed model's width", () => {
    const { bar, phrase } = mount();
    const top = bar.querySelector<HTMLElement>("#sdk-status-row-top")!;
    const folder = top.firstElementChild as HTMLElement;
    const routed = bar.querySelector<HTMLElement>("#sdk-routed-model")!;
    const meter = bar.querySelector<HTMLElement>("#sdk-status-row-bottom")!
      .lastElementChild as HTMLElement;
    for (const el of [folder, phrase, routed]) {
      expect(el.style.overflow, el.id).toBe("hidden");
      expect(el.style.textOverflow, el.id).toBe("ellipsis");
      expect(el.style.whiteSpace, el.id).toBe("nowrap");
      expect(parseFloat(el.style.minWidth), el.id).toBe(0);
    }
    expect(meter.style.flexShrink, "the meter never shrinks").toBe("0");
    expect(meter.style.whiteSpace).toBe("nowrap");
    expect(routed.style.flexShrink, "the folder shrinks first").toBe("0");
    expect(folder.style.flexShrink, "the folder takes the squeeze").not.toBe("0");
    expect(routed.style.maxWidth, "max-width leaves room for the 8px gap").toBe("calc(100% - 8px)");
    expect(bar.style.flexDirection, "the bar stacks its two rows").toBe("column");
    expect(meter.style.marginLeft, "the meter sits at the right end").toBe("auto");
    expect(routed.style.marginLeft, "the routed model sits at the right end").toBe("auto");
  });
});

describe("extension widgets", () => {
  function mount(): { below: HTMLDivElement; above: HTMLDivElement } {
    document.body.replaceChildren();
    const above = buildExtWidgetAboveContainer();
    const below = buildExtWidgetContainer();
    document.body.append(above, below);
    return { below, above };
  }

  const widgetRowsOf = (container: HTMLElement, key: string) =>
    container.querySelector(`#sdk-ext-widget-${key} pre`)?.textContent ?? "missing";

  it("shows the lines of a widget one under the other, without the key", () => {
    const { above } = mount();
    refreshExtWidget("plan", ["step one", "step two"]);
    expect(widgetRowsOf(above, "plan")).toBe("step one\nstep two");
    expect(above.style.display).toBe("flex");
  });

  it("names the widget by its key in the title", () => {
    const { above } = mount();
    refreshExtWidget("plan", ["x"]);
    expect(above.querySelector<HTMLElement>("#sdk-ext-widget-plan")?.title).toBe("plan");
  });

  it("draws a widget above the editor unless it asks for below the editor", () => {
    const { above, below } = mount();
    refreshExtWidget("a", ["x"]);
    refreshExtWidget("b", ["y"], "aboveEditor");
    refreshExtWidget("c", ["z"], "belowEditor");
    expect(Array.from(above.children).map((n) => n.id)).toEqual([
      "sdk-ext-widget-a",
      "sdk-ext-widget-b",
    ]);
    expect(Array.from(below.children).map((n) => n.id)).toEqual(["sdk-ext-widget-c"]);
    expect(above.style.display).toBe("flex");
    expect(below.style.display).toBe("flex");
  });

  it("moves a widget to the other container when its placement changes", () => {
    const { above, below } = mount();
    refreshExtWidget("plan", ["x"], "aboveEditor");
    refreshExtWidget("plan", ["x"], "belowEditor");
    expect(widgetRowsOf(above, "plan")).toBe("missing");
    expect(widgetRowsOf(below, "plan")).toBe("x");
    expect(above.style.display).toBe("none");
    expect(below.style.display).toBe("flex");
  });

  it("updates the rows of a widget in place", () => {
    const { above } = mount();
    refreshExtWidget("plan", ["one"]);
    refreshExtWidget("plan", ["two", "three"]);
    expect(above.querySelectorAll("#sdk-ext-widget-plan")).toHaveLength(1);
    expect(widgetRowsOf(above, "plan")).toBe("two\nthree");
  });

  it("shows eight rows as they are and cuts a longer widget after eight with an ellipsis", () => {
    const { above } = mount();
    const rows = Array.from({ length: 9 }, (_, i) => `row ${i + 1}`);
    refreshExtWidget("eight", rows.slice(0, 8));
    expect(widgetRowsOf(above, "eight")).toBe(rows.slice(0, 8).join("\n"));
    refreshExtWidget("nine", rows);
    expect(widgetRowsOf(above, "nine")).toBe(`${rows.slice(0, 8).join("\n")}\n…`);
    expect(EXT_WIDGET_MAX_ROWS).toBe(8);
  });

  it("drops the blank lines a component pads its output with at the end", () => {
    const { above } = mount();
    refreshExtWidget("plan", ["one", "", "two", "   ", "\x1b[0m", ""]);
    expect(widgetRowsOf(above, "plan")).toBe("one\n\ntwo");
  });

  it("strips terminal control sequences from the lines of a widget", () => {
    const { above } = mount();
    refreshExtWidget("plan", ["\x1b[31mred\x1b[0m", "\x1b]0;title\x07link", "a\x1b_pi:c\x07b"]);
    expect(widgetRowsOf(above, "plan")).toBe("red\nlink\nab");
  });

  it("shows the color a line asks for", () => {
    const { above } = mount();
    refreshExtWidget("plan", ["\x1b[38;2;1;2;3mred\x1b[0m", "plain"]);
    const spans = Array.from(above.querySelectorAll<HTMLElement>("#sdk-ext-widget-plan span"));
    expect(spans.map((s) => [s.textContent, s.style.color])).toEqual([["red", "rgb(1, 2, 3)"]]);
    expect(widgetRowsOf(above, "plan")).toBe("red\nplain");
  });

  it("does not draw reversed cells", () => {
    const { above } = mount();
    refreshExtWidget("plan", ["a\x1b[7mb\x1b[27m"]);
    expect(above.querySelector(".ansi-reverse")).toBeNull();
    expect(widgetRowsOf(above, "plan")).toBe("ab");
  });

  it("does not carry the color of one line into the next", () => {
    const { above } = mount();
    refreshExtWidget("plan", ["\x1b[38;2;1;2;3mred", "plain"]);
    const spans = Array.from(above.querySelectorAll<HTMLElement>("#sdk-ext-widget-plan span"));
    expect(spans.map((s) => s.textContent)).toEqual(["red"]);
  });

  it("makes a link of a hyperlink in a row", () => {
    const { above } = mount();
    refreshExtWidget("plan", ["\x1b]8;;https://example.test/x\x07docs\x1b]8;;\x07"]);
    expect(above.querySelector("a")?.getAttribute("data-href")).toBe("https://example.test/x");
  });

  it("removes a widget whose lines are empty once the control sequences are stripped", () => {
    const { above } = mount();
    refreshExtWidget("plan", ["x"]);
    refreshExtWidget("plan", ["\x1b[0m", "\x1b_pi:c\x07"]);
    expect(widgetRowsOf(above, "plan")).toBe("missing");
    expect(above.style.display).toBe("none");
  });

  it("removes a widget when its lines are cleared", () => {
    const { above, below } = mount();
    refreshExtWidget("plan", ["x"], "belowEditor");
    refreshExtWidget("plan", undefined);
    expect(widgetRowsOf(below, "plan")).toBe("missing");
    expect(below.style.display).toBe("none");
    expect(above.style.display).toBe("none");
  });
});

describe("registerCustomOverlay", () => {
  afterEach(() => {
    delete (document as any).caretPositionFromPoint;
    document.body.replaceChildren();
  });

  it("hands the revision of an open and of an update to a click on a line", () => {
    const bus = new MsgBus();
    const posted: any[] = [];
    const overlay = new OverlayCustom((m) => posted.push(m));
    document.body.appendChild(overlay.el);
    registerCustomOverlay(bus, () => overlay);
    const pre = overlay.el.querySelector("pre") as HTMLElement;
    const clickSecondLine = () => {
      Object.defineProperty(document, "caretPositionFromPoint", {
        configurable: true,
        value: () => ({ offsetNode: pre.firstChild, offset: 2 }),
      });
      pre.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    };

    bus.dispatch({ kind: "ext_custom_open", overlayId: "A", lines: ["a", "b"], rev: 5 });
    clickSecondLine();
    bus.dispatch({ kind: "ext_custom_update", overlayId: "A", lines: ["a", "b"], rev: 6 });
    clickSecondLine();
    bus.dispatch({ kind: "ext_custom_update", overlayId: "other", lines: ["a", "b"], rev: 7 });
    clickSecondLine();

    expect(posted.filter((m) => m.kind === "ext_overlay_click")).toEqual([
      { kind: "ext_overlay_click", overlayId: "A", line: 1, rev: 5 },
      { kind: "ext_overlay_click", overlayId: "A", line: 1, rev: 6 },
      { kind: "ext_overlay_click", overlayId: "A", line: 1, rev: 6 },
    ]);
  });
});

describe("registerCustomOverlay — an overlay that replaces the one shown", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  const open = (overlayId: string, sessionId?: string) =>
    ({
      kind: "ext_custom_open",
      overlayId,
      lines: [overlayId],
      ...(sessionId === undefined ? {} : { sessionId }),
    }) as ViewBoundMsg;

  function mount() {
    const bus = new MsgBus();
    const posted: any[] = [];
    const overlay = new OverlayCustom((m) => posted.push(m));
    document.body.appendChild(overlay.el);
    registerCustomOverlay(bus, () => overlay);
    const dismisses = () => posted.filter((m) => m.kind === "ext_custom_dismiss");
    return { bus, overlay, dismisses };
  }

  it.each([
    ["both name the same session", "session-A", "session-A"],
    ["the old one names no session", undefined, "session-A"],
    ["the new one names no session", "session-A", undefined],
    ["neither names a session", undefined, undefined],
  ])("posts a dismiss for the old overlay when %s", (_label, oldSession, newSession) => {
    const { bus, overlay, dismisses } = mount();
    bus.dispatch(open("A", oldSession));

    bus.dispatch(open("B", newSession));

    expect(dismisses()).toEqual([{ kind: "ext_custom_dismiss", overlayId: "A" }]);
    expect(overlay.overlayId).toBe("B");
  });

  it("posts no dismiss for the old overlay when the new one names another session, and shows the new one", () => {
    const { bus, overlay, dismisses } = mount();
    bus.dispatch(open("A", "session-A"));

    bus.dispatch(open("B", "session-B"));

    expect(dismisses()).toEqual([]);
    expect(overlay.overlayId).toBe("B");
    expect(overlay.isOpen).toBe(true);
  });
});
