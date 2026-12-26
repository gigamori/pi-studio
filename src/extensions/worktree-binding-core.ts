import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import { LINEAGE_CUSTOM_TYPE } from "@gigamori/pi-child-session-core";
import { resolveReadPath } from "./tool-path.ts";

// Leaf module: no `vscode` import and no `platform()` call. ChatCore (check-web-graph) imports it.

/** customType of the session-file entry that binds a session to a worktree. */
export const WORKTREE_BINDING_CUSTOM_TYPE = "pi-studio-worktree";

/** customType of the message that tells the model the binding changed (`before_agent_start`). */
export const WORKTREE_BINDING_CHANGE_CUSTOM_TYPE = "pi-studio-worktree-change";

/** `root` is B, the realpath of the worktree root; `commonDir` is K, its common git dir. */
export type WorktreeBindingData = { root: string; commonDir: string } | { root: null };

export type BindingStopCause =
  | "root-missing"
  | "not-a-worktree"
  | "common-dir-mismatch"
  | "fs-error"
  | "parent-unknown";

export type BindingState =
  | { kind: "none" }
  | { kind: "bound"; root: string; commonDir: string; gitDir: string; branch: string | undefined }
  | {
      kind: "stopped";
      root: string | undefined;
      commonDir: string | undefined;
      cause: BindingStopCause;
    };

/** The read-only slice of a pi `SessionManager` the binding reads. */
export interface BindingEntrySource {
  getEntries(): readonly { type: string; customType?: string; data?: unknown }[];
}

/** The slice of a pi `SessionManager` a new session needs to take a binding over. */
export interface BindingEntrySink extends BindingEntrySource {
  appendCustomEntry(customType: string, data?: unknown): string;
}

export interface WorktreeFsStat {
  isDirectory(): boolean;
  isFile(): boolean;
  mtimeMs: number;
}

/**
 * The file-system reads the binding makes, replaceable so a test can make one fail (EPERM on a
 * parent directory). Every function throws the way `node:fs` does.
 */
export interface WorktreeFsIo {
  realpath(path: string): string;
  stat(path: string): WorktreeFsStat;
  readFile(path: string): string;
  readdir(path: string): string[];
  /**
   * `lstat`: the probe the file tools' path resolution makes (`resolveReadPath`). Optional so an io
   * that does not model it keeps probing the real file system there.
   */
  lstat?(path: string): WorktreeFsStat;
}

export const defaultWorktreeFsIo: WorktreeFsIo = {
  realpath: (path) => nodeFs.realpathSync.native(path),
  stat: (path) => nodeFs.statSync(path),
  readFile: (path) => nodeFs.readFileSync(path, "utf8"),
  readdir: (path) => nodeFs.readdirSync(path),
  lstat: (path) => nodeFs.lstatSync(path),
};

const WIN32 = process.platform === "win32";

/** A path in the spelling used to compare two paths: `/` separators, no trailing `/`, lower case on win32. */
export function comparablePath(path: string): string {
  let text = path.replace(/\\/g, "/");
  while (text.length > 1 && text.endsWith("/") && !/^[A-Za-z]:\/$/.test(text)) {
    text = text.slice(0, -1);
  }
  return WIN32 ? text.toLowerCase() : text;
}

export function isSamePath(a: string, b: string): boolean {
  return comparablePath(a) === comparablePath(b);
}

/** True when `child` is `parent` or lies under it. */
export function isPathWithin(child: string, parent: string): boolean {
  const c = comparablePath(child);
  const p = comparablePath(parent);
  if (c === p) return true;
  return c.startsWith(p.endsWith("/") ? p : `${p}/`);
}

type BindingEntry = { type: string; customType?: string; data?: unknown };

function isBindingData(value: unknown): value is WorktreeBindingData {
  if (typeof value !== "object" || value === null) return false;
  const root = (value as { root?: unknown }).root;
  if (root === null) return true;
  return (
    typeof root === "string" && typeof (value as { commonDir?: unknown }).commonDir === "string"
  );
}

/**
 * The binding the entries in this order give: the last `pi-studio-worktree` entry of the list
 * decides, wherever it sits in the session tree. `undefined` means no entry (or none that parses).
 */
