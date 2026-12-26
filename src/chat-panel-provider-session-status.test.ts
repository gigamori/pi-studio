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

interface FakeSession {
  sessionId: string;
  isStreaming: boolean;
  sessionFile: undefined;
  prompt: ReturnType<typeof vi.fn>;
}

function seedSession(provider: any, sessionId: string): { session: FakeSession; entry: any } {
  const tabId = `tab-${sessionId}`;
  const session: FakeSession = {
    sessionId,
    isStreaming: false,
    sessionFile: undefined,
    prompt: vi.fn(async () => {}),
  };
  const entry = {
    session,
    tabId,
    sessionId,
    sessionPath: "",
    unsubscribe: () => {},
    uiCache: createSessionExtUiCache(),
    promptsInFlight: 0,
    pendingToolCallIds: new Set<string>(),
  };
  provider.sessionTabRegistry.registry.set(sessionId, entry);
  provider.sessionTabRegistry.openTabs.push({ tabId, sessionId, sessionPath: "", name: sessionId });
  return { session, entry };
}

function activate(provider: any, sessionId: string): void {
  provider.sessionTabRegistry._activeSessionId = sessionId;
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

function fakeEditorFace(
  provider: any,
  sessionId: string,
): { id: string; webview: { postMessage: any } } {
  const webview = { postMessage: vi.fn() };
  const id = `editor-face-${sessionId}`;
  provider.surfaces.set(id, {
    id,
    host: {
      kind: "editor",
      webview,
      setTitle: vi.fn(),
      reveal: vi.fn(),
      onDidDispose: () => ({ dispose: () => {} }),
    },
    subscriptions: [],
    initSeen: false,
    kind: "editor",
    sessionId,
  });
  return { id, webview };
}

function openPage(provider: any, sessionId: string): { id: string; channel: FakeChannel } {
  const before = new Set<string>(provider.surfaces.keys());
  const channel = fakeChannel();
  const tab = provider.sessionTabRegistry.tabs.find((t: any) => t.sessionId === sessionId);
  expect(provider.attachBrowserSurface(channel, tab.tabId)).toBe(true);
  const id = [...provider.surfaces.keys()].find((key) => !before.has(key as string)) as string;
  return { id, channel };
}

const sentTo = (face: { webview: { postMessage: any } }): any[] =>
  face.webview.postMessage.mock.calls.map((c: any[]) => c[0]);

const ofKind = (messages: any[], kind: string): any[] => messages.filter((m) => m.kind === kind);

const statusMessages = (face: { webview: { postMessage: any } }): Record<string, string>[] =>
  ofKind(sentTo(face), "session_statuses").map((m) => m.statuses);

const flushed = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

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

type Change = [string, string | undefined];

interface TwoTabs {
  provider: any;
  sidebar: ReturnType<typeof fakeSidebar>;
  a: ReturnType<typeof seedSession>;
  b: ReturnType<typeof seedSession>;
  changes: Change[];
  subscriberA: (event: unknown) => void;
  subscriberB: (event: unknown) => void;
}

function twoTabWindow(): TwoTabs {
  const provider = makeProvider();
  const a = seedSession(provider, "session-A");
  const b = seedSession(provider, "session-B");
  activate(provider, "session-A");
  const sidebar = fakeSidebar(provider);
  const changes: Change[] = [];
  vi.spyOn(provider, "onSessionStatusChanged").mockImplementation((id: any, status: any) => {
    changes.push([id, status]);
  });
  return {
    provider,
    sidebar,
    a,
    b,
    changes,
    subscriberA: provider.createSessionSubscriber(a.entry),
    subscriberB: provider.createSessionSubscriber(b.entry),
  };
}

const assistant = (stopReason: string) => ({
  type: "message_end",
  message: { role: "assistant", stopReason },
});

function runOf(w: TwoTabs, session: FakeSession, subscriber: (e: unknown) => void) {
  return {
    start() {
      session.isStreaming = true;
      subscriber({ type: "agent_start" });
    },
    end(over: Record<string, unknown> = {}) {
      subscriber({ type: "agent_end", ...over });
    },
    settle(over: Record<string, unknown> = {}) {
      session.isStreaming = false;
      subscriber({ type: "agent_settled", aborted: false, ...over });
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the status of a session while a run goes on and after it ends", () => {
  it("is running from the run's start to its end, and none after a run that ended well", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();
    expect(w.provider.sessionStatus("session-B")).toBe("running");
    run.end();
    w.subscriberB(assistant("stop"));
    run.settle();

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(w.changes).toEqual([
      ["session-B", "running"],
      ["session-B", undefined],
    ]);
  });

  it("is error after a run that settled without an abort and whose last assistant message stopped on error", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();
    w.subscriberB(assistant("error"));
    run.end({ willRetry: false });
    run.settle();

    expect(w.provider.sessionStatus("session-B")).toBe("error");
    expect(w.changes).toEqual([
      ["session-B", "running"],
      ["session-B", "error"],
    ]);
  });

  it.each(["stop", "toolUse", "length", "aborted"])(
    "is none after a run whose last assistant message stopped on %s",
    (stopReason) => {
      const w = twoTabWindow();
      const run = runOf(w, w.b.session, w.subscriberB);

      run.start();
      w.subscriberB(assistant(stopReason));
      run.settle();

      expect(w.provider.sessionStatus("session-B")).toBeUndefined();
      expect(w.changes.map(([, status]) => status)).toEqual(["running", undefined]);
    },
  );

  it("is none after an error run that settled aborted", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();
    w.subscriberB(assistant("error"));
    run.settle({ aborted: true });

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(w.changes.map(([, status]) => status)).toEqual(["running", undefined]);
  });

  it("is not error when the error was retried inside the run and the retry succeeded", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();
    w.subscriberB(assistant("error"));
    run.end({ willRetry: true });
    w.subscriberB({ type: "agent_start" });
    w.subscriberB(assistant("stop"));
    run.end({ willRetry: false });
    run.settle();

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(w.changes.map(([, status]) => status)).toEqual(["running", undefined]);
  });

  it("is error when the retries ran out, and no error before the run settled (control)", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();
    w.subscriberB(assistant("error"));
    run.end({ willRetry: true });
    w.subscriberB({ type: "agent_start" });
    w.subscriberB(assistant("error"));
    run.end({ willRetry: false });
    expect(w.provider.sessionStatus("session-B")).toBe("running");
    run.settle();

    expect(w.provider.sessionStatus("session-B")).toBe("error");
    expect(w.changes.map(([, status]) => status)).toEqual(["running", "error"]);
  });

  it("judges by the last assistant message, which a later message of another role does not replace", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();
    w.subscriberB(assistant("error"));
    w.subscriberB({ type: "message_end", message: { role: "user" } });
    w.subscriberB({ type: "message_end", message: { role: "toolResult" } });
    run.settle();

    expect(w.provider.sessionStatus("session-B")).toBe("error");
  });

  it("clears the error at the next run's start, and the next run that ends well leaves none", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);
    run.start();
    w.subscriberB(assistant("error"));
    run.settle();
    expect(w.provider.sessionStatus("session-B")).toBe("error");
    w.changes.length = 0;

    run.start();
    expect(w.provider.sessionStatus("session-B")).toBe("running");
    w.subscriberB(assistant("stop"));
    run.settle();

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(w.changes.map(([, status]) => status)).toEqual(["running", undefined]);
  });

  it("keeps the error of a run that ended in error until a new run starts, however long it is not looked at", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);
    run.start();
    w.subscriberB(assistant("error"));
    run.settle();

    w.provider.sessionTabRegistry.setActiveTab("session-B");
    w.provider.sessionTabRegistry.setActiveTab("session-A");
    w.provider.sessionTabRegistry.setActiveTab("session-B");

    expect(w.provider.sessionStatus("session-B")).toBe("error");
  });

  it("is none after the next run started and ended without settling, which the earlier error does not outlive", async () => {
    const w = twoTabWindow();
    vi.spyOn(w.provider, "pushSettledState").mockImplementation(() => {});
    vi.spyOn(w.provider, "regenerateIfDeferred").mockImplementation(() => {});
    const run = runOf(w, w.b.session, w.subscriberB);
    run.start();
    w.subscriberB(assistant("error"));
    run.settle();
    expect(w.provider.sessionStatus("session-B")).toBe("error");
    w.b.session.prompt.mockImplementation(async () => {
      run.start();
      w.b.session.isStreaming = false;
      throw new Error("the run failed before it settled");
    });

    await expect(w.provider.promptTracked(w.b.session, "again")).rejects.toThrow(
      "before it settled",
    );

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
  });

  it("does not take the error of session B for session A", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();
    w.subscriberB(assistant("error"));
    run.settle();

    expect(w.provider.sessionStatus("session-A")).toBeUndefined();
    expect(w.changes.every(([id]) => id === "session-B")).toBe(true);
  });

  it("is judged for a session that no face shows, and for one that a face shows (same events)", () => {
    const w = twoTabWindow();
    fakeEditorFace(w.provider, "session-A");
    const runA = runOf(w, w.a.session, w.subscriberA);
    const runB = runOf(w, w.b.session, w.subscriberB);

    runA.start();
    w.subscriberA(assistant("error"));
    runA.settle();
    runB.start();
    w.subscriberB(assistant("error"));
    runB.settle();

    expect(w.provider.hasSurfaceForSession("session-B")).toBe(false);
    expect(w.provider.sessionStatus("session-A")).toBe("error");
    expect(w.provider.sessionStatus("session-B")).toBe("error");
  });
});

