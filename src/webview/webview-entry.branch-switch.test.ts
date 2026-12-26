// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

const posted: Record<string, unknown>[] = [];

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REPAINT = 280;

function hostSays(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

function snapshot(extra: Record<string, unknown> = {}): unknown {
  return {
    kind: "snapshot",
    data: {
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      compacting: false,
      sessionId: "session-1",
      messageCount: 0,
      ...extra,
    },
  };
}

const INIT_ANSWER: unknown[] = [
  { kind: "session_up" },
  snapshot(),
  { kind: "history", data: [], entryIds: [] },
  { kind: "tool_checkpoint_map", map: {} },
  { kind: "system_prompt", text: "", hidden: true },
  {
    kind: "tabs",
    tabs: [{ tabId: "tab-1", sessionId: "session-1", sessionPath: "", name: "Chat" }],
    activeTabId: "tab-1",
  },
  { kind: "cmd_catalog", commands: [{ label: "/new", description: "New", category: "built-in" }] },
  {
    kind: "ui_config",
    enableRoleMode: true,
    enableTaskflow: true,
    hideThinkingBlock: false,
    mermaid: {},
    modes: [],
    browserChatAvailable: false,
  },
  { kind: "project_list", projects: ["alpha"], selected: "alpha" },
];

type Siblings = { index: number; total: number; prevId?: string; nextId?: string };

let stamp = 0;

function user(entryId: string, text: string, siblings?: Siblings): Record<string, unknown> {
  stamp += 1;
  return {
    role: "user",
    content: text,
    timestamp: stamp,
    entryId,
    ...(siblings ? { siblings } : {}),
  };
}

function assistant(entryId: string, text: string): Record<string, unknown> {
  stamp += 1;
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    stopReason: "stop",
    timestamp: stamp,
    entryId,
  };
}

function branchRow(extra: Record<string, unknown>): Record<string, unknown> {
  stamp += 1;
  return {
    role: "custom",
    customType: "branchPoint",
    display: true,
    content: "",
    total: 2,
    timestamp: stamp,
    ...extra,
  };
}

async function showHistory(items: Record<string, unknown>[]): Promise<void> {
  hostSays({ kind: "history", data: items, entryIds: [] });
  await settle(REPAINT);
}

const bubbles = () => [...document.querySelectorAll<HTMLElement>("user-message")];
const navOf = (bubble: HTMLElement) =>
  bubble.querySelector<HTMLElement>("[data-pi-branch-nav]") as HTMLElement;
const buttonOf = (bubble: HTMLElement, dir: "prev" | "next") =>
  navOf(bubble).querySelector<HTMLButtonElement>(`[data-pi-branch-dir="${dir}"]`)!;
const row = () => document.querySelector<HTMLElement>("[data-pi-branch-row]");
const rowButtons = () => [...row()!.querySelectorAll<HTMLButtonElement>("button")];
const switches = () =>
  posted
    .filter((message) => message.kind === "branch_switch")
    .map(({ origin: _origin, ...rest }) => rest);

const THREE_OF_THREE: Siblings = { index: 2, total: 3, prevId: "u-first", nextId: "u-third" };

beforeAll(async () => {
  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "tab-1";
  (window as any).__PI_SURFACE_KIND__ = "editor";
  document.body.innerHTML = '<div id="app"></div>';
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: (message: Record<string, unknown>) => posted.push(message),
    getState: () => undefined,
    setState: () => {},
  });
  await import("./webview-entry.ts");
  await settle(100);
  for (const answer of INIT_ANSWER) hostSays(answer);
  await settle(500);
}, 30_000);

beforeEach(async () => {
  hostSays(snapshot());
  hostSays({ kind: "tree_navigate_result", success: false, error: "reset" });
  await showHistory([]);
  posted.length = 0;
});

