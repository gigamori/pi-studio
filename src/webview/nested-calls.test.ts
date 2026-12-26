// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@gigamori/pi-web-ui";
import { SessionBridge } from "./agent-proxy.ts";
import { MsgBus, processMessage } from "./webview-entry.ts";
import {
  cacheToolPreRendered,
  clearToolCaches,
  ensurePreRenderedFallback,
  getDisplayedSession,
  pruneToolCaches,
  setDisplayedSession,
} from "./renderers.ts";
import {
  MAX_NESTED_ROWS,
  injectNestedCalls,
  nestedRowsOf,
  onNestedCallsChanged,
  recordNestedDetails,
  recordNestedToolEvent,
  type NestedCallsViewDeps,
} from "./nested-calls.ts";
import { scopeCategory } from "./message-search.ts";
import type { ViewBoundMsg } from "./protocol.ts";

const PARENT = "call-1";

function assistant(ids: string[]) {
  return {
    role: "assistant",
    content: ids.map((id) => ({
      type: "toolCall",
      id,
      name: "call_tool",
      arguments: { script: id },
    })),
    stopReason: "toolUse",
    timestamp: 1,
  };
}

function toolResult(id: string) {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: "call_tool",
    content: [{ type: "text", text: "done" }],
    isError: false,
    timestamp: 2,
  };
}

const begin = (callId: string, tool: string, args: unknown, parentToolCallId?: string) =>
  ({
    kind: "tool_begin",
    callId,
    tool,
    args,
    ...(parentToolCallId === undefined ? {} : { parentToolCallId }),
  }) as unknown as ViewBoundMsg;

const done = (callId: string, tool: string, failed = false, parentToolCallId?: string) =>
  ({
    kind: "tool_done",
    callId,
    tool,
    result: {},
    failed,
    ...(parentToolCallId === undefined ? {} : { parentToolCallId }),
  }) as unknown as ViewBoundMsg;

let bridge: SessionBridge;
let ui: any;
const showDiffFn = () => vi.fn<(checkpointId: string, path: string) => void>();
let showDiff: ReturnType<typeof showDiffFn>;
let deps: NestedCallsViewDeps;

async function settle() {
  for (let i = 0; i < 5; i++) {
    await ui.updateComplete;
    const list = document.querySelector("message-list") as any;
    if (list?.updateComplete) await list.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
  }
}

async function deliver(msg: ViewBoundMsg) {
  processMessage(msg, {
    bus: new MsgBus(),
    bridgeDispatch: (m) => bridge.dispatch(m),
    requestUpdate: () => ui.requestUpdate(),
    cacheToolPreRendered,
    ensurePreRenderedFallback,
    onUnhandled: () => {},
  });
  await settle();
  injectNestedCalls(deps);
}

async function openRun(ids: string[] = [PARENT]) {
  await deliver({ kind: "run_start" } as ViewBoundMsg);
  await deliver({ kind: "chunk_start", message: assistant(ids) } as ViewBoundMsg);
  await deliver({ kind: "chunk_end", message: assistant(ids) } as ViewBoundMsg);
  for (const id of ids) await deliver(begin(id, "call_tool", { script: id }));
}

const block = (id = PARENT) =>
  document.querySelector(`[data-pi-nested-for="${id}"]`) as HTMLElement | null;
const rowEls = (id = PARENT) =>
  [...(block(id)?.querySelectorAll("[data-pi-nested-id]") ?? [])] as HTMLElement[];
const rowIds = (id = PARENT) => rowEls(id).map((el) => el.dataset.piNestedId);
const statuses = (id = PARENT) => rowEls(id).map((el) => el.dataset.status);
const card = (id = PARENT) =>
  [...document.querySelectorAll("tool-message")].find((el) => (el as any).toolCall?.id === id) as
    | HTMLElement
    | undefined;

beforeEach(async () => {
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  clearToolCaches();
  setDisplayedSession("s1");
  bridge = new SessionBridge({
    postMessage: () => {},
    getState: () => undefined,
    setState: () => {},
  });
  (bridge.state as any).model = { id: "test-model", api: "anthropic" };
  bridge.state.availableThinkingLevels = [];
  bridge.state.tools = [];
  showDiff = showDiffFn();
  deps = {
    owner: () => getDisplayedSession() ?? "",
    checkpointIdOf: (id) => bridge.toolCheckpointMap[id],
    showDiff: (checkpointId, path) => showDiff(checkpointId, path),
  };
  ui = document.createElement("agent-interface");
  ui.session = bridge;
  document.body.appendChild(ui);
  await ui.updateComplete;
});

afterEach(() => {
  ui.remove();
  clearToolCaches();
});

