// web-host-ipc.ts — the messages between the extension (the parent) and a Restricted access process
// (pi-studio-web-host started with `--member`, the child), over the IPC channel of child_process.
//
// Both sides use these types and check every message they receive with the parse functions: a
// message of an unknown kind or of a wrong shape is dropped (and the receiver notes that it was).
// The parent only shows and records what the child sends; the child runs extensions the
// administrator installed, which can call `process.send` too.
//
// No secret travels here: the child reads the front proof from its file itself. The one place the
// parent names for the child to read from is the Claude Agent SDK's directory (`claudeAgentSdk`).
// The child checks the package there against the version `init` names before it loads it.

import * as path from "node:path";
import { BUILD_ID_PATTERN } from "./build-id.ts";
import { WORKSPACE_ID_PATTERN } from "./browser/restricted.ts";

/** The version of these messages; the child refuses an init of another one. */
export const WEB_HOST_IPC_VERSION = 1;

/** The longest text a notice or a fatal carries; a longer one is not a message of this contract. */
export const MAX_IPC_TEXT = 4000;

/** One setting as VS Code's `WorkspaceConfiguration.inspect` reports it. */
export interface SettingInspection {
  readonly defaultValue?: unknown;
  readonly globalValue?: unknown;
  readonly workspaceValue?: unknown;
}

/** The `pi.*` settings as the parent read them, by full key (`pi.mcp.enabled`). */
export type SettingsSnapshot = Readonly<Record<string, SettingInspection>>;

/** The one folder of the window the child serves. */
export interface InitWorkspace {
  /** The folder's absolute path. */
  readonly folder: string;
  /** `workspaceIdOf(folder)`; the child refuses one that does not match. */
  readonly workspaceId: string;
  /** The name the list at "/" shows; may be empty. */
  readonly name: string;
}

/** Why the parent stops the child: off, a restart (or a window reload), or the extension ending. */
export type StopReason = "off" | "restart" | "exit";

/**
 * Where the Claude Agent SDK is, for the child to load it from (the child's environment is cut, so
 * nothing else reaches it). Present when this extension has a source for the SDK; absent: the child
 * leaves the provider to import the SDK itself, as the separate web host does.
 */
export interface InitClaudeAgentSdk {
  /** The version this build of the extension needs (its pin). */
  readonly version: string;
  /** The SDK package's directory (absolute) when it is ready; else it comes later as `claudeAgentSdk`. */
  readonly dir?: string;
}

export interface InitMessage {
  readonly kind: "init";
  readonly version: number;
  /** The parent's build ID (`dist/build-id.json`); the child refuses another one. */
  readonly buildId: string;
  readonly workspace: InitWorkspace;
  /**
   * The settings. The child reads them as Restricted access does: the user's values and the
   * defaults, the workspace's values of two keys only, and the fixed values over all of them.
   */
  readonly settings: SettingsSnapshot;
  /** The port this workspace's server had the last time; tried first when it is in the range. */
  readonly lastPort?: number;
  /** VS Code's session directories of this workspace; members never reach them. */
  readonly vscodeSessionDirs: readonly string[];
  /** Where the Claude Agent SDK is; see InitClaudeAgentSdk. */
  readonly claudeAgentSdk?: InitClaudeAgentSdk;
}

export interface ConfigMessage {
  readonly kind: "config";
  readonly settings: SettingsSnapshot;
}

export interface StopMessage {
  readonly kind: "stop";
  readonly reason: StopReason;
}

/** The SDK became ready after `init`: its package directory (absolute). */
export interface ClaudeAgentSdkMessage {
  readonly kind: "claudeAgentSdk";
  readonly dir: string;
}

export type ParentMessage = InitMessage | ConfigMessage | StopMessage | ClaudeAgentSdkMessage;

export interface ReadyMessage {
  readonly kind: "ready";
  readonly pid: number;
  readonly port: number;
  readonly buildId: string;
  readonly workspaceId: string;
  readonly agentDir: string;
}

