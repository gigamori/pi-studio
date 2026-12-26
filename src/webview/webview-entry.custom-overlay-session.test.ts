// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const posted: { kind: string; [key: string]: unknown }[] = [];
const bootPosted: { kind: string; [key: string]: unknown }[] = [];

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function hostSays(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

const snapshot = (sessionId: string) => ({
  kind: "snapshot",
  data: {
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming: false,
    sessionId,
    messageCount: 0,
  },
});

const openOverlay = (overlayId: string, sessionId?: string) => ({
  kind: "ext_custom_open",
  overlayId,
  lines: [`overlay ${overlayId}`],
  ...(sessionId === undefined ? {} : { sessionId }),
});

const closeOverlay = (overlayId: string) => ({ kind: "ext_custom_close", overlayId });

const overlayShown = () =>
  document.querySelector<HTMLElement>(".ext-custom-overlay")!.style.display === "flex";

const dismissesPosted = () => posted.filter((message) => message.kind === "ext_custom_dismiss");

const OVERLAY_IDS = ["o1", "o2"];

function closeAllOverlays(): void {
  for (const id of OVERLAY_IDS) hostSays(closeOverlay(id));
}

beforeAll(async () => {
  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "tab-1";
  (window as any).__PI_SURFACE_KIND__ = "editor";
  document.body.innerHTML = '<div id="app"></div>';
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: (message: { kind: string }) => posted.push(message),
    getState: () => undefined,
    setState: () => {},
  });
  await import("./webview-entry.ts");
  await settle(100);
  for (const answer of [
    { kind: "session_up" },
    snapshot("session-A"),
    { kind: "history", data: [], entryIds: [] },
    {
      kind: "tabs",
      tabs: [
        { tabId: "tab-A", sessionId: "session-A", sessionPath: "", name: "A" },
        { tabId: "tab-B", sessionId: "session-B", sessionPath: "", name: "B" },
      ],
      activeTabId: "tab-A",
    },
    { kind: "ui_config", enableRoleMode: false, enableTaskflow: false, mermaid: {}, modes: [] },
  ]) {
    hostSays(answer);
  }
  await settle(300);
  bootPosted.push(...posted);
});

beforeEach(() => {
  closeAllOverlays();
  hostSays(snapshot("session-A"));
  posted.length = 0;
});

afterEach(() => {
  closeAllOverlays();
});

describe("a custom overlay that names the session shown", () => {
  it("shows it", () => {
    hostSays(openOverlay("o1", "session-A"));

    expect(overlayShown()).toBe(true);
  });

  it("keeps it open when a snapshot of the same session arrives", () => {
    hostSays(openOverlay("o1", "session-A"));

    hostSays(snapshot("session-A"));

    expect(overlayShown()).toBe(true);
    expect(dismissesPosted()).toEqual([]);
  });
});

describe("a custom overlay that names no session", () => {
  it("shows it whatever session is shown", () => {
    hostSays(openOverlay("o1"));

    expect(overlayShown()).toBe(true);
  });
});

describe("a custom overlay that names another session than the one shown", () => {
  it("does not show it, and answers nothing", () => {
    hostSays(snapshot("session-B"));

    hostSays(openOverlay("o1", "session-A"));

    expect(overlayShown()).toBe(false);
    expect(dismissesPosted()).toEqual([]);
  });
});

describe("a custom overlay that is open when a snapshot shows another session", () => {
  it("hides it and sends no dismiss for it", () => {
    hostSays(openOverlay("o1", "session-A"));
    expect(overlayShown()).toBe(true);

    hostSays(snapshot("session-B"));

    expect(overlayShown()).toBe(false);
    expect(dismissesPosted()).toEqual([]);
  });

  it("shows the overlay again when the host sends it after the snapshot of its session", () => {
    hostSays(openOverlay("o1", "session-A"));
    hostSays(snapshot("session-B"));
    hostSays(snapshot("session-A"));

    hostSays(openOverlay("o1", "session-A"));

    expect(overlayShown()).toBe(true);
  });
});

