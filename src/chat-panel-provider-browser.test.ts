import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { WebSocket } from "ws";
import { createSessionExtUiCache } from "./ui-routing.ts";
import { findStateRoot } from "./taskflow-state.ts";
import { boundComposerCommand } from "./composer-test-helpers.ts";

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: (bridge: any) => bridge,
  createStubTheme: () => ({}),
}));

const ports = vi.hoisted(() => ({ base: undefined as number | undefined, count: 10 }));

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
    getConfiguration: () => ({
      get: () => undefined,
      inspect: (key: string) => ({
        globalValue:
          key === "browserAccess.power.enabled"
            ? true
            : key === "browserAccess.power.portRange"
              ? ports.base === undefined
                ? undefined
                : `${ports.base}-${ports.base + ports.count - 1}`
              : undefined,
      }),
    }),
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
vi.mock("./project-trust.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./project-trust.ts")>()),
  getProjectTrust: () => false,
  getStoredProjectTrust: () => null,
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
const { ChatPanelProvider, PALETTE_ORIGIN } = await import("./chat-panel-provider.ts");
const { PAGE_TAB_KIND } = await import("./browser/page.ts");
const { BrowserChat } = await import("./browser-chat.ts");
const { platform } = await import("./core/platform.ts");
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { classifyCommandLabel } = await import("./core/command-policy.ts");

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
  titles: any[];
  closed: { code: number; reason: string } | undefined;
  send(text: string): void;
  close(code: number, reason: string): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: () => void): void;
  deliver(msg: unknown): void;
  deliverText(text: string): void;
  drop(): void;
}

function fakeChannel(): FakeChannel {
  let messageListener: (text: string) => void = () => {};
  const closeListeners: (() => void)[] = [];
  const channel: FakeChannel = {
    sent: [],
    titles: [],
    closed: undefined,
    send: (text) => {
      const frame = JSON.parse(text);
      (frame.kind === "pi_browser_title" ? channel.titles : channel.sent).push(frame);
    },
    close: (code, reason) => {
      channel.closed = { code, reason };
    },
    onMessage: (listener) => {
      messageListener = listener;
    },
    onClose: (listener) => {
      closeListeners.push(listener);
    },
    deliver: (msg) => messageListener(JSON.stringify(msg)),
    deliverText: (text) => messageListener(text),
    drop: () => {
      for (const listener of closeListeners) listener();
    },
  };
  return channel;
}

function fakeSession(sessionId: string): any {
  return { sessionId, isStreaming: false, sessionFile: undefined };
}

function seedSession(provider: any, sessionId: string, tabId = `tab-${sessionId}`): any {
  const entry = {
    session: fakeSession(sessionId),
    tabId,
    sessionId,
    sessionPath: "",
    unsubscribe: () => {},
    uiCache: createSessionExtUiCache(),
    promptsInFlight: 0,
  };
  provider.sessionTabRegistry.registry.set(sessionId, entry);
  provider.sessionTabRegistry.openTabs.push({ tabId, sessionId, sessionPath: "", name: sessionId });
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

function fakeEditorFace(
  provider: any,
  sessionId: string,
): { id: string; webview: { postMessage: any }; panel: { dispose: any } } {
  const webview = { postMessage: vi.fn() };
  const panel = { dispose: vi.fn() };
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
    panelActive: false,
    panel,
  });
  provider.editorSurfaceBySession.set(sessionId, id);
  return { id, webview, panel };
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

beforeEach(() => {
  (vscode.commands.executeCommand as any).mockReset();
});

describe("a page's provider login", () => {
  const oneMethod = { id: "keyed", name: "Keyed", auth: { apiKey: {} } };
  const twoMethods = { id: "both", name: "Both", auth: { apiKey: {}, oauth: {} } };

  function loginWindow(login: unknown = vi.fn().mockResolvedValue(undefined)) {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    seedSession(provider, "session-C");
    activate(provider, "session-B");
    provider.modelRuntime = {
      login,
      logout: vi.fn().mockResolvedValue(undefined),
      getProvider: () => undefined,
      getProviders: () => [oneMethod, twoMethods],
      getProviderAuthStatus: () => ({ configured: false }),
      isUsingOAuth: () => false,
      listCredentials: async () => [],
    };
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-B");
    const origin = { surfaceId: page.id, sessionId: "session-B" };
    return { provider, sidebar, page, origin };
  }

  function spyController(provider: any) {
    const controller = provider.authModelController;
    return {
      push: vi.spyOn(controller, "pushAuthStatus").mockResolvedValue(undefined),
      login: vi.spyOn(controller, "handleLogin").mockResolvedValue(undefined),
      remove: vi.spyOn(controller, "handleRemoveApiKey").mockResolvedValue(undefined),
      logout: vi.spyOn(controller, "handleOAuthLogout").mockResolvedValue(undefined),
    };
  }

  type Calls = ReturnType<typeof spyController>;
  const callsOf = (calls: Calls) => ({
    push: calls.push.mock.calls,
    login: calls.login.mock.calls,
    remove: calls.remove.mock.calls,
    logout: calls.logout.mock.calls,
  });
  const none = { push: [], login: [], remove: [], logout: [] };

  const ENTRIES: [string, object, (page: unknown) => object][] = [
    [
      "auth_status",
      { kind: "auth_status" },
      (page) => ({ ...none, push: [[{ open: true, page }]] }),
    ],
    [
      "auth_login",
      { kind: "auth_login", providerId: "keyed", type: "api_key" },
      (page) => ({ ...none, login: [["keyed", "api_key", page]] }),
    ],
    [
      "remove_key",
      { kind: "remove_key", provider: "keyed" },
      (page) => ({ ...none, remove: [["keyed", page]] }),
    ],
    [
      "oauth_stop",
      { kind: "oauth_stop", provider: "both" },
      (page) => ({ ...none, logout: [["both", page]] }),
    ],
    [
      "/auth",
      { kind: "exec_command", label: "/auth" },
      (page) => ({ ...none, push: [[{ open: true, page }]] }),
    ],
    [
      "/logout",
      { kind: "exec_command", label: "/logout" },
      (page) => ({ ...none, push: [[{ open: true, page }]] }),
    ],
    [
      "/login <provider> with one method",
      { kind: "exec_command", label: "/login keyed" },
      (page) => ({ ...none, login: [["keyed", "api_key", page]] }),
    ],
    [
      "/login <provider> with two methods",
      { kind: "exec_command", label: "/login both" },
      (page) => ({ ...none, push: [[{ open: true, page }]] }),
    ],
  ];

  it.each(ENTRIES)(
    "hands the controller the page's origin for %s",
    async (_label, msg, expected) => {
      const { provider, page, origin } = loginWindow();
      const calls = spyController(provider);

      page.channel.deliver(msg);
      await tick();

      expect(callsOf(calls)).toEqual(expected(origin));
    },
  );

  it.each(ENTRIES)(
    "hands the controller no origin for %s from a face of VS Code",
    async (_label, msg, expected) => {
      const { provider, sidebar } = loginWindow();
      const calls = spyController(provider);

      await provider.handleCommand({ ...msg, origin: sidebar.id });
      await tick();

      expect(callsOf(calls)).toEqual(expected(undefined));
    },
  );

  it.each(["/auth", "/login keyed"])(
    "keeps the origin of %s when the page has left the session before the controller is reached",
    async (label) => {
      for (const leave of [
        (provider: any, id: string) => {
          provider.surfaces.get(id).sessionId = "session-C";
        },
        (provider: any, id: string) => {
          provider.surfaces.delete(id);
        },
      ]) {
        const { provider, page, origin } = loginWindow();
        const calls = spyController(provider);
        const run = provider.executeCommandByLabel.bind(provider);
        vi.spyOn(provider, "executeCommandByLabel").mockImplementation((...args: any[]) => {
          leave(provider, args[1]);
          return run(...args);
        });

        page.channel.deliver({ kind: "exec_command", label });
        await tick();

        const passed =
          label === "/auth"
            ? (calls.push.mock.calls[0]?.[0] as any)?.page
            : calls.login.mock.calls[0]?.[2];
        expect(passed).toEqual(origin);
      }
    },
  );

  it.each([
    ["auth_login with another type", { kind: "auth_login", providerId: "keyed", type: "other" }],
    ["auth_login with no provider", { kind: "auth_login", type: "oauth" }],
    ["auth_login with an empty provider", { kind: "auth_login", providerId: "", type: "oauth" }],
    ["remove_key with no provider", { kind: "remove_key" }],
    ["oauth_stop with a provider that is not a string", { kind: "oauth_stop", provider: 5 }],
  ])("refuses a page's %s with a notice", async (_label, msg) => {
    const { provider, page } = loginWindow();
    const calls = spyController(provider);
    const before = page.channel.sent.length;

    page.channel.deliver(msg);
    await tick();

    expect(callsOf(calls)).toEqual(none);
    expect(page.channel.sent.slice(before)).toEqual([
      { kind: "notice", text: `Browser Access では未対応: ${msg.kind}` },
    ]);
  });

  it("runs a whole OAuth login on the page, in the session it showed", async () => {
    const answers: string[] = [];
    const login = vi.fn(async (_id: string, _type: string, interaction: any) => {
      answers.push(
        await interaction.prompt({
          type: "select",
          message: "Method",
          options: [{ id: "browser", label: "Browser" }],
        }),
      );
      interaction.notify({ type: "auth_url", url: "https://provider.test/authorize" });
      answers.push(await interaction.prompt({ type: "manual_code", message: "Paste" }));
    });
    const { page, sidebar } = loginWindow(login);
    const got = (kind: string) => page.channel.sent.filter((frame) => frame.kind === kind);

    page.channel.deliver({ kind: "auth_login", providerId: "both", type: "oauth" });
    await vi.waitFor(() => expect(got("item_list")).toHaveLength(1));
    const picker = got("item_list")[0];
    expect(picker.sessionId).toBe("session-B");
    page.channel.deliver({ kind: "pick_item", pickerId: picker.pickerId, itemId: "browser" });

    await vi.waitFor(() => expect(got("input")).toHaveLength(1));
    const input = got("input")[0];
    expect(input).toMatchObject({
      sessionId: "session-B",
      link: { url: "https://provider.test/authorize" },
    });
    expect(got("oauth_browser")[0]).toMatchObject({ openHere: true });
    page.channel.deliver({ kind: "input_result", inputId: input.inputId, value: "code" });

    await vi.waitFor(() => expect(got("auth_done")).toEqual([{ kind: "auth_done", ok: true }]));
    expect(answers).toEqual(["browser", "code"]);
    expect(got("notice").map((frame) => frame.text)).toContain("Login succeeded for both");
    expect(vscode.env.openExternal).not.toHaveBeenCalled();
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    const toSidebar = sidebar.webview.postMessage.mock.calls.map((call: any[]) => call[0].kind);
    expect(toSidebar).toContain("input");
    expect(toSidebar).not.toContain("oauth_browser");
    expect(toSidebar).not.toContain("auth_done");
  });
});

describe("attaching a browser page", () => {
  it("shows the session of the tab the page was opened for, as a face of its own kind", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const { id } = openPage(provider, "session-B");

    const surface = provider.surfaces.get(id);

    expect(surface.kind).toBe("browser");
    expect(surface.sessionId).toBe("session-B");
    expect(provider.displayedSessionId(surface)).toBe("session-B");
    expect(provider.browserSurfacesBySession.get("session-B")).toEqual(new Set([id]));
  });

  it("attaches nothing for a tab that is not open", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");

    expect(provider.attachBrowserSurface(fakeChannel(), "no-such-tab")).toBe(false);
    expect(provider.surfaces.size).toBe(0);
  });

  it("attaches nothing for a tab whose session is not loaded", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    provider.sessionTabRegistry.registry.delete("session-B");

    expect(provider.attachBrowserSurface(fakeChannel(), "tab-session-B")).toBe(false);
    expect(provider.surfaces.size).toBe(0);
  });

  it("lets several pages show the same session", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    const second = openPage(provider, "session-B");

    expect(first.id).not.toBe(second.id);
    expect(provider.browserSurfacesBySession.get("session-B")?.size).toBe(2);
  });
});

describe("what a page may send", () => {
  it("stamps each message with the id of its own connection, whatever origin the page wrote", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const { id, channel } = openPage(provider, "session-B");
    const handle = vi.spyOn(provider, "handleCommand").mockResolvedValue(undefined);

    channel.deliver({ kind: "surface_focus", origin: "a-vscode-face" });
    channel.deliver({ kind: "init" });

    expect(handle.mock.calls.map(([msg]) => (msg as any).origin)).toEqual([id, id]);
  });

  it.each([
    ["text that is not JSON", "{oops"],
    ["a JSON string", '"hello"'],
    ["a JSON null", "null"],
    ["an object without a kind", '{"text":"x"}'],
    ["an object whose kind is not a string", '{"kind":4}'],
  ])("drops %s", (_label, text) => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const { channel } = openPage(provider, "session-B");
    const handle = vi.spyOn(provider, "handleCommand").mockResolvedValue(undefined);

    channel.deliverText(text);

    expect(handle).not.toHaveBeenCalled();
  });

  it("ignores a frame that arrives after the page was closed", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const { channel } = openPage(provider, "session-B");
    const handle = vi.spyOn(provider, "handleCommand").mockResolvedValue(undefined);
    provider.closeBrowserSurfaces(4002, "stopped");

    channel.deliver({ kind: "submit", text: "late" });

    expect(handle).not.toHaveBeenCalled();
  });

  it.each([
    "init",
    "surface_focus",
    "overlay_focus",
    "ext_viewport_width",
    "markdown_columns",
    "submit",
    "submit_rich",
    "edit_and_resend",
    "branch_switch",
    "exec_command",
    "new_session",
    "cancel",
    "confirm_result",
    "input_result",
    "pick_item",
    "file_query",
    "set_system_prompt",
    "tree_summarize_branch",
    "tree_detail",
    "open_file",
    "checkpoint_show_diff",
  ] as const)("lets a page send %s", (kind) => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const { id } = openPage(provider, "session-B");

    expect(provider.routeAllowed(kind, id)).toBe(true);
  });

  it.each([
    "tab_close",
    "tab_switch",
    "open_external",
    "compose_draft",
    "export_html",
    "open_in_browser",
    "copy_browser_list_url",
    "settings_open_vscode",
    "checkpoint_open_menu",
    "close_session",
  ] as const)("refuses %s from a page, and tells that page alone", async (kind) => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const other = openPage(provider, "session-B");
    const sidebar = fakeSidebar(provider);
    const route = vi.spyOn(provider.commandRoutes, kind as any);

    await provider.handleCommand({ kind, origin: page.id });

    expect(route).not.toHaveBeenCalled();
    expect(page.channel.sent).toEqual([
      { kind: "notice", text: `Browser Access では未対応: ${kind}` },
    ]);
    expect(other.channel.sent).toEqual([]);
    expect(sidebar.webview.postMessage).not.toHaveBeenCalled();
  });

  it("hands project creation to the session and face that requested it", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const create = vi
      .spyOn(provider.projectSelector, "createInteractive")
      .mockResolvedValue(undefined);
    await provider.handleCommand({
      kind: "project_create",
      name: "",
      requestId: "create-b",
      origin: page.id,
    });
    expect(create).toHaveBeenCalledWith("session-B", page.id, "create-b");
    expect(page.channel.sent).toEqual([]);
  });

  it("holds the faces of VS Code to nothing new", () => {
    const provider = makeProvider();
    const sidebar = fakeSidebar(provider);

    expect(provider.routeAllowed("submit", sidebar.id)).toBe(true);
    expect(provider.routeAllowed("export_html", sidebar.id)).toBe(true);
  });

  it("refuses in the words VS Code's faces get when the command came from one of them", () => {
    const provider = makeProvider();
    const sidebar = fakeSidebar(provider);

    provider.refuseCommand("thing", sidebar.id);

    expect(sidebar.webview.postMessage).toHaveBeenCalledWith({
      kind: "notice",
      text: "Not available here: thing",
    });
  });

  it("does not take a page's focus for the face the user is looking at", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const sidebar = fakeSidebar(provider);

    await provider.handleCommand({ kind: "surface_focus", origin: page.id });
    expect(provider.lastActiveSurfaceId).toBeUndefined();
    await provider.handleCommand({ kind: "surface_focus", origin: sidebar.id });

    expect(provider.lastActiveSurfaceId).toBe(sidebar.id);
  });

  it("never resolves the face the user is looking at to a page", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");

    await provider.handleCommand({ kind: "surface_focus", origin: page.id });

    expect(provider.activeSurface()).toBeUndefined();
  });
});

describe("what reaches a page", () => {
  it("sends it the events of the session it shows when no other face shows that session", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    const page = openPage(provider, "session-B");

    expect(provider.hasSurfaceForSession("session-B")).toBe(true);
    provider.deliver({ to: "session", sessionId: "session-B" }, { kind: "run_start" });

    expect(page.channel.sent).toEqual([{ kind: "run_start" }]);
  });

  it("does not send it the events of another session", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    const page = openPage(provider, "session-B");

    provider.deliver({ to: "session", sessionId: "session-A" }, { kind: "run_start" });

    expect(page.channel.sent).toEqual([]);
  });

  it("sends the same event to every page of the session and to the sidebar that shows it", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const first = openPage(provider, "session-A");
    const second = openPage(provider, "session-A");

    provider.deliver({ to: "session", sessionId: "session-A" }, { kind: "run_start" });

    expect(first.channel.sent).toEqual([{ kind: "run_start" }]);
    expect(second.channel.sent).toEqual([{ kind: "run_start" }]);
    expect(sidebar.webview.postMessage).toHaveBeenCalledTimes(1);
  });

  it("stops counting a session as shown once its last page is gone", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    const first = openPage(provider, "session-B");
    const second = openPage(provider, "session-B");

    first.channel.drop();
    expect(provider.hasSurfaceForSession("session-B")).toBe(true);
    second.channel.drop();

    expect(provider.hasSurfaceForSession("session-B")).toBe(false);
    expect(provider.browserSurfacesBySession.has("session-B")).toBe(false);
  });

  it("sends a page nothing through the webview interface", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const sidebar = fakeSidebar(provider);

    provider.deliver({ to: "allSurfaces" }, { kind: "notice", text: "all" });

    expect(page.channel.sent).toEqual([{ kind: "notice", text: "all" }]);
    expect(sidebar.webview.postMessage).toHaveBeenCalledTimes(1);
  });
});

