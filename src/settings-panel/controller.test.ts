import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import lockfile from "proper-lockfile";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  SettingsPanelController,
  type SettingsPanelHost,
  type SettingsWriteRequest,
} from "./controller.ts";
import { CURRENT_SETTINGS_STAGE, SETTINGS_ROWS, type SettingsSessionPort } from "./rows.ts";
import { buildVscodeRows } from "./vscode-rows.ts";

const vscodeRows = buildVscodeRows(
  JSON.parse(
    fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
      "utf-8",
    ),
  ),
);

let root: string;
let agentDir: string;
let cwd: string;

function settingsFile(): string {
  return path.join(agentDir, "settings.json");
}

function cliConfigFile(): string {
  return path.join(agentDir, "extensions", "claude-agent-sdk", "config.json");
}

function writeJson(file: string, value: unknown): void {
  const rel = path.relative(root, file);
  expect(rel.startsWith("..") || path.isAbsolute(rel), `refusing to touch ${file}`).toBe(false);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf-8");
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

function host(
  sm: SettingsManager,
  sessions: SettingsSessionPort[] = [],
  extra: Partial<SettingsPanelHost> = {},
): SettingsPanelHost {
  return {
    writeTarget: () => sm,
    liveSessions: () => sessions,
    agentDir: () => agentDir,
    ...extra,
  };
}

function stubSession(sm: SettingsManager) {
  return {
    settingsManager: sm,
    agent: {
      transport: "auto" as string,
      steeringMode: "one-at-a-time" as string,
      followUpMode: "one-at-a-time" as string,
    },
    setCacheWarmingMode: vi.fn(),
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "settings-panel-ctl-"));
  agentDir = path.join(root, "agent");
  cwd = path.join(root, "work");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("Claude Agent SDK entrypoint", () => {
  it("writes and resets only the VS Code user setting, never the Pi CLI file", async () => {
    const key = "pi.claudeAgentSdk.entrypoint";
    const oldKey = "claudeAgentSdkProvider.entrypoint";
    writeJson(cliConfigFile(), { entrypoint: "cli-label" });
    writeJson(settingsFile(), { claudeAgentSdkProvider: { entrypoint: "old-label" } });
    const original = fs.readFileSync(cliConfigFile());
    const originalSettings = fs.readFileSync(settingsFile());
    const vscodeUpdate = vi.fn(async (_key: string, _value: unknown) => {});
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(
      host(sm, [], { vscodeUpdate }),
      SETTINGS_ROWS,
      CURRENT_SETTINGS_STAGE,
      vscodeRows,
    );
    const snapshot = await controller.snapshot("vscode");
    expect(snapshot?.rows.some((row) => row.key === oldKey)).toBe(false);
    expect(snapshot?.vscodeRows.find((row) => row.key === key)).toMatchObject({
      kind: "string",
      default: "my-ps10",
      editable: true,
    });
    expect(await controller.write(oldKey, { kind: "value", value: "ignored" })).toMatchObject({
      ok: false,
      reason: "unknown-key",
    });
    expect(await controller.write(key, { kind: "value", value: "studio-label" })).toMatchObject({
      ok: true,
    });
    expect(await controller.write(key, { kind: "reset" })).toMatchObject({ ok: true });
    expect(vscodeUpdate.mock.calls).toEqual([
      [key, "studio-label"],
      [key, undefined],
    ]);
    expect(fs.readFileSync(cliConfigFile())).toEqual(original);
    expect(fs.readFileSync(settingsFile())).toEqual(originalSettings);
  });
});

describe("setter rows", () => {
  it("writes the global layer through the setter and reports success", async () => {
    const sm = SettingsManager.inMemory();
    const controller = new SettingsPanelController(host(sm));
    const outcome = await controller.write("transport", { kind: "value", value: "sse" });
    expect(outcome.ok).toBe(true);
    expect(sm.getGlobalSettings().transport).toBe("sse");
    expect(sm.drainErrors()).toEqual([]);
  });

  it("rejects a value outside the row's options without writing", async () => {
    const sm = SettingsManager.inMemory();
    const controller = new SettingsPanelController(host(sm));
    const outcome = await controller.write("cacheWarming", { kind: "value", value: "always" });
    expect(!outcome.ok && outcome.reason).toBe("invalid");
    expect(sm.getGlobalSettings().cacheWarming).toBeUndefined();
  });

  it("fails when the global file is locked by another writer", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(host(sm));
    const before = fs.readFileSync(settingsFile());
    const release = lockfile.lockSync(settingsFile(), { realpath: false });
    const pending = controller.write("transport", { kind: "value", value: "sse" });
    const outcome = await pending.finally(release);
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.reason).toBe("write-failed");
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it("fails when the global file is not valid JSON", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(host(sm));
    fs.writeFileSync(settingsFile(), "{ broken", "utf-8");
    const outcome = await controller.write("transport", { kind: "value", value: "sse" });
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.errors.length).toBeGreaterThan(0);
    expect(fs.readFileSync(settingsFile(), "utf-8")).toBe("{ broken");
  });

  it("leaves the live SettingsManager at its last readable value when the global file is not valid JSON", async () => {
    writeJson(settingsFile(), { transport: "sse" });
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(host(sm));
    fs.writeFileSync(settingsFile(), "{ broken", "utf-8");
    const outcome = await controller.write("transport", { kind: "value", value: "websocket" });
    expect(outcome.ok).toBe(false);
    expect(sm.getTransport()).toBe("sse");
    expect(sm.getGlobalSettings().transport).toBe("sse");
    const row = (await controller.snapshot())!.rows.find((r) => r.key === "transport")!;
    expect(row.value).toBe("sse");
  });

  it("leaves the live SettingsManager at its last readable value when the global file is locked", async () => {
    writeJson(settingsFile(), { transport: "sse" });
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(host(sm));
    const release = lockfile.lockSync(settingsFile(), { realpath: false });
    const outcome = await controller
      .write("transport", { kind: "value", value: "websocket" })
      .finally(release);
    expect(outcome.ok).toBe(false);
    expect(sm.getTransport()).toBe("sse");
  });

  it("keeps the project layer read error as a warning when the global write goes through", async () => {
    writeJson(settingsFile(), { transport: "sse" });
    writeJson(path.join(cwd, ".pi", "settings.json"), { theme: "dark" });
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    fs.writeFileSync(path.join(cwd, ".pi", "settings.json"), "{ broken", "utf-8");
    const controller = new SettingsPanelController(host(sm));
    const outcome = await controller.write("transport", { kind: "value", value: "websocket" });
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.layerWarnings?.map((w) => w.scope)).toEqual(["project"]);
    expect(readJson(settingsFile()).transport).toBe("websocket");
  });

  it("marks a row the trusted project layer decides", async () => {
    writeJson(settingsFile(), { transport: "sse" });
    writeJson(path.join(cwd, ".pi", "settings.json"), { transport: "websocket" });
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const snapshot = await new SettingsPanelController(host(sm)).snapshot();
    const row = snapshot!.rows.find((r) => r.key === "transport")!;
    expect(row.origin).toBe("project");
    expect(row.projectOverride).toBe(true);
    expect(row.value).toBe("websocket");
    expect(row.globalValue).toBe("sse");
    const global = snapshot!.rows.find((r) => r.key === "cacheWarming")!;
    expect(global.origin).toBe("default");
    expect(global.projectOverride).toBe(false);
  });

  it("pushes session-setter values into every live session", async () => {
    const sm = SettingsManager.inMemory();
    const a = stubSession(sm);
    const b = stubSession(SettingsManager.inMemory());
    const controller = new SettingsPanelController(
      host(sm, [a, b] as unknown as SettingsSessionPort[]),
    );
    expect((await controller.write("transport", { kind: "value", value: "websocket" })).ok).toBe(
      true,
    );
    expect([a.agent.transport, b.agent.transport]).toEqual(["websocket", "websocket"]);
    expect((await controller.write("cacheWarming", { kind: "value", value: "off" })).ok).toBe(true);
    expect(a.setCacheWarmingMode).toHaveBeenCalledWith("off");
    expect(b.setCacheWarmingMode).toHaveBeenCalledWith("off");
  });

  it("reloads every other SettingsManager a live session holds", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    const target = SettingsManager.create(cwd, agentDir);
    const older = SettingsManager.create(cwd, agentDir);
    const sessions = [stubSession(target), stubSession(older)] as unknown as SettingsSessionPort[];
    const controller = new SettingsPanelController(host(target, sessions));
    expect((await controller.write("images.blockImages", { kind: "value", value: true })).ok).toBe(
      true,
    );
    expect(target.getBlockImages()).toBe(true);
    expect(older.getBlockImages()).toBe(true);
  });

  it("leaves no read error queued on the other SettingsManagers it reloads", async () => {
    writeJson(settingsFile(), { theme: "dark" });
    writeJson(path.join(cwd, ".pi", "settings.json"), { transport: "sse" });
    const target = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const older = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    fs.writeFileSync(path.join(cwd, ".pi", "settings.json"), "{ broken", "utf-8");
    const sessions = [stubSession(target), stubSession(older)] as unknown as SettingsSessionPort[];
    const controller = new SettingsPanelController(host(target, sessions));

    const outcome = await controller.write("images.blockImages", { kind: "value", value: true });

    expect(outcome.ok).toBe(true);
    expect(older.getBlockImages()).toBe(true);
    expect(older.drainErrors()).toEqual([]);
  });

  it("re-reads the file before writing so a value written elsewhere survives", async () => {
    writeJson(settingsFile(), { transport: "sse" });
    const sm = SettingsManager.create(cwd, agentDir);
    writeJson(settingsFile(), { transport: "sse", extensions: ["-builtin:mcp"] });
    const controller = new SettingsPanelController(host(sm));
    expect((await controller.write("extensions", { kind: "toggle", enabled: false })).ok).toBe(
      true,
    );
    expect(readJson(settingsFile()).extensions).toEqual(["-builtin:mcp", "-builtin:tool-search"]);
  });
});

