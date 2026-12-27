/**
 * Git checkpoint manager (Phase 2 of the ChatPanelProvider split).
 *
 * Owns everything about git checkpoints — the in-memory working set
 * (`checkpoints`: every record of the workspace, whichever repo or work tree it
 * was made in), the per-session tool→checkpoint maps
 * (`toolCheckpointMaps`), and the workspaceState persistence key. All of this
 * was previously inlined in `ChatPanelProvider`.
 *
 * The manager reaches the host (WebView, active session, dialogs, workspace
 * state, tree refresh) exclusively through the injected `CheckpointHost`
 * (a superset of the Phase-0 `HostBridge`), never through a direct reference to
 * `ChatPanelProvider`. This keeps the extraction a behavior-preserving,
 * mechanical move plus DI.
 *
 * Bundled hardening (behavior-preserving, same review pass):
 *   - S4: every checkpoint git call that interpolated a ref/sha into a shell
 *     string (`execSync(`git … ${ref}`)`) is now `execFileSync("git", [...])`
 *     with an argument array, matching the `createCheckpoint`/`restoreCheckpoint`
 *     paths and making the known-issues H4 "unified to execFileSync" claim true.
 *   - S3: `validateCheckpoints` derives ref existence from a single
 *     `git for-each-ref` instead of one `git rev-parse` per checkpoint (with a
 *     per-ref fallback preserving the prior behavior when the batch listing is
 *     unavailable). The synchronous → async (`execFile`) conversion in S3 was
 *     deliberately NOT applied: it would break the single-threaded blocking
 *     atomicity the snapshot path relies on and ripple through synchronous call
 *     sites. See 04-execute.md.
 */

import { platform } from "./core/platform.ts";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { ListEntry, SurfaceId } from "./webview/protocol.ts";
import type { HostBridge } from "./host-bridge.ts";
import type { PostTarget } from "./chat-host.ts";
import type { SessionExtUiCache } from "./ui-routing.ts";
import {
  analyzeSkippedPaths,
  captureExpectedPaths,
  SkipWarningDeduper,
} from "./checkpoint-capture-guard.ts";
import { classifyRepoProbe, runRepoProbe, type RepoFacts } from "./checkpoint-repo-probe.ts";
import { buildRestoreNotice, type RestoreWarning } from "./checkpoint-restore-notice.ts";
import {
  buildRestoreQuestion,
  computeChangedPaths,
  type ChangedPaths,
} from "./checkpoint-restore-plan.ts";
import { MUTATING_TOOL_NAMES } from "./webview/mutating-tools.ts";
import { resolveReadPath } from "./extensions/tool-path.ts";
import * as nodePath from "node:path";
import * as nodeFsSync from "node:fs";
import { comparablePath, isSamePath } from "./extensions/worktree-binding-core.ts";
import type { RepoGitState } from "./extensions/git-state.ts";
import {
  describeAccessSource,
  resolveAccess,
  scratchForDisplay,
  type AccessLevel,
  type CompiledAccessRoot,
} from "./extensions/access-rules.ts";

/** Persisted git checkpoint record (workspace-scoped). */
export interface Checkpoint {
  id: string;
  ref: string;
  stashSha: string;
  label?: string;
  origin: "manual" | "auto";
  entryId: string;
  sessionId: string;
  /** Session display name at creation time. Optional (legacy records may lack this). */
  sessionName?: string;
  /**
   * True when this auto checkpoint was created as the "pre-restore" snapshot
   * before another restore operation. Used to (a) skip creating ANOTHER
   * pre-restore when this one is itself restored (preventing infinite recursion),
   * and (b) render the picker entry as "Undo restore" instead of plain Restore.
   */
  isPreRestore?: boolean;
  headSha: string;
  branchName: string;
  createdAt: number;
  /**
   * Work tree root (`git rev-parse --show-toplevel`) of the cwd at creation time. Names the
   * work tree the checkpoint was taken in; the per-work-tree limit counts records by it.
   * Optional: a legacy record lacks it and is given the repo root of the window's cwd on load.
   */
  repoRoot?: string;
  /**
   * Git common directory (`git rev-parse --path-format=absolute --git-common-dir`) of the cwd at
   * creation time, in git's spelling. `refs/pi-checkpoints/*` lives there, shared by every work
   * tree of the repo, so operations on refs alone address it with `--git-dir`. Optional: a record
   * made before this field existed gets it on load, and only while its `repoRoot` is still the
   * root of a work tree.
   */
  gitCommonDir?: string;
}

/**
 * Host surface the `CheckpointManager` uses. Extends the Phase-0 `HostBridge`
 * (postEvent / workspaceState / pushState / pushMessages / registry access) with
 * the additional host access the checkpoint logic needs (active session, cwd,
 * git-repo-root helper, dialogs, tree refresh, source-session routing). The
 * provider supplies this as the composition root, exactly as with `HostBridge`.
 */
/** One changed file of a checkpoint diff. The host's entries carry more; the manager reads only the path. */
export interface CheckpointDiffItem {
  readonly path: string;
}

/** A change as unified diff text. `truncated`: the host cut the text at its limit. */
export interface CheckpointTextDiff {
  readonly text: string;
  readonly truncated: boolean;
}

/** How a host reads the working tree for a diff (when a diff is against the working tree). */
export interface CheckpointWorkdirOptions {
  /**
   * Run none of the user's git filters (`filter.<driver>.clean` and `.process`) on the working
   * tree. A file with a filter attribute is then read as it is on disk, not as the filter would
   * store it, so a diff of it against a checkpoint is wrong; see `CheckpointDiffViewer.filteredPaths`.
   */
  readonly withoutFilters?: boolean;
}

/** The host's checkpoint diff view (VS Code: checkpoint-diff.ts, the diff and multi-diff editors). */
export interface CheckpointDiffViewer {
  /** The files changed from `from` to `to`, or to the working tree when `to` is undefined. */
  list(
    cwd: string,
    from: Checkpoint,
    to: Checkpoint | undefined,
    options?: CheckpointWorkdirOptions,
  ): CheckpointDiffItem[];
  openSingle(entry: CheckpointDiffItem, title: string): Promise<void>;
  openMulti(entries: CheckpointDiffItem[], title: string): Promise<void>;
  /**
   * The same change as unified diff text (of `paths` only, when given), for a face that cannot
   * open a diff editor: a browser page. Undefined: git could not produce it. A host with no such
   * face leaves the member out, and a page then gets what that host does for `openSingle`.
   */
  readText?(
    cwd: string,
    from: Checkpoint,
    to: Checkpoint | undefined,
    paths: readonly string[] | undefined,
  ): Promise<CheckpointTextDiff | undefined>;
  /**
   * The members of `paths` that have a git filter attribute (`.gitattributes`), or undefined when
   * that could not be found out. A checkpoint holds such a file as its filter stored it, so the
   * file on disk can be compared with it only after the filter has run. `readText` runs none, so a
   * page's diff against the working tree is asked of this first. A host that has `readText` has
   * this member too; without it, such a diff is not shown.
   */
  filteredPaths?(cwd: string, paths: readonly string[]): readonly string[] | undefined;
}

/**
 * Where git runs for a session's checkpoints (its tool working place): `dir` is the directory of
 * the work tree (the bound worktree B, or the window's cwd when the session is not bound);
 * `stopped` is a binding whose worktree cannot be used, where nothing is taken or restored.
 */
export type CheckpointWorkplace =
  | { kind: "dir"; cwd: string }
  | { kind: "stopped"; root: string | undefined };

/** The level the access rules give a checkpoint's working place, and what gave it. */
export interface CheckpointPlaceAccess {
  readonly access: AccessLevel;
  /** Names what decided the level (the rule that hit), for a notice. */
  readonly source: string;
  /** The scratch directories of the rules (the deciding root's first), `/`-separated. */
  readonly scratches: readonly string[];
}

/**
 * The level the rules in effect (`roots`) give the directory `dir`, judged as the file tools and
 * Shell Review judge a path (`resolveAccess`). With no rules it is write.
 */
export function checkpointPlaceAccess(
  dir: string,
  roots: readonly CompiledAccessRoot[],
): CheckpointPlaceAccess {
  const decision = resolveAccess(dir, roots);
  const deciding = "root" in decision.source ? decision.source.root : undefined;
  const ordered = [
    ...roots.filter((root) => root.root === deciding),
    ...roots.filter((root) => root.root !== deciding),
  ];
  return {
    access: decision.access,
    source: describeAccessSource(decision, roots),
    scratches: [
      ...new Set(ordered.map(scratchForDisplay).filter((s): s is string => s !== undefined)),
    ],
  };
}

export interface CheckpointHost extends HostBridge {
  /** Shows a checkpoint's diff; the manager never opens an editor itself. */
  readonly diffViewer: CheckpointDiffViewer;
  /** Primary session cwd / repo root, snapshotted at bootstrap. */
  readonly sessionCwd: string;
  /**
   * The working place of session `sessionId`. A host without it runs every session in
   * `sessionCwd`, as before sessions could be bound to a worktree.
   */
  sessionWorkplace?(sessionId: string): CheckpointWorkplace;
  /**
   * The level the access rules give the directory `dir` (a working place). Where it is not write,
   * no checkpoint is taken or restored. A host without it gives write to every place, as before
   * the access rules.
   */
  placeAccess?(dir: string): CheckpointPlaceAccess;
  /** Currently active (foreground) session, or undefined when none. */
  readonly activeSession: AgentSession | undefined;
  /** Active session's extension-UI cache (holds `gitBranch`). */
  readonly activeUiCache: SessionExtUiCache;
  /**
   * `HostBridge.pushState` / `pushMessages` with the destination and the painted session made
   * explicit. The no-argument form lands on the last-focused face and paints the active session,
   * which is another session's snapshot when that face shows a different one.
   */
  pushState(target?: PostTarget, sessionId?: string): void;
  pushMessages(target?: PostTarget, sessionId?: string): void;
  /** Rebuild the session tree DTO if the overlay is open (best-effort). */
  refreshTreeIfOpen(): void;
  /**
   * Show a confirm dialog in the WebView (null = cancelled).
   *
   * `signal`/`owner` mirror the trailing params of the real host method
   * (`ChatPanelProvider.confirmViaWebView`, U-A2 §2.3), which already
   * accepts both — this interface was the only piece not exposing them.
   * Checkpoint flows never abort, so `signal` is always `undefined` here.
   * All 6 call sites in this file pass `owner`: the three git setup dialogs of
   * `ensureGitRepo` (U-O6; the session the checkpoint is attributed to: the
   * one that ran the tool for an auto-checkpoint, the one the command came
   * from for a manual one) and the three dialogs of a restore / delete chosen
   * in the checkpoint menu (the list of changed paths a restore asks about,
   * the restore without a backup, the delete; the session the menu was opened
   * for). The value is undefined for a manual checkpoint whose command has no
   * origin.
   */
  confirmViaWebView(
    message: string,
    buttons: string[],
    signal?: AbortSignal,
    owner?: string,
  ): Promise<string | null>;
  /**
   * Show an input dialog in the WebView (null = cancelled). `owner` is the session whose face
   * shows it.
   */
  inputViaWebView(
    message: string,
    placeholder?: string,
    allowEmpty?: boolean,
    secret?: boolean,
    signal?: AbortSignal,
    owner?: string,
  ): Promise<string | null>;
  /**
   * Show an item_list picker in the WebView (null = dismissed). `signal`/`owner` mirror the
   * trailing params of the real host method; `owner` is the session whose face shows the picker.
   */
  selectViaWebView(
    pickerId: string,
    title: string,
    items: ListEntry[],
    signal?: AbortSignal,
    owner?: string,
  ): Promise<string | null>;
  /**
   * Session shown by the surface `origin` (the active session when `origin` is unknown). The
   * checkpoint menu classifies and addresses by this session, not by the global active one.
   */
  originSession(origin: SurfaceId): AgentSession | undefined;
  /** Whether the face `origin` is a browser page, which cannot open an editor. */
  isBrowserOrigin(origin: SurfaceId): boolean;
  /** Normalized git repo root of `cwd`, or undefined when not a repo. */
  getGitRepoRoot(cwd: string): string | undefined;
  /** Resolve a session file path by session id, or null. */
  getSessionPathById(sessionId: string): Promise<string | null>;
  /**
   * Open (or focus) the session that owns the given checkpoint id. `origin` is the
   * surface the menu was opened from: an editor surface follows to the opened session.
   */
  openSourceSession(checkpointId: string, origin: SurfaceId): Promise<void>;
}