export function readBindingEntry(
  entries: readonly BindingEntry[],
): WorktreeBindingData | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.type !== "custom" || entry.customType !== WORKTREE_BINDING_CUSTOM_TYPE) continue;
    if (isBindingData(entry.data)) return entry.data;
  }
  return undefined;
}

/**
 * The binding of a session: the last entry of the whole session file counts, including entries on
 * other branches, so going back on `/tree` does not change which worktree the session is bound to.
 */
export function readSessionBinding(source: BindingEntrySource): WorktreeBindingData | undefined {
  return readBindingEntry(source.getEntries());
}

/** `{ root: null }`, a missing entry and a malformed one all mean "not bound". */
export function isBound(
  data: WorktreeBindingData | undefined,
): data is { root: string; commonDir: string } {
  return data !== undefined && data.root !== null;
}

export function isSameBinding(
  a: WorktreeBindingData | undefined,
  b: WorktreeBindingData | undefined,
): boolean {
  if (!isBound(a) || !isBound(b)) return !isBound(a) && !isBound(b);
  return a.root === b.root && a.commonDir === b.commonDir;
}

/**
 * Make `to` carry the binding `from` has. Nothing is written when `to` already has the same
 * effective binding. A fork copies only the entries up to the fork point, so a binding set after
 * that point, or removed after it, is missing from `to` and is written here.
 */
export function inheritWorktreeBinding(from: BindingEntrySource, to: BindingEntrySink): boolean {
  const wanted = readSessionBinding(from);
  if (isSameBinding(wanted, readSessionBinding(to))) return false;
  to.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, isBound(wanted) ? wanted : { root: null });
  return true;
}

/**
 * Whether the entries carry a `session-lineage` entry of kind `handoff`, the one `/handoff` writes
 * into the new session before it is created. Only such a session takes over the binding of the
 * session it came from.
 */
export function startedByHandoff(entries: readonly BindingEntry[]): boolean {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.type !== "custom" || entry.customType !== LINEAGE_CUSTOM_TYPE) continue;
    const kind = (entry.data as { kind?: unknown } | null | undefined)?.kind;
    if (kind === "handoff") return true;
  }
  return false;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null
    ? (error as { code?: string }).code
    : undefined;
}

function isAbsentError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

export interface WorkTree {
  /** The worktree root, as the realpath spells it. */
  root: string;
  /** `<root>/.git` when it is a directory, else the directory the `.git` file points to. */
  gitDir: string;
  /** K: the common git dir all worktrees of the repository share. */
  commonDir: string;
}

export type FoundWorkTree =
  | { kind: "tree"; tree: WorkTree; resolved: string }
  | { kind: "repo-internal"; tree: WorkTree; resolved: string }
  | { kind: "none" }
  | { kind: "error"; error: unknown };

function tryRealpath(path: string, io: WorktreeFsIo): string {
  try {
    return io.realpath(path);
  } catch {
    return path;
  }
}

function readGitPointer(file: string, io: WorktreeFsIo): string | undefined {
  try {
    const first = io.readFile(file).split("\n")[0] ?? "";
    const match = /^gitdir:\s*(.+?)\s*$/.exec(first);
    return match?.[1];
  } catch {
    return undefined;
  }
}

function commonDirOf(gitDir: string, io: WorktreeFsIo): string {
  try {
    const text = io.readFile(nodePath.join(gitDir, "commondir")).split("\n")[0]?.trim();
    if (text) return tryRealpath(nodePath.resolve(gitDir, text), io);
  } catch {
    // No `commondir` file: gitDir is its own common dir.
  }
  return gitDir;
}

/**
 * The worktree whose root is exactly `dir` (a `.git` directory or `.git` file sits in it), or
 * `undefined` when `dir` has no `.git` of its own.
 */
export function readWorkTreeRoot(
  dir: string,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): WorkTree | undefined {
  const dotGit = nodePath.join(dir, ".git");
  const stat = io.stat(dotGit);
  if (stat.isDirectory()) {
    const gitDir = dotGit;
    return { root: dir, gitDir, commonDir: commonDirOf(gitDir, io) };
  }
  if (stat.isFile()) {
    const pointer = readGitPointer(dotGit, io);
    if (pointer === undefined) return undefined;
    const gitDir = tryRealpath(nodePath.resolve(dir, pointer), io);
    return { root: dir, gitDir, commonDir: commonDirOf(gitDir, io) };
  }
  return undefined;
}

