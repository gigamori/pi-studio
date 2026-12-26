import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createSessionExtUiCache } from "./ui-routing.ts";

const vs = vi.hoisted(() => ({
  clipboard: { writeText: vi.fn(async (_text: string) => {}) },
  info: vi.fn(),
  warn: vi.fn(),
  saveDialog: vi.fn(async (_options: unknown): Promise<any> => undefined),
  openDocument: vi.fn(async (options: { content: string }) => options),
  showDocument: vi.fn(async () => {}),
  openView: vi.fn(async (_title: string, _body: string) => {}),
}));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({}),
  createStubTheme: () => ({}),
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vs.warn,
    showInformationMessage: vs.info,
    showErrorMessage: vi.fn(),
    showSaveDialog: vs.saveDialog,
    showTextDocument: vs.showDocument,
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  env: { clipboard: vs.clipboard, openExternal: vi.fn() },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
    openTextDocument: vs.openDocument,
  },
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

const SIDEBAR = "sidebar-1";
const EDITOR = "editor-1";

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function fakeSession(id: string, userText: string, model: string): any {
  const entries = [
    {
      type: "message",
      id: `${id}-1`,
      message: { role: "user", content: userText },
    },
    {
      type: "message",
      id: `${id}-2`,
      message: {
        role: "assistant",
        content: [{ type: "text", text: `${userText} answer` }],
        provider: "faux",
        model,
        usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 0, cost: { total: 0.5 } },
      },
    },
  ];
  const session: any = {
    sessionId: id,
    sessionName: undefined,
    sessionFile: undefined,
    messages: entries.map((entry) => entry.message),
    model: { provider: "faux", id: model },
    thinkingLevel: "off",
    isStreaming: false,
    isCompacting: false,
    sessionManager: { getEntries: () => entries, getCwd: () => `/work/${id}` },
    resourceLoader: { getExtensions: () => ({ extensions: [], errors: [] }) },
    extensionRunner: undefined,
    compact: vi.fn(async () => ({ tokensBefore: 1000 })),
    exportToHtml: vi.fn(async (path: string) => path),
    exportToJsonl: vi.fn((path: string) => path),
    setSessionName: vi.fn((name: string) => {
      session.sessionName = name;
    }),
    getSessionStats: () => ({
      sessionId: id,
      userMessages: 1,
      assistantMessages: 1,
      toolCalls: 0,
      toolResults: 0,
      totalMessages: 2,
      tokens: { input: 1, output: 2, cacheRead: 3, total: 6 },
      cost: 0.5,
    }),
  };
  return session;
}

function setup() {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  const active = fakeSession("session-A", "alpha question", "model-a");
  const shown = fakeSession("session-B", "bravo question", "model-b");
  for (const session of [active, shown]) {
    provider.sessionTabRegistry.sessionRegistry.set(session.sessionId, {
      sessionId: session.sessionId,
      tabId: `tab-${session.sessionId}`,
      session,
      uiCache: createSessionExtUiCache(),
      pendingToolCallIds: new Set<string>(),
    });
  }
  provider.sessionTabRegistry._activeSessionId = active.sessionId;
  provider.surfaces.set(SIDEBAR, {
    id: SIDEBAR,
    kind: "sidebar",
    host: { webview: { postMessage: vi.fn() } },
    subscriptions: [],
    initSeen: false,
  });
  provider.sidebarSurfaceId = SIDEBAR;
  provider.surfaces.set(EDITOR, {
    id: EDITOR,
    kind: "editor",
    sessionId: shown.sessionId,
    panelActive: false,
    host: { webview: { postMessage: vi.fn() } },
    subscriptions: [],
    initSeen: false,
  });
  provider.editorSurfaceBySession.set(shown.sessionId, EDITOR);
  provider.openReadonlyView = vs.openView;
  const posted: Array<[any, any]> = [];
  provider.postEvent = (target: any, event: any) => posted.push([target, event]);
  const pushes: Array<{ what: string; target: any; sessionId: string | undefined }> = [];
  provider.pushState = (target: any, sessionId?: string) =>
    pushes.push({ what: "state", target, sessionId });
  provider.pushMessages = (target: any, sessionId?: string) =>
    pushes.push({ what: "messages", target, sessionId });
  return { provider, active, shown, posted, pushes };
}

