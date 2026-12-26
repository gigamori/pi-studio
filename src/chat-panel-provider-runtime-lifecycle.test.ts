import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => new Map<string, unknown>());
const gates = vi.hoisted(() => ({
  update: Promise.resolve() as Promise<void>,
  create: Promise.resolve() as Promise<void>,
  registryFailures: 0,
}));
const runtimeCreate = vi.hoisted(() => vi.fn());
const sdkSessions = vi.hoisted(() => [] as any[]);
const servicesSpy = vi.hoisted(() =>
  vi.fn(async (options: any) => ({
    cwd: options.cwd,
    agentDir: "",
    modelRuntime: options.modelRuntime,
    settingsManager: { getDefaultProvider: () => undefined, getDefaultModel: () => undefined },
    resourceLoader: {
      getExtensions: () => ({ extensions: [], errors: [], runtime: { invalidate: () => {} } }),
    },
    diagnostics: [],
  })),
);
const createFromServicesSpy = vi.hoisted(() =>
  vi.fn(async (_options: any) => {
    const session = {
      sessionId: `sdk-session-${sdkSessions.length + 1}`,
      messages: [],
      isStreaming: false,
      isCompacting: false,
      model: undefined,
      sessionName: undefined,
      sessionFile: undefined,
      settingsManager: { getDefaultTools: () => undefined },
      sessionManager: {
        getBranch: () => [],
        buildContextEntries: () => [],
        getEntries: () => [],
        getEntryCount: () => 0,
        getLeafId: () => null,
      },
      getActiveToolNames: () => [] as string[],
      getAllTools: () => [] as { name: string }[],
      setActiveToolsByName: vi.fn(),
      getAvailableThinkingLevels: () => [],
      setModel: vi.fn(async () => {}),
      prompt: vi.fn().mockResolvedValue(undefined),
      subscribe: vi.fn(() => () => {}),
      bindExtensions: vi.fn(async () => {}),
      dispose: vi.fn(),
    };
    sdkSessions.push(session);
    return { session, extensionsResult: { extensions: [], errors: [], runtime: {} } };
  }),
);
const noHistory = vi.hoisted(() => () => ({ messages: [] }));
const sessionManagers = vi.hoisted(() => ({
  open: vi.fn((sessionPath: string, _sessionDir?: string, _cwd?: string) => ({
    opened: sessionPath,
    buildSessionContext: noHistory,
  })),
  create: vi.fn((_cwd: string) => ({
    fresh: true,
    buildSessionContext: noHistory,
    getEntries: () => [],
    appendCustomEntry: vi.fn(),
  })),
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
    getConfiguration: () => ({ get: (key: string) => config.get(key) }),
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

vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRuntime: { create: runtimeCreate },
  ModelRegistry: class {
    constructor(_runtime: unknown) {
      if (gates.registryFailures > 0) {
        gates.registryFailures -= 1;
        throw new Error("registry failed");
      }
    }
    unregisterProvider() {}
  },
  SessionManager: sessionManagers,
  SettingsManager: {
    create: () => ({ setShellPath: () => {}, getShellPath: () => undefined }),
  },
  createAgentSessionServices: servicesSpy,
  createAgentSessionFromServices: createFromServicesSpy,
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
    settleCredentialWrites: vi.fn(async () => {}),
    getModels: () => [],
    getPhysicalModel: () => undefined,
  };
}

function makeContext(seed: Record<string, unknown>): any {
  const store = new Map<string, unknown>(Object.entries(seed));
  return {
    workspaceState: {
      get: (key: string, def?: unknown) => (store.has(key) ? store.get(key) : def),
      update: (key: string, val: unknown) => {
        store.set(key, val);
        return gates.update;
      },
    },
    globalState: { get: (_k: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(seed: Record<string, unknown> = {}): any {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext(seed));
  provider.postEvent = vi.fn();
  provider.sessionCwd = "";
  provider.pushCommandListForActive = vi.fn();
  provider.pushUiConfig = vi.fn();
  provider.projectSelector.loadProjectIndex = vi.fn(async () => {});
  provider.projectSelector.pushProjectList = vi.fn();
  return provider;
}

function faults(provider: any): unknown[] {
  return provider.postEvent.mock.calls
    .map((call: any[]) => call[1])
    .filter((event: any) => event.kind === "fault");
}

function deferred(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function startedProvider(): Promise<any> {
  const provider = makeProvider();
  await provider.ensureSession();
  expect(faults(provider)).toEqual([]);
  expect(provider.session).toBeDefined();
  return provider;
}

function tabsOf(provider: any): Array<{ tabId: string; sessionId: string; model?: unknown }> {
  return provider.sessionTabRegistry.tabs;
}

function addUnloadedTab(provider: any, extra: Record<string, unknown> = {}): void {
  const file = path.join(scratch, `next-${tabsOf(provider).length}.jsonl`);
  fs.writeFileSync(file, "");
  (provider.sessionTabRegistry as any).openTabs.push({
    tabId: `tab-${tabsOf(provider).length}`,
    sessionId: `unloaded-${tabsOf(provider).length}`,
    sessionPath: file,
    name: "next",
    ...extra,
  });
}

function gateSessionCreation(provider: any): void {
  const create = provider.createSessionFromServices.bind(provider);
  provider.createSessionFromServices = vi.fn(async (...args: unknown[]) => {
    await gates.create;
    return create(...args);
  });
}

async function settledWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let settled = false;
  void promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await new Promise((resolve) => setTimeout(resolve, ms));
  return settled;
}

let scratch: string;

beforeEach(() => {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-runtime-lifecycle-"));
  config.clear();
  gates.update = Promise.resolve();
  gates.create = Promise.resolve();
  gates.registryFailures = 0;
  runtimeCreate.mockReset();
  runtimeCreate.mockImplementation(async () => makeRuntime());
  servicesSpy.mockClear();
  createFromServicesSpy.mockClear();
  sdkSessions.length = 0;
  sessionManagers.open.mockClear();
  sessionManagers.create.mockClear();
});

afterEach(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe("the window's one main ModelRuntime", () => {
  it("keeps the runtime when a startup that failed after it is run again", async () => {
    const provider = makeProvider();
    const original = provider.createSessionFromServices.bind(provider);
    provider.createSessionFromServices = vi
      .fn()
      .mockRejectedValueOnce(new Error("first session failed"))
      .mockImplementation(original);

    await provider.ensureSession();
    expect(faults(provider)).toHaveLength(1);
    const runtime = provider.modelRuntime;
    expect(runtime).toBeDefined();

    await provider.ensureSession();

    expect(runtimeCreate).toHaveBeenCalledTimes(1);
    expect(provider.modelRuntime).toBe(runtime);
    expect(provider.session).toBeDefined();
  });

  it("leaves none of the runtime, the registry and the ledger set when it fails before it is complete", async () => {
    gates.registryFailures = 1;
    const provider = makeProvider();

    await provider.ensureSession();

    expect(faults(provider)).toHaveLength(1);
    expect(provider.modelRuntime).toBeUndefined();
    expect(provider.modelRegistry).toBeUndefined();
    expect(provider.virtualModelLedger).toBeUndefined();

    await provider.ensureSession();

    expect(runtimeCreate).toHaveBeenCalledTimes(2);
    expect(provider.modelRuntime).toBeDefined();
    expect(provider.modelRegistry).toBeDefined();
    expect(provider.virtualModelLedger).toBeDefined();
    expect(provider.session).toBeDefined();
  });

  it("gives every session the one runtime across a restart of ensureSession with a live session", async () => {
    const provider = await startedProvider();
    const runtime = provider.modelRuntime;

    await provider.ensureSession();

    expect(provider.modelRuntime).toBe(runtime);
    expect(runtimeCreate).toHaveBeenCalledTimes(1);
  });
});

describe("ensureSession while the active tab is replaced", () => {
  it("waits for the next tab and starts nothing again when the active tab is closed with the next tab not loaded", async () => {
    const provider = await startedProvider();
    const first = sdkSessions[0];
    addUnloadedTab(provider);
    const update = deferred();
    gates.update = update.promise;

    const closing = provider.sessionTabRegistry.teardownTab(first.sessionId);
    expect(provider.session).toBeUndefined();
    const restore = vi.spyOn(provider.sessionTabRegistry, "restoreTabsOrInit");
    const ensured = provider.ensureSession();

    expect(await settledWithin(ensured, 30)).toBe(false);
    update.release();
    await closing;
    await ensured;

    expect(provider.session).toBeDefined();
    expect(provider.session.sessionId).toBe(sdkSessions[1].sessionId);
    expect(tabsOf(provider)).toHaveLength(1);
    expect(runtimeCreate).toHaveBeenCalledTimes(1);
    expect(restore).not.toHaveBeenCalled();
    expect(sdkSessions).toHaveLength(2);
    expect(faults(provider)).toEqual([]);
  });

  it("waits through the load of the next tab and creates no tab of its own", async () => {
    const provider = await startedProvider();
    const first = sdkSessions[0];
    addUnloadedTab(provider);
    const creation = deferred();
    gates.create = creation.promise;
    gateSessionCreation(provider);

    const closing = provider.sessionTabRegistry.teardownTab(first.sessionId);
    await vi.waitFor(() => expect(provider.createSessionFromServices).toHaveBeenCalledTimes(1));
    const ensured = provider.ensureSession();

    expect(await settledWithin(ensured, 30)).toBe(false);
    creation.release();
    await closing;
    await ensured;

    expect(provider.session.sessionId).toBe(sdkSessions[1].sessionId);
    expect(tabsOf(provider)).toHaveLength(1);
    expect(runtimeCreate).toHaveBeenCalledTimes(1);
    expect(sdkSessions).toHaveLength(2);
  });

  it("does not wait on itself when the next tab restores a saved model", async () => {
    const provider = await startedProvider();
    const first = sdkSessions[0];
    addUnloadedTab(provider, { model: { provider: "saved-provider", id: "saved-model" } });
    const available = vi.spyOn(provider.authModelController, "ensureAvailableModels");
    const update = deferred();
    gates.update = update.promise;

    const closing = provider.sessionTabRegistry.teardownTab(first.sessionId);
    const ensured = provider.ensureSession();
    update.release();
    await closing;
    await ensured;

    expect(available).toHaveBeenCalled();
    expect(provider.session).toBeDefined();
    expect(tabsOf(provider)).toHaveLength(1);
  });

  it("waits for the new session of the last tab closed, and leaves one tab", async () => {
    const provider = await startedProvider();
    const first = sdkSessions[0];
    const update = deferred();
    gates.update = update.promise;

    const closing = provider.sessionTabRegistry.teardownTab(first.sessionId);
    expect(provider.session).toBeUndefined();
    const ensured = provider.ensureSession();
    expect(await settledWithin(ensured, 30)).toBe(false);
    update.release();
    await closing;
    await ensured;

    expect(provider.session.sessionId).toBe(sdkSessions[1].sessionId);
    expect(tabsOf(provider)).toHaveLength(1);
    expect(runtimeCreate).toHaveBeenCalledTimes(1);
    expect(sdkSessions).toHaveLength(2);
  });

  it("waits through the creation of the new session of the last tab closed", async () => {
    const provider = await startedProvider();
    const first = sdkSessions[0];
    const creation = deferred();
    gates.create = creation.promise;
    gateSessionCreation(provider);

    const closing = provider.sessionTabRegistry.teardownTab(first.sessionId);
    await vi.waitFor(() => expect(provider.createSessionFromServices).toHaveBeenCalledTimes(1));
    const ensured = provider.ensureSession();

    expect(await settledWithin(ensured, 30)).toBe(false);
    creation.release();
    await closing;
    await ensured;

    expect(tabsOf(provider)).toHaveLength(1);
    expect(sdkSessions).toHaveLength(2);
    expect(runtimeCreate).toHaveBeenCalledTimes(1);
  });

  it("creates one session when the new session of the last tab closed could not be created", async () => {
    const provider = await startedProvider();
    const first = sdkSessions[0];
    const create = provider.createSessionFromServices.bind(provider);
    provider.createSessionFromServices = vi
      .fn()
      .mockRejectedValueOnce(new Error("new session failed"))
      .mockImplementation(create);

    await expect(provider.sessionTabRegistry.teardownTab(first.sessionId)).rejects.toThrow(
      "new session failed",
    );
    expect(provider.session).toBeUndefined();
    expect(provider.sessionTabRegistry.activeSwapInProgress).toBe(false);

    await provider.ensureSession();

    expect(provider.session).toBeDefined();
    expect(tabsOf(provider)).toHaveLength(1);
    expect(runtimeCreate).toHaveBeenCalledTimes(1);
    expect(faults(provider)).toEqual([]);
  });

  it("shows the failure as a startup's when it cannot create the session either", async () => {
    const provider = await startedProvider();
    const first = sdkSessions[0];
    provider.createSessionFromServices = vi.fn(async () => {
      throw new Error("no session");
    });
    await expect(provider.sessionTabRegistry.teardownTab(first.sessionId)).rejects.toThrow(
      "no session",
    );

    await expect(provider.ensureSession()).resolves.toBeUndefined();

    expect(provider.session).toBeUndefined();
    expect(faults(provider)).toEqual([
      { kind: "fault", error: "Failed to create session: no session" },
    ]);
  });

  it("waits for the regeneration that holds the active tab's entry", async () => {
    const provider = await startedProvider();
    const old = sdkSessions[0];
    const hold = deferred();
    const close = provider.closeMainSession.bind(provider);
    provider.closeMainSession = vi.fn(async (...args: unknown[]) => {
      await hold.promise;
      return close(...args);
    });
    const regeneration = provider.runServicesOp(() =>
      provider.regenerateSessionWithNewServices(old.sessionId),
    );
    await vi.waitFor(() => expect(provider.closeMainSession).toHaveBeenCalledTimes(1));
    expect(provider.session).toBeUndefined();
    const ensured = provider.ensureSession();

    expect(await settledWithin(ensured, 30)).toBe(false);
    hold.release();
    await regeneration;
    await ensured;

    expect(provider.session).toBeDefined();
    expect(tabsOf(provider)).toHaveLength(1);
    expect(runtimeCreate).toHaveBeenCalledTimes(1);
    expect(sdkSessions).toHaveLength(2);
  });

  it("does not create a session once every session is being closed", async () => {
    const provider = await startedProvider();
    const first = sdkSessions[0];
    const update = deferred();
    gates.update = update.promise;

    const closing = provider.sessionTabRegistry.teardownTab(first.sessionId);
    provider.closingAllSessions = true;
    const ensured = provider.ensureSession();
    update.release();
    await closing.catch(() => {});
    await ensured;

    expect(sdkSessions).toHaveLength(1);
    expect(faults(provider)).toEqual([]);
  });
});

function savedTabSeed(): { seed: Record<string, unknown>; file: string } {
  const file = path.join(scratch, "saved.jsonl");
  fs.writeFileSync(file, "");
  return {
    file,
    seed: {
      "pi.openTabs.v1": [
        { tabId: "saved-tab", sessionId: "saved-session", sessionPath: file, name: "saved" },
      ],
      "pi.activeTabId.v1": "saved-tab",
    },
  };
}

describe("ensureSession when the window has no session left", () => {
  it("restores the saved tab, and adds none, when the window is shown again after its last face closed", async () => {
    const { seed, file } = savedTabSeed();
    const provider = makeProvider(seed);
    await provider.ensureSession();
    expect(sessionManagers.open).toHaveBeenCalledTimes(1);
    provider.onLastSurfaceGone("sidebar");
    expect(provider.session).toBeUndefined();

    await provider.ensureSession();

    expect(provider.session.sessionId).toBe(sdkSessions[1].sessionId);
    expect(tabsOf(provider)).toHaveLength(1);
    expect(tabsOf(provider)[0]!.sessionId).toBe(sdkSessions[1].sessionId);
    expect(sessionManagers.open).toHaveBeenCalledTimes(2);
    expect(sessionManagers.open.mock.calls[1]![0]).toBe(file);
    expect(runtimeCreate).toHaveBeenCalledTimes(1);
    expect(faults(provider)).toEqual([]);
  });

  it("runs startup again, restoring the saved tab, when a startup failed after it built the window's config", async () => {
    const { seed, file } = savedTabSeed();
    const provider = makeProvider(seed);
    const refresh = provider.refreshAccessRules.bind(provider);
    provider.refreshAccessRules = vi
      .fn()
      .mockRejectedValueOnce(new Error("rules failed"))
      .mockImplementation(refresh);

    await provider.ensureSession();
    expect(faults(provider)).toEqual([
      { kind: "fault", error: "Failed to create session: rules failed" },
    ]);
    expect(provider.servicesConfig).toBeDefined();
    expect(provider.session).toBeUndefined();

    await provider.ensureSession();

    expect(provider.session).toBeDefined();
    expect(tabsOf(provider)).toHaveLength(1);
    expect(sessionManagers.open).toHaveBeenCalledTimes(2);
    expect(sessionManagers.open.mock.calls[1]![0]).toBe(file);
    expect(runtimeCreate).toHaveBeenCalledTimes(1);
  });
});
