import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type ExtensionAPI,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";

const config = vi.hoisted(() => new Map<string, unknown>());
const realUi = vi.hoisted(() => ({ on: false }));

vi.mock("./extension-ui-context.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./extension-ui-context.ts")>();
  return {
    createExtensionUIContext: (bridge: any) =>
      realUi.on
        ? actual.createExtensionUIContext(bridge)
        : { dispose: () => {}, dismissOverlaysOn: () => {} },
    createStubTheme: () => ({}),
  };
});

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
    getConfiguration: () => ({ get: (key: string) => config.get(key), inspect: () => undefined }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@gigamori/pi-subagent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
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

const vscode = await import("vscode");
const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

interface Instance {
  pi: ExtensionAPI;
  shutdowns: { reason: string }[];
}

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;
let instances: Instance[];
let sessionState: Map<string, number>;
let starts: number;
let timeline: string[];
let customOutcomes: string[];

beforeEach(() => {
  realUi.on = false;
  customOutcomes = [];
  root = mkdtempSync(join(tmpdir(), "session-isolation-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({
    provider: "faux",
    models: [
      { id: "faux-1", name: "Faux Model" },
      { id: "faux-2", reasoning: true },
    ],
  });
  config.clear();
  instances = [];
  sessionState = new Map();
  starts = 0;
  timeline = [];
  (vscode.workspace as any).workspaceFolders = [];
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const probe: ExtensionFactory = (pi) => {
  const instance: Instance = { pi, shutdowns: [] };
  const index = instances.push(instance) - 1;
  timeline.push(`build:${index}`);
  pi.on("session_start", (_event, ctx) => {
    timeline.push(`start:${index}`);
    sessionState.set(ctx.sessionManager.getSessionId(), ++starts);
  });
  pi.on("session_shutdown", (event, ctx) => {
    timeline.push(`shutdown:${index}`);
    instance.shutdowns.push({ reason: event.reason });
    sessionState.delete(ctx.sessionManager.getSessionId());
  });
  pi.registerCommand("probe-custom", {
    description: "await a custom overlay",
    handler: async (_args, ctx) => {
      const result = await ctx.ui.custom(() => ({
        render: () => ["probe overlay"],
        invalidate: () => {},
        dispose: () => {},
      }));
      customOutcomes.push(result === undefined ? "dismissed" : "answered");
    },
  });
  pi.registerCommand("probe-reload", {
    description: "reload the session of this instance",
    handler: async (_args, ctx) => {
      await ctx.reload();
    },
  });
};

async function openProvider() {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.modelRuntime = runtime;
  provider.modelRegistry = {
    unregisterProvider: vi.fn(),
    getRegisteredNativeProvider: () => undefined,
    getAvailable: async () => [...faux.models],
  };
  provider.settingsManager = SettingsManager.create(cwd, agentDir);
  provider.sessionCwd = cwd;
  provider.servicesConfig = {
    cwd,
    projectTrusted: false,
    settingsManager: provider.settingsManager,
    modelRuntime: runtime,
    generation: 0,
  };
  provider.buildMainExtensionFactories = () => [probe];
  provider.resolveInheritedChildEntries = async () => {};
  provider.buildSubagentTool = () => undefined;
  provider.pushState = () => {};
  provider.pushMessages = () => {};
  provider.pushCommandList = () => {};
  provider.pushCommandListForActive = () => {};
  provider.checkpointManager = {
    updateGitBranch: vi.fn(),
    loadCheckpoints: vi.fn(),
    validateCheckpoints: vi.fn(),
    rebuildToolCheckpointMapFromHistory: vi.fn(),
    pushToolCheckpointMap: vi.fn(),
    isCheckpointEnabled: () => false,
    getCheckpoints: () => [],
  };
  await provider.rebuildSessionServices();
  return provider;
}

async function settleBinds(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

async function openTab(
  provider: any,
  setup?: (sessionManager: SessionManager) => Promise<void>,
): Promise<{ session: AgentSession; instance: Instance }> {
  await provider.newSession(setup ? { setup } : undefined);
  await settleBinds();
  return { session: provider.sessionTabRegistry.activeEntry.session, instance: instances.at(-1)! };
}

async function persisted(sessionManager: SessionManager): Promise<void> {
  sessionManager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
  sessionManager.appendMessage(fauxAssistantMessage("answer"));
}

function customEntries(session: AgentSession, type: string): unknown[] {
  return session.sessionManager
    .getEntries()
    .filter(
      (entry: any) =>
        (entry.type === "custom" || entry.type === "custom_message") && entry.customType === type,
    );
}

describe("main tabs each run their extensions on services of their own", () => {
  it("a tab's captured pi writes appendEntry and sendMessage to that tab's session only, and setActiveTools changes that tab only", async () => {
    const provider = await openProvider();
    const a = await openTab(provider);
    const b = await openTab(provider);
    const toolsOfB = b.session.getActiveToolNames();
    const kept = a.session.getActiveToolNames().slice(0, 1);
    expect(kept).toHaveLength(1);

    a.instance.pi.appendEntry("probe-entry", { from: "a" });
    a.instance.pi.sendMessage({ customType: "probe-message", content: "from a", display: false });
    a.instance.pi.setActiveTools(kept);
    await settleBinds();

    expect(customEntries(a.session, "probe-entry")).toHaveLength(1);
    expect(customEntries(a.session, "probe-message")).toHaveLength(1);
    expect(customEntries(b.session, "probe-entry")).toHaveLength(0);
    expect(customEntries(b.session, "probe-message")).toHaveLength(0);
    expect(a.session.getActiveToolNames()).toEqual(kept);
    expect(b.session.getActiveToolNames()).toEqual(toolsOfB);
  });

  it("a plain /reload of one tab leaves the other tab's captured pi usable and sends it no session_shutdown", async () => {
    const provider = await openProvider();
    const a = await openTab(provider);
    const b = await openTab(provider);
    expect(provider.sessionTabRegistry.activeSessionId).toBe(b.session.sessionId);

    await provider.reloadSession();

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(() => a.instance.pi.getActiveTools()).not.toThrow();
    expect(a.instance.shutdowns).toEqual([]);
    expect(b.instance.shutdowns).toEqual([{ reason: "reload" }]);
  });

  it("a toggle /reload regenerates the active tab and every idle background tab built on the old toggles: each old instance gets one session_shutdown before its new session starts, and the state kept by sessionId survives in both", async () => {
    const provider = await openProvider();
    const a = await openTab(provider, persisted);
    const b = await openTab(provider, persisted);
    const reloaded = instances.length;
    config.set("skillFork.enabled", true);

    await provider.reloadSession();
    await settleBinds();

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    const registry = provider.sessionTabRegistry.sessionRegistry;
    expect(provider.sessionTabRegistry.activeSessionId).toBe(b.session.sessionId);
    const oldOfB = b.instance;
    const newOfB = reloaded;
    const newOfA = reloaded + 1;
    expect(instances).toHaveLength(reloaded + 2);
    for (const [tab, old, replacement] of [
      [b, oldOfB, newOfB],
      [a, a.instance, newOfA],
    ] as const) {
      const regenerated = registry.get(tab.session.sessionId)?.session;
      expect(regenerated).toBeDefined();
      expect(regenerated).not.toBe(tab.session);
      expect(old.shutdowns).toEqual([{ reason: "reload" }]);
      expect(() => old.pi.getActiveTools()).toThrow();
      const index = instances.indexOf(old);
      expect(timeline.indexOf(`shutdown:${index}`)).toBeGreaterThanOrEqual(0);
      expect(timeline.indexOf(`shutdown:${index}`)).toBeLessThan(
        timeline.indexOf(`build:${replacement}`),
      );
      expect(timeline.indexOf(`build:${replacement}`)).toBeLessThan(
        timeline.indexOf(`start:${replacement}`),
      );
      expect(instances[replacement]!.shutdowns).toEqual([]);
      expect(sessionState.has(tab.session.sessionId)).toBe(true);
    }
  });

  it("a toggle /reload leaves a busy background tab as it is, says so, and regenerates it once its run has settled", async () => {
    const provider = await openProvider();
    const a = await openTab(provider, persisted);
    const b = await openTab(provider, persisted);
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    faux.setResponses([
      async () => {
        await held;
        return fauxAssistantMessage("late answer");
      },
    ]);
    await a.session.setModel(faux.getModel());
    const run = provider.promptTracked(a.session, "hello again");
    await vi.waitFor(() => expect(a.session.isStreaming).toBe(true));
    config.set("skillFork.enabled", true);

    await provider.reloadSession();
    await settleBinds();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      "Extension toggle changed — a tab that is still busy applies it when its response finishes.",
    );
    const registry = provider.sessionTabRegistry.sessionRegistry;
    expect(registry.get(b.session.sessionId)?.session).not.toBe(b.session);
    expect(registry.get(a.session.sessionId)?.session).toBe(a.session);
    expect(a.instance.shutdowns).toEqual([]);

    finish();
    await run;

    await vi.waitFor(() => expect(registry.get(a.session.sessionId)?.session).not.toBe(a.session));
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(a.instance.shutdowns).toEqual([{ reason: "reload" }]);
    expect(sessionState.has(a.session.sessionId)).toBe(true);
    const regenerated = registry.get(a.session.sessionId)!.session;
    expect(JSON.stringify(regenerated.messages.at(-1))).toContain("late answer");
    expect(provider.sessionTabRegistry.activeSessionId).toBe(b.session.sessionId);
  });
  it("a primary-root switch regenerates the idle tab on the new cwd at once, and the busy tab, left on its old cwd and announced, once its run has settled", async () => {
    const provider = await openProvider();
    const other = join(root, "other");
    mkdirSync(other, { recursive: true });
    (vscode.workspace as any).workspaceFolders = [
      { uri: { fsPath: cwd }, name: "project" },
      { uri: { fsPath: other }, name: "other" },
    ];
    provider.pickPrimaryRoot = async () => other;
    provider.getGitRepoRoot = () => "/repo";
    const a = await openTab(provider, persisted);
    const b = await openTab(provider, persisted);
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    faux.setResponses([
      async () => {
        await held;
        return fauxAssistantMessage("late answer");
      },
    ]);
    await a.session.setModel(faux.getModel());
    const run = provider.promptTracked(a.session, "hello again");
    await vi.waitFor(() => expect(a.session.isStreaming).toBe(true));

    await provider.switchPrimaryRoot();
    await settleBinds();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Switch Primary Root: now "other" — a tab that is still busy moves to it when its response finishes.',
    );
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalledWith(
      'Switch Primary Root: now "other".',
    );
    expect(provider.sessionCwd).toBe(other);
    const registry = provider.sessionTabRegistry.sessionRegistry;
    const newOfB = registry.get(b.session.sessionId)?.session;
    expect(newOfB).not.toBe(b.session);
    expect(newOfB.sessionManager.getCwd()).toBe(other);
    expect(b.instance.shutdowns).toEqual([{ reason: "reload" }]);
    expect(registry.get(a.session.sessionId)?.session).toBe(a.session);
    expect(a.session.sessionManager.getCwd()).toBe(cwd);
    expect(a.instance.shutdowns).toEqual([]);

    finish();
    await run;

    await vi.waitFor(() => expect(registry.get(a.session.sessionId)?.session).not.toBe(a.session));
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(a.instance.shutdowns).toEqual([{ reason: "reload" }]);
    expect(sessionState.has(a.session.sessionId)).toBe(true);
    const newOfA = registry.get(a.session.sessionId)!.session;
    expect(newOfA.sessionManager.getCwd()).toBe(other);
    expect(JSON.stringify(newOfA.messages.at(-1))).toContain("late answer");
    expect(provider.sessionTabRegistry.activeSessionId).toBe(b.session.sessionId);
  });

  it("a toggle /reload regenerates the tab it was run in even when the user switches to another tab while it runs", async () => {
    const provider = await openProvider();
    const a = await openTab(provider, persisted);
    config.set("skillFork.enabled", true);
    const b = await openTab(provider, persisted);
    const registry = provider.sessionTabRegistry;
    await registry.handleTabSwitch(a.session.sessionId, a.session.sessionFile);
    expect(registry.activeSessionId).toBe(a.session.sessionId);
    const rebuild = provider.rebuildSessionServices.bind(provider);
    provider.rebuildSessionServices = async () => {
      await registry.handleTabSwitch(b.session.sessionId, b.session.sessionFile);
      return rebuild();
    };

    await provider.reloadSession();
    await settleBinds();

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(registry.activeSessionId).toBe(b.session.sessionId);
    expect(registry.sessionRegistry.get(a.session.sessionId)?.session).not.toBe(a.session);
    expect(registry.sessionRegistry.get(b.session.sessionId)?.session).toBe(b.session);
    expect(b.instance.shutdowns).toEqual([]);
    expect(() => b.instance.pi.getActiveTools()).not.toThrow();
  });

  it("ctx.reload() from an extension of a background tab reloads that tab, not the active one", async () => {
    const provider = await openProvider();
    const a = await openTab(provider);
    const b = await openTab(provider);
    expect(provider.sessionTabRegistry.activeSessionId).toBe(b.session.sessionId);

    await provider.promptTracked(a.session, "/probe-reload");
    await settleBinds();

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(a.instance.shutdowns).toEqual([{ reason: "reload" }]);
    expect(b.instance.shutdowns).toEqual([]);
    expect(() => b.instance.pi.getActiveTools()).not.toThrow();
  });
  it("a new tab opened while a toggle /reload is regenerating is created after the regeneration, and both finish", async () => {
    const provider = await openProvider();
    const a = await openTab(provider, persisted);
    config.set("skillFork.enabled", true);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached!: () => void;
    const rebuilding = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const rebuild = provider.rebuildSessionServices.bind(provider);
    provider.rebuildSessionServices = async () => {
      reached();
      await gate;
      return rebuild();
    };
    const built = instances.length;

    const reloading = provider.reloadSession();
    await rebuilding;
    const opening = provider.newSession();
    await settleBinds();

    expect(instances).toHaveLength(built);
    release();
    await Promise.all([reloading, opening]);
    await settleBinds();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(instances).toHaveLength(built + 2);
    expect(a.instance.shutdowns).toEqual([{ reason: "reload" }]);
    expect(timeline.indexOf(`start:${built}`)).toBeGreaterThanOrEqual(0);
    expect(timeline.indexOf(`build:${built}`)).toBeLessThan(timeline.indexOf(`build:${built + 1}`));
    const registry = provider.sessionTabRegistry;
    expect(registry.sessionRegistry.get(a.session.sessionId)?.session).not.toBe(a.session);
    expect(registry.activeSessionId).not.toBe(a.session.sessionId);
    expect(instances[built + 1]!.shutdowns).toEqual([]);
    expect(() => instances[built + 1]!.pi.getActiveTools()).not.toThrow();
  });

  it("a toggle /reload whose new session cannot be created keeps the old session in its tab with its extensions started again, and closing that tab later shuts them down", async () => {
    const provider = await openProvider();
    const b = await openTab(provider, persisted);
    const sessionId = b.session.sessionId;
    const createMainSession = provider.createMainSession.bind(provider);
    let calls = 0;
    provider.createMainSession = (...args: unknown[]) =>
      ++calls === 1 ? Promise.reject(new Error("build failed")) : createMainSession(...args);
    config.set("skillFork.enabled", true);

    await provider.reloadSession();
    await settleBinds();

    expect(vscode.window.showErrorMessage).toHaveBeenCalled();
    expect(provider.sessionTabRegistry.activeEntry.session).toBe(b.session);
    expect(b.instance.shutdowns).toEqual([{ reason: "reload" }, { reason: "reload" }]);
    const revived = instances.at(-1)!;
    expect(revived).not.toBe(b.instance);
    expect(() => revived.pi.getActiveTools()).not.toThrow();
    expect(sessionState.has(sessionId)).toBe(true);

    await provider.sessionTabRegistry.teardownTab(sessionId);

    await vi.waitFor(() => expect(revived.shutdowns).toEqual([{ reason: "quit" }]));
    expect(sessionState.has(sessionId)).toBe(false);
  });

  it("closing a tab sends its extensions one session_shutdown with reason quit and disposes its session, leaving the other tab usable", async () => {
    const provider = await openProvider();
    const a = await openTab(provider);
    const b = await openTab(provider);

    await provider.sessionTabRegistry.teardownTab(a.session.sessionId);

    await vi.waitFor(() => expect(a.instance.shutdowns).toEqual([{ reason: "quit" }]));
    await vi.waitFor(() => expect(() => a.instance.pi.getActiveTools()).toThrow());
    expect(sessionState.has(a.session.sessionId)).toBe(false);
    expect(() => b.instance.pi.getActiveTools()).not.toThrow();
    expect(b.instance.shutdowns).toEqual([]);
  });

  it("closing every session while a new tab is being created waits for the creation and closes the new session with reason quit", async () => {
    const provider = await openProvider();
    const a = await openTab(provider);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const create = provider.createSessionFromServices.bind(provider);
    provider.createSessionFromServices = async (opts: unknown) => {
      await gate;
      return create(opts);
    };
    const built = instances.length;
    const opening = provider.newSession().then(
      () => "opened",
      (error: Error) => error.message,
    );
    await vi.waitFor(() => expect(instances).toHaveLength(built + 1));
    let closed = false;
    const closing = provider.closeAllSessions().then(() => {
      closed = true;
    });

    await settleBinds();
    expect(closed).toBe(false);
    release();
    await closing;

    expect(await opening).toBe("main sessions are being closed");
    expect(instances[built]!.shutdowns).toEqual([{ reason: "quit" }]);
    expect(() => instances[built]!.pi.getActiveTools()).toThrow();
    expect(a.instance.shutdowns).toEqual([{ reason: "quit" }]);
    expect(provider.sessionTabRegistry.sessionRegistry.size).toBe(0);
  });

  it("closing every session while a creation fails after its services were built waits for it and invalidates their extensions", async () => {
    const provider = await openProvider();
    await openTab(provider);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let built: any;
    provider.createSessionFromServices = async (opts: any) => {
      built = opts.services;
      await gate;
      throw new Error("create failed");
    };
    const opening = provider.newSession().then(
      () => "opened",
      (error: Error) => error.message,
    );
    await vi.waitFor(() => expect(built).toBeDefined());
    let closed = false;
    const closing = provider.closeAllSessions().then(() => {
      closed = true;
    });

    await settleBinds();
    expect(closed).toBe(false);
    release();
    await closing;

    expect(await opening).toBe("create failed");
    expect(() => built.resourceLoader.getExtensions().runtime.assertActive()).toThrow();
  });

  it("closing every session waits for a creation that never finishes only up to the bound", async () => {
    const provider = await openProvider();
    await openTab(provider);
    provider.sessionCreationWaitMs = 50;
    provider.createSessionFromServices = () => new Promise(() => {});
    const built = instances.length;
    void provider.newSession().catch(() => {});
    await vi.waitFor(() => expect(instances).toHaveLength(built + 1));
    const started = Date.now();

    await provider.closeAllSessions();

    const waited = Date.now() - started;
    expect(waited).toBeGreaterThanOrEqual(40);
    expect(waited).toBeLessThan(1000);
  });
});

describe("a regenerated tab that was never sent to keeps its model and thinking level", () => {
  const CHOSEN = "faux-2";

  beforeEach(() => {
    vi.mocked(vscode.window.showErrorMessage).mockClear();
  });

  async function chosenUnsentTab(provider: any) {
    const tab = await openTab(provider);
    await tab.session.setModel(faux.getModel(CHOSEN)!);
    tab.session.setThinkingLevel("high");
    expect(tab.session.model?.id).toBe(CHOSEN);
    expect(tab.session.thinkingLevel).toBe("high");
    expect(existsSync(tab.session.sessionManager.getSessionFile() ?? "")).toBe(false);
    return tab;
  }

  it("T7: a background tab shown again after the regeneration has the chosen model and thinking level", async () => {
    const provider = await openProvider();
    const a = await chosenUnsentTab(provider);
    const registry = provider.sessionTabRegistry;
    const tabId = registry.tabs.find((t: any) => t.sessionId === a.session.sessionId).tabId;
    await openTab(provider);
    config.set("skillFork.enabled", true);

    await provider.reloadSession();
    await settleBinds();

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    const regeneratedId = registry.tabs.find((t: any) => t.tabId === tabId).sessionId;
    expect(registry.sessionRegistry.get(regeneratedId)?.session).not.toBe(a.session);
    expect(registry.activeSessionId).not.toBe(regeneratedId);

    await registry.handleTabSwitch(regeneratedId, "");

    const shown = registry.activeEntry.session;
    expect(registry.activeSessionId).toBe(regeneratedId);
    expect(shown.model?.id).toBe(CHOSEN);
    expect(shown.thinkingLevel).toBe("high");
  });

  it("T8: the active tab keeps the chosen model and thinking level through the regeneration", async () => {
    const provider = await openProvider();
    const a = await chosenUnsentTab(provider);
    const registry = provider.sessionTabRegistry;
    config.set("skillFork.enabled", true);

    await provider.reloadSession();
    await settleBinds();

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    const shown = registry.activeEntry.session;
    expect(shown).not.toBe(a.session);
    expect(shown.model?.id).toBe(CHOSEN);
    expect(shown.thinkingLevel).toBe("high");
  });

  it("T9: a tab whose chosen model's provider is gone regenerates on the default model without failing", async () => {
    const provider = await openProvider();
    const gone = fauxProvider({ provider: "gone", models: [{ id: "gone-1", reasoning: true }] });
    provider.modelRuntime.registerNativeProvider(gone.provider);
    const a = await openTab(provider);
    await a.session.setModel(gone.getModel());
    a.session.setThinkingLevel("high");
    expect(a.session.model?.provider).toBe("gone");
    provider.modelRuntime.unregisterProvider("gone");
    expect(provider.modelRuntime.getModel("gone", "gone-1")).toBeUndefined();
    config.set("skillFork.enabled", true);

    await provider.reloadSession();
    await settleBinds();

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    const shown = provider.sessionTabRegistry.activeEntry.session;
    expect(shown).not.toBe(a.session);
    expect(shown.model?.provider).toBe("faux");
    expect(shown.model?.id).toBe("faux-1");
  });
});

interface FakeChannel {
  sent: any[];
  send(text: string): void;
  close(code: number, reason: string): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: () => void): void;
  deliver(msg: unknown): void;
  drop(): void;
}

function fakeChannel(): FakeChannel {
  let messageListener: (text: string) => void = () => {};
  const closeListeners: (() => void)[] = [];
  const channel: FakeChannel = {
    sent: [],
    send: (text) => {
      const frame = JSON.parse(text);
      if (frame.kind !== "pi_browser_title") channel.sent.push(frame);
    },
    close: () => {},
    onMessage: (listener) => {
      messageListener = listener;
    },
    onClose: (listener) => {
      closeListeners.push(listener);
    },
    deliver: (msg) => messageListener(JSON.stringify(msg)),
    drop: () => {
      for (const listener of closeListeners) listener();
    },
  };
  return channel;
}

describe("an extension command that awaits a custom overlay, when its page is reloaded", () => {
  it("6: the command ends and the session settles, instead of staying Processing and refusing every send", async () => {
    const noise = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
    ];
    try {
      realUi.on = true;
      const provider = await openProvider();
      delete provider.pushState;
      const { session } = await openTab(provider);
      const entry = provider.sessionTabRegistry.sessionRegistry.get(session.sessionId);
      expect(entry.uiContext).toBeDefined();
      const tabId = provider.sessionTabRegistry.tabs.find(
        (t: any) => t.sessionId === session.sessionId,
      ).tabId;
      const first = fakeChannel();
      expect(provider.attachBrowserSurface(first, tabId)).toBe(true);

      let ended = false;
      const running = provider.promptTracked(session, "/probe-custom").then(() => {
        ended = true;
      });
      await vi.waitFor(() =>
        expect(first.sent.filter((m) => m.kind === "ext_custom_open")).toHaveLength(1),
      );
      expect(entry.promptsInFlight).toBe(1);

      const second = fakeChannel();
      expect(provider.attachBrowserSurface(second, tabId)).toBe(true);
      second.deliver({ kind: "init" });
      const snapshotsOf = (channel: FakeChannel) =>
        channel.sent.filter((m) => m.kind === "snapshot").map((m) => m.data.streaming);
      await vi.waitFor(() => expect(snapshotsOf(second)).toEqual([true]));

      first.drop();

      await vi.waitFor(() => expect(ended).toBe(true), { timeout: 2000 });
      await running;
      expect(customOutcomes).toEqual(["dismissed"]);
      expect(entry.promptsInFlight).toBe(0);
      expect(snapshotsOf(second).at(-1)).toBe(false);
      expect(provider.refusePromptInFlight(session)).toBe(false);
    } finally {
      for (const spy of noise) spy.mockRestore();
    }
  });
});

