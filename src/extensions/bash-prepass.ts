import * as path from "node:path";
import { Language, Parser, type Node } from "web-tree-sitter";

// ----------------------------------------------------------------------------
// Shell review pre-pass: a deterministic parse layer (web-tree-sitter +
// tree-sitter-bash wasm) that runs beside the LLM judge for `bash` tool calls.
//
// vscode-independent leaf, same shape as ./shell-review-core.ts: no `vscode`
// import, so the eval harness and unit tests import it directly.
//
// What the pre-pass may do, and nothing more:
//  - add path candidates that sit in a syntactic path position (redirect
//    target, cd/pushd, source/., git -C / --git-dir= / --work-tree=) to the
//    judge's paths. The caller merges them; it never replaces the judge's set,
//    so stage 1 can only get stricter.
//  - report literal absolute / `..` words outside those positions (observed
//    candidates). These are logged and not enforced as paths: regexes, option
//    values and `cmd //c` would otherwise be blocked. A shared session checks
//    only the ones that land in a closed place (checkShellAccess).
//  - raise the verdict floor to "undetermined" on a parse failure or an
//    interpreter sink. It never lowers a verdict and never skips the judge.
//  - decide the bundled-tooling exemption from the AST.
//  - report, beside those, the access each enforced candidate implies, the
//    directories each command may start in, and each git command's
//    subcommand (see "execution directories" below). No decision reads them.
//
// "Literal" is a syntactic property, not a safety claim: `bash -c 'rm -rf x'`
// is all-literal. A literal Word's `value` is the string bash actually passes
// (quote removal applied), so a checked path is the executed path.
// ----------------------------------------------------------------------------

/** Parse budget: longer inputs are not parsed and report `too_long`. */
export const PREPASS_MAX_INPUT_CHARS = 100_000;

export type PrepassStatus = "ok" | "error" | "too_long" | "unavailable";

export interface Word {
  /** Source text of the node. */
  raw: string;
  /** The value bash passes at run time; null when the word is not literal. */
  value: string | null;
  literal: boolean;
  /**
   * "double" / "single" / "ansi_c" mean exactly one `string` / `raw_string` /
   * `ansi_c_string` node. A concatenation is always "mixed", even when every
   * segment shares a quote type (`"a""b"`), so "double" identifies a single
   * double-quoted string.
   */
  quoting: "none" | "double" | "single" | "ansi_c" | "mixed";
}

export interface SimpleCommand {
  name: Word;
  args: Word[];
  assignments: string[];
  redirects: { target: Word }[];
  /** True unless the command is reached from `program` only through lists, pipelines, `!` and redirected statements. */
  nested: boolean;
  /** Directories the command may start in. */
  execDirs: ExecDir[];
  /** Set when the basename of the command name is `git`. */
  git: GitInvocation | null;
}

/**
 * A directory a command may start in: the literal `cd` / `pushd` targets that
 * lead there, in order, from the directory the input starts in (`[]` is that
 * directory; resolve left to right, so an absolute target restarts the chain),
 * or "unknown" after a directory change the pre-pass cannot follow. Targets are
 * spelled as in enforcedPathCandidates (MSYS and `~` forms unresolved). An
 * empty set means the command is never reached: every path to it ends in `exit`.
 */
export type ExecDir = readonly string[] | "unknown";

export interface GitInvocation {
  /** The first word after git's global options, where collecting `-C` and friends stops; null when there is none. */
  subcommand: Word | null;
  /** Where git runs: the command's execDirs with each `-C` applied in order ("unknown" after a non-literal one). */
  execDirs: ExecDir[];
}

export type PathPosition = "redirect" | "cd" | "source" | "git-dir" | "arg" | "command_name";

export interface PathCandidate {
  value: string;
  raw: string;
  position: PathPosition;
}

/** `<` reads; every other file redirect writes; cd, pushd, source and git's global options read. */
export type PathAccess = "read" | "write";

export interface AccessPathCandidate extends PathCandidate {
  access: PathAccess;
  /**
   * Directories a relative `value` resolves against: where its command or
   * redirected statement starts, after the earlier `-C` of the same git command.
   */
  baseDirs: ExecDir[];
}

export interface PrepassFlags {
  commandSubstitution: boolean;
  processSubstitution: boolean;
  subshell: boolean;
  pipeline: boolean;
  list: boolean;
  redirect: boolean;
  heredoc: boolean;
  variableExpansion: boolean;
  variableAssignment: boolean;
  functionDefinition: boolean;
  controlFlow: boolean;
  background: boolean;
  comment: boolean;
}

export interface PrepassResult {
  /** "error" = the tree has an ERROR or MISSING node; no analysis fields are filled then. */
  status: PrepassStatus;
  /** Types of `program`'s named children. */
  topLevel: string[];
  /** Every `command` node, including those inside $(), subshells, function and loop bodies. */
  commands: SimpleCommand[];
  flags: PrepassFlags;
  /** Literal path-position values, enforced like the judge's paths. */
  enforcedPathCandidates: PathCandidate[];
  /**
   * enforcedPathCandidates in the same order, each with its access and base
   * directories. runBashPrepass always sets it (empty unless status is "ok");
   * a result built without it carries no such candidates.
   */
  accessPathCandidates?: AccessPathCandidate[];
  /**
   * Literal absolute or `..`-leading words, and unquoted `~` / `~/...` words (in their `~` form),
   * outside path positions; logged, and checked only where a shared session's closed place holds
   * them or lies under them.
   */
  observedPathCandidates: PathCandidate[];
  /** Raw text of non-literal values in path positions. */
  unresolvedPathPositions: string[];
  /** Dynamic content reaches an interpreter (eval/exec, non-literal source, sh -c, stdin-fed interpreter). */
  interpreterSink: boolean;
}

// ----------------------------------------------------------------------------
// Initialization: once per extension-host process, not per session factory.
// workspace-sandbox is registered with childPolicy "include", so a factory
// runs for every in-process child session; a per-factory memo would repeat the
// wasm init + language load (and their RSS) for each child. The parser is
// session-independent.
//
// A failed init does not block anything: every later call returns
// "unavailable" and the judge decides alone. There is deliberately no fallback
// to the old character-set exemption gate — two predicates for one decision is
// the drift this module removes. The user-facing notice is handed out once per
// process (claimPrepassUnavailableNotice); per-session console logging is the
// caller's.
// ----------------------------------------------------------------------------

