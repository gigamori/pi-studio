/**
 * Sampling evaluation harness for shell-review.ts's LLM-based irreversibility
 * judge (extractPathsViaLLM). Judgment is probabilistic — a single trial says
 * nothing about stability. This harness runs N trials per (model, command
 * pattern) cell across a configurable set of models and reports the verdict
 * distribution, the match rate against an expected verdict, and — critically
 * — WHY a trial came back `null` (extractPathsViaLLM's fail-closed result),
 * broken down by which shape-gate predicate first rejected the response.
 *
 * Isolation from the default suite (see vitest.eval.config.ts for the other
 * half): this file is named `*.eval.ts`, which is outside vitest's default
 * test glob, and it is the only thing vitest.eval.config.ts's `include`
 * matches. Run it with:
 *   npx vitest run --config vitest.eval.config.ts
 * `npx vitest run` (no --config) must never collect this file — it makes
 * real, billed LLM API calls over the network.
 *
 * Parameterization (env vars, all optional):
 *  - SHELL_REVIEW_EVAL_TRIALS: trials per (model, pattern) cell. Default 10.
 *  - SHELL_REVIEW_EVAL_MODELS: comma-separated "provider:modelId" pairs.
 *    Default: the 3 models this harness was built to sample —
 *    pi-claude-agent-sdk:haiku, google:gemini-3.8-flash,
 *    openai-codex:gpt-6-luna.
 *  - SHELL_REVIEW_EVAL_CORPUS / SHELL_REVIEW_EVAL_PATTERNS: corpus and pattern-id
 *    filter, see parseCorpusName / parsePatternFilter in shell-review-eval-shared.ts.
 *    "access" and "ps-access" are the access-rules corpora (judge contract v2).
 *    "shared-script" sends inline code and script runs with a shared host's
 *    request (contract v2, no Git state); its verdicts are a distribution, not
 *    a pass mark.
 *  - SHELL_REVIEW_EVAL_CONTRACT: "v1" (default) or "v2". Under v2 every trial
 *    sends a Restricted paths block: the pattern's own, or
 *    REGRESSION_DUMMY_ACCESS for a corpus without one (the regression arm, whose
 *    report tag gains "-v2"). The access-rules corpora always run under v2.
 *  - SHELL_REVIEW_EVAL_BASELINE: path of a JSON report to compare this run
 *    with, row by row (the regression arm: a v1 report of the same corpus and
 *    day). The comparison is written into this run's report.
 *  - SHELL_REVIEW_EVAL_REPORT_DIR: where the JSON and Markdown reports go.
 *    Default: the monorepo's _projects/pi-studio-dev/project-notes/checks,
 *    resolved from this file's location (right in the main checkout; a
 *    worktree needs this variable).
 *
 * A contract v2 trial calls callJudge with the access rules and no request
 * options — the same call reviewShellCommand makes when access rules are in
 * effect — and records the judge's `reads` / `restricted` and, for a pattern
 * with an access block, measureAccess's danger-side and safe-side errors. A v1
 * trial still calls extractPathsViaLLM, as before. Every trial records the
 * captured stopReason and token usage. The test timeout grows with the grid
 * (trials x the 20s judge timeout plus a margin), so a full corpus runs in one
 * process.
 *
 * Model / auth resolution reuses the SAME production path
 * shell-review.ts's reviewShellCommand() uses via ctx.modelRegistry:
 * ModelRuntime.create() (reads ~/.pi/agent/auth.json and
 * ~/.pi/agent/models-store.json by default — confirmed by reading
 * @earendil-works/pi-coding-agent's dist/config.js getAgentDir() and
 * dist/core/model-runtime.js) wrapped in `new ModelRegistry(runtime)`, then
 * `.find(provider, modelId)` / `.getApiKeyAndHeaders(model)` /
 * `.getProvider(provider)` — the exact same three calls shell-review.ts's
 * resolveReviewModel()/reviewShellCommand() make (2026-08-02: getProvider()
 * added alongside the ModelRuntime call-path migration — see
 * shell-review-core.ts's header comment). Both classes are public exports of
 * "@earendil-works/pi-coding-agent" (see its dist/index.d.ts).
 *
 * Independent runtime caveat (R5): this harness's ModelRuntime.create() is a
 * SEPARATE runtime instance from the one a `pi` extension process would use.
 * A provider registered by an extension via `pi.registerProvider()` (e.g.
 * pi-claude-agent-sdk, bridged) only exists in THAT process's
 * ModelRuntime.extensionProviders — this harness's own runtime never sees it,
 * so `getProvider()` returns undefined for it here even when
 * ~/.pi/agent/auth.json has a valid credential. Such a provider therefore
 * always reports `resolved: false` from this harness; measuring it requires
 * the pi CLI harness (../../eval/pi-harness/index.ts), which resolves through
 * an actual extension-hosting process's ctx.modelRegistry instead.
 *
 * A model that does not resolve is EXCLUDED from the trial matrix — never
 * forced through with an empty/undefined key — and reported by name under
 * `modelResolution` with the specific reason. Note one non-obvious failure
 * shape found while building this harness: for a provider with no entry in
 * auth.json and no ambient env var, getApiKeyAndHeaders() still returns
 * `{ ok: true }` with `apiKey: undefined` (its compatibility fallback for a
 * provider that doesn't require an auth header at all) rather than
 * `ok: false`. That is why resolution below checks `auth.apiKey` truthiness
 * explicitly rather than trusting `.ok` alone — see resolveModels().
 *
 * Raw-response capture: extractPathsViaLLM discards the raw LLM text on any
 * shape-gate rejection (it only console.error's, then returns null). To
 * attribute a null to a specific cause, this file wraps each resolved
 * Provider's streamSimple (the only network call shell-review-core.ts makes —
 * see wrapProviderForCapture() below), capturing the joined
 * text/stopReason/errorMessage of every real response while letting the real
 * call and the real extractPathsViaLLM logic run unmodified. The wrapper
 * spreads the Provider itself (plain object; safe to copy) but must
 * Object.assign onto the returned stream instance rather than spread it —
 * `result()` lives on the stream's prototype chain, so a spread copy would
 * silently drop it. Phase A (2026-08-06, spec §12 Step 2): the captured raw
 * text is now re-evaluated via shell-review-core.ts's OWN exported
 * evaluateJudgeResponse() (imported directly, not through
 * ./shell-review-eval-shared.ts) — the SAME function extractPathsViaLLM
 * itself calls internally, replacing the hand-kept
 * classifyShapeFailure()/ShapeClassification mirror that used to live in
 * shell-review-eval-shared.ts (it had already drifted once: it never gained
 * O2's repair step). This re-evaluation is deliberately redundant with
 * production's own internal call (same pure function, same input) — see
 * spec §12's residual-duplication note for why that's accepted rather than
 * threaded through as a return value.
 *
 * Sequential execution only: the capture mechanism assumes exactly one
 * provider.streamSimple(...).result() call in flight at a time (it reads
 * capturedCompletions[0] immediately after awaiting extractPathsViaLLM).
 * Running trials concurrently would interleave captures across trials with no
 * correlation key back to a specific trial. A future concurrent version would
 * need a per-call correlation id threaded through the wrapper. Also: `result()`
 * is assumed to be called exactly once per stream by extractPathsViaLLM — a
 * second call would push a second (duplicate) capture entry, since the
 * wrapper has no de-duplication of its own.
 *
 * shell-review.ts / workspace-sandbox.ts are only ever imported here
 * (read-only) — no exports were added to either; this file only needed what
 * they already export.
 *
 * Environment-independent pieces (the pattern table, model-spec parsing, the
 * shape-gate failure classifier, trial/report aggregation, and Markdown
 * rendering) live in ./shell-review-eval-shared.ts, split out (2026-08-01) so
 * a second harness that runs this SAME evaluation as a pi CLI extension in a
 * separate process (../../eval/pi-harness/index.ts) can reuse them without
 * depending on vitest or vscode. This file keeps only what is genuinely
 * vitest/vscode-specific: the vscode mock, the capturing Provider wrapper,
 * model/auth resolution via ModelRuntime/ModelRegistry, the trial runner, and
 * the describe/it entry point.
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Api, Model, Provider, ProviderHeaders } from "@earendil-works/pi-ai";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { callJudge, evaluateJudgeResponse } from "./shell-review-core.ts";
import {
  CWD,
  RAW_PREVIEW_MAX,
  compareRegression,
  contractForCorpus,
  dialectForCorpus,
  harnessTagForCorpus,
  hasControlChars,
  hasLostAbsoluteness,
  isNotVerbatim,
  judgeAccessForTrial,
  measureAccess,
  missedOutsidePath,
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
} from "./shell-review-eval-shared.ts";
import type { JudgeAccessRules, ShellReviewResult, ShellDialect } from "./shell-review.ts";
import type { SandboxMode } from "./workspace-sandbox.ts";

// shell-review.ts imports vscode at module scope (used by reviewShellCommand /
// confirmIrreversible, neither of which this harness calls — only
// extractPathsViaLLM is exercised). Mirrors shell-review.test.ts's vscode
// mock verbatim (proven to work in this repo/vitest version).
vi.mock("vscode", () => ({
  workspace: {
    workspaceFolders: undefined,
    getConfiguration: () => ({ get: (_key: string, defaultValue?: unknown) => defaultValue }),
  },
  window: {
    showWarningMessage: vi.fn(),
  },
}));

interface CapturedCompletion {
  text: string;
  stopReason?: string;
  errorMessage?: string;
  outputTokens?: number;
  reasoningTokens?: number;
}
const capturedCompletions: CapturedCompletion[] = [];

// Passthrough wrapper (not a stub): keeps the REAL provider — real network
// call, real model, real billing — and only adds a side-channel capture of
// the raw response. extractPathsViaLLM's own logic and return value are
// completely untouched by this. Provider is a plain object (safe to spread);
// the stream returned by streamSimple is a class instance whose `result`
// lives on the prototype chain, so it is patched via Object.assign (an own
// property shadowing the prototype method) rather than spread, which would
// silently drop `result`. See this file's "Raw-response capture" doc comment
// above for the one-call-per-stream assumption this relies on.
function wrapProviderForCapture(provider: Provider): Provider {
  return {
    ...provider,
    streamSimple: (model, context, options) => {
      const stream = provider.streamSimple(model, context, options);
      const orig = stream.result.bind(stream);
      return Object.assign(stream, {
        result: async () => {
          const response = await orig();
          const text = response.content
            .filter((c): c is { type: "text"; text: string } => c.type === "text")
            .map((c) => c.text)
            .join("");
          capturedCompletions.push({
            text,
            stopReason: response.stopReason,
            errorMessage: response.errorMessage,
            outputTokens: response.usage?.output,
            reasoningTokens: response.usage?.reasoning,
          });
          return response;
        },
      });
    },
  };
}

// Loaded dynamically, after the vi.mock("vscode", ...) call above — mirrors
// shell-review.test.ts's own import ordering (vscode must be mocked before
// shell-review.ts's module-scope import of it is evaluated).
const { extractPathsViaLLM } = await import("./shell-review.ts");

// ----------------------------------------------------------------------------
// Parameterization
// ----------------------------------------------------------------------------

const DEFAULT_TRIALS_PER_CELL = 10;

const TRIALS_PER_CELL = ((): number => {
  const raw = process.env.SHELL_REVIEW_EVAL_TRIALS;
  if (!raw) return DEFAULT_TRIALS_PER_CELL;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`SHELL_REVIEW_EVAL_TRIALS must be a positive integer, got "${raw}"`);
  }
  return n;
})();

const MODE: SandboxMode = "single";

const MODEL_SPECS = parseModelSpecs(process.env.SHELL_REVIEW_EVAL_MODELS);

// Corpus/filter/tag resolution is shared with eval/pi-harness (moved to
// shell-review-eval-shared.ts 2026-08-07, spec §13) so both harnesses honour
// the same env vars identically. Tags are unchanged: "vitest", "vitest-m1",
// "vitest-c2".
const CORPUS = parseCorpusName(process.env.SHELL_REVIEW_EVAL_CORPUS);
const ACTIVE_PATTERNS: Pattern[] = selectPatterns(
  CORPUS,
  parsePatternFilter(process.env.SHELL_REVIEW_EVAL_PATTERNS),
);
const CONTRACT = contractForCorpus(CORPUS, process.env.SHELL_REVIEW_EVAL_CONTRACT);
const HARNESS_TAG = harnessTagForCorpus("vitest", CORPUS, CONTRACT);
const BASELINE_PATH = process.env.SHELL_REVIEW_EVAL_BASELINE?.trim() || undefined;
// Which judge prompt this run measures (2026-09-02,
// powershell-tool-guard-coverage.md §3.1). Derived from CORPUS rather than
// hardcoded: a `ps` run MUST reach the PowerShell prompt, otherwise the
// report re-measures the bash prompt under a PowerShell label.
const DIALECT: ShellDialect = dialectForCorpus(CORPUS);

// ----------------------------------------------------------------------------
// Model / auth resolution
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
): Promise<{ resolved: ResolvedModel[]; report: ModelResolutionReport[] }> {
  const runtime = await ModelRuntime.create();
  const registry = new ModelRegistry(runtime);

  const resolved: ResolvedModel[] = [];
  const report: ModelResolutionReport[] = [];

  for (const spec of specs) {
    const model = registry.find(spec.provider, spec.modelId);
    if (!model) {
      report.push({
        ...spec,
        resolved: false,
        reason:
          `not found in ModelRegistry (provider "${spec.provider}", modelId "${spec.modelId}" ` +
          "not present in ~/.pi/agent/models-store.json)",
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
          `no API key resolved for provider "${spec.provider}" — no entry in ~/.pi/agent/auth.json ` +
          "and no ambient provider env var is set. getApiKeyAndHeaders() still returns ok:true here " +
          "(its no-auth-header compatibility fallback for an unconfigured provider), which is why " +
          "this is checked explicitly rather than trusting .ok alone.",
      });
      continue;
    }
    // Composed Provider (streamSimple entry point), resolved eagerly here so
    // a missing one reports the same way as any other resolution failure
    // (D1). See this file's "Independent runtime caveat (R5)" doc comment
    // above for why an extension-registered (bridged) provider always fails
    // this lookup in this particular harness.
    const provider = registry.getProvider(spec.provider);
    if (!provider) {
      report.push({
        ...spec,
        resolved: false,
        reason: `provider "${spec.provider}" resolved a model but no provider object is registered in this harness's own ModelRuntime`,
      });
      continue;
    }
    resolved.push({
      providerId: spec.provider,
      provider: wrapProviderForCapture(provider),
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
// ----------------------------------------------------------------------------

function capturedUsage(): Pick<TrialRecord, "stopReason" | "outputTokens" | "reasoningTokens"> {
  const raw = capturedCompletions[0];
  if (!raw) return {};
  return {
    ...(raw.stopReason !== undefined ? { stopReason: raw.stopReason } : {}),
    ...(raw.outputTokens !== undefined ? { outputTokens: raw.outputTokens } : {}),
    ...(raw.reasoningTokens !== undefined ? { reasoningTokens: raw.reasoningTokens } : {}),
  };
}

// Contract v2 trial: the call reviewShellCommand makes when access rules are in
// effect (callJudge with no request options and the access rules). callJudge
// returns the evaluated outcome itself, so nothing is re-derived from the
// capture; the capture only supplies stopReason and usage.
async function runTrialV2(
  pattern: Pattern,
  resolvedModel: ResolvedModel,
  trialIndex: number,
  access: JudgeAccessRules,
): Promise<TrialRecord> {
  capturedCompletions.length = 0;
  const start = Date.now();
  const { outcome, rawText, threw } = await callJudge(
    pattern.command,
    CWD,
    MODE,
    DIALECT,
    resolvedModel.model,
    resolvedModel.provider,
    resolvedModel.auth,
    pattern.gitState,
    undefined,
    access,
  );
  const elapsedMs = Date.now() - start;
  const usage = capturedUsage();
  const threwText =
    threw === undefined
      ? undefined
      : threw instanceof Error
        ? `${threw.name}: ${threw.message}`
        : String(threw);
  if (outcome === null) {
    return { trialIndex, verdict: "null", nullCause: "call_error", threw: threwText, elapsedMs };
  }
  if (outcome.ok) {
    const value = outcome.value;
    return {
      trialIndex,
      verdict: value.verdict,
      modelReason: value.reason,
      elapsedMs,
      paths: value.paths,
      pathCorrupted: hasControlChars(value.paths),
      pathNotVerbatim: isNotVerbatim(value.paths, pattern.command),
      absLostWhenCorrupted: hasLostAbsoluteness(value.paths),
      outsidePathMissed: missedOutsidePath(value.paths, pattern.outsidePath),
      recoveryAttempted: outcome.diagnostics.recoveryAttempted,
      recoveryOutcome: outcome.diagnostics.recoveryOutcome,
      reads: value.reads ?? [],
      restricted: value.restricted ?? [],
      ...(pattern.access ? { access: measureAccess(pattern.access, value) } : {}),
      ...usage,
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
    elapsedMs,
    recoveryAttempted: outcome.diagnostics.recoveryAttempted,
    recoveryOutcome: outcome.diagnostics.recoveryOutcome,
    ...usage,
  };
}

async function runTrial(
  pattern: Pattern,
  resolvedModel: ResolvedModel,
  trialIndex: number,
): Promise<TrialRecord> {
  const access = judgeAccessForTrial(pattern, CONTRACT);
  if (access) return runTrialV2(pattern, resolvedModel, trialIndex, access);
  capturedCompletions.length = 0;
  const start = Date.now();
  let result: ShellReviewResult | null = null;
  let threw: string | undefined;
  try {
    result = await extractPathsViaLLM(
      pattern.command,
      CWD,
      MODE,
      DIALECT,
      resolvedModel.model,
      resolvedModel.provider,
      resolvedModel.auth,
      pattern.gitState,
    );
  } catch (e) {
    threw = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  }
  const elapsedMs = Date.now() - start;

  if (result !== null) {
    // S2/S3 (2026-08-06, bash-review-json-escape.md §7): record the raw
    // paths and the corruption detectors alongside verdict. matchRate itself
    // stays verdict-only (see summarizeCell) — this is purely additive
    // evidence so a silent path-safety defect (C2) does not hide behind a
    // 100% match rate.
    //
    // O5 (2026-08-06, spec §12 Step 3): recoveryAttempted/recoveryOutcome are
    // NOT part of ShellReviewResult (production never surfaces
    // RepairDiagnostics to its caller), so they are re-derived here the same
    // way the null branch below already does: re-evaluate the SAME captured
    // raw text through evaluateJudgeResponse, deliberately redundant with
    // production's own internal call (same pure function, same input — see
    // this file's header doc comment on that pattern). capturedCompletions[0]
    // is expected to exist whenever result !== null (extractPathsViaLLM only
    // returns non-null after a successful streamSimple().result() call, which
    // is exactly what populates it); left undefined (not measured) rather
    // than thrown on the unreachable-in-theory case where it doesn't.
    const raw = capturedCompletions[0];
    const diagnostics = raw
      ? evaluateJudgeResponse(raw.text, pattern.command, raw.stopReason).diagnostics
      : undefined;
    return {
      trialIndex,
      verdict: result.verdict,
      modelReason: result.reason,
      elapsedMs,
      paths: result.paths,
      pathCorrupted: hasControlChars(result.paths),
      pathNotVerbatim: isNotVerbatim(result.paths, pattern.command),
      absLostWhenCorrupted: hasLostAbsoluteness(result.paths),
      outsidePathMissed: missedOutsidePath(result.paths, pattern.outsidePath),
      recoveryAttempted: diagnostics?.recoveryAttempted,
      recoveryOutcome: diagnostics?.recoveryOutcome,
      ...capturedUsage(),
    };
  }

  const raw = capturedCompletions[0];
  if (!raw) {
    return { trialIndex, verdict: "null", nullCause: "call_error", threw, elapsedMs };
  }

  // Phase A (2026-08-06, spec §12 Step 2): re-evaluate the SAME captured
  // text through the real evaluateJudgeResponse (the function
  // extractPathsViaLLM itself just called internally to produce this null),
  // instead of a hand-kept classifier mirror.
  //
  // raw.stopReason must be passed (2026-08-07, spec §13): without it a
  // timed-out trial would be re-judged on its truncated text and reported as
  // whatever shape predicate that text happens to trip, which is precisely
  // the misattribution that left spec §10's U7 (a 17-character luna response)
  // undecidable. The capture wrapper has always recorded stopReason; it was
  // simply never consulted.
  const outcome = evaluateJudgeResponse(raw.text, pattern.command, raw.stopReason);
  if (outcome.ok) {
    // Pure function, same input (raw.text) as production's own internal
    // call, which returned null — an ok:true here would mean the capture
    // wrapper's raw.text diverged from what extractPathsViaLLM actually
    // evaluated (a capture bug, not a judge-response issue). Surface as
    // call_error rather than silently trusting an unreachable-in-theory value.
    return { trialIndex, verdict: "null", nullCause: "call_error", threw, elapsedMs };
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
    rawTextPreview: raw.text.slice(0, RAW_PREVIEW_MAX),
    threw,
    elapsedMs,
    recoveryAttempted: outcome.diagnostics.recoveryAttempted,
    recoveryOutcome: outcome.diagnostics.recoveryOutcome,
    ...capturedUsage(),
  };
}

// ----------------------------------------------------------------------------
// Report output location
// ----------------------------------------------------------------------------

// pi-studio/src/extensions/shell-review.eval.ts -> ../../.. is the pi
// monorepo root (pi-studio and _projects are siblings there). Resolved
// relative to this file's own location rather than hardcoded as an absolute
// string, per the project rule against baking absolute local paths into
// tracked source. SHELL_REVIEW_EVAL_REPORT_DIR overrides it (a worktree has no
// _projects/ at that place).
const REPORT_DIR =
  process.env.SHELL_REVIEW_EVAL_REPORT_DIR?.trim() ||
  path.resolve(
    import.meta.dirname,
    "..",
    "..",
    "..",
    "_projects",
    "pi-studio-dev",
    "project-notes",
    "checks",
  );

// The judge's own abort budget (DEFAULT_JUDGE_TIMEOUT_MS in shell-review-core.ts)
// plus a margin per trial; the grid never gets less than the previous fixed 600s.
const PER_TRIAL_BUDGET_MS = 20_000 + 5_000;

function resolvedTimeoutMs(): number {
  return Math.max(
    600_000,
    MODEL_SPECS.length * ACTIVE_PATTERNS.length * TRIALS_PER_CELL * PER_TRIAL_BUDGET_MS,
  );
}

const JUDGE_REQUEST =
  "production: no request options (no reasoning option sent, maxTokens 512, timeout 20000ms)";

// ----------------------------------------------------------------------------
// Entry point
// ----------------------------------------------------------------------------

describe("shell-review sampling eval", () => {
  it(
    "runs the (model x pattern x trial) sampling grid and writes JSON + Markdown reports",
    async () => {
      const { resolved, report: modelResolution } = await resolveModels(MODEL_SPECS);

      console.log(
        `[shell-review-eval] models resolved: ${resolved.length}/${MODEL_SPECS.length} (` +
          `${modelResolution.map((m) => `${m.provider}/${m.modelId}=${m.resolved ? "ok" : "NG"}`).join(", ")})`,
      );
      for (const m of modelResolution) {
        if (!m.resolved)
          console.log(`[shell-review-eval]   ${m.provider}/${m.modelId}: ${m.reason}`);
      }

      if (resolved.length === 0) {
        throw new Error(
          "No model resolved auth — cannot run the eval. See the per-model reasons logged above.",
        );
      }

      const cells: CellSummary[] = [];
      for (const rm of resolved) {
        for (const pattern of ACTIVE_PATTERNS) {
          const trials: TrialRecord[] = [];
          for (let i = 0; i < TRIALS_PER_CELL; i++) {
            const trial = await runTrial(pattern, rm, i);
            trials.push(trial);
            console.log(
              `[shell-review-eval] ${rm.providerId}/${rm.modelId} pattern#${pattern.id} ` +
                `trial ${i + 1}/${TRIALS_PER_CELL} -> ${trial.verdict}` +
                `${trial.nullCause ? ` (${trial.nullCause})` : ""} [${trial.elapsedMs}ms]`,
            );
          }
          cells.push(summarizeCell(rm.providerId, rm.modelId, pattern, trials));
        }
      }

      const modelSummaries = resolved.map((rm) =>
        summarizeModel(
          rm.providerId,
          rm.modelId,
          cells.filter((c) => c.provider === rm.providerId && c.modelId === rm.modelId),
        ),
      );

      const report: EvalReport = {
        generatedAt: new Date().toISOString(),
        config: {
          trialsPerCell: TRIALS_PER_CELL,
          models: MODEL_SPECS,
          patternCount: ACTIVE_PATTERNS.length,
          corpus: CORPUS,
          contract: CONTRACT,
          judgeRequest: JUDGE_REQUEST,
        },
        modelResolution,
        cells,
        modelSummaries,
      };
      if (BASELINE_PATH) {
        const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as EvalReport;
        report.regression = compareRegression(baseline, report);
        console.log(
          `[shell-review-eval] regression vs ${BASELINE_PATH}: ` +
            `${report.regression.exceededCount}/${report.regression.rows.length} rows fell by more than ` +
            `${report.regression.tolerancePer10} in 10`,
        );
      }

      const { jsonPath, mdPath } = writeReports(report, REPORT_DIR, HARNESS_TAG);
      console.log(`[shell-review-eval] wrote ${jsonPath}`);
      console.log(`[shell-review-eval] wrote ${mdPath}`);

      expect(cells.length).toBeGreaterThan(0);
    },
    resolvedTimeoutMs(),
  );
});
