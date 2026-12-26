import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { platform } from "../core/platform.ts";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as os from "node:os";
import * as nodePath from "node:path";
import { sharedWriteAllowed } from "../core/shared-host-policy.ts";
import {
  callJudge,
  isBundledToolingExemptCommand,
  type JudgeAccessRules,
  type ShellReviewResult,
  type ResponseFailureCause,
  type ShellDialect,
} from "./shell-review-core.ts";
import { readDecisionModelsSettings } from "./decision-models-settings.ts";
import {
  buildDeciderState,
  classifyShellReview,
  deciderFailureReason,
  deciderHits,
  deciderPublic,
  deciderServerNote,
  hitLine,
  parseDeciderSettings,
  ruleHits,
  SHELL_REVIEW_ROLE,
} from "./shell-review-decider.ts";
import { ADOPTED_PROFILE, deciderQuestions } from "./shell-review-questions.ts";
import {
  accessAllows,
  accessWorkTreeOf,
  coveringEntry,
  describeAccessSource,
  describeScratch,
  lexicalAccessPath,
  realAccessPath,
  resolveAccess,
  scratchForDisplay,
  strictestAccess,
  type AccessDecision,
  type AccessLevel,
  type CompiledAccessRoot,
  type RequiredAccess,
} from "./access-rules.ts";
import {
  PREPASS_MAX_INPUT_CHARS,
  prepassFloorReason,
  type ExecDir,
  type PrepassResult,
  type Word,
} from "./bash-prepass.ts";
import {
  evaluateSharedHostFloor,
  isOwnScratchScriptRun,
  isScratchConfined,
  type SharedHostFloorConfig,
} from "./shared-host-floor.ts";
import { authorizedTaskflowPath } from "./shared-taskflow-view.ts";
import type {
  CheckpointBridge,
  CheckpointEnsureFailReason,
  CheckpointOutlook,
} from "../checkpoint-manager.ts";
import { collectGitState, formatGitStateForPrompt, type RepoGitState } from "./git-state.ts";
import {
  isDevicePath,
  normalizeMsysPath,
  parseCygdrivePrefix,
  parseMountOutput,
  type MountEntry,
} from "./msys-path.ts";
import { expandToolPath } from "./tool-path.ts";
import {
  defaultWorktreeFsIo,
  isPathWithin,
  isSamePath,
  type WorktreeFsIo,
} from "./worktree-binding-core.ts";
import type { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";
import type { SandboxMode } from "./workspace-sandbox.ts";

const execFileAsync = promisify(execFile);

// ----------------------------------------------------------------------------
// Shell review (LLM-based path extraction + irreversibility judgment — design F2/F3/D7)
//
// Split out of workspace-sandbox.ts (2026-08-01). The extension id
// (`local:workspace-sandbox`) and the config keys (`pi.workspaceSandbox.shellReview*`)
// are unchanged — this is a module split only. `isPathAllowed` is injected rather
// than imported so this module stays a leaf: workspace-sandbox.ts imports
// reviewShellCommand from here, and the only dependency in the other direction is
// the erased `import type SandboxMode`.
//
// Irreversibility axis: extractPathsViaLLM also returns a verdict (ok /
// irreversible / undetermined) and a user-facing reason, informed by git state
// collected via ./git-state.ts. See reviewShellCommand for the paths → verdict
// evaluation order and the irreversible/undetermined confirm-with-user UX.
//
// Further split (same day): the vscode-independent judging logic (the system
// prompts, extractPathsViaLLM, and the ShellVerdictKind/ShellReviewResult types)
// now lives in ./shell-review-core.ts, a leaf module with no `vscode` import
// (same shape as ./git-state.ts). This file re-exports that surface unchanged
// below and keeps only the host-dependent orchestration: review-model
// resolution from config, git-state collection, and the user confirmation
// dialog.
//
// Two engines judge a command, chosen per command by `pi.workspaceSandbox.shellReviewEngine`:
// `llm` (the judge above) and `decider` (a decider server answers the questions of
// ./shell-review-questions.ts; the request, settings check, threshold and reason lines are in
// ./shell-review-decider.ts). Both share the stages before the engine's own work
// (reviewShellFront); each engine keeps its own back half (reviewWithJudge, reviewWithDecider).
// ----------------------------------------------------------------------------

export { extractPathsViaLLM } from "./shell-review-core.ts";
export type {
  JudgeAccessRules,
  ShellReviewResult,
  ShellVerdictKind,
  ShellDialect,
} from "./shell-review-core.ts";

/** `isPathAllowed` from workspace-sandbox.ts, injected to keep this module a leaf. */
export type PathAllowedFn = (filePath: string, cwd: string, allowedRoots: string[]) => boolean;

/**
 * The tool's working place for a session bound to a worktree. `readout` answers where the
 * session's tools run (B when bound, else `ctx.cwd`); `exemptionCommand` is the command without
 * the line that moves the shell into B, the same string a session with no binding would be
 * judged on. The caller passes it as the pre-pass input, which the bundled-tooling exemption
 * is judged on.
 */
export interface ShellReviewWorkplace {
  readout: Pick<WorktreeBindingRegistry, "toolWorkplace">;
  exemptionCommand?: string;
}

export interface MsysMountInfo {
  mounts: MountEntry[];
  cygdrivePrefix: string;
}

/**
 * The deterministic parse layer (./bash-prepass.ts) for one bash command. `input` is the
 * command without the host's worktree line, with `shellCommandPrefix` in front when there is
 * one: `withShellCommandPrefix(stripShellPreamble(command, "bash", B), prefix)`. `run` parses
 * it; the caller owns its logging of an unavailable parser.
 */
export interface ShellReviewPrepass {
  input: string;
  run: (input: string) => Promise<PrepassResult>;
}

/** A shared host's settings for the review: the floor's, and the places no member path may reach. */
export interface SharedHostReviewConfig extends SharedHostFloorConfig {
  /** The closed directories and the agent directory (`ShellAccessCheckInput.sharedPaths.closedPlaces`). */
  closedPlaces: readonly string[];
}

export interface ReviewShellCommandOptions {
  /** The string the engine reviews: what the shell runs, `shellCommandPrefix` and worktree line included. */
  command: string;
  /** The tool call's own `command` input, without the prefix or the worktree line. */
  rawCommand: string;
  toolName: string;
  toolCallId: string;
  allowedRoots: string[];
  // S1 (2026-08-07, bashreview-exempt-bundled-tooling.md): the host's own
  // bundled-tooling install dir(s) — bundledToolingRoots(), workspace-sandbox.ts.
  // Deliberately SEPARATE from allowedRoots: the exemption authorizes the
  // TOOL's identity, not "any command whose path resolves inside allowedRoots"
  // (which also contains every workspace folder — using allowedRoots here
  // would wrongly exempt an ordinary in-workspace script).
  bundledRoots: string[];
  mode: SandboxMode;
  ctx: ExtensionContext;
  isPathAllowed: PathAllowedFn;
  // Which built-in tool raised this call (powershell-tool-guard-coverage.md
  // §3.1/§3.2). Selects the judge's system prompt or the dialect of the decider's questions AND
  // decides whether the MSYS path-dialect layer and the pre-pass below may run at all.
  dialect: ShellDialect;
  // MSYS path-dialect normalization (layer 2, R-L2/R-M1). Undefined on
  // non-win32 or when the caller never started a fetch (shellReview off) —
  // both cases mean "nothing to normalize", so the loop below falls back to
  // today's behavior (raw judge-extracted path straight into isPathAllowed).
  // Never passed for dialect "powershell" — see the guard below.
  mountInfoPromise?: Promise<MsysMountInfo | null>;
  // Where the command runs when the session is bound to a worktree. Omitted → `ctx.cwd`.
  worktree?: ShellReviewWorkplace;
  // The parse layer. bash only (tree-sitter-bash parses PowerShell text as valid bash);
  // omitted → the engine decides alone, as when the parser is unavailable.
  prepass?: ShellReviewPrepass;
  // Git Checkpoint bridge (main session only). Omitted → the review runs as without Checkpoint:
  // no fact is given to the engine and nothing is taken before an allow. bash only: the bridge
  // classifies `rawCommand` with the bash patterns.
  checkpoint?: CheckpointBridge;
  /**
   * The access rules the engine is told about: forwarded to `callJudge` as its `access`, or given
   * to the decider's questions (`DeciderPublic.rules`). Omitted:
   * `judgeAccessRulesFromRoots(accessRoots)` when `accessRoots` has rules in effect, else none, and
   * the judge then gets contract v1, unchanged (the decider, no read-only or no-access questions).
   * Given: contract v2, and a response without valid `reads` / `restricted` blocks like any other
   * malformed response.
   */
  judgeAccess?: JudgeAccessRules;
  /**
   * The access rules in effect for every workspace root (the reader's result for this call). When
   * some root has rules (`file` set), the command is judged against them after the allowed-roots
   * check (`checkShellAccess`); otherwise, and when omitted, nothing is decided by access rules.
   */
  accessRoots?: readonly CompiledAccessRoot[];
  /** The file system the access rules read to find worktrees. Omitted → the real one. */
  accessIo?: WorktreeFsIo;
  /**
   * Set on a shared host (untrusted users). The command goes through the shared-host floor
   * (./shared-host-floor.ts) before the engine's own work (the model, its auth and the judge, or
   * the decider): a deterministic deny without a dialog, and a parse that is missing or failed
   * denies too. The one `view_progress.py` invocation the floor names skips the engine after the
   * path checks. No Git state is collected,
   * and the bundled-tooling exemption and the Git Checkpoint bridge are not used. Omitted: normal
   * operation, unchanged.
   */
  sharedHost?: SharedHostReviewConfig;
}

/**
 * The access rules the judge is told about, from the rules in effect (`AccessRulesReader`), or
 * `undefined` when no root has rules in effect (`file` set), which keeps the judge on contract v1.
 * Each path is the root as given joined with the rule's path, `/`-separated, as the system prompt's
 * access rules section spells it. List each lexical path once, at the strictest of the roots'
 * longest matches. A write entry is relevant only inside a restricted path. This describes the
 * explicit rules; the host still checks each actual target with `resolveAccess`.
 */
export function judgeAccessRulesFromRoots(
  roots: readonly CompiledAccessRoot[],
): JudgeAccessRules | undefined {
  const ruled = roots.filter((root) => root.file !== undefined);
  if (ruled.length === 0) return undefined;
  const levels = new Map<string, { access: AccessLevel; shown: string }>();
  for (const root of ruled) {
    for (const entry of root.entries) {
      const seen = levels.get(entry.path);
      if (seen) {
        seen.access = strictestAccess(seen.access, entry.access);
        continue;
      }
      let access = entry.access;
      for (const other of ruled) {
        if (other === root || !isPathWithin(entry.path, other.key)) continue;
        access = strictestAccess(access, coveringEntry(other, entry.path)?.access ?? "write");
      }
      const shown = nodePath.join(root.root, ...entry.rulePath.split("/")).replace(/\\/g, "/");
      levels.set(entry.path, { access, shown });
    }
  }
  const noAccess: string[] = [];
  const readOnly: string[] = [];
  const writable: string[] = [];
  const restricted = [...levels.keys()].filter((p) => levels.get(p)?.access !== "write");
  for (const [path, { access, shown }] of levels) {
    if (access === "none") noAccess.push(shown);
    else if (access === "read") readOnly.push(shown);
    else if (restricted.some((r) => isPathWithin(path, r))) writable.push(shown);
  }
  return { noAccess, readOnly, writable };
}

const MOUNT_OUTPUT_SEPARATOR = "---pi-studio-mount-p---";
const MOUNT_FETCH_TIMEOUT_MS = 5000;

/**
 * Fetch this session's MSYS mount table by running `mount` and `mount -p`
 * THROUGH THE RESOLVED SHELL ITSELF (2026-08-07_sandbox-msys-path-dialect.md
 * survey finding, R-M1/R-L2): `mount.exe` lives at
 * `<gitroot>/usr/bin/mount.exe`, which is NOT on the `<gitroot>/bin/` shim
 * path pi's `getShellConfig` resolution prefers (measured 2026-08-07: that
 * directory holds only bash.exe/git.exe/sh.exe) — a relative-path search
 * from the resolved bash.exe would miss it for exactly the install layout pi
 * resolves first. Running `mount` as a bash builtin via `-c` sidesteps that
 * entirely: whatever shell actually runs bash commands resolves its own
 * `mount`, so there is no separate "find mount.exe" problem to solve.
 *
 * Called LAZILY — on the first bash `tool_call` that actually reaches the
 * review, not at extension-factory time (implementation review M1). The
 * caller memoizes the returned Promise for the rest of the session, so this
 * still spawns at most once per session and is never re-spawned per command
 * (the F4 constraint that motivated hoisting `deriveShellFacts` is about
 * per-turn work, which memoization already satisfies). Deliberately NOT
 * eager: `shellPath` can come from `pi.shellPath`, which VS Code resolves
 * through workspace settings (`.vscode/settings.json`) — starting that
 * binary at session-construction time would run a repo-supplied executable
 * before the agent ever asks for bash. Lazy also skips the spawn entirely
 * when shell-guard blocks every bash call anyway (it runs first — see the
 * registration-table ordering comment), where the result could never be used.
 *
 * Returns null on ANY failure (spawn error, timeout, missing separator,
 * unparseable mount table, missing cygdrive-prefix row) — the caller treats
 * null as "cannot verify this session's path dialect" and blocks bash
 * (R-M1/decision 5, fail-closed). Every null path logs its specific cause
 * first (implementation review M2): the block the user sees is generic, so
 * without these the reason a given machine mount-blocks is unrecoverable.
 * Matches this module's existing fail-closed logging (see resolveReviewModel
 * / auth / provider branches in reviewShellCommand).
 */
export async function fetchMsysMountInfo(shellPath: string): Promise<MsysMountInfo | null> {
  try {
    const { stdout } = await execFileAsync(
      shellPath,
      ["-c", `mount; echo ${MOUNT_OUTPUT_SEPARATOR}; mount -p`],
      { timeout: MOUNT_FETCH_TIMEOUT_MS, windowsHide: true },
    );
    const sepIdx = stdout.indexOf(MOUNT_OUTPUT_SEPARATOR);
    if (sepIdx === -1) {
      console.warn(
        "[shell-review] mount probe output missing the separator (shell=%s) — bash will be blocked",
        shellPath,
      );
      return null;
    }
    const mounts = parseMountOutput(stdout.slice(0, sepIdx));
    const cygdrivePrefix = parseCygdrivePrefix(
      stdout.slice(sepIdx + MOUNT_OUTPUT_SEPARATOR.length),
    );
    if (!mounts) {
      console.warn(
        "[shell-review] could not parse a Windows mount table from `mount` (shell=%s) — bash will be blocked",
        shellPath,
      );
      return null;
    }
    if (cygdrivePrefix === null) {
      console.warn(
        "[shell-review] could not read the cygdrive prefix from `mount -p` (shell=%s) — bash will be blocked",
        shellPath,
      );
      return null;
    }
    return { mounts, cygdrivePrefix };
  } catch (err) {
    console.warn(
      "[shell-review] mount probe failed to run (shell=%s): %s — bash will be blocked",
      shellPath,
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

/**
 * Human-readable tail for the block reason when the judge response itself is
 * unusable. The agent sees this string; the point is to let it tell a
 * retryable failure (timeout) from one that will recur (a malformed response),
 * which the previous single collapsed message could not. `Record` keyed by the
 * cause union so a new ResponseFailureCause fails to compile until it is given
 * a phrase here.
 */
const JUDGE_FAILURE_DETAIL: Record<ResponseFailureCause, string> = {
  request_aborted: "the review timed out",
  json_parse_failed: "the review response was not the expected JSON object",
  paths_invalid: "the review response's paths were not a string array",
  reads_invalid: "the review response's reads were not a string array",
  restricted_invalid: "the review response's restricted paths were not a string array",
  paths_control_chars: "the review response's paths carried control characters",
  restricted_unknown:
    "the review response named a restricted path that was not among the access rules it was given",
  verdict_invalid: "the review response's verdict was not a known value",
  reason_missing: "the review response omitted its reason",
  reason_not_string: "the review response's reason was not a string",
};

/**
 * Result of resolving the shell-review model from config. Discriminated so
 * callers can distinguish "resolved" from "failed, here's why" instead of a
 * bare `undefined` that collapses every failure mode into the same silent
 * fallback.
 */
export type ReviewModelResolution = { ok: true; model: Model<Api> } | { ok: false; reason: string };

const PROVIDER_SETTING = "pi.workspaceSandbox.shellReviewProvider";
const MODEL_SETTING = "pi.workspaceSandbox.shellReviewModel";

/**
 * Resolve the shell-review model from the two-key `shellReviewProvider` /
 * `shellReviewModel` config pair (both read by the caller and passed in as
 * plain strings, "" when unset).
 *
 * A modelId alone is not merely ambiguous but structurally unresolvable: the
 * same modelId can be registered under several providers with different auth
 * (measured: a single id present under 4+ distinct provider names at once),
 * so guessing a provider from the modelId's prefix (the former
 * PROVIDER_PREFIXES / inferProvider) can silently pick the wrong auth path.
 * Both keys must therefore be supplied together — this function never
 * searches the registry for "the one provider that happens to have this id".
 *
 * Quadrants:
 *  - both empty     → ctx.model (the session model) is the documented
 *                      default; this is a failure only when ctx.model is
 *                      ALSO undefined.
 *  - both set       → ctx.modelRegistry.find(provider, modelId); fail if
 *                      not found.
 *  - model only     → fail: leftover single-key (pre-provider) config.
 *  - provider only  → fail: incomplete config.
 */
function resolveReviewModel(
  provider: string,
  modelId: string,
  ctx: ExtensionContext,
): ReviewModelResolution {
  if (!provider && !modelId) {
    if (ctx.model) return { ok: true, model: ctx.model };
    return {
      ok: false,
      reason: `Shell sandbox: no review model available (configured: "(none)")`,
    };
  }
  if (provider && modelId) {
    const model = ctx.modelRegistry.find(provider, modelId);
    if (model) return { ok: true, model };
    return {
      ok: false,
      reason: `Shell sandbox: review model "${modelId}" (provider: "${provider}") not found — open /settings and choose an available Shell review model, or update ${PROVIDER_SETTING} and ${MODEL_SETTING} in VS Code settings.`,
    };
  }
  if (modelId) {
    // provider === "", modelId set: leftover single-key config. Deliberately
    // NOT resolved by searching the registry for a unique provider match —
    // see the function doc comment above.
    return {
      ok: false,
      reason: `Shell sandbox: ${MODEL_SETTING} is set ("${modelId}") but ${PROVIDER_SETTING} is not — set ${PROVIDER_SETTING} to the model's provider`,
    };
  }
  // provider set, modelId === "".
  return {
    ok: false,
    reason: `Shell sandbox: ${PROVIDER_SETTING} is set ("${provider}") but ${MODEL_SETTING} is not — set ${MODEL_SETTING} to a model id`,
  };
}

/**
 * Confirm an "irreversible" or "undetermined" verdict with the user before
 * letting the command through. Mirrors permission-gate.ts's dangerous-command
 * confirm (ctx.hasUI → ctx.ui.confirm; otherwise the platform's modal ask).
 * The heading text differs by verdict so the two cases are never confused for
 * one another.
 */
async function confirmIrreversible(
  ctx: ExtensionContext,
  command: string,
  result: ShellReviewResult,
): Promise<boolean> {
  const heading =
    result.verdict === "irreversible"
      ? "Irreversible command detected"
      : "Command effect could not be determined";
  // Body always includes both the command and the model's reason (when given)
  // — the user cannot judge what would be lost without seeing both.
  const body = result.reason ? `${command}\n\n${result.reason}` : command;
  return askUser(ctx, heading, body);
}

/** The confirm dialog every Shell Review question uses; true when the user allows the command. */
async function askUser(ctx: ExtensionContext, heading: string, body: string): Promise<boolean> {
  if (ctx.hasUI) {
    // No session label here: the session's UI context puts the tab's name before the title of
    // every extension dialog (ChatCore.buildSessionUiContext), so a label here would show twice.
    return ctx.ui.confirm(heading, body);
  }
  const choice = await platform().ui.ask("warning", `${heading}:\n\n${body}`, { modal: true }, [
    "Allow",
  ]);
  return choice === "Allow";
}

/** The heading of the dialog for restricted paths the judge says the command reaches. */
export const RESTRICTED_PATHS_HEADING = "Command reaches paths the access rules restrict";

/** A restricted path the judge named, with the level the rules give it now. */
interface RestrictedHit {
  path: string;
  decision: AccessDecision | undefined;
}

function restrictedLevelLabel(hit: RestrictedHit): string {
  if (hit.decision === undefined) return "cannot be checked";
  return hit.decision.access === "none" ? "no access" : "read-only";
}

/**
 * Ask about the restricted paths the judge says the command reaches without naming them. The body
 * lists them with their level and gives the judge's reason, which says how they are reached.
 */
function confirmRestricted(
  ctx: ExtensionContext,
  command: string,
  hits: readonly RestrictedHit[],
  reason: string,
): Promise<boolean> {
  const list = hits.map((hit) => `  ${hit.path} (${restrictedLevelLabel(hit)})`).join("\n");
  const body =
    `${command}\n\nThe reviewer says this command reaches these paths against the access rules:\n${list}` +
    (reason ? `\n\n${reason}` : "");
  return askUser(ctx, RESTRICTED_PATHS_HEADING, body);
}

/** The heading of the one dialog that lists every reason the decider engine flagged a command for. */
export const SHELL_REVIEW_FLAGGED_HEADING = "Shell review flagged this command";

/**
 * Ask the user about a command the decider engine flagged: the body is the command, then one
 * paragraph per reason (a decider hit line, the parser floor note, a path note, a Checkpoint note).
 */
function confirmFlagged(
  ctx: ExtensionContext,
  command: string,
  reasons: readonly string[],
): Promise<boolean> {
  return askUser(ctx, SHELL_REVIEW_FLAGGED_HEADING, [command, ...reasons].join("\n\n"));
}

// ----------------------------------------------------------------------------
// Access rules for a shell command
// ----------------------------------------------------------------------------

/** The starting directory of the command (the tool's working place). */
const START_DIRS: readonly ExecDir[] = [[]];

/**
 * The git subcommands that change neither the work tree, the index nor HEAD of the checkout they
 * run in. While access rules are in effect, a bash `git` command with any other subcommand (a
 * subcommand that is not literal included) writes its checkout (`checkShellAccess`). Options that
 * change what a listed subcommand does (`branch -m`, `update-ref HEAD`, `config core.worktree`) are
 * not told apart, and an output path a listed subcommand writes (`git worktree add <path>`) is
 * judged like any other path.
 */
export const CHECKOUT_PRESERVING_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "status",
  "diff",
  "log",
  "show",
  "blame",
  "grep",
  "ls-files",
  "ls-tree",
  "cat-file",
  "rev-parse",
  "rev-list",
  "describe",
  "shortlog",
  "for-each-ref",
  "show-ref",
  "merge-base",
  "name-rev",
  "count-objects",
  "fsck",
  "version",
  "help",
  "check-ignore",
  "check-attr",
  "diff-tree",
  "fetch",
  "push",
  "branch",
  "tag",
  "remote",
  "config",
  "worktree",
  "gc",
  "prune",
  "update-ref",
  "notes",
  "reflog",
  "clone",
  "init",
  "archive",
  "bundle",
  "format-patch",
]);

function execDirKey(dir: ExecDir): string {
  return dir === "unknown" ? "unknown" : JSON.stringify(dir);
}

function uniqueDirs(dirs: readonly ExecDir[]): ExecDir[] {
  const seen = new Map<string, ExecDir>();
  for (const dir of dirs) seen.set(execDirKey(dir), dir);
  return [...seen.values()];
}

/**
 * The directories a relative judge path resolves against: the start of every command that has it
 * as an argument (for git, also where `-C` leaves git) and of every redirect that names it. A path
 * no command or redirect names resolves against the starts of all of them.
 */
function judgePathBaseDirs(p: string, parsed: PrepassResult): ExecDir[] {
  const names = (word: { value: string | null; raw: string }) =>
    word.value === p || word.raw === p || withoutQuotes(word.raw) === p;
  const found: ExecDir[] = [];
  let named = false;
  for (const cmd of parsed.commands) {
    if (!cmd.args.some(names)) continue;
    named = true;
    found.push(...cmd.execDirs, ...(cmd.git?.execDirs ?? []));
  }
  for (const candidate of parsed.accessPathCandidates ?? []) {
    if (candidate.position !== "redirect" || !names(candidate)) continue;
    named = true;
    found.push(...candidate.baseDirs);
  }
  if (named) return found;
  return [
    ...parsed.commands.flatMap((cmd) => cmd.execDirs),
    ...(parsed.accessPathCandidates ?? []).flatMap((candidate) => candidate.baseDirs),
  ];
}

/** Each closed place as rules are matched (`lexicalAccessPath`) and where it really lies, when that is known. */
function closedPlaceSpellings(places: readonly string[], io: WorktreeFsIo): string[] {
  const spellings = new Set<string>();
  for (const place of places) {
    spellings.add(lexicalAccessPath(place));
    const real = realAccessPath(place, io);
    if (real.ok) spellings.add(real.path);
  }
  return [...spellings];
}

function isWithinSpelling(path: string, place: string): boolean {
  return (
    path === place || path.startsWith(place.endsWith(nodePath.sep) ? place : place + nodePath.sep)
  );
}

/**
 * Why a shared session may not read an absolute path that a link (junction or symlink) takes
 * elsewhere, or `undefined` when it may. A path with no link on the way, where it really lies is
 * where it is spelled, is left to the checks of its spelling. Otherwise where it really lies must
 * be inside a read root (by the root's spelling or where the root really lies) and readable under
 * the access rules. A path whose real location cannot be told (a failure other than "does not
 * exist") may not be read. A hard link is not seen: its target has no other spelling.
 */
export function sharedLinkedReadProblem(
  target: string,
  readRoots: readonly string[],
  roots: readonly CompiledAccessRoot[],
  io: WorktreeFsIo,
): string | undefined {
  const real = realAccessPath(target, io);
  if (!real.ok) {
    return `the real location of "${slashPath(target)}" cannot be told (${errorText(real.error)})`;
  }
  if (real.path === lexicalAccessPath(target)) return undefined;
  const shown = `"${slashPath(target)}" really lies at "${slashPath(real.path)}"`;
  const inRoot = readRoots.some((root) => {
    const rootReal = realAccessPath(root, io);
    return [lexicalAccessPath(root), ...(rootReal.ok ? [rootReal.path] : [])].some((form) =>
      isWithinSpelling(real.path, form),
    );
  });
  if (!inRoot) return `${shown}, outside the allowed roots`;
  let decision: AccessDecision;
  try {
    decision = resolveAccess(real.path, roots, io);
  } catch (error) {
    return `${shown}, which could not be checked against the access rules (${errorText(error)})`;
  }
  if (accessAllows(decision.access, "read")) return undefined;
  const level = decision.access === "none" ? "no-access" : "read-only";
  return `${shown}, which is ${level}: ${describeAccessSource(decision, roots)}`;
}

/**
 * The folder a glob word is fixed to: its bash value up to the first unquoted `*`, `?`, `[` or `{`,
 * cut after the last `/` or `\`. `null` when the word has no such character, when an expansion
 * (`$`, a backquote, `~user`) comes first, or when nothing before the glob ends in a separator.
 */
function globFolder(raw: string): string | null {
  if (raw.startsWith("~") && raw !== "~" && !raw.startsWith("~/")) return null;
  let out = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] as string;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else out += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "$" || ch === "`") return null;
      else if (ch === "\\" && i + 1 < raw.length && '\\$`"'.includes(raw[i + 1] as string)) {
        out += raw[++i];
      } else out += ch;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "\\") {
      if (i + 1 < raw.length) out += raw[++i];
    } else if (ch === "$" || ch === "`") return null;
    else if ("*?[{".includes(ch)) {
      const cut = Math.max(out.lastIndexOf("/"), out.lastIndexOf("\\"));
      return cut < 0 ? null : out.slice(0, cut + 1);
    } else out += ch;
  }
  return null;
}

