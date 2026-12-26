/**
 * Session listing union — merges the pi CLI's flat session store
 * ($PI_CODING_AGENT_SESSION_DIR) and the settings `sessionDir` into
 * `SessionManager.list` / `listAll` results (WP-C C4, design
 * pi-studio-dev/project-notes/specs/wpc-agent-dir-flat-store.md §4).
 *
 * pi-studio's own new sessions always land in the default per-cwd dir (see
 * `listSessionsUnion` below); this module only widens *reads* so sessions the
 * pi CLI wrote to the flat store or to the settings `sessionDir` also show up
 * in resume pickers and the dashboard. Writes/rename/fork/delete are untouched
 * — they are path-based and work against either store already.
 *
 * Read priority, highest first: the env flat store, the settings `sessionDir`,
 * the default per-cwd dir. When one session id exists in several, the
 * higher-priority copy wins (`mergeSessionLists`).
 */

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { SessionManager, type SessionInfo } from "@earendil-works/pi-coding-agent";

/** Expand a leading `~` the way pi's normalizePath() does. Mirrors kanban-data-provider.ts's expandTilde. */
function expandTilde(value: string, home: string): string {
  if (value === "~") return home;
  if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))) {
    return join(home, value.slice(2));
  }
  return value;
}

/**
 * $PI_CODING_AGENT_SESSION_DIR, trimmed and tilde-expanded — the pi CLI's flat,
 * cwd-independent session store. Not exported from @earendil-works/pi-coding-agent
 * (ENV_SESSION_DIR / expandTildePath are package-internal), so the env name and
 * tilde rule are replicated here (same rule as kanban-data-provider.ts's
 * resolvePiFlatSessionDir — both mirror getAgentDir()'s tilde-expand behavior).
 * Returns undefined when unset.
 */
export function resolveFlatSessionDir(): string | undefined {
  const env = (process.env.PI_CODING_AGENT_SESSION_DIR ?? "").trim();
  return env ? resolve(expandTilde(env, homedir())) : undefined;
}

/**
 * The settings `sessionDir`, as an absolute path, from a live settings manager.
 * `getSessionDir()` already applies pi's tilde/MSYS normalization and returns
 * nothing for a project-scope value while the project is untrusted. A relative
 * value is resolved against `baseCwd` (the workspace cwd): the pi CLI reads it
 * against its launch cwd, and the extension host's `process.cwd()` is not a
 * workspace. A throwing getter (a malformed settings value) counts as unset so
 * it cannot take the session lists down.
 */
export function resolveConfiguredSessionDir(
  settingsManager: { getSessionDir(): string | undefined } | undefined,
  baseCwd: string,
): string | undefined {
  try {
    const value = (settingsManager?.getSessionDir() ?? "").trim();
    return value ? resolve(baseCwd, value) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Extra session dirs to read besides the default per-cwd dir, highest priority
 * first: the env flat dir, then the settings dir. Duplicates are dropped
 * (case-insensitively on Windows) so one directory is never read twice.
 */
export function resolveSessionDirs(settingsDir?: string): string[] {
  const dirs: string[] = [];
  const seen = new Set<string>();
  for (const dir of [resolveFlatSessionDir(), settingsDir ? resolve(settingsDir) : undefined]) {
    if (!dir) continue;
    const key = process.platform === "win32" ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    dirs.push(dir);
  }
  return dirs;
}

/** Fold priority-ordered extra lists (highest first) over the default list. */
function mergeByPriority(extra: SessionInfo[][], defaults: SessionInfo[]): SessionInfo[] {
  let merged = defaults;
  for (let i = extra.length - 1; i >= 0; i--) merged = mergeSessionLists(extra[i]!, merged);
  return merged;
}

/**
 * Merge two SessionInfo lists, deduping by id with `primary` winning a
 * collision, then re-sort by `modified` descending. Pure function.
 *
 * The re-sort matters: `SessionManager.list` / `listAll` both return
 * `modified`-descending order, but concatenating primary-then-secondary would
 * put the whole primary group before the whole secondary group regardless of
 * actual timestamps, breaking that ordering for callers (resume picker,
 * dashboard) that rely on it.
 */
export function mergeSessionLists(primary: SessionInfo[], secondary: SessionInfo[]): SessionInfo[] {
  const byId = new Map<string, SessionInfo>();
  for (const session of secondary) byId.set(session.id, session);
  for (const session of primary) byId.set(session.id, session);
  return [...byId.values()].sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

/**
 * Union of the default per-cwd session list and the extra dirs from
 * {@link resolveSessionDirs} (the env flat store and the settings `sessionDir`,
 * when set), for the given cwd.
 *
 * No equality check against the default session dir is performed before
 * issuing the `list` calls (design D5): the default dir is not computable
 * here (getDefaultSessionDir/getSessionsDir/expandTildePath are not exported
 * from the package root), and skipping the check is safe — `list`'s own
 * `filterCwd` degrades to a no-op when an extra dir happens to equal the
 * default dir, so `mergeSessionLists`'s id-dedupe collapses the identical
 * result sets back to one. The only cost is a redundant second read of the
 * same directory in that degenerate configuration.
 */
export async function listSessionsUnion(cwd: string, settingsDir?: string): Promise<SessionInfo[]> {
  const extraDirs = resolveSessionDirs(settingsDir);
  if (extraDirs.length === 0) return SessionManager.list(cwd);
  const [defaultSessions, ...extraSessions] = await Promise.all([
    SessionManager.list(cwd),
    ...extraDirs.map((dir) => SessionManager.list(cwd, dir)),
  ]);
  return mergeByPriority(extraSessions, defaultSessions!);
}

/**
 * Union of `SessionManager.listAll()` and the extra dirs' sessions across
 * ALL cwds, for the dashboard's "all" scope (design D1). Unlike
 * `listSessionsUnion`, `listAll(sessionDir)` has no cwd filter, so when the
 * flat dir or the settings dir is set, "all" widens to include that dir's
 * sessions from every cwd — not just the current one. This is a deliberate
 * scope change; see design §4.2 and docs/manual/{en,ja}/kanban.md.
 */
export async function listAllSessionsUnion(settingsDir?: string): Promise<SessionInfo[]> {
  const extraDirs = resolveSessionDirs(settingsDir);
  if (extraDirs.length === 0) return SessionManager.listAll();
  const [defaultSessions, ...extraSessions] = await Promise.all([
    SessionManager.listAll(),
    ...extraDirs.map((dir) => SessionManager.listAll(dir)),
  ]);
  return mergeByPriority(extraSessions, defaultSessions!);
}
