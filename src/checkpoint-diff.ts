/**
 * Checkpoint diff helpers.
 *
 * Given two checkpoints (or one checkpoint + the working tree), enumerate
 * the changed files via `git diff --name-status -z` and produce VSCode URIs
 * suitable for `vscode.diff` / `vscode.changes`.
 *
 * The "before" side always points at refs/pi-checkpoints/<refId> via the
 * pi-checkpoint:// scheme handled by diff-provider.ts. The "after" side
 * points at either another pi-checkpoint:// URI (when comparing two
 * checkpoints) or a file:// URI in the working tree (when comparing the
 * checkpoint against the current state).
 */

import * as vscode from "vscode";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import type { CheckpointTextDiff, CheckpointWorkdirOptions } from "./checkpoint-manager.ts";
import { platform } from "./core/platform.ts";
import { buildCheckpointUri } from "./diff-provider.ts";
import { utf8CutPoint } from "./utf8-limit.ts";
import {
  analyzeSkippedPaths,
  captureExpectedPaths,
  SkipWarningDeduper,
} from "./checkpoint-capture-guard.ts";

const GIT_DIFF_TIMEOUT_MS = 10_000;
const GIT_DIFF_MAX_BUFFER = 10 * 1024 * 1024; // 10 MiB

/** De-dupes the diff-side "skipped unrepresentable path(s)" notice across the
 *  extension-host lifetime (this module is a singleton per host). */
const diffSkipWarnDeduper = new SkipWarningDeduper();

/** Minimal subset of the Checkpoint record used by diff helpers. */
export interface CheckpointInfo {
  id: string;
  ref: string;
  sessionId: string;
  createdAt: number;
}

export interface CheckpointDiffEntry {
  path: string;
  status: "A" | "M" | "D" | "T";
  leftUri: vscode.Uri;
  rightUri: vscode.Uri;
}

/**
 * List the files changed between `from` and `to`. When `to` is undefined,
 * compare against the current working tree.
 *
 * Renames and copies are expanded into a (delete-of-old, add-of-new) pair
 * so the diff editor shows them as two independent entries.
 */
const NO_CRLF = ["-c", "core.autocrlf=false", "-c", "core.eol=lf"];
// `commit-tree` fails on a machine that has no git identity.
const COMMIT_IDENTITY = ["-c", "user.name=pi-studio", "-c", "user.email=pi-studio@localhost"];
// Only `--ignore-cr-at-eol`. `--ignore-all-space` previously hid empty
// file deletions (treated as whitespace-only change). Now that
// createCheckpoint runs with `core.autocrlf=false`, the CR-only safety
// net is sufficient.
const IGNORE_FLAGS = ["--ignore-cr-at-eol"];

const FILTER_KEY_PREFIX = "filter.";

/**
 * The `-c` options that empty every filter driver of the git configuration: the drivers are the
 * `filter.<name>.*` settings, found by `git config`. With `clean` and `process` empty git stores a
 * file as it is, and runs no command. `required=false` is needed with them: an empty clean command
 * of a required driver is an error of git's. A driver's name may contain dots, and may not contain
 * `=`, which `-c` cannot carry: undefined, then, as for a configuration that cannot be read.
 */