/**
 * Which worktree a path belongs to (`resolved` is the path in the realpath spelling, so a caller
 * can take its position inside `tree.root`): the path (or, when it does not exist, its nearest existing
 * ancestor) is resolved with realpath, then each directory upward is checked for a `.git`. A
 * path under K or on a worktree root's `.git` is `repo-internal`: shared repository content that
 * belongs to no worktree. A failure other than ENOENT/ENOTDIR is `error`.
 */
export function findWorkTree(path: string, io: WorktreeFsIo = defaultWorktreeFsIo): FoundWorkTree {
  let existing = nodePath.resolve(path);
  let real: string;
  for (;;) {
    try {
      real = io.realpath(existing);
      break;
    } catch (error) {
      if (!isAbsentError(error)) return { kind: "error", error };
      const parent = nodePath.dirname(existing);
      if (parent === existing) return { kind: "none" };
      existing = parent;
    }
  }
  const remainder = nodePath.relative(existing, nodePath.resolve(path));
  const resolved = remainder ? nodePath.join(real, remainder) : real;

  let level = real;
  try {
    if (!io.stat(real).isDirectory()) level = nodePath.dirname(real);
  } catch (error) {
    if (!isAbsentError(error)) return { kind: "error", error };
  }
  for (;;) {
    let tree: WorkTree | undefined;
    try {
      tree = readWorkTreeRoot(level, io);
    } catch (error) {
      if (!isAbsentError(error)) return { kind: "error", error };
    }
    if (tree) {
      const internal =
        isPathWithin(resolved, tree.commonDir) ||
        isSamePath(resolved, nodePath.join(tree.root, ".git"));
      return { kind: internal ? "repo-internal" : "tree", tree, resolved };
    }
    const parent = nodePath.dirname(level);
    if (parent === level) return { kind: "none" };
    level = parent;
  }
}

export type BindingValidation =
  | { ok: true; tree: WorkTree }
  | { ok: false; cause: BindingStopCause };

/**
 * Whether a recorded binding can still be used: B exists, is the root of a worktree of its own
 * (a leftover directory inside another repository does not count), and the common dir computed
 * from it is still K.
 */
export function validateBinding(
  data: { root: string; commonDir: string },
  io: WorktreeFsIo = defaultWorktreeFsIo,
): BindingValidation {
  let real: string;
  try {
    real = io.realpath(data.root);
  } catch (error) {
    return { ok: false, cause: isAbsentError(error) ? "root-missing" : "fs-error" };
  }
  let tree: WorkTree | undefined;
  try {
    tree = readWorkTreeRoot(real, io);
  } catch (error) {
    return { ok: false, cause: isAbsentError(error) ? "not-a-worktree" : "fs-error" };
  }
  if (!tree) return { ok: false, cause: "not-a-worktree" };
  if (!isSamePath(tree.commonDir, data.commonDir))
    return { ok: false, cause: "common-dir-mismatch" };
  return { ok: true, tree };
}

/**
 * The branch a worktree has checked out, read from its `HEAD` (no process is started).
 * A detached HEAD reads as `detached <short hash>`; an unreadable `HEAD` as `undefined`.
 */
export function readBranch(
  gitDir: string,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): string | undefined {
  let head: string;
  try {
    head = (io.readFile(nodePath.join(gitDir, "HEAD")).split("\n")[0] ?? "").trim();
  } catch {
    return undefined;
  }
  const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
  if (ref) return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
  return /^[0-9a-f]{7,}$/i.test(head) ? `detached ${head.slice(0, 7)}` : undefined;
}

/**
 * The state of a session's binding, read from its entries on every call so a binding written
 * since the last call takes effect at once. A session with no binding costs one pass over the
 * entries and no file-system access.
 */
export function resolveBindingState(
  source: BindingEntrySource,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): BindingState {
  return resolveBindingStateOfData(readSessionBinding(source), io);
}

