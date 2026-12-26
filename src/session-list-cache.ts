// session-list-cache.ts — the workspace's sessions for the browser's session list, kept per file.
//
// `SessionManager.list` reads every session file of the workspace to its end on each call (about 6 ms a
// file: 455 files of 2.4 GB took 2.9 s), and the session list page asks for the list at each visit.
// Here a file is read again only when its size or modification time changed. The first list is
// `SessionManager.list` itself, which also tells which directory holds the sessions; later lists read
// that directory, and a file's info is made by `sessionInfoFromEntries`, which follows the SDK's own
// `buildSessionInfo` (src/session-list-cache.test.ts compares the two on real sessions).

import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  parseSessionEntries,
  type FileEntry,
  type SessionInfo,
} from "@earendil-works/pi-coding-agent";
import { listSessionsUnion, resolveSessionDirs } from "./session-list.ts";

interface FileStamp {
  readonly size: number;
  readonly mtimeMs: number;
}

interface CachedFile {
  readonly stamp: FileStamp;
  /** null: the file is not a session file. */
  readonly info: SessionInfo | null;
}

/** A stamp no file has: the file is read again at the next list. */
const NEVER_SAME: FileStamp = { size: -1, mtimeMs: -1 };

/**
 * A file written within this long before the first list started may have been read half way: it is
 * read again at the next list, and not taken on the word of the first.
 */
const SETTLE_MS = 2000;

const REBUILD_CONCURRENCY = 8;

/** The shape of a message that the list reads. The file is outside the program's types. */
interface MessageFields {
  readonly role?: unknown;
  readonly content?: unknown;
  readonly timestamp?: unknown;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        typeof block === "object" &&
        block !== null &&
        (block as { type?: unknown }).type === "text" &&
        typeof (block as { text?: unknown }).text === "string",
    )
    .map((block) => block.text)
    .join(" ");
}

/**
 * The info of one session file, as the SDK's `buildSessionInfo` makes it, except `allMessagesText`
 * (empty: the list does not search, and the text of every message would stay in memory). `mtime` is
 * the file's modification time, which `modified` falls back on. Null when the first entry is not a
 * session header.
 */
export function sessionInfoFromEntries(
  path: string,
  entries: readonly FileEntry[],
  mtime: Date,
): SessionInfo | null {
  let header: Extract<FileEntry, { type: "session" }> | undefined;
  let messageCount = 0;
  let firstMessage = "";
  let name: string | undefined;
  let lastActivityTime: number | undefined;

  for (const entry of entries) {
    if (!header) {
      if (entry.type !== "session") return null;
      header = entry;
      continue;
    }
    if (entry.type === "session_info") name = entry.name?.trim() || undefined;
    if (entry.type !== "message") continue;
    messageCount++;

    const message = entry.message as unknown as MessageFields;
    if (typeof message.role !== "string" || !("content" in message)) continue;
    if (message.role !== "user" && message.role !== "assistant") continue;

    const activity =
      typeof message.timestamp === "number"
        ? message.timestamp
        : new Date(entry.timestamp).getTime();
    if (!Number.isNaN(activity)) lastActivityTime = Math.max(lastActivityTime ?? 0, activity);

    const text = textOf(message.content);
    if (text && !firstMessage && message.role === "user") firstMessage = text;
  }
  if (!header) return null;

  const headerTime =
    typeof header.timestamp === "string" ? new Date(header.timestamp).getTime() : NaN;
  const modified =
    typeof lastActivityTime === "number" && lastActivityTime > 0
      ? new Date(lastActivityTime)
      : !Number.isNaN(headerTime)
        ? new Date(headerTime)
        : mtime;

  return {
    path,
    id: header.id,
    cwd: typeof header.cwd === "string" ? header.cwd : "",
    name,
    parentSessionPath: header.parentSession,
    created: new Date(header.timestamp),
    modified,
    messageCount,
    firstMessage: firstMessage || "(no messages)",
    allMessagesText: "",
  };
}

