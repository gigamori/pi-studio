// source.ts — where the pi-claude-agent-sdk provider gets the Claude Agent SDK from, in a host that
// loads it from a directory instead of importing it: the registry of the host's source, the
// directory loader, and the local places a ready SDK can be found. It never imports `vscode` (the
// web host bundles it); the VS Code side that downloads is manager.ts.
//
// The order of the places (resolveLocalSdk), first match wins:
//   1. `pi.claudeAgentSdk.path`: a directory the user put there. Never skipped: when it is set and
//      does not hold the pinned SDK the result is a failure, not a fall-through.
//   2. the dev build's copy `<extension>/dist/node_modules/@anthropic-ai/claude-agent-sdk`, only
//      when its version is the pin's.
//   3. the version directory under `<globalStorage>/claude-agent-sdk/`.
//   4. a download (manager.ts), which ends in 3.
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import type { ClaudeAgentSdk, ClaudeAgentSdkSource } from "@gigamori/pi-claude-agent-sdk";
import { SDK_PACKAGE_NAME, type SdkPin } from "./pin.ts";
import type { SdkInspection } from "./store.ts";

/** The `code` the provider treats as "the host has told the user already" (no provider error). */
export const SDK_UNAVAILABLE_CODE = "CLAUDE_AGENT_SDK_UNAVAILABLE";

/** The entry file of the SDK package that the loader imports. */
export const SDK_ENTRY_FILE = "sdk.mjs";

/** The Error `ClaudeAgentSdkSource.load` rejects with when the SDK cannot be used now. */
export class SdkUnavailableError extends Error {
  readonly code = SDK_UNAVAILABLE_CODE;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SdkUnavailableError";
  }
}

/** The SDK directory is not the pinned package. `message` says what is wrong, without a fix. */
export class SdkPackageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SdkPackageError";
  }
}

export interface SdkPackage {
  /** The directory that holds `package.json` and `sdk.mjs`. */
  readonly dir: string;
  readonly version: string;
  /** `claudeCodeVersion` of the SDK's package.json: the `claude` CLI version it is built for. */
  readonly claudeCodeVersion: string | undefined;
}

/**
 * Checks that `dir` is the pinned SDK package: `package.json` names it and has the pin's version,
 * and the entry file exists. Throws SdkPackageError otherwise.
 */
