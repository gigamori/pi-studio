/**
 * Settings panel host side: reads and writes the rows of rows.ts against settings.json.
 *
 * The controller only reads the row table; behaviour per `kind` comes from registered handlers,
 * so adding a row of an existing kind needs no change here.
 *
 * Setter writes follow one sequence (`runSetterWrite`):
 *   1. The write target is the live services' SettingsManager (`host.writeTarget()`).
 *   2. Errors already queued on it are drained first, so the outcome reports only this write
 *      (project-layer read errors among them are dropped, see `drainPriorErrors`);
 *      then `reload()` waits for pending writes and re-reads the files, picking up values the
 *      pi CLI or a hand edit wrote since the last load (a setter persists whole fields from
 *      memory, so a stale map or list would otherwise overwrite them). The reload's errors
 *      are drained and split by scope, as in step 6. An error of the global layer fails the
 *      write here, before the setter runs: a corrupt or locked global file makes `reload()`
 *      keep the values it already holds, and a setter would change those in memory and then
 *      skip its save, leaving a value in the live SettingsManager that no file holds.
 *   3. The base value is taken from the global layer, never from the merged value.
 *   4. The setter writes the global layer.
 *   5. `flush()`.
 *   6. `drainErrors()`, split by scope. An error of the global layer fails the write (here it
 *      is a failure of the queued save itself, such as a lock taken after step 2; the in-memory
 *      value is not rolled back then). An error of the project layer does not fail it: nothing
 *      is written to that layer, so such an error is a failed read, and the global write has
 *      gone through. The outcome is then a success carrying the project errors of steps 2 and
 *      6 as `layerWarnings`.
 *   7. Every other SettingsManager instance a live session holds (sessions of an older services
 *      build keep their own) is reloaded, so all tabs read the new value. This also runs for a
 *      success with warnings.
 *   8. `host.afterSettingsWrite` runs (a failure there is a warning).
 * Nothing is written to the project layer.
 *
 * File writes (`runFileWrite`, used by the `tool-list` row and the `file-write` scalar rows)
 * have no setter to call, so they take their own sequence: refuse before writing only on a global
 * layer read error, write the one key under the CLI's lock, reload and require the SettingsManager
 * to read back what was written, then reload every other instance. A project layer read error
 * becomes a warning on the written result.
 *
 * VS Code setting rows (the `pi.*` keys of the manifest, vscode-rows.ts) are not settings.json
 * rows and take none of the sequences above (`writeVscodeRow`). The write is checked against the
 * row's manifest type and constraints, then handed to the host (`vscodeUpdate`), which stores it at
 * the Global target. A row the requesting surface may not edit is refused here; leaving the
 * control out of the WebView is not what holds the line. The key is the full VS Code key
 * (`pi.subagent.enabled`) everywhere in this module; the host alone strips the `pi.` for
 * `getConfiguration("pi")`.
 *
 * The snapshot lists these rows apart from the settings.json rows (`vscodeRows`). Each carries the
 * value in effect, the workspace value that overrides the user's (never for a machine-scoped row,
 * whose workspace value VS Code ignores) and a class that says when a change takes effect
 * (`vscodeReflectOf`). A VS Code setting that cannot be read costs its own row only.
 *
 * The snapshot is built for one kind of surface (`SettingsSurface`), and each VS Code row says
 * whether that surface may edit it and whether it gets an Open setting button. One function decides
 * what a surface may edit (`vscodeEditBlock`), for the snapshot, for a write, and for opening a
 * setting (`canOpenVscodeSetting`), so what a surface is shown is what the host then accepts. A
 * page may not edit the sixteen guard settings (`GUARD_SETTING_KEYS`) or the Browser Access
 * settings (`pi.browserAccess.*`); a face of VS Code may. In a
 * remote window (`vscodeRemoteWindow`) neither edits a machine-scoped setting: what a write to the
 * Global target does to such a setting there is not known, so the panel leaves it to the VS Code
 * settings, where a face gets the Open setting button.
 *
 * The keys that name a model (the default model, shell review, the taskflow router and the three
 * child session levels) are grouped into model pairs (model-pairs.ts). The snapshot lists a pair as
 * one entry of `modelPairs` and leaves its keys out of `rows` and `vscodeRows`; a pair is written
 * as a whole under `modelPair:<id>` (model-pair-controller.ts). A write that names one key of a
 * pair is refused as `invalid` on every surface and in every window, before any other check: a
 * pair is never written half at a time by the panel.
 */

import type { Api, Model } from "@earendil-works/pi-ai";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { DecisionRole, DecisionServerConfig } from "@gigamori/pi-decision-models";
import { GUARD_SETTING_KEYS, type ToggleInspection } from "../workspace-toggle-notice.ts";
import {
  DECISION_MODELS_ROLES_SETTING,
  DECISION_MODELS_SERVERS_SETTING,
} from "../extensions/decision-models-settings.ts";
import {
  DECISION_ROLE_KEY_PREFIX,
  type DecisionClassifier,
  type DecisionModelsView,
  viewDecisionModels,
  writeDecisionRole,
} from "./decision-models-controller.ts";
import { type ModelPairView, viewModelPair, writeModelPair } from "./model-pair-controller.ts";
import {
  MODEL_PAIR_KEY_PREFIX,
  MODEL_PAIRS,
  findModelPairByKey,
  modelPairOfSettingKey,
} from "./model-pairs.ts";
import {
  CURRENT_SETTINGS_STAGE,
  type ArgvSetterRow,
  type BooleanSetterRow,
  type BuiltinToggleRow,
  type EnumFileWriteRow,
  type EnumSetterRow,
  type ModelMapRow,
  type NumberFileWriteRow,
  type NumberSetterRow,
  type SettingsReflect,
  type SettingsRow,
  type SettingsRowKind,
  type SettingsSection,
  type SettingsSessionPort,
  type StringFileWriteRow,
  type StringSetterRow,
  type ToolListRow,
  readSettingsPath,
  SETTINGS_ROWS,
  stageIncludes,
} from "./rows.ts";
import {
  DELETE_SETTING,
  SettingsFileWriteError,
  writeGlobalSettingsKey,
} from "./settings-file-write.ts";
import {
  BROWSER_ACCESS_PREFIX,
  isMachineScoped,
  type VscodeReflect,
  type VscodeRow,
  type VscodeRowReadOnlyReason,
  type VscodeWorkspaceOverride,
  vscodeReflectOf,
  vscodeWorkspaceOverride,
  workspaceCanOverride,
} from "./vscode-rows.ts";

