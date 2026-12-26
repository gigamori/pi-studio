import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  SettingsPanelController,
  type SettingsPanelHost,
  type SettingsSurface,
  type SettingsWriteRequest,
} from "./controller.ts";
import { CURRENT_SETTINGS_STAGE, SETTINGS_ROWS } from "./rows.ts";
import { buildVscodeRows, WORKSPACE_ONLY_KEYS } from "./vscode-rows.ts";
import { SHARE_VSCODE_HISTORY_SETTING } from "../core/restricted-history.ts";
import { AUDIT_DIR_SETTING } from "../web-host-directory.ts";
import { GUARD_SETTING_KEYS } from "../workspace-toggle-notice.ts";

const manifestRows = buildVscodeRows(
  JSON.parse(
    fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
      "utf-8",
    ),
  ),
);

const GUARD_KEYS = [
  "pi.workspaceSandbox.enabled",
  "pi.workspaceSandbox.shellReview",
  "pi.permissionGate.enabled",
  "pi.protectedPaths.enabled",
  "pi.mcp.enabled",
  "pi.mcp.enableInChildSessions",
  "pi.codemode.enabled",
  "pi.projectTrust.requireExplicitTrust",
  "pi.shellGuard.nonGitBash",
  "pi.workspaceSandbox.allowedPaths",
  "pi.workspaceSandbox.shellReviewDeciderThreshold",
  "pi.decisionModels.servers",
  "pi.decisionModels.roles",
  "pi.oauth.callbackHost",
];

const REVIEW_PAIR_GUARD_KEYS = [
  "pi.workspaceSandbox.shellReviewProvider",
  "pi.workspaceSandbox.shellReviewModel",
];

const ROW_READ_ONLY_KEYS = [
  "pi.subagent.explicitModels",
  "pi.gitCheckpoint.autoLimit",
  "pi.gitCheckpoint.manualLimit",
  "pi.workspaceSandbox.allowedPaths",
  "pi.claudeAgentSdk.settingSources",
  "pi.decisionModels.servers",
  "pi.decisionModels.roles",
  "pi.experimental.stripAvailableTools",
  "pi.experimental.systemPromptEditor",
  "pi.experimental.modelsDevImport",
  "pi.experimental.modelsDevImportExclude",
  "pi.browserAccess.power.origins",
  "pi.browserAccess.restricted.origins",
  "pi.browserAccess.restricted.writablePaths",
  "pi.browserAccess.restricted.auditDir",
  "pi.browserAccess.restricted.shareVsCodeHistory",
];

const BROWSER_ACCESS_FACE_KEYS = [
  "pi.browserAccess.caddyDir",
  "pi.browserAccess.power.enabled",
  "pi.browserAccess.power.portRange",
  "pi.browserAccess.power.unresponsiveTimeoutSeconds",
  "pi.browserAccess.restricted.graceSeconds",
  "pi.browserAccess.restricted.portRange",
  "pi.browserAccess.restricted.reauthSeconds",
  "pi.browserAccess.restricted.scratchDir",
];

const SURFACES: SettingsSurface[] = ["vscode", "page"];

function rig(rows = manifestRows) {
  const updates: { key: string; value: unknown }[] = [];
  const host: SettingsPanelHost = {
    writeTarget: () => SettingsManager.inMemory(),
    liveSessions: () => [],
    agentDir: () => "unused",
    vscodeUpdate: async (key, value) => {
      updates.push({ key, value });
    },
    vscodeRemoteWindow: () => false,
  };
  const controller = new SettingsPanelController(host, SETTINGS_ROWS, CURRENT_SETTINGS_STAGE, rows);
  return { controller, updates };
}

const value = (v: unknown): SettingsWriteRequest => ({ kind: "value", value: v });
const reset: SettingsWriteRequest = { kind: "reset" };

async function viewsOf(surface: SettingsSurface, rows = manifestRows) {
  const snapshot = await rig(rows).controller.snapshot(surface);
  return new Map(snapshot!.vscodeRows.map((row) => [row.key, row]));
}

