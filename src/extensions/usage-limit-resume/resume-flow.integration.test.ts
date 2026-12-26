import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type AssistantMessage,
  type FauxResponseStep,
} from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
  type AgentSession,
  type ExtensionAPI,
  type ExtensionFactory,
  type ExtensionUIContext,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { FactsCache } from "../../env-facts/index.ts";
import { createEnvPreambleExtension } from "../env-preamble.ts";
import {
  buildResumeText,
  createUsageLimitResumeExtension,
  type StartResume,
  type StartResumeResult,
  type UsageLimitResumeRecord,
} from "./index.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TIMEOUT_MS = 30_000;
const STATUS_KEY = "usage-limit-resume";
const RESUME_TEXT_SHAPE = /^\[usage-limit-resume ([0-9a-f]{8})\] /;
const DOT = String.fromCharCode(0xb7);
const PLAN_MARK = "[mode: plan]";
const PLAN_RULE = "PLAN MODE IS ACTIVE: do not edit files.";
const CUSTOM_RUN_RULE = "A CUSTOM MESSAGE STARTED THIS RUN.";
const ENV_HEADING = "## platform";

const PROVIDERS = { zai: "zai", codex: "openai-codex", claude: "pi-claude-agent-sdk" } as const;

let root = "";
let cwd = "";
let agentDir = "";
let sessionDir = "";
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
const rigs: Rig[] = [];

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function removeTree(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    rmSync(dir, { recursive: true, force: true });
    if (!existsSync(dir)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "usage-limit-resume-flow-")));
  cwd = join(root, "work");
  agentDir = join(root, "agent");
  sessionDir = join(root, "sessions");
  for (const dir of [cwd, agentDir, sessionDir]) mkdirSync(dir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_OFFLINE = "1";
});

afterEach(async () => {
  vi.useRealTimers();
  for (const rig of rigs.splice(0)) rig.session.dispose();
  restoreEnv("PI_CODING_AGENT_DIR", savedAgentDir);
  restoreEnv("PI_OFFLINE", savedOffline);
  await removeTree(root);
});

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function wholeSecond(ms: number): number {
  return Math.floor(ms / 1000) * 1000;
}

function nextWholeMinute(ms: number): number {
  return Math.ceil(ms / MINUTE) * MINUTE;
}

function readAtPlus8(ms: number): string {
  const d = new Date(ms + 8 * HOUR);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function zaiLimit(code: string, message: string): string {
  return `429: ${JSON.stringify({ code, message })}`;
}

function zai1308(resetAt: number): string {
  return zaiLimit(
    "1308",
    `Usage limit reached for 5 hour. Your limit will reset at ${readAtPlus8(resetAt)}`,
  );
}

function zai1310(resetAt: number): string {
  return zaiLimit(
    "1310",
    `Weekly/Monthly Limit Exhausted. Your limit will reset at ${readAtPlus8(resetAt)}`,
  );
}

const ZAI_1308_WITHOUT_RESET_TIME = zaiLimit("1308", "Usage limit reached for 5 hour.");
const ZAI_1302_REQUEST_RATE_LIMIT = zaiLimit("1302", "Rate limit reached for requests");

function codexLimit(minutes: number): string {
  return `You have hit your ChatGPT usage limit (plus plan). Try again in ~${minutes} min.`;
}

function tokyoWallClock(ms: number): string {
  const d = new Date(ms + 9 * HOUR);
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}${minute === 0 ? "" : `:${pad(minute)}`}${hour < 12 ? "am" : "pm"}`;
}

function claudeSessionLimit(resetAt: number): string {
  return `Subprocess failed: You've hit your session limit ${DOT} resets ${tokyoWallClock(resetAt)} (Asia/Tokyo)`;
}

function failure(errorMessage: string): AssistantMessage {
  return fauxAssistantMessage([], { stopReason: "error", errorMessage });
}

function success(text = "done"): AssistantMessage {
  return fauxAssistantMessage(text);
}

function toolRoundTrip(): AssistantMessage {
  return fauxAssistantMessage([fauxToolCall("no_such_tool", {})], { stopReason: "toolUse" });
}

function times<T>(count: number, value: T): T[] {
  return Array.from({ length: count }, () => value);
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const p = part as { type?: unknown; text?: unknown };
      return p.type === "text" && typeof p.text === "string" ? p.text : "";
    })
    .join("");
}

interface ProviderRequest {
  system: string;
  lastUser: string;
}

interface Interval {
  callback: () => Promise<void>;
  cleared: boolean;
}

interface FakeHost {
  inFlight: number;
  calls: string[];
  runs: Promise<void>[];
  answer: ((text: string) => Promise<StartResumeResult> | undefined) | undefined;
}

interface Settled {
  aborted: boolean;
  lastStopReason: string | undefined;
  omitted: boolean;
}

interface Rig {
  session: AgentSession;
  faux: ReturnType<typeof fauxProvider>;
  clock: { offset: number };
  toggles: { fiveHour?: boolean; weeklyOrLonger?: boolean };
  host: FakeHost;
  intervals: Interval[];
  statuses: (string | undefined)[];
  notices: string[];
  requests: ProviderRequest[];
  forced: (string | undefined)[];
  settled: Settled[];
  reports: { sessionId: string; scheduled: boolean }[];
}

type RigState = Omit<Rig, "session"> & { session?: AgentSession };

interface RigOptions {
  provider?: string;
  toggles?: { fiveHour?: boolean; weeklyOrLonger?: boolean };
  bind?: "rpc" | "print" | "none";
  startResume?: boolean;
  sessionManager?: SessionManager;
  retryBaseDelayMs?: number;
  offset?: number;
  reportThrows?: boolean;
  extensionsBeforeResume?: ExtensionFactory[];
}

type Reply = AssistantMessage | (() => Promise<AssistantMessage>);

function recordingUi(rig: RigState): ExtensionUIContext {
  const ui = {
    select: async () => undefined,
    confirm: async () => false,
    input: async () => undefined,
    notify: (message: string) => {
      rig.notices.push(message);
    },
    onTerminalInput: () => () => {},
    setStatus: (key: string, text: string | undefined) => {
      if (key === STATUS_KEY) rig.statuses.push(text);
    },
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setWidget: () => {},
    setFooter: () => {},
    setHeader: () => {},
    setTitle: () => {},
    custom: async () => undefined,
    pasteToEditor: () => {},
    setEditorText: () => {},
    getEditorText: () => "",
    editor: async () => undefined,
    addAutocompleteProvider: () => {},
    setEditorComponent: () => {},
    getEditorComponent: () => undefined,
    theme: undefined,
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: "UI not available" }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {},
  };
  return ui as unknown as ExtensionUIContext;
}

const planMode: ExtensionFactory = (pi) => {
  pi.on("before_agent_start", (event) =>
    event.messageType !== "custom" && event.prompt.includes(PLAN_MARK)
      ? { systemPrompt: `${event.systemPrompt}\n\n${PLAN_RULE}` }
      : undefined,
  );
};

const customRunMode: ExtensionFactory = (pi) => {
  pi.on("before_agent_start", (event) =>
    event.messageType === "custom"
      ? { systemPrompt: `${event.systemPrompt}\n\n${CUSTOM_RUN_RULE}` }
      : undefined,
  );
};

function hermeticEnvPreamble(): ExtensionFactory {
  return createEnvPreambleExtension({
    deps: {
      run: async () => ({ kind: "exit", code: 1, stdout: "" }),
      stat: async () => ({ dev: 1n, ino: 5n }),
    },
    cache: new FactsCache(),
    platform: "linux",
    agentDir,
  });
}

function customMessageSender(): { factory: ExtensionFactory; send: (content: string) => void } {
  let api: ExtensionAPI | undefined;
  return {
    factory: (pi) => {
      api = pi;
    },
    send: (content) => {
      if (!api) throw new Error("the sender extension was not loaded");
      api.sendMessage({ customType: "next-step", content, display: true }, { triggerTurn: true });
    },
  };
}

function occurrences(text: string | undefined, needle: string): number {
  return (text ?? "").split(needle).length - 1;
}

function observer(rig: RigState): ExtensionFactory {
  return (pi) => {
    pi.on("before_agent_start", (event) => {
      rig.forced.push(event.systemPromptOptions.forceSystemPrompt);
      return undefined;
    });
    pi.on("agent_settled", (event, ctx) => {
      const branch = ctx.sessionManager.getBranch();
      let index = -1;
      for (let i = branch.length - 1; i >= 0; i--) {
        if (branch[i]?.type === "message") {
          index = i;
          break;
        }
      }
      const last = branch[index];
      const message = (last as { message?: { stopReason?: string } } | undefined)?.message;
      const omitted = branch.slice(index + 1).some((entry) => {
        const edit = entry as { type: string; targetId?: unknown; replacement?: unknown };
        return (
          edit.type === "context_edit" && edit.targetId === last?.id && edit.replacement === null
        );
      });
      rig.settled.push({ aborted: event.aborted, lastStopReason: message?.stopReason, omitted });
    });
  };
}

function fakeStartResume(rig: RigState): StartResume {
  return (sessionId, text) => {
    const host = rig.host;
    host.calls.push(text);
    const answered = host.answer?.(text);
    if (answered) return answered;
    const session = rig.session;
    if (!session || sessionId !== session.sessionId || host.inFlight > 0 || !session.isIdle) {
      return Promise.resolve("busy");
    }
    return new Promise<StartResumeResult>((resolve) => {
      let settled = false;
      const settle = (result: StartResumeResult): void => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      host.inFlight += 1;
      const run = session
        .prompt(text, {
          source: "extension",
          expandPromptTemplates: false,
          preflightResult: (disposition) =>
            settle(disposition === "started" ? "started" : "not-started"),
        })
        .catch((error: unknown) =>
          settle({ error: error instanceof Error ? error.message : String(error) }),
        )
        .finally(() => {
          host.inFlight -= 1;
        });
      host.runs.push(run);
    });
  };
}

