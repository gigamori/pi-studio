import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

const config = vi.hoisted(() => new Map<string, unknown>());
const clipboard = vi.hoisted(() => ({ writeText: vi.fn(async (_text: string) => {}) }));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({}),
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
  env: { clipboard },
  workspace: {
    getConfiguration: () => ({ get: (key: string) => config.get(key) }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: { list: vi.fn(async () => []) },
  SettingsManager: { create: () => ({}) },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: vi.fn(async () => ({})),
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

function attachFakeSurface(
  provider: any,
  opts: { id: string; kind: "sidebar" | "editor"; sessionId?: string },
): { id: string; postMessage: ReturnType<typeof vi.fn> } {
  const postMessage = vi.fn();
  const surface: any = {
    id: opts.id,
    host: { webview: { postMessage } },
    subscriptions: [],
    initSeen: false,
    kind: opts.kind,
  };
  if (opts.kind === "editor") {
    surface.sessionId = opts.sessionId;
    surface.panelActive = false;
  }
  provider.surfaces.set(opts.id, surface);
  if (opts.kind === "sidebar") provider.sidebarSurfaceId = opts.id;
  if (opts.kind === "editor") provider.editorSurfaceBySession.set(opts.sessionId, opts.id);
  return { id: opts.id, postMessage };
}

function registerActiveSession(provider: any, sessionId: string): void {
  provider.sessionTabRegistry.sessionRegistry.set(sessionId, {
    sessionId,
    session: {
      sessionId,
      sessionName: sessionId,
      model: undefined,
      thinkingLevel: undefined,
      isStreaming: false,
      messages: [],
      getAvailableThinkingLevels: () => [],
      sessionManager: {
        getBranch: () => [],
        buildContextEntries: () => [],
        getEntries: () => [],
        getEntryCount: () => 0,
        getLeafId: () => null,
      },
    },
    uiCache: createSessionExtUiCache(),
  });
  (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
}

beforeEach(() => {
  config.clear();
  clipboard.writeText.mockClear();
});

describe("ui_config carries pi.hideThinkingBlock", () => {
  function uiConfigFor(value: boolean | undefined): any {
    config.clear();
    if (value !== undefined) config.set("hideThinkingBlock", value);
    const provider = makeProvider();
    const posted: Array<[unknown, any]> = [];
    provider.postEvent = (target: unknown, event: any) => posted.push([target, event]);
    provider.pushUiConfig({ to: "surface", surfaceId: "surface-x" });
    expect(posted).toHaveLength(1);
    return posted[0]![1];
  }

  it("sends true when the setting is true, next to the role-mode and task-flow fields it already carried", () => {
    expect(uiConfigFor(true)).toMatchObject({
      kind: "ui_config",
      hideThinkingBlock: true,
      enableRoleMode: false,
      enableTaskflow: false,
      modes: [],
    });
  });

  it("sends false when the setting is false or unset", () => {
    expect(uiConfigFor(false)).toMatchObject({ kind: "ui_config", hideThinkingBlock: false });
    expect(uiConfigFor(undefined)).toMatchObject({ kind: "ui_config", hideThinkingBlock: false });
  });
});

describe("every face receives ui_config at its own init", () => {
  it("sends the flag to each initializing face separately, sidebar and editor alike", async () => {
    config.set("hideThinkingBlock", true);
    const provider = makeProvider();
    registerActiveSession(provider, "session-A");
    provider.ensureSession = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.loadProjectIndex = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.restoreProjectFromState = vi.fn();
    const posted: Array<[any, any]> = [];
    provider.postEvent = (target: any, event: any) => posted.push([target, event]);
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editor = attachFakeSurface(provider, {
      id: "surface-editor",
      kind: "editor",
      sessionId: "session-A",
    });

    await provider.handleInit(sidebar.id);
    await provider.handleInit(editor.id);

    const uiConfigs = posted.filter(([, event]) => event.kind === "ui_config");
    expect(uiConfigs.map(([target]) => target)).toEqual([
      { to: "surface", surfaceId: "surface-sidebar" },
      { to: "surface", surfaceId: "surface-editor" },
    ]);
    for (const [, event] of uiConfigs) expect(event.hideThinkingBlock).toBe(true);
  });
});

describe("ui_config carries the mermaid settings", () => {
  function mermaidFor(mode: string | undefined): any {
    const provider = makeProvider();
    provider.settingsManager =
      mode === undefined ? undefined : { getMermaidRenderingMode: () => mode };
    const posted: Array<[unknown, any]> = [];
    provider.postEvent = (target: unknown, event: any) => posted.push([target, event]);
    provider.pushUiConfig({ to: "surface", surfaceId: "surface-x" });
    expect(posted).toHaveLength(1);
    return posted[0]![1].mermaid;
  }

  it("sends pi's markdown.mermaid mode and the VS Code markdown-mermaid languages and maxTextSize", () => {
    config.set("languages", ["mermaid", "mmd"]);
    config.set("maxTextSize", 1234);
    expect(mermaidFor("final")).toEqual({
      mode: "final",
      languages: ["mermaid", "mmd"],
      maxTextSize: 1234,
    });
  });

  it("leaves unset values out so the face falls back to its defaults", () => {
    expect(mermaidFor(undefined)).toEqual({});
  });
});

describe("ui_config carries pi's markdown.showLinkUrls", () => {
  function uiConfigWith(settingsManager: unknown): any {
    const provider = makeProvider();
    provider.settingsManager = settingsManager;
    const posted: Array<[unknown, any]> = [];
    provider.postEvent = (target: unknown, event: any) => posted.push([target, event]);
    provider.pushUiConfig({ to: "surface", surfaceId: "surface-x" });
    expect(posted).toHaveLength(1);
    return posted[0]![1];
  }

  it("sends the value the settings give", () => {
    expect(uiConfigWith({ getShowLinkUrls: () => true }).showLinkUrls).toBe(true);
    expect(uiConfigWith({ getShowLinkUrls: () => false }).showLinkUrls).toBe(false);
  });

  it("leaves the field out when the settings cannot say", () => {
    expect(uiConfigWith(undefined)).not.toHaveProperty("showLinkUrls");
    expect(uiConfigWith({ getMermaidRenderingMode: () => "final" })).not.toHaveProperty(
      "showLinkUrls",
    );
  });
});

describe("saving markdown.showLinkUrls from the settings panel", () => {
  function setUp(): { host: any; posted: Array<[unknown, any]> } {
    const provider = makeProvider();
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    provider.settingsManager = { getShowLinkUrls: () => true };
    const posted: Array<[unknown, any]> = [];
    provider.postEvent = (target: unknown, event: any) => posted.push([target, event]);
    return { host: provider.createSettingsPanelHost(), posted };
  }

  it("sends every face its ui_config again with the saved value", () => {
    const { host, posted } = setUp();
    host.afterSettingsWrite("markdown.showLinkUrls");
    const uiConfigs = posted.filter(([, event]) => event.kind === "ui_config");
    expect(uiConfigs).toHaveLength(1);
    expect(uiConfigs[0]![0]).toEqual({ to: "allSurfaces" });
    expect(uiConfigs[0]![1].showLinkUrls).toBe(true);
  });

  it("sends no ui_config for another setter row", () => {
    const { host, posted } = setUp();
    host.afterSettingsWrite("retry.maxRetries");
    expect(posted.filter(([, event]) => event.kind === "ui_config")).toHaveLength(0);
  });
});

describe("copying keeps hidden thinking", () => {
  it("copy as Markdown includes the thinking block while pi.hideThinkingBlock hides it", async () => {
    config.set("hideThinkingBlock", true);
    const posted: Array<[unknown, any]> = [];
    const sender = makeProvider();
    sender.postEvent = (target: unknown, event: any) => posted.push([target, event]);
    sender.pushUiConfig({ to: "surface", surfaceId: "surface-x" });
    expect(posted[0]![1].hideThinkingBlock, "thinking must be hidden for this case").toBe(true);

    const provider = Object.create(ChatPanelProvider.prototype);
    Object.assign(provider, {
      surfaces: new Map(),
      sessionTabRegistry: { activeSessionId: undefined },
    });
    Object.defineProperty(provider, "session", {
      configurable: true,
      get: () => ({
        sessionManager: {
          getEntries: () => [
            { type: "message", message: { role: "user", content: "question" } },
            {
              type: "message",
              message: {
                role: "assistant",
                content: [
                  { type: "thinking", thinking: "private reasoning" },
                  { type: "text", text: "answer" },
                ],
              },
            },
          ],
        },
      }),
    });
    await provider.copyMessagesAsMarkdown("last");
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
    const copied = clipboard.writeText.mock.calls[0]![0];
    expect(copied).toContain("private reasoning");
    expect(copied).toContain("answer");
  });
});