/**
 * The words of a command checked against a shared session's closed places besides the pre-pass's
 * observed candidates: a literal relative word (an option's value after its `=`), and the folder a
 * glob word is fixed to (`globFolder`). Absolute, `..`-leading and `~` words are observed already.
 */
function sharedWordCandidates(word: Word): string[] {
  if (word.literal && word.value !== null) {
    const value = word.value;
    const probe =
      value.startsWith("-") && value.includes("=") ? value.slice(value.indexOf("=") + 1) : value;
    if (probe === "" || probe.startsWith("-") || probe.startsWith("..")) return [];
    if (probe.startsWith("~") || /^(?:[\\/]|[A-Za-z]:)/.test(probe)) return [];
    return [probe];
  }
  const folder = globFolder(word.raw);
  return folder === null ? [] : [folder];
}

/**
 * Whether an absolute path lands in a closed place (`closedPlaceSpellings`): by its own spelling,
 * or where it really lies (junctions, symlinks and 8.3 short names resolved). A path whose real
 * location cannot be found counts as landing in one.
 */
function isInClosedPlace(target: string, spellings: readonly string[], io: WorktreeFsIo): boolean {
  const real = realAccessPath(target, io);
  if (!real.ok) return true;
  return [lexicalAccessPath(target), real.path].some((form) =>
    spellings.some((place) => isWithinSpelling(form, place)),
  );
}