describe("the status of a session while a host prompt has not settled", () => {
  it("is running from the count of the prompt to its settle, with no run event seen", async () => {
    const w = twoTabWindow();
    let finish!: () => void;
    w.b.session.prompt.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    vi.spyOn(w.provider, "pushSettledState").mockImplementation(() => {});
    vi.spyOn(w.provider, "regenerateIfDeferred").mockImplementation(() => {});

    const tracked = w.provider.promptTracked(w.b.session, "hello");

    expect(w.b.entry.promptsInFlight).toBe(1);
    expect(w.provider.sessionStatus("session-B")).toBe("running");
    expect(w.changes).toEqual([["session-B", "running"]]);
    finish();
    await tracked;
    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(w.changes).toEqual([
      ["session-B", "running"],
      ["session-B", undefined],
    ]);
  });

  it("is none again when the prompt is rejected", async () => {
    const w = twoTabWindow();
    w.b.session.prompt.mockRejectedValue(new Error("rejected"));
    vi.spyOn(w.provider, "pushSettledState").mockImplementation(() => {});
    vi.spyOn(w.provider, "regenerateIfDeferred").mockImplementation(() => {});

    await expect(w.provider.promptTracked(w.b.session, "hello")).rejects.toThrow("rejected");

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(w.changes.map(([, status]) => status)).toEqual(["running", undefined]);
  });
});

