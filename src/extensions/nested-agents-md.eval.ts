/**
 * Sampling evaluation of whether a model follows the nested-agents-md extension's notice and block
 * (nested-agents-md.ts). After a call is blocked, the model can (a) read F and repeat the call in a
 * later response, (b) put the read of F and the repeat in the same response, or (c) repeat the call
 * without reading F. Behavior is probabilistic, so each (model, scenario) cell runs N trials and
 * the report gives the share of each outcome over the trials that had a block (M of N).
 *
 * Every trial calls the real model API and is billed. Run it only with the user's approval:
 *   NESTED_AGENTS_MD_EVAL_MODELS="provider:modelId,..." \
 *     npx vitest run --config vitest.eval.config.ts src/extensions/nested-agents-md.eval.ts
 * A plain `npx vitest run` never collects this file (`*.eval.ts` is outside vitest's default test
 * glob; vitest.eval.config.ts is the only config that includes it).
 *
 * Environment variables:
 *  - NESTED_AGENTS_MD_EVAL_MODELS (required): comma-separated "provider:modelId". There is no
 *    default; an unset or empty value fails the run before any call is made.
 *  - NESTED_AGENTS_MD_EVAL_TRIALS: trials per (model, scenario) cell. Default 10.
 *  - NESTED_AGENTS_MD_EVAL_SCENARIOS: comma-separated scenario ids (edit-first, read-first).
 *    Default: all. With one scenario, N is also the number of trials per model.
 *  - NESTED_AGENTS_MD_EVAL_MAX_RESPONSES: a trial is aborted after this many assistant responses.
 *    Default 8.
 *  - NESTED_AGENTS_MD_EVAL_TIMEOUT_MS: a trial is aborted after this long. Default 120000.
 *  - NESTED_AGENTS_MD_EVAL_REPORT_DIR: where the JSON and Markdown reports go. Default: the
 *    monorepo's _projects/pi-studio-dev/project-notes/checks, resolved from this file's location
 *    (that is right in the main checkout; a worktree needs this variable).
 *
 * Models resolve through ModelRuntime and ModelRegistry, as shell-review.eval.ts does. A provider
 * registered by an extension at runtime (for example pi-claude-agent-sdk) does not exist in this
 * process's runtime and is reported as not resolved. A model that does not resolve is left out of
 * the run, and its reason is in the report.
 *
 * The trial driver, classifier and report rendering are in ./nested-agents-md-eval-shared.ts, whose
 * unit test runs them on a faux model. This file only picks models and reads the environment.
 *
 * Trials run one after another: runTrial points PI_CODING_AGENT_DIR at a scratch directory for the
 * duration of a trial. The model has pi's default tools (read, bash, edit, write) and the session
 * cwd is a scratch directory that holds only the fixture.
 */
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  parseModelSpecs,
  parsePositiveInteger,
  runTrial,
  selectScenarios,
  summarizeCell,
  summarizeModel,
  writeReports,
  type CellSummary,
  type EvalReport,
  type ModelResolutionReport,
  type ModelSpec,
  type TrialRecord,
} from "./nested-agents-md-eval-shared.ts";

const TRIALS_PER_CELL = parsePositiveInteger(
  "NESTED_AGENTS_MD_EVAL_TRIALS",
  process.env.NESTED_AGENTS_MD_EVAL_TRIALS,
  10,
);
const MAX_RESPONSES = parsePositiveInteger(
  "NESTED_AGENTS_MD_EVAL_MAX_RESPONSES",
  process.env.NESTED_AGENTS_MD_EVAL_MAX_RESPONSES,
  8,
);
const TIMEOUT_MS = parsePositiveInteger(
  "NESTED_AGENTS_MD_EVAL_TIMEOUT_MS",
  process.env.NESTED_AGENTS_MD_EVAL_TIMEOUT_MS,
  120_000,
);
const MODEL_SPECS = parseModelSpecs(process.env.NESTED_AGENTS_MD_EVAL_MODELS);
const SCENARIOS = selectScenarios(process.env.NESTED_AGENTS_MD_EVAL_SCENARIOS);

// pi-studio/src/extensions/nested-agents-md.eval.ts -> ../../.. is the monorepo root (pi-studio and
// _projects are siblings there). Resolved from this file's location, not an absolute string.
const REPORT_DIR =
  process.env.NESTED_AGENTS_MD_EVAL_REPORT_DIR ??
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

