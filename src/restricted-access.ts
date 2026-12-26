// restricted-access.ts — the extension's side of Restricted access: it starts pi-studio-web-host with
// `--member` as its child process, talks to it over IPC (web-host-ipc.ts), shows what the child
// reports, and stops it. Nothing here imports vscode: browser-access-operations.ts hands in the
// window's facts and shows the results.
//
// The parent only shows and records what the child sends: a message never makes the extension open
// a file or run a command (the child runs extensions the administrator installed, which can call
// `process.send` too). When a check fails, nothing is started in another mode.

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { HIDDEN_FRONT_SECRET } from "./browser-caddyfile.ts";
import { sharedAgentDirFolderProblem } from "./core/shared-host-policy.ts";
import type { ReadySdk } from "./claude-agent-sdk/source.ts";
import { memberEnvOf } from "./member-env.ts";
import { AUDIT_DIR_SETTING, resolveAuditDir, workspaceIdOf } from "./web-host-directory.ts";
import {
  WEB_HOST_IPC_VERSION,
  parseChildMessage,
  readyMismatch,
  type AuditState,
  type InitClaudeAgentSdk,
  type InitMessage,
  type ReadyMessage,
  type SettingInspection,
  type SettingsSnapshot,
  type StatusMessage,
  type StopReason,
} from "./web-host-ipc.ts";

/** Where the bundles of Restricted access sit in the extension's install directory. */
export const RESTRICTED_BUNDLE_DIR = path.join("dist", "web-host");
/** The launcher the extension starts (pi-studio-web-host `dist/web-host.cjs`). */
export const RESTRICTED_LAUNCHER_FILE = "web-host.cjs";
/** The flag of a Restricted access process, and the one that names pi-studio's install directory. */
export const MEMBER_ARG = "--member";
export const PI_STUDIO_ROOT_ARG = "--pi-studio-root";

/** How long the child has to send `ready` after it was started. */
export const READY_TIMEOUT_MS = 30_000;
/** How long the child has to end after `stop` before its process tree is ended. */
export const STOP_TIMEOUT_MS = 10_000;
/** A window that ran Restricted access and stopped this recently is taken as reloaded. */
export const RELOAD_WINDOW_MS = 20_000;

/** The file in the extension's workspace storage that holds when deactivate stopped Restricted access. */
export const RELOAD_RECORD_FILE = "restricted-access-stopped.json";
/** The setting the administrator's audit records the changes of. */
export const SHARE_VSCODE_HISTORY_SETTING = "pi.browserAccess.restricted.shareVsCodeHistory";

/** The launcher of Restricted access in pi-studio's install directory, or why there is none. */
export function restrictedLauncherOf(
  extensionPath: string,
  exists: (file: string) => boolean = fs.existsSync,
): { readonly file: string } | { readonly error: string } {
  const file = path.join(extensionPath, RESTRICTED_BUNDLE_DIR, RESTRICTED_LAUNCHER_FILE);
  if (exists(file)) return { file };
  return {
    error: `Restricted access is not bundled with this build of pi-studio (no ${path.join(RESTRICTED_BUNDLE_DIR, RESTRICTED_LAUNCHER_FILE)}).`,
  };
}

/** The `pi.*` keys the manifest declares (`contributes.configuration`), sorted. */
export function manifestSettingKeys(packageJson: unknown): string[] {
  const contributes = (packageJson as { contributes?: { configuration?: unknown } }).contributes;
  const configuration = contributes?.configuration;
  const sections = Array.isArray(configuration) ? configuration : [configuration];
  const keys = new Set<string>();
  for (const section of sections) {
    const properties = (section as { properties?: Record<string, unknown> } | undefined)
      ?.properties;
    for (const key of Object.keys(properties ?? {})) if (key.startsWith("pi.")) keys.add(key);
  }
  return [...keys].sort();
}

/**
 * The settings snapshot the child reads: every key's default, user and workspace value as
 * `inspect` reports them. Every declared key goes in, so the child's reading rules (the user's
 * values, two workspace keys, the fixed values) decide what counts, not this list.
 */
