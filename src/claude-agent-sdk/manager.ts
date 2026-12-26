// manager.ts — the VS Code side of the Claude Agent SDK that the pi-claude-agent-sdk provider needs:
// the state of the SDK in this window, when to look for it or download it, and what the user is
// told. It never blocks the extension: every download runs in the background, and the provider's
// `load()` answers at once (or waits only when the provider asks it to).
//
// State (SdkState):
//   absent    no SDK at any local place and none being downloaded; `reason` says why a download is
//             not started (the user turned `autoDownload` off, or PI_OFFLINE is set)
//   fetching  this window is downloading, or waits for another window that is
//   ready     an SDK of the pinned version can be loaded from `dir`
//   failed    the last attempt ended; `message` says why and how to go on
//
// Triggers, all only while `pi.claudeAgentSdk.enabled` is on:
//   T1  after activation, once, in the background
//   T2  a reload (`Pi: Reload Extensions & Settings`): while the state is absent or failed; while it
//       is ready, when one of the three lookup settings (autoDownload, path, registry) differs from
//       the last attempt's; during an attempt, when they differ once that attempt has ended
//   T3  `load()` while the state is absent and nothing stops a download
//   T4  the "Retry" button of the failure notification
//
// The provider keeps an SDK it loaded until it is given another source object
// (createPiClaudeAgentExtension, per its README). So when a T2 that began in ready ends anywhere
// but ready in the same directory, the manager makes a new source and hands it over.
import * as fs from "node:fs";
import * as path from "node:path";
import type { ClaudeAgentSdk, ClaudeAgentSdkSource } from "@gigamori/pi-claude-agent-sdk";
import { writeFileAtomic } from "../atomic-write.ts";
import { OFFLINE_ENV } from "../core/model-picker.ts";
import { platform } from "../core/platform.ts";
import { checkCliVersion, probeCliVersion, type CliVersionResult } from "./cli-version.ts";
import { checkRegistry, SdkFetchError, type FetchLike } from "./fetch.ts";
import { readSdkPin, type SdkPin } from "./pin.ts";
import {
  claudeAgentSdkSource,
  devCopyDirOf,
  loadSdkFromDir,
  publishClaudeAgentSdkReady,
  registerClaudeAgentSdkHost,
  resolveLocalSdk,
  SdkUnavailableError,
  verifySdkPackage,
  type ClaudeAgentSdkHost,
  type ImportModule,
  type ResolvedSdk,
  type SdkOrigin,
} from "./source.ts";
import {
  cleanupSdkStore,
  inspectSdk,
  installSdk,
  SDK_MARKER_FILE,
  SdkStoreError,
  type SdkLockOptions,
} from "./store.ts";
import { TarError } from "./tar.ts";

/** The Output channel of this feature, named like `Pi: Browser Access`. */
export const CLAUDE_AGENT_SDK_CHANNEL = "Pi: Claude Agent SDK";

/** Name of the file under the store root that remembers what the user has been told. */
export const SDK_STATE_FILE = "state.json";

const STATUS_MESSAGE_MS = 15_000;
const RELOAD_COMMAND_TITLE = "Pi: Reload Extensions & Settings";
const VERSION_DIR = /^\d+\.\d+\.\d+$/;

export type SdkAbsentReason = "autoDownload-off" | "offline";

export type SdkFailureKind =
  | "network"
  | "integrity"
  | "extract"
  | "lock"
  | "registry"
  | "storage"
  | "path"
  | "load"
  | "unknown";

export type SdkState =
  | { kind: "absent"; reason?: SdkAbsentReason }
  | { kind: "fetching" }
  | { kind: "ready"; dir: string; version: string; origin: SdkOrigin }
  | { kind: "failed"; failure: SdkFailureKind; message: string };

export type SdkTrigger = "T1" | "T2" | "T3" | "T4";

/** The settings an attempt reads to find the SDK, under `pi.`; T2 compares their values. */
export const SDK_LOOKUP_SETTING_KEYS = [
  "claudeAgentSdk.autoDownload",
  "claudeAgentSdk.path",
  "claudeAgentSdk.registry",
] as const;

/** The values of SDK_LOOKUP_SETTING_KEYS an attempt used; `path` trimmed. */
interface LookupKey {
  readonly autoDownload: boolean;
  readonly path: string;
  readonly registry: string;
}

export interface ClaudeAgentSdkSettings {
  readonly enabled: boolean;
  readonly autoDownload: boolean;
  readonly path: string;
  readonly registry: string;
}

