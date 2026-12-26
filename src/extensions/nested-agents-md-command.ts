import * as nodePath from "node:path";
import { normalizeWindowsShellPath } from "./tool-path.ts";
import { comparablePath } from "./worktree-binding-core.ts";
import type { ShellDialect } from "./worktree-binding-guard.ts";

// Leaf module: no `vscode` import. The directories a bash or PowerShell command runs in, for
// `local:nested-agents-md` (project-notes/specs/nested-agents-md-lazy-load.md, "コマンドの実行 dir").
// It reads the command as text and runs nothing: quotes, heredocs and here-strings are skipped,
// a move inside a bash subshell (`( … )`, `$( … )`, backticks, `<( … )`) is undone when the
// subshell ends, moves inside other groups carry over to what follows, and a destination that is
// not a literal path makes the directory unknown.

const WIN32 = process.platform === "win32";

/** One word of a command: its text with quotes and escapes removed, and whether it is literal. */
export interface ShellWord {
  text: string;
  /** False when the word holds an expansion (`$`, a backtick substitution, a leading `~`, a bash glob). */
  literal: boolean;
}

/** One step of a command in order: a simple command, or entering or leaving a bash subshell. */
export type ShellItem =
  | { kind: "command"; words: ShellWord[] }
  | { kind: "enter" }
  | { kind: "leave" };

interface LexState {
  i: number;
  heredocs: { delimiter: string; stripTabs: boolean }[];
}

interface Lexed {
  items: ShellItem[];
  /** False when the input ended before the closing `)` or backtick. */
  closed: boolean;
}

class CommandBuilder {
  readonly items: ShellItem[] = [];
  private words: ShellWord[] = [];
  private substitutions: ShellItem[] = [];
  private text = "";
  private literal = true;
  private inWord = false;

  get atWordStart(): boolean {
    return !this.inWord;
  }

  append(chars: string, literal = true): void {
    this.text += chars;
    this.inWord = true;
    if (!literal) this.literal = false;
  }

  /**
   * The items of a substitution inside the current command; they come out before it. A bash
   * substitution is a subshell: it is entered, and left only when it was closed.
   */
  substitution(lexed: Lexed, subshell: boolean): void {
    this.literal = false;
    this.inWord = true;
    if (subshell) this.substitutions.push({ kind: "enter" });
    this.substitutions.push(...lexed.items);
    if (subshell && lexed.closed) this.substitutions.push({ kind: "leave" });
  }

  /** Enter or leave a bash subshell group between commands. */
  boundary(kind: "enter" | "leave"): void {
    this.endCommand();
    this.items.push({ kind });
  }

  endWord(): void {
    if (this.inWord) this.words.push({ text: this.text, literal: this.literal });
    this.text = "";
    this.literal = true;
    this.inWord = false;
  }

  endCommand(): void {
    this.endWord();
    this.items.push(...this.substitutions);
    this.substitutions = [];
    if (this.words.length > 0) this.items.push({ kind: "command", words: this.words });
    this.words = [];
  }
}

function skipToLineEnd(src: string, st: LexState): void {
  const nl = src.indexOf("\n", st.i);
  st.i = nl < 0 ? src.length : nl;
}

// ---------------------------------------------------------------------------------------------
// bash
// ---------------------------------------------------------------------------------------------

function readQuoted(src: string, st: LexState, quote: string): string {
  const end = src.indexOf(quote, st.i + 1);
  const stop = end < 0 ? src.length : end;
  const text = src.slice(st.i + 1, stop);
  st.i = stop + 1;
  return text;
}

function readHeredocDelimiter(src: string, st: LexState): void {
  let stripTabs = false;
  if (src[st.i] === "-") {
    stripTabs = true;
    st.i++;
  }
  while (src[st.i] === " " || src[st.i] === "\t") st.i++;
  let delimiter = "";
  while (st.i < src.length) {
    const c = src[st.i]!;
    if (" \t\r\n;|&<>()".includes(c)) break;
    if (c === "'" || c === '"') {
      delimiter += readQuoted(src, st, c);
      continue;
    }
    if (c === "\\") {
      delimiter += src[st.i + 1] ?? "";
      st.i += 2;
      continue;
    }
    delimiter += c;
    st.i++;
  }
  if (delimiter !== "") st.heredocs.push({ delimiter, stripTabs });
}

