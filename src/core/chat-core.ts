// chat-core.ts — the chat logic both hosts share: sessions, dialogs, event translation, command
// routing and state push (web host design, P6).
//
// It must not import vscode (check-web-graph). What differs between the VS Code extension and the
// web host is reached through core/platform.ts or through the protected abstract hooks below,
// which ChatPanelProvider implements with today's VS Code behavior.

import { CLOSE_TAB_CLOSED } from "../browser/close-codes.ts";
import { noteReload } from "../claude-agent-sdk/source.ts";
import { parsePathArgument } from "../command-args.ts";
import { isDangerousShellCommand } from "../extensions/permission-gate.ts";
import { withShellCommandPrefix } from "../extensions/shell-command-prefix.ts";
import { evaluateShellGuard } from "../extensions/shell-guard.ts";
import { openLinkFromWebview } from "../external-link.ts";
import { collectArgumentCompletions } from "../command-arg-completion.ts";
import {
  DEFAULT_MARKDOWN_COLUMNS,
  collectMarkdownOverrides,
  markdownTransformersOf,
  transformMarkdownDocument,
} from "../markdown-overrides.ts";
import {
  rewriteAgentSlashCommand as rewriteAgentSlashCommandPure,
  rewriteSkillSlashCommand as rewriteSkillSlashCommandPure,
} from "../slash-rewrite.ts";
import { classifySteer } from "../steer-classify.ts";
import {
  createSubagentTool,
  createDelegationContractTool,
  type SubagentOptions,
  discoverAgents,
} from "@gigamori/pi-subagent";
import {
  readDelegationInputs,
  readDelegationPolicy,
  type DelegationInputs,
} from "../delegation-policy.ts";
import {
  buildInheritedExtensionEntries,
  type ChildRunManager,
  ChildServicesCache,
  childServicesCredentialWaits,
  createChildRunManager,
  DelegationContract,
  type ExecutionProfiles,
  type ExplicitModelChannel,
  type ExtensionCatalogEntry,
  type PiSendLike,
  setChildHostPolicy,
  type StartChildRunOptions,
} from "@gigamori/pi-child-session-core";
import {
  readChildSessionExecutionProfiles,
  readChildSessionStopGraceSeconds,
  readChildSessionTimeoutSeconds,
  readExplicitModelChannel,
} from "../child-session-profiles.ts";
import {
  getEnabledExtensionFactories,
  getChildExtensionEntriesReader,
  TRUST_DECISION_SNAPSHOT_KEY,
  snapshotExtensionToggles,
  dedupeAutoloadedExtensions,
  getBuiltinExtensionLoaderOptions,
  getBuiltinExtensionEntries,
  awaitLlmWikiPreload,
  readClaudeAgentSdkWebToolsMode,
  EXTENSION_TOGGLE_KEYS,
} from "../extensions/index.ts";
import { gateBundledProviderRegistrations } from "../extensions/bundled-providers.ts";
import { AccessRulesService, type AccessRulesCheck } from "../extensions/access-rules-service.ts";
import {
  readSharedTaskflowFile,
  sharedTaskflowReadPolicy,
} from "../extensions/shared-taskflow-view.ts";
import {
  buildSharedReadRoots,
  isPathAllowed,
  sharedReadLayout,
} from "../extensions/workspace-sandbox.ts";
import { findAccessRulesWarnings, type AccessRulesWarning } from "../access-rules-notice.ts";
import { dropProviderOfExcludedLlama } from "../extensions/llama-host.ts";
import { bridgeDynamicProviders, resetBridgeWarn } from "../extensions/provider-bridge.ts";
import {
  WORKTREE_BINDING_CUSTOM_TYPE,
  inheritWorktreeBinding,
  startedByHandoff,
  resolveBindingState,
  resolveBindingStateOfData,
  type BindingState,
  type WorktreeBindingData,
} from "../extensions/worktree-binding-core.ts";
import {
  WorktreeBindingRegistry,
  type BindNowOutcome,
  type BindingRequestOutcome,
} from "../extensions/worktree-binding-registry.ts";
import { readSessionFileBinding } from "../extensions/worktree-binding-session-file.ts";
import type { StartResumeResult } from "../extensions/usage-limit-resume/index.ts";
import type { AfterLeave, LeaveSession, RemovalNotify } from "@gigamori/pi-remove";
import { getProjectTrust, isProjectTrustGateEnabled } from "../project-trust.ts";
import { ProjectSelector, type ProjectSelectorHost } from "../project-selector.ts";
import { StudioWebTools, type StudioWebToolsHandle } from "../web-tools-host.ts";
import { costBreakdownLines } from "../usage-breakdown.ts";
import { createVirtualModelLedger, type VirtualModelLedger } from "../virtual-model-cleanup.ts";
import {
  applyAddedDefaultTools,
  applyAddedDefaultToolsToAll,
  applyRestoreDefaultTools,
  recordDefaultToolsBaseline,
  transferDefaultToolsBaseline,
} from "../default-tools-sync.ts";
import * as nodeFs from "node:fs";
import { createExtensionUIContext, createStubTheme } from "../extension-ui-context.ts";
import {
  collapsedUpdateLines,
  collectExtensionChangelogUpdates,
  extensionUpdatesMarkdown,
  piChangelogMarkdown,
} from "../extension-changelog.ts";
import { stripAnsiControl } from "../webview/ansi-strip.ts";
import {
  type ServicesConfig,
  buildOwner,
  type BuildOwnerDeps,
  DiagnosticAnnouncer,
  type ExtensionToggleSnapshot,
  type OwnerCloseReason,
  type SessionServicesOwner,
} from "../main-session-services.ts";
import {
  type AgentSession,
  SettingsManager,
  type ExtensionCommandContextActions,
  type SessionBeforeForkEvent,
  type SessionBeforeSwitchEvent,
  type SessionInfo,
  type SessionStartEvent,
  SessionManager,
  type ToolDefinition,
  type ExtensionFactory,
  type InlineExtension,
  type UsageRecord,
  ModelRegistry,
  ModelRuntime,
  createAgentSessionFromServices,
  getAgentDir,
  getReadmePath,
} from "@earendil-works/pi-coding-agent";
import type {
  ViewBoundMsg,
  SessionSnapshot,
  WorktreeDisplay,
  CheckpointDTO,
  SurfaceId,
  ListEntry,
  HostBoundMsg,
  AddressedHostBoundMsg,
  CmdEntry,
  MarkdownOverride,
  TreeSummaryState,
} from "../webview/protocol.ts";
import {
  BLOCKED_KINDS_BY_URGENCY,
  BLOCKED_WAIT_PHRASE,
  type BlockedKind,
  type BlockedKindCounts,
  mostUrgentBlockedKind,
  type SessionStatus,
  sessionStatusOf,
} from "../webview/session-status.ts";
import { answersFit, type AskUserAnswer, type AskUserQuestion } from "../webview/ask-user-shape.ts";
import { loadRoleModeConfig, listAllModeEntries } from "../role-mode-loader.ts";
import {
  cacheExtensionUiStateInto,
  createSessionExtUiCache,
  type SessionExtUiCache,
  createSessionEventDispatcher,
} from "../ui-routing.ts";
import {
  CheckpointManager,
  checkpointPlaceAccess,
  type CheckpointDiffViewer,
  type CheckpointHost,
  type CheckpointWorkplace,
} from "../checkpoint-manager.ts";
import { getCacheWarmingSnapshot } from "../cache-warming-snapshot.ts";
import { getCacheHitSnapshot } from "../cache-hit-snapshot.ts";
import { resolveWorkspaceCwd } from "../workspace-cwd.ts";
import {
  askMissingSessionCwd,
  findMissingSessionCwd,
  forkSessionIntoCwd,
} from "../missing-session-cwd.ts";
import { resolveConfiguredSessionDir, listSessionsUnion } from "../session-list.ts";
import type { SharedHostPolicy } from "./shared-host-policy.ts";
import { type PostTarget } from "../chat-host.ts";
import { SessionTabRegistry, type SessionTabRegistryHost } from "../session-tab-registry.ts";
import {
  forkBubbleText,
  queuedMessageLabel,
  reconstructSubagent,
  skillBubbleText,
} from "../invocation-display.ts";
import {
  buildTodolistProgress,
  getTodolistState,
  restoreActiveTodolist,
  setTodolistStateChangeCallback,
  cleanupTodolistSession,
} from "@gigamori/pi-todolist";
import * as nodePath from "node:path";
import type { SessionEntry } from "./session-entry.ts";
import { buildBranchIndex, type BranchIndex } from "./branch-siblings.ts";
import { BROWSER_ACCESS_FILES_TYPE, filesCardItem } from "./browser-access-files.ts";
import {
  appendCacheWarmNotice,
  cacheMissText,
  collectCacheMisses,
  collectReasoningDropTexts,
  compactionCostText,
  noticeFlagsOf,
  noticeItem,
} from "./transcript-notices.ts";

import { platform } from "./platform.ts";
import { keyHint, keyText } from "./key-hints.ts";
import { textForBrowserCard } from "../utf8-limit.ts";
import type { ModelPickerHost, ModelSelectionContext } from "./model-picker.ts";
import {
  classifyCommandLabel,
  type BuiltinCommandLabel,
  type ClassifiedCommandLabel,
} from "./command-policy.ts";
import type { CoreSurface, MementoLike } from "./transport.ts";
import {
  currentOrigin,
  runWithOrigin,
  type OriginContext,
  type OriginMember,
} from "./origin-context.ts";
import { isComposerAction } from "../webview/composer-actions.ts";

/** Same file by the rule of `SessionTabRegistry.findOpenTabByPath`: resolved, lower-cased on win32. */
function isSameFilePath(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const norm = (p: string): string => {
    const r = nodePath.resolve(p);
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

/**
 * a:52 / M1 — select the streaming transient to place on a SessionSnapshot. While
 * NOT streaming it returns nothing, so a run that ended without a clean agent_end
 * (a fault) can never restore a stale partial message into a non-streaming tab.
 * Pure + exported so the load-bearing gate is unit-tested.
 */
export function selectStreamingTransient(
  isStreaming: boolean,
  streamingMessage: unknown,
  pendingToolCallIds: ReadonlySet<string>,
): { streamingMessage: unknown; pendingToolCallIds: string[] | undefined } {
  if (!isStreaming) return { streamingMessage: undefined, pendingToolCallIds: undefined };
  return {
    streamingMessage,
    pendingToolCallIds: pendingToolCallIds.size > 0 ? [...pendingToolCallIds] : undefined,
  };
}

/**
 * Owner key for a pending dialog opened while no session is active yet (U-A1, §2.3's
 * ownerless rule can't read an active session id that doesn't exist). Assumed distinct
 * from any real session id (unverified against the session-id generator in
 * @earendil-works/pi-coding-agent); harmless either way in U-A1 since no reader compares
 * owners (all lookups scan every bucket by dialog id only) — collision only becomes a
 * concern once U-A2 activates owner matching.
 */
export const NO_ACTIVE_SESSION_OWNER = "";

/**
 * Per-owner (= session id at dialog-open time) bucket of dialog resolvers awaiting a
 * WebView answer. U-A1（§7.2）introduces this shape so that U-B can fold `pickerData` /
 * `resumeSessionIds` into it as further per-owner fields instead of adding parallel maps
 * (§1.2: "別々の Map を 5 本並べない"). U-A1 recorded the owner but never checked it
 * against a responder's origin — U-A2 activated that check for confirms/inputs/selects.
 *
 * `pickerData` / `resumeSessionIds` (U-B, §1.2): the `tree`/`resume` inline pickers'
 * state, folded in as further per-owner fields rather than the two separate flat maps
 * they used to be. Unlike confirms/inputs/selects, reading them does not reject a
 * mismatched origin — `handlePickerSelect` resolves the owner from the origin's
 * displayed session and reads that owner's bucket directly (§7.2 U-B).
 *
 * A pending confirm/input/select keeps the event it was posted with next to its resolver, and an
 * open `tree`/`resume` picker keeps its `item_list` event in `pickerEvents`: a face that attaches
 * after the post gets none of them from the post itself, so `replayPendingDialogs` re-sends them
 * when that face's first `init` arrives.
 */
export type PendingDialog<T> = {
  /** The event the dialog was posted with, kept so a face that attaches later can be sent it. */
  event: ViewBoundMsg;
  /**
   * What the session waits for in this dialog, for its status dot. Absent means `question` (the
   * host's own dialogs and the `ask_user` form give none).
   */
  blockedKind?: BlockedKind;
  resolve: (value: T | null) => void;
};

export type OwnerDialogState = {
  confirms: Map<string, PendingDialog<string>>;
  inputs: Map<string, PendingDialog<string>>;
  selects: Map<string, PendingDialog<string>>;
  /** `ask_user` forms (keyed by dialogId). Several can wait at once: one per tool call. */
  askUsers: Map<string, PendingDialog<AskUserAnswer[]>>;
  /** Temporary data for inline pickers (keyed by pickerId). */
  pickerData: Map<string, Map<string, string>>;
  /** The `item_list` event of each open inline picker (keyed by pickerId), for replay. */
  pickerEvents: Map<string, ViewBoundMsg>;
  /** Resume picker: maps a session file path → its sessionId, for open-tab dedup (H8). */
  resumeSessionIds: Map<string, string>;
};

/**
 * The kind of face a command list is for: a browser page, or a face of VS Code (a sidebar or an
 * editor). The two are not shown the same commands (`catalogFilter`).
 */
export type CatalogFace = "browser" | "vscode";

/**
 * What the host did with the attachments of a send (`ChatCore.receiveAttachments`): took them, and
 * `append` (when given) goes after the message's text; or refused the send, and `reason` says why.
 */
export type ReceivedAttachments =
  | { readonly ok: true; readonly append?: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Fallback tool pre-render width (U-D, §1.3) when no face displaying a session has
 * reported a width yet — matches the pre-U-D single-field default.
 */
export const DEFAULT_VIEWPORT_WIDTH = 80;

/**
 * The context argument pi hands to a tool's `renderCall` / `renderResult`. The context
 * literals in `tryRenderCall` / `tryRenderResult` are checked against these with
 * `satisfies`, so a field pi adds to the context becomes a compile error here instead
 * of a silently missing value (the renderers are called through an untyped `Function`).
 */
export type ToolRenderCallContext = Parameters<NonNullable<ToolDefinition["renderCall"]>>[2];

export type ToolRenderResultContext = Parameters<NonNullable<ToolDefinition["renderResult"]>>[3];

/**
 * The `withSession` callback of `ctx.newSession`, derived from the public action type because the
 * package does not export `ReplacedSessionContext`.
 */
type NewSessionWithSession = NonNullable<
  NonNullable<Parameters<ExtensionCommandContextActions["newSession"]>[0]>["withSession"]
>;

/**
 * The `resultDelivery.pi` of Studio's subagent tool. The run manager's `start` replaces it with
 * the sender of the run's own parent session (`ChatCore.childRunSender`), so this one is never
 * reached by a run the tool starts.
 */
const UNROUTED_RESULT_DELIVERY: PiSendLike = {
  sendMessage: () => {
    throw new Error("subagent result delivery is not routed to a parent session");
  },
};

/**
 * The command kinds only the extension serves: editor files and panels, the tree, trust, auth,
 * settings and the session dashboard. Its provider supplies them from platformRoutes(); a host
 * without them answers them as unsupported.
 */
export const HOST_ROUTE_KINDS = [
  "pick_file",
  "tab_rename",
  "import_session",
  "session_dashboard",
  "export_html",
  "share_session",
  "show_changelog",
  "fork",
  "debug",
  "trust_workspace",
  "switch_primary_root",
  "open_in_editor",
  "open_in_browser",
  "copy_browser_list_url",
  "browser_close_tab",
  "close_session",
  "tree_open",
  "tree_summarize_branch",
  "tree_show_summary",
  "tree_label_edit",
  "fork_from",
  "tree_detail",
  "file_query",
  "compose_draft",
  "overlay_focus",
  "open_file",
  "tools_open",
  "enable_user_defined_tools",
  "apply_tool_changes",
  "providers_open",
  "apply_provider_changes",
  "providers_open_config",
  "models_dev_open",
  "models_dev_select",
  "models_dev_models_open",
  "models_dev_models_select",
  "models_dev_confirm",
  "models_dev_release",
  "settings_open",
  "settings_write",
  "settings_open_vscode",
  "model_thinking_set",
  "model_thinking_clear",
  "decision_server_check",
  "decision_server_move",
  "auth_status",
  "auth_login",
  "remove_key",
  "oauth_stop",
] as const satisfies readonly HostBoundMsg["kind"][];

export type HostRouteKind = (typeof HOST_ROUTE_KINDS)[number];

export type HostRoutes = Pick<HostCommandHandlers, HostRouteKind>;

/**
 * The part of the model controller the shared chat code uses. The extension's
 * AuthModelController (auth panel + model picker) satisfies it.
 */
export interface ModelCatalogPort {
  forgetVirtualModels(removed: readonly { provider: string; id: string }[]): void;
  sendModelList(origin?: SurfaceId, intent?: "open" | "update", query?: string): Promise<void>;
  applyModelSelection(
    modelId: string,
    provider: string,
    origin: SurfaceId,
    requestId: string,
  ): Promise<void>;
  closeModelPicker(origin: SurfaceId, requestId: string): void;
  ensureAvailableModels(): Promise<any[]>;
  dropModelSurface(origin: SurfaceId): void;
  findAvailableModel(provider: string, id: string): any | undefined;
}

// ============================================================================
// Helpers
// ============================================================================

/** Whether two toggle snapshots differ in an extension toggle or in the trust decision. */
export function togglesDiffer(a: ExtensionToggleSnapshot, b: ExtensionToggleSnapshot): boolean {
  return [...EXTENSION_TOGGLE_KEYS, TRUST_DECISION_SNAPSHOT_KEY].some((k) => a[k] !== b[k]);
}

export function formatRelativeTime(date: Date): string {
  const diff = Date.now() - date.getTime();
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString();
}

const BRANCH_PREVIEW_MAX = 80;

const BRANCH_PREVIEW_SKILL_BLOCK = /<skill\s+name="([^"]+)"[^>]*>[\s\S]*?<\/skill>/;

/**
 * The first line of a user message or custom_message entry's text, cut short; undefined if none.
 * A user message is read the way its bubble shows it: a skill or subagent invocation as the
 * `/command` that was typed, not the expansion pi stored (same rewrite as `pushMessages`).
 */
function branchPreview(entry: any): string | undefined {
  const isMessage = entry?.type === "message";
  const content = isMessage ? entry.message?.content : entry?.content;
  let text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((part: any) => part?.type === "text" && typeof part.text === "string")
            .map((part: any) => part.text)
            .join("\n")
        : "";
  if (isMessage && entry.message?.role === "user") {
    const skill = BRANCH_PREVIEW_SKILL_BLOCK.exec(text);
    if (skill) {
      text = skillBubbleText(
        skill[1] ?? "",
        text.replace(BRANCH_PREVIEW_SKILL_BLOCK, "").trim(),
      ).content;
    } else {
      text = reconstructSubagent(text.trim()) ?? text;
    }
  }
  const line = text
    .split(/\r?\n/)
    .map((l: string) => l.trim())
    .find((l: string) => l.length > 0);
  if (!line) return undefined;
  return line.length > BRANCH_PREVIEW_MAX ? `${line.slice(0, BRANCH_PREVIEW_MAX - 1)}…` : line;
}

/** A store that asks `store()` for the real one at each read and write. */
function lazyMemento(store: () => MementoLike): MementoLike {
  return {
    get: (<T>(key: string, ...rest: [T?]) =>
      rest.length > 0
        ? store().get<T>(key, rest[0] as T)
        : store().get<T>(key)) as MementoLike["get"],
    update: (key, value) => store().update(key, value),
  };
}

/**
 * kind → handler map for {@link ChatPanelProvider} routing. Indexed over the full
 * `HostBoundMsg["kind"]` union, so the routing object literal MUST supply an entry
 * for every command kind — a missing (or newly-added-but-unrouted) kind is a compile
 * error. This is the exhaustiveness (never-coverage) guarantee. Each value receives
 * its `Extract`-narrowed cmd, giving typed field access with no per-case casts.
 */
export type HostCommandHandlers = {
  [K in HostBoundMsg["kind"]]: (
    cmd: Extract<HostBoundMsg, { kind: K }> & { origin: SurfaceId },
  ) => void | Promise<void>;
};

/**
 * What the host remembers about a session's tree open on a face (specs/tree-overlay-session-scoped.md
 * T2): `treeInstanceId` names the opened tree instance (minted once per record, never reused, so a
 * stale close or a stale operation names a dead instance); `summary` tracks the branch summary (S
 * button) or the summarizing move (Shift+Enter) that tree started, so a face that comes back to the
 * session is told how it ended (T5). Cleared once delivered; `tree_closed`, the face going away, a
 * re-init (T3b) or the session closing drops the whole record.
 */
export interface TreeRecord {
  treeInstanceId: number;
  summary?: TreeSummaryState;
}

export abstract class ChatCore<A extends ModelCatalogPort = ModelCatalogPort> {
  /** The extension's install dir (dist/ lives under it), or undefined when the host has none. */
  protected readonly extensionPath: string | undefined;
  private readonly composerBindings = new Map<SurfaceId, { sessionId: string; revision: number }>();
  private readonly composerTransfers = new Map<string, { from: string; revision: number }>();
  private composerRevision = 0;
  private surfaceResetSeq = 0;
  private readonly surfaceResetGenerations = new Map<SurfaceId, number>();

  constructor(
    extensionPath: string | undefined,
    protected readonly sharedHost?: SharedHostPolicy,
  ) {
    this.extensionPath = extensionPath;
    if (sharedHost) {
      setChildHostPolicy({
        excludedTools: ["powershell"],
        createSettingsManager: ({ cwd, agentDir, projectTrusted }) =>
          sharedHost.createSettings(cwd, agentDir, projectTrusted ?? getProjectTrust(cwd)),
      });
    }
  }

  /** One event to one face. `deliver` is the only caller (check-addressing A2). */
  protected abstract postToHost(surface: CoreSurface, event: ViewBoundMsg): void;

  /** Close the editor face that shows `sessionId`, if there is one. */
  protected abstract closeEditorSurface(sessionId: string): void;

  /** The routes for HostRouteKind; merged into commandRoutes. Handlers must not read fields eagerly. */
  protected abstract platformRoutes(): HostRoutes;

  /** Show the host's auth panel (/auth, /login, /logout without an argument). */
  protected abstract openAuthPanel(): Promise<void>;

  /** Sign in to the provider named by `reference` (/login <provider>). */
  protected abstract loginByReference(reference: string): Promise<void>;

  /** Apply the host's own settings to a session's SettingsManager before its services are built. */
  protected abstract applyHostSettings(settingsManager: SettingsManager): void;

  /** Where the host keeps generated files (taskflow skills), or undefined when it has none. */
  protected abstract globalStoragePath(): string | undefined;

  /**
   * Extension factories only this host adds to a main session, after the registered ones. None by
   * default; the VS Code extension adds the pi-studio-caddy skill and its tool for the root certificate, which serve its Open in Browser.
   */
  protected hostExtensionFactories(): ExtensionFactory[] {
    return [];
  }

  /** Open session file `sessionPath` the way the host's session list does. */
  protected abstract resumeSessionFile(sessionPath: string): Promise<void>;

  /** Tell the host's session list that a session was renamed. */
  protected abstract onSessionRenamed(sessionPath: string, newName: string): void;

  /** The host's persistent per-workspace store (tabs, checkpoints, notices shown). */
  protected abstract hostWorkspaceState(): MementoLike;

  /**
   * The host's store shared by every window of the host: the approved access rules of each root,
   * keyed by the root's real path. Read at each use, never while the host is being constructed.
   */
  protected abstract hostGlobalState(): MementoLike;

  /**
   * Tell the user what a check of the access rules found (`check.notices`: rules seen for the first
   * time and applied, a change waiting for approval, a folder made no access). Called after every
   * check that ran, also with no notice, so a host can forget what it showed for a root that
   * settled (`accessRules.states()` holds every root). Must not throw.
   */
  protected abstract presentAccessRulesCheck(check: AccessRulesCheck): void;

  /**
   * Tell the user the warnings that hold for the access rules now (`maybeWarnAccessRulesGaps`), each
   * once. Called with every result, also an empty one, so a host can forget a warning that no longer
   * holds. Must not throw.
   */
  protected abstract presentAccessRulesWarnings(warnings: readonly AccessRulesWarning[]): void;

  /** The host's checkpoint diff view; read once when the checkpoint host is built. */
  protected abstract checkpointDiffViewer(): CheckpointDiffViewer;

  // Assigned by the host's constructor (it builds the controller with its own host object).
  protected authModelController!: A;

  protected abstract switchFollowOriginSurface(entry: SessionEntry, target: AgentSession): boolean;
  protected abstract syncSurfaceTitles(): void;

  protected abstract forkActiveSession(
    entryId: string,
    source: AgentSession | undefined,
    options?: { position?: "before" | "at" },
  ): Promise<AgentSession | undefined>;

  protected abstract maybeWarnUntrustedProject(cwd: string): void;
  protected abstract maybeWarnWeakenedToggles(): void;

  /**
   * Whether this host tells the user about the changelogs of updated extension packages at start-up
   * (`announceExtensionChangelog`). Off unless a host turns it on: the last-seen versions it records
   * are shared with the pi CLI, so a host with no notification the user can read must not record
   * them as seen.
   */
  protected announcesExtensionChangelog(): boolean {
    return false;
  }
  protected abstract pickPrimaryRoot(): Promise<string | null>;
  protected abstract retargetSurface(oldSessionId: string, newSessionId: string): void;

  // Implemented by the provider until they move into this class.

  abstract exportSession(origin?: SurfaceId, typedPath?: string): Promise<void>;
  abstract focusChat(): void;
  protected abstract forkFromSelection(
    session: AgentSession | undefined,
    origin?: SurfaceId,
  ): Promise<void>;
  protected abstract handleTreeOpen(origin: SurfaceId): Promise<void>;
  abstract handleTrustCommand(origin?: SurfaceId): Promise<void>;
  protected abstract importSession(origin: SurfaceId, typedPath?: string): Promise<void>;
  abstract showDebugInfo(origin?: SurfaceId): Promise<void>;
  abstract showHotkeys(origin?: SurfaceId): Promise<void>;

  abstract showSessionDashboard(): Promise<void>;

  protected abstract refreshTreeIfOpen(): void;
  protected abstract openSourceSession(checkpointId: string, origin: SurfaceId): Promise<void>;

  /** 生存している全面。id → レコード。U2 で導入（§1.1）。 */
  protected readonly surfaces = new Map<SurfaceId, CoreSurface>();

  /** sidebar 面の id。D-A により最大 1。undefined = sidebar 未解決 or 破棄済み。U2 で導入。 */
  protected sidebarSurfaceId: SurfaceId | undefined;

  /** editor 面の索引。1 セッション = 最大 1 パネル（I2/I3）。U3 で導入。 */
  protected readonly editorSurfaceBySession = new Map<string, SurfaceId>();

  /**
   * Browser faces by the session they show. A session may have several pages, unlike the editor
   * index. A key is removed when its last page goes, so a key present means a page shows it.
   */
  protected readonly browserSurfacesBySession = new Map<string, Set<SurfaceId>>();

  /** 直近に「ユーザが触った」面。active 面解決のヒント（§2.4）。U2 で導入。 */
  protected lastActiveSurfaceId: SurfaceId | undefined;

  /**
   * Tabs a toggle, trust or primary-root change found busy, by sessionId: regenerated on the
   * services chain once they settle (`regenerateIfDeferred`).
   */
  protected readonly deferredRegenerations = new Set<string>();

  /**
   * Every main session of this host, by session id, for `local:worktree-binding` and the readers of
   * a session's tool working place. One per ChatCore, so a services rebuild does not replace it.
   */
  protected readonly worktreeBindings = new WorktreeBindingRegistry({
    requestBinding: (sessionId, data) => this.requestWorktreeBinding(sessionId, data),
    bindNow: (sessionId, data) => this.bindWorktreeNow(sessionId, data),
    redirected: (sessionId) => this.noteWorktreeRedirect(sessionId),
    // Same name as the `[name]` prefix of a confirmation; an id with no tab is left to the caller.
    label: (sessionId) => this.sessionTabRegistry.tabs.find((t) => t.sessionId === sessionId)?.name,
  });

  private accessRulesService: AccessRulesService | undefined;
  private sharedReadRulesReady = false;

  /**
   * The access rules of every workspace root: which ones are in effect, and the approvals they wait
   * for. One per ChatCore, so a services rebuild does not replace it; its reader
   * (`effectiveRoots`) goes to the extension tables the way `worktreeBindings` does. Created at
   * first use, so the host's store is not asked for while the host is being constructed.
   */
  protected get accessRules(): AccessRulesService {
    this.accessRulesService ??= new AccessRulesService({
      store: lazyMemento(() => this.hostGlobalState()),
    });
    return this.accessRulesService;
  }

  /**
   * Check the rules file of every workspace folder (`AccessRulesService.refresh`). Store writes that
   * failed are logged. Never throws: a check that fails leaves the rules of the last one in effect
   * and returns undefined.
   */
  protected async checkAccessRules(): Promise<AccessRulesCheck | undefined> {
    try {
      const roots = platform()
        .workspace.folders()
        .map((folder) => folder.fsPath);
      const check = await this.accessRules.refresh(roots);
      if (this.sharedHost) this.sharedReadRulesReady = true;
      for (const error of check.errors) console.warn(`[pi-studio] ${error}`);
      return check;
    } catch (e) {
      console.warn(
        `[pi-studio] could not check the access rules: ${e instanceof Error ? e.message : String(e)}`,
      );
      return undefined;
    }
  }

  /**
   * Check the access rules and hand the host what it found. Run at the end of the first services
   * build, in `rebuildSessionServices` and on a plain `/reload`; a host's review command checks too.
   * There is no file watcher. Never throws.
   */
  protected async refreshAccessRules(): Promise<void> {
    const check = await this.checkAccessRules();
    if (!check) return;
    try {
      this.presentAccessRulesCheck(check);
    } catch (e) {
      console.warn(
        `[pi-studio] could not show the access rules notices: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Warn when the access rules cannot take effect as their files say: rules in effect while the
   * Workspace Sandbox is off, or while Shell Review is off (the shell is not checked), and a root
   * read-only as a whole with no scratch directory (`findAccessRulesWarnings`). Runs where
   * `maybeWarnWeakenedToggles` does, right after the access rules were checked, on the settings the
   * services were just built with. Never throws.
   */
  protected maybeWarnAccessRulesGaps(): void {
    try {
      const config = platform().config.getConfiguration("pi");
      const warnings = findAccessRulesWarnings(this.accessRules.effectiveRoots(), {
        sandbox: config.get<boolean>("workspaceSandbox.enabled") ?? false,
        shellReview: config.get<boolean>("workspaceSandbox.shellReview") ?? false,
      });
      this.presentAccessRulesWarnings(warnings);
    } catch (e) {
      console.warn(
        `[pi-studio] could not check whether the access rules take effect: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Calls of a session that the worktree binding ran in the bound worktree instead, by session id
   * (the status bar's count). Memory only: a window reload starts again at 0.
   */
  private readonly worktreeRedirects = new Map<string, number>();

  /**
   * The worktree display last sent per session (`tabs.bindings`, `session_bindings`); absent =
   * none. A `session_bindings` message carries all of it, so a session shown only by the tabs is
   * kept in it too ({@link recordWorktreeDisplay}).
   */
  private readonly sentWorktreeDisplays = new Map<string, WorktreeDisplay>();

  /**
   * A binding a human asked for (`/worktree`) while the session was answering, by session id:
   * written by `flushDeferredWorktreeBinding` when the turn ends (D11). A second request before
   * then replaces the first, so the last one is written.
   */
  protected readonly deferredWorktreeBindings = new Map<string, WorktreeBindingData>();

  /**
   * The branch rules' view of a session's entries, kept per SessionManager and rebuilt only when
   * its entry count changes (a session only ever appends).
   */
  private readonly branchIndexCache = new WeakMap<object, { count: number; index: BranchIndex }>();

  /**
   * The user message or custom_message each session's last `navigateTree` moved to, by session id.
   * Memory only: it tells the branch row which sibling the leaf stands in front of.
   */
  private readonly branchTargets = new Map<string, string>();

  /** Settings manager of `servicesConfig`, re-created by a rebuild. */
  protected settingsManager: ReturnType<typeof SettingsManager.create> | undefined;

  /**
   * Session cwd / primary root, snapshotted at bootstrap (replaces the former runtime.cwd).
   * Assign ONLY through `setSessionCwd` — readers outside this panel (the kanban board)
   * mirror this value and are refreshed by the hook that setter fires.
   */
  protected sessionCwd = "";

  /**
   * Fired after `sessionCwd` actually changes value. The kanban board resolves its projects
   * root from this cwd, so without the notification a board left open across a primary-root
   * switch keeps rendering the old tree's cards while its containment boundary already
   * follows the new one — every click on a stale card is then denied with no explanation.
   * Settable by the activator (extension.ts) so this provider does not import the board.
   */
  onSessionCwdChanged: (() => void) | undefined;

  /**
   * Fired when `deliver` drops a `{to:"session"}` fault because no surface displays
   * that session (a face-less background session). This is the delivery primitive's
   * only escalation path for an otherwise-silent drop, kept as a plain callback
   * rather than an import of vscode's notification API — see undelivered-fault-log.ts.
   * Settable by the activator (extension.ts) so this provider does not import that UI,
   * same reason as `onSessionCwdChanged`.
   */
  onUndeliveredFault: ((sessionId: string, error: string) => void) | undefined;

  /** Per-session custom system prompt (key = sessionId, absent = use default). */
  protected readonly sessionSystemPrompts = new Map<string, string>();

  /**
   * Owns all git-checkpoint state (working set, other-repo set held aside on a
   * primary switch, and the per-session tool→checkpoint maps) and behavior.
   * Reaches this provider only through the injected `CheckpointHost`.
   */
  // Assigned by the host's constructor: the manager's host reads host state the base cannot
  // provide yet, so it is not built here.
  protected checkpointManager!: CheckpointManager;

  /**
   * Single authority for parallel sessions and their tabs (session registry, active
   * session id, open-tab list + persistence). Reaches this provider only through the
   * injected `SessionTabRegistryHost`. Supplies HostBridge's activeEntry /
   * sessionRegistry / pushTabs.
   */
  // Assigned by the host's constructor, like checkpointManager: the registry reads its host's
  // workspace state as soon as it is built.
  protected sessionTabRegistry!: SessionTabRegistry;

  /**
   * Single GC aggregation point for per-session provider state, invoked by the
   * registry's teardownTab (10-review M2). Drops the custom system prompt (the
   * `sessionSystemPrompts` Map's ownership stays in the provider, §4.2 #2), forgets a
   * deferred regeneration and the inputs of its status dot (refreshing the dot), and closes
   * that session's editor surface if it has one (§3.5) — otherwise a closed tab would leave a
   * surface pointing at a dead session.
   */
  protected dropSessionState(sessionId: string): void {
    this.sessionSystemPrompts.delete(sessionId);
    this.deferredRegenerations.delete(sessionId);
    this.deferredWorktreeBindings.delete(sessionId);
    this.branchTargets.delete(sessionId);
    this.forgetWorktreeDisplay(sessionId);
    this.projectSelector.forget(sessionId);
    this.composerTransfers.delete(sessionId);
    this.forgetSessionStatus(sessionId);
    this.dropTreeRecordsOfSession(sessionId); // T2/L2: no face re-shows a closed session's tree
    this.closeEditorSurface(sessionId);
    // The pages that showed this session go with its tab (an editor panel closed alone does not).
    for (const id of Array.from(this.browserSurfacesBySession.get(sessionId) ?? [])) {
      this.closeBrowserSurface(id, CLOSE_TAB_CLOSED, "This chat was closed in VS Code.");
    }
  }

  // --------------------------------------------------------------------------
  // Session access
  // --------------------------------------------------------------------------

  /** Get the currently active session from the registry. */
  private get activeSession(): AgentSession | undefined {
    return this.sessionTabRegistry.activeEntry?.session;
  }

  /** Get the currently active session entry from the registry. */
  protected get activeEntry(): SessionEntry | undefined {
    return this.sessionTabRegistry.activeEntry;
  }

  /** Active session's extension UI cache (returns empty default when no session). */
  protected get uiCache(): SessionExtUiCache {
    const entry = this.activeEntry;
    if (entry) return entry.uiCache;
    return createSessionExtUiCache();
  }

  /** Compatibility: return active session (replaces old this.session getter). */
  protected get session(): AgentSession | undefined {
    return this.activeSession;
  }

  // --------------------------------------------------------------------------
  // Public actions (callable from extension commands)
  // --------------------------------------------------------------------------

  /**
   * The session a command acts on. An `origin` names the surface the command came from, and the
   * session that surface shows is the answer. Without one (the command palette) the surface the
   * user used last decides; with none, the active tab's session does. Window-wide operations
   * (`/reload`, `/trust`) do not use this.
   */
  protected resolveCommandSession(
    origin: SurfaceId | undefined = this.activeSurface()?.id,
  ): AgentSession | undefined {
    return (origin === undefined ? undefined : this.originSession(origin)) ?? this.session;
  }

  /**
   * Where a command's reply (a dialog, an info card) is shown: the surface it came from, or every
   * surface displaying `session` when the command has no live surface to answer on.
   */
  protected commandReplyTarget(
    origin: SurfaceId | undefined,
    session: AgentSession | undefined,
  ): PostTarget {
    const surfaceId = origin ?? this.activeSurface()?.id;
    if (surfaceId !== undefined && this.surfaces.has(surfaceId)) {
      return { to: "surface", surfaceId };
    }
    return { to: "session", sessionId: session?.sessionId ?? NO_ACTIVE_SESSION_OWNER };
  }

  // --------------------------------------------------------------------------
  // Tab management
  // --------------------------------------------------------------------------

  // --------------------------------------------------------------------------
  // State push helpers
  // --------------------------------------------------------------------------

  /**
   * The system prompt of `sessionId` (omitted: the active session, as the other push helpers
   * read it), for the face `target` names. Callers name the session the face shows, which need
   * not be the active one. A prompt that is still empty is read again, for the same session, up
   * to 5 times 500 ms apart.
   */
  protected pushSystemPrompt(
    target: PostTarget = { to: "activeSurface" },
    sessionId?: string,
    retries = 0,
  ): void {
    if (
      !(
        platform().config.getConfiguration("pi").get<boolean>("experimental.systemPromptEditor") ??
        false
      )
    ) {
      this.postEvent(target, { kind: "system_prompt", text: "", hidden: true });
      return;
    }
    const { session } = this.resolveDisplayedSessionForPush(sessionId);
    const sid = session?.sessionId;
    const custom = sid ? this.sessionSystemPrompts.get(sid) : undefined;
    const text = custom ?? session?.systemPrompt ?? "";
    if (!text && session && retries < 5) {
      setTimeout(() => this.pushSystemPrompt(target, sessionId, retries + 1), 500);
      return;
    }
    this.postEvent(target, { kind: "system_prompt", text });
  }

  /**
   * §6: resolve which session `pushState`/`pushMessages`/`pushSystemPrompt` should paint.
   * `sessionId` omitted keeps today's behavior (active session/entry).
   * `sessionId` given but absent from the registry (M-4) falls back to the
   * active session/entry and logs once — a silent early return would leave
   * the requesting face blank with no trace.
   */
  protected resolveDisplayedSessionForPush(sessionId?: string): {
    session: AgentSession | undefined;
    entry: SessionEntry | undefined;
  } {
    if (sessionId === undefined) {
      return { session: this.session, entry: this.activeEntry };
    }
    const entry = this.sessionTabRegistry.sessionRegistry.get(sessionId);
    if (entry) return { session: entry.session, entry };
    console.warn(
      `[chat-host] pushState/pushMessages/pushSystemPrompt: no session entry for ${sessionId}, falling back to the active session`,
    );
    return { session: this.session, entry: this.activeEntry };
  }

  /** A setting that applies to every open session changed: refresh what each shown session displays. */
  protected pushStateToLiveSessions(): void {
    for (const sessionId of this.sessionTabRegistry.sessionRegistry.keys()) {
      this.pushState({ to: "sessionIfShown", sessionId }, sessionId);
    }
  }

  protected pushState(target: PostTarget = { to: "activeSurface" }, sessionId?: string): void {
    const { session, entry } = this.resolveDisplayedSessionForPush(sessionId);
    if (!session) return;
    this.sessionTabRegistry.syncTabName(session);
    const model = session.model as any;
    const routed = session.routedModel;
    const usage = session.getContextUsage?.();
    // pi's isStreaming is false until prompt() starts the run (extension commands,
    // input hooks and the model/auth checks come first; the pre-run compaction check
    // and before_agent_start are already inside the run, since _startRun marks it
    // active first); a snapshot taken then would flip the webview back to idle under
    // a send that is still in flight.
    const streaming = session.isStreaming || (entry?.promptsInFlight ?? 0) > 0;
    const snapshot: SessionSnapshot = {
      model: model
        ? { provider: model.provider, id: model.id, reasoning: model.reasoning ?? false }
        : undefined,
      routedModel: routed ? { provider: routed.model.provider, id: routed.model.id } : undefined,
      cacheWarming: getCacheWarmingSnapshot(session),
      cacheHit: getCacheHitSnapshot(session),
      thinkingLevel: session.thinkingLevel,
      availableThinkingLevels: session.getAvailableThinkingLevels(),
      streaming,
      compacting: session.isCompacting,
      // a:52 — carry the in-flight transient ONLY while streaming (M1). The
      // resolved entry (own session when `sessionId` is given, else active)
      // owns the bookkept transient (see createSessionSubscriber).
      ...selectStreamingTransient(
        streaming,
        entry?.streamingMessage,
        entry?.pendingToolCallIds ?? new Set<string>(),
      ),
      sessionId: session.sessionId,
      sessionName: session.sessionName,
      messageCount: session.messages.length,
      context: usage
        ? { tokens: usage.tokens, window: usage.contextWindow, percent: usage.percent }
        : undefined,
      cwd: this.sessionCwd,
      branch: this.uiCache.gitBranch,
      worktree: this.worktreeDisplay(session.sessionId),
      multiRoot: platform().workspace.folders().length >= 2,
      checkpoints: this.checkpointManager.isCheckpointEnabled()
        ? this.checkpointManager
            .getCheckpoints()
            .filter((c) => c.sessionId === session.sessionId)
            .map<CheckpointDTO>((c) => ({
              id: c.id,
              label: c.label,
              origin: c.origin,
              entryId: c.entryId,
              createdAt: c.createdAt,
            }))
        : undefined,
      todolistProgress: buildTodolistProgress(
        getTodolistState(this.todolistSessionOf(session.sessionId)),
      ),
    };
    if (session.pendingMessageCount > 0) {
      snapshot.queue = {
        steering: session.getSteeringMessages().map(queuedMessageLabel),
        followUp: session.getFollowUpMessages().map(queuedMessageLabel),
      };
    }
    this.postEvent(target, {
      kind: "snapshot",
      data: snapshot,
      ...this.markdownOverridesOf(session, [snapshot.streamingMessage], true),
    });
  }

  /** The session's branch rules, rebuilt when its entries grew since they were last built. */
  private branchIndexOf(sm: {
    getEntryCount(): number;
    getEntries(): Parameters<typeof buildBranchIndex>[0];
  }): BranchIndex {
    const count = sm.getEntryCount();
    const cached = this.branchIndexCache.get(sm);
    if (cached?.count === count) return cached.index;
    const index = buildBranchIndex(sm.getEntries());
    this.branchIndexCache.set(sm, { count, index });
    return index;
  }

  /**
   * The timeline's row for a leaf that stands at a branch point: the siblings the next message
   * would join, and, when the last move named one of them, which it is.
   */
  private branchPointItem(
    sm: any,
    sessionId: string,
    index: BranchIndex,
  ): Record<string, unknown> | undefined {
    const leafId: string | null = sm.getLeafId();
    const point = index.branchPoint(leafId);
    if (!point) return undefined;
    const recorded = this.branchTargets.get(sessionId);
    const known =
      recorded !== undefined &&
      index.isUnit(recorded) &&
      index.effectiveParent(recorded) === point.at
        ? index.siblings(recorded)
        : undefined;
    const leaf = leafId === null ? undefined : sm.getEntry(leafId);
    const leafTime = leaf ? new Date(leaf.timestamp).getTime() : Number.NaN;
    const item: Record<string, unknown> = {
      role: "custom",
      customType: "branchPoint",
      display: true,
      content: "",
      total: point.children.length,
      timestamp: Number.isFinite(leafTime) ? leafTime : Date.now(),
    };
    if (known && recorded !== undefined) {
      item.index = known.index;
      if (known.prevId !== undefined) item.prevId = known.prevId;
      if (known.nextId !== undefined) item.nextId = known.nextId;
      const preview = branchPreview(sm.getEntry(recorded));
      if (preview) item.preview = preview;
      if (index.landingTip(recorded) !== recorded) item.currentId = recorded;
    } else {
      item.nextId = point.children[0];
    }
    return item;
  }

  protected pushMessages(
    target: PostTarget = { to: "activeSurface" },
    sessionId?: string,
    options: { omitBranchPoint?: boolean } = {},
  ): void {
    const { session } = this.resolveDisplayedSessionForPush(sessionId);
    if (!session) return;
    const sm = session.sessionManager;
    const branchIndex = this.branchIndexOf(sm);
    const branch = sm.getBranch() as any[];
    const contextEntryIds = new Set(
      sm.buildContextEntries().map((entry: any) => entry.id as string),
    );
    let latestCompactionEntry: any | undefined;
    for (const entry of branch) {
      if (contextEntryIds.has(entry.id) && entry.type === "compaction") {
        latestCompactionEntry = entry;
      }
    }
    // Transcript notices (`notices.*` of pi's settings) are derived from the entries on every
    // push and stored nowhere; the flags are read each time, so a changed setting shows at the
    // next push.
    const noticeFlags = noticeFlagsOf(session);
    const cacheMisses = noticeFlags.cacheMisses
      ? collectCacheMisses(sm.getEntries(), session.modelRuntime)
      : undefined;
    const reasoningDrops = noticeFlags.reasoningDrops
      ? collectReasoningDropTexts(branch)
      : undefined;
    const entryIds: string[] = [];
    const transformUserAttachments = (m: any) => {
      if (!m) return m;
      if (m.role !== "user" || !Array.isArray(m.content)) return m;
      const images = m.content.filter((c: any) => c && c.type === "image");
      if (images.length === 0) return m;
      const attachments = images.map((img: any, i: number) => ({
        id: `img-${m.timestamp ?? 0}-${i}`,
        type: "image" as const,
        fileName: `image-${i + 1}`,
        mimeType: img.mimeType,
        size: 0,
        content: img.data,
        preview: img.data,
      }));
      return { ...m, role: "user-with-attachments", attachments };
    };
    const extractText = (m: any): string =>
      typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content
              .filter((c: any) => c?.type === "text")
              .map((c: any) => c.text)
              .join("\n")
          : "";
    // Skill invocation: persisted content is `<skill name="…">…SKILL.md…</skill>\n\n<args>`.
    // Display the user bubble as the reconstructed `/<name> <args>` command (chip unchanged).
    const transformSkillInvocation = (m: any): any[] => {
      if (!m || m.role !== "user") return [m];
      const text = extractText(m);
      const skillRe = /<skill\s+name="([^"]+)"[^>]*>[\s\S]*?<\/skill>/;
      const match = text.match(skillRe);
      if (!match) return [m];
      const skillName = match[1] ?? "";
      const userText = text.replace(skillRe, "").trim();
      const { content, editText } = skillBubbleText(skillName, userText);
      const result: any[] = [];
      result.push({ ...m, content, editText });
      result.push({
        role: "custom",
        customType: "skill-invocation",
        display: true,
        content: "",
        skillName,
        prompt: userText,
        timestamp: m.timestamp ?? Date.now(),
      });
      return result;
    };
    // Subagent invocation: `/@agent task` / `/subagent …` are rewritten into an English
    // instruction string before send, so the original command is not preserved.
    // reconstructSubagent (invocation-display.ts) recovers it from the exact template
    // (anchored match; genuine prose passes through — review M3).
    const transformSubagentInvocation = (m: any): any[] => {
      if (!m || m.role !== "user") return [m];
      const cmd = reconstructSubagent(extractText(m).trim());
      if (!cmd) return [m];
      return [{ ...m, content: cmd, editText: cmd }];
    };
    // Skill takes precedence; only try subagent when the message is not skill-wrapped.
    const transformInvocation = (m: any): any[] => {
      const skillItems = transformSkillInvocation(m);
      if (skillItems.length === 1 && skillItems[0] === m) return transformSubagentInvocation(m);
      return skillItems;
    };
    // Build the active, compaction-aware timeline while preserving the original
    // branch order for ordinary and custom projections. The summary is the one
    // exception: it is always shown at the top and paired with its in-branch marker.
    const data: any[] = [];
    let canonicalCompactionMarker: any | undefined;
    const compactionTimestamp = latestCompactionEntry
      ? new Date(latestCompactionEntry.timestamp).getTime()
      : undefined;
    if (latestCompactionEntry) {
      data.push({
        role: "compactionSummary",
        compactionEntryId: latestCompactionEntry.id,
        summary: latestCompactionEntry.summary,
        tokensBefore: latestCompactionEntry.tokensBefore,
        timestamp: compactionTimestamp,
      });
    }
    for (const entry of branch) {
      if (!contextEntryIds.has(entry.id)) continue;
      if (entry.type === "message" && entry.message) {
        entryIds.push(entry.id);
        const items = transformInvocation(transformUserAttachments(entry.message));
        for (const it of items) {
          // Embed the source entryId on the real message item(s) so the WebView can map
          // a rendered bubble to its entry by key, not by data↔entryIds index alignment —
          // which breaks when skill-invocation splits one message into two or custom
          // markers interleave (review B2-1). Synthetic custom items carry no entryId.
          if (it && it.role !== "custom") it.entryId = entry.id;
          if (
            it?.entryId === entry.id &&
            (it.role === "user" || it.role === "user-with-attachments")
          ) {
            const siblings = branchIndex.siblings(entry.id);
            if (siblings && siblings.total >= 2) it.siblings = siblings;
          }
          data.push(it);
        }
        const noticeTimestamp = entry.message.timestamp ?? Date.now();
        const reasoningText = reasoningDrops?.get(entry.message);
        if (reasoningText !== undefined) {
          data.push(noticeItem("reasoningDrop", reasoningText, noticeTimestamp));
        }
        const miss = cacheMisses?.get(entry.message);
        const missText =
          miss && entry.message.stopReason !== "aborted" && entry.message.stopReason !== "error"
            ? cacheMissText(miss)
            : undefined;
        if (missText !== undefined) data.push(noticeItem("cacheMiss", missText, noticeTimestamp));
      } else if (entry.id === latestCompactionEntry?.id) {
        canonicalCompactionMarker = {
          role: "custom",
          customType: "compactionMarker",
          compactionEntryId: latestCompactionEntry.id,
          display: true,
          tokensBefore: latestCompactionEntry.tokensBefore,
          timestamp: compactionTimestamp,
        };
        data.push(canonicalCompactionMarker);
        if (noticeFlags.compactionCosts && latestCompactionEntry.usage) {
          data.push(
            noticeItem(
              "compactionCost",
              compactionCostText("compaction", latestCompactionEntry.usage),
              compactionTimestamp ?? Date.now(),
            ),
          );
        }
      } else if (entry.type === "branch_summary") {
        // The summary itself is not a timeline item; only what it billed is.
        if (noticeFlags.compactionCosts && entry.usage) {
          data.push(
            noticeItem(
              "compactionCost",
              compactionCostText("branch_summary", entry.usage),
              new Date(entry.timestamp).getTime(),
            ),
          );
        }
      } else if (entry.type === "usage" && entry.kind === "cache_warm") {
        if (noticeFlags.cacheWarming) appendCacheWarmNotice(data, entry);
      } else if (entry.type === "custom" && entry.customType === BROWSER_ACCESS_FILES_TYPE) {
        // The files a run made or changed (Restricted access): the same item `pushFilesCard` sent.
        const card = filesCardItem(entry);
        if (card) data.push(card);
      } else if (entry.type === "custom" && entry.customType === "checkpoint_restored") {
        const d = (entry.data ?? {}) as Record<string, unknown>;
        data.push({
          role: "custom",
          customType: "checkpoint_restored",
          display: true,
          content: typeof d.body === "string" ? d.body : "",
          diffStat: d.diffStat,
          label: d.label,
          restoredAt: d.restoredAt,
          timestamp: new Date((entry as any).timestamp).getTime(),
        });
      } else if (entry.type === "custom_message" && entry.customType === "skill-fork-result") {
        const det = (entry.details ?? {}) as Record<string, unknown>;
        const forkSkillName = typeof det.skillName === "string" ? det.skillName : "";
        const forkArgs = typeof det.args === "string" ? det.args : "";
        const forkTs = new Date((entry as any).timestamp).getTime();
        // Synthetic user bubble showing the reconstructed `/<name> <args>` command, placed
        // immediately before the fork result chip. Render-only: no entryId / editText, so
        // injectCopyIcons injects no edit/fork affordance (non-editable — review M2).
        data.push({
          role: "user",
          content: forkBubbleText(forkSkillName, forkArgs),
          timestamp: forkTs,
        });
        data.push({
          role: "custom",
          customType: "skill-fork-result",
          display: true,
          content: typeof entry.content === "string" ? entry.content : "",
          skillName: det.skillName ?? "",
          args: det.args ?? "",
          timestamp: forkTs,
        });
      } else if (entry.type === "custom_message" && entry.customType === "subagent-result") {
        // The follow-up a background subagent run delivers (`childRunSender`). Without this branch it
        // reaches the model but is dropped from the chat. The label names the run (mode and agents).
        const det = (entry.details ?? {}) as Record<string, unknown>;
        data.push({
          role: "custom",
          customType: "subagent-result",
          display: entry.display !== false,
          content: typeof entry.content === "string" ? entry.content : "",
          label: typeof det.label === "string" ? det.label : "",
          timestamp: new Date((entry as any).timestamp).getTime(),
        });
      } else if (
        entry.type === "custom_message" &&
        typeof entry.customType === "string" &&
        entry.customType.startsWith("todolist-")
      ) {
        // Forward todolist app-messages (todolist-refine / -execute / -discard)
        // sent by the picker via pi.sendMessage(..., {display:true}). Without
        // this branch they are persisted as custom_message entries but dropped
        // here, so the webview (which already renders them — see the "custom"
        // renderer's todolist-discard branch + display:true fallback) never
        // receives them and no chat bubble appears.
        data.push({
          role: "custom",
          customType: entry.customType,
          display: entry.display !== false,
          content: typeof entry.content === "string" ? entry.content : "",
          timestamp: new Date((entry as any).timestamp).getTime(),
        });
      }
    }

    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      if (
        item !== canonicalCompactionMarker &&
        item?.role === "custom" &&
        item.customType === "compactionMarker"
      ) {
        const inertMarker = { ...item };
        delete inertMarker.compactionEntryId;
        data[i] = inertMarker;
      }
    }

    if (!options.omitBranchPoint) {
      const branchPoint = this.branchPointItem(sm, session.sessionId, branchIndex);
      if (branchPoint) data.push(branchPoint);
    }

    // Send tool_checkpoint_map BEFORE history so the WebView's diff-button
    // rendering pass always observes a fresh map for the toolCallIds it is
    // about to render. Reversing this order causes diff buttons to flicker
    // (rendered without map → re-rendered after map arrives).
    // U-O9: pass the already-resolved session/target instead of letting
    // pushToolCheckpointMap re-derive them from the active session ambient.
    this.checkpointManager.pushToolCheckpointMap(session.sessionId, target);
    const entryTimestamps = new Map<string, string>(
      branch.map((entry: any) => [entry.id as string, entry.timestamp as string]),
    );
    this.postEvent(target, {
      kind: "history",
      data: data as unknown[],
      entryIds,
      ...this.markdownOverridesOf(session, data, false, (message) => {
        const id = message.entryId;
        return typeof id === "string" ? { messageId: id, timestamp: entryTimestamps.get(id) } : {};
      }),
    });
    this.projectSelector.pushUnreadableNotice(target, session.sessionId);
  }

  /**
   * その面が表示しているセッション。sidebar は「今の active session」を表示する面（D-A）。
   * editor 面は自身の `sessionId` フィールドを表示する（U3、§1.2）。
   */
  protected displayedSessionId(surface: CoreSurface): string | undefined {
    return surface.kind === "sidebar" ? this.sessionTabRegistry.activeSessionId : surface.sessionId;
  }

  /**
   * その session を表示している面が 1 つ以上あるか。
   * 第1項は今日の式そのもの（sidebar が active session を表示する面）。
   * 第2項が N 面化による拡張（その session を表示している editor 面がある。U3、§2.1）。
   * 第3項は browser 面: ブラウザだけが表示している session のイベントも、そのページに届く。
   *
   * `isAddressed` の case "session" から verbatim に抽出した唯一の述語で、
   * `isAddressed` と `createSessionSubscriber` の gate の両方がこれを呼ぶ
   * （等価な式を 2 本持つと drift するため。U-O5）。
   * timeline イベント専用。拡張 UI の gate ではない（session-state は
   * `deliver({to:"sessionIfShown"})`、active-only は `overlaySurfaceFor`）。
   */
  protected hasSurfaceForSession(sessionId: string): boolean {
    return (
      sessionId === this.sessionTabRegistry.activeSessionId ||
      this.editorSurfaceBySession.has(sessionId) ||
      this.browserSurfacesBySession.has(sessionId)
    );
  }

  /**
   * この宛先が「今この面」を指しているか。配送可否ではなく addressing のみを判定する。
   * 面の生死は判定に含めない（含めると warn 発生条件が変わる）。
   */
  protected isAddressed(target: PostTarget): boolean {
    switch (target.to) {
      case "session":
        return this.hasSurfaceForSession(target.sessionId);
      // "session" と異なり、その session を表示する面が今日は 1 つも
      // 無くても正常（R-8）。activeSurface / allSurfaces と同じ扱いにする。
      case "sessionIfShown":
        return true;
      case "surface":
        return this.surfaces.has(target.surfaceId);
      case "activeSurface":
        return true;
      case "allSurfaces":
        return true;
    }
  }

  /** 宛先が指す生存面。空配列は「届け先なし」＝今日の面なし短絡と同じ意味で、warn しない。 */
  protected resolveTargets(target: PostTarget): CoreSurface[] {
    switch (target.to) {
      case "surface": {
        const s = this.surfaces.get(target.surfaceId);
        return s ? [s] : [];
      }
      // "sessionIfShown" は "session" と filter 式を共有する fall-through。
      // 複製すると等価式が drift する（別サイトの hasSurfaceForSession と同じ理由）。
      case "session":
      case "sessionIfShown":
        return [...this.surfaces.values()].filter(
          (s) => this.displayedSessionId(s) === target.sessionId,
        );
      case "activeSurface": {
        const s = this.activeSurface();
        return s ? [s] : [];
      }
      case "allSurfaces":
        return [...this.surfaces.values()];
    }
  }

  /** 生の配送。キャッシュしない。postToHost を呼ぶ唯一の経路（check-addressing A2）。 */
  protected deliver(target: PostTarget, event: ViewBoundMsg): void {
    if (!this.isAddressed(target)) {
      console.warn(`[deliver] not addressed: ${target.to} ${event.kind}`);
      if (target.to === "session" && event.kind === "fault") {
        this.onUndeliveredFault?.(target.sessionId, event.error);
      }
      return;
    }
    for (const surface of this.resolveTargets(target)) {
      const sessionId = this.displayedSessionId(surface);
      let binding = this.composerBindings.get(surface.id);
      if (sessionId && binding?.sessionId !== sessionId) {
        const previous = binding;
        binding = { sessionId, revision: ++this.composerRevision };
        this.composerBindings.set(surface.id, binding);
        if (previous) {
          // The face shows another session now: an overlay of either session may have become
          // held or visible, so both are looked at again once this pass is over.
          this.queueOverlayReview(previous.sessionId, sessionId);
          this.postToHost(surface, {
            kind: "composer_transition",
            fromSessionId: previous.sessionId,
            toSessionId: sessionId,
            bindingRevision: binding.revision,
            // Only the face's move off the session the draft comes from is the regeneration; a later
            // switch into the new id from another session is an owner change.
            reason:
              this.composerTransfers.get(sessionId)?.from === previous.sessionId
                ? "regenerate"
                : "owner-change",
          });
        }
      }
      if (event.kind === "snapshot" && binding && sessionId) {
        if (event.data.sessionId !== sessionId) continue;
        const transfer = this.composerTransfers.get(sessionId);
        this.postToHost(surface, {
          ...event,
          data: {
            ...event.data,
            composer: {
              bindingRevision: binding.revision,
              project: this.projectSelector.resolutionFor(sessionId),
              ...(transfer
                ? { transferFrom: transfer.from, transferRevision: transfer.revision }
                : {}),
            },
          },
        });
      } else if (event.kind === "tabs") {
        this.postToHost(surface, {
          ...event,
          composerTransfers: [...this.composerTransfers].map(([toSessionId, transfer]) => ({
            fromSessionId: transfer.from,
            toSessionId,
            revision: transfer.revision,
          })),
        });
      } else {
        this.postToHost(surface, event);
      }
    }
  }

  /**
   * 「ユーザが今見ている面」。優先順（S-1、U-S1 で改訂、P3 で再改訂）:
   *  1. lastActiveSurfaceId（生存していれば）
   *  2. panelActive === true の editor 面（複数該当時は下記 tiebreak）
   *  3. active session を表示している editor 面
   *  4. sidebar 面
   *  5. undefined（面ゼロ）
   *
   * P3 で 1 と 2 の順位を入れ替えた理由: VS Code は sidebar（WebviewView）へ focus が
   * 移っても editor panel 側の `panelActive` を false にしない（実機観測）。したがって
   * `panelActive` を最優先にすると sidebar は編集領域の面に対して永久に勝てない。
   * `lastActiveSurfaceId` は今や `surface_focus`（面が自分の focus を申告する webview
   * 側イベント）だけが書く値になった（handleCommand の全 inbound 記帳は廃止 — あらゆる
   * webview イベントが hint になっていたため、`ext_viewport_width` のような無関係な
   * housekeeping メッセージでも誤って上書きされていた）。よって sidebar 面が実際に
   * focus を取った直後は sidebar が最優先で勝つ。
   *
   * tiebreak（2 段目に複数の面が該当した場合）: (a) lastActiveSurfaceId がその集合に属して
   * いればその面、(b) 属していなければ surfaces（Map）の反復順＝挿入順で最初の 1 つ。
   * 1 段目で lastActiveSurfaceId が生存していれば必ずそこで return するため、この (a) は
   * 「lastActiveSurfaceId が生存していない（未設定 or 破棄済み）」場合にしか実質到達しない —
   * 意図的にそのまま残してある（P3 は解決順の入替えのみが目的で、この tiebreak 自体の
   * 設計は変えない）。
   *
   * id を持たない宛先をどの面へ解決するかだけを決める（§2.4）。可視性による配送ゲートでは
   * ない — 触ると壊れるもの #3（`panelActive` は `isAddressed` / `resolveTargets` /
   * `deliver` の条件に入れない）と同じ理由で、ここも配送可否には関与しない。区別の判定基準は
   * P3 設計 §0.2 の 3 点（isAddressed 本体 / resolveTargets の各 case / deliver 本体のいずれ
   * にも panelActive を現す式を書かない）を参照。
   */
  protected activeSurface(): CoreSurface | undefined {
    if (this.lastActiveSurfaceId) {
      const s = this.surfaces.get(this.lastActiveSurfaceId);
      if (s) return s;
    }
    const focused: CoreSurface[] = [];
    for (const s of this.surfaces.values()) {
      if (s.kind === "editor" && s.panelActive) focused.push(s);
    }
    if (focused.length === 1) {
      return focused[0];
    }
    if (focused.length > 1) {
      if (this.lastActiveSurfaceId) {
        const tied = focused.find((s) => s.id === this.lastActiveSurfaceId);
        if (tied) return tied;
      }
      return focused[0];
    }
    const activeSessionId = this.sessionTabRegistry.activeSessionId;
    for (const s of this.surfaces.values()) {
      if (s.kind === "editor" && this.displayedSessionId(s) === activeSessionId) return s;
    }
    if (this.sidebarSurfaceId) {
      const s = this.surfaces.get(this.sidebarSurfaceId);
      if (s) return s;
    }
    return undefined;
  }

  /** 配送 + ext-UI キャッシュ。キャッシュ不要なら deliver を直接使う。 */
  protected postEvent(target: PostTarget, event: ViewBoundMsg): void {
    this.cacheExtensionUiState(event);
    this.deliver(target, event);
  }

  /**
   * 発信元 surface が表示しているセッションのエントリ（§2.6）。
   * 未知 origin（コマンドパレット由来の "" 補完、破棄直後の面）は今日と同じ active へ落とす。
   */
  protected originEntry(origin: SurfaceId): SessionEntry | undefined {
    const context = currentOrigin();
    if (context?.composer && context.surfaceId === origin) {
      return context.sessionId
        ? this.sessionTabRegistry.sessionRegistry.get(context.sessionId)
        : undefined;
    }
    const surface = this.surfaces.get(origin);
    const sessionId = surface ? this.displayedSessionId(surface) : undefined;
    return sessionId
      ? this.sessionTabRegistry.sessionRegistry.get(sessionId)
      : this.sessionTabRegistry.activeEntry;
  }

  /**
   * The session whose open overlay `overlayId` is pinned to the surface `origin` (the surface the
   * overlay was drawn on). Not the session `origin` shows now: the surface may have moved to another
   * session while the overlay is held, and the overlay's owner still answers it. Undefined when no
   * session has such an overlay on `origin`, so an operation that does not come from the overlay's
   * own surface does nothing.
   */
  protected overlayEntry(origin: SurfaceId, overlayId: string): SessionEntry | undefined {
    for (const entry of this.sessionTabRegistry.sessionRegistry.values()) {
      if (entry.uiContext?.ownsOverlayOn?.(overlayId, origin)) return entry;
    }
    return undefined;
  }

  /** 発信元 surface が表示しているセッション。 */
  protected originSession(origin: SurfaceId): AgentSession | undefined {
    return this.originEntry(origin)?.session;
  }

  protected entryOfSession(session: AgentSession): SessionEntry | undefined {
    return this.sessionTabRegistry.sessionRegistry.get(session.sessionId);
  }

  /**
   * Whether `session` is busy for a guard that must not tear it down or fork it:
   * pi's isStreaming, or a host-side prompt() that has not settled (see
   * promptTracked), which covers the pre-processing window where isStreaming is
   * still false. A session with no registry entry carries no count.
   */
  protected isSessionBusy(session: AgentSession | undefined): boolean {
    return (
      !!session && (session.isStreaming || (this.entryOfSession(session)?.promptsInFlight ?? 0) > 0)
    );
  }

  /**
   * The final snapshot of promptTracked. Skipped when the entry has left the
   * registry (pushState would fall back to the active session). Failures are
   * logged, not thrown: this runs in a `finally`, where a throw would replace
   * the prompt's own outcome.
   */
  protected pushSettledState(session: AgentSession, entry: SessionEntry): void {
    if (this.entryOfSession(session) !== entry) return;
    try {
      this.pushState({ to: "sessionIfShown", sessionId: session.sessionId }, session.sessionId);
    } catch (e) {
      console.warn("[chat-host] final pushState after prompt() failed:", e);
    }
  }

  /** Track ext_* messages so they can be replayed when the WebView (re)initialises. */
  private cacheExtensionUiState(event: ViewBoundMsg): void {
    cacheExtensionUiStateInto(event, this.uiCache);
  }

  protected pushUiConfig(target: PostTarget = { to: "activeSurface" }): void {
    const enableRoleMode =
      platform().config.getConfiguration("pi").get<boolean>("roleMode.enabled") ?? false;
    const enableTaskflow =
      platform().config.getConfiguration("pi").get<boolean>("taskflow.enabled") ?? false;
    const hideThinkingBlock =
      platform().config.getConfiguration("pi").get<boolean>("hideThinkingBlock") ?? false;
    // Transcript mermaid: pi's markdown.mermaid (mode) and VS Code's built-in
    // markdown-mermaid languages / maxTextSize. Unset values are left out and the
    // face uses its defaults (mermaid-transform.ts), which match both sources'.
    const mermaidConfig = platform().config.getConfiguration("markdown-mermaid");
    const mermaidMode = this.settingsManager?.getMermaidRenderingMode?.();
    const mermaidLanguages = mermaidConfig.get<unknown>("languages");
    const mermaidMaxTextSize = mermaidConfig.get<unknown>("maxTextSize");
    const mermaid = {
      ...(mermaidMode !== undefined ? { mode: mermaidMode } : {}),
      ...(mermaidLanguages !== undefined ? { languages: mermaidLanguages } : {}),
      ...(mermaidMaxTextSize !== undefined ? { maxTextSize: mermaidMaxTextSize } : {}),
    };
    // pi's markdown.showLinkUrls: the face shows link targets after Markdown links. Left out when
    // the settings cannot say; the face then keeps them hidden.
    const showLinkUrls = this.settingsManager?.getShowLinkUrls?.();

    let modes: { value: string; label: string }[] = [];
    if (enableRoleMode && this.extensionPath) {
      const roleModeDefaultsPath = nodePath.join(
        this.extensionPath,
        "dist",
        "role-mode",
        "default-modes.yaml",
      );
      const config = loadRoleModeConfig(this.getCwd(), {
        defaultsPath: roleModeDefaultsPath,
      });
      if (config) {
        modes = listAllModeEntries(config);
      }
    }

    this.postByFaceKind(target, (browser) => ({
      kind: "ui_config",
      enableRoleMode,
      enableTaskflow,
      hideThinkingBlock,
      mermaid,
      ...(showLinkUrls !== undefined ? { showLinkUrls } : {}),
      modes,
      // A page in a browser has no use for the button that opens one.
      browserChatAvailable: !browser && this.browserChatAvailable(),
      // Copying the list URL writes the PC's clipboard, not the page's.
      browserListUrlAvailable: !browser && this.browserListUrlAvailable(),
      browserCloseTabAvailable: browser && this.browserCloseTabAvailable(),
      // A page closes its session through browserCloseTabAvailable's button instead.
      closeSessionAvailable: !browser && this.closeSessionAvailable(),
    }));
  }

  /** Whether the VS Code faces offer "Open in Browser" now. Only the extension can say yes. */
  protected browserChatAvailable(): boolean {
    return false;
  }

  /** Whether the VS Code faces offer the button that copies the list URL. Only the extension can say yes. */
  protected browserListUrlAvailable(): boolean {
    return false;
  }

  /** Whether a browser page may close its VS Code tab. Only the extension can say yes. */
  protected browserCloseTabAvailable(): boolean {
    return false;
  }

  /** Whether an editor face may close the session it shows. Only the extension can say yes. */
  protected closeSessionAvailable(): boolean {
    return false;
  }

  /**
   * Open `sessionId` in an editor tab of its own, or bring forward the one it has. Only the
   * extension has editor tabs; elsewhere this does nothing.
   */
  protected openSessionInEditorTab(_sessionId: string): void {}

  /**
   * Post a message whose content depends on whether the face is a browser page. A target with no
   * browser page behind it is posted as it is; otherwise each face gets a message of its own.
   */
  protected postByFaceKind(target: PostTarget, build: (browser: boolean) => ViewBoundMsg): void {
    const faces = this.resolveTargets(target);
    if (!this.isAddressed(target) || !faces.some((s) => s.kind === "browser")) {
      this.postEvent(target, build(false));
      return;
    }
    for (const face of faces) {
      this.postEvent({ to: "surface", surfaceId: face.id }, build(face.kind === "browser"));
    }
  }

  getCwd(): string {
    return resolveWorkspaceCwd(this.sessionCwd);
  }

  private createHostSettings(cwd: string, projectTrusted: boolean): SettingsManager {
    return this.sharedHost
      ? this.sharedHost.createSettings(cwd, getAgentDir(), projectTrusted)
      : SettingsManager.create(cwd, getAgentDir(), { projectTrusted });
  }

  protected async listHostSessions(cwd: string): Promise<SessionInfo[]> {
    const shared = this.sharedHost;
    if (!shared) return listSessionsUnion(cwd, this.getConfiguredSessionDir());
    return (await SessionManager.list(cwd, shared.sessionsDir)).filter((item) =>
      shared.ownsSessionPath(item.path),
    );
  }

  private openHostSession(file: string, cwd: string): SessionManager {
    if (this.sharedHost && !this.sharedHost.ownsSessionPath(file)) {
      throw new Error("Session is not in the shared host's session store.");
    }
    return SessionManager.open(file, this.sharedHost?.sessionsDir, cwd);
  }

  /** Additional session directory of a normal host; shared hosts only use their own store. */
  getConfiguredSessionDir(): string | undefined {
    if (this.sharedHost) return undefined;
    return resolveConfiguredSessionDir(this.settingsManager, this.getCwd());
  }

  /**
   * The single write path for `sessionCwd`. Fires `onSessionCwdChanged` only on a real
   * change, so bootstrap re-picking the same primary root does not churn the listeners.
   */
  protected setSessionCwd(next: string): void {
    if (this.sessionCwd === next) return;
    this.sessionCwd = next;
    this.onSessionCwdChanged?.();
  }

  // --------------------------------------------------------------------------
  // Extension shortcuts (pi.registerShortcut) as a pick list, and /hotkeys
  // --------------------------------------------------------------------------

  /** The extension runner of the session the active surface shows (the active session without one). */
  protected extensionRunnerOfActiveSurface() {
    const surface = this.activeSurface();
    const session = (surface ? this.originSession(surface.id) : undefined) ?? this.session;
    return session?.extensionRunner;
  }

  /**
   * 面ごとの overlay 開閉状態（U-C、§4.2）。`CoreSurface` には足さない（不変条件 3 —
   * 面レコードに `visible` / `retain` 相当を足さない、という禁止の対象は overlay も同じ）。
   * `overlay_focus` ルートが `cmd.origin` をキーに書く。値は面が overlay を開いていれば
   * `true`、閉じていれば `false`。面 dispose 時に {@link detachSurface} が除去する。
   */
  protected readonly overlayActiveBySurface = new Map<SurfaceId, boolean>();

  /**
   * What the host remembers about one session's tree open on one face (M3, T2): the summary
   * state to hand back when the face shows that session again (specs/tree-overlay-session-scoped.md T5).
   * The tree itself is not kept: a re-show rebuilds it from the live session.
   */
  protected treeRecords = new Map<SurfaceId, Map<string, TreeRecord>>();

  /** Monotonic source of `treeInstanceId`s: minted once per record, never reused. */
  private treeInstanceSeq = 0;

  /** The one admitted tree operation per (face, session) — the ID-matched counterpart of
   *  `treeRecords` (kept separately so a `tree_closed` can drop the record while a plain move's
   *  result is still owed, and so a replay or a conflicting start is refused instead of clobbering
   *  the first waiter). A terminal publishes (and clears its entry) only while it still matches. */
  protected readonly treeOps = new Map<
    string,
    {
      treeInstanceId: number;
      operationId: number;
      kind: "branch" | "navigate-summary" | "navigate-plain";
    }
  >();

  protected treeOpKey(surfaceId: SurfaceId, sessionId: string): string {
    return `${surfaceId}\u0000${sessionId}`;
  }

  /**
   * Admit a tagged tree operation on (face, session). One pending operation per instance: a
   * replay (same operationId) and a second visible-wait start (S or Shift+Enter over S or
   * Shift+Enter) are refused; a plain move fills the bounded slot, replacing even a waiting
   * summary (the webview aborts that wait before it moves, and the replaced run's terminal no
   * longer matches, so it publishes nothing).
   */
  protected admitTreeOp(
    surfaceId: SurfaceId,
    sessionId: string,
    treeInstanceId: number,
    operationId: number,
    kind: "branch" | "navigate-summary" | "navigate-plain",
  ): boolean {
    const key = this.treeOpKey(surfaceId, sessionId);
    const current = this.treeOps.get(key);
    if (current) {
      if (current.operationId === operationId) return false;
      if (kind !== "navigate-plain" && current.kind !== "navigate-plain") return false;
    }
    this.treeOps.set(key, { treeInstanceId, operationId, kind });
    return true;
  }

  /** Whether the admitted operation of (face, session) is still `operationId` on `treeInstanceId`. */
  protected treeOpMatches(
    surfaceId: SurfaceId,
    sessionId: string,
    treeInstanceId: number,
    operationId: number,
  ): boolean {
    const current = this.treeOps.get(this.treeOpKey(surfaceId, sessionId));
    return (
      current !== undefined &&
      current.operationId === operationId &&
      current.treeInstanceId === treeInstanceId
    );
  }

  /** Clear the admitted operation of (face, session) only while it is still `operationId`. */
  protected clearTreeOp(surfaceId: SurfaceId, sessionId: string, operationId: number): void {
    const key = this.treeOpKey(surfaceId, sessionId);
    const current = this.treeOps.get(key);
    if (current && current.operationId === operationId) this.treeOps.delete(key);
  }

  /**
   * Pending WebView confirm/input/select dialogs, bucketed by owner (U-A1, §7.2 U-A1 /
   * §1.2). Read/write helpers live next to {@link drainPendingDialogs}.
   */
  protected readonly dialogsByOwner = new Map<string, OwnerDialogState>();

  /** The record of (face, session): `surfaceId` holds the tree of `sessionId` open. */
  protected treeRecordFor(surfaceId: SurfaceId, sessionId: string): TreeRecord | undefined {
    return this.treeRecords.get(surfaceId)?.get(sessionId);
  }

  /** Create the record of (face, session) if absent, keeping other sessions' records (M3). A new
   *  record mints a fresh `treeInstanceId`; an existing one keeps its instance, so a re-open and
   *  every re-show/refresh of the same record name the same tree. */
  protected ensureTreeRecord(surfaceId: SurfaceId, sessionId: string): TreeRecord {
    let bySession = this.treeRecords.get(surfaceId);
    if (!bySession) {
      bySession = new Map();
      this.treeRecords.set(surfaceId, bySession);
    }
    let record = bySession.get(sessionId);
    if (!record) {
      record = { treeInstanceId: ++this.treeInstanceSeq };
      bySession.set(sessionId, record);
    }
    return record;
  }

  /** Drop every record of one face — it went away or re-initialised (T2, T3b) — with its
   *  admitted operations: a re-init discards the pending plain results before anything awaits. */
  protected dropTreeRecordsOfSurface(surfaceId: SurfaceId): void {
    this.treeRecords.delete(surfaceId);
    const prefix = surfaceId + "\u0000";
    for (const key of [...this.treeOps.keys()])
      if (key.startsWith(prefix)) this.treeOps.delete(key);
  }

  /** Drop one session's records on every face: the session closed or was recreated (L2). */
  protected dropTreeRecordsOfSession(sessionId: string): void {
    for (const [surfaceId, bySession] of this.treeRecords) {
      if (bySession.delete(sessionId) && bySession.size === 0) this.treeRecords.delete(surfaceId);
    }
    for (const key of [...this.treeOps.keys()]) {
      if (key.slice(key.indexOf("\u0000") + 1) === sessionId) this.treeOps.delete(key);
    }
  }

  /**
   * Whether the face `origin` shows `sessionId` right now. An unknown origin (command palette,
   * a face already gone) keeps today's resolution — {@link originEntry} falls back to the active
   * session there, so such an origin counts as "shows" and nothing is held (survey B5).
   */
  protected faceShows(origin: SurfaceId, sessionId: string): boolean {
    const surface = this.surfaces.get(origin);
    if (!surface) return true;
    return this.displayedSessionId(surface) === sessionId;
  }

  /**
   * The generation of face `surfaceId`'s current webview lifetime: every `init` (a webview
   * reload or a live composer resync, which the host cannot tell apart) starts a new one. Work
   * that captured an older generation must re-validate before it posts to the face: the face
   * it asked has reset, and what the reset closed is gone (its tree, T3b). The counter is
   * global, so a face that leaves and a later face under the same id never share a generation.
   */
  protected surfaceResetGeneration(surfaceId: SurfaceId): number {
    return this.surfaceResetGenerations.get(surfaceId) ?? 0;
  }

  /**
   * The tagged-operation ids a tree command carries, if it names any: `undefined` for the legacy
   * forms (no instance, no operation — today's resolution), the full or partial tuple otherwise.
   * A partial tuple is refused downstream as malformed, never resolved as a legacy call.
   */
  private treeOpIdsOf(cmd: {
    sessionId?: string;
    treeInstanceId?: number;
    operationId?: number;
  }): { owner?: string; treeInstanceId?: number; operationId?: number } | undefined {
    if (cmd.treeInstanceId === undefined && cmd.operationId === undefined) return undefined;
    return {
      owner: cmd.sessionId,
      treeInstanceId: cmd.treeInstanceId,
      operationId: cmd.operationId,
    };
  }

  /**
   * T4 (specs/tree-overlay-session-scoped.md): a tree command that names its owner session is
   * refused when the face no longer shows that session — it belongs to a held tree, and acting
   * on the session the face shows now would hit the wrong session. Returns whether it was
   * refused. `failWith` names the reply a waiter needs: the failure result of a summarizing
   * move. Everything else (including `tree_abort_summary`) answers nothing.
   */
  protected refuseForeignTreeCommand(
    cmd: { origin: SurfaceId; sessionId?: string },
    failWith?: "tree_navigate_result" | "tree_summary_failed",
  ): boolean {
    if (cmd.sessionId === undefined || this.faceShows(cmd.origin, cmd.sessionId)) return false;
    if (failWith === "tree_navigate_result") {
      this.postEvent({ to: "surface", surfaceId: cmd.origin }, {
        kind: "tree_navigate_result",
        success: false,
        error: "the tree's session is no longer shown",
        sessionId: cmd.sessionId,
      } as any);
    } else if (failWith === "tree_summary_failed") {
      // The tree shows "..." for this summary; end it so it does not wait forever.
      this.postEvent({ to: "surface", surfaceId: cmd.origin }, {
        kind: "tree_summary_failed",
        sessionId: cmd.sessionId,
      } as any);
    }
    return true;
  }

  /** Monotonic counter for minting unique dialog ids (select-picker supersede). */
  private dialogSeq = 0;

  /**
   * Relay a keyboard action to the WebView overlay (U-C, §4.2 item 3). Routed to the
   * face whose own overlay is open, not `activeSurface()` — a keybinding fires with no
   * surface of its own, and the former `{to:"activeSurface"}` resolution let one face's
   * overlay steal another face's key, or swallow it while holding no overlay at all
   * (survey §4, both directions). Tiebreak among faces that both have overlay open uses
   * `lastActiveSurfaceId` only, never `panelActive` (M-10; see {@link resolveOverlaySurface}).
   */
  sendOverlayKey(key: string): void {
    const surfaceId = this.resolveOverlaySurface();
    if (!surfaceId) return;
    this.postEvent({ to: "surface", surfaceId }, { kind: "relay_key", key } as any);
  }

  /**
   * §4.2 item 3 tiebreak (M-10, rev 3 rationale): (a) `lastActiveSurfaceId` if it names a
   * surface that currently has overlay open, (b) otherwise the first overlay-holding
   * surface in `surfaces`'s (Map) iteration order. Deliberately does not call
   * `activeSurface()` and does not read `panelActive` — this stays independent of
   * U-S1's resolution order (§4.2 rev 3: "U-S1 → U-C の順序制約は足さない").
   */
  private resolveOverlaySurface(): SurfaceId | undefined {
    // A key relayed from VS Code never goes to a browser page: the page has its own keyboard.
    const local = (id: SurfaceId): boolean => this.surfaces.get(id)?.kind !== "browser";
    if (
      this.lastActiveSurfaceId &&
      this.overlayActiveBySurface.get(this.lastActiveSurfaceId) &&
      local(this.lastActiveSurfaceId)
    ) {
      return this.lastActiveSurfaceId;
    }
    for (const id of this.surfaces.keys()) {
      if (this.overlayActiveBySurface.get(id) && local(id)) return id;
    }
    return undefined;
  }

  /** Get (creating if absent) the dialog bucket for `owner` (U-A1, §1.2/§2.3). */
  protected ownerDialogState(owner: string): OwnerDialogState {
    let state = this.dialogsByOwner.get(owner);
    if (!state) {
      state = {
        confirms: new Map(),
        inputs: new Map(),
        selects: new Map(),
        askUsers: new Map(),
        pickerData: new Map(),
        pickerEvents: new Map(),
        resumeSessionIds: new Map(),
      };
      this.dialogsByOwner.set(owner, state);
    }
    return state;
  }

  /**
   * Find the resolver awaiting `id` in `pick(bucket)` and remove it — but only if
   * `origin` is a live surface currently displaying the session that owns the bucket
   * the id was found in (U-A2, §2.2). A live but wrong-session origin gets `undefined`
   * back and the entry is left untouched (still answerable by the right surface later);
   * an origin that is not in `this.surfaces` is rejected outright rather than falling
   * back to the active session the way `originEntry`'s own fallback does (M-7) — a
   * dialog *response* always arrives from a real surface, so there is no legitimate
   * unknown-origin case here, and honoring the fallback would make owner checking
   * fail-open for anything addressed to the active session. Ids are minted uniquely
   * across owners (Date.now()+random, or `${pickerId}-${++this.dialogSeq}` with
   * dialogSeq staying provider-global, §1.1/§2.4), so the scan below still locates at
   * most one entry regardless of which owner it belongs to.
   *
   * `NO_ACTIVE_SESSION_OWNER` ("") is both the bucket owner *and* the responder's
   * resolved owner when no session is active, so the two sides compare equal in that
   * state (§2.3's ownerless rule, applied symmetrically — see 03-execute.md for why).
   */
  protected takePendingResolver<T>(
    pick: (state: OwnerDialogState) => Map<string, PendingDialog<T>>,
    id: string,
    origin: SurfaceId,
  ): ((v: T | null) => void) | undefined {
    if (!this.surfaces.has(origin) || !this.dialogAnswerAllowed(origin)) return undefined;
    const respondingOwner = this.originEntry(origin)?.sessionId ?? NO_ACTIVE_SESSION_OWNER;
    for (const [owner, state] of this.dialogsByOwner) {
      const bucket = pick(state);
      const pending = bucket.get(id);
      if (!pending) continue;
      if (owner !== respondingOwner) return undefined;
      bucket.delete(id);
      return pending.resolve;
    }
    return undefined;
  }

  /**
   * Resolve every pending WebView dialog as cancelled (null) and clear every owner's
   * bucket. Called when the view is disposed or re-initialised (reload) so an awaiting
   * caller — e.g. a permission-gate `ctx.ui.confirm` mid tool-call — never hangs. Gate
   * confirms treat null as block (fail-closed), so the tool fails closed and the turn
   * continues instead of freezing the agent. (review H9)
   *
   * Still drains every owner, not just one — invariant 5's teardown predicate ("no
   * surface left to answer any owner's dialog") is a single provider-wide predicate
   * that owner-bucketing does not split (§2.5, §0.2 invariant 5). For the narrower
   * per-surface drain (a reloading surface's own stale dialogs only), see
   * {@link drainPendingDialogsForOwner}, which `handleInit` uses instead (U-A2).
   */
  protected drainPendingDialogs(): void {
    for (const state of this.dialogsByOwner.values()) {
      for (const pending of state.confirms.values()) pending.resolve(null);
      state.confirms.clear();
      for (const pending of state.inputs.values()) pending.resolve(null);
      state.inputs.clear();
      for (const pending of state.selects.values()) pending.resolve(null);
      state.selects.clear();
      for (const pending of state.askUsers.values()) pending.resolve(null);
      state.askUsers.clear();
      // The picker the previous view showed is gone with it; `pickerData` stays, as before.
      state.pickerEvents.clear();
    }
  }

  /**
   * Resolve every dialog owned by `owner` as cancelled (null) and clear only that
   * owner's bucket — the per-surface counterpart to {@link drainPendingDialogs}'s
   * provider-wide sweep (U-A2, §2.5). `handleInit`'s H9 reload guard uses this so a
   * re-initialising surface's own stale dialogs are answered without cancelling a
   * different surface's dialogs for an unrelated session. This does NOT split
   * invariant 5's teardown predicate — that predicate lives solely in
   * `afterSurfaceRemoved`'s call to `drainPendingDialogs()`, which is unchanged.
   */
  protected drainPendingDialogsForOwner(owner: string): void {
    const state = this.dialogsByOwner.get(owner);
    if (!state) return;
    for (const pending of state.confirms.values()) pending.resolve(null);
    state.confirms.clear();
    for (const pending of state.inputs.values()) pending.resolve(null);
    state.inputs.clear();
    for (const pending of state.selects.values()) pending.resolve(null);
    state.selects.clear();
    for (const pending of state.askUsers.values()) pending.resolve(null);
    state.askUsers.clear();
    // The picker the previous view showed is gone with it; `pickerData` stays, as before.
    state.pickerEvents.clear();
  }

  /**
   * Before showing a new dialog of one class (confirm / input / select) for `owner`,
   * resolve and drop any of that class still awaiting *for that same owner*, so a
   * superseded overlay's host resolver never dangles. null = cancelled — the same
   * fail-closed contract as drainPendingDialogs (a superseded gate confirm reads as
   * block). Under supersede each owner's map holds at most one entry, so this cancels
   * exactly that owner's prior dialog. (review B-4)
   *
   * U-A2: scoped to `owner`'s bucket only — a different session opening its own
   * confirm/input/select no longer supersedes this one (§2.4). U-A1 superseded across
   * every owner's bucket; that was the pre-owner-bucketing behavior carried forward
   * unchanged, not a decision this unit repeats.
   */
  private supersedePending<T>(
    owner: string,
    pick: (state: OwnerDialogState) => Map<string, PendingDialog<T>>,
  ): void {
    const state = this.dialogsByOwner.get(owner);
    if (!state) return;
    const bucket = pick(state);
    for (const pending of bucket.values()) pending.resolve(null);
    bucket.clear();
  }

  /**
   * Settle one dialog when `signal` aborts: close it in the WebView **by id** and
   * resolve its pending promise as cancelled.
   *
   * The minted id never leaves the host, so this is the only layer that can scope
   * a dismissal. A caller that instead broadcast an unaddressed `dismiss_dialog`
   * would close whichever dialog happened to be open — which is how an aborted
   * login used to silently close the next login's key prompt.
   *
   * U-A2: addressed to `owner`'s session (every surface displaying it) rather than
   * `{to:"activeSurface"}`, matching the dialog's own postEvent target (§3.2 #2).
   */
  private bindDialogAbort<T>(
    pending: Map<string, PendingDialog<T>>,
    dialogId: string,
    signal: AbortSignal | undefined,
    owner: string,
  ): void {
    if (!signal) return;
    const settle = () => {
      const entry = pending.get(dialogId);
      if (!entry) return; // already answered
      pending.delete(dialogId);
      // sessionIfShown: a parked dialog (see dialogPlacement) has no face showing its owner.
      this.postEvent({ to: "sessionIfShown", sessionId: owner }, {
        kind: "dismiss_dialog",
        dialogId,
      } as any);
      entry.resolve(null);
    };
    if (signal.aborted) {
      settle();
      return;
    }
    signal.addEventListener("abort", settle, { once: true });
  }

  /**
   * Close dialog `dialogId` on every face of the session whose face answered it. A dialog is shown
   * on all the faces of its owner session and the first answer is the one taken, so the others
   * would keep showing a question that has no resolver left. Scoped by id, like an aborted dialog.
   */
  private dismissAnsweredDialog(dialogId: string, answeredFrom: SurfaceId): void {
    const owner = this.originEntry(answeredFrom)?.sessionId ?? NO_ACTIVE_SESSION_OWNER;
    this.postEvent({ to: "session", sessionId: owner }, { kind: "dismiss_dialog", dialogId });
  }

  /**
   * Where a dialog (confirm/input/editor/select) of an explicit `owner` goes. The owner stays the
   * session that asked whatever the answer; the dialog is never moved to another session's face.
   *
   * - `shown`: a face shows `owner`; the dialog is posted to it.
   * - `held`: no face shows `owner`, but it has a tab. The dialog is kept in `owner`'s bucket,
   *   posted to no face, and the tab is marked as waiting ({@link sessionStatus}). It is sent when
   *   a face comes to show `owner`: the sidebar switching to its tab (`SessionTabRegistry.
   *   setActiveTab`) or a face's init (`handleInit`), both after the snapshot of `owner`.
   * - `none`: no face and no tab. Nothing could ever show the dialog, so the caller resolves it as
   *   cancelled at once instead of parking it (U-O10: the auto-checkpoint confirm has no signal,
   *   and a parked one would hold its tool call forever).
   *
   * Uses `resolveTargets`, not `hasSurfaceForSession`: the latter counts the active session as
   * shown even when no sidebar face is registered (U-O10's O10-7/O10-8).
   */
  private dialogPlacement(owner: string): "shown" | "held" | "none" {
    if (this.resolveTargets({ to: "session", sessionId: owner }).length > 0) return "shown";
    return this.sessionTabRegistry.tabs.some((t) => t.sessionId === owner) ? "held" : "none";
  }

  /**
   * How many overlays `ctx.ui.custom()` opened with `blocked` are open per session and blocked kind
   * (a session with none has no entry). Set by the session's extension UI context
   * ({@link buildSessionUiContext}).
   */
  private blockedOverlaysBySession = new Map<string, BlockedKindCounts>();

  /**
   * What `sessionId` waits for the user for, or undefined when it waits for nothing: a confirm,
   * input, select (an editor is in `inputs`), `ask_user` form or a `custom()` overlay opened with
   * `blocked`, shown on a face or held. A `custom()` overlay that is held (open, but on no face
   * that shows its session) counts as well, `blocked` or not: nothing on screen shows it until its
   * session is shown again. Tree and resume pickers are not questions of the session and are not
   * counted. A dialog and an overlay count under the kind they were opened with; one that gave none
   * (the host's own dialogs, the `ask_user` form, a held overlay) counts as `question`. When the
   * session waits in more than one kind, the most urgent one is returned
   * ({@link mostUrgentBlockedKind}).
   */
  protected waitingKind(sessionId: string): BlockedKind | undefined {
    const kinds = new Set<BlockedKind>();
    const overlays = this.blockedOverlaysBySession.get(sessionId);
    for (const kind of BLOCKED_KINDS_BY_URGENCY) {
      if ((overlays?.[kind] ?? 0) > 0) kinds.add(kind);
    }
    const context = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.uiContext;
    if ((context?.heldOverlayCount?.() ?? 0) > 0) kinds.add("question");
    const state = this.dialogsByOwner.get(sessionId);
    if (state) {
      for (const pending of [...state.confirms.values(), ...state.inputs.values()]) {
        kinds.add(pending.blockedKind ?? "question");
      }
      for (const pending of state.selects.values()) kinds.add(pending.blockedKind ?? "question");
      if (state.askUsers.size > 0) kinds.add("question");
    }
    return mostUrgentBlockedKind(kinds);
  }

  /**
   * Sessions whose last run ended on an error of the model's provider: at its `agent_settled`, not
   * aborted, with the run's last assistant message stopped on `"error"`. Cleared at the session's
   * next `agent_start` and when its state is dropped. In memory only.
   */
  private erroredSessions = new Set<string>();

  /**
   * Sessions that local:usage-limit-resume will resume by itself, as its `onResumeScheduledChange`
   * reports. Keyed by id, not kept on the registry entry: the report comes in the extension's
   * `session_start`, whatever the registry holds then.
   */
  private resumeScheduledSessions = new Set<string>();

  /** The status last sent per session ({@link refreshSessionStatus}); absent = none. */
  private sentSessionStatuses = new Map<string, SessionStatus>();

  /**
   * The state of `sessionId` that its tab (`tabs.statuses`, `session_statuses`), its row on the
   * browser's start page (`StartRow.status`) and its row on VS Code's session dashboard mark, by
   * {@link sessionStatusOf}: what it waits for the user for
   * ({@link waitingKind}), busy ({@link isSessionBusy}), a resume scheduled, its last run
   * errored. The one place the marks are read from.
   */
  protected sessionStatus(sessionId: string): SessionStatus | undefined {
    return sessionStatusOf({
      blocked: this.waitingKind(sessionId),
      busy: this.isSessionBusy(this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session),
      resumeScheduled: this.resumeScheduledSessions.has(sessionId),
      errored: this.erroredSessions.has(sessionId),
    });
  }

  /**
   * Work out the status of each of `sessionIds` again and send the ones that differ from what was
   * last sent, all in one go ({@link sessionStatusesChanged}). Called where an input of
   * {@link sessionStatus} changes: a host prompt counted or settled (`promptTracked`), a run's
   * `agent_start` / `agent_settled`, the usage-limit extension's report, a question asked or
   * settled ({@link questionsChanged}), and the session's state dropped. Never throws: it runs in
   * `promptTracked`'s `finally` and in the session's event subscriber.
   */
  private refreshSessionStatus(...sessionIds: string[]): void {
    try {
      const changed = new Map<string, SessionStatus | undefined>();
      for (const id of sessionIds) {
        const status = this.sessionStatus(id);
        if (status === this.sentSessionStatuses.get(id)) continue;
        if (status) this.sentSessionStatuses.set(id, status);
        else this.sentSessionStatuses.delete(id);
        changed.set(id, status);
      }
      if (changed.size > 0) this.sessionStatusesChanged(changed);
    } catch (e) {
      console.warn("[chat-host] session status refresh failed:", e);
    }
  }

  /**
   * Statuses changed (`undefined` = none any more). Every face gets the statuses of all the
   * sessions that have one (`session_statuses`; the sidebar replaces its tabs' dots in place, the
   * other faces ignore it), and {@link onSessionStatusChanged} gets each change. Not `pushTabs`:
   * redrawing the strip would drop a tab's rename input and take the tab switch's restore signal.
   */
  private sessionStatusesChanged(changed: ReadonlyMap<string, SessionStatus | undefined>): void {
    this.postEvent(
      { to: "allSurfaces" },
      { kind: "session_statuses", statuses: Object.fromEntries(this.sentSessionStatuses) },
    );
    for (const [sessionId, status] of changed) {
      try {
        this.onSessionStatusChanged(sessionId, status);
      } catch (e) {
        console.warn("[chat-host] session status hook failed:", e);
      }
    }
  }

  /**
   * The status of `sessionId` changed (`undefined` = none any more). For a host that shows it
   * elsewhere too (VS Code's session dashboard). Does nothing by default.
   */
  protected onSessionStatusChanged(_sessionId: string, _status: SessionStatus | undefined): void {}

  /**
   * Forgets the inputs of `sessionId`'s status dot (the error and the scheduled resume) and
   * refreshes the dot, which ends none unless a run or a question still holds it.
   */
  private forgetSessionStatus(sessionId: string): void {
    this.blockedOverlaysBySession.delete(sessionId);
    this.erroredSessions.delete(sessionId);
    this.resumeScheduledSessions.delete(sessionId);
    this.refreshSessionStatus(sessionId);
  }

  /** `local:usage-limit-resume`'s `onResumeScheduledChange`. */
  private setResumeScheduled(sessionId: string, scheduled: boolean): void {
    if (scheduled) this.resumeScheduledSessions.add(sessionId);
    else this.resumeScheduledSessions.delete(sessionId);
    this.refreshSessionStatus(sessionId);
  }

  private overlayReviewSessions = new Set<string>();
  private overlayReviewQueued = false;

  /**
   * The overlays of `sessionIds` may have become held or visible, or opened or closed: look at
   * those sessions again. Deferred to a microtask and gathered, as {@link questionsChanged} is, so
   * a change that comes while the change is being handled is read after it. For each session, a
   * session whose held overlays can never be shown again has them resolved as a Close
   * ({@link dismissStrandedOverlays}), then its status is worked out again
   * ({@link refreshSessionStatus}; one that did not change is not sent).
   */
  private queueOverlayReview(...sessionIds: string[]): void {
    for (const sessionId of sessionIds) this.overlayReviewSessions.add(sessionId);
    if (this.overlayReviewQueued) return;
    this.overlayReviewQueued = true;
    queueMicrotask(() => {
      this.overlayReviewQueued = false;
      const reviewed = [...this.overlayReviewSessions];
      this.overlayReviewSessions.clear();
      for (const sessionId of reviewed) this.dismissStrandedOverlays(sessionId);
      this.refreshSessionStatus(...reviewed);
    });
  }

  /**
   * Resolve, as a Close, the held overlays of `sessionId` when it has no tab and no face that shows
   * it ({@link dialogPlacement} is `none`): nothing would ever show them again, and the work that
   * waits in them (a `/btw` keeps the session's prompt in flight) would never end. With a tab, the
   * overlays stay held. Never throws: it runs in a microtask.
   */
  private dismissStrandedOverlays(sessionId: string): void {
    try {
      const context = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.uiContext;
      if ((context?.heldOverlayCount?.() ?? 0) === 0) return;
      if (this.dialogPlacement(sessionId) !== "none") return;
      context?.dismissHeldOverlays?.();
    } catch (e) {
      console.warn("[chat-host] resolving stranded overlays failed:", e);
    }
  }

  private questionMarksQueued = false;

  /**
   * A question was asked, answered or cancelled: refresh the statuses of the sessions with
   * questions and of the ones marked. Deferred to a microtask, so a resolver that runs before its
   * entry leaves the bucket (the drains) is read after it has left, and several changes in one
   * pass send the statuses once.
   */
  private questionsChanged(): void {
    if (this.questionMarksQueued) return;
    this.questionMarksQueued = true;
    queueMicrotask(() => {
      this.questionMarksQueued = false;
      this.refreshSessionStatus(
        ...new Set([...this.dialogsByOwner.keys(), ...this.sentSessionStatuses.keys()]),
      );
    });
  }

  /**
   * Tell the user once that a question of `owner` is held: no face shows that session, so nothing
   * on screen asks it. Goes where `platform().ui.notify` sends any message (the page that started
   * the work, else a VS Code notification). The sentence names what the dialog waits for (`kind`:
   * its permission, its answer, authentication). Called only when the question is asked; a
   * question that is shown and held again later (tab switches, a page closing) is not told again.
   */
  protected notifyHeldQuestion(owner: string, kind: BlockedKind = "question"): void {
    const name =
      this.sessionTabRegistry.tabs.find((t) => t.sessionId === owner)?.name ?? owner.slice(0, 8);
    platform().ui.notify(
      "info",
      `"${name}" is waiting ${BLOCKED_WAIT_PHRASE[kind]}. Open its tab to answer.`,
    );
  }

  /**
   * The part the dialog methods share: place the dialog ({@link dialogPlacement}; the ownerless
   * call sites default to the active session and are always posted), supersede the owner's
   * previous dialog of the class (unless `supersede` is false), post or hold `event` (stamped with
   * the owner's id), and keep its resolver. `target` is where a shown dialog is posted (the owner's
   * faces by default).
   */
  private askViaWebView<T>(options: {
    owner: string | undefined;
    dialogKind: string;
    pick: (state: OwnerDialogState) => Map<string, PendingDialog<T>>;
    dialogId: string;
    event: ViewBoundMsg;
    signal?: AbortSignal;
    target?: (owner: string) => PostTarget;
    supersede?: boolean;
    /** What the session waits for in this dialog (absent = `question`). */
    blockedKind?: BlockedKind;
  }): Promise<T | null> {
    const { owner, pick, dialogId, signal } = options;
    // No view to answer the dialog → resolve cancelled immediately rather than parking a
    // resolver that postEvent silently drops, which would hang the caller forever (H9).
    if (this.surfaces.size === 0) return Promise.resolve(null);
    if (owner === undefined && !this.ownerlessDialogsAllowed()) return Promise.resolve(null);
    const placement = owner === undefined ? "shown" : this.dialogPlacement(owner);
    if (placement === "none") return Promise.resolve(null);
    const resolvedOwner =
      owner ?? this.sessionTabRegistry.activeSessionId ?? NO_ACTIVE_SESSION_OWNER;
    // A held dialog of an explicit owner is a normal state; only the ownerless default can park
    // without anyone knowing.
    if (owner === undefined) this.warnIfDialogUnreachable(resolvedOwner, options.dialogKind);
    const state = this.ownerDialogState(resolvedOwner);
    if (options.supersede !== false) this.supersedePending(resolvedOwner, pick);
    const event = { ...options.event, sessionId: resolvedOwner } as ViewBoundMsg;
    if (placement === "shown") {
      const target: PostTarget = options.target?.(resolvedOwner) ?? {
        to: "session",
        sessionId: resolvedOwner,
      };
      this.postEvent(target, event);
    } else {
      this.notifyHeldQuestion(resolvedOwner, options.blockedKind);
    }
    const answered = new Promise<T | null>((resolve) => {
      pick(state).set(dialogId, {
        event,
        blockedKind: options.blockedKind,
        resolve: (value) => {
          resolve(value);
          this.questionsChanged();
        },
      });
    });
    this.bindDialogAbort(pick(state), dialogId, signal, resolvedOwner);
    this.questionsChanged();
    return answered;
  }

  /**
   * Show the form of the `ask_user` tool call `toolCallId` of session `sessionId` and return the
   * answers, one per question (null = closed without answering, aborted, its tab closed, or no
   * face and no tab to show it). Placed, held, replayed and settled like the other dialogs of an
   * explicit owner ({@link dialogPlacement}), with two differences: a new form does not cancel an
   * earlier one of the same session (each waits at its own tool call), and an answer is taken only
   * if it fits the questions (the `ask_user_result` route). The questions are shown as written,
   * without the tab-name prefix the extension dialogs get: the form appears at its tool call.
   */
  askUserViaWebView(request: {
    sessionId: string;
    toolCallId: string;
    questions: AskUserQuestion[];
    signal?: AbortSignal;
  }): Promise<AskUserAnswer[] | null> {
    const dialogId = `ask-user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return this.askViaWebView<AskUserAnswer[]>({
      owner: request.sessionId,
      dialogKind: "ask_user",
      pick: (s) => s.askUsers,
      dialogId,
      event: {
        kind: "ask_user",
        dialogId,
        toolCallId: request.toolCallId,
        questions: request.questions,
      },
      signal: request.signal,
      supersede: false,
    });
  }

  /**
   * Detects an ownerless dialog parking silently: {@link isAddressed} reports
   * `owner` as addressed (so `deliver` does not warn) but {@link resolveTargets}
   * resolves to zero surfaces (so `deliver` posts to nobody and the caller's
   * promise never settles). Does not stop the park (R-8b) — only makes it
   * observable.
   */
  private warnIfDialogUnreachable(owner: string, dialogKind: string): void {
    if (!this.isAddressed({ to: "session", sessionId: owner })) return;
    if (this.resolveTargets({ to: "session", sessionId: owner }).length > 0) return;
    console.warn(`[dialog] parked: no surface displays session "${owner}" (${dialogKind})`);
  }

  /**
   * Show a confirm dialog in the WebView and return the user's choice (null = cancelled).
   *
   * `owner` (U-A2, §2.3): the session this dialog belongs to, for owner-checked
   * `confirm_result` matching (§2.2). Omitted by the 11 ownerless call sites (§2.3),
   * which fall back to the active session id at call time; `buildSessionUiContext`'s
   * wrapper (§7.2) passes its closure's `sessionId` explicitly.
   *
   * A passed `owner` with no face is held or cancelled, never moved to another session's face
   * (see {@link dialogPlacement}).
   */
  confirmViaWebView(
    message: string,
    buttons: string[],
    signal?: AbortSignal,
    owner?: string,
    blockedKind?: BlockedKind,
  ): Promise<string | null> {
    const confirmId = `confirm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return this.askViaWebView({
      owner,
      dialogKind: "confirm",
      pick: (s) => s.confirms,
      dialogId: confirmId,
      event: { kind: "confirm", confirmId, message, buttons },
      signal,
      blockedKind,
    });
  }

  /**
   * Show an input dialog in the WebView and return the user's text (null = cancelled).
   * `owner`: see {@link confirmViaWebView} (U-A2, §2.3).
   * `link`: a URL the dialog offers to open or copy. It is part of the event, so a dialog sent
   * again carries it too.
   */
  inputViaWebView(
    message: string,
    placeholder?: string,
    allowEmpty?: boolean,
    secret?: boolean,
    signal?: AbortSignal,
    owner?: string,
    blockedKind?: BlockedKind,
    link?: { url: string },
  ): Promise<string | null> {
    const inputId = `input-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return this.askViaWebView({
      owner,
      dialogKind: "input",
      pick: (s) => s.inputs,
      dialogId: inputId,
      event: {
        kind: "input",
        inputId,
        message,
        placeholder,
        allowEmpty,
        secret,
        ...(link ? { link } : {}),
      },
      signal,
      blockedKind,
    });
  }

  /**
   * Show a multi-line editor overlay in the WebView pre-filled with `value`
   * (editable content, NOT a placeholder). Returns the edited text, or null if
   * dismissed. Backs ctx.ui.editor (e.g. /handoff prompt review/edit). Resolves
   * via the shared input_result path (same `inputs` bucket as inputViaWebView).
   * `owner`: see {@link confirmViaWebView} (U-A2, §2.3).
   */
  editorViaWebView(message: string, value: string, owner?: string): Promise<string | null> {
    // No `signal`: a held editor is settled by an answer, its tab closing, or the last face going.
    const inputId = `editor-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return this.askViaWebView({
      owner,
      dialogKind: "editor",
      pick: (s) => s.inputs,
      dialogId: inputId,
      event: { kind: "input", inputId, message, value, multiline: true },
    });
  }

  /**
   * Where the picker owned by `owner` is shown. Before the first session exists the owner is
   * {@link NO_ACTIVE_SESSION_OWNER}, which no face displays, so `{to:"session"}` would be dropped by
   * `deliver` and the caller would wait forever (the multi-root primary root picker that
   * `determineSessionCwd` raises during bootstrap). The face the user is looking at shows it instead;
   * that face's answer resolves to the same owner (see {@link takePendingResolver}).
   */
  private pickerTarget(owner: string): PostTarget {
    if (owner === NO_ACTIVE_SESSION_OWNER) {
      const face = this.activeSurface() ?? this.surfaces.values().next().value;
      if (face) return { to: "surface", surfaceId: face.id };
    }
    return { to: "session", sessionId: owner };
  }

  /**
   * Show an item_list picker in the WebView and return the selected itemId (null = dismissed).
   * `owner`: see {@link confirmViaWebView} (U-A2, §2.3).
   */
  selectViaWebView(
    pickerId: string,
    title: string,
    items: ListEntry[],
    signal?: AbortSignal,
    owner?: string,
    blockedKind?: BlockedKind,
  ): Promise<string | null> {
    const uniqueId = `${pickerId}-${++this.dialogSeq}`;
    return this.askViaWebView({
      owner,
      dialogKind: "select",
      pick: (s) => s.selects,
      dialogId: uniqueId,
      event: { kind: "item_list", pickerId: uniqueId, title, items },
      signal,
      target: (resolved) => this.pickerTarget(resolved),
      blockedKind,
    });
  }

  /**
   * そのセッションの overlay を出す面。そのセッションを表示する生存面（resolveTargets の
   * session 解決）のうち、lastActiveSurfaceId があればそれ、なければ表示面の先頭（surfaces の
   * 挿入順）。表示面が無ければ undefined。active との一致は見ない。hasSurfaceForSession の
   * 第1項は sidebar 面の実在を見ないので使わない（面が無いのに「届く」扱いになり停止する）。
   * ブラウザの面から始めた処理（{@link browserOriginFace}）は、その面がまだそのセッションを
   * 表示していればその面が最優先。ブラウザの面は、VS Code の面が無いときだけ、他の選び方に入る。
   */
  protected overlaySurfaceFor(sessionId: string): SurfaceId | undefined {
    const shown = this.resolveTargets({ to: "session", sessionId });
    if (shown.length === 0) return undefined;
    // Work that a browser page started shows its overlay on that page, while the page still shows
    // the session. Any other work keeps the rule below, whatever pages are attached.
    const origin = this.browserOriginFace();
    if (origin && shown.some((s) => s.id === origin.id)) return origin.id;
    // A browser page takes an overlay only when no VS Code face shows the session: attach order
    // must not move an overlay off the VS Code face the user is working in.
    const local = shown.filter((s) => s.kind !== "browser");
    const candidates = local.length > 0 ? local : shown;
    const focused = candidates.find((s) => s.id === this.lastActiveSurfaceId);
    return (focused ?? candidates[0]!).id;
  }

  /**
   * Viewport width in columns, reported by WebView for Component.render(). Per-surface
   * (U-D, §1.3): each face's own report is kept under its surface id. `detachSurface`
   * removes a dead face's entry. `tryRenderCall` / `tryRenderResult` read a
   * representative value (one face displaying the rendered session) — §1.3's residual,
   * not fully closed in P3.
   */
  protected readonly viewportWidthBySurface = new Map<SurfaceId, number>();

  /**
   * Columns of the transcript, reported by each face (`markdown_columns`): the
   * `availableWidth` of extension markdown transformers. `detachSurface` removes a dead face's entry.
   */
  protected readonly markdownColumnsBySurface = new Map<SurfaceId, number>();

  /**
   * The window-level inputs new main sessions' services are built from. Set once the first
   * services build (startup) has succeeded, so it is also the "sessions can be created" signal;
   * a rebuild replaces it.
   */
  protected servicesConfig: ServicesConfig | undefined;

  /**
   * Translate an SDK event (discriminated by `type`) into a ViewBoundMsg
   * (discriminated by `kind`), remapping field names where they differ.
   */
  private static translateSdkEvent(raw: any): ViewBoundMsg | undefined {
    // Tool events of a call another tool made (ctx.executeTool) name that tool's
    // call. The field is left off model-issued calls so their messages are unchanged.
    const caller =
      typeof raw.parentToolCallId === "string" ? { parentToolCallId: raw.parentToolCallId } : {};
    switch (raw.type) {
      case "agent_start":
        return { kind: "run_start" };
      case "agent_end":
        return { kind: "run_end", messages: raw.messages };
      case "turn_start":
        return { kind: "turn_begin" } as any;
      case "turn_end":
        return { kind: "turn_done", message: raw.message, toolResults: raw.toolResults } as any;
      case "message_start":
        return { kind: "chunk_start", message: raw.message };
      case "message_update":
        return { kind: "chunk_delta", message: raw.message, delta: raw.assistantMessageEvent };
      case "message_end":
        return { kind: "chunk_end", message: raw.message };
      case "tool_execution_start":
        return {
          kind: "tool_begin",
          callId: raw.toolCallId,
          tool: raw.toolName,
          args: raw.args,
          ...caller,
        };
      case "tool_execution_update":
        return {
          kind: "tool_delta",
          callId: raw.toolCallId,
          tool: raw.toolName,
          args: raw.args,
          partial: raw.partialResult,
          ...caller,
        };
      case "tool_execution_end":
        return {
          kind: "tool_done",
          callId: raw.toolCallId,
          tool: raw.toolName,
          result: raw.result,
          failed: raw.isError,
          ...caller,
        };
      default:
        return undefined; // ignore unmapped SDK events (queue_update, compaction_*, etc.)
    }
  }

  /**
   * True when an assistant turn stopped normally (`stopReason === "stop"`)
   * with no visible body: no tool call and no non-empty text block. A
   * thinking-only message and a message whose sole text block is blank both
   * count as bodyless — the user-visible symptom (nothing to read) is the
   * same either way. Argument is `unknown` because callers pass the SDK's
   * `AgentMessage` union verbatim; role/type checks below narrow it by hand.
   * Deliberately does not reuse `hasTextContent` (`:2524`): that predicate
   * ignores `toolCall` entries, so it cannot tell a bodyless completion
   * apart from a tool-call-only turn.
   */
  private static isBodylessCompletion(message: unknown): boolean {
    const m = message as
      | { role?: unknown; stopReason?: unknown; content?: unknown }
      | null
      | undefined;
    if (m?.role !== "assistant" || m?.stopReason !== "stop") return false;
    const content = m?.content;
    if (!Array.isArray(content)) return false;
    const hasToolCall = content.some((c) => c?.type === "toolCall");
    const hasText = content.some(
      (c) => c?.type === "text" && typeof c.text === "string" && c.text.trim().length > 0,
    );
    return !hasToolCall && !hasText;
  }

  /**
   * Builds the notice text for a bodyless completion (D6). Distinguishes the
   * two shapes that satisfy `isBodylessCompletion` — thinking-only vs. a
   * blank `text` block — purely for wording; both fire the same notice.
   * Reports `usage.reasoning`/`usage.output` only when the provider exposes
   * `reasoning` (it is left `undefined` by providers that don't, D4). Says
   * "this turn", never "the run": a `stop` turn can still be followed by
   * steering/follow-up that continues the same run (R-7).
   */
  private static buildBodylessCompletionNotice(message: unknown): string {
    const m = message as
      | { content?: unknown; usage?: { reasoning?: unknown; output?: unknown } }
      | null
      | undefined;
    const content = Array.isArray(m?.content) ? m.content : [];
    const hasThinking = content.some((c) => c?.type === "thinking");
    const shape = hasThinking ? "reasoning only" : "blank response";

    const reasoning = m?.usage?.reasoning;
    const output = m?.usage?.output;
    const detail =
      typeof reasoning === "number" && typeof output === "number"
        ? `${shape}: ${reasoning} of ${output} output tokens`
        : shape;

    return `⚠ This turn produced no text. The model finished normally (${detail}). Re-send if you need an answer.`;
  }

  /** Unified session activation — called whenever the active session changes. */
  /**
   * Activate a specific session entry (parallel threading).
   * Sets up subscription, event routing, and per-session bookkeeping.
   */
  /**
   * Build the SDK commandContextActions for `entry` (extracted verbatim from the
   * former activateSessionEntry, step 2). Wires SDK session-control (newSession /
   * fork / navigateTree / switchSession / reload / waitForIdle) to the same
   * tab-aware operations pi-studio uses for its own commands. Injected into the
   * registry's activateEntry via `SessionTabRegistryHost.buildCommandContextActions`.
   */
  protected buildCommandContextActions(entry: SessionEntry): ExtensionCommandContextActions {
    const actions: ExtensionCommandContextActions = {
      waitForIdle: () => entry.session.agent.waitForIdle(),
      // `withSession` is honored by newSession (the faces move to the new session, the caller's
      // tab closes, its close is awaited, then the callback runs). `fork` and `switchSession`
      // still ignore it. See docs/dev/extension-compat.md.
      newSession: async (opts) => this.newSession({ ...opts, from: entry.session }),
      fork: async (entryId, opts) => {
        if (opts?.withSession) {
          console.warn(
            "[pi-studio] fork: withSession is unsupported by the WebView host and was ignored.",
          );
        }
        if (!this.servicesConfig || entry.session.isStreaming) return { cancelled: true };
        if (!(await this.forkActiveSession(entryId, entry.session, { position: opts?.position }))) {
          return { cancelled: true };
        }
        // Repaint is fully supplied by forkActiveSession's registerNewTab ->
        // setActiveTab directed tail ({to:"session"}). The former undirected
        // pushState()/pushMessages() here repainted the last-active surface, so an
        // editor surface owned by the pre-fork session got the fork's content
        // without retargeting (displayed ≠ owned; same class as switchSession).
        return { cancelled: false };
      },
      navigateTree: async (targetId, navOpts) => {
        const result = await entry.session.navigateTree(targetId, navOpts ?? {});
        if (result.cancelled || result.aborted) return { cancelled: true };
        this.afterTreeNavigate(entry, targetId);
        return { cancelled: false };
      },
      switchSession: async (sessionPath) => {
        if (!this.servicesConfig || entry.session.isStreaming) return { cancelled: true };
        // Focus the target's tab if already open, else open it as a new tab — same
        // tab-placement contract as openSourceSession/dashboardResume so the switch
        // does not hijack the current tab or strand the target's tab (H8). The
        // calling surface additionally FOLLOWS the switch: switchFollowOriginSurface
        // retargets `entry`'s editor surface onto the target so the face the user
        // switched from displays AND owns the new session (resume F2/U-O1 pattern).
        const existingTab = this.sessionTabRegistry.findOpenTabByPath(sessionPath);
        // The caller's own file: the tab is rebuilt from the file, so what an extension wrote
        // into it through another SessionManager (btw's Append) is read, as upstream's
        // switchSession reads the file again. Focusing the tab would show the old session.
        // The session's own file is compared too: a tab's stored path can be empty (a new
        // session before its file is listed), and then no tab is found for the path.
        if (
          (existingTab && existingTab.sessionId === entry.sessionId) ||
          isSameFilePath(sessionPath, entry.session.sessionFile)
        ) {
          return this.reopenOwnSessionFile(entry, sessionPath);
        }
        let target: AgentSession | undefined;
        // handleTabSwitch/registerNewTab run their directed repaint tail
        // ({to:"session"}) BEFORE switchFollowOriginSurface can retarget the
        // calling surface — that surface misses the tail unless it is re-run.
        let tailRequired = false;
        if (existingTab) {
          await this.sessionTabRegistry.handleTabSwitch(
            existingTab.sessionId,
            existingTab.sessionPath || sessionPath,
          );
          target = this.sessionTabRegistry.sessionRegistry.get(existingTab.sessionId)?.session;
        } else {
          if (
            !(await this.confirmSessionReplacement(entry.session, {
              type: "session_before_switch",
              reason: "resume",
              targetSessionFile: sessionPath,
            }))
          ) {
            return { cancelled: true };
          }
          // A recorded cwd that is gone is asked about here, as upstream does for
          // ctx.switchSession: continue in the current cwd (the file is left as it is), fork
          // into it, or cancel. A tab restored at start-up is not asked.
          const issue = findMissingSessionCwd(sessionPath, resolveWorkspaceCwd(this.sessionCwd));
          const choice = issue ? await askMissingSessionCwd(issue) : "continue";
          if (!choice) return { cancelled: true };
          let openPath = sessionPath;
          if (issue && choice === "fork") {
            try {
              openPath = forkSessionIntoCwd(sessionPath, issue.fallbackCwd).getSessionFile()!;
            } catch (e) {
              platform().ui.notify(
                "warning",
                `Failed to fork session: ${e instanceof Error ? e.message : String(e)}`,
              );
              return { cancelled: true };
            }
          }
          const session = await this.sessionTabRegistry.openSessionFromPath(
            openPath,
            this.resumeStartEvent(entry.session),
          );
          if (!session) {
            if (openPath !== sessionPath) nodeFs.rmSync(openPath, { force: true });
            return { cancelled: true };
          }
          if (this.sessionTabRegistry.sessionRegistry.has(session.sessionId)) {
            // Already live but tab-less (dashboard resume, activateLoadedSession's
            // live branch and restoreTabsOrInit's fresh init add their tab inside
            // addCurrentSessionToTabs' async .then).
            // registerNewTab would overwrite the registry entry, leaking its
            // subscription/uiContext.
            this.sessionTabRegistry.activateSession(session);
            this.sessionTabRegistry.addCurrentSessionToTabs();
          } else {
            this.sessionTabRegistry.registerNewTab(session, { sessionPath: openPath });
          }
          // Neither activateSession nor registerNewTab's pre-retarget tail paints
          // the (possibly retargeted) calling surface — always re-run the tail.
          tailRequired = true;
          target = session;
        }
        const facesBefore = target ? this.facesShowing(target.sessionId) : new Set<SurfaceId>();
        let retargeted = target ? this.switchFollowOriginSurface(entry, target) : false;
        // A browser page whose command is running this (an extension command typed on the page,
        // such as /btw's fork) follows by itself alone, as after a /fork typed there.
        const browserFace = this.browserOriginFace();
        if (
          target &&
          browserFace &&
          this.displayedSessionId(browserFace) === entry.sessionId &&
          this.moveBrowserSurface(browserFace.id, target.sessionId)
        ) {
          retargeted = true;
        }
        if (target && (tailRequired || retargeted)) {
          // Same composition as the resume tail plus syncSurfaceTitles (its only
          // other call site is setActiveTab). Duplicate pushes to the sidebar are
          // idempotent reposts.
          const switchTarget: PostTarget = { to: "session", sessionId: target.sessionId };
          this.clearExtensionUiState(entry.uiCache, switchTarget);
          this.replayExtensionUiState(switchTarget);
          this.pushState(switchTarget);
          this.pushMessages(switchTarget);
          this.replayDialogsToNewFaces(facesBefore, target.sessionId);
          this.pushSystemPrompt(switchTarget, target.sessionId);
          // setActiveTab pushed the project list before the retarget, so a face that followed
          // missed it (as in followOriginAndRepaint).
          if (retargeted)
            this.projectSelector.restoreProjectFromState(target.sessionId, switchTarget);
          this.syncSurfaceTitles();
          this.sessionTabRegistry.pushTabs();
        }
        return { cancelled: false };
      },
      // The session whose extension calls it, not the active tab: named by its id now, looked
      // up when the reload runs.
      reload: () => this.reloadSession(entry.sessionId),
    };
    return this.commandContextOverrides(entry, actions);
  }

  /**
   * `ctx.switchSession(path)` where `path` is the file of the calling tab's own session: rebuild
   * the session from the file on the services chain (`regenerateSessionWithNewServices`), as
   * `ctx.reload()` does. Cancelled when the file is gone, the session is streaming or compacting
   * by the time the operation runs, or its tab is gone; a failed rebuild is shown and cancelled,
   * and the old session stays in its tab.
   */
  private async reopenOwnSessionFile(
    entry: SessionEntry,
    sessionPath: string,
  ): Promise<{ cancelled: boolean }> {
    if (!nodeFs.existsSync(sessionPath)) return { cancelled: true };
    try {
      const rebuilt = await this.runServicesOp(async () => {
        const current = this.sessionTabRegistry.sessionRegistry.get(entry.sessionId);
        if (current !== entry || entry.session.isStreaming || entry.session.isCompacting) {
          return false;
        }
        await this.regenerateSessionWithNewServices(entry.sessionId);
        return true;
      });
      return { cancelled: !rebuilt };
    } catch (e) {
      platform().ui.notify("error", `Switch failed: ${e instanceof Error ? e.message : String(e)}`);
      return { cancelled: true };
    }
  }

  /** Adjust the session controls an extension gets. The extension hands them on unchanged. */
  protected commandContextOverrides(
    _entry: SessionEntry,
    actions: ExtensionCommandContextActions,
  ): ExtensionCommandContextActions {
    return actions;
  }

  /**
   * Build the per-session event subscriber for `entry` (extracted verbatim from the
   * former activateSessionEntry, step 3). Runs checkpoint bookkeeping for every
   * session and forwards mapped events to every face that displays this session
   * (U-O5), so a background face shows its own run instead of nothing.
   * Injected via `SessionTabRegistryHost.createSessionSubscriber`.
   */
  protected createSessionSubscriber(entry: SessionEntry): (event: unknown) => void {
    // A tool's end event carries no arguments, so the arguments it started with are kept
    // until it ends: the call and result renderers need them to draw the finished card.
    const startArgs = new Map<string, unknown>();
    // The `stopReason` of the current run's last assistant message, for its error status.
    let lastStopReason: string | undefined;
    return (event) => {
      const isActive = entry.sessionId === this.sessionTabRegistry.activeSessionId;
      const evType = (event as any).type ?? (event as any).kind;

      // Always run checkpoint bookkeeping (even for inactive sessions)
      if (evType === "agent_start") {
        entry.turnFirstMutatingSeen = false;
        entry.pendingTurnCheckpoint = undefined;
        entry.currentTurnCheckpointId = undefined;
      }

      // Streaming-transient bookkeeping (a:52), for EVERY session — an inactive
      // background session keeps accumulating its in-flight partial message and
      // pending tool calls so a later tab-switch snapshot can restore them. The
      // run's terminal events (agent_end, message_end, tool_execution_end) clear
      // the corresponding transient; a fault ends the run without agent_end, but
      // pushState only emits these while session.isStreaming, so a stale value
      // never reaches the view (M1).
      switch (evType) {
        case "agent_start":
        case "agent_end":
          entry.streamingMessage = undefined;
          entry.pendingToolCallIds.clear();
          startArgs.clear();
          break;
        case "message_start":
        case "message_update":
          entry.streamingMessage = (event as any).message;
          break;
        case "message_end":
          entry.streamingMessage = undefined;
          break;
        case "tool_execution_start":
          entry.pendingToolCallIds.add((event as any).toolCallId);
          break;
        case "tool_execution_end":
          entry.pendingToolCallIds.delete((event as any).toolCallId);
          break;
      }

      // The session's status dot (sessionStatus), whether a face shows it or not. A run's
      // retries and overflow recovery repeat agent_start / agent_end inside it, so the error is
      // judged once, at agent_settled, from the run's last assistant message.
      switch (evType) {
        case "agent_start":
          lastStopReason = undefined;
          this.erroredSessions.delete(entry.sessionId);
          this.refreshSessionStatus(entry.sessionId);
          break;
        case "message_end": {
          const message = (event as any).message;
          if (message?.role === "assistant") lastStopReason = message.stopReason;
          break;
        }
        case "agent_settled":
          if (!(event as any).aborted && lastStopReason === "error") {
            this.erroredSessions.add(entry.sessionId);
          } else {
            this.erroredSessions.delete(entry.sessionId);
          }
          this.refreshSessionStatus(entry.sessionId);
          break;
      }

      // A tab a toggle or trust change found busy is regenerated once it settles, whether a
      // face shows it or not.
      if (evType === "agent_settled" || evType === "compaction_end") {
        this.flushDeferredWorktreeBinding(entry.sessionId);
        // The turn's end is where a branch switch in the bound worktree, or its removal, is seen.
        this.refreshWorktreeDisplay(entry.sessionId);
        this.regenerateIfDeferred(entry.sessionId);
      }

      // Forward events to every face displaying this session, not only to the
      // active one (U-O5): a prompt sent from a background face must show its
      // own run there. Faceless sessions still stop here.
      if (!this.hasSurfaceForSession(entry.sessionId)) return;

      const target: PostTarget = { to: "session", sessionId: entry.sessionId };

      if (evType === "queue_update") {
        const queued = event as { steering: readonly string[]; followUp: readonly string[] };
        this.postEvent(target, {
          kind: "queue_state",
          steering: queued.steering.map(queuedMessageLabel),
          followUp: queued.followUp.map(queuedMessageLabel),
        });
        return;
      }

      const mapped = ChatCore.translateSdkEvent(event as any);
      if (mapped) {
        // Augment tool events with pre-rendered Component output (best-effort).
        // A nested call gets none: it has no tool bubble of its own to show it in
        // (webview/nested-calls.ts draws a row), and pre-rendering would register a
        // fallback renderer for its tool name.
        if (mapped.kind === "tool_begin" && mapped.parentToolCallId === undefined) {
          startArgs.set(mapped.callId, mapped.args);
          const pre = this.tryRenderCall(
            entry.session,
            mapped.tool,
            mapped.args,
            mapped.callId,
            entry.sessionId,
            undefined,
          );
          if (pre) (mapped as any).preRenderedCall = pre;
        } else if (mapped.kind === "tool_done" && mapped.parentToolCallId === undefined) {
          const raw = event as any;
          const durationMs: number | undefined = raw.durationMs;
          const args = raw.args ?? startArgs.get(mapped.callId);
          startArgs.delete(mapped.callId);
          const preCall = this.tryRenderCall(
            entry.session,
            mapped.tool,
            args,
            mapped.callId,
            entry.sessionId,
            durationMs,
          );
          const preResult = this.tryRenderResult(
            entry.session,
            mapped.tool,
            ChatCore.withoutCodemodeCallList(mapped.tool, mapped.result),
            mapped.failed,
            mapped.callId,
            args,
            entry.sessionId,
            durationMs,
          );
          if (preCall) (mapped as any).preRenderedCall = preCall;
          if (preResult) (mapped as any).preRenderedResult = preResult;
        } else if (mapped.kind === "chunk_start" || mapped.kind === "chunk_delta") {
          Object.assign(mapped, this.markdownOverridesOf(entry.session, [mapped.message], true));
        } else if (mapped.kind === "chunk_end") {
          Object.assign(mapped, this.markdownOverridesOf(entry.session, [mapped.message], false));
        } else if (mapped.kind === "run_end") {
          Object.assign(mapped, this.markdownOverridesOf(entry.session, mapped.messages, false));
        }
        this.postEvent(target, mapped);
      }

      // The status bar and the warning toast are global VS Code UI with no
      // destination of their own, so they stay tied to the active session even
      // though the pushes beside them now paint this session's own faces.
      if (evType === "compaction_start") {
        if (isActive) {
          const reason = (event as any).reason;
          const label =
            reason === "manual" ? "Compacting session..." : `Auto-compacting (${reason})...`;
          platform().ui.setStatusMessage(label, 30000);
        }
        this.pushState(target, entry.sessionId);
      } else if (evType === "compaction_end") {
        const aborted = (event as any).aborted;
        const errorMessage = (event as any).errorMessage;
        if (errorMessage) {
          if (isActive) {
            platform().ui.notify("warning", errorMessage);
          }
        } else if (!aborted) {
          if (isActive) {
            const reason = (event as any).reason;
            const label =
              reason === "manual"
                ? "Compaction completed"
                : `Auto-compaction completed (${reason})`;
            platform().ui.setStatusMessage(label, 3000);
          }
          this.pushMessages(target, entry.sessionId);
        }
        this.pushState(target, entry.sessionId);
      }

      if (evType === "turn_end") {
        // Refresh entryIds so fork/branch buttons match new messages
        this.pushMessages(target, entry.sessionId);
        this.pushState(target, entry.sessionId);

        // Must come after pushMessages/pushState above: pushMessages sends a
        // {kind:"history"} that the webview's history handler uses to replace
        // state.messages wholesale (src/webview/agent-proxy.ts), which would
        // wipe this notice's append if it fired earlier (e.g. on message_end).
        // Reuses `target` (bound above) instead of {to:"activeSurface"}: this
        // is a per-session fact — every face showing this session should see
        // it, not just the currently active one, and there is no originating
        // face to address back to since the trigger is an SDK event, not a
        // face-initiated action.
        const turnMessage = (event as any).message;
        if (ChatCore.isBodylessCompletion(turnMessage)) {
          this.postEvent(target, {
            kind: "notice",
            text: ChatCore.buildBodylessCompletionNotice(turnMessage),
          });
        }
      }

      // The cache warming label follows the warmer's own state changes, none of which is a
      // turn boundary. `agent_settled` comes after the warmer has reacted to the run's end
      // (a `streaming` mode warmer stops there). A refresh's `entry_appended` comes from
      // inside the warmer before it arms the next timer, so the push waits one microtask for
      // the warmer to finish that step; a snapshot taken at once would show the finished
      // refresh as still in flight. Stops that come from a decision or a failed refresh have
      // no session event and show at the next boundary.
      if (evType === "agent_settled") {
        // While a tracked prompt() is still pending, pushState reports the session as streaming
        // (promptsInFlight above 0) and the view, which has just ended the run, would start
        // showing "Processing" again. promptTracked pushes the settled state when the count
        // returns to 0, after the warmer has reacted, so that snapshot carries the warmer state.
        if ((entry.promptsInFlight ?? 0) === 0) this.pushState(target, entry.sessionId);
      } else if (
        evType === "entry_appended" &&
        (event as any).entry?.type === "usage" &&
        (event as any).entry?.kind === "cache_warm"
      ) {
        queueMicrotask(() => {
          this.pushState(target, entry.sessionId);
          // With `notices.cacheWarming` on, the warm is a timeline line, and no turn boundary may
          // follow it (an `idle` warm runs outside a turn); off, it stays a state-only push.
          if (noticeFlagsOf(entry.session).cacheWarming) {
            this.pushMessages(target, entry.sessionId);
          }
        });
      }

      if (evType === "message_end" && (event as any).message?.role === "custom") {
        // Custom app-messages appended with triggerTurn:false (e.g. the
        // todolist-discard marker) do not produce a turn_end, so the history is
        // never rebuilt and the display:true bubble never appears. Rebuild here
        // so these custom messages render. (Turn-triggering custom messages hit
        // this too, harmlessly ahead of their turn_end rebuild.)
        this.pushMessages(target, entry.sessionId);
      }
    };
  }

  /**
   * Build the per-session ExtensionUIContext for a registry entry. Shared by
   * activateSession, newSession, and registerSessionAsNewTab: activateSessionEntry
   * only calls session.bindExtensions() — the sole path that emits session_start
   * to extensions — when entry.uiContext is set, so every entry must carry one or
   * its session never receives session_start (and extension UI stays no-op).
   */
  protected buildSessionUiContext(
    sessionId: string,
    entryUiCache: ReturnType<typeof createSessionExtUiCache>,
  ) {
    // One dispatcher serves both the event stream and the pin lookup: the overlay pins live in its
    // closure, so `dismissOverlaysOn` must read them from this same instance.
    const dispatcher = createSessionEventDispatcher({
      cache: entryUiCache,
      resolveOriginSurface: () => this.originSurfaceShowing(sessionId),
      postToShown: (m) => this.deliver({ to: "sessionIfShown", sessionId }, m),
      resolveShownSurface: () => this.overlaySurfaceFor(sessionId),
      displays: (surfaceId) => {
        const surface = this.surfaces.get(surfaceId);
        return surface !== undefined && this.displayedSessionId(surface) === sessionId;
      },
      // A custom overlay names its owner, so a face that shows another session can tell it is not
      // that face's own.
      postTo: (surfaceId, m) =>
        this.deliver(
          { to: "surface", surfaceId },
          m.kind === "ext_custom_open" ||
            m.kind === "ext_custom_update" ||
            m.kind === "ext_custom_close"
            ? { ...m, sessionId }
            : m,
        ),
      warn: (t) =>
        console.warn(
          `${t} ${sessionId.slice(0, 8)} (active: ${(this.sessionTabRegistry.activeSessionId ?? "none").slice(0, 8)})`,
        ),
    });
    return createExtensionUIContext({
      refuseDialog: this.sharedHost
        ? (kind, title) => this.logSharedDialogRefusal(sessionId, kind, title)
        : undefined,
      // Only `msg` is rewritten (tab prefix); every other argument — including
      // `secret` and the abort `signal` — is forwarded untouched.
      confirmViaWebView: (msg, btns, signal, blockedKind) => {
        const name =
          this.sessionTabRegistry.tabs.find((t) => t.sessionId === sessionId)?.name ??
          sessionId.slice(0, 8);
        // U-A2: this closure's own sessionId is the dialog's owner (§2.3's
        // "owner known" path — one of the 4 wrappers, as opposed to the 11
        // ownerless call sites that let confirmViaWebView default it).
        return this.confirmViaWebView(`[${name}] ${msg}`, btns, signal, sessionId, blockedKind);
      },
      inputViaWebView: (msg, ph, allowEmpty, secret, signal, blockedKind, link) => {
        const name =
          this.sessionTabRegistry.tabs.find((t) => t.sessionId === sessionId)?.name ??
          sessionId.slice(0, 8);
        return this.inputViaWebView(
          `[${name}] ${msg}`,
          ph,
          allowEmpty,
          secret,
          signal,
          sessionId,
          blockedKind,
          link,
        );
      },
      editorViaWebView: (msg, val) => {
        const name =
          this.sessionTabRegistry.tabs.find((t) => t.sessionId === sessionId)?.name ??
          sessionId.slice(0, 8);
        return this.editorViaWebView(`[${name}] ${msg}`, val, sessionId);
      },
      selectViaWebView: (pid, title, items, signal, blockedKind) => {
        const name =
          this.sessionTabRegistry.tabs.find((t) => t.sessionId === sessionId)?.name ??
          sessionId.slice(0, 8);
        return this.selectViaWebView(
          pid,
          `[${name}] ${title}`,
          items,
          signal,
          sessionId,
          blockedKind,
        );
      },
      postEvent: dispatcher,
      overlaysPinnedTo: (surfaceId) => dispatcher.overlaysPinnedTo(surfaceId),
      claimOverlay: (overlayId, surfaceId) => dispatcher.claimOverlay(overlayId, surfaceId),
      releaseOverlaysOn: (surfaceId) => dispatcher.releaseOverlaysOn(surfaceId),
      isOverlayHeld: (overlayId) => dispatcher.isHeld(overlayId),
      overlaysChanged: () => this.queueOverlayReview(sessionId),
      setWebViewTitle: (title) => {
        // U3: every surface currently displaying this session (generalizes the old
        // single-surface "if this.host && sessionId === activeSessionId" check).
        for (const s of this.surfaces.values()) {
          if (this.displayedSessionId(s) === sessionId) s.host.setTitle(title);
        }
      },
      hasOverlaySurface: () => this.overlaySurfaceFor(sessionId) !== undefined,
      setBlockedOverlays: (counts) => {
        if (BLOCKED_KINDS_BY_URGENCY.some((kind) => (counts[kind] ?? 0) > 0)) {
          this.blockedOverlaysBySession.set(sessionId, counts);
        } else {
          this.blockedOverlaysBySession.delete(sessionId);
        }
        this.refreshSessionStatus(sessionId);
      },
    });
  }

  /** Clear extension UI state in the WebView before replaying a different session's cache. */
  protected clearExtensionUiState(
    outgoing?: SessionExtUiCache,
    target: PostTarget = { to: "activeSurface" },
  ): void {
    const incoming = this.uiCache;
    if (outgoing) {
      for (const key of outgoing.extStatus.keys()) {
        if (!incoming.extStatus.has(key)) {
          this.deliver(target, {
            kind: "ext_status",
            key,
            text: undefined,
          } as ViewBoundMsg);
        }
      }
      for (const key of outgoing.extWidgets.keys()) {
        if (!incoming.extWidgets.has(key)) {
          this.deliver(target, {
            kind: "ext_widget",
            key,
            lines: undefined,
          } as ViewBoundMsg);
        }
      }
    }
    this.deliver(target, { kind: "ext_working_message" } as ViewBoundMsg);
    this.deliver(target, { kind: "ext_header", lines: null } as ViewBoundMsg);
    this.deliver(target, { kind: "ext_footer", lines: null } as ViewBoundMsg);
    this.deliver(target, {
      kind: "ext_editor_component",
      lines: null,
    } as ViewBoundMsg);
  }

  /**
   * Send the extension UI state of `cache` — the active session's by default — to `target`. A
   * face that shows a session other than the active one (an editor face, a browser page) is
   * passed that session's cache instead.
   */
  protected replayExtensionUiState(
    target: PostTarget = { to: "activeSurface" },
    cache: SessionExtUiCache = this.uiCache,
  ): void {
    for (const [key, text] of cache.extStatus) {
      this.deliver(target, { kind: "ext_status", key, text } as ViewBoundMsg);
    }
    if (cache.extWorkingMessage !== undefined) {
      this.deliver(target, {
        kind: "ext_working_message",
        message: cache.extWorkingMessage,
      } as ViewBoundMsg);
    }
    for (const [key, { lines, placement }] of cache.extWidgets) {
      this.deliver(target, { kind: "ext_widget", key, lines, placement } as ViewBoundMsg);
    }
    if (cache.extHeader !== null) {
      this.deliver(target, {
        kind: "ext_header",
        lines: cache.extHeader,
      } as ViewBoundMsg);
    }
    if (cache.extFooter !== null) {
      this.deliver(target, {
        kind: "ext_footer",
        lines: cache.extFooter,
      } as ViewBoundMsg);
    }
    if (cache.extEditorComponent !== null) {
      this.deliver(target, {
        kind: "ext_editor_component",
        lines: cache.extEditorComponent,
      } as ViewBoundMsg);
    }
  }

  /**
   * Re-send to `target` the dialogs of `sessionId` that are still waiting for an answer: the
   * confirms, inputs, selects and `ask_user` forms, and the `tree`/`resume` pickers that are open. `sessionId` is the
   * session the target face shows. A dialog is posted once, to the faces that show its session at
   * that moment, so a face that attaches afterwards (a page reconnecting while the old connection
   * has not closed yet) would never see it, and nothing else answers it. The dialog keeps its id,
   * so the answer is taken as any other: first one wins (see {@link takePendingResolver}), and
   * {@link dismissAnsweredDialog} closes it on the other faces.
   *
   * Called from `handleInit`, which runs it after every init. A face that re-initialises has just
   * had its session's dialogs settled by the reload guard, so there is nothing left to send then.
   * Also called for the sidebar when the active tab changes (`SessionTabRegistry.setActiveTab`,
   * after the snapshot): a dialog of a session that no face showed is held (see
   * {@link dialogPlacement}) until a face comes to show its session.
   * Dialogs of {@link NO_ACTIVE_SESSION_OWNER} are not replayed: no face displays that owner. The
   * buckets are read and posted in one synchronous pass, so a dialog answered before the pass is
   * not sent, and one answered after it is closed on this face by `dismiss_dialog` as usual.
   */
  protected replayPendingDialogs(target: PostTarget, sessionId: string): void {
    if (sessionId === NO_ACTIVE_SESSION_OWNER || !this.isAddressed(target)) return;
    const state = this.dialogsByOwner.get(sessionId);
    if (!state) return;
    const events = [
      ...[...state.confirms.values()].map((pending) => pending.event),
      ...[...state.inputs.values()].map((pending) => pending.event),
      ...[...state.selects.values()].map((pending) => pending.event),
      ...[...state.askUsers.values()].map((pending) => pending.event),
      ...state.pickerEvents.values(),
    ];
    for (const event of events) this.postEvent(target, event);
  }

  /** Ids of the faces that show `sessionId` now. */
  private facesShowing(sessionId: string): Set<SurfaceId> {
    return new Set(this.resolveTargets({ to: "session", sessionId }).map((s) => s.id));
  }

  /**
   * After a switch to `sessionId` repainted its faces: send its pending dialogs to the faces that
   * show it now but did not before (`facesBefore`, from {@link facesShowing}): an editor face or a
   * browser page that followed the switch. Those faces get no `init`, so the replay on `init`
   * does not reach them, and the tab switch replays to the sidebar alone. A face that showed the
   * session already has its dialogs (a second copy would reopen them and drop typed text).
   */
  private replayDialogsToNewFaces(facesBefore: ReadonlySet<SurfaceId>, sessionId: string): void {
    for (const id of this.facesShowing(sessionId)) {
      if (!facesBefore.has(id)) {
        this.replayPendingDialogs({ to: "surface", surfaceId: id }, sessionId);
        this.reshowOverlays(id, sessionId);
        this.reshowTree(id, sessionId);
      }
    }
  }

  /**
   * Draw the open overlays of `sessionId` that the face `surfaceId` may take, now that it shows the
   * session: the ones that are held, and the ones already pinned to it (each with its latest lines).
   * An overlay that is visible on another face that shows the session stays there. Called where the
   * dialogs are sent again, after the snapshot, so the face knows its session when the overlay
   * reaches it ({@link replayPendingDialogs}); a custom overlay is not kept for a face the way a
   * dialog is.
   */
  protected reshowOverlays(surfaceId: SurfaceId, sessionId: string): void {
    this.sessionTabRegistry.sessionRegistry
      .get(sessionId)
      ?.uiContext?.reshowOverlaysOn?.(surfaceId);
  }

  /**
   * Re-show the tree of `sessionId` that `surfaceId` held, now that the face shows the session
   * again (specs/tree-overlay-session-scoped.md T3). The base keeps no records; the provider that
   * builds tree payloads overrides this. Called next to every {@link reshowOverlays} point.
   */
  protected reshowTree(_surfaceId: SurfaceId, _sessionId: string): void {}

  // ── Extension tool pre-rendering (best-effort) ──────────────────────────

  /**
   * Representative pre-render width for `sessionId` (U-D, §1.3 residual).
   *
   * CLOSED (P4, U-P6, §4.2(a)): which face's width wins used to depend on
   * `surfaces` insertion (attach) order, which restore makes unpredictable — VS
   * Code's revive order need not put the sidebar first the way `resolveWebviewView`
   * usually does today. The scan is now an explicit, order-independent sequence:
   * (1) `sessionId`'s own editor face (`editorSurfaceBySession`) → (2) the sidebar
   * face (`sidebarSurfaceId`), regardless of which session the sidebar currently
   * shows → (3) `DEFAULT_VIEWPORT_WIDTH`.
   *
   * REMAINS (P5, §4.2(b)): translation still runs once per session event, not once
   * per displaying face, so two faces reporting different widths for the same
   * session still see the same rendered text — only one of their widths is ever
   * used to produce it. Rendering per displaying face would mean the payload
   * fanned out via `{to:"session"}` varies per face, which is out of P4's scope.
   */
  private representativeViewportWidth(sessionId: string): number {
    return this.representativeWidth(sessionId, this.viewportWidthBySurface, DEFAULT_VIEWPORT_WIDTH);
  }

  /** The scan {@link representativeViewportWidth} describes, over any per-surface width report. */
  private representativeWidth(
    sessionId: string,
    widths: ReadonlyMap<SurfaceId, number>,
    fallback: number,
  ): number {
    const editorId = this.editorSurfaceBySession.get(sessionId);
    if (editorId !== undefined) {
      const width = widths.get(editorId);
      if (width !== undefined) return width;
    }
    if (this.sidebarSurfaceId !== undefined) {
      const width = widths.get(this.sidebarSurfaceId);
      if (width !== undefined) return width;
    }
    // Last: a session only a browser page shows has no VS Code face to measure.
    for (const id of this.browserSurfacesBySession.get(sessionId) ?? []) {
      const width = widths.get(id);
      if (width !== undefined) return width;
    }
    return fallback;
  }

  /**
   * The `markdownOverrides` field for an event that carries `messages` of `session`, or nothing.
   * Extension markdown transformers (D-03) run here, in the host, because they exist only here;
   * the webview's markdown slot looks the results up by the original text. Nothing is computed
   * for a session whose extensions registered no transformer.
   */
  private markdownOverridesOf(
    session: AgentSession,
    messages: readonly unknown[],
    isStreaming: boolean,
    identify?: (message: Record<string, unknown>) => { messageId?: string; timestamp?: string },
  ): { markdownOverrides?: MarkdownOverride[] } {
    const transformers = markdownTransformersOf(session);
    if (transformers.length === 0) return {};
    const overrides = collectMarkdownOverrides(transformers, messages, {
      isStreaming,
      availableWidth: this.representativeWidth(
        session.sessionId,
        this.markdownColumnsBySurface,
        DEFAULT_MARKDOWN_COLUMNS,
      ),
      identify,
    });
    return overrides.length > 0 ? { markdownOverrides: overrides } : {};
  }

  /**
   * The lines of a tool renderer's component as the tool card shows them. The card prints the lines
   * as they are, so any escape sequence is removed: the renderer is given a stub theme, but the
   * SDK's own helpers (`keyHint`, `getSelectListTheme`) read the global theme, which can color.
   */
  private plainRenderedLines(lines: string[]): string[] {
    return lines.map(stripAnsiControl);
  }

  private tryRenderCall(
    session: AgentSession,
    toolName: string,
    args: unknown,
    toolCallId: string,
    sessionId: string,
    durationMs: number | undefined,
  ): string[] | undefined {
    const def = session.getToolDefinition(toolName);
    if (!def?.renderCall) return undefined;
    try {
      const component = (def.renderCall as Function)(args, createStubTheme(), {
        args,
        toolCallId,
        invalidate: () => {},
        lastComponent: undefined,
        state: {},
        cwd: "",
        executionStarted: false,
        argsComplete: true,
        isPartial: false,
        expanded: true,
        showImages: false,
        isError: false,
        durationMs,
        outputPad: session.settingsManager.getOutputPad(),
        keyText,
        keyHint,
      } satisfies ToolRenderCallContext);
      return this.plainRenderedLines(component.render(this.representativeViewportWidth(sessionId)));
    } catch {
      return undefined;
    }
  }

  /**
   * A codemode card keeps its script, output and `Took` line, but not the list of calls: the
   * nested block under the card draws every call (webview/nested-calls.ts), so the same call
   * would show twice. Another tool's result, and a codemode result whose `details.calls` is not an
   * array, pass through as they are.
   */
  private static withoutCodemodeCallList(toolName: string, result: unknown): unknown {
    if (toolName !== "codemode" || result === null || typeof result !== "object") return result;
    const details = (result as { details?: unknown }).details;
    if (details === null || typeof details !== "object") return result;
    if (!Array.isArray((details as { calls?: unknown }).calls)) return result;
    return { ...(result as object), details: { ...(details as object), calls: [] } };
  }

  private tryRenderResult(
    session: AgentSession,
    toolName: string,
    result: unknown,
    isError: boolean,
    toolCallId: string,
    args: unknown,
    sessionId: string,
    durationMs: number | undefined,
  ): string[] | undefined {
    const def = session.getToolDefinition(toolName);
    if (!def?.renderResult) return undefined;
    try {
      const component = (def.renderResult as Function)(
        result,
        { expanded: true, isPartial: false },
        createStubTheme(),
        {
          args,
          toolCallId,
          invalidate: () => {},
          lastComponent: undefined,
          state: {},
          cwd: "",
          executionStarted: true,
          argsComplete: true,
          isPartial: false,
          expanded: true,
          showImages: false,
          isError,
          durationMs,
          outputPad: session.settingsManager.getOutputPad(),
          keyText,
          keyHint,
        } satisfies ToolRenderResultContext,
      );
      return this.plainRenderedLines(component.render(this.representativeViewportWidth(sessionId)));
    } catch {
      return undefined;
    }
  }

  protected modelRuntime: ModelRuntime | undefined;

  /** Which main session's services registered which virtual models on `modelRuntime`. */
  private virtualModelLedger: VirtualModelLedger | undefined;

  protected modelRegistry: ModelRegistry | undefined;

  /** In-flight promise for ensureSession — dedup concurrent calls. */
  private ensureSessionPromise?: Promise<void>;

  private servicesConfigGeneration = 0;

  /** Each main session's own services (`createMainSession`), by session. */
  private readonly sessionOwners = new WeakMap<AgentSession, SessionServicesOwner>();

  /**
   * Shows what the services builds of the main sessions report (`createMainSession`), each
   * diagnostic once until the next `/reload` forgets it.
   */
  private readonly diagnosticAnnouncer = new DiagnosticAnnouncer((level, message) =>
    platform().ui.notify(level, message),
  );

  /** Closes of main sessions not settled yet (`closeMainSession`), which `closeAllSessions` waits for. */
  private readonly pendingSessionCloses = new Set<Promise<void>>();

  /**
   * Main sessions being created (`createMainSession`), each until its creation settles: what
   * `closeAllSessions` waits for, at most `sessionCreationWaitMs`, before it returns.
   */
  private readonly pendingSessionCreations = new Set<Promise<void>>();

  private sessionCreationWaitMs = 2_000;

  /**
   * How long `closeAllSessions` waits for the credential writes in progress on the sessions'
   * runtimes (`ModelRuntime.settleCredentialWrites`), counted from its start: no longer than it
   * waits for a creation.
   */
  private credentialWriteWaitMs = 2_000;

  /**
   * Set by `closeAllSessions` (deactivate): a creation that starts later throws, and one that
   * finishes later closes its session (reason `quit`) and throws.
   */
  private closingAllSessions = false;

  /**
   * The chain every operation that changes the services config or regenerates sessions on it
   * runs on, one at a time (`runServicesOp`): `/reload`, a trust change, a primary-root switch or
   * re-anchor, and the regeneration of a tab that was busy.
   */
  private servicesOps: Promise<void> = Promise.resolve();

  /**
   * claude-agent-sdk Web tools of the main sessions (web-tools-host.ts): one handle per
   * services build, a record per created session. Every main-session creation goes
   * through `createSessionFromServices`.
   */
  protected readonly webTools = new StudioWebTools();

  /** Sink for taskflow's per-hook trace, wired from extension.ts like
   * onUndeliveredFault so the provider does not import the output-channel UI. */
  taskflowLog: ((level: "info" | "warn" | "error", message: string) => void) | undefined;

  /** Subagent tool (shared across sessions). */
  private subagentTool: ReturnType<typeof createSubagentTool> | undefined;
  /**
   * The run manager the subagent tool is built with. A background run is listed under its parent
   * session's id, so one manager serves every open session; `routed` is the view the tool gets,
   * which sends a finished run's result to the parent session that started it. A tool rebuild
   * (a new tab, `/reload`, a toggle) keeps it as long as the limits it was built with are the same,
   * so a running run keeps its `runId`.
   */
  private childRuns:
    | { routed: ChildRunManager; timeoutSeconds: number; stopGraceSeconds: number }
    | undefined;
  /**
   * Every run manager built so far. A manager cannot change its limits, so new limits mean a new
   * manager; a session that is open keeps the tool (and manager) it was created with, so its runs
   * must still be stopped when it shuts down.
   */
  private readonly childRunManagers = new Set<ChildRunManager>();
  /** What the current subagent tool was built with; `undefined` before the first build. */
  private builtDelegationInputs: DelegationInputs | undefined;
  private readonly delegationContract = new DelegationContract((env) => {
    const session = this.sessionTabRegistry?.sessionRegistry.get(env.sessionId)?.session;
    return readDelegationPolicy(
      env,
      session
        ? { nativeAvailable: session.getCallableToolNames().includes("subagent") }
        : undefined,
      this.builtDelegationInputs,
    );
  });
  /**
   * The child-services cache every subagent tool instance gets. An open session keeps the
   * instance it was created with across a /reload, so a cache per instance would hand its
   * children the bundles (and settings) built before the reload. `buildSubagentTool` empties
   * this one instead, as the pi CLI clears its cache on `session_start`, and never closes it. A
   * bundle that leaves it is retired in child-session-core's registry, so the window's shutdown
   * (`closeAllSessions`, through `childServicesCredentialWaits`) and the extensions' `quit`
   * drain still wait for its runtime's credential writes. A bundle is taken from this cache with
   * `lease: true`, which the subagent tool passes.
   */
  private readonly subagentServicesCache = new ChildServicesCache();

  /**
   * Third-party extensions the main session loads (settings `packages`, top-level
   * local), re-resolved on every services build so child sessions inherit them.
   */
  private inheritedChildEntries: ExtensionCatalogEntry[] = [];

  /** Last announced child-session profile error set; null when the settings are valid. */
  private lastChildSessionProfileError: string | null = null;

  /** Last invalid stop-grace value announced; reset after a valid read. */
  private lastChildSessionGraceError: string | null = null;

  /** Last invalid delegation-deadline value announced; reset after a valid read. */
  private lastChildSessionTimeoutError: string | null = null;

  /** Last announced explicit-model-channel error set; null when the setting is valid. */
  private lastExplicitModelError: string | null = null;

  /**
   * Owns the project selector (index parse, selection, per-session restore).
   * Reaches this provider only through the injected `ProjectSelectorHost`.
   */
  // Assigned by the host's constructor, like sessionTabRegistry.
  protected projectSelector!: ProjectSelector;

  /**
   * Give the extensions of `source` — the session a replacement leaves — the chance to cancel it
   * (`session_before_switch` / `session_before_fork`), as upstream's AgentSessionRuntime does before
   * it tears the current session down. pi-studio keeps every tab alive and has no runtime to do it, so
   * each entry point that replaces a session calls this on the runner of the session it came from.
   * Moving focus to a tab that is already open (a tab click, a resume of an open tab) is not a
   * replacement and does not call it. Returns false when a handler cancelled.
   */
  protected async confirmSessionReplacement(
    source: AgentSession | undefined,
    event: SessionBeforeSwitchEvent | SessionBeforeForkEvent,
  ): Promise<boolean> {
    const runner = source?.extensionRunner;
    if (!runner?.hasHandlers(event.type)) return true;
    const result = await runner.emit(event);
    return result?.cancel !== true;
  }

  /** The `session_start` event of a session opened by a resume or an import, replacing `leaving`. */
  protected resumeStartEvent(leaving: AgentSession | undefined): SessionStartEvent {
    return {
      type: "session_start",
      reason: "resume",
      previousSessionFile: leaving?.sessionFile,
    };
  }

  async newSession(options?: {
    parentSession?: string;
    setup?: (sessionManager: SessionManager) => Promise<void>;
    withSession?: NewSessionWithSession;
    origin?: SurfaceId;
    from?: AgentSession;
    followOrigin?: boolean;
  }): Promise<{ cancelled: boolean }> {
    if (!this.servicesConfig) return { cancelled: false };

    // Inherit the model / thinking level of the session the command came from (the active
    // session when it has no origin) so a new tab (and handoff-created sessions) open with the
    // same model instead of falling back to the registry default. Captured before any switch.
    const source = options?.from ?? this.resolveCommandSession(options?.origin);
    if (!this.newSessionAllowed(options, source)) return { cancelled: true };
    const prevModel = source?.model;
    const prevThinkingLevel = source?.thinkingLevel;
    // A new session that replaces one lets that session's extensions cancel it; none to replace
    // (the last tab closed) is a plain start.
    if (
      source &&
      !(await this.confirmSessionReplacement(source, {
        type: "session_before_switch",
        reason: "new",
      }))
    ) {
      return { cancelled: true };
    }
    const follow = options?.followOrigin ? this.captureFollowOrigin(options.origin) : undefined;

    this.sessionTabRegistry.saveSettingsToCurrentTab();

    const sm = SessionManager.create(this.sessionCwd, this.sharedHost?.sessionsDir);
    if (options?.setup) await options.setup(sm);
    // Only a session a handoff started takes over the binding; a new tab, /new and the session
    // /remove opens start unbound.
    if (source && startedByHandoff(sm.getEntries())) {
      inheritWorktreeBinding(source.sessionManager, sm);
    }
    const { session } = await this.createMainSessionQueued({
      sessionManager: sm,
      model: prevModel,
      thinkingLevel: prevThinkingLevel,
      ...(source
        ? {
            sessionStartEvent: {
              type: "session_start" as const,
              reason: "new" as const,
              previousSessionFile: source.sessionFile,
            },
          }
        : {}),
    });

    this.placeNewSession(session, source);
    follow?.(session);
    if (options?.withSession)
      await this.finishSessionReplacement(source, session, options.withSession);
    return { cancelled: false };
  }

  /**
   * The tail of `newSession` for a caller that passed `withSession`, which upstream runs only after
   * the replaced session has shut down. The faces that showed `previous` move to `next` and are
   * repainted, then the tab of `previous` is retired and `previous` is closed with reason `new`
   * (`session_shutdown` with `next`'s file as `targetSessionFile`, dispose, Web tools release) and
   * awaited, then `withSession` gets the context bound to `next`. A `withSession` that throws
   * rejects the `newSession` call, as upstream. Without `previous` (the last tab was closed) there
   * is nothing to move or close. A host whose `placeNewSession` replaces the tab but keeps
   * `previous` registered (the web host retires it once idle) leaves `closeReplacedTab` nothing to
   * close, so `previous` is closed through its registry entry (`closeReplacedEntry`, same reason and
   * wait) and `withSession` still runs only after the shutdown. When `previous` is still registered
   * after that (it became the active session again meanwhile), `withSession` is skipped with a
   * warning rather than run before the shutdown.
   */
  protected async finishSessionReplacement(
    previous: AgentSession | undefined,
    next: AgentSession,
    withSession: NewSessionWithSession,
  ): Promise<void> {
    if (previous && previous.sessionId !== next.sessionId) {
      const previousId = previous.sessionId;
      const nextId = next.sessionId;
      const hadFaces =
        this.editorSurfaceBySession.has(previousId) ||
        (this.browserSurfacesBySession.get(previousId)?.size ?? 0) > 0;
      const outgoing = this.sessionTabRegistry.sessionRegistry.get(previousId)?.uiCache;
      this.retargetSurface(previousId, nextId);
      this.retargetBrowserSurfaces(previousId, nextId);
      const target: PostTarget = { to: "session", sessionId: nextId };
      this.clearExtensionUiState(outgoing, target);
      this.replayExtensionUiState(target);
      this.pushState(target, nextId);
      this.pushMessages(target, nextId);
      this.pushSystemPrompt(target, nextId);
      if (hadFaces) this.projectSelector.restoreProjectFromState(nextId, target);
      this.syncSurfaceTitles();
      await this.sessionTabRegistry.closeReplacedTab(previousId, next.sessionFile);
      if (this.sessionTabRegistry.sessionRegistry.has(previousId)) {
        await this.sessionTabRegistry.closeReplacedEntry(previousId, next.sessionFile);
      }
      if (this.sessionTabRegistry.sessionRegistry.has(previousId)) {
        console.warn(
          "[pi-studio] newSession: withSession was not called because the host kept the calling session open.",
        );
        return;
      }
    }
    await withSession(next.createReplacedSessionContext());
  }

  /**
   * Whether a new session may start now. The user's `/new` passes its `origin`; an extension's
   * ctx.newSession and the last-tab regeneration do not. The extension always allows it.
   */
  protected newSessionAllowed(
    _options: { origin?: SurfaceId; followOrigin?: boolean } | undefined,
    _source: AgentSession | undefined,
  ): boolean {
    return true;
  }

  /**
   * Put a freshly created session in front. The extension opens it in a new tab: the registry
   * factory owns tab + entry creation, uiContext bind, and activation (Phase 5), and `/new` tabs
   * start with an empty sessionPath (never-persisted).
   */
  protected placeNewSession(session: AgentSession, _previous: AgentSession | undefined): void {
    this.sessionTabRegistry.registerNewTab(session, { sessionPath: "" });
  }

  /**
   * For a command typed in the surface `origin` that ends by making a NEW session active (`/new`,
   * `/fork`): capture, before the switch, what the follow tail needs — the origin's entry (only when
   * the origin is an editor surface) and its ext-UI cache — and return the function that runs the tail
   * once the new session is active. The editor surface then shows and owns the new session, as after
   * `/resume` and `/import`; a sidebar origin already shows the active session, so the tail is a no-op.
   * A browser page that sent the command follows the same way, that page alone.
   */
  protected captureFollowOrigin(origin: SurfaceId | undefined): (target: AgentSession) => void {
    const surface = origin === undefined ? undefined : this.surfaces.get(origin);
    const entry = origin !== undefined && surface ? this.originEntry(origin) : undefined;
    const from = surface?.kind === "editor" ? entry : undefined;
    const outgoing = entry?.uiCache;
    const browserFace = this.browserFaceOf(origin);
    return (target) => this.followOriginAndRepaint(from, outgoing, target, false, browserFace);
  }

  async compactSession(instructions?: string, origin?: SurfaceId): Promise<void> {
    const session = this.resolveCommandSession(origin);
    if (!session) {
      platform().ui.notify("warning", "Compact: no active session");
      return;
    }
    if ((session as any).isCompacting) {
      platform().ui.notify("info", "Compaction is already in progress.");
      return;
    }
    platform().ui.setStatusMessage("Compacting session...", 30000);
    try {
      const result = (await session.compact(instructions)) as
        | { tokensBefore?: number; summary?: string }
        | undefined;
      const shown: PostTarget = { to: "session", sessionId: session.sessionId };
      this.pushMessages(shown, session.sessionId);
      this.pushState(shown, session.sessionId);
      const beforeStr = result?.tokensBefore
        ? `${Math.round(result.tokensBefore / 100) / 10}k → `
        : "";
      platform().ui.setStatusMessage("", 1);
      platform().ui.notify("info", `Compaction completed (${beforeStr}summary added to timeline).`);
    } catch (e) {
      platform().ui.setStatusMessage("", 1);
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === "Already compacted") {
        platform().ui.notify(
          "info",
          "Already compacted: nothing new to compact since the last compaction. Continue using the session and try /compact later.",
        );
        return;
      }
      if (msg.startsWith("Nothing to compact")) {
        platform().ui.notify("info", msg);
        return;
      }
      if (msg.includes("'signal'")) {
        platform().ui.notify(
          "warning",
          "Compact failed: concurrent compaction detected. Wait a moment and try again.",
        );
        return;
      }
      platform().ui.notify("warning", `Compact failed: ${msg}`);
    }
  }

  async showSessionStats(origin?: SurfaceId): Promise<void> {
    const session = this.resolveCommandSession(origin);
    if (!session) return;
    const stats = (session as any).getSessionStats() as {
      sessionFile?: string;
      sessionId: string;
      userMessages: number;
      assistantMessages: number;
      toolCalls: number;
      toolResults: number;
      totalMessages: number;
      tokens: { input: number; output: number; cacheRead: number; total: number };
      cost: number;
    };
    const model = session.model
      ? `${(session.model as any).provider}/${(session.model as any).id}`
      : "none";
    const fmt = (n: number) => n.toLocaleString("en-US");
    const lines = [
      `File: ${stats.sessionFile ?? "(in-memory)"}`,
      `ID: ${stats.sessionId}`,
      "",
      `Model      ${model}`,
      `Thinking   ${session.thinkingLevel}`,
      `Streaming  ${session.isStreaming}`,
      "",
      "Messages",
      `User: ${stats.userMessages}`,
      `Assistant: ${stats.assistantMessages}`,
      `Tool Calls: ${stats.toolCalls}`,
      `Tool Results: ${stats.toolResults}`,
      `Total: ${stats.totalMessages}`,
      "",
      "Tokens",
      `Input: ${fmt(stats.tokens.input)}`,
      `Output: ${fmt(stats.tokens.output)}`,
      `Cache Read: ${fmt(stats.tokens.cacheRead)}`,
      `Total: ${fmt(stats.tokens.total)}`,
      "",
      "Cost",
      `Total: ${stats.cost.toFixed(4)}`,
      ...costBreakdownLines(
        session.sessionManager.getEntries(),
        { cost: stats.cost, tokens: stats.tokens.total },
        model,
      ),
    ];
    const reply = this.commandReplyTarget(origin, session);
    this.postEvent(reply, {
      kind: "info",
      title: "Session Info",
      body: lines.join("\n"),
      copyText: lines.join("\n"),
    } as any);
  }

  async resumeSession(): Promise<void> {
    await this.showSessionQuickPick();
  }

  /**
   * Open the session whose id is `sessionId` in the chat. `confirmOpen` is for a caller that does
   * not act for the user (a link from outside VS Code): it is asked, after the busy check and only
   * for a session that exists, and a `false` leaves everything as it is. The resume checks the
   * busy state again, so a session that became busy while the question was open is not replaced.
   */
  async openSessionById(
    sessionId: string,
    confirmOpen?: (session: SessionInfo) => Promise<boolean>,
  ): Promise<void> {
    if (!this.servicesConfig) return;
    if (this.isSessionBusy(this.session)) {
      platform().ui.notify("warning", "Cannot switch session while streaming is in progress.");
      return;
    }
    const cwd = resolveWorkspaceCwd(this.sessionCwd);
    const sessions = await this.listHostSessions(cwd);
    const match = sessions.find((s) => s.id === sessionId);
    if (!match) {
      platform().ui.notify("warning", `Session not found: ${sessionId.slice(0, 8)}…`);
      return;
    }
    if (confirmOpen && !(await confirmOpen(match))) return;
    await this.resumeSessionFile(match.path);
  }

  /** Set a display name for the current session. If `name` is provided, skip the input dialog. */
  async nameSession(name?: string, origin?: SurfaceId): Promise<void> {
    const session = this.resolveCommandSession(origin);
    if (!session) return;
    let resolved = name?.trim();
    if (resolved === undefined || resolved === "") {
      const input = await this.inputViaWebView(
        "Session Name",
        "Enter a name for this session",
        undefined,
        undefined,
        undefined,
        session.sessionId,
      );
      if (input === null) return; // cancelled
      resolved = input.trim();
    }
    session.setSessionName(resolved);
    this.pushState({ to: "session", sessionId: session.sessionId }, session.sessionId);
    // Keep an open dashboard list in sync (parity with tab rename): only when the
    // session already has a file on disk — an unpersisted session has no dashboard
    // row to update, and its name flushes with the first message.
    const sessionFile = session.sessionFile;
    if (sessionFile && nodeFs.existsSync(sessionFile)) {
      this.onSessionRenamed(sessionFile, resolved);
    }
  }

  /**
   * Reload extensions, settings, and prompts of a session: the active tab's (`/reload`, the
   * command, the reload button), or the one whose extension called `ctx.reload()`. The session
   * is named by its id when the call is made and looked up when the reload runs, after the
   * services operations queued before it (`runServicesOp`).
   */
  async reloadSession(sessionId = this.sessionTabRegistry.activeSessionId): Promise<void> {
    if (sessionId === undefined) return;
    await this.runServicesOp(() => this.reloadSessionNow(sessionId));
  }

  /**
   * Activate the names `defaultTools` added since each open main session last had it applied, in
   * every session of the registry (the sidebar, editor and browser tabs), after the services
   * operations queued before it. Each session resolves `defaultTools` with its own
   * SettingsManager. Returns the names that became active in at least one session, which is not
   * the names asked for: one the session does not register is not in it.
   */
  applyDefaultToolsToOpenSessions(): Promise<string[]> {
    return this.runServicesOp(async () =>
      applyAddedDefaultToolsToAll(
        [...this.sessionTabRegistry.sessionRegistry.values()].map((entry) => entry.session),
      ),
    );
  }

  /**
   * Run `op` after every services operation queued before it, so two never interleave across
   * their awaits. Resolves or rejects with `op`'s own outcome; a rejection does not stop the
   * operations queued after it. An op must not wait for another queued op. Main-session creation
   * outside an op runs on it too (`createMainSessionQueued`).
   */
  protected runServicesOp<T>(op: () => Promise<T>): Promise<T> {
    const run = this.servicesOps.then(op);
    this.servicesOps = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * `createMainSession` as a services operation, for the callers outside one: a new tab, fork,
   * import, and the registry's resume, cold tab switch and hydrate. The session is created after
   * the reloads, regenerations and config refreshes queued before it, on the config they leave,
   * so its services build never overlaps theirs (the virtual-model ledger's scopes). A creation
   * queued behind a long reload waits for it. The regenerations, which run inside an operation,
   * call `createMainSession` directly (an op that waits for a queued op never resumes), and so
   * does startup, which builds the first config itself before any operation can refresh one.
   */
  protected createMainSessionQueued(
    opts: Omit<Parameters<typeof createAgentSessionFromServices>[0], "customTools" | "services">,
  ): Promise<Awaited<ReturnType<typeof createAgentSessionFromServices>>> {
    return this.runServicesOp(() => this.createMainSession(opts));
  }

  private async reloadSessionNow(sessionId: string): Promise<void> {
    const session = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session;
    if (!session) return;
    // Guard the whole reload, not just the services-regen branch below: SDK
    // AgentSession.reload() emits session_shutdown and invalidates the extension
    // runner without aborting or waiting for the in-flight tool batch, so a reload
    // mid-turn turns pending tool results into extension-guard or stale-ctx throws.
    // Same stance (and wording) as the pi CLI's /reload and the sibling controllers.
    if (session.isStreaming) {
      platform().ui.notify("warning", "Wait for the current response to finish before reloading.");
      return;
    }
    if (session.isCompacting) {
      platform().ui.notify("warning", "Wait for compaction to finish before reloading.");
      return;
    }
    // A reload starts the reporting over: a diagnostic that is still there is shown again by the
    // next services build.
    this.diagnosticAnnouncer.forget();
    // The Claude Agent SDK manager of the VS Code extension tries again if its last attempt failed
    // or was switched off. The separate web host registers none, and a shared host never asks.
    if (!this.sharedHost) noteReload();
    try {
      // If a `pi.enable*` toggle changed since this session's services were built, the
      // factory list baked into them is stale. Rebuild the config and regenerate the
      // session services-direct so the new factory set applies on /reload (Method B), and
      // with it every other loaded tab built with other toggles (D3); a busy one follows
      // once it settles. The baseline is the session's own build, not the window's latest:
      // a tab built before a change another tab already applied still picks it up here.
      const prev = this.toggleSnapshotOf(session);
      // The snapshot carries the trust.json decision too (TRUST_DECISION_SNAPSHOT_KEY): it
      // can change out of band (pi CLI /trust writes the shared trust.json), which no
      // config key reflects (review M2).
      const toggleChanged =
        !!prev && togglesDiffer(prev, snapshotExtensionToggles(this.sessionCwd));
      // A hand edit of pi's markdown.showLinkUrls (or a change from the pi CLI) is read again by
      // the reload below; compared after it to send the faces the new value.
      const linkUrlsBefore = this.settingsManager?.getShowLinkUrls?.();
      // The regeneration below builds the session on new services, which loads every resource
      // again; a plain reload of it first would only load its extensions (and start its MCP
      // servers) once more before they are shut down.
      if (!toggleChanged) {
        await this.reloadDroppingStaleVirtualModels(session);
        this.dropProvidersOfExcludedBuiltins(session);
      }
      // /reload calls resetApiProviders() (SDK), which clears the bundle-side (graph1)
      // pi-ai registry of bridged providers; re-bridge so bundled code that calls the global
      // complete()/stream() keeps resolving dynamic providers (e.g. claude-agent-sdk).
      // Idempotent-skip no longer applies because the registry was just cleared; the fresh
      // graph2 closure is copied (fixes G1/G2). See provider-bridge.ts and docs/child-sessions.md.
      resetBridgeWarn();
      if (this.modelRuntime) {
        const bridged = bridgeDynamicProviders(this.modelRuntime);
        if (bridged.length > 0) {
          console.log("[provider-bridge] re-bridged apis after /reload:", bridged);
        }
      }
      let shownId = sessionId;
      if (toggleChanged) {
        await this.rebuildSessionServices();
        const { regenerated } = await this.regenerateOutdatedSessions(
          sessionId,
          "Extension toggle changed — a tab that is still busy applies it when its response finishes.",
        );
        shownId = regenerated.get(sessionId) ?? sessionId;
        const rebuilt = this.sessionTabRegistry.sessionRegistry.get(shownId)?.session;
        if (rebuilt) this.dropProvidersOfExcludedBuiltins(rebuilt);
      }
      // S5 (specs/subagent-catalog-rebuild.md decision5): a plain /reload with no
      // toggle/trust diff still re-evaluates the subagent tool, so agent-file
      // additions/removals under .pi/agents/ or ~/.pi/agent/agents/ are picked up.
      // A toggle-triggered rebuild already constructed this tool for the active
      // session; rebuilding it again would duplicate invalid-profile notifications.
      if (!toggleChanged) {
        await this.resolveInheritedChildEntries(this.sessionCwd, this.settingsManager);
        this.subagentTool = this.buildSubagentTool(
          this.sessionCwd,
          prev?.[TRUST_DECISION_SNAPSHOT_KEY] === true,
        );
        // A toggle-triggered rebuild checked the access rules already (rebuildSessionServices).
        await this.refreshAccessRules();
      }
      // The names `defaultTools` added that the SDK's own reload did not see, because this session's
      // settings were reloaded outside it. The tab shown now: the regenerated session after a
      // toggle change, which already had them applied, or this one when it was left for later.
      const reloaded = this.sessionTabRegistry.sessionRegistry.get(shownId)?.session;
      if (reloaded) applyAddedDefaultTools(reloaded);
      platform().ui.notify("info", "Session reloaded");
      this.pushState({ to: "sessionIfShown", sessionId: shownId }, shownId);
      this.pushCommandList({ to: "sessionIfShown", sessionId: shownId }, shownId);
      // The roleMode/taskflow toggles apply here (Method B), and ui_config is what tells the
      // faces' mode and project selectors; it is not sent again anywhere else on a change. It also
      // carries pi's markdown.showLinkUrls, which the reload may have read anew.
      const linkUrlsChanged = this.settingsManager?.getShowLinkUrls?.() !== linkUrlsBefore;
      if (toggleChanged || linkUrlsChanged) this.pushUiConfig({ to: "allSurfaces" });
    } catch (e) {
      platform().ui.notify("error", `Reload failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * `session.reload()` and a services rebuild leave the providers an extension registered on the
   * shared ModelRuntime in place, also when the extension no longer loads. After the session's
   * extensions were loaded again, remove the provider of the built-in extension settings.json
   * `extensions` now leaves out (`dropProviderOfExcludedLlama`). Only `llama.cpp` is handled: the
   * other built-in extensions register no provider, and `pi-claude-agent-sdk` is removed by
   * `refreshServicesConfig`. The ModelRuntime is shared by every tab of the window, so a tab not
   * reloaded yet loses the provider too, as it does the virtual models a reload drops. The
   * removed models' rows leave the model picker, which would keep them as "unavailable now".
   */
  private dropProvidersOfExcludedBuiltins(session: AgentSession): void {
    if (!this.modelRegistry) return;
    this.authModelController.forgetVirtualModels(
      dropProviderOfExcludedLlama(this.modelRegistry, session.extensionRunner.getExtensionPaths()),
    );
  }

  /**
   * `session.reload()` re-runs the session's own extensions on the shared ModelRuntime, which
   * replaces the virtual models they register again but removes none: a model of an extension
   * that no longer registers it would stay selectable, its old route still answering. After the
   * reload, remove the models this session's services registered before and did not register
   * again, unless another live session's services registered them too (`VirtualModelLedger`).
   * The ones registered again are never removed, so a tab that uses one is not left without it
   * while the reload runs. Nothing is removed when the reload throws.
   */
  private async reloadDroppingStaleVirtualModels(session: AgentSession): Promise<void> {
    const owner = this.sessionOwners.get(session);
    const ledger = this.virtualModelLedger;
    if (!owner || !ledger) {
      await session.reload();
      return;
    }
    this.authModelController.forgetVirtualModels(
      await ledger.reload(owner, () => session.reload()),
    );
  }

  /**
   * How `/remove` leaves the session it runs in. `undefined` (this default, the web host)
   * keeps the extension's own leave, `ctx.newSession({ withSession })`. Called while the main
   * extension factories are built, which may be during construction: an override returns a closure
   * and reads no instance field until the closure runs.
   */
  protected removeLeave(): LeaveSession | undefined {
    return undefined;
  }

  /**
   * Leave the session `ctx` belongs to by closing its tab the way the tab "×" does
   * (`closeTabAndWait`: the next tab is chosen by the same rule), then run `afterLeave` with
   * `notify` once the session's close has finished. `{ cancelled: true }`, without `afterLeave`,
   * when the tab was not closed (no tab, or no registry entry). A failure of the switch to the next
   * tab, raised after the close started, does not stop the deletion: it is reported through
   * `notify` as a warning first. Rejects, with the session not closed, only when the teardown
   * throws before the close started.
   */
  protected async leaveByClosingTab(
    ctx: Parameters<LeaveSession>[0],
    afterLeave: AfterLeave,
    notify: RemovalNotify,
  ): Promise<{ cancelled: boolean }> {
    const sessionId = ctx.sessionManager.getSessionId();
    // `ctx` is not used past this point: the close makes its getters throw.
    const result = await this.sessionTabRegistry.closeTabAndWait(sessionId);
    if (!result.closed) return { cancelled: true };
    if ("switchError" in result) {
      const e = result.switchError;
      notify(
        `pi-studio: The session was closed, but switching to the next tab failed: ${e instanceof Error ? e.message : String(e)}`,
        "warning",
      );
    }
    await afterLeave(notify);
    return { cancelled: false };
  }

  /**
   * Build the MAIN session's `extensionFactories` with the WebView-backed UI
   * callbacks: the enabled plain factories, then the upstream built-in entries.
   * Extracted from the bootstrap createRuntime closure so it can be
   * reused when rebuilding services after an extension-toggle change (Method B / D-X3).
   * Both construction sites pass the result together with `getBuiltinExtensionLoaderOptions()`.
   */
  private logSharedDialogRefusal(sessionId: string, origin: string, title: string): void {
    console.warn("[shared-host] refused dialog %s", JSON.stringify({ sessionId, origin, title }));
  }

  private buildMainExtensionFactories(
    projectTrusted: boolean | undefined,
    webToolsHandle: StudioWebToolsHandle,
  ): InlineExtension[] {
    const extensionDialog = (kind: string, title: string, open: () => Promise<string | null>) => {
      if (!this.sharedHost) return open();
      this.logSharedDialogRefusal(this.session?.sessionId ?? "-", kind, title);
      return Promise.resolve(null);
    };
    const confirmFn = (msg: string, btns: string[]) =>
      extensionDialog("factory.confirm", msg, () => this.confirmViaWebView(msg, btns));
    const inputFn = (msg: string, placeholder?: string) =>
      extensionDialog("factory.input", msg, () => this.inputViaWebView(msg, placeholder));
    const selectFn = (
      pid: string,
      title: string,
      items: { id: string; label: string; description?: string }[],
    ) => extensionDialog("factory.select", title, () => this.selectViaWebView(pid, title, items));
    const factories = getEnabledExtensionFactories(
      confirmFn,
      inputFn,
      selectFn,
      (toolName, args, toolCallId, sessionId) =>
        this.checkpointManager.maybeCreateAutoCheckpointForTool(
          toolName,
          args,
          toolCallId,
          sessionId,
        ),
      this.extensionPath,
      this.globalStoragePath(),
      (sessionId) => this.sessionSystemPrompts.get(sessionId) ?? null,
      (project: string, sessionId: string) =>
        this.projectSelector.applyResolvedProject(sessionId, project),
      this.sessionCwd,
      projectTrusted,
      // Read lazily at factory-construction time, not captured here: both call
      // sites run applyVscodeSettings(settingsManager) BEFORE reaching
      // buildMainExtensionFactories (:1442 and :3539), so by the time a factory
      // asks, this.settingsManager holds the value bash.ts will actually use.
      () => this.settingsManager?.getShellPath(),
      // Shared with the subagent tool. Resolving here rather than inside
      // skill-fork keeps one parse and one notification per build, and keeps
      // skill-fork's access to the profiles independent of pi.subagent.enabled.
      this.resolveChildSessionProfiles().profiles,
      (level, message) => this.taskflowLog?.(level, message),
      this.resolveChildSessionStopGraceSeconds(),
      () => this.inheritedChildEntries,
      {
        handle: webToolsHandle,
        gateBySessionManager: (sessionManager) =>
          this.webTools.gateBySessionManager(sessionManager),
      },
      (sessionId, text) => this.startUsageLimitResume(sessionId, text),
      (sessionId, scheduled) => this.setResumeScheduled(sessionId, scheduled),
      (request) => this.askUserViaWebView(request),
      this.worktreeBindings,
      this.checkpointManager,
      this.removeLeave(),
      this.resolveChildSessionTimeoutSeconds(),
      this.accessRules.effectiveRoots,
      this.sharedHost,
    );
    return [
      ...factories,
      this.childRunsShutdownExtension(),
      ...this.hostExtensionFactories(),
      ...getBuiltinExtensionEntries({ sharedHost: this.sharedHost !== undefined }),
    ];
  }

  /**
   * The extension that stops a main session's background child runs when the session shuts down
   * (quit, close, reload, `/new`, resume, fork), the way the pi CLI's subagent extension does. It is
   * not a toggle: a run started before `pi.subagent.enabled` was turned off still has to stop with its
   * parent. Nothing happens for a session that started no run.
   */
  private childRunsShutdownExtension(): ExtensionFactory {
    return (pi) => {
      pi.on("session_shutdown", async (_event, ctx) => {
        if (this.childRunManagers.size === 0) return;
        let parentKey: string;
        try {
          parentKey = ctx.sessionManager.getSessionId();
        } catch (e) {
          // Stopping every run would also stop the other tabs' runs; the deadline bounds this one.
          console.warn(
            `[pi-studio] child runs not stopped at session shutdown: parent id unavailable (${e instanceof Error ? e.message : String(e)})`,
          );
          return;
        }
        await Promise.all(
          [...this.childRunManagers].map((manager) =>
            manager.stopAll(parentKey, { parentShutdown: true }),
          ),
        );
      });
    };
  }

  /**
   * Where a finished background run's result goes: the open main session whose id is the run's
   * parent key, as a follow-up message. Throws when that session is no longer open, which the run
   * manager records as a failed delivery (the tool also checks the parent is still the same
   * session before it hands the result over).
   */
  private childRunSender(parentKey: string): PiSendLike {
    return {
      sendMessage: (message, options) => {
        const session = this.sessionTabRegistry.sessionRegistry.get(parentKey)?.session;
        if (!session) throw new Error(`parent session ${parentKey} is not open`);
        if (!this.systemWriteAllowed(parentKey, "subagent_result")) {
          throw new Error(`the result for ${parentKey} could not be recorded`);
        }
        session
          .sendCustomMessage(message as Parameters<AgentSession["sendCustomMessage"]>[0], options)
          .catch((e) => {
            console.error(
              `[pi-studio] subagent result delivery to ${parentKey} failed: ${e instanceof Error ? e.message : String(e)}`,
            );
          });
      },
    };
  }

  /**
   * A write to `sessionId` that no page sent (a background run's result) is about to be made; false
   * refuses it, and the delivery fails. The extension allows every one; Restricted access records it
   * in its audit first.
   */
  protected systemWriteAllowed(_sessionId: string, _what: "subagent_result"): boolean {
    return true;
  }

  /**
   * Where a subagent child's usage goes: a usage entry on the open main session whose id is
   * `parentKey`. Written straight to its SessionManager (upstream's AgentSession has no public
   * method for it, so no `entry_appended` is emitted) and no pushState: the state sent to the
   * webview carries no cost. A parent that is no longer open is warned about, not thrown, so the
   * child's run result is unaffected.
   */
  private appendChildUsage(record: UsageRecord, parentKey: string): void {
    const session = this.sessionTabRegistry.sessionRegistry.get(parentKey)?.session;
    if (!session) {
      console.warn(
        `[pi-studio] subagent usage not recorded: parent session ${parentKey} is not open`,
      );
      return;
    }
    session.sessionManager.appendUsage(
      record.kind,
      record.provider,
      record.model,
      record.usage,
      record.note,
    );
  }

  /**
   * The run manager for the subagent tool built with these limits. The manager built earlier is
   * kept when the limits are unchanged; otherwise a new one is built for the tools built from now
   * on, and the earlier one keeps serving the tools that hold it.
   */
  private childRunManagerFor(timeoutSeconds: number, stopGraceSeconds: number): ChildRunManager {
    const held = this.childRuns;
    if (
      held &&
      held.timeoutSeconds === timeoutSeconds &&
      held.stopGraceSeconds === stopGraceSeconds
    ) {
      return held.routed;
    }
    const manager = createChildRunManager({ timeoutSeconds, stopGraceSeconds });
    const routed: ChildRunManager = {
      ...manager,
      start: <T>(options: StartChildRunOptions<T>) =>
        manager.start<T>(
          options.deliver
            ? {
                ...options,
                deliver: { ...options.deliver, pi: this.childRunSender(options.parentKey) },
              }
            : options,
        ),
    };
    this.childRunManagers.add(manager);
    this.childRuns = { routed, timeoutSeconds, stopGraceSeconds };
    return routed;
  }

  /**
   * Create a main session on `services` with Studio's customTools (the subagent tool),
   * preparing the claude-agent-sdk Web tools before it exists (web-tools-host.ts). Called
   * only by `createMainSession`, on the session's own services; the caller binds the session
   * afterwards.
   */
  private createSessionFromServices(
    opts: Omit<Parameters<typeof createAgentSessionFromServices>[0], "customTools">,
  ): ReturnType<typeof createAgentSessionFromServices> {
    return this.webTools.createSession({
      services: opts.services,
      sessionManager: opts.sessionManager,
      customTools: [
        createDelegationContractTool(this.delegationContract, "both"),
        ...(this.subagentTool ? [this.subagentTool as any] : []),
      ],
      create: async (customTools) => {
        const created = await createAgentSessionFromServices({
          ...opts,
          customTools,
          ...(this.sharedHost
            ? { excludeTools: ["powershell", ...(opts.excludeTools ?? [])] }
            : {}),
        });
        if (this.sharedHost) {
          const available = new Set(created.session.getAllTools().map((tool) => tool.name));
          const names = created.session.extensionRunner
            .getAllRegisteredTools()
            .map((tool) => tool.definition.name)
            .filter((name) => available.has(name));
          console.info("[shared-host] extension tools: %s", names.sort().join(", ") || "(none)");
        }
        // Before the Web tools are attached and gated and before extensions are bound, so what they
        // set wins over the names added here.
        applyRestoreDefaultTools(created.session);
        recordDefaultToolsBaseline(created.session);
        return created;
      },
    });
  }

  /**
   * Resolve the extensions the main session loads from outside the registration
   * table, for child sessions to inherit. Uses the settings manager the main
   * loader uses (its project-trust value decides which project-scope packages
   * resolve), so an untrusted workspace's project packages are not inherited. A
   * failure leaves children with the table's set only and says so on the console.
   */
  private async resolveInheritedChildEntries(
    cwd: string,
    settingsManager: ReturnType<typeof SettingsManager.create> | undefined,
  ): Promise<void> {
    try {
      this.inheritedChildEntries = await buildInheritedExtensionEntries({
        cwd,
        agentDir: getAgentDir(),
        ...(settingsManager ? { settingsManager } : {}),
      });
    } catch (e) {
      this.inheritedChildEntries = [];
      console.warn(
        `[pi-studio] child sessions will not inherit third-party extensions: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * The settings default model for a new session, when the SDK would not pick it. The SDK's
   * initial-model choice reads the model snapshot without waiting for an availability pass, and
   * `createAgentSessionServices` can return before the pass that sees a provider an extension
   * registered has written the snapshot. The session would then start on the placeholder
   * "unknown" model. The send path asks `checkAuth` for the same reason. Covers only a session
   * with no history and the settings default; any other case is left to the SDK.
   */
  private async resolveDefaultModel(
    sessionManager: SessionManager,
    services: SessionServicesOwner["services"],
  ): Promise<ReturnType<ModelRuntime["getModel"]>> {
    if (sessionManager.buildSessionContext().messages.length > 0) return undefined;
    const { modelRuntime, settingsManager } = services;
    const providerId = settingsManager.getDefaultProvider();
    const modelId = settingsManager.getDefaultModel();
    if (!providerId || !modelId) return undefined;
    const found = modelRuntime.getModel(providerId, modelId);
    if (!found) return undefined;
    try {
      const authed =
        modelRuntime.hasConfiguredAuth(found.provider) ||
        (await modelRuntime.checkAuth(found.provider)) !== undefined;
      return authed ? found : undefined;
    } catch (e) {
      console.warn(
        `[pi-studio] default model auth check failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return undefined;
    }
  }

  /**
   * Create a main session with its own services (`buildOwner` on `config`, by default the
   * current one), tied to it 1:1 (`sessionOwners`). Called inside a services operation or at
   * startup; the other callers go through `createMainSessionQueued`. Every main session is
   * created here: the services are never shared with another session, so its extensions' runtime
   * is its own. The virtual models registered while the services are built and the session is
   * created are recorded for the owner (`VirtualModelLedger`). When the session cannot be
   * created, the owner is closed again. What the services build reported (`models.json` errors,
   * an extension's failed provider registration) is shown once the session exists, apart from
   * the creation: a session that cannot be created fails with its own error only.
   */
  private async createMainSession(
    opts: Omit<Parameters<typeof createAgentSessionFromServices>[0], "customTools" | "services">,
    config: ServicesConfig | undefined = this.servicesConfig,
  ): Promise<Awaited<ReturnType<typeof createAgentSessionFromServices>>> {
    if (!config) throw new Error("session services are not ready");
    const recorded = this.virtualModelLedger?.begin();
    let owner: SessionServicesOwner | undefined;
    let created: Awaited<ReturnType<typeof createAgentSessionFromServices>>;
    // Recorded until it settles, so `closeAllSessions` waits for it (`pendingSessionCreations`).
    let settle!: () => void;
    const creating = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.pendingSessionCreations.add(creating);
    try {
      if (this.closingAllSessions) throw new Error("main sessions are being closed");
      owner = await buildOwner(config, this.mainOwnerDeps(config));
      const model =
        opts.model ?? (await this.resolveDefaultModel(opts.sessionManager, owner.services));
      created = await this.createSessionFromServices({
        ...opts,
        ...(model ? { model } : {}),
        services: owner.services,
      });
    } catch (e) {
      recorded?.(owner);
      if (owner) this.trackSessionClose(owner.close("quit"));
      throw e;
    } finally {
      this.pendingSessionCreations.delete(creating);
      settle();
    }
    recorded?.(owner);
    owner.attach(created.session);
    this.sessionOwners.set(created.session, owner);
    // `closeAllSessions` started while the session was being created: it is closed with the
    // others instead of reaching a tab.
    if (this.closingAllSessions) {
      void this.closeMainSession(created.session, "quit");
      throw new Error("main sessions are being closed");
    }
    this.diagnosticAnnouncer.announce(owner.diagnostics);
    return created;
  }

  /**
   * Close a main session (`SessionServicesOwner.close`): `session_shutdown` to its extensions,
   * unless a replacement already emitted it, then `dispose()`, then the release of its Web tools
   * and of its virtual models. A session not created by `createMainSession` is disposed and its
   * Web tools released. The close is recorded until it settles (`pendingSessionCloses`).
   */
  protected closeMainSession(
    session: AgentSession,
    reason: OwnerCloseReason,
    targetSessionFile?: string,
  ): Promise<void> {
    const owner = this.sessionOwners.get(session);
    if (owner) return this.trackSessionClose(owner.close(reason, targetSessionFile));
    void this.webTools.release(session);
    try {
      (session as any)?.dispose?.();
    } catch {}
    return Promise.resolve();
  }

  /** Records an owner's close in `pendingSessionCloses` until it settles, and returns it. */
  private trackSessionClose(closing: Promise<void>): Promise<void> {
    this.pendingSessionCloses.add(closing);
    const forget = () => this.pendingSessionCloses.delete(closing);
    void closing.then(forget, forget);
    return closing;
  }

  /** The toggles the session's services were built with: the baseline of its reload diff. */
  private toggleSnapshotOf(session: AgentSession): ExtensionToggleSnapshot | undefined {
    return this.sessionOwners.get(session)?.toggleSnapshot;
  }

  /**
   * The toggles a services build on `config` is made with. Its trust value is the config's own
   * trust read, the one the services are built with (read-once invariant).
   */
  private configToggleSnapshot(config: ServicesConfig): ExtensionToggleSnapshot {
    return {
      ...snapshotExtensionToggles(config.cwd),
      [TRUST_DECISION_SNAPSHOT_KEY]: config.projectTrusted,
    };
  }

  /**
   * Whether `session`'s services were built on another cwd (a primary-root switch or re-anchor),
   * or with other toggles or trust, than the current config.
   */
  private builtOnOtherConfig(session: AgentSession): boolean {
    const owner = this.sessionOwners.get(session);
    const config = this.servicesConfig;
    if (!owner || !config) return false;
    return (
      owner.cwd !== config.cwd ||
      togglesDiffer(owner.toggleSnapshot, this.configToggleSnapshot(config))
    );
  }

  /**
   * Refresh the window-level services config from current settings so a changed `pi.enable*`
   * toggle, trust or cwd applies to the services built from now on. The caller regenerates the
   * sessions that must pick it up at once (Method B: `regenerateOutdatedSessions`, or every tab
   * on a cwd change). Runs inside a services operation (`runServicesOp`).
   */
  protected async rebuildSessionServices(): Promise<void> {
    if (!(await this.refreshServicesConfig())) return;
    this.maybeWarnUntrustedProject(this.sessionCwd);
    this.maybeWarnWeakenedToggles();
    await this.refreshAccessRules();
    this.maybeWarnAccessRulesGaps();
  }

  /**
   * The window-level part of a rebuild: re-read trust, re-create the settings manager and
   * the subagent tool against the current sessionCwd, and record the config the next
   * services builds use. Undefined before the first build succeeded.
   */
  private async refreshServicesConfig(): Promise<ServicesConfig | undefined> {
    if (!this.servicesConfig || !this.modelRuntime || !this.modelRegistry || !this.settingsManager)
      return undefined;
    // Read-once invariant (design §2, review L1; C4 extends this to a 4th
    // surface): resolve the trust decision ONCE per services build and thread
    // the same value to Gate D (SettingsManager.projectTrusted — the SDK's own
    // ctx.isProjectTrusted()/resource-loader/package-manager trust checks),
    // Gate B/C (factory table), and Gate A (resolveProjectTrust closure), so a
    // concurrent trust.json write (e.g. pi CLI) cannot make the surfaces disagree.
    const projectTrusted = getProjectTrust(this.sessionCwd);
    // U1: settings are cwd-scoped (SettingsManager.create(cwd) at bootstrap, :2757).
    // Rebuild them against the current sessionCwd so switchPrimaryRoot picks up the
    // new primary root's settings instead of carrying the old cwd's snapshot. The
    // existing toggle-rebuild path also flows through here; when cwd is unchanged
    // this is a harmless re-create of the same settings.
    const settingsManager = this.createHostSettings(this.sessionCwd, projectTrusted);
    this.settingsManager = settingsManager;
    this.applyHostSettings(settingsManager);
    // claudeAgentSdk.enabled gates only factory registration; the provider registered
    // via pi.registerProvider() persists in the shared ModelRegistry across rebuilds.
    // Explicitly unregister when toggled off so pi-claude-agent-sdk/* models stop
    // resolving after /reload (no-op when never registered).
    if (
      !(platform().config.getConfiguration("pi").get<boolean>("claudeAgentSdk.enabled") ?? false)
    ) {
      this.modelRegistry.unregisterProvider("pi-claude-agent-sdk");
    }
    // Rebuild the subagent tool against this same hoisted `projectTrusted` (decision3,
    // specs/subagent-catalog-rebuild.md) — no new trust read. Covers trust changes
    // (/trust, notice) and cwd changes (switchPrimaryRoot, folder-removed re-anchor),
    // both of which regenerate sessions right after this call (S3).
    await this.resolveInheritedChildEntries(this.sessionCwd, settingsManager);
    this.subagentTool = this.buildSubagentTool(this.sessionCwd, projectTrusted);
    const config: ServicesConfig = {
      cwd: this.sessionCwd,
      projectTrusted,
      settingsManager,
      modelRuntime: this.modelRuntime,
      generation: ++this.servicesConfigGeneration,
    };
    this.servicesConfig = config;
    return config;
  }

  /**
   * What `buildOwner` takes from this provider for a main services build on `config`. The
   * snapshot's trust value is the config's own trust read, the one the services are built with:
   * a session built long after the last refresh must still see a trust change made since then
   * as a change on its `/reload`. A closed owner's virtual models are released from the ledger.
   */
  private mainOwnerDeps(config: ServicesConfig): BuildOwnerDeps {
    return {
      webTools: this.webTools,
      extensionFactories: (projectTrusted, handle) =>
        this.buildMainExtensionFactories(projectTrusted, handle),
      loaderOptions: () => ({
        extensionsOverride: dedupeAutoloadedExtensions,
        ...getBuiltinExtensionLoaderOptions(),
      }),
      resourceLoaderReloadOptions: (projectTrusted) =>
        this.projectTrustReloadOptions(projectTrusted),
      snapshotToggles: () => this.configToggleSnapshot(config),
      onClosed: (owner) => {
        const removed = this.virtualModelLedger?.release(owner) ?? [];
        this.authModelController.forgetVirtualModels(removed);
      },
    };
  }

  /**
   * D3: regenerate every loaded tab whose services were built on another cwd, or with other
   * toggles or another trust decision, than the current config (`builtOnOtherConfig`), the
   * invoking tab first; a primary-root switch or re-anchor has no invoking tab. Tabs
   * not loaded yet are built on the current config when they load. A busy tab is left as it is
   * and marked (`deferredRegenerations`); the user is told once with `busyNotice`, and the tab
   * is regenerated after it settles (`regenerateIfDeferred`). The invoking tab counts as busy
   * only while streaming or compacting: an extension's `ctx.reload()` runs inside its command,
   * which a host send keeps counted in `promptsInFlight`. Stops at the first tab whose
   * regeneration fails: the tabs regenerated so far stay on the new services, the failed tab and
   * the rest keep their old sessions, and the error propagates. Runs inside a services operation.
   */
  protected async regenerateOutdatedSessions(
    invokedId: string | undefined,
    busyNotice: string,
  ): Promise<{ regenerated: Map<string, string>; deferred: boolean }> {
    const regenerated = new Map<string, string>();
    let deferred = false;
    if (!this.servicesConfig) return { regenerated, deferred };
    const ids = [...this.sessionTabRegistry.sessionRegistry.keys()];
    if (invokedId !== undefined && ids.includes(invokedId)) {
      ids.splice(ids.indexOf(invokedId), 1);
      ids.unshift(invokedId);
    }
    try {
      for (const id of ids) {
        // Looked up again for each tab: the regenerations before it awaited.
        const session = this.sessionTabRegistry.sessionRegistry.get(id)?.session;
        if (!session || !this.builtOnOtherConfig(session)) continue;
        const busy =
          id === invokedId
            ? session.isStreaming || session.isCompacting
            : this.isRegenerationBlocked(session);
        if (busy) {
          this.deferredRegenerations.add(id);
          deferred = true;
          continue;
        }
        const newId = await this.regenerateSessionWithNewServices(id);
        if (newId !== undefined) regenerated.set(id, newId);
      }
    } finally {
      if (deferred) platform().ui.notify("warning", busyNotice);
    }
    return { regenerated, deferred };
  }

  /**
   * A human's request to change a session's worktree binding (`/worktree`, through the registry
   * the binding extension holds). A session that is answering or compacting (pi's own flags, not
   * `isSessionBusy`: the command that asked is itself a host send) only gets the request marked in
   * `deferredWorktreeBindings`, so the calls and the system prompt of the running turn keep the
   * binding they started with; any other session gets the entry at once. Telling the user is the
   * caller's job.
   */
  protected requestWorktreeBinding(
    sessionId: string,
    data: WorktreeBindingData,
  ): BindingRequestOutcome {
    const session = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session;
    if (!session) return "unavailable";
    if (session.isStreaming || session.isCompacting) {
      this.deferredWorktreeBindings.set(sessionId, data);
      return "deferred";
    }
    this.deferredWorktreeBindings.delete(sessionId);
    session.sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, data);
    this.refreshWorktreeDisplay(sessionId);
    return "written";
  }

  /**
   * The agent's request (`bind_worktree`, through the registry): write the entry now, also while
   * the session is answering (the tool runs inside the turn, and the calls after it in the same
   * assistant message must already run in the new place; spec D3). A human's request still marked
   * in `deferredWorktreeBindings` is the earlier one, so it is dropped (the last request wins, as
   * in section 5). A throw from the write is not caught here: the tool reports it as an error.
   */
  protected bindWorktreeNow(sessionId: string, data: WorktreeBindingData): BindNowOutcome {
    const session = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session;
    if (!session) return "unavailable";
    this.deferredWorktreeBindings.delete(sessionId);
    session.sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, data);
    this.refreshWorktreeDisplay(sessionId);
    return "written";
  }

  /**
   * Where git runs for the checkpoints of session `sessionId`: the bound worktree B, the window's
   * cwd for a session with no binding, or `stopped` when the binding's worktree cannot be used.
   * The registry is asked first; a session it does not know yet (a main session registers at
   * `session_start`, which may come after its first tool call) is read from its own entries, the
   * way the guard reads them, so the two agree on where a tool of that session ran.
   */
  protected checkpointWorkplace(sessionId: string): CheckpointWorkplace {
    let state: BindingState | undefined = this.worktreeBindings.lookup(sessionId);
    if (state === undefined) {
      const sm = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session?.sessionManager;
      if (sm && typeof sm.getEntries === "function") state = resolveBindingState(sm);
    }
    if (state?.kind === "bound") return { kind: "dir", cwd: state.root };
    if (state?.kind === "stopped") return { kind: "stopped", root: state.root };
    return { kind: "dir", cwd: this.sessionCwd };
  }

  /**
   * A turn or a compaction ended (`agent_settled`, `compaction_end`): write the binding marked for
   * this session, unless it is answering or compacting again by now (a compaction in the middle of
   * a run, or a follow-up run); it then stays marked for the next settle.
   */
  protected flushDeferredWorktreeBinding(sessionId: string): void {
    const data = this.deferredWorktreeBindings.get(sessionId);
    if (!data) return;
    const session = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session;
    if (!session) {
      this.deferredWorktreeBindings.delete(sessionId);
      return;
    }
    if (session.isStreaming || session.isCompacting) return;
    this.deferredWorktreeBindings.delete(sessionId);
    try {
      session.sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, data);
      this.refreshWorktreeDisplay(sessionId);
    } catch (e) {
      platform().ui.notify(
        "error",
        `Worktree binding failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * The binding state of any tab's session: the registry first, then the loaded session's own
   * entries (a main session registers at `session_start`, after its first calls), and for a tab
   * whose session is not loaded yet (a restored tab, opened on its first switch) the last binding
   * entry of its session file, read once per file version. `undefined` = no binding is known.
   */
  protected sessionBindingState(sessionId: string): BindingState | undefined {
    const registered = this.worktreeBindings.lookup(sessionId);
    if (registered !== undefined) return registered;
    const session = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session;
    if (session) {
      const sm = session.sessionManager;
      return sm && typeof sm.getEntries === "function" ? resolveBindingState(sm) : undefined;
    }
    const sessionPath = this.sessionTabRegistry.tabs.find(
      (tab) => tab.sessionId === sessionId,
    )?.sessionPath;
    if (!sessionPath) return undefined;
    const data = readSessionFileBinding(sessionPath);
    return data === undefined ? undefined : resolveBindingStateOfData(data);
  }

  /** B for a session that is bound and whose worktree can be used; `undefined` otherwise. */
  protected boundWorktreeRoot(sessionId: string): string | undefined {
    if (!sessionId) return undefined;
    try {
      const state = this.sessionBindingState(sessionId);
      return state?.kind === "bound" ? state.root : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * What `sessionId`'s tab and status bar show of its binding: `undefined` for a session with no
   * binding (a count of redirected calls alone shows nothing).
   */
  protected worktreeDisplay(sessionId: string): WorktreeDisplay | undefined {
    const state = this.sessionBindingState(sessionId);
    const redirects = this.worktreeRedirects.get(sessionId) ?? 0;
    if (state?.kind === "bound") {
      return {
        root: state.root,
        name: nodePath.basename(state.root),
        ...(state.branch ? { branch: state.branch } : {}),
        redirects,
        stopped: false,
      };
    }
    if (state?.kind === "stopped") {
      const root = state.root ?? "";
      return {
        root,
        name: nodePath.basename(root) || "(unknown)",
        redirects,
        stopped: true,
      };
    }
    return undefined;
  }

  /**
   * {@link worktreeDisplay}, remembered as what was sent. Used where the tabs go out with their
   * `bindings`, so a later `session_bindings` (all sessions) does not drop a tab shown only there.
   * Never throws: it runs while the tabs are being sent.
   */
  private recordWorktreeDisplay(sessionId: string): WorktreeDisplay | undefined {
    let display: WorktreeDisplay | undefined;
    try {
      display = this.worktreeDisplay(sessionId);
    } catch (e) {
      console.warn("[chat-host] worktree display failed:", e);
    }
    if (display) this.sentWorktreeDisplays.set(sessionId, display);
    else this.sentWorktreeDisplays.delete(sessionId);
    return display;
  }

  /**
   * Work out the display of each of `sessionIds` again and, when one differs from what was sent,
   * send every session's display (`session_bindings`). Called where an input changes: a binding
   * written, a turn or compaction ended, a call redirected. Never throws: it runs in the session's
   * event subscriber.
   */
  private refreshWorktreeDisplay(...sessionIds: string[]): void {
    try {
      let changed = false;
      for (const id of sessionIds) {
        const display = this.worktreeDisplay(id);
        const before = this.sentWorktreeDisplays.get(id);
        if (display === undefined) {
          if (before !== undefined) {
            this.sentWorktreeDisplays.delete(id);
            changed = true;
          }
          continue;
        }
        if (before === undefined || JSON.stringify(before) !== JSON.stringify(display)) {
          this.sentWorktreeDisplays.set(id, display);
          changed = true;
        }
      }
      if (changed) this.postWorktreeBindings();
    } catch (e) {
      console.warn("[chat-host] worktree display refresh failed:", e);
    }
  }

  private postWorktreeBindings(): void {
    this.postEvent(
      { to: "allSurfaces" },
      { kind: "session_bindings", bindings: Object.fromEntries(this.sentWorktreeDisplays) },
    );
  }

  /** A call of `sessionId` ran in its bound worktree instead (the guard's `tool_result`). */
  private noteWorktreeRedirect(sessionId: string): void {
    this.worktreeRedirects.set(sessionId, (this.worktreeRedirects.get(sessionId) ?? 0) + 1);
    this.refreshWorktreeDisplay(sessionId);
  }

  /** The session is gone: forget its count and its sent display, telling the faces. */
  private forgetWorktreeDisplay(sessionId: string): void {
    this.worktreeRedirects.delete(sessionId);
    if (!this.sentWorktreeDisplays.delete(sessionId)) return;
    try {
      this.postWorktreeBindings();
    } catch (e) {
      console.warn("[chat-host] worktree display refresh failed:", e);
    }
  }

  /** Whether `session` is too busy to be torn down and regenerated now. */
  private isRegenerationBlocked(session: AgentSession): boolean {
    return this.isSessionBusy(session) || session.isCompacting;
  }

  /**
   * A tab that a toggle, trust or primary-root change found busy has settled (`agent_settled`,
   * `compaction_end`, or a host send's `prompt()` resolving): regenerate it on the services
   * chain, if it is idle by then and still built on another config (`builtOnOtherConfig`: its
   * cwd, toggles or trust). A tab still busy (a
   * follow-up run started, or a host send has not resolved yet) stays marked for its next
   * settle. A failure is shown as a failed reload.
   */
  protected regenerateIfDeferred(sessionId: string): void {
    if (!this.deferredRegenerations.has(sessionId)) return;
    void this.runServicesOp(async () => {
      if (!this.deferredRegenerations.has(sessionId)) return;
      const session = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session;
      if (!session) {
        this.deferredRegenerations.delete(sessionId);
        return;
      }
      if (this.isRegenerationBlocked(session)) return;
      this.deferredRegenerations.delete(sessionId);
      if (!this.builtOnOtherConfig(session)) return;
      try {
        await this.regenerateSessionWithNewServices(sessionId);
      } catch (e) {
        platform().ui.notify(
          "error",
          `Reload failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    });
  }

  /**
   * Regenerate the session of tab `sessionId` on new services built from the current config,
   * services-direct, preserving its conversation by re-opening its session file (separate
   * SessionManager → safe to dispose the old session). Registry single-authority: drop the
   * stale entry and recreate it, through activateSession when the tab is active by then, or as
   * a background entry on the same tab otherwise. Returns the regenerated session's id (a new
   * one only when the session had no file), or undefined when the tab is not loaded.
   *
   * The regenerated session has the old one's sessionId, and extensions' `session_shutdown`
   * handlers clear state keyed by it (todolist, claude-agent-sdk, llm-wiki). So the old
   * session's extensions get `session_shutdown` before the new session is created, and the old
   * session is disposed (no second shutdown) before the new one is bound and started. When the
   * new session cannot be created, the old one stays in its tab and the error propagates.
   */
  private async regenerateSessionWithNewServices(sessionId: string): Promise<string | undefined> {
    const oldEntry = this.sessionTabRegistry.sessionRegistry.get(sessionId);
    if (!oldEntry || !this.servicesConfig) return undefined;
    this.deferredRegenerations.delete(sessionId);
    // A binding still marked is written into the old session first, so the rebuilt one (reopened
    // from the file, or given the binding by `inheritWorktreeBinding`) carries it.
    const unwritten = this.deferredWorktreeBindings.get(sessionId);
    if (unwritten) {
      this.deferredWorktreeBindings.delete(sessionId);
      oldEntry.session.sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, unwritten);
    }
    const old = oldEntry.session;
    const oldPath = (old as any).sessionFile as string | undefined;
    const hasFile = !!oldPath && nodeFs.existsSync(oldPath);
    const sm = hasFile
      ? this.openHostSession(oldPath, this.sessionCwd)
      : SessionManager.create(this.sessionCwd, this.sharedHost?.sessionsDir);
    // A session with no file has no entries to reopen, so its binding is carried over here.
    if (!hasFile) inheritWorktreeBinding(old.sessionManager, sm);
    // A reopened session with history restores its model and thinking level from its file. One
    // with none, because it has no file or its open leaf has no messages, has nothing to restore
    // them from, so they are carried over from the old session, like /new does, when the old model
    // is still in the catalog and its provider has auth (what the restore from a file requires
    // too). Otherwise neither is passed and the defaults apply.
    const restoresFromFile = sm.buildSessionContext().messages.length > 0;
    const modelRuntime = this.servicesConfig.modelRuntime;
    const oldModel = restoresFromFile || !old.model ? undefined : old.model;
    const carriedModel = oldModel && modelRuntime.getModel(oldModel.provider, oldModel.id);
    const carried =
      carriedModel && modelRuntime.hasConfiguredAuth(carriedModel.provider)
        ? { model: carriedModel, thinkingLevel: old.thinkingLevel }
        : {};
    await this.sessionOwners.get(old)?.shutdown("reload");
    let regenerated: AgentSession;
    try {
      ({ session: regenerated } = await this.createMainSession({ sessionManager: sm, ...carried }));
    } catch (error) {
      await this.reviveAfterFailedRegeneration(old);
      throw error;
    }
    // The regenerated session continues the old one's applied `defaultTools`, so a name added
    // since then is activated in it.
    transferDefaultToolsBaseline(old, regenerated);
    applyAddedDefaultTools(regenerated);
    // Drop the stale entry (unsubscribe + dispose its uiContext + registry delete), then
    // dispose the old session.
    this.sessionTabRegistry.takeEntry(sessionId);
    await this.closeMainSession(old, "reload");
    // If todolist is now disabled, clear its per-session controller/state. The regen
    // reuses the same sessionId, so the old session's stale todolist controller would
    // otherwise let activateSession's restoreActiveTodolist rebuild the row from
    // history even with the todolist factory gone (TL-1 fix, Method B).
    const todolistEnabled =
      platform().config.getConfiguration("pi").get<boolean>("todolist.enabled") ?? false;
    if (!todolistEnabled) cleanupTodolistSession(sessionId);
    // Whether the tab is active is read now, after the awaits: the user may have switched tabs
    // meanwhile, and a background tab must not take the focus.
    const active = sessionId === this.sessionTabRegistry.activeSessionId;
    // Recorded before activation: activating already moves a face to the new id, and deliver reads
    // this to tell that face the switch is a regeneration.
    if (sessionId !== regenerated.sessionId) {
      this.composerTransfers.set(regenerated.sessionId, {
        from: sessionId,
        revision: ++this.composerRevision,
      });
    }
    if (active) {
      this.sessionTabRegistry.activateSession(regenerated);
    } else {
      this.sessionTabRegistry.adoptEntry(
        this.sessionTabRegistry.createEntry(regenerated, {
          tabId: oldEntry.tabId,
          sessionPath: oldPath ?? oldEntry.sessionPath,
        }),
      );
    }
    // Point the tab at the regenerated session (same id when re-opened from file; new id
    // only when the session had no file → fresh manager).
    if (sessionId !== regenerated.sessionId) {
      this.projectSelector.forget(sessionId);
      // The custom system prompt is the tab's setting, not history: it goes with the tab to the
      // new id, as the draft and the model do, so the run uses what the panel still shows.
      const customPrompt = this.sessionSystemPrompts.get(sessionId);
      this.sessionSystemPrompts.delete(sessionId);
      if (customPrompt !== undefined)
        this.sessionSystemPrompts.set(regenerated.sessionId, customPrompt);
      // The old id has no entry any more (`takeEntry`), so its dot ends none and the dashboard's
      // old row loses its mark. The error is not carried to the new id: it has no history.
      this.forgetSessionStatus(sessionId);
      // The count of redirected calls belongs to the session, so it goes to the new id.
      const carriedRedirects = this.worktreeRedirects.get(sessionId);
      this.forgetWorktreeDisplay(sessionId);
      this.dropTreeRecordsOfSession(sessionId); // L2: the old id's held trees go with the id
      if (carriedRedirects) this.worktreeRedirects.set(regenerated.sessionId, carriedRedirects);
    }
    this.sessionTabRegistry.retargetTabs(sessionId, regenerated.sessionId);
    this.retargetSurface(sessionId, regenerated.sessionId);
    this.retargetBrowserSurfaces(sessionId, regenerated.sessionId);
    // Repaint the faces that show the regenerated session; the no-argument push lands on the
    // last-focused face, which can show a different session. A background tab may be shown
    // nowhere.
    const target: PostTarget = active
      ? { to: "session", sessionId: regenerated.sessionId }
      : { to: "sessionIfShown", sessionId: regenerated.sessionId };
    this.pushState(target, regenerated.sessionId);
    this.pushMessages(target, regenerated.sessionId);
    this.sessionTabRegistry.pushTabs();
    return regenerated.sessionId;
  }

  /**
   * The replacement of a regenerated session could not be created after the old session's
   * extensions got `session_shutdown`: reload the old session so they start again, and keep it
   * in its tab. A failure of that reload too is only logged; the caller rethrows the first one.
   * Nothing is started again once `closeAllSessions` has begun: it closes the old session too.
   */
  private async reviveAfterFailedRegeneration(old: AgentSession): Promise<void> {
    if (this.closingAllSessions) return;
    this.sessionOwners.get(old)?.revive();
    try {
      await this.reloadDroppingStaleVirtualModels(old);
    } catch (error) {
      console.warn("[pi-studio] reloading a session whose regeneration failed also failed:", error);
    }
  }

  /**
   * After `navigateTree` moved `entry`'s leaf: activate the `defaultTools` names the move's
   * restore left inactive (`default-tools-sync.ts`), re-bind the session's extensions and
   * per-session state, then repaint every surface showing it. navigateTree keeps the
   * same session, so the global active session is left alone: only the active
   * session's own navigation goes through `activateSession()`. The entry is checked
   * against the registry first because the awaited navigation may outlive its tab.
   *
   * `targetId` is the entry the move named: a user message or custom_message is remembered for
   * the session (the branch row shows which sibling the leaf stands in front of), any other
   * target forgets it. `omitBranchPoint` keeps the repaint from adding that row, for a caller
   * that sends a message at once.
   */
  protected afterTreeNavigate(
    entry: SessionEntry,
    targetId: string,
    options: { omitBranchPoint?: boolean } = {},
  ): void {
    if (this.sessionTabRegistry.sessionRegistry.get(entry.sessionId) !== entry) return;
    const moved: any = entry.session.sessionManager.getEntry(targetId);
    if (
      moved &&
      ((moved.type === "message" && moved.message?.role === "user") ||
        moved.type === "custom_message")
    ) {
      this.branchTargets.set(entry.sessionId, targetId);
    } else {
      this.branchTargets.delete(entry.sessionId);
    }
    // The restore the move ran leaves the names its record never mentioned inactive. Before the
    // extensions are bound again, so what they set wins.
    applyRestoreDefaultTools(entry.session);
    applyAddedDefaultTools(entry.session);
    if (entry.sessionId === this.sessionTabRegistry.activeSessionId) {
      this.sessionTabRegistry.activateSession();
    } else {
      this.sessionTabRegistry.activateEntry(entry);
      this.projectSelector.restoreProjectFromState(entry.sessionId, {
        to: "session",
        sessionId: entry.sessionId,
      });
    }
    const target: PostTarget = { to: "session", sessionId: entry.sessionId };
    this.pushState(target, entry.sessionId);
    this.pushMessages(target, entry.sessionId, options);
  }

  /**
   * Navigate the origin surface's session to a tree node, optionally generating a branch summary.
   * `options.omitBranchPoint` is passed on to the repaint ({@link afterTreeNavigate}).
   */
  protected async handleTreeNavigate(
    origin: SurfaceId,
    targetId: string,
    summarize: boolean,
    scrollToId?: string,
    ids?: { owner?: string; treeInstanceId?: number; operationId?: number },
    options: { omitBranchPoint?: boolean } = {},
  ): Promise<boolean> {
    if (ids !== undefined && (ids.treeInstanceId !== undefined || ids.operationId !== undefined)) {
      return this.handleTaggedTreeNavigate(origin, targetId, summarize, scrollToId, ids, options);
    }
    const reply: PostTarget = { to: "surface", surfaceId: origin };
    const entry = this.originEntry(origin);
    if (!entry) {
      // The surface still waits for a result: a move with a summary shows "Generating summary..."
      // until one arrives.
      this.postEvent(reply, {
        kind: "tree_navigate_result",
        success: false,
        error: "No active session",
      } as any);
      return false;
    }
    // T5: while the move runs, the face may leave the session it names. Only a move with a
    // summary waits; the record exists only while the tree is open (T2), and with no record
    // there is nothing to hold or tell on return — today's delivery.
    const owner = entry.sessionId;
    const record = summarize ? this.treeRecordFor(origin, owner) : undefined;
    if (record) record.summary = { kind: "navigate", targetId, state: "running" };
    const currentRecord = (): boolean => !record || this.treeRecordFor(origin, owner) === record;
    const shown = (): boolean => this.faceShows(origin, owner);
    try {
      const result = await entry.session.navigateTree(targetId, { summarize });
      if (result.cancelled || result.aborted) {
        if (!currentRecord()) return false;
        if (record && !shown()) {
          record.summary = { kind: "navigate", targetId, state: "cancelled" };
        } else {
          this.postEvent(reply, {
            kind: "tree_navigate_result",
            success: false,
            error: "cancelled",
            sessionId: owner,
          } as any);
          if (record) record.summary = undefined;
        }
        return false;
      }
      this.afterTreeNavigate(entry, targetId, options);
      if (!currentRecord()) return true;
      if (!shown()) {
        // Had the tree been visible, a successful summary move would have closed it.
        // Do not send either kind of move's result to a face showing another session.
        if (record) this.deleteTreeRecord(origin, owner);
        return true;
      }
      this.postEvent(reply, {
        kind: "tree_navigate_result",
        success: true,
        scrollToId: scrollToId ?? targetId,
        sessionId: owner,
      } as any);
      // Moving onto a user message puts its text back into the input of the surface that moved,
      // as the pi CLI does, but only while that input is empty: a draft is never overwritten.
      if (result.editorText) {
        this.postEvent(reply, {
          kind: "inject_text",
          text: result.editorText,
          raw: true,
          ifEmpty: true,
          sessionId: owner,
        });
      }
      if (record) record.summary = undefined;
      return true;
    } catch (e) {
      if (!currentRecord()) return false;
      if (record && !shown()) {
        record.summary = { kind: "navigate", targetId, state: "failed" };
        return false;
      }
      this.postEvent(reply, {
        kind: "tree_navigate_result",
        success: false,
        error: e instanceof Error ? e.message : String(e),
        sessionId: owner,
      } as any);
      if (record) record.summary = undefined;
      return false;
    }
  }

  /** Drop the record of one (face, session), and the face's empty bucket with it. */
  private deleteTreeRecord(surfaceId: SurfaceId, sessionId: string): void {
    const bySession = this.treeRecords.get(surfaceId);
    if (!bySession?.delete(sessionId)) return;
    if (bySession.size === 0) this.treeRecords.delete(surfaceId);
  }

  /**
   * The ID-matched path of {@link handleTreeNavigate}: the command names the owner session, the
   * tree instance it was opened as and the operation it started (protocol `treeInstanceId` /
   * `operationId`). The face must still show the owner and still hold that instance (no
   * unknown-origin fallback), one operation waits per instance, and a terminal publishes only
   * while the captured operation is still the admitted one. The boolean failure contract of the
   * untagged call is kept.
   */
  private async handleTaggedTreeNavigate(
    origin: SurfaceId,
    targetId: string,
    summarize: boolean,
    scrollToId: string | undefined,
    ids: { owner?: string; treeInstanceId?: number; operationId?: number },
    options: { omitBranchPoint?: boolean } = {},
  ): Promise<boolean> {
    const echo: Record<string, unknown> = {};
    if (ids.owner !== undefined) echo.sessionId = ids.owner;
    if (ids.treeInstanceId !== undefined) echo.treeInstanceId = ids.treeInstanceId;
    if (ids.operationId !== undefined) echo.operationId = ids.operationId;
    const refuse = (error: string): boolean => {
      this.postEvent({ to: "surface", surfaceId: origin }, {
        kind: "tree_navigate_result",
        success: false,
        error,
        ...echo,
      } as any);
      return false;
    };
    if (
      ids.owner === undefined ||
      ids.treeInstanceId === undefined ||
      ids.operationId === undefined
    ) {
      return refuse("invalid tree operation");
    }
    const surface = this.surfaces.get(origin);
    if (!surface || this.displayedSessionId(surface) !== ids.owner) {
      return refuse("the tree's session is no longer shown");
    }
    const record = this.treeRecordFor(origin, ids.owner);
    if (!record || record.treeInstanceId !== ids.treeInstanceId) {
      return refuse("the tree is no longer open");
    }
    if (
      !this.admitTreeOp(
        origin,
        ids.owner,
        ids.treeInstanceId,
        ids.operationId,
        summarize ? "navigate-summary" : "navigate-plain",
      )
    ) {
      return refuse("another tree operation is already waiting");
    }
    const entry = this.sessionTabRegistry.sessionRegistry.get(ids.owner);
    if (!entry) {
      this.clearTreeOp(origin, ids.owner, ids.operationId);
      return refuse("No active session");
    }
    const owner = ids.owner;
    const reply: PostTarget = { to: "surface", surfaceId: origin };
    const opLive = (): boolean =>
      this.treeOpMatches(origin, owner, ids.treeInstanceId!, ids.operationId!);
    const recordLive = (): boolean => this.treeRecordFor(origin, owner) === record;
    const shown = (): boolean => {
      const live = this.surfaces.get(origin);
      return live !== undefined && this.displayedSessionId(live) === owner;
    };
    if (summarize)
      record.summary = {
        kind: "navigate",
        targetId,
        state: "running",
        operationId: ids.operationId,
      };
    try {
      const result = await entry.session.navigateTree(targetId, { summarize });
      if (result.cancelled || result.aborted) {
        if (!opLive()) return false;
        this.clearTreeOp(origin, owner, ids.operationId!);
        if (record && recordLive() && !shown()) {
          record.summary = {
            kind: "navigate",
            targetId,
            state: "cancelled",
            operationId: ids.operationId,
          };
        } else {
          this.postEvent(reply, {
            kind: "tree_navigate_result",
            success: false,
            error: "cancelled",
            sessionId: owner,
            treeInstanceId: ids.treeInstanceId,
            operationId: ids.operationId,
          } as any);
          if (record && recordLive()) record.summary = undefined;
        }
        return false;
      }
      this.afterTreeNavigate(entry, targetId, options);
      if (!opLive()) return true;
      this.clearTreeOp(origin, owner, ids.operationId!);
      if (!shown()) {
        // A held summarizing move that succeeded retires its instance: the record goes, so no
        // re-show brings the tree a success closed it back.
        if (summarize && recordLive()) this.deleteTreeRecord(origin, owner);
        return true;
      }
      this.postEvent(reply, {
        kind: "tree_navigate_result",
        success: true,
        scrollToId: scrollToId ?? targetId,
        sessionId: owner,
        treeInstanceId: ids.treeInstanceId,
        operationId: ids.operationId,
      } as any);
      if (result.editorText) {
        this.postEvent(reply, {
          kind: "inject_text",
          text: result.editorText,
          raw: true,
          ifEmpty: true,
          sessionId: owner,
        });
      }
      if (record && recordLive()) record.summary = undefined;
      return true;
    } catch (e) {
      if (!opLive()) return false;
      this.clearTreeOp(origin, owner, ids.operationId!);
      if (record && recordLive() && !shown()) {
        record.summary = {
          kind: "navigate",
          targetId,
          state: "failed",
          operationId: ids.operationId,
        };
        return false;
      }
      this.postEvent(reply, {
        kind: "tree_navigate_result",
        success: false,
        error: e instanceof Error ? e.message : String(e),
        sessionId: owner,
        treeInstanceId: ids.treeInstanceId,
        operationId: ids.operationId,
      } as any);
      if (record && recordLive()) record.summary = undefined;
      return false;
    }
  }

  /**
   * Close every main session when the extension deactivates (window reload or close). Same
   * cleanup as {@link afterSurfaceRemoved} without waiting for the last surface to go: release the
   * pending dialogs, then `disposeAll` (reason `quit`: `session_shutdown`, which closes each tab's
   * MCP servers, then dispose). A session still being created is waited for, at most
   * `sessionCreationWaitMs`, and closed with reason `quit` once created; one whose creation fails
   * after its services were built has them closed (`createMainSession`). Settles once those closes
   * and every close still in flight (a tab close, a retire, an earlier `disposeAll`, none of which
   * is awaited) have settled. A creation still running after the wait is closed when it finishes,
   * without being waited for. Alongside the closes, from its start, waits at most
   * `credentialWriteWaitMs` for the credential writes already in progress on each runtime the
   * sessions use, once per runtime: the main sessions' runtimes, and what
   * `childServicesCredentialWaits` returns. That is the runtimes of the bundles in the open child
   * services caches (`subagentServicesCache` and the extensions' caches: btw, skill-fork,
   * taskflow, subagent) and of the ones that left while a child held them, and the writes of the
   * ones disposed, except the ones an extension's `quit` drain already gave up on. An OAuth
   * refresh may already have spent the single-use refresh token, so stopping before the new one is
   * saved would lose the login. It does not depend on the order in which the extensions' own
   * shutdown handlers run. Settles once the closes and that wait have both settled.
   */
  async closeAllSessions(): Promise<void> {
    this.closingAllSessions = true;
    this.drainPendingDialogs();
    // Collected while the registry still holds the sessions, and waited for alongside the closes,
    // not after them: nothing bounds a close (`pendingSessionCloses`), so a wait placed after the
    // closes could start too late to finish.
    const runtimes = new Set<ModelRuntime>();
    for (const entry of this.sessionTabRegistry.sessionRegistry.values()) {
      const runtime = this.sessionOwners.get(entry.session)?.services.modelRuntime;
      if (runtime) runtimes.add(runtime);
    }
    if (this.modelRuntime) runtimes.add(this.modelRuntime);
    const childServices = childServicesCredentialWaits();
    for (const runtime of childServices.runtimes) runtimes.add(runtime);
    let credentialTimer: ReturnType<typeof setTimeout> | undefined;
    const credentialWrites = Promise.race([
      Promise.allSettled([
        ...[...runtimes].map(async (runtime) => runtime.settleCredentialWrites()),
        ...childServices.writes,
      ]),
      new Promise<void>((resolve) => {
        credentialTimer = setTimeout(resolve, this.credentialWriteWaitMs);
      }),
    ]);
    await this.sessionTabRegistry.disposeAll();
    // Each session's own shutdown has stopped its runs; this covers one that never reached it.
    await Promise.all(
      [...this.childRunManagers].map((manager) =>
        manager.stopAll(undefined, { parentShutdown: true }),
      ),
    );
    this.projectSelector.clear();
    this.composerBindings.clear();
    this.composerTransfers.clear();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(this.pendingSessionCreations),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.sessionCreationWaitMs);
      }),
    ]);
    clearTimeout(timer);
    await Promise.allSettled(this.pendingSessionCloses);
    await credentialWrites;
    clearTimeout(credentialTimer);
    this.worktreeBindings.dispose();
  }

  /**
   * Make a session just loaded from `sessionPath` the active tab. A session that is
   * already live (registry) or already owns a tab keeps the activateSession +
   * addCurrentSessionToTabs path: registerNewTab would overwrite a live entry (F1) or
   * add a second tab for a restored, not-yet-hydrated one. Anything else gets its tab
   * synchronously, so the follow tail's syncSurfaceTitles finds its name.
   */
  protected activateLoadedSession(session: AgentSession, sessionPath: string): void {
    const id = session.sessionId;
    const registry = this.sessionTabRegistry;
    if (registry.sessionRegistry.has(id) || registry.tabs.some((t) => t.sessionId === id)) {
      registry.activateSession(session);
      registry.addCurrentSessionToTabs();
    } else {
      registry.registerNewTab(session, { sessionPath });
    }
  }

  // --------------------------------------------------------------------------
  // SDK session management
  // --------------------------------------------------------------------------

  /**
   * Determine the session cwd / primary root by workspace mode (workspace-sandbox design P1).
   * - single   : the sole folder
   * - multi    : user-selected primary root (physical cwd / session anchor); dismiss → first folder
   * - no-folder : agent config dir (D6 — resolveWorkspaceCwd's basis; process.cwd() is never used)
   * Snapshotted at session creation; folder/primary changes take effect only in a new session.
   */
  private async determineSessionCwd(): Promise<string> {
    const folders = platform().workspace.folders();
    if (folders.length === 0) return getAgentDir();
    if (folders.length === 1) return folders[0]!.fsPath;
    // Multi-root needs the user to pick a primary root, but the picker requires a live
    // WebView. When the session is created from a command with the panel never opened
    // (e.g. "Pi: Fix Diagnostics"), there is no view: fall back to the first folder with
    // a notice rather than hanging on a dialog that can never be answered (H9 / D6).
    if (this.surfaces.size === 0) {
      platform().ui.notify(
        "warning",
        `Pi: chat panel not open — using "${folders[0]!.name}" as the primary workspace root for this session.`,
      );
      return folders[0]!.fsPath;
    }
    const picked = await this.pickPrimaryRoot();
    return picked ?? folders[0]!.fsPath;
  }

  /**
   * Resolve the git repo root (toplevel) for a cwd, or undefined if not a git repo.
   * The output is normalized (path.resolve + win32 lowercasing of the drive letter
   * and separators) so equality comparisons between two folders of the SAME repo are
   * stable: on Windows `git rev-parse --show-toplevel` echoes the caller's drive-letter
   * case/separators, and VS Code's workspaceFolder.fsPath drive letter varies (c: vs C:),
   * which would otherwise make two folders of one repo compare unequal (false "different
   * repo" warning in switchPrimaryRoot). Mirrors workspace-sandbox.ts normalizeCaseForPlatform.
   */
  protected getGitRepoRoot(cwd: string): string | undefined {
    if (!cwd) return undefined;
    const cp = require("child_process") as typeof import("child_process");
    try {
      const toplevel = cp
        .execFileSync("git", ["rev-parse", "--show-toplevel"], {
          cwd,
          encoding: "utf8",
          timeout: 3000,
          stdio: "pipe",
        })
        .trim();
      if (!toplevel) return undefined;
      const resolved = nodePath.resolve(toplevel);
      return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    } catch {
      return undefined;
    }
  }

  /**
   * Build the subagent tool (LLM-facing agent catalog description) bound to
   * the given cwd/trust. Callers pass in an already-hoisted `projectTrusted`
   * (read-once invariant, design §2/C4) — this method never reads project
   * trust itself. Returns undefined when `pi.subagent.enabled` is off.
   *
   * Called from `_doEnsureSession` (initial construction), `refreshServicesConfig`
   * (`rebuildSessionServices`: trust/cwd changes), and `reloadSession` (plain `/reload`,
   * catches up agent-file additions/removals that don't otherwise trigger a toggle-diff
   * rebuild) — see specs/subagent-catalog-rebuild.md.
   */
  /**
   * The single place child-session execution profiles are resolved and the
   * single place their errors are announced.
   *
   * Two consumers read these profiles — the subagent tool and skill-fork — and
   * a services build reaches both. Parsing in each consumer would show the user
   * the same misconfiguration twice, which is the defect the execution-profile
   * work removed once already. So the parse is shared, and the notification
   * fires only when the error set actually changes: an unchanged bad setting is
   * announced on the build that introduced it and stays quiet on every rebuild
   * after, while fixing and re-breaking it announces again.
   *
   * Resolution is independent of `pi.subagent.enabled` — the settings are
   * `pi.childSession.*` and skill-fork consumes them on its own toggle.
   */
  private resolveChildSessionProfiles(read = readChildSessionExecutionProfiles()): {
    profiles: ExecutionProfiles;
    ok: boolean;
  } {
    const { profiles, errors } = read;
    const signature = errors.join("; ");

    if (errors.length > 0) {
      if (signature !== this.lastChildSessionProfileError) {
        this.lastChildSessionProfileError = signature;
        platform().ui.notify("error", `Invalid pi.childSession.model settings: ${signature}`);
      }
      return { profiles: {}, ok: false };
    }

    this.lastChildSessionProfileError = null;
    return { profiles, ok: true };
  }

  /** Read the shared stop wait and warn once per invalid value until it becomes valid. */
  private resolveChildSessionStopGraceSeconds(): number {
    const { stopGraceSeconds, error } = readChildSessionStopGraceSeconds();
    if (error && error !== this.lastChildSessionGraceError) {
      this.lastChildSessionGraceError = error;
      platform().ui.notify("warning", error);
    } else if (!error) {
      this.lastChildSessionGraceError = null;
    }
    return stopGraceSeconds;
  }

  /** Read the delegation deadline and warn once per invalid value until it becomes valid. */
  private resolveChildSessionTimeoutSeconds(): number {
    const { timeoutSeconds, error } = readChildSessionTimeoutSeconds();
    if (error && error !== this.lastChildSessionTimeoutError) {
      this.lastChildSessionTimeoutError = error;
      platform().ui.notify("warning", error);
    } else if (!error) {
      this.lastChildSessionTimeoutError = null;
    }
    return timeoutSeconds;
  }

  /**
   * The single place the subagent explicit model channel is resolved and the
   * single place its errors are announced (same pattern as
   * resolveChildSessionProfiles: one notification per changed error set).
   *
   * Unlike the profiles, the channel is subagent-only: skill-fork never
   * reads it and this method has a single caller — buildSubagentTool, after
   * its pi.subagent.enabled early return. With the toggle off the tool is
   * never built, this reader never runs, and a bad setting stays
   * unannounced (a notification for an inert setting would only be noise).
   */
  private resolveExplicitModelChannel(): {
    channel: ExplicitModelChannel | undefined;
    ok: boolean;
  } {
    const { channel, errors } = readExplicitModelChannel();
    const signature = errors.join("; ");

    if (errors.length > 0) {
      if (signature !== this.lastExplicitModelError) {
        this.lastExplicitModelError = signature;
        platform().ui.notify("error", `Invalid pi.subagent.explicitModels setting: ${signature}`);
      }
      return { channel: undefined, ok: false };
    }

    this.lastExplicitModelError = null;
    return { channel, ok: true };
  }

  private buildSubagentTool(
    cwd: string,
    projectTrusted: boolean,
  ): ReturnType<typeof createSubagentTool> | undefined {
    // Every rebuild (plain /reload, a toggle, trust or cwd change, startup) starts the children
    // of every instance on fresh services; a child already running keeps the bundle it has.
    this.subagentServicesCache.clear();
    // One read: the tool below and the delegation contract must not see different values.
    const built = readDelegationInputs();
    this.builtDelegationInputs = built;
    const config = platform().config.getConfiguration("pi");
    const enableSubagent = config.get<boolean>("subagent.enabled") ?? false;
    if (!enableSubagent) return undefined;

    // Shared with skill-fork — see resolveChildSessionProfiles for why the
    // notification lives there and not here.
    const { profiles, ok } = this.resolveChildSessionProfiles(built.profiles);
    if (!ok) return undefined;
    const { channel: explicitModels } = this.resolveExplicitModelChannel();
    const stopGraceSeconds = this.resolveChildSessionStopGraceSeconds();
    const timeoutSeconds = this.resolveChildSessionTimeoutSeconds();
    const readChildEntries = getChildExtensionEntriesReader({
      extensionPath: this.extensionPath,
      sessionCwd: cwd,
      stopGraceSeconds,
      timeoutSeconds,
      getInheritedChildEntries: () => this.inheritedChildEntries,
      worktreeBindings: this.worktreeBindings,
      accessRules: this.accessRules.effectiveRoots,
      sharedHost: this.sharedHost,
    });

    const subagentOptions: SubagentOptions = {
      delegationContract: this.delegationContract,
      contextMode:
        (config.get<string>("subagent.contextMode") as SubagentOptions["contextMode"]) ?? "none",
      nested: config.get<boolean>("subagent.nested") ?? false,
      depthLimit: config.get<number>("subagent.depthLimit") ?? 2,
      // C5: pi-studio has no `/subagent` command handler (unlike the CLI), so
      // scope must come from the host, not the LLM-generated rewrite string —
      // slash-rewrite.ts / invocation-display.ts stay unchanged. The C2 trust
      // gate (pi-extensions) downgrades this to "user" in an untrusted workspace.
      agentScope: "both",
      executionProfiles: profiles,
      stopGraceSeconds,
      timeoutSeconds,
      // Background runs: one manager for the window, results to the parent session as a follow-up
      // (`childRunSender` is what `childRunManagerFor` routes to; `pi` here only marks that a
      // delivery exists, so the tool's description says a follow-up arrives).
      childRuns: this.childRunManagerFor(timeoutSeconds, stopGraceSeconds),
      resultDelivery: { pi: UNROUTED_RESULT_DELIVERY, customType: "subagent-result" },
      // Child usage goes to the parent session as a usage entry (`/session` counts it).
      usageSink: (record, target) => this.appendChildUsage(record, target.parentKey),
      ...(explicitModels === undefined ? {} : { explicitModels }),
      // Parity default set for subagent children (registration table include
      // rows, dou2 decisions 6/14, plus the third-party extensions the main
      // session loads, decision 22): declaration-less agent defs get the same
      // extensions the main session has toggled on; agent-def `extensions:`
      // narrows this set (decision 11). Read at each call: an open session keeps
      // this tool instance across a plain /reload, which re-resolves
      // inheritedChildEntries and empties subagentServicesCache.
      // readWebToolsMode: a child naming WebSearch / WebFetch gets the provider by the
      // same VS Code value the provider itself reads (D9 never reads settings.json here).
      childExtensionsProvider: async () => ({
        entries: readChildEntries(),
        defaultAll: true,
        readWebToolsMode: readClaudeAgentSdkWebToolsMode,
      }),
    };
    return createSubagentTool(subagentOptions, 0, this.subagentServicesCache, {
      cwd,
      isProjectTrusted: () => projectTrusted,
    });
  }

  protected ensureSession(): Promise<void> {
    const session = this.session;
    if (session) {
      // The session is alive: this early return is a true no-op. It used to
      // repaint the active session's face(s), but none of ensureSession's
      // callers need that repaint (R-9) — each already owns its own targeted
      // push, or needs none. `handleInit`, the one caller that does need
      // `session_up`, posts it itself at its own `target` right after this
      // call returns.
      return Promise.resolve();
    }
    if (this.ensureSessionPromise) {
      return this.ensureSessionPromise;
    }
    // Startup has built the window's config once `servicesConfig` is set. After it, no active
    // session is first taken for one of the short gaps of a session replacement
    // (`recoverActiveSession`); only a window left with no session at all starts up again.
    const run = this.servicesConfig ? this.recoverActiveSession() : this._doEnsureSession();
    this.ensureSessionPromise = run.finally(() => {
      this.ensureSessionPromise = undefined;
    });
    return this.ensureSessionPromise;
  }

  /**
   * `ensureSession` after startup, with no active session. That is the gap while a close of the
   * active tab places the next one (the registry's active swap, which includes the new session of
   * a last tab closed), or while a regeneration holds the tab's entry (a services operation). Both
   * are waited for, one after the other until neither is left, and a session that exists by then
   * is the answer. When none does and the registry holds no session at all, startup runs again
   * (`_doEnsureSession`, on the same runtime) and restores the saved tab as the first startup
   * does: after the last face closed and `disposeAll` emptied the registry, after a startup that
   * failed once it had set `servicesConfig`, and after a close whose new session failed. When the
   * registry still holds a session that is not the active one, a new session is created instead.
   * Nothing is created once `closeAllSessions` has begun. A failure is shown as the startup's is,
   * and not thrown.
   *
   * It must not be awaited from the work it waits for, or it waits for itself: a services
   * operation, or what a close of the active tab calls after it removed the entry
   * (`host.createSession`, `host.resolveModel`, the `activateEntry` hooks, `host.newSession`).
   */
  private async recoverActiveSession(): Promise<void> {
    try {
      const registry = this.sessionTabRegistry;
      do {
        await registry.whenActiveSwapSettled();
        await this.runServicesOp(async () => {});
      } while (!this.session && registry.activeSwapInProgress);
      if (this.session || this.closingAllSessions) return;
      if (registry.sessionRegistry.size === 0) await this._doEnsureSession();
      else await this.newSession();
    } catch (e) {
      this.postSessionCreateFault(e);
    }
  }

  /** Shows that the window's session could not be created (startup, or what `ensureSession` recovers). */
  private postSessionCreateFault(e: unknown): void {
    this.postEvent(
      { to: "activeSurface" },
      {
        kind: "fault",
        error: `Failed to create session: ${e instanceof Error ? e.message : String(e)}`,
      },
    );
  }

  /**
   * Tell the user which extension packages were updated since their changelog was last shown, once,
   * for the first main session of the window when it has no messages (what pi does at its fresh
   * launch; a restored or resumed session shows nothing and records nothing). A notification names
   * the packages with a "Show" button that opens their new entries in a card on the active face;
   * with `collapseChangelog` on it is one line per package and has no button. Pi's own "What's New"
   * is not shown. A failure is logged and never stops the session from starting.
   */
  private announceExtensionChangelog(session: AgentSession): void {
    const settingsManager = this.settingsManager;
    if (!settingsManager || !this.announcesExtensionChangelog()) return;
    let updates: ReturnType<typeof collectExtensionChangelogUpdates>;
    try {
      updates = collectExtensionChangelogUpdates({
        messageCount: session.messages.length,
        extensions: session.resourceLoader.getExtensions().extensions,
        versions: settingsManager,
      });
    } catch (error) {
      console.warn("[pi-studio] could not read the extension changelogs:", error);
      return;
    }
    if (updates.length === 0) return;
    if (settingsManager.getCollapseChangelog()) {
      platform().ui.notify("info", collapsedUpdateLines(updates).join("\n"));
      return;
    }
    const names = updates.map((update) => `${update.name} v${update.version}`).join(", ");
    void platform()
      .ui.ask("info", `Extension updates: ${names}`, { modal: false }, ["Show"])
      .then((choice) => {
        if (choice !== "Show") return;
        this.postEvent(
          { to: "activeSurface" },
          {
            kind: "markdown_doc",
            title: "Extension Updates",
            markdown: this.changelogMarkdownOf(session, extensionUpdatesMarkdown(updates)),
          },
        );
      })
      .catch((error: unknown) => {
        console.warn("[pi-studio] the extension changelog notification failed:", error);
      });
  }

  /**
   * `/changelog`: pi's own CHANGELOG in a card on the face `origin` that asked. The file is the
   * CHANGELOG.md next to the README that `getReadmePath()` names (the bundle's `dist/pi/`).
   */
  protected showPiChangelog(origin: SurfaceId): void {
    const changelogPath = nodePath.join(nodePath.dirname(getReadmePath()), "CHANGELOG.md");
    this.postEvent(
      { to: "surface", surfaceId: origin },
      {
        kind: "markdown_doc",
        title: "pi changelog",
        markdown: this.changelogMarkdownOf(
          this.originEntry(origin)?.session,
          piChangelogMarkdown(changelogPath),
          origin,
        ),
      },
    );
  }

  /**
   * `markdown` after the extension markdown transformers of `session` that run on the `changelog`
   * surface (D-02, D-03): the card of `/changelog` and of the extension updates, which pi also
   * passes through them. The width is the columns `origin` reported, else the one a face showing
   * the session reported, else the transcript's default. A session with no transformer, or none
   * at all, leaves `markdown` as it is.
   */
  private changelogMarkdownOf(
    session: AgentSession | undefined,
    markdown: string,
    origin?: SurfaceId,
  ): string {
    const transformers = markdownTransformersOf(session);
    if (transformers.length === 0) return markdown;
    const reported = origin === undefined ? undefined : this.markdownColumnsBySurface.get(origin);
    const availableWidth =
      reported ??
      (session
        ? this.representativeWidth(
            session.sessionId,
            this.markdownColumnsBySurface,
            DEFAULT_MARKDOWN_COLUMNS,
          )
        : DEFAULT_MARKDOWN_COLUMNS);
    return transformMarkdownDocument(transformers, markdown, availableWidth);
  }

  /**
   * The window's one main `ModelRuntime` with its `ModelRegistry` and virtual-model ledger, made
   * the first time it is needed and returned as it is afterwards: a startup that failed after this
   * point and is run again, or one that runs again for a window left with no session
   * (`recoverActiveSession`), must not replace it, since every tab shares it (`refreshServicesConfig`
   * reuses it too). The three fields are assigned together once the gates are on, so a failure
   * midway leaves none of them set; the runtime built until then is dropped, and holds no
   * credential write to wait for (`ModelRuntime.create()` with no argument makes no network call).
   * Nothing here disposes it: `closeAllSessions` waits for its credential writes instead.
   */
  private async ensureModelRuntime(): Promise<ModelRuntime> {
    if (this.modelRuntime && this.modelRegistry) return this.modelRuntime;
    const modelRuntime = await ModelRuntime.create();
    const virtualModelLedger = createVirtualModelLedger(modelRuntime);
    // Inner gate: a registration of a provider id a bundled extension factory registers passes
    // only with the bundled factory's own functions, so the autoloaded `packages:` copy of a
    // bundled package (setup run and async re-registrations, see below) cannot replace them.
    // The toggle gate below wraps this one, so it decides first.
    gateBundledProviderRegistrations(modelRuntime);
    // Gate ALL dynamic registrations of the pi-claude-agent-sdk provider on the live
    // claudeAgentSdk.enabled toggle. Registrations arrive from paths the factory gate
    // cannot reach: the autoloaded `packages:` copy's setup is executed before
    // dedupeAutoloadedExtensions filters the extension list, so its queued
    // registration is flushed into the runtime on every services build
    // (agent-session-services), and its async SDK model refresh re-registers
    // directly post-bind. The runtime's registerProvider is the sole choke point
    // both the pi-studio ModelRegistry facade and services/runner registrations
    // pass through (they all delegate to this one ModelRuntime instance).
    const origRegisterProvider = modelRuntime.registerProvider.bind(modelRuntime);
    modelRuntime.registerProvider = (name, config) => {
      if (
        name === "pi-claude-agent-sdk" &&
        !(platform().config.getConfiguration("pi").get<boolean>("claudeAgentSdk.enabled") ?? false)
      ) {
        return;
      }
      origRegisterProvider(name, config);
    };
    // F-3: registerNativeProvider is a separate registration path (services
    // flush, runner rebind, providerActions, ModelRegistry facade) that does
    // NOT pass through the registerProvider choke point above. Patch it with
    // the same gate so a native registration of pi-claude-agent-sdk while the
    // toggle is off is blocked too; all other providers delegate unchanged
    // (defensive — pi-claude-agent-sdk registers via named config today, so
    // current behavior is unchanged).
    const origRegisterNativeProvider = modelRuntime.registerNativeProvider.bind(modelRuntime);
    modelRuntime.registerNativeProvider = (provider) => {
      if (
        provider.id === "pi-claude-agent-sdk" &&
        !(platform().config.getConfiguration("pi").get<boolean>("claudeAgentSdk.enabled") ?? false)
      ) {
        return;
      }
      origRegisterNativeProvider(provider);
    };
    const modelRegistry = new ModelRegistry(modelRuntime);
    this.modelRuntime = modelRuntime;
    this.virtualModelLedger = virtualModelLedger;
    this.modelRegistry = modelRegistry;
    return modelRuntime;
  }

  private async _doEnsureSession(): Promise<void> {
    const cwd = await this.determineSessionCwd();
    this.setSessionCwd(cwd);

    try {
      // Before the first activation: activateSession paints the project list on
      // the session's own surfaces, so the list must already be loaded. A later
      // load would need a push of its own.
      if (!this.sharedHost) await this.projectSelector.loadProjectIndex();
      const modelRuntime = await this.ensureModelRuntime();
      // Read-once invariant (design §2, review L1; C4 extends this to a 4th
      // surface): one trust read feeds Gate D (SettingsManager.projectTrusted,
      // below) and Gate A/B/C (the initial config below, built with this same
      // `cwd`) — if that ever changes, `settingsManager` itself (already
      // bound to `cwd`) goes stale first, not just this trust value.
      const projectTrusted = getProjectTrust(cwd);
      const settingsManager = this.createHostSettings(cwd, projectTrusted);
      this.settingsManager = settingsManager;
      this.applyHostSettings(settingsManager);

      // S1: await preload before subagentTool construction so llmWikiFactoryCache is
      // populated in all 3 construction paths (subagentTool / initial services / /reload).
      await awaitLlmWikiPreload();

      await this.resolveInheritedChildEntries(cwd, settingsManager);
      this.subagentTool = this.buildSubagentTool(cwd, projectTrusted);

      // Create the initial session services-direct (no AgentSessionRuntime wrapper —
      // the registry is the sole authority for live sessions, Phase 4). The config reuses the
      // single trust read taken above (read-once invariant); it becomes the window's config,
      // which new sessions are built from, only once this first build has succeeded.
      const config: ServicesConfig = {
        cwd,
        projectTrusted,
        settingsManager,
        modelRuntime,
        generation: ++this.servicesConfigGeneration,
      };
      // The first session is opened straight from the tab the window restores, so startup
      // builds services once. When no saved tab is file-backed, or the target's file cannot be
      // opened or its session not created, a fresh session is created instead and the window
      // starts over with that one tab (restoreTabsOrInit).
      let restoreTarget = this.sessionTabRegistry.restoreTarget();
      let initialSession: AgentSession | undefined;
      if (restoreTarget) {
        try {
          ({ session: initialSession } = await this.createMainSession(
            { sessionManager: this.openHostSession(restoreTarget.tab.sessionPath, cwd) },
            config,
          ));
        } catch {
          restoreTarget = undefined;
        }
      }
      initialSession ??= (
        await this.createMainSession(
          { sessionManager: SessionManager.create(cwd, this.sharedHost?.sessionsDir) },
          config,
        )
      ).session;
      this.servicesConfig = config;
      this.maybeWarnUntrustedProject(cwd);
      this.maybeWarnWeakenedToggles();
      // Before the session is activated: a prompt sent meanwhile waits for this build
      // (`ensureSession`), so no tool call runs before the first check.
      await this.refreshAccessRules();
      if (this.sharedHost) await this.projectSelector.loadProjectIndex();
      this.maybeWarnAccessRulesGaps();
      this.announceExtensionChangelog(initialSession);

      // Bridge dynamically-registered API providers (e.g. claude-agent-sdk from a
      // runtime extension) into this bundle's pi-ai registry, so bundled code
      // that calls the global complete()/stream() can resolve them. The
      // ModelRuntime registers into a different pi-ai module instance than the
      // one statically bundled here. See provider-bridge.ts.
      resetBridgeWarn();
      if (this.modelRuntime) {
        const bridged = bridgeDynamicProviders(this.modelRuntime);
        if (bridged.length > 0) {
          console.log("[provider-bridge] bridged apis into bundled pi-ai:", bridged);
        }
      }

      this.sessionTabRegistry.activateSession(initialSession);
      this.postEvent({ to: "activeSurface" }, { kind: "session_up" });
      this.sessionTabRegistry.restoreTabsOrInit(initialSession, restoreTarget);
      const activeId = this.sessionTabRegistry.activeSessionId;
      if (activeId) {
        const target: PostTarget = { to: "session", sessionId: activeId };
        this.pushState(target, activeId);
        this.pushMessages(target, activeId);
      }
      this.sessionTabRegistry.pushTabs();
      this.pushCommandListForActive();
      this.pushUiConfig();
    } catch (e) {
      this.postSessionCreateFault(e);
    }
  }

  /**
   * Per-session setup after activation (extracted verbatim from the former
   * activateSessionEntry, step 4). Injected via `SessionTabRegistryHost.onEntryActivated`.
   */
  protected onEntryActivated(entry: SessionEntry): void {
    restoreActiveTodolist(entry.session.messages, entry.sessionId);
    setTodolistStateChangeCallback(entry.sessionId, () => this.pushState());
    this.checkpointManager.updateGitBranch();
    this.checkpointManager.loadCheckpoints();
    this.checkpointManager.validateCheckpoints();
    this.checkpointManager.rebuildToolCheckpointMapFromHistory();
  }

  // --------------------------------------------------------------------------
  // Generic picker selection handler
  // --------------------------------------------------------------------------

  protected async handlePickerSelect(
    pickerId: string,
    itemId: string,
    origin: SurfaceId,
  ): Promise<void> {
    // Take the pending selectViaWebView() resolver, owner-checked against the caller's
    // origin (U-A2, §2.2 — see takePendingResolver). "tree"/"resume" picks never land
    // in a select bucket (their ids are the fixed strings "tree"/"resume", never the
    // minted `${pickerId}-${dialogSeq}` shape), so they never have a resolver and fall
    // through to the pickerData path below.
    const selectResolver = this.takePendingResolver((s) => s.selects, pickerId, origin);

    // An answer the origin may not give is refused BEFORE the picker is closed anywhere:
    // the picker is the session's, so closing it for a refused answer would also close
    // the one a VS Code surface of that session is showing, with nothing opened. The
    // refused surface closed its own copy when it sent the answer.
    if (!selectResolver && !this.pickerAllowed(pickerId, itemId, origin)) {
      this.refuseCommand(pickerId, origin);
      return;
    }

    // A picker is posted to the whole session ({to:"session"}), so every surface
    // displaying it shows the same list. Answering it on one surface therefore has to
    // close it on all of them, the way bindDialogAbort settles an aborted dialog — a
    // key relayed from a keybinding reaches one surface only, so without this the
    // other surfaces keep a list nothing can dismiss.
    this.postEvent(
      { to: "session", sessionId: this.originEntry(origin)?.sessionId ?? NO_ACTIVE_SESSION_OWNER },
      { kind: "dismiss_dialog", dialogId: pickerId } as any,
    );

    if (selectResolver) {
      selectResolver(itemId === "__cancel__" ? null : itemId);
      return;
    }

    // pickerData / resumeSessionIds (U-B, §1.2): resolve the owner from the responding
    // origin's displayed session and read that owner's bucket — the same session that
    // showTreeQuickPick / showSessionQuickPick wrote to. Unlike takePendingResolver this
    // does not reject a mismatched origin; a miss here just falls back to `itemId` /
    // `undefined`, the same shape the old ownerless flat-map lookup had.
    const owner = this.originEntry(origin)?.sessionId ?? NO_ACTIVE_SESSION_OWNER;
    const bucket = this.dialogsByOwner.get(owner);
    const dataMap = bucket?.pickerData.get(pickerId);
    const value = dataMap?.get(itemId) ?? itemId;

    switch (pickerId) {
      case "tree":
        if (this.servicesConfig && itemId !== "__cancel__") {
          if (this.isSessionBusy(this.originSession(origin))) {
            platform().ui.notify(
              "warning",
              "Cannot switch session while streaming is in progress.",
            );
            break;
          }
          const session = await this.sessionTabRegistry.openSessionFromPath(value);
          if (!session) break;
          const originSurface = this.surfaces.get(origin);
          const from = originSurface?.kind === "editor" ? this.originEntry(origin) : undefined;
          const outgoing = this.originEntry(origin)?.uiCache;
          this.activateLoadedSession(session, value);
          this.followOriginAndRepaint(from, outgoing, session, true, this.browserFaceOf(origin));
        }
        break;
      case "resume":
        if (this.servicesConfig && itemId !== "__cancel__") {
          const replaces = this.resumeReplacesSession(origin);
          if (replaces && this.isSessionBusy(this.originSession(origin))) {
            platform().ui.notify(
              "warning",
              "Cannot switch session while streaming is in progress.",
            );
            break;
          }
          // Focus an already-open tab for this session instead of creating a second live
          // instance (H8 — the registry is authoritative). Match by sessionId first: tabs
          // created via /new or at startup carry an empty sessionPath until backfilled, so
          // a path-only match would miss them and fall through to the duplicate-creating
          // switch path, which corrupts the previously-active tab (E2E S3).
          const targetSessionId = bucket?.resumeSessionIds.get(value);
          const alreadyOpen =
            (targetSessionId
              ? this.sessionTabRegistry.tabs.find((t) => t.sessionId === targetSessionId)
              : undefined) ?? this.sessionTabRegistry.findOpenTabByPath(value);
          if (alreadyOpen) {
            const outgoingOpen = this.originEntry(origin)?.uiCache;
            await this.sessionTabRegistry.handleTabSwitch(
              alreadyOpen.sessionId,
              alreadyOpen.sessionPath,
            );
            // An editor face stays where it is; a browser page that asked moves to the tab it
            // picked. The switch's own repaint ran before the move, so the page gets it here.
            const opened = this.sessionTabRegistry.sessionRegistry.get(
              alreadyOpen.sessionId,
            )?.session;
            const browserFace = this.browserFaceOf(origin);
            if (opened && browserFace !== undefined) {
              this.followOriginAndRepaint(undefined, outgoingOpen, opened, false, browserFace);
            }
            break;
          }
          // F2（U-O1）: prevId は「操作した面（origin）が表示していたセッション」（owner）で
          // あり、global active（旧 this.session?.sessionId）ではない。owner が引けなければ
          // NO_ACTIVE_SESSION_OWNER（""）に落ち、下の `if (prevId && ...)` は今日の
          // prevId=undefined と同じ経路になる（§3.2）。
          const prevId = owner;
          const outgoing = this.originEntry(origin)?.uiCache;
          const leaving = this.originSession(origin);
          if (
            !(await this.confirmSessionReplacement(leaving, {
              type: "session_before_switch",
              reason: "resume",
              targetSessionFile: value,
            }))
          ) {
            break;
          }
          const session = await this.sessionTabRegistry.openSessionFromPath(
            value,
            this.resumeStartEvent(leaving),
          );
          if (!session) break;
          if (!replaces) {
            this.sessionTabRegistry.registerNewTab(session, { sessionPath: value });
            this.followOriginAndRepaint(
              undefined,
              outgoing,
              session,
              true,
              this.browserFaceOf(origin),
            );
            break;
          }
          this.sessionTabRegistry.activateSession(session);
          // ガード2（F-5）: prevId に対応するタブが無ければ replaceTabSession を呼ばない。
          // 呼ぶと else 分岐（addCurrentSessionToTabs）が新しいタブを足し、面1/タブ2になる。
          // prevId が falsy（owner 不明の冷起動）のときはこの分岐の対象外とし、
          // replaceTabSession 自身の else 分岐が今日どおり新規タブを作る。
          const prevHasTab = prevId
            ? this.sessionTabRegistry.tabs.some((t) => t.sessionId === prevId)
            : true;
          if (prevHasTab) {
            this.sessionTabRegistry.replaceTabSession(prevId);
          }
          // ガード1（I3）: 新セッション側に既に面があれば retargetSurface で索引を上書きせず、
          // その面を reveal する。
          if (this.editorSurfaceBySession.has(session.sessionId)) {
            this.surfaces.get(this.editorSurfaceBySession.get(session.sessionId)!)?.host.reveal();
          } else {
            this.retargetSurface(prevId, session.sessionId);
          }
          // The pages that showed the replaced session move with it, also when an editor face of
          // the new session already exists: retiring below closes whatever still shows the old one.
          this.retargetBrowserSurfaces(prevId, session.sessionId);
          if (prevId && prevId !== session.sessionId) {
            await this.sessionTabRegistry.retireEntry(prevId, session.sessionFile);
          }
          // origin ベースの owner（切替前のセッション）ではなく、張り替え後の実態
          // （新セッション）で宛先を作る。
          const resumeTarget: PostTarget = { to: "session", sessionId: session.sessionId };
          this.clearExtensionUiState(outgoing, resumeTarget);
          this.replayExtensionUiState(resumeTarget);
          this.pushState(resumeTarget);
          this.pushMessages(resumeTarget);
          this.sessionTabRegistry.pushTabs();
          this.pushSystemPrompt(resumeTarget, session.sessionId);
          this.syncSurfaceTitles();
        }
        break;
    }
    bucket?.pickerData.delete(pickerId);
    bucket?.pickerEvents.delete(pickerId);
  }

  // --------------------------------------------------------------------------
  // Inline picker: Resume session
  // --------------------------------------------------------------------------

  /**
   * Where the `/resume` list asked from `origin` goes: to every face that shows `owner`, the
   * session it was asked for. Restricted access sends it to `origin` alone.
   */
  protected sessionListTarget(owner: string, _origin: SurfaceId | undefined): PostTarget {
    return { to: "session", sessionId: owner };
  }

  /**
   * The id a `/resume` row is answered with; the row's file is looked up from it. Default: the file
   * path. Restricted access sends no file path to a page, so it uses the session id.
   */
  protected resumeItemId(session: SessionInfo): string {
    return session.path;
  }

  /**
   * Whether the session registry may open `file` although the shared host does not own it: a copy
   * this host made to show read-only (Restricted access: the VS Code history). Default: none.
   */
  protected viewOnlySessionFile(_file: string): boolean {
    return false;
  }

  protected async showSessionQuickPick(origin?: SurfaceId): Promise<void> {
    const cwd = resolveWorkspaceCwd(this.sessionCwd);

    try {
      const sessions = await this.listHostSessions(cwd);
      if (sessions.length === 0) {
        platform().ui.notify("info", "No previous sessions found");
        return;
      }

      // Count valid checkpoints per session id (workspace-scoped storage).
      const cpCountBySession = new Map<string, number>();
      for (const c of this.checkpointManager.getCheckpoints()) {
        cpCountBySession.set(c.sessionId, (cpCountBySession.get(c.sessionId) ?? 0) + 1);
      }

      // U-O3: an origin identifies the requesting face's own session (same
      // fallback as originEntry). The command-palette call site (resumeSession(),
      // §2.3) passes no origin, so it keeps the ownerless behavior: owner =
      // active session id at call time (U-B, §1.2).
      const owner = origin
        ? (this.originEntry(origin)?.sessionId ?? NO_ACTIVE_SESSION_OWNER)
        : (this.sessionTabRegistry.activeSessionId ?? NO_ACTIVE_SESSION_OWNER);
      const state = this.ownerDialogState(owner);
      const pathMap = new Map<string, string>();
      state.resumeSessionIds.clear();
      const items: ListEntry[] = sessions.map((s) => {
        const id = this.resumeItemId(s);
        pathMap.set(id, s.path);
        state.resumeSessionIds.set(s.path, s.id);
        const cpCount = cpCountBySession.get(s.id) ?? 0;
        const cpStr = cpCount > 0 ? ` · ${cpCount} checkpoint${cpCount === 1 ? "" : "s"}` : "";
        return {
          id,
          label: s.name ?? s.firstMessage.slice(0, 80),
          description: formatRelativeTime(s.modified),
          detail: `${s.messageCount} messages${cpStr} · ${s.firstMessage.slice(0, 120)}`,
          searchText: s.id,
          bold: s.name != null,
        };
      });

      state.pickerData.set("resume", pathMap);
      const event: ViewBoundMsg = {
        kind: "item_list",
        pickerId: "resume",
        title: "Resume Session",
        items,
        sessionId: owner,
      };
      const target = this.sessionListTarget(owner, origin);
      // A list that goes to one face is not sent again to the other faces of the session.
      if (target.to === "session") state.pickerEvents.set("resume", event);
      this.postEvent(target, event);
    } catch (e) {
      platform().ui.notify(
        "error",
        `Failed to list sessions: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Copy the last assistant text of the session `origin` shows. Without an origin (the command
   * palette), the surface the user last used decides; with none, the active tab's session does.
   */
  async copyLastMessage(origin?: SurfaceId): Promise<void> {
    const session = this.resolveCommandSession(origin);
    if (!session?.messages.length) {
      platform().ui.notify("info", "No messages to copy");
      return;
    }
    const text = session.getLastAssistantText();
    if (!text) {
      platform().ui.notify("info", "No assistant message to copy");
      return;
    }
    await this.copyAndSay(text, "Copied to clipboard");
  }

  async copyMessagesAsMarkdown(scope: "all" | "last" | "turn", origin?: SurfaceId): Promise<void> {
    const session = this.resolveCommandSession(origin);
    const sm = session?.sessionManager;
    if (!session || !sm) {
      platform().ui.notify("info", "No session");
      return;
    }

    const fmtTokens = (n: number) =>
      n < 1000 ? String(n) : n < 10000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`;
    const fmtCost = (n: number) => `$${n < 0.01 ? n.toPrecision(2) : n.toFixed(2)}`;

    const extractMarkdown = (msg: any, toolResults: Map<string, any>): string => {
      if (typeof msg.content === "string") return msg.content;
      if (!Array.isArray(msg.content)) return "";
      const parts: string[] = [];
      for (const c of msg.content) {
        if (c.type === "text" && c.text?.trim()) {
          parts.push(c.text.trim());
        } else if (c.type === "thinking" && c.thinking?.trim()) {
          parts.push(
            `<details><summary>Thinking...</summary>\n\n${c.thinking.trim()}\n\n</details>`,
          );
        } else if (c.type === "toolCall") {
          const toolName = c.name || "Tool Call";
          let argsStr = "";
          try {
            argsStr =
              typeof c.arguments === "string"
                ? JSON.stringify(JSON.parse(c.arguments), null, 2)
                : JSON.stringify(c.arguments, null, 2);
          } catch {
            argsStr = String(c.arguments ?? "");
          }
          const lines: string[] = [`**${toolName}**`];
          if (argsStr) {
            lines.push("Input");
            lines.push("```json\n" + argsStr + "\n```");
          }
          const tr = toolResults.get(c.id);
          if (tr) {
            const output =
              tr.content
                ?.filter((x: any) => x.type === "text")
                .map((x: any) => x.text)
                .join("\n") || "";
            if (output) {
              lines.push("Output");
              lines.push("```\n" + output + "\n```");
            }
          }
          parts.push(lines.join("\n"));
        }
      }
      if (msg.usage) {
        const u: string[] = [];
        if (msg.usage.input) u.push(`↑${fmtTokens(msg.usage.input)}`);
        if (msg.usage.output) u.push(`↓${fmtTokens(msg.usage.output)}`);
        if (msg.usage.cacheRead) u.push(`R${fmtTokens(msg.usage.cacheRead)}`);
        if (msg.usage.cacheWrite) u.push(`W${fmtTokens(msg.usage.cacheWrite)}`);
        if (msg.usage.cost?.total) u.push(fmtCost(msg.usage.cost.total));
        if (u.length) parts.push("`" + u.join(" ") + "`");
      }
      return parts.join("\n\n");
    };

    // Build ordered list of displayable blocks from session entries
    const entries = sm.getEntries();

    // Collect toolResult messages for lookup by toolCallId
    const toolResults = new Map<string, any>();
    for (const entry of entries) {
      if (entry.type === "message" && "message" in entry) {
        const msg = (entry as any).message;
        if (msg?.role === "toolResult" && msg.toolCallId) {
          toolResults.set(msg.toolCallId, msg);
        }
      }
    }

    const blocks: { role: string; text: string }[] = [];
    for (const entry of entries) {
      if (entry.type === "message" && "message" in entry) {
        const msg = (entry as any).message;
        if (msg?.role === "user" || msg?.role === "assistant") {
          const text = extractMarkdown(msg, toolResults);
          if (text.trim()) {
            blocks.push({ role: msg.role === "assistant" ? "Assistant" : "User", text });
            // Insert Todolist Steps inline after assistant messages that contain a todo_write call
            if (msg.role === "assistant" && Array.isArray(msg.content)) {
              const todoCall = (msg.content as any[]).find(
                (c) => c?.type === "tool_use" && c?.name === "todo_write",
              );
              const todos = todoCall?.input?.todos as
                | Array<{
                    id?: string;
                    text: string;
                    status?: "draft" | "pending" | "in_progress" | "completed";
                  }>
                | undefined;
              if (Array.isArray(todos) && todos.length > 0) {
                const stepsList = todos
                  .map((t, i) => `${i + 1}. [${t.status === "completed" ? "x" : " "}] ${t.text}`)
                  .join("\n");
                blocks.push({ role: `Todolist (${todos.length})`, text: stepsList });
              }
            }
          }
        }
      } else if (entry.type === "custom" && (entry as any).display !== false) {
        const content = (entry as any).content ?? (entry as any).data?.content;
        if (typeof content === "string" && content.trim()) {
          blocks.push({ role: "System", text: content });
        }
      }
    }

    if (blocks.length === 0) {
      platform().ui.notify("info", "No messages to copy");
      return;
    }

    if (scope === "last") {
      for (let i = blocks.length - 1; i >= 0; i--) {
        if (blocks[i]!.role === "Assistant") {
          await this.copyAndSay(blocks[i]!.text, "Copied last message");
          return;
        }
      }
      platform().ui.notify("info", "No assistant message to copy");
    } else if (scope === "turn") {
      await this.copyTurnViaPicker(blocks, session.sessionId);
    } else {
      const md = blocks.map((b) => `## ${b.role}\n\n${b.text}`).join("\n\n---\n\n");
      await this.copyAndSay(md, `Copied ${blocks.length} messages`);
    }
  }

  /** Show item_list picker to select and copy a turn. */
  private async copyTurnViaPicker(
    blocks: { role: string; text: string }[],
    owner: string,
  ): Promise<void> {
    const turns: { role: string; blocks: { role: string; text: string }[] }[] = [];
    for (const b of blocks) {
      const primary = b.role.startsWith("Plan Steps") ? "Assistant" : b.role;
      const prev = turns[turns.length - 1];
      if (prev && prev.role === primary) {
        prev.blocks.push(b);
      } else {
        turns.push({ role: primary, blocks: [b] });
      }
    }
    if (turns.length === 0) return;

    const items: ListEntry[] = turns.map((t, i) => {
      const preview = t.blocks[0]!.text.replace(/[\r\n]+/g, " ").slice(0, 80);
      const msgCount = t.blocks.length === 1 ? "" : ` (${t.blocks.length} blocks)`;
      return { id: String(i), label: `${t.role}${msgCount}`, description: preview };
    });

    const selected = await this.selectViaWebView("copy-turn", "Copy Turn", items, undefined, owner);
    if (selected === null) return;

    const turn = turns[Number(selected)];
    if (!turn) return;

    const md = turn.blocks.map((b) => `## ${b.role}\n\n${b.text}`).join("\n\n");
    await this.copyAndSay(md, `Copied ${turn.role} turn`);
  }

  // --------------------------------------------------------------------------
  // Command handling
  // --------------------------------------------------------------------------

  // --------------------------------------------------------------------------
  // Command policy (web host design 2.5). The extension allows every command (today's
  // behavior); a host that supports fewer refuses the rest here, not only in its UI.
  // --------------------------------------------------------------------------

  /** Whether a message of `kind` from face `origin` may run. */
  protected routeAllowed(_kind: HostBoundMsg["kind"], _origin: SurfaceId): boolean {
    return true;
  }

  /**
   * Whether face `origin` may answer the dialogs of the session it shows, and whether its re-init
   * settles them. Every face may in the extension; Restricted access lets only the writer.
   */
  protected dialogAnswerAllowed(_origin: SurfaceId): boolean {
    return true;
  }

  /**
   * Whether a dialog that names no owner session may be shown, owned by the active session. False:
   * it settles as cancelled at once (Restricted access, where the active session may be anyone's).
   */
  protected ownerlessDialogsAllowed(): boolean {
    return true;
  }

  /** The member behind face `origin`, recorded in the origin of its commands. None in the extension. */
  protected originMember(_origin: SurfaceId): OriginMember | undefined {
    return undefined;
  }

  /**
   * Whether picking a session in `/resume` replaces the session `origin` shows, in its tab, for
   * every face that shows it (the extension). False: only `origin` moves, to a tab of its own, and
   * the session it showed stays open.
   */
  protected resumeReplacesSession(_origin: SurfaceId): boolean {
    return true;
  }

  /** The session whose todolist progress a snapshot of `sessionId` carries: the active one here. */
  protected todolistSessionOf(_sessionId: string): string | undefined {
    return this.sessionTabRegistry.activeSessionId;
  }

  /** Match the SDK command lookup, not the UI catalog's deduplicated labels. */
  protected isExtensionCommand(text: string, origin: SurfaceId): boolean {
    return this.extensionCommandFor(
      this.normalizeSlashLine(text),
      this.originSession(origin) ?? this.session,
    );
  }

  private extensionCommandFor(text: string, session: AgentSession | undefined): boolean {
    if (!text.startsWith("/")) return false;
    const end = text.indexOf(" ");
    const name = end < 0 ? text.slice(1) : text.slice(1, end);
    return session?.extensionRunner?.getCommand(name) !== undefined;
  }

  /** Whether a command label, as classifyCommandLabel reads it, may run. */
  protected execCommandAllowed(_command: ClassifiedCommandLabel, _origin: SurfaceId): boolean {
    return true;
  }

  /** Whether a typed line may run; checked before the built-ins `submit` handles itself. */
  protected submitAllowed(_text: string, _origin: SurfaceId): boolean {
    return true;
  }

  /** Whether a user shell command (`!`, `/bash`) may run; the guard behind all of its entries. */
  protected userBashAllowed(_origin: SurfaceId): boolean {
    return true;
  }

  /** Whether the answer `itemId` to the inline picker `pickerId` may be used. */
  protected pickerAllowed(_pickerId: string, _itemId: string, _origin: SurfaceId): boolean {
    return true;
  }

  /**
   * Run the `/browser` operation `words` names for face `origin`. A host without Browser Access
   * refuses it; the extension serves it (browser-access-operations.ts).
   */
  protected async runBrowserOperation(
    _words: string | undefined,
    origin: SurfaceId,
  ): Promise<void> {
    this.refuseCommand("/browser", origin);
  }

  /** Tell face `origin` that `what` was refused by one of the checks above. */
  protected refuseCommand(what: string, origin: SurfaceId): void {
    this.postEvent(
      { to: "surface", surfaceId: origin },
      { kind: "notice", text: `Not available here: ${what}` },
    );
  }

  /**
   * Face `origin` closed its tree, or pressed Escape in it, with a branch summary pending. The
   * session's own summary has been aborted by then; a host that runs a summary of its own (a
   * branch summary that does not navigate) stops it here when it is the one `origin` started.
   */
  protected onTreeAbortSummary(_origin: SurfaceId, _operationId?: number): void {}

  protected async handleCommand(cmd: AddressedHostBoundMsg): Promise<void> {
    let composerOwner: string | undefined;
    let composerRequestId: string | undefined;
    if (cmd.kind === "composer_dispatch") {
      const context = cmd.context;
      const surface = this.surfaces.get(cmd.origin);
      const binding = this.composerBindings.get(cmd.origin);
      if (
        !context ||
        typeof context.requestId !== "string" ||
        !context.requestId ||
        !surface ||
        !binding ||
        binding.sessionId !== context.sessionId ||
        binding.revision !== context.bindingRevision ||
        this.displayedSessionId(surface) !== context.sessionId ||
        !this.sessionTabRegistry.sessionRegistry.has(context.sessionId) ||
        !isComposerAction(cmd.action)
      ) {
        this.postEvent(
          { to: "surface", surfaceId: cmd.origin },
          {
            kind: "composer_rejected",
            requestId: context?.requestId ?? "",
            sessionId: context?.sessionId ?? "",
            reason:
              "The chat changed before this message could be sent. Retry in the original chat.",
          },
        );
        return;
      }
      composerOwner = context.sessionId;
      composerRequestId = context.requestId;
      cmd = { ...cmd.action, origin: cmd.origin };
    } else if (["submit", "submit_rich", "steer", "follow_up"].includes(cmd.kind)) {
      this.postEvent(
        { to: "surface", surfaceId: cmd.origin },
        {
          kind: "fault",
          error: "This message has no composer binding. Reload the chat before retrying.",
        },
      );
      return;
    }
    // Runtime messages from the WebView are outside the compile-time HostBoundMsg
    // guarantee (implementation-bug detection, not malice/version skew). Object.hasOwn
    // rejects inherited Object.prototype members (e.g. a "toString" kind) that a bare
    // index access would otherwise resolve and slip past this warn (S4, 10-review L1).
    if (!Object.hasOwn(this.commandRoutes, cmd.kind)) {
      console.warn("[handleCommand] unhandled kind:", (cmd as { kind?: unknown }).kind);
      return;
    }
    // Correlated-union degradation cast (TypeScript can't prove the indexed handler
    // accepts the whole union). Each table value is fully typed via `Extract`, so no
    // safety is lost here.
    const handler = this.commandRoutes[cmd.kind] as (
      c: AddressedHostBoundMsg,
    ) => void | Promise<void>;
    // A missing origin is an implementation bug, not version skew — warn and fall back
    // to the active surface so a {to:"surface"} reply (e.g. cancel's fault) still
    // reaches it instead of silently dropping (isAddressed would otherwise see a
    // surfaceId that matches nothing).
    const origin =
      typeof cmd.origin === "string" && cmd.origin !== ""
        ? cmd.origin
        : (this.activeSurface()?.id ?? "");
    if (origin !== cmd.origin) {
      console.warn("[handleCommand] message without origin:", cmd.kind);
    }
    if (!this.routeAllowed(cmd.kind, origin)) {
      this.refuseCommand(cmd.kind, origin);
      return;
    }
    // Everything this command starts, however late it runs, knows which face asked and which
    // session that face showed (browserOriginFace).
    const surface = this.surfaces.get(origin);
    const member = this.originMember(origin);
    const started: OriginContext = {
      surfaceId: origin,
      sessionId: composerOwner ?? (surface ? this.displayedSessionId(surface) : undefined),
      fromBrowser: surface?.kind === "browser",
      composer: composerOwner !== undefined,
      ...(composerRequestId !== undefined ? { composerRequestId } : {}),
      ...(member ? { member } : {}),
    };
    await runWithOrigin(started, () => handler({ ...cmd, origin }));
  }

  /**
   * The face the running command came from, when it is attached and shows `sessionId` now: the
   * face a `/handoff` was typed on, moved to the new session, shows that session. Undefined for
   * work with no face behind it, and for a face that shows another session.
   */
  protected originSurfaceShowing(sessionId: string): SurfaceId | undefined {
    const origin = currentOrigin();
    if (!origin) return undefined;
    const surface = this.surfaces.get(origin.surfaceId);
    if (!surface || this.displayedSessionId(surface) !== sessionId) return undefined;
    return surface.id;
  }

  /**
   * The browser page the work running now started from, when it can still be answered there: the
   * page is attached and shows the session it showed when its command began. A page that has gone,
   * or followed a `/new` to another session, is no longer where the work belongs, and neither is
   * work with no browser page behind it (a VS Code face's command, a command of the palette).
   */
  protected browserOriginFace(
    origin: OriginContext | undefined = currentOrigin(),
  ): Extract<CoreSurface, { kind: "browser" }> | undefined {
    if (!origin) return undefined;
    const surface = this.surfaces.get(origin.surfaceId);
    if (surface?.kind !== "browser") return undefined;
    if (origin.sessionId === undefined || this.displayedSessionId(surface) !== origin.sessionId) {
      return undefined;
    }
    return surface;
  }

  /**
   * A notification raised by work that a browser page started goes to that page as a notice.
   * False: the work is not the page's, or the page cannot be answered any more, and the host shows
   * the notification as it always did.
   */
  noticeToBrowserOrigin(origin: OriginContext, text: string): boolean {
    const face = this.browserOriginFace(origin);
    if (!face) return false;
    this.postEvent({ to: "surface", surfaceId: face.id }, { kind: "notice", text });
    return true;
  }

  /**
   * A modal question raised by work that a browser page started is asked in the session that page
   * shows, so it appears on every face of that session (the first answer is the one taken). What
   * is not one of `items` (Cancel, or no answer) comes back as undefined, as a dismissed
   * notification does. Undefined instead of a promise: not the page's work, as for
   * {@link noticeToBrowserOrigin}.
   */
  askAtBrowserOrigin(
    origin: OriginContext,
    message: string,
    items: readonly string[],
  ): Promise<string | undefined> | undefined {
    const face = this.browserOriginFace(origin);
    if (!face) return undefined;
    return this.confirmViaWebView(
      message,
      [...items, "Cancel"],
      undefined,
      this.displayedSessionId(face),
    ).then((choice) => (choice !== null && items.includes(choice) ? choice : undefined));
  }

  /**
   * A copy made by work that a browser page started goes to that page as a card with a Copy
   * button: the page writes its own device's clipboard on the user's click, which a browser
   * accepts where a write from a message that arrived on the socket is refused. The card shows
   * the text cut at 256 KiB; the Copy button writes all of it. True: the work is a page's, and
   * the PC's clipboard stays untouched, also when the page has gone and the text is dropped.
   * False: not a page's work. A page that follows another session by now still gets the card:
   * the user asked on it and is still looking at it.
   */
  copyToBrowserOrigin(origin: OriginContext, text: string): boolean {
    const surface = this.surfaces.get(origin.surfaceId);
    if (surface?.kind !== "browser") return origin.fromBrowser === true;
    this.postEvent(
      { to: "surface", surfaceId: surface.id },
      { kind: "info", title: "Copy", body: textForBrowserCard(text), copyText: text },
    );
    return true;
  }

  /** Copy `text` and say `done`, unless the text went to a page's card, which is the answer itself. */
  private async copyAndSay(text: string, done: string): Promise<void> {
    if ((await platform().env.clipboardWrite(text)) === false) return;
    platform().ui.notify("info", done);
  }

  /**
   * kind → handler routing table. The mapped type {@link HostCommandHandlers}
   * (indexed over `HostBoundMsg["kind"]`) forces an entry for every command kind, so
   * adding a kind to the protocol without a handler is a compile error — this is the
   * exhaustiveness guarantee (equivalent to `default: assertNever(cmd)`, and it also
   * makes "declared but forgotten in the dispatcher" structurally impossible). Each
   * value receives its `Extract`-narrowed cmd, so field access needs no cast.
   *
   * Behavior is verbatim vs the former switch: awaited handlers return their promise
   * (the dispatcher awaits it); fire-and-forget handlers (checkpoint 5 kinds,
   * `oauth_start`, `overlay_focus`) never hand an awaited promise back to the caller.
   */
  private readonly commandRoutes: HostCommandHandlers = {
    composer_dispatch: () => {},
    init: (cmd) => this.handleInit(cmd.origin),

    set_system_prompt: (cmd) => {
      const sid = this.originSession(cmd.origin)?.sessionId;
      const text = cmd.text;
      if (sid && text) {
        this.sessionSystemPrompts.set(sid, text);
      } else if (sid) {
        this.sessionSystemPrompts.delete(sid);
      }
    },

    exec_command: (cmd) => this.executeCommandByLabel(cmd.label, cmd.origin),

    submit: (cmd) => this.handleSubmit(cmd),

    edit_and_resend: (cmd) => this.handleEditAndResend(cmd),

    branch_switch: async (cmd) => {
      if (this.refuseForeignTreeCommand(cmd, "tree_navigate_result")) return;
      await this.handleBranchSwitch(cmd);
    },

    submit_rich: (cmd) => this.handleSubmitRich(cmd),

    cancel: async (cmd) => {
      const session = this.originSession(cmd.origin);
      if (!session) {
        this.postEvent(
          { to: "surface", surfaceId: cmd.origin },
          {
            kind: "fault",
            error:
              "This chat is no longer attached to a live session. Switch to another tab, or reload the window.",
          },
        );
        return;
      }
      // SDK abort() leaves queued steer/follow-up in the agent queue, where the next
      // prompt's initial steering poll would deliver them with the new input. Drop
      // them and hand the text back to the submitting face, as the pi CLI's Escape
      // does (restoreQueuedMessagesToEditor) — but only after abort() settles: a
      // steer the loop already drained is still listed until its message_start, and
      // the loop still persists it after an abort, so clearing earlier would restore
      // text that also lands in the transcript.
      await session.abort();
      const { steering, followUp } = session.clearQueue();
      const queued = [...steering, ...followUp];
      if (queued.length > 0) {
        this.postEvent(
          { to: "surface", surfaceId: cmd.origin },
          { kind: "inject_text", text: queued.join("\n\n"), raw: true },
        );
      }
    },

    steer: (cmd) => this.enqueueUserMessage(cmd.text, "steer", cmd.origin),

    follow_up: (cmd) => this.enqueueUserMessage(cmd.text, "followUp", cmd.origin),

    set_thinking: (cmd) => this.applyThinkingLevel(this.originSession(cmd.origin), cmd.level),

    choose_model: (cmd) => this.authModelController.sendModelList(cmd.origin),

    apply_model: (cmd) =>
      this.authModelController.applyModelSelection(
        cmd.modelId,
        cmd.provider,
        cmd.origin,
        cmd.requestId,
      ),

    model_picker_closed: (cmd) =>
      this.authModelController.closeModelPicker(cmd.origin, cmd.requestId),

    tab_switch: (cmd) => this.sessionTabRegistry.handleTabSwitch(cmd.sessionId, cmd.sessionPath),

    tab_close: (cmd) => this.sessionTabRegistry.handleTabClose(cmd.sessionId),

    open_waiting_session: (cmd) => this.openWaitingSession(cmd.origin, cmd.sessionId),

    new_session: async (cmd) => {
      await this.newSession({ origin: cmd.origin, followOrigin: true });
    },

    compact: (cmd) => this.compactSession(cmd.instructions, cmd.origin),

    resume: (cmd) => this.showSessionQuickPick(cmd.origin),

    run_cmd: (cmd) => this.showCommandQuickPick(cmd.origin),

    stats: (cmd) => this.showSessionStats(cmd.origin),

    copy_last: (cmd) => this.copyLastMessage(cmd.origin),

    copy_messages: (cmd) => this.copyMessagesAsMarkdown(cmd.scope ?? "last", cmd.origin),

    rename: (cmd) => this.nameSession(undefined, cmd.origin),

    reload: (cmd) => this.reloadSession(this.reloadTargetOf(cmd.origin)),

    tree_navigate: async (cmd) => {
      if (this.refuseForeignTreeCommand(cmd, "tree_navigate_result")) return;
      await this.handleTreeNavigate(
        cmd.origin,
        cmd.targetId,
        false,
        cmd.scrollToId,
        this.treeOpIdsOf(cmd),
      );
    },

    tree_navigate_with_summary: async (cmd) => {
      if (this.refuseForeignTreeCommand(cmd, "tree_navigate_result")) return;
      await this.handleTreeNavigate(
        cmd.origin,
        cmd.targetId,
        true,
        undefined,
        this.treeOpIdsOf(cmd),
      );
    },

    tree_abort_summary: (cmd) => {
      if (this.refuseForeignTreeCommand(cmd)) return;
      const ids = this.treeOpIdsOf(cmd);
      if (ids !== undefined) {
        // Tagged: the abort names the operation it stops. A branch op goes through the provider's
        // S abort (matched by operation); a navigation op may only reach the SDK's own summary
        // controller, never the S one. Unknown or stale operations answer nothing.
        if (
          ids.owner === undefined ||
          ids.treeInstanceId === undefined ||
          ids.operationId === undefined
        )
          return;
        const op = this.treeOps.get(this.treeOpKey(cmd.origin, ids.owner));
        if (!op || op.operationId !== ids.operationId || op.treeInstanceId !== ids.treeInstanceId)
          return;
        if (op.kind === "branch") {
          this.onTreeAbortSummary(cmd.origin, ids.operationId);
          return;
        }
        this.sessionTabRegistry.sessionRegistry.get(ids.owner)?.session.abortBranchSummary();
        return;
      }
      this.originSession(cmd.origin)?.abortBranchSummary();
      this.onTreeAbortSummary(cmd.origin);
    },

    tree_closed: (cmd) => {
      // T2: the webview closed the tree it shows; drop that record so no re-show brings it back.
      // A tagged close names its instance: an older instance's late close must not drop a newer
      // record, and a close that ends a visible-wait operation retires it (its terminal would
      // answer nobody). A plain move's pending result is still owed and survives the close.
      if (cmd.treeInstanceId !== undefined) {
        if (cmd.sessionId === undefined) return;
        const record = this.treeRecordFor(cmd.origin, cmd.sessionId);
        if (record && record.treeInstanceId === cmd.treeInstanceId) {
          this.deleteTreeRecord(cmd.origin, cmd.sessionId);
        }
        if (cmd.operationId !== undefined) {
          const key = this.treeOpKey(cmd.origin, cmd.sessionId);
          const op = this.treeOps.get(key);
          if (op && op.operationId === cmd.operationId && op.kind !== "navigate-plain") {
            this.treeOps.delete(key);
          }
        }
        return;
      }
      // A command without a session names the one the face shows, as the tree it closed did.
      const sessionId = cmd.sessionId ?? this.originEntry(cmd.origin)?.sessionId;
      if (sessionId === undefined) return;
      this.deleteTreeRecord(cmd.origin, sessionId);
    },

    pick_item: (cmd) => this.handlePickerSelect(cmd.pickerId, cmd.itemId, cmd.origin),

    cmd_arg_complete: (cmd) => this.completeCommandArguments(cmd),

    // P3 fix: this face just told us it has focus — this is now the ONLY write
    // path for lastActiveSurfaceId (handleCommand no longer bookkeeps it from
    // every inbound kind; see activeSurface()'s doc comment for why).
    // A browser page is not a VS Code face: it is never "the face the user is looking at", so
    // its focus is not recorded (it would send activeSurface-addressed replies to the page).
    surface_focus: (cmd) => {
      if (this.surfaces.has(cmd.origin) && this.browserFaceOf(cmd.origin) === undefined) {
        this.lastActiveSurfaceId = cmd.origin;
      }
    },

    // U-A2: owner-checked — takePendingResolver rejects a responder not currently
    // displaying the dialog's owner session (§2.2). The first answer is the one taken; the
    // dialog is then closed on every face of the session, which would otherwise keep showing it.
    confirm_result: (cmd) => {
      const resolve = this.takePendingResolver((s) => s.confirms, cmd.confirmId, cmd.origin);
      if (!resolve) return;
      this.dismissAnsweredDialog(cmd.confirmId, cmd.origin);
      resolve(cmd.choice);
    },

    input_result: (cmd) => {
      const resolve = this.takePendingResolver((s) => s.inputs, cmd.inputId, cmd.origin);
      if (!resolve) return;
      this.dismissAnsweredDialog(cmd.inputId, cmd.origin);
      resolve(cmd.value);
    },

    // Owner-checked like confirm_result. Answers that do not fit the questions (a page is not
    // trusted to send only what its form offers) are not taken: the form keeps waiting, and the
    // face keeps showing it, since nothing dismisses it.
    ask_user_result: (cmd) => {
      if (cmd.answers !== null) {
        const pending = [...this.dialogsByOwner.values()]
          .map((state) => state.askUsers.get(cmd.dialogId))
          .find((entry) => entry !== undefined);
        const asked = pending?.event as { questions?: AskUserQuestion[] } | undefined;
        if (!asked?.questions || !answersFit(asked.questions, cmd.answers)) return;
      }
      const resolve = this.takePendingResolver((s) => s.askUsers, cmd.dialogId, cmd.origin);
      if (!resolve) return;
      this.dismissAnsweredDialog(cmd.dialogId, cmd.origin);
      resolve(cmd.answers);
    },

    project_create: (cmd) =>
      this.projectSelector.createInteractive(
        this.originEntry(cmd.origin)?.sessionId,
        cmd.origin,
        cmd.requestId,
      ),

    ext_overlay_key: (cmd) => {
      this.overlayEntry(cmd.origin, cmd.overlayId)?.uiContext?.handleOverlayKey(
        cmd.overlayId,
        cmd.key,
        cmd.modifiers,
      );
    },

    ext_overlay_paste: (cmd) => {
      this.overlayEntry(cmd.origin, cmd.overlayId)?.uiContext?.handleOverlayPaste(
        cmd.overlayId,
        cmd.text,
      );
    },

    ext_overlay_text: (cmd) => {
      this.overlayEntry(cmd.origin, cmd.overlayId)?.uiContext?.handleOverlayText(
        cmd.overlayId,
        cmd.text,
      );
    },

    ext_overlay_click: (cmd) => {
      this.overlayEntry(cmd.origin, cmd.overlayId)?.uiContext?.handleOverlayClick(
        cmd.overlayId,
        cmd.line,
        cmd.rev,
      );
    },

    ext_custom_dismiss: (cmd) => {
      this.overlayEntry(cmd.origin, cmd.overlayId)?.uiContext?.dismissOverlay(cmd.overlayId);
    },

    ext_viewport_width: (cmd) => {
      this.viewportWidthBySurface.set(cmd.origin, cmd.columns);
      // The session's width is the one representativeViewportWidth picks (a VS Code face
      // before a browser page), not the width of whichever surface reported last.
      const entry = this.originEntry(cmd.origin);
      entry?.uiContext?.setViewportWidth(this.representativeViewportWidth(entry.sessionId));
    },

    markdown_columns: (cmd) => {
      if (Number.isFinite(cmd.columns) && cmd.columns > 0) {
        this.markdownColumnsBySurface.set(cmd.origin, Math.floor(cmd.columns));
      }
    },

    open_external: (cmd) => openLinkFromWebview(cmd.url),

    checkpoint_create: (cmd) =>
      void this.checkpointManager.handleManualCheckpoint(cmd.label, cmd.origin),

    checkpoint_open_menu: (cmd) => {
      // T4: a tree-started menu names its owner; refuse it once the face shows another session.
      if (this.refuseForeignTreeCommand(cmd)) return;
      void this.checkpointManager.openCheckpointMenu(cmd.checkpointIds ?? [], cmd.origin);
    },

    checkpoint_show_diff: (cmd) =>
      void this.checkpointManager.showCheckpointDiff(cmd.id, cmd.path, cmd.origin),

    ...this.platformRoutes(),
  };

  /**
   * `init`: (re)establish the WebView-facing state after a (re)load (H9), addressed
   * to the requesting surface only (§4.2). A brand-new surface's first `init` must
   * not drain — that would cancel dialogs still open on OTHER live surfaces (§4.3).
   * Only a re-init (the same surface reloading its webview) drains, since that is
   * the case H9 protects: the previous instance's awaited dialogs can never be
   * answered once the webview reloads. The same holds for a custom overlay pinned to
   * the surface that shows its session: a re-init resolves it as a Close
   * ({@link dismissOverlaysOnSurface}) instead of leaving `custom()` waiting. An overlay of another
   * session pinned to the surface is held, not resolved; the session's next face draws it again. A re-init has two sources the host cannot tell
   * apart: a webview reload, where the webview has already lost the overlay and drops the
   * close by id, and a composer resync of a live webview (`composer_transition` /
   * `needsResync`), where the close matches the overlay still shown and closes it. Both
   * end as a Close.
   */
  private async handleInit(origin: SurfaceId): Promise<void> {
    this.composerBindings.delete(origin);
    this.surfaceResetGenerations.set(origin, ++this.surfaceResetSeq);
    const surface = this.surfaces.get(origin);
    // U-A2, §2.5: drain only the reloading surface's own displayed-session owner, not
    // every owner — a different surface's dialogs for another session must survive.
    if (surface?.initSeen) {
      // A face that may not answer its session's dialogs (a viewer) leaves them to the one that may.
      if (this.dialogAnswerAllowed(origin)) {
        this.drainPendingDialogsForOwner(
          this.displayedSessionId(surface) ?? NO_ACTIVE_SESSION_OWNER,
        );
      }
      this.dismissOverlaysOnSurface(origin, this.displayedSessionId(surface));
      // T3b: a re-initialised face loses its tree, visible or held: close it and drop the face's
      // records, so the re-show point below brings nothing back. Both a webview reload (no tree
      // left to close) and a live resync end with the tree closed and no record. The summary
      // keeps running; its result stays in the owner session's tree. The close names the highest
      // instance dropped (an instance cutoff): a reset only discards state opened up to it.
      let treeCloseCutoff: number | undefined;
      for (const record of this.treeRecords.get(origin)?.values() ?? []) {
        treeCloseCutoff = Math.max(treeCloseCutoff ?? 0, record.treeInstanceId);
      }
      this.postEvent(
        { to: "surface", surfaceId: origin },
        treeCloseCutoff !== undefined
          ? ({ kind: "tree_close", treeInstanceId: treeCloseCutoff } as any)
          : ({ kind: "tree_close" } as any),
      );
      this.dropTreeRecordsOfSurface(origin);
    }
    if (surface) surface.initSeen = true;
    const target: PostTarget = { to: "surface", surfaceId: origin };
    await this.ensureSession();
    // R-9: ensureSession's early-return branch no longer pushes session_up
    // itself, so the requesting surface needs its own here, addressed the
    // same as every other push in this method. Gated on this.session so a
    // failed ensureSession (fault already posted, this.session stays
    // undefined) does not clear that fault's banner on the same surface.
    if (this.session) this.postEvent(target, { kind: "session_up" });
    // §6: paint THIS surface with the session it displays, not whichever
    // session happens to be active — `own` is `undefined` only when the
    // surface record itself vanished mid-init (race), which keeps today's
    // active-session behavior via pushState/pushMessages's own default.
    const own = surface ? this.displayedSessionId(surface) : undefined;
    this.pushState(target, own);
    this.pushMessages(target, own);
    // Every face gets the extension UI of the session it shows (the sidebar: the
    // active one). A face whose displayed session left the registry gets an empty
    // cache, not another session's UI.
    const ownCache =
      own === undefined
        ? this.uiCache
        : (this.sessionTabRegistry.sessionRegistry.get(own)?.uiCache ?? createSessionExtUiCache());
    this.replayExtensionUiState(target, ownCache);
    if (own) {
      this.replayPendingDialogs(target, own);
      this.reshowOverlays(origin, own);
      // A record can only exist for a face that kept its webview (T3b dropped it on re-init),
      // so this reshows nothing on the init that follows a reload or a resync.
      this.reshowTree(origin, own);
    }
    this.pushSystemPrompt(target, own);
    this.sessionTabRegistry.pushTabs(target);
    this.pushCommandList(target, own);
    this.pushUiConfig(target);
    await this.projectSelector.loadProjectIndex();
    if (own) {
      this.projectSelector.restoreProjectFromState(own, target);
    }
  }

  private async handleSubmit(
    cmd: Extract<HostBoundMsg, { kind: "submit" }> & { origin: SurfaceId },
  ): Promise<void> {
    const text: string = this.normalizeSlashLine(cmd.text);
    if (!this.submitAllowed(text, cmd.origin)) {
      this.refuseCommand(text.trim().split(/\s/, 1)[0] ?? "", cmd.origin);
      // The webview marked itself streaming when it sent the line, and a notice leaves that
      // alone; the snapshot carries the session's real streaming state back.
      this.pushState(
        { to: "surface", surfaceId: cmd.origin },
        this.originEntry(cmd.origin)?.sessionId,
      );
      return;
    }
    if (text.trimEnd() === "/new") {
      await this.newSession({ origin: cmd.origin, followOrigin: true });
      return;
    }
    if (text.trimEnd() === "/resume") {
      await this.showSessionQuickPick(cmd.origin);
      return;
    }
    if (text.trimEnd() === "/fork") {
      await this.forkFromSelection(this.originSession(cmd.origin), cmd.origin);
      return;
    }
    // `/browser` is the chat host's, ahead of an extension, skill or prompt of the same name.
    if (classifyCommandLabel(text).kind === "browser") {
      await this.executeCommandByLabel(text, cmd.origin);
      this.pushState(
        { to: "surface", surfaceId: cmd.origin },
        this.originEntry(cmd.origin)?.sessionId,
      );
      return;
    }
    // Owner of this submit = the session the submitting face displays. Held
    // outside the try so the catch below can address the fault at it.
    let owner: string | undefined;
    try {
      const rewritten = this.rewriteAgentSlashCommand(text);
      // Resolution order:
      //   (1) resolve the submitting face's session,
      //   (2) cold start ONLY: bootstrap the first session,
      //   (3) re-resolve, now that a session exists,
      //   (4) still nothing → fault back to the submitting face alone.
      //
      // (2)'s condition MUST stay `!this.session` and must NOT be widened to
      // "originSession(cmd.origin) is undefined". ensureSession()'s early
      // return (a session is alive) is now a true no-op (R-9), so widening
      // would only call it needlessly for an editor face pointing at an
      // already-dropped session — gaining nothing and opening a path into
      // `_doEnsureSession()` while `this.session` is still defined. The states
      // (2) exists for carry `this.session === undefined` (no activeSessionId →
      // displayedSessionId undefined → originEntry falls back to the
      // undefined activeEntry): the very first submit, which starts the
      // window, and a submit during the gap while a close of the active tab
      // places the next session (ensureSession waits for it).
      let session = this.originSession(cmd.origin);
      if (!this.session) {
        await this.ensureSession();
        // ensureSession's catch already posted a fault; nothing more to do.
        if (!this.session) return;
        session = this.originSession(cmd.origin);
      }
      if (!session) {
        // Reachable only for a known origin whose displayed session id is gone
        // from the registry (an editor face left pointing at a disposed
        // session). An unknown origin never lands here — originEntry falls
        // back to activeEntry. Same shape as the `cancel` route.
        this.postEvent(
          { to: "surface", surfaceId: cmd.origin },
          {
            kind: "fault",
            error:
              "This chat is no longer attached to a live session. Switch to another tab, or reload the window.",
          },
        );
        return;
      }
      owner = session.sessionId;
      if (this.refusePromptInFlight(session, cmd.text)) return;
      // `! <command>` / `!! <command>` — the pi CLI's bang notation (modes/interactive/
      // interactive-mode.ts), routed to the same runner as /bash and /bash!. One deliberate
      // difference from the CLI: whitespace is required after the bang, so pasted text and
      // markdown images (`![alt](url)`) still cannot start a command by accident (see
      // cli-differences.md). A bare `!` or `!!` stays a prompt, as before.
      const bangLine = text.trim();
      const bangMark = /^(!!?)[ \t\u3000]/.exec(bangLine)?.[1];
      if (bangMark) {
        const bangCommand = bangLine.slice(bangMark.length).trim();
        if (bangCommand) {
          try {
            await this.runUserBash(cmd.origin, bangCommand, bangMark === "!!");
          } finally {
            // The webview marked itself streaming when it sent the line, and the runner's
            // returns (run, refused, blocked, answered No) do not undo that.
            this.pushState({ to: "surface", surfaceId: cmd.origin }, owner);
          }
          return;
        }
      }
      const prompt = this.rewriteSkillSlashCommand(rewritten, session);
      if (this.sharedHost && !this.submitAllowed(prompt, cmd.origin)) {
        this.refuseCommand(prompt.trim().split(/\s/, 1)[0] ?? "", cmd.origin);
        this.pushState({ to: "surface", surfaceId: cmd.origin }, owner);
        return;
      }
      const unknownToken = this.isUnknownSlashCommand(prompt, session);
      if (unknownToken !== undefined) {
        this.postEvent(
          { to: "session", sessionId: owner },
          {
            kind: "fault",
            error: `Unknown command: /${unknownToken}. Type /help to see available commands.\nInput: ${cmd.text}`,
          },
        );
        return;
      }
      if (this.refuseUncountedRun(session, prompt, cmd.origin, cmd.text)) return;
      // Show the "Processing" indicator immediately on submit, before the
      // agent actually starts. before_agent_start hooks (e.g. the taskflow
      // router's in-process LLM turn) run inside session.prompt() and delay
      // the SDK's agent_start → run_start, which otherwise gates the
      // indicator — so the UI looks frozen until they finish. The real
      // run_start (idempotent) and run_end reconcile/clear this; an error
      // path clears it via the fault below. Addressed at the submitting
      // face's session so this advance indicator lands on the same face set
      // as the SDK-born run_start the subscriber forwards.
      this.postEvent({ to: "session", sessionId: owner }, { kind: "run_start" });
      await this.promptTracked(session, prompt);
    } catch (e) {
      // `owner` is still unset when the throw came from the agent-rewrite
      // (before any session resolved, F3: the skill rewrite moved below
      // session resolution so it reads the addressed session, not the
      // active tab). Fall back to the submitting face so deliver() never
      // drops the fault on an unmatched {to:"session"} target.
      const faultTarget: PostTarget = owner
        ? { to: "session", sessionId: owner }
        : { to: "surface", surfaceId: cmd.origin };
      this.postEvent(faultTarget, {
        kind: "fault",
        error: `Prompt failed: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  /**
   * Move the leaf of the origin face's session to the end of sibling branch `entryId`: the
   * landing entry of {@link BranchIndex.landingTip}, through the same path as a Session Tree move.
   * The reply scrolls to the sibling's bubble, or, when the leaf lands on the sibling itself, to
   * the message it follows.
   */
  private async handleBranchSwitch(
    cmd: Extract<HostBoundMsg, { kind: "branch_switch" }> & { origin: SurfaceId },
  ): Promise<void> {
    const session = this.originSession(cmd.origin);
    if (!session) {
      this.postEvent(
        { to: "surface", surfaceId: cmd.origin },
        {
          kind: "fault",
          error:
            "This chat is no longer attached to a live session. Switch to another tab, or reload the window.",
        },
      );
      return;
    }
    const owner = session.sessionId;
    const faultTarget: PostTarget = { to: "session", sessionId: owner };
    const sm = session.sessionManager;
    const index = this.branchIndexOf(sm);
    const tip = sm.getEntry(cmd.entryId) ? index.landingTip(cmd.entryId) : undefined;
    if (tip === undefined) {
      this.postEvent(faultTarget, {
        kind: "fault",
        error:
          "Branch switch target is no longer in this session (the view was out of date). The message list has been refreshed — please retry.",
      });
      this.pushMessages(faultTarget, owner);
      return;
    }
    let scrollToId = cmd.entryId;
    if (tip === cmd.entryId) {
      const parentId = index.effectiveParent(cmd.entryId);
      if (parentId && sm.getEntry(parentId)?.type === "message") scrollToId = parentId;
    }
    await this.handleTreeNavigate(cmd.origin, tip, false, scrollToId);
  }

  private async handleEditAndResend(
    cmd: Extract<HostBoundMsg, { kind: "edit_and_resend" }> & { origin: SurfaceId },
  ): Promise<void> {
    const entryId: string = cmd.entryId;
    const editedText: string = this.normalizeSlashLine(cmd.text);
    // Owner of this edit & resend = the session the submitting face displays.
    // Resolved up front (no throwing code precedes it in this handler) so the
    // streaming guard, the entry-not-found fault and the catch below all
    // address the same face.
    const session = this.originSession(cmd.origin);
    if (!session) {
      // Same state as handleSubmit's step (4): a known origin whose displayed
      // session id is gone from the registry. Fault the submitting face and
      // stop. Falling through would reach the entry-not-found branch below,
      // whose pushMessages(target, undefined) resolves to the ACTIVE session
      // and repaints this face with an unrelated session's history.
      this.postEvent(
        { to: "surface", surfaceId: cmd.origin },
        {
          kind: "fault",
          error:
            "This chat is no longer attached to a live session. Switch to another tab, or reload the window.",
        },
      );
      return;
    }
    const owner = session.sessionId;
    const faultTarget: PostTarget = { to: "session", sessionId: owner };
    if (session.isStreaming) {
      this.postEvent(faultTarget, {
        kind: "fault",
        error:
          "Cannot create branch while agent is streaming. Cancel the current response or wait for it to finish.",
      });
      return;
    }
    if (this.refusePromptInFlight(session, editedText)) return;
    try {
      // Navigate to the *parent* of the user message, not the message itself.
      // This ensures the new prompt is inserted as a sibling of the original message,
      // creating a proper branch. Navigating to the message itself would place the
      // new prompt after any auto-inserted entries (e.g. task-list custom), making
      // it appear as a continuation rather than a branch.
      const sm = session.sessionManager;
      const entry = sm?.getEntry(entryId);
      // Fail-visible guard (crosstab branch-fail): the edit button's entryId can be
      // stale when a rendered bubble is reused across a tab/branch switch. If it does
      // not resolve to an entry in THIS session, navigateTree would no-op and the
      // resend would linear-append to the thread tail instead of branching. Abort and
      // resync the view rather than silently corrupting the timeline.
      if (!entry) {
        this.postEvent(faultTarget, {
          kind: "fault",
          error:
            "Edit & resend target is no longer in this session (the view was out of date). The message list has been refreshed — please retry.",
        });
        this.pushMessages(faultTarget, owner);
        return;
      }
      // R3 (08-review-dev.md): the guard must run BEFORE handleTreeNavigate
      // below, not next to session.prompt() — faulting after the navigate
      // call would leave the session tree rewound to the parent entry with
      // no new message (stranded state on the fault path). The rewrite
      // chain moves up with it so the guard checks the same string that
      // would have been sent.
      const rewritten = this.rewriteAgentSlashCommand(editedText);
      const finalPrompt = this.rewriteSkillSlashCommand(rewritten, session);
      if (this.sharedHost && !this.submitAllowed(finalPrompt, cmd.origin)) {
        this.refuseCommand(finalPrompt.trim().split(/\s/, 1)[0] ?? "", cmd.origin);
        return;
      }
      const unknownToken = this.isUnknownSlashCommand(finalPrompt, session);
      if (unknownToken !== undefined) {
        this.postEvent(faultTarget, {
          kind: "fault",
          error: `Unknown command: /${unknownToken}. Type /help to see available commands.`,
        });
        return;
      }
      // A command only pi-studio runs is never dispatched on this path, so it would reach the
      // model as literal text once the tree has moved. Refuse it here, as the submit paths do.
      const builtInToken = this.builtInOnlyToken(finalPrompt, session);
      if (builtInToken !== undefined) {
        this.postEvent(faultTarget, {
          kind: "fault",
          error: `/${builtInToken} is a pi-studio command and can't be resent from an edited message.`,
        });
        return;
      }
      const navigateTarget = entry.parentId ?? entryId;
      const navigated = await this.handleTreeNavigate(
        cmd.origin,
        navigateTarget,
        false,
        undefined,
        undefined,
        { omitBranchPoint: true },
      );
      if (!navigated) {
        // Navigation failed or was cancelled: do NOT prompt (would append to the tail).
        // handleTreeNavigate already surfaced the reason via tree_navigate_result.
        this.pushMessages(faultTarget, owner);
        return;
      }
      const images: { type: "image"; data: string; mimeType: string }[] = [];
      if (entry?.type === "message" && (entry as any).message?.role === "user") {
        const content = (entry as any).message?.content;
        if (Array.isArray(content)) {
          for (const c of content) {
            if (
              c &&
              c.type === "image" &&
              typeof c.data === "string" &&
              typeof c.mimeType === "string"
            ) {
              images.push({ type: "image", data: c.data, mimeType: c.mimeType });
            }
          }
        }
      }
      await this.promptTracked(session, finalPrompt, images.length > 0 ? { images } : undefined);
    } catch (e) {
      this.postEvent(faultTarget, {
        kind: "fault",
        error: `Edit & resend failed: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  private async handleSubmitRich(
    cmd: Extract<HostBoundMsg, { kind: "submit_rich" }> & { origin: SurfaceId },
  ): Promise<void> {
    // `/browser` is the chat host's as in handleSubmit: attachments do not make it a prompt.
    const typed = this.normalizeSlashLine(cmd.text ?? "");
    if (classifyCommandLabel(typed).kind === "browser") {
      if (this.submitAllowed(typed, cmd.origin)) {
        await this.executeCommandByLabel(typed, cmd.origin);
      } else {
        this.refuseCommand(typed.trim().split(/\s/, 1)[0] ?? "", cmd.origin);
      }
      this.pushState(
        { to: "surface", surfaceId: cmd.origin },
        this.originEntry(cmd.origin)?.sessionId,
      );
      return;
    }
    // Owner of this submit = the session the submitting face displays. Held
    // outside the try so the catch below can address the fault at it.
    let owner: string | undefined;
    try {
      const parts: string[] = [];
      const images: { type: "image"; data: string; mimeType: string }[] = [];
      for (const att of (cmd.attachments ?? []) as any[]) {
        if (att.type === "image" && att.content) {
          images.push({ type: "image", data: att.content, mimeType: att.mimeType });
        } else if (att.extractedText) {
          parts.push(att.extractedText);
        }
      }
      const contextText = parts.length > 0 ? parts.join("\n\n") + "\n\n" : "";
      const userText = cmd.text ?? "";
      // D1 (review R2): the webview's own leading-space strip
      // (agent-proxy.ts SessionBridge.prompt()) never runs on this path —
      // the rich branch sends {kind:"submit_rich"} and returns before that
      // normalization. Apply the same rule host-side so a leading space
      // before a registered command does not defeat the runtime's own
      // startsWith("/") dispatch check.
      const combinedText = this.normalizeSlashLine(contextText + userText);
      // A file kept only as it is gives no text or image here; `receiveAttachments` below may add
      // a line for it after the text, so a send of such files alone is not empty yet.
      const storeOnly = ((cmd.attachments ?? []) as any[]).some((att) => att?.storeOnly === true);
      if (combinedText.length === 0 && images.length === 0 && !storeOnly) {
        return;
      }
      // Resolution order mirrors handleSubmit (U-O2): (1) resolve the
      // submitting face's session, (2) bootstrap the first session, or wait
      // for the gap while a close of the active tab places the next one —
      // condition MUST stay `!this.session`, see handleSubmit's
      // comment for why widening it to "originSession is undefined" would
      // gain nothing (R-9: ensureSession's early return is now a true no-op),
      // (3) re-resolve now that a session exists, (4) still nothing → fault
      // back to the submitting face alone.
      let session = this.originSession(cmd.origin);
      if (!this.session) {
        await this.ensureSession();
        if (!this.session) return;
        session = this.originSession(cmd.origin);
      }
      if (!session) {
        this.postEvent(
          { to: "surface", surfaceId: cmd.origin },
          {
            kind: "fault",
            error:
              "This chat is no longer attached to a live session. Switch to another tab, or reload the window.",
          },
        );
        return;
      }
      owner = session.sessionId;
      if (this.refusePromptInFlight(session, userText)) return;
      // C7: this path was missing the agent rewrite the other 3 submit paths
      // apply (handleSubmit, edit&resend, enqueueUserMessage) — `/subagent ...`
      // sent with an attachment reached the LLM as literal text. Agent rewrite
      // must run before skill rewrite (skill-first would turn a `/subagent`
      // that happens to match a skill name into `/skill:subagent`).
      const rewrittenText = this.rewriteSkillSlashCommand(
        this.rewriteAgentSlashCommand(combinedText),
        session,
      );
      if (this.sharedHost && !this.submitAllowed(rewrittenText, cmd.origin)) {
        this.refuseCommand(rewrittenText.trim().split(/\s/, 1)[0] ?? "", cmd.origin);
        this.pushState({ to: "surface", surfaceId: cmd.origin }, owner);
        return;
      }
      // D2: an image-only attachment leaves combinedText === userText, so a
      // bare unrecognized slash token reaches here unchanged (no text
      // attachment to make it non-slash). Guard this path the same as
      // handleSubmit/executeCommandByLabel rather than assuming attachments
      // always rule it out.
      const unknownToken = this.isUnknownSlashCommand(rewrittenText, session);
      if (unknownToken !== undefined) {
        this.postEvent(
          { to: "session", sessionId: owner },
          {
            kind: "fault",
            error: `Unknown command: /${unknownToken}. Type /help to see available commands.\nInput: ${userText}`,
          },
        );
        return;
      }
      // R5 (08-review-dev.md): this path has no built-in interception
      // (routeSlash/executeCommandByLabel's switch never runs on an
      // attachment submit), so a catalog-known label that is pi-studio's
      // own UI action, not a pi.registerCommand entry the runtime can
      // dispatch (e.g. /new), would otherwise reach the model as literal
      // text instead of faulting or running.
      const builtInToken = this.builtInOnlyToken(rewrittenText, session);
      if (builtInToken !== undefined) {
        this.postEvent(
          { to: "session", sessionId: owner },
          {
            kind: "fault",
            error: `/${builtInToken} is a pi-studio command and can't be sent with an attachment — remove the attachment to run it.`,
          },
        );
        return;
      }
      // Before the host takes the files: a refused send leaves none of them saved.
      if (this.refuseUncountedRun(session, rewrittenText, cmd.origin, userText)) return;
      // The send may go on: the host takes the attachments now, before the prompt starts, and what
      // it returns goes after the text, so the `/`, `pj:` or `mode:` at the start stays first.
      let promptText = rewrittenText;
      const attachments = (cmd.attachments ?? []) as readonly unknown[];
      if (attachments.length > 0) {
        const received = await this.receiveAttachments(session, attachments, cmd.origin);
        if (!received.ok) {
          this.refuseAttachments(owner, received.reason, cmd.origin);
          return;
        }
        if (received.append) {
          promptText = promptText ? `${promptText}\n\n${received.append}` : received.append;
        }
      }
      if (promptText.length === 0 && images.length === 0) {
        this.pushState({ to: "surface", surfaceId: cmd.origin }, owner);
        return;
      }
      await this.promptTracked(session, promptText, images.length > 0 ? { images } : undefined);
    } catch (e) {
      const faultTarget: PostTarget = owner
        ? { to: "session", sessionId: owner }
        : { to: "surface", surfaceId: cmd.origin };
      this.postEvent(faultTarget, {
        kind: "fault",
        error: `Prompt failed: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  /**
   * `session.prompt()` that counts itself in `entry.promptsInFlight` until it
   * settles. Every host-side prompt() call goes through here so the count and
   * pushState's streaming value agree. A session with no registry entry has no
   * counter to hold and no pushState path that could read one, so it is sent
   * uncounted. Arguments are forwarded as-is to keep prompt()'s arity.
   *
   * A snapshot taken while the count is above 0 and pi's isStreaming is false
   * carries streaming:true, and nothing else clears it when no run ends (an
   * extension command, the tail of agent_settled). So when the count returns to
   * 0 with the session idle, one final snapshot corrects the webview. It runs
   * before the caller's catch, so a rejected prompt posts the snapshot first
   * and its fault after.
   */
  protected async promptTracked(
    session: AgentSession,
    ...args: Parameters<AgentSession["prompt"]>
  ): Promise<void> {
    // The Web tools gate before every host send (prompt / steer / follow-up): after a plain
    // /reload the session's record sits in an older provider generation, whose own events no
    // longer reach it, so a model switch is reconciled here (web-tools-host.ts).
    if (this.sharedHost && this.extensionCommandFor(args[0], session)) {
      throw new Error("Extension commands are unavailable in shared mode.");
    }
    this.webTools.gate(session);
    const entry = this.entryOfSession(session);
    if (!entry) return session.prompt(...args);
    entry.promptsInFlight = (entry.promptsInFlight ?? 0) + 1;
    this.refreshSessionStatus(session.sessionId);
    try {
      // Counted already, so a second send is refused while this one waits (refusePromptInFlight).
      // Only a promise is awaited: without one the prompt starts in this same step, as it always did.
      const waiting = this.beforePrompt(session);
      if (waiting) await waiting;
      await session.prompt(...args);
    } finally {
      entry.promptsInFlight = (entry.promptsInFlight ?? 0) - 1;
      this.refreshSessionStatus(session.sessionId);
      if (entry.promptsInFlight === 0 && !session.isStreaming) {
        this.pushSettledState(session, entry);
        this.regenerateIfDeferred(session.sessionId);
      }
    }
  }

  /**
   * The `startResume` of local:usage-limit-resume: sends its resume prompt through promptTracked so
   * it is counted like a user's send, which refusePromptInFlight then refuses. "busy" (nothing
   * sent) when the session has no registry entry, a host prompt has not settled, or pi is not idle
   * (a run or a manual compaction). Otherwise the prompt starts in this same synchronous step, so no
   * send can slip in between the check and the count. Settles only when pi reports the dispatch
   * ("started", or "not-started" for handled / queued) or rejects before that (`{ error }`); a
   * prompt() that returns without reporting, as one deferred during agent_settled does, leaves it
   * pending.
   */
  protected startUsageLimitResume(sessionId: string, text: string): Promise<StartResumeResult> {
    const entry = this.sessionTabRegistry.sessionRegistry.get(sessionId);
    const session = entry?.session;
    if (!entry || !session || (entry.promptsInFlight ?? 0) > 0 || !session.isIdle) {
      return Promise.resolve("busy");
    }
    return new Promise<StartResumeResult>((resolve) => {
      let settled = false;
      const settle = (result: StartResumeResult): void => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      this.promptTracked(session, text, {
        source: "extension",
        expandPromptTemplates: false,
        preflightResult: (disposition) =>
          settle(disposition === "started" ? "started" : "not-started"),
      }).catch((e: unknown) => settle({ error: e instanceof Error ? e.message : String(e) }));
    });
  }

  /**
   * Called in {@link promptTracked} once the prompt is counted in `promptsInFlight` and before
   * `session.prompt`: a promise returned here holds the prompt until it settles, and a second send
   * to the session is refused meanwhile (refusePromptInFlight). A rejection fails the prompt as a
   * rejected `session.prompt` would. The default returns nothing, and the prompt starts at once.
   * Restricted access (the web host) waits here for the record of the files the last run made
   * (`browser-access-files`), so the record comes before the next message and the next run's
   * files are not in it.
   */
  protected beforePrompt(_session: AgentSession): Promise<void> | void {}

  /**
   * The attachments of a `submit_rich` that passed every check (the host's own before it reached
   * here, `refusePromptInFlight`, `submitAllowed`, unknown and pi-studio-only commands), before its
   * prompt starts; called only when there is one or more. `attachments` are as the page sent them
   * (pi-web-ui's `Attachment`: `fileName`, `mimeType`, `size`, base64 `content`, and `storeOnly`
   * for a file the page could not read). The answer's `append` goes after the message's text,
   * after a blank line; images still go as images and read text still goes before the text. A
   * refusal stops the send: the page that sent it gets `reason` (with its composer's request, so
   * it can restore what was sent). The default takes nothing and adds nothing. Restricted access
   * (the web host) saves the files in the session's scratch and returns the `[Uploaded files]`
   * paragraph.
   */
  protected async receiveAttachments(
    _session: AgentSession,
    _attachments: readonly unknown[],
    _origin: SurfaceId,
  ): Promise<ReceivedAttachments> {
    return { ok: true };
  }

  /**
   * Tell face `origin` that its send to `owner` was refused for its attachments: as a composer
   * rejection when the send came through the composer (the page offers to restore it), else as a
   * notice. The snapshot that follows ends the sending state the page set when it sent.
   */
  private refuseAttachments(owner: string, reason: string, origin: SurfaceId): void {
    const requestId = currentOrigin()?.composerRequestId;
    this.postEvent(
      { to: "surface", surfaceId: origin },
      requestId
        ? { kind: "composer_rejected", requestId, sessionId: owner, reason }
        : { kind: "notice", text: reason },
    );
    this.pushState({ to: "surface", surfaceId: origin }, owner);
  }

  /**
   * Show the card of the `browser-access-files` entry `entryId` of session `sessionId` on every
   * face that shows the session now (`files_card`), as the next `history` will show it: the item is
   * made from the entry by the same function. Nothing is sent when the session is not open or the
   * entry is not such a record. Restricted access (the web host) calls this after it wrote one.
   */
  protected pushFilesCard(sessionId: string, entryId: string): void {
    const session = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session;
    const item = filesCardItem(session?.sessionManager.getEntry(entryId));
    if (!item) return;
    this.postEvent({ to: "session", sessionId }, { kind: "files_card", item });
  }

  /**
   * Send handlers call this right after resolving the session. A prompt() on the
   * same session that has not settled means a second one would race it inside pi
   * (see promptTracked), so the send is refused with a `notice`: unlike `fault`,
   * a notice leaves the webview's streaming state alone.
   */
  protected refusePromptInFlight(session: AgentSession, input?: string): boolean {
    if ((this.entryOfSession(session)?.promptsInFlight ?? 0) <= 0) return false;
    const head =
      "⚠ Not sent: this session is still processing the previous message (for example, auto-compacting before the response starts). Send it again once that finishes.";
    this.postEvent(
      { to: "session", sessionId: session.sessionId },
      { kind: "notice", text: input === undefined ? head : `${head}\nInput: ${input}` },
    );
    return true;
  }

  /**
   * A send of `prompt` while pi runs a response the host did not start (an extension's
   * `sendMessage({ triggerTurn: true })`, a subagent's result): nothing is counted in
   * `promptsInFlight`, so `refusePromptInFlight` lets it by, and pi's `prompt()` would throw
   * "Agent is already processing" for it (a fault, which also clears the busy display). The host
   * refuses it here instead: as a composer rejection when it came through the composer (the page
   * offers to restore it), else as a notice, and the snapshot that follows carries the streaming
   * state, so the page shows busy. A registered extension command is not refused: pi runs it in the
   * middle of a run.
   */
  protected refuseUncountedRun(
    session: AgentSession,
    prompt: string,
    origin: SurfaceId,
    input?: string,
  ): boolean {
    if (!session.isStreaming || this.extensionCommandFor(prompt, session)) return false;
    const head =
      "Not sent: a response this chat did not start (for example, from an extension or a subagent) is starting or running in this session. Send it again after it finishes, or queue it as a steer or follow-up with the Send button or Ctrl+Enter.";
    const requestId = currentOrigin()?.composerRequestId;
    this.postEvent(
      { to: "surface", surfaceId: origin },
      requestId
        ? { kind: "composer_rejected", requestId, sessionId: session.sessionId, reason: head }
        : {
            kind: "notice",
            text: input === undefined ? `⚠ ${head}` : `⚠ ${head}\nInput: ${input}`,
          },
    );
    this.pushState({ to: "surface", surfaceId: origin }, session.sessionId);
    return true;
  }

  /** Set `level` on `session` and refresh what shows it. The toolbar picker and `/thinking` share this. */
  private applyThinkingLevel(session: AgentSession | undefined, level: string): void {
    session?.setThinkingLevel(level as any);
    if (session) {
      this.sessionTabRegistry.saveSettingsForSession(session);
      this.pushState({ to: "session", sessionId: session.sessionId }, session.sessionId);
    }
  }

  /**
   * `/thinking [level]`: set the thinking level of the session the command came from. The typed level
   * is matched without regard to case against the levels the model offers (the pi CLI does the same).
   * With no level, ask in the WebView picker, because the toolbar's thinking control belongs to pi-web-ui
   * and cannot be opened from here.
   */
  private async handleThinkingCommand(arg: string | undefined, origin: SurfaceId): Promise<void> {
    const session = this.originSession(origin);
    if (!session) {
      this.postEvent(
        { to: "surface", surfaceId: origin },
        {
          kind: "fault",
          error:
            "This chat is no longer attached to a live session. Switch to another tab, or reload the window.",
        },
      );
      return;
    }
    const available: string[] = session.getAvailableThinkingLevels();
    let level: string | undefined;
    if (arg === undefined) {
      const items: ListEntry[] = available.map((name) =>
        name === session.thinkingLevel
          ? { id: name, label: name, description: "current" }
          : { id: name, label: name },
      );
      const picked = await this.selectViaWebView(
        "thinking",
        "Thinking level",
        items,
        undefined,
        session.sessionId,
      );
      level = available.find((name) => name === picked);
    } else {
      const wanted = arg.toLowerCase();
      level = available.find((name) => name.toLowerCase() === wanted);
      if (level === undefined) {
        this.postEvent(
          { to: "session", sessionId: session.sessionId },
          {
            kind: "fault",
            error: `Unknown thinking level "${arg}". Available levels: ${available.join(", ")}.`,
          },
        );
        return;
      }
    }
    if (level !== undefined) this.applyThinkingLevel(session, level);
  }

  /**
   * A shell command the user runs with `/bash` (output added to the conversation) or `/bash!`
   * (`excludeFromContext`: kept out of it) — the counterpart of the pi CLI's `!` and `!!`, which
   * the chat input also accepts directly (handleSubmit). It is
   * not a tool call, so the tool_call guards do not see it. What applies instead:
   * the shell guard (the resolved shell is an MSYS-family bash on Windows), the permission gate's
   * confirmation for dangerous commands when `pi.permissionGate.enabled` is on (it judges the
   * command with `shellCommandPrefix` put in front of it, as `executeBash` runs it), and the
   * extensions' `user_bash` event. The workspace sandbox, protected paths and shell review are
   * for the agent's commands and are not applied. `shellCommandPrefix` still goes in front, as in
   * the CLI.
   */
  private async runUserBash(
    origin: SurfaceId,
    command: string,
    excludeFromContext: boolean,
  ): Promise<void> {
    if (!this.userBashAllowed(origin)) {
      this.refuseCommand(excludeFromContext ? "/bash!" : "/bash", origin);
      return;
    }
    const session = this.originSession(origin);
    if (!session) {
      this.postEvent(
        { to: "surface", surfaceId: origin },
        {
          kind: "fault",
          error:
            "This chat is no longer attached to a live session. Switch to another tab, or reload the window.",
        },
      );
      return;
    }
    if (session.isBashRunning) {
      platform().ui.notify("warning", "A shell command is already running in this session.");
      return;
    }

    const verdict = evaluateShellGuard({
      getEffectiveShellPath: () => this.settingsManager?.getShellPath(),
    });
    if (verdict.kind === "block") {
      platform().ui.notify("warning", verdict.reason);
      return;
    }
    if (verdict.kind === "warn") platform().ui.notify("warning", verdict.reason);

    const gateOn =
      platform().config.getConfiguration("pi").get<boolean>("permissionGate.enabled") ?? false;
    const judged = gateOn
      ? withShellCommandPrefix(command, session.settingsManager.getShellCommandPrefix())
      : command;
    if (gateOn && isDangerousShellCommand(judged, "bash")) {
      const label = session.sessionName ?? session.sessionId.slice(0, 8);
      const choice = await this.confirmViaWebView(
        `[${label}] Dangerous command detected\n\n${judged}`,
        ["Yes", "No"],
        undefined,
        session.sessionId,
      );
      if (choice !== "Yes") return;
    }

    let handled: Awaited<ReturnType<typeof session.extensionRunner.emitUserBash>>;
    try {
      handled = await session.extensionRunner.emitUserBash({
        type: "user_bash",
        command,
        excludeFromContext,
        cwd: session.sessionManager.getCwd(),
      });
    } catch {
      // The runner has reported the handler's error; as in the pi CLI, do not run it locally.
      return;
    }

    const shown: PostTarget = { to: "session", sessionId: session.sessionId };
    if (handled?.result) {
      session.recordBashResult(command, handled.result, { excludeFromContext });
      this.pushMessages(shown, session.sessionId);
      return;
    }

    const title = `$ ${command.length > 60 ? `${command.slice(0, 57)}...` : command}`;
    try {
      await platform().ui.withProgress(title, async (signal) => {
        signal.addEventListener("abort", () => session.abortBash());
        await session.executeBash(command, undefined, {
          excludeFromContext,
          operations: handled?.operations,
        });
      });
    } catch (e) {
      platform().ui.notify(
        "error",
        `Bash command failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    this.pushMessages(shown, session.sessionId);
    if (session.hasPendingBashMessages) {
      platform().ui.notify(
        "info",
        "The output is added to the session when the current response ends.",
      );
    }
  }

  private async executeArgCommand(name: string, rest: string, origin: SurfaceId): Promise<void> {
    if (name === "model" || name === "models") {
      await this.authModelController.sendModelList(origin, "open", rest.trim());
      return;
    }
    if (name === "login") {
      await this.loginByReference(rest);
      return;
    }
    const typed = parsePathArgument(rest);
    if (typed === undefined) {
      platform().ui.notify(
        "warning",
        `/${name}: could not read the path. Put it in quotes if it contains spaces or ends a quote.`,
      );
      return;
    }
    if (name === "export") await this.exportSession(origin, typed);
    else await this.importSession(origin, typed);
  }

  private async executeCommandByLabel(rawLabel: string, origin: SurfaceId): Promise<void> {
    // The reading of a label lives in classifyCommandLabel (core/command-policy.ts), so a host's
    // allow-list sees the same command this method runs.
    const command = classifyCommandLabel(rawLabel);
    if (!this.execCommandAllowed(command, origin)) {
      this.refuseCommand(rawLabel.trim(), origin);
      return;
    }
    switch (command.kind) {
      // role/mode apply only via colon `mode:`/`role:` slugs (detected by the
      // role-mode extension). The toolbar role button routes here to open the role
      // picker, which inserts a `role:<value>` colon slug into the input. There is
      // no `/mode`/`/role` slash command.
      case "rolePick":
        await this.pickRole(origin);
        return;
      // /checkpoint [<label>] — manual checkpoint, optionally with inline label
      case "checkpoint":
        await this.checkpointManager.handleManualCheckpoint(command.arg, origin);
        return;
      // /bash <command>, /bash! <command>: a shell command the user runs (agent-proxy.ts BASH_USAGE).
      // A name picked from the menu has no command yet: put the name in the input to complete.
      case "bash":
        if (command.command === undefined) {
          this.insertTextToInput(`/${command.name} `, origin);
          this.focusChatFor(origin);
        } else {
          await this.runUserBash(origin, command.command.trim(), command.name === "bash!");
        }
        return;
      // /model <term>, /login <provider>, /export <path>, /import <path>: the built-ins that take an
      // argument (agent-proxy.ts ARG_COMMANDS). Typed alone they arrive as their own routes.
      case "arg":
        await this.executeArgCommand(command.name, command.rest, origin);
        return;
      // /name [<name>] — set session name; skip input dialog when arg provided
      case "name":
        await this.nameSession(command.arg, origin);
        return;
      // /hotkeys — the keys pi-studio has; an argument is ignored like the other commands without one
      case "hotkeys":
        await this.showHotkeys(origin);
        return;
      // /thinking [<level>] — set the thinking level, or pick one when none is typed
      case "thinking":
        await this.handleThinkingCommand(command.arg, origin);
        return;
      // /browser [<words>] — an operation of the chat host (Browser Access); never a prompt
      case "browser":
        await this.runBrowserOperation(command.arg, origin);
        return;
      // C8: `/subagent` and `/@<name>` (dynamic label, so not a switch case) need
      // an agent/task argument the menu selection doesn't supply. Insert into the
      // input for the user to complete, rather than sending the bare label as a
      // prompt. Dispatch of extension-registered commands is the runtime's job:
      // `AgentSession.prompt()` in @earendil-works/pi-coding-agent calls its own
      // `_tryExecuteExtensionCommand()`, which looks the name up via
      // `ExtensionRunner.getCommand()` and returns false when nothing matches.
      // Neither `/subagent` nor `/@<name>` is registered there, so a bare label
      // would fall through to the LLM as literal text. This also removes the one
      // remaining mid-stream `session.prompt` call from this method for these
      // two cases.
      case "insert":
        this.insertTextToInput(`${command.label} `, origin);
        this.focusChatFor(origin);
        return;
      case "builtin":
        await this.executeBuiltinCommand(command.name, origin);
        return;
      case "default":
        await this.executeDefaultCommand(command.label, rawLabel, origin);
        return;
    }
  }

  /** A built-in run by its exact label (classifyCommandLabel's `builtin`). */
  private async executeBuiltinCommand(name: BuiltinCommandLabel, origin: SurfaceId): Promise<void> {
    switch (name) {
      case "/new":
        await this.newSession({ origin, followOrigin: true });
        break;
      case "/compact":
        await this.compactSession(undefined, origin);
        break;
      case "/model":
        await this.authModelController.sendModelList(origin);
        break;
      case "/export":
        await this.exportSession(origin);
        break;
      case "/share":
        await this.commandRoutes.share_session({ kind: "share_session", origin });
        break;
      case "/changelog":
        await this.commandRoutes.show_changelog({ kind: "show_changelog", origin });
        break;
      case "/session":
        await this.showSessionStats(origin);
        break;
      case "/copy":
        await this.copyLastMessage(origin);
        break;
      case "/fork":
        await this.forkFromSelection(this.originSession(origin), origin);
        break;
      case "/import":
        await this.importSession(origin);
        break;
      case "/resume":
        await this.showSessionQuickPick(origin);
        break;
      case "/reload":
        await this.reloadSession(this.reloadTargetOf(origin));
        break;
      case "/debug":
        await this.showDebugInfo(origin);
        break;
      case "/tree":
        await this.handleTreeOpen(origin);
        break;
      case "/trust":
        await this.handleTrustCommand(origin);
        break;
      case "/auth":
        void this.openAuthPanel();
        break;
      case "/help":
        // Show the slash-command menu (these were listed but unhandled, so the bare
        // token was sent to the LLM — review B2-4 / D8).
        this.showCommandQuickPick(origin);
        break;
      case "/sessions":
        await this.showSessionDashboard();
        break;
      case "/login":
      case "/logout":
        // Open the auth panel; provider-specific login/logout is performed there.
        void this.openAuthPanel();
        break;
    }
  }

  /**
   * Skills/prompts — send as prompt to the invoking face's own session. `label` is the trimmed
   * label; `rawLabel` is what the user sent, quoted back in refusals and faults.
   */
  private async executeDefaultCommand(
    label: string,
    rawLabel: string,
    origin: SurfaceId,
  ): Promise<void> {
    const session = this.originSession(origin);
    if (!session) {
      this.postEvent(
        { to: "surface", surfaceId: origin },
        {
          kind: "fault",
          error:
            "This chat is no longer attached to a live session. Switch to another tab, or reload the window.",
        },
      );
      return;
    }
    if (this.refusePromptInFlight(session, rawLabel)) return;
    // Rewrite first, as every typed send path does: a skill that is not listed in
    // the catalog (`pi.enableSkillCommands` off, or a list the WebView drew before
    // the setting changed) still reaches the guard as `/skill:name`, which it lets
    // through.
    const prompt = this.rewriteSkillSlashCommand(label, session);
    const unknownToken = this.isUnknownSlashCommand(prompt, session);
    if (unknownToken !== undefined) {
      this.postEvent(
        { to: "session", sessionId: session.sessionId },
        {
          kind: "fault",
          error: `Unknown command: /${unknownToken}. Type /help to see available commands.\nInput: ${rawLabel}`,
        },
      );
      return;
    }
    if (this.refuseUncountedRun(session, prompt, origin, rawLabel)) return;
    try {
      await this.promptTracked(session, prompt);
    } catch (e) {
      const faultTarget: PostTarget = session
        ? { to: "session", sessionId: session.sessionId }
        : { to: "surface", surfaceId: origin };
      this.postEvent(faultTarget, {
        kind: "fault",
        error: `Command failed: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  /**
   * Push the command catalog to every face showing the active session (none
   * open is normal). Used by callers that just rebuilt/activated the active
   * session and need its catalog repainted, rather than whatever face
   * `activeSurface()` happens to report as last-focused.
   */
  protected pushCommandListForActive(): void {
    const id = this.sessionTabRegistry.activeSessionId;
    if (id === undefined) {
      this.pushCommandList();
      return;
    }
    this.pushCommandList({ to: "sessionIfShown", sessionId: id }, id);
  }

  protected pushCommandList(
    target: PostTarget = { to: "activeSurface" },
    sessionId?: string,
  ): void {
    // R7 (08-review-dev.md): resolve the DISPLAYED session (matches
    // pushState/pushMessages) rather than always reading `this.session`
    // (the active tab), so the per-surface init call below paints a face
    // with the same catalog `isUnknownSlashCommand` will enforce for it.
    const { session } = this.resolveDisplayedSessionForPush(sessionId);
    const catalog = this.buildCommandCatalog(session);
    // A browser page and a VS Code face list different commands, so one send must not reach both
    // kinds: postByFaceKind gives each face the list of its own kind.
    const lists = new Map<CatalogFace, CmdEntry[]>();
    const listFor = (face: CatalogFace): CmdEntry[] => {
      let commands = lists.get(face);
      if (!commands) {
        commands = this.catalogFilter(catalog, face);
        lists.set(face, commands);
      }
      return commands;
    };
    this.postByFaceKind(target, (browser) => ({
      kind: "cmd_catalog",
      commands: listFor(browser ? "browser" : "vscode"),
    }));
  }

  /**
   * Build the full command catalog (built-in + extension + skill + prompt +
   * agent entries). Extracted from pushCommandList so steer/follow-up
   * classification (classifySteer, steer-classify.ts) can derive the same
   * built-in/extension name sets without duplicating this list (design §H).
   * Takes the session explicitly (rather than reading `this.session`) so a
   * caller resolving a specific origin's session (isUnknownSlashCommand,
   * enqueueUserMessage) gets that session's extension/skill/prompt list, not
   * always the active tab's.
   */
  /**
   * The commands the menu lists to a face of kind `face`. Display only: refusing a command is the
   * policy hooks' job. A host that has one kind of face may ignore `face`.
   */
  protected catalogFilter(entries: CmdEntry[], _face: CatalogFace): CmdEntry[] {
    return entries;
  }

  private buildCommandCatalog(session: AgentSession | undefined): CmdEntry[] {
    const cmds: CmdEntry[] = [
      { label: "/new", description: "Start a new session", category: "built-in" },
      { label: "/compact", description: "Compact conversation context", category: "built-in" },
      { label: "/model", description: "Select model", category: "built-in" },
      { label: "/thinking", description: "Set thinking level", category: "built-in" },
      { label: "/export", description: "Export session to HTML", category: "built-in" },
      {
        label: "/share",
        description: "Share the session as a Radius artifact or a secret GitHub gist (asks first)",
        category: "built-in",
      },
      { label: "/changelog", description: "Show pi's changelog", category: "built-in" },
      { label: "/session", description: "Show session info", category: "built-in" },
      { label: "/copy", description: "Copy last assistant message", category: "built-in" },
      {
        label: "/fork",
        description:
          "Fork from a user message picked from a list (the inline Fork button on a message forks from that message)",
        category: "built-in",
      },
      { label: "/import", description: "Import session from a JSONL file", category: "built-in" },
      {
        label: "/bash",
        description:
          "Run a shell command (/bash <command> or ! <command>); its output is added to the conversation",
        category: "built-in",
      },
      {
        label: "/bash!",
        description:
          "Run a shell command (/bash! <command> or !! <command>); its output is not sent to the model",
        category: "built-in",
      },
      { label: "/resume", description: "Resume a previous session", category: "built-in" },
      { label: "/name", description: "Set session name", category: "built-in" },
      { label: "/reload", description: "Reload extensions & settings", category: "built-in" },
      { label: "/debug", description: "Show debug info", category: "built-in" },
      { label: "/tree", description: "Navigate session tree", category: "built-in" },
      {
        label: "/trust",
        description: "Trust or untrust this workspace's project .pi/ resources",
        category: "built-in",
      },
      { label: "/auth", description: "Manage API keys & OAuth", category: "built-in" },
      {
        label: "/tools",
        description: "Manage enabled/disabled tools (tools.yaml)",
        category: "built-in",
      },
      {
        label: "/providers",
        description: "Manage provider definitions (models.json)",
        category: "built-in",
      },
      {
        label: "/settings",
        description: "Edit pi settings (settings.json)",
        category: "built-in",
      },
      { label: "/help", description: "Show available commands", category: "built-in" },
      { label: "/hotkeys", description: "Show keyboard shortcuts", category: "built-in" },
      { label: "/sessions", description: "Open session dashboard", category: "built-in" },
      {
        label: "/browser",
        description:
          "Browser Access: status and operations (open, power url|reset|stop, restricted on|off|restart|url)",
        category: "built-in",
      },
      { label: "/login", description: "Log in to API provider", category: "built-in" },
      { label: "/logout", description: "Log out from API provider", category: "built-in" },
      {
        label: "/checkpoint",
        description: "Create a manual git checkpoint (optional label: /checkpoint my-label)",
        category: "built-in",
      },
    ];

    if (session) {
      // Extension-registered commands (pi.registerCommand)
      try {
        const extCmds = session.extensionRunner?.getRegisteredCommands() ?? [];
        for (const c of extCmds) {
          const label = `/${(c as any).invocationName ?? c.name}`;
          if (!cmds.some((existing) => existing.label === label)) {
            const entry: CmdEntry = {
              label,
              description: c.description ?? "",
              category: "built-in",
              isExtension: true,
            };
            if (typeof c.getArgumentCompletions === "function") entry.hasArgCompletions = true;
            cmds.push(entry);
          }
        }
      } catch {
        /* ignore */
      }

      // `pi.enableSkillCommands` only decides whether skills are LISTED. Sending is
      // untouched: every send path rewrites a typed `/name` to `/skill:name` from the
      // loaded skills, so a skill stays invocable by hand when it is not listed.
      const listSkills =
        platform().config.getConfiguration("pi").get<boolean>("enableSkillCommands") ?? true;
      if (listSkills) {
        try {
          const { skills } = session.resourceLoader.getSkills();
          for (const s of skills) {
            cmds.push({ label: `/${s.name}`, description: s.description, category: "skill" });
          }
        } catch {
          /* ignore */
        }
      }
      try {
        const { prompts } = session.resourceLoader.getPrompts();
        for (const p of prompts) {
          cmds.push({ label: `/${p.name}`, description: p.description, category: "prompt" });
        }
      } catch {
        /* ignore */
      }
    }

    // Agent slash commands (when subagent is enabled)
    const enableSubagent =
      platform().config.getConfiguration("pi").get<boolean>("subagent.enabled") ?? false;
    if (enableSubagent) {
      cmds.push({
        label: "/subagent",
        description:
          'Delegate a task to a subagent: /subagent [agent] [task] [--mode inherit|handoff] [--nested] [--handoff "text"]',
        category: "agent",
      });
      const cwd = resolveWorkspaceCwd(this.sessionCwd);
      try {
        // C6: match the C5 scope so the catalog doesn't list project agents
        // that would just get downgraded (and warned) at call time. Untrusted
        // workspaces see only user-scope agents here.
        const { agents } = discoverAgents(cwd, getProjectTrust(cwd) ? "both" : "user");
        for (const a of agents) {
          cmds.push({
            label: `/@${a.name}`,
            description: `[agent] ${a.description}`,
            category: "agent",
          });
        }
      } catch {
        /* ignore */
      }
    }

    return cmds;
  }

  /**
   * D1 host-side normalization (08-review-dev.md §4 item 1): strips leading
   * horizontal whitespace — space, tab, or the U+3000 ideographic space
   * (F2: a full-width space before a slash command used to skip this guard
   * the same way an ordinary space did) — when the line is otherwise a
   * slash command, mirroring the webview's own copy (agent-proxy.ts's
   * `SessionBridge.prompt()`). Applied at every host entry point that can
   * hand text to `session.prompt()`/`steer()`/`followUp()` — before the
   * rewrite chain — so the D2 guard, the rewrites and the runtime's own
   * `startsWith("/")` dispatch all see the same string. Ordinary prose
   * keeps its leading whitespace untouched.
   */
  private normalizeSlashLine(text: string): string {
    return /^[ \t\u3000]+\//.test(text) ? text.replace(/^[ \t\u3000]+/, "") : text;
  }

  /**
   * F5: shared first-token parse for `isUnknownSlashCommand` and
   * `builtInOnlyToken` — the multi-line bail, leading-whitespace strip,
   * `startsWith("/")` bail, first-token split and identifier-shape test used
   * to be six duplicated lines in each predicate. Returns the bare token (no
   * leading `/`) for a single-line slash command whose first token matches
   * the identifier pattern; undefined otherwise. The `skill:` bypass is NOT
   * here — it applies only to `isUnknownSlashCommand`, not `builtInOnlyToken`.
   */
  private firstSlashToken(text: string): string | undefined {
    if (text.includes("\n")) return undefined;
    const line = text.replace(/^[ \t\u3000]+/, "");
    if (!line.startsWith("/")) return undefined;
    const spaceIndex = line.indexOf(" ");
    const token = spaceIndex === -1 ? line.slice(1) : line.slice(1, spaceIndex);
    if (token !== "bash!" && !/^[A-Za-z][A-Za-z0-9_:-]*$/.test(token)) return undefined;
    return token;
  }

  /**
   * D2 guard: a slash line whose first token is neither a catalog entry
   * (built-in, extension, skill, prompt, agent) nor an explicit `/skill:`
   * form is a command that would otherwise reach the model as literal text
   * (task 2026-09-03_extension-slash-command-not-dispatched — this is what
   * produced 26 bash tool calls and a spawned child `pi -p -c`). Returns the
   * bare token when unknown, so callers fault instead of prompting; returns
   * undefined for plain text, multi-line input, or anything catalog-known.
   *
   * Only the first line is inspected: multi-line input is never a bare
   * command, so it is always out of scope here (never flagged unknown).
   *
   * R1 (08-review-dev.md): this predicate used to also treat any session
   * with an `input`-event extension handler as entirely out of scope
   * (`hasExtensionHandlers("input")`). That check was removed — `hasHandlers`
   * is a global any-loaded-extension check, not scoped to the text or the
   * handler that would actually claim it, so a single bundled extension
   * (of four shipped, all registering unconditionally) silently disabled
   * this guard for every input in the session. Checked against the actual
   * handler bodies: none of the four can claim a bare, catalog-unknown
   * slash token that this guard would otherwise reject. That survey covered
   * only the four bundled extensions — globally configured packages
   * (`~/.pi/agent/settings.json`'s `packages`, loaded regardless of cwd)
   * were not examined, and their `input` handlers are unknown. So this guard
   * deliberately pre-empts a supported runtime path: `AgentSession.prompt()`
   * (pi/packages/coding-agent/src/core/agent-session.ts) tries
   * `_tryExecuteExtensionCommand` first, then — when
   * `this._extensionRunner.hasHandlers("input")` — emits an `input` event
   * whose result can be `"handled"` (the extension consumes the input) or
   * `"transform"`, before the runtime's own catalog-unaware dispatch ever
   * runs. An extension claiming an unregistered `/foo` via that event is
   * therefore a real possibility this guard never gives the runtime a
   * chance to exercise.
   *
   * F4: the `token.startsWith("skill:")` bypass below is a deliberate
   * escape hatch, not a gap to close. `/skill:<unknown>` reaches the model
   * as literal text — `AgentSession._expandSkillCommand`
   * (agent-session.ts) returns the text unchanged when the named skill
   * isn't found (`if (!skill) return text; // Unknown skill, pass
   * through`) — but the user typed the explicit `/skill:` form, so the
   * intent is explicit and the runtime owns that syntax.
   */
  private isUnknownSlashCommand(
    text: string,
    session: AgentSession | undefined,
  ): string | undefined {
    const token = this.firstSlashToken(text);
    if (token === undefined) return undefined;
    if (token.startsWith("skill:")) return undefined;
    const known = this.buildCommandCatalog(session).some(
      (c) => c.label.replace(/^\//, "") === token,
    );
    if (known) return undefined;
    return token;
  }

  /**
   * R5 (08-review-dev.md): `handleSubmitRich` has no built-in interception
   * (`routeSlash`/`executeCommandByLabel`'s switch never runs on the
   * attachment-submit path), so a label the catalog lists as
   * `category: "built-in"` but that is NOT a `pi.registerCommand` entry
   * (pi-studio's own UI actions — `/new`, `/checkpoint`, `/help`, …) is
   * declared "known" by `isUnknownSlashCommand` yet the runtime can never
   * dispatch it. Returns the bare token for that one case; undefined for
   * everything else (extension commands, skills, prompts, unknown tokens,
   * plain text) so callers can fault distinctly instead of forwarding the
   * label to the model as literal text.
   */
  protected builtInOnlyToken(text: string, session: AgentSession | undefined): string | undefined {
    const token = this.firstSlashToken(text);
    if (token === undefined) return undefined;
    const entry = this.buildCommandCatalog(session).find(
      (c) => c.label.replace(/^\//, "") === token,
    );
    if (entry && entry.category === "built-in" && !entry.isExtension) return token;
    return undefined;
  }

  /**
   * Thin wrapper: read the `subagent.enabled` config, then delegate to the pure
   * `rewriteAgentSlashCommand` (slash-rewrite.ts). Kept so the handleCommand call
   * sites are unchanged (design §2.4).
   */
  private rewriteAgentSlashCommand(text: string): string {
    const enableSubagent =
      platform().config.getConfiguration("pi").get<boolean>("subagent.enabled") ?? false;
    return rewriteAgentSlashCommandPure(text, enableSubagent);
  }

  /**
   * Thin wrapper: read the loaded skill names of the given session
   * (catch-and-pass-through if skills aren't loaded), then delegate to the
   * pure `rewriteSkillSlashCommand`. Takes the session explicitly (F3, same
   * fix as R7's `buildCommandCatalog`) rather than reading `this.session` —
   * the active tab — so a background face's rewrite uses the skill set of
   * the session it actually addresses.
   */
  private rewriteSkillSlashCommand(text: string, session: AgentSession | undefined): string {
    let skillNames: readonly string[] = [];
    try {
      const { skills } = session?.resourceLoader.getSkills() ?? { skills: [] };
      skillNames = skills.map((s: any) => s.name);
    } catch {
      // skills not loaded — pass through
    }
    return rewriteSkillSlashCommandPure(text, skillNames);
  }

  /**
   * Shared steer/follow-up entry point (design §H). Applies the same
   * agent/skill rewrite as handleSubmit, classifies the result with
   * classifySteer (steer-classify.ts), then either queues it to the running
   * agent (category A: skill/subagent rewrite fired; category D: unregistered
   * `/xxx` or plain text — SDK passes it through as literal text) or blocks it
   * with a non-terminal `notice` (category B: built-in UI/session command;
   * category C: extension command — neither is safe to run mid-stream).
   *
   * Owner of this steer/follow-up = the session the submitting face
   * displays. Resolved up front (matches handleEditAndResend, U-O4) so the
   * not-initialized fault, the block notice and the catch fault below all
   * address the same face. Ratified fallback (U-O2): when the origin
   * session cannot be resolved, fault the submitting face directly rather
   * than {to:"session"} with an undefined id, which deliver() would drop.
   */
  private async enqueueUserMessage(
    text: string,
    mode: "steer" | "followUp",
    origin: SurfaceId,
  ): Promise<void> {
    const session = this.originSession(origin);
    const faultTarget: PostTarget = session
      ? { to: "session", sessionId: session.sessionId }
      : { to: "surface", surfaceId: origin };
    if (!session) {
      this.postEvent(faultTarget, {
        kind: "fault",
        error:
          "This chat is no longer attached to a live session. Switch to another tab, or reload the window.",
      });
      return;
    }

    // R4 (08-review-dev.md): normalize here, once, before both the rewrite
    // chain and classifySteer — classifySteer's own `startsWith("/")` has no
    // whitespace normalization, so a leading space on a KNOWN command (e.g.
    // " /handoff") used to slip past classification as plain enqueue text
    // and reach the running model. Fixing classifySteer alone would be
    // insufficient (its enqueue branch echoes back whatever originalText it
    // was given), so the entry point normalizes what is classified AND what
    // is ultimately sent — classifySteer itself, and its existing tests,
    // stay untouched.
    const normalizedText = this.normalizeSlashLine(text);
    // The same bang notation on the steer/follow-up path is refused, like the built-in
    // commands classifySteer blocks (the docs promise this for /bash). classifySteer cannot
    // see it — a bang line is not a slash command — so it is checked before the rewrites.
    const bangLine = normalizedText.trim();
    const bangMark = /^(!!?)[ \t\u3000]/.exec(bangLine)?.[1];
    if (bangMark && bangLine.slice(bangMark.length).trim()) {
      this.postEvent(faultTarget, {
        kind: "notice",
        text: `⚠ ! / !! cannot run while a response is being generated. Re-run it after the response finishes.\nInput: ${text}`,
      });
      return;
    }
    const rewritten = this.rewriteSkillSlashCommand(
      this.rewriteAgentSlashCommand(normalizedText),
      session,
    );
    if (this.sharedHost && !this.submitAllowed(rewritten, origin)) {
      this.refuseCommand(rewritten.trim().split(/\s/, 1)[0] ?? "", origin);
      return;
    }
    // D2 (review F2): classifySteer only knows built-in/extension names, so
    // it cannot tell an unrecognized token from a registered skill/prompt
    // (category A/D boundary — those are deliberately left for the SDK to
    // expand). Checking here first, against the same catalog-backed
    // predicate the other three entry points use, closes that gap without
    // teaching classifySteer a name set it was never given.
    const unknownToken = this.isUnknownSlashCommand(rewritten, session);
    if (unknownToken !== undefined) {
      this.postEvent(faultTarget, {
        kind: "notice",
        text: `⚠ Unknown command: /${unknownToken}. Type /help to see available commands.\nInput: ${text}`,
      });
      return;
    }

    const catalog = this.buildCommandCatalog(session);
    const builtinNames = new Set(
      catalog
        .filter((c) => c.category === "built-in" && !c.isExtension)
        .map((c) => c.label.replace(/^\//, "")),
    );
    const extensionNames = new Set(
      catalog.filter((c) => c.isExtension).map((c) => c.label.replace(/^\//, "")),
    );

    const classification = classifySteer(normalizedText, rewritten, builtinNames, extensionNames);
    if (classification.action === "block") {
      this.postEvent(faultTarget, {
        kind: "notice",
        text: `⚠ /${classification.name} cannot run while a response is being generated. Re-run it after the response finishes.\nInput: ${text}`,
      });
      return;
    }

    try {
      await session[mode](classification.text);
    } catch (e) {
      this.postEvent(faultTarget, {
        kind: "fault",
        error: `${mode === "steer" ? "Steer" : "Follow-up"} failed: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  /**
   * role-mode's role picker: ask for a role and put `role:<value>` in an input. `origin` is the face
   * whose Role button was pressed: the question is asked on that face, as a question of the session
   * it shows, and the slug goes into that session's input: the face while it still shows the
   * session, else the face {@link overlaySurfaceFor} picks; with no face showing it, the slug is
   * dropped with a warning. Without an origin (the palette command), the question goes to the
   * active session's faces and the slug to the face the user is looking at.
   */
  async pickRole(origin?: SurfaceId): Promise<void> {
    const message = "Role for next turn";
    const placeholder = "e.g. senior backend engineer";
    const slug = (value: string) => (/\s/.test(value) ? `role:"${value}" ` : `role:${value} `);
    const face = origin === undefined ? undefined : this.surfaces.get(origin);
    const owner = face === undefined ? undefined : this.displayedSessionId(face);
    if (face === undefined || owner === undefined) {
      const value = await this.inputViaWebView(message, placeholder);
      if (!value) return;
      this.insertTextToInput(slug(value));
      this.focusChat();
      return;
    }
    const inputId = `input-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const value = await this.askViaWebView<string>({
      owner,
      dialogKind: "input",
      pick: (s) => s.inputs,
      dialogId: inputId,
      event: { kind: "input", inputId, message, placeholder },
      target: () => ({ to: "surface", surfaceId: face.id }),
    });
    if (!value) return;
    const target =
      this.surfaces.get(face.id) === face && this.displayedSessionId(face) === owner
        ? face.id
        : this.overlaySurfaceFor(owner);
    if (target === undefined) {
      console.warn(`[role-pick] dropped 'inject_text': no surface shows session "${owner}"`);
      return;
    }
    this.insertTextToInput(slug(value), target);
    this.focusChatFor(target);
  }

  /**
   * Put `text` in a face's input. `origin` is the face that asked (a menu pick): the text goes to
   * that face. Without one (a palette command), it goes to the face the user is looking at.
   */
  insertTextToInput(text: string, origin?: SurfaceId): void {
    if (origin !== undefined && this.surfaces.has(origin)) {
      this.postEvent({ to: "surface", surfaceId: origin }, { kind: "inject_text", text } as any);
      return;
    }
    this.postEvent({ to: "activeSurface" }, { kind: "inject_text", text } as any);
  }

  /**
   * Bring the face the user is looking at forward after text was put in its input. A browser page
   * is not a VS Code face: the command came from the page, so there is nothing to bring forward.
   */
  private focusChatFor(origin: SurfaceId): void {
    if (this.browserFaceOf(origin) !== undefined) return;
    this.focusChat();
  }

  // --------------------------------------------------------------------------
  // Command argument completion (extension commands' getArgumentCompletions)
  // --------------------------------------------------------------------------

  /**
   * Answer a WebView's `cmd_arg_complete`: run the extension command's
   * `getArgumentCompletions` of the session the asking face shows and reply to that face
   * only. Any failure answers with an empty list, so the WebView just shows nothing.
   */
  private async completeCommandArguments(cmd: {
    origin: SurfaceId;
    requestId: string;
    name: string;
    prefix: string;
  }): Promise<void> {
    const session = this.originSession(cmd.origin);
    const items = session
      ? await collectArgumentCompletions(session.extensionRunner, cmd.name, cmd.prefix)
      : [];
    this.postEvent(
      { to: "surface", surfaceId: cmd.origin },
      { kind: "cmd_arg_results", requestId: cmd.requestId, items },
    );
  }

  // --------------------------------------------------------------------------
  // Open command menu in WebView
  // --------------------------------------------------------------------------

  protected showCommandQuickPick(origin?: SurfaceId): void {
    if (origin) {
      const surface = this.surfaces.get(origin);
      if (surface) {
        const target: PostTarget = { to: "surface", surfaceId: origin };
        this.pushCommandList(target, this.displayedSessionId(surface));
        this.postEvent(target, { kind: "open_cmd_menu" });
        return;
      }
    }
    // Command Palette route (`runCommand()`): no requesting face to address.
    this.pushCommandList();
    this.postEvent({ to: "activeSurface" }, { kind: "open_cmd_menu" });
  }

  /**
   * Supply a `CheckpointHost` (a `HostBridge` superset) implemented against this
   * provider, injected into `CheckpointManager`. Composition-root pattern: every
   * member delegates to an existing provider member via an arrow closure so the
   * object-literal getters read live provider state.
   */
  protected createCheckpointHost(): CheckpointHost {
    const getActiveEntry = () => this.activeEntry;
    const getSessionRegistry = () => this.sessionTabRegistry.sessionRegistry;
    const getWorkspaceState = () => this.hostWorkspaceState();
    const getSessionCwd = () => this.sessionCwd;
    const getActiveSession = () => this.session;
    const getActiveUiCache = () => this.uiCache;
    return {
      // HostBridge surface (reused as-is)
      postEvent: (target, event) => this.postEvent(target, event),
      get activeEntry() {
        return getActiveEntry();
      },
      get sessionRegistry() {
        return getSessionRegistry();
      },
      get workspaceState() {
        return getWorkspaceState();
      },
      pushState: (target, sessionId) => this.pushState(target, sessionId),
      pushMessages: (target, sessionId) => this.pushMessages(target, sessionId),
      pushTabs: () => this.sessionTabRegistry.pushTabs(),
      // Checkpoint-specific host access
      get sessionCwd() {
        return getSessionCwd();
      },
      get activeSession() {
        return getActiveSession();
      },
      get activeUiCache() {
        return getActiveUiCache();
      },
      refreshTreeIfOpen: () => this.refreshTreeIfOpen(),
      confirmViaWebView: (...args) => this.confirmViaWebView(...args),
      // Forward every argument: dropping the tail here is what silently lost
      // `secret` (unmasked API-key prompts) and would now also lose `signal`.
      inputViaWebView: (...args) => this.inputViaWebView(...args),
      selectViaWebView: (...args) => this.selectViaWebView(...args),
      originSession: (origin) => this.originSession(origin),
      isBrowserOrigin: (origin) => this.surfaces.get(origin)?.kind === "browser",
      getGitRepoRoot: (cwd) => this.getGitRepoRoot(cwd),
      sessionWorkplace: (sessionId) => this.checkpointWorkplace(sessionId),
      // The rules in effect now (read at each call, D9), as the file tools and Shell Review read them.
      placeAccess: (dir) => checkpointPlaceAccess(dir, this.accessRules.effectiveRoots()),
      getSessionPathById: (sessionId) => this.sessionTabRegistry.getSessionPathById(sessionId),
      openSourceSession: (checkpointId, origin) => this.openSourceSession(checkpointId, origin),
      diffViewer: this.checkpointDiffViewer(),
    };
  }

  /**
   * Supply a `ProjectSelectorHost` (a `HostBridge` superset) implemented against
   * this provider, injected into `ProjectSelector`. Same composition-root pattern.
   */
  /** The session face `origin` (default: the active face) shows, as a model-picker context. */
  protected modelSelectionContextOf(origin?: SurfaceId): ModelSelectionContext | undefined {
    const surface = origin === undefined ? this.activeSurface() : this.surfaces.get(origin);
    if (!surface) {
      return undefined;
    }
    const sessionId = this.displayedSessionId(surface);
    const session = sessionId
      ? this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session
      : undefined;
    return session && sessionId ? { origin: surface.id, sessionId, session } : undefined;
  }

  /** A ModelPickerHost over this class's state, for a host that runs the picker on its own. */
  protected createModelPickerHost(): ModelPickerHost {
    const getModelRuntime = () => this.modelRuntime;
    const getModelRegistry = () => this.modelRegistry;
    return {
      postEvent: (target, event) => this.postEvent(target, event),
      get modelRuntime() {
        return getModelRuntime();
      },
      get modelRegistry() {
        return getModelRegistry();
      },
      ensureSession: () => this.ensureSession(),
      saveSettingsForSession: (session) => this.sessionTabRegistry.saveSettingsForSession(session),
      pushModelState: (sessionId) => this.pushState({ to: "sessionIfShown", sessionId }, sessionId),
      modelSelectionContext: (origin) => this.modelSelectionContextOf(origin),
    };
  }

  protected createProjectSelectorHost(): ProjectSelectorHost {
    const getActiveEntry = () => this.activeEntry;
    const getSessionRegistry = () => this.sessionTabRegistry.sessionRegistry;
    const getWorkspaceState = () => this.hostWorkspaceState();
    const getActiveSession = () => this.session;
    return {
      // HostBridge surface (reused as-is)
      postEvent: (target, event) => this.postEvent(target, event),
      get activeEntry() {
        return getActiveEntry();
      },
      get sessionRegistry() {
        return getSessionRegistry();
      },
      get workspaceState() {
        return getWorkspaceState();
      },
      pushState: () => this.pushState(),
      pushMessages: () => this.pushMessages(),
      pushTabs: () => this.sessionTabRegistry.pushTabs(),
      // Project-specific host access
      taskflowStateDir: this.sharedHost?.taskflowStateDir,
      ...(this.sharedHost && {
        readProjectIndex: (file, workspace) => {
          if (!this.sharedReadRulesReady) return undefined;
          const allowed = buildSharedReadRoots(this.sharedHost!).roots;
          return readSharedTaskflowFile(
            file,
            sharedTaskflowReadPolicy(
              this.sharedHost!.dataDir,
              getAgentDir(),
              this.accessRules.effectiveRoots(),
              (p) => isPathAllowed(p, workspace, allowed),
              sharedReadLayout(this.sharedHost!),
            ),
          );
        },
      }),
      get activeSession() {
        return getActiveSession();
      },
      // Forward every argument: dropping the tail here is what silently lost
      // `secret` (unmasked API-key prompts) and would now also lose `signal`.
      inputViaWebView: (...args) => this.inputViaWebView(...args),
    };
  }

  /**
   * Supply a `SessionTabRegistryHost` implemented against this provider, injected
   * into `SessionTabRegistry`. Unlike the other host factories the registry does NOT
   * extend HostBridge (it is the supplier of activeEntry / sessionRegistry / pushTabs),
   * so this host carries only the provider concepts the registry calls back into:
   * WebView push helpers, session-creation material, and the per-session
   * uiContext/subscriber/activation builders (design §3.2).
   */
  protected createSessionTabRegistryHost(): SessionTabRegistryHost {
    const getServicesReady = () => !!this.servicesConfig;
    const getSessionCwd = () => this.sessionCwd;
    const getWorkspaceState = () => this.hostWorkspaceState();
    return {
      postEvent: (target, event) => this.postEvent(target, event),
      getConfiguredSessionDir: () => this.getConfiguredSessionDir(),
      ...(this.sharedHost ? { sharedHost: this.sharedHost } : {}),
      viewOnlySessionFile: (file) => this.viewOnlySessionFile(file),
      pushState: (target) => this.pushState(target),
      pushMessages: (target) => this.pushMessages(target),
      pushSystemPrompt: (target, sessionId) => this.pushSystemPrompt(target, sessionId),
      pushCommandList: (target, sessionId) => this.pushCommandList(target, sessionId),
      restoreProjectFromState: (sessionId, target) =>
        this.projectSelector.restoreProjectFromState(sessionId, target),
      clearExtensionUiState: (outgoing, target) => this.clearExtensionUiState(outgoing, target),
      replayExtensionUiState: (target) => this.replayExtensionUiState(target),
      get servicesReady() {
        return getServicesReady();
      },
      get sessionCwd() {
        return getSessionCwd();
      },
      get workspaceState() {
        return getWorkspaceState();
      },
      createSession: async (sessionManager, sessionStartEvent) =>
        (
          await this.createMainSessionQueued({
            sessionManager,
            ...(sessionStartEvent ? { sessionStartEvent } : {}),
          })
        ).session,
      closeSession: (session, reason, targetSessionFile) =>
        this.closeMainSession(session, reason, targetSessionFile),
      buildSessionUiContext: (sessionId, uiCache) => this.buildSessionUiContext(sessionId, uiCache),
      buildCommandContextActions: (entry) => this.buildCommandContextActions(entry),
      createSessionSubscriber: (entry) => this.createSessionSubscriber(entry),
      onEntryActivated: (entry) => this.onEntryActivated(entry),
      registerProjectState: (sessionId) => this.projectSelector.register(sessionId),
      resolveModel: async (provider, id) => {
        await this.authModelController.ensureAvailableModels();
        return this.authModelController.findAvailableModel(provider, id);
      },
      newSession: async () => {
        await this.newSession();
      },
      dropSessionState: (sessionId) => this.dropSessionState(sessionId),
      // Only the sidebar comes to show another session when the active tab changes; a face that
      // already showed it has its dialogs, and re-sending one would reset what it holds.
      replayPendingDialogs: (sessionId) => {
        if (this.sidebarSurfaceId === undefined) return;
        this.replayPendingDialogs({ to: "surface", surfaceId: this.sidebarSurfaceId }, sessionId);
        this.reshowOverlays(this.sidebarSurfaceId, sessionId);
        this.reshowTree(this.sidebarSurfaceId, sessionId);
      },
      settlePendingDialogs: (sessionId) => this.drainPendingDialogsForOwner(sessionId),
      sessionStatus: (sessionId) => this.sessionStatus(sessionId),
      worktreeDisplay: (sessionId) => this.recordWorktreeDisplay(sessionId),
      syncSurfaceTitles: () => this.syncSurfaceTitles(),
      // Called at notify time: the host builds its session list after the registry, so an
      // eager reference would capture `undefined`. By call time both exist.
      notifySessionRenamed: (sessionPath, newName) => this.onSessionRenamed(sessionPath, newName),
    };
  }

  /**
   * Gate A wiring (project-trust-gate-design.md §3): feed the unified trust
   * decision into the SDK resource loader so project-scope settings/extensions/
   * skills/prompts/themes/packages are withheld in an untrusted workspace.
   * Takes the value pre-resolved by the services-build entry point (read-once,
   * §2) — the closure returns that same value, never re-reads the store.
   * Returns undefined when the gate is disabled so the SDK skips its pre-trust
   * extension-load pass (M1). The SDK then keeps the SettingsManager's
   * projectTrusted, which carries the same value (a saved "do not trust" still
   * withholds with the gate off). MUST NOT prompt.
   */
  protected projectTrustReloadOptions(
    projectTrusted: boolean,
  ): { resolveProjectTrust: () => Promise<boolean> } | undefined {
    if (!isProjectTrustGateEnabled()) return undefined;
    return { resolveProjectTrust: async () => projectTrusted };
  }

  /**
   * レコード撤去後に「答えられる面が 1 つも残っていない」か。面の種別を問わない
   * （§3.4）。dispose の発火順（VS Code の保証外）に依存しないための唯一の述語。
   */
  private isLastSurfaceGone(): boolean {
    return this.surfaces.size === 0;
  }

  /**
   * 面のレコード撤去後に必ず通る後始末（§3.4）。`removed` は撤去した面の種類。呼び出し元は面ごとの
   * `onDidDispose`、{@link closeEditorSurface}、ブラウザの面が外れるとき（{@link closeBrowserSurface}
   * と接続の切断）— 他の場所（{@link detachSurface} 自体、`attachSurface` のサイドバー再 attach
   * 時の暗黙撤去）から呼ぶと、生存面が別にある通常の再 attach で `disposeAll()` が誤発火する。
   */
  protected afterSurfaceRemoved(removed: CoreSurface["kind"]): void {
    if (!this.isLastSurfaceGone()) return;
    this.onLastSurfaceGone(removed);
  }

  /**
   * The last face is gone. The extension settles every dialog; it closes every session only when
   * the last face was one of VS Code's: the sessions belong to VS Code's tabs, so a browser page
   * going away (a reload, a closed tab, the server stopping) must not end them or abort a response.
   */
  protected onLastSurfaceGone(removed: CoreSurface["kind"] = "sidebar"): void {
    this.drainPendingDialogs(); // H9: 答えられる面が消えたので待ち手を解放する
    if (removed === "browser") return;
    void this.sessionTabRegistry.disposeAll(); // B1 #4: UI 無しで agent loop が走り続けるのを防ぐ
  }

  /**
   * Open on the line of a face with no tab strip, which names `sessionId` because a question of it
   * waits for an answer. A browser page moves to that session by itself (the other pages of its
   * session stay), as after a `/new` typed on it, and the session's held questions are sent to it.
   * An editor face opens that session's editor tab, or brings it forward, and keeps showing its own
   * session. Nothing happens for a session that has no tab or is not loaded, for the session the
   * page already shows, or for the sidebar, whose tab strip marks the waiting tab instead.
   */
  protected openWaitingSession(origin: SurfaceId, sessionId: string): void {
    const surface = this.surfaces.get(origin);
    if (!surface) return;
    if (!this.sessionTabRegistry.tabs.some((t) => t.sessionId === sessionId)) return;
    const target = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session;
    if (!target) return;
    if (surface.kind === "browser") {
      if (surface.sessionId === sessionId) return;
      this.captureFollowOrigin(origin)(target);
    } else if (surface.kind === "editor") {
      this.openSessionInEditorTab(sessionId);
      // A face that was open already gets no `init`, so its session's held overlay is drawn here.
      const editorFace = this.editorSurfaceBySession.get(sessionId);
      if (editorFace !== undefined) {
        this.reshowOverlays(editorFace, sessionId);
        this.reshowTree(editorFace, sessionId);
      }
    }
  }

  /**
   * Tail of a surface-originated switch to `target` (already active): let the
   * originating editor surface follow (switchFollowOriginSurface), then repaint every
   * surface showing `target`. `from` is the origin's entry only when the origin is an
   * editor surface; `outgoing` is the origin's ext-UI cache. Both are resolved before
   * the switch, because a sidebar origin's displayed session changes with it.
   */
  protected followOriginAndRepaint(
    from: SessionEntry | undefined,
    outgoing: SessionExtUiCache | undefined,
    target: AgentSession,
    tailRequired: boolean,
    browserFace?: SurfaceId,
  ): void {
    const facesBefore = this.facesShowing(target.sessionId);
    let retargeted = from ? this.switchFollowOriginSurface(from, target) : false;
    // A browser page that sent the command follows by itself alone: the other pages that show
    // the same session stay where they are.
    if (browserFace !== undefined && this.moveBrowserSurface(browserFace, target.sessionId)) {
      retargeted = true;
    }
    if (!tailRequired && !retargeted) return;
    const t: PostTarget = { to: "session", sessionId: target.sessionId };
    this.clearExtensionUiState(outgoing, t);
    this.replayExtensionUiState(t);
    this.pushState(t, target.sessionId);
    this.pushMessages(t, target.sessionId);
    this.replayDialogsToNewFaces(facesBefore, target.sessionId);
    this.pushSystemPrompt(t, target.sessionId);
    // activateSession / setActiveTab pushed the project list before the retarget.
    if (retargeted) this.projectSelector.restoreProjectFromState(target.sessionId, t);
    this.syncSurfaceTitles();
    this.sessionTabRegistry.pushTabs();
  }

  /**
   * Resolve, as a Close, every custom overlay pinned to surface `id`. Every session's context is
   * asked, not only the one the surface shows: a surface that moved to another session keeps the
   * pin of the overlay it was shown. Call it after the surface record is gone (detach) or while the
   * surface re-initialises: the `ext_custom_close` that resolving emits then follows the pin, to be
   * dropped by `deliver` (surface gone) or, on a re-init, handled by the webview: a reloaded
   * webview has lost the overlay and drops the close (overlay id differs), a live webview
   * resyncing its composer still shows the overlay and closes it. Both end as a Close.
   *
   * `shown` is the session the surface showed until now. Only that session's overlays are visible on
   * it, so only those are resolved. The overlays of another session that were pinned to the surface
   * are held: they stay open and lose the pin, to be drawn on the next face that shows their session
   * ({@link reshowOverlays}).
   */
  private dismissOverlaysOnSurface(id: SurfaceId, shown: string | undefined): void {
    for (const entry of this.sessionTabRegistry.sessionRegistry.values()) {
      if (entry.sessionId === shown) entry.uiContext?.dismissOverlaysOn(id);
      else entry.uiContext?.releaseOverlaysOn?.(id);
    }
  }

  /** Tear down one attached surface's subscriptions and remove its record. */
  protected detachSurface(id: SurfaceId): void {
    this.composerBindings.delete(id);
    this.surfaceResetGenerations.delete(id);
    const surface = this.surfaces.get(id);
    if (!surface) return;
    // Read before the record goes: which session's overlays this face showed.
    const shownSessionId = this.displayedSessionId(surface);
    for (const d of surface.subscriptions) d.dispose();
    this.surfaces.delete(id);
    this.authModelController.dropModelSurface(id);
    this.overlayActiveBySurface.delete(id); // U-C, §4.2: no leaked entry for a dead face
    this.viewportWidthBySurface.delete(id); // U-D, §1.3: no leaked entry for a dead face
    this.markdownColumnsBySurface.delete(id);
    this.dropTreeRecordsOfSurface(id); // T2: a face that goes takes its held trees with it
    if (this.sidebarSurfaceId === id) this.sidebarSurfaceId = undefined;
    if (surface.kind === "editor" && this.editorSurfaceBySession.get(surface.sessionId) === id) {
      this.editorSurfaceBySession.delete(surface.sessionId);
    }
    if (surface.kind === "browser") {
      this.unindexBrowserSurface(surface.sessionId, id);
      // A page that goes (a reload, a closed browser tab) while it was the last face to show the
      // session: the session's questions are held as any question of a session no face shows, when
      // the session has a tab (its tab is marked, and showing the session sends them again). With
      // no tab nothing can show them again, so they settle as cancelled; a question left waiting
      // would hold the run that asked it.
      if (
        this.resolveTargets({ to: "session", sessionId: surface.sessionId }).length === 0 &&
        !this.sessionTabRegistry.tabs.some((t) => t.sessionId === surface.sessionId)
      ) {
        this.drainPendingDialogsForOwner(surface.sessionId);
      }
    }
    // Unlike the dialogs above, a custom overlay is shown on the one surface it is pinned to, so
    // other faces showing the same session do not keep it answerable: resolve it unconditionally.
    // After the record and the indexes are gone, so the close it emits is dropped, not posted.
    // Only the session this face showed is resolved; another session's overlay pinned here is held.
    this.dismissOverlaysOnSurface(id, shownSessionId);
  }

  // --------------------------------------------------------------------------
  // Browser faces
  // --------------------------------------------------------------------------

  private unindexBrowserSurface(sessionId: string, id: SurfaceId): void {
    const ids = this.browserSurfacesBySession.get(sessionId);
    if (!ids) return;
    ids.delete(id);
    if (ids.size === 0) this.browserSurfacesBySession.delete(sessionId);
  }

  /** Register a browser face that was just added to `surfaces` under the session it shows. */
  protected indexBrowserSurface(surface: Extract<CoreSurface, { kind: "browser" }>): void {
    let ids = this.browserSurfacesBySession.get(surface.sessionId);
    if (!ids) {
      ids = new Set();
      this.browserSurfacesBySession.set(surface.sessionId, ids);
    }
    ids.add(surface.id);
  }

  /** The browser face `id`, or undefined when `id` is not a live browser face. */
  protected browserFaceOf(id: SurfaceId | undefined): SurfaceId | undefined {
    return id !== undefined && this.surfaces.get(id)?.kind === "browser" ? id : undefined;
  }

  /**
   * The session /reload rebuilds for a command from `origin`. In VS Code it is a window-wide
   * operation on the active tab, whichever face it was typed in; a browser page reloads the
   * session it shows, which need not be the active one. Undefined: the active session.
   */
  protected reloadTargetOf(origin: SurfaceId | undefined): string | undefined {
    return this.browserFaceOf(origin) !== undefined
      ? this.originSession(origin as SurfaceId)?.sessionId
      : undefined;
  }

  /**
   * Point one browser face at another session (the page followed a `/new`, a fork, a resume of an
   * open tab). The other pages that show the old session do not move. Returns whether it moved.
   * The page is told the tab it shows now, so that a reload opens that tab, and the tab's name, for
   * its title.
   */
  protected moveBrowserSurface(id: SurfaceId, sessionId: string): boolean {
    const surface = this.surfaces.get(id);
    if (surface?.kind !== "browser" || surface.sessionId === sessionId) return false;
    this.unindexBrowserSurface(surface.sessionId, id);
    surface.sessionId = sessionId;
    this.indexBrowserSurface(surface);
    this.showTabOnBrowserSurface(surface);
    return true;
  }

  /**
   * Point every browser face that shows `oldSessionId` at `newSessionId` (the session was
   * regenerated, or a resume replaced it in its tab). Call it before the old session is retired:
   * retiring drops the old session's state, which closes the pages still pointing at it.
   */
  protected retargetBrowserSurfaces(oldSessionId: string, newSessionId: string): void {
    if (oldSessionId === newSessionId) return;
    for (const id of Array.from(this.browserSurfacesBySession.get(oldSessionId) ?? [])) {
      this.moveBrowserSurface(id, newSessionId);
    }
  }

  /** Tell the page which tab it shows now and what that tab is called (its browser tab's title). */
  private showTabOnBrowserSurface(surface: Extract<CoreSurface, { kind: "browser" }>): void {
    const tab = this.sessionTabRegistry.tabs.find((t) => t.sessionId === surface.sessionId);
    if (!tab) return;
    surface.host.showTab(tab.tabId);
    if (tab.name) surface.host.setTitle(tab.name);
  }

  /**
   * Close one browser face with `code` (the page shows the banner for it) and take it off the
   * books. The session stays: the face going away is not the session ending.
   */
  protected closeBrowserSurface(id: SurfaceId, code: number, reason: string): void {
    const surface = this.surfaces.get(id);
    if (surface?.kind !== "browser") return;
    this.detachSurface(id);
    surface.host.close(code, reason);
    this.afterSurfaceRemoved("browser");
  }

  /** Close every browser face with `code`: the chat server is stopping. */
  closeBrowserSurfaces(code: number, reason: string): void {
    for (const surface of Array.from(this.surfaces.values())) {
      if (surface.kind === "browser") this.closeBrowserSurface(surface.id, code, reason);
    }
  }
}
