// web-host-directory.ts — what Restricted access (Browser Access) keeps under the agent dir
// (`web-host/`): the front proof the front adds to every member request, and a record of each
// running Restricted access server. Also the workspace id a server serves, and where its audit goes.
// No vscode import: the caller passes the agent dir.
//
// The front proof is made once, by whoever comes first, and is read again by the servers when the
// file changes, so making it again (Renew Front Secret) refuses the front until the front is given
// the new value. Its value is never logged, shown, or put in an error.

import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { processAlive } from "./browser-directory.ts";
import { memberMayUse, WORKSPACE_ID_PATTERN, type MemberWorkspaces } from "./browser/restricted.ts";

/** The folder under the agent dir. */
export const WEB_HOST_FOLDER = "web-host";

/** The folder of Restricted access under `agentDir`. */
export function webHostFolderOf(agentDir: string): string {
  return path.join(agentDir, WEB_HOST_FOLDER);
}

/**
 * Where a Restricted access process writes the audit of the members' operations. Only the
 * workspace's value of this setting is read; unset, it is {@link defaultAuditDirOf}.
 */
export const AUDIT_DIR_SETTING = "pi.browserAccess.restricted.auditDir";

/** The audit directory of a workspace when its settings name none. */
export function defaultAuditDirOf(agentDir: string, workspaceId: string): string {
  return path.join(webHostFolderOf(agentDir), "audit", workspaceId);
}

/**
 * The audit directory a workspace's value of {@link AUDIT_DIR_SETTING} names, or why it cannot be
 * used. Empty or unset: the default. Otherwise an absolute path or one that starts with `~`; a
 * relative path, a UNC path, a device path (`\\?\`, `\\.\`) and, on Windows, a path without a drive
 * are refused. That it lies outside every place a member reads or writes is checked with the other
 * closed directories (shared-host-policy.ts).
 */
export function resolveAuditDir(
  value: unknown,
  agentDir: string,
  workspaceId: string,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): { dir: string } | { error: string } {
  if (value === undefined || value === null)
    return { dir: defaultAuditDirOf(agentDir, workspaceId) };
  if (typeof value !== "string") return { error: `"${AUDIT_DIR_SETTING}" must be a path.` };
  const written = value.trim();
  if (written === "") return { dir: defaultAuditDirOf(agentDir, workspaceId) };
  const p = platform === "win32" ? path.win32 : path.posix;
  const expanded =
    written === "~"
      ? home
      : written.startsWith("~/") || written.startsWith("~\\")
        ? p.join(home, written.slice(2))
        : written;
  if (/^[\\/]{2}/.test(expanded)) {
    return {
      error: `"${AUDIT_DIR_SETTING}" must be a folder of this computer, not a UNC or device path: ${written}`,
    };
  }
  const absolute = platform === "win32" ? /^[A-Za-z]:[\\/]/.test(expanded) : p.isAbsolute(expanded);
  if (!absolute) {
    return {
      error: `"${AUDIT_DIR_SETTING}" must be an absolute path or start with ~: ${written}`,
    };
  }
  return { dir: p.resolve(expanded) };
}

/** The file of the front proof. */
export function frontSecretFileOf(agentDir: string): string {
  return path.join(webHostFolderOf(agentDir), "front-secret");
}

function hostsFolderOf(agentDir: string): string {
  return path.join(webHostFolderOf(agentDir), "hosts");
}

function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

