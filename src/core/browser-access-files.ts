import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import { lstat, readdir, realpath } from "node:fs/promises";
import * as path from "node:path";
import type { FilesCardItem, FilesCardRow } from "../webview/protocol.ts";
import {
  sharedScratchPath,
  sharedSessionLineage,
  type SharedHostPolicy,
} from "./shared-host-policy.ts";

// Leaf of Restricted access file links: after each run the host looks for the files that were
// made or changed in four places, and records them in the session as a `browser-access-files`
// custom entry, which the page shows as a card of download links. The file system and the clock
// are injected, so the scan can be tested without a host.

/** The custom entry type of the record of one scan. */
export const BROWSER_ACCESS_FILES_TYPE = "browser-access-files";

/** The version of the record's form. */
export const BROWSER_ACCESS_FILES_VERSION = 1;

/** How many directory entries the scan looks at in one place. Places do not share it. */
export const FILES_SCAN_ENTRY_BUDGET = 20_000;

/** How deep below a place's directory the scan looks (its own entries are depth 1). */
export const FILES_SCAN_DEPTH = 12;

/** How long one scan may take in all. */
export const FILES_SCAN_TIME_LIMIT_MS = 10_000;

/**
 * The part of FILES_SCAN_TIME_LIMIT_MS the walk leaves for the read checks of the rows (`listable`),
 * so a walk that runs out of time still has its rows checked and listed.
 */
export const FILES_SCAN_LIST_RESERVE_MS = 1_000;

/** How many rows a record keeps. */
export const FILES_CARD_ROW_LIMIT = 50;

/** How much older than its baseline an mtime may be and still count as newer (file-system granularity). */
export const FILES_MTIME_SLACK_MS = 2_000;

/** Directories the scan does not enter, by name. */
export const FILES_SCAN_SKIPPED_DIR_NAMES: readonly string[] = [
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  ".cache",
  ".pytest_cache",
  ".mypy_cache",
];

/**
 * The places a scan looks in, in the order a file is given to the first that holds it: the
 * session's own scratch directory, its descendants' scratch directories, the writable places, and
 * the workspace folders.
 */
export type BrowserAccessFilePlace = "scratch" | "descendant" | "writable" | "workspace";

export const BROWSER_ACCESS_FILE_PLACES: readonly BrowserAccessFilePlace[] = [
  "scratch",
  "descendant",
  "writable",
  "workspace",
];

/**
 * How a file changed: in the scratch places `created` or `modified` against the last scan, or
 * `written` (newer than the baseline) on the first scan after the session was loaded; in the shared
 * places `written` (newer than the run's start); `uploaded` for a file a member uploaded for the
 * run that is as it was saved.
 */
export type BrowserAccessFileChange = "created" | "modified" | "written" | "uploaded";

/** Why the scan of a place stopped before it saw all of it. */
export type BrowserAccessFilesStop =
  /** It looked at FILES_SCAN_ENTRY_BUDGET entries. */
  | "entries"
  /** It found directories deeper than FILES_SCAN_DEPTH and did not enter them. */
  | "depth"
  /** The scan as a whole ran out of time (FILES_SCAN_TIME_LIMIT_MS). */
  | "time";

/** One file of a record. */
export interface BrowserAccessFileRow {
  /** The file's absolute path. */
  readonly path: string;
  /** The directory of the place the file was found in, for its path relative to the place. */
  readonly root: string;
  readonly place: BrowserAccessFilePlace;
  readonly change: BrowserAccessFileChange;
  readonly size: number;
  readonly mtimeMs: number;
}

/** What a record left out of one place. */
export interface BrowserAccessFilesCut {
  readonly place: BrowserAccessFilePlace;
  /**
   * Rows of this place found after the record's FILES_CARD_ROW_LIMIT rows. They are counted without
   * the read check (`listable`), so the count can include files the session may not read; no name
   * of them is kept.
   */
  readonly omittedRows: number;
  /** Set when the scan of this place stopped before it saw all of it. */
  readonly stopped?: BrowserAccessFilesStop;
}

/** The data of a `browser-access-files` entry. No file contents. */
export interface BrowserAccessFilesRecord {
  readonly version: typeof BROWSER_ACCESS_FILES_VERSION;
  /** When the run began (ms since the epoch); absent when the host did not see it begin. */
  readonly runStartedAt?: number;
  /** When the scan ended (ms since the epoch). */
  readonly scannedAt: number;
  /** At most FILES_CARD_ROW_LIMIT rows: by place, then newest first. */
  readonly rows: readonly BrowserAccessFileRow[];
  /** The places that left something out, in place order. */
  readonly cuts: readonly BrowserAccessFilesCut[];
}

