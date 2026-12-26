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
import { buildVscodeRows, type VscodeRow } from "./vscode-rows.ts";

const manifestRows = buildVscodeRows(
  JSON.parse(
    fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"),
      "utf-8",
    ),
  ),
);

const CHILD_SESSION_PAIR_KEYS = [
  "pi.childSession.model.basicProvider",
  "pi.childSession.model.basicModel",
  "pi.childSession.model.basicThinking",
  "pi.childSession.model.proProvider",
  "pi.childSession.model.proModel",
  "pi.childSession.model.proThinking",
  "pi.childSession.model.ultraProvider",
  "pi.childSession.model.ultraModel",
  "pi.childSession.model.ultraThinking",
];

const REVIEW_PAIR_KEYS = [
  "pi.workspaceSandbox.shellReviewProvider",
  "pi.workspaceSandbox.shellReviewModel",
];

const REMOTE_HELD_KEYS = [
  "pi.childSession.stopGraceSeconds",
  "pi.childSession.timeoutSeconds",
  "pi.childSession.mcp.declaredChildren",
  "pi.shellGuard.nonGitBash",
  "pi.projectTrust.requireExplicitTrust",
  "pi.claudeAgentSdk.strictMcpConfig",
  "pi.claudeAgentSdk.entrypoint",
  "pi.claudeAgentSdk.webTools",
  "pi.claudeAgentSdk.autoDownload",
  "pi.claudeAgentSdk.path",
  "pi.claudeAgentSdk.registry",
  "pi.workspaceSandbox.shellReviewDeciderThreshold",
  "pi.workspaceSandbox.shellReviewDeciderTimeoutSeconds",
  "pi.browserAccess.power.enabled",
  "pi.oauth.callbackHost",
];

const ALL_REMOTE_HELD_KEYS = [...REMOTE_HELD_KEYS, ...CHILD_SESSION_PAIR_KEYS, ...REVIEW_PAIR_KEYS];

const MACHINE_ROWS_WITH_OWN_REASON: Record<string, string> = {
  "pi.subagent.explicitModels": "unsupported-type",
  "pi.workspaceSandbox.allowedPaths": "unsupported-type",
  "pi.claudeAgentSdk.settingSources": "unsupported-type",
  "pi.decisionModels.servers": "unsupported-type",
  "pi.decisionModels.roles": "unsupported-type",
  "pi.experimental.modelsDevImport": "experimental",
  "pi.experimental.modelsDevImportExclude": "experimental",
};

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
  "pi.oauth.callbackHost",
];

const NOT_MACHINE_EDITABLE = [
  "pi.subagent.enabled",
  "pi.tabNameMaxLength",
  "pi.userDefinedTools.enabled",
  "pi.shellPath",
];

const PAIR_KEYS_REFUSED_ALONE = [...CHILD_SESSION_PAIR_KEYS, ...REVIEW_PAIR_KEYS];

type WindowKind = "local" | "remote" | "unsaid";

function rig(window: WindowKind, rows: readonly VscodeRow[] = manifestRows) {
  const updates: { key: string; value: unknown }[] = [];
  const host: SettingsPanelHost = {
    writeTarget: () => SettingsManager.inMemory(),
    liveSessions: () => [],
    agentDir: () => "unused",
    vscodeUpdate: async (key, value) => {
      updates.push({ key, value });
    },
    ...(window === "unsaid" ? {} : { vscodeRemoteWindow: () => window === "remote" }),
  };
  const controller = new SettingsPanelController(host, SETTINGS_ROWS, CURRENT_SETTINGS_STAGE, rows);
  return { controller, updates };
}

const value = (v: unknown): SettingsWriteRequest => ({ kind: "value", value: v });
const reset: SettingsWriteRequest = { kind: "reset" };

function rowOf(key: string): VscodeRow {
  const row = manifestRows.find((candidate) => candidate.key === key);
  if (!row) throw new Error(`${key} is not a row of the manifest`);
  return row;
}

