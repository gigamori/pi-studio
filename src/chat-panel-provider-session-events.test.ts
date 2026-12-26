import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsPromises,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createSessionExtUiCache } from "./ui-routing.ts";

const vs = vi.hoisted(() => ({
  openDialog: vi.fn(async (_options: unknown): Promise<any> => undefined),
  warning: vi.fn(async (..._args: unknown[]): Promise<any> => undefined),
  info: vi.fn(),
  error: vi.fn(),
  config: new Map<string, unknown>(),
  removeFactories: [] as any[],
  uiBridges: [] as any[],
}));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: (bridge: unknown) => {
    vs.uiBridges.push(bridge);
    return {};
  },
  createStubTheme: () => ({}),
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vs.warning,
    showInformationMessage: vs.info,
    showErrorMessage: vs.error,
    showOpenDialog: vs.openDialog,
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  env: { clipboard: { writeText: vi.fn() }, openExternal: vi.fn() },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: (key: string) => vs.config.get(key) }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@gigamori/pi-remove", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gigamori/pi-remove")>();
  return {
    ...actual,
    createRemoveExtension: (options?: any) => {
      const factory = actual.createRemoveExtension(options);
      vs.removeFactories.push(factory);
      return factory;
    },
  };
});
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
const { ChatCore } = await import("./core/chat-core.ts");
const { platform } = await import("./core/platform.ts");
const { runWithOrigin } = await import("./core/origin-context.ts");
const { handoffExtension } = await import("./extensions/handoff.ts");

const SIDEBAR = "sidebar-1";

async function asWindows<T>(run: () => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  try {
    return await run();
  } finally {
    Object.defineProperty(process, "platform", original);
  }
}
let root: string;
let sessionDir: string;
let cwd: string;
let savedAgentDir: string | undefined;

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function fakeRunner(behaviour: "cancel" | "allow" | "none") {
  return {
    hasHandlers: vi.fn(
      (type: string) => behaviour !== "none" && type.startsWith("session_before_"),
    ),
    emit: vi.fn(async (_event: unknown) => (behaviour === "cancel" ? { cancel: true } : undefined)),
  };
}

function persistedSession(dir: string, userTexts: string[]): SessionManager {
  const sm = SessionManager.create(cwd, dir);
  for (const text of userTexts) {
    sm.appendMessage({ role: "user", content: text, timestamp: Date.now() });
    sm.appendMessage(fauxAssistantMessage([fauxText(`${text} answer`)]));
  }
  return sm;
}

