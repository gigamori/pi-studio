/**
 * Rows for the `pi.*` VS Code settings, built from the extension manifest
 * (`packageJSON.contributes.configuration`). The row list is never written by hand: a key added to
 * package.json is a row here. The pair table (model-pairs.ts) only decides which of these rows the
 * snapshot folds into one pair row; a test pins that every key in that table exists in this list.
 *
 * These are not `SettingsRow`s. The settings.json rows of rows.ts validate with their own setters
 * and a minimum that is always 0; a VS Code setting is validated by the type, `enum`, `minimum`
 * and `exclusiveMinimum` its manifest entry declares, so it has its own row type.
 *
 * Type to kind: `boolean` is `boolean`; `string` with `enum` is `enum`; `string` is `string`;
 * `number` and `integer` are `number` (`integer` limits it to whole numbers). An array, a type
 * union, a definition with no `type`, or a `string` whose `enum` is empty or not all strings has no
 * editor, so it is `unsupported` and read-only. `pi.experimental.*` rows are read-only whatever
 * their type, with the reason `experimental`; that reason wins over an unsupported type. The two
 * Browser Access rows that the extension reads only from the workspace's settings
 * (`WORKSPACE_ONLY_KEYS`) are read-only whatever their type, with the reason `workspace-only`:
 * the panel writes the user's settings, which those keys never read.
 *
 * What a row says about editing is the part that holds on every surface and in every window.
 * Whether a surface can edit a row it calls editable (the page's guard keys, machine-scoped keys in
 * a remote window) is decided elsewhere, per surface and per window.
 *
 * What VS Code holds for a row now (its value, a workspace override) and when a change takes effect
 * (`VscodeReflect`) are not part of the manifest; the controller adds them to the row for the panel.
 */

export type VscodeRowReadOnlyReason = "experimental" | "workspace-only" | "unsupported-type";

interface VscodeRowBase {
  /** The full VS Code key, `pi.`-prefixed (`pi.subagent.enabled`). */
  key: string;
  /** Why the row is read-only on every surface; `null` when its type can be edited. */
  readOnlyReason: VscodeRowReadOnlyReason | null;
  /** The manifest `description`, else its `markdownDescription` as plain text, else `""`. */
  description: string;
  /** The manifest `default`. */
  default: unknown;
  /** The manifest `scope`, as declared (`machine`, `application`), or `undefined`. */
  scope: string | undefined;
}

export interface VscodeBooleanRow extends VscodeRowBase {
  kind: "boolean";
}

export interface VscodeEnumRow extends VscodeRowBase {
  kind: "enum";
  options: readonly string[];
}

export interface VscodeStringRow extends VscodeRowBase {
  kind: "string";
}

export interface VscodeNumberRow extends VscodeRowBase {
  kind: "number";
  /** The manifest type is `integer`: only whole numbers are valid. */
  integer: boolean;
  /** Present only when the manifest declares it; no bound otherwise. */
  minimum?: number;
  exclusiveMinimum?: number;
}

export interface VscodeUnsupportedRow extends VscodeRowBase {
  kind: "unsupported";
}

export type VscodeRow =
  | VscodeBooleanRow
  | VscodeEnumRow
  | VscodeStringRow
  | VscodeNumberRow
  | VscodeUnsupportedRow;

/** Whether the manifest declares this setting `machine`-scoped: it belongs to the machine VS Code runs on. */
export function isMachineScoped(row: VscodeRow): boolean {
  return row.scope === "machine";
}

/**
 * Whether a workspace value can override the user's value of this setting. VS Code ignores the
 * workspace value of a `machine`- or `application`-scoped setting, so such a row is never reported
 * as overridden.
 */
export function workspaceCanOverride(row: VscodeRow): boolean {
  return !isMachineScoped(row) && row.scope !== "application";
}

/** The workspace value that wins over the user's value of a setting, and the layer it comes from. */
export interface VscodeWorkspaceOverride {
  layer: "workspace" | "workspaceFolder";
  value: unknown;
}

/**
 * The workspace value of an `inspect` result, or `undefined` when there is none. The folder value
 * wins over the workspace value, as in VS Code; a value that is `false`, `0` or `""` is a value.
 * The caller leaves out a row a workspace cannot override (`workspaceCanOverride`).
 */
