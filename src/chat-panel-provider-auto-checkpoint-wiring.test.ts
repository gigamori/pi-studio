import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const factoryCalls = vi.hoisted(() => ({ args: [] as unknown[][] }));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: (bridge: any) => bridge,
  createStubTheme: () => ({}),
}));

vi.mock("./extensions/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./extensions/index.ts")>()),
  getEnabledExtensionFactories: (...args: unknown[]) => {
    factoryCalls.args.push(args);
    return [];
  },
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    showQuickPick: vi.fn(),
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
  Uri: {
    file: (p: string) => ({ fsPath: p }),
    joinPath: (base: unknown, ...segs: string[]) => ({
      fsPath: `${(base as any).fsPath}/${segs.join("/")}`,
    }),
  },
  ViewColumn: { Active: -1, Beside: 2, One: 1, Two: 2, Three: 3, Four: 4 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: { list: vi.fn(async () => []) },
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
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(): any {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  vi.spyOn(provider, "pushState").mockImplementation(() => {});
  return provider;
}

beforeEach(() => {
  factoryCalls.args.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the main extension factories get the host's auto-checkpoint callback", () => {
  it("passes maybeCreateAutoCheckpoint as the fourth argument, and it forwards to the checkpoint manager", async () => {
    const provider = makeProvider();
    const forward = vi
      .spyOn(provider.checkpointManager, "maybeCreateAutoCheckpointForTool")
      .mockResolvedValue(undefined);

    provider.buildMainExtensionFactories(true, {});
    const args = factoryCalls.args.at(-1) ?? [];
    const maybeCreateAutoCheckpoint = args[3];

    expect(maybeCreateAutoCheckpoint).toBeTypeOf("function");
    expect(forward).not.toHaveBeenCalled();
    await (
      maybeCreateAutoCheckpoint as (
        toolName: string,
        toolArgs: unknown,
        toolCallId: string,
        sessionId: string,
      ) => Promise<void>
    )("write", { path: "a.txt" }, "call-1", "session-A");
    expect(forward).toHaveBeenCalledTimes(1);
    expect(forward).toHaveBeenCalledWith("write", { path: "a.txt" }, "call-1", "session-A");
  });

  it("passes the checkpoint manager as the bridge (index 20), followed by the /remove leave, the delegation deadline, the access rules reader and no shared-host policy as the last arguments", () => {
    const provider = makeProvider();

    provider.buildMainExtensionFactories(true, {});
    const args = factoryCalls.args.at(-1) ?? [];

    expect(args).toHaveLength(25);
    expect(args[20]).toBe(provider.checkpointManager);
    expect(args[21]).toBeTypeOf("function");
    expect(args[22]).toBe(3300);
    expect(args[23]).toBe(provider.accessRules.effectiveRoots);
    expect(args[24]).toBeUndefined();
  });
});
