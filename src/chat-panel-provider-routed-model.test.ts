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
  root = mkdtempSync(join(tmpdir(), "routed-model-"));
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

async function openSession(selection: "virtual" | "physical") {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const physical = faux.getModel();
  runtime.registerVirtualModel({
    provider: "router",
    id: "auto",
    name: "Auto",
    route: () => ({ model: physical, thinkingLevel: "off" }),
  });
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
    model: selection === "virtual" ? runtime.getModel("router", "auto") : physical,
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
  return { session, provider, physical, snapshots };
}

describe("the snapshot carries the model a virtual model routed to", () => {
  it("names the physical model that answered once a turn has ended, next to the virtual selection", async () => {
    const { session, physical, snapshots } = await openSession("virtual");
    faux.setResponses([fauxAssistantMessage("done")]);

    await session.prompt("hello");

    const last = snapshots().at(-1);
    expect(last, "turn_end pushes a snapshot").toBeDefined();
    expect(last.data.model).toMatchObject({ provider: "router", id: "auto" });
    expect(last.data.routedModel).toEqual({ provider: "faux", id: physical.id });
  });

  it("has no routed model in a new session until the virtual model has answered", async () => {
    const { session, provider, physical, snapshots } = await openSession("virtual");
    faux.setResponses([fauxAssistantMessage("done")]);

    provider.pushState();
    const before = snapshots().at(-1);
    await session.prompt("hello");
    const after = snapshots().at(-1);

    expect(before.data.model).toMatchObject({ provider: "router", id: "auto" });
    expect(before.data.routedModel).toBeUndefined();
    expect(after.data.routedModel).toEqual({ provider: "faux", id: physical.id });
  });

  it("names a routed model for a virtual selection and none for a physical selection that answered the same way", async () => {
    const virtual = await openSession("virtual");
    const direct = await openSession("physical");
    faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);

    await virtual.session.prompt("hello");
    await direct.session.prompt("hello");

    expect(virtual.snapshots().at(-1).data.routedModel).toEqual({
      provider: "faux",
      id: virtual.physical.id,
    });
    expect(direct.snapshots().at(-1).data.model).toMatchObject({
      provider: "faux",
      id: direct.physical.id,
    });
    expect(direct.snapshots().at(-1).data.routedModel).toBeUndefined();
  });

  it("drops the routed model when the session switches to a physical model", async () => {
    const { session, provider, physical, snapshots } = await openSession("virtual");
    faux.setResponses([fauxAssistantMessage("done")]);
    await session.prompt("hello");
    expect(snapshots().at(-1).data.routedModel).toEqual({ provider: "faux", id: physical.id });

    await session.setModel(physical);
    provider.pushState();

    const last = snapshots().at(-1);
    expect(last.data.model).toMatchObject({ provider: "faux", id: physical.id });
    expect(last.data.routedModel).toBeUndefined();
  });
});