describe("the extension UI of a session", () => {
  function bridgeOf(provider: any, sessionId: string, entry: any): any {
    return provider.buildSessionUiContext(sessionId, entry.uiCache);
  }

  it("goes to the pages that show the session, whether or not it is the active one", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    const entryB = seedSession(provider, "session-B");
    activate(provider, "session-A");
    const page = openPage(provider, "session-B");

    bridgeOf(provider, "session-B", entryB).postEvent({
      kind: "ext_status",
      key: "k",
      text: "from B",
    });

    expect(page.channel.sent).toEqual([{ kind: "ext_status", key: "k", text: "from B" }]);
    expect(entryB.uiCache.extStatus.get("k")).toBe("from B");
  });

  it("goes to the sidebar and to the pages when the session is the active one", () => {
    const provider = makeProvider();
    const entryA = seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");

    bridgeOf(provider, "session-A", entryA).postEvent({
      kind: "ext_widget",
      key: "w",
      lines: ["x"],
    });

    expect(page.channel.sent).toEqual([{ kind: "ext_widget", key: "w", lines: ["x"] }]);
    expect(sidebar.webview.postMessage).toHaveBeenCalledTimes(1);
  });

  it("does not go to a page showing another session", () => {
    const provider = makeProvider();
    const entryA = seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    const page = openPage(provider, "session-B");

    bridgeOf(provider, "session-A", entryA).postEvent({
      kind: "ext_status",
      key: "k",
      text: "from A",
    });

    expect(page.channel.sent).toEqual([]);
  });

  it("is sent to a page that starts from the cache of the session it shows, not the active session's", async () => {
    const provider = makeProvider();
    const entryA = seedSession(provider, "session-A");
    const entryB = seedSession(provider, "session-B");
    activate(provider, "session-A");
    entryA.uiCache.extStatus.set("k", "status of A");
    entryB.uiCache.extStatus.set("k", "status of B");
    const page = openPage(provider, "session-B");
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
    provider.projectSelector.loadProjectIndex = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.restoreProjectFromState = vi.fn();
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
    vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});

    await provider.commandRoutes.init({ kind: "init", origin: page.id });

    expect(page.channel.sent.filter((m) => m.kind === "ext_status")).toEqual([
      { kind: "ext_status", key: "k", text: "status of B" },
    ]);
  });

  it("is sent to the sidebar from the active session's cache, as before", async () => {
    const provider = makeProvider();
    const entryA = seedSession(provider, "session-A");
    activate(provider, "session-A");
    entryA.uiCache.extStatus.set("k", "status of A");
    const sidebar = fakeSidebar(provider);
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
    provider.projectSelector.loadProjectIndex = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.restoreProjectFromState = vi.fn();
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
    vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});

    await provider.commandRoutes.init({ kind: "init", origin: sidebar.id });

    expect(sidebar.webview.postMessage).toHaveBeenCalledWith({
      kind: "ext_status",
      key: "k",
      text: "status of A",
    });
  });
});

describe("where an overlay of a session is shown", () => {
  it("is the page when only a page shows the session", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");

    expect(provider.overlaySurfaceFor("session-B")).toBe(page.id);
  });

  it("stays on the VS Code face, whichever attached first", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    openPage(provider, "session-A");
    const sidebar = fakeSidebar(provider);

    expect(provider.overlaySurfaceFor("session-A")).toBe(sidebar.id);
  });

  it("never takes a key relayed from VS Code to a page", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    provider.overlayActiveBySurface.set(page.id, true);

    provider.sendOverlayKey("ArrowDown");

    expect(page.channel.sent).toEqual([]);
  });
});

describe("when a page goes", () => {
  it("settles the pending dialogs and keeps every session when the page was the last face", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const drain = vi.spyOn(provider, "drainPendingDialogs");
    const disposeAll = vi
      .spyOn(provider.sessionTabRegistry, "disposeAll")
      .mockResolvedValue(undefined);

    page.channel.drop();

    expect(drain).toHaveBeenCalledTimes(1);
    expect(disposeAll).not.toHaveBeenCalled();
  });

  it("settles a question that was waiting for the page as cancelled", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const answer = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");

    page.channel.drop();

    await expect(answer).resolves.toBeNull();
  });

  it("settles the questions of a session with no tab as cancelled when the last face that showed it goes, and not those of another", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    fakeSidebar(provider);
    const page = openPage(provider, "session-B");
    const forB = provider.confirmViaWebView("Proceed in B?", ["Yes"], undefined, "session-B");
    const forA = provider.confirmViaWebView("Proceed in A?", ["Yes"], undefined, "session-A");
    let settledA = false;
    void forA.then(() => {
      settledA = true;
    });
    const tabs = provider.sessionTabRegistry.openTabs;
    tabs.splice(
      tabs.findIndex((t: any) => t.sessionId === "session-B"),
      1,
    );

    page.channel.drop();

    await expect(forB).resolves.toBeNull();
    await Promise.resolve();
    expect(settledA).toBe(false);
  });

  it("holds the questions of a session with a tab when the last face that showed it goes", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    fakeSidebar(provider);
    const page = openPage(provider, "session-B");
    const forB = provider.confirmViaWebView("Proceed in B?", ["Yes"], undefined, "session-B");
    let settledB = false;
    void forB.then(() => {
      settledB = true;
    });

    page.channel.drop();
    await Promise.resolve();

    expect(settledB).toBe(false);
    expect(provider.sessionStatus("session-B")).toBe("question");
  });

  it("keeps the questions of a session while another face still shows it", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    openPage(provider, "session-B");
    const answer = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-B");
    let settled = false;
    void answer.then(() => {
      settled = true;
    });

    first.channel.drop();
    await Promise.resolve();

    expect(settled).toBe(false);
  });

  it("closes every session when the last face to go was one of VS Code's", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const drain = vi.spyOn(provider, "drainPendingDialogs");
    const disposeAll = vi
      .spyOn(provider.sessionTabRegistry, "disposeAll")
      .mockResolvedValue(undefined);

    provider.detachSurface(sidebar.id);
    provider.afterSurfaceRemoved("sidebar");

    expect(drain).toHaveBeenCalledTimes(1);
    expect(disposeAll).toHaveBeenCalledTimes(1);
  });

  it("closes nothing while a page is still there after VS Code's last face went, and nothing when that page goes", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    const disposeAll = vi
      .spyOn(provider.sessionTabRegistry, "disposeAll")
      .mockResolvedValue(undefined);

    provider.detachSurface(sidebar.id);
    provider.afterSurfaceRemoved("sidebar");
    expect(disposeAll).not.toHaveBeenCalled();
    page.channel.drop();

    expect(disposeAll).not.toHaveBeenCalled();
  });

  it("answers a question with nothing when no face is left, so the work waiting on it stops", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    page.channel.drop();

    await expect(provider.confirmViaWebView("Proceed?", ["Yes"])).resolves.toBeNull();
  });
});

describe("the custom overlay of a surface that goes", () => {
  async function realContextOf(provider: any, sessionId: string, entry: any): Promise<any> {
    const actual = await vi.importActual<typeof import("./extension-ui-context.ts")>(
      "./extension-ui-context.ts",
    );
    const bridge = provider.buildSessionUiContext(sessionId, entry.uiCache);
    entry.uiContext = actual.createExtensionUIContext(bridge);
    return entry.uiContext;
  }

  function openOverlay(ctx: any): { settled: () => boolean; value: () => unknown } {
    let settled = false;
    let value: unknown = "unresolved";
    void ctx
      .custom(() => ({ render: () => ["overlay"], invalidate: () => {}, dispose: () => {} }))
      .then((v: unknown) => {
        settled = true;
        value = v;
      });
    return { settled: () => settled, value: () => value };
  }

  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  const kindsOf = (channel: FakeChannel, kind: string): any[] =>
    channel.sent.filter((m) => m.kind === kind);

  let noise: any[];
  beforeEach(() => {
    noise = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
    ];
  });
  afterEach(() => {
    for (const spy of noise) spy.mockRestore();
  });

  it("3a: resolves with undefined when the only page that shows the session goes (the old connection ends first)", async () => {
    const provider = makeProvider();
    const entry = seedSession(provider, "session-A");
    activate(provider, "session-A");
    const page = openPage(provider, "session-A");
    const ctx = await realContextOf(provider, "session-A", entry);
    const overlay = openOverlay(ctx);
    expect(kindsOf(page.channel, "ext_custom_open")).toHaveLength(1);
    expect(overlay.settled()).toBe(false);

    page.channel.drop();
    await tick();

    expect(overlay.settled()).toBe(true);
    expect(overlay.value()).toBeUndefined();
    expect(kindsOf(page.channel, "ext_custom_close")).toEqual([]);
  });

  it("3b: resolves with undefined when the page is replaced (the new connection is up before the old one ends), and the new page is sent no close", async () => {
    const provider = makeProvider();
    const entry = seedSession(provider, "session-A");
    activate(provider, "session-A");
    const first = openPage(provider, "session-A");
    const ctx = await realContextOf(provider, "session-A", entry);
    const overlay = openOverlay(ctx);
    expect(kindsOf(first.channel, "ext_custom_open")).toHaveLength(1);
    const second = openPage(provider, "session-A");

    first.channel.drop();
    await tick();

    expect(overlay.settled()).toBe(true);
    expect(overlay.value()).toBeUndefined();
    expect(kindsOf(second.channel, "ext_custom_close")).toEqual([]);
    expect(kindsOf(second.channel, "ext_custom_open")).toEqual([]);
  });

  it("4: resolves the overlay pinned to the page that goes while two pages and the sidebar show the session", async () => {
    const provider = makeProvider();
    const entry = seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const first = openPage(provider, "session-A");
    const second = openPage(provider, "session-A");
    const ctx = await realContextOf(provider, "session-A", entry);
    let overlay!: ReturnType<typeof openOverlay>;
    runAs(provider, "stats", () => {
      overlay = openOverlay(ctx);
    });
    await provider.handleCommand({ kind: "stats", origin: first.id });
    expect(kindsOf(first.channel, "ext_custom_open")).toHaveLength(1);
    expect(kindsOf(second.channel, "ext_custom_open")).toEqual([]);
    expect(sentToSidebar(sidebar).filter((m) => m.kind === "ext_custom_open")).toEqual([]);

    first.channel.drop();
    await tick();

    expect(overlay.settled()).toBe(true);
    expect(overlay.value()).toBeUndefined();
  });

  it("4 (control): an overlay pinned to the sidebar stays open when a page that shows the same session goes", async () => {
    const provider = makeProvider();
    const entry = seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    const ctx = await realContextOf(provider, "session-A", entry);
    const overlay = openOverlay(ctx);
    expect(sentToSidebar(sidebar).filter((m) => m.kind === "ext_custom_open")).toHaveLength(1);
    expect(kindsOf(page.channel, "ext_custom_open")).toEqual([]);

    page.channel.drop();
    await tick();

    expect(overlay.settled()).toBe(false);
    expect(sentToSidebar(sidebar).filter((m) => m.kind === "ext_custom_close")).toEqual([]);
  });
});

describe("closing pages", () => {
  it("closes the pages of a session with the closed-tab code when its state is dropped, and the other pages stay", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    const gone = openPage(provider, "session-B");
    const stays = openPage(provider, "session-A");
    const sessionTabs = provider.sessionTabRegistry.tabs.length;

    provider.dropSessionState("session-B");

    expect(gone.channel.closed).toEqual({ code: 4003, reason: "This chat was closed in VS Code." });
    expect(stays.channel.closed).toBeUndefined();
    expect(provider.surfaces.has(gone.id)).toBe(false);
    expect(provider.sessionTabRegistry.tabs).toHaveLength(sessionTabs);
    expect(provider.sessionTabRegistry.sessionRegistry.has("session-B")).toBe(true);
  });

  it("does not leave the page in the books after it was closed from here", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");

    provider.dropSessionState("session-B");
    page.channel.drop();

    expect(provider.hasSurfaceForSession("session-B")).toBe(false);
    expect(provider.surfaces.size).toBe(0);
  });

  it("closes every page with the code it is given, and no VS Code face", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const first = openPage(provider, "session-A");
    const second = openPage(provider, "session-B");

    provider.closeBrowserSurfaces(4002, "stopped");

    expect(first.channel.closed).toEqual({ code: 4002, reason: "stopped" });
    expect(second.channel.closed).toEqual({ code: 4002, reason: "stopped" });
    expect([...provider.surfaces.keys()]).toEqual([sidebar.id]);
  });
});

describe("answering a question that every page of a session shows", () => {
  it("closes it on every page and takes the first answer only", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    const second = openPage(provider, "session-B");
    const answer = provider.confirmViaWebView("Proceed?", ["Yes", "No"], undefined, "session-B");
    const asked = first.channel.sent.find((m) => m.kind === "confirm");
    expect(second.channel.sent.find((m) => m.kind === "confirm")?.confirmId).toBe(asked.confirmId);

    provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: asked.confirmId,
      choice: "Yes",
      origin: first.id,
    });
    provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: asked.confirmId,
      choice: null,
      origin: second.id,
    });

    await expect(answer).resolves.toBe("Yes");
    const dismissals = (channel: FakeChannel) =>
      channel.sent.filter((m) => m.kind === "dismiss_dialog");
    expect(dismissals(first.channel)).toEqual([
      { kind: "dismiss_dialog", dialogId: asked.confirmId },
    ]);
    expect(dismissals(second.channel)).toEqual([
      { kind: "dismiss_dialog", dialogId: asked.confirmId },
    ]);
  });

  it("closes a question for text the same way", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    const second = openPage(provider, "session-B");
    const answer = provider.inputViaWebView(
      "Name?",
      undefined,
      undefined,
      undefined,
      undefined,
      "session-B",
    );
    const asked = second.channel.sent.find((m) => m.kind === "input");

    provider.commandRoutes.input_result({
      kind: "input_result",
      inputId: asked.inputId,
      value: "text",
      origin: second.id,
    });

    await expect(answer).resolves.toBe("text");
    expect(first.channel.sent.filter((m) => m.kind === "dismiss_dialog")).toEqual([
      { kind: "dismiss_dialog", dialogId: asked.inputId },
    ]);
  });

  it("closes it on the VS Code face of the session too", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    const answer = provider.confirmViaWebView("Proceed?", ["Yes"], undefined, "session-A");
    const asked = page.channel.sent.find((m) => m.kind === "confirm");

    provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: asked.confirmId,
      choice: "Yes",
      origin: page.id,
    });

    await expect(answer).resolves.toBe("Yes");
    expect(sidebar.webview.postMessage).toHaveBeenCalledWith({
      kind: "dismiss_dialog",
      dialogId: asked.confirmId,
    });
  });

  it("does not close anything for an answer that no question was waiting for", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");

    provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: "nothing-waits",
      choice: "Yes",
      origin: page.id,
    });

    expect(page.channel.sent).toEqual([]);
  });
});