describe("rows of nested calls under the card of the tool that made them", () => {
  it("appear directly under the parent card while the calls run", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "src/a.ts" }, PARENT));
    await deliver(begin("call-1/2", "bash", { command: "ls -la" }, PARENT));

    expect(block()).not.toBeNull();
    expect(card()!.nextElementSibling).toBe(block());
    expect(rowIds()).toEqual(["call-1/1", "call-1/2"]);
    expect(statuses()).toEqual(["running", "running"]);
    expect(rowEls()[0]!.textContent).toContain("read");
    expect(rowEls()[0]!.textContent).toContain("src/a.ts");
    expect(rowEls()[1]!.textContent).toContain("bash");
    expect(rowEls()[1]!.textContent).toContain("ls -la");
  });

  it("show how each call ended", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "a" }, PARENT));
    await deliver(begin("call-1/2", "read", { path: "b" }, PARENT));
    await deliver(done("call-1/1", "read", false, PARENT));
    expect(statuses()).toEqual(["done", "running"]);
    await deliver(done("call-1/2", "read", true, PARENT));
    expect(statuses()).toEqual(["done", "error"]);
  });

  it("place the rows of a call made by a nested call below that call, one level deeper", async () => {
    await openRun();
    await deliver(begin("call-1/1", "call_tool", { script: "inner" }, PARENT));
    await deliver(begin("call-1/1/1", "read", { path: "a" }, "call-1/1"));
    await deliver(begin("call-1/2", "read", { path: "b" }, PARENT));

    expect(rowIds()).toEqual(["call-1/1", "call-1/1/1", "call-1/2"]);
    expect(rowEls().map((el) => el.dataset.depth)).toEqual(["1", "2", "1"]);
  });

  it("keep two nested calls with equal arguments apart", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "same.txt" }, PARENT));
    await deliver(begin("call-1/2", "read", { path: "same.txt" }, PARENT));
    await deliver(done("call-1/2", "read", true, PARENT));
    expect(rowIds()).toEqual(["call-1/1", "call-1/2"]);
    expect(statuses()).toEqual(["running", "error"]);
    await deliver(done("call-1/1", "read", false, PARENT));
    expect(statuses()).toEqual(["done", "error"]);
  });

  it("do not mix up a nested call with a model-issued call that has the same arguments", async () => {
    await openRun(["call-2"]);
    await deliver(begin("call-2/1", "read", { path: "same.txt" }, "call-2"));
    await deliver(begin("call-3", "read", { path: "same.txt" }));
    await deliver(done("call-3", "read"));
    expect(rowIds("call-2")).toEqual(["call-2/1"]);
    expect(statuses("call-2")).toEqual(["running"]);
  });

  it("go under their own parent when several cards are on screen", async () => {
    await openRun(["call-1", "call-2"]);
    await deliver(begin("call-2/1", "read", { path: "b" }, "call-2"));
    await deliver(begin("call-1/1", "read", { path: "a" }, "call-1"));
    expect(rowIds("call-1")).toEqual(["call-1/1"]);
    expect(rowIds("call-2")).toEqual(["call-2/1"]);
    expect(card("call-1")!.nextElementSibling).toBe(block("call-1"));
    expect(card("call-2")!.nextElementSibling).toBe(block("call-2"));
  });

  it("are absent under a card that made no nested call", async () => {
    await openRun(["call-1", "call-2"]);
    await deliver(begin("call-1/1", "read", { path: "a" }, "call-1"));
    expect(block("call-2")).toBeNull();
    expect(document.querySelectorAll("[data-pi-nested-for]")).toHaveLength(1);
  });

  it("come back after the card element is built again", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "a" }, PARENT));
    await deliver(done("call-1/1", "read", false, PARENT));
    await deliver({ kind: "history", data: [] } as unknown as ViewBoundMsg);
    expect(block()).toBeNull();
    await deliver({
      kind: "history",
      data: [assistant([PARENT]), toolResult(PARENT)],
    } as unknown as ViewBoundMsg);
    expect(rowIds()).toEqual(["call-1/1"]);
    expect(statuses()).toEqual(["done"]);
    expect(card()!.nextElementSibling).toBe(block());
  });

  it("leave the page untouched when a pass finds nothing new", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "a" }, PARENT));
    await deliver(begin("call-1/1/1", "read", { path: "b" }, "call-1/1"));
    expect(rowIds()).toEqual(["call-1/1", "call-1/1/1"]);
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((list) => records.push(...list));
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    injectNestedCalls(deps);
    injectNestedCalls(deps);
    await new Promise((r) => setTimeout(r, 0));
    observer.disconnect();
    expect(records).toHaveLength(0);
  });

  it("stop showing a call as running once the parent has ended", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "a" }, PARENT));
    await deliver(done("call-1", "call_tool"));
    expect(statuses()).toEqual(["ended"]);
  });

  it("stop showing a call as running when the parent card already has its result", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "a" }, PARENT));
    expect(statuses()).toEqual(["running"]);
    await deliver({
      kind: "history",
      data: [assistant([PARENT]), toolResult(PARENT)],
    } as unknown as ViewBoundMsg);
    expect(statuses()).toEqual(["ended"]);
  });

  it("show argument text as text, not as markup", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "<img src=x onerror=alert(1)>" }, PARENT));
    expect(block()!.querySelector("img")).toBeNull();
    expect(rowEls()[0]!.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("keep only the latest rows and say how many earlier ones are left out", async () => {
    await openRun();
    for (let i = 1; i <= MAX_NESTED_ROWS + 5; i++) {
      cacheToolPreRendered(begin(`call-1/${i}`, "read", { path: `f${i}` }, PARENT) as any);
    }
    injectNestedCalls(deps);
    expect(rowEls()).toHaveLength(MAX_NESTED_ROWS);
    expect(rowIds()[0]).toBe("call-1/6");
    expect(rowIds().at(-1)).toBe(`call-1/${MAX_NESTED_ROWS + 5}`);
    expect(block()!.querySelector("[data-pi-nested-more]")!.textContent).toContain("5");
  });

  it("drop the calls below a dropped call with it, and count every one of them", async () => {
    await openRun();
    cacheToolPreRendered(begin("call-1/1", "call_tool", { script: "inner" }, PARENT) as any);
    for (let i = 1; i < MAX_NESTED_ROWS; i++) {
      cacheToolPreRendered(begin(`call-1/1/${i}`, "read", { path: `f${i}` }, "call-1/1") as any);
    }
    cacheToolPreRendered(begin("call-1/2", "read", { path: "last" }, PARENT) as any);
    injectNestedCalls(deps);
    expect(rowIds()).toEqual(["call-1/2"]);
    expect(
      block()!.querySelector("[data-pi-nested-more]")!.textContent,
      "300 calls were dropped: the dropped call and the 299 below it",
    ).toContain("300 earlier nested calls");
  });

  it("drop calls at every depth below a dropped call and count them", async () => {
    await openRun();
    cacheToolPreRendered(begin("call-1/1", "call_tool", { script: "top" }, PARENT) as any);
    for (let i = 1; i <= 99; i++) {
      cacheToolPreRendered(
        begin(`call-1/1/${i}`, "call_tool", { script: `s${i}` }, "call-1/1") as any,
      );
      for (let j = 1; j <= 2; j++) {
        cacheToolPreRendered(
          begin(`call-1/1/${i}/${j}`, "read", { path: `f${i}-${j}` }, `call-1/1/${i}`) as any,
        );
      }
    }
    for (let k = 2; k <= 4; k++) {
      cacheToolPreRendered(begin(`call-1/${k}`, "read", { path: `last${k}` }, PARENT) as any);
    }
    injectNestedCalls(deps);
    expect(rowIds()).toEqual(["call-1/2", "call-1/3", "call-1/4"]);
    expect(block()!.querySelector("[data-pi-nested-more]")!.textContent).toContain(
      "298 earlier nested calls",
    );
  });

  it("count a dropped call as one when nothing was below it", async () => {
    await openRun();
    for (let i = 1; i <= MAX_NESTED_ROWS + 1; i++) {
      cacheToolPreRendered(begin(`call-1/${i}`, "read", { path: `f${i}` }, PARENT) as any);
    }
    injectNestedCalls(deps);
    expect(rowEls()).toHaveLength(MAX_NESTED_ROWS);
    expect(block()!.querySelector("[data-pi-nested-more]")!.textContent).toContain(
      "1 earlier nested call ",
    );
  });
});