async function startRig(options: RigOptions = {}): Promise<Rig> {
  const provider = options.provider ?? PROVIDERS.zai;
  const faux = fauxProvider({
    provider,
    api: `${provider}-faux-api`,
    models: [{ id: "faux-a" }, { id: "faux-b" }],
  });
  const state: RigState = {
    faux,
    clock: { offset: options.offset ?? 0 },
    toggles: { ...(options.toggles ?? { fiveHour: true, weeklyOrLonger: true }) },
    host: { inFlight: 0, calls: [], runs: [], answer: undefined },
    intervals: [],
    statuses: [],
    notices: [],
    requests: [],
    forced: [],
    settled: [],
    reports: [],
  };
  const extension = createUsageLimitResumeExtension({
    getToggles: () => state.toggles,
    ...(options.startResume === false ? {} : { startResume: fakeStartResume(state) }),
    onResumeScheduledChange: (sessionId, scheduled) => {
      state.reports.push({ sessionId, scheduled });
      if (options.reportThrows) throw new Error("the host's hook failed");
    },
    now: () => Date.now() + state.clock.offset,
    setInterval: (callback) => {
      const handle: Interval = { callback, cleared: false };
      state.intervals.push(handle);
      return handle;
    },
    clearInterval: (handle) => {
      (handle as Interval).cleared = true;
    },
  });
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    settingsManager: SettingsManager.inMemory({
      retry: { baseDelayMs: options.retryBaseDelayMs ?? 1 },
      cacheWarming: "off",
    }),
    modelRuntime: await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    }),
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: [
        planMode,
        ...(options.extensionsBeforeResume ?? []),
        extension,
        observer(state),
      ],
    },
  });
  services.modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSessionFromServices({
    services,
    model: faux.getModel(),
    sessionManager: options.sessionManager ?? SessionManager.create(cwd, sessionDir),
  });
  state.session = session;
  const rig = state as Rig;
  rigs.push(rig);
  const bind = options.bind ?? "rpc";
  if (bind !== "none") await session.bindExtensions({ mode: bind, uiContext: recordingUi(rig) });
  return rig;
}

function closeRig(rig: Rig): void {
  rigs.splice(rigs.indexOf(rig), 1);
  rig.session.dispose();
}

function script(rig: Rig, replies: Reply[]): void {
  rig.faux.setResponses(
    replies.map(
      (reply): FauxResponseStep =>
        async (context) => {
          const messages = context.messages as readonly {
            role: string;
            content: unknown;
            sections?: unknown;
          }[];
          rig.requests.push({
            system: messages
              .filter((m) => m.role === "system")
              .map((m) => JSON.stringify({ content: m.content, sections: m.sections }))
              .join("\n"),
            lastUser: textOf([...messages].reverse().find((m) => m.role === "user")?.content),
          });
          return typeof reply === "function" ? await reply() : reply;
        },
    ),
  );
}

function isRecordEntry(entry: SessionEntry): boolean {
  return entry.type === "custom" && (entry as { customType?: string }).customType === STATUS_KEY;
}

function recordsIn(entries: SessionEntry[]): UsageLimitResumeRecord[] {
  return entries
    .filter(isRecordEntry)
    .map((entry) => (entry as { data: UsageLimitResumeRecord }).data);
}

function records(rig: Rig): UsageLimitResumeRecord[] {
  return recordsIn(rig.session.sessionManager.getEntries());
}

function lastRecord(rig: Rig): UsageLimitResumeRecord {
  const last = records(rig).at(-1);
  if (!last) throw new Error("no usage-limit-resume record");
  return last;
}

function lastRecordEntryId(rig: Rig): string {
  const entry = rig.session.sessionManager.getEntries().filter(isRecordEntry).at(-1);
  if (!entry) throw new Error("no usage-limit-resume record");
  return entry.id;
}

function lastStatus(rig: Rig): string | undefined {
  return rig.statuses.at(-1);
}

function shownStatuses(rig: Rig): string[] {
  return rig.statuses.filter((status): status is string => status !== undefined);
}

function activeIntervals(rig: Rig): Interval[] {
  return rig.intervals.filter((handle) => !handle.cleared);
}

function simulatedNow(rig: Rig): number {
  return Date.now() + rig.clock.offset;
}

async function tick(rig: Rig): Promise<void> {
  await Promise.all(activeIntervals(rig).map((handle) => handle.callback()));
}

function moveClockTo(rig: Rig, at: number): void {
  rig.clock.offset = at - Date.now();
}

async function finishRuns(rig: Rig): Promise<void> {
  await Promise.all(rig.host.runs);
}

async function resumeAfterReset(rig: Rig, replies: Reply[]): Promise<void> {
  script(rig, replies);
  moveClockTo(rig, Date.parse(lastRecord(rig).resumeAt) + 1000);
  await tick(rig);
  await finishRuns(rig);
}

async function hostPrompt(rig: Rig, text: string): Promise<void> {
  rig.host.inFlight += 1;
  try {
    await rig.session.prompt(text);
  } finally {
    rig.host.inFlight -= 1;
  }
}

function errorEntries(rig: Rig): SessionEntry[] {
  return rig.session.sessionManager.getBranch().filter((entry) => {
    const message = (entry as { message?: { role?: string; stopReason?: string } }).message;
    return (
      entry.type === "message" && message?.role === "assistant" && message.stopReason === "error"
    );
  });
}

function lastErrorEntry(rig: Rig): SessionEntry {
  const last = errorEntries(rig).at(-1);
  if (!last) throw new Error("no error entry");
  return last;
}

function providerOf(entry: SessionEntry): string | undefined {
  return (entry as { message?: { provider?: string } }).message?.provider;
}

function firstUserEntryId(rig: Rig): string {
  const entry = rig.session.sessionManager
    .getBranch()
    .find(
      (e) =>
        e.type === "message" && (e as { message?: { role?: string } }).message?.role === "user",
    );
  if (!entry) throw new Error("no user entry");
  return entry.id;
}

async function failWithZai1308(rig: Rig, prompt = "Do the task.", attempts = 1): Promise<number> {
  const resetAt = wholeSecond(Date.now() + 2 * HOUR);
  script(rig, times(attempts, failure(zai1308(resetAt))));
  await rig.session.prompt(prompt);
  return resetAt;
}

async function failWithClaudeSessionLimit(rig: Rig): Promise<number> {
  const resetAt = nextWholeMinute(Date.now() + 2 * HOUR);
  script(rig, [failure(claudeSessionLimit(resetAt))]);
  await rig.session.prompt("Do the task.");
  return resetAt;
}

async function rehitClaudeSixMinutesPastReset(
  rig: Rig,
  resetAt: number,
  rehitResetAt: number,
): Promise<void> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(resetAt + 6 * MINUTE);
  rig.clock.offset = 0;
  script(rig, [failure(claudeSessionLimit(rehitResetAt))]);
  await tick(rig);
  await finishRuns(rig);
}

function errorMessageOf(entry: SessionEntry): string | undefined {
  return (entry as { message?: { errorMessage?: string } }).message?.errorMessage;
}

async function pendingSessionFile(): Promise<{ file: string; pending: UsageLimitResumeRecord }> {
  const rig = await startRig();
  await failWithZai1308(rig);
  const pending = lastRecord(rig);
  const file = rig.session.sessionManager.getSessionFile();
  if (!file) throw new Error("no session file");
  closeRig(rig);
  return { file, pending };
}

function emitUserBash(rig: Rig): Promise<unknown> {
  return rig.session.extensionRunner.emitUserBash({
    type: "user_bash",
    command: "ls",
    excludeFromContext: false,
    cwd,
  });
}

