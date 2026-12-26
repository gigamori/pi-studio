import { describe, expect, it } from "vitest";
import { modelMatchesQuery } from "./model-match.ts";

describe("modelMatchesQuery", () => {
  const model = { provider: "OpenRouter", id: "Anthropic/Claude-3.5-Sonnet" };

  it("matches a part of the id", () => {
    expect(modelMatchesQuery(model, "claude-3.5")).toBe(true);
  });

  it("matches a part of the provider", () => {
    expect(modelMatchesQuery(model, "router")).toBe(true);
  });

  it("matches regardless of the case of the model text", () => {
    expect(modelMatchesQuery(model, "sonnet")).toBe(true);
    expect(modelMatchesQuery(model, "openrouter")).toBe(true);
  });

  it("does not match text found in neither", () => {
    expect(modelMatchesQuery(model, "claude")).toBe(true);
    expect(modelMatchesQuery(model, "gemini")).toBe(false);
  });

  it("matches a part of the name or the label when the model carries them", () => {
    const local = { provider: "llama.cpp", id: "qwen3-8b", name: "Qwen3 8B", label: "hf cache" };
    expect(modelMatchesQuery(local, "qwen3 8")).toBe(true);
    expect(modelMatchesQuery(local, "cache")).toBe(true);
    expect(modelMatchesQuery(local, "preset")).toBe(false);
    expect(modelMatchesQuery(model, "cache")).toBe(false);
  });

  it("does not trim the query, as the picker does not", () => {
    expect(modelMatchesQuery(model, "sonnet")).toBe(true);
    expect(modelMatchesQuery(model, "sonnet ")).toBe(false);
  });
});
