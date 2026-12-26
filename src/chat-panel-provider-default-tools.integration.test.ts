import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  AgentSession as AgentSessionClass,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { DEFAULT_TOOL_NAMES } from "./default-tools-sync.ts";

const config = vi.hoisted(() => new Map<string, unknown>());

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({
    dispose: () => {},
    dismissOverlaysOn: () => {},
    notify: () => {},
    confirm: async () => true,
  }),
  createStubTheme: () => ({}),
}));

vi.mock("./extensions/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./extensions/index.ts")>()),
  getEnabledExtensionFactories: () => [],
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showQuickPick: vi.fn(),
    showOpenDialog: vi.fn(),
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

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

const TIMEOUT_MS = 30_000;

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
let savedOffline: string | undefined;
let faux: ReturnType<typeof fauxProvider>;
let createdProviders: any[];

function writeSettings(settings: Record<string, unknown>): void {
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ retry: { baseDelayMs: 1 }, cacheWarming: "off", ...settings }),
  );
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "default-tools-int-")));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  writeSettings({});
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_OFFLINE = "1";
  faux = fauxProvider({ provider: "zai", api: "zai-faux-api", models: [{ id: "faux-a" }] });
  config.clear();
  createdProviders = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const provider of createdProviders) {
    for (const entry of provider.sessionTabRegistry.sessionRegistry.values()) {
      entry.session.dispose();
    }
  }
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
  for (let attempt = 0; attempt < 10; attempt++) {
    rmSync(root, { recursive: true, force: true });
    if (!existsSync(root)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
});

interface Tab {
  provider: any;
  session: AgentSession;
}

