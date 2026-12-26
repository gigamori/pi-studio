/**
 * Adding the models of models.dev's `openai` upstream to the models.json provider `openai-codex`
 * (design: `project-notes/specs/models-dev-codex-models.md`). Unlike the provider import, this
 * touches an existing provider that carries no `models.dev/` prefix: it writes `modelOverrides`
 * (a built-in model: only `contextWindow`) or `models` (a model pi does not have) and never an
 * `api`, a `baseUrl`, a `compat` or an `inputLimits`, so pi resolves the destination from the
 * built-in Codex and the ChatGPT sign-in is never sent to the `api.openai.com` of the catalog.
 *
 * Everything here is a pure function except the two that start a temporary `ModelRuntime`:
 * `loadBuiltinCodex` (what pi ships) and `checkCodexWrite` (what pi would resolve from the entry
 * about to be written).
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { originOf, type ModelsJsonModelEntry } from "./convert.ts";
import { jsonEqual } from "./diff.ts";
import { getEffortThinkingLevelMap } from "./reasoning.ts";
import {
  hasModelsDevShape,
  modelsDevCost,
  normalizeModelsDevModel,
  type ModelsDevV2Provider,
} from "./normalize.ts";
import { dropAvailability } from "./validate-entry.ts";

type JsonRecord = Record<string, unknown>;

/** The one pair this operation knows: the models.dev upstream and the models.json provider. */
export const CODEX_TARGET = { upstreamId: "openai", providerId: "openai-codex" } as const;

/** What the exclusion setting holds until the user changes it. */
export const DEFAULT_EXCLUDE_PATTERNS: readonly string[] = ["healthcare", "cyber", "audio"];

/** Used when models.dev lists no limit, as in the provider import. */
const DEFAULT_LIMIT = 4096;

/** The shape of a model id the operation accepts; anything else is not offered. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

/** A model as `models` takes it here: no `api`, `baseUrl` or `compat` (C4). */
export type CodexModelEntry = Omit<ModelsJsonModelEntry, "api" | "baseUrl" | "compat">;

/** A model the user may add. */
export interface CodexCandidate {
  id: string;
  name: string;
  /** models.dev's `limit.context` (C3). */
  contextWindow: number;
  /** What a `models` entry would hold when pi does not have the model. */
  entry: CodexModelEntry;
}

/** The candidates of one catalog, and the ids the exclusion setting removed from them. */
export interface CodexCandidateList {
  candidates: CodexCandidate[];
  /** Ids that met every other condition and matched the exclusion setting. */
  excluded: string[];
}

/** A model of pi's built-in `openai-codex`. */
export interface BuiltinModel {
  id: string;
  api: string;
  baseUrl: string;
  contextWindow: number;
}

/** How a candidate stands against models.json and pi's built-in models. */
export type CodexState = "new" | "builtin" | "existing" | "unchanged";

export interface CodexRow {
  candidate: CodexCandidate;
  state: CodexState;
  /** The default check mark of the picker (C1). `unchanged` rows cannot be chosen. */
  checked: boolean;
  /** The context window in effect now, when there is one. */
  currentContextWindow: number | undefined;
}

/** One chosen id as the confirmation lists it. */
export interface CodexPlanRow {
  id: string;
  name: string;
  /** `modelOverrides`: a built-in model, only `contextWindow`. `models`: a model pi lacks. */
  target: "modelOverrides" | "models";
  /** `models`: a new entry is appended. `modelOverrides`: no override existed before. */
  action: "add" | "replace";
  contextBefore: number | undefined;
  contextAfter: number;
  /** The `models` entry of a built-in id is removed (C5). */
  removesModelEntry: boolean;
  /** Keys the write removes, as `models.<key>` or `modelOverrides.<key>`. */
  droppedKeys: string[];
}

export interface CodexPlan {
  /** The whole `openai-codex` entry to write. Ids that would not change are left out of `rows`. */
  next: JsonRecord;
  rows: CodexPlanRow[];
  /** Nothing differs from what models.json has: write nothing. */
  identical: boolean;
}

function isRecord(v: unknown): v is JsonRecord {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** The exclusion setting as the host reads it: a list of non-empty strings, else the default. */
export function normalizeExcludePatterns(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_EXCLUDE_PATTERNS];
  return value.filter((v): v is string => typeof v === "string" && v.length > 0);
}

