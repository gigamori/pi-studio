import { CONFIG_DIR_NAME, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * These are host policy, not VS Code settings a shared session may override. MCP and the
 * user-defined tools are not here: they follow the owner's user settings.
 */
export const SHARED_HOST_CONFIG: Readonly<Record<string, unknown>> = Object.freeze({
  "pi.workspaceSandbox.enabled": true,
  "pi.workspaceSandbox.shellReview": true,
  "pi.protectedPaths.enabled": true,
  "pi.projectTrust.requireExplicitTrust": true,
  "pi.shellGuard.nonGitBash": "block",
  "pi.codemode.enabled": false,
  "pi.gitCheckpoint.enabled": false,
  "pi.taskflow.kanban.enabled": false,
  "pi.claudeAgentSdk.webTools": "confirm",
});

export interface SharedHostPolicyOptions {
  /** Workspace folders: relative writable paths resolve from each; `.git`/`.pi`/`.vscode` overlap check. */
  readonly workspaceFolders: readonly string[];
  /** `pi.browserAccess.restricted.scratchDir` as set; "" or undefined: `<root>/scratch`. `~` allowed. */
  readonly scratchRoot?: string;
  /** `pi.browserAccess.restricted.writablePaths` as set (relative, absolute, or `~`). */
  readonly writablePaths?: readonly string[];
  /** Directories no member path may reach (sharedClosedDirectories()). */
  readonly closedDirectories?: readonly string[];
  /**
   * Drop pi's settings writes instead of keeping them in this process (Restricted access): what one
   * member's session writes reaches no other session. Unset: kept in memory for every session.
   */
  readonly discardSettingsWrites?: boolean;
}

export interface SharedHostPolicy {
  readonly dataDir: string;
  readonly sessionsDir: string;
  readonly taskflowStateDir: string;
  /** The real directory every session's scratch directory lies in. Unset: `<dataDir>/scratch`. */
  readonly scratchRoot?: string;
  /** Places a session may write besides its own scratch, real paths when they exist. */
  readonly writablePlaces?: readonly string[];
  /** Directories no member path may reach, as given. */
  readonly closedDirectories?: readonly string[];
  /** The workspace folders the policy was made for. */
  readonly workspaceFolders?: readonly string[];
  scratchDir(sessionId: string): string;
  ownsSessionPath(file: string): boolean;
  createSettings(cwd: string, agentDir: string, projectTrusted: boolean): SettingsManager;
}

/** A session's write places for `sharedWriteAllowed`: its own scratch first, then the writable places. */
export function sharedWritePlaces(policy: SharedHostPolicy, sessionId: string): string[] {
  return [policy.scratchDir(sessionId), ...(policy.writablePlaces ?? [])];
}

/** The directories a shared session may never reach, for `SharedHostPolicyOptions.closedDirectories`. */
export function sharedClosedDirectories(input: {
  agentDir: string;
  caddyDir: string;
  sharedDataDir: string;
  sessionDirs: readonly string[];
  /** Further directories, such as the audit directory. */
  extra?: readonly string[];
}): string[] {
  const dirs = [
    join(input.agentDir, "open-in-browser"),
    // Restricted access: the front proof, the records of the servers.
    join(input.agentDir, "web-host"),
    input.caddyDir,
    join(input.sharedDataDir, "sessions"),
    join(input.sharedDataDir, "taskflow-state"),
    ...input.sessionDirs,
    ...(input.extra ?? []),
  ];
  const seen = new Set<string>();
  return dirs
    .map((dir) => resolve(dir))
    .filter((dir) => {
      const key = comparablePath(dir);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** `~` and `~/...` name the home directory; any other spelling is returned unchanged. */
function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}

/**
 * The real path of the nearest existing ancestor, with the rest appended; win32 compares case-blind.
 * `strict` throws when a path cannot be resolved for another reason than its absence.
 */
function comparablePath(path: string, strict = false): string {
  let head = resolve(path);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = join(realpathSync(head), ...tail);
      return process.platform === "win32" ? real.toLowerCase() : real;
    } catch (error) {
      if (strict && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(head);
      if (parent === head) break;
      tail.unshift(basename(head));
      head = parent;
    }
  }
  const plain = resolve(path);
  return process.platform === "win32" ? plain.toLowerCase() : plain;
}

/**
 * Why Restricted access does not start for `folder`: it is the agent directory or lies inside it
 * (compared by real path, case-blind on win32), where members can read nothing. Undefined when it
 * lies elsewhere; a path that cannot be resolved is refused too.
 */
export function sharedAgentDirFolderProblem(folder: string, agentDir: string): string | undefined {
  let inside: boolean;
  try {
    const dir = comparablePath(agentDir, true);
    const target = comparablePath(folder, true);
    inside = dir === target || isBelow(dir, target);
  } catch (error) {
    return `Whether the folder ${folder} lies in the agent directory ${agentDir} cannot be told (${(error as NodeJS.ErrnoException).code ?? "error"}), so Restricted access does not start.`;
  }
  if (!inside) return undefined;
  return `The folder ${folder} is the agent directory ${agentDir} or lies inside it, where members can read nothing, so Restricted access does not start; open a folder outside the agent directory.`;
}

/** Either path contains the other (or they are the same), compared by real path. */
export function sharedPathsOverlap(a: string, b: string): boolean {
  const x = comparablePath(a);
  const y = comparablePath(b);
  return x === y || isBelow(x, y) || isBelow(y, x);
}

/** Writable paths as places: relative ones from each workspace folder, `~` from the home directory. */
export function resolveSharedWritablePaths(
  writablePaths: readonly string[],
  workspaceFolders: readonly string[],
): string[] {
  const places: string[] = [];
  for (const written of writablePaths) {
    const trimmed = written.trim();
    if (trimmed === "") continue;
    const expanded = expandHome(trimmed);
    if (isAbsolute(expanded)) places.push(resolve(expanded));
    else for (const folder of workspaceFolders) places.push(resolve(folder, expanded));
  }
  return places;
}

/** An `allowedPaths` entry withheld from a shared session because a closed directory overlaps it. */
export interface SharedWithheldPath {
  /** The entry as resolved. */
  readonly allowedPath: string;
  /** The closed directory it contains or lies in. */
  readonly closedDirectory: string;
}

/**
 * Subtract the closed directories from the owner's `allowedPaths`: an entry inside a closed
 * directory is dropped; an entry that contains one is kept (the closed directory stays `none`
 * through the host's access rules). Each overlap is listed in `withheld` for the owner's warning.
 */
export function subtractClosedDirectories(
  allowedPaths: readonly string[],
  closedDirectories: readonly string[],
): { kept: string[]; withheld: SharedWithheldPath[] } {
  const kept: string[] = [];
  const withheld: SharedWithheldPath[] = [];
  for (const entry of allowedPaths) {
    let inside = false;
    for (const dir of closedDirectories) {
      if (!sharedPathsOverlap(entry, dir)) continue;
      withheld.push({ allowedPath: entry, closedDirectory: dir });
      const e = comparablePath(entry);
      const d = comparablePath(dir);
      if (e === d || isBelow(d, e)) inside = true;
    }
    if (!inside) kept.push(entry);
  }
  return { kept, withheld };
}

/** The scratch directory of a session id without creating it; undefined for an invalid id. */
export function sharedScratchPath(policy: SharedHostPolicy, sessionId: string): string | undefined {
  if (!SESSION_ID.test(sessionId)) return undefined;
  return join(policy.scratchRoot ?? join(policy.dataDir, "scratch"), sessionId);
}

/** The sessions a shared session is related to, found from host-written session records. */
export interface SharedSessionLineage {
  /** Parent, grandparent, ... session ids, nearest first. */
  readonly ancestors: string[];
  /** Child and grandchild session ids. */
  readonly descendants: string[];
  /** Child and grandchild session files (one file each, read only). */
  readonly childSessionFiles: string[];
}

const LINEAGE_CUSTOM_TYPE = "session-lineage";
const LINEAGE_DEPTH = 8;
const SESSION_ID = /^[a-zA-Z0-9_-]+$/;

/** The custom entry Restricted access writes first in a forked session. */
export const BROWSER_ACCESS_FORK_TYPE = "browser-access-fork";

/** How many forks up the scratch of a forked session's ancestors is followed. */
export const FORK_ANCESTRY_DEPTH = 16;

/** What a `browser-access-fork` entry records: where the session was forked from. */
export interface BrowserAccessForkRecord {
  /** The session it was forked from. */
  readonly sourceSessionId: string;
  /** The entry of that session the fork branched at; null when it started before any entry. */
  readonly sourceEntryId: string | null;
  /** The shared history, or a copy of the VS Code history. */
  readonly sourceKind: "shared" | "vscode";
}

/**
 * The fork record of a session: the last `browser-access-fork` entry of its entries. A fork copies
 * the path it branched from, with the records of the forks before it, and writes its own after
 * them, so the last one is the session's own. Undefined when there is none or it is malformed.
 */
export function browserAccessForkRecord(
  entries: readonly unknown[],
): BrowserAccessForkRecord | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i] as { type?: unknown; customType?: unknown; data?: unknown } | undefined;
    if (e?.type !== "custom" || e.customType !== BROWSER_ACCESS_FORK_TYPE) continue;
    const data = e.data as Partial<Record<keyof BrowserAccessForkRecord, unknown>> | undefined;
    if (
      typeof data?.sourceSessionId !== "string" ||
      (data.sourceEntryId !== null && typeof data.sourceEntryId !== "string") ||
      (data.sourceKind !== "shared" && data.sourceKind !== "vscode")
    ) {
      return undefined;
    }
    return {
      sourceSessionId: data.sourceSessionId,
      sourceEntryId: data.sourceEntryId,
      sourceKind: data.sourceKind,
    };
  }
  return undefined;
}