function validValue(row: VscodeRow): unknown {
  switch (row.kind) {
    case "boolean":
      return true;
    case "enum":
      return row.options[0];
    case "string":
      return "x";
    case "number":
      return (row.exclusiveMinimum ?? row.minimum ?? 0) + 1;
    case "unsupported":
      throw new Error(`${row.key} has no editor`);
  }
}

async function viewsOf(
  window: WindowKind,
  surface: SettingsSurface,
  rows: readonly VscodeRow[] = manifestRows,
) {
  const snapshot = await rig(window, rows).controller.snapshot(surface);
  return new Map(snapshot!.vscodeRows.map((row) => [row.key, row]));
}

describe("the machine-scoped rows of the manifest", () => {
  it("are the 26 that a remote window holds back and the 7 that already have a reason of their own", () => {
    const machine = manifestRows
      .filter((row) => row.scope === "machine")
      .map((row) => row.key)
      .sort();
    expect(machine).toHaveLength(33);
    expect(machine).toEqual(
      [...ALL_REMOTE_HELD_KEYS, ...Object.keys(MACHINE_ROWS_WITH_OWN_REASON)].sort(),
    );
  });

  it("give the keys these tests name the scope and the lack of a reason of their own that the tests rely on", () => {
    for (const key of ALL_REMOTE_HELD_KEYS) {
      const row = rowOf(key);
      expect([row.scope, row.readOnlyReason], key).toEqual(["machine", null]);
    }
    for (const key of NOT_MACHINE_EDITABLE) {
      const row = rowOf(key);
      expect([row.scope, row.readOnlyReason], key).toEqual([undefined, null]);
    }
  });
});

describe("a face of VS Code in a remote window", () => {
  it.each(REMOTE_HELD_KEYS)(
    "is refused a write of %s as a read-only row, and nothing is stored",
    async (key) => {
      const { controller, updates } = rig("remote");
      const outcome = await controller.write(key, value(validValue(rowOf(key))), {
        surface: "vscode",
      });
      expect(outcome).toMatchObject({ ok: false, key, reason: "readonly", vscodeKey: key });
      expect(!outcome.ok && outcome.message).toContain(key);
      expect(!outcome.ok && outcome.message).toMatch(/remote window/i);
      expect(updates).toEqual([]);
    },
  );

  it.each(REMOTE_HELD_KEYS)(
    "is refused a reset of %s as a read-only row, and nothing is stored",
    async (key) => {
      const { controller, updates } = rig("remote");
      const outcome = await controller.write(key, reset, { surface: "vscode" });
      expect(outcome).toMatchObject({ ok: false, key, reason: "readonly", vscodeKey: key });
      expect(updates).toEqual([]);
    },
  );

  it.each(REMOTE_HELD_KEYS)(
    "is refused %s as read-only before its value is looked at",
    async (key) => {
      const { controller, updates } = rig("remote");
      const outcome = await controller.write(key, value(null), { surface: "vscode" });
      expect(!outcome.ok && outcome.reason).toBe("readonly");
      expect(updates).toEqual([]);
    },
  );

  it.each(NOT_MACHINE_EDITABLE)(
    "still writes and resets %s, which is not machine-scoped",
    async (key) => {
      const { controller, updates } = rig("remote");
      const written = await controller.write(key, value(validValue(rowOf(key))), {
        surface: "vscode",
      });
      const cleared = await controller.write(key, reset, { surface: "vscode" });
      expect(written.ok && cleared.ok).toBe(true);
      expect(updates).toEqual([
        { key, value: validValue(rowOf(key)) },
        { key, value: undefined },
      ]);
    },
  );

  it.each(PAIR_KEYS_REFUSED_ALONE)(
    "is refused a write of %s as a key of a model pair, ahead of the window rule, and nothing is stored",
    async (key) => {
      const { controller, updates } = rig("remote");
      const outcome = await controller.write(key, value(validValue(rowOf(key))), {
        surface: "vscode",
      });
      expect(outcome).toMatchObject({ ok: false, key, reason: "invalid" });
      expect(updates).toEqual([]);
    },
  );

  it.each(PAIR_KEYS_REFUSED_ALONE)(
    "is refused a reset of %s as a key of a model pair, ahead of the window rule, and nothing is stored",
    async (key) => {
      const { controller, updates } = rig("remote");
      const outcome = await controller.write(key, reset, { surface: "vscode" });
      expect(outcome).toMatchObject({ ok: false, key, reason: "invalid" });
      expect(updates).toEqual([]);
    },
  );

  it.each(PAIR_KEYS_REFUSED_ALONE)(
    "is refused %s as a key of a model pair before its value is looked at",
    async (key) => {
      const { controller, updates } = rig("remote");
      const outcome = await controller.write(key, value(null), { surface: "vscode" });
      expect(!outcome.ok && outcome.reason).toBe("invalid");
      expect(updates).toEqual([]);
    },
  );

  it("is refused the machine-scoped rows that already have a reason of their own, with that reason", async () => {
    const { controller, updates } = rig("remote");
    for (const key of Object.keys(MACHINE_ROWS_WITH_OWN_REASON)) {
      const outcome = await controller.write(key, value(true), { surface: "vscode" });
      expect(outcome, key).toMatchObject({ ok: false, reason: "readonly" });
      expect(!outcome.ok && outcome.message, key).not.toMatch(/remote window/i);
    }
    expect(updates).toEqual([]);
  });
});

