import * as nodePath from "node:path";
import { LineCounter, isMap, isNode, isScalar, isSeq, parseDocument, type Document } from "yaml";
import {
  defaultWorktreeFsIo,
  isPathWithin,
  isSamePath,
  type WorktreeFsIo,
  type WorktreeFsStat,
} from "./worktree-binding-core.ts";

// Leaf module: no `vscode` import and no `platform()` call, so the host-side service, the
// sandbox hooks and the web host can all use it. It reads, checks, normalizes and resolves the
// per-path access rules of `<root>/.pi/access-rules.yaml`; deciding which rules are in effect
// (approval, records) and enforcing them happen elsewhere.
//
// Rules are matched against the path as written: its spelling is normalized in the text (case,
// trailing dots and spaces, NTFS streams, `.` and `..`), but junctions, symlinks and 8.3 short
// names are not resolved, so a path through a link takes the rules of the place the link sits in,
// not of the place it points to. The file system is read only to find the worktree a path lies in
// (by the `.git` of the path's own ancestors), to tell whether two worktrees belong to the same
// repository (by where their common git dirs really lie) and to check where `scratchDir` really
// lies.

/** What a path allows: `none` neither read nor write, `read` read only, `write` both. */
export type AccessLevel = "none" | "read" | "write";

/** The access a tool call needs on a path. */
export type RequiredAccess = "read" | "write";

/** The directory of a root that holds the rules file, and the file's name in it. */
export const ACCESS_RULES_DIR = ".pi";
export const ACCESS_RULES_FILE_NAME = "access-rules.yaml";
export const ACCESS_RULES_VERSION = 1;

export interface AccessRule {
  /** Relative to the root, `/`-separated, `.` for the root itself (empty and `.` segments removed). */
  path: string;
  access: AccessLevel;
}

/** The interpreted content of a rules file. */
export interface AccessRuleFile {
  version: typeof ACCESS_RULES_VERSION;
  /** The scratch directory, spelled like a rule path; absent when the file names none. */
  scratchDir?: string;
  rules: AccessRule[];
}

/**
 * Where in the parsed value a problem lies: the keys and indexes from the top down, and whether
 * it is the key at the end of the path (an unknown key) rather than its value.
 */
export interface AccessRulePlace {
  path: readonly (string | number)[];
  key?: boolean;
}

export type AccessRuleParse =
  | { ok: true; file: AccessRuleFile }
  | { ok: false; reason: string; place?: AccessRulePlace };

function fail(reason: string, path: readonly (string | number)[], key?: boolean): AccessRuleParse {
  return { ok: false, reason, place: key ? { path, key } : { path } };
}

const LEVELS: readonly AccessLevel[] = ["none", "read", "write"];
const RANK: Record<AccessLevel, number> = { none: 0, read: 1, write: 2 };
const TOP_KEYS = new Set(["version", "scratchDir", "rules"]);
const RULE_KEYS = new Set(["path", "access"]);
const GLOB_CHARS = /[*?[\]{}]/;
const VARIABLE_CHARS = /[$%]/;

const WIN32 = process.platform === "win32";

/** The stricter of two levels. */
export function strictestAccess(a: AccessLevel, b: AccessLevel): AccessLevel {
  return RANK[a] <= RANK[b] ? a : b;
}