/** Maps a wasm file name ("web-tree-sitter.wasm", "tree-sitter-bash.wasm") to its path. */
export type PrepassWasmLocator = (fileName: string) => string;

const BASH_LANGUAGE_WASM = "tree-sitter-bash.wasm";

// The bundled extension.cjs sits in dist/ next to web-tree-sitter.wasm and
// tree-sitter-bash.wasm, which scripts/copy-assets.cjs places there.
const defaultWasmLocator: PrepassWasmLocator = (fileName) => path.join(__dirname, fileName);

let parserPromise: Promise<Parser | null> | undefined;
let initFailure: string | undefined;
let unavailableNoticeClaimed = false;

/**
 * Starts (or joins) the process-wide parser initialization. The first call's
 * locator wins; later calls return the same memoized result. Resolves to
 * whether the parser is usable.
 */
export async function initBashPrepass(
  locate: PrepassWasmLocator = defaultWasmLocator,
): Promise<boolean> {
  parserPromise ??= (async () => {
    try {
      await Parser.init({ locateFile: (name: string) => locate(name) });
      const language = await Language.load(locate(BASH_LANGUAGE_WASM));
      const parser = new Parser();
      parser.setLanguage(language);
      return parser;
    } catch (e) {
      initFailure = e instanceof Error ? e.message : String(e);
      return null;
    }
  })();
  return (await parserPromise) !== null;
}

/** The init error message, when initialization has failed. */
export function bashPrepassInitFailure(): string | undefined {
  return initFailure;
}

/**
 * The user-facing notice for a failed init, returned to exactly one caller per
 * process; undefined before a failure and after the notice was claimed.
 */
export function claimPrepassUnavailableNotice(): string | undefined {
  if (initFailure === undefined || unavailableNoticeClaimed) return undefined;
  unavailableNoticeClaimed = true;
  return (
    `Shell review: the command parser failed to load (${initFailure}). ` +
    "Commands are still reviewed by the model, but the parser-based checks are off, " +
    "and bundled-tooling commands such as llm-wiki ask for confirmation again " +
    "when the reviewer does not judge them ok."
  );
}

// ----------------------------------------------------------------------------
// Entry point
// ----------------------------------------------------------------------------

function emptyFlags(): PrepassFlags {
  return {
    commandSubstitution: false,
    processSubstitution: false,
    subshell: false,
    pipeline: false,
    list: false,
    redirect: false,
    heredoc: false,
    variableExpansion: false,
    variableAssignment: false,
    functionDefinition: false,
    controlFlow: false,
    background: false,
    comment: false,
  };
}

function emptyResult(status: PrepassStatus, topLevel: string[] = []): PrepassResult {
  return {
    status,
    topLevel,
    commands: [],
    flags: emptyFlags(),
    enforcedPathCandidates: [],
    accessPathCandidates: [],
    observedPathCandidates: [],
    unresolvedPathPositions: [],
    interpreterSink: false,
  };
}

function exceedsCharLimit(input: string): boolean {
  if (input.length <= PREPASS_MAX_INPUT_CHARS) return false;
  let count = 0;
  for (const _ of input) {
    if (++count > PREPASS_MAX_INPUT_CHARS) return true;
  }
  return false;
}

/**
 * Parses `input` and derives the pre-pass result. `input` is the command as
 * the review sees it without the host's worktree preamble line:
 * `withShellCommandPrefix(stripShellPreamble(command, "bash", root), prefix)`.
 * Call it for the bash dialect only — tree-sitter-bash accepts PowerShell text
 * as valid bash.
 */
export async function runBashPrepass(
  input: string,
  locate: PrepassWasmLocator = defaultWasmLocator,
): Promise<PrepassResult> {
  if (!(await initBashPrepass(locate))) return emptyResult("unavailable");
  const parser = await parserPromise;
  if (!parser) return emptyResult("unavailable");
  if (exceedsCharLimit(input)) return emptyResult("too_long");

  const tree = parser.parse(input);
  if (!tree) return emptyResult("error");
  try {
    const root = tree.rootNode;
    const topLevel = root.namedChildren.filter(isNode).map((n) => n.type);
    if (root.hasError) return emptyResult("error", topLevel);
    return analyze(root, topLevel);
  } finally {
    tree.delete();
  }
}

// ----------------------------------------------------------------------------
// Words: literal-ness and value derivation
// ----------------------------------------------------------------------------

function isNode(n: Node | null): n is Node {
  return n !== null;
}

// Unquoted glob and brace characters make a word non-literal. Checked per
// unquoted word segment: tree-sitter splits `{a,b}`, `{a..c}` and `a[b]c` into
// sibling words inside a concatenation, so the braces sit in their own `{`/`}`
// segments while the middle segment carries none. Any `{` `}` `[` `]` `*` `?`
// in an unquoted segment counts, escaped or not — an over-approximation that
// only moves words to the non-literal side.
const UNQUOTED_EXPANSION_CHARS = /[*?[\]{}]/;

/** bash quote removal for an unquoted word: a backslash makes the next character literal. */
function unquoteWord(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] as string;
    if (ch === "\\" && i + 1 < raw.length) {
      out += raw[i + 1];
      i++;
    } else if (ch !== "\\") {
      out += ch;
    }
  }
  return out;
}

const DOUBLE_QUOTE_ESCAPABLE = new Set(["\\", "$", "`", '"']);

/**
 * Value of the text between a pair of double quotes: only `\\ \$ \` \"` and
 * backslash-newline are escapes; every other backslash stays (`"c:\Users\x"`
 * keeps its backslashes). tree-sitter keeps escapes inside `string_content`
 * text, so this works on the raw text.
 */