describe("the status of a session whose resume the usage-limit extension has scheduled", () => {
  it("is waiting while the extension reports a schedule, and none once it reports none", () => {
    const w = twoTabWindow();

    w.provider.setResumeScheduled("session-B", true);
    expect(w.provider.sessionStatus("session-B")).toBe("waiting");
    w.provider.setResumeScheduled("session-B", false);

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(w.changes).toEqual([
      ["session-B", "waiting"],
      ["session-B", undefined],
    ]);
  });

  it("sends nothing for a report that repeats the value", () => {
    const w = twoTabWindow();

    w.provider.setResumeScheduled("session-B", false);
    w.provider.setResumeScheduled("session-B", true);
    w.provider.setResumeScheduled("session-B", true);

    expect(w.changes).toEqual([["session-B", "waiting"]]);
  });

  it("is waiting over an error, and error again when the schedule ends without a run", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);
    run.start();
    w.subscriberB(assistant("error"));
    w.provider.setResumeScheduled("session-B", true);
    run.settle();
    expect(w.provider.sessionStatus("session-B")).toBe("waiting");

    w.provider.setResumeScheduled("session-B", false);

    expect(w.provider.sessionStatus("session-B")).toBe("error");
    expect(w.changes.map(([, status]) => status)).toEqual(["running", "waiting", "error"]);
  });

  it("is running over a schedule while a run goes on, and waiting when the run ends", () => {
    const w = twoTabWindow();
    w.provider.setResumeScheduled("session-B", true);
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();
    expect(w.provider.sessionStatus("session-B")).toBe("running");
    w.subscriberB(assistant("stop"));
    run.settle();

    expect(w.provider.sessionStatus("session-B")).toBe("waiting");
    expect(w.changes.map(([, status]) => status)).toEqual(["waiting", "running", "waiting"]);
  });

  it("is none for the other session", () => {
    const w = twoTabWindow();

    w.provider.setResumeScheduled("session-B", true);

    expect(w.provider.sessionStatus("session-A")).toBeUndefined();
  });
});