function emptiedFilterConfig(cwd: string): string[] | undefined {
  let raw: string;
  try {
    raw = execFileSync("git", ["config", "--name-only", "--get-regexp", "^filter\\."], {
      cwd,
      encoding: "utf8",
      timeout: GIT_DIFF_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    // Exit 1: no setting matches, so there is no driver to empty.
    return (error as { status?: unknown }).status === 1 ? [] : undefined;
  }
  const drivers = new Set<string>();
  for (const key of raw.split(/\r?\n/)) {
    const end = key.lastIndexOf(".");
    if (!key.startsWith(FILTER_KEY_PREFIX) || end <= FILTER_KEY_PREFIX.length) continue;
    drivers.add(key.slice(FILTER_KEY_PREFIX.length, end));
  }
  const args: string[] = [];
  for (const driver of drivers) {
    if (driver.includes("=")) return undefined;
    for (const [name, value] of [
      ["clean", ""],
      ["process", ""],
      ["required", "false"],
    ]) {
      args.push("-c", `${FILTER_KEY_PREFIX}${driver}.${name}=${value}`);
    }
  }
  return args;
}

/**
 * The members of `paths` that have a git filter attribute: `git check-attr filter` says something
 * other than unspecified or unset, which is a filter driver's name or a bare `filter`. Each is a
 * path as git lists it (relative to `cwd`), never a pattern. Undefined: git could not tell.
 *
 * A file like that is stored by a checkpoint as its filter left it, so the file on disk can only be
 * compared with the checkpoint after the filter has run; a capture without the filters
 * (`captureWorkdirAsEphemeralCommit`) is for the files this does not name. A path outside `cwd`
 * (absolute, or up through `..`) is in no diff taken from `cwd`, and git fails for the whole
 * question when it is asked about one: it is left out, and not named.
 */
export function pathsWithFilterAttribute(
  cwd: string,
  paths: readonly string[],
): string[] | undefined {
  const asked = paths.filter((p) => !path.isAbsolute(p) && p !== ".." && !/^\.\.[\\/]/.test(p));
  if (asked.length === 0) return [];
  let raw: string;
  try {
    raw = execFileSync("git", ["check-attr", "-z", "--stdin", "filter"], {
      cwd,
      input: `${asked.join("\0")}\0`,
      encoding: "utf8",
      timeout: GIT_DIFF_TIMEOUT_MS,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: GIT_DIFF_MAX_BUFFER,
    });
  } catch {
    return undefined;
  }
  // `<path> NUL filter NUL <value> NUL`, once for each path asked.
  const fields = raw.split("\0");
  const filtered: string[] = [];
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const value = fields[i + 2];
    if (value !== "unspecified" && value !== "unset") filtered.push(fields[i]!);
  }
  return filtered;
}

/**
 * Capture the current working tree (including untracked files) as an
 * ephemeral commit object and return its SHA. The commit is reachable as a
 * loose object but is NOT written to any ref; it stays alive until git's
 * normal GC sweep (default: ~14 days for unreachable objects), which is
 * plenty for a diff editor that the user will close in seconds.
 *
 * This is required because `git diff <ref>` (the obvious "compare ref to
 * working tree" form) only inspects tracked files; untracked files in the
 * working tree are invisible to it and previously-untracked files falsely
 * show up as deletions. Comparing two commits — `<from.ref>` vs the ephemeral
 * workdir commit — sidesteps that entirely.
 *
 * The staging is done in a TEMPORARY index (GIT_INDEX_FILE), so the user's real
 * index is never modified. Opening a diff is a read-only operation and must not
 * clobber partial staging (`git add -p`); no `git reset` is needed (review H7).
 *
 * Git runs the user's `filter.<driver>.clean` command on a file that a filter
 * attribute selects, both when it stages the file and when it reads the status of
 * a tracked file. That is what a checkpoint does too, so it is what this does,
 * unless `options.withoutFilters`: then every driver of the configuration is
 * emptied for the capture (see `emptiedFilterConfig`), and a file with a filter
 * attribute is staged as it is on disk. Undefined, then, if a driver cannot be
 * emptied.
 */
export function captureWorkdirAsEphemeralCommit(
  cwd: string,
  options: CheckpointWorkdirOptions = {},
): string | undefined {
  const filterArgs = options.withoutFilters ? emptiedFilterConfig(cwd) : [];
  if (!filterArgs) return undefined;
  // On every call that reads or writes the temporary index, not only on `add` and `status`:
  // `write-tree` ran a file's clean command when the file had been written less than a second
  // before (git 2.50.1; it did not two seconds after), so the filters stay emptied until the
  // commit.
  const gitArgs = [...NO_CRLF, ...filterArgs];
  const tmpIndex = path.join(os.tmpdir(), `pi-diff-index-${process.pid}-${Date.now()}`);
  const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
  const run = (args: string[], timeout = GIT_DIFF_TIMEOUT_MS): string =>
    execFileSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      timeout,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  try {
    // Seed the temp index from HEAD when one exists (empty repo: start empty).
    try {
      run([...gitArgs, "read-tree", "HEAD"]);
    } catch {
      // no HEAD yet — leave the temp index empty
    }
    // `--ignore-errors` so a git-unrepresentable working-tree path (Windows
    // reserved name) does not abort the whole capture and leave the diff view
    // silently empty. The non-zero exit it returns on a skip is swallowed here
    // only; skip safety is decided from the written tree below.
    // Snapshot before staging (spec contract 2), same as createCheckpoint.
    const expectedSnapshot = captureExpectedPaths(cwd, filterArgs);
    try {
      run([...gitArgs, "add", "-A", "--ignore-errors"]);
    } catch {
      // intentionally ignored — outcome-based skip detection follows
    }
    const tree = run([...gitArgs, "write-tree"]);
    if (!tree) return undefined;
    // Same fail-safe as createCheckpoint: if a REPRESENTABLE path was dropped
    // (not an invalid-name skip), the diff would misleadingly omit real changes
    // — return undefined and let the caller fall back. All-invalid skips proceed
    // as a partial capture with a de-duped, unobtrusive notice (spec D3).
    const skipAnalysis = analyzeSkippedPaths(expectedSnapshot, tree);
    if (skipAnalysis.hasValidSkip) return undefined;
    if (skipAnalysis.skipped.length > 0 && diffSkipWarnDeduper.shouldWarn(skipAnalysis.skipped)) {
      platform().ui.notify(
        "info",
        `Diff: ${skipAnalysis.skipped.length} path(s) git cannot store were omitted (${skipAnalysis.skipped.join(", ")}).`,
      );
    }
    let parent = "";
    try {
      parent = run(["rev-parse", "HEAD"], 3000);
    } catch {
      // empty repo without HEAD — parentless commit is fine
    }
    const parentArgs = parent ? ["-p", parent] : [];
    const sha = run([
      ...gitArgs,
      ...COMMIT_IDENTITY,
      "commit-tree",
      tree,
      ...parentArgs,
      "-m",
      "pi-diff-workdir",
    ]);
    return sha || undefined;
  } catch {
    return undefined;
  } finally {
    try {
      fs.rmSync(tmpIndex, { force: true });
    } catch {}
  }
}

export function listCheckpointDiff(
  cwd: string,
  from: CheckpointInfo,
  to: CheckpointInfo | undefined,
  options: CheckpointWorkdirOptions = {},
): CheckpointDiffEntry[] {
  // When the caller wants a "ref vs working tree" comparison, materialize
  // the working tree as an ephemeral commit and diff two commits. This is
  // the only way to include untracked files (which would otherwise appear
  // as phantom deletions in `git diff <ref>`).
  let toRef: string;
  let toRefIdForUri: string;
  let toKind: "ref" | "sha";
  if (to) {
    toRef = to.ref;
    toRefIdForUri = to.id;
    toKind = "ref";
  } else {
    const sha = captureWorkdirAsEphemeralCommit(cwd, options);
    if (!sha) return [];
    toRef = sha;
    toRefIdForUri = sha;
    toKind = "sha";
  }

  const args = [...NO_CRLF, "diff", "--name-status", "-z", ...IGNORE_FLAGS, from.ref, toRef];
  let raw: string;
  try {
    raw = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: GIT_DIFF_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: GIT_DIFF_MAX_BUFFER,
    });
  } catch {
    return [];
  }
  return parseNameStatusZ(raw, cwd, from.id, toRefIdForUri, toKind);
}

