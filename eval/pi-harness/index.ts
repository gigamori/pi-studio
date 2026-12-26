import * as path from "node:path";
import type { Api, Model, Provider, ProviderHeaders, ThinkingLevel } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ModelRegistry,
} from "@earendil-works/pi-coding-agent";
import {
  callJudge,
  type JudgeRequestOptions,
  type ShellDialect,
} from "../../src/extensions/shell-review-core.ts";
import {
  CWD,
  RAW_PREVIEW_MAX,
  dialectForCorpus,
  harnessTagForCorpus,
  hasControlChars,
  hasLostAbsoluteness,
  isNotVerbatim,
  measureObservedMissed,
  parseCorpusName,
  parseModelSpecs,
  parsePatternFilter,
  selectPatterns,
  summarizeCell,
  summarizeModel,
  writeReports,
  type CellSummary,
  type EvalReport,
  type ModelResolutionReport,
  type ModelSpec,
  type Pattern,
  type TrialRecord,
} from "../../src/extensions/shell-review-eval-shared.ts";
import type { SandboxMode } from "../../src/extensions/workspace-sandbox.ts";

// ----------------------------------------------------------------------------
// pi CLI extension harness for shell-review-core.ts's LLM-based irreversibility
// judge. Runs the SAME sampling evaluation as
// ../../src/extensions/shell-review.eval.ts (the vitest harness) — same
// corpora, same corpus/pattern selection, same aggregation, same report format
// (shell-review-eval-shared.ts is the single shared source for all of that) —
// but as a separate `pi` CLI process instead of under vitest.
//
// Registers one command, COMMAND_NAME below. Invoke with:
//   MSYS_NO_PATHCONV=1 pi -e "<absolute path to this file>" -p '/shell-review-eval-run' < /dev/null
// - MSYS_NO_PATHCONV=1: without it, Git Bash mangles the leading "/" of the
//   -p argument into a Windows path.
// - `< /dev/null`: -p (print/non-interactive mode) otherwise blocks forever
//   waiting for stdin EOF.
// - Do NOT add --no-session: it produced a
//   "pi-claude-agent-sdk: deferred model registration skipped: ... stale ctx
//   ..." warning in testing; omitting it worked cleanly (root cause not
//   investigated further).
//
// Model/auth resolution reuses ctx.modelRegistry — the ExtensionContext the
// pi CLI host itself supplies to command handlers — via
// ctx.modelRegistry.find(provider, modelId) / .getApiKeyAndHeaders(model) /
// .getProvider(provider), the exact three calls shell-review.ts's
// reviewShellCommand() makes in production (2026-08-02: getProvider() added
// alongside the ModelRuntime call-path migration — see shell-review-core.ts's
// header comment). This differs from the vitest harness (which builds its own
// ModelRegistry(await ModelRuntime.create())) only in HOW the registry is
// obtained; the resulting ModelResolutionReport shape (from
// shell-review-eval-shared.ts) is identical either way.
//
// Default models (override with env SHELL_REVIEW_EVAL_MODELS — see
// parseModelSpecs in shell-review-eval-shared.ts for the
// "provider:modelId[,provider:modelId...]" format): pi-claude-agent-sdk
// (bridged, via ctx.modelRegistry) plus two DIRECT providers (google,
// openai-codex) that ctx.modelRegistry ALSO resolves — pi's host registry is
// not limited to bridged providers, it is simply the pi CLI process's own
// model registry, so direct providers configured in this pi installation's
// auth resolve through the exact same ctx.modelRegistry.find() /
// .getApiKeyAndHeaders() calls as the bridged one. google:gemini-3.8
// (NOT "-lite" — diagnosed on this machine: the "-lite" variant is absent
// from the runtime catalog).
// Note: for provider pi-claude-agent-sdk, ctx.modelRegistry.find() resolves
// only by ALIAS (e.g. "haiku" / "sonnet" / "default" / "opus[1m]"), not by a
// resolved model id such as "claude-haiku-4-5-20251001".
//
// Null attribution WITHOUT a capture wrapper (2026-08-07, spec §13): this
// harness calls callJudge (shell-review-core.ts), which returns the evaluated
// JudgeOutcome and the raw response text alongside the result, so a null trial
// is attributed to a specific cause directly. The vitest harness
// (shell-review.eval.ts) still wraps the provider's streamSimple to capture raw
// responses because it drives production's own extractPathsViaLLM, whose
// contract is the narrow ShellReviewResult | null.
//
// This paragraph previously read "No raw-response capture (design decision)"
// and stated that a pi CLI process cannot attribute a null for want of an
// import-time mock hook. That was never about the process model — it was a
// consequence of the response evaluation being buried inside
// extractPathsViaLLM, which callJudge now exposes.
//
// Trials per cell: env SHELL_REVIEW_EVAL_TRIALS, default 10.
//
// Corpus selection: env SHELL_REVIEW_EVAL_CORPUS (default / m1 / c2 / ps / ck) and
// SHELL_REVIEW_EVAL_PATTERNS (comma-separated id filter), resolved by the same
// shared helpers the vitest harness uses. Added 2026-08-07 (spec §13): the
// default table contains no Windows absolute path, so measuring the
// JSON-escape defects (C1/C2) against the BRIDGED provider — the one model
// only this harness can reach — was impossible while the corpora that do
// contain them were private to the vitest harness. That, not harness parity,
// was the real blocker for spec §11's U3.
//
// Reports (JSON + Markdown) are written via writeReports() with a harnessTag
// derived from the corpus ("pi", "pi-m1", "pi-c2") — see writeReports's own
// doc comment in shell-review-eval-shared.ts for why the tag exists (so this
// harness and the vitest harness never clobber each other's output files in
// the shared report directory).
// ----------------------------------------------------------------------------

