import { describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: (bridge: any) => Object.assign(bridge, { dismissOverlaysOn: () => {} }),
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
  keyText: (keybinding: string) => `key:${keybinding}`,
  keyHint: (keybinding: string, description: string) => `key:${keybinding} ${description}`,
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
const { SessionManager } = await import("@earendil-works/pi-coding-agent");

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

function makeProvider(): any {
  return new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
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
  const webview = makeFakeWebview();
  let disposeHandler: (() => void) | undefined;
  let viewStateHandler: ((e: { webviewPanel: { active: boolean } }) => void) | undefined;
  return {
    webview,
    viewColumn,
    title: "",
    active: true,
    options: { retainContextWhenHidden: true },
    reveal: vi.fn(),
    dispose: vi.fn(() => disposeHandler?.()),
    onDidChangeViewState: vi.fn((h: (e: { webviewPanel: { active: boolean } }) => void) => {
      viewStateHandler = h;
      return { dispose: vi.fn() };
    }),
    fireViewState: (active: boolean) => {
      viewStateHandler?.({ webviewPanel: { active } });
    },
    onDidDispose: vi.fn((h: () => void) => {
      disposeHandler = h;
      return { dispose: vi.fn() };
    }),
  };
}

function makeFakeWebviewView(): any {
  const webview = makeFakeWebview();
  const disposeHandlers: Array<() => void> = [];
  return {
    webview,
    title: "",
    show: vi.fn(),
    onDidDispose: vi.fn((h: () => void) => {
      disposeHandlers.push(h);
      return { dispose: vi.fn() };
    }),
    fireDispose: () => {
      for (const h of disposeHandlers) h();
    },
  };
}

function queuePanels(...viewColumns: number[]): any[] {
  const panels = viewColumns.map(makeFakePanel);
  const createWebviewPanel = vscode.window.createWebviewPanel as any;
  createWebviewPanel.mockReset();
  for (const p of panels) createWebviewPanel.mockImplementationOnce(() => p);
  return panels;
}

function setActiveSession(provider: any, sessionId: string, name?: string): void {
  (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
  if (name) {
    (provider.sessionTabRegistry as any).openTabs.push({
      tabId: `tab-${sessionId}`,
      sessionId,
      sessionPath: "",
      name,
    });
  }
}

describe("session-addressed delivery reaches the sidebar and that session's editor surface", () => {
  it("delivers to the matching editor surface, not to the sidebar or another editor surface", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-B");
    const editorB = provider.editorSurfaceBySession.get("session-B");
    const sidebarWebview = { postMessage: vi.fn() };
    provider.surfaces.set("surface-sidebar", {
      id: "surface-sidebar",
      host: { webview: sidebarWebview },
      subscriptions: [],
      initSeen: false,
      kind: "sidebar",
    });
    provider.sidebarSurfaceId = "surface-sidebar";

    provider.deliver({ to: "session", sessionId: "session-B" }, { kind: "run_start" });

    expect(provider.surfaces.get(editorB).host.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(sidebarWebview.postMessage).not.toHaveBeenCalled();
  });

  it("delivers to the sidebar for the active session, not to a background editor surface", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-B");
    const editorB = provider.editorSurfaceBySession.get("session-B");
    const sidebarWebview = { postMessage: vi.fn() };
    provider.surfaces.set("surface-sidebar", {
      id: "surface-sidebar",
      host: { webview: sidebarWebview },
      subscriptions: [],
      initSeen: false,
      kind: "sidebar",
    });
    provider.sidebarSurfaceId = "surface-sidebar";

    provider.deliver({ to: "session", sessionId: "session-A" }, { kind: "run_start" });

    expect(sidebarWebview.postMessage).toHaveBeenCalledTimes(1);
    expect(provider.surfaces.get(editorB).host.webview.postMessage).not.toHaveBeenCalled();
  });
});

describe("showCommandQuickPick addresses the requesting face", () => {
  it("pushes the catalog and opens the menu on the requesting editor surface, not the sidebar", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-B");
    const editorB = provider.editorSurfaceBySession.get("session-B");
    const sidebarWebview = { postMessage: vi.fn() };
    provider.surfaces.set("surface-sidebar", {
      id: "surface-sidebar",
      host: { webview: sidebarWebview },
      subscriptions: [],
      initSeen: false,
      kind: "sidebar",
    });
    provider.sidebarSurfaceId = "surface-sidebar";
    const pushCommandListSpy = vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});

    provider.showCommandQuickPick(editorB);

    expect(pushCommandListSpy).toHaveBeenCalledWith(
      { to: "surface", surfaceId: editorB },
      "session-B",
    );
    expect(provider.surfaces.get(editorB).host.webview.postMessage).toHaveBeenCalledWith({
      kind: "open_cmd_menu",
    });
    expect(sidebarWebview.postMessage).not.toHaveBeenCalled();
  });

  it("falls back to the no-origin command-palette route when no requesting face is given", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const pushCommandListSpy = vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
    const postEventSpy = vi.spyOn(provider, "postEvent").mockImplementation(() => {});

    provider.showCommandQuickPick();

    expect(pushCommandListSpy).toHaveBeenCalledWith();
    expect(postEventSpy).toHaveBeenCalledWith({ to: "activeSurface" }, { kind: "open_cmd_menu" });
  });
});

describe("openSessionInEditor keeps at most one editor surface per session", () => {
  it("reveals the existing surface on a second call for the same session instead of creating another", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const [panel] = queuePanels(1);

    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-A");

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledTimes(1);
    expect(panel.reveal).toHaveBeenCalledTimes(1);
    const editorSurfaces = [...provider.surfaces.values()].filter((s: any) => s.kind === "editor");
    expect(editorSurfaces).toHaveLength(1);
  });

  it("creates a second editor surface for a different session, leaving the first live", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1, 2);

    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledTimes(2);
    const editorSurfaces = [...provider.surfaces.values()].filter((s: any) => s.kind === "editor");
    expect(editorSurfaces).toHaveLength(2);
    expect(provider.editorSurfaceBySession.get("session-A")).toBeDefined();
    expect(provider.editorSurfaceBySession.get("session-B")).toBeDefined();
  });
});

describe("editor faces carry the Pi logo as their tab icon", () => {
  const piLogo = {
    light: { fsPath: "/ext/assets/logo-light.svg" },
    dark: { fsPath: "/ext/assets/logo.svg" },
  };

  it("sets the icon on a panel opened by openSessionInEditor", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const [panel] = queuePanels(1);

    provider.openSessionInEditor("session-A");

    expect(panel.iconPath).toEqual(piLogo);
  });

  it("sets the icon on a panel VS Code revived through deserializeWebviewPanel", async () => {
    const provider = makeProvider();
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
    (provider.sessionTabRegistry as any).openTabs.push({
      tabId: "tab-B",
      sessionId: "session-B-cold",
      sessionPath: "/fake/session.jsonl",
      name: "session-B-cold",
    });
    vi.spyOn(provider.sessionTabRegistry, "hydrateTab").mockResolvedValue("session-B");
    const panel = makeFakePanel(1);

    await provider.deserializeWebviewPanel(panel, { v: 1, tabId: "tab-B" });

    expect(provider.editorSurfaceBySession.has("session-B")).toBe(true);
    expect(panel.iconPath).toEqual(piLogo);
  });
});

describe("the toolbar open-in-editor command", () => {
  it("opens an editor surface for the active session when sent from the sidebar", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    const sidebar = makeFakeWebviewView();
    provider.resolveWebviewView(sidebar, {}, {});
    const sidebarId = provider.sidebarSurfaceId;

    await provider.commandRoutes.open_in_editor({ kind: "open_in_editor", origin: sidebarId });

    expect(provider.editorSurfaceBySession.get("session-A")).toBeDefined();
  });

  it("never closes the editor surface it was sent from, only reveals it", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const [panel] = queuePanels(1);
    provider.openSessionInEditor();
    const editorId = provider.editorSurfaceBySession.get("session-A");
    expect(editorId).toBeDefined();
    panel.reveal.mockClear();

    await provider.commandRoutes.open_in_editor({ kind: "open_in_editor", origin: editorId });

    expect(provider.surfaces.get(editorId)).toBeDefined();
    expect(panel.dispose).not.toHaveBeenCalled();
    expect(panel.reveal).toHaveBeenCalledTimes(1);
  });
});

describe("a new session opened straight into the editor area", () => {
  it("opens exactly one editor surface bound to the session that creation just made active", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    vi.spyOn(provider, "newSession").mockImplementation(async () => {
      await Promise.resolve();
      setActiveSession(provider, "session-new", "New Session");
      return { cancelled: false };
    });

    await provider.newSessionInEditor();

    const editorSurfaces = [...provider.surfaces.values()].filter((s: any) => s.kind === "editor");
    expect(editorSurfaces).toHaveLength(1);
    expect(
      provider.editorSurfaceBySession.get("session-new"),
      "the editor surface must bind to the newly created session, not to the one that was active before",
    ).toBeDefined();
    expect(provider.editorSurfaceBySession.get("session-A")).toBeUndefined();
  });

  it("adds no editor surface when an extension cancels the new session", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    vi.spyOn(provider, "newSession").mockResolvedValue({ cancelled: true });

    await provider.newSessionInEditor();

    expect(vscode.window.createWebviewPanel).not.toHaveBeenCalled();
    expect([...provider.surfaces.values()].filter((s: any) => s.kind === "editor")).toHaveLength(0);
  });

  it("adds no editor surface when session creation fails, so a failed create cannot leave an empty panel orphaned in the editor area", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    vi.spyOn(provider, "newSession").mockRejectedValue(new Error("session create failed"));

    await expect(provider.newSessionInEditor()).rejects.toThrow("session create failed");

    expect(vscode.window.createWebviewPanel).not.toHaveBeenCalled();
    expect([...provider.surfaces.values()].filter((s: any) => s.kind === "editor")).toHaveLength(0);
  });
});