function setup(behaviour: "cancel" | "allow" | "none", userTexts: string[] = ["one", "two"]) {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  const sm = persistedSession(sessionDir, userTexts);
  const runner = fakeRunner(behaviour);
  const session: any = {
    sessionId: "session-A",
    sessionFile: sm.getSessionFile(),
    sessionManager: sm,
    model: { provider: "faux", id: "model-a" },
    thinkingLevel: "off",
    isStreaming: false,
    extensionRunner: runner,
    getUserMessagesForForking: () =>
      sm
        .getEntries()
        .filter((entry: any) => entry.type === "message" && entry.message.role === "user")
        .map((entry: any) => ({ entryId: entry.id, text: entry.message.content })),
  };
  provider.sessionTabRegistry.sessionRegistry.set(session.sessionId, {
    sessionId: session.sessionId,
    tabId: "tab-A",
    session,
    uiCache: createSessionExtUiCache(),
    pendingToolCallIds: new Set<string>(),
  });
  provider.sessionTabRegistry._activeSessionId = session.sessionId;
  provider.surfaces.set(SIDEBAR, {
    id: SIDEBAR,
    kind: "sidebar",
    host: { webview: { postMessage: vi.fn() } },
    subscriptions: [],
    initSeen: false,
  });
  provider.sidebarSurfaceId = SIDEBAR;
  provider.postEvent = vi.fn();
  provider.servicesConfig = {};
  provider.sessionCwd = cwd;
  const created: any[] = [];
  provider.createMainSession = vi.fn(async (options: any) => {
    created.push(options);
    return {
      session: {
        sessionId: `session-${created.length + 1}`,
        sessionFile: options.sessionManager?.getSessionFile?.(),
        sessionManager: options.sessionManager,
      },
    };
  });
  provider.sessionTabRegistry.registerNewTab = vi.fn();
  provider.sessionTabRegistry.saveSettingsToCurrentTab = vi.fn();
  provider.activateLoadedSession = vi.fn();
  provider.followOriginAndRepaint = vi.fn();
  return { provider, session, sm, runner, created };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "session-events-"));
  sessionDir = join(root, "sessions");
  cwd = join(root, "project");
  mkdirSync(sessionDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  vs.openDialog.mockReset();
  vs.warning.mockReset();
  vs.info.mockClear();
  vs.error.mockClear();
  vs.config.clear();
  vs.removeFactories.length = 0;
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("/new gives extensions a chance to cancel and starts the session as new", () => {
  it("fires session_before_switch with reason new on the origin session and stops when cancelled", async () => {
    const { provider, runner, created } = setup("cancel");

    await provider.commandRoutes.new_session({ kind: "new_session", origin: SIDEBAR });

    expect(runner.emit).toHaveBeenCalledWith({ type: "session_before_switch", reason: "new" });
    expect(created).toHaveLength(0);
    expect(provider.sessionTabRegistry.registerNewTab).not.toHaveBeenCalled();
  });

  it("creates the session with a session_start event of reason new that names the previous file", async () => {
    const { provider, session, runner, created } = setup("allow");

    await provider.commandRoutes.new_session({ kind: "new_session", origin: SIDEBAR });

    expect(runner.emit).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(1);
    expect(created[0].sessionStartEvent).toEqual({
      type: "session_start",
      reason: "new",
      previousSessionFile: session.sessionFile,
    });
  });

  it("does not emit when no extension listens, and the session still starts", async () => {
    const { provider, runner, created } = setup("none");

    await provider.commandRoutes.new_session({ kind: "new_session", origin: SIDEBAR });

    expect(runner.emit).not.toHaveBeenCalled();
    expect(created).toHaveLength(1);
  });

  it("reports the cancellation to an extension that calls ctx.newSession()", async () => {
    const { provider, session } = setup("cancel");
    const entry = provider.sessionTabRegistry.sessionRegistry.get(session.sessionId);

    const result = await provider.buildCommandContextActions(entry).newSession({});

    expect(result).toEqual({ cancelled: true });
  });

  it("starts the session without an event when the last tab closed and nothing is left to replace", async () => {
    const { provider, created } = setup("allow");
    provider.sessionTabRegistry.sessionRegistry.clear();
    provider.sessionTabRegistry._activeSessionId = undefined;
    provider.surfaces.clear();

    await provider.newSession();

    expect(created).toHaveLength(1);
    expect(created[0].sessionStartEvent).toBeUndefined();
  });
});

describe("ctx.newSession with withSession replaces the calling session", () => {
  function replacementSetup(behaviour: "cancel" | "allow" = "allow") {
    const base = setup(behaviour);
    const { provider, session, runner } = base;
    const registry = provider.sessionTabRegistry;
    const callerEntry = registry.sessionRegistry.get(session.sessionId);
    callerEntry.unsubscribe = vi.fn();
    callerEntry.uiContext = { dispose: vi.fn(), dismissOverlaysOn: vi.fn() };
    registry.openTabs.push({
      tabId: "tab-A",
      sessionId: session.sessionId,
      sessionPath: session.sessionFile,
      name: "Session 1",
    });
    registry.registerNewTab = vi.fn((next: any) => {
      registry.sessionRegistry.set(next.sessionId, {
        sessionId: next.sessionId,
        tabId: `tab-${next.sessionId}`,
        session: next,
        uiCache: createSessionExtUiCache(),
        unsubscribe: vi.fn(),
        uiContext: { dispose: vi.fn(), dismissOverlaysOn: vi.fn() },
        pendingToolCallIds: new Set<string>(),
      });
      registry.openTabs.push({
        tabId: `tab-${next.sessionId}`,
        sessionId: next.sessionId,
        sessionPath: "",
        name: "Session 2",
      });
      registry._activeSessionId = next.sessionId;
    });
    registry.pushTabs = vi.fn();
    provider.createMainSession = vi.fn(async (options: any) => {
      const file = options.sessionManager.getSessionFile();
      return {
        session: {
          sessionId: "session-B",
          sessionFile: file,
          sessionManager: options.sessionManager,
          createReplacedSessionContext: () => ({
            marker: "replaced-context",
            sessionManager: { getSessionFile: () => file },
          }),
        },
      };
    });
    for (const name of [
      "pushState",
      "pushMessages",
      "pushSystemPrompt",
      "clearExtensionUiState",
      "replayExtensionUiState",
      "syncSurfaceTitles",
    ]) {
      provider[name] = vi.fn();
    }
    provider.projectSelector.restoreProjectFromState = vi.fn();
    const editor: any = {
      id: "editor-1",
      kind: "editor",
      sessionId: session.sessionId,
      host: { reveal: vi.fn(), close: vi.fn(), webview: { postMessage: vi.fn() } },
      subscriptions: [],
      initSeen: false,
    };
    provider.surfaces.set(editor.id, editor);
    provider.editorSurfaceBySession.set(session.sessionId, editor.id);
    const browser: any = {
      id: "browser-1",
      kind: "browser",
      sessionId: session.sessionId,
      host: { showTab: vi.fn(), setTitle: vi.fn(), close: vi.fn() },
      subscriptions: [],
      initSeen: false,
    };
    provider.surfaces.set(browser.id, browser);
    provider.indexBrowserSurface(browser);
    const order: string[] = [];
    const owner = {
      close: vi.fn(async (reason: string, target?: string) => {
        order.push("close started");
        await new Promise((resolve) => setTimeout(resolve, 5));
        await runner.emit({
          type: "session_shutdown",
          reason,
          ...(target ? { targetSessionFile: target } : {}),
        });
        order.push("close finished");
      }),
    };
    provider.sessionOwners.set(session, owner);
    const entry = registry.sessionRegistry.get(session.sessionId);
    return { ...base, registry, editor, browser, owner, order, entry };
  }

  it("runs withSession only after the calling session is closed with reason new and gone from the registry and the tabs", async () => {
    const { provider, session, runner, registry, owner, order, entry } = replacementSetup();
    let atCallback: Record<string, unknown> = {};
    let received: any;

    const result = await provider.buildCommandContextActions(entry).newSession({
      withSession: async (ctx: any) => {
        order.push("withSession");
        received = ctx;
        atCallback = {
          callerInRegistry: registry.sessionRegistry.has(session.sessionId),
          callerHasTab: registry.tabs.some((tab: any) => tab.sessionId === session.sessionId),
          activeSessionId: registry.activeSessionId,
        };
      },
    });

    expect(result).toEqual({ cancelled: false });
    expect(order).toEqual(["close started", "close finished", "withSession"]);
    expect(atCallback).toEqual({
      callerInRegistry: false,
      callerHasTab: false,
      activeSessionId: "session-B",
    });
    const nextFile = provider.createMainSession.mock.calls[0][0].sessionManager.getSessionFile();
    expect(owner.close.mock.calls).toEqual([["new", nextFile]]);
    expect(runner.emit.mock.calls.map((call: any[]) => call[0])).toEqual([
      { type: "session_before_switch", reason: "new" },
      { type: "session_shutdown", reason: "new", targetSessionFile: nextFile },
    ]);
    expect(received.marker).toBe("replaced-context");
    expect(received.sessionManager.getSessionFile()).toBe(nextFile);
    expect(received.sessionManager.getSessionFile()).not.toBe(session.sessionFile);
  });

  it("moves the editor face and the browser face of the calling session to the new session before it closes the caller", async () => {
    const { provider, session, editor, browser, order, entry } = replacementSetup();

    await provider.buildCommandContextActions(entry).newSession({ withSession: async () => {} });

    expect(editor.sessionId).toBe("session-B");
    expect(provider.editorSurfaceBySession.get("session-B")).toBe("editor-1");
    expect(provider.editorSurfaceBySession.has(session.sessionId)).toBe(false);
    expect(provider.surfaces.has("editor-1")).toBe(true);
    expect(editor.host.close).not.toHaveBeenCalled();
    expect(browser.sessionId).toBe("session-B");
    expect(provider.browserSurfacesBySession.get("session-B")).toEqual(new Set(["browser-1"]));
    expect(provider.browserSurfacesBySession.has(session.sessionId)).toBe(false);
    expect(browser.host.close).not.toHaveBeenCalled();
    expect(provider.pushState).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-B" },
      "session-B",
    );
    expect(order[0]).toBe("close started");
  });

  it("without withSession leaves the calling tab open and closes nothing", async () => {
    const { provider, session, registry, owner, editor, entry } = replacementSetup();

    const result = await provider.buildCommandContextActions(entry).newSession({});

    expect(result).toEqual({ cancelled: false });
    expect(owner.close).not.toHaveBeenCalled();
    expect(registry.sessionRegistry.has(session.sessionId)).toBe(true);
    expect(registry.tabs.map((tab: any) => tab.sessionId)).toEqual([
      session.sessionId,
      "session-B",
    ]);
    expect(editor.sessionId).toBe(session.sessionId);
  });

  it("does not call withSession and keeps the calling session when an extension cancels the switch", async () => {
    const { provider, session, registry, owner, entry } = replacementSetup("cancel");
    const withSession = vi.fn(async () => {});

    const result = await provider.buildCommandContextActions(entry).newSession({ withSession });

    expect(result).toEqual({ cancelled: true });
    expect(withSession).not.toHaveBeenCalled();
    expect(owner.close).not.toHaveBeenCalled();
    expect(registry.sessionRegistry.has(session.sessionId)).toBe(true);
  });

  it("rejects the newSession call when withSession throws, after the calling session closed", async () => {
    const { provider, order, entry } = replacementSetup();

    await expect(
      provider.buildCommandContextActions(entry).newSession({
        withSession: async () => {
          throw new Error("callback failed");
        },
      }),
    ).rejects.toThrow("callback failed");

    expect(order).toEqual(["close started", "close finished"]);
  });

  it("calls withSession without a warning when the host closes the calling session", async () => {
    const { provider, entry } = replacementSetup();
    const withSession = vi.fn(async () => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const result = await provider.buildCommandContextActions(entry).newSession({ withSession });

      expect(result).toEqual({ cancelled: false });
      expect(withSession).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.filter((call) => String(call[0]).includes("withSession"))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  function keepCallerRegistered(
    base: ReturnType<typeof replacementSetup>,
    activeAfter: "next" | "caller",
  ) {
    const { provider, session, registry } = base;
    provider.placeNewSession = vi.fn((next: any) => {
      registry.sessionRegistry.set(next.sessionId, {
        sessionId: next.sessionId,
        tabId: "tab-A",
        session: next,
        uiCache: createSessionExtUiCache(),
        unsubscribe: vi.fn(),
        uiContext: { dispose: vi.fn(), dismissOverlaysOn: vi.fn() },
        pendingToolCallIds: new Set<string>(),
      });
      const callerTab = registry.openTabs.find((tab: any) => tab.sessionId === session.sessionId);
      callerTab.sessionId = next.sessionId;
      callerTab.sessionPath = "";
      registry._activeSessionId = activeAfter === "next" ? next.sessionId : session.sessionId;
    });
  }

  it("closes the calling session through its entry, with reason new, before withSession when the host keeps it registered", async () => {
    const base = replacementSetup();
    const { provider, session, registry, owner, runner, order, entry } = base;
    keepCallerRegistered(base, "next");
    const closeTab = vi.spyOn(registry, "closeReplacedTab");
    const closeEntry = vi.spyOn(registry, "closeReplacedEntry");
    let atCallback: Record<string, unknown> = {};
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const result = await provider.buildCommandContextActions(entry).newSession({
        withSession: async () => {
          order.push("withSession");
          atCallback = {
            callerInRegistry: registry.sessionRegistry.has(session.sessionId),
            tabs: registry.tabs.map((tab: any) => tab.sessionId),
            activeSessionId: registry.activeSessionId,
          };
        },
      });

      expect(result).toEqual({ cancelled: false });
      expect(order).toEqual(["close started", "close finished", "withSession"]);
      expect(atCallback).toEqual({
        callerInRegistry: false,
        tabs: ["session-B"],
        activeSessionId: "session-B",
      });
      const nextFile = provider.createMainSession.mock.calls[0][0].sessionManager.getSessionFile();
      expect(owner.close.mock.calls).toEqual([["new", nextFile]]);
      expect(runner.emit.mock.calls.map((call: any[]) => call[0])).toEqual([
        { type: "session_before_switch", reason: "new" },
        { type: "session_shutdown", reason: "new", targetSessionFile: nextFile },
      ]);
      expect(closeTab).toHaveBeenCalledTimes(1);
      expect(closeEntry.mock.calls).toEqual([[session.sessionId, nextFile]]);
      expect(warn.mock.calls.filter((call) => String(call[0]).includes("withSession"))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("closes the calling session through its tab, not its entry, when the host keeps its tab", async () => {
    const { provider, session, registry, owner, order, entry } = replacementSetup();
    const closeTab = vi.spyOn(registry, "closeReplacedTab");
    const closeEntry = vi.spyOn(registry, "closeReplacedEntry");

    await provider.buildCommandContextActions(entry).newSession({
      withSession: async () => {
        order.push("withSession");
      },
    });

    const nextFile = provider.createMainSession.mock.calls[0][0].sessionManager.getSessionFile();
    expect(closeTab.mock.calls).toEqual([[session.sessionId, nextFile]]);
    expect(closeEntry).not.toHaveBeenCalled();
    expect(owner.close.mock.calls).toEqual([["new", nextFile]]);
    expect(order).toEqual(["close started", "close finished", "withSession"]);
  });

  it("does not call withSession and warns when the calling session is still registered after the close", async () => {
    const base = replacementSetup();
    const { provider, session, registry, owner, runner, entry } = base;
    keepCallerRegistered(base, "caller");
    const withSession = vi.fn(async () => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const result = await provider.buildCommandContextActions(entry).newSession({ withSession });

      expect(result).toEqual({ cancelled: false });
      expect(withSession).not.toHaveBeenCalled();
      expect(owner.close).not.toHaveBeenCalled();
      expect(runner.emit.mock.calls.map((call: any[]) => call[0].type)).toEqual([
        "session_before_switch",
      ]);
      expect(registry.sessionRegistry.has(session.sessionId)).toBe(true);
      const warned = warn.mock.calls.filter((call) => String(call[0]).includes("withSession"));
      expect(warned).toHaveLength(1);
      expect(String(warned[0]?.[0])).toContain("[pi-studio]");
    } finally {
      warn.mockRestore();
    }
  });

  it("without withSession leaves the calling session registered and closes nothing, when the host keeps it registered", async () => {
    const base = replacementSetup();
    const { provider, session, registry, owner, entry } = base;
    keepCallerRegistered(base, "next");
    const closeEntry = vi.spyOn(registry, "closeReplacedEntry");

    const result = await provider.buildCommandContextActions(entry).newSession({});

    expect(result).toEqual({ cancelled: false });
    expect(closeEntry).not.toHaveBeenCalled();
    expect(owner.close).not.toHaveBeenCalled();
    expect(registry.sessionRegistry.has(session.sessionId)).toBe(true);
  });

  it("puts the edited prompt of /handoff from an editor face in the input of a face that shows the new session", async () => {
    const { provider, session, browser, entry } = replacementSetup();
    browser.host.post = vi.fn();
    const actualUi = await vi.importActual<typeof import("./extension-ui-context.ts")>(
      "./extension-ui-context.ts",
    );
    const uiFor = (sessionId: string): any => {
      vs.uiBridges.length = 0;
      provider.buildSessionUiContext(sessionId, createSessionExtUiCache());
      return actualUi.createExtensionUIContext(vs.uiBridges[0]);
    };
    const createWithReplacedContext = provider.createMainSession;
    provider.createMainSession = vi.fn(async (options: any) => {
      const created = await createWithReplacedContext(options);
      created.session.createReplacedSessionContext = () => ({ ui: uiFor("session-B") });
      return created;
    });
    provider.lastActiveSurfaceId = "editor-1";
    const injected: Array<{ surfaceId: string; shows: string | undefined; text: string }> = [];
    const postToHost = provider.postToHost.bind(provider);
    provider.postToHost = (surface: any, event: any) => {
      if (event.kind === "inject_text") {
        injected.push({
          surfaceId: surface.id,
          shows: provider.displayedSessionId(surface),
          text: event.text,
        });
      }
      postToHost(surface, event);
    };
    let handler: ((args: string, ctx: any) => Promise<void>) | undefined;
    handoffExtension({
      registerCommand: (_name: string, definition: any) => {
        handler = definition.handler;
      },
    } as any);
    const ctx = {
      hasUI: true,
      model: { provider: "faux", id: "model-a" },
      modelRegistry: { complete: vi.fn() },
      sessionManager: {
        getBranch: () => [
          { type: "message", message: { role: "user", content: "hello", timestamp: 1 } },
        ],
        getSessionFile: () => session.sessionFile,
        getSessionName: () => "parent",
        getSessionId: () => session.sessionId,
        getLeafId: () => "leaf-1",
      },
      ui: {
        ...uiFor(session.sessionId),
        custom: async () => "GENERATED-PROMPT",
        editor: async () => "EDITED-PROMPT",
      },
      newSession: provider.buildCommandContextActions(entry).newSession,
    };

    await runWithOrigin({ surfaceId: "editor-1", sessionId: session.sessionId }, () =>
      handler!("goal", ctx),
    );

    expect(injected.map((delivery) => delivery.text)).toEqual(["EDITED-PROMPT"]);
    expect(injected[0]!.shows).toBe("session-B");
  });

  function handoffRun(base: ReturnType<typeof replacementSetup>) {
    const { provider, session, browser, entry } = base;
    browser.host.post = vi.fn();
    const realUi = vi.importActual<typeof import("./extension-ui-context.ts")>(
      "./extension-ui-context.ts",
    );
    const uiFor = async (sessionId: string): Promise<any> => {
      vs.uiBridges.length = 0;
      provider.buildSessionUiContext(sessionId, createSessionExtUiCache());
      const bridge = vs.uiBridges[0];
      return (await realUi).createExtensionUIContext(bridge);
    };
    const createWithReplacedContext = provider.createMainSession;
    provider.createMainSession = vi.fn(async (options: any) => {
      const created = await createWithReplacedContext(options);
      const ui = await uiFor("session-B");
      created.session.createReplacedSessionContext = () => ({ ui });
      return created;
    });
    const injected: Array<{ surfaceId: string; shows: string | undefined; text: string }> = [];
    const postToHost = provider.postToHost.bind(provider);
    provider.postToHost = (surface: any, event: any) => {
      if (event.kind === "inject_text") {
        injected.push({
          surfaceId: surface.id,
          shows: provider.displayedSessionId(surface),
          text: event.text,
        });
      }
      postToHost(surface, event);
    };
    let handler: ((args: string, ctx: any) => Promise<void>) | undefined;
    handoffExtension({
      registerCommand: (_name: string, definition: any) => {
        handler = definition.handler;
      },
    } as any);
    const run = async (origin: { surfaceId: string; fromBrowser?: boolean }) => {
      const ctx = {
        hasUI: true,
        model: { provider: "faux", id: "model-a" },
        modelRegistry: { complete: vi.fn() },
        sessionManager: {
          getBranch: () => [
            { type: "message", message: { role: "user", content: "hello", timestamp: 1 } },
          ],
          getSessionFile: () => session.sessionFile,
          getSessionName: () => "parent",
          getSessionId: () => session.sessionId,
          getLeafId: () => "leaf-1",
        },
        ui: {
          ...(await uiFor(session.sessionId)),
          custom: async () => "GENERATED-PROMPT",
          editor: async () => "EDITED-PROMPT",
        },
        newSession: provider.buildCommandContextActions(entry).newSession,
      };
      await runWithOrigin({ ...origin, sessionId: session.sessionId }, () => handler!("goal", ctx));
    };
    return { injected, run };
  }

  it("puts the edited prompt of /handoff from the sidebar in the sidebar, not in the last focused editor face that moved with it, and closes the calling tab with reason new", async () => {
    const base = replacementSetup();
    const { provider, session, registry, owner } = base;
    const { injected, run } = handoffRun(base);
    provider.lastActiveSurfaceId = "editor-1";

    await run({ surfaceId: SIDEBAR });

    expect(injected).toEqual([{ surfaceId: SIDEBAR, shows: "session-B", text: "EDITED-PROMPT" }]);
    expect(registry.tabs.map((tab: any) => tab.sessionId)).toEqual(["session-B"]);
    expect(registry.sessionRegistry.has(session.sessionId)).toBe(false);
    const nextFile = provider.createMainSession.mock.calls[0][0].sessionManager.getSessionFile();
    expect(owner.close.mock.calls).toEqual([["new", nextFile]]);
  });

  it("puts the edited prompt of /handoff from a browser page in that page, not in the last focused sidebar that shows the new session too", async () => {
    const base = replacementSetup();
    const { provider, browser } = base;
    const { injected, run } = handoffRun(base);
    provider.lastActiveSurfaceId = SIDEBAR;

    await run({ surfaceId: browser.id, fromBrowser: true });

    expect(injected).toEqual([
      { surfaceId: browser.id, shows: "session-B", text: "EDITED-PROMPT" },
    ]);
  });

  it("sends no settled snapshot for the calling session once a withSession switch closed it inside its own prompt", async () => {
    const settledAfterSwitch = async (withSession: boolean) => {
      const base = replacementSetup();
      const { provider, session, entry } = base;
      let callsBeforeSettle = 0;
      session.prompt = async () => {
        await provider
          .buildCommandContextActions(entry)
          .newSession(withSession ? { withSession: async () => {} } : {});
        callsBeforeSettle = provider.pushState.mock.calls.length;
      };
      await provider.promptTracked(session, "/switch");

      return {
        settledSnapshots: provider.pushState.mock.calls
          .slice(callsBeforeSettle)
          .filter((call: any[]) => call[1] === session.sessionId),
        callerRegistered: base.registry.sessionRegistry.has(session.sessionId),
      };
    };

    const closed = await settledAfterSwitch(true);
    const kept = await settledAfterSwitch(false);

    expect(closed).toEqual({ settledSnapshots: [], callerRegistered: false });
    expect(kept.callerRegistered).toBe(true);
    expect(kept.settledSnapshots).toEqual([
      [{ to: "sessionIfShown", sessionId: "session-A" }, "session-A"],
    ]);
  });
});

describe("/remove in the VS Code extension closes the session's tab", () => {
  const IDS = ["session-A", "session-B", "session-C"] as const;

  function tabsSetup(active: (typeof IDS)[number] = "session-B") {
    const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
    const registry = provider.sessionTabRegistry;
    const order: string[] = [];
    const owners = new Map<string, { close: ReturnType<typeof vi.fn> }>();
    for (const id of IDS) {
      const session: any = { sessionId: id, isStreaming: false };
      registry.sessionRegistry.set(id, {
        sessionId: id,
        tabId: `tab-${id}`,
        session,
        uiCache: createSessionExtUiCache(),
        unsubscribe: vi.fn(),
        uiContext: { dispose: vi.fn(), dismissOverlaysOn: vi.fn() },
        pendingToolCallIds: new Set<string>(),
      });
      registry.openTabs.push({ tabId: `tab-${id}`, sessionId: id, sessionPath: "", name: id });
      const owner = {
        close: vi.fn(async (reason: string) => {
          order.push(`close ${id} ${reason}`);
        }),
      };
      owners.set(id, owner);
      provider.sessionOwners.set(session, owner);
    }
    registry._activeSessionId = active;
    provider.surfaces.set(SIDEBAR, {
      id: SIDEBAR,
      kind: "sidebar",
      host: { webview: { postMessage: vi.fn() } },
      subscriptions: [],
      initSeen: false,
    });
    provider.sidebarSurfaceId = SIDEBAR;
    provider.postEvent = vi.fn();
    provider.servicesConfig = {};
    provider.sessionCwd = cwd;
    for (const name of [
      "pushState",
      "pushMessages",
      "pushSystemPrompt",
      "pushCommandList",
      "clearExtensionUiState",
      "replayExtensionUiState",
      "syncSurfaceTitles",
    ]) {
      provider[name] = vi.fn();
    }
    provider.projectSelector.restoreProjectFromState = vi.fn();
    provider.newSession = vi.fn(async () => {});
    const leave = provider.removeLeave();
    const ctxOf = (id: string) => ({ sessionManager: { getSessionId: () => id } }) as any;
    return { provider, registry, order, owners, leave, ctxOf };
  }

  function holdClose(owner: { close: ReturnType<typeof vi.fn> }, order: string[]) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    owner.close.mockImplementationOnce(async (reason: string) => {
      order.push(`close started ${reason}`);
      await gate;
      order.push("close finished");
    });
    return release;
  }

  const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

  it("is supplied by the VS Code provider and not by the shared core", () => {
    const { provider } = tabsSetup();

    expect(provider.removeLeave()).toBeTypeOf("function");
    expect((ChatCore.prototype as any).removeLeave.call(provider)).toBeUndefined();
  });

  it("closes the active tab, lands on the tab to its right, and runs the deletion only after the close has finished", async () => {
    const { registry, order, owners, leave, ctxOf } = tabsSetup("session-B");
    const release = holdClose(owners.get("session-B")!, order);
    const afterLeave = vi.fn(async () => {
      order.push("afterLeave");
    });

    const leaving = leave(ctxOf("session-B"), afterLeave);
    await tick();

    expect(afterLeave).not.toHaveBeenCalled();
    expect(registry.tabs.map((tab: any) => tab.sessionId)).toEqual(["session-A", "session-C"]);
    expect(registry.activeSessionId).toBe("session-C");

    release();
    await expect(leaving).resolves.toEqual({ cancelled: false });
    expect(order).toEqual(["close started quit", "close finished", "afterLeave"]);
    expect(owners.get("session-B")!.close.mock.calls).toEqual([["quit", undefined]]);
  });

  it("hands afterLeave a notify that shows VS Code notifications by type, even for a command from a browser page", async () => {
    const { provider, leave, ctxOf } = tabsSetup("session-A");
    const page: any = {
      id: "browser-A",
      kind: "browser",
      sessionId: "session-A",
      host: { showTab: vi.fn(), setTitle: vi.fn(), close: vi.fn() },
      subscriptions: [],
      initSeen: false,
    };
    provider.surfaces.set(page.id, page);
    provider.indexBrowserSurface(page);
    const origin = { surfaceId: "browser-A", sessionId: "session-A", fromBrowser: true };
    const notices = () =>
      provider.postEvent.mock.calls.filter((call: any[]) => call[1]?.kind === "notice");

    runWithOrigin(origin, () => platform().ui.notify("info", "to the page"));
    expect(notices()).toHaveLength(1);
    expect(vs.info).not.toHaveBeenCalled();

    await runWithOrigin(origin, () =>
      leave(ctxOf("session-B"), async (notify: any) => {
        notify("deleted", "info");
        notify("careful", "warning");
        notify("failed", "error");
      }),
    );

    expect(vs.info.mock.calls).toEqual([["deleted"]]);
    expect(vs.warning.mock.calls).toEqual([["careful"]]);
    expect(vs.error.mock.calls).toEqual([["failed"]]);
    expect(notices()).toHaveLength(1);
  });

  it("closes the session's editor face and closes its browser page with the tab-closed code", async () => {
    const { provider, leave, ctxOf } = tabsSetup("session-A");
    const panel = { dispose: vi.fn() };
    provider.surfaces.set("editor-B", {
      id: "editor-B",
      kind: "editor",
      sessionId: "session-B",
      panel,
      panelActive: false,
      host: { reveal: vi.fn(), close: vi.fn(), webview: { postMessage: vi.fn() } },
      subscriptions: [],
      initSeen: false,
    });
    provider.editorSurfaceBySession.set("session-B", "editor-B");
    const page: any = {
      id: "browser-B",
      kind: "browser",
      sessionId: "session-B",
      host: { showTab: vi.fn(), setTitle: vi.fn(), close: vi.fn() },
      subscriptions: [],
      initSeen: false,
    };
    provider.surfaces.set(page.id, page);
    provider.indexBrowserSurface(page);

    await leave(ctxOf("session-B"), async () => {});

    expect(provider.surfaces.has("editor-B")).toBe(false);
    expect(panel.dispose).toHaveBeenCalledTimes(1);
    expect(provider.surfaces.has("browser-B")).toBe(false);
    expect(page.host.close).toHaveBeenCalledWith(4003, "This chat was closed in VS Code.");
  });

  it("waits for the close and runs the deletion once when the only face is the session's editor face and closing it closes every session", async () => {
    const { provider, order, owners, leave, ctxOf } = tabsSetup("session-A");
    provider.surfaces.delete(SIDEBAR);
    provider.sidebarSurfaceId = undefined;
    const panel = { dispose: vi.fn() };
    provider.surfaces.set("editor-B", {
      id: "editor-B",
      kind: "editor",
      sessionId: "session-B",
      panel,
      panelActive: false,
      host: { reveal: vi.fn(), close: vi.fn(), webview: { postMessage: vi.fn() } },
      subscriptions: [],
      initSeen: false,
    });
    provider.editorSurfaceBySession.set("session-B", "editor-B");
    const release = holdClose(owners.get("session-B")!, order);
    const afterLeave = vi.fn(async () => {
      order.push("afterLeave");
    });

    const leaving = leave(ctxOf("session-B"), afterLeave);
    await tick();

    expect(provider.surfaces.size).toBe(0);
    expect(panel.dispose).toHaveBeenCalledTimes(1);
    for (const id of ["session-A", "session-C"]) {
      expect(owners.get(id)!.close.mock.calls).toEqual([["quit", undefined]]);
    }
    expect(afterLeave).not.toHaveBeenCalled();

    release();
    await expect(leaving).resolves.toEqual({ cancelled: false });
    expect(afterLeave).toHaveBeenCalledTimes(1);
    expect(owners.get("session-B")!.close.mock.calls).toEqual([["quit", undefined]]);
    expect(order.indexOf("close finished")).toBeLessThan(order.indexOf("afterLeave"));
  });

  it("keeps the active tab when the session's tab is in the background", async () => {
    const { registry, leave, ctxOf } = tabsSetup("session-A");
    const afterLeave = vi.fn(async () => {});

    await expect(leave(ctxOf("session-B"), afterLeave)).resolves.toEqual({ cancelled: false });

    expect(registry.activeSessionId).toBe("session-A");
    expect(registry.tabs.map((tab: any) => tab.sessionId)).toEqual(["session-A", "session-C"]);
    expect(afterLeave).toHaveBeenCalledTimes(1);
  });

  it("reports cancelled and does not run the deletion for a session with no tab", async () => {
    const { registry, owners, leave, ctxOf } = tabsSetup("session-B");
    const afterLeave = vi.fn(async () => {});

    await expect(leave(ctxOf("session-X"), afterLeave)).resolves.toEqual({ cancelled: true });

    expect(afterLeave).not.toHaveBeenCalled();
    expect(registry.tabs).toHaveLength(3);
    for (const owner of owners.values()) expect(owner.close).not.toHaveBeenCalled();
  });

  it("wires the hook into the /remove command of the main extension factories, which otherwise switch with ctx.newSession", async () => {
    vs.config.set("remove.enabled", true);
    const sessionFile = join(sessionDir, "remove-me.jsonl");
    writeFileSync(
      sessionFile,
      `${JSON.stringify({ type: "session", version: 3, id: "session-B", timestamp: "2026-01-01T00:00:00.000Z", cwd })}\n`,
    );
    const runCommand = async (provider: any) => {
      vs.removeFactories.length = 0;
      provider.buildMainExtensionFactories(undefined, {});
      const factory = vs.removeFactories.at(-1);
      const commands = new Map<string, any>();
      await factory({
        on: () => {},
        registerCommand: (name: string, o: unknown) => commands.set(name, o),
      });
      const ctx = {
        hasUI: true,
        isIdle: () => true,
        hasPendingMessages: () => false,
        sessionManager: {
          getSessionFile: () => sessionFile,
          getSessionName: () => "B",
          getEntries: () => [],
          getSessionId: () => "session-B",
        },
        ui: { confirm: vi.fn(async () => true), notify: vi.fn() },
        newSession: vi.fn(async () => ({ cancelled: true })),
      };
      await commands.get("remove").handler("", ctx);
      return ctx;
    };

    const closing = tabsSetup("session-B");
    const ctx = await runCommand(closing.provider);

    expect(ctx.newSession).not.toHaveBeenCalled();
    expect(closing.registry.tabs.map((tab: any) => tab.sessionId)).toEqual([
      "session-A",
      "session-C",
    ]);
    expect(closing.owners.get("session-B")!.close).toHaveBeenCalledTimes(1);
    expect(existsSync(sessionFile)).toBe(false);

    writeFileSync(
      sessionFile,
      `${JSON.stringify({ type: "session", version: 3, id: "session-B", timestamp: "2026-01-01T00:00:00.000Z", cwd })}\n`,
    );
    const switching = tabsSetup("session-B");
    switching.provider.removeLeave = () => undefined;
    const defaultCtx = await runCommand(switching.provider);

    expect(defaultCtx.newSession).toHaveBeenCalledTimes(1);
    expect(switching.registry.tabs).toHaveLength(3);
    expect(existsSync(sessionFile)).toBe(true);
  });

  it("runs the deletion after the close and warns in VS Code when the switch to the next tab fails", async () => {
    const { registry, order, owners, leave, ctxOf } = tabsSetup("session-B");
    const release = holdClose(owners.get("session-B")!, order);
    vi.spyOn(registry, "handleTabSwitch").mockRejectedValue(new Error("no next tab"));
    const afterLeave = vi.fn(async (notify: any) => {
      order.push("afterLeave");
      notify("deleted", "info");
    });

    const leaving = leave(ctxOf("session-B"), afterLeave);
    await tick();
    expect(afterLeave).not.toHaveBeenCalled();
    release();

    await expect(leaving).resolves.toEqual({ cancelled: false });
    expect(order).toEqual(["close started quit", "close finished", "afterLeave"]);
    expect(vs.warning.mock.calls).toEqual([
      ["pi-studio: The session was closed, but switching to the next tab failed: no next tab"],
    ]);
    expect(vs.info.mock.calls).toEqual([["deleted"]]);
  });

  it("does not warn when the switch to the next tab succeeds", async () => {
    const { leave, ctxOf } = tabsSetup("session-B");

    await leave(ctxOf("session-B"), async () => {});

    expect(vs.warning).not.toHaveBeenCalled();
  });
});

describe("/resume from the picker", () => {
  const TARGET = "/sessions/target.jsonl";

  it("fires session_before_switch with reason resume and the target file, and stops when cancelled", async () => {
    const { provider, runner } = setup("cancel");
    const open = vi.fn(async () => undefined);
    provider.sessionTabRegistry.openSessionFromPath = open;

    await provider.handlePickerSelect("resume", TARGET, SIDEBAR);

    expect(runner.emit).toHaveBeenCalledWith({
      type: "session_before_switch",
      reason: "resume",
      targetSessionFile: TARGET,
    });
    expect(open).not.toHaveBeenCalled();
  });

  it("opens the session with a session_start event of reason resume that names the previous file", async () => {
    const { provider, session } = setup("allow");
    const open = vi.fn(async () => undefined);
    provider.sessionTabRegistry.openSessionFromPath = open;

    await provider.handlePickerSelect("resume", TARGET, SIDEBAR);

    expect(open).toHaveBeenCalledWith(TARGET, {
      type: "session_start",
      reason: "resume",
      previousSessionFile: session.sessionFile,
    });
  });

  it("does not fire when the session is already open in a tab", async () => {
    const { provider, runner } = setup("cancel");
    provider.sessionTabRegistry.openTabs.push({
      tabId: "tab-T",
      sessionId: "session-T",
      sessionPath: TARGET,
      name: "T",
    });
    const switchTab = vi.fn(async () => {});
    provider.sessionTabRegistry.handleTabSwitch = switchTab;

    await provider.handlePickerSelect("resume", TARGET, SIDEBAR);

    expect(runner.emit).not.toHaveBeenCalled();
    expect(switchTab).toHaveBeenCalledWith("session-T", TARGET);
  });

  it("does not fire for a click on a tab", async () => {
    const { provider, runner } = setup("cancel");

    await provider.commandRoutes.tab_switch({
      kind: "tab_switch",
      sessionId: "session-A",
      sessionPath: "",
      origin: SIDEBAR,
    });

    expect(runner.emit).not.toHaveBeenCalled();
  });
});

describe("/fork", () => {
  it("fires session_before_fork with the entry and position before, and creates no session file when cancelled", async () => {
    const { provider, session, runner, created } = setup("cancel");
    const before = readdirSync(sessionDir).length;
    const secondUser = session.getUserMessagesForForking()[1];

    await provider.handleForkFrom(secondUser.entryId, session, SIDEBAR);

    expect(runner.emit).toHaveBeenCalledWith({
      type: "session_before_fork",
      entryId: secondUser.entryId,
      position: "before",
    });
    expect(created).toHaveLength(0);
    expect(readdirSync(sessionDir)).toHaveLength(before);
  });

  it("forks when no handler cancels, with a session_start event of reason fork", async () => {
    const { provider, session, runner, created } = setup("allow");
    const secondUser = session.getUserMessagesForForking()[1];

    await provider.handleForkFrom(secondUser.entryId, session, SIDEBAR);

    expect(runner.emit).toHaveBeenCalledTimes(1);
    expect(created).toHaveLength(1);
    expect(created[0].sessionStartEvent).toMatchObject({ type: "session_start", reason: "fork" });
  });

  it("forks at an assistant entry when the position is at, keeping the entry as the new leaf", async () => {
    const { provider, session, runner, created } = setup("allow");
    const assistant = session.sessionManager
      .getEntries()
      .find((entry: any) => entry.type === "message" && entry.message.role === "assistant");

    const forked = await provider.forkActiveSession(assistant.id, session, { position: "at" });

    expect(forked).toBeDefined();
    expect(runner.emit).toHaveBeenCalledWith({
      type: "session_before_fork",
      entryId: assistant.id,
      position: "at",
    });
    expect(created[0].sessionManager.getLeafId()).toBe(assistant.id);
  });

  it("still refuses an entry that is not a user message when the position is before", async () => {
    const { provider, session, runner, created } = setup("allow");
    const assistant = session.sessionManager
      .getEntries()
      .find((entry: any) => entry.type === "message" && entry.message.role === "assistant");

    const forked = await provider.forkActiveSession(assistant.id, session);

    expect(forked).toBeUndefined();
    expect(runner.emit).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
    expect(vs.warning).toHaveBeenCalledWith("Cannot fork from this entry.");
  });

  it("passes the position of ctx.fork() on to the fork and to the event", async () => {
    const { provider, session, runner, created } = setup("allow");
    const entry = provider.sessionTabRegistry.sessionRegistry.get(session.sessionId);
    const assistant = session.sessionManager
      .getEntries()
      .find((e: any) => e.type === "message" && e.message.role === "assistant");

    const result = await provider
      .buildCommandContextActions(entry)
      .fork(assistant.id, { position: "at" });

    expect(result).toEqual({ cancelled: false });
    expect(runner.emit).toHaveBeenCalledWith(expect.objectContaining({ position: "at" }));
    expect(created[0].sessionManager.getLeafId()).toBe(assistant.id);
  });

  it("reports the cancellation to an extension that calls ctx.fork()", async () => {
    const { provider, session } = setup("cancel");
    const entry = provider.sessionTabRegistry.sessionRegistry.get(session.sessionId);
    const secondUser = session.getUserMessagesForForking()[1];

    const result = await provider.buildCommandContextActions(entry).fork(secondUser.entryId);

    expect(result).toEqual({ cancelled: true });
  });
});

describe("/import", () => {
  function externalFile(name: string, header?: (line: any) => any): string {
    const dir = join(root, "elsewhere");
    mkdirSync(dir, { recursive: true });
    const source = persistedSession(dir, ["imported"]);
    const text = readFileSync(source.getSessionFile()!, "utf8");
    const path = join(dir, name);
    if (!header) {
      writeFileSync(path, text);
    } else {
      const lines = text.split("\n");
      lines[0] = JSON.stringify(header(JSON.parse(lines[0]!)));
      writeFileSync(path, lines.join("\n"));
    }
    return path;
  }

  function pick(path: string): void {
    vs.openDialog.mockResolvedValue([{ fsPath: path }]);
    vs.warning.mockResolvedValue("Import");
  }

  it("keeps an earlier import of the same file name and saves the new copy under a suffixed name", async () => {
    const { provider } = setup("allow");
    const input = externalFile("shared.jsonl");
    pick(input);

    await provider.importSession(SIDEBAR);
    const firstCopy = join(sessionDir, "shared.jsonl");
    writeFileSync(firstCopy, readFileSync(firstCopy, "utf8") + "// continued\n");
    await provider.importSession(SIDEBAR);

    expect(readFileSync(firstCopy, "utf8").endsWith("// continued\n")).toBe(true);
    expect(existsSync(join(sessionDir, "shared-1.jsonl"))).toBe(true);
    expect(readFileSync(join(sessionDir, "shared-1.jsonl"), "utf8")).not.toContain("continued");
  });

  it.each(["same folder", "different folder"])(
    "uses the current session file's folder when importing from the %s after resume",
    async (location) => {
      const { provider, session, created } = setup("allow");
      session.sessionManager = SessionManager.open(session.sessionFile, undefined, cwd);
      const defaultDir = session.sessionManager.getSessionDir();
      expect(defaultDir).not.toBe(sessionDir);
      const input =
        location === "same folder"
          ? persistedSession(sessionDir, ["local import"]).getSessionFile()!
          : externalFile("external.jsonl");
      const expected = join(sessionDir, basename(input));
      const before = readdirSync(sessionDir).sort();
      pick(input);

      await provider.importSession(SIDEBAR);

      expect(created).toHaveLength(1);
      expect(created[0].sessionManager.getSessionFile()).toBe(expected);
      expect(created[0].sessionManager.getSessionDir()).toBe(sessionDir);
      expect(readFileSync(expected, "utf8")).toBe(readFileSync(input, "utf8"));
      expect(existsSync(join(defaultDir, basename(input)))).toBe(false);
      if (location === "same folder") expect(readdirSync(sessionDir).sort()).toEqual(before);
    },
  );

  it("creates the session dir of the session being left when nothing was saved there yet, and saves the copy in it", async () => {
    const { provider, session, created } = setup("allow");
    const unsaved = join(root, "not-yet-created");
    session.sessionManager = SessionManager.create(cwd, unsaved);
    const input = externalFile("first.jsonl");
    pick(input);

    await provider.importSession(SIDEBAR);

    const copy = join(unsaved, "first.jsonl");
    expect(vs.error).not.toHaveBeenCalled();
    expect(readFileSync(copy, "utf8")).toBe(readFileSync(input, "utf8"));
    expect(created).toHaveLength(1);
    expect(created[0].sessionManager.getSessionFile()).toBe(copy);
  });

  it("fires session_before_switch with reason resume and the copy's path before copying, and leaves no copy when cancelled", async () => {
    const { provider, runner, created } = setup("cancel");
    pick(externalFile("cancelled.jsonl"));

    await provider.importSession(SIDEBAR);

    expect(runner.emit).toHaveBeenCalledWith({
      type: "session_before_switch",
      reason: "resume",
      targetSessionFile: join(sessionDir, "cancelled.jsonl"),
    });
    expect(existsSync(join(sessionDir, "cancelled.jsonl"))).toBe(false);
    expect(created).toHaveLength(0);
  });

  it("imports a typed path without the file dialog, taking a relative path from the session's cwd", async () => {
    const { provider, created } = setup("allow");
    externalFile("typed.jsonl");
    vs.warning.mockResolvedValue("Import");

    await provider.importSession(SIDEBAR, "../elsewhere/typed.jsonl");

    expect(vs.openDialog).not.toHaveBeenCalled();
    expect(existsSync(join(sessionDir, "typed.jsonl"))).toBe(true);
    expect(created).toHaveLength(1);
  });

  it("reports a typed path that does not exist and imports nothing", async () => {
    const { provider, created } = setup("allow");

    await provider.importSession(SIDEBAR, "nope.jsonl");

    expect(vs.error).toHaveBeenCalledWith(expect.stringContaining("file not found"));
    expect(vs.warning).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it("opens the copy with a session_start event of reason resume", async () => {
    const { provider, session, created } = setup("allow");
    pick(externalFile("event.jsonl"));

    await provider.importSession(SIDEBAR);

    expect(created).toHaveLength(1);
    expect(created[0].sessionStartEvent).toEqual({
      type: "session_start",
      reason: "resume",
      previousSessionFile: session.sessionFile,
    });
  });

  it("asks before replacing a working directory that no longer exists, and continues in the current one with the copy as it was", async () => {
    const { provider, created } = setup("allow");
    const gone = join(root, "gone");
    pick(externalFile("moved.jsonl", (header) => ({ ...header, cwd: gone })));
    vs.warning
      .mockResolvedValueOnce("Import")
      .mockResolvedValueOnce(`Continue in ${cwd} (asks again next time)`);

    await provider.importSession(SIDEBAR);

    expect(vs.warning.mock.calls[1]).toEqual([
      `Session cwd does not exist: ${gone}`,
      { modal: true },
      `Continue in ${cwd} (asks again next time)`,
      `Fork into ${cwd} (new session ID, original kept)`,
    ]);
    expect(created).toHaveLength(1);
    expect(created[0].sessionManager.getCwd()).toBe(cwd);
    const copy = join(sessionDir, "moved.jsonl");
    expect(created[0].sessionManager.getSessionFile()).toBe(copy);
    expect(JSON.parse(readFileSync(copy, "utf8").split("\n")[0]!).cwd).toBe(gone);
  });

  it("forks into the current working directory as a new session when asked to, keeping the original and dropping the copy", async () => {
    const { provider, created } = setup("allow");
    const source = externalFile("forked.jsonl", (header) => ({
      ...header,
      cwd: join(root, "gone"),
    }));
    const before = readFileSync(source, "utf8");
    const sourceId = JSON.parse(before.split("\n")[0]!).id;
    pick(source);
    vs.warning
      .mockResolvedValueOnce("Import")
      .mockResolvedValueOnce(`Fork into ${cwd} (new session ID, original kept)`);

    await provider.importSession(SIDEBAR);

    expect(created).toHaveLength(1);
    const forked: SessionManager = created[0].sessionManager;
    expect(forked.getSessionId()).not.toBe(sourceId);
    expect(forked.getCwd()).toBe(cwd);
    expect(readFileSync(source, "utf8")).toBe(before);
    expect(existsSync(join(sessionDir, "forked.jsonl"))).toBe(false);
    expect(dirname(forked.getSessionFile()!)).not.toBe(sessionDir);
    expect(forked.getEntries().map((entry) => entry.type)).toEqual(
      SessionManager.open(source)
        .getEntries()
        .map((entry) => entry.type),
    );
    expect((await SessionManager.list(cwd)).map((info) => info.id)).toContain(
      forked.getSessionId(),
    );
    expect(vs.info).toHaveBeenCalledWith(
      expect.stringContaining(`saved as ${basename(forked.getSessionFile()!)}`),
    );
  });

  it("does not copy a file that is already in the session dir when the paths differ only in case on Windows", async () => {
    const { provider, created } = setup("allow");
    const stored = persistedSession(sessionDir, ["stored"]).getSessionFile()!;
    const before = readdirSync(sessionDir).sort();
    pick(join(sessionDir.toUpperCase(), basename(stored)));

    await asWindows(() => provider.importSession(SIDEBAR));

    expect(readdirSync(sessionDir).sort()).toEqual(before);
    expect(created).toHaveLength(1);
    expect(created[0].sessionManager.getSessionFile()).toBe(stored);
  });

  it("keeps the recorded working directory when it exists, without asking", async () => {
    const { provider, created } = setup("allow");
    const recorded = join(root, "recorded");
    mkdirSync(recorded);
    pick(externalFile("kept.jsonl", (header) => ({ ...header, cwd: recorded })));

    await provider.importSession(SIDEBAR);

    expect(vs.warning).toHaveBeenCalledTimes(1);
    expect(created[0].sessionManager.getCwd()).toBe(recorded);
  });

  it("imports nothing and removes its copy when the working directory prompt is cancelled", async () => {
    const { provider, created } = setup("allow");
    pick(externalFile("declined.jsonl", (header) => ({ ...header, cwd: join(root, "gone") })));
    vs.warning.mockResolvedValueOnce("Import").mockResolvedValueOnce(undefined);

    await provider.importSession(SIDEBAR);

    expect(created).toHaveLength(0);
    expect(existsSync(join(sessionDir, "declined.jsonl"))).toBe(false);
    expect(vs.info).toHaveBeenCalledWith("Import cancelled");
  });
});

describe("ctx.switchSession to a session whose working directory no longer exists", () => {
  const CONTINUE = () => `Continue in ${cwd} (asks again next time)`;
  const FORK = () => `Fork into ${cwd} (new session ID, original kept)`;

  function target(recordedCwd: string): string {
    const dir = join(root, "elsewhere");
    mkdirSync(dir, { recursive: true });
    const text = readFileSync(persistedSession(dir, ["target"]).getSessionFile()!, "utf8");
    const lines = text.split("\n");
    lines[0] = JSON.stringify({ ...JSON.parse(lines[0]!), cwd: recordedCwd });
    const path = join(dir, "target.jsonl");
    writeFileSync(path, lines.join("\n"));
    return path;
  }

  function fixture() {
    const { provider } = setup("allow");
    const opened: any = { sessionId: "session-B", sessionManager: {} };
    const open = vi.fn(async (_path: string, _startEvent: unknown) => opened);
    provider.sessionTabRegistry.openSessionFromPath = open;
    provider.sessionTabRegistry.pushTabs = vi.fn();
    for (const name of [
      "pushState",
      "pushMessages",
      "pushSystemPrompt",
      "replayDialogsToNewFaces",
      "replayExtensionUiState",
      "clearExtensionUiState",
      "syncSurfaceTitles",
    ]) {
      vi.spyOn(provider, name).mockImplementation(() => {});
    }
    const entry = provider.sessionTabRegistry.sessionRegistry.get("session-A");
    const switchSession: (path: string) => Promise<{ cancelled: boolean }> =
      provider.buildCommandContextActions(entry).switchSession;
    return { provider, open, switchSession };
  }

  it("asks, and continues in the current working directory with the file as it was", async () => {
    const { provider, open, switchSession } = fixture();
    const gone = join(root, "gone");
    const path = target(gone);
    const before = readFileSync(path, "utf8");
    vs.warning.mockResolvedValueOnce(CONTINUE());

    const result = await switchSession(path);

    expect(vs.warning).toHaveBeenCalledWith(
      `Session cwd does not exist: ${gone}`,
      { modal: true },
      CONTINUE(),
      FORK(),
    );
    expect(result).toEqual({ cancelled: false });
    expect(open).toHaveBeenCalledWith(path, expect.objectContaining({ reason: "resume" }));
    expect(provider.sessionTabRegistry.registerNewTab).toHaveBeenCalledWith(expect.anything(), {
      sessionPath: path,
    });
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("forks into the current working directory and opens the fork, keeping the original", async () => {
    const { provider, open, switchSession } = fixture();
    const path = target(join(root, "gone"));
    const before = readFileSync(path, "utf8");
    vs.warning.mockResolvedValueOnce(FORK());

    const result = await switchSession(path);

    expect(result).toEqual({ cancelled: false });
    const forkPath: string = open.mock.calls[0]![0];
    expect(forkPath).not.toBe(path);
    const fork = SessionManager.open(forkPath);
    expect(fork.getCwd()).toBe(cwd);
    expect(fork.getSessionId()).not.toBe(SessionManager.open(path).getSessionId());
    expect(provider.sessionTabRegistry.registerNewTab).toHaveBeenCalledWith(expect.anything(), {
      sessionPath: forkPath,
    });
    expect((await SessionManager.list(cwd)).map((info) => info.id)).toContain(fork.getSessionId());
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("opens nothing and leaves no new file when cancelled", async () => {
    const { open, switchSession } = fixture();
    const path = target(join(root, "gone"));
    const before = readFileSync(path, "utf8");
    const listedBefore = (await SessionManager.list(cwd)).length;
    vs.warning.mockResolvedValueOnce(undefined);

    const result = await switchSession(path);

    expect(result).toEqual({ cancelled: true });
    expect(open).not.toHaveBeenCalled();
    expect(readFileSync(path, "utf8")).toBe(before);
    expect((await SessionManager.list(cwd)).length).toBe(listedBefore);
  });

  it("removes the fork when the session cannot be opened", async () => {
    const { open, switchSession } = fixture();
    const path = target(join(root, "gone"));
    open.mockResolvedValueOnce(undefined as never);
    vs.warning.mockResolvedValueOnce(FORK());

    const result = await switchSession(path);

    expect(result).toEqual({ cancelled: true });
    expect(existsSync(open.mock.calls[0]![0])).toBe(false);
    expect(existsSync(path)).toBe(true);
  });

  it("does not ask when the recorded working directory exists", async () => {
    const { open, switchSession } = fixture();
    const path = target(cwd);

    const result = await switchSession(path);

    expect(result).toEqual({ cancelled: false });
    expect(vs.warning).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(path, expect.anything());
  });

  it("does not ask for a file that does not exist", async () => {
    const { open, switchSession } = fixture();
    const path = join(root, "absent.jsonl");

    await switchSession(path);

    expect(vs.warning).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(path, expect.anything());
  });
});

describe("the dashboard resume", () => {
  const TARGET = "/sessions/dash.jsonl";

  it("fires session_before_switch on the active session and stops when cancelled; an open tab only gets focus", async () => {
    const access = vi.spyOn(fsPromises, "access").mockResolvedValue(undefined);
    onTestFinished(() => access.mockRestore());
    const { provider, runner } = setup("cancel");
    const open = vi.fn(async () => undefined);
    provider.sessionTabRegistry.openSessionFromPath = open;

    await provider.sessionDashboardController.resume(TARGET);

    expect(runner.emit).toHaveBeenCalledWith({
      type: "session_before_switch",
      reason: "resume",
      targetSessionFile: TARGET,
    });
    expect(open).not.toHaveBeenCalled();

    runner.emit.mockClear();
    provider.sessionTabRegistry.openTabs.push({
      tabId: "tab-T",
      sessionId: "session-T",
      sessionPath: TARGET,
      name: "T",
    });
    provider.sessionTabRegistry.handleTabSwitch = vi.fn(async () => {});
    provider.pushState = vi.fn();
    provider.pushMessages = vi.fn();
    provider.sessionTabRegistry.pushTabs = vi.fn();

    await provider.sessionDashboardController.resume(TARGET);

    expect(runner.emit).not.toHaveBeenCalled();
  });
});
