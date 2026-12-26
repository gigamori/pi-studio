import { describe, expect, it } from "vitest";
import {
  describeWeakenedToggles,
  findWeakenedToggles,
  GUARD_SETTING_KEYS,
  MACHINE_GUARD_KEYS,
  weakenedTogglesSignature,
  WORKSPACE_TOGGLES,
  type ToggleInspection,
} from "./workspace-toggle-notice.ts";

function find(inspections: Record<string, ToggleInspection>) {
  return findWeakenedToggles((key) => inspections[key]);
}

describe("WORKSPACE_TOGGLES", () => {
  it("lists the seven toggles that keep the window scope: four guards and three capabilities", () => {
    expect(WORKSPACE_TOGGLES.map((t) => [t.key, t.kind])).toEqual([
      ["workspaceSandbox.enabled", "guard-off"],
      ["workspaceSandbox.shellReview", "guard-off"],
      ["permissionGate.enabled", "guard-off"],
      ["protectedPaths.enabled", "guard-off"],
      ["mcp.enabled", "capability-on"],
      ["mcp.enableInChildSessions", "capability-on"],
      ["codemode.enabled", "capability-on"],
    ]);
  });

  it("leaves out the nine machine-scoped settings", () => {
    const keys = WORKSPACE_TOGGLES.map((t) => `pi.${t.key}`);
    expect(keys).toContain("pi.permissionGate.enabled");
    expect(MACHINE_GUARD_KEYS).toHaveLength(9);
    for (const machine of MACHINE_GUARD_KEYS) {
      expect(keys).not.toContain(machine);
    }
  });
});

describe("the guard settings a page may not change", () => {
  const MACHINE = [
    "pi.projectTrust.requireExplicitTrust",
    "pi.shellGuard.nonGitBash",
    "pi.workspaceSandbox.allowedPaths",
    "pi.workspaceSandbox.shellReviewDeciderThreshold",
    "pi.decisionModels.servers",
    "pi.decisionModels.roles",
    "pi.workspaceSandbox.shellReviewProvider",
    "pi.workspaceSandbox.shellReviewModel",
    "pi.oauth.callbackHost",
  ];
  const TOGGLES = [
    "pi.workspaceSandbox.enabled",
    "pi.workspaceSandbox.shellReview",
    "pi.permissionGate.enabled",
    "pi.protectedPaths.enabled",
    "pi.mcp.enabled",
    "pi.mcp.enableInChildSessions",
    "pi.codemode.enabled",
  ];

  it("names the nine machine-scoped settings as VS Code and the settings write carry them, with pi. on", () => {
    expect([...MACHINE_GUARD_KEYS]).toEqual(MACHINE);
  });

  it("is the seven window-scoped toggles with pi. put on, then the nine machine-scoped settings", () => {
    expect([...GUARD_SETTING_KEYS]).toEqual([...TOGGLES, ...MACHINE]);
    expect(GUARD_SETTING_KEYS).toHaveLength(16);
  });

  it("holds each key once, in full: every key starts with pi. and none with pi.pi.", () => {
    expect(new Set(GUARD_SETTING_KEYS).size).toBe(16);
    for (const key of GUARD_SETTING_KEYS) {
      expect(key.startsWith("pi."), key).toBe(true);
      expect(key.startsWith("pi.pi."), key).toBe(false);
    }
  });

  it("takes the seven toggles from the list the notice reads, so a toggle added there is a guard setting here", () => {
    expect([...GUARD_SETTING_KEYS].slice(0, WORKSPACE_TOGGLES.length)).toEqual(
      WORKSPACE_TOGGLES.map((t) => `pi.${t.key}`),
    );
  });
});