/**
 * Whether an absolute path is a folder that holds a closed place (`closedPlaceSpellings`), by its
 * own spelling or where it really lies. A file-system root (`/`, `C:/`) is not counted: the word
 * `/` stands for many things besides the whole drive (`tr / _`).
 */
function holdsClosedPlace(target: string, spellings: readonly string[], io: WorktreeFsIo): boolean {
  if (nodePath.parse(target).root === target) return false;
  const forms = [lexicalAccessPath(target)];
  const real = realAccessPath(target, io);
  if (real.ok) forms.push(real.path);
  return forms.some((form) => spellings.some((place) => isWithinSpelling(place, form)));
}

/**
 * Where bash may expand a leading `~`: `HOME` when it is set (a shared host keeps it), and the
 * account's home directory, which bash falls back to; both when they differ.
 */
function shellHomeDirs(): string[] {
  const dirs = [process.env.HOME, os.homedir()].filter((dir): dir is string => !!dir);
  return [...new Set(dirs)];
}

/** The spellings to check for an observed word: a `~` / `~/...` word under each home bash may use, any other word as it is. */
function observedSpellings(value: string): string[] {
  if (value !== "~" && !value.startsWith("~/")) return [value];
  return shellHomeDirs().map((home) => home + value.slice(1));
}

/** A segment that cannot be compared by its spelling: an 8.3 short name, or dots and spaces only. */
const UNCOMPARABLE_SEGMENT = /~\d|^[. ]+$/;

/**
 * Whether a relative path, from a start the parser could not follow, may land in a closed place
 * (`closedPlaceSpellings`): its segments after the climb (`..`) are the last segments of a place,
 * in part or whole, or one of them cannot be compared. Climbing only lands on an ancestor of the
 * start. A start inside a closed place is not considered: getting there takes a directory change,
 * which is checked where its target is literal and otherwise left to the judge.
 */
function mayReachClosedPlace(relativePath: string, spellings: readonly string[]): boolean {
  const rest: string[] = [];
  for (const segment of relativePath.split(/[\\/]+/)) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") rest.pop();
    else rest.push(segment);
  }
  if (rest.length === 0) return false;
  const root = nodePath.parse(nodePath.resolve("/")).root;
  const segments = lexicalAccessPath(nodePath.join(root, ...rest))
    .slice(root.length)
    .split(/[\\/]+/)
    .filter((segment) => segment !== "");
  if (segments.length !== rest.length || segments.some((s) => UNCOMPARABLE_SEGMENT.test(s))) {
    return true;
  }
  return spellings.some((place) => {
    const tail = place.split(/[\\/]+/).filter((segment) => segment !== "");
    for (let j = 1; j <= segments.length && j <= tail.length; j++) {
      const end = tail.slice(tail.length - j);
      if (end.every((segment, k) => segment === segments[k])) return true;
    }
    return false;
  });
}

/** One path of the command, the access it needs and where a relative spelling of it may land. */
interface AccessNeed {
  written: string;
  need: RequiredAccess;
  baseDirs: ExecDir[];
}

/** The places a shared session may write: its scratch directory first, then the writable places. */
function sharedWritePlacesOf(config: SharedHostFloorConfig): string[] {
  return [config.scratchDir, ...(config.writablePlaces ?? [])];
}

export interface ShellAccessCheckInput {
  /** The judge's result (engine `llm`). Omitted: no judge paths, `reads` or `restricted` (engine `decider`, the shared-host floor). */
  result?: ShellReviewResult;
  /** The pre-pass result when the parse succeeded (`status` "ok"); omitted for powershell and when it did not. */
  parsed: PrepassResult | undefined;
  workplace: string;
  dialect: ShellDialect;
  roots: readonly CompiledAccessRoot[];
  io: WorktreeFsIo;
  mountInfo: MsysMountInfo | undefined;
  /**
   * A shared session's places: `writePlaces` for `sharedWriteAllowed` (own scratch first), `canRead`
   * for the read roots, `readRoots` for where a read through a link really lands
   * (`sharedLinkedReadProblem`), `closedPlaces` (the closed directories, the agent directory, the
   * scratch root and each workspace's `.pi/mcp.json`) for the words of the command.
   */
  sharedPaths?: {
    writePlaces: readonly string[];
    canRead(path: string): boolean;
    readRoots: readonly string[];
    closedPlaces: readonly string[];
  };
}

export type ShellAccessCheck =
  | { kind: "block"; reason: string }
  | {
      kind: "checked";
      /** Relative paths with a start directory the parser could not follow: asked about like variable paths. */
      unknownBase: string[];
      /** Git commands that write a checkout, run from a directory the parser could not follow (`git <subcommand>`). */
      unknownGit: string[];
      /** The judge's restricted paths that the rules do restrict (writable exceptions dropped); empty without `result`. */
      restricted: RestrictedHit[];
    };

/**
 * The access rules' decision on one shell command, for a session whose roots have rules in effect.
 * - Each path needs read when the judge lists it in `reads` (a pre-pass candidate: its own access),
 *   else write; the same spelling from both sources needs the stricter. An entry of `reads` missing
 *   from `paths` is checked as a read too: the response parse adds each to `paths`, a result that
 *   did not come through it may still lack one.
 * - (shared session, with a parse) An observed candidate (a literal absolute or `..`-leading word,
 *   or a `~` word under each home bash may use (`shellHomeDirs`), outside a path position), a
 *   literal relative word of a command and the folder a glob word is fixed to
 *   (`sharedWordCandidates`) need read where they land in a closed place, by their spelling or
 *   where they really lie (`isInClosedPlace`; a relative word whose real location cannot be told
 *   by its spelling only), or where they resolve to a folder holding one, a file-system root
 *   excepted (`holdsClosedPlace`); the others are not checked. One that cannot be located, or that
 *   follows a directory change the parser cannot follow and may land in a closed place
 *   (`mayReachClosedPlace`), blocks.
 * - (shared session) A path that needs read and passes the checks of its spelling is checked again
 *   where a link takes it (`sharedLinkedReadProblem`).
 * - A relative path resolves against its start directories: with a parse, those of the commands
 *   and redirects that name it (`judgePathBaseDirs`, a pre-pass candidate's `baseDirs`); without
 *   one, the working place only. A start the parser could not follow puts the path on
 *   `unknownBase`.
 * - A level short of the access needed blocks, naming the rule, the access and the scratch
 *   directory, plus a hint to join with `&&` when the start without a preceding cd caused it.
 * - (bash, with a parse) A `git` command whose subcommand is not in
 *   `CHECKOUT_PRESERVING_GIT_SUBCOMMANDS` writes the checkout of each directory it runs in (`-C`
 *   applied); a checkout short of write blocks (`gitCheckoutBlock`). A directory the parser could
 *   not follow puts the command on `unknownGit`.
 * - The judge's `restricted` paths are kept unless the rules let them be written (scratch, or a
 *   write rule inside a restricted path): those are not reached against the rules.
 * Without `result` the paths are the pre-pass candidates alone and `restricted` is empty.
 * Variable-bearing paths and (bash) device paths are left to the checks that already handle them.
 */
