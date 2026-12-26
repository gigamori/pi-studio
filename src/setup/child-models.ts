import type { SettingReader } from "./plan.ts";
import type { SettingTarget } from "./presets.ts";

export const CHILD_LEVELS = ["basic", "pro", "ultra"] as const;
export type ChildLevel = (typeof CHILD_LEVELS)[number];

const THINKING_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

const WANTED_THINKING: Record<ChildLevel, string> = {
  basic: "low",
  pro: "medium",
  ultra: "high",
};

export interface ChildModelValue {
  readonly provider: string;
  readonly modelId: string;
  readonly thinking: string;
}

export type ChildModels = Record<ChildLevel, ChildModelValue>;

export interface ModelPick {
  readonly provider: string;
  readonly modelId: string;
  readonly thinkingLevels: readonly string[];
}

export interface ChildModelsUi {
  /** "keep" is offered only when `current` is given. */
  pickMode(current: ChildModels | undefined): Promise<"keep" | "one" | "each" | undefined>;
  /** "none" means no model is available; undefined means the pick was dismissed. */
  pickModel(prompt: string): Promise<ModelPick | "none" | undefined>;
  pickThinking(level: ChildLevel, supported: readonly string[]): Promise<string | undefined>;
}

export type ChildModelsResult =
  | { status: "keep" }
  | { status: "chosen"; targets: SettingTarget[]; models: ChildModels }
  | { status: "cancelled" }
  | { status: "no-models" };

/** The supported level nearest to the wanted one, the lower one on a tie; "inherit" when none is listed. */
export function defaultThinking(level: ChildLevel, supported: readonly string[]): string {
  const known = THINKING_ORDER.filter((name) => supported.includes(name));
  if (known.length === 0) return "inherit";
  const wanted = THINKING_ORDER.indexOf(WANTED_THINKING[level] as (typeof THINKING_ORDER)[number]);
  let best = known[0] as (typeof THINKING_ORDER)[number];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const name of known) {
    const distance = Math.abs(THINKING_ORDER.indexOf(name) - wanted);
    if (distance < bestDistance) {
      best = name;
      bestDistance = distance;
    }
  }
  return best;
}

export function childModelKeys(level: ChildLevel): [string, string, string] {
  return [
    `childSession.model.${level}Provider`,
    `childSession.model.${level}Model`,
    `childSession.model.${level}Thinking`,
  ];
}

export function childModelTargets(models: ChildModels): SettingTarget[] {
  return CHILD_LEVELS.flatMap((level) => {
    const [providerKey, modelKey, thinkingKey] = childModelKeys(level);
    const value = models[level];
    return [
      { key: providerKey, value: value.provider },
      { key: modelKey, value: value.modelId },
      { key: thinkingKey, value: value.thinking },
    ];
  });
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * The three levels as the user settings hold them; undefined unless provider and model are set for
 * every level. A thinking level the user settings do not set reads as "inherit", the manifest
 * default and what the child session uses at run time.
 */
export function currentChildModels(read: SettingReader): ChildModels | undefined {
  const found: Partial<Record<ChildLevel, ChildModelValue>> = {};
  for (const level of CHILD_LEVELS) {
    const [providerKey, modelKey, thinkingKey] = childModelKeys(level);
    const provider = read(providerKey).userValue;
    const modelId = read(modelKey).userValue;
    const storedThinking = read(thinkingKey).userValue;
    const thinking =
      storedThinking === undefined || storedThinking === "" ? "inherit" : storedThinking;
    if (!nonEmpty(provider) || !nonEmpty(modelId) || !nonEmpty(thinking)) return undefined;
    found[level] = { provider, modelId, thinking };
  }
  return found as ChildModels;
}

export function describeChildModels(models: ChildModels): string {
  return CHILD_LEVELS.map((level) => {
    const value = models[level];
    return `${level}: ${value.provider} / ${value.modelId} (${value.thinking})`;
  }).join("\n");
}

export async function chooseChildModels(
  ui: ChildModelsUi,
  read: SettingReader,
): Promise<ChildModelsResult> {
  const current = currentChildModels(read);
  const mode = await ui.pickMode(current);
  if (mode === undefined) return { status: "cancelled" };
  if (mode === "keep") {
    return current ? { status: "keep" } : { status: "cancelled" };
  }

  const chosen: Partial<ChildModels> = {};
  if (mode === "one") {
    const pick = await ui.pickModel("Select the model for the basic, pro and ultra levels");
    if (pick === undefined) return { status: "cancelled" };
    if (pick === "none") return { status: "no-models" };
    for (const level of CHILD_LEVELS) {
      chosen[level] = {
        provider: pick.provider,
        modelId: pick.modelId,
        thinking: defaultThinking(level, pick.thinkingLevels),
      };
    }
  } else {
    for (const level of CHILD_LEVELS) {
      const pick = await ui.pickModel(`Select the model for the ${level} level`);
      if (pick === undefined) return { status: "cancelled" };
      if (pick === "none") return { status: "no-models" };
      const thinking = await ui.pickThinking(level, pick.thinkingLevels);
      if (thinking === undefined) return { status: "cancelled" };
      chosen[level] = { provider: pick.provider, modelId: pick.modelId, thinking };
    }
  }
  const models = chosen as ChildModels;
  return { status: "chosen", targets: childModelTargets(models), models };
}
