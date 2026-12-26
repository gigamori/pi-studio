import { WEB_SEARCH_TOOL_NAME } from "@gigamori/pi-child-session-core";
import { statSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { platform, type PlatformConfiguration } from "../core/platform.ts";
import {
  getAgentDir,
  getShellConfig,
  type ExtensionAPI,
  type ExtensionContext,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import {
  fetchMsysMountInfo,
  reviewShellCommand,
  sharedLinkedReadProblem,
  type ShellReviewWorkplace,
  type MsysMountInfo,
  type ShellDialect,
} from "./shell-review.ts";
import {
  bashPrepassInitFailure,
  claimPrepassUnavailableNotice,
  runBashPrepass,
  type PrepassResult,
} from "./bash-prepass.ts";
import { trackShellCommandPrefix, withShellCommandPrefix } from "./shell-command-prefix.ts";
import { stripShellPreamble } from "./worktree-binding-guard.ts";
import type { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";
import {
  sharedAccessRoots,
  type AccessRulesReader,
  type SharedAccessLayout,
} from "./access-rules-service.ts";
import {
  sharedForkParents,
  sharedPathsOverlap,
  sharedScratchPath,
  sharedSessionLineage,
  sharedUploadsDir,
  sharedWriteAllowed,
  sharedWritePlaces,
  subtractClosedDirectories,
  type SharedHostPolicy,
  type SharedWithheldPath,
} from "../core/shared-host-policy.ts";
import {
  accessAllows,
  describeAccessSource,
  describeScratch,
  resolveAccess,
  rootAccessLevel,
  strictestAccess,
  type AccessDecision,
  type AccessLevel,
  type CompiledAccessRoot,
  type RequiredAccess,
  scratchForDisplay,
} from "./access-rules.ts";
import { defaultWorktreeFsIo, isPathWithin, type WorktreeFsIo } from "./worktree-binding-core.ts";
import type { CheckpointBridge } from "../checkpoint-manager.ts";
import {
  expandToolPath,
  normalizeWindowsShellPath,
  resolveReadPath,
  resolveToolPath,
  type ToolPathOptions,
} from "./tool-path.ts";

export { expandToolPath, type ToolPathOptions };

// ----------------------------------------------------------------------------
// Workspace mode (multi-root CWD redesign — design P1/P4)
// ----------------------------------------------------------------------------

export type SandboxMode = "single" | "multi" | "no-folder";

function detectMode(): SandboxMode {
  const n = platform().workspace.folders().length;
  return n === 0 ? "no-folder" : n === 1 ? "single" : "multi";
}

/**
 * Root name (VS Code `folder.name`, matching `asRelativePath`'s multi-root prefix)
 * → absolute fsPath. First wins on name collision (D2: both valid, resolve to one).
 */
function buildRootNameMap(): Map<string, string> {
  const map = new Map<string, string>();
  for (const folder of platform().workspace.folders()) {
    if (!map.has(folder.name)) map.set(folder.name, path.resolve(folder.fsPath));
  }
  return map;
}

function expandPath(p: string): string {
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(os.homedir(), p.slice(2));
  }
  if (p === "~") return os.homedir();
  return p;
}

/**
 * pi-studio's own extension install directory. It ships bundled host tooling —
 * notably the llm-wiki Python CLI under `dist/node_modules/@gigamori/pi-llm-wiki/` — that
 * the wiki commands invoke by ABSOLUTE path via bash (`uv run --script
 * "<install>/dist/node_modules/@gigamori/pi-llm-wiki/bin/llmwiki" ...`). That path is
 * outside every workspace folder, so with shellReview on the deterministic path
 * check would hard-block it (observed in E2E: "outside allowed roots"). Running
 * the host's own bundled tooling is legitimate infrastructure — analogous to the
 * auto-allowed agent dir — so the install dir is added to the allowlist. Resolved
 * robustly: prefer the host's install dir (platform().env.extensionPath, the VS Code
 * extension record in the extension); fall back to this module's dir
 * (`<install>/dist` for the bundled extension.cjs → parent = install root).
 */
export function bundledToolingRoots(): string[] {
  const roots: string[] = [];
  try {
    roots.push(platform().env.extensionPath);
  } catch {
    // The host knows no install dir yet (no extension record, no activation context).
  }
  try {
    if (typeof __dirname === "string" && __dirname) roots.push(path.dirname(__dirname));
  } catch {
    // No CJS __dirname (unbundled/ESM edge) — the extension record above covers it.
  }
  return roots;
}

export function buildAllowedRoots(): string[] {
  const roots: string[] = [];

  // 1. Workspace folders
  for (const folder of platform().workspace.folders()) {
    roots.push(folder.fsPath);
  }

  // 2. Agent dir (automatic)
  roots.push(getAgentDir());

  // 3. pi-studio's own install dir (bundled host tooling, e.g. the llm-wiki CLI)
  roots.push(...bundledToolingRoots());

  // 4. User-specified additional paths.
  roots.push(...configuredAllowedPaths());

  // Normalize to absolute paths
  return roots.map((r) => path.resolve(r));
}

/**
 * `pi.workspaceSandbox.allowedPaths` as roots. On win32 an entry written in Git Bash / WSL /
 * Cygwin form (`/c/work`) names the directory the file tools open for that path (`C:\work`), so
 * it is converted before `~` expansion, in the same order as resolveConfiguredShellPath. The roots
 * are one array: the file tools, both shell reviews and the roots shown to the model all read it,
 * so the conversion happens here and nowhere else.
 */
function configuredAllowedPaths(): string[] {
  const config = platform().config.getConfiguration("pi");
  return (config.get<string[]>("workspaceSandbox.allowedPaths") ?? []).map((p) =>
    expandPath(process.platform === "win32" ? normalizeWindowsShellPath(p) : p),
  );
}

/** The parts of a shared session's read roots that come from the session itself. */
export interface SharedSessionRoots {
  /** The session's own scratch directory. */
  scratchDir?: string;
  /** Ancestor and descendant scratch directories (read only). */
  readableScratch?: readonly string[];
  /** The directories of the skills loaded in the session. */
  skillDirs?: readonly string[];
  /** Child and grandchild session files (one file each, read only). */
  childSessionFiles?: readonly string[];
}

/**
 * The read roots of a shared session, in place of `buildAllowedRoots`: the workspace folders, the
 * bundled tooling, the owner's `allowedPaths` minus the closed directories, the loaded skills'
 * directories, the session's own, ancestor and descendant scratch directories, the writable
 * places, and its child and grandchild session files. The agent directory is not a root, and is
 * subtracted from `allowedPaths` like a closed directory. Skill directories that overlap a closed
 * directory or contain the agent directory are left out. `withheld` lists the `allowedPaths`
 * entries a closed directory or the agent directory overlaps.
 */
export function buildSharedReadRoots(
  policy: SharedHostPolicy,
  session: SharedSessionRoots = {},
): { roots: string[]; withheld: SharedWithheldPath[] } {
  const closed = policy.closedDirectories ?? [];
  const agentDir = getAgentDir();
  const roots: string[] = platform()
    .workspace.folders()
    .map((folder) => folder.fsPath);
  roots.push(...bundledToolingRoots());
  const { kept, withheld } = subtractClosedDirectories(configuredAllowedPaths(), [
    ...closed,
    agentDir,
  ]);
  roots.push(...kept);
  for (const dir of session.skillDirs ?? []) {
    const contained = path.relative(path.resolve(dir), path.resolve(agentDir));
    const containsAgentDir =
      contained === "" || (!contained.startsWith("..") && !path.isAbsolute(contained));
    if (containsAgentDir || closed.some((c) => sharedPathsOverlap(dir, c))) continue;
    roots.push(dir);
  }
  if (session.scratchDir) roots.push(session.scratchDir);
  roots.push(...(session.readableScratch ?? []));
  roots.push(...(policy.writablePlaces ?? []));
  roots.push(...(session.childSessionFiles ?? []));
  const seen = new Set<string>();
  const unique = roots
    .map((r) => path.resolve(r))
    .filter((r) => {
      const key = normalizeCaseForPlatform(r);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return { roots: unique, withheld };
}

/** The host places of `sharedAccessRoots` that do not depend on the session. */
export function sharedReadLayout(
  policy: SharedHostPolicy,
): Pick<SharedAccessLayout, "scratchRoot" | "closedDirectories" | "workspaceFolders"> {
  return {
    scratchRoot: policy.scratchRoot,
    closedDirectories: policy.closedDirectories,
    workspaceFolders: [
      ...(policy.workspaceFolders ?? []),
      ...platform()
        .workspace.folders()
        .map((folder) => folder.fsPath),
    ],
  };
}

/** The owner's `allowedPaths` entries a shared host withholds, for the owner's warning. */
export function sharedWithheldAllowedPaths(policy: SharedHostPolicy): SharedWithheldPath[] {
  return subtractClosedDirectories(configuredAllowedPaths(), [
    ...(policy.closedDirectories ?? []),
    getAgentDir(),
  ]).withheld;
}

/**
 * The places a shared session's shell words are checked against: the closed directories, the
 * agent directory, the scratch root and each workspace folder's `.pi/mcp.json`.
 */
export function sharedClosedPlaces(policy: SharedHostPolicy): string[] {
  const places = [
    ...(policy.closedDirectories ?? []),
    getAgentDir(),
    policy.scratchRoot ?? path.join(policy.dataDir, "scratch"),
    ...(sharedReadLayout(policy).workspaceFolders ?? []).map((folder) =>
      path.join(path.resolve(folder), ".pi", "mcp.json"),
    ),
  ];
  const seen = new Set<string>();
  return places.filter((place) => {
    const key = normalizeCaseForPlatform(path.resolve(place));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeCaseForPlatform(p: string): string {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

export function isPathAllowed(
  filePath: string,
  cwd: string,
  allowedRoots: string[],
  options: ToolPathOptions = {},
): boolean {
  // Expand `~` / `file://` exactly as the real tools do (review H1) before resolving to absolute
  // (no symlink resolution — D2: symlink escape is tolerated). A leading `@` is part of the
  // name, as for the tools.
  const expanded = expandToolPath(filePath, options);
  const resolved = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(cwd, expanded);
  const normalized = normalizeCaseForPlatform(resolved);
  return allowedRoots.some((root) => {
    const normalizedRoot = normalizeCaseForPlatform(path.resolve(root));
    // A filesystem/drive root (e.g. `C:\`, or POSIX `/`) already carries a
    // trailing separator from path.resolve, so `normalizedRoot + path.sep` would
    // be a doubled separator that no child path starts with — rejecting the
    // entire subtree. Strip a trailing separator before matching (D-n).
    const base = normalizedRoot.endsWith(path.sep) ? normalizedRoot.slice(0, -1) : normalizedRoot;
    return (
      normalized === base ||
      normalized === base + path.sep ||
      normalized.startsWith(base + path.sep)
    );
  });
}

/**
 * The path check handed to the shell review for a `bash` tool_call. A shell opens the path
 * exactly as written (no `@` strip, no Unicode-space conversion), so the path is judged once,
 * as written.
 */
export function isBashPathAllowed(filePath: string, cwd: string, allowedRoots: string[]): boolean {
  return isPathAllowed(filePath, cwd, allowedRoots);
}

/**
 * The path check handed to the shell review for a `powershell` tool_call: `isBashPathAllowed`
 * without the shell drive conversion. PowerShell does not read `/c/x` as drive C:. It
 * resolves it from the root of the current drive (`C:\c\x`, measured with Windows
 * PowerShell 5.1), so converting it would allow a command that opens a path outside the
 * roots. Same principle as the MSYS layer, which is never applied to PowerShell either. Like
 * a bash command it opens a path exactly as written, so the path is judged once, as written.
 */
export function isPowerShellPathAllowed(
  filePath: string,
  cwd: string,
  allowedRoots: string[],
): boolean {
  return isPathAllowed(filePath, cwd, allowedRoots, { shellDriveForms: false });
}

/**
 * Multi-root: resolve a file-tool `path` argument to an absolute path (design §276-277, D2).
 * - already absolute → returned (resolved) as-is
 * - relative whose first segment is a known root name → join(rootPath, rest)
 * - relative with an unknown leading segment → null (caller rejects)
 */
export function resolveMultiRootPath(p: string, rootMap: Map<string, string>): string | null {
  if (path.isAbsolute(p)) return path.resolve(p);
  const segments = p.split(/[/\\]+/).filter((s) => s.length > 0);
  const head = segments[0];
  if (!head) return null;
  const root = rootMap.get(head);
  if (!root) return null;
  return path.join(root, ...segments.slice(1));
}

/**
 * Multi-root resolution of a file-tool `path` argument to an absolute path, with the
 * primary cwd as the ambient default (ambient-restore). Used by the tool_call hook for
 * relative inputs:
 * - first segment is a known root name → joined under that root (cross-root addressing)
 * - any other relative path → resolved against the primary cwd (ctx.cwd)
 * The returned abspath is the spelling file tool `toolName` opens or creates (`resolveToolPath`:
 * a `write` path as written, the others the first spelling that names an entry), placed in the
 * primary or the named root. A tool given an absolute path varies its whole spelling, the names
 * of the root and its ancestors included, so the call site decides the path again on this
 * absolute path (`fileToolTargetPath`) and judges and writes that one. `~` / `file://` are
 * expanded as the real tools do. The call site still bounds the result to the allowed roots (a
 * "../" escape from the primary is rejected there).
 */
export function resolveMultiRootInput(
  p: string,
  rootMap: Map<string, string>,
  cwd: string,
  toolName = "write",
): string {
  if (path.isAbsolute(p)) return path.resolve(p);
  const segments = p.split(/[/\\]+/).filter((s) => s.length > 0);
  const root = segments[0] ? rootMap.get(segments[0]) : undefined;
  if (root) {
    const rest = segments.slice(1).join(path.sep);
    return rest.length === 0
      ? path.join(root)
      : resolveToolPath(toolName, `.${path.sep}${rest}`, root);
  }
  return resolveToolPath(toolName, p, cwd);
}

// ----------------------------------------------------------------------------
// Outbound path rewriting for grep/find (multi only — D4=A)
// ----------------------------------------------------------------------------

/**
 * Mirror grep/find's search-root resolution: the first spelling of `searchDir || "."` that
 * names an entry (`resolveReadPath`: `~` / `file://` and (win32) the shell drive forms
 * expanded, the Unicode-space and other variants tried), the path as written when none does.
 * The rewritten output paths must be relative to the dir the tool actually searched.
 */
export function resolveSearchDir(input: { path?: string }, cwd: string): string {
  return resolveReadPath(input.path && input.path.length > 0 ? input.path : ".", cwd);
}

export const POSIX = (p: string): string => p.replace(/\\/g, "/");

/**
 * Rewrite grep success output (`<rel>:<n>: <text>` match / `<rel>-<n>- <text>` context)
 * so the leading relative path becomes absolute, relative to the (already-absolute) searchDir.
 * Lines without the `:<n>:`/`-<n>-` shape (e.g. "No matches found", `[notices]`) pass through.
 */
export function abspathGrepOutput(
  text: string,
  searchDir: string,
  searchDirIsFile = false,
): string {
  return text
    .split("\n")
    .map((line) => {
      const m = line.match(/^(.*?)([:-])(\d+)\2 (.*)$/);
      if (!m) return line;
      const rel = m[1]!;
      const sep = m[2]!;
      const num = m[3]!;
      const content = m[4]!;
      if (path.isAbsolute(rel)) return line;
      const abs = POSIX(searchDirIsFile ? searchDir : path.join(searchDir, rel));
      return `${abs}${sep}${num}${sep} ${content}`;
    })
    .join("\n");
}

/**
 * Rewrite find success output (one relative POSIX path per line, optional trailing slash)
 * so each path becomes absolute, relative to the (already-absolute) searchDir.
 * The "No files found …" message and `[notices]` lines pass through.
 */
export function abspathFindOutput(text: string, searchDir: string): string {
  if (text.startsWith("No files found")) return text;
  const lines = text.split("\n");
  const lastBlank = lines.lastIndexOf(""); // notice separator (none → -1)
  return lines
    .map((line, i) => {
      if (!line) return line; // blank line itself passes through
      if (lastBlank !== -1 && i > lastBlank) return line; // after the last blank = notice
      if (path.isAbsolute(line)) return line;
      const trailing = line.endsWith("/") ? "/" : "";
      const rel = trailing ? line.slice(0, -1) : line;
      return POSIX(path.join(searchDir, rel)) + trailing;
    })
    .join("\n");
}

// The one classifier behind both shell-guard's enforcement and the env-preamble's shell line;
// it lives in env-facts so the skill scripts, which cannot load this file, share it.
export { classifyShell } from "../env-facts/shell.ts";

/**
 * Resolve the `pi.shellPath` setting the same way `bash.ts` does (via
 * `createLocalBashOperations({ shellPath })` → `getShellConfig(shellPath)`),
 * so `deriveShellFacts` and the shell-guard look at the SAME shell the
 * bash tool actually spawns. `pi-mono`'s `normalizePath` (which
 * settings-manager.ts's `getShellPath()` uses) is not exported from the
 * package entry (see the parity comment in tool-path.ts), so `~`
 * expansion here reuses this module's own `expandPath` — same expansion
 * rules (`~`, `~\`), applied to the one string that matters (shellPath is
 * never `@`-prefixed or a `file://` URL in practice). On win32 the shell
 * drive conversion (`normalizeWindowsShellPath` in tool-path.ts) runs first, as in
 * `normalizePath`: a child session gets no `getEffectiveShellPath`, so an
 * unconverted `/c/...` value would reach `getShellConfig`, fail its existence
 * check, and leave shell-guard unregistered there.
 */
export function resolveConfiguredShellPath(config: PlatformConfiguration): string | undefined {
  const raw = config.get<string>("shellPath");
  if (!raw) return undefined;
  return expandPath(process.platform === "win32" ? normalizeWindowsShellPath(raw) : raw);
}

/**
 * The shell the bash tool resolves to, for the MSYS mount-table fetch (fail-open): null off win32
 * and when `getShellConfig()` throws because no bash exists. Called once from the extension
 * factory (review F4), since `getShellConfig()` can fall back to a synchronous `where` lookup.
 * The shell description shown to the model lives in env-preamble.ts.
 */
function deriveShellFacts(configuredShellPath: string | undefined): { shellPath: string } | null {
  if (process.platform !== "win32") return null;
  try {
    return { shellPath: getShellConfig(configuredShellPath).shell };
  } catch {
    return null;
  }
}

/** Model-visible list of the roots `isPathAllowed` actually enforces (U-6, review F6 — single source). */
function formatAllowedRootsForPrompt(roots: string[]): string {
  return roots.map((r) => `  ${POSIX(r)}`).join("\n");
}

const SANDBOX_FILE_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls"]);

// ----------------------------------------------------------------------------
// Access rules for the file tools
// ----------------------------------------------------------------------------

/** The file tools that change a file; the other sandbox file tools only read. */
const WRITING_FILE_TOOLS = new Set(["write", "edit"]);

/** The access a sandbox file tool needs on its path: `write` and `edit` write, the rest read. */
export function requiredFileToolAccess(toolName: string): RequiredAccess {
  return WRITING_FILE_TOOLS.has(toolName) ? "write" : "read";
}

/**
 * The absolute path file tool `toolName` opens or creates for `filePath` (`resolveToolPath`):
 * `write` creates the path as written; `read`, `edit`, `ls`, `grep` and `find` open the first
 * spelling that names an entry, the path as written when none does. `~` / `file://` and the
 * shell drive forms are expanded as the real tools do. No symlink resolution: the access rules
 * judge the path as the tool opens it.
 */
export function fileToolTargetPath(toolName: string, filePath: string, cwd: string): string {
  return resolveToolPath(toolName, filePath, cwd);
}

function describeUnknownError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The access rules' verdict on one file-tool call: `undefined` when the path's level allows the
 * access the tool needs, else a block whose reason names the rule that hit and the scratch
 * directory. A failure to resolve the level blocks the call.
 */
export function fileToolAccessVerdict(
  toolName: string,
  target: string,
  roots: readonly CompiledAccessRoot[],
  io: WorktreeFsIo = defaultWorktreeFsIo,
): { block: true; reason: string } | undefined {
  const need = requiredFileToolAccess(toolName);
  let decision: AccessDecision;
  try {
    decision = resolveAccess(target, roots, io);
  } catch (error) {
    return {
      block: true,
      reason: `[access rules] ${toolName} on "${POSIX(target)}" was blocked: the access rules could not be checked (${describeUnknownError(error)}).`,
    };
  }
  if (accessAllows(decision.access, need)) return undefined;
  const level = decision.access === "none" ? "no-access" : "read-only";
  return {
    block: true,
    reason:
      `[access rules] ${toolName} needs ${need} access to "${POSIX(target)}", which is ${level}: ` +
      `${describeAccessSource(decision, roots)}. ${describeScratch(decision, roots)}`,
  };
}

/**
 * A `WorktreeFsIo` that answers each read once: within one grep/find result many lines share the
 * ancestors the worktree lookup walks.
 */
function memoizedFsIo(io: WorktreeFsIo): WorktreeFsIo {
  const cache = new Map<string, { ok: true; value: unknown } | { ok: false; error: unknown }>();
  const memo =
    <T>(kind: string, read: (p: string) => T) =>
    (p: string): T => {
      const key = `${kind}\0${p}`;
      let hit = cache.get(key);
      if (!hit) {
        try {
          hit = { ok: true, value: read(p) };
        } catch (error) {
          hit = { ok: false, error };
        }
        cache.set(key, hit);
      }
      if (!hit.ok) throw hit.error;
      return hit.value as T;
    };
  return {
    realpath: memo("realpath", (p) => io.realpath(p)),
    stat: memo("stat", (p) => io.stat(p)),
    readFile: memo("readFile", (p) => io.readFile(p)),
    readdir: memo("readdir", (p) => io.readdir(p)),
  };
}

/**
 * Every way a grep output line can split into `<path>` and the rest: the text before each
 * `:<n>: ` (match) or `-<n>- ` (context). A file name or the matched text can itself hold that
 * shape, so the true path is one of these, not always the first.
 */
export function grepLinePathCandidates(line: string): string[] {
  const candidates: string[] = [];
  const shape = /([:-])(\d+)\1 /g;
  for (let m = shape.exec(line); m !== null; m = shape.exec(line)) {
    if (m.index > 0) candidates.push(line.slice(0, m.index));
    shape.lastIndex = m.index + 1;
  }
  return candidates;
}

export interface AccessFilterResult {
  text: string;
  dropped: number;
}

const NO_GREP_MATCHES = "No matches found";
const NO_FIND_FILES = "No files found matching pattern";

/**
 * Drop the lines of a grep success output (searched directory `searchDir`) whose file is
 * no-access. A line is dropped when any of its path candidates is no-access, so an odd file name
 * cannot carry a line past the check. The notice block after the first blank line is kept. When
 * every line is dropped the output becomes grep's own "No matches found", notices kept.
 */
export function dropNoAccessGrepLines(
  text: string,
  searchDir: string,
  isNoAccess: (absolutePath: string) => boolean,
): AccessFilterResult {
  const lines = text.split("\n");
  const blank = lines.indexOf("");
  const body = blank === -1 ? lines : lines.slice(0, blank);
  const tail = blank === -1 ? [] : lines.slice(blank);
  let dropped = 0;
  const kept = body.filter((line) => {
    const hit = grepLinePathCandidates(line).some((candidate) =>
      isNoAccess(path.isAbsolute(candidate) ? candidate : path.join(searchDir, candidate)),
    );
    if (hit) dropped += 1;
    return !hit;
  });
  if (dropped === 0) return { text, dropped };
  return { text: [...(kept.length > 0 ? kept : [NO_GREP_MATCHES]), ...tail].join("\n"), dropped };
}

/**
 * Drop the entries of a find success output (searched directory `searchDir`, one relative path
 * per line, directories with a trailing `/`) that are no-access. The lines after the last blank
 * line are notices and stay, as in `abspathFindOutput`. When every entry is dropped the output
 * becomes find's own "No files found matching pattern", notices kept.
 */
export function dropNoAccessFindLines(
  text: string,
  searchDir: string,
  isNoAccess: (absolutePath: string) => boolean,
): AccessFilterResult {
  if (text.startsWith("No files found")) return { text, dropped: 0 };
  const lines = text.split("\n");
  const lastBlank = lines.lastIndexOf("");
  const body = lastBlank === -1 ? lines : lines.slice(0, lastBlank);
  const tail = lastBlank === -1 ? [] : lines.slice(lastBlank);
  let dropped = 0;
  const kept = body.filter((line) => {
    if (!line) return true;
    const entry = line.endsWith("/") ? line.slice(0, -1) : line;
    const hit = isNoAccess(path.isAbsolute(entry) ? entry : path.join(searchDir, entry));
    if (hit) dropped += 1;
    return !hit;
  });
  if (dropped === 0) return { text, dropped };
  return {
    text: [...(kept.some((line) => line !== "") ? kept : [NO_FIND_FILES]), ...tail].join("\n"),
    dropped,
  };
}

/** The note appended to a grep/find result whose no-access lines were dropped. */
export function accessFilterNote(toolName: "grep" | "find", dropped: number): string {
  const unit =
    toolName === "grep" ? (dropped === 1 ? "line" : "lines") : dropped === 1 ? "entry" : "entries";
  return `[Access rules: ${dropped} ${unit} under no-access paths removed]`;
}

/** A rule's path as the model sees it: the root as given joined with the rule path, `/`-separated. */
function rulePathForDisplay(root: CompiledAccessRoot, rulePath: string): string {
  return POSIX(path.join(root.root, ...rulePath.split("/")));
}

/**
 * The "access rules" section of the system prompt, or `undefined` when no root has rules in effect
 * (the prompt then stays as it is without access rules). Paths are absolute, spelled from the
 * roots as given with `/` (the paths as written, as the rules judge them). It lists the no-access
 * and read-only paths, the write rules inside them, and the scratch directories, which the model
 * is told to write its work and temporary files under. For a root that is read-only as a whole it
 * says that git commands changing that checkout's work tree, index or HEAD are stopped, and where
 * to run them instead.
 */
export function formatAccessRulesForPrompt(
  roots: readonly CompiledAccessRoot[],
): string | undefined {
  const ruled = roots.filter((root) => root.file !== undefined);
  if (ruled.length === 0) return undefined;
  const noAccess: string[] = [];
  const readOnly: string[] = [];
  const writable: string[] = [];
  const scratches: string[] = [];
  const gitLines: string[] = [];
  for (const root of ruled) {
    const levels = new Map<string, { access: AccessLevel; rulePath: string }>();
    for (const entry of root.entries) {
      if (entry.kind !== "rule") continue;
      const seen = levels.get(entry.path);
      levels.set(entry.path, {
        access: seen ? strictestAccess(seen.access, entry.access) : entry.access,
        rulePath: seen?.rulePath ?? entry.rulePath,
      });
    }
    const restricted = [...levels].filter(([, level]) => level.access !== "write");
    for (const [entryPath, level] of levels) {
      const shown = rulePathForDisplay(root, level.rulePath);
      if (level.access === "none") noAccess.push(shown);
      else if (level.access === "read") readOnly.push(shown);
      else if (
        restricted.some(
          ([restrictedPath]) =>
            restrictedPath !== entryPath && isPathWithin(entryPath, restrictedPath),
        )
      ) {
        writable.push(shown);
      }
    }
    const scratch = scratchForDisplay(root);
    if (scratch !== undefined) scratches.push(scratch);
    if (rootAccessLevel(root) === "read") {
      const instead =
        scratch === undefined
          ? ""
          : `, and so are they in the scratch directory itself, which lies inside this checkout. ` +
            `Run such git work in a git worktree under the scratch directory (${scratch}). ` +
            `Writes that are not git commands may use \`cd ${scratch} && …\`.`;
      gitLines.push(
        `${POSIX(root.root)} is read-only as a whole: git commands that change this checkout's ` +
          `work tree, index or HEAD (add, commit, checkout, switch, reset, stash, merge, rebase, ` +
          `pull) are stopped there${scratch === undefined ? "." : ""}${instead}`,
      );
    }
  }
  const list = (heading: string, paths: readonly string[]): string[] =>
    paths.length === 0 ? [] : [heading, ...paths.map((p) => `  ${p}`)];
  return [
    `[Workspace Sandbox — access rules] The user has set access rules on paths in the workspace. ` +
      `Follow them with every tool, shell commands included. The longest rule that covers a path ` +
      `decides; a path no rule covers stays writable.`,
    ...list("No access — do not read, list, search or write anything under:", noAccess),
    ...list(
      "Read-only — read, list and search only; do not create, change or delete anything under:",
      readOnly,
    ),
    ...list("Writable inside those (a longer rule wins):", writable),
    ...list("Scratch directory — put work files and temporary files here:", scratches),
    "Each workspace root's .pi/access-rules.yaml is read-only: only the user changes it.",
    ...gitLines,
  ].join("\n");
}

// ----------------------------------------------------------------------------
// Extension factory
// ----------------------------------------------------------------------------

export interface WorkspaceSandboxOptions {
  /**
   * The shellPath the bash tool will ACTUALLY resolve with (pi's
   * `SettingsManager.getShellPath()`). Injected for the same reason as
   * shell-guard's identically-named option — the VS Code setting is only
   * written INTO the SettingsManager, so a value already stored in the global
   * `~/.pi/agent/settings.json` keeps driving bash even when the VS Code
   * setting reads empty, and the MSYS mount-table fetch would then ask a different
   * shell than the one that runs (measured 2026-08-07). Omitted → falls back
   * to the VS Code setting, preserving prior behaviour.
   */
  getEffectiveShellPath?: () => string | undefined;
  /**
   * Where sessions bound to a worktree are registered. shell-review reads the tool's working place
   * from it by session id. Omitted → every command is reviewed against `ctx.cwd`.
   */
  worktreeBindings?: WorktreeBindingRegistry;
  /**
   * Reads the access rules in effect for every workspace root at each call (the host's
   * `AccessRulesService.effectiveRoots`); keep the function, not a result. The file tools are
   * judged by them in `tool_call`, Shell Review judges bash and powershell commands by them,
   * grep/find results lose their no-access lines in `tool_result`, and `before_agent_start` adds
   * an access rules section to the system prompt when some root has rules. Omitted → no access
   * rules.
   */
  accessRules?: AccessRulesReader;
  sharedHost?: SharedHostPolicy;
  /**
   * Git Checkpoint bridge for shellReview. Given to the main session only; omitted in a child
   * session or when the host supplies none, in which case review behaves as without Checkpoint.
   */
  checkpoint?: CheckpointBridge;
}

/**
 * A shared session's read policy: what its file tools judge a path by when the policy is built. A
 * `read` is allowed when the path is inside `readRoots` (`isPathAllowed`, relative paths from
 * `cwd`), `accessRoots` give it read access (`resolveAccess`), and, when a link takes it elsewhere,
 * where it really lies passes both again (`sharedLinkedReadProblem` with `readRoots` and
 * `accessRoots`).
 */
export interface SharedSessionReadPolicy {
  readonly sessionId: string;
  /** The session's working directory, which a file tool resolves a relative path from. */
  readonly cwd: string;
  /** The session's own scratch directory. */
  readonly scratch: string;
  /** Where the session may write (`sharedWriteAllowed`): its own scratch first, then the writable places. */
  readonly writePlaces: readonly string[];
  /** The read roots (`buildSharedReadRoots`). */
  readonly readRoots: readonly string[];
  /** The owner's access rules, then the host's own (`sharedAccessRoots`). */
  readonly accessRoots: readonly CompiledAccessRoot[];
  /** How many of `accessRoots`, from the start, are the owner's; the rest are the host's. */
  readonly ownerRootCount: number;
}

type SharedReadPolicyBuilder = (
  cwd: string,
  entries: readonly unknown[],
) => SharedSessionReadPolicy;

/** Per session id, the builder of the shared Workspace Sandbox that last started for that session. */
const sharedReadPolicyBuilders = new Map<string, SharedReadPolicyBuilder>();

/**
 * The read policy of shared session `sessionId` as its file tools would judge a path now: built by
 * the Workspace Sandbox of a shared host that last started for that session in this process, with
 * the skill directories its last prompt loaded. `cwd` and `entries` are the session's working
 * directory and all its entries (`SessionManager.getEntries()`), which the file tools read from
 * their context. Undefined when no such sandbox has started for the session or it has shut down.
 */
export function sharedSessionReadPolicy(session: {
  readonly sessionId: string;
  readonly cwd: string;
  readonly entries: readonly unknown[];
}): SharedSessionReadPolicy | undefined {
  return sharedReadPolicyBuilders.get(session.sessionId)?.(session.cwd, session.entries);
}

export function createWorkspaceSandboxExtension(
  options: WorkspaceSandboxOptions = {},
): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    workspaceSandboxBody(pi, options);
  };
}

/** Back-compat bare factory (VS Code config only) — keeps existing call sites/tests working. */
export const workspaceSandboxExtension: ExtensionFactory = createWorkspaceSandboxExtension();

function workspaceSandboxBody(pi: ExtensionAPI, options: WorkspaceSandboxOptions): void {
  const config = platform().config.getConfiguration("pi");
  const mode = detectMode();
  const rootMap = buildRootNameMap();
  const allowedRoots = buildAllowedRoots();
  // S1 (2026-08-07, bashreview-exempt-bundled-tooling.md): factory-scoped
  // like every other snapshot here (review F4) — resolved once per session,
  // not per bash command. Passed to reviewShellCommand SEPARATELY from
  // allowedRoots (see that function's doc comment for why the two must not
  // be conflated).
  const bundledRoots = bundledToolingRoots();
  const shared = options.sharedHost;
  const shellReviewEnabled =
    shared !== undefined || (config.get<boolean>("workspaceSandbox.shellReview") ?? false);
  const prefixes = shellReviewEnabled ? trackShellCommandPrefix(pi) : undefined;
  // Factory-scoped like every other snapshot here (review F4) — see deriveShellFacts.
  const shellFacts = deriveShellFacts(
    options.getEffectiveShellPath
      ? options.getEffectiveShellPath()
      : resolveConfiguredShellPath(config),
  );
  // MSYS mount-table fetch (layer 2, R-M1 + implementation review M1): started
  // on the FIRST bash tool_call that reaches the review and memoized for the
  // rest of the session — so it still spawns at most once (never per command,
  // the F4 concern), but never at factory time. Eager was wrong on two counts:
  // `shellFacts.shellPath` can come from `pi.shellPath`, which VS Code resolves
  // through WORKSPACE settings, so a repo could get its binary started merely
  // by opening a session; and shell-guard (registered before this extension)
  // blocks every bash call on a non-MSYS shell, where the result is never used.
  // shellFacts is null on non-win32 (deriveShellFacts's own platform guard),
  // so this stays undefined there; no separate platform check needed.
  let mountInfoPromise: Promise<MsysMountInfo | null> | undefined;
  const getMountInfoPromise = (): Promise<MsysMountInfo | null> | undefined => {
    if (!shellReviewEnabled || !shellFacts) return undefined;
    mountInfoPromise ??= fetchMsysMountInfo(shellFacts.shellPath);
    return mountInfoPromise;
  };
  // The parser itself is initialized once per process (bash-prepass.ts); when it is
  // unavailable, the console warning is given once per session and the user notice once per
  // process. The judge still reviews every command; only the parser-based checks are off.
  let prepassUnavailableWarned = false;
  const runPrepass = async (input: string, ctx: ExtensionContext): Promise<PrepassResult> => {
    const result = await runBashPrepass(input);
    if (result.status === "unavailable") {
      if (!prepassUnavailableWarned) {
        prepassUnavailableWarned = true;
        console.warn(
          "[shell-review] command parser unavailable (%s) — %s",
          bashPrepassInitFailure() ?? "unknown error",
          shared ? "blocking bash in the shared host" : "reviewing with the model only",
        );
      }
      const notice = shared ? undefined : claimPrepassUnavailableNotice();
      if (notice) {
        if (ctx.hasUI) ctx.ui.notify(notice, "warning");
        else platform().ui.notify("warning", notice);
      }
    }
    return result;
  };

  // The access rules are read at each call (the reader returns what the host holds now), never
  // copied for the session. No reader, or no roots, leaves the file tools as without rules.
  const ownerRoots = (): readonly CompiledAccessRoot[] => options.accessRules?.() ?? [];
  // A shared session's places, worked out again at each call from its own records: the lineage
  // (ancestor and descendant scratch, child session files) grows as children run, and the skill
  // directories are those the last prompt loaded.
  const skillDirsBySession = new Map<string, readonly string[]>();
  interface SharedView {
    scratch: string;
    writePlaces: string[];
    readRoots: string[];
    accessRoots: readonly CompiledAccessRoot[];
    ownerRootCount: number;
  }
  const sharedViewOf = (ctx: ExtensionContext): SharedView | undefined => {
    if (!shared) return undefined;
    const sessionId = ctx.sessionManager.getSessionId();
    let entries: readonly unknown[] = [];
    try {
      entries = ctx.sessionManager.getEntries?.() ?? [];
    } catch {
      // No entries to follow: the session reads only its own scratch.
    }
    return sharedViewFor(shared, sessionId, entries);
  };
  const sharedViewFor = (
    host: SharedHostPolicy,
    sessionId: string,
    entries: readonly unknown[],
  ): SharedView => {
    const scratch = host.scratchDir(sessionId);
    // A fork reads the scratch of the sessions it was forked from (their fork records).
    const lineage = sharedSessionLineage(host, entries, sharedForkParents(host, entries));
    const readableScratch = [...lineage.ancestors, ...lineage.descendants]
      .map((id) => sharedScratchPath(host, id))
      .filter((dir): dir is string => dir !== undefined);
    const { roots } = buildSharedReadRoots(host, {
      scratchDir: scratch,
      readableScratch,
      skillDirs: skillDirsBySession.get(sessionId),
      childSessionFiles: lineage.childSessionFiles,
    });
    const owner = ownerRoots();
    return {
      scratch,
      writePlaces: sharedWritePlaces(host, sessionId),
      readRoots: roots,
      ownerRootCount: owner.length,
      accessRoots: sharedAccessRoots(owner, {
        ...sharedReadLayout(host),
        agentDir: getAgentDir(),
        dataDir: host.dataDir,
        scratchDir: scratch,
        readableScratch,
        readableFiles: lineage.childSessionFiles,
        skillDirs: skillDirsBySession.get(sessionId),
        writablePlaces: host.writablePlaces,
      }),
    };
  };
  // The read policy the host reads from outside (sharedSessionReadPolicy): built by the same
  // sharedViewFor the file tools use, from this sandbox's skill directories. Published when the
  // session starts and at each prompt; the builder holds no context of the session.
  const publishedBuilders = new Map<string, SharedReadPolicyBuilder>();
  const publishReadPolicy = (ctx: ExtensionContext): void => {
    if (!shared) return;
    const sessionId = ctx.sessionManager.getSessionId();
    let builder = publishedBuilders.get(sessionId);
    if (!builder) {
      builder = (cwd, entries) => {
        const view = sharedViewFor(shared, sessionId, entries);
        return {
          sessionId,
          cwd,
          scratch: view.scratch,
          writePlaces: view.writePlaces,
          readRoots: view.readRoots,
          accessRoots: view.accessRoots,
          ownerRootCount: view.ownerRootCount,
        };
      };
      publishedBuilders.set(sessionId, builder);
    }
    sharedReadPolicyBuilders.set(sessionId, builder);
  };
  const withdrawReadPolicy = (ctx: ExtensionContext): void => {
    const sessionId = ctx.sessionManager.getSessionId();
    const builder = publishedBuilders.get(sessionId);
    if (builder && sharedReadPolicyBuilders.get(sessionId) === builder) {
      sharedReadPolicyBuilders.delete(sessionId);
    }
    publishedBuilders.delete(sessionId);
  };
  if (shared) {
    pi.on("session_start", async (_event, ctx) => {
      publishReadPolicy(ctx);
    });
    pi.on("session_shutdown", async (_event, ctx) => {
      withdrawReadPolicy(ctx);
    });
  }
  const accessRoots = (view?: SharedView): readonly CompiledAccessRoot[] =>
    view ? view.accessRoots : ownerRoots();
  const readRoots = (view?: SharedView): string[] => (view ? view.readRoots : allowedRoots);
  const fileToolAccess = (toolName: string, target: string, view?: SharedView) => {
    if (
      view &&
      requiredFileToolAccess(toolName) === "write" &&
      !sharedWriteAllowed(view.writePlaces, target)
    ) {
      return {
        block: true as const,
        reason: `Shared host: writes must stay inside ${view.writePlaces.map(POSIX).join(", ")}.`,
      };
    }
    const roots = accessRoots(view);
    if (roots.length === 0) return undefined;
    const verdict = fileToolAccessVerdict(toolName, target, roots);
    if (verdict || !view || requiredFileToolAccess(toolName) !== "read") return verdict;
    const linked = sharedLinkedReadProblem(target, view.readRoots, roots, defaultWorktreeFsIo);
    return linked === undefined
      ? undefined
      : { block: true as const, reason: `Shared host: read access refused: ${linked}.` };
  };

  pi.on("tool_call", async (event, ctx) => {
    if (shared && event.toolName === "powershell") {
      return { block: true, reason: "PowerShell is not available in shared mode." };
    }
    // The provider's `confirm` setting prompts for fetch, but not for search. Shared policy
    // requires confirmation for both, and the visitor cannot grant it.
    if (shared && event.toolName === WEB_SEARCH_TOOL_NAME) {
      console.warn(
        "[shared-host] refused dialog %s",
        JSON.stringify({
          sessionId: ctx.sessionManager.getSessionId(),
          origin: WEB_SEARCH_TOOL_NAME,
          title: "Claude WebSearch",
        }),
      );
      return {
        block: true,
        reason: "Claude WebSearch requires owner confirmation in shared mode.",
      };
    }
    // File tools: deterministic path check (+ multi-root abspath rewrite), then the access rules.
    // The path judged is the one after worktree-binding's redirection (an earlier handler) and the
    // multi-root rewrite below.
    if (SANDBOX_FILE_TOOLS.has(event.toolName)) {
      const input = event.input as { path?: string };
      let filePath = input.path;
      // Omitted = CWD (= primary root): no allowlist check; the access rules judge the cwd, which
      // the tool then reads (grep, find, ls; read/write/edit cannot omit the path).
      const view = sharedViewOf(ctx);
      if (!filePath) {
        if (view && !isPathAllowed(ctx.cwd, ctx.cwd, readRoots(view))) {
          return {
            block: true,
            reason: "The current directory is outside the shared host's read roots.",
          };
        }
        return fileToolAccess(event.toolName, ctx.cwd, view);
      }

      // The path judged is the one the tool opens (read, edit, ls, grep, find: the first spelling
      // that names an entry) or creates (write: as written), decided once here.
      let target: string;
      if (mode === "multi" && !path.isAbsolute(filePath)) {
        // Relative path: known leading root → that root; otherwise ambient-resolved
        // against the primary cwd (ctx.cwd). isPathAllowed below still bounds the result.
        const resolved = resolveMultiRootInput(filePath, rootMap, ctx.cwd, event.toolName);
        // The tool given the absolute `resolved` varies the whole spelling (the root's and its
        // ancestors' names too), so the path it opens is decided once more here, on the absolute path.
        target = fileToolTargetPath(event.toolName, resolved, ctx.cwd);
        input.path = target; // mutate in place (types.ts:725-729) — later handlers see the abspath
        filePath = resolved;
      } else {
        target = fileToolTargetPath(event.toolName, filePath, ctx.cwd);
      }

      if (!isPathAllowed(target, ctx.cwd, readRoots(view))) {
        return {
          block: true,
          // Forward-slash display only — enforcement above already used the native
          // `filePath`; this is purely the model-visible retry hint (env preamble §S6).
          reason: `Path "${POSIX(filePath)}" is outside allowed workspace roots. To permit it, add the path to the "pi.workspaceSandbox.allowedPaths" setting.`,
        };
      }
      return fileToolAccess(event.toolName, target, view);
    }

    // Shell tools: LLM-based path review.
    //
    // powershell added 2026-09-02 (powershell-tool-guard-coverage.md §2.2).
    // pi v0.84.4 ships a `powershell` built-in whose input schema is the same
    // shared `{ command, timeout? }` bash uses, and a child session that
    // declares no `tools:` inherits the WHOLE registry — so this branch was
    // the only workspace-boundary layer a powershell command could reach, and
    // it did not run. This lands together with permission-gate.ts's matching
    // widening: the two are exclusive tiers of one concern (index.ts's
    // buildFactory), so widening only this one would leave users who run
    // `permissionGate.enabled` with `workspaceSandbox.shellReview` off
    // uncovered (§4).
    //
    // §3.2: the MSYS mount info is passed for bash ONLY. PowerShell paths are
    // already in Windows form; feeding them through the MSYS dialect layer
    // would rewrite the very string isPathAllowed is about to judge. For the
    // same reason a powershell command gets a path check without the shell
    // drive conversion (isPowerShellPathAllowed). Both shell checks judge the
    // path once, as written, as the shell opens it (no `@` strip, no Unicode-space
    // conversion); the file-tool hook above judges the path the tool opens. The stage-1 loop and the bundled-tooling exemption both
    // use the check passed here.
    //
    // For bash the review gets the string the bash tool runs: the command with
    // `shellCommandPrefix` put in front of it (powershell has no prefix). A path
    // in the prefix outside the allowed roots is therefore blocked by stage 1,
    // and the bundled-tooling exemption, which requires the string to start
    // with the bundled `uv run --script "<path>"` form, does not apply to a
    // prefixed command.
    //
    // A session bound to a worktree has worktree-binding's line (`cd -- '<B>' || exit 1`) in
    // front of the command by the time it gets here. That line starts with `cd -- `, so judging
    // the bundled-tooling exemption on the reviewed string would never match; the exemption is
    // judged on the string without that line (what a session with no binding is judged on,
    // with `shellCommandPrefix` in front when there is one), and reviewShellCommand runs it in B.
    //
    // The bash pre-pass parses that same string (the command without the worktree line, with
    // the prefix in front): the worktree line is host-generated, and in a no-folder session
    // its `cd -- '<B>'` would otherwise become a path candidate outside the roots. It is
    // passed for bash only; tree-sitter-bash parses PowerShell text as valid bash.
    const shellDialect: ShellDialect | undefined =
      event.toolName === "bash"
        ? "bash"
        : event.toolName === "powershell"
          ? "powershell"
          : undefined;
    if (shellReviewEnabled && shellDialect) {
      const command = (event.input as { command?: string }).command;
      if (!command) return undefined;
      const reviewed =
        shellDialect === "bash"
          ? withShellCommandPrefix(command, prefixes?.prefixFor(ctx))
          : command;
      let worktree: ShellReviewWorkplace | undefined;
      const readout = shared ? undefined : options.worktreeBindings;
      if (readout) {
        const state = readout.lookup(ctx.sessionManager.getSessionId());
        worktree = {
          readout,
          exemptionCommand:
            shellDialect === "bash" && state?.kind === "bound"
              ? withShellCommandPrefix(
                  stripShellPreamble(command, "bash", state.root),
                  prefixes?.prefixFor(ctx),
                )
              : undefined,
        };
      }
      const view = sharedViewOf(ctx);
      return reviewShellCommand({
        command: reviewed,
        rawCommand: command,
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        allowedRoots: readRoots(view),
        bundledRoots,
        mode,
        ctx,
        isPathAllowed: shellDialect === "powershell" ? isPowerShellPathAllowed : isBashPathAllowed,
        dialect: shellDialect,
        mountInfoPromise: shellDialect === "bash" ? getMountInfoPromise() : undefined,
        worktree,
        accessRoots: accessRoots(view),
        sharedHost: view
          ? {
              scratchDir: view.scratch,
              writablePlaces: view.writePlaces.slice(1),
              closedPlaces: shared ? sharedClosedPlaces(shared) : [getAgentDir()],
              viewProgressPath: path.join(
                platform().env.extensionPath,
                "dist",
                "taskflow",
                "vendor",
                "taskflow",
                "scripts",
                "view_progress.py",
              ),
            }
          : undefined,
        checkpoint: shellDialect === "bash" ? options.checkpoint : undefined,
        prepass:
          shellDialect === "bash"
            ? {
                input: worktree?.exemptionCommand ?? reviewed,
                run: (input) => runPrepass(input, ctx),
              }
            : undefined,
      });
    }

    return undefined;
  });

  // Outbound grep/find success output, in this order:
  // 1. Access rules: the lines whose file is no-access are dropped and counted. Each line's path
  //    is judged as written (searched directory + the relative path the tool printed), like a
  //    file-tool path, so a line reached through a junction is judged by that path. A search of
  //    one file needs no filter: tool_call already judged that file. Runs only when some root has
  //    rules; without rules nothing can be no-access.
  // 2. Multi only (D4=A): the paths become absolute, so grep→read round-trips work: the model
  //    can feed an emitted path straight back into a file tool (searchDir-relative output would
  //    otherwise be rejected by the multi addressing rule). read/write/edit echo their
  //    (already-abspath) input, so they need no rewrite. Error paths are won't-fix (already
  //    abspath; D4).
  // 3. The count of dropped lines is appended as a note.
  pi.on("tool_result", async (event, ctx) => {
    if (event.isError) return undefined;
    if (event.toolName !== "grep" && event.toolName !== "find") return undefined;
    const toolName = event.toolName;
    const roots = accessRoots(sharedViewOf(ctx));
    const filtering = roots.some((root) => root.file !== undefined);
    if (mode !== "multi" && !filtering) return undefined;
    const searchDir = resolveSearchDir(event.input as { path?: string }, ctx.cwd);
    let searchDirIsFile = false;
    try {
      searchDirIsFile = statSync(searchDir).isFile();
    } catch {
      // Not found / stat failed — treat as a directory (prior behavior).
    }
    const io = memoizedFsIo(defaultWorktreeFsIo);
    const isNoAccess = (absolutePath: string): boolean => {
      try {
        return resolveAccess(absolutePath, roots, io).access === "none";
      } catch {
        return true;
      }
    };
    let dropped = 0;
    let lastText = -1;
    const content = event.content.map((c, index) => {
      if (c.type !== "text") return c;
      lastText = index;
      let text = c.text;
      if (filtering && !searchDirIsFile) {
        const filtered =
          toolName === "grep"
            ? dropNoAccessGrepLines(text, searchDir, isNoAccess)
            : dropNoAccessFindLines(text, searchDir, isNoAccess);
        text = filtered.text;
        dropped += filtered.dropped;
      }
      if (mode === "multi") {
        text =
          toolName === "grep"
            ? abspathGrepOutput(text, searchDir, searchDirIsFile)
            : abspathFindOutput(text, searchDir);
      }
      return { ...c, text };
    });
    if (dropped === 0 && mode !== "multi") return undefined;
    if (dropped > 0 && lastText !== -1) {
      const last = content[lastText] as { type: "text"; text: string };
      content[lastText] = {
        ...last,
        text: `${last.text}\n\n${accessFilterNote(toolName, dropped)}`,
      };
    }
    return { content };
  });

  // User input mentions → abspath (multi only — design P3, "Conservative" scope).
  // Rewrites `@root/...` and bare `root/...` only when the leading segment is a
  // known root. An explicit `@<unknown>/...` mention triggers a confirm; a bare
  // `word/...` with an unknown leading segment is treated as prose and left as-is.
  // The quoted forms `"root/a b.md"` (what the chat's `@` completion inserts for a path with
  // whitespace) and `@"root/a b.md"` follow the same rule and keep their quotes around the absolute
  // path. A quoted `"unknown/..."` without `@` is prose, like a bare one, and asks nothing.
  // The unquoted forms with and without `@` are kept for the paths other commands write.
  pi.on("input", async (event, ctx) => {
    if (mode !== "multi" || rootMap.size === 0) return undefined;

    const unknownMentions = new Set<string>();
    const mentionRe =
      /(^|\s)(?:(@?)"([A-Za-z0-9._-]+)([/\\][^"\n]+)"|(@?)([A-Za-z0-9._-]+)((?:[/\\][^\s]+)+))/g;
    const rewritten = event.text.replace(
      mentionRe,
      (match, lead, quotedAt, quotedHead, quotedRest, at, head, rest) => {
        if (quotedHead !== undefined) {
          const quotedRoot = rootMap.get(quotedHead);
          if (quotedRoot) {
            return `${lead}"${POSIX(path.join(quotedRoot, quotedRest.replace(/^[/\\]+/, "")))}"`;
          }
          if (quotedAt) unknownMentions.add(quotedHead); // explicit @"unknown/...": ask
          return match;
        }
        const root = rootMap.get(head);
        if (root) {
          const abs = POSIX(path.join(root, rest.replace(/^[/\\]+/, "")));
          return `${lead}${abs}`;
        }
        if (at) unknownMentions.add(head); // explicit @unknown → ask
        return match; // bare unknown → leave untouched (prose)
      },
    );

    if (unknownMentions.size > 0 && ctx.hasUI) {
      const known = [...rootMap.keys()].join(", ");
      const ok = await ctx.ui.confirm(
        "Unknown workspace root",
        `Mention(s) for unknown root(s): ${[...unknownMentions].join(", ")}. Known roots: ${known}. Send the message unchanged?`,
      );
      if (!ok) return { action: "handled" }; // drop input; user re-types
    }

    if (rewritten !== event.text) {
      return { action: "transform", text: rewritten, images: event.images };
    }
    return undefined;
  });

  // Every branch below ends with the access rules section when some root has rules in effect (read
  // at each prompt, like the rules the tools are judged by); with no rules the text is unchanged.
  pi.on("before_agent_start", async (event, ctx) => {
    const accessSection = formatAccessRulesForPrompt(ownerRoots());
    if (shared) {
      skillDirsBySession.set(
        ctx.sessionManager.getSessionId(),
        (event.systemPromptOptions?.skills ?? []).map((skill) => skill.baseDir),
      );
      publishReadPolicy(ctx);
    }
    const view = sharedViewOf(ctx);
    if (view) {
      const others = view.writePlaces.slice(1);
      const writable =
        others.length === 0
          ? `Write only within this session's scratch directory: ${POSIX(view.scratch)}. `
          : `Write only within this session's scratch directory: ${POSIX(view.scratch)}, and these writable paths: ${others.map(POSIX).join(", ")}. `;
      return {
        systemPrompt:
          `${event.systemPrompt}\n[Shared host] ${writable}` +
          `Outside them, allowed paths are read-only. Git and PowerShell commands are unavailable. ` +
          `Files the user sends are saved in ${POSIX(sharedUploadsDir(view.scratch))}/. ` +
          `Files created or changed in the scratch directory, the writable paths or the workspace ` +
          `are shown to the user as download links after each run, so give them names the user ` +
          `will recognize and write output files to the scratch directory.\n` +
          `Read roots:\n${formatAllowedRootsForPrompt(readRoots(view))}` +
          (accessSection === undefined ? "" : `\n${accessSection}`),
      };
    }
    const withAccessRules = (text: string): string =>
      accessSection === undefined ? text : `${text}\n${accessSection}`;
    if (mode === "multi") {
      // Keep pi-mono's `Current working directory: <primary>` line (system-prompt.ts:73,165 —
      // cwd = session._cwd = the picked primary root) as the ambient cwd, and document the
      // OTHER roots so the model can address them explicitly. Relative paths resolve against
      // the primary cwd (enforced deterministically in the tool_call hook above); cross-root
      // access needs an absolute path or a "<root>/..." prefix.
      const rootLines = [...rootMap.entries()]
        .map(([name, p]) => `  ${name} → ${POSIX(p)}`)
        .join("\n");
      // U-6 / review F6: fold the FULL enforced set (agent dir, bundled tooling,
      // user-configured paths) into the SAME list rather than a second one — a
      // root already shown by name above is not repeated as a bare path.
      const namedRootPaths = new Set(
        [...rootMap.values()].map((p) => normalizeCaseForPlatform(path.resolve(p))),
      );
      const extraRoots = allowedRoots.filter(
        (r) => !namedRootPaths.has(normalizeCaseForPlatform(path.resolve(r))),
      );
      const extraLines =
        extraRoots.length > 0 ? `\n${formatAllowedRootsForPrompt(extraRoots)}` : "";
      return {
        systemPrompt: withAccessRules(
          event.systemPrompt +
            `\n[Workspace Sandbox — multi-root] This session spans multiple workspace roots. ` +
            `The Current working directory shown above is the primary root; relative paths in ` +
            `file tools (read, write, edit, grep, find, ls) resolve against it.\n` +
            `To access a DIFFERENT root, use an absolute path under that root, or a path whose ` +
            `first segment is a root name (e.g. "<root>/sub/file.ts"). Available roots:\n${rootLines}${extraLines}\n` +
            `For the bash tool, use absolute paths only — bare root names are not resolvable by the shell.`,
        ),
      };
    }

    if (mode === "no-folder") {
      const rootLines = formatAllowedRootsForPrompt(allowedRoots);
      return {
        systemPrompt: withAccessRules(
          event.systemPrompt +
            `\n[Workspace Sandbox] No workspace folder is open. File and bash operations are restricted ` +
            `to the agent config directory and explicitly allowed paths:\n${rootLines}`,
        ),
      };
    }

    // single (default): cwd line kept; bash-only soft constraint. With access rules, the file tools
    // are used normally apart from them (the section follows).
    const rootLines = formatAllowedRootsForPrompt(allowedRoots);
    const fileToolsUse =
      accessSection === undefined
        ? `use them normally without self-restricting. `
        : `use them normally without self-restricting, apart from the access rules below. `;
    return {
      systemPrompt: withAccessRules(
        event.systemPrompt +
          `\n[Workspace Sandbox — bash only] When using the bash tool, avoid absolute paths ` +
          `and parent directory references (../). Keep bash commands within ` +
          `the current working directory tree. ` +
          `Exception: absolute paths that the host or an extension explicitly provides in context ` +
          `as tool locations (e.g. an injected tool/bin directory) are host-provided tooling and ` +
          `may be executed with bash. ` +
          `This restriction applies to bash only. File tools (read, write, edit, grep, find, ls) ` +
          `have automatic path enforcement — ${fileToolsUse}` +
          `Allowed roots (file tools):\n${rootLines}`,
      ),
    };
  });
}
