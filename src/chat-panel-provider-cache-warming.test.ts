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

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cache-warming-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
});

afterEach(() => {
  vi.restoreAllMocks();
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

type WarmStatus = {
  state: "inactive" | "scheduled" | "refreshing";
  reason?: string;
  nextWarmAt?: number;
};

async function openSession(mode: "off" | "streaming" | "idle") {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const physical = faux.getModel();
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
    model: physical,
  });
  vi.spyOn(session.settingsManager, "getCacheWarmingMode").mockReturnValue(mode);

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

  let status: WarmStatus | undefined;
  vi.spyOn(session, "cacheWarmingStatus", "get").mockImplementation(() => status as never);
  const setStatus = (next: WarmStatus | undefined) => {
    status = next;
  };

  const snapshots = () =>
    postMessage.mock.calls.map((call: any[]) => call[0]).filter((m: any) => m.kind === "snapshot");
  const messages = () => postMessage.mock.calls.map((call: any[]) => call[0]);
  return { session, provider, entry, subscriber, snapshots, messages, setStatus };
}

describe("the snapshot carries the prompt cache warming state", () => {
  it("reports a scheduled refresh with the session's mode", async () => {
    const { provider, snapshots, setStatus } = await openSession("idle");
    setStatus({ state: "scheduled", nextWarmAt: Date.now() + 240_000 });

    provider.pushState();

    const cacheWarming = snapshots().at(-1).data.cacheWarming;
    expect(cacheWarming).toMatchObject({ mode: "idle", state: "scheduled" });
    expect(cacheWarming.nextWarmAt).toBeGreaterThan(cacheWarming.observedAt);
  });

  it("leaves it out while warming is off", async () => {
    const { provider, snapshots, setStatus } = await openSession("off");
    setStatus({ state: "inactive", reason: "cache warming disabled" });

    provider.pushState();

    expect(snapshots().at(-1).data.cacheWarming).toBeUndefined();
  });

  it("still posts the snapshot when the status cannot be read", async () => {
    const { session, provider, snapshots } = await openSession("idle");
    vi.spyOn(session, "cacheWarmingStatus", "get").mockImplementation(() => {
      throw new Error("status unavailable");
    });

    provider.pushState();

    const last = snapshots().at(-1);
    expect(last).toBeDefined();
    expect(last.data.cacheWarming).toBeUndefined();
    expect(last.data.sessionId).toBe(session.sessionId);
  });

  it("shows what the real warmer reports after a turn on a model whose cache lifetime is unknown", async () => {
    const { session, snapshots } = await openSession("idle");
    vi.restoreAllMocks();
    vi.spyOn(session.settingsManager, "getCacheWarmingMode").mockReturnValue("idle");
    faux.setResponses([fauxAssistantMessage("done")]);

    await session.prompt("hello");

    const last = snapshots().at(-1).data.cacheWarming;
    expect(last).toMatchObject({ mode: "idle", state: "inactive" });
    expect(typeof last.reason).toBe("string");
  });
});