function skipHeredocBodies(src: string, st: LexState): void {
  while (st.heredocs.length > 0) {
    const { delimiter, stripTabs } = st.heredocs.shift()!;
    while (st.i < src.length) {
      const nl = src.indexOf("\n", st.i);
      const end = nl < 0 ? src.length : nl;
      let line = src.slice(st.i, end);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      st.i = nl < 0 ? src.length : nl + 1;
      if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
    }
  }
}

function lexBashDoubleQuoted(src: string, st: LexState, b: CommandBuilder): void {
  st.i++;
  b.append("");
  while (st.i < src.length) {
    const c = src[st.i]!;
    if (c === '"') {
      st.i++;
      return;
    }
    if (c === "\\") {
      const next = src[st.i + 1];
      if (next !== undefined && '$`"\\\n'.includes(next)) {
        if (next !== "\n") b.append(next);
        st.i += 2;
        continue;
      }
      b.append("\\");
      st.i++;
      continue;
    }
    b.append(c, c !== "$" && c !== "`");
    st.i++;
  }
}

/** Skip `$(( … ))` (arithmetic): its `<<` is a shift, not a heredoc. */
function skipArithmetic(src: string, st: LexState): void {
  let depth = 0;
  while (st.i < src.length) {
    const c = src[st.i]!;
    st.i++;
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return;
  }
}

function lexBash(src: string, st: LexState, stop: ")" | "`" | undefined): Lexed {
  const b = new CommandBuilder();
  let depth = 0;
  let closed = false;
  while (st.i < src.length) {
    const c = src[st.i]!;
    if (stop === "`" && c === "`") {
      st.i++;
      closed = true;
      break;
    }
    if (c === ")") {
      st.i++;
      if (depth > 0) {
        depth--;
        b.boundary("leave");
        continue;
      }
      if (stop === ")") {
        closed = true;
        break;
      }
      b.endCommand();
      continue;
    }
    if (c === "\n") {
      b.endCommand();
      st.i++;
      skipHeredocBodies(src, st);
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      b.endWord();
      st.i++;
      continue;
    }
    if (c === "#" && b.atWordStart) {
      skipToLineEnd(src, st);
      continue;
    }
    if (c === "\\") {
      const next = src[st.i + 1];
      if (next !== undefined && next !== "\n") b.append(next);
      st.i += 2;
      continue;
    }
    if (c === "'") {
      b.append(readQuoted(src, st, "'"));
      continue;
    }
    if (c === '"') {
      lexBashDoubleQuoted(src, st, b);
      continue;
    }
    if (c === "`") {
      st.i++;
      b.substitution(lexBash(src, st, "`"), true);
      continue;
    }
    if (c === "$") {
      if (src.startsWith("$((", st.i)) {
        st.i++;
        skipArithmetic(src, st);
        b.append("", false);
        continue;
      }
      if (src[st.i + 1] === "(") {
        st.i += 2;
        b.substitution(lexBash(src, st, ")"), true);
        continue;
      }
      b.append("$", false);
      st.i++;
      continue;
    }
    if (c === "(") {
      b.boundary("enter");
      depth++;
      st.i++;
      continue;
    }
    if (c === ";" || c === "|" || c === "&") {
      b.endCommand();
      st.i++;
      continue;
    }
    if (c === "<") {
      b.endWord();
      if (src.startsWith("<<<", st.i)) {
        st.i += 3;
      } else if (src.startsWith("<<", st.i)) {
        st.i += 2;
        readHeredocDelimiter(src, st);
      } else {
        st.i++;
      }
      continue;
    }
    if (c === ">") {
      b.endWord();
      st.i++;
      continue;
    }
    if (c === "*" || c === "?" || (c === "~" && b.atWordStart)) {
      b.append(c, false);
      st.i++;
      continue;
    }
    b.append(c);
    st.i++;
  }
  b.endCommand();
  return { items: b.items, closed };
}

// ---------------------------------------------------------------------------------------------
// PowerShell
// ---------------------------------------------------------------------------------------------

// PowerShell treats the typographic quotes as quotes too (buildShellPreamble doubles them).
const PS_SINGLE = "'\u2018\u2019\u201A\u201B";
const PS_DOUBLE = '"\u201C\u201D\u201E\u201F';

