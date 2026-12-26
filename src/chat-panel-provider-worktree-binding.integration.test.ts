import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitTemplate } from "./git-template-test-support.ts";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  getCurrentSystemPrompt,
} from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { CheckpointManager } from "./checkpoint-manager.ts";
import { autoCheckpointExtension } from "./extensions/auto-checkpoint.ts";
import { collectGitState } from "./extensions/git-state.ts";
import { createWorktreeBindingExtension } from "./extensions/worktree-binding.ts";
import {
  BIND_TITLES,
  OWN_REPO_TITLE,
  WORKTREE_BINDING_CUSTOM_TYPE,
  isSamePath,
  ownRepoMessage,
  readSessionBinding,
} from "./extensions/worktree-binding-core.ts";
import { WorktreeBindingRegistry } from "./extensions/worktree-binding-registry.ts";
import { platform, registerPlatform, type Platform } from "./core/platform.ts";

const config = vi.hoisted(() => new Map<string, unknown>());
const captured = vi.hoisted(() => ({ args: [] as unknown[][] }));
const ui = vi.hoisted(() => ({
  notices: [] as { message: string; type?: string }[],
  confirms: [] as { title: string; message: string }[],
  confirmAnswer: true,
}));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({
    dispose: () => {},
    dismissOverlaysOn: () => {},
    notify: (message: string, type?: string) => {
      ui.notices.push({ message, type });
    },
    confirm: async (title: string, message: string) => {
      ui.confirms.push({ title, message });
      return ui.confirmAnswer;
    },
  }),
  createStubTheme: () => ({}),
}));

vi.mock("./extensions/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./extensions/index.ts")>()),
  getEnabledExtensionFactories: (...args: unknown[]) => {
    captured.args.push(args);
    return [];
  },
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

function git(cwd: string, ...args: string[]): void {
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, stdio: ["ignore", "pipe", "pipe"] },
  );
}

const template = gitTemplate(
  (dir) => {
    git(dir, "init", "-q");
    git(dir, "config", "core.autocrlf", "false");
    git(dir, "commit", "-q", "--allow-empty", "-m", "first");
  },
  { prefix: "worktree-binding-int-template-" },
);

afterAll(() => {
  template.dispose();
});

let root: string;
let cwd: string;
let agentDir: string;
let main: string;
let linked: string;
let commonDir: string;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
let faux: ReturnType<typeof fauxProvider>;
let createdProviders: any[];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-binding-int-")));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  main = join(cwd, "main");
  linked = join(cwd, "wt", "b");
  commonDir = join(main, ".git");
  mkdirSync(main, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ retry: { baseDelayMs: 1 }, cacheWarming: "off" }),
  );
  template.copyTo(main);
  git(main, "worktree", "add", "-q", "-b", "b", linked);
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_OFFLINE = "1";
  faux = fauxProvider({ provider: "zai", api: "zai-faux-api", models: [{ id: "faux-a" }] });
  config.clear();
  captured.args.length = 0;
  createdProviders = [];
  ui.notices.length = 0;
  ui.confirms.length = 0;
  ui.confirmAnswer = true;
});

afterEach(async () => {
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
  registry: WorktreeBindingRegistry;
}

async function openTab(
  options: {
    autoCheckpoint?: boolean;
    countUncommitted?: (root: string) => Promise<number | undefined>;
  } = {},
): Promise<Tab> {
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
  const realBuild = (provider as any).buildMainExtensionFactories.bind(provider);
  provider.buildMainExtensionFactories = (...args: unknown[]) => {
    realBuild(...args);
    const wired = captured.args.at(-1) ?? [];
    const factories = [
      createWorktreeBindingExtension({
        context: "main",
        registry: wired[19] as WorktreeBindingRegistry,
        countUncommitted: options.countUncommitted,
      }),
    ];
    if (options.autoCheckpoint) factories.push(autoCheckpointExtension(wired[3] as any));
    return factories;
  };
  provider.resolveInheritedChildEntries = async () => {};
  provider.buildSubagentTool = () => undefined;
  provider.pushState = () => {};
  provider.pushMessages = () => {};
  provider.pushCommandList = () => {};
  provider.pushCommandListForActive = () => {};
  if (options.autoCheckpoint) {
    config.set("gitCheckpoint.enabled", true);
    provider.confirmViaWebView = async () => null;
    provider.checkpointManager = new CheckpointManager(provider.createCheckpointHost());
  } else {
    provider.checkpointManager = {
      updateGitBranch: vi.fn(),
      loadCheckpoints: vi.fn(),
      validateCheckpoints: vi.fn(),
      rebuildToolCheckpointMapFromHistory: vi.fn(),
      pushToolCheckpointMap: vi.fn(),
      isCheckpointEnabled: () => false,
      getCheckpoints: () => [],
    };
  }
  await provider.rebuildSessionServices();
  await provider.newSession();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const session: AgentSession = provider.sessionTabRegistry.activeEntry.session;
  await session.setModel(faux.getModel());
  const wired = captured.args.at(-1) ?? [];
  return { provider, session, registry: wired[19] as WorktreeBindingRegistry };
}

function activeSession(tab: Tab): AgentSession {
  return tab.provider.sessionTabRegistry.activeEntry.session;
}

function bind(session: AgentSession, data: { root: string; commonDir: string } | { root: null }) {
  session.sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, data);
}

async function converse(session: AgentSession, ...texts: string[]): Promise<void> {
  faux.setResponses(texts.map(() => async () => fauxAssistantMessage("done")));
  for (const text of texts) await session.prompt(text);
}

function userEntryIds(session: AgentSession): string[] {
  return session.sessionManager
    .getEntries()
    .filter((e: any) => e.type === "message" && e.message.role === "user")
    .map((e: any) => e.id);
}

function bindingEntryCount(session: AgentSession): number {
  return session.sessionManager
    .getEntries()
    .filter((e: any) => e.type === "custom" && e.customType === WORKTREE_BINDING_CUSTOM_TYPE)
    .length;
}