/** Whether a path with level `have` allows an access of kind `need`. */
export function accessAllows(have: AccessLevel, need: RequiredAccess): boolean {
  return RANK[have] >= RANK[need];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The name the OS opens for one path segment, as far as it can be told from the text: on win32 an
 * NTFS stream suffix (`:stream`) is dropped and trailing dots and spaces are stripped (the same
 * treatment `protected-paths.ts` gives a segment). `.`, `..` and the empty segment are returned as
 * they are. `undefined`: the stripping empties the segment (`...`, `.. `, a lone space, `:x`), so
 * which name it opens, a parent or an entry of its own, cannot be told from the text.
 */
function normalizeSegment(segment: string, win32: boolean): string | undefined {
  if (!win32 || segment === "" || segment === "." || segment === "..") return segment;
  const stripped = segment.split(":")[0]!.replace(/[. ]+$/, "");
  return stripped === "" ? undefined : stripped;
}

/** U+0000-U+001F and U+007F: a `|` or `>` block scalar in YAML ends its text with a line break. */
function isControlChar(char: string): boolean {
  const code = char.codePointAt(0)!;
  return code < 0x20 || code === 0x7f;
}

/** Added to the refusal of an access that holds a line break or a tab: a `|` or `>` block ends with one. */
const ACCESS_CONTROL_HINT =
  " (the text contains a control character; a | or > block scalar ends with a line break, so write |- or >-)";

function hasControlChar(text: string): boolean {
  return [...text].some(isControlChar);
}

/** NEL, LINE SEPARATOR and PARAGRAPH SEPARATOR: line ends that are not control characters below U+0020. */
function isLineSeparator(char: string): boolean {
  const code = char.codePointAt(0)!;
  return code === 0x85 || code === 0x2028 || code === 0x2029;
}

/** One character as it is written in a reason: a control character or line separator becomes `\n`, `\u2028` and the like. */
function escapedForReason(char: string): string {
  if (!isControlChar(char) && !isLineSeparator(char)) return char;
  const json = JSON.stringify(char).slice(1, -1);
  return json === char ? `\\u${char.codePointAt(0)!.toString(16).padStart(4, "0")}` : json;
}

/**
 * A text from the rules file as it is quoted in a reason (a rule path, the scratch directory or a
 * key): control characters and line separators are escaped, so a reason stays on one line.
 */
function quotedPath(text: string): string {
  return [...text].map(escapedForReason).join("");
}

/**
 * Why a relative path written in the rules file is unusable, or `undefined` when it is usable.
 * The check is the same on every platform, so a file valid on one OS is valid on all: `/` is the
 * only separator (a `\` is refused), and a segment whose win32 name cannot be told (`...`, `.. `)
 * is refused everywhere.
 */
function relativePathProblem(text: string): string | undefined {
  if (text === "") return "is empty";
  if (text.includes("\\")) return "contains a backslash (the separator is /)";
  if (text.startsWith("/") || /^[A-Za-z]:/.test(text)) return "is an absolute path";
  if (text.includes("~")) return "contains ~";
  if (VARIABLE_CHARS.test(text)) return "contains a variable character ($ or %)";
  if (GLOB_CHARS.test(text)) return "contains a glob character (* ? [ ] { })";
  if (hasControlChar(text)) return "contains a control character (a line break or a tab)";
  const segments = text.split("/").map((segment) => normalizeSegment(segment, true));
  if (segments.includes("..")) return "contains ..";
  if (segments.includes(undefined)) return "contains a segment made only of dots or spaces";
  return undefined;
}

/** `a//b/./c/` → `a/b/c`; the root itself → `.`. */
function canonicalRelative(text: string): string {
  const segments = text.split("/").filter((segment) => segment !== "" && segment !== ".");
  return segments.length === 0 ? "." : segments.join("/");
}

function isReservedSegment(segment: string): boolean {
  const name = (normalizeSegment(segment, true) ?? segment).toLowerCase();
  return name === ".git" || name === ACCESS_RULES_DIR;
}

/**
 * Check an already-parsed value against the rules-file format. The whole value is refused on the
 * first problem: an unknown key, a `version` other than 1, a rule path or access that is not
 * usable, or a `scratchDir` that is the root or lies in (or contains) `.git` or `.pi`. Only
 * `scratchDir` may be omitted. A refusal names where the problem lies in `place`.
 */
export function validateAccessRules(value: unknown): AccessRuleParse {
  if (!isPlainObject(value)) {
    return fail("The rules file is not a mapping of keys to values.", []);
  }
  for (const key of Object.keys(value)) {
    if (!TOP_KEYS.has(key)) return fail(`Unknown key "${quotedPath(key)}".`, [key], true);
  }
  if (value.version !== ACCESS_RULES_VERSION) {
    return fail(`"version" must be ${ACCESS_RULES_VERSION}.`, ["version"]);
  }
  if (!Array.isArray(value.rules)) return fail(`"rules" must be an array.`, ["rules"]);
  const rules: AccessRule[] = [];
  for (const [index, rule] of value.rules.entries()) {
    const where = `rules[${index}]`;
    const at = ["rules", index];
    if (!isPlainObject(rule)) return fail(`${where} is not an object.`, at);
    for (const key of Object.keys(rule)) {
      if (!RULE_KEYS.has(key)) {
        return fail(`${where} has an unknown key "${quotedPath(key)}".`, [...at, key], true);
      }
    }
    if (typeof rule.path !== "string") {
      return fail(`${where}.path must be a string.`, [...at, "path"]);
    }
    const problem = relativePathProblem(rule.path);
    if (problem)
      return fail(`${where}.path "${quotedPath(rule.path)}" ${problem}.`, [...at, "path"]);
    if (typeof rule.access !== "string" || !LEVELS.includes(rule.access as AccessLevel)) {
      const hint =
        typeof rule.access === "string" && hasControlChar(rule.access) ? ACCESS_CONTROL_HINT : "";
      return fail(`${where}.access must be "none", "read" or "write"${hint}.`, [...at, "access"]);
    }
    rules.push({ path: canonicalRelative(rule.path), access: rule.access as AccessLevel });
  }
  const file: AccessRuleFile = { version: ACCESS_RULES_VERSION, rules };
  if (value.scratchDir !== undefined) {
    if (typeof value.scratchDir !== "string") {
      return fail(`"scratchDir" must be a string.`, ["scratchDir"]);
    }
    const problem = relativePathProblem(value.scratchDir);
    if (problem)
      return fail(`"scratchDir" "${quotedPath(value.scratchDir)}" ${problem}.`, ["scratchDir"]);
    const scratchDir = canonicalRelative(value.scratchDir);
    if (scratchDir === ".") return fail(`"scratchDir" cannot be the root.`, ["scratchDir"]);
    if (scratchDir.split("/").some(isReservedSegment)) {
      return fail(`"scratchDir" cannot lie in .git or ${ACCESS_RULES_DIR}.`, ["scratchDir"]);
    }
    file.scratchDir = scratchDir;
  }
  return { ok: true, file };
}

function firstLine(message: string): string {
  return message.split(/\r?\n/, 1)[0]!.trim();
}

/**
 * The 1-based line and column of the node a problem lies at, or of the deepest enclosing node the
 * path reaches when it ends in something the file does not have (a missing key). `undefined` when
 * the document has no content to point at.
 */
function locate(
  doc: Document,
  lineCounter: LineCounter,
  place: AccessRulePlace,
): { line: number; col: number } | undefined {
  let node: unknown = doc.contents;
  let best: unknown = isNode(node) && node.range ? node : undefined;
  for (const [depth, segment] of place.path.entries()) {
    if (isMap(node)) {
      const pair = node.items.find(
        (item) => isScalar(item.key) && String(item.key.value ?? "") === String(segment),
      );
      if (!pair) break;
      node = place.key && depth === place.path.length - 1 ? pair.key : pair.value;
    } else if (isSeq(node) && typeof segment === "number") {
      node = node.items[segment];
    } else {
      break;
    }
    if (isNode(node) && node.range) best = node;
    else break;
  }
  if (!isNode(best) || !best.range) return undefined;
  const at = lineCounter.linePos(best.range[0]);
  return at.line > 0 ? at : undefined;
}

/**
 * Read the text of a rules file: YAML (one leading byte-order mark is ignored), then the format
 * check. A refusal is one line and names the line and column of the first problem when the file
 * has one to point at.
 */
export function parseAccessRules(text: string): AccessRuleParse {
  try {
    const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
    const lineCounter = new LineCounter();
    const doc = parseDocument(source, { lineCounter, prettyErrors: false });
    const error = doc.errors[0];
    if (error) {
      const at = error.pos[0] >= 0 ? lineCounter.linePos(error.pos[0]) : undefined;
      const where = at && at.line > 0 ? ` at line ${at.line}, column ${at.col}` : "";
      return {
        ok: false,
        reason: `The rules file is not valid YAML${where}: ${firstLine(error.message)}`,
      };
    }
    const parsed = validateAccessRules(doc.toJS());
    if (parsed.ok) return parsed;
    const at = parsed.place ? locate(doc, lineCounter, parsed.place) : undefined;
    return {
      ok: false,
      reason: at ? `At line ${at.line}, column ${at.col}: ${parsed.reason}` : parsed.reason,
    };
  } catch (error) {
    const detail = error instanceof Error ? firstLine(error.message) : firstLine(String(error));
    return { ok: false, reason: `The rules file is not valid YAML: ${detail}` };
  }
}

// ---------------------------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------------------------

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null
    ? (error as { code?: string }).code
    : undefined;
}

