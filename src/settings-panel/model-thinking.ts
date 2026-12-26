/**
 * Settings panel, host side of "default thinking level per model" (`modelThinkingLevels`, the
 * pi CLI's /settings "Default thinking level per model").
 *
 * - The list is the models available with the current credentials (`ModelRegistry.getAvailable`,
 *   the CLI's source too). It does not go through the model picker's row reconciliation, which
 *   keeps credential-lost rows and would be disturbed by a second reader.
 * - The selectable levels per model are `getSupportedThinkingLevels(model)`; the host computes
 *   them because the WebView's model rows carry no `thinkingLevelMap`.
 * - set / clear use upstream's per-model setters through the shared setter sequence
 *   (`runSetterWrite`). Both setters persist the whole map from memory, so the reload before the
 *   write is what keeps levels other writers added since the last load. A read error of the
 *   global layer fails the write before the setter runs, so the live SettingsManager keeps its
 *   last readable levels. A read error of the project layer does not fail the write (see
 *   `runSetterWrite`): the outcome is a success that carries it as `layerWarnings`, and the
 *   steps below still run.
 * - After a successful write only the requesting surface's session is updated, and only when its
 *   model is the edited one: it gets the effective level read back from its own SettingsManager
 *   (a trusted project value wins over the edited global one). When neither a per-model level
 *   nor a default level is set, the session keeps its level (the CLI falls back to its built-in
 *   default, which is not exported).
 *
 * The `provider/modelId` key format duplicates upstream's (`settings-manager.ts:900-923` at
 * v1.1.0); a test pins it against what the setter writes. Keys are never split back.
 */

import type { SettingsManager } from "@earendil-works/pi-coding-agent";
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import {
  type KindHandler,
  type SettingsPanelController,
  type SettingsErrorView,
  type SettingsPanelHost,
  type SettingsWriteOutcome,
  failure,
  runSetterWrite,
  toErrorView,
} from "./controller.ts";
import type { ModelMapRow } from "./rows.ts";

type SettingsThinkingLevel = Parameters<SettingsManager["setModelThinkingLevel"]>[2];

/** Where the settings panel reads models from (AuthModelController in production). */
export interface ModelThinkingModelSource {
  listModels(): Promise<readonly Model<Api>[]>;
  /** The model, only while it is available with the current credentials. */
  findModel(provider: string, modelId: string): Model<Api> | undefined;
}

export interface ModelThinkingSession {
  readonly settingsManager: SettingsManager;
  readonly model: { provider: string; id: string } | undefined;
  setThinkingLevel(level: SettingsThinkingLevel): void;
}

/** The requesting surface's session and the host actions that follow a level change. */
export interface ModelThinkingOrigin {
  session: ModelThinkingSession | undefined;
  /** Store the session's level on its tab, so a tab switch does not restore the old one. */
  saveSettingsForSession(session: ModelThinkingSession): void;
  pushState(session: ModelThinkingSession): void;
}

export interface ModelThinkingRow {
  provider: string;
  id: string;
  reasoning: boolean;
  contextWindow?: number;
  levels: ModelThinkingLevel[];
  globalLevel?: string;
  projectLevel?: string;
  /** The merged value (`getModelThinkingLevel`): a trusted project value wins. */
  effectiveLevel?: string;
  isCurrent: boolean;
}

export interface ModelThinkingList {
  rows: ModelThinkingRow[];
  defaultLevel?: string;
  projectTrusted: boolean;
  /** Overrides whose model is not in the list (credentials gone, model removed). */
  unlistedOverrideCount: number;
  loadErrors: SettingsErrorView[];
}

export function modelThinkingKey(provider: string, modelId: string): string {
  return `${provider}/${modelId}`;
}

function orderRows(rows: ModelThinkingRow[]): ModelThinkingRow[] {
  const current = rows.filter((row) => row.isCurrent);
  const rest = rows.filter((row) => !row.isCurrent);
  const providerOrder = new Map<string, number>();
  for (const row of rest) {
    if (!providerOrder.has(row.provider)) providerOrder.set(row.provider, providerOrder.size);
  }
  const grouped = rest
    .map((row, index) => ({ row, index }))
    .sort(
      (a, b) =>
        providerOrder.get(a.row.provider)! - providerOrder.get(b.row.provider)! ||
        a.index - b.index,
    )
    .map(({ row }) => row);
  return [...current, ...grouped];
}