/**
 * The state a recorded binding gives now: validated against the file system on every call. A
 * child session holds the binding it took from its parent as data and resolves it here, so B
 * going missing after the child started still stops the child.
 */
export function resolveBindingStateOfData(
  data: WorktreeBindingData | undefined,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): BindingState {
  if (!isBound(data)) return { kind: "none" };
  const checked = validateBinding(data, io);
  if (!checked.ok) {
    return { kind: "stopped", root: data.root, commonDir: data.commonDir, cause: checked.cause };
  }
  return {
    kind: "bound",
    root: data.root,
    commonDir: data.commonDir,
    gitDir: checked.tree.gitDir,
    branch: readBranch(checked.tree.gitDir, io),
  };
}

/**
 * The state of a child whose parent's binding cannot be found: every call into any repository's
 * worktree is stopped (the repository is not known either).
 */
export const PARENT_UNKNOWN_STATE: BindingState = {
  kind: "stopped",
  root: undefined,
  commonDir: undefined,
  cause: "parent-unknown",
};

/** The `[worktree]` line `before_agent_start` appends to the system prompt (section 3.1 of the spec). */
export function renderBindingLine(state: { root: string; branch: string | undefined }): string {
  const { root, branch } = state;
  return (
    `[worktree] This session is bound to ${root} (branch ${branch ?? "unknown"}). ` +
    `Relative paths in file tools and shell commands resolve in ${root}. ` +
    "Paths into other checkouts of this repository are redirected to the same place in " +
    `${root}. ` +
    "When you write an instruction that starts a new session to continue this work, begin its " +
    `first line with wt:${root} so that session binds to this worktree.`
  );
}

type ConversationEntry = BindingEntry & { id?: string; message?: { role?: string } };

function isConversationMessage(entry: ConversationEntry, roles: readonly string[]): boolean {
  return entry.type === "message" && roles.includes(entry.message?.role ?? "");
}

/**
 * The `[worktree] binding changed` text for the prompt about to start, or `undefined`. It is
 * owed when all of these hold: the effective entry E is on the active branch; no user message
 * follows E there (so it is said once, for the first prompt after the change); a conversation
 * precedes E there (a session created with a binding, by `/handoff` or fork of nothing, says nothing);
 * and the entry before E in file order gave a different root.
 */
export function describeBindingChange(
  allEntries: readonly ConversationEntry[],
  getActiveBranch: () => readonly ConversationEntry[],
): string | undefined {
  let effectiveIndex = -1;
  for (let index = allEntries.length - 1; index >= 0; index--) {
    const entry = allEntries[index]!;
    if (
      entry.type === "custom" &&
      entry.customType === WORKTREE_BINDING_CUSTOM_TYPE &&
      isBindingData(entry.data)
    ) {
      effectiveIndex = index;
      break;
    }
  }
  if (effectiveIndex < 0) return undefined;
  const effective = allEntries[effectiveIndex]!;
  const activeBranch = getActiveBranch();
  const position = activeBranch.findIndex(
    (entry) => entry.id !== undefined && entry.id === effective.id,
  );
  if (position < 0) return undefined;
  if (activeBranch.slice(position + 1).some((entry) => isConversationMessage(entry, ["user"]))) {
    return undefined;
  }
  if (
    !activeBranch
      .slice(0, position)
      .some((entry) => isConversationMessage(entry, ["user", "assistant"]))
  ) {
    return undefined;
  }
  const after = (effective.data as WorktreeBindingData).root ?? "none";
  const before = readBindingEntry(allEntries.slice(0, effectiveIndex));
  const beforeRoot = before?.root ?? "none";
  if (beforeRoot === after) return undefined;
  return `[worktree] binding changed: ${beforeRoot} → ${after}`;
}

export type BindTarget =
  | {
      ok: true;
      data: WorktreeBindingData;
      /** The branch B has checked out; `undefined` for `none` or an unreadable HEAD. */
      branch: string | undefined;
      /** B is a worktree of R's own repository (K is the one R sits in): the human is asked first. */
      ownRepo: boolean;
    }
  | { ok: false; reason: string };

function stripQuotes(text: string): string {
  const first = text[0];
  if (text.length >= 2 && (first === '"' || first === "'") && text.endsWith(first)) {
    return text.slice(1, -1);
  }
  return text;
}

