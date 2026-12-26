import { runAgentsMd, summarizeAgentsMd, type AgentsMdDeps, type AgentsMdUi } from "./agents-md.ts";
import { chooseChildModels, type ChildModelsUi } from "./child-models.ts";
import type { OrchestratorResult } from "./orchestrator.ts";
import {
  chooseOpenInBrowser,
  type OpenInBrowserDeps,
  type OpenInBrowserUi,
} from "./open-in-browser.ts";
import {
  formatPlan,
  planSettings,
  settingsDiffTexts,
  writableChanges,
  type SettingReader,
  type SettingsDiffTexts,
} from "./plan.ts";
import { UV_TASKFLOW_WARNING, runPrereqs, type PrereqUi, type ToolCheck } from "./prereqs.ts";
import { chooseReviewModel, type ReviewModelUi } from "./review-model.ts";
import { runWebSearchIntro, type WebSearchDeps, type WebSearchUi } from "./web-search.ts";
import {
  confirmationNotes,
  settingsFor,
  type GuardLevel,
  type SettingTarget,
  type SettingValue,
} from "./presets.ts";

export interface SetupUi {
  pickGuard(): Promise<GuardLevel | undefined>;
  pickConvenience(): Promise<boolean | undefined>;
  /** Shows the user settings before and after the writes in a diff editor; called before `confirm`. */
  showSettingsDiff?(texts: SettingsDiffTexts): Promise<void>;
  confirm(detail: string): Promise<boolean>;
  info(message: string): void;
  error(message: string): void;
}

export interface SetupHost {
  read: SettingReader;
  /** A value of undefined removes the user setting. */
  write(key: string, value: SettingValue | undefined): Promise<void>;
  reload(): Promise<void>;
}

export interface AgentsMdStage {
  readonly ui: AgentsMdUi;
  readonly deps: AgentsMdDeps;
  readonly projectAvailable: boolean;
}

export interface ChildModelsStage {
  readonly ui: ChildModelsUi;
  /** The orchestrator skill is in the agent directory, so the child session models are required. */
  readonly isOrchestratorPlaced: () => boolean;
}

export interface ReviewModelStage {
  readonly ui: ReviewModelUi;
  /** Whether the recommended review model is available with the current credentials. */
  recommendedAvailable(): Promise<boolean>;
}

export interface OrchestratorStage {
  run(): Promise<OrchestratorResult>;
}

export interface PrereqsStage {
  readonly ui: PrereqUi;
  readonly platform: NodeJS.Platform;
  check(): ToolCheck[];
}

export interface WebSearchStage {
  readonly ui: WebSearchUi;
  readonly deps: WebSearchDeps;
}

export interface OpenInBrowserStage {
  readonly ui: OpenInBrowserUi;
  readonly deps: OpenInBrowserDeps;
  /** After the reload, when origins are set: put the pi-studio-caddy skill call in a chat input. */
  offerCaddySkill(): Promise<void>;
}

export interface SetupStages {
  readonly prereqs?: PrereqsStage;
  readonly webSearch?: WebSearchStage;
  readonly orchestrator?: OrchestratorStage;
  readonly agentsMd?: AgentsMdStage;
  readonly childModels?: ChildModelsStage;
  readonly reviewModel?: ReviewModelStage;
  readonly openInBrowser?: OpenInBrowserStage;
}

export const NO_MODELS_MESSAGE =
  'No model is available for the child sessions, so nothing was changed. Sign in to a provider first (run /auth in the Pi chat), then run "Pi: Setup" again.';

export const NO_REVIEW_MODELS_MESSAGE =
  'No model is available to review shell commands, so nothing was changed. Sign in to a provider first (run /auth in the Pi chat), then run "Pi: Setup" again.';

export type SetupResult = "cancelled" | "nothing" | "applied" | "failed";

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type SettingsStage =
  | { status: "cancelled" }
  | { status: "failed" }
  | { status: "done"; written: number; remote: boolean };