describe("moving pages between sessions", () => {
  it("moves every page of a session when the session is replaced, and says nothing when the tab is the same", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B", "tab-1");
    const first = openPage(provider, "session-B");
    const second = openPage(provider, "session-B");
    provider.sessionTabRegistry.openTabs[0].sessionId = "session-B2";

    provider.retargetBrowserSurfaces("session-B", "session-B2");

    expect(provider.surfaces.get(first.id).sessionId).toBe("session-B2");
    expect(provider.surfaces.get(second.id).sessionId).toBe("session-B2");
    expect([...provider.browserSurfacesBySession.keys()]).toEqual(["session-B2"]);
    expect(first.channel.sent).toEqual([]);
  });

  it("moves one page alone, and tells that page the tab it shows now", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B", "tab-1");
    seedSession(provider, "session-C", "tab-2");
    const moved = openPage(provider, "session-B");
    const stays = openPage(provider, "session-B");

    expect(provider.moveBrowserSurface(moved.id, "session-C")).toBe(true);

    expect(provider.surfaces.get(moved.id).sessionId).toBe("session-C");
    expect(provider.surfaces.get(stays.id).sessionId).toBe("session-B");
    expect(provider.browserSurfacesBySession.get("session-B")).toEqual(new Set([stays.id]));
    expect(provider.browserSurfacesBySession.get("session-C")).toEqual(new Set([moved.id]));
    expect(moved.channel.sent).toEqual([{ kind: PAGE_TAB_KIND, tabId: "tab-2" }]);
    expect(stays.channel.sent).toEqual([]);
  });

  it("does not move a page to the session it already shows, or a face that is not a page", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const sidebar = fakeSidebar(provider);

    expect(provider.moveBrowserSurface(page.id, "session-B")).toBe(false);
    expect(provider.moveBrowserSurface(sidebar.id, "session-B")).toBe(false);
    expect(provider.moveBrowserSurface("no-such-face", "session-B")).toBe(false);
  });

  it("follows a new session for the page that asked, and repaints that session's faces", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B", "tab-1");
    seedSession(provider, "session-C", "tab-2");
    const asking = openPage(provider, "session-B");
    const staying = openPage(provider, "session-B");
    const pushState = vi.spyOn(provider, "pushState").mockImplementation(() => {});
    const pushMessages = vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    const pushSystemPrompt = vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    provider.projectSelector.restoreProjectFromState = vi.fn();
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
    const follow = provider.captureFollowOrigin(asking.id);

    follow(fakeSession("session-C"));

    expect(provider.surfaces.get(asking.id).sessionId).toBe("session-C");
    expect(provider.surfaces.get(staying.id).sessionId).toBe("session-B");
    const target = { to: "session", sessionId: "session-C" };
    expect(pushState).toHaveBeenCalledWith(target, "session-C");
    expect(pushMessages).toHaveBeenCalledWith(target, "session-C");
    expect(pushSystemPrompt).toHaveBeenCalledWith(target, "session-C");
    expect(asking.channel.sent).toContainEqual({ kind: PAGE_TAB_KIND, tabId: "tab-2" });
  });

  it("leaves a page where it is when the command came from a face that is not a page", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    seedSession(provider, "session-C");
    activate(provider, "session-B");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-B");
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    const follow = provider.captureFollowOrigin(sidebar.id);

    follow(fakeSession("session-C"));

    expect(provider.surfaces.get(page.id).sessionId).toBe("session-B");
  });

  it("takes the pages of a replaced session to the session that replaced it before the old one is retired", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B", "tab-1");
    activate(provider, "session-B");
    const page = openPage(provider, "session-B");
    const order: string[] = [];
    vi.spyOn(provider, "confirmSessionReplacement").mockResolvedValue(true);
    vi.spyOn(provider.sessionTabRegistry, "openSessionFromPath").mockResolvedValue(
      fakeSession("session-C"),
    );
    vi.spyOn(provider.sessionTabRegistry, "activateSession").mockImplementation(() => {});
    vi.spyOn(provider.sessionTabRegistry, "replaceTabSession").mockImplementation(() => {});
    vi.spyOn(provider.sessionTabRegistry, "retireEntry").mockImplementation(async () => {
      order.push(`retire:${provider.surfaces.get(page.id)?.sessionId}`);
    });
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    const pushSystemPrompt = vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    vi.spyOn(provider, "syncSurfaceTitles").mockImplementation(() => {});
    provider.servicesConfig = {};
    const bucket = provider.ownerDialogState("session-B");
    bucket.resumeSessionIds.set("/path/to/C.jsonl", "session-C");
    bucket.pickerData.set("resume", new Map([["/path/to/C.jsonl", "/path/to/C.jsonl"]]));

    await provider.handlePickerSelect("resume", "/path/to/C.jsonl", page.id);

    expect(order).toEqual(["retire:session-C"]);
    expect(provider.browserSurfacesBySession.has("session-B")).toBe(false);
    expect(pushSystemPrompt).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-C" },
      "session-C",
    );
  });

  function extensionSwitch(): any {
    const provider = makeProvider();
    const entryB = seedSession(provider, "session-B", "tab-1");
    activate(provider, "session-B");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-B");
    provider.servicesConfig = {};
    vi.spyOn(provider, "confirmSessionReplacement").mockResolvedValue(true);
    vi.spyOn(provider.sessionTabRegistry, "openSessionFromPath").mockResolvedValue(
      fakeSession("session-C"),
    );
    vi.spyOn(provider.sessionTabRegistry, "registerNewTab").mockImplementation((session: any) => {
      seedSession(provider, session.sessionId, "tab-2");
      activate(provider, session.sessionId);
    });
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    vi.spyOn(provider, "syncSurfaceTitles").mockImplementation(() => {});
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
    const restoreProject = vi.fn();
    provider.projectSelector.restoreProjectFromState = restoreProject;
    const switchTo = (sessionPath: string) =>
      provider.buildCommandContextActions(entryB).switchSession(sessionPath);
    return { provider, sidebar, page, restoreProject, switchTo };
  }

  it("follows the session an extension switches to for the page whose command asked, in a new tab", async () => {
    const { provider, page, restoreProject, switchTo } = extensionSwitch();
    let result: any;
    runAs(provider, "stats", async () => {
      result = await switchTo("/path/to/C.jsonl");
    });

    await provider.handleCommand({ kind: "stats", origin: page.id });

    expect(result).toEqual({ cancelled: false });
    expect(provider.surfaces.get(page.id).sessionId).toBe("session-C");
    expect(provider.browserSurfacesBySession.has("session-B")).toBe(false);
    expect(page.channel.sent).toContainEqual({ kind: PAGE_TAB_KIND, tabId: "tab-2" });
    expect(restoreProject).toHaveBeenCalledWith("session-C", {
      to: "session",
      sessionId: "session-C",
    });
  });

  it("follows the session an extension switches to when that session already has a tab", async () => {
    const { provider, page, restoreProject, switchTo } = extensionSwitch();
    seedSession(provider, "session-C", "tab-2");
    provider.sessionTabRegistry.openTabs.find((t: any) => t.sessionId === "session-C").sessionPath =
      "/path/to/C.jsonl";
    vi.spyOn(provider.sessionTabRegistry, "handleTabSwitch").mockImplementation(async () => {
      activate(provider, "session-C");
    });
    runAs(provider, "stats", () => switchTo("/path/to/C.jsonl"));

    await provider.handleCommand({ kind: "stats", origin: page.id });

    expect(provider.surfaces.get(page.id).sessionId).toBe("session-C");
    expect(page.channel.sent).toContainEqual({ kind: PAGE_TAB_KIND, tabId: "tab-2" });
    expect(restoreProject).toHaveBeenCalledWith("session-C", {
      to: "session",
      sessionId: "session-C",
    });
  });

  it("leaves a page where it is when an extension switches for work a face that is not a page started", async () => {
    const { provider, sidebar, page, restoreProject, switchTo } = extensionSwitch();
    runAs(provider, "stats", () => switchTo("/path/to/C.jsonl"));

    await provider.handleCommand({ kind: "stats", origin: sidebar.id });

    expect(provider.sessionTabRegistry.activeSessionId).toBe("session-C");
    expect(provider.surfaces.get(page.id).sessionId).toBe("session-B");
    expect(page.channel.sent).toEqual([]);
    expect(restoreProject).not.toHaveBeenCalled();
  });
});

describe("Open on the line that names a session waiting for an answer", () => {
  function stubRepaint(provider: any): void {
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    provider.projectSelector.restoreProjectFromState = vi.fn();
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
  }

  function fakeEditor(provider: any, id: string, sessionId: string): { id: string; reveal: any } {
    const reveal = vi.fn();
    provider.surfaces.set(id, {
      id,
      host: {
        kind: "editor",
        webview: { postMessage: vi.fn() },
        setTitle: vi.fn(),
        reveal,
        onDidDispose: () => ({ dispose: () => {} }),
      },
      subscriptions: [],
      initSeen: false,
      kind: "editor",
      sessionId,
    });
    provider.editorSurfaceBySession.set(sessionId, id);
    return { id, reveal };
  }

  const openWaiting = (provider: any, origin: string, sessionId: string) =>
    provider.commandRoutes.open_waiting_session({
      kind: "open_waiting_session",
      sessionId,
      origin,
    });

  it("moves the page that sent it to that session alone, and sends it the question held there", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "tab-1");
    seedSession(provider, "session-B", "tab-2");
    activate(provider, "session-A");
    fakeSidebar(provider);
    const asking = openPage(provider, "session-A");
    const staying = openPage(provider, "session-A");
    stubRepaint(provider);
    void provider.confirmViaWebView("Proceed in B?", ["Yes"], undefined, "session-B");
    expect(provider.sessionStatus("session-B"), "no face shows B, so its question is held").toBe(
      "question",
    );
    expect(asking.channel.sent.filter((m: any) => m.kind === "confirm")).toEqual([]);

    await openWaiting(provider, asking.id, "session-B");

    expect(provider.surfaces.get(asking.id).sessionId).toBe("session-B");
    expect(provider.surfaces.get(staying.id).sessionId).toBe("session-A");
    expect(asking.channel.sent).toContainEqual({ kind: PAGE_TAB_KIND, tabId: "tab-2" });
    expect(asking.channel.sent.filter((m: any) => m.kind === "confirm")).toEqual([
      expect.objectContaining({ message: "Proceed in B?", sessionId: "session-B" }),
    ]);
    expect(staying.channel.sent.filter((m: any) => m.kind === "confirm")).toEqual([]);
  });

  it("leaves the page where it is for the session it shows, a loaded session with no tab, or a tab whose session is not loaded", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "tab-1");
    seedSession(provider, "session-tabless", "tab-2");
    provider.sessionTabRegistry.openTabs.pop();
    provider.sessionTabRegistry.openTabs.push({
      tabId: "tab-3",
      sessionId: "session-unloaded",
      sessionPath: "",
      name: "unloaded",
    });
    const page = openPage(provider, "session-A");
    const repaint = vi.spyOn(provider, "followOriginAndRepaint");

    for (const sessionId of ["session-A", "session-tabless", "session-unloaded", "session-none"]) {
      await openWaiting(provider, page.id, sessionId);
    }

    expect(provider.surfaces.get(page.id).sessionId).toBe("session-A");
    expect(repaint).not.toHaveBeenCalled();
    expect(page.channel.sent).toEqual([]);
  });

  it("opens the session's own editor tab for an editor face, which keeps showing its own session", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "tab-1");
    seedSession(provider, "session-B", "tab-2");
    const editor = fakeEditor(provider, "editor-A", "session-A");
    const openInEditor = vi.spyOn(provider, "openSessionInEditor").mockImplementation(() => {});

    await openWaiting(provider, editor.id, "session-B");

    expect(openInEditor).toHaveBeenCalledExactlyOnceWith("session-B");
    expect(provider.surfaces.get(editor.id).sessionId).toBe("session-A");
  });

  it("brings forward the editor tab the session already has, and opens no other", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "tab-1");
    seedSession(provider, "session-B", "tab-2");
    const editorA = fakeEditor(provider, "editor-A", "session-A");
    const editorB = fakeEditor(provider, "editor-B", "session-B");
    (vscode.window.createWebviewPanel as any).mockClear();

    await openWaiting(provider, editorA.id, "session-B");

    expect(editorB.reveal).toHaveBeenCalledOnce();
    expect(editorA.reveal).not.toHaveBeenCalled();
    expect(vscode.window.createWebviewPanel).not.toHaveBeenCalled();
  });

  it("does nothing for the sidebar, which marks the waiting tab on its strip", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "tab-1");
    seedSession(provider, "session-B", "tab-2");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const openInEditor = vi.spyOn(provider, "openSessionInEditor").mockImplementation(() => {});
    const repaint = vi.spyOn(provider, "followOriginAndRepaint");

    await openWaiting(provider, sidebar.id, "session-B");

    expect(openInEditor).not.toHaveBeenCalled();
    expect(repaint).not.toHaveBeenCalled();
    expect(provider.sessionTabRegistry.activeSessionId).toBe("session-A");
  });
});

describe("the title of a page", () => {
  const TITLE = (title: string) => ({ kind: "pi_browser_title", title });

  function renameTab(provider: any, sessionId: string, name: string): void {
    vi.spyOn(provider.sessionTabRegistry, "renameTabFromUser").mockImplementation(
      (id: unknown, newName: unknown) => {
        provider.sessionTabRegistry.openTabs.find((t: any) => t.sessionId === id).name = newName;
      },
    );
    provider.platformRoutes().tab_rename({ kind: "tab_rename", sessionId, name });
  }

  it("is the name of the tab the page shows, told to the page when it connects", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    provider.sessionTabRegistry.openTabs[0].name = "Release notes";

    const page = openPage(provider, "session-B");

    expect(page.channel.titles).toEqual([TITLE("Release notes")]);
    expect(page.channel.sent).toEqual([]);
  });

  it("is not told to a page whose tab has no name", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    provider.sessionTabRegistry.openTabs[0].name = "";

    const page = openPage(provider, "session-B");

    expect(page.channel.titles).toEqual([]);
  });

  it("is the name the tab has when each page connects", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    provider.sessionTabRegistry.openTabs[0].name = "Later name";

    const second = openPage(provider, "session-B");

    expect(first.channel.titles).toEqual([TITLE("session-B")]);
    expect(second.channel.titles).toEqual([TITLE("Later name")]);
  });

  it("changes on every page that shows a session when its tab is renamed, and on no other page", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B", "tab-1");
    seedSession(provider, "session-C", "tab-2");
    const first = openPage(provider, "session-B");
    const second = openPage(provider, "session-B");
    const other = openPage(provider, "session-C");

    renameTab(provider, "session-B", "Renamed");

    expect(first.channel.titles).toEqual([TITLE("session-B"), TITLE("Renamed")]);
    expect(second.channel.titles).toEqual([TITLE("session-B"), TITLE("Renamed")]);
    expect(other.channel.titles).toEqual([TITLE("session-C")]);
  });

  it("changes on each page when the titles are synced after the name of its tab changed", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B", "tab-1");
    seedSession(provider, "session-C", "tab-2");
    const changed = openPage(provider, "session-B");
    const unchanged = openPage(provider, "session-C");
    provider.sessionTabRegistry.openTabs[0].name = "Changed";

    provider.syncSurfaceTitles();

    expect(changed.channel.titles).toEqual([TITLE("session-B"), TITLE("Changed")]);
    expect(unchanged.channel.titles).toEqual([TITLE("session-C")]);
  });

  it("changes on the page of the active session when its first message gives the tab a name", () => {
    const provider = makeProvider();
    const entry = seedSession(provider, "session-B", "tab-1");
    seedSession(provider, "session-C", "tab-2");
    activate(provider, "session-B");
    provider.sessionTabRegistry.openTabs[0].name = "Session 1";
    const shown = openPage(provider, "session-B");
    const other = openPage(provider, "session-C");
    entry.session.messages = [{ role: "user", content: "First ask" }];

    provider.sessionTabRegistry.syncTabName(entry.session);

    expect(shown.channel.titles).toEqual([TITLE("Session 1"), TITLE("First ask")]);
    expect(other.channel.titles).toEqual([TITLE("session-C")]);
  });

  it("changes on every page that shows a session when the session dashboard renames it, and on no other page", () => {
    const provider = makeProvider();
    const entryB = seedSession(provider, "session-B", "tab-1");
    seedSession(provider, "session-C", "tab-2");
    entryB.session.setSessionName = vi.fn();
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    const first = openPage(provider, "session-B");
    const second = openPage(provider, "session-B");
    const other = openPage(provider, "session-C");

    provider.sessionTabRegistry.renameTabFromUser("session-B", "New");

    expect(first.channel.titles).toEqual([TITLE("session-B"), TITLE("New")]);
    expect(second.channel.titles).toEqual([TITLE("session-B"), TITLE("New")]);
    expect(other.channel.titles).toEqual([TITLE("session-C")]);
  });

  it("is told to a page only when it differs from the one the page was told last", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");

    provider.syncSurfaceTitles();
    provider.syncSurfaceTitles();
    renameTab(provider, "session-B", "session-B");

    expect(page.channel.titles).toEqual([TITLE("session-B")]);
  });

  it("is left alone on the sidebar, whatever its session is called", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    activate(provider, "session-B");
    const sidebar = fakeSidebar(provider);
    const surface = provider.surfaces.get(sidebar.id);

    provider.syncSurfaceTitles();

    expect(surface.host.setTitle).not.toHaveBeenCalled();
  });

  it("becomes the name of the tab a page is moved to, and the other pages of its old session keep theirs", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B", "tab-1");
    seedSession(provider, "session-C", "tab-2");
    provider.sessionTabRegistry.openTabs[1].name = "Name C";
    const moved = openPage(provider, "session-B");
    const stays = openPage(provider, "session-B");

    provider.moveBrowserSurface(moved.id, "session-C");

    expect(moved.channel.titles).toEqual([TITLE("session-B"), TITLE("Name C")]);
    expect(moved.channel.sent).toEqual([{ kind: PAGE_TAB_KIND, tabId: "tab-2" }]);
    expect(stays.channel.titles).toEqual([TITLE("session-B")]);
  });

  it("becomes the name of the new session once, for the page that followed a /new", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B", "tab-1");
    seedSession(provider, "session-C", "tab-2");
    provider.sessionTabRegistry.openTabs[1].name = "Name C";
    const asking = openPage(provider, "session-B");
    const staying = openPage(provider, "session-B");
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    provider.projectSelector.restoreProjectFromState = vi.fn();
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
    const follow = provider.captureFollowOrigin(asking.id);

    follow(fakeSession("session-C"));

    expect(asking.channel.titles).toEqual([TITLE("session-B"), TITLE("Name C")]);
    expect(staying.channel.titles).toEqual([TITLE("session-B")]);
  });

  it("is what an extension sets for a session, on each page that shows it and no other", () => {
    const provider = makeProvider();
    const entryB = seedSession(provider, "session-B");
    seedSession(provider, "session-C");
    const first = openPage(provider, "session-B");
    const second = openPage(provider, "session-B");
    const other = openPage(provider, "session-C");

    provider.buildSessionUiContext("session-B", entryB.uiCache).setWebViewTitle("From extension");

    expect(first.channel.titles.at(-1)).toEqual(TITLE("From extension"));
    expect(second.channel.titles.at(-1)).toEqual(TITLE("From extension"));
    expect(other.channel.titles).toEqual([TITLE("session-C")]);
  });
});

describe("a menu pick that puts text in the input", () => {
  it("puts it in the face that asked, and does not bring a VS Code face forward for a page", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const other = openPage(provider, "session-B");
    const focus = vi.spyOn(provider, "focusChat").mockImplementation(() => {});

    await provider.executeCommandByLabel("/subagent", page.id);

    expect(page.channel.sent).toEqual([{ kind: "inject_text", text: "/subagent " }]);
    expect(other.channel.sent).toEqual([]);
    expect(focus).not.toHaveBeenCalled();
  });

  it("puts it in the face that asked and brings VS Code forward for a VS Code face", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    const focus = vi.spyOn(provider, "focusChat").mockImplementation(() => {});

    await provider.executeCommandByLabel("/subagent", sidebar.id);

    expect(sidebar.webview.postMessage).toHaveBeenCalledWith({
      kind: "inject_text",
      text: "/subagent ",
    });
    expect(page.channel.sent).toEqual([]);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("goes to the face the user is looking at when the palette asks for it", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");

    provider.insertTextToInput("typed");

    expect(sidebar.webview.postMessage).toHaveBeenCalledWith({
      kind: "inject_text",
      text: "typed",
    });
    expect(page.channel.sent).toEqual([]);
  });
});

describe("pre-rendering for a session only a page shows", () => {
  it("uses the width the page reported", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    provider.viewportWidthBySurface.set(page.id, 120);

    expect(provider.representativeViewportWidth("session-B")).toBe(120);
  });

  it("prefers the width of a VS Code face", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    provider.viewportWidthBySurface.set(page.id, 120);
    provider.viewportWidthBySurface.set(sidebar.id, 90);

    expect(provider.representativeViewportWidth("session-A")).toBe(90);
  });

  describe("the width the extension UI of the session renders at", () => {
    function withUiContext(provider: any, sessionId: string): ReturnType<typeof vi.fn> {
      const setViewportWidth = vi.fn();
      seedSession(provider, sessionId).uiContext = { setViewportWidth };
      return setViewportWidth;
    }

    it("stays the width of a VS Code face when a page reports a wider one", () => {
      const provider = makeProvider();
      const setViewportWidth = withUiContext(provider, "session-A");
      activate(provider, "session-A");
      const sidebar = fakeSidebar(provider);
      const page = openPage(provider, "session-A");

      provider.commandRoutes.ext_viewport_width({
        kind: "ext_viewport_width",
        columns: 90,
        origin: sidebar.id,
      });
      provider.commandRoutes.ext_viewport_width({
        kind: "ext_viewport_width",
        columns: 120,
        origin: page.id,
      });

      expect(setViewportWidth.mock.calls.map(([width]) => width)).toEqual([90, 90]);
    });

    it("is the width of the page when no VS Code face shows the session", () => {
      const provider = makeProvider();
      const setViewportWidth = withUiContext(provider, "session-B");
      const page = openPage(provider, "session-B");

      provider.commandRoutes.ext_viewport_width({
        kind: "ext_viewport_width",
        columns: 120,
        origin: page.id,
      });

      expect(setViewportWidth.mock.calls.map(([width]) => width)).toEqual([120]);
    });
  });
});