describe.each<[string, WindowKind]>([
  ["a host that says its window is a local one", "local"],
  ["a host that cannot say which window it is", "unsaid"],
])("a face of VS Code with %s", (_title, window) => {
  it.each(REMOTE_HELD_KEYS)("writes and resets %s", async (key) => {
    const { controller, updates } = rig(window);
    const written = validValue(rowOf(key));
    const stored = await controller.write(key, value(written), { surface: "vscode" });
    const cleared = await controller.write(key, reset, { surface: "vscode" });
    expect(stored.ok && cleared.ok).toBe(true);
    expect(updates).toEqual([
      { key, value: written },
      { key, value: undefined },
    ]);
  });

  it.each(PAIR_KEYS_REFUSED_ALONE)(
    "refuses a write and a reset of %s as a key of a model pair, and stores nothing",
    async (key) => {
      const { controller, updates } = rig(window);
      const stored = await controller.write(key, value(validValue(rowOf(key))), {
        surface: "vscode",
      });
      const cleared = await controller.write(key, reset, { surface: "vscode" });
      expect(!stored.ok && stored.reason, key).toBe("invalid");
      expect(!cleared.ok && cleared.reason, key).toBe("invalid");
      expect(updates).toEqual([]);
    },
  );
});

describe("what the snapshot tells a face of VS Code about the machine-scoped rows", () => {
  it("holds back the 12 rows in a remote window, with a reason of their own, and leaves the others", async () => {
    const views = await viewsOf("remote", "vscode");
    for (const key of REMOTE_HELD_KEYS) {
      const view = views.get(key)!;
      expect([view.editable, view.readOnlyReason], key).toEqual([false, "remote-machine"]);
    }
    for (const [key, reason] of Object.entries(MACHINE_ROWS_WITH_OWN_REASON)) {
      expect(views.get(key)!.readOnlyReason, key).toBe(reason);
    }
    for (const key of NOT_MACHINE_EDITABLE) {
      expect([views.get(key)!.editable, views.get(key)!.readOnlyReason], key).toEqual([true, null]);
    }
  });

  it("counts 49 editable rows of 80 in a remote window and 64 in a local one", async () => {
    const remote = [...(await viewsOf("remote", "vscode")).values()];
    const local = [...(await viewsOf("local", "vscode")).values()];
    const unsaid = [...(await viewsOf("unsaid", "vscode")).values()];
    expect(remote.filter((view) => view.editable)).toHaveLength(49);
    expect(local.filter((view) => view.editable)).toHaveLength(64);
    expect(unsaid.filter((view) => view.editable)).toHaveLength(64);
    expect(remote).toHaveLength(80);
  });

  it("takes from a face in a remote window the 15 rows and no other", async () => {
    const editable = async (window: WindowKind) =>
      [...(await viewsOf(window, "vscode")).values()].filter((v) => v.editable).map((v) => v.key);
    const local = await editable("local");
    const remote = await editable("remote");
    expect(local.filter((key) => !remote.includes(key))).toEqual(
      manifestRows.map((row) => row.key).filter((key) => REMOTE_HELD_KEYS.includes(key)),
    );
    expect(remote.filter((key) => !local.includes(key))).toEqual([]);
  });

  it("gives the Open setting button to the 12 rows in a remote window, as to every other row it cannot edit", async () => {
    const views = await viewsOf("remote", "vscode");
    for (const key of [...REMOTE_HELD_KEYS, ...Object.keys(MACHINE_ROWS_WITH_OWN_REASON)]) {
      expect(views.get(key)!.openInVscode, key).toBe(true);
    }
    for (const key of NOT_MACHINE_EDITABLE) {
      expect(views.get(key)!.openInVscode, key).toBe(false);
    }
  });

  it("gives the 12 rows no button in a local window, where the face edits them", async () => {
    for (const window of ["local", "unsaid"] as const) {
      const views = await viewsOf(window, "vscode");
      for (const key of REMOTE_HELD_KEYS) {
        expect([views.get(key)!.editable, views.get(key)!.openInVscode], key).toEqual([
          true,
          false,
        ]);
        expect(views.get(key)!.readOnlyReason, key).toBeNull();
      }
    }
  });
});

