import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: [],
  },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: {},
  SettingsManager: { create: () => ({}) },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: async () => ({}),
  getAgentDir: () => "",
  collectEntriesForBranchSummary: () => [],
  generateBranchSummary: async () => ({}),
}));
vi.mock("@gigamori/pi-subagent", () => ({
  createSubagentTool: () => ({}),
  discoverAgents: async () => [],
}));
vi.mock("@gigamori/pi-todolist", () => ({
  buildTodolistProgress: () => ({}),
  getTodolistState: () => undefined,
  restoreActiveTodolist: () => {},
  setTodolistStateChangeCallback: () => {},
  cleanupTodolistSession: () => {},
}));

const { SessionManager } = await vi.importActual<typeof import("@earendil-works/pi-coding-agent")>(
  "@earendil-works/pi-coding-agent",
);
const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

type Sm = ReturnType<(typeof SessionManager)["inMemory"]>;

const SIDEBAR = "surface-sidebar";
const OTHER = "surface-editor-other";
const SESSION = "session-A";

function makeContext(): any {
  const store = new Map<string, unknown>();
  return {
    workspaceState: {
      get: (key: string, def?: unknown) => (store.has(key) ? store.get(key) : def),
      update: (key: string, val: unknown) => {
        store.set(key, val);
        return Promise.resolve();
      },
    },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function user(sm: Sm, text: string): string {
  return sm.appendMessage({ role: "user", content: text, timestamp: 1 });
}

function assistant(sm: Sm, text: string): string {
  return sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text }],
    timestamp: 1,
  } as any);
}

interface Tree {
  u1: string;
  a1: string;
  u2a: string;
  a2a: string;
  u3: string;
  a3: string;
  u2b: string;
  a2b: string;
  u2c: string;
}

function buildTree(sm: Sm): Tree {
  const u1 = user(sm, "root question");
  const a1 = assistant(sm, "root answer");
  const u2a = user(sm, "first try");
  const a2a = assistant(sm, "first answer");
  const u3 = user(sm, "follow up");
  const a3 = assistant(sm, "follow up answer");
  sm.branch(a1);
  const u2b = user(sm, "second try");
  const a2b = assistant(sm, "second answer");
  sm.branch(a1);
  const u2c = user(sm, "third try\nsecond line");
  sm.branch(a3);
  return { u1, a1, u2a, a2a, u3, a3, u2b, a2b, u2c };
}

function navigateLikePi(sm: Sm, targetId: string): { cancelled: false } {
  const target = sm.getEntry(targetId) as any;
  let newLeafId: string | null;
  if (target.type === "message" && target.message.role === "user") newLeafId = target.parentId;
  else if (target.type === "custom_message") newLeafId = target.parentId;
  else newLeafId = targetId;
  if (newLeafId === null) sm.resetLeaf();
  else sm.branch(newLeafId);
  return { cancelled: false };
}

function makeFixture<T>(build: (sm: Sm) => T) {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.checkpointManager.pushToolCheckpointMap = vi.fn();
  provider.servicesConfig = {};
  const sm = SessionManager.inMemory("/project");
  const ids = build(sm);
  const session: any = {
    sessionId: SESSION,
    sessionManager: sm,
    isStreaming: false,
    isCompacting: false,
    messages: [],
    model: undefined,
    sessionName: undefined,
    thinkingLevel: "off",
    getAvailableThinkingLevels: () => [],
    prompt: vi.fn(async () => {}),
    subscribe: vi.fn(() => () => {}),
    bindExtensions: vi.fn(async () => {}),
    navigateTree: vi.fn(async (targetId: string) => navigateLikePi(sm, targetId)),
  };
  const entry = {
    sessionId: SESSION,
    tabId: `tab-${SESSION}`,
    session,
    uiCache: createSessionExtUiCache(),
    pendingToolCallIds: new Set<string>(),
  };
  provider.sessionTabRegistry.sessionRegistry.set(SESSION, entry);
  (provider.sessionTabRegistry as any)._activeSessionId = SESSION;
  const postMessage = vi.fn();
  provider.surfaces.set(SIDEBAR, {
    id: SIDEBAR,
    host: { webview: { postMessage } },
    subscriptions: [],
    initSeen: false,
    kind: "sidebar",
  });
  provider.sidebarSurfaceId = SIDEBAR;
  provider.lastActiveSurfaceId = SIDEBAR;
  return { provider, sm, ids, session, entry, postMessage };
}

