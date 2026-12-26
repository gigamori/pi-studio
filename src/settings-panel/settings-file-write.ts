/**
 * Direct write of one global settings.json key that SettingsManager has no setter for
 * (`defaultTools`; the `codemode.*` keys of a later stage).
 *
 * Copied logic (class C): the lock-then-read-modify-write of pi `FileSettingsStorage.withLock` and
 * `acquireLockSyncWithRetry`, packages/coding-agent/src/core/settings-manager.ts:316-383 at
 * v1.1.0 (`abe508e1b`). Same package (`proper-lockfile` 4.1.2), same lock options
 * (`realpath: false`), same retry (10 attempts, 20 ms apart), same file path, so the pi CLI and
 * this writer exclude each other. Remove when upstream exports a setter for the key or the
 * settings storage.
 *
 * Differences from upstream, all deliberate:
 * - The new value is computed from the value in the file, read under the lock (`transform`),
 *   not from an in-memory snapshot. Only the one key at `keyPath` changes; every other key and
 *   every sibling of a nested key is written back as read.
 * - A global file that does not parse is never written (upstream skips its save in that case).
 * - An empty array is never written: the key is removed instead. For `defaultTools`, `[]`
 *   would disable every tool, including read/bash/edit/write.
 * - Legacy-format migration is not applied; keys are written back as they were read.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import lockfile from "proper-lockfile";

/** Returned by a transform to remove the key. */
export const DELETE_SETTING: unique symbol = Symbol("delete-setting");

/** Computes the next value from the value currently in the file (`undefined` when absent). */
export type SettingTransform = (current: unknown) => unknown;

export type SettingsFileWriteFailure = "locked" | "corrupt" | "not-object" | "rejected" | "io";

export class SettingsFileWriteError extends Error {
  constructor(
    readonly reason: SettingsFileWriteFailure,
    message: string,
  ) {
    super(message);
    this.name = "SettingsFileWriteError";
  }
}

export interface SettingsFileWriteResult {
  path: string;
  /** False when the key was already absent and removal was requested. */
  written: boolean;
  before: unknown;
  /** The value now in the file, `undefined` when the key was removed. */
  after: unknown;
}

const LOCK_MAX_ATTEMPTS = 10;
const LOCK_RETRY_DELAY_MS = 20;

export function globalSettingsFilePath(agentDir: string): string {
  return join(agentDir, "settings.json");
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function acquireLockSyncWithRetry(path: string): () => void {
  for (let attempt = 1; ; attempt++) {
    try {
      return lockfile.lockSync(path, { realpath: false });
    } catch (error) {
      if (errorCode(error) !== "ELOCKED") {
        throw new SettingsFileWriteError("io", `Could not lock ${path}: ${String(error)}`);
      }
      if (attempt >= LOCK_MAX_ATTEMPTS) {
        throw new SettingsFileWriteError(
          "locked",
          `${path} is locked by another writer (gave up after ${LOCK_MAX_ATTEMPTS} attempts)`,
        );
      }
      const start = Date.now();
      while (Date.now() - start < LOCK_RETRY_DELAY_MS) {
        // Synchronous wait, as upstream does, so the lock is held only inside this call.
      }
    }
  }
}

function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lock the global settings.json under `agentDir`, apply `transform` to the value at `keyPath`
 * (dot-separated, a fixed key from the row table) and write the file back.
 */
export function writeGlobalSettingsKey(
  agentDir: string,
  keyPath: string,
  transform: SettingTransform,
): SettingsFileWriteResult {
  const segments = keyPath.split(".");
  if (segments.some((s) => s.length === 0)) {
    throw new SettingsFileWriteError("rejected", `Invalid settings key path: ${keyPath}`);
  }
  const path = globalSettingsFilePath(agentDir);
  let release: (() => void) | undefined;
  try {
    const fileExists = existsSync(path);
    if (fileExists) release = acquireLockSyncWithRetry(path);
    const current = fileExists ? readFileSync(path, "utf-8") : undefined;

    let root: unknown;
    try {
      root = current ? JSON.parse(stripBom(current)) : {};
    } catch (error) {
      throw new SettingsFileWriteError(
        "corrupt",
        `${path} is not valid JSON; not writing over it (${String(error)})`,
      );
    }
    if (!isPlainObject(root)) {
      throw new SettingsFileWriteError("not-object", `${path} does not hold a JSON object`);
    }

    let parent: Record<string, unknown> = root;
    for (const segment of segments.slice(0, -1)) {
      const child = parent[segment];
      if (child === undefined) {
        parent = {};
        break;
      }
      if (!isPlainObject(child)) {
        throw new SettingsFileWriteError(
          "not-object",
          `${keyPath}: "${segment}" in ${path} is not an object`,
        );
      }
      parent = child;
    }
    const leaf = segments[segments.length - 1]!;
    const before = parent[leaf];

    let next = transform(before === undefined ? undefined : structuredClone(before));
    if (Array.isArray(next) && next.length === 0) next = DELETE_SETTING;

    if (next === DELETE_SETTING && before === undefined) {
      return { path, written: false, before, after: undefined };
    }

    let target: Record<string, unknown> = root;
    for (const segment of segments.slice(0, -1)) {
      const child = target[segment];
      if (child === undefined) {
        const created: Record<string, unknown> = {};
        target[segment] = created;
        target = created;
      } else {
        target = child as Record<string, unknown>;
      }
    }
    if (next === DELETE_SETTING) {
      delete target[leaf];
    } else {
      target[leaf] = next;
    }

    if (!release) {
      const dir = dirname(path);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      release = acquireLockSyncWithRetry(path);
    }
    writeFileSync(path, JSON.stringify(root, null, 2), "utf-8");
    return { path, written: true, before, after: next === DELETE_SETTING ? undefined : next };
  } finally {
    if (release) release();
  }
}
