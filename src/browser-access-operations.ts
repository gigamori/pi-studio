// browser-access-operations.ts — the `/browser` operations and the commands of Browser Access in
// VS Code: Power access goes to BrowserChat, Restricted access to RestrictedAccess (its child
// process). It also keeps the record that tells a window reload from a new window (a file in the
// extension's workspace storage), and shows the child's notices.

import * as path from "node:path";
import * as vscode from "vscode";
import { readBuildId } from "./build-id.ts";
import type { BrowserChat } from "./browser-chat.ts";
import { parseBrowserOperation, type BrowserOperation } from "./browser-operation.ts";
import {
  claudeAgentSdkReady,
  claudeAgentSdkSource,
  onClaudeAgentSdkReady,
} from "./claude-agent-sdk/source.ts";
import type { SurfaceId } from "./webview/protocol.ts";
import { resolvePiSessionDirs } from "./kanban/kanban-data-provider.ts";
import {
  RELOAD_WINDOW_MS,
  RestrictedAccess,
  SHARE_VSCODE_HISTORY_SETTING,
  auditStateText,
  clearReloadRecord,
  manifestSettingKeys,
  reloadDecision,
  restrictedWindowProblem,
  settingsSnapshotOf,
  takeReloadRecord,
  writeReloadRecord,
  type StartCause,
} from "./restricted-access.ts";
import { readFrontSecret, workspaceIdOf } from "./web-host-directory.ts";
import type { SettingsSnapshot } from "./web-host-ipc.ts";

/** The output channel of Browser Access. */
export const BROWSER_ACCESS_CHANNEL = "Pi: Browser Access";

export interface BrowserAccessOperationsOptions {
  readonly context: vscode.ExtensionContext;
  readonly browserChat: BrowserChat;
  readonly agentDir: string;
  /** The configured session directory of the chat (`ChatCore.getConfiguredSessionDir`). */
  readonly sessionDir: () => string | undefined;
  /** Show a text on a page (the `/browser` status for a page of Power access). */
  readonly noticeToFace: (origin: SurfaceId, text: string) => void;
}

export class BrowserAccessOperations implements vscode.Disposable {
  private readonly output: vscode.OutputChannel;
  readonly restricted: RestrictedAccess;
  private readonly keys: string[];
  private readonly subscriptions: vscode.Disposable[] = [];
  private lastShared: boolean | undefined;

