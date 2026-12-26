import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { ClassifierApi } from "@earendil-works/pi-ai";
import { defineDecisionRole } from "@gigamori/pi-decision-models";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SettingsPanelController,
  type SettingsPanelHost,
  type SettingsSurface,
  type SettingsWriteRequest,
} from "./controller.ts";
import {
  checkDecisionServerByName,
  type DecisionClassifier,
  moveDecisionServerToModelsJson,
} from "./decision-models-controller.ts";
import { CURRENT_SETTINGS_STAGE, SETTINGS_ROWS } from "./rows.ts";
import { buildVscodeRows } from "./vscode-rows.ts";

const ROLES = "pi.decisionModels.roles";
const SERVERS = "pi.decisionModels.servers";
const KEY = "decisionRole:shell-review";

const manifestRows = buildVscodeRows(
  JSON.parse(
    fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
      "utf-8",
    ),
  ),
);

const SHELL_REVIEW = defineDecisionRole({
  id: "shell-review",
  label: "Shell review decider",
  description: "Answers the questions Shell Review asks.",
  measured: { model: "measured.gguf", note: "a text state" },
  apis: ["typesafe-system-one"],
});
const OPEN = defineDecisionRole({ id: "open", label: "Open use", description: "Takes any API." });

const decider = (id: string, api: ClassifierApi = "typesafe-system-one"): DecisionClassifier => ({
  provider: "local-decider",
  id,
  api,
});

const SERVER = { name: "local-decider", url: "http://127.0.0.1:8080", models: ["measured.gguf"] };
const BINDING = { provider: "local-decider", model: "measured.gguf" };

interface RigOptions {
  global?: Record<string, unknown>;
  values?: Record<string, unknown>;
  classifiers?: readonly DecisionClassifier[] | "reject" | "absent";
  remote?: boolean;
  withoutRows?: boolean;
  failUpdate?: boolean;
  afterError?: Error;
  withoutInspect?: boolean;
  declared?: { name: string; url: string; models: string[] }[];
  add?: NonNullable<SettingsPanelHost["addDecisionServerToModelsJson"]>;
  workspaceServers?: unknown;
}

function rig(options: RigOptions = {}) {
  const global: Record<string, unknown> = { ...options.global };
  const updates: { key: string; value: unknown }[] = [];
  const after: string[] = [];
  const classifiers = options.classifiers ?? [decider("measured.gguf"), decider("other.gguf")];
  const host: SettingsPanelHost = {
    writeTarget: () => SettingsManager.inMemory(),
    liveSessions: () => [],
    agentDir: () => "unused",
    vscodeSetting: (key) =>
      options.values && key in options.values ? options.values[key] : global[key],
    ...(options.withoutInspect
      ? {}
      : {
          vscodeInspect: (key: string) => ({
            globalValue: global[key],
            ...(options.workspaceServers !== undefined && key === SERVERS
              ? { workspaceValue: options.workspaceServers }
              : {}),
          }),
        }),
    ...(options.declared ? { decisionServersInModelsJson: () => options.declared! } : {}),
    ...(options.add ? { addDecisionServerToModelsJson: options.add } : {}),
    vscodeUpdate: async (key, value) => {
      if (options.failUpdate) throw new Error("VS Code rejected it");
      updates.push({ key, value });
      if (value === undefined) delete global[key];
      else global[key] = value;
    },
    afterVscodeWrite: (key) => {
      if (options.afterError) throw options.afterError;
      after.push(key);
    },
    vscodeRemoteWindow: () => options.remote ?? false,
    ...(classifiers === "absent"
      ? {}
      : {
          decisionClassifiers: async () => {
            if (classifiers === "reject") throw new Error("registry is down");
            return classifiers;
          },
        }),
  };
  const controller = new SettingsPanelController(
    host,
    SETTINGS_ROWS,
    CURRENT_SETTINGS_STAGE,
    options.withoutRows ? [] : manifestRows,
    [SHELL_REVIEW, OPEN],
  );
  return { controller, host, global, updates, after };
}