describe("what pushes a fresh snapshot", () => {
  it("pushes when a run settles, after the warmer reacted to it", async () => {
    const { subscriber, snapshots, setStatus } = await openSession("streaming");
    setStatus({ state: "scheduled", nextWarmAt: Date.now() + 100_000 });
    const before = snapshots().length;
    setStatus({ state: "inactive", reason: "agent run settled" });

    subscriber({ type: "agent_settled", aborted: false });

    expect(snapshots().length).toBe(before + 1);
    expect(snapshots().at(-1).data.cacheWarming).toMatchObject({
      state: "inactive",
      reason: "agent run settled",
    });
  });

  it("does not push at settle while a tracked prompt is still in flight, because that snapshot would say the session is still streaming", async () => {
    const { subscriber, entry, snapshots } = await openSession("streaming");
    entry.promptsInFlight = 1;
    const before = snapshots().length;

    subscriber({ type: "agent_settled", aborted: false });

    expect(snapshots().length).toBe(before);
  });

  it("never tells the view the session is streaming after the run has ended, and ends on an idle snapshot that carries the warmer state", async () => {
    const { session, provider, messages, setStatus } = await openSession("streaming");
    setStatus({ state: "inactive", reason: "agent run settled" });
    faux.setResponses([fauxAssistantMessage("done")]);

    await provider.promptTracked(session, "hello");

    const all = messages();
    const lastRunEnd = all.map((m: any) => m.kind).lastIndexOf("run_end");
    expect(lastRunEnd, "the run ended in the view").toBeGreaterThan(-1);
    const after = all.slice(lastRunEnd + 1).filter((m: any) => m.kind === "snapshot");
    expect(after.length).toBeGreaterThan(0);
    for (const snapshot of after) {
      expect(snapshot.data.streaming, "a snapshot after run_end").toBe(false);
    }
    expect(after.at(-1).data.cacheWarming).toMatchObject({
      state: "inactive",
      reason: "agent run settled",
    });
  });

  it("pushes after a refresh is recorded, once the warmer has armed the next timer", async () => {
    const { subscriber, snapshots, setStatus } = await openSession("idle");
    setStatus({ state: "refreshing", nextWarmAt: 1 });
    const before = snapshots().length;

    subscriber({ type: "entry_appended", entry: { type: "usage", kind: "cache_warm" } });
    setStatus({ state: "scheduled", nextWarmAt: Date.now() + 270_000 });
    expect(
      snapshots().length,
      "the push waits for the warmer's next step instead of reading the refresh as still in flight",
    ).toBe(before);
    await Promise.resolve();

    expect(snapshots().length).toBe(before + 1);
    expect(snapshots().at(-1).data.cacheWarming.state).toBe("scheduled");
  });

  const noticesOf = (cacheWarming: boolean) => ({
    cacheMisses: false,
    cacheWarming,
    compactionCosts: false,
    reasoningDrops: false,
  });

  it("also repaints the timeline after a refresh is recorded while notices.cacheWarming is on", async () => {
    const { subscriber, provider, session, setStatus } = await openSession("idle");
    setStatus({ state: "scheduled", nextWarmAt: Date.now() + 100_000 });
    vi.spyOn(session.settingsManager, "getNotices").mockReturnValue(noticesOf(true));
    const push = vi.spyOn(provider, "pushMessages").mockImplementation(() => {});

    subscriber({ type: "entry_appended", entry: { type: "usage", kind: "cache_warm" } });
    expect(push).not.toHaveBeenCalled();
    await Promise.resolve();

    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0]?.[1]).toBe(session.sessionId);
  });

  it("leaves the timeline alone after a refresh while notices.cacheWarming is off", async () => {
    const { subscriber, provider, session, setStatus } = await openSession("idle");
    setStatus({ state: "scheduled", nextWarmAt: Date.now() + 100_000 });
    vi.spyOn(session.settingsManager, "getNotices").mockReturnValue(noticesOf(false));
    const push = vi.spyOn(provider, "pushMessages").mockImplementation(() => {});

    subscriber({ type: "entry_appended", entry: { type: "usage", kind: "cache_warm" } });
    await Promise.resolve();

    expect(push).not.toHaveBeenCalled();
  });

  it.each([
    ["a usage entry of another kind", { type: "usage", kind: "compaction" }],
    ["an entry that is not a usage entry", { type: "message", kind: "cache_warm" }],
    ["no entry", undefined],
  ])("does not push for %s", async (_label, entryRecord) => {
    const { subscriber, snapshots, setStatus } = await openSession("idle");
    setStatus({ state: "scheduled", nextWarmAt: Date.now() + 100_000 });
    const before = snapshots().length;

    subscriber({ type: "entry_appended", entry: entryRecord });
    await Promise.resolve();

    expect(snapshots().length).toBe(before);
  });

  it("pushes to every open session when the cache warming mode is written in the settings panel", async () => {
    const { provider, session, setStatus } = await openSession("idle");
    setStatus({ state: "scheduled", nextWarmAt: Date.now() + 100_000 });
    vi.spyOn(provider.settingsPanelMessages, "write").mockResolvedValue(undefined);
    const push = vi.spyOn(provider, "pushState").mockImplementation(() => {});

    await provider.handleCommand({
      kind: "settings_write",
      origin: "surface-sidebar",
      key: "cacheWarming",
      request: { kind: "value", value: "off" },
    });

    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(
      { to: "sessionIfShown", sessionId: session.sessionId },
      session.sessionId,
    );
  });

  it("does not push for another settings row", async () => {
    const { provider } = await openSession("idle");
    vi.spyOn(provider.settingsPanelMessages, "write").mockResolvedValue(undefined);
    const push = vi.spyOn(provider, "pushState").mockImplementation(() => {});

    await provider.handleCommand({
      kind: "settings_write",
      origin: "surface-sidebar",
      key: "transport",
      request: { kind: "value", value: "sse" },
    });

    expect(push).not.toHaveBeenCalled();
  });
});
