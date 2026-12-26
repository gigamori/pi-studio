// vscode-platform.ts — the VS Code implementation of core/platform.ts.
//
// Importing this module registers it. The extension entry and chat-panel-provider import it,
// so a test that loads the provider gets it registered too. Every member looks `vscode` up
// when it is called, not when this module loads, so a test that replaces a `vscode` mock
// function still sees its replacement.

import * as vscode from "vscode";
import { currentOrigin, type OriginContext } from "./core/origin-context.ts";
import { registerPlatform, type NotifyLevel, type Platform } from "./core/platform.ts";

/**
 * Where work that a browser page started shows its notifications and questions, and delivers its
 * copies: on the page, not in the VS Code window the user may not be looking at. The chat provider
 * supplies it (this module cannot import the provider). A sink answers a notification or a question
 * only for a page that can still be answered; for anything else the platform shows it in VS Code, as
 * it always did. A copy is different: the PC's clipboard is never written for a page's work, so a
 * page that has gone drops its copy instead.
 */
export interface OriginUiSink {
  /** Show `text` on the page `origin` names. False when that page cannot be answered. */
  notify(origin: OriginContext, text: string): boolean;
  /** Ask on the page's session. Undefined when the page cannot be answered. */
  ask(
    origin: OriginContext,
    message: string,
    items: readonly string[],
  ): Promise<string | undefined> | undefined;
  /**
   * Hand `text`, copied by the work `origin` names, to the page for it to copy on its own device.
   * True: the work is a page's, and the PC's clipboard is left alone: the page got the text, or it
   * has gone and the text is dropped. False: not a page's work.
   */
  copy(origin: OriginContext, text: string): boolean;
}

let originUi: OriginUiSink | undefined;

/** Give the platform the place browser-started work shows its notifications; undefined removes it. */
export function bindOriginUi(sink: OriginUiSink | undefined): void {
  originUi = sink;
}

let boundContext: vscode.ExtensionContext | undefined;

/** Give the platform the paths that only the activation context knows. Called from `activate`. */
export function bindExtensionContext(context: vscode.ExtensionContext): void {
  boundContext = context;
}

function context(): vscode.ExtensionContext {
  if (!boundContext) {
    throw new Error("pi-studio platform: the extension context is not bound yet");
  }
  return boundContext;
}

function show(level: NotifyLevel) {
  switch (level) {
    case "info":
      return vscode.window.showInformationMessage;
    case "warning":
      return vscode.window.showWarningMessage;
    case "error":
      return vscode.window.showErrorMessage;
  }
}

export const vscodePlatform: Platform = {
  config: {
    getConfiguration: (section) => vscode.workspace.getConfiguration(section),
  },
  workspace: {
    folders: () =>
      (vscode.workspace.workspaceFolders ?? []).map((f) => ({
        name: f.name,
        fsPath: f.uri.fsPath,
      })),
    readFile: (fsPath) => Promise.resolve(vscode.workspace.fs.readFile(vscode.Uri.file(fsPath))),
  },
  ui: {
    notify: (level, message) => {
      const origin = currentOrigin();
      if (origin && originUi?.notify(origin, message)) return;
      void show(level)(message);
    },
    ask: (level, message, options, items) => {
      // Only a modal question: it blocks the work that asked and wants an answer where the user is.
      // A notification with buttons that can be left alone stays in VS Code.
      const origin = options.modal ? currentOrigin() : undefined;
      const asked = origin ? originUi?.ask(origin, message, items) : undefined;
      if (asked) return asked;
      return Promise.resolve(show(level)(message, { modal: options.modal }, ...items));
    },
    setStatusMessage: (text, timeoutMs) => {
      vscode.window.setStatusBarMessage(text, timeoutMs);
    },
    withProgress: (title, task) =>
      Promise.resolve(
        vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title, cancellable: true },
          (_progress, token) => {
            const abort = new AbortController();
            token.onCancellationRequested(() => abort.abort());
            return task(abort.signal);
          },
        ),
      ),
    showSaveDialog: async (options) => {
      const target = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(options.defaultPath),
        filters: options.filters,
        saveLabel: options.saveLabel,
      });
      return target?.fsPath;
    },
  },
  env: {
    clipboardWrite: (text) => {
      const origin = currentOrigin();
      if (origin && originUi?.copy(origin, text)) return Promise.resolve(false);
      return Promise.resolve(vscode.env.clipboard.writeText(text));
    },
    openExternal: async (url) => {
      await vscode.env.openExternal(vscode.Uri.parse(url));
    },
    // The extension record first, as bundledToolingRoots has always looked it up; it is the same
    // directory as the activation context's, which covers the case of no record.
    get extensionPath() {
      const record = vscode.extensions?.getExtension?.("gigamori.pi-studio");
      return record?.extensionUri?.fsPath || context().extensionUri.fsPath;
    },
    get globalStoragePath() {
      return context().globalStorageUri.fsPath;
    },
  },
  commands: {
    execute: (id, ...args) => Promise.resolve(vscode.commands.executeCommand(id, ...args)),
  },
};

registerPlatform(vscodePlatform);
