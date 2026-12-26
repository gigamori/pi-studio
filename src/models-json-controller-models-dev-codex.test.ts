import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  window: {
    showErrorMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
  },
}));

import { ModelsJsonController, type ModelsJsonHost } from "./models-json-controller.ts";
import { listCodexCandidates, loadBuiltinCodex } from "./models-dev-import/codex-models.ts";
import type { ModelsDevCatalog, ModelsDevV2Provider } from "./models-dev-import/normalize.ts";
import type { ViewBoundMsg } from "./webview/protocol.ts";

function readFixture(name: string) {
  return JSON.parse(
    fs.readFileSync(new URL(`./models-dev-import/fixtures/${name}`, import.meta.url), "utf-8"),
  );
}

const excerpt: ModelsDevCatalog = {
  ...readFixture("catalog-excerpt.json"),
  openai: readFixture("openai-excerpt.json"),
};

type Msg<K extends ViewBoundMsg["kind"]> = Extract<ViewBoundMsg, { kind: K }>;

const DEFAULT_EXCLUDE = ["healthcare", "cyber", "audio"];

const NEW_ID = "zz-codex-new";

const EXISTING_ID = "gpt-5.6-sol";

let builtinId: string;

beforeAll(async () => {
  const builtin = await loadBuiltinCodex();
  const { candidates } = listCodexCandidates(
    excerpt["openai"] as ModelsDevV2Provider,
    DEFAULT_EXCLUDE,
  );
  const found = candidates.find(
    (c) =>
      c.id !== EXISTING_ID &&
      builtin.some((m) => m.id === c.id && m.contextWindow !== c.contextWindow),
  );
  if (!found) {
    throw new Error(
      "No candidate of fixtures/openai-excerpt.json is in pi's openai-codex catalog with another context window: update the fixture.",
    );
  }
  builtinId = found.id;
});

