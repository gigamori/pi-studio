import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  defaultProvider: undefined as string | undefined,
  defaultModelId: undefined as string | undefined,
  knownModels: [] as Array<{ provider: string; id: string }>,
  configuredProviders: new Set<string>(),
  checkAuthResult: undefined as unknown,
  checkAuthThrows: false,
  messages: [] as unknown[],
}));
const checkAuth = vi.hoisted(() => vi.fn());
const servicesSpy = vi.hoisted(() => vi.fn());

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
  Uri: {
    file: (p: string) => ({ fsPath: p }),
    joinPath: (...parts: Array<{ fsPath?: string } | string>) => ({
      fsPath: parts.map((p) => (typeof p === "string" ? p : (p.fsPath ?? ""))).join("/"),
    }),
  },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));

vi.mock("./project-trust.ts", () => ({
  getProjectTrust: (_cwd: string) => false,
  isProjectTrustGateEnabled: () => true,
  getStoredProjectTrust: () => null,
  setProjectTrust: vi.fn(),
  hasGatedProjectResources: () => false,
}));

function makeRuntime() {
  return {
    registerProvider: () => {},
    registerNativeProvider: () => {},
    registerVirtualModel: () => {},
    unregisterProvider: vi.fn(),
    getProviders: () => [],
    getProviderAuthStatus: () => ({ configured: false }),
    isUsingOAuth: () => false,
    refresh: async () => {},
    settleCredentialWrites: async () => {},
    getModel: (provider: string, id: string) =>
      state.knownModels.find((m) => m.provider === provider && m.id === id),
    hasConfiguredAuth: (provider: string) => state.configuredProviders.has(provider),
    checkAuth,
  };
}

const runtime = makeRuntime();

vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRuntime: { create: async () => runtime },
  ModelRegistry: class {
    constructor(_runtime: unknown) {}
    unregisterProvider() {}
  },
  SessionManager: {
    create: (_cwd: string) => ({ buildSessionContext: () => ({ messages: state.messages }) }),
    open: vi.fn(),
  },
  SettingsManager: {
    create: () => ({
      setShellPath: () => {},
      getShellPath: () => undefined,
      getDefaultProvider: () => state.defaultProvider,
      getDefaultModel: () => state.defaultModelId,
    }),
  },
  createAgentSessionServices: servicesSpy,
  createAgentSessionFromServices: async () => ({}),
  getAgentDir: () => "",
  collectEntriesForBranchSummary: () => [],
  generateBranchSummary: async () => ({}),
}));
vi.mock("@gigamori/pi-subagent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createSubagentTool: () => ({ __tag: "subagentTool" }),
  discoverAgents: async () => [],
  parseExecutionProfiles: () => ({ profiles: {}, errors: [] }),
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
    globalState: { get: (_k: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(): any {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.postEvent = vi.fn();
  provider.sessionCwd = "";
  provider.createSessionFromServices = vi.fn(async (_opts: unknown) => ({ session: {} }));
  return provider;
}

async function settle(run: Promise<unknown>): Promise<void> {
  try {
    await run;
  } catch {}
}

function passedOptions(provider: any): any {
  expect(provider.createSessionFromServices).toHaveBeenCalledTimes(1);
  return provider.createSessionFromServices.mock.calls[0][0];
}

const FAUX = { provider: "faux", id: "faux-1" };

beforeEach(() => {
  state.defaultProvider = FAUX.provider;
  state.defaultModelId = FAUX.id;
  state.knownModels = [FAUX];
  state.configuredProviders = new Set();
  state.checkAuthResult = { source: "stored" };
  state.checkAuthThrows = false;
  state.messages = [];
  checkAuth.mockReset();
  checkAuth.mockImplementation(async () => {
    if (state.checkAuthThrows) throw new Error("auth lookup failed");
    return state.checkAuthResult;
  });
  servicesSpy.mockReset();
  servicesSpy.mockImplementation(async (options: any) => ({
    modelRuntime: options.modelRuntime,
    settingsManager: options.settingsManager,
  }));
});

describe("initial model of the first session", () => {
  it("passes the settings default when the snapshot has not caught up but the provider has auth", async () => {
    const provider = makeProvider();

    await settle(provider._doEnsureSession());

    expect(passedOptions(provider).model).toBe(FAUX);
    expect(checkAuth).toHaveBeenCalledWith("faux");
  });

  it("passes the settings default without asking checkAuth when the snapshot already has the provider", async () => {
    state.configuredProviders.add("faux");
    const provider = makeProvider();

    await settle(provider._doEnsureSession());

    expect(passedOptions(provider).model).toBe(FAUX);
    expect(checkAuth).not.toHaveBeenCalled();
  });

  it("passes no model when checkAuth finds no auth for the default provider", async () => {
    state.checkAuthResult = undefined;
    const provider = makeProvider();

    await settle(provider._doEnsureSession());

    expect(passedOptions(provider)).not.toHaveProperty("model");
    expect(checkAuth).toHaveBeenCalledWith("faux");
  });

  it("passes no model and still creates the session when checkAuth throws", async () => {
    state.checkAuthThrows = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const provider = makeProvider();

    await settle(provider._doEnsureSession());

    expect(passedOptions(provider)).not.toHaveProperty("model");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("auth lookup failed"));
    warn.mockRestore();
  });

  it("passes no model when the settings name no default", async () => {
    state.defaultProvider = undefined;
    const provider = makeProvider();

    await settle(provider._doEnsureSession());

    expect(passedOptions(provider)).not.toHaveProperty("model");
    expect(checkAuth).not.toHaveBeenCalled();
  });

  it("passes no model when the default model is not registered", async () => {
    state.knownModels = [];
    const provider = makeProvider();

    await settle(provider._doEnsureSession());

    expect(passedOptions(provider)).not.toHaveProperty("model");
    expect(checkAuth).not.toHaveBeenCalled();
  });

  it("leaves a session that already has history to the SDK", async () => {
    state.messages = [{ role: "user" }];
    const provider = makeProvider();

    await settle(provider._doEnsureSession());

    expect(passedOptions(provider)).not.toHaveProperty("model");
    expect(checkAuth).not.toHaveBeenCalled();
  });
});

describe("initial model of a later session", () => {
  async function createLater(model: unknown): Promise<any> {
    const provider = makeProvider();
    await settle(provider._doEnsureSession());
    provider.createSessionFromServices.mockClear();
    checkAuth.mockClear();
    const config = {
      cwd: "",
      projectTrusted: false,
      settingsManager: { getDefaultProvider: () => "faux", getDefaultModel: () => "faux-1" },
      modelRuntime: runtime,
      generation: 1,
    };
    await settle(
      provider.createMainSession(
        { sessionManager: { buildSessionContext: () => ({ messages: [] }) }, model },
        config,
      ),
    );
    return provider;
  }

  it("keeps the model the caller passed and does not look one up", async () => {
    const carried = { provider: "other", id: "other-1" };

    const provider = await createLater(carried);

    expect(passedOptions(provider).model).toBe(carried);
    expect(checkAuth).not.toHaveBeenCalled();
  });

  it("fills in the settings default when the caller passed none", async () => {
    const provider = await createLater(undefined);

    expect(passedOptions(provider).model).toBe(FAUX);
  });
});