describe("the Open in Browser button", () => {
  function configsOf(webview: { postMessage: any }): any[] {
    return webview.postMessage.mock.calls
      .map(([m]: any[]) => m)
      .filter((m: any) => m.kind === "ui_config");
  }

  it("is offered to VS Code's faces and withheld from a page, when the window offers it", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    provider.browserChatAvailability = () => true;
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");

    provider.pushUiConfig({ to: "allSurfaces" });

    expect(configsOf(sidebar.webview).map((m) => m.browserChatAvailable)).toEqual([true]);
    expect(
      page.channel.sent.filter((m) => m.kind === "ui_config").map((m) => m.browserChatAvailable),
    ).toEqual([false]);
  });

  it("is withheld from every face when the window does not offer it", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");

    provider.pushUiConfig({ to: "allSurfaces" });

    expect(configsOf(sidebar.webview).map((m) => m.browserChatAvailable)).toEqual([false]);
    expect(
      page.channel.sent.filter((m) => m.kind === "ui_config").map((m) => m.browserChatAvailable),
    ).toEqual([false]);
  });

  it("sends one message when no page is among the faces addressed", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    provider.browserChatAvailability = () => true;
    const sidebar = fakeSidebar(provider);
    openPage(provider, "session-A");

    provider.pushUiConfig({ to: "surface", surfaceId: sidebar.id });

    expect(configsOf(sidebar.webview)).toHaveLength(1);
    expect(configsOf(sidebar.webview)[0].browserChatAvailable).toBe(true);
  });

  it("is sent to every face again when the setting changes", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    let offered = false;
    provider.browserChatAvailability = () => offered;
    provider.pushUiConfig({ to: "allSurfaces" });
    offered = true;

    provider.refreshUiConfig();

    expect(configsOf(sidebar.webview).map((m) => m.browserChatAvailable)).toEqual([false, true]);
    expect(
      page.channel.sent.filter((m) => m.kind === "ui_config").map((m) => m.browserChatAvailable),
    ).toEqual([false, false]);
  });

  it("runs the same command as the palette for the session of the face that was clicked", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);

    await provider.commandRoutes.open_in_browser({ kind: "open_in_browser", origin: sidebar.id });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith("pi-studio.openChatInBrowser", {
      sessionId: "session-A",
    });
  });
});

describe("the button that copies the list URL", () => {
  function configsOf(webview: { postMessage: any }): any[] {
    return webview.postMessage.mock.calls
      .map(([m]: any[]) => m)
      .filter((m: any) => m.kind === "ui_config");
  }

  it("is offered to VS Code's faces only when the window serves the start URL, and never to a page", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    let served = false;
    provider.browserListUrlAvailability = () => served;

    provider.pushUiConfig({ to: "allSurfaces" });
    served = true;
    provider.refreshUiConfig();

    expect(configsOf(sidebar.webview).map((m) => m.browserListUrlAvailable)).toEqual([false, true]);
    expect(
      page.channel.sent.filter((m) => m.kind === "ui_config").map((m) => m.browserListUrlAvailable),
    ).toEqual([false, false]);
  });

  it("runs the palette's command that copies the list URL without a picker", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);

    await provider.commandRoutes.copy_browser_list_url({
      kind: "copy_browser_list_url",
      origin: sidebar.id,
    });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith("pi-studio.copyPowerAccessUrl", {
      pick: false,
    });
  });
});

describe("closing a tab from its browser page", () => {
  it("offers closing only to pages, not VS Code faces", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    provider.pushUiConfig({ to: "allSurfaces" });
    expect(
      sidebar.webview.postMessage.mock.calls
        .map(([m]: any[]) => m)
        .find((m: any) => m.kind === "ui_config").browserCloseTabAvailable,
    ).toBe(false);
    expect(page.channel.sent.find((m) => m.kind === "ui_config").browserCloseTabAvailable).toBe(
      true,
    );
  });

  it("closes only the sending page's session, ignoring a supplied session id", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    const page = openPage(provider, "session-B");
    const close = vi
      .spyOn(provider.sessionTabRegistry, "handleTabClose")
      .mockResolvedValue(undefined);
    await provider.handleCommand({
      kind: "browser_close_tab",
      origin: page.id,
      sessionId: "session-A",
    });
    expect(close).toHaveBeenCalledExactlyOnceWith("session-B");
  });

  it("does nothing for a VS Code face or a missing face", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const close = vi
      .spyOn(provider.sessionTabRegistry, "handleTabClose")
      .mockResolvedValue(undefined);
    await provider.handleCommand({ kind: "browser_close_tab", origin: sidebar.id });
    await provider.handleCommand({ kind: "browser_close_tab", origin: "missing" });
    expect(close).not.toHaveBeenCalled();
  });

  it("tears down a background chat and closes all its pages with the tab-closed code", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    const entry = seedSession(provider, "session-B");
    activate(provider, "session-A");
    const page = openPage(provider, "session-B");
    const other = openPage(provider, "session-B");
    const kept = openPage(provider, "session-A");
    const abort = vi.fn(async () => {});
    entry.session.isStreaming = true;
    entry.session.abort = abort;
    vi.spyOn(provider, "closeMainSession").mockResolvedValue(undefined);
    await provider.handleCommand({ kind: "browser_close_tab", origin: page.id });
    expect(abort).toHaveBeenCalledTimes(1);
    expect(provider.sessionTabRegistry.registry.has("session-B")).toBe(false);
    expect(provider.sessionTabRegistry.tabs.map((t: any) => t.sessionId)).toEqual(["session-A"]);
    expect(provider.sessionTabRegistry.activeSessionId).toBe("session-A");
    expect(page.channel.closed).toEqual({ code: 4003, reason: "This chat was closed in VS Code." });
    expect(other.channel.closed).toEqual(page.channel.closed);
    expect(kept.channel.closed).toBeUndefined();
  });
});

describe("closing a session from its editor face", () => {
  const warn = () => vscode.window.showWarningMessage as any;
  beforeEach(() => {
    warn().mockReset();
  });

  it("offers closing to the VS Code faces, not to pages", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const editor = fakeEditorFace(provider, "session-A");
    const page = openPage(provider, "session-A");
    provider.pushUiConfig({ to: "allSurfaces" });
    const uiConfigOf = (face: { webview: { postMessage: any } }) =>
      face.webview.postMessage.mock.calls
        .map(([m]: any[]) => m)
        .find((m: any) => m.kind === "ui_config");
    expect(uiConfigOf(sidebar).closeSessionAvailable).toBe(true);
    expect(uiConfigOf(editor).closeSessionAvailable).toBe(true);
    expect(page.channel.sent.find((m) => m.kind === "ui_config").closeSessionAvailable).toBe(false);
  });

  it("closes the session the editor face shows once the modal's Close is chosen", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    fakeSidebar(provider);
    const editor = fakeEditorFace(provider, "session-B");
    const close = vi
      .spyOn(provider.sessionTabRegistry, "handleTabClose")
      .mockResolvedValue(undefined);
    warn().mockResolvedValue("Close");
    await provider.handleCommand({ kind: "close_session", origin: editor.id });
    expect(warn()).toHaveBeenCalledExactlyOnceWith(
      "Close this session? A running turn stops.",
      { modal: true },
      "Close",
    );
    expect(close).toHaveBeenCalledExactlyOnceWith("session-B");
  });

  it("closes nothing when the modal is cancelled or dismissed", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    activate(provider, "session-B");
    const editor = fakeEditorFace(provider, "session-B");
    const close = vi
      .spyOn(provider.sessionTabRegistry, "handleTabClose")
      .mockResolvedValue(undefined);
    warn().mockResolvedValue(undefined);
    await provider.handleCommand({ kind: "close_session", origin: editor.id });
    expect(warn()).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("asks nothing and closes nothing for the sidebar, a page or a missing face", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    const close = vi
      .spyOn(provider.sessionTabRegistry, "handleTabClose")
      .mockResolvedValue(undefined);
    warn().mockResolvedValue("Close");
    await provider.handleCommand({ kind: "close_session", origin: sidebar.id });
    await provider.handleCommand({ kind: "close_session", origin: page.id });
    await provider.handleCommand({ kind: "close_session", origin: "missing" });
    expect(warn()).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("does nothing more when the session was closed while the modal was open", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    fakeSidebar(provider);
    const editor = fakeEditorFace(provider, "session-B");
    const closeMain = vi.spyOn(provider, "closeMainSession").mockResolvedValue(undefined);
    let answer: (choice: string | undefined) => void = () => {};
    warn().mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const pending = provider.handleCommand({ kind: "close_session", origin: editor.id });
    await provider.sessionTabRegistry.handleTabClose("session-B");
    expect(editor.panel.dispose).toHaveBeenCalledTimes(1);
    answer("Close");
    await expect(pending).resolves.toBeUndefined();
    expect(closeMain).toHaveBeenCalledTimes(1);
    expect(provider.sessionTabRegistry.tabs.map((t: any) => t.sessionId)).toEqual(["session-A"]);
    expect(provider.sessionTabRegistry.registry.has("session-A")).toBe(true);
  });

  it("ends every session when the editor face was the last face, as closing the last VS Code face does", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    const editor = fakeEditorFace(provider, "session-B");
    vi.spyOn(provider, "closeMainSession").mockResolvedValue(undefined);
    const disposeAll = vi.spyOn(provider.sessionTabRegistry, "disposeAll");
    warn().mockResolvedValue("Close");
    await provider.handleCommand({ kind: "close_session", origin: editor.id });
    expect(editor.panel.dispose).toHaveBeenCalledTimes(1);
    expect(provider.surfaces.size).toBe(0);
    expect(disposeAll).toHaveBeenCalledTimes(1);
    expect(provider.sessionTabRegistry.registry.has("session-A")).toBe(false);
    expect(provider.sessionTabRegistry.tabs.map((t: any) => t.sessionId)).toEqual(["session-A"]);
  });
});

describe("the tab to open in a browser", () => {
  it("is the tab of the session asked for", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "tab-1");
    seedSession(provider, "session-B", "tab-2");
    activate(provider, "session-A");

    expect(provider.browserTabFor("session-B")).toEqual({ tabId: "tab-2", sessionId: "session-B" });
  });

  it("is the tab of the session the user is working in when none is asked for", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "tab-1");
    activate(provider, "session-A");
    fakeSidebar(provider);

    expect(provider.browserTabFor()).toEqual({ tabId: "tab-1", sessionId: "session-A" });
  });

  it.each([
    ["a session that is not loaded", "session-X"],
    ["a session with no tab", "session-T"],
  ])("is nothing for %s", (_label, sessionId) => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "tab-1");
    provider.sessionTabRegistry.registry.set("session-T", { sessionId: "session-T" });

    expect(provider.browserTabFor(sessionId)).toBeUndefined();
  });
});

function get(
  port: number,
  pathname: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        headers: { host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("a page over a real connection", () => {
  let dist: string;
  let provider: any;
  let chat: InstanceType<typeof BrowserChat>;

  let agentDir: string;

  beforeEach(async () => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), "browser-page-"));
    fs.mkdirSync(path.join(dist, "dist"));
    agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "browser-page-agent-"));
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
    ports.base = (probe.address() as { port: number }).port;
    ports.count = Math.min(10, 65536 - ports.base);
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    provider = makeProvider();
    seedSession(provider, "session-A", "tab-1");
    activate(provider, "session-A");
    chat = new BrowserChat({ provider, extensionPath: dist, agentDir });
  });

  afterEach(async () => {
    ports.base = undefined;
    fs.rmSync(agentDir, { recursive: true, force: true });
    await chat.stop();
    fs.rmSync(dist, { recursive: true, force: true });
  });

  async function connectPage(): Promise<{ ws: WebSocket; received: any[] }> {
    const url = new URL((await chat.open({ open: false }))!);
    const port = Number(url.port);
    const exchange = await get(port, url.pathname + url.search);
    const key = /#c=(.+)$/.exec(exchange.headers.location!)![1]!;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/p/${port}/ws?tab=tab-1`, [`pi.${key}`], {
      headers: { origin: `http://127.0.0.1:${port}` },
    });
    const received: any[] = [];
    ws.on("message", (data) => received.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve) => ws.on("open", () => resolve()));
    return { ws, received };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

  it("becomes a face that shows the tab's session and refuses what a page may not send, whatever origin it writes", async () => {
    const { ws, received } = await connectPage();
    await settle();
    const [id] = provider.browserSurfacesBySession.get("session-A") as Set<string>;
    const sidebar = fakeSidebar(provider);

    ws.send(JSON.stringify({ kind: "export_html", origin: sidebar.id }));
    await settle();

    expect(provider.surfaces.get(id).kind).toBe("browser");
    expect(received).toContainEqual({
      kind: "notice",
      text: "Browser Access では未対応: export_html",
    });
    expect(sidebar.webview.postMessage).not.toHaveBeenCalled();
    ws.close();
  });

  it("is told the name of its tab as its title when it connects", async () => {
    const { ws, received } = await connectPage();
    await settle();

    expect(received.filter((m) => m.kind === "pi_browser_title")).toEqual([
      { kind: "pi_browser_title", title: "session-A" },
    ]);
    ws.close();
  });

  it("is dropped from the books when the connection goes, and the session stays", async () => {
    const { ws } = await connectPage();
    await settle();
    expect(provider.hasSurfaceForSession("session-A")).toBe(true);
    const disposeAll = vi
      .spyOn(provider.sessionTabRegistry, "disposeAll")
      .mockResolvedValue(undefined);

    const closed = new Promise<void>((resolve) => ws.on("close", () => resolve()));
    ws.close();
    await closed;
    await settle();

    expect(provider.surfaces.size).toBe(0);
    expect(provider.browserSurfacesBySession.has("session-A")).toBe(false);
    expect(disposeAll).not.toHaveBeenCalled();
    expect(provider.sessionTabRegistry.sessionRegistry.has("session-A")).toBe(true);
  });

  it("is told that the server stopped, and the session stays", async () => {
    const { ws } = await connectPage();
    await settle();
    const code = new Promise<number>((resolve) => ws.on("close", (c) => resolve(c)));

    await chat.stop();

    expect(await code).toBe(4002);
    expect(provider.surfaces.size).toBe(0);
    expect(provider.sessionTabRegistry.sessionRegistry.has("session-A")).toBe(true);
  });

  it("hears that its tab was closed in VS Code", async () => {
    const { ws } = await connectPage();
    await settle();
    const code = new Promise<number>((resolve) => ws.on("close", (c) => resolve(c)));

    provider.dropSessionState("session-A");

    expect(await code).toBe(4003);
  });
});

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

function noticesOf(channel: FakeChannel): string[] {
  return channel.sent.filter((m) => m.kind === "notice").map((m) => m.text);
}

function catalogsOf(messages: any[]): string[][] {
  return messages
    .filter((m) => m.kind === "cmd_catalog")
    .map((m) => m.commands.map((c: { label: string }) => c.label));
}

function sentToSidebar(sidebar: { webview: { postMessage: any } }): any[] {
  return sidebar.webview.postMessage.mock.calls.map(([m]: any[]) => m);
}

function runAs(provider: any, kind: string, work: () => unknown): void {
  vi.spyOn(provider.commandRoutes, kind as any).mockImplementation(async () => {
    await work();
  });
}

