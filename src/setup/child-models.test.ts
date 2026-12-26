import { describe, expect, it, vi } from "vitest";
import {
  CHILD_LEVELS,
  childModelKeys,
  childModelTargets,
  chooseChildModels,
  currentChildModels,
  defaultThinking,
  describeChildModels,
  type ChildModels,
  type ChildModelsUi,
  type ModelPick,
} from "./child-models.ts";
import type { SettingReader } from "./plan.ts";

const FULL = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const SAMPLE: ChildModels = {
  basic: { provider: "p", modelId: "m1", thinking: "low" },
  pro: { provider: "p", modelId: "m2", thinking: "medium" },
  ultra: { provider: "q", modelId: "m3", thinking: "high" },
};

function readerFrom(user: Record<string, unknown>): SettingReader {
  return (key) => ({ userValue: user[key], defaultValue: "", overrideValues: [] });
}

function userOf(models: ChildModels): Record<string, unknown> {
  return Object.fromEntries(childModelTargets(models).map((t) => [t.key, t.value]));
}

function uiOf(options: {
  mode?: "keep" | "one" | "each";
  picks?: (ModelPick | "none" | undefined)[];
  thinking?: (string | undefined)[];
}): ChildModelsUi & { pickMode: ReturnType<typeof vi.fn> } {
  const picks = [...(options.picks ?? [])];
  const thinking = [...(options.thinking ?? [])];
  return {
    pickMode: vi.fn(async () => options.mode),
    pickModel: async () => picks.shift(),
    pickThinking: async () => thinking.shift(),
  };
}

const MODEL: ModelPick = { provider: "p", modelId: "m", thinkingLevels: FULL };

describe("defaultThinking", () => {
  it("uses low, medium and high when the model supports all levels", () => {
    expect(defaultThinking("basic", FULL)).toBe("low");
    expect(defaultThinking("pro", FULL)).toBe("medium");
    expect(defaultThinking("ultra", FULL)).toBe("high");
  });

  it("takes the nearest supported level and the lower one on a tie", () => {
    expect(defaultThinking("basic", ["off", "high"])).toBe("off");
    expect(defaultThinking("pro", ["off", "high"])).toBe("high");
    expect(defaultThinking("ultra", ["off", "high"])).toBe("high");
  });

  it("returns off for a model that only supports off", () => {
    for (const level of CHILD_LEVELS) expect(defaultThinking(level, ["off"])).toBe("off");
  });

  it("falls back to inherit when no known level is listed", () => {
    expect(defaultThinking("pro", [])).toBe("inherit");
    expect(defaultThinking("pro", ["unknown"])).toBe("inherit");
  });
});

describe("childModelTargets", () => {
  it("lists provider, model and thinking for every level", () => {
    const targets = childModelTargets(SAMPLE);
    expect(targets.map((t) => t.key)).toEqual(CHILD_LEVELS.flatMap((l) => childModelKeys(l)));
    expect(targets).toHaveLength(9);
    expect(targets.find((t) => t.key === "childSession.model.ultraProvider")?.value).toBe("q");
  });
});

describe("currentChildModels", () => {
  it("returns the models when all nine settings are set", () => {
    expect(currentChildModels(readerFrom(userOf(SAMPLE)))).toEqual(SAMPLE);
  });

  it("reads a missing thinking level as inherit", () => {
    const user = userOf(SAMPLE);
    delete user["childSession.model.proThinking"];
    expect(currentChildModels(readerFrom(user))).toEqual({
      ...SAMPLE,
      pro: { ...SAMPLE.pro, thinking: "inherit" },
    });
  });

  it("reads an empty thinking level as inherit", () => {
    const user = { ...userOf(SAMPLE), "childSession.model.basicThinking": "" };
    expect(currentChildModels(readerFrom(user))?.basic.thinking).toBe("inherit");
  });

  it("returns undefined when a level has no provider", () => {
    const user = userOf(SAMPLE);
    delete user["childSession.model.ultraProvider"];
    expect(currentChildModels(readerFrom(user))).toBeUndefined();
  });

  it("returns undefined when a model is an empty string", () => {
    const user = { ...userOf(SAMPLE), "childSession.model.basicModel": "" };
    expect(currentChildModels(readerFrom(user))).toBeUndefined();
  });

  it("returns undefined when nothing is set", () => {
    expect(currentChildModels(readerFrom({}))).toBeUndefined();
  });
});

