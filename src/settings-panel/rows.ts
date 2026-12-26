/**
 * Settings panel row table: every settings.json key the panel shows, in one place.
 *
 * settings.json (SettingsManager's global + project merge) is the source of truth. The
 * controller only reads this table, so a later stage adds a key by adding a row whose `kind`
 * already has a handler (`registerKindHandler` in controller.ts).
 *
 * - `write: "setter"` rows are written through the SettingsManager setter named by the row.
 * - `write: "file-write"` rows have no upstream setter and are written to the global
 *   settings.json under the same lock the CLI takes (settings-file-write.ts).
 *
 * A `pi.*` VS Code setting is never a row of this table: the panel lists those from the extension
 * manifest (vscode-rows.ts) and writes them to VS Code, not to settings.json. That holds for the
 * three settings that once had a read-only row here. `pi.shellPath` is copied into settings.json
 * by `applyVscodeSettings` on every services build, so a settings.json row for it would show a
 * value the next build overwrites. `pi.codemode.enabled` and `pi.mcp.enabled` are not copied: the
 * VS Code setting decides at services build and overrides what settings.json says, so
 * settings.json holds no value for a row to show.
 *
 * `shellPath` is the one key `applyVscodeSettings` copies. The other seven it used to copy
 * (`defaultProvider`, `defaultModel`, `defaultThinkingLevel`, `steeringMode`, `followUpMode`,
 * `compaction.enabled`, `retry.enabled`) are panel rows now: settings.json is their only source of
 * truth, and the `pi.*` VS Code settings that used to feed them were removed, together with the
 * one-time move that carried their values over. Like `shellCommandPrefix` and
 * `images.blockImages`, which never had a VS Code key.
 */

