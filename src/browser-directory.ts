// browser-directory.ts — what the extension windows' chat servers share (Browser Access, Power
// access): the access key, and a record of each window that serves Power access. Both are files
// under the agent dir (`open-in-browser/`), so every VS Code and VSCodium window of this user reads
// the same ones. No vscode import: the caller passes the agent dir.
//
// The access key is made once, by whichever window comes first, and read again at every request,
// so making it again shuts every device out of every window at once. Each window writes its own record
// (`windows/<pid>.json`), so two windows never write the same file; a record whose process is gone
// is removed when the list is read. A record holds no secret.

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

/** The folder under the agent dir. */
export const DIRECTORY_FOLDER = "open-in-browser";

/** A window that serves Power access: its extension host's pid, its server's port and run id. */
export interface WindowRecord {
  readonly pid: number;
  readonly port: number;
  /** Made each time the server starts: tells this run of the server from one on a reused port. */
  readonly runId: string;
  /** The name of the VS Code window; absent when it has none. */
  readonly workspace?: string;
  /** The name of the editor (VS Code, VSCodium); absent when it is not known. */
  readonly editor?: string;
}

function folderOf(agentDir: string): string {
  return path.join(agentDir, DIRECTORY_FOLDER);
}

function keyFileOf(agentDir: string): string {
  return path.join(folderOf(agentDir), "access-key");
}

function windowsFolderOf(agentDir: string): string {
  return path.join(folderOf(agentDir), "windows");
}

function newKey(): string {
  return randomBytes(32).toString("base64url");
}

function readKeyFile(file: string): string | undefined {
  try {
    const key = fs.readFileSync(file, "utf8").trim();
    return key.length > 0 ? key : undefined;
  } catch {
    return undefined;
  }
}

/** The access key as the file holds it now, or undefined when there is no file or it is empty. */
export function readAccessKey(agentDir: string): string | undefined {
  return readKeyFile(keyFileOf(agentDir));
}

/**
 * The access key, made now when there is none. Windows that start at the same time must end up
 * with one key: the file is created only when it does not exist, and a window
 * that finds it made by another in the meantime reads that one instead of its own. Readable by its
 * owner only on POSIX; on Windows the user profile's own permissions apply.
 */
export function ensureAccessKey(agentDir: string, make: () => string = newKey): string {
  const existing = readAccessKey(agentDir);
  if (existing !== undefined) return existing;
  const key = make();
  fs.mkdirSync(folderOf(agentDir), { recursive: true });
  try {
    fs.writeFileSync(keyFileOf(agentDir), key, { mode: 0o600, flag: "wx" });
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  // Another window made it first (or left an empty file, which is made again).
  const theirs = readAccessKey(agentDir);
  if (theirs !== undefined) return theirs;
  fs.writeFileSync(keyFileOf(agentDir), key, { mode: 0o600 });
  return key;
}

/**
 * Make the access key again, over the old one (Reset Power Access): every entry URL and device
 * credential made with the old key stops working.
 */
export function makeAccessKeyAgain(agentDir: string): string {
  const key = newKey();
  fs.mkdirSync(folderOf(agentDir), { recursive: true });
  fs.writeFileSync(keyFileOf(agentDir), key, { mode: 0o600 });
  return key;
}

/** Write this window's record (its own file). */
export function writeWindowRecord(agentDir: string, record: WindowRecord): void {
  fs.mkdirSync(windowsFolderOf(agentDir), { recursive: true });
  fs.writeFileSync(
    path.join(windowsFolderOf(agentDir), `${record.pid}.json`),
    JSON.stringify(record),
    { mode: 0o600 },
  );
}

/** Remove the record of the window with `pid`; nothing to do when there is none. */
export function removeWindowRecord(agentDir: string, pid: number): void {
  try {
    fs.unlinkSync(path.join(windowsFolderOf(agentDir), `${pid}.json`));
  } catch {
    // Already gone.
  }
}

/** Whether a process with `pid` exists. EPERM: it exists, but this user may not signal it. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** A record as read from its file, or undefined when it is not one. */
function parseRecord(text: string): WindowRecord | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== "object") return undefined;
  const { pid, port, runId, workspace, editor } = raw as Record<string, unknown>;
  if (!Number.isInteger(pid) || (pid as number) <= 0) return undefined;
  if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535) return undefined;
  // A record of an earlier version has a start key and no run id: its server takes no device.
  if (typeof runId !== "string" || !RUN_ID_PATTERN.test(runId)) return undefined;
  return {
    pid: pid as number,
    port: port as number,
    runId,
    ...(typeof workspace === "string" && workspace.length > 0 ? { workspace } : {}),
    ...(typeof editor === "string" && editor.length > 0 ? { editor } : {}),
  };
}

/**
 * The windows that serve Power access now, by port. A record whose process is gone is removed; one
 * that cannot be read (being written, or not a record) is skipped and left alone.
 */
export function liveWindows(
  agentDir: string,
  isAlive: (pid: number) => boolean = processAlive,
): WindowRecord[] {
  let names: string[];
  try {
    names = fs.readdirSync(windowsFolderOf(agentDir));
  } catch {
    return [];
  }
  const windows: WindowRecord[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(windowsFolderOf(agentDir), name);
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const record = parseRecord(text);
    if (!record) continue;
    if (!isAlive(record.pid)) {
      removeWindowRecord(agentDir, record.pid);
      continue;
    }
    windows.push(record);
  }
  return windows.sort((a, b) => a.port - b.port);
}