/** The file of session `sessionId` in the shared sessions directory (`<time>_<id>.jsonl`). */
function sharedSessionFileOf(policy: SharedHostPolicy, sessionId: string): string | undefined {
  let names: string[];
  try {
    names = readdirSync(policy.sessionsDir);
  } catch {
    return undefined;
  }
  const name = names.find((n) => n.endsWith(`_${sessionId}.jsonl`));
  if (name === undefined) return undefined;
  const file = join(policy.sessionsDir, name);
  return policy.ownsSessionPath(file) ? file : undefined;
}

/**
 * The sessions a session was forked from, nearest first, for `sharedSessionLineage`'s
 * `forkParents`: its own fork record names its source, the source's file in the shared history
 * names the next, and so on, up to FORK_ANCESTRY_DEPTH. A fork of the VS Code history ends the
 * chain (that history has no scratch), as do a session seen twice and a source with no file.
 */
export function sharedForkParents(policy: SharedHostPolicy, entries: readonly unknown[]): string[] {
  const parents: string[] = [];
  let record = browserAccessForkRecord(entries);
  while (record && parents.length < FORK_ANCESTRY_DEPTH) {
    const id = record.sourceSessionId;
    if (record.sourceKind !== "shared" || !SESSION_ID.test(id) || parents.includes(id)) break;
    parents.push(id);
    const file = sharedSessionFileOf(policy, id);
    if (file === undefined) break;
    record = browserAccessForkRecord(readEntries(file));
  }
  return parents;
}