describe("detecting a usage limit and resuming after it resets", () => {
  it(
    "waits idle after pi's four zai calls, then resumes once with the nonce prompt and closes the chain",
    async () => {
      const rig = await startRig();
      const resetAt = await failWithZai1308(rig);

      expect(rig.faux.state.callCount).toBe(1);
      const error = lastErrorEntry(rig);
      expect(providerOf(error), "the faux provider answered under the zai provider id").toBe(
        PROVIDERS.zai,
      );
      const pending = lastRecord(rig);
      expect(pending).toMatchObject({
        v: 1,
        state: "pending",
        family: "zai",
        window: "five-hour",
        provider: PROVIDERS.zai,
        rehits: 0,
        sessionId: rig.session.sessionId,
        errorEntryId: error.id,
        chainId: error.id,
        observedAt: error.timestamp,
        resetAt: iso(resetAt),
        resumeAt: iso(resetAt + 2 * MINUTE),
      });
      expect(lastStatus(rig)).toMatch(/^auto-resume .+ \(zai 5h\) . \/usage-resume cancel$/);
      expect(activeIntervals(rig)).toHaveLength(1);

      await tick(rig);
      expect(rig.host.calls).toHaveLength(0);
      expect(rig.faux.state.callCount, "no call before the resume time").toBe(1);

      await resumeAfterReset(rig, [success()]);

      expect(rig.host.calls).toHaveLength(1);
      expect(rig.host.runs).toHaveLength(1);
      expect(rig.faux.state.callCount).toBe(2);
      const sent = rig.host.calls[0] ?? "";
      const nonce = RESUME_TEXT_SHAPE.exec(sent)?.[1] ?? "";
      expect(sent).toBe(buildResumeText(nonce));
      expect(rig.requests.at(-1)?.lastUser).toBe(sent);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed", chainId: pending.chainId });
      expect(lastStatus(rig)).toBeUndefined();
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "records nothing, shows no status and leaves pi's four zai calls when both toggles are off",
    async () => {
      const rig = await startRig({ toggles: { fiveHour: false, weeklyOrLonger: false } });
      await failWithZai1308(rig);

      expect(rig.faux.state.callCount).toBe(1);
      expect(errorEntries(rig).length).toBeGreaterThan(0);
      expect(records(rig)).toEqual([]);
      expect(shownStatuses(rig)).toEqual([]);
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "ignores a zai weekly limit while only the five-hour toggle is on, and waits once the weekly toggle is on",
    async () => {
      const rig = await startRig({ toggles: { fiveHour: true, weeklyOrLonger: false } });
      const resetAt = wholeSecond(Date.now() + 3 * 24 * HOUR);
      script(rig, times(4, failure(zai1310(resetAt))));
      await rig.session.prompt("Do the task.");

      expect(rig.faux.state.callCount).toBe(4);
      expect(records(rig)).toEqual([]);

      rig.toggles.weeklyOrLonger = true;
      script(rig, times(4, failure(zai1310(resetAt))));
      await rig.session.prompt("Do the task again.");

      expect(rig.faux.state.callCount).toBe(8);
      expect(records(rig)).toHaveLength(1);
      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        family: "zai",
        window: "weekly-or-longer",
        resetAt: iso(resetAt),
        resumeAt: iso(resetAt + 2 * MINUTE),
      });
      expect(lastStatus(rig)).toMatch(/\(zai weekly\)/);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "takes a gpt reset time as the error entry's time plus N minutes",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.codex });
      script(rig, [failure(codexLimit(104))]);
      await rig.session.prompt("Do the task.");

      expect(rig.faux.state.callCount).toBe(1);
      const error = lastErrorEntry(rig);
      expect(providerOf(error), "the faux provider answered under the openai-codex id").toBe(
        PROVIDERS.codex,
      );
      const observedAt = Date.parse(error.timestamp);
      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        family: "codex",
        window: "five-hour",
        provider: PROVIDERS.codex,
        observedAt: error.timestamp,
        resetAt: iso(observedAt + 104 * MINUTE),
        resumeAt: iso(observedAt + 106 * MINUTE),
      });
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "takes a claude session reset time as the first time the wall clock shows it after the error",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = nextWholeMinute(Date.now() + 2 * HOUR);
      script(rig, [failure(claudeSessionLimit(resetAt))]);
      await rig.session.prompt("Do the task.");

      expect(rig.faux.state.callCount).toBe(1);
      const error = lastErrorEntry(rig);
      expect(providerOf(error)).toBe(PROVIDERS.claude);
      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        family: "claude",
        window: "five-hour",
        provider: PROVIDERS.claude,
        resetAt: iso(resetAt),
        resumeAt: iso(resetAt + 2 * MINUTE),
        wallClock: { timeZone: "Asia/Tokyo" },
      });
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );
});