export interface BrowserAccessFileStamp {
  readonly size: number;
  readonly mtimeMs: number;
}

/** What a scan saw in the scratch places, by absolute path, to compare the next scan with. */
export type BrowserAccessFilesSnapshot = ReadonlyMap<string, BrowserAccessFileStamp>;

/** The directories of the four places of one session, and what the scan does not enter. */
export interface BrowserAccessFilePlaces {
  readonly scratch: string;
  readonly descendants: readonly string[];
  readonly writable: readonly string[];
  readonly workspace: readonly string[];
  /** Paths the scan neither enters nor lists (directories or files). */
  readonly skip: readonly string[];
}

/**
 * The places of session `sessionId`: its own scratch directory, the scratch directories of the
 * children and grandchildren its entries record (`sharedSessionLineage`), the writable places and
 * the workspace folders. The scan skips the scratch root, the data directory, the agent directory,
 * the closed directories, the writable places and each workspace folder's `.pi/mcp.json`, so the
 * workspace walk lists none of them. Undefined for an invalid session id.
 */
export function browserAccessFilePlaces(
  policy: SharedHostPolicy,
  session: { readonly sessionId: string; readonly entries: readonly unknown[]; agentDir: string },
): BrowserAccessFilePlaces | undefined {
  const scratch = sharedScratchPath(policy, session.sessionId);
  if (scratch === undefined) return undefined;
  const descendants = sharedSessionLineage(policy, session.entries)
    .descendants.map((id) => sharedScratchPath(policy, id))
    .filter((dir): dir is string => dir !== undefined);
  const writable = policy.writablePlaces ?? [];
  const workspace = policy.workspaceFolders ?? [];
  return {
    scratch,
    descendants,
    writable,
    workspace,
    skip: [
      policy.scratchRoot ?? path.join(policy.dataDir, "scratch"),
      policy.dataDir,
      session.agentDir,
      ...(policy.closedDirectories ?? []),
      ...writable,
      ...workspace.map((folder) => path.join(folder, CONFIG_DIR_NAME, "mcp.json")),
    ],
  };
}

export interface BrowserAccessFilesStat {
  isFile(): boolean;
  isDirectory(): boolean;
  /** True for a symbolic link and, on win32, a junction. */
  isSymbolicLink(): boolean;
  readonly size: number;
  readonly mtimeMs: number;
}

/** The file-system reads of a scan; each rejects the way `node:fs/promises` does. */
export interface BrowserAccessFilesFs {
  readdir(dir: string): Promise<string[]>;
  lstat(file: string): Promise<BrowserAccessFilesStat>;
  realpath(file: string): Promise<string>;
}

const nodeFilesFs: BrowserAccessFilesFs = {
  readdir: (dir) => readdir(dir),
  lstat: (file) => lstat(file),
  realpath: (file) => realpath(file),
};

export interface BrowserAccessFilesScanInput {
  readonly places: BrowserAccessFilePlaces;
  /** The scratch snapshot of the last scan; undefined for the first scan after the session was loaded. */
  readonly snapshot: BrowserAccessFilesSnapshot | undefined;
  /**
   * The first scan's baseline (ms since the epoch): the `scannedAt` of the session's last record
   * (`lastBrowserAccessFilesScanAt`), else the session's creation time.
   */
  readonly since: number;
  /** When the run began (`agent_start`); undefined: the writable places and the workspace are not scanned. */
  readonly runStartedAt: number | undefined;
  /** The files uploaded for the run, as `saveSharedUpload` saved them. */
  readonly uploads?: readonly {
    readonly path: string;
    readonly size: number;
    readonly mtimeMs: number;
  }[];
  /**
   * A row whose path this refuses is left out (the session's read check, so no name is shown it
   * cannot read). It is synchronous and can cost file-system calls, so it is asked in the record's
   * order only until the record has FILES_CARD_ROW_LIMIT rows, and not after the time limit.
   */
  readonly listable?: (absolutePath: string) => boolean;
}

export interface BrowserAccessFilesScanOptions {
  readonly fs?: BrowserAccessFilesFs;
  /** The clock (ms since the epoch). */
  readonly now?: () => number;
  /** Default FILES_SCAN_TIME_LIMIT_MS. */
  readonly timeLimitMs?: number;
}

export interface BrowserAccessFilesScan {
  readonly record: BrowserAccessFilesRecord;
  /** Whether the record is to be written: it has a row or a cut. */
  readonly worthRecording: boolean;
  /** The snapshot for the next scan; it moves on whether or not the record is written. */
  readonly snapshot: BrowserAccessFilesSnapshot;
}

