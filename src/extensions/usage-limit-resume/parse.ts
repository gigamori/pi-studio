export type LimitFamily = "zai" | "claude" | "codex";

export type LimitWindow = "five-hour" | "weekly-or-longer";

export const DEFAULT_PROVIDER_FAMILIES: Readonly<Record<string, LimitFamily>> = Object.freeze({
  zai: "zai",
  "pi-claude-agent-sdk": "claude",
  "openai-codex": "codex",
});

export const CODEX_FIVE_HOUR_MAX_MINUTES = 300;

/** The wall-clock reading of a claude reset time, normalized to a 24-hour clock. */
export interface ClaudeWallClock {
  month?: number;
  day?: number;
  hour: number;
  minute: number;
  timeZone: string;
}

/** Where a classification came from: the claude rate_limit_info fields, or the error message. */
export type LimitSource = "structured" | "message";

export interface LimitClassification {
  outOfScope?: undefined;
  family: LimitFamily;
  window: LimitWindow;
  /** Epoch milliseconds. */
  resetAt: number;
  /** Present for a claude classification read from the message only. */
  wallClock?: ClaudeWallClock;
  source: LimitSource;
}

/**
 * Why an error is not a target limit error. The three groups differ in what they say about the
 * error: the provider is not covered, the message is not a target limit form, or the message is a
 * target form whose reset time cannot be used.
 */
export type OutOfScopeReason =
  | "provider-not-covered"
  | "invalid-observed-at"
  | "no-error-message"
  | "zai-no-code"
  | "zai-code-not-covered"
  | "claude-no-target-form"
  | "codex-no-target-form"
  | "zai-no-reset-time"
  | "zai-invalid-reset-time"
  | "claude-invalid-time-zone"
  | "claude-invalid-time"
  | "codex-invalid-minutes";

export interface LimitOutOfScope {
  outOfScope: true;
  reason: OutOfScopeReason;
}

export type LimitClassificationResult = LimitClassification | LimitOutOfScope;

/**
 * The fields of a claude `rate_limit_info` (the `claude_rate_limit` diagnostic's
 * `details.rateLimitInfo`) that the classification reads. The values are unchecked; they are
 * validated here.
 */
export interface ClaudeRateLimitFields {
  status: unknown;
  /** Epoch seconds. */
  resetsAt: unknown;
  rateLimitType: unknown;
  /**
   * Set on a rejection caused by something other than a usage window (credits_required). Any
   * value other than undefined makes the classification use the message.
   */
  errorCode?: unknown;
}

export interface ClassifyLimitErrorInput {
  provider: string;
  errorMessage: string;
  /** Epoch milliseconds of the error entry. */
  observedAt: number;
  /** Replaces DEFAULT_PROVIDER_FAMILIES when given. */
  providerFamilies?: Readonly<Record<string, LimitFamily>>;
  /** Used for the claude family before the message; ignored for other families. */
  rateLimit?: ClaudeRateLimitFields;
}

