import { describe, expect, it } from "vitest";
import {
  formatPlan,
  planSettings,
  settingsDiffTexts,
  writableChanges,
  type SettingReader,
} from "./plan.ts";
import {
  CONVENIENCE_SETTINGS,
  GUARD_LEVELS,
  confirmationNotes,
  guardSettings,
  settingsFor,
} from "./presets.ts";

function readerOf(
  user: Record<string, unknown>,
  defaults: Record<string, unknown> = {},
  override: Record<string, unknown> = {},
): SettingReader {
  return (key) => ({
    userValue: user[key],
    defaultValue: defaults[key] ?? false,
    overrideValues: key in override ? [override[key]] : [],
  });
}

const ALL_GUARD_KEYS = [
  "workspaceSandbox.enabled",
  "protectedPaths.enabled",
  "permissionGate.enabled",
  "shellTimeout.enabled",
  "workspaceSandbox.shellReview",
];

describe("guard presets", () => {
  it("removes all five guard settings at the pi level", () => {
    const targets = guardSettings("pi");
    expect(targets.map((t) => t.key)).toEqual(ALL_GUARD_KEYS);
    expect(targets.every((t) => t.value === undefined)).toBe(true);
  });

  it("does not touch the review model settings at the pi level", () => {
    const keys = guardSettings("pi").map((t) => t.key);
    expect(
      keys.some((k) => k.includes("shellReviewModel") || k.includes("shellReviewProvider")),
    ).toBe(false);
  });

  it("turns on the four recommended guards and removes shell review", () => {
    const targets = guardSettings("recommended");
    expect(targets.map((t) => t.key)).toEqual(ALL_GUARD_KEYS);
    expect(targets.map((t) => t.value)).toEqual([true, true, true, true, undefined]);
  });

  it("adds shell review on top of the recommended guards and sets no review model", () => {
    const targets = guardSettings("strict");
    const keys = targets.map((t) => t.key);
    expect(keys).toEqual(ALL_GUARD_KEYS);
    expect(targets.every((t) => t.value === true)).toBe(true);
    expect(
      keys.some((k) => k.includes("shellReviewModel") || k.includes("shellReviewProvider")),
    ).toBe(false);
  });

  it("covers every level and returns fresh arrays", () => {
    for (const level of GUARD_LEVELS) {
      expect(guardSettings(level)).not.toBe(guardSettings(level));
    }
  });
});

describe("settingsFor", () => {
  it("joins the guard level and the convenience settings", () => {
    const keys = settingsFor({ guard: "recommended", convenience: true }).map((t) => t.key);
    expect(keys).toHaveLength(guardSettings("recommended").length + CONVENIENCE_SETTINGS.length);
  });

  it("removes every guard and every convenience setting at the pi level", () => {
    const targets = settingsFor({ guard: "pi", convenience: false });
    expect(targets.map((t) => t.key)).toEqual([
      ...ALL_GUARD_KEYS,
      ...CONVENIENCE_SETTINGS.map((t) => t.key),
    ]);
    expect(targets.every((t) => t.value === undefined)).toBe(true);
  });

  it("ignores the convenience choice at the pi level", () => {
    expect(settingsFor({ guard: "pi", convenience: true })).toEqual(
      settingsFor({ guard: "pi", convenience: false }),
    );
  });

  it("returns the review model keys and the child session model keys at no level", () => {
    for (const level of GUARD_LEVELS) {
      const keys = settingsFor({ guard: level, convenience: true }).map((t) => t.key);
      expect(
        keys.some((k) => k.startsWith("childSession.") || k.includes("shellReviewModel")),
      ).toBe(false);
    }
  });

  it("sets the explicit model channel to registry", () => {
    const target = CONVENIENCE_SETTINGS.find((t) => t.key === "subagent.explicitModels");
    expect(target?.value).toBe("registry");
  });
});