describe("the status of a session with a question that waits", () => {
  async function ask(w: TwoTabs) {
    return w.provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");
  }

  async function answer(w: TwoTabs, asked: Promise<unknown>) {
    w.provider.sessionTabRegistry.setActiveTab("session-B");
    const question = ofKind(sentTo(w.sidebar), "confirm").at(-1);
    w.provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: question.confirmId,
      choice: "Yes",
      origin: w.sidebar.id,
    });
    await expect(settles(asked as Promise<string | null>)).resolves.toBe("Yes");
    await flushed();
  }

  it("is question over running, and running again once the question is answered", async () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);
    run.start();
    expect(w.provider.sessionStatus("session-B")).toBe("running");

    const asked = ask(w);
    await flushed();

    expect(w.provider.sessionStatus("session-B")).toBe("question");
    await answer(w, asked);
    expect(w.provider.sessionStatus("session-B")).toBe("running");
    expect(w.changes.map(([, status]) => status)).toEqual(["running", "question", "running"]);
  });

  it("is question over every other state at once", async () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);
    run.start();
    w.subscriberB(assistant("error"));
    w.provider.setResumeScheduled("session-B", true);

    void ask(w);
    await flushed();

    expect(w.provider.sessionStatus("session-B")).toBe("question");
  });

  it("is waiting over an error once the question is answered, in a session that is not running", async () => {
    const w = twoTabWindow();
    w.provider.setResumeScheduled("session-B", true);
    const asked = ask(w);
    await flushed();
    expect(w.provider.sessionStatus("session-B")).toBe("question");

    await answer(w, asked);

    expect(w.provider.sessionStatus("session-B")).toBe("waiting");
  });
});

