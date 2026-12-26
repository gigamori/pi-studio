import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ChildServicesCache } from "@gigamori/pi-child-session-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => new Map<string, unknown>());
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
const sdkSessions = vi.hoisted(() => [] as any[]);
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
  create: vi.fn((_cwd: string) => ({ fresh: true, buildSessionContext: noHistory })),
}));
const builtinEntry = vi.hoisted(() => ({
  name: "probe",
  factory: () => {},
  builtin: true,
  replaceable: true,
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

vi.mock("./extensions/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./extensions/index.ts")>()),
  getBuiltinExtensionEntries: () => [builtinEntry],
}));

vi.mock("./project-trust.ts", () => ({
  getProjectTrust: (_cwd: string) => false,
  isProjectTrustGateEnabled: () => true,
  getStoredProjectTrust: () => null,
  setProjectTrust: vi.fn(),
  hasGatedProjectResources: () => false,
}));

vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRuntime: {
    create: async () => ({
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
    }),
  },
  ModelRegistry: class {
    constructor(_runtime: unknown) {}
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

function makeContext(seed: Record<string, unknown> = {}): any {
  const store = new Map<string, unknown>(Object.entries(seed));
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
  provider.pushCommandListForActive = vi.fn();
  provider.pushUiConfig = vi.fn();
  provider.projectSelector.loadProjectIndex = vi.fn(async () => {});
  provider.projectSelector.pushProjectList = vi.fn();
  return provider;
}

function startupFaults(provider: any): unknown[] {
  return provider.postEvent.mock.calls
    .map((call: any[]) => call[1])
    .filter((event: any) => event.kind === "fault");
}

function passedLoaderOptions(): any {
  expect(servicesSpy).toHaveBeenCalledTimes(1);
  const options = servicesSpy.mock.calls[0]![0];
  expect(Array.isArray(options.resourceLoaderOptions.extensionFactories)).toBe(true);
  expect(options.resourceLoaderOptions.extensionsOverride).toBeTypeOf("function");
  return options.resourceLoaderOptions;
}

const LOADER_OPTION_CASES: Array<
  [string, boolean | undefined, boolean | undefined, string[] | undefined, string[] | undefined]
> = [
  ["mcp and codemode are unset", undefined, undefined, ["mcp", "codemode"], undefined],
  ["mcp and codemode are false", false, false, ["mcp", "codemode"], undefined],
  ["mcp is true", true, undefined, ["codemode"], ["builtin:mcp"]],
  ["codemode is true", undefined, true, ["mcp"], ["builtin:codemode"]],
  ["mcp is true and codemode is false", true, false, ["codemode"], ["builtin:mcp"]],
  ["mcp and codemode are true", true, true, undefined, ["builtin:mcp", "builtin:codemode"]],
];

beforeEach(() => {
  config.clear();
  servicesSpy.mockClear();
  createFromServicesSpy.mockClear();
  sdkSessions.length = 0;
  sessionManagers.open.mockClear();
  sessionManagers.create.mockClear();
});

function makeRebuildableProvider(): any {
  const provider = makeProvider();
  provider.servicesConfig = {
    cwd: "",
    projectTrusted: false,
    settingsManager: {},
    modelRuntime: {},
    generation: 1,
  };
  return provider;
}

function createSession(provider: any): Promise<{ session: any }> {
  return provider.createMainSession({ sessionManager: sessionManagers.create("") });
}

describe("sessions created on the services they built", () => {
  it("starts the first session on the services it built, as the active tab tied to them", async () => {
    const provider = makeProvider();

    await provider._doEnsureSession();

    expect(startupFaults(provider)).toEqual([]);
    expect(sdkSessions).toHaveLength(1);
    const session = sdkSessions[0];
    expect(provider.servicesConfig).toBeDefined();
    expect(provider.sessionOwners.get(session)?.session).toBe(session);
    expect(provider.sessionOwners.get(session)?.diagnostics).toEqual([]);
    expect(provider.sessionTabRegistry.activeSessionId).toBe(session.sessionId);
    expect(provider.sessionTabRegistry.sessionRegistry.get(session.sessionId)?.session).toBe(
      session,
    );
  });

  it("checks the access rules once the first session is built and before it is activated", async () => {
    const provider = makeProvider();
    const order: string[] = [];
    const build = provider.createMainSession.bind(provider);
    provider.createMainSession = vi.fn(async (...args: unknown[]) => {
      order.push("session built");
      return build(...args);
    });
    provider.refreshAccessRules = vi.fn(async () => {
      order.push("access rules");
    });
    const activate = provider.sessionTabRegistry.activateSession.bind(provider.sessionTabRegistry);
    provider.sessionTabRegistry.activateSession = vi.fn((session: unknown) => {
      order.push("activated");
      return activate(session);
    });

    await provider._doEnsureSession();

    expect(order).toEqual(["session built", "access rules", "activated"]);
  });

  it("warns about access rules that cannot take effect right after the first check, before the session is activated", async () => {
    const provider = makeProvider();
    const order: string[] = [];
    provider.maybeWarnWeakenedToggles = vi.fn(() => order.push("weakened"));
    provider.refreshAccessRules = vi.fn(async () => {
      order.push("access rules");
    });
    provider.maybeWarnAccessRulesGaps = vi.fn(() => order.push("access rules warnings"));
    const activate = provider.sessionTabRegistry.activateSession.bind(provider.sessionTabRegistry);
    provider.sessionTabRegistry.activateSession = vi.fn((session: unknown) => {
      order.push("activated");
      return activate(session);
    });

    await provider._doEnsureSession();

    expect(order).toEqual(["weakened", "access rules", "access rules warnings", "activated"]);
  });

  it("creates the session on the services it built and ties it to them", async () => {
    const provider = makeRebuildableProvider();

    const { session } = await createSession(provider);

    expect(servicesSpy).toHaveBeenCalledTimes(1);
    expect(session).toBe(sdkSessions[0]);
    expect(provider.sessionOwners.get(session)?.session).toBe(session);
    expect(provider.sessionOwners.get(session)?.diagnostics).toEqual([]);
  });
});

describe("arguments of the services build at startup", () => {
  it("passes the built-in entries after the plain factories as the services build's loader factories", async () => {
    const provider = makeProvider();

    await provider._doEnsureSession();

    const factories = passedLoaderOptions().extensionFactories;
    expect(factories.at(-1)).toBe(builtinEntry);
    expect(factories.length).toBeGreaterThan(1);
    expect(factories.slice(0, -1).every((f: unknown) => typeof f === "function")).toBe(true);
  });

  it("leaves the window not ready to create sessions when the first session cannot be created", async () => {
    const provider = makeProvider();
    provider.createSessionFromServices = vi.fn(async () => {
      throw new Error("first session failed");
    });

    await provider._doEnsureSession();

    expect(servicesSpy).toHaveBeenCalledTimes(1);
    expect(provider.servicesConfig).toBeUndefined();
    expect(startupFaults(provider)).toHaveLength(1);
  });

  it.each(LOADER_OPTION_CASES)(
    "passes the loader options of the toggles to the services build when %s",
    async (_label, mcpEnabled, codemodeEnabled, expectedDisabled, expectedAdditional) => {
      if (mcpEnabled !== undefined) config.set("mcp.enabled", mcpEnabled);
      if (codemodeEnabled !== undefined) config.set("codemode.enabled", codemodeEnabled);
      const provider = makeProvider();
      const rebuild = vi.spyOn(provider, "rebuildSessionServices");

      await provider._doEnsureSession();

      expect(rebuild).not.toHaveBeenCalled();
      const options = passedLoaderOptions();
      expect(options.disabledBuiltinExtensions).toEqual(expectedDisabled);
      expect(options.additionalExtensionPaths).toEqual(expectedAdditional);
    },
  );
});

describe("arguments of the services build of each new session", () => {
  it("passes the built-in entries after the plain factories as the services build's loader factories", async () => {
    const provider = makeRebuildableProvider();

    await createSession(provider);

    const factories = passedLoaderOptions().extensionFactories;
    expect(factories.at(-1)).toBe(builtinEntry);
    expect(factories.length).toBeGreaterThan(1);
    expect(factories.slice(0, -1).every((f: unknown) => typeof f === "function")).toBe(true);
  });

  it.each(LOADER_OPTION_CASES)(
    "passes the loader options of the toggles to the services build when %s",
    async (_label, mcpEnabled, codemodeEnabled, expectedDisabled, expectedAdditional) => {
      if (mcpEnabled !== undefined) config.set("mcp.enabled", mcpEnabled);
      if (codemodeEnabled !== undefined) config.set("codemode.enabled", codemodeEnabled);
      const provider = makeRebuildableProvider();

      await createSession(provider);

      const options = passedLoaderOptions();
      expect(options.disabledBuiltinExtensions).toEqual(expectedDisabled);
      expect(options.additionalExtensionPaths).toEqual(expectedAdditional);
    },
  );

  it("passes the loader options of the settings as they are at each build", async () => {
    const provider = makeRebuildableProvider();

    config.set("mcp.enabled", true);
    config.set("codemode.enabled", true);
    await createSession(provider);
    config.set("mcp.enabled", false);
    config.set("codemode.enabled", false);
    await createSession(provider);

    expect(servicesSpy).toHaveBeenCalledTimes(2);
    const first = servicesSpy.mock.calls[0]![0].resourceLoaderOptions;
    const second = servicesSpy.mock.calls[1]![0].resourceLoaderOptions;
    expect(first.disabledBuiltinExtensions).toBeUndefined();
    expect(first.additionalExtensionPaths).toEqual(["builtin:mcp", "builtin:codemode"]);
    expect(second.disabledBuiltinExtensions).toEqual(["mcp", "codemode"]);
    expect(second.additionalExtensionPaths).toBeUndefined();
  });
});

describe("the first session at startup", () => {
  function makeSession(sessionId: string): any {
    return {
      sessionId,
      prompt: vi.fn().mockResolvedValue(undefined),
      messages: [],
      isStreaming: false,
      model: undefined,
      sessionName: undefined,
      sessionFile: undefined,
      getAvailableThinkingLevels: () => [],
      sessionManager: {
        getBranch: () => [],
        buildContextEntries: () => [],
        getEntries: () => [],
        getEntryCount: () => 0,
        getLeafId: () => null,
      },
      subscribe: vi.fn(() => () => {}),
      bindExtensions: vi.fn(async () => {}),
    };
  }

  function makeStartupProvider(
    tabs: Array<{ tabId: string; sessionId: string; sessionPath: string; name: string }>,
    opts: { activeTabId?: string; failOpenedSession?: boolean } = {},
  ) {
    const provider = new (ChatPanelProvider as any)(
      { fsPath: "/ext" },
      makeContext({ "pi.openTabs.v1": tabs, "pi.activeTabId.v1": opts.activeTabId ?? "" }),
    );
    provider.postEvent = vi.fn();
    provider.sessionCwd = "";
    provider.pushCommandListForActive = vi.fn();
    provider.pushUiConfig = vi.fn();
    provider.projectSelector.loadProjectIndex = vi.fn(async () => {});
    provider.projectSelector.pushProjectList = vi.fn();
    const created: Array<{ session: any; sessionManager: any }> = [];
    provider.createSessionFromServices = vi.fn(async ({ sessionManager }: any) => {
      if (opts.failOpenedSession && sessionManager?.opened) throw new Error("open failed");
      const session = makeSession(`session-${created.length + 1}`);
      created.push({ session, sessionManager });
      return { session };
    });
    const closeMainSession = vi.spyOn(provider, "closeMainSession");
    return { provider, created, closeMainSession };
  }

  function faults(provider: any): unknown[] {
    return provider.postEvent.mock.calls
      .map((call: any[]) => call[1])
      .filter((event: any) => event.kind === "fault");
  }

  function sessionFile(label: string): string {
    const file = path.join(
      os.tmpdir(),
      `pi-startup-${label}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`,
    );
    fs.writeFileSync(file, "{}\n");
    return file;
  }

  it("builds services once, for the session opened from the restored tab's file, and closes no session", async () => {
    const other = sessionFile("other");
    const saved = sessionFile("saved");
    try {
      const { provider, created, closeMainSession } = makeStartupProvider(
        [
          { tabId: "tab-empty", sessionId: "empty", sessionPath: "", name: "Empty" },
          { tabId: "tab-other", sessionId: "other", sessionPath: other, name: "Other" },
          { tabId: "tab-saved", sessionId: "saved", sessionPath: saved, name: "Saved" },
        ],
        { activeTabId: "tab-saved" },
      );

      await provider._doEnsureSession();

      expect(faults(provider)).toEqual([]);
      expect(servicesSpy).toHaveBeenCalledTimes(1);
      expect(sessionManagers.open.mock.calls.map((call) => call[0])).toEqual([saved]);
      expect(sessionManagers.create).not.toHaveBeenCalled();
      expect(created.map((c) => c.sessionManager)).toEqual([
        { opened: saved, buildSessionContext: noHistory },
      ]);
      expect(closeMainSession).not.toHaveBeenCalled();
      expect(provider.servicesConfig).toBeDefined();
      expect(provider.sessionTabRegistry.activeSessionId).toBe("session-1");
      expect(
        provider.sessionTabRegistry.tabs.map((tab: any) => [tab.tabId, tab.sessionId]),
      ).toEqual([
        ["tab-other", "other"],
        ["tab-saved", "session-1"],
      ]);
      expect([...provider.sessionTabRegistry.sessionRegistry.keys()]).toEqual(["session-1"]);
    } finally {
      fs.rmSync(other, { force: true });
      fs.rmSync(saved, { force: true });
    }
  });

  it.each([
    ["there are no saved tabs", false],
    ["the saved tab's session file is missing", true],
  ])("creates one fresh session when %s", async (_label, withMissingFile) => {
    const missing = path.join(os.tmpdir(), `pi-startup-missing-${process.pid}-${Date.now()}.jsonl`);
    const { provider, created, closeMainSession } = makeStartupProvider(
      withMissingFile
        ? [{ tabId: "tab-gone", sessionId: "gone", sessionPath: missing, name: "Gone" }]
        : [],
      { activeTabId: withMissingFile ? "tab-gone" : "" },
    );

    await provider._doEnsureSession();

    expect(faults(provider)).toEqual([]);
    expect(servicesSpy).toHaveBeenCalledTimes(1);
    expect(sessionManagers.open).not.toHaveBeenCalled();
    expect(created.map((c) => c.sessionManager)).toEqual([
      { fresh: true, buildSessionContext: noHistory },
    ]);
    expect(closeMainSession).not.toHaveBeenCalled();
    expect(provider.servicesConfig).toBeDefined();
    expect(provider.sessionTabRegistry.activeSessionId).toBe("session-1");
    await vi.waitFor(() =>
      expect(provider.sessionTabRegistry.tabs.map((tab: any) => tab.sessionId)).toEqual([
        "session-1",
      ]),
    );
  });

  it.each([
    ["opening its session file throws", { openThrows: true, builds: 1 }],
    ["creating the session from it fails", { openThrows: false, builds: 2 }],
  ])(
    "falls back to one fresh session when the restored tab's %s",
    async (_label, { openThrows, builds }) => {
      const saved = sessionFile("unopenable");
      try {
        if (openThrows) {
          sessionManagers.open.mockImplementationOnce(() => {
            throw new Error("corrupt session file");
          });
        }
        const { provider, created } = makeStartupProvider(
          [{ tabId: "tab-saved", sessionId: "saved", sessionPath: saved, name: "Saved" }],
          { activeTabId: "tab-saved", failOpenedSession: !openThrows },
        );

        await provider._doEnsureSession();

        expect(faults(provider)).toEqual([]);
        expect(servicesSpy).toHaveBeenCalledTimes(builds);
        expect(sessionManagers.open.mock.calls.map((call) => call[0])).toEqual([saved]);
        expect(created.map((c) => c.sessionManager)).toEqual([
          { fresh: true, buildSessionContext: noHistory },
        ]);
        expect(provider.servicesConfig).toBeDefined();
        expect(provider.sessionTabRegistry.activeSessionId).toBe("session-1");
        await vi.waitFor(() =>
          expect(provider.sessionTabRegistry.tabs.map((tab: any) => tab.sessionId)).toEqual([
            "session-1",
          ]),
        );
      } finally {
        fs.rmSync(saved, { force: true });
      }
    },
  );

  it("leaves the window not ready when neither the restored tab's session nor a fresh one can be created", async () => {
    const saved = sessionFile("unbuildable");
    try {
      const { provider } = makeStartupProvider(
        [{ tabId: "tab-saved", sessionId: "saved", sessionPath: saved, name: "Saved" }],
        { activeTabId: "tab-saved" },
      );
      provider.createSessionFromServices = vi.fn(async () => {
        throw new Error("session failed");
      });

      await provider._doEnsureSession();

      expect(servicesSpy).toHaveBeenCalledTimes(2);
      expect(provider.servicesConfig).toBeUndefined();
      expect(faults(provider)).toHaveLength(1);
    } finally {
      fs.rmSync(saved, { force: true });
    }
  });
});

describe("closing every session waits for the credential writes in progress", () => {
  const registryKey = Symbol.for("@gigamori/pi-child-session-core:retired-services:v1");

  beforeEach(() => {
    delete (globalThis as any)[registryKey];
    return () => {
      delete (globalThis as any)[registryKey];
    };
  });

  function makeClosableSession(sessionId: string, shutdown?: () => Promise<void>): any {
    return {
      sessionId,
      messages: [],
      isStreaming: false,
      model: undefined,
      sessionName: undefined,
      sessionFile: undefined,
      getAvailableThinkingLevels: () => [],
      sessionManager: {
        getBranch: () => [],
        buildContextEntries: () => [],
        getEntries: () => [],
        getEntryCount: () => 0,
        getLeafId: () => null,
      },
      subscribe: vi.fn(() => () => {}),
      bindExtensions: vi.fn(async () => {}),
      dispose: vi.fn(),
      ...(shutdown
        ? {
            extensionRunner: {
              hasHandlers: (type: string) => type === "session_shutdown",
              emit: vi.fn(async () => shutdown()),
            },
          }
        : {}),
    };
  }

  async function openTwoSessions(
    shutdown?: () => Promise<void>,
  ): Promise<{ provider: any; sessions: any[] }> {
    const provider = makeProvider();
    provider.pushCommandListForActive = vi.fn();
    provider.pushUiConfig = vi.fn();
    provider.projectSelector.loadProjectIndex = vi.fn(async () => {});
    provider.projectSelector.pushProjectList = vi.fn();
    const sessions: any[] = [];
    provider.createSessionFromServices = vi.fn(async () => {
      const session = makeClosableSession(`session-${sessions.length + 1}`, shutdown);
      sessions.push(session);
      return { session };
    });
    await provider._doEnsureSession();
    const { session } = await provider.createMainSession({
      sessionManager: sessionManagers.create(""),
    });
    provider.sessionTabRegistry.registerNewTab(session, { sessionPath: "" });
    expect(provider.sessionTabRegistry.sessionRegistry.size).toBe(2);
    return { provider, sessions };
  }

  it("asks for the credential writes while the sessions' closes are still running, and settles once both have finished", async () => {
    let finishShutdown!: () => void;
    const shutdownHandler = new Promise<void>((resolve) => {
      finishShutdown = resolve;
    });
    const { provider, sessions } = await openTwoSessions(() => shutdownHandler);
    const settleCredentialWrites = provider.modelRuntime.settleCredentialWrites;
    const disposedWhenAsked: number[] = [];
    settleCredentialWrites.mockImplementation(async () => {
      disposedWhenAsked.push(sessions.filter((s) => s.dispose.mock.calls.length > 0).length);
    });
    let closed = false;
    const closing = provider.closeAllSessions().then(() => {
      closed = true;
    });

    await vi.waitFor(() => expect(settleCredentialWrites).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(sessions.every((s) => s.extensionRunner.emit.mock.calls.length === 1)).toBe(true),
    );
    expect(disposedWhenAsked).toEqual([0]);
    expect(closed).toBe(false);
    finishShutdown();
    await closing;

    expect(sessions.every((s) => s.dispose.mock.calls.length === 1)).toBe(true);
    expect(settleCredentialWrites).toHaveBeenCalledTimes(1);
  });

  it("settles only once the write on the runtime both sessions share has finished, asking that runtime once", async () => {
    const { provider } = await openTwoSessions();
    let release!: () => void;
    const write = new Promise<void>((resolve) => {
      release = resolve;
    });
    const settleCredentialWrites = provider.modelRuntime.settleCredentialWrites;
    settleCredentialWrites.mockImplementation(() => write);
    let closed = false;
    const closing = provider.closeAllSessions().then(() => {
      closed = true;
    });

    await vi.waitFor(() => expect(settleCredentialWrites).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(false);
    release();
    await closing;

    expect(settleCredentialWrites).toHaveBeenCalledTimes(1);
    expect(provider.sessionTabRegistry.sessionRegistry.size).toBe(0);
  });

  it("stops waiting for a write that never finishes at the bound, counted from its start rather than from the end of the closes", async () => {
    const { provider, sessions } = await openTwoSessions(
      () => new Promise<void>((resolve) => setTimeout(resolve, 250)),
    );
    provider.credentialWriteWaitMs = 300;
    provider.modelRuntime.settleCredentialWrites.mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let closed = false;
      const closing = provider.closeAllSessions().then(() => {
        closed = true;
      });

      await vi.advanceTimersByTimeAsync(299);
      expect(sessions.every((s) => s.dispose.mock.calls.length === 1)).toBe(true);
      expect(closed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(closed).toBe(true);
      await closing;
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for the credential writes on the runtime of a subagent child's cached services too", async () => {
    const { provider } = await openTwoSessions();
    let release!: () => void;
    const write = new Promise<void>((resolve) => {
      release = resolve;
    });
    const childRuntime = { settleCredentialWrites: vi.fn(() => write) };
    provider.subagentServicesCache.set("child", { modelRuntime: childRuntime });
    let closed = false;
    const closing = provider.closeAllSessions().then(() => {
      closed = true;
    });

    await vi.waitFor(() => expect(childRuntime.settleCredentialWrites).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(false);
    release();
    await closing;

    expect(provider.modelRuntime.settleCredentialWrites).toHaveBeenCalledTimes(1);
  });

  it("waits for the write of a child runtime that left the cache and was disposed", async () => {
    const { provider } = await openTwoSessions();
    let release!: () => void;
    const write = new Promise<void>((resolve) => {
      release = resolve;
    });
    const retiredRuntime = { dispose: vi.fn(() => write), settleCredentialWrites: vi.fn() };
    provider.subagentServicesCache.set("child", { modelRuntime: retiredRuntime });
    provider.subagentServicesCache.clear();
    expect(retiredRuntime.dispose).toHaveBeenCalledTimes(1);
    let closed = false;
    const closing = provider.closeAllSessions().then(() => {
      closed = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(false);
    release();
    await closing;

    expect(retiredRuntime.settleCredentialWrites).not.toHaveBeenCalled();
  });

  it("waits for the runtime of a bundle that left the cache while a child still held it, without disposing it", async () => {
    const { provider } = await openTwoSessions();
    let release!: () => void;
    const write = new Promise<void>((resolve) => {
      release = resolve;
    });
    const heldRuntime = { dispose: vi.fn(), settleCredentialWrites: vi.fn(() => write) };
    const heldBundle = { modelRuntime: heldRuntime };
    const marks = ((globalThis as any)[
      Symbol.for("@gigamori/pi-child-session-core:services-leases")
    ] ??= new WeakSet<object>()) as WeakSet<object>;
    marks.add(heldBundle);
    provider.subagentServicesCache.set("child", heldBundle);
    provider.subagentServicesCache.delete("child");
    let closed = false;
    const closing = provider.closeAllSessions().then(() => {
      closed = true;
    });

    await vi.waitFor(() => expect(heldRuntime.settleCredentialWrites).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(false);
    release();
    await closing;
    marks.delete(heldBundle);

    expect(heldRuntime.dispose).not.toHaveBeenCalled();
  });

  it("disposes a bundle whose lease was released after it left the cache, and waits for that write", async () => {
    const { provider } = await openTwoSessions();
    let release!: () => void;
    const write = new Promise<void>((resolve) => {
      release = resolve;
    });
    const leasedRuntime = { dispose: vi.fn(() => write), settleCredentialWrites: vi.fn() };
    const leasedBundle = { modelRuntime: leasedRuntime };
    const marks = ((globalThis as any)[
      Symbol.for("@gigamori/pi-child-session-core:services-leases")
    ] ??= new WeakSet<object>()) as WeakSet<object>;
    marks.add(leasedBundle);
    provider.subagentServicesCache.set("child", leasedBundle);
    provider.subagentServicesCache.clear();
    expect(
      leasedRuntime.dispose,
      "a leased bundle is not disposed while its lease is held",
    ).not.toHaveBeenCalled();
    marks.delete(leasedBundle);
    let closed = false;
    const closing = provider.closeAllSessions().then(() => {
      closed = true;
    });

    await vi.waitFor(() => expect(leasedRuntime.dispose).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed, "the close waits for the write of the runtime it disposed").toBe(false);
    release();
    await closing;

    expect(leasedRuntime.settleCredentialWrites).not.toHaveBeenCalled();
  });

  describe("for the child services of the extensions", () => {
    it("waits for the runtime of a bundle in an extension's cache, before the sessions' closes finish", async () => {
      let finishShutdown!: () => void;
      const shutdownHandler = new Promise<void>((resolve) => {
        finishShutdown = resolve;
      });
      const { provider } = await openTwoSessions(() => shutdownHandler);
      let release!: () => void;
      const write = new Promise<void>((resolve) => {
        release = resolve;
      });
      const childRuntime = { dispose: vi.fn(), settleCredentialWrites: vi.fn(() => write) };
      new ChildServicesCache().set("child", { modelRuntime: childRuntime } as any);
      let closed = false;
      const closing = provider.closeAllSessions().then(() => {
        closed = true;
      });

      await vi.waitFor(() => expect(childRuntime.settleCredentialWrites).toHaveBeenCalledTimes(1));
      finishShutdown();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(closed).toBe(false);
      release();
      await closing;

      expect(childRuntime.dispose).not.toHaveBeenCalled();
    });

    it("waits for the write of a child runtime an extension's cache disposed", async () => {
      const { provider } = await openTwoSessions();
      let release!: () => void;
      const write = new Promise<void>((resolve) => {
        release = resolve;
      });
      const retiredRuntime = { dispose: vi.fn(() => write), settleCredentialWrites: vi.fn() };
      const cache = new ChildServicesCache();
      cache.set("child", { modelRuntime: retiredRuntime } as any);
      cache.clear();
      expect(retiredRuntime.dispose).toHaveBeenCalledTimes(1);
      let closed = false;
      const closing = provider.closeAllSessions().then(() => {
        closed = true;
      });

      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(closed).toBe(false);
      release();
      await closing;
    });

    it("stops waiting at the bound for a write that never finishes", async () => {
      const { provider } = await openTwoSessions();
      provider.credentialWriteWaitMs = 300;
      new ChildServicesCache().set("child", {
        modelRuntime: {
          dispose: vi.fn(),
          settleCredentialWrites: vi.fn(() => new Promise<void>(() => {})),
        },
      } as any);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        let closed = false;
        const closing = provider.closeAllSessions().then(() => {
          closed = true;
        });
        await vi.advanceTimersByTimeAsync(299);
        expect(closed).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        await closing;
        expect(closed).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("stops waiting for a retired child runtime's write that never finishes at the bound", async () => {
    const { provider } = await openTwoSessions();
    provider.credentialWriteWaitMs = 300;
    provider.subagentServicesCache.set("child", {
      modelRuntime: {
        dispose: vi.fn(() => new Promise<void>(() => {})),
        settleCredentialWrites: vi.fn(),
      },
    });
    provider.subagentServicesCache.clear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let closed = false;
      const closing = provider.closeAllSessions().then(() => {
        closed = true;
      });

      await vi.advanceTimersByTimeAsync(299);
      expect(closed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(closed).toBe(true);
      await closing;
    } finally {
      vi.useRealTimers();
    }
  });
});
