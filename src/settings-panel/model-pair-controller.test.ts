import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import lockfile from "proper-lockfile";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  SettingsPanelController,
  type SettingsPanelHost,
  type SettingsSurface,
  type SettingsWriteRequest,
  type VscodeInspection,
} from "./controller.ts";
import { MODEL_PAIRS, type ModelPairDef } from "./model-pairs.ts";
import { CURRENT_SETTINGS_STAGE, SETTINGS_ROWS } from "./rows.ts";
import { type VscodeRow, buildVscodeRows } from "./vscode-rows.ts";

const manifest = JSON.parse(
  fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
    "utf-8",
  ),
);
const vscodeRows = buildVscodeRows(manifest);

function model(provider: string, id: string, extra: Record<string, unknown>): Model<Api> {
  return { provider, id, name: id, contextWindow: 200000, ...extra } as unknown as Model<Api>;
}

const plain = model("local", "plain-model", { reasoning: false });
const thinker = model("anthropic", "thinker", { reasoning: true });
const extended = model("openai", "big", { reasoning: true, thinkingLevelMap: { xhigh: "xhigh" } });
const available = [plain, thinker, extended];

const PAIR_KEYS = MODEL_PAIRS.flatMap((pair) => [
  pair.providerKey,
  pair.modelKey,
  ...(pair.thinkingKey ? [pair.thinkingKey] : []),
]);
const CHILD_SESSION_KEYS = PAIR_KEYS.filter((key) => key.startsWith("pi.childSession.model."));

function pairOf(id: string): ModelPairDef {
  return MODEL_PAIRS.find((pair) => pair.id === id)!;
}

let root: string;
let agentDir: string;
let cwd: string;

function settingsFile(): string {
  return path.join(agentDir, "settings.json");
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

interface RigOptions {
  settings?: Record<string, unknown>;
  global?: Record<string, unknown>;
  workspace?: Record<string, unknown>;
  project?: Record<string, unknown>;
  trusted?: boolean;
  failUpdateOf?: string[];
  failRestoreOf?: string[];
  remote?: boolean;
  models?: readonly Model<Api>[] | null;
  without?: ("vscodeUpdate" | "vscodeInspect" | "afterVscodeWrite")[];
  afterError?: Error;
  throwOnRead?: string;
  withoutVscodeRows?: boolean;
  mapVscodeRows?: (row: VscodeRow) => VscodeRow;
  agentDirHook?: (call: number) => void;
}

function rig(options: RigOptions = {}) {
  fs.writeFileSync(
    settingsFile(),
    JSON.stringify(options.settings ?? { theme: "dark" }, null, 2),
    "utf-8",
  );
  if (options.project !== undefined) {
    fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, ".pi", "settings.json"),
      JSON.stringify(options.project, null, 2),
      "utf-8",
    );
  }
  const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: options.trusted ?? false });
  const global: Record<string, unknown> = { ...options.global };
  const updates: { key: string; value: unknown }[] = [];
  const inspected: string[] = [];
  const read: string[] = [];
  const after: string[] = [];
  const failed = new Set(options.failUpdateOf ?? []);
  const failRestore = new Set(options.failRestoreOf ?? []);
  const models = options.models === undefined ? available : options.models;
  let agentDirCalls = 0;
  const host: SettingsPanelHost = {
    writeTarget: () => sm,
    liveSessions: () => [],
    agentDir: () => {
      agentDirCalls += 1;
      options.agentDirHook?.(agentDirCalls);
      return agentDir;
    },
    vscodeSetting: (key) => {
      read.push(key);
      if (key === options.throwOnRead) throw new Error(`cannot read ${key}`);
      return key in global ? global[key] : vscodeRows.find((row) => row.key === key)?.default;
    },
    vscodeInspect: (key): VscodeInspection => {
      inspected.push(key);
      return { globalValue: global[key], workspaceValue: options.workspace?.[key] };
    },
    vscodeUpdate: async (key, value) => {
      const restoring = updates.some((update) => update.key === key) && failRestore.has(key);
      if (failed.has(key) || restoring) throw new Error(`VS Code rejected ${key}`);
      updates.push({ key, value });
      if (value === undefined) delete global[key];
      else global[key] = value;
    },
    afterVscodeWrite: (key) => {
      if (options.afterError) throw options.afterError;
      after.push(key);
    },
    vscodeRebuildsServices: (key) => CHILD_SESSION_KEYS.includes(key),
    vscodeRemoteWindow: () => options.remote ?? false,
    ...(models === null
      ? {}
      : {
          findSettingsModel: (provider: string, id: string) =>
            models.find((m) => m.provider === provider && m.id === id),
        }),
  };
  for (const name of options.without ?? []) delete host[name];
  const controller = new SettingsPanelController(
    host,
    SETTINGS_ROWS,
    CURRENT_SETTINGS_STAGE,
    options.withoutVscodeRows ? [] : vscodeRows.map(options.mapVscodeRows ?? ((row) => row)),
  );
  return { controller, sm, global, updates, inspected, read, after };
}

type Rig = ReturnType<typeof rig>;

type SetRequest = {
  kind: "model-pair";
  verb: "set";
  provider: string;
  modelId: string;
  thinking?: string;
};