describe("what ends a wait without a resume", () => {
  it(
    "cancels the wait when the user sends a message, and sends no resume after the reset time",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const pending = lastRecord(rig);

      script(rig, [success("hello back")]);
      await hostPrompt(rig, "Something else first.");

      expect(lastRecord(rig)).toMatchObject({
        state: "cancelled",
        reason: "user-input",
        chainId: pending.chainId,
      });
      expect(lastStatus(rig)).toBeUndefined();
      expect(activeIntervals(rig)).toHaveLength(0);

      moveClockTo(rig, Date.parse(pending.resumeAt) + 1000);
      await tick(rig);
      expect(rig.host.calls).toHaveLength(0);
      expect(rig.faux.state.callCount).toBe(2);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "cancels the wait when the model is set",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const other = rig.faux.getModel("faux-b");
      if (!other) throw new Error("no second faux model");

      await rig.session.setModel(other);

      expect(lastRecord(rig)).toMatchObject({ state: "cancelled", reason: "model-select" });
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(lastStatus(rig)).toBeUndefined();
    },
    TIMEOUT_MS,
  );

  it(
    "keeps the wait when the model is restored, and still resumes after the reset time",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const other = rig.faux.getModel("faux-b");
      if (!other) throw new Error("no second faux model");

      await rig.session.extensionRunner.emit({
        type: "model_select",
        model: other,
        previousModel: rig.faux.getModel(),
        source: "restore",
      });

      expect(lastRecord(rig)).toMatchObject({ state: "pending" });
      expect(activeIntervals(rig)).toHaveLength(1);

      await resumeAfterReset(rig, [success()]);
      expect(rig.host.calls).toHaveLength(1);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed" });
    },
    TIMEOUT_MS,
  );

  it(
    "never waits in a session that is not bound, as a child session is not",
    async () => {
      const rig = await startRig({ bind: "none" });
      await failWithZai1308(rig);

      expect(rig.faux.state.callCount, "pi's own retries run as usual").toBe(1);
      expect(records(rig)).toEqual([]);
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "does not wait after a failed run the user aborted",
    async () => {
      const rig = await startRig();
      rig.session.subscribe((event) => {
        if (
          event.type === "message_end" &&
          event.message.role === "assistant" &&
          (event.message as AssistantMessage).stopReason === "error"
        ) {
          void rig.session.abort();
        }
      });
      await failWithZai1308(rig, "Do the task.", 1);

      expect(
        rig.settled.at(-1),
        "the run settles aborted on an error entry pi did not omit",
      ).toEqual({ aborted: true, lastStopReason: "error", omitted: false });
      expect(records(rig)).toEqual([]);
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(rig.faux.state.callCount).toBe(1);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it.each([
    ["receives no session_start", "none"],
    ["is bound in print mode", "print"],
  ] as const)(
    "does not wait in a session that %s",
    async (_label, bind) => {
      const rig = await startRig({ bind });
      await failWithZai1308(rig);

      expect(rig.faux.state.callCount).toBe(1);
      expect(records(rig)).toEqual([]);
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(shownStatuses(rig)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "does not wait when the user cancels pi's retry of a zai limit",
    async () => {
      const rig = await startRig({ retryBaseDelayMs: 5000 });
      rig.session.subscribe((event) => {
        if (event.type !== "auto_retry_start") return;
        const stop = (): void => {
          if (rig.session.isRetrying) rig.session.abortRetry();
          else setTimeout(stop, 5);
        };
        setTimeout(stop, 0);
      });
      script(rig, [failure(zai1310(wholeSecond(Date.now() + 3 * 24 * HOUR)))]);
      await rig.session.prompt("Do the task.");

      expect(rig.settled.at(-1), "the run settles unaborted on the error pi omitted").toEqual({
        aborted: false,
        lastStopReason: "error",
        omitted: true,
      });
      expect(rig.faux.state.callCount).toBe(1);
      expect(records(rig)).toEqual([]);
      expect(activeIntervals(rig)).toHaveLength(0);
    },
    TIMEOUT_MS,
  );

  it(
    "cancels the wait when the user runs a shell command, and sends no resume after the reset time",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const pending = lastRecord(rig);

      await emitUserBash(rig);

      expect(lastRecord(rig)).toMatchObject({
        state: "cancelled",
        reason: "user-bash",
        chainId: pending.chainId,
      });
      expect(lastStatus(rig)).toBeUndefined();
      moveClockTo(rig, Date.parse(pending.resumeAt) + 1000);
      await tick(rig);
      expect(rig.host.calls).toHaveLength(0);
      expect(rig.faux.state.callCount).toBe(1);
    },
    TIMEOUT_MS,
  );

  it(
    "never arms without a host send path, even after session_start",
    async () => {
      const rig = await startRig({ startResume: false });
      await failWithZai1308(rig);

      expect(rig.faux.state.callCount).toBe(1);
      expect(records(rig)).toEqual([]);
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(shownStatuses(rig)).toEqual([]);
    },
    TIMEOUT_MS,
  );
});

describe("a limit hit again after the resume", () => {
  it(
    "waits for a new future reset time without backing off",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const first = lastRecord(rig);
      const newResetAt = wholeSecond(Date.parse(first.resumeAt) + HOUR);

      await resumeAfterReset(rig, [failure(zai1308(newResetAt))]);

      const rehit = lastRecord(rig);
      expect(rehit).toMatchObject({
        state: "pending",
        rehits: 1,
        chainId: first.chainId,
        errorEntryId: lastErrorEntry(rig).id,
        resetAt: iso(newResetAt),
        resumeAt: iso(newResetAt + 2 * MINUTE),
      });
      expect(rehit.errorEntryId).not.toBe(first.errorEntryId);
      expect(rig.faux.state.callCount).toBe(2);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "backs off 5, 15 and 30 minutes while zai repeats the old reset time, then gives up on the fourth rehit with one notice",
    async () => {
      const rig = await startRig();
      const resetAt = await failWithZai1308(rig);
      const sameText = zai1308(resetAt);
      const chainId = lastRecord(rig).chainId;
      const resumeTimes: number[] = [];

      for (const [rehits, minutes] of [
        [1, 5],
        [2, 15],
        [3, 30],
      ] as const) {
        const before = Date.parse(lastRecord(rig).resumeAt) + 1000;
        await resumeAfterReset(rig, [failure(sameText)]);
        const after = simulatedNow(rig);
        const record = lastRecord(rig);
        expect(record).toMatchObject({ state: "pending", rehits, chainId });
        const backedOffFrom = Date.parse(record.resumeAt) - minutes * MINUTE;
        expect(backedOffFrom).toBeGreaterThanOrEqual(before);
        expect(backedOffFrom).toBeLessThanOrEqual(after);
        resumeTimes.push(Date.parse(record.resumeAt));
      }
      expect(new Set(resumeTimes).size).toBe(3);
      expect(rig.notices).toEqual([]);

      await resumeAfterReset(rig, [failure(sameText)]);

      expect(lastRecord(rig)).toMatchObject({ state: "gave-up", reason: "limit", chainId });
      expect(rig.notices).toHaveLength(1);
      expect(lastStatus(rig)).toBe("auto-resume stopped (limit)");
      expect(rig.host.calls).toHaveLength(4);
      expect(rig.faux.state.callCount).toBe(5);
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "backs off when claude repeats the same wall-clock reset time, keeping the reset on the same day",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = nextWholeMinute(Date.now() + 2 * HOUR);
      const sameText = claudeSessionLimit(resetAt);
      script(rig, [failure(sameText)]);
      await rig.session.prompt("Do the task.");
      const first = lastRecord(rig);
      const before = Date.parse(first.resumeAt) + 1000;

      await resumeAfterReset(rig, [failure(sameText)]);

      const after = simulatedNow(rig);
      const rehit = lastRecord(rig);
      expect(rehit).toMatchObject({
        state: "pending",
        rehits: 1,
        chainId: first.chainId,
        resetAt: iso(resetAt),
        wallClock: first.wallClock,
      });
      const backedOffFrom = Date.parse(rehit.resumeAt) - 5 * MINUTE;
      expect(backedOffFrom).toBeGreaterThanOrEqual(before);
      expect(backedOffFrom).toBeLessThanOrEqual(after);
      expect(rig.faux.state.callCount).toBe(2);
    },
    TIMEOUT_MS,
  );

  it(
    "backs off when claude repeats the same wall-clock time after that time has passed, though the reset time rolls to the next day",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = await failWithClaudeSessionLimit(rig);
      const first = lastRecord(rig);
      expect(first.wallClock).toBeDefined();

      await rehitClaudeSixMinutesPastReset(rig, resetAt, resetAt);

      const rehitAt = resetAt + 6 * MINUTE;
      expect(lastErrorEntry(rig).timestamp).toBe(iso(rehitAt));
      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        rehits: 1,
        chainId: first.chainId,
        resetAt: iso(resetAt + 24 * HOUR),
        resumeAt: iso(rehitAt + 5 * MINUTE),
        wallClock: first.wallClock,
      });
      expect(rig.notices).toEqual([]);
      expect(rig.faux.state.callCount).toBe(2);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "waits for the reset time when claude repeats a wall-clock time still ahead after an early now command",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = await failWithClaudeSessionLimit(rig);
      const first = lastRecord(rig);

      await hostPrompt(rig, "/usage-resume now");
      expect(rig.host.calls).toHaveLength(0);
      script(rig, [failure(claudeSessionLimit(resetAt))]);
      await tick(rig);
      await finishRuns(rig);

      expect(rig.host.calls).toHaveLength(1);
      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        rehits: 1,
        chainId: first.chainId,
        resetAt: iso(resetAt),
        resumeAt: iso(resetAt + 2 * MINUTE),
        wallClock: first.wallClock,
      });
      expect(rig.notices).toEqual([]);
      expect(activeIntervals(rig)).toHaveLength(1);

      rig.clock.offset += 6 * MINUTE;
      await tick(rig);
      expect(rig.host.calls).toHaveLength(1);

      await resumeAfterReset(rig, [success()]);

      expect(rig.host.calls).toHaveLength(2);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed", chainId: first.chainId });
      expect(rig.notices).toEqual([]);
      expect(rig.faux.state.callCount).toBe(3);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "gives up as unparseable when claude names another wall-clock time after that time has passed",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = await failWithClaudeSessionLimit(rig);
      const chainId = lastRecord(rig).chainId;

      await rehitClaudeSixMinutesPastReset(rig, resetAt, resetAt - MINUTE);

      expect(lastErrorEntry(rig).timestamp).toBe(iso(resetAt + 6 * MINUTE));
      expect(lastRecord(rig)).toMatchObject({ state: "gave-up", reason: "unparseable", chainId });
      expect(rig.notices).toHaveLength(1);
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(rig.faux.state.callCount).toBe(2);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "keeps the claude wall-clock time across a reopen, so a rehit after that time has passed still backs off",
    async () => {
      const first = await startRig({ provider: PROVIDERS.claude });
      const resetAt = await failWithClaudeSessionLimit(first);
      const pending = lastRecord(first);
      expect(pending.wallClock).toBeDefined();
      const file = first.session.sessionManager.getSessionFile();
      if (!file) throw new Error("no session file");
      closeRig(first);

      const reopened = await startRig({
        provider: PROVIDERS.claude,
        sessionManager: SessionManager.open(file, sessionDir, cwd),
      });
      expect(activeIntervals(reopened)).toHaveLength(1);
      expect(reopened.notices).toEqual([]);

      await rehitClaudeSixMinutesPastReset(reopened, resetAt, resetAt);

      const rehitAt = resetAt + 6 * MINUTE;
      expect(lastErrorEntry(reopened).timestamp).toBe(iso(rehitAt));
      expect(lastRecord(reopened)).toMatchObject({
        state: "pending",
        rehits: 1,
        chainId: pending.chainId,
        resetAt: iso(resetAt + 24 * HOUR),
        resumeAt: iso(rehitAt + 5 * MINUTE),
        wallClock: pending.wallClock,
      });
      expect(reopened.notices).toEqual([]);
      expect(reopened.faux.state.callCount).toBe(1);
      expect(reopened.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "gives up as unparseable with one notice when the limit error in the chain has no usable reset time",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const chainId = lastRecord(rig).chainId;

      await resumeAfterReset(rig, [failure(ZAI_1308_WITHOUT_RESET_TIME)]);

      expect(lastRecord(rig)).toMatchObject({ state: "gave-up", reason: "unparseable", chainId });
      expect(rig.notices).toHaveLength(1);
      expect(lastStatus(rig)).toBe("auto-resume stopped (unparseable)");
      expect(rig.faux.state.callCount).toBe(2);
      expect(activeIntervals(rig)).toHaveLength(0);
    },
    TIMEOUT_MS,
  );

  it(
    "closes the chain as resumed with no notice when the resumed run ends on an error outside the target forms",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const chainId = lastRecord(rig).chainId;

      await resumeAfterReset(rig, times(4, failure(ZAI_1302_REQUEST_RATE_LIMIT)));

      expect(rig.settled.at(-1)).toEqual({
        aborted: false,
        lastStopReason: "error",
        omitted: false,
      });
      expect(errorMessageOf(lastErrorEntry(rig))).toBe(ZAI_1302_REQUEST_RATE_LIMIT);
      expect(records(rig).map((r) => r.state)).toEqual(["pending", "resumed"]);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed", chainId });
      expect(rig.notices).toEqual([]);
      expect(lastStatus(rig)).toBeUndefined();
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(rig.host.calls).toHaveLength(1);
      expect(rig.faux.state.callCount).toBe(5);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "closes the chain and starts a new one when the resumed run succeeded before the next limit",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig, `${PLAN_MARK} Do the task.`);
      const first = lastRecord(rig);
      const nextResetAt = wholeSecond(Date.now() + 4 * HOUR);

      await resumeAfterReset(rig, [toolRoundTrip(), failure(zai1308(nextResetAt))]);

      const all = records(rig);
      expect(all.at(-2)).toMatchObject({ state: "resumed", chainId: first.chainId });
      const error = lastErrorEntry(rig);
      expect(all.at(-1)).toMatchObject({
        state: "pending",
        rehits: 0,
        chainId: error.id,
        errorEntryId: error.id,
        resetAt: iso(nextResetAt),
        systemPrompt: first.systemPrompt,
      });
      expect(error.id).not.toBe(first.chainId);
      expect(first.systemPrompt).toContain(PLAN_RULE);
      expect(rig.faux.state.callCount).toBe(3);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "closes the chain as cancelled when the user ran a shell command during the resumed run",
    async () => {
      const rig = await startRig();
      const resetAt = await failWithZai1308(rig);
      const sameText = zai1308(resetAt);

      await resumeAfterReset(rig, [
        async () => {
          await emitUserBash(rig);
          return failure(sameText);
        },
      ]);

      expect(records(rig).map((r) => r.state)).toEqual(["pending", "cancelled"]);
      expect(lastRecord(rig)).toMatchObject({ state: "cancelled", reason: "user-bash" });
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(rig.faux.state.callCount).toBe(2);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "waits again when the same resumed run ends on the limit without a shell command",
    async () => {
      const rig = await startRig();
      const resetAt = await failWithZai1308(rig);

      await resumeAfterReset(rig, [failure(zai1308(resetAt))]);

      expect(records(rig).map((r) => r.state)).toEqual(["pending", "pending"]);
      expect(lastRecord(rig)).toMatchObject({ state: "pending", rehits: 1 });
      expect(rig.faux.state.callCount).toBe(2);
    },
    TIMEOUT_MS,
  );
});