function isAbsentError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Raised for a win32 path segment whose name cannot be told from the text. */
export class AmbiguousSegmentError extends Error {
  constructor(readonly segment: string) {
    super(`The path segment "${segment}" is made only of dots or spaces.`);
    this.name = "AmbiguousSegmentError";
  }
}

/**
 * The absolute path with win32 segment normalization and `.`/`..` resolved, without file-system
 * access and with its case kept. An ambiguous segment throws `AmbiguousSegmentError` unless
 * `keepAmbiguous` is set, in which case it stays as written.
 */
function lexicalPath(path: string, keepAmbiguous: boolean): string {
  if (!WIN32) return nodePath.resolve(path);
  const absolute = nodePath.isAbsolute(path) ? path : nodePath.resolve(path);
  const root = nodePath.parse(absolute).root;
  const rest = absolute
    .slice(root.length)
    .split(/[\\/]+/)
    .map((segment) => {
      const name = normalizeSegment(segment, true);
      if (name !== undefined) return name;
      if (keepAmbiguous) return segment;
      throw new AmbiguousSegmentError(segment);
    })
    .join("\\");
  return nodePath.resolve(root + rest);
}

function caseFold(path: string): string {
  return WIN32 ? path.toLowerCase() : path;
}

/**
 * The spelling of `path` that rules are matched in, with no file-system access: on win32 each
 * segment loses an NTFS stream suffix and trailing dots and spaces (an ambiguous segment stays as
 * written), `.`/`..` are resolved, and the result is lower case on win32. Junctions, symlinks and
 * 8.3 short names stay as written.
 */