function set(provider: string, modelId: string, thinking?: string): SetRequest {
  return {
    kind: "model-pair",
    verb: "set",
    provider,
    modelId,
    ...(thinking === undefined ? {} : { thinking }),
  };
}

const clear = { kind: "model-pair", verb: "clear" } as const;

function machineScoped(key: string): (row: VscodeRow) => VscodeRow {
  return (row) => (row.key === key ? { ...row, scope: "machine" } : row);
}

function put(r: Rig, id: string, request: unknown, surface: SettingsSurface = "vscode") {
  return r.controller.write(`modelPair:${id}`, request as SettingsWriteRequest, { surface });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "settings-model-pair-"));
  agentDir = path.join(root, "agent");
  cwd = path.join(root, "work");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("the model pairs of the snapshot", () => {
  it("lists the six pairs in table order, each with the key of its row", async () => {
    const r = rig();
    const snapshot = (await r.controller.snapshot("vscode"))!;
    expect(snapshot.modelPairs.map((view) => [view.id, view.key])).toEqual(
      MODEL_PAIRS.map((pair) => [pair.id, `modelPair:${pair.id}`]),
    );
  });

  it("leaves the keys of the pairs out of the settings.json rows and the VS Code rows", async () => {
    const r = rig();
    const snapshot = (await r.controller.snapshot("vscode"))!;
    expect(snapshot.rows.map((row) => row.key)).not.toContain("defaultProvider");
    expect(snapshot.rows.map((row) => row.key)).not.toContain("defaultModel");
    const shown = snapshot.vscodeRows.map((row) => row.key);
    for (const key of PAIR_KEYS) expect(shown, key).not.toContain(key);
    expect(snapshot.vscodeRows).toHaveLength(vscodeRows.length - 13);
  });

  it("still lists every other settings.json row, the default thinking level among them", async () => {
    const r = rig();
    const snapshot = (await r.controller.snapshot("vscode"))!;
    const expected = r.controller
      .visibleRows()
      .filter(
        (row) =>
          row.kind !== "model-map" && row.key !== "defaultProvider" && row.key !== "defaultModel",
      )
      .map((row) => row.key);
    expect(snapshot.rows.map((row) => row.key)).toEqual(expected);
    expect(expected).toContain("defaultThinkingLevel");
  });

  it("keeps a row for each key of a pair in the controller, for the Open setting check", () => {
    const r = rig();
    for (const key of PAIR_KEYS.filter((k) => k.startsWith("pi."))) {
      expect(r.controller.findVscodeRow(key), key).toBeDefined();
    }
    expect(r.controller.findRow("defaultProvider")).toBeDefined();
  });

  it("shows the provider and model settings.json holds for the default pair", async () => {
    const r = rig({ settings: { defaultProvider: "anthropic", defaultModel: "thinker" } });
    const view = (await r.controller.snapshot("vscode"))!.modelPairs.find(
      (p) => p.id === "default",
    )!;
    expect(view).toMatchObject({
      store: "settings-json",
      provider: "anthropic",
      model: "thinker",
      partial: false,
      usable: true,
      editable: true,
      readOnlyReason: null,
      openInVscode: false,
      reflect: "next-session",
      workspaceOverrides: [],
      projectOverrides: [],
    });
    expect(view.thinking).toBeUndefined();
  });

  it("names the keys a trusted project settings.json holds for the default pair, with its values", async () => {
    const r = rig({
      settings: { defaultProvider: "g", defaultModel: "gm" },
      project: { defaultProvider: "proj", defaultModel: "pm" },
      trusted: true,
    });
    const view = (await r.controller.snapshot("vscode"))!.modelPairs.find(
      (p) => p.id === "default",
    )!;
    expect(view).toMatchObject({ provider: "g", model: "gm" });
    expect(view.projectOverrides).toEqual([
      { key: "defaultProvider", value: "proj" },
      { key: "defaultModel", value: "pm" },
    ]);
  });

  it("does not call the default pair half set when the project completes the global key", async () => {
    const r = rig({
      settings: { defaultProvider: "g" },
      project: { defaultModel: "pm" },
      trusted: true,
    });
    const view = (await r.controller.snapshot("vscode"))!.modelPairs.find(
      (p) => p.id === "default",
    )!;
    expect(view).toMatchObject({ provider: "g", partial: false });
    expect(view.model).toBeUndefined();
  });

  it("names only the key the trusted project settings.json holds", async () => {
    const r = rig({
      settings: { defaultProvider: "g", defaultModel: "gm" },
      project: { defaultModel: "pm" },
      trusted: true,
    });
    const view = (await r.controller.snapshot("page"))!.modelPairs.find((p) => p.id === "default")!;
    expect(view.projectOverrides).toEqual([{ key: "defaultModel", value: "pm" }]);
  });

  it("names no project key when the project is not trusted", async () => {
    const r = rig({
      settings: { defaultProvider: "g", defaultModel: "gm" },
      project: { defaultProvider: "proj", defaultModel: "pm" },
      trusted: false,
    });
    const view = (await r.controller.snapshot("vscode"))!.modelPairs.find(
      (p) => p.id === "default",
    )!;
    expect(view).toMatchObject({ provider: "g", model: "gm" });
    expect(view.projectOverrides).toEqual([]);
  });

  it("names no project key for the VS Code pairs, whatever the project settings.json holds", async () => {
    const r = rig({
      project: {
        defaultProvider: "proj",
        "pi.workspaceSandbox.shellReviewProvider": "proj",
      },
      trusted: true,
    });
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    expect(
      views.filter((view) => view.id !== "default").map((view) => view.projectOverrides),
    ).toEqual([[], [], [], [], []]);
  });

  it("saves a set of the default pair to the global file and still names the project keys", async () => {
    const r = rig({
      settings: { defaultProvider: "g", defaultModel: "gm" },
      project: { defaultProvider: "proj", defaultModel: "pm" },
      trusted: true,
    });
    const outcome = await put(r, "default", set("anthropic", "thinker"), "page");
    expect(outcome.ok).toBe(true);
    expect(readJson(settingsFile())).toMatchObject({
      defaultProvider: "anthropic",
      defaultModel: "thinker",
    });
    const view = (await r.controller.snapshot("page"))!.modelPairs.find((p) => p.id === "default")!;
    expect(view).toMatchObject({ provider: "anthropic", model: "thinker" });
    expect(view.projectOverrides).toHaveLength(2);
  });

  it("shows the values VS Code holds for the VS Code pairs, thinking included", async () => {
    const r = rig({
      global: {
        "pi.workspaceSandbox.shellReviewProvider": "anthropic",
        "pi.workspaceSandbox.shellReviewModel": "thinker",
        "pi.childSession.model.proProvider": "openai",
        "pi.childSession.model.proModel": "big",
        "pi.childSession.model.proThinking": "xhigh",
      },
    });
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    const view = (id: string) => views.find((p) => p.id === id)!;
    expect(view("shellReview")).toMatchObject({ provider: "anthropic", model: "thinker" });
    expect(view("shellReview").thinking).toBeUndefined();
    expect(view("childSession.pro")).toMatchObject({
      provider: "openai",
      model: "big",
      thinking: "xhigh",
      usable: true,
    });
    expect(view("taskflowRouter")).toMatchObject({ provider: undefined, model: undefined });
  });

  it("gives an unset pair no provider, no model and no verdict on availability", async () => {
    const r = rig();
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    for (const view of views) {
      expect(view, view.id).toMatchObject({ partial: false, usable: null });
      expect(view.provider, view.id).toBeUndefined();
      expect(view.model, view.id).toBeUndefined();
    }
  });

  it("marks a pair with one of its two keys set as partial, for each store", async () => {
    const r = rig({
      settings: { defaultProvider: "anthropic" },
      global: { "pi.taskflow.routerModel": "thinker" },
    });
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    expect(views.filter((view) => view.partial).map((view) => view.id)).toEqual([
      "default",
      "taskflowRouter",
    ]);
  });

  it("says a saved pair is not usable when the list of models no longer has it", async () => {
    const r = rig({
      global: {
        "pi.workspaceSandbox.shellReviewProvider": "google",
        "pi.workspaceSandbox.shellReviewModel": "gone",
      },
    });
    const view = (await r.controller.snapshot("vscode"))!.modelPairs.find(
      (p) => p.id === "shellReview",
    )!;
    expect(view.usable).toBe(false);
  });

  it("does not say whether a saved pair is usable when the host cannot look models up", async () => {
    const r = rig({
      models: null,
      settings: { defaultProvider: "anthropic", defaultModel: "thinker" },
    });
    const view = (await r.controller.snapshot("vscode"))!.modelPairs.find(
      (p) => p.id === "default",
    )!;
    expect(view.usable).toBeNull();
  });

  it("is editable on every pair in a local window from a face, and from a page on every pair but the review model", async () => {
    const r = rig();
    for (const surface of ["vscode", "page"] as const) {
      const views = (await r.controller.snapshot(surface))!.modelPairs;
      for (const view of views) {
        const guarded = surface === "page" && view.id === "shellReview";
        expect(view, `${surface} ${view.id}`).toMatchObject({
          editable: !guarded,
          readOnlyReason: guarded ? "page-guard" : null,
          openInVscode: false,
        });
      }
    }
  });

  it("holds back the review model and the child session pairs in a remote window, with the window's reason", async () => {
    const r = rig({ remote: true });
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    expect(views.map((view) => [view.id, view.editable, view.readOnlyReason])).toEqual([
      ["default", true, null],
      ["shellReview", false, "remote-machine"],
      ["taskflowRouter", true, null],
      ["childSession.basic", false, "remote-machine"],
      ["childSession.pro", false, "remote-machine"],
      ["childSession.ultra", false, "remote-machine"],
    ]);
  });

  it("offers Open setting on the held back pairs to a face of VS Code and to no page", async () => {
    const r = rig({ remote: true });
    const face = (await r.controller.snapshot("vscode"))!.modelPairs;
    const page = (await r.controller.snapshot("page"))!.modelPairs;
    expect(face.filter((view) => view.openInVscode).map((view) => view.id)).toEqual([
      "shellReview",
      "childSession.basic",
      "childSession.pro",
      "childSession.ultra",
    ]);
    expect(page.filter((view) => view.openInVscode)).toEqual([]);
    expect(page.filter((view) => !view.editable).map((view) => view.id)).toEqual([
      "shellReview",
      "childSession.basic",
      "childSession.pro",
      "childSession.ultra",
    ]);
  });

  it("opens a held back pair through the first key of the pair", async () => {
    const r = rig({ remote: true });
    const view = (await r.controller.snapshot("vscode"))!.modelPairs.find(
      (p) => p.id === "childSession.basic",
    )!;
    expect(view.keys.provider).toBe("pi.childSession.model.basicProvider");
    expect(r.controller.canOpenVscodeSetting(view.keys.provider, "vscode")).toBe(true);
    expect(r.controller.canOpenVscodeSetting(view.keys.provider, "page")).toBe(false);
  });

  it("classes the reflect time of a pair from its keys", async () => {
    const r = rig();
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    expect(views.map((view) => [view.id, view.reflect])).toEqual([
      ["default", "next-session"],
      ["shellReview", "next-use"],
      ["taskflowRouter", "next-use"],
      ["childSession.basic", "services-rebuild"],
      ["childSession.pro", "services-rebuild"],
      ["childSession.ultra", "services-rebuild"],
    ]);
  });

  it("reports a workspace override of one key only, and then names the pair as overridden", async () => {
    const r = rig({
      global: {
        "pi.taskflow.routerProvider": "anthropic",
        "pi.taskflow.routerModel": "thinker",
      },
      workspace: { "pi.taskflow.routerProvider": "openai" },
    });
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    const router = views.find((view) => view.id === "taskflowRouter")!;
    expect(router.workspaceOverrides).toEqual([
      { key: "pi.taskflow.routerProvider", layer: "workspace", value: "openai" },
    ]);
    expect(router.reflect).toBe("workspace-override");
    expect(views.find((view) => view.id === "shellReview")!.reflect).toBe("next-use");
  });

  it("never looks up a workspace value for the review model keys, which are machine-scoped", async () => {
    const r = rig({
      workspace: { "pi.workspaceSandbox.shellReviewProvider": "openai" },
    });
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    expect(
      r.inspected.filter((key) =>
        [
          "pi.workspaceSandbox.shellReviewProvider",
          "pi.workspaceSandbox.shellReviewModel",
        ].includes(key),
      ),
    ).toEqual([]);
    expect(views.find((view) => view.id === "shellReview")!.workspaceOverrides).toEqual([]);
  });

  it("never looks up a workspace value for a machine-scoped key of a pair", async () => {
    const r = rig({ workspace: { "pi.childSession.model.basicProvider": "openai" } });
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    expect(r.inspected.filter((key) => CHILD_SESSION_KEYS.includes(key))).toEqual([]);
    expect(
      views.filter((view) => view.id.startsWith("childSession.")).map((v) => v.workspaceOverrides),
    ).toEqual([[], [], []]);
  });

  it("costs only its own pair a key that cannot be read, and says why", async () => {
    const r = rig({ throwOnRead: "pi.taskflow.routerModel" });
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    expect(views.find((view) => view.id === "taskflowRouter")!.readError).toContain(
      "pi.taskflow.routerModel",
    );
    expect(views.filter((view) => view.readError !== undefined)).toHaveLength(1);
  });

  it("names the row each VS Code pair goes before, so the pair takes the place of its first key", async () => {
    const r = rig();
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    expect(views.map((view) => [view.id, view.beforeKey])).toEqual([
      ["default", null],
      ["shellReview", null],
      ["taskflowRouter", "pi.taskflow.reminderMode"],
      ["childSession.basic", "pi.childSession.mcp.declaredChildren"],
      ["childSession.pro", "pi.childSession.mcp.declaredChildren"],
      ["childSession.ultra", "pi.childSession.mcp.declaredChildren"],
    ]);
  });

  it("has only the default pair when the controller has no VS Code rows", async () => {
    const r = rig({ withoutVscodeRows: true });
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    expect(views.map((view) => view.id)).toEqual(["default"]);
  });

  it("holds a pair back when a key other than its first is the one the window holds back", async () => {
    const r = rig({ remote: true, mapVscodeRows: machineScoped("pi.taskflow.routerModel") });
    const views = (await r.controller.snapshot("vscode"))!.modelPairs;
    expect(views.find((view) => view.id === "taskflowRouter")).toMatchObject({
      editable: false,
      readOnlyReason: "remote-machine",
    });
    expect(views.find((view) => view.id === "default")).toMatchObject({
      editable: true,
      readOnlyReason: null,
    });
  });
});