/** The four `pi.claudeAgentSdk.*` settings this feature reads, with the manifest's defaults. */
export function readClaudeAgentSdkSettings(): ClaudeAgentSdkSettings {
  const config = platform().config.getConfiguration("pi");
  const registry = config.get<string>("claudeAgentSdk.registry") ?? "https://registry.npmjs.org";
  return {
    enabled: config.get<boolean>("claudeAgentSdk.enabled") ?? false,
    autoDownload: config.get<boolean>("claudeAgentSdk.autoDownload") ?? true,
    path: config.get<string>("claudeAgentSdk.path") ?? "",
    registry: registry.trim() === "" ? "https://registry.npmjs.org" : registry.trim(),
  };
}

export interface SdkOutput {
  appendLine(line: string): void;
  show(preserveFocus?: boolean): void;
}

export interface ClaudeAgentSdkManagerOptions {
  readonly pin: SdkPin;
  /** The extension directory: where the dev build's copy of the SDK is looked for. */
  readonly extensionPath: string;
  /** `<globalStorage>/claude-agent-sdk`. */
  readonly storeRoot: string;
  readonly output: SdkOutput;
  /** Defaults to `process.env`; read for PI_OFFLINE at each attempt. */
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl?: FetchLike;
  readonly installLock?: SdkLockOptions;
  /** Defaults to running `claude --version` (cli-version.ts). */
  readonly probeCli?: (packageDir: string) => Promise<CliVersionResult>;
  readonly importModule?: ImportModule;
  readonly now?: () => Date;
  /**
   * Gives the provider a new source, so that it drops the SDK it loaded (activateClaudeAgentSdk
   * passes the provider's factory). Without it the provider is not told.
   */
  readonly handOverSource?: (source: ClaudeAgentSdkSource) => void;
}

interface StateFile {
  cliNotices?: string[];
}

export class ClaudeAgentSdkManager implements ClaudeAgentSdkHost {
  private currentSource: ClaudeAgentSdkSource;
  private current: SdkState = { kind: "absent" };
  private inflight: Promise<void> | undefined;
  /** What the last attempt read; undefined before the first. */
  private lastLookup: LookupKey | undefined;
  /** A reload came during an attempt: compare the settings when it ends. */
  private reloadWaiting = false;
  private cleanup: Promise<void> | undefined;
  private cleanedUp = false;
  private loaded:
    | { dir: string; promise: Promise<{ sdk: ClaudeAgentSdk; packageDir: string }> }
    | undefined;
  private disposed = false;
  private readonly abort = new AbortController();
  private readonly cliPending = new Set<Promise<void>>();

  constructor(private readonly options: ClaudeAgentSdkManagerOptions) {
    this.currentSource = this.newSource();
  }

  /** The source the provider is given; a new object after each hand-over. */
  get source(): ClaudeAgentSdkSource {
    return this.currentSource;
  }

  get state(): SdkState {
    return this.current;
  }

  private newSource(): ClaudeAgentSdkSource {
    return { version: this.options.pin.version, load: (loadOptions) => this.load(loadOptions) };
  }

  /** T1: look for the SDK, and download it if it is missing and nothing stops that. Never blocks. */
  start(): Promise<void> {
    if (this.disposed || !readClaudeAgentSdkSettings().enabled) return Promise.resolve();
    return this.ensure("T1");
  }

  /**
   * T2: a reload began. Tries again when the SDK is absent or the last attempt failed, and when it
   * is ready but a lookup setting changed. During an attempt, the settings are compared when it ends.
   */
  reloaded(): void {
    if (this.disposed) return;
    const settings = readClaudeAgentSdkSettings();
    if (!settings.enabled) return;
    if (this.inflight) {
      this.reloadWaiting = true;
      return;
    }
    const state = this.current;
    if (state.kind === "absent" || state.kind === "failed") {
      void this.ensure("T2");
      return;
    }
    if (state.kind === "ready") this.lookAgainIfChanged(settings);
  }

  /** Starts T2 when a lookup setting differs from the last attempt's. */
  private lookAgainIfChanged(settings: ClaudeAgentSdkSettings): void {
    const changed = changedLookupSettings(this.lastLookup, lookupKeyOf(settings));
    if (changed.length === 0) return;
    this.log(`looking for the Claude Agent SDK again: ${changed.join(", ")} changed`);
    void this.ensure("T2");
  }