describe("a custom overlay that replaces the one shown", () => {
  it("posts a dismiss for the old overlay when both name the session shown", () => {
    hostSays(openOverlay("o1", "session-A"));

    hostSays(openOverlay("o2", "session-A"));

    expect(dismissesPosted().map((message) => message.overlayId)).toEqual(["o1"]);
    expect(overlayShown()).toBe(true);
  });
});

describe("the session tree overlay and the session the face shows", () => {
  const NODES = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      role: "user",
      text: "ask",
      isLeaf: false,
      childCount: 1,
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      role: "assistant",
      text: "reply",
      isLeaf: true,
      childCount: 0,
    },
  ];

  const treeBackdrop = () =>
    [...document.querySelectorAll<HTMLElement>(".overlay-backdrop")].find((el) =>
      [...el.querySelectorAll("span")].some((span) => span.textContent === "Session Tree"),
    );
  const treeShown = () => treeBackdrop() !== undefined && treeBackdrop()!.style.display === "flex";
  const press = (key: string) =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const openTree = (sessionId = "session-A") =>
    hostSays({ kind: "tree_data", nodes: NODES, leafId: "a1", sessionId });
  const postedOfKinds = (...kinds: string[]) =>
    posted.filter((message) => kinds.includes(message.kind));
  const overlayFocusFalse = () =>
    posted.filter((message) => message.kind === "overlay_focus" && message.active === false);

  beforeEach(() => {
    for (let i = 0; i < 8 && treeShown(); i++) press("Escape");
    posted.length = 0;
  });

  it("T3: hides the tree of session-A when the face comes to show session-B, answering nothing", () => {
    openTree();
    expect(treeShown()).toBe(true);

    hostSays(snapshot("session-B"));

    expect(treeShown()).toBe(false);
    expect(postedOfKinds("tree_abort_summary")).toEqual([]);
    expect(postedOfKinds("tree_closed")).toEqual([]);
    expect(overlayFocusFalse()).toHaveLength(1);
  });

  it("T3: does not open the tree of session-A while the face shows session-B", () => {
    hostSays(snapshot("session-B"));

    openTree();

    expect(treeShown()).toBe(false);
    expect(postedOfKinds("overlay_focus").filter((message) => message.active === true)).toEqual([]);
  });

  it("restores the owner of a held tree after opening another session's tree", () => {
    openTree("session-A");
    const search = treeBackdrop()!.querySelector<HTMLInputElement>(
      'input[placeholder="Search tree..."]',
    )!;
    search.value = "ask";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    hostSays(snapshot("session-B"));
    openTree("session-B");
    expect(search.value).toBe("");
    search.value = "reply";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    hostSays(snapshot("session-A"));
    hostSays({
      kind: "tree_data",
      nodes: NODES,
      leafId: "a1",
      sessionId: "session-A",
      reshow: true,
    });

    expect(treeShown()).toBe(true);
    expect(search.value).toBe("ask");
    posted.length = 0;
    press("Escape");
    expect(postedOfKinds("tree_closed")).toEqual([
      expect.objectContaining({ sessionId: "session-A" }),
    ]);
  });

  it("does not render a delayed branch summary after switching sessions", async () => {
    const message = document.createElement("assistant-message");
    (message as any).message = { role: "assistant", content: [] };
    document.body.append(message);
    try {
      hostSays({
        kind: "show_branch_summary",
        parentId: "p",
        summary: "A summary",
        summaryId: "summary-a",
        sessionId: "session-A",
      });
      hostSays(snapshot("session-B"));
      await settle(250);
      expect(document.querySelector('[data-branch-summary-id="summary-a"]')).toBeNull();

      hostSays({
        kind: "show_branch_summary",
        parentId: "p",
        summary: "B summary",
        summaryId: "summary-b",
        sessionId: "session-B",
      });
      await settle(250);
      expect(document.querySelector('[data-branch-summary-id="summary-b"]')).not.toBeNull();
    } finally {
      document.querySelector('[data-branch-summary-id="summary-a"]')?.remove();
      document.querySelector('[data-branch-summary-id="summary-b"]')?.remove();
      message.remove();
    }
  });

  it("T3b: closes the tree and answers nothing when the host says tree_close on re-init", () => {
    openTree();
    expect(treeShown()).toBe(true);

    hostSays({ kind: "tree_close" });

    expect(treeShown()).toBe(false);
    expect(postedOfKinds("tree_abort_summary", "tree_closed")).toEqual([]);
    expect(overlayFocusFalse()).toHaveLength(1);
  });
});

