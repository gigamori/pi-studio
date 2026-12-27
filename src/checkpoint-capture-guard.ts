/**
 * Checkpoint capture guard: tolerate Windows-invalid working-tree paths.
 *
 * On Windows, a working tree that contains a git-unrepresentable path (a
 * reserved device name such as `nul`, `con`, `aux`, …) makes a plain
 * `git add -A` abort with `fatal: adding files failed`, so the whole
 * checkpoint (capture in checkpoint-manager.ts, and the ephemeral diff commit
 * in checkpoint-diff.ts) is lost — the undo safety net silently disappears for
 * the rest of the session.
 *
 * The fix is `git add -A --ignore-errors`, which stages every representable
 * path and skips only the unrepresentable ones. This module decides whether that
 * partial capture is SAFE to keep, in two phases:
 *
 *   - BEFORE the `add`, `captureExpectedPaths` records the set of paths that must
 *     end up in the tree, from `git status --porcelain -z --untracked-files=all`
 *     (outcome-based; deletions and the vanished side of a rename are excluded).
 *     Taking this snapshot before the `add` — not after `write-tree` — is required
 *     by the design spec's implementation contract. `--untracked-files=all` is
 *     mandatory: the default collapses a new untracked directory into a single
 *     `?? dir/` entry while the written tree holds its files individually, which
 *     would make the directory itself look like a skipped path (false warning).
 *   - AFTER `write-tree`, `analyzeSkippedPaths` subtracts the paths actually
 *     present in the written tree (`git ls-tree`). The difference is the skipped set.
 *   - Each skipped path is classified by whether git can represent it at all,
 *     probed with `git update-index --add --cacheinfo 100644,<empty-blob>,<path>`
 *     against a throwaway index: exit 128 = unrepresentable (safe to omit),
 *     exit 0 = representable (it was dropped for some OTHER reason — a transient
 *     lock, etc. — so a checkpoint without it could silently lose real data).
 *
 * The classifier deliberately relies ONLY on the cacheinfo exit code, never on
 * `git add`'s exit code / stderr wording nor on a hand-maintained reserved-name
 * list: `git add -- NUL` / `git add -- .git` exit 0 (silent no-op) while
 * cacheinfo correctly reports 128, and add's wording differs across the
 * reserved-name family and across OSes. See the design spec
 * (_projects/pi-studio-dev/project-notes/specs/checkpoint-invalid-path-guard.md).
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** Git's canonical empty-blob SHA. It need not exist as a real object for the
 *  cacheinfo path-representability probe — only the path is validated. */
const EMPTY_BLOB = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER = 10 * 1024 * 1024; // 10 MiB — status/ls-tree can be large
/** Cap pathspec arguments per `git ls-tree` call to stay well under the OS
 *  command-line length limit when many files changed at once. */
const LS_TREE_CHUNK = 256;

/** Monotonic suffix so concurrent probes never collide on the throwaway index
 *  path within the same millisecond. */
let probeSeq = 0;

export interface SkipAnalysis {
  /** Repo-root-relative paths that `add -A --ignore-errors` could not stage
   *  (present-side working-tree changes that are absent from the written tree). */
  skipped: string[];
  /**
   * True when at least one skipped path is a representable (valid) git path.
   * Such a path was dropped for a NON-representability reason, so a checkpoint
   * built without it could silently lose real data — the caller MUST NOT create
   * the checkpoint in that case (fail-safe; spec Q1 = 案B).
   */
  hasValidSkip: boolean;
}

/** Pre-`add` snapshot of the paths that must end up in the written tree. */
export interface ExpectedSnapshot {
  /** Git top-level, so status and ls-tree paths line up (both repo-root-relative). */
  repoTop: string;
  /** Paths that should be PRESENT in the tree (deletions / vanished rename sides excluded). */
  expected: string[];
}

/**
 * Snapshot the paths that must end up in the tree. MUST be called BEFORE
 * `git add` (design spec implementation contract 2) so the comparison basis is
 * the working tree the `add` actually saw.
 *
 * `cwd` is the directory the checkpoint git calls run in. On any unexpected
 * failure this degrades to an empty snapshot, which makes the later analysis
 * report "no skips" so the normal (no-invalid-path) flow is never blocked.
 *
 * `gitConfigArgs` are `-c` options for the status call. A status call hashes a
 * tracked file whose stat data changed, which runs the file's clean filter; a
 * caller that must not run the user's filters passes the options that empty them.
 *
 * `repoTop` is the git top-level of `cwd` when the caller has just read it, in git's spelling;
 * it saves the lookup.
 */
export function captureExpectedPaths(
  cwd: string,
  gitConfigArgs: readonly string[] = [],
  repoTop: string | undefined = undefined,
): ExpectedSnapshot {
  repoTop ??= gitTopLevel(cwd);
  return { repoTop, expected: expectedPresentPaths(repoTop, gitConfigArgs) };
}

/**
 * Analyze which of the snapshotted paths `add -A --ignore-errors` skipped when
 * building `tree`, and whether any skipped path is a representable (valid) one.
 *
 * Call AFTER `write-tree`, passing the snapshot taken before the `add`.
 */