/** Whether the audit can be written: "ok", "failing", or "none" while the host has no audit. */
export type AuditState = "ok" | "failing" | "none";

export interface StatusMessage {
  readonly kind: "status";
  readonly connections: number;
  readonly users: number;
  readonly sessions: number;
  readonly running: number;
  readonly audit: AuditState;
  /** Where the audit is written (absolute); fixed from the start of the process to its end. */
  readonly auditDir?: string;
}

/** A warning for the administrator. */
export interface NoticeMessage {
  readonly kind: "notice";
  readonly message: string;
}

/** Why the child cannot start; it ends after sending this. */
export interface FatalMessage {
  readonly kind: "fatal";
  readonly message: string;
}

export type ChildMessage = ReadyMessage | StatusMessage | NoticeMessage | FatalMessage;

const BUILD_ID_SHAPE = BUILD_ID_PATTERN;
const WORKSPACE_ID_SHAPE = WORKSPACE_ID_PATTERN;
const STOP_REASONS: readonly StopReason[] = ["off", "restart", "exit"];
const AUDIT_STATES: readonly AuditState[] = ["ok", "failing", "none"];

function record(raw: unknown): Record<string, unknown> | undefined {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined;
}

function count(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0;
}

function port(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_IPC_TEXT;
}

function absolutePath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && path.isAbsolute(value);
}

/** A directory the parent names for the child to read: absolute, no NUL, within MAX_IPC_TEXT. */
function sdkDir(value: unknown): value is string {
  return absolutePath(value) && value.length <= MAX_IPC_TEXT && !value.includes("\0");
}

/** The `claudeAgentSdk` of an init, or false when it is not of the form (undefined: none given). */
function claudeAgentSdkOf(raw: unknown): InitClaudeAgentSdk | undefined | false {
  if (raw === undefined) return undefined;
  const entry = record(raw);
  if (!entry || !text(entry.version)) return false;
  if (entry.dir !== undefined && !sdkDir(entry.dir)) return false;
  return {
    version: entry.version,
    ...(entry.dir !== undefined ? { dir: entry.dir as string } : {}),
  };
}

/** The snapshot as given, when every entry is an inspection of a `pi.*` key; else undefined. */
function settingsOf(raw: unknown): SettingsSnapshot | undefined {
  const entries = record(raw);
  if (!entries) return undefined;
  const out: Record<string, SettingInspection> = {};
  for (const [key, value] of Object.entries(entries)) {
    const inspection = record(value);
    if (!key.startsWith("pi.") || !inspection) return undefined;
    out[key] = {
      ...(Object.hasOwn(inspection, "defaultValue")
        ? { defaultValue: inspection.defaultValue }
        : {}),
      ...(Object.hasOwn(inspection, "globalValue") ? { globalValue: inspection.globalValue } : {}),
      ...(Object.hasOwn(inspection, "workspaceValue")
        ? { workspaceValue: inspection.workspaceValue }
        : {}),
    };
  }
  return out;
}

function initOf(m: Record<string, unknown>): InitMessage | undefined {
  const workspace = record(m.workspace);
  const settings = settingsOf(m.settings);
  const dirs = m.vscodeSessionDirs;
  const claudeAgentSdk = claudeAgentSdkOf(m.claudeAgentSdk);
  if (
    claudeAgentSdk === false ||
    !Number.isInteger(m.version) ||
    typeof m.buildId !== "string" ||
    !BUILD_ID_SHAPE.test(m.buildId) ||
    !workspace ||
    !absolutePath(workspace.folder) ||
    typeof workspace.workspaceId !== "string" ||
    !WORKSPACE_ID_SHAPE.test(workspace.workspaceId) ||
    typeof workspace.name !== "string" ||
    workspace.name.length > MAX_IPC_TEXT ||
    !settings ||
    (m.lastPort !== undefined && !port(m.lastPort)) ||
    !Array.isArray(dirs) ||
    !dirs.every(absolutePath)
  ) {
    return undefined;
  }
  return {
    kind: "init",
    version: m.version as number,
    buildId: m.buildId,
    workspace: {
      folder: workspace.folder,
      workspaceId: workspace.workspaceId,
      name: workspace.name,
    },
    settings,
    ...(m.lastPort !== undefined ? { lastPort: m.lastPort as number } : {}),
    vscodeSessionDirs: [...dirs],
    ...(claudeAgentSdk ? { claudeAgentSdk } : {}),
  };
}

