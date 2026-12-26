import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import "./vscode-platform.ts";

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
  },
  workspace: { getConfiguration: () => ({ get: () => undefined }) },
}));

import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  type AssistantMessage,
  type FauxResponseStep,
} from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSessionFromServices,
  type AgentSession,
  type ExtensionAPI,
  type SessionEntry as PiSessionEntry,
} from "@earendil-works/pi-coding-agent";
import { SessionTabRegistry, type SessionTabRegistryHost } from "./session-tab-registry.ts";
import { buildOwner, type SessionServicesOwner } from "./main-session-services.ts";
import { StudioWebTools } from "./web-tools-host.ts";
import {
  createUsageLimitResumeExtension,
  type StartResume,
  type StartResumeResult,
  type UsageLimitResumeRecord,
} from "./extensions/usage-limit-resume/index.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TIMEOUT_MS = 30_000;
const STATUS_KEY = "usage-limit-resume";
const RESUME_TEXT_SHAPE = /^\[usage-limit-resume [0-9a-f]{8}\] /;
const TAB_STATE_KEY = "pi.openTabs.v1";
const FIRST_MODEL = "zai-faux-1";
const SECOND_MODEL = "zai-faux-2";

function makeFaux(): ReturnType<typeof fauxProvider> {
  return fauxProvider({
    provider: "zai",
    api: "zai-faux-api",
    models: [
      { id: FIRST_MODEL, reasoning: true },
      { id: SECOND_MODEL, reasoning: true },
    ],
  });
}

const catalog = makeFaux();

interface Interval {
  callback: () => Promise<void>;
  cleared: boolean;
}

interface Lane {
  session: AgentSession;
  faux: ReturnType<typeof fauxProvider>;
  clock: { offset: number };
  intervals: Interval[];
  statuses: (string | undefined)[];
  sends: string[];
  runs: Promise<void>[];
  lastUsers: string[];
  binds: MockInstance;
  setModel: MockInstance;
  modelSelects: string[];
}

let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
let root: string;
let cwd: string;
let owners: Map<AgentSession, SessionServicesOwner>;
let lanes: Map<string, Lane>;
let registry: SessionTabRegistry;
let laneA: Lane;
let laneB: Lane;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function zai1308(resetAt: number): string {
  const d = new Date(resetAt + 8 * HOUR);
  const at = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return `429: ${JSON.stringify({
    code: "1308",
    message: `Usage limit reached for 5 hour. Your limit will reset at ${at}`,
  })}`;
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

function script(lane: Lane, replies: AssistantMessage[]): void {
  lane.faux.setResponses(
    replies.map(
      (reply): FauxResponseStep =>
        (context) => {
          const messages = context.messages as readonly { role: string; content: unknown }[];
          lane.lastUsers.push(
            textOf([...messages].reverse().find((m) => m.role === "user")?.content),
          );
          return reply;
        },
    ),
  );
}

function records(lane: Lane): UsageLimitResumeRecord[] {
  return lane.session.sessionManager
    .getEntries()
    .filter(
      (entry: PiSessionEntry) =>
        entry.type === "custom" && (entry as { customType?: string }).customType === STATUS_KEY,
    )
    .map((entry) => (entry as { data: UsageLimitResumeRecord }).data);
}

function lastRecord(lane: Lane): UsageLimitResumeRecord {
  const last = records(lane).at(-1);
  if (!last) throw new Error("no usage-limit-resume record");
  return last;
}

function activeIntervals(lane: Lane): Interval[] {
  return lane.intervals.filter((handle) => !handle.cleared);
}

async function failWithZai1308(lane: Lane): Promise<void> {
  const resetAt = Math.floor((Date.now() + 2 * HOUR) / 1000) * 1000;
  script(lane, [fauxAssistantMessage([], { stopReason: "error", errorMessage: zai1308(resetAt) })]);
  await lane.session.prompt("Do the task.");
}

async function resumeAfterReset(lane: Lane): Promise<void> {
  script(lane, [fauxAssistantMessage("done")]);
  lane.clock.offset = Date.parse(lastRecord(lane).resumeAt) + 1000 - Date.now();
  await Promise.all(activeIntervals(lane).map((handle) => handle.callback()));
  await Promise.all(lane.runs);
}

const startResume: StartResume = (sessionId, text) => {
  const entry = registry.sessionRegistry.get(sessionId);
  const session = entry?.session;
  const lane = lanes.get(sessionId);
  lane?.sends.push(text);
  if (!entry || !session || !lane || (entry.promptsInFlight ?? 0) > 0 || !session.isIdle) {
    return Promise.resolve("busy");
  }
  return new Promise<StartResumeResult>((resolve) => {
    let settled = false;
    const settle = (result: StartResumeResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    entry.promptsInFlight = (entry.promptsInFlight ?? 0) + 1;
    lane.runs.push(
      session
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
          entry.promptsInFlight = (entry.promptsInFlight ?? 0) - 1;
        }),
    );
  });
};