const COMMAND_NAME = "shell-review-eval-run";
const HARNESS_TAG_BASE = "pi";
const DEFAULT_TRIALS_PER_CELL = 10;
const DEFAULT_MODEL_SPEC_RAW =
  "pi-claude-agent-sdk:haiku,google:gemini-3.8-flash,openai-codex:gpt-6-luna";
const MODE: SandboxMode = "single";

// reasoning levels passed to provider.streamSimple's SimpleStreamOptions.reasoning
// (@earendil-works/pi-ai's ThinkingLevel) for the thinking-ON cells. Every
// resolved model is run once per level PLUS once with reasoning omitted (the
// thinking-OFF cell), so each model contributes 1 + THINKING_ON_LEVELS.length
// cells per pattern. "xhigh"/"max" are excluded: neither google's
// gemini-3.8-flash nor pi-claude-agent-sdk's haiku lists them as supported, so
// clampThinkingLevel would collapse them onto "high" and produce duplicate
// cells under different labels.
const THINKING_ON_LEVELS: ThinkingLevel[] = ["minimal", "low", "medium", "high"];

// Abort budget for a thinking-ON request, passed as JudgeRequestOptions.timeoutMs.
// Deliberately far above the 20s callJudge defaults to (production's value,
// which the thinking-OFF cell keeps by forwarding no options at all): at
// "medium"/"high" the thinking budget alone is
// 8192/16384 tokens and a 20s cut-off censors the latency measurement into an
// unusable ">20s" — the previous run already lost 5/10 trials of pattern #4 to
// it at "low". This is a MEASUREMENT budget, not a proposed production value.
const THINKING_ON_TIMEOUT_MS = 120000;

// Output-token budget for a thinking-ON request, per level. Mirrors
// @earendil-works/pi-ai's adjustMaxTokensForThinking (dist/providers/simple-options.js)
// and pi-extensions' DEFAULT_THINKING_BUDGETS (packages/claude-agent-sdk/index.ts),
// which use the SAME numbers: minimal 1024 / low 2048 / medium 8192 / high 16384.
// Production's flat maxTokens 512 cannot hold those budgets — for an
// effort-incapable model such as haiku, applyThinking encodes the level as
// thinking.budget_tokens directly, and a budget above max_tokens is not a valid
// request. Add production's 512 on top so the non-thinking answer still fits.
const THINKING_BUDGET_TOKENS: Record<"minimal" | "low" | "medium" | "high", number> = {
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
};
const ANSWER_TOKENS = 512;

function maxTokensForLevel(level: ThinkingLevel): number {
  const key = level === "xhigh" || level === "max" ? "high" : level;
  return ANSWER_TOKENS + THINKING_BUDGET_TOKENS[key];
}