const CHECKPOINT_STATE_KEY = "pi.gitCheckpoint.v2";
const CHECKPOINT_REF_PREFIX = "refs/pi-checkpoints/";
const CHECKPOINT_AUTO_DECLINED_KEY = "pi.gitCheckpoint.autoDeclined";

/** Bash command patterns considered destructive enough to take a snapshot before. */
const DESTRUCTIVE_BASH_PATTERNS: RegExp[] = [
  /\brm\s+/i,
  /\bmv\s+/i,
  /\bsudo\b/i,
  /\bchmod\b/i,
  /\bchown\b/i,
  /\bgit\s+(reset|checkout|clean|stash|restore|rebase|revert|cherry-pick|merge|pull|fetch|am)\b/i,
  /\b(npm|pnpm|yarn|bun)\s+(install\b|i\b|add\b|uninstall\b|remove\b|rm\b)/i,
  /\b(pip|uv|poetry)\s+(install|uninstall|sync|add|remove)/i,
  />\s*[^|&\s>]/, // truncating redirect
];

/**
 * PowerShell command patterns worth a snapshot before
 * (2026-09-02, powershell-tool-guard-coverage.md §2.4).
 *
 * A separate table rather than an extension of DESTRUCTIVE_BASH_PATTERNS:
 * the cmdlet spellings have no bash counterpart, and keeping the bash table
 * byte-identical means this change cannot alter when a bash command takes a
 * checkpoint.
 *
 * This site is recoverability, not a security boundary — its failure mode is
 * "no restore point", not "a dangerous command ran". Erring toward an extra
 * snapshot is therefore the cheap direction, which is why the verb list is
 * broader than permission-gate.ts's and does not require a `-Recurse`.
 *
 * The dialect-neutral rows of the bash table (git, npm/pnpm/yarn/bun,
 * pip/uv/poetry, the truncating redirect) apply verbatim to a PowerShell
 * command line, so isMutatingTool below runs BOTH tables for powershell
 * instead of restating them here.
 */
const DESTRUCTIVE_POWERSHELL_PATTERNS: RegExp[] = [
  /\b(Remove|Move|Rename|Clear)-Item\b/i,
  /\b(Set|Clear|Add)-Content\b/i,
  /\bOut-File\b/i,
  /\bNew-Item\b[^;\n]*-Force\b/i,
  /\b(ri|del|erase|rd|rmdir|mi|move|ren|rni|cpi|copy|sc|ac)\s+/i,
  /\bSet-ExecutionPolicy\b/i,
  /\b(Invoke-Expression|iex)\b/i,
  // -ec accepted alongside -enc/-EncodedCommand: PowerShell treats it as an
  // unambiguous abbreviation (permission-gate.ts review L-1, same change for
  // consistency between the two tables).
  /-(EncodedCommand|enc|ec)\b/i,
];

