import type { ModelPick } from "./child-models.ts";
import type { SettingReader } from "./plan.ts";
import type { SettingTarget } from "./presets.ts";

export const REVIEW_PROVIDER_KEY = "workspaceSandbox.shellReviewProvider";
export const REVIEW_MODEL_KEY = "workspaceSandbox.shellReviewModel";

export interface ReviewModelValue {
  readonly provider: string;
  readonly modelId: string;
}

/** The pair the security manual's "Recommended model" section measured. */
export const RECOMMENDED_REVIEW_MODEL: ReviewModelValue = {
  provider: "google",
  modelId: "gemini-3.5-flash",
};

export type ReviewModelMode = "keep" | "recommended" | "pick" | "session";

export interface ReviewModelOptions {
  /** The pair in the user settings; "keep" is offered only when it is given. */
  readonly current: ReviewModelValue | undefined;
  /** "recommended" is offered only when the recommended pair is available. */
  readonly recommendedAvailable: boolean;
}

export interface ReviewModelUi {
  pickMode(options: ReviewModelOptions): Promise<ReviewModelMode | undefined>;
  /** "none" means no model is available; undefined means the pick was dismissed. */
  pickModel(prompt: string): Promise<ModelPick | "none" | undefined>;
}

export type ReviewModelResult =
  | { status: "chosen"; targets: SettingTarget[]; note: string }
  | { status: "cancelled" }
  | { status: "no-models" };

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** The review model as the user settings hold it; undefined unless both provider and model are set. */
export function currentReviewModel(read: SettingReader): ReviewModelValue | undefined {
  const provider = read(REVIEW_PROVIDER_KEY).userValue;
  const modelId = read(REVIEW_MODEL_KEY).userValue;
  if (!nonEmpty(provider) || !nonEmpty(modelId)) return undefined;
  return { provider, modelId };
}

export function describeReviewModel(value: ReviewModelValue): string {
  return `${value.provider} / ${value.modelId}`;
}

function isRecommended(value: ReviewModelValue): boolean {
  return (
    value.provider === RECOMMENDED_REVIEW_MODEL.provider &&
    value.modelId === RECOMMENDED_REVIEW_MODEL.modelId
  );
}

const MEASURED = `Only ${describeReviewModel(RECOMMENDED_REVIEW_MODEL)} has been measured for Shell Review (security manual, "Recommended model").`;

function modelNote(value: ReviewModelValue, verb: string): string {
  const base = `Shell Review ${verb} ${describeReviewModel(value)}.`;
  return isRecommended(value) ? base : `${base} ${MEASURED}`;
}

function modelTargets(value: ReviewModelValue): SettingTarget[] {
  return [
    { key: REVIEW_PROVIDER_KEY, value: value.provider },
    { key: REVIEW_MODEL_KEY, value: value.modelId },
  ];
}

// The engine setting (pi.workspaceSandbox.shellReviewEngine) is never written: the setup relies on its default, llm.
export async function chooseReviewModel(
  ui: ReviewModelUi,
  read: SettingReader,
  recommendedAvailable: () => Promise<boolean>,
): Promise<ReviewModelResult> {
  const current = currentReviewModel(read);
  const mode = await ui.pickMode({ current, recommendedAvailable: await recommendedAvailable() });
  if (mode === undefined) return { status: "cancelled" };
  if (mode === "keep") {
    if (!current) return { status: "cancelled" };
    return { status: "chosen", targets: modelTargets(current), note: modelNote(current, "keeps") };
  }
  if (mode === "recommended") {
    return {
      status: "chosen",
      targets: modelTargets(RECOMMENDED_REVIEW_MODEL),
      note: modelNote(RECOMMENDED_REVIEW_MODEL, "uses"),
    };
  }
  if (mode === "session") {
    return {
      status: "chosen",
      targets: [
        { key: REVIEW_PROVIDER_KEY, value: undefined },
        { key: REVIEW_MODEL_KEY, value: undefined },
      ],
      note: `Shell Review uses the session's model: pi.workspaceSandbox.shellReviewProvider and shellReviewModel are removed from your user settings. Review on the session's model has not been measured for accuracy or latency, and it runs before every shell command. ${MEASURED}`,
    };
  }
  const pick = await ui.pickModel("Select the model that reviews shell commands");
  if (pick === undefined) return { status: "cancelled" };
  if (pick === "none") return { status: "no-models" };
  const chosen = { provider: pick.provider, modelId: pick.modelId };
  return { status: "chosen", targets: modelTargets(chosen), note: modelNote(chosen, "uses") };
}
