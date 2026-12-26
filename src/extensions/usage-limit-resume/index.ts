import { randomBytes } from "node:crypto";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionFactory,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
  classifyLimitError,
  isOutOfScope,
  type ClaudeWallClock,
  type ClaudeRateLimitFields,
  type LimitClassificationResult,
  type LimitFamily,
  type LimitSource,
  type LimitWindow,
  type OutOfScopeReason,
} from "./parse.ts";
import {
  decideFirstDetection,
  decideRehit,
  hasSuccessBetween,
  isWindowEnabled,
  type BranchMessageLike,
  type UsageLimitToggles,
} from "./policy.ts";

/** customType of the session entries that record the wait. */
export const USAGE_LIMIT_RESUME_ENTRY_TYPE = "usage-limit-resume";
/** Key of the status line item. */
export const USAGE_LIMIT_RESUME_STATUS_KEY = "usage-limit-resume";
export const USAGE_LIMIT_RESUME_COMMAND = "usage-resume";
export const TICK_INTERVAL_MS = 30_000;

/**
 * The resume prompt. It must not start with `/` (an extension command would run instead) and holds
 * no `/` or `\`, which workspace-sandbox's input handler rewrites in a multi-root workspace.
 */
export function buildResumeText(nonce: string): string {
  return `[usage-limit-resume ${nonce}] The previous request failed because the provider usage limit was reached. The limit has reset. Continue the task from where it stopped.`;
}

export type StartResumeResult = "started" | "busy" | "not-started" | { error: string };

/**
 * Sends the resume prompt through the host's send path. "busy": nothing was sent, try again at the
 * next tick. "started": the run started. "not-started": the prompt was handled or queued instead.
 * `{ error }`: the prompt was rejected before it started. The Promise may stay pending while pi
 * defers the prompt; it settles only when the outcome is known.
 */
export type StartResume = (sessionId: string, text: string) => Promise<StartResumeResult>;