let root: string;
let savedAgentDir: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pi-origin-test-"));
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  vs.clipboard.writeText.mockClear();
  vs.info.mockClear();
  vs.warn.mockClear();
  vs.saveDialog.mockReset();
  vs.openDocument.mockClear();
  vs.openView.mockClear();
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("a command acts on the session of the surface it came from", () => {
  it("compacts the session an editor surface shows and repaints that session", async () => {
    const { provider, active, shown, pushes } = setup();

    await provider.commandRoutes.compact({ kind: "compact", origin: EDITOR });

    expect(shown.compact).toHaveBeenCalledTimes(1);
    expect(active.compact).not.toHaveBeenCalled();
    const target = { to: "session", sessionId: shown.sessionId };
    expect(pushes).toEqual([
      { what: "messages", target, sessionId: shown.sessionId },
      { what: "state", target, sessionId: shown.sessionId },
    ]);
  });

  it("exports the session an editor surface shows", async () => {
    const { provider, active, shown } = setup();
    vs.saveDialog.mockResolvedValue({ fsPath: "/out/x.html" });

    await provider.commandRoutes.export_html({ kind: "export_html", origin: EDITOR });

    expect(shown.exportToHtml).toHaveBeenCalledWith("/out/x.html");
    expect(active.exportToHtml).not.toHaveBeenCalled();
  });

  it("offers HTML and JSONL in the save dialog and exports the kind the chosen name ends in", async () => {
    const { provider, shown } = setup();

    vs.saveDialog.mockResolvedValueOnce({ fsPath: "/out/s.jsonl" });
    await provider.exportSession(EDITOR);
    vs.saveDialog.mockResolvedValueOnce({ fsPath: "/out/s.html" });
    await provider.exportSession(EDITOR);
    vs.saveDialog.mockResolvedValueOnce({ fsPath: "/out/bare" });
    await provider.exportSession(EDITOR);
    vs.saveDialog.mockResolvedValueOnce(undefined);
    await provider.exportSession(EDITOR);

    const options = vs.saveDialog.mock.calls[0]![0] as { filters: Record<string, string[]> };
    expect(options.filters).toEqual({ HTML: ["html"], JSONL: ["jsonl"] });
    expect(shown.exportToJsonl.mock.calls).toEqual([["/out/s.jsonl"]]);
    expect(shown.exportToHtml.mock.calls).toEqual([["/out/s.html"], ["/out/bare.html"]]);
  });

  it("starts the save dialog in the cwd of the session being exported, not the first workspace folder", async () => {
    const { provider } = setup();
    vs.saveDialog.mockResolvedValue(undefined);

    await provider.exportSession(EDITOR);

    const options = vs.saveDialog.mock.calls[0]![0] as { defaultUri: { fsPath: string } };
    expect(options.defaultUri.fsPath).toBe("/work/session-B/pi-session-session.html");
  });

  it("exports JSONL to a typed .jsonl path, with an absolute path, and says where it wrote", async () => {
    const { provider, shown } = setup();

    await provider.exportSession(EDITOR, "out/s.jsonl");

    expect(vs.saveDialog).not.toHaveBeenCalled();
    expect(shown.exportToJsonl).toHaveBeenCalledWith(resolve("/work/session-B", "out/s.jsonl"));
    expect(shown.exportToHtml).not.toHaveBeenCalled();
    expect(vs.info).toHaveBeenCalledWith(
      `Session exported to ${resolve("/work/session-B", "out/s.jsonl")}`,
      "Open",
    );
  });

  it("exports to a typed path, taken from the cwd of the session an editor surface shows, without the save dialog", async () => {
    const { provider, active, shown } = setup();

    await provider.exportSession(EDITOR, "out/x.html");

    expect(vs.saveDialog).not.toHaveBeenCalled();
    expect(shown.exportToHtml).toHaveBeenCalledWith(resolve("/work/session-B", "out/x.html"));
    expect(active.exportToHtml).not.toHaveBeenCalled();
  });

  it("copies the transcript of the session an editor surface shows, for each scope", async () => {
    const { provider } = setup();

    await provider.handleCommand({ kind: "copy_messages", scope: "all", origin: EDITOR });
    await provider.handleCommand({ kind: "copy_messages", scope: "last", origin: EDITOR });

    const written = vs.clipboard.writeText.mock.calls.map((call) => call[0]);
    expect(written).toHaveLength(2);
    expect(written[0]).toContain("bravo question");
    expect(written[0]).not.toContain("alpha question");
    expect(written[1]).toContain("bravo question answer");
    expect(written[1]).not.toContain("alpha");
  });

  it("copies the transcript of the active session for the sidebar", async () => {
    const { provider } = setup();

    await provider.handleCommand({ kind: "copy_messages", scope: "all", origin: SIDEBAR });

    expect(vs.clipboard.writeText.mock.calls[0]![0]).toContain("alpha question");
  });

  it("owns the copy-turn picker by the session an editor surface shows and copies from that session", async () => {
    const { provider, shown } = setup();
    const select = vi.fn(async () => "0");
    provider.selectViaWebView = select;

    await provider.handleCommand({ kind: "copy_messages", scope: "turn", origin: EDITOR });

    const call = select.mock.calls[0] as unknown as unknown[];
    expect(call[4]).toBe(shown.sessionId);
    expect(vs.clipboard.writeText.mock.calls[0]![0]).toContain("bravo question");
  });

  it("names the session an editor surface shows, for the label and for the route", async () => {
    const { provider, active, shown } = setup();
    const input = vi.fn(async () => "from the dialog");
    provider.inputViaWebView = input;

    await provider.executeCommandByLabel("/name typed", EDITOR);
    await provider.commandRoutes.rename({ kind: "rename", origin: EDITOR });

    expect(shown.setSessionName.mock.calls).toEqual([["typed"], ["from the dialog"]]);
    expect(active.setSessionName).not.toHaveBeenCalled();
    const call = input.mock.calls[0] as unknown as unknown[];
    expect(call[5]).toBe(shown.sessionId);
  });

  it("shows the debug information of the session an editor surface shows", async () => {
    const { provider } = setup();

    await provider.commandRoutes.debug({ kind: "debug", origin: EDITOR });

    expect(vs.openView).toHaveBeenCalledTimes(1);
    const [title, content] = vs.openView.mock.calls[0]!;
    expect(title).toBe("Debug info");
    expect(content).toContain("Session ID: session-B");
    expect(content).not.toContain("session-A");
    expect(vs.openDocument).not.toHaveBeenCalled();
    expect(vs.showDocument).not.toHaveBeenCalled();
  });

  it("names the routed model in the debug information and not in the statistics", async () => {
    const { provider, active, shown, posted } = setup();
    shown.routedModel = { model: { provider: "faux", id: "physical-x" }, thinkingLevel: "low" };

    await provider.commandRoutes.debug({ kind: "debug", origin: EDITOR });
    await provider.commandRoutes.debug({ kind: "debug", origin: SIDEBAR });
    await provider.commandRoutes.stats({ kind: "stats", origin: EDITOR });

    const routedLines = vs.openView.mock.calls.map(([, content]) =>
      content.split("\n").filter((line) => line.startsWith("Routed:")),
    );
    expect(routedLines).toEqual([["Routed: faux/physical-x"], ["Routed: none"]]);
    expect(active.routedModel).toBeUndefined();
    expect(posted).toHaveLength(1);
    expect(posted[0]![1].body).not.toContain("Routed");
    expect(posted[0]![1].body).not.toContain("physical-x");
  });

  it("shows the statistics of the session an editor surface shows on that surface", async () => {
    const { provider, posted } = setup();

    await provider.commandRoutes.stats({ kind: "stats", origin: EDITOR });
    await provider.executeCommandByLabel("/session", EDITOR);

    expect(posted).toHaveLength(2);
    for (const [target, event] of posted) {
      expect(target).toEqual({ to: "surface", surfaceId: EDITOR });
      expect(event.body).toContain("ID: session-B");
      expect(event.body).toContain("faux/model-b");
    }
  });

  it("passes the origin to the manual checkpoint for the label form and for the route", async () => {
    const { provider } = setup();
    const manual = vi.fn(async () => {});
    provider.checkpointManager.handleManualCheckpoint = manual;

    await provider.executeCommandByLabel("/checkpoint before", EDITOR);
    await provider.commandRoutes.checkpoint_create({
      kind: "checkpoint_create",
      label: "again",
      origin: EDITOR,
    });

    expect(manual.mock.calls).toEqual([
      ["before", EDITOR],
      ["again", EDITOR],
    ]);
  });
});

