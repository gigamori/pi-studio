import * as nodePath from "node:path";
import { normalizeWindowsShellPath, expandToolPath, resolveToolPath } from "./tool-path.ts";
import {
  comparablePath,
  defaultWorktreeFsIo,
  findWorkTree,
  isPathWithin,
  isSamePath,
  type BindingState,
  type WorktreeFsIo,
} from "./worktree-binding-core.ts";

// Leaf module: no `vscode` import and no `platform()` call. The pure rules `local:worktree-binding`
// applies in its `tool_call` handler (R1 to R4 and the stopped cases of the spec); the handler
// itself lives in worktree-binding.ts.

const WIN32 = process.platform === "win32";

export type ShellDialect = "bash" | "powershell";

/** What a rewrite changed, for the `[worktree]` line `tool_result` prepends. */
export interface RewriteNote {
  before: string;
  after: string;
}

export const WORKTREE_FILE_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "write",
  "edit",
  "grep",
  "find",
  "ls",
]);

const PATH_OPTIONAL_TOOLS: ReadonlySet<string> = new Set(["grep", "find", "ls"]);

type BoundState = Extract<BindingState, { kind: "bound" }>;
type StoppedState = Extract<BindingState, { kind: "stopped" }>;

/**
 * Whose reason a blocked call carries. A main session can change its own binding (the
 * `bind_worktree` tool, or `/worktree` by the user). A child cannot: its binding is its parent's,
 * taken at its first event and kept for its life (spec section 7), so a child's reason names
 * neither and sends the problem to the parent.
 */
export type GuardAudience = "main" | "child";

const PARENT_UNKNOWN_REASON =
  "The parent session's worktree binding is unknown, so operations on repositories were blocked. Tell the user.";

export function otherRootBlockReason(audience: GuardAudience): string {
  const base =
    "An operation on the root of another worktree itself cannot be redirected to the bound worktree.";
  return audience === "main"
    ? `${base} Unbind this session with \`bind_worktree\` with path \`"none"\` (the user can use \`/worktree none\`) and run it, or ask the user to run it themselves.`
    : `${base} This session cannot change its binding. Report this to the parent session, which owns the binding.`;
}

export function stoppedReason(state: StoppedState, audience: GuardAudience): string {
  if (state.cause === "parent-unknown") return PARENT_UNKNOWN_REASON;
  const stopped = `This session's bound worktree ${state.root ?? "(unknown)"} was not found, so operations on its repository were blocked.`;
  return audience === "main"
    ? `${stopped} Fix the binding with \`bind_worktree\` (the root of a worktree under the working directory) or remove it with \`bind_worktree\` with path \`"none"\`, then retry; the user can do the same with \`/worktree <path>\` or \`/worktree none\`. Or ask the user to run the operation.`
    : `${stopped} This session cannot change its binding. Report this to the parent session, which fixes or removes the binding.`;
}

/**
 * What the user is told, once per session, when the binding stops calls. It is written for the
 * user, so it names the user's commands only, in a main session and in a child alike; the reasons
 * the model reads are `stoppedReason`.
 */
export function stoppedNotice(state: StoppedState): string {
  if (state.cause === "parent-unknown") return PARENT_UNKNOWN_REASON;
  return (
    `This session's bound worktree ${state.root ?? "(unknown)"} was not found, so operations on its repository were blocked. ` +
    "Ask the user to fix the binding with `/worktree <path>` or remove it with `/worktree none`, then retry, " +
    "or ask the user to run the operation."
  );
}

// ---------------------------------------------------------------------------------------------
// The other worktrees of a repository
// ---------------------------------------------------------------------------------------------

interface ListEntry {
  worktreesMtime: number;
  gitdirMtimes: Map<string, number>;
  roots: string[];
}

/** One per extension instance: the list of a repository's worktree roots, per K. */
export interface WorkTreeListCache {
  lists: Map<string, ListEntry>;
}

export function createWorkTreeListCache(): WorkTreeListCache {
  return { lists: new Map() };
}

