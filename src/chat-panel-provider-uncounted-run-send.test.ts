import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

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
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", async () => {
  const actual = await vi.importActual<typeof import("@earendil-works/pi-coding-agent")>(
    "@earendil-works/pi-coding-agent",
  );
  return {
    ...actual,
    ModelRegistry: {},
    SettingsManager: { create: () => ({}) },
    createAgentSessionServices: async () => ({}),
    createAgentSessionFromServices: vi.fn(async () => ({})),
    getAgentDir: () => "",
    collectEntriesForBranchSummary: () => [],
    generateBranchSummary: async () => ({}),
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

const vscode = await import("vscode");
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { ChatPanelProvider } = await import("./chat-panel-provider.ts");
const { runWithOrigin } = await import("./core/origin-context.ts");

const ORIGIN = "surface-sidebar";
const STORED = {
  id: "z1",
  type: "document",
  fileName: "data.zip",
  mimeType: "application/zip",
  size: 3,
  content: "AAAA",
  storeOnly: true,
};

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

function makeFixture(options: { streaming?: boolean } = {}) {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.checkpointManager.pushToolCheckpointMap = vi.fn();
  const prompt = vi.fn().mockResolvedValue(undefined);
  const session = {
    sessionId: "session-A",
    sessionName: "session-A",
    model: undefined,
    thinkingLevel: undefined,
    isStreaming: options.streaming ?? true,
    messages: [],
    prompt,
    subscribe: () => () => {},
    getAvailableThinkingLevels: () => [],
    resourceLoader: {
      getSkills: () => ({ skills: [{ name: "handoff", description: "Hand the work over" }] }),
      getPrompts: () => ({ prompts: [] }),
    },
    extensionRunner: {
      getRegisteredCommands: () => [{ name: "spawn", description: "Start a run" }],
      getCommand: (name: string) => (name === "spawn" ? { name } : undefined),
    },
    sessionManager: SessionManager.inMemory("/project"),
  };
  const entry = {
    sessionId: "session-A",
    tabId: "tab-session-A",
    session,
    uiCache: createSessionExtUiCache(),
    promptsInFlight: 0,
  };
  provider.sessionTabRegistry.sessionRegistry.set("session-A", entry);
  (provider.sessionTabRegistry as any)._activeSessionId = "session-A";
  provider.surfaces.set(ORIGIN, {
    id: ORIGIN,
    host: { webview: { postMessage: vi.fn() } },
    subscriptions: [],
    initSeen: false,
    kind: "sidebar",
  });
  provider.sidebarSurfaceId = ORIGIN;
  const postEvent = vi.spyOn(provider, "postEvent");
  const events = (kind: string) =>
    postEvent.mock.calls.map((call: any[]) => call[1]).filter((event: any) => event.kind === kind);
  const kinds = () => postEvent.mock.calls.map((call: any[]) => call[1].kind as string);
  return { provider, prompt, session, entry, postEvent, events, kinds };
}

function composerSubmit(f: ReturnType<typeof makeFixture>, action: unknown) {
  f.provider.composerBindings.set(ORIGIN, { sessionId: "session-A", revision: 7 });
  return f.provider.handleCommand({
    kind: "composer_dispatch",
    context: { sessionId: "session-A", bindingRevision: 7, requestId: "7:1:prompt" },
    action,
    origin: ORIGIN,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a send while a run the host did not start goes on", () => {
  it("is refused before prompt(), answers the composer's request, and ends with a snapshot", async () => {
    const f = makeFixture();

    await composerSubmit(f, { kind: "submit", text: "hello" });

    expect(f.prompt).not.toHaveBeenCalled();
    const rejected = f.events("composer_rejected");
    expect(rejected).toEqual([
      {
        kind: "composer_rejected",
        requestId: "7:1:prompt",
        sessionId: "session-A",
        reason: expect.stringContaining("Not sent"),
      },
    ]);
    expect(f.events("fault")).toEqual([]);
    expect(f.events("run_start")).toEqual([]);
    const kinds = f.kinds();
    expect(kinds.indexOf("snapshot")).toBeGreaterThan(kinds.indexOf("composer_rejected"));
    expect(f.events("snapshot").at(-1).data.streaming).toBe(true);
  });

  it("is told as a notice, with the input, when the send did not come through the composer", async () => {
    const f = makeFixture();

    await runWithOrigin({ surfaceId: ORIGIN, sessionId: "session-A" }, () =>
      f.provider.handleSubmit({ kind: "submit", text: "hello", origin: ORIGIN }),
    );

    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.events("composer_rejected")).toEqual([]);
    expect(f.events("fault")).toEqual([]);
    expect(f.events("notice")).toEqual([
      { kind: "notice", text: expect.stringMatching(/^⚠ Not sent: .*\nInput: hello$/s) },
    ]);
    expect(f.events("snapshot").at(-1).data.streaming).toBe(true);
  });

  it("does not hold back a registered extension command, which pi runs in the middle of a run", async () => {
    const f = makeFixture();

    await f.provider.handleSubmit({ kind: "submit", text: "/spawn now", origin: ORIGIN });

    expect(f.prompt).toHaveBeenCalledExactlyOnceWith("/spawn now");
    expect(f.events("composer_rejected")).toEqual([]);
    expect(f.events("notice")).toEqual([]);
  });

  it("refuses a send with attachments before the host takes the files", async () => {
    const f = makeFixture();
    const receive = vi.spyOn(f.provider, "receiveAttachments");

    await composerSubmit(f, { kind: "submit_rich", text: "hello", attachments: [STORED] });

    expect(receive).not.toHaveBeenCalled();
    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.events("composer_rejected")).toHaveLength(1);
    expect(f.events("fault")).toEqual([]);
  });

  it("does not hold back an extension command sent with attachments", async () => {
    const f = makeFixture();
    const receive = vi.spyOn(f.provider, "receiveAttachments");

    await f.provider.handleSubmitRich({
      kind: "submit_rich",
      text: "/spawn now",
      attachments: [STORED],
      origin: ORIGIN,
    });

    expect(receive).toHaveBeenCalledOnce();
    expect(f.prompt).toHaveBeenCalledOnce();
    expect(f.events("composer_rejected")).toEqual([]);
  });

  it("refuses a skill picked by its label, which pi would fail with 'already processing'", async () => {
    const f = makeFixture();

    await runWithOrigin({ surfaceId: ORIGIN, sessionId: "session-A" }, () =>
      f.provider.commandRoutes.exec_command({
        kind: "exec_command",
        label: "/handoff",
        origin: ORIGIN,
      }),
    );

    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.events("fault")).toEqual([]);
    expect(f.events("notice")).toEqual([
      { kind: "notice", text: expect.stringMatching(/^⚠ Not sent: .*\nInput: \/handoff$/s) },
    ]);
  });

  it("lets an extension command picked by its label through to pi", async () => {
    const f = makeFixture();

    await f.provider.commandRoutes.exec_command({
      kind: "exec_command",
      label: "/spawn",
      origin: ORIGIN,
    });

    expect(f.prompt).toHaveBeenCalledExactlyOnceWith("/spawn");
    expect(f.events("notice")).toEqual([]);
  });

  it("refuses the workspace diagnostics, as a notice with no input line", async () => {
    const f = makeFixture();
    vi.mocked(vscode.languages.getDiagnostics).mockReturnValue([
      [
        { fsPath: "/project/a.ts" },
        [{ severity: 0, message: "boom", range: { start: { line: 0 } } }],
      ],
    ] as any);

    await f.provider.sendDiagnostics();

    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.events("fault")).toEqual([]);
    expect(f.events("notice")).toEqual([
      { kind: "notice", text: expect.stringMatching(/^⚠ Not sent: [^\n]*$/) },
    ]);
  });
});

describe("a send when no such run is going on", () => {
  it("goes on to prompt() as before: the advance run_start, then the prompt", async () => {
    const f = makeFixture({ streaming: false });

    await f.provider.handleSubmit({ kind: "submit", text: "hello", origin: ORIGIN });

    expect(f.prompt).toHaveBeenCalledExactlyOnceWith("hello");
    expect(f.kinds()[0]).toBe("run_start");
    expect(f.events("composer_rejected")).toEqual([]);
    expect(f.events("notice")).toEqual([]);
  });

  it("is refused by the host's own count first when a prompt of the host is in flight", async () => {
    const f = makeFixture();
    f.entry.promptsInFlight = 1;

    await f.provider.handleSubmit({ kind: "submit", text: "hello", origin: ORIGIN });

    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.events("notice").map((event: any) => event.text)).toEqual([
      expect.stringContaining("still processing the previous message"),
    ]);
  });
});