export function analyzeSkippedPaths(snapshot: ExpectedSnapshot, tree: string): SkipAnalysis {
  const { repoTop, expected } = snapshot;
  if (expected.length === 0) return { skipped: [], hasValidSkip: false };

  const present = treePresentPaths(repoTop, tree, expected);
  const skipped = expected.filter((p) => !present.has(p));
  if (skipped.length === 0) return { skipped: [], hasValidSkip: false };

  const hasValidSkip = skipped.some((p) => isRepresentableGitPath(repoTop, p));
  return { skipped, hasValidSkip };
}

/** Resolve the git top-level of `cwd`, falling back to `cwd` itself. */
function gitTopLevel(cwd: string): string {
  try {
    return (
      execFileSync("git", ["rev-parse", "--show-toplevel"], {
        cwd,
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
      }).trim() || cwd
    );
  } catch {
    return cwd;
  }
}

/**
 * Paths that should be PRESENT in the written tree, derived from the real
 * working-tree status. Deletions (and the vanished old side of a rename/copy)
 * are excluded: they are legitimately absent from the tree and must never be
 * mistaken for a skip.
 *
 * `--untracked-files=all` is required for correctness, not just detail: the
 * default (`normal`) collapses a new untracked directory into one `?? dir/`
 * entry, while `add -A` stages its files individually. Comparing the collapsed
 * `dir/` against the tree would always "miss" and report the directory as a
 * skipped path — a false "git cannot store" warning on an ordinary new folder.
 * `all` lists each file (nested included) and still honors .gitignore.
 */
function expectedPresentPaths(cwd: string, gitConfigArgs: readonly string[]): string[] {
  let raw: string;
  try {
    raw = execFileSync(
      "git",
      [...gitConfigArgs, "status", "--porcelain", "-z", "--untracked-files=all"],
      {
        cwd,
        encoding: "utf8",
        timeout: GIT_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: GIT_MAX_BUFFER,
      },
    );
  } catch {
    return [];
  }
  // porcelain -z record = `XY<space>PATH\0`; a rename/copy (X in R/C) is
  // followed by a separate NUL-terminated original-path token (`XY new\0old\0`).
  const tokens = raw.split("\0");
  const present: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (!tok) {
      i++;
      continue;
    }
    const x = tok[0];
    const y = tok[1];
    const p = tok.slice(3);
    if (x === "R" || x === "C") {
      // `tok` holds the NEW (present) path; the next token is the OLD path,
      // which is gone from the worktree and must be skipped.
      if (p && y !== "D") present.push(p);
      i += 2;
      continue;
    }
    // Exclude any deletion — an absent path is not a skip. Over-excluding is
    // safe (a present valid path is in the tree and never flagged anyway); the
    // only harmful mistake is INCLUDING an absent path, which would be probed
    // as valid and wrongly block the checkpoint.
    if (p && x !== "D" && y !== "D") present.push(p);
    i += 1;
  }
  return present;
}

/**
 * Subset of `expected` that is actually present in `tree`. Queried with
 * explicit file pathspecs (no `-r`, no whole-tree listing) so the output is
 * bounded by the number of changed files, and chunked to stay under the OS
 * command-line length limit.
 */
function treePresentPaths(cwd: string, tree: string, expected: string[]): Set<string> {
  const found = new Set<string>();
  for (let start = 0; start < expected.length; start += LS_TREE_CHUNK) {
    const chunk = expected.slice(start, start + LS_TREE_CHUNK);
    let raw: string;
    try {
      raw = execFileSync("git", ["ls-tree", "-z", "--name-only", tree, "--", ...chunk], {
        cwd,
        encoding: "utf8",
        timeout: GIT_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: GIT_MAX_BUFFER,
      });
    } catch {
      // If a chunk lookup fails, treat those paths as present (do not
      // fabricate skips) so the normal flow is never blocked by a probe error.
      for (const p of chunk) found.add(p);
      continue;
    }
    for (const p of raw.split("\0")) {
      if (p) found.add(p);
    }
  }
  return found;
}

/**
 * True when git can represent `path` in a tree (probe exits 0). A false result
 * (exit 128) means the path is unrepresentable and safe to omit from a partial
 * checkpoint. Uses a throwaway index so the real index is never touched, and
 * passes the path VERBATIM (no re-casing / normalization).
 */
function isRepresentableGitPath(cwd: string, relPath: string): boolean {
  const probeIndex = path.join(
    os.tmpdir(),
    `pi-cp-probe-${process.pid}-${Date.now()}-${probeSeq++}`,
  );
  try {
    execFileSync(
      "git",
      ["update-index", "--add", "--cacheinfo", `100644,${EMPTY_BLOB},${relPath}`],
      {
        cwd,
        env: { ...process.env, GIT_INDEX_FILE: probeIndex },
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return true;
  } catch {
    return false;
  } finally {
    try {
      fs.rmSync(probeIndex, { force: true });
    } catch {}
  }
}

/**
 * Session-scoped fail-visible warning helper with de-duplication on the skipped
 * set. `auto` checkpoints fire on every mutating tool call, so the same invalid
 * path would otherwise warn on every turn; a given skipped set warns at most once.
 */
export class SkipWarningDeduper {
  private readonly seen = new Set<string>();

  /** Returns true (and records the set) the FIRST time this exact skipped set
   *  is seen; false on repeats. */
  shouldWarn(skipped: string[]): boolean {
    const key = [...skipped].sort().join("\0");
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    return true;
  }
}