/** Whether the id contains a pattern (case-insensitive substring; no glob, no regular expression). */
export function isExcluded(id: string, patterns: readonly string[]): boolean {
  const lower = id.toLowerCase();
  return patterns.some((p) => p.length > 0 && lower.includes(p.toLowerCase()));
}

/**
 * The models of the upstream the operation offers (C2, C6, C9): chat with tool call, not
 * deprecated, served on `responses` (Codex speaks `openai-codex-responses`), a well-formed id,
 * and not matched by the exclusion setting.
 */
export function listCodexCandidates(
  upstream: ModelsDevV2Provider,
  patterns: readonly string[],
): CodexCandidateList {
  const candidates: CodexCandidate[] = [];
  const excluded: string[] = [];
  const seen = new Set<string>();
  for (const raw of Object.values(upstream.models ?? {})) {
    if (!hasModelsDevShape(raw)) continue;
    const source = normalizeModelsDevModel(raw);
    if (source.type !== "chat" || !source.toolCall || source.status === "deprecated") continue;
    if (!source.apis.some((api) => api.protocol === "responses")) continue;
    if (!MODEL_ID.test(source.id) || seen.has(source.id)) continue;
    seen.add(source.id);
    if (isExcluded(source.id, patterns)) {
      excluded.push(source.id);
      continue;
    }
    const thinkingLevelMap = source.reasoning
      ? getEffortThinkingLevelMap(source.reasoningOptions ?? [])
      : undefined;
    const contextWindow = source.contextWindow || DEFAULT_LIMIT;
    candidates.push({
      id: source.id,
      name: source.name || source.id,
      contextWindow,
      entry: {
        id: source.id,
        name: source.name || source.id,
        reasoning: source.reasoning,
        input: source.imageInput ? ["text", "image"] : ["text"],
        cost: modelsDevCost(source.cost),
        contextWindow,
        maxTokens: source.maxTokens || DEFAULT_LIMIT,
        ...(thinkingLevelMap ? { thinkingLevelMap: { ...thinkingLevelMap } } : {}),
      },
    });
  }
  return { candidates, excluded };
}

/** A chat `models[]` entry (no `type`, or `type: "chat"`). A decision or image entry may share its id and is not this operation's. */
function isChatEntry(m: JsonRecord): boolean {
  return m["type"] === undefined || m["type"] === "chat";
}

/** The chat entries of `models[]`; typed entries are left out. */
function modelEntries(provider: JsonRecord | undefined): JsonRecord[] {
  const models = provider?.["models"];
  return Array.isArray(models) ? models.filter(isRecord).filter(isChatEntry) : [];
}

function overrideOf(provider: JsonRecord | undefined, id: string): JsonRecord | undefined {
  const overrides = provider?.["modelOverrides"];
  if (!isRecord(overrides) || !Object.hasOwn(overrides, id)) return undefined;
  const override = overrides[id];
  return isRecord(override) ? override : undefined;
}

/** The context window pi uses for the id now: override, else `models` entry, else built-in. */
function currentContextWindow(
  provider: JsonRecord | undefined,
  id: string,
  builtin: readonly BuiltinModel[],
): number | undefined {
  const fromOverride = overrideOf(provider, id)?.["contextWindow"];
  if (typeof fromOverride === "number") return fromOverride;
  const fromModel = modelEntries(provider).find((m) => m["id"] === id)?.["contextWindow"];
  if (typeof fromModel === "number") return fromModel;
  return builtin.find((m) => m.id === id)?.contextWindow;
}

/**
 * Each candidate's state and default check mark (C1). A row stays `unchanged` when writing it
 * would leave models.json as it is: the built-in value already is models.dev's, or the entry
 * already holds exactly what would be written.
 */
export function classifyCandidates(
  candidates: readonly CodexCandidate[],
  provider: JsonRecord | undefined,
  builtin: readonly BuiltinModel[],
): CodexRow[] {
  const builtinIds = new Set(builtin.map((m) => m.id));
  return candidates.map((candidate) => {
    const id = candidate.id;
    const hasModel = modelEntries(provider).some((m) => m["id"] === id);
    const hasOverride = overrideOf(provider, id) !== undefined;
    const isBuiltin = builtinIds.has(id);
    const hasEntry = hasModel || hasOverride;
    const effective = currentContextWindow(provider, id, builtin);
    let state: CodexState;
    if (!hasEntry && isBuiltin && effective === candidate.contextWindow) state = "unchanged";
    else if (hasEntry) {
      state = planCodexWrite(provider, [candidate], builtin).identical ? "unchanged" : "existing";
    } else state = isBuiltin ? "builtin" : "new";
    return {
      candidate,
      state,
      checked: state === "new" || state === "builtin",
      currentContextWindow: effective,
    };
  });
}

