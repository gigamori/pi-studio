// store.ts — where the downloaded Claude Agent SDK lives: `<root>/<version>/`, with `root` being
// `<globalStorage>/claude-agent-sdk`. A version is written into `.staging-*`, marked by
// `.pi-studio-sdk.json` (the last file written) and renamed into place, so a `<version>/` that has
// the marker is complete. Everything that writes under `root` runs under a `proper-lockfile` lock
// (`<root>.lock`), so several VS Code windows never extract at once and a `.staging-*` seen under
// the lock is a leftover.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import lockfile from "proper-lockfile";
import { fetchSdkTarball, type FetchLike } from "./fetch.ts";
import { type SdkPin } from "./pin.ts";
import { DEFAULT_TAR_LIMITS, readTarball, type TarEntry, type TarLimits } from "./tar.ts";

export const SDK_MARKER_FILE = ".pi-studio-sdk.json";
const STAGING_PREFIX = ".staging-";
const VERSION_DIR = /^\d+\.\d+\.\d+$/;
const RENAME_ATTEMPTS = 5;
const RENAME_DELAY_MS = 100;

export type SdkStoreErrorKind = "lock" | "compromised" | "verify" | "io";

export class SdkStoreError extends Error {
  readonly kind: SdkStoreErrorKind;
  constructor(kind: SdkStoreErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SdkStoreError";
    this.kind = kind;
  }
}

export interface SdkLockOptions {
  readonly stale?: number;
  readonly update?: number;
  readonly retries?: { retries: number; minTimeout: number; maxTimeout: number };
}

const DEFAULT_LOCK: Required<SdkLockOptions> = {
  stale: 30_000,
  update: 5_000,
  retries: { retries: 90, minTimeout: 1_000, maxTimeout: 1_000 },
};

export interface SdkStoreOptions {
  /** `<globalStorage>/claude-agent-sdk`. Created when missing. */
  readonly root: string;
  readonly pin: SdkPin;
  readonly registry?: string;
  readonly fetchImpl?: FetchLike;
  readonly fetchTimeoutMs?: number;
  readonly fetchMaxBytes?: number;
  readonly signal?: AbortSignal;
  readonly tarLimits?: TarLimits;
  readonly lock?: SdkLockOptions;
  readonly log?: (line: string) => void;
  readonly now?: () => Date;
}

export interface InstalledSdk {
  /** `<root>/<version>`: holds package.json and sdk.mjs. */
  readonly dir: string;
  readonly version: string;
  readonly integrity: string;
}

export interface SdkMarker {
  version: string;
  integrity: string;
  files: number;
  extractedAt: string;
}

export type SdkInspection =
  | { state: "ready"; sdk: InstalledSdk }
  | { state: "absent" }
  | { state: "unmarked" | "mismatch"; dir: string };

export interface SdkCleanup {
  /** Directories removed. */
  readonly removed: string[];
  /** Directories left in place, with the error code (EBUSY, EPERM, …). Retried by the next cleanup. */
  readonly skipped: { path: string; code: string }[];
}

function versionDir(root: string, pin: SdkPin): string {
  return path.join(root, pin.version);
}

function errorCode(error: unknown): string {
  const code =
    typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : "unknown";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readMarker(dir: string): SdkMarker | undefined {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(path.join(dir, SDK_MARKER_FILE), "utf8"));
    if (typeof value !== "object" || value === null) return undefined;
    const { version, integrity, files, extractedAt } = value as Record<string, unknown>;
    if (typeof version !== "string" || typeof integrity !== "string") return undefined;
    if (typeof files !== "number" || typeof extractedAt !== "string") return undefined;
    return { version, integrity, files, extractedAt };
  } catch {
    return undefined;
  }
}