export function lexicalAccessPath(path: string): string {
  return caseFold(lexicalPath(path, true));
}

export type RealAccessPath = { ok: true; path: string } | { ok: false; error: unknown };

/**
 * Where `path` really is: the lexical path with its deepest existing ancestor replaced by the
 * native realpath (symlinks, junctions and 8.3 short names resolve here) and the rest appended,
 * lower case on win32. Rules are not matched in this spelling; it serves to check where
 * `scratchDir` really lies and to compare the common git dirs of two worktrees. A realpath failure
 * other than "does not exist", and on win32 a segment made only of dots or spaces
 * (`AmbiguousSegmentError`), are returned as an error.
 */
export function realAccessPath(
  path: string,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): RealAccessPath {
  let lexical: string;
  try {
    lexical = lexicalPath(path, false);
  } catch (error) {
    return { ok: false, error };
  }
  let existing = lexical;
  let real: string;
  for (;;) {
    try {
      real = io.realpath(existing);
      break;
    } catch (error) {
      if (!isAbsentError(error)) return { ok: false, error };
      const parent = nodePath.dirname(existing);
      if (parent === existing) return { ok: true, path: caseFold(lexical) };
      existing = parent;
    }
  }
  const remainder = nodePath.relative(existing, lexical);
  return { ok: true, path: caseFold(remainder ? nodePath.join(real, remainder) : real) };
}

// ---------------------------------------------------------------------------------------------
// The worktree a path lies in
// ---------------------------------------------------------------------------------------------

/** A worktree found by the `.git` of a path's own ancestors, with no realpath. */
export interface AccessWorkTree {
  /** The directory that holds the `.git`, spelled as the path was (lexical, case kept). */
  root: string;
  /**
   * The common git dir of the repository, resolved from the `.git` entry in the text. Whether two
   * worktrees share a repository is told by where this really lies (`realAccessPath`).
   */
  commonDir: string;
}

export type FoundAccessWorkTree =
  | { kind: "tree"; tree: AccessWorkTree }
  | { kind: "none" }
  | { kind: "error"; error: unknown };

/** The common git dir of `gitDir`: the directory its `commondir` file names, else `gitDir` itself. */
function commonDirOf(gitDir: string, io: WorktreeFsIo): string {
  let named: string | undefined;
  try {
    named = io.readFile(nodePath.join(gitDir, "commondir")).split("\n")[0]?.trim();
  } catch (error) {
    if (!isAbsentError(error)) throw error;
  }
  return lexicalPath(named ? nodePath.resolve(gitDir, named) : gitDir, true);
}

/**
 * The worktree whose root is `dir`: a `.git` directory is the git dir, a `.git` file names it with
 * `gitdir:`. `undefined`: `dir` has no `.git`, or its `.git` is neither a directory nor a
 * `gitdir:` file. Any other failure of the file system is thrown.
 */