function newestFirst(sessions: SessionInfo[]): SessionInfo[] {
  return sessions.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

/** The sessions of one workspace's default session directory, each file read once while it stays as it is. */
export class SessionListCache {
  private readonly read: (path: string) => Promise<string>;
  private cwd: string | undefined;
  private dir: string | undefined;
  private files = new Map<string, CachedFile>();
  private running: Promise<SessionInfo[]> | undefined;

  constructor(read: (path: string) => Promise<string> = (path) => readFile(path, "utf8")) {
    this.read = read;
  }

  /**
   * The sessions of `cwd`, newest first, as `listSessionsUnion` lists them. A list asked for while
   * another is being made waits for that one. With an extra session directory (the settings'
   * `sessionDir`, or the environment's flat store) it is `listSessionsUnion` itself, which also
   * filters by cwd.
   */
  list(cwd: string, settingsDir: string | undefined): Promise<SessionInfo[]> {
    if (resolveSessionDirs(settingsDir).length > 0) return listSessionsUnion(cwd, settingsDir);
    if (this.running) {
      return this.cwd === cwd ? this.running : listSessionsUnion(cwd, undefined);
    }
    if (this.cwd !== cwd) {
      this.cwd = cwd;
      this.dir = undefined;
      this.files = new Map();
    }
    const running = this.refresh(cwd).finally(() => {
      this.running = undefined;
    });
    this.running = running;
    return running;
  }

  private async refresh(cwd: string): Promise<SessionInfo[]> {
    const dir = this.dir;
    if (dir === undefined) return this.first(cwd);

    let names: string[];
    try {
      names = (await readdir(dir)).filter((file) => file.endsWith(".jsonl"));
    } catch {
      return this.first(cwd);
    }
    names.sort((a, b) => b.localeCompare(a));

    const found = (
      await Promise.all(
        names.map(async (name) => {
          const path = join(dir, name);
          try {
            const { size, mtimeMs } = await stat(path);
            return { path, stamp: { size, mtimeMs } };
          } catch {
            return undefined;
          }
        }),
      )
    ).filter((file) => file !== undefined);

    const next = new Map<string, CachedFile>();
    const changed: { path: string; stamp: FileStamp }[] = [];
    for (const file of found) {
      const kept = this.files.get(file.path);
      if (
        kept &&
        kept.stamp.size === file.stamp.size &&
        kept.stamp.mtimeMs === file.stamp.mtimeMs
      ) {
        next.set(file.path, kept);
      } else {
        changed.push(file);
      }
    }
    await this.rebuild(changed, next);

    this.files = next;
    return newestFirst(
      found.flatMap((file) => {
        const info = next.get(file.path)?.info;
        return info ? [info] : [];
      }),
    );
  }

  /** Read the changed files, a few at a time. The stamp is from before the read: a write during it is seen at the next list. */
  private async rebuild(
    changed: { path: string; stamp: FileStamp }[],
    into: Map<string, CachedFile>,
  ): Promise<void> {
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < changed.length) {
        const { path, stamp } = changed[next++]!;
        try {
          const entries = parseSessionEntries(await this.read(path));
          into.set(path, {
            stamp,
            info: sessionInfoFromEntries(path, entries, new Date(stamp.mtimeMs)),
          });
        } catch {
          into.set(path, { stamp: NEVER_SAME, info: null });
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(REBUILD_CONCURRENCY, changed.length) }, worker),
    );
  }

  /** The SDK's own list, which finds the directory; every file in it is then stamped. */
  private async first(cwd: string): Promise<SessionInfo[]> {
    const began = Date.now();
    const listed = await listSessionsUnion(cwd, undefined);
    const sessions = listed.map((info) => ({ ...info, allMessagesText: "" }));
    const newest = sessions[0];
    this.dir = newest ? dirname(newest.path) : undefined;
    this.files = new Map();
    await Promise.all(
      sessions.map(async (info) => {
        try {
          const { size, mtimeMs } = await stat(info.path);
          const settled = mtimeMs < began - SETTLE_MS;
          this.files.set(info.path, { stamp: settled ? { size, mtimeMs } : NEVER_SAME, info });
        } catch {
          // The file went in between: the next list does not find it either.
        }
      }),
    );
    return sessions;
  }
}