/** Whether `<root>/<pin.version>` is a complete extraction of the pinned tarball. Reads only; takes no lock. */
export function inspectSdk(root: string, pin: SdkPin): SdkInspection {
  const dir = versionDir(root, pin);
  if (!fs.existsSync(dir)) return { state: "absent" };
  const marker = readMarker(dir);
  if (marker === undefined) return { state: "unmarked", dir };
  if (marker.version !== pin.version || marker.integrity !== pin.integrity)
    return { state: "mismatch", dir };
  return { state: "ready", sdk: { dir, version: pin.version, integrity: pin.integrity } };
}

interface Held {
  release: () => Promise<void>;
  compromised: () => Error | undefined;
}

async function acquire(
  root: string,
  options: SdkLockOptions | undefined,
  log: (line: string) => void,
): Promise<Held> {
  fs.mkdirSync(root, { recursive: true });
  const settings = { ...DEFAULT_LOCK, ...options };
  let lost: Error | undefined;
  let release: () => Promise<void>;
  try {
    release = await lockfile.lock(root, {
      stale: settings.stale,
      update: settings.update,
      retries: settings.retries,
      realpath: false,
      onCompromised: (error) => {
        lost = error;
        log(`the lock on ${root} was lost: ${error.message}`);
      },
    });
  } catch (error) {
    if (errorCode(error) === "ELOCKED") {
      throw new SdkStoreError("lock", `another window holds the lock on ${root}`, { cause: error });
    }
    throw new SdkStoreError("io", `cannot lock ${root}: ${messageOf(error)}`, { cause: error });
  }
  return { release, compromised: () => lost };
}

async function withLock<T>(
  root: string,
  options: SdkLockOptions | undefined,
  log: (line: string) => void,
  run: (held: Held) => Promise<T>,
): Promise<T> {
  const held = await acquire(root, options, log);
  try {
    return await run(held);
  } finally {
    await held
      .release()
      .catch((error: unknown) => log(`releasing the lock on ${root}: ${messageOf(error)}`));
  }
}

function throwIfCompromised(held: Held): void {
  const lost = held.compromised();
  if (lost !== undefined)
    throw new SdkStoreError(
      "compromised",
      `the lock was lost during the install: ${lost.message}`,
      { cause: lost },
    );
}

function removeTree(target: string): void {
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const code = errorCode(error);
      if (
        (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") ||
        attempt === RENAME_ATTEMPTS
      ) {
        throw new SdkStoreError("io", `cannot move ${from} to ${to}: ${messageOf(error)}`, {
          cause: error,
        });
      }
      await new Promise((resolve) => setTimeout(resolve, RENAME_DELAY_MS));
    }
  }
}

/** Writes `entries` under `stagingDir`. A file is created with `wx`, so nothing is overwritten. */
export function writeEntries(stagingDir: string, entries: readonly TarEntry[]): number {
  let files = 0;
  for (const entry of entries) {
    const target = path.join(stagingDir, ...entry.path.split("/"));
    const relative = path.relative(stagingDir, target);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new SdkStoreError(
        "verify",
        `an entry would be written outside the staging directory: ${entry.path}`,
      );
    }
    if (entry.kind === "directory") {
      fs.mkdirSync(target, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.data, { flag: "wx", mode: 0o644 });
    files++;
  }
  return files;
}

function verifyExtraction(stagingDir: string, pin: SdkPin): void {
  let manifest: { name?: unknown; version?: unknown };
  try {
    manifest = JSON.parse(
      fs.readFileSync(path.join(stagingDir, "package.json"), "utf8"),
    ) as typeof manifest;
  } catch (error) {
    throw new SdkStoreError(
      "verify",
      `the tarball has no readable package.json: ${messageOf(error)}`,
      { cause: error },
    );
  }
  if (manifest.name !== pin.name || manifest.version !== pin.version) {
    throw new SdkStoreError(
      "verify",
      `the tarball's package.json is ${String(manifest.name)}@${String(manifest.version)}, not ${pin.name}@${pin.version}`,
    );
  }
  if (!fs.statSync(path.join(stagingDir, "sdk.mjs"), { throwIfNoEntry: false })?.isFile()) {
    throw new SdkStoreError("verify", "the tarball has no sdk.mjs");
  }
}

