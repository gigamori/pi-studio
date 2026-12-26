import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import {
  requiresToolCallId,
  supportsGoogleStrictToolSampling,
  usesGoogleThinkingLevel,
} from "@earendil-works/pi-ai/api/google-shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  API_OF_PROTOCOL,
  convertUpstream,
  EMITTED_APIS,
  isManagedProviderId,
  managedProviderId,
  originOf,
  type ConvertResult,
  type ModelsJsonModelEntry,
} from "./convert.ts";
import type {
  ModelsDevCatalog,
  ModelsDevEffort,
  ModelsDevV2Model,
  ModelsDevV2Provider,
} from "./normalize.ts";
import { validateEntry } from "./validate-entry.ts";

const catalog: ModelsDevCatalog = JSON.parse(
  fs.readFileSync(new URL("./fixtures/catalog-excerpt.json", import.meta.url), "utf-8"),
);

function convert(upstreamId: string): ConvertResult {
  return convertUpstream(upstreamId, catalog[upstreamId]!);
}

function converted(upstreamId: string) {
  const result = convert(upstreamId);
  if (result.kind !== "converted") throw new Error(`${upstreamId} did not convert`);
  return result;
}

function variant(
  upstreamId: string,
  modelId: string,
  change: (m: ModelsDevV2Model) => void,
): ReturnType<typeof convertUpstream> {
  const upstream = structuredClone(catalog[upstreamId]!);
  const model = Object.values(upstream.models!).find((m) => m.id === modelId)!;
  upstream.models = { [model.id]: model };
  change(model);
  return convertUpstream(upstreamId, upstream);
}