/**
 * The `openai-codex` entry after writing the chosen candidates, and what the confirmation shows
 * (C5, C7, C8). Each chosen id is rewritten as a pair, never merged: a built-in id gets
 * `modelOverrides[id] = { contextWindow }` and loses its `models` entry; any other id gets a
 * `models` entry (replacing one in place, else appended) and loses its override. Ids that are
 * not chosen, and every other key of the provider, stay as they are.
 */
export function planCodexWrite(
  existing: JsonRecord | undefined,
  chosen: readonly CodexCandidate[],
  builtin: readonly BuiltinModel[],
): CodexPlan {
  const builtinIds = new Set(builtin.map((m) => m.id));
  const next: JsonRecord = existing ? { ...existing } : {};
  const hadModels = Array.isArray(existing?.["models"]);
  const models: unknown[] = hadModels ? [...(existing!["models"] as unknown[])] : [];
  const hadOverrides = isRecord(existing?.["modelOverrides"]);
  // Null prototype, so that no id can reach `Object.prototype` through the key.
  const overrides: JsonRecord = Object.assign(
    Object.create(null) as JsonRecord,
    hadOverrides ? (existing!["modelOverrides"] as JsonRecord) : {},
  );
  const rows: CodexPlanRow[] = [];
  const done = new Set<string>();
  let modelsTouched = false;
  let overridesTouched = false;

  for (const candidate of chosen) {
    const id = candidate.id;
    if (done.has(id)) continue;
    done.add(id);
    const at = models.findIndex((m) => isRecord(m) && isChatEntry(m) && m["id"] === id);
    const oldModel = at === -1 ? undefined : (models[at] as JsonRecord);
    const oldOverride = overrideOf(existing, id);
    const contextBefore = currentContextWindow(existing, id, builtin);
    const row: Omit<CodexPlanRow, "target" | "action" | "removesModelEntry" | "droppedKeys"> = {
      id,
      name: candidate.name,
      contextBefore,
      contextAfter: candidate.contextWindow,
    };
    if (builtinIds.has(id)) {
      const written = { contextWindow: candidate.contextWindow };
      if (oldModel === undefined && oldOverride !== undefined && jsonEqual(oldOverride, written)) {
        continue;
      }
      if (oldModel !== undefined) {
        models.splice(at, 1);
        modelsTouched = true;
      }
      overrides[id] = written;
      overridesTouched = true;
      rows.push({
        ...row,
        target: "modelOverrides",
        action: oldOverride === undefined ? "add" : "replace",
        removesModelEntry: oldModel !== undefined,
        droppedKeys: [
          ...(oldModel ? Object.keys(oldModel).map((k) => `models.${k}`) : []),
          ...Object.keys(oldOverride ?? {})
            .filter((k) => k !== "contextWindow")
            .map((k) => `modelOverrides.${k}`),
        ],
      });
      continue;
    }
    if (
      oldOverride === undefined &&
      oldModel !== undefined &&
      jsonEqual(oldModel, candidate.entry)
    ) {
      continue;
    }
    if (at === -1) models.push({ ...candidate.entry });
    else models[at] = { ...candidate.entry };
    modelsTouched = true;
    if (oldOverride !== undefined) {
      delete overrides[id];
      overridesTouched = true;
    }
    rows.push({
      ...row,
      target: "models",
      action: oldModel === undefined ? "add" : "replace",
      removesModelEntry: false,
      droppedKeys: [
        ...Object.keys(oldModel ?? {})
          .filter((k) => !(k in candidate.entry))
          .map((k) => `models.${k}`),
        ...Object.keys(oldOverride ?? {}).map((k) => `modelOverrides.${k}`),
      ],
    });
  }

  if (modelsTouched) {
    if (models.length > 0) next["models"] = models;
    else delete next["models"];
  }
  if (overridesTouched) {
    if (Object.keys(overrides).length > 0) next["modelOverrides"] = overrides;
    else delete next["modelOverrides"];
  }
  return { next, rows, identical: rows.length === 0 };
}

