/**
 * Settings panel host side of the model pairs (model-pairs.ts): the view of a pair for the
 * snapshot, and the write of a whole pair in one request.
 *
 * A pair view carries the values in effect, whether the saved pair is still one the current
 * credentials give, and what the requesting surface may do with the pair. A VS Code pair may be
 * edited when `vscodeEditBlock` gives no reason for any of its keys; the reason shown is the first
 * one found. The settings.json pair has no restriction, as the settings.json rows have none; it
 * names the keys the trusted project `.pi/settings.json` holds (`projectOverrides`), which decide
 * the values in effect, and shows the global values, as a settings.json row does: they are what a
 * write changes.
 *
 * A write is checked in this order, and nothing is written once a check fails:
 *   1. the request is a model-pair request, and the pair's rows exist in this controller;
 *   2. the surface may edit the pair (`readonly`);
 *   3. for a set: a provider and a model id, a model the host finds now (`findSettingsModel`, the
 *      model picker's availability rule; a host without it fails as `unavailable`), and a thinking
 *      level that is `inherit` or one of `getSupportedThinkingLevels(model)` (`unsupported-level`).
 *      A pair with no thinking key refuses a thinking level; one with a thinking key needs it.
 *
 * Writes:
 * - The default pair: a set is one `setDefaultModelAndProvider` through the setter sequence
 *   (`writeDefaultModelAndProvider`, shared with the Pi: Select Default Model command); a clear
 *   removes `defaultModel`, then `defaultProvider`, from the global file. When the second removal
 *   fails, pi still ignores a provider alone, so the pair reads as unset; the outcome names the key
 *   that is left.
 * - A VS Code pair: VS Code has no way to store several settings at once, so the keys are stored
 *   one after the other (provider, model, thinking) at the Global target. The Global value of each
 *   key is read before the first store. When a store fails, the keys already stored are put back,
 *   the last first, as far as VS Code lets them; the outcome is a failure and says whether the
 *   keys were put back. A clear removes the Global value of provider and model and leaves thinking,
 *   which nothing reads while the pair is empty. After the stores, a workspace value that overrides
 *   a key, and a failing hook, are warnings on the saved pair.
 */

import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  type SettingsPanelController,
  type SettingsPanelHost,
  type SettingsSurface,
  type SettingsWriteContext,
  type SettingsWriteOutcome,
  type SettingsWriteRequest,
  type VscodeSurfaceReadOnlyReason,
  errorText,
  failure,
  mergeLayerWarnings,
  runFileWrite,
  runSetterWrite,
  vscodeEditBlock,
  vscodeReadOnlyMessage,
  vscodeValueProblem,
} from "./controller.ts";
import {
  type ModelPairDef,
  modelPairKey,
  modelPairOfSettingKey,
  modelPairSettingKeys,
} from "./model-pairs.ts";
import { readSettingsPath } from "./rows.ts";
import { DELETE_SETTING } from "./settings-file-write.ts";
import {
  type VscodeReflect,
  type VscodeRow,
  type VscodeWorkspaceOverride,
  vscodeReflectOf,
  vscodeWorkspaceOverride,
  workspaceCanOverride,
} from "./vscode-rows.ts";

/** A workspace value that overrides one key of a pair, with the full key it belongs to. */
export interface ModelPairOverride extends VscodeWorkspaceOverride {
  key: string;
}

/** A key of the trusted project settings.json that decides a key of the default pair, with the project's value. */
export interface ModelPairProjectOverride {
  key: string;
  value: unknown;
}