const savedCall = (
  id: string,
  name: string,
  status: "ok" | "error" | "unfinished",
  extra: Record<string, unknown> = {},
) => ({ id, name, status, durationMs: 3, ...extra });

const resultWithRecord = (id: string, calls: unknown, complete = true) => ({
  ...toolResult(id),
  nestedCalls: { calls, complete },
});

async function resume(parents: string[], results: unknown[]) {
  await deliver({
    kind: "history",
    data: [assistant(parents), ...results],
  } as unknown as ViewBoundMsg);
}

describe("rows of nested calls restored from the record on the tool result", () => {
  it("appear under the card of a session that was resumed, with no live event", async () => {
    await resume(
      [PARENT],
      [
        resultWithRecord(PARENT, [
          savedCall("call-1/1", "read", "ok", { arguments: { path: "src/a.ts" } }),
          savedCall("call-1/2", "bash", "error", {
            arguments: { command: "ls -la" },
            error: "exit 2",
          }),
        ]),
      ],
    );
    expect(rowIds()).toEqual(["call-1/1", "call-1/2"]);
    expect(statuses()).toEqual(["done", "error"]);
    expect(rowEls()[0]!.textContent).toContain("read");
    expect(rowEls()[0]!.textContent).toContain("src/a.ts");
    expect(rowEls()[1]!.textContent).toContain("ls -la");
    expect(card()!.nextElementSibling).toBe(block());
  });

  it("place a call made by a nested call below that call, whatever order the record lists them in", async () => {
    await resume(
      [PARENT],
      [
        resultWithRecord(PARENT, [
          savedCall("call-1/1", "call_tool", "ok", { arguments: { script: "a" } }),
          savedCall("call-1/2", "call_tool", "ok", { arguments: { script: "b" } }),
          savedCall("call-1/2/1", "read", "ok", { arguments: { path: "x" } }),
          savedCall("call-1/1/1", "read", "ok", { arguments: { path: "y" } }),
        ]),
      ],
    );
    expect(rowIds()).toEqual(["call-1/1", "call-1/1/1", "call-1/2", "call-1/2/1"]);
    expect(rowEls().map((el) => el.dataset.depth)).toEqual(["1", "2", "1", "2"]);
  });

  it("show a call that was still running when its caller ended as ended", async () => {
    await resume(
      [PARENT],
      [
        resultWithRecord(
          PARENT,
          [
            savedCall("call-1/1", "read", "ok", { arguments: { path: "a" } }),
            savedCall("call-1/2", "read", "unfinished", { arguments: { path: "b" } }),
          ],
          false,
        ),
      ],
    );
    expect(statuses()).toEqual(["done", "ended"]);
  });

  it("show a call whose arguments were left out by name only", async () => {
    await resume(
      [PARENT],
      [resultWithRecord(PARENT, [savedCall("call-1/1", "write", "ok", { argumentsBytes: 20000 })])],
    );
    expect(rowIds()).toEqual(["call-1/1"]);
    expect(rowEls()[0]!.textContent).toBe("✓write");
  });

  it("keep the arguments of a call the live events gave, and take its saved outcome", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "live.txt" }, PARENT));
    await resume(
      [PARENT],
      [
        resultWithRecord(PARENT, [
          savedCall("call-1/1", "read", "ok", { arguments: { path: "saved.txt" } }),
        ]),
      ],
    );
    expect(rowIds()).toEqual(["call-1/1"]);
    expect(rowEls()[0]!.textContent).toContain("live.txt");
    expect(statuses()).toEqual(["done"]);
  });

  it("add the calls the live events missed, in the order of the record", async () => {
    await openRun();
    await deliver(begin("call-1/2", "read", { path: "b" }, PARENT));
    await deliver(done("call-1/2", "read", false, PARENT));
    await resume(
      [PARENT],
      [
        resultWithRecord(PARENT, [
          savedCall("call-1/1", "read", "ok", { arguments: { path: "a" } }),
          savedCall("call-1/2", "read", "ok", { arguments: { path: "b" } }),
          savedCall("call-1/3", "read", "ok", { arguments: { path: "c" } }),
        ]),
      ],
    );
    expect(rowIds()).toEqual(["call-1/1", "call-1/2", "call-1/3"]);
  });

  it("are not added again however often the history is rebuilt", async () => {
    const result = resultWithRecord(PARENT, [
      savedCall("call-1/1", "read", "ok", { arguments: { path: "a" } }),
      savedCall("call-1/1/1", "read", "ok", { arguments: { path: "b" } }),
    ]);
    await resume([PARENT], [result]);
    await resume([PARENT], [result]);
    await resume([PARENT], [result]);
    expect(rowIds()).toEqual(["call-1/1", "call-1/1/1"]);
    expect(block()!.querySelector("[data-pi-nested-more]")).toBeNull();
  });

  it("come back for a session that is shown again after its rows were dropped", async () => {
    const result = resultWithRecord(PARENT, [
      savedCall("call-1/1", "read", "ok", { arguments: { path: "a" } }),
    ]);
    await resume([PARENT], [result]);
    expect(rowIds()).toEqual(["call-1/1"]);
    setDisplayedSession("s2");
    await resume([PARENT], [toolResult(PARENT)]);
    expect(rowIds()).toEqual([]);
    pruneToolCaches([]);
    setDisplayedSession("s1");
    await resume([PARENT], [result]);
    expect(rowIds()).toEqual(["call-1/1"]);
  });

  it("stay absent when the result has no record or the record is not well formed", async () => {
    const malformed = [
      undefined,
      "calls",
      { calls: "none", complete: true },
      { calls: [null, 7, "x", { id: 1, name: "read", status: "ok" }], complete: true },
      { calls: [{ id: "", name: "read", status: "ok" }], complete: true },
      { calls: [{ id: "call-1/1", status: "ok" }], complete: true },
      { calls: [{ id: "call-1/1", name: "read", status: "constructor" }], complete: true },
    ];
    for (const nestedCalls of malformed) {
      await resume([PARENT], [{ ...toolResult(PARENT), nestedCalls }]);
      expect(block(), JSON.stringify(nestedCalls)).toBeNull();
    }
  });

  it("go under their own card when several tool results carry a record", async () => {
    await resume(
      ["call-1", "call-2"],
      [
        resultWithRecord("call-1", [
          savedCall("call-1/1", "read", "ok", { arguments: { path: "a" } }),
        ]),
        resultWithRecord("call-2", [
          savedCall("call-2/1", "read", "ok", { arguments: { path: "b" } }),
        ]),
      ],
    );
    expect(rowIds("call-1")).toEqual(["call-1/1"]);
    expect(rowIds("call-2")).toEqual(["call-2/1"]);
  });

  it("count the earlier rows left out when the records together exceed the cap", async () => {
    const calls = (parent: string) =>
      Array.from({ length: 200 }, (_, i) =>
        savedCall(`${parent}/${i + 1}`, "read", "ok", { arguments: { path: `f${i + 1}` } }),
      );
    await resume(
      ["call-1", "call-2"],
      [resultWithRecord("call-1", calls("call-1")), resultWithRecord("call-2", calls("call-2"))],
    );
    expect(rowEls("call-2")).toHaveLength(200);
    expect(rowEls("call-1")).toHaveLength(MAX_NESTED_ROWS - 200);
    expect(rowIds("call-1")[0]).toBe("call-1/101");
    expect(block("call-1")!.querySelector("[data-pi-nested-more]")!.textContent).toContain(
      "100 earlier nested calls",
    );
  });
});

