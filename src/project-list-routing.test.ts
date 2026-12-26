import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

const workspace = vi.hoisted(() => ({ fsPath: "" }));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: (bridge: any) => bridge,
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

const vscode = await import("vscode");
const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

beforeAll(() => {
  workspace.fsPath = mkdtempSync(join(tmpdir(), "pi-studio-project-list-"));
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

function fakeEntry(sessionId: string): any {
  return {
    sessionId,
    session: {
      sessionId,
      sessionName: sessionId,
      model: undefined,
      thinkingLevel: undefined,
      isStreaming: false,
      messages: [],
      getAvailableThinkingLevels: () => [],
      sessionManager: { getBranch: () => [], buildContextEntries: () => [] },
    },
    uiCache: createSessionExtUiCache(),
  };
}

function openSurfaces(activeSessionId: string): any {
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
  const registry = provider.sessionTabRegistry;
  for (const id of ["session-B", "session-C"]) registry.sessionRegistry.set(id, fakeEntry(id));
  registry._activeSessionId = activeSessionId;
  vi.spyOn(registry, "activateEntry").mockImplementation(() => {});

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
  return { provider, ...webviews };
}

function projectLists(webview: any): unknown[] {
  return webview.postMessage.mock.calls
    .map((c: any[]) => c[0])
    .filter((m: any) => m?.kind === "project_list")
    .map((m: any) => m.resolvedProject);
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

const PAINTED_ON_C = { sidebar: ["cc"], editorB: [], editorC: ["cc"] };

describe("project_list follows the session it was read from, not the last-focused surface", () => {
  it("a tab switch paints the switched-to session's project on the surfaces showing that session", () => {
    const surfaces = openSurfaces("session-B");
    surfaces.provider.lastActiveSurfaceId =
      surfaces.provider.editorSurfaceBySession.get("session-B");

    surfaces.provider.sessionTabRegistry.setActiveTab("session-C");

    expect(received(surfaces)).toEqual(PAINTED_ON_C);
  });

  it("activating a session paints its project on the surfaces showing that session", () => {
    const surfaces = openSurfaces("session-B");
    surfaces.provider.lastActiveSurfaceId =
      surfaces.provider.editorSurfaceBySession.get("session-B");

    surfaces.provider.sessionTabRegistry.activateSession(fakeEntry("session-C").session);

    expect(received(surfaces)).toEqual(PAINTED_ON_C);
  });

  it("re-activating a session after the sessions are regenerated paints its project on the surfaces showing that session", () => {
    const surfaces = openSurfaces("session-B");
    surfaces.provider.lastActiveSurfaceId =
      surfaces.provider.editorSurfaceBySession.get("session-B");

    surfaces.provider.sessionTabRegistry.reactivate("session-C");

    expect(received(surfaces)).toEqual(PAINTED_ON_C);
  });

  it("an editor surface initializing gets its own project without changing another session's confirmed project", async () => {
    const surfaces = openSurfaces("session-C");
    const { provider } = surfaces;
    provider.lastActiveSurfaceId = provider.sidebarSurfaceId;
    provider.ensureSession = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.applyResolvedProject("session-C", "cc");
    surfaces.sidebar.postMessage.mockClear();
    surfaces.editorC.postMessage.mockClear();

    await provider.handleInit(provider.editorSurfaceBySession.get("session-B"));

    expect({
      ...received(surfaces),
      confirmed: provider.projectSelector.resolutionFor("session-C").resolvedProject,
    }).toEqual({ sidebar: [], editorB: ["bb"], editorC: [], confirmed: "cc" });
  });
});