function lexPsSingleQuoted(src: string, st: LexState, b: CommandBuilder): void {
  st.i++;
  b.append("");
  while (st.i < src.length) {
    const c = src[st.i]!;
    if (PS_SINGLE.includes(c)) {
      if (PS_SINGLE.includes(src[st.i + 1] ?? "\0")) {
        b.append(c);
        st.i += 2;
        continue;
      }
      st.i++;
      return;
    }
    b.append(c);
    st.i++;
  }
}

function lexPsDoubleQuoted(src: string, st: LexState, b: CommandBuilder): void {
  st.i++;
  b.append("");
  while (st.i < src.length) {
    const c = src[st.i]!;
    if (c === "`") {
      if (st.i + 1 < src.length) b.append(src[st.i + 1]!);
      st.i += 2;
      continue;
    }
    if (PS_DOUBLE.includes(c)) {
      if (PS_DOUBLE.includes(src[st.i + 1] ?? "\0")) {
        b.append(c);
        st.i += 2;
        continue;
      }
      st.i++;
      return;
    }
    b.append(c, c !== "$");
    st.i++;
  }
}

/** Skip a here-string (`@'…'@`, `@"…"@`) starting at `st.i`. False when `@` does not open one. */
function skipHereString(src: string, st: LexState): boolean {
  const quote = src[st.i + 1] ?? "";
  const closers = PS_SINGLE.includes(quote)
    ? PS_SINGLE
    : PS_DOUBLE.includes(quote)
      ? PS_DOUBLE
      : "";
  if (closers === "") return false;
  let j = st.i + 2;
  while (src[j] === " " || src[j] === "\t") j++;
  if (src[j] === "\r") j++;
  if (src[j] !== "\n") return false;
  let lineStart = j + 1;
  while (lineStart < src.length) {
    if (closers.includes(src[lineStart]!) && src[lineStart + 1] === "@") {
      st.i = lineStart + 2;
      return true;
    }
    const nl = src.indexOf("\n", lineStart);
    if (nl < 0) break;
    lineStart = nl + 1;
  }
  st.i = src.length;
  return true;
}

function lexPowerShell(src: string, st: LexState, stop: ")" | undefined): Lexed {
  const b = new CommandBuilder();
  let depth = 0;
  let closed = false;
  while (st.i < src.length) {
    const c = src[st.i]!;
    if (c === ")") {
      st.i++;
      if (depth > 0) {
        depth--;
        b.endCommand();
        continue;
      }
      if (stop === ")") {
        closed = true;
        break;
      }
      b.endCommand();
      continue;
    }
    if (c === "\n") {
      b.endCommand();
      st.i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      b.endWord();
      st.i++;
      continue;
    }
    if (c === "<" && src[st.i + 1] === "#") {
      const end = src.indexOf("#>", st.i + 2);
      st.i = end < 0 ? src.length : end + 2;
      b.endWord();
      continue;
    }
    if (c === "#" && b.atWordStart) {
      skipToLineEnd(src, st);
      continue;
    }
    if (c === "`") {
      const next = src[st.i + 1];
      if (next === "\r" && src[st.i + 2] === "\n") st.i += 3;
      else {
        if (next !== undefined && next !== "\n") b.append(next);
        st.i += 2;
      }
      continue;
    }
    if (c === "@" && b.atWordStart && skipHereString(src, st)) {
      b.append("", false);
      continue;
    }
    if (PS_SINGLE.includes(c)) {
      lexPsSingleQuoted(src, st, b);
      continue;
    }
    if (PS_DOUBLE.includes(c)) {
      lexPsDoubleQuoted(src, st, b);
      continue;
    }
    if (c === "$") {
      if (src[st.i + 1] === "(") {
        st.i += 2;
        b.substitution(lexPowerShell(src, st, ")"), false);
        continue;
      }
      b.append("$", false);
      st.i++;
      continue;
    }
    if (c === "(") {
      b.endCommand();
      depth++;
      st.i++;
      continue;
    }
    if (c === "{" || c === "}" || c === ";" || c === "|" || c === "&") {
      b.endCommand();
      st.i++;
      continue;
    }
    if (c === ">") {
      b.endWord();
      st.i++;
      continue;
    }
    if (c === "~" && b.atWordStart) {
      b.append(c, false);
      st.i++;
      continue;
    }
    b.append(c);
    st.i++;
  }
  b.endCommand();
  return { items: b.items, closed };
}