describe("the system prompt of the resumed run", () => {
  it(
    "re-attaches the system prompt an earlier extension forced on the failed run, through pi's retries",
    async () => {
      const rig = await startRig();
      script(rig, times(4, failure(zai1310(wholeSecond(Date.now() + 3 * 24 * HOUR)))));
      await rig.session.prompt(`${PLAN_MARK} Do the task.`);
      const failed = rig.requests.slice(0, 4);
      const pending = lastRecord(rig);

      expect(failed).toHaveLength(4);
      expect(new Set(failed.map((r) => r.system)).size).toBe(1);
      expect(failed[0]?.system).toContain(PLAN_RULE);
      expect(pending.systemPrompt).toContain(PLAN_RULE);

      await resumeAfterReset(rig, [success()]);

      const resumed = rig.requests.at(-1);
      expect(resumed?.lastUser).toMatch(RESUME_TEXT_SHAPE);
      expect(resumed?.system).toBe(failed[0]?.system);
      expect(rig.forced.at(-1)).toBe(pending.systemPrompt);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed" });
    },
    TIMEOUT_MS,
  );

  it(
    "forces no system prompt on the resumed run when no extension forced one on the failed run",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const pending = lastRecord(rig);

      expect("systemPrompt" in pending).toBe(false);

      await resumeAfterReset(rig, [success()]);

      expect(rig.forced.at(-1)).toBeUndefined();
      expect(rig.requests.at(-1)?.system).toBe(rig.requests[0]?.system);
      expect(rig.requests.at(-1)?.system, "pi's own sectioned system prompt is sent").toContain(
        '"sections":',
      );
      expect(rig.requests.at(-1)?.system).not.toContain(PLAN_RULE);
    },
    TIMEOUT_MS,
  );

  it(
    "re-attaches the chain's first system prompt on the second resume as well",
    async () => {
      const rig = await startRig();
      const resetAt = await failWithZai1308(rig, `${PLAN_MARK} Do the task.`);
      const failedSystem = rig.requests[0]?.system;

      await resumeAfterReset(rig, [failure(zai1308(resetAt))]);
      const firstResume = rig.requests.at(-1);
      expect(lastRecord(rig)).toMatchObject({ state: "pending", rehits: 1 });
      expect("systemPrompt" in lastRecord(rig)).toBe(false);

      await resumeAfterReset(rig, [success()]);
      const secondResume = rig.requests.at(-1);

      expect(firstResume?.lastUser).toMatch(RESUME_TEXT_SHAPE);
      expect(secondResume?.lastUser).toMatch(RESUME_TEXT_SHAPE);
      expect(secondResume?.lastUser).not.toBe(firstResume?.lastUser);
      expect(failedSystem).toContain(PLAN_RULE);
      expect(firstResume?.system).toBe(failedSystem);
      expect(secondResume?.system).toBe(failedSystem);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed" });
      expect(rig.faux.state.callCount).toBe(3);
    },
    TIMEOUT_MS,
  );

  it(
    "re-attaches the system prompt forced on a failed run that an idle custom message started, env section included",
    async () => {
      const sender = customMessageSender();
      const rig = await startRig({
        extensionsBeforeResume: [hermeticEnvPreamble(), customRunMode, sender.factory],
      });
      script(rig, [success(), failure(zai1308(wholeSecond(Date.now() + 2 * HOUR)))]);
      await rig.session.prompt("Do the task.");
      sender.send("Continue with the next step.");
      await rig.session.waitForIdle();
      const userRun = rig.requests[0];
      const customRun = rig.requests[1];
      const pending = lastRecord(rig);

      expect(rig.faux.state.callCount).toBe(2);
      expect(userRun?.system).not.toContain(CUSTOM_RUN_RULE);
      expect(customRun?.system).toContain(CUSTOM_RUN_RULE);
      expect(occurrences(customRun?.system, ENV_HEADING)).toBe(1);
      expect(pending).toMatchObject({ state: "pending", family: "zai" });
      expect(pending.systemPrompt).toContain(CUSTOM_RUN_RULE);
      expect(pending.systemPrompt).toContain(ENV_HEADING);

      await resumeAfterReset(rig, [success()]);

      const resumed = rig.requests.at(-1);
      expect(rig.host.calls).toHaveLength(1);
      expect(rig.host.calls[0]).toMatch(RESUME_TEXT_SHAPE);
      expect(resumed?.system).toBe(customRun?.system);
      expect(occurrences(resumed?.system, ENV_HEADING)).toBe(1);
      expect(rig.forced.at(-1)).toBe(pending.systemPrompt);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed" });
    },
    TIMEOUT_MS,
  );
});

describe("restoring a wait from the session file", () => {
  it(
    "resumes a wait whose resume time is still ahead",
    async () => {
      const { file, pending } = await pendingSessionFile();
      const reopened = await startRig({
        sessionManager: SessionManager.open(file, sessionDir, cwd),
      });

      expect(lastStatus(reopened)).toMatch(/^auto-resume .+ \(zai 5h\) /);
      expect(activeIntervals(reopened)).toHaveLength(1);
      expect(reopened.notices).toEqual([]);
      await tick(reopened);
      expect(reopened.host.calls).toHaveLength(0);

      await resumeAfterReset(reopened, [success()]);

      expect(reopened.host.calls).toHaveLength(1);
      expect(reopened.requests.at(-1)?.lastUser).toMatch(RESUME_TEXT_SHAPE);
      expect(lastRecord(reopened)).toMatchObject({ state: "resumed", chainId: pending.chainId });
    },
    TIMEOUT_MS,
  );

  it(
    "does not send a wait whose resume time has passed, and shows it with one notice",
    async () => {
      const { file, pending } = await pendingSessionFile();
      const reopened = await startRig({
        sessionManager: SessionManager.open(file, sessionDir, cwd),
        offset: Date.parse(pending.resumeAt) + 1000 - Date.now(),
      });

      expect(lastStatus(reopened)).toMatch(/^auto-resume overdue since /);
      expect(reopened.notices).toHaveLength(1);
      await tick(reopened);
      expect(reopened.host.calls).toHaveLength(0);
      expect(reopened.notices).toHaveLength(1);

      await hostPrompt(reopened, "/usage-resume now");
      expect(reopened.host.calls).toHaveLength(0);
      script(reopened, [success()]);
      await tick(reopened);
      await finishRuns(reopened);

      expect(reopened.host.calls).toHaveLength(1);
      expect(lastRecord(reopened)).toMatchObject({ state: "resumed" });
      expect(reopened.notices).toHaveLength(1);
    },
    TIMEOUT_MS,
  );

  it(
    "closes a wait whose resume time has passed as cancelled when its toggle is off at the reopen, with no notice, status or tick",
    async () => {
      const { file, pending } = await pendingSessionFile();
      const reopened = await startRig({
        sessionManager: SessionManager.open(file, sessionDir, cwd),
        toggles: { fiveHour: false, weeklyOrLonger: true },
        offset: Date.parse(pending.resumeAt) + 1000 - Date.now(),
      });

      expect(reopened.notices).toEqual([]);
      expect(shownStatuses(reopened)).toEqual([]);
      expect(activeIntervals(reopened)).toHaveLength(0);
      expect(records(reopened).map((r) => r.state)).toEqual(["pending", "cancelled"]);
      expect(lastRecord(reopened)).toMatchObject({
        state: "cancelled",
        reason: "toggle-off",
        chainId: pending.chainId,
      });
      expect(reopened.host.calls).toHaveLength(0);
    },
    TIMEOUT_MS,
  );

  it(
    "ignores the wait in a fork, whose session id differs",
    async () => {
      const { file, pending } = await pendingSessionFile();
      const fork = SessionManager.forkFrom(file, cwd, sessionDir);
      expect(fork.getSessionId()).not.toBe(pending.sessionId);
      expect(recordsIn(fork.getBranch()).at(-1)).toMatchObject({
        state: "pending",
        sessionId: pending.sessionId,
      });

      const reopened = await startRig({ sessionManager: fork });

      expect(shownStatuses(reopened)).toEqual([]);
      expect(activeIntervals(reopened)).toHaveLength(0);
      moveClockTo(reopened, Date.parse(pending.resumeAt) + 1000);
      await tick(reopened);
      expect(reopened.host.calls).toHaveLength(0);
    },
    TIMEOUT_MS,
  );

  it(
    "ignores a pending wait whose chain was cancelled on another branch",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const pending = lastRecord(rig);
      const pendingEntryId = lastRecordEntryId(rig);

      await rig.session.navigateTree(firstUserEntryId(rig));
      expect(lastRecord(rig)).toMatchObject({ state: "cancelled", reason: "tree" });
      await rig.session.navigateTree(pendingEntryId);
      rig.session.sessionManager.appendCustomEntry("test-marker", { on: "the pending branch" });
      const file = rig.session.sessionManager.getSessionFile();
      if (!file) throw new Error("no session file");
      closeRig(rig);

      const manager = SessionManager.open(file, sessionDir, cwd);
      expect(recordsIn(manager.getBranch()).at(-1)).toMatchObject({
        state: "pending",
        chainId: pending.chainId,
        sessionId: manager.getSessionId(),
      });
      expect(recordsIn(manager.getEntries()).at(-1)).toMatchObject({
        state: "cancelled",
        chainId: pending.chainId,
      });
      const reopened = await startRig({ sessionManager: manager });

      expect(shownStatuses(reopened)).toEqual([]);
      expect(activeIntervals(reopened)).toHaveLength(0);
      moveClockTo(reopened, Date.parse(pending.resumeAt) + 1000);
      await tick(reopened);
      expect(reopened.host.calls).toHaveLength(0);
    },
    TIMEOUT_MS,
  );
});

describe("session_start arriving again on the same runtime", () => {
  it(
    "restores and starts one tick at the first bind, and adds no tick at the second",
    async () => {
      const { file } = await pendingSessionFile();
      const reopened = await startRig({
        sessionManager: SessionManager.open(file, sessionDir, cwd),
      });

      expect(activeIntervals(reopened)).toHaveLength(1);
      expect(lastStatus(reopened)).toMatch(/^auto-resume /);

      await reopened.session.bindExtensions({ mode: "rpc" });

      expect(reopened.intervals).toHaveLength(1);
      expect(activeIntervals(reopened)).toHaveLength(1);
      expect(lastStatus(reopened)).toMatch(/^auto-resume /);

      await resumeAfterReset(reopened, [success()]);
      expect(reopened.host.calls).toHaveLength(1);
      expect(lastRecord(reopened)).toMatchObject({ state: "resumed" });
    },
    TIMEOUT_MS,
  );

  it(
    "notifies an overdue wait once across two binds and keeps one tick",
    async () => {
      const { file, pending } = await pendingSessionFile();
      const reopened = await startRig({
        sessionManager: SessionManager.open(file, sessionDir, cwd),
        offset: Date.parse(pending.resumeAt) + 1000 - Date.now(),
      });
      expect(reopened.notices).toHaveLength(1);

      await reopened.session.bindExtensions({ mode: "rpc" });
      await tick(reopened);

      expect(reopened.notices).toHaveLength(1);
      expect(reopened.intervals).toHaveLength(1);
      expect(activeIntervals(reopened)).toHaveLength(1);
      expect(reopened.host.calls).toHaveLength(0);
    },
    TIMEOUT_MS,
  );

  it(
    "does not bring back a wait the tree navigation cancelled when the user navigates back",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const pending = lastRecord(rig);
      const pendingEntryId = lastRecordEntryId(rig);

      await rig.session.navigateTree(firstUserEntryId(rig));
      expect(lastRecord(rig)).toMatchObject({ state: "cancelled", reason: "tree" });
      await rig.session.navigateTree(pendingEntryId);
      await rig.session.bindExtensions({ mode: "rpc" });

      expect(activeIntervals(rig)).toHaveLength(0);
      expect(lastStatus(rig)).toBeUndefined();
      moveClockTo(rig, Date.parse(pending.resumeAt) + 1000);
      await tick(rig);
      expect(rig.host.calls).toHaveLength(0);
    },
    TIMEOUT_MS,
  );
});

