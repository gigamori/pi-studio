import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkCodexWrite,
  classifyCandidates,
  DEFAULT_EXCLUDE_PATTERNS,
  isExcluded,
  listCodexCandidates,
  loadBuiltinCodex,
  normalizeExcludePatterns,
  planCodexWrite,
  type BuiltinModel,
  type CodexCandidate,
} from "./codex-models.ts";
import type { ModelsDevV2Provider } from "./normalize.ts";

const upstream: ModelsDevV2Provider = JSON.parse(
  fs.readFileSync(new URL("./fixtures/openai-excerpt.json", import.meta.url), "utf-8"),
);

const NEW_ID = "zz-codex-new";

function candidates(patterns: readonly string[] = []): CodexCandidate[] {
  return listCodexCandidates(upstream, patterns).candidates;
}

function candidate(id: string): CodexCandidate {
  const found = candidates().find((c) => c.id === id);
  if (!found) throw new Error(`${id} is not a candidate`);
  return found;
}

function pickBuiltinCandidate(builtin: readonly BuiltinModel[]): CodexCandidate {
  const ids = new Set(builtin.map((m) => m.id));
  const found = candidates().find((c) => ids.has(c.id));
  if (!found) {
    throw new Error(
      "No candidate of fixtures/openai-excerpt.json is in pi's openai-codex catalog: update the fixture.",
    );
  }
  return found;
}

function builtinModel(id: string, contextWindow: number): BuiltinModel {
  return {
    id,
    api: "openai-codex-responses",
    baseUrl: "https://chatgpt.com/backend-api",
    contextWindow,
  };
}

describe("exclusion setting (C6)", () => {
  it("matches by case-insensitive substring of the model id", () => {
    expect(isExcluded("gpt-audio-1.5", ["audio"])).toBe(true);
    expect(isExcluded("gpt-6.2-sol-healthcare", ["HEALTHCARE"])).toBe(true);
    expect(isExcluded(NEW_ID, DEFAULT_EXCLUDE_PATTERNS)).toBe(false);
  });

  it("matches nothing for an empty list and ignores an empty string", () => {
    expect(isExcluded("gpt-audio-1.5", [])).toBe(false);
    expect(isExcluded("gpt-audio-1.5", [""])).toBe(false);
  });

  it("reads the setting as a list of non-empty strings, else the default", () => {
    expect(normalizeExcludePatterns(undefined)).toEqual([...DEFAULT_EXCLUDE_PATTERNS]);
    expect(normalizeExcludePatterns("audio")).toEqual([...DEFAULT_EXCLUDE_PATTERNS]);
    expect(normalizeExcludePatterns([])).toEqual([]);
    expect(normalizeExcludePatterns(["x", "", 1, null, "y"])).toEqual(["x", "y"]);
  });

  it("the default list is healthcare, cyber and audio", () => {
    expect(DEFAULT_EXCLUDE_PATTERNS).toEqual(["healthcare", "cyber", "audio"]);
  });
});

describe("listCodexCandidates", () => {
  it("guards the fixture: it holds an own __proto__ model", () => {
    expect(Object.keys(upstream.models!)).toContain("__proto__");
  });

  it("offers chat, tool-call, non-deprecated models served on responses", () => {
    const ids = candidates().map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining([NEW_ID, "gpt-6-sol", "gpt-5.6-sol"]));
    expect(ids).not.toContain("gpt-4.1");
    expect(ids).not.toContain("omni-moderation-latest");
    expect(ids).not.toContain("gpt-image-2.6-flare");
  });

  it("never offers an id of __proto__", () => {
    expect(candidates().map((c) => c.id)).not.toContain("__proto__");
  });

  it("C9: leaves out a model without a responses protocol, even when nothing is excluded", () => {
    expect(candidates([]).map((c) => c.id)).not.toContain("gpt-audio-1.5");
  });

  it("C9 control: the same model is offered once it is served on responses", () => {
    const changed = structuredClone(upstream);
    const model = changed.models!["gpt-audio-1.5"]!;
    model.api = { ...model.api, responses: { base_url: "https://api.openai.com/v1" } };
    expect(listCodexCandidates(changed, []).candidates.map((c) => c.id)).toContain("gpt-audio-1.5");
    const withDefault = listCodexCandidates(changed, DEFAULT_EXCLUDE_PATTERNS);
    expect(withDefault.candidates.map((c) => c.id)).not.toContain("gpt-audio-1.5");
    expect(withDefault.excluded).toContain("gpt-audio-1.5");
  });

  it("C6: the default setting removes healthcare models and reports them; an empty list keeps all", () => {
    const withDefault = listCodexCandidates(upstream, DEFAULT_EXCLUDE_PATTERNS);
    expect(withDefault.excluded).toEqual(["gpt-6.2-sol-healthcare"]);
    expect(withDefault.candidates.map((c) => c.id)).toContain(NEW_ID);
    const none = listCodexCandidates(upstream, []);
    expect(none.excluded).toEqual([]);
    expect(none.candidates.length).toBe(withDefault.candidates.length + 1);
  });

  it("C3: the context window is models.dev's limit.context", () => {
    const source = upstream.models![NEW_ID]!;
    expect(candidate(NEW_ID).contextWindow).toBe(source.limit?.context);
    expect(candidate("gpt-6-sol").contextWindow).toBe(
      upstream.models!["gpt-6-sol"]!.limit?.context,
    );
  });

  it("C4: an entry carries no api, baseUrl, compat or inputLimits", () => {
    for (const c of candidates()) {
      for (const key of ["api", "baseUrl", "compat", "inputLimits"]) {
        expect(key in c.entry, `${c.id}.${key}`).toBe(false);
      }
      expect(c.entry.id).toBe(c.id);
      expect(c.entry.contextWindow).toBe(c.contextWindow);
    }
  });
});

