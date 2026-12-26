/**
 * Session Dashboard controller (Phase 3 of the ChatPanelProvider split).
 *
 * Owns the Session Dashboard WebviewPanel (singleton) and every dashboard
 * action — list/expand/refresh/scope, resume, rename, export, delete, fork,
 * diff, label, and the switchless summarize flow. All of this was
 * previously inlined in `ChatPanelProvider`.
 *
 * The controller reaches the host (WebView, active session, tabs, dialogs,
 * tree/summarize/fork seams) exclusively through the injected
 * `SessionDashboardHost` (a superset of the Phase-0 `HostBridge`), plus the
 * `CheckpointManager` injected directly (already an independent object). It
 * never holds a direct reference to `ChatPanelProvider`, keeping the extraction
 * a behavior-preserving, mechanical move plus DI.
 *
 * dashboard-summarize-refactor (task 2026-05-24, done): summarize runs switchless.
 * The target `SessionManager` is resolved without swapping the active session
 * (the live tab manager is reused when the session is open, else a standalone
 * `SessionManager.open`) and passed straight to the provider's `summarizeBranch`
 * seam, so `session_before_switch` never fires and no input-lock is needed.
 */

import * as vscode from "vscode";
import {
  type AgentSession,
  type SessionStartEvent,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type {
  SessionDashboardEntry,
  SessionDashboardHostMsg,
  SessionDashboardViewMsg,
  TabInfo,
  TreeNodeDTO,
} from "./webview/protocol.ts";
import type { HostBridge } from "./host-bridge.ts";
import type { PostTarget } from "./chat-host.ts";
import type { CheckpointManager } from "./checkpoint-manager.ts";
import type { SummarizeOutcome } from "./chat-panel-provider.ts";
import type { SessionStatus } from "./webview/session-status.ts";
import { getDashboardHtml } from "./webview-html.ts";
import { resolveWorkspaceCwd } from "./workspace-cwd.ts";
import { listAllSessionsUnion, listSessionsUnion } from "./session-list.ts";
import { piLogoIconPath } from "./pi-logo-icon.ts";

/**
 * Host surface the `SessionDashboardController` uses. Extends the Phase-0
 * `HostBridge` (postEvent / activeEntry / sessionRegistry / workspaceState
 * / pushState / pushMessages / pushTabs) with the additional host access the
 * dashboard logic needs. The provider supplies this as the composition root,
 * exactly as with `HostBridge` / `CheckpointHost`.
 */
export interface SessionDashboardHost extends HostBridge {
  // Environment / bootstrap
  readonly extensionUri: vscode.Uri;
  readonly sessionCwd: string;
  /** The settings sessionDir (absolute), or undefined: read-only extra dir for the session lists. */
  getConfiguredSessionDir(): string | undefined;
  readonly hasSessionServices: boolean;
  readonly activeSession: AgentSession | undefined;
  readonly activeSessionId: string | undefined;
  /** isStreaming, or a host-side prompt() that has not settled (pre-processing window). */
  isSessionBusy(session: AgentSession | undefined): boolean;
  /** The state the dot of a loaded session shows (`ChatCore.sessionStatus`). */
  sessionStatus(sessionId: string): SessionStatus | undefined;
  /**
   * `HostBridge.pushState` / `pushMessages` with the destination and content made explicit:
   * the no-argument form lands on the last-focused face, which can show another session.
   */
  pushState(target?: PostTarget, sessionId?: string): void;
  pushMessages(target?: PostTarget, sessionId?: string): void;
  readonly openTabs: TabInfo[];
  saveTabs(): Promise<void>;
  // Tab / session operations
  findOpenTabByPath(sessionPath: string): TabInfo | undefined;
  handleTabSwitch(sessionId: string, sessionPath: string): Promise<void>;
  openSessionFromPath(
    path: string,
    sessionStartEvent?: SessionStartEvent,
  ): Promise<AgentSession | undefined>;
  /**
   * Whether the session being left (the active one) lets a resume of `sessionPath` go ahead: its
   * extensions' `session_before_switch` handlers did not cancel it.
   */
  confirmResume(sessionPath: string): Promise<boolean>;
  /** The `session_start` event of a session opened by a resume from the dashboard. */
  resumeStartEvent(): SessionStartEvent;
  activateSession(session?: AgentSession): void;
  addCurrentSessionToTabs(): void;
  teardownTab(sessionId: string): Promise<void>;
  renameTabFromUser(sessionId: string, name: string): void;
  flattenTreeToDTO(tree: any[], leafId: string | null, sm: any): TreeNodeDTO[];
  // Dashboard action seams reaching provider-owned session logic. `summarizeBranch`
  // runs branch-summary against the given (possibly non-active) SessionManager using
  // the active session's model/apiKey; `abortSummarize` cancels the in-flight run.
  // `forkActiveSession` backs the dashboard fork flow.
  summarizeBranch(sm: SessionManager, targetLeafId: string): Promise<SummarizeOutcome>;
  forkActiveSession(entryId: string): Promise<AgentSession | undefined>;
  abortSummarize(): void;
}

export class SessionDashboardController {
  /** Session Dashboard WebviewPanel (singleton). */
  private dashboardPanel: vscode.WebviewPanel | null = null;
  /** Current dashboard scope. */
  private dashboardScope: "workspace" | "all" = "workspace";

  constructor(
    private readonly host: SessionDashboardHost,
    private readonly checkpointManager: CheckpointManager,
  ) {}

  /** Whether the dashboard is the active editor (not whether it holds the keyboard focus). */
  isPanelActive(): boolean {
    return this.dashboardPanel?.active === true;
  }

  async show(): Promise<void> {
    if (this.dashboardPanel) {
      this.dashboardPanel.reveal();
      return;
    }

    this.dashboardPanel = vscode.window.createWebviewPanel(
      "pi-studio.sessionDashboard",
      "Pi Sessions",
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.host.extensionUri, "dist")],
      },
    );
    this.dashboardPanel.iconPath = piLogoIconPath(this.host.extensionUri);

    this.dashboardPanel.webview.html = getDashboardHtml(
      this.dashboardPanel.webview,
      this.host.extensionUri,
    );
    this.dashboardPanel.webview.onDidReceiveMessage((msg: SessionDashboardHostMsg) => {
      // handleDashboardMessage is async; without a catch a throwing action
      // (rename/export/fork/etc.) becomes an unhandled rejection and fails
      // silently. Mirror ChatPanelProvider's attachHost catch (B1 #4). The
      // dashboard webview protocol (SessionDashboardViewMsg) has no `fault`
      // kind, so surface via a warning notification instead of pushing to
      // the webview.
      void this.handleDashboardMessage(msg).catch((e) => {
        const error = e instanceof Error ? e.message : String(e);
        console.error("[dashboard] unhandled error", e);
        vscode.window.showWarningMessage(`Dashboard action failed: ${error}`);
      });
    });
    this.dashboardPanel.onDidDispose(() => {
      this.dashboardPanel = null;
    });

    await this.refreshDashboard("workspace");
  }

  private async handleDashboardMessage(msg: SessionDashboardHostMsg): Promise<void> {
    switch (msg.action) {
      case "resume":
        await this.resume(msg.sessionPath);
        return;
      case "expand":
        await this.expandSessionTree(msg.sessionPath);
        return;
      case "refresh":
        await this.refreshDashboard(this.dashboardScope);
        return;
      case "set_scope":
        this.dashboardScope = msg.scope;
        await this.refreshDashboard(msg.scope);
        return;
      case "rename":
        await this.dashboardRename(msg.sessionPath, msg.newName);
        return;
      case "export":
        await this.dashboardExport(msg.sessionPath);
        return;
      case "delete":
        await this.dashboardDelete(msg.sessionPaths);
        return;
      case "fork":
        await this.dashboardFork(msg.sessionPath, msg.entryId);
        return;
      case "diff":
        await this.dashboardDiff(msg.checkpointIds);
        return;
      case "label":
        await this.dashboardLabel(msg.sessionPath, msg.entryId, msg.label);
        return;
      case "summarize":
        await this.dashboardSummarize(msg.sessionPath, msg.leafId);
        return;
    }
  }

  private async refreshDashboard(scope: "workspace" | "all"): Promise<void> {
    if (!this.dashboardPanel) return;
    try {
      const currentCwd = resolveWorkspaceCwd(this.host.sessionCwd);
      const entries = await this.getDashboardSessions(scope);
      this.dashboardPanel.webview.postMessage({
        kind: "sessions_data",
        sessions: entries,
        scope,
        currentCwd,
      } satisfies SessionDashboardViewMsg);
    } catch (e) {
      this.dashboardPanel.webview.postMessage({
        kind: "sessions_error",
        message: e instanceof Error ? e.message : String(e),
      } satisfies SessionDashboardViewMsg);
    }
  }

  private async getDashboardSessions(scope: "workspace" | "all"): Promise<SessionDashboardEntry[]> {
    const cwd = resolveWorkspaceCwd(this.host.sessionCwd);
    const settingsDir = this.host.getConfiguredSessionDir();
    const sessions =
      scope === "all"
        ? await listAllSessionsUnion(settingsDir)
        : await listSessionsUnion(cwd, settingsDir);

    const cpCountBySession = new Map<string, number>();
    for (const c of this.checkpointManager.getCheckpoints()) {
      cpCountBySession.set(c.sessionId, (cpCountBySession.get(c.sessionId) ?? 0) + 1);
    }

    // Only the sessions loaded in this window have a state; the others are files on disk.
    const statusOf = (id: string): { status?: SessionStatus } => {
      const status = this.host.sessionRegistry.has(id) ? this.host.sessionStatus(id) : undefined;
      return status ? { status } : {};
    };

    return sessions.map((s) => ({
      id: s.id,
      path: s.path,
      name: s.name,
      cwd: s.cwd,
      created: s.created.toISOString(),
      modified: s.modified.toISOString(),
      messageCount: s.messageCount,
      checkpointCount: cpCountBySession.get(s.id) ?? 0,
      firstMessage: s.firstMessage.slice(0, 200),
      parentSessionPath: s.parentSessionPath,
      ...statusOf(s.id),
    }));
  }

  private async expandSessionTree(sessionPath: string): Promise<void> {
    if (!this.dashboardPanel) return;
    const cwd = resolveWorkspaceCwd(this.host.sessionCwd);
    try {
      const sm = SessionManager.open(sessionPath, undefined, cwd);
      const tree = sm.getTree();
      const leafId = sm.getLeafId();
      const nodes = this.host.flattenTreeToDTO(tree, leafId, sm);
      this.dashboardPanel.webview.postMessage({
        kind: "session_tree",
        sessionPath,
        nodes,
        leafId,
      } satisfies SessionDashboardViewMsg);
    } catch (e) {
      console.warn("[dashboard] expandSessionTree failed:", e);
    }
  }

  /**
   * Resume a session into the chat panel. Public because the provider's
   * `openSessionById` command entry-point routes here (the sole caller outside
   * the dashboard's own message dispatch).
   */
  async resume(sessionPath: string): Promise<void> {
    if (!this.host.hasSessionServices) return;
    if (this.host.isSessionBusy(this.host.activeSession)) {
      vscode.window.showWarningMessage("Cannot switch session while streaming is in progress.");
      return;
    }

    const existingTab = this.host.findOpenTabByPath(sessionPath);
    if (existingTab) {
      await this.host.handleTabSwitch(existingTab.sessionId, existingTab.sessionPath);
    } else {
      // The dashboard keeps a row after its file is deleted (until a refresh), and
      // SessionManager.open does not throw on a missing file: it returns an empty session, so
      // the resume would open a blank tab. Refuse and drop the row instead.
      if (await this.sessionFileIsGone(sessionPath)) {
        vscode.window.showWarningMessage(
          "This session no longer exists. It may have been deleted. The list has been updated.",
        );
        this.notifySessionDeleted(sessionPath);
        return;
      }
      if (!(await this.host.confirmResume(sessionPath))) return;
      const session = await this.host.openSessionFromPath(
        sessionPath,
        this.host.resumeStartEvent(),
      );
      if (!session) return;
      this.host.activateSession(session);
      this.host.addCurrentSessionToTabs();
    }

    if (this.host.activeSessionId) this.repaintSession(this.host.activeSessionId);
    this.host.pushTabs();
    vscode.commands.executeCommand("pi-studio.open");
  }

  /**
   * Whether the session file is gone. Only ENOENT counts: any other error (permission, ...) says
   * nothing about the file being deleted, so the open that follows decides.
   */
  private async sessionFileIsGone(sessionPath: string): Promise<boolean> {
    try {
      const fs = await import("node:fs");
      await fs.promises.access(sessionPath);
      return false;
    } catch (e) {
      return (e as { code?: string } | null)?.code === "ENOENT";
    }
  }

  /** Repaint the faces that show `sessionId` with that session's own state and messages. */
  private repaintSession(sessionId: string): void {
    const target: PostTarget = { to: "session", sessionId };
    this.host.pushState(target, sessionId);
    this.host.pushMessages(target, sessionId);
  }

  private async dashboardRename(sessionPath: string, newName: string): Promise<void> {
    const openTab = this.host.findOpenTabByPath(sessionPath);
    if (openTab) {
      this.host.renameTabFromUser(openTab.sessionId, newName);
      return;
    }

    const cwd = resolveWorkspaceCwd(this.host.sessionCwd);
    try {
      const sm = SessionManager.open(sessionPath, undefined, cwd);
      sm.appendSessionInfo(newName);
    } catch (e) {
      vscode.window.showWarningMessage(
        `Rename failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }

    this.notifySessionRenamed(sessionPath, newName);
  }

  /**
   * Push a `session_renamed` update to the dashboard webview when it is open, so an
   * already-rendered session list reflects the new name in place. No-op when the
   * panel is closed (the next open re-reads names from disk via `buildSessionInfo`).
   * Shared seam: the dashboard's own rename and tab / `/rename` renames (routed
   * through the registry host) all funnel here, so there is one notify implementation.
   */
  notifySessionRenamed(sessionPath: string, newName: string): void {
    this.dashboardPanel?.webview.postMessage({
      kind: "session_renamed",
      sessionPath,
      newName,
    } satisfies SessionDashboardViewMsg);
  }

  /**
   * Push a `session_status` update to the dashboard webview when it is open, so the dot of an
   * already-rendered row follows the session's state (`status` absent = none any more). No-op
   * when the panel is closed (the next open reads the states in `getDashboardSessions`).
   */
  notifySessionStatus(sessionId: string, status: SessionStatus | undefined): void {
    this.dashboardPanel?.webview.postMessage({
      kind: "session_status",
      sessionId,
      ...(status ? { status } : {}),
    } satisfies SessionDashboardViewMsg);
  }

  private async dashboardExport(sessionPath: string): Promise<void> {
    // For dashboard export, resume the session temporarily to use exportToHtml
    if (!this.host.hasSessionServices) return;
    const baseName = sessionPath.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "");
    const defaultFileName = `pi-session-${baseName}.html`;
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const defaultUri = workspaceRoot
      ? vscode.Uri.file(`${workspaceRoot}/${defaultFileName}`)
      : undefined;

    const target = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { HTML: ["html"] },
      saveLabel: "Export session",
    });
    if (!target) return;

    try {
      // Open the session read-only for export
      const cwd = resolveWorkspaceCwd(this.host.sessionCwd);
      const sm = SessionManager.open(sessionPath, undefined, cwd);
      const entries = sm.getEntries();
      const branch = sm.getBranch();
      const messages = branch.filter((e: any) => e.type === "message").map((e: any) => e.message);

      // Build simple HTML export
      const fs = await import("node:fs");
      const header = entries.find((e: any) => e.type === "session") as any;
      const sessionName = header?.name ?? baseName;
      const htmlParts: string[] = [];
      htmlParts.push(
        `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${sessionName}</title>`,
      );
      htmlParts.push(
        `<style>body{font-family:system-ui;max-width:800px;margin:0 auto;padding:20px}pre{background:#f5f5f5;padding:12px;border-radius:4px;overflow-x:auto}.msg{margin:16px 0;padding:12px;border-radius:8px}.user{background:#e3f2fd}.assistant{background:#f5f5f5}</style>`,
      );
      htmlParts.push(`</head><body><h1>${sessionName}</h1>`);
      for (const msg of messages) {
        if (!msg) continue;
        const role = (msg as any).role ?? "unknown";
        const content: string =
          typeof (msg as any).content === "string"
            ? ((msg as any).content as string)
            : role === "bashExecution"
              ? `$ ${(msg as any).command ?? ""}\n${(msg as any).output ?? ""}`
              : (msg as any).content === undefined
                ? ""
                : JSON.stringify((msg as any).content, null, 2);
        const cls = role === "user" ? "user" : "assistant";
        htmlParts.push(
          `<div class="msg ${cls}"><strong>${role}</strong><pre>${content.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</pre></div>`,
        );
      }
      htmlParts.push(`</body></html>`);
      await fs.promises.writeFile(target.fsPath, htmlParts.join("\n"), "utf-8");

      const openAction = "Open";
      const choice = await vscode.window.showInformationMessage(
        `Session exported to ${target.fsPath}`,
        openAction,
      );
      if (choice === openAction) {
        await vscode.env.openExternal(vscode.Uri.file(target.fsPath));
      }
    } catch (e) {
      vscode.window.showWarningMessage(
        `Export failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  private async dashboardDelete(sessionPaths: string[]): Promise<void> {
    // D2/F6: block deletion while the target session is streaming — active OR a
    // background tab. Aborting mid-stream then deleting would orphan the run, so
    // we require the user to stop it first. (dashboardFork guards the foreground
    // session only; here we check each *target* session.) Split the selection into
    // deletable vs. streaming-excluded up front so a mixed batch still deletes the
    // rest instead of blocking on the first offender.
    const deletable: string[] = [];
    const streamingSkipped: string[] = [];
    for (const sessionPath of sessionPaths) {
      // F2: resolve the open tab via the normalized helper (path-resolved,
      // case-insensitive on Windows) instead of an exact string compare, which
      // misses tabs whose path differs only by case.
      const openTab = this.host.findOpenTabByPath(sessionPath);
      const entry = openTab ? this.host.sessionRegistry.get(openTab.sessionId) : undefined;
      if (entry?.session.isStreaming) {
        streamingSkipped.push(sessionPath);
      } else {
        deletable.push(sessionPath);
      }
    }

    if (deletable.length === 0) {
      vscode.window.showWarningMessage(
        "Cannot delete: all selected sessions are streaming. Stop the run(s) first.",
      );
      return;
    }

    const countMsg =
      deletable.length === 1
        ? "Delete this session? This cannot be undone."
        : `Delete ${deletable.length} sessions? This cannot be undone.`;
    const confirmMsg =
      streamingSkipped.length > 0
        ? `${countMsg} (${streamingSkipped.length} skipped: streaming)`
        : countMsg;
    const confirm = await vscode.window.showWarningMessage(confirmMsg, { modal: true }, "Delete");
    if (confirm !== "Delete") return;

    for (const sessionPath of deletable) {
      await this.deleteOneSession(sessionPath);
    }
  }

  /** Delete a single session file: resolve id for GC → teardown → prune → unlink → notify. */
  private async deleteOneSession(sessionPath: string): Promise<void> {
    const openTab = this.host.findOpenTabByPath(sessionPath);

    // Resolve the session id for checkpoint GC (D3). Open tab → tab.sessionId;
    // otherwise read it from the file via SessionManager — only worth the I/O
    // when checkpoints actually exist for this workspace.
    let sessionId = openTab?.sessionId;
    if (!sessionId && this.checkpointManager.getCheckpoints().length > 0) {
      try {
        const cwd = resolveWorkspaceCwd(this.host.sessionCwd);
        sessionId = SessionManager.open(sessionPath, undefined, cwd).getSessionId();
      } catch {
        /* file unreadable / already gone — skip checkpoint GC */
      }
    }

    // F4: teardown (abort/unsubscribe/registry/tab removal + empty→newSession)
    // BEFORE unlink, routed through the single teardownTab authority (D1). For an
    // unopened session there is no tab to tear down.
    if (openTab) {
      await this.host.teardownTab(openTab.sessionId);
    }

    // D3: GC the deleted session's checkpoint refs (refs/pi-checkpoints/<id>).
    if (sessionId) {
      this.checkpointManager.pruneCheckpointsForSession(sessionId);
    }

    // F5: unlink is best-effort / idempotent — an already-deleted file is not an
    // error. Tab consistency (handled above) and the session_deleted notice must
    // fire regardless of unlink success.
    try {
      const fs = await import("node:fs");
      await fs.promises.unlink(sessionPath);
    } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      if (code !== "ENOENT") {
        vscode.window.showWarningMessage(
          `Delete: could not remove session file (${e instanceof Error ? e.message : String(e)})`,
        );
      }
    }

    this.notifySessionDeleted(sessionPath);
  }

  /** Tell the open dashboard to drop the row of `sessionPath`. No-op when the panel is closed. */
  private notifySessionDeleted(sessionPath: string): void {
    this.dashboardPanel?.webview.postMessage({
      kind: "session_deleted",
      sessionPath,
    } satisfies SessionDashboardViewMsg);
  }

  private async dashboardFork(sessionPath: string, entryId: string): Promise<void> {
    if (!this.host.hasSessionServices) return;
    if (this.host.isSessionBusy(this.host.activeSession)) {
      vscode.window.showWarningMessage("Cannot fork while streaming is in progress.");
      return;
    }
    // Open the target session, make it active, then fork it services-direct into a
    // new tab (forkActiveSession branches this.session and registers the result). If
    // the session is already open in a tab, activate the live registry session instead
    // of calling openSessionFromPath, which would create a second AgentSession for the
    // same file (orphan — investigation §B-2).
    const openTab = this.host.findOpenTabByPath(sessionPath);
    const liveEntry = openTab ? this.host.sessionRegistry.get(openTab.sessionId) : undefined;
    if (liveEntry) {
      this.host.activateSession(liveEntry.session);
    } else {
      const target = await this.host.openSessionFromPath(sessionPath);
      if (!target) return;
      this.host.activateSession(target);
    }
    const forked = await this.host.forkActiveSession(entryId);
    if (!forked) return;
    this.repaintSession(forked.sessionId);
    this.host.pushTabs();
    vscode.commands.executeCommand("pi-studio.open");
  }

  private async dashboardDiff(checkpointIds: string[]): Promise<void> {
    if (checkpointIds.length === 0) return;
    // Show diff for the first checkpoint (same as checkpoint menu flow)
    await this.checkpointManager.showCheckpointDiff(checkpointIds[0]!);
  }

  private async dashboardSummarize(sessionPath: string, targetLeafId: string): Promise<void> {
    if (!this.host.hasSessionServices) return;
    try {
      // Resolve the target SessionManager WITHOUT swapping the active session. If
      // the session is open in a tab, reuse its live SessionManager so the summary
      // write lands on the in-memory session and stays visible immediately;
      // otherwise open a standalone manager for the file (D1). No switch means
      // `session_before_switch` never fires and no input-lock is needed.
      let sm: SessionManager | undefined;
      const openTab = this.host.findOpenTabByPath(sessionPath);
      if (openTab) {
        const entry = this.host.sessionRegistry.get(openTab.sessionId);
        // Summarizing an open session's LIVE SessionManager appends a branch_summary
        // into it. If that session is mid-stream, the concurrent appends race the
        // summary's temporary leaf move (F2); refuse instead, mirroring dashboardFork's
        // streaming guard.
        if (entry?.session.isStreaming) {
          vscode.window.showWarningMessage(
            "Cannot summarize while the target session is streaming.",
          );
          return;
        }
        sm = entry?.session.sessionManager;
      }
      if (!sm) {
        const cwd = resolveWorkspaceCwd(this.host.sessionCwd);
        // A deleted / corrupt session file makes SessionManager.open throw. Surface it
        // as a warning (F1) rather than letting the rejection escape to the untracked
        // onDidReceiveMessage promise. The finally below still refreshes the tree.
        try {
          sm = SessionManager.open(sessionPath, undefined, cwd);
        } catch (e) {
          vscode.window.showWarningMessage(
            `Summarize failed: ${e instanceof Error ? e.message : String(e)}`,
          );
          return;
        }
      }
      const targetSm = sm;
      // Run inside a Notification progress so the user gets visible feedback in any
      // panel (the dashboard webview has no progress UI of its own). The outcome
      // returned by summarizeBranch drives the result notification.
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Summarizing branch…",
          cancellable: true,
        },
        async (_progress, token) => {
          token.onCancellationRequested(() => this.host.abortSummarize());
          let outcome: SummarizeOutcome;
          try {
            outcome = await this.host.summarizeBranch(targetSm, targetLeafId);
          } catch (e) {
            outcome = { status: "error", message: e instanceof Error ? e.message : String(e) };
          }

          // Panel-agnostic feedback for every outcome (no-op, success, error, cancel).
          switch (outcome.status) {
            case "summarized":
              vscode.window.showInformationMessage("Branch summarized.");
              break;
            case "empty":
              vscode.window.showInformationMessage(
                outcome.message ?? "Nothing to summarize: this node is not on a divergent branch.",
              );
              break;
            case "error":
              vscode.window.showWarningMessage(
                `Summarize failed: ${outcome.message ?? "unknown error"}`,
              );
              break;
            case "cancelled":
              // Silent: user-initiated abort needs no notification.
              break;
          }
        },
      );
    } finally {
      // Refresh the dashboard tree so the node's "…" button resets on every path
      // (no-op, success, error, cancelled).
      await this.expandSessionTree(sessionPath);
    }
  }

  private async dashboardLabel(
    sessionPath: string,
    entryId: string,
    label: string | undefined,
  ): Promise<void> {
    // If the target session is the active session, use its sessionManager directly
    // so the chat panel's OverlayTree sees the change immediately.
    const activeTab = this.host.openTabs.find((t) => t.sessionId === this.host.activeSessionId);
    if (activeTab && activeTab.sessionPath === sessionPath) {
      const sm = this.host.activeSession?.sessionManager;
      if (sm) {
        sm.appendLabelChange(entryId, label);
        this.host.postEvent({ to: "session", sessionId: activeTab.sessionId }, {
          kind: "tree_label_updated",
          entryId,
          label,
          sessionId: activeTab.sessionId,
        } as any);
        return;
      }
    }

    // An open tab that is not the active one still has a live SessionManager in the
    // registry. Write through it so its in-memory tree (labels, leaf) stays in step with
    // the file; a standalone instance would append behind its back. The tab may have no
    // surface, so address it with sessionIfShown.
    const openTab = this.host.findOpenTabByPath(sessionPath);
    const liveSm = openTab
      ? this.host.sessionRegistry.get(openTab.sessionId)?.session.sessionManager
      : undefined;
    if (openTab && liveSm) {
      try {
        liveSm.appendLabelChange(entryId, label);
      } catch (e) {
        vscode.window.showWarningMessage(
          `Label update failed: ${e instanceof Error ? e.message : String(e)}`,
        );
        return;
      }
      this.host.postEvent({ to: "sessionIfShown", sessionId: openTab.sessionId }, {
        kind: "tree_label_updated",
        entryId,
        label,
        sessionId: openTab.sessionId,
      } as any);
      return;
    }

    // No live SessionManager for this file: open a standalone one
    const cwd = resolveWorkspaceCwd(this.host.sessionCwd);
    try {
      const sm = SessionManager.open(sessionPath, undefined, cwd);
      sm.appendLabelChange(entryId, label);
    } catch (e) {
      vscode.window.showWarningMessage(
        `Label update failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}
