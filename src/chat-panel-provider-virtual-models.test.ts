import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { createSessionExtUiCache } from "./ui-routing.ts";
import { createVirtualModelLedger } from "./virtual-model-cleanup.ts";

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({}),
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

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "virtual-models-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function extensionWith(...ids: string[]): ExtensionFactory {
  return (api) => {
    for (const id of ids) {
      api.registerVirtualModel({
        provider: "router",
        id,
        name: id,
        route: () => ({ model: faux.getModel(), thinkingLevel: "off" }),
      });
    }
  };
}

function entryFor(session: any) {
  return {
    sessionId: session.sessionId,
    tabId: `tab-${session.sessionId}`,
    session,
    uiCache: createSessionExtUiCache(),
    pendingToolCallIds: new Set<string>(),
  };
}

async function openProvider(loadedExtensions: () => ExtensionFactory[]) {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.modelRuntime = runtime;
  provider.virtualModelLedger = createVirtualModelLedger(runtime);
  provider.modelRegistry = { unregisterProvider: vi.fn() };
  provider.settingsManager = SettingsManager.create(cwd, agentDir);
  provider.sessionCwd = cwd;
  provider.servicesConfig = {
    cwd,
    projectTrusted: false,
    settingsManager: provider.settingsManager,
    modelRuntime: runtime,
    generation: 1,
  };
  provider.buildMainExtensionFactories = () => loadedExtensions();
  provider.resolveInheritedChildEntries = async () => {};
  provider.buildSubagentTool = () => ({});
  provider.pushState = () => {};
  provider.pushMessages = () => {};
  provider.pushCommandListForActive = () => {};
  provider.sessionTabRegistry.activateSession = (session: any) => {
    provider.sessionTabRegistry.sessionRegistry.set(session.sessionId, entryFor(session));
    provider.sessionTabRegistry._activeSessionId = session.sessionId;
  };
  const virtualKeys = () =>
    runtime
      .getModels()
      .filter((model) => !runtime.getPhysicalModel(model.provider, model.id))
      .map((model) => `${model.provider}/${model.id}`)
      .sort();
  return { provider, runtime, virtualKeys };
}

async function openTab(provider: any, sessionManager = SessionManager.inMemory(cwd)) {
  const { session } = await provider.createMainSession({ sessionManager });
  provider.sessionTabRegistry.sessionRegistry.set(session.sessionId, entryFor(session));
  return session;
}

function activate(provider: any, session: { sessionId: string }): void {
  provider.sessionTabRegistry._activeSessionId = session.sessionId;
}

async function regenerateActive(provider: any): Promise<void> {
  await provider.rebuildSessionServices();
  await provider.regenerateSessionWithNewServices(provider.sessionTabRegistry.activeSessionId);
}

function registerLeftover(runtime: ModelRuntime, ...ids: string[]): void {
  for (const id of ids) {
    runtime.registerVirtualModel({
      provider: "router",
      id,
      name: id,
      route: () => ({ model: faux.getModel(), thinkingLevel: "off" }),
    });
  }
}

describe("regenerating a tab on new services", () => {
  it("leaves only the virtual models that the loaded extensions register again", async () => {
    let loaded: ExtensionFactory[] = [extensionWith("a", "b")];
    const { provider, virtualKeys } = await openProvider(() => loaded);
    activate(provider, await openTab(provider));
    expect(virtualKeys()).toEqual(["router/a", "router/b"]);

    loaded = [extensionWith("a")];
    await regenerateActive(provider);

    expect(virtualKeys()).toEqual(["router/a"]);
  });

  it("keeps the virtual models that another tab's services registered", async () => {
    let loaded: ExtensionFactory[] = [extensionWith("shared", "own")];
    const { provider, runtime, virtualKeys } = await openProvider(() => loaded);
    const background = await openTab(provider);
    activate(provider, await openTab(provider));
    const unregister = vi.spyOn(runtime, "unregisterVirtualModel");

    loaded = [];
    await regenerateActive(provider);

    expect(unregister).not.toHaveBeenCalled();
    expect(virtualKeys()).toEqual(["router/own", "router/shared"]);
    expect(provider.sessionTabRegistry.sessionRegistry.get(background.sessionId)?.session).toBe(
      background,
    );
  });

  it("never removes a virtual model registered outside every services build", async () => {
    const { provider, runtime, virtualKeys } = await openProvider(() => []);
    activate(provider, await openTab(provider));
    registerLeftover(runtime, "loose");

    await regenerateActive(provider);

    expect(virtualKeys()).toEqual(["router/loose"]);
  });
});

describe("a session regenerated on new services whose extension is gone", () => {
  it("uses the physical model that answered last and reports no routed model", async () => {
    let loaded: ExtensionFactory[] = [extensionWith("a", "b")];
    const { provider } = await openProvider(() => loaded);
    activate(provider, await openTab(provider));
    loaded = [extensionWith("a")];
    await regenerateActive(provider);

    const manager = SessionManager.inMemory(cwd);
    manager.appendModelChange("router", "b");
    manager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
    manager.appendMessage(fauxAssistantMessage("answer"));
    const session = await openTab(provider, manager);
    activate(provider, session);
    provider.checkpointManager.pushToolCheckpointMap = vi.fn();
    const postMessage = vi.fn();
    provider.surfaces.set("surface-sidebar", {
      id: "surface-sidebar",
      host: { webview: { postMessage } },
      subscriptions: [],
      initSeen: false,
      kind: "sidebar",
    });
    provider.sidebarSurfaceId = "surface-sidebar";
    delete provider.pushState;
    provider.pushState();

    const snapshot = postMessage.mock.calls
      .map((call: any[]) => call[0])
      .filter((message: any) => message.kind === "snapshot")
      .at(-1);
    expect(snapshot.data.model).toMatchObject({ provider: "faux", id: faux.getModel().id });
    expect(snapshot.data.routedModel).toBeUndefined();
  });
});

