import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";

let configValues: Record<string, unknown> = {};
const subagentToolFactory = vi.hoisted(() => vi.fn((..._args: unknown[]) => ({})));
const skillForkFactory = vi.hoisted(() =>
  vi.fn((..._args: unknown[]) => () => ({})),
);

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
    getConfiguration: (section?: string) => ({
      get: (key: string) =>
        section === undefined ? configValues[key] : configValues[`${section}.${key}`],
    }),
    workspaceFolders: [],
  },
  Uri: {
    file: (p: string) => ({ fsPath: p }),
    joinPath: (...parts: Array<{ fsPath?: string } | string>) => ({
      fsPath: parts
        .map((part) => (typeof part === "string" ? part : (part.fsPath ?? "")))
        .join("/"),
    }),
  },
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
  createSubagentTool: subagentToolFactory,
  discoverAgents: async () => [],
}));
vi.mock("@gigamori/pi-todolist", () => ({
  buildTodolistProgress: () => ({}),
  getTodolistState: () => undefined,
  restoreActiveTodolist: () => {},
  setTodolistStateChangeCallback: () => {},
  cleanupTodolistSession: () => {},
}));
vi.mock("@gigamori/pi-role-mode", () => ({ createRoleModeExtension: () => () => {} }));
vi.mock("@gigamori/pi-skill-fork", () => ({ createSkillForkExtension: skillForkFactory }));
vi.mock("@gigamori/pi-taskflow", () => ({ createTaskflowExtension: () => () => {} }));
vi.mock("@gigamori/pi-claude-agent-sdk", () => ({
  createPiClaudeAgentExtension: () => () => {},
  DEFAULT_CLAUDE_ENTRYPOINT: "my-ps10",
  parseClaudeEntrypoint: (value: unknown) =>
    typeof value === "string" ? value.trim() || undefined : undefined,
}));
vi.mock("./project-trust.ts", () => ({ getProjectTrust: () => true }));

const vscode = await import("vscode");
const { snapshotExtensionToggles } = await import("./extensions/index.ts");
const { ChatPanelProvider } = await import("./chat-panel-provider.ts");
const { registerClaudeAgentSdkHost } = await import("./claude-agent-sdk/source.ts");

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

function makeProviderWithSession(session: unknown): any {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  const activeEntry = { session, uiCache: {} };
  provider.sessionTabRegistry = {
    activeEntry,
    activeSessionId: "s1",
    sessionRegistry: new Map([["s1", activeEntry]]),
    syncTabName: () => {},
  };
  return provider;
}

function makeSession(flags: { isStreaming?: boolean; isCompacting?: boolean }) {
  return {
    isStreaming: flags.isStreaming ?? false,
    isCompacting: flags.isCompacting ?? false,
    reload: vi.fn(async () => {}),
    model: undefined,
    thinkingLevel: "off",
    getAvailableThinkingLevels: () => [],
    sessionId: "s1",
    sessionName: undefined,
    messages: [],
  };
}

const warned = () => vi.mocked(vscode.window.showWarningMessage).mock.calls.map((c) => c[0]);