describe("editor surface column selection", () => {
  it("uses ViewColumn.Active for the first editor surface", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);

    provider.openSessionInEditor("session-A");

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
      "pi-studio.chatPanelEditor",
      expect.any(String),
      vscode.ViewColumn.Active,
      expect.anything(),
    );
  });

  it("uses the live editor surfaces' max column + 1 for the second and third", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1, 2, 3);

    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    provider.openSessionInEditor("session-C");

    const calls = (vscode.window.createWebviewPanel as any).mock.calls;
    expect(calls[0][2]).toBe(vscode.ViewColumn.Active);
    expect(calls[1][2]).toBe(2);
    expect(calls[2][2]).toBe(3);
  });

  it("clamps the requested column at the configured maximum", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1, 2, 3, 4, 4);

    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    provider.openSessionInEditor("session-C");
    provider.openSessionInEditor("session-D");
    provider.openSessionInEditor("session-E");

    const calls = (vscode.window.createWebviewPanel as any).mock.calls;
    expect(calls[4][2]).toBe(4);
  });
});

describe("surface titles follow the displayed session's tab name", () => {
  it("titles a newly created editor surface after its session's tab name", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A", "My Session");
    const [panel] = queuePanels(1);

    provider.openSessionInEditor("session-A");

    expect(panel.title).toBe("My Session");
  });

  it("setWebViewTitle reaches every surface displaying the session, not just one", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A", "Session A");
    queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    const editorA = provider.surfaces.get(provider.editorSurfaceBySession.get("session-A"));
    const editorB = provider.surfaces.get(provider.editorSurfaceBySession.get("session-B"));
    const sidebarWebview = { postMessage: vi.fn() };
    const sidebarHost = { webview: sidebarWebview, setTitle: vi.fn() };
    provider.surfaces.set("surface-sidebar", {
      id: "surface-sidebar",
      host: sidebarHost,
      subscriptions: [],
      initSeen: false,
      kind: "sidebar",
    });
    provider.sidebarSurfaceId = "surface-sidebar";
    const uiContext = provider.buildSessionUiContext("session-A", { extStatus: new Map() });

    uiContext.setWebViewTitle("Renamed A");

    expect(editorA.panel.title).toBe("Renamed A");
    expect(sidebarHost.setTitle).toHaveBeenCalledWith("Renamed A");
    expect(editorB.panel.title).not.toBe("Renamed A");
  });

  it("retitles every live surface after the active tab changes", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A", "Session A");
    queuePanels(1);
    provider.openSessionInEditor("session-A");
    const editorA = provider.surfaces.get(provider.editorSurfaceBySession.get("session-A"));
    editorA.panel.title = "";

    provider.syncSurfaceTitles();

    expect(editorA.panel.title).toBe("Session A");
  });
});

describe("editor surface x is a non-destructive hide (S7)", () => {
  it("removes only the closed surface's own record, leaving the session and other surfaces live", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    const [panel] = queuePanels(1);

    provider.openSessionInEditor("session-A");
    const editorId = provider.editorSurfaceBySession.get("session-A");
    const disposeAllSpy = vi.spyOn(provider.sessionTabRegistry, "disposeAll");

    panel.dispose();

    expect(provider.surfaces.has(editorId)).toBe(false);
    expect(provider.editorSurfaceBySession.has("session-A")).toBe(false);
    expect(provider.sidebarSurfaceId).toBeDefined();
    expect(provider.surfaces.has(provider.sidebarSurfaceId)).toBe(true);
    expect(disposeAllSpy).not.toHaveBeenCalled();
  });

  it("leaves an in-flight dialog unresolved when another surface is still live to answer it", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    const [panel] = queuePanels(1);
    provider.openSessionInEditor("session-A");
    provider.lastActiveSurfaceId = provider.editorSurfaceBySession.get("session-A");
    const answered = provider.confirmViaWebView("close me?", ["OK"]);
    let settledWhileSidebarStillLive = false;
    void answered.then(() => {
      settledWhileSidebarStillLive = true;
    });
    const disposeAllSpy = vi.spyOn(provider.sessionTabRegistry, "disposeAll");

    panel.dispose();
    await Promise.resolve();
    await Promise.resolve();

    expect(settledWhileSidebarStillLive).toBe(false);
    expect(disposeAllSpy).not.toHaveBeenCalled();
    view.fireDispose();
    expect(await answered).toBeNull();
  });
});

describe("dialog owner matching rejects a surface displaying a different session (P1/P2, U-A2)", () => {
  function twoSessionFixture(provider: any): { view: any; originB: string } {
    setActiveSession(provider, "session-A");
    provider.sessionTabRegistry.sessionRegistry.set("session-A", { sessionId: "session-A" });
    provider.sessionTabRegistry.sessionRegistry.set("session-B", { sessionId: "session-B" });
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    queuePanels(1);
    provider.openSessionInEditor("session-B");
    const originB = provider.editorSurfaceBySession.get("session-B");
    return { view, originB };
  }

  it("P1: a confirm opened while session A is active is not resolved by an editor surface displaying session B", async () => {
    const provider = makeProvider();
    const { view, originB } = twoSessionFixture(provider);

    const answered = provider.confirmViaWebView("delete?", ["Yes", "No"]);
    let settled = false;
    void answered.then(() => {
      settled = true;
    });
    const confirmEvent = view.webview.postMessage.mock.calls
      .map(([e]: any) => e)
      .find((e: any) => e.kind === "confirm");

    await provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: confirmEvent.confirmId,
      choice: "Yes",
      origin: originB,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);
  });

  it("P2: the same confirm IS resolved by a different surface displaying session A (the sidebar) — P1's control arm", async () => {
    const provider = makeProvider();
    const { view } = twoSessionFixture(provider);

    const answered = provider.confirmViaWebView("delete?", ["Yes", "No"]);
    const confirmEvent = view.webview.postMessage.mock.calls
      .map(([e]: any) => e)
      .find((e: any) => e.kind === "confirm");

    await provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: confirmEvent.confirmId,
      choice: "Yes",
      origin: provider.sidebarSurfaceId,
    });

    expect(await answered).toBe("Yes");
  });
});

describe("U-O10: an owner dialog with no displaying surface never moves to another session's face, and never parks without a tab", () => {
  it("O10-1: confirmViaWebView resolves immediately, without reaching the active session's surface, when the owner (a faceless background session) has neither a surface nor a tab", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});

    const answered = provider.confirmViaWebView("proceed?", ["Yes", "No"], undefined, "session-B");

    expect(await answered).toBeNull();
    const confirmEvent = view.webview.postMessage.mock.calls
      .map(([e]: any) => e)
      .find((e: any) => e.kind === "confirm");
    expect(confirmEvent).toBeUndefined();
  });

  it("O10-2: an owner that DOES have its own surface is still addressed directly, not redirected to active — O10-1's control arm", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    queuePanels(1);
    provider.openSessionInEditor("session-B");
    const editorB = provider.surfaces.get(provider.editorSurfaceBySession.get("session-B"));

    provider.confirmViaWebView("proceed?", ["Yes", "No"], undefined, "session-B");

    expect(editorB.host.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(view.webview.postMessage).not.toHaveBeenCalled();
  });

  it("O10-3: resolves immediately instead of parking when neither the owner nor the (nonexistent) active session has a face, with a live faceless sidebar surface present", async () => {
    const provider = makeProvider();
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});

    const answered = provider.confirmViaWebView("proceed?", ["Yes", "No"], undefined, "session-B");

    expect(await answered).toBeNull();
    expect(view.webview.postMessage).not.toHaveBeenCalled();
  });

  it("O10-7: resolves immediately instead of parking when the active session itself has no live surface (only an unrelated editor surface is open)", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-C");

    const answered = provider.confirmViaWebView("proceed?", ["Yes", "No"], undefined, "session-B");

    expect(await answered).toBeNull();
  });

  it("O10-8: resolves immediately instead of parking when owner equals the active session id but the active session has no live surface", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-C");

    const answered = provider.confirmViaWebView("proceed?", ["Yes", "No"], undefined, "session-A");

    expect(await answered).toBeNull();
  });

  it("O10-4: inputViaWebView resolves immediately the same way as confirmViaWebView", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});

    const answered = provider.inputViaWebView("name?", "", true, false, undefined, "session-B");

    expect(await answered).toBeNull();
    const inputEvent = view.webview.postMessage.mock.calls
      .map(([e]: any) => e)
      .find((e: any) => e.kind === "input");
    expect(inputEvent).toBeUndefined();
  });

  it("O10-5: selectViaWebView resolves immediately the same way as confirmViaWebView", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});

    const answered = provider.selectViaWebView("picker", "Pick", [], undefined, "session-B");

    expect(await answered).toBeNull();
    const listEvent = view.webview.postMessage.mock.calls
      .map(([e]: any) => e)
      .find((e: any) => e.kind === "item_list");
    expect(listEvent).toBeUndefined();
  });

  it("O10-6 (applied beyond the unit's named scope — see change report): editorViaWebView resolves immediately the same way, as it has no signal parameter to ever rescue a park", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});

    const answered = provider.editorViaWebView("edit", "value", "session-B");

    expect(await answered).toBeNull();
    const inputEvent = view.webview.postMessage.mock.calls
      .map(([e]: any) => e)
      .find((e: any) => e.kind === "input");
    expect(inputEvent).toBeUndefined();
  });
});