describe("the host's answer to the resume send", () => {
  it(
    "returns to the wait when the host is busy and starts one run at the next tick",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      script(rig, [success()]);
      moveClockTo(rig, Date.parse(lastRecord(rig).resumeAt) + 1000);

      rig.host.inFlight = 1;
      await tick(rig);
      expect(rig.host.calls).toHaveLength(1);
      expect(rig.host.runs).toHaveLength(0);
      expect(rig.faux.state.callCount).toBe(1);
      expect(lastRecord(rig)).toMatchObject({ state: "pending" });
      expect(lastStatus(rig)).toMatch(/^auto-resume .+ \/usage-resume cancel$/);

      rig.host.inFlight = 0;
      await tick(rig);
      await finishRuns(rig);

      expect(rig.host.calls).toHaveLength(2);
      expect(rig.host.runs).toHaveLength(1);
      expect(rig.faux.state.callCount).toBe(2);
      expect(rig.statuses).toContain("auto-resume running (zai 5h)");
      expect(lastRecord(rig)).toMatchObject({ state: "resumed" });
    },
    TIMEOUT_MS,
  );

  it(
    "never starts the run while the host stays busy",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      rig.host.answer = () => Promise.resolve("busy");
      moveClockTo(rig, Date.parse(lastRecord(rig).resumeAt) + 1000);

      await tick(rig);
      await tick(rig);

      expect(rig.host.calls).toHaveLength(2);
      expect(rig.host.runs).toHaveLength(0);
      expect(rig.faux.state.callCount).toBe(1);
      expect(lastRecord(rig)).toMatchObject({ state: "pending" });
    },
    TIMEOUT_MS,
  );

  it.each([
    ["an error", { error: "Authentication failed" }],
    ["not-started", "not-started"],
  ] as const)(
    "gives up as send-failed with one notice when the host answers %s",
    async (_label, answer) => {
      const rig = await startRig();
      await failWithZai1308(rig);
      rig.host.answer = () => Promise.resolve(answer);
      moveClockTo(rig, Date.parse(lastRecord(rig).resumeAt) + 1000);

      await tick(rig);
      await tick(rig);

      expect(lastRecord(rig)).toMatchObject({ state: "gave-up", reason: "send-failed" });
      expect(rig.notices).toHaveLength(1);
      expect(lastStatus(rig)).toBe("auto-resume stopped (send-failed)");
      expect(rig.host.calls).toHaveLength(1);
      expect(activeIntervals(rig)).toHaveLength(0);
    },
    TIMEOUT_MS,
  );

  it.each([
    ["the cancel command", "/usage-resume cancel", "command"],
    ["a message from the user", "I will do it myself.", "user-input"],
  ] as const)(
    "waits on an unanswered send without sending again, is cancelled by %s, and still re-attaches the system prompt to the sent prompt's run",
    async (_label, text, reason) => {
      const rig = await startRig();
      await failWithZai1308(rig, `${PLAN_MARK} Do the task.`);
      const failedSystem = rig.requests[0]?.system;
      const recordCount = records(rig).length;
      rig.host.answer = () => new Promise<StartResumeResult>(() => {});
      moveClockTo(rig, Date.parse(lastRecord(rig).resumeAt) + 1000);

      void tick(rig);
      expect(rig.host.calls).toHaveLength(1);
      expect(lastStatus(rig)).toBe("auto-resume sending (zai 5h)");
      rig.clock.offset += MINUTE;
      void tick(rig);
      rig.clock.offset += MINUTE;
      void tick(rig);
      expect(rig.host.calls).toHaveLength(1);
      expect(records(rig)).toHaveLength(recordCount);
      expect(rig.notices).toEqual([]);

      script(rig, [success()]);
      await hostPrompt(rig, text);

      expect(lastRecord(rig)).toMatchObject({ state: "cancelled", reason });
      expect(lastStatus(rig)).toBeUndefined();
      const afterCancel = records(rig).length;

      script(rig, [failure(zai1308(wholeSecond(Date.now() + 2 * HOUR)))]);
      await rig.session.prompt(rig.host.calls[0] ?? "", {
        source: "extension",
        expandPromptTemplates: false,
      });

      const sentRun = rig.requests.at(-1);
      expect(sentRun?.lastUser).toBe(rig.host.calls[0]);
      expect(sentRun?.system, "the sent prompt's run gets the chain's system prompt").toBe(
        failedSystem,
      );
      expect(records(rig)).toHaveLength(afterCancel);
      expect(activeIntervals(rig)).toHaveLength(0);
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );
});

describe("the resume deadline", () => {
  it(
    "sends at the first tick after the machine slept far past the resume time",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      script(rig, [success()]);
      moveClockTo(rig, Date.parse(lastRecord(rig).resumeAt) + 3 * 24 * 60 * MINUTE);

      await tick(rig);
      await finishRuns(rig);

      expect(rig.host.calls).toHaveLength(1);
      expect(rig.notices).toEqual([]);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed" });
    },
    TIMEOUT_MS,
  );

  it(
    "still sends nine minutes past the resume time",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      script(rig, [success()]);
      moveClockTo(rig, Date.parse(lastRecord(rig).resumeAt) + 9 * MINUTE);

      await tick(rig);
      await finishRuns(rig);

      expect(rig.host.calls).toHaveLength(1);
      expect(rig.notices).toEqual([]);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed" });
    },
    TIMEOUT_MS,
  );

  it(
    "moves the resume time to now on the now command without sending from the command, and sends at the next tick",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const pending = lastRecord(rig);

      const before = simulatedNow(rig);
      await hostPrompt(rig, "/usage-resume now");
      const after = simulatedNow(rig);

      expect(rig.host.calls).toHaveLength(0);
      const moved = lastRecord(rig);
      expect(moved).toMatchObject({ state: "pending", chainId: pending.chainId, rehits: 0 });
      expect(Date.parse(moved.resumeAt)).toBeGreaterThanOrEqual(before);
      expect(Date.parse(moved.resumeAt)).toBeLessThanOrEqual(after);
      expect(Date.parse(moved.resumeAt)).toBeLessThan(Date.parse(pending.resumeAt));

      script(rig, [success()]);
      await tick(rig);
      await finishRuns(rig);

      expect(rig.host.calls).toHaveLength(1);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed" });
    },
    TIMEOUT_MS,
  );
});

const CLAUDE_NOT_A_TARGET_FORM = "Subprocess failed: Claude Code returned an error result";

type RateLimitInfo = Record<string, string | number>;

function rejectedInfo(resetAt: number, rateLimitType = "five_hour"): RateLimitInfo {
  return { status: "rejected", rateLimitType, resetsAt: wholeSecond(resetAt) / 1000 };
}

function claudeRateLimitDiagnostic(
  info: RateLimitInfo,
): NonNullable<AssistantMessage["diagnostics"]>[number] {
  return {
    type: "claude_rate_limit",
    timestamp: Date.now(),
    details: { rateLimitInfo: info, receivedAt: Date.now() },
  };
}

function failureWithRateLimit(errorMessage: string, info: RateLimitInfo): AssistantMessage {
  return { ...failure(errorMessage), diagnostics: [claudeRateLimitDiagnostic(info)] };
}