describe("a stale plain move result and a branch summary wait started after it", () => {
  const NODES = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      role: "user",
      text: "ask",
      isLeaf: false,
      childCount: 2,
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      role: "assistant",
      text: "reply",
      isLeaf: true,
      childCount: 0,
    },
    {
      id: "b1",
      parentId: "u1",
      type: "message",
      role: "assistant",
      text: "other",
      isLeaf: false,
      childCount: 0,
    },
  ];

  const treeBackdrop = () =>
    [...document.querySelectorAll<HTMLElement>(".overlay-backdrop")].find((el) =>
      [...el.querySelectorAll("span")].some((span) => span.textContent === "Session Tree"),
    );
  const treeShown = () => treeBackdrop() !== undefined && treeBackdrop()!.style.display === "flex";
  const press = (key: string) =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const openTree = () =>
    hostSays({ kind: "tree_data", nodes: NODES, leafId: "a1", sessionId: "session-A" });
  const postedOfKinds = (...kinds: string[]) =>
    posted.filter((message) => kinds.includes(message.kind));
  const rowOf = (text: string) =>
    [...treeBackdrop()!.querySelectorAll<HTMLElement>("[data-vi]")].find((el) =>
      el.textContent?.includes(text),
    )!;

  beforeEach(() => {
    for (let i = 0; i < 8 && treeShown(); i++) press("Escape");
    posted.length = 0;
  });

  it("keeps the later summary wait open and answers nothing for it", () => {
    openTree();
    expect(treeShown()).toBe(true);

    rowOf("other").dispatchEvent(new MouseEvent("click"));
    expect(postedOfKinds("tree_navigate")).toEqual([
      expect.objectContaining({ targetId: "b1", sessionId: "session-A" }),
    ]);
    expect(treeShown()).toBe(false);

    openTree();
    expect(treeShown()).toBe(true);
    treeBackdrop()!
      .querySelector<HTMLButtonElement>('button[title="Summarize this branch"]')!
      .click();
    expect(postedOfKinds("tree_summarize_branch")).toEqual([
      expect.objectContaining({ leafId: "u1", sessionId: "session-A" }),
    ]);
    posted.length = 0;

    hostSays({
      kind: "tree_navigate_result",
      success: true,
      scrollToId: "b1",
      sessionId: "session-A",
    });

    expect(treeShown()).toBe(true);
    expect(postedOfKinds("tree_closed", "tree_abort_summary")).toEqual([]);
  });
});

describe("a tree closed by its own successful summary move", () => {
  const NODES = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      role: "user",
      text: "ask",
      isLeaf: false,
      childCount: 1,
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      role: "assistant",
      text: "reply",
      isLeaf: true,
      childCount: 0,
    },
  ];

  const treeBackdrop = () =>
    [...document.querySelectorAll<HTMLElement>(".overlay-backdrop")].find((el) =>
      [...el.querySelectorAll("span")].some((span) => span.textContent === "Session Tree"),
    );
  const treeShown = () => treeBackdrop() !== undefined && treeBackdrop()!.style.display === "flex";
  const press = (key: string, init: KeyboardEventInit = {}) =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  const openTree = () =>
    hostSays({ kind: "tree_data", nodes: NODES, leafId: "a1", sessionId: "session-A" });
  const postedOfKinds = (...kinds: string[]) =>
    posted.filter((message) => kinds.includes(message.kind));

  beforeEach(() => {
    for (let i = 0; i < 8 && treeShown(); i++) press("Escape");
    posted.length = 0;
  });

  it("does not come back when a reshow arrives before the close is answered", () => {
    openTree();
    expect(treeShown()).toBe(true);

    press("Enter", { shiftKey: true });
    expect(postedOfKinds("tree_navigate_with_summary")).toEqual([
      expect.objectContaining({ targetId: "a1", sessionId: "session-A" }),
    ]);

    hostSays({
      kind: "tree_navigate_result",
      success: true,
      scrollToId: "a1",
      sessionId: "session-A",
    });
    expect(treeShown()).toBe(false);
    expect(postedOfKinds("tree_closed")).toEqual([
      expect.objectContaining({ sessionId: "session-A" }),
    ]);
    posted.length = 0;

    hostSays(snapshot("session-B"));
    hostSays(snapshot("session-A"));
    hostSays({
      kind: "tree_data",
      nodes: NODES,
      leafId: "a1",
      sessionId: "session-A",
      reshow: true,
    });

    expect(treeShown()).toBe(false);
    expect(postedOfKinds("tree_closed", "tree_abort_summary")).toEqual([]);
  });
});