export function isOutOfScope(result: LimitClassificationResult): result is LimitOutOfScope {
  return result.outOfScope === true;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const OBSERVED_AT_LOOKBACK_MS = 5 * MINUTE_MS;
const MAX_DATE_MS = 8.64e15;

function outOfScope(reason: OutOfScopeReason): LimitOutOfScope {
  return { outOfScope: true, reason };
}

export function classifyLimitError(input: ClassifyLimitErrorInput): LimitClassificationResult {
  const { provider, errorMessage, observedAt } = input;
  const table = input.providerFamilies ?? DEFAULT_PROVIDER_FAMILIES;
  const family =
    typeof provider === "string" && Object.hasOwn(table, provider) ? table[provider] : undefined;
  if (family === undefined) return outOfScope("provider-not-covered");
  if (family === "claude" && input.rateLimit !== undefined && Number.isFinite(observedAt)) {
    const structured = classifyClaudeStructured(input.rateLimit);
    if (structured !== undefined) return structured;
  }
  if (typeof errorMessage !== "string" || errorMessage === "")
    return outOfScope("no-error-message");
  if (typeof observedAt !== "number" || !Number.isFinite(observedAt)) {
    return outOfScope("invalid-observed-at");
  }
  switch (family) {
    case "zai":
      return classifyZai(errorMessage);
    case "claude":
      return classifyClaude(errorMessage, observedAt);
    case "codex":
      return classifyCodex(errorMessage, observedAt);
    default:
      return outOfScope("provider-not-covered");
  }
}

const ZAI_RESET_AT = /reset at (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/;
const ZAI_CODE_FALLBACK = /"code"\s*:\s*"(\d+)"/;
const ZAI_UTC_OFFSET_HOURS = 8;

interface ZaiBody {
  code: string | undefined;
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function readZaiBody(errorMessage: string): ZaiBody {
  let code: string | undefined;
  let message = errorMessage;
  const brace = errorMessage.indexOf("{");
  const parsed = brace >= 0 ? tryParseJson(errorMessage.slice(brace)) : undefined;
  if (isRecord(parsed)) {
    if (typeof parsed.code === "string" && parsed.code !== "") code = parsed.code;
    else if (typeof parsed.code === "number" && Number.isFinite(parsed.code)) {
      code = String(parsed.code);
    }
    if (typeof parsed.message === "string") message = parsed.message;
  }
  if (code === undefined) code = ZAI_CODE_FALLBACK.exec(errorMessage)?.[1];
  return { code, message };
}

function classifyZai(errorMessage: string): LimitClassificationResult {
  const { code, message } = readZaiBody(errorMessage);
  if (code === undefined) return outOfScope("zai-no-code");
  let window: LimitWindow;
  if (code === "1308") window = "five-hour";
  else if (code === "1310") window = "weekly-or-longer";
  else return outOfScope("zai-code-not-covered");
  const match = ZAI_RESET_AT.exec(message);
  if (!match) return outOfScope("zai-no-reset-time");
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = match.slice(1, 4).map(Number);
  const [hour = Number.NaN, minute = Number.NaN, second = Number.NaN] = match
    .slice(4, 7)
    .map(Number);
  const offsetMs = ZAI_UTC_OFFSET_HOURS * HOUR_MS;
  const resetAt = Date.UTC(year, month - 1, day, hour, minute, second) - offsetMs;
  const back = new Date(resetAt + offsetMs);
  const roundTrips =
    back.getUTCFullYear() === year &&
    back.getUTCMonth() === month - 1 &&
    back.getUTCDate() === day &&
    back.getUTCHours() === hour &&
    back.getUTCMinutes() === minute &&
    back.getUTCSeconds() === second;
  if (!roundTrips || !Number.isFinite(resetAt)) return outOfScope("zai-invalid-reset-time");
  return { family: "zai", window, resetAt, source: "message" };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** rateLimitType values that classify a claude limit. Others (overage, unknown) use the message. */
const CLAUDE_RATE_LIMIT_WINDOWS: Readonly<Record<string, LimitWindow>> = Object.freeze({
  five_hour: "five-hour",
  seven_day: "weekly-or-longer",
  seven_day_opus: "weekly-or-longer",
  seven_day_sonnet: "weekly-or-longer",
  seven_day_overage_included: "weekly-or-longer",
});

/**
 * Classifies a claude limit from its rate_limit_info fields, or returns undefined when they cannot
 * be used (the status is not rejected, an errorCode is present, resetsAt is not a finite positive
 * number of epoch seconds, or the type is not in the table), so that the caller falls back to the
 * message.
 */
function classifyClaudeStructured(
  rateLimit: ClaudeRateLimitFields,
): LimitClassification | undefined {
  if (rateLimit.status !== "rejected") return undefined;
  if (rateLimit.errorCode !== undefined) return undefined;
  const { resetsAt, rateLimitType } = rateLimit;
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt) || resetsAt <= 0) return undefined;
  if (
    typeof rateLimitType !== "string" ||
    !Object.hasOwn(CLAUDE_RATE_LIMIT_WINDOWS, rateLimitType)
  ) {
    return undefined;
  }
  const window = CLAUDE_RATE_LIMIT_WINDOWS[rateLimitType];
  const resetAt = resetsAt * 1000;
  if (window === undefined || !(resetAt <= MAX_DATE_MS)) return undefined;
  return { family: "claude", window, resetAt, source: "structured" };
}

const CLAUDE_RESET =
  /You['\u2019]ve hit your (session|5-hour|weekly) limit \u00B7 resets (?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}), )?(\d{1,2})(?::(\d{2}))?\s?(am|pm) \(([^)]+)\)/;

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function makeZoneFormatter(timeZone: string): Intl.DateTimeFormat | undefined {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

function zonedParts(formatter: Intl.DateTimeFormat, instant: number): ZonedParts {
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(instant))) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year ?? Number.NaN,
    month: parts.month ?? Number.NaN,
    day: parts.day ?? Number.NaN,
    hour: parts.hour ?? Number.NaN,
    minute: parts.minute ?? Number.NaN,
    second: parts.second ?? Number.NaN,
  };
}

function zoneOffsetAt(formatter: Intl.DateTimeFormat, instant: number): number {
  const p = zonedParts(formatter, instant);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wallAsUtc - Math.floor(instant / 1000) * 1000;
}

function wallClockToInstant(
  formatter: Intl.DateTimeFormat,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number | undefined {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const calendar = new Date(guess);
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return undefined;
  }
  const first = guess - zoneOffsetAt(formatter, guess);
  const instant = guess - zoneOffsetAt(formatter, first);
  const p = zonedParts(formatter, instant);
  const exact =
    p.year === year &&
    p.month === month &&
    p.day === day &&
    p.hour === hour &&
    p.minute === minute &&
    p.second === 0;
  return exact ? instant : undefined;
}

function firstClaudeInstantAfter(
  formatter: Intl.DateTimeFormat,
  base: number,
  wallClock: ClaudeWallClock,
): number | undefined {
  const today = zonedParts(formatter, base);
  if (wallClock.month !== undefined && wallClock.day !== undefined) {
    for (const yearOffset of [0, 1]) {
      const instant = wallClockToInstant(
        formatter,
        today.year + yearOffset,
        wallClock.month,
        wallClock.day,
        wallClock.hour,
        wallClock.minute,
      );
      if (instant !== undefined && instant > base) return instant;
    }
    return undefined;
  }
  for (const dayOffset of [0, 1]) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + dayOffset));
    const instant = wallClockToInstant(
      formatter,
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      wallClock.hour,
      wallClock.minute,
    );
    if (instant !== undefined && instant > base) return instant;
  }
  return undefined;
}

