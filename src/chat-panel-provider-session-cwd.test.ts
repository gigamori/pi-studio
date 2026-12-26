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

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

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
  return new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
}

describe("F1-R2 — sessionCwd write path notifies the board", () => {
  it("fires onSessionCwdChanged when the cwd actually changes", () => {
    const provider = makeProvider();
    const seen: string[] = [];
    provider.onSessionCwdChanged = () => seen.push(provider.getCwd());

    provider.setSessionCwd("/ws/alpha");

    expect(seen).toEqual(["/ws/alpha"]);
  });

  it("does not fire when the same cwd is re-applied — bootstrap re-picking one root is not a switch", () => {
    const provider = makeProvider();
    provider.setSessionCwd("/ws/alpha");
    let calls = 0;
    provider.onSessionCwdChanged = () => calls++;

    provider.setSessionCwd("/ws/alpha");

    expect(calls).toBe(0);
  });

  it("fires once per distinct change, and getCwd reports the new root each time", () => {
    const provider = makeProvider();
    const seen: string[] = [];
    provider.onSessionCwdChanged = () => seen.push(provider.getCwd());

    provider.setSessionCwd("/ws/alpha");
    provider.setSessionCwd("/ws/alpha");
    provider.setSessionCwd("/ws/beta");

    expect(seen).toEqual(["/ws/alpha", "/ws/beta"]);
  });

  it("is safe with no listener attached — the board may never have been opened", () => {
    const provider = makeProvider();

    expect(() => provider.setSessionCwd("/ws/alpha")).not.toThrow();
    expect(provider.getCwd()).toBe("/ws/alpha");
  });
});