function unquoteDoubleQuoted(inner: string): string {
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i] as string;
    const next = inner[i + 1];
    if (ch === "\\" && next !== undefined) {
      if (DOUBLE_QUOTE_ESCAPABLE.has(next)) {
        out += next;
        i++;
        continue;
      }
      if (next === "\n") {
        i++;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

interface Segment {
  literal: boolean;
  value: string | null;
  quoting: Word["quoting"];
}

function segment(node: Node): Segment {
  switch (node.type) {
    case "word": {
      const raw = node.text;
      if (UNQUOTED_EXPANSION_CHARS.test(raw))
        return { literal: false, value: null, quoting: "none" };
      return { literal: true, value: unquoteWord(raw), quoting: "none" };
    }
    case "number":
      return { literal: true, value: node.text, quoting: "none" };
    case "raw_string":
      return { literal: true, value: node.text.slice(1, -1), quoting: "single" };
    case "string": {
      // The string spans several string_content nodes when it holds a literal
      // newline, and the newline itself belongs to none of them — so the value
      // comes from the text between the quotes, not from the children.
      const literal = node.namedChildren.every((c) => c !== null && c.type === "string_content");
      const text = node.text;
      return literal
        ? { literal: true, value: unquoteDoubleQuoted(text.slice(1, -1)), quoting: "double" }
        : { literal: false, value: null, quoting: "double" };
    }
    case "ansi_c_string":
      return { literal: false, value: null, quoting: "ansi_c" };
    default:
      return { literal: false, value: null, quoting: "none" };
  }
}

function toWord(node: Node): Word {
  const raw = node.text;
  if (node.type === "concatenation") {
    const parts = node.children.filter(isNode).map(segment);
    // A leading unquoted `~` is tilde expansion, whose value is not static.
    const literal = !raw.startsWith("~") && parts.length > 0 && parts.every((p) => p.literal);
    return {
      raw,
      value: literal ? parts.map((p) => p.value ?? "").join("") : null,
      literal,
      quoting: "mixed",
    };
  }
  const seg = segment(node);
  const literal = seg.literal && !(node.type === "word" && raw.startsWith("~"));
  return { raw, value: literal ? seg.value : null, literal, quoting: seg.quoting };
}

/**
 * An unquoted `~` or `~/...` word: not literal (bash expands it), yet a path
 * the downstream check resolves the same way the judge's verbatim `~` paths
 * are resolved. Returns the de-backslashed `~` form, or null. `~user` forms
 * are not handled and stay unresolved.
 */
function homeTildePath(node: Node): string | null {
  if (node.type !== "word") return null;
  const raw = node.text;
  if (raw !== "~" && !raw.startsWith("~/")) return null;
  if (UNQUOTED_EXPANSION_CHARS.test(raw)) return null;
  return unquoteWord(raw);
}

// ----------------------------------------------------------------------------
// Tree analysis
// ----------------------------------------------------------------------------

const CONTROL_FLOW_TYPES = new Set([
  "for_statement",
  "c_style_for_statement",
  "while_statement",
  "if_statement",
  "case_statement",
]);

// Ancestors through which a command still counts as a top-level statement.
const STATEMENT_WRAPPERS = new Set(["redirected_statement", "pipeline", "list", "negated_command"]);

interface CommandInfo {
  node: Node;
  name: Word;
  nameNode: Node | null;
  argNodes: Node[];
  simple: SimpleCommand;
}

function isNested(command: Node): boolean {
  let p = command.parent;
  while (p !== null) {
    if (p.type === "program") return false;
    if (!STATEMENT_WRAPPERS.has(p.type)) return true;
    p = p.parent;
  }
  return true;
}

function fieldChildren(node: Node, field: string): Node[] {
  const out: Node[] = [];
  for (let i = 0; i < node.childCount; i++) {
    if (node.fieldNameForChild(i) === field) {
      const c = node.child(i);
      if (c) out.push(c);
    }
  }
  return out;
}

/** The node of a redirect that names its target, plus extra destinations bash treats as arguments. */
function redirectTarget(redirect: Node): { target: Node; extra: Node[] } {
  if (redirect.type === "file_redirect") {
    const dests = fieldChildren(redirect, "destination");
    const [first, ...extra] = dests;
    return { target: first ?? redirect, extra };
  }
  if (redirect.type === "herestring_redirect") {
    const target = redirect.namedChildren.find((c) => c !== null && c.type !== "file_descriptor");
    return { target: target ?? redirect, extra: [] };
  }
  const start = redirect.namedChildren.find((c) => c !== null && c.type === "heredoc_start");
  return { target: start ?? redirect, extra: [] };
}

function commandRedirects(command: Node): Node[] {
  const own = fieldChildren(command, "redirect");
  const parent = command.parent;
  if (
    parent?.type === "redirected_statement" &&
    parent.childForFieldName("body")?.id === command.id
  ) {
    return [...own, ...fieldChildren(parent, "redirect")];
  }
  return own;
}

function buildCommand(node: Node): CommandInfo {
  const nameField = node.childForFieldName("name");
  const nameNode = nameField?.namedChildren.find(isNode) ?? null;
  const name: Word = nameNode
    ? toWord(nameNode)
    : { raw: nameField?.text ?? "", value: null, literal: false, quoting: "none" };
  const argNodes = fieldChildren(node, "argument");
  const redirects: { target: Word }[] = [];
  for (const r of commandRedirects(node)) {
    const { target, extra } = redirectTarget(r);
    redirects.push({ target: toWord(target) });
    // `echo x >a b`: bash redirects to `a` and passes `b` as an argument.
    argNodes.push(...extra);
  }
  const assignments = node.namedChildren
    .filter((c): c is Node => c !== null && c.type === "variable_assignment")
    .map((c) => c.text);
  return {
    node,
    name,
    nameNode,
    argNodes,
    simple: {
      name,
      args: argNodes.map(toWord),
      assignments,
      redirects,
      nested: isNested(node),
      execDirs: [],
      git: null,
    },
  };
}

function basenameOf(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? value;
  return base.toLowerCase().endsWith(".exe") ? base.slice(0, -4) : base;
}

// --- path candidates --------------------------------------------------------

interface CandidateSink {
  enforced: PathCandidate[];
  access: AccessPathCandidate[];
  unresolved: string[];
  enforcedNodeIds: Set<number>;
}

interface PositionUse {
  access: PathAccess;
  baseDirs: ExecDir[];
}

function addPathPosition(
  node: Node,
  position: PathPosition,
  out: CandidateSink,
  use: PositionUse,
  valueOverride?: string,
): void {
  out.enforcedNodeIds.add(node.id);
  const enforce = (value: string, raw: string) => {
    out.enforced.push({ value, raw, position });
    out.access.push({ value, raw, position, access: use.access, baseDirs: [...use.baseDirs] });
  };
  if (valueOverride !== undefined) {
    enforce(valueOverride, node.text);
    return;
  }
  const word = toWord(node);
  if (word.literal && word.value !== null) {
    enforce(word.value, word.raw);
    return;
  }
  const home = homeTildePath(node);
  if (home !== null) {
    enforce(home, word.raw);
    return;
  }
  out.unresolved.push(word.raw);
}

const CD_OPTION = /^-[LPe@]+$/;

function collectCdTarget(cmd: CommandInfo, out: CandidateSink, use: PositionUse): void {
  for (const arg of cmd.argNodes) {
    const w = toWord(arg);
    if (w.literal && w.value === "--") continue;
    if (w.literal && w.value !== null && CD_OPTION.test(w.value)) continue;
    // `cd -` (previous directory) and pushd's `+N` / `-N` stack rotation are not paths.
    if (w.literal && w.value !== null && (w.value === "-" || /^[+-]\d+$/.test(w.value))) return;
    addPathPosition(arg, "cd", out, use);
    return;
  }
}

// git global options that take their value as the next argument.
const GIT_GLOBAL_OPTS_WITH_VALUE = new Set([
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--super-prefix",
]);

/** The directories after `git -C <node>`: each -C applies to the directory the previous one left. */
function gitChdir(dirs: ExecDir[], node: Node): ExecDir[] {
  if (dirs.length === 0) return dirs;
  const w = toWord(node);
  const value = w.literal && w.value !== null ? w.value : homeTildePath(node);
  return value === null ? [UNKNOWN_DIR] : cdInto(dirs, value);
}

function collectGitPaths(cmd: CommandInfo, out: CandidateSink, dirs: ExecDir[]): GitInvocation {
  // Global options only: they end at the subcommand. After it, `-C` means
  // something else (copy detection in `git log -C`).
  // git reads a relative --git-dir= / --work-tree= from the directory the last
  // -C leaves, wherever the option stands, so their base is known only at the end.
  const args = cmd.argNodes;
  const found: { node: Node; value?: string; baseDirs: ExecDir[] | null }[] = [];
  let current = dirs;
  let subcommand: Word | null = null;
  for (let i = 0; i < args.length; i++) {
    const node = args[i] as Node;
    const w = toWord(node);
    if (!w.literal || w.value === null) {
      if (!w.raw.startsWith("-")) {
        subcommand = w;
        break;
      }
      continue;
    }
    const v = w.value;
    if (!v.startsWith("-")) {
      subcommand = w;
      break;
    }
    if (v === "-C") {
      const next = args[i + 1];
      if (next) {
        found.push({ node: next, baseDirs: current });
        current = gitChdir(current, next);
      }
      i++;
      continue;
    }
    for (const opt of ["--git-dir=", "--work-tree="]) {
      if (v.startsWith(opt)) found.push({ node, value: v.slice(opt.length), baseDirs: null });
    }
    if (GIT_GLOBAL_OPTS_WITH_VALUE.has(v)) i++;
  }
  for (const f of found) {
    const use: PositionUse = { access: "read", baseDirs: f.baseDirs ?? current };
    addPathPosition(f.node, "git-dir", out, use, f.value);
  }
  return { subcommand, execDirs: current };
}

// `>&` / `<&` followed by a number or `-` duplicates or closes a descriptor;
// with any other word it opens that file.
function redirectOperator(redirect: Node): string {
  return redirect.children.find((c) => c !== null && !c.isNamed)?.type ?? "";
}

function isFdDuplication(redirect: Node, target: Node): boolean {
  const op = redirectOperator(redirect);
  if (op !== ">&" && op !== "<&") return false;
  return target.type === "number" || target.text === "-";
}

function collectRedirectPath(redirect: Node, out: CandidateSink, baseDirs: ExecDir[]): void {
  const dest = fieldChildren(redirect, "destination")[0];
  if (!dest) return;
  if (isFdDuplication(redirect, dest)) return;
  // `<` reads. `>`, `>>`, `&>`, `&>>`, `>|`, `<>` and a `>&` that opens a file
  // write; so does `<&` with a file name, which bash refuses as ambiguous.
  const access: PathAccess = redirectOperator(redirect) === "<" ? "read" : "write";
  addPathPosition(dest, "redirect", out, { access, baseDirs });
}

// --- observed candidates ----------------------------------------------------

const ABSOLUTE_OR_PARENT = /^(?:\/|[A-Za-z]:[\\/]|\\\\|\.\.)/;

function observedValue(value: string): string | null {
  // An option value (`--prefix=/usr/local`) is checked after its `=`.
  const probe =
    value.startsWith("-") && value.includes("=") ? value.slice(value.indexOf("=") + 1) : value;
  return ABSOLUTE_OR_PARENT.test(probe) ? probe : null;
}

// `skip` holds enforced nodes and grows with each observed one: an extra
// redirect destination is both an argument and a destination node.
function addObserved(
  node: Node,
  position: PathPosition,
  out: PathCandidate[],
  skip: Set<number>,
): void {
  if (skip.has(node.id)) return;
  skip.add(node.id);
  const w = toWord(node);
  if (!w.literal || w.value === null) {
    const home = homeTildePath(node);
    if (home !== null) out.push({ value: home, raw: w.raw, position });
    return;
  }
  const value = observedValue(w.value);
  if (value !== null) out.push({ value, raw: w.raw, position });
}

// --- interpreter sinks ------------------------------------------------------

const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const STDIN_INTERPRETERS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "python",
  "python3",
  "node",
  "perl",
  "ruby",
  "pwsh",
  "powershell",
]);

