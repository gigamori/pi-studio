import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "@earendil-works/pi-coding-agent";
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
    getConfiguration: () => ({
      get: (key: string) => (key === "subagent.enabled" ? true : undefined),
    }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));

const subagentOptionsSeen = vi.hoisted(() => [] as any[]);
vi.mock("@gigamori/pi-subagent", () => ({
  createSubagentTool: (options: any) => {
    subagentOptionsSeen.push(options);
    return {};
  },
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

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "subagent-usage-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
  subagentOptionsSeen.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const noticesOf = (cacheWarming: boolean) => ({
  cacheMisses: false,
  cacheWarming,
  compactionCosts: false,
  reasoningDrops: false,
});

function usageOf(total: number): any {
  return {
    input: 100,
    output: 20,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 120,
    cost: { input: total / 2, output: total / 2, cacheRead: 0, cacheWrite: 0, total },
  };
}

async function openSession() {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    modelRuntime: runtime,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
  });
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(cwd),
    model: faux.getModel(),
  });
  vi.spyOn(session.settingsManager, "getCacheWarmingMode").mockReturnValue("idle");

  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.checkpointManager.pushToolCheckpointMap = vi.fn();
  const entry = {
    sessionId: session.sessionId,
    tabId: `tab-${session.sessionId}`,
    session,
    uiCache: createSessionExtUiCache(),
    pendingToolCallIds: new Set<string>(),
    promptsInFlight: 0,
  };
  provider.sessionTabRegistry.sessionRegistry.set(entry.sessionId, entry);
  (provider.sessionTabRegistry as any)._activeSessionId = entry.sessionId;
  const postMessage = vi.fn();
  provider.surfaces.set("surface-sidebar", {
    id: "surface-sidebar",
    host: { webview: { postMessage } },
    subscriptions: [],
    initSeen: false,
    kind: "sidebar",
  });
  provider.sidebarSurfaceId = "surface-sidebar";
  const subscriber = provider.createSessionSubscriber(entry);
  session.subscribe(subscriber);

  provider.buildSubagentTool(cwd, true);
  const options = subagentOptionsSeen.at(-1);

  const posted = () => postMessage.mock.calls.map((call: any[]) => call[0]);
  const usageEntries = () =>
    (session.sessionManager.getEntries() as any[]).filter((e) => e.type === "usage");
  return { session, provider, subscriber, options, posted, usageEntries };
}

const record = (note?: string) => ({
  kind: "subagent",
  provider: "anthropic",
  model: "claude-a",
  usage: usageOf(0.02),
  ...(note === undefined ? {} : { note }),
});

describe("the usage sink handed to the subagent tool", () => {
  it("is passed to the subagent tool", async () => {
    const { options } = await openSession();

    expect(typeof options.usageSink).toBe("function");
  });

  it("writes the child's usage as a usage entry on the open parent session", async () => {
    const { session, options, usageEntries } = await openSession();

    options.usageSink(record("scout"), { parentKey: session.sessionId });

    expect(usageEntries()).toEqual([
      expect.objectContaining({
        type: "usage",
        kind: "subagent",
        provider: "anthropic",
        model: "claude-a",
        usage: usageOf(0.02),
        note: "scout",
      }),
    ]);
  });

  it("writes nothing to the webview when it records", async () => {
    const { session, provider, options, posted, usageEntries } = await openSession();
    const pushState = vi.spyOn(provider, "pushState");
    const pushMessages = vi.spyOn(provider, "pushMessages");
    const before = posted().length;

    options.usageSink(record(), { parentKey: session.sessionId });

    expect(usageEntries()).toHaveLength(1);
    expect(pushState).not.toHaveBeenCalled();
    expect(pushMessages).not.toHaveBeenCalled();
    expect(posted().length).toBe(before);
  });

  it("warns and records nothing when the parent session is not open, without throwing", async () => {
    const { session, options, usageEntries } = await openSession();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const before = session.sessionManager.getEntries().length;

    expect(() => options.usageSink(record(), { parentKey: "closed-session" })).not.toThrow();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("closed-session");
    expect(usageEntries()).toHaveLength(0);
    expect(session.sessionManager.getEntries()).toHaveLength(before);
  });

  it("does not warn when the parent session is open", async () => {
    const { session, options } = await openSession();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    options.usageSink(record(), { parentKey: session.sessionId });

    expect(warn).not.toHaveBeenCalled();
  });

  it("records only into the session the parent key names", async () => {
    const { session, provider, options, usageEntries } = await openSession();
    const otherManager = SessionManager.inMemory(cwd);
    const before = session.sessionManager.getEntries().length;
    provider.sessionTabRegistry.sessionRegistry.set("other-session", {
      sessionId: "other-session",
      session: { sessionManager: otherManager },
    });

    options.usageSink(record(), { parentKey: "other-session" });

    expect(usageEntries()).toHaveLength(0);
    expect(otherManager.getEntries()).toHaveLength(1);
    expect(session.sessionManager.getEntries()).toHaveLength(before);
  });
});