function readAccessWorkTree(dir: string, io: WorktreeFsIo): AccessWorkTree | undefined {
  const dotGit = nodePath.join(dir, ".git");
  let stat: WorktreeFsStat;
  try {
    stat = io.stat(dotGit);
  } catch (error) {
    if (isAbsentError(error)) return undefined;
    throw error;
  }
  let gitDir: string;
  if (stat.isDirectory()) {
    gitDir = dotGit;
  } else if (stat.isFile()) {
    const first = io.readFile(dotGit).split("\n")[0] ?? "";
    const pointer = /^gitdir:\s*(.+?)\s*$/.exec(first)?.[1];
    if (pointer === undefined) return undefined;
    gitDir = nodePath.resolve(dir, pointer);
  } else {
    return undefined;
  }
  return { root: dir, commonDir: commonDirOf(gitDir, io) };
}

/**
 * The worktree a lexical path lies in: the nearest of the path and its ancestors, as written, that
 * holds a `.git`. `error`: the file system could not say whether a `.git` is there, or could not
 * read one.
 */
function findAccessWorkTree(path: string, io: WorktreeFsIo): FoundAccessWorkTree {
  let level = path;
  for (;;) {
    let tree: AccessWorkTree | undefined;
    try {
      tree = readAccessWorkTree(level, io);
    } catch (error) {
      return { kind: "error", error };
    }
    if (tree) return { kind: "tree", tree };
    const parent = nodePath.dirname(level);
    if (parent === level) return { kind: "none" };
    level = parent;
  }
}

/**
 * The worktree an absolute path lies in, found as `resolveAccess` finds a path's worktree: the
 * nearest of the path and its ancestors, spelled as written (no realpath), that holds a `.git`.
 * `tree.root` is lexical with its case kept. `error`: a win32 segment made only of dots or spaces,
 * or the file system could not say whether a `.git` is there, or could not read one.
 */
export function accessWorkTreeOf(
  absolutePath: string,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): FoundAccessWorkTree {
  let written: string;
  try {
    written = lexicalPath(absolutePath, false);
  } catch (error) {
    return { kind: "error", error };
  }
  return findAccessWorkTree(written, io);
}

// ---------------------------------------------------------------------------------------------
// Compiling a root's rules
// ---------------------------------------------------------------------------------------------

export interface CompiledAccessEntry {
  /** The absolute path the entry covers, in the `lexicalAccessPath` spelling. */
  path: string;
  access: AccessLevel;
  /** The path as the rules file spells it (canonical relative form). */
  rulePath: string;
  /** `scratch`: the write entry `scratchDir` stands for. */
  kind: "rule" | "scratch";
}

/** One root with the rules in effect for it, in the form `resolveAccess` matches against. */
export interface CompiledAccessRoot {
  /** The root as given, made absolute. */
  root: string;
  /** The root in the `lexicalAccessPath` spelling. */
  key: string;
  /** The rules in effect; `undefined` when the root has none. */
  file: AccessRuleFile | undefined;
  entries: readonly CompiledAccessEntry[];
  /** The root's rules file in the `lexicalAccessPath` spelling; it is never more than read. */
  rulesFile: string;
  /** The scratch directory in the `lexicalAccessPath` spelling, when the rules name one. */
  scratch: string | undefined;
  /**
   * The worktree the root lies in, found the same way as a path's and looked up only when an
   * entry is `none` (the only level that reaches other worktrees of the same repository).
   * `undefined` also when the lookup failed.
   */
  tree: AccessWorkTree | undefined;
  /**
   * Where `tree.commonDir` really lies (`realAccessPath`), set exactly when `tree` is. An error
   * when the file system could not give it; a path in another worktree whose place in this root
   * is `none` is then `none`, since the repositories cannot be compared.
   */
  realCommonDir: RealAccessPath | undefined;
}

export type AccessRootCompile =
  | { ok: true; root: CompiledAccessRoot }
  | { ok: false; reason: string };

/**
 * Why the place a scratch directory really lies in is wrong for it, or `undefined` when it is
 * fine. Judged by real locations (`realAccessPath`), so a junction cannot move it: wrong are
 * outside the root, the root itself, and in or around the root's `.git` or `.pi`. A real location
 * the file system cannot give is wrong as well, since the place cannot be checked.
 */
