import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore, fauxProvider } from "@earendil-works/pi-ai";
import { ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

const config = vi.hoisted(() => new Map<string, unknown>());

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({ dispose: () => {}, dismissOverlaysOn: () => {} }),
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
    getConfiguration: () => ({ get: (key: string) => config.get(key), inspect: () => undefined }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@gigamori/pi-subagent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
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
const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

const BROKEN_JSON = '{ "providers": ';
const BROKEN_SCHEMA = JSON.stringify({ providers: 5 });
const VALID_MODELS = JSON.stringify({ providers: {} });

let root: string;
let cwd: string;
let agentDir: string;
let modelsPath: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "services-diagnostics-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  modelsPath = join(agentDir, "models.json");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1", name: "Faux Model" }] });
  config.clear();
  vi.mocked(vscode.window.showWarningMessage).mockClear();
  vi.mocked(vscode.window.showErrorMessage).mockClear();
  (vscode.workspace as any).workspaceFolders = [];
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

async function openProvider(modelsJson: string): Promise<any> {
  writeFileSync(modelsPath, modelsJson);
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.modelRuntime = runtime;
  provider.modelRegistry = {
    unregisterProvider: vi.fn(),
    getAvailable: async () => [...faux.models],
  };
  provider.settingsManager = SettingsManager.create(cwd, agentDir);
  provider.sessionCwd = cwd;
  provider.servicesConfig = {
    cwd,
    projectTrusted: false,
    settingsManager: provider.settingsManager,
    modelRuntime: runtime,
    generation: 0,
  };
  provider.buildMainExtensionFactories = () => [];
  provider.resolveInheritedChildEntries = async () => {};
  provider.buildSubagentTool = () => undefined;
  provider.pushState = () => {};
  provider.pushMessages = () => {};
  provider.pushCommandList = () => {};
  provider.pushCommandListForActive = () => {};
  provider.checkpointManager = {
    updateGitBranch: vi.fn(),
    loadCheckpoints: vi.fn(),
    validateCheckpoints: vi.fn(),
    rebuildToolCheckpointMapFromHistory: vi.fn(),
    pushToolCheckpointMap: vi.fn(),
    isCheckpointEnabled: () => false,
    getCheckpoints: () => [],
  };
  return provider;
}

async function openTab(provider: any): Promise<void> {
  await provider.newSession();
  await new Promise((resolve) => setTimeout(resolve, 20));
}

function shownModelsJsonWarnings(): string[] {
  return vi
    .mocked(vscode.window.showWarningMessage)
    .mock.calls.map((call) => String(call[0]))
    .filter((message) => message.startsWith("models.json error:"));
}

describe("what a main session's services build reports reaches the user", () => {
  it("shows the models.json warning once for two sessions created on the same broken file", async () => {
    const provider = await openProvider(BROKEN_JSON);

    await openTab(provider);
    await openTab(provider);

    expect(provider.sessionTabRegistry.sessionRegistry.size).toBe(2);
    const shown = shownModelsJsonWarnings();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain("Failed to parse models.json");
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it("shows another models.json error when the file is broken in another way", async () => {
    const provider = await openProvider(BROKEN_JSON);
    await openTab(provider);

    writeFileSync(modelsPath, BROKEN_SCHEMA);
    await openTab(provider);

    const shown = shownModelsJsonWarnings();
    expect(shown).toHaveLength(2);
    expect(shown[0]).toContain("Failed to parse models.json");
    expect(shown[1]).toContain("Invalid models.json schema");
  });

  it("shows the unchanged warning again for the first session built after a /reload", async () => {
    const provider = await openProvider(BROKEN_JSON);
    await openTab(provider);
    expect(shownModelsJsonWarnings()).toHaveLength(1);

    await provider.reloadSession();
    await openTab(provider);

    expect(shownModelsJsonWarnings()).toHaveLength(2);
  });

  it("shows nothing when models.json parses", async () => {
    const provider = await openProvider(VALID_MODELS);

    await openTab(provider);
    await openTab(provider);

    expect(provider.sessionTabRegistry.sessionRegistry.size).toBe(2);
    expect(shownModelsJsonWarnings()).toEqual([]);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it("fails a session creation with its own error only, without the diagnostics", async () => {
    const provider = await openProvider(BROKEN_JSON);
    provider.createSessionFromServices = vi.fn(async () => {
      throw new Error("session failed");
    });

    await expect(
      provider.createMainSession({ sessionManager: SessionManager.inMemory(cwd) }),
    ).rejects.toThrow("session failed");

    expect(shownModelsJsonWarnings()).toEqual([]);
  });
});
