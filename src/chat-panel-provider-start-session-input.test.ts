import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const warn = vscode.window.showWarningMessage as any;
const executeCommand = vscode.commands.executeCommand as any;
const FOCUS = "pi-studio.chatPanel.focus";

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

function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeSidebarView(): any {
  let listener: ((raw: unknown) => void) | undefined;
  const disposeHandlers: Array<() => void> = [];
  return {
    webview: {
      html: "",
      options: {},
      postMessage: vi.fn(),
      asWebviewUri: (u: unknown) => u,
      cspSource: "vscode-resource:",
      onDidReceiveMessage: vi.fn((h: (raw: unknown) => void) => {
        listener = h;
        return { dispose: vi.fn() };
      }),
    },
    title: "",
    show: vi.fn(),
    onDidDispose: vi.fn((h: () => void) => {
      disposeHandlers.push(h);
      return { dispose: vi.fn() };
    }),
    send: (raw: unknown) => listener?.(raw),
  };
}

function makeFakePanel(viewColumn: number): any {
  let disposeHandler: (() => void) | undefined;
  return {
    webview: {
      html: "",
      options: {},
      postMessage: vi.fn(),
      asWebviewUri: (u: unknown) => u,
      cspSource: "vscode-resource:",
      onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() })),
    },
    viewColumn,
    title: "",
    active: true,
    options: { retainContextWhenHidden: true },
    reveal: vi.fn(),
    dispose: vi.fn(() => disposeHandler?.()),
    onDidChangeViewState: vi.fn(() => ({ dispose: vi.fn() })),
    onDidDispose: vi.fn((h: () => void) => {
      disposeHandler = h;
      return { dispose: vi.fn() };
    }),
  };
}

function arrange(options: { services?: boolean } = {}) {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  (provider.sessionTabRegistry as any)._activeSessionId = "session-A";
  const gate = deferred();
  provider.projectSelector.loadProjectIndex = vi.fn(() => gate.promise);
  provider.projectSelector.restoreProjectFromState = vi.fn((_id: string, target: unknown) =>
    provider.postEvent(target, { kind: "project_list" }),
  );
  vi.spyOn(provider, "pushState").mockImplementation(() => {});
  vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
  vi.spyOn(provider, "replayExtensionUiState").mockImplementation(() => {});
  vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
  vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
  vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
  vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});
  vi.spyOn(provider, "ensureSession").mockImplementation(async () => {
    if (options.services !== false) provider.servicesConfig = {};
  });
  const newSession = vi.spyOn(provider, "newSession").mockResolvedValue({ cancelled: false });
  const view = makeSidebarView();
  view.init = () => view.send({ kind: "init", origin: provider.sidebarSurfaceId });
  executeCommand.mockReset();
  executeCommand.mockImplementation((command: string) => {
    if (command === FOCUS && !provider.sidebarSurfaceId) {
      provider.resolveWebviewView(view, {}, {});
    }
    return Promise.resolve();
  });
  warn.mockReset();
  return { provider, gate, newSession, view };
}

function posted(view: any): any[] {
  return view.webview.postMessage.mock.calls.map((c: any[]) => c[0]);
}

function ofKind(view: any, kind: string): any[] {
  return posted(view).filter((m) => m.kind === kind);
}

function focusCalls(): number {
  return executeCommand.mock.calls.filter((c: any[]) => c[0] === FOCUS).length;
}

async function settle(ms = 1000): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

async function readySidebar(world: ReturnType<typeof arrange>): Promise<string> {
  world.provider.resolveWebviewView(world.view, {}, {});
  world.gate.resolve();
  world.view.init();
  await settle(10);
  return world.provider.sidebarSurfaceId;
}