function setupRealPushState() {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  const active = fakeSession("session-A", "alpha question", "model-a");
  const shown = fakeSession("session-B", "bravo question", "model-b");
  for (const session of [active, shown]) {
    session.getAvailableThinkingLevels = () => [];
    provider.sessionTabRegistry.sessionRegistry.set(session.sessionId, {
      sessionId: session.sessionId,
      tabId: `tab-${session.sessionId}`,
      session,
      uiCache: createSessionExtUiCache(),
      pendingToolCallIds: new Set<string>(),
    });
  }
  provider.sessionTabRegistry.openTabs = [
    { tabId: "tab-session-A", sessionId: "session-A", sessionPath: "", name: "alpha ques" },
    { tabId: "tab-session-B", sessionId: "session-B", sessionPath: "", name: "bravo ques" },
  ];
  provider.sessionTabRegistry._activeSessionId = active.sessionId;
  provider.surfaces.set(SIDEBAR, {
    id: SIDEBAR,
    kind: "sidebar",
    host: { webview: { postMessage: vi.fn() }, setTitle: vi.fn() },
    subscriptions: [],
    initSeen: false,
  });
  provider.sidebarSurfaceId = SIDEBAR;
  const setTitle = vi.fn();
  provider.surfaces.set(EDITOR, {
    id: EDITOR,
    kind: "editor",
    sessionId: shown.sessionId,
    panelActive: false,
    host: { webview: { postMessage: vi.fn() }, setTitle },
    subscriptions: [],
    initSeen: false,
  });
  provider.editorSurfaceBySession.set(shown.sessionId, EDITOR);
  const posted: Array<[any, any]> = [];
  provider.postEvent = (target: any, event: any) => posted.push([target, event]);
  const tabNames = () => provider.sessionTabRegistry.tabs.map((t: any) => t.name);
  return { provider, active, shown, setTitle, tabNames };
}