describe("the model picker's rows for removed virtual models", () => {
  it("is told which virtual models a regeneration removed", async () => {
    let loaded: ExtensionFactory[] = [extensionWith("kept", "stale", "other")];
    const { provider } = await openProvider(() => loaded);
    activate(provider, await openTab(provider));
    const forget = vi.spyOn(provider.authModelController, "forgetVirtualModels");

    loaded = [extensionWith("kept")];
    await regenerateActive(provider);

    expect(
      forget,
      "the rows of the models an extension no longer registers are dropped from the picker only when it is told",
    ).toHaveBeenCalledWith([
      { provider: "router", id: "stale" },
      { provider: "router", id: "other" },
    ]);
  });

  it("is told of none when no virtual model was registered", async () => {
    const { provider } = await openProvider(() => []);
    activate(provider, await openTab(provider));
    const forget = vi.spyOn(provider.authModelController, "forgetVirtualModels");

    await regenerateActive(provider);

    expect(forget).toHaveBeenCalledWith([]);
  });
});

describe("closing a tab", () => {
  it("removes the virtual models only its services registered and keeps the ones another tab's services registered", async () => {
    let loaded: ExtensionFactory[] = [extensionWith("shared", "own")];
    const { provider, virtualKeys } = await openProvider(() => loaded);
    const closing = await openTab(provider);
    loaded = [extensionWith("shared")];
    await openTab(provider);
    const forget = vi.spyOn(provider.authModelController, "forgetVirtualModels");

    await provider.closeMainSession(closing, "quit");

    expect(virtualKeys()).toEqual(["router/shared"]);
    expect(forget).toHaveBeenCalledWith([{ provider: "router", id: "own" }]);
  });
});

describe("a plain reload after an extension stopped registering a virtual model", () => {
  it("removes that model and keeps registered the ones the loaded extensions register again", async () => {
    const stale = { registered: true };
    const extension: ExtensionFactory = (api) => {
      extensionWith("kept")(api);
      if (stale.registered) extensionWith("stale")(api);
    };
    const { provider, runtime, virtualKeys } = await openProvider(() => [extension]);
    activate(provider, await openTab(provider));
    expect(virtualKeys()).toEqual(["router/kept", "router/stale"]);
    const unregister = vi.spyOn(runtime, "unregisterVirtualModel");

    stale.registered = false;
    await provider.reloadSession();

    expect(virtualKeys()).toEqual(["router/kept"]);
    expect(
      unregister.mock.calls,
      "a model registered again is never removed, so it cannot be missing while the reload runs",
    ).toEqual([["router", "stale"]]);
  });

  it("tells the model picker which models it removed", async () => {
    const stale = { registered: true };
    const extension: ExtensionFactory = (api) => {
      extensionWith("kept")(api);
      if (stale.registered) extensionWith("stale")(api);
    };
    const { provider } = await openProvider(() => [extension]);
    activate(provider, await openTab(provider));
    const forget = vi.spyOn(provider.authModelController, "forgetVirtualModels");

    stale.registered = false;
    await provider.reloadSession();

    expect(forget).toHaveBeenCalledWith([{ provider: "router", id: "stale" }]);
  });

  it("keeps a model that another tab's services registered, so that tab can still send with it", async () => {
    const stale = { registered: true };
    const extension: ExtensionFactory = (api) => {
      extensionWith("kept")(api);
      if (stale.registered) extensionWith("stale")(api);
    };
    const { provider, runtime, virtualKeys } = await openProvider(() => [extension]);
    const reloaded = await openTab(provider);
    const other = await openTab(provider);
    activate(provider, reloaded);

    stale.registered = false;
    await provider.reloadSession();

    expect(virtualKeys()).toEqual(["router/kept", "router/stale"]);
    const kept = runtime.getModel("router", "stale");
    expect(kept).toBeDefined();
    const route = await runtime.resolveModel(kept!, [], {
      reason: "initial" as any,
      thinkingLevel: "off" as any,
    });
    expect(route.model.id, "the other tab can still send with the model it registered").toBe(
      faux.getModel().id,
    );
    expect(other.model).toBeDefined();
  });

  it("removes nothing another tab's services registered when it reloads a tab whose extensions register other models", async () => {
    let loaded: ExtensionFactory[] = [extensionWith("old")];
    const { provider, virtualKeys } = await openProvider(() => loaded);
    const leftBehind = await openTab(provider);
    loaded = [extensionWith("new")];
    const current = await openTab(provider);
    expect(virtualKeys()).toEqual(["router/new", "router/old"]);
    activate(provider, leftBehind);

    await provider.reloadSession();

    expect(virtualKeys()).toEqual(["router/new", "router/old"]);
    await provider.closeMainSession(current, "quit");
    expect(virtualKeys()).toEqual(["router/old"]);
  });

  it("removes nothing when the reload fails", async () => {
    const { provider, virtualKeys } = await openProvider(() => [extensionWith("kept", "other")]);
    const session = await openTab(provider);
    activate(provider, session);
    vi.spyOn(session, "reload").mockRejectedValue(new Error("boom"));

    await provider.reloadSession();

    expect(virtualKeys()).toEqual(["router/kept", "router/other"]);
  });
});
