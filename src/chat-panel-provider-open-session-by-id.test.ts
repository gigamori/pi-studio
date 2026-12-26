import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: (bridge: any) => bridge,
  createStubTheme: () => ({}),
}));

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
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
    workspaceFolders: [],
  },
  env: { remoteName: undefined, openExternal: vi.fn() },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Active: -1, Beside: 2, One: 1, Two: 2, Three: 3, Four: 4 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: { list: vi.fn(async () => []), open: vi.fn() },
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

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const vscode: any = await import("vscode");

const LISTED = {
  id: "11111111-aaaa",
  path: "/sessions/listed.jsonl",
  name: "Listed",
  firstMessage: "hello",
  messageCount: 1,
};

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

function makeProvider(): any {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.servicesConfig = {};
  provider.resumeSessionFile = vi.fn(async () => {});
  return provider;
}

function warned(): string[] {
  return vscode.window.showWarningMessage.mock.calls.map((call: unknown[]) => call[0]);
}

beforeEach(() => {
  vscode.window.showWarningMessage.mockClear();
  vi.mocked(SessionManager.list).mockReset();
  vi.mocked(SessionManager.list).mockResolvedValue([LISTED] as any);
});

describe("openSessionById with a question to ask first", () => {
  it("resumes the session once the question is answered yes, and asks about that session", async () => {
    const provider = makeProvider();
    const confirm = vi.fn(async (_session: unknown) => true);

    await provider.openSessionById(LISTED.id, confirm);

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]![0]).toMatchObject({ id: LISTED.id, name: "Listed" });
    expect(provider.resumeSessionFile.mock.calls).toEqual([[LISTED.path]]);
  });

  it("leaves the chat as it is when the answer is no", async () => {
    const provider = makeProvider();

    await provider.openSessionById(LISTED.id, async () => false);

    expect(provider.resumeSessionFile).not.toHaveBeenCalled();
    expect(warned()).toEqual([]);
  });

  it("does not ask about an id that no session has, and says it was not found", async () => {
    const provider = makeProvider();
    const confirm = vi.fn(async () => true);

    await provider.openSessionById("22222222-bbbb", confirm);

    expect(confirm).not.toHaveBeenCalled();
    expect(provider.resumeSessionFile).not.toHaveBeenCalled();
    expect(warned()).toEqual(["Session not found: 22222222…"]);
  });

  it("does not ask while the active session is busy", async () => {
    const provider = makeProvider();
    provider.isSessionBusy = () => true;
    const confirm = vi.fn(async () => true);

    await provider.openSessionById(LISTED.id, confirm);

    expect(confirm).not.toHaveBeenCalled();
    expect(provider.resumeSessionFile).not.toHaveBeenCalled();
    expect(warned()).toEqual(["Cannot switch session while streaming is in progress."]);
  });

  it("does nothing before the sessions are set up", async () => {
    const provider = makeProvider();
    provider.servicesConfig = undefined;
    const confirm = vi.fn(async () => true);

    await provider.openSessionById(LISTED.id, confirm);

    expect(confirm).not.toHaveBeenCalled();
    expect(provider.resumeSessionFile).not.toHaveBeenCalled();
  });

  it("resumes at once, as before, when the caller gives no question", async () => {
    const provider = makeProvider();

    await provider.openSessionById(LISTED.id);

    expect(provider.resumeSessionFile.mock.calls).toEqual([[LISTED.path]]);
    expect(warned()).toEqual([]);
  });
});