function scratchLocationProblem(
  root: string,
  scratchDir: string,
  io: WorktreeFsIo,
): string | undefined {
  const where = `"scratchDir" "${scratchDir}"`;
  const real = (relative: string): RealAccessPath =>
    realAccessPath(nodePath.join(root, ...relative.split("/")), io);
  const realRoot = real(".");
  if (!realRoot.ok) {
    return `${where} cannot be checked: the real location of the root ${root} is unknown (${describeError(realRoot.error)}).`;
  }
  const realScratch = real(scratchDir);
  if (!realScratch.ok) {
    return `${where} cannot be checked: its real location is unknown (${describeError(realScratch.error)}).`;
  }
  if (
    !isPathWithin(realScratch.path, realRoot.path) ||
    isSamePath(realScratch.path, realRoot.path)
  ) {
    return `${where} resolves to ${realScratch.path}, which is not inside the root ${realRoot.path}.`;
  }
  for (const reserved of [".git", ACCESS_RULES_DIR]) {
    const realReserved = real(reserved);
    if (!realReserved.ok) {
      return `${where} cannot be checked: the real location of ${reserved} is unknown (${describeError(realReserved.error)}).`;
    }
    if (
      isPathWithin(realScratch.path, realReserved.path) ||
      isPathWithin(realReserved.path, realScratch.path)
    ) {
      return `${where} resolves to ${realScratch.path}, which lies in or contains ${realReserved.path}.`;
    }
  }
  return undefined;
}

/**
 * Spell the paths of a root's rules (`file` undefined: the root has none) the way `resolveAccess`
 * matches them: the root, each rule path, the rules file and the scratch directory become lexical
 * paths from the root (`lexicalAccessPath`, no realpath). The scratch directory is also checked
 * where it really lies (`scratchLocationProblem`); a wrong place refuses the file (it counts as
 * invalid). When an entry is `none`, the root's worktree is found by the root as written and its
 * common git dir is resolved to where it really lies.
 */
export function compileAccessRoot(
  root: string,
  file: AccessRuleFile | undefined,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): AccessRootCompile {
  const absoluteRoot = nodePath.resolve(root);
  const under = (relative: string): string =>
    lexicalAccessPath(nodePath.join(absoluteRoot, ...relative.split("/")));
  const key = lexicalAccessPath(absoluteRoot);
  const rulesFile = under(`${ACCESS_RULES_DIR}/${ACCESS_RULES_FILE_NAME}`);
  const entries: CompiledAccessEntry[] = [];
  let scratch: string | undefined;
  if (file) {
    for (const rule of file.rules) {
      entries.push({
        path: under(rule.path),
        access: rule.access,
        rulePath: rule.path,
        kind: "rule",
      });
    }
    if (file.scratchDir !== undefined) {
      const problem = scratchLocationProblem(absoluteRoot, file.scratchDir, io);
      if (problem) return { ok: false, reason: problem };
      scratch = under(file.scratchDir);
      entries.push({ path: scratch, access: "write", rulePath: file.scratchDir, kind: "scratch" });
    }
  }
  let tree: AccessWorkTree | undefined;
  let realCommonDir: RealAccessPath | undefined;
  if (entries.some((entry) => entry.access === "none")) {
    const found = findAccessWorkTree(lexicalPath(absoluteRoot, true), io);
    if (found.kind === "tree") {
      tree = found.tree;
      realCommonDir = realAccessPath(tree.commonDir, io);
    }
  }
  return {
    ok: true,
    root: { root: absoluteRoot, key, file, entries, rulesFile, scratch, tree, realCommonDir },
  };
}

// ---------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------

/** What decided a path's level. */
export type AccessSource =
  /** No rule covers the path, or no root contains it. */
  | { kind: "default" }
  /** The longest rule of `root` that covers the path (`kind: "scratch"`: the scratch entry). */
  | { kind: "rule" | "scratch"; root: string; rulePath: string }
  /** The path is (or is under) a root's rules file, which is never more than read. */
  | { kind: "rules-file"; root: string }
  /** A `none` rule of `root` reaches the same place in `worktree`, another worktree of its repository. */
  | { kind: "linked-worktree"; root: string; rulePath: string; worktree: string }
  /**
   * While rules are in effect, where the path leads cannot be told: a win32 segment made only of
   * dots or spaces, or the file system could not say which worktree the path lies in or where the
   * common git dir of that worktree or of a root's worktree really lies.
   */
  | { kind: "unresolvable"; error: string };

export interface AccessDecision {
  access: AccessLevel;
  source: AccessSource;
}

const DEFAULT_DECISION: AccessDecision = { access: "write", source: { kind: "default" } };

/** The stricter decision; on a tie the first one stays, unless it is only the default. */
function stricter(a: AccessDecision, b: AccessDecision): AccessDecision {
  if (RANK[b.access] < RANK[a.access]) return b;
  if (RANK[b.access] === RANK[a.access] && a.source.kind === "default") return b;
  return a;
}