describe("rows of nested calls in simple mode", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "webview.css"),
    "utf-8",
  );

  beforeEach(() => {
    document.head.appendChild(style);
  });

  afterEach(() => {
    style.remove();
  });

  it("are hidden together with the tool cards", async () => {
    await openRun();
    await deliver(begin("call-1/1", "write", { path: "a.ts" }, PARENT));
    ui.classList.add("simple-mode");
    expect(getComputedStyle(card()!).display).toBe("none");
    expect(getComputedStyle(block()!).display).toBe("none");
  });

  it("stay visible with the tool cards while simple mode is off", async () => {
    await openRun();
    await deliver(begin("call-1/1", "write", { path: "a.ts" }, PARENT));
    expect(getComputedStyle(card()!).display).not.toBe("none");
    expect(getComputedStyle(block()!).display).not.toBe("none");
  });
});

describe("rows of nested calls and the sessions of the window", () => {
  it("show only the calls of the session on screen when two sessions use the same ids", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "from-s1" }, PARENT));
    setDisplayedSession("s2");
    await deliver(begin("call-1/1", "write", { path: "from-s2" }, PARENT));
    expect(rowEls()).toHaveLength(1);
    expect(rowEls()[0]!.textContent).toContain("from-s2");
    setDisplayedSession("s1");
    injectNestedCalls(deps);
    expect(rowEls()).toHaveLength(1);
    expect(rowEls()[0]!.textContent).toContain("from-s1");
  });

  it("are dropped for a session that is no longer open", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "a" }, PARENT));
    expect(rowIds()).toEqual(["call-1/1"]);
    setDisplayedSession("s2");
    pruneToolCaches(["s2"]);
    setDisplayedSession("s1");
    injectNestedCalls(deps);
    expect(block()).toBeNull();
  });

  it("are kept for every session that is still open", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "a" }, PARENT));
    setDisplayedSession("s2");
    pruneToolCaches(["s1", "s2"]);
    setDisplayedSession("s1");
    injectNestedCalls(deps);
    expect(rowIds()).toEqual(["call-1/1"]);
  });

  it("are dropped together with the other tool caches", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "a" }, PARENT));
    expect(rowIds()).toEqual(["call-1/1"]);
    clearToolCaches();
    injectNestedCalls(deps);
    expect(block()).toBeNull();
  });
});

