import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  SettingsPanelController,
  type SettingsPanelHost,
  type SettingsSurface,
} from "./controller.ts";
import { MODEL_PAIRS, modelPairSettingKeys } from "./model-pairs.ts";
import { CURRENT_SETTINGS_STAGE, SETTINGS_ROWS } from "./rows.ts";
import { buildVscodeRows } from "./vscode-rows.ts";

const manifest = JSON.parse(
  fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
    "utf-8",
  ),
);
const vscodeRows = buildVscodeRows(manifest);

const READ_ONLY_KEYS = [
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
  "pi.browserAccess.restricted.auditDir",
  "pi.browserAccess.restricted.origins",
  "pi.browserAccess.restricted.shareVsCodeHistory",
  "pi.browserAccess.restricted.writablePaths",
];
const EDITABLE_KEYS = vscodeRows
  .filter((row) => !READ_ONLY_KEYS.includes(row.key))
  .map((row) => row.key);

const BROWSER_ACCESS_KEYS = EDITABLE_KEYS.filter((key) => key.startsWith("pi.browserAccess."));

const PAGE_GUARD_KEYS = [
  "pi.workspaceSandbox.enabled",
  "pi.workspaceSandbox.shellReview",
  "pi.permissionGate.enabled",
  "pi.protectedPaths.enabled",
  "pi.mcp.enabled",
  "pi.mcp.enableInChildSessions",
  "pi.codemode.enabled",
  "pi.projectTrust.requireExplicitTrust",
  "pi.shellGuard.nonGitBash",
  "pi.workspaceSandbox.shellReviewDeciderThreshold",
  "pi.workspaceSandbox.shellReviewProvider",
  "pi.workspaceSandbox.shellReviewModel",
  "pi.oauth.callbackHost",
];

const MACHINE_KEYS = vscodeRows
  .filter((row) => row.scope === "machine" && row.readOnlyReason === null)
  .map((row) => row.key);

const SURFACES: SettingsSurface[] = ["vscode", "page"];

type WindowKind = "local" | "remote";

const NOT_EDITABLE: Record<WindowKind, Record<SettingsSurface, string[]>> = {
  local: {
    vscode: READ_ONLY_KEYS,
    page: [...READ_ONLY_KEYS, ...PAGE_GUARD_KEYS, ...BROWSER_ACCESS_KEYS],
  },
  remote: {
    vscode: [...READ_ONLY_KEYS, ...MACHINE_KEYS],
    page: [
      ...READ_ONLY_KEYS,
      ...new Set([...MACHINE_KEYS, ...PAGE_GUARD_KEYS, ...BROWSER_ACCESS_KEYS]),
    ],
  },
};
const EDITABLE: Record<WindowKind, Record<SettingsSurface, string[]>> = {
  local: {
    vscode: EDITABLE_KEYS,
    page: EDITABLE_KEYS.filter(
      (key) => !PAGE_GUARD_KEYS.includes(key) && !BROWSER_ACCESS_KEYS.includes(key),
    ),
  },
  remote: {
    vscode: EDITABLE_KEYS.filter((key) => !MACHINE_KEYS.includes(key)),
    page: EDITABLE_KEYS.filter(
      (key) =>
        !MACHINE_KEYS.includes(key) &&
        !PAGE_GUARD_KEYS.includes(key) &&
        !BROWSER_ACCESS_KEYS.includes(key),
    ),
  },
};

const PAIRED_KEYS = new Set(
  MODEL_PAIRS.filter((pair) => pair.store === "vscode").flatMap(modelPairSettingKeys),
);
const inSnapshot = (key: string) => !PAIRED_KEYS.has(key);
const SNAPSHOT_ROWS = vscodeRows.filter((row) => inSnapshot(row.key));

function withoutPairedKeys(table: Record<WindowKind, Record<SettingsSurface, string[]>>) {
  return {
    local: {
      vscode: table.local.vscode.filter(inSnapshot),
      page: table.local.page.filter(inSnapshot),
    },
    remote: {
      vscode: table.remote.vscode.filter(inSnapshot),
      page: table.remote.page.filter(inSnapshot),
    },
  };
}
const SNAPSHOT_NOT_EDITABLE = withoutPairedKeys(NOT_EDITABLE);
const SNAPSHOT_EDITABLE = withoutPairedKeys(EDITABLE);

const CASES: [WindowKind, SettingsSurface, number, number][] = [
  ["local", "vscode", 16, 64],
  ["local", "page", 35, 45],
  ["remote", "vscode", 31, 49],
  ["remote", "page", 45, 35],
];