/**
 * The entry of one root that decides a lexical path: the longest entry that is the path or one of
 * its ancestors; among entries of the same path, the strictest. `undefined`: no entry covers the
 * path, which is then write.
 */
export function coveringEntry(
  root: CompiledAccessRoot,
  path: string,
): CompiledAccessEntry | undefined {
  let best: CompiledAccessEntry | undefined;
  for (const entry of root.entries) {
    if (!isPathWithin(path, entry.path)) continue;
    if (
      !best ||
      entry.path.length > best.path.length ||
      (entry.path.length === best.path.length && RANK[entry.access] < RANK[best.access])
    ) {
      best = entry;
    }
  }
  return best;
}

/**
 * The level a root's own rules give the root itself (its `.` rules; write when there are none).
 * Rules of other roots, linked worktrees and the rules-file cap are not consulted.
 */
export function rootAccessLevel(root: CompiledAccessRoot): AccessLevel {
  return coveringEntry(root, root.key)?.access ?? "write";
}

function lookupRoot(root: CompiledAccessRoot, path: string): AccessDecision {
  const entry = coveringEntry(root, path);
  if (!entry) return DEFAULT_DECISION;
  return {
    access: entry.access,
    source: { kind: entry.kind, root: root.root, rulePath: entry.rulePath },
  };
}

/** Rules files are never more than read, whichever root's region the path is found in. */
function capByRulesFiles(
  decision: AccessDecision,
  path: string,
  roots: readonly CompiledAccessRoot[],
): AccessDecision {
  for (const root of roots) {
    if (isPathWithin(path, root.rulesFile)) {
      return stricter(decision, {
        access: "read",
        source: { kind: "rules-file", root: root.root },
      });
    }
  }
  return decision;
}

/**
 * A `none` rule also covers the same place in every other worktree of the root's repository
 * (`read` does not carry over). The worktree of the path (`written`: lexical, case kept) is the
 * nearest of its ancestors as written that holds a `.git`, and the path's position in it is taken,
 * as written, to the worktree of each root and looked up there. A worktree root spelled
 * differently from the root's worktree is another worktree, even when it is a link to it. Whether
 * the two belong to the same repository is told by where their common dirs really lie
 * (`realAccessPath`), and is asked only when the position falls under a `none` entry. When the
 * file system cannot answer the lookup or give where a common dir lies, the path is `none`.
 */
function linkedWorktreeDecision(
  written: string,
  roots: readonly CompiledAccessRoot[],
  io: WorktreeFsIo,
): AccessDecision {
  const candidates = roots.filter((root) => root.tree !== undefined);
  if (candidates.length === 0) return DEFAULT_DECISION;
  const found = findAccessWorkTree(written, io);
  if (found.kind === "error") {
    return {
      access: "none",
      source: { kind: "unresolvable", error: describeError(found.error) },
    };
  }
  if (found.kind === "none") return DEFAULT_DECISION;
  const { tree } = found;
  if (
    isPathWithin(written, nodePath.join(tree.root, ".git")) ||
    isPathWithin(written, tree.commonDir)
  ) {
    return DEFAULT_DECISION;
  }
  const position = nodePath.relative(tree.root, written);
  let realCommonDir: RealAccessPath | undefined;
  let decision = DEFAULT_DECISION;
  for (const root of candidates) {
    const rootTree = root.tree!;
    if (isSamePath(tree.root, rootTree.root)) continue;
    const counterpart = lexicalAccessPath(nodePath.join(rootTree.root, position));
    if (!isPathWithin(counterpart, root.key)) continue;
    const entry = coveringEntry(root, counterpart);
    if (entry?.access !== "none") continue;
    realCommonDir ??= realAccessPath(tree.commonDir, io);
    const rootCommonDir = root.realCommonDir!;
    if (!realCommonDir.ok || !rootCommonDir.ok) {
      const error = !realCommonDir.ok
        ? realCommonDir.error
        : !rootCommonDir.ok
          ? rootCommonDir.error
          : undefined;
      decision = stricter(decision, {
        access: "none",
        source: { kind: "unresolvable", error: describeError(error) },
      });
      continue;
    }
    if (!isSamePath(realCommonDir.path, rootCommonDir.path)) continue;
    decision = stricter(decision, {
      access: "none",
      source: {
        kind: "linked-worktree",
        root: root.root,
        rulePath: entry.rulePath,
        worktree: tree.root,
      },
    });
  }
  return decision;
}