describe("opening a machine-scoped setting in the VS Code settings", () => {
  it.each(ALL_REMOTE_HELD_KEYS)(
    "is allowed for a face of VS Code in a remote window, for %s",
    (key) => {
      expect(rig("remote").controller.canOpenVscodeSetting(key, "vscode")).toBe(true);
    },
  );

  it.each(ALL_REMOTE_HELD_KEYS)(
    "is not allowed for a face of VS Code in a local window, for %s",
    (key) => {
      expect(rig("local").controller.canOpenVscodeSetting(key, "vscode")).toBe(false);
      expect(rig("unsaid").controller.canOpenVscodeSetting(key, "vscode")).toBe(false);
    },
  );

  it.each(ALL_REMOTE_HELD_KEYS)("is not allowed for a page, in any window, for %s", (key) => {
    for (const window of ["local", "remote", "unsaid"] as const) {
      expect(rig(window).controller.canOpenVscodeSetting(key, "page"), window).toBe(false);
    }
  });

  it("stays allowed in a remote window for the read-only rows that held a reason already", () => {
    const { controller } = rig("remote");
    for (const key of Object.keys(MACHINE_ROWS_WITH_OWN_REASON)) {
      expect(controller.canOpenVscodeSetting(key, "vscode"), key).toBe(true);
    }
  });

  it("is still refused for a row a face edits in a remote window", () => {
    const { controller } = rig("remote");
    for (const key of NOT_MACHINE_EDITABLE) {
      expect(controller.canOpenVscodeSetting(key, "vscode"), key).toBe(false);
    }
  });
});