  /** Resolves when no attempt, cleanup or CLI check is running. For tests and shutdown. */
  async idle(): Promise<void> {
    for (;;) {
      const pending = [this.inflight, this.cleanup, ...this.cliPending].filter(
        (p): p is Promise<void> => p !== undefined,
      );
      if (pending.length === 0) return;
      await Promise.all(pending);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    if (claudeAgentSdkSource() === this.source) registerClaudeAgentSdkHost(undefined);
    publishClaudeAgentSdkReady(undefined);
  }

  /** `ClaudeAgentSdkSource.load`: what the provider calls before it needs the SDK. */
  async load(options?: { wait?: boolean }): Promise<{ sdk: ClaudeAgentSdk; packageDir: string }> {
    const wait = options?.wait === true;
    for (let pass = 0; pass < 4; pass++) {
      const state = this.current;
      if (state.kind === "ready") return this.loadReady(state);
      if (!readClaudeAgentSdkSettings().enabled) {
        throw new SdkUnavailableError(
          `pi.claudeAgentSdk.enabled is off. Turn it on and run "${RELOAD_COMMAND_TITLE}".`,
        );
      }
      if (state.kind === "failed") throw new SdkUnavailableError(this.failureText(state.message));
      if (state.kind === "fetching" || this.inflight) {
        if (wait && this.inflight) {
          await this.inflight;
          continue;
        }
        throw new SdkUnavailableError(this.fetchingText());
      }
      if (state.reason !== undefined) {
        const settings = readClaudeAgentSdkSettings();
        const changed = this.stopReason(settings) !== state.reason || settings.path.trim() !== "";
        if (!changed || pass > 0) throw new SdkUnavailableError(this.absentText(state.reason));
      }
      void this.ensure("T3");
      if (wait) await this.inflight;
    }
    throw new SdkUnavailableError("The Claude Agent SDK is not ready yet. Try again in a moment.");
  }

  private async loadReady(
    state: Extract<SdkState, { kind: "ready" }>,
  ): Promise<{ sdk: ClaudeAgentSdk; packageDir: string }> {
    if (this.loaded?.dir !== state.dir) {
      this.loaded = {
        dir: state.dir,
        promise: loadSdkFromDir(state.dir, this.options.importModule),
      };
    }
    const attempt = this.loaded;
    try {
      return await attempt.promise;
    } catch (error) {
      if (this.loaded === attempt) this.loaded = undefined;
      const detail = error instanceof Error ? error.message : String(error);
      const message = `Cannot load the Claude Agent SDK ${state.version} from ${state.dir}: ${detail}`;
      this.fail("load", message);
      throw new SdkUnavailableError(this.failureText(message), { cause: error });
    }
  }

  /** T4: waits for the attempt that is ending, which a quick answer to the notification can precede. */
  private async retry(): Promise<void> {
    while (this.inflight) await this.inflight;
    await this.ensure("T4");
  }

  private ensure(trigger: SdkTrigger): Promise<void> {
    if (this.inflight) return this.inflight;
    if (this.disposed) return Promise.resolve();
    const before = this.current;
    const attempt: Promise<void> = this.run(trigger)
      .catch((error: unknown) => {
        this.fail("unknown", `Unexpected error: ${errorText(error)}`);
      })
      .then(() => {
        if (this.inflight === attempt) this.inflight = undefined;
        this.scheduleCleanup();
        if (before.kind === "ready" && !this.isReadyIn(before.dir)) this.handOver();
        this.afterAttempt();
      });
    this.inflight = attempt;
    return attempt;
  }

  private isReadyIn(dir: string): boolean {
    return this.current.kind === "ready" && this.current.dir === dir;
  }

  /** A reload that came during the attempt: T2 now if the settings moved since it began. */
  private afterAttempt(): void {
    if (!this.reloadWaiting) return;
    this.reloadWaiting = false;
    if (this.disposed) return;
    const settings = readClaudeAgentSdkSettings();
    if (settings.enabled) this.lookAgainIfChanged(settings);
  }

  /** Gives the provider a new source, so that its next request asks for the state now. */
  private handOver(): void {
    if (this.disposed) return;
    this.currentSource = this.newSource();
    const handOverSource = this.options.handOverSource;
    if (!handOverSource) {
      this.log("the place of the SDK changed; no provider to hand it over to");
      return;
    }
    try {
      handOverSource(this.currentSource);
      this.log("handed the new place of the SDK over to the provider");
    } catch (error) {
      this.log(`handing the SDK over to the provider failed: ${errorText(error)}`);
    }
  }

  private async run(trigger: SdkTrigger): Promise<void> {
    const { pin, extensionPath, storeRoot } = this.options;
    const settings = readClaudeAgentSdkSettings();
    this.lastLookup = lookupKeyOf(settings);
    this.log(`looking for the Claude Agent SDK ${pin.version} (${trigger})`);

    const local = resolveLocalSdk({
      pin,
      pathSetting: settings.path,
      devCopyDir: devCopyDirOf(extensionPath),
      storeRoot,
      inspectStore: inspectSdk,
      log: (line) => this.log(line),
    });
    if (local.kind === "ready") {
      this.becomeReady(local.sdk);
      return;
    }
    if (local.kind === "invalid-path") {
      this.fail("path", local.message, { notify: true });
      return;
    }
    if (local.kind === "damaged-storage") {
      this.fail("storage", `${local.message}. Delete that directory and reload.`, { notify: true });
      return;
    }

    const reason = this.stopReason(settings);
    if (reason === "offline") {
      this.setState({ kind: "absent", reason });
      this.log(`not downloading: ${OFFLINE_ENV} is set`);
      return;
    }
    if (reason === "autoDownload-off") {
      this.setState({ kind: "absent", reason });
      this.log("not downloading: pi.claudeAgentSdk.autoDownload is off");
      return;
    }

    let host: string;
    try {
      host = hostOf(checkRegistry(settings.registry).base);
    } catch (error) {
      this.fail("registry", `pi.claudeAgentSdk.registry cannot be used: ${errorText(error)}`, {
        notify: true,
      });
      return;
    }

    this.setState({ kind: "fetching" });
    this.announceDownload(host);
    try {
      const installed = await installSdk({
        root: storeRoot,
        pin,
        registry: settings.registry,
        fetchImpl: this.options.fetchImpl,
        lock: this.options.installLock,
        signal: this.abort.signal,
        log: (line) => this.log(line),
        now: this.options.now,
      });
      const verified = verifySdkPackage(installed.dir, pin);
      this.becomeReady({ ...verified, origin: "storage" });
    } catch (error) {
      if (this.disposed) {
        this.log(`stopped: ${errorText(error)}`);
        return;
      }
      const failure = classify(error);
      this.fail(failure.kind, this.failureMessage(failure.kind, host, errorText(error)), {
        notify: true,
      });
    }
  }

  /** Why a download is not started now: PI_OFFLINE first, then the autoDownload setting. */
  private stopReason(settings: ClaudeAgentSdkSettings): SdkAbsentReason | undefined {
    if ((this.options.env ?? process.env)[OFFLINE_ENV] !== undefined) return "offline";
    return settings.autoDownload ? undefined : "autoDownload-off";
  }

  private announceDownload(host: string): void {
    const { pin, storeRoot } = this.options;
    if (hasStoredVersion(storeRoot)) {
      const text = `Pi Studio: updating the Claude Agent SDK to ${pin.version} (from ${host})`;
      this.log(text);
      platform().ui.setStatusMessage(text, STATUS_MESSAGE_MS);
      return;
    }
    const text =
      `Pi Studio: downloading the Claude Agent SDK ${pin.version} (a few MB) from ${host} for the ` +
      "pi-claude-agent-sdk provider. It is checked against a SHA-512 that this version of Pi Studio " +
      "pins before it is used. To stop this, turn off pi.claudeAgentSdk.autoDownload.";
    this.log(text);
    if (!this.disposed) platform().ui.notify("info", text);
  }

  private failureMessage(kind: SdkFailureKind, host: string, detail: string): string {
    const v = this.options.pin.version;
    switch (kind) {
      case "integrity":
        return `The Claude Agent SDK ${v} from ${host} does not match the SHA-512 this Pi Studio pins, so it was discarded: ${detail}`;
      case "extract":
        return `The downloaded Claude Agent SDK ${v} could not be unpacked safely, so it was discarded: ${detail}`;
      case "lock":
        return `Another VS Code window is installing the Claude Agent SDK ${v} and did not finish in time: ${detail}`;
      case "storage":
        return `Cannot store the Claude Agent SDK ${v} under ${this.options.storeRoot}: ${detail}`;
      case "registry":
        return `pi.claudeAgentSdk.registry cannot be used: ${detail}`;
      default:
        return `Cannot download the Claude Agent SDK ${v} from ${host}: ${detail}`;
    }
  }

  private fail(failure: SdkFailureKind, message: string, options: { notify?: boolean } = {}): void {
    this.loaded = undefined;
    this.setState({ kind: "failed", failure, message });
    this.log(`failed (${failure}): ${message}`);
    publishClaudeAgentSdkReady(undefined);
    if (options.notify !== false && !this.disposed) this.notifyFailure(message);
  }

  private notifyFailure(message: string): void {
    void platform()
      .ui.ask("warning", `Pi Studio: ${message}`, { modal: false }, ["Retry", "Show Output"])
      .then((choice) => {
        if (choice === "Retry") void this.retry();
        else if (choice === "Show Output") this.options.output.show(true);
      })
      .catch((error: unknown) => this.log(`the failure notification failed: ${errorText(error)}`));
  }

  private becomeReady(sdk: ResolvedSdk): void {
    // A T2 that began in ready and found the same SDK: nothing to publish or check again.
    const previous = this.current;
    if (previous.kind === "ready" && previous.dir === sdk.dir && previous.origin === sdk.origin) {
      this.log(`unchanged: ${sdk.dir} (${sdk.origin})`);
      return;
    }
    this.setState({ kind: "ready", dir: sdk.dir, version: sdk.version, origin: sdk.origin });
    this.log(`ready: ${sdk.dir} (${sdk.origin})`);
    publishClaudeAgentSdkReady({ dir: sdk.dir, version: sdk.version });
    const check = this.checkCli(sdk).finally(() => this.cliPending.delete(check));
    this.cliPending.add(check);
  }

  /** N4: tells the user once per pair when their `claude` is older than the SDK's `claudeCodeVersion`. */
  private async checkCli(sdk: ResolvedSdk): Promise<void> {
    try {
      const probe = await (this.options.probeCli ?? ((dir) => probeCliVersion(dir)))(sdk.dir);
      const check = checkCliVersion(probe, sdk.claudeCodeVersion);
      if (check.kind === "unknown") {
        this.log(`the claude CLI version is unknown: ${check.reason}`);
        return;
      }
      this.log(
        `claude CLI ${check.cli} is ${check.kind === "same" ? "the same as" : check.kind === "older" ? "older than" : "newer than"} ${check.required}, the version SDK ${sdk.version} is built for`,
      );
      if (check.kind !== "older" || this.disposed) return;
      const key = `${check.cli}|${check.required}`;
      const known = readStateFile(this.options.storeRoot).cliNotices ?? [];
      if (known.includes(key)) return;
      platform().ui.notify(
        "info",
        `Pi Studio: Claude Code ${check.cli} is older than ${check.required}, the version the Claude Agent SDK ${sdk.version} is built for. ` +
          "Newer models may not appear in the model list. Update Claude Code the way you installed it.",
      );
      this.writeState({ cliNotices: [...known, key] });
    } catch (error) {
      this.log(`checking the claude CLI version failed: ${errorText(error)}`);
    }
  }

  private writeState(next: StateFile): void {
    const { storeRoot } = this.options;
    try {
      fs.mkdirSync(storeRoot, { recursive: true });
      writeFileAtomic(path.join(storeRoot, SDK_STATE_FILE), `${JSON.stringify(next)}\n`);
    } catch (error) {
      this.log(`cannot write ${SDK_STATE_FILE}: ${errorText(error)}`);
    }
  }

  /** Once per window: removes the other versions and leftover `.staging-*` under the store. */
  private scheduleCleanup(): void {
    if (this.cleanedUp || this.disposed) return;
    this.cleanedUp = true;
    const { storeRoot, pin } = this.options;
    const cleanup: Promise<void> = cleanupSdkStore({
      root: storeRoot,
      pin,
      log: (line) => this.log(line),
    })
      .then(
        () => undefined,
        (error: unknown) => this.log(`cleaning the SDK store failed: ${errorText(error)}`),
      )
      .then(() => {
        if (this.cleanup === cleanup) this.cleanup = undefined;
      });
    this.cleanup = cleanup;
  }

  private setState(next: SdkState): void {
    this.current = next;
  }

  private log(line: string): void {
    this.options.output.appendLine(`${(this.options.now?.() ?? new Date()).toISOString()} ${line}`);
  }

  private fetchingText(): string {
    return `Pi Studio is downloading the Claude Agent SDK ${this.options.pin.version} for this provider. Send the message again when it has finished.`;
  }

  private failureText(message: string): string {
    return `${message} Run "${RELOAD_COMMAND_TITLE}" to try again.`;
  }

  private absentText(reason: SdkAbsentReason): string {
    const v = this.options.pin.version;
    const byHand = "or put the SDK there by hand and set pi.claudeAgentSdk.path";
    return reason === "offline"
      ? `The Claude Agent SDK ${v} is not installed, and ${OFFLINE_ENV} is set, so Pi Studio does not download it. Unset ${OFFLINE_ENV} and restart VS Code, ${byHand}.`
      : `The Claude Agent SDK ${v} is not installed, and pi.claudeAgentSdk.autoDownload is off. Turn it on and run "${RELOAD_COMMAND_TITLE}", ${byHand}.`;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function lookupKeyOf(settings: ClaudeAgentSdkSettings): LookupKey {
  return {
    autoDownload: settings.autoDownload,
    path: settings.path.trim(),
    registry: settings.registry,
  };
}

/** The full keys (`pi.…`) of the lookup settings that differ; all of them when there is no `before`. */
function changedLookupSettings(before: LookupKey | undefined, now: LookupKey): string[] {
  const names: string[] = [];
  if (before?.autoDownload !== now.autoDownload) names.push("pi.claudeAgentSdk.autoDownload");
  if (before?.path !== now.path) names.push("pi.claudeAgentSdk.path");
  if (before?.registry !== now.registry) names.push("pi.claudeAgentSdk.registry");
  return names;
}

function hostOf(base: string): string {
  try {
    return new URL(base).host;
  } catch {
    return base;
  }
}

function classify(error: unknown): { kind: SdkFailureKind } {
  if (error instanceof SdkFetchError) {
    if (error.kind === "integrity") return { kind: "integrity" };
    if (error.kind === "registry") return { kind: "registry" };
    return { kind: "network" };
  }
  if (error instanceof TarError) return { kind: "extract" };
  if (error instanceof SdkStoreError) {
    if (error.kind === "lock" || error.kind === "compromised") return { kind: "lock" };
    if (error.kind === "verify") return { kind: "extract" };
    return { kind: "storage" };
  }
  return { kind: "unknown" };
}

/** Whether some `<version>/` under the store root is a complete download. */
export function hasStoredVersion(root: string): boolean {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .some(
        (entry) =>
          entry.isDirectory() &&
          VERSION_DIR.test(entry.name) &&
          fs.existsSync(path.join(root, entry.name, SDK_MARKER_FILE)),
      );
  } catch {
    return false;
  }
}

function readStateFile(root: string): StateFile {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(path.join(root, SDK_STATE_FILE), "utf8"));
    if (typeof value !== "object" || value === null) return {};
    const notices = (value as { cliNotices?: unknown }).cliNotices;
    return Array.isArray(notices) && notices.every((n) => typeof n === "string")
      ? { cliNotices: notices as string[] }
      : {};
  } catch {
    return {};
  }
}