  constructor(private readonly options: BrowserAccessOperationsOptions) {
    const { context } = options;
    this.output = vscode.window.createOutputChannel(BROWSER_ACCESS_CHANNEL);
    this.keys = manifestSettingKeys(context.extension.packageJSON);
    const extensionPath = context.extensionUri.fsPath;
    this.restricted = new RestrictedAccess({
      execPath: process.execPath,
      env: process.env,
      extensionPath,
      agentDir: options.agentDir,
      buildId: () => readBuildId(path.join(extensionPath, "dist")),
      frontSecret: () => readFrontSecret(options.agentDir),
      claudeAgentSdk: {
        version: () => claudeAgentSdkSource()?.version,
        ready: claudeAgentSdkReady,
        onReady: onClaudeAgentSdkReady,
      },
      output: (line) => this.output.appendLine(line),
      notify: (level, message) => {
        if (level === "error") void vscode.window.showErrorMessage(message);
        else if (level === "warning") void vscode.window.showWarningMessage(message);
        else void vscode.window.showInformationMessage(message);
      },
    });
    this.subscriptions.push(
      this.output,
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (!event.affectsConfiguration("pi")) return;
        const snapshot = this.snapshot();
        this.restricted.sendConfig(snapshot);
        const shared = snapshot[SHARE_VSCODE_HISTORY_SETTING]?.workspaceValue === true;
        if (this.restricted.active && shared !== this.lastShared) {
          this.restricted.recordSharing(shared);
        }
        this.lastShared = shared;
      }),
    );
  }

  /** The `pi.*` settings as `inspect` reports them, for the child. */
  private snapshot(): SettingsSnapshot {
    const config = vscode.workspace.getConfiguration();
    return settingsSnapshotOf(this.keys, (key) => config.inspect(key));
  }

  private folder(): vscode.WorkspaceFolder | undefined {
    const folders = vscode.workspace.workspaceFolders ?? [];
    return folders.length === 1 ? folders[0] : undefined;
  }

  /** Where the reload record lives: this workspace's storage of the extension, in the profile. */
  private reloadRecordDir(): string | undefined {
    return this.options.context.storageUri?.fsPath;
  }

  /** Start Restricted access; says why when it does not. */
  async startRestricted(cause: StartCause = "on"): Promise<boolean> {
    const entry = this.options.browserChat.restrictedAccessEntry();
    const problem = restrictedWindowProblem({
      folders: vscode.workspace.workspaceFolders?.length ?? 0,
      workspaceFile: vscode.workspace.workspaceFile !== undefined,
      remote: vscode.env.remoteName !== undefined,
      origins: entry.origins,
      portConflict: entry.portConflict,
    });
    if (this.restricted.active) {
      void vscode.window.showInformationMessage(
        "Restricted access is already running in this window.",
      );
      return false;
    }
    const folder = this.folder();
    if (problem || !folder) {
      void vscode.window.showWarningMessage(problem ?? "Restricted access needs one folder.");
      return false;
    }
    const settings = this.snapshot();
    this.lastShared = settings[SHARE_VSCODE_HISTORY_SETTING]?.workspaceValue === true;
    const folderPath = folder.uri.fsPath;
    this.output.appendLine(`Starting Restricted access for ${folderPath} (${cause}).`);
    const reason = await this.restricted.start({
      folder: folderPath,
      name: folder.name,
      settings,
      vscodeSessionDirs: resolvePiSessionDirs(folderPath, undefined, this.options.sessionDir()),
      lastPort: this.options.context.workspaceState.get<number>(LAST_PORT_KEY),
      cause,
    });
    if (reason !== undefined) {
      const text =
        cause === "reload"
          ? `Restricted access did not start again after the window was reloaded: ${reason}`
          : `Restricted access did not start: ${reason}`;
      this.output.appendLine(text);
      void vscode.window.showErrorMessage(text);
      return false;
    }
    const ready = this.restricted.current.ready;
    if (ready) await this.options.context.workspaceState.update(LAST_PORT_KEY, ready.port);
    void vscode.window.showInformationMessage(
      cause === "reload"
        ? `Restricted access started again after the window was reloaded (port ${ready?.port}). It also starts again when the window was closed and this folder is opened within ${RELOAD_WINDOW_MS / 1000} seconds.`
        : `Restricted access is running (port ${ready?.port}).`,
    );
    return true;
  }

  async stopRestricted(): Promise<void> {
    const dir = this.reloadRecordDir();
    if (dir) clearReloadRecord(dir);
    await this.restricted.stop("off");
    this.output.appendLine("Restricted access stopped.");
  }

  async restartRestricted(): Promise<void> {
    await this.restricted.stop("restart");
    await this.startRestricted("restart");
  }

  /** Copy `<origin>/?w=<workspace id>`; the origin is picked when there are several. */
  async copyRestrictedUrl(): Promise<void> {
    const { origins } = this.options.browserChat.restrictedAccessEntry();
    const folder = this.folder();
    if (origins.length === 0 || !folder) {
      void vscode.window.showWarningMessage(
        'Restricted access has no URL here: it needs one folder and an origin in "pi.browserAccess.restricted.origins".',
      );
      return;
    }
    const origin =
      origins.length === 1
        ? origins[0]
        : await vscode.window.showQuickPick([...origins], {
            placeHolder: "The members' entry to copy the URL of",
          });
    if (!origin) return;
    let workspaceId = this.restricted.current.workspaceId;
    if (!workspaceId) {
      workspaceId = workspaceIdOf(folder.uri.fsPath);
    }
    await vscode.env.clipboard.writeText(`${origin}/?w=${workspaceId}`);
    void vscode.window.showInformationMessage(
      "Copied the Restricted access URL of this workspace.",
    );
  }

  /** The status of both kinds of Browser Access, as lines. */
  statusLines(): string[] {
    const power = this.options.browserChat.powerAccessStatus();
    const r = this.restricted.current;
    const lines = [
      `Power access: ${power.enabled ? "enabled" : "off"}${power.port !== undefined ? `, port ${power.port}` : ""}${power.origins.length > 0 ? `, ${power.origins.join(", ")}` : ""}`,
      `Restricted access: ${r.state}`,
    ];
    const folder = this.folder();
    if (folder) {
      lines.push(`  Workspace: ${folder.uri.fsPath}${r.workspaceId ? ` (${r.workspaceId})` : ""}`);
    }
    if (r.ready) lines.push(`  Port: ${r.ready.port}`);
    if (r.status) {
      lines.push(
        `  Connections: ${r.status.connections}, members: ${r.status.users}, sessions loaded: ${r.status.sessions}, running: ${r.status.running}`,
      );
    }
    const shared = this.snapshot()[SHARE_VSCODE_HISTORY_SETTING]?.workspaceValue === true;
    lines.push(`  VS Code history shared: ${shared ? "yes" : "no"}`);
    if (r.auditDir) lines.push(`  Audit: ${r.auditDir} (${auditStateText(r.status?.audit)})`);
    for (const notice of r.notices) lines.push(`  Notice: ${notice}`);
    if (r.lastError) lines.push(`  Last failure: ${r.lastError}`);
    return lines;
  }

  /** Show the status in the output channel. */
  showStatus(): void {
    this.output.appendLine("Browser Access status:");
    for (const line of this.statusLines()) this.output.appendLine(line);
    this.output.show(true);
  }

  /** `/browser [<words>]` from a face of VS Code or a page of Power access. */
  async run(
    words: string | undefined,
    origin: SurfaceId,
    face: "local" | "browser",
  ): Promise<void> {
    const operation = parseBrowserOperation(words);
    if (operation === undefined) {
      const text = `Unknown /browser operation: ${words ?? ""}. Use /browser for the menu.`;
      if (face === "browser") this.options.noticeToFace(origin, text);
      else void vscode.window.showWarningMessage(text);
      return;
    }
    if (operation === "menu") {
      if (face === "browser") {
        this.options.noticeToFace(origin, this.statusLines().join("\n"));
        return;
      }
      const picked = await vscode.window.showQuickPick(
        [
          ...this.statusLines().map((label) => ({ label, operation: undefined })),
          { label: "", kind: vscode.QuickPickItemKind.Separator, operation: undefined },
          ...MENU_ITEMS,
        ],
        { placeHolder: "Browser Access" },
      );
      if (picked?.operation) await this.runOperation(picked.operation, origin);
      return;
    }
    await this.runOperation(operation, origin);
  }

  private async runOperation(operation: BrowserOperation, _origin: SurfaceId): Promise<void> {
    const chat = this.options.browserChat;
    switch (operation) {
      case "menu":
        this.showStatus();
        return;
      case "open":
        await chat.open();
        return;
      case "power url":
        await chat.copyPowerAccessUrl();
        return;
      case "power reset":
        await chat.resetPowerAccess();
        return;
      case "power stop":
        await chat.stop();
        return;
      case "restricted on":
        await this.startRestricted("on");
        return;
      case "restricted off":
        await this.stopRestricted();
        return;
      case "restricted restart":
        await this.restartRestricted();
        return;
      case "restricted url":
        await this.copyRestrictedUrl();
        return;
    }
  }

  /**
   * At activation: take the reload record (it is always removed) and start again, with every check
   * of a start, when deactivate stopped a running Restricted access within RELOAD_WINDOW_MS.
   */
  async resumeAfterReload(): Promise<void> {
    const dir = this.reloadRecordDir();
    if (!dir) return;
    if (reloadDecision(takeReloadRecord(dir), Date.now()) === "restart") {
      await this.startRestricted("reload");
    }
  }

  /**
   * At deactivate: stop the child for `exit`, which closes its pages with the restart code (a reload
   * and a closed window cannot be told apart here), and, when it was running, write the stop time
   * for the reload check.
   */
  async deactivate(): Promise<void> {
    const running = this.restricted.current.state === "running";
    // The stop is sent first: an extension host that is ending may never finish an asynchronous
    // step, and the child then ends with it, its pages dropped instead of closed.
    const stopped = this.restricted.stop("exit");
    const dir = this.reloadRecordDir();
    if (running && dir) {
      try {
        writeReloadRecord(dir, Date.now());
      } catch (error) {
        this.output.appendLine(
          `The reload record cannot be written (${(error as NodeJS.ErrnoException).code ?? "error"}); Restricted access stays off after the reload.`,
        );
      }
    }
    await stopped;
  }

  dispose(): void {
    for (const d of this.subscriptions) d.dispose();
  }
}

/** The workspace state key of the port the last Restricted access server had. */
const LAST_PORT_KEY = "pi-studio.browserAccess.restrictedLastPort";

const MENU_ITEMS: ReadonlyArray<{ label: string; operation: BrowserOperation }> = [
  { label: "Open This Chat in Browser", operation: "open" },
  { label: "Copy Power Access URL", operation: "power url" },
  { label: "Reset Power Access", operation: "power reset" },
  { label: "Stop Power Access in This Window", operation: "power stop" },
  { label: "Start Restricted Access", operation: "restricted on" },
  { label: "Stop Restricted Access", operation: "restricted off" },
  { label: "Restart Restricted Access", operation: "restricted restart" },
  { label: "Copy Restricted Access URL", operation: "restricted url" },
];
