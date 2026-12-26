/**
 * The difference between the models.json entry that exists and the entry an import or update
 * would write, for the confirmation. The replacement is total (D5): everything in the existing
 * entry that the new entry does not carry is lost, and the confirmation says so, with the
 * destinations (origins) that are new listed first.
 */

import { originOf } from "./convert.ts";

type JsonRecord = Record<string, unknown>;

export interface EntryDiff {
  /** The two entries are equal: nothing to write. */
  identical: boolean;
  /** Origins of the new entry that the existing one did not send to (all, when none exists). */
  addedOrigins: string[];
  removedOrigins: string[];
  modelsAdded: string[];
  modelsRemoved: string[];
  modelsChanged: string[];
  /** Provider fields (`name`, `baseUrl`, `api`) whose value differs in an existing entry. */
  fieldsChanged: string[];
  /** Keys the replacement removes: provider keys, and `models[].<key>` of models that stay. */
  droppedKeys: string[];
}

function isRecord(v: unknown): v is JsonRecord {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Structural equality of JSON values; object key order does not matter. */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => jsonEqual(v, b[i]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length && keys.every((k) => k in b && jsonEqual(a[k], b[k]))
    );
  }
  return false;
}

function modelsById(entry: JsonRecord | undefined): Map<string, JsonRecord> {
  const out = new Map<string, JsonRecord>();
  const models = entry?.["models"];
  if (!Array.isArray(models)) return out;
  for (const m of models) {
    if (isRecord(m) && typeof m["id"] === "string") out.set(m["id"], m);
  }
  return out;
}

/** The origins an entry sends requests to: its own base URL and its models'. */
export function entryOrigins(entry: JsonRecord | undefined): string[] {
  const origins = new Set<string>();
  const add = (url: unknown) => {
    const origin = typeof url === "string" ? originOf(url) : undefined;
    if (origin !== undefined) origins.add(origin);
  };
  add(entry?.["baseUrl"]);
  for (const m of modelsById(entry).values()) add(m["baseUrl"]);
  return [...origins].sort();
}

/** Compares the existing entry (if any) with the entry that would replace it. */
export function diffEntries(existing: JsonRecord | undefined, next: JsonRecord): EntryDiff {
  const oldOrigins = new Set(entryOrigins(existing));
  const newOrigins = entryOrigins(next);
  const oldModels = modelsById(existing);
  const newModels = modelsById(next);

  const modelsAdded = [...newModels.keys()].filter((id) => !oldModels.has(id));
  const modelsRemoved = [...oldModels.keys()].filter((id) => !newModels.has(id));
  const modelsChanged: string[] = [];
  const droppedModelKeys = new Set<string>();
  for (const [id, model] of newModels) {
    const before = oldModels.get(id);
    if (!before) continue;
    if (!jsonEqual(before, model)) modelsChanged.push(id);
    for (const key of Object.keys(before)) if (!(key in model)) droppedModelKeys.add(key);
  }

  const droppedKeys: string[] = [];
  const fieldsChanged: string[] = [];
  if (existing) {
    for (const key of Object.keys(existing)) {
      if (!(key in next)) droppedKeys.push(key);
    }
    for (const key of ["name", "baseUrl", "api"]) {
      if (key in existing && !jsonEqual(existing[key], next[key])) fieldsChanged.push(key);
    }
  }
  for (const key of [...droppedModelKeys].sort()) droppedKeys.push(`models[].${key}`);

  return {
    identical: existing !== undefined && jsonEqual(existing, next),
    addedOrigins: newOrigins.filter((o) => !oldOrigins.has(o)),
    removedOrigins: [...oldOrigins].filter((o) => !newOrigins.includes(o)).sort(),
    modelsAdded,
    modelsRemoved,
    modelsChanged,
    fieldsChanged,
    droppedKeys,
  };
}