/** The most of a diff that is read as text, in bytes. */
export const CHECKPOINT_TEXT_DIFF_LIMIT_BYTES = 1024 * 1024;

export interface CheckpointTextDiffOptions {
  limitBytes?: number;
  timeoutMs?: number;
}

/**
 * The change from `from` to `to` (the working tree when `to` is undefined) as unified diff text, for
 * a face that cannot open a diff editor. `paths` limits it to those files: each is a path as git
 * lists it, never a pattern. The same flags as the file list above, so that the two agree on what
 * has changed, and `--no-ext-diff` and `--no-textconv` so that a `diff.external` or a
 * `diff.<driver>.textconv` command of the user's is not run for it (a file that only a textconv
 * command makes readable is then "Binary files differ").
 *
 * The working tree is captured without the git filters, so that no clean command of the user's
 * runs for it. A file that has a filter attribute is then read as it is on disk, and the diff of
 * it against a checkpoint is not a true one: a caller asks `pathsWithFilterAttribute` of the
 * paths first, and does not read the working tree for a path it names (nor for no paths at all).
 *
 * The output is read as it comes and git is stopped once it passes `limitBytes`, so a huge diff
 * costs the limit, not its size. The text is cut at the limit, never inside a character; exactly
 * the limit is whole. Undefined: git failed, or did not answer within `timeoutMs`.
 */