describe("the status of a session by what it waits for", () => {
  const settled = async (w: TwoTabs): Promise<string | undefined> => {
    await flushed();
    return w.provider.sessionStatus("session-B");
  };

  it.each(["permission", "question", "auth"] as const)(
    "is %s for a confirm opened with that blockedKind, and none once it is answered",
    async (kind) => {
      const w = twoTabWindow();
      const asked = w.provider.confirmViaWebView("Go?", ["Yes"], undefined, "session-B", kind);
      expect(await settled(w)).toBe(kind);

      w.provider.sessionTabRegistry.setActiveTab("session-B");
      const dialog = ofKind(sentTo(w.sidebar), "confirm").at(-1);
      w.provider.commandRoutes.confirm_result({
        kind: "confirm_result",
        confirmId: dialog.confirmId,
        choice: "Yes",
        origin: w.sidebar.id,
      });
      await expect(settles(asked as Promise<string | null>)).resolves.toBe("Yes");

      expect(await settled(w)).toBeUndefined();
    },
  );

  it.each([
    [
      "an input",
      (p: any, kind?: string) =>
        p.inputViaWebView("Name?", "", false, false, undefined, "session-B", kind),
    ],
    [
      "a select",
      (p: any, kind?: string) =>
        p.selectViaWebView("pick", "Pick", [{ id: "a", label: "a" }], undefined, "session-B", kind),
    ],
  ])("is the blockedKind of %s, and question when it gives none", async (_name, open) => {
    const w = twoTabWindow();
    void open(w.provider, "auth");
    expect(await settled(w)).toBe("auth");

    const w2 = twoTabWindow();
    void open(w2.provider);
    expect(await settled(w2)).toBe("question");
  });

  it("is question for an editor, which has no blockedKind", async () => {
    const w = twoTabWindow();
    void w.provider.editorViaWebView("Edit", "text", "session-B");
    expect(await settled(w)).toBe("question");
  });

  it("is question for the host's own confirm, which gives no blockedKind", async () => {
    const w = twoTabWindow();
    void w.provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");
    expect(await settled(w)).toBe("question");
  });

  it("takes the most urgent of the kinds that wait at once, and the next one as each is answered", async () => {
    const w = twoTabWindow();
    void w.provider.selectViaWebView(
      "pick",
      "Pick",
      [{ id: "a", label: "a" }],
      undefined,
      "session-B",
      "question",
    );
    void w.provider.inputViaWebView("Key?", "", false, true, undefined, "session-B", "auth");
    const permission = w.provider.confirmViaWebView(
      "Go?",
      ["Yes"],
      undefined,
      "session-B",
      "permission",
    );
    expect(await settled(w)).toBe("permission");

    w.provider.sessionTabRegistry.setActiveTab("session-B");
    const dialog = ofKind(sentTo(w.sidebar), "confirm").at(-1);
    w.provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: dialog.confirmId,
      choice: "Yes",
      origin: w.sidebar.id,
    });
    await settles(permission as Promise<string | null>);

    expect(await settled(w)).toBe("auth");
    expect(w.changes.map(([, status]) => status)).toEqual(["permission", "auth"]);
  });

  it("counts an ask_user form as question, under a permission it never outranks", async () => {
    const w = twoTabWindow();
    void w.provider.askUserViaWebView({
      sessionId: "session-B",
      toolCallId: "t1",
      questions: [
        { question: "Which?", header: "h", options: [{ label: "a" }], multiSelect: false },
      ],
    });
    expect(await settled(w)).toBe("question");

    void w.provider.confirmViaWebView("Go?", ["Yes"], undefined, "session-B", "permission");
    expect(await settled(w)).toBe("permission");
  });

  it.each([
    ["permission", "is waiting for your permission"],
    ["question", "is waiting for your answer"],
    ["auth", "is waiting for authentication"],
  ] as const)('names a held %s dialog in the notification as "%s"', (kind, phrase) => {
    const notify = vi.spyOn(platform().ui, "notify").mockImplementation(() => {});
    const w = twoTabWindow();

    void w.provider.confirmViaWebView("Go?", ["Yes"], undefined, "session-B", kind);

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![1]).toBe(`"session-B" ${phrase}. Open its tab to answer.`);
  });

  it("sends the kind itself in session_statuses", async () => {
    const w = twoTabWindow();
    void w.provider.confirmViaWebView("Go?", ["Yes"], undefined, "session-B", "auth");
    await flushed();

    expect(statusMessages(w.sidebar).at(-1)).toEqual({ "session-B": "auth" });
  });
});