function recordingUi(sessionId: string): unknown {
  const statusesOf = () => lanes.get(sessionId)?.statuses;
  return {
    dispose: () => {},
    notify: () => {},
    setStatus: (key: string, text: string | undefined) => {
      if (key === STATUS_KEY) statusesOf()?.push(text);
    },
  };
}

function makeHost(
  store: Map<string, unknown> = new Map(),
  options: { openTabs?: unknown[] } = {},
): SessionTabRegistryHost {
  if (options.openTabs) store.set(TAB_STATE_KEY, options.openTabs);
  return {
    postEvent: () => {},
    pushState: () => {},
    pushMessages: () => {},
    pushSystemPrompt: () => {},
    pushCommandList: () => {},
    restoreProjectFromState: () => {},
    clearExtensionUiState: () => {},
    replayExtensionUiState: () => {},
    servicesReady: true,
    sessionCwd: cwd,
    getConfiguredSessionDir: () => undefined,
    createSession: async (sessionManager, sessionStartEvent) => {
      const faux = makeFaux();
      const modelSelects: string[] = [];
      const recorder = (pi: ExtensionAPI): void => {
        pi.on("model_select", (event) => {
          modelSelects.push(event.source);
        });
      };
      const clock = { offset: 0 };
      const intervals: Interval[] = [];
      const extension = createUsageLimitResumeExtension({
        getToggles: () => ({ fiveHour: true, weeklyOrLonger: true }),
        startResume,
        now: () => Date.now() + clock.offset,
        setInterval: (callback) => {
          const handle: Interval = { callback, cleared: false };
          intervals.push(handle);
          return handle;
        },
        clearInterval: (handle) => {
          (handle as Interval).cleared = true;
        },
      });
      const owner = await buildOwner(
        {
          cwd,
          projectTrusted: false,
          settingsManager: SettingsManager.inMemory({
            retry: { baseDelayMs: 1 },
            cacheWarming: "off",
          }),
          modelRuntime: await ModelRuntime.create({
            credentials: new InMemoryCredentialStore(),
            modelsPath: null,
            refreshOnCreate: false,
          }),
          generation: 1,
        },
        {
          webTools: new StudioWebTools(),
          extensionFactories: () => [extension, recorder],
          loaderOptions: () => ({
            noExtensions: true,
            noSkills: true,
            noPromptTemplates: true,
            noThemes: true,
            noContextFiles: true,
          }),
          resourceLoaderReloadOptions: () => undefined,
          snapshotToggles: () => ({}),
        },
      );
      owner.services.modelRuntime.registerNativeProvider(faux.provider);
      const { session } = await createAgentSessionFromServices({
        services: owner.services,
        sessionManager,
        model: faux.getModel(),
        ...(sessionStartEvent ? { sessionStartEvent } : {}),
      });
      owner.attach(session);
      owners.set(session, owner);
      lanes.set(session.sessionId, {
        session,
        faux,
        clock,
        intervals,
        statuses: [],
        sends: [],
        runs: [],
        lastUsers: [],
        binds: vi.spyOn(session, "bindExtensions"),
        setModel: vi.spyOn(session, "setModel"),
        modelSelects,
      });
      return session;
    },
    closeSession: (session, reason, targetSessionFile) =>
      owners.get(session)?.close(reason, targetSessionFile) ?? Promise.resolve(),
    workspaceState: {
      get: (k: string, d: unknown) => (store.has(k) ? store.get(k) : d),
      update: async (k: string, v: unknown) => {
        store.set(k, v);
      },
    } as any,
    buildSessionUiContext: (sessionId) => recordingUi(sessionId) as any,
    buildCommandContextActions: () => ({}) as any,
    createSessionSubscriber: () => () => {},
    onEntryActivated: () => {},
    resolveModel: async (provider, id) => (provider === "zai" ? catalog.getModel(id) : undefined),
    newSession: async () => {},
    dropSessionState: () => {},
    notifySessionRenamed: () => {},
    syncSurfaceTitles: () => {},
  };
}