/**
 * The simple commands of `command` in order, with the bash subshells around them. Separators are
 * `&&`, `||`, `;`, `|`, `&` and newlines; the commands of groups and substitutions are listed in
 * line, a substitution's commands before the command that holds it. In bash, `( … )` (with
 * `<( … )` and `>( … )`), `$( … )` and backticks are entered and left around their commands; a
 * `)` without its `(` and a subshell the input leaves open get no leave. PowerShell gets neither,
 * as a move inside its groups stays after them.
 */
export function lexShellItems(command: string, dialect: ShellDialect): ShellItem[] {
  const st: LexState = { i: 0, heredocs: [] };
  return (
    dialect === "bash" ? lexBash(command, st, undefined) : lexPowerShell(command, st, undefined)
  ).items;
}

/**
 * The simple commands of `command` in order, each as its words: the commands of
 * {@link lexShellItems} without the subshell boundaries.
 */
export function splitShellCommands(command: string, dialect: ShellDialect): ShellWord[][] {
  return lexShellItems(command, dialect).flatMap((item) =>
    item.kind === "command" ? [item.words] : [],
  );
}

// ---------------------------------------------------------------------------------------------
// Directories
// ---------------------------------------------------------------------------------------------

/** A move sets the directory, pushes it on the stack before moving, or pops the stack into it. */
type MoveKind = "set" | "push" | "pop";

const BASH_MOVES: ReadonlyMap<string, MoveKind> = new Map([
  ["cd", "set"],
  ["pushd", "push"],
  ["popd", "pop"],
]);
const POWERSHELL_MOVES: ReadonlyMap<string, MoveKind> = new Map([
  ["cd", "set"],
  ["chdir", "set"],
  ["sl", "set"],
  ["set-location", "set"],
  ["pushd", "push"],
  ["push-location", "push"],
  ["popd", "pop"],
  ["pop-location", "pop"],
]);
/** bash words that run what follows inside the shell, so a cd after them still moves it. */
const BASH_SHELL_PREFIXES: ReadonlySet<string> = new Set([
  "!",
  "if",
  "then",
  "elif",
  "else",
  "while",
  "until",
  "do",
  "builtin",
]);
/** Programs that start what follows as another program, so a cd after them moves nothing. */
const BASH_LAUNCHERS: ReadonlySet<string> = new Set(["env", "exec", "nohup", "timeout", "nice"]);
const GIT_NAMES: ReadonlySet<string> = new Set(["git", "git.exe"]);
/** Global git options before the subcommand that take the next word as their value. */
const GIT_OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
]);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

interface OptionSpec {
  /** Options that stand alone. */
  flags?: readonly string[];
  /** Options that take the next word as their value. */
  withValue?: readonly string[];
  /** Options that carry their value after `=`, as the text up to and including `=`. */
  joined?: readonly string[];
  /** Other options that stand alone. */
  pattern?: RegExp;
}

const TIME_OPTIONS: OptionSpec = { flags: ["-p"] };
const EXEC_OPTIONS: OptionSpec = { flags: ["-c", "-l"], withValue: ["-a"] };
const TIMEOUT_OPTIONS: OptionSpec = {
  flags: ["--preserve-status", "--foreground", "-v"],
  withValue: ["-s", "-k"],
  joined: ["--signal=", "--kill-after="],
};
const NICE_OPTIONS: OptionSpec = { withValue: ["-n"], pattern: /^-\d+$/ };

/** The index of the first word from `k` on that is not one of the options in `spec`. */
function skipOptions(words: readonly ShellWord[], k: number, spec: OptionSpec): number {
  while (k < words.length) {
    const text = words[k]!.text;
    if (
      spec.flags?.includes(text) ||
      spec.joined?.some((prefix) => text.startsWith(prefix)) ||
      spec.pattern?.test(text)
    ) {
      k++;
      continue;
    }
    if (spec.withValue?.includes(text)) {
      k += 2;
      continue;
    }
    break;
  }
  return Math.min(k, words.length);
}