/**
 * The level of an absolute path under the rules of `roots`, judged by the path as written:
 * - the path is spelled lexically (`lexicalAccessPath`; links and 8.3 short names are not
 *   resolved); a win32 segment made only of dots or spaces makes it `none` while some root has
 *   rules in effect;
 * - each root that contains the path gives the level of its longest covering entry (write when
 *   none covers it), and the strictest of those wins; a path in no root is write;
 * - a `none` rule also reaches the same place in the other worktrees of the root's repository
 *   (worktrees found by the path as written, repositories told by where their common git dirs
 *   really lie);
 * - each root's rules file is never more than read, rules file or not.
 */
export function resolveAccess(
  absolutePath: string,
  roots: readonly CompiledAccessRoot[],
  io: WorktreeFsIo = defaultWorktreeFsIo,
): AccessDecision {
  let written: string;
  try {
    written = lexicalPath(absolutePath, false);
  } catch (error) {
    if (roots.some((root) => root.file !== undefined)) {
      return { access: "none", source: { kind: "unresolvable", error: describeError(error) } };
    }
    return capByRulesFiles(DEFAULT_DECISION, lexicalAccessPath(absolutePath), roots);
  }
  const path = caseFold(written);
  let decision = DEFAULT_DECISION;
  for (const root of roots) {
    if (isPathWithin(path, root.key)) decision = stricter(decision, lookupRoot(root, path));
  }
  decision = stricter(decision, linkedWorktreeDecision(written, roots, io));
  return capByRulesFiles(decision, path, roots);
}

// ---------------------------------------------------------------------------------------------
// Naming a decision in a block reason (the file tools and Shell Review word it the same way)
// ---------------------------------------------------------------------------------------------

const slashed = (p: string): string => p.replace(/\\/g, "/");

/** A root's rules file as the model sees it: absolute, `/`-separated. */
export function rulesFileForDisplay(root: CompiledAccessRoot): string {
  return slashed(nodePath.join(root.root, ACCESS_RULES_DIR, ACCESS_RULES_FILE_NAME));
}

/** A root's scratch directory as the model sees it, or `undefined` when its rules name none. */
export function scratchForDisplay(root: CompiledAccessRoot): string | undefined {
  const scratchDir = root.file?.scratchDir;
  return scratchDir === undefined
    ? undefined
    : slashed(nodePath.join(root.root, ...scratchDir.split("/")));
}

/** Why the decision gave the path its level, naming the rule that hit. */
export function describeAccessSource(
  decision: AccessDecision,
  roots: readonly CompiledAccessRoot[],
): string {
  const source = decision.source;
  const rootOf = (root: string) => roots.find((candidate) => candidate.root === root);
  switch (source.kind) {
    case "rule":
    case "scratch": {
      const root = rootOf(source.root);
      const file = root ? rulesFileForDisplay(root) : slashed(source.root);
      return `the rule "${source.rulePath}": "${decision.access}" in ${file}`;
    }
    case "rules-file":
      return "it is an access rules file, which only the user changes (every change waits for the user's approval)";
    case "linked-worktree": {
      const root = rootOf(source.root);
      const file = root ? rulesFileForDisplay(root) : slashed(source.root);
      return `the rule "${source.rulePath}": "none" in ${file} also covers the same place in ${slashed(source.worktree)}, another worktree of that repository`;
    }
    case "unresolvable":
      return `while access rules are in effect, a path whose target cannot be told is no-access (${source.error})`;
    case "default":
      return "the access rules";
  }
}

/**
 * Where the model may write instead: the scratch directory of the root whose rule hit, else
 * those of the other roots, else a note that the rules name none.
 */
export function describeScratch(
  decision: AccessDecision,
  roots: readonly CompiledAccessRoot[],
): string {
  const source = decision.source;
  const decidingRoot = "root" in source ? source.root : undefined;
  const ordered = [
    ...roots.filter((root) => root.root === decidingRoot),
    ...roots.filter((root) => root.root !== decidingRoot),
  ];
  const scratches = [
    ...new Set(ordered.map(scratchForDisplay).filter((s): s is string => s !== undefined)),
  ];
  if (scratches.length === 0) return "The access rules name no scratch directory.";
  const list = scratches.join(", ");
  return `Write work files and temporary files under the scratch directory: ${list}.`;
}