const caseKey = (p: string): string => (process.platform === "win32" ? p.toLowerCase() : p);

const skippedDirNames = new Set(FILES_SCAN_SKIPPED_DIR_NAMES.map(caseKey));

function isWithin(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

const SCRATCH_PLACES = new Set<BrowserAccessFilePlace>(["scratch", "descendant"]);

interface Found extends BrowserAccessFileRow {
  readonly key: string;
}

/**
 * Look for the files made or changed in a session's places after a run. The scratch places are
 * walked first and in full, each place has its own entry budget and depth, and directories are
 * walked newest first (by mtime) at every level. Symbolic links, junctions and the directories in
 * FILES_SCAN_SKIPPED_DIR_NAMES are not entered; directories are not rows. A file belongs to the
 * first place that holds it. The scan stops when the time limit passes; the places it did not see
 * in full are named in the record's cuts. With a read check (`listable`) the walk stops
 * FILES_SCAN_LIST_RESERVE_MS earlier, and the rows are then checked in the record's order until
 * FILES_CARD_ROW_LIMIT of them pass or the time limit passes: the rows after a full record are only
 * counted, and a place with rows left unchecked by the time limit is cut for time.
 */
export async function scanBrowserAccessFiles(
  input: BrowserAccessFilesScanInput,
  options: BrowserAccessFilesScanOptions = {},
): Promise<BrowserAccessFilesScan> {
  const fs = options.fs ?? nodeFilesFs;
  const now = options.now ?? Date.now;
  const deadline = now() + (options.timeLimitMs ?? FILES_SCAN_TIME_LIMIT_MS);
  const walkDeadline =
    input.listable === undefined ? deadline : deadline - FILES_SCAN_LIST_RESERVE_MS;
  const { places } = input;
  const keyOf = async (p: string): Promise<string> => {
    try {
      return caseKey(await fs.realpath(p));
    } catch {
      return caseKey(path.resolve(p));
    }
  };
  const skip = new Set(await Promise.all(places.skip.map(keyOf)));
  const uploads = new Map((input.uploads ?? []).map((u) => [caseKey(path.resolve(u.path)), u]));
  const seen = new Set<string>();
  const found: Found[] = [];
  const stops = new Map<BrowserAccessFilePlace, BrowserAccessFilesStop>();
  const snapshot = new Map<string, BrowserAccessFileStamp>();
  const slackBefore = (baseline: number) => baseline - FILES_MTIME_SLACK_MS;

  const changeOf = (
    place: BrowserAccessFilePlace,
    file: string,
    stamp: BrowserAccessFileStamp,
  ): BrowserAccessFileChange | undefined => {
    if (!SCRATCH_PLACES.has(place)) {
      return input.runStartedAt !== undefined && stamp.mtimeMs >= slackBefore(input.runStartedAt)
        ? "written"
        : undefined;
    }
    let change: BrowserAccessFileChange | undefined;
    if (input.snapshot === undefined) {
      change = stamp.mtimeMs >= slackBefore(input.since) ? "written" : undefined;
    } else {
      const before = input.snapshot.get(file);
      if (before === undefined) change = "created";
      else if (before.size !== stamp.size || before.mtimeMs !== stamp.mtimeMs) change = "modified";
    }
    const upload = place === "scratch" ? uploads.get(caseKey(file)) : undefined;
    if (change === undefined || upload === undefined) return change;
    return upload.size === stamp.size && upload.mtimeMs === stamp.mtimeMs ? "uploaded" : "modified";
  };

  const walkRoot = async (
    place: BrowserAccessFilePlace,
    root: string,
    budget: { left: number },
    stop: { depth: boolean },
  ): Promise<"entries" | "time" | undefined> => {
    const realRoot = await keyOf(root);
    const visit = async (
      dir: string,
      rel: readonly string[],
      level: number,
    ): Promise<"entries" | "time" | undefined> => {
      if (now() >= walkDeadline) return "time";
      let names: string[];
      try {
        names = await fs.readdir(dir);
      } catch {
        return undefined;
      }
      const cut = names.length > budget.left;
      if (cut) names = names.slice(0, budget.left);
      budget.left -= names.length;
      if (now() >= walkDeadline) return "time";
      const stats = await Promise.all(
        names.map((name) =>
          fs.lstat(path.join(dir, name)).then(
            (stat) => stat,
            () => undefined,
          ),
        ),
      );
      const dirs: { name: string; full: string; mtimeMs: number }[] = [];
      names.forEach((name, i) => {
        const stat = stats[i];
        if (stat === undefined || stat.isSymbolicLink()) return;
        const full = path.join(dir, name);
        const key = caseKey(path.join(realRoot, ...rel, name));
        if (skip.has(key)) return;
        if (stat.isDirectory()) {
          if (!skippedDirNames.has(caseKey(name))) dirs.push({ name, full, mtimeMs: stat.mtimeMs });
          return;
        }
        if (!stat.isFile() || seen.has(key)) return;
        seen.add(key);
        const stamp = { size: stat.size, mtimeMs: stat.mtimeMs };
        if (SCRATCH_PLACES.has(place)) snapshot.set(full, stamp);
        const change = changeOf(place, full, stamp);
        if (change !== undefined) found.push({ path: full, root, place, change, ...stamp, key });
      });
      if (cut) return "entries";
      dirs.sort(
        (a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
      );
      for (const sub of dirs) {
        if (level + 1 > FILES_SCAN_DEPTH) {
          stop.depth = true;
          continue;
        }
        const stopped = await visit(sub.full, [...rel, sub.name], level + 1);
        if (stopped !== undefined) return stopped;
      }
      return undefined;
    };
    return visit(root, [], 1);
  };

  const walks: [BrowserAccessFilePlace, readonly string[]][] = [
    ["scratch", [places.scratch]],
    ["descendant", places.descendants],
    ...(input.runStartedAt === undefined
      ? []
      : ([
          ["writable", places.writable],
          ["workspace", places.workspace],
        ] as [BrowserAccessFilePlace, readonly string[]][])),
  ];
  let timeUp = false;
  for (const [place, roots] of walks) {
    if (roots.length === 0) continue;
    if (timeUp) {
      stops.set(place, "time");
      continue;
    }
    const budget = { left: FILES_SCAN_ENTRY_BUDGET };
    const stop = { depth: false };
    let stopped: "entries" | "time" | undefined;
    for (const root of roots) {
      stopped = await walkRoot(place, root, budget, stop);
      if (stopped !== undefined) break;
    }
    if (stopped === "time") timeUp = true;
    const reason = stopped ?? (stop.depth ? "depth" : undefined);
    if (reason !== undefined) stops.set(place, reason);
  }

  // A scratch place the scan did not see in full keeps what the last snapshot knew of the part it
  // did not reach, so that part does not show as created next time.
  for (const [place, roots] of walks) {
    if (!SCRATCH_PLACES.has(place) || !stops.has(place) || input.snapshot === undefined) continue;
    for (const [file, stamp] of input.snapshot) {
      if (!snapshot.has(file) && roots.some((root) => isWithin(root, file))) {
        snapshot.set(file, stamp);
      }
    }
  }

  const order = (place: BrowserAccessFilePlace) => BROWSER_ACCESS_FILE_PLACES.indexOf(place);
  found.sort(
    (a, b) =>
      order(a.place) - order(b.place) ||
      b.mtimeMs - a.mtimeMs ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  const rows: BrowserAccessFileRow[] = [];
  const omitted = new Map<BrowserAccessFilePlace, number>();
  let checksTimedOut = false;
  for (const { key: _key, ...row } of found) {
    if (rows.length >= FILES_CARD_ROW_LIMIT) {
      omitted.set(row.place, (omitted.get(row.place) ?? 0) + 1);
      continue;
    }
    if (input.listable !== undefined) {
      if (checksTimedOut || now() >= deadline) {
        checksTimedOut = true;
        stops.set(row.place, "time");
        continue;
      }
      if (!input.listable(row.path)) continue;
    }
    rows.push(row);
  }
  const cuts: BrowserAccessFilesCut[] = [];
  for (const place of BROWSER_ACCESS_FILE_PLACES) {
    const omittedRows = omitted.get(place) ?? 0;
    const stopped = stops.get(place);
    if (omittedRows === 0 && stopped === undefined) continue;
    cuts.push({ place, omittedRows, ...(stopped === undefined ? {} : { stopped }) });
  }
  const record: BrowserAccessFilesRecord = {
    version: BROWSER_ACCESS_FILES_VERSION,
    ...(input.runStartedAt === undefined ? {} : { runStartedAt: input.runStartedAt }),
    scannedAt: now(),
    rows,
    cuts,
  };
  return { record, worthRecording: rows.length > 0 || cuts.length > 0, snapshot };
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const CHANGES = new Set<unknown>(["created", "modified", "written", "uploaded"]);
const STOPS = new Set<unknown>(["entries", "depth", "time"]);

/** The data of a `browser-access-files` entry, when it has the record's form; else undefined. */
export function readBrowserAccessFilesRecord(data: unknown): BrowserAccessFilesRecord | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const d = data as Record<string, unknown>;
  if (d.version !== BROWSER_ACCESS_FILES_VERSION || !isNumber(d.scannedAt)) return undefined;
  if (d.runStartedAt !== undefined && !isNumber(d.runStartedAt)) return undefined;
  if (!Array.isArray(d.rows) || !Array.isArray(d.cuts)) return undefined;
  const places = new Set<unknown>(BROWSER_ACCESS_FILE_PLACES);
  const rows: BrowserAccessFileRow[] = [];
  for (const item of d.rows as unknown[]) {
    const r = item as Partial<Record<keyof BrowserAccessFileRow, unknown>> | null;
    if (
      typeof r?.path !== "string" ||
      typeof r.root !== "string" ||
      !places.has(r.place) ||
      !CHANGES.has(r.change) ||
      !isNumber(r.size) ||
      !isNumber(r.mtimeMs)
    ) {
      return undefined;
    }
    rows.push({
      path: r.path,
      root: r.root,
      place: r.place as BrowserAccessFilePlace,
      change: r.change as BrowserAccessFileChange,
      size: r.size,
      mtimeMs: r.mtimeMs,
    });
  }
  const cuts: BrowserAccessFilesCut[] = [];
  for (const item of d.cuts as unknown[]) {
    const c = item as Partial<Record<keyof BrowserAccessFilesCut, unknown>> | null;
    if (
      !places.has(c?.place) ||
      !isNumber(c?.omittedRows) ||
      (c.stopped !== undefined && !STOPS.has(c.stopped))
    ) {
      return undefined;
    }
    cuts.push({
      place: c.place as BrowserAccessFilePlace,
      omittedRows: c.omittedRows,
      ...(c.stopped === undefined ? {} : { stopped: c.stopped as BrowserAccessFilesStop }),
    });
  }
  return {
    version: BROWSER_ACCESS_FILES_VERSION,
    ...(d.runStartedAt === undefined ? {} : { runStartedAt: d.runStartedAt as number }),
    scannedAt: d.scannedAt,
    rows,
    cuts,
  };
}

/** A row's path relative to its place's directory ("/" between the parts), else its last part. */
function cardRowName(row: BrowserAccessFileRow): string {
  const relative = path.relative(row.root, row.path);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return path.basename(row.path);
  }
  return relative.split(path.sep).join("/");
}

/**
 * The timeline item of a `browser-access-files` entry (a session entry `{ type: "custom",
 * customType, data, timestamp }`), or undefined when the entry is not one or its data is not a
 * record. The chat's history and the event that shows a card at once both make the item with this,
 * so the two never differ. A row of a writable place or a workspace folder names its directory.
 */
export function filesCardItem(entry: unknown): FilesCardItem | undefined {
  const e = entry as
    | { type?: unknown; customType?: unknown; data?: unknown; timestamp?: unknown }
    | null
    | undefined;
  if (e?.type !== "custom" || e.customType !== BROWSER_ACCESS_FILES_TYPE) return undefined;
  const record = readBrowserAccessFilesRecord(e.data);
  if (record === undefined) return undefined;
  const written = typeof e.timestamp === "string" ? new Date(e.timestamp).getTime() : Number.NaN;
  const rows = record.rows.map((row): FilesCardRow => {
    const placeName =
      row.place === "writable" || row.place === "workspace" ? path.basename(row.root) : "";
    return {
      path: row.path,
      name: cardRowName(row),
      place: row.place,
      ...(placeName ? { placeName } : {}),
      change: row.change,
      size: row.size,
    };
  });
  return {
    role: "custom",
    customType: BROWSER_ACCESS_FILES_TYPE,
    display: true,
    content: "",
    rows,
    cuts: record.cuts.map((cut) => ({ ...cut })),
    timestamp: Number.isFinite(written) ? written : record.scannedAt,
  };
}

/** The `scannedAt` of the last well-formed `browser-access-files` entry among `entries`. */
export function lastBrowserAccessFilesScanAt(entries: readonly unknown[]): number | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i] as { type?: unknown; customType?: unknown; data?: unknown } | undefined;
    if (e?.type !== "custom" || e.customType !== BROWSER_ACCESS_FILES_TYPE) continue;
    const record = readBrowserAccessFilesRecord(e.data);
    if (record !== undefined) return record.scannedAt;
  }
  return undefined;
}