const set = (provider: string, modelId: string): SettingsWriteRequest => ({
  kind: "decision-role",
  verb: "set",
  provider,
  modelId,
});
const clear: SettingsWriteRequest = { kind: "decision-role", verb: "clear" };

async function view(options: RigOptions = {}, surface: SettingsSurface = "vscode") {
  const snapshot = await rig(options).controller.snapshot(surface);
  return snapshot!.decisionModels!;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the decision models section of the snapshot", () => {
  it("is absent when the controller has no row for the roles setting", async () => {
    const snapshot = await rig({ withoutRows: true }).controller.snapshot("vscode");
    expect(snapshot!.decisionModels).toBeUndefined();
  });

  it("lists the defined uses with no binding when nothing is set", async () => {
    const section = await view();
    expect(section.roles.map((r) => [r.id, r.key, r.defined, r.provider])).toEqual([
      ["shell-review", KEY, true, undefined],
      ["open", "decisionRole:open", true, undefined],
    ]);
    expect(section.servers).toEqual([]);
    expect(section.problems).toEqual([]);
    expect(section.roles[0]).toMatchObject({
      label: "Shell review decider",
      apis: ["typesafe-system-one"],
      measuredModel: "measured.gguf",
      measuredNote: "a text state",
      problem: null,
      measuredMatch: null,
    });
    expect(section.roles[1]).not.toHaveProperty("apis");
    expect(section.roles[1]).not.toHaveProperty("measuredModel");
  });

  it("shows the bound model, and says whether it is the measured one", async () => {
    const same = (await view({ global: { [ROLES]: { "shell-review": BINDING } } })).roles[0];
    expect(same).toMatchObject({
      provider: "local-decider",
      model: "measured.gguf",
      problem: null,
    });
    expect(same?.measuredMatch).toBe(true);
    const other = (
      await view({
        global: { [ROLES]: { "shell-review": { provider: "local-decider", model: "other.gguf" } } },
      })
    ).roles[0];
    expect(other).toMatchObject({ model: "other.gguf", problem: null, measuredMatch: false });
  });

  it("flags a bound model the registry does not list, and one of an API the use does not accept", async () => {
    const missing = await view({
      global: { [ROLES]: { "shell-review": { provider: "local-decider", model: "gone.gguf" } } },
    });
    expect(missing.roles[0]?.problem).toBe("unavailable");
    const wrongApi = await view({
      classifiers: [decider("measured.gguf", "openai-classifier" as ClassifierApi)],
      global: { [ROLES]: { "shell-review": BINDING } },
    });
    expect(wrongApi.roles[0]?.problem).toBe("unsupported_api");
    const anyApi = await view({
      classifiers: [decider("x", "openai-classifier" as ClassifierApi)],
      global: { [ROLES]: { open: { provider: "local-decider", model: "x" } } },
    });
    expect(anyApi.roles[1]?.problem).toBeNull();
  });

  it("lists a bound use that no extension defines, after the defined ones, as one to clear", async () => {
    const section = await view({
      global: { [ROLES]: { zzz: BINDING, aaa: BINDING, "shell-review": BINDING } },
    });
    expect(section.roles.map((r) => [r.id, r.defined])).toEqual([
      ["shell-review", true],
      ["open", true],
      ["aaa", false],
      ["zzz", false],
    ]);
  });

  it("gives the servers as the setting holds them and drops an invalid entry with a problem", async () => {
    const section = await view({
      global: { [SERVERS]: [SERVER, { name: "no-url", models: ["m"] }] },
    });
    expect(section.servers).toEqual([{ ...SERVER, origin: "setting", movable: false }]);
    expect(section.problems).toHaveLength(1);
    expect(section.problems[0]).toContain("no-url");
  });

  it("takes the values of the two settings from the rows, reading each setting once", async () => {
    const { controller, host } = rig({ global: { [SERVERS]: [SERVER] } });
    const asked: string[] = [];
    const read = host.vscodeSetting!;
    host.vscodeSetting = (key) => {
      asked.push(key);
      return read(key);
    };
    await controller.snapshot("vscode");
    expect(asked.filter((key) => key === SERVERS)).toHaveLength(1);
    expect(asked.filter((key) => key === ROLES)).toHaveLength(1);
  });

  it("lists the available decision models, or says that the host cannot or failed to", async () => {
    expect((await view()).classifiers).toEqual([decider("measured.gguf"), decider("other.gguf")]);
    expect((await view({ classifiers: "absent" })).classifiers).toBeNull();
    const failed = await view({ classifiers: "reject" });
    expect(failed.classifiers).toBeNull();
    expect(failed.classifiersError).toBe("registry is down");
  });

  it("lets a face of VS Code edit the uses and gives it no Open setting button for them", async () => {
    const [first] = (await view()).roles;
    expect(first).toMatchObject({ editable: true, readOnlyReason: null, openInVscode: false });
  });

  it("holds the uses back from a page, as a guard setting, and gives the page no Open setting button", async () => {
    const section = await view({}, "page");
    expect(section.roles[0]).toMatchObject({
      editable: false,
      readOnlyReason: "page-guard",
      openInVscode: false,
    });
    expect(section.serversOpenInVscode).toBe(false);
  });

  it("holds the uses back in a remote window and offers a face the Open setting button for them and the servers", async () => {
    const section = await view({ remote: true });
    expect(section.roles[0]).toMatchObject({
      editable: false,
      readOnlyReason: "remote-machine",
      openInVscode: true,
    });
    expect(section.serversOpenInVscode).toBe(true);
  });

  it("offers a face the Open setting button for the servers, which the panel never edits", async () => {
    expect((await view()).serversOpenInVscode).toBe(true);
  });
});