describe("R-8b: an ownerless dialog parked on an unreachable active session warns instead of failing silently", () => {
  it("R8b-1: confirmViaWebView warns once, does not reach the unrelated editor surface, and leaves the promise pending", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-C");
    const editorC = provider.surfaces.get(provider.editorSurfaceBySession.get("session-C"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    provider.confirmViaWebView("proceed?", ["Yes", "No"]);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('parked: no surface displays session "session-A" (confirm)'),
    );
    expect(editorC.host.webview.postMessage).not.toHaveBeenCalled();
    expect(provider.dialogsByOwner.get("session-A").confirms.size).toBe(1);
    warnSpy.mockRestore();
  });

  it("R8b-2: adding a sidebar surface that displays the active session suppresses the warn and reaches that surface instead — R8b-1's control arm", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-C");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    provider.confirmViaWebView("proceed?", ["Yes", "No"]);

    expect(warnSpy).not.toHaveBeenCalled();
    const confirmEvent = view.webview.postMessage.mock.calls
      .map(([e]: any) => e)
      .find((e: any) => e.kind === "confirm");
    expect(confirmEvent).toBeDefined();
    warnSpy.mockRestore();
  });

  it("R8b-3: selectViaWebView warns the same way as confirmViaWebView when ownerless and parked", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-C");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    provider.selectViaWebView("picker", "Pick", []);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('parked: no surface displays session "session-A" (select)'),
    );
    warnSpy.mockRestore();
  });
});

describe("supersede stays within one session's dialogs (P3/P4, U-A2)", () => {
  it("P3: two different sessions can each have a pending confirm; opening the second does not supersede the first", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});

    const answeredA = provider.confirmViaWebView("A?", ["Yes", "No"]);
    let settledA = false;
    void answeredA.then(() => {
      settledA = true;
    });

    setActiveSession(provider, "session-B");
    provider.confirmViaWebView("B?", ["Yes", "No"]);
    await Promise.resolve();

    expect(settledA).toBe(false);
    expect(provider.dialogsByOwner.get("session-A").confirms.size).toBe(1);
    expect(provider.dialogsByOwner.get("session-B").confirms.size).toBe(1);
  });

  it("P4: a second confirm for the same session still supersedes the first — P3's control arm", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});

    const first = provider.confirmViaWebView("first?", ["Yes", "No"]);
    provider.confirmViaWebView("second?", ["Yes", "No"]);

    expect(await first).toBeNull();
    expect(provider.dialogsByOwner.get("session-A").confirms.size).toBe(1);
  });
});

describe("resume picker state is owner-separated (P5/P5c, U-B)", () => {
  function makeSessionInfo(id: string, path: string): any {
    return {
      path,
      id,
      cwd: "",
      created: new Date(1),
      modified: new Date(1),
      messageCount: 1,
      firstMessage: `msg-${id}`,
      allMessagesText: `msg-${id}`,
    };
  }

  function twoSessionEditorFixture(provider: any): { originA: string; originB: string } {
    setActiveSession(provider, "session-A");
    provider.sessionTabRegistry.sessionRegistry.set("session-A", { sessionId: "session-A" });
    provider.sessionTabRegistry.sessionRegistry.set("session-B", { sessionId: "session-B" });
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    const originA = provider.editorSurfaceBySession.get("session-A");
    const originB = provider.editorSurfaceBySession.get("session-B");
    return { originA, originB };
  }

  it("answering a picker closes it on every surface showing that session, not just the one that answered", async () => {
    const provider = makeProvider();
    const { originA } = twoSessionEditorFixture(provider);
    const sidebarPosts = provider.surfaces.get(provider.sidebarSurfaceId).host.webview.postMessage;
    const editorAPosts = provider.surfaces.get(originA).host.webview.postMessage;

    setActiveSession(provider, "session-A");
    (SessionManager.list as any).mockResolvedValueOnce([makeSessionInfo("sess-a1", "/a1")]);
    await provider.showSessionQuickPick();
    sidebarPosts.mockClear();
    editorAPosts.mockClear();

    await provider.commandRoutes.pick_item({
      kind: "pick_item",
      pickerId: "resume",
      itemId: "__cancel__",
      origin: originA,
    });

    const dismissals = (posts: any) =>
      posts.mock.calls.map((c: any[]) => c[0]).filter((e: any) => e.kind === "dismiss_dialog");
    expect(
      dismissals(editorAPosts),
      "the surface that answered still gets the dismissal, since the host is the only layer that knows the dialog is over",
    ).toEqual([{ kind: "dismiss_dialog", dialogId: "resume" }]);
    expect(
      dismissals(sidebarPosts),
      "the sidebar shows the same session, so it was given the same picker and must be told to drop it",
    ).toEqual([{ kind: "dismiss_dialog", dialogId: "resume" }]);
  });

  it("does not close a picker on a surface showing a different session", async () => {
    const provider = makeProvider();
    const { originA, originB } = twoSessionEditorFixture(provider);
    const editorBPosts = provider.surfaces.get(originB).host.webview.postMessage;

    setActiveSession(provider, "session-A");
    (SessionManager.list as any).mockResolvedValueOnce([makeSessionInfo("sess-a1", "/a1")]);
    await provider.showSessionQuickPick();
    editorBPosts.mockClear();

    await provider.commandRoutes.pick_item({
      kind: "pick_item",
      pickerId: "resume",
      itemId: "__cancel__",
      origin: originA,
    });

    expect(
      editorBPosts.mock.calls
        .map((c: any[]) => c[0])
        .filter((e: any) => e.kind === "dismiss_dialog"),
    ).toEqual([]);
  });

  it("P5: session-B opening its own resume picker does not wipe session-A's pending resume state", async () => {
    const provider = makeProvider();
    twoSessionEditorFixture(provider);

    setActiveSession(provider, "session-A");
    (SessionManager.list as any).mockResolvedValueOnce([makeSessionInfo("sess-a1", "/a1")]);
    await provider.showSessionQuickPick();

    setActiveSession(provider, "session-B");
    (SessionManager.list as any).mockResolvedValueOnce([makeSessionInfo("sess-b1", "/b1")]);
    await provider.showSessionQuickPick();

    expect(provider.dialogsByOwner.get("session-A").resumeSessionIds.get("/a1")).toBe("sess-a1");
    expect(provider.dialogsByOwner.get("session-A").pickerData.get("resume")?.get("/a1")).toBe(
      "/a1",
    );
    expect(provider.dialogsByOwner.get("session-B").resumeSessionIds.get("/b1")).toBe("sess-b1");
  });

  it("P5: a pick from session-A's own face resolves against session-A's bucket only, leaving session-B's bucket untouched", async () => {
    const provider = makeProvider();
    const { originA } = twoSessionEditorFixture(provider);

    setActiveSession(provider, "session-A");
    (SessionManager.list as any).mockResolvedValueOnce([makeSessionInfo("sess-a1", "/a1")]);
    await provider.showSessionQuickPick();

    setActiveSession(provider, "session-B");
    (SessionManager.list as any).mockResolvedValueOnce([makeSessionInfo("sess-b1", "/b1")]);
    await provider.showSessionQuickPick();

    await provider.commandRoutes.pick_item({
      kind: "pick_item",
      pickerId: "resume",
      itemId: "/a1",
      origin: originA,
    });

    expect(provider.dialogsByOwner.get("session-A").pickerData.has("resume")).toBe(false);
    expect(provider.dialogsByOwner.get("session-B").pickerData.get("resume")?.get("/b1")).toBe(
      "/b1",
    );
    expect(provider.dialogsByOwner.get("session-B").resumeSessionIds.get("/b1")).toBe("sess-b1");
  });

  it("P5c: a second resume picker for the same owner replaces the first — P5's control arm", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});

    (SessionManager.list as any).mockResolvedValueOnce([makeSessionInfo("sess-first", "/first")]);
    await provider.showSessionQuickPick();
    expect(provider.dialogsByOwner.get("session-A").resumeSessionIds.get("/first")).toBe(
      "sess-first",
    );

    (SessionManager.list as any).mockResolvedValueOnce([makeSessionInfo("sess-second", "/second")]);
    await provider.showSessionQuickPick();

    expect(provider.dialogsByOwner.get("session-A").resumeSessionIds.has("/first")).toBe(false);
    expect(provider.dialogsByOwner.get("session-A").resumeSessionIds.get("/second")).toBe(
      "sess-second",
    );
    expect(provider.dialogsByOwner.get("session-A").pickerData.get("resume")?.has("/first")).toBe(
      false,
    );
    expect(provider.dialogsByOwner.get("session-A").pickerData.get("resume")?.get("/second")).toBe(
      "/second",
    );
  });
});

describe("the items of the resume picker", () => {
  function sessionInfo(id: string, path: string, over: Record<string, unknown> = {}): any {
    return {
      path,
      id,
      cwd: "",
      created: new Date(1),
      modified: new Date(1),
      messageCount: 3,
      firstMessage: "fix the parser",
      allMessagesText: "fix the parser",
      ...over,
    };
  }

  async function showPicker(sessions: any[]): Promise<any[]> {
    const provider: any = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    (SessionManager.list as any).mockResolvedValueOnce(sessions);
    await provider.showSessionQuickPick();
    return provider.dialogsByOwner.get("session-A").pickerEvents.get("resume").items;
  }

  it("carries the session id of each item as searchText", async () => {
    const items = await showPicker([
      sessionInfo("0190a1b2-c3d4", "/a1", { name: "Alpha" }),
      sessionInfo("ffee0011-9988", "/b1"),
    ]);

    expect(items.map((i) => [i.id, i.searchText])).toEqual([
      ["/a1", "0190a1b2-c3d4"],
      ["/b1", "ffee0011-9988"],
    ]);
  });

  it("does not show the session id in the label, the description or the detail", async () => {
    const items = await showPicker([sessionInfo("0190a1b2-c3d4", "/a1", { name: "Alpha" })]);

    expect(items).toHaveLength(1);
    expect(items[0].label).toBe("Alpha");
    expect(items[0].detail).toBe("3 messages · fix the parser");
    for (const field of [items[0].label, items[0].description, items[0].detail]) {
      expect(field).not.toContain("0190a1b2");
    }
  });

  it("sends the items with searchText to the surface in the item_list event", async () => {
    const provider: any = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    (SessionManager.list as any).mockResolvedValueOnce([sessionInfo("0190a1b2-c3d4", "/a1")]);
    const posts = provider.surfaces.get(provider.sidebarSurfaceId).host.webview.postMessage;
    posts.mockClear();

    await provider.showSessionQuickPick();

    const lists = posts.mock.calls
      .map((c: any[]) => c[0])
      .filter((e: any) => e.kind === "item_list");
    expect(lists).toHaveLength(1);
    expect(lists[0].pickerId).toBe("resume");
    expect(lists[0].items.map((i: any) => i.searchText)).toEqual(["0190a1b2-c3d4"]);
  });
});