describe.each([
  {
    key: "pi.permissionGate.enabled",
    listedAs: "the window-scoped toggles",
    written: true,
    invalid: "yes",
  },
  {
    key: "pi.shellGuard.nonGitBash",
    listedAs: "the machine-scoped guards",
    written: "warn",
    invalid: "bogus",
  },
])("$key, one of $listedAs", ({ key, written, invalid }) => {
  it("is refused to a page as a read-only row for a write, and nothing is stored", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(key, value(written), { surface: "page" });
    expect(outcome).toMatchObject({ ok: false, key, reason: "readonly", vscodeKey: key });
    expect(!outcome.ok && outcome.message).toContain(key);
    expect(updates).toEqual([]);
  });

  it("is refused to a page as a read-only row for a reset, and nothing is stored", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(key, reset, { surface: "page" });
    expect(outcome).toMatchObject({ ok: false, key, reason: "readonly", vscodeKey: key });
    expect(updates).toEqual([]);
  });

  it("is refused to a page as read-only before its value is looked at", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(key, value(invalid), { surface: "page" });
    expect(!outcome.ok && outcome.reason).toBe("readonly");
    expect(updates).toEqual([]);
  });

  it("is refused to a write and a reset that name no surface, which count as a page's", async () => {
    const { controller, updates } = rig();
    const stored = await controller.write(key, value(written));
    const cleared = await controller.write(key, reset, {});
    expect(!stored.ok && stored.reason).toBe("readonly");
    expect(!cleared.ok && cleared.reason).toBe("readonly");
    expect(updates).toEqual([]);
  });

  it("is stored for a write sent from a face of VS Code in a local window, under its full key", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(key, value(written), { surface: "vscode" });
    expect(outcome).toMatchObject({ ok: true, key });
    expect(updates).toEqual([{ key, value: written }]);
  });

  it("is cleared for a reset sent from a face of VS Code in a local window, under its full key", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(key, reset, { surface: "vscode" });
    expect(outcome).toMatchObject({ ok: true, key });
    expect(updates).toEqual([{ key, value: undefined }]);
  });

  it("is shown to a page as a row it cannot edit, with no button, and in a local window to a face as one it edits", async () => {
    const page = (await viewsOf("page")).get(key)!;
    const face = (await viewsOf("vscode")).get(key)!;
    expect([page.editable, page.readOnlyReason, page.openInVscode]).toEqual([
      false,
      "page-guard",
      false,
    ]);
    expect([face.editable, face.readOnlyReason, face.openInVscode]).toEqual([true, null, false]);
  });
});

describe("each of the fourteen guard settings that are rows of their own, whatever its type", () => {
  const rows = buildVscodeRows({
    contributes: {
      configuration: [
        {
          properties: {
            ...Object.fromEntries(
              GUARD_KEYS.map((key) => [key, { type: "boolean", default: false }]),
            ),
            "pi.hideThinkingBlock": { type: "boolean", default: false },
          },
        },
      ],
    },
  });

  it("is a row of the manifest the test builds, so only the page rule can refuse it", () => {
    expect(rows.map((row) => row.key)).toEqual([...GUARD_KEYS, "pi.hideThinkingBlock"]);
    expect(rows.every((row) => row.readOnlyReason === null)).toBe(true);
  });

  it.each(GUARD_KEYS)("refuses %s to a page for a write and for a reset", async (key) => {
    const { controller, updates } = rig(rows);
    const written = await controller.write(key, value(true), { surface: "page" });
    const cleared = await controller.write(key, reset, { surface: "page" });
    expect(written).toMatchObject({ ok: false, key, reason: "readonly" });
    expect(cleared).toMatchObject({ ok: false, key, reason: "readonly" });
    expect(updates).toEqual([]);
  });

  it.each(GUARD_KEYS)(
    "stores %s for a face of VS Code for a write and for a reset",
    async (key) => {
      const { controller, updates } = rig(rows);
      const written = await controller.write(key, value(true), { surface: "vscode" });
      const cleared = await controller.write(key, reset, { surface: "vscode" });
      expect(written.ok && cleared.ok).toBe(true);
      expect(updates).toEqual([
        { key, value: true },
        { key, value: undefined },
      ]);
    },
  );

  it("leaves a page the row that is no guard setting", async () => {
    const { controller, updates } = rig(rows);
    const outcome = await controller.write("pi.hideThinkingBlock", value(true), {
      surface: "page",
    });
    expect(outcome.ok).toBe(true);
    expect(updates).toEqual([{ key: "pi.hideThinkingBlock", value: true }]);
  });

  it("shows a page every guard row as not editable and a face every row as editable", async () => {
    const page = await viewsOf("page", rows);
    const face = await viewsOf("vscode", rows);
    expect(
      GUARD_KEYS.map((key) => [key, page.get(key)!.editable, page.get(key)!.readOnlyReason]),
    ).toEqual(GUARD_KEYS.map((key) => [key, false, "page-guard"]));
    expect(page.get("pi.hideThinkingBlock")!.editable).toBe(true);
    expect([...face.values()].every((view) => view.editable && view.readOnlyReason === null)).toBe(
      true,
    );
  });
});