export function vscodeWorkspaceOverride(
  inspected: { workspaceValue?: unknown; workspaceFolderValue?: unknown } | undefined,
): VscodeWorkspaceOverride | undefined {
  if (inspected?.workspaceFolderValue !== undefined) {
    return { layer: "workspaceFolder", value: inspected.workspaceFolderValue };
  }
  if (inspected?.workspaceValue !== undefined) {
    return { layer: "workspace", value: inspected.workspaceValue };
  }
  return undefined;
}

/**
 * When a change of a VS Code setting takes effect. This is not the four-value `reflect` of a
 * settings.json row: the VS Code settings are read by other code, at other times.
 * - `workspace-override`: a workspace value overrides the user's, so a change of the user's does not apply.
 * - `services-rebuild`: read when the services are built, so `/reload` rebuilds them (open tabs too).
 * - `subagent-rebuild`: read when the subagent tool is built; `/reload` rebuilds it, and the tabs
 *   opened after that use it.
 * - `ui-config`: part of the `ui_config` the faces are sent; writing it from the panel sends it again.
 * - `session-reload`: read when the taskflow extension is built, which `/reload` does again in the
 *   tab where it is run; the other open tabs keep the value they were built with.
 * - `reload-only`: read when `/reload` looks for something again; no tab is rebuilt.
 * - `next-use`: read each time it is used.
 */
export type VscodeReflect =
  | "workspace-override"
  | "services-rebuild"
  | "subagent-rebuild"
  | "ui-config"
  | "session-reload"
  | "reload-only"
  | "next-use";

const SUBAGENT_PREFIX = "pi.subagent.";
const UI_CONFIG_KEYS: ReadonlySet<string> = new Set(["pi.hideThinkingBlock"]);
/**
 * Read by `taskflowEnv()` when pi builds the taskflow extension, so a `/reload` rereads them in its
 * own tab only. They are not in the list `/reload` compares (EXTENSION_TOGGLE_KEYS), which would
 * rebuild every tab's services.
 */
const SESSION_RELOAD_KEYS: ReadonlySet<string> = new Set([
  "pi.taskflow.reminderMode",
  "pi.taskflow.sweepMax",
]);

/**
 * The settings the Claude Agent SDK manager reads to find the SDK (SDK_LOOKUP_SETTING_KEYS of
 * claude-agent-sdk/manager.ts). `/reload` looks for the SDK again when one changed; no tab is rebuilt.
 */
const RELOAD_ONLY_KEYS: ReadonlySet<string> = new Set([
  "pi.claudeAgentSdk.autoDownload",
  "pi.claudeAgentSdk.path",
  "pi.claudeAgentSdk.registry",
]);

/** Whether a change of this setting (full key) is part of the `ui_config` the faces are sent. */
export function isUiConfigKey(key: string): boolean {
  return UI_CONFIG_KEYS.has(key);
}

const COMMAND_LIST_KEYS: ReadonlySet<string> = new Set(["pi.enableSkillCommands"]);

/**
 * Whether the command list the faces are sent (`cmd_catalog`) is built from this setting (full
 * key). A face keeps the list it was sent, so a saved change reaches it only if the list is sent again.
 */
export function isCommandListKey(key: string): boolean {
  return COMMAND_LIST_KEYS.has(key);
}

/**
 * The class of a setting, from its full key (`pi.subagent.enabled`). The classes are tried in this
 * order: an override first, so a change that cannot apply is never described as one that will;
 * then the services rebuild, which the caller decides from the key list the `/reload` check
 * compares (it is not decided here); then the subagent tool; then the `ui_config`; then the
 * taskflow settings a `/reload` rereads in its own tab; then the settings a `/reload` looks for the
 * Claude Agent SDK again with.
 */
