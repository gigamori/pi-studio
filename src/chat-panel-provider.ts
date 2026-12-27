/**
 * WebviewViewProvider for the Pi Chat Panel (SDK-based).
 *
 * Holds an AgentSession directly via the pi SDK.
 * Forwards agent events to the WebView and handles user commands.
 */

import * as vscode from "vscode";
// Importing it registers the VS Code platform (core/platform.ts) for everything loaded with the
// provider; the provider also tells it where browser-started work shows its notifications.
import { bindOriginUi } from "./vscode-platform.ts";
import {
  type AgentSession,
  SessionManager,
  SettingsManager,
  getAgentDir,
  type ExtensionFactory,
  collectEntriesForBranchSummary,
  convertToLlm,
  generateBranchSummary,
  type SessionInfo,
} from "@earendil-works/pi-coding-agent";
import type {
  AddressedHostBoundMsg,
  CmdEntry,
  HostBoundMsg,
  ViewBoundMsg,
  ListEntry,
  TreeNodeDTO,
  TreeCheckpointDTO,
  TabInfo,
  SurfaceId,
} from "./webview/protocol.ts";
import {
  getProjectTrust,
  isProjectTrustGateEnabled,
  getStoredProjectTrust,
  setProjectTrust,
  hasGatedProjectResources,
} from "./project-trust.ts";
import {
  CheckpointManager,
  type Checkpoint,
  type CheckpointDiffViewer,
  isCheckpointShownInTree,
} from "./checkpoint-manager.ts";
import {
  type CheckpointDiffEntry,
  diffEditorOptions,
  listCheckpointDiff,
  openMultiFileDiff,
  openSingleFileDiff,
  type DiffPlacement,
  pathsWithFilterAttribute,
  readCheckpointTextDiff,
} from "./checkpoint-diff.ts";
import type { PackagesContext, ReloadBlock } from "./packages-controller.ts";
import type { OpenReadonlyView, ReadonlyViewUri } from "./readonly-view.ts";
import { exportTargetForPath, resolveTypedPath } from "./command-args.ts";
import { resolveWorkspaceCwd } from "./workspace-cwd.ts";
import { listSessionsUnion } from "./session-list.ts";
import { SessionListCache } from "./session-list-cache.ts";
import {
  askMissingSessionCwd,
  forkSessionIntoCwd,
  getMissingSessionCwdIssue,
  pathsEqual,
} from "./missing-session-cwd.ts";
import { filePreviewAlsoText, filePreviewRefusalText, readFilePreview } from "./file-preview.ts";
import { textForBrowserCard } from "./utf8-limit.ts";
import { LOCATE_LIMIT, linkRoots, locateFile, type LocatedFile } from "./file-locate.ts";
import {
  FILE_SCAN_LIMIT,
  composeExcludePattern,
  rankFileMentions,
  withParentFolders,
} from "./file-mention.ts";
import { ComposeInEditor } from "./compose-in-editor.ts";
import { listExtensionShortcuts } from "./extension-shortcuts.ts";
import { buildHotkeysText } from "./hotkeys.ts";
import {
  extractSessionDir,
  collectNonCustomChildren,
  extractEntryText,
} from "./session-tree-format.ts";
import { getHtml } from "./webview-html.ts";
import {
  createSidebarHost,
  createEditorHost,
  type ChatHost,
  type PostTarget,
} from "./chat-host.ts";
import {
  SessionDashboardController,
  type SessionDashboardHost,
} from "./session-dashboard-controller.ts";
import {
  AuthModelController,
  type AuthModelHost,
  type PageOrigin,
} from "./auth-model-controller.ts";
import { currentOrigin } from "./core/origin-context.ts";
import { ToolsYamlController, type ToolsYamlHost } from "./tools-yaml-controller.ts";
import { DEFAULT_EXCLUDE_PATTERNS } from "./models-dev-import/codex-models.ts";
import { readModelsJsonDecisionServers } from "./decision-models-json.ts";
import { ModelsJsonController, type ModelsJsonHost } from "./models-json-controller.ts";
import { ProjectSelector } from "./project-selector.ts";
import { SessionTabRegistry } from "./session-tab-registry.ts";
import { SettingsPanelController, type SettingsPanelHost } from "./settings-panel/controller.ts";
import { writeDefaultModelAndProvider } from "./settings-panel/model-pair-controller.ts";
import { CURRENT_SETTINGS_STAGE, SETTINGS_ROWS } from "./settings-panel/rows.ts";
import { buildVscodeRows, isCommandListKey, isUiConfigKey } from "./settings-panel/vscode-rows.ts";
import { EXTENSION_TOGGLE_KEYS } from "./extensions/index.ts";
import { SHELL_REVIEW_ROLE } from "./extensions/shell-review-decider.ts";
import {
  OWN_REPO_TITLE,
  comparablePath,
  describeBindingOutcome,
  inheritWorktreeBinding,
  isSamePath,
  ownRepoMessage,
  resolveBindTarget,
  resolveBindingState,
  type BindingState,
} from "./extensions/worktree-binding-core.ts";
import { listBindCandidates } from "./extensions/worktree-binding-candidates.ts";
import { createWorkTreeListCache } from "./extensions/worktree-binding-guard.ts";
import {
  describeWeakenedToggles,
  findWeakenedToggles,
  weakenedTogglesSignature,
} from "./workspace-toggle-notice.ts";
import {
  accessRulesWaitSignature,
  claimAccessRulesWarnings,
  describeAccessRulesNotice,
  describeEffectiveAccessRules,
  type AccessRulesWarning,
} from "./access-rules-notice.ts";
import { ACCESS_RULES_FILE_NAME } from "./extensions/access-rules.ts";
import type {
  AccessRootState,
  AccessRulesCheck,
  AccessRulesNotice,
} from "./extensions/access-rules-service.ts";
import {
  createModelMapHandler,
  type ModelThinkingOrigin,
} from "./settings-panel/model-thinking.ts";
import {
  SettingsPanelMessages,
  type SettingsPanelMessagesHost,
} from "./settings-panel/panel-messages.ts";
import * as nodeFs from "node:fs";
import { basename as nodeBasename, join as nodeJoin, relative as nodeRelative } from "node:path";
import type { CaddySetup, RootCertificateResult } from "./browser-chat.ts";
import { createCaddySkillExtension } from "./caddy-skill/extension.ts";
import * as nodeCrypto from "node:crypto";

import {
  COPY_POWER_ACCESS_URL_COMMAND,
  OPEN_CHAT_IN_BROWSER_COMMAND,
} from "./browser-chat-command.ts";
import { BrowserFaceHost } from "./browser/face-host.ts";
import {
  browserExecCommandAllowed,
  browserMenuEntries,
  browserPickerAllowed,
  browserRefusalText,
  browserRouteAllowed,
  browserSubmitAllowed,
  browserUserBashAllowed,
  stampInboundMessage,
} from "./browser/policy.ts";
import type { FaceChannel, StartList, StartOpenResult, StartRow } from "./browser/server.ts";
import { SESSION_ID_PATTERN, START_PAGE_SIZE } from "./browser/page.ts";
import { splitPrefixBody } from "./webview/composer-prefix.ts";
import type { SessionStatus } from "./webview/session-status.ts";
import { findStateRoot, readStateProject } from "./taskflow-state.ts";
import { ChatCore } from "./core/chat-core.ts";
import type { ClassifiedCommandLabel } from "./core/command-policy.ts";
import type { SessionEntry } from "./core/session-entry.ts";
import { platform } from "./core/platform.ts";
import { openLinkFromWebview } from "./external-link.ts";
import { defaultShareDeps, shareSession } from "./session-share.ts";
import type { CoreSurface, DisposableLike } from "./core/transport.ts";
import { selectStreamingTransient, NO_ACTIVE_SESSION_OWNER } from "./core/chat-core.ts";
import { formatRelativeTime } from "./core/chat-core.ts";
import type { CatalogFace, HostRoutes } from "./core/chat-core.ts";
import type { LeaveSession } from "@gigamori/pi-remove";
import { piLogoIconPath } from "./pi-logo-icon.ts";
export { selectStreamingTransient } from "./core/chat-core.ts";
export type { SessionEntry };

/**
 * Outcome of a branch-summary run. Returned by `handleSummarizeBranch` so the
 * dashboard flow can surface panel-agnostic VS Code notifications. The in-panel
 * chat tree flow ignores this and relies solely on the existing postEvent events.
 */
export type SummarizeOutcome = {
  status: "summarized" | "empty" | "error" | "cancelled";
  message?: string;
};

/** A field of a page's message that must be a non-empty string. */
function isFilledString(value: unknown): boolean {
  return typeof value === "string" && value !== "";
}

/** Column-selection ceiling for editor surfaces (§3.2, measured to be reachable). */
const MAX_CHAT_EDITOR_COLUMNS = 4;

/**
 * How long {@link ChatPanelProvider.startSessionWithInput} waits for the sidebar to finish `init`.
 * Not a measured value: the wait ends with the first-time services build and, in a multi-root
 * window, the folder picker, so it is only a bound that keeps a stuck sidebar from holding the
 * request forever.
 */
const CHAT_READY_TIMEOUT_MS = 60_000;

const CHAT_NOT_READY_TEXT =
  "The Pi chat panel is not ready yet. Choose the item again once it has opened.";
const CHAT_NO_SESSION_TEXT =
  "The Pi chat has no session. Check the error in the chat panel, then choose the item again.";
const CHAT_SIDEBAR_CLOSED_TEXT =
  "The Pi chat panel was closed. Choose the item again once it is open.";

/** Per root (`comparablePath`), what the access rules notice last shown was about. */
const ACCESS_RULES_NOTICE_STATE_KEY = "pi.accessRules.noticeShown";
const ACCESS_RULES_REVIEW = "Review";
const ACCESS_RULES_APPROVE = "Approve";
const ACCESS_RULES_SHOW = "Show rules";
const ACCESS_RULES_OPEN_FILE = "Open rules file";

/**
 * The origin of a palette command that runs while no face is attached (`forkSession` and
 * `importSessionFromFile`, and only those): the user at the keyboard, not a page. It is not the id
 * of any face (those are UUIDs), so nothing is addressed to it, and `originSurfaceKind` reads it,
 * and nothing else, as "local". It is not "": handleCommand replaces "" with the face the user is
 * looking at, and "" with no such face stays "unknown". A page cannot send it: its connection
 * stamps its own id over the origin of every message it sends (`stampInboundMessage`).
 */
export const PALETTE_ORIGIN: SurfaceId = "command-palette";

/**
 * Where `/remove` reports in the VS Code extension: a VS Code notification, whichever face
 * ran the command. Not `platform().ui.notify`, which sends to the page the command came from, and
 * that page shows the deleted session, so the teardown closes it.
 */
function notifyInVsCode(message: string, type: "info" | "warning" | "error"): void {
  if (type === "error") void vscode.window.showErrorMessage(message);
  else if (type === "warning") void vscode.window.showWarningMessage(message);
  else void vscode.window.showInformationMessage(message);
}

/**
 * The key of a `pi.*` VS Code setting under `getConfiguration("pi")` (`pi.subagent.enabled` is
 * `subagent.enabled`), or `undefined` when `key` is not one. Passing the full key to the `pi`
 * section would address `pi.pi.*`.
 */
function piSectionKey(key: string): string | undefined {
  return key.startsWith("pi.") && key.length > "pi.".length ? key.slice("pi.".length) : undefined;
}

/**
 * 1 つの webview 面の記帳。sidebar は最大 1、editor は N（D-A）。
 * private 型（export しない）。
 */
type ChatSurface = {
  /** attachSurface が採番する面の id。webview の HTML に埋め込まれ inbound の origin になる。 */
  readonly id: SurfaceId;
  readonly host: ChatHost;
  /** この面の購読（message / dispose / editor なら viewState）。面ごとに独立して dispose する。 */
  readonly subscriptions: vscode.Disposable[];
  /** init を 1 度でも受けたか。webview の再ロード判定に使う（U5 で参照）。 */
  initSeen: boolean;
} & (
  | { readonly kind: "sidebar" }
  | {
      readonly kind: "editor";
      readonly panel: vscode.WebviewPanel;
      /**
       * この面が表示しているセッション。書き換える経路は retargetSurface のみ（U4、I4）。
       * U3 で導入。
       */
      sessionId: string;
      /**
       * panel.active の最新値（chatEditorActive の再計算用）。U7 で導入。
       * I5: この値は `{to:"activeSurface"}` の解決にのみ使う。`isAddressed` /
       * `resolveTargets` / `deliver` の条件に入れてはならない（触ると壊れるもの #3 —
       * 可視性ゲートの誤りを構造的に不可能にしている）。
       */
      panelActive: boolean;
    }
);