describe("a write of a use", () => {
  it("binds the use to a listed model of an API it accepts, keeping the other uses as they were", async () => {
    const { controller, updates, after } = rig({
      global: { [ROLES]: { open: { provider: "p", model: "kept" } } },
    });
    const outcome = await controller.write(KEY, set("local-decider", "measured.gguf"), {
      surface: "vscode",
    });
    expect(outcome).toMatchObject({ ok: true, key: KEY });
    expect(updates).toEqual([
      {
        key: ROLES,
        value: { open: { provider: "p", model: "kept" }, "shell-review": BINDING },
      },
    ]);
    expect(after).toEqual([ROLES]);
  });

  it("clears one use and leaves the others; the last one clears the Global value itself", async () => {
    const both = rig({ global: { [ROLES]: { "shell-review": BINDING, open: BINDING } } });
    expect(await both.controller.write(KEY, clear, { surface: "vscode" })).toMatchObject({
      ok: true,
    });
    expect(both.updates).toEqual([{ key: ROLES, value: { open: BINDING } }]);
    const last = rig({ global: { [ROLES]: { "shell-review": BINDING } } });
    await last.controller.write(KEY, clear, { surface: "vscode" });
    expect(last.updates).toEqual([{ key: ROLES, value: undefined }]);
  });

  it("clears a use that no extension defines", async () => {
    const { controller, updates } = rig({ global: { [ROLES]: { stale: BINDING } } });
    const outcome = await controller.write("decisionRole:stale", clear, { surface: "vscode" });
    expect(outcome.ok).toBe(true);
    expect(updates).toEqual([{ key: ROLES, value: undefined }]);
  });

  it("refuses a page, whatever the request, and stores nothing", async () => {
    for (const request of [set("local-decider", "measured.gguf"), clear]) {
      const { controller, updates } = rig();
      const outcome = await controller.write(KEY, request, { surface: "page" });
      expect(outcome).toMatchObject({ ok: false, key: KEY, reason: "readonly", vscodeKey: ROLES });
      expect(!outcome.ok && outcome.message).toContain("guard setting");
      expect(updates).toEqual([]);
    }
  });

  it("counts a write that names no surface as a page's", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(KEY, clear);
    expect(outcome).toMatchObject({ ok: false, reason: "readonly" });
    expect(updates).toEqual([]);
  });

  it("refuses every surface in a remote window", async () => {
    const { controller, updates } = rig({ remote: true });
    const outcome = await controller.write(KEY, clear, { surface: "vscode" });
    expect(outcome).toMatchObject({ ok: false, reason: "readonly", vscodeKey: ROLES });
    expect(updates).toEqual([]);
  });

  it("refuses a request of another kind", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(
      KEY,
      { kind: "value", value: {} },
      { surface: "vscode" },
    );
    expect(outcome).toMatchObject({ ok: false, reason: "invalid" });
    expect(updates).toEqual([]);
  });

  it("refuses a set for a use this build does not define", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(
      "decisionRole:nope",
      set("local-decider", "measured.gguf"),
      { surface: "vscode" },
    );
    expect(outcome).toMatchObject({ ok: false, reason: "invalid" });
    expect(updates).toEqual([]);
  });

  it("refuses an empty provider or model id", async () => {
    const { controller, updates } = rig();
    for (const request of [set("", "m"), set("p", "")]) {
      expect(await controller.write(KEY, request, { surface: "vscode" })).toMatchObject({
        ok: false,
        reason: "invalid",
      });
    }
    expect(updates).toEqual([]);
  });

  it("refuses a model the registry does not list now", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(KEY, set("local-decider", "gone.gguf"), {
      surface: "vscode",
    });
    expect(outcome).toMatchObject({ ok: false, reason: "unavailable" });
    expect(!outcome.ok && outcome.message).toContain("local-decider/gone.gguf");
    expect(updates).toEqual([]);
  });

  it("refuses a model of an API the use does not accept, naming the API it does", async () => {
    const { controller, updates } = rig({
      classifiers: [decider("x", "openai-classifier" as ClassifierApi)],
    });
    const outcome = await controller.write(KEY, set("local-decider", "x"), { surface: "vscode" });
    expect(outcome).toMatchObject({ ok: false, reason: "invalid" });
    expect(!outcome.ok && outcome.message).toContain("typesafe-system-one");
    expect(updates).toEqual([]);
    const open = rig({ classifiers: [decider("x", "openai-classifier" as ClassifierApi)] });
    expect(
      await open.controller.write("decisionRole:open", set("local-decider", "x"), {
        surface: "vscode",
      }),
    ).toMatchObject({ ok: true });
  });

  it("fails a set as unavailable when the host cannot list the models or the listing fails", async () => {
    for (const classifiers of ["absent", "reject"] as const) {
      const { controller, updates } = rig({ classifiers });
      const outcome = await controller.write(KEY, set("local-decider", "measured.gguf"), {
        surface: "vscode",
      });
      expect(outcome).toMatchObject({ ok: false, reason: "unavailable" });
      expect(updates).toEqual([]);
    }
  });

  it("fails as unavailable when the host has no VS Code settings to read and store", async () => {
    const { controller } = rig({ withoutInspect: true });
    expect(await controller.write(KEY, clear, { surface: "vscode" })).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
  });

  it("reports a store that VS Code rejected, and a failure after the store as a warning", async () => {
    const rejected = rig({ failUpdate: true });
    expect(
      await rejected.controller.write(KEY, set("local-decider", "measured.gguf"), {
        surface: "vscode",
      }),
    ).toMatchObject({ ok: false, reason: "write-failed" });
    const hook = rig({ afterError: new Error("hook failed") });
    const outcome = await hook.controller.write(KEY, set("local-decider", "measured.gguf"), {
      surface: "vscode",
    });
    expect(outcome).toMatchObject({ ok: true });
    expect(outcome.ok && outcome.warnings.join(" ")).toContain("hook failed");
  });

  it("ignores a Global value that is not an object and writes the use alone", async () => {
    const { controller, updates } = rig({ global: { [ROLES]: ["not", "an", "object"] } });
    await controller.write(KEY, set("local-decider", "measured.gguf"), { surface: "vscode" });
    expect(updates).toEqual([{ key: ROLES, value: { "shell-review": BINDING } }]);
  });

  it("is not a row of the keys of a controller built without the manifest", async () => {
    const { controller } = rig({ withoutRows: true });
    expect(await controller.write(KEY, clear, { surface: "vscode" })).toMatchObject({
      ok: false,
      reason: "unknown-key",
    });
  });
});

