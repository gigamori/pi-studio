import { describe, expect, it } from "vitest";
import { getDistinctModelName } from "./model-distinct-name.ts";

describe("getDistinctModelName", () => {
  it("hides names that restate the ID", () => {
    expect(
      getDistinctModelName({ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }),
    ).toBeUndefined();
    expect(
      getDistinctModelName({ id: "openai/gpt-oss-120b", name: "OpenAI: gpt-oss-120b" }),
    ).toBeUndefined();
    expect(
      getDistinctModelName({
        id: "eu.anthropic.claude-sonnet-4-5-20250929-v1:0",
        name: "Claude Sonnet 4.5 (EU)",
      }),
    ).toBeUndefined();
    expect(getDistinctModelName({ id: "gpt-5", name: "" })).toBeUndefined();
    expect(getDistinctModelName({ id: "gpt-5", name: "  " })).toBeUndefined();
    expect(getDistinctModelName({ id: "gpt-5" })).toBeUndefined();
  });

  it("shows names with words the ID lacks", () => {
    const name = "MiniMax M3 [rasmus@openrouter, parasail]";
    expect(getDistinctModelName({ id: "minimax/minimax-m3", name })).toBe(name);
    expect(
      getDistinctModelName({ id: "gemini-3.1-flash-lite-image", name: "Nano Banana 2 Lite" }),
    ).toBe("Nano Banana 2 Lite");
  });

  it("returns the name trimmed", () => {
    expect(getDistinctModelName({ id: "gpt-5", name: "  Work model  " })).toBe("Work model");
  });

  it("requires single-character words to match a whole ID token", () => {
    expect(getDistinctModelName({ id: "mistral-small-2603", name: "Mistral Small 4" })).toBe(
      "Mistral Small 4",
    );
  });

  it("compares letters and digits of any script", () => {
    expect(getDistinctModelName({ id: "qwen3-coder", name: "Qwen3 コーダー" })).toBe(
      "Qwen3 コーダー",
    );
    expect(getDistinctModelName({ id: "モデル-1", name: "モデル 1" })).toBeUndefined();
  });
});