describe("classifyCandidates (C1)", () => {
  const builtin = [builtinModel("gpt-6-sol", 272000), builtinModel("gpt-5.6-sol", 1050000)];
  const all = candidates();
  const row = (provider: Record<string, unknown> | undefined, id: string) =>
    classifyCandidates(all, provider, builtin).find((r) => r.candidate.id === id)!;

  it("a model pi does not have is new and checked", () => {
    const r = row(undefined, NEW_ID);
    expect(r).toMatchObject({ state: "new", checked: true });
  });

  it("a built-in model with another context window is builtin and checked", () => {
    const r = row(undefined, "gpt-6-sol");
    expect(r).toMatchObject({ state: "builtin", checked: true, currentContextWindow: 272000 });
  });

  it("a built-in model that already has models.dev's value is unchanged and unchecked", () => {
    const r = row(undefined, "gpt-5.6-sol");
    expect(r).toMatchObject({ state: "unchanged", checked: false });
  });

  it("a model with an entry in models is existing and unchecked", () => {
    const r = row({ models: [{ id: NEW_ID, contextWindow: 5 }] }, NEW_ID);
    expect(r).toMatchObject({ state: "existing", checked: false, currentContextWindow: 5 });
  });

  it("a model with an override is existing and unchecked", () => {
    const r = row({ modelOverrides: { "gpt-6-sol": { contextWindow: 9 } } }, "gpt-6-sol");
    expect(r).toMatchObject({ state: "existing", checked: false, currentContextWindow: 9 });
  });

  it("an entry that already holds what would be written is unchanged", () => {
    const fresh = candidate(NEW_ID);
    const r = row({ models: [{ ...fresh.entry }] }, NEW_ID);
    expect(r.state).toBe("unchanged");
    const o = row(
      { modelOverrides: { "gpt-6-sol": { contextWindow: candidate("gpt-6-sol").contextWindow } } },
      "gpt-6-sol",
    );
    expect(o.state).toBe("unchanged");
  });
});

