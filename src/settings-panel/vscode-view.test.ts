import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  SettingsPanelController,
  type SettingsPanelHost,
  type SettingsSurface,
  type VscodeInspection,
} from "./controller.ts";
import { SDK_LOOKUP_SETTING_KEYS } from "../claude-agent-sdk/manager.ts";
import { MODEL_PAIRS, modelPairSettingKeys } from "./model-pairs.ts";
import { CURRENT_SETTINGS_STAGE, SETTINGS_ROWS } from "./rows.ts";
import {
  buildVscodeRows,
  isUiConfigKey,
  vscodeReflectOf,
  vscodeWorkspaceOverride,
} from "./vscode-rows.ts";

const manifest = JSON.parse(
  fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
    "utf-8",
  ),
);
const vscodeRows = buildVscodeRows(manifest);

const manifestDefinitions: [string, { scope?: string }][] = manifest.contributes.configuration
  .flatMap((section: { properties: Record<string, { scope?: string }> }) =>
    Object.entries(section.properties),
  )
  .filter(([key]: [string, unknown]) => key.startsWith("pi."));
const manifestKeys = manifestDefinitions.map(([key]) => key);
const pairKeys = new Set(
  MODEL_PAIRS.filter((pair) => pair.store === "vscode").flatMap(modelPairSettingKeys),
);
const shownKeys = manifestKeys.filter((key) => !pairKeys.has(key));
const shownRows = vscodeRows.filter((row) => !pairKeys.has(row.key));
const pairProviderKeys = new Set(MODEL_PAIRS.map((pair) => pair.providerKey));
const workspaceIgnoredKeys = manifestDefinitions
  .filter(([, definition]) => definition.scope === "machine" || definition.scope === "application")
  .map(([key]) => key);

interface RigOptions {
  values?: Record<string, unknown>;
  inspections?: Record<string, VscodeInspection>;
  rebuildKeys?: readonly string[];
  settingErrors?: Record<string, Error>;
  inspectErrors?: Record<string, Error>;
  without?: ("vscodeSetting" | "vscodeInspect" | "vscodeRebuildsServices")[];
  noSession?: boolean;
  remoteWindow?: boolean;
}

function rig(options: RigOptions = {}) {
  const asked: string[] = [];
  const inspected: string[] = [];
  const rebuildAsked: string[] = [];
  const rebuildKeys = new Set(options.rebuildKeys ?? []);
  const host: SettingsPanelHost = {
    writeTarget: () => (options.noSession ? undefined : SettingsManager.inMemory()),
    liveSessions: () => [],
    agentDir: () => "unused",
    vscodeSetting: (key) => {
      asked.push(key);
      const error = options.settingErrors?.[key];
      if (error) throw error;
      return options.values?.[key];
    },
    vscodeInspect: (key) => {
      inspected.push(key);
      const error = options.inspectErrors?.[key];
      if (error) throw error;
      return options.inspections?.[key];
    },
    vscodeRebuildsServices: (key) => {
      rebuildAsked.push(key);
      return rebuildKeys.has(key);
    },
    vscodeRemoteWindow: () => options.remoteWindow ?? false,
  };
  for (const name of options.without ?? []) delete host[name];
  const controller = new SettingsPanelController(
    host,
    SETTINGS_ROWS,
    CURRENT_SETTINGS_STAGE,
    vscodeRows,
  );
  return { controller, asked, inspected, rebuildAsked };
}

type Rig = ReturnType<typeof rig>;

async function viewOf(r: Rig, key: string) {
  const snapshot = await r.controller.snapshot();
  const view = snapshot!.vscodeRows.find((row) => row.key === key);
  expect(view, key).toBeDefined();
  return view!;
}

