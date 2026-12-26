// restricted-history.ts — Restricted access: the workspace's VS Code history, read without writing it,
// and the fork of a session into the shared history.
//
// The original files are opened for reading only. pi's loader (SessionManager.open) is never
// given one: it appends a newline to a file whose last line has none, and rewrites a file of an
// older version. A session of the VS Code history is shown from a copy of the lines that were whole
// when it was read, and a fork of it branches from another copy that stays as the record of the
// fork (its header's parentSession names that copy).

import * as fs from "node:fs";
import * as path from "node:path";
import { SessionManager, type SessionInfo } from "@earendil-works/pi-coding-agent";
import { BROWSER_ACCESS_FORK_TYPE, type BrowserAccessForkRecord } from "./shared-host-policy.ts";

/** Whether members see the workspace's VS Code history; only the workspace's value is read. */
export const SHARE_VSCODE_HISTORY_SETTING = "pi.browserAccess.restricted.shareVsCodeHistory";

/** Where the copies a member views are kept: `<agentDir>/web-host/history-snapshots/<workspace id>`. */
export function historySnapshotsDirOf(agentDir: string, workspaceId: string): string {
  return path.join(agentDir, "web-host", "history-snapshots", workspaceId);
}

/** Where the copies forks of the VS Code history branched from are kept, for good. */
export function forkSnapshotsDirOf(agentDir: string, workspaceId: string): string {
  return path.join(agentDir, "web-host", "fork-snapshots", workspaceId);
}

/** The bytes of `data` up to and with its last newline: the lines that were whole when read. */
export function completeLines(data: Buffer): Buffer {
  const end = data.lastIndexOf(0x0a);
  return end < 0 ? Buffer.alloc(0) : data.subarray(0, end + 1);
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const r = path.resolve(p);
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

/**
 * The sessions of the VS Code history whose header names `cwd`, newest first, one per session id.
 * pi's list reads each file through a read stream and writes none; a directory given to it is not
 * created. A directory that is not there is skipped.
 */
export async function listVsCodeHistory(
  dirs: readonly string[],
  cwd: string,
): Promise<SessionInfo[]> {
  const found: SessionInfo[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const session of await SessionManager.list(cwd, dir)) {
      if (!session.cwd || !samePath(session.cwd, cwd) || seen.has(session.id)) continue;
      seen.add(session.id);
      found.push(session);
    }
  }
  return found.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

/** Whether the first line of `lines` is a session header. */
function startsWithHeader(lines: Buffer): boolean {
  const first = lines
    .subarray(0, lines.indexOf(0x0a))
    .toString("utf8")
    .replace(/^\uFEFF/, "");
  try {
    const header = JSON.parse(first) as { type?: unknown; id?: unknown };
    return header.type === "session" && typeof header.id === "string";
  } catch {
    return false;
  }
}

/**
 * Copy the whole lines of `original` (opened for reading only) to `target`, replacing what was
 * there. False, and nothing written, when they do not start with a session header.
 */
export function writeHistorySnapshot(original: string, target: string): boolean {
  const lines = completeLines(fs.readFileSync(original, { flag: "r" }));
  if (!startsWithHeader(lines)) return false;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, lines);
  fs.renameSync(temporary, target);
  return true;
}

/** What a fork is made from: a session file and the entry it branches at. */
export interface ForkSource {
  /** The source file: a file of the shared history, or a copy of the VS Code history. */
  readonly file: string;
  /** The user message the fork leaves out: the fork branches at its parent. */
  readonly entryId: string;
  readonly sessionsDir: string;
  /** The workspace folder: the forked session's header names it. */
  readonly cwd: string;
  readonly sourceSessionId: string;
  readonly sourceKind: BrowserAccessForkRecord["sourceKind"];
}

/**
 * Make the session manager of a fork: the path from the root to the parent of `entryId` (a user
 * message of the saved file) goes into a new session of the shared history, whose header names the
 * source file as its parent and the workspace folder as its cwd, followed by the fork record
 * (`browser-access-fork`). The source file is read with pi's loader, so it must be a file of the
 * shared history or a copy. Throws when the entry is not a user message of the saved file.
 */
export function forkSessionManager(source: ForkSource): {
  manager: SessionManager;
  record: BrowserAccessForkRecord;
} {
  const opened = SessionManager.open(source.file, source.sessionsDir, source.cwd);
  const selected = opened.getEntry(source.entryId) as
    | { type?: string; parentId?: string | null; message?: { role?: string } }
    | undefined;
  if (!selected || selected.type !== "message" || selected.message?.role !== "user") {
    throw new Error("The message to fork from is not saved in the session.");
  }
  const leafId = selected.parentId ?? null;
  let manager: SessionManager;
  if (leafId === null) {
    manager = SessionManager.create(source.cwd, source.sessionsDir);
    manager.newSession({ parentSession: path.resolve(source.file) });
  } else {
    // After the branch the manager is the new session's (the source file is left as it was).
    if (!opened.createBranchedSession(leafId)) throw new Error("The fork could not be made.");
    manager = opened;
  }
  const record: BrowserAccessForkRecord = {
    sourceSessionId: source.sourceSessionId,
    sourceEntryId: leafId,
    sourceKind: source.sourceKind,
  };
  manager.appendCustomEntry(BROWSER_ACCESS_FORK_TYPE, record);
  return { manager, record };
}
