/**
 * Unified project-trust gate (design: project-notes/specs/project-trust-gate-design.md).
 *
 * A single synchronous, persisted trust decision per workspace, read identically
 * by all three gate surfaces so they can never disagree (design §2 invariant):
 *   A. SDK resource loader  — via resolveProjectTrust in resourceLoaderReloadOptions
 *   B. tools.yaml — via the trustProjectScope factory option. The project mcp.json is read by
 *      pi's MCP extension, which asks ctx.isProjectTrusted() (the session's settings value).
 *   C. skill-fork project skills — via trustProjectSkills
 *
 * The decision is stored in pi-mono's ProjectTrustStore (`~/.pi/agent/trust.json`),
 * shared with the pi CLI. It is written through the store and read here from the
 * file itself (see readTrustFile). This module MUST NOT prompt — trust is granted
 * out of band (the /trust command) and read back here as a pure value.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import lockfile from "proper-lockfile";
import { platform } from "./core/platform.ts";
import {
  getAgentDir,
  hasTrustRequiringProjectResources,
  ProjectTrustStore,
  type ProjectTrustStoreEntry,
} from "@earendil-works/pi-coding-agent";

/**
 * True when the gate is enabled (untrusted-by-default). When false, a workspace
 * with no saved decision is trusted (trust-by-default); a saved "do not trust"
 * still holds (see getProjectTrust).
 */
export function isProjectTrustGateEnabled(): boolean {
  return (
    platform().config.getConfiguration("pi").get<boolean>("projectTrust.requireExplicitTrust") ??
    true
  );
}

/**
 * The spellings of `cwd` the trust store is looked up under. The store keys a
 * folder by its path as text, and Windows paths reach it with either drive-letter
 * case (VS Code reports `c:\`, a shell often `C:\`), so on win32 a drive-letter
 * path is also looked up with the first character's case flipped. Both name the
 * same folder: Windows drive letters are case-insensitive. Folder-name case is
 * not touched (NTFS can be case-sensitive per folder); UNC and POSIX paths have
 * one spelling.
 */
export function driveLetterSpellings(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform !== "win32" || !/^[A-Za-z]:/.test(cwd)) return [cwd];
  const first = cwd[0]!;
  const flipped = first === first.toUpperCase() ? first.toLowerCase() : first.toUpperCase();
  return [cwd, flipped + cwd.slice(1)];
}

/**
 * The entry that decides among the nearest entries found under each spelling:
 * the deeper one wins (the store's own nearest-ancestor rule, across spellings);
 * at the same depth — the same folder under two spellings — an untrust wins,
 * since the store keeps no time to tell which decision is newer.
 */
export function pickEntry(
  entries: readonly (ProjectTrustStoreEntry | null)[],
): ProjectTrustStoreEntry | null {
  let picked: ProjectTrustStoreEntry | null = null;
  let pickedDepth = -1;
  for (const entry of entries) {
    if (!entry) continue;
    const depth = entry.path.split(/[\\/]+/).filter((s) => s.length > 0).length;
    if (depth > pickedDepth || (depth === pickedDepth && entry.decision === false)) {
      picked = entry;
      pickedDepth = depth;
    }
  }
  return picked;
}

type TrustFile = Record<string, boolean | null>;

// PARITY SOURCE: pi coding-agent core/trust-manager.ts (normalizeCwd, acquireTrustLockSync,
// withTrustFileLock, readTrustFile at v1.5.2; findNearestTrustEntry at v1.1.0).
// The store has no way to list the entries for a folder: from v1.5.0 on Windows its getEntry
// matches keys without regard to case and returns the first one in file order, so an untrust
// saved under the other drive-letter spelling could lose to a trust that comes first. The file
// is therefore read here, under the store's lock.
// pi-studio differences: a trust names a folder only when its key equals the path exactly (the
// v1.1.0 lookup; folder-name case stays significant), while an untrust names it whenever the
// keys compare equal as in the store (see untrustComparisonKeys), so an untrust the CLI saved
// in another case still holds. normalizeTrustPath leaves out the `~`, MSYS and file: URL forms
// of pi's resolvePath, which a workspace folder path does not take. readTrustFile resolves
// agentDir with path.resolve alone: it comes from getAgentDir, which already applies
// normalizePath (the same three forms), so it names the file of the store's resolvePath(agentDir).
function normalizeTrustPath(cwd: string): string {
  const resolved = path.resolve(cwd);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function lockErrorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function acquireTrustLockSync(trustPath: string): () => void {
  const trustDir = path.dirname(trustPath);
  fs.mkdirSync(trustDir, { recursive: true });
  const maxAttempts = 10;
  const delayMs = 20;
  for (let attempt = 1; ; attempt++) {
    try {
      return lockfile.lockSync(trustDir, { realpath: false, lockfilePath: `${trustPath}.lock` });
    } catch (error) {
      if (lockErrorCode(error) !== "ELOCKED" || attempt === maxAttempts) throw error;
      const start = Date.now();
      while (Date.now() - start < delayMs) {
        // Sleep synchronously, as the store does, so callers stay synchronous.
      }
    }
  }
}

function withTrustFileLock<T>(trustPath: string, fn: () => T): T {
  const release = acquireTrustLockSync(trustPath);
  try {
    return fn();
  } finally {
    release();
  }
}

/** The entries of trust.json, read under the store's lock. Throws when the file is invalid. */
function readTrustFile(agentDir: string): TrustFile {
  const trustPath = path.join(path.resolve(agentDir), "trust.json");
  return withTrustFileLock(trustPath, () => {
    if (!fs.existsSync(trustPath)) return {};
    const text = fs.readFileSync(trustPath, "utf-8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to read trust store ${trustPath}: ${message}`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Invalid trust store ${trustPath}: expected an object`);
    }
    const data: TrustFile = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value !== true && value !== false && value !== null) {
        throw new Error(
          `Invalid trust store ${trustPath}: value for ${JSON.stringify(key)} must be true, false, or null`,
        );
      }
      data[key] = value;
    }
    return data;
  });
}

