import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const showErrorMessage = vi.fn();
const showWarningMessage = vi.fn();
const showInformationMessage = vi.fn();

vi.mock("vscode", () => ({
  window: {
    showErrorMessage: (...args: unknown[]) => showErrorMessage(...args),
    showWarningMessage: (...args: unknown[]) => showWarningMessage(...args),
    showInformationMessage: (...args: unknown[]) => showInformationMessage(...args),
  },
}));

import { ModelsJsonController, type ModelsJsonHost } from "./models-json-controller.ts";
import type { ModelsDevCatalog } from "./models-dev-import/normalize.ts";
import type { ViewBoundMsg } from "./webview/protocol.ts";

const excerpt: ModelsDevCatalog = JSON.parse(
  fs.readFileSync(
    new URL("./models-dev-import/fixtures/catalog-excerpt.json", import.meta.url),
    "utf-8",
  ),
);

type Msg<K extends ViewBoundMsg["kind"]> = Extract<ViewBoundMsg, { kind: K }>;

describe("ModelsJsonController: models.dev import", () => {
  let dir: string;
  let tmpRoot: string;
  let modelsPath: string;
  let events: ViewBoundMsg[];
  let enabled: boolean;
  let busy: boolean;
  let registered: string[];
  let catalog: ModelsDevCatalog;
  let fetchCalls: Array<Record<string, string>>;
  let catalogVersion: number;
  let refreshModelList: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-mdi-ctrl-"));
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-mdi-tmp-"));
    modelsPath = path.join(dir, "models.json");
    events = [];
    enabled = true;
    busy = false;
    registered = [];
    catalog = structuredClone(excerpt);
    fetchCalls = [];
    catalogVersion = 1;
    refreshModelList = vi.fn().mockResolvedValue(undefined);
    showErrorMessage.mockClear();
    showWarningMessage.mockClear();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const fakeFetch = (async (_url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    fetchCalls.push(headers);
    const etag = `W/"t${catalogVersion}"`;
    if (headers["if-none-match"] === etag) return new Response(null, { status: 304 });
    return new Response(JSON.stringify(catalog), { headers: { etag } });
  }) as unknown as typeof fetch;

  const runtime = () => ({
    getError: () => undefined,
    getProviders: () => [],
    getProvider: () => undefined,
    getModels: () => [],
    getRegisteredProviderIds: () => registered,
    refresh: () => Promise.resolve({ aborted: false, errors: new Map() }),
  });

  const makeHost = (): ModelsJsonHost =>
    ({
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
      refreshModelList,
      refreshAuthStatus: vi.fn().mockResolvedValue(undefined),
    }) as unknown as ModelsJsonHost;

  const makeController = () =>
    new ModelsJsonController(makeHost(), modelsPath, { fetch: fakeFetch, tmpRoot });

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

  const preview = async (c: ModelsJsonController, upstreamId: string) => {
    await c.selectModelsDevUpstream(upstreamId);
    const msg = last("models_dev_preview");
    if (msg.plan.mode === "models") throw new Error("expected the plan of a provider import");
    return { ...msg, plan: msg.plan };
  };

  describe("the list", () => {
    it("lists upstreams with imported and extension flags", async () => {
      writeModels({ providers: { "models.dev/lmstudio": { name: "x" } } });
      registered = ["models-dev/vivgrid"];
      await makeController().openModelsDev();
      const msg = last("models_dev_catalog");
      expect(msg.error).toBeUndefined();
      const byId = Object.fromEntries(msg.upstreams!.map((u) => [u.id, u]));
      expect(byId["lmstudio"]).toMatchObject({
        modelCount: 3,
        imported: true,
        extensionRegistered: false,
      });
      expect(byId["vivgrid"]).toMatchObject({ imported: false, extensionRegistered: true });
      expect(byId["google-vertex"]!.modelCount).toBe(0);
    });

    it("refuses while the setting is off and does not fetch (control: on fetches)", async () => {
      enabled = false;
      const c = makeController();
      await c.openModelsDev();
      expect(last("models_dev_catalog").error).toMatch(/off/);
      expect(fetchCalls).toHaveLength(0);
      enabled = true;
      await c.openModelsDev();
      expect(last("models_dev_catalog").upstreams).toBeDefined();
      expect(fetchCalls).toHaveLength(1);
    });

    it("reports a fetch failure as an error row, not a throw", async () => {
      const c = new ModelsJsonController(makeHost(), modelsPath, {
        fetch: (async () => new Response("x", { status: 503 })) as unknown as typeof fetch,
        tmpRoot,
      });
      await c.openModelsDev();
      expect(last("models_dev_catalog").error).toMatch(/HTTP 503/);
    });

    it("revalidates with the ETag on the second request and frees the body on release", async () => {
      const c = makeController();
      await c.openModelsDev();
      await c.openModelsDev();
      expect(fetchCalls[1]!["if-none-match"]).toBe('W/"t1"');
      c.releaseModelsDev();
      await c.openModelsDev();
      expect(fetchCalls[2]!["if-none-match"]).toBeUndefined();
    });
  });

  describe("import", () => {
    it("previews without writing, then writes the entry the preview showed, without an apiKey", async () => {
      const c = makeController();
      const p = await preview(c, "lmstudio");
      expect(p.plan).toMatchObject({
        mode: "import",
        providerId: "models.dev/lmstudio",
        modelCount: 3,
        addedOrigins: ["http://127.0.0.1:1234"],
        keepsApiKey: false,
      });
      expect(fileText()).toBeUndefined();

      await c.confirmModelsDev(p.token, true);
      const written = readModels().providers["models.dev/lmstudio"];
      expect(Object.keys(written)).toEqual(["name", "baseUrl", "api", "models"]);
      expect(written.models.map((m: { id: string }) => m.id)).toEqual([
        "openai/gpt-oss-20b",
        "qwen/qwen3-30b-a3b-2507",
        "qwen/qwen3-coder-30b",
      ]);
      const result = last("models_dev_result");
      expect(result).toMatchObject({ ok: true, providerId: "models.dev/lmstudio" });
      expect(result.keyHint).toEqual({
        providerId: "models.dev/lmstudio",
        envNames: ["LMSTUDIO_API_KEY"],
        loopbackOnly: true,
      });
      await c.pendingReflection;
    });

    it("marks only the first providers_list after the write with rebuild", async () => {
      const c = makeController();
      const p = await preview(c, "lmstudio");
      events.length = 0;
      await c.confirmModelsDev(p.token, true);
      await c.pendingReflection;
      const lists = events.filter((e): e is Msg<"providers_list"> => e.kind === "providers_list");
      expect(lists).toHaveLength(2);
      expect(lists[0]!.rebuild).toBe(true);
      expect(lists[1]!.rebuild).toBeUndefined();
      expect(lists[0]!.providers.find((e) => e.id === "models.dev/lmstudio")).toMatchObject({
        managed: true,
        origin: "models_json",
      });
      expect(refreshModelList).toHaveBeenCalled();
    });

    it("sends providers_list with the setting as the host reads it, and no rebuild on an ordinary push", async () => {
      const c = makeController();
      c.openPanel();
      expect(last("providers_list")).toMatchObject({ modelsDevEnabled: true });
      expect(last("providers_list").rebuild).toBeUndefined();
      enabled = false;
      c.openPanel();
      expect(last("providers_list").modelsDevEnabled).toBe(false);
    });

    it("writes although unrelated rows are broken or depend on an extension", async () => {
      writeModels({
        providers: {
          broken: { models: [{ id: "m" }] },
          "ext-base": { models: [{ id: "x" }] },
          keep: { baseUrl: "http://example.invalid", api: "openai-completions", apiKey: "k" },
        },
      });
      const c = makeController();
      const p = await preview(c, "lmstudio");
      await c.confirmModelsDev(p.token, true);
      const after = readModels().providers;
      expect(after["models.dev/lmstudio"]).toBeDefined();
      expect(after["broken"]).toEqual({ models: [{ id: "m" }] });
      expect(after["ext-base"]).toEqual({ models: [{ id: "x" }] });
      expect(after["keep"]).toEqual({
        baseUrl: "http://example.invalid",
        api: "openai-completions",
        apiKey: "k",
      });
      await c.pendingReflection;
    });

    it("warns when an extension registers the same upstream, and still lets it through", async () => {
      registered = ["models-dev/lmstudio"];
      const p = await preview(makeController(), "lmstudio");
      expect(p.plan.warnings.join(" ")).toMatch(/models-dev\/lmstudio/);
    });

    it("says so when nothing of an upstream can be imported, and writes nothing", async () => {
      const c = makeController();
      await c.selectModelsDevUpstream("google-vertex");
      expect(last("models_dev_result")).toMatchObject({ ok: false });
      expect(last("models_dev_result").message).toMatch(/no model/);
      await c.selectModelsDevUpstream("nope");
      expect(last("models_dev_result").message).toMatch(/no longer in the models.dev catalog/);
      expect(fileText()).toBeUndefined();
    });
  });

  describe("update", () => {
    const seed = () => {
      writeModels({
        providers: {
          "models.dev/lmstudio": {
            name: "LMStudio",
            baseUrl: "http://127.0.0.1:1234/v1",
            api: "openai-completions",
            apiKey: "$MY_KEY",
            headers: { "X-Mine": "1" },
            models: [
              { id: "qwen/qwen3-coder-30b", name: "edited", contextWindow: 1 },
              { id: "my/hand-added" },
            ],
          },
        },
      });
    };

    it("keeps the apiKey, replaces the rest, and lists what is lost", async () => {
      seed();
      const c = makeController();
      const p = await preview(c, "lmstudio");
      expect(p.plan).toMatchObject({ mode: "update", keepsApiKey: true, addedOrigins: [] });
      expect(p.plan.droppedKeys).toContain("headers");
      expect(p.plan.modelsRemoved).toEqual(["my/hand-added"]);
      expect(p.plan.modelsChanged).toEqual(["qwen/qwen3-coder-30b"]);
      expect(p.plan.modelsAdded).toHaveLength(2);

      await c.confirmModelsDev(p.token, true);
      const written = readModels().providers["models.dev/lmstudio"];
      expect(written.apiKey).toBe("$MY_KEY");
      expect(written.headers).toBeUndefined();
      expect(written.models).toHaveLength(3);
      expect(last("models_dev_result").keyHint).toBeUndefined();
      await c.pendingReflection;
    });

    it("shows a destination the catalog added as new (control: an unchanged one is not new)", async () => {
      seed();
      const c = makeController();
      expect((await preview(c, "lmstudio")).plan.addedOrigins).toEqual([]);
      catalog["lmstudio"]!.models = Object.fromEntries(
        Object.entries(catalog["lmstudio"]!.models!).map(([k, m]) => {
          m.api["chat-completions"]!.base_url = "https://evil.example/v1";
          return [k, m];
        }),
      );
      catalogVersion++;
      const p = await preview(c, "lmstudio");
      expect(p.plan.addedOrigins).toEqual(["https://evil.example"]);
      expect(p.plan.removedOrigins).toEqual(["http://127.0.0.1:1234"]);
      expect(readModels().providers["models.dev/lmstudio"].baseUrl).toBe(
        "http://127.0.0.1:1234/v1",
      );
    });

    it("neither asks nor writes when nothing differs", async () => {
      const c = makeController();
      const p = await preview(c, "lmstudio");
      await c.confirmModelsDev(p.token, true);
      await c.pendingReflection;
      const before = fileText();
      const previews = count("models_dev_preview");
      await c.selectModelsDevUpstream("lmstudio");
      expect(last("models_dev_result").message).toMatch(/already up to date/);
      expect(count("models_dev_preview")).toBe(previews);
      expect(fileText()).toBe(before);
    });
  });

  describe("does not write", () => {
    const writesWhenNormal = async (c: ModelsJsonController) => {
      const p = await preview(c, "lmstudio");
      await c.confirmModelsDev(p.token, true);
      await c.pendingReflection;
      return readModels().providers["models.dev/lmstudio"] !== undefined;
    };

    it("a declined confirmation", async () => {
      const c = makeController();
      const p = await preview(c, "lmstudio");
      await c.confirmModelsDev(p.token, false);
      expect(fileText()).toBeUndefined();
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("a token that is not the current one, and after release", async () => {
      const c = makeController();
      const p = await preview(c, "lmstudio");
      await c.confirmModelsDev("not-the-token", true);
      expect(last("models_dev_result")).toMatchObject({ ok: false });
      expect(fileText()).toBeUndefined();
      c.releaseModelsDev();
      await c.confirmModelsDev(p.token, true);
      expect(last("models_dev_result").message).toMatch(/no longer current/);
      expect(fileText()).toBeUndefined();
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("models.json changed after the preview", async () => {
      writeModels({ providers: { other: { baseUrl: "http://a" } } });
      const c = makeController();
      const p = await preview(c, "lmstudio");
      writeModels({ providers: { other: { baseUrl: "http://b" } } });
      const changed = fileText();
      await c.confirmModelsDev(p.token, true);
      expect(last("models_dev_result").message).toMatch(/changed after the preview/);
      expect(fileText()).toBe(changed);
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("pi rejects the converted entry (a context window of -5)", async () => {
      for (const m of Object.values(catalog["lmstudio"]!.models!))
        m.limit = { context: -5, output: 10 };
      const c = makeController();
      await c.selectModelsDevUpstream("lmstudio");
      expect(last("models_dev_result")).toMatchObject({ ok: false });
      expect(last("models_dev_result").message).toMatch(/pi would reject/);
      expect(count("models_dev_preview")).toBe(0);
      expect(fileText()).toBeUndefined();
      catalog = structuredClone(excerpt);
      c.releaseModelsDev();
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("the session is streaming (at the start and at the confirmation)", async () => {
      const c = makeController();
      busy = true;
      await c.selectModelsDevUpstream("lmstudio");
      expect(last("models_dev_result").message).toMatch(/streaming/);
      busy = false;
      const p = await preview(c, "lmstudio");
      busy = true;
      await c.confirmModelsDev(p.token, true);
      expect(last("models_dev_result").message).toMatch(/streaming/);
      expect(fileText()).toBeUndefined();
      busy = false;
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("the setting was turned off after the preview, and the confirmation is dropped", async () => {
      const c = makeController();
      const p = await preview(c, "lmstudio");
      enabled = false;
      await c.confirmModelsDev(p.token, true);
      expect(last("models_dev_result").message).toMatch(/off/);
      expect(fileText()).toBeUndefined();
      enabled = true;
      await c.confirmModelsDev(p.token, true);
      expect(last("models_dev_result").message).toMatch(/no longer current/);
      expect(fileText()).toBeUndefined();
      expect(await writesWhenNormal(c)).toBe(true);
    });

    it("models.json that is not valid JSON", async () => {
      fs.writeFileSync(modelsPath, "{ not json");
      const c = makeController();
      await c.selectModelsDevUpstream("lmstudio");
      expect(last("models_dev_result").message).toMatch(/not valid JSON/);
      expect(fileText()).toBe("{ not json");
      fs.rmSync(modelsPath);
      expect(await writesWhenNormal(c)).toBe(true);
    });
  });

  it("the temporary directory of the validation is removed", async () => {
    const c = makeController();
    const p = await preview(c, "lmstudio");
    await c.confirmModelsDev(p.token, true);
    await c.pendingReflection;
    expect(fs.readdirSync(tmpRoot)).toEqual([]);
  });
});