export function checkShellAccess(input: ShellAccessCheckInput): ShellAccessCheck {
  const { result, parsed, workplace, dialect, roots, io, mountInfo } = input;
  const skipped = (p: string) =>
    (dialect === "bash" && isDevicePath(p)) || hasUnexpandedVariable(p);
  const expand = (p: string): string | null => {
    const translated = mountInfo
      ? normalizeMsysPath(p, mountInfo.mounts, mountInfo.cygdrivePrefix)
      : p;
    if (translated === null) return null;
    return expandToolPath(translated, { shellDriveForms: dialect !== "powershell" });
  };
  const resolveFrom = (dir: string, p: string): string | null => {
    const expanded = expand(p);
    if (expanded === null) return null;
    return nodePath.isAbsolute(expanded)
      ? nodePath.resolve(expanded)
      : nodePath.resolve(dir, expanded);
  };
  const startOf = (chain: readonly string[]): string | null => {
    let dir: string | null = workplace;
    for (const step of chain) {
      dir = resolveFrom(dir, step);
      if (dir === null) return null;
    }
    return dir;
  };

  const needs = new Map<string, AccessNeed>();
  const add = (written: string, need: RequiredAccess, baseDirs: readonly ExecDir[]) => {
    if (skipped(written)) return;
    const seen = needs.get(written);
    if (seen) {
      seen.need = seen.need === "write" || need === "write" ? "write" : "read";
      seen.baseDirs.push(...baseDirs);
    } else {
      needs.set(written, { written, need, baseDirs: [...baseDirs] });
    }
  };
  const judgePaths = result?.paths ?? [];
  const reads = new Set(result?.reads ?? []);
  for (const p of judgePaths) {
    add(p, reads.has(p) ? "read" : "write", parsed ? judgePathBaseDirs(p, parsed) : START_DIRS);
  }
  for (const p of reads) {
    if (!judgePaths.includes(p)) add(p, "read", parsed ? judgePathBaseDirs(p, parsed) : START_DIRS);
  }
  if (parsed) {
    const candidates =
      parsed.accessPathCandidates ??
      parsed.enforcedPathCandidates.map((c) => ({ ...c, access: "write" as const, baseDirs: [] }));
    for (const c of candidates) add(c.value, c.access, c.baseDirs);
  }
  const closedPlaces = input.sharedPaths?.closedPlaces ?? [];
  if (parsed && closedPlaces.length > 0) {
    const spellings = closedPlaceSpellings(closedPlaces, io);
    const words = [
      ...parsed.observedPathCandidates.map((c) => ({
        written: c.value,
        bases: undefined as readonly ExecDir[] | undefined,
        relativeWord: false,
      })),
      ...parsed.commands.flatMap((cmd) =>
        [cmd.name, ...cmd.args].flatMap((word) =>
          sharedWordCandidates(word).map((written) => ({
            written,
            bases: cmd.execDirs as readonly ExecDir[] | undefined,
            relativeWord: true,
          })),
        ),
      ),
    ];
    for (const c of words) {
      for (const value of observedSpellings(c.written)) {
        if (skipped(value)) continue;
        const expanded = expand(value);
        if (expanded === null) {
          return {
            kind: "block",
            reason: `Shared host: "${c.written}" cannot be located, so it cannot be checked against the closed directories.`,
          };
        }
        const named = nodePath.isAbsolute(expanded)
          ? START_DIRS
          : uniqueDirs(c.bases ?? judgePathBaseDirs(c.written, parsed));
        for (const base of named.length > 0 ? named : START_DIRS) {
          const dir = base === "unknown" ? null : startOf(base);
          const target = dir === null ? null : resolveFrom(dir, value);
          if (target === null) {
            if (!mayReachClosedPlace(expanded, spellings)) continue;
            return {
              kind: "block",
              reason: `Shared host: "${c.written}" follows a directory change the command parser cannot follow, and may land in a closed directory.`,
            };
          }
          const lands =
            c.relativeWord && !nodePath.isAbsolute(expanded) && !realAccessPath(target, io).ok
              ? spellings.some(
                  (place) =>
                    isWithinSpelling(lexicalAccessPath(target), place) ||
                    isWithinSpelling(place, lexicalAccessPath(target)),
                )
              : isInClosedPlace(target, spellings, io) || holdsClosedPlace(target, spellings, io);
          if (lands) add(value, "read", [base]);
        }
      }
    }
  }

  const unknownBase: string[] = [];
  for (const entry of needs.values()) {
    const expanded = expand(entry.written);
    const relative = expanded !== null && !nodePath.isAbsolute(expanded);
    const bases = relative
      ? uniqueDirs(entry.baseDirs.length > 0 ? entry.baseDirs : START_DIRS)
      : START_DIRS;
    let unknown = false;
    for (const base of bases) {
      const dir = base === "unknown" ? null : startOf(base);
      const target = dir === null ? null : resolveFrom(dir, entry.written);
      if (base === "unknown" || target === null) {
        unknown = true;
        continue;
      }
      if (input.sharedPaths) {
        const inside =
          entry.need === "write"
            ? sharedWriteAllowed(input.sharedPaths.writePlaces, target)
            : input.sharedPaths.canRead(target);
        if (!inside) {
          return {
            kind: "block",
            reason: `Shared host: ${entry.need} access to "${slashPath(target)}" is outside the allowed roots.`,
          };
        }
        const linked =
          entry.need === "read"
            ? sharedLinkedReadProblem(target, input.sharedPaths.readRoots, roots, io)
            : undefined;
        if (linked !== undefined) {
          return { kind: "block", reason: `Shared host: read access refused: ${linked}.` };
        }
      }
      let decision: AccessDecision;
      try {
        decision = resolveAccess(target, roots, io);
      } catch (error) {
        return {
          kind: "block",
          reason:
            `[access rules] "${entry.written}" (${slashPath(target)}) could not be checked against ` +
            `the access rules (${error instanceof Error ? error.message : String(error)}).`,
        };
      }
      if (accessAllows(decision.access, entry.need)) continue;
      const level = decision.access === "none" ? "no-access" : "read-only";
      const shown = slashPath(target);
      const written = shown === entry.written ? "" : ` (written "${entry.written}")`;
      return {
        kind: "block",
        reason:
          `[access rules] the command needs ${entry.need} access to "${shown}"${written}, which ` +
          `is ${level}: ${describeAccessSource(decision, roots)}. ${describeScratch(decision, roots)}` +
          joinWithAndHint(base, bases, dir!),
      };
    }
    if (unknown && relative) unknownBase.push(entry.written);
  }

  const unknownGit: string[] = [];
  for (const cmd of parsed?.commands ?? []) {
    const subcommand = cmd.git?.subcommand;
    if (!cmd.git || !subcommand) continue;
    if (subcommand.value !== null && CHECKOUT_PRESERVING_GIT_SUBCOMMANDS.has(subcommand.value)) {
      continue;
    }
    const shown = `git ${subcommand.value ?? subcommand.raw}`;
    let unknown = false;
    for (const chain of uniqueDirs(cmd.git.execDirs.length > 0 ? cmd.git.execDirs : START_DIRS)) {
      const dir = chain === "unknown" ? null : startOf(chain);
      if (dir === null) {
        unknown = true;
        continue;
      }
      const reason = gitCheckoutBlock(shown, dir, roots, io);
      if (reason !== undefined) return { kind: "block", reason };
    }
    if (unknown && !unknownGit.includes(shown)) unknownGit.push(shown);
  }

  const restricted: RestrictedHit[] = [];
  for (const p of result?.restricted ?? []) {
    let decision: AccessDecision | undefined;
    try {
      decision = resolveAccess(nodePath.resolve(p), roots, io);
    } catch {
      decision = undefined;
    }
    if (decision?.access === "write") continue;
    restricted.push({ path: p, decision });
  }
  return { kind: "checked", unknownBase, unknownGit, restricted };
}