describe("built-in toggle", () => {
  it("edits the global extensions list without copying project entries into it", async () => {
    writeJson(settingsFile(), { extensions: ["./global-ext.ts"] });
    writeJson(path.join(cwd, ".pi", "settings.json"), { extensions: ["./project-ext.ts"] });
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    expect(sm.getExtensionPaths()).toContain("./project-ext.ts");
    const controller = new SettingsPanelController(host(sm));
    expect((await controller.write("extensions", { kind: "toggle", enabled: false })).ok).toBe(
      true,
    );
    expect(readJson(settingsFile()).extensions).toEqual([
      "./global-ext.ts",
      "-builtin:tool-search",
    ]);
    expect((await controller.write("extensions", { kind: "toggle", enabled: true })).ok).toBe(true);
    expect(readJson(settingsFile()).extensions).toEqual([
      "./global-ext.ts",
      "+builtin:tool-search",
    ]);
    const view = (await controller.snapshot())!.rows.find((r) => r.kind === "builtin-toggle")!;
    expect(view.enabled).toBe(true);
  });

  describe("against the pi CLI's resolution of builtin:tool-search", () => {
    async function cliEnabled(): Promise<boolean | undefined> {
      const cliSettings = SettingsManager.create(cwd, agentDir);
      const resolved = await new DefaultPackageManager({
        cwd,
        agentDir,
        settingsManager: cliSettings,
        builtinExtensions: ["tool-search"],
      }).resolve();
      return resolved.extensions.find((entry) => entry.path === "builtin:tool-search")?.enabled;
    }

    async function setUp(extensions: string[]) {
      writeJson(settingsFile(), { extensions });
      const sm = SettingsManager.create(cwd, agentDir);
      const controller = new SettingsPanelController(host(sm));
      const view = async () =>
        (await controller.snapshot())!.rows.find((r) => r.kind === "builtin-toggle")!;
      const toggle = async (enabled: boolean) => {
        const outcome = await controller.write("extensions", { kind: "toggle", enabled });
        expect(outcome.ok).toBe(true);
      };
      return { view, toggle };
    }

    it.each([
      ["no entry", [], true],
      ["a -builtin entry", ["-builtin:tool-search"], false],
      ["a +builtin entry", ["+builtin:tool-search"], true],
      [
        "both a + and a - entry, where - wins",
        ["+builtin:tool-search", "-builtin:tool-search"],
        false,
      ],
      ["a + entry beside a ! glob, where + wins", ["!builtin:*", "+builtin:tool-search"], true],
    ])("shows what the CLI resolves for %s", async (_label, extensions, expected) => {
      const { view } = await setUp(extensions);

      expect(await cliEnabled()).toBe(expected);
      expect((await view()).enabled).toBe(expected);
    });

    it.each([
      ["no entry", [], ["+builtin:tool-search"]],
      ["a -builtin entry", ["-builtin:tool-search"], ["+builtin:tool-search"]],
      ["an exact ! entry", ["!builtin:tool-search"], ["+builtin:tool-search"]],
      ["a ! glob", ["!builtin:*"], ["!builtin:*", "+builtin:tool-search"]],
    ])(
      "turns the built-in on in the CLI's resolution when the panel enables it over %s",
      async (_label, extensions, fileAfterEnable) => {
        const { view, toggle } = await setUp(extensions);

        await toggle(true);

        expect(await cliEnabled()).toBe(true);
        expect(readJson(settingsFile()).extensions).toEqual(fileAfterEnable);
        expect((await view()).enabled).toBe(true);
      },
    );

    it.each([
      ["an exact ! entry", ["!builtin:tool-search"]],
      ["a ! glob", ["!builtin:*"]],
    ])("flags %s until a + or - entry decides", async (_label, extensions) => {
      const { view, toggle } = await setUp(extensions);

      expect((await view()).globalPatternOverride).toBe(true);
      await toggle(true);
      expect((await view()).globalPatternOverride).toBe(false);
    });

    it.each([
      ["no entry", []],
      ["a -builtin entry", ["-builtin:tool-search"]],
      ["a +builtin entry", ["+builtin:tool-search"]],
      ["a ! entry for another path", ["!./old-ext.ts"]],
    ])("does not flag %s", async (_label, extensions) => {
      const { view } = await setUp(extensions);

      expect((await view()).globalPatternOverride).toBe(false);
    });

    it.each([
      ["no entry", [], ["-builtin:tool-search"]],
      ["a +builtin entry", ["+builtin:tool-search"], ["-builtin:tool-search"]],
      ["an exact ! entry", ["!builtin:tool-search"], ["-builtin:tool-search"]],
      ["a ! glob", ["!builtin:*"], ["!builtin:*", "-builtin:tool-search"]],
    ])(
      "turns the built-in off in the CLI's resolution when the panel disables it over %s",
      async (_label, extensions, fileAfterDisable) => {
        const { view, toggle } = await setUp(extensions);

        await toggle(false);

        expect(readJson(settingsFile()).extensions).toEqual(fileAfterDisable);
        expect(await cliEnabled()).toBe(false);
        expect((await view()).enabled).toBe(false);
      },
    );

    it("turns the built-in back on after the panel switched it off", async () => {
      const { view, toggle } = await setUp(["./global-ext.ts"]);

      await toggle(false);
      await toggle(true);

      expect(readJson(settingsFile()).extensions).toEqual([
        "./global-ext.ts",
        "+builtin:tool-search",
      ]);
      expect(await cliEnabled()).toBe(true);
      expect((await view()).enabled).toBe(true);
    });

    it("leaves ! entries that name something else alone", async () => {
      const { toggle } = await setUp(["!./old-ext.ts", "!builtin:mcp"]);

      await toggle(true);

      expect(readJson(settingsFile()).extensions).toEqual([
        "!./old-ext.ts",
        "!builtin:mcp",
        "+builtin:tool-search",
      ]);
    });
  });

  it.each([
    ["a * glob", "!builtin:*"],
    ["a ? glob", "!builtin:tool-?earch"],
    ["a [] glob", "!builtin:tool-[s]earch"],
    ["a {} glob", "!builtin:{tool-search,other}"],
    ["an extglob", "!builtin:@(tool-search)"],
  ])(
    "flags a trusted project %s that the CLI resolves as switching the built-in off",
    async (_label, pattern) => {
      writeJson(settingsFile(), {});
      writeJson(path.join(cwd, ".pi", "settings.json"), { extensions: [pattern] });
      const trusted = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
      const resolved = await new DefaultPackageManager({
        cwd,
        agentDir,
        settingsManager: trusted,
        builtinExtensions: ["tool-search"],
      }).resolve();
      expect(
        resolved.extensions.find((entry) => entry.path === "builtin:tool-search")?.enabled,
      ).toBe(false);
      const view = (await new SettingsPanelController(host(trusted)).snapshot())!.rows.find(
        (r) => r.kind === "builtin-toggle",
      )!;
      expect(view.projectOverride).toBe(true);
    },
  );

  it("flags a toggle that a trusted project pattern overrides", async () => {
    writeJson(settingsFile(), {});
    writeJson(path.join(cwd, ".pi", "settings.json"), { extensions: ["-builtin:tool-search"] });
    const trusted = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const view = (await new SettingsPanelController(host(trusted)).snapshot())!.rows.find(
      (r) => r.kind === "builtin-toggle",
    )!;
    expect(view.projectOverride).toBe(true);
    expect(view.enabled, "the global layer alone leaves it on").toBe(true);
    const untrusted = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
    const snapshot = (await new SettingsPanelController(host(untrusted)).snapshot())!;
    expect(snapshot.projectTrusted).toBe(false);
    expect(snapshot.rows.find((r) => r.kind === "builtin-toggle")!.projectOverride).toBe(false);
  });
});