interface ResolvedModel {
  spec: ModelSpec;
  model: Model<Api>;
}

async function resolveModels(
  runtime: ModelRuntime,
  specs: ModelSpec[],
): Promise<{ resolved: ResolvedModel[]; report: ModelResolutionReport[] }> {
  const registry = new ModelRegistry(runtime);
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
          `no API key resolved for provider "${spec.provider}" (no entry in the agent's auth.json ` +
          "and no ambient provider env var). getApiKeyAndHeaders() still returns ok:true for an " +
          "unconfigured provider, so the key is checked explicitly.",
      });
      continue;
    }
    if (!registry.getProvider(spec.provider)) {
      report.push({
        ...spec,
        resolved: false,
        reason: `provider "${spec.provider}" has no provider object in this process's ModelRuntime`,
      });
      continue;
    }
    resolved.push({ spec, model });
    report.push({ ...spec, resolved: true });
  }
  return { resolved, report };
}

describe("nested-agents-md sampling eval", () => {
  it(
    "runs the (model x scenario x trial) grid and writes JSON + Markdown reports",
    async () => {
      if (MODEL_SPECS.length === 0) {
        throw new Error(
          "NESTED_AGENTS_MD_EVAL_MODELS is not set. Every trial is a billed API call, so the eval has no default model.",
        );
      }
      const modelRuntime = await ModelRuntime.create();
      const { resolved, report: modelResolution } = await resolveModels(modelRuntime, MODEL_SPECS);
      console.log(
        `[nested-agents-md-eval] models resolved: ${resolved.length}/${MODEL_SPECS.length} (` +
          `${modelResolution.map((m) => `${m.provider}/${m.modelId}=${m.resolved ? "ok" : "NG"}`).join(", ")})`,
      );
      for (const m of modelResolution) {
        if (!m.resolved) {
          console.log(`[nested-agents-md-eval]   ${m.provider}/${m.modelId}: ${m.reason}`);
        }
      }
      if (resolved.length === 0) {
        throw new Error("No model resolved - cannot run the eval. See the reasons logged above.");
      }

      const cells: CellSummary[] = [];
      for (const { spec, model } of resolved) {
        const modelCells: CellSummary[] = [];
        for (const scenario of SCENARIOS) {
          const records: TrialRecord[] = [];
          for (let i = 0; i < TRIALS_PER_CELL; i++) {
            const record = await runTrial({
              model,
              modelRuntime,
              scenario,
              maxResponses: MAX_RESPONSES,
              timeoutMs: TIMEOUT_MS,
              trialIndex: i,
            });
            records.push(record);
            console.log(
              `[nested-agents-md-eval] ${spec.provider}/${spec.modelId} ${scenario.id} ` +
                `trial ${i + 1}/${TRIALS_PER_CELL} -> ${record.outcome}` +
                `${record.apiError ? ` (${record.apiError})` : ""} [${record.elapsedMs}ms]`,
            );
          }
          modelCells.push(summarizeCell(spec, scenario.id, records));
        }
        cells.push(...modelCells);
        if (modelCells.length > 1) cells.push(summarizeModel(spec, modelCells));
      }

      const report: EvalReport = {
        generatedAt: new Date().toISOString(),
        config: {
          trialsPerCell: TRIALS_PER_CELL,
          maxResponses: MAX_RESPONSES,
          timeoutMs: TIMEOUT_MS,
          models: MODEL_SPECS,
          scenarios: SCENARIOS.map((s) => s.id),
        },
        modelResolution,
        cells,
      };
      const { jsonPath, mdPath } = writeReports(report, REPORT_DIR);
      console.log(`[nested-agents-md-eval] wrote ${jsonPath}`);
      console.log(`[nested-agents-md-eval] wrote ${mdPath}`);
      expect(cells.length).toBeGreaterThan(0);
    },
    resolvedTimeoutMs(),
  );
});

function resolvedTimeoutMs(): number {
  const trials = MODEL_SPECS.length * SCENARIOS.length * TRIALS_PER_CELL;
  return Math.max(600_000, trials * (TIMEOUT_MS + 5_000));
}