describe("convertUpstream", () => {
  it("converts a loopback upstream whose model ids contain '/'", () => {
    const r = converted("lmstudio");
    expect(r.providerId).toBe("models.dev/lmstudio");
    expect(r.entry.name).toBe("LMStudio");
    expect(r.entry.api).toBe("openai-completions");
    expect(r.entry.baseUrl).toBe("http://127.0.0.1:1234/v1");
    expect(r.entry.models.map((m) => m.id)).toEqual([
      "openai/gpt-oss-20b",
      "qwen/qwen3-30b-a3b-2507",
      "qwen/qwen3-coder-30b",
    ]);
    expect(r.origins).toEqual(["http://127.0.0.1:1234"]);
    expect(r.keyEnv).toEqual(["LMSTUDIO_API_KEY"]);
    expect(r.entry.models.some((m) => "api" in m || "baseUrl" in m)).toBe(false);
  });

  it("never writes an apiKey (D7) or any key beyond name, baseUrl, api and models", () => {
    for (const id of Object.keys(catalog)) {
      const r = convert(id);
      if (r.kind !== "converted") continue;
      expect(Object.keys(r.entry)).toEqual(["name", "baseUrl", "api", "models"]);
    }
  });

  it("maps the effort values of a model on a host that receives them", () => {
    const gptOss = converted("lmstudio").entry.models[0]!;
    expect(gptOss.reasoning).toBe(true);
    expect(gptOss.thinkingLevelMap).toEqual({
      off: null,
      minimal: null,
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: null,
      max: null,
    });
    const qwen = converted("powerspring").entry.models[0]!;
    expect(qwen.thinkingLevelMap).toEqual({
      off: "none",
      minimal: null,
      low: "low",
      medium: "medium",
      high: null,
      xhigh: "xhigh",
      max: null,
    });
    expect(converted("lmstudio").entry.models[1]!.thinkingLevelMap).toBeUndefined();
  });

  it("chooses chat-completions first, whatever recommended_api says (D9)", () => {
    const vivgrid = converted("vivgrid").entry;
    expect(vivgrid.api).toBe("openai-completions");
    expect(vivgrid.models.map((m) => m.id)).toEqual(["gpt-6-astra", "claude-fable-5"]);
    expect(vivgrid.models.some((m) => "api" in m)).toBe(false);
  });

  it("carries image input, cost tiers, limits and the max_tokens_field of the chosen API", () => {
    const astra = converted("vivgrid").entry.models[0]!;
    expect(astra.input).toEqual(["text", "image"]);
    expect(astra.cost.tiers?.length).toBeGreaterThan(0);
    expect(astra.cost.tiers![0]).toHaveProperty("inputTokensAbove");
    expect(astra.contextWindow).toBe(1050000);
    expect(astra.maxTokens).toBe(128000);
    expect(converted("stepfun").entry.models[0]!.compat).toEqual({ maxTokensField: "max_tokens" });
    expect(converted("lmstudio").entry.models[0]!.compat).toBeUndefined();
  });

  it("converts ids with '/' under a plain remote host", () => {
    const r = converted("chutes");
    expect(r.entry.models.map((m) => m.id)).toEqual([
      "orcarouter/Qwen3.8-27B-Uncensored-TEE",
      "deepseek-ai/DeepSeek-V4-Pro-0813",
    ]);
    expect(r.origins).toEqual(["https://llm.chutes.ai"]);
  });

  it("leaves out an upstream with no model to keep, and counts why", () => {
    const vertex = convert("google-vertex");
    expect(vertex.kind).toBe("empty");
    expect(vertex.skipped.noUsableApi).toBe(1);
    const cloudflare = convert("cloudflare-ai-gateway");
    expect(cloudflare.kind).toBe("empty");
    expect(cloudflare.skipped.noUsableApi).toBe(1);
    const umans = convert("umans-ai");
    expect(umans.kind).toBe("empty");
    expect(umans.skipped.deprecated).toBe(1);
    const helicone = convert("helicone");
    expect(helicone.kind).toBe("empty");
    expect(helicone.skipped.unsuitable).toBe(1);
  });

  it("strips a trailing /v1 from a messages base URL, and drops one it cannot strip", () => {
    const kept = variant("powerspring", "qwen3.8-27b", (m) => {
      delete m.api["chat-completions"];
    });
    expect(kept.kind).toBe("converted");
    if (kept.kind === "converted") {
      expect(kept.entry.api).toBe("anthropic-messages");
      expect(kept.entry.baseUrl).toBe("https://api.powerspring.eu");
    }
    const dropped = variant("powerspring", "qwen3.8-27b", (m) => {
      delete m.api["chat-completions"];
      m.api["messages"]!.base_url = "https://api.powerspring.eu/anthropic";
    });
    expect(dropped.kind).toBe("empty");
    expect(dropped.skipped.noUsableApi).toBe(1);
  });

  it("accepts https and loopback http only", () => {
    const remoteHttp = variant("chutes", "deepseek-ai/DeepSeek-V4-Pro-0813", (m) => {
      m.api["chat-completions"]!.base_url = "http://llm.chutes.ai/v1";
    });
    expect(remoteHttp.kind).toBe("empty");
    const localhost = variant("chutes", "deepseek-ai/DeepSeek-V4-Pro-0813", (m) => {
      m.api["chat-completions"]!.base_url = "http://localhost:8080/v1";
    });
    expect(localhost.kind).toBe("converted");
    const ipv6 = variant("chutes", "deepseek-ai/DeepSeek-V4-Pro-0813", (m) => {
      m.api["chat-completions"]!.base_url = "http://[::1]:8080/v1";
    });
    expect(ipv6.kind).toBe("converted");
    const notAUrl = variant("chutes", "deepseek-ai/DeepSeek-V4-Pro-0813", (m) => {
      m.api["chat-completions"]!.base_url = "not a url";
    });
    expect(notAUrl.kind).toBe("empty");
  });

  it("falls through to the next protocol when the first one has no usable base URL", () => {
    const r = variant("lmstudio", "qwen/qwen3-coder-30b", (m) => {
      m.api["chat-completions"]!.base_url = "http://example.invalid/v1";
    });
    expect(r.kind).toBe("converted");
    if (r.kind === "converted") expect(r.entry.api).toBe("openai-responses");
  });

  it("puts the most common api and base URL on the provider and the rest on the model", () => {
    const upstream = structuredClone(catalog["lmstudio"]!);
    const models = Object.values(upstream.models!);
    delete models[2]!.api["chat-completions"];
    models[2]!.api["responses"]!.base_url = "http://127.0.0.1:9999/v1";
    const r = convertUpstream("lmstudio", upstream);
    if (r.kind !== "converted") throw new Error("not converted");
    expect(r.entry.api).toBe("openai-completions");
    expect(r.entry.baseUrl).toBe("http://127.0.0.1:1234/v1");
    expect(r.entry.models[0]).not.toHaveProperty("api");
    expect(r.entry.models[2]).toMatchObject({
      api: "openai-responses",
      baseUrl: "http://127.0.0.1:9999/v1",
    });
    expect(r.origins).toEqual(["http://127.0.0.1:1234", "http://127.0.0.1:9999"]);
  });

  it("skips a malformed entry and a repeated id, and counts them", () => {
    const upstream = structuredClone(catalog["lmstudio"]!);
    const first = Object.values(upstream.models!)[0]!;
    (upstream.models as Record<string, unknown>)["broken"] = { id: 7 };
    (upstream.models as Record<string, unknown>)["again"] = structuredClone(first);
    const r = convertUpstream("lmstudio", upstream);
    if (r.kind !== "converted") throw new Error("not converted");
    expect(r.skipped).toMatchObject({ malformed: 1, duplicate: 1 });
    expect(r.entry.models).toHaveLength(3);
  });

  it("emits only the four api values it names", () => {
    expect(new Set(EMITTED_APIS)).toEqual(
      new Set([
        "openai-completions",
        "anthropic-messages",
        "openai-responses",
        "google-generative-ai",
      ]),
    );
    expect(Object.keys(API_OF_PROTOCOL)).toEqual([
      "chat-completions",
      "messages",
      "responses",
      "generate-content",
    ]);
    for (const id of Object.keys(catalog)) {
      const r = convert(id);
      if (r.kind !== "converted") continue;
      expect(EMITTED_APIS).toContain(r.entry.api);
      for (const m of r.entry.models)
        if (m.api !== undefined) expect(EMITTED_APIS).toContain(m.api);
    }
  });

  it("names managed providers by the models.dev/ prefix, not the extension's models-dev/", () => {
    expect(managedProviderId("nano-gpt")).toBe("models.dev/nano-gpt");
    expect(isManagedProviderId("models.dev/nano-gpt")).toBe(true);
    expect(isManagedProviderId("models-dev/nano-gpt")).toBe(false);
    expect(isManagedProviderId("models.dev")).toBe(false);
  });

  it("reads the origin of a URL", () => {
    expect(originOf("https://a.example/v1")).toBe("https://a.example");
    expect(originOf("http://127.0.0.1:1234/v1")).toBe("http://127.0.0.1:1234");
    expect(originOf("nope")).toBeUndefined();
  });
});