function laneOf(session: AgentSession): Lane {
  const lane = lanes.get(session.sessionId);
  if (!lane) throw new Error("no lane");
  return lane;
}

function setupEnv(): void {
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  delete process.env.PI_CODING_AGENT_SESSION_DIR;
  root = realpathSync(mkdtempSync(join(tmpdir(), "pi-studio-usage-limit-tabs-")));
  cwd = join(root, "work");
  mkdirSync(cwd, { recursive: true });
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  process.env.PI_OFFLINE = "1";
  owners = new Map();
  lanes = new Map();
}

async function teardownEnv(): Promise<void> {
  for (const session of owners.keys()) session.dispose();
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
  for (let attempt = 0; attempt < 10; attempt++) {
    rmSync(root, { recursive: true, force: true });
    if (!existsSync(root)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function bound(...of: Lane[]): Promise<void> {
  await Promise.all(of.flatMap((lane) => lane.binds.mock.results.map((r) => r.value)));
}

async function openTwoTabs(): Promise<void> {
  const host = makeHost();
  const sessionA = await host.createSession(SessionManager.inMemory(cwd));
  const sessionB = await host.createSession(SessionManager.inMemory(cwd));
  laneA = laneOf(sessionA);
  laneB = laneOf(sessionB);
  registry = new SessionTabRegistry(host);
  registry.registerNewTab(sessionA);
  registry.registerNewTab(sessionB);
  await bound(laneA, laneB);
}

describe("a wait in a session tab that is not shown", () => {
  beforeEach(async () => {
    setupEnv();
    await openTwoTabs();
  });

  afterEach(teardownEnv);

  it(
    "resumes in the shown tab's session after the reset time",
    async () => {
      expect(registry.activeSessionId).toBe(laneB.session.sessionId);
      await failWithZai1308(laneB);
      expect(lastRecord(laneB)).toMatchObject({ state: "pending" });

      await resumeAfterReset(laneB);

      expect(laneB.sends).toHaveLength(1);
      expect(laneB.faux.state.callCount).toBe(2);
      expect(laneB.lastUsers.at(-1)).toMatch(RESUME_TEXT_SHAPE);
      expect(lastRecord(laneB)).toMatchObject({ state: "resumed" });
      expect(laneA.faux.state.callCount).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "resumes in the session of a tab the user switched away from, without showing it again",
    async () => {
      await registry.handleTabSwitch(laneA.session.sessionId, "");
      expect(registry.activeSessionId).toBe(laneA.session.sessionId);
      await failWithZai1308(laneA);
      expect(lastRecord(laneA)).toMatchObject({ state: "pending" });

      await registry.handleTabSwitch(laneB.session.sessionId, "");
      expect(registry.activeSessionId).toBe(laneB.session.sessionId);
      expect(activeIntervals(laneA)).toHaveLength(1);

      await resumeAfterReset(laneA);

      expect(registry.activeSessionId).toBe(laneB.session.sessionId);
      expect(laneA.sends).toHaveLength(1);
      expect(laneA.faux.state.callCount).toBe(2);
      expect(laneA.lastUsers.at(-1)).toMatch(RESUME_TEXT_SHAPE);
      expect(lastRecord(laneA)).toMatchObject({ state: "resumed" });
      expect(laneA.statuses.at(-1)).toBeUndefined();
      expect(laneA.binds, "switching tabs does not bind the session again").toHaveBeenCalledTimes(
        1,
      );
      expect(registry.sessionRegistry.get(laneA.session.sessionId)?.promptsInFlight).toBe(0);
      expect(laneB.faux.state.callCount).toBe(0);
      expect(records(laneB)).toEqual([]);
    },
    TIMEOUT_MS,
  );
});

const SECOND = { provider: "zai", id: SECOND_MODEL };

function historyKinds(session: AgentSession, ...types: string[]): number {
  return session.sessionManager.getEntries().filter((entry) => types.includes(entry.type)).length;
}

function lastAssistantModel(session: AgentSession): unknown {
  const assistants = session.messages.filter((m) => m.role === "assistant");
  return (assistants.at(-1) as { model?: unknown } | undefined)?.model;
}

describe("switching tabs does not apply a tab's saved model to a session with history", () => {
  beforeEach(async () => {
    setupEnv();
    await openTwoTabs();
  });
  afterEach(teardownEnv);

  async function waitingSessionWithStaleTab(): Promise<{
    store: Map<string, unknown>;
    sessionId: string;
    file: string;
    savedThinking: string;
    sessionThinking: string;
  }> {
    const store = new Map<string, unknown>();
    const host = makeHost(store);
    const reg = new SessionTabRegistry(host);
    registry = reg;
    const other = await host.createSession(SessionManager.inMemory(cwd));
    const waiting = await host.createSession(SessionManager.create(cwd));
    reg.registerNewTab(other);
    reg.registerNewTab(waiting);
    await bound(laneOf(other), laneOf(waiting));
    await waiting.setModel(catalog.getModel(SECOND_MODEL)!);
    waiting.setThinkingLevel("low");
    await reg.handleTabSwitch(other.sessionId, "");
    await waiting.setModel(catalog.getModel(FIRST_MODEL)!);
    waiting.setThinkingLevel("high");
    await failWithZai1308(laneOf(waiting));
    expect(lastRecord(laneOf(waiting))).toMatchObject({ state: "pending" });
    const file = waiting.sessionManager.getSessionFile();
    expect(file && existsSync(file)).toBe(true);
    await reg.saveTabs();
    const tab = reg.tabs.find((t) => t.sessionId === waiting.sessionId) as unknown as {
      model?: { id: string };
      thinkingLevel?: string;
    };
    expect(tab.model?.id).toBe(SECOND_MODEL);
    expect(tab.thinkingLevel).toBe("low");
    await host.closeSession(waiting, "quit");
    await host.closeSession(other, "quit");
    return {
      store,
      sessionId: waiting.sessionId,
      file: file!,
      savedThinking: "low",
      sessionThinking: "high",
    };
  }

  async function reopenWindow(store: Map<string, unknown>): Promise<SessionTabRegistry> {
    const host = makeHost(store);
    const reg = new SessionTabRegistry(host);
    registry = reg;
    const fresh = await host.createSession(SessionManager.inMemory(cwd));
    reg.registerNewTab(fresh);
    await bound(laneOf(fresh));
    return reg;
  }

  function expectWaitKept(lane: Lane, sessionThinking: string): void {
    const { state, reason } = lastRecord(lane);
    expect({ state, reason }).toEqual({ state: "pending", reason: undefined });
    expect(activeIntervals(lane)).toHaveLength(1);
    expect(lane.modelSelects).toEqual([]);
    expect(lane.setModel).not.toHaveBeenCalled();
    expect(lane.session.model?.id).toBe(FIRST_MODEL);
    expect(lane.session.thinkingLevel).toBe(sessionThinking);
  }

  it(
    "T1: keeps the wait, model and thinking of a loaded tab it returns to, and resumes in the session's model",
    async () => {
      await registry.handleTabSwitch(laneA.session.sessionId, "");
      await failWithZai1308(laneA);
      expect(lastRecord(laneA)).toMatchObject({ state: "pending" });
      await registry.handleTabSwitch(laneB.session.sessionId, "");
      const sessionThinking = laneA.session.thinkingLevel;
      expect(sessionThinking).not.toBe("low");
      const tabA = registry.tabs.find((t) => t.sessionId === laneA.session.sessionId);
      Object.assign(tabA as object, { model: SECOND, thinkingLevel: "low" });
      laneA.setModel.mockClear();
      laneA.modelSelects.length = 0;

      await registry.handleTabSwitch(laneA.session.sessionId, "");

      expect(registry.activeSessionId).toBe(laneA.session.sessionId);
      expectWaitKept(laneA, sessionThinking);

      await resumeAfterReset(laneA);

      expect(lastRecord(laneA)).toMatchObject({ state: "resumed" });
      expect(laneA.session.model?.id).toBe(FIRST_MODEL);
      expect(lastAssistantModel(laneA.session)).toBe(FIRST_MODEL);
    },
    TIMEOUT_MS,
  );

  it(
    "T2: keeps the wait, model and thinking of an unloaded tab it loads on switch",
    async () => {
      const seeded = await waitingSessionWithStaleTab();
      const reg = await reopenWindow(seeded.store);

      await reg.handleTabSwitch(seeded.sessionId, seeded.file);

      expect(reg.activeSessionId).toBe(seeded.sessionId);
      const lane = lanes.get(seeded.sessionId)!;
      await bound(lane);
      expectWaitKept(lane, seeded.sessionThinking);

      await resumeAfterReset(lane);

      expect(lastRecord(lane)).toMatchObject({ state: "resumed" });
      expect(lastAssistantModel(lane.session)).toBe(FIRST_MODEL);
    },
    TIMEOUT_MS,
  );

  it(
    "T3: keeps the wait, model and thinking of a tab that hydrate loaded with a stale saved value",
    async () => {
      const seeded = await waitingSessionWithStaleTab();
      const reg = await reopenWindow(seeded.store);
      const tabId = reg.tabs.find((t) => t.sessionId === seeded.sessionId)!.tabId;

      expect(await reg.hydrateTab(tabId)).toBe(seeded.sessionId);
      const lane = lanes.get(seeded.sessionId)!;
      await bound(lane);
      expect(reg.activeSessionId).not.toBe(seeded.sessionId);
      expectWaitKept(lane, seeded.sessionThinking);

      await reg.handleTabSwitch(seeded.sessionId, seeded.file);

      expect(reg.activeSessionId).toBe(seeded.sessionId);
      expectWaitKept(lane, seeded.sessionThinking);

      await resumeAfterReset(lane);

      expect(lastRecord(lane)).toMatchObject({ state: "resumed" });
      expect(lastAssistantModel(lane.session)).toBe(FIRST_MODEL);
    },
    TIMEOUT_MS,
  );

  it(
    "T5: applies the saved model and thinking to a tab whose session has no history",
    async () => {
      const store = new Map<string, unknown>();
      const host = makeHost(store, {
        openTabs: [
          {
            tabId: "tab-fresh",
            sessionId: "no-such-session",
            sessionPath: "",
            name: "Fresh",
            model: SECOND,
            thinkingLevel: "low",
          },
        ],
      });
      const reg = new SessionTabRegistry(host);
      registry = reg;
      const shown = await host.createSession(SessionManager.inMemory(cwd));
      reg.registerNewTab(shown);
      await bound(laneOf(shown));
      const before = new Set(lanes.keys());

      await reg.handleTabSwitch("no-such-session", "");

      const loadedId = [...lanes.keys()].find((id) => !before.has(id))!;
      const lane = lanes.get(loadedId)!;
      expect(reg.activeSessionId).toBe(loadedId);
      expect(lane.session.messages).toHaveLength(0);
      expect(lane.setModel).toHaveBeenCalledTimes(1);
      expect(lane.session.model?.id).toBe(SECOND_MODEL);
      expect(lane.session.thinkingLevel).toBe("low");
    },
    TIMEOUT_MS,
  );

  it(
    "T6: switching tabs twice with the same model adds no model_change or thinking_level_change",
    async () => {
      await registry.handleTabSwitch(laneA.session.sessionId, "");
      await registry.handleTabSwitch(laneB.session.sessionId, "");
      const count = () =>
        [laneA, laneB].map((lane) =>
          historyKinds(lane.session, "model_change", "thinking_level_change"),
        );
      const before = count();

      await registry.handleTabSwitch(laneA.session.sessionId, "");
      await registry.handleTabSwitch(laneB.session.sessionId, "");

      expect(count()).toEqual(before);
    },
    TIMEOUT_MS,
  );

  it(
    "L1-T3: applies the saved model and thinking to a tab that hydrate loaded from a file with no history for its open leaf",
    async () => {
      const sm = SessionManager.create(cwd);
      sm.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
      sm.appendMessage(fauxAssistantMessage("answer"));
      sm.resetLeaf();
      sm.appendThinkingLevelChange("low");
      const file = sm.getSessionFile()!;
      expect(existsSync(file)).toBe(true);
      expect(SessionManager.open(file, undefined, cwd).buildSessionContext().messages).toHaveLength(
        0,
      );
      const sessionId = sm.getSessionId();
      const store = new Map<string, unknown>([
        [
          TAB_STATE_KEY,
          [
            {
              tabId: "tab-no-history",
              sessionId,
              sessionPath: file,
              name: "No history",
              model: SECOND,
              thinkingLevel: "low",
            },
          ],
        ],
      ]);
      const reg = await reopenWindow(store);

      expect(await reg.hydrateTab("tab-no-history")).toBe(sessionId);

      const lane = lanes.get(sessionId)!;
      await bound(lane);
      expect(reg.activeSessionId).not.toBe(sessionId);
      expect(lane.session.messages).toHaveLength(0);
      expect(lane.session.model?.id).toBe(SECOND_MODEL);
      expect(lane.session.thinkingLevel).toBe("low");
      expect(records(lane)).toEqual([]);

      await reg.handleTabSwitch(sessionId, file);

      expect(reg.activeSessionId).toBe(sessionId);
      expect(lane.session.messages).toHaveLength(0);
      expect(lane.session.model?.id).toBe(SECOND_MODEL);
      expect(lane.session.thinkingLevel).toBe("low");
      expect(records(lane)).toEqual([]);
    },
    TIMEOUT_MS,
  );
});