function rig(window: WindowKind = "local") {
  const updates: { key: string; value: unknown }[] = [];
  const host: SettingsPanelHost = {
    writeTarget: () => SettingsManager.inMemory(),
    liveSessions: () => [],
    agentDir: () => "unused",
    vscodeUpdate: async (key, value) => {
      updates.push({ key, value });
    },
    vscodeRemoteWindow: () => window === "remote",
  };
  const controller = new SettingsPanelController(
    host,
    SETTINGS_ROWS,
    CURRENT_SETTINGS_STAGE,
    vscodeRows,
  );
  return { controller, updates };
}

async function viewsOf(surface?: SettingsSurface, window: WindowKind = "local") {
  const snapshot = await rig(window).controller.snapshot(surface);
  return new Map(snapshot!.vscodeRows.map((row) => [row.key, row]));
}

describe("the rows the surface test reads", () => {
  it("are the read-only rows of the manifest, with many editable ones besides", () => {
    const fromManifest = vscodeRows
      .filter((row) => row.readOnlyReason !== null)
      .map((row) => row.key)
      .sort();
    expect([...READ_ONLY_KEYS].sort()).toEqual(fromManifest);
    expect(EDITABLE_KEYS.length).toBeGreaterThan(40);
  });

  it("include thirteen guard rows that are editable by their type, which a page may not edit", () => {
    expect(PAGE_GUARD_KEYS).toHaveLength(13);
    for (const key of PAGE_GUARD_KEYS) {
      expect(EDITABLE_KEYS, key).toContain(key);
    }
  });

  it("include eight Browser Access rows that are editable by their type, which a page may not edit", () => {
    expect(BROWSER_ACCESS_KEYS).toHaveLength(8);
  });

  it("include twenty-six machine-scoped rows that are editable by their type, which a remote window holds back", () => {
    expect(MACHINE_KEYS).toHaveLength(26);
    for (const key of MACHINE_KEYS) {
      expect(EDITABLE_KEYS, key).toContain(key);
    }
  });
});

describe("what the snapshot says a surface may do with a VS Code row", () => {
  it.each(CASES)(
    "marks the rows a %s window's %s surface cannot edit not editable, %i of them",
    async (window, surface, notEditable) => {
      const views = await viewsOf(surface, window);
      expect(SNAPSHOT_NOT_EDITABLE[window][surface]).toHaveLength(notEditable);
      for (const key of SNAPSHOT_NOT_EDITABLE[window][surface]) {
        expect(views.get(key)?.editable, key).toBe(false);
      }
    },
  );

  it.each(CASES)(
    "marks every other row editable on a %s window's %s surface, %i not editable and then %i editable",
    async (window, surface, _notEditable, editable) => {
      const views = await viewsOf(surface, window);
      expect(SNAPSHOT_EDITABLE[window][surface]).toHaveLength(editable);
      for (const key of SNAPSHOT_EDITABLE[window][surface]) {
        expect(views.get(key)?.editable, key).toBe(true);
      }
    },
  );

  it("offers the Open setting button on a face of VS Code in a local window for each read-only row, and for no editable row", async () => {
    const views = await viewsOf("vscode");
    for (const key of READ_ONLY_KEYS) {
      expect(views.get(key)?.openInVscode, key).toBe(true);
    }
    for (const key of SNAPSHOT_EDITABLE.local.vscode) {
      expect(views.get(key)?.openInVscode, key).toBe(false);
    }
  });

  it("offers the Open setting button on a face of VS Code in a remote window for each row it cannot edit, and for no other", async () => {
    const views = await viewsOf("vscode", "remote");
    for (const key of SNAPSHOT_NOT_EDITABLE.remote.vscode) {
      expect(views.get(key)?.openInVscode, key).toBe(true);
    }
    for (const key of SNAPSHOT_EDITABLE.remote.vscode) {
      expect(views.get(key)?.openInVscode, key).toBe(false);
    }
  });

  it.each<WindowKind>(["local", "remote"])(
    "offers the Open setting button on a page for no row, in a %s window",
    async (window) => {
      const views = await viewsOf("page", window);
      expect(views.size).toBe(SNAPSHOT_ROWS.length);
      for (const [key, view] of views) {
        expect(view.openInVscode, key).toBe(false);
      }
    },
  );

  it("treats a snapshot asked for with no surface as a page's", async () => {
    const named = await viewsOf("page");
    const unnamed = await viewsOf();
    expect(
      [...unnamed.values()].map((v) => [v.key, v.editable, v.openInVscode, v.readOnlyReason]),
    ).toEqual(
      [...named.values()].map((v) => [v.key, v.editable, v.openInVscode, v.readOnlyReason]),
    );
    expect([...unnamed.values()].some((v) => v.openInVscode)).toBe(false);
  });

  it.each(CASES)(
    "gives each row the reason a %s window's %s surface cannot edit it, null when it can",
    async (window, surface) => {
      const views = await viewsOf(surface, window);
      for (const row of SNAPSHOT_ROWS) {
        const view = views.get(row.key)!;
        const expected =
          row.readOnlyReason !== null
            ? row.readOnlyReason
            : window === "remote" && row.scope === "machine"
              ? "remote-machine"
              : surface === "page" && PAGE_GUARD_KEYS.includes(row.key)
                ? "page-guard"
                : surface === "page" && BROWSER_ACCESS_KEYS.includes(row.key)
                  ? "page-browser-access"
                  : null;
        expect(view.readOnlyReason, `${row.key} on ${window} ${surface}`).toBe(expected);
        expect(view.editable, row.key).toBe(view.readOnlyReason === null);
      }
    },
  );
});