import type { CacheWarmingMode, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { QueueMode } from "@earendil-works/pi-agent-core";
import type { Transport } from "@earendil-works/pi-ai";

/** The settings.json shape, taken from the SDK instead of copied (no `Settings` root export). */
export type Settings = ReturnType<SettingsManager["getGlobalSettings"]>;

type ObjectPart<V> = V extends readonly unknown[] ? never : V extends object ? V : never;

/** A field of `retry.provider`, the one settings object nested two levels below a top-level key. */
type ProviderRetryKeyPath = `retry.provider.${keyof NonNullable<
  NonNullable<Settings["retry"]>["provider"]
> &
  string}`;

/**
 * A top-level settings key, `<key>.<field>` for a key whose value is an object, or
 * `retry.provider.<field>`.
 */
export type SettingsKeyPath =
  | {
      [K in keyof Settings & string]:
        | K
        | `${K}.${keyof ObjectPart<NonNullable<Settings[K]>> & string}`;
    }[keyof Settings & string]
  | ProviderRetryKeyPath;

export type SettingsSection =
  | "General"
  | "Notices"
  | "Network"
  | "Images"
  | "Privacy"
  | "Tools & Extensions"
  | "Compaction"
  | "Retry"
  | "Thinking budgets"
  | "Models";

/**
 * When a written value takes effect.
 * - `next-request`: the SDK reads the getter on every request.
 * - `session-setter`: the row's `apply` pushes the value into live sessions.
 * - `rebuild`: read when the resource loader or a tool is built; needs `/reload`.
 * - `next-session`: read when a session is created.
 * - `open-session-add`: a name added to the list is activated in open sessions when the write
 *   succeeds; a removed name applies to sessions created afterwards.
 */
export type SettingsReflect =
  | "next-request"
  | "session-setter"
  | "rebuild"
  | "next-session"
  | "open-session-add";

export type SettingsStage = "A" | "B";

/** The stage this build ships. Rows of a later stage stay in the table but are not shown. */
export const CURRENT_SETTINGS_STAGE: SettingsStage = "B";

/** The parts of a live session the row table touches. */
export interface SettingsSessionPort {
  readonly settingsManager: SettingsManager;
  readonly agent: {
    transport: Transport;
    steeringMode: QueueMode;
    followUpMode: QueueMode;
  };
  setCacheWarmingMode(mode: CacheWarmingMode): void;
}

interface RowBase {
  key: SettingsKeyPath;
  section: SettingsSection;
  label: string;
  reflect: SettingsReflect;
  stage: SettingsStage;
}

export interface EnumSetterRow extends RowBase {
  kind: "enum";
  write: "setter";
  options: readonly string[];
  /** `undefined` while the key is unset and pi has no default the row can name. */
  read(sm: SettingsManager): string | undefined;
  /** Called only with a member of `options`. */
  set(sm: SettingsManager, value: string): void;
  apply?(session: SettingsSessionPort, value: string): void;
}

export interface NumberSetterRow extends RowBase {
  kind: "number";
  write: "setter";
  read(sm: SettingsManager): number;
  /** Called only with a finite number >= 0. */
  set(sm: SettingsManager, value: number): void;
}

export interface BooleanSetterRow extends RowBase {
  kind: "boolean";
  write: "setter";
  read(sm: SettingsManager): boolean;
  set(sm: SettingsManager, value: boolean): void;
}

export interface StringSetterRow extends RowBase {
  kind: "string";
  write: "setter";
  read(sm: SettingsManager): string | undefined;
  /** `undefined` removes the key. */
  set(sm: SettingsManager, value: string | undefined): void;
}

export interface ArgvSetterRow extends RowBase {
  kind: "argv";
  write: "setter";
  read(sm: SettingsManager): string[] | undefined;
  /** `undefined` removes the key. */
  set(sm: SettingsManager, value: string[] | undefined): void;
}

/** A `-builtin:<name>` entry of the global `extensions` list. */
export interface BuiltinToggleRow extends RowBase {
  kind: "builtin-toggle";
  write: "setter";
  key: "extensions";
  builtinName: string;
  /** The tool the built-in registers, shown next to the toggle. */
  toolName: string;
}

/** A tool selection list with no upstream setter. */
export interface ToolListRow extends RowBase {
  kind: "tool-list";
  write: "file-write";
  read(sm: SettingsManager): string[] | undefined;
}

/** An enum with no upstream setter, written to the global settings.json at the dot path `key`. */
export interface EnumFileWriteRow extends RowBase {
  kind: "enum";
  write: "file-write";
  options: readonly string[];
  read(sm: SettingsManager): string;
}

/**
 * A string with no upstream setter that can remove it, written to the global settings.json at the
 * dot path `key`. An empty value removes the key.
 */
export interface StringFileWriteRow extends RowBase {
  kind: "string";
  write: "file-write";
  read(sm: SettingsManager): string | undefined;
}

/** A number with no upstream setter, written to the global settings.json at the dot path `key`. */
export interface NumberFileWriteRow extends RowBase {
  kind: "number";
  write: "file-write";
  /** Only whole numbers are written (a count or a token amount; a fraction is refused). */
  integer?: boolean;
  /** The smallest value written; 0 when absent. */
  min?: number;
  /**
   * `undefined` when the key is unset or holds a value its consumer would not use. A row may
   * return a stored number its consumer rejects, so that the field shows it.
   */
  read(sm: SettingsManager): number | undefined;
}

/** A map keyed by `provider/modelId`, written through upstream's per-model setters. */
export interface ModelMapRow extends RowBase {
  kind: "model-map";
  write: "setter";
  key: "modelThinkingLevels";
}

export type SettingsRow =
  | EnumSetterRow
  | NumberSetterRow
  | BooleanSetterRow
  | StringSetterRow
  | ArgvSetterRow
  | BuiltinToggleRow
  | ToolListRow
  | EnumFileWriteRow
  | StringFileWriteRow
  | NumberFileWriteRow
  | ModelMapRow;

export type SettingsRowKind = SettingsRow["kind"];

/** Every value of a union, or a compile error naming the missing ones. */
type AllOf<T, L extends readonly T[]> = [Exclude<T, L[number]>] extends [never] ? L : never;

/** The stages in the order they ship; `AllOf` fails the build when a stage is missing from it. */
const STAGE_ORDER = ["A", "B"] as const;
const STAGE_ORDER_COMPLETE: AllOf<SettingsStage, typeof STAGE_ORDER> = STAGE_ORDER;

/** Whether a build at stage `shown` includes the rows of `rowStage`: that stage and the earlier ones. */
export function stageIncludes(shown: SettingsStage, rowStage: SettingsStage): boolean {
  return STAGE_ORDER_COMPLETE.indexOf(rowStage) <= STAGE_ORDER_COMPLETE.indexOf(shown);
}

const TRANSPORT_OPTIONS = ["sse", "websocket", "websocket-cached", "auto"] as const;
const TRANSPORT_OPTIONS_COMPLETE: AllOf<Transport, typeof TRANSPORT_OPTIONS> = TRANSPORT_OPTIONS;

/** Copy of upstream `CACHE_WARMING_MODES` (not a root export); `AllOf` pins it to the type. */
const CACHE_WARMING_OPTIONS = ["off", "streaming", "idle"] as const;
const CACHE_WARMING_OPTIONS_COMPLETE: AllOf<CacheWarmingMode, typeof CACHE_WARMING_OPTIONS> =
  CACHE_WARMING_OPTIONS;

/** `SessionShareDestination` is not a root export; the settings type carries it. */
type SessionShareDestination = NonNullable<Settings["sessionShareDestination"]>;
const SHARE_DESTINATION_OPTIONS = ["auto", "gist", "radius"] as const;
const SHARE_DESTINATION_OPTIONS_COMPLETE: AllOf<
  SessionShareDestination,
  typeof SHARE_DESTINATION_OPTIONS
> = SHARE_DESTINATION_OPTIONS;

/** `CodemodeMode` is not a root export of the SDK; it is taken from the `Settings` type instead. */
type CodemodeMode = NonNullable<NonNullable<Settings["codemode"]>["mode"]>;
const CODEMODE_MODE_OPTIONS = ["on", "only"] as const;
const CODEMODE_MODE_OPTIONS_COMPLETE: AllOf<CodemodeMode, typeof CODEMODE_MODE_OPTIONS> =
  CODEMODE_MODE_OPTIONS;

/** `ThinkingLevel` is not a root export of the SDK; it is taken from the `Settings` type instead. */
type DefaultThinkingLevel = NonNullable<Settings["defaultThinkingLevel"]>;
export const DEFAULT_THINKING_LEVEL_OPTIONS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
const DEFAULT_THINKING_LEVEL_OPTIONS_COMPLETE: AllOf<
  DefaultThinkingLevel,
  typeof DEFAULT_THINKING_LEVEL_OPTIONS
> = DEFAULT_THINKING_LEVEL_OPTIONS;

export const QUEUE_MODE_OPTIONS = ["all", "one-at-a-time"] as const;
const QUEUE_MODE_OPTIONS_COMPLETE: AllOf<QueueMode, typeof QUEUE_MODE_OPTIONS> = QUEUE_MODE_OPTIONS;

/** The number stored at `key` (a dot path) in the merged settings, or undefined when it is not one. */
function storedNumber(sm: SettingsManager, key: string): number | undefined {
  const value = readSettingsPath(sm.getSettings(), key);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export const SETTINGS_ROWS: readonly SettingsRow[] = [
  {
    key: "transport",
    section: "Network",
    label: "Transport",
    kind: "enum",
    write: "setter",
    reflect: "session-setter",
    stage: "A",
    options: TRANSPORT_OPTIONS_COMPLETE,
    read: (sm) => sm.getTransport(),
    set: (sm, value) => sm.setTransport(value as Transport),
    apply: (session, value) => {
      session.agent.transport = value as Transport;
    },
  },
  {
    key: "cacheWarming",
    section: "Network",
    label: "Cache warming",
    kind: "enum",
    write: "setter",
    reflect: "session-setter",
    stage: "A",
    options: CACHE_WARMING_OPTIONS_COMPLETE,
    read: (sm) => sm.getCacheWarmingMode(),
    set: (sm, value) => sm.setCacheWarmingMode(value as CacheWarmingMode),
    apply: (session, value) => session.setCacheWarmingMode(value as CacheWarmingMode),
  },
  {
    key: "httpIdleTimeoutMs",
    section: "Network",
    label: "HTTP idle timeout (ms, 0 = none)",
    kind: "number",
    write: "setter",
    reflect: "next-request",
    stage: "A",
    read: (sm) => sm.getHttpIdleTimeoutMs(),
    set: (sm, value) => sm.setHttpIdleTimeoutMs(value),
  },
  {
    key: "images.blockImages",
    section: "Privacy",
    label: "Block images in chat context",
    kind: "boolean",
    write: "setter",
    reflect: "next-request",
    stage: "A",
    read: (sm) => sm.getBlockImages(),
    set: (sm, value) => sm.setBlockImages(value),
  },
  {
    key: "sessionShareDestination",
    section: "Privacy",
    label: "Share destination",
    kind: "enum",
    write: "setter",
    reflect: "next-request",
    stage: "B",
    options: SHARE_DESTINATION_OPTIONS_COMPLETE,
    read: (sm) => sm.getSessionShareDestination(),
    set: (sm, value) => sm.setSessionShareDestination(value as SessionShareDestination),
  },
  {
    key: "images.autoResize",
    section: "Images",
    label: "Resize large images",
    kind: "boolean",
    write: "setter",
    reflect: "rebuild",
    stage: "A",
    read: (sm) => sm.getImageAutoResize(),
    set: (sm, value) => sm.setImageAutoResize(value),
  },
  // These rows were copied from VS Code settings on every services build. settings.json is their
  // only source of truth now, and the pi CLI reads the same keys. `reflect` follows where pi v1.1.0
  // reads the value (source reading, not observed in a running window): the queue modes are pushed
  // into every live Agent by `apply`; the default provider, model and thinking level are read when a
  // session is created.
  // `defaultProvider` and `defaultModel` are one pair (model-pairs.ts): the snapshot leaves them out of
  // `rows` and the controller refuses a single-key write. They stay in this table so that refusal and
  // the pair's read can find them.
  {
    key: "defaultProvider",
    section: "General",
    label: "Default provider",
    kind: "string",
    write: "file-write",
    reflect: "next-session",
    stage: "A",
    read: (sm) => sm.getDefaultProvider(),
  },
  {
    key: "defaultModel",
    section: "General",
    label: "Default model",
    kind: "string",
    write: "file-write",
    reflect: "next-session",
    stage: "A",
    read: (sm) => sm.getDefaultModel(),
  },
  {
    key: "defaultThinkingLevel",
    section: "General",
    label: "Default thinking level",
    kind: "enum",
    write: "setter",
    reflect: "next-session",
    stage: "A",
    options: DEFAULT_THINKING_LEVEL_OPTIONS_COMPLETE,
    read: (sm) => sm.getDefaultThinkingLevel(),
    set: (sm, value) => sm.setDefaultThinkingLevel(value as DefaultThinkingLevel),
  },
  {
    key: "steeringMode",
    section: "General",
    label: "Steering mode",
    kind: "enum",
    write: "setter",
    reflect: "session-setter",
    stage: "A",
    options: QUEUE_MODE_OPTIONS_COMPLETE,
    read: (sm) => sm.getSteeringMode(),
    set: (sm, value) => sm.setSteeringMode(value as QueueMode),
    apply: (session, value) => {
      session.agent.steeringMode = value as QueueMode;
    },
  },
  {
    key: "followUpMode",
    section: "General",
    label: "Follow-up mode",
    kind: "enum",
    write: "setter",
    reflect: "session-setter",
    stage: "A",
    options: QUEUE_MODE_OPTIONS_COMPLETE,
    read: (sm) => sm.getFollowUpMode(),
    set: (sm, value) => sm.setFollowUpMode(value as QueueMode),
    apply: (session, value) => {
      session.agent.followUpMode = value as QueueMode;
    },
  },
  {
    key: "shellCommandPrefix",
    section: "General",
    label: "Shell command prefix",
    kind: "string",
    write: "setter",
    reflect: "rebuild",
    stage: "A",
    read: (sm) => sm.getShellCommandPrefix(),
    set: (sm, value) => sm.setShellCommandPrefix(value),
  },
  {
    key: "npmCommand",
    section: "General",
    label: "npm command (argv)",
    kind: "argv",
    write: "setter",
    reflect: "rebuild",
    stage: "A",
    read: (sm) => sm.getNpmCommand(),
    set: (sm, value) => sm.setNpmCommand(value),
  },
  {
    key: "collapseChangelog",
    section: "General",
    label: "Collapse extension update notices",
    kind: "boolean",
    write: "setter",
    reflect: "next-session",
    stage: "B",
    read: (sm) => sm.getCollapseChangelog(),
    set: (sm, value) => sm.setCollapseChangelog(value),
  },
  {
    key: "markdown.showLinkUrls",
    section: "General",
    label: "Show link URLs",
    kind: "boolean",
    write: "setter",
    reflect: "session-setter",
    stage: "B",
    read: (sm) => sm.getShowLinkUrls(),
    set: (sm, value) => sm.setShowLinkUrls(value),
  },
  {
    key: "notices.cacheMisses",
    section: "Notices",
    label: "Cache miss notices",
    kind: "boolean",
    write: "setter",
    reflect: "session-setter",
    stage: "B",
    read: (sm) => sm.getNotices().cacheMisses,
    set: (sm, value) => sm.setNotice("cacheMisses", value),
  },
  {
    key: "notices.cacheWarming",
    section: "Notices",
    label: "Cache warming cost notices",
    kind: "boolean",
    write: "setter",
    reflect: "session-setter",
    stage: "B",
    read: (sm) => sm.getNotices().cacheWarming,
    set: (sm, value) => sm.setNotice("cacheWarming", value),
  },
  {
    key: "notices.compactionCosts",
    section: "Notices",
    label: "Compaction cost notices",
    kind: "boolean",
    write: "setter",
    reflect: "session-setter",
    stage: "B",
    read: (sm) => sm.getNotices().compactionCosts,
    set: (sm, value) => sm.setNotice("compactionCosts", value),
  },
  {
    key: "notices.reasoningDrops",
    section: "Notices",
    label: "Reasoning drop notices",
    kind: "boolean",
    write: "setter",
    reflect: "session-setter",
    stage: "B",
    read: (sm) => sm.getNotices().reasoningDrops,
    set: (sm, value) => sm.setNotice("reasoningDrops", value),
  },
  {
    key: "extensions",
    section: "Tools & Extensions",
    label: "tool_search (built-in)",
    kind: "builtin-toggle",
    write: "setter",
    reflect: "rebuild",
    stage: "A",
    builtinName: "tool-search",
    toolName: "tool_search",
  },
  {
    key: "defaultTools",
    section: "Tools & Extensions",
    label: "Default tools",
    kind: "tool-list",
    write: "file-write",
    reflect: "open-session-add",
    stage: "A",
    read: (sm) => sm.getDefaultTools(),
  },
  {
    key: "codemode.mode",
    section: "Tools & Extensions",
    label: "Codemode mode",
    kind: "enum",
    write: "file-write",
    reflect: "next-request",
    stage: "B",
    options: CODEMODE_MODE_OPTIONS_COMPLETE,
    // The codemode extension reads any value but "only" as "on".
    read: (sm) => (sm.getSettings().codemode?.mode === "only" ? "only" : "on"),
  },
  {
    key: "codemode.inlineBudget",
    section: "Tools & Extensions",
    label: "Codemode inline budget (tokens)",
    kind: "number",
    write: "file-write",
    reflect: "next-request",
    stage: "B",
    // The codemode extension uses a finite number >= 0 and otherwise its own default.
    read: (sm) => {
      const budget = sm.getSettings().codemode?.inlineBudget;
      return typeof budget === "number" && Number.isFinite(budget) && budget >= 0
        ? budget
        : undefined;
    },
  },
  // The rows below have no upstream setter, so they are written to settings.json like the codemode
  // rows. `reflect` follows where the consumer reads the value (pi v1.1.0 source, not observed in a
  // running window): the compaction, branch summary and agent-retry values are read from the live
  // SettingsManager each time they are used; the provider timeout, provider retry count and WebSocket
  // timeout are read per request (sdk.ts `buildRequestOptions`); the provider retry delay cap and the
  // thinking budgets are handed to the Agent when a session is created. A trusted workspace's
  // .pi/settings.json can override each of them.
  {
    key: "compaction.enabled",
    section: "Compaction",
    label: "Auto-compaction",
    kind: "boolean",
    write: "setter",
    reflect: "next-request",
    stage: "A",
    read: (sm) => sm.getCompactionEnabled(),
    set: (sm, value) => sm.setCompactionEnabled(value),
  },
  {
    key: "compaction.reserveTokens",
    section: "Compaction",
    label: "Compaction reserve (tokens)",
    kind: "number",
    write: "file-write",
    reflect: "next-request",
    stage: "B",
    integer: true,
    // Shown even when invalid: pi's getter throws for anything but a non-negative safe integer.
    read: (sm) => storedNumber(sm, "compaction.reserveTokens"),
  },
  {
    key: "compaction.keepRecentTokens",
    section: "Compaction",
    label: "Compaction recent tokens kept",
    kind: "number",
    write: "file-write",
    reflect: "next-request",
    stage: "B",
    integer: true,
    read: (sm) => storedNumber(sm, "compaction.keepRecentTokens"),
  },
  {
    key: "branchSummary.reserveTokens",
    section: "Compaction",
    label: "Branch summary reserve (tokens)",
    kind: "number",
    write: "file-write",
    reflect: "next-request",
    stage: "B",
    integer: true,
    read: (sm) => storedNumber(sm, "branchSummary.reserveTokens"),
  },
  {
    key: "retry.enabled",
    section: "Retry",
    label: "Auto-retry",
    kind: "boolean",
    write: "setter",
    reflect: "next-request",
    stage: "A",
    read: (sm) => sm.getRetryEnabled(),
    set: (sm, value) => sm.setRetryEnabled(value),
  },
  {
    key: "retry.maxRetries",
    section: "Retry",
    label: "Agent retries (max)",
    kind: "number",
    write: "file-write",
    reflect: "next-request",
    stage: "B",
    integer: true,
    read: (sm) => storedNumber(sm, "retry.maxRetries"),
  },
  {
    key: "retry.baseDelayMs",
    section: "Retry",
    label: "Agent retry base delay (ms)",
    kind: "number",
    write: "file-write",
    reflect: "next-request",
    stage: "B",
    integer: true,
    read: (sm) => storedNumber(sm, "retry.baseDelayMs"),
  },
  {
    key: "retry.maxAgentDelayMs",
    section: "Retry",
    label: "Agent retry max delay (ms)",
    kind: "number",
    write: "file-write",
    reflect: "next-request",
    stage: "B",
    integer: true,
    read: (sm) => storedNumber(sm, "retry.maxAgentDelayMs"),
  },
  {
    key: "retry.provider.timeoutMs",
    section: "Retry",
    label: "Provider request timeout (ms)",
    kind: "number",
    write: "file-write",
    reflect: "next-request",
    stage: "B",
    integer: true,
    // The value goes to the provider SDK as it is, so 0 would time every request out at once.
    min: 1,
    read: (sm) => storedNumber(sm, "retry.provider.timeoutMs"),
  },
  {
    key: "retry.provider.maxRetries",
    section: "Retry",
    label: "Provider retries (max)",
    kind: "number",
    write: "file-write",
    reflect: "next-request",
    stage: "B",
    integer: true,
    read: (sm) => storedNumber(sm, "retry.provider.maxRetries"),
  },
  {
    key: "retry.provider.maxRetryDelayMs",
    section: "Retry",
    label: "Provider max retry delay (ms, 0 = no limit)",
    kind: "number",
    write: "file-write",
    reflect: "next-session",
    stage: "B",
    integer: true,
    read: (sm) => storedNumber(sm, "retry.provider.maxRetryDelayMs"),
  },
  {
    key: "websocketConnectTimeoutMs",
    section: "Network",
    label: "WebSocket connect timeout (ms, 0 = none)",
    kind: "number",
    write: "file-write",
    reflect: "next-request",
    stage: "B",
    integer: true,
    // pi also reads the string "disabled" as 0; the field shows only a stored number.
    read: (sm) => storedNumber(sm, "websocketConnectTimeoutMs"),
  },
  {
    key: "thinkingBudgets.minimal",
    section: "Thinking budgets",
    label: "Thinking budget: minimal (tokens)",
    kind: "number",
    write: "file-write",
    reflect: "next-session",
    stage: "B",
    integer: true,
    read: (sm) => storedNumber(sm, "thinkingBudgets.minimal"),
  },
  {
    key: "thinkingBudgets.low",
    section: "Thinking budgets",
    label: "Thinking budget: low (tokens)",
    kind: "number",
    write: "file-write",
    reflect: "next-session",
    stage: "B",
    integer: true,
    read: (sm) => storedNumber(sm, "thinkingBudgets.low"),
  },
  {
    key: "thinkingBudgets.medium",
    section: "Thinking budgets",
    label: "Thinking budget: medium (tokens)",
    kind: "number",
    write: "file-write",
    reflect: "next-session",
    stage: "B",
    integer: true,
    read: (sm) => storedNumber(sm, "thinkingBudgets.medium"),
  },
  {
    key: "thinkingBudgets.high",
    section: "Thinking budgets",
    label: "Thinking budget: high (tokens)",
    kind: "number",
    write: "file-write",
    reflect: "next-session",
    stage: "B",
    integer: true,
    read: (sm) => storedNumber(sm, "thinkingBudgets.high"),
  },
  {
    key: "modelThinkingLevels",
    section: "Models",
    label: "Default thinking level per model",
    kind: "model-map",
    write: "setter",
    reflect: "session-setter",
    stage: "A",
  },
];

/** Value at a dot path of a settings object, or undefined when any segment is missing. */
export function readSettingsPath(settings: Settings, key: string): unknown {
  let value: unknown = settings;
  for (const segment of key.split(".")) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}