/** A model pair as the panel shows it to one surface. */
export interface ModelPairView {
  id: string;
  /** The key the pair is written under (`modelPair:shellReview`). */
  key: string;
  label: string;
  store: "settings-json" | "vscode";
  /** The keys of the pair; the Open setting button of a held back pair uses the provider key. */
  keys: { provider: string; model: string; thinking?: string };
  /** The values in effect; `undefined` when empty. */
  provider: string | undefined;
  model: string | undefined;
  /** Only a pair with a thinking key has it; `undefined` when it could not be read. */
  thinking?: string | undefined;
  /** Only one of provider and model is set. */
  partial: boolean;
  /**
   * Whether the saved provider and model are in the host's list of models now. `null` when there
   * is nothing to look up (the pair is empty or half set) or the host cannot look models up.
   */
  usable: boolean | null;
  editable: boolean;
  /** The first reason a key of the pair is not editable on this surface; `null` when it is. */
  readOnlyReason: VscodeSurfaceReadOnlyReason | null;
  /** The surface shows an Open setting button, sent for the provider key. */
  openInVscode: boolean;
  /**
   * Where a VS Code pair is drawn in its group: before the row with this key, which is the first
   * row after the pair's first key, in the same group, that is no key of a pair. `null` is after the
   * last row of the group; a settings.json pair has `null` too (the default pair leads General).
   */
  beforeKey: string | null;
  /** The keys of the pair a workspace value overrides. */
  workspaceOverrides: ModelPairOverride[];
  /**
   * The keys of the pair the trusted project `.pi/settings.json` holds, read like a settings.json
   * row's `projectOverride` (`readSettingsPath` of the project layer). Only the default pair has
   * any: the project layer is not an input of a VS Code pair.
   */
  projectOverrides: ModelPairProjectOverride[];
  /** When a change takes effect: `workspace-override` when any key is overridden. */
  reflect: VscodeReflect | "next-session";
  emptyMeaning: string;
  partialEffect: string;
  /** Why a value or an override could not be read. */
  readError?: string;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The rows the pair's keys name exist in this controller (a controller built without a manifest has no VS Code pairs). */
function vscodeRowsOf(
  controller: SettingsPanelController,
  pair: ModelPairDef,
): VscodeRow[] | undefined {
  const rows = modelPairSettingKeys(pair).map((key) => controller.findVscodeRow(key));
  return rows.every((row) => row !== undefined) ? (rows as VscodeRow[]) : undefined;
}

function settingsRowsExist(controller: SettingsPanelController, pair: ModelPairDef): boolean {
  const keys = new Set<string>(controller.visibleRows().map((row) => row.key));
  return modelPairSettingKeys(pair).every((key) => keys.has(key));
}

/** Whether this controller has the rows of the pair, so that the pair can be shown and written. */
export function hasModelPairRows(controller: SettingsPanelController, pair: ModelPairDef): boolean {
  return pair.store === "vscode"
    ? vscodeRowsOf(controller, pair) !== undefined
    : settingsRowsExist(controller, pair);
}

/**
 * The group the panel draws a `pi.*` key in, in the VS Code section: its second level, or General
 * for a key with none. It is `vscodeGroupOf` of webview/settings-panel.ts, which the webview cannot
 * share with the host; `beforeKey` is only a hint, so a difference moves a pair to the end of its
 * group and breaks nothing else.
 */
function vscodeGroup(key: string): string {
  const levels = key.split(".");
  return levels.length > 2 ? (levels[1] ?? "General") : "General";
}

/**
 * The row a VS Code pair is drawn before, so that it takes the place its first key had: the first
 * row after that key, in the same group, that is no key of a pair; `null` when there is none.
 */
function beforeKeyOf(controller: SettingsPanelController, pair: ModelPairDef): string | null {
  const keys = controller.vscodeRowKeys();
  const first = Math.min(...modelPairSettingKeys(pair).map((key) => keys.indexOf(key)));
  const group = vscodeGroup(pair.providerKey);
  for (const key of keys.slice(first + 1)) {
    if (vscodeGroup(key) === group && modelPairOfSettingKey(key) === undefined) return key;
  }
  return null;
}

function lookUp(
  host: SettingsPanelHost,
  provider: string | undefined,
  model: string | undefined,
): boolean | null {
  if (provider === undefined || model === undefined || !host.findSettingsModel) return null;
  try {
    return host.findSettingsModel(provider, model) !== undefined;
  } catch {
    return null;
  }
}

/**
 * The view of a pair for `surface`, or `undefined` when the controller lacks a row of the pair. A
 * host that throws on a key costs the pair that key's value or override (`readError`), not the
 * snapshot. A machine-scoped key is not inspected: VS Code ignores a workspace value for it.
 */
export function viewModelPair(
  controller: SettingsPanelController,
  pair: ModelPairDef,
  sm: SettingsManager,
  surface: SettingsSurface,
  remoteWindow: boolean,
): ModelPairView | undefined {
  if (!hasModelPairRows(controller, pair)) return undefined;
  const host = controller.host;
  const base = {
    id: pair.id,
    key: modelPairKey(pair),
    label: pair.label,
    store: pair.store,
    keys: {
      provider: pair.providerKey,
      model: pair.modelKey,
      ...(pair.thinkingKey ? { thinking: pair.thinkingKey } : {}),
    },
    emptyMeaning: pair.emptyMeaning,
    partialEffect: pair.partialEffect,
  };
  if (pair.store === "settings-json") {
    const read = (key: string): string | undefined => {
      const row = controller.findRow(key);
      return row && "read" in row ? stringValue(row.read(sm)) : undefined;
    };
    const global = sm.getGlobalSettings();
    const provider = stringValue(readSettingsPath(global, pair.providerKey));
    const model = stringValue(readSettingsPath(global, pair.modelKey));
    const project = sm.getProjectSettings();
    const projectOverrides = modelPairSettingKeys(pair).flatMap((key) => {
      const value = readSettingsPath(project, key);
      return value === undefined ? [] : [{ key, value }];
    });
    return {
      ...base,
      provider,
      model,
      // What pi does with the pair: a project key can complete a half-set global pair.
      partial: (read(pair.providerKey) === undefined) !== (read(pair.modelKey) === undefined),
      usable: lookUp(host, provider, model),
      editable: true,
      readOnlyReason: null,
      openInVscode: false,
      beforeKey: null,
      workspaceOverrides: [],
      projectOverrides,
      reflect: "next-session",
    };
  }

  const rows = vscodeRowsOf(controller, pair)!;
  let readError: string | undefined;
  const read = (key: string): unknown => {
    try {
      return host.vscodeSetting?.(key);
    } catch (error) {
      readError ??= errorText(error);
      return undefined;
    }
  };
  const provider = stringValue(read(pair.providerKey));
  const model = stringValue(read(pair.modelKey));
  const thinking = pair.thinkingKey === undefined ? undefined : stringValue(read(pair.thinkingKey));
  const workspaceOverrides: ModelPairOverride[] = [];
  for (const row of rows) {
    if (!workspaceCanOverride(row)) continue;
    try {
      const override = vscodeWorkspaceOverride(host.vscodeInspect?.(row.key));
      if (override) workspaceOverrides.push({ key: row.key, ...override });
    } catch (error) {
      readError ??= errorText(error);
    }
  }
  let readOnlyReason: VscodeSurfaceReadOnlyReason | null = null;
  for (const row of rows) {
    readOnlyReason = vscodeEditBlock(row, surface, remoteWindow);
    if (readOnlyReason !== null) break;
  }
  const rebuildsServices = host.vscodeRebuildsServices?.(pair.providerKey) ?? false;
  return {
    ...base,
    provider,
    model,
    ...(pair.thinkingKey === undefined ? {} : { thinking }),
    partial: (provider === undefined) !== (model === undefined),
    usable: lookUp(host, provider, model),
    editable: readOnlyReason === null,
    readOnlyReason,
    openInVscode:
      readOnlyReason !== null &&
      surface === "vscode" &&
      controller.canOpenVscodeSetting(pair.providerKey, surface),
    beforeKey: beforeKeyOf(controller, pair),
    workspaceOverrides,
    projectOverrides: [],
    reflect: vscodeReflectOf(pair.providerKey, workspaceOverrides.length > 0, rebuildsServices),
    ...(readError === undefined ? {} : { readError }),
  };
}

/**
 * The write of the default model and provider: one `setDefaultModelAndProvider` through the setter
 * sequence, so settings.json gets both keys in one save. The pair row and the Pi: Select Default
 * Model command both write through it; `key` is only what the outcome names.
 */
export function writeDefaultModelAndProvider(
  host: SettingsPanelHost,
  key: string,
  provider: string,
  modelId: string,
): Promise<SettingsWriteOutcome> {
  return runSetterWrite(host, key, "next-session", (sm) =>
    sm.setDefaultModelAndProvider(provider, modelId),
  );
}

type PairRequest = Extract<SettingsWriteRequest, { kind: "model-pair" }>;
type SetRequest = Extract<PairRequest, { verb: "set" }>;

interface CheckedSet {
  provider: string;
  modelId: string;
  thinking: string | undefined;
}

/** Check 3 of the write: a set names a model the host gives now and a thinking level that model supports. */
function checkSet(
  host: SettingsPanelHost,
  pair: ModelPairDef,
  key: string,
  request: SetRequest,
): { ok: true; set: CheckedSet } | { ok: false; outcome: SettingsWriteOutcome } {
  const { provider, modelId, thinking } = request as {
    provider: unknown;
    modelId: unknown;
    thinking: unknown;
  };
  const refuse = (outcome: SettingsWriteOutcome) => ({ ok: false as const, outcome });
  if (
    typeof provider !== "string" ||
    provider === "" ||
    typeof modelId !== "string" ||
    modelId === ""
  ) {
    return refuse(failure(key, "invalid", "A provider and a model id are required."));
  }
  if (thinking !== undefined && typeof thinking !== "string") {
    return refuse(failure(key, "invalid", "The thinking level must be a string."));
  }
  if (pair.thinkingKey === undefined && thinking !== undefined) {
    return refuse(failure(key, "invalid", `${pair.label} has no thinking level.`));
  }
  if (pair.thinkingKey !== undefined && thinking === undefined) {
    return refuse(failure(key, "invalid", `${pair.label} needs a thinking level (or inherit).`));
  }
  if (!host.findSettingsModel) {
    return refuse(
      failure(
        key,
        "unavailable",
        `${provider}/${modelId} cannot be checked: this host has no list of models; nothing was saved.`,
      ),
    );
  }
  const model = host.findSettingsModel(provider, modelId);
  if (!model) {
    return refuse(
      failure(key, "unavailable", `${provider}/${modelId} is not available; nothing was saved.`),
    );
  }
  if (thinking !== undefined && thinking !== "inherit") {
    const levels: readonly string[] = getSupportedThinkingLevels(model);
    if (!levels.includes(thinking)) {
      return refuse(
        failure(
          key,
          "unsupported-level",
          `${provider}/${modelId} does not support thinking level "${thinking}" (supported: inherit, ${levels.join(", ")}).`,
        ),
      );
    }
  }
  return { ok: true, set: { provider, modelId, thinking: thinking as string | undefined } };
}

async function clearDefaultPair(
  host: SettingsPanelHost,
  key: string,
): Promise<SettingsWriteOutcome> {
  const model = await runFileWrite(
    host,
    { key: "defaultModel", reflect: "next-session" },
    () => DELETE_SETTING,
  );
  if (!model.ok) return { ...model, key };
  const provider = await runFileWrite(
    host,
    { key: "defaultProvider", reflect: "next-session" },
    () => DELETE_SETTING,
  );
  if (!provider.ok) {
    return {
      ...provider,
      key,
      message:
        `defaultModel was removed but defaultProvider is still in settings.json: ${provider.message} ` +
        `pi ignores a provider without a model, so the default model reads as unset.`,
    };
  }
  const layerWarnings = mergeLayerWarnings(model.layerWarnings ?? [], provider.layerWarnings ?? []);
  return {
    ok: true,
    key,
    reflect: "next-session",
    priorErrors: [...model.priorErrors, ...provider.priorErrors],
    warnings: [...model.warnings, ...provider.warnings],
    ...(layerWarnings.length > 0 ? { layerWarnings } : {}),
  };
}

interface Earlier {
  known: boolean;
  value?: unknown;
}

/** Put back the keys already stored, the last first; says what was and was not put back. */
async function putBack(
  host: SettingsPanelHost,
  written: readonly string[],
  earlier: ReadonlyMap<string, Earlier>,
): Promise<string> {
  if (written.length === 0) return "Nothing else was written.";
  const restored: string[] = [];
  const notRestored: string[] = [];
  for (const key of [...written].reverse()) {
    const before = earlier.get(key);
    if (!before?.known) {
      notRestored.push(`${key} (its earlier value is unknown)`);
      continue;
    }
    try {
      await host.vscodeUpdate!(key, before.value);
      restored.push(key);
    } catch (error) {
      notRestored.push(`${key} (${errorText(error)})`);
    }
  }
  const parts: string[] = [];
  if (restored.length > 0) parts.push(`Restored ${restored.join(", ")} to the earlier values.`);
  if (notRestored.length > 0) {
    parts.push(
      `Could not restore ${notRestored.join(", ")}; the pair may be left half written, so check it in the VS Code settings.`,
    );
  }
  return parts.join(" ");
}

async function writeVscodePair(
  controller: SettingsPanelController,
  pair: ModelPairDef,
  key: string,
  request: PairRequest,
  set: CheckedSet | undefined,
): Promise<SettingsWriteOutcome> {
  const host = controller.host;
  if (!host.vscodeUpdate) {
    return failure(
      key,
      "unavailable",
      `${pair.label} cannot be changed: this host has no VS Code.`,
    );
  }
  const writes: { key: string; value: unknown }[] = set
    ? [
        { key: pair.providerKey, value: set.provider },
        { key: pair.modelKey, value: set.modelId },
        ...(pair.thinkingKey ? [{ key: pair.thinkingKey, value: set.thinking }] : []),
      ]
    : [
        { key: pair.providerKey, value: undefined },
        { key: pair.modelKey, value: undefined },
      ];
  for (const write of writes) {
    const row = controller.findVscodeRow(write.key)!;
    const problem = write.value === undefined ? undefined : vscodeValueProblem(row, write.value);
    if (problem !== undefined) return failure(key, "invalid", problem);
  }
  const earlier = new Map<string, Earlier>();
  for (const write of writes) {
    try {
      earlier.set(
        write.key,
        host.vscodeInspect
          ? { known: true, value: host.vscodeInspect(write.key)?.globalValue }
          : { known: false },
      );
    } catch {
      earlier.set(write.key, { known: false });
    }
  }
  const written: string[] = [];
  for (const write of writes) {
    try {
      await host.vscodeUpdate(write.key, write.value);
      written.push(write.key);
    } catch (error) {
      const outcome = await putBack(host, written, earlier);
      return failure(
        key,
        "write-failed",
        `VS Code did not save ${write.key}: ${errorText(error)}. ${outcome}`,
      );
    }
  }
  const warnings: string[] = [];
  const verb = request.verb === "clear" ? "Cleared" : "Saved";
  for (const written_key of written) {
    const row = controller.findVscodeRow(written_key)!;
    try {
      const inspected = workspaceCanOverride(row) ? host.vscodeInspect?.(written_key) : undefined;
      if (vscodeWorkspaceOverride(inspected) !== undefined) {
        warnings.push(`${verb}, but the workspace setting ${written_key} takes precedence.`);
      }
    } catch (error) {
      warnings.push(
        `Could not check whether a workspace setting overrides ${written_key}: ${errorText(error)}`,
      );
    }
    try {
      await host.afterVscodeWrite?.(written_key);
    } catch (error) {
      warnings.push(`${verb} ${written_key}, but applying it failed: ${errorText(error)}`);
    }
  }
  return { ok: true, key, priorErrors: [], warnings };
}

/** Write or clear one whole pair; see the header for the checks and the order of the writes. */
export async function writeModelPair(
  controller: SettingsPanelController,
  pair: ModelPairDef,
  request: SettingsWriteRequest,
  context: SettingsWriteContext,
): Promise<SettingsWriteOutcome> {
  const key = modelPairKey(pair);
  if (request.kind !== "model-pair" || (request.verb !== "set" && request.verb !== "clear")) {
    return failure(key, "invalid", `${pair.label} takes a set or a clear of the whole pair`);
  }
  if (!hasModelPairRows(controller, pair)) {
    return failure(key, "unknown-key", `${pair.label} is not a settings panel row`);
  }
  if (pair.store === "vscode") {
    const surface = context.surface ?? "page";
    const remoteWindow = controller.inRemoteWindow();
    for (const row of vscodeRowsOf(controller, pair)!) {
      const block = vscodeEditBlock(row, surface, remoteWindow);
      if (block !== null) {
        return {
          ok: false,
          key,
          reason: "readonly",
          message: vscodeReadOnlyMessage(row, block),
          errors: [],
          vscodeKey: row.key,
        };
      }
    }
  }
  let checked: CheckedSet | undefined;
  if (request.verb === "set") {
    const result = checkSet(controller.host, pair, key, request);
    if (!result.ok) return result.outcome;
    checked = result.set;
  }
  if (pair.store === "settings-json") {
    return checked
      ? writeDefaultModelAndProvider(controller.host, key, checked.provider, checked.modelId)
      : clearDefaultPair(controller.host, key);
  }
  return writeVscodePair(controller, pair, key, request, checked);
}
