import * as fs from "node:fs";
import * as path from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { escapeXmlAttr, mapToMainCheckout } from "./rules-directory.ts";
import { shellCommandDirectories } from "./nested-agents-md-command.ts";
import { trackShellCommandPrefix, withShellCommandPrefix } from "./shell-command-prefix.ts";
import { resolveToolPath } from "./tool-path.ts";
import {
  comparablePath,
  defaultWorktreeFsIo,
  isPathWithin,
  isSamePath,
  type BindingState,
  type WorktreeFsIo,
} from "./worktree-binding-core.ts";
import {
  createWorkTreeListCache,
  guardFileToolPath,
  type ShellDialect,
  type WorkTreeListCache,
} from "./worktree-binding-guard.ts";
import type { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";

// `local:nested-agents-md` (project-notes/specs/nested-agents-md-lazy-load.md): tells the model
// about the AGENTS.md (or CLAUDE.md, …) of directories below the session cwd when its work reaches
// them. A read notifies; an edit, write, bash or powershell call is blocked while one of them is
// unread. Nothing is kept in memory but the notices not yet in the session: what was read and what
// was blocked are derived from the session projection at every judgment.

export const NESTED_AGENTS_MD_CUSTOM_TYPE = "nested-agents-md";

/** The names pi looks for in each directory, in its order (resource-loader `loadContextFileFromDir`). */
export const CONTEXT_FILE_NAMES = [
  "AGENTS.override.md",
  "AGENTS.md",
  "AGENTS.MD",
  "CLAUDE.md",
  "CLAUDE.MD",
] as const;

/** The first line of every block reason. Records are read back by it, so it must not change. */
export const BLOCK_REASON_FIRST_LINE =
  "nested-agents-md: not run. Instructions that apply to this call have not been read:";

const BLOCK_REASON_LAST_LINE =
  "Read each with the read tool. Make this call again only in a later response, after you have seen their contents.";

type BoundState = Extract<BindingState, { kind: "bound" }>;

/** A path as the model is shown it: absolute, with `/` separators (`C:/…` on Windows). */
export function displayPath(absolute: string): string {
  return absolute.replace(/\\/g, "/");
}

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The context file of `dir`: the first of `CONTEXT_FILE_NAMES` that is a file there. */
export function findContextFile(
  dir: string,
  exists: (file: string) => boolean = isFile,
): string | undefined {
  for (const name of CONTEXT_FILE_NAMES) {
    const file = path.join(dir, name);
    if (exists(file)) return file;
  }
  return undefined;
}

function isStrictlyBelow(dir: string, cwd: string): boolean {
  return isPathWithin(dir, cwd) && !isSamePath(dir, cwd);
}

/** The main checkout of B's repository, when B is a linked worktree whose main checkout exists. */
function mainCheckoutRoot(binding: { root: string; commonDir: string }): string | undefined {
  if (path.basename(binding.commonDir).toLowerCase() !== ".git") return undefined;
  const mainRoot = path.dirname(binding.commonDir);
  return isSamePath(mainRoot, binding.root) ? undefined : mainRoot;
}

/**
 * The context files that apply to work in `lookDir`: one per directory from `lookDir` up to, not
 * including, `cwd`, deepest first, absolute. Empty unless `lookDir` is strictly below `cwd`.
 * `lookDir` need not exist. For a session bound to a worktree B, a `lookDir` inside B is judged at
 * the same place in the main checkout, and the directories inside the main checkout are searched
 * at their place in B (B's files are returned).
 */
export function resolveCandidates(args: {
  lookDir: string;
  cwd: string;
  binding?: { root: string; commonDir: string };
  exists?: (file: string) => boolean;
}): string[] {
  const { cwd, binding, exists } = args;
  const lookDir = path.resolve(args.lookDir);
  const mapped = binding ? mapToMainCheckout(lookDir, binding) : lookDir;
  const mainRoot = binding && mapped !== lookDir ? mainCheckoutRoot(binding) : undefined;
  const found: string[] = [];
  let dir = mapped;
  while (isStrictlyBelow(dir, cwd)) {
    const searched =
      mainRoot !== undefined && binding && isPathWithin(dir, mainRoot)
        ? path.join(binding.root, path.relative(mainRoot, dir))
        : dir;
    const file = findContextFile(searched, exists);
    if (file !== undefined) found.push(file);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return found;
}

// ---------------------------------------------------------------------------------------------
// Notice and reason
// ---------------------------------------------------------------------------------------------

export function buildNotice(targetPath: string, files: readonly string[]): string {
  return [
    `<nested-agents-md trigger="read" path="${escapeXmlAttr(displayPath(targetPath))}">`,
    "Instructions for this directory are not loaded:",
    ...files.map((file) => `- ${displayPath(file)}`),
    "Read them with the read tool before you edit files or run commands there.",
    "</nested-agents-md>",
  ].join("\n");
}

export function buildBlockReason(files: readonly string[]): string {
  return [
    BLOCK_REASON_FIRST_LINE,
    ...files.map((file) => `- ${displayPath(file)}`),
    BLOCK_REASON_LAST_LINE,
  ].join("\n");
}

/**
 * The files a block reason names: the `- ` lines right after `BLOCK_REASON_FIRST_LINE`. A line is
 * taken only when a line break follows it, so the last line of a cut text (the `error` of a nested
 * call is cut at 500 characters) is not taken. Empty for any other text.
 */
export function parseBlockReason(text: string): string[] {
  const lines = text.split("\n");
  if (lines[0]?.replace(/\r$/, "") !== BLOCK_REASON_FIRST_LINE) return [];
  const files: string[] = [];
  for (let k = 1; k < lines.length - 1; k++) {
    const line = lines[k]!.replace(/\r$/, "");
    if (!line.startsWith("- ")) break;
    files.push(line.slice(2));
  }
  return files;
}

// ---------------------------------------------------------------------------------------------
// Records in the session
// ---------------------------------------------------------------------------------------------

/**
 * Resolves the `path` of a call of file tool `toolName` (`read` when omitted) the way the tool
 * opened it.
 */
export type ToolPathResolver = (rawPath: unknown, toolName?: string) => string | undefined;

/**
 * A file-tool `path` resolved as the tool opens it. Unbound: `resolveToolPath` against `cwd`
 * (`write` as written, `read` and `edit` the first spelling that names an entry).
 * Bound to B: the rules `guardFileToolPath` applies (a relative path is under B's root, an absolute
 * path into another worktree of the repository is the same place in B). Session entries keep the
 * path the model wrote, before the binding rewrote it, so this runs again at every judgment.
 */
export function createToolPathResolver(args: {
  cwd: string;
  state: BindingState | undefined;
  io?: WorktreeFsIo;
  cache: WorkTreeListCache;
}): ToolPathResolver {
  const { cwd, state, cache } = args;
  const io = args.io ?? defaultWorktreeFsIo;
  return (rawPath, toolName = "read") => {
    if (typeof rawPath !== "string" || rawPath === "") return undefined;
    const plain = resolveToolPath(toolName, rawPath, cwd);
    if (state?.kind !== "bound") return plain;
    const verdict = guardFileToolPath({
      toolName,
      rawPath,
      state,
      cwd,
      io,
      cache,
      audience: "main",
    });
    return verdict.action === "rewrite" ? resolveToolPath(toolName, verdict.path, cwd) : plain;
  };
}

interface ProjectedEntryLike {
  sourceEntry: { type: string; customType?: string; details?: unknown };
  messages: readonly unknown[];
}

interface ToolCallLike {
  type: "toolCall";
  id: string;
  name: string;
  arguments?: Record<string, unknown>;
}

interface ToolResultLike {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  isError: boolean;
  content?: readonly { type: string; text?: string }[];
  nestedCalls?: { calls?: readonly { status?: string; error?: string }[] };
}

function toolCallsOf(message: unknown): ToolCallLike[] {
  const m = message as { role?: unknown; content?: unknown };
  if (m?.role !== "assistant" || !Array.isArray(m.content)) return [];
  return (m.content as unknown[]).filter(
    (block): block is ToolCallLike =>
      (block as { type?: unknown })?.type === "toolCall" &&
      typeof (block as { id?: unknown }).id === "string",
  );
}

function asToolResult(message: unknown): ToolResultLike | undefined {
  const m = message as { role?: unknown };
  return m?.role === "toolResult" ? (message as ToolResultLike) : undefined;
}

function textOf(result: ToolResultLike): string {
  return (result.content ?? [])
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text!)
    .join("\n");
}

/** The call ids that identify R: the call itself, or the outer calls of a nested call. */
function responseCallIds(toolCallId: string, parentToolCallId: string | undefined): Set<string> {
  if (parentToolCallId === undefined) return new Set([toolCallId]);
  const ids = new Set<string>();
  let id = parentToolCallId;
  ids.add(id);
  while (id.includes("/")) {
    id = id.slice(0, id.lastIndexOf("/"));
    ids.add(id);
  }
  return ids;
}

/** What the session says about the context files, as seen from the current response R. */
export interface SessionRecords {
  /** Comparable paths of files read by a successful read tool result before R. */
  read: Set<string>;
  /** Comparable paths of the files read calls in R name. */
  readInResponse: Set<string>;
  /** Comparable paths named by a block of this extension before R (nested calls included). */
  blocked: Set<string>;
  /** Comparable paths of files a notice of this extension that is still visible names. */
  noticed: Set<string>;
}

/**
 * Read the records out of the session projection. R is the assistant entry that holds the call
 * (for a nested call, the outer call); when none is found, the last assistant entry.
 */
export function readSessionRecords(args: {
  entries: readonly ProjectedEntryLike[];
  toolCallId: string;
  parentToolCallId?: string;
  resolve: ToolPathResolver;
}): SessionRecords {
  const { entries, resolve } = args;
  const ids = responseCallIds(args.toolCallId, args.parentToolCallId);
  let responseIndex = -1;
  let lastAssistant = -1;
  for (let k = entries.length - 1; k >= 0; k--) {
    const calls = entries[k]!.messages.flatMap(toolCallsOf);
    const isAssistant = entries[k]!.messages.some(
      (m) => (m as { role?: unknown })?.role === "assistant",
    );
    if (isAssistant && lastAssistant < 0) lastAssistant = k;
    if (calls.some((call) => ids.has(call.id))) {
      responseIndex = k;
      break;
    }
  }
  if (responseIndex < 0) responseIndex = lastAssistant < 0 ? entries.length : lastAssistant;

  const records: SessionRecords = {
    read: new Set(),
    readInResponse: new Set(),
    blocked: new Set(),
    noticed: new Set(),
  };
  const key = (raw: unknown): string | undefined => {
    const resolved = resolve(raw, "read");
    return resolved === undefined ? undefined : comparablePath(resolved);
  };
  const callsBefore = new Map<string, ToolCallLike>();
  for (let k = 0; k < entries.length; k++) {
    const entry = entries[k]!;
    if (
      entry.sourceEntry.type === "custom_message" &&
      entry.sourceEntry.customType === NESTED_AGENTS_MD_CUSTOM_TYPE &&
      entry.messages.length > 0
    ) {
      const files = (entry.sourceEntry.details as { files?: unknown } | null | undefined)?.files;
      if (Array.isArray(files)) {
        for (const file of files)
          if (typeof file === "string") records.noticed.add(comparablePath(file));
      }
    }
    if (k === responseIndex) {
      for (const message of entry.messages) {
        for (const call of toolCallsOf(message)) {
          if (call.name !== "read") continue;
          const readKey = key(call.arguments?.path);
          if (readKey !== undefined) records.readInResponse.add(readKey);
        }
      }
    }
    if (k >= responseIndex) continue;
    for (const message of entry.messages) {
      for (const call of toolCallsOf(message)) callsBefore.set(call.id, call);
      const result = asToolResult(message);
      if (!result) continue;
      if (result.isError) {
        for (const file of parseBlockReason(textOf(result)))
          records.blocked.add(comparablePath(file));
      } else if (result.toolName === "read") {
        const readKey = key(callsBefore.get(result.toolCallId)?.arguments?.path);
        if (readKey !== undefined) records.read.add(readKey);
      }
      for (const nested of result.nestedCalls?.calls ?? []) {
        if (nested.status !== "error" || typeof nested.error !== "string") continue;
        for (const file of parseBlockReason(nested.error))
          records.blocked.add(comparablePath(file));
      }
    }
  }
  return records;
}

// ---------------------------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------------------------

export interface NestedAgentsMdOptions {
  /**
   * Where sessions bound to a worktree are registered. Omitted → every session is judged unbound.
   */
  worktreeBindings?: Pick<WorktreeBindingRegistry, "lookup">;
  /** File existence check, replaceable in tests. */
  exists?: (file: string) => boolean;
}

const BLOCKING_FILE_TOOLS: ReadonlySet<string> = new Set(["edit", "write"]);

function dialectOf(toolName: string): ShellDialect | undefined {
  return toolName === "bash" ? "bash" : toolName === "powershell" ? "powershell" : undefined;
}

function uniqueByPath(files: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const file of files) {
    const key = comparablePath(file);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(file);
  }
  return out;
}