function isShortCluster(value: string, letter: string): boolean {
  return /^-[A-Za-z]+$/.test(value) && value.includes(letter);
}

/** Options that make an interpreter take its program from an argument instead of stdin. */
function takesInlineProgram(interpreter: string, value: string): boolean {
  if (SHELLS.has(interpreter)) return isShortCluster(value, "c");
  switch (interpreter) {
    case "python":
    case "python3":
      return isShortCluster(value, "c");
    case "node":
      return (
        isShortCluster(value, "e") ||
        isShortCluster(value, "p") ||
        value === "--eval" ||
        value === "--print"
      );
    case "perl":
      return isShortCluster(value, "e") || isShortCluster(value, "E");
    case "ruby":
      return isShortCluster(value, "e");
    default:
      return /^-(c|command|encodedcommand|e|ec|enc)$/i.test(value);
  }
}

function shellDashCSink(args: Word[]): boolean {
  const c = args.findIndex((a) => a.literal && a.value !== null && isShortCluster(a.value, "c"));
  if (c < 0) return false;
  const program = args.slice(c + 1).find((a) => !(a.literal && a.value?.startsWith("-")));
  return program !== undefined && !program.literal;
}

function readsProgramFromStdin(interpreter: string, args: Word[]): boolean {
  for (const a of args) {
    if (!a.literal || a.value === null) return false;
    if (a.value === "-") continue;
    if (!a.value.startsWith("-")) return false;
    if (takesInlineProgram(interpreter, a.value)) return false;
  }
  return true;
}