describe("change notifications", () => {
  it("fire when a nested call begins or ends and stop after unsubscribing", async () => {
    const listener = vi.fn();
    const off = onNestedCallsChanged(listener);
    cacheToolPreRendered(begin("call-1/1", "read", { path: "a" }, PARENT) as any);
    expect(listener).toHaveBeenCalledTimes(1);
    cacheToolPreRendered(done("call-1/1", "read", false, PARENT) as any);
    expect(listener).toHaveBeenCalledTimes(2);
    off();
    cacheToolPreRendered(begin("call-1/2", "read", { path: "b" }, PARENT) as any);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("stay quiet for a model-issued call", () => {
    const listener = vi.fn();
    const off = onNestedCallsChanged(listener);
    cacheToolPreRendered(begin("call-7", "read", { path: "a" }) as any);
    cacheToolPreRendered(done("call-7", "read") as any);
    off();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("diff buttons on nested rows", () => {
  const diffButton = (id: string) =>
    block()?.querySelector(`[data-pi-diff-for="${id}"]`) as HTMLButtonElement | null;

  it("appear on a nested write that has a checkpoint and ask for that checkpoint's diff", async () => {
    await openRun();
    await deliver(begin("call-1/1", "write", { path: "src/new.ts", content: "x" }, PARENT));
    await deliver({
      kind: "tool_checkpoint_map",
      map: { "call-1/1": "cp-1" },
    } as unknown as ViewBoundMsg);
    const button = diffButton("call-1/1");
    expect(button).not.toBeNull();
    expect(rowEls()[0]!.contains(button)).toBe(true);
    button!.click();
    expect(showDiff).toHaveBeenCalledTimes(1);
    expect(showDiff).toHaveBeenCalledWith("cp-1", "src/new.ts");
  });

  it("appear when the checkpoint is known before the call", async () => {
    await openRun();
    await deliver({
      kind: "tool_checkpoint_map",
      map: { "call-1/1": "cp-9" },
    } as unknown as ViewBoundMsg);
    await deliver(begin("call-1/1", "edit", { path: "a.ts" }, PARENT));
    diffButton("call-1/1")!.click();
    expect(showDiff).toHaveBeenCalledWith("cp-9", "a.ts");
  });

  it("are not added twice by repeated passes", async () => {
    await openRun();
    await deliver(begin("call-1/1", "write", { path: "a.ts" }, PARENT));
    await deliver({
      kind: "tool_checkpoint_map",
      map: { "call-1/1": "cp-1" },
    } as unknown as ViewBoundMsg);
    injectNestedCalls(deps);
    injectNestedCalls(deps);
    expect(block()!.querySelectorAll("[data-pi-diff-for]")).toHaveLength(1);
  });

  it("are absent while the checkpoint map has no entry for the nested call", async () => {
    await openRun();
    await deliver(begin("call-1/1", "write", { path: "a.ts" }, PARENT));
    await deliver({
      kind: "tool_checkpoint_map",
      map: { [PARENT]: "cp-parent", "call-1/2": "cp-other" },
    } as unknown as ViewBoundMsg);
    expect(diffButton("call-1/1")).toBeNull();
  });

  it("are absent on a nested call that does not change files, even when the map has an entry", async () => {
    await openRun();
    await deliver(begin("call-1/1", "read", { path: "a.ts" }, PARENT));
    await deliver({
      kind: "tool_checkpoint_map",
      map: { "call-1/1": "cp-1" },
    } as unknown as ViewBoundMsg);
    expect(block()!.querySelectorAll("[data-pi-diff-for]")).toHaveLength(0);
  });

  it("are absent on a nested write without a path", async () => {
    await openRun();
    await deliver(begin("call-1/1", "write", { content: "x" }, PARENT));
    await deliver({
      kind: "tool_checkpoint_map",
      map: { "call-1/1": "cp-1" },
    } as unknown as ViewBoundMsg);
    expect(block()!.querySelectorAll("[data-pi-diff-for]")).toHaveLength(0);
  });
});

const NAME = "mcp__slowok__ping";

function codemodeAssistant(ids: string[]) {
  return {
    role: "assistant",
    content: ids.map((id) => ({
      type: "toolCall",
      id,
      name: "codemode",
      arguments: { script: id },
    })),
    stopReason: "toolUse",
    timestamp: 1,
  };
}

async function openCodemode(ids: string[] = [PARENT]) {
  await deliver({ kind: "run_start" } as ViewBoundMsg);
  await deliver({ kind: "chunk_start", message: codemodeAssistant(ids) } as ViewBoundMsg);
  await deliver({ kind: "chunk_end", message: codemodeAssistant(ids) } as ViewBoundMsg);
  for (const id of ids) await deliver(begin(id, "codemode", { script: id }));
}

const detail = (id: string, name: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  args: "{}",
  status,
  ...extra,
});

const delta = (callId: string, calls: unknown, extra: Record<string, unknown> = {}) =>
  ({
    kind: "tool_delta",
    callId,
    tool: "codemode",
    args: {},
    partial: { details: { calls } },
    ...extra,
  }) as unknown as ViewBoundMsg;

const codemodeDone = (callId: string, calls: unknown) =>
  ({
    kind: "tool_done",
    callId,
    tool: "codemode",
    result: { details: { calls } },
    failed: false,
  }) as unknown as ViewBoundMsg;

const codemodeResult = (id: string, calls: unknown, nestedCalls?: unknown) => ({
  ...toolResult(id),
  toolName: "codemode",
  details: { calls },
  ...(nestedCalls === undefined ? {} : { nestedCalls }),
});

async function resumeCodemode(results: unknown[]) {
  await deliver({
    kind: "history",
    data: [codemodeAssistant([PARENT]), ...results],
  } as unknown as ViewBoundMsg);
}

const errorOf = (el: HTMLElement | undefined) =>
  el?.querySelector<HTMLElement>("[data-pi-nested-error]") ?? null;

const pending = `${PARENT}/?`;

describe("rows of the calls a codemode result reports itself", () => {
  const steps: Record<string, () => ViewBoundMsg> = {
    waiting: () => delta(PARENT, [detail(pending, NAME, "running")]),
    resolved: () => delta(PARENT, [detail(`${PARENT}/1`, NAME, "ok")]),
    begin: () => begin(`${PARENT}/1`, NAME, { path: "x.txt" }, PARENT),
    done: () => done(`${PARENT}/1`, NAME, false, PARENT),
  };
  const orders = [
    ["waiting", "resolved", "begin", "done"],
    ["waiting", "begin", "resolved", "done"],
    ["waiting", "begin", "done", "resolved"],
    ["begin", "waiting", "resolved", "done"],
    ["begin", "waiting", "done", "resolved"],
    ["begin", "done", "waiting", "resolved"],
  ];

  it("show a call that is still waiting to start as one running row", async () => {
    await openCodemode();
    await deliver(steps.waiting!());
    expect(rowIds()).toEqual([`${PARENT}#0`]);
    expect(statuses()).toEqual(["running"]);
    expect(rowEls()[0]!.textContent).toContain(NAME);
  });

  it.each(orders)(
    "show one call once at every step, whichever of its events arrives first: %s, %s, %s, %s",
    async (...order) => {
      await openCodemode();
      for (const step of order) {
        await deliver(steps[step]!());
        expect(rowEls(), `after ${step}`).toHaveLength(1);
      }
      expect(rowIds()).toEqual([`${PARENT}/1`]);
      expect(statuses()).toEqual(["done"]);
    },
  );

  it("show a running call once, with the arguments of the call that runs", async () => {
    await openCodemode();
    await deliver(steps.waiting!());
    await deliver(steps.begin!());
    expect(rowIds()).toEqual([`${PARENT}/1`]);
    expect(statuses()).toEqual(["running"]);
    expect(rowEls()[0]!.textContent).toContain("x.txt");
  });

  it("show a call cancelled before it ended as one ended row while the script runs and after it ends", async () => {
    await openCodemode();
    await deliver(delta(PARENT, [detail(pending, NAME, "cancelled")]));
    expect(statuses()).toEqual(["ended"]);
    await deliver(steps.begin!());
    expect(rowIds()).toEqual([`${PARENT}/1`]);
    expect(statuses()).toEqual(["ended"]);
    await deliver(codemodeDone(PARENT, [detail(pending, NAME, "cancelled")]));
    expect(rowIds()).toEqual([`${PARENT}/1`]);
    expect(statuses()).toEqual(["ended"]);
  });

  it("show a call cancelled before it ended as one ended row after a reload", async () => {
    await resumeCodemode([
      codemodeResult(PARENT, [detail(pending, NAME, "cancelled")], {
        calls: [savedCall(`${PARENT}/1`, NAME, "unfinished")],
        complete: false,
      }),
    ]);
    expect(rowIds()).toEqual([`${PARENT}/1`]);
    expect(statuses()).toEqual(["ended"]);
  });

  it("keep the row of a wait that failed when a later call of the same name runs", async () => {
    await openCodemode();
    await deliver(
      delta(PARENT, [
        detail(pending, NAME, "error", { error: "timed out" }),
        detail(pending, NAME, "running"),
      ]),
    );
    await deliver(steps.begin!());
    expect(rowIds()).toEqual([`${PARENT}#0`, `${PARENT}/1`]);
    expect(statuses()).toEqual(["error", "running"]);
    expect(errorOf(rowEls()[0])!.textContent).toBe("timed out");
  });

  it("pair a waiting call with the call that runs when the script spells the name differently", async () => {
    await openCodemode();
    await deliver(delta(PARENT, [detail(pending, "docs__Search", "running")]));
    await deliver(begin(`${PARENT}/1`, "docs__search", { query: "q" }, PARENT));
    expect(rowIds()).toEqual([`${PARENT}/1`]);
    expect(statuses()).toEqual(["running"]);
  });

  it("count calls of the same name one by one", async () => {
    await openCodemode();
    await deliver(
      delta(PARENT, [detail(pending, NAME, "running"), detail(pending, NAME, "running")]),
    );
    await deliver(begin(`${PARENT}/1`, NAME, { path: "a" }, PARENT));
    await deliver(begin(`${PARENT}/2`, NAME, { path: "b" }, PARENT));
    expect(rowIds()).toEqual([`${PARENT}/1`, `${PARENT}/2`]);
    await deliver(done(`${PARENT}/1`, NAME, false, PARENT));
    await deliver(done(`${PARENT}/2`, NAME, false, PARENT));
    await deliver(
      delta(PARENT, [detail(`${PARENT}/1`, NAME, "ok"), detail(`${PARENT}/2`, NAME, "ok")]),
    );
    expect(rowIds()).toEqual([`${PARENT}/1`, `${PARENT}/2`]);
    expect(statuses()).toEqual(["done", "done"]);
  });

  it("draw the models.* calls as rows of their own, with the cost, and no Show diff", async () => {
    await openCodemode();
    await deliver({
      kind: "tool_checkpoint_map",
      map: { [PARENT]: "cp-parent" },
    } as unknown as ViewBoundMsg);
    await deliver(
      delta(PARENT, [
        detail(`${PARENT}/models.classify/1`, "models.classify", "ok", { cost: 0.0042 }),
        detail(`${PARENT}/models.classify/2`, "models.classify", "cancelled", { cost: 0.5 }),
        detail(`${PARENT}/write/1`, "write", "ok", { args: '{"path":"a.ts"}' }),
        detail(pending, "write", "running", { args: '{"path":"a.ts"}' }),
      ]),
    );
    expect(rowIds()).toEqual([
      `${PARENT}/models.classify/1`,
      `${PARENT}/models.classify/2`,
      `${PARENT}/write/1`,
      `${PARENT}#3`,
    ]);
    expect(statuses()).toEqual(["done", "ended", "done", "running"]);
    expect(rowEls()[0]!.textContent).toContain("$0.0042");
    expect(rowEls()[1]!.textContent).toContain("$0.50");
    expect(block()!.querySelectorAll("[data-pi-diff-for]")).toHaveLength(0);
  });

  it("keep at most MAX_NESTED_ROWS rows below a call, count the rows left out, and show the live rows last", async () => {
    await openCodemode();
    for (let i = 1; i <= 5; i++)
      await deliver(begin(`${PARENT}/${i}`, "read", { path: "a" }, PARENT));
    const models = Array.from({ length: MAX_NESTED_ROWS + 100 }, (_, i) =>
      detail(`${PARENT}/models.m/${i + 1}`, "models.m", "ok"),
    );
    await deliver(delta(PARENT, models));
    expect(rowEls()).toHaveLength(MAX_NESTED_ROWS);
    expect(rowIds()[0]).toBe(`${PARENT}/models.m/106`);
    expect(rowIds().slice(-5)).toEqual([1, 2, 3, 4, 5].map((n) => `${PARENT}/${n}`));
    expect(block()!.querySelector("[data-pi-nested-more]")!.textContent).toContain(
      "105 earlier nested calls",
    );
  });

  describe("count the rows left out once, whichever of the table and the live rows dropped them", () => {
    const OWNER = "s1";
    const live = (parent: string, from: number, to: number) => {
      for (let n = from; n <= to; n++)
        recordNestedToolEvent(OWNER, {
          kind: "tool_begin",
          callId: `${parent}/${n}`,
          parentToolCallId: parent,
          tool: "read",
          args: { path: "p" },
        });
    };
    const reads = (parent: string, from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) =>
        detail(`${parent}/${from + i}`, "read", "ok"),
      );
    const models = (parent: string, count: number) =>
      Array.from({ length: count }, (_, i) =>
        detail(`${parent}/models.m/${i + 1}`, "models.m", "ok"),
      );
    const table = (parent: string, calls: unknown[]) =>
      recordNestedDetails(OWNER, parent, "codemode", calls, true);

    it("for one script that read 400 times", () => {
      live(PARENT, 1, 400);
      table(PARENT, reads(PARENT, 1, 400));
      const { rows, dropped } = nestedRowsOf(OWNER, PARENT);
      expect(rows).toHaveLength(MAX_NESTED_ROWS);
      expect(rows[0]!.id).toBe(`${PARENT}/101`);
      expect(rows.at(-1)!.id).toBe(`${PARENT}/400`);
      expect(dropped).toBe(100);
    });

    it("for four scripts that read 100 times each", () => {
      const parents = ["p1", "p2", "p3", "p4"];
      for (const parent of parents) live(parent, 1, 100);
      for (const parent of parents) table(parent, reads(parent, 1, 100));
      expect(nestedRowsOf(OWNER, "p1")).toEqual({ rows: [], dropped: 100 });
      for (const parent of parents.slice(1)) {
        const { rows, dropped } = nestedRowsOf(OWNER, parent);
        expect(rows).toHaveLength(100);
        expect(dropped).toBe(0);
      }
    });

    it("for a script whose table lost rows to a later script, without showing them twice", () => {
      live("p1", 1, 100);
      live("p2", 1, 50);
      table("p1", reads("p1", 1, 100));
      table("p2", [...models("p2", 250), ...reads("p2", 1, 50)]);
      const first = nestedRowsOf(OWNER, "p1");
      expect(first.rows).toEqual([]);
      expect(first.dropped).toBe(100);
      const second = nestedRowsOf(OWNER, "p2");
      expect(second.rows).toHaveLength(300);
      expect(second.dropped).toBe(0);
    });

    it("for a script whose first reads fell out of the table, without bringing them back at the end", () => {
      live(PARENT, 1, 30);
      table(PARENT, [...reads(PARENT, 1, 30), ...models(PARENT, 290)]);
      const { rows, dropped } = nestedRowsOf(OWNER, PARENT);
      expect(rows).toHaveLength(MAX_NESTED_ROWS);
      expect(dropped).toBe(20);
      const ids = rows.map((row) => row.id);
      for (let n = 1; n <= 20; n++) expect(ids).not.toContain(`${PARENT}/${n}`);
      expect(ids[0]).toBe(`${PARENT}/21`);
      expect(ids.at(-1)).toBe(`${PARENT}/models.m/290`);
    });

    it("for calls below a dropped call whose own row the table still has", () => {
      live(PARENT, 1, 1);
      recordNestedToolEvent(OWNER, {
        kind: "tool_begin",
        callId: `${PARENT}/1/1`,
        parentToolCallId: `${PARENT}/1`,
        tool: "read",
        args: {},
      });
      table(PARENT, reads(PARENT, 1, 1));
      const { rows, dropped } = nestedRowsOf(OWNER, PARENT);
      expect(rows.map((row) => row.id)).toEqual([`${PARENT}/1`, `${PARENT}/1/1`]);
      expect(dropped).toBe(0);
    });
  });

  it("take rows from the table changed least recently when the tables of a session hold too many", async () => {
    await openCodemode(["call-1", "call-2"]);
    const models = (parent: string) =>
      Array.from({ length: 200 }, (_, i) =>
        detail(`${parent}/models.m/${i + 1}`, "models.m", "ok"),
      );
    await deliver(delta("call-1", models("call-1")));
    await deliver(delta("call-2", models("call-2")));
    expect(rowEls("call-1")).toHaveLength(100);
    expect(rowEls("call-2")).toHaveLength(200);
    expect(block("call-1")!.querySelector("[data-pi-nested-more]")!.textContent).toContain(
      "100 earlier nested calls",
    );
  });

  it("keep the block of a call whose table lost every row to a later call, with only the count", async () => {
    await openCodemode(["call-1", "call-2"]);
    const reads = (parent: string, count: number) =>
      Array.from({ length: count }, (_, i) => detail(`${parent}/${i + 1}`, "read", "ok"));
    await deliver(delta("call-1", reads("call-1", 4)));
    expect(rowEls("call-1")).toHaveLength(4);
    await deliver(delta("call-2", reads("call-2", MAX_NESTED_ROWS + 20)));
    expect(rowEls("call-2")).toHaveLength(MAX_NESTED_ROWS);
    expect(block("call-1"), "the 4 rows are counted, so the block stays").not.toBeNull();
    expect(rowEls("call-1")).toHaveLength(0);
    expect(block("call-1")!.querySelector("[data-pi-nested-more]")!.textContent).toContain(
      "4 earlier nested calls",
    );
  });

  it("show the error of a failed call under its row, in one line with the whole text in the title", async () => {
    await openCodemode();
    await deliver(begin(`${PARENT}/1`, "read", { path: "a" }, PARENT));
    await deliver(done(`${PARENT}/1`, "read", true, PARENT));
    expect(errorOf(rowEls()[0])).toBeNull();
    const long = "x".repeat(300);
    await deliver(delta(PARENT, [detail(`${PARENT}/1`, "read", "error", { error: long })]));
    expect(rowIds()).toEqual([`${PARENT}/1`]);
    const reason = errorOf(rowEls()[0])!;
    expect(reason.title).toBe(long);
    expect(reason.textContent!.length).toBeLessThanOrEqual(160);
  });

  it("show the error of a call from the saved record after a reload", async () => {
    await resumeCodemode([
      codemodeResult(PARENT, [], {
        calls: [
          savedCall(`${PARENT}/1`, "bash", "error", {
            arguments: { command: "ls" },
            error: "exit 2",
          }),
        ],
        complete: true,
      }),
    ]);
    expect(rowIds()).toEqual([`${PARENT}/1`]);
    expect(errorOf(rowEls()[0])!.textContent).toBe("exit 2");
  });

  it("show the one failed wait after a reload when the result has no saved nested calls", async () => {
    await resumeCodemode([
      codemodeResult(PARENT, [detail(pending, NAME, "error", { error: "server never connected" })]),
    ]);
    expect(rowIds()).toEqual([`${PARENT}#0`]);
    expect(statuses()).toEqual(["error"]);
    expect(errorOf(rowEls()[0])!.textContent).toBe("server never connected");
  });

  it("replace a partial table with the final result of the card", async () => {
    await openCodemode();
    await deliver(delta(PARENT, [detail(pending, NAME, "running")]));
    expect(statuses()).toEqual(["running"]);
    await resumeCodemode([
      codemodeResult(PARENT, [detail(pending, NAME, "error", { error: "gone" })]),
    ]);
    expect(rowIds()).toEqual([`${PARENT}#0`]);
    expect(statuses()).toEqual(["error"]);
  });

  it("read the details of a card without telling the listeners", async () => {
    const changed = vi.fn();
    const off = onNestedCallsChanged(changed);
    await resumeCodemode([
      codemodeResult(PARENT, [detail(pending, NAME, "error", { error: "e" })]),
    ]);
    off();
    expect(rowIds()).toEqual([`${PARENT}#0`]);
    expect(changed).not.toHaveBeenCalled();
  });

  it("ignore details that are not codemode's rows", async () => {
    await openCodemode();
    const wrong: unknown[] = [
      "none",
      null,
      [null, 3, {}],
      [{ id: pending, name: NAME, status: "running" }],
      [detail(pending, NAME, "paused")],
      [detail("call-9/1", NAME, "ok")],
      [detail(`${PARENT}/1x`, NAME, "ok")],
      [detail(`${PARENT}/12/3`, NAME, "ok")],
    ];
    for (const calls of wrong) {
      await deliver(delta(PARENT, calls));
      expect(block(), JSON.stringify(calls)).toBeNull();
    }
    await deliver({
      ...delta(PARENT, [detail(pending, NAME, "running")]),
      tool: "call_tool",
    } as any);
    expect(block()).toBeNull();
    await deliver(
      delta(`${PARENT}/1`, [detail(pending, NAME, "running")], { parentToolCallId: PARENT }),
    );
    expect(block()).toBeNull();
  });

  it("do not read the details of a card of another tool", async () => {
    await resume(
      [PARENT],
      [
        {
          ...toolResult(PARENT),
          details: { calls: [detail(pending, NAME, "error", { error: "x" })] },
        },
      ],
    );
    expect(block()).toBeNull();
  });

  it("settle the live rows when the script ends and leave the rows of the last snapshot as they were", async () => {
    await openCodemode();
    await deliver(delta(PARENT, [detail(pending, "a_tool", "running")]));
    await deliver(begin(`${PARENT}/2`, "other_tool", {}, PARENT));
    await deliver(codemodeDone(PARENT, [detail(pending, "a_tool", "running")]));
    const { rows } = nestedRowsOf("s1", PARENT);
    expect(rows.map((row) => row.status)).toEqual(["running", "ended"]);
  });

  it("draw the block inside the assistant message, where the default scope of chat search reaches", async () => {
    await openCodemode();
    await deliver(delta(PARENT, [detail(pending, NAME, "running")]));
    expect(scopeCategory(block())).toBe("base");
  });
});