function sent(postMessage: ReturnType<typeof vi.fn>, kind: string): any[] {
  return postMessage.mock.calls.map((call) => call[0]).filter((event) => event.kind === kind);
}

function lastHistory(postMessage: ReturnType<typeof vi.fn>): any[] {
  return sent(postMessage, "history").at(-1).data;
}

function branchRow(data: any[]): any {
  return data.find((item) => item.customType === "branchPoint");
}

function userItem(data: any[], entryId: string): any {
  return data.find((item) => item.entryId === entryId);
}

describe("history carries the branches of the session (G2)", () => {
  it("gives a user bubble with siblings their place among them", () => {
    const { provider, ids, postMessage } = makeFixture(buildTree);

    provider.pushMessages();

    const data = lastHistory(postMessage);
    expect(userItem(data, ids.u2a).siblings).toEqual({
      index: 1,
      total: 3,
      nextId: ids.u2b,
    });
  });

  it("leaves a user bubble without siblings bare", () => {
    const { provider, ids, postMessage } = makeFixture(buildTree);

    provider.pushMessages();

    const data = lastHistory(postMessage);
    expect(userItem(data, ids.u1)).not.toHaveProperty("siblings");
    expect(userItem(data, ids.u3)).not.toHaveProperty("siblings");
    expect(data.filter((item) => item.role === "assistant" && "siblings" in item)).toEqual([]);
  });

  it("puts the siblings on the user item of a skill invocation, not on its chip", () => {
    const { provider, ids, postMessage } = makeFixture((sm) => {
      const first = user(sm, '<skill name="deploy">steps</skill>\n\nnow');
      sm.resetLeaf();
      const second = user(sm, "other root");
      sm.branch(first);
      return { first, second };
    });

    provider.pushMessages();

    const data = lastHistory(postMessage);
    const bubble = userItem(data, ids.first);
    expect(bubble.siblings).toEqual({ index: 1, total: 2, nextId: ids.second });
    const chip = data.find((item) => item.customType === "skill-invocation");
    expect(chip).toBeDefined();
    expect(chip).not.toHaveProperty("siblings");
    expect(chip).not.toHaveProperty("entryId");
  });

  it("does not count the system message pi adds before a resent version as a sibling", () => {
    const { provider, sm, ids, postMessage } = makeFixture((sm) => {
      const u1 = user(sm, "root question");
      const a1 = assistant(sm, "root answer");
      const first = user(sm, "first try");
      sm.branch(a1);
      const system = sm.appendMessage({ role: "system", content: "prompt", timestamp: 1 } as any);
      const second = user(sm, "second try");
      return { u1, a1, first, system, second };
    });

    provider.pushMessages();

    expect(userItem(lastHistory(postMessage), ids.second).siblings).toEqual({
      index: 2,
      total: 2,
      prevId: ids.first,
    });

    sm.branch(ids.first);
    provider.pushMessages();

    expect(userItem(lastHistory(postMessage), ids.first).siblings).toEqual({
      index: 1,
      total: 2,
      nextId: ids.second,
    });

    sm.branch(ids.a1);
    provider.pushMessages();

    expect(branchRow(lastHistory(postMessage))).toMatchObject({ total: 2, nextId: ids.first });
  });

  it("adds no branch row while the leaf is at the end of a branch", () => {
    const { provider, postMessage } = makeFixture(buildTree);

    provider.pushMessages();

    expect(branchRow(lastHistory(postMessage))).toBeUndefined();
  });

  it("adds a branch row, last and without an entryId, while the leaf is at a branch point", () => {
    const { provider, sm, ids, postMessage } = makeFixture(buildTree);
    sm.branch(ids.a1);

    provider.pushMessages();

    const data = lastHistory(postMessage);
    const row = branchRow(data);
    expect(data.at(-1)).toBe(row);
    expect(row).toMatchObject({
      role: "custom",
      customType: "branchPoint",
      display: true,
      content: "",
      total: 3,
      nextId: ids.u2a,
    });
    expect(row).not.toHaveProperty("entryId");
    expect(row).not.toHaveProperty("index");
    expect(row).not.toHaveProperty("prevId");
    expect(row).not.toHaveProperty("currentId");
  });

  it("adds no branch row when the repaint asks to leave it out", () => {
    const { provider, sm, ids, postMessage } = makeFixture(buildTree);
    sm.branch(ids.a1);

    provider.pushMessages(undefined, undefined, { omitBranchPoint: true });

    expect(branchRow(lastHistory(postMessage))).toBeUndefined();
  });

  it("builds the branch rules once while the session does not grow", () => {
    const { provider, sm, ids, postMessage } = makeFixture(buildTree);
    const getEntries = vi.spyOn(sm, "getEntries");
    const callsDuring = (action: () => void): number => {
      const before = getEntries.mock.calls.length;
      action();
      return getEntries.mock.calls.length - before;
    };

    const first = callsDuring(() => provider.pushMessages());
    const second = callsDuring(() => provider.pushMessages());
    assistant(sm, "more");
    const afterGrowth = callsDuring(() => provider.pushMessages());

    expect(second).toBe(first - 1);
    expect(afterGrowth).toBe(first);
    expect(userItem(lastHistory(postMessage), ids.u2a).siblings.total).toBe(3);
  });
});

