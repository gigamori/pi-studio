import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import { ModelRuntime, SettingsManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { createSystemPromptExtension } from "./extensions/system-prompt-editor.ts";
import { createUsageLimitResumeExtension } from "./extensions/usage-limit-resume/index.ts";

const config = vi.hoisted(() => new Map<string, unknown>());
const captured = vi.hoisted(() => ({ args: [] as unknown[][] }));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({ dispose: () => {}, dismissOverlaysOn: () => {} }),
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

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TIMEOUT_MS = 30_000;

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

interface Interval {
  callback: () => Promise<void>;
  cleared: boolean;
}

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
let faux: ReturnType<typeof fauxProvider>;
let intervals: Interval[];
let clockOffset: number;
let createdProviders: any[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "session-status-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ retry: { baseDelayMs: 1 }, cacheWarming: "off" }),
  );
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_OFFLINE = "1";
  faux = fauxProvider({ provider: "zai", api: "zai-faux-api", models: [{ id: "faux-a" }] });
  config.clear();
  captured.args.length = 0;
  intervals = [];
  clockOffset = 0;
  createdProviders = [];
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

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function readAtPlus8(ms: number): string {
  const d = new Date(ms + 8 * HOUR);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function usageLimitError(resetAt: number): AssistantMessage {
  const message = `Usage limit reached for 5 hour. Your limit will reset at ${readAtPlus8(resetAt)}`;
  return fauxAssistantMessage([], {
    stopReason: "error",
    errorMessage: `429: ${JSON.stringify({ code: "1308", message })}`,
  });
}

function otherError(): AssistantMessage {
  return fauxAssistantMessage([], { stopReason: "error", errorMessage: "Invalid API key" });
}

function overloaded(): AssistantMessage {
  return fauxAssistantMessage([], { stopReason: "error", errorMessage: "Provider overloaded" });
}

function answer(text = "done"): AssistantMessage {
  return fauxAssistantMessage(text);
}

function script(replies: AssistantMessage[]): void {
  faux.setResponses(replies.map((reply) => async () => reply));
}

function times<T>(count: number, value: T): T[] {
  return Array.from({ length: count }, () => value);
}

type Change = [string, string | undefined];

interface Tab {
  provider: any;
  session: AgentSession;
  id: string;
  changes: Change[];
  statuses: () => (string | undefined)[];
  now: () => number;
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
  const now = (): number => Date.now() + clockOffset;
  const realBuild = (provider as any).buildMainExtensionFactories.bind(provider);
  provider.buildMainExtensionFactories = (...args: unknown[]) => {
    realBuild(...args);
    const wired = captured.args.at(-1) ?? [];
    return [
      createUsageLimitResumeExtension({
        getToggles: () => ({ fiveHour: true, weeklyOrLonger: true }),
        startResume: wired[16] as any,
        onResumeScheduledChange: wired[17] as any,
        now,
        setInterval: (callback) => {
          const handle: Interval = { callback, cleared: false };
          intervals.push(handle);
          return handle;
        },
        clearInterval: (handle) => {
          (handle as Interval).cleared = true;
        },
      }),
    ];
  };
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
  const id = session.sessionId;
  const changes: Change[] = [];
  vi.spyOn(provider, "onSessionStatusChanged").mockImplementation((sessionId: any, status: any) => {
    if (sessionId === id) changes.push([sessionId, status]);
  });
  return { provider, session, id, changes, statuses: () => changes.map(([, s]) => s), now };
}

async function tickAll(): Promise<void> {
  await Promise.all(intervals.filter((handle) => !handle.cleared).map((h) => h.callback()));
}

describe("the status of a tab across the runs of the real session and the usage-limit extension", () => {
  it(
    "is running and then waiting, and never error, when a run ends on a usage limit that the extension waits on",
    async () => {
      const tab = await openTab();
      script([usageLimitError(Math.floor((Date.now() + 2 * HOUR) / 1000) * 1000)]);

      await tab.provider.promptTracked(tab.session, "Do the task.");

      expect(faux.state.callCount, "pi does not retry the limit, so the run made one call").toBe(1);
      expect(tab.statuses()).not.toContain("error");
      expect(tab.statuses()).toEqual(["running", "waiting"]);
      expect(tab.provider.sessionStatus(tab.id)).toBe("waiting");
    },
    TIMEOUT_MS,
  );

  it(
    "is never error for a run that the host did not count, when it ends on a usage limit the extension waits on",
    async () => {
      const tab = await openTab();
      script(times(4, usageLimitError(Math.floor((Date.now() + 2 * HOUR) / 1000) * 1000)));

      await tab.session.prompt("Do the task.");

      expect(tab.statuses()).toEqual(["running", "waiting"]);
      expect(tab.provider.sessionStatus(tab.id)).toBe("waiting");
    },
    TIMEOUT_MS,
  );

  it(
    "is error for a run that the host did not count, when it ends on an error that is not a usage limit (control)",
    async () => {
      const tab = await openTab();
      script([otherError()]);

      await tab.session.prompt("Do the task.");

      expect(tab.statuses()).toEqual(["running", "error"]);
      expect(tab.provider.sessionStatus(tab.id)).toBe("error");
    },
    TIMEOUT_MS,
  );

  it(
    "is running and then error when a run ends on an error that is not a usage limit (control)",
    async () => {
      const tab = await openTab();
      script([otherError()]);

      await tab.provider.promptTracked(tab.session, "Do the task.");

      expect(faux.state.callCount).toBe(1);
      expect(tab.statuses()).toEqual(["running", "error"]);
      expect(tab.provider.sessionStatus(tab.id)).toBe("error");
    },
    TIMEOUT_MS,
  );

  it(
    "is not error when pi retried an error inside the run and the retry answered",
    async () => {
      const tab = await openTab();
      script([overloaded(), answer()]);

      await tab.provider.promptTracked(tab.session, "Do the task.");

      expect(faux.state.callCount, "the first call failed and the retry answered").toBe(2);
      expect(tab.statuses()).toEqual(["running", undefined]);
      expect(tab.provider.sessionStatus(tab.id)).toBeUndefined();
    },
    TIMEOUT_MS,
  );

  it(
    "is error when pi's retries ran out inside the run",
    async () => {
      const tab = await openTab();
      script(times(4, overloaded()));

      await tab.provider.promptTracked(tab.session, "Do the task.");

      expect(faux.state.callCount).toBe(4);
      expect(tab.statuses()).toEqual(["running", "error"]);
    },
    TIMEOUT_MS,
  );

  it(
    "is none again after the next run that ends well, which clears the error at its start",
    async () => {
      const tab = await openTab();
      script([otherError()]);
      await tab.provider.promptTracked(tab.session, "Do the task.");
      expect(tab.provider.sessionStatus(tab.id)).toBe("error");
      tab.changes.length = 0;
      script([answer()]);

      await tab.provider.promptTracked(tab.session, "Try again.");

      expect(tab.statuses()).toEqual(["running", undefined]);
    },
    TIMEOUT_MS,
  );

  it(
    "is error, not none, when the wait is cancelled by the cancel command",
    async () => {
      const tab = await openTab();
      script(times(4, usageLimitError(Math.floor((Date.now() + 2 * HOUR) / 1000) * 1000)));
      await tab.provider.promptTracked(tab.session, "Do the task.");
      expect(tab.provider.sessionStatus(tab.id)).toBe("waiting");
      tab.changes.length = 0;

      await tab.provider.promptTracked(tab.session, "/usage-resume cancel");

      expect(tab.statuses().at(-1)).toBe("error");
      expect(tab.statuses()).not.toContain(undefined);
      expect(tab.provider.sessionStatus(tab.id)).toBe("error");
    },
    TIMEOUT_MS,
  );

  it(
    "goes from waiting to running with no gap when the extension sends its resume, and ends none after the resume answers",
    async () => {
      const tab = await openTab();
      const resetAt = Math.floor((Date.now() + 2 * HOUR) / 1000) * 1000;
      script([usageLimitError(resetAt)]);
      await tab.provider.promptTracked(tab.session, "Do the task.");
      expect(tab.statuses()).toEqual(["running", "waiting"]);
      expect(intervals.filter((handle) => !handle.cleared)).toHaveLength(1);
      script([answer()]);
      clockOffset = resetAt + 3 * MINUTE - Date.now();

      await tickAll();
      await vi.waitFor(() => expect(tab.provider.sessionStatus(tab.id)).toBeUndefined());

      expect(faux.state.callCount, "the resume made one more call").toBe(2);
      expect(tab.statuses()).toEqual(["running", "waiting", "running", undefined]);
    },
    TIMEOUT_MS,
  );

  it(
    "drops the error of a session that is regenerated under a new id because its file is gone",
    async () => {
      const tab = await openTab();
      const postEvent = vi.spyOn(tab.provider, "postEvent");
      const sentStatuses = (): Record<string, string>[] =>
        postEvent.mock.calls
          .map(([, event]: any[]) => event)
          .filter((event: any) => event.kind === "session_statuses")
          .map((event: any) => event.statuses);
      script([otherError()]);
      await tab.provider.promptTracked(tab.session, "Do the task.");
      const file = (tab.session as any).sessionFile as string;
      expect(existsSync(file), "the run wrote the session file").toBe(true);
      expect(sentStatuses().at(-1)).toEqual({ [tab.id]: "error" });
      expect(tab.statuses()).toEqual(["running", "error"]);
      rmSync(file);
      tab.changes.length = 0;

      const newId = await tab.provider.regenerateSessionWithNewServices(tab.id);

      expect(newId, "a session with no file is regenerated under a new id").toBeTypeOf("string");
      expect(newId).not.toBe(tab.id);
      expect(Object.keys(sentStatuses().at(-1) ?? {})).not.toContain(tab.id);
      expect(tab.provider.sentSessionStatuses.has(tab.id)).toBe(false);
      expect(tab.changes.at(-1)).toEqual([tab.id, undefined]);
      expect(tab.provider.sessionStatus(tab.id)).toBeUndefined();
      expect(tab.provider.sessionStatus(newId)).toBeUndefined();
    },
    TIMEOUT_MS,
  );
});

const CUSTOM_PROMPT = "CUSTOM-PROMPT-MARKER: answer only in haiku";

function withSystemPromptEditor(tab: Tab): void {
  const built = tab.provider.buildMainExtensionFactories;
  tab.provider.buildMainExtensionFactories = (...args: unknown[]) => {
    const factories = built(...args);
    const getter = (captured.args.at(-1) ?? [])[6];
    if (typeof getter !== "function")
      throw new Error("the system prompt getter is not wired at index 6");
    return [createSystemPromptExtension(getter as any), ...factories];
  };
}

async function runAndCapture(tab: Tab, session: AgentSession): Promise<string[]> {
  const sent: string[] = [];
  faux.setResponses([
    async (context: unknown) => {
      sent.push(JSON.stringify(context));
      return answer();
    },
  ]);
  await tab.provider.promptTracked(session, "Go.");
  return sent;
}

function systemPromptsSent(postEvent: any, from: number): string[] {
  return postEvent.mock.calls
    .slice(from)
    .map(([, event]: any[]) => event)
    .filter((event: any) => event?.kind === "system_prompt")
    .map((event: any) => String(event.text));
}

describe("the custom system prompt of a tab across a regeneration", () => {
  it(
    "keeps applying the custom system prompt when a session that never sent anything is regenerated under a new id",
    async () => {
      config.set("experimental.systemPromptEditor", true);
      const tab = await openTab();
      withSystemPromptEditor(tab);
      const file = (tab.session as any).sessionFile as string | undefined;
      expect(!!file && existsSync(file), "the session has no file yet").toBe(false);
      tab.provider.sessionSystemPrompts.set(tab.id, CUSTOM_PROMPT);
      const postEvent = vi.spyOn(tab.provider, "postEvent");
      const sentBefore = postEvent.mock.calls.length;

      const newId: string = await tab.provider.regenerateSessionWithNewServices(tab.id);
      const sentDuring = systemPromptsSent(postEvent, sentBefore);
      const regenerated: AgentSession =
        tab.provider.sessionTabRegistry.sessionRegistry.get(newId).session;
      const context = await runAndCapture(tab, regenerated);

      expect(newId, "a session with no file is regenerated under a new id").not.toBe(tab.id);
      expect(
        context.length === 1 && context[0]!.includes(CUSTOM_PROMPT),
        "the run of the regenerated session uses the custom prompt the panel still shows",
      ).toBe(true);
      expect(tab.provider.sessionSystemPrompts.has(tab.id), "the old id keeps no entry").toBe(
        false,
      );
      expect(tab.provider.sessionSystemPrompts.get(newId)).toBe(CUSTOM_PROMPT);
      expect(
        sentDuring,
        "the panel already shows the custom prompt, so the regeneration does not repaint it",
      ).toEqual([]);

      const sentBeforeRepaint = postEvent.mock.calls.length;
      tab.provider.pushSystemPrompt({ to: "session", sessionId: newId }, newId);
      expect(
        systemPromptsSent(postEvent, sentBeforeRepaint),
        "a repaint of the regenerated session shows the custom prompt, and the spy sees such a push",
      ).toEqual([CUSTOM_PROMPT]);
    },
    TIMEOUT_MS,
  );

  it(
    "applies the custom system prompt to the run of a session regenerated under its own id",
    async () => {
      config.set("experimental.systemPromptEditor", true);
      const tab = await openTab();
      withSystemPromptEditor(tab);
      script([answer()]);
      await tab.provider.promptTracked(tab.session, "Do the task.");
      expect(existsSync((tab.session as any).sessionFile), "the run wrote the session file").toBe(
        true,
      );
      tab.provider.sessionSystemPrompts.set(tab.id, CUSTOM_PROMPT);

      const newId: string = await tab.provider.regenerateSessionWithNewServices(tab.id);
      const regenerated: AgentSession =
        tab.provider.sessionTabRegistry.sessionRegistry.get(newId).session;
      const context = await runAndCapture(tab, regenerated);

      expect(newId, "a session with a file is regenerated under its own id").toBe(tab.id);
      expect(tab.provider.sessionSystemPrompts.get(tab.id)).toBe(CUSTOM_PROMPT);
      expect(
        context.length === 1 && context[0]!.includes(CUSTOM_PROMPT),
        "the run of the regenerated session uses the custom prompt",
      ).toBe(true);
    },
    TIMEOUT_MS,
  );
});
