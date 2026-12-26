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
  root = mkdtempSync(join(tmpdir(), "cache-hit-"));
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

type Tokens = { input: number; cacheRead: number; cacheWrite: number };

const tokensOf = (usage: any): Tokens => ({
  input: usage.input,
  cacheRead: usage.cacheRead,
  cacheWrite: usage.cacheWrite,
});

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
  session.subscribe(provider.createSessionSubscriber(entry));

  const snapshots = () =>
    postMessage.mock.calls.map((call: any[]) => call[0]).filter((m: any) => m.kind === "snapshot");

  const turnEnds: {
    usage: Tokens;
    stopReason: string;
    pushed: Tokens | undefined;
    count: number;
  }[] = [];
  session.subscribe((event: any) => {
    if (event.type !== "turn_end") return;
    turnEnds.push({
      usage: tokensOf(event.message.usage),
      stopReason: event.message.stopReason,
      pushed: snapshots().at(-1)?.data.cacheHit,
      count: snapshots().length,
    });
  });
  return { session, provider, snapshots, turnEnds };
}

const assistantEntries = (session: any) =>
  session.sessionManager
    .getBranch()
    .filter((e: any) => e.type === "message" && e.message.role === "assistant");

const firstUserEntryId = (session: any): string =>
  session.sessionManager
    .getBranch()
    .find((e: any) => e.type === "message" && e.message.role === "user").id;

describe("the snapshot carries the cache hit tokens of the latest response", () => {
  it("has none before the first response", async () => {
    const { provider, snapshots } = await openSession();

    provider.pushState();

    expect(snapshots().at(-1).data.cacheHit).toBeUndefined();
  });

  it("carries the response's own usage when its turn ends", async () => {
    const { session, turnEnds, snapshots } = await openSession();
    faux.setResponses([fauxAssistantMessage("one")]);
    const before = snapshots().length;

    await session.prompt("hello");

    expect(turnEnds).toHaveLength(1);
    expect(turnEnds[0]!.count, "a snapshot was pushed for the turn").toBeGreaterThan(before);
    expect(turnEnds[0]!.pushed).toEqual(turnEnds[0]!.usage);
  });

  it("follows the second response, which reads from the cache", async () => {
    const { session, turnEnds } = await openSession();
    faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);

    await session.prompt("hello");
    await session.prompt("hello again");

    expect(turnEnds).toHaveLength(2);
    expect(turnEnds[1]!.usage, "the responses differ, so a wrong pick is visible").not.toEqual(
      turnEnds[0]!.usage,
    );
    expect(turnEnds[1]!.usage.cacheRead, "the session id reaches the faux cache").toBeGreaterThan(
      0,
    );
    expect(turnEnds[1]!.pushed).toEqual(turnEnds[1]!.usage);
  });

  it("is not changed by a cache warming refresh recorded afterwards", async () => {
    const { session, provider, turnEnds, snapshots } = await openSession();
    faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
    await session.prompt("hello");
    await session.prompt("hello again");
    session.sessionManager.appendUsage("cache_warm", "faux", "faux-1", {
      input: 1,
      output: 0,
      cacheRead: 999_999,
      cacheWrite: 0,
      totalTokens: 1_000_000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    });

    provider.pushState();

    expect(snapshots().at(-1).data.cacheHit).toEqual(turnEnds[1]!.usage);
  });

  it("drops the figures when the latest response ended with an error, and shows the next response again", async () => {
    const { session, turnEnds, snapshots } = await openSession();
    faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
    await session.prompt("hello");
    await session.prompt("hello again");
    const entriesBefore = assistantEntries(session).length;
    const countBefore = snapshots().length;

    faux.setResponses([]);
    await session.prompt("a prompt nothing answers");

    expect(assistantEntries(session), "one error response, no retry").toHaveLength(
      entriesBefore + 1,
    );
    const errored = turnEnds[2]!;
    expect(errored.stopReason).toBe("error");
    expect(
      errored.usage,
      "the error response reports usage that differs from the response before",
    ).not.toEqual(turnEnds[1]!.usage);
    expect(
      errored.usage.input + errored.usage.cacheRead + errored.usage.cacheWrite,
      "the error response has non-zero usage",
    ).toBeGreaterThan(0);
    expect(errored.count).toBeGreaterThan(countBefore);
    expect(errored.pushed).toBeUndefined();

    faux.setResponses([fauxAssistantMessage("three")]);
    await session.prompt("one more");

    expect(turnEnds[3]!.stopReason).toBe("stop");
    expect(turnEnds[3]!.pushed).toEqual(turnEnds[3]!.usage);
  });

  it("hides the figures after a compaction until a new response arrives", async () => {
    const { session, provider, turnEnds, snapshots } = await openSession();
    faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
    await session.prompt("hello");
    provider.pushState();
    expect(snapshots().at(-1).data.cacheHit, "shown before the compaction").toEqual(
      turnEnds[0]!.usage,
    );

    const firstEntry = firstUserEntryId(session);
    session.sessionManager.appendCompaction("summary", firstEntry, 1000);
    provider.pushState();
    expect(snapshots().at(-1).data.cacheHit).toBeUndefined();

    await session.prompt("after the compaction");

    expect(snapshots().at(-1).data.cacheHit).toEqual(turnEnds[1]!.usage);
  });

  it("hides the figures after a context edit until a new response arrives", async () => {
    const { session, provider, turnEnds, snapshots } = await openSession();
    faux.setResponses([fauxAssistantMessage("one")]);
    await session.prompt("hello");
    provider.pushState();
    expect(snapshots().at(-1).data.cacheHit, "shown before the edit").toEqual(turnEnds[0]!.usage);

    const firstEntry = firstUserEntryId(session);
    session.sessionManager.appendContextEdit(firstEntry, { content: "edited" });
    provider.pushState();

    expect(snapshots().at(-1).data.cacheHit).toBeUndefined();
  });
});
