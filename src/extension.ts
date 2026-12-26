import * as path from "node:path";
import * as vscode from "vscode";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { getAgentDir, type SessionInfo } from "@earendil-works/pi-coding-agent";
import { registerBundledBedrockProvider } from "./bedrock/loader.ts";
import { BrowserAccessOperations } from "./browser-access-operations.ts";
import { BrowserChat, CADDY_SKILL_COMMAND, readOpenArgs } from "./browser-chat.ts";
import { ChatPanelProvider } from "./chat-panel-provider.ts";
import { activateClaudeAgentSdk, CLAUDE_AGENT_SDK_CHANNEL } from "./claude-agent-sdk/manager.ts";
import { PI_CHECKPOINT_SCHEME, PiCheckpointContentProvider } from "./diff-provider.ts";
import { openKanbanPanel, refreshKanbanPanel } from "./kanban/kanban-panel.ts";
import { KANBAN_DISABLED_MESSAGE, kanbanEnabled } from "./extensions/kanban.ts";
import { setUiThemeKind, uiTheme, uiThemeKindForVscode } from "./tui-theme.ts";
import { PackagesController } from "./packages-controller.ts";
import { READONLY_VIEW_SCHEME, ReadonlyViews } from "./readonly-view.ts";
import { handOverClaudeAgentSdkSource, preloadLlmWikiFactory } from "./extensions/index.ts";
import { createUndeliveredFaultSink, UNDELIVERED_FAULT_CHANNEL } from "./undelivered-fault-log.ts";
import { runSetupCommand } from "./setup/command.ts";
import { bindExtensionContext } from "./vscode-platform.ts";

/** Output channel for taskflow's per-hook trace (design D-15). */
const TASKFLOW_CHANNEL = "Pi Taskflow";

/** The provider `activate` created, for `deactivate` to close its sessions. */
let activeChatPanelProvider: ChatPanelProvider | undefined;
/** The chat server "Open in Browser" started, for `deactivate` to stop it. */
let activeBrowserChat: BrowserChat | undefined;
/** Browser Access's operations; `deactivate` stops the Restricted access process first. */
let activeBrowserAccess: BrowserAccessOperations | undefined;

/**
 * Ask whether to open the session a `vscode://…/open?session=<id>` link names. Any program or web
 * page on the machine can fire such a link, so the session is shown by its own name (else its first
 * message, else the start of its id) and nothing opens until the user says so.
 */
async function confirmOpenFromUri(session: SessionInfo): Promise<boolean> {
  const text = (session.name?.trim() || session.firstMessage).replace(/\s+/g, " ").trim();
  const label = text.slice(0, 80) || session.id.slice(0, 8);
  const choice = await vscode.window.showWarningMessage(
    `Open Pi session "${label}"?`,
    {
      modal: true,
      detail: "A link from outside VS Code asked to open this session in the chat panel.",
    },
    "Open",
  );
  return choice === "Open";
}