describe("a check of a decision server", () => {
  function serverAnswers(models: unknown) {
    const fetchStub = vi.fn(async (url: string) =>
      url.endsWith("/health")
        ? new Response("{}", { status: 200 })
        : new Response(JSON.stringify(models), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchStub);
    return fetchStub;
  }

  it("asks the URL the setting holds for the name, and lists the decision models it serves", async () => {
    const stub = serverAnswers({
      data: [{ id: "served", architecture: { output_modalities: ["decisions"] } }],
    });
    const { host } = rig({ global: { [SERVERS]: [SERVER] } });
    expect(await checkDecisionServerByName(host, "local-decider")).toEqual({
      kind: "decision",
      models: ["served"],
    });
    expect(stub.mock.calls.map(([url]) => url)).toEqual([
      "http://127.0.0.1:8080/health",
      "http://127.0.0.1:8080/v1/models",
    ]);
  });

  it("answers unknown_server, without asking anyone, for a name the setting does not hold", async () => {
    const stub = serverAnswers({ data: [] });
    const { host } = rig({ global: { [SERVERS]: [SERVER] } });
    expect(await checkDecisionServerByName(host, "http://evil.test")).toEqual({
      kind: "unknown_server",
    });
    expect(await checkDecisionServerByName(host, "")).toEqual({ kind: "unknown_server" });
    expect(stub).not.toHaveBeenCalled();
  });

  it("reports an unreachable server", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("fetch failed");
      }),
    );
    const { host } = rig({ global: { [SERVERS]: [SERVER] } });
    expect(await checkDecisionServerByName(host, "local-decider")).toEqual({
      kind: "unreachable",
      detail: "could not connect (fetch failed)",
    });
  });
});

