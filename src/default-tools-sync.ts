/**
 * Applies `defaultTools` to the main sessions that are already open or restored.
 *
 * pi starts a session with `defaultTools`, restores the tool set a session file recorded when it
 * is reopened, and activates names newly added to `defaultTools` only in `AgentSession.reload()`,
 * by comparing the value before and after its own settings reload. Studio reloads a session's
 * SettingsManager outside `/reload` too (the settings panel, package operations), which loses that
 * difference. This module keeps the value last applied per session (the baseline) and adds what
 * `defaultTools` added since, and adds the names a reopened session's record never mentioned.
 * Both only add: a name removed from `defaultTools`, or from a session by its record, stays as it
 * is.
 */

// PARITY SOURCE: pi coding-agent core/settings-manager.ts DEFAULT_TOOL_NAMES (v1.5.2 :85). The
// package root does not export it.
export const DEFAULT_TOOL_NAMES: readonly string[] = ["read", "bash", "edit", "write"];

/** The part of `AgentSession` this module reads and writes. */
export interface DefaultToolsSession {
  readonly settingsManager: { getDefaultTools(): string[] | undefined };
  readonly sessionManager: { getBranch(): readonly unknown[] };
  getActiveToolNames(): string[];
  getAllTools(): { name: string }[];
  setActiveToolsByName(names: string[]): void;
}

interface RecordedToolReference {
  name: string;
}

interface SystemMessage {
  role: "system";
  toolsAdded?: RecordedToolReference[];
  toolsRemoved?: RecordedToolReference[];
}

const baselines = new WeakMap<object, ReadonlySet<string>>();

/** `defaultTools` as pi resolves it for a session started without a tool list. */
export function resolveDefaultTools(session: DefaultToolsSession): string[] {
  return session.settingsManager.getDefaultTools() ?? [...DEFAULT_TOOL_NAMES];
}

/**
 * The tool names a session branch's record has ever added or removed, or `undefined` when the
 * branch has no record (no system message).
 */
// PARITY SOURCE: pi coding-agent core/agent-session.ts _restoreToolsFromTranscript, the system
// messages and `mentioned` (v1.5.2 :1903-1914)
export function namesMentionedByRecord(branch: readonly unknown[]): Set<string> | undefined {
  const systemMessages = branch.flatMap((entry) => {
    const candidate = entry as { type?: string; message?: { role?: string } } | undefined;
    return candidate?.type === "message" && candidate.message?.role === "system"
      ? [candidate.message as SystemMessage]
      : [];
  });
  if (systemMessages.length === 0) return undefined;
  return new Set(
    systemMessages
      .flatMap((message) => [...(message.toolsAdded ?? []), ...(message.toolsRemoved ?? [])])
      .map((tool) => tool.name),
  );
}

function registeredDefaults(session: DefaultToolsSession, names: readonly string[]): string[] {
  const registered = new Set(session.getAllTools().map((tool) => tool.name));
  return names.filter((name) => registered.has(name));
}

/**
 * Activate `names` in addition to the session's active tools. Returns the names that became
 * active: the difference of `getActiveToolNames()` before and after, so a name the session does
 * not register (or hides) is not reported.
 */
function activate(session: DefaultToolsSession, names: readonly string[]): string[] {
  const before = session.getActiveToolNames();
  const active = new Set(before);
  const wanted = registeredDefaults(session, names).filter((name) => !active.has(name));
  if (wanted.length === 0) return [];
  session.setActiveToolsByName([...before, ...new Set(wanted)]);
  return session.getActiveToolNames().filter((name) => !active.has(name));
}

/** One session's failure is logged and does not stop the caller or the other sessions. */
function guarded(what: string, run: () => string[]): string[] {
  try {
    return run();
  } catch (error) {
    console.warn(
      `[pi-studio] default tools: ${what} failed for a session: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
}

/** Record the session's current `defaultTools` as the value applied to it. */
export function recordDefaultToolsBaseline(session: DefaultToolsSession): void {
  try {
    baselines.set(session, new Set(registeredDefaults(session, resolveDefaultTools(session))));
  } catch (error) {
    console.warn(
      `[pi-studio] default tools: recording the baseline failed for a session: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Give `to` the baseline of `from` (a regenerated session continues the one it replaces). */
export function transferDefaultToolsBaseline(
  from: DefaultToolsSession,
  to: DefaultToolsSession,
): void {
  const baseline = baselines.get(from);
  if (baseline) baselines.set(to, baseline);
}

/**
 * For a session reopened from its file, or moved to another node of its tree: activate the
 * `defaultTools` names its record never mentioned, which pi's restore leaves inactive. A name the
 * record removed is not added. A session with no record is left alone. Returns the names that
 * became active.
 */
export function applyRestoreDefaultTools(session: DefaultToolsSession): string[] {
  return guarded("restore", () => {
    const mentioned = namesMentionedByRecord(session.sessionManager.getBranch());
    if (!mentioned) return [];
    return activate(
      session,
      resolveDefaultTools(session).filter((name) => !mentioned.has(name)),
    );
  });
}

/**
 * Activate the names `defaultTools` added since the session's baseline, and make the current
 * registered value the baseline. Unregistered names are retried. A name removed since stays active. A session with no baseline only gets
 * one. The baseline is kept when the session throws, so the next call tries the same names again.
 * Returns the names that became active.
 */
export function applyAddedDefaultTools(session: DefaultToolsSession): string[] {
  return guarded("apply", () => {
    const now = registeredDefaults(session, resolveDefaultTools(session));
    const baseline = baselines.get(session);
    if (!baseline) {
      baselines.set(session, new Set(now));
      return [];
    }
    const activated = activate(
      session,
      now.filter((name) => !baseline.has(name)),
    );
    baselines.set(session, new Set(now));
    return activated;
  });
}

/**
 * `applyAddedDefaultTools` on each session, and the union of the names that became active.
 * A session that throws is skipped.
 */
export function applyAddedDefaultToolsToAll(sessions: Iterable<DefaultToolsSession>): string[] {
  const activated = new Set<string>();
  for (const session of sessions) {
    for (const name of applyAddedDefaultTools(session)) activated.add(name);
  }
  return [...activated];
}