describe("branch_switch moves the leaf to the end of the sibling branch (G2)", () => {
  async function switchTo(fixture: ReturnType<typeof makeFixture<Tree>>, entryId: string) {
    await fixture.provider.handleCommand({
      kind: "branch_switch",
      entryId,
      sessionId: SESSION,
      origin: SIDEBAR,
    });
  }

  it("navigates to the last entry of the sibling's branch, not to the sibling", async () => {
    const fixture = makeFixture(buildTree);

    await switchTo(fixture, fixture.ids.u2b);

    expect(fixture.session.navigateTree).toHaveBeenCalledTimes(1);
    expect(fixture.session.navigateTree).toHaveBeenCalledWith(fixture.ids.a2b, {
      summarize: false,
    });
    expect(fixture.sm.getLeafId()).toBe(fixture.ids.a2b);
  });

  it("repaints the session with the branch it moved to", async () => {
    const fixture = makeFixture(buildTree);

    await switchTo(fixture, fixture.ids.u2b);

    const data = lastHistory(fixture.postMessage);
    expect(data.filter((item) => item.role === "user").map((item) => item.entryId)).toEqual([
      fixture.ids.u1,
      fixture.ids.u2b,
    ]);
    expect(userItem(data, fixture.ids.u2b).siblings).toEqual({
      index: 2,
      total: 3,
      prevId: fixture.ids.u2a,
      nextId: fixture.ids.u2c,
    });
  });

  it("scrolls to the sibling's bubble when the leaf lands below it", async () => {
    const fixture = makeFixture(buildTree);

    await switchTo(fixture, fixture.ids.u2b);

    expect(sent(fixture.postMessage, "tree_navigate_result")).toEqual([
      {
        kind: "tree_navigate_result",
        success: true,
        scrollToId: fixture.ids.u2b,
        sessionId: SESSION,
      },
    ]);
  });

  it("scrolls to the message before the sibling when the leaf lands on the sibling itself", async () => {
    const fixture = makeFixture(buildTree);

    await switchTo(fixture, fixture.ids.u2c);

    expect(fixture.session.navigateTree).toHaveBeenCalledWith(fixture.ids.u2c, {
      summarize: false,
    });
    expect(sent(fixture.postMessage, "tree_navigate_result")).toEqual([
      {
        kind: "tree_navigate_result",
        success: true,
        scrollToId: fixture.ids.a1,
        sessionId: SESSION,
      },
    ]);
  });

  it("scrolls to the sibling when there is no message before it to scroll to", async () => {
    const fixture = makeFixture((sm) => {
      const first = user(sm, "first root");
      sm.resetLeaf();
      const second = user(sm, "second root");
      return { first, second };
    });

    await fixture.provider.handleCommand({
      kind: "branch_switch",
      entryId: fixture.ids.first,
      sessionId: SESSION,
      origin: SIDEBAR,
    });

    expect(sent(fixture.postMessage, "tree_navigate_result")).toEqual([
      {
        kind: "tree_navigate_result",
        success: true,
        scrollToId: fixture.ids.first,
        sessionId: SESSION,
      },
    ]);
  });

  it("scrolls to the sibling when the message before it is a custom_message, which has no bubble to find", async () => {
    const fixture = makeFixture((sm) => {
      const u1 = user(sm, "root question");
      const a1 = assistant(sm, "root answer");
      const note = sm.appendCustomMessageEntry("todolist-progress", "note", true);
      const first = user(sm, "first try");
      sm.branch(note);
      const second = user(sm, "second try");
      return { u1, a1, note, first, second };
    });

    await fixture.provider.handleCommand({
      kind: "branch_switch",
      entryId: fixture.ids.first,
      sessionId: SESSION,
      origin: SIDEBAR,
    });

    expect(fixture.session.navigateTree).toHaveBeenCalledWith(fixture.ids.first, {
      summarize: false,
    });
    expect(sent(fixture.postMessage, "tree_navigate_result")).toEqual([
      {
        kind: "tree_navigate_result",
        success: true,
        scrollToId: fixture.ids.first,
        sessionId: SESSION,
      },
    ]);
  });

  it("puts the branch row on the repaint when the leaf lands on a sibling with no reply", async () => {
    const fixture = makeFixture(buildTree);

    await switchTo(fixture, fixture.ids.u2c);

    const row = branchRow(lastHistory(fixture.postMessage));
    expect(row).toMatchObject({
      total: 3,
      index: 3,
      prevId: fixture.ids.u2b,
      preview: "third try",
    });
    expect(row).not.toHaveProperty("nextId");
    expect(row).not.toHaveProperty("currentId");
  });

  it.each([
    {
      name: "a skill invocation as the command that was typed",
      stored: '<skill name="deploy" location="/skills/deploy">\nsteps\n</skill>\n\nnow',
      preview: "/deploy now",
    },
    {
      name: "a subagent invocation as the command that was typed",
      stored: 'Use the subagent tool to delegate this task to the "scout" agent: map the repo',
      preview: "/@scout map the repo",
    },
  ])("shows $name in the branch row's preview", async ({ stored, preview }) => {
    const fixture = makeFixture((sm) => {
      const u1 = user(sm, "root question");
      const a1 = assistant(sm, "root answer");
      const invoked = user(sm, stored);
      sm.branch(a1);
      const plain = user(sm, "plain try");
      return { u1, a1, invoked, plain };
    });

    await fixture.provider.handleCommand({
      kind: "branch_switch",
      entryId: fixture.ids.invoked,
      sessionId: SESSION,
      origin: SIDEBAR,
    });

    expect(branchRow(lastHistory(fixture.postMessage))).toMatchObject({ index: 1, preview });
  });

  describe("refuses what it cannot move to", () => {
    it("answers a command naming a session the face no longer shows, and moves nothing", async () => {
      const fixture = makeFixture(buildTree);

      await fixture.provider.handleCommand({
        kind: "branch_switch",
        entryId: fixture.ids.u2b,
        sessionId: "session-gone",
        origin: SIDEBAR,
      });

      expect(fixture.session.navigateTree).not.toHaveBeenCalled();
      expect(sent(fixture.postMessage, "tree_navigate_result")).toEqual([
        {
          kind: "tree_navigate_result",
          success: false,
          error: "the tree's session is no longer shown",
          sessionId: "session-gone",
        },
      ]);
    });

    it("faults and repaints for an entry the session does not have", async () => {
      const fixture = makeFixture(buildTree);
      const before = sent(fixture.postMessage, "history").length;

      await switchTo(fixture, "no-such-entry");

      expect(fixture.session.navigateTree).not.toHaveBeenCalled();
      expect(sent(fixture.postMessage, "fault")).toHaveLength(1);
      expect(sent(fixture.postMessage, "history")).toHaveLength(before + 1);
      expect(sent(fixture.postMessage, "tree_navigate_result")).toEqual([]);
    });

    it("faults and repaints for an entry that is not a branch unit", async () => {
      const fixture = makeFixture(buildTree);
      const label = fixture.sm.appendLabelChange(fixture.ids.a3, "mark");
      const before = sent(fixture.postMessage, "history").length;

      await switchTo(fixture, label);

      expect(fixture.session.navigateTree).not.toHaveBeenCalled();
      expect(sent(fixture.postMessage, "fault")).toHaveLength(1);
      expect(sent(fixture.postMessage, "history")).toHaveLength(before + 1);
    });

    it("faults for a face whose session is gone", async () => {
      const fixture = makeFixture(buildTree);
      fixture.provider.sessionTabRegistry.sessionRegistry.delete(SESSION);

      await fixture.provider.handleCommand({
        kind: "branch_switch",
        entryId: fixture.ids.u2b,
        origin: SIDEBAR,
      });

      expect(fixture.session.navigateTree).not.toHaveBeenCalled();
      expect(sent(fixture.postMessage, "fault")).toHaveLength(1);
    });
  });
});