export function readCheckpointTextDiff(
  cwd: string,
  from: CheckpointInfo,
  to: CheckpointInfo | undefined,
  paths: readonly string[] | undefined,
  options: CheckpointTextDiffOptions = {},
): Promise<CheckpointTextDiff | undefined> {
  const limit = options.limitBytes ?? CHECKPOINT_TEXT_DIFF_LIMIT_BYTES;
  const timeoutMs = options.timeoutMs ?? GIT_DIFF_TIMEOUT_MS;
  let toRef: string;
  if (to) {
    toRef = to.ref;
  } else {
    const sha = captureWorkdirAsEphemeralCommit(cwd, { withoutFilters: true });
    if (!sha) return Promise.resolve(undefined);
    toRef = sha;
  }
  const args = [
    ...NO_CRLF,
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    ...IGNORE_FLAGS,
    from.ref,
    toRef,
  ];
  if (paths && paths.length > 0) args.push("--", ...paths);

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (value: CheckpointTextDiff | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const textOf = (truncated: boolean): CheckpointTextDiff => {
      const bytes = Buffer.concat(chunks);
      const end = truncated ? utf8CutPoint(bytes, limit) : bytes.length;
      return { text: bytes.subarray(0, end).toString("utf8"), truncated };
    };

    let child: ChildProcess;
    try {
      child = spawn("git", args, {
        cwd,
        env: { ...process.env, GIT_LITERAL_PATHSPECS: "1" },
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch {
      resolve(undefined);
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      finish(undefined);
    }, timeoutMs);
    child.stdout!.on("data", (chunk: Buffer) => {
      if (settled) return;
      chunks.push(chunk);
      size += chunk.length;
      if (size > limit) {
        child.kill();
        finish(textOf(true));
      }
    });
    child.stdout!.on("error", () => finish(undefined));
    child.on("error", () => finish(undefined));
    child.on("close", (code) => finish(code === 0 ? textOf(false) : undefined));
  });
}

function parseNameStatusZ(
  output: string,
  cwd: string,
  fromRefId: string,
  toRefId: string | undefined,
  toKind: "ref" | "sha",
): CheckpointDiffEntry[] {
  const tokens = output.split("\0");
  const entries: CheckpointDiffEntry[] = [];
  let i = 0;
  while (i < tokens.length) {
    const statusField = tokens[i];
    if (!statusField) {
      i++;
      continue;
    }
    const code = statusField[0];
    if (code === "R" || code === "C") {
      const oldPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      if (oldPath && newPath) {
        entries.push(buildEntry("D", oldPath, cwd, fromRefId, toRefId, toKind));
        entries.push(buildEntry("A", newPath, cwd, fromRefId, toRefId, toKind));
      }
      i += 3;
      continue;
    }
    const filePath = tokens[i + 1];
    if (filePath && (code === "A" || code === "M" || code === "D" || code === "T")) {
      entries.push(buildEntry(code, filePath, cwd, fromRefId, toRefId, toKind));
    }
    i += 2;
  }
  return entries;
}

function buildEntry(
  status: CheckpointDiffEntry["status"],
  relativePath: string,
  cwd: string,
  fromRefId: string,
  toRefId: string | undefined,
  toKind: "ref" | "sha",
): CheckpointDiffEntry {
  const leftUri = buildCheckpointUri(cwd, fromRefId, relativePath, "ref");
  const rightUri = toRefId
    ? buildCheckpointUri(cwd, toRefId, relativePath, toKind)
    : vscode.Uri.file(path.join(cwd, relativePath));
  return { path: relativePath, status, leftUri, rightUri };
}

function statusSuffix(status: CheckpointDiffEntry["status"]): string {
  switch (status) {
    case "A":
      return " (added)";
    case "D":
      return " (deleted)";
    case "T":
      return " (type changed)";
    default:
      return "";
  }
}

/**
 * Build a label URI for the multi-diff editor's file list. The path's
 * basename becomes the displayed entry name; encoding `(deleted)` /
 * `(added)` directly in the basename surfaces the lifecycle state.
 *
 * Display-only URI — the multi-diff editor reads content from the
 * original/modified URIs, never from the label URI. We therefore do
 * NOT register a content provider for the `pi-checkpoint-label` scheme.
 */
function buildLabelUri(entry: CheckpointDiffEntry): vscode.Uri {
  const decorated = `${entry.path}${statusSuffix(entry.status)}`;
  return vscode.Uri.from({
    scheme: "pi-checkpoint-label",
    path: `/${decorated}`,
  });
}

/**
 * Where a diff editor opens, decided once per call by the host.
 *
 * - `unchanged`: no options (the active group, and the focus moves to the diff).
 * - `beside-chat`: a chat editor tab is the active editor; the diff opens in the group to its right
 *   and the focus stays where it was.
 * - `active`: the chat is only in the sidebar, or an ordinary editor is active; the diff opens in
 *   the active group and the focus stays where it was.
 */
export type DiffPlacement = "unchanged" | "beside-chat" | "active";

/** The options of `vscode.diff` for a placement; undefined for `unchanged` without `extra`. */
export function diffEditorOptions(
  placement: DiffPlacement,
  extra?: { preview?: boolean },
): { viewColumn?: vscode.ViewColumn; preview?: boolean; preserveFocus?: boolean } | undefined {
  if (placement === "unchanged") return extra;
  return {
    ...extra,
    viewColumn: placement === "beside-chat" ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
    preserveFocus: true,
  };
}

function openDiffEditor(
  entry: CheckpointDiffEntry,
  title: string,
  options: ReturnType<typeof diffEditorOptions>,
): Thenable<unknown> {
  return options === undefined
    ? vscode.commands.executeCommand("vscode.diff", entry.leftUri, entry.rightUri, title)
    : vscode.commands.executeCommand("vscode.diff", entry.leftUri, entry.rightUri, title, options);
}

/** The group made ready for a multi-file diff: `group` is the active one beside the chat, `created` is one this call made. */
interface PreparedGroup {
  group?: vscode.TabGroup;
  created?: vscode.TabGroup;
}

export async function openSingleFileDiff(
  entry: CheckpointDiffEntry,
  title: string,
  placement: DiffPlacement = "unchanged",
): Promise<void> {
  await openDiffEditor(
    entry,
    `${title}${statusSuffix(entry.status)}`,
    diffEditorOptions(placement),
  );
}

const MAX_AUTO_DIFF_TABS = 8;

export async function openMultiFileDiff(
  entries: CheckpointDiffEntry[],
  title: string,
  placement: DiffPlacement = "unchanged",
): Promise<void> {
  // Group to the right of the chat, made (or reused) before `vscode.changes` opens: that command
  // takes no position, and opens in the active group. Set only by `tryOpenMultiDiffEditor`.
  const prepared: PreparedGroup = {};
  // Whether a diff editor command finished. An empty group is closed only when none did: the tab
  // count alone does not say that nothing opened, as when the extension's view of the tabs is behind.
  let opened = false;
  try {
    // Best UX: multi-diff editor (single tab listing every changed file
    // with inline diffs). Reload-restore safety relies on
    // `activationEvents: ["*"]` in package.json — the content provider is
    // registered eagerly on startup, before VSCode tries to resolve the
    // restored `pi-checkpoint:/...` URIs.
    if (await tryOpenMultiDiffEditor(entries, title, placement, prepared)) {
      opened = true;
      return;
    }

    // The group the fallbacks open in: the prepared one is the active group, so they open there.
    const fallback: DiffPlacement = prepared.group ? "active" : placement;

    // Fallback A: per-file diff editor (persistent tabs so multiple files
    // are not collapsed into a single preview slot).
    if (entries.length <= MAX_AUTO_DIFF_TABS) {
      for (const entry of entries) {
        await openDiffEditor(
          entry,
          `${title} — ${entry.path}${statusSuffix(entry.status)}`,
          diffEditorOptions(fallback, { preview: false }),
        );
        opened = true;
      }
      return;
    }

    // Fallback B: too many to auto-open — let the user pick one at a time.
    const items = entries.map((e) => ({
      label: e.path,
      description: `[${e.status}]`,
      entry: e,
    }));
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: `${title} — pick a file to diff (${entries.length} changed)`,
      matchOnDescription: true,
    });
    if (!picked) return;
    await openSingleFileDiff(picked.entry, `${title} — ${picked.entry.path}`, fallback);
    opened = true;
  } finally {
    if (!opened) await closeIfEmpty(prepared.created);
  }
}