describe("ModelsJsonController: models.dev models addition (openai -> openai-codex)", () => {
  let dir: string;
  let tmpRoot: string;
  let modelsPath: string;
  let events: ViewBoundMsg[];
  let enabled: boolean;
  let busy: boolean;
  let exclude: unknown;
  let catalog: ModelsDevCatalog;
  let refreshModelList: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-mdi-codex-"));
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-mdi-codex-tmp-"));
    modelsPath = path.join(dir, "models.json");
    events = [];
    enabled = true;
    busy = false;
    exclude = DEFAULT_EXCLUDE;
    catalog = structuredClone(excerpt);
    refreshModelList = vi.fn().mockResolvedValue(undefined);
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const fakeFetch = (async () =>
    new Response(JSON.stringify(catalog), {
      headers: { etag: 'W/"t"' },
    })) as unknown as typeof fetch;

  const runtime = () => ({
    getError: () => undefined,
    getProviders: () => [],
    getProvider: () => undefined,
    getModels: () => [],
    getRegisteredProviderIds: () => [] as string[],
    refresh: () => Promise.resolve({ aborted: false, errors: new Map() }),
  });

  const makeController = () =>
    new ModelsJsonController(
      {
        postEvent: (_t: unknown, e: ViewBoundMsg) => events.push(e),
        activeEntry: undefined,
        sessionRegistry: undefined,
        workspaceState: undefined,
        pushState: () => {},
        pushMessages: () => {},
        pushTabs: () => {},
        get modelRuntime() {
          return runtime() as never;
        },
        get activeSession() {
          return undefined as never;
        },
        isSessionBusy: () => busy,
        isModelsDevImportEnabled: () => enabled,
        modelsDevImportExclude: () => exclude,
        refreshModelList,
        refreshAuthStatus: vi.fn().mockResolvedValue(undefined),
      } as unknown as ModelsJsonHost,
      modelsPath,
      { fetch: fakeFetch, tmpRoot },
    );

  const writeModels = (config: unknown) =>
    fs.writeFileSync(modelsPath, JSON.stringify(config, null, 2));
  const readModels = () => JSON.parse(fs.readFileSync(modelsPath, "utf-8"));
  const fileText = () =>
    fs.existsSync(modelsPath) ? fs.readFileSync(modelsPath, "utf-8") : undefined;
  const last = <K extends ViewBoundMsg["kind"]>(kind: K): Msg<K> => {
    const found = events.filter((e) => e.kind === kind).at(-1);
    if (!found) throw new Error(`no ${kind} was posted`);
    return found as Msg<K>;
  };
  const count = (kind: ViewBoundMsg["kind"]) => events.filter((e) => e.kind === kind).length;

  const modelsPreview = async (c: ModelsJsonController, ids: string[]) => {
    await c.selectModelsDevModels("openai", ids);
    const msg = last("models_dev_preview");
    if (msg.plan.mode !== "models") throw new Error("expected the plan of a models addition");
    return { token: msg.token, plan: msg.plan };
  };

  const contextOf = (id: string) =>
    (catalog["openai"]!.models![id]!.limit as { context: number }).context;

  describe("the list and the candidates", () => {
    it("marks only the openai upstream as one models can be added from", async () => {
      await makeController().openModelsDev();
      const byId = Object.fromEntries(last("models_dev_catalog").upstreams!.map((u) => [u.id, u]));
      expect(byId["openai"]?.addModelsTo).toBe("openai-codex");
      expect(byId["lmstudio"]?.addModelsTo).toBeUndefined();
    });

    it("offers the candidates with their states and the check marks of the default", async () => {
      writeModels({
        providers: { "openai-codex": { models: [{ id: EXISTING_ID, name: "mine" }] } },
      });
      await makeController().openModelsDevModels("openai");
      const msg = last("models_dev_models");
      expect(msg.error).toBeUndefined();
      const rows = Object.fromEntries(msg.rows!.map((r) => [r.id, r]));
      expect(rows[NEW_ID]).toMatchObject({ state: "new", checked: true });
      expect(rows[builtinId]).toMatchObject({ state: "builtin", checked: true });
      expect(rows[EXISTING_ID]).toMatchObject({ state: "existing", checked: false });
      expect(rows[builtinId]!.contextWindow).toBe(contextOf(builtinId));
      expect(rows[builtinId]!.currentContextWindow).toBeGreaterThan(0);
      expect(Object.keys(rows)).not.toContain("gpt-audio-1.5");
      expect(Object.keys(rows)).not.toContain("gpt-6.2-sol-healthcare");
      expect(Object.keys(rows)).not.toContain("gpt-4.1");
      expect(msg.excluded).toEqual(["gpt-6.2-sol-healthcare"]);
    });

    it("an empty exclusion list offers the healthcare model", async () => {
      exclude = [];
      await makeController().openModelsDevModels("openai");
      expect(last("models_dev_models").rows!.map((r) => r.id)).toContain("gpt-6.2-sol-healthcare");
    });

    it("refuses an upstream that is not in the table, and the import being off", async () => {
      const c = makeController();
      await c.openModelsDevModels("lmstudio");
      expect(last("models_dev_models").error).toMatch(/cannot be added/);
      await c.openModelsDevModels("__proto__");
      expect(last("models_dev_models").error).toMatch(/cannot be added/);
      enabled = false;
      await c.openModelsDevModels("openai");
      expect(last("models_dev_models").error).toMatch(/off/);
    });
  });

  describe("the confirmation and the write", () => {
    it("writes an override for a built-in model and an entry for a new one, and nothing else", async () => {
      writeModels({
        providers: {
          other: { baseUrl: "http://a", api: "openai-completions", models: [{ id: "x" }] },
          "openai-codex": { headers: { "X-Mine": "1" }, models: [{ id: "keep-me" }] },
        },
      });
      const c = makeController();
      const before = fileText();
      const { token, plan } = await modelsPreview(c, [builtinId, NEW_ID]);
      expect(fileText()).toBe(before);
      expect(plan.providerId).toBe("openai-codex");
      expect(plan.origins).toEqual(["https://chatgpt.com"]);
      expect(plan.rows.map((r) => [r.id, r.target])).toEqual([
        [builtinId, "modelOverrides"],
        [NEW_ID, "models"],
      ]);

      await c.confirmModelsDev(token, true);
      await c.pendingReflection;
      const file = readModels();
      expect(last("models_dev_result")).toMatchObject({ ok: true, providerId: "openai-codex" });
      expect(file.providers["other"]).toEqual({
        baseUrl: "http://a",
        api: "openai-completions",
        models: [{ id: "x" }],
      });
      const codex = file.providers["openai-codex"];
      expect(codex.headers).toEqual({ "X-Mine": "1" });
      expect(codex.baseUrl).toBeUndefined();
      expect(codex.api).toBeUndefined();
      expect(codex.models.map((m: { id: string }) => m.id)).toEqual(["keep-me", NEW_ID]);
      expect(codex.models[1].contextWindow).toBe(contextOf(NEW_ID));
      expect("api" in codex.models[1] || "baseUrl" in codex.models[1]).toBe(false);
      expect(codex.modelOverrides).toEqual({
        [builtinId]: { contextWindow: contextOf(builtinId) },
      });
      const lists = events.filter((e) => e.kind === "providers_list");
      expect(lists.some((e) => e.rebuild === true)).toBe(true);
      expect(refreshModelList).toHaveBeenCalled();
    });

    it("replaces a hand-written entry of a built-in id by an override (C5)", async () => {
      writeModels({
        providers: {
          "openai-codex": {
            models: [
              { id: builtinId, name: "mine", api: "openai-completions", baseUrl: "http://x" },
            ],
            modelOverrides: {
              [builtinId]: { cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } },
            },
          },
        },
      });
      const c = makeController();
      const { token, plan } = await modelsPreview(c, [builtinId]);
      expect(plan.rows[0]).toMatchObject({ removesModelEntry: true });
      expect(plan.rows[0]!.droppedKeys).toEqual(
        expect.arrayContaining(["models.api", "models.baseUrl", "modelOverrides.cost"]),
      );
      await c.confirmModelsDev(token, true);
      await c.pendingReflection;
      const codex = readModels().providers["openai-codex"];
      expect(codex.models).toBeUndefined();
      expect(codex.modelOverrides).toEqual({
        [builtinId]: { contextWindow: contextOf(builtinId) },
      });
    });

    it("says so and writes nothing when the chosen ids are already as they would be written", async () => {
      writeModels({
        providers: {
          "openai-codex": {
            modelOverrides: { [builtinId]: { contextWindow: contextOf(builtinId) } },
          },
        },
      });
      const before = fileText();
      const c = makeController();
      await c.selectModelsDevModels("openai", [builtinId]);
      expect(last("models_dev_result")).toMatchObject({ ok: true });
      expect(last("models_dev_result").message).toMatch(/already has/);
      expect(count("models_dev_preview")).toBe(0);
      expect(fileText()).toBe(before);
    });
  });

  describe("trust boundary", () => {
    it("rejects the whole selection when one id is not a candidate", async () => {
      const c = makeController();
      for (const bad of [
        "gpt-audio-1.5",
        "gpt-6.2-sol-healthcare",
        "gpt-4.1",
        "__proto__",
        "nope",
      ]) {
        events = [];
        await c.selectModelsDevModels("openai", [NEW_ID, bad]);
        expect(last("models_dev_result"), bad).toMatchObject({ ok: false });
        expect(last("models_dev_result").message, bad).toMatch(/not among the candidates/);
        expect(count("models_dev_preview"), bad).toBe(0);
      }
      expect(fileText()).toBeUndefined();
    });

    it("control: the same ids are accepted once the exclusion setting no longer holds them back", async () => {
      const c = makeController();
      await c.selectModelsDevModels("openai", ["gpt-6.2-sol-healthcare"]);
      expect(last("models_dev_result")).toMatchObject({ ok: false });
      exclude = [];
      await c.selectModelsDevModels("openai", ["gpt-6.2-sol-healthcare"]);
      expect(count("models_dev_preview")).toBe(1);
    });

    it("rejects a selection with no id, an upstream outside the table, and a duplicate counts once", async () => {
      const c = makeController();
      await c.selectModelsDevModels("openai", []);
      expect(last("models_dev_result").message).toMatch(/No model was chosen/);
      await c.selectModelsDevModels("lmstudio", ["x"]);
      expect(last("models_dev_result").message).toMatch(/cannot be added/);
      const { plan } = await modelsPreview(c, [NEW_ID, NEW_ID]);
      expect(plan.rows).toHaveLength(1);
    });

    it("refuses what pi would not resolve as the built-in Codex (another destination)", async () => {
      writeModels({ providers: { "openai-codex": { baseUrl: "https://elsewhere.example/v1" } } });
      const before = fileText();
      const c = makeController();
      await c.selectModelsDevModels("openai", [NEW_ID]);
      expect(last("models_dev_result")).toMatchObject({ ok: false });
      expect(last("models_dev_result").message).toMatch(/elsewhere\.example/);
      expect(count("models_dev_preview")).toBe(0);
      expect(fileText()).toBe(before);
    });
  });

  describe("does not write", () => {
    const writesWhenNormal = async (c: ModelsJsonController) => {
      const { token } = await modelsPreview(c, [NEW_ID]);
      await c.confirmModelsDev(token, true);
      await c.pendingReflection;
      return readModels().providers["openai-codex"]?.models?.[0]?.id === NEW_ID;
    };

    it("a declined confirmation", async () => {
      const c = makeController();
      const { token } = await modelsPreview(c, [NEW_ID]);
      await c.confirmModelsDev(token, false);
      expect(fileText()).toBeUndefined();
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("a token that is not the current one, and after release", async () => {
      const c = makeController();
      const { token } = await modelsPreview(c, [NEW_ID]);
      await c.confirmModelsDev("not-the-token", true);
      expect(last("models_dev_result")).toMatchObject({ ok: false });
      c.releaseModelsDev();
      await c.confirmModelsDev(token, true);
      expect(last("models_dev_result").message).toMatch(/no longer current/);
      expect(fileText()).toBeUndefined();
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("models.json changed after the preview", async () => {
      writeModels({ providers: { other: { baseUrl: "http://a" } } });
      const c = makeController();
      const { token } = await modelsPreview(c, [NEW_ID]);
      writeModels({ providers: { other: { baseUrl: "http://b" } } });
      const changed = fileText();
      await c.confirmModelsDev(token, true);
      expect(last("models_dev_result").message).toMatch(/changed after the preview/);
      expect(fileText()).toBe(changed);
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("the session is streaming (at the start and at the confirmation)", async () => {
      const c = makeController();
      busy = true;
      await c.selectModelsDevModels("openai", [NEW_ID]);
      expect(last("models_dev_result").message).toMatch(/streaming/);
      busy = false;
      const { token } = await modelsPreview(c, [NEW_ID]);
      busy = true;
      await c.confirmModelsDev(token, true);
      expect(last("models_dev_result").message).toMatch(/streaming/);
      expect(fileText()).toBeUndefined();
      busy = false;
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("the setting was turned off after the preview", async () => {
      const c = makeController();
      const { token } = await modelsPreview(c, [NEW_ID]);
      enabled = false;
      await c.confirmModelsDev(token, true);
      expect(last("models_dev_result").message).toMatch(/off/);
      expect(fileText()).toBeUndefined();
      enabled = true;
      await c.confirmModelsDev(token, true);
      expect(last("models_dev_result").message).toMatch(/no longer current/);
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("models.json that is not valid JSON", async () => {
      fs.writeFileSync(modelsPath, "{ not json");
      const c = makeController();
      await c.selectModelsDevModels("openai", [NEW_ID]);
      expect(last("models_dev_result").message).toMatch(/not valid JSON/);
      await c.openModelsDevModels("openai");
      expect(last("models_dev_models").error).toMatch(/not valid JSON/);
      expect(fileText()).toBe("{ not json");
      fs.rmSync(modelsPath);
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("a newer select drops the confirmation of an older one, in both directions", async () => {
      const c = makeController();
      const first = await modelsPreview(c, [NEW_ID]);
      await c.selectModelsDevUpstream("lmstudio");
      await c.confirmModelsDev(first.token, true);
      expect(last("models_dev_result").message).toMatch(/no longer current/);
      expect(fileText()).toBeUndefined();

      const second = await modelsPreview(c, [NEW_ID]);
      await c.selectModelsDevUpstream("lmstudio");
      await c.confirmModelsDev(second.token, true);
      expect(fileText()).toBeUndefined();
      const p = last("models_dev_preview");
      await c.confirmModelsDev(p.token, true);
      await c.pendingReflection;
      expect(readModels().providers["models.dev/lmstudio"]).toBeDefined();
    });
  });

  it("the temporary directories of the checks are removed", async () => {
    const c = makeController();
    const { token } = await modelsPreview(c, [NEW_ID, builtinId]);
    await c.confirmModelsDev(token, true);
    await c.pendingReflection;
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });
});