export class ChatPanelProvider
  extends ChatCore<AuthModelController>
  implements vscode.WebviewViewProvider, vscode.WebviewPanelSerializer
{
  public static readonly viewType = "pi-studio.chatPanel";
  public static readonly editorViewType = "pi-studio.chatPanelEditor";

  /**
   * The resolved sidebar `WebviewView`, tracked independently of the surface record so the
   * provider can render a placeholder into it (and move the chat back) while the chat
   * is in the editor. Undefined until VS Code first resolves the view.
   */
  private sidebarView: vscode.WebviewView | undefined;
  /**
   * Ids of surfaces the provider is disposing itself right now (§3.4, D5). Such a
   * surface's own `onDidDispose` must NOT run teardown — the record and the
   * post-removal bookkeeping are already handled by the caller that disposed it
   * (`closeEditorSurface`). U4: the set (not a single bit) since editor is N.
   */
  private readonly swapping = new Set<SurfaceId>();
  /** Abort controller for the in-flight branch summary, so it can be cancelled. */
  private _summarizeAbort?: AbortController;
  /** The surface that started the in-flight branch summary; none for the dashboard's. */
  private _summarizeOrigin?: SurfaceId;
  private _summarizeOwner?: string;
  private readonly extensionUri: vscode.Uri;
  private readonly extensionContext: vscode.ExtensionContext;
  /**
   * Owns the Session Dashboard WebviewPanel and every dashboard action.
   * Reaches this provider only through the injected `SessionDashboardHost`.
   */
  private readonly sessionDashboardController: SessionDashboardController;
  /**
   * Owns the auth panel flows and the model surface (inline picker + QuickPick
   * model selectors). Reaches this provider only through the injected
   * `AuthModelHost`.
   */
  /**
   * Owns the tools.yaml overlay (read/write, panel push, feature toggle).
   * Reaches this provider only through the injected `ToolsYamlHost`.
   */
  private readonly toolsYamlController: ToolsYamlController;
  /**
   * Owns the `/providers` overlay (models.json provider CRUD). Reaches this
   * provider only through the injected `ModelsJsonHost`.
   */
  private readonly modelsJsonController: ModelsJsonController;
  /**
   * Host side of the settings panel (settings.json rows). Reaches this provider only through
   * the injected `SettingsPanelHost`; the model-map rows also read models through
   * `authModelController`.
   */
  private readonly settingsPanelController: SettingsPanelController;
  /** Message layer of the settings panel: WebView messages in, answers to the asking surface out. */
  private readonly settingsPanelMessages: SettingsPanelMessages;
  constructor(extensionUri: vscode.Uri, context: vscode.ExtensionContext) {
    super(extensionUri?.fsPath);
    this.extensionUri = extensionUri;
    this.extensionContext = context;
    this.sessionTabRegistry = new SessionTabRegistry(this.createSessionTabRegistryHost());
    this.checkpointManager = new CheckpointManager(this.createCheckpointHost());
    this.sessionDashboardController = new SessionDashboardController(
      this.createSessionDashboardHost(),
      this.checkpointManager,
    );
    this.authModelController = new AuthModelController(this.createAuthModelHost());
    this.toolsYamlController = new ToolsYamlController(this.createToolsYamlHost());
    this.modelsJsonController = new ModelsJsonController(this.createModelsJsonHost());
    this.projectSelector = new ProjectSelector(this.createProjectSelectorHost());
    this.settingsPanelController = new SettingsPanelController(
      this.createSettingsPanelHost(),
      SETTINGS_ROWS,
      CURRENT_SETTINGS_STAGE,
      buildVscodeRows(context.extension?.packageJSON),
      [SHELL_REVIEW_ROLE],
    );
    const settingsModelSource = {
      listModels: () => this.authModelController.getSettingsModels(),
      findModel: (provider: string, id: string) =>
        this.authModelController.findSettingsModel(provider, id),
    };
    this.settingsPanelController.registerKindHandler(
      "model-map",
      createModelMapHandler(settingsModelSource),
    );
    this.settingsPanelMessages = new SettingsPanelMessages(
      this.settingsPanelController,
      settingsModelSource,
      this.createSettingsPanelMessagesHost(),
    );
    bindOriginUi({
      notify: (origin, text) => this.noticeToBrowserOrigin(origin, text),
      ask: (origin, message, items) => this.askAtBrowserOrigin(origin, message, items),
      copy: (origin, text) => this.copyToBrowserOrigin(origin, text),
    });
  }

  /** Message-layer host: answers go to the asking surface, never to the active one. */
  private createSettingsPanelMessagesHost(): SettingsPanelMessagesHost {
    return {
      postEvent: (target, event) => this.postEvent(target, event),
      ensureSession: () => this.ensureSession(),
      originPort: (origin) => this.settingsPanelOrigin(origin),
      // Only a known face of VS Code counts as one: an origin no longer registered is a page, where
      // isBrowserOrigin would call it local.
      surfaceKind: (origin) => {
        const kind = this.surfaces.get(origin)?.kind;
        return kind === "sidebar" || kind === "editor" ? "vscode" : "page";
      },
      openVscodeSetting: (key) => {
        void vscode.commands.executeCommand("workbench.action.openSettings", key);
      },
      notify: (level, message) => {
        if (level === "error") void vscode.window.showErrorMessage(message);
        else if (level === "warning") void vscode.window.showWarningMessage(message);
        else void vscode.window.showInformationMessage(message);
      },
    };
  }

  /**
   * Command-palette "Pi: Open Settings": bring the chat panel forward and open the settings
   * panel on the face the user is looking at (the same resolution as `forkSession`).
   */
  async openSettingsPanel(): Promise<void> {
    await vscode.commands.executeCommand("pi-studio.chatPanel.focus");
    const origin = this.activeSurface()?.id;
    if (!origin) {
      vscode.window.showInformationMessage(
        "The Pi chat panel is not ready yet. Run Pi: Open Settings again once it has opened.",
      );
      return;
    }
    await this.handleCommand({ kind: "settings_open", origin });
  }

  /**
   * Settings panel host. The write target is `this.settingsManager`: the instance of the current
   * services config, which every session's services built on that config share
   * (`createAgentSessionServices` keeps the `settingsManager` option). Sessions built on an older
   * config hold their own instance and are reached through `liveSessions`.
   */
  private createSettingsPanelHost(): SettingsPanelHost {
    // The keys /reload compares are relative to the pi section (EXTENSION_TOGGLE_KEYS); the panel's
    // rows carry the full key, so the prefix is put on here and nowhere else.
    const servicesRebuildKeys = new Set(EXTENSION_TOGGLE_KEYS.map((key) => `pi.${key}`));
    return {
      writeTarget: () => this.settingsManager,
      liveSessions: () =>
        [...this.sessionTabRegistry.sessionRegistry.values()].map((entry) => entry.session),
      agentDir: () => getAgentDir(),
      knownToolNames: () => this.session?.getAllTools().map((tool) => tool.name) ?? [],
      // The value in effect of any `pi.*` VS Code setting: what every row of the panel shows.
      vscodeSetting: (key) => {
        const name = piSectionKey(key);
        return name === undefined ? undefined : vscode.workspace.getConfiguration("pi").get(name);
      },
      vscodeInspect: (key) => {
        const name = piSectionKey(key);
        return name === undefined
          ? undefined
          : vscode.workspace.getConfiguration("pi").inspect(name);
      },
      vscodeUpdate: async (key, value) => {
        const name = piSectionKey(key);
        if (name === undefined) throw new Error(`${key} is not a pi.* setting`);
        await vscode.workspace
          .getConfiguration("pi")
          .update(name, value, vscode.ConfigurationTarget.Global);
      },
      // pi's `markdown.showLinkUrls` reaches the faces in `ui_config`, which nothing else sends
      // again on a change, so the open chats are sent the saved value now. `notices.*` change
      // which lines `pushMessages` derives into the timeline, so every open session repaints its
      // history now instead of at its next turn boundary.
      afterSettingsWrite: (key) => {
        if (key === "markdown.showLinkUrls") {
          this.refreshUiConfig();
          return;
        }
        if (!key.startsWith("notices.")) return;
        for (const entry of this.sessionTabRegistry.sessionRegistry.values()) {
          this.pushMessages({ to: "sessionIfShown", sessionId: entry.sessionId }, entry.sessionId);
        }
      },
      // The faces read the interface settings from the `ui_config` they were sent, and the command
      // list from the `cmd_catalog` they were sent. Nothing sends either again when a VS Code
      // setting changes, so a saved one is sent now.
      afterVscodeWrite: (key) => {
        if (isUiConfigKey(key)) this.refreshUiConfig();
        if (isCommandListKey(key)) this.refreshCommandLists();
      },
      vscodeRebuildsServices: (key) => servicesRebuildKeys.has(key),
      // The same test as browser-chat.ts: a remote window has a remote name.
      vscodeRemoteWindow: () => vscode.env.remoteName !== undefined,
      // The picker's availability rule, so a pair is written only with a model the current
      // credentials give.
      findSettingsModel: (provider, modelId) =>
        this.authModelController.findSettingsModel(provider, modelId),
      // The decision models the registry lists with the current credentials, for the decision
      // models section and for the write of a use.
      decisionClassifiers: () => this.authModelController.getSettingsClassifiers(),
      // The decision servers models.json declares, and the move of a setting entry into it.
      decisionServersInModelsJson: () => readModelsJsonDecisionServers(),
      addDecisionServerToModelsJson: (server) =>
        this.modelsJsonController.addDecisionServer(server),
      // After a write of `defaultTools`: the added names are activated in every open main session.
      applyDefaultTools: () => this.applyDefaultToolsToOpenSessions(),
    };
  }

  /** The settings panel controller, for the panel's message handlers. */
  getSettingsPanelController(): SettingsPanelController {
    return this.settingsPanelController;
  }

  /** The session-side port for a settings panel write sent from `origin`. */
  settingsPanelOrigin(origin: SurfaceId): ModelThinkingOrigin {
    return {
      session: this.originSession(origin),
      saveSettingsForSession: (session) =>
        this.sessionTabRegistry.saveSettingsForSession(session as AgentSession),
      pushState: (session) => {
        const sessionId = (session as AgentSession).sessionId;
        this.pushState({ to: "session", sessionId }, sessionId);
      },
    };
  }

  /**
   * Supply a `SessionDashboardHost` (a `HostBridge` superset) implemented against
   * this provider, injected into `SessionDashboardController`. Same composition-root
   * pattern as `createCheckpointHost`: every member delegates to an existing
   * provider member via an arrow closure so the object-literal getters read live
   * provider state.
   */
  private createSessionDashboardHost(): SessionDashboardHost {
    const getActiveEntry = () => this.activeEntry;
    const getSessionRegistry = () => this.sessionTabRegistry.sessionRegistry;
    const getWorkspaceState = () => this.extensionContext.workspaceState;
    const getExtensionUri = () => this.extensionUri;
    const getSessionCwd = () => this.sessionCwd;
    const getHasSessionServices = () => !!this.servicesConfig;
    const getActiveSession = () => this.session;
    const getActiveSessionId = () => this.sessionTabRegistry.activeSessionId;
    // Cast the registry's readonly view to the (unchanged) dashboard host shape; the
    // dashboard only reads and mutates tab.name (allowed on the live array element).
    const getOpenTabs = () => this.sessionTabRegistry.tabs as TabInfo[];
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
      // Dashboard-specific host access
      get extensionUri() {
        return getExtensionUri();
      },
      get sessionCwd() {
        return getSessionCwd();
      },
      get hasSessionServices() {
        return getHasSessionServices();
      },
      get activeSession() {
        return getActiveSession();
      },
      get activeSessionId() {
        return getActiveSessionId();
      },
      isSessionBusy: (session) => this.isSessionBusy(session),
      sessionStatus: (sessionId) => this.sessionStatus(sessionId),
      getConfiguredSessionDir: () => this.getConfiguredSessionDir(),
      get openTabs() {
        return getOpenTabs();
      },
      saveTabs: () => this.sessionTabRegistry.saveTabs(),
      findOpenTabByPath: (sessionPath) => this.sessionTabRegistry.findOpenTabByPath(sessionPath),
      handleTabSwitch: (sessionId, sessionPath) =>
        this.sessionTabRegistry.handleTabSwitch(sessionId, sessionPath),
      openSessionFromPath: (...args) => this.sessionTabRegistry.openSessionFromPath(...args),
      confirmResume: (sessionPath) =>
        this.confirmSessionReplacement(this.session, {
          type: "session_before_switch",
          reason: "resume",
          targetSessionFile: sessionPath,
        }),
      resumeStartEvent: () => this.resumeStartEvent(this.session),
      activateSession: (session) => this.sessionTabRegistry.activateSession(session),
      addCurrentSessionToTabs: () => this.sessionTabRegistry.addCurrentSessionToTabs(),
      teardownTab: (sessionId) => this.sessionTabRegistry.teardownTab(sessionId),
      renameTabFromUser: (sessionId, name) =>
        this.sessionTabRegistry.renameTabFromUser(sessionId, name),
      flattenTreeToDTO: (tree, leafId, sm) => {
        const treeSessionId: string =
          (typeof sm?.getSessionId === "function" ? sm.getSessionId() : undefined) ?? "";
        return this.flattenTreeToDTO(tree, leafId, sm, treeSessionId, treeSessionId);
      },
      // dashboard action seams (summarize runs switchless against the given SM)
      summarizeBranch: (sm, targetLeafId) => this.handleSummarizeBranch(sm, targetLeafId),
      forkActiveSession: (entryId) => this.forkActiveSession(entryId, this.session),
      abortSummarize: () => this._summarizeAbort?.abort(),
    };
  }

  /**
   * Supply an `AuthModelHost` (a `HostBridge` superset) implemented against this
   * provider, injected into `AuthModelController`. Same composition-root pattern
   * as the other host factories: every member delegates to an existing provider
   * member via an arrow closure so the object-literal getters read live state.
   */
  private createAuthModelHost(): AuthModelHost {
    const getActiveEntry = () => this.activeEntry;
    const getSessionRegistry = () => this.sessionTabRegistry.sessionRegistry;
    const getWorkspaceState = () => this.extensionContext.workspaceState;
    const getModelRuntime = () => this.modelRuntime;
    const getModelRegistry = () => this.modelRegistry;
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
      // Auth/model-specific host access
      get modelRuntime() {
        return getModelRuntime();
      },
      get modelRegistry() {
        return getModelRegistry();
      },
      get activeSession() {
        return getActiveSession();
      },
      ensureSession: () => this.ensureSession(),
      saveSettingsToCurrentTab: () => this.sessionTabRegistry.saveSettingsToCurrentTab(),
      saveSettingsForSession: (session) => this.sessionTabRegistry.saveSettingsForSession(session),
      pushModelState: (sessionId) => this.pushState({ to: "sessionIfShown", sessionId }, sessionId),
      modelSelectionContext: (origin) => this.modelSelectionContextOf(origin),
      // Forward every argument: dropping the tail here is what silently lost
      // `secret` (unmasked API-key prompts) and would now also lose `signal`.
      inputViaWebView: (...args) => this.inputViaWebView(...args),
      selectViaWebView: (...args) => this.selectViaWebView(...args),
      writeDefaultModel: async (provider, modelId) => {
        const outcome = await writeDefaultModelAndProvider(
          this.settingsPanelController.host,
          "defaultModel",
          provider,
          modelId,
        );
        return outcome.ok ? undefined : outcome.message;
      },
      // The `deviceId` of pi's global settings.json, as the pi CLI's own login uses, so both
      // sign in to ChatGPT as one installation. Read from the latest services build on each call.
      getDeviceId: () => {
        const settingsManager = this.settingsManager;
        if (!settingsManager) {
          throw new Error("pi's settings are not loaded yet; open the chat and try again");
        }
        return settingsManager.getOrCreateDeviceId();
      },
    };
  }

  /**
   * Supply a `ToolsYamlHost` (a `HostBridge` superset) implemented against this
   * provider, injected into `ToolsYamlController`. Same composition-root pattern.
   */
  private createToolsYamlHost(): ToolsYamlHost {
    const getActiveEntry = () => this.activeEntry;
    const getSessionRegistry = () => this.sessionTabRegistry.sessionRegistry;
    const getWorkspaceState = () => this.extensionContext.workspaceState;
    const getActiveSession = () => this.session;
    const getSessionCwd = () => this.sessionCwd;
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
      // Tools-specific host access
      get activeSession() {
        return getActiveSession();
      },
      isSessionBusy: (session) => this.isSessionBusy(session),
      get sessionCwd() {
        return getSessionCwd();
      },
      originSession: (origin) => this.originSession(origin),
      reloadSession: (sessionId) => this.reloadSession(sessionId),
    };
  }

  /**
   * Supply a `ModelsJsonHost` implemented against this provider, injected into
   * `ModelsJsonController`. Same composition-root pattern as the other host
   * factories. `refreshModelList` / `refreshAuthStatus` delegate to the
   * existing `AuthModelController` pushes rather than duplicating them.
   */
  private createModelsJsonHost(): ModelsJsonHost {
    const getActiveEntry = () => this.activeEntry;
    const getSessionRegistry = () => this.sessionTabRegistry.sessionRegistry;
    const getWorkspaceState = () => this.extensionContext.workspaceState;
    const getModelRuntime = () => this.modelRuntime;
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
      // Providers-specific host access
      get modelRuntime() {
        return getModelRuntime();
      },
      get activeSession() {
        return getActiveSession();
      },
      isSessionBusy: (session) => this.isSessionBusy(session),
      isModelsDevImportEnabled: () =>
        vscode.workspace.getConfiguration("pi").get<boolean>("experimental.modelsDevImport") ??
        false,
      modelsDevImportExclude: () =>
        vscode.workspace
          .getConfiguration("pi")
          .get<unknown[]>("experimental.modelsDevImportExclude") ?? DEFAULT_EXCLUDE_PATTERNS,
      refreshModelList: () => this.authModelController.sendModelList(undefined, "update"),
      refreshAuthStatus: () => this.authModelController.pushAuthStatus(),
    };
  }

  /**
   * `/share` (src/session-share.ts). The confirmation is modal, so it shows where the command came
   * from (a browser page asks on the page); the URL goes back there too.
   */
  private async shareSession(origin: SurfaceId): Promise<void> {
    const session = this.resolveCommandSession(origin);
    if (!session) return;
    const share = "Share";
    const result = await shareSession(
      session,
      defaultShareDeps(
        async (message) =>
          (await platform().ui.ask("warning", message, { modal: true }, [share])) === share,
      ),
    );
    if (result.kind === "cancelled") return;
    if (result.kind === "error") {
      platform().ui.notify("error", result.message);
      return;
    }
    const lines =
      result.destination === "radius"
        ? [`Shared to Radius: ${result.url}`]
        : [`Share URL: ${result.url}`, `Gist: ${result.gistUrl}`];
    if (this.isBrowserOrigin(origin)) {
      this.postEvent(
        { to: "surface", surfaceId: origin },
        { kind: "info", title: "Share", body: lines.join("\n"), copyText: result.url },
      );
      return;
    }
    const open = "Open";
    const copy = "Copy";
    const choice = await vscode.window.showInformationMessage(lines.join("  "), open, copy);
    if (choice === open) openLinkFromWebview(result.url);
    else if (choice === copy) await vscode.env.clipboard.writeText(result.url);
  }

  override async exportSession(origin?: SurfaceId, typedPath?: string): Promise<void> {
    const session = this.resolveCommandSession(origin);
    if (!session) return;

    let chosen: string;
    if (typedPath !== undefined) {
      chosen = resolveTypedPath(typedPath, session.sessionManager.getCwd());
    } else {
      // The session's own cwd (the primary root it runs in), not the first folder of a multi-root
      // workspace.
      const startDir =
        session.sessionManager.getCwd() || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const sessionFile = (session as any).sessionFile as string | undefined;
      const baseName = sessionFile
        ? sessionFile.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "")
        : "session";
      const defaultFileName = `pi-session-${baseName}.html`;
      const defaultUri = startDir ? vscode.Uri.file(`${startDir}/${defaultFileName}`) : undefined;

      // The kind follows the name, as in the pi CLI: a name ending in .jsonl is the session branch
      // as JSONL, anything else HTML. Without a typed extension the result is HTML, as before.
      const target = await vscode.window.showSaveDialog({
        defaultUri,
        filters: { HTML: ["html"], JSONL: ["jsonl"] },
        saveLabel: "Export session",
      });
      if (!target) return;
      chosen = target.fsPath;
    }

    try {
      const { kind, path: outPath } = exportTargetForPath(chosen);
      // JSONL is written from the current branch only (not the whole tree), as the pi CLI does;
      // the absolute path matters because a relative one is taken from the extension host's cwd.
      const path =
        kind === "jsonl" ? session.exportToJsonl(outPath) : await session.exportToHtml(outPath);
      const openAction = "Open";
      const choice = await vscode.window.showInformationMessage(
        `Session exported to ${path}`,
        openAction,
      );
      if (choice === openAction) {
        const uri = vscode.Uri.file(path);
        await vscode.env.openExternal(uri);
      }
    } catch (e) {
      vscode.window.showWarningMessage(
        `Export failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  async selectModel(): Promise<void> {
    await this.authModelController.selectModel();
  }

  async selectShellReviewModel(): Promise<void> {
    await this.authModelController.selectShellReviewModel();
  }

  async selectDefaultModel(): Promise<void> {
    await this.authModelController.selectDefaultModel();
  }

  async selectRouterModel(): Promise<void> {
    await this.authModelController.selectRouterModel();
  }

  async selectChildSessionModel(level: unknown): Promise<void> {
    await this.authModelController.selectChildSessionModel(level);
  }

  pickModelForSetup(placeholder: string) {
    return this.authModelController.pickModelForSetup(placeholder);
  }

  isModelAvailableForSetup(provider: string, modelId: string) {
    return this.authModelController.isModelAvailableForSetup(provider, modelId);
  }

  async forkSession(): Promise<void> {
    await this.handleCommand({
      kind: "fork",
      latest: true,
      origin: this.activeSurface()?.id ?? PALETTE_ORIGIN,
    });
  }

  async importSessionFromFile(): Promise<void> {
    await this.handleCommand({
      kind: "import_session",
      origin: this.activeSurface()?.id ?? PALETTE_ORIGIN,
    });
  }

  async runCommand(): Promise<void> {
    await this.showCommandQuickPick();
  }

  /** Insert @path:L1-L2 reference for the current editor selection. */
  async sendSelection(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showInformationMessage("No active editor");
      return;
    }
    if (editor.selection.isEmpty) {
      vscode.window.showInformationMessage("No text selected");
      return;
    }
    const relativePath = vscode.workspace.asRelativePath(editor.document.uri);
    const startLine = editor.selection.start.line + 1;
    const endLine = editor.selection.end.line + 1;
    this.insertTextToInput(`@${relativePath}:${startLine}-${endLine}`);
    this.focusChat();
  }

  /** Open file picker and insert @path references into the input. */
  async addFile(): Promise<void> {
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: true,
      openLabel: "Add as context",
      defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
    });
    if (!uris?.length) return;

    const refs = uris.map((uri) => `@${vscode.workspace.asRelativePath(uri)}`).join(" ");
    this.insertTextToInput(refs);
    this.focusChat();
  }

  /** Insert @path reference for the active editor file. */
  async addCurrentFile(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showInformationMessage("No active editor");
      return;
    }
    if (editor.document.isUntitled) {
      vscode.window.showInformationMessage("Save the file before adding it as a reference");
      return;
    }
    const relativePath = vscode.workspace.asRelativePath(editor.document.uri);
    this.insertTextToInput(`@${relativePath}`);
    this.focusChat();
  }

  /** Insert @path for a file from the explorer context menu. */
  async addFileFromUri(uri: vscode.Uri): Promise<void> {
    const relativePath = vscode.workspace.asRelativePath(uri);
    this.insertTextToInput(`@${relativePath}`);
    this.focusChat();
  }

  /**
   * Gate observability (design §4): when an untrusted workspace holds project
   * `.pi/` resources that were withheld — with the gate on, or with it off and
   * a saved "do not trust" (getProjectTrust) — surface a
   * notice with a Trust action so gating is never silent. Suppression is keyed
   * to the STORED DECISION at show time (review L2): the notice re-fires when
   * the decision changes (including an out-of-band trust.json edit by the pi
   * CLI) but not on every services rebuild.
   */
  protected override maybeWarnUntrustedProject(cwd: string): void {
    if (getProjectTrust(cwd)) return;
    if (!hasGatedProjectResources(cwd)) return;
    const key = `pi.projectTrust.untrustedNoticeShown:${cwd}`;
    const decisionNow = String(getStoredProjectTrust(cwd)); // "false" | "null" here
    if (this.extensionContext.workspaceState.get<string>(key) === decisionNow) return;
    void this.extensionContext.workspaceState.update(key, decisionNow);
    void vscode.window
      .showWarningMessage(
        "Project .pi/ resources detected but this workspace is not trusted — they were skipped. " +
          "Run /trust to enable project tools, skills, and settings.",
        "Trust workspace",
      )
      .then((choice) => {
        if (choice === "Trust workspace") void this.trustCurrentWorkspace();
      });
  }

  /** The extension has VS Code's notifications, so it tells the user about updated extension changelogs. */
  protected override announcesExtensionChangelog(): boolean {
    return true;
  }

  /**
   * Tell the user once when this workspace's settings switch off a guard they switched on, or
   * switch on a capability they left off (`workspace-toggle-notice.ts`). Seven toggles keep the
   * window scope, so a workspace can set them; the three settings no workspace has a legitimate
   * reason to change are machine-scoped in the manifest instead. The notice shows again only when
   * the set of settings changes. It never throws: a notice is not worth a failed start.
   */
  protected override maybeWarnWeakenedToggles(): void {
    try {
      const cfg = vscode.workspace.getConfiguration("pi");
      const found = findWeakenedToggles((key) => cfg.inspect(key));
      const signature = weakenedTogglesSignature(found);
      const stateKey = "pi.weakenedTogglesNoticeShown";
      const state = this.extensionContext.workspaceState;
      if ((state.get<string>(stateKey) ?? "") === signature) return;
      void state.update(stateKey, signature);
      const message = describeWeakenedToggles(found);
      if (!message) return;
      const openAction = "Open workspace settings";
      void vscode.window.showWarningMessage(message, openAction).then((choice) => {
        if (choice === openAction) {
          void vscode.commands.executeCommand("workbench.action.openWorkspaceSettings");
        }
      });
    } catch (e) {
      console.warn(
        `[pi-studio] could not check the workspace settings for weakened guards: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Show each warning about access rules that cannot take effect once, in the form of the
   * weakened-toggles warning. The warnings shown are remembered in the workspace state, so one that
   * still holds is not shown again after the window reloads, and forgotten once it no longer holds,
   * so it is shown again when it comes back. It never throws.
   */
  protected override presentAccessRulesWarnings(warnings: readonly AccessRulesWarning[]): void {
    try {
      const stateKey = "pi.accessRules.warningsShown";
      const state = this.extensionContext.workspaceState;
      const stored = state.get<unknown>(stateKey);
      const before = Array.isArray(stored)
        ? stored.filter((id): id is string => typeof id === "string")
        : [];
      const { show, shown } = claimAccessRulesWarnings(before, warnings);
      if (shown.join("\n") !== before.join("\n")) void state.update(stateKey, shown);
      for (const warning of show) void vscode.window.showWarningMessage(warning.message);
    } catch (e) {
      console.warn(
        `[pi-studio] could not show the access rules warnings: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /** The approved access rules of every root, shared by every window. */
  protected override hostGlobalState(): vscode.Memento {
    return this.extensionContext.globalState;
  }

  /**
   * Show what a check of the access rules found, in the form of the weakened-toggles warning: one
   * notification per root, once per content. What a root waits on (a change to approve, a folder
   * made no access) is remembered in the workspace state, so the same content is not shown again
   * after the window reloads, and forgotten once the root settles, so it is shown again when it
   * comes back. Rules applied for the first time are recorded, so they are said once anyway.
   */
  protected override presentAccessRulesCheck(check: AccessRulesCheck): void {
    this.showAccessRulesNotices(check.notices, { skipPending: false });
  }

  /**
   * Opens a read-only document's URI without showing it (the approved side of the access rules
   * diff). Set by the extension during activation, next to `openReadonlyView`.
   */
  readonlyViewUri: ReadonlyViewUri | undefined;

  /**
   * `Pi: Review Access Rules`: check the rules files, then show what waits for approval (the diff,
   * then Approve when it can be approved), or, when nothing waits, the rules in effect as a
   * read-only document. A single waiting folder is shown at once; several are picked from a list.
   */
  async reviewAccessRules(): Promise<void> {
    const check = await this.checkAccessRules();
    if (check) this.showAccessRulesNotices(check.notices, { skipPending: true });
    const pending = this.accessRules.states().filter((state) => state.status === "pending");
    if (pending.length === 0) {
      await this.showEffectiveAccessRules();
      return;
    }
    let target = pending[0]!;
    if (pending.length > 1) {
      const picked = await vscode.window.showQuickPick(
        pending.map((state) => ({ label: state.root, description: state.change ?? "", state })),
        {
          title: "Access rules waiting for approval",
          placeHolder: "Pick a folder to review",
        },
      );
      if (!picked) return;
      target = picked.state;
    }
    await this.reviewPendingAccessRules(target);
  }

  /**
   * `skipPending`: a caller that shows every waiting root itself (the review command) has the
   * pending notices recorded as shown without a notification of their own.
   */
  private showAccessRulesNotices(
    notices: readonly AccessRulesNotice[],
    options: { skipPending: boolean },
  ): void {
    try {
      const store = this.extensionContext.workspaceState;
      const saved = store.get<unknown>(ACCESS_RULES_NOTICE_STATE_KEY);
      const shown: Record<string, unknown> =
        typeof saved === "object" && saved !== null && !Array.isArray(saved)
          ? (saved as Record<string, unknown>)
          : {};
      const waiting: Record<string, string> = {};
      for (const state of this.accessRules.states()) {
        const signature = accessRulesWaitSignature(state);
        if (signature !== undefined) waiting[comparablePath(state.root)] = signature;
      }
      for (const notice of notices) {
        if (notice.kind !== "applied") {
          const signature = accessRulesWaitSignature(notice.state);
          if (signature !== undefined && shown[comparablePath(notice.state.root)] === signature)
            continue;
          if (options.skipPending && notice.kind === "pending") continue;
        }
        this.showAccessRulesNotice(notice);
      }
      const unchanged =
        Object.keys(shown).length === Object.keys(waiting).length &&
        Object.entries(waiting).every(([key, value]) => shown[key] === value);
      if (!unchanged) void store.update(ACCESS_RULES_NOTICE_STATE_KEY, waiting);
    } catch (e) {
      console.warn(
        `[pi-studio] could not show the access rules notices: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  private showAccessRulesNotice(notice: AccessRulesNotice): void {
    const { level, message } = describeAccessRulesNotice(notice, "vscode");
    const { state } = notice;
    const show = (...actions: string[]): Thenable<string | undefined> =>
      level === "info"
        ? vscode.window.showInformationMessage(message, ...actions)
        : vscode.window.showWarningMessage(message, ...actions);
    if (notice.kind === "applied") {
      void show(ACCESS_RULES_SHOW).then((choice) => {
        if (choice === ACCESS_RULES_SHOW) void this.showEffectiveAccessRules();
      });
      return;
    }
    if (notice.kind === "broken") {
      void show(ACCESS_RULES_OPEN_FILE).then((choice) => {
        if (choice !== ACCESS_RULES_OPEN_FILE) return;
        void Promise.resolve(
          vscode.window.showTextDocument(vscode.Uri.file(state.rulesFile)),
        ).catch((e) =>
          vscode.window.showErrorMessage(
            `Could not open ${state.rulesFile}: ${e instanceof Error ? e.message : String(e)}`,
          ),
        );
      });
      return;
    }
    const actions = state.approvable
      ? [ACCESS_RULES_REVIEW, ACCESS_RULES_APPROVE]
      : [ACCESS_RULES_REVIEW];
    void show(...actions).then((choice) => {
      if (choice === ACCESS_RULES_REVIEW) void this.reviewPendingAccessRules(state);
      else if (choice === ACCESS_RULES_APPROVE && state.pendingId !== undefined)
        void this.approveAccessRules(state.root, state.pendingId);
    });
  }

  /** Open the diff of what waits for `state.root`, then offer Approve when it can be approved. */
  private async reviewPendingAccessRules(state: AccessRootState): Promise<void> {
    try {
      await this.openAccessRulesDiff(state);
    } catch (e) {
      void vscode.window.showErrorMessage(
        `Could not show the access rules of ${state.root}: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    if (!state.approvable || state.pendingId === undefined) return;
    const question =
      state.change === "deleted"
        ? `Approve the deletion of the access rules of ${state.root}?`
        : `Approve the access rules of ${state.root} as the diff shows them?`;
    const choice = await vscode.window.showWarningMessage(question, ACCESS_RULES_APPROVE);
    if (choice === ACCESS_RULES_APPROVE) await this.approveAccessRules(state.root, state.pendingId);
  }

  /**
   * `vscode.diff` of the approved content (a read-only document) and the rules file as it is now.
   * A deleted or unreadable file is shown as a read-only document too.
   */
  private async openAccessRulesDiff(state: AccessRootState): Promise<void> {
    const uriOf = this.readonlyViewUri;
    if (!uriOf) return;
    const record = state.record;
    const approved = uriOf(
      `approved ${ACCESS_RULES_FILE_NAME}`,
      record === undefined
        ? ""
        : record === "unusable"
          ? "The approved access rules cannot be read from VS Code's storage.\n"
          : record.text,
    );
    const current =
      state.current.kind === "absent"
        ? uriOf(`deleted ${ACCESS_RULES_FILE_NAME}`, "")
        : state.current.kind === "broken" && state.current.text === undefined
          ? uriOf(`unreadable ${ACCESS_RULES_FILE_NAME}`, `${state.current.reason}\n`)
          : vscode.Uri.file(state.rulesFile);
    await vscode.commands.executeCommand(
      "vscode.diff",
      approved,
      current,
      `Access rules: ${nodeBasename(state.root) || state.root} (approved \u2194 current)`,
      diffEditorOptions(this.isChatEditorActive() ? "beside-chat" : "active"),
    );
  }

  /**
   * Approve what waits for `root`. Reached only from this window's own UI (a notification's Approve,
   * the review's Approve): no route of a chat view, browser page or slash command calls it.
   */
  private async approveAccessRules(root: string, pendingId: string): Promise<void> {
    try {
      const result = await this.accessRules.approve(root, pendingId);
      for (const error of result.check.errors) console.warn(`[pi-studio] ${error}`);
      if (result.ok) {
        void vscode.window.showInformationMessage(
          result.outcome === "replaced"
            ? `Approved the access rules of ${root}. They apply from the next tool call, in open sessions too.`
            : `Approved the deletion of the access rules of ${root}. No rules apply to it from the next tool call.`,
        );
      } else {
        void vscode.window.showWarningMessage(result.message);
      }
      this.showAccessRulesNotices(result.check.notices, { skipPending: false });
    } catch (e) {
      void vscode.window.showErrorMessage(
        `Could not approve the access rules of ${root}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  private async showEffectiveAccessRules(): Promise<void> {
    await this.openReadonlyView?.(
      "Access rules",
      describeEffectiveAccessRules(this.accessRules.states()),
    );
  }

  /**
   * Apply a persisted trust change (review M1), on the services chain: rebuild the config and
   * regenerate every loaded tab built with the other decision (D3). Regenerating a busy session
   * is unsafe (same rule as the toggle-change reload path), and unlike the slash route the
   * palette command and the untrusted-notice action button reach here with no WebView-side
   * streaming rejection. The decision is already persisted by the caller; a busy tab is
   * regenerated once it settles, and the user is told so instead of the applied message.
   */
  private applyTrustChangeOrDefer(appliedMessage: string): Promise<void> {
    return this.runServicesOp(async () => {
      await this.rebuildSessionServices();
      const { deferred } = await this.regenerateOutdatedSessions(
        undefined,
        "Trust decision saved — a tab that is still busy applies it when its response finishes.",
      );
      // Refresh the slash-command catalog: project skills/prompts newly loaded (or
      // withheld) by the trust change surface via resourceLoader.getSkills(). The
      // /reload path pairs the regeneration with pushCommandList; this path must too,
      // or the catalog stays stale (e.g. a project skill does not appear after /trust
      // until another refresh).
      this.pushCommandListForActive();
      if (!deferred) platform().ui.notify("info", appliedMessage);
    });
  }

  /**
   * Grant trust to the current workspace (the /trust command and the untrusted
   * notice's action both land here): persist the decision, clear the notice
   * suppression (so a later untrust decision re-notifies), then rebuild
   * services so all three gate surfaces re-read it and the withheld resources
   * load — no window restart (design §5/§7). Mid-stream the regen is deferred
   * to the next /reload (decision is still persisted).
   */
  async trustCurrentWorkspace(): Promise<void> {
    setProjectTrust(this.sessionCwd, true);
    void this.extensionContext.workspaceState.update(
      `pi.projectTrust.untrustedNoticeShown:${this.sessionCwd}`,
      undefined,
    );
    await this.applyTrustChangeOrDefer(
      "Workspace trusted — project .pi/ resources are now active.",
    );
  }

  /**
   * /trust command (and the "Pi: Trust Workspace" palette command): save a trust
   * decision for the current workspace, then rebuild services so it applies
   * immediately (design §5). The decision is stored in pi-mono's trust.json,
   * shared with the pi CLI.
   */
  override async handleTrustCommand(origin?: SurfaceId): Promise<void> {
    const cwd = this.sessionCwd;
    const current = getStoredProjectTrust(cwd);
    const gateOn = isProjectTrustGateEnabled();
    const stateLabel = current === true ? "trusted" : current === false ? "untrusted" : "not set";
    const choices = [
      {
        id: "trust",
        label: "Trust this workspace",
        icon: "$(shield) ",
        detail: "Load project .pi/ resources (settings, extensions, skills, tools.yaml, mcp.json)",
        trusted: true,
      },
      {
        id: "untrust",
        label: "Do not trust this workspace",
        icon: "$(circle-slash) ",
        detail: "Withhold project .pi/ resources; user/global resources still load",
        trusted: false,
      },
    ];
    const title = `Project trust: ${cwd} (currently ${stateLabel}${gateOn ? "" : "; gate disabled"})`;
    let pick: (typeof choices)[number] | undefined;
    if (origin !== undefined && this.isBrowserOrigin(origin)) {
      // A page cannot reach a quick pick of VS Code: ask in the session the page shows.
      const picked = await this.selectViaWebView(
        "trust",
        title,
        choices.map(({ id, label, detail }) => ({ id, label, detail })),
        undefined,
        this.originEntry(origin)?.sessionId,
      );
      pick = choices.find((c) => c.id === picked);
    } else {
      pick = await vscode.window.showQuickPick(
        choices.map((c) => ({ ...c, label: `${c.icon}${c.label}` })),
        {
          title,
          placeHolder: "Save a trust decision for this workspace (shared with the pi CLI)",
        },
      );
    }
    if (!pick) return;
    if (pick.trusted) {
      await this.trustCurrentWorkspace();
      return;
    }
    setProjectTrust(cwd, false);
    // Pre-suppress the untrusted notice for this explicit decision: the user
    // just chose untrusted; re-notifying on the next rebuild would nag.
    void this.extensionContext.workspaceState.update(
      `pi.projectTrust.untrustedNoticeShown:${cwd}`,
      "false",
    );
    await this.applyTrustChangeOrDefer(
      "Workspace set to untrusted — project .pi/ resources are withheld.",
    );
  }

  /**
   * Switch the panel's primary workspace root (physical cwd / session anchor)
   * mid-session (spec: switch-primary-root §6). multi-root only. Rebuilds the services
   * config + settings against the new cwd (U1), then regenerates every idle tab's session on
   * it (S-b) preserving their conversations; a busy tab keeps its run on the old cwd and is
   * regenerated once it settles, as after a toggle change (D3: `regenerateOutdatedSessions`).
   * Warns when the new root lives in a different git repo (U2). In-session only
   * (non-persistent): a reload re-picks via determineSessionCwd.
   */
  async switchPrimaryRoot(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    // 1. multi-root gate
    if (folders.length < 2) {
      vscode.window.showInformationMessage(
        "Switch Primary Root: requires a multi-root workspace (2+ folders).",
      );
      return;
    }
    // 2. picker
    const picked = await this.pickPrimaryRoot();
    if (!picked) return; // dismissed
    // 3. no-op if unchanged
    if (picked === this.sessionCwd) return;
    // 4. different-repo warning (U2)
    const oldRepo = this.getGitRepoRoot(this.sessionCwd);
    const newRepo = this.getGitRepoRoot(picked);
    if (oldRepo !== newRepo) {
      const choice = await vscode.window.showWarningMessage(
        "The selected root is in a different git repository. This panel's checkpoints from the current repo will not be restorable while switched, but are NOT discarded.",
        { modal: true },
        "Switch",
      );
      if (choice !== "Switch") return;
    }
    // 5-8 run on the services chain, after the dialogs: an operation queued before them may
    // have changed the primary, so 3. is checked again there.
    await this.runServicesOp(async () => {
      if (picked === this.sessionCwd) return;
      const name = folders.find((f) => f.uri.fsPath === picked)?.name ?? picked;
      // 5. apply
      this.setSessionCwd(picked);
      // 6. rebuild services + settings against the new cwd (U1)
      await this.rebuildSessionServices();
      // 7. regenerate every tab (S-b), conversations preserved; a busy tab follows once it settles
      const { deferred } = await this.regenerateOutdatedSessions(
        undefined,
        `Switch Primary Root: now "${name}" — a tab that is still busy moves to it when its response finishes.`,
      );
      // 8. refresh git branch / checkpoints / bar for the new primary
      this.checkpointManager.updateGitBranch();
      this.checkpointManager.loadCheckpoints();
      this.checkpointManager.validateCheckpoints();
      const activeId = this.sessionTabRegistry.activeSessionId;
      if (activeId) this.pushState({ to: "session", sessionId: activeId }, activeId);
      this.sessionTabRegistry.pushTabs();
      if (!deferred) vscode.window.showInformationMessage(`Switch Primary Root: now "${name}".`);
    });
  }

  /**
   * Command palette: bind the chat the user used last (else the active tab) to a worktree under
   * the working directory, or unbind it. The target goes through the same validation, the same
   * own-repo confirmation and the same request (deferred while the session is answering) as
   * `/worktree`.
   */
  async bindChatToWorktree(): Promise<void> {
    const session = this.resolveCommandSession();
    if (!session) {
      vscode.window.showInformationMessage("Bind Chat to Worktree: no chat session to bind.");
      return;
    }
    const sessionId = session.sessionId;
    const tabName =
      this.sessionTabRegistry.tabs.find((tab) => tab.sessionId === sessionId)?.name ?? sessionId;
    const cwd = this.sessionCwd;
    let current: BindingState | undefined = this.worktreeBindings.lookup(sessionId);
    if (current === undefined) {
      const sm = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session?.sessionManager;
      if (sm && typeof sm.getEntries === "function") current = resolveBindingState(sm);
    }
    const currentRoot = current?.kind === "bound" ? current.root : undefined;

    type BindPick = vscode.QuickPickItem & { target: string };
    const items: BindPick[] = listBindCandidates(cwd, createWorkTreeListCache()).map(
      (candidate) => {
        const rel = nodeRelative(cwd, candidate.root).replaceAll("\\", "/");
        const isCurrent = currentRoot !== undefined && isSamePath(currentRoot, candidate.root);
        return {
          label: rel === "" ? nodeBasename(candidate.root) : rel,
          description:
            `branch ${candidate.branch ?? "unknown"}` +
            (candidate.mainCheckout ? " · main checkout" : "") +
            (isCurrent ? " · current" : ""),
          detail: candidate.root,
          target: candidate.root,
        };
      },
    );
    items.push({ label: "Unbind (no worktree)", target: "none" });
    items.push({ label: "Browse…", target: "" });
    const picked = await vscode.window.showQuickPick(items, {
      title: `Bind "${tabName}" to a worktree`,
      placeHolder: "Choose a worktree under the working directory",
    });
    if (!picked) return;
    let arg = picked.target;
    if (picked.label === "Browse…" && picked.target === "") {
      const chosen = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        defaultUri: vscode.Uri.file(cwd),
        openLabel: "Bind",
      });
      const dir = chosen?.[0]?.fsPath;
      if (!dir) return;
      arg = dir;
    }
    const target = resolveBindTarget(arg, cwd);
    if (!target.ok) {
      platform().ui.notify("error", `[worktree] ${target.reason}`);
      return;
    }
    if (target.ownRepo) {
      const choice = await vscode.window.showWarningMessage(
        OWN_REPO_TITLE,
        { modal: true, detail: ownRepoMessage(target.data) },
        "Bind",
      );
      if (choice !== "Bind") {
        platform().ui.notify("info", "[worktree] Binding cancelled.");
        return;
      }
    }
    const outcome = this.requestWorktreeBinding(sessionId, target.data);
    const told = describeBindingOutcome(outcome, target);
    platform().ui.notify(told.level, told.message);
  }

  /**
   * React to workspace folders being added/removed (spec §4.6). Two cases:
   *  - The current primary still exists (or there's no session / no folders): just
   *    re-push state so the status-bar Switch affordance reflects a single↔multi
   *    transition. No services churn.
   *  - The current primary FOLDER was removed: re-anchor to the first remaining
   *    folder and rebuild services + regenerate every idle tab (shares the switch flow),
   *    so file-tool cwd / settings / checkpoints stay coherent. A busy tab keeps its run
   *    on the old cwd and is regenerated once it settles, with a notice.
   * Runs on the services chain, so the folders and the primary are read after the operations
   * queued before it.
   */
  onWorkspaceFoldersChanged(): Promise<void> {
    return this.runServicesOp(async () => {
      if (!this.session) {
        this.pushState();
        return;
      }
      const folders = vscode.workspace.workspaceFolders ?? [];
      const stillValid =
        this.sessionCwd !== "" && folders.some((f) => f.uri.fsPath === this.sessionCwd);
      if (stillValid || folders.length === 0) {
        // no-folder (agent dir) primary or a still-present primary: only the
        // multi-root affordance may have changed.
        this.pushState();
        return;
      }
      // Current primary folder was removed and other folders remain → re-anchor.
      const reanchored = `Pi: primary workspace root removed — re-anchored to "${folders[0]!.name}".`;
      this.setSessionCwd(folders[0]!.uri.fsPath);
      await this.rebuildSessionServices();
      const { deferred } = await this.regenerateOutdatedSessions(
        undefined,
        `${reanchored} A tab that is still busy moves to it when its response finishes.`,
      );
      this.checkpointManager.updateGitBranch();
      this.checkpointManager.loadCheckpoints();
      this.checkpointManager.validateCheckpoints();
      const activeId = this.sessionTabRegistry.activeSessionId;
      if (activeId) this.pushState({ to: "session", sessionId: activeId }, activeId);
      this.sessionTabRegistry.pushTabs();
      if (!deferred) vscode.window.showInformationMessage(reanchored);
    });
  }

  /**
   * Opens text as a read-only document. The extension sets it during activation, in the same
   * synchronous run that registers the provider of those documents (as it sets `taskflowLog`);
   * until then nothing opens.
   */
  openReadonlyView: OpenReadonlyView | undefined;

  /** Show debug information for the current session. */
  override async showDebugInfo(origin?: SurfaceId): Promise<void> {
    const session = this.resolveCommandSession(origin);
    if (!session) return;
    const model = session.model as any;
    const routed = session.routedModel?.model;
    const lines = [
      `Session ID: ${session.sessionId}`,
      `Session Name: ${session.sessionName ?? "(unnamed)"}`,
      `Messages: ${session.messages.length}`,
      `Model: ${model ? `${model.provider}/${model.id}` : "none"}`,
      `Routed: ${routed ? `${routed.provider}/${routed.id}` : "none"}`,
      `Thinking: ${session.thinkingLevel}`,
      `Streaming: ${session.isStreaming}`,
      `CWD: ${resolveWorkspaceCwd(this.sessionCwd)}`,
      `Agent Dir: ${getAgentDir()}`,
      `Node: ${process.version}`,
      `Platform: ${process.platform} ${process.arch}`,
    ];

    // Extension diagnostics
    try {
      const extResult = session.resourceLoader.getExtensions();
      lines.push("", "--- Extensions ---");
      lines.push(`Loaded: ${extResult.extensions.length}`);
      for (const ext of extResult.extensions) {
        const cmds = [...ext.commands.keys()];
        lines.push(
          `  [${ext.sourceInfo?.path ?? "?"}] commands: ${cmds.length > 0 ? cmds.join(", ") : "(none)"}`,
        );
      }
      if (extResult.errors.length > 0) {
        lines.push(`Errors: ${extResult.errors.length}`);
        for (const err of extResult.errors) {
          lines.push(`  ${err.path}: ${err.error}`);
        }
      }
      lines.push(`ExtensionRunner: ${session.extensionRunner ? "present" : "MISSING"}`);
      if (session.extensionRunner) {
        const registeredCmds = session.extensionRunner.getRegisteredCommands();
        lines.push(
          `Registered commands: ${registeredCmds.map((c) => c.invocationName).join(", ") || "(none)"}`,
        );
      }
    } catch (e) {
      lines.push("", `--- Extensions (error reading) ---`, `${e}`);
    }
    // A page cannot see a VS Code editor: it gets the text on itself, as /hotkeys sends its own.
    if (origin !== undefined && this.isBrowserOrigin(origin)) {
      const body = lines.join("\n");
      this.postEvent(
        { to: "surface", surfaceId: origin },
        { kind: "info", title: "Debug info", body, copyText: body },
      );
      return;
    }
    await this.openReadonlyView?.("Debug info", lines.join("\n"));
  }

  /**
   * Show the session `origin` shows + its fork-related sessions, read in that session's cwd: a
   * page gets the text as an info card (cut at 256 KiB), a face of VS Code an untitled document.
   * Without an `origin` (the command palette) the session is the active one.
   */
  async showSessionsDocument(
    maxChars: number = 60,
    filter: string = "default",
    origin?: SurfaceId,
  ): Promise<void> {
    const session = origin !== undefined ? this.resolveCommandSession(origin) : this.session;
    const currentPath = session?.sessionManager?.getSessionFile();
    if (!session || !currentPath) {
      platform().ui.notify("info", "No active session.");
      return;
    }
    const cwd = resolveWorkspaceCwd(session.sessionManager.getCwd());

    try {
      const allSessions = await listSessionsUnion(cwd, this.getConfiguredSessionDir());
      if (!allSessions.length) {
        platform().ui.notify("info", "No sessions found.");
        return;
      }

      const byPath = new Map(allSessions.map((s) => [s.path, s]));

      // Collect related sessions: current + parent chain + children + siblings
      const relatedPaths = new Set<string>();
      relatedPaths.add(currentPath);

      const currentInfo = byPath.get(currentPath);

      // Walk up to find root parent
      let rootPath = currentPath;
      if (currentInfo?.parentSessionPath && byPath.has(currentInfo.parentSessionPath)) {
        rootPath = currentInfo.parentSessionPath;
        relatedPaths.add(rootPath);
      }

      // Add all children (forks) of root and current
      for (const s of allSessions) {
        if (s.parentSessionPath && relatedPaths.has(s.parentSessionPath)) {
          relatedPaths.add(s.path);
        }
      }

      const related = allSessions.filter((s) => relatedPaths.has(s.path));
      related.sort((a, b) => b.modified.getTime() - a.modified.getTime());

      // Determine common session directory from paths
      const sessionDir = extractSessionDir(related[0]!.path);

      // Build fork parent→children map
      const childSessions = new Map<string, typeof related>();
      const forkPaths = new Set<string>();
      for (const s of related) {
        if (s.parentSessionPath && relatedPaths.has(s.parentSessionPath)) {
          forkPaths.add(s.path);
          const siblings = childSessions.get(s.parentSessionPath) ?? [];
          siblings.push(s);
          childSessions.set(s.parentSessionPath, siblings);
        }
      }

      const lines: string[] = [
        `Sessions (${related.length} related / ${allSessions.length} total)  cwd: ${cwd}`,
        `dir: ${sessionDir}`,
        "",
      ];

      const rootSessions = related.filter((s) => !forkPaths.has(s.path));
      let idx = 0;

      for (const sess of rootSessions) {
        idx++;
        this.renderSessionBlock(lines, sess, idx, cwd, maxChars, sessionDir, filter);
        lines.push("");

        // Render fork children as separate blocks at same level
        const forks = childSessions.get(sess.path) ?? [];
        for (const fork of forks) {
          idx++;
          const forkName = this.fileNameFromPath(fork.path, sessionDir);
          const forkTs = this.formatTimestamp(fork.modified);
          lines.push(`[${idx}] [fork]`);
          lines.push(`    ${fork.messageCount} msgs  ${forkTs}`);
          lines.push(`    ${forkName}`);
          this.renderForkMessages(lines, fork.path, "    ", cwd, maxChars, filter);
          lines.push("");
        }
      }

      const text = lines.join("\n");
      if (origin !== undefined && this.isBrowserOrigin(origin)) {
        this.postEvent(
          { to: "surface", surfaceId: origin },
          { kind: "info", title: "Session tree", body: textForBrowserCard(text) },
        );
        return;
      }
      const doc = await vscode.workspace.openTextDocument({
        content: text,
        language: "plaintext",
      });
      await vscode.window.showTextDocument(doc, { preview: true });
    } catch (e) {
      platform().ui.notify(
        "error",
        `Sessions document failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  private fileNameFromPath(path: string, sessionDir: string): string {
    if (path.startsWith(sessionDir)) {
      const rest = path.slice(sessionDir.length);
      return rest.startsWith("/") || rest.startsWith("\\") ? rest.slice(1) : rest;
    }
    const sep = path.includes("/") ? "/" : "\\";
    const lastSep = path.lastIndexOf(sep);
    return lastSep >= 0 ? path.slice(lastSep + 1) : path;
  }

  private renderSessionBlock(
    lines: string[],
    sess: { path: string; name?: string; messageCount: number; modified: Date; id: string },
    idx: number,
    cwd: string,
    maxChars: number,
    sessionDir: string,
    filter: string = "default",
  ): void {
    const ts = this.formatTimestamp(sess.modified);
    const fileName = this.fileNameFromPath(sess.path, sessionDir);
    const header = sess.name ? `[${idx}] ${sess.name}` : `[${idx}]`;
    lines.push(header);
    lines.push(`    ${sess.messageCount} msgs  ${ts}`);
    lines.push(`    ${fileName}`);

    try {
      const sm = SessionManager.open(sess.path, undefined, cwd);
      const tree = sm.getTree();
      this.renderSessionTree(lines, tree, "    ", maxChars, undefined, filter);
    } catch {
      lines.push("    (unable to read session tree)");
    }
  }

  /**
   * Recursively render a session tree node list as ASCII text.
   * Each node contributes one line (with prefix). Branch points (multiple children)
   * are rendered with ├─ / └─ connectors.
   *
   * @param prefix  The prefix to prepend to each line at this level (e.g. "│  " or "   ")
   * @param isFirst Whether this call renders the first item after a branch connector (affects first-line prefix)
   * @param firstLinePrefix Override prefix for the very first line only (used after a ├─/└─ connector)
   */
  private renderSessionTree(
    lines: string[],
    nodes: { entry: any; children: any[] }[],
    prefix: string,
    maxChars: number,
    firstLinePrefix?: string,
    filter: string = "default",
  ): void {
    for (let ni = 0; ni < nodes.length; ni++) {
      const node = nodes[ni]!;
      const entry = node.entry;

      // Skip custom nodes transparently — recurse into children
      if (entry.type === "custom") {
        const children = node.children ?? [];
        if (children.length > 0) {
          this.renderSessionTree(
            lines,
            children,
            prefix,
            maxChars,
            ni === 0 ? firstLinePrefix : undefined,
            filter,
          );
        }
        continue;
      }

      const linePrefix = ni === 0 && firstLinePrefix !== undefined ? firstLinePrefix : prefix;

      // Format this node's text (respects filter)
      const label = this.entryLineText(entry, maxChars, filter);
      if (label) {
        lines.push(`${linePrefix}${label}`);
      }

      // Collect visible (non-custom) children, separate branch_summary from regular
      const allVisible = collectNonCustomChildren(node.children ?? []);
      const summaryChildren = allVisible.filter((c: any) => c.entry?.type === "branch_summary");
      const regularChildren = allVisible.filter((c: any) => c.entry?.type !== "branch_summary");

      // Render branch_summary children first (flat, same indent, no connector — matches tree)
      for (const sc of summaryChildren) {
        const sLabel = this.entryLineText(sc.entry, maxChars, filter);
        if (sLabel) lines.push(`${prefix}${sLabel}`);
      }

      if (regularChildren.length === 0) continue;

      if (regularChildren.length === 1) {
        this.renderSessionTree(lines, node.children ?? [], prefix, maxChars, undefined, filter);
      } else {
        for (let ci = 0; ci < regularChildren.length; ci++) {
          const isLast = ci === regularChildren.length - 1;
          const connector = isLast ? "\u2514\u2500 " : "\u251C\u2500 ";
          const childContinuePrefix = isLast ? prefix + "   " : prefix + "\u2502  ";
          this.renderSessionTree(
            lines,
            [regularChildren[ci]!],
            childContinuePrefix,
            maxChars,
            prefix + connector,
            filter,
          );
        }
      }
    }
  }

  /** Format an entry for text output, matching tree display typeChar + extractEntryText.
   *  Returns null if the entry should be hidden by the current filter. */
  private entryLineText(entry: any, maxChars: number, filter: string = "default"): string | null {
    const settingsTypes = new Set([
      "label",
      "custom",
      "model_change",
      "thinking_level_change",
      "session_info",
    ]);
    const isSettings = settingsTypes.has(entry?.type);
    const isToolResult = entry?.type === "message" && entry.message?.role === "toolResult";
    const isToolCallOnly =
      entry?.type === "message" &&
      entry.message?.role === "assistant" &&
      !this.hasTextContent(entry.message?.content);

    // Apply filter (same logic as webview passesFilter)
    switch (filter) {
      case "all":
        break;
      case "no-tools":
        if (isSettings || isToolResult || isToolCallOnly) return null;
        break;
      case "user-only":
        if (!(entry?.type === "message" && entry.message?.role === "user")) return null;
        break;
      case "labeled-only":
        // Labels are resolved in the tree, not available here — skip for text output
        break;
      default: // "default"
        if (isSettings) return null;
        break;
    }

    // Get text using the same logic as tree display
    const raw = extractEntryText(entry);
    const text = raw.replace(/[\r\n]+/g, " ").slice(0, maxChars);
    const truncated = text.length < raw.replace(/[\r\n]+/g, " ").length ? text + "..." : text;

    // TypeChar prefix (same as tree)
    let typeChar: string;
    if (entry.type === "message") {
      const role = entry.message?.role;
      if (role === "user") typeChar = "U";
      else if (role === "assistant" || role === "bashExecution") typeChar = "A";
      else if (role === "toolResult") typeChar = "T";
      else return null;
    } else if (entry.type === "branch_summary") {
      typeChar = "S";
    } else if (entry.type === "compaction") {
      typeChar = "C";
    } else if (
      entry.type === "label" ||
      entry.type === "model_change" ||
      entry.type === "thinking_level_change" ||
      entry.type === "session_info"
    ) {
      typeChar = ".";
    } else {
      return null;
    }

    return `${typeChar} ${truncated}`;
  }

  private hasTextContent(content: unknown): boolean {
    if (typeof content === "string") return content.trim().length > 0;
    if (Array.isArray(content)) {
      for (const c of content) {
        if (c?.type === "text" && typeof c.text === "string" && c.text.trim().length > 0)
          return true;
      }
    }
    return false;
  }

  private renderForkMessages(
    lines: string[],
    forkPath: string,
    indent: string,
    cwd: string,
    maxChars: number,
    filter: string = "default",
  ): void {
    try {
      const sm = SessionManager.open(forkPath, undefined, cwd);
      const tree = sm.getTree();
      this.renderSessionTree(lines, tree, indent, maxChars, undefined, filter);
    } catch {
      /* skip unreadable fork */
    }
  }

  private formatTimestamp(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  /** Send session tree (fork relationships between sessions) to WebView as an inline picker. */
  async showTreeQuickPick(): Promise<void> {
    if (!this.servicesConfig) return;
    const cwd = resolveWorkspaceCwd(this.sessionCwd);
    try {
      const sessions = await listSessionsUnion(cwd, this.getConfiguredSessionDir());
      if (!sessions.length) {
        vscode.window.showInformationMessage("No session tree available");
        return;
      }

      // Build parent-child tree from parentSessionPath
      const byPath = new Map(sessions.map((s) => [s.path, s]));
      const childrenOf = new Map<string | undefined, typeof sessions>();
      for (const s of sessions) {
        const parentKey = s.parentSessionPath;
        let siblings = childrenOf.get(parentKey);
        if (!siblings) {
          siblings = [];
          childrenOf.set(parentKey, siblings);
        }
        siblings.push(s);
      }

      const items: ListEntry[] = [];
      const pathMap = new Map<string, string>();
      const flatten = (parentPath: string | undefined, depth: number) => {
        const children = childrenOf.get(parentPath);
        if (!children) return;
        for (const s of children) {
          const indent = "\u00A0\u00A0".repeat(depth);
          items.push({
            id: s.path,
            label: `${indent}${s.name ?? s.firstMessage?.slice(0, 60) ?? s.id}`,
            description: formatRelativeTime(s.modified),
            detail: `${s.messageCount} messages`,
          });
          pathMap.set(s.path, s.path);
          flatten(s.path, depth + 1);
        }
      };
      // Roots: sessions whose parentSessionPath is undefined or points to a missing session
      const roots = sessions.filter(
        (s) => !s.parentSessionPath || !byPath.has(s.parentSessionPath),
      );
      const rootPaths = new Set(roots.map((r) => r.parentSessionPath));
      for (const rp of rootPaths) flatten(rp, 0);

      // Ownerless call site (command palette / internal, §2.3): owner = active session
      // id at call time (U-B, §1.2).
      const owner = this.sessionTabRegistry.activeSessionId ?? NO_ACTIVE_SESSION_OWNER;
      const state = this.ownerDialogState(owner);
      state.pickerData.set("tree", pathMap);
      const event: ViewBoundMsg = {
        kind: "item_list",
        pickerId: "tree",
        title: "Session Tree",
        items,
        sessionId: owner,
      };
      state.pickerEvents.set("tree", event);
      this.postEvent({ to: "session", sessionId: owner }, event);
    } catch (e) {
      vscode.window.showErrorMessage(`Tree failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // --------------------------------------------------------------------------
  // Session tree (in-session navigation)
  // --------------------------------------------------------------------------

  /**
   * Build the TreeNodeDTO[] and the leaf of `session`'s tree. The leaf is walked up
   * past custom entries (not in the DTO) to the nearest non-custom entry. Throws on
   * a session-manager failure; callers keep their own error handling.
   */
  private buildTreePayload(session: AgentSession): {
    nodes: TreeNodeDTO[];
    leafId: string | null;
  } {
    const sm = session.sessionManager;
    const tree = sm.getTree();
    let leafId = sm.getLeafId();
    if (leafId) {
      let entry = sm.getEntry(leafId) as any;
      while (entry && entry.type === "custom") {
        leafId = entry.parentId ?? null;
        entry = leafId ? sm.getEntry(leafId) : undefined;
      }
    }
    return { nodes: this.flattenTreeToDTO(tree, leafId, sm, session.sessionId), leafId };
  }

  /**
   * Rebuild the tree of every session a surface shows, without opening the
   * overlay; used after checkpoint mutations. Each session's tree goes to the
   * surfaces showing it; a surface whose tree is closed drops the message.
   */
  protected override refreshTreeIfOpen(): void {
    const shown = new Set<string>();
    for (const surface of this.surfaces.values()) {
      const sessionId = this.displayedSessionId(surface);
      if (sessionId) shown.add(sessionId);
    }
    for (const sessionId of shown) {
      const session = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session;
      if (!session?.sessionManager) continue;
      try {
        const { nodes, leafId } = this.buildTreePayload(session);
        this.postEvent({ to: "sessionIfShown", sessionId }, {
          kind: "tree_refresh",
          nodes,
          leafId,
          sessionId,
        } as any);
      } catch {
        // silently ignore — tree refresh is best-effort
      }
    }
  }

  /** Build TreeNodeDTO[] from the origin surface's session tree and send it to that surface. */
  protected override async handleTreeOpen(origin: SurfaceId): Promise<void> {
    const session = this.originSession(origin);
    if (!session?.sessionManager) return;
    // Re-validate so stale checkpoint refs don't show as phantom markers.
    this.checkpointManager.validateCheckpoints();
    try {
      const { nodes, leafId } = this.buildTreePayload(session);
      // T2: the face now holds this session's tree; other sessions' records on it stay (M3).
      // An existing record keeps its instance, so a re-open names the same tree (ID 照合).
      const record = this.ensureTreeRecord(origin, session.sessionId);
      this.postEvent({ to: "surface", surfaceId: origin }, {
        kind: "tree_data",
        nodes,
        leafId,
        filterMode: this.settingsManager?.getTreeFilterMode(),
        sessionId: session.sessionId,
        treeInstanceId: record.treeInstanceId,
      } as any);
    } catch (e) {
      platform().ui.notify("error", `Tree failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * T3: the face shows the session again — send its held tree, with the summary state the record
   * kept (T5). The payload is rebuilt from the live session, so the nodes are fresh; the webview
   * restores the view state it stashed when it hid the tree. Delivered terminal states are spent
   * here (L1); a still-running one keeps waiting for its end.
   */
  protected override reshowTree(surfaceId: SurfaceId, sessionId: string): void {
    const record = this.treeRecordFor(surfaceId, sessionId);
    if (!record) return;
    const session = this.sessionTabRegistry.sessionRegistry.get(sessionId)?.session;
    if (!session?.sessionManager) {
      this.dropTreeRecordsOfSession(sessionId);
      return;
    }
    try {
      const { nodes, leafId } = this.buildTreePayload(session);
      this.postEvent({ to: "surface", surfaceId }, {
        kind: "tree_data",
        nodes,
        leafId,
        filterMode: this.settingsManager?.getTreeFilterMode(),
        sessionId,
        treeInstanceId: record.treeInstanceId,
        reshow: true,
        summary: record.summary,
      } as any);
      if (record.summary && record.summary.state !== "running") record.summary = undefined;
    } catch {
      // best-effort, as refreshTreeIfOpen
    }
  }

  /** Flatten SessionTreeNode[] to TreeNodeDTO[] via DFS, skipping custom entries.
   *
   * Custom nodes (e.g. task-list) are transparent: not included in the result,
   * children re-parented to the nearest non-custom ancestor.
   * `currentSessionId` marks (`isCurrentSession`) the checkpoints of the session whose tree this is:
   * the session a surface shows, or on the dashboard the session it opened. The tree shows the
   * checkpoints of `treeSessionId` (the session whose tree this is; `currentSessionId` when
   * omitted) and those made in the work tree that session works in, not those of another work tree
   * or repo. The dashboard opens trees of sessions other than the active one.
   */
  private flattenTreeToDTO(
    tree: any[],
    leafId: string | null,
    sm: any,
    currentSessionId: string,
    treeSessionId: string = currentSessionId,
  ): TreeNodeDTO[] {
    const result: TreeNodeDTO[] = [];

    // Types hidden by the WebView's default filter (passesFilter / SETTINGS_TYPES).
    // These exist in the DTO so "all" filter can show them, but a checkpoint
    // marker on them is invisible in the default view. Treat them as non-anchors
    // for unrooted attachment.
    const HIDDEN_FROM_DEFAULT = new Set([
      "label",
      "custom",
      "model_change",
      "thinking_level_change",
      "session_info",
    ]);

    // First pass: collect entry IDs that are user-visible in default filter.
    // Any checkpoint whose entryId is empty OR points to a non-visible entry
    // (e.g. session_info / model_change bootstrap entries, custom entries,
    // or stale ids from a prior session) is treated as "unrooted" and anchored
    // at the first user-visible node so the user can still find it.
    const emittedIds = new Set<string>();
    const collectIds = (nodes: any[]): void => {
      for (const node of nodes) {
        if (node.entry?.type && !HIDDEN_FROM_DEFAULT.has(node.entry.type)) {
          emittedIds.add(node.entry.id);
        }
        if (node.children?.length) collectIds(node.children);
      }
    };
    collectIds(tree);

    const toDTO = (c: Checkpoint): TreeCheckpointDTO => ({
      id: c.id,
      label: c.label,
      origin: c.origin,
      createdAt: c.createdAt,
      sessionId: c.sessionId,
      sessionName: c.sessionName,
      isCurrentSession: c.sessionId === currentSessionId,
    });

    // Pre-index checkpoints by entryId for O(1) lookup instead of O(M) filter per node
    const cpByEntryId = new Map<string, Checkpoint[]>();
    const unrootedRaw: Checkpoint[] = [];
    // The work tree root costs a synchronous git call; ask for it only for a record that is not
    // this session's own, and once.
    let workTreeRoot: string | undefined;
    let workTreeRootKnown = false;
    const treeWorkTreeRoot = (): string | undefined => {
      if (!workTreeRootKnown) {
        const workplace = this.checkpointWorkplace(treeSessionId);
        workTreeRoot = workplace.kind === "dir" ? this.getGitRepoRoot(workplace.cwd) : undefined;
        workTreeRootKnown = true;
      }
      return workTreeRoot;
    };
    for (const c of this.checkpointManager.getCheckpoints()) {
      if (
        c.sessionId !== treeSessionId &&
        !isCheckpointShownInTree(c, treeSessionId, treeWorkTreeRoot())
      )
        continue;
      if (!c.entryId || !emittedIds.has(c.entryId)) {
        unrootedRaw.push(c);
      } else {
        let arr = cpByEntryId.get(c.entryId);
        if (!arr) {
          arr = [];
          cpByEntryId.set(c.entryId, arr);
        }
        arr.push(c);
      }
    }
    const unrooted = unrootedRaw
      .sort((a, b) => a.createdAt - b.createdAt)
      .map<TreeCheckpointDTO>(toDTO);
    let unrootedAttached = false;

    // Walk the raw tree. effectiveParentId is the id of the nearest non-custom
    // ancestor that was actually emitted, or null for roots.
    const walk = (nodes: any[], effectiveParentId: string | null) => {
      for (const node of nodes) {
        const entry = node.entry;

        if (entry.type === "custom") {
          // Skip custom, re-parent children to nearest non-custom ancestor
          if (node.children?.length) walk(node.children, effectiveParentId);
          continue;
        }

        const text = extractEntryText(entry);
        const flat = text.replace(/[\r\n]+/g, " ");
        const truncated = flat.slice(0, 100);
        const fullText = truncated !== flat ? flat : undefined;

        // Compute hasText for assistant messages (same as CLI hasTextContent)
        let hasText: boolean | undefined;
        if (entry.type === "message" && entry.message?.role === "assistant") {
          const content = entry.message.content;
          hasText = false;
          if (typeof content === "string") {
            hasText = content.trim().length > 0;
          } else if (Array.isArray(content)) {
            for (const c of content) {
              if (c?.type === "text" && typeof c.text === "string" && c.text.trim().length > 0) {
                hasText = true;
                break;
              }
            }
          }
        }

        // Collect non-custom children to compute isEndpoint
        const nonCustomChildren = collectNonCustomChildren(node.children ?? []);

        // Attach checkpoints whose entryId matches this entry (O(1) Map lookup)
        const cpRaw = cpByEntryId.get(entry.id);
        let attached = cpRaw
          ? cpRaw.sort((a, b) => a.createdAt - b.createdAt).map<TreeCheckpointDTO>(toDTO)
          : [];

        // Anchor pre-conversation checkpoints to the first user-visible entry
        // (skip entries hidden by the default filter so the marker actually shows)
        if (!unrootedAttached && unrooted.length > 0 && !HIDDEN_FROM_DEFAULT.has(entry.type)) {
          attached = [...unrooted, ...attached];
          unrootedAttached = true;
        }

        result.push({
          id: entry.id,
          parentId: effectiveParentId,
          type: entry.type,
          role: entry.type === "message" ? entry.message?.role : undefined,
          text: truncated,
          fullText,
          label: node.label ?? sm.getLabel(entry.id),
          isLeaf: entry.id === leafId,
          childCount: nonCustomChildren.length,
          isEndpoint:
            nonCustomChildren.filter(
              (c: any) => c.entry?.type === "message" || c.entry?.type === "custom_message",
            ).length === 0,
          hasText,
          checkpoints: attached.length > 0 ? attached : undefined,
        });

        if (node.children?.length) walk(node.children, entry.id);
      }
    };

    walk(tree, null);
    return result;
  }

  /** Edit a label on a tree entry of the origin surface's session. */
  private async handleTreeLabelEdit(
    origin: SurfaceId,
    entryId: string,
    label: string | undefined,
  ): Promise<void> {
    const entry = this.originEntry(origin);
    const sm = entry?.session.sessionManager;
    if (!sm) return;
    sm.appendLabelChange(entryId, label);
    this.postEvent({ to: "surface", surfaceId: origin }, {
      kind: "tree_label_updated",
      entryId,
      label,
      sessionId: entry.sessionId,
    } as any);
  }

  /** Show a branch summary in the timeline at the branch point. */
  private async handleTreeShowSummary(origin: SurfaceId, summaryId: string): Promise<void> {
    const sessionEntry = this.originEntry(origin);
    if (!sessionEntry) return;
    const session = sessionEntry.session;
    const sm = session.sessionManager;
    const entry = sm.getEntry(summaryId) as any;
    if (!entry || entry.type !== "branch_summary") return;

    const summary: string = entry.summary ?? "";
    // Resolve parentId: walk up past custom entries to find the nearest non-custom ancestor
    let parentId: string | null = entry.parentId;
    if (parentId) {
      let pe = sm.getEntry(parentId) as any;
      while (pe && pe.type === "custom") {
        parentId = pe.parentId ?? null;
        pe = parentId ? sm.getEntry(parentId) : undefined;
      }
    }
    if (!parentId) return;

    // Capture what the face was when it asked, before the branch move's await: the webview
    // generation (a reload or a composer resync re-initialises the face and closes its tree,
    // T3b) and the binding (which session the face shows). Both are re-checked after the move
    // so a delayed post lands on the face that asked, not on whatever reset in the meantime.
    const resetGeneration = this.surfaceResetGeneration(origin);

    // Check if parent is on the current branch
    const branch = sm.getBranch();
    const branchIds = new Set(branch.map((e: any) => e.id));

    if (!branchIds.has(parentId)) {
      // Navigate to the parent's branch first
      try {
        const result = await session.navigateTree(parentId, {});
        if (result.cancelled || result.aborted) return;
        this.afterTreeNavigate(sessionEntry, parentId);
      } catch {
        return;
      }
    }

    if (this.surfaceResetGeneration(origin) !== resetGeneration) return;
    if (!this.faceShows(origin, sessionEntry.sessionId)) return;

    this.postEvent({ to: "surface", surfaceId: origin }, {
      kind: "show_branch_summary",
      parentId,
      summary,
      summaryId,
      sessionId: sessionEntry.sessionId,
    } as any);
  }

  /**
   * Summarize a branch without navigating to it.
   *
   * Returns a {@link SummarizeOutcome} describing what happened so panel-agnostic
   * callers (the dashboard flow) can surface VS Code notifications. The existing
   * postEvent events (relied on by the in-panel chat tree) are unchanged; the
   * in-panel caller simply ignores the return value.
   *
   * `origin` is the surface that started the in-panel summary; the dashboard flow
   * has none. With one, the summary acts on the session that surface shows: its model, stream
   * function and settings are used, every event goes to that surface, and its tree is reopened
   * afterwards.
   * Without one, the model and settings are the active session's, and the events and the tree
   * go to the active surface when the target is the active session.
   */
  private async handleSummarizeBranch(
    targetSm: SessionManager,
    targetLeafId: string,
    origin?: SurfaceId,
    ids?: { owner: string; treeInstanceId: number; operationId: number },
  ): Promise<SummarizeOutcome> {
    const session = origin !== undefined ? this.resolveCommandSession(origin) : this.session;
    if (!session) {
      // No `send` yet, so the surface that asked (if any) is told directly. A tagged ask is
      // answered with its tuple echoed, so the waiting overlay can match the failure to its
      // operation.
      if (origin !== undefined) {
        this.postEvent({ to: "surface", surfaceId: origin }, {
          kind: "tree_summary_failed",
          ...(ids !== undefined
            ? {
                sessionId: ids.owner,
                treeInstanceId: ids.treeInstanceId,
                operationId: ids.operationId,
              }
            : {}),
        } as any);
        this.postEvent(
          { to: "surface", surfaceId: origin },
          { kind: "fault", error: "No active session" },
        );
      }
      return { status: "error", message: "No active session" };
    }
    // T5: the summary belongs to the session it acts on — the face's owner at start. While it
    // runs the face may leave: progress is then not delivered, and how it ended is kept in the
    // (face, session) record the open tree made (T2), for the re-show to tell (T3, L1).
    const owner = session.sessionId;
    const record = origin !== undefined ? this.treeRecordFor(origin, owner) : undefined;
    const currentRecord = (): boolean =>
      !record || (origin !== undefined && this.treeRecordFor(origin, owner) === record);
    const shown = (): boolean => origin !== undefined && this.faceShows(origin, owner);
    // The dashboard has no surface of its own, and its tree reflects only the ACTIVE session: its
    // progress / completion / cancel / fault events (and the tree reopen) fire only when the
    // target IS the active session's manager. A dashboard summarize of another session skips
    // them and relies solely on the returned outcome for feedback.
    const isActiveTarget = targetSm === session.sessionManager;
    const send = (event: ViewBoundMsg): void => {
      // T1: tree_summary_* name the session they act on; the fault beside them does not. A tagged
      // run also carries its (instance, operation) tuple on every event.
      const tagged = (
        event.kind === "fault"
          ? event
          : {
              ...event,
              sessionId: owner,
              ...(ids !== undefined
                ? { treeInstanceId: ids.treeInstanceId, operationId: ids.operationId }
                : {}),
            }
      ) as ViewBoundMsg;
      if (origin !== undefined) {
        if (!currentRecord() || !shown()) return; // held, or the originating tree was discarded
        this.postEvent({ to: "surface", surfaceId: origin }, tagged);
      } else if (isActiveTarget) this.postEvent({ to: "activeSurface" }, tagged);
    };
    const endSummary = (state: "complete" | "failed" | "cancelled"): void => {
      if (!record || !currentRecord()) return;
      if (shown())
        record.summary = undefined; // delivered now: a later re-show tells nothing
      else
        record.summary = {
          kind: "branch",
          targetId: targetLeafId,
          state,
          ...(ids !== undefined ? { operationId: ids.operationId } : {}),
        };
    };
    // One admitted operation per tree instance: a tagged start refused here echoes its tuple and
    // leaves the first waiter (and its abort handle) untouched.
    if (
      ids !== undefined &&
      !this.admitTreeOp(origin!, ids.owner, ids.treeInstanceId, ids.operationId, "branch")
    ) {
      send({ kind: "tree_summary_failed" });
      send({ kind: "fault", error: "another tree operation is already waiting" });
      return { status: "error", message: "another tree operation is already waiting" };
    }
    // Only one branch summary may run at a time: `_summarizeAbort` is a single field,
    // so a second concurrent run would clobber the first's abort handle (F3). With the
    // dashboard input-lock removed, an in-panel and a dashboard summarize can now
    // overlap, so guard explicitly and surface it on the flow the caller is watching.
    if (this._summarizeAbort) {
      const busy = "A branch summary is already in progress.";
      send({ kind: "tree_summary_failed" });
      send({ kind: "fault", error: busy });
      return { status: "error", message: busy };
    }
    // model / thinking level / stream function / branch-summary and retry settings come from the
    // session the summary acts on (the one `origin` shows; the active one for the dashboard); the
    // branch entries and writes operate on `targetSm`, which may be a different (non-active)
    // session. The key and headers are not passed: the session's stream function resolves them
    // from the model's provider.
    const model = session.model;
    if (!model) {
      send({ kind: "tree_summary_failed" });
      send({ kind: "fault", error: "No model selected" });
      return { status: "error", message: "No model selected" };
    }
    // A null leaf (before any entry, e.g. after navigating to re-edit the first message) is a
    // valid head: `collectEntriesForBranchSummary` treats it as the root and returns the whole
    // target branch. `?? null` folds an undefined from a manager that omits the leaf into null,
    // because `getBranch(undefined)` would return the current branch instead of the root.
    const currentLeafId: string | null = targetSm.getLeafId() ?? null;
    let completeSent = false;
    try {
      // Arm the abort handle at the very top of `try` (before the first await), for two
      // reasons: (1) the finally below then clears it on EVERY exit path — empty return,
      // throw, or normal — so it can never stay stuck; (2) nothing between the busy guard
      // above and here awaits, so a second concurrent call cannot slip past the guard
      // before `_summarizeAbort` is set (closes the TOCTOU window, G1). Exposed for
      // external cancellation (dashboard / in-tab progress Cancel) (B1 #5). The surface that
      // started it is kept with the handle, so that a page's `tree_abort_summary` stops only the
      // summary that page started.
      const abortController = new AbortController();
      this._summarizeAbort = abortController;
      this._summarizeOrigin = origin;
      this._summarizeOwner = owner;
      // T5: from here the summary runs; the open tree's record keeps its state for the return.
      if (record) {
        record.summary = {
          kind: "branch",
          targetId: targetLeafId,
          state: "running",
          ...(ids !== undefined ? { operationId: ids.operationId } : {}),
        };
      }
      send({ kind: "tree_summary_progress", text: "" });
      // Collect entries unique to the target branch (from target leaf back to common ancestor with current branch)
      const { entries } = collectEntriesForBranchSummary(targetSm, targetLeafId, currentLeafId);
      if (entries.length === 0) {
        send({ kind: "tree_summary_complete" });
        endSummary("complete");
        return {
          status: "empty",
          message: "Nothing to summarize: this node is not on a divergent branch.",
        };
      }
      const settingsManager = (session as any).settingsManager;
      const branchSummarySettings = settingsManager?.getBranchSummarySettings?.() ?? {};
      // A virtual model is routed first, as upstream's AgentSession._getSummarizationRequestAuth
      // does (pi coding-agent core/agent-session.ts, v1.5.2): the summary sizes its input and output
      // from the model it gets, and takes the thinking level the route picked. Upstream's
      // isVirtualModel is not exported; a model the session's runtime lists that is not one of its
      // physical models is a virtual one.
      const runtime = session.modelRuntime;
      const isVirtual =
        runtime.getModel(model.provider, model.id) !== undefined &&
        runtime.getPhysicalModel(model.provider, model.id) === undefined;
      const request = isVirtual
        ? await runtime.resolveModel(model, convertToLlm(session.messages), {
            reason: "direct",
            thinkingLevel: session.thinkingLevel,
            signal: abortController.signal,
          })
        : { model, thinkingLevel: session.thinkingLevel };
      // Without a key or headers in the options, the session's stream function resolves them (and
      // the provider itself, including providers an extension registered natively) through the
      // model runtime. `session.agent` is read without `?.` so a session that has none throws
      // here instead of silently falling back to the global provider registry.
      const result = await generateBranchSummary(entries, {
        model: request.model,
        signal: abortController.signal,
        thinkingLevel: request.thinkingLevel,
        reserveTokens: branchSummarySettings.reserveTokens,
        streamFn: session.agent.streamFunction,
        retry: settingsManager?.getRetrySettings?.(),
        callbacks: {
          onRetryScheduled: (attempt, maxAttempts, _delayMs, errorMessage) => {
            send({
              kind: "tree_summary_progress",
              text: `retry ${attempt}/${maxAttempts}: ${errorMessage}`,
            });
          },
        },
      });
      if (result.aborted) {
        send({ kind: "tree_summary_cancelled" });
        endSummary("cancelled");
        return { status: "cancelled" };
      }
      if (result.error) throw new Error(result.error);
      if (result.summary) {
        // Recapture the head immediately before mutating. For a LIVE (open-tab) target
        // manager, entries may have been appended during the awaited generateBranchSummary,
        // advancing the leaf past the `currentLeafId` read up front (F2); restoring the
        // stale leaf would strand those later appends on the wrong branch. `currentLeafId`
        // stays the ancestor basis for entry collection above; `restoreLeafId` is where
        // we return the head (null: back before any entry, via `resetLeaf`).
        const restoreLeafId: string | null = targetSm.getLeafId() ?? currentLeafId;
        // Temporarily set leaf to target branch, append summary, then restore in
        // finally so a throw in branchWithSummary doesn't strand the session on
        // the target leaf (B1 #5).
        targetSm.branch(targetLeafId);
        try {
          targetSm.branchWithSummary(
            targetLeafId,
            result.summary,
            {
              readFiles: result.readFiles ?? [],
              modifiedFiles: result.modifiedFiles ?? [],
            },
            false,
          );
        } finally {
          if (restoreLeafId === null) targetSm.resetLeaf();
          else targetSm.branch(restoreLeafId);
        }
      }
      send({ kind: "tree_summary_complete" });
      completeSent = true;
      endSummary("complete");
      if (origin !== undefined) {
        // T5/ID 照合: the reopen is part of the visible flow; a face that left is told by the
        // re-show. The visible success repaints the still-open tree with fresh nodes on the SAME
        // instance — a fresh open would mint a new record behind a live operation.
        if (currentRecord() && shown()) {
          if (record) {
            this.checkpointManager.validateCheckpoints();
            try {
              const { nodes, leafId } = this.buildTreePayload(session);
              this.postEvent({ to: "surface", surfaceId: origin }, {
                kind: "tree_data",
                nodes,
                leafId,
                filterMode: this.settingsManager?.getTreeFilterMode(),
                sessionId: owner,
                treeInstanceId: record.treeInstanceId,
              } as any);
            } catch (e) {
              platform().ui.notify(
                "error",
                `Tree failed: ${e instanceof Error ? e.message : String(e)}`,
              );
            }
          } else {
            await this.handleTreeOpen(origin);
          }
        }
      } else if (isActiveTarget) {
        this.checkpointManager.validateCheckpoints();
        try {
          const { nodes, leafId } = this.buildTreePayload(session);
          this.postEvent({ to: "activeSurface" }, { kind: "tree_data", nodes, leafId } as any);
        } catch (e) {
          vscode.window.showErrorMessage(
            `Tree failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      return { status: "summarized" };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // A throw after the completion was sent (reopening the tree) is about the tree, not the
      // summary, which is already written: the surface must not be told it failed.
      if (!completeSent) {
        send({ kind: "tree_summary_failed" });
        endSummary("failed");
      }
      send({ kind: "fault", error: `Branch summary failed: ${message}` });
      return { status: "error", message };
    } finally {
      this._summarizeAbort = undefined;
      this._summarizeOrigin = undefined;
      this._summarizeOwner = undefined;
      if (ids !== undefined) this.clearTreeOp(origin!, ids.owner, ids.operationId);
    }
  }

  /** Fork `source` (the session to branch) from a specific entry directly (no QuickPick). */
  private async handleForkFrom(
    entryId: string,
    source: AgentSession | undefined,
    origin?: SurfaceId,
    knownText?: string | null,
  ): Promise<void> {
    if (this.isSessionBusy(source)) {
      platform().ui.notify("warning", "Cannot fork while streaming is in progress.");
      return;
    }
    const follow = this.captureFollowOrigin(origin);
    // `knownText` is the caller's own lookup (null: it found no text); without one, look it up here.
    const selectedText =
      knownText !== undefined
        ? (knownText ?? undefined)
        : source?.getUserMessagesForForking().find((message) => message.entryId === entryId)?.text;
    const forked = await this.forkActiveSession(entryId, source);
    if (!forked) return;
    // Repaint is fully supplied by forkActiveSession's registerNewTab ->
    // setActiveTab directed tail ({to:"session"}). The former undirected
    // pushState()/pushMessages() here repainted the last-active surface, so an
    // editor surface owned by the pre-fork session got the fork's content
    // without retargeting (displayed ≠ owned; same class as switchSession).
    // A fork typed in an editor surface retargets that surface onto the fork
    // (the source tab stays), so it owns what it shows.
    follow(forked);
    // The message the fork started from is put back into the input of the fork, as the pi CLI
    // does, so it can be reworded and sent. The text is the new session's draft: it goes to the
    // surface that typed the command when that surface now shows the fork, else to the surfaces
    // that do. `replaceBody` makes it replace the draft the input may still hold from the source tab.
    // With no surface showing the fork (the typing surface closed on the way, and no sidebar), the
    // text is dropped with a warning, as the inject_text of an extension is.
    if (selectedText) {
      const originSurface = origin === undefined ? undefined : this.surfaces.get(origin);
      const target: PostTarget =
        originSurface && this.displayedSessionId(originSurface) === forked.sessionId
          ? { to: "surface", surfaceId: originSurface.id }
          : { to: "session", sessionId: forked.sessionId };
      if (this.resolveTargets(target).length === 0) {
        console.warn(
          `[fork] dropped 'inject_text': no surface shows session "${forked.sessionId}"`,
        );
        return;
      }
      this.postEvent(target, {
        kind: "inject_text",
        text: selectedText,
        raw: true,
        replaceBody: true,
      });
    }
  }

  /**
   * Fork `source` at `entryId` into a NEW tab, services-direct (review H8). `source`
   * is the session the caller means to branch (the origin surface's, an extension's
   * own, or the active one for the dashboard), not necessarily the global active.
   * Branches the source's own SessionManager rather than routing through the
   * single-session `runtime` (whose `_session` may be a different/stale session — which
   * made forking from a freshly-created `/new` tab fail). Mirrors the SDK fork logic
   * (agent-session-runtime.ts:181-248) without tearing down a live registry session.
   * `position` is upstream's: `"before"` (the default) branches from the parent of the user
   * message `entryId`, so the message itself is left out; `"at"` makes `entryId` (any entry) the
   * leaf of the new session.
   * Returns the forked session, or undefined on failure/invalid entry/cancellation.
   */
  protected override async forkActiveSession(
    entryId: string,
    source: AgentSession | undefined,
    options?: { position?: "before" | "at" },
  ): Promise<AgentSession | undefined> {
    if (!source || !this.servicesConfig) return undefined;
    const position = options?.position ?? "before";
    const sm = source.sessionManager;
    const selectedEntry = sm.getEntry(entryId) as any;
    if (
      !selectedEntry ||
      (position === "before" &&
        (selectedEntry.type !== "message" || selectedEntry.message?.role !== "user"))
    ) {
      platform().ui.notify("warning", "Cannot fork from this entry.");
      return undefined;
    }
    if (
      !(await this.confirmSessionReplacement(source, {
        type: "session_before_fork",
        entryId,
        position,
      }))
    ) {
      return undefined;
    }
    const sessionDir = sm.getSessionDir();
    const currentFile = source.sessionFile;
    const targetLeafId: string | null =
      position === "at" ? selectedEntry.id : selectedEntry.parentId;
    let forkSm: SessionManager;
    if (!targetLeafId) {
      // Parentless fork: a fresh session linked to the current one as its parent.
      forkSm = SessionManager.create(sm.getCwd(), sessionDir);
      forkSm.newSession({ parentSession: currentFile });
    } else if (currentFile) {
      const src = SessionManager.open(currentFile, sessionDir);
      const forkedPath = src.createBranchedSession(targetLeafId);
      if (!forkedPath) {
        platform().ui.notify("warning", "Failed to create forked session.");
        return undefined;
      }
      forkSm = SessionManager.open(forkedPath, sessionDir);
    } else {
      platform().ui.notify("warning", "Cannot fork a session that has no file.");
      return undefined;
    }
    // The fork copies only the entries up to the fork point, so the binding is written again.
    inheritWorktreeBinding(sm, forkSm);
    this.sessionTabRegistry.saveSettingsToCurrentTab();
    const { session } = await this.createMainSessionQueued({
      sessionManager: forkSm,
      model: source.model,
      thinkingLevel: source.thinkingLevel,
      sessionStartEvent: {
        type: "session_start",
        reason: "fork",
        previousSessionFile: currentFile,
      },
    });
    this.sessionTabRegistry.registerNewTab(session);
    return session;
  }

  /** Send workspace diagnostics (errors/warnings) as context. */
  async sendDiagnostics(): Promise<void> {
    const allDiagnostics = vscode.languages.getDiagnostics();
    const parts: string[] = [];

    for (const [uri, diagnostics] of allDiagnostics) {
      const issues = diagnostics.filter(
        (d) =>
          d.severity === vscode.DiagnosticSeverity.Error ||
          d.severity === vscode.DiagnosticSeverity.Warning,
      );
      if (!issues.length) continue;

      const relativePath = vscode.workspace.asRelativePath(uri);
      for (const d of issues) {
        const severity = d.severity === vscode.DiagnosticSeverity.Error ? "ERROR" : "WARNING";
        parts.push(
          `${relativePath}:${d.range.start.line + 1}: [${severity}] ${d.message}${d.source ? ` (${d.source})` : ""}`,
        );
      }
    }

    if (!parts.length) {
      vscode.window.showInformationMessage("No diagnostics found");
      return;
    }

    const message = `Workspace diagnostics:\n${parts.join("\n")}\n\nFix these issues.`;
    const origin = this.activeSurface()?.id ?? "";
    let owner: string | undefined;
    try {
      await this.ensureSession();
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
      owner = session.sessionId;
      if (this.refusePromptInFlight(session)) return;
      if (this.refuseUncountedRun(session, message, origin)) return;
      await this.promptTracked(session, message);
    } catch (e) {
      const faultTarget: PostTarget = owner
        ? { to: "session", sessionId: owner }
        : { to: "surface", surfaceId: origin };
      this.postEvent(faultTarget, {
        kind: "fault",
        error: `Prompt failed: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  // --------------------------------------------------------------------------
  // WebviewViewProvider
  // --------------------------------------------------------------------------

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    console.log("[tree-debug] resolveWebviewView called");
    this.sidebarView = webviewView;
    // Track the view object's lifetime independently of the active host: the sidebar
    // may be showing a placeholder (chat is in the editor), whose dispose must only
    // clear local sidebar state, not tear the session down (D5).
    webviewView.onDidDispose(() => {
      if (this.sidebarView === webviewView) {
        this.sidebarView = undefined;
      }
    });
    // U4 (§1.3): sidebar and editor coexist, so the sidebar is always a full chat
    // surface — never a placeholder for "chat moved to the editor" (that model, and
    // renderSidebarPlaceholder with it, is gone).
    this.attachSurface({ kind: "sidebar", host: createSidebarHost(webviewView) });
  }

  /**
   * Move the active session's chat into an editor-area `WebviewPanel` (ISSUE-014, D-A).
   * Thin wrapper over {@link openSessionInEditor} kept for the existing command /
   * editor-title-button call sites (`extension.ts:76`), which carry no session argument.
   */
  moveChatToEditor(): void {
    this.openSessionInEditor();
  }

  /**
   * Create a brand-new empty session and show it directly in the editor area.
   * Composition of the two existing entry points, with no new state and no new
   * protocol kind: `newSession` registers the tab and activates it (registry
   * `registerNewTab` -> `setActiveTab`), so the awaited `openSessionInEditor()`
   * opens the session that call just made active — the sidebar follows it too.
   * The await is the whole ordering contract: without it the editor surface
   * would bind to the previously active session.
   */
  async newSessionInEditor(): Promise<void> {
    if ((await this.newSession()).cancelled) return;
    this.openSessionInEditor();
  }

  /**
   * Open `sessionId` (default: the active session) as an editor-area `WebviewPanel`
   * (ISSUE-014, D-A). If that session already has a live editor surface, only reveals it
   * (I3: at most one editor surface per session). The session/tab/checkpoint state is
   * host-independent, so nothing is migrated — only a WebView surface is added, and the
   * editor webview establishes its own view state via the existing `init` path.
   */
  private openSessionInEditor(sessionId?: string): void {
    const targetSessionId = sessionId ?? this.sessionTabRegistry.activeSessionId;
    if (!targetSessionId) return;
    const existingId = this.editorSurfaceBySession.get(targetSessionId);
    const existing = existingId ? this.surfaces.get(existingId) : undefined;
    if (existing) {
      existing.host.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      ChatPanelProvider.editorViewType,
      "Pi Chat",
      this.pickEditorColumn(),
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [this.extensionUri],
      },
    );
    console.log("[chat-host] open session in editor");
    // U4 (§4.3): no drain here. The sidebar (and every other editor surface) stays
    // live under the coexistence model (§1.3) — opening a new editor surface kills no
    // one's dialogs. Drain now fires only on re-init (U5) or on "no surface left"
    // (afterSurfaceRemoved, below).
    // Reverse-lookup tabId from sessionId here (adoptEditorPanel does not — see its
    // doc comment): sessionTabRegistry.tabs is the SessionEntry.tabId-independent
    // source of truth (§0.3-2 / §1.2). "" when no open tab currently names this
    // session (e.g. a session opened without ever having been a tab).
    const tabId =
      this.sessionTabRegistry.tabs.find((t) => t.sessionId === targetSessionId)?.tabId ?? "";
    this.adoptEditorPanel(panel, targetSessionId, tabId, true);
  }

  /**
   * Post-creation setup shared by every editor-panel entry point (today only
   * {@link openSessionInEditor}; P4's serializer restore path will call this too).
   * `tabId` is threaded through but not yet consulted here — no lookup back to a
   * `TabInfo` happens inside this method, because `sessionId → TabInfo` is not
   * provably injective (`retargetTabs`, `session-tab-registry.ts:294-303`, loops over
   * every tab referencing a given `oldSessionId`). Callers that only hold a
   * `sessionId` (like `openSessionInEditor`) own that reverse lookup themselves.
   */
  private adoptEditorPanel(
    panel: vscode.WebviewPanel,
    sessionId: string,
    tabId: string,
    panelActive: boolean,
  ): ChatSurface {
    // Set on both entry points (open and deserialize): whether VS Code restores `iconPath`
    // on a revived panel is not relied on.
    panel.iconPath = piLogoIconPath(this.extensionUri);
    const surface = this.attachSurface({
      kind: "editor",
      host: createEditorHost(panel),
      panel,
      sessionId,
      panelActive,
      tabId,
    });
    this.syncSurfaceTitle(surface);
    // Gate the editor title-bar buttons + overlay keybindings on our OWN context key
    // (§4.1), recomputed from the live surface set now that this surface is attached.
    // The built-in `activeWebviewPanelId` proved unreliable here (e.g. VSCodium never
    // set it to our viewType, so the title button never rendered), so we don't depend
    // on it. The recompute must run after attachSurface: `syncChatEditorActive` reads
    // `this.surfaces`, and running it before the record exists would recompute over a
    // set that doesn't yet contain this surface.
    this.syncChatEditorActive();
    // U-C, §4.2: a new face carries no overlay state of its own, but its arrival can
    // still change which face is "the focused editor face" that syncOverlayActive reads.
    this.syncOverlayActive();
    // U4 (§1.3): the sidebar stays a full chat surface — no placeholder to render.
    return surface;
  }

  /**
   * Extract `tabId` from a webview panel's serialized state (A3, §1.2). State is
   * `{ v: 1, tabId }` only — never `sessionId`/`sessionPath`/`name`, so this is
   * the only field {@link deserializeWebviewPanel} reads. Anything else
   * (`undefined`, wrong shape, empty tabId) means the webview never reached
   * `seedSurfaceState` — an unseeded/ephemeral tab, not an error.
   */
  private readSerializedTabId(state: unknown): string | undefined {
    if (typeof state !== "object" || state === null) return undefined;
    const tabId = (state as Record<string, unknown>).tabId;
    return typeof tabId === "string" && tabId.length > 0 ? tabId : undefined;
  }

  /**
   * Restore an editor-area chat panel VS Code revived from a previous session
   * (P4 §1.3 / §8.3 U-P5). VS Code calls this once per panel, the first time it
   * becomes visible again — never at startup for backgrounded panels in the same
   * group (§3.2). Authority stays split as designed (A1/A2/A3): this method
   * re-derives sessionId from `tabId` via the live `pi.openTabs.v1` registry
   * (`sessionTabRegistry.tabs`) rather than trusting anything else the state
   * might carry.
   *
   * Steps mirror design §8.3 U-P5 exactly:
   * (0) log the two values that are UNKNOWN at revive time until an actual run
   *     answers them (§3.3, §9.2) — done first so a panel disposed by any later
   *     step still leaves a trace.
   * (1) narrow tabId; missing/invalid means an unseeded or ephemeral tab —
   *     dispose quietly, no notification (matches "空タブは ephemeral", §2).
   * (2) drive the same bootstrap the sidebar uses; `ensureSessionPromise`
   *     (`ensureSession`) makes this a no-op if that already ran.
   * (3) resolve tabId → TabInfo against the post-`restoreTabsOrInit` tab list.
   *     Absent means the tab was closed elsewhere, or was itself an empty tab
   *     already dropped by `pickRestoreTarget`'s fileBacked filter — dispose
   *     quietly, same "空タブ / 閉じたタブ" case as (1).
   * (4) hydrate without moving the active session (U-P3's `hydrateTab`).
   *     `undefined` here — now that the tab is known to exist and be
   *     file-backed — means the session file went missing since last close
   *     (§10 step 9), a genuine restore failure, so this one DOES notify.
   *     `hydrateTab` can also reject (a synchronous throw inside `adoptEntry`'s
   *     `activateEntry` host callbacks, per U-P3's 04-execute.md) — treated the
   *     same as `undefined`.
   * (5) I3: at most one editor surface per session. Mirrors `openSessionInEditor`'s
   *     existing-surface check — not a failure, just consolidation.
   * (6) same post-creation setup as a user-opened editor face (U-P1's
   *     `adoptEditorPanel`), minus `pickEditorColumn` (VS Code owns the column
   *     for a revived panel, §1.3 point 3) and minus a verbatim `panelActive`
   *     stamp (always `false`, §3.3 — self-heals via `onDidChangeViewState`).
   */
  async deserializeWebviewPanel(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
    console.log(
      `[chat-host] deserializeWebviewPanel: retainContextWhenHidden=${panel.options.retainContextWhenHidden} panel.active=${panel.active}`,
    );

    const tabId = this.readSerializedTabId(state);
    if (!tabId) {
      panel.dispose();
      return;
    }

    await this.ensureSession();

    const tab = this.sessionTabRegistry.tabs.find((t) => t.tabId === tabId);
    if (!tab) {
      panel.dispose();
      return;
    }

    let sessionId: string | undefined;
    try {
      sessionId = await this.sessionTabRegistry.hydrateTab(tabId);
    } catch {
      sessionId = undefined;
    }
    if (!sessionId) {
      panel.dispose();
      vscode.window.showWarningMessage(
        "Pi: couldn't restore a saved chat tab (its session file may be missing).",
      );
      return;
    }

    const existingId = this.editorSurfaceBySession.get(sessionId);
    const existing = existingId ? this.surfaces.get(existingId) : undefined;
    if (existing) {
      existing.host.reveal();
      panel.dispose();
      return;
    }

    this.adoptEditorPanel(panel, sessionId, tabId, false);
  }

  /**
   * Choose the `ViewColumn` for a newly created editor surface (§3.2). The first editor
   * surface reuses `ViewColumn.Active` bit-for-bit (today's single-panel behavior);
   * subsequent ones ask for "our own live editor surfaces' max column + 1", clamped so a
   * request never exceeds the observed ceiling (VS Code clamps `ViewColumn` requests to
   * "current group count + 1" on its own, but the clamp here keeps the intent explicit
   * and avoids depending on that undocumented behavior for arbitrarily large N).
   */
  private pickEditorColumn(): vscode.ViewColumn {
    const cols: number[] = [];
    for (const s of this.surfaces.values()) {
      const panel = this.editorPanelOf(s);
      if (panel && typeof panel.viewColumn === "number") {
        cols.push(panel.viewColumn);
      }
    }
    if (cols.length === 0) return vscode.ViewColumn.Active;
    let max = cols[0]!;
    for (const c of cols) if (c > max) max = c;
    return Math.min(max + 1, MAX_CHAT_EDITOR_COLUMNS) as vscode.ViewColumn;
  }

  /**
   * Drive the `pi-studio.chatEditorActive` context key (gates editor title buttons /
   * overlay keybindings) from the live surface set, not from the last viewState event
   * (§4.1). A last-event driver stacks one subscription per editor surface once editor
   * is N, and can land on a stale value depending on event order across surfaces; this
   * recomputes from `panelActive` (I5: read-only outside this function) over every
   * surface each time, so the result depends only on current state.
   */
  private syncChatEditorActive(): void {
    void vscode.commands.executeCommand(
      "setContext",
      "pi-studio.chatEditorActive",
      this.isChatEditorActive(),
    );
  }

  /**
   * Whether a chat editor tab is the active editor: the value `pi-studio.chatEditorActive` is set
   * to. It stays true while the focus is in the sidebar, as long as that tab was the editor last
   * active.
   */
  isChatEditorActive(): boolean {
    for (const s of this.surfaces.values()) {
      if (s.kind === "editor" && s.panelActive) return true;
    }
    return false;
  }

  /**
   * Drive the `pi-studio.overlayActive` context key from "does the currently focused
   * face have its own overlay open" (U-C, §4.2 item 2) — not from whichever face's
   * `overlay_focus` event landed last, which was the pre-U-C bug: `cmd.origin` was in
   * scope but never read, so a background face's overlay state won the (window-global)
   * key over the focused face's real state. Same form as {@link syncChatEditorActive}
   * (§4.2: "同型の syncOverlayActive() を書く"): recomputes from `panelActive` over the
   * live surface set on every call, not from the last event. Deliberately does not call
   * `activeSurface()` (§4.2 rev 3 — stays independent of U-S1's resolution order); a
   * face only counts here when it is BOTH the focused editor face (`panelActive`) AND
   * its own overlay is open, so a background face's open overlay never sets this key.
   */
  private syncOverlayActive(): void {
    let active = false;
    for (const s of this.surfaces.values()) {
      if (s.kind === "editor" && s.panelActive && this.overlayActiveBySurface.get(s.id)) {
        active = true;
        break;
      }
    }
    void vscode.commands.executeCommand("setContext", "pi-studio.overlayActive", active);
  }

  /**
   * Close `sessionId`'s editor surface, if it has one (§3.4). Non-destructive: the
   * session and every other surface live on (Ruling #1 v2). Marks the surface as
   * `swapping` so its own `onDidDispose` skips teardown — this function already does
   * the record removal and post-removal bookkeeping via {@link afterSurfaceRemoved}.
   */
  /** The editor panel of a face this provider attached; its record is a ChatSurface. */
  private editorPanelOf(surface: CoreSurface | undefined): vscode.WebviewPanel | undefined {
    return surface?.kind === "editor"
      ? (surface as Extract<ChatSurface, { kind: "editor" }>).panel
      : undefined;
  }

  protected override applyHostSettings(settingsManager: SettingsManager): void {
    this.applyVscodeSettings(settingsManager);
  }

  protected override globalStoragePath(): string | undefined {
    return this.extensionContext.globalStorageUri?.fsPath;
  }

  protected override resumeSessionFile(sessionPath: string): Promise<void> {
    return this.sessionDashboardController.resume(sessionPath);
  }

  protected override onSessionRenamed(sessionPath: string, newName: string): void {
    this.sessionDashboardController.notifySessionRenamed(sessionPath, newName);
  }

  protected override onSessionStatusChanged(
    sessionId: string,
    status: SessionStatus | undefined,
  ): void {
    this.sessionDashboardController.notifySessionStatus(sessionId, status);
  }

  protected override hostWorkspaceState(): vscode.Memento {
    return this.extensionContext.workspaceState;
  }

  /**
   * Where a checkpoint diff editor opens, read once when a diff is asked for (not again while it
   * opens: the first diff editor changes which editor is active). The Session Dashboard keeps what
   * it did: the active group, and the focus on the diff.
   */
  private checkpointDiffPlacement(): DiffPlacement {
    if (this.sessionDashboardController.isPanelActive()) return "unchanged";
    return this.isChatEditorActive() ? "beside-chat" : "active";
  }

  protected override checkpointDiffViewer(): CheckpointDiffViewer {
    return {
      list: listCheckpointDiff,
      // The entries are the ones `list` made; the viewer type names only their path.
      openSingle: (entry, title) =>
        openSingleFileDiff(entry as CheckpointDiffEntry, title, this.checkpointDiffPlacement()),
      openMulti: (entries, title) =>
        openMultiFileDiff(entries as CheckpointDiffEntry[], title, this.checkpointDiffPlacement()),
      readText: readCheckpointTextDiff,
      filteredPaths: pathsWithFilterAttribute,
    };
  }

  /**
   * The browser page the running command came from, for the provider-login entries; undefined for
   * a face of VS Code and the palette. Read from `fromBrowser`, not `browserOriginFace()`: a page
   * that has moved to another session, or gone, still started the login, which must not fall back
   * to the PC's browser or a QuickPick.
   */
  private pageLoginOrigin(): PageOrigin | undefined {
    const origin = currentOrigin();
    return origin?.fromBrowser && origin.sessionId !== undefined
      ? { surfaceId: origin.surfaceId, sessionId: origin.sessionId }
      : undefined;
  }

  protected override openAuthPanel(): Promise<void> {
    return this.authModelController.pushAuthStatus({ open: true, page: this.pageLoginOrigin() });
  }

  protected override loginByReference(reference: string): Promise<void> {
    return this.authModelController.loginByReference(reference, this.pageLoginOrigin());
  }

  /** `/remove` closes the session's tab, as the tab "×" does, and reports in VS Code. */
  protected override removeLeave(): LeaveSession {
    return (ctx, afterLeave) => this.leaveByClosingTab(ctx, afterLeave, notifyInVsCode);
  }

  protected override closeEditorSurface(sessionId: string): void {
    const id = this.editorSurfaceBySession.get(sessionId);
    if (!id) return;
    const surface = this.surfaces.get(id);
    const panel = this.editorPanelOf(surface);
    this.swapping.add(id);
    try {
      this.detachSurface(id);
      this.syncChatEditorActive();
      this.syncOverlayActive();
      this.afterSurfaceRemoved("editor");
      panel?.dispose();
    } finally {
      this.swapping.delete(id);
    }
  }

  /**
   * Reveal "the surface the user is looking at" (§2.4), falling back to opening the
   * sidebar view when no surface is attached yet — some call sites rely on "focus"
   * creating the view (F2). Callers outside the provider reach this via the
   * `pi-studio.open` command.
   */
  override focusChat(): void {
    const surface = this.activeSurface();
    if (surface) {
      surface.host.reveal();
      return;
    }
    void vscode.commands.executeCommand("pi-studio.chatPanel.focus");
  }

  /**
   * Entry point for the "open chat" command (its keybinding and the status bar
   * item). Always brings the sidebar view forward.
   *
   * Deliberately NOT {@link focusChat}: that one follows whichever face
   * `activeSurface()` picks, which is right for the callers that just inserted
   * text into a face and want it brought forward, but wrong here. "Open chat"
   * with an editor face already focused would only re-reveal a panel that is
   * already visible, which reads as the command doing nothing — observed on a
   * restored window, where every editor face is focused and the sidebar could
   * not be opened at all.
   */
  openChat(): void {
    void vscode.commands.executeCommand("pi-studio.chatPanel.focus");
  }

  /**
   * Surfaces whose `init` command has run to completion (`handleInit` resolved or threw). Not
   * `ChatSurface.initSeen`: that is set early in `handleInit`, before the session exists and
   * before the project list is sent. Kept here, not in `ChatCore`, because only the board's
   * start-a-session path waits on it.
   */
  private readonly initSettledSurfaces = new Set<SurfaceId>();
  private readonly initSettledWaiters = new Set<() => void>();
  /** The text of the pending {@link startSessionWithInput} wait; the latest choice replaces it. */
  private pendingInputBuilder: (() => string) | undefined;

  protected override async handleCommand(cmd: AddressedHostBoundMsg): Promise<void> {
    if (cmd.kind !== "init") return super.handleCommand(cmd);
    try {
      await super.handleCommand(cmd);
    } finally {
      if (this.surfaces.has(cmd.origin)) this.initSettledSurfaces.add(cmd.origin);
      for (const check of this.initSettledWaiters) check();
    }
  }

  protected override detachSurface(id: SurfaceId): void {
    super.detachSurface(id);
    this.initSettledSurfaces.delete(id);
  }

  /** The sidebar's id once it exists and has finished `init`, else undefined. */
  private readySidebarId(): SurfaceId | undefined {
    const id = this.sidebarSurfaceId;
    return id !== undefined && this.initSettledSurfaces.has(id) ? id : undefined;
  }

  /** Resolves true when the sidebar is ready, false after `timeoutMs`; releases its timer and waiter. */
  private whenSidebarReady(timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (ready: boolean): void => {
        clearTimeout(timer);
        this.initSettledWaiters.delete(check);
        resolve(ready);
      };
      const check = (): void => {
        if (this.readySidebarId() !== undefined) settle(true);
      };
      timer = setTimeout(() => settle(false), timeoutMs);
      this.initSettledWaiters.add(check);
      check();
    });
  }

  /**
   * Open a new session and put `buildText()` in its input, for the board's Pi actions. When the
   * sidebar has not finished `init` it is opened first and waited for: in a window where the chat
   * was never opened there are no session services yet, so `newSession` would do nothing and the
   * text would go to no face. The text always goes to the sidebar, the one face that shows the
   * new session once `newSession` has made it active.
   *
   * A choice made while an earlier one is still waiting only replaces its text.
   */
  async startSessionWithInput(buildText: () => string): Promise<void> {
    if (this.pendingInputBuilder) {
      this.pendingInputBuilder = buildText;
      return;
    }
    if (this.readySidebarId() !== undefined) {
      await this.newSessionThenInsert(() => buildText());
      return;
    }
    this.pendingInputBuilder = buildText;
    try {
      this.openChat();
      if (!(await this.whenSidebarReady(CHAT_READY_TIMEOUT_MS))) {
        void vscode.window.showWarningMessage(CHAT_NOT_READY_TEXT);
        return;
      }
      await this.newSessionThenInsert(() => this.pendingInputBuilder!());
    } finally {
      this.pendingInputBuilder = undefined;
    }
  }

  private async newSessionThenInsert(currentBuilder: () => string): Promise<void> {
    if (!this.servicesConfig) {
      void vscode.window.showWarningMessage(CHAT_NO_SESSION_TEXT);
      return;
    }
    if ((await this.newSession()).cancelled) return;
    await new Promise((resolve) => setTimeout(resolve, 400));
    const target = this.readySidebarId();
    if (target === undefined) {
      void vscode.window.showWarningMessage(CHAT_SIDEBAR_CLOSED_TEXT);
      return;
    }
    this.insertTextToInput(currentBuilder(), target);
    this.openChat();
  }

  /**
   * 面の `sessionId` を書き換える唯一の経路（I4）。セッション再生成（`retargetTabs` と対）で
   * 面がまだ古い id を指しているのを新 id へ付け替える。対象セッションに editor 面が無ければ
   * no-op。
   */
  protected override retargetSurface(oldSessionId: string, newSessionId: string): void {
    const id = this.editorSurfaceBySession.get(oldSessionId);
    if (!id) return;
    const surface = this.surfaces.get(id);
    if (!surface || surface.kind !== "editor") return;
    surface.sessionId = newSessionId;
    this.editorSurfaceBySession.delete(oldSessionId);
    this.editorSurfaceBySession.set(newSessionId, id);
  }

  /**
   * 拡張 switchSession の「呼び出し元面フォロー」ステップ（resume の F2/U-O1 と同型）。
   * - target が既に editor 面を持つ → その面を reveal し false（I3: 索引を上書きしない）。
   * - entry（呼び出し元セッション）の editor 面がある → retargetSurface で target へ
   *   付け替え true（U4/I4: editor 面 sessionId の唯一の書換経路を通る）。
   * - いずれも該当しない（sidebar 起点の switch など）→ false。
   * true のときは handleTabSwitch/registerNewTab の directed push が retarget 前に
   * 走っており、付け替えられた面が取り残されているため、呼び出し側が tail を再実行する。
   */
  protected override switchFollowOriginSurface(entry: SessionEntry, target: AgentSession): boolean {
    const targetId = target.sessionId;
    if (this.editorSurfaceBySession.has(targetId)) {
      const surfaceId = this.editorSurfaceBySession.get(targetId)!;
      const surface = this.surfaces.get(surfaceId);
      if (surface) surface.host.reveal();
      return false;
    }
    const fromId = entry.sessionId;
    if (fromId === targetId || !this.editorSurfaceBySession.has(fromId)) return false;
    this.retargetSurface(fromId, targetId);
    return true;
  }

  /**
   * Attach a WebView host (sidebar view or editor panel) as a live surface: wire the
   * webview options, inject the chat HTML, register the record in {@link surfaces}, and
   * subscribe to messages + disposal. The `panel` field is required precisely when
   * `kind === "editor"` (I1 encoded in the parameter type, not asserted at runtime).
   * When `kind === "editor"`, `sessionId` is stamped once at creation (U3, I2/I3) — the
   * only other writer is `retargetSurface` (U4, I4).
   *
   * A previously attached SAME-KIND surface's subscriptions are torn down first ({@link
   * detachSurface}) so re-attaching onto the same webview never stacks listeners —
   * otherwise a single WebView message would be handled multiple times and the dispose
   * handler could fire more than once (F1 invariant). D-A keeps sidebar at most 1, so
   * attaching a sidebar surface detaches the previous {@link sidebarSurfaceId}. Editor
   * attaches never detach anything — each `createWebviewPanel` call is a fresh webview
   * and editor is N (D-A), so there is nothing of the same kind+identity to stack onto.
   */
  private attachSurface(
    spec:
      | { kind: "sidebar"; host: ChatHost }
      | {
          kind: "editor";
          host: ChatHost;
          panel: vscode.WebviewPanel;
          sessionId: string;
          panelActive: boolean;
          tabId: string;
        },
  ): ChatSurface {
    if (spec.kind === "sidebar" && this.sidebarSurfaceId) {
      this.detachSurface(this.sidebarSurfaceId);
    }

    const { host } = spec;
    const id = nodeCrypto.randomUUID() as SurfaceId;

    this.prepareSurface(host, id, spec.kind, spec.kind === "editor" ? spec.tabId : "");

    const subscriptions: vscode.Disposable[] = [];
    const surface: ChatSurface =
      spec.kind === "editor"
        ? {
            id,
            host,
            subscriptions,
            initSeen: false,
            kind: "editor",
            panel: spec.panel,
            sessionId: spec.sessionId,
            panelActive: spec.panelActive,
          }
        : { id, host, subscriptions, initSeen: false, kind: "sidebar" };
    this.surfaces.set(id, surface);
    if (surface.kind === "sidebar") this.sidebarSurfaceId = id;
    if (surface.kind === "editor") this.editorSurfaceBySession.set(surface.sessionId, id);

    if (surface.kind === "editor") {
      const editorSurface = surface;
      subscriptions.push(
        editorSurface.panel.onDidChangeViewState((e) => {
          editorSurface.panelActive = e.webviewPanel.active;
          this.syncChatEditorActive();
          this.syncOverlayActive();
        }),
      );
    }

    subscriptions.push(
      this.subscribeInbound(host, (raw) => {
        const msg = this.inboundMessage(raw, id);
        if (!msg) return;
        // handleCommand is async; without a catch a throwing command becomes an
        // unhandled rejection and fails silently. Surface it to the user (B1 #4).
        void this.handleCommand(msg).catch((e) => {
          const error = e instanceof Error ? e.message : String(e);
          console.error("[handleCommand] unhandled error", e);
          this.postEvent(
            { to: "surface", surfaceId: id },
            { kind: "fault", error: `Command failed: ${error}` },
          );
        });
      }),
      host.onDidDispose(() => {
        // Self-driven dispose (closeEditorSurface): that call already removed the
        // record and ran afterSurfaceRemoved, so this handler's only job is to not
        // double-run either (§3.4).
        if (this.swapping.has(id)) {
          this.swapping.delete(id);
          return;
        }
        // User × / window close. Remove the record first so the per-session
        // dispatcher's `deliver` short-circuits (10-review M1), THEN decide teardown —
        // isLastSurfaceGone() reads `surfaces.size` after removal.
        this.detachSurface(id);

        if (surface.kind === "editor") {
          // editor × = non-destructive hide (Ruling #1 v2, §6.2): closing the editor tab
          // does NOT tear the session down and does NOT abort in-flight runs. Under the
          // coexistence model (§1.3) the sidebar (and any other editor surface) is
          // already showing sessions live — there is no re-home to do.
          this.syncChatEditorActive();
        }
        this.syncOverlayActive();
        if (this.lastActiveSurfaceId === id) this.lastActiveSurfaceId = undefined;
        // §3.4 / H3 / H4: one predicate drives both drain and disposeAll, independent
        // of which kind of surface (sidebar or editor) happened to close last.
        this.afterSurfaceRemoved(surface.kind);
      }),
    );

    return surface;
  }

  // --------------------------------------------------------------------------
  // Browser faces ("Open in Browser")
  // --------------------------------------------------------------------------

  /**
   * Whether the VS Code faces offer Browser Access (Power access) now. The extension entry sets it
   * from BrowserChat (the Power access setting and the remote check); the default is never, so a
   * provider nobody wired offers nothing.
   */
  browserChatAvailability: () => boolean = () => false;

  protected override browserChatAvailable(): boolean {
    return this.browserChatAvailability();
  }

  /**
   * Whether the VS Code faces offer the button that copies the list URL now. The extension entry
   * sets it from BrowserChat (both settings on, a local window); the default is never.
   */
  browserListUrlAvailability: () => boolean = () => false;

  protected override browserListUrlAvailable(): boolean {
    return this.browserListUrlAvailability();
  }

  /**
   * The Caddy setup of Open in Browser, read when a session discovers its skills. The extension entry
   * sets it from BrowserChat; the default is none, so a provider nobody wired offers no Caddy skill.
   */
  caddySetup: () => CaddySetup | undefined = () => undefined;

  /**
   * Shows Caddy's root certificate in the file manager, for the tool the Caddy skill offers. The
   * extension entry sets it from BrowserChat; the default shows nothing.
   */
  caddyRootCertificate: () => Promise<RootCertificateResult> = async () => ({
    kind: "refused",
    level: "error",
    message: "Caddy's root certificate cannot be shown here.",
  });

  protected override hostExtensionFactories(): ExtensionFactory[] {
    const storage = this.globalStoragePath();
    if (!storage) return [];
    return [
      createCaddySkillExtension({
        setup: () => this.caddySetup(),
        revealRootCertificate: () => this.caddyRootCertificate(),
        rootDir: nodeJoin(storage, "pi-studio-caddy", "skills"),
        agentDir: getAgentDir(),
      }),
    ];
  }

  protected override browserCloseTabAvailable(): boolean {
    return true;
  }

  protected override closeSessionAvailable(): boolean {
    return true;
  }

  protected override openSessionInEditorTab(sessionId: string): void {
    this.openSessionInEditor(sessionId);
  }

  /**
   * Send every face its `ui_config` again: whether it offers "Open in Browser" changed, or a VS Code
   * setting it carries (`pi.hideThinkingBlock`) was saved from the settings panel.
   */
  refreshUiConfig(): void {
    if (this.surfaces.size === 0) return;
    this.pushUiConfig({ to: "allSurfaces" });
  }

  /**
   * Send every face its command list again, because a setting it is built from
   * (`pi.enableSkillCommands`) was saved from the settings panel. The list is the one of the session
   * the face shows, which differs between faces, so each is sent its own (as `showCommandQuickPick`
   * does) and not one session's list to all.
   */
  refreshCommandLists(): void {
    for (const surface of this.surfaces.values()) {
      this.pushCommandList(
        { to: "surface", surfaceId: surface.id },
        this.displayedSessionId(surface),
      );
    }
  }

  /**
   * The VS Code tab to open in a browser: the one that shows `sessionId`, or the session the user
   * is working in (the active face's). Undefined when there is no such session, it has no tab, or
   * it is not loaded: a tab restored this window but never opened cannot be shown yet.
   */
  browserTabFor(sessionId?: string): { tabId: string; sessionId: string } | undefined {
    const id = sessionId ?? this.resolveCommandSession()?.sessionId;
    if (!id || !this.sessionTabRegistry.sessionRegistry.has(id)) return undefined;
    const tab = this.sessionTabRegistry.tabs.find((t) => t.sessionId === id);
    return tab ? { tabId: tab.tabId, sessionId: id } : undefined;
  }

  /**
   * A new tab for the browser's start URL, opened with no VS Code face needed. The window's first
   * session, when this call is what started it and it is empty, is that tab; otherwise a new
   * session is opened as `/new` opens one: the session it leaves gets `session_before_switch`, and
   * the new tab becomes the active one. Undefined when no tab was opened (the new session was
   * cancelled).
   */
  async openBrowserStartTab(): Promise<string | undefined> {
    await this.ensureStartSession();
    if (!this.session) return undefined;
    const reused = this.takeStartCreatedSession();
    if (reused !== undefined) return this.browserTabFor(reused)?.tabId;
    if ((await this.newSession()).cancelled) return undefined;
    return this.browserTabFor(this.sessionTabRegistry.activeSessionId)?.tabId;
  }

  /**
   * The window's first session, made by a start-URL route (the list or New chat) when it found
   * none: the next New chat takes it instead of opening a second, empty tab. Cleared once taken.
   */
  private startCreatedSessionId: string | undefined;

  /**
   * `ensureSession()` for a start-URL route: remember the first session when this call made it,
   * and wait for its tab, which the registry adds once the session's path is resolved.
   */
  private async ensureStartSession(): Promise<void> {
    const before = this.session?.sessionId;
    await this.ensureSession();
    const after = this.session?.sessionId;
    if (before === undefined && after !== undefined) this.startCreatedSessionId = after;
    await this.sessionTabRegistry.whenTabsAdded();
  }

  /**
   * The session a start-URL route made, when New chat may take it: still open, with no message,
   * and shown by no browser page (a face of VS Code showing it, such as the sidebar at start,
   * does not count). Forgotten whatever the answer, so a second New chat opens a new tab.
   */
  private takeStartCreatedSession(): string | undefined {
    const id = this.startCreatedSessionId;
    this.startCreatedSessionId = undefined;
    if (id === undefined) return undefined;
    const session = this.sessionTabRegistry.sessionRegistry.get(id)?.session;
    if (!session || session.messages.length > 0) return undefined;
    if ((this.browserSurfacesBySession.get(id)?.size ?? 0) > 0) return undefined;
    return id;
  }

  /** The start list's sessions: a file is read again only when it changed (`SessionListCache`). */
  private readonly startSessionCache = new SessionListCache();

  /** The workspace's sessions, as `/resume` and the dashboard's workspace scope list them. */
  private listStartSessions(): Promise<SessionInfo[]> {
    return this.startSessionCache.list(
      resolveWorkspaceCwd(this.sessionCwd),
      this.getConfiguredSessionDir(),
    );
  }

  /**
   * The start URL's list: VS Code's chat tabs, in the order of its tab strip, then page `page` of
   * the workspace's other sessions, newest first (every one with `all`). A title is the session's
   * name, else the start of its first message with its `pj:`/`mode:`/`role:` prefix taken off,
   * cut to 80 characters, then stripped of trailing spaces and ended with "..." (empty when nothing
   * is left; the page then says "(Untitled chat)"). A tab's
   * own name is cut to `pi.tabNameMaxLength` from the message with the prefix on, so it is used
   * only when the user named the tab or the session has no file yet. With `pi.taskflow.enabled`,
   * a row shows the project that its session's taskflow state file records. A row of an open tab
   * carries the tab's id and the session's state (`sessionStatus`), and the list carries the window's name (`vscode.workspace.name`) when it
   * has one.
   */
  async browserStartList(options: { all: boolean; page: number }): Promise<StartList> {
    await this.ensureStartSession();
    const registry = this.sessionTabRegistry;
    const sessions = await this.listStartSessions();
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const meta = (s: SessionInfo): string =>
      `${formatRelativeTime(s.modified)} · ${s.messageCount} message${s.messageCount === 1 ? "" : "s"}`;
    const cut = (body: string): string =>
      body.length > 80 ? `${body.slice(0, 80).trimEnd()}...` : body;
    const title = (s: SessionInfo): string => s.name ?? cut(splitPrefixBody(s.firstMessage).body);

    const taskflow =
      vscode.workspace.getConfiguration("pi").get<boolean>("taskflow.enabled") ?? false;
    const stateRoots = new Map<string, string | undefined>();
    const project = (s: SessionInfo | undefined): { project?: string } => {
      if (!taskflow || !s?.cwd || !SESSION_ID_PATTERN.test(s.id)) return {};
      if (!stateRoots.has(s.cwd)) stateRoots.set(s.cwd, findStateRoot(s.cwd));
      const root = stateRoots.get(s.cwd);
      const found = root === undefined ? undefined : readStateProject(root, s.id);
      return found === undefined ? {} : { project: found };
    };

    const active = registry.activeSessionId;
    const open: StartRow[] = registry.tabs.map((tab) => {
      const info = byId.get(tab.sessionId);
      const status = this.sessionStatus(tab.sessionId);
      return {
        sessionId: tab.sessionId,
        tabId: tab.tabId,
        title: tab.userNamed || !info ? tab.name : title(info),
        ...(info ? { meta: meta(info) } : {}),
        ...project(info),
        active: tab.sessionId === active,
        ...(status ? { status } : {}),
      };
    });
    const openIds = new Set(registry.tabs.map((tab) => tab.sessionId));
    const others = sessions.filter(
      (s) => !openIds.has(s.id) && registry.findOpenTabByPath(s.path) === undefined,
    );
    const pageCount = Math.max(1, Math.ceil(others.length / START_PAGE_SIZE));
    const page = options.all ? 1 : Math.min(options.page, pageCount);
    const shown = options.all
      ? others
      : others.slice((page - 1) * START_PAGE_SIZE, page * START_PAGE_SIZE);
    return {
      open,
      recent: shown.map((s) => ({
        sessionId: s.id,
        title: title(s),
        meta: meta(s),
        ...project(s),
      })),
      recentTotal: others.length,
      page,
      pageCount,
      ...(vscode.workspace.name ? { workspace: vscode.workspace.name } : {}),
    };
  }

  /**
   * Find session `sessionId` for a start-URL link and make a tab ready for a browser page with it,
   * without changing VS Code's active tab: the tab that shows it (loaded when it was restored and
   * not opened yet), or a new tab for a session of the workspace's list. "gone" when the list has
   * no such session; "failed" when it could not be loaded.
   */
  async openBrowserStartSession(sessionId: string): Promise<StartOpenResult> {
    await this.ensureStartSession();
    const registry = this.sessionTabRegistry;
    const tab = registry.tabs.find((t) => t.sessionId === sessionId);
    if (tab) {
      return (await registry.hydrateTab(tab.tabId)) === undefined
        ? { kind: "failed" }
        : { kind: "opened", tabId: tab.tabId };
    }
    const info = (await this.listStartSessions()).find((s) => s.id === sessionId);
    if (!info) return { kind: "gone" };
    const tabId = await registry.openTabInBackground(info);
    return tabId === undefined ? { kind: "failed" } : { kind: "opened", tabId };
  }

  /**
   * Attach a browser page as a face that shows the session of VS Code tab `tabId`. Returns false,
   * and attaches nothing, when that tab is not open or its session is not loaded; the caller then
   * closes the page. The page may do only what browser/policy.ts lets a page do (the policy
   * hooks below), and every message it sends is stamped with the id this connection was given,
   * whatever origin the page wrote: that id is what the hooks tell a page from a VS Code face by.
   */
  attachBrowserSurface(channel: FaceChannel, tabId: string): boolean {
    const tab = this.sessionTabRegistry.tabs.find((t) => t.tabId === tabId);
    if (!tab || !this.sessionTabRegistry.sessionRegistry.has(tab.sessionId)) return false;
    const id = nodeCrypto.randomUUID() as SurfaceId;
    const host = new BrowserFaceHost(channel, tabId);
    const subscriptions: DisposableLike[] = [];
    const surface: Extract<CoreSurface, { kind: "browser" }> = {
      id,
      host,
      subscriptions,
      initSeen: false,
      kind: "browser",
      sessionId: tab.sessionId,
    };
    this.surfaces.set(id, surface);
    this.indexBrowserSurface(surface);
    subscriptions.push(
      // The connection ended (the page closed or reloaded, or the network dropped). A face this
      // provider closed itself has already left, and its subscription with it.
      host.onDidDispose(() => {
        this.detachSurface(id);
        this.afterSurfaceRemoved("browser");
      }),
    );
    channel.onMessage((text) => {
      // A frame that arrives after the face was closed must not run: its origin names nothing now.
      if (!this.surfaces.has(id)) return;
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return;
      }
      const msg = stampInboundMessage(raw, id);
      if (!msg) return;
      void this.handleCommand(msg).catch((e) => {
        const error = e instanceof Error ? e.message : String(e);
        console.error("[handleCommand] unhandled error", e);
        this.postEvent(
          { to: "surface", surfaceId: id },
          { kind: "fault", error: `Command failed: ${error}` },
        );
      });
    });
    // The page's title is the name of the tab it shows.
    this.syncSurfaceTitle(surface);
    return true;
  }

  // ---- command policy: a page, and an origin no face has, are held to browser/policy.ts -------
  // VS Code's faces are held to nothing new.

  /** Where an answer goes, not whether a command may run: the policy hooks use originSurfaceKind. */
  private isBrowserOrigin(origin: SurfaceId): boolean {
    return this.surfaces.get(origin)?.kind === "browser";
  }

  /**
   * What the policy hooks know of the face `origin` names: a face of VS Code ("local"), a page
   * ("browser"), or none ("unknown": a face that was detached, or no origin and no active face,
   * where the fallback of handleCommand passes ""). Only "local" is let past the checks of
   * browser/policy.ts; "unknown" fails closed. PALETTE_ORIGIN names no face either, and is the
   * one origin read as "local" without being one.
   */
  private originSurfaceKind(origin: SurfaceId): "local" | "browser" | "unknown" {
    if (origin === PALETTE_ORIGIN) return "local";
    const kind = this.surfaces.get(origin)?.kind;
    if (kind === undefined) return "unknown";
    return kind === "browser" ? "browser" : "local";
  }

  protected override routeAllowed(kind: HostBoundMsg["kind"], origin: SurfaceId): boolean {
    return this.originSurfaceKind(origin) === "local" || browserRouteAllowed("extension", kind);
  }

  protected override execCommandAllowed(
    command: ClassifiedCommandLabel,
    origin: SurfaceId,
  ): boolean {
    return (
      this.originSurfaceKind(origin) === "local" ||
      browserExecCommandAllowed("extension", command, (text) =>
        this.builtInOnlyToken(text, this.originSession(origin)),
      )
    );
  }

  protected override submitAllowed(text: string, origin: SurfaceId): boolean {
    return (
      this.originSurfaceKind(origin) === "local" ||
      browserSubmitAllowed("extension", text, (line) =>
        this.builtInOnlyToken(line, this.originSession(origin)),
      )
    );
  }

  protected override userBashAllowed(origin: SurfaceId): boolean {
    return this.originSurfaceKind(origin) === "local" || browserUserBashAllowed();
  }

  protected override pickerAllowed(pickerId: string, itemId: string, origin: SurfaceId): boolean {
    const kind = this.originSurfaceKind(origin);
    if (kind === "local") return true;
    // A face that is not registered shows no session, so no picker offered it a row.
    const owner =
      kind === "browser"
        ? (this.originEntry(origin)?.sessionId ?? NO_ACTIVE_SESSION_OWNER)
        : undefined;
    return browserPickerAllowed(
      pickerId,
      itemId,
      owner === undefined ? undefined : this.dialogsByOwner.get(owner)?.pickerData.get(pickerId),
    );
  }

  /** A page is listed the commands it may run; VS Code's faces are listed all of them. */
  protected override catalogFilter(entries: CmdEntry[], face: CatalogFace): CmdEntry[] {
    return face === "browser" ? browserMenuEntries("extension", entries) : entries;
  }

  /** Serves `/browser`: set by the extension (browser-access-operations.ts); refused while unset. */
  browserOperation:
    | ((words: string | undefined, origin: SurfaceId, face: "local" | "browser") => Promise<void>)
    | undefined;

  protected override async runBrowserOperation(
    words: string | undefined,
    origin: SurfaceId,
  ): Promise<void> {
    const face = this.originSurfaceKind(origin);
    if (!this.browserOperation || face === "unknown") {
      this.refuseCommand("/browser", origin);
      return;
    }
    await this.browserOperation(words, origin, face);
  }

  /** Show `text` on face `origin` as a notice (the `/browser` status for a page). */
  noticeToFace(origin: SurfaceId, text: string): void {
    this.postEvent({ to: "surface", surfaceId: origin }, { kind: "notice", text });
  }

  protected override refuseCommand(what: string, origin: SurfaceId): void {
    if (this.surfaces.get(origin)?.kind === "browser") {
      this.postEvent(
        { to: "surface", surfaceId: origin },
        { kind: "notice", text: browserRefusalText(what) },
      );
      return;
    }
    super.refuseCommand(what, origin);
  }

  /**
   * A page that closes its tree, or presses Escape in it, cancels the branch summary it started.
   * A face of VS Code cancels through the progress notification of its summary, so it stops
   * nothing here, and a page never stops a summary another surface started.
   */
  protected override onTreeAbortSummary(origin: SurfaceId, operationId?: number): void {
    if (
      this.isBrowserOrigin(origin) &&
      this._summarizeOrigin === origin &&
      this._summarizeOwner === this.originEntry(origin)?.sessionId
    ) {
      if (operationId !== undefined) {
        // Tagged: only the S run the operation named may be stopped.
        if (this._summarizeOwner === undefined) return;
        const admitted = this.treeOps.get(this.treeOpKey(origin, this._summarizeOwner));
        if (!admitted || admitted.operationId !== operationId) return;
      }
      this._summarizeAbort?.abort();
    }
  }

  /**
   * editor 面のタブタイトルと browser 面（ページ）の題名を、その面が表示しているセッションの
   * タブ名に合わせる（§3.3）。
   * sidebar は VS Code 側の view タイトル（chrome）であってセッションのタブ名ではないので
   * 対象外 — sidebar の表示対象がセッション切替のたびに変わるからといって、その view タイトルを
   * セッション名で上書きしてよいことにはならない。
   */
  private syncSurfaceTitle(surface: CoreSurface): void {
    if (surface.kind === "sidebar") return;
    const sessionId = this.displayedSessionId(surface);
    if (!sessionId) return;
    const name = this.sessionTabRegistry.tabs.find((t) => t.sessionId === sessionId)?.name;
    if (name) surface.host.setTitle(name);
  }

  /** 生存 editor 面と browser 面すべてのタイトルを同期する（§3.3 呼び出し点 (c)）。 */
  protected override syncSurfaceTitles(): void {
    for (const s of this.surfaces.values()) this.syncSurfaceTitle(s);
  }

  /** Routes only the extension serves (editor files, panels, tree, trust, auth...). */
  protected override platformRoutes(): HostRoutes {
    return {
      pick_file: () => this.addFile(),
      tab_rename: (cmd) => {
        this.sessionTabRegistry.renameTabFromUser(cmd.sessionId, cmd.name);
        // §3.3 呼び出し点 (b): rename can retitle a live editor surface for that session.
        const surfaceId = this.editorSurfaceBySession.get(cmd.sessionId);
        const surface = surfaceId ? this.surfaces.get(surfaceId) : undefined;
        if (surface) this.syncSurfaceTitle(surface);
        // The pages that show the session are retitled the same way.
        for (const pageId of this.browserSurfacesBySession.get(cmd.sessionId) ?? []) {
          const page = this.surfaces.get(pageId);
          if (page) this.syncSurfaceTitle(page);
        }
      },
      import_session: (cmd) => this.importSession(cmd.origin),
      session_dashboard: () => this.sessionDashboardController.show(),
      export_html: (cmd) => this.exportSession(cmd.origin),
      share_session: (cmd) => this.shareSession(cmd.origin),
      show_changelog: (cmd) => this.showPiChangelog(cmd.origin),
      fork: (cmd) =>
        cmd.latest
          ? this.forkFromLatest(this.originSession(cmd.origin), cmd.origin)
          : this.forkFromSelection(this.originSession(cmd.origin), cmd.origin),
      debug: (cmd) => this.showDebugInfo(cmd.origin),
      trust_workspace: (cmd) => this.handleTrustCommand(cmd.origin),
      switch_primary_root: () => this.switchPrimaryRoot(),
      // In-webview toolbar button, shown on the sidebar surface only: open the active
      // session in the editor area (reveal if it already has an editor surface). An
      // editor surface has no button for this: its editor tab hides it, and the × in its
      // toolbar closes its session (close_session).
      open_in_editor: () => this.openSessionInEditor(),
      // In-webview toolbar button on the sidebar and editor faces: the same command as the
      // palette's, for the session this face shows.
      open_in_browser: async (cmd) => {
        await vscode.commands.executeCommand(OPEN_CHAT_IN_BROWSER_COMMAND, {
          sessionId: this.originEntry(cmd.origin)?.sessionId,
        });
      },
      // The toolbar button next to it copies the preferred Power access URL without a picker.
      copy_browser_list_url: async () => {
        await vscode.commands.executeCommand(COPY_POWER_ACCESS_URL_COMMAND, { pick: false });
      },
      browser_close_tab: async (cmd) => {
        const surface = this.surfaces.get(cmd.origin);
        if (surface?.kind !== "browser") return;
        const sessionId = this.displayedSessionId(surface);
        if (sessionId !== undefined) await this.sessionTabRegistry.handleTabClose(sessionId);
      },
      // The × in an editor face's toolbar: close the session that face shows, as the tab
      // strip's × does, once the modal confirms it. The confirm is the host's: the webview's
      // sandbox has no allow-modals, so window.confirm shows nothing there. The session is
      // taken before the modal, so it is the one the user saw; a close that lands meanwhile
      // turns the teardown into a no-op.
      close_session: async (cmd) => {
        const surface = this.surfaces.get(cmd.origin);
        if (surface?.kind !== "editor") return;
        const sessionId = this.displayedSessionId(surface);
        if (sessionId === undefined) return;
        const choice = await vscode.window.showWarningMessage(
          "Close this session? A running turn stops.",
          { modal: true },
          "Close",
        );
        if (choice !== "Close") return;
        await this.sessionTabRegistry.handleTabClose(sessionId);
      },
      tree_open: (cmd) => this.handleTreeOpen(cmd.origin),
      tree_summarize_branch: async (cmd) => {
        // In-panel tree flow: summarize the manager of the session the commanding surface shows.
        // A page cannot see VS Code's progress notification and cancels by closing its tree
        // (`tree_abort_summary`), so it gets none. A face of VS Code wraps the summary in a
        // cancellable Notification progress (parity with the dashboard flow) so the
        // long-running LLM summary is visible and abortable even if the tree overlay is
        // closed — the overlay's own status line (driven by the postEvent side effects,
        // which go to the commanding surface) stays as the near-field
        // feedback, so no extra completion toast is emitted. Cancel aborts the same
        // `_summarizeAbort` handle the summary uses (undefined until the run starts → no-op).
        // T4: a command naming a held tree's owner is refused with the failure the "..." ends on.
        if (this.refuseForeignTreeCommand(cmd, "tree_summary_failed")) return;
        let ids: { owner: string; treeInstanceId: number; operationId: number } | undefined;
        if (cmd.treeInstanceId !== undefined || cmd.operationId !== undefined) {
          const owner = cmd.sessionId;
          const instance = cmd.treeInstanceId;
          const operation = cmd.operationId;
          if (owner === undefined || instance === undefined || operation === undefined) {
            // A partial (instance, operation) tuple is malformed, never a legacy call: refuse it
            // with the fields it named, so the asking overlay can end its wait.
            this.postEvent({ to: "surface", surfaceId: cmd.origin }, {
              kind: "tree_summary_failed",
              ...(owner !== undefined ? { sessionId: owner } : {}),
              ...(instance !== undefined ? { treeInstanceId: instance } : {}),
              ...(operation !== undefined ? { operationId: operation } : {}),
            } as any);
            return;
          }
          ids = { owner, treeInstanceId: instance, operationId: operation };
        }
        const sm = this.originSession(cmd.origin)?.sessionManager;
        if (!sm) {
          // The tree is showing "..." for this summary; end it, as handleSummarizeBranch does.
          this.postEvent({ to: "surface", surfaceId: cmd.origin }, {
            kind: "tree_summary_failed",
            ...(ids !== undefined
              ? {
                  sessionId: ids.owner,
                  treeInstanceId: ids.treeInstanceId,
                  operationId: ids.operationId,
                }
              : {}),
          } as any);
          this.postEvent(
            { to: "surface", surfaceId: cmd.origin },
            { kind: "fault", error: "No active session" },
          );
          return;
        }
        if (this.isBrowserOrigin(cmd.origin)) {
          if (ids !== undefined) await this.handleSummarizeBranch(sm, cmd.leafId, cmd.origin, ids);
          else await this.handleSummarizeBranch(sm, cmd.leafId, cmd.origin);
          return;
        }
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "Summarizing branch…",
            cancellable: true,
          },
          async (_progress, token) => {
            token.onCancellationRequested(() => this._summarizeAbort?.abort());
            if (ids !== undefined)
              await this.handleSummarizeBranch(sm, cmd.leafId, cmd.origin, ids);
            else await this.handleSummarizeBranch(sm, cmd.leafId, cmd.origin);
          },
        );
      },
      tree_show_summary: (cmd) => {
        // T4: showing a held tree's summary is refused — the face shows another session now.
        if (this.refuseForeignTreeCommand(cmd)) return;
        return this.handleTreeShowSummary(cmd.origin, cmd.summaryId);
      },
      tree_label_edit: (cmd) => {
        // T4: renaming a held tree's label is refused — the face shows another session now.
        if (this.refuseForeignTreeCommand(cmd)) return;
        return this.handleTreeLabelEdit(cmd.origin, cmd.entryId, cmd.label);
      },
      fork_from: (cmd) =>
        this.handleForkFrom(cmd.entryId, this.originSession(cmd.origin), cmd.origin),
      tree_detail: (cmd) => this.showSessionsDocument(cmd.maxChars ?? 60, cmd.filter, cmd.origin),
      file_query: (cmd) => this.sendFileList(cmd.query, cmd.origin),
      compose_draft: (cmd) => this.composer.receiveDraft(cmd.requestId, cmd.text),
      overlay_focus: (cmd) => {
        // U-C, §4.2: record THIS face's own overlay state, then recompute the
        // (window-global) context key from the live surface set — not from cmd.active
        // straight, which was the pre-U-C bug (the route ignored cmd.origin entirely).
        this.overlayActiveBySurface.set(cmd.origin, cmd.active);
        this.syncOverlayActive();
      },
      open_file: (cmd) => this.openFileFromChat(cmd.path, cmd.line, cmd.col, cmd.origin),
      tools_open: (cmd) => this.toolsYamlController.openPanel(cmd.origin),
      // Applying reloads: a page works on the session it shows, a face of VS Code on the active
      // one, as /reload does (reloadTargetOf).
      enable_user_defined_tools: (cmd) =>
        this.toolsYamlController.enableFeatureAndReload(this.browserFaceOf(cmd.origin)),
      apply_tool_changes: (cmd) =>
        this.toolsYamlController.applyChangesAndReload(cmd.changes, this.browserFaceOf(cmd.origin)),
      providers_open: (cmd) => this.modelsJsonController.openPanel(cmd.focus),
      apply_provider_changes: (cmd) => this.modelsJsonController.applyChanges(cmd.changes),
      providers_open_config: () => void this.modelsJsonController.openConfigFile(),
      models_dev_open: () => this.modelsJsonController.openModelsDev(),
      models_dev_select: (cmd) => this.modelsJsonController.selectModelsDevUpstream(cmd.upstreamId),
      models_dev_models_open: (cmd) =>
        this.modelsJsonController.openModelsDevModels(cmd.upstreamId),
      models_dev_models_select: (cmd) =>
        this.modelsJsonController.selectModelsDevModels(cmd.upstreamId, cmd.modelIds),
      models_dev_confirm: (cmd) =>
        this.modelsJsonController.confirmModelsDev(cmd.token, cmd.accept),
      models_dev_release: () => this.modelsJsonController.releaseModelsDev(),
      settings_open: (cmd) => this.settingsPanelMessages.open(cmd.origin),
      settings_write: async (cmd) => {
        await this.settingsPanelMessages.write(cmd.origin, cmd.key, cmd.request);
        if (cmd.key === "cacheWarming") this.pushStateToLiveSessions();
      },
      settings_open_vscode: (cmd) => {
        this.settingsPanelMessages.openVscodeSetting(cmd.origin, cmd.key);
      },
      decision_server_check: (cmd) =>
        this.settingsPanelMessages.checkDecisionServer(cmd.origin, cmd.name),
      decision_server_move: (cmd) =>
        this.settingsPanelMessages.moveDecisionServer(cmd.origin, cmd.name),
      model_thinking_set: (cmd) =>
        this.settingsPanelMessages.writeModelThinking(
          cmd.origin,
          "set",
          cmd.provider,
          cmd.modelId,
          cmd.level,
        ),
      model_thinking_clear: (cmd) =>
        this.settingsPanelMessages.writeModelThinking(
          cmd.origin,
          "clear",
          cmd.provider,
          cmd.modelId,
        ),
      auth_status: () =>
        void this.authModelController.pushAuthStatus({
          open: true,
          page: this.pageLoginOrigin(),
        }),
      // A page's fields arrive over the network with only `kind` checked (stampInboundMessage), so
      // their shape is checked before the controller gets them. Whether the provider exists is the
      // runtime's to say.
      auth_login: (cmd) => {
        const page = this.pageLoginOrigin();
        const type: unknown = cmd.type;
        if (page && !(isFilledString(cmd.providerId) && (type === "api_key" || type === "oauth"))) {
          this.refuseCommand(cmd.kind, cmd.origin);
          return;
        }
        // Fire-and-forget: the login runs its own prompt loop and reports back
        // through auth_done / auth_providers.
        void this.authModelController.handleLogin(cmd.providerId, cmd.type, page);
      },
      remove_key: (cmd) => {
        const page = this.pageLoginOrigin();
        if (page && !isFilledString(cmd.provider)) {
          this.refuseCommand(cmd.kind, cmd.origin);
          return;
        }
        return this.authModelController.handleRemoveApiKey(cmd.provider, page);
      },
      oauth_stop: (cmd) => {
        const page = this.pageLoginOrigin();
        if (page && !isFilledString(cmd.provider)) {
          this.refuseCommand(cmd.kind, cmd.origin);
          return;
        }
        return this.authModelController.handleOAuthLogout(cmd.provider, page);
      },
    };
  }

  /**
   * Show the multi-root primary picker and return the chosen folder path, or null
   * if dismissed. Shared by determineSessionCwd (session bootstrap) and
   * switchPrimaryRoot (mid-session switch). Callers gate the >= 2 folders / live
   * WebView preconditions.
   */
  protected override async pickPrimaryRoot(): Promise<string | null> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const items: ListEntry[] = folders.map((f) => ({
      id: f.uri.fsPath,
      label: f.name,
      description: f.uri.fsPath,
    }));
    return this.selectViaWebView(
      "sandbox-primary-root",
      "Select primary workspace root (physical CWD for this session)",
      items,
    );
  }

  protected override async openSourceSession(
    checkpointId: string,
    origin: SurfaceId,
  ): Promise<void> {
    const sessionId = this.checkpointManager.getCheckpointSessionId(checkpointId);
    if (!sessionId || !this.servicesConfig) return;
    if (this.isSessionBusy(this.originSession(origin))) {
      vscode.window.showWarningMessage("Cannot switch session while streaming is in progress.");
      return;
    }
    const path = await this.sessionTabRegistry.getSessionPathById(sessionId);
    if (!path) {
      vscode.window.showWarningMessage("Source session not found.");
      return;
    }
    // Focus the source session's tab if it is already open (e.g. the fork parent),
    // otherwise open it as a new tab. Without this the call would only flip
    // activeSessionId, leaving the source content rendered in the CURRENT tab and the
    // source's own tab unselectable (handleTabSwitch early-returns on equal id). H8.
    const existingTab =
      this.sessionTabRegistry.tabs.find((t) => t.sessionId === sessionId) ??
      this.sessionTabRegistry.findOpenTabByPath(path);
    // The originating face follows the switch (resume pattern). Resolved right before
    // the switch call in each branch: a sidebar origin displays the active session,
    // which the switch changes.
    const resolveFollow = () => {
      const originSurface = this.surfaces.get(origin);
      return {
        from: originSurface?.kind === "editor" ? this.originEntry(origin) : undefined,
        outgoing: this.originEntry(origin)?.uiCache,
        browserFace: this.browserFaceOf(origin),
      };
    };
    let follow: ReturnType<typeof resolveFollow>;
    let target: AgentSession | undefined;
    let tailRequired = false;
    if (existingTab) {
      follow = resolveFollow();
      await this.sessionTabRegistry.handleTabSwitch(
        existingTab.sessionId,
        existingTab.sessionPath || path,
      );
      target = this.sessionTabRegistry.sessionRegistry.get(existingTab.sessionId)?.session;
    } else {
      const session = await this.sessionTabRegistry.openSessionFromPath(path);
      if (!session) return;
      follow = resolveFollow();
      this.activateLoadedSession(session, path);
      tailRequired = true;
      target = session;
    }
    if (target) {
      this.followOriginAndRepaint(
        follow.from,
        follow.outgoing,
        target,
        tailRequired,
        follow.browserFace,
      );
    }
  }

  /** One event to one face: the only place that reaches the webview API (check-addressing A). */
  protected override postToHost(surface: CoreSurface, event: ViewBoundMsg): void {
    // A browser page is reached through its connection, not a webview. This is the only place
    // that sends to one: every event for a page passes the address check in deliver first.
    if (surface.kind === "browser") {
      surface.host.post(event);
      return;
    }
    // Every other face this provider attaches carries a ChatHost (attachSurface).
    (surface.host as ChatHost).webview.postMessage(event);
  }

  /** Set up a face's view before it is used: the webview options and the chat HTML. */
  protected prepareSurface(
    host: ChatHost,
    id: SurfaceId,
    kind: "sidebar" | "editor",
    tabId: string,
  ): void {
    host.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    host.webview.html = getHtml(
      host.webview,
      this.extensionUri,
      id,
      tabId,
      kind,
      vscode.workspace.getConfiguration("pi").get<boolean>("browserChat.allowRemoteImages") ?? true,
    );
  }

  /** Listen to a face's messages from its view. */
  protected subscribeInbound(host: ChatHost, handler: (raw: unknown) => void): vscode.Disposable {
    return host.webview.onDidReceiveMessage(handler);
  }

  /**
   * One message from face `surfaceId`, before routing. Returns undefined to drop it. The VS Code
   * webview stamps its own origin, so the message is used as it is.
   */
  protected inboundMessage(raw: unknown, _surfaceId: SurfaceId): AddressedHostBoundMsg | undefined {
    return raw as AddressedHostBoundMsg;
  }

  // --------------------------------------------------------------------------
  // Tools management (tools.yaml overlay)
  // --------------------------------------------------------------------------

  /** Command-palette "Pi: Manage Tools": delegates to the tools controller. */
  async manageTools(): Promise<void> {
    await this.toolsYamlController.manageTools();
  }

  /**
   * What the package commands (`Pi: Install Package` and the others) act on: the settings of the
   * latest services build, the same instance the settings panel writes to, the session's working
   * directory and the pi agent directory. Builds the services first when there is none yet.
   * Undefined when no session can be made.
   */
  async getPackagesContext(): Promise<PackagesContext | undefined> {
    await this.ensureSession();
    const settingsManager = this.settingsManager;
    if (!settingsManager) return undefined;
    return { cwd: this.sessionCwd, agentDir: getAgentDir(), settingsManager };
  }

  /**
   * What stops a reload of the active session, the one `reloadSession()` acts on without an id:
   * the two states `reloadSessionNow` refuses on, a response first.
   */
  reloadBlockedBy(): ReloadBlock | undefined {
    const session = this.session;
    if (session?.isStreaming) return "response";
    if (session?.isCompacting) return "compaction";
    return undefined;
  }

  // --------------------------------------------------------------------------
  // File completion (@-mention)
  // --------------------------------------------------------------------------

  private fileListCache: { files: string[]; truncated: boolean } | undefined;
  private fileListCacheTime = 0;

  private async sendFileList(query: string, origin: SurfaceId): Promise<void> {
    try {
      const now = Date.now();
      // Cache file list for 5 seconds to avoid repeated glob scans
      if (!this.fileListCache || now - this.fileListCacheTime > 5000) {
        // The scan honours `files.exclude` and `search.exclude` (read unscoped: a per-folder
        // override in a multi-root workspace is not applied).
        const exclude = composeExcludePattern(
          vscode.workspace.getConfiguration("files").get<Record<string, unknown>>("exclude"),
          vscode.workspace.getConfiguration("search").get<Record<string, unknown>>("exclude"),
        );
        const uris = await vscode.workspace.findFiles("**/*", exclude, FILE_SCAN_LIMIT);
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri;
        // The list holds the files and, from their paths, their parent folders (a trailing `/`).
        // `truncated` counts the scanned files only.
        this.fileListCache = {
          files: withParentFolders(
            uris
              .map((uri) => (workspaceRoot ? vscode.workspace.asRelativePath(uri) : uri.fsPath))
              .sort(),
          ),
          truncated: uris.length >= FILE_SCAN_LIMIT,
        };
        this.fileListCacheTime = now;
      }

      // Rank against the query (inside the folder when it names one) and cap the reply so the
      // WebView is not flooded
      const { files, truncated } = this.fileListCache;
      this.postEvent(
        { to: "surface", surfaceId: origin },
        { kind: "file_results", files: rankFileMentions(files, query), truncated },
      );
    } catch {
      this.postEvent({ to: "surface", surfaceId: origin }, { kind: "file_results", files: [] });
    }
  }

  // --------------------------------------------------------------------------
  // Compose the input in an editor (Pi: Compose in Editor / Use Editor Content as Prompt)
  // --------------------------------------------------------------------------

  private readonly composer = new ComposeInEditor({
    activeSurfaceId: () => this.activeSurface()?.id,
    surfaceExists: (surfaceId) => this.surfaces.has(surfaceId),
    displayedSessionId: (surfaceId) => {
      const surface = this.surfaces.get(surfaceId);
      return surface ? this.displayedSessionId(surface) : undefined;
    },
    requestDraft: (surfaceId, requestId) =>
      this.postEvent({ to: "surface", surfaceId }, { kind: "compose_request", requestId }),
    injectReplace: (surfaceId, text) =>
      this.postEvent(
        { to: "surface", surfaceId },
        { kind: "inject_text", text, raw: true, replace: true },
      ),
    focusChat: () => this.focusChat(),
  });

  composeInEditor(): Promise<void> {
    return this.composer.compose();
  }

  useEditorContentAsPrompt(): Promise<void> {
    return this.composer.useContent();
  }

  /**
   * `/hotkeys` and `Pi: Show Hotkeys`: the keys pi-studio binds (read from the extension
   * manifest), the keys the chat panel handles itself, and the shortcuts extensions registered.
   * Shown on the face that asked, or on the active one for the palette command.
   */
  override async showHotkeys(origin?: SurfaceId): Promise<void> {
    const surfaceId = origin ?? this.activeSurface()?.id;
    if (surfaceId === undefined) {
      void vscode.window.showInformationMessage("Open the Pi chat first, then show its hotkeys.");
      return;
    }
    const contributes = this.extensionContext.extension?.packageJSON?.contributes ?? {};
    const body = buildHotkeysText({
      keybindings: contributes.keybindings ?? [],
      commands: contributes.commands ?? [],
      shortcuts: listExtensionShortcuts(this.extensionRunnerOfActiveSurface()),
    });
    this.postEvent(
      { to: "surface", surfaceId },
      { kind: "info", title: "Keyboard shortcuts", body, copyText: body },
    );
  }

  /**
   * `Pi: Extension Shortcuts`. A VS Code key binding is declared in package.json, so the keys an
   * extension registers at run time cannot be bound. The registered shortcuts are listed and the
   * chosen one's handler runs; the user can give this command a key of their own.
   */
  async showExtensionShortcuts(): Promise<void> {
    const runner = this.extensionRunnerOfActiveSurface();
    const shortcuts = listExtensionShortcuts(runner);
    if (!runner || shortcuts.length === 0) {
      void vscode.window.showInformationMessage(
        "No extension has registered a keyboard shortcut in this session.",
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      shortcuts.map((shortcut) => ({
        label: shortcut.label,
        description: shortcut.description ?? "",
        detail: shortcut.extensionPath,
        shortcut,
      })),
      {
        title: "Extension shortcuts",
        placeHolder:
          "Run an extension shortcut. These keys are not bound in pi-studio; give this command a key in Keyboard Shortcuts.",
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (!picked) return;
    try {
      await picked.shortcut.run(runner.createContext());
    } catch (e) {
      void vscode.window.showErrorMessage(
        `Shortcut handler error: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  // --------------------------------------------------------------------------
  // File links (chat panel search/linkify and Markdown link `open_file` — specs/chat-search-filelink-design.md §4.4)
  // --------------------------------------------------------------------------

  /**
   * Locate a chat-detected path under the primary root, then the workspace folders (in that
   * order) and open it, jumping to line/col (1-based from detectPaths) if given.
   * Resolution doubles as the input guard (B4/B5): only a path that both stays within a root
   * and exists is opened. A path found as it stands opens as before. A bare name that one file
   * has opens too, and the status bar says where it was found; one that several files have is
   * a quick pick. Anything else is a notice in VS Code, never a silent no-op (see `locateFile`).
   *
   * A page cannot open an editor: it gets the file's text instead (previewFileForBrowser).
   */
  private async openFileFromChat(
    candidatePath: string,
    line?: number,
    col?: number,
    origin?: SurfaceId,
  ): Promise<void> {
    if (origin !== undefined && this.isBrowserOrigin(origin)) {
      await this.previewFileForBrowser(origin, candidatePath, line);
      return;
    }
    const primaryRoot = resolveWorkspaceCwd(this.sessionCwd);
    // A session bound to a worktree looks a link up under B first, then under the window's roots.
    const uniqueRoots = linkRoots(
      this.boundWorktreeRoot(this.resolveCommandSession(origin)?.sessionId ?? ""),
      primaryRoot,
      (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    );

    const located = await locateFile(candidatePath, uniqueRoots, {
      search: this.searchFilesByName(),
    });

    switch (located.kind) {
      case "found":
        await this.showLocatedFile(located.path, line, col);
        if (located.byName) {
          platform().ui.setStatusMessage(`Opened ${located.relative} (matched by name)`, 5000);
        }
        return;
      case "ambiguous": {
        if (located.candidates.length === 0) {
          platform().ui.notify("info", filePreviewRefusalText(candidatePath, "too-many", "open"));
          return;
        }
        const picked = await vscode.window.showQuickPick(
          located.candidates.map((file: LocatedFile) => ({
            label: file.relative,
            detail: file.path,
            file,
          })),
          {
            title: "Open file",
            placeHolder: located.truncated
              ? `More than ${LOCATE_LIMIT} files have this name; these are the first ${LOCATE_LIMIT}`
              : "Several files have this name; pick the one to open",
            matchOnDetail: true,
          },
        );
        if (picked) await this.showLocatedFile(picked.file.path, line, col);
        return;
      }
      default:
        platform().ui.notify("info", filePreviewRefusalText(candidatePath, located.kind, "open"));
    }
  }

  /**
   * The search `locateFile` and `readFilePreview` look a name up with: `findFiles` under a root.
   * It honours `files.exclude` and `search.exclude`, as the @-mention scan does. A search that
   * throws is logged and counts as no match under that root, as `locateFile` expects.
   */
  private searchFilesByName(): (root: string, glob: string, limit: number) => Promise<string[]> {
    const exclude = composeExcludePattern(
      vscode.workspace.getConfiguration("files").get<Record<string, unknown>>("exclude"),
      vscode.workspace.getConfiguration("search").get<Record<string, unknown>>("exclude"),
    );
    return async (root, glob, limit) => {
      try {
        const uris = await vscode.workspace.findFiles(
          new vscode.RelativePattern(vscode.Uri.file(root), glob),
          exclude,
          limit,
        );
        return uris.map((uri) => uri.fsPath);
      } catch (e) {
        console.warn(
          `[pi-studio] file search failed under ${root} for ${glob}: ${e instanceof Error ? e.message : String(e)}`,
        );
        return [];
      }
    };
  }

  private async showLocatedFile(filePath: string, line?: number, col?: number): Promise<void> {
    const position = new vscode.Position(Math.max(0, (line ?? 1) - 1), Math.max(0, (col ?? 1) - 1));
    await vscode.window.showTextDocument(vscode.Uri.file(filePath), {
      preview: true,
      selection: new vscode.Range(position, position),
    });
  }

  /**
   * Send a page the text of the file its link names, to show read-only. The roots are the cwd of
   * the session the page shows and the folders of the workspace, not the primary root a face of
   * VS Code uses: a page may show a session of another folder. What the page cannot have (a
   * directory, a file that is not there, one a link leads out of the roots for, a binary file) is
   * answered with a notice only. A bare name is looked for under the roots as in VS Code; when
   * several files have it, the page gets the first and a notice that lists the others.
   */
  private async previewFileForBrowser(
    origin: SurfaceId,
    candidatePath: string,
    line: number | undefined,
  ): Promise<void> {
    const cwd = resolveWorkspaceCwd(this.originSession(origin)?.sessionManager.getCwd());
    const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const bound = this.boundWorktreeRoot(this.originSession(origin)?.sessionId ?? "");
    const result = await readFilePreview(candidatePath, linkRoots(bound, cwd, folders), {
      search: this.searchFilesByName(),
    });
    if (result.kind === "refused") {
      platform().ui.notify("info", filePreviewRefusalText(candidatePath, result.reason, "preview"));
      return;
    }
    this.postEvent(
      { to: "surface", surfaceId: origin },
      {
        kind: "file_preview",
        path: result.path,
        text: result.text,
        ...(Number.isSafeInteger(line) && line! >= 1 ? { line } : {}),
        truncated: result.truncated,
      },
    );
    if (result.also) platform().ui.notify("info", filePreviewAlsoText(result.path, result.also));
  }

  /**
   * Apply VSCode extension settings to SettingsManager. Only `pi.shellPath` is copied. The
   * seven settings that used to be copied too live in settings.json alone; their `pi.*` VS Code
   * settings and the one-time move that carried values over were removed.
   * `pi.hideThinkingBlock` and `pi.enableSkillCommands` are not
   * pushed either: pi-studio reads them itself (the chat view's `ui_config` and the
   * slash-command catalog), so a value the pi CLI keeps in the shared settings.json is left
   * alone. There is no `pi.enabledModels`.
   */
  private applyVscodeSettings(sm: SettingsManager): void {
    const cfg = vscode.workspace.getConfiguration("pi");

    // Applied UNCONDITIONALLY, unlike the other settings this function used to push
    // (2026-08-07, decision A-1):
    // `setShellPath` writes through to the GLOBAL `~/.pi/agent/settings.json`, which
    // persists across sessions and is shared with the pi CLI. Under the previous
    // `if (shell)` guard, clearing the VS Code setting left that stored value in
    // place forever — `pi.shellPath` could be set but never unset from the UI, and
    // the stale value kept driving the bash tool (measured 2026-08-07: an E2E run
    // set it to cmd.exe, and emptying the setting did not restore Git Bash).
    // Passing `undefined` deletes the key (JSON.stringify drops undefined), so the
    // VS Code setting is now authoritative for pi-studio sessions in BOTH
    // directions. Documented consequence: a `shellPath` set via the pi CLI is
    // cleared when pi-studio starts, because the two share one settings file.
    const shell = cfg.get<string>("shellPath");
    sm.setShellPath(shell || undefined);
  }

  // --------------------------------------------------------------------------
  // Session Dashboard (WebviewPanel)
  // --------------------------------------------------------------------------

  override async showSessionDashboard(): Promise<void> {
    await this.sessionDashboardController.show();
  }

  // --------------------------------------------------------------------------
  // Fork from a user message: `/fork` lists them (forkFromSelection); the palette command
  // "Fork From Latest Message" skips the list (forkFromLatest); the inline Fork button on a timeline
  // message forks from that message directly (handleForkFrom).
  // --------------------------------------------------------------------------

  /**
   * `/fork`: a list of the user messages of `session`, as in the pi CLI. The newest comes first, so
   * Enter forks from the latest as the command did before it had a list.
   */
  protected override async forkFromSelection(
    session: AgentSession | undefined,
    origin?: SurfaceId,
  ): Promise<void> {
    if (!session || !this.servicesConfig) return;

    const userMessages = session.getUserMessagesForForking();
    if (!userMessages.length) {
      platform().ui.notify("info", "No messages to fork from");
      return;
    }

    const newestFirst = [...userMessages].reverse();
    const items: ListEntry[] = newestFirst.map((message, index) => ({
      id: message.entryId,
      label: (message.text ?? "").replace(/\s+/g, " ").trim().slice(0, 100),
      description: index === 0 ? "latest" : undefined,
    }));
    const picked = await this.selectViaWebView(
      "fork",
      "Fork from message",
      items,
      undefined,
      session.sessionId,
    );
    if (picked === null) return;
    const chosen = userMessages.find((message) => message.entryId === picked);
    await this.handleForkFrom(picked, session, origin, chosen?.text ?? null);
  }

  private async forkFromLatest(
    session: AgentSession | undefined,
    origin?: SurfaceId,
  ): Promise<void> {
    if (!session || !this.servicesConfig) return;

    const userMessages = session.getUserMessagesForForking();
    if (!userMessages.length) {
      platform().ui.notify("info", "No messages to fork from");
      return;
    }

    const latest = userMessages[userMessages.length - 1]!;
    await this.handleForkFrom(latest.entryId, session, origin, latest.text ?? null);
  }

  // --------------------------------------------------------------------------
  // Import session from a JSONL file via OS file dialog
  // --------------------------------------------------------------------------

  protected override async importSession(origin: SurfaceId, typedPath?: string): Promise<void> {
    if (!this.servicesConfig) return;
    const leaving = this.resolveCommandSession(origin);

    let inputPath: string;
    if (typedPath !== undefined) {
      // `/import <path>`: no file dialog. A relative path is taken from the session's cwd.
      inputPath = resolveTypedPath(
        typedPath,
        leaving?.sessionManager.getCwd() ?? resolveWorkspaceCwd(this.sessionCwd),
      );
      if (!nodeFs.existsSync(inputPath)) {
        vscode.window.showErrorMessage(`Failed to import session: file not found: ${inputPath}`);
        return;
      }
    } else {
      const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const defaultUri = workspaceRoot ? vscode.Uri.file(workspaceRoot) : undefined;

      const picked = await vscode.window.showOpenDialog({
        defaultUri,
        filters: { JSONL: ["jsonl"] },
        canSelectFiles: true,
        canSelectFolders: false,
        canSelectMany: false,
        openLabel: "Import session",
      });
      if (!picked || picked.length === 0) return;
      inputPath = picked[0]!.fsPath;
    }

    const baseName = inputPath.replace(/^.*[\\/]/, "");
    const confirm = await vscode.window.showWarningMessage(
      `Replace current session with ${baseName}?`,
      { modal: true },
      "Import",
    );
    if (confirm !== "Import") return;

    const fs = require("node:fs") as typeof import("node:fs");
    const nodePath = require("node:path") as typeof import("node:path");
    // Use the current file's folder, not the cwd default of a resumed session,
    // unless the session was opened with an explicit storage directory.
    const leavingManager = leaving?.sessionManager;
    const leavingFile = leavingManager?.getSessionFile();
    const sessionDir =
      leavingManager?.getCustomSessionDir() ??
      (leavingFile ? nodePath.dirname(leavingFile) : leavingManager?.getSessionDir());
    let dest = sessionDir ? nodePath.join(sessionDir, nodePath.basename(inputPath)) : inputPath;
    const needsCopy = !!sessionDir && !pathsEqual(dest, inputPath);
    if (sessionDir && needsCopy) {
      const { name, ext } = nodePath.parse(dest);
      for (let n = 1; fs.existsSync(dest); n++)
        dest = nodePath.join(sessionDir, `${name}-${n}${ext}`);
    }

    if (
      !(await this.confirmSessionReplacement(leaving, {
        type: "session_before_switch",
        reason: "resume",
        targetSessionFile: dest,
      }))
    ) {
      return;
    }

    let sm: SessionManager;
    let copied = false;
    try {
      if (needsCopy) {
        fs.mkdirSync(sessionDir!, { recursive: true });
        fs.copyFileSync(inputPath, dest, fs.constants.COPYFILE_EXCL);
        copied = true;
      }
      // Open without a cwd override: the session keeps the cwd it was recorded with. Like
      // upstream's MissingSessionCwdError, a recorded cwd that no longer exists is not silently
      // replaced — the user chooses to continue in the current one, fork into it, or cancel.
      const importedDir = nodePath.dirname(dest);
      sm = SessionManager.open(dest, importedDir);
      const issue = getMissingSessionCwdIssue(sm, resolveWorkspaceCwd(this.sessionCwd));
      if (issue) {
        const choice = await askMissingSessionCwd(issue);
        if (choice === undefined) {
          if (copied) fs.rmSync(dest, { force: true });
          vscode.window.showInformationMessage("Import cancelled");
          return;
        }
        if (choice === "fork") {
          // Forked from the file the user picked, as upstream does: the copy made above has the
          // original's session ID and is dropped. The fork is a new file in the current cwd's own
          // session dir, so the session lists show it.
          sm = forkSessionIntoCwd(inputPath, issue.fallbackCwd);
          if (copied) fs.rmSync(dest, { force: true });
          copied = false;
          dest = sm.getSessionFile()!;
        } else {
          sm = SessionManager.open(dest, importedDir, issue.fallbackCwd);
        }
      }
    } catch (e) {
      if (copied) fs.rmSync(dest, { force: true });
      vscode.window.showErrorMessage(
        `Import failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }

    try {
      const { session } = await this.createMainSessionQueued({
        sessionManager: sm,
        sessionStartEvent: this.resumeStartEvent(leaving),
      });
      const originSurface = this.surfaces.get(origin);
      const from = originSurface?.kind === "editor" ? this.originEntry(origin) : undefined;
      const outgoing = this.originEntry(origin)?.uiCache;
      this.activateLoadedSession(session, dest);
      this.followOriginAndRepaint(from, outgoing, session, true, this.browserFaceOf(origin));
      const savedAs = nodePath.basename(dest);
      vscode.window.showInformationMessage(
        savedAs === baseName
          ? `Session imported from ${baseName}`
          : `Session imported from ${baseName} (saved as ${savedAs})`,
      );
    } catch (e) {
      vscode.window.showErrorMessage(
        `Import failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}