describe("the setting a page may change though it loosens isolation", () => {
  const KEY = "pi.claudeAgentSdk.strictMcpConfig";

  it("lets a page write it", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(KEY, value(false), { surface: "page" });
    expect(outcome).toMatchObject({ ok: true, key: KEY });
    expect(updates).toEqual([{ key: KEY, value: false }]);
  });

  it("lets a page reset it", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(KEY, reset, { surface: "page" });
    expect(outcome).toMatchObject({ ok: true, key: KEY });
    expect(updates).toEqual([{ key: KEY, value: undefined }]);
  });

  it("shows a page the row as editable", async () => {
    const page = await viewsOf("page");
    expect([page.get(KEY)!.editable, page.get(KEY)!.readOnlyReason]).toEqual([true, null]);
  });

  it.each<[string, unknown]>([
    ["pi.childSession.mcp.declaredChildren", "include"],
    ["pi.gitCheckpoint.enabled", true],
    ["pi.shellPath", "/bin/sh"],
  ])("does not treat %s, which only resembles a guard setting, as one", async (key, written) => {
    const { controller, updates } = rig();
    const outcome = await controller.write(key, value(written), { surface: "page" });
    expect(outcome).toMatchObject({ ok: true, key });
    expect(updates).toEqual([{ key, value: written }]);
  });
});

describe("the review model keys, which are guard settings and the keys of a model pair", () => {
  const PAIR = "modelPair:shellReview";
  const set = { kind: "model-pair", verb: "clear" } as const;

  it("lists both among the guard settings a page may not change", () => {
    for (const key of REVIEW_PAIR_GUARD_KEYS) {
      expect(GUARD_SETTING_KEYS, key).toContain(key);
    }
  });

  it.each<[string, unknown]>([
    ["pi.workspaceSandbox.shellReviewProvider", "anthropic"],
    ["pi.workspaceSandbox.shellReviewModel", "a-model"],
  ])(
    "refuses %s to a plain write as one key of a model pair, and nothing is stored",
    async (key, written) => {
      const { controller, updates } = rig();
      const outcome = await controller.write(key, value(written), { surface: "page" });
      expect(outcome).toMatchObject({ ok: false, key, reason: "invalid" });
      expect(updates).toEqual([]);
    },
  );

  it("refuses the pair to a page as a guard setting, and nothing is stored", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(PAIR, set, { surface: "page" });
    expect(outcome).toMatchObject({ ok: false, key: PAIR, reason: "readonly" });
    expect(!outcome.ok && outcome.message).toContain("guard setting");
    expect(updates).toEqual([]);
  });

  it("shows a page the pair as a row it cannot edit, and a face in a local window as one it edits", async () => {
    const page = (await rig().controller.snapshot("page"))!.modelPairs.find(
      (view) => view.id === "shellReview",
    )!;
    const face = (await rig().controller.snapshot("vscode"))!.modelPairs.find(
      (view) => view.id === "shellReview",
    )!;
    expect([page.editable, page.readOnlyReason]).toEqual([false, "page-guard"]);
    expect([face.editable, face.readOnlyReason]).toEqual([true, null]);
  });

  it("stores the pair for a face of VS Code in a local window", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write(PAIR, set, { surface: "vscode" });
    expect(outcome.ok).toBe(true);
    expect(updates.map((update) => update.key).sort()).toEqual([...REVIEW_PAIR_GUARD_KEYS].sort());
  });
});