export async function activate(context: vscode.ExtensionContext) {
  bindExtensionContext(context);

  // Initialize the SDK's global TUI theme once. pi-studio never enters the SDK
  // interactive mode, so nothing else populates it; SDK components used via
  // ctx.ui.custom (e.g. BorderedLoader → keyHint) read the global `theme` proxy
  // and throw "Theme not initialized" otherwise. setThemeInstance is not
  // re-exported from the package entry, so we write the shared global directly
  // via the SDK's own Symbol.for key. Idempotent: never overwrite an existing one.
  // The value follows the VS Code color theme (tui-theme.ts): pi's light or dark
  // theme, or no color in a high contrast theme.
  const themeKey = Symbol.for("@earendil-works/pi-coding-agent:theme");
  const globalScope = globalThis as Record<symbol, unknown>;
  if (!globalScope[themeKey]) {
    globalScope[themeKey] = uiTheme;
  }
  setUiThemeKind(uiThemeKindForVscode(vscode.window.activeColorTheme.kind));
  context.subscriptions.push(
    vscode.window.onDidChangeActiveColorTheme((theme) =>
      setUiThemeKind(uiThemeKindForVscode(theme.kind)),
    ),
  );

  // Register OAuth flows statically so pi-ai's oauth login uses the bundled
  // loaders instead of the runtime variable `import("./anthropic.js")` in
  // packages/ai/src/auth/oauth/load.ts. That variable import resolves to a
  // non-existent sibling of the rolldown-bundled dist/extension.cjs and fails
  // with "Cannot find module 'dist/anthropic.js'". Mirrors pi's own bundle
  // setup (packages/ai/src/bun-oauth.ts). Idempotent.
  registerBunOAuthFlows();
  // Bedrock has the same variable-import trap; its implementation and the AWS SDK live in
  // dist/bedrock.cjs, required on the first Bedrock request (src/bedrock/loader.ts).
  registerBundledBedrockProvider();

  const extensionUri = context.extensionUri;

  // C4: Fire-and-forget preload; promise stored in extensions/index.ts and awaited in
  // resolveWebviewView() before subagentTool construction to guarantee S1 ordering.
  preloadLlmWikiFactory(extensionUri.fsPath);

  const chatPanelProvider = new ChatPanelProvider(extensionUri, context);
  activeChatPanelProvider = chatPanelProvider;
  // The board mirrors the session's cwd, so a primary-root switch has to re-render it.
  // Wired here rather than inside the provider: the provider must not depend on the board.
  // No-op while no board is open.
  chatPanelProvider.onSessionCwdChanged = () => refreshKanbanPanel();
  const browserChat = new BrowserChat({
    provider: chatPanelProvider,
    extensionPath: extensionUri.fsPath,
    agentDir: getAgentDir(),
    workspaceState: context.workspaceState,
    // The profile's user settings file sits two levels above the extension's global storage
    // ("User/globalStorage/<id>" and "User/profiles/<profile>/globalStorage/<id>").
    writer: {
      editor: vscode.env.appName,
      settingsFile: context.globalStorageUri
        ? path.join(context.globalStorageUri.fsPath, "..", "..", "settings.json")
        : "",
    },
  });
  activeBrowserChat = browserChat;
  chatPanelProvider.browserChatAvailability = () => browserChat.isAvailable();
  chatPanelProvider.browserListUrlAvailability = () => browserChat.isPowerAccessUrlAvailable();
  chatPanelProvider.caddySetup = () => browserChat.caddySetup();
  chatPanelProvider.caddyRootCertificate = () => browserChat.revealCaddyRootCertificate();
  const browserAccess = new BrowserAccessOperations({
    context,
    browserChat,
    agentDir: getAgentDir(),
    sessionDir: () => chatPanelProvider.getConfiguredSessionDir(),
    noticeToFace: (origin, text) => chatPanelProvider.noticeToFace(origin, text),
  });
  activeBrowserAccess = browserAccess;
  chatPanelProvider.browserOperation = (words, origin, face) =>
    browserAccess.run(words, origin, face);

  // A face-less session's fault is dropped by deliver (its only trace is a
  // console.warn, visible only in the extension host's dev console). The
  // receptacle is built here and wired into the provider so the delivery
  // primitive does not import the notification UI, matching onSessionCwdChanged.
  const faultLog = vscode.window.createOutputChannel(UNDELIVERED_FAULT_CHANNEL);
  chatPanelProvider.onUndeliveredFault = createUndeliveredFaultSink(faultLog);

  // taskflow runs the vendored CC hooks as `uv` subprocesses. Their per-hook
  // trace gets its own channel rather than "Pi Errors": most lines are `info`
  // (script, ms, exit code) and would drown the fault log, and the adapter's
  // fallback is console — invisible outside the extension-host dev console.
  const taskflowLog = vscode.window.createOutputChannel(TASKFLOW_CHANNEL);
  chatPanelProvider.taskflowLog = (level, message) => {
    taskflowLog.appendLine(`${new Date().toISOString()} [${level}] ${message}`);
  };

  // The Claude Agent SDK the pi-claude-agent-sdk provider loads: where it is, and a background
  // download when it is missing (only while pi.claudeAgentSdk.enabled is on). Never awaited, so a
  // slow or offline registry cannot hold the activation back.
  const claudeAgentSdkLog = vscode.window.createOutputChannel(CLAUDE_AGENT_SDK_CHANNEL);
  const claudeAgentSdk = activateClaudeAgentSdk({
    extensionPath: extensionUri.fsPath,
    globalStoragePath: context.globalStorageUri?.fsPath,
    output: claudeAgentSdkLog,
    handOverSource: handOverClaudeAgentSdkSource,
  });

  const readonlyViews = new ReadonlyViews({
    isChatEditorActive: () => chatPanelProvider.isChatEditorActive(),
  });
  chatPanelProvider.openReadonlyView = readonlyViews.open;
  chatPanelProvider.readonlyViewUri = readonlyViews.uri;

  const packages = new PackagesController({
    getContext: () => chatPanelProvider.getPackagesContext(),
    reloadSession: () => chatPanelProvider.reloadSession(),
    openReadonlyView: readonlyViews.open,
    reloadBlockedBy: () => chatPanelProvider.reloadBlockedBy(),
  });

  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.text = "$(pi-logo) Pi";
  statusBarItem.tooltip = "Open Pi Chat Panel";
  statusBarItem.command = "pi-studio.open";
  statusBarItem.show();

  // role-mode: the role picker is surfaced as a button in the chat panel
  // toolbar (mode uses a select). Selecting inserts a colon `mode:`/`role:`
  // slug into the input; there are no `/mode`/`/role` slash commands.

  context.subscriptions.push(
    statusBarItem,
    faultLog,
    taskflowLog,
    claudeAgentSdkLog,
    { dispose: () => claudeAgentSdk?.dispose() },
    browserChat,
    browserAccess,
    vscode.commands.registerCommand("pi.roleMode.pickRole", () => chatPanelProvider.pickRole()),
    vscode.workspace.registerTextDocumentContentProvider(
      PI_CHECKPOINT_SCHEME,
      new PiCheckpointContentProvider(),
    ),
    readonlyViews,
    vscode.workspace.registerTextDocumentContentProvider(READONLY_VIEW_SCHEME, readonlyViews),
    vscode.window.registerWebviewViewProvider(ChatPanelProvider.viewType, chatPanelProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewPanelSerializer(
      ChatPanelProvider.editorViewType,
      chatPanelProvider,
    ),
    vscode.workspace.onDidChangeWorkspaceFolders(() =>
      chatPanelProvider.onWorkspaceFoldersChanged(),
    ),
    vscode.commands.registerCommand("pi-studio.open", () => chatPanelProvider.openChat()),
    vscode.commands.registerCommand("pi-studio.moveChatToEditor", () =>
      chatPanelProvider.moveChatToEditor(),
    ),
    vscode.commands.registerCommand("pi-studio.newSession", () => chatPanelProvider.newSession()),
    vscode.commands.registerCommand("pi-studio.newSessionInEditor", () =>
      chatPanelProvider.newSessionInEditor(),
    ),
    vscode.commands.registerCommand("pi-studio.compact", () => chatPanelProvider.compactSession()),
    vscode.commands.registerCommand("pi-studio.exportHtml", () =>
      chatPanelProvider.exportSession(),
    ),
    vscode.commands.registerCommand("pi-studio.selectModel", () => chatPanelProvider.selectModel()),
    vscode.commands.registerCommand("pi.selectShellReviewModel", () =>
      chatPanelProvider.selectShellReviewModel(),
    ),
    vscode.commands.registerCommand("pi.selectDefaultModel", () =>
      chatPanelProvider.selectDefaultModel(),
    ),
    vscode.commands.registerCommand("pi.selectRouterModel", () =>
      chatPanelProvider.selectRouterModel(),
    ),
    vscode.commands.registerCommand("pi.selectChildSessionModel", (level: unknown) =>
      chatPanelProvider.selectChildSessionModel(level),
    ),
    vscode.commands.registerCommand("pi-studio.copyLastMessage", () =>
      chatPanelProvider.copyLastMessage(),
    ),
    vscode.commands.registerCommand("pi-studio.fork", () => chatPanelProvider.forkSession()),
    vscode.commands.registerCommand("pi-studio.importSession", () =>
      chatPanelProvider.importSessionFromFile(),
    ),
    vscode.commands.registerCommand("pi-studio.sessionStats", () =>
      chatPanelProvider.showSessionStats(),
    ),
    vscode.commands.registerCommand("pi-studio.runCommand", () => chatPanelProvider.runCommand()),
    vscode.commands.registerCommand("pi-studio.resumeSession", () =>
      chatPanelProvider.resumeSession(),
    ),
    vscode.commands.registerCommand("pi-studio.sendSelection", () =>
      chatPanelProvider.sendSelection(),
    ),
    vscode.commands.registerCommand("pi-studio.addFile", () => chatPanelProvider.addFile()),
    vscode.commands.registerCommand("pi-studio.addCurrentFile", (uri?: vscode.Uri) =>
      uri ? chatPanelProvider.addFileFromUri(uri) : chatPanelProvider.addCurrentFile(),
    ),
    vscode.commands.registerCommand("pi-studio.sendDiagnostics", () =>
      chatPanelProvider.sendDiagnostics(),
    ),
    vscode.commands.registerCommand("pi-studio.composeInEditor", () =>
      chatPanelProvider.composeInEditor(),
    ),
    vscode.commands.registerCommand("pi-studio.useEditorContentAsPrompt", () =>
      chatPanelProvider.useEditorContentAsPrompt(),
    ),
    vscode.commands.registerCommand("pi-studio.extensionShortcuts", () =>
      chatPanelProvider.showExtensionShortcuts(),
    ),
    vscode.commands.registerCommand("pi-studio.showHotkeys", () => chatPanelProvider.showHotkeys()),
    vscode.commands.registerCommand("pi-studio.nameSession", () => chatPanelProvider.nameSession()),
    vscode.commands.registerCommand("pi-studio.reloadSession", () =>
      chatPanelProvider.reloadSession(),
    ),
    vscode.commands.registerCommand("pi-studio.manageTools", () => chatPanelProvider.manageTools()),
    vscode.commands.registerCommand("pi-studio.openSettings", () =>
      chatPanelProvider.openSettingsPanel(),
    ),
    vscode.commands.registerCommand("pi-studio.switchPrimaryRoot", () =>
      chatPanelProvider.switchPrimaryRoot(),
    ),
    vscode.commands.registerCommand("pi-studio.bindChatToWorktree", () =>
      chatPanelProvider.bindChatToWorktree(),
    ),
    vscode.commands.registerCommand("pi-studio.debugInfo", () => chatPanelProvider.showDebugInfo()),
    vscode.commands.registerCommand("pi-studio.openChatInBrowser", (args?: unknown) =>
      browserChat.open(readOpenArgs(args)),
    ),
    vscode.commands.registerCommand("pi-studio.stopBrowserChat", () => browserChat.stop()),
    vscode.commands.registerCommand("pi-studio.copyPowerAccessUrl", (args?: unknown) =>
      browserChat.copyPowerAccessUrl(
        args && typeof args === "object" && (args as { pick?: unknown }).pick === false
          ? { pick: false }
          : undefined,
      ),
    ),
    vscode.commands.registerCommand("pi-studio.createCaddyfile", () =>
      browserChat.createCaddyfile(),
    ),
    vscode.commands.registerCommand("pi-studio.revealCaddyRootCertificate", () =>
      browserChat.revealCaddyRootCertificateCommand(),
    ),
    vscode.commands.registerCommand("pi-studio.resetPowerAccess", () =>
      browserChat.resetPowerAccess(),
    ),
    vscode.commands.registerCommand("pi-studio.startRestrictedAccess", () =>
      browserAccess.startRestricted("on"),
    ),
    vscode.commands.registerCommand("pi-studio.stopRestrictedAccess", () =>
      browserAccess.stopRestricted(),
    ),
    vscode.commands.registerCommand("pi-studio.restartRestrictedAccess", () =>
      browserAccess.restartRestricted(),
    ),
    vscode.commands.registerCommand("pi-studio.copyRestrictedAccessUrl", () =>
      browserAccess.copyRestrictedUrl(),
    ),
    vscode.commands.registerCommand("pi-studio.showBrowserAccessStatus", () =>
      browserAccess.showStatus(),
    ),
    vscode.commands.registerCommand("pi-studio.renewFrontSecret", () =>
      browserChat.renewFrontSecret(),
    ),
    vscode.commands.registerCommand("pi-studio.packages.list", () => packages.list()),
    vscode.commands.registerCommand("pi-studio.packages.install", () => packages.install()),
    vscode.commands.registerCommand("pi-studio.packages.remove", () => packages.remove()),
    vscode.commands.registerCommand("pi-studio.packages.update", () => packages.update()),
    vscode.commands.registerCommand("pi-studio.tree", () => chatPanelProvider.showTreeQuickPick()),
    vscode.commands.registerCommand("pi-studio.trustWorkspace", () =>
      chatPanelProvider.handleTrustCommand(),
    ),
    vscode.commands.registerCommand("pi-studio.reviewAccessRules", () =>
      chatPanelProvider.reviewAccessRules(),
    ),
    vscode.commands.registerCommand("pi-studio.setup", () =>
      runSetupCommand(context, {
        pickModel: (placeholder) => chatPanelProvider.pickModelForSetup(placeholder),
        isModelAvailable: (provider, modelId) =>
          chatPanelProvider.isModelAvailableForSetup(provider, modelId),
        viewUri: readonlyViews.uri,
        isChatEditorActive: () => chatPanelProvider.isChatEditorActive(),
        caddyReady: () => browserChat.caddySetup() !== undefined,
        startCaddySkill: () => chatPanelProvider.startSessionWithInput(() => CADDY_SKILL_COMMAND),
      }),
    ),
    vscode.commands.registerCommand("pi-studio.sessionDashboard", () =>
      chatPanelProvider.showSessionDashboard(),
    ),
    vscode.commands.registerCommand("pi-studio.openKanban", () => {
      // The palette's `when` only hides the command; a keybinding or executeCommand still calls it.
      if (!kanbanEnabled(vscode.workspace.getConfiguration("pi"))) {
        void vscode.window.showInformationMessage(KANBAN_DISABLED_MESSAGE);
        return;
      }
      openKanbanPanel(extensionUri, {
        openSessionById: (id) => chatPanelProvider.openSessionById(id),
        startSessionWithInput: (buildText) => chatPanelProvider.startSessionWithInput(buildText),
        // Read through the provider, not captured: the board must follow `switchPrimaryRoot`.
        getCwd: () => chatPanelProvider.getCwd(),
        getSessionDir: () => chatPanelProvider.getConfiguredSessionDir(),
      });
    }),
    vscode.commands.registerCommand("pi-studio.openSessionById", (sessionId: string) =>
      chatPanelProvider.openSessionById(sessionId),
    ),
    vscode.window.registerUriHandler({
      handleUri(uri: vscode.Uri) {
        const params = new URLSearchParams(uri.query);
        const session = params.get("session");
        if (session) {
          chatPanelProvider.openSessionById(session, confirmOpenFromUri);
        }
      },
    }),
    // Overlay keyboard navigation commands (keybindings relay to WebView)
    vscode.commands.registerCommand("pi-studio.overlayArrowDown", () =>
      chatPanelProvider.sendOverlayKey("ArrowDown"),
    ),
    vscode.commands.registerCommand("pi-studio.overlayArrowUp", () =>
      chatPanelProvider.sendOverlayKey("ArrowUp"),
    ),
    vscode.commands.registerCommand("pi-studio.overlayAccept", () =>
      chatPanelProvider.sendOverlayKey("Accept"),
    ),
    vscode.commands.registerCommand("pi-studio.overlayDismiss", () =>
      chatPanelProvider.sendOverlayKey("Escape"),
    ),
  );

  // A window reloaded while Restricted access ran starts it again; any other window stays off.
  void browserAccess
    .resumeAfterReload()
    .catch((error) => console.warn("[pi-studio] restarting Restricted access failed:", error));

  console.log("[pi-studio-sdk] Extension activated");
}

/**
 * Close every main session when the extension host stops (window reload or close), so each
 * tab's extensions get `session_shutdown` (reason `quit`) and its MCP servers are shut down, and
 * stop the chat server "Open in Browser" started. Alongside the close, it also waits, within a
 * bound, for a credential write already in progress (an OAuth refresh's new token). A no-op when
 * `activate` never ran; never rejects.
 */
export async function deactivate(): Promise<void> {
  const provider = activeChatPanelProvider;
  activeChatPanelProvider = undefined;
  const browserChat = activeBrowserChat;
  activeBrowserChat = undefined;
  const browserAccess = activeBrowserAccess;
  activeBrowserAccess = undefined;
  // The Restricted access process first: it is a child of this extension host.
  await browserAccess
    ?.deactivate()
    .catch((error) => console.warn("[pi-studio] stopping Restricted access failed:", error));
  // The pages first: they leave with a banner, and the sessions below close with no page left.
  await browserChat
    ?.stop()
    .catch((error) => console.warn("[pi-studio] stopping the chat server failed:", error));
  try {
    await provider?.closeAllSessions();
  } catch (error) {
    console.warn("[pi-studio] closing the sessions on deactivate failed:", error);
  }
}
