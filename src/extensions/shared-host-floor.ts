import * as os from "node:os";
import * as nodePath from "node:path";
import {
  hasDisallowedCodePoint,
  type ExecDir,
  type PrepassResult,
  type SimpleCommand,
  type Word,
} from "./bash-prepass.ts";
import { isPathWithin, isSamePath } from "./worktree-binding-core.ts";

// ----------------------------------------------------------------------------
// Shared-host floor: the deterministic deny list a shared host puts in front of
// the Shell Review judge.
//
// vscode-independent leaf, same shape as ./bash-prepass.ts. It reads the parse
// the pre-pass already produced and decides one of three things:
//  - deny: the command is stopped without a dialog and without asking the
//    judge. A parse that failed or is unavailable denies too: nothing here
//    can be decided without a parse.
//  - view-progress: the command is exactly the one `view_progress.py`
//    invocation the host lets through. The caller checks `projectDir` and its
//    `progress.md` before allowing it without the judge.
//  - pass: nothing here objects; the judge decides as in normal operation.
//
// What the deny list covers (and nothing else):
//  - Git, every subcommand: a read-only `git status` rewrites `.git/index`,
//    and repository-configured programs may run.
//  - link creation (`ln`, `mklink`, `subst`, `fsutil hardlink`, `New-Item -ItemType`
//    link kinds, `cp -l` / `cp -s`);
//  - running a file under the host's bundled tooling roots: as the command
//    itself, as the first file argument of an interpreter or runner, as an
//    `awk` / `sed` script, or sourced;
//  - code given as text to another shell (`cmd`, PowerShell, `wsl`, or a
//    shell other than bash and sh), to `trap`, or to an option of a reading
//    command that runs a program; and any shell, bash and sh included,
//    reading its program from stdin. Left to the judge, which reads the code
//    in the command text: the interpreters (the python family, node, deno,
//    bun, perl, ruby, php) with their program as text or on stdin,
//    `bash -c` / `sh -c`, and `eval`;
//  - the same checks on the command a wrapper (`env`, `xargs`, `timeout`,
//    `find -exec`, ...) runs; a wrapper whose inner command cannot be read
//    denies. That includes a wrapper option that cannot be resolved, a word
//    that stands for something only known at run time (`{}` of `find`, the
//    replace string and the input of `xargs`), and a working-directory change
//    (`env -C` / `--chdir`, `find -execdir` / `-okdir`, `uv --directory`,
//    `bun` / `deno --cwd`). With a cwd change even a known executable can
//    open its operands from a different directory, so the wrapper denies outright.
//  - Windows programs that start scripts, other programs or registry changes
//    named by their arguments (`cscript`, `wscript`, `mshta`, `wmic`,
//    `forfiles`, `schtasks`, `reg`, `setx`, ...).
//  - any assignment to PATH, for the whole input.
//  - a UNC or device path (`\\host\share`, `//host/share`, `\\?\`, `\\.\`) in any word,
//    redirect or assignment: opening it authenticates to that host with the owner's account.
//  - a write by a known writing command (`touch`, `mkdir`, `rm`, `cp`, `mv`,
//    `tee`, `dd of=`, `sed -i`, `sort -o`, `find -delete`, ... see WRITERS)
//    to a place the host's write check refuses (outside the places the host
//    lets the session write, or a file with another hard link). A write target that
//    cannot be located denies, unless it is a plain pattern whose fixed
//    directory lies in the scratch directory. This does not depend on the
//    judge reporting the path; programs not in WRITERS are left to it.
//
// "Literal" is a syntactic property, as in ./bash-prepass.ts: a word the parse
// cannot give a fixed value to cannot be located, so it denies wherever the
// decision needs its value. Paths are compared as written (no realpath): the
// scratch directory is host-made and this list refuses to make links.
//
// Running a file in the session's scratch directory is not denied here: the
// judge decides it. isOwnScratchScriptRun tells the host when a command is
// exactly such a run, for the dialog the host turns into a refusal.
// ----------------------------------------------------------------------------

export interface SharedHostFloorConfig {
  /** The session's scratch directory. */
  scratchDir: string;
  /** The one script a plain `uv run --script "<it>" "<project-dir>" [--all]` may run. Unset: no exception. */
  viewProgressPath?: string;
  /** Places the session may write besides its scratch directory (the host's writable paths). */
  writablePlaces?: readonly string[];
}

export interface SharedHostFloorEnv {
  /** Where the command starts (the tool's working place). */
  cwd: string;
  /** The host's bundled tooling install directories. */
  bundledRoots: readonly string[];
  /** The MSYS normalization stage 1 applies; null means the path cannot be translated. */
  normalizePath: (p: string) => string | null;
  dialect: "bash" | "powershell";
  /** What a leading `~` means. Omitted: `os.homedir()`. */
  homeDir?: string;
  /** The host's write check for one absolute path (the scratch directory, real location, hard links). */
  writeAllowed: (target: string) => boolean;
}

export type SharedHostDenyRule =
  | "not-bash"
  | "parser-unavailable"
  | "git"
  | "link"
  | "inline-exec"
  | "stdin-program"
  | "bundled-exec"
  | "unresolved-program"
  | "dynamic-command"
  | "windows-launcher"
  | "outside-write"
  | "unc-path";

export type SharedHostFloorDecision =
  | { kind: "deny"; rule: SharedHostDenyRule; reason: string }
  | { kind: "view-progress"; projectDir: string }
  | { kind: "pass" };

type Deny = Extract<SharedHostFloorDecision, { kind: "deny" }>;

function deny(rule: SharedHostDenyRule, reason: string): Deny {
  return { kind: "deny", rule, reason };
}

const MAX_WRAP_DEPTH = 8;

interface FloorContext {
  cwd: string;
  scratch: string;
  /** The scratch directory's own name, lower case: a word holding it names the scratch directory. */
  scratchName: string;
  /** The input names the scratch directory somewhere. */
  inputMentionsScratch: boolean;
  writeAllowed: (target: string) => boolean;
  bundled: readonly string[];
  normalizePath: (p: string) => string | null;
  homeDir: string;
}

/**
 * Decides the shared-host floor for one bash command. `input` is the string `result` was parsed
 * from. `result` is undefined when no pre-pass was supplied and null when the parser threw; both
 * deny, as does any status but "ok".
 */
export function evaluateSharedHostFloor(
  input: string,
  result: PrepassResult | null | undefined,
  config: SharedHostFloorConfig,
  env: SharedHostFloorEnv,
): SharedHostFloorDecision {
  if (env.dialect !== "bash") {
    return deny("not-bash", "only bash commands can be reviewed on a shared host");
  }
  if (result === undefined || result === null) {
    return deny(
      "parser-unavailable",
      "the command parser gave no result, and a shared host does not run a command it cannot parse",
    );
  }
  if (result.status !== "ok") {
    return deny(
      "parser-unavailable",
      result.status === "too_long"
        ? "the command is longer than the command parser accepts"
        : result.status === "error"
          ? "the command parser could not fully parse this command"
          : "the command parser is unavailable",
    );
  }
  const ctx = floorContext(input, config, env);
  for (const cmd of result.commands) {
    const words = [cmd.name, ...cmd.args, ...cmd.redirects.map((r) => r.target)];
    const unc =
      words.find(isUncWord) ??
      cmd.assignments.find((a) => UNC_START.test(a.slice(a.indexOf("=") + 1)));
    if (unc !== undefined) {
      return deny(
        "unc-path",
        `${typeof unc === "string" ? unc : unc.raw} names a network or device path; opening one sends the owner's credentials to that host`,
      );
    }
  }
  const exact = matchViewProgress(input, result, config, ctx);
  if (exact !== null) return { kind: "view-progress", projectDir: exact };
  if (PATH_ASSIGNMENT.test(input)) {
    return deny(
      "unresolved-program",
      "the command sets PATH, so the programs it runs cannot be located before it runs",
    );
  }
  for (const cmd of result.commands) {
    const denied = checkCommand(cmd.name, cmd.args, cmd.execDirs, ctx, 0);
    if (denied) return denied;
  }
  return { kind: "pass" };
}

function floorContext(
  input: string,
  config: SharedHostFloorConfig,
  env: SharedHostFloorEnv,
): FloorContext {
  const scratch = nodePath.resolve(config.scratchDir);
  const scratchName = nodePath.basename(scratch).toLowerCase();
  return {
    cwd: env.cwd,
    scratch,
    scratchName,
    inputMentionsScratch: comparableText(input).includes(scratchName),
    writeAllowed: env.writeAllowed,
    bundled: env.bundledRoots.map((root) => nodePath.resolve(root)),
    normalizePath: env.normalizePath,
    homeDir: env.homeDir ?? os.homedir(),
  };
}