describe("a claude limit that carries structured rate limit diagnostics", () => {
  it(
    "waits until resetsAt even though the message is not a target form, records source structured, then resumes",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = wholeSecond(Date.now() + 2 * HOUR);
      script(rig, [failureWithRateLimit(CLAUDE_NOT_A_TARGET_FORM, rejectedInfo(resetAt))]);
      await rig.session.prompt("Do the task.");

      expect(rig.faux.state.callCount).toBe(1);
      const pending = lastRecord(rig);
      expect(pending).toMatchObject({
        state: "pending",
        family: "claude",
        window: "five-hour",
        provider: PROVIDERS.claude,
        rehits: 0,
        source: "structured",
        resetAt: iso(resetAt),
        resumeAt: iso(resetAt + 2 * MINUTE),
      });
      expect(pending.wallClock).toBeUndefined();
      expect(lastStatus(rig)).toMatch(/^auto-resume .+ \(claude 5h\) . \/usage-resume cancel$/);

      await resumeAfterReset(rig, [success()]);

      expect(rig.host.calls).toHaveLength(1);
      expect(lastRecord(rig)).toMatchObject({
        state: "resumed",
        chainId: pending.chainId,
        source: "structured",
      });
      expect(rig.faux.getPendingResponseCount()).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "takes the reset time from resetsAt, not from the wording, when both are present",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = wholeSecond(Date.now() + 3 * HOUR);
      const wordingResetAt = nextWholeMinute(Date.now() + 90 * MINUTE);
      script(rig, [
        failureWithRateLimit(claudeSessionLimit(wordingResetAt), rejectedInfo(resetAt)),
      ]);
      await rig.session.prompt("Do the task.");

      expect(lastRecord(rig)).toMatchObject({ source: "structured", resetAt: iso(resetAt) });
      expect(lastRecord(rig).resetAt).not.toBe(iso(wordingResetAt));
    },
    TIMEOUT_MS,
  );

  it(
    "reads the last claude_rate_limit element and skips other diagnostic types",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = wholeSecond(Date.now() + 2 * HOUR);
      script(rig, [
        {
          ...failure(CLAUDE_NOT_A_TARGET_FORM),
          diagnostics: [
            claudeRateLimitDiagnostic(rejectedInfo(Date.now() - 3 * HOUR, "seven_day")),
            { type: "provider_transport_failure", timestamp: Date.now() },
            claudeRateLimitDiagnostic(rejectedInfo(resetAt)),
            { type: "provider_transport_failure", timestamp: Date.now() },
          ],
        },
      ]);
      await rig.session.prompt("Do the task.");

      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        window: "five-hour",
        source: "structured",
        resetAt: iso(resetAt),
      });
    },
    TIMEOUT_MS,
  );

  it(
    "treats a seven_day_opus limit as weekly-or-longer and applies the weekly toggle",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude, toggles: { fiveHour: true } });
      const resetAt = wholeSecond(Date.now() + 3 * 24 * HOUR);
      script(rig, [
        failureWithRateLimit(
          `Subprocess failed: You've reached your Opus limit ${DOT} resets 3pm (Asia/Tokyo)`,
          rejectedInfo(resetAt, "seven_day_opus"),
        ),
      ]);
      await rig.session.prompt("Do the task.");
      expect(records(rig), "the weekly toggle is off").toEqual([]);
      expect(shownStatuses(rig)).toEqual([]);

      rig.toggles.weeklyOrLonger = true;
      script(rig, [
        failureWithRateLimit(
          `Subprocess failed: You've reached your Opus limit ${DOT} resets 3pm (Asia/Tokyo)`,
          rejectedInfo(resetAt, "seven_day_opus"),
        ),
      ]);
      await rig.session.prompt("Do the task again.");
      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        family: "claude",
        window: "weekly-or-longer",
        source: "structured",
        resetAt: iso(resetAt),
      });
      expect(lastStatus(rig)).toMatch(/\(claude weekly\)/);
    },
    TIMEOUT_MS,
  );

  it(
    "ignores an overage limit whose message is not a target form",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      script(rig, [
        failureWithRateLimit(
          CLAUDE_NOT_A_TARGET_FORM,
          rejectedInfo(Date.now() + 2 * HOUR, "overage"),
        ),
      ]);
      await rig.session.prompt("Do the task.");

      expect(records(rig)).toEqual([]);
      expect(shownStatuses(rig)).toEqual([]);
      expect(activeIntervals(rig)).toHaveLength(0);
    },
    TIMEOUT_MS,
  );

  it(
    "does not wait on a structured limit that carries an errorCode when the message is not a target form",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      script(rig, [
        failureWithRateLimit(CLAUDE_NOT_A_TARGET_FORM, {
          ...rejectedInfo(Date.now() + 2 * HOUR),
          errorCode: "credits_required",
        }),
      ]);
      await rig.session.prompt("Do the task.");

      expect(records(rig)).toEqual([]);
      expect(shownStatuses(rig)).toEqual([]);
      expect(activeIntervals(rig)).toHaveLength(0);
    },
    TIMEOUT_MS,
  );

  it(
    "reads the wording, with source message, when the structured limit carries an errorCode",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = nextWholeMinute(Date.now() + 2 * HOUR);
      script(rig, [
        failureWithRateLimit(claudeSessionLimit(resetAt), {
          ...rejectedInfo(Date.now() + 4 * HOUR),
          errorCode: "credits_required",
        }),
      ]);
      await rig.session.prompt("Do the task.");

      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        source: "message",
        resetAt: iso(resetAt),
      });
    },
    TIMEOUT_MS,
  );

  it(
    "still applies the range check: a resetsAt long before the error is ignored",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      script(rig, [
        failureWithRateLimit(CLAUDE_NOT_A_TARGET_FORM, rejectedInfo(Date.now() - HOUR)),
      ]);
      await rig.session.prompt("Do the task.");

      expect(records(rig)).toEqual([]);
      expect(shownStatuses(rig)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "still applies the range check: a resetsAt beyond the five-hour upper bound is ignored",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      script(rig, [
        failureWithRateLimit(CLAUDE_NOT_A_TARGET_FORM, rejectedInfo(Date.now() + 6 * HOUR)),
      ]);
      await rig.session.prompt("Do the task.");

      expect(records(rig)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "falls back to the wording, with source message, when the diagnostic status is allowed",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = nextWholeMinute(Date.now() + 2 * HOUR);
      script(rig, [
        failureWithRateLimit(claudeSessionLimit(resetAt), {
          ...rejectedInfo(Date.now() + 4 * HOUR),
          status: "allowed",
        }),
      ]);
      await rig.session.prompt("Do the task.");

      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        source: "message",
        resetAt: iso(resetAt),
        wallClock: { timeZone: "Asia/Tokyo" },
      });
    },
    TIMEOUT_MS,
  );

  it(
    "falls back to the wording when the diagnostic has no usable rateLimitInfo",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = nextWholeMinute(Date.now() + 2 * HOUR);
      script(rig, [
        {
          ...failure(claudeSessionLimit(resetAt)),
          diagnostics: [
            { type: "claude_rate_limit", timestamp: Date.now(), details: {} },
            { type: "claude_rate_limit", timestamp: Date.now(), details: { rateLimitInfo: "x" } },
          ],
        },
      ]);
      await rig.session.prompt("Do the task.");

      expect(lastRecord(rig)).toMatchObject({ state: "pending", source: "message" });
    },
    TIMEOUT_MS,
  );

  it(
    "records source message for a wording-only claude limit, including the 5-hour wording",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = nextWholeMinute(Date.now() + 2 * HOUR);
      script(rig, [
        failure(
          `Subprocess failed: You've hit your 5-hour limit ${DOT} resets ${tokyoWallClock(resetAt)} (Asia/Tokyo)`,
        ),
      ]);
      await rig.session.prompt("Do the task.");

      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        family: "claude",
        window: "five-hour",
        source: "message",
        resetAt: iso(resetAt),
      });
    },
    TIMEOUT_MS,
  );

  it(
    "records source message for zai and codex waits",
    async () => {
      const zai = await startRig();
      await failWithZai1308(zai);
      expect(lastRecord(zai)).toMatchObject({ family: "zai", source: "message" });

      const codex = await startRig({ provider: PROVIDERS.codex });
      script(codex, [failure(codexLimit(104))]);
      await codex.session.prompt("Do the task.");
      expect(lastRecord(codex)).toMatchObject({ family: "codex", source: "message" });
    },
    TIMEOUT_MS,
  );

  it(
    "waits until the new resetsAt when a resumed run is rejected again with a later reset",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = wholeSecond(Date.now() + 2 * HOUR);
      script(rig, [failureWithRateLimit(CLAUDE_NOT_A_TARGET_FORM, rejectedInfo(resetAt))]);
      await rig.session.prompt("Do the task.");
      const pending = lastRecord(rig);

      const rehitAt = resetAt + 6 * MINUTE;
      const nextReset = wholeSecond(rehitAt + 3 * HOUR);
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(rehitAt);
      rig.clock.offset = 0;
      script(rig, [failureWithRateLimit(CLAUDE_NOT_A_TARGET_FORM, rejectedInfo(nextReset))]);
      await tick(rig);
      await finishRuns(rig);

      expect(lastErrorEntry(rig).timestamp).toBe(iso(rehitAt));
      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        chainId: pending.chainId,
        rehits: 1,
        source: "structured",
        resetAt: iso(nextReset),
        resumeAt: iso(nextReset + 2 * MINUTE),
      });
      expect(rig.notices).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "backs off when a resumed run is rejected again with a resetsAt that has already passed",
    async () => {
      const rig = await startRig({ provider: PROVIDERS.claude });
      const resetAt = wholeSecond(Date.now() + 2 * HOUR);
      script(rig, [failureWithRateLimit(CLAUDE_NOT_A_TARGET_FORM, rejectedInfo(resetAt))]);
      await rig.session.prompt("Do the task.");
      const pending = lastRecord(rig);

      const rehitAt = resetAt + 6 * MINUTE;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(rehitAt);
      rig.clock.offset = 0;
      script(rig, [failureWithRateLimit(CLAUDE_NOT_A_TARGET_FORM, rejectedInfo(resetAt))]);
      await tick(rig);
      await finishRuns(rig);

      expect(lastRecord(rig)).toMatchObject({
        state: "pending",
        chainId: pending.chainId,
        rehits: 1,
        source: "structured",
        resumeAt: iso(rehitAt + 5 * MINUTE),
      });
    },
    TIMEOUT_MS,
  );

  it(
    "keeps source structured across a reopen and reads a record that has no source",
    async () => {
      const first = await startRig({ provider: PROVIDERS.claude });
      const resetAt = wholeSecond(Date.now() + 2 * HOUR);
      script(first, [failureWithRateLimit(CLAUDE_NOT_A_TARGET_FORM, rejectedInfo(resetAt))]);
      await first.session.prompt("Do the task.");
      const pending = lastRecord(first);
      expect(pending.source).toBe("structured");
      const file = first.session.sessionManager.getSessionFile();
      if (!file) throw new Error("no session file");
      closeRig(first);

      const reopened = await startRig({
        provider: PROVIDERS.claude,
        sessionManager: SessionManager.open(file, sessionDir, cwd),
      });
      expect(activeIntervals(reopened)).toHaveLength(1);
      await resumeAfterReset(reopened, [success()]);
      expect(lastRecord(reopened)).toMatchObject({
        state: "resumed",
        chainId: pending.chainId,
        source: "structured",
      });
      closeRig(reopened);

      const old = await startRig({ provider: PROVIDERS.claude });
      const oldResetAt = wholeSecond(Date.now() + 2 * HOUR);
      const error = failure(CLAUDE_NOT_A_TARGET_FORM);
      script(old, [error]);
      await old.session.prompt("Do the task.");
      const errorId = lastErrorEntry(old).id;
      const { source: _omitted, ...withoutSource } = {
        ...pending,
        sessionId: old.session.sessionId,
        chainId: errorId,
        errorEntryId: errorId,
        observedAt: iso(Date.now()),
        resetAt: iso(oldResetAt),
        resumeAt: iso(oldResetAt + 2 * MINUTE),
      };
      old.session.sessionManager.appendCustomEntry(STATUS_KEY, withoutSource);
      const oldFile = old.session.sessionManager.getSessionFile();
      if (!oldFile) throw new Error("no session file");
      closeRig(old);

      const restored = await startRig({
        provider: PROVIDERS.claude,
        sessionManager: SessionManager.open(oldFile, sessionDir, cwd),
      });
      expect(activeIntervals(restored)).toHaveLength(1);
      expect(restored.notices).toEqual([]);
      expect(lastStatus(restored)).toMatch(/\(claude 5h\)/);
      await resumeAfterReset(restored, [success()]);
      expect(restored.host.calls).toHaveLength(1);
      const closed = lastRecord(restored);
      expect(closed.state).toBe("resumed");
      expect(closed.source).toBeUndefined();
    },
    TIMEOUT_MS,
  );
});