// PARITY SOURCE: pi coding-agent src/utils/paths.ts getPathComparisonKey (used by pathsEqual)
// at v1.5.2: the resolved path, lowercased on Windows. Not exported from the package entry.
function pathComparisonKey(p: string): string {
  const pathApi = process.platform === "win32" ? path.win32 : path.posix;
  const resolved = pathApi.resolve(p);
  return pathApi === path.win32 ? resolved.toLowerCase() : resolved;
}

/**
 * The comparison keys of the untrust entries. The store from pi 1.5.0 matches a key by
 * pathsEqual, so the CLI can leave the only untrust of a folder under another case of its
 * name; matching untrusts the same way keeps that folder untrusted here. Trusts are not
 * widened, so the lookup only ever fails closed.
 */
function untrustComparisonKeys(data: TrustFile): Set<string> {
  const keys = new Set<string>();
  for (const [key, value] of Object.entries(data)) {
    if (value === false) keys.add(pathComparisonKey(key));
  }
  return keys;
}

/**
 * The nearest entry for one spelling of `cwd`. At each folder an untrust (matched by
 * comparison key) is looked for before a trust (matched by exact key), so at the same depth
 * an untrust wins. The entry's path is the folder under this spelling, not the stored key,
 * so pickEntry compares depths of normalized paths.
 */
function findNearestTrustEntry(
  data: TrustFile,
  untrusted: ReadonlySet<string>,
  cwd: string,
): ProjectTrustStoreEntry | null {
  let currentDir = normalizeTrustPath(cwd);
  while (true) {
    if (untrusted.has(pathComparisonKey(currentDir))) return { path: currentDir, decision: false };
    if (data[currentDir] === true) return { path: currentDir, decision: true };
    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) return null;
    currentDir = parentDir;
  }
}

function findStoredEntry(agentDir: string, cwd: string): ProjectTrustStoreEntry | null {
  const data = readTrustFile(agentDir);
  const untrusted = untrustComparisonKeys(data);
  return pickEntry(
    driveLetterSpellings(cwd).map((spelling) => findNearestTrustEntry(data, untrusted, spelling)),
  );
}

/**
 * The trust decision for `cwd`, resolved synchronously with no side effects.
 * A decision saved for cwd (or its nearest ancestor) under either drive-letter
 * spelling (see pickEntry), or an untrust saved under any spelling the store
 * matches (see untrustComparisonKeys), decides first, whatever the gate says — the pi CLI's
 * order, where a saved decision beats `defaultProjectTrust`. With no saved
 * decision, the gate decides: enabled → untrusted, disabled → trusted. Fails
 * closed (untrusted) if the store cannot be read, with the gate on or off.
 */
export function getProjectTrust(cwd: string): boolean {
  let decision: boolean | undefined;
  try {
    decision = findStoredEntry(getAgentDir(), cwd)?.decision;
  } catch {
    return false;
  }
  if (decision !== undefined) return decision;
  return !isProjectTrustGateEnabled();
}

/**
 * Persist a trust decision for `cwd` (used by the /trust command), through the
 * store, under cwd's own spelling. From pi 1.5.0 on Windows the store first
 * removes every entry whose key names cwd in another case, the other drive-letter
 * spelling included, so no entry for the same folder is left to outvote this one.
 * The same removal applies to keys that differ in folder-name case, which this
 * module otherwise reads as other folders when they hold a trust. Entries for
 * ancestors are left alone.
 */
export function setProjectTrust(cwd: string, trusted: boolean): void {
  new ProjectTrustStore(getAgentDir()).set(cwd, trusted);
}

/**
 * The stored decision for `cwd` under either drive-letter spelling (same rule
 * as getProjectTrust): true (trusted), false (explicitly untrusted), or null
 * (never decided). Drives the /trust picker's current-state display.
 */
export function getStoredProjectTrust(cwd: string): boolean | null {
  try {
    return findStoredEntry(getAgentDir(), cwd)?.decision ?? null;
  } catch {
    return null;
  }
}

/**
 * True when `cwd` holds project-scope resources the gate would withhold: the SDK
 * trust-requiring set (settings.json / extensions / skills / prompts / themes /
 * SYSTEM.md / APPEND_SYSTEM.md / packages) plus pi-studio's tools.yaml / mcp.json
 * / agents (`.pi/agents/`, gated indirectly via Gate D — C4/C9; the SDK set above
 * does not cover it since gating happens in the subagent/skill-fork tools, not
 * the resource loader) / model-prompts (`.pi/model-prompts/`, read by the
 * local:model-prompts extension only when the session's project is trusted) / rules (`.pi/rules/`, read by the
 * local:rules-directory extension only when the project is trusted; `.claude/rules/` is not gated). Drives the "resources skipped — run /trust" notice so
 * gating is never silent (design §4).
 */
export function hasGatedProjectResources(cwd: string): boolean {
  if (hasTrustRequiringProjectResources(cwd)) return true;
  const piDir = path.join(cwd, ".pi");
  return (
    fs.existsSync(path.join(piDir, "tools.yaml")) ||
    fs.existsSync(path.join(piDir, "mcp.json")) ||
    fs.existsSync(path.join(piDir, "agents")) ||
    fs.existsSync(path.join(piDir, "model-prompts")) ||
    fs.existsSync(path.join(piDir, "rules"))
  );
}