/**
 * Makes `<root>/<version>/` hold the pinned SDK and resolves with it. Returns at once when it is
 * already there and marked. Otherwise it takes the lock (waiting for another window's install),
 * looks again, discards an unmarked directory, downloads, verifies the sha512, extracts into
 * `.staging-*` and renames. A failure leaves no `<version>/` and no `.staging-*`.
 * Rejects with SdkFetchError, TarError or SdkStoreError.
 */
export async function installSdk(options: SdkStoreOptions): Promise<InstalledSdk> {
  const { root, pin } = options;
  const log = options.log ?? (() => undefined);
  const early = inspectSdk(root, pin);
  if (early.state === "ready") return early.sdk;

  return withLock(root, options.lock, log, async (held) => {
    const again = inspectSdk(root, pin);
    if (again.state === "ready") {
      log(`${pin.version} was installed by another window`);
      return again.sdk;
    }
    if (again.state !== "absent") {
      log(
        `removing ${again.dir}: ${again.state === "unmarked" ? "no marker" : "marker of another tarball"}`,
      );
      removeTree(again.dir);
    }

    log(`downloading ${pin.name}@${pin.version}`);
    const tarball = await fetchSdkTarball(pin, {
      registry: options.registry,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.fetchTimeoutMs,
      maxBytes: options.fetchMaxBytes,
      signal: options.signal,
    });
    log(
      `downloaded ${tarball.bytes.byteLength} bytes from ${tarball.finalUrl}; sha512 matches the pin`,
    );
    const entries = readTarball(tarball.bytes, options.tarLimits ?? DEFAULT_TAR_LIMITS);
    throwIfCompromised(held);

    const staging = path.join(
      root,
      `${STAGING_PREFIX}${pin.version}-${process.pid}-${crypto.randomBytes(4).toString("hex")}`,
    );
    fs.mkdirSync(staging);
    try {
      const files = writeEntries(staging, entries);
      verifyExtraction(staging, pin);
      const marker: SdkMarker = {
        version: pin.version,
        integrity: pin.integrity,
        files,
        extractedAt: (options.now?.() ?? new Date()).toISOString(),
      };
      fs.writeFileSync(path.join(staging, SDK_MARKER_FILE), `${JSON.stringify(marker)}\n`, {
        flag: "wx",
      });
      throwIfCompromised(held);
      const dir = versionDir(root, pin);
      await renameWithRetry(staging, dir);
      log(`installed ${files} files into ${dir}`);
      return { dir, version: pin.version, integrity: pin.integrity };
    } catch (error) {
      try {
        removeTree(staging);
      } catch (cleanupError) {
        log(`cannot remove ${staging}: ${messageOf(cleanupError)}`);
      }
      throw error;
    }
  });
}

/**
 * Removes every version directory other than the pinned one and every `.staging-*`, under the lock.
 * A directory that cannot be removed (EBUSY, EPERM, …) is skipped and reported. Nothing else under
 * `root` is touched.
 */
export async function cleanupSdkStore(
  options: Pick<SdkStoreOptions, "root" | "pin" | "lock" | "log"> & {
    removePath?: (target: string) => void;
  },
): Promise<SdkCleanup> {
  const { root, pin } = options;
  const log = options.log ?? (() => undefined);
  const remove = options.removePath ?? removeTree;
  const result: SdkCleanup = { removed: [], skipped: [] };
  if (!fs.existsSync(root)) return result;
  return withLock(root, options.lock, log, async () => {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const isStaging = entry.name.startsWith(STAGING_PREFIX);
      const isOldVersion = VERSION_DIR.test(entry.name) && entry.name !== pin.version;
      if (!isStaging && !isOldVersion) continue;
      const target = path.join(root, entry.name);
      try {
        remove(target);
        result.removed.push(target);
        log(`removed ${target}`);
      } catch (error) {
        result.skipped.push({ path: target, code: errorCode(error) });
        log(`cannot remove ${target} (${errorCode(error)}); the next cleanup retries`);
      }
    }
    return result;
  });
}