function scheduledSeq(rig: Rig): boolean[] {
  return rig.reports.map((report) => report.scheduled);
}

describe("the report of whether the extension will resume the session by itself", () => {
  it(
    "names the session of the runtime and reports false once at the first bind when there is no wait",
    async () => {
      const rig = await startRig();

      expect(rig.reports).toEqual([{ sessionId: rig.session.sessionId, scheduled: false }]);
    },
    TIMEOUT_MS,
  );

  it(
    "reports true when a run ends on a usage limit, before the session's other listeners see agent_settled",
    async () => {
      const rig = await startRig();
      const atSettle: boolean[][] = [];
      rig.session.subscribe((event) => {
        if (event.type === "agent_settled") atSettle.push(scheduledSeq(rig));
      });

      await failWithZai1308(rig);

      expect(scheduledSeq(rig)).toEqual([false, true]);
      expect(atSettle, "the listener saw the wait already reported").toEqual([[false, true]]);
      expect(lastRecord(rig)).toMatchObject({ state: "pending" });
    },
    TIMEOUT_MS,
  );

  it(
    "reports nothing for a run that ends on an error that is not a usage limit",
    async () => {
      const rig = await startRig();
      script(rig, [failure("Invalid API key")]);

      await rig.session.prompt("Do the task.");

      expect(errorEntries(rig).length).toBeGreaterThan(0);
      expect(scheduledSeq(rig)).toEqual([false]);
    },
    TIMEOUT_MS,
  );

  it(
    "keeps reporting true while the resume is being sent and has not been answered",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      rig.host.answer = () => new Promise<StartResumeResult>(() => {});
      moveClockTo(rig, Date.parse(lastRecord(rig).resumeAt) + 1000);

      void tick(rig);

      expect(lastStatus(rig)).toBe("auto-resume sending (zai 5h)");
      expect(rig.host.calls).toHaveLength(1);
      expect(scheduledSeq(rig)).toEqual([false, true]);
    },
    TIMEOUT_MS,
  );

  it(
    "keeps reporting true through the host's busy answer, which returns the wait to pending",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      moveClockTo(rig, Date.parse(lastRecord(rig).resumeAt) + 1000);
      rig.host.inFlight = 1;

      await tick(rig);

      expect(rig.host.calls).toHaveLength(1);
      expect(lastRecord(rig)).toMatchObject({ state: "pending" });
      expect(scheduledSeq(rig)).toEqual([false, true]);
    },
    TIMEOUT_MS,
  );

  it(
    "reports false when the resume's run starts, before that run's first provider call",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const atCall: boolean[][] = [];

      await resumeAfterReset(rig, [
        async () => {
          atCall.push(scheduledSeq(rig));
          return success();
        },
      ]);

      expect(atCall).toEqual([[false, true, false]]);
      expect(scheduledSeq(rig)).toEqual([false, true, false]);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed" });
    },
    TIMEOUT_MS,
  );

  it.each([
    ["the cancel command", "/usage-resume cancel"],
    ["a message from the user", "I will do it myself."],
  ] as const)(
    "reports false when %s ends the wait",
    async (_label, text) => {
      const rig = await startRig();
      await failWithZai1308(rig);
      script(rig, [success("hello back")]);

      await hostPrompt(rig, text);

      expect(lastRecord(rig)).toMatchObject({ state: "cancelled" });
      expect(scheduledSeq(rig)).toEqual([false, true, false]);
    },
    TIMEOUT_MS,
  );

  it(
    "reports false when the extension gives up after the host's send failed",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      rig.host.answer = () => Promise.resolve({ error: "Authentication failed" });
      moveClockTo(rig, Date.parse(lastRecord(rig).resumeAt) + 1000);

      await tick(rig);
      await tick(rig);

      expect(lastRecord(rig)).toMatchObject({ state: "gave-up", reason: "send-failed" });
      expect(scheduledSeq(rig)).toEqual([false, true, false]);
    },
    TIMEOUT_MS,
  );

  it(
    "reports false when a model change ends the wait",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      const other = rig.faux.getModel("faux-b");
      if (!other) throw new Error("no second faux model");

      await rig.session.setModel(other);

      expect(lastRecord(rig)).toMatchObject({ state: "cancelled" });
      expect(scheduledSeq(rig)).toEqual([false, true, false]);
    },
    TIMEOUT_MS,
  );

  it(
    "reports only true for a wait restored from the file whose resume time is still ahead",
    async () => {
      const { file } = await pendingSessionFile();

      const reopened = await startRig({
        sessionManager: SessionManager.open(file, sessionDir, cwd),
      });

      expect(reopened.reports.length).toBeGreaterThan(0);
      expect(scheduledSeq(reopened).every((scheduled) => scheduled)).toBe(true);
      expect(lastStatus(reopened)).toMatch(/^auto-resume .+ \(zai 5h\) /);
    },
    TIMEOUT_MS,
  );

  it(
    "reports only false for a wait restored from the file whose resume time has passed",
    async () => {
      const { file, pending } = await pendingSessionFile();

      const reopened = await startRig({
        sessionManager: SessionManager.open(file, sessionDir, cwd),
        offset: Date.parse(pending.resumeAt) + 1000 - Date.now(),
      });

      expect(lastStatus(reopened)).toMatch(/^auto-resume overdue since /);
      expect(reopened.reports.length).toBeGreaterThan(0);
      expect(scheduledSeq(reopened).some((scheduled) => scheduled)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "reports true when the now command brings an overdue wait forward, before anything is sent",
    async () => {
      const { file, pending } = await pendingSessionFile();
      const reopened = await startRig({
        sessionManager: SessionManager.open(file, sessionDir, cwd),
        offset: Date.parse(pending.resumeAt) + 1000 - Date.now(),
      });
      expect(scheduledSeq(reopened).at(-1)).toBe(false);

      await hostPrompt(reopened, "/usage-resume now");

      expect(reopened.host.calls).toHaveLength(0);
      expect(scheduledSeq(reopened).at(-1)).toBe(true);

      script(reopened, [success()]);
      await tick(reopened);
      await finishRuns(reopened);

      expect(scheduledSeq(reopened).at(-1)).toBe(false);
      expect(lastRecord(reopened)).toMatchObject({ state: "resumed" });
    },
    TIMEOUT_MS,
  );

  it(
    "reports only false for a wait closed at the reopen because its toggle is off",
    async () => {
      const { file, pending } = await pendingSessionFile();

      const reopened = await startRig({
        sessionManager: SessionManager.open(file, sessionDir, cwd),
        toggles: { fiveHour: false, weeklyOrLonger: true },
        offset: Date.parse(pending.resumeAt) + 1000 - Date.now(),
      });

      expect(lastRecord(reopened)).toMatchObject({ state: "cancelled", reason: "toggle-off" });
      expect(reopened.reports.length).toBeGreaterThan(0);
      expect(scheduledSeq(reopened).some((scheduled) => scheduled)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    "reports false at the bind of a runtime that is not armed",
    async () => {
      const rig = await startRig({ startResume: false });

      expect(rig.reports).toEqual([{ sessionId: rig.session.sessionId, scheduled: false }]);
    },
    TIMEOUT_MS,
  );

  it(
    "reports once more at a second session_start on the same runtime, with the value it already reported",
    async () => {
      const rig = await startRig();
      await failWithZai1308(rig);
      expect(scheduledSeq(rig)).toEqual([false, true]);

      await rig.session.bindExtensions({ mode: "rpc" });

      expect(scheduledSeq(rig)).toEqual([false, true, true]);
      expect(activeIntervals(rig)).toHaveLength(1);
    },
    TIMEOUT_MS,
  );

  it(
    "reports false once more at a second session_start on a runtime with no wait",
    async () => {
      const rig = await startRig();

      await rig.session.bindExtensions({ mode: "rpc" });

      expect(scheduledSeq(rig)).toEqual([false, false]);
    },
    TIMEOUT_MS,
  );

  it(
    "goes on with the wait and the resume when the host's hook throws",
    async () => {
      const rig = await startRig({ reportThrows: true });

      await failWithZai1308(rig);
      expect(lastRecord(rig)).toMatchObject({ state: "pending" });
      expect(lastStatus(rig)).toMatch(/^auto-resume /);
      await resumeAfterReset(rig, [success()]);

      expect(rig.reports.length).toBeGreaterThan(1);
      expect(rig.host.calls).toHaveLength(1);
      expect(lastRecord(rig)).toMatchObject({ state: "resumed" });
    },
    TIMEOUT_MS,
  );
});