/**
 * What `/worktree <arg>` binds to. `none` unbinds. Anything else is a path (`cwd` is R, a relative
 * path resolves there, and the file tools' path forms work: `/c/x`, `~`; a leading `@` is part
 * of the name, and the directory is the first spelling that names an entry, as for `ls`): it must exist,
 * its realpath must be R's realpath or lie under it, and it must be the root of a git worktree
 * itself (the main checkout and linked worktrees both qualify). `ownRepo` says whether B belongs
 * to the repository R itself is in, for the confirmation the caller owes.
 */
export function resolveBindTarget(
  arg: string,
  cwd: string,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): BindTarget {
  const text = stripQuotes(arg.trim());
  if (text === "") return { ok: false, reason: "Specify a path or none." };
  if (text === "none") {
    return { ok: true, data: { root: null }, branch: undefined, ownRepo: false };
  }
  const absolute = resolveReadPath(text, cwd);
  let realCwd: string;
  try {
    realCwd = io.realpath(cwd);
  } catch (error) {
    return {
      ok: false,
      reason: `Cannot resolve the working directory ${cwd}: ${describeFsError(error)}`,
    };
  }
  let real: string;
  try {
    real = io.realpath(absolute);
  } catch (error) {
    return {
      ok: false,
      reason: isAbsentError(error)
        ? `${absolute} does not exist.`
        : `Cannot resolve ${absolute}: ${describeFsError(error)}`,
    };
  }
  if (!isPathWithin(real, realCwd)) {
    return {
      ok: false,
      reason: `${real} is not under this session's working directory ${realCwd}. Only a worktree under the working directory can be bound.`,
    };
  }
  let tree: WorkTree | undefined;
  try {
    tree = io.stat(real).isDirectory() ? readWorkTreeRoot(real, io) : undefined;
  } catch (error) {
    if (!isAbsentError(error)) {
      return { ok: false, reason: `Cannot inspect ${real}: ${describeFsError(error)}` };
    }
  }
  if (!tree) {
    return {
      ok: false,
      reason: `${real} is not the root of a git worktree. Specify the root of a worktree.`,
    };
  }
  const own = findWorkTree(realCwd, io);
  const ownRepo = own.kind === "none" ? false : own.kind === "error" || isSameCommonDir(own, tree);
  return {
    ok: true,
    data: { root: real, commonDir: tree.commonDir },
    branch: readBranch(tree.gitDir, io),
    ownRepo,
  };
}

function isSameCommonDir(own: FoundWorkTree, tree: WorkTree): boolean {
  return (
    (own.kind === "tree" || own.kind === "repo-internal") &&
    isSamePath(own.tree.commonDir, tree.commonDir)
  );
}

function describeFsError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const OWN_REPO_TITLE = "Bind this chat to a worktree of this repository?";

/** The caution a human confirms when B is a worktree of the repository the session itself runs in. */
export function ownRepoMessage(data: WorktreeBindingData): string {
  return (
    `${data.root ?? ""} is a worktree of the repository this session runs in. Once bound, reads, writes and shell references to every path in this repository's worktree` +
    " (untracked and ignored files included, and project resources such as skills) go to the same place in the bound worktree." +
    " Files missing there cannot be read. Paths into other repositories nested inside this one are not redirected."
  );
}

/**
 * What a human is told once a request to change the binding came to `outcome` (the same words for
 * `/worktree` and the command palette). `thisMessage` is for the `wt:` line: a binding it writes at
 * once already applies to the message the line came with.
 */
export function describeBindingOutcome(
  outcome: "written" | "deferred" | "unavailable",
  target: { data: WorktreeBindingData; branch: string | undefined },
  options: { thisMessage?: boolean } = {},
): { level: "info" | "error"; message: string } {
  if (outcome === "unavailable") {
    return { level: "error", message: "[worktree] Could not change the binding of this session." };
  }
  const destination =
    target.data.root === null
      ? undefined
      : `${target.data.root} (branch ${target.branch ?? "unknown"})`;
  const message =
    outcome === "deferred"
      ? destination === undefined
        ? "[worktree] Will unbind after the current turn."
        : `[worktree] Will bind to ${destination} after the current turn.`
      : `${destination === undefined ? "[worktree] Unbound." : `[worktree] Bound to ${destination}.`} ${
          options.thisMessage === true
            ? "Takes effect from this message."
            : "Takes effect from the next prompt."
        }`;
  return { level: "info", message };
}