describe("findWeakenedToggles", () => {
  it("reports a guard the user switched on that the workspace switches off", () => {
    expect(
      find({
        "permissionGate.enabled": { defaultValue: false, globalValue: true, workspaceValue: false },
        "protectedPaths.enabled": { defaultValue: false, globalValue: true, workspaceValue: false },
      }),
    ).toEqual([
      { setting: "pi.permissionGate.enabled", kind: "guard-off" },
      { setting: "pi.protectedPaths.enabled", kind: "guard-off" },
    ]);
  });

  it("reports a capability the user left off that the workspace switches on, with the default or an explicit off", () => {
    expect(
      find({
        "mcp.enabled": { defaultValue: false, workspaceValue: true },
        "codemode.enabled": { defaultValue: false, globalValue: false, workspaceValue: true },
        "mcp.enableInChildSessions": { defaultValue: false, workspaceFolderValue: true },
      }),
    ).toEqual([
      { setting: "pi.mcp.enabled", kind: "capability-on" },
      { setting: "pi.mcp.enableInChildSessions", kind: "capability-on" },
      { setting: "pi.codemode.enabled", kind: "capability-on" },
    ]);
  });

  it("does not report what a repository may legitimately ship: a guard switched on, or a capability left off", () => {
    expect(
      find({
        "workspaceSandbox.enabled": { defaultValue: false, workspaceValue: true },
        "permissionGate.enabled": { defaultValue: false, globalValue: true, workspaceValue: true },
        "mcp.enabled": { defaultValue: false, globalValue: true, workspaceValue: false },
        "codemode.enabled": { defaultValue: false, workspaceValue: false },
      }),
    ).toEqual([]);
  });

  it("does not report a workspace value equal to the user's", () => {
    expect(
      find({
        "workspaceSandbox.enabled": {
          defaultValue: false,
          globalValue: true,
          workspaceValue: true,
        },
        "mcp.enabled": { defaultValue: false, globalValue: true, workspaceValue: true },
      }),
    ).toEqual([]);
  });

  it("does not report a guard the user never switched on: the default is already off", () => {
    expect(
      find({ "protectedPaths.enabled": { defaultValue: false, workspaceValue: false } }),
    ).toEqual([]);
  });

  it("lets the workspace folder value win over the workspace value", () => {
    expect(
      find({
        "permissionGate.enabled": {
          globalValue: true,
          workspaceValue: false,
          workspaceFolderValue: true,
        },
        "workspaceSandbox.shellReview": {
          globalValue: true,
          workspaceValue: true,
          workspaceFolderValue: false,
        },
      }),
    ).toEqual([{ setting: "pi.workspaceSandbox.shellReview", kind: "guard-off" }]);
  });

  it("ignores values that are not booleans and settings VS Code does not know", () => {
    expect(
      find({
        "permissionGate.enabled": { globalValue: true, workspaceValue: "false" },
        "mcp.enabled": { workspaceValue: 1 },
      }),
    ).toEqual([]);
    expect(findWeakenedToggles(() => undefined)).toEqual([]);
  });
});

describe("weakenedTogglesSignature and describeWeakenedToggles", () => {
  const guard = { setting: "pi.permissionGate.enabled", kind: "guard-off" } as const;
  const capability = { setting: "pi.mcp.enabled", kind: "capability-on" } as const;

  it("gives the same signature whatever the order, and an empty one for nothing", () => {
    expect(weakenedTogglesSignature([guard, capability])).toBe(
      weakenedTogglesSignature([capability, guard]),
    );
    expect(weakenedTogglesSignature([])).toBe("");
    expect(weakenedTogglesSignature([guard])).not.toBe(
      weakenedTogglesSignature([guard, capability]),
    );
  });

  it("says nothing when nothing is weakened", () => {
    expect(describeWeakenedToggles([])).toBeUndefined();
  });

  it("names each setting with the direction and the user's own value", () => {
    const text = describeWeakenedToggles([guard, capability])!;
    expect(text).toContain("pi.permissionGate.enabled is off here (your setting: on)");
    expect(text).toContain("pi.mcp.enabled is on here (your setting: off)");
    expect(text).toContain("Remove them from the workspace settings");
  });
});