describe("teardown fires exactly when the last surface is gone, regardless of dispose order (S8)", () => {
  it("does not drain or disposeAll while another surface is still live (editor closes first)", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    const [panel] = queuePanels(1);
    provider.openSessionInEditor("session-A");
    const disposeAllSpy = vi.spyOn(provider.sessionTabRegistry, "disposeAll");

    panel.dispose();

    expect(disposeAllSpy).not.toHaveBeenCalled();
    expect(provider.surfaces.size).toBe(1);
  });

  it("does not drain or disposeAll while another surface is still live (sidebar closes first)", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    queuePanels(1);
    provider.openSessionInEditor("session-A");
    const disposeAllSpy = vi.spyOn(provider.sessionTabRegistry, "disposeAll");

    view.fireDispose();

    expect(disposeAllSpy).not.toHaveBeenCalled();
    expect(provider.surfaces.size).toBe(1);
  });

  it("drains pending dialogs and disposeAll once the last surface closes, editor-then-sidebar order", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    const [panel] = queuePanels(1);
    provider.openSessionInEditor("session-A");
    provider.lastActiveSurfaceId = provider.sidebarSurfaceId;
    const answered = provider.confirmViaWebView("still open?", ["OK"]);
    const disposeAllSpy = vi.spyOn(provider.sessionTabRegistry, "disposeAll");

    panel.dispose();
    expect(disposeAllSpy).not.toHaveBeenCalled();
    view.fireDispose();

    expect(disposeAllSpy).toHaveBeenCalledTimes(1);
    expect(provider.surfaces.size).toBe(0);
    expect(await answered).toBeNull();
  });

  it("drains pending dialogs and disposeAll once the last surface closes, sidebar-then-editor order", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    const [panel] = queuePanels(1);
    provider.openSessionInEditor("session-A");
    provider.lastActiveSurfaceId = provider.editorSurfaceBySession.get("session-A");
    const answered = provider.confirmViaWebView("still open?", ["OK"]);
    const disposeAllSpy = vi.spyOn(provider.sessionTabRegistry, "disposeAll");

    view.fireDispose();
    expect(disposeAllSpy).not.toHaveBeenCalled();
    panel.dispose();

    expect(disposeAllSpy).toHaveBeenCalledTimes(1);
    expect(provider.surfaces.size).toBe(0);
    expect(await answered).toBeNull();
  });
});

describe("closing every session when the extension deactivates (A6)", () => {
  function ownSession(provider: any, sessionId: string, close: () => Promise<void>) {
    const session = { sessionId, isStreaming: false, abort: vi.fn(async () => {}) };
    const owner = { services: {}, close: vi.fn(close) };
    provider.sessionOwners.set(session, owner);
    return { session, owner };
  }

  it("closes every registered session with reason quit while a surface is still live, and releases the pending dialogs", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    const answered = provider.confirmViaWebView("still open?", ["OK"]);
    const { session, owner } = ownSession(provider, "session-A", async () => {});
    provider.sessionTabRegistry.sessionRegistry.set("session-A", {
      session,
      sessionId: "session-A",
      unsubscribe: vi.fn(),
      uiContext: { dispose: vi.fn() },
    });
    const disposeAllSpy = vi.spyOn(provider.sessionTabRegistry, "disposeAll");

    await provider.closeAllSessions();

    expect(provider.surfaces.size).toBe(1);
    expect(disposeAllSpy).toHaveBeenCalledTimes(1);
    expect(owner.close.mock.calls).toEqual([["quit", undefined]]);
    expect(provider.sessionTabRegistry.sessionRegistry.size).toBe(0);
    expect(await answered).toBeNull();
  });

  it("settles only after a close that was started earlier without being awaited has settled", async () => {
    const provider = makeProvider();
    let finishClose!: () => void;
    const { session } = ownSession(
      provider,
      "session-closed-tab",
      () =>
        new Promise<void>((resolve) => {
          finishClose = resolve;
        }),
    );
    void provider.closeMainSession(session, "quit");
    let settled = false;

    const closing = provider.closeAllSessions().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    finishClose();
    await closing;

    expect(settled).toBe(true);
    expect(provider.pendingSessionCloses.size).toBe(0);
  });
});

describe("session teardown follows the session's editor surface (S9)", () => {
  it("dropSessionState closes that session's editor surface without touching another session's", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const [panelA, panelB] = queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    const editorBId = provider.editorSurfaceBySession.get("session-B");

    provider.dropSessionState("session-A");

    expect(provider.editorSurfaceBySession.has("session-A")).toBe(false);
    expect(panelA.dispose).toHaveBeenCalledTimes(1);
    expect(provider.editorSurfaceBySession.get("session-B")).toBe(editorBId);
    expect(panelB.dispose).not.toHaveBeenCalled();
  });

  it("is a no-op when the session has no editor surface", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");

    expect(() => provider.dropSessionState("session-with-no-surface")).not.toThrow();
  });

  it("retargetSurface re-keys the editor surface's sessionId and the session index (I4)", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-A");
    const surfaceId = provider.editorSurfaceBySession.get("session-A");

    provider.retargetSurface("session-A", "session-A-regenerated");

    expect(provider.editorSurfaceBySession.has("session-A")).toBe(false);
    expect(provider.editorSurfaceBySession.get("session-A-regenerated")).toBe(surfaceId);
    expect(provider.surfaces.get(surfaceId).sessionId).toBe("session-A-regenerated");
  });

  it("retargetSurface is a no-op when the old session has no editor surface", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");

    expect(() => provider.retargetSurface("no-surface", "session-B")).not.toThrow();
    expect(provider.editorSurfaceBySession.has("session-B")).toBe(false);
  });
});

describe("originEntry resolves a background editor surface's own session (S10)", () => {
  it("resolves to the session the editor surface displays, not the active session", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-B");
    const editorBId = provider.editorSurfaceBySession.get("session-B");
    const entryA = { sessionId: "session-A" };
    const entryB = { sessionId: "session-B" };
    provider.sessionTabRegistry.sessionRegistry.set("session-A", entryA);
    provider.sessionTabRegistry.sessionRegistry.set("session-B", entryB);

    expect(provider.originEntry(editorBId)).toBe(entryB);
    expect(provider.originEntry(provider.sidebarSurfaceId)).toBe(entryA);
  });

  it("falls back to the active entry for an unknown origin", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const entryA = { sessionId: "session-A" };
    provider.sessionTabRegistry.sessionRegistry.set("session-A", entryA);

    expect(provider.originEntry("no-such-surface")).toBe(entryA);
    expect(provider.originEntry("")).toBe(entryA);
  });
});