function mtimeOf(path: string, io: WorktreeFsIo): number {
  try {
    return io.stat(path).mtimeMs;
  } catch {
    return -1;
  }
}

function buildRootList(commonDir: string, io: WorktreeFsIo): ListEntry {
  const roots: string[] = [];
  const add = (root: string): void => {
    if (!roots.some((known) => isSamePath(known, root))) roots.push(root);
  };
  if (nodePath.basename(commonDir).toLowerCase() === ".git") add(nodePath.dirname(commonDir));
  const worktrees = nodePath.join(commonDir, "worktrees");
  const worktreesMtime = mtimeOf(worktrees, io);
  const gitdirMtimes = new Map<string, number>();
  let names: string[] = [];
  try {
    names = io.readdir(worktrees).sort();
  } catch {
    // No `worktrees` directory: the repository has no linked worktree.
  }
  for (const name of names) {
    const file = nodePath.join(worktrees, name, "gitdir");
    try {
      const pointer = (io.readFile(file).split("\n")[0] ?? "").trim();
      gitdirMtimes.set(file, mtimeOf(file, io));
      if (pointer) add(nodePath.resolve(nodePath.dirname(pointer)));
    } catch {
      // An entry whose `gitdir` cannot be read is left out.
    }
  }
  return { worktreesMtime, gitdirMtimes, roots };
}

function isListFresh(commonDir: string, entry: ListEntry, io: WorktreeFsIo): boolean {
  if (mtimeOf(nodePath.join(commonDir, "worktrees"), io) !== entry.worktreesMtime) return false;
  for (const [file, mtime] of entry.gitdirMtimes) {
    if (mtimeOf(file, io) !== mtime) return false;
  }
  return true;
}

/**
 * Every worktree root of the repository whose common dir is K: the main checkout (when K is
 * `<root>/.git`) and the root each `K/worktrees/*` `gitdir` points into. The list is rebuilt when
 * `K/worktrees` or any of those `gitdir` files changed its mtime (`git worktree move` rewrites a
 * `gitdir` without touching the mtime of `K/worktrees`).
 */
export function listWorkTreeRoots(
  commonDir: string,
  cache: WorkTreeListCache,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): string[] {
  const key = comparablePath(commonDir);
  const cached = cache.lists.get(key);
  if (cached && isListFresh(commonDir, cached, io)) return cached.roots;
  const built = buildRootList(commonDir, io);
  cache.lists.set(key, built);
  return built.roots;
}

/** The worktrees of K other than the bound one: the paths a rewrite moves into B. */
export function listOtherWorkTreeRoots(
  commonDir: string,
  bound: string,
  cache: WorkTreeListCache,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): string[] {
  return listWorkTreeRoots(commonDir, cache, io).filter((root) => !isSamePath(root, bound));
}

// ---------------------------------------------------------------------------------------------
// File tools (R1, R2)
// ---------------------------------------------------------------------------------------------

export type FileGuardResult =
  | { action: "pass" }
  | { action: "rewrite"; path: string; note?: RewriteNote }
  | { action: "block"; reason: string };

export interface FileGuardArgs {
  toolName: string;
  rawPath: unknown;
  state: BoundState | StoppedState;
  /** R, the session's own cwd. */
  cwd: string;
  io: WorktreeFsIo;
  cache: WorkTreeListCache;
  /** Whose reason a block carries (`GuardAudience`). */
  audience: GuardAudience;
}

interface TextCandidate {
  root: string;
  kind: "other" | "keep";
}

function textCandidates(
  commonDir: string,
  bound: string | undefined,
  cache: WorkTreeListCache,
  io: WorktreeFsIo,
): TextCandidate[] {
  const roots = listWorkTreeRoots(commonDir, cache, io);
  const candidates: TextCandidate[] = [];
  for (const root of roots) {
    const isBound = bound !== undefined && isSamePath(root, bound);
    candidates.push({ root, kind: isBound ? "keep" : "other" });
    candidates.push({ root: nodePath.join(root, ".git"), kind: "keep" });
  }
  candidates.push({ root: commonDir, kind: "keep" });
  return candidates;
}

