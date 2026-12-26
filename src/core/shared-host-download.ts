import { lstatSync, statSync } from "node:fs";
import * as path from "node:path";
import { accessAllows, resolveAccess, type AccessDecision } from "../extensions/access-rules.ts";
import { sharedLinkedReadProblem } from "../extensions/shell-review.ts";
import {
  expandToolPath,
  isPathAllowed,
  type SharedSessionReadPolicy,
} from "../extensions/workspace-sandbox.ts";
import { resolveReadPath } from "../extensions/tool-path.ts";
import { defaultWorktreeFsIo, type WorktreeFsIo } from "../extensions/worktree-binding-core.ts";

// Leaf of Restricted access downloads: which file a member's download request names, and whether
// the session it asks through may give it. The read checks are the file tools' own (the read
// roots, the access rules, and where a link really lands), applied to a policy the host reads with
// `sharedSessionReadPolicy`; a download adds that the path is a regular file with one hard link.

/** Why a session's read policy refuses a path, as the `read` tool would. */
export type SharedReadRefusal =
  /** Outside every read root. */
  | "outside-read-roots"
  /** No access by the host's own rules: a closed directory, another session's scratch, `.pi/mcp.json`. */
  | "closed"
  /** No access by the owner's access rules, or the rules could not be checked. */
  | "access-rules"
  /** A link takes the path to a place the two checks above refuse, or where it lies cannot be told. */
  | "linked";

/** Why a download is refused. */
export type SharedDownloadRefusal =
  | SharedReadRefusal
  /** Nothing is there. */
  | "not-found"
  /** It is not a regular file (a directory, a device). */
  | "not-a-file"
  /** The file has more than one hard link: its other names may lie where the session cannot read. */
  | "hard-link";

export type SharedDownloadDecision =
  | {
      readonly ok: true;
      /** The absolute path to stream. */
      readonly path: string;
      readonly size: number;
      /** The file's identity when it was judged, to compare with the opened file. */
      readonly dev: number;
      readonly ino: number;
    }
  | {
      readonly ok: false;
      /** The absolute path that was judged. */
      readonly path: string;
      readonly reason: SharedDownloadRefusal;
    };

function exists(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * The absolute path a download request names: the file the `read` tool opens for it, the first
 * spelling that names an entry (`resolveReadPath`: `~`, `file://`, on win32 the shell drive
 * forms, and the Unicode-space and other variants the tool tries). An absolute path is taken
 * from itself, a relative one from the session's working directory, else from its own scratch
 * directory, whichever names an entry first (the working directory's, as written, when neither
 * does).
 */
export function sharedDownloadTarget(requested: string, policy: SharedSessionReadPolicy): string {
  const fromCwd = resolveReadPath(requested, policy.cwd);
  if (path.isAbsolute(expandToolPath(requested)) || exists(fromCwd)) return fromCwd;
  const fromScratch = resolveReadPath(requested, policy.scratch);
  return exists(fromScratch) ? fromScratch : fromCwd;
}

function accessRefusal(
  decision: AccessDecision,
  policy: SharedSessionReadPolicy,
): "closed" | "access-rules" {
  const source = decision.source;
  if (!("root" in source)) return "access-rules";
  return policy.accessRoots.slice(policy.ownerRootCount).some((root) => root.root === source.root)
    ? "closed"
    : "access-rules";
}

/**
 * Whether the `read` tool of the session the policy is for would be refused `target` (absolute),
 * and why: outside the read roots (`isPathAllowed`), no read access under the access rules
 * (`resolveAccess`), or, through a link, where it really lies failing those
 * (`sharedLinkedReadProblem`). Undefined when it would be allowed. A hard link is not seen.
 */
export function sharedReadRefusal(
  target: string,
  policy: SharedSessionReadPolicy,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): SharedReadRefusal | undefined {
  if (!isPathAllowed(target, policy.cwd, [...policy.readRoots])) return "outside-read-roots";
  let decision: AccessDecision;
  try {
    decision = resolveAccess(target, policy.accessRoots, io);
  } catch {
    return "access-rules";
  }
  if (!accessAllows(decision.access, "read")) return accessRefusal(decision, policy);
  if (sharedLinkedReadProblem(target, policy.readRoots, policy.accessRoots, io) !== undefined) {
    return "linked";
  }
  return undefined;
}

/**
 * Whether a member may download `requested` through the session the policy is for. The path
 * (`sharedDownloadTarget`) must pass the session's `read` checks (`sharedReadRefusal`), exist, be
 * a regular file once links are followed, and have one hard link. The checks of the policy come
 * before the file's own, so a refused place does not tell whether something is there.
 */
export function sharedDownloadDecision(
  requested: string,
  policy: SharedSessionReadPolicy,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): SharedDownloadDecision {
  const target = sharedDownloadTarget(requested, policy);
  const refused = sharedReadRefusal(target, policy, io);
  if (refused !== undefined) return { ok: false, path: target, reason: refused };
  let stat;
  try {
    stat = statSync(target);
  } catch {
    return { ok: false, path: target, reason: "not-found" };
  }
  if (!stat.isFile()) return { ok: false, path: target, reason: "not-a-file" };
  if (stat.nlink > 1) return { ok: false, path: target, reason: "hard-link" };
  return { ok: true, path: target, size: stat.size, dev: stat.dev, ino: stat.ino };
}