describe("what a page and a face of VS Code in a local window edit among the rows of the manifest", () => {
  const elevenGuards = GUARD_KEYS.filter((key) => !ROW_READ_ONLY_KEYS.includes(key));

  async function editableKeys(surface: SettingsSurface) {
    return [...(await viewsOf(surface)).values()].filter((view) => view.editable).map((v) => v.key);
  }

  it("has 93 rows, 13 of them shown by a model pair, so that a face edits 64 of the other 80 and a page edits 45", async () => {
    expect(manifestRows).toHaveLength(93);
    expect(await editableKeys("vscode")).toHaveLength(64);
    expect(await editableKeys("page")).toHaveLength(45);
  });

  it("takes from the page the eleven guard settings that no row reason already holds back and the eight Browser Access settings a face edits, and no other", async () => {
    expect(elevenGuards).toHaveLength(11);
    const face = await editableKeys("vscode");
    const page = await editableKeys("page");
    expect(face.filter((key) => !page.includes(key))).toEqual(
      manifestRows
        .map((row) => row.key)
        .filter((key) => elevenGuards.includes(key) || BROWSER_ACCESS_FACE_KEYS.includes(key)),
    );
    expect(page.filter((key) => !face.includes(key))).toEqual([]);
  });

  it.each(SURFACES)(
    "holds back the sixteen read-only rows on %s with the reason of their own, ahead of the page rule",
    async (surface) => {
      const views = await viewsOf(surface);
      for (const row of manifestRows.filter((r) => ROW_READ_ONLY_KEYS.includes(r.key))) {
        expect(views.get(row.key)!.readOnlyReason, `${row.key} on ${surface}`).toBe(
          row.readOnlyReason,
        );
      }
      expect(views.get("pi.workspaceSandbox.allowedPaths")!.readOnlyReason).toBe(
        "unsupported-type",
      );
    },
  );

  it("gives a page the page reason on the eleven guard settings and a face none", async () => {
    const page = await viewsOf("page");
    const face = await viewsOf("vscode");
    for (const key of elevenGuards) {
      expect(page.get(key)!.readOnlyReason, `${key} on a page`).toBe("page-guard");
      expect(face.get(key)!.readOnlyReason, `${key} on a face`).toBeNull();
    }
  });

  it("offers a page no Open setting button on any row, the guard settings included", async () => {
    const page = await viewsOf("page");
    for (const key of GUARD_KEYS) {
      expect(page.get(key)!.openInVscode, key).toBe(false);
    }
  });

  it("lets a face open none of the guard settings it edits, and a page open none of the fourteen", () => {
    const { controller } = rig();
    for (const key of elevenGuards) {
      expect(controller.canOpenVscodeSetting(key, "vscode"), `${key} on a face`).toBe(false);
    }
    for (const key of GUARD_KEYS) {
      expect(controller.canOpenVscodeSetting(key, "page"), `${key} on a page`).toBe(false);
    }
  });
});

