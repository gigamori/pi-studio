import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

const workspace = vi.hoisted(() => ({ fsPath: "" }));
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

vi.mock("./project-trust.ts", () => ({
  getProjectTrust: (_cwd: string) => true,
  isProjectTrustGateEnabled: () => true,
  getStoredProjectTrust: () => null,
  setProjectTrust: vi.fn(),
  hasGatedProjectResources: () => false,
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
    workspaceFolders: [{ uri: workspace }],
  },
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
      settleCredentialWrites: async () => {},
    }),
  },
  ModelRegistry: class {
    constructor(_runtime: unknown) {}
    unregisterProvider() {}
  },
  SessionManager: { list: vi.fn(async () => []), create: vi.fn(() => ({})) },
  SettingsManager: {
    create: () => ({ setShellPath: () => {}, getShellPath: () => undefined }),
  },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: async () => ({}),
  getAgentDir: () => "",
  collectEntriesForBranchSummary: () => [],
  generateBranchSummary: async () => ({}),
}));
vi.mock("@gigamori/pi-subagent", () => ({
  createSubagentTool: () => ({}),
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

const vscode = await import("vscode");
const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

beforeAll(() => {
  workspace.fsPath = mkdtempSync(join(tmpdir(), "pi-studio-project-list-untargeted-"));
  const stateDir = join(workspace.fsPath, "_projects", "_state");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "session-B.json"), JSON.stringify({ project: "bb" }));
  writeFileSync(join(stateDir, "session-C.json"), JSON.stringify({ project: "cc" }));
});

afterAll(() => {
  rmSync(workspace.fsPath, { recursive: true, force: true });
});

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

function makeFakeWebview(): any {
  return {
    html: "",
    options: {},
    postMessage: vi.fn(),
    asWebviewUri: (u: unknown) => u,
    cspSource: "vscode-resource:",
    onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() })),
  };
}

function makeFakePanel(viewColumn: number): any {
  return {
    webview: makeFakeWebview(),
    viewColumn,
    title: "",
    active: true,
    options: { retainContextWhenHidden: true },
    reveal: vi.fn(),
    dispose: vi.fn(),
    onDidChangeViewState: vi.fn(() => ({ dispose: vi.fn() })),
    onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
  };
}

function makeFakeWebviewView(): any {
  return {
    webview: makeFakeWebview(),
    title: "",
    show: vi.fn(),
    onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
  };
}

function fakeSession(sessionId: string): any {
  return {
    sessionId,
    sessionName: sessionId,
    sessionFile: undefined,
    model: undefined,
    thinkingLevel: undefined,
    isStreaming: false,
    messages: [],
    getAvailableThinkingLevels: () => [],
    sessionManager: { getBranch: () => [], buildContextEntries: () => [] },
    subscribe: vi.fn(() => () => {}),
    bindExtensions: vi.fn(async () => {}),
  };
}

function fakeEntry(sessionId: string): any {
  return {
    sessionId,
    session: fakeSession(sessionId),
    uiCache: createSessionExtUiCache(),
  };
}

function newProvider(): any {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  for (const name of [
    "pushState",
    "pushMessages",
    "pushSystemPrompt",
    "pushCommandList",
    "pushUiConfig",
  ]) {
    vi.spyOn(provider, name).mockImplementation(() => {});
  }
  return provider;
}

function attachSurfaces(provider: any): any {
  provider.resolveWebviewView(makeFakeWebviewView(), {}, {});
  const panels = [makeFakePanel(1), makeFakePanel(2)];
  const createWebviewPanel = vscode.window.createWebviewPanel as any;
  createWebviewPanel.mockReset();
  for (const p of panels) createWebviewPanel.mockImplementationOnce(() => p);
  provider.openSessionInEditor("session-B");
  provider.openSessionInEditor("session-C");

  const webviews = {
    sidebar: provider.surfaces.get(provider.sidebarSurfaceId).host.webview,
    editorB: panels[0].webview,
    editorC: panels[1].webview,
  };
  for (const w of Object.values(webviews)) w.postMessage.mockClear();
  const ids = {
    sidebar: provider.sidebarSurfaceId,
    editorB: provider.editorSurfaceBySession.get("session-B"),
    editorC: provider.editorSurfaceBySession.get("session-C"),
  };
  return { provider, ids, ...webviews };
}