describe("a page in a remote window, where no page is served but the window rule still holds", () => {
  const BOTH = [
    "pi.shellGuard.nonGitBash",
    "pi.projectTrust.requireExplicitTrust",
    "pi.workspaceSandbox.shellReviewDeciderThreshold",
    "pi.oauth.callbackHost",
  ];

  it("is held back from the 15 rows, as a face is, from the eleven guard settings and from the Browser Access settings", async () => {
    const views = await viewsOf("remote", "page");
    const held = new Set([...REMOTE_HELD_KEYS, ...PAGE_GUARD_KEYS]);
    expect(held.size).toBe(22);
    for (const view of views.values()) {
      const own =
        view.key in MACHINE_ROWS_WITH_OWN_REASON || rowOf(view.key).readOnlyReason !== null;
      const browserAccess = view.key.startsWith("pi.browserAccess.");
      expect(view.editable, view.key).toBe(!own && !browserAccess && !held.has(view.key));
    }
    expect([...views.values()].filter((view) => view.editable)).toHaveLength(35);
  });

  it("is told the window reason ahead of the page reason on the four rows that are both", async () => {
    const views = await viewsOf("remote", "page");
    for (const key of BOTH) {
      expect(views.get(key)!.readOnlyReason, key).toBe("remote-machine");
    }
  });

  it("is told the page reason on the guard settings that are not machine-scoped", async () => {
    const views = await viewsOf("remote", "page");
    for (const key of PAGE_GUARD_KEYS.filter((k) => !BOTH.includes(k))) {
      expect(views.get(key)!.readOnlyReason, key).toBe("page-guard");
    }
  });

  it("is told the window reason on the machine-scoped rows that are no guard settings", async () => {
    const views = await viewsOf("remote", "page");
    for (const key of REMOTE_HELD_KEYS.filter((k) => !BOTH.includes(k))) {
      expect(views.get(key)!.readOnlyReason, key).toBe("remote-machine");
    }
  });

  it("is told the page reason on those four rows in a local window", async () => {
    const views = await viewsOf("local", "page");
    for (const key of BOTH) {
      expect(views.get(key)!.readOnlyReason, key).toBe("page-guard");
    }
  });

  it("is refused a write and a reset of the machine-scoped rows", async () => {
    const { controller, updates } = rig("remote");
    for (const key of REMOTE_HELD_KEYS) {
      const written = await controller.write(key, value(validValue(rowOf(key))), {
        surface: "page",
      });
      const cleared = await controller.write(key, reset, { surface: "page" });
      expect(!written.ok && written.reason, key).toBe("readonly");
      expect(!cleared.ok && cleared.reason, key).toBe("readonly");
    }
    expect(updates).toEqual([]);
  });

  it("is refused a write and a reset of the keys of a model pair as invalid, not as read-only", async () => {
    const { controller, updates } = rig("remote");
    for (const key of PAIR_KEYS_REFUSED_ALONE) {
      const written = await controller.write(key, value(validValue(rowOf(key))), {
        surface: "page",
      });
      const cleared = await controller.write(key, reset, { surface: "page" });
      expect(!written.ok && written.reason, key).toBe("invalid");
      expect(!cleared.ok && cleared.reason, key).toBe("invalid");
    }
    expect(updates).toEqual([]);
  });

  it("is refused a write that names no surface to the machine-scoped rows, as in a local window", async () => {
    const { controller, updates } = rig("remote");
    const outcome = await controller.write("pi.claudeAgentSdk.strictMcpConfig", value(false));
    expect(!outcome.ok && outcome.reason).toBe("readonly");
    expect(updates).toEqual([]);
  });
});

describe("an application-scoped row in a remote window", () => {
  const APPLICATION_KEY = "pi.browserChat.allowRemoteImages";
  const readOnlyApplicationKeys = manifestRows
    .filter((row) => row.scope === "application" && row.readOnlyReason !== null)
    .map((row) => row.key);

  it("is declared application-scoped, editable by its type, and no guard setting", () => {
    const row = rowOf(APPLICATION_KEY);
    expect([row.scope, row.readOnlyReason]).toEqual(["application", null]);
    expect(PAGE_GUARD_KEYS).not.toContain(APPLICATION_KEY);
    expect(readOnlyApplicationKeys).toHaveLength(3);
  });

  it("is written and reset by a face of VS Code, which the window rule holds back for machine-scoped rows only", async () => {
    const { controller, updates } = rig("remote");
    const written = await controller.write(APPLICATION_KEY, value(false), { surface: "vscode" });
    const cleared = await controller.write(APPLICATION_KEY, reset, { surface: "vscode" });
    expect(written.ok && cleared.ok).toBe(true);
    expect(updates).toEqual([
      { key: APPLICATION_KEY, value: false },
      { key: APPLICATION_KEY, value: undefined },
    ]);
  });

  it("is editable on a face and on a page, with no Open setting button and no way to open it", async () => {
    const { controller } = rig("remote");
    for (const surface of ["vscode", "page"] as const) {
      const view = (await viewsOf("remote", surface)).get(APPLICATION_KEY)!;
      expect([view.editable, view.readOnlyReason, view.openInVscode], surface).toEqual([
        true,
        null,
        false,
      ]);
      expect(controller.canOpenVscodeSetting(APPLICATION_KEY, surface), surface).toBe(false);
    }
  });

  it("keeps the own reason on the read-only application-scoped rows, with no word of the remote window", async () => {
    const views = await viewsOf("remote", "vscode");
    const { controller, updates } = rig("remote");
    for (const key of readOnlyApplicationKeys) {
      expect(views.get(key)!.readOnlyReason, key).toBe(rowOf(key).readOnlyReason);
      const outcome = await controller.write(key, value(true), { surface: "vscode" });
      expect(outcome, key).toMatchObject({ ok: false, reason: "readonly" });
      expect(!outcome.ok && outcome.message, key).not.toMatch(/remote window/i);
    }
    expect(updates).toEqual([]);
  });
});