// A UNC path (`\\host\share`, `//host/share`) or a device path (`\\?\`, `\\.\`, `//./`),
// optionally after quotes: Windows opens it over SMB and authenticates with the owner's account.
// A lone `//F` is not one: Git Bash turns it into the switch `/F` (`taskkill //F`).
const UNC_START = /^["']*(\\\\|\/\/[^/\\\s]+[/\\])/;

/**
 * True when the word starts a UNC or device path, or is an option (`--x=`, `-x=`, `/x:`) whose
 * value does. A URL (`https://host/`) is not one: its scheme is not an option.
 */
function isUncWord(w: Word): boolean {
  const text = w.value ?? w.raw;
  if (UNC_START.test(text) || UNC_START.test(w.raw)) return true;
  if (!/^[-/]/.test(text)) return false;
  const cut = text.search(/[=:]/);
  return cut >= 0 && UNC_START.test(text.slice(cut + 1));
}

// ----------------------------------------------------------------------------
// The view_progress.py exception
// ----------------------------------------------------------------------------

const PLAIN = (w: Word | undefined, text: string): boolean =>
  w !== undefined && w.literal && w.quoting === "none" && w.raw === text && w.value === text;

/**
 * The `<project-dir>` of a command that is exactly `uv run --script "<viewProgressPath>"
 * "<project-dir>" [--all]`, or null. One simple command with no operator, redirect, assignment,
 * substitution or comment; the script path and the project dir are each one double-quoted
 * literal; no Z* or C* code point other than U+0020 anywhere in `input`.
 */
function matchViewProgress(
  input: string,
  result: PrepassResult,
  config: SharedHostFloorConfig,
  ctx: FloorContext,
): string | null {
  if (config.viewProgressPath === undefined) return null;
  if (hasDisallowedCodePoint(input)) return null;
  if (result.topLevel.length !== 1 || result.topLevel[0] !== "command") return null;
  if (result.flags.background || result.commands.length !== 1) return null;
  const cmd = result.commands[0];
  if (!cmd || cmd.nested || cmd.redirects.length > 0 || cmd.assignments.length > 0) return null;
  if (!PLAIN(cmd.name, "uv")) return null;
  const [run, script, target, projectDir, all, ...extra] = cmd.args;
  if (extra.length > 0) return null;
  if (!PLAIN(run, "run") || !PLAIN(script, "--script")) return null;
  if (all !== undefined && !PLAIN(all, "--all")) return null;
  if (!target || target.quoting !== "double" || !target.literal || target.value === null) {
    return null;
  }
  if (!projectDir || projectDir.quoting !== "double" || !projectDir.literal) return null;
  if (projectDir.value === null || projectDir.value === "" || projectDir.value.startsWith("-")) {
    return null;
  }
  const normalized = ctx.normalizePath(target.value);
  if (normalized === null || !nodePath.isAbsolute(normalized)) return null;
  if (!isSamePath(nodePath.resolve(normalized), nodePath.resolve(config.viewProgressPath))) {
    return null;
  }
  return projectDir.value;
}

// ----------------------------------------------------------------------------
// Words and paths
// ----------------------------------------------------------------------------

const PATH_ASSIGNMENT = /(^|[^A-Za-z0-9_])PATH\+?=/;

/** `text` lower case with `/` separators, for substring and prefix comparisons. */
function comparableText(text: string): string {
  return text.toLowerCase().replace(/\\/g, "/");
}

/** The last path segment, lower case, without a Windows executable suffix. */
function commandBase(value: string): string {
  const base = (value.split(/[\\/]/).pop() ?? value).toLowerCase();
  return base.replace(/\.(exe|cmd|bat|com)$/, "");
}

function hasSeparator(value: string): boolean {
  return /[\\/]/.test(value);
}

// An unquoted `~` or `~/...` word without expansion characters: the parse leaves it non-literal.
const HOME_TILDE_WORD = /^~(\/[^\s"'$`\\*?[\]{}]*)?$/;

/** The path a word names, with a leading `~` resolved; null when it is not known statically. */
function wordPath(w: Word, ctx: FloorContext): string | null {
  if (w.literal && w.value !== null) return w.value;
  const tilde = w.quoting === "none" ? HOME_TILDE_WORD.exec(w.raw) : null;
  return tilde ? ctx.homeDir + (tilde[1] ?? "") : null;
}

function syntheticWord(value: string): Word {
  return { raw: value, value, literal: true, quoting: "none" };
}

function expandStep(step: string, ctx: FloorContext): string | null {
  let s = step;
  if (s === "~" || s.startsWith("~/")) s = ctx.homeDir + s.slice(1);
  else if (s.startsWith("~")) return null;
  return ctx.normalizePath(s);
}

/**
 * Every place `value` may resolve to; null when one cannot be told (a directory change the parse
 * could not follow, a path that does not translate). Empty when the command is never reached.
 */
function resolveTargets(
  value: string,
  dirs: readonly ExecDir[],
  ctx: FloorContext,
): string[] | null {
  const normalized = ctx.normalizePath(value);
  if (normalized === null) return null;
  if (nodePath.isAbsolute(normalized)) return [nodePath.resolve(normalized)];
  const out: string[] = [];
  for (const dir of dirs) {
    if (dir === "unknown") return null;
    let current = ctx.cwd;
    for (const step of dir) {
      const expanded = expandStep(step, ctx);
      if (expanded === null) return null;
      current = nodePath.resolve(current, expanded);
    }
    out.push(nodePath.resolve(current, normalized));
  }
  return out;
}

type Where = "scratch" | "bundled" | "outside" | "unknown";

function locate(w: Word, dirs: readonly ExecDir[], ctx: FloorContext): Where {
  const value = wordPath(w, ctx);
  if (value === null || value === "") return "unknown";
  const targets = resolveTargets(value, dirs, ctx);
  if (targets === null) return "unknown";
  if (targets.some((t) => isPathWithin(t, ctx.scratch))) return "scratch";
  if (targets.some((t) => ctx.bundled.some((root) => isPathWithin(t, root)))) return "bundled";
  return "outside";
}

/**
 * Denies when the file a command would run lies under the bundled roots or cannot be located. A
 * file in the scratch directory is left to the judge.
 */
function checkProgramFile(
  w: Word,
  dirs: readonly ExecDir[],
  ctx: FloorContext,
  what: string,
): Deny | null {
  switch (locate(w, dirs, ctx)) {
    case "scratch":
      return null;
    case "bundled":
      return deny(
        "bundled-exec",
        `${what} ${w.raw} runs a script in the host's bundled tooling directory`,
      );
    case "unknown":
      return deny(
        "unresolved-program",
        `${what} ${w.raw} names a file that cannot be located before the command runs`,
      );
    case "outside":
      return null;
  }
}

// ----------------------------------------------------------------------------
// Option scanning
// ----------------------------------------------------------------------------

interface OptSpec {
  /** Short letters whose value (rest of the cluster, else the next word) is a program given as text. */
  inlineShort?: string;
  /** Short letters whose value is a script file. */
  fileShort?: string;
  /** Short letters whose value is a module name (a program, but not a file). */
  moduleShort?: string;
  /** Short letters with some other value (rest of the cluster, else the next word). */
  valueShort?: string;
  /** Short letters whose value is the rest of the cluster only. */
  joinedShort?: string;
  /** Working-directory switches taking a value as in `valueShort` or `joinedShort`. */
  chdirShort?: string;
  chdirJoinedShort?: string;
  /** Short letters that make the interpreter read its program from stdin. */
  stdinShort?: string;
  /** Short letters that only print information. */
  infoShort?: string;
  inlineLong?: readonly string[];
  fileLong?: readonly string[];
  valueLong?: readonly string[];
  /** Long options that change the working directory (a value, as `valueLong`). */
  chdirLong?: readonly string[];
  /** Whole tokens that only print information. */
  info?: readonly string[];
}

interface Scan {
  files: Word[];
  /** A working-directory option was given. */
  chdir: boolean;
  inline: boolean;
  module: boolean;
  stdinFlag: boolean;
  info: boolean;
  positional: Word | null;
  positionalIndex: number;
  /** A word that may be an option or the program has no static value. */
  dynamic: boolean;
}

function scanOptions(args: readonly Word[], spec: OptSpec, stopAtPositional: boolean): Scan {
  const out: Scan = {
    files: [],
    chdir: false,
    inline: false,
    module: false,
    stdinFlag: false,
    info: false,
    positional: null,
    positionalIndex: -1,
    dynamic: false,
  };
  let endOfOptions = false;
  for (let i = 0; i < args.length; i++) {
    const w = args[i] as Word;
    const positional = () => {
      if (out.positional === null) {
        out.positional = w;
        out.positionalIndex = i;
      }
      return stopAtPositional;
    };
    if (!w.literal || w.value === null) {
      if (!endOfOptions && w.raw.startsWith("-")) {
        out.dynamic = true;
        return out;
      }
      if (positional()) return out;
      continue;
    }
    const v = w.value;
    if (endOfOptions) {
      if (positional()) return out;
      continue;
    }
    if (v === "--") {
      endOfOptions = true;
      continue;
    }
    if (v === "-") {
      out.stdinFlag = true;
      if (stopAtPositional) return out;
      continue;
    }
    if (!(v.startsWith("-") || (v.startsWith("+") && v.length > 1))) {
      if (positional()) return out;
      continue;
    }
    if (spec.info?.includes(v)) {
      out.info = true;
      continue;
    }
    if (v.startsWith("--")) {
      const eq = v.indexOf("=");
      const key = eq < 0 ? v : v.slice(0, eq);
      const joined = eq < 0 ? null : v.slice(eq + 1);
      if (spec.chdirLong?.includes(key)) {
        out.chdir = true;
        if (joined === null) i++;
      } else if (spec.inlineLong?.includes(key)) {
        out.inline = true;
        if (joined === null) i++;
      } else if (spec.fileLong?.includes(key)) {
        if (joined !== null) out.files.push(syntheticWord(joined));
        else {
          const next = args[i + 1];
          if (next) out.files.push(next);
          i++;
        }
      } else if (spec.valueLong?.includes(key) && joined === null) {
        i++;
      }
      continue;
    }
    const letters = v.slice(1);
    for (let j = 0; j < letters.length; j++) {
      const letter = letters[j] as string;
      const rest = letters.slice(j + 1);
      if (spec.infoShort?.includes(letter)) out.info = true;
      if (spec.stdinShort?.includes(letter)) out.stdinFlag = true;
      if (
        spec.chdirShort?.includes(letter) ||
        (rest !== "" && spec.chdirJoinedShort?.includes(letter))
      ) {
        out.chdir = true;
      }
      if (spec.joinedShort?.includes(letter)) break;
      const takesInline = spec.inlineShort?.includes(letter) === true;
      const takesFile = spec.fileShort?.includes(letter) === true;
      const takesModule = spec.moduleShort?.includes(letter) === true;
      const takesValue = spec.valueShort?.includes(letter) === true;
      if (!(takesInline || takesFile || takesModule || takesValue)) continue;
      if (takesInline) out.inline = true;
      if (takesModule) out.module = true;
      if (takesFile) {
        if (rest !== "") out.files.push(syntheticWord(rest));
        else {
          const next = args[i + 1];
          if (next) out.files.push(next);
        }
      }
      if (rest === "") i++;
      break;
    }
  }
  return out;
}

// ----------------------------------------------------------------------------
// Interpreters, runners and scripts
// ----------------------------------------------------------------------------

const PYTHON: OptSpec = {
  inlineShort: "c",
  moduleShort: "m",
  valueShort: "WX",
  infoShort: "Vh",
  valueLong: ["--check-hash-based-pycs"],
  info: ["--version", "--help", "-?"],
};
const NODE: OptSpec = {
  inlineShort: "ep",
  valueShort: "rC",
  inlineLong: ["--eval", "--print"],
  valueLong: [
    "--require",
    "--import",
    "--loader",
    "--experimental-loader",
    "--input-type",
    "--conditions",
    "--title",
  ],
  info: ["-v", "--version", "-h", "--help"],
};
const RUBY: OptSpec = {
  inlineShort: "e",
  valueShort: "IrCXE",
  joinedShort: "KWxi0Fl",
  chdirShort: "CX",
  chdirJoinedShort: "x",
  info: ["-v", "--version", "-h", "--help"],
};
const PERL: OptSpec = {
  inlineShort: "eE",
  valueShort: "I",
  joinedShort: "MmiCdDVxFlX0",
  chdirJoinedShort: "x",
  infoShort: "hvV",
};
const PHP: OptSpec = {
  inlineShort: "rRBE",
  fileShort: "f",
  valueShort: "dczSt",
  infoShort: "vhim",
  info: ["--version", "--help", "-?"],
};
const SHELL: OptSpec = {
  inlineShort: "c",
  stdinShort: "s",
  valueShort: "oO",
  fileLong: ["--rcfile", "--init-file"],
  info: ["--version", "--help"],
};
const AWK: OptSpec = {
  fileShort: "fiEl",
  valueShort: "FveW",
  fileLong: ["--file", "--include", "--exec", "--load"],
  valueLong: ["--assign", "--field-separator", "--source"],
};
const SED: OptSpec = {
  fileShort: "f",
  valueShort: "el",
  joinedShort: "i",
  fileLong: ["--file"],
  valueLong: ["--expression", "--line-length"],
};
const DENO: OptSpec = {
  valueShort: "c",
  valueLong: ["--config", "--import-map", "--lock", "--cert", "--location", "--v8-flags", "--seed"],
  chdirLong: ["--cwd"],
};
const BUN: OptSpec = {
  inlineShort: "ep",
  inlineLong: ["--eval", "--print"],
  valueShort: "c",
  valueLong: ["--config", "--env-file", "--preload", "--tsconfig-override"],
  chdirLong: ["--cwd"],
};
const UV_RUN: OptSpec = {
  valueShort: "pfiPCcb",
  valueLong: [
    "--with",
    "--with-editable",
    "--with-requirements",
    "--env-file",
    "--extra",
    "--group",
    "--no-group",
    "--only-group",
    "--python",
    "--project",
    "--package",
    "--config-file",
    "--cache-dir",
    "--index",
    "--default-index",
    "--index-url",
    "--extra-index-url",
    "--find-links",
    "--index-strategy",
    "--keyring-provider",
    "--resolution",
    "--prerelease",
    "--exclude-newer",
    "--upgrade-package",
    "--reinstall-package",
    "--no-binary-package",
    "--no-build-package",
    "--no-build-isolation-package",
    "--link-mode",
    "--refresh-package",
    "--constraints",
    "--overrides",
    "--build-constraints",
    "--config-setting",
    "--color",
    "--allow-insecure-host",
    "--python-platform",
    "--python-preference",
    "--python-downloads",
    "--fork-strategy",
  ],
  chdirLong: ["--directory"],
};

/**
 * The program forms of an interpreter the floor leaves to the judge: "text" is a program given as
 * an option value (`-c`, `-e`), "text-and-stdin" adds a program read from standard input. Unset:
 * both deny.
 */
type JudgedForms = "text" | "text-and-stdin";

interface Interpreter {
  label: string;
  spec: OptSpec;
  judged?: JudgedForms;
}

const INTERPRETERS: ReadonlyMap<string, Interpreter> = new Map<string, Interpreter>([
  ["node", { label: "node", spec: NODE, judged: "text-and-stdin" }],
  ["nodejs", { label: "node", spec: NODE, judged: "text-and-stdin" }],
  ["ruby", { label: "ruby", spec: RUBY, judged: "text-and-stdin" }],
  ["perl", { label: "perl", spec: PERL, judged: "text-and-stdin" }],
  ["php", { label: "php", spec: PHP, judged: "text-and-stdin" }],
  ...["bash", "sh"].map((name) => [name, { label: name, spec: SHELL, judged: "text" }] as const),
  ...["zsh", "dash", "ksh", "ash"].map((name) => [name, { label: name, spec: SHELL }] as const),
]);

const PYTHON_NAME = /^(python|pythonw|py|pyw)(\d+(\.\d+)*)?$/;

const FILE_LIKE = /[\\/]|\.[A-Za-z0-9]+$/;

function isFileLike(w: Word): boolean {
  const value = w.value ?? w.raw;
  return FILE_LIKE.test(value);
}

function checkInterpreter(
  label: string,
  spec: OptSpec,
  args: readonly Word[],
  dirs: readonly ExecDir[],
  ctx: FloorContext,
  judged: JudgedForms | undefined,
): Deny | null {
  const scan = scanOptions(args, spec, true);
  if (scan.dynamic) {
    return deny(
      "unresolved-program",
      `${label} has an option whose text is not known before the command runs`,
    );
  }
  if (scan.inline && judged === undefined) {
    return deny("inline-exec", `${label} runs a program given as text`);
  }
  if (scan.chdir) return deny("unresolved-program", cwdChangeReason(label));
  for (const file of scan.files) {
    const denied = checkProgramFile(file, dirs, ctx, label);
    if (denied) return denied;
  }
  // With a program given as text, the words after it are that program's arguments.
  if (scan.inline) return null;
  const stdinJudged = judged === "text-and-stdin";
  if (scan.stdinFlag && !scan.info) {
    return stdinJudged
      ? null
      : deny("stdin-program", `${label} reads its program from standard input`);
  }
  if (scan.positional) return checkProgramFile(scan.positional, dirs, ctx, label);
  if (scan.files.length === 0 && !scan.module && !scan.info && !stdinJudged) {
    return deny("stdin-program", `${label} reads its program from standard input`);
  }
  return null;
}

function checkScriptOptions(
  label: string,
  spec: OptSpec,
  args: readonly Word[],
  dirs: readonly ExecDir[],
  ctx: FloorContext,
): Deny | null {
  const scan = scanOptions(args, spec, false);
  if (scan.dynamic) {
    return deny(
      "unresolved-program",
      `${label} has an option whose text is not known before the command runs`,
    );
  }
  for (const file of scan.files) {
    const denied = checkProgramFile(file, dirs, ctx, `${label} script`);
    if (denied) return denied;
  }
  return null;
}

const SUBCOMMAND_RUNTIMES = {
  deno: {
    spec: DENO,
    inlineSub: "eval",
    runSubs: ["run", "test", "bench", "serve", "compile"],
    commandSubs: ["x"],
    otherSubs: [
      "fmt",
      "lint",
      "info",
      "task",
      "repl",
      "upgrade",
      "install",
      "uninstall",
      "cache",
      "doc",
      "init",
      "add",
      "remove",
      "outdated",
      "publish",
      "types",
      "lsp",
      "completions",
      "help",
      "check",
      "coverage",
      "bundle",
      "jupyter",
    ],
  },
  bun: {
    spec: BUN,
    inlineSub: undefined,
    runSubs: ["run", "test"],
    commandSubs: ["x"],
    otherSubs: [
      "install",
      "i",
      "add",
      "remove",
      "rm",
      "update",
      "upgrade",
      "pm",
      "link",
      "unlink",
      "build",
      "init",
      "create",
      "repl",
      "patch",
      "outdated",
      "publish",
      "audit",
      "info",
      "help",
    ],
  },
} as const;

function checkSubcommandRuntime(
  kind: keyof typeof SUBCOMMAND_RUNTIMES,
  args: readonly Word[],
  dirs: readonly ExecDir[],
  ctx: FloorContext,
  depth: number,
): Deny | null {
  const cfg = SUBCOMMAND_RUNTIMES[kind];
  const scan = scanOptions(args, cfg.spec, true);
  if (scan.dynamic) {
    return deny(
      "unresolved-program",
      `${kind} has an option whose text is not known before the command runs`,
    );
  }
  if (scan.chdir) return deny("unresolved-program", cwdChangeReason(kind));
  // A program given as text is left to the judge; the words after it are its arguments.
  if (scan.inline) return null;
  const sub = scan.positional;
  if (!sub) return null;
  if (sub.value === null) {
    return deny("unresolved-program", `${kind} ${sub.raw} cannot be read before the command runs`);
  }
  const rest = args.slice(scan.positionalIndex + 1);
  if (cfg.inlineSub !== undefined && sub.value === cfg.inlineSub) {
    return scanOptions(rest, cfg.spec, false).chdir
      ? deny("unresolved-program", cwdChangeReason(kind))
      : null;
  }
  const subs = (list: readonly string[]) => list.includes(sub.value as string);
  if (subs(cfg.runSubs) || subs(cfg.commandSubs)) {
    const next = scanOptions(rest, cfg.spec, true);
    if (next.dynamic) {
      return deny(
        "unresolved-program",
        `${kind} ${sub.value} has an option whose text is not known before the command runs`,
      );
    }
    if (next.chdir) return deny("unresolved-program", cwdChangeReason(kind));
    if (next.inline) return null;
    const target = next.positional;
    if (!target) return null;
    if (subs(cfg.commandSubs)) {
      return checkCommand(target, rest.slice(next.positionalIndex + 1), dirs, ctx, depth + 1);
    }
    return target.value === null || isFileLike(target)
      ? checkProgramFile(target, dirs, ctx, `${kind} ${sub.value}`)
      : null;
  }
  if (subs(cfg.otherSubs)) {
    return scanOptions(rest, cfg.spec, false).chdir
      ? deny("unresolved-program", cwdChangeReason(kind))
      : null;
  }
  return checkProgramFile(sub, dirs, ctx, kind);
}

function cwdChangeReason(kind: string): string {
  return `${kind} changes its working directory, so the project files and scripts it uses cannot be located`;
}

/** The words an option word may name a path with: itself, the value after `=`, or the rest of a short option. */
function optionPaths(w: Word): Word[] {
  if (!w.literal || w.value === null) return [];
  const v = w.value;
  if (!v.startsWith("-")) return [w];
  if (v.startsWith("--")) {
    const eq = v.indexOf("=");
    return eq < 0 ? [] : [syntheticWord(v.slice(eq + 1))];
  }
  return v.length > 2 ? [syntheticWord(v.slice(2))] : [];
}

function checkUv(
  args: readonly Word[],
  dirs: readonly ExecDir[],
  ctx: FloorContext,
  depth: number,
): Deny | null {
  // uv's global options (`--directory`, `--project`, ...) may stand before the subcommand.
  const head = scanOptions(args, UV_RUN, true);
  if (head.dynamic) {
    return deny("unresolved-program", "uv has an option whose text is not known before it runs");
  }
  if (head.chdir) return deny("unresolved-program", cwdChangeReason("uv"));
  const sub = head.positional;
  if (!sub) return null;
  if (sub.value === null) {
    return deny("unresolved-program", `uv ${sub.raw} cannot be read before it runs`);
  }
  const rest = args.slice(head.positionalIndex + 1);
  if (sub.value !== "run") {
    return scanOptions(rest, UV_RUN, false).chdir
      ? deny("unresolved-program", cwdChangeReason("uv"))
      : null;
  }
  const scan = scanOptions(rest, UV_RUN, true);
  if (scan.dynamic) {
    return deny(
      "unresolved-program",
      "uv run has an option whose text is not known before it runs",
    );
  }
  if (scan.chdir) return deny("unresolved-program", cwdChangeReason("uv run"));
  const before = scan.positionalIndex < 0 ? rest : rest.slice(0, scan.positionalIndex);
  for (const w of [...args.slice(0, head.positionalIndex), ...before]) {
    for (const path of optionPaths(w)) {
      if (locate(path, dirs, ctx) === "bundled") {
        return checkProgramFile(path, dirs, ctx, "uv run");
      }
    }
  }
  const program = scan.positional;
  if (!program) return null;
  if (program.value === null) {
    return deny("unresolved-program", `uv run ${program.raw} cannot be read before it runs`);
  }
  if (isFileLike(program)) return checkProgramFile(program, dirs, ctx, "uv run");
  return checkCommand(program, rest.slice(scan.positionalIndex + 1), dirs, ctx, depth + 1);
}

// ----------------------------------------------------------------------------
// Wrappers: commands that run another command
// ----------------------------------------------------------------------------

interface WrapperSpec {
  valueShort?: string;
  joinedShort?: string;
  /** Options after which the command text is not a plain word list. */
  cannotShort?: string;
  /** Options that make the wrapper only look something up. */
  noExecShort?: string;
  /** Short letters that change the working directory of the command (value as `valueShort`). */
  chdirShort?: string;
  /** Short letters giving a replace string (value as `valueShort`). */
  replaceShort?: string;
  /** Short letters giving an optional replace string joined to the letter, `{}` when none. */
  replaceJoinedShort?: string;
  /** Long options with a value (`--name value` or `--name=value`). */
  valueLong?: readonly string[];
  /** Long options with no value, or with one that is only ever joined by `=`. */
  flagLong?: readonly string[];
  cannotLong?: readonly string[];
  chdirLong?: readonly string[];
  /** Long options giving a replace string by `=`, `{}` when none. */
  replaceLong?: readonly string[];
  skipAssignments?: boolean;
  skipPositionals?: number;
  /** A lone `-` is an option of the wrapper, not the command. */
  dashIsOption?: boolean;
  /** Without a replace string the wrapper adds words it reads at run time after the command's own. */
  appendsInput?: boolean;
}

// A wrapper's long options must all be listed: a long option is resolved as getopt_long does (an
// exact name, else a unique prefix), and one that cannot be resolved makes the command unreadable.
const WRAPPERS: Readonly<Record<string, WrapperSpec>> = {
  env: {
    valueShort: "uCPa",
    cannotShort: "S",
    chdirShort: "C",
    valueLong: ["--unset", "--chdir", "--argv0"],
    flagLong: [
      "--ignore-environment",
      "--null",
      "--debug",
      "--default-signal",
      "--ignore-signal",
      "--block-signal",
      "--list-signal-handling",
      "--help",
      "--version",
    ],
    cannotLong: ["--split-string"],
    chdirLong: ["--chdir"],
    skipAssignments: true,
    dashIsOption: true,
  },
  command: { noExecShort: "vV", flagLong: ["--help"] },
  builtin: { flagLong: ["--help"] },
  exec: { valueShort: "a", flagLong: ["--help"] },
  xargs: {
    valueShort: "IELnPsad",
    joinedShort: "ile",
    replaceShort: "I",
    replaceJoinedShort: "i",
    valueLong: [
      "--arg-file",
      "--delimiter",
      "--max-args",
      "--max-procs",
      "--max-chars",
      "--process-slot-var",
    ],
    flagLong: [
      "--null",
      "--exit",
      "--no-run-if-empty",
      "--open-tty",
      "--interactive",
      "--verbose",
      "--show-limits",
      "--replace",
      "--eof",
      "--max-lines",
      "--help",
      "--version",
    ],
    replaceLong: ["--replace"],
    appendsInput: true,
  },
  nohup: { flagLong: ["--help", "--version"] },
  nice: {
    valueShort: "n",
    valueLong: ["--adjustment"],
    flagLong: ["--help", "--version"],
  },
  timeout: {
    valueShort: "ks",
    valueLong: ["--kill-after", "--signal"],
    flagLong: ["--foreground", "--preserve-status", "--verbose", "--help", "--version"],
    skipPositionals: 1,
  },
  stdbuf: {
    valueShort: "ioe",
    valueLong: ["--input", "--output", "--error"],
    flagLong: ["--help", "--version"],
  },
  time: {
    valueShort: "fo",
    valueLong: ["--format", "--output"],
    flagLong: ["--append", "--verbose", "--portability", "--quiet", "--help", "--version"],
  },
  setsid: { flagLong: ["--ctty", "--fork", "--wait", "--help", "--version"] },
};

type Unwrapped =
  | { kind: "none" }
  | { kind: "cannot" }
  | {
      kind: "inner";
      name: Word;
      args: Word[];
      /** The wrapper changes the working directory before it runs the command. */
      chdir: boolean;
    };

const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** A word whose value is only known when the command runs. */
function runtimeWord(raw: string): Word {
  return { raw, value: null, literal: false, quoting: "mixed" };
}

/** `words` with each word that holds one of `placeholders` made a runtime word. */
function maskPlaceholders(words: readonly Word[], placeholders: readonly string[]): Word[] {
  return words.map((w) => {
    const text = w.value ?? w.raw;
    return placeholders.some((p) => text.includes(p)) ? runtimeWord(w.raw) : w;
  });
}

/** The long option `given` names: an exact name, else the one name it is a prefix of. */
function resolveLongOption(spec: WrapperSpec, given: string): string | null {
  const names = [...(spec.valueLong ?? []), ...(spec.flagLong ?? []), ...(spec.cannotLong ?? [])];
  if (names.includes(given)) return given;
  const hits = names.filter((n) => n.startsWith(given));
  return hits.length === 1 ? (hits[0] as string) : null;
}

function unwrap(base: string, args: readonly Word[]): Unwrapped | null {
  const spec = Object.hasOwn(WRAPPERS, base) ? WRAPPERS[base] : undefined;
  if (!spec) return null;
  let i = 0;
  let chdir = false;
  const replace: string[] = [];
  while (i < args.length) {
    const w = args[i] as Word;
    if (!w.literal || w.value === null) {
      if (w.raw.startsWith("-")) return { kind: "cannot" };
      break;
    }
    const v = w.value;
    if (v === "--") {
      i++;
      break;
    }
    if (v === "-" && spec.dashIsOption) {
      i++;
      continue;
    }
    if (v.length < 2 || !v.startsWith("-")) break;
    if (v.startsWith("--")) {
      const eq = v.indexOf("=");
      const key = resolveLongOption(spec, eq < 0 ? v : v.slice(0, eq));
      if (key === null || spec.cannotLong?.includes(key)) return { kind: "cannot" };
      if (spec.chdirLong?.includes(key)) chdir = true;
      if (spec.replaceLong?.includes(key)) replace.push(eq < 0 ? "{}" : v.slice(eq + 1));
      if (eq < 0 && spec.valueLong?.includes(key)) i++;
      i++;
      continue;
    }
    const letters = v.slice(1);
    for (let j = 0; j < letters.length; j++) {
      const letter = letters[j] as string;
      const rest = letters.slice(j + 1);
      if (spec.cannotShort?.includes(letter)) return { kind: "cannot" };
      if (spec.noExecShort?.includes(letter)) return { kind: "none" };
      if (spec.chdirShort?.includes(letter)) chdir = true;
      if (spec.replaceJoinedShort?.includes(letter)) {
        replace.push(rest === "" ? "{}" : rest);
        break;
      }
      if (spec.replaceShort?.includes(letter)) {
        const given = rest !== "" ? rest : args[i + 1]?.literal ? args[i + 1]?.value : undefined;
        if (typeof given !== "string") return { kind: "cannot" };
        if (given !== "") replace.push(given);
      }
      if (spec.joinedShort?.includes(letter)) break;
      if (spec.valueShort?.includes(letter)) {
        if (rest === "") i++;
        break;
      }
    }
    i++;
  }
  if (spec.skipAssignments) {
    while (i < args.length && ASSIGNMENT_WORD.test((args[i] as Word).raw)) i++;
  }
  i += spec.skipPositionals ?? 0;
  const rest = args.slice(i);
  const [name, ...inner] = replace.length > 0 ? maskPlaceholders(rest, replace) : rest;
  if (!name) return { kind: "none" };
  const words =
    spec.appendsInput && replace.length === 0 ? [...inner, runtimeWord("<input>")] : inner;
  return { kind: "inner", name, args: words, chdir };
}

const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const FIND_EXEC_IN_DIR = new Set(["-execdir", "-okdir"]);

/**
 * The commands `find` runs. `{}` stands for a file found at run time, so a word holding it is a
 * runtime word; `-execdir` / `-okdir` run in the directory of each found file, so `chdir` is set.
 */
function findInnerCommands(
  args: readonly Word[],
): { name: Word; args: Word[]; chdir: boolean }[] | null {
  const out: { name: Word; args: Word[]; chdir: boolean }[] = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i] as Word;
    if (!w.literal || w.value === null) return null;
    if (!FIND_EXEC.has(w.value)) continue;
    const chdir = FIND_EXEC_IN_DIR.has(w.value);
    let j = i + 1;
    const words: Word[] = [];
    for (; j < args.length; j++) {
      const a = args[j] as Word;
      if (a.literal && (a.value === ";" || a.value === "+")) break;
      words.push(a);
    }
    const [name, ...rest] = maskPlaceholders(words, ["{}"]);
    if (!name || j === args.length) return null;
    out.push({ name, args: rest, chdir });
    i = j;
  }
  return out;
}

// ----------------------------------------------------------------------------
// One command
// ----------------------------------------------------------------------------

// `subst` maps a drive letter onto a folder: a path through it is another spelling of that folder.
const LINK_COMMANDS = new Set(["ln", "link", "mklink", "junction", "subst"]);
const ALWAYS_INLINE = new Set(["cmd", "powershell", "pwsh", "wsl"]);
const LINK_ITEM_KIND = /symbolic|junction|hardlink/i;

// Windows programs that run a script file, a command line given as text, an installer, a
// scheduled task or a registry change named by their arguments. None of that is visible to
// the parse, and a registry write is outside every file check.
const WINDOWS_LAUNCHERS = new Set([
  "cscript",
  "wscript",
  "mshta",
  "rundll32",
  "regsvr32",
  "msiexec",
  "wmic",
  "forfiles",
  "schtasks",
  "at",
  "start",
  "runas",
  "cmstp",
  "pcalua",
  "conhost",
  "explorer",
  "wt",
  "msbuild",
  "installutil",
  "regasm",
  "regsvcs",
  "msxsl",
  "bitsadmin",
  "ftp",
  "hh",
  "control",
  "msdt",
  "odbcconf",
  "infdefaultinstall",
  "presentationhost",
  "scriptrunner",
  "syncappvpublishingserver",
  "sc",
  "reg",
  "regedit",
  "regini",
  "setx",
  // `net use` maps a drive onto a share, authenticates to it with the owner's account and can
  // save the mapping and the credentials; the other subcommands change users, shares and services.
  "net",
  "net1",
]);

/**
 * Commands that only read, print, compare, copy, move or remove their operands and never run
 * them. The value lists the long options that make one run a program; one of them (or an
 * abbreviation) denies.
 */
const SCRATCH_READERS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ...[
    "cat",
    "tac",
    "head",
    "tail",
    "wc",
    "nl",
    "grep",
    "egrep",
    "fgrep",
    "ls",
    "dir",
    "vdir",
    "stat",
    "file",
    "uniq",
    "cut",
    "paste",
    "join",
    "comm",
    "diff",
    "cmp",
    "md5sum",
    "sha1sum",
    "sha224sum",
    "sha256sum",
    "sha384sum",
    "sha512sum",
    "b2sum",
    "cksum",
    "base64",
    "base32",
    "xxd",
    "od",
    "hexdump",
    "strings",
    "jq",
    "iconv",
    "echo",
    "printf",
    "test",
    "[",
    "mkdir",
    "touch",
    "rm",
    "rmdir",
    "cp",
    "mv",
    "tee",
    "du",
    "realpath",
    "readlink",
    "basename",
    "dirname",
    "truncate",
    "fold",
    "fmt",
    "column",
    "expand",
    "unexpand",
    "tr",
    "chmod",
    "cd",
    "pushd",
    "popd",
  ].map((name) => [name, []] as const),
  ["sort", ["--compress-program"]],
  ["rg", ["--pre"]],
]);

