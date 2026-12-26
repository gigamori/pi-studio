import {
  isOutOfScope,
  type ClaudeWallClock,
  type LimitClassificationResult,
  type LimitFamily,
  type LimitSource,
  type LimitWindow,
  type OutOfScopeReason,
} from "./parse.ts";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Slack added after the reset time before resuming. */
export const RESUME_MARGIN_MS = 2 * MINUTE_MS;
/** A first detection is accepted only when its reset time is later than the error time minus this. */
export const FIRST_DETECTION_LOOKBACK_MS = 5 * MINUTE_MS;
export const FIVE_HOUR_UPPER_BOUND_MS = (5 * 60 + 10) * MINUTE_MS;
export const WEEKLY_UPPER_BOUND_MS = 32 * DAY_MS;
export const MAX_REHITS = 3;
export const REHIT_BACKOFF_MS: readonly number[] = [5 * MINUTE_MS, 15 * MINUTE_MS, 30 * MINUTE_MS];

export interface UsageLimitToggles {
  fiveHour?: boolean;
  weeklyOrLonger?: boolean;
}

export function isWindowEnabled(
  toggles: UsageLimitToggles | undefined,
  window: LimitWindow,
): boolean {
  return window === "five-hour" ? toggles?.fiveHour === true : toggles?.weeklyOrLonger === true;
}

export function upperBoundMs(window: LimitWindow): number {
  return window === "five-hour" ? FIVE_HOUR_UPPER_BOUND_MS : WEEKLY_UPPER_BOUND_MS;
}

/** Later than the error time minus the lookback, and no later than the window's upper bound. */
export function isFirstDetectionResetValid(
  window: LimitWindow,
  resetAt: number,
  observedAt: number,
): boolean {
  return (
    resetAt > observedAt - FIRST_DETECTION_LOOKBACK_MS &&
    isWithinUpperBound(window, resetAt, observedAt)
  );
}

export function isWithinUpperBound(
  window: LimitWindow,
  resetAt: number,
  observedAt: number,
): boolean {
  return resetAt <= observedAt + upperBoundMs(window);
}

export function computeResumeAt(resetAt: number, now: number): number {
  return Math.max(resetAt, now) + RESUME_MARGIN_MS;
}

export function backoffMs(rehits: number): number {
  const last = REHIT_BACKOFF_MS.length - 1;
  const index = Math.min(Math.max(Math.trunc(rehits), 0), last);
  return REHIT_BACKOFF_MS[index] ?? REHIT_BACKOFF_MS[last] ?? 0;
}

export function sameWallClock(
  a: ClaudeWallClock | undefined,
  b: ClaudeWallClock | undefined,
): boolean {
  if (a === undefined || b === undefined) return false;
  return (
    a.hour === b.hour &&
    a.minute === b.minute &&
    a.timeZone === b.timeZone &&
    a.month === b.month &&
    a.day === b.day
  );
}

export interface PendingPlan {
  family: LimitFamily;
  window: LimitWindow;
  /** Epoch milliseconds parsed from the latest error. */
  resetAt: number;
  /** Epoch milliseconds at which to resume. */
  resumeAt: number;
  rehits: number;
  wallClock?: ClaudeWallClock;
  source: LimitSource;
}

export type FirstDetectionDecision =
  | { action: "ignore"; reason: OutOfScopeReason | "out-of-range" | "toggle-off" }
  | ({ action: "pending" } & PendingPlan);

export interface FirstDetectionInput {
  classification: LimitClassificationResult;
  /** Epoch milliseconds of the error entry. */
  observedAt: number;
  now: number;
  toggles: UsageLimitToggles | undefined;
}