describe("the worktree binding of a session across the host", () => {
  it(
    "registers every main session in the host's registry, bound or not",
    async () => {
      const tab = await openTab();
      expect(tab.registry).toBeInstanceOf(WorktreeBindingRegistry);
      expect(tab.registry.lookup(tab.session.sessionId)).toEqual({ kind: "none" });
      expect(tab.registry.toolWorkplace(tab.session.sessionId, cwd)).toBe(cwd);
    },
    TIMEOUT_MS,
  );

  it(
    "reads the binding of a session from its entries when it is looked up",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      expect(tab.registry.lookup(tab.session.sessionId)).toMatchObject({
        kind: "bound",
        root: linked,
        branch: "b",
      });
      expect(tab.registry.toolWorkplace(tab.session.sessionId, cwd)).toBe(linked);
    },
    TIMEOUT_MS,
  );

  it(
    "does not carry the binding into a session opened with a new session command",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      await tab.provider.newSession();
      const next = activeSession(tab);
      expect(next.sessionId).not.toBe(tab.session.sessionId);
      expect(readSessionBinding(next.sessionManager)).toBeUndefined();
      expect(tab.registry.lookup(next.sessionId)).toEqual({ kind: "none" });
    },
    TIMEOUT_MS,
  );

  it(
    "carries the binding into a session a handoff opens from the session it runs in",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      const entry = tab.provider.sessionTabRegistry.activeEntry;
      const result = await tab.provider.buildCommandContextActions(entry).newSession({
        parentSession: tab.session.sessionFile,
        setup: async (child: SessionManager) => {
          child.appendCustomEntry("session-lineage", {
            kind: "handoff",
            parentSessionId: tab.session.sessionId,
            parentSessionPath: tab.session.sessionFile,
            goal: "g",
          });
        },
      });
      expect(result.cancelled).toBe(false);
      const next = activeSession(tab);
      expect(next.sessionId).not.toBe(tab.session.sessionId);
      expect(readSessionBinding(next.sessionManager)).toEqual({ root: linked, commonDir });
      expect(tab.registry.lookup(next.sessionId)).toMatchObject({ kind: "bound", root: linked });
    },
    TIMEOUT_MS,
  );

  it(
    "does not carry the binding into a session an extension opens without a handoff lineage",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      const entry = tab.provider.sessionTabRegistry.activeEntry;
      const result = await tab.provider.buildCommandContextActions(entry).newSession();
      expect(result.cancelled).toBe(false);
      const next = activeSession(tab);
      expect(next.sessionId).not.toBe(tab.session.sessionId);
      expect(readSessionBinding(next.sessionManager)).toBeUndefined();
    },
    TIMEOUT_MS,
  );

  it(
    "does not carry the binding into the session ctx.newSession opens in place of the calling one",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      const entry = tab.provider.sessionTabRegistry.activeEntry;
      const withSession = vi.fn(async () => {});
      const result = await tab.provider
        .buildCommandContextActions(entry)
        .newSession({ withSession });
      expect(result.cancelled).toBe(false);
      expect(withSession).toHaveBeenCalledTimes(1);
      const next = activeSession(tab);
      expect(next.sessionId).not.toBe(tab.session.sessionId);
      expect(readSessionBinding(next.sessionManager)).toBeUndefined();
      expect(tab.registry.lookup(next.sessionId)).toEqual({ kind: "none" });
    },
    TIMEOUT_MS,
  );

  it(
    "writes no entry into a new session when the source session is not bound",
    async () => {
      const tab = await openTab();
      await tab.provider.newSession();
      expect(bindingEntryCount(activeSession(tab))).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "carries the binding into a fork that starts before the first message",
    async () => {
      const tab = await openTab();
      await converse(tab.session, "first", "second");
      bind(tab.session, { root: linked, commonDir });
      const [first] = userEntryIds(tab.session);
      const forked = await tab.provider.forkActiveSession(first, tab.session, {
        position: "before",
      });
      expect(forked).toBeDefined();
      expect(readSessionBinding(forked.sessionManager)).toEqual({ root: linked, commonDir });
    },
    TIMEOUT_MS,
  );

  it(
    "carries the binding into a fork whose copied entries end before the binding was written",
    async () => {
      const tab = await openTab();
      await converse(tab.session, "first", "second");
      bind(tab.session, { root: linked, commonDir });
      const [, second] = userEntryIds(tab.session);
      const forked = await tab.provider.forkActiveSession(second, tab.session, {
        position: "before",
      });
      expect(forked).toBeDefined();
      expect(forked.sessionManager.getEntries().some((e: any) => e.type === "message")).toBe(true);
      expect(readSessionBinding(forked.sessionManager)).toEqual({ root: linked, commonDir });
      const reopened = SessionManager.open(
        forked.sessionFile!,
        forked.sessionManager.getSessionDir(),
      );
      expect(readSessionBinding(reopened)).toEqual({ root: linked, commonDir });
    },
    TIMEOUT_MS,
  );

  it(
    "writes no second entry into a fork whose copied entries already carry the binding",
    async () => {
      const tab = await openTab();
      await converse(tab.session, "first");
      bind(tab.session, { root: linked, commonDir });
      await converse(tab.session, "second", "third");
      const [, , third] = userEntryIds(tab.session);
      const forked = await tab.provider.forkActiveSession(third, tab.session, {
        position: "before",
      });
      expect(forked).toBeDefined();
      expect(bindingEntryCount(forked)).toBe(1);
      expect(readSessionBinding(forked.sessionManager)).toEqual({ root: linked, commonDir });
    },
    TIMEOUT_MS,
  );

  it(
    "gives a fork no binding when the source was unbound after the fork point",
    async () => {
      const tab = await openTab();
      await converse(tab.session, "first");
      bind(tab.session, { root: linked, commonDir });
      await converse(tab.session, "second");
      bind(tab.session, { root: null });
      const [, second] = userEntryIds(tab.session);
      const forked = await tab.provider.forkActiveSession(second, tab.session, {
        position: "before",
      });
      expect(forked).toBeDefined();
      expect(readSessionBinding(forked.sessionManager)).toEqual({ root: null });
      expect(tab.registry.lookup(forked.sessionId)).toEqual({ kind: "none" });
    },
    TIMEOUT_MS,
  );

  it(
    "keeps the binding of a session that has no file when it is rebuilt on new services",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      expect(tab.session.sessionFile && existsSync(tab.session.sessionFile)).toBeFalsy();
      await tab.provider.regenerateSessionWithNewServices(tab.session.sessionId);
      const rebuilt = activeSession(tab);
      expect(rebuilt).not.toBe(tab.session);
      expect(readSessionBinding(rebuilt.sessionManager)).toEqual({ root: linked, commonDir });
      expect(tab.registry.lookup(rebuilt.sessionId)).toMatchObject({ kind: "bound", root: linked });
    },
    TIMEOUT_MS,
  );

  it(
    "takes the registry's child cleanup out of the process-wide set when every session is closed",
    async () => {
      const hubKey = Symbol.for("@gigamori/pi-child-session-core:session-cleanups");
      const hubSize = (): number => {
        const hub = (globalThis as Record<symbol, unknown>)[hubKey];
        return hub instanceof Set ? hub.size : 0;
      };
      const tab = await openTab();
      const before = hubSize();
      tab.registry.registerChild("child-1", () => ({ kind: "none" }), {});
      expect(hubSize()).toBe(before + 1);
      await tab.provider.closeAllSessions();
      expect(hubSize()).toBe(before);
    },
    TIMEOUT_MS,
  );
});

function nextEvent(session: AgentSession, match: (event: any) => boolean): Promise<void> {
  return new Promise((resolve) => {
    const off = session.subscribe((event: any) => {
      if (!match(event)) return;
      off();
      resolve();
    });
  });
}