/** A message the child received from the parent, or undefined when it is not one. */
export function parseParentMessage(raw: unknown): ParentMessage | undefined {
  const m = record(raw);
  if (!m) return undefined;
  switch (m.kind) {
    case "init":
      return initOf(m);
    case "config": {
      const settings = settingsOf(m.settings);
      return settings ? { kind: "config", settings } : undefined;
    }
    case "stop":
      return STOP_REASONS.includes(m.reason as StopReason)
        ? { kind: "stop", reason: m.reason as StopReason }
        : undefined;
    case "claudeAgentSdk":
      return sdkDir(m.dir) ? { kind: "claudeAgentSdk", dir: m.dir } : undefined;
    default:
      return undefined;
  }
}

/** A message the parent received from the child, or undefined when it is not one. */
export function parseChildMessage(raw: unknown): ChildMessage | undefined {
  const m = record(raw);
  if (!m) return undefined;
  switch (m.kind) {
    case "ready":
      return Number.isInteger(m.pid) &&
        (m.pid as number) > 0 &&
        port(m.port) &&
        typeof m.buildId === "string" &&
        BUILD_ID_SHAPE.test(m.buildId) &&
        typeof m.workspaceId === "string" &&
        WORKSPACE_ID_SHAPE.test(m.workspaceId) &&
        absolutePath(m.agentDir)
        ? {
            kind: "ready",
            pid: m.pid as number,
            port: m.port,
            buildId: m.buildId,
            workspaceId: m.workspaceId,
            agentDir: m.agentDir,
          }
        : undefined;
    case "status":
      return count(m.connections) &&
        count(m.users) &&
        count(m.sessions) &&
        count(m.running) &&
        AUDIT_STATES.includes(m.audit as AuditState) &&
        (m.auditDir === undefined ||
          (absolutePath(m.auditDir) && (m.auditDir as string).length <= MAX_IPC_TEXT))
        ? {
            kind: "status",
            connections: m.connections,
            users: m.users,
            sessions: m.sessions,
            running: m.running,
            audit: m.audit as AuditState,
            ...(m.auditDir !== undefined ? { auditDir: m.auditDir as string } : {}),
          }
        : undefined;
    case "notice":
    case "fatal":
      return text(m.message) ? { kind: m.kind, message: m.message } : undefined;
    default:
      return undefined;
  }
}

/** What the parent expects of the child it started. */
export interface ExpectedChild {
  readonly pid: number;
  readonly buildId: string;
  readonly workspaceId: string;
  readonly agentDir: string;
}

/**
 * Why the parent must stop the child that sent `ready`, or undefined when the child is the one it
 * started: the same process, build, workspace and agent directory. Paths compare resolved, and
 * without case on Windows.
 */
export function readyMismatch(
  ready: ReadyMessage,
  expected: ExpectedChild,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (ready.pid !== expected.pid) return "the process that answered is not the one started";
  if (!buildIdsMatch(expected.buildId, ready.buildId)) {
    return "the Restricted access files are of another build than this extension";
  }
  if (ready.workspaceId !== expected.workspaceId) return "it serves another workspace";
  const resolve = platform === "win32" ? path.win32.resolve : path.posix.resolve;
  const fold = (p: string): string =>
    platform === "win32" ? resolve(p).toLowerCase() : resolve(p);
  if (fold(ready.agentDir) !== fold(expected.agentDir)) {
    return "it uses another agent directory";
  }
  return undefined;
}

/** Whether two build IDs are the same build; an ID that is not of the form never matches. */
export function buildIdsMatch(own: string, theirs: string): boolean {
  return BUILD_ID_SHAPE.test(own) && own === theirs;
}