function commandSink(cmd: CommandInfo): boolean {
  if (!cmd.name.literal || cmd.name.value === null) return false;
  const name = cmd.name.value;
  const args = cmd.simple.args;
  if (name === "eval" || name === "exec") return args.some((a) => !a.literal);
  if (name === "source" || name === ".") {
    const target = cmd.argNodes[0];
    return target !== undefined && !toWord(target).literal && homeTildePath(target) === null;
  }
  if (SHELLS.has(basenameOf(name))) return shellDashCSink(args);
  return false;
}

function unwrapStatement(node: Node): Node | null {
  let n: Node | null = node;
  while (n && (n.type === "redirected_statement" || n.type === "negated_command")) {
    n =
      n.type === "redirected_statement"
        ? n.childForFieldName("body")
        : (n.namedChildren.find(isNode) ?? null);
  }
  return n;
}

function pipelineTailSink(pipeline: Node, infoById: Map<number, CommandInfo>): boolean {
  const last = pipeline.namedChildren.filter(isNode).pop();
  const tail = last ? unwrapStatement(last) : null;
  if (!tail || tail.type !== "command") return false;
  const cmd = infoById.get(tail.id);
  if (!cmd || !cmd.name.literal || cmd.name.value === null) return false;
  const interpreter = basenameOf(cmd.name.value);
  if (!STDIN_INTERPRETERS.has(interpreter)) return false;
  return readsProgramFromStdin(interpreter, cmd.simple.args);
}

// --- execution directories --------------------------------------------------
//
// Where each command may start, from literal `cd` / `pushd` followed through
// the top-level sequence, `&&` / `||` lists, `!`, `{ }` groups and subshells.
// Each statement leaves a set of directories per exit status:
//  - `cd X && B` starts B in X; `cd X || C` starts C where cd started;
//  - `cd X; B` (or a newline) starts B in either: cd may fail and B still runs;
//  - `exit` ends the shell it runs in, so `cd X || exit; B` starts B in X only.
//    `return` outside a function does not: a `bash -c` shell reports an error
//    and goes on, so `cd X || return; B` starts B in either;
//  - a subshell, `$( )`, `<( )`, a pipeline element and a statement ended by
//    `&` run in a child shell, so their cds stay there;
//  - a redirect is opened where its command starts, before a cd in it runs.
//    tree-sitter hangs a trailing redirect on a whole list, pipeline or `!`
//    (`cd a && echo x > out`); bash gives it to the last command, so it is
//    opened where that command starts.
// "unknown" joins the set after a directory change the walk cannot follow:
// `cd -`, a bare or non-literal cd, `pushd` without a literal directory,
// `popd`, `builtin cd` / `command cd`, a cd inside a control structure or a
// function body, and a function named after a command the walk interprets.
// Commands inside such a control structure, and in every function body (it
// runs where it is called), may start in an unknown directory too.
// Code the walk cannot see is not followed: a sourced file, `eval`, `sh -c`,
// a command named by a variable, aliases, CDPATH.

const UNKNOWN_DIR = "unknown";
const START_DIRS: ExecDir[] = [[]];
/** Known directories kept per set; more turn the rest into "unknown". */
const MAX_EXEC_DIRS = 16;
/** cd targets kept per chain; a longer chain turns into "unknown". */
const MAX_CD_CHAIN = 16;

const DIR_COMMANDS = new Set(["cd", "pushd", "popd"]);
const DIR_COMMAND_WRAPPERS = new Set(["builtin", "command"]);
// A function with one of these names voids what the walk assumes they do.
const INTERPRETED_NAMES = new Set([...DIR_COMMANDS, ...DIR_COMMAND_WRAPPERS, "exit", "return"]);
const SUBSTITUTION_TYPES = new Set(["command_substitution", "process_substitution"]);
// Constructs whose commands run in a child shell.
const CHILD_SHELL_TYPES = new Set([...SUBSTITUTION_TYPES, "subshell", "pipeline"]);

/** Deduplicated union: known directories in first-seen order, then "unknown". */
function dirSet(...groups: readonly (readonly ExecDir[])[]): ExecDir[] {
  const seen = new Set<string>();
  const out: ExecDir[] = [];
  let unknown = false;
  for (const group of groups) {
    for (const dir of group) {
      if (dir === UNKNOWN_DIR) {
        unknown = true;
        continue;
      }
      const key = JSON.stringify(dir);
      if (seen.has(key)) continue;
      seen.add(key);
      if (out.length < MAX_EXEC_DIRS) out.push(dir);
      else unknown = true;
    }
  }
  if (unknown) out.push(UNKNOWN_DIR);
  return out;
}

function cdInto(dirs: readonly ExecDir[], target: string): ExecDir[] {
  return dirSet(
    dirs.map((d) => (d === UNKNOWN_DIR || d.length >= MAX_CD_CHAIN ? UNKNOWN_DIR : [...d, target])),
  );
}