export function verifySdkPackage(dir: string, pin: Pick<SdkPin, "version">): SdkPackage {
  let manifest: unknown;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new SdkPackageError(
      code === "ENOENT"
        ? `${dir} has no package.json`
        : `cannot read the package.json in ${dir}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const record =
    typeof manifest === "object" && manifest !== null ? (manifest as Record<string, unknown>) : {};
  if (record.name !== SDK_PACKAGE_NAME) {
    throw new SdkPackageError(
      `the package.json in ${dir} names ${JSON.stringify(record.name)}, not ${SDK_PACKAGE_NAME}`,
    );
  }
  if (record.version !== pin.version) {
    throw new SdkPackageError(
      `the SDK in ${dir} is version ${JSON.stringify(record.version)}, but this build of Pi Studio needs ${pin.version}`,
    );
  }
  let entry: fs.Stats | undefined;
  try {
    entry = fs.statSync(path.join(dir, SDK_ENTRY_FILE));
  } catch {
    entry = undefined;
  }
  if (!entry?.isFile()) throw new SdkPackageError(`${dir} has no ${SDK_ENTRY_FILE}`);
  const claudeCodeVersion =
    typeof record.claudeCodeVersion === "string" ? record.claudeCodeVersion : undefined;
  return { dir, version: pin.version, claudeCodeVersion };
}

export type SdkOrigin = "path-setting" | "dev-copy" | "storage";

export interface ResolvedSdk extends SdkPackage {
  readonly origin: SdkOrigin;
}

export type LocalResolution =
  | { kind: "ready"; sdk: ResolvedSdk }
  /** `pi.claudeAgentSdk.path` is set and is not the pinned SDK. */
  | { kind: "invalid-path"; message: string }
  /** A directory of the store is marked complete but is not the pinned SDK. */
  | { kind: "damaged-storage"; message: string }
  /** Nothing local: the next place is a download. */
  | { kind: "none" };

export interface LocalResolutionOptions {
  readonly pin: SdkPin;
  /** `pi.claudeAgentSdk.path` as set; "" or blank means unset. */
  readonly pathSetting: string;
  /** The dev build's copy of the SDK, when there is one to look at. */
  readonly devCopyDir?: string;
  /** `<globalStorage>/claude-agent-sdk`. */
  readonly storeRoot: string;
  /**
   * Looks into the store (store.ts `inspectSdk`). Passed in so that this module, which the web
   * host bundles, does not import the download code.
   */
  readonly inspectStore: (root: string, pin: SdkPin) => SdkInspection;
  readonly log?: (line: string) => void;
}

/** The dev build's copy of the SDK inside an extension directory. */
export function devCopyDirOf(extensionPath: string): string {
  return path.join(extensionPath, "dist", "node_modules", ...SDK_PACKAGE_NAME.split("/"));
}

/** Looks for the pinned SDK in the local places, in order. Reads only. */
export function resolveLocalSdk(options: LocalResolutionOptions): LocalResolution {
  const { pin } = options;
  const log = options.log ?? (() => undefined);

  const configured = options.pathSetting.trim();
  if (configured !== "") {
    if (!path.isAbsolute(configured)) {
      return {
        kind: "invalid-path",
        message: `pi.claudeAgentSdk.path must be an absolute path, but it is ${JSON.stringify(configured)}`,
      };
    }
    try {
      return {
        kind: "ready",
        sdk: { ...verifySdkPackage(configured, pin), origin: "path-setting" },
      };
    } catch (error) {
      return {
        kind: "invalid-path",
        message: `pi.claudeAgentSdk.path: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  if (options.devCopyDir !== undefined && fs.existsSync(options.devCopyDir)) {
    try {
      return {
        kind: "ready",
        sdk: { ...verifySdkPackage(options.devCopyDir, pin), origin: "dev-copy" },
      };
    } catch (error) {
      log(
        `not using the dev build's copy of the SDK: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const stored = options.inspectStore(options.storeRoot, pin);
  if (stored.state === "ready") {
    try {
      return {
        kind: "ready",
        sdk: { ...verifySdkPackage(stored.sdk.dir, pin), origin: "storage" },
      };
    } catch (error) {
      return {
        kind: "damaged-storage",
        message: `the downloaded SDK in ${stored.sdk.dir} is damaged: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  return { kind: "none" };
}

/** Imports the module in `importModule`'s terms; replaced by tests. */
export type ImportModule = (specifier: string) => Promise<unknown>;

/**
 * Imports `<dir>/sdk.mjs` and returns the two functions the provider calls. `dir` is trusted to be
 * the pinned package (verifySdkPackage) by the caller.
 */
export async function loadSdkFromDir(
  dir: string,
  importModule: ImportModule = (specifier) => import(specifier),
): Promise<{ sdk: ClaudeAgentSdk; packageDir: string }> {
  const entry = pathToFileURL(path.join(dir, SDK_ENTRY_FILE)).href;
  const mod = (await importModule(entry)) as Partial<ClaudeAgentSdk> | null;
  if (typeof mod?.query !== "function" || typeof mod.createSdkMcpServer !== "function") {
    throw new Error(
      `${path.join(dir, SDK_ENTRY_FILE)} does not export query and createSdkMcpServer`,
    );
  }
  return { sdk: { query: mod.query, createSdkMcpServer: mod.createSdkMcpServer }, packageDir: dir };
}

/** The directory and version of an SDK that is ready to load. */
export interface ReadySdk {
  readonly dir: string;
  readonly version: string;
}

/** What the VS Code side registers: the provider's source and the hook of a reload. */
export interface ClaudeAgentSdkHost {
  readonly source: ClaudeAgentSdkSource;
  /** A reload began (`Pi: Reload Extensions & Settings`, `/reload`): trigger T2 of manager.ts. */
  reloaded(): void;
}

let registeredHost: ClaudeAgentSdkHost | undefined;
let readySdk: ReadySdk | undefined;
const readyListeners = new Set<(sdk: ReadySdk) => void>();

/** Install the host's source. A later call replaces the earlier one; undefined removes it. */
export function registerClaudeAgentSdkHost(host: ClaudeAgentSdkHost | undefined): void {
  registeredHost = host;
}

/** The source to hand the provider as `claudeAgentSdk`. Undefined: leave the provider's own import. */
export function claudeAgentSdkSource(): ClaudeAgentSdkSource | undefined {
  return registeredHost?.source;
}

/** A reload began: tells the registered host, if any. */
export function noteReload(): void {
  registeredHost?.reloaded();
}

/**
 * The SDK this window can load, once its state is "ready"; undefined before, and after it is
 * cleared. For the parts of the extension that pass the place on (Restricted access's child).
 */
export function claudeAgentSdkReady(): ReadySdk | undefined {
  return readySdk;
}

/**
 * Calls `listener` with the ready SDK now when there is one, and each time one becomes ready
 * later. Returns the function that stops the calls. A listener that throws does not stop the others.
 */
export function onClaudeAgentSdkReady(listener: (sdk: ReadySdk) => void): () => void {
  readyListeners.add(listener);
  if (readySdk) callListener(listener, readySdk);
  return () => {
    readyListeners.delete(listener);
  };
}

/** Called by the manager when its state becomes ready (a value) or leaves it (undefined). */
export function publishClaudeAgentSdkReady(sdk: ReadySdk | undefined): void {
  readySdk = sdk;
  if (!sdk) return;
  for (const listener of Array.from(readyListeners)) callListener(listener, sdk);
}

function callListener(listener: (sdk: ReadySdk) => void, sdk: ReadySdk): void {
  try {
    listener(sdk);
  } catch (error) {
    console.warn("[pi-studio] a Claude Agent SDK ready listener threw:", error);
  }
}