interface GoogleCompatFlags {
  thinkingConfig: "level" | "budget";
  requiresToolCallId: boolean;
  supportsStrictMode: boolean;
}

function googleUpstream(
  modelId: string,
  effort: ModelsDevEffort[] | undefined,
  protocol = "generate-content",
): ModelsDevV2Provider {
  const upstream = structuredClone(catalog["lmstudio"]!);
  const base = Object.values(upstream.models!)[0]!;
  const model: ModelsDevV2Model = {
    ...structuredClone(base),
    id: modelId,
    name: modelId,
    api: { [protocol]: { base_url: "https://models.example/v1beta" } },
  };
  model.capabilities.reasoning =
    effort === undefined ? { supported: true } : { supported: true, effort };
  upstream.models = { [modelId]: model };
  return upstream;
}

function googleConverted(
  modelId: string,
  effort: ModelsDevEffort[] | undefined,
  protocol = "generate-content",
) {
  const result = convertUpstream("google-test", googleUpstream(modelId, effort, protocol));
  if (result.kind !== "converted") throw new Error(`${modelId} did not convert`);
  return result;
}

function asGoogleModel(
  model: ModelsJsonModelEntry,
  withCompat: boolean,
): Model<"google-generative-ai"> {
  const copy: Record<string, unknown> = {
    ...model,
    api: "google-generative-ai",
    provider: "models.dev/google-test",
    baseUrl: "https://models.example/v1beta",
  };
  if (!withCompat) delete copy["compat"];
  return copy as unknown as Model<"google-generative-ai">;
}

describe("Google compat flags on a generate-content model", () => {
  const budget: GoogleCompatFlags = {
    thinkingConfig: "budget",
    requiresToolCallId: false,
    supportsStrictMode: false,
  };
  const level: GoogleCompatFlags = {
    thinkingConfig: "level",
    requiresToolCallId: false,
    supportsStrictMode: false,
  };
  const gemini3Level: GoogleCompatFlags = {
    thinkingConfig: "level",
    requiresToolCallId: true,
    supportsStrictMode: true,
  };
  const gemini3Budget: GoogleCompatFlags = {
    thinkingConfig: "budget",
    requiresToolCallId: true,
    supportsStrictMode: true,
  };
  const cases: {
    id: string;
    effort: ModelsDevEffort[] | undefined;
    compat: GoogleCompatFlags | undefined;
  }[] = [
    { id: "gemini-2.5-flash", effort: undefined, compat: budget },
    { id: "gemini-3.1-pro-preview", effort: ["low", "medium", "high"], compat: gemini3Level },
    {
      id: "gemini-helium",
      effort: ["minimal", "low", "medium", "high", "xhigh"],
      compat: gemini3Level,
    },
    { id: "gemini-helium", effort: undefined, compat: budget },
    { id: "gemma-4-31b-it", effort: undefined, compat: level },
    { id: "claude-fable-5", effort: ["low", "medium", "high"], compat: undefined },
    { id: "gpt-oss-120b", effort: ["low", "medium", "high"], compat: undefined },
    { id: "google/gemini-3.8-flash", effort: undefined, compat: gemini3Level },
    { id: "gemini-flash-latest", effort: undefined, compat: level },
    { id: "gemini-2.5-pro", effort: ["low", "medium", "high"], compat: budget },
    { id: "gemini-helium", effort: ["low", "medium", "high"], compat: gemini3Budget },
  ];

  it.each(cases)("writes the flags of $id with effort $effort", ({ id, effort, compat }) => {
    const model = googleConverted(id, effort).entry.models[0]!;
    expect(model.compat).toEqual(compat);
  });

  it("writes no Google flags on a model of another protocol", () => {
    const model = googleConverted(
      "gemini-3.1-pro-preview",
      ["low", "medium", "high"],
      "chat-completions",
    ).entry.models[0]!;
    expect(model.compat).toBeUndefined();
  });

  it("gives pi's request code the catalog's answers for a Gemini model without a version", () => {
    const model = googleConverted("gemini-helium", ["minimal", "low", "medium", "high", "xhigh"])
      .entry.models[0]!;
    const withFlags = asGoogleModel(model, true);
    expect(usesGoogleThinkingLevel(withFlags)).toBe(true);
    expect(requiresToolCallId(withFlags)).toBe(true);
    expect(supportsGoogleStrictToolSampling(withFlags)).toBe(true);
    const withoutFlags = asGoogleModel(model, false);
    expect(usesGoogleThinkingLevel(withoutFlags)).toBe(false);
    expect(requiresToolCallId(withoutFlags)).toBe(false);
    expect(supportsGoogleStrictToolSampling(withoutFlags)).toBe(false);
  });

  it("leaves pi's answers for a versioned Gemini model as the model id gives them", () => {
    const model = googleConverted("gemini-3.1-pro-preview", ["low", "medium", "high"]).entry
      .models[0]!;
    for (const withCompat of [true, false]) {
      const google = asGoogleModel(model, withCompat);
      expect(usesGoogleThinkingLevel(google)).toBe(true);
      expect(requiresToolCallId(google)).toBe(true);
      expect(supportsGoogleStrictToolSampling(google)).toBe(true);
    }
  });
});