describe("a regenerated tab whose file has no history for the open leaf", () => {
  const CHOSEN = "faux-2";

  beforeEach(() => {
    vi.mocked(vscode.window.showErrorMessage).mockClear();
  });

  function firstUserEntryId(session: AgentSession): string {
    const entry = session.sessionManager
      .getEntries()
      .find((e: any) => e.type === "message" && e.message.role === "user");
    if (!entry) throw new Error("no user entry");
    return entry.id;
  }

  function historyOf(file: string): number {
    return SessionManager.open(file, undefined, cwd).buildSessionContext().messages.length;
  }

  async function tabWithoutHistory(provider: any) {
    const tab = await openTab(provider, persisted);
    const file = tab.session.sessionManager.getSessionFile() ?? "";
    expect(existsSync(file)).toBe(true);
    await tab.session.navigateTree(firstUserEntryId(tab.session));
    await tab.session.setModel(faux.getModel(CHOSEN)!);
    tab.session.setThinkingLevel("high");
    expect(historyOf(file)).toBe(0);
    return { ...tab, file };
  }

  it("L1-T1: a background tab shown again after the regeneration has the chosen model and thinking level", async () => {
    const provider = await openProvider();
    const a = await tabWithoutHistory(provider);
    const registry = provider.sessionTabRegistry;
    const tabId = registry.tabs.find((t: any) => t.sessionId === a.session.sessionId).tabId;
    await openTab(provider);
    config.set("skillFork.enabled", true);

    await provider.reloadSession();
    await settleBinds();

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    const regeneratedId = registry.tabs.find((t: any) => t.tabId === tabId).sessionId;
    const regenerated = registry.sessionRegistry.get(regeneratedId)?.session;
    expect(regenerated).not.toBe(a.session);
    expect(registry.activeSessionId).not.toBe(regeneratedId);
    expect(regenerated.model?.id).toBe(CHOSEN);
    expect(regenerated.thinkingLevel).toBe("high");

    await registry.handleTabSwitch(regeneratedId, "");

    const shown = registry.activeEntry.session;
    expect(registry.activeSessionId).toBe(regeneratedId);
    expect(shown.model?.id).toBe(CHOSEN);
    expect(shown.thinkingLevel).toBe("high");
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it("L1-T2: the active tab keeps the chosen model and thinking level through the regeneration", async () => {
    const provider = await openProvider();
    const a = await tabWithoutHistory(provider);
    const registry = provider.sessionTabRegistry;
    config.set("skillFork.enabled", true);

    await provider.reloadSession();
    await settleBinds();

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    const shown = registry.activeEntry.session;
    expect(shown).not.toBe(a.session);
    expect(shown.model?.id).toBe(CHOSEN);
    expect(shown.thinkingLevel).toBe("high");
  });

  it("L1-T4: a tab with history in its file, emptied only in memory by a tree navigation, passes neither model nor thinking level and gets them from the file", async () => {
    const provider = await openProvider();
    const a = await openTab(provider, persisted);
    const file = a.session.sessionManager.getSessionFile() ?? "";
    expect(existsSync(file)).toBe(true);
    await a.session.setModel(faux.getModel(CHOSEN)!);
    a.session.setThinkingLevel("high");
    await a.session.navigateTree(firstUserEntryId(a.session));
    expect(a.session.messages).toHaveLength(0);
    expect(historyOf(file)).toBeGreaterThan(0);
    config.set("skillFork.enabled", true);
    const createMainSession = vi.spyOn(provider, "createMainSession");

    await provider.reloadSession();
    await settleBinds();

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    const forFile = createMainSession.mock.calls.filter(
      ([opts]: any[]) => opts?.sessionManager?.getSessionFile() === file,
    );
    expect(forFile).toHaveLength(1);
    const opts = forFile[0]![0] as Record<string, unknown>;
    expect(opts).not.toHaveProperty("model");
    expect(opts).not.toHaveProperty("thinkingLevel");
    const shown = provider.sessionTabRegistry.activeEntry.session;
    expect(shown).not.toBe(a.session);
    expect(shown.model?.id).toBe(CHOSEN);
    expect(shown.thinkingLevel).toBe("high");
  });
});
