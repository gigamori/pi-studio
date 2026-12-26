/**
 * The model pairs of the settings panel: settings that name a model by a provider and a model id
 * (and, for a child session level, a thinking level). The panel shows each pair as one row and
 * writes it in one request, so a pair is never saved half filled and never names a model the
 * current credentials do not give.
 *
 * This table decides only which keys are grouped into one row. The rows themselves still come from
 * the manifest (`buildVscodeRows`) and from `SETTINGS_ROWS`; a test pins that every key here is one
 * of them (`unknownModelPairKeys`). The keys of a child session pair come from
 * `getChildSessionModelKeysAbsolute`, never from a template literal.
 *
 * `emptyMeaning` and `partialEffect` are what a reader of the pair does when it is empty and when
 * only one of its provider and model is set (the panel shows both).
 */

import { CHILD_SESSION_LEVELS, getChildSessionModelKeysAbsolute } from "../child-session-levels.ts";

/** The prefix of the key a pair row is written under (`modelPair:shellReview`). */
export const MODEL_PAIR_KEY_PREFIX = "modelPair:";

export interface ModelPairDef {
  /** `default`, `shellReview`, `taskflowRouter` or `childSession.<level>`. */
  id: string;
  label: string;
  /** Where the keys live: the global settings.json, or the `pi.*` VS Code settings. */
  store: "settings-json" | "vscode";
  /** Full keys: a settings.json dot path, or a `pi.`-prefixed VS Code key. */
  providerKey: string;
  modelKey: string;
  /** Only a child session pair has a thinking level. */
  thinkingKey?: string;
  /** What it means that both provider and model are empty. */
  emptyMeaning: string;
  /** What happens when only one of provider and model is set. */
  partialEffect: string;
}

const CHILD_SESSION_PAIRS: ModelPairDef[] = CHILD_SESSION_LEVELS.map((level) => {
  const [providerKey, modelKey, thinkingKey] = getChildSessionModelKeysAbsolute(level);
  return {
    id: `childSession.${level}`,
    label: `Subagent model (${level})`,
    store: "vscode",
    providerKey,
    modelKey,
    thinkingKey,
    emptyMeaning: `The ${level} level is not offered to subagents.`,
    partialEffect: `The ${level} level is half set: every subagent level is disabled until the pair is complete or cleared.`,
  };
});

export const MODEL_PAIRS: readonly ModelPairDef[] = [
  {
    id: "default",
    label: "Default model",
    store: "settings-json",
    providerKey: "defaultProvider",
    modelKey: "defaultModel",
    emptyMeaning: "pi picks the first model that is available.",
    partialEffect: "pi ignores the default model until both provider and model are set.",
  },
  {
    id: "shellReview",
    label: "Shell review model",
    store: "vscode",
    providerKey: "pi.workspaceSandbox.shellReviewProvider",
    modelKey: "pi.workspaceSandbox.shellReviewModel",
    emptyMeaning: "Shell review uses the model of the session.",
    partialEffect: "Shell review fails because it cannot resolve a model.",
  },
  {
    id: "taskflowRouter",
    label: "Taskflow router model",
    store: "vscode",
    providerKey: "pi.taskflow.routerProvider",
    modelKey: "pi.taskflow.routerModel",
    emptyMeaning: "The router agents use the model their definition names.",
    partialEffect: "The router treats the pair as unset and uses the model its definition names.",
  },
  ...CHILD_SESSION_PAIRS,
];

/** The pair a row key (`modelPair:<id>`) names, or `undefined`. */
export function findModelPairByKey(key: string): ModelPairDef | undefined {
  if (!key.startsWith(MODEL_PAIR_KEY_PREFIX)) return undefined;
  const id = key.slice(MODEL_PAIR_KEY_PREFIX.length);
  return MODEL_PAIRS.find((pair) => pair.id === id);
}

export function modelPairKey(pair: Pick<ModelPairDef, "id">): string {
  return `${MODEL_PAIR_KEY_PREFIX}${pair.id}`;
}

export function modelPairSettingKeys(pair: ModelPairDef): string[] {
  return [pair.providerKey, pair.modelKey, ...(pair.thinkingKey ? [pair.thinkingKey] : [])];
}

/** The pair a setting key (a settings.json path or a full VS Code key) is one of the keys of. */
export function modelPairOfSettingKey(settingKey: string): ModelPairDef | undefined {
  return MODEL_PAIRS.find((pair) => modelPairSettingKeys(pair).includes(settingKey));
}

/**
 * The keys of `pairs` that are no row of the store they name: a VS Code pair's keys must be keys
 * of the manifest, a settings.json pair's keys must be `SETTINGS_ROWS` keys.
 */
export function unknownModelPairKeys(
  pairs: readonly ModelPairDef[],
  vscodeKeys: ReadonlySet<string>,
  settingsKeys: ReadonlySet<string>,
): string[] {
  return pairs.flatMap((pair) => {
    const known = pair.store === "vscode" ? vscodeKeys : settingsKeys;
    return modelPairSettingKeys(pair).filter((key) => !known.has(key));
  });
}