describe("a new surface's first init addresses only that surface and does not drain (S11)", () => {
  function stubRepaintDeps(provider: any): void {
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
    provider.projectSelector.loadProjectIndex = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.restoreProjectFromState = vi.fn();
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
  }

  it("addresses replayExtensionUiState/pushSystemPrompt/pushTabs/pushCommandList/pushUiConfig to the new surface only, and does not drain", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    stubRepaintDeps(provider);
    const drainSpy = vi.spyOn(provider, "drainPendingDialogs");
    const replaySpy = vi.spyOn(provider, "replayExtensionUiState").mockImplementation(() => {});
    const systemPromptSpy = vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    const pushTabsSpy = vi
      .spyOn(provider.sessionTabRegistry, "pushTabs")
      .mockImplementation(() => {});
    const commandListSpy = vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
    const uiConfigSpy = vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});
    const [panel] = queuePanels(1);
    provider.openSessionInEditor("session-B");
    const origin = provider.editorSurfaceBySession.get("session-B");
    const target = { to: "surface", surfaceId: origin };

    await provider.commandRoutes.init({ kind: "init", origin });

    expect(drainSpy).not.toHaveBeenCalled();
    expect(replaySpy).toHaveBeenCalledWith(target, createSessionExtUiCache());
    expect(systemPromptSpy).toHaveBeenCalledWith(target, "session-B");
    expect(pushTabsSpy).toHaveBeenCalledWith(target);
    expect(commandListSpy).toHaveBeenCalledWith(target, "session-B");
    expect(uiConfigSpy).toHaveBeenCalledWith(target);
    expect(provider.pushState).toHaveBeenCalledWith(target, "session-B");
    expect(provider.pushMessages).toHaveBeenCalledWith(target, "session-B");
    void panel;
  });

  it("I2: control arm — the sidebar face's init paints itself with the active sessionId (today's content, D-A)", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    stubRepaintDeps(provider);
    vi.spyOn(provider, "replayExtensionUiState").mockImplementation(() => {});
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
    vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
    vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});
    provider.surfaces.set("surface-sidebar", {
      id: "surface-sidebar",
      host: { webview: { postMessage: vi.fn() } },
      subscriptions: [],
      initSeen: false,
      kind: "sidebar",
    });
    const target = { to: "surface", surfaceId: "surface-sidebar" };

    await provider.commandRoutes.init({ kind: "init", origin: "surface-sidebar" });

    expect(provider.pushState).toHaveBeenCalledWith(target, "session-A");
    expect(provider.pushMessages).toHaveBeenCalledWith(target, "session-A");
  });

  it("delivers the repaint to the new surface's own webview only, not to another live surface", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    stubRepaintDeps(provider);
    const [panel] = queuePanels(1);
    provider.openSessionInEditor("session-B");
    const origin = provider.editorSurfaceBySession.get("session-B");
    const sidebarWebview = { postMessage: vi.fn() };
    provider.surfaces.set("surface-sidebar", {
      id: "surface-sidebar",
      host: { webview: sidebarWebview },
      subscriptions: [],
      initSeen: false,
      kind: "sidebar",
    });
    provider.sidebarSurfaceId = "surface-sidebar";

    await provider.commandRoutes.init({ kind: "init", origin });

    expect(panel.webview.postMessage).toHaveBeenCalled();
    expect(sidebarWebview.postMessage).not.toHaveBeenCalled();
  });

  it("drains pending dialogs on a re-init (initSeen already true) of the same surface", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    stubRepaintDeps(provider);
    vi.spyOn(provider, "replayExtensionUiState").mockImplementation(() => {});
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
    vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
    vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});
    queuePanels(1);
    provider.openSessionInEditor("session-B");
    const origin = provider.editorSurfaceBySession.get("session-B");
    const drainSpy = vi.spyOn(provider, "drainPendingDialogsForOwner");

    await provider.commandRoutes.init({ kind: "init", origin });
    expect(drainSpy).not.toHaveBeenCalled();
    await provider.commandRoutes.init({ kind: "init", origin });

    expect(drainSpy).toHaveBeenCalledTimes(1);
    expect(drainSpy).toHaveBeenCalledWith("session-B");
  });

  it("5: a re-init (initSeen already true) resolves the custom overlay pinned to that surface with undefined; the first init leaves it open", async () => {
    const noise = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
    ];
    try {
      const provider = makeProvider();
      setActiveSession(provider, "session-A");
      stubRepaintDeps(provider);
      vi.spyOn(provider, "replayExtensionUiState").mockImplementation(() => {});
      vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
      vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
      vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
      vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});
      const [panel] = queuePanels(1);
      provider.openSessionInEditor("session-B");
      const origin = provider.editorSurfaceBySession.get("session-B");
      const actual = await vi.importActual<typeof import("./extension-ui-context.ts")>(
        "./extension-ui-context.ts",
      );
      const entry: any = { sessionId: "session-B", uiCache: createSessionExtUiCache() };
      provider.sessionTabRegistry.sessionRegistry.set("session-B", entry);
      entry.uiContext = actual.createExtensionUIContext(
        provider.buildSessionUiContext("session-B", entry.uiCache),
      );
      let settled = false;
      let value: unknown = "unresolved";
      void entry.uiContext
        .custom(() => ({ render: () => ["overlay"], invalidate: () => {}, dispose: () => {} }))
        .then((v: unknown) => {
          settled = true;
          value = v;
        });
      const posted = (kind: string) =>
        panel.webview.postMessage.mock.calls.filter(([m]: any[]) => m.kind === kind);
      const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(posted("ext_custom_open")).toHaveLength(1);

      await provider.commandRoutes.init({ kind: "init", origin });
      await tick();
      expect(settled).toBe(false);
      expect(posted("ext_custom_close")).toEqual([]);

      await provider.commandRoutes.init({ kind: "init", origin });
      await tick();

      expect(settled).toBe(true);
      expect(value).toBeUndefined();
      expect(posted("ext_custom_close")).toHaveLength(1);
    } finally {
      for (const spy of noise) spy.mockRestore();
    }
  });
});

describe("pushState/pushMessages fall back to the active session for an unregistered sessionId (M-4)", () => {
  it("pushMessages(target, sessionId) with no matching sessionRegistry entry warns once and still posts the active session's history, instead of silently no-op'ing", () => {
    const provider = makeProvider();
    provider.checkpointManager.pushToolCheckpointMap = vi.fn();
    setActiveSession(provider, "session-A");
    const sessionManager = {
      getBranch: () => [],
      buildContextEntries: () => [],
      getEntries: () => [],
      getEntryCount: () => 0,
      getLeafId: () => null,
    };
    Object.defineProperty(provider, "session", {
      configurable: true,
      get: () => ({ sessionManager }),
    });
    const posted = vi.fn();
    provider.postEvent = posted;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const target = { to: "activeSurface" } as const;

    provider.pushMessages(target, "session-missing");

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(posted).toHaveBeenCalledWith(
      target,
      expect.objectContaining({ kind: "history", data: [], entryIds: [] }),
    );
    warnSpy.mockRestore();
  });
});

describe("a tab switch from a background surface repaints the switched-to session, not the clicked surface (S12)", () => {
  it('addresses all 6 repaint calls to {to:"session", 切替後 sessionId}, through the real host glue (not a mock that drops the argument)', () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-B");
    const clearSpy = vi.spyOn(provider, "clearExtensionUiState");
    const replaySpy = vi.spyOn(provider, "replayExtensionUiState");
    const postEventSpy = vi.spyOn(provider, "postEvent");
    const messagesSpy = vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    const stateSpy = vi.spyOn(provider, "pushState").mockImplementation(() => {});
    const systemPromptSpy = vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});

    (provider.sessionTabRegistry as any).setActiveTab("session-C");

    const target = { to: "session", sessionId: "session-C" };
    expect(clearSpy).toHaveBeenCalledWith(undefined, target);
    expect(replaySpy).toHaveBeenCalledWith(target);
    expect(postEventSpy).toHaveBeenCalledWith(target, { kind: "save_tab_view" });
    expect(messagesSpy).toHaveBeenCalledWith(target);
    expect(stateSpy).toHaveBeenCalledWith(target);
    expect(systemPromptSpy).toHaveBeenCalledWith(target, "session-C");
  });

  it("end-to-end: surface P (the clicked surface, displaying session-B) receives only the stale tabs list on a switch to session-C, never the repaint; sidebar and C's editor surface receive the repaint, and each gets exactly one tabs message (P9, D-1)", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-B");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    const [panelB, panelC] = queuePanels(1, 2);
    provider.openSessionInEditor("session-B");
    provider.openSessionInEditor("session-C");
    const surfaceP = provider.editorSurfaceBySession.get("session-B");
    provider.lastActiveSurfaceId = surfaceP;
    const sidebarWebview = provider.surfaces.get(provider.sidebarSurfaceId).host.webview;
    (panelB.webview.postMessage as any).mockClear();
    (panelC.webview.postMessage as any).mockClear();
    (sidebarWebview.postMessage as any).mockClear();

    (provider.sessionTabRegistry as any).setActiveTab("session-C");

    const pKinds = (panelB.webview.postMessage as any).mock.calls.map((c: any[]) => c[0]?.kind);
    expect(pKinds).toEqual(["tabs"]);
    expect(panelC.webview.postMessage).toHaveBeenCalled();
    expect(sidebarWebview.postMessage).toHaveBeenCalled();
    expect(provider.surfaces.get(surfaceP).sessionId).toBe("session-B");

    const cKinds = (panelC.webview.postMessage as any).mock.calls.map((c: any[]) => c[0]?.kind);
    const sidebarKinds = (sidebarWebview.postMessage as any).mock.calls.map(
      (c: any[]) => c[0]?.kind,
    );
    expect(cKinds.filter((k: unknown) => k === "tabs")).toHaveLength(1);
    expect(sidebarKinds.filter((k: unknown) => k === "tabs")).toHaveLength(1);
  });

  it("sends save_tab_view, then the history and the snapshot, before the tabs list, so the page restores after the new content has arrived", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-B");
    const postEventSpy = vi.spyOn(provider, "postEvent");
    const messagesSpy = vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    const stateSpy = vi.spyOn(provider, "pushState").mockImplementation(() => {});
    const tabsSpy = vi.spyOn(provider.sessionTabRegistry, "pushTabs");

    (provider.sessionTabRegistry as any).setActiveTab("session-C");

    const saveIndex = postEventSpy.mock.calls.findIndex(
      (c: any[]) => c[1]?.kind === "save_tab_view",
    );
    expect(saveIndex, "save_tab_view is posted").toBeGreaterThanOrEqual(0);
    expect(messagesSpy).toHaveBeenCalled();
    expect(stateSpy).toHaveBeenCalled();
    expect(tabsSpy).toHaveBeenCalled();
    const saveOrder = postEventSpy.mock.invocationCallOrder[saveIndex]!;
    const messagesOrder = messagesSpy.mock.invocationCallOrder[0]!;
    const stateOrder = stateSpy.mock.invocationCallOrder[0]!;
    const tabsOrder = tabsSpy.mock.invocationCallOrder[0]!;
    expect(saveOrder).toBeLessThan(messagesOrder);
    expect(messagesOrder).toBeLessThan(tabsOrder);
    expect(stateOrder).toBeLessThan(tabsOrder);
  });
});