function openSurfaces(activeSessionId: string): any {
  const provider = newProvider();
  const registry = provider.sessionTabRegistry;
  for (const id of ["session-B", "session-C"]) registry.sessionRegistry.set(id, fakeEntry(id));
  registry._activeSessionId = activeSessionId;
  vi.spyOn(registry, "activateEntry").mockImplementation(() => {});
  return attachSurfaces(provider);
}

function openStartupSurfaces(): any {
  return attachSurfaces(newProvider());
}

function postedKinds(webview: any, kind: string): any[] {
  return webview.postMessage.mock.calls
    .map((c: any[]) => c[0])
    .filter((m: any) => m?.kind === kind);
}

function projectLists(webview: any): unknown[] {
  return postedKinds(webview, "project_list").map((m: any) => m.resolvedProject);
}

function received(surfaces: {
  sidebar: any;
  editorB: any;
  editorC: any;
}): Record<string, unknown[]> {
  return {
    sidebar: projectLists(surfaces.sidebar),
    editorB: projectLists(surfaces.editorB),
    editorC: projectLists(surfaces.editorC),
  };
}

function clearPosts(surfaces: { sidebar: any; editorB: any; editorC: any }): void {
  for (const w of [surfaces.sidebar, surfaces.editorB, surfaces.editorC]) w.postMessage.mockClear();
}

function faults(surfaces: { sidebar: any; editorB: any; editorC: any }): unknown[] {
  return [surfaces.sidebar, surfaces.editorB, surfaces.editorC].flatMap((w) =>
    postedKinds(w, "fault").map((m: any) => m.error),
  );
}

function projectResolvedCallback(provider: any): (project: string, sessionId: string) => void {
  factoryCalls.args.length = 0;
  provider.buildMainExtensionFactories(true, {});
  const callback = factoryCalls.args.at(-1)?.[7];
  if (typeof callback !== "function") {
    throw new Error("setup: the project callback was not the 8th argument of the factory builder");
  }
  return callback as (project: string, sessionId: string) => void;
}

const PAINTED_ON_C = { sidebar: ["cc"], editorB: [], editorC: ["cc"] };

