import type { InstallPlan } from "../env-skill/install.ts";
import type { PolicyTemplate } from "../env-skill/policies.ts";

export type AgentsMdTarget = "global" | "project";

/** One entry of the list: a policy template or the environment block. */
export interface AgentsMdItem {
  readonly id: string;
  readonly description: string;
}

/** The id of the environment block, `<pi-studio-env id="env">`. */
export const ENV_BLOCK_ID = "env";

export const ENV_BLOCK_ITEM: AgentsMdItem = {
  id: ENV_BLOCK_ID,
  description:
    "Facts about this machine for the agent: the OS, how paths are written in bash commands, how to take the current time, and machine facts. Observed now; line endings are given when a file is touched instead.",
};

export interface AgentsMdDeps {
  readonly templates: readonly PolicyTemplate[];
  plan(template: PolicyTemplate, target: AgentsMdTarget): Promise<InstallPlan>;
  /** Plans the environment block; when absent, the block is not offered. */
  planEnv?(target: AgentsMdTarget): Promise<InstallPlan>;
  apply(plan: InstallPlan): void;
  digest(plan: InstallPlan): string;
}

export interface ConfirmRequest {
  readonly template: AgentsMdItem;
  readonly plan: InstallPlan;
  readonly detail: string;
}

export interface AgentsMdUi {
  /** The ids chosen; an empty array skips the stage, undefined means the question was dismissed. */
  pickTemplates(items: readonly AgentsMdItem[]): Promise<string[] | undefined>;
  pickTarget(projectAvailable: boolean): Promise<AgentsMdTarget | undefined>;
  confirmAppend(request: ConfirmRequest): Promise<boolean>;
  /** True replaces the block that is there; anything else keeps it. */
  confirmReplace(request: ConfirmRequest): Promise<boolean>;
}

export interface AgentsMdOutcome {
  readonly applied: string[];
  readonly unchanged: string[];
  readonly kept: string[];
  readonly skipped: string[];
  readonly refused: { id: string; reason: string }[];
  readonly failed: { id: string; reason: string }[];
}

export type AgentsMdResult = AgentsMdOutcome | "cancelled";

export function describePlan(plan: InstallPlan): string {
  const parts = [plan.targetPath];
  if (plan.realPath !== undefined && plan.realPath !== plan.targetPath) {
    parts.push(`(written through to ${plan.realPath})`);
  }
  for (const warning of plan.warnings) parts.push(`WARNING: ${warning}`);
  parts.push("", plan.diff);
  return parts.join("\n");
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The environment block first when it can be planned, then the policy templates. */
export function agentsMdItems(deps: AgentsMdDeps): AgentsMdItem[] {
  return [...(deps.planEnv ? [ENV_BLOCK_ITEM] : []), ...deps.templates];
}

/**
 * Writes the chosen templates one at a time. Each plan is made against the file as it is after the
 * earlier writes, and is made again just before it is written: a write goes ahead only when the
 * bytes match the plan the user was shown.
 */
export async function runAgentsMd(
  ui: AgentsMdUi,
  deps: AgentsMdDeps,
  projectAvailable: boolean,
): Promise<AgentsMdResult> {
  const items = agentsMdItems(deps);
  const ids = await ui.pickTemplates(items);
  if (ids === undefined) return "cancelled";
  const outcome: AgentsMdOutcome = {
    applied: [],
    unchanged: [],
    kept: [],
    skipped: [],
    refused: [],
    failed: [],
  };
  if (ids.length === 0) return outcome;
  const target = await ui.pickTarget(projectAvailable);
  if (target === undefined) return "cancelled";

  const planFor = (item: AgentsMdItem): Promise<InstallPlan> => {
    if (item === ENV_BLOCK_ITEM && deps.planEnv) return deps.planEnv(target);
    const template = deps.templates.find((t) => t === item);
    if (!template) return Promise.reject(new Error(`unknown rule: ${item.id}`));
    return deps.plan(template, target);
  };
  for (const template of items.filter((item) => ids.includes(item.id))) {
    let plan: InstallPlan;
    try {
      plan = await planFor(template);
    } catch (error) {
      outcome.failed.push({ id: template.id, reason: describeError(error) });
      break;
    }
    if (plan.action === "none") {
      outcome.unchanged.push(template.id);
      continue;
    }
    if (plan.action === "refused") {
      outcome.refused.push({ id: template.id, reason: plan.refusal ?? "refused" });
      continue;
    }
    const request = { template, plan, detail: describePlan(plan) };
    const approved =
      plan.action === "replace"
        ? await ui.confirmReplace(request)
        : await ui.confirmAppend(request);
    if (!approved) {
      (plan.action === "replace" ? outcome.kept : outcome.skipped).push(template.id);
      continue;
    }
    try {
      const again = await planFor(template);
      if (again.action === "none" || deps.digest(again) !== deps.digest(plan)) {
        outcome.failed.push({
          id: template.id,
          reason: `${plan.targetPath} changed after the diff was shown; run the setup again`,
        });
        break;
      }
      deps.apply(again);
      outcome.applied.push(template.id);
    } catch (error) {
      outcome.failed.push({ id: template.id, reason: describeError(error) });
      break;
    }
  }
  return outcome;
}

function withoutFinalPeriod(reason: string): string {
  return reason.replace(/\.+\s*$/, "");
}

export function summarizeAgentsMd(outcome: AgentsMdOutcome): string {
  const parts: string[] = [];
  if (outcome.applied.length > 0) parts.push(`written: ${outcome.applied.join(", ")}`);
  if (outcome.unchanged.length > 0) parts.push(`already there: ${outcome.unchanged.join(", ")}`);
  if (outcome.kept.length > 0) parts.push(`kept as they are: ${outcome.kept.join(", ")}`);
  if (outcome.skipped.length > 0) parts.push(`skipped: ${outcome.skipped.join(", ")}`);
  for (const item of outcome.refused)
    parts.push(`refused ${item.id}: ${withoutFinalPeriod(item.reason)}`);
  for (const item of outcome.failed)
    parts.push(`failed ${item.id}: ${withoutFinalPeriod(item.reason)}`);
  return parts.length === 0 ? "no rules chosen" : parts.join("; ");
}
