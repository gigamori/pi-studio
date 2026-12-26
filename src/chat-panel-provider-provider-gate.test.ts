import { describe, expect, it, vi, beforeEach } from "vitest";

let toggle = false;
let subagentEnabled = false;
let trustedForSubagent = false;
let trustGateEnabled = true;
let gatedProjectResources = false;
let storedProjectTrust: boolean | null = null;
const configOverrides: Record<string, unknown> = {};
const shownErrors: string[] = [];

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: (msg: string) => {
      shownErrors.push(msg);
    },
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({
      get: (key: string) =>
        key === "claudeAgentSdk.enabled"
          ? toggle
          : key === "subagent.enabled"
            ? subagentEnabled
            : configOverrides[key],
    }),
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
  getProjectTrust: (_cwd: string) => trustedForSubagent,
  isProjectTrustGateEnabled: () => trustGateEnabled,
  getStoredProjectTrust: () => storedProjectTrust,
  setProjectTrust: vi.fn(),
  hasGatedProjectResources: () => gatedProjectResources,
}));

const registered: string[] = [];
const nativeRegistered: string[] = [];

function makeRuntime() {
  return {
    registerProvider: (name: string, _config: unknown) => {
      registered.push(name);
    },
    registerNativeProvider: (provider: { id: string }) => {
      nativeRegistered.push(provider.id);
    },
    registerVirtualModel: () => {},
    unregisterProvider: vi.fn(),
    getProviders: () => [],
    getProviderAuthStatus: () => ({ configured: false }),
    isUsingOAuth: () => false,
    refresh: async () => {},
    settleCredentialWrites: async () => {},
    getModels: () => [],
    getPhysicalModel: () => undefined,
  };
}

let runtime = makeRuntime();

const sdkSessions: any[] = [];

function makeSdkSession() {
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
  return session;
}

const shellPathCalls: Array<string | undefined> = [];

vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRuntime: { create: async () => runtime },
  ModelRegistry: class {
    constructor(_runtime: unknown) {}
  },
  SessionManager: {
    create: (_cwd: string) => ({ buildSessionContext: () => ({ messages: [] }) }),
  },
  SettingsManager: {
    create: () => ({
      setShellPath: (p: string | undefined) => {
        shellPathCalls.push(p);
      },
      getShellPath: () => undefined,
    }),
  },
  createAgentSessionServices: async (options: any) => ({
    cwd: options.cwd,
    agentDir: "",
    modelRuntime: options.modelRuntime,
    settingsManager: { getDefaultProvider: () => undefined, getDefaultModel: () => undefined },
    resourceLoader: {
      getExtensions: () => ({ extensions: [], errors: [], runtime: { invalidate: () => {} } }),
    },
    diagnostics: [],
  }),
  createAgentSessionFromServices: async () => ({
    session: makeSdkSession(),
    extensionsResult: { extensions: [], errors: [], runtime: {} },
  }),
  getAgentDir: () => "",
  collectEntriesForBranchSummary: () => [],
  generateBranchSummary: async () => ({}),
}));
const subagentToolCalls: Array<{ options: any; depth: any; servicesCache: any; catalogEnv: any }> =
  [];