/**
 * Skip the options of `env` from `k` on, collecting its `-C DIR` and `--chdir=DIR` directories.
 * Undefined when `-S` or `--split-string` hides the command in a string.
 */
function skipEnvOptions(
  words: readonly ShellWord[],
  k: number,
  chdirs: ShellWord[],
): number | undefined {
  while (k < words.length) {
    const word = words[k]!;
    const text = word.text;
    if (text === "--") return k + 1;
    if (text === "-i" || text === "-0" || text === "-v" || text.startsWith("--unset=")) {
      k++;
      continue;
    }
    if (text === "-u") {
      k += 2;
      continue;
    }
    if (text === "-C") {
      const dir = words[k + 1];
      if (dir) chdirs.push(dir);
      k += 2;
      continue;
    }
    if (text.startsWith("--chdir=")) {
      const dir = text.slice("--chdir=".length);
      chdirs.push({ text: dir, literal: word.literal && !dir.startsWith("~") });
      k++;
      continue;
    }
    if (text.startsWith("-S") || /^--split-string(=|$)/.test(text)) return undefined;
    break;
  }
  return Math.min(k, words.length);
}

/** Where the command name is, and what the words before it change. */
interface CommandHead {
  /** The index of the command name; past the end when there is none. */
  index: number;
  /** A launcher runs the command as another program, so a move there moves nothing. */
  launched: boolean;
  /** The `env -C` directories in order, each relative to the one before. */
  chdirs: ShellWord[];
}

function isGroupWord(word: ShellWord): boolean {
  return word.literal && (word.text === "{" || word.text === "}");
}

/** The command name after the `{`, `}` and `NAME=value` words before it. */
function readPlainHead(words: readonly ShellWord[]): CommandHead {
  let k = 0;
  while (k < words.length && (isGroupWord(words[k]!) || ASSIGNMENT.test(words[k]!.text))) k++;
  return { index: k, launched: false, chdirs: [] };
}

/**
 * The command name of a bash command after the words that come before it, in any order and
 * number: `{`, `}`, `NAME=value`, the shell's own prefixes (`!`, `if`, `then`, `elif`, `else`,
 * `while`, `until`, `do`, `time [-p]`, `command [-p]`, `builtin`), and the launchers `env`,
 * `exec`, `nohup`, `timeout` (with its duration) and `nice` with their options. Undefined when
 * the command is not judged: `command -v` and `command -V` run nothing, and `env -S` hides the
 * command in a string.
 */
function readBashHead(words: readonly ShellWord[]): CommandHead | undefined {
  const head: CommandHead = { index: 0, launched: false, chdirs: [] };
  let k = 0;
  while (k < words.length) {
    const word = words[k]!;
    if (isGroupWord(word) || ASSIGNMENT.test(word.text)) {
      k++;
      continue;
    }
    if (!word.literal) break;
    const text = word.text;
    if (BASH_SHELL_PREFIXES.has(text)) {
      k++;
      continue;
    }
    if (text === "time") {
      k = skipOptions(words, k + 1, TIME_OPTIONS);
      continue;
    }
    if (text === "command") {
      k++;
      while (k < words.length && /^-[pvV]+$/.test(words[k]!.text)) {
        if (/[vV]/.test(words[k]!.text)) return undefined;
        k++;
      }
      continue;
    }
    if (!BASH_LAUNCHERS.has(text)) break;
    head.launched = true;
    if (text === "env") {
      const next = skipEnvOptions(words, k + 1, head.chdirs);
      if (next === undefined) return undefined;
      k = next;
    } else if (text === "exec") {
      k = skipOptions(words, k + 1, EXEC_OPTIONS);
    } else if (text === "timeout") {
      k = Math.min(skipOptions(words, k + 1, TIMEOUT_OPTIONS) + 1, words.length);
    } else if (text === "nice") {
      k = skipOptions(words, k + 1, NICE_OPTIONS);
    } else {
      k++;
    }
  }
  head.index = k;
  return head;
}

function moveKind(name: ShellWord, dialect: ShellDialect): MoveKind | undefined {
  if (!name.literal) return undefined;
  return dialect === "bash"
    ? BASH_MOVES.get(name.text)
    : POWERSHELL_MOVES.get(name.text.toLowerCase());
}