describe("planCodexWrite (C5, C7)", () => {
  const builtin = [builtinModel("gpt-6-sol", 272000), builtinModel("gpt-5.6-sol", 500000)];
  const sol = candidate("gpt-6-sol");
  const fresh = candidate(NEW_ID);

  it("C7: a built-in id gets an override of contextWindow only and loses its models entry", () => {
    const existing = {
      baseUrl: "https://proxy.example/v1",
      apiKey: "k",
      headers: { a: "b" },
      models: [
        { id: "other", name: "Other" },
        { id: "gpt-6-sol", name: "Sol", compat: { x: 1 }, contextWindow: 1 },
      ],
      modelOverrides: { untouched: { contextWindow: 7 } },
    };
    const plan = planCodexWrite(existing, [sol], builtin);
    expect(plan.identical).toBe(false);
    expect(plan.next["models"]).toEqual([{ id: "other", name: "Other" }]);
    expect(plan.next["modelOverrides"]).toEqual({
      untouched: { contextWindow: 7 },
      "gpt-6-sol": { contextWindow: sol.contextWindow },
    });
    expect(plan.next["baseUrl"]).toBe("https://proxy.example/v1");
    expect(plan.next["apiKey"]).toBe("k");
    expect(plan.next["headers"]).toEqual({ a: "b" });
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]).toMatchObject({
      id: "gpt-6-sol",
      target: "modelOverrides",
      removesModelEntry: true,
      contextAfter: sol.contextWindow,
    });
    expect(plan.rows[0]!.droppedKeys).toEqual(
      expect.arrayContaining(["models.compat", "models.name"]),
    );
    expect(existing.models).toHaveLength(2);
  });

  it("C0d: an existing override is replaced, not merged", () => {
    const existing = {
      modelOverrides: { "gpt-6-sol": { contextWindow: 1, cost: { input: 3 } } },
    };
    const plan = planCodexWrite(existing, [sol], builtin);
    expect(plan.next["modelOverrides"]).toEqual({
      "gpt-6-sol": { contextWindow: sol.contextWindow },
    });
    expect(plan.rows[0]).toMatchObject({ action: "replace", contextBefore: 1 });
    expect(plan.rows[0]!.droppedKeys).toEqual(["modelOverrides.cost"]);
  });

  it("C7: a model pi lacks is appended to models and loses its override", () => {
    const existing = {
      models: [{ id: "other", name: "Other" }],
      modelOverrides: { [NEW_ID]: { cost: { input: 1 } }, keep: { contextWindow: 2 } },
    };
    const plan = planCodexWrite(existing, [fresh], builtin);
    expect(plan.next["models"]).toEqual([{ id: "other", name: "Other" }, fresh.entry]);
    expect(plan.next["modelOverrides"]).toEqual({ keep: { contextWindow: 2 } });
    expect(plan.rows[0]).toMatchObject({ target: "models", action: "add" });
    expect(plan.rows[0]!.droppedKeys).toEqual(["modelOverrides.cost"]);
  });

  it("C7: an existing models entry is replaced in place, and its extra keys are reported", () => {
    const existing = {
      models: [
        { id: "a" },
        { id: NEW_ID, name: "Mine", api: "openai-completions", baseUrl: "https://x" },
        { id: "b" },
      ],
    };
    const plan = planCodexWrite(existing, [fresh], builtin);
    const models = plan.next["models"] as Array<Record<string, unknown>>;
    expect(models.map((m) => m["id"])).toEqual(["a", NEW_ID, "b"]);
    expect(models[1]).toEqual(fresh.entry);
    expect(plan.rows[0]!.action).toBe("replace");
    expect(plan.rows[0]!.droppedKeys).toEqual(
      expect.arrayContaining(["models.api", "models.baseUrl"]),
    );
  });

  it("leaves an id that was not chosen alone, and writes nothing for what would not change", () => {
    const existing = {
      models: [{ ...fresh.entry }],
      modelOverrides: { "gpt-6-sol": { contextWindow: sol.contextWindow } },
    };
    const plan = planCodexWrite(existing, [sol, fresh], builtin);
    expect(plan.identical).toBe(true);
    expect(plan.rows).toEqual([]);
    expect(plan.next).toEqual(existing);
  });

  it("writes a provider that did not exist, with no api or baseUrl", () => {
    const plan = planCodexWrite(undefined, [sol, fresh], builtin);
    expect(Object.keys(plan.next).sort()).toEqual(["modelOverrides", "models"]);
    expect(plan.rows.map((r) => r.id)).toEqual(["gpt-6-sol", NEW_ID]);
  });

  it("removes a models list that the write emptied", () => {
    const plan = planCodexWrite(
      { models: [{ id: "gpt-6-sol" }], baseUrl: "https://p/v1" },
      [sol],
      builtin,
    );
    expect("models" in plan.next).toBe(false);
    expect(plan.next["baseUrl"]).toBe("https://p/v1");
  });

  it("builds overrides on a null prototype and writes them as plain JSON", () => {
    const plan = planCodexWrite(undefined, [sol], builtin);
    const overrides = plan.next["modelOverrides"] as object;
    expect(Object.getPrototypeOf(overrides)).toBeNull();
    expect(JSON.parse(JSON.stringify(plan.next))).toEqual({
      modelOverrides: { "gpt-6-sol": { contextWindow: sol.contextWindow } },
    });
  });

  it("chosen twice counts once", () => {
    const plan = planCodexWrite(undefined, [fresh, fresh], builtin);
    expect(plan.rows).toHaveLength(1);
    expect((plan.next["models"] as unknown[]).length).toBe(1);
  });
});