/** `dirs` plus "unknown"; a command that is never reached stays unreached. */
function withUnknown(dirs: readonly ExecDir[]): ExecDir[] {
  return dirs.length === 0 ? [] : dirSet(dirs, [UNKNOWN_DIR]);
}

/** Where execution goes on after a statement, by its exit status; an empty set does not go on. */
interface DirOutcome {
  ok: ExecDir[];
  fail: ExecDir[];
}

interface DirWalk {
  infoById: Map<number, CommandInfo>;
  /** Start directories of each `command`, by node id. */
  commands: Map<number, ExecDir[]>;
  /** Start directories of each statement, by node id; a redirected statement holds where its redirects open. */
  statements: Map<number, ExecDir[]>;
  /** A function was named after a command the walk interprets. */
  shadowed: boolean;
}

function statementChildren(node: Node): Node[] {
  return node.namedChildren.filter((c): c is Node => c !== null && c.type !== "comment");
}

/** The statement a redirect on a redirected statement with this body belongs to in bash. */
function redirectOwner(body: Node): Node {
  let n = body;
  while (n.type === "list" || n.type === "pipeline" || n.type === "negated_command") {
    const last = statementChildren(n).pop();
    if (!last) break;
    n = last;
  }
  return n;
}

function functionName(definition: Node): string | null {
  const name = definition.childForFieldName("name");
  return name ? unquoteWord(name.text) : null;
}

/** The literal directory a cd / pushd moves to, or null when the walk cannot follow it. */
function trackedCdTarget(cmd: CommandInfo, name: string): string | null {
  let options = true;
  for (const arg of cmd.argNodes) {
    const w = toWord(arg);
    if (options && w.literal && w.value !== null) {
      if (w.value === "--") {
        options = false;
        continue;
      }
      if (name === "cd" && CD_OPTION.test(w.value)) continue;
      // `cd -`, pushd's `+N` / `-N` rotation and `-n` (stack only), and any other option.
      if (w.value.startsWith("-") || /^\+\d+$/.test(w.value)) return null;
    }
    return w.literal && w.value !== null ? w.value : homeTildePath(arg);
  }
  // A bare cd goes to $HOME; a bare pushd swaps the top two directories.
  return null;
}

/** Whether `builtin` / `command` runs cd, pushd or popd, or a word that may be one. */
function wrapsDirCommand(cmd: CommandInfo): boolean {
  for (const w of cmd.simple.args) {
    if (w.literal && w.value !== null && w.value.startsWith("-")) continue;
    return !w.literal || w.value === null || DIR_COMMANDS.has(w.value);
  }
  return false;
}

function changesDir(cmd: CommandInfo): boolean {
  const name = cmd.name.literal ? cmd.name.value : null;
  if (name === null) return false;
  return DIR_COMMANDS.has(name) || (DIR_COMMAND_WRAPPERS.has(name) && wrapsDirCommand(cmd));
}

/**
 * Whether a directory change sits under `node`. With `leaking`, only one that
 * can outlive `node`: changes inside a child shell are skipped.
 */
function hasDirChange(node: Node, infoById: Map<number, CommandInfo>, leaking: boolean): boolean {
  const stack: Node[] = [node];
  while (stack.length > 0) {
    const n = stack.pop() as Node;
    if (n.type === "command") {
      const info = infoById.get(n.id);
      if (info && changesDir(info)) return true;
    } else if (n.type === "function_definition") {
      const name = functionName(n);
      if (name !== null && INTERPRETED_NAMES.has(name)) return true;
    }
    if (leaking && n.id !== node.id && CHILD_SHELL_TYPES.has(n.type)) continue;
    for (const c of n.namedChildren) if (c) stack.push(c);
  }
  return false;
}

function hasCommandOutsideSubstitution(node: Node): boolean {
  const stack: Node[] = [node];
  while (stack.length > 0) {
    const n = stack.pop() as Node;
    if (n.type === "command") return true;
    if (n.id !== node.id && SUBSTITUTION_TYPES.has(n.type)) continue;
    for (const c of n.namedChildren) if (c) stack.push(c);
  }
  return false;
}

/** Gives every command and statement under `node` the start set `dirs`; a function body adds "unknown". */
function markAll(w: DirWalk, node: Node, dirs: ExecDir[]): void {
  const stack: [Node, ExecDir[]][] = [[node, dirs]];
  while (stack.length > 0) {
    const [n, d] = stack.pop() as [Node, ExecDir[]];
    let inner = d;
    if (n.type === "command") w.commands.set(n.id, d);
    w.statements.set(n.id, d);
    if (n.type === "function_definition") {
      inner = withUnknown(d);
      w.statements.set(n.id, inner);
      const name = functionName(n);
      if (name !== null && INTERPRETED_NAMES.has(name)) w.shadowed = true;
    }
    for (const c of n.namedChildren) if (c) stack.push([c, inner]);
  }
}

/** Walks the `$( )` / `<( )` under `node`, outside any other one, as child shells starting in `start`. */
function walkSubstitutions(w: DirWalk, node: Node, start: ExecDir[]): void {
  const stack: Node[] = node.namedChildren.filter(isNode);
  while (stack.length > 0) {
    const n = stack.pop() as Node;
    if (SUBSTITUTION_TYPES.has(n.type)) {
      walkSequence(w, n, start);
      continue;
    }
    for (const c of n.namedChildren) if (c) stack.push(c);
  }
}

function walkSequence(w: DirWalk, container: Node, start: ExecDir[]): DirOutcome {
  let current = start;
  let last: DirOutcome = { ok: start, fail: [] };
  for (let i = 0; i < container.childCount; i++) {
    const child = container.child(i);
    if (!child || !child.isNamed || child.type === "comment") continue;
    const next = container.child(i + 1);
    if (next && !next.isNamed && next.type === "&") {
      walkStatement(w, child, current);
      last = { ok: current, fail: [] };
      continue;
    }
    last = walkStatement(w, child, current);
    current = dirSet(last.ok, last.fail);
  }
  return last;
}