/**
 * Make the group to the right of the active one the active group: reuse it when there is one, make
 * one when there is not. `newGroupRight` does not always activate the group it makes (observed with
 * the focus in the sidebar), so `focusRightGroup` follows it; where `newGroupRight` did activate
 * it, `focusRightGroup` finds no group to its right and does nothing.
 */
async function prepareGroupBesideChat(prepared: PreparedGroup): Promise<void> {
  const groups = vscode.window.tabGroups;
  const chat = groups.activeTabGroup;
  const before = new Set<vscode.TabGroup>(groups.all);
  const hasRight = groups.all.some((g) => g.viewColumn > chat.viewColumn);
  if (!hasRight) {
    await vscode.commands.executeCommand("workbench.action.newGroupRight");
    prepared.created = groups.all.find((g) => !before.has(g));
  }
  await vscode.commands.executeCommand("workbench.action.focusRightGroup");
  const active = groups.activeTabGroup;
  if (active.viewColumn > chat.viewColumn) prepared.group = active;
}

/** Close a group this module made when nothing opened in it. */
async function closeIfEmpty(group: vscode.TabGroup | undefined): Promise<void> {
  if (!group || group.tabs.length > 0 || !vscode.window.tabGroups.all.includes(group)) return;
  try {
    await vscode.window.tabGroups.close(group);
  } catch {
    // The group is left as it is.
  }
}