describe("planSettings", () => {
  it("plans a write for a setting that is off", () => {
    const plan = planSettings(guardSettings("recommended"), readerOf({}));
    expect(plan.changes).toHaveLength(4);
    expect(plan.unchanged).toEqual(["workspaceSandbox.shellReview"]);
    expect(plan.changes[0]).toEqual({
      key: "workspaceSandbox.enabled",
      from: false,
      to: true,
      remove: false,
      effective: false,
      shadowed: false,
    });
  });

  it("removes a shell review setting that is on when the recommended level is chosen", () => {
    const plan = planSettings(
      guardSettings("recommended"),
      readerOf({ "workspaceSandbox.shellReview": true }),
    );
    const change = plan.changes.find((c) => c.key === "workspaceSandbox.shellReview");
    expect(change).toMatchObject({ from: true, to: false, remove: true });
  });

  it("removes the convenience settings when none are chosen at a guard level", () => {
    const user = Object.fromEntries(CONVENIENCE_SETTINGS.map((t) => [t.key, t.value]));
    const plan = planSettings(
      settingsFor({ guard: "recommended", convenience: false }),
      readerOf(user, { "subagent.depthLimit": 2, "subagent.explicitModels": "" }),
    );
    expect(plan.changes.filter((c) => c.remove)).toHaveLength(CONVENIENCE_SETTINGS.length);
  });

  it("counts a workspace folder whose value differs as an override in a multi-root workspace", () => {
    const read: SettingReader = () => ({
      userValue: undefined,
      defaultValue: false,
      overrideValues: [true, false],
    });
    const plan = planSettings([{ key: "permissionGate.enabled", value: true }], read);
    expect(plan.changes[0]).toMatchObject({ shadowed: true, effective: false });
  });

  it("skips a setting the user settings already hold", () => {
    const plan = planSettings(
      guardSettings("recommended"),
      readerOf({ "workspaceSandbox.enabled": true }),
    );
    expect(plan.unchanged).toContain("workspaceSandbox.enabled");
    expect(plan.changes.map((c) => c.key)).not.toContain("workspaceSandbox.enabled");
  });

  it("treats a default equal to the target as already set", () => {
    const plan = planSettings(
      [{ key: "subagent.depthLimit", value: 2 }],
      readerOf({}, { "subagent.depthLimit": 2 }),
    );
    expect(plan.unchanged).toEqual(["subagent.depthLimit"]);
    expect(plan.changes).toEqual([]);
  });

  it("replaces a different user value", () => {
    const plan = planSettings(
      [{ key: "subagent.explicitModels", value: "registry" }],
      readerOf({ "subagent.explicitModels": [{ model: "a", provider: "b" }] }),
    );
    expect(plan.changes[0]?.to).toBe("registry");
  });

  it("flags a change a workspace value would hide and reports the overriding value", () => {
    const plan = planSettings(
      [{ key: "permissionGate.enabled", value: true }],
      readerOf({ "permissionGate.enabled": false }, {}, { "permissionGate.enabled": "x" }),
    );
    expect(plan.changes[0]?.shadowed).toBe(true);
    expect(plan.changes[0]?.from).toBe(false);
    expect(plan.changes[0]?.effective).toBe("x");
  });

  it("reports a user value already right but overridden by a workspace", () => {
    const read = readerOf(
      { "permissionGate.enabled": true },
      {},
      { "permissionGate.enabled": false },
    );
    const plan = planSettings([{ key: "permissionGate.enabled", value: true }], read);
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0]).toMatchObject({ from: true, effective: false, shadowed: true });
    expect(writableChanges(plan, read)).toEqual([]);
  });

  it("keeps a writable change in writableChanges", () => {
    const read = readerOf({}, {}, { "permissionGate.enabled": false });
    const plan = planSettings([{ key: "permissionGate.enabled", value: true }], read);
    expect(writableChanges(plan, read)).toHaveLength(1);
  });

  it("does not flag a workspace value equal to the target", () => {
    const plan = planSettings(
      [{ key: "permissionGate.enabled", value: true }],
      readerOf({}, {}, { "permissionGate.enabled": true }),
    );
    expect(plan.changes[0]?.shadowed).toBe(false);
    expect(plan.changes[0]?.effective).toBe(true);
  });

  it("ignores a repeated key", () => {
    const plan = planSettings(
      [
        { key: "btw.enabled", value: true },
        { key: "btw.enabled", value: true },
      ],
      readerOf({}),
    );
    expect(plan.changes).toHaveLength(1);
  });

  it("is idempotent once the planned values are in the user settings", () => {
    const targets = settingsFor({ guard: "strict", convenience: true });
    const user = Object.fromEntries(targets.map((t) => [t.key, t.value]));
    const plan = planSettings(targets, readerOf(user));
    expect(plan.changes).toEqual([]);
    expect(plan.unchanged).toHaveLength(new Set(targets.map((t) => t.key)).size);
  });
});