describe('{to:"allSurfaces"} reaches every live surface (S13)', () => {
  it("delivers to the sidebar and every live editor surface", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const view = makeFakeWebviewView();
    provider.resolveWebviewView(view, {}, {});
    const [panelA, panelB] = queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    const sidebarWebview = provider.surfaces.get(provider.sidebarSurfaceId).host.webview;
    (panelA.webview.postMessage as any).mockClear();
    (panelB.webview.postMessage as any).mockClear();
    (sidebarWebview.postMessage as any).mockClear();

    (provider as any).deliver(
      { to: "allSurfaces" },
      { kind: "system_prompt", text: "", hidden: true },
    );

    expect(panelA.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(panelB.webview.postMessage).toHaveBeenCalledTimes(1);
    expect(sidebarWebview.postMessage).toHaveBeenCalledTimes(1);
  });

  it("is addressed (no warn) even with zero live surfaces", () => {
    const provider = makeProvider();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(() =>
      (provider as any).deliver(
        { to: "allSurfaces" },
        { kind: "system_prompt", text: "", hidden: true },
      ),
    ).not.toThrow();

    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

function lastChatEditorActive(): boolean | undefined {
  const calls = (vscode.commands.executeCommand as any).mock.calls.filter(
    (c: any[]) => c[0] === "setContext" && c[1] === "pi-studio.chatEditorActive",
  );
  return calls.at(-1)?.[2];
}

describe("chatEditorActive recomputes from the live surface set, not the last viewState event (S14)", () => {
  it("stays true when the gains-focus event on B fires before the loses-focus event on A", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const [panelA, panelB] = queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    (vscode.commands.executeCommand as any).mockClear();

    panelB.fireViewState(true);
    panelA.fireViewState(false);

    expect(lastChatEditorActive()).toBe(true);
  });

  it("stays true when the loses-focus event on A fires before the gains-focus event on B", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const [panelA, panelB] = queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    (vscode.commands.executeCommand as any).mockClear();

    panelA.fireViewState(false);
    panelB.fireViewState(true);

    expect(lastChatEditorActive()).toBe(true);
  });
});

describe("the last editor surface closing drops chatEditorActive to false (S15)", () => {
  it("stays true while one editor surface remains, then false once the last one closes", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const [panelA, panelB] = queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    (vscode.commands.executeCommand as any).mockClear();

    panelA.dispose();
    expect(lastChatEditorActive()).toBe(true);

    panelB.dispose();
    expect(lastChatEditorActive()).toBe(false);
  });
});

function lastOverlayActive(): boolean | undefined {
  const calls = (vscode.commands.executeCommand as any).mock.calls.filter(
    (c: any[]) => c[0] === "setContext" && c[1] === "pi-studio.overlayActive",
  );
  return calls.at(-1)?.[2];
}

describe("overlayActive means the focused face's own overlay state, not the last reporter's (P6/P6c, U-C)", () => {
  function twoFocusableEditorsFixture(provider: any): {
    panelA: any;
    panelB: any;
    surfaceA: string;
    surfaceB: string;
  } {
    setActiveSession(provider, "session-A");
    const [panelA, panelB] = queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    const surfaceA = provider.editorSurfaceBySession.get("session-A");
    const surfaceB = provider.editorSurfaceBySession.get("session-B");
    (vscode.commands.executeCommand as any).mockClear();
    return { panelA, panelB, surfaceA, surfaceB };
  }

  it("P6: A has overlay open and B does not — overlayActive is false while B has focus", async () => {
    const provider = makeProvider();
    const { panelA, panelB, surfaceA } = twoFocusableEditorsFixture(provider);

    panelA.fireViewState(false);
    panelB.fireViewState(true);
    await provider.commandRoutes.overlay_focus({
      kind: "overlay_focus",
      origin: surfaceA,
      active: true,
    });

    expect(lastOverlayActive()).toBe(false);
  });

  it("P6c: A has overlay open and A has focus — overlayActive is true (P6's control arm)", async () => {
    const provider = makeProvider();
    const { panelA, panelB, surfaceA } = twoFocusableEditorsFixture(provider);

    panelB.fireViewState(false);
    panelA.fireViewState(true);
    await provider.commandRoutes.overlay_focus({
      kind: "overlay_focus",
      origin: surfaceA,
      active: true,
    });

    expect(lastOverlayActive()).toBe(true);
  });
});

describe("sendOverlayKey reaches only a face that has overlay open (P7, U-C)", () => {
  it("delivers relay_key to the overlay-holding face B, not to A — even though A is activeSurface()'s pre-U-C pick", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const [panelA, panelB] = queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    const surfaceB = provider.editorSurfaceBySession.get("session-B");
    panelA.webview.postMessage.mockClear();
    panelB.webview.postMessage.mockClear();

    await provider.commandRoutes.overlay_focus({
      kind: "overlay_focus",
      origin: surfaceB,
      active: true,
    });
    provider.sendOverlayKey("Enter");

    const eventsTo = (panel: any) =>
      panel.webview.postMessage.mock.calls.map(([e]: any) => e).filter((e: any) => e != null);
    expect(eventsTo(panelB)).toContainEqual({ kind: "relay_key", key: "Enter" });
    expect(eventsTo(panelA)).not.toContainEqual(expect.objectContaining({ kind: "relay_key" }));
  });
});

describe("tool pre-render width is representative per session, not the last globally reported face (P8/P8c, U-D)", () => {
  function stubSession(seenWidths: number[]): any {
    return {
      settingsManager: { getOutputPad: () => 1 },
      getToolDefinition: () => ({
        renderCall: () => ({
          render: (width: number) => {
            seenWidths.push(width);
            return ["rendered"];
          },
        }),
      }),
    };
  }

  it("P8: two faces on different sessions report different widths — each session's tryRenderCall renders at its own face's width, not the other's", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    const originA = provider.editorSurfaceBySession.get("session-A");
    const originB = provider.editorSurfaceBySession.get("session-B");

    await provider.commandRoutes.ext_viewport_width({
      kind: "ext_viewport_width",
      columns: 100,
      origin: originA,
    });
    await provider.commandRoutes.ext_viewport_width({
      kind: "ext_viewport_width",
      columns: 60,
      origin: originB,
    });

    const seenWidths: number[] = [];
    const session = stubSession(seenWidths);

    provider.tryRenderCall(session, "toolX", {}, "call-A", "session-A");
    provider.tryRenderCall(session, "toolX", {}, "call-B", "session-B");

    expect(seenWidths).toEqual([100, 60]);
  });

  it("P8c: a session with a single reporting face renders at that face's own reported width (today's behavior preserved, P8's control arm)", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-A");
    const originA = provider.editorSurfaceBySession.get("session-A");

    await provider.commandRoutes.ext_viewport_width({
      kind: "ext_viewport_width",
      columns: 132,
      origin: originA,
    });

    const seenWidths: number[] = [];
    const session = stubSession(seenWidths);

    provider.tryRenderCall(session, "toolX", {}, "call-A", "session-A");

    expect(seenWidths).toEqual([132]);
  });
});

describe("representativeViewportWidth resolves in an explicit, attach-order-independent sequence (V1/V2, U-P6)", () => {
  const defaultViewportWidth = 80;

  function stubSession(seenWidths: number[]): any {
    return {
      settingsManager: { getOutputPad: () => 1 },
      getToolDefinition: () => ({
        renderCall: () => ({
          render: (width: number) => {
            seenWidths.push(width);
            return ["rendered"];
          },
        }),
      }),
    };
  }

  function attachSidebar(provider: any, width: number | undefined): void {
    provider.surfaces.set("surface-sidebar", {
      id: "surface-sidebar",
      host: { webview: { postMessage: vi.fn() } },
      subscriptions: [],
      initSeen: false,
      kind: "sidebar",
    });
    provider.sidebarSurfaceId = "surface-sidebar";
    if (width !== undefined) provider.viewportWidthBySurface.set("surface-sidebar", width);
  }

  it("V1: the session's own editor face wins over the sidebar's width whichever one attaches first", () => {
    const sidebarFirst = makeProvider();
    setActiveSession(sidebarFirst, "session-A");
    attachSidebar(sidebarFirst, 60);
    queuePanels(1);
    sidebarFirst.openSessionInEditor("session-A");
    const editorIdSidebarFirst = sidebarFirst.editorSurfaceBySession.get("session-A");
    sidebarFirst.viewportWidthBySurface.set(editorIdSidebarFirst, 100);
    const seenSidebarFirst: number[] = [];

    sidebarFirst.tryRenderCall(stubSession(seenSidebarFirst), "toolX", {}, "call-A", "session-A");

    expect(seenSidebarFirst).toEqual([100]);

    const editorFirst = makeProvider();
    setActiveSession(editorFirst, "session-A");
    queuePanels(1);
    editorFirst.openSessionInEditor("session-A");
    const editorIdEditorFirst = editorFirst.editorSurfaceBySession.get("session-A");
    editorFirst.viewportWidthBySurface.set(editorIdEditorFirst, 100);
    attachSidebar(editorFirst, 60);
    const seenEditorFirst: number[] = [];

    editorFirst.tryRenderCall(stubSession(seenEditorFirst), "toolX", {}, "call-A", "session-A");

    expect(seenEditorFirst).toEqual([100]);
  });

  it("V2: falls back to the sidebar's width for a session with no editor face even if the sidebar shows a different session, then to the shared default when the sidebar has none either", () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    attachSidebar(provider, 60);
    const seenWidths: number[] = [];
    const session = stubSession(seenWidths);

    provider.tryRenderCall(session, "toolX", {}, "call-A", "session-B");

    expect(seenWidths).toEqual([60]);

    provider.viewportWidthBySurface.delete("surface-sidebar");

    provider.tryRenderCall(session, "toolX", {}, "call-B", "session-B");

    expect(seenWidths).toEqual([60, defaultViewportWidth]);
  });
});

describe("attachSurface's fault postEvent targets the throwing face itself, not activeSurface() (U-D)", () => {
  it("posts the fault to the face whose onDidReceiveMessage callback threw (session-B's, unfired viewState leaves both panels panelActive:true so activeSurface() would pick session-A's)", async () => {
    const provider = makeProvider();
    setActiveSession(provider, "session-A");
    const [panelA, panelB] = queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    const originB = provider.editorSurfaceBySession.get("session-B");
    const onReceiveB = (panelB.webview.onDidReceiveMessage as any).mock.calls[0][0];
    panelA.webview.postMessage.mockClear();
    panelB.webview.postMessage.mockClear();
    provider.handleCommand = vi.fn(() => Promise.reject(new Error("boom")));

    onReceiveB({ kind: "cancel", origin: originB });
    await Promise.resolve();
    await Promise.resolve();

    const eventsTo = (panel: any) =>
      panel.webview.postMessage.mock.calls.map(([e]: any) => e).filter((e: any) => e != null);
    expect(eventsTo(panelB)).toContainEqual(
      expect.objectContaining({ kind: "fault", error: "Command failed: boom" }),
    );
    expect(eventsTo(panelA)).not.toContainEqual(expect.objectContaining({ kind: "fault" }));
  });
});