describe("decision servers declared in models.json", () => {
  const DECLARED = { name: "file-decider", url: "http://127.0.0.1:9090", models: ["file.gguf"] };

  it("lists models.json servers first, then the setting's, and leaves out a setting entry models.json declares", async () => {
    const section = await view({
      global: { [SERVERS]: [SERVER, { ...SERVER, name: "file-decider", url: "http://other" }] },
      declared: [DECLARED],
      add: async () => ({ ok: true, created: true, addedKey: true }),
    });
    expect(section.servers.map((s) => [s.name, s.origin, s.movable])).toEqual([
      ["file-decider", "models.json", false],
      ["local-decider", "setting", true],
    ]);
  });

  it("offers a move only to a face of VS Code in a local window that can write models.json", async () => {
    const options = {
      global: { [SERVERS]: [SERVER] },
      add: async () => ({ ok: true as const, created: true, addedKey: true }),
    };
    expect((await view(options, "page")).servers[0]!.movable).toBe(false);
    expect((await view({ ...options, remote: true })).servers[0]!.movable).toBe(false);
    expect((await view({ global: { [SERVERS]: [SERVER] } })).servers[0]!.movable).toBe(false);
  });

  it("checks a models.json server by name at the URL models.json holds", async () => {
    const stub = vi.fn(async (url: string) =>
      url.endsWith("/health")
        ? new Response("{}", { status: 200 })
        : new Response(
            JSON.stringify({
              data: [{ id: "file.gguf", architecture: { output_modalities: ["decisions"] } }],
            }),
            { status: 200 },
          ),
    );
    vi.stubGlobal("fetch", stub);
    const { host } = rig({ declared: [DECLARED] });
    expect(await checkDecisionServerByName(host, "file-decider")).toEqual({
      kind: "decision",
      models: ["file.gguf"],
    });
    expect(stub.mock.calls.map(([url]) => url)).toEqual([
      "http://127.0.0.1:9090/health",
      "http://127.0.0.1:9090/v1/models",
    ]);
  });
});