function readEntries(file: string): unknown[] {
  try {
    return readFileSync(file, "utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "")
      .map((line) => {
        try {
          return JSON.parse(line) as unknown;
        } catch {
          return undefined;
        }
      });
  } catch {
    return [];
  }
}

function lineageParent(entries: readonly unknown[]): { id?: string; path?: string } | undefined {
  for (const entry of entries) {
    const e = entry as { type?: unknown; customType?: unknown; data?: unknown } | undefined;
    if (e?.type !== "custom" || e.customType !== LINEAGE_CUSTOM_TYPE) continue;
    const data = e.data as { parentSessionId?: unknown; parentSessionPath?: unknown } | undefined;
    return {
      id: typeof data?.parentSessionId === "string" ? data.parentSessionId : undefined,
      path: typeof data?.parentSessionPath === "string" ? data.parentSessionPath : undefined,
    };
  }
  return undefined;
}

/** Every `{ childSessionId, childSessionPath }` pair anywhere in the entries (subagent and skill-fork results). */
function childRecords(entries: readonly unknown[]): { id: string; path: string }[] {
  const found: { id: string; path: string }[] = [];
  const visit = (value: unknown, depth: number): void => {
    if (depth > 12 || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const record = value as Record<string, unknown>;
    if (typeof record.childSessionId === "string" && typeof record.childSessionPath === "string") {
      found.push({ id: record.childSessionId, path: record.childSessionPath });
    }
    for (const item of Object.values(record)) visit(item, depth + 1);
  };
  for (const entry of entries) visit(entry, 0);
  return found;
}

/**
 * Follow the child-session lineage of a shared session: up through each session's
 * `session-lineage` entry, down through the child records in its results (children and
 * grandchildren). Only session files inside the shared sessions directory are opened, and only
 * valid session ids are returned. `forkParents` names the sessions this one was forked from,
 * nearest first; they count as ancestors.
 */
export function sharedSessionLineage(
  policy: SharedHostPolicy,
  entries: readonly unknown[],
  forkParents: readonly string[] = [],
): SharedSessionLineage {
  const hostFile = (file: string): boolean => {
    if (!basename(file).endsWith(".jsonl")) return false;
    const resolved = resolve(file);
    if (!isBelow(policy.sessionsDir, resolved)) return false;
    try {
      return lstatSync(resolved).isFile() && isBelow(policy.sessionsDir, realpathSync(resolved));
    } catch {
      return false;
    }
  };
  const ancestors: string[] = forkParents.filter((id) => SESSION_ID.test(id));
  let current: readonly unknown[] = entries;
  for (let depth = 0; depth < LINEAGE_DEPTH; depth++) {
    const parent = lineageParent(current);
    if (!parent) break;
    if (parent.id && SESSION_ID.test(parent.id) && !ancestors.includes(parent.id)) {
      ancestors.push(parent.id);
    }
    if (!parent.path || !hostFile(parent.path)) break;
    current = readEntries(parent.path);
  }
  const descendants: string[] = [];
  const childSessionFiles: string[] = [];
  const addChildren = (from: readonly unknown[], level: number): void => {
    for (const child of childRecords(from)) {
      if (!SESSION_ID.test(child.id) || !hostFile(child.path)) continue;
      const file = resolve(child.path);
      if (childSessionFiles.includes(file)) continue;
      childSessionFiles.push(file);
      if (!descendants.includes(child.id)) descendants.push(child.id);
      if (level < 2) addChildren(readEntries(file), level + 1);
    }
  };
  addChildren(entries, 1);
  return { ancestors, descendants, childSessionFiles };
}

function realIfPresent(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function privateDirectory(path: string): string {
  mkdirSync(path, { recursive: true });
  if (!lstatSync(path).isDirectory()) throw new Error(`Not a shared-host directory: ${path}`);
  return realpathSync(path);
}

function readSettings(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Refuse a layout where a member could change host policy or reach a closed directory: a writable
 * place that overlaps (either contains the other) a closed directory, a workspace `.git`, `.pi` or
 * `.vscode`, or the scratch root; or a workspace folder or the scratch root that overlaps a closed
 * directory. Paths are compared by real path, case-blind on win32.
 */
function layoutProblem(
  scratchRoot: string,
  places: readonly string[],
  workspaceFolders: readonly string[],
  closed: readonly string[],
): string | undefined {
  for (const place of places) {
    for (const dir of closed) {
      if (sharedPathsOverlap(place, dir)) {
        return `The writable path ${place} overlaps the closed directory ${dir}.`;
      }
    }
    for (const folder of workspaceFolders) {
      for (const name of [".git", CONFIG_DIR_NAME, ".vscode"]) {
        const dir = join(folder, name);
        if (sharedPathsOverlap(place, dir)) {
          return `The writable path ${place} overlaps the workspace directory ${dir}.`;
        }
      }
    }
    if (sharedPathsOverlap(place, scratchRoot)) {
      return `The writable path ${place} overlaps the scratch root ${scratchRoot}.`;
    }
  }
  for (const dir of closed) {
    if (sharedPathsOverlap(scratchRoot, dir)) {
      return `The scratch root ${scratchRoot} overlaps the closed directory ${dir}.`;
    }
    for (const folder of workspaceFolders) {
      if (sharedPathsOverlap(folder, dir)) {
        return `The workspace folder ${folder} overlaps the closed directory ${dir}.`;
      }
    }
  }
  return undefined;
}

/**
 * Owner settings are read without file locks; modified JSON lives only in this process. Throws when
 * the layout is refused (`layoutProblem`) or the scratch root is a relative path.
 */
export function createSharedHostPolicy(
  root: string,
  options: SharedHostPolicyOptions = { workspaceFolders: [] },
): SharedHostPolicy {
  const workspaceFolders = options.workspaceFolders.map((folder) => resolve(folder));
  const closedDirectories = (options.closedDirectories ?? []).map((dir) => resolve(dir));
  const configuredScratch = expandHome(options.scratchRoot?.trim() ?? "");
  if (configuredScratch !== "" && !isAbsolute(configuredScratch)) {
    throw new Error(
      `The scratch root must be an absolute path or start with ~: ${configuredScratch}`,
    );
  }
  const dataDir = privateDirectory(resolve(root));
  const scratchRootPath =
    configuredScratch === "" ? join(dataDir, "scratch") : resolve(configuredScratch);
  const places = resolveSharedWritablePaths(options.writablePaths ?? [], workspaceFolders);
  const problem = layoutProblem(scratchRootPath, places, workspaceFolders, closedDirectories);
  if (problem) throw new Error(problem);
  const sessionsDir = privateDirectory(join(dataDir, "sessions"));
  const taskflowStateDir = privateDirectory(join(dataDir, "taskflow-state"));
  const scratch = privateDirectory(scratchRootPath);
  const writablePlaces = places.map(realIfPresent);
  const settings = new Map<string, string>();
  return {
    dataDir,
    sessionsDir,
    taskflowStateDir,
    scratchRoot: scratch,
    writablePlaces,
    closedDirectories,
    workspaceFolders,
    scratchDir(sessionId) {
      if (!SESSION_ID.test(sessionId)) throw new Error("Invalid shared-host session id");
      const dir = join(scratch, sessionId);
      if (relative(dir, privateDirectory(dir)) !== "") {
        throw new Error("Shared-host scratch directory was redirected.");
      }
      return dir;
    },
    ownsSessionPath(file) {
      if (!basename(file).endsWith(".jsonl")) return false;
      try {
        return (
          lstatSync(file).isFile() &&
          relative(sessionsDir, dirname(resolve(file))) === "" &&
          relative(sessionsDir, dirname(realpathSync(file))) === ""
        );
      } catch {
        return false;
      }
    },
    createSettings(cwd, agentDir, projectTrusted) {
      const paths = {
        global: resolve(agentDir, "settings.json"),
        project: resolve(cwd, CONFIG_DIR_NAME, "settings.json"),
      };
      return SettingsManager.fromStorage(
        {
          withLock(scope, update) {
            const file = paths[scope];
            const next = update(settings.get(file) ?? readSettings(file));
            if (next !== undefined && !options.discardSettingsWrites) settings.set(file, next);
          },
        },
        { projectTrusted },
      );
    },
  };
}

function isBelow(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Gate a file or shell write on both the spelling and nearest existing real ancestor: the target
 * must lie in one of `places` (the session's own scratch first, then the writable places). An
 * existing target with more than one hard link is refused: its other names may lie outside the
 * place, and no path comparison can see them.
 */
export function sharedWriteAllowed(places: readonly string[], target: string): boolean {
  return places.some((place) => writeAllowedIn(place, target));
}

function writeAllowedIn(scratch: string, target: string): boolean {
  if (!isBelow(scratch, target)) return false;
  try {
    if (!lstatSync(scratch).isDirectory() || relative(scratch, realpathSync(scratch)) !== "") {
      return false;
    }
    for (let prefix = target; isBelow(scratch, prefix); prefix = dirname(prefix)) {
      let stat;
      try {
        stat = lstatSync(prefix);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        return false;
      }
      if (prefix === target && stat.isFile() && stat.nlink > 1) return false;
      // Use lstat above so a dangling symlink is not mistaken for a missing file.
      return isBelow(scratch, realpathSync(prefix));
    }
    return true;
  } catch {
    return false;
  }
}

/** The directory of a session's scratch directory that the files a member uploads are saved in. */
export const SHARED_UPLOADS_DIR_NAME = "uploads";

/** Where the files uploaded to a session are saved: `<scratch>/uploads`. */
export function sharedUploadsDir(scratch: string): string {
  return join(scratch, SHARED_UPLOADS_DIR_NAME);
}

/** The longest name an uploaded file is saved under, in UTF-8 bytes. */
export const SHARED_UPLOAD_NAME_BYTES = 200;

/** The longest extension (the text after the last `.`) a shortened name keeps, in UTF-8 bytes. */
export const SHARED_UPLOAD_EXTENSION_BYTES = 16;

/** The name an upload is saved under when nothing of its own name is left. */
export const SHARED_UPLOAD_FALLBACK_NAME = "upload";

/** How many numbered names (`name (2).ext`, ...) a save tries before it gives up. */
const SHARED_UPLOAD_NUMBER_LIMIT = 1000;

/** Characters no saved name keeps: control characters and those Windows refuses in a name. */
const UPLOAD_UNSAFE_CHARACTERS = /[\p{Cc}<>:"/\\|?*]/gu;

/** Device names Windows opens in place of a file, whatever extension follows. */
const WINDOWS_RESERVED_STEM = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8");

const stripTrailingDotsAndSpaces = (name: string): string => name.replace(/[. ]+$/, "");

/** The longest start of `text` that fits in `budget` UTF-8 bytes, cut between characters. */
function cutToBytes(text: string, budget: number): string {
  let used = 0;
  let out = "";
  for (const character of text) {
    const size = utf8Bytes(character);
    if (used + size > budget) break;
    used += size;
    out += character;
  }
  return out;
}

/**
 * A name split at its extension: the text from the last `.` when that `.` is not the first
 * character, something follows it, and what follows is at most SHARED_UPLOAD_EXTENSION_BYTES long.
 */
function splitExtension(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return { stem: name, extension: "" };
  if (utf8Bytes(name.slice(dot + 1)) > SHARED_UPLOAD_EXTENSION_BYTES) {
    return { stem: name, extension: "" };
  }
  return { stem: name.slice(0, dot), extension: name.slice(dot) };
}

/**
 * `name` with `suffix` before its extension, shortened to SHARED_UPLOAD_NAME_BYTES: the extension
 * and the suffix stay and the stem is cut between characters. Trailing dots and spaces left at the
 * end are removed.
 */
function fitUploadName(name: string, suffix: string): string {
  const { stem, extension } = splitExtension(name);
  const budget = SHARED_UPLOAD_NAME_BYTES - utf8Bytes(extension) - utf8Bytes(suffix);
  const fitted = stripTrailingDotsAndSpaces(`${cutToBytes(stem, budget)}${suffix}${extension}`);
  return fitted === "" ? SHARED_UPLOAD_FALLBACK_NAME : fitted;
}

/**
 * The name a file a member uploads is saved under, from the name the browser gave: the last part
 * of it (after the last `/` or `\`), in NFC, with control characters and `<>:"/\|?*` made `_`,
 * and trailing dots and spaces removed. A leading `-` gets a `_` in front, so a tool does not read
 * the name as an option, and so does a Windows device name before the first `.` (`CON.txt`,
 * `nul.tar.gz`, `COM¹`; trailing spaces before that `.` do not hide it). Nothing left gives
 * SHARED_UPLOAD_FALLBACK_NAME. The result is at most SHARED_UPLOAD_NAME_BYTES long in UTF-8,
 * shortened before its extension.
 */
export function sharedUploadName(original: string): string {
  const last = original.split(/[/\\]/).pop() ?? "";
  let name = stripTrailingDotsAndSpaces(
    last.normalize("NFC").replace(UPLOAD_UNSAFE_CHARACTERS, "_"),
  );
  if (name.startsWith("-")) name = `_${name}`;
  const stem = name.split(".")[0]!.replace(/ +$/, "");
  if (WINDOWS_RESERVED_STEM.test(stem)) name = `_${name}`;
  return fitUploadName(name === "" ? SHARED_UPLOAD_FALLBACK_NAME : name, "");
}

/** The `n`th name for an upload whose name is taken: `name (n).ext`, still within the length limit. */
export function sharedUploadNumberedName(name: string, n: number): string {
  return n <= 1 ? name : fitUploadName(name, ` (${n})`);
}

/** Why an upload could not be saved. */
export type SharedUploadFailure =
  /** `sharedWriteAllowed` refused the path: a link or a hard link would take the write elsewhere. */
  | "outside-scratch"
  /** Every numbered name up to the limit was taken. */
  | "names-taken"
  /** The file system refused the directory or the write. */
  | "write-failed";

export class SharedUploadError extends Error {
  constructor(
    readonly code: SharedUploadFailure,
    message: string,
  ) {
    super(message);
    this.name = "SharedUploadError";
  }
}

/** A file saved by `saveSharedUpload`. */
export interface SharedUploadSaved {
  /** The absolute path it was saved at. */
  readonly path: string;
  /** The name it was saved under: `sharedUploadName`, numbered when that was taken. */
  readonly name: string;
  readonly size: number;
  /** Its mtime right after the write, to tell an unchanged upload from one changed later. */
  readonly mtimeMs: number;
  /** SHA-256 of the bytes, lower-case hex. */
  readonly sha256: string;
}

/**
 * Save the bytes a member uploaded as a new file in `<scratch>/uploads/`, under
 * `sharedUploadName(originalName)`. The file is created with `wx`: when the name is taken (the file
 * system's own idea of the same name, case included), the next numbered name is tried. Each path
 * is passed through `sharedWriteAllowed([scratch], path)` before it is written, so a link or a hard
 * link the session left in its scratch directory cannot take the write outside it. A failed write
 * removes what it created. Throws SharedUploadError.
 */
export function saveSharedUpload(
  scratch: string,
  originalName: string,
  bytes: Uint8Array,
): SharedUploadSaved {
  const base = sharedUploadName(originalName);
  const dir = sharedUploadsDir(scratch);
  const refused = (target: string) =>
    new SharedUploadError(
      "outside-scratch",
      `The upload path ${target} does not stay inside the scratch directory ${scratch}.`,
    );
  if (!sharedWriteAllowed([scratch], join(dir, base))) throw refused(join(dir, base));
  try {
    mkdirSync(dir, { recursive: true });
  } catch (error) {
    throw new SharedUploadError(
      "write-failed",
      `The uploads directory ${dir} could not be made (${(error as NodeJS.ErrnoException).code ?? "error"}).`,
    );
  }
  for (let n = 1; n <= SHARED_UPLOAD_NUMBER_LIMIT; n++) {
    const name = sharedUploadNumberedName(base, n);
    const target = join(dir, name);
    if (!sharedWriteAllowed([scratch], target)) throw refused(target);
    let fd: number;
    try {
      fd = openSync(target, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw new SharedUploadError(
        "write-failed",
        `The upload ${target} could not be created (${(error as NodeJS.ErrnoException).code ?? "error"}).`,
      );
    }
    let mtimeMs: number;
    try {
      for (let offset = 0; offset < bytes.length; ) {
        offset += writeSync(fd, bytes, offset, bytes.length - offset);
      }
      mtimeMs = fstatSync(fd).mtimeMs;
      closeSync(fd);
    } catch (error) {
      try {
        closeSync(fd);
      } catch {
        // Already closed: the failure came from closeSync itself.
      }
      try {
        unlinkSync(target);
      } catch {
        // Nothing more can be done; the write failure is what is reported.
      }
      throw new SharedUploadError(
        "write-failed",
        `The upload ${target} could not be written (${(error as NodeJS.ErrnoException).code ?? "error"}).`,
      );
    }
    return {
      path: target,
      name,
      size: bytes.length,
      mtimeMs,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  }
  throw new SharedUploadError(
    "names-taken",
    `Every name from ${base} to its ${SHARED_UPLOAD_NUMBER_LIMIT}th number is taken in ${dir}.`,
  );
}

/** The first line of the paragraph that tells the model where a message's uploads were saved. */
export const SHARED_UPLOADS_HEADING = "[Uploaded files] saved in this session's scratch directory:";

/**
 * The paragraph a message's uploads add after its text: SHARED_UPLOADS_HEADING, then one line per
 * file with its absolute path (with `/`) and its size. Empty for no files.
 */
export function sharedUploadsParagraph(
  files: readonly { readonly path: string; readonly size: number }[],
): string {
  if (files.length === 0) return "";
  return [
    SHARED_UPLOADS_HEADING,
    ...files.map(
      (file) =>
        `- ${file.path.replace(/\\/g, "/")} (${file.size} ${file.size === 1 ? "byte" : "bytes"})`,
    ),
  ].join("\n");
}