async function openTab(): Promise<Tab> {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  createdProviders.push(provider);
  provider.modelRuntime = runtime;
  provider.modelRegistry = {
    unregisterProvider: vi.fn(),
    getRegisteredNativeProvider: () => undefined,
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
  await provider.rebuildSessionServices();
  await provider.newSession();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const session: AgentSession = provider.sessionTabRegistry.activeEntry.session;
  await session.setModel(faux.getModel());
  return { provider, session };
}

function activeSession(tab: Tab): AgentSession {
  return tab.provider.sessionTabRegistry.activeEntry.session;
}

async function converse(session: AgentSession, ...texts: string[]): Promise<void> {
  faux.setResponses(texts.map(() => async () => fauxAssistantMessage("done")));
  for (const text of texts) await session.prompt(text);
}

function systemMessages(session: AgentSession): any[] {
  return session.sessionManager
    .getBranch()
    .flatMap((entry: any) =>
      entry.type === "message" && entry.message.role === "system" ? [entry.message] : [],
    );
}

function recordRemoval(session: AgentSession, ...names: string[]): void {
  session.sessionManager.appendMessage({
    role: "system",
    content: "",
    toolsRemoved: names.map((name) => ({ name })),
    timestamp: Date.now(),
  } as any);
}

function userEntryIds(session: AgentSession): string[] {
  return session.sessionManager
    .getEntries()
    .filter((e: any) => e.type === "message" && e.message.role === "user")
    .map((e: any) => e.id);
}

async function reopen(tab: Tab, sessionManager: SessionManager): Promise<AgentSession> {
  const { session } = await tab.provider.createMainSessionQueued({
    sessionManager,
    model: faux.getModel(),
  });
  return session;
}

describe("defaultTools in sessions the host opens, reloads and rebuilds", () => {
  it(
    "starts a session with no record on defaultTools and adds nothing to it",
    async () => {
      writeSettings({ defaultTools: ["read", "grep", "not_a_tool"] });
      const setActive = vi.spyOn(AgentSessionClass.prototype, "setActiveToolsByName");
      const tab = await openTab();
      expect(setActive).not.toHaveBeenCalled();
      expect(tab.session.getActiveToolNames()).toEqual(expect.arrayContaining(["read", "grep"]));
      expect(tab.session.getActiveToolNames()).not.toContain("bash");
      expect(systemMessages(tab.session)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "keeps pi's built-in default when defaultTools is not set",
    async () => {
      const tab = await openTab();
      expect(tab.session.getActiveToolNames()).toEqual(
        expect.arrayContaining([...DEFAULT_TOOL_NAMES]),
      );
      expect(tab.session.getActiveToolNames()).not.toContain("grep");
    },
    TIMEOUT_MS,
  );

  it(
    "activates a defaultTools name the record never mentioned when the session is opened again",
    async () => {
      const tab = await openTab();
      await converse(tab.session, "first");
      expect(systemMessages(tab.session).length).toBeGreaterThan(0);
      expect(tab.session.getActiveToolNames()).not.toContain("grep");
      writeSettings({ defaultTools: ["+grep", "+find"] });
      await tab.provider.settingsManager.reload();
      const reopened = await reopen(tab, tab.session.sessionManager as SessionManager);
      expect(reopened.getActiveToolNames()).toEqual(
        expect.arrayContaining(["read", "bash", "edit", "write", "grep", "find"]),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "does not activate a name the record removed",
    async () => {
      const tab = await openTab();
      await converse(tab.session, "first");
      recordRemoval(tab.session, "bash");
      writeSettings({ defaultTools: ["+grep"] });
      await tab.provider.settingsManager.reload();
      const reopened = await reopen(tab, tab.session.sessionManager as SessionManager);
      const active = reopened.getActiveToolNames();
      expect(active).toContain("grep");
      expect(active).toEqual(expect.arrayContaining(["read", "edit", "write"]));
      expect(active).not.toContain("bash");
    },
    TIMEOUT_MS,
  );

  it(
    "does not activate a name the record only removed and never added",
    async () => {
      writeSettings({ defaultTools: ["read", "edit", "write"] });
      const tab = await openTab();
      await converse(tab.session, "first");
      recordRemoval(tab.session, "bash");
      writeSettings({ defaultTools: ["read", "bash", "edit", "write"] });
      await tab.provider.settingsManager.reload();
      const reopened = await reopen(tab, tab.session.sessionManager as SessionManager);
      expect(reopened.getActiveToolNames()).not.toContain("bash");
    },
    TIMEOUT_MS,
  );

  it(
    "does not activate a name the record added and a later record removed, though defaultTools lists it",
    async () => {
      const tab = await openTab();
      await converse(tab.session, "first");
      recordRemoval(tab.session, "edit");
      const reopened = await reopen(tab, tab.session.sessionManager as SessionManager);
      expect(reopened.getActiveToolNames()).not.toContain("edit");
    },
    TIMEOUT_MS,
  );

  it(
    "activates the names the record never mentioned after a move in the session tree",
    async () => {
      const tab = await openTab();
      await converse(tab.session, "first", "second", "third");
      writeSettings({ defaultTools: ["+grep"] });
      await tab.provider.settingsManager.reload();
      expect(tab.session.getActiveToolNames()).not.toContain("grep");
      const [, second] = userEntryIds(tab.session);
      const moved = await tab.provider.handleTreeNavigate("", second, false);
      expect(moved).toBe(true);
      expect(activeSession(tab)).toBe(tab.session);
      expect(tab.session.getActiveToolNames()).toContain("grep");
    },
    TIMEOUT_MS,
  );

  it(
    "drops a name that is active but not in the record when the session moves in its tree, without the host's help",
    async () => {
      const tab = await openTab();
      await converse(tab.session, "first", "second", "third");
      writeSettings({ defaultTools: ["+grep"] });
      await tab.provider.settingsManager.reload();
      expect(await tab.provider.applyDefaultToolsToOpenSessions()).toEqual(["grep"]);
      expect(tab.session.getActiveToolNames()).toContain("grep");
      const [, second] = userEntryIds(tab.session);
      await tab.session.navigateTree(second as string, { summarize: false });
      expect(tab.session.getActiveToolNames()).not.toContain("grep");
    },
    TIMEOUT_MS,
  );

  it(
    "keeps a name defaultTools added and the record never mentioned active across a move in the session tree",
    async () => {
      const tab = await openTab();
      await converse(tab.session, "first", "second", "third");
      writeSettings({ defaultTools: ["+grep"] });
      await tab.provider.settingsManager.reload();
      expect(await tab.provider.applyDefaultToolsToOpenSessions()).toEqual(["grep"]);
      const [, second] = userEntryIds(tab.session);
      expect(await tab.provider.handleTreeNavigate("", second, false)).toBe(true);
      expect(tab.session.getActiveToolNames()).toContain("grep");
    },
    TIMEOUT_MS,
  );

  it(
    "activates after a move in the session tree a name added in settings that the record had removed",
    async () => {
      writeSettings({ defaultTools: ["read", "edit", "write"] });
      const tab = await openTab();
      await converse(tab.session, "first");
      recordRemoval(tab.session, "bash");
      await converse(tab.session, "second", "third");
      writeSettings({ defaultTools: ["read", "bash", "edit", "write"] });
      await tab.provider.settingsManager.reload();
      expect(tab.session.getActiveToolNames()).not.toContain("bash");
      const third = userEntryIds(tab.session)[2];
      expect(await tab.provider.handleTreeNavigate("", third, false)).toBe(true);
      expect(tab.session.getActiveToolNames()).toContain("bash");
    },
    TIMEOUT_MS,
  );

  it(
    "activates the names added in settings when the session is reloaded, though its settings were reloaded elsewhere first",
    async () => {
      const tab = await openTab();
      writeSettings({ defaultTools: ["+grep"] });
      await tab.provider.settingsManager.reload();
      expect(tab.session.getActiveToolNames()).not.toContain("grep");
      await tab.provider.reloadSession(tab.session.sessionId);
      expect(activeSession(tab).getActiveToolNames()).toContain("grep");
    },
    TIMEOUT_MS,
  );

  it(
    "continues the baseline of a session rebuilt on new services, so a name added since is activated",
    async () => {
      writeSettings({ defaultTools: ["read", "edit", "write"] });
      const tab = await openTab();
      await converse(tab.session, "first");
      recordRemoval(tab.session, "bash");
      expect(tab.session.sessionFile && existsSync(tab.session.sessionFile)).toBeTruthy();
      writeSettings({ defaultTools: ["read", "bash", "edit", "write"] });
      await tab.provider.settingsManager.reload();
      await tab.provider.regenerateSessionWithNewServices(tab.session.sessionId);
      const rebuilt = activeSession(tab);
      expect(rebuilt).not.toBe(tab.session);
      expect(rebuilt.getActiveToolNames()).toContain("bash");
    },
    TIMEOUT_MS,
  );

  it(
    "activates in a rebuilt session the names its record never mentioned",
    async () => {
      const tab = await openTab();
      await converse(tab.session, "first");
      writeSettings({ defaultTools: ["+grep"] });
      await tab.provider.settingsManager.reload();
      await tab.provider.regenerateSessionWithNewServices(tab.session.sessionId);
      const rebuilt = activeSession(tab);
      expect(rebuilt).not.toBe(tab.session);
      expect(rebuilt.getActiveToolNames()).toContain("grep");
    },
    TIMEOUT_MS,
  );

  it(
    "applies the names added in settings to every open session and returns the ones that became active",
    async () => {
      const tab = await openTab();
      await tab.provider.newSession();
      const sessions = [...tab.provider.sessionTabRegistry.sessionRegistry.values()].map(
        (entry: any) => entry.session as AgentSession,
      );
      expect(sessions).toHaveLength(2);
      writeSettings({ defaultTools: ["+grep", "+not_a_tool"] });
      await tab.provider.settingsManager.reload();
      const activated = await tab.provider.applyDefaultToolsToOpenSessions();
      expect(activated).toEqual(["grep"]);
      for (const session of sessions) expect(session.getActiveToolNames()).toContain("grep");
      expect(await tab.provider.applyDefaultToolsToOpenSessions()).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "activates the names a Default tools write of the settings panel adds, and reports them on the outcome",
    async () => {
      const tab = await openTab();
      expect(tab.session.getActiveToolNames()).not.toContain("grep");
      const outcome = await tab.provider
        .getSettingsPanelController()
        .write("defaultTools", { kind: "tool-list", edit: { op: "add", entry: "+grep" } });
      expect(outcome.ok).toBe(true);
      expect(outcome.activated).toEqual(["grep"]);
      expect(tab.session.getActiveToolNames()).toContain("grep");
    },
    TIMEOUT_MS,
  );

  it(
    "does not deactivate a name removed from defaultTools in an open session",
    async () => {
      writeSettings({ defaultTools: ["+grep"] });
      const tab = await openTab();
      expect(tab.session.getActiveToolNames()).toContain("grep");
      writeSettings({});
      await tab.provider.settingsManager.reload();
      expect(await tab.provider.applyDefaultToolsToOpenSessions()).toEqual([]);
      expect(tab.session.getActiveToolNames()).toContain("grep");
    },
    TIMEOUT_MS,
  );

  it(
    "skips a session that throws and applies the others",
    async () => {
      const tab = await openTab();
      await tab.provider.newSession();
      const [first, second] = [...tab.provider.sessionTabRegistry.sessionRegistry.values()].map(
        (entry: any) => entry.session as AgentSession,
      ) as [AgentSession, AgentSession];
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(first, "setActiveToolsByName").mockImplementation(() => {
        throw new Error("closing");
      });
      writeSettings({ defaultTools: ["+grep"] });
      await tab.provider.settingsManager.reload();
      expect(await tab.provider.applyDefaultToolsToOpenSessions()).toEqual(["grep"]);
      expect(second.getActiveToolNames()).toContain("grep");
      expect(first.getActiveToolNames()).not.toContain("grep");
    },
    TIMEOUT_MS,
  );
});