describe("planSettings at the pi level", () => {
  it("plans a removal for every guard the user settings turned on", () => {
    const read = readerOf({
      "workspaceSandbox.enabled": true,
      "permissionGate.enabled": true,
      "workspaceSandbox.shellReview": true,
    });
    const plan = planSettings(guardSettings("pi"), read);
    expect(plan.changes.map((c) => c.key)).toEqual([
      "workspaceSandbox.enabled",
      "permissionGate.enabled",
      "workspaceSandbox.shellReview",
    ]);
    for (const change of plan.changes) {
      expect(change).toMatchObject({ from: true, to: false, remove: true, shadowed: false });
    }
    expect(plan.unchanged).toEqual(["protectedPaths.enabled", "shellTimeout.enabled"]);
    expect(writableChanges(plan, read)).toHaveLength(3);
  });

  it("plans nothing when no guard is set", () => {
    const plan = planSettings(guardSettings("pi"), readerOf({}));
    expect(plan.changes).toEqual([]);
    expect(plan.unchanged).toEqual(ALL_GUARD_KEYS);
  });

  it("removes an explicit value that equals the default, because the user setting still has to go", () => {
    const read = readerOf({ "permissionGate.enabled": false });
    const plan = planSettings(guardSettings("pi"), read);
    expect(plan.changes).toEqual([
      {
        key: "permissionGate.enabled",
        from: false,
        to: false,
        remove: true,
        effective: false,
        shadowed: false,
      },
    ]);
    expect(plan.unchanged).not.toContain("permissionGate.enabled");
    expect(writableChanges(plan, read)).toHaveLength(1);
  });

  it("does not write a removal once the user settings no longer set the key", () => {
    const plan = planSettings(guardSettings("pi"), readerOf({ "permissionGate.enabled": false }));
    expect(writableChanges(plan, readerOf({}))).toEqual([]);
  });

  it("keeps a value target that equals the default and is not in the user settings unchanged", () => {
    const plan = planSettings([{ key: "permissionGate.enabled", value: false }], readerOf({}));
    expect(plan.changes).toEqual([]);
    expect(plan.unchanged).toEqual(["permissionGate.enabled"]);
  });

  it("uses the manifest default of the key as the value it returns to", () => {
    const plan = planSettings(
      [{ key: "subagent.depthLimit", value: undefined }],
      readerOf({ "subagent.depthLimit": 5 }, { "subagent.depthLimit": 2 }),
    );
    expect(plan.changes[0]).toMatchObject({ from: 5, to: 2, remove: true });
  });

  it("flags a workspace value that keeps a guard on after the removal", () => {
    const read = readerOf({}, {}, { "permissionGate.enabled": true });
    const plan = planSettings(guardSettings("pi"), read);
    const change = plan.changes.find((c) => c.key === "permissionGate.enabled");
    expect(change).toMatchObject({ remove: true, shadowed: true, effective: true });
    expect(writableChanges(plan, read)).toEqual([]);
  });

  it("is idempotent once the removals are applied", () => {
    const first = planSettings(guardSettings("pi"), readerOf({ "workspaceSandbox.enabled": true }));
    expect(first.changes).toHaveLength(1);
    const second = planSettings(guardSettings("pi"), readerOf({}));
    expect(second.changes).toEqual([]);
  });
});

describe("planSettings for the whole pi level", () => {
  it("removes the convenience settings the user settings turned on", () => {
    const user = Object.fromEntries(CONVENIENCE_SETTINGS.map((t) => [t.key, t.value]));
    const defaults = { "subagent.depthLimit": 2, "subagent.explicitModels": "" };
    const plan = planSettings(
      settingsFor({ guard: "pi", convenience: false }),
      readerOf(user, defaults),
    );
    expect(plan.changes).toHaveLength(CONVENIENCE_SETTINGS.length);
    expect(plan.unchanged).not.toContain("subagent.depthLimit");
    expect(plan.changes.find((c) => c.key === "subagent.depthLimit")).toMatchObject({
      from: 2,
      to: 2,
      remove: true,
    });
    expect(plan.changes.every((c) => c.remove)).toBe(true);
    const registry = plan.changes.find((c) => c.key === "subagent.explicitModels");
    expect(registry).toMatchObject({ from: "registry", to: "" });
  });

  it("is idempotent once everything is removed", () => {
    const targets = settingsFor({ guard: "pi", convenience: false });
    expect(planSettings(targets, readerOf({})).changes).toEqual([]);
  });
});