export function vscodeReflectOf(
  key: string,
  overridden: boolean,
  rebuildsServices: boolean,
): VscodeReflect {
  if (overridden) return "workspace-override";
  if (rebuildsServices) return "services-rebuild";
  if (key.startsWith(SUBAGENT_PREFIX)) return "subagent-rebuild";
  if (isUiConfigKey(key)) return "ui-config";
  if (SESSION_RELOAD_KEYS.has(key)) return "session-reload";
  if (RELOAD_ONLY_KEYS.has(key)) return "reload-only";
  return "next-use";
}

const KEY_PREFIX = "pi.";
const EXPERIMENTAL_PREFIX = "pi.experimental.";
/** The prefix of the Browser Access settings. */
export const BROWSER_ACCESS_PREFIX = "pi.browserAccess.";

/**
 * The Browser Access settings the extension reads only from the workspace's own value
 * (`restricted.auditDir` in src/web-host-directory.ts, `restricted.shareVsCodeHistory` in
 * src/core/restricted-history.ts). The panel writes the Global target, so a write would never be
 * read. The names are kept here, not imported, so this module pulls in neither of those; a test
 * pins them to the constants.
 */
export const WORKSPACE_ONLY_KEYS: ReadonlySet<string> = new Set([
  "pi.browserAccess.restricted.auditDir",
  "pi.browserAccess.restricted.shareVsCodeHistory",
]);

type RowShape =
  | Pick<VscodeBooleanRow, "kind">
  | Pick<VscodeEnumRow, "kind" | "options">
  | Pick<VscodeStringRow, "kind">
  | Pick<VscodeNumberRow, "kind" | "integer" | "minimum" | "exclusiveMinimum">
  | Pick<VscodeUnsupportedRow, "kind">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The `enum` of a string definition: the options, `undefined` when there is none, `null` when unusable. */
function enumOptions(definition: Record<string, unknown>): readonly string[] | undefined | null {
  if (definition.enum === undefined) return undefined;
  const options = definition.enum;
  if (!Array.isArray(options) || options.length === 0) return null;
  return options.every((option) => typeof option === "string") ? (options as string[]) : null;
}

function shapeOf(definition: Record<string, unknown>): RowShape {
  switch (definition.type) {
    case "boolean":
      return { kind: "boolean" };
    case "string": {
      const options = enumOptions(definition);
      if (options === null) return { kind: "unsupported" };
      return options === undefined ? { kind: "string" } : { kind: "enum", options };
    }
    case "number":
    case "integer": {
      const minimum = finiteNumber(definition.minimum);
      const exclusiveMinimum = finiteNumber(definition.exclusiveMinimum);
      return {
        kind: "number",
        integer: definition.type === "integer",
        ...(minimum === undefined ? {} : { minimum }),
        ...(exclusiveMinimum === undefined ? {} : { exclusiveMinimum }),
      };
    }
    default:
      return { kind: "unsupported" };
  }
}

function buildRow(key: string, definition: Record<string, unknown>): VscodeRow {
  const shape = shapeOf(definition);
  return {
    key,
    ...shape,
    readOnlyReason: key.startsWith(EXPERIMENTAL_PREFIX)
      ? "experimental"
      : WORKSPACE_ONLY_KEYS.has(key)
        ? "workspace-only"
        : shape.kind === "unsupported"
          ? "unsupported-type"
          : null,
    description: text(definition.description) ?? text(definition.markdownDescription) ?? "",
    default: definition.default,
    scope: typeof definition.scope === "string" ? definition.scope : undefined,
  };
}

/**
 * One row per `pi.*` key of `packageJSON.contributes.configuration` (an array of sections, or one
 * section object), in manifest order. Keys that do not start with `pi.` are skipped; a manifest
 * with no configuration gives no rows.
 */
export function buildVscodeRows(packageJSON: unknown): VscodeRow[] {
  if (!isRecord(packageJSON) || !isRecord(packageJSON.contributes)) return [];
  const configuration = packageJSON.contributes.configuration;
  const rows: VscodeRow[] = [];
  for (const section of Array.isArray(configuration) ? configuration : [configuration]) {
    if (!isRecord(section) || !isRecord(section.properties)) continue;
    for (const [key, definition] of Object.entries(section.properties)) {
      if (key.startsWith(KEY_PREFIX))
        rows.push(buildRow(key, isRecord(definition) ? definition : {}));
    }
  }
  return rows;
}