export async function listModelThinking(
  host: SettingsPanelHost,
  source: ModelThinkingModelSource,
  origin: ModelThinkingOrigin | undefined,
): Promise<ModelThinkingList | undefined> {
  const sm = host.writeTarget();
  if (!sm) return undefined;
  sm.drainErrors();
  await sm.reload();
  const loadErrors = sm.drainErrors().map(toErrorView);
  const models = await source.listModels();
  const global = sm.getGlobalSettings().modelThinkingLevels ?? {};
  const project = sm.getProjectSettings().modelThinkingLevels ?? {};
  const currentModel = origin?.session?.model;
  const listedKeys = new Set<string>();
  const rows = models.map((model): ModelThinkingRow => {
    const key = modelThinkingKey(model.provider, model.id);
    listedKeys.add(key);
    const globalLevel = global[key];
    const projectLevel = project[key];
    const effectiveLevel = sm.getModelThinkingLevel(model.provider, model.id);
    return {
      provider: model.provider,
      id: model.id,
      reasoning: model.reasoning,
      ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
      levels: getSupportedThinkingLevels(model),
      ...(globalLevel !== undefined ? { globalLevel } : {}),
      ...(projectLevel !== undefined ? { projectLevel } : {}),
      ...(effectiveLevel !== undefined ? { effectiveLevel } : {}),
      isCurrent:
        currentModel !== undefined &&
        currentModel.provider === model.provider &&
        currentModel.id === model.id,
    };
  });
  const unlistedOverrideCount = Object.keys(sm.getAllModelThinkingLevels()).filter(
    (key) => !listedKeys.has(key),
  ).length;
  const defaultLevel = sm.getDefaultThinkingLevel();
  return {
    rows: orderRows(rows),
    ...(defaultLevel !== undefined ? { defaultLevel } : {}),
    projectTrusted: sm.isProjectTrusted(),
    unlistedOverrideCount,
    loadErrors,
  };
}

/** Apply the effective level to the origin session when it runs the edited model. */
function applyToOrigin(
  origin: ModelThinkingOrigin | undefined,
  provider: string,
  modelId: string,
): void {
  const session = origin?.session;
  if (!origin || !session) return;
  const model = session.model;
  if (!model || model.provider !== provider || model.id !== modelId) return;
  const sm = session.settingsManager;
  const level = sm.getModelThinkingLevel(provider, modelId) ?? sm.getDefaultThinkingLevel();
  if (level === undefined) return;
  session.setThinkingLevel(level);
  origin.saveSettingsForSession(session);
  origin.pushState(session);
}

export async function setModelThinking(
  host: SettingsPanelHost,
  source: ModelThinkingModelSource,
  origin: ModelThinkingOrigin | undefined,
  provider: string,
  modelId: string,
  level: string,
): Promise<SettingsWriteOutcome> {
  const key = "modelThinkingLevels";
  const model = source.findModel(provider, modelId);
  if (!model) {
    return failure(
      key,
      "unavailable",
      `${provider}/${modelId} is not available; nothing was saved.`,
    );
  }
  const levels: readonly string[] = getSupportedThinkingLevels(model);
  if (!levels.includes(level)) {
    return failure(
      key,
      "unsupported-level",
      `${provider}/${modelId} does not support thinking level "${level}" (supported: ${levels.join(", ")}).`,
    );
  }
  const outcome = await runSetterWrite(host, key, "session-setter", (sm) =>
    sm.setModelThinkingLevel(provider, modelId, level as SettingsThinkingLevel),
  );
  if (outcome.ok) applyToOrigin(origin, provider, modelId);
  return outcome;
}

export async function clearModelThinking(
  host: SettingsPanelHost,
  source: ModelThinkingModelSource,
  origin: ModelThinkingOrigin | undefined,
  provider: string,
  modelId: string,
): Promise<SettingsWriteOutcome> {
  const key = "modelThinkingLevels";
  if (!source.findModel(provider, modelId)) {
    return failure(
      key,
      "unavailable",
      `${provider}/${modelId} is not available; nothing was saved.`,
    );
  }
  const outcome = await runSetterWrite(host, key, "session-setter", (sm) =>
    sm.removeModelThinkingLevel(provider, modelId),
  );
  if (outcome.ok) applyToOrigin(origin, provider, modelId);
  return outcome;
}

/** The `model-map` handler; `context.origin` must be a `ModelThinkingOrigin`. */
export function createModelMapHandler(source: ModelThinkingModelSource): KindHandler<ModelMapRow> {
  return {
    async write(controller: SettingsPanelController, row, request, context) {
      if (request.kind !== "model-map") {
        return failure(row.key, "invalid", `${row.key} takes set or clear per model`);
      }
      const origin = context.origin as ModelThinkingOrigin | undefined;
      if (request.verb === "set") {
        if (typeof request.level !== "string") {
          return failure(row.key, "invalid", "set needs a level");
        }
        return setModelThinking(
          controller.host,
          source,
          origin,
          request.provider,
          request.modelId,
          request.level,
        );
      }
      return clearModelThinking(controller.host, source, origin, request.provider, request.modelId);
    },
  };
}
