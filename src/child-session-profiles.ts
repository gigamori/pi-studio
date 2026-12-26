/**
 * Reads the nine `pi.childSession.model.*` settings into the execution-profile
 * shape the child-session core validates.
 *
 * The profiles are a child-session-wide resource, not a subagent one: the
 * subagent tool and skill-fork both consume them, and the settings are keyed
 * `pi.childSession.*` rather than `pi.subagent.*`. Resolution therefore does
 * NOT depend on `pi.subagent.enabled` — a workspace with only skill-fork
 * turned on still gets its declared effort levels, and still gets told when
 * they are misconfigured.
 *
 * This module deliberately performs no UI. It returns errors; the caller
 * decides whether and how to surface them. Keeping the notification out of
 * here is what lets two consumers share one parse without producing two
 * notifications for the same mistake.
 */

import {
  type ExecutionProfiles,
  type ExplicitModelChannel,
  DEFAULT_CHILD_TIMEOUT_SECONDS,
  DEFAULT_STOP_GRACE_SECONDS,
  isValidTimerSeconds,
  MAX_TIMER_SECONDS,
  parseExecutionProfiles,
  parseExplicitModelChannel,
} from "@gigamori/pi-child-session-core";
import { platform } from "./core/platform.ts";
import {
  CHILD_SESSION_LEVELS,
  getChildSessionModelKeys,
  SUBAGENT_EXPLICIT_MODEL_KEY,
} from "./child-session-levels.ts";
import { getChildSessionModelKeysAbsolute } from "./child-session-levels.ts";

export interface ChildSessionProfilesResult {
  /** Validated profiles. Empty when `errors` is non-empty (all-or-nothing). */
  profiles: ExecutionProfiles;
  /** Half-set and parser errors, in the order found. Empty means valid. */
  errors: string[];
}

/**
 * Read and validate the nine settings.
 *
 * getConfiguration("pi") + section-relative keys — absolute keys here would
 * resolve to pi.pi.childSession.* in real VS Code and always read undefined.
 *
 * All-or-nothing: any error yields empty profiles, matching the behaviour the
 * subagent tool has always had. A level with neither provider nor model set is
 * simply absent, which is not an error.
 */
export function readChildSessionExecutionProfiles(): ChildSessionProfilesResult {
  const config = platform().config.getConfiguration("pi");
  const errors: string[] = [];
  const draft: Record<
    string,
    { candidates: Array<{ provider: string; model: string; thinking: string }> }
  > = {};

  CHILD_SESSION_LEVELS.forEach((level) => {
    const [providerKey, modelKey, thinkingKey] = getChildSessionModelKeys(level);
    const provider = config.get<string>(providerKey) ?? "";
    const model = config.get<string>(modelKey) ?? "";
    const thinking = config.get<string>(thinkingKey) ?? "inherit";

    if (!provider && !model) {
      return;
    }

    if ((provider && !model) || (!provider && model)) {
      const [absProviderKey, absModelKey] = getChildSessionModelKeysAbsolute(level);
      errors.push(`${absProviderKey} and ${absModelKey} must be set together`);
      return;
    }

    draft[level] = { candidates: [{ provider, model, thinking }] };
  });

  const parsed = parseExecutionProfiles(draft);
  errors.push(...parsed.errors);

  return { profiles: errors.length > 0 ? {} : parsed.profiles, errors };
}

/** Shared, UI-free reader for the child-session stop confirmation wait. */
export function readChildSessionStopGraceSeconds(): {
  stopGraceSeconds: number;
  error?: string;
} {
  const value = platform()
    .config.getConfiguration("pi")
    .get<unknown>("childSession.stopGraceSeconds");
  if (value === undefined) return { stopGraceSeconds: DEFAULT_STOP_GRACE_SECONDS };
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return { stopGraceSeconds: value };
  }
  const received =
    typeof value === "number" ? String(value) : (JSON.stringify(value) ?? String(value));
  return {
    stopGraceSeconds: DEFAULT_STOP_GRACE_SECONDS,
    error: `pi.childSession.stopGraceSeconds must be a positive finite number of seconds (received ${received}); using ${DEFAULT_STOP_GRACE_SECONDS}`,
  };
}

/** Shared, UI-free reader for the deadline of one delegation to a child session. */
export function readChildSessionTimeoutSeconds(): {
  timeoutSeconds: number;
  error?: string;
} {
  const value = platform()
    .config.getConfiguration("pi")
    .get<unknown>("childSession.timeoutSeconds");
  if (value === undefined) return { timeoutSeconds: DEFAULT_CHILD_TIMEOUT_SECONDS };
  if (isValidTimerSeconds(value)) return { timeoutSeconds: value };
  const received =
    typeof value === "number" ? String(value) : (JSON.stringify(value) ?? String(value));
  return {
    timeoutSeconds: DEFAULT_CHILD_TIMEOUT_SECONDS,
    error: `pi.childSession.timeoutSeconds must be a number of seconds above 0 and at most ${MAX_TIMER_SECONDS} (received ${received}); using ${DEFAULT_CHILD_TIMEOUT_SECONDS}`,
  };
}

export interface ExplicitModelChannelResult {
  /** Validated channel, or undefined when unset (off) or invalid (all-or-nothing). */
  channel: ExplicitModelChannel | undefined;
  /** Parser errors, in the order found. Empty means valid or simply unset. */
  errors: string[];
}

/**
 * Read and validate the one `pi.subagent.explicitModels` setting.
 *
 * Mirrors {@link readChildSessionExecutionProfiles}: section-"pi"-relative key,
 * all-or-nothing (any error yields undefined = the channel is off), and no UI —
 * the notification belongs to the caller so a bad setting is announced once.
 */
export function readExplicitModelChannel(): ExplicitModelChannelResult {
  const config = platform().config.getConfiguration("pi");
  const value = config.get<unknown>(SUBAGENT_EXPLICIT_MODEL_KEY) ?? "";
  const parsed = parseExplicitModelChannel(value);
  return parsed.errors.length > 0
    ? { channel: undefined, errors: parsed.errors }
    : { channel: parsed.channel, errors: [] };
}