type SettingsErrorRecord = ReturnType<SettingsManager["drainErrors"]>[number];

/** What `WorkspaceConfiguration.inspect` returns for one VS Code setting; the layers the panel reads. */
export type VscodeInspection = ToggleInspection;

/**
 * The kind of surface a write came from: a face of VS Code, or a browser page. Their rights over
 * VS Code rows differ (`vscodeEditBlock`).
 */
export type SettingsSurface = "vscode" | "page";

export interface SettingsPanelHost {
  /** The SettingsManager of the live services build; undefined before the first build. */
  writeTarget(): SettingsManager | undefined;
  /** Every live session (all tabs). */
  liveSessions(): readonly SettingsSessionPort[];
  /** Directory holding the global settings.json (`getAgentDir()` in production). */
  agentDir(): string;
  /** Tool names the live session knows, for warnings on `tool-list` rows. */
  knownToolNames?(): readonly string[];
  /**
   * The value in effect of a VS Code setting by its full key (`pi.codemode.enabled`):
   * `getConfiguration("pi").get` of the key without the `pi.`. The VS Code setting views take
   * their value from here; a host without VS Code leaves it out and such a row has no value.
   */
  vscodeSetting?(key: string): unknown;
  /**
   * `WorkspaceConfiguration.inspect` of a `pi.*` VS Code setting by its full key
   * (`pi.subagent.enabled`). The snapshot and a write read it to tell whether a workspace value
   * overrides the user's; a host without VS Code leaves it out and no override is reported.
   */
  vscodeInspect?(key: string): VscodeInspection | undefined;
  /**
   * Store a `pi.*` VS Code setting at the Global target by its full key (`pi.subagent.enabled`);
   * `undefined` clears the Global value. The host strips the `pi.` for `getConfiguration("pi")` and
   * rejects when VS Code does not save it. A host without VS Code leaves it out, and a write of a
   * VS Code row then fails as `unavailable`.
   */
  vscodeUpdate?(key: string, value: unknown): Promise<void>;
  /**
   * Runs after a write of a settings.json row succeeded (a setter or a file write), with the row
   * key, once every other SettingsManager instance was reloaded. A host that leaves it out does
   * nothing; a value shown by an open session then changes at that session's next refresh. A
   * rejection does not fail the write.
   */
  afterSettingsWrite?(key: string): void | Promise<void>;
  /** Runs after a VS Code setting was saved or cleared, with its full key. */
  afterVscodeWrite?(key: string): void | Promise<void>;
  /**
   * Whether `/reload` rebuilds the services when this `pi.*` VS Code setting (full key) changed,
   * which is when the setting is one of the keys the reload compares. A host without VS Code
   * leaves it out and no setting counts as one.
   */
  vscodeRebuildsServices?(key: string): boolean;
  /**
   * Whether this is a remote window (`vscode.env.remoteName` is set), asked at each use. A host that
   * leaves it out, or has no VS Code, counts as a local window.
   */
  vscodeRemoteWindow?(): boolean;
  /**
   * The model, only while the current credentials give it (the model picker's availability rule).
   * A pair write and the pair view check a model with it; a host that leaves it out fails a set of
   * a pair as `unavailable` and shows no verdict on whether a saved pair is usable.
   */
  findSettingsModel?(provider: string, modelId: string): Model<Api> | undefined;
  /**
   * The decision models (classifiers) the host's registry lists with the current credentials. The
   * decision models section and a write of a use check a model with it; a host that leaves it out
   * shows no verdict and fails a set of a use as `unavailable`.
   */
  decisionClassifiers?(): Promise<readonly DecisionClassifier[]>;
  /**
   * The decision servers the user's models.json declares now (classifier entries on the System One
   * API). A host that leaves it out lists none, so the section shows only `pi.decisionModels.servers`.
   */
  decisionServersInModelsJson?(): readonly DecisionServerConfig[];
  /**
   * Add a decision server of `pi.decisionModels.servers` to models.json as classifier entries, after
   * the user confirmed; the file is written first and the caller removes the setting entry after.
   * A host without models.json leaves it out, and the section offers no move.
   */
  addDecisionServerToModelsJson?(
    server: DecisionServerConfig,
  ): Promise<{ ok: true; created: boolean; addedKey: boolean } | { ok: false; message: string }>;
  /**
   * Runs after a write of the `defaultTools` row succeeded: activates the names the list added in
   * the open sessions and returns the names that became active in at least one of them. A host
   * that leaves it out activates nothing; the row then takes effect as it did before (new sessions,
   * `/reload`). A rejection does not fail the write.
   */
  applyDefaultTools?(): Promise<string[]>;
}

export interface SettingsErrorView {
  scope: string;
  path?: string;
  message: string;
}

export type SettingsFailureReason =
  | "no-session"
  | "unknown-key"
  | "readonly"
  | "stage"
  | "invalid"
  | "write-failed"
  | "locked"
  | "corrupt"
  | "not-object"
  | "verify-failed"
  | "unavailable"
  | "unsupported-level";