function isGitBase(base: string): boolean {
  return base === "git" || base.startsWith("git-");
}

function checkLinkCreation(base: string, args: readonly Word[]): Deny | null {
  if (LINK_COMMANDS.has(base)) return deny("link", `${base} creates links`);
  const dynamicOption = args.some((a) => (!a.literal || a.value === null) && a.raw.startsWith("-"));
  if (base === "cp") {
    const links = args.some((a) => {
      const v = a.literal ? a.value : null;
      if (v === null) return false;
      if (v === "--link" || v === "--symbolic-link") return true;
      return /^-[A-Za-z]+$/.test(v) && /[ls]/.test(v);
    });
    if (links || dynamicOption) return deny("link", "cp makes links with its link options");
  }
  if (base === "fsutil") {
    const hard = args.some((a) => !a.literal || a.value === null || /^hardlink$/i.test(a.value));
    if (hard) return deny("link", "fsutil hardlink creates links");
  }
  if (base === "new-item" || base === "ni") {
    const linkKind = args.some(
      (a) => !a.literal || a.value === null || LINK_ITEM_KIND.test(a.value),
    );
    if (linkKind) return deny("link", "New-Item makes links with a link item type");
  }
  return null;
}

function checkCommand(
  name: Word,
  args: readonly Word[],
  dirs: readonly ExecDir[],
  ctx: FloorContext,
  depth: number,
): Deny | null {
  if (depth > MAX_WRAP_DEPTH) {
    return deny("dynamic-command", "commands are wrapped in each other too deeply to read");
  }
  if (!name.literal || name.value === null) {
    return deny(
      "dynamic-command",
      `the command name ${name.raw} is not known before the command runs`,
    );
  }
  const value = name.value;
  const base = commandBase(value);
  if (isGitBase(base)) return deny("git", "git is not available on a shared host");
  if (depth > 0) {
    if (dirs.includes("unknown")) {
      return deny("unresolved-program", "the wrapped command's working directory is not known");
    }
    if (["cd", "pushd", "popd"].includes(base)) {
      return deny("unresolved-program", cwdChangeReason(base));
    }
  }
  if (hasSeparator(value)) {
    if (isShortNamePath(value)) return deny("unresolved-program", shortNameReason(name));
    const denied = checkProgramFile(name, dirs, ctx, "the command");
    if (denied) return denied;
  }
  if (ALWAYS_INLINE.has(base)) {
    return deny("inline-exec", `${base} runs a program given as text or by another shell`);
  }
  if (WINDOWS_LAUNCHERS.has(base)) {
    return deny(
      "windows-launcher",
      `${base} starts scripts, other programs or registry changes that cannot be read before the command runs`,
    );
  }
  if (base === "trap") {
    const plain = args.every((a) => a.literal && a.value !== null && a.value.startsWith("-"));
    if (!plain) return deny("inline-exec", "trap runs a program given as text");
  }
  const link = checkLinkCreation(base, args);
  if (link) return link;

  const wrapped = unwrap(base, args);
  if (wrapped) {
    if (wrapped.kind === "cannot") {
      return deny("dynamic-command", `the command ${base} runs cannot be read`);
    }
    if (wrapped.kind === "none") return null;
    if (wrapped.chdir) return deny("unresolved-program", cwdChangeReason(base));
    return checkCommand(wrapped.name, wrapped.args, dirs, ctx, depth + 1);
  }
  if (base === "find") {
    const commands = findInnerCommands(args);
    if (commands === null) return deny("dynamic-command", "the command find runs cannot be read");
    const findWrite = checkFindWrites(args, dirs, ctx);
    if (findWrite) return findWrite;
    for (const inner of commands) {
      if (inner.chdir) return deny("unresolved-program", cwdChangeReason(base));
      const denied = checkCommand(inner.name, inner.args, dirs, ctx, depth + 1);
      if (denied) return denied;
    }
    return null;
  }
  const readerExecOptions = SCRATCH_READERS.get(base);
  return (
    checkKnownRunner(base, args, dirs, ctx, depth) ??
    (readerExecOptions === undefined ? null : checkReaderOptions(base, readerExecOptions, args)) ??
    checkWriteTargets(base, args, dirs, ctx)
  );
}