describe("the status of a session with a custom() overlay opened with blocked", () => {
  function bridgeOf(w: TwoTabs, sessionId: string): any {
    return w.provider.buildSessionUiContext(sessionId, createSessionExtUiCache());
  }

  it.each(["permission", "question", "auth"] as const)(
    "is %s while an overlay of that blocked kind is open, and none after it closes",
    (kind) => {
      const w = twoTabWindow();
      const bridge = bridgeOf(w, "session-B");

      bridge.setBlockedOverlays({ [kind]: 1 });
      expect(w.provider.sessionStatus("session-B")).toBe(kind);
      bridge.setBlockedOverlays({ [kind]: 0 });

      expect(w.provider.sessionStatus("session-B")).toBeUndefined();
      expect(w.changes).toEqual([
        ["session-B", kind],
        ["session-B", undefined],
      ]);
    },
  );

  it("takes the most urgent kind among open overlays of several kinds", () => {
    const w = twoTabWindow();
    const bridge = bridgeOf(w, "session-B");

    bridge.setBlockedOverlays({ question: 1, auth: 1 });
    expect(w.provider.sessionStatus("session-B")).toBe("auth");
    bridge.setBlockedOverlays({ question: 1, auth: 1, permission: 1 });
    expect(w.provider.sessionStatus("session-B")).toBe("permission");
    bridge.setBlockedOverlays({ question: 1, auth: 0, permission: 0 });

    expect(w.provider.sessionStatus("session-B")).toBe("question");
  });

  it("is none when every kind is at 0", () => {
    const w = twoTabWindow();
    const bridge = bridgeOf(w, "session-B");
    bridge.setBlockedOverlays({ question: 1 });

    bridge.setBlockedOverlays({ question: 0, auth: 0, permission: 0 });

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
  });

  it("is question while the overlay is open, and what it was before once it closes", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);
    run.start();
    const bridge = bridgeOf(w, "session-B");

    bridge.setBlockedOverlays({ question: 1 });
    expect(w.provider.sessionStatus("session-B")).toBe("question");
    bridge.setBlockedOverlays({ question: 0 });

    expect(w.provider.sessionStatus("session-B")).toBe("running");
    expect(w.changes.map(([, status]) => status)).toEqual(["running", "question", "running"]);
  });

  it("is question in a session that does nothing else, and none after it closes", () => {
    const w = twoTabWindow();
    const bridge = bridgeOf(w, "session-B");

    bridge.setBlockedOverlays({ question: 1 });
    expect(w.provider.sessionStatus("session-B")).toBe("question");
    bridge.setBlockedOverlays({ question: 0 });

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(w.changes).toEqual([
      ["session-B", "question"],
      ["session-B", undefined],
    ]);
  });

  it("stays question until the last of several open overlays closes", () => {
    const w = twoTabWindow();
    const bridge = bridgeOf(w, "session-B");

    bridge.setBlockedOverlays({ question: 1 });
    bridge.setBlockedOverlays({ question: 2 });
    bridge.setBlockedOverlays({ question: 1 });
    expect(w.provider.sessionStatus("session-B")).toBe("question");
    bridge.setBlockedOverlays({ question: 0 });

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(w.changes.map(([, status]) => status)).toEqual(["question", undefined]);
  });

  it("marks only the session that opened it", () => {
    const w = twoTabWindow();

    bridgeOf(w, "session-B").setBlockedOverlays({ question: 1 });

    expect(w.provider.sessionStatus("session-B")).toBe("question");
    expect(w.provider.sessionStatus("session-A")).toBeUndefined();
  });

  it("is sent to the faces in session_statuses", () => {
    const w = twoTabWindow();

    bridgeOf(w, "session-B").setBlockedOverlays({ question: 1 });

    expect(statusMessages(w.sidebar).at(-1)).toEqual({ "session-B": "question" });
  });

  it("is none once the session's state is dropped, though the overlay never reported its end", () => {
    const w = twoTabWindow();
    bridgeOf(w, "session-B").setBlockedOverlays({ question: 1 });

    w.provider.dropSessionState("session-B");

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(statusMessages(w.sidebar).at(-1)).toEqual({});
  });
});

describe("what happens to the status of a session whose state is dropped", () => {
  it("is none after the error and the schedule are dropped, and the change is sent", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);
    run.start();
    w.subscriberB(assistant("error"));
    run.settle();
    w.provider.setResumeScheduled("session-B", true);
    w.provider.setResumeScheduled("session-B", false);
    expect(w.provider.sessionStatus("session-B")).toBe("error");
    w.changes.length = 0;

    w.provider.dropSessionState("session-B");

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(w.changes).toEqual([["session-B", undefined]]);
  });

  it("drops a schedule too, so a session that comes back under the same id is not waiting", () => {
    const w = twoTabWindow();
    w.provider.setResumeScheduled("session-B", true);
    expect(w.provider.sessionStatus("session-B")).toBe("waiting");

    w.provider.dropSessionState("session-B");

    expect(w.provider.sessionStatus("session-B")).toBeUndefined();
    expect(w.changes).toEqual([
      ["session-B", "waiting"],
      ["session-B", undefined],
    ]);
  });

  it("sends nothing for a session that had no status", () => {
    const w = twoTabWindow();

    w.provider.dropSessionState("session-B");

    expect(w.changes).toEqual([]);
    expect(statusMessages(w.sidebar)).toEqual([]);
  });
});

