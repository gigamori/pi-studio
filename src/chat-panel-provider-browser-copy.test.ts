import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

const vs = vi.hoisted(() => ({
  clipboard: { writeText: vi.fn(async (_text: string) => {}) },
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vs.warn,
    showInformationMessage: vs.info,
    showErrorMessage: vs.error,
    showQuickPick: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({
      get: () => undefined,
    }),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  env: { remoteName: undefined, openExternal: vi.fn(), clipboard: vs.clipboard },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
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
const { createExtensionUIContext } = await import("./extension-ui-context.ts");

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(): any {
  return new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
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

function fakeSession(sessionId: string, answer: string): any {
  const entries = [
    { type: "message", id: `${sessionId}-1`, message: { role: "user", content: "question" } },
    {
      type: "message",
      id: `${sessionId}-2`,
      message: { role: "assistant", content: [{ type: "text", text: answer }] },
    },
  ];
  return {
    sessionId,
    isStreaming: false,
    sessionFile: undefined,
    messages: entries.map((entry) => entry.message),
    getLastAssistantText: () => answer,
    sessionManager: { getEntries: () => entries, getCwd: () => "/work" },
  };
}

function seedSession(provider: any, sessionId: string, answer = `answer of ${sessionId}`): any {
  const entry: any = {
    session: fakeSession(sessionId, answer),
    tabId: `tab-${sessionId}`,
    sessionId,
    sessionPath: "",
    unsubscribe: () => {},
    uiCache: createSessionExtUiCache(),
    promptsInFlight: 0,
  };
  provider.sessionTabRegistry.registry.set(sessionId, entry);
  provider.sessionTabRegistry.openTabs.push({
    tabId: entry.tabId,
    sessionId,
    sessionPath: "",
    name: sessionId,
  });
  return entry;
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

function fakeSidebar(provider: any): string {
  const id = "sidebar-face";
  provider.surfaces.set(id, {
    id,
    host: {
      kind: "sidebar",
      webview: { postMessage: vi.fn() },
      setTitle: vi.fn(),
      reveal: vi.fn(),
      onDidDispose: () => ({ dispose: () => {} }),
    },
    subscriptions: [],
    initSeen: false,
    kind: "sidebar",
  });
  provider.sidebarSurfaceId = id;
  return id;
}

const cardsOf = (channel: FakeChannel) => channel.sent.filter((m) => m.kind === "info");
const noticesOf = (channel: FakeChannel) => channel.sent.filter((m) => m.kind === "notice");
const shownInVsCode = () =>
  [vs.info, vs.warn, vs.error].reduce((count, fn) => count + fn.mock.calls.length, 0);
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const MODIFIERS = { ctrl: false, alt: false, shift: false, meta: false };

beforeEach(() => {
  vs.clipboard.writeText.mockClear();
  vs.info.mockClear();
  vs.warn.mockClear();
  vs.error.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a copy that a page asked for", () => {
  function pageOnly() {
    const provider = makeProvider();
    seedSession(provider, "session-B", "the answer");
    activate(provider, "session-B");
    const page = openPage(provider, "session-B");
    provider.selectViaWebView = vi.fn(async () => "1");
    return { provider, page };
  }

  const ALL = "## User\n\nquestion\n\n---\n\n## Assistant\n\nthe answer";

  it.each([
    ["copy_last", { kind: "copy_last" }, "the answer"],
    ["copy_messages (last)", { kind: "copy_messages", scope: "last" }, "the answer"],
    ["copy_messages (all)", { kind: "copy_messages", scope: "all" }, ALL],
    [
      "copy_messages (turn)",
      { kind: "copy_messages", scope: "turn" },
      "## Assistant\n\nthe answer",
    ],
    ["/copy from the menu", { kind: "exec_command", label: "/copy" }, "the answer"],
  ])(
    "gives the page the text of %s as a card to copy from, and writes no clipboard of the PC",
    async (_name, message, text) => {
      const { provider, page } = pageOnly();

      await provider.handleCommand({ ...message, origin: page.id });

      expect(cardsOf(page.channel)).toEqual([
        { kind: "info", title: "Copy", body: text, copyText: text },
      ]);
      expect(vs.clipboard.writeText).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["copy_last", { kind: "copy_last" }],
    ["copy_messages (last)", { kind: "copy_messages", scope: "last" }],
    ["copy_messages (all)", { kind: "copy_messages", scope: "all" }],
    ["copy_messages (turn)", { kind: "copy_messages", scope: "turn" }],
    ["/copy from the menu", { kind: "exec_command", label: "/copy" }],
  ])("says Copied nowhere for %s: the card is the answer", async (_name, message) => {
    const { provider, page } = pageOnly();

    await provider.handleCommand({ ...message, origin: page.id });

    expect(noticesOf(page.channel)).toEqual([]);
    expect(shownInVsCode()).toBe(0);
  });

  it("cuts the body of the card at 256 KiB and keeps the whole text to copy", async () => {
    const provider = makeProvider();
    const answer = "あ".repeat(100_000);
    seedSession(provider, "session-B", answer);
    activate(provider, "session-B");
    const page = openPage(provider, "session-B");

    await provider.handleCommand({ kind: "copy_last", origin: page.id });

    const [card] = cardsOf(page.channel);
    expect(card.copyText).toBe(answer);
    expect(Buffer.byteLength(card.body, "utf8")).toBeLessThan(256 * 1024 + 200);
    expect(card.body.length).toBeLessThan(answer.length);
    expect(card.body).toContain("Truncated");
  });

  it("gives the card to the page that asked and to no other page of the same session", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B", "the answer");
    const asking = openPage(provider, "session-B");
    const other = openPage(provider, "session-B");

    await provider.handleCommand({ kind: "copy_last", origin: asking.id });

    expect(cardsOf(asking.channel)).toHaveLength(1);
    expect(other.channel.sent).toEqual([]);
  });

  it("copies the answer of the session the page shows, not the active one", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "active answer");
    seedSession(provider, "session-B", "shown answer");
    activate(provider, "session-A");
    const page = openPage(provider, "session-B");

    await provider.handleCommand({ kind: "copy_last", origin: page.id });

    expect(cardsOf(page.channel).map((card) => card.copyText)).toEqual(["shown answer"]);
  });

  it("still tells the page that there is nothing to copy", async () => {
    const provider = makeProvider();
    const entry = seedSession(provider, "session-B");
    entry.session.messages = [];
    const page = openPage(provider, "session-B");

    await provider.handleCommand({ kind: "copy_last", origin: page.id });

    expect(noticesOf(page.channel)).toEqual([{ kind: "notice", text: "No messages to copy" }]);
    expect(cardsOf(page.channel)).toEqual([]);
  });

  it("writes no clipboard of the PC and shows nothing in VS Code once the page that asked has gone", async () => {
    const { provider, page } = pageOnly();
    provider.selectViaWebView = vi.fn(async () => {
      page.channel.drop();
      return "1";
    });

    await provider.handleCommand({ kind: "copy_messages", scope: "turn", origin: page.id });

    expect(provider.surfaces.has(page.id)).toBe(false);
    expect(vs.clipboard.writeText).not.toHaveBeenCalled();
    expect(shownInVsCode()).toBe(0);
    expect(page.channel.sent).toEqual([]);
  });

  it("gives the card to a page that is still there but follows another session now, and writes no clipboard of the PC", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "active answer");
    seedSession(provider, "session-B", "the answer");
    const page = openPage(provider, "session-B");
    provider.selectViaWebView = vi.fn(async () => {
      provider.moveBrowserSurface(page.id, "session-A");
      return "1";
    });

    await provider.handleCommand({ kind: "copy_messages", scope: "turn", origin: page.id });

    expect(cardsOf(page.channel)).toHaveLength(1);
    expect(vs.clipboard.writeText).not.toHaveBeenCalled();
    expect(shownInVsCode()).toBe(0);
  });
});

