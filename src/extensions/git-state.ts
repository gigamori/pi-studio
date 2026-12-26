/**
 * Git state collector for bash-command irreversibility judging.
 *
 * Collects, for a set of workspace roots, whether the underlying git
 * repository (if any) has uncommitted changes — the signal an LLM needs to
 * judge whether a destructive command such as `rm -rf src` is recoverable via
 * git or not. This module only COLLECTS that state; wiring the result into a
 * system prompt happens in a separate step (not here).
 *
 * Deliberately pure (no `vscode` import): callers pass roots in explicitly
 * (e.g. from `vscode.workspace.workspaceFolders`), which keeps this module
 * unit-testable without extension-host mocking and reusable from inside a
 * sandboxed child session.
 *
 * Safety contract:
 *  - A root whose git call(s) failed or timed out reports
 *    `dirty: true, failed: true`. This is the fail-safe direction: assuming
 *    "clean" on a failure could wave a destructive command through against
 *    working-tree state that is actually unrecoverable.
 *  - A root confirmed to be outside any git repository (git exits with a
 *    numeric code, e.g. 128 for `rev-parse --show-toplevel`) reports
 *    `isRepo: false, dirty: false, failed: false`. This is an accepted-risk
 *    default, NOT a fail-safe one: treating "no git here" as unsafe would
 *    also block ordinary commands like `rm -rf node_modules`.
 *  - These two states are distinguished by the shape of the error `execFile`
 *    rejects with, not by exit code alone: a timeout/forced-kill sets
 *    `killed`/`signal` on the error, while a clean git failure (not a repo)
 *    sets a numeric `code`. Any other error shape (e.g. `git` itself missing)
 *    falls into the fail-safe branch.
 */

import { execFile, type ExecFileException } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 1000;
const DEFAULT_MAX_ENTRIES = 50;
/** Generous relative to Node's own default (1 MiB): a very dirty repo's `-z`
 *  status output can run to several hundred KB before the short per-call
 *  timeout would itself have aborted the call. */
const STATUS_MAX_BUFFER = 10 * 1024 * 1024;

export interface RepoGitState {
  /** git toplevel の絶対パス。非 repo の場合は入力 root をそのまま入れる */
  root: string;
  /** root が git リポジトリ配下か */
  isRepo: boolean;
  /** 未コミット変更があるか。取得失敗時は fail-safe で true */
  dirty: boolean;
  /** git 呼び出しが失敗/タイムアウトしたか */
  failed: boolean;
  /** porcelain エントリ（上限まで）。各要素は `XY path` 形式の文字列 */
  entries: string[];
  /** 上限で切り捨てたエントリ数 */
  truncated: number;
}

export interface CollectGitStateOptions {
  /** git 1コールあたりのタイムアウト。既定 1000 */
  timeoutMs?: number;
  /** entries の最大件数。既定 50 */
  maxEntries?: number;
}

/** Resolution of a single input root's git toplevel, before dedupe. */
interface ToplevelResolution {
  /** Resolved git toplevel when isRepo; otherwise the input root verbatim. */
  root: string;
  isRepo: boolean;
  /** True when the rev-parse call itself timed out / errored unexpectedly. */
  failed: boolean;
}

/**
 * Resolve one input root to its git toplevel, distinguishing "confirmed not a
 * repo" (git exits with a numeric code) from "the call itself failed"
 * (timeout/kill, or any other unexpected error shape, e.g. git missing).
 * Only the former is safe to report as `isRepo: false`; the latter must
 * fail-safe to `isRepo: true, failed: true` so a hung/broken git call can
 * never masquerade as "no git protection here".
 */
async function resolveToplevel(root: string, timeoutMs: number): Promise<ToplevelResolution> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
      cwd: root,
      timeout: timeoutMs,
      encoding: "utf8",
    });
    return { root: stdout.trim(), isRepo: true, failed: false };
  } catch (err) {
    const e = err as ExecFileException;
    if (e.killed || e.signal) {
      // Timed out / forcibly killed: unknown state. Fail-safe (requirement 5).
      return { root, isRepo: true, failed: true };
    }
    if (typeof e.code === "number") {
      // Clean git failure (128 = not a repository). Accepted-risk
      // pass-through — not a failure (requirement 6).
      return { root, isRepo: false, failed: false };
    }
    // Unexpected shape (e.g. git binary missing → ENOENT string code, or a
    // spawn error): fail-safe, same treatment as a timeout.
    return { root, isRepo: true, failed: true };
  }
}

/**
 * Parse `git status --porcelain -z --untracked-files=all` output into
 * "XY path" entries. `-z` NUL-terminates every record; a rename/copy record
 * (X in R/C) is immediately followed by a SECOND NUL-terminated token holding
 * the pre-rename path (`XY new\0old\0`). That second token is consumed here
 * so it is never mistaken for the start of the following record; only the
 * post-rename path is kept in the entry, matching the plain `XY path` shape
 * used for every other entry.
 */