/** The longest candidate `path` lies within (the string judgement used when realpath fails). */
function longestWithin(
  path: string,
  candidates: readonly TextCandidate[],
): TextCandidate | undefined {
  let best: TextCandidate | undefined;
  for (const candidate of candidates) {
    if (!isPathWithin(path, candidate.root)) continue;
    if (!best || comparablePath(candidate.root).length > comparablePath(best.root).length) {
      best = candidate;
    }
  }
  return best;
}

function safeCandidates(
  commonDir: string,
  bound: string | undefined,
  cache: WorkTreeListCache,
  io: WorktreeFsIo,
): TextCandidate[] {
  try {
    return textCandidates(commonDir, bound, cache, io);
  } catch {
    return [];
  }
}

/** R1 and R2 for one file-tool call of a bound session; the stopped rules for a stopped one. */
export function guardFileToolPath(args: FileGuardArgs): FileGuardResult {
  const { toolName, rawPath, state, io, cache } = args;
  const raw = typeof rawPath === "string" && rawPath !== "" ? rawPath : undefined;
  if (state.kind === "stopped") return guardStoppedFilePath(args, raw);
  if (raw === undefined) {
    if (rawPath !== undefined && rawPath !== "") return { action: "pass" };
    return PATH_OPTIONAL_TOOLS.has(toolName)
      ? { action: "rewrite", path: state.root }
      : { action: "pass" };
  }
  const expanded = expandToolPath(raw);
  const isRelative = !nodePath.isAbsolute(expanded);
  const abs = isRelative ? nodePath.resolve(state.root, expanded) : nodePath.resolve(expanded);
  let target = abs;
  let note: RewriteNote | undefined;
  const found = findWorkTree(abs, io);
  if (found.kind === "tree") {
    if (
      isSamePath(found.tree.commonDir, state.commonDir) &&
      !isSamePath(found.tree.root, state.root)
    ) {
      target = nodePath.join(state.root, nodePath.relative(found.tree.root, found.resolved));
    }
  } else if (found.kind === "error") {
    const best = longestWithin(abs, safeCandidates(state.commonDir, state.root, cache, io));
    if (best?.kind === "other") {
      target = nodePath.join(state.root, nodePath.relative(best.root, abs));
    }
  }
  if (target !== abs) note = { before: abs, after: target };
  if (!isRelative && !note) return { action: "pass" };
  return note ? { action: "rewrite", path: target, note } : { action: "rewrite", path: target };
}

function guardStoppedFilePath(args: FileGuardArgs, raw: string | undefined): FileGuardResult {
  const { state, cwd, io, cache, audience, toolName } = args;
  if (state.kind !== "stopped") return { action: "pass" };
  const lstat = io.lstat === undefined ? undefined : (path: string) => io.lstat!(path);
  const abs =
    raw === undefined ? nodePath.resolve(cwd) : resolveToolPath(toolName, raw, cwd, lstat);
  const found = findWorkTree(abs, io);
  const reason = stoppedReason(state, audience);
  if (state.commonDir === undefined) {
    return found.kind === "tree" || found.kind === "error"
      ? { action: "block", reason }
      : { action: "pass" };
  }
  if (found.kind === "tree") {
    return isSamePath(found.tree.commonDir, state.commonDir)
      ? { action: "block", reason }
      : { action: "pass" };
  }
  if (found.kind === "error") {
    const best = longestWithin(abs, safeCandidates(state.commonDir, undefined, cache, io));
    return best?.kind === "other" ? { action: "block", reason } : { action: "pass" };
  }
  return { action: "pass" };
}

// ---------------------------------------------------------------------------------------------
// Shell (R3, R4)
// ---------------------------------------------------------------------------------------------