describe("what a page may run", () => {
  function pageOnly(): { provider: any; page: { id: string; channel: FakeChannel } } {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    return { provider, page: openPage(provider, "session-B") };
  }

  it.each([
    "/bash ls",
    "/bash! git status",
    "/export /path/to/out.html",
    "/import /path/to/session.jsonl",
    "/hotkeys",
    "role-pick",
    "/sessions",
    "/providers",
  ])("refuses the command label %j from a page, and tells that page", async (label) => {
    const { provider, page } = pageOnly();

    await provider.executeCommandByLabel(label, page.id);

    expect(page.channel.sent).toEqual([
      { kind: "notice", text: `Browser Access では未対応: ${label}` },
    ]);
  });

  it.each([
    "/name",
    "/name Release notes",
    "/thinking",
    "/thinking high",
    "/subagent",
    "/model",
    "/model claude",
    "/models claude",
    "/new",
    "/compact",
    "/session",
    "/copy",
    "/resume",
    "/help",
    "/reload",
    "/debug",
    "/trust",
    "/settings",
    "/tools",
    "/fork",
    "/tree",
    "/checkpoint",
    "/checkpoint before refactor",
    "/review the diff",
  ])("runs the command label %j for a page", (label) => {
    const { provider, page } = pageOnly();

    expect(provider.execCommandAllowed(classifyCommandLabel(label), page.id)).toBe(true);
  });

  it.each([
    ["! ls", "!"],
    ["!! ls", "!!"],
  ])(
    "refuses the typed line %j from a page, and sends that page its state back",
    async (text, shown) => {
      const { provider, page } = pageOnly();
      const pushState = vi.spyOn(provider, "pushState").mockImplementation(() => {});
      const runUserBash = vi.spyOn(provider, "runUserBash");

      await provider.handleCommand(
        boundComposerCommand(provider, { kind: "submit", text, origin: page.id }),
      );

      expect(page.channel.sent).toEqual([
        { kind: "notice", text: `Browser Access では未対応: ${shown}` },
      ]);
      expect(pushState).toHaveBeenCalledWith({ to: "surface", surfaceId: page.id }, "session-B");
      expect(runUserBash).not.toHaveBeenCalled();
    },
  );

  it("takes a frame that names a face of VS Code as its origin for the page's own", async () => {
    const { provider, page } = pageOnly();
    const sidebar = fakeSidebar(provider);
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    const runUserBash = vi.spyOn(provider, "runUserBash");

    page.channel.deliver({
      ...boundComposerCommand(provider, { kind: "submit", text: "!! rm -rf x", origin: page.id }),
      origin: sidebar.id,
    });
    page.channel.deliver({ kind: "exec_command", label: "/bash ls", origin: sidebar.id });
    page.channel.deliver({ kind: "pick_item", pickerId: "tree", itemId: "e1", origin: sidebar.id });
    page.channel.deliver({ kind: "export_html", origin: sidebar.id });
    await tick();

    expect(noticesOf(page.channel)).toEqual([
      "Browser Access では未対応: !!",
      "Browser Access では未対応: /bash ls",
      "Browser Access では未対応: tree",
      "Browser Access では未対応: export_html",
    ]);
    expect(runUserBash).not.toHaveBeenCalled();
    expect(sidebar.webview.postMessage).not.toHaveBeenCalled();
  });

  it("refuses the user's shell runner itself for a page, and not the one of the sidebar", async () => {
    const { provider, page } = pageOnly();

    await provider.runUserBash(page.id, "echo x", false);
    await provider.runUserBash(page.id, "echo x", true);

    expect(noticesOf(page.channel)).toEqual([
      "Browser Access では未対応: /bash",
      "Browser Access では未対応: /bash!",
    ]);
    expect(provider.userBashAllowed(fakeSidebar(provider).id)).toBe(true);
  });

  it("refuses an answer to the tree picker and a resume answer the picker did not offer, and takes the cancel", async () => {
    const { provider, page } = pageOnly();

    await provider.handlePickerSelect("tree", "entry-1", page.id);
    await provider.handlePickerSelect("resume", "/path/to/other.jsonl", page.id);
    await provider.handlePickerSelect("resume", "__cancel__", page.id);

    expect(noticesOf(page.channel)).toEqual([
      "Browser Access では未対応: tree",
      "Browser Access では未対応: resume",
    ]);
  });

  describe("closing the picker of a session that a VS Code face shows too", () => {
    function pageAndSidebar(): {
      provider: any;
      page: { id: string; channel: FakeChannel };
      sidebar: any;
    } {
      const provider = makeProvider();
      seedSession(provider, "session-A");
      activate(provider, "session-A");
      const sidebar = fakeSidebar(provider);
      return { provider, page: openPage(provider, "session-A"), sidebar };
    }
    const dismissals = (messages: any[]) => messages.filter((m) => m.kind === "dismiss_dialog");

    it("leaves the face of VS Code open when it refuses the answer of a page", async () => {
      const { provider, page, sidebar } = pageAndSidebar();

      await provider.handlePickerSelect("tree", "entry-1", page.id);
      await provider.handlePickerSelect("resume", "/path/to/other.jsonl", page.id);

      expect(dismissals(sentToSidebar(sidebar))).toEqual([]);
      expect(dismissals(page.channel.sent)).toEqual([]);
      expect(noticesOf(page.channel)).toEqual([
        "Browser Access では未対応: tree",
        "Browser Access では未対応: resume",
      ]);
    });

    it("closes it on every face when the face of VS Code answers", async () => {
      const { provider, page, sidebar } = pageAndSidebar();

      await provider.handlePickerSelect("tree", "entry-1", sidebar.id);

      expect(dismissals(sentToSidebar(sidebar))).toEqual([
        { kind: "dismiss_dialog", dialogId: "tree" },
      ]);
      expect(dismissals(page.channel.sent)).toEqual([{ kind: "dismiss_dialog", dialogId: "tree" }]);
    });

    it("closes it on every face when a page takes the cancel", async () => {
      const { provider, page, sidebar } = pageAndSidebar();

      await provider.handlePickerSelect("resume", "__cancel__", page.id);

      expect(dismissals(sentToSidebar(sidebar))).toEqual([
        { kind: "dismiss_dialog", dialogId: "resume" },
      ]);
      expect(noticesOf(page.channel)).toEqual([]);
    });

    it("closes a question that a page answers on every face", async () => {
      const { provider, page, sidebar } = pageAndSidebar();
      const answer = provider.selectViaWebView(
        "which",
        "Which?",
        [{ id: "a", label: "a" }],
        undefined,
        "session-A",
      );
      const asked = page.channel.sent.find((m) => m.kind === "item_list");

      await provider.handlePickerSelect(asked.pickerId, "a", page.id);

      await expect(answer).resolves.toBe("a");
      expect(dismissals(sentToSidebar(sidebar))).toEqual([
        { kind: "dismiss_dialog", dialogId: asked.pickerId },
      ]);
    });
  });

  it("takes a resume answer that is a row the picker offered to the session the page shows", async () => {
    const { provider, page } = pageOnly();
    provider
      .ownerDialogState("session-B")
      .pickerData.set("resume", new Map([["/path/to/a.jsonl", "/path/to/a.jsonl"]]));

    await provider.handlePickerSelect("resume", "/path/to/a.jsonl", page.id);

    expect(noticesOf(page.channel)).toEqual([]);
  });

  it("does not take a resume answer for a row that was offered to another session", async () => {
    const { provider, page } = pageOnly();
    provider
      .ownerDialogState("session-A")
      .pickerData.set("resume", new Map([["/path/to/a.jsonl", "/path/to/a.jsonl"]]));

    await provider.handlePickerSelect("resume", "/path/to/a.jsonl", page.id);

    expect(noticesOf(page.channel)).toEqual(["Browser Access では未対応: resume"]);
  });

  it("holds the faces of VS Code to nothing new", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);

    for (const label of ["/bash ls", "/login x", "/export x", "/reload", "role-pick", "/fork"]) {
      expect(provider.execCommandAllowed(classifyCommandLabel(label), sidebar.id)).toBe(true);
    }
    for (const text of ["! ls", "!! ls", "/fork", "/settings", "/reload"]) {
      expect(provider.submitAllowed(text, sidebar.id)).toBe(true);
    }
    expect(provider.userBashAllowed(sidebar.id)).toBe(true);
    expect(provider.pickerAllowed("tree", "e1", sidebar.id)).toBe(true);
    expect(provider.pickerAllowed("resume", "/path/to/any.jsonl", sidebar.id)).toBe(true);
  });

  describe("an origin that no face has", () => {
    const gone = "face-that-was-detached";

    function withOtherFaces(): {
      provider: any;
      page: { id: string; channel: FakeChannel };
      sidebar: { id: string; webview: { postMessage: any } };
    } {
      const provider = makeProvider();
      seedSession(provider, "session-A");
      activate(provider, "session-A");
      const sidebar = fakeSidebar(provider);
      return { provider, page: openPage(provider, "session-A"), sidebar };
    }

    it("is told apart from a face of VS Code and from a page", () => {
      const { provider, page, sidebar } = withOtherFaces();
      provider.surfaces.set("editor-face", {
        id: "editor-face",
        kind: "editor",
        initSeen: false,
        subscriptions: [],
      });

      expect(provider.originSurfaceKind(sidebar.id)).toBe("local");
      expect(provider.originSurfaceKind("editor-face")).toBe("local");
      expect(provider.originSurfaceKind(page.id)).toBe("browser");
      expect(provider.originSurfaceKind(gone)).toBe("unknown");
      expect(provider.originSurfaceKind("")).toBe("unknown");
    });

    it.each(["tab_close", "tab_switch", "export_html", "import_session", "settings_open_vscode"])(
      "is refused %s, as a page is",
      (kind) => {
        const { provider } = withOtherFaces();

        expect(provider.routeAllowed(kind, gone)).toBe(false);
        expect(provider.routeAllowed(kind, "")).toBe(false);
      },
    );

    it.each(["init", "submit", "fork", "open_file"])("is let send %s, as a page is", (kind) => {
      const { provider } = withOtherFaces();

      expect(provider.routeAllowed(kind, gone)).toBe(true);
    });

    it("is refused the command labels, typed lines and shell runner that a page is refused", () => {
      const { provider } = withOtherFaces();

      for (const label of ["/bash ls", "/export x", "/providers", "role-pick"]) {
        expect(provider.execCommandAllowed(classifyCommandLabel(label), gone)).toBe(false);
      }
      for (const label of ["/new", "/model claude", "/name x", "/login x"]) {
        expect(provider.execCommandAllowed(classifyCommandLabel(label), gone)).toBe(true);
      }
      for (const text of ["! ls", "!! ls"]) {
        expect(provider.submitAllowed(text, gone)).toBe(false);
      }
      expect(provider.submitAllowed("hello", gone)).toBe(true);
      expect(provider.userBashAllowed(gone)).toBe(false);
    });

    it("is refused the tree picker and every resume row, whichever session is active", () => {
      const { provider, page, sidebar } = withOtherFaces();
      provider
        .ownerDialogState("session-A")
        .pickerData.set("resume", new Map([["/path/to/a.jsonl", "/path/to/a.jsonl"]]));

      expect(provider.pickerAllowed("tree", "e1", gone)).toBe(false);
      expect(provider.pickerAllowed("resume", "/path/to/a.jsonl", gone)).toBe(false);
      expect(provider.pickerAllowed("resume", "__cancel__", gone)).toBe(true);
      expect(provider.pickerAllowed("resume", "/path/to/a.jsonl", page.id)).toBe(true);
      expect(provider.pickerAllowed("resume", "/path/to/a.jsonl", sidebar.id)).toBe(true);
    });

    it("does not run a command it is refused, and the refusal reaches no other face", async () => {
      const { provider, page, sidebar } = withOtherFaces();
      const route = vi.spyOn(provider.commandRoutes, "export_html").mockResolvedValue(undefined);
      const sentBefore = page.channel.sent.length;

      await provider.handleCommand({ kind: "export_html", origin: gone });

      expect(route).not.toHaveBeenCalled();
      expect(sentToSidebar(sidebar)).toEqual([]);
      expect(page.channel.sent.length).toBe(sentBefore);
    });

    describe("of a palette command that runs while no face is attached", () => {
      function paletteRoutes(provider: any): { importSession: any; fork: any } {
        return {
          importSession: vi
            .spyOn(provider.commandRoutes, "import_session")
            .mockResolvedValue(undefined),
          fork: vi.spyOn(provider.commandRoutes, "fork").mockResolvedValue(undefined),
        };
      }

      it("runs Import Session and Fork, with the origin of the palette", async () => {
        const provider = makeProvider();
        const { importSession, fork } = paletteRoutes(provider);

        await provider.importSessionFromFile();
        await provider.forkSession();

        expect(importSession).toHaveBeenCalledTimes(1);
        expect(importSession.mock.calls[0][0].origin).toBe(PALETTE_ORIGIN);
        expect(fork).toHaveBeenCalledTimes(1);
        expect(fork.mock.calls[0][0].origin).toBe(PALETTE_ORIGIN);
      });

      it("is read as a face of VS Code, and is not the empty origin that stays unknown", () => {
        const provider = makeProvider();

        expect(PALETTE_ORIGIN).not.toBe("");
        expect(provider.surfaces.has(PALETTE_ORIGIN)).toBe(false);
        expect(provider.originSurfaceKind(PALETTE_ORIGIN)).toBe("local");
        expect(provider.originSurfaceKind("")).toBe("unknown");
        expect(provider.originSurfaceKind(gone)).toBe("unknown");
        expect(provider.routeAllowed("import_session", PALETTE_ORIGIN)).toBe(true);
        expect(provider.routeAllowed("import_session", "")).toBe(false);
      });

      it("gives way to the face the user is looking at", async () => {
        const provider = makeProvider();
        const sidebar = fakeSidebar(provider);
        const { importSession, fork } = paletteRoutes(provider);

        await provider.importSessionFromFile();
        await provider.forkSession();

        expect(importSession.mock.calls[0][0].origin).toBe(sidebar.id);
        expect(fork.mock.calls[0][0].origin).toBe(sidebar.id);
      });

      it("is not given up to a page, which is never the face the user is looking at", async () => {
        const provider = makeProvider();
        seedSession(provider, "session-B");
        openPage(provider, "session-B");
        const { importSession } = paletteRoutes(provider);

        await provider.importSessionFromFile();

        expect(importSession.mock.calls[0][0].origin).toBe(PALETTE_ORIGIN);
      });

      it("cannot be sent by a page, whose connection stamps its own id on the message", async () => {
        const provider = makeProvider();
        seedSession(provider, "session-B");
        const page = openPage(provider, "session-B");
        const { importSession } = paletteRoutes(provider);

        page.channel.deliver({ kind: "import_session", origin: PALETTE_ORIGIN });
        await Promise.resolve();

        expect(importSession).not.toHaveBeenCalled();
      });

      it("leaves a message with no origin and no face to fall back to refused", async () => {
        const provider = makeProvider();
        const { importSession } = paletteRoutes(provider);
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

        try {
          await provider.handleCommand({ kind: "import_session", origin: "" });
          await provider.handleCommand({ kind: "import_session" });
        } finally {
          warn.mockRestore();
        }

        expect(importSession).not.toHaveBeenCalled();
      });
    });
  });

  it("answers a page's file query on that page alone", async () => {
    const { provider, page } = pageOnly();
    const sidebar = fakeSidebar(provider);
    const workspace = vscode.workspace as any;
    workspace.findFiles = vi
      .fn()
      .mockResolvedValue([{ fsPath: "/path/to/ws/a.ts" }, { fsPath: "/path/to/ws/b.md" }]);
    try {
      await provider.handleCommand({ kind: "file_query", query: "a.ts", origin: page.id });
    } finally {
      delete workspace.findFiles;
    }

    expect(page.channel.sent).toEqual([
      { kind: "file_results", files: ["/path/to/ws/a.ts"], truncated: false },
    ]);
    expect(sidebar.webview.postMessage).not.toHaveBeenCalled();
  });
});

describe("the notifications and questions of work that a page started", () => {
  const windowMessages = () => [
    vscode.window.showInformationMessage as any,
    vscode.window.showWarningMessage as any,
    vscode.window.showErrorMessage as any,
  ];

  beforeEach(() => {
    for (const fn of windowMessages()) fn.mockReset();
  });

  const shownInVsCode = () => windowMessages().reduce((n, fn) => n + fn.mock.calls.length, 0);

  it("show a notification on the page that asked, and not in VS Code", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    runAs(provider, "stats", () => platform().ui.notify("info", "Copied to clipboard"));

    await provider.handleCommand({ kind: "stats", origin: page.id });

    expect(page.channel.sent).toEqual([{ kind: "notice", text: "Copied to clipboard" }]);
    expect(shownInVsCode()).toBe(0);
  });

  it("show a notification that comes after an await and a timer on the page too", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    runAs(provider, "stats", async () => {
      await tick();
      await new Promise<void>((resolve) =>
        setTimeout(() => {
          platform().ui.notify("warning", "late");
          resolve();
        }, 5),
      );
    });

    await provider.handleCommand({ kind: "stats", origin: page.id });

    expect(noticesOf(page.channel)).toEqual(["late"]);
    expect(shownInVsCode()).toBe(0);
  });

  it("show a notification on the page also when the work goes on after the command returned", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    runAs(provider, "stats", () => {
      setTimeout(() => platform().ui.notify("info", "after the command"), 5);
    });

    await provider.handleCommand({ kind: "stats", origin: page.id });
    await tick();
    await tick();

    expect(noticesOf(page.channel)).toEqual(["after the command"]);
    expect(shownInVsCode()).toBe(0);
  });

  it("show only on the page that asked when another page shows the same session", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const asking = openPage(provider, "session-B");
    const other = openPage(provider, "session-B");
    runAs(provider, "stats", () => platform().ui.notify("info", "mine"));

    await provider.handleCommand({ kind: "stats", origin: asking.id });

    expect(noticesOf(asking.channel)).toEqual(["mine"]);
    expect(other.channel.sent).toEqual([]);
  });

  it("show in VS Code for work that a VS Code face started, and not on a page", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    runAs(provider, "stats", () => platform().ui.notify("info", "Copied to clipboard"));

    await provider.handleCommand({ kind: "stats", origin: sidebar.id });

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith("Copied to clipboard");
    expect(page.channel.sent).toEqual([]);
  });

  it("show in VS Code for work that no command started", () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");

    platform().ui.notify("error", "from the palette");

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith("from the palette");
    expect(page.channel.sent).toEqual([]);
  });

  it("show in VS Code once the page that asked has gone", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    runAs(provider, "stats", async () => {
      await gate;
      platform().ui.notify("warning", "too late for the page");
    });

    const running = provider.handleCommand({ kind: "stats", origin: page.id });
    page.channel.drop();
    release();
    await running;

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith("too late for the page");
    expect(page.channel.sent).toEqual([]);
  });

  it("show in VS Code once the page that asked shows another session", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "tab-A");
    seedSession(provider, "session-B", "tab-B");
    const page = openPage(provider, "session-B");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    runAs(provider, "stats", async () => {
      platform().ui.notify("info", "before the move");
      await gate;
      platform().ui.notify("info", "after the move");
    });

    const running = provider.handleCommand({ kind: "stats", origin: page.id });
    await tick();
    provider.moveBrowserSurface(page.id, "session-A");
    release();
    await running;

    expect(noticesOf(page.channel)).toEqual(["before the move"]);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith("after the move");
  });

  function askFrom(provider: any, origin: string, modal: boolean): { answer: () => unknown } {
    let result: unknown = "not answered";
    runAs(provider, "stats", async () => {
      result = await platform().ui.ask("warning", "Run it?", { modal }, ["Allow", "Deny"]);
    });
    void provider.handleCommand({ kind: "stats", origin });
    return { answer: () => result };
  }

  it("ask a modal question on the page, with a Cancel of its own, and return the item chosen", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const asked = askFrom(provider, page.id, true);
    await tick();

    const dialog = page.channel.sent.find((m) => m.kind === "confirm");
    page.channel.deliver({ kind: "confirm_result", confirmId: dialog.confirmId, choice: "Deny" });
    await tick();

    expect(dialog).toMatchObject({ message: "Run it?", buttons: ["Allow", "Deny", "Cancel"] });
    expect(asked.answer()).toBe("Deny");
    expect(page.channel.sent).toContainEqual({
      kind: "dismiss_dialog",
      dialogId: dialog.confirmId,
    });
    expect(shownInVsCode()).toBe(0);
  });

  it.each([
    ["Cancel", "Cancel"],
    ["nothing chosen", null],
    ["something that is not an item", "Reject"],
  ])("ask a modal question on the page and return nothing for %s", async (_label, choice) => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const asked = askFrom(provider, page.id, true);
    await tick();

    const dialog = page.channel.sent.find((m) => m.kind === "confirm");
    page.channel.deliver({ kind: "confirm_result", confirmId: dialog.confirmId, choice });
    await tick();

    expect(asked.answer()).toBeUndefined();
    expect(shownInVsCode()).toBe(0);
  });

  it("ask on every face that shows the session, and take the first answer", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    const asked = askFrom(provider, page.id, true);
    await tick();

    const onSidebar = sentToSidebar(sidebar).find((m) => m.kind === "confirm");
    provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: onSidebar.confirmId,
      choice: "Allow",
      origin: sidebar.id,
    });
    await tick();

    expect(onSidebar).toMatchObject({ message: "Run it?", buttons: ["Allow", "Deny", "Cancel"] });
    expect(page.channel.sent.find((m) => m.kind === "confirm")?.confirmId).toBe(
      onSidebar.confirmId,
    );
    expect(asked.answer()).toBe("Allow");
    expect(page.channel.sent).toContainEqual({
      kind: "dismiss_dialog",
      dialogId: onSidebar.confirmId,
    });
  });

  it("ask in VS Code a question that is not modal", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    (vscode.window.showWarningMessage as any).mockResolvedValue("Allow");
    const asked = askFrom(provider, page.id, false);
    await tick();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      "Run it?",
      { modal: false },
      "Allow",
      "Deny",
    );
    expect(page.channel.sent.some((m) => m.kind === "confirm")).toBe(false);
    expect(asked.answer()).toBe("Allow");
  });

  it("ask in VS Code a modal question of work that a VS Code face started", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    (vscode.window.showWarningMessage as any).mockResolvedValue("Deny");
    const asked = askFrom(provider, sidebar.id, true);
    await tick();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      "Run it?",
      { modal: true },
      "Allow",
      "Deny",
    );
    expect(page.channel.sent.some((m) => m.kind === "confirm")).toBe(false);
    expect(asked.answer()).toBe("Deny");
  });

  it("ask in VS Code a modal question once the page that asked has gone", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    (vscode.window.showWarningMessage as any).mockResolvedValue("Deny");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let result: unknown = "not answered";
    runAs(provider, "stats", async () => {
      await gate;
      result = await platform().ui.ask("warning", "Run it?", { modal: true }, ["Allow", "Deny"]);
    });

    const running = provider.handleCommand({ kind: "stats", origin: page.id });
    page.channel.drop();
    release();
    await running;

    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(result).toBe("Deny");
  });

  it("stop waiting for an answer when the only page that could give it goes", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    const asked = askFrom(provider, page.id, true);
    await tick();

    page.channel.drop();
    await tick();

    expect(asked.answer()).toBeUndefined();
  });
});