describe("pi's built-in Codex and the check before a write", () => {
  let tmpRoot: string;
  let builtin: BuiltinModel[];
  let builtinCandidate: CodexCandidate;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "codex-models-test-"));
    builtin = await loadBuiltinCodex({ tmpRoot });
    builtinCandidate = pickBuiltinCandidate(builtin);
  });

  afterAll(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("loads the models pi ships, with the Codex api and destination", () => {
    expect(builtin.length).toBeGreaterThan(0);
    for (const m of builtin) {
      expect(m.api, m.id).toBe("openai-codex-responses");
      expect(new URL(m.baseUrl).origin, m.id).toBe("https://chatgpt.com");
    }
  });

  it("does not count an id that models.json alone would add", () => {
    expect(builtin.map((m) => m.id)).not.toContain("zz-models-json-only");
  });

  it("counts an id that only the stored layer has (the ids pi.dev distributes)", async () => {
    const base = builtin[0]!;
    const stored = {
      "openai-codex": {
        models: [
          {
            id: "zz-store-only",
            name: "Store only",
            provider: "openai-codex",
            api: base.api,
            baseUrl: base.baseUrl,
            reasoning: true,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 123456,
            maxTokens: 1000,
          },
        ],
        lastModified: Date.now() + 86_400_000,
        checkedAt: Date.now(),
      },
    };
    const storePath = path.join(tmpRoot, "models-store.json");
    fs.writeFileSync(storePath, JSON.stringify(stored), "utf-8");
    const withStore = await loadBuiltinCodex({ storePath, tmpRoot });
    expect(withStore.map((m) => m.id)).toContain("zz-store-only");
    expect(builtin.map((m) => m.id)).not.toContain("zz-store-only");
  });

  const fresh = () => candidate(NEW_ID);

  function check(
    entry: Record<string, unknown>,
    expected: Array<{ id: string; contextWindow: number }>,
  ) {
    return checkCodexWrite(entry, expected, builtin, { tmpRoot });
  }

  it("accepts what the plan writes", async () => {
    const sol = builtinCandidate;
    const plan = planCodexWrite(undefined, [sol, fresh()], builtin);
    expect(
      await check(plan.next, [
        { id: sol.id, contextWindow: sol.contextWindow },
        { id: fresh().id, contextWindow: fresh().contextWindow },
      ]),
    ).toBeUndefined();
  });

  it("rejects a model whose api is not the Codex's", async () => {
    const entry = {
      models: [
        { ...fresh().entry, api: "openai-completions", baseUrl: "https://api.openai.com/v1" },
      ],
    };
    const reason = await check(entry, [{ id: fresh().id, contextWindow: fresh().contextWindow }]);
    expect(reason).toMatch(/api "openai-completions"/);
  });

  it("rejects a provider that sends to another origin, even when the api is the Codex's", async () => {
    const entry = { baseUrl: "https://elsewhere.example/v1", models: [fresh().entry] };
    const reason = await check(entry, [{ id: fresh().id, contextWindow: fresh().contextWindow }]);
    expect(reason).toMatch(/would send requests to https:\/\/elsewhere\.example/);
  });

  it("rejects a new id that inherits openai-completions from an earlier model", async () => {
    const entry = {
      models: [
        {
          ...fresh().entry,
          id: "zz-first",
          api: "openai-completions",
          baseUrl: "https://first.example/v1",
        },
        fresh().entry,
      ],
    };
    const reason = await check(entry, [{ id: fresh().id, contextWindow: fresh().contextWindow }]);
    expect(reason).toMatch(/api "openai-completions"/);
  });

  it("rejects an override whose id matches no model (pi drops it silently)", async () => {
    const entry = { modelOverrides: { "zz-no-such-model": { contextWindow: 5 } } };
    const reason = await check(entry, [{ id: "zz-no-such-model", contextWindow: 5 }]);
    expect(reason).toMatch(/does not resolve/);
  });

  it("rejects a context window that resolves to something else", async () => {
    const sol = builtinCandidate;
    const plan = planCodexWrite(undefined, [sol], builtin);
    const reason = await check(plan.next, [{ id: sol.id, contextWindow: sol.contextWindow + 1 }]);
    expect(reason).toMatch(/context window/);
  });

  it("rejects an entry pi reports an error for", async () => {
    const reason = await check({ models: "not a list" }, [{ id: "gpt-6-sol", contextWindow: 1 }]);
    expect(reason).toMatch(/Invalid models\.json schema/);
  });
});