describe("a copy that a face of VS Code asked for", () => {
  it("writes the clipboard of the PC and says so in VS Code, and gives a page of the session nothing", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "the answer");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");

    await provider.handleCommand({ kind: "copy_last", origin: sidebar });

    expect(vs.clipboard.writeText).toHaveBeenCalledWith("the answer");
    expect(vs.info).toHaveBeenCalledWith("Copied to clipboard");
    expect(page.channel.sent).toEqual([]);
  });

  it("writes the clipboard of the PC for a copy of the command palette, which no face asked for", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "the answer");
    activate(provider, "session-A");
    const page = openPage(provider, "session-A");

    await provider.copyLastMessage();

    expect(vs.clipboard.writeText).toHaveBeenCalledWith("the answer");
    expect(vs.info).toHaveBeenCalledWith("Copied to clipboard");
    expect(page.channel.sent).toEqual([]);
  });
});

describe("an extension overlay that copies with OSC 52", () => {
  const text = "copied by the overlay";
  const osc52 = `\u001b]52;c;${Buffer.from(text, "utf8").toString("base64")}\u0007`;

  async function openOverlay(entry: any, pinnedTo: string): Promise<string> {
    const posted: any[] = [];
    entry.uiContext = createExtensionUIContext({
      confirmViaWebView: vi.fn(async () => null),
      inputViaWebView: vi.fn(async () => null),
      editorViaWebView: vi.fn(async () => null),
      selectViaWebView: vi.fn(async () => null),
      postEvent: (message: unknown) => posted.push(message),
      overlaysPinnedTo: (surfaceId: string) =>
        surfaceId === pinnedTo
          ? posted.filter((m) => m.kind === "ext_custom_open").map((m) => m.overlayId)
          : [],
      setWebViewTitle: vi.fn(),
    } as never);
    void entry.uiContext.custom((tui: any) => ({
      render: () => ["overlay"],
      invalidate: () => {},
      handleInput: (data: string) => {
        if (data === "c") tui.terminal.write(osc52);
      },
    }));
    await settle();
    return posted.find((message) => message.kind === "ext_custom_open").overlayId;
  }

  it("gives the page the text as a card when the key came from the page, and writes no clipboard of the PC", async () => {
    const provider = makeProvider();
    const entry = seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const overlayId = await openOverlay(entry, page.id);

    await provider.handleCommand({
      kind: "ext_overlay_key",
      overlayId,
      key: "c",
      modifiers: MODIFIERS,
      origin: page.id,
    });

    expect(cardsOf(page.channel)).toEqual([
      { kind: "info", title: "Copy", body: text, copyText: text },
    ]);
    expect(vs.clipboard.writeText).not.toHaveBeenCalled();
  });

  it("writes the clipboard of the PC when the key came from a face of VS Code", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    const overlayId = await openOverlay(
      provider.sessionTabRegistry.registry.get("session-A"),
      sidebar,
    );

    await provider.handleCommand({
      kind: "ext_overlay_key",
      overlayId,
      key: "c",
      modifiers: MODIFIERS,
      origin: sidebar,
    });

    expect(vs.clipboard.writeText).toHaveBeenCalledWith(text);
    expect(page.channel.sent).toEqual([]);
  });
});