/** R3: the line put in front of the command that moves the shell into B. */
export function buildShellPreamble(dialect: ShellDialect, root: string): string {
  if (dialect === "bash") {
    const spelled = WIN32 ? root.replace(/\\/g, "/") : root;
    return `cd -- '${spelled.replace(/'/g, "'\\''")}' || exit 1\n`;
  }
  const spelled = WIN32 ? root.replace(/\//g, "\\") : root;
  const quoted = spelled.replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&");
  return (
    `Set-Location -LiteralPath '${quoted}' -ErrorAction Stop; ` +
    "[Environment]::CurrentDirectory = (Get-Location -PSProvider FileSystem).ProviderPath\n"
  );
}

/** The line `tool_result` puts on a successful `git worktree add` in a main session. */
export const WORKTREE_ADD_MAIN_LINE =
  "[worktree] Never have a session started in it; run commands there as `cd <its path> && …`; to edit in it or have subagents work in it, bind this chat with bind_worktree.";

/** The same for a child session, which has no `bind_worktree`: its binding is its parent's. */
export const WORKTREE_ADD_CHILD_LINE =
  "[worktree] Never have a session started in it; run commands there as `cd <its path> && …`, or report it to the parent session.";

export function worktreeAddLine(audience: GuardAudience): string {
  return audience === "main" ? WORKTREE_ADD_MAIN_LINE : WORKTREE_ADD_CHILD_LINE;
}

/** Where a command is cut into parts: a line break, `;`, `&&`, `||`, `|`, `&`, brackets, a backtick, `$(`. */
const COMMAND_PART_SEPARATORS = /[\r\n;&|(){}`]/;
const SINGLE_QUOTES = "'\u2018\u2019\u201A\u201B";
const DOUBLE_QUOTES = '"\u201C\u201D\u201E\u201F';
const SHELL_PREFIX_WORDS: ReadonlySet<string> = new Set([
  "!",
  "if",
  "then",
  "elif",
  "else",
  "do",
  "while",
  "until",
  "time",
  "command",
  "exec",
  "env",
]);
const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** The git options that take their value as the next word (the `=` form is one word). */
const GIT_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--attr-source",
]);

/** The words of one command part, split at white space outside quotes, with the quotes removed. */
function shellWords(part: string): string[] {
  const words: string[] = [];
  let word = "";
  let started = false;
  let quotes: string | undefined;
  for (const char of part) {
    if (quotes !== undefined) {
      if (quotes.includes(char)) quotes = undefined;
      else word += char;
    } else if (SINGLE_QUOTES.includes(char)) {
      quotes = SINGLE_QUOTES;
      started = true;
    } else if (DOUBLE_QUOTES.includes(char)) {
      quotes = DOUBLE_QUOTES;
      started = true;
    } else if (WHITESPACE_CHARS.includes(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}

function isGitWorktreeAdd(words: readonly string[]): boolean {
  let at = 0;
  while (
    at < words.length &&
    (SHELL_PREFIX_WORDS.has(words[at]!) || ASSIGNMENT_WORD.test(words[at]!))
  ) {
    at++;
  }
  const program = words[at]?.split(/[\\/]/).pop()?.toLowerCase();
  if (program !== "git" && program !== "git.exe") return false;
  at++;
  while (at < words.length) {
    const word = words[at]!;
    if (word === "worktree") return words[at + 1] === "add";
    if (!word.startsWith("-")) return false;
    at += GIT_VALUE_OPTIONS.has(word) ? 2 : 1;
  }
  return false;
}

/**
 * Whether a shell command runs `git … worktree add`. The command is cut at every separator,
 * quoted ones included (a wrong hit only costs one extra line), and each part is read from its
 * start: leading `!`, shell keywords, `command`, `exec`, `env` and `NAME=value` are skipped, then
 * the first word must be a path ending in `git` or `git.exe`, then git's global options, then
 * `worktree add`. A git run by a variable, an alias, `sh -c`, `eval` or another process is not seen.
 */
export function isWorktreeAddCommand(command: string): boolean {
  return command.split(COMMAND_PART_SEPARATORS).some((part) => isGitWorktreeAdd(shellWords(part)));
}

/** The command without R3, when it starts with exactly the line R3 builds for `root`. */
export function stripShellPreamble(command: string, dialect: ShellDialect, root: string): string {
  const preamble = buildShellPreamble(dialect, root);
  return command.startsWith(preamble) ? command.slice(preamble.length) : command;
}

type PathForm = "backslash" | "slash" | "msys" | "posix";

interface FormText {
  form: PathForm;
  text: string;
}

function pathForms(path: string): FormText[] {
  if (!WIN32) return [{ form: "posix", text: path.replace(/\/+$/, "") || path }];
  let text = path.replace(/\//g, "\\");
  while (text.length > 3 && text.endsWith("\\")) text = text.slice(0, -1);
  const forms: FormText[] = [
    { form: "backslash", text },
    { form: "slash", text: text.replace(/\\/g, "/") },
  ];
  const drive = /^([A-Za-z]):\\(.*)$/.exec(text);
  if (drive) {
    const rest = drive[2]!.replace(/\\/g, "/");
    forms.push({ form: "msys", text: `/${drive[1]!.toLowerCase()}${rest ? `/${rest}` : ""}` });
  }
  return forms;
}

function renderInForm(path: string, form: PathForm): string {
  return pathForms(path).find((entry) => entry.form === form)?.text ?? path;
}

interface ShellCandidate {
  text: string;
  lower: string;
  kind: "other" | "keep";
  root: string;
  form: PathForm;
}

function asciiLower(text: string): string {
  return WIN32 ? text.replace(/[A-Z]/g, (char) => char.toLowerCase()) : text;
}

const QUOTE_CHARS = "'\"\u2018\u2019\u201A\u201B\u201C\u201D\u201E\u201F";
const SEPARATOR_CHARS = ";&|()<>`,";
const WHITESPACE_CHARS = " \t\r\n";

function isEndMark(char: string): boolean {
  return (
    char === "/" ||
    char === "\\" ||
    QUOTE_CHARS.includes(char) ||
    WHITESPACE_CHARS.includes(char) ||
    SEPARATOR_CHARS.includes(char)
  );
}

function isOccurrenceEnd(char: string | undefined): boolean {
  return (
    char === undefined ||
    QUOTE_CHARS.includes(char) ||
    WHITESPACE_CHARS.includes(char) ||
    SEPARATOR_CHARS.includes(char)
  );
}

function shellCandidates(
  bound: { root: string; commonDir: string },
  cache: WorkTreeListCache,
  io: WorktreeFsIo,
): ShellCandidate[] {
  const all: ShellCandidate[] = [];
  const push = (root: string, kind: "other" | "keep"): void => {
    for (const { form, text } of pathForms(root)) {
      all.push({ text, lower: asciiLower(text), kind, root, form });
    }
  };
  const roots = listWorkTreeRoots(bound.commonDir, cache, io);
  for (const root of roots) {
    if (!isSamePath(root, bound.root)) push(root, "other");
    push(nodePath.join(root, ".git"), "keep");
  }
  push(bound.root, "keep");
  push(bound.commonDir, "keep");
  return all.sort((a, b) => b.text.length - a.text.length);
}

const CD_COMMANDS = new Set(["cd", "pushd", "chdir", "set-location", "sl", "push-location"]);

/** Whether the occurrence starting at `index` is the operand of a `cd`-like command or the value of `git -C`. */
function isCdPosition(command: string, index: number): boolean {
  let start = 0;
  for (let at = index - 1; at >= 0; at--) {
    const char = command[at]!;
    if (char === "\n" || SEPARATOR_CHARS.includes(char)) {
      start = at + 1;
      break;
    }
  }
  let prefix = command.slice(start, index);
  while (prefix.length > 0 && QUOTE_CHARS.includes(prefix[prefix.length - 1]!)) {
    prefix = prefix.slice(0, -1);
  }
  if (prefix.length === 0 || !WHITESPACE_CHARS.includes(prefix[prefix.length - 1]!)) return false;
  const words = prefix
    .split(/\s+/)
    .filter((word) => word !== "")
    .map((word) => {
      let from = 0;
      while (from < word.length && QUOTE_CHARS.includes(word[from]!)) from++;
      return word.slice(from);
    });
  const name = words[0]?.toLowerCase();
  if (name === undefined) return false;
  if (CD_COMMANDS.has(name)) return words.slice(1).every((word) => word.startsWith("-"));
  return name === "git" && words[words.length - 1] === "-C";
}

function occurrenceToNative(text: string): string {
  return nodePath.resolve(WIN32 ? normalizeWindowsShellPath(text) : text);
}

export type ShellRewriteResult =
  | { action: "ok"; command: string; notes: RewriteNote[] }
  | { action: "block"; reason: string };

export interface ShellRewriteArgs {
  command: string;
  dialect: ShellDialect;
  bound: { root: string; commonDir: string };
  io: WorktreeFsIo;
  cache: WorkTreeListCache;
  /** Whose reason a block carries (`GuardAudience`). */
  audience: GuardAudience;
}

/** R4 on the command the model wrote: every path into another worktree of the repository becomes B. */
export function rewriteOtherWorkTreePaths(
  args: Omit<ShellRewriteArgs, "dialect">,
): ShellRewriteResult {
  const { command, bound, io, cache, audience } = args;
  let candidates: ShellCandidate[];
  try {
    candidates = shellCandidates(bound, cache, io);
  } catch {
    candidates = [];
  }
  const lower = asciiLower(command);
  const notes: RewriteNote[] = [];
  let out = "";
  let copied = 0;
  let index = 0;
  while (index < command.length) {
    const candidate = candidates.find(
      (entry) =>
        lower.startsWith(entry.lower, index) &&
        (command.length === index + entry.text.length ||
          isEndMark(command[index + entry.text.length]!)),
    );
    if (!candidate) {
      index++;
      continue;
    }
    const length = candidate.text.length;
    if (candidate.kind === "keep") {
      index += length;
      continue;
    }
    let occurrenceEnd = index + length;
    while (occurrenceEnd < command.length && !isOccurrenceEnd(command[occurrenceEnd])) {
      occurrenceEnd++;
    }
    let afterSlashes = index + length;
    while (command[afterSlashes] === "/" || command[afterSlashes] === "\\") afterSlashes++;
    let replace: boolean;
    if (isOccurrenceEnd(command[afterSlashes])) {
      if (!isCdPosition(command, index)) {
        return { action: "block", reason: otherRootBlockReason(audience) };
      }
      replace = true;
    } else {
      const found = findWorkTree(occurrenceToNative(command.slice(index, occurrenceEnd)), io);
      replace =
        found.kind === "tree"
          ? isSamePath(found.tree.commonDir, bound.commonDir) &&
            !isSamePath(found.tree.root, bound.root)
          : found.kind !== "repo-internal";
    }
    if (replace) {
      const replacement = renderInForm(bound.root, candidate.form);
      out += command.slice(copied, index) + replacement;
      copied = index + length;
      notes.push({
        before: command.slice(index, occurrenceEnd),
        after: replacement + command.slice(index + length, occurrenceEnd),
      });
    }
    index += length;
  }
  return { action: "ok", command: out + command.slice(copied), notes };
}

/** R4 on the model's command, then R3 in front of the result (R3's own path is not rewritten). */
export function rewriteShellCommand(args: ShellRewriteArgs): ShellRewriteResult {
  const rewritten = rewriteOtherWorkTreePaths(args);
  if (rewritten.action === "block") return rewritten;
  return {
    action: "ok",
    command: buildShellPreamble(args.dialect, args.bound.root) + rewritten.command,
    notes: rewritten.notes,
  };
}