// ---------------------------------------------------------------------------------------------
// `bind_worktree`, the agent's way to change the binding (spec section 6, D3)
// ---------------------------------------------------------------------------------------------

/**
 * The main checkout of the repository whose common git dir is `commonDir` (K): K's parent when K
 * is `<root>/.git` and that parent is a worktree root of K. `undefined` for any other shape (a
 * bare repository, a submodule's git dir under `.git/modules`), where calls into the repository's
 * own paths have no main checkout to land in.
 */
export function mainCheckoutOf(
  commonDir: string,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): string | undefined {
  if (nodePath.basename(commonDir) !== ".git") return undefined;
  const dir = nodePath.dirname(commonDir);
  try {
    const tree = readWorkTreeRoot(dir, io);
    return tree !== undefined && isSamePath(tree.commonDir, commonDir) ? dir : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether `root` is a repository's main checkout: its git dir is its common git dir (a linked
 * worktree's git dir is `<K>/worktrees/<name>`). A repository with a single working tree, a
 * submodule's checkout for one, counts as a main checkout.
 */
export function isMainCheckout(root: string, io: WorktreeFsIo = defaultWorktreeFsIo): boolean {
  try {
    const tree = readWorkTreeRoot(root, io);
    return tree !== undefined && isSamePath(tree.gitDir, tree.commonDir);
  } catch {
    return false;
  }
}

export type BindAction = "bind" | "rebind" | "unbind";

/** The reasons `bind_worktree` asks the user first. */
export type ConfirmTrigger = "own-repo" | "main-checkout" | "shared-target" | "leaving-uncommitted";

export const BIND_TITLES: Record<BindAction, string> = {
  bind: "Bind this chat to a worktree?",
  rebind: "Switch this chat to another worktree?",
  unbind: "Unbind this chat from its worktree?",
};

/** A place where calls into a repository land, and the uncommitted changes there. */
export interface Workplace {
  /** `undefined`: the repository has no main checkout (`mainCheckoutOf`). */
  path: string | undefined;
  /** `undefined`: not counted (git failed or timed out, no such place, a stopped binding's root). */
  uncommitted: number | undefined;
}

/** One repository's places before and after the change. */
export interface WorkplaceChange {
  before: Workplace;
  after: Workplace;
}

/**
 * Where the calls into each repository involved land before and after the change (02a DR-3, 01a
 * DR-5). No binding: the repository's main checkout. A binding: its root. Moving within one
 * repository is one pair; moving to another repository is two (the repository left, then the one
 * entered); unbinding is one pair. Places are not counted here.
 */
export function planWorkplaces(
  state: BindingState,
  target: { root: string; commonDir: string } | null,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): { before: string | undefined; after: string | undefined }[] {
  const mainOf = (commonDir: string | undefined): string | undefined =>
    commonDir === undefined ? undefined : mainCheckoutOf(commonDir, io);
  if (target === null) {
    return state.kind === "none" ? [] : [{ before: state.root, after: mainOf(state.commonDir) }];
  }
  if (state.kind === "none") return [{ before: mainOf(target.commonDir), after: target.root }];
  if (state.commonDir !== undefined && isSamePath(state.commonDir, target.commonDir)) {
    return [{ before: state.root, after: target.root }];
  }
  return [
    { before: state.root, after: mainOf(state.commonDir) },
    { before: mainOf(target.commonDir), after: target.root },
  ];
}

/**
 * Count the uncommitted changes of every place in `plan`. A place is counted once however many
 * pairs it is in. `uncountable` (a stopped binding's root, which is not what was bound any more)
 * and a place with no path are not counted. A `count` that throws or returns `undefined` leaves
 * that place unknown.
 */
export async function measureWorkplaces(
  plan: { before: string | undefined; after: string | undefined }[],
  uncountable: string | undefined,
  count: (root: string) => Promise<number | undefined>,
): Promise<WorkplaceChange[]> {
  const counts = new Map<string, Promise<number | undefined>>();
  const countOf = (path: string | undefined): Promise<number | undefined> => {
    if (path === undefined || (uncountable !== undefined && isSamePath(path, uncountable))) {
      return Promise.resolve(undefined);
    }
    const key = comparablePath(path);
    let pending = counts.get(key);
    if (!pending) {
      pending = (async () => {
        try {
          return await count(path);
        } catch {
          return undefined;
        }
      })();
      counts.set(key, pending);
    }
    return pending;
  };
  return Promise.all(
    plan.map(async (pair) => {
      const [before, after] = await Promise.all([countOf(pair.before), countOf(pair.after)]);
      return {
        before: { path: pair.before, uncommitted: before },
        after: { path: pair.after, uncommitted: after },
      };
    }),
  );
}

/**
 * Which of the four cases (02a M1) ask the user first; none means the change is made and the user
 * is told afterwards. `target` is absent when unbinding. `leaving.from` is true when the session is
 * bound or stopped (an unbinding or a switch); `leaving.uncommitted` is the count at the place left
 * (`undefined`: not counted, which asks, like a count above 0).
 */
export function confirmTriggers(input: {
  target: { ownRepo: boolean; mainCheckout: boolean } | undefined;
  others: { count: number; unreadable: number };
  leaving: { from: boolean; uncommitted: number | undefined };
}): ConfirmTrigger[] {
  const triggers: ConfirmTrigger[] = [];
  const { target, others, leaving } = input;
  if (target?.ownRepo) triggers.push("own-repo");
  if (target?.mainCheckout) triggers.push("main-checkout");
  if (target && (others.count > 0 || others.unreadable > 0)) triggers.push("shared-target");
  if (leaving.from && leaving.uncommitted !== 0) triggers.push("leaving-uncommitted");
  return triggers;
}

function formatCount(count: number | undefined): string {
  if (count === undefined) return "uncommitted changes unknown";
  return `${count} uncommitted change${count === 1 ? "" : "s"}`;
}

function formatWorkplace(place: Workplace): string {
  return `${place.path ?? "no main checkout"} (${formatCount(place.uncommitted)})`;
}

/** The before and after lines, one pair per repository involved. */
export function describeWorkplaces(changes: readonly WorkplaceChange[]): string[] {
  const lines: string[] = [];
  changes.forEach((change, index) => {
    const part = changes.length > 1 ? ` (repository ${index + 1} of ${changes.length})` : "";
    lines.push(
      `Before${part}: ${formatWorkplace(change.before)}`,
      `After${part}: ${formatWorkplace(change.after)}`,
    );
  });
  return lines;
}

/** Which kind of child a lineage entry says a child session is. */
export type BoundChildKind = "subagent" | "skill-fork";

/** A session of this window bound to a root: main or child, and for a child what its lineage records. */
export interface BoundSession {
  sessionId: string;
  kind: "main" | "child";
  /** A child's `parentSessionId` from its lineage entry; absent when it has none. */
  parentId?: string;
  /** A child's lineage `kind`; absent when it has no lineage entry. */
  childKind?: BoundChildKind;
}

/** The other sessions of this window that hold a root: who they are, and how many could not be read. */
export interface OtherSessions {
  count: number;
  unreadable: number;
  sessions: readonly BoundSession[];
}

/** `label` of a session id as the host shows it; `undefined` when the host cannot say. */
export type SessionLabel = (sessionId: string) => string | undefined;

function shortId(sessionId: string): string {
  return sessionId.slice(0, 8);
}

function describeMainSession(sessionId: string, label: SessionLabel | undefined): string {
  const name = label?.(sessionId);
  return name === undefined ? `session ${shortId(sessionId)}` : `chat "${name}"`;
}

function describeBoundSession(session: BoundSession, label: SessionLabel | undefined): string {
  if (session.kind === "main") return describeMainSession(session.sessionId, label);
  const what =
    session.childKind === "subagent"
      ? "a subagent"
      : session.childKind === "skill-fork"
        ? "a skill-fork child"
        : "a child session";
  return session.parentId === undefined
    ? `${what} whose parent is not recorded`
    : `${what} of ${describeMainSession(session.parentId, label)}`;
}

/**
 * The other sessions of this window that hold the target, one per line, then how many could not be
 * read. A main session shows as the host's label of it (the tab name); a child by its kind and its
 * parent's label. An id the host cannot label shows as its first 8 characters.
 */
export function describeOtherSessions(
  root: string,
  others: OtherSessions,
  label?: SessionLabel,
): string | undefined {
  const lines: string[] = [];
  if (others.sessions.length > 0) {
    lines.push(`Other sessions of this window are already bound to ${root}:`);
    for (const session of others.sessions) lines.push(`- ${describeBoundSession(session, label)}`);
  }
  if (others.unreadable > 0) {
    const plural = others.unreadable === 1;
    lines.push(
      `${others.unreadable} other session${plural ? "" : "s"} in this window could not be read and may be bound to it.`,
    );
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/** What the change does, in a sentence (the first line of the confirmation and of the notice). */
export function describeBindAction(
  action: BindAction,
  from: string | undefined,
  to: string | undefined,
  branch: string | undefined,
): string {
  const where = `${to ?? ""} (branch ${branch ?? "unknown"})`;
  if (action === "bind") return `Bind this chat to ${where}`;
  if (action === "rebind") return `Switch this chat from ${from ?? "(unknown)"} to ${where}`;
  return `Unbind this chat from ${from ?? "(unknown)"}`;
}

export interface BindingChangePlan {
  action: BindAction;
  reason: string;
  from: string | undefined;
  to: string | undefined;
  branch: string | undefined;
  changes: readonly WorkplaceChange[];
  /** The target as `resolveBindTarget` returned it; absent when unbinding. */
  data?: WorktreeBindingData;
  others: OtherSessions;
  /** How the host names a session in the list of `others`; ids show shortened without it. */
  label?: SessionLabel;
}

/** The text of the confirmation: the change, the model's reason, both places, and why it asks. */
export function bindConfirmMessage(
  plan: BindingChangePlan,
  triggers: readonly ConfirmTrigger[],
): string {
  const lines = [
    describeBindAction(plan.action, plan.from, plan.to, plan.branch),
    `Reason: ${plan.reason}`,
    ...describeWorkplaces(plan.changes),
  ];
  for (const trigger of triggers) {
    if (trigger === "own-repo" && plan.data) lines.push(ownRepoMessage(plan.data));
    if (trigger === "main-checkout") {
      lines.push(`${plan.to ?? ""} is the main checkout of its repository, not a linked worktree.`);
    }
    if (trigger === "shared-target" && plan.to !== undefined) {
      const text = describeOtherSessions(plan.to, plan.others, plan.label);
      if (text) lines.push(text);
    }
    if (trigger === "leaving-uncommitted") {
      const left = plan.changes[0]?.before;
      lines.push(
        left?.uncommitted === undefined
          ? `The uncommitted changes in ${plan.from ?? "the worktree left"} could not be counted; they stay there.`
          : `${plan.from ?? "The worktree left"} has ${formatCount(left.uncommitted)}, which stay there.`,
      );
    }
  }
  return lines.join("\n");
}

/** What the user is told when the change was made without asking (02a M1). */
export function bindNotice(plan: BindingChangePlan): string {
  return [
    `[worktree] The agent changed this chat's binding. ${describeBindAction(plan.action, plan.from, plan.to, plan.branch)}.`,
    `Reason: ${plan.reason}`,
    ...describeWorkplaces(plan.changes),
  ].join("\n");
}

/** What the model reads about the binding after a failed change: the binding as it still is. */
export function describeBindingForModel(state: BindingState): string {
  if (state.kind === "none") return "this chat is not bound";
  if (state.kind === "bound") return `bound to ${state.root}`;
  return `bound to ${state.root ?? "(unknown)"}, which was not found`;
}

/**
 * The reason of a call stopped because a `bind_worktree` earlier in the same assistant message did
 * not take effect (02a DR-2). Only `bind_worktree` failures stop later calls.
 */
export function laterCallsBlockedReason(current: string): string {
  return (
    `[worktree] This call was not run: a \`bind_worktree\` call earlier in the same message did not take effect, ` +
    `so the binding is unchanged (${current}). Read its result and decide again.`
  );
}
