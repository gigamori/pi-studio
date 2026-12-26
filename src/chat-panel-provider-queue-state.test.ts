import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore, fauxProvider } from "@earendil-works/pi-ai";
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
  root = mkdtempSync(join(tmpdir(), "queue-state-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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
  };
  provider.sessionTabRegistry.sessionRegistry.set(entry.sessionId, entry);
  (provider.sessionTabRegistry as any)._activeSessionId = entry.sessionId;
  const sidebar = vi.fn();
  const editor = vi.fn();
  provider.surfaces.set("surface-sidebar", {
    id: "surface-sidebar",
    host: { webview: { postMessage: sidebar } },
    subscriptions: [],
    initSeen: false,
    kind: "sidebar",
  });
  provider.sidebarSurfaceId = "surface-sidebar";
  provider.surfaces.set("surface-editor", {
    id: "surface-editor",
    host: { webview: { postMessage: editor } },
    subscriptions: [],
    initSeen: false,
    kind: "editor",
    sessionId: session.sessionId,
  });
  provider.editorSurfaceBySession.set(session.sessionId, "surface-editor");
  session.subscribe(provider.createSessionSubscriber(entry));

  const posted = (fn: ReturnType<typeof vi.fn>, kind: string) =>
    fn.mock.calls.map((call: any[]) => call[0]).filter((m: any) => m.kind === kind);
  return { session, provider, sidebar, editor, posted };
}

describe("the queued messages reach the face", () => {
  it("announces the queue to the faces that show the session whenever it changes", async () => {
    const { session, sidebar, editor, posted } = await openSession();

    await session.steer("fix the build");
    await session.followUp("then write the docs");
    session.clearQueue();

    for (const fn of [sidebar, editor]) {
      expect(posted(fn, "queue_state")).toEqual([
        { kind: "queue_state", steering: ["fix the build"], followUp: [] },
        { kind: "queue_state", steering: ["fix the build"], followUp: ["then write the docs"] },
        { kind: "queue_state", steering: [], followUp: [] },
      ]);
    }
  });

  it("shows a queued skill or subagent command as the command that was typed", async () => {
    const { session, sidebar, posted } = await openSession();

    await session.steer(
      '<skill name="plan" location="/skills/plan/SKILL.md">\nbody\n</skill>\n\nship it',
    );

    expect(posted(sidebar, "queue_state").at(-1)).toEqual({
      kind: "queue_state",
      steering: ["/plan ship it"],
      followUp: [],
    });
  });

  it("carries the queue in the snapshot so a face that switches to the session sees it", async () => {
    const { session, provider, sidebar, posted } = await openSession();
    provider.pushState({ to: "surface", surfaceId: "surface-sidebar" });
    expect(posted(sidebar, "snapshot").at(-1).data.queue).toBeUndefined();

    await session.steer("fix the build");
    await session.followUp("then write the docs");
    provider.pushState({ to: "surface", surfaceId: "surface-sidebar" });

    expect(posted(sidebar, "snapshot").at(-1).data.queue).toEqual({
      steering: ["fix the build"],
      followUp: ["then write the docs"],
    });

    session.clearQueue();
    provider.pushState({ to: "surface", surfaceId: "surface-sidebar" });
    expect(posted(sidebar, "snapshot").at(-1).data.queue).toBeUndefined();
  });
});