export type SettingsWriteOutcome =
  | {
      ok: true;
      key: string;
      /** Absent for a VS Code row, whose timing is none of the four values of a settings.json row. */
      reflect?: SettingsReflect;
      /**
       * Errors queued on the target before this write, by other writers. Not failures. Read
       * errors of the project layer are not listed: a file that is still unreadable is reported
       * by this write's own reload (`layerWarnings`).
       */
      priorErrors: SettingsErrorView[];
      warnings: string[];
      /**
       * Read errors of the project layer found while this write reloaded the files. The global
       * write went through; the unreadable project file may still decide the row. Absent when
       * there were none.
       */
      layerWarnings?: SettingsErrorView[];
      /**
       * The `defaultTools` row only: the tool names the write made active in open sessions (the
       * host's `applyDefaultTools`). Absent when the host has no such hook or the hook failed; it
       * can be empty.
       */
      activated?: string[];
    }
  | {
      ok: false;
      key: string;
      reason: SettingsFailureReason;
      message: string;
      errors: SettingsErrorView[];
      /** For `readonly` failures: the VS Code setting that owns the key. */
      vscodeKey?: string;
    };

export type SettingsOrigin = "global" | "project" | "default";

export interface SettingsRowView {
  key: string;
  section: SettingsSection;
  label: string;
  kind: SettingsRowKind;
  write: SettingsRow["write"];
  reflect: SettingsReflect;
  /** Effective value (the getter), merged across layers. */
  value: unknown;
  globalValue: unknown;
  projectValue: unknown;
  origin: SettingsOrigin;
  /** A trusted project setting decides this row; a global edit does not take effect here. */
  projectOverride: boolean;
  options?: readonly string[];
  builtinName?: string;
  toolName?: string;
  /** For `builtin-toggle` rows: whether the global layer leaves the built-in enabled. */
  enabled?: boolean;
  /**
   * For `builtin-toggle` rows: a `!` entry in the global `extensions` list decides, or may decide,
   * so `enabled` need not match what the pi CLI resolves. Writing a `+` or `-` entry settles it.
   */
  globalPatternOverride?: boolean;
}

/**
 * Why a surface may not edit a VS Code row: a reason of the row, which holds on every surface, a
 * rule of the window, which holds on every surface in it, or a rule of that surface.
 * - `remote-machine`: the window is a remote one and the row is `machine`-scoped.
 * - `page-guard`: the row is one of the guard settings (`GUARD_SETTING_KEYS`) and a page asked.
 * - `page-browser-access`: the row is a Browser Access setting (`pi.browserAccess.*`) and a page
 *   asked.
 */
export type VscodeSurfaceReadOnlyReason =
  | VscodeRowReadOnlyReason
  | "remote-machine"
  | "page-guard"
  | "page-browser-access";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * A VS Code setting row as the panel shows it to one surface: the manifest row, what VS Code holds
 * now, and what that surface may do with the row. `readOnlyReason` is the surface's own reason
 * (`vscodeEditBlock`), which is the manifest row's when no rule of the surface adds one.
 */
export type VscodeRowView = DistributiveOmit<VscodeRow, "readOnlyReason"> & {
  /** Why this surface may not edit the row; `null` when it may. */
  readOnlyReason: VscodeSurfaceReadOnlyReason | null;
  /** What `getConfiguration("pi").get` returns: the value in effect. */
  value: unknown;
  /** The workspace value that overrides the user value; never set for a machine-scoped row. */
  workspaceOverride?: VscodeWorkspaceOverride;
  reflect: VscodeReflect;
  /** Why `value` or `workspaceOverride` could not be read. */
  readError?: string;
  /** The surface may write and reset the row (`readOnlyReason` is `null`). */
  editable: boolean;
  /** The surface shows an Open setting button for the row (`settings_open_vscode`). */
  openInVscode: boolean;
};

export interface SettingsSnapshot {
  /** The settings.json rows. */
  rows: SettingsRowView[];
  /** The `pi.*` VS Code setting rows of the manifest, in manifest order. */
  vscodeRows: VscodeRowView[];
  /** The model pairs, in table order, each for the surface the snapshot is built for. */
  modelPairs: ModelPairView[];
  /** The decision models section; absent when the controller has no row for `pi.decisionModels.roles`. */
  decisionModels?: DecisionModelsView;
  projectTrusted: boolean;
  /** Errors recorded while re-reading the files (corrupt JSON, lock timeout). */
  loadErrors: SettingsErrorView[];
}

export type ToolListEdit =
  | { op: "add"; entry: string }
  | { op: "remove"; entry: string }
  | { op: "reset" }
  | { op: "replace"; entries: readonly string[] };

export type SettingsWriteRequest =
  | { kind: "value"; value: unknown }
  /**
   * Remove the key from the global settings.json, so pi's default applies again (number rows), or
   * clear the Global value of a VS Code setting (every editable VS Code row).
   */
  | { kind: "reset" }
  | { kind: "toggle"; enabled: boolean }
  | { kind: "tool-list"; edit: ToolListEdit }
  | { kind: "model-map"; verb: "set" | "clear"; provider: string; modelId: string; level?: string }
  /**
   * Write or clear a whole model pair, under the key `modelPair:<id>`. `thinking` is for the pairs
   * that have a thinking key.
   */
  | { kind: "model-pair"; verb: "set"; provider: string; modelId: string; thinking?: string }
  | { kind: "model-pair"; verb: "clear" }
  /** Bind or clear one use of a decision model, under the key `decisionRole:<id>`. */
  | { kind: "decision-role"; verb: "set"; provider: string; modelId: string }
  | { kind: "decision-role"; verb: "clear" };

/** Per-call ports for writes that act on the requesting surface's session. */
export interface SettingsWriteContext {
  origin?: unknown;
  /**
   * The kind of surface that sent the write. Absent counts as `page`, so a caller that does not
   * say is held to the stricter rules.
   */
  surface?: SettingsSurface;
}

export interface KindHandler<R extends SettingsRow = SettingsRow> {
  write(
    controller: SettingsPanelController,
    row: R,
    request: SettingsWriteRequest,
    context: SettingsWriteContext,
  ): Promise<SettingsWriteOutcome>;
  /** Extra fields of the row view; the default view covers value, layers and origin. */
  view?(row: R, sm: SettingsManager): Partial<SettingsRowView>;
}

export function toErrorView(error: SettingsErrorRecord): SettingsErrorView {
  return {
    scope: error.scope,
    ...(error.path ? { path: error.path } : {}),
    message: error.error.message,
  };
}

