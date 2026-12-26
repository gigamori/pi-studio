import { lstatSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// Leaf module: no `vscode` import, so the guards that need the tools' path rewriting
// (protected-paths.ts) can use it without a vscode mock. workspace-sandbox.ts re-exports
// `expandToolPath` and `ToolPathOptions` for its existing importers.

// PARITY SOURCE: pi coding-agent v1.11.0. src/utils/paths.ts normalizePath with its default
// options (win32 shell drive paths, ~, file://; it does not strip a leading @ or convert
// Unicode spaces) and src/core/tools/path-utils.ts resolveToCwd, readCandidates, spellings,
// urlForms, forms, variants, isAbsence and resolveReadPath. Not exported from the package
// entry (exports "." and "./rpc-entry"). write creates the path as written; read, edit, ls,
// grep and find open the first candidate that names an entry (lstat), the path as written
// first, and the guards judge the same path. Kept in sync with the real tools by
// tool-path.test.ts. One divergence: pi throws on a malformed file:// URL and its tools open or
// create nothing; expandToolPath returns the text unchanged instead (see below).

// PARITY SOURCE: pi coding-agent src/utils/paths.ts normalizeWindowsShellPath (since
// v0.84.0, upstream 9524d3a58; unchanged in v1.11.0), which normalizePath applies first on
// win32, before `~` expansion. Not exported from the package entry, so it
// is copied here (same regex, same exclusions). Without it the checker resolves a Git Bash /
// WSL / Cygwin drive path (`/c/x`, `/mnt/c/x`, `/cygdrive/c/x`) to `<cwd drive>:\c\x` while
// the tool opens `C:\x`: a false block for an in-root path, and an allow for a path the tool
// opens on another drive whenever an allowed root sits at `<drive>:\<letter>\...`.
export function normalizeWindowsShellPath(filePath: string): string {
  if (!filePath.startsWith("/") || filePath.startsWith("//") || filePath.includes("\\")) {
    return filePath;
  }
  const match = filePath.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
  if (!match) return filePath;
  const suffix = match[2]?.replaceAll("/", "\\");
  return `${match[1]!.toUpperCase()}:\\${suffix ?? ""}`;
}

/**
 * `shellDriveForms: false` skips the win32 drive conversion and nothing else. Only the
 * PowerShell review's path check passes it (`isPowerShellPathAllowed`).
 */
export interface ToolPathOptions {
  shellDriveForms?: boolean;
}

export function expandToolPath(filePath: string, options: ToolPathOptions = {}): string {
  const normalized =
    process.platform === "win32" && options.shellDriveForms !== false
      ? normalizeWindowsShellPath(filePath)
      : filePath;
  if (normalized === "~") return os.homedir();
  if (
    normalized.startsWith("~/") ||
    (process.platform === "win32" && normalized.startsWith("~\\"))
  ) {
    return os.homedir() + normalized.slice(1);
  }
  if (normalized.startsWith("file://")) {
    try {
      return fileURLToPath(normalized);
    } catch {
      // pi throws here and the tools open nothing. The text comes back as written, a name under
      // the working directory to the guards; no tool call reaches a file through it.
      return normalized;
    }
  }
  return normalized;
}

/** `filePath` placed in `cwd` as written: what `write` creates. */
export function resolveToCwd(filePath: string, cwd: string): string {
  const expanded = expandToolPath(filePath);
  const base = expandToolPath(cwd);
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(base, expanded);
}

/** One spelling of a path a tool was given, and where it places. */
export interface PathCandidate {
  readonly spelling: string;
  readonly absolutePath: string;
}

/**
 * Where a path given to a tool that needs an existing entry may name one, in the order tried:
 * the path as written, then its variants, then the path with its Unicode spaces as plain ones
 * and that path's variants. Deduplicated by place; the first is the path as written.
 */
export function readCandidates(filePath: string, cwd: string): PathCandidate[] {
  const candidates = new Map<string, PathCandidate>();
  for (const spelling of spellings(filePath)) {
    const absolutePath = resolveToCwd(spelling, cwd);
    if (!candidates.has(absolutePath)) candidates.set(absolutePath, { spelling, absolutePath });
  }
  return [...candidates.values()];
}

function spellings(filePath: string): string[] {
  return filePath.startsWith("file://") ? [filePath, ...urlForms(filePath)] : forms(filePath);
}

function urlForms(href: string): string[] {
  let url: URL;
  let names: string[][];
  try {
    url = new URL(href);
    names = url.pathname.split("/").map((name) => forms(decodeURIComponent(name)));
  } catch {
    return [];
  }
  const changed = new Set<string>();
  for (let form = 1; form < names[0]!.length; form++) {
    if (names.every((name) => name[form] === name[0])) continue;
    const varied = new URL(url);
    varied.pathname = names
      .map((name) => encodeURIComponent(name[form]!).replace(/%3A/gi, ":"))
      .join("/");
    changed.add(varied.href);
  }
  return [...changed];
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

function forms(filePath: string): string[] {
  return [...variants(filePath), ...variants(filePath.replace(UNICODE_SPACES, " "))];
}

const NARROW_NO_BREAK_SPACE = "\u202F";

function variants(filePath: string): string[] {
  const decomposed = filePath.normalize("NFD");
  return [
    filePath,
    filePath.replace(/ (AM|PM)\./gi, `${NARROW_NO_BREAK_SPACE}$1.`),
    decomposed,
    filePath.replace(/'/g, "\u2019"),
    decomposed.replace(/'/g, "\u2019"),
  ];
}

/** A rejection saying a path names nothing: code `ENOENT`. `ENOTDIR` is not. */
export function isAbsence(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/** How `resolveReadPath` asks whether a place names an entry: it throws when none does (`lstatSync`'s contract). */
export type PathLstat = (path: string) => unknown;

/**
 * The first place of `filePath` in `cwd` that names a local entry (see `readCandidates`), else
 * the path as written. `lstat` is how a place is probed; the default reads the real file system.
 */
export function resolveReadPath(
  filePath: string,
  cwd: string,
  lstat: PathLstat = lstatSync,
): string {
  const candidates = readCandidates(filePath, cwd);
  const found = candidates.find((candidate) => {
    try {
      lstat(candidate.absolutePath);
      return true;
    } catch (error) {
      return !isAbsence(error);
    }
  });
  return (found ?? candidates[0]!).absolutePath;
}

/** The file tools that open an existing entry: they try the candidates of the path. */
const READ_PATH_TOOLS = new Set(["read", "edit", "ls", "grep", "find"]);

/**
 * The absolute path file tool `toolName` opens or creates for `filePath` in `cwd`: `write`
 * creates the path as written (`resolveToCwd`); the others open the first candidate that names
 * an entry (`resolveReadPath`, probing with `lstat`).
 */
export function resolveToolPath(
  toolName: string,
  filePath: string,
  cwd: string,
  lstat?: PathLstat,
): string {
  return READ_PATH_TOOLS.has(toolName)
    ? resolveReadPath(filePath, cwd, lstat)
    : resolveToCwd(filePath, cwd);
}