describe("the VS Code setting views of the settings snapshot", () => {
  it("has one view per pi.* key of the manifest in manifest order, apart from the settings.json rows and the keys of a model pair", async () => {
    const r = rig();

    const snapshot = (await r.controller.snapshot())!;

    expect(manifestKeys.length).toBeGreaterThan(50);
    expect(pairKeys.size).toBe(13);
    expect(shownKeys).toHaveLength(manifestKeys.length - 13);
    expect(snapshot.vscodeRows.map((row) => row.key)).toEqual(shownKeys);
    expect(snapshot.rows.some((row) => row.key.startsWith("pi."))).toBe(false);
    expect(snapshot.rows.map((row) => row.key)).toEqual(
      r.controller
        .visibleRows()
        .filter(
          (row) =>
            row.kind !== "model-map" && row.key !== "defaultProvider" && row.key !== "defaultModel",
        )
        .map((row) => row.key),
    );
  });

  it.each<[SettingsSurface, boolean, number, string[]]>([
    ["vscode", false, 0, []],
    ["page", false, 19, ["page-guard", "page-browser-access"]],
    ["vscode", true, 15, ["remote-machine"]],
    ["page", true, 29, ["remote-machine", "page-guard", "page-browser-access"]],
  ])(
    "carries every manifest row, with the value, the override, the class and what the %s surface may do with it added (remote window: %s)",
    async (surface, remoteWindow, changedRows, reasons) => {
      const r = rig({ remoteWindow });

      const snapshot = (await r.controller.snapshot(surface))!;

      for (const view of snapshot.vscodeRows) {
        expect(typeof view.editable, view.key).toBe("boolean");
        expect(typeof view.openInVscode, view.key).toBe("boolean");
      }
      expect(
        snapshot.vscodeRows.map(
          ({
            value: _value,
            workspaceOverride: _override,
            reflect: _reflect,
            editable: _editable,
            openInVscode: _openInVscode,
            readOnlyReason: _readOnlyReason,
            ...row
          }) => row,
        ),
      ).toEqual(shownRows.map(({ readOnlyReason: _manifestReason, ...row }) => row));
      const changed = snapshot.vscodeRows.filter(
        (view, index) => view.readOnlyReason !== shownRows[index]!.readOnlyReason,
      );
      expect(changed).toHaveLength(changedRows);
      expect(changed.every((view) => reasons.includes(view.readOnlyReason!))).toBe(true);
    },
  );

  it("returns no snapshot, and reads nothing from VS Code, before the first session", async () => {
    const r = rig({ noSession: true });

    expect(await r.controller.snapshot()).toBeUndefined();
    expect(r.asked).toEqual([]);
    expect(r.inspected).toEqual([]);
  });
});

describe("the value of a VS Code setting view", () => {
  it("is what the host reads for the full key", async () => {
    const r = rig({
      values: { "pi.subagent.depthLimit": 4, "pi.hideThinkingBlock": true, "pi.shellPath": "zsh" },
    });

    const snapshot = (await r.controller.snapshot())!;

    const valueOf = (key: string) => snapshot.vscodeRows.find((row) => row.key === key)?.value;
    expect(valueOf("pi.subagent.depthLimit")).toBe(4);
    expect(valueOf("pi.hideThinkingBlock")).toBe(true);
    expect(valueOf("pi.shellPath")).toBe("zsh");
    expect(valueOf("pi.tabNameMaxLength")).toBeUndefined();
    expect(
      [...r.asked].sort(),
      "each key is read once, by its VS Code row or by the pair it belongs to",
    ).toEqual([...manifestKeys].sort());
  });

  it("is absent for every row when the host cannot read VS Code settings", async () => {
    const r = rig({ without: ["vscodeSetting"], values: { "pi.shellPath": "zsh" } });

    const snapshot = (await r.controller.snapshot())!;

    expect(snapshot.vscodeRows).toHaveLength(shownKeys.length);
    expect(snapshot.vscodeRows.every((row) => row.value === undefined)).toBe(true);
  });
});

describe("the workspace override of a VS Code setting view", () => {
  it.each<[string, string, VscodeInspection, unknown]>([
    [
      "a workspace value",
      "pi.subagent.depthLimit",
      { workspaceValue: 3 },
      { layer: "workspace", value: 3 },
    ],
    [
      "a workspace folder value",
      "pi.subagent.depthLimit",
      { workspaceFolderValue: 5 },
      { layer: "workspaceFolder", value: 5 },
    ],
    [
      "a workspace folder value over a workspace value",
      "pi.subagent.depthLimit",
      { workspaceValue: 3, workspaceFolderValue: 5 },
      { layer: "workspaceFolder", value: 5 },
    ],
    [
      "a workspace value that is false",
      "pi.permissionGate.enabled",
      { workspaceValue: false },
      { layer: "workspace", value: false },
    ],
    [
      "a workspace value that is an empty string",
      "pi.shellPath",
      { workspaceValue: "" },
      { layer: "workspace", value: "" },
    ],
    [
      "a user value and a default only",
      "pi.subagent.depthLimit",
      { globalValue: 7, defaultValue: 2 },
      undefined,
    ],
    ["nothing", "pi.subagent.depthLimit", {}, undefined],
  ])("is set from %s", async (_name, key, inspection, expected) => {
    const r = rig({ inspections: { [key]: inspection } });

    const view = await viewOf(r, key);

    expect(view.workspaceOverride).toEqual(expected);
  });

  it("is absent when the host cannot inspect VS Code settings", async () => {
    const r = rig({
      without: ["vscodeInspect"],
      inspections: { "pi.subagent.depthLimit": { workspaceValue: 3 } },
    });

    const view = await viewOf(r, "pi.subagent.depthLimit");

    expect(view.workspaceOverride).toBeUndefined();
  });

  it.each([
    ["machine", "pi.shellGuard.nonGitBash", "warn"],
    ["application", "pi.browserChat.allowRemoteImages", false],
  ])(
    "is never looked up, nor shown, for a machine- or application-scoped row (%s: %s)",
    async (scope, key, workspaceValue) => {
      const r = rig({ inspections: { [key]: { workspaceValue } } });

      const snapshot = (await r.controller.snapshot())!;

      expect(manifestDefinitions.find(([k]) => k === key)?.[1].scope).toBe(scope);
      expect(workspaceIgnoredKeys).toContain(key);
      expect(snapshot.vscodeRows.find((row) => row.key === key)?.workspaceOverride).toBeUndefined();
      expect(r.inspected.filter((asked) => workspaceIgnoredKeys.includes(asked))).toEqual([]);
      expect([...r.inspected].sort()).toEqual(
        manifestKeys.filter((manifestKey) => !workspaceIgnoredKeys.includes(manifestKey)).sort(),
      );
    },
  );
});