describe("the Browser Access settings, which a face of VS Code edits and a page does not", () => {
  const browserAccessKeys = manifestRows
    .map((row) => row.key)
    .filter((key) => key.startsWith("pi.browserAccess."));
  const OWN_REASON: Record<string, string> = {
    "pi.browserAccess.power.origins": "unsupported-type",
    "pi.browserAccess.restricted.origins": "unsupported-type",
    "pi.browserAccess.restricted.writablePaths": "unsupported-type",
    "pi.browserAccess.restricted.auditDir": "workspace-only",
    "pi.browserAccess.restricted.shareVsCodeHistory": "workspace-only",
  };

  function fitting(key: string): unknown {
    const row = manifestRows.find((r) => r.key === key)!;
    if (row.kind === "boolean") return true;
    if (row.kind === "number") return 120;
    return "9001-9003";
  }

  it("names the Browser Access rows of the manifest: eight a face edits and five that are read-only", () => {
    expect(browserAccessKeys).toHaveLength(13);
    expect(browserAccessKeys.filter((key) => key in OWN_REASON)).toHaveLength(5);
    expect(browserAccessKeys.filter((key) => !(key in OWN_REASON)).sort()).toEqual(
      [...BROWSER_ACCESS_FACE_KEYS].sort(),
    );
  });

  it("keeps the workspace-only keys in step with the constants the extension reads them by", () => {
    expect([...WORKSPACE_ONLY_KEYS].sort()).toEqual(
      [AUDIT_DIR_SETTING, SHARE_VSCODE_HISTORY_SETTING].sort(),
    );
  });

  it.each(BROWSER_ACCESS_FACE_KEYS)(
    "refuses %s to a page for a write and for a reset, and nothing is stored",
    async (key) => {
      const { controller, updates } = rig();
      const written = await controller.write(key, value(fitting(key)), { surface: "page" });
      const cleared = await controller.write(key, reset, { surface: "page" });
      expect(written).toMatchObject({ ok: false, key, reason: "readonly", vscodeKey: key });
      expect(cleared).toMatchObject({ ok: false, key, reason: "readonly", vscodeKey: key });
      expect(!written.ok && written.message).toContain("Browser Access setting");
      expect(updates).toEqual([]);
    },
  );

  it.each(BROWSER_ACCESS_FACE_KEYS)(
    "stores %s for a face of VS Code for a write and for a reset, under its full key",
    async (key) => {
      const { controller, updates } = rig();
      const written = await controller.write(key, value(fitting(key)), { surface: "vscode" });
      const cleared = await controller.write(key, reset, { surface: "vscode" });
      expect(written.ok && cleared.ok).toBe(true);
      expect(updates).toEqual([
        { key, value: fitting(key) },
        { key, value: undefined },
      ]);
    },
  );

  it("refuses a write that names no surface, which counts as a page's", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write("pi.browserAccess.power.enabled", value(true));
    expect(!outcome.ok && outcome.reason).toBe("readonly");
    expect(updates).toEqual([]);
  });

  it("shows a page the eight rows as not editable with the Browser Access reason and no button, and a face as editable", async () => {
    const page = await viewsOf("page");
    const face = await viewsOf("vscode");
    for (const key of BROWSER_ACCESS_FACE_KEYS) {
      expect(
        [page.get(key)!.editable, page.get(key)!.readOnlyReason, page.get(key)!.openInVscode],
        `${key} on a page`,
      ).toEqual([false, "page-browser-access", false]);
      expect(
        [face.get(key)!.editable, face.get(key)!.readOnlyReason, face.get(key)!.openInVscode],
        `${key} on a face`,
      ).toEqual([true, null, false]);
    }
  });

  it.each(SURFACES)(
    "holds back the five read-only rows on %s with the reason of their own, ahead of the page rule",
    async (surface) => {
      const views = await viewsOf(surface);
      for (const [key, reason] of Object.entries(OWN_REASON)) {
        expect(views.get(key)!.readOnlyReason, `${key} on ${surface}`).toBe(reason);
        expect(views.get(key)!.editable).toBe(false);
      }
    },
  );

  it("lets a face open the five read-only rows in the VS Code settings, and a page open none", async () => {
    const { controller } = rig();
    for (const key of Object.keys(OWN_REASON)) {
      expect(controller.canOpenVscodeSetting(key, "vscode"), `${key} on a face`).toBe(true);
    }
    for (const key of browserAccessKeys) {
      expect(controller.canOpenVscodeSetting(key, "page"), `${key} on a page`).toBe(false);
    }
  });

  it("lets a page write a setting that is no Browser Access setting, so a refusal is told from a failed write", async () => {
    const { controller, updates } = rig();
    const outcome = await controller.write("pi.gitCheckpoint.enabled", value(true), {
      surface: "page",
    });
    expect(outcome).toMatchObject({ ok: true, key: "pi.gitCheckpoint.enabled" });
    expect(updates).toEqual([{ key: "pi.gitCheckpoint.enabled", value: true }]);
  });
});
