/**
 * One `git rev-parse` that answers what a checkpoint needs to know about the repository of a
 * directory: whether it is a repository, whether HEAD resolves, and the work tree root, the git
 * common directory, the HEAD commit and the branch name. It replaces six launches with one.
 *
 * The runner and the classifier are separate so the classification can be tested without git.
 */

import { execFileSync } from "node:child_process";

/** What the probe read from the repository, in git's spelling. */
export interface RepoFacts {
  /** `--show-toplevel`: the work tree root. */
  top: string;
  /** `--path-format=absolute --git-common-dir`. */
  commonDir: string;
  /** `HEAD` as a commit id. */
  head: string;
  /** `--abbrev-ref HEAD`: the branch name, or `HEAD` when detached. */
  branch: string;
}

/** What the probe command printed and how it ended; the runner never throws. */
export interface RepoProbeOutput {
  /** The exit status, or null when the process did not exit by itself (timeout, signal, no spawn). */
  status: number | null;
  stdout: string;
  /** The Node error code when the process could not be run or was stopped, such as `ENOENT`. */
  code?: string;
}

/**
 * - `ready`: a repository whose HEAD resolves; `facts` holds what the probe read.
 * - `notRepo`: git set up no repository in the directory.
 * - `repoHeadUnknown`: a repository was found but the probe does not show a HEAD commit (no
 *   commit yet, or the directory is inside the git directory); the caller asks the old question.
 * - `unknown`: the probe did not run to a verdict (timeout, git missing, an unexpected exit); the
 *   caller asks the old questions.
 */
export type RepoProbeResult =
  | { kind: "ready"; facts: RepoFacts }
  | { kind: "notRepo" }
  | { kind: "repoHeadUnknown" }
  | { kind: "unknown" };

/**
 * `--git-dir` comes first: git sets the repository up before it prints anything, so a directory
 * that is no repository dies with no output. `HEAD` comes before `--abbrev-ref HEAD` because
 * `--abbrev-ref` applies to every argument after it.
 */
const PROBE_ARGS = [
  "rev-parse",
  "--git-dir",
  "--show-toplevel",
  "--path-format=absolute",
  "--git-common-dir",
  "HEAD",
  "--abbrev-ref",
  "HEAD",
];

const COMMIT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** Runs the probe in `cwd`. */
export function runRepoProbe(cwd: string): RepoProbeOutput {
  try {
    const stdout = execFileSync("git", PROBE_ARGS, {
      cwd,
      encoding: "utf8",
      timeout: 3000,
      stdio: "pipe",
    });
    return { status: 0, stdout };
  } catch (e) {
    const err = e as { status?: unknown; stdout?: unknown; code?: unknown };
    return {
      status: typeof err.status === "number" ? err.status : null,
      stdout: typeof err.stdout === "string" ? err.stdout : "",
      code: typeof err.code === "string" ? err.code : undefined,
    };
  }
}

/** Reads the verdict out of what the probe printed. Pure. */
export function classifyRepoProbe(out: RepoProbeOutput): RepoProbeResult {
  if (out.status === null) return { kind: "unknown" };
  if (out.stdout.trim() === "") {
    return out.status === 128 ? { kind: "notRepo" } : { kind: "unknown" };
  }
  const lines = out.stdout.split(/\r?\n/).map((l) => l.trim());
  if (lines[lines.length - 1] === "") lines.pop();
  if (
    out.status === 0 &&
    lines.length === 5 &&
    lines.every((l) => l !== "") &&
    COMMIT_ID.test(lines[3]!)
  ) {
    return {
      kind: "ready",
      facts: { top: lines[1]!, commonDir: lines[2]!, head: lines[3]!, branch: lines[4]! },
    };
  }
  return { kind: "repoHeadUnknown" };
}