function walkStatement(w: DirWalk, node: Node, start: ExecDir[]): DirOutcome {
  w.statements.set(node.id, start);
  switch (node.type) {
    case "command":
      return walkCommand(w, node, start);
    case "list":
      return walkList(w, node, start);
    case "pipeline":
      for (const part of statementChildren(node)) walkStatement(w, part, start);
      return { ok: start, fail: start };
    case "negated_command": {
      const inner = statementChildren(node)[0];
      if (!inner) return { ok: start, fail: start };
      const o = walkStatement(w, inner, start);
      return { ok: o.fail, fail: o.ok };
    }
    case "redirected_statement": {
      const body = node.childForFieldName("body");
      const o = body ? walkStatement(w, body, start) : { ok: start, fail: start };
      const opensIn = (body && w.statements.get(redirectOwner(body).id)) ?? start;
      w.statements.set(node.id, opensIn);
      for (const r of fieldChildren(node, "redirect")) walkSubstitutions(w, r, opensIn);
      // A redirect that cannot be opened skips its command.
      return { ok: o.ok, fail: dirSet(o.fail, start) };
    }
    case "subshell":
      walkSequence(w, node, start);
      return { ok: start, fail: start };
    case "compound_statement":
      return walkSequence(w, node, start);
    case "function_definition": {
      markAll(w, node, start);
      const after = hasDirChange(node, w.infoById, true) ? withUnknown(start) : start;
      return { ok: after, fail: [] };
    }
    default:
      return walkOpaque(w, node, start);
  }
}

function walkList(w: DirWalk, node: Node, start: ExecDir[]): DirOutcome {
  // `a && b || c` nests on the left, ((a && b) || c): walk the left spine in a loop.
  const rights: { and: boolean; node: Node }[] = [];
  let head = node;
  while (head.type === "list") {
    const [left, right, ...rest] = statementChildren(head);
    const op = head.children.find(
      (c) => c !== null && !c.isNamed && (c.type === "&&" || c.type === "||"),
    );
    if (!left || !right || rest.length > 0 || !op) return walkOpaque(w, node, start);
    rights.push({ and: op.type === "&&", node: right });
    head = left;
  }
  let o = walkStatement(w, head, start);
  for (let i = rights.length - 1; i >= 0; i--) {
    const { and, node: right } = rights[i] as { and: boolean; node: Node };
    if (and) {
      const r = walkStatement(w, right, o.ok);
      o = { ok: r.ok, fail: dirSet(o.fail, r.fail) };
    } else {
      const r = walkStatement(w, right, o.fail);
      o = { ok: dirSet(o.ok, r.ok), fail: r.fail };
    }
  }
  return o;
}

function walkCommand(w: DirWalk, node: Node, start: ExecDir[]): DirOutcome {
  w.commands.set(node.id, start);
  walkSubstitutions(w, node, start);
  const same: DirOutcome = { ok: start, fail: start };
  const info = w.infoById.get(node.id);
  const name = info?.name.literal ? info.name.value : null;
  if (!info || name === null || start.length === 0) return same;
  if (w.shadowed && INTERPRETED_NAMES.has(name)) {
    const dirs = withUnknown(start);
    return { ok: dirs, fail: dirs };
  }
  switch (name) {
    case "cd":
    case "pushd": {
      const target = trackedCdTarget(info, name);
      return { ok: target === null ? [UNKNOWN_DIR] : cdInto(start, target), fail: start };
    }
    case "popd":
      return { ok: [UNKNOWN_DIR], fail: start };
    case "exit":
      return { ok: [], fail: [] };
    case "return":
      return { ok: [], fail: start };
    case "builtin":
    case "command": {
      if (!wrapsDirCommand(info)) return same;
      const dirs = withUnknown(start);
      return { ok: dirs, fail: dirs };
    }
    default:
      return same;
  }
}

/** Control structures and statements of other types: precise only when no command sits inside. */
function walkOpaque(w: DirWalk, node: Node, start: ExecDir[]): DirOutcome {
  if (!CONTROL_FLOW_TYPES.has(node.type) && !hasCommandOutsideSubstitution(node)) {
    walkSubstitutions(w, node, start);
    return { ok: start, fail: start };
  }
  markAll(w, node, hasDirChange(node, w.infoById, false) ? withUnknown(start) : start);
  const after = hasDirChange(node, w.infoById, true) ? withUnknown(start) : start;
  return { ok: after, fail: after };
}

interface ExecDirIndex {
  command(id: number): ExecDir[];
  redirect(redirect: Node): ExecDir[];
}

function walkExecDirs(root: Node, infoById: Map<number, CommandInfo>): ExecDirIndex {
  const w: DirWalk = { infoById, commands: new Map(), statements: new Map(), shadowed: false };
  let walked = true;
  try {
    walkSequence(w, root, START_DIRS);
  } catch {
    // A walk that cannot finish (a stack overflow on deep nesting) leaves every
    // directory unknown instead of failing the pre-pass, whose other fields do not use it.
    walked = false;
  }
  const unknown: ExecDir[] = [UNKNOWN_DIR];
  return {
    command: (id) => (walked ? w.commands.get(id) : undefined) ?? unknown,
    redirect: (redirect) => {
      if (!walked) return unknown;
      for (let p = redirect.parent; p !== null; p = p.parent) {
        const dirs = w.statements.get(p.id);
        if (dirs) return dirs;
      }
      return unknown;
    },
  };
}

// --- walk -------------------------------------------------------------------