describe("describeChildModels", () => {
  it("prints one line per level", () => {
    expect(describeChildModels(SAMPLE)).toBe(
      "basic: p / m1 (low)\npro: p / m2 (medium)\nultra: q / m3 (high)",
    );
  });
});

describe("chooseChildModels", () => {
  it("is cancelled when the mode question is dismissed", async () => {
    const result = await chooseChildModels(uiOf({}), readerFrom({}));
    expect(result).toEqual({ status: "cancelled" });
  });

  it("passes the current models to the mode question", async () => {
    const ui = uiOf({ mode: "keep" });
    await chooseChildModels(ui, readerFrom(userOf(SAMPLE)));
    expect(ui.pickMode).toHaveBeenCalledWith(SAMPLE);
  });

  it("passes undefined when the levels are not all set", async () => {
    const ui = uiOf({ mode: "keep" });
    await chooseChildModels(ui, readerFrom({}));
    expect(ui.pickMode).toHaveBeenCalledWith(undefined);
  });

  it("keeps the current models", async () => {
    const result = await chooseChildModels(uiOf({ mode: "keep" }), readerFrom(userOf(SAMPLE)));
    expect(result).toEqual({ status: "keep" });
  });

  it("does not keep what is not there", async () => {
    const result = await chooseChildModels(uiOf({ mode: "keep" }), readerFrom({}));
    expect(result).toEqual({ status: "cancelled" });
  });

  it("uses one model for all levels with thinking low, medium and high", async () => {
    const result = await chooseChildModels(uiOf({ mode: "one", picks: [MODEL] }), readerFrom({}));
    expect(result.status).toBe("chosen");
    if (result.status !== "chosen") return;
    expect(result.models.basic.thinking).toBe("low");
    expect(result.models.pro.thinking).toBe("medium");
    expect(result.models.ultra.thinking).toBe("high");
    expect(result.targets).toHaveLength(9);
    expect(
      new Set(result.targets.filter((t) => t.key.endsWith("Model")).map((t) => t.value)),
    ).toEqual(new Set(["m"]));
  });

  it("reports no models", async () => {
    const result = await chooseChildModels(uiOf({ mode: "one", picks: ["none"] }), readerFrom({}));
    expect(result).toEqual({ status: "no-models" });
  });

  it("is cancelled when the model pick is dismissed", async () => {
    const result = await chooseChildModels(
      uiOf({ mode: "one", picks: [undefined] }),
      readerFrom({}),
    );
    expect(result).toEqual({ status: "cancelled" });
  });

  it("asks for each level in turn with its own model and thinking", async () => {
    const picks: ModelPick[] = [
      { provider: "a", modelId: "a1", thinkingLevels: FULL },
      { provider: "b", modelId: "b1", thinkingLevels: FULL },
      { provider: "c", modelId: "c1", thinkingLevels: FULL },
    ];
    const result = await chooseChildModels(
      uiOf({ mode: "each", picks, thinking: ["off", "inherit", "max"] }),
      readerFrom({}),
    );
    expect(result.status).toBe("chosen");
    if (result.status !== "chosen") return;
    expect(result.models).toEqual({
      basic: { provider: "a", modelId: "a1", thinking: "off" },
      pro: { provider: "b", modelId: "b1", thinking: "inherit" },
      ultra: { provider: "c", modelId: "c1", thinking: "max" },
    });
  });

  it("is cancelled when a thinking question is dismissed", async () => {
    const result = await chooseChildModels(
      uiOf({ mode: "each", picks: [MODEL, MODEL, MODEL], thinking: ["low", undefined] }),
      readerFrom({}),
    );
    expect(result).toEqual({ status: "cancelled" });
  });

  it("reports no models in the middle of the per-level questions", async () => {
    const result = await chooseChildModels(
      uiOf({ mode: "each", picks: [MODEL, "none"], thinking: ["low"] }),
      readerFrom({}),
    );
    expect(result).toEqual({ status: "no-models" });
  });
});