describe("formatPlan", () => {
  it("prints one line per change with the pi prefix", () => {
    const text = formatPlan(planSettings([{ key: "btw.enabled", value: true }], readerOf({})));
    expect(text).toBe("pi.btw.enabled: false -> true");
  });

  it("marks a removal", () => {
    const text = formatPlan(
      planSettings(guardSettings("pi"), readerOf({ "permissionGate.enabled": true })),
    );
    expect(text).toContain(
      "pi.permissionGate.enabled: true -> false  (user setting removed; the default applies)",
    );
  });

  it("marks a shadowed change with the value in effect and counts the settings already set", () => {
    const read = readerOf(
      { "btw.enabled": true, "remove.enabled": true },
      {},
      { "btw.enabled": false },
    );
    const plan = planSettings(
      [
        { key: "btw.enabled", value: true },
        { key: "remove.enabled", value: true },
      ],
      read,
    );
    const text = formatPlan(plan);
    expect(text).toContain("a workspace setting overrides this value; in effect now: false");
    expect(text).toContain("Already set: 1 setting(s)");
  });
});

describe("confirmationNotes", () => {
  it("explains what the pi level removes and what it leaves", () => {
    const notes = confirmationNotes({ guard: "pi", convenience: false });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("removes every setting this setup writes");
    expect(notes[0]).toContain("the guards (Workspace Sandbox, Shell Review");
    expect(notes[0]).toContain("the convenience features");
    expect(notes[0]).toContain("A workspace setting that sets one of them still applies");
    expect(notes[0]).toContain("shellReviewProvider and shellReviewModel");
    expect(notes[0]).toContain("child session models");
  });

  it("describes the permission gate at recommended with its deadline and the parent's own commands", () => {
    const notes = confirmationNotes({ guard: "recommended", convenience: false });
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("Shell Review is removed from your user settings");
    expect(notes[1]).toContain("Convenience features are not selected");
    expect(notes[0]).toContain("Permission Gate");
    expect(notes[0]).toContain("--auto");
    expect(notes[0]).toContain("3300 seconds");
    expect(notes[0]).toContain("no longer runs the command");
    expect(notes[0]).toContain("parent's own commands");
    expect(notes[0]).not.toContain("does not continue until");
  });

  it("does not claim at strict that the gate stops commands", () => {
    const notes = confirmationNotes({ guard: "strict", convenience: false });
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("not registered");
    expect(notes[0]).toContain("has not been checked");
    expect(notes[0]).not.toContain("waits for a human answer");
  });

  it("warns about skill fork and the registry channel when convenience is on", () => {
    const notes = confirmationNotes({ guard: "recommended", convenience: true });
    expect(notes.some((n) => n.includes("skillFork") && n.includes("registry"))).toBe(true);
  });

  it("gives the same notes at the pi level whatever the convenience choice", () => {
    const notes = confirmationNotes({ guard: "pi", convenience: true });
    expect(notes).toEqual(confirmationNotes({ guard: "pi", convenience: false }));
    expect(notes.some((n) => n.includes("lets a user-scope skill"))).toBe(false);
  });
});

describe("settingsDiffTexts", () => {
  it("shows the user values now and after, leaving out a key the user settings do not set", () => {
    const read = readerOf(
      { "permissionGate.enabled": true, "subagent.depthLimit": 3 },
      { "subagent.depthLimit": 1 },
    );
    const plan = planSettings(
      [
        { key: "permissionGate.enabled", value: undefined },
        { key: "subagent.depthLimit", value: 2 },
        { key: "workspaceSandbox.enabled", value: true },
      ],
      read,
    );
    const texts = settingsDiffTexts(writableChanges(plan, read), read);
    expect(JSON.parse(texts.before)).toEqual({
      "pi.permissionGate.enabled": true,
      "pi.subagent.depthLimit": 3,
    });
    expect(JSON.parse(texts.after)).toEqual({
      "pi.subagent.depthLimit": 2,
      "pi.workspaceSandbox.enabled": true,
    });
    expect(texts.before.endsWith("}\n")).toBe(true);
  });

  it("keeps array values as arrays", () => {
    const read = readerOf({});
    const plan = planSettings([{ key: "list", value: ["a", "b"] }], read);
    expect(JSON.parse(settingsDiffTexts(plan.changes, read).after)).toEqual({
      "pi.list": ["a", "b"],
    });
  });
});
