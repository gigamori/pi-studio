import { describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: (bridge: any) => bridge,
  createStubTheme: () => ({}),
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    showQuickPick: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
    workspaceFolders: [],
  },
  env: { remoteName: undefined, openExternal: vi.fn() },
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
  SessionManager: { list: vi.fn(async () => []), open: vi.fn() },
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
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(): any {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
  provider.projectSelector.loadProjectIndex = vi.fn().mockResolvedValue(undefined);
  provider.projectSelector.restoreProjectFromState = vi.fn();
  vi.spyOn(provider, "pushState").mockImplementation(() => {});
  vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
  vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
  vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
  vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});
  vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
  return provider;
}

interface FakeChannel {
  sent: any[];
  send(text: string): void;
  close(code: number, reason: string): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: () => void): void;
  drop(): void;
}

function fakeChannel(): FakeChannel {
  const closeListeners: (() => void)[] = [];
  const channel: FakeChannel = {
    sent: [],
    send: (text) => {
      const frame = JSON.parse(text);
      if (frame.kind !== "pi_browser_title") channel.sent.push(frame);
    },
    close: () => {},
    onMessage: () => {},
    onClose: (listener) => {
      closeListeners.push(listener);
    },
    drop: () => {
      for (const listener of closeListeners) listener();
    },
  };
  return channel;
}

function seedSession(provider: any, sessionId: string): void {
  const tabId = `tab-${sessionId}`;
  provider.sessionTabRegistry.registry.set(sessionId, {
    session: { sessionId, isStreaming: false, sessionFile: undefined },
    tabId,
    sessionId,
    sessionPath: "",
    unsubscribe: () => {},
    uiCache: createSessionExtUiCache(),
    promptsInFlight: 0,
  });
  provider.sessionTabRegistry.openTabs.push({ tabId, sessionId, sessionPath: "", name: sessionId });
}

function activate(provider: any, sessionId: string): void {
  provider.sessionTabRegistry._activeSessionId = sessionId;
}

function openPage(provider: any, sessionId: string): { id: string; channel: FakeChannel } {
  const before = new Set<string>(provider.surfaces.keys());
  const channel = fakeChannel();
  const tab = provider.sessionTabRegistry.tabs.find((t: any) => t.sessionId === sessionId);
  expect(provider.attachBrowserSurface(channel, tab.tabId)).toBe(true);
  const id = [...provider.surfaces.keys()].find((key) => !before.has(key as string)) as string;
  return { id, channel };
}

function fakeSidebar(provider: any): { id: string; webview: { postMessage: any } } {
  const webview = { postMessage: vi.fn() };
  const id = "sidebar-face";
  provider.surfaces.set(id, {
    id,
    host: {
      kind: "sidebar",
      webview,
      setTitle: vi.fn(),
      reveal: vi.fn(),
      onDidDispose: () => ({ dispose: () => {} }),
    },
    subscriptions: [],
    initSeen: false,
    kind: "sidebar",
  });
  provider.sidebarSurfaceId = id;
  return { id, webview };
}

function init(provider: any, origin: string): Promise<void> {
  return provider.commandRoutes.init({ kind: "init", origin });
}

function answerConfirm(provider: any, confirmId: string, choice: string | null, origin: string) {
  provider.commandRoutes.confirm_result({ kind: "confirm_result", confirmId, choice, origin });
}

const ofKind = (messages: any[], kind: string): any[] => messages.filter((m) => m.kind === kind);