/**
 * Split errors by whether they stop a write to the global layer. Nothing here writes the project
 * layer, so a project error is a failed read of `.pi/settings.json` and only warns; every other
 * error (global, or any scope not known to be harmless) blocks.
 */
function splitByLayer(errors: readonly SettingsErrorView[]): {
  blocking: SettingsErrorView[];
  layerWarnings: SettingsErrorView[];
} {
  return {
    blocking: errors.filter((error) => error.scope !== "project"),
    layerWarnings: errors.filter((error) => error.scope === "project"),
  };
}

/**
 * Drain what was queued before this write began, as "earlier failures of other writers". A
 * project-layer entry is never a failed write (nothing writes that layer), only a failed read
 * recorded when the settings were loaded; the write's own reload reports the file again if it is
 * still unreadable, so it is left out here.
 */
function drainPriorErrors(target: SettingsManager): SettingsErrorView[] {
  return target
    .drainErrors()
    .map(toErrorView)
    .filter((error) => error.scope !== "project");
}

/** The same unreadable file is reported by every reload of a write; list it once. */
export function mergeLayerWarnings(...lists: readonly SettingsErrorView[][]): SettingsErrorView[] {
  const seen = new Set<string>();
  const merged: SettingsErrorView[] = [];
  for (const warning of lists.flat()) {
    const id = JSON.stringify([warning.scope, warning.path ?? "", warning.message]);
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(warning);
  }
  return merged;
}

export function failure(
  key: string,
  reason: SettingsFailureReason,
  message: string,
  errors: SettingsErrorView[] = [],
): SettingsWriteOutcome {
  return { ok: false, key, reason, message, errors };
}

/** Step 7: reload every other SettingsManager a live session holds. */
export async function reloadOtherInstances(
  host: SettingsPanelHost,
  target: SettingsManager,
): Promise<void> {
  const others = new Set<SettingsManager>();
  for (const session of host.liveSessions()) {
    if (session.settingsManager !== target) others.add(session.settingsManager);
  }
  for (const sm of others) {
    await sm.reload();
    // Nothing reads the errors of an older instance, so a reload would leave them queued.
    sm.drainErrors();
  }
}

/** Runs the host's `afterSettingsWrite`; a failure is a warning, not a failed write. */
async function runAfterSettingsWrite(host: SettingsPanelHost, key: string): Promise<string[]> {
  try {
    await host.afterSettingsWrite?.(key);
    return [];
  } catch (error) {
    return [`Saved, but applying it failed: ${errorText(error)}`];
  }
}

/** Steps 1-7 for a setter write. `mutate` runs steps 3 and 4 on the reloaded target. */
export async function runSetterWrite(
  host: SettingsPanelHost,
  key: string,
  reflect: SettingsReflect,
  mutate: (sm: SettingsManager) => void,
): Promise<SettingsWriteOutcome> {
  const target = host.writeTarget();
  if (!target) return failure(key, "no-session", "Settings are not loaded yet (no session).");
  const priorErrors = drainPriorErrors(target);
  await target.reload();
  const loadErrors = target.drainErrors().map(toErrorView);
  const loaded = splitByLayer(loadErrors);
  if (loaded.blocking.length > 0) {
    return failure(
      key,
      "write-failed",
      `settings.json was not written: ${loaded.blocking.map((e) => e.message).join("; ")}`,
      loadErrors,
    );
  }
  try {
    mutate(target);
  } catch (error) {
    await target.flush();
    return failure(key, "invalid", error instanceof Error ? error.message : String(error), [
      ...loadErrors,
      ...target.drainErrors().map(toErrorView),
    ]);
  }
  await target.flush();
  const errors = target.drainErrors().map(toErrorView);
  const written = splitByLayer(errors);
  if (written.blocking.length > 0) {
    return failure(
      key,
      "write-failed",
      `settings.json was not written: ${written.blocking.map((e) => e.message).join("; ")}`,
      [...loadErrors, ...errors],
    );
  }
  await reloadOtherInstances(host, target);
  const layerWarnings = mergeLayerWarnings(loaded.layerWarnings, written.layerWarnings);
  return {
    ok: true,
    key,
    reflect,
    priorErrors,
    warnings: await runAfterSettingsWrite(host, key),
    ...(layerWarnings.length > 0 ? { layerWarnings } : {}),
  };
}

function originOf(globalValue: unknown, projectValue: unknown): SettingsOrigin {
  if (projectValue !== undefined) return "project";
  if (globalValue !== undefined) return "global";
  return "default";
}

function builtinPatterns(name: string): string[] {
  return [`+builtin:${name}`, `-builtin:${name}`, `!builtin:${name}`];
}

/** Characters that make a `!` entry a glob, which the panel cannot evaluate against a built-in. */
const GLOB_CHARACTERS = /[*?[\]{}()]/;

/**
 * What the global `extensions` list says about a built-in, in the order the pi CLI resolves it
 * (`isEnabledByOverrides`): an exact `-` entry switches it off and beats an exact `+` entry, which
 * switches it on and beats every `!` entry. With neither, an exact `!` entry switches it off, and
 * a `!` glob may. The panel does not evaluate a glob, so `patternOverride` marks that case and
 * `enabled` is then only the answer without it.
 */
function globalBuiltinState(
  extensions: readonly string[],
  name: string,
): { enabled: boolean; patternOverride: boolean } {
  if (extensions.includes(`-builtin:${name}`)) return { enabled: false, patternOverride: false };
  if (extensions.includes(`+builtin:${name}`)) return { enabled: true, patternOverride: false };
  if (extensions.includes(`!builtin:${name}`)) return { enabled: false, patternOverride: true };
  const glob = extensions.some((entry) => entry.startsWith("!") && GLOB_CHARACTERS.test(entry));
  return { enabled: true, patternOverride: glob };
}

function projectDecidesBuiltin(extensions: readonly string[], name: string): boolean {
  const exact = builtinPatterns(name);
  return extensions.some(
    (entry) => exact.includes(entry) || (entry.startsWith("!") && GLOB_CHARACTERS.test(entry)),
  );
}

