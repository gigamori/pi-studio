import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  SettingsPanelController,
  type SettingsPanelHost,
  type SettingsSurface,
  type SettingsWriteRequest,
  type VscodeInspection,
} from "./controller.ts";
import { CURRENT_SETTINGS_STAGE, SETTINGS_ROWS } from "./rows.ts";
import { buildVscodeRows } from "./vscode-rows.ts";

const manifest = JSON.parse(
  fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
    "utf-8",
  ),
);
const vscodeRows = buildVscodeRows(manifest);

let root: string;
let agentDir: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "settings-panel-vscode-write-"));
  agentDir = path.join(root, "agent");
  fs.mkdirSync(agentDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

interface RigOptions {
  inspections?: Record<string, VscodeInspection>;
  updateError?: Error;
  inspectError?: Error;
  afterError?: Error;
  without?: ("vscodeInspect" | "vscodeUpdate" | "afterVscodeWrite")[];
  stage?: "A" | "B";
}

function rig(options: RigOptions = {}) {
  const updates: { key: string; value: unknown }[] = [];
  const inspected: string[] = [];
  const after: string[] = [];
  const writeTarget = vi.fn(() => SettingsManager.inMemory());
  const host: SettingsPanelHost = {
    writeTarget,
    liveSessions: () => [],
    agentDir: () => agentDir,
    vscodeInspect: (key) => {
      inspected.push(key);
      if (options.inspectError) throw options.inspectError;
      return options.inspections?.[key];
    },
    vscodeUpdate: async (key, value) => {
      if (options.updateError) throw options.updateError;
      updates.push({ key, value });
    },
    afterVscodeWrite: (key) => {
      if (options.afterError) throw options.afterError;
      after.push(key);
    },
  };
  for (const name of options.without ?? []) delete host[name];
  const controller = new SettingsPanelController(
    host,
    SETTINGS_ROWS,
    options.stage ?? CURRENT_SETTINGS_STAGE,
    vscodeRows,
  );
  return { controller, updates, inspected, after, writeTarget };
}

type Rig = ReturnType<typeof rig>;

const value = (v: unknown): SettingsWriteRequest => ({ kind: "value", value: v });
const reset: SettingsWriteRequest = { kind: "reset" };

function put(
  r: Rig,
  key: string,
  request: SettingsWriteRequest,
  surface: SettingsSurface = "vscode",
) {
  return r.controller.write(key, request, { surface });
}

describe("finding a VS Code setting row", () => {
  it("finds a row by its full key and not by the key without pi.", () => {
    const { controller } = rig();
    expect(controller.findVscodeRow("pi.shellPath")?.kind).toBe("string");
    expect(controller.findVscodeRow("shellPath")).toBeUndefined();
    expect(controller.findVscodeRow("pi.notInTheManifest")).toBeUndefined();
  });
});

describe("writing a VS Code setting row", () => {
  it.each<[string, unknown]>([
    ["pi.hideThinkingBlock", true],
    ["pi.hideThinkingBlock", false],
    ["pi.subagent.contextMode", "handoff"],
    ["pi.shellPath", "/bin/sh"],
    ["pi.shellPath", ""],
    ["pi.subagent.depthLimit", 0],
    ["pi.tabNameMaxLength", 1],
    ["pi.childSession.stopGraceSeconds", 2.5],
    ["pi.llmWiki.execTimeoutMs", 0.5],
  ])("hands the host the full key and the value of %s: %s", async (key, written) => {
    const r = rig();
    const outcome = await put(r, key, value(written));
    expect(outcome).toMatchObject({ ok: true, key, warnings: [], priorErrors: [] });
    expect(r.updates).toEqual([{ key, value: written }]);
    expect(r.after).toEqual([key]);
  });

  it.each<[string, unknown]>([
    ["pi.hideThinkingBlock", "true"],
    ["pi.hideThinkingBlock", 1],
    ["pi.subagent.contextMode", "bogus"],
    ["pi.subagent.contextMode", 3],
    ["pi.shellPath", null],
    ["pi.shellPath", 5],
    ["pi.subagent.depthLimit", 1.5],
    ["pi.subagent.depthLimit", -1],
    ["pi.subagent.depthLimit", "2"],
    ["pi.tabNameMaxLength", 0],
    ["pi.childSession.stopGraceSeconds", 0],
    ["pi.childSession.stopGraceSeconds", -3],
    ["pi.llmWiki.execTimeoutMs", 0],
    ["pi.llmWiki.execTimeoutMs", Number.NaN],
    ["pi.llmWiki.execTimeoutMs", Number.POSITIVE_INFINITY],
  ])("refuses %s = %s as invalid and writes nothing", async (key, written) => {
    const r = rig();
    const outcome = await put(r, key, value(written));
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.reason).toBe("invalid");
    expect(!outcome.ok && outcome.message).toContain(key);
    expect(r.updates).toEqual([]);
    expect(r.after).toEqual([]);
  });

  it.each([
    "pi.hideThinkingBlock",
    "pi.subagent.contextMode",
    "pi.shellPath",
    "pi.subagent.depthLimit",
    "pi.childSession.stopGraceSeconds",
  ])("resets %s by handing the host undefined for it", async (key) => {
    const r = rig();
    const outcome = await put(r, key, reset);
    expect(outcome).toMatchObject({ ok: true, key, warnings: [] });
    expect(r.updates).toEqual([{ key, value: undefined }]);
    expect(r.after).toEqual([key]);
  });

  it.each<SettingsWriteRequest>([
    { kind: "toggle", enabled: true },
    { kind: "tool-list", edit: { op: "reset" } },
  ])("takes only a value or a reset, not a %j request", async (request) => {
    const r = rig();
    const outcome = await put(r, "pi.hideThinkingBlock", request);
    expect(!outcome.ok && outcome.reason).toBe("invalid");
    expect(r.updates).toEqual([]);
  });

  it.each(["pi.notInTheManifest", "subagent.enabled", "pi.pi.subagent.enabled", "pi.", ""])(
    "treats the key %j as no row at all",
    async (key) => {
      const r = rig();
      const outcome = await put(r, key, value(true));
      expect(!outcome.ok && outcome.reason).toBe("unknown-key");
      expect(r.updates).toEqual([]);
    },
  );

  it("does not apply the stage of the settings.json rows", async () => {
    const r = rig({ stage: "A" });
    const outcome = await put(r, "pi.hideThinkingBlock", value(true));
    expect(outcome.ok).toBe(true);
  });

  it("never reads or writes settings.json, and needs no session", async () => {
    const file = path.join(agentDir, "settings.json");
    fs.writeFileSync(file, JSON.stringify({ theme: "dark" }), "utf-8");
    const before = fs.readFileSync(file);
    const r = rig();
    await put(r, "pi.hideThinkingBlock", value(true));
    await put(r, "pi.hideThinkingBlock", reset);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(r.writeTarget).not.toHaveBeenCalled();
    expect(r.updates).toHaveLength(2);
  });

  it("still sends a settings.json key to the settings.json rows", async () => {
    const r = rig();
    const outcome = await put(r, "transport", value("bogus"));
    expect(!outcome.ok && outcome.reason).toBe("invalid");
    expect(r.updates).toEqual([]);
  });

  it("sends the key of a VS Code setting without its pi. to no row, as the settings.json rows hold none", async () => {
    const r = rig();
    for (const key of ["shellPath", "codemode", "mcp"]) {
      const outcome = await put(r, key, value("/bin/sh"));
      expect(!outcome.ok && outcome.reason, key).toBe("unknown-key");
    }
    expect(r.updates).toEqual([]);
  });
});