describe("the session_statuses message", () => {
  it("is sent once for each change, with the status of every session that has one", () => {
    const w = twoTabWindow();
    const runA = runOf(w, w.a.session, w.subscriberA);
    const runB = runOf(w, w.b.session, w.subscriberB);

    runA.start();
    runB.start();
    w.subscriberB(assistant("error"));
    runB.settle();

    expect(statusMessages(w.sidebar)).toEqual([
      { "session-A": "running" },
      { "session-A": "running", "session-B": "running" },
      { "session-A": "running", "session-B": "error" },
    ]);
  });

  it("is empty once the last status is gone, and the message is still sent", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();
    w.subscriberB(assistant("stop"));
    run.settle();

    expect(statusMessages(w.sidebar)).toEqual([{ "session-B": "running" }, {}]);
  });

  it("is not sent again for a run event that leaves the status as it was", () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();
    w.subscriberB({ type: "agent_start" });
    w.subscriberB({ type: "agent_start" });

    expect(statusMessages(w.sidebar)).toEqual([{ "session-B": "running" }]);
    expect(w.changes).toEqual([["session-B", "running"]]);
  });

  it("is not sent to the faces as a tabs message, which the strip would draw again", () => {
    const w = twoTabWindow();
    (w.provider.sessionTabRegistry.pushTabs as any).mockClear();
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();
    w.subscriberB(assistant("error"));
    run.settle();

    expect(w.provider.sessionTabRegistry.pushTabs).not.toHaveBeenCalled();
    expect(ofKind(sentTo(w.sidebar), "tabs")).toEqual([]);
    expect(ofKind(sentTo(w.sidebar), "session_statuses").length).toBeGreaterThan(0);
  });

  it("reaches the sidebar, the editor face of another session and a browser page", () => {
    const w = twoTabWindow();
    const editorA = fakeEditorFace(w.provider, "session-A");
    const page = openPage(w.provider, "session-B");
    const run = runOf(w, w.b.session, w.subscriberB);

    run.start();

    expect(statusMessages(w.sidebar)).toEqual([{ "session-B": "running" }]);
    expect(statusMessages(editorA)).toEqual([{ "session-B": "running" }]);
    expect(ofKind(page.channel.sent, "session_statuses").map((m) => m.statuses)).toEqual([
      { "session-B": "running" },
    ]);
  });
});

describe("the tabs message that a status travels in when the strip is drawn", () => {
  function sendingTabs(w: TwoTabs): void {
    (w.provider.sessionTabRegistry.pushTabs as any).mockRestore();
  }

  const lastTabs = (w: TwoTabs): any => ofKind(sentTo(w.sidebar), "tabs").at(-1);

  it.each([
    ["running", (w: TwoTabs) => runOf(w, w.b.session, w.subscriberB).start()],
    [
      "error",
      (w: TwoTabs) => {
        const run = runOf(w, w.b.session, w.subscriberB);
        run.start();
        w.subscriberB(assistant("error"));
        run.settle();
      },
    ],
    ["waiting", (w: TwoTabs) => w.provider.setResumeScheduled("session-B", true)],
  ] as const)("names session B as %s in statuses, with no state on a tab", (status, drive) => {
    const w = twoTabWindow();
    sendingTabs(w);
    drive(w);

    w.provider.sessionTabRegistry.pushTabs();

    const tabs = lastTabs(w);
    expect(tabs.statuses).toEqual({ "session-B": status });
    expect(tabs.tabs.filter((tab: any) => "status" in tab)).toEqual([]);
    expect(w.provider.sessionTabRegistry.openTabs.filter((tab: any) => "status" in tab)).toEqual(
      [],
    );
  });

  it("carries no statuses when no session has one", () => {
    const w = twoTabWindow();
    sendingTabs(w);

    w.provider.sessionTabRegistry.pushTabs();

    expect(lastTabs(w)).not.toHaveProperty("statuses");
  });
});

