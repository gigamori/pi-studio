/**
 * Workspace settings that work against a guard or a capability setting of the user.
 *
 * Seven toggles keep the default window scope, so a workspace's `.vscode/settings.json` can set
 * them. Two directions matter, and this module tells them apart:
 * - a guard the user switched on (Workspace Sandbox, Shell Review, Permission Gate, Protected Paths)
 *   that the workspace switches off;
 * - a capability the user left off (MCP, MCP in child sessions, codemode) that the workspace
 *   switches on.
 * The opposite directions (a workspace that turns a guard on or leaves a capability off) are what
 * a repository can legitimately ship and are not reported.
 *
 * The settings a workspace never has a legitimate reason to change are machine-scoped in the
 * manifest instead (`pi.projectTrust.requireExplicitTrust`, `pi.shellGuard.nonGitBash`,
 * `pi.workspaceSandbox.allowedPaths`, the Shell Review decider's threshold and the decision models
 * its answers come from, the model that judges shell commands in the `llm` engine, and the
 * interface the OAuth callback binds to), so `WORKSPACE_TOGGLES` does not list them. They are named in
 * `MACHINE_GUARD_KEYS`, and `GUARD_SETTING_KEYS` joins both lists: the sixteen settings the
 * settings panel does not let a browser page change.
 *
 * The two exported key lists hold the full setting name, `pi.`-prefixed, as the manifest declares it
 * and a `settings_write` carries it. `WORKSPACE_TOGGLES` keeps the name under the `pi` section, as
 * `getConfiguration("pi")` takes it; compare the two lists only after putting `pi.` on.
 *
 * No `vscode` import: the caller passes in `inspect`, so this runs in a plain unit test.
 */

/** What `WorkspaceConfiguration.inspect` returns for one setting; only the fields used here. */
export interface ToggleInspection {
  defaultValue?: unknown;
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
}

export type WeakeningKind = "guard-off" | "capability-on";

interface WorkspaceToggle {
  /** The setting under the `pi` section. */
  key: string;
  kind: WeakeningKind;
}

export const WORKSPACE_TOGGLES: readonly WorkspaceToggle[] = [
  { key: "workspaceSandbox.enabled", kind: "guard-off" },
  { key: "workspaceSandbox.shellReview", kind: "guard-off" },
  { key: "permissionGate.enabled", kind: "guard-off" },
  { key: "protectedPaths.enabled", kind: "guard-off" },
  { key: "mcp.enabled", kind: "capability-on" },
  { key: "mcp.enableInChildSessions", kind: "capability-on" },
  { key: "codemode.enabled", kind: "capability-on" },
];

/**
 * The machine-scoped settings no workspace has a legitimate reason to change, by full name. Not
 * part of `WORKSPACE_TOGGLES`: a workspace's value is ignored for them, so they are never weakened
 * by one.
 */
export const MACHINE_GUARD_KEYS: readonly string[] = [
  "pi.projectTrust.requireExplicitTrust",
  "pi.shellGuard.nonGitBash",
  "pi.workspaceSandbox.allowedPaths",
  // A loosened threshold, or a decision model that is not the one the review was measured with,
  // changes which commands the Shell Review decider flags.
  "pi.workspaceSandbox.shellReviewDeciderThreshold",
  "pi.decisionModels.servers",
  "pi.decisionModels.roles",
  // The model that judges shell commands in the `llm` engine: a workspace that picks a lenient
  // model changes which commands are flagged, as a decision model does.
  "pi.workspaceSandbox.shellReviewProvider",
  "pi.workspaceSandbox.shellReviewModel",
  // `::` or `0.0.0.0` opens the login callback port to the LAN for the duration of the login.
  "pi.oauth.callbackHost",
];

/**
 * The sixteen settings that guard the window or a capability of it, by full name: the seven toggles of
 * `WORKSPACE_TOGGLES` with `pi.` put on, then `MACHINE_GUARD_KEYS`. A browser page may not change
 * them through the settings panel; a face of VS Code may.
 */
export const GUARD_SETTING_KEYS: readonly string[] = [
  ...WORKSPACE_TOGGLES.map((toggle) => `pi.${toggle.key}`),
  ...MACHINE_GUARD_KEYS,
];

export interface WeakenedToggle {
  /** The full setting name, `pi.permissionGate.enabled`. */
  setting: string;
  kind: WeakeningKind;
}

/**
 * The toggles whose workspace value works against the user's own. The user's value is the user
 * setting, or the default when there is none; the workspace folder value wins over the workspace
 * value, as in VS Code. Values that are not booleans are ignored.
 */
export function findWeakenedToggles(
  inspect: (key: string) => ToggleInspection | undefined,
): WeakenedToggle[] {
  const found: WeakenedToggle[] = [];
  for (const toggle of WORKSPACE_TOGGLES) {
    const inspected = inspect(toggle.key);
    if (!inspected) continue;
    const user = inspected.globalValue ?? inspected.defaultValue;
    const workspace = inspected.workspaceFolderValue ?? inspected.workspaceValue;
    if (typeof workspace !== "boolean") continue;
    const weakens =
      toggle.kind === "guard-off"
        ? user === true && workspace === false
        : user !== true && workspace === true;
    if (weakens) found.push({ setting: `pi.${toggle.key}`, kind: toggle.kind });
  }
  return found;
}

/** A stable text for a result, to tell whether the user was already told about the same set. */
export function weakenedTogglesSignature(found: readonly WeakenedToggle[]): string {
  return found
    .map((item) => item.setting)
    .sort()
    .join(",");
}

/** The notice for a result, or `undefined` when no workspace value works against the user's. */
export function describeWeakenedToggles(found: readonly WeakenedToggle[]): string | undefined {
  if (found.length === 0) return undefined;
  const parts = found.map((item) =>
    item.kind === "guard-off"
      ? `${item.setting} is off here (your setting: on)`
      : `${item.setting} is on here (your setting: off)`,
  );
  return (
    `This workspace's settings override your own for pi-studio: ${parts.join("; ")}. ` +
    "A repository you opened can ship such values. Remove them from the workspace settings if you did not set them."
  );
}