/** The checks for runners whose program file or text can be read from their options. */
function checkKnownRunner(
  base: string,
  args: readonly Word[],
  dirs: readonly ExecDir[],
  ctx: FloorContext,
  depth: number,
): Deny | null {
  if (base === "source" || base === ".") {
    const target = args[0]?.literal && args[0].value === "--" ? args[1] : args[0];
    return target ? checkProgramFile(target, dirs, ctx, base) : null;
  }
  if (base === "uv") return checkUv(args, dirs, ctx, depth);
  if (PYTHON_NAME.test(base)) {
    return checkInterpreter(base, PYTHON, args, dirs, ctx, "text-and-stdin");
  }
  const interpreter = INTERPRETERS.get(base);
  if (interpreter) {
    return checkInterpreter(
      interpreter.label,
      interpreter.spec,
      args,
      dirs,
      ctx,
      interpreter.judged,
    );
  }
  if (base === "deno" || base === "bun") {
    return checkSubcommandRuntime(base, args, dirs, ctx, depth);
  }
  if (base === "awk" || base === "gawk" || base === "mawk" || base === "nawk") {
    return checkScriptOptions(base, AWK, args, dirs, ctx);
  }
  if (base === "sed") return checkScriptOptions(base, SED, args, dirs, ctx);
  return null;
}