describe("the class of a VS Code setting view", () => {
  it.each<[string, readonly string[], VscodeInspection, string]>([
    ["pi.shellPath", ["pi.shellPath"], {}, "services-rebuild"],
    [
      "pi.workspaceSandbox.enabled",
      ["pi.workspaceSandbox.enabled"],
      { workspaceValue: false },
      "workspace-override",
    ],
    [
      "pi.projectTrust.requireExplicitTrust",
      ["pi.projectTrust.requireExplicitTrust"],
      { workspaceValue: false },
      "services-rebuild",
    ],
    ["pi.subagent.enabled", [], {}, "subagent-rebuild"],
    ["pi.subagent.depthLimit", [], { workspaceFolderValue: 1 }, "workspace-override"],
    ["pi.hideThinkingBlock", [], {}, "ui-config"],
    ["pi.hideThinkingBlock", [], { workspaceValue: true }, "workspace-override"],
    ["pi.tabNameMaxLength", [], {}, "next-use"],
    ["pi.tabNameMaxLength", [], { workspaceValue: 4 }, "workspace-override"],
  ])(
    "of %s with services keys %j and inspection %j is %s",
    async (key, rebuildKeys, inspection, expected) => {
      const r = rig({ rebuildKeys, inspections: { [key]: inspection } });

      const view = await viewOf(r, key);

      expect(view.reflect).toBe(expected);
    },
  );

  it("asks the host whether a change rebuilds the services with the full key of every row, a model pair by its provider key", async () => {
    const r = rig();

    await r.controller.snapshot();

    expect([...r.rebuildAsked].sort()).toEqual(
      manifestKeys.filter((key) => !pairKeys.has(key) || pairProviderKeys.has(key)).sort(),
    );
  });

  it("does not class a row as rebuilding the services when the host cannot say", async () => {
    const r = rig({ without: ["vscodeRebuildsServices"] });

    const view = await viewOf(r, "pi.shellPath");

    expect(view.reflect).toBe("next-use");
  });
});

describe("a VS Code setting that cannot be read", () => {
  it("keeps the snapshot, names the problem on its own view and leaves the other views alone", async () => {
    const r = rig({
      values: { "pi.subagent.depthLimit": 4 },
      settingErrors: { "pi.shellPath": new Error("no such setting") },
    });

    const snapshot = (await r.controller.snapshot())!;

    const shell = snapshot.vscodeRows.find((row) => row.key === "pi.shellPath")!;
    expect(shell.value).toBeUndefined();
    expect(shell.readError).toContain("no such setting");
    const others = snapshot.vscodeRows.filter((row) => row.key !== "pi.shellPath");
    expect(others.some((row) => row.readError !== undefined)).toBe(false);
    expect(others.find((row) => row.key === "pi.subagent.depthLimit")?.value).toBe(4);
    expect(snapshot.rows.length).toBeGreaterThan(0);
  });

  it("keeps the value, drops the override and names the problem when only the inspection fails", async () => {
    const key = "pi.subagent.enabled";
    const r = rig({
      values: { [key]: true },
      inspections: { [key]: { workspaceValue: false } },
      inspectErrors: { [key]: new Error("inspect failed") },
    });

    const view = await viewOf(r, key);

    expect(view.value).toBe(true);
    expect(view.workspaceOverride).toBeUndefined();
    expect(view.readError).toContain("inspect failed");
    expect(view.reflect).toBe("subagent-rebuild");
  });
});