async function runSettingsStage(
  ui: SetupUi,
  host: SetupHost,
  stages: SetupStages,
  uvMissing: boolean,
): Promise<SettingsStage> {
  const { childModels, reviewModel, openInBrowser } = stages;
  const guard = await ui.pickGuard();
  if (guard === undefined) return { status: "cancelled" };
  const convenience = guard === "pi" ? false : await ui.pickConvenience();
  if (convenience === undefined) return { status: "cancelled" };

  let reviewTargets: SettingTarget[] = [];
  let reviewNotes: string[] = [];
  if (reviewModel && guard === "strict") {
    const result = await chooseReviewModel(reviewModel.ui, host.read, () =>
      reviewModel.recommendedAvailable(),
    );
    if (result.status === "cancelled") return { status: "cancelled" };
    if (result.status === "no-models") {
      ui.error(NO_REVIEW_MODELS_MESSAGE);
      return { status: "cancelled" };
    }
    reviewTargets = result.targets;
    reviewNotes = [result.note];
  }

  let childTargets: SettingTarget[] = [];
  if (childModels?.isOrchestratorPlaced() && guard !== "pi" && convenience) {
    const result = await chooseChildModels(childModels.ui, host.read);
    if (result.status === "cancelled") return { status: "cancelled" };
    if (result.status === "no-models") {
      ui.error(NO_MODELS_MESSAGE);
      return { status: "cancelled" };
    }
    if (result.status === "chosen") childTargets = result.targets;
  }

  let browserTargets: SettingTarget[] = [];
  let browserNotes: string[] = [];
  let remote = false;
  if (openInBrowser) {
    const result = await chooseOpenInBrowser(openInBrowser.ui, openInBrowser.deps, host.read);
    if (result.status === "cancelled") return { status: "cancelled" };
    if (result.status === "chosen") {
      browserTargets = result.targets;
      browserNotes = result.notes;
      remote = result.remote;
    }
  }

  const choice = { guard, convenience };
  const targets = [...settingsFor(choice), ...reviewTargets, ...childTargets, ...browserTargets];
  const plan = planSettings(targets, host.read);
  const writable = writableChanges(plan, host.read);
  const taskflowOn = targets.some((t) => t.key === "taskflow.enabled" && t.value === true);
  const uvWarning = uvMissing && taskflowOn ? [UV_TASKFLOW_WARNING] : [];
  if (writable.length === 0) {
    const hidden = plan.changes.filter((change) => change.shadowed).map((c) => `pi.${c.key}`);
    const base =
      hidden.length === 0
        ? "Your user settings already match this choice."
        : `Your user settings already match this choice. A workspace setting overrides: ${hidden.join(", ")}.`;
    ui.info([base, ...reviewNotes, ...uvWarning, ...browserNotes].join(" "));
    return { status: "done", written: 0, remote };
  }

  const detail = [
    formatPlan(plan),
    ...confirmationNotes(choice),
    ...reviewNotes,
    ...browserNotes,
    ...uvWarning,
  ].join("\n\n");
  if (ui.showSettingsDiff) {
    try {
      await ui.showSettingsDiff(settingsDiffTexts(writable, host.read));
    } catch (error) {
      ui.error(`Could not open the diff of the settings: ${describe(error)}`);
    }
  }
  if (!(await ui.confirm(detail))) return { status: "cancelled" };

  let written = 0;
  for (const change of writable) {
    try {
      await host.write(change.key, change.remove ? undefined : change.to);
      written += 1;
    } catch (error) {
      ui.error(
        `Could not write pi.${change.key}: ${describe(error)}. ${written} of ${writable.length} setting(s) were written before this; run the setup again to finish.`,
      );
      return { status: "failed" };
    }
  }
  return { status: "done", written, remote };
}

export async function runSetup(
  ui: SetupUi,
  host: SetupHost,
  stages: SetupStages = {},
): Promise<SetupResult> {
  let uvMissing = false;
  if (stages.prereqs) {
    const prereqs = stages.prereqs;
    const checked = await runPrereqs(prereqs.ui, () => prereqs.check(), prereqs.platform);
    if (checked.status === "cancelled") return "cancelled";
    uvMissing = checked.missing.includes("uv");
  }

  const result = await runStages(ui, host, stages, uvMissing);
  if (result !== "cancelled" && stages.webSearch) {
    try {
      await runWebSearchIntro(stages.webSearch.ui, stages.webSearch.deps);
    } catch (error) {
      ui.error(`Could not show the web search introduction: ${describe(error)}`);
    }
  }
  return result;
}

async function runStages(
  ui: SetupUi,
  host: SetupHost,
  stages: SetupStages,
  uvMissing: boolean,
): Promise<SetupResult> {
  const { agentsMd, orchestrator } = stages;
  let placed = 0;
  let failed = false;
  if (orchestrator) {
    const result = await orchestrator.run();
    if (result.status === "placed") placed = 1;
    if (result.status === "failed" || result.status === "refused") failed = true;
    if (result.status === "failed") ui.error(result.message);
    else ui.info(result.message);
  }

  const settings = await runSettingsStage(ui, host, stages, uvMissing);
  if (settings.status === "cancelled" || settings.status === "failed") {
    if (placed > 0) {
      ui.info(
        'The orchestrator skill was placed. Run "Pi: Reload Extensions & Settings" to load it.',
      );
    }
    return settings.status;
  }

  let files = 0;
  if (agentsMd) {
    const result = await runAgentsMd(agentsMd.ui, agentsMd.deps, agentsMd.projectAvailable);
    if (result !== "cancelled") {
      files = result.applied.length;
      failed = failed || result.failed.length > 0 || result.refused.length > 0;
      ui.info(`AGENTS.md rules: ${summarizeAgentsMd(result)}.`);
    }
  }

  if (settings.written === 0 && files === 0 && placed === 0) return failed ? "failed" : "nothing";

  const done = [
    `Applied ${settings.written} setting(s)`,
    ...(files > 0 ? [`${files} AGENTS.md block(s)`] : []),
    ...(placed > 0 ? ["the orchestrator skill"] : []),
  ].join(" and ");
  try {
    await host.reload();
  } catch (error) {
    ui.error(
      `${done}, but the reload failed: ${describe(error)}. Run "Pi: Reload Extensions & Settings".`,
    );
    return "failed";
  }
  ui.info(`${done} and reloaded.`);
  if (settings.remote && stages.openInBrowser) {
    try {
      await stages.openInBrowser.offerCaddySkill();
    } catch (error) {
      ui.error(`Could not offer the Caddy skill: ${describe(error)}`);
    }
  }
  return failed ? "failed" : "applied";
}