export function settingsSnapshotOf(
  keys: readonly string[],
  inspect: (key: string) => SettingInspection | undefined,
): SettingsSnapshot {
  const snapshot: Record<string, SettingInspection> = {};
  for (const key of keys) {
    const found = inspect(key);
    const entry: { defaultValue?: unknown; globalValue?: unknown; workspaceValue?: unknown } = {};
    if (found?.defaultValue !== undefined) entry.defaultValue = found.defaultValue;
    if (found?.globalValue !== undefined) entry.globalValue = found.globalValue;
    if (found?.workspaceValue !== undefined) entry.workspaceValue = found.workspaceValue;
    snapshot[key] = entry;
  }
  return snapshot;
}

/** What the window is, for the checks the parent makes before it starts the child. */
export interface RestrictedWindow {
  /** The number of folders of the window. */
  readonly folders: number;
  /** A `.code-workspace` file is open (a multi-root workspace, even with one folder). */
  readonly workspaceFile: boolean;
  /** The window is a Remote one (`vscode.env.remoteName`). */
  readonly remote: boolean;
  /** The members' entry origins that are valid. */
  readonly origins: readonly string[];
  /** Why the ports of Browser Access cannot be used together, if they cannot. */
  readonly portConflict: string | undefined;
}

/** Why Restricted access cannot start in this window, or undefined. */
export function restrictedWindowProblem(window: RestrictedWindow): string | undefined {
  if (window.remote) return "Restricted access does not work in a remote window.";
  if (window.folders !== 1 || window.workspaceFile) {
    return "Restricted access needs a window with one folder open (not an empty window or a multi-root workspace).";
  }
  if (window.origins.length === 0) {
    return 'Restricted access needs the origin of the members\' entry in "pi.browserAccess.restricted.origins".';
  }
  if (window.portConflict) return window.portConflict;
  return undefined;
}

/**
 * What `activate` does with the text of the reload record: start again ("restart") when it is
 * `{"stoppedAt": <ms since the epoch>}` with a stop time within RELOAD_WINDOW_MS before `now`;
 * otherwise stay off ("none": no record, a malformed one, or an older one). A window closed and
 * opened again within that time cannot be told from a reload, and starts again too.
 */
export function reloadDecision(text: string | undefined, now: number): "restart" | "none" {
  if (text === undefined) return "none";
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch {
    return "none";
  }
  if (typeof record !== "object" || record === null || Array.isArray(record)) return "none";
  const stoppedAt = (record as { stoppedAt?: unknown }).stoppedAt;
  if (Object.keys(record).length !== 1 || !Number.isSafeInteger(stoppedAt)) return "none";
  const age = now - (stoppedAt as number);
  return age >= 0 && age <= RELOAD_WINDOW_MS ? "restart" : "none";
}

/**
 * Write the reload record in `dir` synchronously: deactivate cannot wait for an asynchronous
 * write (a workspace state update there is never stored). Holds the stop time only.
 */
export function writeReloadRecord(dir: string, now: number): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, RELOAD_RECORD_FILE), JSON.stringify({ stoppedAt: now }), {
    encoding: "utf8",
    mode: 0o600,
  });
}

/**
 * Read the reload record in `dir` and remove it. Undefined when there is none, or when it cannot be
 * read or removed (a record that stays could start Restricted access again later).
 */
export function takeReloadRecord(dir: string): string | undefined {
  const file = path.join(dir, RELOAD_RECORD_FILE);
  let text: string | undefined;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    text = undefined;
  }
  try {
    fs.rmSync(file, { force: true });
  } catch {
    return undefined;
  }
  return text;
}

/** Remove the reload record in `dir`, if there is one. */
export function clearReloadRecord(dir: string): void {
  try {
    fs.rmSync(path.join(dir, RELOAD_RECORD_FILE), { force: true });
  } catch {
    // The next activate takes the record and removes it too.
  }
}

/**
 * Splits the child's output into lines and hides the front secret in each before it is shown. The
 * child prints no secret; this is the guard for the case it does.
 */
export class LineRedactor {
  private pending = "";

  constructor(
    private readonly secret: () => string | undefined,
    private readonly write: (line: string) => void,
  ) {}

  push(chunk: string): void {
    this.pending += chunk;
    let end = this.pending.indexOf("\n");
    while (end >= 0) {
      this.emit(this.pending.slice(0, end).replace(/\r$/, ""));
      this.pending = this.pending.slice(end + 1);
      end = this.pending.indexOf("\n");
    }
  }

  flush(): void {
    if (this.pending !== "") this.emit(this.pending);
    this.pending = "";
  }

  private emit(line: string): void {
    this.write(redactSecret(line, this.secret()));
  }
}