async function openEditor(provider: any, gate: { resolve: () => void }): Promise<any> {
  const panel = makeFakePanel(1);
  (vscode.window.createWebviewPanel as any).mockReset();
  (vscode.window.createWebviewPanel as any).mockImplementationOnce(() => panel);
  provider.openSessionInEditor("session-B");
  const id = provider.editorSurfaceBySession.get("session-B");
  gate.resolve();
  await provider.handleCommand({ kind: "init", origin: id });
  return { id, panel };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("startSessionWithInput waits for the sidebar to finish init, then opens a new session and fills its input", () => {
  it("opens the chat and neither opens a session nor inserts until the sidebar has finished init", async () => {
    const { provider, gate, newSession, view } = arrange();

    const done = provider.startSessionWithInput(() => "pj:p /progress check");
    await settle(10);
    expect(focusCalls()).toBe(1);
    await settle(1000);
    expect(newSession).not.toHaveBeenCalled();
    view.init();
    await settle(1000);

    expect(newSession).not.toHaveBeenCalled();
    expect(ofKind(view, "inject_text")).toHaveLength(0);

    gate.resolve();
    await settle(1000);
    await done;

    expect(newSession).toHaveBeenCalledTimes(1);
    expect(ofKind(view, "inject_text")).toHaveLength(1);
  });

  it("waits for an attached sidebar whose init is still running", async () => {
    const { provider, gate, newSession, view } = arrange();
    provider.resolveWebviewView(view, {}, {});
    view.init();
    await settle(10);

    const done = provider.startSessionWithInput(() => "pj:p /progress check");
    await settle(1000);

    expect(newSession).not.toHaveBeenCalled();
    expect(ofKind(view, "inject_text")).toHaveLength(0);

    gate.resolve();
    await settle(1000);
    await done;

    expect(newSession).toHaveBeenCalledTimes(1);
    expect(ofKind(view, "inject_text")).toEqual([
      { kind: "inject_text", text: "pj:p /progress check" },
    ]);
  });

  it("opens one new session after init and delivers the text to the sidebar after the project list", async () => {
    const { provider, gate, newSession, view } = arrange();

    const done = provider.startSessionWithInput(() => "pj:p /progress check");
    await settle(10);
    view.init();
    gate.resolve();
    await settle(10);

    expect(newSession).toHaveBeenCalledTimes(1);
    expect(ofKind(view, "inject_text")).toHaveLength(0);

    await settle(400);
    await done;

    const kinds = posted(view).map((m) => m.kind);
    expect(ofKind(view, "inject_text")).toEqual([
      { kind: "inject_text", text: "pj:p /progress check" },
    ]);
    expect(kinds.lastIndexOf("project_list")).toBeLessThan(kinds.indexOf("inject_text"));
    expect(focusCalls()).toBe(2);
  });

  it("does not wait when the sidebar has already finished init", async () => {
    const world = arrange();
    await readySidebar(world);
    executeCommand.mockClear();

    const done = world.provider.startSessionWithInput(() => "ready");
    await settle(10);

    expect(world.newSession).toHaveBeenCalledTimes(1);
    expect(focusCalls()).toBe(0);
    expect(ofKind(world.view, "inject_text")).toHaveLength(0);

    await settle(400);
    await done;

    expect(ofKind(world.view, "inject_text")).toEqual([{ kind: "inject_text", text: "ready" }]);
    expect(focusCalls()).toBe(1);
  });

  it("waits for the sidebar and fills it, not an editor surface, when only an editor surface exists", async () => {
    const world = arrange();
    const editor = await openEditor(world.provider, world.gate);

    const done = world.provider.startSessionWithInput(() => "to-sidebar");
    await settle(10);
    expect(world.newSession).not.toHaveBeenCalled();
    world.view.init();
    await settle(500);
    await done;

    expect(ofKind(world.view, "inject_text")).toEqual([
      { kind: "inject_text", text: "to-sidebar" },
    ]);
    expect(
      editor.panel.webview.postMessage.mock.calls.filter((c: any[]) => c[0].kind === "inject_text"),
    ).toHaveLength(0);
  });

  it("fills the sidebar, not the editor surface the user last focused", async () => {
    const world = arrange();
    const editor = await openEditor(world.provider, world.gate);
    world.provider.lastActiveSurfaceId = editor.id;

    const done = world.provider.startSessionWithInput(() => "to-sidebar");
    await settle(10);
    world.view.init();
    await settle(500);
    await done;

    expect(ofKind(world.view, "inject_text")).toEqual([
      { kind: "inject_text", text: "to-sidebar" },
    ]);
    expect(
      editor.panel.webview.postMessage.mock.calls.filter((c: any[]) => c[0].kind === "inject_text"),
    ).toHaveLength(0);
  });

  it("opens one session and inserts only the last text when chosen again while waiting", async () => {
    const { provider, gate, newSession, view } = arrange();

    const first = provider.startSessionWithInput(() => "first");
    await settle(10);
    const second = provider.startSessionWithInput(() => "second");
    await settle(10);
    view.init();
    gate.resolve();
    await settle(500);
    await Promise.all([first, second]);

    expect(newSession).toHaveBeenCalledTimes(1);
    expect(ofKind(view, "inject_text")).toEqual([{ kind: "inject_text", text: "second" }]);
  });

  it("opens one session and inserts only the last text when chosen again during the new session and the delay", async () => {
    const { provider, gate, newSession, view } = arrange();
    const opening = deferred<{ cancelled: boolean }>();
    newSession.mockReturnValue(opening.promise);

    const first = provider.startSessionWithInput(() => "first");
    await settle(10);
    view.init();
    gate.resolve();
    await settle(10);
    expect(newSession).toHaveBeenCalledTimes(1);

    const second = provider.startSessionWithInput(() => "second");
    opening.resolve({ cancelled: false });
    await settle(200);
    const third = provider.startSessionWithInput(() => "third");
    await settle(400);
    await Promise.all([first, second, third]);

    expect(newSession).toHaveBeenCalledTimes(1);
    expect(ofKind(view, "inject_text")).toEqual([{ kind: "inject_text", text: "third" }]);
  });

  it("inserts nothing when opening the new session is cancelled", async () => {
    const world = arrange();
    await readySidebar(world);
    world.newSession.mockResolvedValue({ cancelled: true });
    executeCommand.mockClear();

    await world.provider.startSessionWithInput(() => "cancelled");
    await settle(1000);

    expect(world.newSession).toHaveBeenCalledTimes(1);
    expect(ofKind(world.view, "inject_text")).toHaveLength(0);
    expect(focusCalls()).toBe(0);
  });

  it("warns and does nothing on timeout, ignores a later init, and serves the next choice normally", async () => {
    const { provider, gate, newSession, view } = arrange();

    const done = provider.startSessionWithInput(() => "late");
    await settle(60_000);
    await done;

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("not ready yet");
    expect(newSession).not.toHaveBeenCalled();

    view.init();
    gate.resolve();
    await settle(2000);

    expect(newSession).not.toHaveBeenCalled();
    expect(ofKind(view, "inject_text")).toHaveLength(0);

    const next = provider.startSessionWithInput(() => "next");
    await settle(500);
    await next;

    expect(newSession).toHaveBeenCalledTimes(1);
    expect(ofKind(view, "inject_text")).toEqual([{ kind: "inject_text", text: "next" }]);
  });

  it("warns and opens no session when the sidebar finished init without any session services", async () => {
    const { provider, gate, newSession, view } = arrange({ services: false });

    const done = provider.startSessionWithInput(() => "no-services");
    await settle(10);
    view.init();
    gate.resolve();
    await settle(1000);
    await done;

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("no session");
    expect(newSession).not.toHaveBeenCalled();
    expect(ofKind(view, "inject_text")).toHaveLength(0);
  });

  it("warns and reaches no other surface when the sidebar goes away during the delay, and clears its init mark", async () => {
    const world = arrange();
    const editor = await openEditor(world.provider, world.gate);
    const sidebarId = await readySidebar(world);
    expect(world.provider.initSettledSurfaces.has(sidebarId)).toBe(true);

    const done = world.provider.startSessionWithInput(() => "gone");
    await settle(200);
    world.provider.detachSurface(sidebarId);
    await settle(400);
    await done;

    expect(world.provider.initSettledSurfaces.has(sidebarId)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("was closed");
    expect(ofKind(world.view, "inject_text")).toHaveLength(0);
    expect(
      editor.panel.webview.postMessage.mock.calls.filter((c: any[]) => c[0].kind === "inject_text"),
    ).toHaveLength(0);
  });

  it("leaves no pending text when opening the session throws, and marks only init commands", async () => {
    const world = arrange();
    const sidebarId = await readySidebar(world);
    world.newSession.mockRejectedValueOnce(new Error("boom"));

    await expect(world.provider.startSessionWithInput(() => "x")).rejects.toThrow("boom");
    expect(world.provider.pendingInputBuilder).toBeUndefined();

    const next = world.provider.startSessionWithInput(() => "after");
    await settle(500);
    await next;
    expect(ofKind(world.view, "inject_text")).toEqual([{ kind: "inject_text", text: "after" }]);

    world.provider.detachSurface(sidebarId);
    world.provider.resolveWebviewView(makeSidebarView(), {}, {});
    const freshId = world.provider.sidebarSurfaceId;
    await world.provider.handleCommand({ kind: "surface_focus", origin: freshId });
    expect(world.provider.initSettledSurfaces.has(freshId)).toBe(false);
  });
});