describe("project resolution and composer ownership routing", () => {
  it("a project resolved by a background session's turn paints the surfaces showing that session, not the focused one", () => {
    const surfaces = openSurfaces("session-C");
    const { provider, ids } = surfaces;
    provider.lastActiveSurfaceId = ids.editorC;
    provider.projectSelector.applyResolvedProject("session-C", "cc");
    const resolved = projectResolvedCallback(provider);
    clearPosts(surfaces);

    resolved("bb", "session-B");

    expect({
      ...received(surfaces),
      confirmed: provider.projectSelector.resolutionFor("session-C").resolvedProject,
    }).toEqual({ sidebar: [], editorB: ["bb"], editorC: [], confirmed: "cc" });
  });

  it("rejects a composer message whose binding no longer matches its face", async () => {
    const surfaces = openSurfaces("session-C");
    const { provider, ids } = surfaces;
    provider.postEvent({ to: "surface", surfaceId: ids.editorB }, { kind: "session_up" });
    const binding = provider.composerBindings.get(ids.editorB);
    const stats = vi.spyOn(provider, "showSessionStats").mockResolvedValue(undefined);
    await provider.handleCommand({
      kind: "composer_dispatch",
      origin: ids.editorB,
      context: {
        sessionId: "session-B",
        bindingRevision: binding.revision + 1,
        requestId: "stale",
      },
      action: { kind: "stats" },
    });
    expect(stats).not.toHaveBeenCalled();
    expect(postedKinds(surfaces.editorB, "composer_rejected")).toHaveLength(1);
    await provider.handleCommand({
      kind: "composer_dispatch",
      origin: ids.editorB,
      context: { sessionId: "session-B", bindingRevision: binding.revision, requestId: "valid" },
      action: { kind: "stats" },
    });
    expect(stats).toHaveBeenCalledOnce();
  });

  it("keeps a validated composer owner fixed through an asynchronous handler", async () => {
    const { provider, ids } = openSurfaces("session-C");
    provider.postEvent({ to: "surface", surfaceId: ids.editorB }, { kind: "session_up" });
    const binding = provider.composerBindings.get(ids.editorB);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let observed: string | undefined;
    vi.spyOn(provider, "showSessionStats").mockImplementation(async () => {
      await gate;
      observed = provider.originEntry(ids.editorB)?.sessionId;
    });
    const pending = provider.handleCommand({
      kind: "composer_dispatch",
      origin: ids.editorB,
      context: {
        sessionId: "session-B",
        bindingRevision: binding.revision,
        requestId: "fixed-owner",
      },
      action: { kind: "stats" },
    });
    provider.surfaces.get(ids.editorB).sessionId = "session-C";
    release();
    await pending;
    expect(observed).toBe("session-B");
  });

  it("applies the inner route policy and rejects unbound legacy submits", async () => {
    const surfaces = openSurfaces("session-C");
    const { provider, ids } = surfaces;
    provider.postEvent({ to: "surface", surfaceId: ids.editorB }, { kind: "session_up" });
    const binding = provider.composerBindings.get(ids.editorB);
    const debug = vi.spyOn(provider.commandRoutes, "debug");
    vi.spyOn(provider, "routeAllowed").mockImplementation((kind) => kind !== "debug");
    await provider.handleCommand({
      kind: "composer_dispatch",
      origin: ids.editorB,
      context: { sessionId: "session-B", bindingRevision: binding.revision, requestId: "policy" },
      action: { kind: "debug" },
    });
    expect(debug).not.toHaveBeenCalled();
    await provider.handleCommand({ kind: "submit", origin: ids.editorB, text: "unbound" });
    expect(postedKinds(surfaces.editorB, "fault").at(-1).error).toContain("no composer binding");
  });

  it("replays confirmed project and a distinct binding in a snapshot after a face retarget", () => {
    const surfaces = openSurfaces("session-C");
    const { provider, ids } = surfaces;
    provider.postEvent({ to: "surface", surfaceId: ids.editorB }, { kind: "session_up" });
    const old = provider.composerBindings.get(ids.editorB).revision;
    provider.sessionTabRegistry.sessionRegistry.set("session-X", fakeEntry("session-X"));
    provider.projectSelector.applyResolvedProject("session-X", "xx");
    clearPosts(surfaces);
    provider.retargetSurface("session-B", "session-X");
    provider.postEvent(
      { to: "session", sessionId: "session-X" },
      {
        kind: "snapshot",
        data: {
          sessionId: "session-X",
          thinkingLevel: "off",
          availableThinkingLevels: [],
          streaming: false,
          messageCount: 0,
        },
      },
    );
    const snapshot = postedKinds(surfaces.editorB, "snapshot").at(-1);
    expect(snapshot.data.composer.project.resolvedProject).toBe("xx");
    expect(snapshot.data.composer.bindingRevision).toBeGreaterThan(old);
    expect(postedKinds(surfaces.editorB, "composer_transition")).toHaveLength(1);
    expect(projectLists(surfaces.editorB)).toEqual([]);
    expect(postedKinds(surfaces.editorC, "snapshot")).toEqual([]);
  });

  it("a new tab stays unassigned after another face resolves a project", () => {
    const surfaces = openSurfaces("session-C");
    const { provider } = surfaces;
    provider.projectSelector.applyResolvedProject("session-C", "cc");
    provider.sessionTabRegistry.sessionRegistry.set("session-N", fakeEntry("session-N"));
    clearPosts(surfaces);
    provider.sessionTabRegistry.setActiveTab("session-N");
    expect(received(surfaces)).toEqual({ sidebar: [""], editorB: [], editorC: [] });
    expect(provider.projectSelector.resolutionFor("session-C").resolvedProject).toBe("cc");
  });

  it("a project created on a background face returns a choice without changing the confirmed project", async () => {
    const surfaces = openSurfaces("session-C");
    const { provider, ids } = surfaces;
    const byName: Record<string, any> = {
      sidebar: surfaces.sidebar,
      editorB: surfaces.editorB,
      editorC: surfaces.editorC,
    };
    provider.lastActiveSurfaceId = ids.editorB;
    provider.projectSelector.applyResolvedProject("session-C", "cc");
    clearPosts(surfaces);

    const pending = provider.handleCommand({
      kind: "project_create",
      name: "",
      requestId: "create-b",
      origin: ids.editorB,
    });
    await Promise.resolve();
    const inputOn = Object.keys(byName).filter((name) => postedKinds(byName[name], "input").length);
    const answeredOn = inputOn[0];
    if (answeredOn) {
      const inputId = postedKinds(byName[answeredOn], "input").at(-1).inputId;
      await provider.handleCommand({ kind: "surface_focus", origin: ids[answeredOn] });
      await provider.handleCommand({
        kind: "input_result",
        inputId,
        value: "new-pj",
        origin: ids[answeredOn],
      });
      await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, 50))]);
    }

    expect({
      inputOn,
      ...received(surfaces),
      confirmed: provider.projectSelector.resolutionFor("session-C").resolvedProject,
      created: postedKinds(surfaces.editorB, "project_created").map((m) => m.project),
    }).toEqual({
      inputOn: ["editorB"],
      sidebar: [],
      editorB: ["bb"],
      editorC: [],
      confirmed: "cc",
      created: ["new-pj"],
    });
  });

  it("the repaint that ends the first session's startup leaves the surface showing another session alone", async () => {
    const surfaces = openStartupSurfaces();
    const { provider, ids } = surfaces;
    provider.lastActiveSurfaceId = ids.editorB;
    provider.createMainSession = vi.fn(async () => ({ session: fakeSession("session-C") }));

    await provider._doEnsureSession();

    expect({ faults: faults(surfaces), ...received(surfaces) }).toEqual({
      faults: [],
      ...PAINTED_ON_C,
    });
  });
});