export interface ActivateClaudeAgentSdkOptions {
  /** The extension directory: its `dist/` holds the pin. */
  readonly extensionPath: string;
  /** The extension's global storage directory; undefined when the host gives none. */
  readonly globalStoragePath: string | undefined;
  readonly output: SdkOutput;
  /** Hands a new source to the provider (ClaudeAgentSdkManagerOptions.handOverSource). */
  readonly handOverSource?: (source: ClaudeAgentSdkSource) => void;
}

/**
 * Creates the manager for this window, registers its source for the provider (source.ts) and
 * starts T1. Returns undefined when the build has no readable pin: nothing is registered then, so
 * the provider keeps its own import of the SDK, and the user is told once when the provider is on.
 */
export function activateClaudeAgentSdk(
  options: ActivateClaudeAgentSdkOptions,
): ClaudeAgentSdkManager | undefined {
  if (!options.globalStoragePath) {
    options.output.appendLine(
      `${new Date().toISOString()} no global storage directory: the Claude Agent SDK is left to the provider`,
    );
    return undefined;
  }
  let pin: SdkPin;
  try {
    pin = readSdkPin(path.join(options.extensionPath, "dist"));
  } catch (error) {
    const message = `the Claude Agent SDK pin of this build cannot be read: ${errorText(error)}`;
    options.output.appendLine(`${new Date().toISOString()} ${message}`);
    if (readClaudeAgentSdkSettings().enabled) {
      platform().ui.notify("warning", `Pi Studio: ${message}`);
    }
    return undefined;
  }
  const manager = new ClaudeAgentSdkManager({
    pin,
    extensionPath: options.extensionPath,
    storeRoot: path.join(options.globalStoragePath, "claude-agent-sdk"),
    output: options.output,
    handOverSource: options.handOverSource,
  });
  registerClaudeAgentSdkHost(manager);
  void manager.start();
  return manager;
}