describe("the sessions that the start page of the browser lists as open, by their state", () => {
  async function lists(provider: any, recent: any[] = []): Promise<any> {
    vi.spyOn(provider, "listStartSessions").mockResolvedValue(recent);
    return provider.browserStartList({ all: false, page: 1 });
  }

  const rowsOf = (list: any): Record<string, any> =>
    Object.fromEntries(list.open.map((row: any) => [row.sessionId, row]));

  const info = (id: string) => ({
    id,
    path: `/p/${id}.jsonl`,
    name: `chat ${id}`,
    cwd: "/repo",
    created: new Date("2026-01-01T00:00:00.000Z"),
    modified: new Date("2026-01-02T00:00:00.000Z"),
    messageCount: 2,
    firstMessage: "hello",
  });

  it("marks B's row running while B runs, and leaves A's row without a status", async () => {
    const w = twoTabWindow();
    runOf(w, w.b.session, w.subscriberB).start();

    const rows = rowsOf(await lists(w.provider));

    expect(rows["session-B"].status).toBe("running");
    expect(rows["session-A"]).not.toHaveProperty("status");
  });

  it("marks B's row error after an error run, and plain again after the next run ends well", async () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);
    run.start();
    w.subscriberB(assistant("error"));
    run.settle();
    expect(rowsOf(await lists(w.provider))["session-B"].status).toBe("error");

    run.start();
    w.subscriberB(assistant("stop"));
    run.settle();

    expect(rowsOf(await lists(w.provider))["session-B"]).not.toHaveProperty("status");
  });

  it("marks B's row waiting while a resume is scheduled", async () => {
    const w = twoTabWindow();
    w.provider.setResumeScheduled("session-B", true);

    const rows = rowsOf(await lists(w.provider));

    expect(rows["session-B"].status).toBe("waiting");
  });

  it("gives a row of an open tab the status the priority picks when several hold", async () => {
    const w = twoTabWindow();
    const run = runOf(w, w.b.session, w.subscriberB);
    run.start();
    w.subscriberB(assistant("error"));
    w.provider.setResumeScheduled("session-B", true);

    const rows = rowsOf(await lists(w.provider));

    expect(rows["session-B"].status).toBe("running");
  });

  it("gives a row of the other sessions no status, even for a session the host holds a status of", async () => {
    const w = twoTabWindow();
    w.provider.setResumeScheduled("session-C", true);
    expect(w.provider.sessionStatus("session-C")).toBe("waiting");

    const list = await lists(w.provider, [info("session-C")]);

    expect(list.recent.map((row: any) => row.sessionId)).toEqual(["session-C"]);
    expect(list.recent[0]).not.toHaveProperty("status");
  });

  it("gives the row a status when the same session is an open tab (control)", async () => {
    const w = twoTabWindow();
    w.provider.setResumeScheduled("session-B", true);

    const list = await lists(w.provider, [info("session-B")]);

    expect(list.recent).toEqual([]);
    expect(rowsOf(list)["session-B"].status).toBe("waiting");
  });
});

describe("the dashboard's hook for a status change", () => {
  it("is called with each change, in order, and a hook that throws does not stop the others", () => {
    const w = twoTabWindow();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    (w.provider.onSessionStatusChanged as any).mockImplementation((id: string) => {
      w.changes.push([id, "called"]);
      throw new Error("hook failed");
    });

    w.provider.setResumeScheduled("session-B", true);
    w.provider.setResumeScheduled("session-A", true);

    expect(w.changes).toEqual([
      ["session-B", "called"],
      ["session-A", "called"],
    ]);
    expect(warn).toHaveBeenCalled();
    expect(w.provider.sessionStatus("session-A")).toBe("waiting");
  });

  it("tells the dashboard controller, which posts the status of that session", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const notify = vi
      .spyOn(provider.sessionDashboardController, "notifySessionStatus")
      .mockImplementation(() => {});

    provider.setResumeScheduled("session-B", true);
    provider.setResumeScheduled("session-B", false);

    expect(notify.mock.calls).toEqual([
      ["session-B", "waiting"],
      ["session-B", undefined],
    ]);
  });
});

describe("session_bindings reach a browser page", () => {
  it("posts the worktree display of a bound session to the sidebar and to a page that shows another session", () => {
    const w = twoTabWindow();
    const page = openPage(w.provider, "session-B");
    const bound = {
      kind: "bound" as const,
      root: "/work/repo-wt/worktree-b",
      commonDir: "/work/repo/.git",
      gitDir: "/work/repo/.git/worktrees/worktree-b",
      branch: "b",
    };
    w.provider.worktreeBindings.register("session-B", () => bound, {});

    w.provider.noteWorktreeRedirect("session-B");

    const expected = {
      "session-B": {
        root: "/work/repo-wt/worktree-b",
        name: "worktree-b",
        branch: "b",
        redirects: 1,
        stopped: false,
      },
    };
    expect(
      ofKind(sentTo(w.sidebar), "session_bindings").map((message) => message.bindings),
    ).toEqual([expected]);
    expect(
      ofKind(page.channel.sent, "session_bindings").map((message) => message.bindings),
    ).toEqual([expected]);
  });
});