describe("a VS Code setting row the panel does not edit", () => {
  const READ_ONLY: Record<string, unknown> = {
    "pi.subagent.explicitModels": "provider/model",
    "pi.gitCheckpoint.autoLimit": 5,
    "pi.gitCheckpoint.manualLimit": "unlimited",
    "pi.workspaceSandbox.allowedPaths": ["/work"],
    "pi.claudeAgentSdk.settingSources": ["user"],
    "pi.decisionModels.servers": [
      { name: "local-decider", url: "http://127.0.0.1:8080", models: ["m"] },
    ],
    "pi.decisionModels.roles": { "shell-review": { provider: "local-decider", model: "m" } },
    "pi.experimental.stripAvailableTools": true,
    "pi.experimental.systemPromptEditor": true,
    "pi.experimental.modelsDevImport": true,
    "pi.experimental.modelsDevImportExclude": ["healthcare"],
    "pi.browserAccess.power.origins": ["https://10.8.0.4"],
    "pi.browserAccess.restricted.auditDir": "/srv/audit",
    "pi.browserAccess.restricted.origins": ["https://10.8.0.4:8444"],
    "pi.browserAccess.restricted.shareVsCodeHistory": true,
    "pi.browserAccess.restricted.writablePaths": ["/srv/out"],
  };

  it("covers the ten list, object or union keys, the experimental keys and the two workspace-only keys of the manifest", () => {
    const fromManifest = vscodeRows
      .filter((row) => row.readOnlyReason !== null)
      .map((row) => row.key)
      .sort();
    expect(Object.keys(READ_ONLY).sort()).toEqual(fromManifest);
  });

  describe.each<SettingsSurface>(["vscode", "page"])("sent from the %s surface", (surface) => {
    it.each(Object.entries(READ_ONLY))("refuses a write of %s", async (key, written) => {
      const r = rig();
      const outcome = await put(r, key, value(written), surface);
      expect(outcome).toMatchObject({ ok: false, key, reason: "readonly", vscodeKey: key });
      expect(r.updates).toEqual([]);
      expect(r.after).toEqual([]);
    });

    it.each(Object.keys(READ_ONLY))("refuses a reset of %s", async (key) => {
      const r = rig();
      const outcome = await put(r, key, reset, surface);
      expect(outcome).toMatchObject({ ok: false, key, reason: "readonly", vscodeKey: key });
      expect(r.updates).toEqual([]);
      expect(r.after).toEqual([]);
    });

    it("accepts a write and a reset of a row that is editable", async () => {
      const r = rig();
      const written = await put(r, "pi.subagent.enabled", value(true), surface);
      const cleared = await put(r, "pi.subagent.enabled", reset, surface);
      expect(written.ok && cleared.ok).toBe(true);
      expect(r.updates).toEqual([
        { key: "pi.subagent.enabled", value: true },
        { key: "pi.subagent.enabled", value: undefined },
      ]);
    });
  });

  it("refuses a write that arrives with no surface named", async () => {
    const r = rig();
    const outcome = await r.controller.write("pi.experimental.modelsDevImport", value(true));
    expect(!outcome.ok && outcome.reason).toBe("readonly");
    expect(r.updates).toEqual([]);
  });
});