/**
 * The write procedure of a key with no upstream setter, written to the global settings.json at the
 * dot path `row.key` under the same lock the CLI takes. `transform` computes the next value from
 * the value in the file, read under that lock; it may throw a `SettingsFileWriteError`.
 * `warningsFor` turns the value now in the file into the warnings of a successful write.
 */
export async function runFileWrite(
  host: SettingsPanelHost,
  row: { key: string; reflect: SettingsReflect },
  transform: (current: unknown) => unknown,
  warningsFor: (written: unknown) => string[] = () => [],
): Promise<SettingsWriteOutcome> {
  const target = host.writeTarget();
  if (!target) return failure(row.key, "no-session", "Settings are not loaded yet (no session).");
  const priorErrors = drainPriorErrors(target);
  await target.reload();
  const loadErrors = target.drainErrors().map(toErrorView);
  const loaded = splitByLayer(loadErrors);
  if (loaded.blocking.length > 0) {
    return failure(
      row.key,
      "write-failed",
      loaded.blocking.map((e) => e.message).join("; "),
      loadErrors,
    );
  }

  let written: unknown;
  try {
    written = writeGlobalSettingsKey(host.agentDir(), row.key, transform).after;
  } catch (error) {
    if (error instanceof SettingsFileWriteError) {
      const reason =
        error.reason === "locked" || error.reason === "corrupt" || error.reason === "not-object"
          ? error.reason
          : "write-failed";
      return failure(row.key, reason, error.message);
    }
    throw error;
  }

  await target.reload();
  const verifyErrors = target.drainErrors().map(toErrorView);
  const verified = splitByLayer(verifyErrors);
  const nowGlobal = readSettingsPath(target.getGlobalSettings(), row.key);
  if (verified.blocking.length > 0 || JSON.stringify(nowGlobal) !== JSON.stringify(written)) {
    return failure(
      row.key,
      "verify-failed",
      `Wrote ${row.key} but SettingsManager reads ${JSON.stringify(nowGlobal)} from the global ` +
        `settings; the settings path may differ (agent dir ${host.agentDir()}).`,
      verifyErrors,
    );
  }
  await reloadOtherInstances(host, target);
  const layerWarnings = mergeLayerWarnings(loaded.layerWarnings, verified.layerWarnings);
  return {
    ok: true,
    key: row.key,
    reflect: row.reflect,
    priorErrors,
    warnings: [...warningsFor(written), ...(await runAfterSettingsWrite(host, row.key))],
    ...(layerWarnings.length > 0 ? { layerWarnings } : {}),
  };
}

type ScalarRow =
  | EnumSetterRow
  | EnumFileWriteRow
  | NumberSetterRow
  | NumberFileWriteRow
  | BooleanSetterRow
  | StringSetterRow
  | StringFileWriteRow
  | ArgvSetterRow;

function validateScalar(
  row: ScalarRow,
  value: unknown,
): { ok: true; value: unknown } | { ok: false; message: string } {
  switch (row.kind) {
    case "enum":
      return typeof value === "string" && row.options.includes(value)
        ? { ok: true, value }
        : { ok: false, message: `${row.key} must be one of: ${row.options.join(", ")}` };
    case "number": {
      const integer = row.write === "file-write" && row.integer === true;
      const min = row.write === "file-write" ? (row.min ?? 0) : 0;
      return typeof value === "number" &&
        Number.isFinite(value) &&
        value >= min &&
        (!integer || Number.isSafeInteger(value))
        ? { ok: true, value }
        : {
            ok: false,
            message: `${row.key} must be a ${integer ? "whole number" : "number"} >= ${min}`,
          };
    }
    case "boolean":
      return typeof value === "boolean"
        ? { ok: true, value }
        : { ok: false, message: `${row.key} must be true or false` };
    case "string":
      if (value === null || value === undefined || value === "")
        return { ok: true, value: undefined };
      return typeof value === "string"
        ? { ok: true, value }
        : { ok: false, message: `${row.key} must be a string` };
    case "argv":
      if (value === null || value === undefined) return { ok: true, value: undefined };
      if (
        Array.isArray(value) &&
        value.every((part) => typeof part === "string" && part.length > 0)
      ) {
        return { ok: true, value: value.length === 0 ? undefined : [...value] };
      }
      return { ok: false, message: `${row.key} must be a list of non-empty strings` };
  }
}

const scalarHandler: KindHandler<ScalarRow> = {
  async write(controller, row, request) {
    if (request.kind === "reset") {
      if (row.kind !== "number") {
        return failure(row.key, "invalid", `${row.key} cannot be reset to its default`);
      }
      return runFileWrite(controller.host, row, () => DELETE_SETTING);
    }
    if (request.kind !== "value") {
      return failure(row.key, "invalid", `${row.key} takes a value`);
    }
    const checked = validateScalar(row, request.value);
    if (!checked.ok) return failure(row.key, "invalid", checked.message);
    if (row.write === "file-write") {
      return runFileWrite(controller.host, row, () =>
        checked.value === undefined ? DELETE_SETTING : checked.value,
      );
    }
    const outcome = await runSetterWrite(controller.host, row.key, row.reflect, (sm) =>
      (row.set as (sm: SettingsManager, value: unknown) => void)(sm, checked.value),
    );
    if (outcome.ok && row.kind === "enum" && row.apply) {
      for (const session of controller.host.liveSessions()) {
        row.apply(session, checked.value as string);
      }
    }
    return outcome;
  },
};