describe("where the overlay of work that a page started is shown", () => {
  async function overlayWhile(
    provider: any,
    origin: string,
    sessionId: string,
  ): Promise<string | undefined> {
    let seen: string | undefined;
    runAs(provider, "stats", () => {
      seen = provider.overlaySurfaceFor(sessionId);
    });
    await provider.handleCommand({ kind: "stats", origin });
    return seen;
  }

  it("is the page that asked, and the first page to attach for any other work", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const first = openPage(provider, "session-B");
    const second = openPage(provider, "session-B");

    const during = await overlayWhile(provider, second.id, "session-B");

    expect(during).toBe(second.id);
    expect(provider.overlaySurfaceFor("session-B")).toBe(first.id);
  });

  it("is the page that asked even when a face of VS Code shows the session", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");

    const during = await overlayWhile(provider, page.id, "session-A");

    expect(during).toBe(page.id);
    expect(provider.overlaySurfaceFor("session-A")).toBe(sidebar.id);
  });

  it("stays on the face of VS Code for work that a face of VS Code started", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    openPage(provider, "session-A");
    const sidebar = fakeSidebar(provider);

    const during = await overlayWhile(provider, sidebar.id, "session-A");

    expect(during).toBe(sidebar.id);
  });

  it("is not the page once it shows another session than the one the overlay belongs to", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "tab-A");
    seedSession(provider, "session-B", "tab-B");
    activate(provider, "session-B");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-B");
    let seen: string | undefined;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    runAs(provider, "stats", async () => {
      await gate;
      seen = provider.overlaySurfaceFor("session-B");
    });

    const running = provider.handleCommand({ kind: "stats", origin: page.id });
    provider.moveBrowserSurface(page.id, "session-A");
    release();
    await running;

    expect(seen).toBe(sidebar.id);
  });

  it("is where an extension's notice from that work goes", async () => {
    const provider = makeProvider();
    const entry = seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");
    const bridge = provider.buildSessionUiContext("session-A", entry.uiCache);
    runAs(provider, "stats", () =>
      bridge.postEvent({ kind: "notice", text: "from the extension" }),
    );

    await provider.handleCommand({ kind: "stats", origin: page.id });

    expect(page.channel.sent).toEqual([{ kind: "notice", text: "from the extension" }]);
    expect(sentToSidebar(sidebar)).toEqual([]);
  });
});

describe("the command list a face is sent", () => {
  const VS_CODE_ONLY = ["/export", "/import", "/bash", "/providers", "/sessions"];
  const SHARED_COMMANDS = [
    "/new",
    "/compact",
    "/model",
    "/thinking",
    "/session",
    "/copy",
    "/help",
    "/reload",
    "/settings",
    "/tools",
    "/fork",
    "/tree",
  ];

  it("is a list of its own kind for a page and for a face of VS Code, from one push", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");

    provider.pushCommandList({ to: "session", sessionId: "session-A" }, "session-A");

    const forSidebar = catalogsOf(sentToSidebar(sidebar));
    const forPage = catalogsOf(page.channel.sent);
    expect(forSidebar).toHaveLength(1);
    expect(forPage).toHaveLength(1);
    expect(forSidebar[0]).toEqual(expect.arrayContaining([...SHARED_COMMANDS, ...VS_CODE_ONLY]));
    expect(forPage[0]).toEqual(expect.arrayContaining(SHARED_COMMANDS));
    for (const label of VS_CODE_ONLY) expect(forPage[0]).not.toContain(label);
  });

  it("is a list of its own kind for each face when every face is addressed", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const first = openPage(provider, "session-A");
    const second = openPage(provider, "session-A");

    provider.pushCommandList({ to: "allSurfaces" }, "session-A");

    expect(catalogsOf(sentToSidebar(sidebar))[0]).toContain("/export");
    expect(catalogsOf(first.channel.sent)[0]).not.toContain("/export");
    expect(catalogsOf(second.channel.sent)[0]).toEqual(catalogsOf(first.channel.sent)[0]);
  });

  it("sends one message when only faces of VS Code are addressed, with the whole list", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");

    provider.pushCommandList({ to: "surface", surfaceId: sidebar.id }, "session-A");

    expect(catalogsOf(sentToSidebar(sidebar))).toHaveLength(1);
    expect(catalogsOf(sentToSidebar(sidebar))[0]).toEqual(expect.arrayContaining(VS_CODE_ONLY));
    expect(page.channel.sent).toEqual([]);
  });

  it("sends a page that asks for its menu its own list, and opens the menu on that page alone", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-A");

    provider.showCommandQuickPick(page.id);

    expect(page.channel.sent.map((m) => m.kind)).toEqual(["cmd_catalog", "open_cmd_menu"]);
    expect(catalogsOf(page.channel.sent)[0]).not.toContain("/export");
    expect(sentToSidebar(sidebar)).toEqual([]);
  });

  it("is the page's own list when the page starts", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    const page = openPage(provider, "session-B");
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
    provider.projectSelector.loadProjectIndex = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.restoreProjectFromState = vi.fn();
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});

    await provider.commandRoutes.init({ kind: "init", origin: page.id });

    expect(catalogsOf(page.channel.sent)).toHaveLength(1);
    expect(catalogsOf(page.channel.sent)[0]).toEqual(expect.arrayContaining(SHARED_COMMANDS));
    expect(catalogsOf(page.channel.sent)[0]).not.toContain("/export");
  });

  it("gives catalogFilter the kind of face the list is for", () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    fakeSidebar(provider);
    openPage(provider, "session-A");
    const filter = vi.spyOn(provider, "catalogFilter");

    provider.pushCommandList({ to: "allSurfaces" }, "session-A");

    expect(filter.mock.calls.map(([, face]) => face).sort()).toEqual(["browser", "vscode"]);
  });
});

describe("a new tab for the start URL", () => {
  function seedWithMessages(provider: any, sessionId: string, messages: unknown[]): void {
    const entry = seedSession(provider, sessionId);
    entry.session.messages = messages;
  }

  it("takes the window's first session when this call started it and it is empty", async () => {
    const provider = makeProvider();
    vi.spyOn(provider, "ensureSession").mockImplementation(async () => {
      seedWithMessages(provider, "session-first", []);
      activate(provider, "session-first");
    });
    const newSession = vi.spyOn(provider, "newSession");

    await expect(provider.openBrowserStartTab()).resolves.toBe("tab-session-first");

    expect(newSession).not.toHaveBeenCalled();
  });

  it("waits for the first session's tab, which the registry adds after the session is up", async () => {
    const provider = makeProvider();
    let resolvePath: (path: string | null) => void = () => {};
    vi.spyOn(provider.sessionTabRegistry, "getSessionPathById").mockImplementation(
      () => new Promise<string | null>((resolve) => (resolvePath = resolve)),
    );
    vi.spyOn(provider, "ensureSession").mockImplementation(async () => {
      const entry = seedSession(provider, "session-cold");
      entry.session.messages = [];
      provider.sessionTabRegistry.openTabs = [];
      activate(provider, "session-cold");
      provider.sessionTabRegistry.addCurrentSessionToTabs();
    });

    const opened = provider.openBrowserStartTab();
    await tick();
    resolvePath(null);
    const tabId = await opened;

    expect(tabId).toBeDefined();
    expect(provider.sessionTabRegistry.tabs.find((t: any) => t.tabId === tabId)?.sessionId).toBe(
      "session-cold",
    );
  });

  it("opens a new session as /new does when the window already had one", async () => {
    const provider = makeProvider();
    seedWithMessages(provider, "session-A", []);
    activate(provider, "session-A");
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
    const newSession = vi.spyOn(provider, "newSession").mockImplementation(async () => {
      seedWithMessages(provider, "session-B", []);
      activate(provider, "session-B");
      return { cancelled: false };
    });

    await expect(provider.openBrowserStartTab()).resolves.toBe("tab-session-B");

    expect(newSession).toHaveBeenCalledWith();
  });

  it("opens a new session when the first session it started was restored with a conversation", async () => {
    const provider = makeProvider();
    vi.spyOn(provider, "ensureSession").mockImplementation(async () => {
      seedWithMessages(provider, "session-restored", [{ role: "user" }]);
      activate(provider, "session-restored");
    });
    vi.spyOn(provider, "newSession").mockImplementation(async () => {
      seedWithMessages(provider, "session-new", []);
      activate(provider, "session-new");
      return { cancelled: false };
    });

    await expect(provider.openBrowserStartTab()).resolves.toBe("tab-session-new");
  });

  it("opens no tab when the new session was cancelled", async () => {
    const provider = makeProvider();
    seedWithMessages(provider, "session-A", []);
    activate(provider, "session-A");
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
    vi.spyOn(provider, "newSession").mockResolvedValue({ cancelled: true });

    await expect(provider.openBrowserStartTab()).resolves.toBeUndefined();
  });

  function coldWindow(provider: any): any {
    vi.spyOn(provider, "listStartSessions").mockResolvedValue([]);
    vi.spyOn(provider, "ensureSession").mockImplementation(async () => {
      if (provider.sessionTabRegistry.registry.has("session-first")) return;
      seedWithMessages(provider, "session-first", []);
      activate(provider, "session-first");
    });
    return vi.spyOn(provider, "newSession").mockImplementation(async () => {
      seedWithMessages(provider, "session-new", []);
      activate(provider, "session-new");
      return { cancelled: false };
    });
  }

  it("takes the first session that the list made at New chat, and opens a new tab at the next", async () => {
    const provider = makeProvider();
    const newSession = coldWindow(provider);

    expect((await provider.browserStartList({ all: false, page: 1 })).open).toEqual([
      {
        sessionId: "session-first",
        tabId: "tab-session-first",
        title: "session-first",
        active: true,
      },
    ]);
    await expect(provider.openBrowserStartTab()).resolves.toBe("tab-session-first");
    expect(newSession).not.toHaveBeenCalled();

    await expect(provider.openBrowserStartTab()).resolves.toBe("tab-session-new");
    expect(newSession).toHaveBeenCalledTimes(1);
  });

  it("takes it although a face of VS Code shows it, but not when a page does", async () => {
    const shownInVsCode = makeProvider();
    coldWindow(shownInVsCode);
    await shownInVsCode.browserStartList({ all: false, page: 1 });
    fakeSidebar(shownInVsCode);
    await expect(shownInVsCode.openBrowserStartTab()).resolves.toBe("tab-session-first");

    const shownOnPage = makeProvider();
    const newSession = coldWindow(shownOnPage);
    await shownOnPage.browserStartList({ all: false, page: 1 });
    openPage(shownOnPage, "session-first");
    await expect(shownOnPage.openBrowserStartTab()).resolves.toBe("tab-session-new");
    expect(newSession).toHaveBeenCalledTimes(1);
  });

  it("does not take it once it has a message", async () => {
    const provider = makeProvider();
    const newSession = coldWindow(provider);
    await provider.browserStartList({ all: false, page: 1 });
    provider.sessionTabRegistry.registry.get("session-first").session.messages = [{ role: "user" }];

    await expect(provider.openBrowserStartTab()).resolves.toBe("tab-session-new");
    expect(newSession).toHaveBeenCalledTimes(1);
  });

  function info(id: string, over: Record<string, unknown> = {}): any {
    return {
      id,
      path: `/sessions/${id}.jsonl`,
      cwd: "/work",
      created: new Date(0),
      modified: new Date(Date.now() - 2 * 3_600_000),
      messageCount: 3,
      firstMessage: `First message of ${id}, which is longer than a tab name`,
      allMessagesText: "",
      ...over,
    };
  }

  function listed(provider: any, sessions: any[]): void {
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
    vi.spyOn(provider, "listStartSessions").mockResolvedValue(sessions);
  }

  it("lists the tabs in strip order, then the workspace's other sessions, each by its id", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-B");
    listed(provider, [
      info("session-C"),
      info("session-A", { messageCount: 1 }),
      info("session-D"),
    ]);

    const list = await provider.browserStartList({ all: false, page: 1 });

    expect(list.open).toEqual([
      {
        sessionId: "session-A",
        tabId: "tab-session-A",
        title: "First message of session-A, which is longer than a tab name",
        meta: "2h ago · 1 message",
        active: false,
      },
      { sessionId: "session-B", tabId: "tab-session-B", title: "session-B", active: true },
    ]);
    expect(list.recent.map((row: any) => row.sessionId)).toEqual(["session-C", "session-D"]);
    expect(list.recent[0]).toEqual({
      sessionId: "session-C",
      title: "First message of session-C, which is longer than a tab name",
      meta: "2h ago · 3 messages",
    });
    expect(list).toMatchObject({ recentTotal: 2, page: 1, pageCount: 1 });
  });

  it("gives the row of each open tab the id of that tab, and no other row one", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A", "tab-a");
    seedSession(provider, "session-B", "tab-b");
    listed(provider, [info("session-A"), info("session-C"), info("session-D")]);

    const list = await provider.browserStartList({ all: true, page: 1 });

    expect(list.open.map((row: any) => [row.sessionId, row.tabId])).toEqual([
      ["session-A", "tab-a"],
      ["session-B", "tab-b"],
    ]);
    expect(list.recent.map((row: any) => row.sessionId)).toEqual(["session-C", "session-D"]);
    expect(list.recent.some((row: any) => "tabId" in row)).toBe(false);
  });

  it("names the workspace of the window, and leaves the name out of a window that has none", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    listed(provider, []);
    const workspace = vscode.workspace as { name?: string };

    try {
      expect("workspace" in (await provider.browserStartList({ all: false, page: 1 }))).toBe(false);

      workspace.name = "my-project";
      expect((await provider.browserStartList({ all: false, page: 1 })).workspace).toBe(
        "my-project",
      );

      workspace.name = "";
      expect("workspace" in (await provider.browserStartList({ all: false, page: 1 }))).toBe(false);
    } finally {
      delete workspace.name;
    }
  });

  it("titles a session by its name, and a tab by the name the user gave it", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    provider.sessionTabRegistry.openTabs[0].userNamed = true;
    provider.sessionTabRegistry.openTabs[0].name = "My tab";
    listed(provider, [
      info("session-A", { name: "Named A" }),
      info("session-C", { name: "Named C" }),
    ]);

    const list = await provider.browserStartList({ all: false, page: 1 });

    expect(list.open[0].title).toBe("My tab");
    expect(list.recent[0].title).toBe("Named C");
  });

  it("leaves out of the other sessions one whose file a tab has, even under another id", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    provider.sessionTabRegistry.openTabs[0].sessionPath = "/sessions/session-E.jsonl";
    listed(provider, [info("session-E"), info("session-F")]);

    const list = await provider.browserStartList({ all: false, page: 1 });

    expect(list.recent.map((row: any) => row.sessionId)).toEqual(["session-F"]);
  });

  it("gives the other sessions thirty at a time, brings a page past the last back to it, and all of them with all", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    const others = Array.from({ length: 65 }, (_, i) => info(`s-${i + 1}`));
    listed(provider, others);

    const second = await provider.browserStartList({ all: false, page: 2 });
    expect(second.recent.map((row: any) => row.sessionId)).toEqual(
      others.slice(30, 60).map((s) => s.id),
    );
    expect(second).toMatchObject({ recentTotal: 65, page: 2, pageCount: 3 });

    const past = await provider.browserStartList({ all: false, page: 9 });
    expect(past.recent.map((row: any) => row.sessionId)).toEqual([
      "s-61",
      "s-62",
      "s-63",
      "s-64",
      "s-65",
    ]);
    expect(past.page).toBe(3);

    const all = await provider.browserStartList({ all: true, page: 2 });
    expect(all.recent).toHaveLength(65);
    expect(all.page).toBe(1);
  });

  it("takes the pj:, mode: and role: prefix off a first message before it cuts a title at 80 characters", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    const body = "0123456789".repeat(8);
    listed(provider, [
      info("s-long", { firstMessage: `pj:aa mode:plan role:rev ${body}x` }),
      info("s-exact", { firstMessage: `pj:aa mode:plan ${body}` }),
      info("s-space", { firstMessage: `pj:aa ${"word ".repeat(20)}` }),
      info("s-quoted", { firstMessage: 'pj:"my project" role:"a b" hello there' }),
      info("s-newline", { firstMessage: "pj:aa\nhello" }),
      info("s-middle", { firstMessage: "hello pj:aa world" }),
      info("s-only", { firstMessage: "pj:aa mode:plan" }),
      info("s-named", { name: "Named", firstMessage: "pj:aa hello" }),
    ]);

    const list = await provider.browserStartList({ all: false, page: 1 });

    expect(Object.fromEntries(list.recent.map((row: any) => [row.sessionId, row.title]))).toEqual({
      "s-long": `${body}...`,
      "s-exact": body,
      "s-space": `${"word ".repeat(16).trimEnd()}...`,
      "s-quoted": "hello there",
      "s-newline": "hello",
      "s-middle": "hello pj:aa world",
      "s-only": "",
      "s-named": "Named",
    });
  });

  it("builds the title of an open tab the user did not name from its first message, not from the tab's cut name", async () => {
    const provider = makeProvider();
    for (const id of ["session-A", "session-B", "session-C", "session-D", "session-E"]) {
      seedSession(provider, id);
    }
    const tabs = provider.sessionTabRegistry.openTabs;
    tabs[0].name = "pj:aa mode";
    tabs[1].name = "pj:bb mode";
    tabs[2].userNamed = true;
    tabs[2].name = "Mine";
    listed(provider, [
      info("session-A", { firstMessage: "pj:aa mode:plan Fix the parser" }),
      info("session-B", { firstMessage: "pj:bb mode:plan" }),
      info("session-C", { firstMessage: "pj:cc mode:plan Fix the parser" }),
      info("session-E", { name: "Named E", firstMessage: "pj:ee mode:plan Fix the parser" }),
    ]);

    const list = await provider.browserStartList({ all: false, page: 1 });

    expect(list.open.map((row: any) => row.title)).toEqual([
      "Fix the parser",
      "",
      "Mine",
      "session-D",
      "Named E",
    ]);
  });

  describe("the project a row shows", () => {
    let made: string[];
    let taskflow: boolean;
    let config: { mockRestore(): void };

    beforeEach(() => {
      made = [];
      taskflow = true;
      config = vi.spyOn(vscode.workspace as any, "getConfiguration").mockImplementation(() => ({
        get: (key: string) => (key === "taskflow.enabled" ? taskflow : undefined),
        inspect: (key: string) => ({
          globalValue: key === "browserAccess.power.enabled" ? true : undefined,
        }),
      }));
    });

    afterEach(() => {
      config.mockRestore();
      for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
    });

    function workspace(): string {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "start-state-"));
      made.push(dir);
      fs.mkdirSync(path.join(dir, "_projects", "_state"), { recursive: true });
      return dir;
    }

    function recordProject(root: string, sessionId: string, text: string): void {
      fs.writeFileSync(path.join(root, "_projects", "_state", `${sessionId}.json`), text);
    }

    async function everyRow(provider: any): Promise<any[]> {
      const list = await provider.browserStartList({ all: true, page: 1 });
      return [...list.open, ...list.recent];
    }

    async function projects(provider: any): Promise<Record<string, string | undefined>> {
      return Object.fromEntries(
        (await everyRow(provider)).map((row) => [row.sessionId, row.project]),
      );
    }

    it("is the one the state file found from the nearest ancestor of the session's cwd records", async () => {
      const outer = workspace();
      const inner = path.join(outer, "pkg");
      fs.mkdirSync(path.join(inner, "_projects", "_state"), { recursive: true });
      recordProject(outer, "s-tab", '{"project":"tab-pj"}');
      recordProject(outer, "s-outer", '{"project":"outer-pj"}');
      recordProject(outer, "s-shadowed", '{"project":"outer-pj"}');
      recordProject(outer, "s-both", '{"project":"outer-pj"}');
      recordProject(inner, "s-inner", '{"project":"inner-pj"}');
      recordProject(inner, "s-both", '{"project":"inner-pj"}');
      const provider = makeProvider();
      seedSession(provider, "s-tab");
      listed(provider, [
        info("s-tab", { cwd: path.join(outer, "src") }),
        info("s-outer", { cwd: path.join(outer, "src", "deep") }),
        info("s-inner", { cwd: path.join(inner, "src") }),
        info("s-both", { cwd: path.join(inner, "src") }),
        info("s-shadowed", { cwd: path.join(inner, "src") }),
      ]);

      const found = await projects(provider);

      expect(found).toEqual({
        "s-tab": "tab-pj",
        "s-outer": "outer-pj",
        "s-inner": "inner-pj",
        "s-both": "inner-pj",
      });
      expect(found["s-shadowed"]).toBeUndefined();
    });

    it("is left out for a cwd with no state directory above it, though the state file is in another root", async () => {
      const root = workspace();
      const orphan = path.join(
        path.parse(os.tmpdir()).root,
        `no-state-${process.pid}-${Date.now()}`,
        "work",
      );
      expect(findStateRoot(orphan)).toBeUndefined();
      expect(findStateRoot(path.join(root, "src"))).toBe(path.resolve(root));
      recordProject(root, "s-found", '{"project":"aa"}');
      recordProject(root, "s-orphan", '{"project":"aa"}');
      const provider = makeProvider();
      listed(provider, [
        info("s-found", { cwd: path.join(root, "src") }),
        info("s-orphan", { cwd: orphan }),
      ]);

      const rows = await everyRow(provider);

      expect(rows.find((row) => row.sessionId === "s-found")?.project).toBe("aa");
      expect(rows.find((row) => row.sessionId === "s-orphan")).not.toHaveProperty("project");
    });

    it("is left out while pi.taskflow.enabled is off, and shown again when it is on", async () => {
      const root = workspace();
      recordProject(root, "s-1", '{"project":"aa"}');
      const provider = makeProvider();
      seedSession(provider, "s-tab");
      recordProject(root, "s-tab", '{"project":"aa"}');
      listed(provider, [info("s-tab", { cwd: root }), info("s-1", { cwd: root })]);

      expect(await projects(provider)).toEqual({ "s-tab": "aa", "s-1": "aa" });

      taskflow = false;
      const off = await everyRow(provider);

      expect(off).toHaveLength(2);
      for (const row of off) expect(row).not.toHaveProperty("project");

      taskflow = true;
      expect(await projects(provider)).toEqual({ "s-tab": "aa", "s-1": "aa" });
    });

    it("is left out for a state file that is missing, not JSON, or without a non-empty string project, and for an id that is not a plain file name", async () => {
      const root = workspace();
      const cwd = path.join(root, "src");
      recordProject(root, "s-ok", '{"project":"ok"}');
      recordProject(root, "s-empty", '{"project":""}');
      recordProject(root, "s-number", '{"project":3}');
      recordProject(root, "s-bad", "not json");
      recordProject(root, "s-array", "[]");
      fs.writeFileSync(path.join(root, "_projects", "outside.json"), '{"project":"leaked"}');
      const ids = ["s-ok", "s-empty", "s-number", "s-bad", "s-array", "s-missing", "../outside"];
      const provider = makeProvider();
      listed(
        provider,
        ids.map((id) => info(id, { cwd })),
      );

      const rows = await everyRow(provider);

      expect(rows).toHaveLength(ids.length);
      expect(
        rows.filter((row) => "project" in row).map((row) => [row.sessionId, row.project]),
      ).toEqual([["s-ok", "ok"]]);
    });

    it("is left out for a session with no known cwd, though the host's own cwd has the state file", async () => {
      const root = workspace();
      recordProject(root, "s-old", '{"project":"aa"}');
      recordProject(root, "s-known", '{"project":"aa"}');
      const provider = makeProvider();
      listed(provider, [info("s-old", { cwd: "" }), info("s-known", { cwd: root })]);
      const hostCwd = vi.spyOn(process, "cwd").mockReturnValue(root);

      let found: Record<string, string | undefined>;
      try {
        found = await projects(provider);
      } finally {
        hostCwd.mockRestore();
      }

      expect(found).toEqual({ "s-known": "aa" });
      expect(found["s-old"]).toBeUndefined();
    });
  });

  it("opens the tab that has a session for a page, loading it without changing VS Code's active tab", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-R");
    activate(provider, "session-A");
    listed(provider, []);
    const hydrate = vi
      .spyOn(provider.sessionTabRegistry, "hydrateTab")
      .mockResolvedValueOnce("session-R")
      .mockResolvedValueOnce(undefined);

    await expect(provider.openBrowserStartSession("session-R")).resolves.toEqual({
      kind: "opened",
      tabId: "tab-session-R",
    });
    await expect(provider.openBrowserStartSession("session-R")).resolves.toEqual({
      kind: "failed",
    });

    expect(hydrate.mock.calls.map(([tabId]) => tabId)).toEqual(["tab-session-R", "tab-session-R"]);
    expect(provider.listStartSessions).not.toHaveBeenCalled();
    expect(provider.sessionTabRegistry.activeSessionId).toBe("session-A");
  });

  it("opens a listed session that has no tab in a tab of its own, and calls one the list lacks gone", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const old = info("session-old");
    listed(provider, [old]);
    const background = vi
      .spyOn(provider.sessionTabRegistry, "openTabInBackground")
      .mockResolvedValueOnce("tab-new")
      .mockResolvedValueOnce(undefined);

    await expect(provider.openBrowserStartSession("session-old")).resolves.toEqual({
      kind: "opened",
      tabId: "tab-new",
    });
    await expect(provider.openBrowserStartSession("session-old")).resolves.toEqual({
      kind: "failed",
    });
    await expect(provider.openBrowserStartSession("session-elsewhere")).resolves.toEqual({
      kind: "gone",
    });

    expect(background.mock.calls.map(([arg]) => arg)).toEqual([old, old]);
    expect(provider.sessionTabRegistry.activeSessionId).toBe("session-A");
  });

  it("sends a question of the active session to a page when no VS Code face shows it", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    activate(provider, "session-A");
    const page = openPage(provider, "session-A");

    const answer = provider.confirmViaWebView("Run it?", ["Yes", "No"]);
    const asked = page.channel.sent.find((m) => m.kind === "confirm");
    expect(asked).toBeDefined();
    provider.commandRoutes.confirm_result({
      kind: "confirm_result",
      confirmId: asked.confirmId,
      choice: "Yes",
      origin: page.id,
    });

    await expect(answer).resolves.toBe("Yes");
  });
});