function parsePorcelainZ(raw: string): string[] {
  const tokens = raw.split("\0");
  const entries: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    i++;
    if (!tok) continue; // trailing empty token after the final NUL (or empty output)
    const xy = tok.slice(0, 2);
    const p = tok.slice(3);
    entries.push(`${xy} ${p}`);
    if (xy.charAt(0) === "R" || xy.charAt(0) === "C") {
      i++; // skip the paired old-path token (rename/copy source)
    }
  }
  return entries;
}

/**
 * Read status for an already-resolved repo toplevel and build its
 * RepoGitState. `--untracked-files=all` is required: the default `normal`
 * mode collapses a new untracked directory into a single `?? dir/` entry.
 * `--no-optional-locks` keeps git from rewriting the index to refresh its stat
 * data, so the probe writes nothing to a checkout the access rules make
 * read-only.
 */
async function collectStatus(
  toplevel: string,
  timeoutMs: number,
  maxEntries: number,
): Promise<RepoGitState> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=all"],
      { cwd: toplevel, timeout: timeoutMs, encoding: "utf8", maxBuffer: STATUS_MAX_BUFFER },
    );
    const all = parsePorcelainZ(stdout);
    return {
      root: toplevel,
      isRepo: true,
      dirty: all.length > 0,
      failed: false,
      entries: all.slice(0, maxEntries),
      truncated: Math.max(0, all.length - maxEntries),
    };
  } catch {
    // Status call failed/timed out: fail-safe (requirement 5), regardless of
    // the specific error shape.
    return { root: toplevel, isRepo: true, dirty: true, failed: true, entries: [], truncated: 0 };
  }
}

/** Per-toplevel aggregate used to merge input roots that share a repo. */
interface ToplevelGroup {
  isRepo: boolean;
  anyFailed: boolean;
}

function finalizeGroup(
  root: string,
  group: ToplevelGroup,
  timeoutMs: number,
  maxEntries: number,
): Promise<RepoGitState> {
  if (group.anyFailed) {
    return Promise.resolve({
      root,
      isRepo: true,
      dirty: true,
      failed: true,
      entries: [],
      truncated: 0,
    });
  }
  if (!group.isRepo) {
    return Promise.resolve({
      root,
      isRepo: false,
      dirty: false,
      failed: false,
      entries: [],
      truncated: 0,
    });
  }
  return collectStatus(root, timeoutMs, maxEntries);
}

/**
 * Collect git state for each of `roots`, deduped to one entry per underlying
 * repository (by `git rev-parse --show-toplevel`) and queried in parallel.
 *
 * Fail-safe: any root whose git calls fail or time out reports
 * `dirty: true, failed: true`. A root confirmed to be outside any git repo
 * reports `isRepo: false, dirty: false, failed: false` (accepted risk — see
 * module doc comment).
 */
export async function collectGitState(
  roots: string[],
  opts?: CollectGitStateOptions,
): Promise<RepoGitState[]> {
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxEntries = opts?.maxEntries ?? DEFAULT_MAX_ENTRIES;

  const uniqueRoots = [...new Set(roots)];
  const resolutions = await Promise.all(
    uniqueRoots.map((root) => resolveToplevel(root, timeoutMs)),
  );

  // Dedupe by resolved toplevel so N input roots inside the same repo collapse
  // into a single status query (requirement 2). If any root sharing a
  // toplevel failed to resolve, the whole group is treated as failed
  // (fail-safe: a flaky sibling probe must not be masked by a successful one
  // for the same repo).
  const groups = new Map<string, ToplevelGroup>();
  for (const res of resolutions) {
    const existing = groups.get(res.root);
    if (existing) {
      existing.anyFailed ||= res.failed;
    } else {
      groups.set(res.root, { isRepo: res.isRepo, anyFailed: res.failed });
    }
  }

  return Promise.all(
    [...groups].map(([root, group]) => finalizeGroup(root, group, timeoutMs, maxEntries)),
  );
}

/**
 * Render collectGitState's result as a compact block for an LLM prompt.
 */
export function formatGitStateForPrompt(states: RepoGitState[]): string {
  if (states.length === 0) return "Git state: (no workspace roots)";
  const lines: string[] = ["Git state:"];
  for (const s of states) {
    if (s.failed) {
      lines.push(`- ${s.root}: state unknown (git call failed or timed out) — treat as dirty`);
      continue;
    }
    if (!s.isRepo) {
      // Accepted-risk pass-through (see the module doc comment): being outside
      // git must NOT itself read as a danger signal to the judging LLM — only
      // that R1 (git-based local recovery) is not in play here. The literal
      // substring "not a git repository" is kept for git-state.test.ts.
      lines.push(
        `- ${s.root}: not a git repository — R1 (local git recovery) does not apply here; ` +
          `this alone must not be treated as risky — weigh only R2 and whether the command's effect is determined`,
      );
      continue;
    }
    if (!s.dirty) {
      lines.push(`- ${s.root}: clean (no uncommitted changes)`);
      continue;
    }
    lines.push(`- ${s.root}: dirty (uncommitted changes present)`);
    for (const entry of s.entries) lines.push(`    ${entry}`);
    if (s.truncated > 0) lines.push(`    ...and ${s.truncated} more not shown`);
  }
  return lines.join("\n");
}