export function decideFirstDetection(input: FirstDetectionInput): FirstDetectionDecision {
  const { classification, observedAt, now, toggles } = input;
  if (isOutOfScope(classification)) return { action: "ignore", reason: classification.reason };
  if (!isFirstDetectionResetValid(classification.window, classification.resetAt, observedAt)) {
    return { action: "ignore", reason: "out-of-range" };
  }
  if (!isWindowEnabled(toggles, classification.window)) {
    return { action: "ignore", reason: "toggle-off" };
  }
  return {
    action: "pending",
    family: classification.family,
    window: classification.window,
    resetAt: classification.resetAt,
    resumeAt: computeResumeAt(classification.resetAt, now),
    rehits: 0,
    source: classification.source,
    ...(classification.wallClock ? { wallClock: classification.wallClock } : {}),
  };
}

export interface RehitPrevious {
  window: LimitWindow;
  wallClock?: ClaudeWallClock;
}

export interface RehitInput {
  classification: LimitClassificationResult;
  /** Epoch milliseconds of the error entry that ended the resumed run. */
  observedAt: number;
  now: number;
  toggles: UsageLimitToggles | undefined;
  /** Rehits already counted in the chain, before this one. */
  rehits: number;
  /** The chain's latest pending record. */
  previous: RehitPrevious;
}

export type RehitDecision =
  | { action: "cancelled"; reason: "toggle-off" }
  | { action: "gave-up"; reason: "limit" | "unparseable" }
  | ({ action: "pending"; wait: "reset" | "backoff" } & PendingPlan);

/**
 * Decides what to do when a resumed run ends in a target limit error again without a success in
 * between. The steps run in this order: toggle re-check, rehit limit, unparseable, wait for a
 * reset time within the upper bound that is later than now plus the margin, claude's unchanged
 * wall clock, upper bound, then back off.
 *
 * The toggle re-check judges the window of the new error, or the chain's previous window when the
 * new error cannot be classified. A future reset time is waited for even when a claude error
 * repeats the previous wall clock, as after an early `/usage-resume now`. A claude error whose wall
 * clock equals the previous record's and whose reset time is not waited for is backed off before
 * the upper bound is checked: its reset time would otherwise roll to the next day, past the bound,
 * and the back off would never be reached.
 */
export function decideRehit(input: RehitInput): RehitDecision {
  const { classification, observedAt, now, toggles, rehits, previous } = input;
  const window = isOutOfScope(classification) ? previous.window : classification.window;
  if (!isWindowEnabled(toggles, window)) return { action: "cancelled", reason: "toggle-off" };
  if (rehits >= MAX_REHITS) return { action: "gave-up", reason: "limit" };
  if (isOutOfScope(classification)) return { action: "gave-up", reason: "unparseable" };

  const plan = {
    family: classification.family,
    window: classification.window,
    resetAt: classification.resetAt,
    rehits: rehits + 1,
    source: classification.source,
    ...(classification.wallClock ? { wallClock: classification.wallClock } : {}),
  };
  const backoff = (): RehitDecision => ({
    action: "pending",
    wait: "backoff",
    ...plan,
    resumeAt: now + backoffMs(rehits),
  });

  const withinBound = isWithinUpperBound(classification.window, classification.resetAt, observedAt);
  if (withinBound && classification.resetAt > now + RESUME_MARGIN_MS) {
    return {
      action: "pending",
      wait: "reset",
      ...plan,
      resumeAt: classification.resetAt + RESUME_MARGIN_MS,
    };
  }
  if (
    classification.family === "claude" &&
    sameWallClock(classification.wallClock, previous.wallClock)
  ) {
    return backoff();
  }
  if (!withinBound) return { action: "gave-up", reason: "unparseable" };
  return backoff();
}

export interface BranchMessageLike {
  role?: string;
  stopReason?: string;
}

export function isSuccessfulAssistant(message: BranchMessageLike): boolean {
  return (
    message.role === "assistant" &&
    message.stopReason !== "error" &&
    message.stopReason !== "aborted"
  );
}

/** True when any message between the resume prompt and the new error is an assistant that did not fail. */
export function hasSuccessBetween(messages: readonly BranchMessageLike[]): boolean {
  return messages.some(isSuccessfulAssistant);
}