describe("a name typed on a surface that is not the active session's reaches that session's tab", () => {
  it("renames the tab and the editor title of the session an editor surface shows, and no other tab", async () => {
    const { provider, active, shown, setTitle, tabNames } = setupRealPushState();

    await provider.executeCommandByLabel("/name typed", EDITOR);

    expect(shown.setSessionName).toHaveBeenCalledWith("typed");
    expect(active.setSessionName).not.toHaveBeenCalled();
    expect(tabNames()).toEqual(["alpha ques", "typed"]);
    expect(setTitle).toHaveBeenCalledWith("typed");
  });
});

describe("a command from the command palette acts on the session of the surface used last", () => {
  it("compacts, exports, names, reports and describes the session that surface shows", async () => {
    const { provider, active, shown, posted } = setup();
    provider.lastActiveSurfaceId = EDITOR;
    vs.saveDialog.mockResolvedValue({ fsPath: "/out/y.html" });
    provider.inputViaWebView = vi.fn(async () => "palette name");

    await provider.compactSession();
    await provider.exportSession();
    await provider.nameSession();
    await provider.showSessionStats();
    await provider.showDebugInfo();

    expect(shown.compact).toHaveBeenCalledTimes(1);
    expect(shown.exportToHtml).toHaveBeenCalledWith("/out/y.html");
    expect(shown.setSessionName).toHaveBeenCalledWith("palette name");
    expect(posted[0]![0]).toEqual({ to: "surface", surfaceId: EDITOR });
    expect(posted[0]![1].body).toContain("ID: session-B");
    expect(vs.openView.mock.calls[0]![1]).toContain("Session ID: session-B");
    expect(active.compact).not.toHaveBeenCalled();
    expect(active.exportToHtml).not.toHaveBeenCalled();
    expect(active.setSessionName).not.toHaveBeenCalled();
  });

  it("falls back to the active tab's session when no surface is attached", async () => {
    const { provider, active, posted } = setup();
    provider.surfaces.clear();
    provider.sidebarSurfaceId = undefined;
    provider.editorSurfaceBySession.clear();

    await provider.compactSession();
    await provider.showSessionStats();

    expect(active.compact).toHaveBeenCalledTimes(1);
    expect(posted[0]![0]).toEqual({ to: "session", sessionId: active.sessionId });
    expect(posted[0]![1].body).toContain("ID: session-A");
  });
});