describe("the commands a page runs on the session it shows", () => {
  function twoSessionsOnePage(): { provider: any; page: { id: string; channel: FakeChannel } } {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    return { provider, page: openPage(provider, "session-B") };
  }

  it("reloads the session the page shows, not the active one, from the route and the label", async () => {
    const { provider, page } = twoSessionsOnePage();
    const reload = vi.spyOn(provider, "reloadSession").mockResolvedValue(undefined);

    await provider.handleCommand({ kind: "reload", origin: page.id });
    await provider.executeCommandByLabel("/reload", page.id);

    expect(reload.mock.calls).toEqual([["session-B"], ["session-B"]]);
    expect(noticesOf(page.channel)).toEqual([]);
  });

  it("keeps /reload of a face of VS Code on the active session, as a window-wide operation", async () => {
    const { provider } = twoSessionsOnePage();
    const sidebar = fakeSidebar(provider);
    const reload = vi.spyOn(provider, "reloadSession").mockResolvedValue(undefined);

    await provider.handleCommand({ kind: "reload", origin: sidebar.id });
    await provider.executeCommandByLabel("/reload", sidebar.id);

    expect(reload.mock.calls).toEqual([[undefined], [undefined]]);
  });

  it("sends /debug to the page as text, and opens no editor", async () => {
    const { provider, page } = twoSessionsOnePage();
    const openView = vi.fn(async () => {});
    provider.openReadonlyView = openView;
    Object.assign(provider.sessionTabRegistry.registry.get("session-B").session, {
      messages: [],
      thinkingLevel: "off",
    });

    await provider.handleCommand({ kind: "debug", origin: page.id });

    const info = page.channel.sent.find((m) => m.kind === "info");
    expect(info).toMatchObject({ kind: "info", title: "Debug info" });
    expect(info.body).toContain("Session ID: session-B");
    expect(info.copyText).toBe(info.body);
    expect(openView).not.toHaveBeenCalled();
  });

  it("asks /trust on the page, and takes only the two answers it offered", async () => {
    const { provider, page } = twoSessionsOnePage();
    const trust = vi.spyOn(provider, "trustCurrentWorkspace").mockResolvedValue(undefined);
    const apply = vi.spyOn(provider, "applyTrustChangeOrDefer").mockResolvedValue(undefined);

    const first = provider.handleCommand({ kind: "trust_workspace", origin: page.id });
    await tick();
    const asked = page.channel.sent.find((m) => m.kind === "item_list");
    expect(asked.items.map((item: { id: string }) => item.id)).toEqual(["trust", "untrust"]);
    await provider.handlePickerSelect(asked.pickerId, "something-else", page.id);
    await first;

    expect(trust).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();

    const second = provider.handleCommand({ kind: "trust_workspace", origin: page.id });
    await tick();
    const again = page.channel.sent.filter((m) => m.kind === "item_list").at(-1);
    await provider.handlePickerSelect(again.pickerId, "trust", page.id);
    await second;

    expect(trust).toHaveBeenCalledTimes(1);
  });

  it("sends the tool list of /tools to the page, and to no face of VS Code", async () => {
    const { provider, page } = twoSessionsOnePage();
    const sidebar = fakeSidebar(provider);

    await provider.handleCommand({ kind: "tools_open", origin: page.id });

    expect(page.channel.sent.filter((m) => m.kind === "tool_list")).toHaveLength(1);
    expect(sentToSidebar(sidebar).filter((m) => m.kind === "tool_list")).toEqual([]);
  });

  it("moves the page that forked to the fork's new tab, and leaves the other page where it was", async () => {
    const { provider, page } = twoSessionsOnePage();
    const other = openPage(provider, "session-B");
    provider.sessionTabRegistry.registry.get("session-B").session.getUserMessagesForForking =
      () => [];
    const forked = seedSession(provider, "session-C").session;
    vi.spyOn(provider, "forkActiveSession").mockResolvedValue(forked);
    for (const push of ["pushState", "pushMessages", "pushSystemPrompt"]) {
      vi.spyOn(provider, push).mockImplementation(() => {});
    }

    await provider.handleCommand({ kind: "fork_from", entryId: "entry-1", origin: page.id });

    expect(provider.surfaces.get(page.id).sessionId).toBe("session-C");
    expect(provider.surfaces.get(other.id).sessionId).toBe("session-B");
    expect(noticesOf(page.channel)).toEqual([]);
  });

  it("says on the page, and not in VS Code, that a session with no messages cannot be forked", async () => {
    const { provider, page } = twoSessionsOnePage();
    provider.servicesConfig = {};
    provider.sessionTabRegistry.registry.get("session-B").session.getUserMessagesForForking =
      () => [];
    const shown = vscode.window.showInformationMessage as any;
    shown.mockReset();

    await provider.handleCommand({ kind: "fork", origin: page.id });

    expect(noticesOf(page.channel)).toEqual(["No messages to fork from"]);
    expect(shown).not.toHaveBeenCalled();
  });

  it("sends the tree of /tree to the page that asked", async () => {
    const { provider, page } = twoSessionsOnePage();
    const sidebar = fakeSidebar(provider);
    provider.sessionTabRegistry.registry.get("session-B").session.sessionManager = {};
    vi.spyOn(provider.checkpointManager, "validateCheckpoints").mockImplementation(() => {});
    vi.spyOn(provider, "buildTreePayload").mockReturnValue({ nodes: [], leafId: null });

    await provider.handleCommand({ kind: "tree_open", origin: page.id });

    expect(page.channel.sent.filter((m) => m.kind === "tree_data")).toHaveLength(1);
    expect(sentToSidebar(sidebar).filter((m) => m.kind === "tree_data")).toEqual([]);
  });

  it("opens /settings on the page that asked, and on no face of VS Code", async () => {
    const { provider, page } = twoSessionsOnePage();
    const sidebar = fakeSidebar(provider);
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);

    await provider.handleCommand({ kind: "settings_open", origin: page.id });

    expect(page.channel.sent.filter((m) => m.kind === "settings_state")).toEqual([
      expect.objectContaining({ kind: "settings_state", open: true }),
    ]);
    expect(sentToSidebar(sidebar).filter((m) => m.kind === "settings_state")).toEqual([]);
  });

  it("asks the /checkpoint label on the page, for the session the page shows", async () => {
    const { provider, page } = twoSessionsOnePage();
    const sidebar = fakeSidebar(provider);
    const create = vi.spyOn(provider.checkpointManager, "createCheckpoint").mockResolvedValue(true);

    const run = provider.handleCommand({ kind: "checkpoint_create", origin: page.id });
    await tick();
    const asked = page.channel.sent.find((m) => m.kind === "input");
    expect(asked.message).toContain("Checkpoint label");
    expect(sentToSidebar(sidebar).filter((m) => m.kind === "input")).toEqual([]);
    await provider.handleCommand({
      kind: "input_result",
      inputId: asked.inputId,
      value: null,
      origin: page.id,
    });
    await run;

    expect(create).not.toHaveBeenCalled();
  });

  it("tells the page that changed trust that it applied, and VS Code when VS Code changed it", async () => {
    const provider = makeProvider();
    seedSession(provider, "session-B");
    activate(provider, "session-B");
    const page = openPage(provider, "session-B");
    const sidebar = fakeSidebar(provider);
    vi.spyOn(provider, "rebuildSessionServices").mockResolvedValue(undefined);
    vi.spyOn(provider, "regenerateOutdatedSessions").mockResolvedValue({
      deferred: false,
      regenerated: new Map(),
    });
    vi.spyOn(provider, "pushCommandListForActive").mockImplementation(() => {});
    const shown = vscode.window.showInformationMessage as any;
    shown.mockReset();
    runAs(provider, "stats", () => provider.applyTrustChangeOrDefer("Workspace trusted"));

    await provider.handleCommand({ kind: "stats", origin: page.id });

    expect(noticesOf(page.channel)).toEqual(["Workspace trusted"]);
    expect(shown).not.toHaveBeenCalled();

    await provider.handleCommand({ kind: "stats", origin: sidebar.id });

    expect(shown).toHaveBeenCalledWith("Workspace trusted");
    expect(noticesOf(page.channel)).toEqual(["Workspace trusted"]);
  });
});

