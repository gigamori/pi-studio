import { beforeEach, describe, expect, it, vi } from "vitest";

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
  getAgentDir: () => "/agent-dir",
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

function makeProvider(): any {
  const context = {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
  return new (ChatPanelProvider as any)({ fsPath: "/ext" }, context);
}

describe("getPackagesContext", () => {
  let provider: any;

  beforeEach(() => {
    provider = makeProvider();
  });

  it("builds the session first and hands over the settings of the latest services build", async () => {
    const settingsManager = { name: "latest build" };
    const order: string[] = [];
    vi.spyOn(provider, "ensureSession").mockImplementation(async () => {
      order.push("ensureSession");
      provider.settingsManager = settingsManager;
    });
    provider.sessionCwd = "/work/project";

    const context = await provider.getPackagesContext();

    expect(order).toEqual(["ensureSession"]);
    expect(context).toEqual({
      cwd: "/work/project",
      agentDir: "/agent-dir",
      settingsManager,
    });
    expect(context.settingsManager).toBe(settingsManager);
  });

  it("is undefined when building the session produced no settings", async () => {
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);

    expect(await provider.getPackagesContext()).toBeUndefined();
  });

  it("passes on a failure to build the session", async () => {
    vi.spyOn(provider, "ensureSession").mockRejectedValue(new Error("no credentials"));

    await expect(provider.getPackagesContext()).rejects.toThrow("no credentials");
  });
});