describe("the snapshot and a write of a VS Code row agree on what a surface may edit", () => {
  it.each(CASES)(
    "refuses a reset as read-only on a %s window's %s surface exactly for the rows the snapshot marks not editable",
    async (window, surface) => {
      const { controller, updates } = rig(window);
      const snapshot = (await controller.snapshot(surface))!;
      let refused = 0;
      let accepted = 0;
      for (const view of snapshot.vscodeRows) {
        const outcome = await controller.write(view.key, { kind: "reset" }, { surface });
        const readOnly = !outcome.ok && outcome.reason === "readonly";
        expect(readOnly, `${view.key} on ${window} ${surface}`).toBe(!view.editable);
        if (readOnly) refused++;
        else accepted++;
      }
      expect(refused).toBe(SNAPSHOT_NOT_EDITABLE[window][surface].length);
      expect(accepted).toBe(SNAPSHOT_EDITABLE[window][surface].length);
      expect(updates.map((u) => u.key)).toEqual(SNAPSHOT_EDITABLE[window][surface]);
    },
  );
});

describe("whether a face may open a VS Code setting in the VS Code settings", () => {
  it.each(READ_ONLY_KEYS)("lets a face of VS Code open the read-only row %s", (key) => {
    expect(rig().controller.canOpenVscodeSetting(key, "vscode")).toBe(true);
  });

  it.each(READ_ONLY_KEYS)("lets a page open nothing, not the read-only row %s", (key) => {
    expect(rig().controller.canOpenVscodeSetting(key, "page")).toBe(false);
  });

  it.each<WindowKind>(["local", "remote"])(
    "opens no row that a face of VS Code edits, in a %s window",
    (window) => {
      const { controller } = rig(window);
      for (const key of EDITABLE[window].vscode) {
        expect(controller.canOpenVscodeSetting(key, "vscode"), key).toBe(false);
      }
    },
  );

  it("opens the machine-scoped rows to a face of VS Code in a remote window and not in a local one", () => {
    for (const key of MACHINE_KEYS) {
      expect(rig("remote").controller.canOpenVscodeSetting(key, "vscode"), `${key} remote`).toBe(
        true,
      );
      expect(rig("local").controller.canOpenVscodeSetting(key, "vscode"), `${key} local`).toBe(
        false,
      );
    }
  });

  it.each(PAGE_GUARD_KEYS)("lets a page open nothing, not the guard row %s", (key) => {
    expect(rig().controller.canOpenVscodeSetting(key, "page")).toBe(false);
  });

  it("opens no row at all from a page, not one of the 74 that are not read-only by their type", () => {
    const { controller } = rig();
    for (const key of EDITABLE_KEYS) {
      expect(controller.canOpenVscodeSetting(key, "page"), key).toBe(false);
    }
  });

  it.each([
    "pi.notInTheManifest",
    "pi.pi.experimental.modelsDevImport",
    "experimental.modelsDevImport",
    "workbench.colorTheme",
    "transport",
    "pi.",
    "pi",
    "",
  ])("opens nothing for %j, which is no VS Code row of the manifest", (key) => {
    const { controller } = rig();
    for (const surface of SURFACES) {
      expect(controller.canOpenVscodeSetting(key, surface), `${key} ${surface}`).toBe(false);
    }
  });

  it("reads the manifest rows it was given and nothing else", () => {
    const only = new SettingsPanelController(
      { writeTarget: () => undefined, liveSessions: () => [], agentDir: () => "unused" },
      SETTINGS_ROWS,
      CURRENT_SETTINGS_STAGE,
      buildVscodeRows({
        contributes: {
          configuration: [
            { properties: { "pi.experimental.modelsDevImport": { type: "boolean" } } },
          ],
        },
      }),
    );
    expect(only.canOpenVscodeSetting("pi.experimental.modelsDevImport", "vscode")).toBe(true);
    expect(only.canOpenVscodeSetting("pi.experimental.stripAvailableTools", "vscode")).toBe(false);
  });
});