describe("the move the leaf last made is remembered per session (G2)", () => {
  async function treeNavigate(fixture: ReturnType<typeof makeFixture<Tree>>, targetId: string) {
    await fixture.provider.handleCommand({ kind: "tree_navigate", targetId, origin: SIDEBAR });
  }

  it("names the sibling a Session Tree move to a user message stood in front of", async () => {
    const fixture = makeFixture(buildTree);

    await treeNavigate(fixture, fixture.ids.u2b);

    expect(fixture.sm.getLeafId()).toBe(fixture.ids.a1);
    expect(branchRow(lastHistory(fixture.postMessage))).toMatchObject({
      total: 3,
      index: 2,
      prevId: fixture.ids.u2a,
      nextId: fixture.ids.u2c,
      preview: "second try",
      currentId: fixture.ids.u2b,
    });
  });

  it("forgets it when the next move is to anything but a user message or custom_message", async () => {
    const fixture = makeFixture(buildTree);
    await treeNavigate(fixture, fixture.ids.u2b);

    await treeNavigate(fixture, fixture.ids.a1);

    const row = branchRow(lastHistory(fixture.postMessage));
    expect(row).toMatchObject({ total: 3, nextId: fixture.ids.u2a });
    expect(row).not.toHaveProperty("index");
    expect(row).not.toHaveProperty("currentId");
  });

  it("ignores it once the leaf stands at a different branch point", async () => {
    const fixture = makeFixture(buildTree);
    await treeNavigate(fixture, fixture.ids.u3);
    expect(branchRow(lastHistory(fixture.postMessage))).toMatchObject({ index: 1, total: 1 });

    fixture.sm.branch(fixture.ids.a1);
    fixture.provider.pushMessages();

    const row = branchRow(lastHistory(fixture.postMessage));
    expect(row).toMatchObject({ total: 3 });
    expect(row).not.toHaveProperty("index");
  });

  it("is dropped with the tab", async () => {
    const fixture = makeFixture(buildTree);
    await treeNavigate(fixture, fixture.ids.u2b);
    expect(branchRow(lastHistory(fixture.postMessage))).toHaveProperty("index", 2);

    fixture.provider.dropSessionState(SESSION);
    fixture.provider.pushMessages();

    expect(branchRow(lastHistory(fixture.postMessage))).not.toHaveProperty("index");
  });

  it("is kept off the repaint of an edit and resend, which sends at once", async () => {
    const fixture = makeFixture(buildTree);

    await fixture.provider.handleCommand({
      kind: "edit_and_resend",
      entryId: fixture.ids.u2a,
      text: "edited",
      origin: SIDEBAR,
    });

    expect(fixture.session.navigateTree).toHaveBeenCalledWith(fixture.ids.a1, {
      summarize: false,
    });
    expect(fixture.session.prompt).toHaveBeenCalledTimes(1);
    expect(sent(fixture.postMessage, "history").length).toBeGreaterThan(0);
    for (const history of sent(fixture.postMessage, "history")) {
      expect(branchRow(history.data)).toBeUndefined();
    }
  });
});