function analyze(root: Node, topLevel: string[]): PrepassResult {
  const flags = emptyFlags();
  const commands: CommandInfo[] = [];
  const pipelines: Node[] = [];
  const fileRedirects: Node[] = [];

  const stack: Node[] = [root];
  while (stack.length > 0) {
    const n = stack.pop() as Node;
    switch (n.type) {
      case "command":
        commands.push(buildCommand(n));
        break;
      case "command_substitution":
        flags.commandSubstitution = true;
        break;
      case "process_substitution":
        flags.processSubstitution = true;
        break;
      case "subshell":
        flags.subshell = true;
        break;
      case "pipeline":
        flags.pipeline = true;
        pipelines.push(n);
        break;
      case "list":
        flags.list = true;
        break;
      case "file_redirect":
        flags.redirect = true;
        fileRedirects.push(n);
        break;
      case "herestring_redirect":
        flags.redirect = true;
        break;
      case "heredoc_redirect":
        flags.redirect = true;
        flags.heredoc = true;
        break;
      case "simple_expansion":
      case "expansion":
        flags.variableExpansion = true;
        break;
      case "variable_assignment":
        flags.variableAssignment = true;
        break;
      case "function_definition":
        flags.functionDefinition = true;
        break;
      case "comment":
        flags.comment = true;
        break;
      case "&":
        if (!n.isNamed) flags.background = true;
        break;
      default:
        if (CONTROL_FLOW_TYPES.has(n.type)) flags.controlFlow = true;
    }
    for (let i = n.childCount - 1; i >= 0; i--) {
      const c = n.child(i);
      if (c) stack.push(c);
    }
  }

  const infoById = new Map(commands.map((c) => [c.node.id, c]));
  const dirs = walkExecDirs(root, infoById);
  for (const cmd of commands) cmd.simple.execDirs = [...dirs.command(cmd.node.id)];

  const sink: CandidateSink = {
    enforced: [],
    access: [],
    unresolved: [],
    enforcedNodeIds: new Set(),
  };
  for (const r of fileRedirects) collectRedirectPath(r, sink, dirs.redirect(r));
  for (const cmd of commands) {
    const name = cmd.name.literal ? cmd.name.value : null;
    const read: PositionUse = { access: "read", baseDirs: cmd.simple.execDirs };
    if (name === "cd" || name === "pushd") collectCdTarget(cmd, sink, read);
    else if ((name === "source" || name === ".") && cmd.argNodes[0])
      addPathPosition(cmd.argNodes[0], "source", sink, read);
    else if (name !== null && basenameOf(name) === "git")
      cmd.simple.git = collectGitPaths(cmd, sink, cmd.simple.execDirs);
  }

  const observed: PathCandidate[] = [];
  for (const cmd of commands) {
    if (cmd.nameNode) addObserved(cmd.nameNode, "command_name", observed, sink.enforcedNodeIds);
    for (const a of cmd.argNodes) addObserved(a, "arg", observed, sink.enforcedNodeIds);
  }
  for (const r of fileRedirects) {
    for (const d of fieldChildren(r, "destination"))
      addObserved(d, "redirect", observed, sink.enforcedNodeIds);
  }

  const interpreterSink =
    commands.some(commandSink) || pipelines.some((p) => pipelineTailSink(p, infoById));

  return {
    status: "ok",
    topLevel,
    commands: commands.map((c) => c.simple),
    flags,
    enforcedPathCandidates: sink.enforced,
    accessPathCandidates: sink.access,
    observedPathCandidates: observed,
    unresolvedPathPositions: sink.unresolved,
    interpreterSink,
  };
}

// ----------------------------------------------------------------------------
// Verdict floor
// ----------------------------------------------------------------------------

export type PrepassFloorReason = "parse_failed" | "interpreter_sink";

/**
 * Why the verdict must be at least "undetermined", or null. A parse failure
 * (`error`, `too_long`) and an interpreter sink raise the floor; an
 * `unavailable` parser raises nothing (the judge decides as before).
 */
export function prepassFloorReason(result: PrepassResult): PrepassFloorReason | null {
  if (result.status === "error" || result.status === "too_long") return "parse_failed";
  if (result.status === "ok" && result.interpreterSink) return "interpreter_sink";
  return null;
}

// ----------------------------------------------------------------------------
// Character hygiene and the bundled-tooling exemption
// ----------------------------------------------------------------------------

/**
 * Whether `s` holds any Unicode space (Z*) or control/format/surrogate/
 * private-use/unassigned (C*) code point other than U+0020 — across the whole
 * range, ASCII C0 controls (TAB, LF, CR) and DEL included. tree-sitter treats
 * CR, VT and FF as blanks while Git Bash treats VT/FF as word characters and
 * drops CR, so such input can split differently in the parser and the shell.
 */
export function hasDisallowedCodePoint(s: string): boolean {
  for (const ch of s) {
    if (ch === " ") continue;
    if (/[\p{Z}\p{C}]/u.test(ch)) return true;
  }
  return false;
}

/**
 * Whether `input` is a plain invocation of the host's bundled tooling:
 * one top-level `uv run --script "<P>" args...` command with no redirect,
 * assignment, operator (a trailing `&` included), substitution, comment or
 * nesting; `<P>` a single
 * double-quoted string whose value lies under `bundledRoots` after
 * `normalizePath`; every later argument literal (a quoted glob is literal, an
 * unquoted glob/brace/`~`/variable is not); and no Z* or C* code point other than
 * U+0020 anywhere in `input`.
 *
 * `input` must be the string `result` was parsed from. `isPathAllowed` and
 * `normalizePath` are injected to keep this module free of host imports;
 * `normalizePath` returning null means non-exempt.
 */
export function isBundledToolingExemptPrepass(
  input: string,
  result: PrepassResult,
  cwd: string,
  bundledRoots: string[],
  isPathAllowed: (filePath: string, cwd: string, allowedRoots: string[]) => boolean,
  normalizePath: (p: string) => string | null,
): boolean {
  if (hasDisallowedCodePoint(input)) return false;
  if (result.status !== "ok") return false;
  if (result.topLevel.length !== 1 || result.topLevel[0] !== "command") return false;
  // A trailing `&` is an operator but leaves topLevel as ["command"].
  if (result.flags.background) return false;
  if (result.commands.length !== 1) return false;
  const cmd = result.commands[0] as SimpleCommand;
  if (cmd.nested || cmd.redirects.length > 0 || cmd.assignments.length > 0) return false;
  if (!cmd.name.literal || cmd.name.value !== "uv") return false;
  const [run, script, target, ...rest] = cmd.args;
  if (!run?.literal || run.value !== "run") return false;
  if (!script?.literal || script.value !== "--script") return false;
  if (!target || target.quoting !== "double" || !target.literal || target.value === null)
    return false;
  if (!rest.every((a) => a.literal)) return false;
  const normalized = normalizePath(target.value);
  if (normalized === null) return false;
  return isPathAllowed(normalized, cwd, bundledRoots);
}