export function createNestedAgentsMdExtension(
  options: NestedAgentsMdOptions = {},
): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    const prefixes = trackShellCommandPrefix(pi);
    const listCache = createWorkTreeListCache();
    /** Notices sent in this turn, per session: not in the session until the turn ends. */
    const pending = new Map<string, Set<string>>();

    /** The binding-aware path resolver and the context files for `lookDirs`, deduplicated. */
    const prepare = (ctx: ExtensionContext) => {
      const state = options.worktreeBindings?.lookup(ctx.sessionManager.getSessionId());
      const binding: BoundState | undefined = state?.kind === "bound" ? state : undefined;
      const resolve = createToolPathResolver({ cwd: ctx.cwd, state, cache: listCache });
      const candidatesFor = (lookDirs: readonly string[]): string[] =>
        uniqueByPath(
          lookDirs.flatMap((lookDir) =>
            resolveCandidates({ lookDir, cwd: ctx.cwd, binding, exists: options.exists }),
          ),
        );
      return { resolve, candidatesFor };
    };

    const recordsFor = (
      ctx: ExtensionContext,
      call: { toolCallId: string; parentToolCallId?: string },
      resolve: ToolPathResolver,
    ): SessionRecords =>
      readSessionRecords({
        entries: ctx.sessionManager.buildSessionProjection().entries,
        toolCallId: call.toolCallId,
        parentToolCallId: call.parentToolCallId,
        resolve,
      });

    pi.on("turn_start", (_event, ctx) => {
      pending.delete(ctx.sessionManager.getSessionId());
    });

    pi.on("agent_end", (_event, ctx) => {
      pending.delete(ctx.sessionManager.getSessionId());
    });

    pi.on("tool_call", (event, ctx) => {
      try {
        const dialect = dialectOf(event.toolName);
        if (!dialect && !BLOCKING_FILE_TOOLS.has(event.toolName)) return undefined;
        const { resolve, candidatesFor } = prepare(ctx);
        let lookDirs: string[];
        if (dialect) {
          const command = (event.input as { command?: unknown }).command;
          if (typeof command !== "string" || command === "") return undefined;
          const judged =
            dialect === "bash" ? withShellCommandPrefix(command, prefixes.prefixFor(ctx)) : command;
          lookDirs = shellCommandDirectories(judged, dialect, ctx.cwd);
        } else {
          const target = resolve((event.input as { path?: unknown }).path, event.toolName);
          if (target === undefined) return undefined;
          lookDirs = [path.dirname(target)];
        }
        const candidates = candidatesFor(lookDirs);
        if (candidates.length === 0) return undefined;
        const seen = recordsFor(ctx, event, resolve);
        const unread = candidates.filter((file) => !seen.read.has(comparablePath(file)));
        const stop = unread.some((file) => {
          const key = comparablePath(file);
          return !seen.blocked.has(key) || seen.readInResponse.has(key);
        });
        return stop ? { block: true, reason: buildBlockReason(unread) } : undefined;
      } catch (e) {
        console.error("[nested-agents-md] tool_call handler failed:", e);
        return undefined;
      }
    });

    // Everything from the checks to the pending update is synchronous: parallel tool calls run
    // their handlers interleaved only at await points, so a sibling cannot slip in between.
    pi.on("tool_result", (event, ctx) => {
      try {
        if (event.toolName !== "read" || event.isError) return undefined;
        const { resolve, candidatesFor } = prepare(ctx);
        const target = resolve(event.input.path, "read");
        if (target === undefined) return undefined;
        const targetKey = comparablePath(target);
        const candidates = candidatesFor([path.dirname(target)]).filter(
          (file) => comparablePath(file) !== targetKey,
        );
        if (candidates.length === 0) return undefined;
        const sessionId = ctx.sessionManager.getSessionId();
        const sent = pending.get(sessionId);
        const notSent = candidates.filter((file) => !sent?.has(comparablePath(file)));
        if (notSent.length === 0) return undefined;
        const seen = recordsFor(ctx, event, resolve);
        const fresh = notSent.filter((file) => {
          const key = comparablePath(file);
          return (
            !seen.read.has(key) &&
            !seen.readInResponse.has(key) &&
            !seen.noticed.has(key) &&
            !seen.blocked.has(key)
          );
        });
        if (fresh.length === 0) return undefined;
        pi.sendMessage(
          {
            customType: NESTED_AGENTS_MD_CUSTOM_TYPE,
            content: buildNotice(target, fresh),
            display: false,
            details: {
              files: fresh.map(displayPath),
              path: displayPath(target),
              toolCallId: event.toolCallId,
            },
          },
          { triggerTurn: false },
        );
        const next = sent ?? new Set<string>();
        for (const file of fresh) next.add(comparablePath(file));
        pending.set(sessionId, next);
      } catch (e) {
        console.error("[nested-agents-md] tool_result handler failed:", e);
      }
      return undefined;
    });
  };
}