describe("VS Code settings that have no settings.json row", () => {
  const REMOVED: [string, unknown, string][] = [
    ["shellPath", "/bin/zsh", "pi.shellPath"],
    ["codemode", true, "pi.codemode.enabled"],
    ["mcp", true, "pi.mcp.enabled"],
  ];

  it.each(REMOVED)(
    "treats %s as no row, for a value and for a reset, and touches neither settings.json nor VS Code",
    async (key, written) => {
      writeJson(settingsFile(), {
        steeringMode: "all",
        shellPath: "/bin/sh",
        codemode: { mode: "only" },
        extensions: ["-builtin:mcp"],
      });
      const before = fs.readFileSync(settingsFile());
      const sm = SettingsManager.create(cwd, agentDir);
      const vscodeUpdate = vi.fn(async () => {});
      const controller = new SettingsPanelController(
        host(sm, [], { vscodeUpdate }),
        SETTINGS_ROWS,
        CURRENT_SETTINGS_STAGE,
        vscodeRows,
      );
      const requests: SettingsWriteRequest[] = [
        { kind: "value", value: written },
        { kind: "reset" },
      ];
      for (const request of requests) {
        const outcome = await controller.write(key, request, { surface: "vscode" });
        expect(!outcome.ok && outcome.reason, `${key} ${request.kind}`).toBe("unknown-key");
      }
      expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
      expect(vscodeUpdate).not.toHaveBeenCalled();
    },
  );

  it("lists none of them among the settings.json rows of the snapshot, and lists their VS Code settings as rows a face of VS Code edits, a page edits only the shell path", async () => {
    writeJson(settingsFile(), {
      shellPath: "/bin/sh",
      codemode: { mode: "only" },
      extensions: ["-builtin:mcp"],
    });
    const sm = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(
      host(sm),
      SETTINGS_ROWS,
      CURRENT_SETTINGS_STAGE,
      vscodeRows,
    );
    const snapshot = (await controller.snapshot("vscode"))!;
    const keys = snapshot.rows.map((row) => row.key);
    for (const [key] of REMOVED) expect(keys, key).not.toContain(key);
    expect(snapshot.rows.map((row) => row.section as string)).not.toContain("Managed by VS Code");
    expect(snapshot.rows.filter((row) => (row.write as string) === "readonly")).toEqual([]);
    const reasonsOf = (shown: typeof snapshot) =>
      REMOVED.map(
        ([, , vscodeKey]) => shown.vscodeRows.find((row) => row.key === vscodeKey)?.readOnlyReason,
      );
    expect(reasonsOf(snapshot)).toEqual([null, null, null]);
    expect(reasonsOf((await controller.snapshot("page"))!)).toEqual([
      null,
      "page-guard",
      "page-guard",
    ]);
  });
});