/** The front proof as the file holds it now, or undefined when there is no file, or it is empty. */
export function readFrontSecret(agentDir: string): string | undefined {
  try {
    const secret = fs.readFileSync(frontSecretFileOf(agentDir), "utf8").trim();
    return secret.length > 0 ? secret : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The front proof, made now when there is none (256 random bits, base64url). Created only when the
 * file does not exist, so windows that make it at the same time end up with one value: one that finds
 * it made by another reads that one. Readable by its owner only on POSIX; on Windows the user
 * profile's own permissions apply.
 */
export function ensureFrontSecret(agentDir: string, make: () => string = newSecret): string {
  const existing = readFrontSecret(agentDir);
  if (existing !== undefined) return existing;
  const secret = make();
  fs.mkdirSync(webHostFolderOf(agentDir), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(frontSecretFileOf(agentDir), secret, { mode: 0o600, flag: "wx" });
    return secret;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  // Another window made it first (or left an empty file, which is made again).
  const theirs = readFrontSecret(agentDir);
  if (theirs !== undefined) return theirs;
  fs.writeFileSync(frontSecretFileOf(agentDir), secret, { mode: 0o600 });
  return secret;
}

/**
 * Make the front proof again, over the old one (Renew Front Secret). The new value is written to a
 * file of its own and moved over the old, so a reader never sees half of it and sees a new file.
 */
export function renewFrontSecret(agentDir: string, make: () => string = newSecret): string {
  const secret = make();
  fs.mkdirSync(webHostFolderOf(agentDir), { recursive: true, mode: 0o700 });
  const file = frontSecretFileOf(agentDir);
  const temp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(temp, secret, { mode: 0o600, flag: "wx" });
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
  return secret;
}

/**
 * A reader of the front proof for a server, asked at every request: the file is read again only
 * when its size, time or identity changed since the last read. Undefined while there is no file, it
 * is empty, or it cannot be read: the server then refuses every member request.
 */
export function frontSecretReader(agentDir: string): () => string | undefined {
  const file = frontSecretFileOf(agentDir);
  let seen: string | undefined;
  let value: string | undefined;
  return () => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      seen = undefined;
      value = undefined;
      return undefined;
    }
    const mark = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`;
    if (mark !== seen) {
      seen = mark;
      value = readFrontSecret(agentDir);
    }
    return value;
  };
}

/**
 * The workspace id of a window's one folder: the first 20 characters of the sha256 (hex) of the
 * folder's real path, lowercased on Windows, where paths differ in case only and name one folder.
 * No secret.
 */
export function workspaceIdOf(
  folder: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const real = fs.realpathSync.native(folder);
  const key = platform === "win32" ? real.toLowerCase() : real;
  return createHash("sha256").update(key).digest("hex").slice(0, 20);
}

/** A running Restricted access server: its process, its port, its workspace and that one's name. */
export interface HostRecord {
  readonly pid: number;
  readonly port: number;
  readonly workspaceId: string;
  /** The name of the workspace; absent when it has none. */
  readonly workspace?: string;
}

/** Write the record of the server of process `record.pid` (its own file). */
export function writeHostRecord(agentDir: string, record: HostRecord): void {
  fs.mkdirSync(hostsFolderOf(agentDir), { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(hostsFolderOf(agentDir), `${record.pid}.json`),
    JSON.stringify(record),
    {
      mode: 0o600,
    },
  );
}

/** Remove the record of process `pid`; nothing to do when there is none. */
export function removeHostRecord(agentDir: string, pid: number): void {
  try {
    fs.unlinkSync(path.join(hostsFolderOf(agentDir), `${pid}.json`));
  } catch {
    // Already gone.
  }
}

/** A record as read from its file, or undefined when it is not one. */
function parseHostRecord(text: string): HostRecord | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== "object") return undefined;
  const { pid, port, workspaceId, workspace } = raw as Record<string, unknown>;
  if (!Number.isInteger(pid) || (pid as number) <= 0) return undefined;
  if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535) return undefined;
  if (typeof workspaceId !== "string" || !WORKSPACE_ID_PATTERN.test(workspaceId)) return undefined;
  return {
    pid: pid as number,
    port: port as number,
    workspaceId,
    ...(typeof workspace === "string" && workspace.length > 0 ? { workspace } : {}),
  };
}

/**
 * The Restricted access servers running now, by port. A record whose process is gone is removed;
 * one that cannot be read (being written, or not a record) is skipped and left alone.
 */
export function liveHosts(
  agentDir: string,
  isAlive: (pid: number) => boolean = processAlive,
): HostRecord[] {
  let names: string[];
  try {
    names = fs.readdirSync(hostsFolderOf(agentDir));
  } catch {
    return [];
  }
  const hosts: HostRecord[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    let text: string;
    try {
      text = fs.readFileSync(path.join(hostsFolderOf(agentDir), name), "utf8");
    } catch {
      continue;
    }
    const record = parseHostRecord(text);
    if (!record) continue;
    if (!isAlive(record.pid)) {
      removeHostRecord(agentDir, record.pid);
      continue;
    }
    hosts.push(record);
  }
  return hosts.sort((a, b) => a.port - b.port);
}

/** The servers of the workspaces a member may use: the others are left out, names included. */
export function authorizedHosts(
  hosts: readonly HostRecord[],
  workspaces: MemberWorkspaces,
): HostRecord[] {
  return hosts.filter((host) => memberMayUse(workspaces, host.workspaceId));
}