describe("a write that names one key of a pair", () => {
  const SINGLE_KEYS = PAIR_KEYS;

  it.each(SINGLE_KEYS)("refuses a value for %s from a face and from a page", async (key) => {
    const r = rig();
    const before = fs.readFileSync(settingsFile());
    for (const surface of ["vscode", "page"] as const) {
      const outcome = await r.controller.write(key, { kind: "value", value: "x" }, { surface });
      expect(!outcome.ok && outcome.reason, `${surface} ${key}`).toBe("invalid");
      expect(!outcome.ok && outcome.message).toContain("pair");
    }
    expect(r.updates).toEqual([]);
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it.each(SINGLE_KEYS)("refuses a reset of %s", async (key) => {
    const r = rig({ settings: { defaultProvider: "anthropic", defaultModel: "thinker" } });
    const before = fs.readFileSync(settingsFile());
    const outcome = await r.controller.write(key, { kind: "reset" }, { surface: "vscode" });
    expect(!outcome.ok && outcome.reason).toBe("invalid");
    expect(!outcome.ok && outcome.message).toContain("pair");
    expect(r.updates).toEqual([]);
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it("refuses it as invalid also where a remote window holds the key back", async () => {
    const r = rig({ remote: true });
    const outcome = await r.controller.write(
      "pi.childSession.model.basicProvider",
      { kind: "value", value: "x" },
      { surface: "vscode" },
    );
    expect(!outcome.ok && outcome.reason).toBe("invalid");
  });

  it("points the refusal at the pair row", async () => {
    const r = rig();
    const outcome = await r.controller.write(
      "pi.taskflow.routerModel",
      { kind: "value", value: "x" },
      { surface: "vscode" },
    );
    expect(!outcome.ok && outcome.message).toContain(pairOf("taskflowRouter").label);
  });

  it("still writes a key that only resembles one of a pair", async () => {
    const r = rig();
    const outcome = await r.controller.write(
      "pi.childSession.stopGraceSeconds",
      { kind: "value", value: 5 },
      { surface: "vscode" },
    );
    expect(outcome.ok).toBe(true);
    expect(r.updates).toEqual([{ key: "pi.childSession.stopGraceSeconds", value: 5 }]);
  });
});

describe("setting a VS Code pair", () => {
  it("writes the provider and then the model, and no thinking for a pair that has none", async () => {
    const r = rig();
    const outcome = await put(r, "shellReview", set("anthropic", "thinker"));
    expect(outcome).toMatchObject({
      ok: true,
      key: "modelPair:shellReview",
      priorErrors: [],
      warnings: [],
    });
    expect(outcome.ok && "reflect" in outcome).toBe(false);
    expect(r.updates).toEqual([
      { key: "pi.workspaceSandbox.shellReviewProvider", value: "anthropic" },
      { key: "pi.workspaceSandbox.shellReviewModel", value: "thinker" },
    ]);
  });

  it("writes the provider, the model and then the thinking level of a child session pair", async () => {
    const r = rig();
    const outcome = await put(r, "childSession.pro", set("openai", "big", "xhigh"));
    expect(outcome.ok).toBe(true);
    expect(r.updates).toEqual([
      { key: "pi.childSession.model.proProvider", value: "openai" },
      { key: "pi.childSession.model.proModel", value: "big" },
      { key: "pi.childSession.model.proThinking", value: "xhigh" },
    ]);
  });

  it("accepts inherit for any model, and a level that model supports", async () => {
    const r = rig();
    expect((await put(r, "childSession.basic", set("local", "plain-model", "inherit"))).ok).toBe(
      true,
    );
    expect((await put(r, "childSession.basic", set("local", "plain-model", "off"))).ok).toBe(true);
    expect((await put(r, "childSession.ultra", set("anthropic", "thinker", "high"))).ok).toBe(true);
  });

  it("runs the hook after the write once for each key written", async () => {
    const r = rig();
    await put(r, "childSession.basic", set("anthropic", "thinker", "low"));
    expect(r.after).toEqual([
      "pi.childSession.model.basicProvider",
      "pi.childSession.model.basicModel",
      "pi.childSession.model.basicThinking",
    ]);
  });

  it("warns for each written key a workspace value overrides, and still succeeds", async () => {
    const r = rig({ workspace: { "pi.taskflow.routerModel": "other" } });
    const outcome = await put(r, "taskflowRouter", set("anthropic", "thinker"));
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.warnings).toHaveLength(1);
    expect(outcome.ok && outcome.warnings[0]).toContain("pi.taskflow.routerModel");
  });

  it("warns when the hook fails, with the key that failed, and still succeeds", async () => {
    const r = rig({ afterError: new Error("refresh failed") });
    const outcome = await put(r, "shellReview", set("anthropic", "thinker"));
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.warnings.join("\n")).toContain("refresh failed");
    expect(r.updates).toHaveLength(2);
  });

  it("writes through a page as well in a local window", async () => {
    const r = rig();
    const outcome = await put(r, "taskflowRouter", set("anthropic", "thinker"), "page");
    expect(outcome.ok).toBe(true);
    expect(r.updates.map((update) => update.key)).toEqual([
      "pi.taskflow.routerProvider",
      "pi.taskflow.routerModel",
    ]);
  });
});

describe("clearing a VS Code pair", () => {
  it("clears the Global value of the provider and the model", async () => {
    const r = rig({
      global: {
        "pi.workspaceSandbox.shellReviewProvider": "anthropic",
        "pi.workspaceSandbox.shellReviewModel": "thinker",
      },
    });
    const outcome = await put(r, "shellReview", clear);
    expect(outcome).toMatchObject({ ok: true, key: "modelPair:shellReview" });
    expect(r.updates).toEqual([
      { key: "pi.workspaceSandbox.shellReviewProvider", value: undefined },
      { key: "pi.workspaceSandbox.shellReviewModel", value: undefined },
    ]);
    expect(r.global).toEqual({});
  });

  it("leaves the thinking level of a child session pair alone", async () => {
    const r = rig({
      global: {
        "pi.childSession.model.basicProvider": "anthropic",
        "pi.childSession.model.basicModel": "thinker",
        "pi.childSession.model.basicThinking": "high",
      },
    });
    const outcome = await put(r, "childSession.basic", clear);
    expect(outcome.ok).toBe(true);
    expect(r.updates.map((update) => update.key)).toEqual([
      "pi.childSession.model.basicProvider",
      "pi.childSession.model.basicModel",
    ]);
    expect(r.global).toEqual({ "pi.childSession.model.basicThinking": "high" });
  });

  it("needs no model list: a pair of a model that is gone can be cleared", async () => {
    const r = rig({
      models: null,
      global: {
        "pi.taskflow.routerProvider": "google",
        "pi.taskflow.routerModel": "gone",
      },
    });
    const outcome = await put(r, "taskflowRouter", clear);
    expect(outcome.ok).toBe(true);
    expect(r.global).toEqual({});
  });
});

describe("a VS Code pair write that fails half way", () => {
  const PRIOR = {
    "pi.childSession.model.proProvider": "old-provider",
    "pi.childSession.model.proModel": "old-model",
  };

  it("fails with nothing to restore when the first key is refused", async () => {
    const r = rig({ global: PRIOR, failUpdateOf: ["pi.childSession.model.proProvider"] });
    const outcome = await put(r, "childSession.pro", set("openai", "big", "xhigh"));
    expect(outcome).toMatchObject({ ok: false, key: "modelPair:childSession.pro" });
    expect(!outcome.ok && outcome.reason).toBe("write-failed");
    expect(!outcome.ok && outcome.message).toContain("pi.childSession.model.proProvider");
    expect(r.updates).toEqual([]);
    expect(r.global).toEqual(PRIOR);
    expect(r.after).toEqual([]);
  });

  it("puts the provider back to its earlier Global value when the model is refused", async () => {
    const r = rig({ global: PRIOR, failUpdateOf: ["pi.childSession.model.proModel"] });
    const outcome = await put(r, "childSession.pro", set("openai", "big", "xhigh"));
    expect(!outcome.ok && outcome.reason).toBe("write-failed");
    expect(!outcome.ok && outcome.message).toContain("pi.childSession.model.proModel");
    expect(r.updates).toEqual([
      { key: "pi.childSession.model.proProvider", value: "openai" },
      { key: "pi.childSession.model.proProvider", value: "old-provider" },
    ]);
    expect(r.global).toEqual(PRIOR);
  });

  it("puts every key written back, the last first, when the thinking level is refused", async () => {
    const r = rig({ global: PRIOR, failUpdateOf: ["pi.childSession.model.proThinking"] });
    const outcome = await put(r, "childSession.pro", set("openai", "big", "xhigh"));
    expect(!outcome.ok && outcome.reason).toBe("write-failed");
    expect(r.updates).toEqual([
      { key: "pi.childSession.model.proProvider", value: "openai" },
      { key: "pi.childSession.model.proModel", value: "big" },
      { key: "pi.childSession.model.proModel", value: "old-model" },
      { key: "pi.childSession.model.proProvider", value: "old-provider" },
    ]);
    expect(r.global).toEqual(PRIOR);
    expect(!outcome.ok && outcome.message).toMatch(/restored/i);
  });

  it("clears a key that had no Global value before, when putting it back", async () => {
    const r = rig({ failUpdateOf: ["pi.workspaceSandbox.shellReviewModel"] });
    await put(r, "shellReview", set("anthropic", "thinker"));
    expect(r.updates).toEqual([
      { key: "pi.workspaceSandbox.shellReviewProvider", value: "anthropic" },
      { key: "pi.workspaceSandbox.shellReviewProvider", value: undefined },
    ]);
    expect(r.global).toEqual({});
  });

  it("puts a cleared pair back when the model could not be cleared", async () => {
    const prior = {
      "pi.taskflow.routerProvider": "anthropic",
      "pi.taskflow.routerModel": "thinker",
    };
    const r = rig({ global: prior, failUpdateOf: ["pi.taskflow.routerModel"] });
    const outcome = await put(r, "taskflowRouter", clear);
    expect(!outcome.ok && outcome.reason).toBe("write-failed");
    expect(r.global).toEqual(prior);
  });

  it("says which keys it could not put back, and still fails", async () => {
    const r = rig({
      global: PRIOR,
      failUpdateOf: ["pi.childSession.model.proThinking"],
      failRestoreOf: ["pi.childSession.model.proModel"],
    });
    const outcome = await put(r, "childSession.pro", set("openai", "big", "xhigh"));
    expect(!outcome.ok && outcome.reason).toBe("write-failed");
    expect(!outcome.ok && outcome.message).toContain("pi.childSession.model.proModel");
    expect(!outcome.ok && outcome.message).toMatch(/not (be )?restored|could not restore/i);
    expect(r.global).toMatchObject({
      "pi.childSession.model.proProvider": "old-provider",
      "pi.childSession.model.proModel": "big",
    });
  });

  it("runs no hook for a write that failed", async () => {
    const r = rig({ failUpdateOf: ["pi.workspaceSandbox.shellReviewModel"] });
    await put(r, "shellReview", set("anthropic", "thinker"));
    expect(r.after).toEqual([]);
  });

  it("does not guess the earlier value of a key it cannot inspect, and says so", async () => {
    const r = rig({
      without: ["vscodeInspect"],
      failUpdateOf: ["pi.workspaceSandbox.shellReviewModel"],
    });
    const outcome = await put(r, "shellReview", set("anthropic", "thinker"));
    expect(!outcome.ok && outcome.reason).toBe("write-failed");
    expect(!outcome.ok && outcome.message).toContain("pi.workspaceSandbox.shellReviewProvider");
    expect(!outcome.ok && outcome.message).toContain("earlier value is unknown");
    expect(r.updates).toEqual([
      { key: "pi.workspaceSandbox.shellReviewProvider", value: "anthropic" },
    ]);
  });
});

describe("the checks before a pair is written", () => {
  function expectNothingWritten(r: Rig) {
    expect(r.updates).toEqual([]);
    expect(r.after).toEqual([]);
  }

  it("refuses an id that is not in the table, as an unknown key", async () => {
    const r = rig();
    const outcome = await r.controller.write("modelPair:nope", set("a", "b"), {
      surface: "vscode",
    });
    expect(!outcome.ok && outcome.reason).toBe("unknown-key");
    expectNothingWritten(r);
  });

  it("refuses a pair a remote window holds back, with the reason of the window", async () => {
    const r = rig({ remote: true });
    const outcome = await put(r, "childSession.basic", set("anthropic", "thinker", "low"));
    expect(outcome).toMatchObject({ ok: false, reason: "readonly" });
    expect(!outcome.ok && outcome.vscodeKey).toBe("pi.childSession.model.basicProvider");
    expect(!outcome.ok && outcome.message).toMatch(/remote window/);
    expectNothingWritten(r);
  });

  it("refuses a clear of a pair a remote window holds back", async () => {
    const r = rig({ remote: true });
    const outcome = await put(r, "childSession.basic", clear);
    expect(!outcome.ok && outcome.reason).toBe("readonly");
    expectNothingWritten(r);
  });

  it("refuses a write of a pair when a key other than its first is the one the window holds back", async () => {
    const r = rig({ remote: true, mapVscodeRows: machineScoped("pi.taskflow.routerModel") });
    for (const request of [set("anthropic", "thinker"), clear]) {
      const outcome = await put(r, "taskflowRouter", request);
      expect(outcome, request.verb).toMatchObject({ ok: false, reason: "readonly" });
      expect(!outcome.ok && outcome.vscodeKey).toBe("pi.taskflow.routerModel");
    }
    expectNothingWritten(r);
  });

  it.each([
    ["a model the credentials do not give", set("google", "offline-model", "low")],
    ["a thinking level the model does not support", set("local", "plain-model", "high")],
  ])(
    "judges whether the window holds a pair back before the checks of a set: %s",
    async (_name, request) => {
      const r = rig({ remote: true });
      const outcome = await put(r, "childSession.basic", request);
      expect(outcome).toMatchObject({ ok: false, reason: "readonly" });
      expectNothingWritten(r);
    },
  );

  it("still writes the pairs of that window that are not machine-scoped", async () => {
    const r = rig({ remote: true });
    expect((await put(r, "default", set("anthropic", "thinker"))).ok).toBe(true);
    expect((await put(r, "taskflowRouter", clear)).ok).toBe(true);
  });

  it("refuses the review model pair in that window, as it is machine-scoped", async () => {
    const r = rig({ remote: true });
    const outcome = await put(r, "shellReview", set("anthropic", "thinker"));
    expect(outcome).toMatchObject({ ok: false, reason: "readonly" });
    expectNothingWritten(r);
  });

  it.each([
    ["an empty provider", set("", "thinker")],
    ["an empty model id", set("anthropic", "")],
    ["a provider that is no string", { ...set("anthropic", "thinker"), provider: 3 }],
    ["a model id that is no string", { ...set("anthropic", "thinker"), modelId: null }],
    ["a verb that is neither set nor clear", { kind: "model-pair", verb: "reset" }],
    ["a request of another kind", { kind: "value", value: "x" }],
    ["a thinking level that is no string", { ...set("anthropic", "thinker"), thinking: 3 }],
  ])("refuses %s as invalid", async (_name, request) => {
    const r = rig();
    const outcome = await put(r, "shellReview", request);
    expect(!outcome.ok && outcome.reason).toBe("invalid");
    expectNothingWritten(r);
  });

  it("refuses a thinking level for a pair that has none", async () => {
    const r = rig();
    const outcome = await put(r, "shellReview", set("anthropic", "thinker", "high"));
    expect(!outcome.ok && outcome.reason).toBe("invalid");
    expectNothingWritten(r);
  });

  it("refuses a child session pair set without a thinking level", async () => {
    const r = rig();
    const outcome = await put(r, "childSession.basic", set("anthropic", "thinker"));
    expect(!outcome.ok && outcome.reason).toBe("invalid");
    expectNothingWritten(r);
  });

  it("refuses a model the credentials do not give now, as unavailable", async () => {
    const r = rig();
    const outcome = await put(r, "shellReview", set("google", "offline-model"));
    expect(outcome).toMatchObject({ ok: false, reason: "unavailable" });
    expect(!outcome.ok && outcome.message).toContain("google/offline-model");
    expectNothingWritten(r);
  });

  it("refuses a set as unavailable when the host cannot look models up", async () => {
    const r = rig({ models: null });
    for (const id of ["shellReview", "default"]) {
      const outcome = await put(r, id, set("anthropic", "thinker"));
      expect(!outcome.ok && outcome.reason, id).toBe("unavailable");
    }
    expectNothingWritten(r);
    expect(readJson(settingsFile())).toEqual({ theme: "dark" });
  });

  it("refuses a thinking level the model does not support, naming the levels it does", async () => {
    const r = rig();
    const outcome = await put(r, "childSession.basic", set("local", "plain-model", "high"));
    expect(outcome).toMatchObject({ ok: false, reason: "unsupported-level" });
    expect(!outcome.ok && outcome.message).toContain("off");
    expectNothingWritten(r);
  });

  it("refuses xhigh for a model whose levels stop at high", async () => {
    const r = rig();
    const outcome = await put(r, "childSession.basic", set("anthropic", "thinker", "xhigh"));
    expect(!outcome.ok && outcome.reason).toBe("unsupported-level");
    expectNothingWritten(r);
  });

  it("refuses a thinking level that is not a level at all", async () => {
    const r = rig();
    const outcome = await put(r, "childSession.basic", set("anthropic", "thinker", "extreme"));
    expect(!outcome.ok && outcome.reason).toBe("unsupported-level");
    expectNothingWritten(r);
  });

  it("fails a VS Code pair as unavailable when the host has no way to store a setting", async () => {
    const r = rig({ without: ["vscodeUpdate"] });
    for (const request of [set("anthropic", "thinker"), clear]) {
      const outcome = await put(r, "shellReview", request);
      expect(!outcome.ok && outcome.reason).toBe("unavailable");
    }
    expectNothingWritten(r);
  });

  it("judges the key of a pair before the rows of VS Code and settings.json", async () => {
    const r = rig();
    const outcome = await r.controller.write(
      "modelPair:default",
      { kind: "value", value: "x" },
      { surface: "vscode" },
    );
    expect(!outcome.ok && outcome.reason).toBe("invalid");
    expect(!outcome.ok && outcome.key).toBe("modelPair:default");
  });

  it("applies the same checks to a write from a page", async () => {
    const r = rig();
    const outcome = await put(r, "taskflowRouter", set("google", "offline-model"), "page");
    expect(!outcome.ok && outcome.reason).toBe("unavailable");
    expectNothingWritten(r);
  });
});

describe("the default pair", () => {
  it("writes the provider and the model with one setter call, and the file holds both", async () => {
    const r = rig({ settings: { theme: "dark" } });
    const spy = vi.spyOn(r.sm, "setDefaultModelAndProvider");
    const outcome = await put(r, "default", set("anthropic", "thinker"));
    expect(outcome).toMatchObject({
      ok: true,
      key: "modelPair:default",
      reflect: "next-session",
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("anthropic", "thinker");
    expect(readJson(settingsFile())).toMatchObject({
      theme: "dark",
      defaultProvider: "anthropic",
      defaultModel: "thinker",
    });
    expect(r.updates).toEqual([]);
  });

  it("writes no VS Code setting and needs no VS Code", async () => {
    const r = rig({ without: ["vscodeUpdate", "vscodeInspect", "afterVscodeWrite"] });
    const outcome = await put(r, "default", set("anthropic", "thinker"));
    expect(outcome.ok).toBe(true);
  });

  it("takes the checks of a set: a model the credentials do not give is refused", async () => {
    const r = rig();
    const outcome = await put(r, "default", set("google", "offline-model"));
    expect(!outcome.ok && outcome.reason).toBe("unavailable");
    expect(readJson(settingsFile())).toEqual({ theme: "dark" });
  });

  it("refuses a thinking level, since the pair has none", async () => {
    const r = rig();
    const outcome = await put(r, "default", set("anthropic", "thinker", "high"));
    expect(!outcome.ok && outcome.reason).toBe("invalid");
    expect(readJson(settingsFile())).toEqual({ theme: "dark" });
  });

  it("removes the model and then the provider on a clear, and keeps the other keys", async () => {
    const r = rig({
      settings: { theme: "dark", defaultProvider: "anthropic", defaultModel: "thinker" },
    });
    const outcome = await put(r, "default", clear);
    expect(outcome).toMatchObject({ ok: true, key: "modelPair:default", reflect: "next-session" });
    expect(readJson(settingsFile())).toEqual({ theme: "dark" });
    expect(r.sm.getDefaultProvider()).toBeUndefined();
    expect(r.sm.getDefaultModel()).toBeUndefined();
  });

  it("clears a pair a model of which is no longer available", async () => {
    const r = rig({
      models: null,
      settings: { defaultProvider: "google", defaultModel: "gone" },
    });
    const outcome = await put(r, "default", clear);
    expect(outcome.ok).toBe(true);
    expect(readJson(settingsFile())).toEqual({});
  });

  it("reports the key that is left when the provider cannot be removed after the model", async () => {
    let release: (() => void) | undefined;
    const r = rig({
      settings: { theme: "dark", defaultProvider: "anthropic", defaultModel: "thinker" },
      agentDirHook: (call) => {
        if (call === 2) release = lockfile.lockSync(settingsFile(), { realpath: false });
      },
    });
    let outcome: Awaited<ReturnType<typeof put>>;
    try {
      outcome = await put(r, "default", clear);
    } finally {
      release?.();
    }
    expect(outcome).toMatchObject({ ok: false, key: "modelPair:default" });
    expect(!outcome.ok && outcome.message).toContain("defaultProvider");
    expect(!outcome.ok && outcome.message).toContain("defaultModel");
    expect(readJson(settingsFile())).toEqual({ theme: "dark", defaultProvider: "anthropic" });
  });
});