describe("row table", () => {
  it("says an image resize switch-off takes effect after a rebuild, because the read tool keeps the value it was built with", () => {
    const row = SETTINGS_ROWS.find((r) => r.key === "images.autoResize");
    expect(row?.reflect).toBe("rebuild");
  });

  const codemodeKeys = ["codemode.mode", "codemode.inlineBudget"];

  it("shows only rows up to the stage it is given and refuses writes to later ones", async () => {
    const sm = SettingsManager.inMemory();
    const controller = new SettingsPanelController(host(sm), SETTINGS_ROWS, "A");
    const keys = (await controller.snapshot())!.rows.map((r) => r.key);
    for (const key of codemodeKeys) expect(keys, key).not.toContain(key);
    expect(keys).toContain("transport");
    const outcome = await controller.write("codemode.mode", { kind: "value", value: "only" });
    expect(!outcome.ok && outcome.reason).toBe("stage");
  });

  it("keeps the rows of earlier stages visible and writable when the latest stage is shown", async () => {
    const sm = SettingsManager.inMemory();
    const stageA = SETTINGS_ROWS.filter((row) => row.stage === "A").map((row) => row.key);
    expect(stageA.length, "the table must hold the rows of the earliest stage").toBeGreaterThan(15);
    const controller = new SettingsPanelController(host(sm), SETTINGS_ROWS, "B");
    const keys = controller.visibleRows().map((row) => row.key);
    expect(keys).toEqual(expect.arrayContaining(stageA));
    expect(keys).toEqual(expect.arrayContaining(codemodeKeys));
    expect(keys.length).toBe(SETTINGS_ROWS.length);
    expect((await controller.write("transport", { kind: "value", value: "sse" })).ok).toBe(true);
    expect(sm.getGlobalSettings().transport).toBe("sse");
  });

  it("ships the latest stage: a controller built without a stage shows every row of the table", () => {
    expect(CURRENT_SETTINGS_STAGE).toBe("B");
    const defaults = new SettingsPanelController(host(SettingsManager.inMemory()));
    expect(defaults.visibleRows().map((row) => row.key)).toEqual(
      SETTINGS_ROWS.map((row) => row.key),
    );
  });

  it("dispatches a write to the handler registered for the row kind", async () => {
    const sm = SettingsManager.inMemory();
    const controller = new SettingsPanelController(host(sm));
    const write = vi.fn(async () => ({
      ok: true as const,
      key: "modelThinkingLevels",
      reflect: "session-setter" as const,
      priorErrors: [],
      warnings: [],
    }));
    const missing = await controller.write("modelThinkingLevels", {
      kind: "model-map",
      verb: "clear",
      provider: "p",
      modelId: "m",
    });
    expect(!missing.ok && missing.reason).toBe("invalid");
    controller.registerKindHandler("model-map", { write });
    await controller.write("modelThinkingLevels", {
      kind: "model-map",
      verb: "clear",
      provider: "p",
      modelId: "m",
    });
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe("security and privacy keys edited in the panel", () => {
  it("are setter rows that write only the global layer", async () => {
    writeJson(settingsFile(), { enableInstallTelemetry: false });
    writeJson(path.join(cwd, ".pi", "settings.json"), { theme: "light" });
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const controller = new SettingsPanelController(host(sm));
    const keys = ["shellCommandPrefix", "images.blockImages"];
    for (const key of keys) {
      const row = SETTINGS_ROWS.find((r) => r.key === key)!;
      expect(row.write, key).toBe("setter");
    }
    expect(
      (
        await controller.write("shellCommandPrefix", {
          kind: "value",
          value: "shopt -s expand_aliases",
        })
      ).ok,
    ).toBe(true);
    expect((await controller.write("images.blockImages", { kind: "value", value: true })).ok).toBe(
      true,
    );
    expect(readJson(settingsFile())).toEqual({
      shellCommandPrefix: "shopt -s expand_aliases",
      enableInstallTelemetry: false,
      images: { blockImages: true },
    });
    expect(readJson(path.join(cwd, ".pi", "settings.json"))).toEqual({ theme: "light" });
    expect((await controller.write("shellCommandPrefix", { kind: "value", value: "" })).ok).toBe(
      true,
    );
    expect("shellCommandPrefix" in readJson(settingsFile())).toBe(false);
  });
});

describe("codemode rows: scalars written to the global file", () => {
  const SIBLINGS = { theme: "dark", extensions: ["-builtin:mcp"] };

  function setUp(initial: Record<string, unknown>) {
    writeJson(settingsFile(), initial);
    const sm = SettingsManager.create(cwd, agentDir);
    return { sm, controller: new SettingsPanelController(host(sm)) };
  }

  const unchanged = (before: Buffer) =>
    expect(fs.readFileSync(settingsFile()).equals(before), "settings.json is untouched").toBe(true);

  it("are file-write rows of an existing scalar kind, in Tools & Extensions, shown from the later stage", () => {
    const mode = SETTINGS_ROWS.find((row) => row.key === "codemode.mode");
    const budget = SETTINGS_ROWS.find((row) => row.key === "codemode.inlineBudget");
    expect([mode?.kind, mode?.write, mode?.section, mode?.stage]).toEqual([
      "enum",
      "file-write",
      "Tools & Extensions",
      "B",
    ]);
    expect([budget?.kind, budget?.write, budget?.section, budget?.stage]).toEqual([
      "number",
      "file-write",
      "Tools & Extensions",
      "B",
    ]);
    expect(mode && "options" in mode && mode.options).toEqual(["on", "only"]);
    expect(mode && "set" in mode, "no SettingsManager setter exists for it").toBe(false);
  });

  it("are read on every request, so they apply to a session that is already open", () => {
    const mode = SETTINGS_ROWS.find((row) => row.key === "codemode.mode");
    const budget = SETTINGS_ROWS.find((row) => row.key === "codemode.inlineBudget");
    expect(
      [mode?.reflect, budget?.reflect],
      "pi reads both settings each time it builds the codemode section of a prompt",
    ).toEqual(["next-request", "next-request"]);
  });

  it("writes codemode.mode and keeps codemode.inlineBudget and every other key", async () => {
    const initial = { ...SIBLINGS, codemode: { mode: "on", inlineBudget: 1200 } };
    const { sm, controller } = setUp(initial);
    const outcome = await controller.write("codemode.mode", { kind: "value", value: "only" });
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(outcome.ok && outcome.reflect).toBe("next-request");
    expect(readJson(settingsFile())).toEqual({
      ...initial,
      codemode: { mode: "only", inlineBudget: 1200 },
    });
    expect(sm.getSettings().codemode).toEqual({ mode: "only", inlineBudget: 1200 });
  });

  it("writes codemode.inlineBudget and keeps codemode.mode and every other key", async () => {
    const initial = { ...SIBLINGS, codemode: { mode: "only", inlineBudget: 1200 } };
    const { sm, controller } = setUp(initial);
    const outcome = await controller.write("codemode.inlineBudget", { kind: "value", value: 4500 });
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(readJson(settingsFile())).toEqual({
      ...initial,
      codemode: { mode: "only", inlineBudget: 4500 },
    });
    expect(sm.getSettings().codemode).toEqual({ mode: "only", inlineBudget: 4500 });
  });

  it("creates the codemode object when the file has none, and the file when there is none", async () => {
    const { controller } = setUp(SIBLINGS);
    expect((await controller.write("codemode.inlineBudget", { kind: "value", value: 0 })).ok).toBe(
      true,
    );
    expect(readJson(settingsFile())).toEqual({ ...SIBLINGS, codemode: { inlineBudget: 0 } });

    fs.rmSync(settingsFile());
    const fresh = new SettingsPanelController(host(SettingsManager.create(cwd, agentDir)));
    expect((await fresh.write("codemode.mode", { kind: "value", value: "only" })).ok).toBe(true);
    expect(readJson(settingsFile())).toEqual({ codemode: { mode: "only" } });
  });

  it("rejects a value the row does not accept without touching the file", async () => {
    const { controller } = setUp({ ...SIBLINGS, codemode: { mode: "on" } });
    const before = fs.readFileSync(settingsFile());
    for (const [key, value] of [
      ["codemode.mode", "off"],
      ["codemode.mode", 1],
      ["codemode.inlineBudget", -1],
      ["codemode.inlineBudget", Number.NaN],
      ["codemode.inlineBudget", "12"],
    ] as const) {
      const outcome = await controller.write(key, { kind: "value", value });
      expect(!outcome.ok && outcome.reason, `${key} ${String(value)}`).toBe("invalid");
    }
    const wrongKind = await controller.write("codemode.mode", { kind: "toggle", enabled: true });
    expect(!wrongKind.ok && wrongKind.reason).toBe("invalid");
    unchanged(before);
  });

  it("does not write over a global file that is not valid JSON", async () => {
    const { controller } = setUp({ ...SIBLINGS, codemode: { mode: "on" } });
    fs.writeFileSync(settingsFile(), "{ broken", "utf-8");
    const before = fs.readFileSync(settingsFile());
    const outcome = await controller.write("codemode.mode", { kind: "value", value: "only" });
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.reason).toBe("write-failed");
    expect(!outcome.ok && outcome.errors.length).toBeGreaterThan(0);
    unchanged(before);
  });

  it("fails and leaves the file alone while another writer holds the lock", async () => {
    const { controller } = setUp({ ...SIBLINGS, codemode: { mode: "on" } });
    const before = fs.readFileSync(settingsFile());
    const release = lockfile.lockSync(settingsFile(), { realpath: false });
    const outcome = await controller
      .write("codemode.mode", { kind: "value", value: "only" })
      .finally(release);
    expect(outcome.ok).toBe(false);
    unchanged(before);
  });

  it("refuses a codemode key that holds something other than an object, and leaves the file alone", async () => {
    const { controller } = setUp({ ...SIBLINGS, codemode: "on" });
    const before = fs.readFileSync(settingsFile());
    const outcome = await controller.write("codemode.mode", { kind: "value", value: "only" });
    expect(!outcome.ok && outcome.reason).toBe("not-object");
    unchanged(before);
  });

  it("reports verify-failed when the SettingsManager does not read the file the writer wrote", async () => {
    writeJson(settingsFile(), { codemode: { mode: "on" } });
    const sm = SettingsManager.create(cwd, agentDir);
    const elsewhere = path.join(root, "elsewhere");
    const controller = new SettingsPanelController(host(sm, [], { agentDir: () => elsewhere }));
    const before = fs.readFileSync(settingsFile());
    const outcome = await controller.write("codemode.mode", { kind: "value", value: "only" });
    expect(!outcome.ok && outcome.reason).toBe("verify-failed");
    unchanged(before);
    expect(readJson(path.join(elsewhere, "settings.json"))).toEqual({ codemode: { mode: "only" } });
  });

  it("fails before writing when there is no live SettingsManager", async () => {
    const controller = new SettingsPanelController({
      writeTarget: () => undefined,
      liveSessions: () => [],
      agentDir: () => agentDir,
    });
    const outcome = await controller.write("codemode.mode", { kind: "value", value: "only" });
    expect(!outcome.ok && outcome.reason).toBe("no-session");
    expect(fs.existsSync(settingsFile())).toBe(false);
  });

  it("reloads every other SettingsManager a live session holds, and writes only the global layer", async () => {
    writeJson(settingsFile(), { codemode: { inlineBudget: 800 } });
    writeJson(path.join(cwd, ".pi", "settings.json"), { theme: "light" });
    const target = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const older = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const sessions = [stubSession(target), stubSession(older)] as unknown as SettingsSessionPort[];
    const controller = new SettingsPanelController(host(target, sessions));
    const outcome = await controller.write("codemode.mode", { kind: "value", value: "only" });
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(older.getSettings().codemode).toEqual({ mode: "only", inlineBudget: 800 });
    expect(older.drainErrors()).toEqual([]);
    expect(readJson(path.join(cwd, ".pi", "settings.json"))).toEqual({ theme: "light" });
  });

  it("shows the options of the enum, the effective values and where they come from", async () => {
    writeJson(settingsFile(), { codemode: { mode: "on" } });
    writeJson(path.join(cwd, ".pi", "settings.json"), {
      codemode: { mode: "only", inlineBudget: 900 },
    });
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const rows = (await new SettingsPanelController(host(sm)).snapshot())!.rows;
    const mode = rows.find((r) => r.key === "codemode.mode")!;
    expect(mode.options).toEqual(["on", "only"]);
    expect(mode.write).toBe("file-write");
    expect([mode.value, mode.globalValue, mode.projectValue]).toEqual(["only", "on", "only"]);
    expect([mode.origin, mode.projectOverride]).toEqual(["project", true]);
    const budget = rows.find((r) => r.key === "codemode.inlineBudget")!;
    expect([budget.value, budget.globalValue, budget.projectValue]).toEqual([900, undefined, 900]);
  });

  it("shows the defaults when nothing is set, and no budget for a value upstream would not use", async () => {
    const { controller } = setUp({ codemode: { inlineBudget: -5, mode: "sideways" } });
    const rows = (await controller.snapshot())!.rows;
    expect(rows.find((r) => r.key === "codemode.mode")!.value).toBe("on");
    expect(rows.find((r) => r.key === "codemode.inlineBudget")!.value).toBe(undefined);
  });
});

describe("number rows for compaction, retry, WebSocket and thinking budgets", () => {
  const SIBLINGS = { theme: "dark", extensions: ["-builtin:mcp"] };

  const EXPECTED = {
    "compaction.reserveTokens": ["Compaction", "next-request"],
    "compaction.keepRecentTokens": ["Compaction", "next-request"],
    "branchSummary.reserveTokens": ["Compaction", "next-request"],
    "retry.maxRetries": ["Retry", "next-request"],
    "retry.baseDelayMs": ["Retry", "next-request"],
    "retry.maxAgentDelayMs": ["Retry", "next-request"],
    "retry.provider.timeoutMs": ["Retry", "next-request"],
    "retry.provider.maxRetries": ["Retry", "next-request"],
    "retry.provider.maxRetryDelayMs": ["Retry", "next-session"],
    websocketConnectTimeoutMs: ["Network", "next-request"],
    "thinkingBudgets.minimal": ["Thinking budgets", "next-session"],
    "thinkingBudgets.low": ["Thinking budgets", "next-session"],
    "thinkingBudgets.medium": ["Thinking budgets", "next-session"],
    "thinkingBudgets.high": ["Thinking budgets", "next-session"],
  } as const;

  function setUp(initial: Record<string, unknown>) {
    writeJson(settingsFile(), initial);
    const sm = SettingsManager.create(cwd, agentDir);
    return { sm, controller: new SettingsPanelController(host(sm)) };
  }

  it("are file-write number rows of the later stage, each in its section", () => {
    const found = Object.keys(EXPECTED).map((key) => {
      const row = SETTINGS_ROWS.find((r) => r.key === key);
      return [key, row?.kind, row?.write, row?.stage, row?.section, row?.reflect];
    });
    expect(found).toEqual(
      Object.entries(EXPECTED).map(([key, [section, reflect]]) => [
        key,
        "number",
        "file-write",
        "B",
        section,
        reflect,
      ]),
    );
  });

  it("shows nothing for a key that is not set and the stored number for one that is", async () => {
    const { controller } = setUp({
      ...SIBLINGS,
      compaction: { reserveTokens: 9000 },
      retry: { provider: { timeoutMs: 45000 } },
    });
    const rows = (await controller.snapshot())!.rows;
    const value = (key: string) => rows.find((r) => r.key === key)?.value;
    expect(value("compaction.reserveTokens")).toBe(9000);
    expect(value("retry.provider.timeoutMs")).toBe(45000);
    expect(value("compaction.keepRecentTokens")).toBe(undefined);
    expect(value("websocketConnectTimeoutMs")).toBe(undefined);
    expect(value("thinkingBudgets.high")).toBe(undefined);
  });

  it("writes a key two levels down, creating retry.provider and keeping every other key", async () => {
    const initial = { ...SIBLINGS, retry: { enabled: false, maxRetries: 5 } };
    const { sm, controller } = setUp(initial);
    const outcome = await controller.write("retry.provider.timeoutMs", {
      kind: "value",
      value: 30000,
    });
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(outcome.ok && outcome.reflect).toBe("next-request");
    expect(readJson(settingsFile())).toEqual({
      ...initial,
      retry: { enabled: false, maxRetries: 5, provider: { timeoutMs: 30000 } },
    });
    expect(sm.getProviderRetrySettings().timeoutMs).toBe(30000);

    const second = await controller.write("retry.provider.maxRetries", { kind: "value", value: 1 });
    expect(second.ok, JSON.stringify(second)).toBe(true);
    expect(readJson(settingsFile()).retry).toEqual({
      enabled: false,
      maxRetries: 5,
      provider: { timeoutMs: 30000, maxRetries: 1 },
    });
  });

  it("writes the value the consumers read back", async () => {
    const { sm, controller } = setUp(SIBLINGS);
    const writes: [string, number][] = [
      ["compaction.reserveTokens", 8000],
      ["compaction.keepRecentTokens", 12000],
      ["branchSummary.reserveTokens", 4000],
      ["retry.maxRetries", 0],
      ["retry.baseDelayMs", 500],
      ["retry.maxAgentDelayMs", 9000],
      ["retry.provider.maxRetryDelayMs", 0],
      ["websocketConnectTimeoutMs", 0],
      ["thinkingBudgets.minimal", 2000],
      ["thinkingBudgets.high", 20000],
    ];
    for (const [key, value] of writes) {
      const outcome = await controller.write(key, { kind: "value", value });
      expect(outcome.ok, `${key} ${JSON.stringify(outcome)}`).toBe(true);
    }
    expect(sm.getCompactionSettings()).toMatchObject({
      reserveTokens: 8000,
      keepRecentTokens: 12000,
    });
    expect(sm.getBranchSummarySettings().reserveTokens).toBe(4000);
    expect(sm.getRetrySettings()).toMatchObject({
      maxRetries: 0,
      baseDelayMs: 500,
      maxAgentDelayMs: 9000,
    });
    expect(sm.getProviderRetrySettings().maxRetryDelayMs).toBe(0);
    expect(sm.getWebSocketConnectTimeoutMs()).toBe(0);
    expect(sm.getThinkingBudgets()).toEqual({ minimal: 2000, high: 20000 });
  });

  it("refuses a fraction on a whole-number row and 0 for the provider request timeout, without touching the file", async () => {
    const { controller } = setUp(SIBLINGS);
    const before = fs.readFileSync(settingsFile());
    for (const [key, value] of [
      ["compaction.reserveTokens", 1.5],
      ["compaction.keepRecentTokens", -1],
      ["retry.maxRetries", Number.NaN],
      ["retry.provider.timeoutMs", 0],
      ["websocketConnectTimeoutMs", 1e300],
      ["thinkingBudgets.low", "2048"],
    ] as const) {
      const outcome = await controller.write(key, { kind: "value", value });
      expect(!outcome.ok && outcome.reason, `${key} ${String(value)}`).toBe("invalid");
    }
    const fraction = await controller.write("compaction.reserveTokens", {
      kind: "value",
      value: 1.5,
    });
    expect(!fraction.ok && fraction.message).toBe(
      "compaction.reserveTokens must be a whole number >= 0",
    );
    const zero = await controller.write("retry.provider.timeoutMs", { kind: "value", value: 0 });
    expect(!zero.ok && zero.message).toBe("retry.provider.timeoutMs must be a whole number >= 1");
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it("keeps the number rows that take a fraction as they were: codemode.inlineBudget accepts one", async () => {
    const { controller } = setUp(SIBLINGS);
    const outcome = await controller.write("codemode.inlineBudget", { kind: "value", value: 1.5 });
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
  });

  it("refuses a parent key that holds something other than an object, and leaves the file alone", async () => {
    const { controller } = setUp({ ...SIBLINGS, retry: "none" });
    const before = fs.readFileSync(settingsFile());
    for (const key of ["retry.maxRetries", "retry.provider.timeoutMs"]) {
      const outcome = await controller.write(key, { kind: "value", value: 1000 });
      expect(!outcome.ok && outcome.reason, key).toBe("not-object");
    }
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it("shows a stored number pi would reject, and writing a valid one repairs it", async () => {
    const { sm, controller } = setUp({ ...SIBLINGS, compaction: { reserveTokens: 1.5 } });
    expect(() => sm.getCompactionReserveTokens()).toThrow();
    const shown = (await controller.snapshot())!.rows.find(
      (r) => r.key === "compaction.reserveTokens",
    );
    expect(shown?.value).toBe(1.5);
    const outcome = await controller.write("compaction.reserveTokens", {
      kind: "value",
      value: 2048,
    });
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(sm.getCompactionReserveTokens()).toBe(2048);
  });

  it("survives a write of compaction.enabled and retry.enabled from a manager that loaded the file earlier", async () => {
    const initial = { ...SIBLINGS, compaction: { enabled: true }, retry: { enabled: true } };
    writeJson(settingsFile(), initial);
    const stale = SettingsManager.create(cwd, agentDir);
    const controller = new SettingsPanelController(host(SettingsManager.create(cwd, agentDir)));
    for (const [key, value] of [
      ["retry.maxRetries", 7],
      ["retry.provider.maxRetries", 2],
      ["compaction.reserveTokens", 5000],
    ] as const) {
      expect((await controller.write(key, { kind: "value", value })).ok, key).toBe(true);
    }
    stale.setCompactionEnabled(false);
    stale.setRetryEnabled(false);
    await stale.flush();
    expect(readJson(settingsFile())).toEqual({
      ...initial,
      compaction: { enabled: false, reserveTokens: 5000 },
      retry: { enabled: false, maxRetries: 7, provider: { maxRetries: 2 } },
    });
  });
});

describe("Reset to default of number rows", () => {
  const SIBLINGS = { theme: "dark", extensions: ["-builtin:mcp"] };

  function setUp(initial: Record<string, unknown>) {
    writeJson(settingsFile(), initial);
    const sm = SettingsManager.create(cwd, agentDir);
    return { sm, controller: new SettingsPanelController(host(sm)) };
  }

  const numberKeys = SETTINGS_ROWS.filter((r) => r.kind === "number").map((r) => r.key);

  it("covers the setter row and every file-write number row of the table", () => {
    expect(numberKeys).toContain("httpIdleTimeoutMs");
    expect(numberKeys).toContain("codemode.inlineBudget");
    expect(numberKeys).toContain("retry.provider.timeoutMs");
    expect(numberKeys).toContain("thinkingBudgets.high");
    expect(numberKeys.length).toBeGreaterThanOrEqual(16);
  });

  it("removes only its own key from the global file, for every number row", async () => {
    for (const key of numberKeys) {
      const segments = key.split(".");
      const leaf = segments.pop()!;
      const value: Record<string, unknown> = { [leaf]: 777, other: 1 };
      let nested: Record<string, unknown> = value;
      for (const segment of segments.reverse()) nested = { [segment]: nested };
      const { controller } = setUp({ ...SIBLINGS, ...nested });
      const outcome = await controller.write(key, { kind: "reset" });
      expect(outcome.ok, `${key}: ${JSON.stringify(outcome)}`).toBe(true);
      const file = readJson(settingsFile());
      expect(file.theme, key).toBe("dark");
      expect(file.extensions, key).toEqual(["-builtin:mcp"]);
      let cursor: unknown = file;
      for (const segment of key.split(".").slice(0, -1)) {
        cursor = (cursor as Record<string, unknown>)[segment];
      }
      expect((cursor as Record<string, unknown>)[leaf], key).toBeUndefined();
      expect((cursor as Record<string, unknown>).other, key).toBe(1);
    }
  });

  it("makes the SettingsManager read pi's default again and reports reflect", async () => {
    const { sm, controller } = setUp({
      ...SIBLINGS,
      httpIdleTimeoutMs: 1000,
      compaction: { reserveTokens: 9000 },
    });
    expect(sm.getHttpIdleTimeoutMs()).toBe(1000);
    const first = await controller.write("httpIdleTimeoutMs", { kind: "reset" });
    expect(first.ok && first.reflect).toBe("next-request");
    expect(sm.getHttpIdleTimeoutMs()).not.toBe(1000);
    expect(readJson(settingsFile()).httpIdleTimeoutMs).toBeUndefined();

    expect(sm.getCompactionReserveTokens()).toBe(9000);
    expect((await controller.write("compaction.reserveTokens", { kind: "reset" })).ok).toBe(true);
    expect(sm.getCompactionReserveTokens()).toBe(16384);
  });

  it("leaves the file byte for byte as it was when the key is not set", async () => {
    const { controller } = setUp({ ...SIBLINGS, compaction: { enabled: false } });
    const before = fs.readFileSync(settingsFile());
    const outcome = await controller.write("compaction.reserveTokens", { kind: "reset" });
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it("does not write over a global file that is not valid JSON", async () => {
    const { controller } = setUp({ ...SIBLINGS, retry: { maxRetries: 5 } });
    fs.writeFileSync(settingsFile(), "{ broken", "utf-8");
    const outcome = await controller.write("retry.maxRetries", { kind: "reset" });
    expect(outcome.ok).toBe(false);
    expect(fs.readFileSync(settingsFile(), "utf-8")).toBe("{ broken");
  });

  it("only changes the global layer: a trusted project value stays", async () => {
    writeJson(settingsFile(), { ...SIBLINGS, retry: { maxRetries: 5 } });
    writeJson(path.join(cwd, ".pi", "settings.json"), { retry: { maxRetries: 9 } });
    const sm = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const controller = new SettingsPanelController(host(sm));
    expect((await controller.write("retry.maxRetries", { kind: "reset" })).ok).toBe(true);
    expect(readJson(settingsFile()).retry).toEqual({});
    expect(readJson(path.join(cwd, ".pi", "settings.json"))).toEqual({
      retry: { maxRetries: 9 },
    });
    const view = (await controller.snapshot())!.rows.find((r) => r.key === "retry.maxRetries")!;
    expect(view.globalValue).toBeUndefined();
    expect(view.projectValue).toBe(9);
  });

  it("refuses a reset on a row that is not a number, and on a key that is no row, without touching the file", async () => {
    const { controller } = setUp({
      ...SIBLINGS,
      transport: "sse",
      images: { blockImages: true },
    });
    const before = fs.readFileSync(settingsFile());
    for (const key of ["transport", "images.blockImages", "shellCommandPrefix", "npmCommand"]) {
      const outcome = await controller.write(key, { kind: "reset" });
      expect(!outcome.ok && outcome.reason, key).toBe("invalid");
    }
    const noRow = await controller.write("shellPath", { kind: "reset" });
    expect(!noRow.ok && noRow.reason).toBe("unknown-key");
    const toggle = await controller.write("extensions", { kind: "reset" });
    expect(!toggle.ok && toggle.reason).toBe("invalid");
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it("reloads every other SettingsManager a live session holds", async () => {
    writeJson(settingsFile(), { ...SIBLINGS, retry: { maxRetries: 5 } });
    const target = SettingsManager.create(cwd, agentDir);
    const other = SettingsManager.create(cwd, agentDir);
    const sessions = [stubSession(target), stubSession(other)] as unknown as SettingsSessionPort[];
    const controller = new SettingsPanelController(host(target, sessions));
    expect(other.getRetrySettings().maxRetries).toBe(5);
    expect((await controller.write("retry.maxRetries", { kind: "reset" })).ok).toBe(true);
    expect(other.getRetrySettings().maxRetries).toBe(3);
  });
});

describe("rows that used to be copied from VS Code settings", () => {
  const MOVED = {
    defaultProvider: ["General", "string", "file-write", "next-session"],
    defaultModel: ["General", "string", "file-write", "next-session"],
    defaultThinkingLevel: ["General", "enum", "setter", "next-session"],
    steeringMode: ["General", "enum", "setter", "session-setter"],
    followUpMode: ["General", "enum", "setter", "session-setter"],
    "compaction.enabled": ["Compaction", "boolean", "setter", "next-request"],
    "retry.enabled": ["Retry", "boolean", "setter", "next-request"],
  } as const;

  const findAnyModel = (provider: string, id: string) =>
    ({ provider, id, name: id }) as unknown as Model<Api>;

  function setUp(
    initial: Record<string, unknown>,
    sessions: SettingsSessionPort[] = [],
    extra: Partial<SettingsPanelHost> = {},
  ) {
    writeJson(settingsFile(), initial);
    const sm = SettingsManager.create(cwd, agentDir);
    return { sm, controller: new SettingsPanelController(host(sm, sessions, extra)) };
  }

  it("are editable rows of the first stage, each in its section", () => {
    const found = Object.keys(MOVED).map((key) => {
      const row = SETTINGS_ROWS.find((r) => r.key === key);
      return [key, row?.section, row?.kind, row?.write, row?.reflect, row?.stage];
    });
    expect(found).toEqual(
      Object.entries(MOVED).map(([key, [section, kind, write, reflect]]) => [
        key,
        section,
        kind,
        write,
        reflect,
        "A",
      ]),
    );
  });

  it("shows what settings.json holds and nothing from VS Code", async () => {
    const { controller } = setUp({
      steeringMode: "all",
      defaultProvider: "anthropic",
      compaction: { enabled: false },
    });
    const snapshot = (await controller.snapshot())!;
    const rows = snapshot.rows;
    const view = (key: string) => rows.find((r) => r.key === key)!;
    expect(view("steeringMode")).toMatchObject({ value: "all", origin: "global", write: "setter" });
    expect(view("steeringMode").options).toEqual(["all", "one-at-a-time"]);
    expect(view("followUpMode").value).toBe("one-at-a-time");
    expect(rows.map((r) => r.key)).not.toContain("defaultProvider");
    expect(rows.map((r) => r.key)).not.toContain("defaultModel");
    const pair = snapshot.modelPairs.find((p) => p.id === "default")!;
    expect(pair).toMatchObject({ store: "settings-json", provider: "anthropic", partial: true });
    expect(pair.model).toBeUndefined();
    expect(view("defaultThinkingLevel").value).toBeUndefined();
    expect(view("defaultThinkingLevel").options).toEqual([
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(view("compaction.enabled").value).toBe(false);
    expect(view("retry.enabled").value).toBe(true);
    expect(rows.filter((r) => (r.write as string) === "readonly")).toEqual([]);
  });

  it("writes the queue modes through the setters and pushes them into every live Agent", async () => {
    const sm = SettingsManager.create(cwd, agentDir);
    const sessions = [stubSession(sm), stubSession(sm)];
    const controller = new SettingsPanelController(
      host(sm, sessions as unknown as SettingsSessionPort[]),
    );
    expect((await controller.write("steeringMode", { kind: "value", value: "all" })).ok).toBe(true);
    expect((await controller.write("followUpMode", { kind: "value", value: "all" })).ok).toBe(true);
    expect(sm.getSteeringMode()).toBe("all");
    expect(sm.getFollowUpMode()).toBe("all");
    for (const session of sessions) {
      expect(session.agent.steeringMode).toBe("all");
      expect(session.agent.followUpMode).toBe("all");
    }
    expect(readJson(settingsFile())).toMatchObject({ steeringMode: "all", followUpMode: "all" });
  });

  it("rejects a queue mode or thinking level outside the options without writing", async () => {
    const { controller } = setUp({ theme: "dark" });
    const before = fs.readFileSync(settingsFile());
    for (const [key, value] of [
      ["steeringMode", "sometimes"],
      ["followUpMode", ""],
      ["defaultThinkingLevel", "extreme"],
      ["compaction.enabled", "true"],
      ["retry.enabled", 1],
    ] as const) {
      const outcome = await controller.write(key, { kind: "value", value });
      expect(!outcome.ok && outcome.reason, key).toBe("invalid");
    }
    expect(fs.readFileSync(settingsFile()).equals(before)).toBe(true);
  });

  it("writes the default thinking level, off included, and the consumers read it back", async () => {
    const { sm, controller } = setUp({});
    for (const level of ["off", "high", "max"]) {
      const outcome = await controller.write("defaultThinkingLevel", {
        kind: "value",
        value: level,
      });
      expect(outcome.ok, level).toBe(true);
      expect(sm.getDefaultThinkingLevel()).toBe(level);
      expect(SettingsManager.create(cwd, agentDir).getDefaultThinkingLevel()).toBe(level);
    }
  });

  it("writes the switches and the consumers read them back, also from a manager created later", async () => {
    const { controller } = setUp({ compaction: { reserveTokens: 5000 }, retry: { maxRetries: 4 } });
    expect((await controller.write("compaction.enabled", { kind: "value", value: false })).ok).toBe(
      true,
    );
    expect((await controller.write("retry.enabled", { kind: "value", value: false })).ok).toBe(
      true,
    );
    const fresh = SettingsManager.create(cwd, agentDir);
    expect(fresh.getCompactionEnabled()).toBe(false);
    expect(fresh.getRetryEnabled()).toBe(false);
    expect(readJson(settingsFile())).toMatchObject({
      compaction: { reserveTokens: 5000, enabled: false },
      retry: { maxRetries: 4, enabled: false },
    });
  });

  it("writes the default provider and model only as a pair, and a clear removes both keys", async () => {
    const { sm, controller } = setUp({ theme: "dark" }, [], { findSettingsModel: findAnyModel });
    const untouched = fs.readFileSync(settingsFile());
    for (const [key, value] of [
      ["defaultProvider", "anthropic"],
      ["defaultModel", "claude-x"],
      ["defaultModel", ""],
    ] as const) {
      const refused = await controller.write(key, { kind: "value", value });
      expect(!refused.ok && refused.reason, key).toBe("invalid");
    }
    expect(fs.readFileSync(settingsFile()).equals(untouched)).toBe(true);

    const pair = {
      kind: "model-pair",
      verb: "set",
      provider: "anthropic",
      modelId: "claude-x",
    } as const;
    expect((await controller.write("modelPair:default", pair)).ok).toBe(true);
    expect(sm.getDefaultProvider()).toBe("anthropic");
    expect(sm.getDefaultModel()).toBe("claude-x");
    expect(readJson(settingsFile())).toMatchObject({
      theme: "dark",
      defaultProvider: "anthropic",
      defaultModel: "claude-x",
    });

    const cleared = await controller.write("modelPair:default", {
      kind: "model-pair",
      verb: "clear",
    });
    expect(cleared.ok).toBe(true);
    expect(sm.getDefaultProvider()).toBeUndefined();
    expect(sm.getDefaultModel()).toBeUndefined();
    expect(readJson(settingsFile())).toEqual({ theme: "dark" });
  });

  it("keeps a value the pi CLI wrote: a manager created again does not change it", async () => {
    writeJson(settingsFile(), { steeringMode: "all", compaction: { enabled: false } });
    const first = SettingsManager.create(cwd, agentDir);
    await first.flush();
    const second = SettingsManager.create(cwd, agentDir);
    expect(second.getSteeringMode()).toBe("all");
    expect(second.getCompactionEnabled()).toBe(false);
    expect(readJson(settingsFile())).toEqual({
      steeringMode: "all",
      compaction: { enabled: false },
    });
  });

  it("reloads every other SettingsManager a live session holds after a write", async () => {
    writeJson(settingsFile(), {});
    const target = SettingsManager.create(cwd, agentDir);
    const older = SettingsManager.create(cwd, agentDir);
    const sessions = [stubSession(target), stubSession(older)] as unknown as SettingsSessionPort[];
    const controller = new SettingsPanelController(
      host(target, sessions, { findSettingsModel: findAnyModel }),
    );
    const pair = { kind: "model-pair", verb: "set", provider: "p", modelId: "m" } as const;
    expect((await controller.write("modelPair:default", pair)).ok).toBe(true);
    expect((await controller.write("retry.enabled", { kind: "value", value: false })).ok).toBe(
      true,
    );
    expect(older.getDefaultModel()).toBe("m");
    expect(older.getRetryEnabled()).toBe(false);
  });
});