describe("a workspace value that overrides the one the panel writes", () => {
  it.each(["workspaceValue", "workspaceFolderValue"] as const)(
    "reports the write as saved with a warning when %s is set",
    async (field) => {
      const r = rig({ inspections: { "pi.hideThinkingBlock": { [field]: false } } });
      const outcome = await put(r, "pi.hideThinkingBlock", value(true));
      expect(outcome.ok).toBe(true);
      expect(outcome.ok && outcome.warnings).toHaveLength(1);
      expect(outcome.ok && outcome.warnings[0]).toMatch(/saved/i);
      expect(outcome.ok && outcome.warnings[0]).toMatch(/workspace/i);
      expect(r.updates).toEqual([{ key: "pi.hideThinkingBlock", value: true }]);
      expect(r.inspected).toEqual(["pi.hideThinkingBlock"]);
    },
  );

  it("reports a reset the same way", async () => {
    const r = rig({ inspections: { "pi.hideThinkingBlock": { workspaceValue: true } } });
    const outcome = await put(r, "pi.hideThinkingBlock", reset);
    expect(outcome.ok && outcome.warnings).toHaveLength(1);
    expect(outcome.ok && outcome.warnings[0]).toMatch(/workspace/i);
    expect(r.updates).toEqual([{ key: "pi.hideThinkingBlock", value: undefined }]);
  });

  it("says nothing when only the user and default layers hold a value", async () => {
    const r = rig({
      inspections: { "pi.hideThinkingBlock": { defaultValue: false, globalValue: true } },
    });
    const outcome = await put(r, "pi.hideThinkingBlock", value(true));
    expect(outcome.ok && outcome.warnings).toEqual([]);
  });

  it("says nothing for a machine-scoped key, which VS Code never takes from the workspace", async () => {
    const r = rig({ inspections: { "pi.shellGuard.nonGitBash": { workspaceValue: "warn" } } });
    const outcome = await put(r, "pi.shellGuard.nonGitBash", value("block"));
    expect(outcome.ok && outcome.warnings).toEqual([]);
    expect(r.updates).toEqual([{ key: "pi.shellGuard.nonGitBash", value: "block" }]);
  });

  it("writes without a warning when the host cannot inspect", async () => {
    const r = rig({ without: ["vscodeInspect"] });
    const outcome = await put(r, "pi.hideThinkingBlock", value(true));
    expect(outcome.ok && outcome.warnings).toEqual([]);
  });

  it("keeps the write a success and names the problem when inspect throws", async () => {
    const r = rig({ inspectError: new Error("inspect broke") });
    const outcome = await put(r, "pi.hideThinkingBlock", value(true));
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.warnings.join(" ")).toContain("inspect broke");
    expect(r.updates).toHaveLength(1);
    expect(r.after).toEqual(["pi.hideThinkingBlock"]);
  });
});

describe("when the host cannot or fails to write a VS Code setting", () => {
  it("reports write-failed with the host's message when the update rejects", async () => {
    const r = rig({ updateError: new Error("settings.json is locked") });
    const outcome = await put(r, "pi.hideThinkingBlock", value(true));
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.reason).toBe("write-failed");
    expect(!outcome.ok && outcome.message).toContain("settings.json is locked");
    expect(r.after).toEqual([]);
    expect(r.inspected).toEqual([]);
  });

  it("reports unavailable when the host has no way to update VS Code settings", async () => {
    const r = rig({ without: ["vscodeUpdate"] });
    const outcome = await put(r, "pi.hideThinkingBlock", value(true));
    expect(!outcome.ok && outcome.reason).toBe("unavailable");
    expect(r.after).toEqual([]);
  });

  it("keeps the write a success and names the problem when the hook after it throws", async () => {
    const r = rig({ afterError: new Error("refresh broke") });
    const outcome = await put(r, "pi.hideThinkingBlock", value(true));
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.warnings.join(" ")).toContain("refresh broke");
    expect(r.updates).toHaveLength(1);
  });

  it("writes when the host has no hook for after a write", async () => {
    const r = rig({ without: ["afterVscodeWrite"] });
    const outcome = await put(r, "pi.hideThinkingBlock", value(true));
    expect(outcome.ok).toBe(true);
  });
});
