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
import type { ProviderChange, ProviderDraft, ViewBoundMsg } from "./webview/protocol.ts";

describe("ModelsJsonController", () => {
  let dir: string;
  let modelsPath: string;
  let events: ViewBoundMsg[];
  let refreshModelList: ReturnType<typeof vi.fn>;
  let refreshAuthStatus: ReturnType<typeof vi.fn>;
  let activeSession: { isStreaming: boolean; model?: { provider: string } } | undefined;
  let sessionBusy: boolean;
  let modelRuntime: FakeRuntime | undefined;

  interface FakeRefreshResult {
    aborted: boolean;
    errors: ReadonlyMap<string, Error>;
  }

  interface FakeRuntime {
    getError: () => string | undefined;
    getProviders: () => { id: string; name: string }[];
    getProvider: (id: string) => { id: string; name: string } | undefined;
    getModels: (providerId?: string) => { id: string }[];
    getRegisteredProviderIds: () => string[];
    refresh: () => Promise<FakeRefreshResult>;
  }

  const makeRuntime = (over: Partial<FakeRuntime> = {}): FakeRuntime => {
    const rt: FakeRuntime = {
      getError: () => undefined,
      getProviders: () => [],
      getProvider: (id) => rt.getProviders().find((p) => p.id === id),
      getModels: () => [],
      getRegisteredProviderIds: () => [],
      refresh: () => Promise.resolve({ aborted: false, errors: new Map() }),
      ...over,
    };
    return rt;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-studio-models-json-ctrl-"));
    modelsPath = path.join(dir, "models.json");
    events = [];
    refreshModelList = vi.fn().mockResolvedValue(undefined);
    refreshAuthStatus = vi.fn().mockResolvedValue(undefined);
    activeSession = undefined;
    sessionBusy = false;
    modelRuntime = undefined;
    showErrorMessage.mockClear();
    showWarningMessage.mockClear();
    showInformationMessage.mockClear();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeModels = (config: unknown) =>
    fs.writeFileSync(modelsPath, JSON.stringify(config, null, 2));
  const writeRaw = (raw: string) => fs.writeFileSync(modelsPath, raw);
  const readModels = () => JSON.parse(fs.readFileSync(modelsPath, "utf-8"));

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
        return modelRuntime as never;
      },
      get activeSession() {
        return activeSession as never;
      },
      isSessionBusy: (session?: { isStreaming: boolean }) =>
        !!session && (session.isStreaming || sessionBusy),
      isModelsDevImportEnabled: () => false,
      refreshModelList,
      refreshAuthStatus,
    }) as unknown as ModelsJsonHost;

  const makeController = () => new ModelsJsonController(makeHost(), modelsPath);

  const lastProvidersList = () => {
    const m = events.filter((e) => e.kind === "providers_list").at(-1);
    if (!m || m.kind !== "providers_list") throw new Error("no providers_list pushed");
    return m;
  };

  const upsert = (id: string, draft: ProviderDraft): ProviderChange => ({
    op: "upsert",
    id,
    draft,
  });

  it("U1: changes baseUrl and preserves unrelated fields", async () => {
    writeModels({
      providers: {
        p1: {
          name: "P1",
          baseUrl: "http://old",
          api: "openai-completions",
          apiKey: "sk-1",
          headers: { "X-Foo": "1" },
          compat: { supportsStore: true },
          models: [{ id: "m1", contextWindow: 100 }],
        },
      },
    });
    const c = makeController();
    await c.applyChanges([
      upsert("p1", { baseUrl: "http://new", api: "openai-completions", modelIds: ["m1"] }),
    ]);
    const written = readModels();
    expect(written.providers.p1.baseUrl).toBe("http://new");
    expect(written.providers.p1.name).toBe("P1");
    expect(written.providers.p1.headers).toEqual({ "X-Foo": "1" });
    expect(written.providers.p1.compat).toEqual({ supportsStore: true });
    expect(written.providers.p1.apiKey).toBe("sk-1");
    expect(written.providers.p1.models).toEqual([{ id: "m1", contextWindow: 100 }]);
  });

  it("U2: model add/delete/id-change preserves fields for kept ids only", async () => {
    writeModels({
      providers: {
        p1: {
          api: "openai-completions",
          baseUrl: "http://x",
          models: [{ id: "a", contextWindow: 1 }, { id: "b" }],
        },
      },
    });
    const c = makeController();
    await c.applyChanges([
      upsert("p1", { api: "openai-completions", baseUrl: "http://x", modelIds: ["a", "c"] }),
    ]);
    const written = readModels();
    expect(written.providers.p1.models).toEqual([{ id: "a", contextWindow: 1 }, { id: "c" }]);
  });

  it("U3: adding a provider writes only the owned fields", async () => {
    writeModels({ providers: {} });
    const c = makeController();
    await c.applyChanges([
      upsert("p-new", {
        baseUrl: "http://new",
        api: "openai-completions",
        apiKey: "sk-new",
        modelIds: ["m1"],
      }),
    ]);
    const written = readModels();
    expect(Object.keys(written.providers["p-new"]).sort()).toEqual([
      "api",
      "apiKey",
      "baseUrl",
      "models",
    ]);
    expect(written.providers["p-new"].models).toEqual([{ id: "m1" }]);
  });

  it("U4: deleting a provider only removes that key", async () => {
    writeModels({
      providers: {
        p1: { baseUrl: "http://x" },
        p2: { baseUrl: "http://y" },
      },
    });
    const c = makeController();
    await c.applyChanges([{ op: "delete", id: "p1" }]);
    const written = readModels();
    expect(written.providers.p1).toBeUndefined();
    expect(written.providers.p2).toEqual({ baseUrl: "http://y" });
  });

  it('U5: empty-string baseUrl/apiKey are written as key deletion, not ""', async () => {
    writeModels({ providers: { p1: { baseUrl: "http://old", apiKey: "sk-old" } } });
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "", apiKey: "", modelIds: [] })]);
    const written = readModels();
    expect(written.providers.p1.baseUrl).toBeUndefined();
    expect(written.providers.p1.apiKey).toBeUndefined();
    expect(written.providers.p1.models).toEqual([]);
  });

  it("U6a: duplicate provider id in one batch is rejected without writing", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    const c = makeController();
    await c.applyChanges([
      upsert("p1", { baseUrl: "http://a", modelIds: [] }),
      upsert("p1", { baseUrl: "http://b", modelIds: [] }),
    ]);
    expect(readModels()).toEqual({ providers: { p1: { baseUrl: "http://x" } } });
    expect(showErrorMessage).toHaveBeenCalled();
  });

  it("U6b: empty model id is rejected without writing", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://x", modelIds: [""] })]);
    expect(readModels()).toEqual({ providers: { p1: { baseUrl: "http://x" } } });
    expect(showErrorMessage).toHaveBeenCalled();
  });

  it("U7: streaming blocks the write with a warning", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    activeSession = { isStreaming: true };
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://y", modelIds: [] })]);
    expect(readModels()).toEqual({ providers: { p1: { baseUrl: "http://x" } } });
    expect(showWarningMessage).toHaveBeenCalled();
  });

  it("G9: a busy session whose isStreaming is false blocks the write with a warning", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    activeSession = { isStreaming: false };
    sessionBusy = true;
    const c = makeController();

    await c.applyChanges([upsert("p1", { baseUrl: "http://y", modelIds: [] })]);

    expect.soft(readModels()).toEqual({ providers: { p1: { baseUrl: "http://x" } } });
    expect
      .soft(showWarningMessage)
      .toHaveBeenCalledWith(
        "Cannot change providers while streaming — wait for the response to finish.",
      );
  });

  it("G9: control arm -- an idle session lets the write through", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    activeSession = { isStreaming: false };
    const c = makeController();

    await c.applyChanges([upsert("p1", { baseUrl: "http://y", modelIds: [] })]);

    expect.soft(readModels().providers.p1.baseUrl).toBe("http://y");
    expect.soft(showWarningMessage).not.toHaveBeenCalled();
  });

  it("U8: creates a new file when none exists", async () => {
    expect(fs.existsSync(modelsPath)).toBe(false);
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://new", modelIds: [] })]);
    expect(readModels()).toEqual({ providers: { p1: { baseUrl: "http://new", models: [] } } });
  });

  it("U9: a malformed existing file is left untouched", async () => {
    writeRaw("{ this is not json");
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://new", modelIds: [] })]);
    expect(fs.readFileSync(modelsPath, "utf-8")).toBe("{ this is not json");
    expect(showErrorMessage).toHaveBeenCalled();
  });

  it("U10: unparsable is true for a malformed file, false otherwise", () => {
    writeRaw("{ this is not json");
    const c = makeController();
    c.openPanel();
    expect(lastProvidersList().unparsable).toBe(true);
  });

  it("U10: unparsable is false for a valid file and for a missing file", () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    const c = makeController();
    c.openPanel();
    expect(lastProvidersList().unparsable).toBeFalsy();
  });

  it("U11: a masked apiKey value (sentinel bullets) is rejected without writing", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    const c = makeController();
    await c.applyChanges([
      upsert("p1", { baseUrl: "http://x", apiKey: "••••••••abc", modelIds: [] }),
    ]);
    expect(readModels().providers.p1.apiKey).toBeUndefined();
    expect(showErrorMessage).toHaveBeenCalled();
  });

  it('classifies apiKey "none" as keyless (hasApiKey:false, apiKeyKind:"keyless")', () => {
    writeModels({ providers: { p1: { baseUrl: "http://x", apiKey: "none" } } });
    const c = makeController();
    c.openPanel();
    expect(lastProvidersList().providers[0]).toEqual(
      expect.objectContaining({ hasApiKey: false, apiKeyKind: "keyless" }),
    );
  });

  it('applyChanges writes apiKey: "none" verbatim like any other set value', async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://x", apiKey: "none", modelIds: [] })]);
    expect(readModels().providers.p1.apiKey).toBe("none");
  });

  it("openPanel pushes an open:true providers_list built from the file", () => {
    writeModels({ providers: { p1: { baseUrl: "http://x", models: [{ id: "m1" }] } } });
    const c = makeController();
    c.openPanel();
    const msg = lastProvidersList();
    expect(msg.open).toBe(true);
    expect(msg.providers).toEqual([
      expect.objectContaining({
        id: "p1",
        origin: "models_json",
        editable: true,
        modelIds: ["m1"],
      }),
    ]);
  });

  it("applyChanges pushes without open:true (review F1)", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://y", modelIds: [] })]);
    for (const e of events) {
      if (e.kind === "providers_list") expect(e.open).toBeFalsy();
    }
  });

  it("oauth:radius rows are shown but not editable (Q2)", () => {
    writeModels({ providers: { p1: { oauth: "radius", baseUrl: "http://x" } } });
    const c = makeController();
    c.openPanel();
    expect(lastProvidersList().providers[0]).toEqual(
      expect.objectContaining({ id: "p1", editable: false }),
    );
  });

  it("I1: delete followed by upsert of the same id recreates the entry from scratch", async () => {
    writeModels({
      providers: {
        p1: {
          name: "old",
          baseUrl: "http://old",
          compat: { supportsStore: true },
          models: [{ id: "m1", cost: 1 }],
        },
      },
    });
    const c = makeController();
    await c.applyChanges([
      { op: "delete", id: "p1" },
      upsert("p1", { api: "openai-completions", baseUrl: "http://new", modelIds: ["m2"] }),
    ]);
    expect(showErrorMessage).not.toHaveBeenCalled();
    expect(readModels().providers.p1).toEqual({
      api: "openai-completions",
      baseUrl: "http://new",
      models: [{ id: "m2" }],
    });
  });

  it("I1: upsert followed by delete of the same id is rejected (ambiguous order)", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    const c = makeController();
    await c.applyChanges([
      upsert("p1", { baseUrl: "http://new", modelIds: [] }),
      { op: "delete", id: "p1" },
    ]);
    expect(readModels()).toEqual({ providers: { p1: { baseUrl: "http://x" } } });
    expect(showErrorMessage).toHaveBeenCalled();
  });

  it("I1: the same id deleted twice is rejected", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    const c = makeController();
    await c.applyChanges([
      { op: "delete", id: "p1" },
      { op: "delete", id: "p1" },
    ]);
    expect(readModels()).toEqual({ providers: { p1: { baseUrl: "http://x" } } });
    expect(showErrorMessage).toHaveBeenCalled();
  });

  it("F4: an availability-only getError() produces no panel error", () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    modelRuntime = makeRuntime({
      getError: () => "Availability refresh: fetch failed for http://127.0.0.1:9",
    });
    const c = makeController();
    c.openPanel();
    expect(lastProvidersList().error).toBeUndefined();
  });

  it("F4: config/composition errors survive while the availability tail is dropped", () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    modelRuntime = makeRuntime({
      getError: () =>
        [
          "Invalid models.json schema:\n  - providers.p1.api: bad",
          'Provider "p1": boom',
          "Availability refresh: unreachable",
        ].join("\n\n"),
    });
    const c = makeController();
    c.openPanel();
    const err = lastProvidersList().error!;
    expect(err).toContain("Invalid models.json schema");
    expect(err).toContain('Provider "p1": boom');
    expect(err).not.toContain("Availability refresh");
  });

  it("I5: an availability message containing a blank line does not leak its tail", () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    modelRuntime = makeRuntime({
      getError: () =>
        "Availability refresh: connect ECONNREFUSED\n\n  at TCPConnectWrap.afterConnect",
    });
    const c = makeController();
    c.openPanel();
    expect(lastProvidersList().error).toBeUndefined();
  });

  it("F6: editing the active model's provider notifies to reselect", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    activeSession = { isStreaming: false, model: { provider: "p1" } };
    modelRuntime = makeRuntime();
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://y", modelIds: [] })]);
    await c.pendingReflection;
    expect(showInformationMessage).toHaveBeenCalledWith(expect.stringContaining("p1"));
  });

  it("F6: deleting the active model's provider notifies too", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    activeSession = { isStreaming: false, model: { provider: "p1" } };
    modelRuntime = makeRuntime();
    const c = makeController();
    await c.applyChanges([{ op: "delete", id: "p1" }]);
    await c.pendingReflection;
    expect(showInformationMessage).toHaveBeenCalledWith(expect.stringContaining("p1"));
  });

  it("F6: editing an unrelated provider does not notify", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" }, p2: { baseUrl: "http://y" } } });
    activeSession = { isStreaming: false, model: { provider: "p2" } };
    modelRuntime = makeRuntime();
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://z", modelIds: [] })]);
    await c.pendingReflection;
    expect(showInformationMessage).not.toHaveBeenCalled();
  });

  it("reflects the write through refresh + picker/auth refresh", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    const refresh = vi.fn().mockResolvedValue({ aborted: false, errors: new Map() });
    modelRuntime = makeRuntime({ refresh });
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://y", modelIds: [] })]);
    await c.pendingReflection;
    expect(refresh).toHaveBeenCalled();
    expect(refreshModelList).toHaveBeenCalled();
    expect(refreshAuthStatus).toHaveBeenCalled();
  });

  it("D5: the save completes before the background reflection settles", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    let releaseReload: (result: FakeRefreshResult) => void = () => {};
    modelRuntime = makeRuntime({
      refresh: () => new Promise<FakeRefreshResult>((resolve) => (releaseReload = resolve)),
    });
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://y", modelIds: [] })]);
    expect(readModels().providers.p1.baseUrl).toBe("http://y");
    expect(lastProvidersList().providers[0]).toEqual(
      expect.objectContaining({ id: "p1", baseUrl: "http://y" }),
    );
    expect(refreshModelList).not.toHaveBeenCalled();
    releaseReload({ aborted: false, errors: new Map() });
    await c.pendingReflection;
    expect(refreshModelList).toHaveBeenCalled();
  });

  it("Q1: warns once (not twice) when the file uses comments", async () => {
    writeRaw('{\n  // local endpoints\n  "providers": { "p1": { "baseUrl": "http://x" } }\n}');
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://y", modelIds: [] })]);
    await c.applyChanges([upsert("p1", { baseUrl: "http://z", modelIds: [] })]);
    const warnings = showWarningMessage.mock.calls.filter((c2) =>
      String(c2[0]).includes("rewrites the whole file"),
    );
    expect(warnings).toHaveLength(1);
  });

  it("Q1: no warning for a plain file", async () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://y", modelIds: [] })]);
    expect(showWarningMessage).not.toHaveBeenCalled();
  });

  it("I6: the warning names trailing commas too (stripJsonComments drops both)", async () => {
    writeRaw('{\n  "providers": { "p1": { "baseUrl": "http://x" }, }\n}');
    const c = makeController();
    await c.applyChanges([upsert("p1", { baseUrl: "http://y", modelIds: [] })]);
    expect(showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("comments or trailing commas"),
    );
  });

  it("I4: apiKeyKind is derived from the freshly-written value", async () => {
    writeModels({ providers: { p1: { apiKey: "sk-literal" } } });
    modelRuntime = makeRuntime();
    const c = makeController();
    await c.applyChanges([upsert("p1", { apiKey: "!echo from-command", modelIds: [] })]);
    expect(lastProvidersList().providers[0]).toEqual(
      expect.objectContaining({ hasApiKey: true, apiKeyKind: "command" }),
    );
  });

  it("I4: classifies literal / command / env / escaped-dollar values", () => {
    writeModels({
      providers: {
        lit: { apiKey: "sk-plain" },
        cmd: { apiKey: "!op read x" },
        env: { apiKey: "$MY_KEY" },
        envBraced: { apiKey: "prefix-${MY_KEY}" },
        escaped: { apiKey: "literal$$dollar" },
        none: { baseUrl: "http://x" },
      },
    });
    const c = makeController();
    c.openPanel();
    const byId = Object.fromEntries(lastProvidersList().providers.map((p) => [p.id, p]));
    expect(byId["lit"]).toEqual(
      expect.objectContaining({ hasApiKey: true, apiKeyKind: "literal" }),
    );
    expect(byId["cmd"]).toEqual(
      expect.objectContaining({ hasApiKey: true, apiKeyKind: "command" }),
    );
    expect(byId["env"]).toEqual(expect.objectContaining({ hasApiKey: true, apiKeyKind: "env" }));
    expect(byId["envBraced"]).toEqual(
      expect.objectContaining({ hasApiKey: true, apiKeyKind: "env" }),
    );
    expect(byId["escaped"]).toEqual(
      expect.objectContaining({ hasApiKey: true, apiKeyKind: "literal" }),
    );
    expect(byId["none"]).toEqual(expect.objectContaining({ hasApiKey: false }));
  });

  it("B1: rejects a new provider that declares models without an api", async () => {
    writeModels({ providers: {} });
    modelRuntime = makeRuntime();
    const c = makeController();
    await c.applyChanges([
      upsert("llamacpp", { baseUrl: "http://127.0.0.1:8080/v1", modelIds: ["qwen"] }),
    ]);
    expect(readModels()).toEqual({ providers: {} });
    expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("openai-completions"));
  });

  it("B1: rejects a new provider that declares models without a base URL", async () => {
    writeModels({ providers: {} });
    modelRuntime = makeRuntime();
    const c = makeController();
    await c.applyChanges([upsert("llamacpp", { api: "openai-completions", modelIds: ["qwen"] })]);
    expect(readModels()).toEqual({ providers: {} });
    expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("base URL"));
  });

  it("B1: accepts the same provider once api and baseUrl are supplied", async () => {
    writeModels({ providers: {} });
    modelRuntime = makeRuntime();
    const c = makeController();
    await c.applyChanges([
      upsert("llamacpp", {
        api: "openai-completions",
        baseUrl: "http://127.0.0.1:8080/v1",
        modelIds: ["qwen"],
      }),
    ]);
    expect(showErrorMessage).not.toHaveBeenCalled();
    expect(readModels().providers.llamacpp).toEqual({
      api: "openai-completions",
      baseUrl: "http://127.0.0.1:8080/v1",
      models: [{ id: "qwen" }],
    });
  });

  it("B1: a provider with no models needs neither (nothing to compose)", async () => {
    writeModels({ providers: {} });
    modelRuntime = makeRuntime();
    const c = makeController();
    await c.applyChanges([upsert("placeholder", { modelIds: [] })]);
    expect(showErrorMessage).not.toHaveBeenCalled();
    expect(readModels().providers.placeholder).toEqual({ models: [] });
  });

  it("B1: overlaying a builtin is exempt — api/baseUrl are inherited", async () => {
    writeModels({ providers: {} });
    modelRuntime = makeRuntime({ getProviders: () => [{ id: "anthropic", name: "Anthropic" }] });
    const c = makeController();
    await c.applyChanges([upsert("anthropic", { modelIds: ["claude-custom"] })]);
    expect(showErrorMessage).not.toHaveBeenCalled();
    expect(readModels().providers.anthropic).toEqual({ models: [{ id: "claude-custom" }] });
  });

  it("B1: an extension-registered provider is exempt too", async () => {
    writeModels({ providers: { "ext-p": { models: [] } } });
    modelRuntime = makeRuntime({
      getProviders: () => [{ id: "ext-p", name: "Ext" }],
      getRegisteredProviderIds: () => ["ext-p"],
    });
    const c = makeController();
    await c.applyChanges([upsert("ext-p", { modelIds: ["m1"] })]);
    expect(showErrorMessage).not.toHaveBeenCalled();
  });

  it("B1: a models.json-only provider is NOT exempt just because it is loaded", async () => {
    writeModels({
      providers: {
        local: { api: "openai-completions", baseUrl: "http://x", models: [{ id: "m1" }] },
      },
    });
    modelRuntime = makeRuntime({ getProviders: () => [{ id: "local", name: "Local" }] });
    const c = makeController();
    await c.applyChanges([upsert("local", { baseUrl: "http://x", modelIds: ["m1"] })]);
    expect(readModels().providers.local.api).toBe("openai-completions");
    expect(showErrorMessage).toHaveBeenCalled();
  });

  it("C10: a models.json row that overlays a built-in provider may change its models without api/baseUrl", async () => {
    writeModels({
      providers: {
        "openai-codex": {
          models: [{ id: "a" }, { id: "b" }],
          modelOverrides: { "gpt-6-sol": { contextWindow: 1050000 } },
        },
      },
    });
    modelRuntime = makeRuntime({ getProviders: () => [{ id: "openai-codex", name: "Codex" }] });
    const c = makeController();
    await c.applyChanges([upsert("openai-codex", { modelIds: ["a"] })]);
    expect(showErrorMessage).not.toHaveBeenCalled();
    expect(readModels().providers["openai-codex"]).toEqual({
      models: [{ id: "a" }],
      modelOverrides: { "gpt-6-sol": { contextWindow: 1050000 } },
    });
  });

  it("C10 control: the same row under an id pi does not ship is still rejected without api/baseUrl", async () => {
    writeModels({
      providers: { "zz-not-builtin": { models: [{ id: "a" }, { id: "b" }] } },
    });
    modelRuntime = makeRuntime({ getProviders: () => [{ id: "zz-not-builtin", name: "Mine" }] });
    const c = makeController();
    await c.applyChanges([upsert("zz-not-builtin", { modelIds: ["a"] })]);
    expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("needs an API"));
    expect(readModels().providers["zz-not-builtin"].models).toEqual([{ id: "a" }, { id: "b" }]);
  });

  it("lists runtime-only providers as read-only builtin/extension rows (Q3)", () => {
    writeModels({ providers: { p1: { baseUrl: "http://x" } } });
    modelRuntime = makeRuntime({
      getProviders: () => [
        { id: "p1", name: "Mine" },
        { id: "anthropic", name: "Anthropic" },
        { id: "ext-provider", name: "From Extension" },
      ],
      getModels: (providerId) => (providerId === "anthropic" ? [{ id: "claude" }] : []),
      getRegisteredProviderIds: () => ["ext-provider"],
    });
    const c = makeController();
    c.openPanel();
    const byId = Object.fromEntries(lastProvidersList().providers.map((p) => [p.id, p]));
    expect(byId["p1"]).toEqual(expect.objectContaining({ origin: "models_json", editable: true }));
    expect(byId["anthropic"]).toEqual(
      expect.objectContaining({ origin: "builtin", editable: false, modelIds: ["claude"] }),
    );
    expect(byId["ext-provider"]).toEqual(
      expect.objectContaining({ origin: "extension", editable: false }),
    );
  });

  it("R1: keeps a chat, a classifier and an image entry when a provider is saved", async () => {
    const chat = { id: "gemma4", contextWindow: 1000 };
    const classifier = {
      type: "classifier",
      id: "gemma4",
      api: "typesafe-system-one",
      contextWindow: 32768,
    };
    const image = { type: "image", id: "painter", api: "pi-image" };
    writeModels({
      providers: {
        home: {
          api: "openai-completions",
          baseUrl: "http://x",
          apiKey: "home",
          models: [chat, classifier, image],
        },
      },
    });
    const c = makeController();
    await c.applyChanges([
      upsert("home", { api: "openai-completions", baseUrl: "http://y", modelIds: ["gemma4"] }),
    ]);
    expect.soft(readModels().providers.home.models).toEqual([chat, classifier, image]);
    const home = lastProvidersList().providers.find((p) => p.id === "home");
    expect.soft(home?.modelIds).toEqual(["gemma4"]);
    expect.soft(home?.typedModels).toEqual([
      { type: "classifier", id: "gemma4", api: "typesafe-system-one" },
      { type: "image", id: "painter", api: "pi-image" },
    ]);
  });

  it("R2: refuses clearing the base URL of a provider whose typed entries rely on it", async () => {
    const before = {
      providers: {
        home: {
          baseUrl: "http://x",
          models: [
            { type: "classifier", id: "d", api: "typesafe-system-one", contextWindow: 8192 },
          ],
        },
      },
    };
    writeModels(before);
    const c = makeController();
    await c.applyChanges([upsert("home", { baseUrl: "", modelIds: [] })]);
    expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('"d"'));
    expect(readModels()).toEqual(before);
  });

  it("R3: does not refuse a save of a provider that never had a base URL", async () => {
    const classifier = { type: "classifier", id: "d", api: "typesafe-system-one" };
    writeModels({ providers: { home: { apiKey: "old", models: [classifier] } } });
    const c = makeController();
    await c.applyChanges([upsert("home", { apiKey: "new", modelIds: [] })]);
    expect(showErrorMessage).not.toHaveBeenCalled();
    expect(readModels().providers.home.models).toEqual([classifier]);
  });
});