function classifyClaude(errorMessage: string, observedAt: number): LimitClassificationResult {
  const match = CLAUDE_RESET.exec(errorMessage);
  if (!match) return outOfScope("claude-no-target-form");
  const window: LimitWindow = match[1] === "weekly" ? "weekly-or-longer" : "five-hour";
  const clock12 = Number(match[4]);
  const minute = match[5] === undefined ? 0 : Number(match[5]);
  const timeZone = match[7] ?? "";
  if (!(clock12 >= 1 && clock12 <= 12) || minute > 59) return outOfScope("claude-invalid-time");
  const wallClock: ClaudeWallClock = {
    hour: (clock12 % 12) + (match[6] === "pm" ? 12 : 0),
    minute,
    timeZone,
  };
  if (match[2] !== undefined) {
    wallClock.month = MONTHS.indexOf(match[2]) + 1;
    wallClock.day = Number(match[3]);
  }
  const formatter = makeZoneFormatter(timeZone);
  if (formatter === undefined) return outOfScope("claude-invalid-time-zone");
  const resetAt = firstClaudeInstantAfter(
    formatter,
    observedAt - OBSERVED_AT_LOOKBACK_MS,
    wallClock,
  );
  if (resetAt === undefined) return outOfScope("claude-invalid-time");
  return { family: "claude", window, resetAt, wallClock, source: "message" };
}

const CODEX_TRY_AGAIN =
  /You have hit your ChatGPT usage limit(?: \(([^)]*) plan\))?\. Try again in ~(\d+) min\./;

function classifyCodex(errorMessage: string, observedAt: number): LimitClassificationResult {
  const match = CODEX_TRY_AGAIN.exec(errorMessage);
  if (!match) return outOfScope("codex-no-target-form");
  const minutes = Number(match[2]);
  if (!Number.isSafeInteger(minutes)) return outOfScope("codex-invalid-minutes");
  const resetAt = observedAt + minutes * MINUTE_MS;
  if (!(Math.abs(resetAt) <= MAX_DATE_MS)) return outOfScope("codex-invalid-minutes");
  return {
    family: "codex",
    window: minutes <= CODEX_FIVE_HOUR_MAX_MINUTES ? "five-hour" : "weekly-or-longer",
    resetAt,
    source: "message",
  };
}