describe("deserializeWebviewPanel restores an editor face VS Code revived from a previous session", () => {
  function stubDeserializeDeps(provider: any): void {
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
  }

  function seedTab(
    provider: any,
    tabId: string,
    sessionId: string,
    sessionPath = "/fake/session.jsonl",
  ): void {
    (provider.sessionTabRegistry as any).openTabs.push({
      tabId,
      sessionId,
      sessionPath,
      name: sessionId,
    });
  }

  it("D1: a live tabId hydrates its session and attaches an editor surface for it", async () => {
    const provider = makeProvider();
    stubDeserializeDeps(provider);
    seedTab(provider, "tab-B", "session-B-cold");
    vi.spyOn(provider.sessionTabRegistry, "hydrateTab").mockResolvedValue("session-B");
    const sizeBefore = provider.surfaces.size;
    const panel = makeFakePanel(3);

    await provider.deserializeWebviewPanel(panel, { v: 1, tabId: "tab-B" });

    expect(provider.editorSurfaceBySession.has("session-B")).toBe(true);
    expect(provider.surfaces.size).toBe(sizeBefore + 1);
    expect(panel.dispose).not.toHaveBeenCalled();
  });

  it("D2: no state and an unknown tabId both dispose the panel silently, without attaching a surface and without warning the user (the 'empty tab is ephemeral' fixed point)", async () => {
    (vscode.window.showWarningMessage as any).mockClear();
    const providerA = makeProvider();
    stubDeserializeDeps(providerA);
    const sizeBeforeA = providerA.surfaces.size;
    const panelA = makeFakePanel(1);

    await providerA.deserializeWebviewPanel(panelA, undefined);

    expect(panelA.dispose).toHaveBeenCalledTimes(1);
    expect(providerA.surfaces.size).toBe(sizeBeforeA);

    const providerB = makeProvider();
    stubDeserializeDeps(providerB);
    const sizeBeforeB = providerB.surfaces.size;
    const panelB = makeFakePanel(2);

    await providerB.deserializeWebviewPanel(panelB, { v: 1, tabId: "tab-ghost" });

    expect(panelB.dispose).toHaveBeenCalledTimes(1);
    expect(providerB.surfaces.size).toBe(sizeBeforeB);
    expect(
      vscode.window.showWarningMessage,
      "a panel whose tab was dropped as an empty ephemeral tab disappears quietly by design, so warning here would report an accepted behavior as a failure",
    ).not.toHaveBeenCalled();
  });

  it("D3: a second deserialize for a session that already has a live editor surface reveals it and disposes the new panel (I3)", async () => {
    const provider = makeProvider();
    stubDeserializeDeps(provider);
    seedTab(provider, "tab-B", "session-B-cold");
    vi.spyOn(provider.sessionTabRegistry, "hydrateTab").mockResolvedValue("session-B");
    const panel1 = makeFakePanel(3);
    await provider.deserializeWebviewPanel(panel1, { v: 1, tabId: "tab-B" });
    const sizeAfterFirst = provider.surfaces.size;

    const panel2 = makeFakePanel(4);
    await provider.deserializeWebviewPanel(panel2, { v: 1, tabId: "tab-B" });

    expect(panel1.reveal).toHaveBeenCalledTimes(1);
    expect(panel2.dispose).toHaveBeenCalledTimes(1);
    expect(provider.surfaces.size).toBe(sizeAfterFirst);
  });

  it("D4: does not consult pickEditorColumn — VS Code, not pi-studio, chooses the column for a revived panel", async () => {
    const provider = makeProvider();
    stubDeserializeDeps(provider);
    seedTab(provider, "tab-B", "session-B-cold");
    vi.spyOn(provider.sessionTabRegistry, "hydrateTab").mockResolvedValue("session-B");
    const pickSpy = vi.spyOn(provider, "pickEditorColumn");
    const panel = makeFakePanel(3);

    await provider.deserializeWebviewPanel(panel, { v: 1, tabId: "tab-B" });

    expect(pickSpy).not.toHaveBeenCalled();
  });

  it("D5: control arm — a live tabId (same seedTab/stubDeserializeDeps fixture as D2) does not get its panel disposed", async () => {
    const provider = makeProvider();
    stubDeserializeDeps(provider);
    seedTab(provider, "tab-B", "session-B-cold");
    vi.spyOn(provider.sessionTabRegistry, "hydrateTab").mockResolvedValue("session-B");
    const panel = makeFakePanel(3);

    await provider.deserializeWebviewPanel(panel, { v: 1, tabId: "tab-B" });

    expect(panel.dispose).not.toHaveBeenCalled();
  });

  it("a tab whose session file went missing since last close disposes the panel and warns, instead of vanishing silently", async () => {
    const provider = makeProvider();
    stubDeserializeDeps(provider);
    seedTab(provider, "tab-B", "session-B-cold");
    vi.spyOn(provider.sessionTabRegistry, "hydrateTab").mockResolvedValue(undefined);
    (vscode.window.showWarningMessage as any).mockClear();
    const sizeBefore = provider.surfaces.size;
    const panel = makeFakePanel(3);

    await provider.deserializeWebviewPanel(panel, { v: 1, tabId: "tab-B" });

    expect(panel.dispose).toHaveBeenCalledTimes(1);
    expect(provider.surfaces.size).toBe(sizeBefore);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
  });

  it("a hydrateTab that rejects (a synchronous throw inside adoptEntry's activateEntry) is treated the same as undefined, not left an unhandled rejection", async () => {
    const provider = makeProvider();
    stubDeserializeDeps(provider);
    seedTab(provider, "tab-B", "session-B-cold");
    vi.spyOn(provider.sessionTabRegistry, "hydrateTab").mockRejectedValue(
      new Error("bindExtensions boom"),
    );
    const sizeBefore = provider.surfaces.size;
    const panel = makeFakePanel(3);

    await expect(
      provider.deserializeWebviewPanel(panel, { v: 1, tabId: "tab-B" }),
    ).resolves.toBeUndefined();

    expect(panel.dispose).toHaveBeenCalledTimes(1);
    expect(provider.surfaces.size).toBe(sizeBefore);
  });
});

describe("openChat always brings the sidebar forward, unlike focusChat", () => {
  function setupFocusedEditorFace(provider: any) {
    setActiveSession(provider, "session-A");
    queuePanels(1);
    provider.openSessionInEditor("session-B");
    const face = provider.surfaces.get(provider.editorSurfaceBySession.get("session-B"));
    face.panelActive = true;
    const revealSpy = vi.spyOn(face.host, "reveal");
    (vscode.commands.executeCommand as any).mockClear();
    return revealSpy;
  }

  it("focuses the sidebar view even while a visible editor face would win activeSurface()", () => {
    const provider = makeProvider();
    const revealSpy = setupFocusedEditorFace(provider);

    provider.openChat();

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith("pi-studio.chatPanel.focus");
    expect(revealSpy).not.toHaveBeenCalled();
  });

  it("control arm: focusChat still reveals that same face, so the insert-text callers keep their behavior", () => {
    const provider = makeProvider();
    const revealSpy = setupFocusedEditorFace(provider);

    provider.focusChat();

    expect(revealSpy).toHaveBeenCalledTimes(1);
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith("pi-studio.chatPanel.focus");
  });
});

