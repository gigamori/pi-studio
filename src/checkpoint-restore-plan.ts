/**
 * What a checkpoint restore changes, worked out before it runs, and the question that shows it.
 *
 * `restoreCheckpoint` runs `git clean -fd`, `git checkout --no-overlay <ref> -- :/` and `git reset`
 * in the session's folder. The paths that change are those where the work tree as it is now differs
 * from the checkpoint's tree, less what those commands leave alone: a repository inside the work
 * tree (a gitlink in both trees), and, when the folder is below the top of the repository, the
 * untracked files outside it (`clean -fd` removes only those under the folder).
 */

import { execFileSync } from "node:child_process";

const GIT_MAX_BUFFER = 256 * 1024 * 1024;
const GIT_TIMEOUT_MS = 30000;
const GITLINK_MODE = "160000";

/** The first this many paths are named in the question; the rest are counted. */
export const LISTED_PATH_LIMIT = 20;

export interface RawChange {
  oldMode: string;
  newMode: string;
  /** git's status letter: A, D, M, T. */
  status: string;
  path: string;
}

/** Paths a restore changes, by what it does to them. Relative to the top of the repository. */
export interface ChangedPaths {
  /** In the checkpoint only: the restore writes them back. */
  created: string[];
  /** In both, with different content: the restore overwrites them. */
  changed: string[];
  /** In the work tree only: the restore removes them. */
  deleted: string[];
  total: number;
  /** The restore's folder is the top of the repository. */
  atTop: boolean;
}

/** Parses `git diff --raw -z --no-renames` output. */
export function parseRawDiff(out: string): RawChange[] {
  const tokens = out.split("\0");
  const changes: RawChange[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const meta = tokens[i];
    if (!meta || !meta.startsWith(":")) continue;
    const fields = meta.slice(1).split(" ");
    const path = tokens[i + 1];
    if (fields.length < 5 || path === undefined) continue;
    changes.push({
      oldMode: fields[0]!,
      newMode: fields[1]!,
      status: fields[4]!.charAt(0),
      path,
    });
    i++;
  }
  return changes;
}

/**
 * Keeps the changes a restore makes. `prefix` is the folder below the repository top, with a
 * trailing slash (empty at the top); `indexPaths` the tracked paths, read only when `prefix` is not
 * empty.
 */
export function selectRestoredChanges(
  raw: readonly RawChange[],
  prefix: string,
  indexPaths: ReadonlySet<string>,
): ChangedPaths {
  const created: string[] = [];
  const changed: string[] = [];
  const deleted: string[] = [];
  for (const c of raw) {
    if (c.oldMode === GITLINK_MODE || c.newMode === GITLINK_MODE) continue;
    if (c.status === "A") created.push(c.path);
    else if (c.status === "D") {
      if (prefix !== "" && !indexPaths.has(c.path) && !c.path.startsWith(prefix)) continue;
      deleted.push(c.path);
    } else changed.push(c.path);
  }
  const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  created.sort(byName);
  changed.sort(byName);
  deleted.sort(byName);
  return {
    created,
    changed,
    deleted,
    total: created.length + changed.length + deleted.length,
    atTop: prefix === "",
  };
}

/**
 * The paths a restore of `to` changes in the work tree whose tree is `from`, run in `cwd`. Returns
 * undefined when git cannot answer: that is not "no change".
 */
export function computeChangedPaths(
  cwd: string,
  from: string,
  to: string,
): ChangedPaths | undefined {
  const git = (args: string[]): string =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
      stdio: "pipe",
      maxBuffer: GIT_MAX_BUFFER,
    });
  try {
    const raw = parseRawDiff(
      git([
        "-c",
        "core.quotepath=off",
        "diff",
        "--raw",
        "-z",
        "--no-renames",
        "--no-abbrev",
        from,
        to,
      ]),
    );
    const prefix = git(["rev-parse", "--show-prefix"]).trim();
    const indexPaths =
      prefix === ""
        ? new Set<string>()
        : new Set(git(["ls-files", "-z", "--full-name", "--", ":/"]).split("\0").filter(Boolean));
    return selectRestoredChanges(raw, prefix, indexPaths);
  } catch {
    return undefined;
  }
}

export interface RestoreQuestion {
  /** Undoing a restore: the target is the safety snapshot of an earlier one. */
  undo: boolean;
  root: string;
  cwd: string;
  /** The checkpoint's label, or its time. */
  label: string;
  /** Undefined when the paths could not be listed. */
  changes: ChangedPaths | undefined;
  /** Other chats of this window that work in the same work tree. */
  otherChats: number;
}

const OTHERS =
  "It is not limited to this chat's changes: changes made in other tabs, windows, editors and tools are undone too.";

function scopeLine(q: RestoreQuestion): string {
  if (q.changes === undefined || q.changes.atTop) {
    return `This returns the whole working tree. ${OTHERS}`;
  }
  return `This restores files across ${q.root} and removes untracked files under ${q.cwd} only. ${OTHERS}`;
}

/** The text of the question asked before a restore changes anything. */
export function buildRestoreQuestion(q: RestoreQuestion): string {
  const parts: string[] = [
    q.undo ? `Undo the restore of ${q.root}?` : `Restore ${q.root} to checkpoint "${q.label}"?`,
    scopeLine(q),
  ];
  if (q.changes === undefined) {
    parts.push("pi-studio could not list the paths this restore changes.");
  } else {
    const c = q.changes;
    const shown = [
      ...c.deleted.map((p) => `  deleted  ${p}`),
      ...c.changed.map((p) => `  changed  ${p}`),
      ...c.created.map((p) => `  created  ${p}`),
    ];
    const rows = shown.slice(0, LISTED_PATH_LIMIT);
    if (shown.length > rows.length) rows.push(`… and ${shown.length - rows.length} more`);
    parts.push(
      [
        `Deleted: ${c.deleted.length} · Changed: ${c.changed.length} · Created: ${c.created.length}`,
        ...rows,
      ].join("\n"),
    );
  }
  parts.push(
    `Other chats in this window working here: ${q.otherChats} (chats in other windows, the web host and the pi CLI are not counted)`,
  );
  parts.push(
    q.undo
      ? "This cannot be undone from the checkpoint menu."
      : `You can undo it with "Undo restore" in this chat's checkpoint menu.`,
  );
  return parts.join("\n\n");
}
