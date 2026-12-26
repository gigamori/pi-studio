import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { SETTINGS_ROWS } from "./rows.ts";
import { buildVscodeRows, type VscodeRow } from "./vscode-rows.ts";

const configValues = vi.hoisted(() => new Map<string, unknown>());

vi.mock("vscode", () => ({
  window: { showErrorMessage: vi.fn(), showInformationMessage: vi.fn() },
  workspace: {
    getConfiguration: vi.fn(() => ({ get: (key: string) => configValues.get(key) })),
  },
  Uri: { parse: vi.fn() },
  ConfigurationTarget: { Global: 1 },
}));

const { ChatPanelProvider } = await import("../chat-panel-provider.ts");

const PANEL_ONLY_KEYS = ["shellCommandPrefix", "blockImages"];

const VSCODE_ONLY_KEYS = ["pi.shellPath", "pi.codemode.enabled", "pi.mcp.enabled"];

type ManifestBlock = { properties?: Record<string, Record<string, unknown>> };

function readManifest(): { contributes: { configuration: ManifestBlock | ManifestBlock[] } } {
  return JSON.parse(
    fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
      "utf-8",
    ),
  );
}

function manifestBlocks(): ManifestBlock[] {
  const configuration = readManifest().contributes.configuration;
  return Array.isArray(configuration) ? configuration : [configuration];
}

function manifestConfigurationKeys(): string[] {
  return manifestBlocks().flatMap((block) => Object.keys(block.properties ?? {}));
}

function manifestDefinitions(): Map<string, Record<string, unknown>> {
  return new Map(manifestBlocks().flatMap((block) => Object.entries(block.properties ?? {})));
}

describe("settings.json-only keys stay out of VS Code settings", () => {
  it("applyVscodeSettings never calls their setters, even with every candidate key configured", () => {
    for (const key of [
      "shellCommandPrefix",
      "blockImages",
      "images.blockImages",
      "shellPath",
      "steeringMode",
    ]) {
      configValues.set(key, key.endsWith("blockImages") ? true : "x");
    }
    const sm = SettingsManager.inMemory();
    const spies = {
      shellCommandPrefix: vi.spyOn(sm, "setShellCommandPrefix"),
      blockImages: vi.spyOn(sm, "setBlockImages"),
      shellPath: vi.spyOn(sm, "setShellPath"),
      steeringMode: vi.spyOn(sm, "setSteeringMode"),
    };
    const provider = Object.create(ChatPanelProvider.prototype);
    provider.applyVscodeSettings(sm);
    expect(
      spies.shellPath,
      "the probe must see the pushes applyVscodeSettings does make",
    ).toHaveBeenCalled();
    expect(spies.shellCommandPrefix).not.toHaveBeenCalled();
    expect(spies.blockImages).not.toHaveBeenCalled();
    expect(spies.steeringMode).not.toHaveBeenCalled();
    const panelRows = SETTINGS_ROWS.filter((row) =>
      ["shellCommandPrefix", "images.blockImages"].includes(row.key),
    );
    expect(panelRows.map((row) => row.write)).toEqual(["setter", "setter"]);
    expect(SETTINGS_ROWS.map((row) => String(row.key))).not.toContain("enableInstallTelemetry");
  });

  it("package.json declares no VS Code setting for them, and declares the three VS Code settings that have no settings.json row", () => {
    const keys = manifestConfigurationKeys();
    expect(keys.length, "the manifest scan must see the configuration").toBeGreaterThan(50);
    for (const name of PANEL_ONLY_KEYS) {
      expect(
        keys.filter((key) => key.toLowerCase().includes(name.toLowerCase())),
        name,
      ).toEqual([]);
    }
    for (const key of VSCODE_ONLY_KEYS) expect(keys, key).toContain(key);
  });
});

const MOVED_KEYS = [
  "pi.defaultProvider",
  "pi.defaultModel",
  "pi.defaultThinkingLevel",
  "pi.steeringMode",
  "pi.followUpMode",
  "pi.autoCompact",
  "pi.retryEnabled",
];

function walkSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSources(full));
    else if (/\.(ts|cjs)$/.test(entry.name) && !entry.name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

describe("keys the extension reads itself are not pushed into settings.json", () => {
  it("applyVscodeSettings pushes only shellPath and leaves the seven moved keys, hideThinkingBlock, enableSkillCommands and enabledModels alone, each set to a non-default value", () => {
    configValues.clear();
    configValues.set("defaultProvider", "p");
    configValues.set("defaultModel", "m");
    configValues.set("defaultThinkingLevel", "high");
    configValues.set("autoCompact", false);
    configValues.set("steeringMode", "all");
    configValues.set("followUpMode", "all");
    configValues.set("retryEnabled", false);
    configValues.set("shellPath", "/bin/sh");
    configValues.set("hideThinkingBlock", true);
    configValues.set("enableSkillCommands", false);
    configValues.set("enabledModels", ["anthropic/*"]);
    const sm = SettingsManager.inMemory();
    const pushed = {
      setDefaultProvider: vi.spyOn(sm, "setDefaultProvider"),
      setDefaultModel: vi.spyOn(sm, "setDefaultModel"),
      setDefaultThinkingLevel: vi.spyOn(sm, "setDefaultThinkingLevel"),
      setCompactionEnabled: vi.spyOn(sm, "setCompactionEnabled"),
      setSteeringMode: vi.spyOn(sm, "setSteeringMode"),
      setFollowUpMode: vi.spyOn(sm, "setFollowUpMode"),
      setRetryEnabled: vi.spyOn(sm, "setRetryEnabled"),
      setShellPath: vi.spyOn(sm, "setShellPath"),
    };
    const left = {
      setHideThinkingBlock: vi.spyOn(sm, "setHideThinkingBlock"),
      setEnableSkillCommands: vi.spyOn(sm, "setEnableSkillCommands"),
      setEnabledModels: vi.spyOn(sm, "setEnabledModels"),
    };
    Object.create(ChatPanelProvider.prototype).applyVscodeSettings(sm);
    expect(pushed.setShellPath, "the probe must see the pushes it makes").toHaveBeenCalledWith(
      "/bin/sh",
    );
    expect(pushed.setDefaultProvider).not.toHaveBeenCalled();
    expect(pushed.setDefaultModel).not.toHaveBeenCalled();
    expect(pushed.setDefaultThinkingLevel).not.toHaveBeenCalled();
    expect(pushed.setCompactionEnabled).not.toHaveBeenCalled();
    expect(pushed.setSteeringMode).not.toHaveBeenCalled();
    expect(pushed.setFollowUpMode).not.toHaveBeenCalled();
    expect(pushed.setRetryEnabled).not.toHaveBeenCalled();
    expect(left.setHideThinkingBlock).not.toHaveBeenCalled();
    expect(left.setEnableSkillCommands).not.toHaveBeenCalled();
    expect(left.setEnabledModels).not.toHaveBeenCalled();
    const written = sm.getGlobalSettings();
    expect(written.shellPath, "the settings object must show the probe's push").toBe("/bin/sh");
    for (const key of [
      "defaultProvider",
      "defaultModel",
      "defaultThinkingLevel",
      "steeringMode",
      "followUpMode",
      "compaction",
      "retry",
    ]) {
      expect(written, key).not.toHaveProperty(key);
    }
    expect(written).not.toHaveProperty("hideThinkingBlock");
    expect(written).not.toHaveProperty("enableSkillCommands");
    expect(written).not.toHaveProperty("enabledModels");
    configValues.clear();
  });
});

describe("the panel's rows and the manifest after the key cleanup", () => {
  it("has no settings.json row for a VS Code setting: every row is edited by a setter or a file write, and the three that had a read-only row are editable VS Code rows", () => {
    expect([...new Set(SETTINGS_ROWS.map((row) => row.write as string))].sort()).toEqual([
      "file-write",
      "setter",
    ]);
    expect(
      SETTINGS_ROWS.map((row) => row.section as string),
      "no section is left for VS Code-managed rows",
    ).not.toContain("Managed by VS Code");
    const rowKeys = SETTINGS_ROWS.map((row) => row.key as string);
    for (const gone of [
      "shellPath",
      "codemode",
      "mcp",
      "hideThinkingBlock",
      "enableSkillCommands",
      "enabledModels",
    ]) {
      expect(rowKeys, gone).not.toContain(gone);
    }
    const vscodeRows = buildVscodeRows(readManifest());
    for (const key of VSCODE_ONLY_KEYS) {
      expect(vscodeRows.find((row) => row.key === key)?.readOnlyReason, key).toBeNull();
    }
  });

  it("edits the seven moved keys in the panel instead of showing them read-only, and no longer declares them in the manifest", () => {
    const names: Record<string, string> = {
      "pi.defaultProvider": "defaultProvider",
      "pi.defaultModel": "defaultModel",
      "pi.defaultThinkingLevel": "defaultThinkingLevel",
      "pi.steeringMode": "steeringMode",
      "pi.followUpMode": "followUpMode",
      "pi.autoCompact": "compaction.enabled",
      "pi.retryEnabled": "retry.enabled",
    };
    expect(Object.keys(names)).toEqual(MOVED_KEYS);
    const manifest = manifestConfigurationKeys();
    for (const [vscodeKey, rowKey] of Object.entries(names)) {
      const row = SETTINGS_ROWS.find((r) => r.key === rowKey);
      expect(row, rowKey).toBeDefined();
      expect(row?.write, rowKey).not.toBe("readonly");
      expect(manifest, vscodeKey).not.toContain(vscodeKey);
    }
  });

  it("keeps pi.hideThinkingBlock and pi.enableSkillCommands in the manifest and no longer declares pi.enabledModels", () => {
    const keys = manifestConfigurationKeys();
    expect(keys.length, "the manifest scan must see the configuration").toBeGreaterThan(50);
    expect(keys).toContain("pi.hideThinkingBlock");
    expect(keys).toContain("pi.enableSkillCommands");
    expect(keys).not.toContain("pi.enabledModels");
  });

  it("applyVscodeSettings does not push pi.codemode.enabled or pi.mcp.enabled into settings.json", () => {
    configValues.clear();
    configValues.set("shellPath", "/bin/sh");
    configValues.set("codemode.enabled", true);
    configValues.set("mcp.enabled", true);
    const sm = SettingsManager.inMemory();
    Object.create(ChatPanelProvider.prototype).applyVscodeSettings(sm);
    const written = sm.getGlobalSettings();
    expect(written.shellPath, "the probe must see the pushes it makes").toBe("/bin/sh");
    expect(written).not.toHaveProperty("codemode");
    expect(written).not.toHaveProperty("mcp");
    expect(written).not.toHaveProperty("extensions");
    configValues.clear();
  });

  it("the panel host reads pi.codemode.enabled from the VS Code setting the extension loader reads", async () => {
    const { getBuiltinExtensionLoaderOptions } = await import("../extensions/index.ts");
    const host = Object.create(ChatPanelProvider.prototype).createSettingsPanelHost();
    configValues.clear();
    configValues.set("codemode.enabled", true);
    expect(host.vscodeSetting("pi.codemode.enabled")).toBe(true);
    expect(getBuiltinExtensionLoaderOptions().additionalExtensionPaths).toContain(
      "builtin:codemode",
    );
    configValues.set("codemode.enabled", false);
    expect(host.vscodeSetting("pi.codemode.enabled")).toBe(false);
    expect(getBuiltinExtensionLoaderOptions().disabledBuiltinExtensions).toContain("codemode");
    configValues.clear();
    configValues.set("steeringMode", "all");
    expect(host.vscodeSetting("steeringMode"), "only pi.* keys are read").toBe(undefined);
    configValues.clear();
  });

  it("the panel host reads pi.mcp.enabled from the VS Code setting the extension loader reads, apart from pi.codemode.enabled", async () => {
    const { getBuiltinExtensionLoaderOptions } = await import("../extensions/index.ts");
    const host = Object.create(ChatPanelProvider.prototype).createSettingsPanelHost();
    for (const [mcpOn, codemodeOn] of [
      [true, false],
      [false, true],
    ] as const) {
      const label = `mcp.enabled ${mcpOn}, codemode.enabled ${codemodeOn}`;
      configValues.clear();
      configValues.set("mcp.enabled", mcpOn);
      configValues.set("codemode.enabled", codemodeOn);
      const options = getBuiltinExtensionLoaderOptions();
      expect(host.vscodeSetting("pi.mcp.enabled"), label).toBe(mcpOn);
      expect(host.vscodeSetting("pi.codemode.enabled"), label).toBe(codemodeOn);
      expect(options.additionalExtensionPaths?.includes("builtin:mcp") ?? false, label).toBe(mcpOn);
      expect(options.disabledBuiltinExtensions?.includes("mcp") ?? false, label).toBe(!mcpOn);
    }
    configValues.clear();
  });

  it("no source file outside the tests reads or writes enabledModels", () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
    const files = [
      ...walkSources(path.join(root, "src")),
      ...walkSources(path.join(root, "scripts")),
    ];
    expect(files.length, "the source scan must see the tree").toBeGreaterThan(80);
    const pattern = /getEnabledModels|setEnabledModels|["']enabledModels["']/;
    const hits = files.filter((file) => pattern.test(fs.readFileSync(file, "utf-8")));
    expect(hits.map((file) => path.relative(root, file))).toEqual([]);
  });
});

const UNSUPPORTED_TYPE_KEYS = [
  "pi.subagent.explicitModels",
  "pi.gitCheckpoint.autoLimit",
  "pi.gitCheckpoint.manualLimit",
  "pi.workspaceSandbox.allowedPaths",
  "pi.claudeAgentSdk.settingSources",
  "pi.decisionModels.servers",
  "pi.decisionModels.roles",
];

const EXPERIMENTAL_KEYS = [
  "pi.experimental.stripAvailableTools",
  "pi.experimental.systemPromptEditor",
  "pi.experimental.modelsDevImport",
  "pi.experimental.modelsDevImportExclude",
];

const EXPERIMENTAL_UNSUPPORTED_KEYS = ["pi.experimental.modelsDevImportExclude"];

const BROWSER_ACCESS_UNSUPPORTED_KEYS = [
  "pi.browserAccess.power.origins",
  "pi.browserAccess.restricted.origins",
  "pi.browserAccess.restricted.writablePaths",
];

const WORKSPACE_ONLY_ROW_KEYS = [
  "pi.browserAccess.restricted.auditDir",
  "pi.browserAccess.restricted.shareVsCodeHistory",
];

const NUMBER_KEYS = [
  "pi.tabNameMaxLength",
  "pi.subagent.depthLimit",
  "pi.childSession.stopGraceSeconds",
  "pi.childSession.timeoutSeconds",
  "pi.shellTimeout.seconds",
  "pi.taskflow.sweepMax",
  "pi.llmWiki.execTimeoutMs",
  "pi.workspaceSandbox.shellReviewDeciderThreshold",
  "pi.workspaceSandbox.shellReviewDeciderTimeoutSeconds",
  "pi.browserAccess.power.unresponsiveTimeoutSeconds",
  "pi.browserAccess.restricted.graceSeconds",
  "pi.browserAccess.restricted.reauthSeconds",
];

const ENUM_KEYS = [
  "pi.subagent.contextMode",
  "pi.childSession.model.basicThinking",
  "pi.childSession.model.proThinking",
  "pi.childSession.model.ultraThinking",
  "pi.childSession.mcp.declaredChildren",
  "pi.workspaceSandbox.shellReviewEngine",
  "pi.shellGuard.nonGitBash",
  "pi.taskflow.reminderMode",
  "pi.claudeAgentSdk.residentSession",
  "pi.claudeAgentSdk.promptCacheTtl",
  "pi.claudeAgentSdk.webTools",
];

function keysWhere(rows: readonly VscodeRow[], test: (row: VscodeRow) => boolean): string[] {
  return rows
    .filter(test)
    .map((row) => row.key)
    .sort();
}

describe("VS Code setting rows built from the manifest", () => {
  const rows = buildVscodeRows(readManifest());

  it("builds one row per pi.* key of package.json, in manifest order", () => {
    const keys = manifestConfigurationKeys();
    expect(keys.length, "the manifest scan must see the configuration").toBeGreaterThan(50);
    expect(keys.filter((key) => !key.startsWith("pi."))).toEqual([]);
    expect(rows.map((row) => row.key)).toEqual(keys);
  });

  it("counts 93 rows at this manifest: 76 settings, 4 experimental ones and 13 of Browser Access", () => {
    const isGated = (row: VscodeRow) =>
      row.key.startsWith("pi.experimental.") || row.key.startsWith("pi.browserAccess.");
    expect(rows).toHaveLength(93);
    expect(rows.filter((row) => row.key.startsWith("pi.experimental."))).toHaveLength(4);
    expect(rows.filter((row) => row.key.startsWith("pi.browserAccess."))).toHaveLength(13);
    expect(rows.filter((row) => !isGated(row))).toHaveLength(76);
  });

  it("maps boolean, string with and without enum, number or integer, and array or union types to kinds", () => {
    const count = (kind: VscodeRow["kind"]) => rows.filter((row) => row.kind === kind).length;
    expect({
      boolean: count("boolean"),
      enum: count("enum"),
      string: count("string"),
      number: count("number"),
      unsupported: count("unsupported"),
    }).toEqual({ boolean: 39, enum: 11, string: 20, number: 12, unsupported: 11 });
    expect(keysWhere(rows, (row) => row.kind === "enum")).toEqual([...ENUM_KEYS].sort());
    expect(keysWhere(rows, (row) => row.kind === "number")).toEqual([...NUMBER_KEYS].sort());
    expect(keysWhere(rows, (row) => row.kind === "unsupported")).toEqual(
      [
        ...UNSUPPORTED_TYPE_KEYS,
        ...BROWSER_ACCESS_UNSUPPORTED_KEYS,
        ...EXPERIMENTAL_UNSUPPORTED_KEYS,
      ].sort(),
    );
    const byKey = new Map(rows.map((row) => [row.key, row]));
    expect(byKey.get("pi.hideThinkingBlock")?.kind).toBe("boolean");
    expect(byKey.get("pi.shellPath")?.kind).toBe("string");
    expect(byKey.get("pi.subagent.contextMode")).toMatchObject({
      kind: "enum",
      options: ["none", "inherit", "handoff"],
    });
    expect(byKey.get("pi.claudeAgentSdk.entrypoint")).toMatchObject({
      kind: "string",
      default: "my-ps10",
      scope: "machine",
    });
    expect(byKey.get("pi.claudeAgentSdk.webTools")).toMatchObject({
      kind: "enum",
      options: ["auto", "confirm", "off"],
    });
    expect(byKey.get("pi.browserAccess.power.unresponsiveTimeoutSeconds")).toMatchObject({
      kind: "number",
      integer: true,
    });
  });

  it("gives every enum row the enum of its manifest definition", () => {
    const definitions = manifestDefinitions();
    const enumRows = rows.filter((row) => row.kind === "enum");
    expect(enumRows.length, "the probe must see the enum rows").toBe(11);
    for (const row of enumRows) {
      expect(row.options, row.key).toEqual(definitions.get(row.key)?.enum);
    }
  });

  it("reads the ten array, object and union keys as read-only, the two workspace-only keys, and the four experimental keys, the other 77 editable", () => {
    expect(keysWhere(rows, (row) => row.readOnlyReason === "unsupported-type")).toEqual(
      [...UNSUPPORTED_TYPE_KEYS, ...BROWSER_ACCESS_UNSUPPORTED_KEYS].sort(),
    );
    expect(keysWhere(rows, (row) => row.readOnlyReason === "workspace-only")).toEqual(
      [...WORKSPACE_ONLY_ROW_KEYS].sort(),
    );
    expect(keysWhere(rows, (row) => row.readOnlyReason === "experimental")).toEqual(
      [...EXPERIMENTAL_KEYS].sort(),
    );
    const experimental = rows.filter((row) => row.key.startsWith("pi.experimental."));
    expect(experimental.length, "the probe must see the experimental rows").toBe(4);
    expect(experimental.filter((row) => row.readOnlyReason === null)).toEqual([]);
    expect(rows.filter((row) => row.readOnlyReason === null)).toHaveLength(77);
    expect(
      rows.find((row) => row.key === "pi.browserAccess.power.unresponsiveTimeoutSeconds"),
    ).toMatchObject({ kind: "number", readOnlyReason: null });
  });

  it("takes the description from markdownDescription for the 43 settings that declare no description", () => {
    const definitions = manifestDefinitions();
    const markdownOnly = rows.filter((row) => definitions.get(row.key)?.description === undefined);
    expect(markdownOnly).toHaveLength(43);
    for (const row of markdownOnly) {
      const markdown = definitions.get(row.key)?.markdownDescription;
      expect(typeof markdown, row.key).toBe("string");
      expect(row.description, row.key).toBe(markdown);
      expect(row.description.length, row.key).toBeGreaterThan(0);
    }
    for (const row of rows.filter((r) => !markdownOnly.includes(r))) {
      expect(row.description, row.key).toBe(definitions.get(row.key)?.description);
    }
    const mcp = rows.find((row) => row.key === "pi.mcp.enabled");
    expect(mcp?.description).toBe(definitions.get("pi.mcp.enabled")?.markdownDescription);
  });

  it("carries the manifest default and scope on each row", () => {
    const definitions = manifestDefinitions();
    for (const row of rows) {
      expect(row.default, row.key).toEqual(definitions.get(row.key)?.default);
      expect(row.scope, row.key).toBe(definitions.get(row.key)?.scope);
    }
    expect(rows.filter((row) => row.scope === "machine")).toHaveLength(33);
    expect(rows.filter((row) => row.scope === "application")).toHaveLength(11);
  });

  it("says in the description of pi.shellPath that it is copied into the global settings.json the pi CLI shares", () => {
    const description = rows.find((row) => row.key === "pi.shellPath")?.description ?? "";

    expect(description).toContain("global settings.json");
    expect(description).toContain("pi CLI");
    expect(description).toContain("removes");
  });

  it("says in the description of pi.hideThinkingBlock that the settings panel applies it at once and the VS Code settings editor does not", () => {
    const description = rows.find((row) => row.key === "pi.hideThinkingBlock")?.description ?? "";

    expect(description).toContain("settings panel");
    expect(description).toContain("at once");
    expect(description).toContain("VS Code settings editor");
    expect(description).toContain("reload the window");
  });
});

describe("VS Code setting rows built from a hand-written manifest", () => {
  const manifestOf = (properties: Record<string, unknown>) => ({
    contributes: { configuration: [{ properties }] },
  });

  it("uses description over markdownDescription, falls back to markdownDescription, then to an empty string", () => {
    const rows = buildVscodeRows(
      manifestOf({
        "pi.a.both": { type: "boolean", description: "plain", markdownDescription: "**md**" },
        "pi.a.markdown": { type: "boolean", markdownDescription: "only md" },
        "pi.a.neither": { type: "boolean" },
      }),
    );
    expect(rows.map((row) => [row.key, row.description])).toEqual([
      ["pi.a.both", "plain"],
      ["pi.a.markdown", "only md"],
      ["pi.a.neither", ""],
    ]);
  });

  it("builds number rows with integer, minimum and exclusiveMinimum exactly as declared", () => {
    const rows = buildVscodeRows(
      manifestOf({
        "pi.a.free": { type: "number", default: 1 },
        "pi.a.bounded": { type: "number", minimum: 2, exclusiveMinimum: 0, default: 5 },
        "pi.a.whole": { type: "integer", default: 3 },
      }),
    );
    expect(rows).toEqual([
      {
        key: "pi.a.free",
        kind: "number",
        integer: false,
        readOnlyReason: null,
        description: "",
        default: 1,
        scope: undefined,
      },
      {
        key: "pi.a.bounded",
        kind: "number",
        integer: false,
        minimum: 2,
        exclusiveMinimum: 0,
        readOnlyReason: null,
        description: "",
        default: 5,
        scope: undefined,
      },
      {
        key: "pi.a.whole",
        kind: "number",
        integer: true,
        readOnlyReason: null,
        description: "",
        default: 3,
        scope: undefined,
      },
    ]);
    expect(rows[0]).not.toHaveProperty("minimum");
    expect(rows[0]).not.toHaveProperty("exclusiveMinimum");
  });

  it("maps a string with enum to an enum row, a plain string to a string row, and keeps the scope", () => {
    const rows = buildVscodeRows(
      manifestOf({
        "pi.a.pick": { type: "string", enum: ["x", "y"], default: "x", scope: "machine" },
        "pi.a.text": { type: "string", default: "" },
      }),
    );
    expect(rows).toEqual([
      {
        key: "pi.a.pick",
        kind: "enum",
        options: ["x", "y"],
        readOnlyReason: null,
        description: "",
        default: "x",
        scope: "machine",
      },
      {
        key: "pi.a.text",
        kind: "string",
        readOnlyReason: null,
        description: "",
        default: "",
        scope: undefined,
      },
    ]);
  });

  it("reads an array, a type union and a definition without a type as unsupported and read-only", () => {
    const rows = buildVscodeRows(
      manifestOf({
        "pi.a.list": { type: "array", items: { type: "string" }, default: [] },
        "pi.a.union": { type: ["string", "array"], default: "" },
        "pi.a.numberOrText": { type: ["number", "string"], default: 1 },
        "pi.a.untyped": { default: null },
      }),
    );
    expect(rows.map((row) => [row.key, row.kind, row.readOnlyReason])).toEqual([
      ["pi.a.list", "unsupported", "unsupported-type"],
      ["pi.a.union", "unsupported", "unsupported-type"],
      ["pi.a.numberOrText", "unsupported", "unsupported-type"],
      ["pi.a.untyped", "unsupported", "unsupported-type"],
    ]);
  });

  it("reports an experimental key as experimental whatever its type", () => {
    const rows = buildVscodeRows(
      manifestOf({
        "pi.experimental.flag": { type: "boolean", default: false },
        "pi.experimental.list": { type: "array", default: [] },
        "pi.experimentalish": { type: "boolean", default: false },
      }),
    );
    expect(rows.map((row) => [row.key, row.kind, row.readOnlyReason])).toEqual([
      ["pi.experimental.flag", "boolean", "experimental"],
      ["pi.experimental.list", "unsupported", "experimental"],
      ["pi.experimentalish", "boolean", null],
    ]);
  });

  it("reads several sections or one section object, keeps only pi.* keys, and returns nothing without a configuration", () => {
    const sections = {
      contributes: {
        configuration: [
          { properties: { "pi.a.one": { type: "boolean" }, "other.skipped": { type: "boolean" } } },
          { properties: { "pi.b.two": { type: "string" }, "pix.skipped": { type: "string" } } },
          { title: "no properties" },
        ],
      },
    };
    expect(buildVscodeRows(sections).map((row) => row.key)).toEqual(["pi.a.one", "pi.b.two"]);
    const single = {
      contributes: { configuration: { properties: { "pi.c.three": { type: "boolean" } } } },
    };
    expect(buildVscodeRows(single).map((row) => row.key)).toEqual(["pi.c.three"]);
    for (const empty of [
      undefined,
      null,
      {},
      { contributes: {} },
      { contributes: { configuration: [] } },
    ]) {
      expect(buildVscodeRows(empty), JSON.stringify(empty)).toEqual([]);
    }
  });
});