describe('case "resume" retargets the origin face instead of disposing global active (F2, U-O1)', () => {
  function makeFakeSession(sessionId: string, sessionName?: string): any {
    return {
      sessionId,
      sessionName,
      isStreaming: false,
      messages: [],
      thinkingLevel: undefined,
      getAvailableThinkingLevels: () => [],
      sessionManager: {
        getBranch: () => [],
        buildContextEntries: () => [],
        getEntries: () => [],
        getEntryCount: () => 0,
        getLeafId: () => null,
      },
      bindExtensions: async () => ({}),
      subscribe: () => () => {},
      abort: async () => {},
    };
  }

  function makeBareEntry(sessionId: string): any {
    return {
      sessionId,
      uiCache: createSessionExtUiCache(),
      session: { sessionId, isStreaming: false },
      unsubscribe: () => {},
    };
  }

  function resumeFixture(provider: any): { originA: string; originB: string } {
    provider.sessionTabRegistry._activeSessionId = "session-A";
    provider.sessionTabRegistry.openTabs.push(
      { tabId: "tab-A", sessionId: "session-A", sessionPath: "", name: "Tab A" },
      { tabId: "tab-B", sessionId: "session-B", sessionPath: "", name: "Tab B" },
    );
    provider.sessionTabRegistry.sessionRegistry.set("session-A", makeBareEntry("session-A"));
    provider.sessionTabRegistry.sessionRegistry.set("session-B", makeBareEntry("session-B"));
    queuePanels(1, 2);
    provider.openSessionInEditor("session-A");
    provider.openSessionInEditor("session-B");
    const originA = provider.editorSurfaceBySession.get("session-A");
    const originB = provider.editorSurfaceBySession.get("session-B");
    provider.surfaces.get(originA).panelActive = true;
    provider.surfaces.get(originB).panelActive = false;
    return { originA, originB };
  }

  it("R-1: does not dispose global active session A's editor face when B (background editor origin) resumes an unopened session", async () => {
    const provider = makeProvider();
    const { originA, originB } = resumeFixture(provider);
    const panelA = provider.surfaces.get(originA).panel;
    provider.servicesConfig = {};
    vi.spyOn(provider.sessionTabRegistry, "openSessionFromPath").mockResolvedValue(
      makeFakeSession("session-C"),
    );

    await provider.commandRoutes.pick_item({
      kind: "pick_item",
      pickerId: "resume",
      itemId: "/new-session-path.jsonl",
      origin: originB,
    });

    expect(panelA.dispose).not.toHaveBeenCalled();
  });

  it("R-2: retargets the origin face (B) to the new session id, moving the editorSurfaceBySession index", async () => {
    const provider = makeProvider();
    const { originB } = resumeFixture(provider);
    provider.servicesConfig = {};
    vi.spyOn(provider.sessionTabRegistry, "openSessionFromPath").mockResolvedValue(
      makeFakeSession("session-C"),
    );

    await provider.commandRoutes.pick_item({
      kind: "pick_item",
      pickerId: "resume",
      itemId: "/new-session-path.jsonl",
      origin: originB,
    });

    expect(provider.surfaces.get(originB).sessionId).toBe("session-C");
    expect(provider.editorSurfaceBySession.get("session-C")).toBe(originB);
    expect(provider.editorSurfaceBySession.has("session-B")).toBe(false);
  });

  it("R-3: pushState / pushMessages after retarget reach the new session id without a console.warn drop", async () => {
    const provider = makeProvider();
    const { originB } = resumeFixture(provider);
    provider.servicesConfig = {};
    vi.spyOn(provider.sessionTabRegistry, "openSessionFromPath").mockResolvedValue(
      makeFakeSession("session-C"),
    );
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const postMessage = provider.surfaces.get(originB).host.webview.postMessage;
    postMessage.mockClear();

    await provider.commandRoutes.pick_item({
      kind: "pick_item",
      pickerId: "resume",
      itemId: "/new-session-path.jsonl",
      origin: originB,
    });

    expect(warnSpy).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalled();
  });

  it("K4: the retargeted origin face is retitled with the resumed session's tab name", async () => {
    const provider = makeProvider();
    const { originB } = resumeFixture(provider);
    provider.servicesConfig = {};
    vi.spyOn(provider.sessionTabRegistry, "openSessionFromPath").mockResolvedValue(
      makeFakeSession("session-C", "Resumed C"),
    );
    const panelB = provider.surfaces.get(originB).panel;
    expect(panelB.title, "the title observer reads the attach-time sync").toBe("Tab B");

    await provider.commandRoutes.pick_item({
      kind: "pick_item",
      pickerId: "resume",
      itemId: "/new-session-path.jsonl",
      origin: originB,
    });

    expect(panelB.title).toBe("Resumed C");
  });

  describe("R-4: negative side + control arm", () => {
    it("(i) guard 1: an already-existing face for the resumed session is revealed instead of retargeted; face count does not increase", async () => {
      const provider = makeProvider();
      const { originB } = resumeFixture(provider);
      queuePanels(3);
      provider.openSessionInEditor("session-C");
      const originC = provider.editorSurfaceBySession.get("session-C");
      const panelC = provider.surfaces.get(originC).panel;
      const revealSpy = vi.spyOn(provider.surfaces.get(originC).host, "reveal");
      const faceCountBefore = [...provider.surfaces.values()].filter(
        (s: any) => s.kind === "editor",
      ).length;
      provider.servicesConfig = {};
      vi.spyOn(provider.sessionTabRegistry, "openSessionFromPath").mockResolvedValue(
        makeFakeSession("session-C"),
      );

      await provider.commandRoutes.pick_item({
        kind: "pick_item",
        pickerId: "resume",
        itemId: "/new-session-path.jsonl",
        origin: originB,
      });

      expect(revealSpy).toHaveBeenCalledTimes(1);
      expect(provider.editorSurfaceBySession.get("session-C")).toBe(originC);
      const faceCountAfter = [...provider.surfaces.values()].filter(
        (s: any) => s.kind === "editor",
      ).length;
      expect(faceCountAfter).toBeLessThanOrEqual(faceCountBefore);
      expect(panelC.dispose).not.toHaveBeenCalled();
    });

    it("(ii) guard 2: prevId has a face but no tab -- replaceTabSession is skipped, tab count does not increase (paired with R-2's positive case)", async () => {
      const provider = makeProvider();
      const { originB } = resumeFixture(provider);
      provider.sessionTabRegistry.openTabs = provider.sessionTabRegistry.openTabs.filter(
        (t: any) => t.sessionId !== "session-B",
      );
      const tabCountBefore = provider.sessionTabRegistry.tabs.length;
      provider.servicesConfig = {};
      vi.spyOn(provider.sessionTabRegistry, "openSessionFromPath").mockResolvedValue(
        makeFakeSession("session-C"),
      );
      const replaceSpy = vi.spyOn(provider.sessionTabRegistry, "replaceTabSession");

      await provider.commandRoutes.pick_item({
        kind: "pick_item",
        pickerId: "resume",
        itemId: "/new-session-path.jsonl",
        origin: originB,
      });

      expect(replaceSpy).not.toHaveBeenCalled();
      expect(provider.sessionTabRegistry.tabs.length).toBe(tabCountBefore);
      expect(provider.editorSurfaceBySession.get("session-C")).toBe(originB);
    });
  });
});

describe("sidebar delivery does not gate on WebviewView.visible", () => {
  it("posts to the sidebar webview when addressed to it, even though the view reports not visible", () => {
    const provider = makeProvider();
    const view = makeFakeWebviewView();
    view.visible = false;
    provider.resolveWebviewView(view, {}, {});
    const sidebarId = provider.sidebarSurfaceId;

    provider.deliver({ to: "surface", surfaceId: sidebarId }, { kind: "run_start" });

    expect(view.webview.postMessage).toHaveBeenCalledTimes(1);
  });

  it("does not post to the invisible sidebar webview when the event is addressed to a different surface", () => {
    const provider = makeProvider();
    const view = makeFakeWebviewView();
    view.visible = false;
    provider.resolveWebviewView(view, {}, {});
    queuePanels(1);
    provider.openSessionInEditor("session-other");
    const editorId = provider.editorSurfaceBySession.get("session-other");

    provider.deliver({ to: "surface", surfaceId: editorId }, { kind: "run_start" });

    expect(view.webview.postMessage).not.toHaveBeenCalled();
    expect(provider.surfaces.get(editorId).host.webview.postMessage).toHaveBeenCalledTimes(1);
  });
});

describe("the multi-root primary root picker shows before any session exists", () => {
  const folders = [
    { name: "A", uri: { fsPath: "/ws/A" } },
    { name: "B", uri: { fsPath: "/ws/B" } },
  ];

  async function withFolders<T>(run: () => Promise<T>): Promise<T> {
    const workspace = vscode.workspace as any;
    const saved = workspace.workspaceFolders;
    workspace.workspaceFolders = folders;
    try {
      return await run();
    } finally {
      workspace.workspaceFolders = saved;
    }
  }

  function itemLists(view: any): any[] {
    return view.webview.postMessage.mock.calls
      .map(([e]: any) => e)
      .filter((e: any) => e.kind === "item_list");
  }

  it("posts the picker to the sidebar while no session is active", async () => {
    await withFolders(async () => {
      const provider = makeProvider();
      const view = makeFakeWebviewView();
      provider.resolveWebviewView(view, {}, {});

      void provider.determineSessionCwd();

      const lists = itemLists(view);
      expect(lists).toHaveLength(1);
      expect(lists[0].title).toContain("Select primary workspace root");
      expect(lists[0].items.map((i: any) => i.id)).toEqual(["/ws/A", "/ws/B"]);
    });
  });

  it("resolves to the folder picked through the sidebar's inbound message", async () => {
    await withFolders(async () => {
      const provider = makeProvider();
      const view = makeFakeWebviewView();
      provider.resolveWebviewView(view, {}, {});
      const inbound = view.webview.onDidReceiveMessage.mock.calls[0][0];

      const cwd = provider.determineSessionCwd();
      inbound({
        kind: "pick_item",
        pickerId: itemLists(view)[0].pickerId,
        itemId: "/ws/B",
        origin: provider.sidebarSurfaceId,
      });

      expect(await cwd).toBe("/ws/B");
    });
  });

  it("falls back to the first folder when the picker is dismissed", async () => {
    await withFolders(async () => {
      const provider = makeProvider();
      const view = makeFakeWebviewView();
      provider.resolveWebviewView(view, {}, {});
      const inbound = view.webview.onDidReceiveMessage.mock.calls[0][0];

      const cwd = provider.determineSessionCwd();
      inbound({
        kind: "pick_item",
        pickerId: itemLists(view)[0].pickerId,
        itemId: "__cancel__",
        origin: provider.sidebarSurfaceId,
      });

      expect(await cwd).toBe("/ws/A");
    });
  });

  it("shows the picker on an editor surface when no sidebar is attached", async () => {
    await withFolders(async () => {
      const provider = makeProvider();
      const [panel] = queuePanels(1);
      provider.openSessionInEditor("session-restored");

      const cwd = provider.determineSessionCwd();

      const lists = panel.webview.postMessage.mock.calls
        .map(([e]: any) => e)
        .filter((e: any) => e.kind === "item_list");
      expect(lists).toHaveLength(1);
      const inbound = panel.webview.onDidReceiveMessage.mock.calls[0][0];
      inbound({
        kind: "pick_item",
        pickerId: lists[0].pickerId,
        itemId: "/ws/B",
        origin: provider.editorSurfaceBySession.get("session-restored"),
      });
      expect(await cwd).toBe("/ws/B");
    });
  });
});

describe("replaying a session's extension UI state", () => {
  it("delivers each cached widget with the placement it was set with", () => {
    const provider = makeProvider();
    const cache = createSessionExtUiCache();
    cache.extWidgets.set("below", { lines: ["a"], placement: "belowEditor" });
    cache.extWidgets.set("default", { lines: ["b"] });
    Object.defineProperty(provider, "uiCache", { get: () => cache });
    const deliver = vi.spyOn(provider, "deliver").mockImplementation(() => {});
    const target = { to: "session", sessionId: "session-A" };

    provider.replayExtensionUiState(target);

    const widgets = deliver.mock.calls
      .map(([, event]: any) => event)
      .filter((event: any) => event.kind === "ext_widget");
    expect(widgets).toEqual([
      { kind: "ext_widget", key: "below", lines: ["a"], placement: "belowEditor" },
      { kind: "ext_widget", key: "default", lines: ["b"] },
    ]);
  });
});