describe("changing the binding of a session with /worktree", () => {
  let second: string;
  let third: string;
  let sentinel: string;

  beforeEach(() => {
    second = join(cwd, "wt", "b2");
    third = join(cwd, "wt", "b3");
    git(main, "worktree", "add", "-q", "-b", "b2", second);
    git(main, "worktree", "add", "-q", "-b", "b3", third);
    second = realpathSync.native(second);
    third = realpathSync.native(third);
    sentinel = join(root, "release").replaceAll(sep, "/");
  });

  function waitForSentinel(): string {
    return `n=0; while [ ! -f '${sentinel}' ]; do n=$((n+1)); [ $n -gt 600 ] && exit 1; sleep 0.05; done`;
  }

  function startBlockedTurn(tab: Tab) {
    const started = nextEvent(
      tab.session,
      (event) => event.type === "tool_execution_start" && event.toolName === "bash",
    );
    const settled = nextEvent(tab.session, (event) => event.type === "agent_settled");
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("bash", { command: waitForSentinel() }, { id: "wait-1" })],
        {
          stopReason: "toolUse",
        },
      ),
      fauxAssistantMessage(
        [fauxToolCall("write", { path: "out.txt", content: "turn" }, { id: "write-1" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("done"),
    ]);
    const run: Promise<void> = tab.provider.promptTracked(tab.session, "go");
    return { run, started, settled };
  }

  function expectBoundTo(session: AgentSession, expected: string): void {
    const data = readSessionBinding(session.sessionManager);
    expect(data && data.root !== null && isSamePath(data.root, expected)).toBe(true);
    expect(data && data.root !== null && isSamePath(data.commonDir, commonDir)).toBe(true);
  }

  function noticeText(): string {
    return ui.notices.map((notice) => notice.message).join("\n");
  }

  it(
    "writes nothing while the turn runs, and writes the binding when the turn settles",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      const before = bindingEntryCount(tab.session);
      const turn = startBlockedTurn(tab);
      await turn.started;

      await tab.session.prompt(`/worktree ${second}`);

      expect(noticeText()).toContain("after the current turn");
      expect(bindingEntryCount(tab.session)).toBe(before);
      expectBoundTo(tab.session, linked);
      writeFileSync(sentinel, "go");
      await turn.run;
      await turn.settled;

      expect(existsSync(join(linked, "out.txt"))).toBe(true);
      expect(existsSync(join(second, "out.txt"))).toBe(false);
      expect(existsSync(join(main, "out.txt"))).toBe(false);
      expect(bindingEntryCount(tab.session)).toBe(before + 1);
      expectBoundTo(tab.session, second);
    },
    TIMEOUT_MS,
  );

  it(
    "gives the next prompt the new worktree in its system prompt and in its calls",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      const turn = startBlockedTurn(tab);
      await turn.started;
      await tab.session.prompt(`/worktree ${second}`);
      writeFileSync(sentinel, "go");
      await turn.run;
      await turn.settled;

      const prompts: string[] = [];
      faux.setResponses([
        (context: any) => {
          prompts.push(getCurrentSystemPrompt(context.messages) ?? "");
          return fauxAssistantMessage(
            [fauxToolCall("write", { path: "next.txt", content: "next" }, { id: "write-2" })],
            { stopReason: "toolUse" },
          );
        },
        fauxAssistantMessage("done"),
      ]);
      await tab.provider.promptTracked(tab.session, "again");

      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain(`This session is bound to ${second}`);
      expect(existsSync(join(second, "next.txt"))).toBe(true);
      expect(existsSync(join(linked, "next.txt"))).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "writes the last of two requests made while the turn runs",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      const before = bindingEntryCount(tab.session);
      const turn = startBlockedTurn(tab);
      await turn.started;

      await tab.session.prompt(`/worktree ${second}`);
      await tab.session.prompt(`/worktree ${third}`);
      expect(bindingEntryCount(tab.session)).toBe(before);
      writeFileSync(sentinel, "go");
      await turn.run;
      await turn.settled;

      expect(bindingEntryCount(tab.session)).toBe(before + 1);
      expectBoundTo(tab.session, third);
      expect(tab.provider.deferredWorktreeBindings.size).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "writes a request made while the turn runs as an unbinding when it asks for none",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      const turn = startBlockedTurn(tab);
      await turn.started;

      await tab.session.prompt("/worktree none");
      writeFileSync(sentinel, "go");
      await turn.run;
      await turn.settled;

      expect(existsSync(join(linked, "out.txt"))).toBe(true);
      expect(readSessionBinding(tab.session.sessionManager)).toEqual({ root: null });
    },
    TIMEOUT_MS,
  );

  it(
    "writes the binding at once when the session is idle, although the host is sending the command",
    async () => {
      const tab = await openTab();
      const before = bindingEntryCount(tab.session);

      await tab.provider.promptTracked(tab.session, `/worktree ${third}`);

      expect(bindingEntryCount(tab.session)).toBe(before + 1);
      expectBoundTo(tab.session, third);
      expect(noticeText()).toContain("Bound to");
      expect(noticeText()).not.toContain("after the current turn");
      expect(tab.provider.deferredWorktreeBindings.size).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "keeps a request marked while the session is answering or compacting again, and writes it once it is not",
    async () => {
      const tab = await openTab();
      const id = tab.session.sessionId;
      tab.provider.deferredWorktreeBindings.set(id, { root: second, commonDir });
      let busy = true;
      Object.defineProperty(tab.session, "isStreaming", { get: () => busy, configurable: true });

      tab.provider.flushDeferredWorktreeBinding(id);
      expect(bindingEntryCount(tab.session)).toBe(0);
      expect(tab.provider.deferredWorktreeBindings.has(id)).toBe(true);

      busy = false;
      tab.provider.flushDeferredWorktreeBinding(id);
      expect(bindingEntryCount(tab.session)).toBe(1);
      expectBoundTo(tab.session, second);
      expect(tab.provider.deferredWorktreeBindings.size).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "carries a request still marked into the session that is rebuilt on new services",
    async () => {
      const tab = await openTab();
      tab.provider.deferredWorktreeBindings.set(tab.session.sessionId, {
        root: second,
        commonDir,
      });

      await tab.provider.regenerateSessionWithNewServices(tab.session.sessionId);

      expectBoundTo(activeSession(tab), second);
      expect(tab.provider.deferredWorktreeBindings.size).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "forgets a request marked for a session whose tab is closed",
    async () => {
      const tab = await openTab();
      tab.provider.deferredWorktreeBindings.set(tab.session.sessionId, { root: second, commonDir });
      tab.provider.dropSessionState(tab.session.sessionId);
      expect(tab.provider.deferredWorktreeBindings.size).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "binds nothing for a worktree outside the working directory, and says why",
    async () => {
      const tab = await openTab();
      const outside = join(root, "outside-wt");
      git(main, "worktree", "add", "-q", "-b", "outside", outside);
      await tab.provider.promptTracked(tab.session, `/worktree ${outside}`);
      await tab.provider.promptTracked(tab.session, `/worktree ${root}`);
      expect(bindingEntryCount(tab.session)).toBe(0);
      expect(noticeText()).toContain("is not under");
      expect(noticeText()).toContain("[worktree]");
    },
    TIMEOUT_MS,
  );
});

describe("the working place of a session's checkpoints across the host", () => {
  function commitFile(dir: string, name: string, text: string): void {
    writeFileSync(join(dir, name), text);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", name);
  }

  it(
    "takes an automatic checkpoint in the worktree the session is bound to",
    async () => {
      git(main, "config", "user.name", "t");
      git(main, "config", "user.email", "t@t");
      commitFile(linked, "a.txt", "one\n");
      const tab = await openTab({ autoCheckpoint: true });
      bind(tab.session, { root: linked, commonDir });
      writeFileSync(join(linked, "a.txt"), "changed in the worktree\n");
      faux.setResponses([
        fauxAssistantMessage(
          [fauxToolCall("write", { path: "out.txt", content: "x" }, { id: "w1" })],
          {
            stopReason: "toolUse",
          },
        ),
        fauxAssistantMessage("done"),
      ]);

      await tab.provider.promptTracked(tab.session, "go");

      const records = tab.provider.checkpointManager.getCheckpoints();
      expect(records, "one checkpoint is taken").toHaveLength(1);
      expect(isSamePath(records[0].repoRoot, linked), "it is taken in the bound worktree").toBe(
        true,
      );
      expect(isSamePath(records[0].gitCommonDir, commonDir)).toBe(true);
      const held = execFileSync("git", ["show", `${records[0].ref}:a.txt`], {
        cwd: linked,
        encoding: "utf8",
      });
      expect(held, "it holds the change made in the worktree").toBe("changed in the worktree\n");
    },
    TIMEOUT_MS,
  );

  it(
    "reads the binding of a session the registry does not know from its own entries",
    async () => {
      const tab = await openTab();
      const unregistered = SessionManager.inMemory(cwd);
      bind({ sessionManager: unregistered } as unknown as AgentSession, {
        root: linked,
        commonDir,
      });
      const id = unregistered.getSessionId();
      tab.provider.sessionTabRegistry.sessionRegistry.set(id, {
        session: { sessionManager: unregistered, dispose: () => {} },
      });

      expect(tab.registry.lookup(id), "the registry does not know it").toBeUndefined();
      const place = tab.provider.createCheckpointHost().sessionWorkplace(id);

      expect(place.kind).toBe("dir");
      expect(isSamePath(place.cwd, linked)).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "runs a session with no binding, and one the registry cannot find, in the window's directory",
    async () => {
      const tab = await openTab();
      const host = tab.provider.createCheckpointHost();

      expect(host.sessionWorkplace(tab.session.sessionId)).toEqual({ kind: "dir", cwd });
      expect(host.sessionWorkplace("no-such-session")).toEqual({ kind: "dir", cwd });
    },
    TIMEOUT_MS,
  );

  it(
    "gives a session whose bound worktree is gone no place to run in",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      rmSync(linked, { recursive: true, force: true });

      const place = tab.provider.createCheckpointHost().sessionWorkplace(tab.session.sessionId);

      expect(place.kind).toBe("stopped");
      expect(isSamePath(place.root, linked)).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "shows a session's tree the checkpoints of its own work tree and not those of another",
    async () => {
      git(main, "config", "user.name", "t");
      git(main, "config", "user.email", "t@t");
      commitFile(linked, "a.txt", "one\n");
      const tab = await openTab({ autoCheckpoint: true });
      await converse(tab.session, "hello");
      const manager = tab.provider.checkpointManager;
      const seed = (id: string, sessionId: string, repoRoot: string) => ({
        id,
        ref: `refs/pi-checkpoints/${id}`,
        stashSha: `sha-${id}`,
        origin: "manual",
        entryId: "",
        sessionId,
        headSha: "head",
        branchName: "main",
        createdAt: 1,
        repoRoot,
      });
      const lower = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
      manager.checkpoints = [
        seed("in-linked", "someone-else", lower(linked)),
        seed("in-main", "someone-else", lower(main)),
        seed("own-in-main", tab.session.sessionId, lower(main)),
      ];
      bind(tab.session, { root: linked, commonDir });

      const { nodes } = tab.provider.buildTreePayload(tab.session);
      const shown = JSON.stringify(nodes);

      expect(shown).toContain("in-linked");
      expect(shown).toContain("own-in-main");
      expect(shown, "a record of another work tree is not in the tree").not.toContain('"in-main"');
    },
    TIMEOUT_MS,
  );

  it(
    "filters the tree the dashboard opens by the session it belongs to, not by the active session",
    async () => {
      const tab = await openTab({ autoCheckpoint: true });
      const manager = tab.provider.checkpointManager;
      const other = SessionManager.inMemory(cwd);
      other.appendMessage({ role: "user", content: "hi", timestamp: 1 } as any);
      bind({ sessionManager: other } as unknown as AgentSession, { root: linked, commonDir });
      const otherId = other.getSessionId();
      tab.provider.sessionTabRegistry.sessionRegistry.set(otherId, {
        session: { sessionManager: other, dispose: () => {} },
      });
      const seed = (id: string, sessionId: string, repoRoot: string) => ({
        id,
        ref: `refs/pi-checkpoints/${id}`,
        stashSha: `sha-${id}`,
        origin: "manual",
        entryId: "",
        sessionId,
        headSha: "head",
        branchName: "main",
        createdAt: 1,
        repoRoot,
      });
      const lower = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
      manager.checkpoints = [
        seed("own-in-linked", otherId, lower(linked)),
        seed("active-in-main", tab.session.sessionId, lower(main)),
      ];
      expect(tab.session.sessionId, "the opened session is not the active one").not.toBe(otherId);

      const host = tab.provider.createSessionDashboardHost();
      const nodes = host.flattenTreeToDTO(other.getTree(), other.getLeafId(), other);
      const shown = JSON.stringify(nodes);

      expect(shown, "the opened session's own record is in its tree").toContain("own-in-linked");
      expect(shown, "a record of the active session in another work tree is not").not.toContain(
        "active-in-main",
      );
    },
    TIMEOUT_MS,
  );
});

const vscodeApi: any = await import("vscode");

describe("binding a chat to a worktree from the command palette", () => {
  let second: string;
  let sentinel: string;
  let savedPlatform: Platform;

  beforeEach(() => {
    second = join(cwd, "wt", "b2");
    git(main, "worktree", "add", "-q", "-b", "b2", second);
    second = realpathSync.native(second);
    sentinel = join(root, "release").replaceAll(sep, "/");
    savedPlatform = platform();
    registerPlatform({
      ...savedPlatform,
      ui: {
        ...savedPlatform.ui,
        notify: (level: string, message: string) => {
          ui.notices.push({ message, type: level });
        },
      },
    });
    vscodeApi.window.showQuickPick.mockReset();
    vscodeApi.window.showOpenDialog.mockReset();
    vscodeApi.window.showWarningMessage.mockReset();
  });

  afterEach(() => {
    registerPlatform(savedPlatform);
  });

  function noticeText(): string {
    return ui.notices.map((notice) => notice.message).join("\n");
  }

  function pickRoot(expected: string): void {
    vscodeApi.window.showQuickPick.mockImplementationOnce(async (items: any[]) =>
      items.find((item) => item.detail !== undefined && isSamePath(item.detail, expected)),
    );
  }

  function pickLabel(label: string): void {
    vscodeApi.window.showQuickPick.mockImplementationOnce(async (items: any[]) =>
      items.find((item) => item.label === label),
    );
  }

  function expectBoundTo(session: AgentSession, expected: string): void {
    const data = readSessionBinding(session.sessionManager);
    expect(data && data.root !== null && isSamePath(data.root, expected)).toBe(true);
    expect(data && data.root !== null && isSamePath(data.commonDir, commonDir)).toBe(true);
  }

  function startBlockedTurn(tab: Tab) {
    const started = nextEvent(
      tab.session,
      (event) => event.type === "tool_execution_start" && event.toolName === "bash",
    );
    const settled = nextEvent(tab.session, (event) => event.type === "agent_settled");
    const wait = `n=0; while [ ! -f '${sentinel}' ]; do n=$((n+1)); [ $n -gt 600 ] && exit 1; sleep 0.05; done`;
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("bash", { command: wait }, { id: "wait-1" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage(
        [fauxToolCall("write", { path: "out.txt", content: "turn" }, { id: "write-1" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("done"),
    ]);
    const run: Promise<void> = tab.provider.promptTracked(tab.session, "go");
    return { run, started, settled };
  }

  it(
    "binds the chat to the worktree picked from the list, with no confirmation for a worktree of another repository",
    async () => {
      const tab = await openTab();
      pickRoot(linked);

      await tab.provider.bindChatToWorktree();

      expect(bindingEntryCount(tab.session)).toBe(1);
      expectBoundTo(tab.session, linked);
      expect(noticeText()).toContain("Bound to");
      expect(vscodeApi.window.showWarningMessage).not.toHaveBeenCalled();
    },
    TIMEOUT_MS,
  );

  it(
    "offers the worktrees under the working directory, an unbind choice and Browse, and marks the current one",
    async () => {
      const outside = join(root, "outside-wt");
      git(main, "worktree", "add", "-q", "-b", "outside", outside);
      const tab = await openTab();
      let offered: any[] = [];
      vscodeApi.window.showQuickPick.mockImplementationOnce(async (items: any[]) => {
        offered = items;
        return undefined;
      });

      await tab.provider.bindChatToWorktree();

      const details = offered.map((item) => item.detail).filter((d) => d !== undefined);
      const has = (dir: string) => details.some((d) => isSamePath(d, dir));
      expect(has(main)).toBe(true);
      expect(has(linked)).toBe(true);
      expect(has(second)).toBe(true);
      expect(has(realpathSync.native(outside))).toBe(false);
      expect(details).toHaveLength(3);
      const labels = offered.map((item) => item.label);
      expect(labels).toContain("Unbind (no worktree)");
      expect(labels).toContain("Browse…");
      expect(labels).toContain("wt/b");
      const mainItem = offered.find((item) => item.detail && isSamePath(item.detail, main));
      expect(mainItem.description).toContain("main checkout");
      expect(mainItem.description).not.toContain("current");

      pickRoot(linked);
      await tab.provider.bindChatToWorktree();
      vscodeApi.window.showQuickPick.mockImplementationOnce(async (items: any[]) => {
        offered = items;
        return undefined;
      });
      await tab.provider.bindChatToWorktree();

      const linkedItem = offered.find((item) => item.detail && isSamePath(item.detail, linked));
      expect(linkedItem.description).toContain("current");
      expect(linkedItem.description).toContain("branch b");
    },
    TIMEOUT_MS,
  );

  it(
    "binds nothing and says nothing when the list is dismissed",
    async () => {
      const tab = await openTab();
      vscodeApi.window.showQuickPick.mockResolvedValueOnce(undefined);

      await tab.provider.bindChatToWorktree();

      expect(bindingEntryCount(tab.session)).toBe(0);
      expect(ui.notices).toHaveLength(0);
      expect(vscodeApi.window.showWarningMessage).not.toHaveBeenCalled();
    },
    TIMEOUT_MS,
  );

  it(
    "unbinds the chat when the unbind choice is picked",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      pickLabel("Unbind (no worktree)");

      await tab.provider.bindChatToWorktree();

      expect(readSessionBinding(tab.session.sessionManager)).toEqual({ root: null });
      expect(noticeText()).toContain("Unbound");
    },
    TIMEOUT_MS,
  );

  it(
    "validates a folder chosen with Browse like a typed path, and binds a worktree root",
    async () => {
      const tab = await openTab();
      const browse = (fsPath: string | undefined) => {
        pickLabel("Browse…");
        vscodeApi.window.showOpenDialog.mockResolvedValueOnce(fsPath ? [{ fsPath }] : undefined);
      };

      browse(join(cwd, "wt"));
      await tab.provider.bindChatToWorktree();
      expect(noticeText()).toContain("not the root of a git worktree");
      expect(bindingEntryCount(tab.session)).toBe(0);

      ui.notices.length = 0;
      browse(root);
      await tab.provider.bindChatToWorktree();
      expect(noticeText()).toContain("is not under");
      expect(bindingEntryCount(tab.session)).toBe(0);

      ui.notices.length = 0;
      browse(undefined);
      await tab.provider.bindChatToWorktree();
      expect(ui.notices).toHaveLength(0);
      expect(bindingEntryCount(tab.session)).toBe(0);

      browse(linked);
      await tab.provider.bindChatToWorktree();
      expect(bindingEntryCount(tab.session)).toBe(1);
      expectBoundTo(tab.session, linked);
      expect(vscodeApi.window.showOpenDialog).toHaveBeenCalledWith(
        expect.objectContaining({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
          openLabel: "Bind",
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "waits for the turn to end before binding a chat that is answering",
    async () => {
      const tab = await openTab();
      bind(tab.session, { root: linked, commonDir });
      const before = bindingEntryCount(tab.session);
      const turn = startBlockedTurn(tab);
      await turn.started;
      pickRoot(second);

      await tab.provider.bindChatToWorktree();

      expect(noticeText()).toContain("after the current turn");
      expect(bindingEntryCount(tab.session)).toBe(before);
      writeFileSync(sentinel, "go");
      await turn.run;
      await turn.settled;

      expect(existsSync(join(linked, "out.txt"))).toBe(true);
      expect(existsSync(join(second, "out.txt"))).toBe(false);
      expect(bindingEntryCount(tab.session)).toBe(before + 1);
      expectBoundTo(tab.session, second);
    },
    TIMEOUT_MS,
  );

  it(
    "binds the chat of the active tab, not the first one",
    async () => {
      const tab = await openTab();
      const first = tab.session;
      await tab.provider.newSession();
      const next = activeSession(tab);
      expect(next.sessionId).not.toBe(first.sessionId);
      pickRoot(linked);

      await tab.provider.bindChatToWorktree();

      expect(bindingEntryCount(next)).toBe(1);
      expectBoundTo(next, linked);
      expect(bindingEntryCount(first)).toBe(0);
    },
    TIMEOUT_MS,
  );

  describe("when the working directory is itself a repository", () => {
    let own: string;
    let ownCommonDir: string;

    beforeEach(() => {
      git(cwd, "init", "-q");
      git(cwd, "config", "core.autocrlf", "false");
      git(cwd, "commit", "-q", "--allow-empty", "-m", "first");
      git(cwd, "worktree", "add", "-q", "-b", "own", join(cwd, "wt", "own"));
      own = realpathSync.native(join(cwd, "wt", "own"));
      ownCommonDir = realpathSync.native(join(cwd, ".git"));
    });

    it(
      "asks for confirmation first and binds nothing when it is refused",
      async () => {
        const tab = await openTab();
        pickRoot(own);
        vscodeApi.window.showWarningMessage.mockResolvedValueOnce(undefined);

        await tab.provider.bindChatToWorktree();

        expect(vscodeApi.window.showWarningMessage).toHaveBeenCalledWith(
          OWN_REPO_TITLE,
          { modal: true, detail: ownRepoMessage({ root: own, commonDir: ownCommonDir }) },
          "Bind",
        );
        expect(bindingEntryCount(tab.session)).toBe(0);
        expect(noticeText()).toContain("Binding cancelled");
      },
      TIMEOUT_MS,
    );

    it(
      "binds the worktree once the confirmation is accepted",
      async () => {
        const tab = await openTab();
        pickRoot(own);
        vscodeApi.window.showWarningMessage.mockResolvedValueOnce("Bind");

        await tab.provider.bindChatToWorktree();

        expect(bindingEntryCount(tab.session)).toBe(1);
        const data = readSessionBinding(tab.session.sessionManager);
        expect(data && data.root !== null && isSamePath(data.root, own)).toBe(true);
      },
      TIMEOUT_MS,
    );

    it(
      "asks with the same title and text as /worktree",
      async () => {
        const tab = await openTab();
        await tab.provider.promptTracked(tab.session, `/worktree ${own}`);
        expect(ui.confirms).toHaveLength(1);
        pickRoot(own);
        vscodeApi.window.showWarningMessage.mockResolvedValueOnce(undefined);

        await tab.provider.bindChatToWorktree();

        const call = vscodeApi.window.showWarningMessage.mock.calls[0];
        expect(call[0]).toBe(ui.confirms[0]!.title);
        expect(call[1].detail).toBe(ui.confirms[0]!.message);
      },
      TIMEOUT_MS,
    );
  });
});

describe("the binding shown for a session", () => {
  let second: string;
  let sentinel: string;

  beforeEach(() => {
    second = join(cwd, "wt", "b2");
    git(main, "worktree", "add", "-q", "-b", "b2", second);
    second = realpathSync.native(second);
    sentinel = join(root, "release").replaceAll(sep, "/");
  });

  function spyEvents(tab: Tab): any[] {
    const events: any[] = [];
    const original = tab.provider.postEvent.bind(tab.provider);
    tab.provider.postEvent = (target: unknown, event: any) => {
      events.push(event);
      return original(target, event);
    };
    return events;
  }

  const bindingMessages = (events: any[]) => events.filter((e) => e.kind === "session_bindings");
  const lastDisplay = (events: any[], sessionId: string): any =>
    bindingMessages(events).at(-1)?.bindings[sessionId];
  const lastTabsBindings = (events: any[]): Record<string, any> =>
    events.filter((e) => e.kind === "tabs").at(-1)?.bindings ?? {};

  async function turn(tab: Tab, ...calls: ReturnType<typeof fauxToolCall>[]): Promise<void> {
    faux.setResponses([
      ...(calls.length > 0 ? [fauxAssistantMessage(calls, { stopReason: "toolUse" })] : []),
      fauxAssistantMessage("done"),
    ]);
    const settled = nextEvent(tab.session, (event) => event.type === "agent_settled");
    await tab.session.prompt("go");
    await settled;
  }

  function startBlockedTurn(tab: Tab) {
    const started = nextEvent(
      tab.session,
      (event) => event.type === "tool_execution_start" && event.toolName === "bash",
    );
    const settled = nextEvent(tab.session, (event) => event.type === "agent_settled");
    const wait = `n=0; while [ ! -f '${sentinel}' ]; do n=$((n+1)); [ $n -gt 600 ] && exit 1; sleep 0.05; done`;
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("bash", { command: wait }, { id: "wait-1" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("done"),
    ]);
    const run: Promise<void> = tab.provider.promptTracked(tab.session, "go");
    return { run, started, settled };
  }

  it(
    "counts the calls that ran in the bound worktree: none for a relative path, one for each rewritten call",
    async () => {
      const tab = await openTab();
      const events = spyEvents(tab);
      bind(tab.session, { root: linked, commonDir });
      const id = tab.session.sessionId;

      await turn(tab, fauxToolCall("write", { path: "rel.txt", content: "x" }, { id: "w1" }));
      expect(lastDisplay(events, id)).toMatchObject({ branch: "b", redirects: 0, stopped: false });
      expect(isSamePath(lastDisplay(events, id).root, linked)).toBe(true);

      await turn(
        tab,
        fauxToolCall("write", { path: join(main, "x.txt"), content: "x" }, { id: "w2" }),
      );
      expect(lastDisplay(events, id).redirects).toBe(1);

      const mainForward = main.replaceAll(sep, "/");
      await turn(
        tab,
        fauxToolCall("bash", { command: `cd ${mainForward} && echo hi > y.txt` }, { id: "b1" }),
      );
      expect(lastDisplay(events, id).redirects).toBe(2);
      expect(existsSync(join(main, "x.txt"))).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "shows a binding changed with /worktree at once, drops it for /worktree none, and sends it with the tabs",
    async () => {
      const tab = await openTab();
      const events = spyEvents(tab);
      bind(tab.session, { root: linked, commonDir });
      const id = tab.session.sessionId;

      await tab.session.prompt(`/worktree ${second}`);
      expect(lastDisplay(events, id)).toMatchObject({ branch: "b2", stopped: false });
      expect(isSamePath(lastDisplay(events, id).root, second)).toBe(true);

      await tab.session.prompt("/worktree none");
      expect(bindingMessages(events).length).toBeGreaterThan(0);
      expect(lastDisplay(events, id)).toBeUndefined();

      bind(tab.session, { root: linked, commonDir });
      tab.provider.sessionTabRegistry.pushTabs();
      const shown = lastTabsBindings(events)[id];
      expect(shown && isSamePath(shown.root, linked)).toBe(true);
      expect(shown.name).toBe("b");
    },
    TIMEOUT_MS,
  );

  it(
    "does not show a binding that is waiting for the end of the turn until the turn has settled",
    async () => {
      const tab = await openTab();
      const events = spyEvents(tab);
      bind(tab.session, { root: linked, commonDir });
      const id = tab.session.sessionId;
      const shownSecond = () =>
        bindingMessages(events).some((e) => {
          const d = e.bindings[id];
          return d !== undefined && isSamePath(d.root, second);
        });
      const turnRun = startBlockedTurn(tab);
      await turnRun.started;

      await tab.session.prompt(`/worktree ${second}`);
      expect(shownSecond()).toBe(false);

      writeFileSync(sentinel, "go");
      await turnRun.run;
      await turnRun.settled;
      expect(shownSecond()).toBe(true);
      expect(isSamePath(lastDisplay(events, id).root, second)).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "shows a binding as stopped after the worktree is removed, once the turn that follows has settled",
    async () => {
      const tab = await openTab();
      const events = spyEvents(tab);
      bind(tab.session, { root: linked, commonDir });
      const id = tab.session.sessionId;
      await turn(tab);
      expect(lastDisplay(events, id)).toMatchObject({ stopped: false });

      rmSync(linked, { recursive: true, force: true });
      await turn(tab);

      expect(lastDisplay(events, id)).toMatchObject({ stopped: true });
      expect(lastDisplay(events, id).name).toBe("b");
    },
    TIMEOUT_MS,
  );

  it(
    "puts the worktree of the session in its snapshot, and nothing for a session with no binding",
    async () => {
      const tab = await openTab();
      const events = spyEvents(tab);
      delete tab.provider.pushState;
      const id = tab.session.sessionId;

      tab.provider.pushState({ to: "session", sessionId: id }, id);
      const plain = events.filter((e) => e.kind === "snapshot").at(-1);
      expect(plain.data.worktree).toBeUndefined();

      bind(tab.session, { root: linked, commonDir });
      tab.provider.pushState({ to: "session", sessionId: id }, id);
      const bound = events.filter((e) => e.kind === "snapshot").at(-1);
      expect(isSamePath(bound.data.worktree.root, linked)).toBe(true);
      expect(bound.data.cwd).toBe(cwd);
    },
    TIMEOUT_MS,
  );

  it(
    "looks a chat link up in the bound worktree first, then in the working directory",
    async () => {
      writeFileSync(join(cwd, "same.txt"), "from cwd");
      writeFileSync(join(linked, "same.txt"), "from linked");
      writeFileSync(join(cwd, "only-r.txt"), "from cwd");
      const tab = await openTab();
      const opened: string[] = [];
      tab.provider.showLocatedFile = async (file: string) => {
        opened.push(file);
      };
      const open = async (name: string): Promise<string | undefined> => {
        opened.length = 0;
        await tab.provider.openFileFromChat(name);
        return opened[0];
      };

      expect(isSamePath((await open("same.txt"))!, join(cwd, "same.txt"))).toBe(true);

      bind(tab.session, { root: linked, commonDir });
      expect(isSamePath((await open("same.txt"))!, join(linked, "same.txt"))).toBe(true);
      expect(isSamePath((await open("only-r.txt"))!, join(cwd, "only-r.txt"))).toBe(true);

      rmSync(linked, { recursive: true, force: true });
      expect(isSamePath((await open("same.txt"))!, join(cwd, "same.txt"))).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "shows the binding of a restored tab whose session is not loaded, read from its session file",
    async () => {
      const tab = await openTab();
      const events = spyEvents(tab);
      const header = (id: string) =>
        JSON.stringify({
          type: "session",
          version: 3,
          id,
          timestamp: "2026-01-01T00:00:00Z",
          cwd,
        });
      const entry = (data: unknown) =>
        JSON.stringify({
          type: "custom",
          customType: WORKTREE_BINDING_CUSTOM_TYPE,
          id: "e1",
          parentId: null,
          timestamp: "2026-01-01T00:00:01Z",
          data,
        });
      const files = {
        bound: join(root, "restored-bound.jsonl"),
        gone: join(root, "restored-gone.jsonl"),
        plain: join(root, "restored-plain.jsonl"),
      };
      writeFileSync(
        files.bound,
        [header("r-bound"), entry({ root: linked, commonDir })].join("\n"),
      );
      writeFileSync(
        files.gone,
        [header("r-gone"), entry({ root: join(cwd, "wt", "vanished"), commonDir })].join("\n"),
      );
      writeFileSync(files.plain, header("r-plain"));
      const tabs = tab.provider.sessionTabRegistry.tabs as any[];
      for (const [name, file] of Object.entries(files)) {
        tabs.push({ tabId: `t-${name}`, sessionId: `r-${name}`, sessionPath: file, name });
      }
      expect(tab.provider.sessionTabRegistry.sessionRegistry.get("r-bound")).toBeUndefined();

      tab.provider.sessionTabRegistry.pushTabs();

      const shown = lastTabsBindings(events);
      expect(isSamePath(shown["r-bound"].root, linked)).toBe(true);
      expect(shown["r-bound"]).toMatchObject({ name: "b", branch: "b", stopped: false });
      expect(shown["r-gone"]).toMatchObject({ name: "vanished", stopped: true });
      expect(shown["r-plain"]).toBeUndefined();
    },
    TIMEOUT_MS,
  );

  it(
    "gives the tab of a new session no binding",
    async () => {
      const tab = await openTab();
      const events = spyEvents(tab);
      bind(tab.session, { root: linked, commonDir });
      const first = tab.session.sessionId;

      await tab.provider.newSession();

      const next = activeSession(tab).sessionId;
      expect(next).not.toBe(first);
      expect(lastTabsBindings(events)[next]).toBeUndefined();
      expect(bindingEntryCount(activeSession(tab))).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "forgets the display of a session whose state is dropped",
    async () => {
      const tab = await openTab();
      const events = spyEvents(tab);
      bind(tab.session, { root: linked, commonDir });
      const id = tab.session.sessionId;
      await turn(tab);
      expect(lastDisplay(events, id)).toBeDefined();

      tab.provider.dropSessionState(id);

      expect(bindingMessages(events).at(-1).bindings[id]).toBeUndefined();
    },
    TIMEOUT_MS,
  );

  it(
    "carries the count of redirected calls to the id a rebuilt session gets",
    async () => {
      const tab = await openTab();
      const events = spyEvents(tab);
      bind(tab.session, { root: linked, commonDir });
      const oldId = tab.session.sessionId;
      tab.registry.noteRedirect(oldId);
      expect(lastDisplay(events, oldId).redirects).toBe(1);

      const newId = await tab.provider.regenerateSessionWithNewServices(oldId);

      expect(newId).not.toBe(oldId);
      expect(lastTabsBindings(events)[newId]).toMatchObject({ redirects: 1, stopped: false });
      expect(bindingMessages(events).at(-1).bindings[oldId]).toBeUndefined();
    },
    TIMEOUT_MS,
  );
});

describe("binding a chat to a worktree from the agent", () => {
  let second: string;
  let sentinel: string;

  beforeEach(() => {
    second = join(cwd, "wt", "b2");
    git(main, "worktree", "add", "-q", "-b", "b2", second);
    second = realpathSync.native(second);
    sentinel = join(root, "release").replaceAll(sep, "/");
  });

  const countWithGit = async (path: string): Promise<number | undefined> => {
    const [state] = await collectGitState([path], { timeoutMs: 20_000 });
    return !state || state.failed || !state.isRepo
      ? undefined
      : state.entries.length + state.truncated;
  };

  const openAgentTab = () => openTab({ countUncommitted: countWithGit });

  interface Timeline {
    events: any[];
    posts: any[];
    order: string[];
  }

  function record(tab: Tab, session: AgentSession = tab.session): Timeline {
    const line: Timeline = { events: [], posts: [], order: [] };
    const original = tab.provider.postEvent.bind(tab.provider);
    tab.provider.postEvent = (target: unknown, event: any) => {
      if (event.kind === "session_bindings") {
        line.posts.push(event);
        line.order.push(`bindings:${event.bindings[session.sessionId] ? "shown" : "hidden"}`);
      }
      return original(target, event);
    };
    session.subscribe((event: any) => {
      line.events.push(event);
      if (event.type === "tool_execution_start") line.order.push(`start:${event.toolCallId}`);
      if (event.type === "agent_settled") line.order.push("settled");
    });
    return line;
  }

  async function turnOn(session: AgentSession, ...calls: ReturnType<typeof fauxToolCall>[]) {
    faux.setResponses([
      ...(calls.length > 0 ? [fauxAssistantMessage(calls, { stopReason: "toolUse" })] : []),
      fauxAssistantMessage("done"),
    ]);
    const settled = nextEvent(session, (event) => event.type === "agent_settled");
    await session.prompt("go");
    await settled;
  }

  const bindCall = (path: string | null, id = "bind-1", reason = "w14") =>
    fauxToolCall("bind_worktree", { path, reason } as never, { id });

  const writeCall = (path: string, id: string) =>
    fauxToolCall("write", { path, content: "x" }, { id });

  function resultOf(session: AgentSession, id: string): any {
    return session.messages.find((m: any) => m.role === "toolResult" && m.toolCallId === id);
  }

  function textOf(message: any): string {
    return (message.content as { text?: string }[]).map((block) => block.text ?? "").join("\n");
  }

  function lastBindingData(session: AgentSession): any {
    return readSessionBinding(session.sessionManager);
  }

  function expectLastBinding(session: AgentSession, expected: string | null): void {
    const data = lastBindingData(session);
    if (expected === null) expect(data).toEqual({ root: null });
    else expect(data && data.root !== null && isSamePath(data.root, expected)).toBe(true);
  }

  const agentNotices = () =>
    ui.notices.filter((notice) => notice.message.includes("The agent changed this chat's binding"));

  async function boundTabWithUntracked(): Promise<Tab> {
    const tab = await openAgentTab();
    await tab.session.prompt(`/worktree ${linked}`);
    writeFileSync(join(linked, "untracked.txt"), "u");
    expectLastBinding(tab.session, linked);
    ui.notices.length = 0;
    ui.confirms.length = 0;
    return tab;
  }

  it(
    "binds without asking when the worktree is a plain linked one, and the later calls of the same message run in it",
    async () => {
      const tab = await openAgentTab();
      const line = record(tab);
      ui.confirmAnswer = false;

      await turnOn(
        tab.session,
        bindCall(linked),
        writeCall("w14-rel.txt", "w-rel"),
        writeCall(join(main, "w14-abs.txt"), "w-abs"),
      );

      expect(ui.confirms).toHaveLength(0);
      expect(existsSync(join(linked, "w14-rel.txt"))).toBe(true);
      expect(existsSync(join(linked, "w14-abs.txt"))).toBe(true);
      expect(existsSync(join(cwd, "w14-rel.txt"))).toBe(false);
      expect(existsSync(join(main, "w14-abs.txt"))).toBe(false);
      expectLastBinding(tab.session, linked);
      const result = resultOf(tab.session, "bind-1");
      expect(result.isError).toBe(false);
      expect(result.details.outcome).toBe("written");
      expect(isSamePath(result.details.repos[0].before.path, main)).toBe(true);
      expect(result.details.repos[0].before.uncommitted).toBe(0);
      expect(isSamePath(result.details.repos[0].after.path, linked)).toBe(true);
      expect(result.details.repos[0].after.uncommitted).toBe(0);
      expect(textOf(result)).toContain("0 uncommitted changes");
      expect(agentNotices()).toHaveLength(1);
      expect(agentNotices()[0]!.message).toContain(linked);
      const shown = line.order.indexOf("bindings:shown");
      expect(shown).toBeGreaterThanOrEqual(0);
      expect(shown).toBeLessThan(line.order.indexOf("start:w-rel"));
      expect(shown).toBeLessThan(line.order.indexOf("settled"));
      expect(tab.session.getAllTools().map((tool) => tool.name)).toContain("bind_worktree");
      expect(tab.session.agent.toolExecution).toBe("parallel");
    },
    TIMEOUT_MS,
  );

  it(
    "leaves a session file whose three tool calls each have their result when it is opened again",
    async () => {
      const tab = await openAgentTab();
      await turnOn(
        tab.session,
        bindCall(linked),
        writeCall("w14-rel.txt", "w-rel"),
        writeCall(join(main, "w14-abs.txt"), "w-abs"),
      );

      const file = tab.session.sessionFile!;
      expect(existsSync(file)).toBe(true);
      const reopened = SessionManager.open(file).buildSessionContext().messages as any[];
      const calls = reopened
        .filter((m) => m.role === "assistant")
        .flatMap((m) => m.content.filter((block: any) => block.type === "toolCall"))
        .map((block: any) => block.id);
      expect(calls).toEqual(["bind-1", "w-rel", "w-abs"]);
      const answered = reopened.filter((m) => m.role === "toolResult").map((m) => m.toolCallId);
      expect(answered).toEqual(["bind-1", "w-rel", "w-abs"]);
    },
    TIMEOUT_MS,
  );

  it(
    "asks before unbinding from a worktree with uncommitted changes, and the later calls run unbound once it is approved",
    async () => {
      const tab = await boundTabWithUntracked();
      const line = record(tab);
      ui.confirmAnswer = true;

      await turnOn(tab.session, bindCall(null), writeCall("w14-unbound.txt", "w-unbound"));

      expect(ui.confirms).toHaveLength(1);
      expect(ui.confirms[0]!.title).toBe(BIND_TITLES.unbind);
      const message = ui.confirms[0]!.message;
      expect(message).toContain(linked);
      expect(message).toContain("1 uncommitted change");
      expect(message).toContain(main);
      expect(message).toContain("Reason: w14");
      expect(existsSync(join(cwd, "w14-unbound.txt"))).toBe(true);
      expect(existsSync(join(linked, "w14-unbound.txt"))).toBe(false);
      expectLastBinding(tab.session, null);
      expect(line.posts.at(-1).bindings[tab.session.sessionId]).toBeUndefined();
      expect(agentNotices()).toHaveLength(0);
      expect(resultOf(tab.session, "bind-1").isError).toBe(false);
    },
    TIMEOUT_MS,
  );

  describe("when the user refuses to unbind", () => {
    async function refused(): Promise<Tab> {
      const tab = await boundTabWithUntracked();
      ui.confirmAnswer = false;
      await turnOn(
        tab.session,
        bindCall(null),
        writeCall("w14-refused.txt", "w-refused"),
        fauxToolCall("bash", { command: "echo x > w14-refused-bash.txt" }, { id: "b-refused" }),
      );
      return tab;
    }

    it(
      "keeps the binding, answers the tool with the counts and stops the calls after it",
      async () => {
        const tab = await refused();

        expect(ui.confirms).toHaveLength(1);
        const result = resultOf(tab.session, "bind-1");
        expect(result.isError).toBe(true);
        expect(result.details.outcome).toBe("declined");
        expect(result.details.laterCalls).toEqual({ scope: "listed", count: 2 });
        expect(textOf(result)).toContain("1 uncommitted change");
        for (const id of ["w-refused", "b-refused"]) {
          const stopped = resultOf(tab.session, id);
          expect(stopped.isError, id).toBe(true);
          expect(textOf(stopped), id).toContain("did not take effect");
        }
        for (const dir of [linked, cwd, main]) {
          expect(existsSync(join(dir, "w14-refused.txt")), dir).toBe(false);
          expect(existsSync(join(dir, "w14-refused-bash.txt")), dir).toBe(false);
        }
        expectLastBinding(tab.session, linked);
      },
      TIMEOUT_MS,
    );

    it(
      "does not stop the calls of the next prompt",
      async () => {
        const tab = await refused();

        await turnOn(tab.session, writeCall("w14-next.txt", "w-next"));

        expect(existsSync(join(linked, "w14-next.txt"))).toBe(true);
        expectLastBinding(tab.session, linked);
      },
      TIMEOUT_MS,
    );
  });

  it(
    "stops the calls after a bind_worktree that failed before it ran (a missing reason)",
    async () => {
      const tab = await openAgentTab();

      await turnOn(
        tab.session,
        fauxToolCall("bind_worktree", { path: linked } as never, { id: "bind-invalid" }),
        writeCall("w14-invalid.txt", "w-invalid"),
      );

      const bound = resultOf(tab.session, "bind-invalid");
      expect(bound.isError).toBe(true);
      expect(bound.durationMs).toBeUndefined();
      const stopped = resultOf(tab.session, "w-invalid");
      expect(stopped.isError).toBe(true);
      expect(textOf(stopped)).toContain("did not take effect");
      for (const dir of [cwd, linked, main]) {
        expect(existsSync(join(dir, "w14-invalid.txt")), dir).toBe(false);
      }
      expect(lastBindingData(tab.session)).toBeFalsy();
      expect(ui.confirms).toHaveLength(0);
    },
    TIMEOUT_MS,
  );

  it(
    "asks when another session of the same window is bound to the worktree, and names it and its child",
    async () => {
      const tab = await openAgentTab();
      const first = tab.session;
      await tab.provider.newSession();
      const next = activeSession(tab);
      expect(next.sessionId).not.toBe(first.sessionId);
      bind(first, { root: linked, commonDir });
      expect(tab.registry.lookup(first.sessionId)?.kind).toBe("bound");
      expect(tab.registry.lookup(next.sessionId)?.kind).toBe("none");
      await next.setModel(faux.getModel());
      tab.registry.registerChild(
        "child-of-first",
        () => ({ kind: "bound", root: linked, commonDir, gitDir: linked, branch: "b" }),
        {},
        { parentId: first.sessionId, childKind: "subagent" },
      );
      ui.confirmAnswer = true;
      const tabs = tab.provider.sessionTabRegistry.tabs as any[];
      const label =
        tabs.find((t) => t.sessionId === first.sessionId)?.name ?? first.sessionId.slice(0, 8);
      expect(label).toBeTruthy();
      const listing = [
        `Other sessions of this window are already bound to ${linked}:`,
        `- chat "${label}"`,
        `- a subagent of chat "${label}"`,
      ].join("\n");

      await turnOn(next, bindCall(linked));

      expect(ui.confirms).toHaveLength(1);
      expect(ui.confirms[0]!.message).toContain(listing);
      expect(textOf(resultOf(next, "bind-1"))).toContain(listing);
      expectLastBinding(next, linked);
    },
    TIMEOUT_MS,
  );

  describe("when the working directory is itself a repository", () => {
    let own: string;
    let ownCommonDir: string;

    beforeEach(() => {
      git(cwd, "init", "-q");
      git(cwd, "config", "core.autocrlf", "false");
      git(cwd, "commit", "-q", "--allow-empty", "-m", "first");
      git(cwd, "worktree", "add", "-q", "-b", "own", join(cwd, "wt", "own"));
      own = realpathSync.native(join(cwd, "wt", "own"));
      ownCommonDir = realpathSync.native(join(cwd, ".git"));
    });

    it(
      "asks for a worktree of that repository with the same caution as /worktree",
      async () => {
        const tab = await openAgentTab();
        ui.confirmAnswer = true;

        await turnOn(tab.session, bindCall(own));

        expect(ui.confirms).toHaveLength(1);
        expect(ui.confirms[0]!.title).toBe(BIND_TITLES.bind);
        expect(ui.confirms[0]!.message).toContain(
          ownRepoMessage({ root: own, commonDir: ownCommonDir }),
        );
        expectLastBinding(tab.session, own);
      },
      TIMEOUT_MS,
    );
  });

  it(
    "writes the agent's binding over a human's request still waiting for the end of the turn",
    async () => {
      const tab = await openAgentTab();
      const started = nextEvent(
        tab.session,
        (event) => event.type === "tool_execution_start" && event.toolName === "bash",
      );
      const settled = nextEvent(tab.session, (event) => event.type === "agent_settled");
      faux.setResponses([
        fauxAssistantMessage(
          [
            fauxToolCall(
              "bash",
              {
                command: `n=0; while [ ! -f '${sentinel}' ]; do n=$((n+1)); [ $n -gt 600 ] && exit 1; sleep 0.05; done`,
              },
              { id: "wait-1" },
            ),
          ],
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage([bindCall(linked, "bind-late")], { stopReason: "toolUse" }),
        fauxAssistantMessage("done"),
      ]);
      const run: Promise<void> = tab.provider.promptTracked(tab.session, "go");
      await started;
      await tab.session.prompt(`/worktree ${second}`);
      expect(lastBindingData(tab.session)).toBeUndefined();

      writeFileSync(sentinel, "go");
      await run;
      await settled;

      await new Promise((resolve) => setTimeout(resolve, 100));
      expectLastBinding(tab.session, linked);
      expect(bindingEntryCount(tab.session)).toBe(1);
      expect(tab.provider.deferredWorktreeBindings.size).toBe(0);
      expect(resultOf(tab.session, "bind-late").isError).toBe(false);
    },
    TIMEOUT_MS,
  );
});