// ----------------------------------------------------------------------------
// Scratch operands
// ----------------------------------------------------------------------------

/** True when the word's text holds the scratch directory's own name. */
function mentionsScratch(w: Word, ctx: FloorContext): boolean {
  return comparableText(w.value ?? w.raw).includes(ctx.scratchName);
}

// A path segment in the 8.3 short form (`PI-STU~1`), which names a file the long-name
// comparisons cannot see.
const SHORT_NAME_SEGMENT = /(^|[\\/])[^\\/\s~]{1,6}~\d+(\.[^\\/\s.]{1,3})?([\\/]|$)/;

function isShortNamePath(value: string): boolean {
  return hasSeparator(value) && SHORT_NAME_SEGMENT.test(value);
}

function shortNameReason(w: Word): string {
  return `${w.raw} uses a short (8.3) file name, which cannot be compared with the scratch directory`;
}

const PATTERN_START = /[*?[{]/;

/** True when a pattern or brace word may expand to a path in or above the scratch directory. */
function patternMayReachScratch(w: Word, dirs: readonly ExecDir[], ctx: FloorContext): boolean {
  const cut = w.raw.search(PATTERN_START);
  const prefix = (cut < 0 ? w.raw : w.raw.slice(0, cut)).replace(/["'\\]/g, "");
  const targets = resolveTargets(prefix === "" ? "." : prefix, dirs, ctx);
  if (targets === null) return true;
  const scratch = comparableText(ctx.scratch);
  return targets.some((t) => {
    const target = comparableText(t);
    return scratch.startsWith(target) || target.startsWith(scratch);
  });
}

/** The directories a command may start in, resolved; null when one is not known. */
function workingDirs(dirs: readonly ExecDir[], ctx: FloorContext): string[] | null {
  return resolveTargets(".", dirs, ctx);
}

/** Denies an option of a reading command that makes it run a program. */
function checkReaderOptions(
  base: string,
  execOptions: readonly string[],
  args: readonly Word[],
): Deny | null {
  if (execOptions.length === 0) return null;
  for (const a of args) {
    if (!a.literal || a.value === null) {
      return deny(
        "dynamic-command",
        `${base} has a word that is not known before the command runs, and some of its options run programs`,
      );
    }
    if (a.value === "--") break;
    const option = a.value.split("=")[0] as string;
    if (
      option.length >= 3 &&
      option.startsWith("--") &&
      execOptions.some((o) => o.startsWith(option))
    ) {
      return deny("inline-exec", `${base} ${option} runs a program`);
    }
  }
  return null;
}

/**
 * For isScratchConfined: true when the command is a reading command with no option that runs a
 * program, or a command that may take no scratch file as an operand: it does not start in the
 * scratch directory, no operand is located there or names it, and every operand can be located
 * (a pattern that may expand into the scratch directory cannot, nor can a word with an expansion,
 * an 8.3 short path, or any non-literal word while the input mentions the scratch directory).
 */
function scratchOperandsConfined(
  base: string,
  args: readonly Word[],
  dirs: readonly ExecDir[],
  ctx: FloorContext,
): boolean {
  const execOptions = SCRATCH_READERS.get(base);
  if (execOptions !== undefined) return checkReaderOptions(base, execOptions, args) === null;
  const where = workingDirs(dirs, ctx);
  if (where === null) return false;
  if (where.some((d) => isPathWithin(d, ctx.scratch))) return false;
  for (const w of args) {
    const value = wordPath(w, ctx);
    if (value !== null) {
      if (value === "") continue;
      if (locate(w, dirs, ctx) === "scratch" || mentionsScratch(w, ctx)) return false;
      if (isShortNamePath(value)) return false;
      continue;
    }
    if (/[$`]/.test(w.raw) || ctx.inputMentionsScratch) return false;
    if (patternMayReachScratch(w, dirs, ctx)) return false;
  }
  return true;
}

// ----------------------------------------------------------------------------
// Write targets
// ----------------------------------------------------------------------------

interface WriterSpec {
  /** Short letters whose value (rest of the cluster, else the next word) is not a write target. */
  valueShort?: string;
  /** Long options whose value (`--x=v` or `--x v`) is not a write target. */
  valueLong?: readonly string[];
  /** Short letters whose value is a write target (`cp -t`, `sort -o`). */
  targetShort?: string;
  targetLong?: readonly string[];
  /** Which operands the command writes. "last" gives way to a target option. */
  operands: "all" | "last" | "second" | "afterFirst" | "afterMode" | "none";
  /** Short letters that make every operand a write target (`install -d`). */
  allShort?: string;
}

/**
 * Commands whose write targets the floor finds itself. Programs not listed are left to the judge
 * and to the host's check of the paths it reports.
 */
const WRITERS: ReadonlyMap<string, WriterSpec> = new Map<string, WriterSpec>([
  ["touch", { valueShort: "drt", valueLong: ["--date", "--reference", "--time"], operands: "all" }],
  ["mkdir", { valueShort: "m", valueLong: ["--mode"], operands: "all" }],
  ["rmdir", { operands: "all" }],
  ["rm", { operands: "all" }],
  ["unlink", { operands: "all" }],
  [
    "shred",
    { valueShort: "ns", valueLong: ["--iterations", "--size", "--random-source"], operands: "all" },
  ],
  ["truncate", { valueShort: "rs", valueLong: ["--reference", "--size"], operands: "all" }],
  ["chmod", { valueLong: ["--reference"], operands: "afterMode" }],
  ["chown", { valueLong: ["--reference", "--from"], operands: "afterFirst" }],
  ["chgrp", { valueLong: ["--reference"], operands: "afterFirst" }],
  ["tee", { operands: "all" }],
  [
    "cp",
    {
      valueShort: "S",
      valueLong: ["--suffix"],
      targetShort: "t",
      targetLong: ["--target-directory"],
      operands: "last",
    },
  ],
  [
    "mv",
    {
      valueShort: "S",
      valueLong: ["--suffix"],
      targetShort: "t",
      targetLong: ["--target-directory"],
      operands: "all",
    },
  ],
  [
    "install",
    {
      valueShort: "gmoS",
      valueLong: ["--group", "--mode", "--owner", "--suffix", "--strip-program"],
      targetShort: "t",
      targetLong: ["--target-directory"],
      operands: "last",
      allShort: "d",
    },
  ],
  [
    "sort",
    {
      valueShort: "kStT",
      valueLong: [
        "--key",
        "--buffer-size",
        "--field-separator",
        "--temporary-directory",
        "--files0-from",
        "--parallel",
        "--batch-size",
        "--random-source",
      ],
      targetShort: "o",
      targetLong: ["--output"],
      operands: "none",
    },
  ],
  [
    "uniq",
    {
      valueShort: "fsw",
      valueLong: ["--skip-fields", "--skip-chars", "--check-chars"],
      operands: "second",
    },
  ],
  ["xxd", { valueShort: "cglnos", operands: "second" }],
  [
    "iconv",
    {
      valueShort: "ft",
      valueLong: ["--from-code", "--to-code"],
      targetShort: "o",
      targetLong: ["--output"],
      operands: "none",
    },
  ],
]);

// Writers that change the target itself, so the scratch directory may not be their target.
const SELF_CHANGING = new Set([
  "rm",
  "rmdir",
  "unlink",
  "chmod",
  "chown",
  "chgrp",
  "shred",
  "truncate",
]);

// Writers whose target may be a pattern: they remove names or create entries and never write
// through a file's other hard links.
const PATTERN_TARGET_OK = new Set(["rm", "rmdir", "unlink", "touch", "mkdir"]);

const MODE_WORD = /^([0-7]{1,4}|[ugoa]*([-+=][rwxXst]*)+(,[ugoa]*([-+=][rwxXst]*)+)*)$/;

// A pattern with no expansion, quote, brace or redirect: what it may match is bounded by its
// fixed directory part.
const PLAIN_PATTERN = /^[^$`"'\\{}<>()|;&\s]*[*?[][^$`"'\\{}<>()|;&\s]*$/;

interface WriterScan {
  operands: Word[];
  targets: Word[];
  all: boolean;
  dynamic: boolean;
}

function scanWriter(args: readonly Word[], spec: WriterSpec): WriterScan {
  const scan: WriterScan = { operands: [], targets: [], all: false, dynamic: false };
  const matches = (key: string, names: readonly string[] | undefined) =>
    key.length >= 3 && (names ?? []).some((n) => n.startsWith(key));
  let options = true;
  for (let i = 0; i < args.length; i++) {
    const w = args[i] as Word;
    if (!options) {
      scan.operands.push(w);
      continue;
    }
    if (!w.literal || w.value === null) {
      // Before `--` an expansion may turn into an option (`-t <elsewhere>`); a plain pattern stays
      // a file name.
      if (w.quoting !== "none" || !PLAIN_PATTERN.test(w.raw)) scan.dynamic = true;
      scan.operands.push(w);
      continue;
    }
    const v = w.value;
    if (v === "--") {
      options = false;
      continue;
    }
    if (v.length < 2 || !v.startsWith("-")) {
      scan.operands.push(w);
      continue;
    }
    if (v.startsWith("--")) {
      const eq = v.indexOf("=");
      const key = eq < 0 ? v : v.slice(0, eq);
      if (matches(key, spec.targetLong)) {
        const target = eq < 0 ? args[++i] : syntheticWord(v.slice(eq + 1));
        if (target) scan.targets.push(target);
      } else if (eq < 0 && matches(key, spec.valueLong)) {
        i++;
      }
      continue;
    }
    const letters = v.slice(1);
    for (let j = 0; j < letters.length; j++) {
      const letter = letters[j] as string;
      const rest = letters.slice(j + 1);
      if (spec.allShort?.includes(letter)) scan.all = true;
      if (spec.targetShort?.includes(letter)) {
        const target = rest !== "" ? syntheticWord(rest) : args[++i];
        if (target) scan.targets.push(target);
        break;
      }
      if (spec.valueShort?.includes(letter)) {
        if (rest === "") i++;
        break;
      }
    }
  }
  return scan;
}

function writtenOperands(spec: WriterSpec, scan: WriterScan): Word[] {
  const ops = scan.operands;
  let picked: Word[];
  if (scan.all) picked = ops;
  else {
    switch (spec.operands) {
      case "all":
        picked = ops;
        break;
      case "last":
        picked = scan.targets.length > 0 ? [] : ops.slice(-1);
        break;
      case "second":
        picked = ops.slice(1, 2);
        break;
      case "afterFirst":
        picked = ops.slice(1);
        break;
      case "afterMode": {
        const first = ops[0];
        const isMode = first?.literal && first.value !== null && MODE_WORD.test(first.value);
        picked = isMode ? ops.slice(1) : ops;
        break;
      }
      case "none":
        picked = [];
        break;
    }
  }
  // `-` is standard input or output, not a file.
  return [...scan.targets, ...picked.filter((w) => !(w.literal && w.value === "-"))];
}

function outsideWrite(base: string, what: string): Deny {
  return deny(
    "outside-write",
    `${base} writes to ${what}; on a shared host commands may write only files in the session's scratch directory that have no other hard link`,
  );
}

/** Denies a write target the host's write check refuses or that cannot be located. */
function checkWriteTarget(
  base: string,
  w: Word,
  dirs: readonly ExecDir[],
  ctx: FloorContext,
): Deny | null {
  const scratchItselfOk = !SELF_CHANGING.has(base);
  const value = wordPath(w, ctx);
  if (value !== null) {
    if (value === "") return null;
    const targets = resolveTargets(value, dirs, ctx);
    if (targets === null) {
      return outsideWrite(base, `${w.raw}, which cannot be located before the command runs`);
    }
    for (const t of targets) {
      if (scratchItselfOk && isSamePath(t, ctx.scratch)) continue;
      if (!ctx.writeAllowed(t)) return outsideWrite(base, `"${t.replace(/\\/g, "/")}"`);
    }
    return null;
  }
  if (!PATTERN_TARGET_OK.has(base) || w.quoting !== "none" || !PLAIN_PATTERN.test(w.raw)) {
    return outsideWrite(base, `${w.raw}, whose value is only known when the command runs`);
  }
  const fixed = w.raw.slice(0, w.raw.search(/[*?[]/));
  const sep = Math.max(fixed.lastIndexOf("/"), fixed.lastIndexOf("\\"));
  let dir = sep < 0 ? "." : fixed.slice(0, sep) || "/";
  if (dir === "~" || dir.startsWith("~/")) dir = ctx.homeDir + dir.slice(1);
  const where = resolveTargets(dir, dirs, ctx);
  const inside =
    where !== null &&
    where.every(
      (d) => isPathWithin(d, ctx.scratch) && (isSamePath(d, ctx.scratch) || ctx.writeAllowed(d)),
    );
  return inside ? null : outsideWrite(base, `the pattern ${w.raw}, which may match files outside`);
}

/** Denies a write by a command in WRITERS (and `dd of=`, `sed -i`) the host's write check refuses. */
function checkWriteTargets(
  base: string,
  args: readonly Word[],
  dirs: readonly ExecDir[],
  ctx: FloorContext,
): Deny | null {
  let targets: Word[];
  if (base === "dd") {
    if (args.some((a) => !a.literal || a.value === null)) {
      return deny("dynamic-command", "dd has a word that is not known before the command runs");
    }
    targets = args
      .filter((a) => (a.value as string).startsWith("of="))
      .map((a) => syntheticWord((a.value as string).slice(3)));
  } else if (base === "sed") {
    targets = sedInPlaceFiles(args);
  } else {
    const spec = WRITERS.get(base);
    if (!spec) return null;
    const scan = scanWriter(args, spec);
    if (scan.dynamic) {
      return deny(
        "dynamic-command",
        `${base} has an option whose text is not known before the command runs, so what it writes cannot be told`,
      );
    }
    targets = writtenOperands(spec, scan);
  }
  for (const w of targets) {
    const denied = checkWriteTarget(base, w, dirs, ctx);
    if (denied) return denied;
  }
  return null;
}

/** The files `sed -i` / `--in-place` rewrites; empty without in-place editing. */
function sedInPlaceFiles(args: readonly Word[]): Word[] {
  let inPlace = false;
  let script = false;
  let options = true;
  const operands: Word[] = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i] as Word;
    const v = w.literal ? w.value : null;
    if (!options || v === null || v.length < 2 || !v.startsWith("-")) {
      operands.push(w);
      continue;
    }
    if (v === "--") {
      options = false;
      continue;
    }
    if (v.startsWith("--")) {
      const eq = v.indexOf("=");
      const key = eq < 0 ? v : v.slice(0, eq);
      if (key.length >= 4 && "--in-place".startsWith(key)) inPlace = true;
      else if (key.length >= 3 && ["--expression", "--file"].some((n) => n.startsWith(key))) {
        script = true;
        if (eq < 0) i++;
      } else if (key.length >= 3 && "--line-length".startsWith(key) && eq < 0) i++;
      continue;
    }
    const letters = v.slice(1);
    for (let j = 0; j < letters.length; j++) {
      const letter = letters[j] as string;
      if (letter === "i") {
        inPlace = true;
        break;
      }
      if (letter === "e" || letter === "f" || letter === "l") {
        if (letter !== "l") script = true;
        if (j === letters.length - 1) i++;
        break;
      }
    }
  }
  if (!inPlace) return [];
  return script ? operands : operands.slice(1);
}

const FIND_WRITE_FILE = new Set(["-fprint", "-fprint0", "-fprintf", "-fls"]);

/** Denies `find -delete` on roots, and `-fprint` / `-fls` files, the host's write check refuses. */
function checkFindWrites(
  args: readonly Word[],
  dirs: readonly ExecDir[],
  ctx: FloorContext,
): Deny | null {
  let i = 0;
  for (; i < args.length; i++) {
    const v = args[i]?.literal ? args[i]?.value : null;
    if (
      v === "-H" ||
      v === "-L" ||
      v === "-P" ||
      (v !== null && v !== undefined && /^-O\d*$/.test(v))
    )
      continue;
    if (v === "-D") {
      i++;
      continue;
    }
    break;
  }
  const roots: Word[] = [];
  for (; i < args.length; i++) {
    const w = args[i] as Word;
    const text = w.literal && w.value !== null ? w.value : w.raw;
    if (text.startsWith("-") || text === "(" || text === "!" || text === ",") break;
    roots.push(w);
  }
  const targets: Word[] = [];
  for (let j = i; j < args.length; j++) {
    const v = args[j]?.literal ? args[j]?.value : null;
    if (v === "-delete") targets.push(...(roots.length > 0 ? roots : [syntheticWord(".")]));
    if (v !== null && v !== undefined && FIND_WRITE_FILE.has(v)) {
      const file = args[j + 1];
      if (file) targets.push(file);
    }
  }
  for (const w of targets) {
    const denied = checkWriteTarget("find", w, dirs, ctx);
    if (denied) return denied;
  }
  return null;
}

// Commands whose effect the floor reads in full: they only read their operands, write the
// targets checkWriteTargets checks, or change directory. `file` is left out (`file -C` writes a
// compiled magic file next to its operand).
const CONFINED_COMMANDS: ReadonlySet<string> = new Set(
  [...SCRATCH_READERS.keys(), ...WRITERS.keys()].filter((name) => name !== "file"),
);

/**
 * True when every write of a command the floor passed lies in the scratch directory and the floor
 * read the whole command: only CONFINED_COMMANDS by their plain names, no assignment, expansion,
 * substitution, function or background job, and each command's scratch operands and write
 * targets pass. Redirect targets are checked by the host's path check, not here. The judge still
 * runs; this only says the judge's "irreversible" or "undetermined" can be about nothing but the
 * session's own scratch files.
 */
export function isScratchConfined(
  input: string,
  result: PrepassResult | null | undefined,
  config: SharedHostFloorConfig,
  env: SharedHostFloorEnv,
): boolean {
  if (env.dialect !== "bash" || !result || result.status !== "ok") return false;
  const f = result.flags;
  if (
    f.commandSubstitution ||
    f.processSubstitution ||
    f.functionDefinition ||
    f.variableAssignment ||
    f.variableExpansion ||
    f.background ||
    result.commands.length === 0
  ) {
    return false;
  }
  const ctx = floorContext(input, config, env);
  return result.commands.every((cmd) => {
    const name = cmd.name;
    if (cmd.assignments.length > 0 || !name.literal || name.value === null) return false;
    if (hasSeparator(name.value)) return false;
    const base = commandBase(name.value);
    if (!CONFINED_COMMANDS.has(base)) return false;
    return (
      scratchOperandsConfined(base, cmd.args, cmd.execDirs, ctx) &&
      checkWriteTargets(base, cmd.args, cmd.execDirs, ctx) === null
    );
  });
}

// Interpreters isOwnScratchScriptRun accepts by their plain names, besides the python family.
const SCRIPT_INTERPRETERS: ReadonlySet<string> = new Set([
  "node",
  "nodejs",
  "ruby",
  "perl",
  "php",
  "bash",
  "sh",
]);

/**
 * True when the command is exactly one run of a script file in the session's own scratch
 * directory (`config.scratchDir`) and the floor read the whole input: one simple command with no
 * operator, pipeline, list, subshell, background job, assignment, expansion, substitution,
 * function, control flow, heredoc or comment; every word, redirect targets included, is a
 * literal; the command is an interpreter by its plain name (the python family or
 * SCRIPT_INTERPRETERS) whose first argument is the script, `uv run --no-project` with a local
 * .py file, or the script itself named by a path; and the script lies inside the scratch directory
 * from every directory the command may start in. Redirect targets are left to the host's path checks.
 * The judge still runs: a host uses this only to let an "undetermined" verdict run without the
 * dialog it would refuse.
 */
export function isOwnScratchScriptRun(
  input: string,
  result: PrepassResult | null | undefined,
  config: SharedHostFloorConfig,
  env: SharedHostFloorEnv,
): boolean {
  if (env.dialect !== "bash" || !result || result.status !== "ok") return false;
  if (hasDisallowedCodePoint(input)) return false;
  const top = result.topLevel;
  if (top.length !== 1 || (top[0] !== "command" && top[0] !== "redirected_statement")) {
    return false;
  }
  const f = result.flags;
  if (
    f.commandSubstitution ||
    f.processSubstitution ||
    f.subshell ||
    f.pipeline ||
    f.list ||
    f.heredoc ||
    f.variableExpansion ||
    f.variableAssignment ||
    f.functionDefinition ||
    f.controlFlow ||
    f.background ||
    f.comment ||
    result.commands.length !== 1
  ) {
    return false;
  }
  const cmd = result.commands[0] as SimpleCommand;
  if (cmd.nested || cmd.assignments.length > 0) return false;
  const words = [cmd.name, ...cmd.args, ...cmd.redirects.map((r) => r.target)];
  if (!words.every((w) => w.literal && w.value !== null)) return false;
  const name = cmd.name.value as string;
  let script: string;
  if (hasSeparator(name)) {
    script = name;
  } else if (name === "uv") {
    // Require an explicit opt-out of project discovery. As with direct scripts, the file's
    // contents (including inline dependencies) are not inspected.
    const [sub, option, file] = cmd.args;
    if (sub?.value !== "run" || option?.value !== "--no-project") return false;
    const path = file?.value;
    if (!path?.endsWith(".py") || /^[-+]/.test(path)) return false;
    // A colon is only valid in a drive prefix, never a URL or a stream name.
    if (path.replace(/^[A-Za-z]:[/\\]/, "").includes(":")) return false;
    script = path;
  } else {
    const base = commandBase(name);
    if (!PYTHON_NAME.test(base) && !SCRIPT_INTERPRETERS.has(base)) return false;
    const first = cmd.args[0]?.value;
    if (first === undefined || first === null || first === "" || first.startsWith("-")) {
      return false;
    }
    script = first;
  }
  if (isShortNamePath(script)) return false;
  const ctx = floorContext(input, config, env);
  const targets = resolveTargets(script, cmd.execDirs, ctx);
  if (targets === null || targets.length === 0) return false;
  return targets.every((t) => isPathWithin(t, ctx.scratch) && !isSamePath(t, ctx.scratch));
}