describe("the \u2039 n/m \u203A control of a user bubble", () => {
  it("sits in a bubble that has siblings, outside the bubble's text container, and in no other", async () => {
    await showHistory([
      user("u-second", "ask", THREE_OF_THREE),
      assistant("a1", "reply"),
      user("u-plain", "other ask"),
    ]);

    const [withSiblings, plain] = bubbles();
    expect(navOf(withSiblings!).textContent).toBe("\u20392/3\u203A");
    expect(withSiblings!.querySelector(".user-message-container [data-pi-branch-nav]")).toBeNull();
    expect(plain!.querySelector("[data-pi-branch-nav]")).toBeNull();
  });

  it("follows the bubble's text whether the siblings come with a new bubble or later", async () => {
    const navFollowsText = (bubble: HTMLElement) => {
      const container = bubble.querySelector(".user-message-container")!;
      return (
        (container.compareDocumentPosition(navOf(bubble)) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      );
    };
    await showHistory([user("u-a", "ask", THREE_OF_THREE), assistant("a1", "reply")]);
    expect(bubbles().map(navFollowsText)).toEqual([true]);

    await showHistory([
      user("u-a", "ask", THREE_OF_THREE),
      assistant("a1", "reply"),
      user("u-b", "next ask", { index: 1, total: 2, nextId: "u-c" }),
      assistant("a2", "reply"),
    ]);
    expect(bubbles().map(navFollowsText)).toEqual([true, true]);

    await showHistory([]);
    const ask = (siblings?: Siblings) => ({
      ...user("u-d", "plain ask", siblings),
      timestamp: 6001,
    });
    const reply = { ...assistant("a3", "reply"), timestamp: 6002 };
    await showHistory([ask(), reply]);
    const before = bubbles()[0]!;
    await showHistory([ask({ index: 2, total: 2, prevId: "u-e" }), reply]);
    expect(bubbles()[0]).toBe(before);
    expect(bubbles().map(navFollowsText)).toEqual([true]);
  });

  it("sends the neighbour's id and the shown session when \u2039 or \u203A is clicked", async () => {
    await showHistory([user("u-second", "ask", THREE_OF_THREE), assistant("a1", "reply")]);
    const [bubble] = bubbles();

    buttonOf(bubble!, "prev").click();

    expect(switches()).toEqual([
      { kind: "branch_switch", entryId: "u-first", sessionId: "session-1" },
    ]);
  });

  it("sends the id of \u203A the same way", async () => {
    await showHistory([user("u-second", "ask", THREE_OF_THREE), assistant("a1", "reply")]);

    buttonOf(bubbles()[0]!, "next").click();

    expect(switches()).toEqual([
      { kind: "branch_switch", entryId: "u-third", sessionId: "session-1" },
    ]);
  });

  it("disables \u2039 on the first sibling and \u203A on the last, and sends nothing from a disabled one", async () => {
    await showHistory([
      user("u-first", "ask", { index: 1, total: 2, nextId: "u-last" }),
      assistant("a1", "reply"),
      user("u-last", "ask again", { index: 2, total: 2, prevId: "u-first" }),
      assistant("a2", "reply"),
    ]);
    const [first, last] = bubbles();

    expect(buttonOf(first!, "prev").disabled).toBe(true);
    expect(buttonOf(first!, "next").disabled).toBe(false);
    expect(buttonOf(last!, "prev").disabled).toBe(false);
    expect(buttonOf(last!, "next").disabled).toBe(true);
    buttonOf(first!, "prev").click();
    buttonOf(last!, "next").click();

    expect(switches()).toEqual([]);
  });

  it("sends the new id when a reused bubble gets another history, not the one it had", async () => {
    const same = (entryId: string, siblings: Siblings) => ({
      ...user(entryId, "ask", siblings),
      timestamp: 5001,
    });
    const reply = (entryId: string) => ({ ...assistant(entryId, "reply"), timestamp: 5002 });
    await showHistory([
      same("u-a", { index: 2, total: 3, prevId: "old-prev", nextId: "old-next" }),
      reply("a1"),
    ]);
    const before = bubbles()[0]!;
    expect(before.dataset.piBranchPrev).toBe("old-prev");

    await showHistory([same("u-b", { index: 3, total: 3, prevId: "new-prev" }), reply("a2")]);
    const after = bubbles()[0]!;
    buttonOf(after, "prev").click();

    expect(after).toBe(before);
    expect(switches()).toEqual([
      { kind: "branch_switch", entryId: "new-prev", sessionId: "session-1" },
    ]);
    expect(navOf(after).textContent).toBe("‹3/3›");
  });

  it("takes the control off a bubble that has no siblings any more", async () => {
    await showHistory([user("u-a", "ask", THREE_OF_THREE), assistant("a1", "reply")]);
    expect(bubbles()[0]!.querySelector("[data-pi-branch-nav]")).not.toBeNull();

    await showHistory([user("u-a", "ask"), assistant("a1", "reply")]);

    expect(bubbles()[0]!.querySelector("[data-pi-branch-nav]")).toBeNull();
    expect(bubbles()[0]!.dataset.piBranchPrev).toBeUndefined();
  });

  it("is put on every user bubble of a run of user bubbles, not on the first only", async () => {
    await showHistory([
      user("u-1", "first", { index: 1, total: 2, nextId: "n-1" }),
      user("u-2", "second", { index: 1, total: 2, nextId: "n-2" }),
      assistant("a1", "reply"),
    ]);
    const [first, second] = bubbles();

    expect(navOf(first!)).not.toBeNull();
    expect(navOf(second!)).not.toBeNull();
    buttonOf(second!, "next").click();

    expect(switches()).toEqual([{ kind: "branch_switch", entryId: "n-2", sessionId: "session-1" }]);
  });
});

describe("when the control is disabled", () => {
  const ITEMS = () => [user("u-second", "ask", THREE_OF_THREE), assistant("a1", "reply")];

  it("is off while a response streams, and on again when it does not", async () => {
    await showHistory(ITEMS());
    const [bubble] = bubbles();
    expect(buttonOf(bubble!, "prev").disabled).toBe(false);

    hostSays(snapshot({ streaming: true }));
    expect(buttonOf(bubble!, "prev").disabled).toBe(true);
    expect(buttonOf(bubble!, "next").disabled).toBe(true);
    buttonOf(bubble!, "prev").click();
    expect(switches()).toEqual([]);

    hostSays(snapshot({ streaming: false }));
    expect(buttonOf(bubble!, "prev").disabled).toBe(false);
    buttonOf(bubble!, "prev").click();
    expect(switches()).toHaveLength(1);
  });

  it("is off while a compaction runs, and on again when it ends", async () => {
    await showHistory(ITEMS());
    const [bubble] = bubbles();
    expect(buttonOf(bubble!, "next").disabled).toBe(false);

    hostSays(snapshot({ compacting: true }));
    expect(buttonOf(bubble!, "prev").disabled).toBe(true);
    expect(buttonOf(bubble!, "next").disabled).toBe(true);
    buttonOf(bubble!, "next").click();
    expect(switches()).toEqual([]);

    hostSays(snapshot({ compacting: false }));
    expect(buttonOf(bubble!, "next").disabled).toBe(false);
    buttonOf(bubble!, "next").click();
    expect(switches()).toHaveLength(1);
  });

  it("is checked again by the click itself, for a button that was left enabled", async () => {
    await showHistory(ITEMS());
    const [bubble] = bubbles();

    hostSays(snapshot({ streaming: true }));
    buttonOf(bubble!, "next").disabled = false;
    buttonOf(bubble!, "next").click();
    hostSays(snapshot({ streaming: false, compacting: true }));
    buttonOf(bubble!, "next").disabled = false;
    buttonOf(bubble!, "next").click();

    expect(switches()).toEqual([]);
  });

  it("is off while an inline edit is open, and on again when it is cancelled", async () => {
    await showHistory(ITEMS());
    const [bubble] = bubbles();
    expect(buttonOf(bubble!, "prev").disabled).toBe(false);

    bubble!
      .querySelector<HTMLButtonElement>('[data-pi-branch] button[title="Edit & resend"]')!
      .click();
    expect(buttonOf(bubble!, "prev").disabled).toBe(true);
    expect(buttonOf(bubble!, "next").disabled).toBe(true);
    buttonOf(bubble!, "prev").click();
    expect(switches()).toEqual([]);

    bubble!.querySelector<HTMLButtonElement>('button[title="Cancel"]')!.click();
    expect(buttonOf(bubble!, "prev").disabled).toBe(false);
  });
});

describe("a second click while a switch is in flight", () => {
  const ITEMS = () => [user("u-second", "ask", THREE_OF_THREE), assistant("a1", "reply")];

  it("sends nothing until the history of the first one has come and been painted", async () => {
    await showHistory(ITEMS());
    const [bubble] = bubbles();

    buttonOf(bubble!, "next").click();
    expect(buttonOf(bubble!, "prev").disabled).toBe(true);
    expect(buttonOf(bubble!, "next").disabled).toBe(true);
    buttonOf(bubble!, "next").click();
    buttonOf(bubble!, "prev").click();
    expect(switches()).toHaveLength(1);

    hostSays({ kind: "history", data: ITEMS(), entryIds: [] });
    await settle(REPAINT);
    expect(buttonOf(bubbles()[0]!, "next").disabled).toBe(false);
    buttonOf(bubbles()[0]!, "next").click();

    expect(switches()).toHaveLength(2);
  });

  it("is let go at once when the host answers with a failure", async () => {
    await showHistory(ITEMS());
    const [bubble] = bubbles();
    buttonOf(bubble!, "next").click();
    expect(buttonOf(bubble!, "next").disabled).toBe(true);

    hostSays({ kind: "tree_navigate_result", success: false, error: "busy" });

    expect(buttonOf(bubble!, "next").disabled).toBe(false);
    buttonOf(bubble!, "next").click();
    expect(switches()).toHaveLength(2);
  });

  it("is let go when the host answers with a fault alone, and the next click is sent", async () => {
    await showHistory(ITEMS());
    const [bubble] = bubbles();
    buttonOf(bubble!, "next").click();
    expect(buttonOf(bubble!, "next").disabled).toBe(true);

    hostSays({ kind: "fault", error: "No session to switch in" });

    expect(buttonOf(bubble!, "next").disabled).toBe(false);
    buttonOf(bubble!, "next").click();
    expect(switches()).toHaveLength(2);
  });

  it("stays held when the host answers with a success, until the history comes", async () => {
    await showHistory(ITEMS());
    const [bubble] = bubbles();
    buttonOf(bubble!, "next").click();

    hostSays({ kind: "tree_navigate_result", success: true, scrollToId: "nowhere" });

    expect(buttonOf(bubble!, "next").disabled).toBe(true);
    expect(switches()).toHaveLength(1);
  });
});

describe("the branch row at the end of the timeline", () => {
  const ROW = {
    index: 2,
    total: 3,
    prevId: "r-1",
    nextId: "r-3",
    currentId: "r-2",
    preview: "the second ask",
  };

  it("shows the control, the sibling's first line and the sentence about a new branch", async () => {
    await showHistory([user("u1", "ask"), assistant("a1", "reply"), branchRow(ROW)]);

    const text = row()!.textContent!.replace(/\s+/g, " ");
    expect(row()!.hidden).toBe(false);
    expect(text).toContain("\u2039 2/3 \u203A");
    expect(text).toContain("the second ask");
    expect(text).toContain("A message sent now starts a new branch here.");
  });

  it("sends the neighbours' ids from \u2039 and \u203A, and the sibling's own id from the number", async () => {
    await showHistory([user("u1", "ask"), assistant("a1", "reply"), branchRow(ROW)]);
    const [prev, current, next] = rowButtons();

    prev!.click();
    expect(switches().map((m) => m.entryId)).toEqual(["r-1"]);
    hostSays({ kind: "tree_navigate_result", success: false, error: "again" });
    current!.click();
    hostSays({ kind: "tree_navigate_result", success: false, error: "again" });
    next!.click();

    expect(switches()).toEqual([
      { kind: "branch_switch", entryId: "r-1", sessionId: "session-1" },
      { kind: "branch_switch", entryId: "r-2", sessionId: "session-1" },
      { kind: "branch_switch", entryId: "r-3", sessionId: "session-1" },
    ]);
  });

  it("shows a dash for the number it does not know and offers no number button", async () => {
    await showHistory([
      user("u1", "ask"),
      assistant("a1", "reply"),
      branchRow({ total: 2, nextId: "r-1" }),
    ]);

    expect(row()!.textContent!.replace(/\s+/g, " ")).toContain("\u2039 \u2013/2 \u203A");
    const buttons = rowButtons();
    expect(buttons.map((b) => b.textContent)).toEqual(["\u2039", "\u203A"]);
    expect(buttons[0]!.disabled).toBe(true);
    expect(buttons[1]!.disabled).toBe(false);
  });

  it("disables both arrows at an end that has no neighbour", async () => {
    await showHistory([
      user("u1", "ask"),
      assistant("a1", "reply"),
      branchRow({ index: 1, total: 1, currentId: "r-1" }),
    ]);
    const [prev, current, next] = rowButtons();

    expect(prev!.disabled).toBe(true);
    expect(next!.disabled).toBe(true);
    expect(current!.disabled).toBe(false);
    prev!.click();
    next!.click();
    expect(switches()).toEqual([]);
  });

  it("is hidden once a user or an assistant item follows it", async () => {
    await showHistory([user("u1", "ask"), assistant("a1", "reply"), branchRow(ROW)]);
    expect(row()!.hidden).toBe(false);

    await showHistory([
      user("u1", "ask"),
      assistant("a1", "reply"),
      branchRow(ROW),
      user("u2", "a new ask"),
    ]);
    expect(row()!.hidden).toBe(true);

    await showHistory([
      user("u1", "ask"),
      assistant("a1", "reply"),
      branchRow(ROW),
      assistant("a2", "a new reply"),
    ]);
    expect(row()!.hidden).toBe(true);
  });

  it("stays shown when only a custom item follows it", async () => {
    await showHistory([
      user("u1", "ask"),
      assistant("a1", "reply"),
      branchRow(ROW),
      { role: "custom", customType: "notice", display: true, content: "note", timestamp: 9999 },
    ]);

    expect(row()!.hidden).toBe(false);
  });

  it("is hidden while a response streams and back when it does not", async () => {
    await showHistory([user("u1", "ask"), assistant("a1", "reply"), branchRow(ROW)]);

    hostSays(snapshot({ streaming: true }));
    expect(row()!.hidden).toBe(true);

    hostSays(snapshot({ streaming: false }));
    expect(row()!.hidden).toBe(false);
  });

  it("is disabled while a compaction runs and in a pending switch, and enabled when neither", async () => {
    await showHistory([user("u1", "ask"), assistant("a1", "reply"), branchRow(ROW)]);
    expect(rowButtons().map((b) => b.disabled)).toEqual([false, false, false]);

    hostSays(snapshot({ compacting: true }));
    expect(rowButtons().map((b) => b.disabled)).toEqual([true, true, true]);
    rowButtons()[2]!.click();
    expect(switches()).toEqual([]);

    hostSays(snapshot({ compacting: false }));
    expect(rowButtons().map((b) => b.disabled)).toEqual([false, false, false]);
    rowButtons()[2]!.click();
    expect(rowButtons().map((b) => b.disabled)).toEqual([true, true, true]);
    rowButtons()[0]!.click();
    expect(switches()).toHaveLength(1);
  });
});