const builtinToggleHandler: KindHandler<BuiltinToggleRow> = {
  async write(controller, row, request) {
    if (request.kind !== "toggle") {
      return failure(row.key, "invalid", `${row.label} takes enabled: true or false`);
    }
    const own = new Set(builtinPatterns(row.builtinName));
    const decision = `${request.enabled ? "+" : "-"}builtin:${row.builtinName}`;
    return runSetterWrite(controller.host, row.key, row.reflect, (sm) => {
      const base = sm.getGlobalSettings().extensions ?? [];
      sm.setExtensionPaths([...base.filter((entry) => !own.has(entry)), decision]);
    });
  },
  view(row, sm) {
    const globalExtensions = sm.getGlobalSettings().extensions ?? [];
    const projectExtensions = sm.getProjectSettings().extensions ?? [];
    const global = globalBuiltinState(globalExtensions, row.builtinName);
    return {
      builtinName: row.builtinName,
      toolName: row.toolName,
      enabled: global.enabled,
      globalPatternOverride: global.patternOverride,
      projectOverride: projectDecidesBuiltin(projectExtensions, row.builtinName),
      globalValue: globalExtensions,
      projectValue: projectExtensions.length > 0 ? projectExtensions : undefined,
    };
  },
};

function applyToolListEdit(current: unknown, edit: ToolListEdit): unknown {
  if (edit.op === "reset") return DELETE_SETTING;
  if (edit.op === "replace") return [...edit.entries];
  const list: unknown[] = current === undefined ? [] : (current as unknown[]);
  if (edit.op === "add") return list.includes(edit.entry) ? list : [...list, edit.entry];
  return list.filter((entry) => entry !== edit.entry);
}

function validToolEntry(entry: unknown): entry is string {
  return (
    typeof entry === "string" &&
    entry.trim() === entry &&
    entry.length > 0 &&
    entry !== "+" &&
    entry !== "-"
  );
}

function toolListWarnings(
  entries: readonly string[],
  known: readonly string[] | undefined,
): string[] {
  if (!known) return [];
  const names = new Set(known);
  return entries
    .map((entry) => (entry.startsWith("+") || entry.startsWith("-") ? entry.slice(1) : entry))
    .filter((name) => !name.includes("*") && !names.has(name))
    .map((name) => `No loaded tool is named "${name}"; it is kept as written.`);
}