describe("keyboard relay focus while other overlays are open", () => {
  const NODES = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      role: "user",
      text: "ask",
      isLeaf: false,
      childCount: 1,
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      role: "assistant",
      text: "reply",
      isLeaf: true,
      childCount: 0,
    },
  ];

  const treeBackdrop = () =>
    [...document.querySelectorAll<HTMLElement>(".overlay-backdrop")].find((el) =>
      [...el.querySelectorAll("span")].some((span) => span.textContent === "Session Tree"),
    );
  const treeShown = () => treeBackdrop() !== undefined && treeBackdrop()!.style.display === "flex";
  const press = (key: string) =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const openTree = () =>
    hostSays({ kind: "tree_data", nodes: NODES, leafId: "a1", sessionId: "session-A" });
  const postedOfKinds = (...kinds: string[]) =>
    posted.filter((message) => kinds.includes(message.kind));
  const overlayFocusFalse = () =>
    posted.filter((message) => message.kind === "overlay_focus" && message.active === false);
  const overlayFocus = () => posted.filter((message) => message.kind === "overlay_focus");
  const openItemList = () =>
    hostSays({
      kind: "item_list",
      pickerId: "pick-1",
      title: "Pick",
      items: [{ id: "i1", label: "One" }],
    });
  const itemPickerShown = () =>
    document.querySelector<HTMLElement>("#sdk-item-picker")!.style.display === "block";
  const itemRow = (label: string) =>
    [...document.querySelectorAll<HTMLElement>("#sdk-item-picker [data-idx]")].find((el) =>
      el.textContent?.includes(label),
    )!;

  beforeEach(() => {
    for (let i = 0; i < 8 && treeShown(); i++) press("Escape");
    hostSays({ kind: "dismiss_dialog" });
    document.dispatchEvent(new MouseEvent("click"));
    posted.length = 0;
  });

  it("keeps the relay focus when the item picker closes over a still-open tree", () => {
    openTree();
    openItemList();
    expect(itemPickerShown()).toBe(true);

    itemRow("One").dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(treeShown()).toBe(true);
    expect(overlayFocusFalse()).toEqual([]);
  });

  it("keeps the relay focus when the model picker closes over a still-open tree", () => {
    openTree();
    hostSays({
      kind: "model_catalog",
      open: true,
      requestId: "m-1",
      status: "unverified",
      models: [{ id: "m1", provider: "p" }],
      activeId: "m1",
    });

    document.dispatchEvent(new MouseEvent("click"));

    expect(treeShown()).toBe(true);
    expect(overlayFocusFalse()).toEqual([]);
  });

  it("keeps the relay focus when a re-init tree_close arrives with the item picker open", () => {
    openItemList();
    openTree();

    hostSays({ kind: "tree_close" });

    expect(treeShown()).toBe(false);
    expect(itemPickerShown()).toBe(true);
    expect(overlayFocusFalse()).toEqual([]);
  });

  it("re-reports the relay focus when the renderer re-inits with the tree open", () => {
    openTree();
    posted.length = 0;

    hostSays({
      kind: "composer_transition",
      fromSessionId: "session-X",
      toSessionId: "session-A",
      bindingRevision: 1,
    });

    expect(postedOfKinds("init")).toHaveLength(1);
    expect(overlayFocus()).toEqual([expect.objectContaining({ active: true })]);
  });

  it("reports the relay focus when the renderer boots", () => {
    expect(bootPosted.filter((message) => message.kind === "overlay_focus")).toEqual([
      expect.objectContaining({ active: false }),
    ]);
  });
});