describe("cache warming handling ignores a subagent usage entry", () => {
  const warmEntry = {
    type: "usage",
    kind: "cache_warm",
    provider: "anthropic",
    model: "claude-a",
    usage: usageOf(0.01),
  };
  const subagentEntry = { ...warmEntry, kind: "subagent" };

  it("does not push a snapshot or the timeline for an appended subagent entry", async () => {
    const { subscriber, provider, session, posted } = await openSession();
    vi.spyOn(session.settingsManager, "getNotices").mockReturnValue(noticesOf(true));
    const pushMessages = vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    const before = posted().length;

    subscriber({ type: "entry_appended", entry: subagentEntry });
    await Promise.resolve();

    expect(posted().length).toBe(before);
    expect(pushMessages).not.toHaveBeenCalled();
  });

  it("pushes for an appended cache_warm entry in the same setup, so the observer can see a push", async () => {
    const { subscriber, provider, session, posted } = await openSession();
    vi.spyOn(session.settingsManager, "getNotices").mockReturnValue(noticesOf(true));
    const pushMessages = vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    const before = posted().length;

    subscriber({ type: "entry_appended", entry: warmEntry });
    await Promise.resolve();

    expect(posted().length).toBeGreaterThan(before);
    expect(pushMessages).toHaveBeenCalledTimes(1);
  });

  const historyOf = (posted: () => any[]): any[] => {
    const events = posted().filter((m) => m.kind === "history");
    return events.at(-1).data;
  };
  const warmLines = (data: any[]) =>
    data.filter(
      (item) => item.customType === "transcriptNotice" && item.noticeKind === "cacheWarming",
    );

  it("adds no cache warming line to the transcript for a subagent entry", async () => {
    const { session, provider, options, posted } = await openSession();
    vi.spyOn(session.settingsManager, "getNotices").mockReturnValue(noticesOf(true));
    session.sessionManager.appendMessage({ role: "user", content: "hi", timestamp: 1 } as any);
    options.usageSink(record("scout"), { parentKey: session.sessionId });

    provider.pushMessages(undefined, session.sessionId);

    const data = historyOf(posted);
    expect(data.some((item) => item.role === "user")).toBe(true);
    expect(warmLines(data)).toHaveLength(0);
  });

  it("adds a cache warming line for a cache_warm entry in the same setup", async () => {
    const { session, provider, posted } = await openSession();
    vi.spyOn(session.settingsManager, "getNotices").mockReturnValue(noticesOf(true));
    session.sessionManager.appendMessage({ role: "user", content: "hi", timestamp: 1 } as any);
    session.sessionManager.appendUsage(
      "cache_warm",
      "anthropic",
      "claude-a",
      usageOf(0.01),
      "idle",
    );

    provider.pushMessages(undefined, session.sessionId);

    expect(warmLines(historyOf(posted))).toHaveLength(1);
  });
});

describe("the faux session used here", () => {
  it("answers a prompt, so a subagent entry sits beside real turns without disturbing them", async () => {
    const { session, provider, options, posted } = await openSession();
    vi.spyOn(session.settingsManager, "getNotices").mockReturnValue(noticesOf(true));
    faux.setResponses([fauxAssistantMessage("done")]);
    await session.prompt("hello");
    options.usageSink(record(), { parentKey: session.sessionId });

    provider.pushMessages(undefined, session.sessionId);

    const data = posted()
      .filter((m) => m.kind === "history")
      .at(-1).data as any[];
    expect(data.filter((item) => item.role === "assistant")).toHaveLength(1);
    expect(data.filter((item) => item.noticeKind === "cacheWarming")).toHaveLength(0);
  });
});