export interface UsageLimitResumeOptions {
  /** Read at every decision. Omitted keys are false. */
  getToggles?: () => Partial<{ fiveHour: boolean; weeklyOrLonger: boolean }>;
  /** Without it the extension never arms. */
  startResume?: StartResume;
  /**
   * Told whether the extension will resume `sessionId` by itself: true while a wait that is not
   * overdue is pending and while its resume is being sent, false otherwise. Called when the value
   * changes, and once at every `session_start` whether it changed or not.
   */
  onResumeScheduledChange?: (sessionId: string, scheduled: boolean) => void;
  /** Replaces the provider id to family table. */
  providerFamilies?: Record<string, LimitFamily>;
  now?: () => number;
  /**
   * The tick callback returns a Promise that settles once the tick's step is done, including the
   * handling of the host's answer when the tick sent a resume. It does not settle while that
   * answer is pending.
   */
  setInterval?: (callback: () => Promise<void>, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

export type UsageLimitResumeState = "pending" | "resumed" | "cancelled" | "gave-up";

export type UsageLimitResumeReason =
  | "user-input"
  | "user-bash"
  | "other-run"
  | "model-select"
  | "tree"
  | "command"
  | "toggle-off"
  | "user-abort"
  | "limit"
  | "unparseable"
  | "send-failed";

/** The data of one `usage-limit-resume` custom entry. Times are ISO 8601. */
export interface UsageLimitResumeRecord {
  v: 1;
  sessionId: string;
  state: UsageLimitResumeState;
  chainId: string;
  errorEntryId: string;
  provider: string;
  family: LimitFamily;
  window: LimitWindow;
  observedAt: string;
  resetAt: string;
  resumeAt: string;
  rehits: number;
  wallClock?: ClaudeWallClock;
  /**
   * Whether the reset time came from the claude rate_limit_info ("structured") or the error
   * message ("message"). Absent in records written before this field existed.
   */
  source?: LimitSource;
  /** Only in the chain's first pending record, and only when the run that started the chain forced one. */
  systemPrompt?: string;
  reason?: UsageLimitResumeReason;
}

/**
 * Out-of-scope reasons that still name a target limit form, only with a reset time that cannot be
 * used. In a resumed run they count as a rehit (and give up as unparseable); every other
 * out-of-scope error ends the resumed run as "another error" and closes the chain as resumed.
 */
const TARGET_FORM_WITHOUT_USABLE_TIME: ReadonlySet<OutOfScopeReason> = new Set([
  "zai-no-reset-time",
  "zai-invalid-reset-time",
  "claude-invalid-time-zone",
  "claude-invalid-time",
  "codex-invalid-minutes",
]);

function isTargetLimitError(classification: LimitClassificationResult): boolean {
  return (
    !isOutOfScope(classification) || TARGET_FORM_WITHOUT_USABLE_TIME.has(classification.reason)
  );
}

interface Chain {
  chainId: string;
  systemPrompt: string | undefined;
  errorEntryId: string;
  provider: string;
  family: LimitFamily;
  window: LimitWindow;
  observedAt: number;
  resetAt: number;
  resumeAt: number;
  rehits: number;
  wallClock?: ClaudeWallClock;
  source?: LimitSource;
}

/** "current": the resume being sent. "kept": a resume whose wait was cancelled after it was sent. */
type ResumeKind = "current" | "kept";

interface RunRecord {
  /** The run's effective forced system prompt. */
  forcedPrompt: string | undefined;
  resume?: ResumeKind;
  nonce?: string;
}

type Phase = "idle" | "pending" | "sending" | "resuming";

interface SessionState {
  sessionId: string;
  armed: boolean;
  restored: boolean;
  ctx: ExtensionContext | undefined;
  tick: unknown;
  phase: Phase;
  chain: Chain | undefined;
  /** In memory only: the record stays pending. */
  expired: boolean;
  nonce: string | undefined;
  /** Nonces sent before a cancel, with the chain system prompt to re-attach if their run starts. */
  keptNonces: Map<string, string | undefined>;
  next: RunRecord | undefined;
  current: RunRecord | undefined;
  inRun: boolean;
  bashDuringResume: boolean;
  stoppedStatus: string | undefined;
  /** The value last given to `onResumeScheduledChange`. */
  reportedScheduled: boolean;
}

type ErrorTarget =
  | { kind: "none" }
  | { kind: "omitted" }
  | {
      kind: "error";
      entry: SessionEntry;
      index: number;
      provider: string;
      errorMessage: string;
      rateLimit?: ClaudeRateLimitFields;
    };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function messageOf(entry: SessionEntry): Record<string, unknown> | undefined {
  return entry.type === "message" ? asRecord((entry as { message?: unknown }).message) : undefined;
}

function isRecordEntry(entry: SessionEntry): boolean {
  return (
    entry.type === "custom" &&
    (entry as { customType?: unknown }).customType === USAGE_LIMIT_RESUME_ENTRY_TYPE
  );
}

function recordDataOf(entry: SessionEntry): Record<string, unknown> | undefined {
  return asRecord((entry as { data?: unknown }).data);
}

function readWallClock(value: unknown): ClaudeWallClock | undefined {
  const w = asRecord(value);
  if (!w) return undefined;
  if (typeof w.hour !== "number" || typeof w.minute !== "number") return undefined;
  if (typeof w.timeZone !== "string") return undefined;
  const clock: ClaudeWallClock = { hour: w.hour, minute: w.minute, timeZone: w.timeZone };
  if (typeof w.month === "number") clock.month = w.month;
  if (typeof w.day === "number") clock.day = w.day;
  return clock;
}

function readTime(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** A pending record read back from the session, or undefined when its shape is not usable. */
function readPendingChain(
  data: Record<string, unknown>,
  systemPrompt: string | undefined,
): Chain | undefined {
  const observedAt = readTime(data.observedAt);
  const resetAt = readTime(data.resetAt);
  const resumeAt = readTime(data.resumeAt);
  if (observedAt === undefined || resetAt === undefined || resumeAt === undefined) return undefined;
  const family = data.family;
  const window = data.window;
  if (family !== "zai" && family !== "claude" && family !== "codex") return undefined;
  if (window !== "five-hour" && window !== "weekly-or-longer") return undefined;
  if (typeof data.chainId !== "string" || typeof data.errorEntryId !== "string") return undefined;
  if (typeof data.provider !== "string") return undefined;
  const rehits = typeof data.rehits === "number" && Number.isFinite(data.rehits) ? data.rehits : 0;
  const wallClock = readWallClock(data.wallClock);
  const source =
    data.source === "structured" || data.source === "message" ? data.source : undefined;
  return {
    chainId: data.chainId,
    systemPrompt,
    errorEntryId: data.errorEntryId,
    provider: data.provider,
    family,
    window,
    observedAt,
    resetAt,
    resumeAt,
    rehits,
    ...(wallClock ? { wallClock } : {}),
    ...(source ? { source } : {}),
  };
}

const CLAUDE_RATE_LIMIT_DIAGNOSTIC_TYPE = "claude_rate_limit";

/**
 * The status, resetsAt, rateLimitType and errorCode of the last `claude_rate_limit` diagnostic on
 * the message, or undefined when there is none or its `details.rateLimitInfo` is not an object.
 * The values are not validated here.
 */
function readClaudeRateLimit(message: Record<string, unknown>): ClaudeRateLimitFields | undefined {
  const diagnostics = message.diagnostics;
  if (!Array.isArray(diagnostics)) return undefined;
  for (let i = diagnostics.length - 1; i >= 0; i--) {
    const diagnostic = asRecord(diagnostics[i]);
    if (diagnostic?.type !== CLAUDE_RATE_LIMIT_DIAGNOSTIC_TYPE) continue;
    const info = asRecord(asRecord(diagnostic.details)?.rateLimitInfo);
    if (!info) return undefined;
    return {
      status: info.status,
      resetsAt: info.resetsAt,
      rateLimitType: info.rateLimitType,
      errorCode: info.errorCode,
    };
  }
  return undefined;
}

/**
 * The last message entry on the branch, judged as the error to act on: an assistant that ended in
 * an error and that pi's retry did not omit afterwards.
 */
function findErrorTarget(branch: readonly SessionEntry[]): ErrorTarget {
  let index = -1;
  for (let i = branch.length - 1; i >= 0; i--) {
    if (branch[i]?.type === "message") {
      index = i;
      break;
    }
  }
  const entry = index >= 0 ? branch[index] : undefined;
  const message = entry ? messageOf(entry) : undefined;
  if (!entry || !message || message.role !== "assistant" || message.stopReason !== "error") {
    return { kind: "none" };
  }
  for (const later of branch.slice(index + 1)) {
    const edit = later as { type: string; targetId?: unknown; replacement?: unknown };
    if (edit.type === "context_edit" && edit.targetId === entry.id && edit.replacement === null) {
      return { kind: "omitted" };
    }
  }
  const rateLimit = readClaudeRateLimit(message);
  return {
    kind: "error",
    entry,
    index,
    provider: typeof message.provider === "string" ? message.provider : "",
    errorMessage: typeof message.errorMessage === "string" ? message.errorMessage : "",
    ...(rateLimit ? { rateLimit } : {}),
  };
}

function userTextOf(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const p = asRecord(part);
      return p?.type === "text" && typeof p.text === "string" ? p.text : "";
    })
    .join("");
}

function familyLabel(chain: Chain): string {
  return `${chain.family} ${chain.window === "five-hour" ? "5h" : "weekly"}`;
}

function formatLocalTime(ms: number, now: number): string {
  const at = new Date(ms);
  const today = new Date(now);
  const hhmm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const sameDay =
    at.getFullYear() === today.getFullYear() &&
    at.getMonth() === today.getMonth() &&
    at.getDate() === today.getDate();
  return sameDay ? hhmm : `${at.getMonth() + 1}/${at.getDate()} ${hhmm}`;
}

const GAVE_UP_MESSAGES: Record<"limit" | "unparseable" | "send-failed", string> = {
  limit: "the usage limit was hit again after every automatic resume",
  unparseable: "the usage-limit error after the resume could not be read",
  "send-failed": "the resume message could not be sent",
};

/**
 * Resumes a session that stopped on a provider usage limit once the limit resets: detects the
 * limit error at `agent_settled`, waits idle with the wait recorded in a custom entry, then sends a
 * nonce-tagged user message through `startResume` and re-attaches the forced system prompt of the
 * run that started the chain. Arms only in a session whose `session_start` came with mode "tui" or
 * "rpc" and only when `startResume` is given.
 *
 * Its `before_agent_start` handler must run last: register it after every extension that returns a
 * system prompt.
 */
export function createUsageLimitResumeExtension(
  options: UsageLimitResumeOptions = {},
): ExtensionFactory {
  const startResume = options.startResume;
  const now = options.now ?? (() => Date.now());
  const setTick =
    options.setInterval ??
    ((callback: () => Promise<void>, ms: number): unknown =>
      globalThis.setInterval(() => void callback(), ms));
  const clearTick =
    options.clearInterval ??
    ((handle: unknown): void =>
      globalThis.clearInterval(handle as ReturnType<typeof globalThis.setInterval>));

  return (pi: ExtensionAPI) => {
    const sessions = new Map<string, SessionState>();

    const readToggles = (): UsageLimitToggles => {
      try {
        return options.getToggles?.() ?? {};
      } catch {
        return {};
      }
    };

    const sessionIdOf = (ctx: ExtensionContext): string | undefined => {
      try {
        return ctx.sessionManager.getSessionId();
      } catch {
        return undefined;
      }
    };

    const stateFor = (ctx: ExtensionContext): SessionState | undefined => {
      const sessionId = sessionIdOf(ctx);
      if (sessionId === undefined) return undefined;
      let state = sessions.get(sessionId);
      if (!state) {
        state = {
          sessionId,
          armed: false,
          restored: false,
          ctx: undefined,
          tick: undefined,
          phase: "idle",
          chain: undefined,
          expired: false,
          nonce: undefined,
          keptNonces: new Map(),
          next: undefined,
          current: undefined,
          inRun: false,
          bashDuringResume: false,
          stoppedStatus: undefined,
          reportedScheduled: false,
        };
        sessions.set(sessionId, state);
      }
      return state;
    };

    const armedStateFor = (ctx: ExtensionContext): SessionState | undefined => {
      const sessionId = sessionIdOf(ctx);
      const state = sessionId === undefined ? undefined : sessions.get(sessionId);
      if (!state?.armed) return undefined;
      state.ctx = ctx;
      return state;
    };

    /**
     * Tells the host whether `s` will resume by itself: a pending wait that is not overdue, or its
     * resume being sent (the send sets `sending` before the host counts its prompt, and a "busy"
     * answer returns to `pending` a microtask later). Only on a change unless `always`.
     */
    const reportScheduled = (s: SessionState, always = false): void => {
      const scheduled = (s.phase === "pending" && !s.expired) || s.phase === "sending";
      if (!always && scheduled === s.reportedScheduled) return;
      s.reportedScheduled = scheduled;
      try {
        options.onResumeScheduledChange?.(s.sessionId, scheduled);
      } catch {
        // The host's state is its own; the wait goes on.
      }
    };

    /**
     * Every phase change that moves {@link reportScheduled}'s value renders the status through
     * here, so it also reports that value.
     */
    const setStatus = (s: SessionState, text: string | undefined): void => {
      try {
        s.ctx?.ui.setStatus(USAGE_LIMIT_RESUME_STATUS_KEY, text);
      } catch {
        // The runtime was replaced; its status line is gone with it.
      }
      reportScheduled(s);
    };

    const notify = (s: SessionState, message: string, type: "info" | "warning"): void => {
      try {
        s.ctx?.ui.notify(message, type);
      } catch {
        // The runtime was replaced; nobody can see the notification.
      }
    };

    const appendRecord = (s: SessionState, record: UsageLimitResumeRecord): void => {
      try {
        pi.appendEntry(USAGE_LIMIT_RESUME_ENTRY_TYPE, record);
      } catch {
        // A stale runtime cannot write; the in-memory state still moves on.
      }
    };

    const recordOf = (
      s: SessionState,
      chain: Chain,
      state: UsageLimitResumeState,
      extra: { reason?: UsageLimitResumeReason; systemPrompt?: string } = {},
    ): UsageLimitResumeRecord => ({
      v: 1,
      sessionId: s.sessionId,
      state,
      chainId: chain.chainId,
      errorEntryId: chain.errorEntryId,
      provider: chain.provider,
      family: chain.family,
      window: chain.window,
      observedAt: toIso(chain.observedAt),
      resetAt: toIso(chain.resetAt),
      resumeAt: toIso(chain.resumeAt),
      rehits: chain.rehits,
      ...(chain.wallClock ? { wallClock: chain.wallClock } : {}),
      ...(chain.source ? { source: chain.source } : {}),
      ...(extra.systemPrompt !== undefined ? { systemPrompt: extra.systemPrompt } : {}),
      ...(extra.reason ? { reason: extra.reason } : {}),
    });

    const renderStatus = (s: SessionState): void => {
      const chain = s.chain;
      if (!chain || s.phase === "idle") {
        setStatus(s, s.stoppedStatus);
        return;
      }
      const label = familyLabel(chain);
      if (s.phase === "pending") {
        setStatus(
          s,
          s.expired
            ? `auto-resume overdue since ${formatLocalTime(chain.resumeAt, now())} (${label}) · /usage-resume now | cancel`
            : `auto-resume ${formatLocalTime(chain.resumeAt, now())} (${label}) · /usage-resume cancel`,
        );
        return;
      }
      setStatus(
        s,
        s.phase === "sending" ? `auto-resume sending (${label})` : `auto-resume running (${label})`,
      );
    };

    const stopTick = (s: SessionState): void => {
      if (s.tick === undefined) return;
      const handle = s.tick;
      s.tick = undefined;
      try {
        clearTick(handle);
      } catch {
        // Nothing left to stop.
      }
    };

    const startTick = (s: SessionState): void => {
      stopTick(s);
      s.tick = setTick(() => tick(s), TICK_INTERVAL_MS);
    };

    const clearStopped = (s: SessionState): void => {
      if (s.stoppedStatus === undefined) return;
      s.stoppedStatus = undefined;
      if (s.phase === "idle") setStatus(s, undefined);
    };

    /** Closes the chain with a final record, returns to idle and clears the status. */
    const finish = (
      s: SessionState,
      state: Exclude<UsageLimitResumeState, "pending">,
      reason?: UsageLimitResumeReason,
    ): void => {
      const chain = s.chain;
      if (chain) appendRecord(s, recordOf(s, chain, state, reason ? { reason } : {}));
      s.phase = "idle";
      s.chain = undefined;
      s.expired = false;
      s.nonce = undefined;
      s.stoppedStatus = undefined;
      stopTick(s);
      setStatus(s, undefined);
    };

    /** A cancel while sending keeps the sent nonce, so its run still gets the chain system prompt. */
    const cancel = (s: SessionState, reason: UsageLimitResumeReason): void => {
      if (s.phase === "sending" && s.nonce !== undefined) {
        s.keptNonces.set(s.nonce, s.chain?.systemPrompt);
      }
      finish(s, "cancelled", reason);
    };

    const giveUp = (
      s: SessionState,
      reason: "limit" | "unparseable" | "send-failed",
      detail?: string,
    ): void => {
      finish(s, "gave-up", reason);
      s.stoppedStatus = `auto-resume stopped (${reason})`;
      setStatus(s, s.stoppedStatus);
      notify(
        s,
        `Auto-resume stopped: ${GAVE_UP_MESSAGES[reason]}${detail ? ` (${detail})` : ""}. Continue the task by sending a message.`,
        "warning",
      );
    };

    const markExpired = (s: SessionState): void => {
      s.expired = true;
      renderStatus(s);
      const chain = s.chain;
      if (!chain) return;
      notify(
        s,
        `Auto-resume was not sent: its time (${formatLocalTime(chain.resumeAt, now())}) passed while it could not run. Run /usage-resume now to send it, or send a message yourself.`,
        "info",
      );
    };

    const beginPending = (s: SessionState, chain: Chain, record: UsageLimitResumeRecord): void => {
      appendRecord(s, record);
      s.phase = "pending";
      s.chain = chain;
      s.expired = false;
      s.nonce = undefined;
      s.stoppedStatus = undefined;
      renderStatus(s);
      startTick(s);
    };

    const onSendResult = (s: SessionState, nonce: string, result: StartResumeResult): void => {
      if (s.phase !== "sending" || s.nonce !== nonce) return;
      if (result === "started") return;
      if (result === "busy") {
        s.phase = "pending";
        s.nonce = undefined;
        renderStatus(s);
        return;
      }
      giveUp(s, "send-failed", result === "not-started" ? "not started" : result.error);
    };

    const send = (s: SessionState): Promise<void> => {
      const nonce = randomBytes(4).toString("hex");
      s.phase = "sending";
      s.nonce = nonce;
      renderStatus(s);
      let answer: Promise<StartResumeResult>;
      try {
        answer = startResume
          ? Promise.resolve(startResume(s.sessionId, buildResumeText(nonce)))
          : Promise.resolve({ error: "no host send path" });
      } catch (error) {
        answer = Promise.resolve({ error: errorText(error) });
      }
      return answer.then(
        (result) => onSendResult(s, nonce, result),
        (error: unknown) => onSendResult(s, nonce, { error: errorText(error) }),
      );
    };

    const tick = (s: SessionState): Promise<void> => {
      try {
        const chain = s.chain;
        if (s.phase !== "pending" || !chain) return Promise.resolve();
        if (!isWindowEnabled(readToggles(), chain.window)) {
          cancel(s, "toggle-off");
          return Promise.resolve();
        }
        if (s.expired) return Promise.resolve();
        const at = now();
        if (at < chain.resumeAt) {
          renderStatus(s);
          return Promise.resolve();
        }
        return send(s).catch(() => {});
      } catch {
        return Promise.resolve();
      }
    };

    /** Starts a new chain from the error the run ended on, when it is a target limit error. */
    const detectFirst = (
      s: SessionState,
      ctx: ExtensionContext,
      forcedPrompt: string | undefined,
      target?: ErrorTarget,
    ): void => {
      const found = target ?? findErrorTarget(ctx.sessionManager.getBranch());
      if (found.kind !== "error") return;
      const observedAt = Date.parse(found.entry.timestamp);
      const classification = classifyLimitError({
        provider: found.provider,
        errorMessage: found.errorMessage,
        observedAt,
        ...(found.rateLimit ? { rateLimit: found.rateLimit } : {}),
        ...(options.providerFamilies ? { providerFamilies: options.providerFamilies } : {}),
      });
      const decision = decideFirstDetection({
        classification,
        observedAt,
        now: now(),
        toggles: readToggles(),
      });
      if (decision.action !== "pending") return;
      const chain: Chain = {
        chainId: found.entry.id,
        systemPrompt: forcedPrompt,
        errorEntryId: found.entry.id,
        provider: found.provider,
        family: decision.family,
        window: decision.window,
        observedAt,
        resetAt: decision.resetAt,
        resumeAt: decision.resumeAt,
        rehits: 0,
        source: decision.source,
        ...(decision.wallClock ? { wallClock: decision.wallClock } : {}),
      };
      beginPending(
        s,
        chain,
        recordOf(
          s,
          chain,
          "pending",
          forcedPrompt !== undefined ? { systemPrompt: forcedPrompt } : {},
        ),
      );
    };

    /** The run that a resume started has settled. */
    const settleResumeRun = (
      s: SessionState,
      ctx: ExtensionContext,
      aborted: boolean,
      run: RunRecord,
      bash: boolean,
    ): void => {
      const chain = s.chain;
      if (!chain) {
        s.phase = "idle";
        return;
      }
      if (bash) {
        cancel(s, "user-bash");
        return;
      }
      if (aborted) {
        cancel(s, "user-abort");
        return;
      }
      const branch = ctx.sessionManager.getBranch();
      const target = findErrorTarget(branch);
      if (target.kind === "omitted") {
        cancel(s, "user-abort");
        return;
      }
      if (target.kind === "none") {
        finish(s, "resumed");
        return;
      }
      const observedAt = Date.parse(target.entry.timestamp);
      const classification = classifyLimitError({
        provider: target.provider,
        errorMessage: target.errorMessage,
        observedAt,
        ...(target.rateLimit ? { rateLimit: target.rateLimit } : {}),
        ...(options.providerFamilies ? { providerFamilies: options.providerFamilies } : {}),
      });
      if (!isTargetLimitError(classification)) {
        finish(s, "resumed");
        return;
      }
      let start = -1;
      for (let i = target.index - 1; i >= 0; i--) {
        const entry = branch[i];
        const message = entry ? messageOf(entry) : undefined;
        if (message?.role === "user" && run.nonce && userTextOf(message).includes(run.nonce)) {
          start = i;
          break;
        }
      }
      const between: BranchMessageLike[] = [];
      if (start >= 0) {
        for (const entry of branch.slice(start + 1, target.index)) {
          const message = messageOf(entry);
          if (message) {
            between.push({
              role: typeof message.role === "string" ? message.role : undefined,
              stopReason: typeof message.stopReason === "string" ? message.stopReason : undefined,
            });
          }
        }
      }
      if (hasSuccessBetween(between)) {
        finish(s, "resumed");
        detectFirst(s, ctx, run.forcedPrompt, target);
        return;
      }
      const decision = decideRehit({
        classification,
        observedAt,
        now: now(),
        toggles: readToggles(),
        rehits: chain.rehits,
        previous: {
          window: chain.window,
          ...(chain.wallClock ? { wallClock: chain.wallClock } : {}),
        },
      });
      if (decision.action === "cancelled") {
        cancel(s, decision.reason);
        return;
      }
      if (decision.action === "gave-up") {
        giveUp(s, decision.reason);
        return;
      }
      const next: Chain = {
        chainId: chain.chainId,
        systemPrompt: chain.systemPrompt,
        errorEntryId: target.entry.id,
        provider: target.provider,
        family: decision.family,
        window: decision.window,
        observedAt,
        resetAt: decision.resetAt,
        resumeAt: decision.resumeAt,
        rehits: decision.rehits,
        source: decision.source,
        ...(decision.wallClock ? { wallClock: decision.wallClock } : {}),
      };
      beginPending(s, next, recordOf(s, next, "pending"));
    };

    /**
     * Restores the wait recorded in the session, once per runtime and session id. A wait whose
     * window's toggle is now off is closed as cancelled (toggle-off), with no status, notice or tick.
     */
    const restore = (s: SessionState, ctx: ExtensionContext): void => {
      const branch = ctx.sessionManager.getBranch();
      let last: SessionEntry | undefined;
      for (let i = branch.length - 1; i >= 0; i--) {
        const entry = branch[i];
        if (entry && isRecordEntry(entry)) {
          last = entry;
          break;
        }
      }
      const data = last ? recordDataOf(last) : undefined;
      if (!last || !data) return;
      if (data.state !== "pending" || data.sessionId !== s.sessionId) return;
      const errorIndex = branch.findIndex((entry) => entry.id === data.errorEntryId);
      if (errorIndex < 0) return;
      if (branch.slice(errorIndex + 1).some((entry) => entry.type === "message")) return;
      const sameChain = ctx.sessionManager
        .getEntries()
        .filter((entry) => isRecordEntry(entry) && recordDataOf(entry)?.chainId === data.chainId);
      if (sameChain.at(-1)?.id !== last.id) return;
      const first = sameChain.find((entry) => recordDataOf(entry)?.state === "pending");
      const firstPrompt = first ? recordDataOf(first)?.systemPrompt : undefined;
      const chain = readPendingChain(
        data,
        typeof firstPrompt === "string" ? firstPrompt : undefined,
      );
      if (!chain) return;
      s.phase = "pending";
      s.chain = chain;
      s.nonce = undefined;
      if (!isWindowEnabled(readToggles(), chain.window)) {
        cancel(s, "toggle-off");
        return;
      }
      if (now() > chain.resumeAt) markExpired(s);
      else {
        s.expired = false;
        renderStatus(s);
      }
      startTick(s);
    };

    pi.on("session_start", (_event, ctx) => {
      const s = stateFor(ctx);
      if (!s) return;
      s.ctx = ctx;
      s.armed = startResume !== undefined && (ctx.mode === "tui" || ctx.mode === "rpc");
      if (!s.armed) {
        stopTick(s);
      } else if (s.restored) {
        renderStatus(s);
      } else {
        s.restored = true;
        restore(s, ctx);
      }
      // Once whatever changed: a host that rebuilt this runtime (/reload) must not keep a stale
      // value.
      reportScheduled(s, true);
    });

    pi.on("session_shutdown", (_event, ctx) => {
      const sessionId = sessionIdOf(ctx);
      const s = sessionId === undefined ? undefined : sessions.get(sessionId);
      if (s) stopTick(s);
    });

    pi.on("input", (event, ctx) => {
      const s = armedStateFor(ctx);
      if (!s) return undefined;
      const text = typeof event.text === "string" ? event.text : "";
      if (s.nonce !== undefined && text.includes(s.nonce)) return undefined;
      for (const kept of s.keptNonces.keys()) if (text.includes(kept)) return undefined;
      clearStopped(s);
      if (s.phase === "pending" || s.phase === "sending") cancel(s, "user-input");
      return undefined;
    });

    pi.on("user_bash", (_event, ctx) => {
      const s = armedStateFor(ctx);
      if (!s) return undefined;
      clearStopped(s);
      if (s.phase === "pending" || s.phase === "sending") cancel(s, "user-bash");
      else if (s.phase === "resuming") s.bashDuringResume = true;
      return undefined;
    });

    pi.on("before_agent_start", (event, ctx) => {
      const s = armedStateFor(ctx);
      if (!s) return undefined;
      // A run started by an idle custom message (fired since pi 1.2) has no prompt, so no nonce.
      const prompt =
        event.messageType === "custom" ? "" : typeof event.prompt === "string" ? event.prompt : "";
      const forcedBefore =
        event.systemPromptOptions?.forceSystemPrompt !== undefined ? event.systemPrompt : undefined;
      let resume: ResumeKind | undefined;
      let nonce: string | undefined;
      let chainPrompt: string | undefined;
      if (s.phase === "sending" && s.nonce !== undefined && prompt.includes(s.nonce)) {
        resume = "current";
        nonce = s.nonce;
        chainPrompt = s.chain?.systemPrompt;
      } else {
        for (const [kept, keptPrompt] of s.keptNonces) {
          if (prompt.includes(kept)) {
            resume = "kept";
            nonce = kept;
            chainPrompt = keptPrompt;
            break;
          }
        }
      }
      if (resume === undefined) {
        s.next = { forcedPrompt: forcedBefore };
        return undefined;
      }
      s.next = {
        forcedPrompt: chainPrompt ?? forcedBefore,
        resume,
        ...(nonce !== undefined ? { nonce } : {}),
      };
      return chainPrompt !== undefined ? { systemPrompt: chainPrompt } : undefined;
    });

    pi.on("agent_start", (_event, ctx) => {
      const s = armedStateFor(ctx);
      if (!s || s.inRun) return;
      s.inRun = true;
      const run: RunRecord = s.next ?? { forcedPrompt: undefined };
      s.next = undefined;
      s.bashDuringResume = false;
      clearStopped(s);
      if (
        run.resume === "current" &&
        s.phase === "sending" &&
        run.nonce !== undefined &&
        s.nonce === run.nonce
      ) {
        s.current = run;
        s.phase = "resuming";
        stopTick(s);
        renderStatus(s);
        return;
      }
      if (run.resume !== undefined) {
        if (run.nonce !== undefined) s.keptNonces.delete(run.nonce);
        s.current = { ...run, resume: "kept" };
        return;
      }
      s.current = run;
      if (s.phase === "pending" || s.phase === "sending") cancel(s, "other-run");
    });

    pi.on("agent_settled", (event, ctx) => {
      const s = armedStateFor(ctx);
      if (!s) return;
      s.inRun = false;
      const run: RunRecord = s.current ?? { forcedPrompt: undefined };
      s.current = undefined;
      s.next = undefined;
      const bash = s.bashDuringResume;
      s.bashDuringResume = false;
      if (run.resume === "kept") return;
      if (run.resume === "current" && s.phase === "resuming") {
        settleResumeRun(s, ctx, event.aborted, run, bash);
        return;
      }
      if (event.aborted) return;
      if (s.phase !== "idle") return;
      detectFirst(s, ctx, run.forcedPrompt);
    });

    pi.on("model_select", (event, ctx) => {
      const s = armedStateFor(ctx);
      if (!s || s.phase !== "pending") return;
      if (event.source === "set" || event.source === "cycle") cancel(s, "model-select");
    });

    pi.on("session_tree", (_event, ctx) => {
      const s = armedStateFor(ctx);
      const chain = s?.chain;
      if (!s || !chain || s.phase !== "pending") return;
      const branch = ctx.sessionManager.getBranch();
      if (!branch.some((entry) => entry.id === chain.errorEntryId)) cancel(s, "tree");
    });

    const describe = (s: SessionState | undefined): string => {
      if (!s) return "Auto-resume is not active in this session.";
      const chain = s.chain;
      if (!chain || s.phase === "idle") {
        const toggles = readToggles();
        const state = s.stoppedStatus ? "Auto-resume stopped." : "No auto-resume is waiting.";
        return `${state} Toggles: 5h ${toggles.fiveHour === true ? "on" : "off"}, weekly ${toggles.weeklyOrLonger === true ? "on" : "off"}.`;
      }
      const label = familyLabel(chain);
      if (s.phase === "pending") {
        return s.expired
          ? `Auto-resume (${label}) is overdue since ${formatLocalTime(chain.resumeAt, now())} and was not sent. /usage-resume now sends it.`
          : `Auto-resume (${label}) at ${formatLocalTime(chain.resumeAt, now())}; rehits so far: ${chain.rehits}.`;
      }
      return s.phase === "sending"
        ? `Auto-resume (${label}) is being sent.`
        : `Auto-resume (${label}) is running.`;
    };

    pi.registerCommand(USAGE_LIMIT_RESUME_COMMAND, {
      description:
        "Auto-resume after a usage limit: `cancel` stops the wait, `now` resumes at the next check (within 30 s), no argument shows the state",
      handler: async (args, ctx) => {
        const s = armedStateFor(ctx);
        const arg = args.trim().toLowerCase();
        if (arg === "" || arg === "status") {
          ctx.ui.notify(describe(s), "info");
          if (s) clearStopped(s);
          return;
        }
        if (s) clearStopped(s);
        if (arg === "cancel") {
          if (s && (s.phase === "pending" || s.phase === "sending")) cancel(s, "command");
          else ctx.ui.notify("No auto-resume is waiting.", "info");
          return;
        }
        if (arg === "now") {
          const chain = s?.chain;
          if (!s || !chain || s.phase !== "pending") {
            ctx.ui.notify(
              s?.phase === "sending" || s?.phase === "resuming"
                ? "The auto-resume is already being sent."
                : "No auto-resume is waiting.",
              "info",
            );
            return;
          }
          chain.resumeAt = now();
          s.expired = false;
          appendRecord(s, recordOf(s, chain, "pending"));
          renderStatus(s);
          if (s.tick === undefined) startTick(s);
          return;
        }
        ctx.ui.notify("Usage: /usage-resume [cancel | now | status]", "warning");
      },
    });
  };
}