vi.mock("@gigamori/pi-subagent", () => ({
  createDelegationContractTool: (contract: any, scope: string) => ({
    name: "delegation_contract",
    contract,
    scope,
  }),
  createSubagentTool: (options: any, depth: any, servicesCache: any, catalogEnv: any) => {
    subagentToolCalls.push({ options, depth, servicesCache, catalogEnv });
    return { __tag: "subagentTool" };
  },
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
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { recordBundledProviders } = await import("./extensions/bundled-providers.ts");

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

async function gatedRuntime(): Promise<any> {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.postEvent = vi.fn();
  provider.sessionCwd = "";
  provider.pushCommandListForActive = vi.fn();
  provider.pushUiConfig = vi.fn();
  provider.projectSelector.loadProjectIndex = vi.fn(async () => {});
  provider.projectSelector.pushProjectList = vi.fn();
  await provider._doEnsureSession();
  const faults = provider.postEvent.mock.calls
    .map((call: any[]) => call[1])
    .filter((event: any) => event.kind === "fault");
  expect(faults).toEqual([]);
  expect(sdkSessions).toHaveLength(1);
  return provider.modelRuntime;
}

beforeEach(() => {
  registered.length = 0;
  nativeRegistered.length = 0;
  sdkSessions.length = 0;
  runtime = makeRuntime();
  toggle = false;
  subagentEnabled = false;
  trustedForSubagent = false;
  trustGateEnabled = true;
  gatedProjectResources = false;
  storedProjectTrust = null;
  subagentToolCalls.length = 0;
  shellPathCalls.length = 0;
  for (const k of Object.keys(configOverrides)) delete configOverrides[k];
  shownErrors.length = 0;
});

describe("applyVscodeSettings — shellPath is applied unconditionally (A-1)", () => {
  it("calls setShellPath(undefined) when the VS Code setting is unset", async () => {
    await gatedRuntime();
    expect(shellPathCalls).toContain(undefined);
  });

  it("never skips the call — an unset setting must still reach SettingsManager", async () => {
    await gatedRuntime();
    expect(shellPathCalls.length).toBeGreaterThan(0);
  });
});

describe("provider gate — claudeAgentSdk.enabled", () => {
  it("blocks pi-claude-agent-sdk while the toggle is off", async () => {
    const rt = await gatedRuntime();
    expect(rt).toBeDefined();

    rt.registerProvider("pi-claude-agent-sdk", { api: "x" });
    expect(registered).toEqual([]);
  });

  it("lets pi-claude-agent-sdk through once the toggle is on", async () => {
    const rt = await gatedRuntime();

    toggle = true;
    rt.registerProvider("pi-claude-agent-sdk", { api: "x" });
    expect(registered).toEqual(["pi-claude-agent-sdk"]);
  });

  it("never blocks other providers", async () => {
    const rt = await gatedRuntime();

    rt.registerProvider("openai", { api: "x" });
    rt.registerProvider("some-extension-provider", { api: "x" });
    expect(registered).toEqual(["openai", "some-extension-provider"]);
  });

  it("gates the native registration path too (F-3)", async () => {
    const rt = await gatedRuntime();

    rt.registerNativeProvider({ id: "pi-claude-agent-sdk" });
    expect(nativeRegistered).toEqual([]);

    rt.registerNativeProvider({ id: "openai" });
    expect(nativeRegistered).toEqual(["openai"]);

    toggle = true;
    rt.registerNativeProvider({ id: "pi-claude-agent-sdk" });
    expect(nativeRegistered).toEqual(["openai", "pi-claude-agent-sdk"]);
  });
});

describe("provider gate — registrations of bundled provider ids (F1)", () => {
  function bundledStream() {
    return "bundled";
  }
  function autoloadedStream() {
    return "autoloaded copy";
  }
  const bundledNative = { id: "dref-p1-native" };

  async function loadBundledFactory(): Promise<void> {
    const pi = { registerProvider: () => {} };
    await recordBundledProviders((api) => {
      api.registerProvider("dref-p1-bundled", { api: "x", streamSimple: bundledStream } as never);
      api.registerProvider(bundledNative as never);
    })(pi as never);
  }

  it("drops a registration of a bundled id whose functions the bundled factory never registered", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await loadBundledFactory();
      const rt = await gatedRuntime();

      rt.registerProvider("dref-p1-bundled", { api: "x", streamSimple: autoloadedStream });
      rt.registerProvider("dref-p1-bundled", {
        api: "x",
        oauth: { refresh: autoloadedStream },
        streamSimple: bundledStream,
      });
      rt.registerNativeProvider({ id: "dref-p1-native" });

      expect(registered).toEqual([]);
      expect(nativeRegistered).toEqual([]);
      expect(
        warn.mock.calls
          .map((call) => String(call[0]))
          .filter((message) => message.includes("bundled provider")),
      ).toEqual([
        expect.stringContaining("dref-p1-bundled"),
        expect.stringContaining("dref-p1-native"),
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it("passes a registration of a bundled id that carries only the bundled factory's functions", async () => {
    await loadBundledFactory();
    const rt = await gatedRuntime();

    rt.registerProvider("dref-p1-bundled", {
      api: "x",
      models: [{ id: "m" }],
      streamSimple: bundledStream,
    });
    rt.registerNativeProvider(bundledNative);

    expect(registered).toEqual(["dref-p1-bundled"]);
    expect(nativeRegistered).toEqual(["dref-p1-native"]);
  });

  it("passes any registration of an id no bundled factory registered", async () => {
    await loadBundledFactory();
    const rt = await gatedRuntime();

    rt.registerProvider("dref-p1-user", { api: "x", streamSimple: autoloadedStream });
    rt.registerNativeProvider({ id: "dref-p1-user-native" });

    expect(registered).toEqual(["dref-p1-user"]);
    expect(nativeRegistered).toEqual(["dref-p1-user-native"]);
  });

  it("still drops pi-claude-agent-sdk while the toggle is off", async () => {
    const rt = await gatedRuntime();

    rt.registerProvider("pi-claude-agent-sdk", { api: "x", streamSimple: bundledStream });
    rt.registerNativeProvider({ id: "pi-claude-agent-sdk" });

    expect(registered).toEqual([]);
    expect(nativeRegistered).toEqual([]);
  });
});

describe("subagentTool catalogEnv wiring (S2, decision3)", () => {
  it("passes cwd + isProjectTrusted (hoisted value) as the 4th arg when subagent is enabled", async () => {
    subagentEnabled = true;
    trustedForSubagent = true;
    const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
    provider.postEvent = vi.fn();
    provider.sessionCwd = "";
    await provider._doEnsureSession();

    expect(
      subagentToolCalls,
      "zero calls means buildSubagentTool threw before this point; the usual cause is the pi-subagent mock factory omitting an export the real chat panel imports",
    ).toHaveLength(1);
    const call = subagentToolCalls[0]!;
    expect(call.depth).toBe(0);
    expect(call.servicesCache).toBeInstanceOf(Map);
    expect(typeof call.catalogEnv.isProjectTrusted).toBe("function");
    expect(call.catalogEnv.isProjectTrusted()).toBe(true);
    expect(provider.subagentTool).toEqual({ __tag: "subagentTool" });
  });

  it("does not call createSubagentTool when subagent is disabled (regression)", async () => {
    subagentEnabled = false;
    const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
    provider.postEvent = vi.fn();
    await provider._doEnsureSession();

    expect(subagentToolCalls).toHaveLength(0);
    expect(provider.subagentTool).toBeUndefined();
  });

  it("reflects an untrusted hoisted value in catalogEnv.isProjectTrusted()", async () => {
    subagentEnabled = true;
    trustedForSubagent = false;
    const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
    provider.postEvent = vi.fn();
    await provider._doEnsureSession();

    expect(
      subagentToolCalls,
      "zero calls means buildSubagentTool threw before this point; the usual cause is the pi-subagent mock factory omitting an export the real chat panel imports",
    ).toHaveLength(1);
    expect(subagentToolCalls[0]!.catalogEnv.isProjectTrusted()).toBe(false);
  });
});

describe("untrusted workspace notice with the trust gate off", () => {
  it("warns when a saved untrust withholds project resources", async () => {
    const vscode = await import("vscode");
    const warn = vi.mocked(vscode.window.showWarningMessage);
    warn.mockClear();
    warn.mockResolvedValueOnce(undefined);
    trustGateEnabled = false;
    trustedForSubagent = false;
    storedProjectTrust = false;
    gatedProjectResources = true;
    const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());

    provider.maybeWarnUntrustedProject("/ws");

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain("not trusted");
  });

  it("stays silent when the workspace is trusted", async () => {
    const vscode = await import("vscode");
    const warn = vi.mocked(vscode.window.showWarningMessage);
    warn.mockClear();
    trustGateEnabled = false;
    trustedForSubagent = true;
    gatedProjectResources = true;
    const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());

    provider.maybeWarnUntrustedProject("/ws");

    expect(warn).not.toHaveBeenCalled();
  });
});

describe("child session profile errors are announced once", () => {
  it("announces an unchanged invalid setting on the first resolution only", async () => {
    configOverrides["childSession.model.proProvider"] = "anthropic";
    const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());

    provider.resolveChildSessionProfiles();
    provider.resolveChildSessionProfiles();

    expect(
      shownErrors,
      "the subagent tool and skill-fork each resolve within one services build; announcing per consumer would show the same mistake twice",
    ).toHaveLength(1);
  });

  it("announces again after the setting is fixed and broken a second time", async () => {
    configOverrides["childSession.model.proProvider"] = "anthropic";
    const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());

    provider.resolveChildSessionProfiles();
    configOverrides["childSession.model.proModel"] = "claude-sonnet-5";
    provider.resolveChildSessionProfiles();
    delete configOverrides["childSession.model.proModel"];
    provider.resolveChildSessionProfiles();

    expect(shownErrors, "suppressing a repeat must not suppress a genuine recurrence").toHaveLength(
      2,
    );
  });

  it("resolves profiles even when the subagent tool is disabled", async () => {
    subagentEnabled = false;
    configOverrides["childSession.model.ultraProvider"] = "anthropic";
    configOverrides["childSession.model.ultraModel"] = "claude-sonnet-5";
    const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());

    const { profiles, ok } = provider.resolveChildSessionProfiles();

    expect(ok).toBe(true);
    expect(
      Object.keys(profiles),
      "skill-fork consumes these on its own toggle, so resolution must not depend on pi.subagent.enabled",
    ).toEqual(["ultra"]);
  });
});

describe("startup repaint after the first session is created", () => {
  function makeInitialSession(): any {
    return {
      sessionId: "session-I",
      prompt: vi.fn().mockResolvedValue(undefined),
      messages: [],
      isStreaming: false,
      model: undefined,
      sessionName: undefined,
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

  function attachFace(
    provider: any,
    opts: { id: string; kind: "sidebar" | "editor"; sessionId?: string },
  ): ReturnType<typeof vi.fn> {
    const postMessage = vi.fn();
    const surface: any = {
      id: opts.id,
      host: { webview: { postMessage } },
      subscriptions: [],
      initSeen: false,
      kind: opts.kind,
    };
    if (opts.kind === "editor") {
      surface.sessionId = opts.sessionId;
      surface.panelActive = true;
      provider.editorSurfaceBySession.set(opts.sessionId, opts.id);
    } else {
      provider.sidebarSurfaceId = opts.id;
    }
    provider.surfaces.set(opts.id, surface);
    return postMessage;
  }

  function posted(postMessage: ReturnType<typeof vi.fn>, kind: string): any[] {
    return postMessage.mock.calls.map((call: any[]) => call[0]).filter((m: any) => m.kind === kind);
  }

  it("Q5: the repaint after the first session starts does not paint the face showing another session", async () => {
    const originalCreate = (SessionManager as any).create;
    (SessionManager as any).create = vi.fn(() => ({}));
    try {
      const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
      provider.sessionCwd = "";
      provider.createMainSession = vi.fn(async () => ({ session: makeInitialSession() }));
      provider.sessionTabRegistry.restoreTabsOrInit = vi.fn(async () => {});
      provider.pushCommandListForActive = vi.fn();
      provider.pushUiConfig = vi.fn();
      provider.projectSelector.loadProjectIndex = vi.fn(async () => {});
      provider.projectSelector.pushProjectList = vi.fn();
      const sidebar = attachFace(provider, { id: "surface-sidebar", kind: "sidebar" });
      const editor = attachFace(provider, {
        id: "surface-editor-P",
        kind: "editor",
        sessionId: "session-F",
      });
      provider.lastActiveSurfaceId = "surface-editor-P";

      await provider._doEnsureSession();

      const faults = [...posted(sidebar, "fault"), ...posted(editor, "fault")].map((m) => m.error);
      expect(faults, "the startup path must not fault before the repaint").toEqual([]);
      expect(provider.sessionTabRegistry.activeSessionId).toBe("session-I");
      const snapshots = [...posted(sidebar, "snapshot"), ...posted(editor, "snapshot")];
      expect(snapshots, "the startup path must repaint some face").not.toHaveLength(0);
      expect
        .soft(
          posted(editor, "snapshot").map((m) => m.data?.sessionId),
          "the face showing F receives no snapshot of the initial session",
        )
        .toEqual([]);
      expect
        .soft(posted(editor, "history"), "the face showing F receives no history")
        .toHaveLength(0);
      expect
        .soft(
          posted(sidebar, "snapshot")
            .map((m) => m.data?.sessionId)
            .at(-1),
          "the sidebar shows the initial session",
        )
        .toBe("session-I");
    } finally {
      (SessionManager as any).create = originalCreate;
    }
  });
});