const toolListHandler: KindHandler<ToolListRow> = {
  async write(controller, row, request) {
    if (request.kind !== "tool-list") {
      return failure(row.key, "invalid", `${row.key} takes a list edit`);
    }
    const edit = request.edit;
    const entries = edit.op === "replace" ? edit.entries : edit.op === "reset" ? [] : [edit.entry];
    if (!entries.every(validToolEntry)) {
      return failure(row.key, "invalid", `${row.key} entries must be non-empty tool names`);
    }
    const host = controller.host;
    const outcome = await runFileWrite(
      host,
      row,
      (current) => {
        if (current !== undefined && !Array.isArray(current)) {
          throw new SettingsFileWriteError(
            "not-object",
            `${row.key} in settings.json is not a list; edit it by hand`,
          );
        }
        return applyToolListEdit(current, edit);
      },
      (written) =>
        Array.isArray(written)
          ? toolListWarnings(written as string[], host.knownToolNames?.())
          : [],
    );
    if (!outcome.ok || !host.applyDefaultTools) return outcome;
    // The list is saved by now; a session that cannot take the new names must not turn that into a
    // failed write.
    try {
      return { ...outcome, activated: await host.applyDefaultTools() };
    } catch (error) {
      console.warn(
        `[pi-studio] default tools: activating in open sessions failed after the write: ${errorText(error)}`,
      );
      return outcome;
    }
  },
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Why `surface` may not edit this VS Code row, or `null` when it may. This is the one place that
 * decides it: a refused write, the snapshot a surface is sent and the check on opening a setting
 * all ask here, so they cannot disagree. The reasons that hold on every surface come first: the
 * row's own (`readOnlyReason`), then the window's, which a remote window gives every surface; a
 * rule that depends on the surface comes last.
 *
 * A remote window holds back the `machine`-scoped rows, whichever surface asks. A page may not edit
 * a guard setting or a Browser Access setting: the page is how a device that reaches this PC
 * through Browser Access uses the panel, so it may not change who can reach the PC. The surface is
 * the one the host registered for the panel, never what the page says it is. `row.key` is the full
 * key and so is every entry of `GUARD_SETTING_KEYS`, so the two are compared as they are; neither
 * is stripped of its `pi.`.
 */
export function vscodeEditBlock(
  row: VscodeRow,
  surface: SettingsSurface,
  remoteWindow: boolean,
): VscodeSurfaceReadOnlyReason | null {
  if (row.readOnlyReason !== null) return row.readOnlyReason;
  if (remoteWindow && isMachineScoped(row)) return "remote-machine";
  if (surface === "page" && GUARD_SETTING_KEYS.includes(row.key)) return "page-guard";
  if (surface === "page" && row.key.startsWith(BROWSER_ACCESS_PREFIX)) return "page-browser-access";
  return null;
}

export function vscodeReadOnlyMessage(row: VscodeRow, reason: VscodeSurfaceReadOnlyReason): string {
  switch (reason) {
    case "experimental":
      return `${row.key} is an experimental setting; the panel shows it but does not edit it. Change it in the VS Code settings.`;
    case "workspace-only":
      return `${row.key} is read only from the workspace's settings, so the panel does not edit it. Change it in the workspace's .vscode/settings.json.`;
    case "unsupported-type":
      return `${row.key} is a list or mixed-type setting the panel cannot edit yet. Change it in the VS Code settings.`;
    case "remote-machine":
      return `${row.key} is a machine-scoped setting, and the panel does not change those in a remote window. Change it in the VS Code settings.`;
    case "page-guard":
      return `${row.key} is a guard setting that a browser page cannot change. Change it in the VS Code settings.`;
    case "page-browser-access":
      return `${row.key} is a Browser Access setting that a browser page cannot change. Change it in the VS Code settings.`;
  }
}

/**
 * What `surface` may do with a VS Code row, for the snapshot. The Open setting button is for a face
 * of VS Code and a row it does not edit; a page has no VS Code to open the setting in.
 */
function vscodeAccess(
  row: VscodeRow,
  surface: SettingsSurface,
  remoteWindow: boolean,
): Pick<VscodeRowView, "readOnlyReason" | "editable" | "openInVscode"> {
  const readOnlyReason = vscodeEditBlock(row, surface, remoteWindow);
  return {
    readOnlyReason,
    editable: readOnlyReason === null,
    openInVscode: readOnlyReason !== null && surface === "vscode",
  };
}

/** The problem with `value` for this row's manifest type and constraints, or `undefined` when it fits. */
export function vscodeValueProblem(row: VscodeRow, value: unknown): string | undefined {
  switch (row.kind) {
    case "boolean":
      return typeof value === "boolean" ? undefined : `${row.key} must be true or false`;
    case "enum":
      return typeof value === "string" && row.options.includes(value)
        ? undefined
        : `${row.key} must be one of: ${row.options.join(", ")}`;
    case "string":
      return typeof value === "string" ? undefined : `${row.key} must be a string`;
    case "number": {
      const fits =
        typeof value === "number" &&
        Number.isFinite(value) &&
        (!row.integer || Number.isInteger(value)) &&
        (row.minimum === undefined || value >= row.minimum) &&
        (row.exclusiveMinimum === undefined || value > row.exclusiveMinimum);
      if (fits) return undefined;
      const bounds = [
        ...(row.minimum === undefined ? [] : [`>= ${row.minimum}`]),
        ...(row.exclusiveMinimum === undefined ? [] : [`> ${row.exclusiveMinimum}`]),
      ];
      return `${row.key} must be ${row.integer ? "a whole number" : "a number"}${
        bounds.length > 0 ? ` ${bounds.join(" and ")}` : ""
      }`;
    }
    case "unsupported":
      return `${row.key} cannot be edited in the panel`;
  }
}

/**
 * Writing or resetting one VS Code setting row. The refusal for a row the surface may not edit comes
 * first, so it holds whatever the request carries; then the value is checked against the manifest;
 * then the host stores it at the Global target. Only a failed store fails the write: once VS Code
 * has it, a failure to check for a workspace override or to run the hook after the write is a
 * warning on a saved value.
 */
async function writeVscodeRow(
  controller: SettingsPanelController,
  row: VscodeRow,
  request: SettingsWriteRequest,
  context: SettingsWriteContext,
): Promise<SettingsWriteOutcome> {
  const host = controller.host;
  const block = vscodeEditBlock(row, context.surface ?? "page", controller.inRemoteWindow());
  if (block !== null) {
    return {
      ok: false,
      key: row.key,
      reason: "readonly",
      message: vscodeReadOnlyMessage(row, block),
      errors: [],
      vscodeKey: row.key,
    };
  }
  let next: unknown;
  if (request.kind === "reset") {
    next = undefined;
  } else if (request.kind === "value") {
    const problem = vscodeValueProblem(row, request.value);
    if (problem !== undefined) return failure(row.key, "invalid", problem);
    next = request.value;
  } else {
    return failure(row.key, "invalid", `${row.key} takes a value or a reset`);
  }
  if (!host.vscodeUpdate) {
    return failure(
      row.key,
      "unavailable",
      `${row.key} cannot be changed: this host has no VS Code.`,
    );
  }
  try {
    await host.vscodeUpdate(row.key, next);
  } catch (error) {
    return failure(row.key, "write-failed", `VS Code did not save ${row.key}: ${errorText(error)}`);
  }
  const warnings: string[] = [];
  try {
    const inspected = workspaceCanOverride(row) ? host.vscodeInspect?.(row.key) : undefined;
    if (vscodeWorkspaceOverride(inspected) !== undefined) {
      warnings.push(
        `${request.kind === "reset" ? "Reset" : "Saved"}, but the workspace setting takes precedence.`,
      );
    }
  } catch (error) {
    warnings.push(`Could not check whether a workspace setting overrides it: ${errorText(error)}`);
  }
  try {
    await host.afterVscodeWrite?.(row.key);
  } catch (error) {
    warnings.push(`Saved, but applying it failed: ${errorText(error)}`);
  }
  return { ok: true, key: row.key, priorErrors: [], warnings };
}

export class SettingsPanelController {
  private readonly handlers = new Map<SettingsRowKind, KindHandler<any>>();
  private readonly vscodeRows = new Map<string, VscodeRow>();

  constructor(
    readonly host: SettingsPanelHost,
    private readonly rows: readonly SettingsRow[] = SETTINGS_ROWS,
    private readonly stage = CURRENT_SETTINGS_STAGE,
    vscodeRows: readonly VscodeRow[] = [],
    private readonly decisionRoles: readonly DecisionRole[] = [],
  ) {
    for (const row of vscodeRows) this.vscodeRows.set(row.key, row);
    for (const kind of ["enum", "number", "boolean", "string", "argv"] as const) {
      this.registerKindHandler(kind, scalarHandler);
    }
    this.registerKindHandler("builtin-toggle", builtinToggleHandler);
    this.registerKindHandler("tool-list", toolListHandler);
  }

  registerKindHandler<K extends SettingsRowKind>(
    kind: K,
    handler: KindHandler<Extract<SettingsRow, { kind: K }>>,
  ): void {
    this.handlers.set(kind, handler);
  }

  /** Rows of the current stage and the earlier ones, in table order. */
  visibleRows(): SettingsRow[] {
    return this.rows.filter((row) => stageIncludes(this.stage, row.stage));
  }

  findRow(key: string): SettingsRow | undefined {
    return this.rows.find((row) => row.key === key);
  }

  /** The VS Code setting row with this full key (`pi.subagent.enabled`). */
  findVscodeRow(key: string): VscodeRow | undefined {
    return this.vscodeRows.get(key);
  }

  /** The full keys of the VS Code rows, in the order the controller was given them (manifest order). */
  vscodeRowKeys(): string[] {
    return [...this.vscodeRows.keys()];
  }

  /** Whether this is a remote window, as the host says now; a host that does not say counts as a local one. */
  inRemoteWindow(): boolean {
    return this.host.vscodeRemoteWindow?.() ?? false;
  }

  /**
   * Whether `surface` gets an Open setting button for the VS Code row with this full key, which is
   * also whether `settings_open_vscode` from it may open that setting: the key is a row of the
   * manifest, `surface` does not edit it in this window, and `surface` is a face of VS Code.
   */
  canOpenVscodeSetting(key: string, surface: SettingsSurface): boolean {
    const row = this.findVscodeRow(key);
    return row !== undefined && vscodeAccess(row, surface, this.inRemoteWindow()).openInVscode;
  }

  /**
   * The state of the panel for one surface. The settings.json rows are the same for every surface;
   * a VS Code row says what `surface` may do with it. A caller that names no surface gets what a
   * page gets, the stricter of the two, as a write that names none is held to.
   */
  async snapshot(surface: SettingsSurface = "page"): Promise<SettingsSnapshot | undefined> {
    const sm = this.host.writeTarget();
    if (!sm) return undefined;
    sm.drainErrors();
    await sm.reload();
    const loadErrors = sm.drainErrors().map(toErrorView);
    const global = sm.getGlobalSettings();
    const project = sm.getProjectSettings();
    const rows = this.visibleRows()
      .filter((row) => row.kind !== "model-map")
      .filter((row) => modelPairOfSettingKey(row.key) === undefined)
      .map((row) => this.viewRow(row, sm, global, project));
    const remoteWindow = this.inRemoteWindow();
    const vscodeRows = [...this.vscodeRows.values()]
      .filter((row) => modelPairOfSettingKey(row.key) === undefined)
      .map((row) => this.viewVscodeRow(row, surface, remoteWindow));
    const modelPairs = MODEL_PAIRS.flatMap((pair) => {
      const view = viewModelPair(this, pair, sm, surface, remoteWindow);
      return view ? [view] : [];
    });
    const valueOf = (key: string) => vscodeRows.find((row) => row.key === key)?.value;
    const decisionModels = await viewDecisionModels(
      this,
      surface,
      remoteWindow,
      this.decisionRoles,
      {
        servers: valueOf(DECISION_MODELS_SERVERS_SETTING),
        roles: valueOf(DECISION_MODELS_ROLES_SETTING),
      },
    );
    return {
      rows,
      vscodeRows,
      modelPairs,
      ...(decisionModels ? { decisionModels } : {}),
      projectTrusted: sm.isProjectTrusted(),
      loadErrors,
    };
  }

  /**
   * One VS Code setting row with what VS Code holds for it now and what `surface` may do with it.
   * A host that throws on one setting costs that row its value or its override (`readError` says
   * so), not the whole snapshot: the settings.json rows and the other VS Code rows would go with
   * it. A machine-scoped row is not inspected, since VS Code ignores a workspace value for it.
   */
  private viewVscodeRow(
    row: VscodeRow,
    surface: SettingsSurface,
    remoteWindow: boolean,
  ): VscodeRowView {
    let value: unknown;
    let workspaceOverride: VscodeWorkspaceOverride | undefined;
    let readError: string | undefined;
    try {
      value = this.host.vscodeSetting?.(row.key);
    } catch (error) {
      readError = errorText(error);
    }
    try {
      if (workspaceCanOverride(row)) {
        workspaceOverride = vscodeWorkspaceOverride(this.host.vscodeInspect?.(row.key));
      }
    } catch (error) {
      readError ??= errorText(error);
    }
    const rebuildsServices = this.host.vscodeRebuildsServices?.(row.key) ?? false;
    return {
      ...row,
      value,
      ...(workspaceOverride ? { workspaceOverride } : {}),
      reflect: vscodeReflectOf(row.key, workspaceOverride !== undefined, rebuildsServices),
      ...(readError === undefined ? {} : { readError }),
      ...vscodeAccess(row, surface, remoteWindow),
    };
  }

  private viewRow(
    row: Exclude<SettingsRow, ModelMapRow>,
    sm: SettingsManager,
    global: ReturnType<SettingsManager["getGlobalSettings"]>,
    project: ReturnType<SettingsManager["getProjectSettings"]>,
  ): SettingsRowView {
    const globalValue = readSettingsPath(global, row.key);
    const projectValue = readSettingsPath(project, row.key);
    const base: SettingsRowView = {
      key: row.key,
      section: row.section,
      label: row.label,
      kind: row.kind,
      write: row.write,
      reflect: row.reflect,
      value: row.kind === "builtin-toggle" ? undefined : row.read(sm),
      globalValue,
      projectValue,
      origin: originOf(globalValue, projectValue),
      projectOverride: projectValue !== undefined,
      ...(row.kind === "enum" ? { options: row.options } : {}),
    };
    const extra = this.handlers.get(row.kind)?.view?.(row, sm) ?? {};
    return { ...base, ...extra };
  }

  async write(
    key: string,
    request: SettingsWriteRequest,
    context: SettingsWriteContext = {},
  ): Promise<SettingsWriteOutcome> {
    if (key.startsWith(MODEL_PAIR_KEY_PREFIX)) {
      const pair = findModelPairByKey(key);
      return pair
        ? writeModelPair(this, pair, request, context)
        : failure(key, "unknown-key", `${key} is not a settings panel row`);
    }
    if (key.startsWith(DECISION_ROLE_KEY_PREFIX)) {
      return writeDecisionRole(this, this.decisionRoles, key, request, context);
    }
    const owner = modelPairOfSettingKey(key);
    if (owner) {
      return failure(
        key,
        "invalid",
        `${key} is one key of the ${owner.label} pair; change the pair row, which writes provider and model together.`,
      );
    }
    const vscodeRow = this.findVscodeRow(key);
    if (vscodeRow) return writeVscodeRow(this, vscodeRow, request, context);
    const row = this.findRow(key);
    if (!row) return failure(key, "unknown-key", `${key} is not a settings panel row`);
    if (!stageIncludes(this.stage, row.stage)) {
      return failure(key, "stage", `${key} is not available in this build`);
    }
    const handler = this.handlers.get(row.kind);
    if (!handler) return failure(key, "invalid", `No handler for ${row.kind} rows`);
    return handler.write(this, row, request, context);
  }
}
