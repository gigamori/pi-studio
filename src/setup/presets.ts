// Settings the setup command writes. Keys are relative to the "pi" configuration section.

export type SettingValue = boolean | number | string | readonly string[];

/** Equality for setting values: arrays by content, everything else by identity. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => item === b[index]);
  }
  return a === b;
}

export interface SettingTarget {
  readonly key: string;
  /** undefined removes the user setting, so the manifest default applies again. */
  readonly value: SettingValue | undefined;
}

export type GuardLevel = "pi" | "recommended" | "strict";

export const GUARD_LEVELS: readonly GuardLevel[] = ["pi", "recommended", "strict"];

const RECOMMENDED_GUARDS: readonly SettingTarget[] = [
  { key: "workspaceSandbox.enabled", value: true },
  { key: "protectedPaths.enabled", value: true },
  { key: "permissionGate.enabled", value: true },
  { key: "shellTimeout.enabled", value: true },
];

// The review model keys are chosen in their own step at the strict level (review-model.ts).
const STRICT_ADDITIONS: readonly SettingTarget[] = [
  { key: "workspaceSandbox.shellReview", value: true },
];

const ALL_GUARD_KEYS: readonly string[] = [...RECOMMENDED_GUARDS, ...STRICT_ADDITIONS].map(
  (target) => target.key,
);

// A preset is absolute: every guard key is either set to the preset's value or removed from the user settings.
export function guardSettings(level: GuardLevel): SettingTarget[] {
  if (level === "pi") return ALL_GUARD_KEYS.map((key) => ({ key, value: undefined }));
  if (level === "strict") return [...RECOMMENDED_GUARDS, ...STRICT_ADDITIONS];
  return [
    ...RECOMMENDED_GUARDS,
    ...STRICT_ADDITIONS.map((target) => ({ key: target.key, value: undefined })),
  ];
}

export const CONVENIENCE_SETTINGS: readonly SettingTarget[] = [
  { key: "subagent.enabled", value: true },
  { key: "subagent.nested", value: true },
  { key: "subagent.depthLimit", value: 2 },
  { key: "skillFork.enabled", value: true },
  { key: "subagent.explicitModels", value: "registry" },
  { key: "taskflow.enabled", value: true },
  { key: "taskflow.kanban.enabled", value: true },
  { key: "roleMode.enabled", value: true },
  { key: "btw.enabled", value: true },
  { key: "remove.enabled", value: true },
  { key: "usageLimitResume.fiveHour", value: true },
  { key: "gitCheckpoint.enabled", value: true },
  { key: "askUser.enabled", value: true },
  { key: "nestedAgentsMd.enabled", value: true },
];

export interface SetupChoice {
  readonly guard: GuardLevel;
  readonly convenience: boolean;
}

export function convenienceResets(): SettingTarget[] {
  return CONVENIENCE_SETTINGS.map((target) => ({ key: target.key, value: undefined }));
}

// Both groups are always fully determined. The pi level returns every setting the setup writes to its
// default, so the convenience choice does not apply there; elsewhere, no convenience means removal.
export function settingsFor(choice: SetupChoice): SettingTarget[] {
  const convenience = choice.guard !== "pi" && choice.convenience;
  return [
    ...guardSettings(choice.guard),
    ...(convenience ? CONVENIENCE_SETTINGS : convenienceResets()),
  ];
}

export function confirmationNotes(choice: SetupChoice): string[] {
  const notes: string[] = [];
  if (choice.guard === "pi") {
    notes.push(
      "The pi level removes every setting this setup writes from your user settings, so each returns to its default: the guards (Workspace Sandbox, Shell Review, Protected Paths, Permission Gate, Shell Timeout) and the convenience features (subagent, nested subagents, skill fork, explicit model channel, taskflow, kanban, role mode, btw, remove, usage limit resume, git checkpoint, ask user, nested AGENTS.md). The convenience choice does not apply at this level. A workspace setting that sets one of them still applies in that workspace. The review model settings (pi.workspaceSandbox.shellReviewProvider and shellReviewModel) and the child session models are left as they are.",
    );
  }
  if (choice.guard === "recommended") {
    notes.push(
      "Permission Gate asks before dangerous shell commands and waits for a human answer, also in an orchestrator --auto run. A subagent's confirmation is a VS Code dialog over the editor with no session name, and the parent tab stays on Running. The wait lasts up to the delegation deadline (pi.childSession.timeoutSeconds, 3300 seconds by default); after it the parent carries on, the dialog stays open, and answering it no longer runs the command. The Gate matches the command text, so the parent's own commands (for example a ledger update that contains such text) can raise a separate confirmation. Shell Review is removed from your user settings, so it returns to its default (off).",
    );
  }
  if (choice.guard === "strict") {
    notes.push(
      "With Workspace Sandbox and Shell Review both on, Permission Gate is not registered: Shell Review judges shell commands and the Gate's confirmation does not appear. pi.permissionGate.enabled is still written, so the Gate comes back if Shell Review is turned off. How a strict setup handles a child's command in an orchestrator --auto run has not been checked.",
    );
  }
  if (!choice.convenience && choice.guard !== "pi") {
    notes.push(
      "Convenience features are not selected: the convenience settings are removed from your user settings, so any of them you turned on yourself return to their defaults.",
    );
  }
  if (choice.convenience && choice.guard !== "pi") {
    notes.push(
      'pi.skillFork.enabled lets a user-scope skill run a shell command in a child session without a trust prompt. pi.subagent.explicitModels "registry" lets a model name any available model for a child, so an expensive model can be chosen without notice.',
    );
  }
  return notes;
}