describe("the snapshot says whether a compaction is running (G2)", () => {
  let fixture: ReturnType<typeof makeFixture<Tree>>;

  beforeEach(() => {
    fixture = makeFixture(buildTree);
  });

  function snapshots(): any[] {
    return sent(fixture.postMessage, "snapshot").map((event) => event.data);
  }

  it("carries compacting while the session is compacting, and not otherwise", () => {
    fixture.provider.pushState();
    fixture.session.isCompacting = true;
    fixture.provider.pushState();

    expect(snapshots().map((data) => data.compacting)).toEqual([false, true]);
  });

  it("pushes one when a compaction starts", () => {
    const subscriber = fixture.provider.createSessionSubscriber(fixture.entry);
    fixture.session.isCompacting = true;

    subscriber({ type: "compaction_start", reason: "manual" });

    expect(snapshots().map((data) => data.compacting)).toEqual([true]);
  });

  it("pushes the history and one when a compaction ends", () => {
    const subscriber = fixture.provider.createSessionSubscriber(fixture.entry);

    subscriber({
      type: "compaction_end",
      reason: "manual",
      result: {},
      aborted: false,
      willRetry: false,
    });

    expect(snapshots().map((data) => data.compacting)).toEqual([false]);
    expect(sent(fixture.postMessage, "history")).toHaveLength(1);
  });

  it("pushes one when a compaction fails, without the history", () => {
    const subscriber = fixture.provider.createSessionSubscriber(fixture.entry);

    subscriber({
      type: "compaction_end",
      reason: "manual",
      result: undefined,
      aborted: false,
      willRetry: false,
      errorMessage: "Compaction failed: boom",
    });

    expect(snapshots().map((data) => data.compacting)).toEqual([false]);
    expect(sent(fixture.postMessage, "history")).toHaveLength(0);
  });

  it("pushes one when a compaction is aborted, without the history", () => {
    const subscriber = fixture.provider.createSessionSubscriber(fixture.entry);

    subscriber({
      type: "compaction_end",
      reason: "manual",
      result: undefined,
      aborted: true,
      willRetry: false,
    });

    expect(snapshots().map((data) => data.compacting)).toEqual([false]);
    expect(sent(fixture.postMessage, "history")).toHaveLength(0);
  });

  it("shows compacting until the run settles when an automatic compaction ends first", () => {
    const subscriber = fixture.provider.createSessionSubscriber(fixture.entry);
    fixture.session.isCompacting = true;

    subscriber({ type: "compaction_start", reason: "threshold" });
    subscriber({
      type: "compaction_end",
      reason: "threshold",
      result: {},
      aborted: false,
      willRetry: false,
    });

    expect(snapshots().map((data) => data.compacting)).toEqual([true, true]);

    fixture.session.isCompacting = false;
    subscriber({ type: "agent_settled" });

    expect(snapshots().map((data) => data.compacting)).toEqual([true, true, false]);
  });

  it("does not push for another kind of event that carries no state", () => {
    const subscriber = fixture.provider.createSessionSubscriber(fixture.entry);

    subscriber({ type: "agent_start" });

    expect(snapshots()).toEqual([]);
  });
});

describe("a face that shows another session is not moved by branch_switch (G2)", () => {
  it("answers the command of a face that now shows another session, and moves nothing", async () => {
    const fixture = makeFixture(buildTree);
    fixture.provider.surfaces.set(OTHER, {
      id: OTHER,
      host: { webview: { postMessage: vi.fn() } },
      subscriptions: [],
      initSeen: false,
      kind: "editor",
      sessionId: "session-other",
    });
    fixture.provider.editorSurfaceBySession.set("session-other", OTHER);

    await fixture.provider.handleCommand({
      kind: "branch_switch",
      entryId: fixture.ids.u2b,
      sessionId: SESSION,
      origin: OTHER,
    });

    expect(fixture.session.navigateTree).not.toHaveBeenCalled();
    expect(fixture.sm.getLeafId()).toBe(fixture.ids.a3);
  });
});