describe("the class function of a VS Code setting", () => {
  it.each<[string, boolean, boolean, string]>([
    ["pi.shellPath", true, true, "workspace-override"],
    ["pi.shellPath", false, true, "services-rebuild"],
    ["pi.subagent.enabled", false, true, "services-rebuild"],
    ["pi.subagent.enabled", false, false, "subagent-rebuild"],
    ["pi.subagent.depthLimit", true, false, "workspace-override"],
    ["pi.hideThinkingBlock", false, false, "ui-config"],
    ["pi.hideThinkingBlock", true, false, "workspace-override"],
    ["pi.taskflow.reminderMode", false, false, "session-reload"],
    ["pi.taskflow.sweepMax", false, false, "session-reload"],
    ["pi.taskflow.sweepMax", true, false, "workspace-override"],
    ["pi.taskflow.reminderMode", true, false, "workspace-override"],
    ["pi.taskflow.sweepMax", false, true, "services-rebuild"],
    ["pi.claudeAgentSdk.autoDownload", false, false, "reload-only"],
    ["pi.claudeAgentSdk.path", false, false, "reload-only"],
    ["pi.claudeAgentSdk.registry", false, false, "reload-only"],
    ["pi.claudeAgentSdk.path", true, false, "workspace-override"],
    ["pi.claudeAgentSdk.enabled", false, true, "services-rebuild"],
    ["pi.claudeAgentSdk.residentSession", false, false, "next-use"],
    ["claudeAgentSdk.path", false, false, "next-use"],
    ["pi.taskflow.routerModel", false, false, "next-use"],
    ["pi.taskflow.sweepMaxX", false, false, "next-use"],
    ["pi.taskflow.reminderModeX", false, false, "next-use"],
    ["pi.taskflow.sweepMax.extra", false, false, "next-use"],
    ["pi.taskflow", false, false, "next-use"],
    ["taskflow.sweepMax", false, false, "next-use"],
    ["taskflow.reminderMode", false, false, "next-use"],
    ["pi.pi.taskflow.sweepMax", false, false, "next-use"],
    ["pi.tabNameMaxLength", false, false, "next-use"],
    ["pi.subagents.enabled", false, false, "next-use"],
    ["pi.subagent", false, false, "next-use"],
    ["subagent.enabled", false, false, "next-use"],
    ["hideThinkingBlock", false, false, "next-use"],
    ["pi.hideThinkingBlock.extra", false, false, "next-use"],
  ])(
    "gives %s (overridden %s, rebuilds services %s) the class %s",
    (key, overridden, rebuilds, expected) => {
      expect(vscodeReflectOf(key, overridden, rebuilds)).toBe(expected);
    },
  );

  it("gives the class reload-only to exactly the settings the SDK manager looks for the SDK with", () => {
    const reloadOnly = manifestKeys.filter(
      (key) => vscodeReflectOf(key, false, false) === "reload-only",
    );
    expect(reloadOnly.sort()).toEqual(SDK_LOOKUP_SETTING_KEYS.map((key) => `pi.${key}`).sort());
  });

  it("names exactly the full key of the hide-thinking setting as an interface setting", () => {
    expect(isUiConfigKey("pi.hideThinkingBlock")).toBe(true);
    expect(isUiConfigKey("hideThinkingBlock")).toBe(false);
    expect(isUiConfigKey("pi.hideThinkingBlockX")).toBe(false);
    expect(isUiConfigKey("pi.subagent.enabled")).toBe(false);
    expect(isUiConfigKey("")).toBe(false);
  });

  it.each<[string, VscodeInspection | undefined, unknown]>([
    ["no inspection", undefined, undefined],
    ["an empty inspection", {}, undefined],
    ["a user value", { globalValue: 1, defaultValue: 2 }, undefined],
    ["a workspace value", { workspaceValue: 1 }, { layer: "workspace", value: 1 }],
    ["a folder value", { workspaceFolderValue: 2 }, { layer: "workspaceFolder", value: 2 }],
    [
      "both layers",
      { workspaceValue: 1, workspaceFolderValue: 2 },
      { layer: "workspaceFolder", value: 2 },
    ],
    ["a false value", { workspaceValue: false }, { layer: "workspace", value: false }],
    ["a zero folder value", { workspaceFolderValue: 0 }, { layer: "workspaceFolder", value: 0 }],
  ])("finds the workspace override from %s", (_name, inspection, expected) => {
    expect(vscodeWorkspaceOverride(inspection)).toEqual(expected);
  });
});
