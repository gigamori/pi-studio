/**
 * Subagent level constants and configuration key helpers.
 *
 * This leaf module defines the three subagent levels (basic/pro/ultra,
 * matching @gigamori/pi-subagent) and derives the 9 configuration keys
 * from them. Keeping these in a dedicated module avoids circular
 * dependencies and centralizes level-based key generation.
 */

/**
 * The three subagent levels — both the wire values passed to pi-extensions'
 * execution-profile parsing and the settings-facing key segments.
 *
 * These match the `EffortLevel` enum in @gigamori/pi-subagent.
 *
 * basic < pro < ultra sorts dictionary-ascending (the settings UI sorts by
 * key; the manifest `order` property is not honored on all observed builds),
 * so the UI lists the levels in ascending difficulty without a numeric
 * segment.
 */
export const CHILD_SESSION_LEVELS = ["basic", "pro", "ultra"] as const;

/**
 * The single manifest key (section "pi" relative form) supplying the subagent
 * explicit model channel: "registry" or a { model, provider? } array; unset
 * ("") keeps the channel off. Read in child-session-profiles.ts via
 * getConfiguration("pi") — absolute form is `pi.subagent.explicitModels`.
 */
export const SUBAGENT_EXPLICIT_MODEL_KEY = "subagent.explicitModels";

/** Type for a subagent level. */
export type ChildSessionLevel = (typeof CHILD_SESSION_LEVELS)[number];

/** Settings-facing label for a level (QuickPick items, notifications). */
export function childSessionLevelLabel(level: ChildSessionLevel): string {
  return level;
}

/**
 * All 9 configuration keys for subagent settings (section "pi" relative form).
 *
 * Ordered by level (basic→pro→ultra) then field
 * (Model, Provider, Thinking — dictionary order within a level).
 * Used for EXTENSION_TOGGLE_KEYS in extensions/index.ts and for config reads
 * in buildSubagentTool/selectChildSessionModel (via getConfiguration("pi").get(key)).
 */
export const CHILD_SESSION_MODEL_KEYS = CHILD_SESSION_LEVELS.flatMap((level) => [
  `childSession.model.${level}Provider`,
  `childSession.model.${level}Model`,
  `childSession.model.${level}Thinking`,
]) as readonly string[];

/**
 * All 9 configuration keys in absolute form (prefixed with "pi.").
 *
 * Used only for cross-pin verification with the package.json manifest.
 * NOT for EXTENSION_TOGGLE_KEYS or config reads (use CHILD_SESSION_MODEL_KEYS with
 * getConfiguration("pi") instead to avoid the pi.pi.childSession.* prefix bug).
 */
export const CHILD_SESSION_MANIFEST_KEYS = CHILD_SESSION_MODEL_KEYS.map(
  (k) => `pi.${k}`,
) as readonly string[];

/**
 * Get the three configuration keys for a specific subagent level.
 *
 * Returns [providerKey, modelKey, thinkingKey] in section "pi" relative form.
 *
 * @param level - The subagent level ("basic" | "pro" | "ultra")
 * @returns Tuple of three keys: [providerKey, modelKey, thinkingKey]
 */
export function getChildSessionModelKeys(level: ChildSessionLevel): [string, string, string] {
  return [
    `childSession.model.${level}Provider`,
    `childSession.model.${level}Model`,
    `childSession.model.${level}Thinking`,
  ];
}

/**
 * Get the absolute form keys (prefixed with "pi.") for a specific subagent level.
 *
 * Used for error messages and user-facing displays.
 *
 * @param level - The subagent level ("basic" | "pro" | "ultra")
 * @returns Tuple of three absolute keys: [providerKey, modelKey, thinkingKey]
 */
export function getChildSessionModelKeysAbsolute(
  level: ChildSessionLevel,
): [string, string, string] {
  return [
    `pi.childSession.model.${level}Provider`,
    `pi.childSession.model.${level}Model`,
    `pi.childSession.model.${level}Thinking`,
  ];
}