describe("validateEntry (pi's own validation of the entry to write)", () => {
  let tmpRoot: string;
  let agentDir: string;
  let savedAgentDir: string | undefined;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-mdi-test-"));
    agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-mdi-agent-"));
    savedAgentDir = process.env["PI_CODING_AGENT_DIR"];
    process.env["PI_CODING_AGENT_DIR"] = agentDir;
  });
  afterEach(() => {
    if (savedAgentDir === undefined) delete process.env["PI_CODING_AGENT_DIR"];
    else process.env["PI_CODING_AGENT_DIR"] = savedAgentDir;
    vi.unstubAllGlobals();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(agentDir, { recursive: true, force: true });
  });

  it("passes every entry the fixture converts to", async () => {
    let checked = 0;
    for (const id of Object.keys(catalog)) {
      const r = convert(id);
      if (r.kind !== "converted") continue;
      expect(await validateEntry(r.providerId, r.entry, tmpRoot)).toBeUndefined();
      checked++;
    }
    expect(checked).toBe(6);
  });

  it("rejects an entry that fails the schema (control: contextWindow 0)", async () => {
    const r = converted("lmstudio");
    const broken = structuredClone(r.entry);
    broken.models[0]!.contextWindow = 0;
    const error = await validateEntry(r.providerId, broken, tmpRoot);
    expect(error).toBeDefined();
    expect(error).toContain("contextWindow");
  });

  it("rejects a model with no api and base URL to fall back on (control: composition)", async () => {
    const r = converted("lmstudio");
    const broken = structuredClone(r.entry) as unknown as Record<string, unknown>;
    delete broken["api"];
    delete broken["baseUrl"];
    const error = await validateEntry(r.providerId, broken, tmpRoot);
    expect(error).toBeDefined();
    expect(error).toContain(r.providerId);
  });

  it("passes a converted Google entry that carries the compat flags", async () => {
    const r = googleConverted("gemini-helium", ["minimal", "low", "medium", "high", "xhigh"]);
    expect(r.entry.models[0]!.compat).toBeDefined();
    expect(await validateEntry(r.providerId, r.entry, tmpRoot)).toBeUndefined();
  });

  it("rejects a Google entry whose thinkingConfig is not a value pi knows (control)", async () => {
    const r = googleConverted("gemini-helium", ["minimal", "low", "medium", "high", "xhigh"]);
    const broken = structuredClone(r.entry);
    (broken.models[0]!.compat as unknown as Record<string, unknown>)["thinkingConfig"] = "bogus";
    const error = await validateEntry(r.providerId, broken, tmpRoot);
    expect(error).toBeDefined();
    expect(error).toContain("thinkingConfig");
  });

  it("does not write outside its temporary directory, and does not use the network", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("no network")));
    vi.stubGlobal("fetch", fetchSpy);
    const r = converted("lmstudio");
    expect(await validateEntry(r.providerId, r.entry, tmpRoot)).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(fs.readdirSync(agentDir)).toEqual([]);
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });
});