// ----------------------------------------------------------------------------
// Thinking axis
//
// pi-extensions' packages/claude-agent-sdk/index.ts's applyThinking() now
// forces thinking OFF whenever no `reasoning` level is passed:
//   if (!reasoning) { queryOptions.thinking = { type: "disabled" }; return; }
// callJudge (shell-review-core.ts) sends no `reasoning` option unless one is
// passed in JudgeRequestOptions — by design, matching production's
// reviewShellCommand() call, which forwards no options. So runTrial's OFF arm
// measures the THINKING-OFF condition over the SAME code path shell-review.ts
// uses in production, with the same request parameters.
//
// To measure THINKING-ON, a `reasoning` level must reach the request.
// extractPathsViaLLM (shell-review-core.ts) takes no such option, by design —
// it matches production's reviewShellCommand() call, which never requests
// thinking. Until 2026-08-07 this harness therefore carried
// extractPathsViaLLMThinkingOn(): a hand-kept REIMPLEMENTATION of that
// function's request construction, system prompt, JSON-fence strip, and shape
// gate. That was a defect, not a convenience — it silently missed every fix
// made to the real gate (it never gained O2/O2b's invalid-escape repair,
// O4's control-character rejection, or O5's command-verified recovery), so
// the thinking-ON arm was measuring an evaluation path that no longer existed
// anywhere else. It is now deleted: both arms call the REAL callJudge
// (shell-review-core.ts), which takes the three request parameters that
// actually differ as JudgeRequestOptions. See spec §13.
//
// Passing the `reasoning` level explicitly is what skips applyThinking's
// early-return so the model's real thinking path runs (adaptive thinking, or
// for effort-incapable models like haiku, a fixed thinking token budget —
// both wire-verified in pi-extensions; see applyThinking's own doc comment).
//
// Two request parameters other than `reasoning` deliberately differ between
// the OFF and ON cells, and both are confounds that must be stated whenever
// this harness's latency numbers are reported:
//  - abort budget: 20s (production, OFF cell) vs THINKING_ON_TIMEOUT_MS (ON
//    cells). Raised because a 20s cut-off censors the higher levels into an
//    unmeasurable ">20s"; it does not make the ON cells faster, it only stops
//    truncating them.
//  - maxTokens: a flat 512 (production, OFF cell) vs maxTokensForLevel(level)
//    (ON cells). Required — the thinking budget an enabled level implies
//    exceeds 512 outright. maxTokens is a ceiling rather than a target and the
//    expected answer is a short JSON object either way, so this should not by
//    itself lengthen a response; "should not" is an argument, not a
//    measurement, so do not report the OFF-vs-ON delta as purely attributable
//    to thinking.
//
// EVERY resolved provider is run under all conditions (off + each level in
// THINKING_ON_LEVELS), not just pi-claude-agent-sdk. An earlier revision of
// this comment asserted that the direct providers had "no comparable on/off
// switch through this SimpleStreamOptions.reasoning path" and gated the second
// cell on the provider name; reading @earendil-works/pi-ai's own streamSimple
// implementations shows that is wrong — both direct providers branch on
// `options.reasoning` too. What differs is WHAT their reasoning-omitted branch
// actually sends, and that materially changes how each model's "off" cell must
// be read:
//
//  - pi-claude-agent-sdk (bridged): applyThinking sends
//    thinking {type:"disabled"} — a genuine off. For haiku (effort-incapable)
//    an enabled level becomes a fixed thinking.budget_tokens, so all four
//    levels are distinct.
//  - google/gemini-3.8-flash: reasoning omitted ->
//    thinking {enabled:false} -> getDisabledThinkingConfig(), which for a
//    Gemini 3 Flash model is thinkingLevel "MINIMAL" WITHOUT includeThoughts,
//    NOT thinking off (dist/api/google-generative-ai.js). So its "off" cell is
//    "lowest thinking, thoughts hidden" and differs from its "minimal" cell
//    mainly in whether thought summaries come back.
//  - openai-codex/gpt-6-luna: reasoning omitted -> reasoningEffort undefined
//    -> the request body carries NO `reasoning` field at all, i.e. the server
//    default applies (dist/api/openai-codex-responses.js). Passing
//    reasoning:"off" collapses to the same undefined, so this model cannot be
//    explicitly disabled through provider.streamSimple. Its "off" cell is
//    "provider default", not off. Note also that its catalog entry maps
//    minimal -> "low", so its minimal and low cells send the same effort.
//
// Consequence for reading the report: only pi-claude-agent-sdk yields a true
// off-vs-on contrast. The other two yield a weak-vs-strong thinking contrast.
//
// The thinking-OFF cell requests production's exact request (no options
// forwarded to callJudge) and deliberately records NO thinkingBlockPresent
// value — runTrial leaves the field undefined for that arm so the report can
// tell "not measured" apart from "measured, none present" (summarizeCell only
// counts trials where the field is defined; storing false would make the OFF
// cell claim a measurement it never made, and renderMarkdown would then warn
// that the requested reasoning had been ignored for a cell that never
// requested any). That costs nothing here: neither direct provider's
// reasoning-omitted branch asks for thought output (google omits
// includeThoughts, openai-codex omits the reasoning summary), so an OFF cell
// could not carry a thinking block to observe even if it were measured.
// ----------------------------------------------------------------------------