/** What a temporary runtime needs besides the entry. */
export interface RuntimeSetup {
  /** The real `models-store.json`; copied, so pi.dev's distributed ids count as built-in. */
  storePath?: string;
  /** Where the temporary directory is made. Defaults to the OS temp directory. */
  tmpRoot?: string;
}

/**
 * Runs `use` on a runtime over a temporary models.json holding `providers`; removes the directory
 * after. When a store is copied, the runtime refreshes the Codex provider without the network,
 * because the stored layer (the ids pi.dev distributes) is applied only by a refresh.
 */
async function withTemporaryRuntime<T>(
  providers: Record<string, unknown>,
  setup: RuntimeSetup,
  use: (runtime: ModelRuntime) => T,
): Promise<T> {
  const dir = fs.mkdtempSync(path.join(setup.tmpRoot ?? os.tmpdir(), "pi-studio-models-dev-"));
  try {
    const modelsPath = path.join(dir, "models.json");
    const storePath = path.join(dir, "models-store.json");
    fs.writeFileSync(modelsPath, JSON.stringify({ providers }), "utf-8");
    const hasStore = setup.storePath !== undefined && fs.existsSync(setup.storePath);
    if (hasStore) fs.copyFileSync(setup.storePath!, storePath);
    const runtime = await ModelRuntime.create({
      modelsPath,
      authPath: path.join(dir, "auth.json"),
      modelsStorePath: storePath,
      refreshOnCreate: false,
    });
    if (hasStore)
      await runtime.refresh({ providers: [CODEX_TARGET.providerId], allowNetwork: false });
    return use(runtime);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function codexModels(runtime: ModelRuntime): BuiltinModel[] {
  return runtime.getModels(CODEX_TARGET.providerId).map((m) => ({
    id: m.id,
    api: m.api,
    baseUrl: m.baseUrl,
    contextWindow: m.contextWindow,
  }));
}

/**
 * The models pi ships for `openai-codex`: a runtime over an empty models.json and a copy of the
 * real store, so that a model written only in models.json is never counted as built-in.
 */
export function loadBuiltinCodex(setup: RuntimeSetup = {}): Promise<BuiltinModel[]> {
  return withTemporaryRuntime({}, setup, codexModels);
}

/**
 * The ids of the providers pi ships, from the same kind of runtime as `loadBuiltinCodex`: no
 * models.json and no extension, so an id that models.json alone adds is never one of them.
 */
export function loadBuiltinProviderIds(setup: RuntimeSetup = {}): Promise<Set<string>> {
  return withTemporaryRuntime(
    {},
    setup,
    (runtime) => new Set(runtime.getProviders().map((p) => p.id)),
  );
}

/** What the written entry must resolve to for one chosen id. */
export interface CodexExpectation {
  id: string;
  contextWindow: number;
}

/**
 * The check before a write (C8): pi accepts the entry, and every chosen id resolves to the api
 * and the origin of the built-in Codex and to the context window that is about to be written.
 * Returns the reason when it does not, so nothing is written.
 */
export function checkCodexWrite(
  entry: JsonRecord,
  expected: readonly CodexExpectation[],
  builtin: readonly BuiltinModel[],
  setup: RuntimeSetup = {},
): Promise<string | undefined> {
  const apis = new Set(builtin.map((m) => m.api));
  const origins = new Set(builtin.map((m) => originOf(m.baseUrl)));
  return withTemporaryRuntime({ [CODEX_TARGET.providerId]: entry }, setup, (runtime) => {
    if (apis.size === 0) return "pi's built-in openai-codex models could not be determined.";
    const error = dropAvailability(runtime.getError());
    if (error) return error;
    const resolved = new Map(codexModels(runtime).map((m) => [m.id, m]));
    for (const { id, contextWindow } of expected) {
      const model = resolved.get(id);
      if (!model) return `${id} does not resolve to a model of ${CODEX_TARGET.providerId}.`;
      if (!apis.has(model.api)) {
        return `${id} would use the api "${model.api}", not the built-in Codex's.`;
      }
      const origin = originOf(model.baseUrl);
      if (!origins.has(origin)) {
        return `${id} would send requests to ${origin ?? model.baseUrl}, not the built-in Codex's destination.`;
      }
      if (model.contextWindow !== contextWindow) {
        return `${id} would have a context window of ${model.contextWindow}, not ${contextWindow}.`;
      }
    }
    return undefined;
  });
}