describe("reloadSession streaming guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configValues = {};
  });

  const registerSdkHost = () => {
    const reloaded = vi.fn();
    registerClaudeAgentSdkHost({ source: { version: "1.2.3", load: vi.fn() }, reloaded });
    return reloaded;
  };
  afterEach(() => {
    registerClaudeAgentSdkHost(undefined);
  });

  it("tells the Claude Agent SDK manager once on a plain /reload", async () => {
    const reloaded = registerSdkHost();
    await makeProviderWithSession(makeSession({})).reloadSession();

    expect(reloaded).toHaveBeenCalledTimes(1);
  });

  it("tells the Claude Agent SDK manager once on a /reload that rebuilds the services", async () => {
    const reloaded = registerSdkHost();
    const session = makeSession({});
    const provider = makeProviderWithSession(session);
    provider.sessionOwners.set(session, { toggleSnapshot: snapshotExtensionToggles() });
    configValues = { "pi.skillFork.enabled": true };
    provider.rebuildSessionServices = vi.fn(async () => {});
    provider.regenerateOutdatedSessions = vi.fn(async () => ({
      regenerated: new Map(),
      deferred: false,
    }));

    await provider.reloadSession();

    expect(provider.rebuildSessionServices).toHaveBeenCalledTimes(1);
    expect(reloaded).toHaveBeenCalledTimes(1);
  });

  it.each([{ isStreaming: true }, { isCompacting: true }])(
    "does not tell the Claude Agent SDK manager of a reload that is refused (%j)",
    async (flags) => {
      const reloaded = registerSdkHost();
      await makeProviderWithSession(makeSession(flags)).reloadSession();

      expect(reloaded).not.toHaveBeenCalled();
    },
  );

  it("never tells the Claude Agent SDK manager from a shared host", async () => {
    const reloaded = registerSdkHost();
    const provider = makeProviderWithSession(makeSession({}));
    provider.sharedHost = {};

    await provider.reloadSession();

    expect(reloaded).not.toHaveBeenCalled();
  });

  it("refuses to reload while the session is streaming", async () => {
    const session = makeSession({ isStreaming: true });
    await makeProviderWithSession(session).reloadSession();

    expect(session.reload).not.toHaveBeenCalled();
    expect(warned()).toEqual(["Wait for the current response to finish before reloading."]);
  });

  it("refuses to reload while the session is compacting", async () => {
    const session = makeSession({ isCompacting: true });
    await makeProviderWithSession(session).reloadSession();

    expect(session.reload).not.toHaveBeenCalled();
    expect(warned()).toEqual(["Wait for compaction to finish before reloading."]);
  });

  it("empties the services cache of the subagent tool an open session holds on a plain /reload", async () => {
    configValues = { "pi.subagent.enabled": true };
    const provider = makeProviderWithSession(makeSession({}));
    provider.buildSubagentTool("cwd", true);
    const held = subagentToolFactory.mock.calls[0]![2] as Map<string, unknown>;
    held.set("bundle built before the reload", {});

    await provider.reloadSession();

    expect(held.size).toBe(0);
    expect(subagentToolFactory.mock.calls.at(-1)![2]).toBe(held);
  });

  it("keeps the subagent services cache when the reload is refused while streaming", async () => {
    configValues = { "pi.subagent.enabled": true };
    const provider = makeProviderWithSession(makeSession({ isStreaming: true }));
    provider.buildSubagentTool("cwd", true);
    const held = subagentToolFactory.mock.calls[0]![2] as Map<string, unknown>;
    held.set("bundle of the running turn", {});

    await provider.reloadSession();

    expect(held.size).toBe(1);
  });

  it("reloads when the session is idle", async () => {
    const session = makeSession({});
    await makeProviderWithSession(session).reloadSession();

    expect(session.reload).toHaveBeenCalledTimes(1);
    expect(warned()).not.toContain("Wait for the current response to finish before reloading.");
    expect(warned()).not.toContain("Wait for compaction to finish before reloading.");
    expect(vi.mocked(vscode.window.showErrorMessage)).not.toHaveBeenCalled();
    expect(vi.mocked(vscode.window.showInformationMessage)).toHaveBeenCalledWith(
      "Session reloaded",
    );
  });

  it("checks the access rules on a plain /reload, before it says the session reloaded", async () => {
    const provider = makeProviderWithSession(makeSession({}));
    const order: string[] = [];
    provider.refreshAccessRules = vi.fn(async () => {
      order.push("access rules");
    });
    vi.mocked(vscode.window.showInformationMessage).mockImplementation(((message: string) => {
      order.push(message);
      return Promise.resolve(undefined);
    }) as any);

    await provider.reloadSession();

    expect(order).toEqual(["access rules", "Session reloaded"]);
  });

  it("checks the access rules of a toggle /reload in the services rebuild only", async () => {
    const session = makeSession({});
    const provider = makeProviderWithSession(session);
    provider.sessionOwners.set(session, { toggleSnapshot: snapshotExtensionToggles() });
    configValues = { "pi.skillFork.enabled": true };
    provider.refreshAccessRules = vi.fn(async () => {});
    provider.rebuildSessionServices = vi.fn(async () => {});
    provider.regenerateOutdatedSessions = vi.fn(async () => ({
      regenerated: new Map(),
      deferred: false,
    }));

    await provider.reloadSession();

    expect(provider.rebuildSessionServices).toHaveBeenCalledTimes(1);
    expect(provider.refreshAccessRules).not.toHaveBeenCalled();
  });

  it("does not check the access rules when the reload is refused while streaming", async () => {
    const provider = makeProviderWithSession(makeSession({ isStreaming: true }));
    provider.refreshAccessRules = vi.fn(async () => {});

    await provider.reloadSession();

    expect(provider.refreshAccessRules).not.toHaveBeenCalled();
  });

  it("pushes the reloaded command catalog addressed to the active session, not whatever face last had focus", async () => {
    const session = makeSession({});
    const provider = makeProviderWithSession(session);
    const pushCommandListSpy = vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});

    await provider.reloadSession();

    expect(pushCommandListSpy).toHaveBeenCalledWith(
      { to: "sessionIfShown", sessionId: "s1" },
      "s1",
    );
  });

  it("rebuilds services when a single subagent model key changes (Method B, no direct buildSubagentTool)", async () => {
    const session = makeSession({});
    const provider = makeProviderWithSession(session);
    configValues = {
      "pi.childSession.model.ultraProvider": "",
      "pi.childSession.model.ultraModel": "reviewer",
      "pi.childSession.model.ultraThinking": "high",
    };
    provider.sessionOwners.set(session, { toggleSnapshot: snapshotExtensionToggles() });
    configValues = {
      "pi.childSession.model.ultraProvider": "provider-x",
      "pi.childSession.model.ultraModel": "reviewer",
      "pi.childSession.model.ultraThinking": "high",
    };
    provider.rebuildSessionServices = vi.fn(async () => {});
    provider.regenerateOutdatedSessions = vi.fn(async () => ({
      regenerated: new Map(),
      deferred: false,
    }));
    provider.buildSubagentTool = vi.fn(() => ({ __tag: "subagentTool" }));

    await provider.reloadSession();

    expect(provider.rebuildSessionServices).toHaveBeenCalledTimes(1);
    expect(provider.regenerateOutdatedSessions).toHaveBeenCalledTimes(1);
    expect(provider.regenerateOutdatedSessions).toHaveBeenCalledWith("s1", expect.any(String));
    expect(
      provider.buildSubagentTool,
      "only one child-session key changed, which takes the incremental rebuild path instead of the direct subagent-tool path",
    ).not.toHaveBeenCalled();
  });

  it("rebuilds on a changed stop grace but not again when unchanged", async () => {
    const session = makeSession({});
    const provider = makeProviderWithSession(session);
    configValues = { "pi.childSession.stopGraceSeconds": 30 };
    provider.sessionOwners.set(session, { toggleSnapshot: snapshotExtensionToggles() });
    configValues = { "pi.childSession.stopGraceSeconds": 2.5 };
    provider.rebuildSessionServices = vi.fn(async () => {});
    provider.regenerateOutdatedSessions = vi.fn(async () => {
      provider.sessionOwners.set(session, { toggleSnapshot: snapshotExtensionToggles() });
      return { regenerated: new Map(), deferred: false };
    });
    provider.buildSubagentTool = vi.fn(() => undefined);

    await provider.reloadSession();
    await provider.reloadSession();

    expect(provider.rebuildSessionServices).toHaveBeenCalledTimes(1);
    expect(provider.regenerateOutdatedSessions).toHaveBeenCalledTimes(1);
    expect(provider.buildSubagentTool).toHaveBeenCalledTimes(1);
  });

  it("sends every face its ui_config again when a toggle /reload applies, and not on a plain /reload", async () => {
    const session = makeSession({});
    const provider = makeProviderWithSession(session);
    configValues = { "pi.taskflow.enabled": true };
    provider.sessionOwners.set(session, { toggleSnapshot: snapshotExtensionToggles() });
    provider.rebuildSessionServices = vi.fn(async () => {});
    provider.regenerateOutdatedSessions = vi.fn(async () => {
      provider.sessionOwners.set(session, { toggleSnapshot: snapshotExtensionToggles() });
      return { regenerated: new Map(), deferred: false };
    });
    provider.buildSubagentTool = vi.fn(() => undefined);
    const pushUiConfigSpy = vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});

    configValues = { "pi.taskflow.enabled": false };
    await provider.reloadSession();
    expect(pushUiConfigSpy).toHaveBeenCalledWith({ to: "allSurfaces" });

    pushUiConfigSpy.mockClear();
    await provider.reloadSession();
    expect(pushUiConfigSpy).not.toHaveBeenCalled();
  });

  it("sends every face its ui_config again when a plain /reload picks up a changed markdown.showLinkUrls, and not when it is unchanged", async () => {
    let showLinkUrls = false;
    const session = makeSession({});
    session.reload = vi.fn(async () => {
      showLinkUrls = true;
    });
    const provider = makeProviderWithSession(session);
    provider.settingsManager = { getShowLinkUrls: () => showLinkUrls };
    provider.buildSubagentTool = vi.fn(() => undefined);
    const pushUiConfigSpy = vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});

    await provider.reloadSession();
    expect(session.reload).toHaveBeenCalledTimes(1);
    expect(pushUiConfigSpy).toHaveBeenCalledWith({ to: "allSurfaces" });

    pushUiConfigSpy.mockClear();
    await provider.reloadSession();
    expect(pushUiConfigSpy).not.toHaveBeenCalled();
  });

  it("runs a toggle /reload and a trust change one after the other, not interleaved across their awaits", async () => {
    const session = makeSession({});
    const provider = makeProviderWithSession(session);
    provider.sessionOwners.set(session, { toggleSnapshot: snapshotExtensionToggles() });
    configValues = { "pi.skillFork.enabled": true };
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let rebuilds = 0;
    provider.rebuildSessionServices = vi.fn(async () => {
      const n = ++rebuilds;
      order.push(`start:${n}`);
      if (n === 1) await held;
      order.push(`end:${n}`);
    });

    const reload = provider.reloadSession();
    const trust = provider.applyTrustChangeOrDefer("Trust applied");
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(order).toEqual(["start:1"]);
    release();
    await Promise.all([reload, trust]);
    expect(order).toEqual(["start:1", "end:1", "start:2", "end:2"]);
  });

  it("injects validated grace into both consumers, including child skill-fork", () => {
    configValues = {
      "pi.subagent.enabled": true,
      "pi.skillFork.enabled": true,
      "pi.childSession.stopGraceSeconds": 2.5,
    };
    const provider = makeProviderWithSession(makeSession({}));
    provider.buildSubagentTool("cwd", true);
    provider.buildMainExtensionFactories(true);

    const subagentOptions = subagentToolFactory.mock.calls[0]![0] as {
      stopGraceSeconds: number;
    };
    expect(subagentOptions.stopGraceSeconds).toBe(2.5);
    expect(skillForkFactory.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(
      skillForkFactory.mock.calls.every(
        (call) => (call[0] as { stopGraceSeconds: number }).stopGraceSeconds === 2.5,
      ),
    ).toBe(true);
  });

  it("warns once per invalid value across both consumers, then resets after a valid read", () => {
    configValues = {
      "pi.subagent.enabled": true,
      "pi.skillFork.enabled": true,
      "pi.childSession.stopGraceSeconds": 0,
    };
    const provider = makeProviderWithSession(makeSession({}));
    provider.buildSubagentTool("cwd", true);
    provider.buildMainExtensionFactories(true);
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalledTimes(1);
    expect(
      (subagentToolFactory.mock.calls[0]![0] as { stopGraceSeconds: number }).stopGraceSeconds,
    ).toBe(30);
    expect(
      (skillForkFactory.mock.calls.at(-1)![0] as { stopGraceSeconds: number }).stopGraceSeconds,
    ).toBe(30);

    configValues["pi.childSession.stopGraceSeconds"] = -1;
    provider.buildMainExtensionFactories(true);
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalledTimes(2);
    configValues["pi.childSession.stopGraceSeconds"] = 3;
    provider.buildMainExtensionFactories(true);
    configValues["pi.childSession.stopGraceSeconds"] = -1;
    provider.buildMainExtensionFactories(true);
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalledTimes(3);
  });

  it("injects grace into skill-fork even with subagent disabled", () => {
    configValues = {
      "pi.subagent.enabled": false,
      "pi.skillFork.enabled": true,
      "pi.childSession.stopGraceSeconds": 4,
    };
    const provider = makeProviderWithSession(makeSession({}));
    provider.buildMainExtensionFactories(true);
    expect(subagentToolFactory).not.toHaveBeenCalled();
    expect(
      (skillForkFactory.mock.calls[0]![0] as { stopGraceSeconds: number }).stopGraceSeconds,
    ).toBe(4);
  });

  it("is a no-op with no active session", async () => {
    const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
    provider.sessionTabRegistry = { activeEntry: undefined };

    await expect(provider.reloadSession()).resolves.toBeUndefined();
    expect(warned()).toEqual([]);
  });
});

describe("applyTrustChangeOrDefer command catalog refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configValues = {};
  });

  it("pushes the refreshed command catalog addressed to the active session", async () => {
    const session = makeSession({});
    const provider = makeProviderWithSession(session);
    provider.rebuildSessionServices = vi.fn(async () => {});
    provider.regenerateOutdatedSessions = vi.fn(async () => ({
      regenerated: new Map(),
      deferred: false,
    }));
    const pushCommandListSpy = vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});

    await provider.applyTrustChangeOrDefer("Trust applied");

    expect(pushCommandListSpy).toHaveBeenCalledWith(
      { to: "sessionIfShown", sessionId: "s1" },
      "s1",
    );
  });
});

describe("pushCommandListForActive", () => {
  it("falls back to the no-argument push when no session is active", () => {
    const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
    provider.sessionTabRegistry = { activeEntry: undefined, activeSessionId: undefined };
    const pushCommandListSpy = vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});

    provider.pushCommandListForActive();

    expect(pushCommandListSpy).toHaveBeenCalledWith();
  });
});