describe("the detail text of the tree is made for the session the surface shows", () => {
  function withTrees(userText: (id: string) => string = (id) => `question of ${id}`) {
    const setUp = setup();
    for (const session of [setUp.active, setUp.shown]) {
      session.sessionManager.getSessionFile = () => `/sessions/${session.sessionId}.jsonl`;
    }
    const list = vi.spyOn(SessionManager, "list").mockImplementation((async (cwd: string) => {
      const id = cwd.replace("/work/", "");
      return [
        {
          id,
          path: `/sessions/${id}.jsonl`,
          cwd,
          created: new Date(0),
          modified: new Date(2026, 0, 2, 3, 4),
          messageCount: 2,
        },
      ];
    }) as any);
    vi.spyOn(SessionManager, "open").mockImplementation(((path: string) => {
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
      };
    }) as any);
    return { ...setUp, list };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens a document of the session an editor surface shows, read in that session's cwd", async () => {
    const { provider, list, posted } = withTrees();

    await provider.commandRoutes.tree_detail({ kind: "tree_detail", maxChars: 60, origin: EDITOR });

    const content: string = vs.openDocument.mock.calls[0]![0].content;
    expect(content).toContain("question of session-B");
    expect(content).toContain("cwd: /work/session-B");
    expect(content).not.toContain("session-A");
    expect(list.mock.calls.map(([cwd]) => cwd)).toEqual(["/work/session-B"]);
    expect(posted.filter(([, event]) => event.kind === "info")).toEqual([]);
  });

  it("opens the whole text in a document of VS Code, however long", async () => {
    const { provider } = withTrees(() => "あ".repeat(100_000));

    await provider.commandRoutes.tree_detail({
      kind: "tree_detail",
      maxChars: 100_000,
      origin: EDITOR,
    });

    const content: string = vs.openDocument.mock.calls[0]![0].content;
    expect(Buffer.byteLength(content, "utf8")).toBeGreaterThan(300_000);
    expect(content).toContain("あ".repeat(100_000));
    expect(content).not.toContain("[Truncated");
  });

  it("says in VS Code that the session an editor surface shows has no file", async () => {
    const { provider, shown } = withTrees();
    shown.sessionManager.getSessionFile = () => undefined;

    await provider.commandRoutes.tree_detail({ kind: "tree_detail", maxChars: 60, origin: EDITOR });

    expect(vs.info).toHaveBeenCalledWith("No active session.");
    expect(vs.openDocument).not.toHaveBeenCalled();
  });
});

