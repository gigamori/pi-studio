import { describe, expect, it, vi } from "vitest";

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

type TestSessionManager = ReturnType<(typeof SessionManager)["inMemory"]>;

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
    globalState: {
      get: (_key: string, def?: unknown) => def,
      update: () => Promise.resolve(),
    },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(): any {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.checkpointManager.pushToolCheckpointMap = vi.fn();
  return provider;
}

function makeSessionManager(): TestSessionManager {
  return SessionManager.inMemory("/project");
}

function appendUser(sessionManager: TestSessionManager, content: string): string {
  return sessionManager.appendMessage({ role: "user", content, timestamp: 1 });
}

function setSession(provider: any, sessionManager: TestSessionManager): void {
  Object.defineProperty(provider, "session", {
    configurable: true,
    get: () => ({ sessionManager }),
  });
}

function getHistory(posted: ReturnType<typeof vi.fn>): any {
  return posted.mock.calls
    .map((args) => args[1])
    .find((event) => (event as any).kind === "history");
}

describe("ChatPanelProvider compaction timeline projection", () => {
  it("keeps the canonical marker ID and clears a noncanonical custom marker ID", () => {
    const provider = makeProvider();
    const posted = vi.fn();
    provider.postEvent = posted;
    const sessionManager = makeSessionManager();
    appendUser(sessionManager, "obsolete");
    const retainedUserId = appendUser(sessionManager, "retained");
    appendUser(sessionManager, "retained follow-up");
    const compactionEntryId = sessionManager.appendCompaction(
      "latest summary",
      retainedUserId,
      1200,
    );
    const noncanonicalMarkerId = sessionManager.appendMessage({
      role: "custom",
      customType: "compactionMarker",
      content: "existing marker",
      display: true,
      compactionEntryId: "noncanonical-compaction",
      timestamp: 3,
    } as any);
    setSession(provider, sessionManager);

    provider.pushMessages();

    const data = getHistory(posted).data as any[];
    const markers = data.filter(
      (message) => message.role === "custom" && message.customType === "compactionMarker",
    );

    expect(data[0]).toMatchObject({
      role: "compactionSummary",
      summary: "latest summary",
      compactionEntryId,
    });
    expect(markers).toHaveLength(2);
    expect(markers[0]).toMatchObject({
      compactionEntryId,
      tokensBefore: 1200,
    });
    expect(markers[1]).toMatchObject({ content: "existing marker", display: true });
    expect(markers[1]).not.toHaveProperty("compactionEntryId");
    expect((sessionManager.getEntry(noncanonicalMarkerId) as any).message).toMatchObject({
      compactionEntryId: "noncanonical-compaction",
      content: "existing marker",
    });
  });

  it("places a compaction marker after retained entries when compaction is the leaf", () => {
    const provider = makeProvider();
    const posted = vi.fn();
    provider.postEvent = posted;
    const sessionManager = makeSessionManager();
    appendUser(sessionManager, "obsolete");
    const retainedUserId = appendUser(sessionManager, "retained");
    const retainedSecondUserId = appendUser(sessionManager, "retained follow-up");
    const compactionEntryId = sessionManager.appendCompaction("summary", retainedUserId, 1200);
    setSession(provider, sessionManager);

    provider.pushMessages();

    const data = getHistory(posted).data as any[];

    expect(data.map((message) => ({ role: message.role, entryId: message.entryId }))).toEqual([
      { role: "compactionSummary", entryId: undefined },
      { role: "user", entryId: retainedUserId },
      { role: "user", entryId: retainedSecondUserId },
      { role: "custom", entryId: undefined },
    ]);
    expect(data.at(-1)).toMatchObject({
      customType: "compactionMarker",
      compactionEntryId,
    });
  });

  it("emits only the latest summary and canonical marker after repeated compaction", () => {
    const provider = makeProvider();
    const posted = vi.fn();
    provider.postEvent = posted;
    const sessionManager = makeSessionManager();
    const firstKeptEntryId = appendUser(sessionManager, "first retained");
    sessionManager.appendCompaction("first summary", firstKeptEntryId, 500);
    const secondKeptEntryId = appendUser(sessionManager, "second retained");
    appendUser(sessionManager, "second retained follow-up");
    const latestCompactionEntryId = sessionManager.appendCompaction(
      "latest summary",
      secondKeptEntryId,
      1200,
    );
    setSession(provider, sessionManager);

    provider.pushMessages();

    const data = getHistory(posted).data as any[];
    const summaries = data.filter((message) => message.role === "compactionSummary");
    const markers = data.filter((message) => message.customType === "compactionMarker");

    expect(summaries).toMatchObject([
      { summary: "latest summary", compactionEntryId: latestCompactionEntryId },
    ]);
    expect(markers).toMatchObject([{ compactionEntryId: latestCompactionEntryId }]);
    expect(data.map((message) => message.summary)).not.toContain("first summary");
    expect(data.map((message) => message.entryId)).not.toContain(firstKeptEntryId);
    expect(data.map((message) => message.content)).not.toContain("first retained");
  });

  it("preserves normal no-compaction order and clears marker IDs without a canonical marker", () => {
    const provider = makeProvider();
    const posted = vi.fn();
    provider.postEvent = posted;
    const sessionManager = makeSessionManager();
    const firstId = appendUser(sessionManager, "first");
    const secondId = appendUser(sessionManager, "second");
    sessionManager.appendMessage({
      role: "custom",
      customType: "compactionMarker",
      content: "existing marker",
      display: true,
      compactionEntryId: "noncanonical-compaction",
      timestamp: 3,
    } as any);
    const thirdId = appendUser(sessionManager, "third");
    setSession(provider, sessionManager);

    provider.pushMessages();

    const data = getHistory(posted).data as any[];
    const marker = data.find((message) => message.customType === "compactionMarker");

    expect(
      data.map((message) => ({
        role: message.role,
        customType: message.customType,
        content: message.content,
        entryId: message.entryId,
      })),
    ).toEqual([
      { role: "user", customType: undefined, content: "first", entryId: firstId },
      { role: "user", customType: undefined, content: "second", entryId: secondId },
      {
        role: "custom",
        customType: "compactionMarker",
        content: "existing marker",
        entryId: undefined,
      },
      { role: "user", customType: undefined, content: "third", entryId: thirdId },
    ]);
    expect(marker).not.toHaveProperty("compactionEntryId");
    expect(data.some((message) => message.role === "compactionSummary")).toBe(false);
  });

  it("projects active checkpoint, skill-fork-result, and todolist entries", () => {
    const provider = makeProvider();
    const posted = vi.fn();
    provider.postEvent = posted;
    const sessionManager = makeSessionManager();
    sessionManager.appendCustomMessageEntry("skill-fork-result", "inactive fork", true, {
      skillName: "inactive",
      args: "--old",
    });
    sessionManager.resetLeaf();
    sessionManager.appendCustomEntry("checkpoint_restored", {
      body: "restored",
      diffStat: "1 file changed",
    });
    sessionManager.appendCustomMessageEntry("skill-fork-result", "fork complete", true, {
      skillName: "review",
      args: "--scope tests",
    });
    sessionManager.appendCustomMessageEntry("todolist-refine", "refined", true);
    sessionManager.appendCustomMessageEntry("todolist-execute", "executed", true);
    sessionManager.appendCustomMessageEntry("todolist-discard", "discarded", true);
    setSession(provider, sessionManager);

    provider.pushMessages();

    const history = getHistory(posted);
    const data = history.data as any[];

    expect(history.entryIds).toEqual([]);
    expect(data).toMatchObject([
      {
        role: "custom",
        customType: "checkpoint_restored",
        display: true,
        content: "restored",
        diffStat: "1 file changed",
      },
      { role: "user", content: "/review --scope tests" },
      {
        role: "custom",
        customType: "skill-fork-result",
        display: true,
        content: "fork complete",
        skillName: "review",
        args: "--scope tests",
      },
      { role: "custom", customType: "todolist-refine", display: true, content: "refined" },
      { role: "custom", customType: "todolist-execute", display: true, content: "executed" },
      { role: "custom", customType: "todolist-discard", display: true, content: "discarded" },
    ]);
    expect(data.map((message) => message.content)).not.toContain("inactive fork");
  });

  it("projects the follow-up a background subagent run delivers, with the run's label", () => {
    const provider = makeProvider();
    const posted = vi.fn();
    provider.postEvent = posted;
    const sessionManager = makeSessionManager();
    sessionManager.appendCustomMessageEntry(
      "subagent-result",
      "[subagent] outcome=completed\n\nbuilt it",
      true,
      { runId: "run-1", kind: "subagent", label: "single: worker" },
    );
    sessionManager.appendCustomMessageEntry("subagent-result", "hidden result", false, {
      runId: "run-2",
    });
    setSession(provider, sessionManager);

    provider.pushMessages();

    const data = getHistory(posted).data as any[];

    expect(data).toMatchObject([
      {
        role: "custom",
        customType: "subagent-result",
        display: true,
        content: "[subagent] outcome=completed\n\nbuilt it",
        label: "single: worker",
      },
      { role: "custom", customType: "subagent-result", display: false, label: "" },
    ]);
  });
});