describe("what makes a row machine-scoped for a remote window", () => {
  const synthetic = buildVscodeRows({
    contributes: {
      configuration: [
        {
          properties: {
            "pi.a.machineBoolean": { type: "boolean", default: false, scope: "machine" },
            "pi.a.machineEnum": {
              type: "string",
              enum: ["x", "y"],
              default: "x",
              scope: "machine",
            },
            "pi.a.machineNumber": { type: "number", minimum: 1, default: 3, scope: "machine" },
            "pi.a.machineString": { type: "string", default: "", scope: "machine" },
            "pi.a.plainBoolean": { type: "boolean", default: false },
            "pi.a.windowBoolean": { type: "boolean", default: false, scope: "window" },
            "pi.a.resourceString": { type: "string", default: "", scope: "resource" },
          },
        },
      ],
    },
  });
  const machineKeys = [
    "pi.a.machineBoolean",
    "pi.a.machineEnum",
    "pi.a.machineNumber",
    "pi.a.machineString",
  ];

  it("is its manifest scope, whatever its key", async () => {
    expect(synthetic).toHaveLength(7);
    const remote = await viewsOf("remote", "vscode", synthetic);
    for (const key of machineKeys) {
      expect([remote.get(key)!.editable, remote.get(key)!.readOnlyReason], key).toEqual([
        false,
        "remote-machine",
      ]);
    }
    for (const key of ["pi.a.plainBoolean", "pi.a.windowBoolean", "pi.a.resourceString"]) {
      expect([remote.get(key)!.editable, remote.get(key)!.readOnlyReason], key).toEqual([
        true,
        null,
      ]);
    }
  });

  it("holds back a write of such a row in a remote window and takes it in a local one", async () => {
    const remote = rig("remote", synthetic);
    const local = rig("local", synthetic);
    const values: [string, unknown][] = [
      ["pi.a.machineBoolean", true],
      ["pi.a.machineEnum", "y"],
      ["pi.a.machineNumber", 2],
      ["pi.a.machineString", "text"],
    ];
    for (const [key, written] of values) {
      const refused = await remote.controller.write(key, value(written), { surface: "vscode" });
      const stored = await local.controller.write(key, value(written), { surface: "vscode" });
      expect(!refused.ok && refused.reason, key).toBe("readonly");
      expect(stored.ok, key).toBe(true);
    }
    expect(remote.updates).toEqual([]);
    expect(local.updates.map((u) => u.key)).toEqual(machineKeys);
  });

  it("leaves a row with no scope, or a scope other than machine, editable in a remote window", async () => {
    const { controller, updates } = rig("remote", synthetic);
    const written: [string, unknown][] = [
      ["pi.a.plainBoolean", true],
      ["pi.a.windowBoolean", true],
      ["pi.a.resourceString", "text"],
    ];
    for (const [key, next] of written) {
      const outcome = await controller.write(key, value(next), { surface: "vscode" });
      expect(outcome.ok, key).toBe(true);
    }
    expect(updates).toEqual(written.map(([key, next]) => ({ key, value: next })));
  });
});