describe("the detail text and the branch summary of the tree, on a page", () => {
  const KIB = 1024;

  beforeEach(() => {
    (vscode.window.showInformationMessage as any).mockReset();
  });

  function sessionInfo(id: string): any {
    return {
      id,
      path: `/sessions/${id}.jsonl`,
      cwd: `/work/${id}`,
      created: new Date(0),
      modified: new Date(2026, 0, 2, 3, 4),
      messageCount: 2,
    };
  }

  function twoSessions(userText: (id: string) => string = (id) => `question of ${id}`): {
    provider: any;
    page: { id: string; channel: FakeChannel };
    list: any;
  } {
    const provider = makeProvider();
    seedSession(provider, "session-A");
    seedSession(provider, "session-B");
    activate(provider, "session-A");
    for (const id of ["session-A", "session-B"]) {
      provider.sessionTabRegistry.registry.get(id).session.sessionManager = {
        getSessionFile: () => `/sessions/${id}.jsonl`,
        getCwd: () => `/work/${id}`,
      };
    }
    const list = vi.mocked(SessionManager.list);
    list.mockReset();
    list.mockImplementation(async (cwd: string) => [sessionInfo(cwd.replace("/work/", ""))] as any);
    vi.mocked(SessionManager.open).mockReset();
    vi.mocked(SessionManager.open).mockImplementation((path: string) => {
      const id = path.replace("/sessions/", "").replace(".jsonl", "");
      return {
        getTree: () => [
          {
            entry: {
              type: "message",
              id: `${id}-1`,
              message: { role: "user", content: userText(id) },
            },
            children: [],
          },
        ],
      } as any;
    });
    return { provider, page: openPage(provider, "session-B"), list };
  }

  const infoOf = (channel: FakeChannel): any => channel.sent.find((m) => m.kind === "info");

  it("sends the text of the session the page shows, read in that session's cwd, as an info card", async () => {
    const { provider, page, list } = twoSessions();

    await provider.commandRoutes.tree_detail({
      kind: "tree_detail",
      maxChars: 60,
      origin: page.id,
    });

    const info = infoOf(page.channel);
    expect(info).toMatchObject({ kind: "info" });
    expect(info.body).toContain("question of session-B");
    expect(info.body).toContain("cwd: /work/session-B");
    expect(info.body).not.toContain("session-A");
    expect(list.mock.calls.map(([cwd]: [string]) => cwd)).toEqual(["/work/session-B"]);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });

  it("answers the page's request for the detail through the command path", async () => {
    const { provider, page } = twoSessions();

    await provider.handleCommand({ kind: "tree_detail", maxChars: 60, origin: page.id });

    expect(infoOf(page.channel)?.body).toContain("question of session-B");
    expect(noticesOf(page.channel)).toEqual([]);
  });

  it("cuts the text at 256 KiB of UTF-8 without splitting a character, and says so at the end", async () => {
    const { provider, page } = twoSessions(() => "あ".repeat(100_000));

    await provider.commandRoutes.tree_detail({
      kind: "tree_detail",
      maxChars: 100_000,
      origin: page.id,
    });

    const body: string = infoOf(page.channel).body;
    const noteAt = body.lastIndexOf("\n\n[Truncated");
    expect(noteAt).toBeGreaterThan(0);
    expect(Buffer.byteLength(body.slice(0, noteAt), "utf8")).toBeLessThanOrEqual(256 * KIB);
    expect(Buffer.byteLength(body.slice(0, noteAt), "utf8")).toBeGreaterThan(256 * KIB - 4);
    expect(body).not.toContain("�");
    expect(body.slice(noteAt)).toMatch(
      /^\n\n\[Truncated: showing the first 256 KiB of \d+ KiB\.\]$/,
    );
  });

  it("sends a text under the limit whole, with no note", async () => {
    const { provider, page } = twoSessions(() => "あ".repeat(80_000));

    await provider.commandRoutes.tree_detail({
      kind: "tree_detail",
      maxChars: 100_000,
      origin: page.id,
    });

    const body: string = infoOf(page.channel).body;
    expect(Buffer.byteLength(body, "utf8")).toBeGreaterThan(200 * KIB);
    expect(Buffer.byteLength(body, "utf8")).toBeLessThan(256 * KIB);
    expect(body).toContain("あ".repeat(80_000));
    expect(body).not.toContain("[Truncated");
  });

  it("says on the page, and not in VS Code, that the session it shows has no file", async () => {
    const { provider, page } = twoSessions();
    provider.sessionTabRegistry.registry.get("session-B").session.sessionManager.getSessionFile =
      () => undefined;

    await provider.handleCommand({ kind: "tree_detail", maxChars: 60, origin: page.id });

    expect(noticesOf(page.channel)).toEqual(["No active session."]);
    expect(infoOf(page.channel)).toBeUndefined();
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });

  it("summarizes with no progress notification of VS Code when a page asks, on the session it shows", async () => {
    const { provider, page } = twoSessions();
    const summarize = vi.spyOn(provider, "handleSummarizeBranch").mockResolvedValue({
      status: "summarized",
    });
    const progress = vscode.window.withProgress as any;
    progress.mockReset();

    await provider.commandRoutes.tree_summarize_branch({
      kind: "tree_summarize_branch",
      leafId: "leaf-1",
      origin: page.id,
    });

    expect(progress).not.toHaveBeenCalled();
    const sessionB = provider.sessionTabRegistry.registry.get("session-B").session;
    expect(summarize).toHaveBeenCalledWith(sessionB.sessionManager, "leaf-1", page.id);
  });

  it("keeps the progress notification of VS Code for a face of VS Code", async () => {
    const { provider } = twoSessions();
    const sidebar = fakeSidebar(provider);
    const summarize = vi.spyOn(provider, "handleSummarizeBranch").mockResolvedValue({
      status: "summarized",
    });
    const progress = vscode.window.withProgress as any;
    progress.mockReset();
    progress.mockImplementation(async (_options: unknown, run: any) =>
      run({ report() {} }, { onCancellationRequested: () => ({ dispose() {} }) }),
    );

    await provider.commandRoutes.tree_summarize_branch({
      kind: "tree_summarize_branch",
      leafId: "leaf-1",
      origin: sidebar.id,
    });

    expect(progress).toHaveBeenCalledTimes(1);
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  describe("tree_abort_summary", () => {
    function running(): {
      provider: any;
      page: { id: string; channel: FakeChannel };
      other: { id: string; channel: FakeChannel };
      sidebar: { id: string };
      controller: AbortController;
      stopped: any;
    } {
      const { provider, page } = twoSessions();
      const other = openPage(provider, "session-B");
      const sidebar = fakeSidebar(provider);
      const stopped = vi.fn();
      provider.sessionTabRegistry.registry.get("session-B").session.abortBranchSummary = stopped;
      provider.sessionTabRegistry.registry.get("session-A").session.abortBranchSummary = stopped;
      const controller = new AbortController();
      provider._summarizeAbort = controller;
      provider._summarizeOrigin = page.id;
      provider._summarizeOwner = provider.surfaces.get(page.id)?.sessionId;
      return { provider, page, other, sidebar, controller, stopped };
    }

    it("stops the summary the same page started, and still aborts the session's own summary", async () => {
      const { provider, page, controller, stopped } = running();

      await provider.handleCommand({ kind: "tree_abort_summary", origin: page.id });

      expect(controller.signal.aborted).toBe(true);
      expect(stopped).toHaveBeenCalledTimes(1);
    });

    it("leaves the summary another page started", async () => {
      const { provider, other, controller } = running();

      await provider.handleCommand({ kind: "tree_abort_summary", origin: other.id });

      expect(controller.signal.aborted).toBe(false);
    });

    it("leaves the summary a face of VS Code started, as its progress notification cancels it", async () => {
      const { provider, sidebar, controller, stopped } = running();
      provider._summarizeOrigin = sidebar.id;

      await provider.handleCommand({ kind: "tree_abort_summary", origin: sidebar.id });

      expect(controller.signal.aborted).toBe(false);
      expect(stopped).toHaveBeenCalledTimes(1);
    });

    it("stops nothing when no summary is running", async () => {
      const { provider, page, controller } = running();
      provider._summarizeAbort = undefined;
      provider._summarizeOrigin = undefined;

      await expect(
        provider.handleCommand({ kind: "tree_abort_summary", origin: page.id }),
      ).resolves.toBeUndefined();

      expect(controller.signal.aborted).toBe(false);
    });
  });
});

describe("a custom overlay whose surface shows another session", () => {
  const MODIFIERS = { ctrl: false, alt: false, shift: false, meta: false };

  async function contextOf(
    provider: any,
    sessionId: string,
    entry: any,
  ): Promise<{ ctx: any; bridge: any }> {
    const actual = await vi.importActual<typeof import("./extension-ui-context.ts")>(
      "./extension-ui-context.ts",
    );
    const bridge = provider.buildSessionUiContext(sessionId, entry.uiCache);
    entry.uiContext = actual.createExtensionUIContext(bridge);
    return { ctx: entry.uiContext, bridge };
  }

  function stubRepaint(provider: any): void {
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
  }

  async function overlayWindow() {
    const provider = makeProvider();
    stubRepaint(provider);
    const one = seedSession(provider, "session-1", "tab-1");
    const two = seedSession(provider, "session-2", "tab-2");
    activate(provider, "session-1");
    const sidebar = fakeSidebar(provider);
    const first = await contextOf(provider, "session-1", one);
    const second = await contextOf(provider, "session-2", two);
    const typed: string[] = [];
    const text = { current: "first draw" };
    let settled = false;
    let value: unknown = "unresolved";
    void first.ctx
      .custom(() => ({
        render: () => [text.current],
        handleInput: (data: string) => {
          typed.push(data);
          text.current = data;
        },
        invalidate: () => {},
        dispose: () => {},
      }))
      .then((v: unknown) => {
        settled = true;
        value = v;
      });
    const sentKind = (face: { webview: { postMessage: any } }, kind: string): any[] =>
      sentToSidebar(face).filter((m) => m.kind === kind);
    const opened = sentKind(sidebar, "ext_custom_open");
    expect(opened).toHaveLength(1);
    return {
      provider,
      sidebar,
      one,
      two,
      first,
      second,
      typed,
      sentKind,
      overlayId: opened[0].overlayId as string,
      settled: () => settled,
      value: () => value,
      switchTo: (sessionId: string) => provider.sessionTabRegistry.setActiveTab(sessionId),
      fromSidebar: (cmd: Record<string, unknown>) =>
        provider.handleCommand({ ...cmd, origin: sidebar.id }),
    };
  }

  const onPage = (channel: FakeChannel, kind: string): any[] =>
    channel.sent.filter((m) => m.kind === kind);

  let noise: any[];
  beforeEach(() => {
    noise = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
    ];
  });
  afterEach(() => {
    for (const spy of noise) spy.mockRestore();
  });

  it("resolves the overlay with undefined when Close comes from the sidebar that shows its session", async () => {
    const w = await overlayWindow();

    await w.fromSidebar({ kind: "ext_custom_dismiss", overlayId: w.overlayId });
    await tick();

    expect(w.settled()).toBe(true);
    expect(w.value()).toBeUndefined();
  });

  it("resolves the overlay with undefined when Close comes from the sidebar that now shows another session", async () => {
    const w = await overlayWindow();
    w.switchTo("session-2");

    await w.fromSidebar({ kind: "ext_custom_dismiss", overlayId: w.overlayId });
    await tick();

    expect(w.settled()).toBe(true);
    expect(w.value()).toBeUndefined();
  });

  const OVERLAY_INPUTS = [
    ["a key", { kind: "ext_overlay_key", key: "c", modifiers: MODIFIERS }],
    ["typed text", { kind: "ext_overlay_text", text: "hello" }],
    ["pasted text", { kind: "ext_overlay_paste", text: "pasted" }],
  ] as const;

  it.each(OVERLAY_INPUTS)(
    "hands %s from the sidebar that shows the session to the overlay",
    async (_label, cmd) => {
      const w = await overlayWindow();

      await w.fromSidebar({ ...cmd, overlayId: w.overlayId });

      expect(w.typed).toHaveLength(1);
    },
  );

  it.each(OVERLAY_INPUTS)(
    "hands %s from the sidebar that now shows another session to the overlay that was opened there",
    async (_label, cmd) => {
      const w = await overlayWindow();
      w.switchTo("session-2");

      await w.fromSidebar({ ...cmd, overlayId: w.overlayId });

      expect(w.typed).toHaveLength(1);
    },
  );

  it("names the session that owns the overlay in what it sends to open, update and close it", async () => {
    const w = await overlayWindow();

    w.first.ctx.handleOverlayText(w.overlayId, "x");
    await w.fromSidebar({ kind: "ext_custom_dismiss", overlayId: w.overlayId });
    await tick();

    const sent = sentToSidebar(w.sidebar).filter((m) => String(m.kind).startsWith("ext_custom_"));
    expect(sent.map((m) => [m.kind, m.sessionId])).toEqual([
      ["ext_custom_open", "session-1"],
      ["ext_custom_update", "session-1"],
      ["ext_custom_close", "session-1"],
    ]);
  });

  it("sends the sidebar no update of an overlay while the sidebar shows another session", async () => {
    const w = await overlayWindow();
    w.switchTo("session-2");

    w.first.ctx.handleOverlayText(w.overlayId, "typed while held");

    expect(w.sentKind(w.sidebar, "ext_custom_update")).toEqual([]);
  });

  it("sends the overlay to the sidebar again, with its latest draw and its session, when the sidebar shows the session again", async () => {
    const w = await overlayWindow();
    w.switchTo("session-2");
    w.first.ctx.handleOverlayText(w.overlayId, "typed while held");
    const before = w.sentKind(w.sidebar, "ext_custom_open").length;

    w.switchTo("session-1");

    const again = w.sentKind(w.sidebar, "ext_custom_open").slice(before);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ overlayId: w.overlayId, sessionId: "session-1" });
    expect(again[0].lines.join("\n")).toContain("typed while held");
  });

  it("still resolves the overlay on Close after the sidebar left the session and came back", async () => {
    const w = await overlayWindow();
    w.switchTo("session-2");
    w.switchTo("session-1");

    await w.fromSidebar({ kind: "ext_custom_dismiss", overlayId: w.overlayId });
    await tick();

    expect(w.settled()).toBe(true);
    expect(w.value()).toBeUndefined();
  });

  it("resolves the overlay with undefined when the surface it shows on goes", async () => {
    const w = await overlayWindow();

    w.provider.detachSurface(w.sidebar.id);
    await tick();

    expect(w.settled()).toBe(true);
    expect(w.value()).toBeUndefined();
  });

  it("keeps the overlay waiting when the surface it was pinned to goes while that surface shows another session", async () => {
    const w = await overlayWindow();
    w.switchTo("session-2");

    w.provider.detachSurface(w.sidebar.id);
    await tick();

    expect(w.settled()).toBe(false);
  });

  it("keeps the overlay waiting, and releases its pin, when the surface it was pinned to re-initialises showing another session", async () => {
    const w = await overlayWindow();
    w.provider.surfaces.get(w.sidebar.id).initSeen = true;
    w.switchTo("session-2");

    await w.fromSidebar({ kind: "init" });
    await tick();

    expect(w.settled()).toBe(false);
    expect(w.first.bridge.overlaysPinnedTo(w.sidebar.id)).toEqual([]);
  });

  it("shows the overlay on the page that shows its session when that page initialises after the re-init", async () => {
    const w = await overlayWindow();
    w.provider.surfaces.get(w.sidebar.id).initSeen = true;
    w.switchTo("session-2");
    await w.fromSidebar({ kind: "init" });
    await tick();
    const page = openPage(w.provider, "session-1");

    await w.provider.handleCommand({ kind: "init", origin: page.id });
    await tick();

    const shown = onPage(page.channel, "ext_custom_open");
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ overlayId: w.overlayId, sessionId: "session-1" });
    await w.provider.handleCommand({
      kind: "ext_custom_dismiss",
      overlayId: w.overlayId,
      origin: page.id,
    });
    await tick();
    expect(w.settled()).toBe(true);
  });

  describe("the status of the session that owns the overlay", () => {
    it("is running while the overlay shows, whatever the overlay waits for", async () => {
      const w = await overlayWindow();
      w.one.promptsInFlight = 1;

      expect(w.provider.sessionStatus("session-1")).toBe("running");
    });

    it("is question while the overlay is held, though no dialog and no blocked overlay waits", async () => {
      const w = await overlayWindow();
      w.one.promptsInFlight = 1;
      expect(w.provider.sessionStatus("session-1")).toBe("running");

      w.switchTo("session-2");
      await tick();

      expect(w.provider.sessionStatus("session-1")).toBe("question");
    });

    it("is not question once the overlay is shown again, nor once it is closed", async () => {
      const w = await overlayWindow();
      w.one.promptsInFlight = 1;
      w.switchTo("session-2");
      await tick();
      expect(w.provider.sessionStatus("session-1")).toBe("question");

      w.switchTo("session-1");
      await tick();
      const shownAgain = w.provider.sessionStatus("session-1");
      await w.fromSidebar({ kind: "ext_custom_dismiss", overlayId: w.overlayId });
      w.one.promptsInFlight = 0;
      await tick();

      expect(shownAgain).toBe("running");
      expect(w.provider.sessionStatus("session-1")).toBeUndefined();
    });

    it("is sent with the question to the sidebar when the sidebar changes its session and nothing else happens", async () => {
      const w = await overlayWindow();
      w.one.promptsInFlight = 1;

      w.switchTo("session-2");
      await tick();

      const statuses = w.sentKind(w.sidebar, "session_statuses").map((m) => m.statuses);
      expect(statuses.at(-1)).toEqual({ "session-1": "question" });
    });
  });

  describe("the overlay of a session that no tab and no face is left for", () => {
    it("resolves with undefined when the sidebar leaves the session and no tab names it", async () => {
      const w = await overlayWindow();
      const tabs = w.provider.sessionTabRegistry.openTabs;
      tabs.splice(
        tabs.findIndex((t: any) => t.sessionId === "session-1"),
        1,
      );

      w.switchTo("session-2");
      await tick();

      expect(w.settled()).toBe(true);
      expect(w.value()).toBeUndefined();
    });

    it("keeps waiting when the sidebar leaves the session and a tab still names it", async () => {
      const w = await overlayWindow();

      w.switchTo("session-2");
      await tick();

      expect(w.settled()).toBe(false);
    });
  });

  it("sends the overlay to the editor face its session already has, and takes the question off the session, when Open comes from another editor face", async () => {
    const w = await overlayWindow();
    const editorOne = fakeEditorFace(w.provider, "session-1");
    const editorTwo = fakeEditorFace(w.provider, "session-2");
    const lastStatuses = () => w.sentKind(w.sidebar, "session_statuses").at(-1)?.statuses;
    w.switchTo("session-2");
    await tick();
    expect(lastStatuses(), "the question is marked before Open").toEqual({
      "session-1": "question",
    });
    const before = w.sentKind(editorOne, "ext_custom_open").length;

    await w.provider.commandRoutes.open_waiting_session({
      kind: "open_waiting_session",
      sessionId: "session-1",
      origin: editorTwo.id,
    });
    await tick();

    const shown = w.sentKind(editorOne, "ext_custom_open").slice(before);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ overlayId: w.overlayId, sessionId: "session-1" });
    expect(lastStatuses()?.["session-1"]).not.toBe("question");
  });

  it("sends the overlay to the page that Open moves to its session, and takes the question off the session", async () => {
    const w = await overlayWindow();
    const lastStatuses = () => w.sentKind(w.sidebar, "session_statuses").at(-1)?.statuses;
    w.switchTo("session-2");
    await tick();
    expect(lastStatuses(), "the question is marked before Open").toEqual({
      "session-1": "question",
    });
    const page = openPage(w.provider, "session-2");

    await w.provider.commandRoutes.open_waiting_session({
      kind: "open_waiting_session",
      sessionId: "session-1",
      origin: page.id,
    });
    await tick();

    const shown = onPage(page.channel, "ext_custom_open");
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ overlayId: w.overlayId, sessionId: "session-1" });
    expect(lastStatuses()?.["session-1"]).not.toBe("question");
  });
});