function snapshotOf(sessionId: string): any {
  return {
    kind: "snapshot",
    data: {
      sessionId,
      thinkingLevel: "off",
      availableThinkingLevels: [],
      streaming: false,
      messageCount: 0,
    },
  };
}

describe("a composer message is checked against the face that sends it", () => {
  function boundFace(): any {
    const surfaces = openSurfaces("session-C");
    const { provider, ids } = surfaces;
    provider.postEvent({ to: "surface", surfaceId: ids.editorB }, { kind: "session_up" });
    provider.sessionTabRegistry.sessionRegistry.set("session-X", fakeEntry("session-X"));
    return { ...surfaces, binding: provider.composerBindings.get(ids.editorB) };
  }

  async function dispatchStats(face: any, context: unknown, action: unknown = { kind: "stats" }) {
    const stats = vi.spyOn(face.provider, "showSessionStats").mockResolvedValue(undefined);
    await face.provider.handleCommand({
      kind: "composer_dispatch",
      origin: face.ids.editorB,
      context,
      action,
    });
    return {
      ran: stats.mock.calls.length,
      rejected: postedKinds(face.editorB, "composer_rejected"),
    };
  }

  it("rejects a context for a session other than the one the face is bound to", async () => {
    const face = boundFace();
    face.provider.retargetSurface("session-B", "session-X");
    const context = {
      sessionId: "session-X",
      bindingRevision: face.binding.revision,
      requestId: "r1",
    };
    const result = await dispatchStats(face, context);
    expect(result.ran).toBe(0);
    expect(result.rejected).toHaveLength(1);
  });

  it("rejects a context for a session the face no longer shows", async () => {
    const face = boundFace();
    face.provider.retargetSurface("session-B", "session-X");
    const context = {
      sessionId: "session-B",
      bindingRevision: face.binding.revision,
      requestId: "r2",
    };
    const result = await dispatchStats(face, context);
    expect(result.ran).toBe(0);
    expect(result.rejected).toHaveLength(1);
  });

  it("rejects a context for a session that is no longer open", async () => {
    const face = boundFace();
    face.provider.sessionTabRegistry.sessionRegistry.delete("session-B");
    const context = {
      sessionId: "session-B",
      bindingRevision: face.binding.revision,
      requestId: "r3",
    };
    const result = await dispatchStats(face, context);
    expect(result.ran).toBe(0);
    expect(result.rejected).toHaveLength(1);
  });

  it("rejects a context without a request id", async () => {
    const face = boundFace();
    const context = {
      sessionId: "session-B",
      bindingRevision: face.binding.revision,
      requestId: "",
    };
    const result = await dispatchStats(face, context);
    expect(result.ran).toBe(0);
    expect(result.rejected).toHaveLength(1);
  });

  it.each([
    ["a nested envelope", { kind: "composer_dispatch", action: { kind: "stats" } }],
    ["a kind the composer does not send", { kind: "no-such-kind" }],
  ])("rejects %s as the action", async (_name, action) => {
    const face = boundFace();
    const context = {
      sessionId: "session-B",
      bindingRevision: face.binding.revision,
      requestId: "r5",
    };
    const result = await dispatchStats(face, context, action);
    expect(result.rejected).toHaveLength(1);
  });
});