describe("a new session inherits the model and thinking level of the origin session", () => {
  it("takes them from the session an editor surface shows, not from the active tab", async () => {
    const { provider, shown } = setup();
    shown.thinkingLevel = "high";
    provider.servicesConfig = {};
    const created = fakeSession("session-N", "new", "model-n");
    const createSession = vi.fn(async () => ({ session: created }));
    provider.createMainSession = createSession;
    provider.sessionTabRegistry.registerNewTab = vi.fn();
    provider.sessionTabRegistry.saveSettingsToCurrentTab = vi.fn();

    await provider.commandRoutes.new_session({ kind: "new_session", origin: EDITOR });

    const options = (createSession.mock.calls[0] as unknown as any[])[0];
    expect(options.model).toBe(shown.model);
    expect(options.thinkingLevel).toBe("high");
  });
});

describe("Sign in with ChatGPT takes the device ID from pi's global settings", () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  it("creates one deviceId in the global settings.json and returns the same one again", async () => {
    const { provider } = setup();
    const agentDir = join(root, "agent");
    mkdirSync(agentDir, { recursive: true });
    provider.settingsManager = SettingsManager.create(join(root, "work"), agentDir);
    const host = provider.createAuthModelHost();

    const first = host.getDeviceId();
    expect(first).toMatch(UUID);
    expect(host.getDeviceId()).toBe(first);
    await provider.settingsManager.flush();
    const saved = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
    expect(saved.deviceId).toBe(first);
  });

  it("reuses a deviceId the pi CLI already saved, read from the SettingsManager of the latest build", () => {
    const { provider } = setup();
    const host = provider.createAuthModelHost();
    const agentDir = join(root, "cli-agent");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ deviceId: "0f0e0d0c-0b0a-4908-8706-050403020100" }),
    );
    provider.settingsManager = SettingsManager.create(join(root, "work"), agentDir);

    expect(host.getDeviceId()).toBe("0f0e0d0c-0b0a-4908-8706-050403020100");
  });

  it("fails with a clear error before the session has its settings", () => {
    const { provider } = setup();
    provider.settingsManager = undefined;

    expect(() => provider.createAuthModelHost().getDeviceId()).toThrow(/settings/i);
  });
});

describe("what the read-only views and the package notice ask the provider", () => {
  it("says a chat editor tab is the active editor only while an editor surface is the active panel", () => {
    const { provider } = setup();
    expect(provider.isChatEditorActive()).toBe(false);

    provider.surfaces.get(SIDEBAR).panelActive = true;
    expect(provider.isChatEditorActive()).toBe(false);

    provider.surfaces.get(EDITOR).panelActive = true;
    expect(provider.isChatEditorActive()).toBe(true);

    provider.surfaces.get(EDITOR).panelActive = false;
    expect(provider.isChatEditorActive()).toBe(false);
  });

  it("names what blocks a reload of the active session: a response before a compaction", () => {
    const { provider, active, shown } = setup();
    expect(provider.reloadBlockedBy()).toBeUndefined();

    active.isCompacting = true;
    expect(provider.reloadBlockedBy()).toBe("compaction");

    active.isStreaming = true;
    expect(provider.reloadBlockedBy()).toBe("response");

    active.isStreaming = false;
    active.isCompacting = false;
    shown.isStreaming = true;
    expect(provider.reloadBlockedBy()).toBeUndefined();
  });

  it("names nothing while there is no active session", () => {
    const { provider } = setup();
    provider.sessionTabRegistry._activeSessionId = undefined;

    expect(provider.reloadBlockedBy()).toBeUndefined();
  });
});