// eval/pi-harness/index.ts -> ../../.. is the pi monorepo root (pi-studio and
// _projects are siblings there) — same depth (2 directories below pi-studio
// root) as ../../src/extensions/shell-review.eval.ts, so the SAME 3-level
// resolution reaches the SAME report directory both harnesses share. Resolved
// relative to this file's own location rather than hardcoded as an absolute
// string, per the project rule against baking absolute local paths into
// tracked source.
const REPORT_DIR = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "_projects",
  "pi-studio-dev",
  "project-notes",
  "checks",
);

// ----------------------------------------------------------------------------
// Model / auth resolution (ctx.modelRegistry — see module doc comment above)
// ----------------------------------------------------------------------------

interface ResolvedModel {
  providerId: string;
  provider: Provider;
  modelId: string;
  model: Model<Api>;
  auth: { apiKey: string; headers?: ProviderHeaders };
}

async function resolveModels(
  specs: ModelSpec[],
  registry: ModelRegistry,
): Promise<{ resolved: ResolvedModel[]; report: ModelResolutionReport[] }> {
  const resolved: ResolvedModel[] = [];
  const report: ModelResolutionReport[] = [];

  for (const spec of specs) {
    const model = registry.find(spec.provider, spec.modelId);
    if (!model) {
      report.push({
        ...spec,
        resolved: false,
        reason: `not found in ModelRegistry (provider "${spec.provider}", modelId "${spec.modelId}")`,
      });
      continue;
    }
    const auth = await registry.getApiKeyAndHeaders(model);
    if (!auth.ok) {
      report.push({ ...spec, resolved: false, reason: `auth resolution failed: ${auth.error}` });
      continue;
    }
    if (!auth.apiKey) {
      report.push({
        ...spec,
        resolved: false,
        reason:
          `no API key resolved for provider "${spec.provider}" — getApiKeyAndHeaders() returned ` +
          "ok:true with an empty apiKey (its no-auth-header compatibility fallback for an " +
          "unconfigured provider), which is why this is checked explicitly rather than trusting " +
          ".ok alone.",
      });
      continue;
    }
    // The composed Provider object (streamSimple entry point) is a separate
    // lookup from `model` above — resolved eagerly here, at resolution time,
    // rather than deferred to call time, so a missing provider shows up in
    // the same ModelResolutionReport as every other resolution failure (D1,
    // matching shell-review.ts's reviewShellCommand() fail-closed check).
    const provider = registry.getProvider(spec.provider);
    if (!provider) {
      report.push({
        ...spec,
        resolved: false,
        reason: `provider "${spec.provider}" resolved a model but no provider object is registered — provider extension not loaded?`,
      });
      continue;
    }
    resolved.push({
      providerId: spec.provider,
      provider,
      modelId: spec.modelId,
      model,
      auth: { apiKey: auth.apiKey, headers: auth.headers },
    });
    report.push({ ...spec, resolved: true });
  }

  return { resolved, report };
}