/** `text` with every occurrence of `secret` hidden. */
export function redactSecret(text: string, secret: string | undefined): string {
  return secret && secret.length > 0 ? text.split(secret).join(HIDDEN_FRONT_SECRET) : text;
}

/** The first line of the administrator's audit chain. */
export const ADMIN_AUDIT_GENESIS = "0".repeat(64);
/** The files of the administrator's audit: the members' audit dir, another name than the child's. */
export const ADMIN_AUDIT_FILE_PATTERN = /^admin-\d{4}-\d{2}-\d{2}\.jsonl$/;
const ADMIN_TAIL_BYTES = 64 * 1024;

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

function localDate(time: Date): string {
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`;
}

function localTime(time: Date): string {
  const offset = -time.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return (
    `${localDate(time)}T${pad(time.getHours())}:${pad(time.getMinutes())}:` +
    `${pad(time.getSeconds())}.${pad(time.getMilliseconds(), 3)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/** The last line of the administrator's audit in `dir`: its text, seq, op and run. */
interface AdminTail {
  readonly hash: string;
  readonly seq: number;
  readonly op: string | undefined;
  readonly run: string | undefined;
}

function readAdminTail(dir: string): AdminTail {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((name) => ADMIN_AUDIT_FILE_PATTERN.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { hash: ADMIN_AUDIT_GENESIS, seq: 0, op: undefined, run: undefined };
    }
    throw error;
  }
  for (const name of names.sort().reverse()) {
    const file = path.join(dir, name);
    const size = fs.statSync(file).size;
    if (size === 0) continue;
    const fd = fs.openSync(file, "r");
    try {
      const length = Math.min(size, ADMIN_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      const text = buffer.toString("utf8");
      if (!text.endsWith("\n")) throw adminBroken(file);
      const line = text.slice(0, -1).split("\n").pop() ?? "";
      let parsed: { seq?: unknown; op?: unknown; run?: unknown };
      try {
        parsed = JSON.parse(line) as typeof parsed;
      } catch {
        throw adminBroken(file);
      }
      if (!Number.isInteger(parsed.seq)) throw adminBroken(file);
      return {
        hash: createHash("sha256").update(line, "utf8").digest("hex"),
        seq: parsed.seq as number,
        op: typeof parsed.op === "string" ? parsed.op : undefined,
        run: typeof parsed.run === "string" ? parsed.run : undefined,
      };
    } finally {
      fs.closeSync(fd);
    }
  }
  return { hash: ADMIN_AUDIT_GENESIS, seq: 0, op: undefined, run: undefined };
}

function adminBroken(file: string): Error {
  return Object.assign(new Error(`${file} does not end with a whole line of the audit`), {
    code: "EAUDITBROKEN",
  });
}

/** An operation of the administrator on Restricted access. */
export type AdminOperation =
  | "restricted_start"
  | "restricted_stop"
  | "restricted_end_unrecorded"
  | "share_vscode_history";

/**
 * The administrator's audit: the extension's own lines (start, stop, the VS Code history sharing
 * setting), in `admin-<date>.jsonl` in the members' audit directory. The line has the members'
 * audit's fields, in the same order, and its own hash chain: `prev` is the SHA-256 of the previous
 * line of these files, the first is ADMIN_AUDIT_GENESIS. The child writes the members' files only.
 */
export class AdminAudit {
  /** The id of this extension host's run, in every line it writes. */
  readonly run = randomUUID();

  constructor(private readonly now: () => Date = () => new Date()) {}

  /** The op of the last line in `dir`, and its run (undefined when there is none). */
  last(dir: string): { readonly op: string | undefined; readonly run: string | undefined } {
    const tail = readAdminTail(dir);
    return { op: tail.op, run: tail.run };
  }

  /** Append one line; throws when it cannot (the caller decides what that stops). */
  record(
    dir: string,
    workspaceId: string,
    op: AdminOperation,
    entry: {
      readonly result?: "ok" | "refused" | "failed";
      readonly reason?: string;
      readonly detail?: Record<string, unknown>;
    } = {},
  ): void {
    fs.mkdirSync(dir, { recursive: true });
    const tail = readAdminTail(dir);
    const time = this.now();
    const line = JSON.stringify({
      time: localTime(time),
      seq: tail.seq + 1,
      workspace: workspaceId,
      run: this.run,
      connection: null,
      user: null,
      origin: null,
      session: null,
      op,
      result: entry.result ?? "ok",
      reason: entry.reason ?? null,
      detail: entry.detail ?? {},
      prev: tail.hash,
    });
    fs.appendFileSync(path.join(dir, `admin-${localDate(time)}.jsonl`), `${line}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  }
}

/** End a process and all of its children. Windows: `taskkill /T /F /PID <pid>`, no shell. */
export function killProcessTree(
  pid: number,
  platform: NodeJS.Platform = process.platform,
  spawn: typeof nodeSpawn = nodeSpawn,
): Promise<void> {
  if (platform !== "win32") {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
    return Promise.resolve();
  }
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
  const taskkill = path.win32.join(systemRoot, "System32", "taskkill.exe");
  return new Promise((resolve) => {
    const child = spawn(taskkill, ["/T", "/F", "/PID", String(pid)], {
      shell: false,
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", () => resolve());
    child.once("close", () => resolve());
  });
}

/** stopped → starting → running → stopping → stopped; failed after a start or a run that failed. */
export type RestrictedState = "stopped" | "starting" | "running" | "stopping" | "failed";

/** What `/browser` shows of Restricted access. */
export interface RestrictedStatus {
  readonly state: RestrictedState;
  readonly workspaceId?: string;
  readonly ready?: ReadyMessage;
  readonly status?: StatusMessage;
  readonly auditDir?: string;
  readonly notices: readonly string[];
  readonly lastError?: string;
}

/** Why the start was asked: `/browser restricted on`, `restart`, or the start after a reload. */
export type StartCause = "on" | "restart" | "reload";

export interface RestrictedStartInput {
  readonly folder: string;
  readonly name: string;
  readonly settings: SettingsSnapshot;
  readonly vscodeSessionDirs: readonly string[];
  readonly lastPort?: number;
  readonly cause: StartCause;
}

/**
 * What the extension knows of the Claude Agent SDK, for the child (whose environment is cut and
 * which has no VS Code to fetch the SDK with). claude-agent-sdk/source.ts has the three.
 */
export interface ClaudeAgentSdkHandoff {
  /** The version this build needs, or undefined when the extension registered no source for the SDK. */
  version(): string | undefined;
  /** The SDK when it is ready now. */
  ready(): ReadySdk | undefined;
  /** Calls `listener` now when it is ready and at each time it becomes ready; returns the stop. */
  onReady(listener: (sdk: ReadySdk) => void): () => void;
}

/** Where a notice of the child goes: a VS Code notification, besides the output channel. */
export type Notify = (level: "info" | "warning" | "error", message: string) => void;

export interface RestrictedAccessOptions {
  readonly execPath: string;
  readonly env: NodeJS.ProcessEnv;
  readonly extensionPath: string;
  readonly agentDir: string;
  readonly platform?: NodeJS.Platform;
  /** The extension's own build ID (`dist/build-id.json`), or undefined when it has none. */
  readonly buildId: () => string | undefined;
  /** The front secret, to hide in the child's output. */
  readonly frontSecret: () => string | undefined;
  /** A line of the output channel. */
  readonly output: (line: string) => void;
  readonly notify: Notify;
  /** The state or the status changed. */
  readonly onChange?: () => void;
  readonly spawn?: typeof nodeSpawn;
  readonly killTree?: (pid: number) => Promise<void>;
  readonly workspaceIdOf?: (folder: string) => string;
  readonly audit?: AdminAudit;
  /** Where the child finds the Claude Agent SDK. Omitted: the child is told nothing of it. */
  readonly claudeAgentSdk?: ClaudeAgentSdkHandoff;
  readonly readyTimeoutMs?: number;
  readonly stopTimeoutMs?: number;
}

const MAX_NOTICES = 20;

/** One Restricted access process of this window, from its start to its end. */
export class RestrictedAccess {
  private child: ChildProcess | undefined;
  private state: RestrictedState = "stopped";
  private ready: ReadyMessage | undefined;
  private status: StatusMessage | undefined;
  private notices: string[] = [];
  private lastError: string | undefined;
  private workspaceId: string | undefined;
  private auditDir: string | undefined;
  private exited: Promise<void> = Promise.resolve();
  private stopRecorded = true;
  /** Stops the wait for the SDK to become ready, while a child still lacks its place. */
  private sdkWatch: (() => void) | undefined;
  readonly audit: AdminAudit;

  constructor(private readonly options: RestrictedAccessOptions) {
    this.audit = options.audit ?? new AdminAudit();
  }

  get current(): RestrictedStatus {
    return {
      state: this.state,
      workspaceId: this.workspaceId,
      ready: this.ready,
      status: this.status,
      auditDir: this.status?.auditDir ?? this.auditDir,
      notices: [...this.notices],
      lastError: this.lastError,
    };
  }

  /** Whether a child of this window is starting, running or stopping. */
  get active(): boolean {
    return this.state === "starting" || this.state === "running" || this.state === "stopping";
  }

  /**
   * Start the child and wait for its `ready` (or its failure). Resolves with the reason it did not
   * start, or undefined when it runs. Never starts anything when a check fails.
   */
  async start(input: RestrictedStartInput): Promise<string | undefined> {
    if (this.active) return "Restricted access is already running in this window.";
    this.notices = [];
    this.ready = undefined;
    this.status = undefined;
    this.lastError = undefined;
    const fail = (reason: string): string => {
      this.state = "failed";
      this.lastError = reason;
      this.changed();
      return reason;
    };
    const launcher = restrictedLauncherOf(this.options.extensionPath);
    if ("error" in launcher) return fail(launcher.error);
    const buildId = this.options.buildId();
    if (buildId === undefined) {
      return fail("This build of pi-studio has no build ID (dist/build-id.json).");
    }
    let workspaceId: string;
    try {
      workspaceId = (this.options.workspaceIdOf ?? workspaceIdOf)(input.folder);
    } catch (error) {
      return fail(`The folder of this window cannot be read: ${errorText(error)}`);
    }
    this.workspaceId = workspaceId;
    const agentDirProblem = sharedAgentDirFolderProblem(input.folder, this.options.agentDir);
    if (agentDirProblem) return fail(agentDirProblem);
    const auditDir = resolveAuditDir(
      input.settings[AUDIT_DIR_SETTING]?.workspaceValue,
      this.options.agentDir,
      workspaceId,
      this.options.platform ?? process.platform,
    );
    if ("error" in auditDir) return fail(auditDir.error);
    this.auditDir = auditDir.dir;
    try {
      const last = this.audit.last(auditDir.dir);
      if (last.op !== undefined && last.op !== "restricted_stop") {
        this.audit.record(auditDir.dir, workspaceId, "restricted_end_unrecorded", {
          detail: { run: last.run ?? null, lastOp: last.op },
        });
      }
      this.audit.record(auditDir.dir, workspaceId, "restricted_start", {
        detail: {
          cause: input.cause,
          shareVsCodeHistory: input.settings[SHARE_VSCODE_HISTORY_SETTING]?.workspaceValue === true,
        },
      });
    } catch (error) {
      return fail(
        `The administrator's audit cannot be written in ${auditDir.dir} (${errorCode(error)}), so Restricted access does not start.`,
      );
    }
    this.stopRecorded = false;
    this.state = "starting";
    this.changed();
    const init: InitMessage = {
      kind: "init",
      version: WEB_HOST_IPC_VERSION,
      buildId,
      workspace: { folder: input.folder, workspaceId, name: input.name },
      settings: input.settings,
      ...(input.lastPort !== undefined ? { lastPort: input.lastPort } : {}),
      vscodeSessionDirs: input.vscodeSessionDirs,
      ...this.claudeAgentSdkInit(),
    };
    return this.spawnChild(launcher.file, input.folder, init, {
      pid: 0,
      buildId,
      workspaceId,
      agentDir: this.options.agentDir,
    });
  }

  /** The `claudeAgentSdk` of the init: the version and, when it is ready now, its directory. */
  private claudeAgentSdkInit(): { readonly claudeAgentSdk?: InitClaudeAgentSdk } {
    const handoff = this.options.claudeAgentSdk;
    const version = handoff?.version();
    if (!handoff || version === undefined) return {};
    const ready = handoff.ready();
    return { claudeAgentSdk: { version, ...(ready ? { dir: ready.dir } : {}) } };
  }

  /**
   * When the init named no directory, send the one the SDK gets once it is ready. Sent once: the
   * child keeps the first. The wait ends with the child (its exit, `stop`, a failed start), so nothing
   * is sent to one that is ending.
   */
  private watchClaudeAgentSdk(child: ChildProcess, init: InitMessage): void {
    const handoff = this.options.claudeAgentSdk;
    if (!handoff || !init.claudeAgentSdk || init.claudeAgentSdk.dir !== undefined) return;
    let sent = false;
    let stop: (() => void) | undefined;
    const done = (): void => {
      sent = true;
      stop?.();
      if (this.sdkWatch === stop) this.sdkWatch = undefined;
    };
    stop = handoff.onReady((sdk) => {
      if (sent) return;
      try {
        child.send({ kind: "claudeAgentSdk", dir: sdk.dir });
      } catch {
        // The child is ending; its exit is handled there.
      }
      done();
    });
    if (sent) stop();
    else this.sdkWatch = stop;
  }

  private endSdkWatch(): void {
    const stop = this.sdkWatch;
    this.sdkWatch = undefined;
    stop?.();
  }

  private spawnChild(
    launcher: string,
    folder: string,
    init: InitMessage,
    expected: { pid: number; buildId: string; workspaceId: string; agentDir: string },
  ): Promise<string | undefined> {
    const spawn = this.options.spawn ?? nodeSpawn;
    const spawnOptions: SpawnOptions = {
      cwd: folder,
      env: memberEnvOf(this.options.env, this.options.platform ?? process.platform),
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
      shell: false,
    };
    let child: ChildProcess;
    try {
      child = spawn(
        this.options.execPath,
        [launcher, MEMBER_ARG, PI_STUDIO_ROOT_ARG, this.options.extensionPath],
        spawnOptions,
      );
    } catch (error) {
      return Promise.resolve(
        this.failRun(`Could not start Restricted access: ${errorText(error)}`),
      );
    }
    this.child = child;
    const out = new LineRedactor(this.options.frontSecret, this.options.output);
    const err = new LineRedactor(this.options.frontSecret, this.options.output);
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => out.push(chunk));
    child.stderr?.on("data", (chunk: string) => err.push(chunk));
    let settle: (reason: string | undefined) => void = () => {};
    const settled = new Promise<string | undefined>((resolve) => {
      settle = resolve;
    });
    let done = false;
    const finish = (reason: string | undefined): void => {
      if (done) return;
      done = true;
      clearTimeout(readyTimer);
      settle(reason);
    };
    const readyTimer = setTimeout(() => {
      if (this.child !== child || this.state !== "starting") return;
      const reason = `Restricted access did not answer within ${Math.round((this.options.readyTimeoutMs ?? READY_TIMEOUT_MS) / 1000)} seconds, so it was stopped.`;
      finish(this.failRun(reason));
      void this.endTree(child);
    }, this.options.readyTimeoutMs ?? READY_TIMEOUT_MS);
    this.exited = new Promise<void>((resolve) => {
      child.once("exit", (code, signal) => {
        out.flush();
        err.flush();
        if (this.child === child) {
          this.child = undefined;
          this.endSdkWatch();
          if (this.state === "starting" || this.state === "running") {
            finish(
              this.failRun(
                this.lastError ??
                  `Restricted access ended unexpectedly (${code !== null ? `exit code ${code}` : `signal ${signal}`}).`,
              ),
            );
          } else if (this.state === "stopping") {
            this.state = "stopped";
            this.changed();
          }
        }
        resolve();
      });
    });
    child.once("error", (error) => {
      if (this.child !== child) return;
      finish(this.failRun(`Could not start Restricted access: ${errorText(error)}`));
    });
    child.on("message", (raw: unknown) => {
      if (this.child !== child) return;
      const message = parseChildMessage(raw);
      if (!message) {
        this.options.output(
          "Restricted access sent a message that is not of the contract; dropped.",
        );
        return;
      }
      switch (message.kind) {
        case "ready": {
          if (this.state !== "starting") return;
          const mismatch = readyMismatch(
            message,
            { ...expected, pid: child.pid ?? -1 },
            this.options.platform ?? process.platform,
          );
          if (mismatch) {
            finish(this.failRun(`Restricted access was stopped: ${mismatch}.`));
            void this.endTree(child);
            return;
          }
          this.ready = message;
          this.state = "running";
          this.changed();
          finish(undefined);
          return;
        }
        case "status":
          this.status = message;
          this.changed();
          return;
        case "notice":
          this.addNotice(message.message);
          this.options.output(
            `notice: ${redactSecret(message.message, this.options.frontSecret())}`,
          );
          this.options.notify(
            "warning",
            `Restricted access: ${redactSecret(message.message, this.options.frontSecret())}`,
          );
          this.changed();
          return;
        case "fatal":
          this.lastError = redactSecret(message.message, this.options.frontSecret());
          this.options.output(`fatal: ${this.lastError}`);
          if (this.state === "starting") {
            finish(this.failRun(this.lastError));
            void this.waitOrEnd(child);
          }
          return;
      }
    });
    try {
      child.send(init);
      this.watchClaudeAgentSdk(child, init);
    } catch (error) {
      finish(this.failRun(`Could not reach Restricted access: ${errorText(error)}`));
      void this.endTree(child);
    }
    return settled;
  }

  /** Send `config` with the settings as they are now; nothing while no child runs. */
  sendConfig(settings: SettingsSnapshot): void {
    if (this.state !== "running" || !this.child) return;
    try {
      this.child.send({ kind: "config", settings });
    } catch {
      // The child is ending; its exit is handled there.
    }
  }

  /**
   * Stop the child: `stop`, then its process tree is ended when it has not ended within
   * STOP_TIMEOUT_MS. Resolves when it is gone.
   */
  async stop(reason: StopReason): Promise<void> {
    const child = this.child;
    if (!child) {
      if (this.state !== "failed") this.state = "stopped";
      this.recordStop(reason, "ok");
      this.changed();
      return;
    }
    this.state = "stopping";
    this.endSdkWatch();
    this.changed();
    try {
      child.send({ kind: "stop", reason });
    } catch {
      // The channel is closed; the tree is ended below if the process stays.
    }
    await this.waitOrEnd(child);
    if (this.child === child) this.child = undefined;
    this.state = "stopped";
    this.recordStop(reason, "ok");
    this.changed();
  }

  /** Record in the administrator's audit that a failed run ended. */
  private failRun(reason: string): string {
    this.endSdkWatch();
    this.state = "failed";
    this.lastError = reason;
    this.recordStop("failed", "failed", reason);
    this.changed();
    return reason;
  }

  private recordStop(reason: StopReason | "failed", result: "ok" | "failed", why?: string): void {
    if (this.stopRecorded) return;
    this.stopRecorded = true;
    const dir = this.auditDir;
    const workspaceId = this.workspaceId;
    if (dir === undefined || workspaceId === undefined) return;
    try {
      this.audit.record(dir, workspaceId, "restricted_stop", {
        result,
        reason: reason,
        detail: why ? { message: why } : {},
      });
    } catch (error) {
      this.options.output(
        `The administrator's audit cannot be written in ${dir} (${errorCode(error)}): the stop is not recorded.`,
      );
    }
  }

  /** Record a change of the VS Code history sharing setting while Restricted access runs. */
  recordSharing(shared: boolean): void {
    if (!this.active || this.auditDir === undefined || this.workspaceId === undefined) return;
    try {
      this.audit.record(this.auditDir, this.workspaceId, "share_vscode_history", {
        detail: { shared },
      });
    } catch (error) {
      this.options.output(
        `The administrator's audit cannot be written in ${this.auditDir} (${errorCode(error)}): the change of "${SHARE_VSCODE_HISTORY_SETTING}" is not recorded.`,
      );
    }
  }

  /** Wait for the child to end for STOP_TIMEOUT_MS, then end its process tree. */
  private async waitOrEnd(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<boolean>((resolve) => child.once("exit", () => resolve(true)));
    const timeout = new Promise<boolean>((resolve) =>
      setTimeout(() => resolve(false), this.options.stopTimeoutMs ?? STOP_TIMEOUT_MS),
    );
    if (await Promise.race([exited, timeout])) return;
    await this.endTree(child);
    await Promise.race([
      exited,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000)),
    ]);
  }

  private async endTree(child: ChildProcess): Promise<void> {
    const pid = child.pid;
    if (pid === undefined) return;
    await (this.options.killTree ?? ((p: number) => killProcessTree(p)))(pid);
  }

  private addNotice(message: string): void {
    this.notices.push(message);
    if (this.notices.length > MAX_NOTICES)
      this.notices.splice(0, this.notices.length - MAX_NOTICES);
  }

  private changed(): void {
    this.options.onChange?.();
  }

  /** Resolves when the last child started has ended (immediately when there is none). */
  whenExited(): Promise<void> {
    return this.exited;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : errorText(error);
}

/** The audit state of a status, as `/browser` shows it. */
export function auditStateText(state: AuditState | undefined): string {
  switch (state) {
    case "ok":
      return "written";
    case "failing":
      return "cannot be written: members' operations are refused";
    case "none":
      return "none";
    default:
      return "unknown";
  }
}