describe("each face has its own binding", () => {
  it("issues one revision per face, keeps it while the face shows the same session, and stamps snapshots with it", () => {
    const surfaces = openSurfaces("session-C");
    const { provider, ids } = surfaces;
    const toFace = (id: string) =>
      provider.postEvent({ to: "surface", surfaceId: id }, { kind: "session_up" });
    toFace(ids.editorB);
    toFace(ids.editorC);
    toFace(ids.editorB);
    const b = provider.composerBindings.get(ids.editorB);
    const c = provider.composerBindings.get(ids.editorC);
    expect(b.revision).not.toBe(c.revision);
    expect(postedKinds(surfaces.editorB, "composer_transition")).toEqual([]);
    clearPosts(surfaces);
    provider.postEvent({ to: "session", sessionId: "session-B" }, snapshotOf("session-B"));
    expect(postedKinds(surfaces.editorB, "snapshot").at(-1).data.composer.bindingRevision).toBe(
      b.revision,
    );
    expect(b.revision).toBeLessThan(provider.composerRevision);
  });

  it("delivers a snapshot only to the faces that show its session", () => {
    const surfaces = openSurfaces("session-C");
    const { provider } = surfaces;
    clearPosts(surfaces);
    provider.postEvent({ to: "allSurfaces" }, snapshotOf("session-B"));
    expect({
      editorB: postedKinds(surfaces.editorB, "snapshot").length,
      editorC: postedKinds(surfaces.editorC, "snapshot").length,
      sidebar: postedKinds(surfaces.sidebar, "snapshot").length,
    }).toEqual({ editorB: 1, editorC: 0, sidebar: 0 });
  });

  it("drops a face's binding when the face is detached", () => {
    const { provider, ids } = openSurfaces("session-C");
    provider.postEvent({ to: "surface", surfaceId: ids.editorB }, { kind: "session_up" });
    expect(provider.composerBindings.has(ids.editorB)).toBe(true);
    provider.detachSurface(ids.editorB);
    expect(provider.composerBindings.has(ids.editorB)).toBe(false);
  });
});