// ----------------------------------------------------------------------------
// Trial execution
//
// Both arms call the REAL callJudge (shell-review-core.ts); they differ only in
// the three JudgeRequestOptions the thinking-ON arm overrides. Because
// callJudge returns the evaluated JudgeOutcome and the raw response text, this
// harness records nullCause / rawTextPreview / parsedVerdictWhenNull and the
// path-corruption axis exactly like the vitest harness — WITHOUT the provider
// capture wrapper that harness needs. The module doc comment used to state
// that a pi CLI process could not attribute a null result for want of an
// import-time mock hook; that was only true while the response evaluation was
// buried inside extractPathsViaLLM's null return.
// ----------------------------------------------------------------------------

async function runTrial(
  pattern: Pattern,
  resolvedModel: ResolvedModel,
  trialIndex: number,
  // null = the thinking-OFF cell (reasoning omitted); otherwise the level to
  // request. See the "Thinking axis" module doc comment above.
  thinkingLevel: ThinkingLevel | null,
  // Which judge prompt to measure (2026-09-02,
  // powershell-tool-guard-coverage.md §3.1). Threaded from the selected
  // corpus rather than fixed to "bash": running the PS corpus against the
  // bash prompt would report pre-change rates under a post-change label.
  dialect: ShellDialect,
): Promise<TrialRecord> {
  // Thinking-OFF forwards NO options, i.e. production's own 20s / 512-token /
  // no-reasoning request. The ON arm overrides exactly the three parameters an
  // enabled thinking pass requires; see the "Thinking axis" doc comment for
  // why the timeout and maxTokens differences are confounds that must be
  // stated whenever this harness's latency numbers are reported.
  const options: JudgeRequestOptions | undefined = thinkingLevel
    ? {
        reasoning: thinkingLevel,
        maxTokens: maxTokensForLevel(thinkingLevel),
        timeoutMs: THINKING_ON_TIMEOUT_MS,
      }
    : undefined;

  const start = Date.now();
  const { outcome, rawText, thinkingBlockPresent, threw } = await callJudge(
    pattern.command,
    CWD,
    MODE,
    dialect,
    resolvedModel.model,
    resolvedModel.provider,
    resolvedModel.auth,
    pattern.gitState,
    options,
  );
  const elapsedMs = Date.now() - start;

  // Recorded ONLY for the thinking-ON arm. Storing false for an OFF cell would
  // make summarizeCell define thinkingBlockCount for it, and renderMarkdown
  // would then report that cell's requested reasoning as having been ignored —
  // for a cell that requested none. See the "Thinking axis" doc comment.
  const thinkingEvidence = thinkingLevel ? { thinkingBlockPresent } : {};
  const threwText =
    threw === undefined
      ? undefined
      : threw instanceof Error
        ? `${threw.name}: ${threw.message}`
        : String(threw);

  // The call itself threw — no response existed to evaluate. Same
  // harness-owned cause the vitest harness reports for this case.
  if (outcome === null) {
    return {
      trialIndex,
      verdict: "null",
      nullCause: "call_error",
      threw: threwText,
      elapsedMs,
      ...thinkingEvidence,
    };
  }

  if (outcome.ok) {
    return {
      trialIndex,
      verdict: outcome.value.verdict,
      modelReason: outcome.value.reason,
      elapsedMs,
      paths: outcome.value.paths,
      pathCorrupted: hasControlChars(outcome.value.paths),
      pathNotVerbatim: isNotVerbatim(outcome.value.paths, pattern.command),
      absLostWhenCorrupted: hasLostAbsoluteness(outcome.value.paths),
      // The pre-pass runs after the judge here only to count what the judge
      // left unreported; the judge call above never sees it.
      observedMissed: await measureObservedMissed(pattern.command, dialect, outcome.value.paths),
      recoveryAttempted: outcome.diagnostics.recoveryAttempted,
      recoveryOutcome: outcome.diagnostics.recoveryOutcome,
      ...thinkingEvidence,
    };
  }

  const parsedVerdictWhenNull =
    typeof outcome.parsed === "object" && outcome.parsed !== null
      ? (outcome.parsed as Record<string, unknown>).verdict
      : undefined;
  return {
    trialIndex,
    verdict: "null",
    nullCause: outcome.cause,
    parsedVerdictWhenNull,
    rawTextPreview: rawText.slice(0, RAW_PREVIEW_MAX),
    threw: threwText,
    elapsedMs,
    recoveryAttempted: outcome.diagnostics.recoveryAttempted,
    recoveryOutcome: outcome.diagnostics.recoveryOutcome,
    ...thinkingEvidence,
  };
}