function isGit(name: ShellWord): boolean {
  return name.literal && GIT_NAMES.has(name.text.toLowerCase());
}

/** A move's destination: a literal path, not literal, or not given. */
type Destination = { kind: "path"; text: string } | { kind: "unknown" } | { kind: "none" };

const UNKNOWN: Destination = { kind: "unknown" };
const NONE: Destination = { kind: "none" };

function literalDestination(word: ShellWord | undefined, wildcards: boolean): Destination {
  if (!word || !word.literal || word.text === "" || word.text === "-") return UNKNOWN;
  if (wildcards && /[*?]/.test(word.text)) return UNKNOWN;
  return { kind: "path", text: word.text };
}

function bashDestination(args: readonly ShellWord[]): Destination {
  for (let k = 0; k < args.length; k++) {
    const word = args[k]!;
    if (word.literal && word.text === "--") return literalDestination(args[k + 1], false);
    if (word.literal && word.text.startsWith("-") && word.text !== "-") continue;
    return literalDestination(word, false);
  }
  return NONE;
}

/**
 * The destination of a bash `pushd`; undefined when it rotates the stack instead (`+N`, `-N`, no
 * directory).
 */
function bashPushdDestination(args: readonly ShellWord[]): Destination | undefined {
  for (let k = 0; k < args.length; k++) {
    const word = args[k]!;
    if (word.literal && word.text === "--") {
      return args[k + 1] ? literalDestination(args[k + 1], false) : undefined;
    }
    if (word.literal && /^[+-]\d+$/.test(word.text)) return undefined;
    if (word.literal && word.text.startsWith("-") && word.text !== "-") continue;
    return literalDestination(word, false);
  }
  return undefined;
}

/** Whether a PowerShell location command names a stack (`-StackName`, or a prefix of it). */
function namesStack(args: readonly ShellWord[]): boolean {
  return args.some((word) => {
    const match = /^-([a-z]+)(?::|$)/i.exec(word.text);
    return match !== null && "stackname".startsWith(match[1]!.toLowerCase());
  });
}

function powerShellDestination(args: readonly ShellWord[]): Destination {
  for (let k = 0; k < args.length; k++) {
    const match = /^-(path|literalpath)(?::(.*))?$/i.exec(args[k]!.text);
    if (!match) continue;
    const wildcards = match[1]!.toLowerCase() === "path";
    if (match[2] !== undefined) {
      return literalDestination({ text: match[2], literal: args[k]!.literal }, wildcards);
    }
    return literalDestination(args[k + 1], wildcards);
  }
  for (const word of args) {
    if (word.text.startsWith("-") && word.text !== "-") continue;
    return literalDestination(word, true);
  }
  return NONE;
}

/** `text` resolved against `base`; undefined when it is relative and `base` is unknown. */
function resolveAgainst(text: string, base: string | undefined): string | undefined {
  const native = WIN32 ? normalizeWindowsShellPath(text) : text;
  if (nodePath.isAbsolute(native)) return nodePath.resolve(native);
  return base === undefined ? undefined : nodePath.resolve(base, native);
}

/** The `-C` directories of a git command, before its subcommand. Later `-C`s stack on earlier ones. */
function gitDirectories(args: readonly ShellWord[], current: string | undefined): string[] {
  const out: string[] = [];
  let base = current;
  for (let k = 0; k < args.length; k++) {
    const text = args[k]!.text;
    if (text === "-C") {
      const value = args[++k];
      if (!value) break;
      const resolved = value.literal ? resolveAgainst(value.text, base) : undefined;
      base = resolved;
      if (resolved !== undefined) out.push(resolved);
      continue;
    }
    if (GIT_OPTIONS_WITH_VALUE.has(text)) {
      k++;
      continue;
    }
    if (text.startsWith("-")) continue;
    break;
  }
  return out;
}

/** Where the shell is: its directory and its directory stack, either of which can be unknown. */
interface Location {
  current: string | undefined;
  /** Top last; undefined when unknown, and an entry is undefined when that entry is unknown. */
  stack: (string | undefined)[] | undefined;
}