function sessionInfo(id: string, path: string): any {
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

function twoPages(provider: any): {
  first: { id: string; channel: FakeChannel };
  second: { id: string; channel: FakeChannel };
} {
  seedSession(provider, "session-B");
  const first = openPage(provider, "session-B");
  const second = openPage(provider, "session-B");
  return { first, second };
}

describe("a dialog that waits for an answer when a face of its session attaches later", () => {
  it("is sent to the page that sends init, under the id it was posted with", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    const answer = provider.confirmViaWebView("Proceed?", ["Yes", "No"], undefined, "session-B");
    const asked = ofKind(first.channel.sent, "confirm")[0];
    const second = openPage(provider, "session-B");
    expect(ofKind(second.channel.sent, "confirm")).toEqual([]);

    await init(provider, second.id);

    expect(ofKind(second.channel.sent, "confirm")).toEqual([asked]);
    answerConfirm(provider, asked.confirmId, "Yes", second.id);
    await expect(answer).resolves.toBe("Yes");
  });

  it("is sent again, under the same id, to a page that attached before it was posted", async () => {
    const provider = makeProvider();
    const { first, second } = twoPages(provider);
    const answer = provider.confirmViaWebView("Proceed?", ["Yes", "No"], undefined, "session-B");
    const asked = ofKind(first.channel.sent, "confirm")[0];

    await init(provider, second.id);

    expect(ofKind(second.channel.sent, "confirm")).toEqual([asked, asked]);
    answerConfirm(provider, asked.confirmId, "Yes", second.id);
    await expect(answer).resolves.toBe("Yes");
  });

  it("is sent for a text input, an editor and a list as each was posted", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    void provider.inputViaWebView("Name?", "here", false, true, undefined, "session-B");
    void provider.editorViaWebView("Edit", "draft", "session-B");
    void provider.selectViaWebView(
      "which",
      "Which?",
      [{ id: "a", label: "a" }],
      undefined,
      "session-B",
    );
    const second = openPage(provider, "session-B");

    await init(provider, second.id);

    const posted = first.channel.sent.filter((m) => ["input", "item_list"].includes(m.kind));
    const replayed = second.channel.sent.filter((m) => ["input", "item_list"].includes(m.kind));
    expect(posted).toHaveLength(3);
    expect(replayed).toHaveLength(2);
    expect(replayed).toContainEqual(posted.find((m) => m.kind === "item_list"));
    expect(replayed).toContainEqual(posted.find((m) => m.kind === "input" && m.multiline));
  });

  it("is sent in its latest form when a newer one of the same session replaced it", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    const older = provider.confirmViaWebView("First?", ["Yes"], undefined, "session-B");
    void provider.confirmViaWebView("Second?", ["Yes"], undefined, "session-B");
    const second = openPage(provider, "session-B");

    await init(provider, second.id);

    await expect(older).resolves.toBeNull();
    const asked = ofKind(first.channel.sent, "confirm");
    expect(asked).toHaveLength(2);
    expect(ofKind(second.channel.sent, "confirm")).toEqual([asked[1]]);
  });

  it("is not sent when it belongs to another session", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    void provider.confirmViaWebView("Proceed in A?", ["Yes"], undefined, "session-A");
    const sentToSidebar = sidebar.webview.postMessage.mock.calls.map((c: any[]) => c[0]);
    expect(ofKind(sentToSidebar, "confirm")).toHaveLength(1);
    const page = openPage(provider, "session-B");

    await init(provider, page.id);

    expect(ofKind(page.channel.sent, "confirm")).toEqual([]);
  });

  it("is not sent once it was answered", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    const answer = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");
    const asked = ofKind(first.channel.sent, "confirm")[0];
    answerConfirm(provider, asked.confirmId, "Yes", first.id);
    await expect(answer).resolves.toBe("Yes");
    const second = openPage(provider, "session-B");

    await init(provider, second.id);

    expect(ofKind(second.channel.sent, "confirm")).toEqual([]);
  });

  it("is not sent once its work was aborted", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    openPage(provider, "session-B");
    const controller = new AbortController();
    const answer = provider.confirmViaWebView("Proceed?", ["Yes"], controller.signal, "session-B");
    controller.abort();
    await expect(answer).resolves.toBeNull();
    const second = openPage(provider, "session-B");

    await init(provider, second.id);

    expect(ofKind(second.channel.sent, "confirm")).toEqual([]);
  });

  it("is not sent to a page that sends init a second time, and it settles as cancelled instead", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    const answer = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");
    const asked = ofKind(first.channel.sent, "confirm")[0];
    const second = openPage(provider, "session-B");
    await init(provider, second.id);
    expect(ofKind(second.channel.sent, "confirm")).toEqual([asked]);
    let settled = false;
    void answer.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await init(provider, second.id);

    await expect(answer).resolves.toBeNull();
    expect(ofKind(second.channel.sent, "confirm")).toEqual([asked]);
  });

  it("takes the first answer of the two pages that hold it, and a late answer of the other changes nothing", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    const answer = provider.confirmViaWebView("Proceed?", ["Yes", "No"], undefined, "session-B");
    const asked = ofKind(first.channel.sent, "confirm")[0];
    const second = openPage(provider, "session-B");
    await init(provider, second.id);

    answerConfirm(provider, asked.confirmId, "Yes", second.id);
    answerConfirm(provider, asked.confirmId, "No", first.id);
    first.channel.drop();

    await expect(answer).resolves.toBe("Yes");
    const dismissed = { kind: "dismiss_dialog", dialogId: asked.confirmId };
    expect(ofKind(first.channel.sent, "dismiss_dialog")).toEqual([dismissed]);
    expect(ofKind(second.channel.sent, "dismiss_dialog")).toEqual([dismissed]);
    expect(provider.dialogsByOwner.get("session-B").confirms.size).toBe(0);
  });

  it("is not sent when another page answers it while the init is still waiting", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    const second = openPage(provider, "session-B");
    const answer = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");
    const asked = ofKind(first.channel.sent, "confirm")[0];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(provider, "ensureSession").mockImplementation(() => gate);

    const pending = init(provider, second.id);
    answerConfirm(provider, asked.confirmId, "Yes", first.id);
    release();
    await pending;

    await expect(answer).resolves.toBe("Yes");
    expect(ofKind(second.channel.sent, "confirm")).toEqual([asked]);
  });

  it("is sent to a face of VS Code that attaches later, for the session it shows", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const page = openPage(provider, "session-A");
    void provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-A");
    const asked = ofKind(page.channel.sent, "confirm")[0];
    const sidebar = fakeSidebar(provider);

    await init(provider, sidebar.id);

    const sent = sidebar.webview.postMessage.mock.calls.map((c: any[]) => c[0]);
    expect(ofKind(sent, "confirm")).toEqual([asked]);
  });

  it("is not sent when it has no session, or to a face that is gone", () => {
    const provider = makeProvider();
    const sidebar = fakeSidebar(provider);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    void provider.confirmViaWebView("Proceed?", ["Yes"]);
    warn.mockClear();
    sidebar.webview.postMessage.mockClear();

    provider.replayPendingDialogs({ to: "surface", surfaceId: sidebar.id }, "");
    provider.replayPendingDialogs({ to: "surface", surfaceId: "no-such-face" }, "session-B");

    expect(sidebar.webview.postMessage).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("a picker that is open when a face of its session attaches later", () => {
  async function openResumePicker(provider: any, origin: string): Promise<void> {
    (SessionManager.list as any).mockResolvedValueOnce([
      sessionInfo("sess-a1", "/path/to/a1.jsonl"),
    ]);
    await provider.showSessionQuickPick(origin);
  }

  it("is sent to the page that sends init, and takes only a row it offered", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    await openResumePicker(provider, first.id);
    const listed = ofKind(first.channel.sent, "item_list")[0];
    expect(listed.pickerId).toBe("resume");
    const second = openPage(provider, "session-B");

    await init(provider, second.id);

    expect(ofKind(second.channel.sent, "item_list")).toEqual([listed]);
    await provider.handlePickerSelect("resume", "/path/to/other.jsonl", second.id);
    expect(ofKind(second.channel.sent, "notice").map((m) => m.text)).toEqual([
      "Browser Access では未対応: resume",
    ]);
    await provider.handlePickerSelect("resume", "/path/to/a1.jsonl", second.id);
    expect(ofKind(second.channel.sent, "notice")).toHaveLength(1);
  });

  it("is not sent once it was answered or cancelled", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    await openResumePicker(provider, first.id);
    await provider.handlePickerSelect("resume", "__cancel__", first.id);
    const second = openPage(provider, "session-B");

    await init(provider, second.id);

    expect(ofKind(second.channel.sent, "item_list")).toEqual([]);
  });

  it("is not sent to a page that sends init a second time", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    await init(provider, first.id);
    await openResumePicker(provider, first.id);
    expect(ofKind(first.channel.sent, "item_list")).toHaveLength(1);

    await init(provider, first.id);

    expect(ofKind(first.channel.sent, "item_list")).toHaveLength(1);
    expect(provider.dialogsByOwner.get("session-B").pickerData.has("resume")).toBe(true);
  });

  it("is not sent to a page that attaches after the last face that showed it went", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    await openResumePicker(provider, first.id);
    first.channel.drop();
    const second = openPage(provider, "session-B");

    await init(provider, second.id);

    expect(ofKind(second.channel.sent, "item_list")).toEqual([]);
  });

  it("is sent for the session tree too, to the face that shows the active session", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    activate(provider, "session-B");
    provider.servicesConfig = {};
    const first = openPage(provider, "session-B");
    (SessionManager.list as any).mockResolvedValueOnce([
      sessionInfo("sess-a1", "/path/to/a1.jsonl"),
    ]);
    await provider.showTreeQuickPick();
    const listed = ofKind(first.channel.sent, "item_list")[0];
    expect(listed.pickerId).toBe("tree");
    const second = openPage(provider, "session-B");

    await init(provider, second.id);

    expect(ofKind(second.channel.sent, "item_list")).toEqual([listed]);
  });
});
