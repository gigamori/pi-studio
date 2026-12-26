import { afterEach, describe, expect, it, vi } from "vitest";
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
const { platform } = await import("./core/platform.ts");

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
  vi.spyOn(provider, "pushState").mockImplementation((target: any, sessionId?: any) => {
    provider.postEvent(target ?? { to: "allSurfaces" }, {
      kind: "snapshot",
      data: { sessionId: sessionId ?? provider.sessionTabRegistry.activeSessionId },
    });
  });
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
}

function fakeChannel(): FakeChannel {
  const channel: FakeChannel = {
    sent: [],
    send: (text) => {
      const frame = JSON.parse(text);
      if (frame.kind !== "pi_browser_title") channel.sent.push(frame);
    },
    close: () => {},
    onMessage: () => {},
    onClose: () => {},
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

const sentTo = (sidebar: { webview: { postMessage: any } }): any[] =>
  sidebar.webview.postMessage.mock.calls.map((c: any[]) => c[0]);

const ofKind = (messages: any[], kind: string): any[] => messages.filter((m) => m.kind === kind);

function switchTo(provider: any, sessionId: string): void {
  provider.sessionTabRegistry.setActiveTab(sessionId);
}

async function settles<T>(promise: Promise<T>, ms = 200): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`still waiting for an answer after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

interface Question {
  name: string;
  event: "confirm" | "input" | "item_list" | "ask_user";
  ask(provider: any, signal?: AbortSignal): Promise<unknown>;
  idOf(event: any): string;
  answer(provider: any, event: any, origin: string): Promise<void> | void;
  answered: unknown;
}

const FORM_QUESTIONS = [
  {
    question: "Apply the change?",
    header: "Apply",
    options: [
      { label: "Yes", description: "Apply it" },
      { label: "No", description: "Stop" },
    ],
    multiSelect: false,
  },
];

const askUser = (provider: any, signal?: AbortSignal, toolCallId = "call-1") =>
  provider.askUserViaWebView({
    sessionId: "session-B",
    toolCallId,
    questions: FORM_QUESTIONS,
    signal,
  });

const answerForm = (provider: any, event: any, origin: string, answers: unknown) =>
  provider.commandRoutes.ask_user_result({
    kind: "ask_user_result",
    dialogId: event.dialogId,
    answers,
    origin,
  });

const QUESTIONS: Question[] = [
  {
    name: "a list",
    event: "item_list",
    ask: (p, signal) =>
      p.selectViaWebView("which", "Which?", [{ id: "a", label: "a" }], signal, "session-B"),
    idOf: (e) => e.pickerId,
    answer: (p, e, origin) => p.handlePickerSelect(e.pickerId, "a", origin),
    answered: "a",
  },
  {
    name: "a confirmation",
    event: "confirm",
    ask: (p, signal) => p.confirmViaWebView("Proceed?", ["Yes", "No"], signal, "session-B"),
    idOf: (e) => e.confirmId,
    answer: (p, e, origin) =>
      p.commandRoutes.confirm_result({
        kind: "confirm_result",
        confirmId: e.confirmId,
        choice: "Yes",
        origin,
      }),
    answered: "Yes",
  },
  {
    name: "a text input",
    event: "input",
    ask: (p, signal) => p.inputViaWebView("Name?", "here", false, false, signal, "session-B"),
    idOf: (e) => e.inputId,
    answer: (p, e, origin) =>
      p.commandRoutes.input_result({
        kind: "input_result",
        inputId: e.inputId,
        value: "Bob",
        origin,
      }),
    answered: "Bob",
  },
  {
    name: "an ask_user form",
    event: "ask_user",
    ask: (p, signal) => askUser(p, signal),
    idOf: (e) => e.dialogId,
    answer: (p, e, origin) => answerForm(p, e, origin, [{ selected: ["Yes"] }]),
    answered: [{ selected: ["Yes"] }],
  },
];

function windowWithBackgroundTab(): { provider: any; sidebar: ReturnType<typeof fakeSidebar> } {
  const provider = makeProvider();
  seedSession(provider, "session-A");
  seedSession(provider, "session-B");
  activate(provider, "session-A");
  const sidebar = fakeSidebar(provider);
  return { provider, sidebar };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a question of a background tab that no face shows", () => {
  it.each(QUESTIONS)("is not shown on the face of the other session ($name)", (q) => {
    const { provider, sidebar } = windowWithBackgroundTab();

    void q.ask(provider);

    expect(ofKind(sentTo(sidebar), q.event)).toEqual([]);
  });

  it.each(QUESTIONS)(
    "is sent when its tab is shown, after the snapshot of that tab, and is answered from there ($name)",
    async (q) => {
      const { provider, sidebar } = windowWithBackgroundTab();
      const asked = q.ask(provider);
      sidebar.webview.postMessage.mockClear();

      switchTo(provider, "session-B");

      const sent = sentTo(sidebar);
      const shownAt = sent.findIndex(
        (m) => m.kind === "snapshot" && m.data.sessionId === "session-B",
      );
      expect(shownAt, "the switch sends the snapshot of B").toBeGreaterThanOrEqual(0);
      const questions = ofKind(sent, q.event);
      expect(questions).toHaveLength(1);
      expect(sent.indexOf(questions[0])).toBeGreaterThan(shownAt);
      await q.answer(provider, questions[0], sidebar.id);
      await expect(settles(asked)).resolves.toEqual(q.answered);
    },
  );

  it.each(QUESTIONS)(
    "is taken when the user switches to B and answers the question that the face holds ($name)",
    async (q) => {
      const { provider, sidebar } = windowWithBackgroundTab();
      const asked = q.ask(provider);

      switchTo(provider, "session-B");

      const held = ofKind(sentTo(sidebar), q.event).at(-1);
      expect(held, "the face holds the question").toBeDefined();
      await q.answer(provider, held, sidebar.id);
      await expect(settles(asked)).resolves.toEqual(q.answered);
    },
  );

  it("is sent to the page that shows B, and not to the face of A, when B has a page", async () => {
    const { provider, sidebar } = windowWithBackgroundTab();
    const page = openPage(provider, "session-B");

    const asked = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");

    expect(ofKind(sentTo(sidebar), "confirm")).toEqual([]);
    const question = ofKind(page.channel.sent, "confirm")[0];
    expect(question).toBeDefined();
    provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: question.confirmId,
      choice: "Yes",
      origin: page.id,
    });
    await expect(settles(asked)).resolves.toBe("Yes");
  });
});

describe("a question of a session that has neither a tab nor a face", () => {
  function windowWithoutTab(variant: "never opened" | "tab closed"): {
    provider: any;
    sidebar: ReturnType<typeof fakeSidebar>;
  } {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    if (variant === "tab closed") {
      seedSession(provider, "session-B");
      provider.sessionTabRegistry.openTabs.splice(
        provider.sessionTabRegistry.openTabs.findIndex((t: any) => t.sessionId === "session-B"),
        1,
      );
    }
    return { provider, sidebar: fakeSidebar(provider) };
  }

  const CASES = QUESTIONS.flatMap((q) =>
    (["never opened", "tab closed"] as const).map((variant) => ({ name: q.name, variant, q })),
  );

  it.each(CASES)(
    "is cancelled at once, and not shown anywhere ($name, session $variant)",
    async ({ q, variant }) => {
      const { provider, sidebar } = windowWithoutTab(variant);

      const asked = q.ask(provider);

      await expect(settles(asked)).resolves.toBeNull();
      expect(ofKind(sentTo(sidebar), q.event)).toEqual([]);
    },
  );
});

describe("a question that waits in a tab that is then closed", () => {
  it("is cancelled when it has no signal to stop it, so the work that asked goes on", async () => {
    const { provider } = windowWithBackgroundTab();
    const asked = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");

    await provider.sessionTabRegistry.teardownTab("session-B");

    await expect(settles(asked)).resolves.toBeNull();
  });

  it("is cancelled when the session is retired (retireEntry), which leaves its tab", async () => {
    const { provider } = windowWithBackgroundTab();
    vi.spyOn(provider, "closeMainSession").mockResolvedValue(undefined);
    const asked = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");

    await provider.sessionTabRegistry.retireEntry("session-B");

    await expect(settles(asked)).resolves.toBeNull();
  });

  it("is cancelled when ctx.newSession replaced the session and its tab is closed (closeReplacedTab)", async () => {
    const { provider } = windowWithBackgroundTab();
    vi.spyOn(provider, "closeMainSession").mockResolvedValue(undefined);
    const asked = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");

    await provider.sessionTabRegistry.closeReplacedTab("session-B");

    await expect(settles(asked)).resolves.toBeNull();
  });

  it("is cancelled when it is an ask_user form, which has a signal, and the tab is closed", async () => {
    const { provider } = windowWithBackgroundTab();
    const asked = askUser(provider, new AbortController().signal);

    await provider.sessionTabRegistry.teardownTab("session-B");

    await expect(settles(asked)).resolves.toBeNull();
  });

  it("is cancelled when the session is closed without its tab (closeReplacedEntry)", async () => {
    const { provider } = windowWithBackgroundTab();
    vi.spyOn(provider, "closeMainSession").mockResolvedValue(undefined);
    const asked = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");

    await provider.sessionTabRegistry.closeReplacedEntry("session-B");

    await expect(settles(asked)).resolves.toBeNull();
  });
});

describe("a question of a background tab when a face is shown B", () => {
  it.each(QUESTIONS)(
    "is sent to a page that opens on B and sends init, after the snapshot of B, and is answered from the page ($name)",
    async (q) => {
      const { provider, sidebar } = windowWithBackgroundTab();
      const asked = q.ask(provider);
      const page = openPage(provider, "session-B");
      expect(ofKind(page.channel.sent, q.event), "nothing is sent before init").toEqual([]);

      await provider.commandRoutes.init({ kind: "init", origin: page.id });

      const sent = page.channel.sent;
      const shownAt = sent.findIndex(
        (m: any) => m.kind === "snapshot" && m.data.sessionId === "session-B",
      );
      expect(shownAt, "init sends the snapshot of B").toBeGreaterThanOrEqual(0);
      const questions = ofKind(sent, q.event);
      expect(questions).toHaveLength(1);
      expect(sent.indexOf(questions[0])).toBeGreaterThan(shownAt);
      expect(ofKind(sentTo(sidebar), q.event)).toEqual([]);
      await q.answer(provider, questions[0], page.id);
      await expect(settles(asked)).resolves.toEqual(q.answered);
    },
  );

  it.each(QUESTIONS)(
    "is sent to a page that follows a /resume of B, after the snapshot of B, once to the sidebar, and is answered from the page ($name)",
    async (q) => {
      const { provider, sidebar } = windowWithBackgroundTab();
      const page = openPage(provider, "session-A");
      vi.spyOn(provider, "syncSurfaceTitles").mockImplementation(() => {});
      provider.servicesConfig = {};
      const bucket = provider.ownerDialogState("session-A");
      bucket.resumeSessionIds.set("/path/to/B.jsonl", "session-B");
      bucket.pickerData.set("resume", new Map([["/path/to/B.jsonl", "/path/to/B.jsonl"]]));
      const asked = q.ask(provider);
      expect(ofKind(page.channel.sent, q.event), "A's page does not get B's question").toEqual([]);
      sidebar.webview.postMessage.mockClear();
      page.channel.sent.length = 0;

      await provider.handlePickerSelect("resume", "/path/to/B.jsonl", page.id);

      expect(provider.surfaces.get(page.id).sessionId).toBe("session-B");
      const sent = page.channel.sent;
      const shownAt = sent.findIndex(
        (m: any) => m.kind === "snapshot" && m.data.sessionId === "session-B",
      );
      expect(shownAt, "the page gets the snapshot of B").toBeGreaterThanOrEqual(0);
      const questions = ofKind(sent, q.event);
      expect(questions, "the page gets B's question once").toHaveLength(1);
      expect(sent.indexOf(questions[0])).toBeGreaterThan(shownAt);
      expect(
        ofKind(sentTo(sidebar), q.event),
        "the sidebar gets it once, from the tab switch",
      ).toHaveLength(1);
      await q.answer(provider, questions[0], page.id);
      await expect(settles(asked)).resolves.toEqual(q.answered);
    },
  );
});

describe("a question of a background tab that its work aborts", () => {
  it.each(QUESTIONS)(
    "reaches the face that shows B with a dismissal of that question, and ends as cancelled ($name)",
    async (q) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { provider, sidebar } = windowWithBackgroundTab();
      const controller = new AbortController();
      const asked = q.ask(provider, controller.signal);
      switchTo(provider, "session-B");
      const question = ofKind(sentTo(sidebar), q.event)[0];
      sidebar.webview.postMessage.mockClear();

      controller.abort();

      expect(ofKind(sentTo(sidebar), "dismiss_dialog")).toEqual([
        { kind: "dismiss_dialog", dialogId: q.idOf(question) },
      ]);
      await expect(settles(asked)).resolves.toBeNull();
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it.each(QUESTIONS)(
    "ends as cancelled when it is aborted while no face shows B, without a warning that the dismissal went nowhere ($name)",
    async (q) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { provider } = windowWithBackgroundTab();
      const controller = new AbortController();
      const asked = q.ask(provider, controller.signal);

      controller.abort();

      await expect(settles(asked)).resolves.toBeNull();
      expect(warn).not.toHaveBeenCalled();
    },
  );
});

describe("the notification that a background tab is waiting for an answer", () => {
  function spyNotify() {
    return vi.spyOn(platform().ui, "notify").mockImplementation(() => {});
  }

  it.each(QUESTIONS)("is made once when $name is held, and names B", (q) => {
    const notify = spyNotify();
    const { provider } = windowWithBackgroundTab();

    void q.ask(provider);

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![1]).toContain("session-B");
  });

  it("is not made when a face shows B", () => {
    const notify = spyNotify();
    const { provider } = windowWithBackgroundTab();
    openPage(provider, "session-B");

    void provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");

    expect(notify).not.toHaveBeenCalled();
  });

  it("is not made for a question of the session the sidebar shows", () => {
    const notify = spyNotify();
    const { provider } = windowWithBackgroundTab();

    void provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-A");

    expect(notify).not.toHaveBeenCalled();
  });

  it("is not made again when the question is held again after A, B, A are shown in turn", async () => {
    const notify = spyNotify();
    const { provider, sidebar } = windowWithBackgroundTab();
    const asked = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");
    expect(notify).toHaveBeenCalledTimes(1);

    switchTo(provider, "session-B");
    expect(ofKind(sentTo(sidebar), "confirm")).toHaveLength(1);
    switchTo(provider, "session-A");

    expect(notify).toHaveBeenCalledTimes(1);
    const question = ofKind(sentTo(sidebar), "confirm")[0];
    switchTo(provider, "session-B");
    provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: question.confirmId,
      choice: "Yes",
      origin: sidebar.id,
    });
    await expect(settles(asked)).resolves.toBe("Yes");
  });
});

describe("the statuses and tabs that the sidebar is sent while a question of a session waits", () => {
  function sendingTabs(provider: any): void {
    (provider.sessionTabRegistry.pushTabs as any).mockRestore();
  }

  const flushed = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const lastTabs = (sidebar: { webview: { postMessage: any } }): any =>
    ofKind(sentTo(sidebar), "tabs").at(-1);

  const lastStatuses = (sidebar: { webview: { postMessage: any } }): any =>
    ofKind(sentTo(sidebar), "session_statuses").at(-1)?.statuses;

  it("name B as waiting for an answer while its question is held, and A not, with no state on the tabs", async () => {
    const { provider, sidebar } = windowWithBackgroundTab();
    sendingTabs(provider);

    void provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");
    await flushed();

    expect(lastStatuses(sidebar)).toEqual({ "session-B": "question" });
    provider.sessionTabRegistry.pushTabs();
    const tabs = lastTabs(sidebar);
    expect(tabs.statuses).toEqual({ "session-B": "question" });
    expect(tabs.tabs.filter((tab: any) => "status" in tab)).toEqual([]);
    expect(provider.sessionTabRegistry.openTabs.filter((tab: any) => "status" in tab)).toEqual([]);
  });

  it("name B as waiting for an answer while the sidebar shows its question unanswered", async () => {
    const { provider, sidebar } = windowWithBackgroundTab();
    sendingTabs(provider);
    switchTo(provider, "session-B");

    void provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");
    await flushed();

    expect(ofKind(sentTo(sidebar), "confirm")).toHaveLength(1);
    expect(lastStatuses(sidebar)).toEqual({ "session-B": "question" });
  });

  it("carry no states once the question is answered", async () => {
    const { provider, sidebar } = windowWithBackgroundTab();
    sendingTabs(provider);
    const asked = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");
    await flushed();
    expect(lastStatuses(sidebar)).toEqual({ "session-B": "question" });
    switchTo(provider, "session-B");
    const question = ofKind(sentTo(sidebar), "confirm")[0];

    provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: question.confirmId,
      choice: "Yes",
      origin: sidebar.id,
    });
    await expect(settles(asked)).resolves.toBe("Yes");
    await flushed();

    expect(lastStatuses(sidebar)).toEqual({});
    provider.sessionTabRegistry.pushTabs();
    expect(lastTabs(sidebar)).not.toHaveProperty("statuses");
  });
});

describe("the sessions that the start page of the browser lists as open", () => {
  const ROW_FIELDS = ["sessionId", "tabId", "title", "meta", "project", "active"];
  const waitingMarks = (row: any): [string, unknown][] =>
    Object.entries(row).filter(
      ([key, value]) => !ROW_FIELDS.includes(key) && value !== undefined && value !== false,
    );

  async function openRows(provider: any): Promise<Record<string, any>> {
    vi.spyOn(provider, "listStartSessions").mockResolvedValue([]);
    const list = await provider.browserStartList({ all: false, page: 1 });
    return Object.fromEntries(list.open.map((row: any) => [row.sessionId, row]));
  }

  it("marks B's row while a question waits in B, and A's row, which has none, is left plain", async () => {
    const { provider } = windowWithBackgroundTab();
    void provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");

    const rows = await openRows(provider);

    expect(waitingMarks(rows["session-B"])).toEqual([["status", "question"]]);
    expect(waitingMarks(rows["session-A"])).toEqual([]);
  });

  it("leaves B's row plain once the question is answered", async () => {
    const { provider, sidebar } = windowWithBackgroundTab();
    const asked = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");
    expect(waitingMarks((await openRows(provider))["session-B"]).length).toBeGreaterThan(0);
    switchTo(provider, "session-B");
    const question = ofKind(sentTo(sidebar), "confirm")[0];
    provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: question.confirmId,
      choice: "Yes",
      origin: sidebar.id,
    });
    await expect(settles(asked)).resolves.toBe("Yes");

    const rows = await openRows(provider);

    expect(waitingMarks(rows["session-B"])).toEqual([]);
    expect(waitingMarks(rows["session-A"])).toEqual([]);
  });
});

describe("an ask_user form", () => {
  function windowShowingB(): { provider: any; sidebar: ReturnType<typeof fakeSidebar> } {
    const { provider, sidebar } = windowWithBackgroundTab();
    switchTo(provider, "session-B");
    sidebar.webview.postMessage.mockClear();
    return { provider, sidebar };
  }

  async function stillWaiting(promise: Promise<unknown>, ms = 50): Promise<void> {
    await expect(settles(promise, ms)).rejects.toThrow("still waiting");
  }

  it("is sent to the face that shows its session with its id, its tool call, its session and its questions as asked", () => {
    const { provider, sidebar } = windowShowingB();

    void askUser(provider, undefined, "call-7");

    const [form] = ofKind(sentTo(sidebar), "ask_user");
    expect(form).toMatchObject({
      kind: "ask_user",
      toolCallId: "call-7",
      sessionId: "session-B",
      questions: FORM_QUESTIONS,
    });
    expect(typeof form.dialogId).toBe("string");
  });

  const UNFIT_ANSWERS: [string, unknown][] = [
    ["not a list", { selected: ["Yes"] }],
    ["fewer answers than questions", []],
    ["a label the question does not offer", [{ selected: ["Maybe"] }]],
    ["two labels for a single-select question", [{ selected: ["Yes", "No"] }]],
    ["neither a label nor an Other text for a single-select question", [{ selected: [] }]],
    ["a label and an Other text for a single-select question", [{ selected: ["Yes"], other: "x" }]],
    ["an empty Other text", [{ selected: [], other: "" }]],
    ["the same label twice", [{ selected: ["Yes", "Yes"] }]],
  ];

  it.each(UNFIT_ANSWERS)(
    "does not take an answer with %s, sends no dismissal, and still takes a fitting answer",
    async (_name, answers) => {
      const { provider, sidebar } = windowShowingB();
      const asked = askUser(provider);
      const [form] = ofKind(sentTo(sidebar), "ask_user");

      answerForm(provider, form, sidebar.id, answers);

      await stillWaiting(asked);
      expect(ofKind(sentTo(sidebar), "dismiss_dialog")).toEqual([]);
      answerForm(provider, form, sidebar.id, [{ selected: ["No"] }]);
      await expect(settles(asked)).resolves.toEqual([{ selected: ["No"] }]);
    },
  );

  it("takes an Other text in place of a label for a single-select question", async () => {
    const { provider, sidebar } = windowShowingB();
    const asked = askUser(provider);
    const [form] = ofKind(sentTo(sidebar), "ask_user");

    answerForm(provider, form, sidebar.id, [{ selected: [], other: "After lunch" }]);

    await expect(settles(asked)).resolves.toEqual([{ selected: [], other: "After lunch" }]);
  });

  it.each([
    ["no label", [{ selected: [] }]],
    ["every label and an Other text", [{ selected: ["Yes", "No"], other: "and more" }]],
  ])("takes %s for a multi-select question", async (_name, answers) => {
    const { provider, sidebar } = windowShowingB();
    const asked = provider.askUserViaWebView({
      sessionId: "session-B",
      toolCallId: "call-1",
      questions: [{ ...FORM_QUESTIONS[0], multiSelect: true }],
    });
    const [form] = ofKind(sentTo(sidebar), "ask_user");

    answerForm(provider, form, sidebar.id, answers);

    await expect(settles(asked)).resolves.toEqual(answers);
  });

  it("ends as cancelled when the user closes it without answering, and is closed on the faces of its session", async () => {
    const { provider, sidebar } = windowShowingB();
    const asked = askUser(provider);
    const [form] = ofKind(sentTo(sidebar), "ask_user");

    answerForm(provider, form, sidebar.id, null);

    await expect(settles(asked)).resolves.toBeNull();
    expect(ofKind(sentTo(sidebar), "dismiss_dialog")).toEqual([
      { kind: "dismiss_dialog", dialogId: form.dialogId },
    ]);
  });

  it("does not cancel an earlier form of the same session: both wait, each at its own tool call", async () => {
    const { provider, sidebar } = windowShowingB();
    const first = askUser(provider, undefined, "call-1");
    const second = askUser(provider, undefined, "call-2");
    const forms = ofKind(sentTo(sidebar), "ask_user");
    expect(forms.map((f) => f.toolCallId)).toEqual(["call-1", "call-2"]);

    answerForm(provider, forms[1], sidebar.id, [{ selected: ["No"] }]);

    await expect(settles(second)).resolves.toEqual([{ selected: ["No"] }]);
    await stillWaiting(first);
    answerForm(provider, forms[0], sidebar.id, [{ selected: ["Yes"] }]);
    await expect(settles(first)).resolves.toEqual([{ selected: ["Yes"] }]);
  });

  it("does not take an answer from a face that shows another session", async () => {
    const { provider, sidebar } = windowShowingB();
    const asked = askUser(provider);
    const [form] = ofKind(sentTo(sidebar), "ask_user");
    switchTo(provider, "session-A");

    answerForm(provider, form, sidebar.id, [{ selected: ["Yes"] }]);

    await stillWaiting(asked);
  });

  it("marks its session as waiting for an answer in the statuses the sidebar is sent while it is held", async () => {
    const { provider, sidebar } = windowWithBackgroundTab();
    (provider.sessionTabRegistry.pushTabs as any).mockRestore();

    void askUser(provider);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(ofKind(sentTo(sidebar), "session_statuses").at(-1)?.statuses).toEqual({
      "session-B": "question",
    });
  });
});