function slashPath(p: string): string {
  return p.replace(/\\/g, "/");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Why a git command that writes its checkout (`shown`: `git <subcommand>`) may not run in `dir`,
 * or `undefined` when it may. The checkout is the worktree `dir` lies in (`accessWorkTreeOf`: the
 * nearest of `dir` and its ancestors, as written, that holds a `.git`); with none there is no
 * checkout to change. It may not run when the worktree root's level is short of write, or when a
 * workspace root with rules lies in that same worktree and is short of write as a whole: the
 * command changes the whole work tree, index and HEAD, that root included. A root whose own level
 * is write, with read-only or no-access paths inside it, does not stop it (the judge's `restricted`
 * covers commands that rewrite the whole tree). A worktree the file system cannot answer for, and a
 * level `resolveAccess` cannot give, block.
 */
function gitCheckoutBlock(
  shown: string,
  dir: string,
  roots: readonly CompiledAccessRoot[],
  io: WorktreeFsIo,
): string | undefined {
  const unknownCheckout = (error: unknown) =>
    `[access rules] the checkout "${shown}" would change, run in ${slashPath(dir)}, could not ` +
    `be checked against the access rules (${errorText(error)}).`;
  const found = accessWorkTreeOf(dir, io);
  if (found.kind === "none") return undefined;
  if (found.kind === "error") return unknownCheckout(found.error);
  const treeRoot = found.tree.root;
  const treeKey = lexicalAccessPath(treeRoot);
  const reached = [
    { target: treeRoot, inside: false },
    ...roots
      .filter(
        (root) =>
          root.file !== undefined &&
          isPathWithin(root.key, treeKey) &&
          !isSamePath(root.key, treeKey),
      )
      .map((root) => ({ target: root.root, inside: true })),
  ];
  for (const { target, inside } of reached) {
    let decision: AccessDecision;
    try {
      decision = resolveAccess(target, roots, io);
    } catch (error) {
      return unknownCheckout(error);
    }
    if (decision.access === "write") continue;
    if (inside) {
      const own = accessWorkTreeOf(target, io);
      if (own.kind === "error") return unknownCheckout(own.error);
      if (own.kind !== "tree" || !isSamePath(own.tree.root, treeRoot)) continue;
    }
    const level = decision.access === "none" ? "no-access" : "read-only";
    const what = inside
      ? `which holds the workspace root "${slashPath(target)}", ${level} as a whole`
      : `which is ${level}`;
    return (
      `[access rules] "${shown}" changes the work tree, index or HEAD of the checkout at ` +
      `"${slashPath(treeRoot)}", ${what}: ${describeAccessSource(decision, roots)}. ` +
      gitWorktreeHint(decision, roots)
    );
  }
  return undefined;
}

/**
 * Where a git command that changes a checkout can run instead: a worktree under the scratch
 * directory of the root whose rule hit (else of another root), or a note that the rules name none.
 */
function gitWorktreeHint(decision: AccessDecision, roots: readonly CompiledAccessRoot[]): string {
  const source = decision.source;
  const decidingRoot = "root" in source ? source.root : undefined;
  const scratch = [
    ...roots.filter((root) => root.root === decidingRoot),
    ...roots.filter((root) => root.root !== decidingRoot),
  ]
    .map(scratchForDisplay)
    .find((s): s is string => s !== undefined);
  if (scratch === undefined) return describeScratch(decision, roots);
  return (
    `Run git commands that change a checkout in a worktree under the scratch directory instead: ` +
    `create one with "git worktree add ${scratch}/<name>", then run them there ` +
    `("cd ${scratch}/<name> && git …").`
  );
}

/**
 * The hint added when a path failed from a start that another start of the same path extends with
 * a cd (`cd X; …`, or `cd X || return`): the command also runs where it started when the cd fails.
 */
function joinWithAndHint(failed: ExecDir, bases: readonly ExecDir[], dir: string): string {
  if (failed === "unknown") return "";
  const longer = bases.find(
    (other): other is readonly string[] =>
      other !== "unknown" &&
      other.length > failed.length &&
      failed.every((step, i) => other[i] === step),
  );
  if (!longer) return "";
  const cd = longer[failed.length]!;
  return (
    ` A command after "cd ${cd}" joined by ";", a newline or "|| return" also runs in ` +
    `${slashPath(dir)} when that cd fails, so the path was checked from there too. Join them with ` +
    `&& ("cd ${cd} && …") to run the command only after the cd succeeds.`
  );
}

// A path the judge returned with a shell variable still in it. Both system
// prompts deliberately tell the model to return such a path VERBATIM rather
// than guess at its value (`$HOME`, `$PROFILE`, `$env:APPDATA`, `%APPDATA%`),
// so the string that arrives here names a location only the running shell can
// resolve. `expandToolPath` handles `~` / `file://` and (win32) the
// `/c/...`-style shell drive forms, and nothing else, so
// `path.resolve(cwd, "$PROFILE")` would land INSIDE the workspace and satisfy
// the allow check for a path that actually points anywhere at all.
// Alternatives are `$NAME`, `${NAME}`, `$env:NAME`, `$(...)`, and the cmd
// form `%NAME%`; the first four all start `$` followed by a word character,
// `{`, or `(`.
const UNEXPANDED_VARIABLE_PATH = /\$[\w{(]|%[A-Za-z_][A-Za-z0-9_]*%/;

/** True when `p` names a location that only the running shell can resolve. */
function hasUnexpandedVariable(p: string): boolean {
  return UNEXPANDED_VARIABLE_PATH.test(p);
}

// Pre-pass unresolved positions arrive as raw source text (`"$OUT"`), the judge's variable
// paths without quotes (`$OUT`); compared without quote characters so one location is listed
// once.
function withoutQuotes(s: string): string {
  return s.replace(/["']/g, "");
}

/** How the floor note ends, per engine: the judge's verdict is raised, the decider engine flags. */
const PREPASS_FLOOR_SUFFIX: Record<ShellReviewEngine, string> = {
  llm: "so the reviewer's verdict is raised to undetermined.",
  decider: "so the command is flagged.",
};

/**
 * The note for a command the pre-pass could not fully parse or that feeds an interpreter: with
 * engine `llm` appended to the reason when it raises an "ok" verdict to "undetermined", with
 * engine `decider` one of the reasons that flag the command. `result` null means the parser threw
 * on this command.
 */
function prepassFloorNote(result: PrepassResult | null, engine: ShellReviewEngine): string | null {
  const suffix = PREPASS_FLOOR_SUFFIX[engine];
  if (result === null) return `The command parser failed on this command, ${suffix}`;
  switch (prepassFloorReason(result)) {
    case "parse_failed":
      return result.status === "too_long"
        ? `The command is longer than the command parser accepts ` +
            `(${PREPASS_MAX_INPUT_CHARS.toLocaleString("en-US")} characters), ${suffix}`
        : `The command parser could not fully parse this command, ${suffix}`;
    case "interpreter_sink":
      return (
        "Text known only when the command runs reaches a shell or interpreter as a program " +
        "(eval or exec, sh -c with a non-literal argument, source with a non-literal file, " +
        `or a program piped into an interpreter), ${suffix}`
      );
    case null:
      return null;
  }
}

function clockTime(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/**
 * The Git Checkpoint fact appended to the judge's Git state block, or null when the bridge
 * promises no snapshot (the judge then sees what it sees today).
 */
function checkpointFactBlock(outlook: CheckpointOutlook): string | null {
  switch (outlook.kind) {
    case "will_snapshot":
      return (
        `Git Checkpoint: enabled for ${outlook.root}. If this command is allowed, a snapshot of ` +
        `that working tree is taken immediately before it runs and can be restored afterwards. ` +
        `The snapshot holds the files of ${outlook.root}'s working tree, tracked and untracked. ` +
        `It does NOT hold: gitignored files; the contents of nested git repositories inside ` +
        `${outlook.root}; the .git directory itself; anything that exists only in git's object ` +
        `database (stashes, reflog, branches, commits); anything outside ${outlook.root}. ` +
        `Uncommitted changes to files under ${outlook.root} are therefore recoverable from the ` +
        `snapshot. The snapshot does not protect the excluded items: judge a command's effect on ` +
        `them as you would without this Git Checkpoint fact. The snapshot is stored as a commit in ` +
        `${outlook.root}'s own repository, so under R1 it is git history that can restore the ` +
        `files it holds; it has no bearing on R2.`
      );
    case "turn_snapshot_exists":
      return (
        `Git Checkpoint: a snapshot of ${outlook.root} was taken at ${clockTime(outlook.takenAt)} ` +
        `before the first file-modifying tool of this turn. It holds the files of ` +
        `${outlook.root}'s working tree as of that moment, tracked and untracked. It does NOT ` +
        `hold: gitignored files; the contents of nested git repositories inside ${outlook.root}; ` +
        `the .git directory itself; anything that exists only in git's object database ` +
        `(stashes, reflog, branches, commits); anything outside ${outlook.root}. The snapshot ` +
        `does not protect the excluded items: judge a command's effect on them as you would ` +
        `without this Git Checkpoint fact. Changes made ` +
        `since then by this turn's tools are not in it, and the Git state above does not say ` +
        `which of its uncommitted changes were made since then. The snapshot is stored as a ` +
        `commit in ${outlook.root}'s own repository, so under R1 it is git history that can ` +
        `restore the files it held at that moment; it has no bearing on R2.`
      );
    case "none":
      return null;
  }
}

/**
 * The state of the repo of the session's working place, for `CheckpointBridge.outlook`.
 * `collectGitState` merges roots by repo and does not say which input root a state belongs to,
 * so the state is taken from the ones already collected when its root is the working place
 * itself, and probed on its own when the working place is a subdirectory of its repo.
 */
async function workplaceGitStateOf(
  collected: RepoGitState[],
  workplace: string,
): Promise<RepoGitState | undefined> {
  const same = collected.find((s) => isSamePath(s.root, workplace));
  if (same) return same;
  return (await collectGitState([workplace]))[0];
}

/**
 * What the confirm dialog says, after "…could not be taken as described: ", for each reason
 * `ensure` gives. The user reads it, so it is a sentence, not the reason's identifier.
 */
const ENSURE_FAILURE_TEXT: Record<CheckpointEnsureFailReason, string> = {
  disabled: "Git Checkpoint was turned off while the command was being reviewed",
  not_mutating: "the command is not one that takes an automatic checkpoint",
  git_internals:
    "the command changes git's own data (the .git directory or stashes), which a checkpoint does not hold",
  no_session: "the session that runs the command was not found",
  not_writable:
    "the access rules do not let Git Checkpoint write in the session's working place, so it takes no snapshot there",
  initialization_required:
    "taking it would first need git to be set up in this folder (Initialize git here?), which the review does not do",
  snapshot_failed_this_turn:
    "this turn's snapshot was already attempted and failed (one attempt is made per turn)",
  snapshot_not_taken: "Git Checkpoint refused or failed to take it (its warning names the cause)",
};

/**
 * Take the snapshot the judge was told about. Null when `ensure` took it just now; otherwise
 * why not: the snapshot was not taken, or a sibling tool call of the turn took it first (so it
 * does not stand immediately before this command, as the judge was told).
 */
async function checkpointEnsureFailure(
  checkpoint: CheckpointBridge,
  sessionId: string,
  toolName: string,
  rawCommand: string,
  toolCallId: string,
): Promise<string | null> {
  try {
    const r = await checkpoint.ensure({ sessionId, toolName, rawCommand, toolCallId });
    if (!r.taken) return ENSURE_FAILURE_TEXT[r.reason];
    if (!r.fresh) {
      return "another tool call of this turn took the snapshot first, so it was not taken immediately before this command";
    }
    return null;
  } catch (err) {
    return `taking it failed with an error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

interface Stage1Input {
  paths: readonly string[];
  command: string;
  dialect: ShellDialect;
  mountInfo: MsysMountInfo | undefined;
  workplace: string;
  allowedRoots: string[];
  isPathAllowed: PathAllowedFn;
}

/**
 * Stage 1: each path against the allowed roots. A device path (bash) is skipped; a path with a
 * shell variable in it cannot be checked and is returned in `unresolved`; the first path that is
 * untranslatable or outside the roots gives the block.
 */
function checkStage1Paths(
  input: Stage1Input,
): { block: { block: true; reason: string } } | { unresolved: string[] } {
  const { command, dialect, mountInfo, workplace, allowedRoots, isPathAllowed } = input;
  const unresolved: string[] = [];
  for (const p of input.paths) {
    // R-H1: in the bash dialect, device paths (e.g. the `>/dev/null` idiom)
    // are not filesystem paths and are excluded from the check entirely, not
    // normalized. That is the MSYS runtime's rewrite. PowerShell has none: it
    // opens `/dev/null` as the file `null` in a `dev` folder at the root of the
    // current drive, so a PowerShell path goes to the check like any other.
    if (dialect === "bash" && isDevicePath(p)) continue;

    // A variable-bearing path cannot be judged deterministically, so it is
    // never handed to isPathAllowed — collected instead and routed to the
    // user below. Checked BEFORE the MSYS normalization: an MSYS-form
    // variable path (`/c/Users/$USER/x`) would otherwise normalize to an
    // absolute Windows path that reads as outside the roots, and `/proc/$X`
    // would fail to translate at all — both BLOCK, while the decision here is
    // confirm-with-the-user. The other paths of the same command are still
    // checked as before.
    if (hasUnexpandedVariable(p)) {
      unresolved.push(p);
      continue;
    }

    let checkPath = p;
    if (mountInfo) {
      const normalized = normalizeMsysPath(p, mountInfo.mounts, mountInfo.cygdrivePrefix);
      if (normalized === null) {
        return {
          block: {
            block: true,
            reason: `Shell sandbox: blocked "${command}" — path "${p}" could not be translated from its MSYS form`,
          },
        };
      }
      checkPath = normalized;
    }

    if (!isPathAllowed(checkPath, workplace, allowedRoots)) {
      return {
        block: {
          block: true,
          reason: `Shell sandbox: blocked "${command}" — path "${p}" is outside allowed roots`,
        },
      };
    }
  }
  return { unresolved };
}

/**
 * The floor has recognized the one `view_progress.py` invocation that skips the judge.
 * The script resolves the project directory before opening progress.md; check each spelling
 * and real target against both the read roots and the access rules.
 */
function reviewSharedViewProgress(
  input: Stage1Input & {
    projectDir: string;
    accessRoots: readonly CompiledAccessRoot[];
    accessIo: WorktreeFsIo;
  },
): { block: true; reason: string } | undefined {
  const { command, projectDir } = input;
  const blocked = (why: string) => ({
    block: true as const,
    reason: `Shell sandbox (shared host): blocked "${command}" — ${why}`,
  });
  const stage1 = checkStage1Paths({ ...input, paths: [projectDir] });
  if ("block" in stage1) return stage1.block;
  if (stage1.unresolved.length > 0) {
    return blocked(`the project directory "${projectDir}" is given by a shell variable`);
  }
  const { workplace, mountInfo, allowedRoots, isPathAllowed, accessRoots, accessIo } = input;
  const native = mountInfo
    ? normalizeMsysPath(projectDir, mountInfo.mounts, mountInfo.cygdrivePrefix)
    : projectDir;
  if (native === null || (process.platform === "win32" && /^[a-z]:(?![/\\])/i.test(native))) {
    return blocked("the project directory cannot be resolved");
  }
  const directory = nodePath.resolve(workplace, native);
  const policy = {
    roots: accessRoots,
    canRead: (p: string) => isPathAllowed(p, workplace, allowedRoots),
  };
  const realDirectory = authorizedTaskflowPath(directory, "directory", policy, accessIo);
  if (!realDirectory) return blocked("the project directory is not readable");
  for (const parent of new Set([directory, realDirectory])) {
    if (!authorizedTaskflowPath(nodePath.join(parent, "progress.md"), "file", policy, accessIo)) {
      return blocked("the project's progress.md is not readable");
    }
  }
  console.log("[shell-review] shared-host view_progress exception: %s", command);
  return undefined;
}

/** The engines `pi.workspaceSandbox.shellReviewEngine` selects. */
type ShellReviewEngine = "llm" | "decider";

const ENGINE_SETTING = "pi.workspaceSandbox.shellReviewEngine";

/** What reviewShellCommand returns: a block with its reason, or undefined to let the command run. */
type ShellReviewOutcome = { block: true; reason: string } | undefined;

export async function reviewShellCommand(
  options: ReviewShellCommandOptions,
): Promise<ShellReviewOutcome> {
  // The engine, read per command, so a change applies from the next command without a reload. A
  // value that names no engine blocks before either engine runs, naming the setting and the value.
  const engine =
    platform().config.getConfiguration("pi").get<string>("workspaceSandbox.shellReviewEngine") ??
    "llm";
  if (engine !== "llm" && engine !== "decider") {
    const reason = `Shell sandbox: ${ENGINE_SETTING} is ${JSON.stringify(engine)}, which names no engine — set it to "llm" or "decider"`;
    console.warn("[shell-review] %s", reason);
    return { block: true, reason };
  }
  const front = await reviewShellFront(options);
  if ("done" in front) return front.done;
  return engine === "llm" ? reviewWithJudge(options, front) : reviewWithDecider(options, front);
}

/** What the shared stages leave to the engine's back half. */
interface ShellReviewFront {
  accessRoots: readonly CompiledAccessRoot[];
  rulesInEffect: boolean;
  judgeAccess: JudgeAccessRules | undefined;
  workplace: string;
  /** The pre-pass, dropped for a powershell command. */
  prepass: ShellReviewPrepass | undefined;
  /** The Git Checkpoint bridge, dropped for a powershell command and on a shared host. */
  checkpoint: CheckpointBridge | undefined;
  sharedHost: SharedHostReviewConfig | undefined;
  confirmIfAvailable: (title: string, ask: () => Promise<boolean>) => boolean | Promise<boolean>;
  mountInfo: MsysMountInfo | undefined;
  /** Started by the shared-host floor; otherwise the back half starts it (`startPrepass`). */
  prepassPromise: Promise<PrepassResult | null> | undefined;
  sharedScratchConfined: boolean;
  /** Shared host: the floor passed exactly one run of a script in the session's own scratch directory. */
  sharedOwnScratchScript: boolean;
  startPrepass: () => Promise<PrepassResult | null> | undefined;
}

/**
 * The stages both engines share, before the engine's own work: the dialect guards, the MSYS mount
 * table, and on a shared host the floor, the `view_progress.py` exception and the access rules.
 * `done` carries the outcome when one of them decides the command.
 */
async function reviewShellFront(
  options: ReviewShellCommandOptions,
): Promise<{ done: ShellReviewOutcome } | ShellReviewFront> {
  const {
    command,
    allowedRoots,
    bundledRoots,
    ctx,
    isPathAllowed,
    dialect,
    mountInfoPromise,
    worktree,
  } = options;
  const accessRoots = options.accessRoots ?? [];
  const rulesInEffect = accessRoots.some((root) => root.file !== undefined);
  const judgeAccess =
    options.judgeAccess ?? (rulesInEffect ? judgeAccessRulesFromRoots(accessRoots) : undefined);
  const workplace =
    worktree?.readout.toolWorkplace(ctx.sessionManager.getSessionId(), ctx.cwd) ?? ctx.cwd;
  // §3.2: the MSYS layer translates Git Bash's `/c/...` dialect back to
  // Windows form. PowerShell writes Windows paths to begin with, so running
  // that translation over a PowerShell `-Path` argument would corrupt the
  // string the allow check is about to judge. Enforced here rather than only
  // at the call site: a future caller that wires mount info into the
  // PowerShell path would otherwise silently change what gets checked.
  // Warn-and-ignore rather than block — the correct behavior for this dialect
  // is "no normalization", which is exactly what ignoring produces.
  let msysMountInfoPromise = mountInfoPromise;
  if (dialect === "powershell" && msysMountInfoPromise) {
    console.warn(
      "[shell-review] ignoring MSYS mount info for a powershell command — the MSYS path dialect does not apply to PowerShell",
    );
    msysMountInfoPromise = undefined;
  }
  // Same rule for the pre-pass: tree-sitter-bash parses PowerShell text as valid bash, so its
  // candidates and floor would describe a different program.
  let prepass = options.prepass;
  if (dialect === "powershell" && prepass) {
    console.warn(
      "[shell-review] ignoring the bash pre-pass for a powershell command — the bash grammar does not apply to PowerShell",
    );
    prepass = undefined;
  }
  // Same rule for the Checkpoint bridge: it decides whether a snapshot will be taken by the
  // bash patterns, not the PowerShell ones.
  let checkpoint = options.checkpoint;
  if (dialect === "powershell" && checkpoint) {
    console.warn(
      "[shell-review] ignoring the Git Checkpoint bridge for a powershell command — it classifies commands with the bash patterns",
    );
    checkpoint = undefined;
  }
  // A shared host takes no snapshot of the owner's working tree for a user's command, and the
  // bridge's outlook reads Git state, which a shared host does not collect.
  const sharedHost = options.sharedHost;
  if (sharedHost) checkpoint = undefined;
  const confirmIfAvailable = (title: string, ask: () => Promise<boolean>) => {
    if (!sharedHost) return ask();
    console.warn(
      "[shared-host] refused dialog %s",
      JSON.stringify({
        sessionId: ctx.sessionManager.getSessionId(),
        origin: "shell-review",
        title,
      }),
    );
    return false;
  };

  // MSYS mount-table resolution first (before the engine's own work: the
  // model-resolution/auth work, or the decider request): if the fetch that started in the
  // factory (R-M1) came back null, every path check downstream would be untrustworthy, so block
  // now rather than spending a review on a command that will be blocked regardless
  // (mirrors the shell-guard-before-shellReview cost-avoidance ordering,
  // R-L1). Absent `mountInfoPromise` (non-win32, or shellReview's caller never
  // started a fetch) is NOT a failure — it means nothing to normalize.
  let mountInfo: MsysMountInfo | undefined;
  if (msysMountInfoPromise) {
    const info = await msysMountInfoPromise;
    if (info === null) {
      return {
        done: {
          block: true,
          reason:
            `Shell sandbox: blocked "${command}" — could not determine this session's MSYS ` +
            `path-dialect mount table`,
        },
      };
    }
    mountInfo = info;
  }

  // The parse of the pre-pass. Started where it overlaps the git probe and the engine's request
  // (the judge call or the decider request); a shared host starts it first, since the floor below
  // needs it before anything else.
  let prepassPromise: Promise<PrepassResult | null> | undefined;
  // Shared host: the floor read the whole command and every write it makes lies in the scratch
  // directory (isScratchConfined). Only the engine's final dialog uses it.
  let sharedScratchConfined = false;
  // Shared host: the command is one run of a script in the session's own scratch directory
  // (isOwnScratchScriptRun). Only engine `llm`'s final dialog uses it.
  let sharedOwnScratchScript = false;
  const startPrepass = (): Promise<PrepassResult | null> | undefined => {
    const prepassStarted = Date.now();
    return prepass
      ?.run(prepass.input)
      .then((r) => {
        console.log(
          "[shell-review] prepass status=%s (%dms)",
          r.status,
          Date.now() - prepassStarted,
        );
        return r;
      })
      .catch((err: unknown) => {
        console.warn(
          "[shell-review] prepass threw: %s",
          err instanceof Error ? err.message : String(err),
        );
        return null;
      });
  };

  // Shared-host floor: before the engine's own work (the model, auth and the judge, or the
  // decider settings and request). It decides from the parse alone; a parse that is missing,
  // failed or unavailable denies, and a deny is a block without a dialog.
  if (sharedHost) {
    prepassPromise = startPrepass();
    const parsed = prepass ? await prepassPromise : undefined;
    const floorEnv = {
      cwd: workplace,
      bundledRoots,
      normalizePath: (p: string) =>
        mountInfo ? normalizeMsysPath(p, mountInfo.mounts, mountInfo.cygdrivePrefix) : p,
      dialect,
      writeAllowed: (target: string) => sharedWriteAllowed(sharedWritePlacesOf(sharedHost), target),
    };
    const floorInput = prepass?.input ?? command;
    const decision = evaluateSharedHostFloor(floorInput, parsed, sharedHost, floorEnv);
    sharedScratchConfined =
      decision.kind === "pass" && isScratchConfined(floorInput, parsed, sharedHost, floorEnv);
    sharedOwnScratchScript =
      decision.kind === "pass" && isOwnScratchScriptRun(floorInput, parsed, sharedHost, floorEnv);
    if (decision.kind === "deny") {
      console.warn(
        "[shell-review] shared-host floor deny: rule=%s reason=%s command=%s",
        decision.rule,
        decision.reason,
        command,
      );
      return {
        done: {
          block: true,
          reason: `Shell sandbox (shared host): blocked "${command}" — ${decision.reason}`,
        },
      };
    }
    if (decision.kind === "view-progress" && parsed) {
      const done = reviewSharedViewProgress({
        paths: [],
        command,
        dialect,
        mountInfo,
        workplace,
        allowedRoots,
        isPathAllowed,
        projectDir: decision.projectDir,
        accessRoots,
        accessIo: options.accessIo ?? defaultWorktreeFsIo,
      });
      return { done };
    }
    const access = checkShellAccess({
      parsed: parsed ?? undefined,
      workplace,
      dialect,
      roots: accessRoots,
      io: options.accessIo ?? defaultWorktreeFsIo,
      mountInfo,
      sharedPaths: {
        writePlaces: sharedWritePlacesOf(sharedHost),
        canRead: (p) => isPathAllowed(p, workplace, allowedRoots),
        readRoots: allowedRoots,
        closedPlaces: sharedHost.closedPlaces,
      },
    });
    if (access.kind === "block") return { done: { block: true, reason: access.reason } };
  }

  return {
    accessRoots,
    rulesInEffect,
    judgeAccess,
    workplace,
    prepass,
    checkpoint,
    sharedHost,
    confirmIfAvailable,
    mountInfo,
    prepassPromise,
    sharedScratchConfined,
    sharedOwnScratchScript,
    startPrepass,
  };
}

/**
 * Engine `llm`: the review model, its auth and provider, Git state, the judge, then stage 1 on the
 * judge's paths with the pre-pass's, the access rules with the judge's `restricted`, and the
 * verdict dialogs.
 */
async function reviewWithJudge(
  options: ReviewShellCommandOptions,
  front: ShellReviewFront,
): Promise<ShellReviewOutcome> {
  const {
    command,
    allowedRoots,
    bundledRoots,
    mode,
    ctx,
    isPathAllowed,
    dialect,
    rawCommand,
    toolName,
    toolCallId,
  } = options;
  const {
    accessRoots,
    rulesInEffect,
    judgeAccess,
    workplace,
    prepass,
    checkpoint,
    sharedHost,
    confirmIfAvailable,
    mountInfo,
    sharedScratchConfined,
    sharedOwnScratchScript,
    startPrepass,
  } = front;
  let { prepassPromise } = front;
  const config = platform().config.getConfiguration("pi");
  const reviewProvider = config.get<string>("workspaceSandbox.shellReviewProvider") || "";
  const reviewModelId = config.get<string>("workspaceSandbox.shellReviewModel") || "";
  const resolution = resolveReviewModel(reviewProvider, reviewModelId, ctx);
  if (!resolution.ok) {
    console.warn("[shell-review] %s", resolution.reason);
    return { block: true, reason: resolution.reason };
  }
  const model = resolution.model;

  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
  if (!auth.ok) {
    console.warn("[shell-review] auth failed for model %s: %s", model.id, auth.error);
    return { block: true, reason: `Shell sandbox: auth failed for review model "${model.id}"` };
  }
  if (!auth.apiKey) {
    console.warn("[shell-review] no API key for model %s", model.id);
    return { block: true, reason: `Shell sandbox: no API key for review model "${model.id}"` };
  }

  // The model resolved above only names a provider id; the composed Provider
  // object (streamSimple entry point) is a separate lookup that can fail even
  // when the model itself was found — e.g. a provider extension that hasn't
  // finished registering. Fail-closed here rather than letting
  // extractPathsViaLLM hit a TypeError on `provider.streamSimple`.
  const provider = ctx.modelRegistry.getProvider(model.provider);
  if (!provider) {
    console.warn("[shell-review] no provider object for provider id %s", model.provider);
    return {
      block: true,
      reason: `Shell sandbox: provider "${model.provider}" resolved a model but no provider object is registered — provider extension not loaded?`,
    };
  }

  // Git state (irreversibility axis, R1). Only collected when a workspace is
  // open — a no-folder session has no roots to probe, and extractPathsViaLLM
  // treats an omitted gitState as "no repository state collected" rather than
  // "clean" (see the system prompts' "If no Git state block is given" clause).
  const roots = platform()
    .workspace.folders()
    .map((f) => f.fsPath);
  // A bound session's uncommitted changes live in B, which is usually outside every workspace
  // folder; it is probed in addition to them.
  if (workplace !== ctx.cwd && !roots.includes(workplace)) roots.push(workplace);
  // Started before the git probe and the judge call so the parse (and, on the first command
  // in the process, the wasm load) overlaps them. A throw is logged and read as a parser
  // failure on this command (floor below), never as a block.
  if (!sharedHost) prepassPromise = startPrepass();
  // A shared host collects no Git state: that probe runs git in the owner's repositories, where
  // repository-configured programs may run. The judge then sees no repository state, which it
  // reads as unknown, not as clean.
  const collectedStates =
    !sharedHost && roots.length > 0 ? await collectGitState(roots) : undefined;
  let gitState = collectedStates ? formatGitStateForPrompt(collectedStates) : undefined;
  // Git Checkpoint: only with a Git state block to extend (no roots → no fact and no ensure). A
  // fact is given to the judge only when the bridge promises a snapshot; a bridge that throws
  // is read as no fact, which is today's review.
  let checkpointOutlook: CheckpointOutlook | undefined;
  if (checkpoint && collectedStates && gitState !== undefined) {
    try {
      checkpointOutlook = await checkpoint.outlook({
        sessionId: ctx.sessionManager.getSessionId(),
        toolName,
        rawCommand,
        workplaceGitState: await workplaceGitStateOf(collectedStates, workplace),
      });
    } catch (err) {
      console.warn(
        "[shell-review] checkpoint outlook threw: %s",
        err instanceof Error ? err.message : String(err),
      );
    }
    console.log(
      "[shell-review] checkpoint outlook: %s",
      checkpointOutlook?.kind === "none"
        ? `none (${checkpointOutlook.reason})`
        : checkpointOutlook?.kind,
    );
    const fact = checkpointOutlook ? checkpointFactBlock(checkpointOutlook) : null;
    if (fact) gitState = `${gitState}\n\n${fact}`;
  }

  // `dialect` is logged because it is the only observable evidence that the
  // PowerShell prompt (not the bash one) was actually selected for a
  // powershell tool_call — see 03-execute.md §9's positive-control note.
  console.log(
    "[shell-review] reviewing command: %s (model=%s, mode=%s, dialect=%s)",
    command,
    model.id,
    mode,
    dialect,
  );
  // callJudge rather than extractPathsViaLLM (its own thin wrapper): identical
  // request and identical logging, but it also hands back WHY a review failed.
  // Every other fail-closed branch in this function names its cause in the
  // block reason (model unresolved / auth / provider / mount table); collapsing
  // all seven judge-response failures into one opaque string was the odd one
  // out, and it left the agent unable to tell a timeout (worth retrying) from a
  // malformed response (not worth retrying).
  const { outcome } = await callJudge(
    command,
    workplace,
    mode,
    dialect,
    model,
    provider,
    { apiKey: auth.apiKey!, headers: auth.headers },
    gitState,
    undefined,
    judgeAccess,
  );

  if (outcome === null || !outcome.ok) {
    console.log("[shell-review] result:", null);
    // outcome === null means the call itself threw (no response to evaluate).
    const detail =
      outcome === null ? "the review call failed" : JUDGE_FAILURE_DETAIL[outcome.cause];
    return {
      block: true,
      reason: `Shell sandbox: review model failed to analyze command — ${detail}`,
    };
  }
  const result = outcome.value;
  console.log("[shell-review] result:", result);
  const prepassResult = prepassPromise ? await prepassPromise : undefined;

  // Stage 1 checks the union of the judge's paths, the entries of its `reads` missing from `paths`
  // (the response parse adds each to `paths`; a result that did not come through it may still lack
  // one), and the pre-pass's enforced candidates (literal values in a redirect / cd / pushd /
  // source / . / git -C / --git-dir= / --work-tree= position). A candidate goes through the same
  // loop and the same rules as a judge path; where it came from is logged only. The union can only
  // make stage 1 stricter.
  const checkedPaths = [...result.paths];
  const readsOnly = (result.reads ?? []).filter((p) => !result.paths.includes(p));
  for (const p of readsOnly) if (!checkedPaths.includes(p)) checkedPaths.push(p);
  if (readsOnly.length > 0) {
    console.log("[shell-review] judge reads not listed in paths: %s", readsOnly.join(", "));
  }
  if (prepassResult) {
    const added: string[] = [];
    for (const c of prepassResult.enforcedPathCandidates) {
      if (checkedPaths.includes(c.value)) continue;
      checkedPaths.push(c.value);
      added.push(c.value);
    }
    if (added.length > 0) {
      console.log(
        "[shell-review] prepass-enforced paths not reported by judge: %s",
        added.join(", "),
      );
    }
    // Observed candidates (literal absolute or `..` words outside path positions) are not
    // checked here: they include regexes, option values and `cmd //c`. A shared session checks
    // the ones that land in a closed place (checkShellAccess). The ones the judge did not report
    // are logged to measure the judge's path recall.
    const missed = prepassResult.observedPathCandidates
      .filter((c) => !result.paths.includes(c.value) && !result.paths.includes(c.raw))
      .map((c) => c.value);
    if (missed.length > 0) {
      console.log(
        "[shell-review] prepass-observed paths not reported by judge: %s",
        missed.join(", "),
      );
    }
  }

  // Evaluation order (spec): paths before verdict. A path violation blocks
  // even when the model judged the command "ok" — path enforcement is the
  // deterministic, non-negotiable check; the verdict only governs the softer
  // confirm-or-block branch below.
  const stage1 = checkStage1Paths({
    paths: checkedPaths,
    command,
    dialect,
    mountInfo,
    workplace,
    allowedRoots,
    isPathAllowed,
  });
  if ("block" in stage1) return stage1.block;
  const unresolvedPaths = stage1.unresolved;

  // Access rules, only while some root has rules in effect: after the allowed-roots check and
  // before the variable-path confirmation, so the bundled-tooling exemption below never skips
  // them. A shortfall blocks (a git command that writes a checkout short of write included);
  // restricted paths the judge says the command reaches are asked about in their own dialog;
  // relative paths and checkout-writing git commands from a start the parser could not follow join
  // the variable-path confirmation.
  let accessUnknown: string[] = [];
  let accessUnknownGit: string[] = [];
  if (rulesInEffect) {
    const access = checkShellAccess({
      result,
      parsed: dialect === "bash" && prepassResult?.status === "ok" ? prepassResult : undefined,
      workplace,
      dialect,
      roots: accessRoots,
      io: options.accessIo ?? defaultWorktreeFsIo,
      mountInfo,
      sharedPaths: sharedHost
        ? {
            writePlaces: sharedWritePlacesOf(sharedHost),
            canRead: (p) => isPathAllowed(p, workplace, allowedRoots),
            readRoots: allowedRoots,
            closedPlaces: sharedHost.closedPlaces,
          }
        : undefined,
    });
    if (access.kind === "block") {
      console.log("[shell-review] access rules block: %s", access.reason);
      return { block: true, reason: `Shell sandbox: blocked "${command}" — ${access.reason}` };
    }
    accessUnknown = access.unknownBase;
    accessUnknownGit = access.unknownGit;
    if (access.restricted.length > 0) {
      const listed = access.restricted.map((hit) => hit.path).join(", ");
      console.log("[shell-review] access rules: the judge names restricted paths: %s", listed);
      if (
        !(await confirmIfAvailable(RESTRICTED_PATHS_HEADING, () =>
          confirmRestricted(ctx, command, access.restricted, result.reason),
        ))
      ) {
        return {
          block: true,
          reason: `Blocked by user — the command reaches paths the access rules restrict: ${listed}`,
        };
      }
    }
  }

  // A path position the pre-pass could not resolve to a fixed value (`> "$OUT"`, `cd "$DIR"`,
  // `source $RC`) joins the judge's variable paths: the value is known only to the shell.
  const prepassUnresolved = (prepassResult?.unresolvedPathPositions ?? []).filter(
    (raw) => !unresolvedPaths.some((p) => withoutQuotes(p) === withoutQuotes(raw)),
  );

  // Verdict floor: applied after the judge and before the exemption. A parse failure or an
  // interpreter sink raises "ok" to "undetermined"; it never lowers a verdict, and the judge
  // is never skipped. An unavailable parser raises nothing.
  let reviewed: ShellReviewResult = result;
  const floorNote =
    prepassResult === undefined || reviewed.verdict !== "ok"
      ? null
      : prepassFloorNote(prepassResult, "llm");
  if (floorNote) {
    console.log("[shell-review] prepass floor: %s", floorNote);
    reviewed = {
      ...reviewed,
      verdict: "undetermined",
      reason: reviewed.reason ? `${reviewed.reason}\n\n${floorNote}` : floorNote,
    };
  }

  // Stage 1 could not finish for these paths, so the command reaches the user
  // rather than the allow check. Placed before BOTH the verdict-ok early
  // return and the S1 bundled-tooling exemption below: the exemption
  // overrides step 2's verdict confirmation only, and a stage-1 path
  // uncertainty is not a verdict — an exempt command whose paths could not be
  // checked is still asked about. An "ok" verdict is escalated to
  // "undetermined" so the dialog says the effect could not be determined,
  // which is exactly what happened.
  if (
    unresolvedPaths.length > 0 ||
    prepassUnresolved.length > 0 ||
    accessUnknown.length > 0 ||
    accessUnknownGit.length > 0
  ) {
    const notes: string[] = [];
    if (unresolvedPaths.length > 0) {
      console.log(
        "[shell-review] path(s) given by a shell variable, cannot be checked against the allowed roots: %s",
        unresolvedPaths.join(", "),
      );
      notes.push(
        `Path(s) given by a shell variable — ${unresolvedPaths.join(", ")} — cannot be checked ` +
          `against the allowed roots: their value is known only to the shell that runs the command.`,
      );
    }
    if (prepassUnresolved.length > 0) {
      console.log(
        "[shell-review] prepass path position(s) without a fixed value, cannot be checked against the allowed roots: %s",
        prepassUnresolved.join(", "),
      );
      notes.push(
        `Path(s) in a redirect, cd, pushd, source or git -C position — ${prepassUnresolved.join(", ")} — ` +
          `cannot be checked against the allowed roots: their value is set only when the shell ` +
          `expands them.`,
      );
    }
    if (accessUnknown.length > 0) {
      console.log(
        "[shell-review] relative path(s) after a directory change the parser cannot follow, cannot be checked against the access rules: %s",
        accessUnknown.join(", "),
      );
      notes.push(
        `Relative path(s) — ${accessUnknown.join(", ")} — cannot be checked against the access ` +
          `rules: they follow a directory change the command parser cannot follow, so where they ` +
          `land is known only when the command runs.`,
      );
    }
    if (accessUnknownGit.length > 0) {
      console.log(
        "[shell-review] git command(s) that change a checkout, run after a directory change the parser cannot follow: %s",
        accessUnknownGit.join(", "),
      );
      notes.push(
        `Git command(s) that change a checkout — ${accessUnknownGit.join(", ")} — run after a ` +
          `directory change the command parser cannot follow, so whether the checkout they change ` +
          `is read-only cannot be checked against the access rules.`,
      );
    }
    const pathNote = notes.join("\n\n");
    const escalated: ShellReviewResult = {
      ...reviewed,
      verdict: reviewed.verdict === "ok" ? "undetermined" : reviewed.verdict,
      reason: reviewed.reason ? `${reviewed.reason}\n\n${pathNote}` : pathNote,
    };
    if (
      !(await confirmIfAvailable("Command effect could not be determined", () =>
        confirmIrreversible(ctx, command, escalated),
      ))
    ) {
      return { block: true, reason: "Blocked by user" };
    }
    return undefined;
  }

  if (reviewed.verdict === "ok") {
    // The judge was told a snapshot is taken immediately before this command. Allowing it
    // before that is true would let the command run on the judge's say-so alone, so the
    // snapshot is taken now. A snapshot of this turn that already existed when the judge was
    // asked (`turn_snapshot_exists`) needs nothing more: the later auto-checkpoint handler
    // links the same id to this tool call.
    if (checkpoint && checkpointOutlook?.kind === "will_snapshot") {
      const failure = await checkpointEnsureFailure(
        checkpoint,
        ctx.sessionManager.getSessionId(),
        toolName,
        rawCommand,
        toolCallId,
      );
      if (failure !== null) {
        console.log("[shell-review] checkpoint ensure failed: %s", failure);
        const note = `The review relied on a Git Checkpoint that could not be taken as described: ${failure}`;
        const unrelied: ShellReviewResult = {
          ...reviewed,
          verdict: "undetermined",
          reason: reviewed.reason ? `${reviewed.reason}\n\n${note}` : note,
        };
        if (
          !(await confirmIfAvailable("Command effect could not be determined", () =>
            confirmIrreversible(ctx, command, unrelied),
          ))
        ) {
          return { block: true, reason: "Blocked by user" };
        }
      }
    }
    return undefined;
  }

  // S1 (2026-08-07, bashreview-exempt-bundled-tooling.md): bundled-tooling
  // authorization — skip verdict confirmation ENTIRELY (even for
  // "irreversible"/"undetermined") for a plain invocation of the host's own
  // bundled tooling. Placed after stage 1 (which still ran unconditionally
  // above) AND after the verdict-ok early return — an "ok" verdict already
  // passes without confirmation, so evaluating the exemption there would
  // only emit a "skipping confirmation" log for a command where nothing was
  // skipped (implementation review m3). It therefore overrides step 2's
  // confirm below only — never step 1's deterministic path check. Reuses the
  // SAME MSYS normalization stage 1 just applied (closure over `mountInfo`)
  // rather than judging the raw path, which would miss the MSYS form the env
  // preamble tells the model to write (the task's "本タスクの免除設計への帰結"
  // section).
  const normalizePath = (p: string): string | null =>
    mountInfo ? normalizeMsysPath(p, mountInfo.mounts, mountInfo.cygdrivePrefix) : p;
  // bash only: the exemption reads tree-sitter-bash's parse (inside "..." only `\"` is an
  // escape), but PowerShell also reads typographic quotes (U+2018-U+201F) as quotes, so text
  // that is one argument to bash can be several to PowerShell. No pre-pass result (none passed,
  // or a PowerShell command) means no exemption.
  // A shared host has no such exemption: the floor already refused the host's bundled scripts,
  // bar the one `view_progress.py` invocation, which never reaches here.
  if (
    !sharedHost &&
    dialect === "bash" &&
    prepass !== undefined &&
    prepassResult !== undefined &&
    isBundledToolingExemptCommand(
      prepass.input,
      prepassResult,
      workplace,
      bundledRoots,
      isPathAllowed,
      normalizePath,
    )
  ) {
    console.log(
      "[shell-review] bundled-tooling exemption: skipping %s confirmation for %s",
      reviewed.verdict,
      command,
    );
    return undefined;
  }

  // A shared host answers every dialog with "no". A command confined to the session's scratch
  // directory cannot reach what the host protects, so the judge's "irreversible" or
  // "undetermined" is about the visitor's own scratch files: it runs without the dialog. The
  // path, access-rule and restricted-path checks above have already run for it.
  if (sharedHost && sharedScratchConfined) {
    console.log(
      "[shell-review] shared host: %s verdict on a command confined to the scratch directory, allowed without a dialog: %s",
      reviewed.verdict,
      command,
    );
    return undefined;
  }

  // A run of a script in the session's own scratch directory: the judge sees its path and
  // arguments, not the script, so "undetermined" runs without the dialog. "irreversible" goes on
  // to the dialog a shared host refuses, as does any verdict on code given as text or on a script
  // anywhere else.
  if (sharedHost && sharedOwnScratchScript && reviewed.verdict === "undetermined") {
    console.log(
      "[shell-review] shared host: undetermined verdict on a run of the session's own scratch script, allowed without a dialog: %s",
      command,
    );
    return undefined;
  }

  // irreversible / undetermined: ask the user rather than silently blocking.
  // Fail-closed (block, above) is reserved for a failure of the judging
  // device itself (no model, auth failure, or a null/shape-gate result) —
  // never for the model's own "irreversible" or "undetermined" verdict, which
  // the user can resolve with knowledge the model doesn't have.
  const allow = await confirmIfAvailable(
    reviewed.verdict === "irreversible"
      ? "Irreversible command detected"
      : "Command effect could not be determined",
    () => confirmIrreversible(ctx, command, reviewed),
  );
  if (!allow) {
    return { block: true, reason: "Blocked by user" };
  }
  return undefined;
}

/**
 * Engine `decider`: the decider settings, Git state, the decider request (started here and run
 * while the deterministic checks finish), stage 1 on the pre-pass's paths, the access rules, then
 * the decider's hits and the rule with the path notes in one dialog.
 */
async function reviewWithDecider(
  options: ReviewShellCommandOptions,
  front: ShellReviewFront,
): Promise<ShellReviewOutcome> {
  const {
    command,
    allowedRoots,
    bundledRoots,
    mode,
    ctx,
    isPathAllowed,
    dialect,
    rawCommand,
    toolName,
    toolCallId,
  } = options;
  const {
    accessRoots,
    rulesInEffect,
    judgeAccess,
    workplace,
    prepass,
    checkpoint,
    sharedHost,
    confirmIfAvailable,
    mountInfo,
    sharedScratchConfined,
    startPrepass,
  } = front;
  let { prepassPromise } = front;
  // The decider settings and the decision models' configuration, read per command. An invalid
  // value falls back to its default (or is dropped) with a warning; nothing here blocks.
  const config = platform().config.getConfiguration("pi");
  const { settings: decider, warnings: settingWarnings } = parseDeciderSettings({
    threshold: config.get<number>("workspaceSandbox.shellReviewDeciderThreshold") ?? 0.4,
    timeoutSeconds: config.get<number>("workspaceSandbox.shellReviewDeciderTimeoutSeconds") ?? 30,
  });
  for (const warning of settingWarnings) console.warn("[shell-review] %s", warning);
  const decisionModels = readDecisionModelsSettings();

  // Git state. Only collected when a workspace is open — a no-folder session has no roots to
  // probe, and the state text then carries no Git state block, which the questions read as
  // "no repository state collected" rather than "clean".
  const roots = platform()
    .workspace.folders()
    .map((f) => f.fsPath);
  // A bound session's uncommitted changes live in B, which is usually outside every workspace
  // folder; it is probed in addition to them.
  if (workplace !== ctx.cwd && !roots.includes(workplace)) roots.push(workplace);
  // Started before the git probe and the decider request so the parse (and, on the first command
  // in the process, the wasm load) overlaps them. A throw is logged and read as a parser
  // failure on this command (floor below), never as a block.
  if (!sharedHost) prepassPromise = startPrepass();
  // A shared host collects no Git state: that probe runs git in the owner's repositories, where
  // repository-configured programs may run. The decider then sees no repository state, which the
  // questions read as unknown, not as clean.
  const collectedStates =
    !sharedHost && roots.length > 0 ? await collectGitState(roots) : undefined;
  let gitState = collectedStates ? formatGitStateForPrompt(collectedStates) : undefined;
  // Git Checkpoint: only with a Git state block to extend (no roots → no fact and no ensure). A
  // fact is given to the decider only when the bridge promises a snapshot; a bridge that throws
  // is read as no fact.
  let checkpointOutlook: CheckpointOutlook | undefined;
  if (checkpoint && collectedStates && gitState !== undefined) {
    try {
      checkpointOutlook = await checkpoint.outlook({
        sessionId: ctx.sessionManager.getSessionId(),
        toolName,
        rawCommand,
        workplaceGitState: await workplaceGitStateOf(collectedStates, workplace),
      });
    } catch (err) {
      console.warn(
        "[shell-review] checkpoint outlook threw: %s",
        err instanceof Error ? err.message : String(err),
      );
    }
    console.log(
      "[shell-review] checkpoint outlook: %s",
      checkpointOutlook?.kind === "none"
        ? `none (${checkpointOutlook.reason})`
        : checkpointOutlook?.kind,
    );
    const fact = checkpointOutlook ? checkpointFactBlock(checkpointOutlook) : null;
    if (fact) gitState = `${gitState}\n\n${fact}`;
  }

  // The decider request starts here and runs while the pre-pass finishes and the deterministic
  // checks below run. A block by them aborts it; classifyShellReview never rejects, so an aborted
  // request left unawaited raises nothing.
  const questions = deciderQuestions(
    deciderPublic({ dialect, command, cwd: workplace, allowedRoots, rules: judgeAccess }),
    ADOPTED_PROFILE,
  );
  const binding = decisionModels.roles[SHELL_REVIEW_ROLE.id];
  console.log(
    "[shell-review] reviewing command: %s (decider=%s, questions=%d, mode=%s, dialect=%s)",
    command,
    binding ? `${binding.provider}/${binding.model}` : "(no model bound)",
    Object.keys(questions).length,
    mode,
    dialect,
  );
  const deciderController = new AbortController();
  const deciderPromise = classifyShellReview(ctx, {
    state: buildDeciderState(command, workplace, gitState),
    questions,
    config: decisionModels,
    timeoutMs: decider.timeoutMs,
    signal: deciderController.signal,
  });
  const blockedBefore = (reason: string) => {
    deciderController.abort();
    return { block: true as const, reason };
  };

  const prepassResult = prepassPromise ? await prepassPromise : undefined;

  // Stage 1 checks the pre-pass's enforced candidates (literal values in a redirect / cd / pushd /
  // source / . / git -C / --git-dir= / --work-tree= position). A path violation blocks whatever
  // the decider answers: the deterministic check is not negotiable.
  const stage1 = checkStage1Paths({
    paths: (prepassResult?.enforcedPathCandidates ?? []).map((c) => c.value),
    command,
    dialect,
    mountInfo,
    workplace,
    allowedRoots,
    isPathAllowed,
  });
  if ("block" in stage1) return blockedBefore(stage1.block.reason);
  const unresolvedPaths = stage1.unresolved;

  // Access rules, only while some root has rules in effect: after the allowed-roots check and
  // before the decider's answer, so neither the bundled-tooling exemption nor a shared host's
  // scratch rule ever skips them. A shortfall blocks (a git command that writes a checkout short
  // of write included); relative paths and checkout-writing git commands from a start the parser
  // could not follow join the path notes.
  let accessUnknown: string[] = [];
  let accessUnknownGit: string[] = [];
  if (rulesInEffect) {
    const access = checkShellAccess({
      parsed: dialect === "bash" && prepassResult?.status === "ok" ? prepassResult : undefined,
      workplace,
      dialect,
      roots: accessRoots,
      io: options.accessIo ?? defaultWorktreeFsIo,
      mountInfo,
      sharedPaths: sharedHost
        ? {
            writePlaces: sharedWritePlacesOf(sharedHost),
            canRead: (p) => isPathAllowed(p, workplace, allowedRoots),
            readRoots: allowedRoots,
            closedPlaces: sharedHost.closedPlaces,
          }
        : undefined,
    });
    if (access.kind === "block") {
      console.log("[shell-review] access rules block: %s", access.reason);
      return blockedBefore(`Shell sandbox: blocked "${command}" — ${access.reason}`);
    }
    accessUnknown = access.unknownBase;
    accessUnknownGit = access.unknownGit;
  }

  // The decider's answer. Any failure blocks (fail-closed), naming the cause; a failed call also
  // says what the bound model's server answers now.
  const outcome = await deciderPromise;
  if (!outcome.ok) {
    console.warn(
      "[shell-review] decider failed: cause=%s detail=%s (%dms)",
      outcome.cause,
      outcome.detail,
      outcome.latencyMs,
    );
    const note = outcome.cause === "error" ? await deciderServerNote(decisionModels) : undefined;
    return { block: true, reason: deciderFailureReason(outcome.cause, outcome.detail, note) };
  }
  console.log(
    "[shell-review] decider scores from %s/%s (%dms): %j",
    outcome.model.provider,
    outcome.model.id,
    outcome.latencyMs,
    outcome.scores,
  );
  if (!outcome.measuredMatch) {
    console.warn(
      "[shell-review] the decider model %s/%s is not the model the questions and the threshold were measured with (%s)",
      outcome.model.provider,
      outcome.model.id,
      SHELL_REVIEW_ROLE.measured?.model,
    );
  }
  const hits = [
    ...deciderHits(outcome.scores, decider.threshold),
    ...ruleHits(ADOPTED_PROFILE, collectedStates ?? []),
  ];
  if (hits.length > 0) {
    console.log("[shell-review] decider hits: %s", hits.map((hit) => hit.id).join(", "));
  }
  const accessLines = hits
    .filter((hit) => hit.kind === "access")
    .map((hit) => hitLine(hit, decider.threshold));
  // Irreversibility-kind reasons: the irreversibility questions and rule, and the parser floor (a
  // parse failure or an interpreter sink). An unavailable parser adds nothing.
  const irreversibilityLines = hits
    .filter((hit) => hit.kind === "irreversibility")
    .map((hit) => hitLine(hit, decider.threshold));
  const floorNote = prepassResult === undefined ? null : prepassFloorNote(prepassResult, "decider");
  if (floorNote) {
    console.log("[shell-review] prepass floor: %s", floorNote);
    irreversibilityLines.push(floorNote);
  }

  // A path position the pre-pass could not resolve to a fixed value (`> "$OUT"`, `cd "$DIR"`,
  // `source $RC`): the value is known only to the shell.
  const prepassUnresolved = (prepassResult?.unresolvedPathPositions ?? []).filter(
    (raw) => !unresolvedPaths.some((p) => withoutQuotes(p) === withoutQuotes(raw)),
  );

  // Path notes: stage 1 or the access check could not finish for these paths. Nothing skips them,
  // and with any of them neither the bundled-tooling exemption nor a shared host's scratch rule
  // is evaluated: an exempt command whose paths could not be checked is still asked about.
  const pathNotes: string[] = [];
  if (unresolvedPaths.length > 0) {
    console.log(
      "[shell-review] path(s) given by a shell variable, cannot be checked against the allowed roots: %s",
      unresolvedPaths.join(", "),
    );
    pathNotes.push(
      `Path(s) given by a shell variable — ${unresolvedPaths.join(", ")} — cannot be checked ` +
        `against the allowed roots: their value is known only to the shell that runs the command.`,
    );
  }
  if (prepassUnresolved.length > 0) {
    console.log(
      "[shell-review] prepass path position(s) without a fixed value, cannot be checked against the allowed roots: %s",
      prepassUnresolved.join(", "),
    );
    pathNotes.push(
      `Path(s) in a redirect, cd, pushd, source or git -C position — ${prepassUnresolved.join(", ")} — ` +
        `cannot be checked against the allowed roots: their value is set only when the shell ` +
        `expands them.`,
    );
  }
  if (accessUnknown.length > 0) {
    console.log(
      "[shell-review] relative path(s) after a directory change the parser cannot follow, cannot be checked against the access rules: %s",
      accessUnknown.join(", "),
    );
    pathNotes.push(
      `Relative path(s) — ${accessUnknown.join(", ")} — cannot be checked against the access ` +
        `rules: they follow a directory change the command parser cannot follow, so where they ` +
        `land is known only when the command runs.`,
    );
  }
  if (accessUnknownGit.length > 0) {
    console.log(
      "[shell-review] git command(s) that change a checkout, run after a directory change the parser cannot follow: %s",
      accessUnknownGit.join(", "),
    );
    pathNotes.push(
      `Git command(s) that change a checkout — ${accessUnknownGit.join(", ")} — run after a ` +
        `directory change the command parser cannot follow, so whether the checkout they change ` +
        `is read-only cannot be checked against the access rules.`,
    );
  }

  const ask = (reasons: readonly string[]) =>
    confirmIfAvailable(SHELL_REVIEW_FLAGGED_HEADING, () => confirmFlagged(ctx, command, reasons));

  if (pathNotes.length > 0) {
    if (!(await ask([...irreversibilityLines, ...accessLines, ...pathNotes]))) {
      return { block: true, reason: "Blocked by user" };
    }
    return undefined;
  }

  // The bundled-tooling exemption and a shared host's scratch rule skip the irreversibility-kind
  // reasons only; access hits are always asked about.
  let skipIrreversibility = false;
  if (irreversibilityLines.length > 0) {
    // Bundled-tooling authorization: a plain invocation of the host's own bundled tooling. It
    // reuses the MSYS normalization stage 1 applied rather than judging the raw path, which would
    // miss the MSYS form the env preamble tells the model to write. bash only: the exemption reads
    // tree-sitter-bash's parse (inside "..." only `\"` is an escape), but PowerShell also reads
    // typographic quotes (U+2018-U+201F) as quotes, so text that is one argument to bash can be
    // several to PowerShell. No pre-pass result (none passed, or a PowerShell command) means no
    // exemption. A shared host has no such exemption: the floor already refused the host's
    // bundled scripts, bar the one `view_progress.py` invocation, which never reaches here.
    const normalizePath = (p: string): string | null =>
      mountInfo ? normalizeMsysPath(p, mountInfo.mounts, mountInfo.cygdrivePrefix) : p;
    if (
      !sharedHost &&
      dialect === "bash" &&
      prepass !== undefined &&
      prepassResult !== undefined &&
      isBundledToolingExemptCommand(
        prepass.input,
        prepassResult,
        workplace,
        bundledRoots,
        isPathAllowed,
        normalizePath,
      )
    ) {
      console.log(
        "[shell-review] bundled-tooling exemption: skipping irreversibility reasons for %s",
        command,
      );
      skipIrreversibility = true;
    } else if (sharedHost && sharedScratchConfined) {
      // A shared host answers every dialog with "no". A command confined to the session's scratch
      // directory cannot reach what the host protects, so an irreversibility reason is about the
      // visitor's own scratch files.
      console.log(
        "[shell-review] shared host: irreversibility reasons on a command confined to the scratch directory are skipped: %s",
        command,
      );
      skipIrreversibility = true;
    }
  }

  if (irreversibilityLines.length > 0) {
    if (skipIrreversibility) {
      if (accessLines.length > 0 && !(await ask(accessLines))) {
        return { block: true, reason: "Blocked by user" };
      }
      return undefined;
    }
    if (!(await ask([...irreversibilityLines, ...accessLines]))) {
      return { block: true, reason: "Blocked by user" };
    }
    return undefined;
  }

  if (accessLines.length > 0 && !(await ask(accessLines))) {
    return { block: true, reason: "Blocked by user" };
  }

  // No irreversibility reason: the decider was told a snapshot is taken immediately before this
  // command. Allowing it before that is true would let the command run on that fact alone, so the
  // snapshot is taken now. A snapshot of this turn that already existed when the decider was asked
  // (`turn_snapshot_exists`) needs nothing more: the later auto-checkpoint handler links the same
  // id to this tool call.
  if (checkpoint && checkpointOutlook?.kind === "will_snapshot") {
    const failure = await checkpointEnsureFailure(
      checkpoint,
      ctx.sessionManager.getSessionId(),
      toolName,
      rawCommand,
      toolCallId,
    );
    if (failure !== null) {
      console.log("[shell-review] checkpoint ensure failed: %s", failure);
      const note = `The review relied on a Git Checkpoint that could not be taken as described: ${failure}`;
      if (!(await ask([note]))) return { block: true, reason: "Blocked by user" };
    }
  }
  return undefined;
}
