import { sameValue, type SettingTarget, type SettingValue } from "./presets.ts";

export interface SettingState {
  /** The value in the user settings, undefined when the user settings do not set it. */
  readonly userValue: unknown;
  /** The manifest default. */
  readonly defaultValue: unknown;
  /**
   * Every workspace and workspace-folder value that is set (one per folder in a multi-root
   * workspace). The reader leaves it empty for machine-scoped keys, whose workspace values VS Code
   * ignores.
   */
  readonly overrideValues: readonly unknown[];
}

export type SettingReader = (key: string) => SettingState;

export interface PlannedChange {
  readonly key: string;
  /** The user-side value (user setting, else the default) that the write replaces. */
  readonly from: unknown;
  /** The value the user side holds afterwards; for a removal, the manifest default. */
  readonly to: SettingValue;
  /** True when the write removes the user setting instead of setting a value. */
  readonly remove: boolean;
  /** The value in effect now: the override when there is one, else `from`. */
  readonly effective: unknown;
  /** A workspace value overrides the user value, so writing the user setting changes nothing there. */
  readonly shadowed: boolean;
}

export interface SettingsPlan {
  readonly changes: PlannedChange[];
  readonly unchanged: string[];
}

function userSideValue(state: SettingState): unknown {
  return state.userValue ?? state.defaultValue;
}

function wantedValue(target: SettingTarget, state: SettingState): unknown {
  return target.value === undefined ? state.defaultValue : target.value;
}

/**
 * Whether the user side already holds what the target wants. A removal is done when the user
 * settings do not set the key at all; a user value equal to the default still has to go.
 */
function userSideDone(target: SettingTarget, state: SettingState, wanted: unknown): boolean {
  return target.value === undefined
    ? state.userValue === undefined
    : sameValue(userSideValue(state), wanted);
}

export function planSettings(targets: readonly SettingTarget[], read: SettingReader): SettingsPlan {
  const changes: PlannedChange[] = [];
  const unchanged: string[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    if (seen.has(target.key)) continue;
    seen.add(target.key);
    const state = read(target.key);
    const inUser = userSideValue(state);
    const wanted = wantedValue(target, state);
    const differing = state.overrideValues.find((value) => !sameValue(value, wanted));
    const shadowed = differing !== undefined;
    if (userSideDone(target, state, wanted) && !shadowed) {
      unchanged.push(target.key);
      continue;
    }
    changes.push({
      key: target.key,
      from: inUser,
      to: wanted as SettingValue,
      remove: target.value === undefined,
      effective: differing ?? state.overrideValues[0] ?? inUser,
      shadowed,
    });
  }
  return { changes, unchanged };
}

export function writableChanges(plan: SettingsPlan, read: SettingReader): PlannedChange[] {
  return plan.changes.filter((change) => {
    const state = read(change.key);
    return change.remove
      ? state.userValue !== undefined
      : !sameValue(userSideValue(state), change.to);
  });
}

export interface SettingsDiffTexts {
  readonly before: string;
  readonly after: string;
}

/**
 * The changed keys as the user settings hold them now and after the writes, as JSON for a diff
 * editor. A key the user settings do not set is absent on that side, as it is in settings.json.
 */
export function settingsDiffTexts(
  changes: readonly PlannedChange[],
  read: SettingReader,
): SettingsDiffTexts {
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const change of changes) {
    const key = `pi.${change.key}`;
    const user = read(change.key).userValue;
    if (user !== undefined) before[key] = user;
    if (!change.remove) after[key] = change.to;
  }
  return {
    before: `${JSON.stringify(before, null, 2)}\n`,
    after: `${JSON.stringify(after, null, 2)}\n`,
  };
}

export function formatPlan(plan: SettingsPlan): string {
  const lines = plan.changes.map((change) => {
    const removed = change.remove ? "  (user setting removed; the default applies)" : "";
    const note = change.shadowed
      ? `  (a workspace setting overrides this value; in effect now: ${JSON.stringify(change.effective)})`
      : "";
    return `pi.${change.key}: ${JSON.stringify(change.from)} -> ${JSON.stringify(change.to)}${removed}${note}`;
  });
  if (plan.unchanged.length > 0) lines.push(`Already set: ${plan.unchanged.length} setting(s)`);
  return lines.join("\n");
}