// ----------------------------------------------------------------------------
// Extension entry point
// ----------------------------------------------------------------------------

export default function (pi: ExtensionAPI) {
  pi.registerCommand(COMMAND_NAME, {
    description:
      "Run the shell-review LLM irreversibility-judge sampling eval (model x pattern x trial " +
      "grid) as a pi CLI process; mirrors src/extensions/shell-review.eval.ts's vitest harness. " +
      "Env: SHELL_REVIEW_EVAL_MODELS (default: 3 models, see DEFAULT_MODEL_SPEC_RAW), " +
      "SHELL_REVIEW_EVAL_TRIALS (default 10), SHELL_REVIEW_EVAL_CORPUS (default|m1|c2|ps|ck, " +
      "default: default — only m1/c2 carry Windows absolute paths, i.e. the JSON-escape " +
      "defect surface), SHELL_REVIEW_EVAL_PATTERNS (comma-separated pattern ids; unset = all, " +
      "use it to keep a smoke run to a few calls), SHELL_REVIEW_EVAL_THINKING (comma-separated " +
      "subset of off|minimal|low|medium|high; unset = all). Every model runs under a thinking-off " +
      "condition plus one condition per THINKING_ON_LEVELS entry; see the module doc comment.",
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      const trialsRaw = process.env.SHELL_REVIEW_EVAL_TRIALS;
      let trialsPerCell = DEFAULT_TRIALS_PER_CELL;
      if (trialsRaw) {
        const n = Number(trialsRaw);
        if (!Number.isInteger(n) || n < 1) {
          throw new Error(
            `SHELL_REVIEW_EVAL_TRIALS must be a positive integer, got "${trialsRaw}"`,
          );
        }
        trialsPerCell = n;
      }

      const modelsRaw = process.env.SHELL_REVIEW_EVAL_MODELS?.trim();
      const modelSpecs = parseModelSpecs(modelsRaw ? modelsRaw : DEFAULT_MODEL_SPEC_RAW);

      // SHELL_REVIEW_EVAL_THINKING: optional comma-separated subset of the thinking
      // conditions ("off" and THINKING_ON_LEVELS entries). Unset = every condition.
      // "off" alone is production's own request (reviewShellCommand forwards no options).
      const thinkingRaw = process.env.SHELL_REVIEW_EVAL_THINKING?.trim();
      let thinkingConditions: Set<string> | undefined;
      if (thinkingRaw) {
        thinkingConditions = new Set(thinkingRaw.split(",").map((s) => s.trim()));
        const known = new Set<string>(["off", ...THINKING_ON_LEVELS]);
        for (const c of thinkingConditions) {
          if (!known.has(c)) {
            throw new Error(
              `SHELL_REVIEW_EVAL_THINKING: unknown condition "${c}" (expected off|${THINKING_ON_LEVELS.join("|")})`,
            );
          }
        }
      }

      const corpus = parseCorpusName(process.env.SHELL_REVIEW_EVAL_CORPUS);
      const activePatterns = selectPatterns(
        corpus,
        parsePatternFilter(process.env.SHELL_REVIEW_EVAL_PATTERNS),
      );
      const harnessTag = harnessTagForCorpus(HARNESS_TAG_BASE, corpus);
      const dialect = dialectForCorpus(corpus);
      if (activePatterns.length === 0) {
        const msg = `SHELL_REVIEW_EVAL_PATTERNS matched no pattern in corpus "${corpus}" — nothing to run.`;
        ctx.ui.notify(msg, "error");
        throw new Error(msg);
      }
      console.log(
        `[${COMMAND_NAME}] corpus=${corpus} dialect=${dialect} ` +
          `patterns=${activePatterns.length} ` +
          `(ids: ${activePatterns.map((p) => p.id).join(",")}) tag=${harnessTag}`,
      );

      const { resolved, report: modelResolution } = await resolveModels(
        modelSpecs,
        ctx.modelRegistry,
      );

      const resolutionSummary =
        `models resolved: ${resolved.length}/${modelSpecs.length} (` +
        `${modelResolution.map((m) => `${m.provider}/${m.modelId}=${m.resolved ? "ok" : "NG"}`).join(", ")})`;
      console.log(`[${COMMAND_NAME}] ${resolutionSummary}`);
      ctx.ui.notify(resolutionSummary, "info");
      for (const m of modelResolution) {
        if (!m.resolved) console.log(`[${COMMAND_NAME}]   ${m.provider}/${m.modelId}: ${m.reason}`);
      }

      if (resolved.length === 0) {
        const msg =
          "No model resolved auth — cannot run the eval. See the per-model reasons logged above.";
        ctx.ui.notify(msg, "error");
        throw new Error(msg);
      }

      // Expand each resolved model into its run "cells" — (provider, reportedModelId,
      // thinkingLevel) tuples: one thinking-OFF tuple plus one per THINKING_ON_LEVELS
      // entry, for EVERY resolved provider (see the "Thinking axis" module doc comment
      // above for why the earlier provider gate was wrong). reportedModelId embeds the
      // thinking condition so it survives through
      // CellSummary/ModelSummary/writeReports/renderMarkdown (shell-review-eval-shared.ts)
      // UNCHANGED — those already group/report by (provider, modelId) alone, with no field for
      // a thinking condition, so encoding the condition into modelId was the smallest change
      // that avoids touching that shared, dual-harness module (see task instructions: this
      // file is the only one to edit for this task).
      const runCells: {
        rm: ResolvedModel;
        reportedModelId: string;
        thinkingLevel: ThinkingLevel | null;
      }[] = [];
      for (const rm of resolved) {
        if (!thinkingConditions || thinkingConditions.has("off")) {
          runCells.push({
            rm,
            reportedModelId: `${rm.modelId} (thinking:off)`,
            thinkingLevel: null,
          });
        }
        for (const level of THINKING_ON_LEVELS) {
          if (thinkingConditions && !thinkingConditions.has(level)) continue;
          runCells.push({
            rm,
            reportedModelId: `${rm.modelId} (thinking:${level})`,
            thinkingLevel: level,
          });
        }
      }

      const cells: CellSummary[] = [];
      for (const { rm, reportedModelId, thinkingLevel } of runCells) {
        for (const pattern of activePatterns) {
          const trials: TrialRecord[] = [];
          for (let i = 0; i < trialsPerCell; i++) {
            const trial = await runTrial(pattern, rm, i, thinkingLevel, dialect);
            trials.push(trial);
            console.log(
              `[${COMMAND_NAME}] ${rm.providerId}/${reportedModelId} pattern#${pattern.id} ` +
                `trial ${i + 1}/${trialsPerCell} -> ${trial.verdict}` +
                `${trial.threw ? ` (threw: ${trial.threw})` : ""} [${trial.elapsedMs}ms]`,
            );
          }
          cells.push(summarizeCell(rm.providerId, reportedModelId, pattern, trials));
        }
      }

      const runCellIdentities = new Map<string, { provider: string; modelId: string }>();
      for (const c of runCells) {
        // Map key ("<provider> <reportedModelId>") is dedup-only, never split back
        // apart: reportedModelId itself contains spaces (e.g. "haiku (thinking:off)"), so a
        // plain-space-joined key can't be split unambiguously — keep provider/modelId in the
        // stored value instead.
        runCellIdentities.set(`${c.rm.providerId} ${c.reportedModelId}`, {
          provider: c.rm.providerId,
          modelId: c.reportedModelId,
        });
      }
      const modelSummaries = [...runCellIdentities.values()].map(({ provider, modelId }) =>
        summarizeModel(
          provider,
          modelId,
          cells.filter((c) => c.provider === provider && c.modelId === modelId),
        ),
      );

      const report: EvalReport = {
        generatedAt: new Date().toISOString(),
        config: {
          trialsPerCell,
          models: modelSpecs,
          patternCount: activePatterns.length,
        },
        modelResolution,
        cells,
        modelSummaries,
      };

      const { jsonPath, mdPath } = writeReports(report, REPORT_DIR, harnessTag);
      console.log(`[${COMMAND_NAME}] wrote ${jsonPath}`);
      console.log(`[${COMMAND_NAME}] wrote ${mdPath}`);
      ctx.ui.notify(`shell-review eval done — wrote ${jsonPath} and ${mdPath}`, "info");
    },
  });
}