function moveTo(location: Location, destination: Destination, add: (dir: string) => void): void {
  if (destination.kind !== "path") {
    location.current = undefined;
    return;
  }
  const resolved = resolveAgainst(destination.text, location.current);
  location.current = resolved;
  if (resolved !== undefined) add(resolved);
}

function popInto(location: Location, add: (dir: string) => void): void {
  if (location.stack === undefined) {
    location.current = undefined;
    return;
  }
  if (location.stack.length === 0) return;
  location.current = location.stack.pop();
  if (location.current !== undefined) add(location.current);
}

function forget(location: Location): void {
  location.current = undefined;
  location.stack = undefined;
}

function applyMove(
  location: Location,
  kind: MoveKind,
  args: readonly ShellWord[],
  dialect: ShellDialect,
  add: (dir: string) => void,
): void {
  if (dialect === "bash") {
    if (kind === "set") {
      moveTo(location, bashDestination(args), add);
    } else if (kind === "push") {
      const destination = bashPushdDestination(args);
      if (destination === undefined) {
        forget(location);
        return;
      }
      location.stack?.push(location.current);
      moveTo(location, destination, add);
    } else if (args.length > 0) {
      forget(location);
    } else {
      popInto(location, add);
    }
    return;
  }
  if (kind === "set") {
    moveTo(location, powerShellDestination(args), add);
    return;
  }
  if (namesStack(args)) {
    forget(location);
    return;
  }
  if (kind === "pop") {
    popInto(location, add);
    return;
  }
  const destination = powerShellDestination(args);
  location.stack?.push(location.current);
  if (destination.kind !== "none") moveTo(location, destination, add);
}

/**
 * Every directory `command` works in: `cwd` (where the shell starts), each destination of a move,
 * each `git -C` directory and each `env -C` directory.
 *
 * - Moves: bash `cd`, `pushd`, `popd`; PowerShell `cd`, `chdir`, `sl`, `Set-Location`, `pushd`,
 *   `Push-Location`, `popd`, `Pop-Location`. `pushd` puts the current directory on the stack before
 *   it moves (PowerShell's without a destination only puts it there), and `popd` moves to the
 *   directory it takes off the stack; an empty stack leaves the directory as it is.
 * - A destination that is not a literal path makes the current directory unknown; while it is
 *   unknown, relative destinations and relative `git -C` directories are skipped, and an absolute
 *   destination makes it known again. bash `pushd +N`, `pushd -N`, `pushd` without a directory,
 *   `popd` with arguments, and PowerShell `-StackName` make both the directory and the stack
 *   unknown.
 * - Leaving a bash subshell puts the directory and the stack back as they were when it was
 *   entered; the directories it moved into stay in the result.
 * - In bash, the words before the command name are skipped as {@link readBashHead} lists. After a
 *   launcher (`env`, `exec`, `nohup`, `timeout`, `nice`), a move moves nothing, and `git -C` is
 *   resolved against the `env -C` directory when there is one.
 *
 * File arguments are not read.
 */
export function shellCommandDirectories(
  command: string,
  dialect: ShellDialect,
  cwd: string,
): string[] {
  const start = nodePath.resolve(cwd);
  const dirs: string[] = [start];
  const seen = new Set([comparablePath(start)]);
  const add = (dir: string): void => {
    const key = comparablePath(dir);
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(dir);
  };
  let location: Location = { current: start, stack: [] };
  const entered: Location[] = [];
  for (const item of lexShellItems(command, dialect)) {
    if (item.kind === "enter") {
      entered.push({ current: location.current, stack: location.stack && [...location.stack] });
      continue;
    }
    if (item.kind === "leave") {
      location = entered.pop() ?? location;
      continue;
    }
    const words = item.words;
    const head = dialect === "bash" ? readBashHead(words) : readPlainHead(words);
    if (!head) continue;
    let base = location.current;
    for (const dir of head.chdirs) {
      base = dir.literal ? resolveAgainst(dir.text, base) : undefined;
      if (base !== undefined) add(base);
    }
    const name = words[head.index];
    if (!name) continue;
    const args = words.slice(head.index + 1);
    const move = head.launched ? undefined : moveKind(name, dialect);
    if (move) {
      applyMove(location, move, args, dialect, add);
      continue;
    }
    if (isGit(name)) {
      for (const dir of gitDirectories(args, base)) add(dir);
    }
  }
  return dirs;
}