async function tryOpenMultiDiffEditor(
  entries: CheckpointDiffEntry[],
  title: string,
  placement: DiffPlacement,
  prepared: PreparedGroup,
): Promise<boolean> {
  // Per VSCode source (src/vs/workbench/browser/parts/editor/editorCommands.ts):
  //   vscode.changes(title, resources: [label, original, modified][])
  // Each tuple supplies a label URI (drives the file-list display incl.
  // our `(deleted)` / `(added)` suffix) plus the original / modified URIs.
  let cmds: string[];
  try {
    cmds = await vscode.commands.getCommands(true);
  } catch {
    return false;
  }
  if (!cmds.includes("vscode.changes")) return false;
  try {
    if (placement === "beside-chat") await prepareGroupBesideChat(prepared);
    const resources: [vscode.Uri, vscode.Uri, vscode.Uri][] = entries.map((e) => [
      buildLabelUri(e),
      e.leftUri,
      e.rightUri,
    ]);
    await vscode.commands.executeCommand("vscode.changes", title, resources);
    return true;
  } catch {
    return false;
  }
}

// `tryOpenMultiDiffEditor` was removed: see comment in openMultiFileDiff
// for the rationale (multi-diff editor tabs persist across reloads and
// trigger an extension-host cascade failure when our content provider
// hasn't registered yet at restore time).
