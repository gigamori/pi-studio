import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

const config = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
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
    getConfiguration: () => ({ get: (key: string) => config.values[key] }),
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

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");
const { createSystemPromptExtension } = await import("./extensions/system-prompt-editor.ts");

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
  return new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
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

function seedSession(provider: any, sessionId: string, systemPrompt: string): any {
  const entry = {
    session: { sessionId, isStreaming: false, sessionFile: undefined, systemPrompt },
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
  expect(provider.attachBrowserSurface(channel, `tab-${sessionId}`)).toBe(true);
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

function stubInitCollaborators(provider: any): void {
  vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
  provider.projectSelector.loadProjectIndex = vi.fn().mockResolvedValue(undefined);
  provider.projectSelector.restoreProjectFromState = vi.fn();
  vi.spyOn(provider, "pushState").mockImplementation(() => {});
  vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
  vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
  vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});
  vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
}

function systemPromptsOf(messages: any[]): any[] {
  return messages.filter((m) => m.kind === "system_prompt");
}

function twoSessions(): { provider: any; entryA: any; entryB: any } {
  const provider = makeProvider();
  const entryA = seedSession(provider, "session-A", "base of A");
  const entryB = seedSession(provider, "session-B", "base of B");
  activate(provider, "session-A");
  provider.sessionSystemPrompts.set("session-A", "custom of A");
  provider.sessionSystemPrompts.set("session-B", "custom of B");
  return { provider, entryA, entryB };
}

beforeEach(() => {
  config.values = { "experimental.systemPromptEditor": true };
  factoryCalls.args.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the system prompt a face shows", () => {
  it("is the custom prompt of the session a page shows, not the active session's", async () => {
    const { provider } = twoSessions();
    const page = openPage(provider, "session-B");
    stubInitCollaborators(provider);

    await provider.commandRoutes.init({ kind: "init", origin: page.id });

    expect(systemPromptsOf(page.channel.sent)).toEqual([
      { kind: "system_prompt", text: "custom of B" },
    ]);
  });

  it("is the prompt the session itself carries when the session it shows has no custom prompt", async () => {
    const { provider } = twoSessions();
    provider.sessionSystemPrompts.delete("session-B");
    const page = openPage(provider, "session-B");
    stubInitCollaborators(provider);

    await provider.commandRoutes.init({ kind: "init", origin: page.id });

    expect(systemPromptsOf(page.channel.sent)).toEqual([
      { kind: "system_prompt", text: "base of B" },
    ]);
  });

  it("is the active session's custom prompt for the sidebar, as before", async () => {
    const { provider } = twoSessions();
    const sidebar = fakeSidebar(provider);
    stubInitCollaborators(provider);

    await provider.commandRoutes.init({ kind: "init", origin: sidebar.id });

    const sent = sidebar.webview.postMessage.mock.calls.map((c: any[]) => c[0]);
    expect(systemPromptsOf(sent)).toEqual([{ kind: "system_prompt", text: "custom of A" }]);
  });

  it("is hidden for every session while the editor setting is off", async () => {
    config.values = {};
    const { provider } = twoSessions();
    const page = openPage(provider, "session-B");
    stubInitCollaborators(provider);

    await provider.commandRoutes.init({ kind: "init", origin: page.id });

    expect(systemPromptsOf(page.channel.sent)).toEqual([
      { kind: "system_prompt", text: "", hidden: true },
    ]);
  });

  it("waits for the prompt of the session it was asked about, and not for the active session's", () => {
    vi.useFakeTimers();
    const { provider, entryB } = twoSessions();
    provider.sessionSystemPrompts.delete("session-B");
    entryB.session.systemPrompt = "";
    const page = openPage(provider, "session-B");
    const target = { to: "surface", surfaceId: page.id };

    provider.pushSystemPrompt(target, "session-B");
    expect(page.channel.sent).toEqual([]);
    entryB.session.systemPrompt = "base of B, built late";
    vi.advanceTimersByTime(500);

    expect(systemPromptsOf(page.channel.sent)).toEqual([
      { kind: "system_prompt", text: "base of B, built late" },
    ]);
  });

  it("falls back to the active session, and says so, for a session the registry does not know", () => {
    const { provider } = twoSessions();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const page = openPage(provider, "session-B");

    provider.pushSystemPrompt({ to: "surface", surfaceId: page.id }, "session-gone");

    expect(warn).toHaveBeenCalledTimes(1);
    expect(systemPromptsOf(page.channel.sent)).toEqual([
      { kind: "system_prompt", text: "custom of A" },
    ]);
  });
});

describe("the system prompt a turn starts with", () => {
  function promptForSession(provider: any): (sessionId: string) => string | null {
    provider.buildMainExtensionFactories(true, {});
    const getter = factoryCalls.args.at(-1)?.[6];
    if (typeof getter !== "function") {
      throw new Error("setup: the prompt getter was not the 7th argument of the factory builder");
    }
    return getter as (sessionId: string) => string | null;
  }

  it("is the custom prompt of the session that starts the turn, whichever session is active", () => {
    const { provider } = twoSessions();
    const promptFor = promptForSession(provider);

    expect(promptFor("session-B")).toBe("custom of B");
    expect(promptFor("session-A")).toBe("custom of A");
  });

  it("replaces the base prompt of a turn with the custom prompt of the session running it", async () => {
    const { provider } = twoSessions();
    let handler: ((event: unknown, ctx: unknown) => Promise<unknown>) | undefined;
    createSystemPromptExtension(promptForSession(provider))({
      on: (evt: string, h: typeof handler) => {
        if (evt === "before_agent_start") handler = h;
      },
    } as any);

    const result = await handler?.(
      { messageType: "user", systemPrompt: "base" },
      { sessionManager: { getSessionId: () => "session-B" } },
    );

    expect(result).toEqual({ systemPrompt: "custom of B" });
  });

  it("is nothing for a session that has no custom prompt", () => {
    const { provider } = twoSessions();
    provider.sessionSystemPrompts.delete("session-B");
    const promptFor = promptForSession(provider);

    expect(promptFor("session-B")).toBeNull();
    expect(promptFor("session-C")).toBeNull();
  });
});

describe("what a page writes to the system prompt", () => {
  it("is kept for the session the page shows, and not for the active session", async () => {
    const { provider } = twoSessions();
    const page = openPage(provider, "session-B");

    await provider.handleCommand({ kind: "set_system_prompt", text: "new of B", origin: page.id });

    expect(provider.sessionSystemPrompts.get("session-B")).toBe("new of B");
    expect(provider.sessionSystemPrompts.get("session-A")).toBe("custom of A");
    expect(page.channel.sent).toEqual([]);
  });

  it("clears only the prompt of the session the page shows when the text is empty", async () => {
    const { provider } = twoSessions();
    const page = openPage(provider, "session-B");

    await provider.handleCommand({ kind: "set_system_prompt", text: "", origin: page.id });

    expect(provider.sessionSystemPrompts.has("session-B")).toBe(false);
    expect(provider.sessionSystemPrompts.get("session-A")).toBe("custom of A");
  });
});