function normalizeRelativePath(cwd: string, p: string): string {
  // The tool has finished, so the file it worked on is the first spelling of `p` that names an
  // entry (`~`, `file://`, win32 shell drive paths, Unicode spaces as ASCII spaces, ...), else
  // the path as written: that is the path a changed-file entry belongs to.
  const rel = nodePath.relative(cwd, resolveReadPath(p, cwd));
  return rel.replace(/\\/g, "/").replace(/^\.\//, "");
}

function isMutatingTool(toolName: string | undefined, args: unknown): boolean {
  if (!toolName) return false;
  const lower = toolName.toLowerCase();
  if (MUTATING_TOOL_NAMES.has(lower)) return true;
  if (lower === "bash" || lower === "powershell") {
    const cmd = (args as { command?: unknown } | null | undefined)?.command;
    if (typeof cmd !== "string") return false;
    if (DESTRUCTIVE_BASH_PATTERNS.some((p) => p.test(cmd))) return true;
    // PowerShell table for the powershell tool only — the bash tool's
    // behavior is unchanged by this branch (§2.4).
    return lower === "powershell" && DESTRUCTIVE_POWERSHELL_PATTERNS.some((p) => p.test(cmd));
  }
  return false;
}

/**
 * Whether a bash command touches git's own state, which a checkpoint does not hold: a `.git`
 * path segment (the directory a snapshot lives in), or `git stash` (stashes exist only in the
 * object database). Heuristic for the bridge's "a snapshot would not protect this" test, not a
 * security boundary: it errs toward true (a glob that could name `.git`, `.git` in an option
 * value), which only withholds the Git Checkpoint fact.
 */
export function touchesGitInternals(command: string): boolean {
  if (/(?:^|[\s"'`=:(/\\])\.git(?=$|[\s"'`;|&)/\\*?[{])/i.test(command)) return true;
  return /\bgit\b(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+stash\b/i.test(command);
}

/** Why `CheckpointBridge.outlook` promises no snapshot. */
export type CheckpointOutlookNoneReason =
  | "disabled"
  | "not_mutating"
  | "git_internals"
  | "stopped"
  // The access rules do not let the working place be written (`CheckpointHost.placeAccess`).
  | "not_writable"
  | "not_repo"
  | "no_initial_commit"
  | "declined"
  | "snapshot_failed_this_turn"
  | "no_git_state"
  // The session is not in the registry: the auto-checkpoint handler cannot act for it either.
  | "no_session";

export type CheckpointOutlook =
  | { kind: "will_snapshot"; root: string }
  | { kind: "turn_snapshot_exists"; root: string; id: string; takenAt: number }
  | { kind: "none"; reason: CheckpointOutlookNoneReason };

export type CheckpointEnsureFailReason =
  | "disabled"
  | "not_mutating"
  | "git_internals"
  | "no_session"
  // The access rules do not let the working place be written (`CheckpointHost.placeAccess`).
  | "not_writable"
  // Taking it would have asked to initialize git; `ensure` never asks.
  | "initialization_required"
  // The turn's snapshot was already attempted (by another call of the turn) and failed.
  | "snapshot_failed_this_turn"
  // This call's own attempt returned no checkpoint.
  | "snapshot_not_taken";

export type CheckpointEnsureResult =
  | { taken: true; id: string; root: string; fresh: boolean }
  | { taken: false; reason: CheckpointEnsureFailReason };

/**
 * What the shell review (a leaf) may ask of the checkpoint manager: whether the auto-checkpoint
 * that runs before the command, if it is allowed, will hold the working tree (`outlook`), and to
 * take it now, without any dialog, so that the review can rely on it (`ensure`). Both classify
 * the raw command (`event.input.command`, no shell prefix), as the auto-checkpoint handler does.
 */
export interface CheckpointBridge {
  /**
   * `workplaceGitState`: the state of the repo of the session's working place (the work tree
   * a checkpoint of this session is taken in), which the caller has already collected.
   */
  outlook(input: {
    sessionId: string;
    toolName: string;
    rawCommand: string;
    workplaceGitState?: RepoGitState;
  }): Promise<CheckpointOutlook>;
  ensure(input: {
    sessionId: string;
    toolName: string;
    rawCommand: string;
    toolCallId: string;
  }): Promise<CheckpointEnsureResult>;
}

/** Out-parameter of the no-prompt path: set when a dialog that would have been shown was skipped. */
interface NoPromptProbe {
  skipped: boolean;
}

/** `git rev-parse --verify HEAD` in `cwd` without blocking the event loop; false on any failure. */
function hasInitialCommitAsync(cwd: string, timeoutMs: number): Promise<boolean> {
  const cp = require("child_process") as typeof import("child_process");
  return new Promise((resolve) => {
    try {
      cp.execFile(
        "git",
        ["rev-parse", "--verify", "HEAD"],
        { cwd, timeout: timeoutMs, windowsHide: true },
        (err) => resolve(!err),
      );
    } catch {
      resolve(false);
    }
  });
}

/** Detect pre-restore origin from either the explicit flag or label prefix (legacy fallback). */
function isPreRestoreCheckpoint(c: Checkpoint): boolean {
  if (c.isPreRestore) return true;
  if (c.origin !== "auto") return false;
  const lbl = c.label ?? "";
  return lbl === "pre-restore" || lbl.startsWith("pre-restore:");
}

/** How to run git on the refs of one record: its arguments and cwd, or why it cannot be done. */
type RefGit = { args: string[]; cwd: string } | "gone" | "unknown";

/** `git rev-parse --path-format=absolute --git-common-dir` run in `cwd`, in git's spelling; undefined on failure. */
function gitCommonDirOf(cwd: string): string | undefined {
  const cp = require("child_process") as typeof import("child_process");
  try {
    const out = cp
      .execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
        cwd,
        encoding: "utf8",
        timeout: 3000,
        stdio: "pipe",
      })
      .trim();
    return out || undefined;
  } catch {
    return undefined;
  }
}

/**
 * `repoRoot` in git's spelling when it still exists and is itself the root of a work tree, else
 * undefined. A directory that merely exists is not enough: once it has stopped being a work tree
 * (its `.git` removed) it can lie inside another repo, and git run there reports that repo.
 * No git process starts for a directory that does not exist.
 */
function liveWorkTreeRoot(repoRoot: string): string | undefined {
  if (!nodeFsSync.existsSync(repoRoot)) return undefined;
  const cp = require("child_process") as typeof import("child_process");
  try {
    const top = cp
      .execFileSync("git", ["rev-parse", "--show-toplevel"], {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: 3000,
        stdio: "pipe",
      })
      .trim();
    return top && isSamePath(top, repoRoot) ? top : undefined;
  } catch {
    return undefined;
  }
}

/** Whether two work tree roots are the same one (both absent counts as the same). */
function sameRepoRoot(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return isSamePath(a, b);
}

/**
 * Whether the session tree of `sessionId` shows record `c`: its own records always, and those of
 * any session made in `workTreeRoot` (the work tree that session works in; undefined when it has
 * none). Records of another work tree or repo are not that tree's.
 */
export function isCheckpointShownInTree(
  c: Checkpoint,
  sessionId: string,
  workTreeRoot: string | undefined,
): boolean {
  return c.sessionId === sessionId || sameRepoRoot(c.repoRoot, workTreeRoot);
}

/** Key under which records share one git directory for a ref operation. */
function refGitKey(c: Checkpoint): string {
  if (c.gitCommonDir !== undefined) return `g:${comparablePath(c.gitCommonDir)}`;
  if (c.repoRoot !== undefined) return `r:${comparablePath(c.repoRoot)}`;
  return "-";
}

export class CheckpointManager implements CheckpointBridge {
  /**
   * Every checkpoint record of the workspace, whichever repo or work tree it was made in
   * (display/reconcile working set). Persisted whole.
   */
  private checkpoints: Checkpoint[] = [];
  /**
   * `repoRoot` values (comparable spelling) that were tried for a `gitCommonDir` backfill and were
   * not work trees. `loadCheckpoints` runs on every entry activation, so they are not tried
   * again until the manager is recreated.
   */
  private readonly unresolvedRepoRoots = new Set<string>();
  /** Per-session map of toolCallId → checkpointId for diff button lookup in WebView. */
  private toolCheckpointMaps = new Map<string, Map<string, string>>();
  /** De-dupes the fail-visible "skipped unrepresentable path(s)" warning so a
   *  persistent invalid path does not warn on every auto-checkpoint (spec D3). */
  private readonly skipWarnDeduper = new SkipWarningDeduper();
  /** Sessions told once that their automatic checkpoints are not taken in a repository of the shape
   *  `refusalForRepoShape` names (the key is "" for a checkpoint with no attributed session). */
  private readonly shapeNoticeSessions = new Set<string>();

  constructor(private readonly host: CheckpointHost) {}

  /** Read-only view of every checkpoint record of the workspace. */
  getCheckpoints(): Checkpoint[] {
    return this.checkpoints;
  }

  /** Session id that owns the given checkpoint id (for source-session routing). */
  getCheckpointSessionId(checkpointId: string): string | undefined {
    return this.checkpoints.find((c) => c.id === checkpointId)?.sessionId;
  }

  /**
   * Walk the resumed session's branch and pair each mutating toolCall
   * with the most recent prior auto-checkpoint (in the same session).
   * Mirrors the live mapping that maybeCreateAutoCheckpointForTool builds:
   * every mutating tool dispatched within a turn maps to the single
   * checkpoint taken at the start of that turn.
   */
  rebuildToolCheckpointMapFromHistory(): void {
    const session = this.host.activeSession;
    if (!session) return;
    const sessionId = session.sessionId;
    const sm = session.sessionManager;
    const branch = sm.getBranch() as any[];
    const messages = session.messages as any[];
    const msgEntries = branch.filter((e: any) => e.type === "message");
    const entryIds = msgEntries.map((e: any) => e.id as string);

    const sessionCheckpoints = this.checkpoints
      .filter((c) => c.sessionId === sessionId)
      .sort((a, b) => a.createdAt - b.createdAt);
    if (sessionCheckpoints.length === 0) return;

    let map = this.toolCheckpointMaps.get(sessionId);
    if (!map) {
      map = new Map();
      this.toolCheckpointMaps.set(sessionId, map);
    }

    for (let cpIdx = 0; cpIdx < sessionCheckpoints.length; cpIdx++) {
      const cp = sessionCheckpoints[cpIdx]!;
      const nextCp = sessionCheckpoints[cpIdx + 1];
      const startIdx = entryIds.indexOf(cp.entryId);
      if (startIdx < 0) continue;
      const endIdx = nextCp ? entryIds.indexOf(nextCp.entryId) : messages.length;
      const upper = endIdx >= 0 ? Math.min(endIdx, messages.length) : messages.length;
      // Start AT (not after) the checkpoint anchor entry. cp.entryId is
      // the leaf entry id at the moment the checkpoint was created — and
      // because auto-checkpoints fire from `agent.beforeToolCall`, the
      // current assistant message (already containing the toolCall
      // chunks) has been published to state. Skipping startIdx would
      // miss every toolCall in that very assistant message.
      for (let i = startIdx; i < upper; i++) {
        const msg = messages[i];
        if (!msg || msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
        for (const chunk of msg.content as any[]) {
          if (!chunk || chunk.type !== "toolCall") continue;
          if (typeof chunk.id !== "string") continue;
          let parsedArgs: unknown = chunk.arguments;
          if (typeof parsedArgs === "string") {
            try {
              parsedArgs = JSON.parse(parsedArgs);
            } catch {}
          }
          if (!isMutatingTool(chunk.name, parsedArgs)) continue;
          map.set(chunk.id, cp.id);
        }
      }
    }

    // pushToolCheckpointMap() now takes (sessionId, target) explicitly
    // (U-O9). This function only ever runs for the just-activated session
    // (`onEntryActivated`, chat-panel-provider.ts), so `sessionId` above is
    // already resolved in-place — but no PostTarget reaches this scope to
    // reuse, so one is built here from the same `sessionId`. This moves the
    // ambient lookup from inside pushToolCheckpointMap to this call site;
    // it is not a real-id resolution (P3 §3.1), just a relocation of the
    // same ambient responsibility.
    this.pushToolCheckpointMap(sessionId, { to: "session", sessionId });
  }

  updateGitBranch(): void {
    const cwd = this.host.sessionCwd;
    if (!cwd) {
      this.host.activeUiCache.gitBranch = undefined;
      return;
    }
    const cp = require("child_process") as typeof import("child_process");
    try {
      this.host.activeUiCache.gitBranch =
        cp
          .execSync("git rev-parse --abbrev-ref HEAD", { cwd, encoding: "utf8", timeout: 3000 })
          .trim() || undefined;
    } catch {
      // HEAD doesn't exist yet (e.g. git init with no commits) — fall back to symbolic-ref
      try {
        const ref = cp
          .execSync("git symbolic-ref --short HEAD", { cwd, encoding: "utf8", timeout: 3000 })
          .trim();
        this.host.activeUiCache.gitBranch = ref || undefined;
      } catch {
        this.host.activeUiCache.gitBranch = undefined;
      }
    }
  }

  // --------------------------------------------------------------------------
  // Git checkpoint (manual + restore-protect auto)
  // --------------------------------------------------------------------------

  isCheckpointEnabled(): boolean {
    return platform().config.getConfiguration("pi").get<boolean>("gitCheckpoint.enabled") ?? false;
  }

  private getCheckpointLimit(key: "autoLimit" | "manualLimit"): number | "unlimited" {
    const v = platform().config.getConfiguration("pi.gitCheckpoint").get(key);
    if (v === "unlimited" || (typeof v === "string" && v.toLowerCase() === "unlimited"))
      return "unlimited";
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
    return key === "autoLimit" ? 50 : "unlimited";
  }

  loadCheckpoints(): void {
    const stored = this.host.workspaceState.get<Checkpoint[]>(CHECKPOINT_STATE_KEY, []);
    const all = Array.isArray(stored) ? stored : [];
    // Every record is one working set, whichever repo or work tree it was made in. A legacy
    // record lacking repoRoot is given the repo root of the window's cwd (once). A record
    // lacking gitCommonDir is given it only while its repoRoot is still the root of a work tree.
    const repo = this.host.getGitRepoRoot(this.host.sessionCwd);
    const commonDirs = new Map<string, string | undefined>();
    let changed = false;
    for (const c of all) {
      if (c.repoRoot === undefined && repo !== undefined) {
        c.repoRoot = repo;
        changed = true;
      }
      if (c.gitCommonDir !== undefined || c.repoRoot === undefined) continue;
      const key = comparablePath(c.repoRoot);
      if (this.unresolvedRepoRoots.has(key)) continue;
      if (!commonDirs.has(key)) {
        const live = liveWorkTreeRoot(c.repoRoot);
        commonDirs.set(key, live === undefined ? undefined : gitCommonDirOf(live));
      }
      const dir = commonDirs.get(key);
      if (dir === undefined) {
        this.unresolvedRepoRoots.add(key);
      } else {
        c.gitCommonDir = dir;
        changed = true;
      }
    }
    this.checkpoints = [...all];
    if (changed) void this.saveCheckpoints();
  }

  /** Reconcile in-memory checkpoints with the git ref namespace.
   *
   * One-way: drop in-memory checkpoints whose ref no longer exists (e.g. user
   * wiped `.git`, ran `update-ref -d` externally, or git gc removed an
   * unreachable ref) so phantom counts / markers don't linger.
   *
   * Refs in `refs/pi-checkpoints/*` that no record tracks are left alone (C1).
   * The namespace is shared by every window and worktree of the repo, and this
   * window's workspaceState only knows its own records, so an untracked ref is
   * usually another window's live checkpoint, not an orphan.
   *
   * S3: driven by a single `git for-each-ref` listing of the namespace instead
   * of a per-checkpoint `git rev-parse`. When that listing is unavailable (git
   * missing/broken), it falls back to the original per-ref verification so the
   * prior behavior (drop refs that fail to resolve) is preserved exactly.
   *
   * The records are every record of the workspace, grouped by the git common directory they name
   * (`gitCommonDir`; else their `repoRoot` while that is still a work tree), and each group is
   * listed in its own directory, never in the window's cwd. A record whose common directory no
   * longer exists is dropped (its refs went with it). A record with no usable directory cannot be
   * judged and is kept. When git cannot be started at all (ENOENT), the per-ref check keeps the
   * record too, so a broken PATH does not erase every record of every repo.
   */
  validateCheckpoints(): void {
    if (!this.isCheckpointEnabled()) return;
    const cp = require("child_process") as typeof import("child_process");

    const launches = new Map<string, RefGit>();
    const listings = new Map<string, Set<string> | undefined>();
    const refExists = (checkpoint: Checkpoint): boolean => {
      const key = refGitKey(checkpoint);
      let launch = launches.get(key);
      if (launch === undefined) {
        launch = this.refGit(checkpoint);
        launches.set(key, launch);
      }
      if (launch === "gone") return false;
      if (launch === "unknown") return true;
      // List every ref under the checkpoint namespace once per group (batched). Membership in
      // this set is equivalent to `git rev-parse --verify --quiet <ref>` succeeding for a ref
      // under the namespace, so one call replaces the per-checkpoint loop.
      if (!listings.has(key)) {
        let refs: Set<string> | undefined;
        try {
          const out = cp.execFileSync(
            "git",
            [...launch.args, "for-each-ref", "--format=%(refname)", CHECKPOINT_REF_PREFIX],
            { cwd: launch.cwd, encoding: "utf8", timeout: 3000, stdio: "pipe" },
          );
          refs = new Set(
            out
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean),
          );
        } catch {
          refs = undefined;
        }
        listings.set(key, refs);
      }
      const listed = listings.get(key);
      if (listed) return listed.has(checkpoint.ref);
      // Batched listing unavailable — fall back to per-checkpoint verification.
      try {
        cp.execFileSync(
          "git",
          [...launch.args, "rev-parse", "--verify", "--quiet", checkpoint.ref],
          {
            cwd: launch.cwd,
            encoding: "utf8",
            timeout: 2000,
            stdio: "pipe",
          },
        );
        return true;
      } catch (e) {
        return (e as { code?: unknown }).code === "ENOENT";
      }
    };

    // Drop checkpoints whose ref is gone
    const valid = this.checkpoints.filter(refExists);
    const removedFromMemory = valid.length !== this.checkpoints.length;
    if (removedFromMemory) {
      this.checkpoints = valid;
      void this.saveCheckpoints();
      this.host.pushState();
    }
  }

  private async saveCheckpoints(): Promise<void> {
    await this.host.workspaceState.update(CHECKPOINT_STATE_KEY, [...this.checkpoints]);
  }

  /**
   * The working place of the session `sessionId` (the active session when omitted). A host with
   * no `sessionWorkplace`, or no session to ask for, gives the window's cwd.
   */
  private workplaceFor(sessionId: string | undefined): CheckpointWorkplace {
    const id = sessionId ?? this.host.activeSession?.sessionId;
    if (id !== undefined && this.host.sessionWorkplace) return this.host.sessionWorkplace(id);
    return { kind: "dir", cwd: this.host.sessionCwd };
  }

  /**
   * Whether `ref` resolves in the repo that `cwd` belongs to (the repo git sees from there):
   * true, false when git answered that it does not (exit status 1 of `--verify --quiet`), or
   * undefined when git could not answer (it did not start, or `cwd` is not a repo).
   */
  private refResolvesIn(cwd: string, ref: string): boolean | undefined {
    const cp = require("child_process") as typeof import("child_process");
    try {
      cp.execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], {
        cwd,
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      return true;
    } catch (e) {
      return (e as { status?: unknown }).status === 1 ? false : undefined;
    }
  }

  /**
   * How to run git on the refs of `record`. Refs live in the git common directory shared by all
   * work trees of a repo, so a ref-only operation names that directory with `--git-dir` and does
   * not depend on any work tree being present. The cwd is the directory's parent, which exists
   * when the directory does (a missing cwd would fail as ENOENT, indistinguishable from no git).
   * - `gitCommonDir` present and existing: use it.
   * - `gitCommonDir` present but missing: "gone" (the refs went with it).
   * - no `gitCommonDir`, `repoRoot` still the root of a work tree: run in that work tree.
   * - otherwise "unknown": nothing says where the refs are.
   * Neither "gone" nor "unknown" starts a git process.
   */
  private refGit(record: Checkpoint): RefGit {
    if (record.gitCommonDir !== undefined) {
      if (!nodeFsSync.existsSync(record.gitCommonDir)) return "gone";
      return {
        args: ["--git-dir", record.gitCommonDir],
        cwd: nodePath.dirname(record.gitCommonDir),
      };
    }
    if (record.repoRoot !== undefined) {
      const live = liveWorkTreeRoot(record.repoRoot);
      if (live !== undefined) return { args: [], cwd: live };
    }
    return "unknown";
  }

  /**
   * Delete the ref of `record` in the git directory its own record names (best-effort: a ref that
   * is already gone, a directory that is gone, or no git is ignored; this never blocks a delete).
   * `verifyFirst` only deletes a ref that still resolves.
   */
  private deleteRef(record: Checkpoint, verifyFirst = false): void {
    const launch = this.refGit(record);
    if (typeof launch === "string") return;
    const cp = require("child_process") as typeof import("child_process");
    try {
      if (verifyFirst) {
        cp.execFileSync("git", [...launch.args, "rev-parse", "--verify", "--quiet", record.ref], {
          cwd: launch.cwd,
          encoding: "utf8",
          timeout: 2000,
          stdio: "pipe",
        });
      }
      cp.execFileSync("git", [...launch.args, "update-ref", "-d", record.ref], {
        cwd: launch.cwd,
        encoding: "utf8",
        timeout: 3000,
        stdio: "pipe",
      });
    } catch {
      /* best-effort */
    }
  }

  /**
   * D3: GC a deleted session's checkpoints. Deletes each `refs/pi-checkpoints/<id>`
   * ref (best-effort, existence-checked) and drops the in-memory records. Each ref
   * is unique to one checkpoint id, so removing only records whose `sessionId`
   * matches cannot affect another session's checkpoints. Each ref is deleted in the git
   * common directory its own record names, whatever repo or work tree the session's records
   * were made in; records of sessions in another workspace are not in `this.checkpoints`, so
   * a cross-workspace dashboard delete (scope "all") naturally performs no git ops here.
   */
  pruneCheckpointsForSession(sessionId: string): void {
    const targets = this.checkpoints.filter((c) => c.sessionId === sessionId);
    if (targets.length === 0) return;

    // Only delete refs that still exist; ignore everything (ref already gone, directory
    // gone, git unavailable) — this must never block the delete flow.
    for (const checkpoint of targets) this.deleteRef(checkpoint, true);

    this.checkpoints = this.checkpoints.filter((c) => c.sessionId !== sessionId);
    void this.saveCheckpoints();
    this.host.pushState();
  }

  private getCurrentTailEntryId(): string {
    return this.getTailEntryId(this.host.activeSession);
  }

  /** Tail (leaf) entry id of a specific session, skipping custom entries. */
  private getTailEntryId(session: AgentSession | undefined): string {
    const sm = session?.sessionManager;
    if (!sm) return "";
    let leafId = sm.getLeafId();
    if (!leafId) return "";
    // Walk up past custom entries — they are filtered out by flattenTreeToDTO,
    // so a checkpoint anchored at a custom entry would never get a tree marker.
    let entry = sm.getEntry(leafId) as any;
    while (entry && entry.type === "custom") {
      leafId = entry.parentId ?? null;
      if (!leafId) return "";
      entry = sm.getEntry(leafId);
    }
    return leafId;
  }

  private getHeadAndBranch(cwd: string): { headSha: string; branchName: string } {
    const cp = require("child_process") as typeof import("child_process");
    let headSha = "";
    let branchName = "";
    try {
      headSha = cp
        .execFileSync("git", ["rev-parse", "HEAD"], {
          cwd,
          encoding: "utf8",
          timeout: 3000,
          stdio: "pipe",
        })
        .trim();
    } catch {}
    try {
      branchName = cp
        .execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
          cwd,
          encoding: "utf8",
          timeout: 3000,
          stdio: "pipe",
        })
        .trim();
    } catch {}
    return { headSha, branchName };
  }

  /**
   * The tree of the work tree as it is now (tracked changes and untracked files), written into a
   * temporary index: no commit, ref or record is made and the real index is untouched. Undefined
   * when git cannot write it.
   */
  private captureWorkTreeTree(cwd: string): string | undefined {
    try {
      return this.stageWorkTree(cwd).tree;
    } catch {
      return undefined;
    }
  }

  /**
   * Writes the work tree as it is now (tracked changes + untracked files, ignored files left out)
   * into a tree object, in a TEMPORARY index (GIT_INDEX_FILE) seeded from HEAD, so the user's real
   * index is never touched: partial staging (`git add -p`) is preserved and no `git reset` is
   * needed (same principle as the diff path, H7). `expectedSnapshot` is what must end up in the
   * tree, taken BEFORE staging (spec contract 2): the comparison basis has to be the working tree
   * the `add` actually saw. Throws when git cannot write the tree.
   *
   * All git calls use execFileSync with an argument array, so a (user-supplied) checkpoint label
   * can never be interpreted as a shell fragment (review H4).
   *
   * `repoTop` is the work tree root of `cwd` when the caller has just read it; it saves the lookup
   * the capture guard would otherwise make.
   */
  private stageWorkTree(
    cwd: string,
    repoTop?: string,
  ): {
    tree: string;
    expectedSnapshot: ReturnType<typeof captureExpectedPaths>;
  } {
    const cp = require("child_process") as typeof import("child_process");
    const nodePath = require("node:path") as typeof import("node:path");
    const nodeOs = require("node:os") as typeof import("node:os");
    const nodeFs = require("node:fs") as typeof import("node:fs");
    // Disable autocrlf normalization for the duration of this snapshot so the blob
    // bytes stored in our checkpoint ref match the working tree byte-for-byte.
    // Otherwise on Windows with `core.autocrlf=true`, `git add -A` writes
    // LF-normalized blobs while the working tree keeps CRLF, and a later
    // `git diff <ref> .` reports phantom M entries even for unchanged files.
    const noCrlf = ["-c", "core.autocrlf=false", "-c", "core.eol=lf"];
    const tmpIndex = nodePath.join(
      nodeOs.tmpdir(),
      `pi-checkpoint-index-${process.pid}-${Date.now()}`,
    );
    const gitEnv = { ...process.env, GIT_INDEX_FILE: tmpIndex };
    const git = (args: string[], timeout: number): string =>
      cp
        .execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8", timeout, stdio: "pipe" })
        .trim();
    // `add -A --ignore-errors` returns a non-zero exit when it skips a
    // git-unrepresentable path (Windows reserved name). Swallow that here — and
    // ONLY here — so a partial capture is not aborted; every other git call
    // keeps its throw-on-failure behavior. Which paths were skipped, and whether
    // that is safe, is decided from the written tree by the caller (spec contract 1).
    const gitTolerant = (args: string[], timeout: number): void => {
      try {
        cp.execFileSync("git", args, {
          cwd,
          env: gitEnv,
          encoding: "utf8",
          timeout,
          stdio: "pipe",
        });
      } catch {
        // intentionally ignored — outcome-based skip detection follows
      }
    };
    try {
      // Seed the temp index from HEAD when one exists (empty repo: start empty),
      // then stage the full working tree into it so write-tree sees everything.
      try {
        git([...noCrlf, "read-tree", "HEAD"], 10000);
      } catch {
        // no HEAD yet — leave the temp index empty
      }
      const expectedSnapshot = captureExpectedPaths(cwd, [], repoTop);
      gitTolerant([...noCrlf, "add", "-A", "--ignore-errors"], 10000);
      const tree = git([...noCrlf, "write-tree"], 10000);
      if (!tree) throw new Error("git write-tree returned empty");
      return { tree, expectedSnapshot };
    } finally {
      try {
        nodeFs.rmSync(tmpIndex, { force: true });
      } catch {}
    }
  }

  /**
   * The paths a restore of `to` changes in the work tree whose tree is `from` (see
   * `computeChangedPaths`); undefined when they cannot be listed.
   */
  private listChangedPaths(cwd: string, from: string, to: string): ChangedPaths | undefined {
    return computeChangedPaths(cwd, from, to);
  }

  /**
   * Why a checkpoint of the repository `cwd` is in cannot be restored, or undefined when it can. A
   * repository whose first commit is empty and that holds another repository (nested repositories
   * are recorded as links, never as files) would be restored only in part: the repositories inside
   * it stay as they are while the files around them are reset. The same test decides whether to
   * take a checkpoint and whether to restore one, so no record is made that a restore would refuse.
   * The result is the repository root, for the notice. `targetRef` is the checkpoint about to be
   * restored: a record made before this test existed may hold a repository that is gone from the
   * work tree now.
   */
  private refusalForRepoShape(cwd: string, targetRef?: string): string | undefined {
    const cp = require("child_process") as typeof import("child_process");
    const git = (args: string[]): string =>
      cp.execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        timeout: 30000,
        stdio: "pipe",
        maxBuffer: 256 * 1024 * 1024,
      });
    try {
      if (git(["ls-tree", "-z", "HEAD"]).length > 0) return undefined;
    } catch {
      return undefined;
    }
    let holdsRepository: boolean;
    try {
      holdsRepository = git(["status", "--porcelain", "-z", "--untracked-files=all"])
        .split("\0")
        .some((entry) => entry.startsWith("?? ") && entry.endsWith("/"));
    } catch {
      holdsRepository = true;
    }
    if (!holdsRepository) {
      // A repository `git add`ed into the real index is no longer untracked: it shows as `A  dir`
      // in the status, and as a link (mode 160000) in the index.
      try {
        holdsRepository = git(["ls-files", "-s", "-z"])
          .split("\0")
          .some((entry) => entry.startsWith("160000 "));
      } catch {
        holdsRepository = true;
      }
    }
    if (!holdsRepository && targetRef !== undefined) {
      try {
        holdsRepository = git(["ls-tree", "-r", "-z", targetRef])
          .split("\0")
          .some((entry) => entry.startsWith("160000 "));
      } catch {
        holdsRepository = true;
      }
    }
    return holdsRepository ? (this.host.getGitRepoRoot(cwd) ?? cwd) : undefined;
  }

  /**
   * What the access rules give the working place `cwd` when it is not write (`placeAccess`), or
   * undefined when it is write or the host does not ask the rules. A query that throws counts as
   * no-access: while the level cannot be told, nothing is written there.
   */
  private unwritablePlace(cwd: string): CheckpointPlaceAccess | undefined {
    if (!this.host.placeAccess) return undefined;
    let place: CheckpointPlaceAccess;
    try {
      place = this.host.placeAccess(cwd);
    } catch (e) {
      return {
        access: "none",
        source: `while the access rules cannot be checked, a place counts as no-access (${e instanceof Error ? e.message : String(e)})`,
        scratches: [],
      };
    }
    return place.access === "write" ? undefined : place;
  }

  /**
   * Tells the user that no checkpoint was taken (manual) or restored in the working place `cwd`
   * because the access rules do not let it be written. A restore is told that the diff still
   * shows; a manual checkpoint where to take one instead.
   */
  private notifyUnwritablePlace(
    action: "taken" | "restored",
    cwd: string,
    place: CheckpointPlaceAccess,
  ): void {
    const level = place.access === "none" ? "no-access" : "read-only";
    let hint: string;
    if (action === "restored") {
      hint = "Its diff can still be shown from the checkpoint menu.";
    } else if (place.scratches.length > 0) {
      hint = `To take checkpoints, bind this chat to a git worktree under the scratch directory ${place.scratches.join(", ")} (/worktree <path>).`;
    } else {
      hint = "The access rules name no scratch directory.";
    }
    platform().ui.notify(
      "warning",
      `Checkpoint not ${action}: the access rules do not let Git Checkpoint write in ${cwd.replace(/\\/g, "/")}, which is ${level}: ${place.source}. ${hint}`,
    );
  }

  private notifyRestoreRefused(root: string): void {
    platform().ui.notify(
      "warning",
      `Checkpoint not restored: ${root} tracks no files and holds other repositories, so a restore would not return the repositories inside it. Bind this chat to the worktree you work in (/worktree) and restore there.`,
    );
  }

  /**
   * Answers a refused checkpoint. A command the user gave (manual) is answered every time, an
   * automatic one once per session, and the safety snapshot of a restore not at all (the restore
   * has already refused, or goes on to ask about restoring without a backup).
   */
  private noteRefusedCheckpoint(
    origin: "manual" | "auto",
    label: string | undefined,
    root: string,
    sessionId: string | undefined,
  ): void {
    if (origin === "auto" && label === "pre-restore") return;
    if (origin === "auto") {
      const key = sessionId ?? "";
      if (this.shapeNoticeSessions.has(key)) return;
      this.shapeNoticeSessions.add(key);
    }
    platform().ui.notify(
      "warning",
      `Checkpoint not taken: ${root} tracks no files and holds other repositories, so a checkpoint of it could not be restored. Bind this chat to the worktree you work in (/worktree) and take it there.`,
    );
  }

  /**
   * How many other chats of this window work in the work tree `root` is the root of. The registry
   * holds this window's chats only; other windows, the web host and the pi CLI are not seen.
   * `rootOf` answers the root of a chat's cwd; the default asks the host each time.
   */
  private countOtherChats(
    root: string | undefined,
    sessionId: string | undefined,
    rootOf: (cwd: string) => string | undefined = (c) => this.host.getGitRepoRoot(c),
  ): number {
    const self = sessionId ?? this.host.activeSession?.sessionId;
    let count = 0;
    for (const id of this.host.sessionRegistry.keys()) {
      if (id === self) continue;
      const wp = this.workplaceFor(id);
      if (wp.kind !== "dir" || !wp.cwd) continue;
      if (sameRepoRoot(root, rootOf(wp.cwd))) count++;
    }
    return count;
  }

  private generateCheckpointId(): string {
    try {
      const c = require("crypto") as typeof import("crypto");
      return c.randomUUID().replace(/-/g, "");
    } catch {
      return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
    }
  }

  /**
   * Handle manual `[◉ Checkpoint]` button: collect label via input overlay, then create. `origin`
   * is the surface the command came from: the session it shows owns the label dialog and the git
   * setup questions, and the checkpoint is recorded against it (as for an auto-checkpoint, which
   * is recorded against the session that ran the tool). Without an origin the checkpoint is
   * recorded against the active session and the questions have no owner.
   */
  async handleManualCheckpoint(preLabel?: string, origin?: SurfaceId): Promise<void> {
    const sessionId = origin === undefined ? undefined : this.host.originSession(origin)?.sessionId;
    let label = preLabel;
    if (label === undefined) {
      const input = await this.host.inputViaWebView(
        "Checkpoint label (optional, leave empty for unlabeled):",
        "",
        true,
        undefined,
        undefined,
        sessionId,
      );
      if (input === null) return; // user cancelled
      const trimmed = input.trim();
      label = trimmed.length > 0 ? trimmed : undefined;
    }
    const created = await this.createCheckpoint("manual", label, {
      attribution: this.attributionFor(sessionId),
    });
    // createCheckpoint ends with the default push, which paints the active session on the
    // last-focused face. The faces of the session the checkpoint belongs to need their own.
    if (created && sessionId !== undefined) this.repaintSession(sessionId, false);
  }

  private isGitRepo(cwd: string): boolean {
    const cp = require("child_process") as typeof import("child_process");
    try {
      cp.execFileSync("git", ["rev-parse", "--git-dir"], {
        cwd,
        encoding: "utf8",
        timeout: 3000,
        stdio: "pipe",
      });
      return true;
    } catch {
      return false;
    }
  }

  private hasInitialCommit(cwd: string): boolean {
    const cp = require("child_process") as typeof import("child_process");
    try {
      cp.execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
        cwd,
        encoding: "utf8",
        timeout: 3000,
        stdio: "pipe",
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Whether `cwd` is in a git repository and that repository has a commit, from one probe launch
   * (`checkpoint-repo-probe.ts`). `facts` is set only when the probe read them; the caller then
   * skips the lookups they stand for. A probe that shows a repository but no HEAD commit
   * (`repoHeadUnknown`) is settled by `hasInitialCommit` alone; one that gives no verdict
   * (`unknown`) by `isGitRepo` and then `hasInitialCommit`.
   */
  private probeRepo(cwd: string): { isRepo: boolean; hasCommit: boolean; facts?: RepoFacts } {
    const probe = classifyRepoProbe(runRepoProbe(cwd));
    switch (probe.kind) {
      case "ready":
        return { isRepo: true, hasCommit: true, facts: probe.facts };
      case "notRepo":
        return { isRepo: false, hasCommit: false };
      case "repoHeadUnknown":
        return { isRepo: true, hasCommit: this.hasInitialCommit(cwd) };
      case "unknown": {
        const isRepo = this.isGitRepo(cwd);
        return { isRepo, hasCommit: isRepo && this.hasInitialCommit(cwd) };
      }
    }
  }

  /**
   * For manual creation: prompt to git init + initial commit; returns the facts the first probe
   * read (none after a setup step, which makes them out of date) when cwd is now a usable git
   * repo, and undefined when it is not.
   *
   * `owner` (U-O6): the attributed session id, threaded in from
   * `createCheckpoint`'s `opts.attribution.sessionId`. It owns the three
   * dialogs below (sites 1/6, 2/6, 3/6). Three callers pass an attribution:
   * `maybeCreateAutoCheckpointForTool` (always sets it), the pre-restore
   * snapshot of `restoreCheckpoint`, and `handleManualCheckpoint` (when the
   * command carries an origin). The auto dialog (site 1/6) is reached only
   * from the first, because the second sets `bypassAutoDecline`; the two
   * `origin === "manual"` dialogs (sites 2/6, 3/6) are reached only from the
   * third, and stay ownerless when the command has no origin.
   */
  private async ensureGitRepo(
    cwd: string,
    origin: "manual" | "auto",
    bypassAutoDecline = false,
    owner?: string,
    noPrompt?: NoPromptProbe,
  ): Promise<{ facts?: RepoFacts } | undefined> {
    const state = this.probeRepo(cwd);
    if (state.isRepo && state.hasCommit) return { facts: state.facts };

    if (origin === "auto" && !bypassAutoDecline) {
      const declined = this.host.workspaceState.get<boolean>(CHECKPOINT_AUTO_DECLINED_KEY, false);
      if (declined) return undefined;
      // The no-prompt path (`ensure`): the state that would ask to initialize git is a refusal.
      if (noPrompt) {
        noPrompt.skipped = true;
        return undefined;
      }
      // U-O6 site 1/6: owner passed through. Reached only via
      // `maybeCreateAutoCheckpointForTool` -> `createCheckpoint`, which
      // always sets `attribution.sessionId` to the executing session.
      const choice = await this.host.confirmViaWebView(
        "Pi auto-checkpoint requires a Git repository to protect your changes. Initialize git here?",
        ["Set up git checkpoint", "Don't ask again"],
        undefined,
        owner,
      );
      if (choice === "Don't ask again") {
        await this.host.workspaceState.update(CHECKPOINT_AUTO_DECLINED_KEY, true);
        return undefined;
      }
      if (choice !== "Set up git checkpoint") return undefined;
    }

    const cp = require("child_process") as typeof import("child_process");
    if (!this.isGitRepo(cwd)) {
      if (origin === "manual") {
        // U-O6 site 2/6: owner = the session of the surface the command came
        // from (`handleManualCheckpoint` attributes the checkpoint to it);
        // undefined when the command has no origin.
        const choice = await this.host.confirmViaWebView(
          "Git Checkpoint requires a Git repository. Initialize git here?",
          ["Run git init", "Cancel"],
          undefined,
          owner,
        );
        if (choice !== "Run git init") return undefined;
      }
      try {
        cp.execSync("git init", { cwd, encoding: "utf8", timeout: 5000, stdio: "pipe" });
      } catch (e) {
        platform().ui.notify(
          "warning",
          `git init failed: ${e instanceof Error ? e.message : String(e)}`,
        );
        return undefined;
      }
    }
    if (!this.hasInitialCommit(cwd)) {
      if (origin === "manual") {
        // U-O6 site 3/6: owner as for site 2/6 above.
        const choice = await this.host.confirmViaWebView(
          "Git Checkpoint requires at least one commit. Create an empty initial commit?",
          ["Create initial commit", "Cancel"],
          undefined,
          owner,
        );
        if (choice !== "Create initial commit") return undefined;
      }
      try {
        cp.execSync('git commit --allow-empty -m "init"', {
          cwd,
          encoding: "utf8",
          timeout: 5000,
          stdio: "pipe",
        });
      } catch (e) {
        platform().ui.notify(
          "warning",
          `git commit failed: ${e instanceof Error ? e.message : String(e)}`,
        );
        return undefined;
      }
    }
    this.updateGitBranch();
    return {};
  }

  /**
   * Driven by autoCheckpointExtension's `tool_call` event handler. The SDK
   * awaits this via `agent.beforeToolCall` before dispatching the tool, so
   * the snapshot taken inside `createCheckpoint` reliably captures the
   * pre-tool working tree. At most one checkpoint is created per agent
   * run (per user-driven turn); subsequent mutating tools in the same turn
   * are mapped to the same checkpoint id so each toolResult bubble can
   * surface its own diff button.
   */
  async maybeCreateAutoCheckpointForTool(
    toolName: string,
    args: unknown,
    toolCallId: string,
    sessionId: string,
  ): Promise<void> {
    if (!isMutatingTool(toolName, args)) return;
    if (!this.isCheckpointEnabled()) return;
    // Attribute the checkpoint to the session that actually executed the tool,
    // not the active (foreground) session. During parallel execution a
    // background session's mutating tool must not pollute the active session's
    // per-turn checkpoint tracking. See review finding H.
    const entry = this.host.sessionRegistry.get(sessionId);
    if (!entry) return;
    await this.takeTurnCheckpoint(entry, toolName, toolCallId, sessionId);
  }

  /**
   * The per-turn step shared by `maybeCreateAutoCheckpointForTool` and `ensure`: start (or reuse)
   * the turn's checkpoint promise, await it, and tie its id to the tool call. `fresh`: this call
   * started the promise (a call that joined one already running, or finished, is not fresh).
   * `noPrompt`: ask for no dialog; when one would have been shown, the checkpoint is not taken
   * and the turn is left as if no attempt was made (flag and promise reset), so that the
   * auto-checkpoint handler of an allowed command asks as it does today. `id` is undefined when
   * no checkpoint exists for the turn.
   */
  private async takeTurnCheckpoint(
    entry: NonNullable<ReturnType<CheckpointHost["sessionRegistry"]["get"]>>,
    toolName: string,
    toolCallId: string,
    sessionId: string,
    noPrompt = false,
  ): Promise<{ id: string | undefined; fresh: boolean; promptSkipped: boolean }> {
    // Start (or reuse) the per-turn checkpoint promise. Setting the flag
    // and the promise BEFORE awaiting ensures concurrent tool_call
    // handlers (parallel toolExecution mode) all see the same in-flight
    // checkpoint and converge on the same id.
    let fresh = false;
    const probe: NoPromptProbe = { skipped: false };
    if (!entry.turnFirstMutatingSeen) {
      fresh = true;
      entry.turnFirstMutatingSeen = true;
      const labelHint = `auto: before ${toolName}`;
      // Record the checkpoint against the executing session, not the foreground one (H6).
      const attribution = {
        sessionId,
        sessionName: entry.session?.sessionName,
        entryId: this.getTailEntryId(entry.session),
      };
      entry.pendingTurnCheckpoint = this.createCheckpoint("auto", labelHint, {
        attribution,
        noPrompt: noPrompt ? probe : undefined,
      }).then((cp) => cp?.id);
    }
    const pending = entry.pendingTurnCheckpoint;
    if (!pending) return { id: undefined, fresh, promptSkipped: false };
    const cpId = await pending;
    if (probe.skipped && entry.pendingTurnCheckpoint === pending) {
      entry.turnFirstMutatingSeen = false;
      entry.pendingTurnCheckpoint = undefined;
    }
    if (!cpId) return { id: undefined, fresh, promptSkipped: probe.skipped };
    entry.currentTurnCheckpointId = cpId;
    if (toolCallId) {
      this.recordToolCheckpoint(sessionId, toolCallId, cpId);
    }
    return { id: cpId, fresh, promptSkipped: false };
  }

  /**
   * `CheckpointBridge.outlook`: whether the auto-checkpoint before this bash command, if it is
   * allowed, holds the working tree of the session's working place. Never starts a checkpoint,
   * asks nothing of the user, and runs git only to see whether HEAD exists (async, 1000 ms).
   */
  async outlook(input: {
    sessionId: string;
    toolName: string;
    rawCommand: string;
    workplaceGitState?: RepoGitState;
  }): Promise<CheckpointOutlook> {
    const none = (reason: CheckpointOutlookNoneReason): CheckpointOutlook => ({
      kind: "none",
      reason,
    });
    if (!this.isCheckpointEnabled()) return none("disabled");
    if (!isMutatingTool("bash", { command: input.rawCommand })) return none("not_mutating");
    if (touchesGitInternals(input.rawCommand)) return none("git_internals");
    const wp = this.workplaceFor(input.sessionId);
    if (wp.kind === "stopped") return none("stopped");
    if (wp.cwd && this.unwritablePlace(wp.cwd)) return none("not_writable");
    const entry = this.host.sessionRegistry.get(input.sessionId);
    if (!entry) return none("no_session");
    const state = input.workplaceGitState;
    if (!state) return none("no_git_state");
    if (!state.isRepo || state.failed) return none("not_repo");

    if (entry.turnFirstMutatingSeen) {
      const id = await entry.pendingTurnCheckpoint;
      const record = id === undefined ? undefined : this.checkpoints.find((c) => c.id === id);
      if (!record) return none("snapshot_failed_this_turn");
      return {
        kind: "turn_snapshot_exists",
        // The same tree is named as `will_snapshot` and the Git state block name it (git's
        // spelling); the record keeps the host's spelling of that path.
        root:
          record.repoRoot === undefined || isSamePath(record.repoRoot, state.root)
            ? state.root
            : record.repoRoot,
        id: record.id,
        takenAt: record.createdAt,
      };
    }

    // Any failure of `rev-parse` (no HEAD, git did not answer in time) counts as no initial commit.
    if (!wp.cwd || !(await hasInitialCommitAsync(wp.cwd, 1000))) return none("no_initial_commit");
    if (this.host.workspaceState.get<boolean>(CHECKPOINT_AUTO_DECLINED_KEY, false)) {
      return none("declined");
    }
    // The state may have changed during the await above.
    if (!this.isCheckpointEnabled()) return none("disabled");
    if (this.unwritablePlace(wp.cwd)) return none("not_writable");
    if (entry.turnFirstMutatingSeen) return none("snapshot_failed_this_turn");
    return { kind: "will_snapshot", root: state.root };
  }

  /**
   * `CheckpointBridge.ensure`: the per-turn auto-checkpoint of `maybeCreateAutoCheckpointForTool`
   * (same flag, same pending promise, same tool-call mapping), taken without any dialog.
   * `taken: false` when the state would have asked to initialize git, or when no snapshot
   * exists for the turn. `fresh`: this call took it.
   */
  async ensure(input: {
    sessionId: string;
    toolName: string;
    rawCommand: string;
    toolCallId: string;
  }): Promise<CheckpointEnsureResult> {
    if (!this.isCheckpointEnabled()) return { taken: false, reason: "disabled" };
    if (!isMutatingTool("bash", { command: input.rawCommand })) {
      return { taken: false, reason: "not_mutating" };
    }
    if (touchesGitInternals(input.rawCommand)) return { taken: false, reason: "git_internals" };
    const place = this.workplaceFor(input.sessionId);
    if (place.kind === "dir" && place.cwd && this.unwritablePlace(place.cwd)) {
      return { taken: false, reason: "not_writable" };
    }
    const entry = this.host.sessionRegistry.get(input.sessionId);
    if (!entry) return { taken: false, reason: "no_session" };
    const r = await this.takeTurnCheckpoint(
      entry,
      input.toolName,
      input.toolCallId,
      input.sessionId,
      true,
    );
    if (r.id === undefined) {
      if (r.promptSkipped) return { taken: false, reason: "initialization_required" };
      return { taken: false, reason: r.fresh ? "snapshot_not_taken" : "snapshot_failed_this_turn" };
    }
    const record = this.checkpoints.find((c) => c.id === r.id);
    const wp = this.workplaceFor(input.sessionId);
    return {
      taken: true,
      id: r.id,
      root: record?.repoRoot ?? (wp.kind === "dir" ? wp.cwd : (wp.root ?? "")),
      fresh: r.fresh,
    };
  }

  private async createCheckpoint(
    origin: "manual" | "auto",
    label?: string,
    opts?: {
      // Attribute the checkpoint to the session that actually executed the tool,
      // not the active (foreground) one. Defaults to the foreground session. (H6)
      attribution?: { sessionId: string; sessionName?: string; entryId: string };
      // Skip the CHECKPOINT_AUTO_DECLINED gate. Used by the pre-restore safety
      // snapshot, which must run even when periodic auto-checkpoints are declined (D3).
      bypassAutoDecline?: boolean;
      // The working place to snapshot, when the caller has already decided it (the pre-restore
      // snapshot of a restore uses the place the restore itself runs in). Defaults to the place
      // of the attributed session.
      workplace?: CheckpointWorkplace;
      // The no-prompt path (`ensure`): where git would be set up by asking, return undefined
      // instead, and record that in the probe.
      noPrompt?: NoPromptProbe;
    },
  ): Promise<Checkpoint | undefined> {
    if (!this.isCheckpointEnabled()) return undefined;
    // The snapshot is taken in the work tree the session works in (its bound worktree, else the
    // window's cwd), not in the window's cwd; `repoRoot` and `gitCommonDir` below are that tree's.
    const wp = opts?.workplace ?? this.workplaceFor(opts?.attribution?.sessionId);
    if (wp.kind === "stopped") {
      // A guard already told the user once per session; only a command the user gave is answered.
      if (origin === "manual") {
        platform().ui.notify(
          "warning",
          `Checkpoint not taken: this session's worktree ${wp.root ?? "(unknown)"} is not available.`,
        );
      }
      return undefined;
    }
    const cwd = wp.cwd;
    if (!cwd) return undefined;
    // Where the access rules do not let the working place be written, nothing is written there:
    // no git setup, object, ref or record. Only a command the user gave is answered (a restore
    // checks before its safety snapshot and answers itself).
    const unwritable = this.unwritablePlace(cwd);
    if (unwritable) {
      if (origin === "manual") this.notifyUnwritablePlace("taken", cwd, unwritable);
      return undefined;
    }

    // U-O6: thread the attributed session id through to ensureGitRepo's confirm
    // dialogs (sites 1/6, 2/6, 3/6). `undefined` when no attribution was given
    // (a manual checkpoint whose command has no origin), matching the dialogs'
    // own ownerless fallback.
    const ensured = await this.ensureGitRepo(
      cwd,
      origin,
      opts?.bypassAutoDecline,
      opts?.attribution?.sessionId,
      opts?.noPrompt,
    );
    if (ensured === undefined) return undefined;
    const facts = ensured.facts;

    const refusedRoot = this.refusalForRepoShape(cwd);
    if (refusedRoot !== undefined) {
      this.noteRefusedCheckpoint(origin, label, refusedRoot, opts?.attribution?.sessionId);
      return undefined;
    }

    const cp = require("child_process") as typeof import("child_process");
    const noCrlf = ["-c", "core.autocrlf=false", "-c", "core.eol=lf"];
    const git = (args: string[], timeout: number): string =>
      cp.execFileSync("git", args, { cwd, encoding: "utf8", timeout, stdio: "pipe" }).trim();
    let stashSha = "";
    try {
      // The FULL working tree state as a tree object (see `stageWorkTree`): a commit made from it
      // holds tracked changes + untracked files, regardless of clean/dirty status. Plumbing is used
      // instead of `git stash create -u`, which behaves inconsistently with untracked-only states
      // across git versions.
      const { tree, expectedSnapshot } = this.stageWorkTree(cwd, facts?.top);

      // Decide whether a partial capture (some working-tree path could not be
      // staged) is safe to keep. All-invalid skips → partial checkpoint + a
      // de-duped fail-visible warning; any representable (valid) skip → refuse
      // the checkpoint and fall through to the existing failure path, so a
      // checkpoint that silently omits real data is never created (spec Q1 = 案B).
      const skipAnalysis = analyzeSkippedPaths(expectedSnapshot, tree);
      if (skipAnalysis.hasValidSkip) {
        throw new Error(
          `refusing partial checkpoint: representable path(s) were not captured (${skipAnalysis.skipped.join(", ")})`,
        );
      }
      if (
        skipAnalysis.skipped.length > 0 &&
        this.skipWarnDeduper.shouldWarn(skipAnalysis.skipped)
      ) {
        platform().ui.notify(
          "warning",
          `Checkpoint: skipped ${skipAnalysis.skipped.length} path(s) git cannot store (${skipAnalysis.skipped.join(", ")}). Checkpoint created without them.`,
        );
      }

      let parent = "";
      if (facts !== undefined) {
        parent = facts.head;
      } else {
        try {
          parent = git(["rev-parse", "HEAD"], 3000);
        } catch {
          // Empty repo with no commits — checkpoint as parentless commit
        }
      }

      const commitMsg = `pi-checkpoint: ${origin}${label ? ` ${label}` : ""}`.replace(/\s+/g, " ");
      const parentArgs = parent ? ["-p", parent] : [];
      // `commit-tree` fails on a machine that has no git identity.
      const identity = ["-c", "user.name=pi-studio", "-c", "user.email=pi-studio@localhost"];
      stashSha = git(
        [...noCrlf, ...identity, "commit-tree", tree, ...parentArgs, "-m", commitMsg],
        10000,
      );
    } catch (e) {
      platform().ui.notify(
        "warning",
        `Checkpoint: failed to capture working tree (${e instanceof Error ? e.message : String(e)})`,
      );
      return undefined;
    }

    if (!stashSha) return undefined;

    const id = this.generateCheckpointId();
    const ref = `${CHECKPOINT_REF_PREFIX}${id}`;
    try {
      cp.execFileSync("git", ["update-ref", ref, stashSha], {
        cwd,
        encoding: "utf8",
        timeout: 5000,
        stdio: "pipe",
      });
    } catch (e) {
      platform().ui.notify(
        "warning",
        `Checkpoint: failed to record ref (${e instanceof Error ? e.message : String(e)})`,
      );
      return undefined;
    }

    const { headSha, branchName } =
      facts === undefined
        ? this.getHeadAndBranch(cwd)
        : { headSha: facts.head, branchName: facts.branch };
    const record: Checkpoint = {
      id,
      ref,
      stashSha,
      label,
      origin,
      entryId: opts?.attribution?.entryId ?? this.getCurrentTailEntryId(),
      sessionId: opts?.attribution?.sessionId ?? this.host.activeSession?.sessionId ?? "",
      sessionName: opts?.attribution?.sessionName ?? this.host.activeSession?.sessionName,
      isPreRestore: origin === "auto" && label === "pre-restore" ? true : undefined,
      headSha,
      branchName,
      createdAt: Date.now(),
      repoRoot: this.host.getGitRepoRoot(cwd),
      gitCommonDir: facts?.commonDir ?? gitCommonDirOf(cwd),
    };
    this.checkpoints.push(record);
    this.gcCheckpoints(record);
    await this.saveCheckpoints();
    this.host.pushState();
    this.host.refreshTreeIfOpen();
    return record;
  }

  /**
   * Enforce the per-origin limits on the work tree `added` was just made in. The limit counts the
   * records of that `repoRoot` only (not the whole workspace, and not the git common directory the
   * work trees share): `added` is the only record that grew a group, so no other group can be over
   * its limit. Each dropped ref is deleted in the git directory its own record names.
   */
  private gcCheckpoints(added: Checkpoint): void {
    const enforce = (origin: "manual" | "auto", limit: number | "unlimited") => {
      if (limit === "unlimited") return;
      const list = this.checkpoints
        .filter((c) => c.origin === origin && sameRepoRoot(c.repoRoot, added.repoRoot))
        .sort((a, b) => a.createdAt - b.createdAt);
      const drop = list.length - limit;
      if (drop <= 0) return;
      const toDrop = new Set(list.slice(0, drop).map((c) => c.id));
      const remaining: Checkpoint[] = [];
      for (const c of this.checkpoints) {
        if (toDrop.has(c.id)) {
          this.deleteRef(c);
        } else {
          remaining.push(c);
        }
      }
      this.checkpoints = remaining;
    };
    enforce("auto", this.getCheckpointLimit("autoLimit"));
    enforce("manual", this.getCheckpointLimit("manualLimit"));
  }

  /**
   * Show the change a checkpoint made, from it to the next checkpoint of its session or to the
   * working tree. `origin` is the face that asked. A face of VS Code gets the diff editor, and so
   * does any caller with no face (the dashboard). A browser page cannot open one, so it gets the
   * unified diff as text (`diff_view`), when the host can read it. The file list, and the notices
   * for what has no diff, are the same either way.
   */
  async showCheckpointDiff(
    checkpointId: string,
    pathFilter?: string,
    origin?: SurfaceId,
  ): Promise<void> {
    if (!this.isCheckpointEnabled()) return;

    const target = this.checkpoints.find((c) => c.id === checkpointId);
    if (!target) {
      platform().ui.notify("info", "Checkpoint not found");
      return;
    }

    // E1/E5: the ref must still exist, looked up in the git directory the record names (it may
    // have been GC'd or pruned externally, or its directory removed).
    const cp = require("child_process") as typeof import("child_process");
    const launch = this.refGit(target);
    let refExists = false;
    if (typeof launch !== "string") {
      try {
        cp.execFileSync("git", [...launch.args, "rev-parse", "--verify", "--quiet", target.ref], {
          cwd: launch.cwd,
          encoding: "utf8",
          timeout: 5000,
          stdio: ["ignore", "pipe", "ignore"],
        });
        refExists = true;
      } catch {}
    }
    if (!refExists) {
      platform().ui.notify("info", "Checkpoint no longer available in this workspace.");
      return;
    }
    // The diff runs in the work tree the record was made in. When that is the work tree the
    // asking session works in, the session's own working place is used (an unbound session keeps
    // the window's cwd); otherwise the record's own work tree, if it is still there, in git's
    // spelling (a path the viewer builds file URIs from). A `stopped` session still reads the
    // diff of a record whose work tree exists: the diff only reads.
    const asker = origin === undefined ? undefined : this.host.originSession(origin)?.sessionId;
    const wp = this.workplaceFor(asker);
    let cwd: string | undefined;
    if (wp.kind === "dir" && sameRepoRoot(target.repoRoot, this.host.getGitRepoRoot(wp.cwd))) {
      cwd = wp.cwd;
    } else if (target.repoRoot !== undefined) {
      cwd = liveWorkTreeRoot(target.repoRoot);
    }
    if (cwd === undefined) {
      platform().ui.notify(
        "info",
        target.repoRoot === undefined
          ? "This checkpoint has no recorded worktree."
          : "The worktree of this checkpoint no longer exists.",
      );
      return;
    }
    if (!cwd) return;
    // The record's ref must resolve in the repo git sees from this directory (a path that was
    // removed and made into another repo has the same root but not the ref).
    if (this.refResolvesIn(cwd, target.ref) !== true) {
      platform().ui.notify("info", "Checkpoint no longer available in this workspace.");
      return;
    }

    // The next checkpoint is the session's next record in the same work tree: records of one
    // session can come from several work trees, whose trees are not comparable with each other.
    const sameSession = this.checkpoints
      .filter((c) => c.sessionId === target.sessionId && sameRepoRoot(c.repoRoot, target.repoRoot))
      .sort((a, b) => a.createdAt - b.createdAt);
    const idx = sameSession.findIndex((c) => c.id === checkpointId);
    const next = idx >= 0 ? sameSession[idx + 1] : undefined;

    const viewer = this.host.diffViewer;
    const textOrigin =
      origin !== undefined && viewer.readText !== undefined && this.host.isBrowserOrigin(origin)
        ? origin
        : undefined;
    // A page's diff against the working tree is read without the user's git filters, so it is
    // shown for one file at a time, and not for a file that has a filter. Both are decided before
    // the working tree is read, which is what would run a filter.
    const textOfWorkdir = textOrigin !== undefined && next === undefined;
    if (textOfWorkdir && this.refusesWorkdirText(cwd, pathFilter)) return;

    let entries = textOfWorkdir
      ? viewer.list(cwd, target, next, { withoutFilters: true })
      : viewer.list(cwd, target, next);
    if (pathFilter) {
      const normalized = normalizeRelativePath(cwd, pathFilter);
      entries = entries.filter((e) => e.path === normalized);
    }

    if (entries.length === 0) {
      platform().ui.notify(
        "info",
        pathFilter ? `No changes for ${pathFilter}` : "No changes in this checkpoint",
      );
      return;
    }

    const labelHint = target.label ? `: ${target.label}` : "";
    const title = next
      ? `Checkpoint diff${labelHint} → next checkpoint`
      : `Checkpoint diff${labelHint} → working tree`;

    if (textOrigin !== undefined) {
      let result: CheckpointTextDiff | undefined;
      try {
        result = await viewer.readText?.(
          cwd,
          target,
          next,
          pathFilter ? entries.map((e) => e.path) : undefined,
        );
      } catch {
        result = undefined;
      }
      if (!result) {
        platform().ui.notify("warning", "Could not read the checkpoint diff.");
      } else if (result.text === "") {
        platform().ui.notify(
          "info",
          pathFilter ? `No changes for ${pathFilter}` : "No changes in this checkpoint",
        );
      } else {
        this.host.postEvent(
          { to: "surface", surfaceId: textOrigin },
          {
            kind: "diff_view",
            title: pathFilter ? `${title} — ${entries.map((e) => e.path).join(", ")}` : title,
            text: result.text,
            truncated: result.truncated,
          },
        );
      }
      return;
    }

    if (entries.length === 1) {
      const only = entries[0];
      if (only) await this.host.diffViewer.openSingle(only, `${title} — ${only.path}`);
    } else {
      await this.host.diffViewer.openMulti(entries, title);
    }
  }

  /**
   * Whether a page may not be shown the change of `pathFilter` against the working tree, in which
   * case it has been told why. A page's diff is read without the user's git filters. It is shown
   * for one file at a time, which is all the page asks for, and not for a file that has a git
   * filter attribute: the checkpoint holds that file as its filter stored it, and the file on disk
   * would be compared with it as it is. The attribute is read before the working tree is, as
   * reading the working tree is what runs a filter.
   */
  private refusesWorkdirText(cwd: string, pathFilter: string | undefined): boolean {
    if (!pathFilter) {
      platform().ui.notify(
        "info",
        "Checkpoint diff against the working tree is shown for one file at a time.",
      );
      return true;
    }
    const filtered = this.host.diffViewer.filteredPaths?.(cwd, [
      normalizeRelativePath(cwd, pathFilter),
    ]);
    if (filtered === undefined) {
      platform().ui.notify(
        "warning",
        "Could not check the git filter attributes, so no diff is shown.",
      );
      return true;
    }
    if (filtered.length > 0) {
      platform().ui.notify(
        "info",
        `No diff for ${filtered.join(", ")}: a git filter applies (.gitattributes), and the checkpoint holds the filtered content, which cannot be compared with the working tree without running the filter.`,
      );
      return true;
    }
    return false;
  }

  /**
   * Restore the working tree to checkpoint `id`. `originSessionId` is the session whose face the
   * checkpoint menu was opened from: the pre-restore snapshot is attributed to it, the restore
   * notice is appended to it, the confirmation is addressed to it and the faces showing it are
   * repainted. Omitted, everything falls back to the active session and the host's default push.
   */
  async restoreCheckpoint(id: string, originSessionId?: string): Promise<void> {
    if (!this.isCheckpointEnabled()) return;
    const target = this.checkpoints.find((c) => c.id === id);
    if (!target) {
      platform().ui.notify("warning", "Checkpoint not found");
      return;
    }
    // The restore, its safety snapshot and `git clean -fd` all run in the working place of the
    // session the menu was opened for (its bound worktree B, so the clean covers all of B, or the
    // window's cwd for a session with no binding), decided once here.
    const wp = this.workplaceFor(originSessionId);
    if (wp.kind === "stopped") {
      platform().ui.notify(
        "warning",
        `Checkpoint not restored: this session's worktree ${wp.root ?? "(unknown)"} is not available.`,
      );
      return;
    }
    const cwd = wp.cwd;
    if (!cwd) return;
    // A restore rewrites the work tree: none where the access rules do not let it be written.
    const unwritable = this.unwritablePlace(cwd);
    if (unwritable) {
      this.notifyUnwritablePlace("restored", cwd, unwritable);
      return;
    }
    // A record of another work tree shares the ref namespace but not the tree: restoring it here
    // would write its files into this work tree. Stop before the safety snapshot and `clean -fd`.
    // The root of `cwd` is asked once for everything up to the question, which runs without an
    // `await` in between. The map holds the roots of the other chats' cwds for the question.
    const hereRoot = this.host.getGitRepoRoot(cwd);
    const rootsByCwd = new Map<string, string | undefined>([[cwd, hereRoot]]);
    const rootOf = (c: string): string | undefined => {
      if (!rootsByCwd.has(c)) rootsByCwd.set(c, this.host.getGitRepoRoot(c));
      return rootsByCwd.get(c);
    };
    if (!sameRepoRoot(target.repoRoot, hereRoot)) {
      platform().ui.notify(
        "warning",
        `Checkpoint belongs to another worktree (${target.repoRoot ?? "unknown"}); restore it from a session working there.`,
      );
      return;
    }
    // The same root does not mean the same repo (a removed path can be made into another one):
    // stop when git says the ref is not there, before `clean -fd` removes anything. When git
    // cannot answer at all, the restore goes on as it did before this check, and fails visibly.
    if (this.refResolvesIn(cwd, target.ref) === false) {
      platform().ui.notify("warning", "Checkpoint no longer available in this worktree.");
      return;
    }

    // A repository that holds other repositories and tracks no files is not restored (and no
    // checkpoint of it is taken, see `createCheckpoint`): the repositories inside it would stay as
    // they are while the files around them were reset.
    const refusedRoot = this.refusalForRepoShape(cwd, target.ref);
    if (refusedRoot !== undefined) {
      this.notifyRestoreRefused(refusedRoot);
      return;
    }

    const labelOrIso = target.label ?? new Date(target.createdAt).toISOString();
    const isUndo = isPreRestoreCheckpoint(target);

    // Step 0: say what the restore changes and ask. The work tree is not just this session's: the
    // restore returns all of it, including what other tabs, windows, editors and tools wrote since.
    // The work tree as it is now is written into a tree (no ref, no record), compared with the
    // checkpoint's, and the question names the paths that differ. Nothing is created or deleted
    // before the answer, so Cancel, or closing the question, leaves everything as it was. With no
    // path to change there is nothing to ask about; when the paths cannot be listed the question
    // says so and still asks.
    const currentTree = this.captureWorkTreeTree(cwd);
    const planned =
      currentTree === undefined ? undefined : this.listChangedPaths(cwd, currentTree, target.ref);
    let waitedForAnswer = false;
    if (planned === undefined || planned.total > 0) {
      waitedForAnswer = true;
      const root = hereRoot ?? cwd;
      // U-O6 site 4/6: owner = the session the menu was opened for. The list of the paths the
      // restore changes.
      const answer = await this.host.confirmViaWebView(
        buildRestoreQuestion({
          undo: isUndo,
          root,
          cwd,
          label: labelOrIso,
          changes: planned,
          otherChats: this.countOtherChats(hereRoot, originSessionId, rootOf),
        }),
        ["Restore", "Cancel"],
        undefined,
        originSessionId,
      );
      if (answer !== "Restore") {
        platform().ui.notify("info", "Checkpoint restore cancelled.");
        return;
      }
      // The access rules may have changed while the question was open.
      const unwritableNow = this.unwritablePlace(cwd);
      if (unwritableNow) {
        this.notifyUnwritablePlace("restored", cwd, unwritableNow);
        return;
      }
    }

    // Step 1: dirty-tree protection — capture current state as auto checkpoint, after the answer
    // so what was written while the question was open is in it.
    // Use a static label (no cascading) so restoring repeatedly doesn't accumulate
    // "pre-restore: pre-restore: ..." prefixes.
    //
    // SKIP this when the target itself is a pre-restore checkpoint — the user is
    // "undoing" the prior restore, so creating yet another pre-restore would just
    // recurse. The current pre-restore already represents the pre-restore-X state.
    let safetyRef: string | undefined;
    if (!isUndo) {
      // Safety snapshot before a destructive restore. Bypass the auto-declined gate
      // (D3): this protects the user's current work, not a periodic auto-checkpoint.
      const snapshot = await this.createCheckpoint("auto", "pre-restore", {
        bypassAutoDecline: true,
        attribution: this.attributionFor(originSessionId),
        workplace: wp,
      });
      // If the snapshot could not be created, restoring would overwrite the working
      // tree and `git clean -fd` would delete untracked files with NO backup. Stop
      // unless the user explicitly accepts the data loss (H5).
      if (!snapshot) {
        // The work tree may have gained a repository while the question was open: the snapshot
        // is then refused (silently, see `noteRefusedCheckpoint`), and a restore of that shape
        // is refused rather than offered without a backup.
        const refusedNow = this.refusalForRepoShape(cwd, target.ref);
        if (refusedNow !== undefined) {
          this.notifyRestoreRefused(refusedNow);
          return;
        }
        // A snapshot the access rules refused is not offered to go on without: the restore would
        // write where the rules do not allow it.
        const unwritableNow = this.unwritablePlace(cwd);
        if (unwritableNow) {
          this.notifyUnwritablePlace("restored", cwd, unwritableNow);
          return;
        }
        waitedForAnswer = true;
        // U-O6 site 5/6: owner = the session the menu was opened for. This
        // pre-restore snapshot passes `bypassAutoDecline: true` above, so
        // `ensureGitRepo`'s `origin === "auto" && !bypassAutoDecline` branch
        // (site 1/6) is never entered here; this dialog is the restore's own.
        const proceed = await this.host.confirmViaWebView(
          "Could not create a pre-restore safety checkpoint. Restoring will overwrite the working tree and permanently delete untracked files, with no backup. Continue anyway?",
          ["Restore without backup", "Cancel"],
          undefined,
          originSessionId,
        );
        if (proceed !== "Restore without backup") {
          platform().ui.notify("warning", "Checkpoint restore cancelled (no safety snapshot).");
          return;
        }
      }
      safetyRef = snapshot?.ref;
    }

    // The paths this restore changes, counted now, before anything is touched: the work tree as it
    // is (the safety snapshot just taken, else the work tree written again now when a question was
    // open, else the tree written before) against the checkpoint. The index is read here too, and
    // `git reset` below rewrites it. A work tree that cannot be written again is not counted from
    // the older tree: the number would not be the paths this restore changes.
    const countFrom = safetyRef ?? (waitedForAnswer ? this.captureWorkTreeTree(cwd) : currentTree);
    const changed =
      countFrom === undefined ? undefined : this.listChangedPaths(cwd, countFrom, target.ref);

    const cp = require("child_process") as typeof import("child_process");

    // Step 2: restore working tree from ref.
    //
    // The checkpoint ref is a plain commit whose tree contains the FULL working
    // tree state at creation time (tracked + previously-untracked, all unified).
    //   1. remove all untracked files
    //   2. `git checkout --no-overlay <ref> -- :/` — sets index + worktree to the
    //      checkpoint tree exactly. `--no-overlay` is the key flag: default checkout
    //      only adds/updates files in the target tree but DOES NOT remove tracked
    //      files that exist in worktree but not in the target tree. With
    //      --no-overlay, paths absent from target are removed from index + worktree.
    //   3. `git reset` — unstage so files appear as plain working-tree changes
    //      relative to HEAD (matches the original "dirty" state at checkpoint time).
    // Collect swallowed failures so the restore can still proceed (behavior
    // preserved) but the user is told when a step silently failed (fail-visible).
    const restoreWarnings: RestoreWarning[] = [];
    try {
      cp.execFileSync("git", ["clean", "-fd"], {
        cwd,
        encoding: "utf8",
        timeout: 10000,
        stdio: "pipe",
      });
    } catch (e) {
      restoreWarnings.push({ step: "git clean -fd", consequence: "untracked files may remain" });
      console.warn("[checkpoint] git clean -fd failed during restore:", e);
    }
    try {
      cp.execFileSync("git", ["checkout", "--no-overlay", target.ref, "--", ":/"], {
        cwd,
        encoding: "utf8",
        timeout: 30000,
        stdio: "pipe",
      });
    } catch (e) {
      platform().ui.notify(
        "warning",
        `Failed to restore checkpoint: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    try {
      cp.execFileSync("git", ["reset"], { cwd, encoding: "utf8", timeout: 5000, stdio: "pipe" });
    } catch (e) {
      restoreWarnings.push({
        step: "git reset",
        consequence: "restored changes may remain staged in the index",
      });
      console.warn("[checkpoint] git reset failed during restore:", e);
    }

    // Step 3: the diffStat is the paths the restore changed, counted before it ran (from the work
    // tree as it was to the checkpoint). Undefined when they could not be listed: no number is
    // recorded then, not a 0.
    const diffStat = changed && {
      added: changed.created.length,
      modified: changed.changed.length,
      deleted: changed.deleted.length,
      total: changed.total,
    };
    const filesChanged = diffStat
      ? `Files changed: ${diffStat.total} (added ${diffStat.added}, modified ${diffStat.modified}, deleted ${diffStat.deleted})`
      : "Files changed: unknown";

    // Step 4: inject CustomEntry — LLM context excluded by SDK (buildSessionContext ignores type:"custom")
    const sm = this.sessionFor(originSessionId)?.sessionManager;
    if (sm) {
      const body = isUndo
        ? `[checkpoint:restored] Restore undone — working tree returned to its pre-restore state.\n${filesChanged}`
        : `[checkpoint:restored] Working tree restored to "${labelOrIso}".\n${filesChanged}`;
      try {
        (sm as any).appendCustomEntry("checkpoint_restored", {
          subkind: "checkpoint_restored",
          checkpointId: target.id,
          label: target.label,
          restoredAt: Date.now(),
          ...(diffStat ? { diffStat } : {}),
          body,
        });
      } catch (e) {
        console.warn("[checkpoint] appendCustomEntry failed:", e);
      }
    }

    const notice = buildRestoreNotice(diffStat?.total, restoreWarnings);
    if (notice.level === "warning") {
      platform().ui.notify("warning", notice.message);
    } else {
      platform().ui.notify("info", notice.message);
    }
    this.repaintSession(originSessionId, true);
    this.host.refreshTreeIfOpen();
  }

  /** Session `sessionId` names (the active one when omitted); undefined once it is unregistered. */
  private sessionFor(sessionId: string | undefined): AgentSession | undefined {
    if (sessionId === undefined) return this.host.activeSession;
    return this.host.sessionRegistry.get(sessionId)?.session;
  }

  /** Attribution of a checkpoint to `sessionId` (undefined: the createCheckpoint default, the active session). */
  private attributionFor(
    sessionId: string | undefined,
  ): { sessionId: string; sessionName?: string; entryId: string } | undefined {
    if (sessionId === undefined) return undefined;
    const session = this.sessionFor(sessionId);
    return {
      sessionId,
      sessionName: session?.sessionName,
      entryId: this.getTailEntryId(session),
    };
  }

  /**
   * Repaint the faces that show `sessionId` with that session's own state (and messages). Without
   * a session id, fall back to the host's no-argument push (last-focused face, active session).
   */
  private repaintSession(sessionId: string | undefined, withMessages: boolean): void {
    if (sessionId === undefined) {
      this.host.pushState();
      if (withMessages) this.host.pushMessages();
      return;
    }
    const target: PostTarget = { to: "session", sessionId };
    this.host.pushState(target, sessionId);
    if (withMessages) this.host.pushMessages(target, sessionId);
  }

  /**
   * Show a picker for the given checkpoint ids; routes by session ownership. `origin` is
   * the surface the checkpoint mark was clicked on. The session that surface shows is "this
   * session" for the classification and owns the picker (it appears on that surface, not on
   * the face of the global active session); "open" also follows to the opened session from it.
   * Only the records made in that session's work tree are offered for restore, diff and open;
   * those whose work tree is gone are offered apart, to delete only.
   */
  async openCheckpointMenu(checkpointIds: string[], origin: SurfaceId): Promise<void> {
    // Re-validate before showing — refs may have been deleted externally
    // (e.g. user wiped .git and re-init'd) since loadCheckpoints last ran.
    this.validateCheckpoints();
    const originSessionId = this.host.originSession(origin)?.sessionId;
    const currentSessionId = originSessionId ?? "";
    // The menu lists what belongs to the work tree of the session it was opened for. Records of
    // another work tree that still exists are not this session's to restore, so they are left out;
    // records whose work tree is gone are offered apart (below). A session whose binding is
    // stopped has no work tree.
    const wp = this.workplaceFor(originSessionId);
    const wpRoot = wp.kind === "dir" ? this.host.getGitRepoRoot(wp.cwd) : undefined;
    const inThisTree = (c: Checkpoint): boolean =>
      wp.kind === "dir" && sameRepoRoot(c.repoRoot, wpRoot);
    const idSet = new Set(checkpointIds);
    const asked = this.checkpoints.filter((c) => idSet.has(c.id));
    const attached = asked.filter(inThisTree).sort((a, b) => b.createdAt - a.createdAt); // newest first
    // Work trees that no longer exist: collected from every record, not only the asked ones. The
    // ref may be the only copy of what was uncommitted there, so these are never removed on their
    // own; the user may delete one, and nothing else is offered for it.
    const gone = this.checkpoints
      .filter(
        (c) => !inThisTree(c) && c.repoRoot !== undefined && !nodeFsSync.existsSync(c.repoRoot),
      )
      .sort((a, b) => b.createdAt - a.createdAt);
    if (attached.length === 0 && gone.length === 0) {
      const elsewhere = [
        ...new Set(asked.map((c) => c.repoRoot).filter((r): r is string => r !== undefined)),
      ];
      if (asked.length > 0) {
        platform().ui.notify(
          "info",
          wp.kind === "stopped"
            ? "These checkpoints cannot be used: this session's worktree is not available."
            : `These checkpoints belong to another worktree${elsewhere.length > 0 ? ` (${elsewhere.join(", ")})` : ""}.`,
        );
      } else {
        platform().ui.notify("info", "No checkpoints found.");
      }
      return;
    }
    // Pre-resolve session paths for cross-session checkpoints (orphan detection)
    const sessionPathCache = new Map<string, string | null>();
    for (const c of attached) {
      if (c.sessionId === currentSessionId) continue;
      if (sessionPathCache.has(c.sessionId)) continue;
      sessionPathCache.set(c.sessionId, await this.host.getSessionPathById(c.sessionId));
    }

    const items: ListEntry[] = [];
    for (const c of attached) {
      const display = c.label ?? new Date(c.createdAt).toISOString();
      const ts = new Date(c.createdAt).toLocaleString();
      const isPreRestore = isPreRestoreCheckpoint(c);
      const baseDesc = `${c.origin} • ${ts}`;
      if (c.sessionId === currentSessionId) {
        if (isPreRestore) {
          items.push({
            id: `restore:${c.id}`,
            label: `Undo restore: snapshot at ${ts}`,
            description: `auto pre-restore • returns working tree to its state right before the prior restore`,
          });
          items.push({
            id: `delete:${c.id}`,
            label: `Delete: pre-restore snapshot (${ts})`,
            description: baseDesc,
          });
        } else {
          items.push({
            id: `restore:${c.id}`,
            label: `Restore: ${display}`,
            description: baseDesc,
          });
          items.push({ id: `delete:${c.id}`, label: `Delete: ${display}`, description: baseDesc });
        }
        items.push({
          id: `diff:${c.id}`,
          label: `Show diff: ${display}`,
          description: baseDesc,
        });
      } else {
        const sessionPath = sessionPathCache.get(c.sessionId) ?? null;
        const sessionLabel = c.sessionName ?? "(unnamed)";
        if (sessionPath) {
          // Cross-session: only allow opening source session, not direct restore/delete
          items.push({
            id: `open:${c.id}`,
            label: `Open session "${sessionLabel}" → ${display}`,
            description: `${baseDesc} • from another session`,
          });
        } else {
          // Orphan: source session file is gone — allow direct delete only
          items.push({
            id: `delete:${c.id}`,
            label: `Force delete: ${display}`,
            description: `${baseDesc} • orphan (session "${sessionLabel}" not found)`,
          });
        }
        items.push({
          id: `diff:${c.id}`,
          label: `Show diff: ${display}`,
          description: `${baseDesc} • from another session`,
        });
      }
    }

    for (const c of gone) {
      const display = c.label ?? new Date(c.createdAt).toISOString();
      items.push({
        id: `delete:${c.id}`,
        label: `Delete (worktree gone): ${display}`,
        description: `${c.repoRoot} • ref ${c.stashSha.slice(0, 7)}`,
        group: "Worktree gone",
      });
    }

    const choice = await this.host.selectViaWebView(
      "checkpoint-menu",
      "Checkpoint actions",
      items,
      undefined,
      originSessionId,
    );
    if (!choice) return;
    const sep = choice.indexOf(":");
    if (sep < 0) return;
    const action = choice.slice(0, sep);
    const id = choice.slice(sep + 1);
    if (action === "restore") {
      await this.restoreCheckpoint(id, originSessionId);
    } else if (action === "delete") {
      await this.deleteCheckpoint(id, originSessionId);
    } else if (action === "open") {
      await this.host.openSourceSession(id, origin);
    } else if (action === "diff") {
      await this.showCheckpointDiff(id);
    }
  }

  /**
   * Delete checkpoint `id`. `originSessionId`: the session whose face the menu was opened from
   * (for a force delete of an orphan, not the checkpoint's own session); it owns the confirmation
   * and is the one repainted. Omitted, the confirmation is ownerless and the push is the default.
   */
  async deleteCheckpoint(id: string, originSessionId?: string): Promise<void> {
    const idx = this.checkpoints.findIndex((c) => c.id === id);
    if (idx < 0) return;
    const target = this.checkpoints[idx]!;

    if (target.origin === "manual") {
      // U-O6 site 6/6: owner = the session the menu was opened for.
      const choice = await this.host.confirmViaWebView(
        `Delete checkpoint "${target.label ?? new Date(target.createdAt).toISOString()}"?`,
        ["Delete", "Cancel"],
        undefined,
        originSessionId,
      );
      if (choice !== "Delete") return;
    }

    this.deleteRef(target);
    this.checkpoints.splice(idx, 1);
    await this.saveCheckpoints();
    this.repaintSession(originSessionId, false);
    this.host.refreshTreeIfOpen();
  }

  private recordToolCheckpoint(sessionId: string, toolCallId: string, checkpointId: string): void {
    let map = this.toolCheckpointMaps.get(sessionId);
    if (!map) {
      map = new Map();
      this.toolCheckpointMaps.set(sessionId, map);
    }
    map.set(toolCallId, checkpointId);
    // U-O9: push unconditionally (the former `sessionId === active` guard is
    // gone). The diff-button map for a background session's tool calls now
    // reaches that session's own face(s), not just the active one.
    // U-R1: `sessionId` always names a real, registered session (the caller
    // walked the session registry to get here) but it may have no face open
    // right now. That is a normal outcome, not a misrouted push -- the map
    // is retained and resent when a face for it appears -- so this uses
    // `sessionIfShown` instead of `session` to avoid a spurious `deliver` warn.
    this.pushToolCheckpointMap(sessionId, { to: "sessionIfShown", sessionId });
  }

  /**
   * U-O9: `sessionId`/`target` are now explicit (were: `{to:"activeSurface"}`
   * against `this.host.activeSession`, ambient). The 3 call sites
   * (`rebuildToolCheckpointMapFromHistory` above, `recordToolCheckpoint`
   * above, and `chat-panel-provider.ts`'s `pushMessages`) already had the
   * real id/target in scope one line above the old ambient lookup — this
   * just stops discarding them.
   */
  pushToolCheckpointMap(sessionId: string, target: PostTarget): void {
    const map = this.toolCheckpointMaps.get(sessionId);
    const obj: Record<string, string> = {};
    if (map) {
      for (const [k, v] of map) obj[k] = v;
    }
    this.host.postEvent(target, { kind: "tool_checkpoint_map", map: obj });
  }
}