describe("moveDecisionServerToModelsJson", () => {
  const OTHER = { name: "second", url: "http://127.0.0.1:8081", models: ["m"] };

  it("writes models.json first, then removes only that entry from the Global value, and reloads settings", async () => {
    const order: string[] = [];
    const add = vi.fn(async () => {
      order.push("write");
      return { ok: true as const, created: true, addedKey: true };
    });
    const { controller, global, updates, after } = rig({
      global: { [SERVERS]: [SERVER, OTHER] },
      add,
    });
    updates.push = ((u: { key: string; value: unknown }) => (
      order.push("remove"), Array.prototype.push.call(updates, u)
    )) as never;
    const result = await moveDecisionServerToModelsJson(controller, "vscode", "local-decider");
    expect(result).toMatchObject({ ok: true, warnings: [] });
    expect(add).toHaveBeenCalledWith(SERVER);
    expect(order).toEqual(["write", "remove"]);
    expect(global[SERVERS]).toEqual([OTHER]);
    expect(after).toEqual([SERVERS]);
  });

  it("clears the setting when the moved entry was the last one", async () => {
    const { controller, global } = rig({
      global: { [SERVERS]: [SERVER] },
      add: async () => ({ ok: true, created: true, addedKey: true }),
    });
    expect(
      await moveDecisionServerToModelsJson(controller, "vscode", "local-decider"),
    ).toMatchObject({ ok: true });
    expect(SERVERS in global).toBe(false);
  });

  it("leaves the setting alone when models.json is not written", async () => {
    const { controller, global, updates } = rig({
      global: { [SERVERS]: [SERVER] },
      add: async () => ({ ok: false, message: "another base URL" }),
    });
    expect(await moveDecisionServerToModelsJson(controller, "vscode", "local-decider")).toEqual({
      ok: false,
      message: "another base URL",
    });
    expect(global[SERVERS]).toEqual([SERVER]);
    expect(updates).toEqual([]);
  });

  it("keeps both and says so when VS Code rejects the removal, and names a workspace value", async () => {
    const { controller } = rig({
      global: { [SERVERS]: [SERVER] },
      failUpdate: true,
      workspaceServers: [SERVER],
      add: async () => ({ ok: true, created: true, addedKey: false }),
    });
    const result = await moveDecisionServerToModelsJson(controller, "vscode", "local-decider");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings.join("\n")).toContain("VS Code did not remove it");
    expect(result.warnings.join("\n")).toContain("workspace value");
  });

  it("refuses a page, a remote window, an unknown name and a name models.json already declares, without writing", async () => {
    const add = vi.fn(async () => ({ ok: true as const, created: true, addedKey: true }));
    const local = rig({
      global: { [SERVERS]: [SERVER] },
      add,
      declared: [{ ...SERVER, name: "declared" }],
    });
    expect(
      await moveDecisionServerToModelsJson(local.controller, "page", "local-decider"),
    ).toMatchObject({ ok: false });
    expect(await moveDecisionServerToModelsJson(local.controller, "vscode", "nope")).toMatchObject({
      ok: false,
    });
    expect(
      await moveDecisionServerToModelsJson(local.controller, "vscode", "declared"),
    ).toMatchObject({ ok: false });
    const remote = rig({ global: { [SERVERS]: [SERVER] }, add, remote: true });
    expect(
      await moveDecisionServerToModelsJson(remote.controller, "vscode", "local-decider"),
    ).toMatchObject({ ok: false });
    expect(add).not.toHaveBeenCalled();
  });
});
