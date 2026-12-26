import { describe, expect, it, vi } from "vitest";
import type { ModelPick } from "./child-models.ts";
import type { SettingReader } from "./plan.ts";
import {
  RECOMMENDED_REVIEW_MODEL,
  REVIEW_MODEL_KEY,
  REVIEW_PROVIDER_KEY,
  chooseReviewModel,
  currentReviewModel,
  type ReviewModelMode,
  type ReviewModelUi,
} from "./review-model.ts";

function readerFrom(user: Record<string, unknown>): SettingReader {
  return (key) => ({ userValue: user[key], defaultValue: "", overrideValues: [] });
}

function uiOf(
  mode: ReviewModelMode | undefined,
  pick?: ModelPick | "none",
): ReviewModelUi & { pickMode: ReturnType<typeof vi.fn>; pickModel: ReturnType<typeof vi.fn> } {
  return {
    pickMode: vi.fn(async () => mode),
    pickModel: vi.fn(async () => pick),
  };
}

const CURRENT = { [REVIEW_PROVIDER_KEY]: "openai", [REVIEW_MODEL_KEY]: "gpt-x" };
const available = async () => true;
const unavailable = async () => false;

describe("currentReviewModel", () => {
  it("returns the pair only when both settings are non-empty", () => {
    expect(currentReviewModel(readerFrom(CURRENT))).toEqual({
      provider: "openai",
      modelId: "gpt-x",
    });
    expect(currentReviewModel(readerFrom({ [REVIEW_PROVIDER_KEY]: "openai" }))).toBeUndefined();
    expect(
      currentReviewModel(readerFrom({ [REVIEW_PROVIDER_KEY]: "", [REVIEW_MODEL_KEY]: "m" })),
    ).toBeUndefined();
  });
});

describe("chooseReviewModel", () => {
  it("offers keep only with a current pair and the recommended pair only when available", async () => {
    const ui = uiOf(undefined);
    await chooseReviewModel(ui, readerFrom({}), unavailable);
    expect(ui.pickMode).toHaveBeenCalledWith({ current: undefined, recommendedAvailable: false });
    const ui2 = uiOf(undefined);
    await chooseReviewModel(ui2, readerFrom(CURRENT), available);
    expect(ui2.pickMode).toHaveBeenCalledWith({
      current: { provider: "openai", modelId: "gpt-x" },
      recommendedAvailable: true,
    });
  });

  it("writes the recommended pair without the unmeasured warning", async () => {
    const result = await chooseReviewModel(uiOf("recommended"), readerFrom({}), available);
    expect(result).toMatchObject({
      status: "chosen",
      targets: [
        { key: REVIEW_PROVIDER_KEY, value: RECOMMENDED_REVIEW_MODEL.provider },
        { key: REVIEW_MODEL_KEY, value: RECOMMENDED_REVIEW_MODEL.modelId },
      ],
    });
    if (result.status === "chosen") expect(result.note).not.toContain("Only");
  });

  it("writes a picked model and says only the recommended pair was measured", async () => {
    const ui = uiOf("pick", { provider: "p", modelId: "m", thinkingLevels: [] });
    const result = await chooseReviewModel(ui, readerFrom({}), unavailable);
    expect(result).toMatchObject({
      status: "chosen",
      targets: [
        { key: REVIEW_PROVIDER_KEY, value: "p" },
        { key: REVIEW_MODEL_KEY, value: "m" },
      ],
    });
    if (result.status === "chosen") {
      expect(result.note).toContain("p / m");
      expect(result.note).toContain("Only google / gemini-3.5-flash has been measured");
    }
  });

  it("removes both settings for the session's model", async () => {
    const result = await chooseReviewModel(uiOf("session"), readerFrom(CURRENT), available);
    expect(result).toMatchObject({
      status: "chosen",
      targets: [
        { key: REVIEW_PROVIDER_KEY, value: undefined },
        { key: REVIEW_MODEL_KEY, value: undefined },
      ],
    });
    if (result.status === "chosen") expect(result.note).toContain("has not been measured");
  });

  it("keeps the current pair as it is", async () => {
    const result = await chooseReviewModel(uiOf("keep"), readerFrom(CURRENT), unavailable);
    expect(result).toMatchObject({
      status: "chosen",
      targets: [
        { key: REVIEW_PROVIDER_KEY, value: "openai" },
        { key: REVIEW_MODEL_KEY, value: "gpt-x" },
      ],
    });
  });

  it("cancels on a dismissed question, a keep without a pair, or a dismissed model pick", async () => {
    expect(await chooseReviewModel(uiOf(undefined), readerFrom({}), available)).toEqual({
      status: "cancelled",
    });
    expect(await chooseReviewModel(uiOf("keep"), readerFrom({}), available)).toEqual({
      status: "cancelled",
    });
    expect(await chooseReviewModel(uiOf("pick"), readerFrom({}), available)).toEqual({
      status: "cancelled",
    });
  });

  it("reports no models when the model pick finds none", async () => {
    expect(await chooseReviewModel(uiOf("pick", "none"), readerFrom({}), available)).toEqual({
      status: "no-models",
    });
  });
});