describe("what the host keeps per session", () => {
  it("forgets a closed session's confirmed project and pending transfer", () => {
    const { provider } = openSurfaces("session-C");
    provider.projectSelector.applyResolvedProject("session-N", "nn");
    provider.composerTransfers.set("session-N", { from: "session-B", revision: 9 });
    provider.dropSessionState("session-N");
    expect(provider.projectSelector.resolutionFor("session-N")).toMatchObject({
      resolvedProject: "",
      stateStatus: "missing",
    });
    expect(provider.composerTransfers.has("session-N")).toBe(false);
  });

  it("releases every session's project, binding and transfer when all sessions are closed", async () => {
    const { provider, ids } = openSurfaces("session-C");
    provider.postEvent({ to: "surface", surfaceId: ids.editorB }, { kind: "session_up" });
    provider.projectSelector.applyResolvedProject("session-N", "nn");
    provider.composerTransfers.set("session-N", { from: "session-B", revision: 9 });
    provider.sessionTabRegistry.disposeAll = vi.fn(async () => {});
    await provider.closeAllSessions();
    expect(provider.projectSelector.resolutionFor("session-N").resolvedProject).toBe("");
    expect(provider.composerBindings.size).toBe(0);
    expect(provider.composerTransfers.size).toBe(0);
  });

  it("reads a session's saved project when its entry is created, not when a face attaches", () => {
    const provider = newProvider();
    const file = join(workspace.fsPath, "_projects", "_state", "session-H.json");
    writeFileSync(file, JSON.stringify({ project: "h1" }));
    provider.sessionTabRegistry.createEntry(fakeSession("session-H"));
    writeFileSync(file, JSON.stringify({ project: "h2" }));
    expect(provider.projectSelector.resolutionFor("session-H").resolvedProject).toBe("h1");
  });
});

describe("the project of the session a face moved to", () => {
  it("is sent to the faces that show it once the surface follows its origin", () => {
    const surfaces = openSurfaces("session-C");
    const { provider } = surfaces;
    const registry = provider.sessionTabRegistry.sessionRegistry;
    registry.set("session-X", fakeEntry("session-X"));
    writeFileSync(
      join(workspace.fsPath, "_projects", "_state", "session-X.json"),
      JSON.stringify({ project: "xx" }),
    );
    clearPosts(surfaces);
    provider.followOriginAndRepaint(
      registry.get("session-B"),
      undefined,
      registry.get("session-X").session,
      true,
    );
    expect(projectLists(surfaces.editorB)).toContain("xx");
  });
});

describe("a face's binding across a switch and a reload", () => {
  it("labels a face's move from the session a draft comes from into the one that takes it as a regeneration, any other as an owner change", () => {
    const surfaces = openSurfaces("session-C");
    const { provider, ids } = surfaces;
    const toFace = (id: string) =>
      provider.postEvent({ to: "surface", surfaceId: id }, { kind: "session_up" });
    for (const id of ["session-X", "session-Y"])
      provider.sessionTabRegistry.sessionRegistry.set(id, fakeEntry(id));
    toFace(ids.editorB);
    toFace(ids.editorC);
    provider.composerTransfers.set("session-X", {
      from: "session-B",
      revision: ++provider.composerRevision,
    });
    provider.retargetSurface("session-B", "session-X");
    provider.retargetSurface("session-C", "session-Y");
    toFace(ids.editorB);
    toFace(ids.editorC);
    expect(postedKinds(surfaces.editorB, "composer_transition").at(-1)).toMatchObject({
      toSessionId: "session-X",
      reason: "regenerate",
    });
    expect(postedKinds(surfaces.editorC, "composer_transition").at(-1)).toMatchObject({
      toSessionId: "session-Y",
      reason: "owner-change",
    });
  });

  it("issues a new binding to a face that reloads its webview", async () => {
    const { provider, ids } = openSurfaces("session-C");
    provider.postEvent({ to: "surface", surfaceId: ids.editorB }, { kind: "session_up" });
    const before = provider.composerBindings.get(ids.editorB).revision;
    await provider.handleCommand({ kind: "init", origin: ids.editorB });
    provider.postEvent({ to: "surface", surfaceId: ids.editorB }, { kind: "session_up" });
    expect(provider.composerBindings.get(ids.editorB).revision).toBeGreaterThan(before);
  });
});
