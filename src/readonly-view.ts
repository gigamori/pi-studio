/**
 * Read-only documents for text the user reads and does not edit: the debug information, the
 * details of a package update.
 *
 * A `TextDocumentContentProvider` of the `pi-studio-view` scheme, so VS Code refuses edits and asks
 * nothing when the tab is closed. The text is held per URI until VS Code drops the document.
 *
 *   pi-studio-view:/<serial>/<title>?v=<token>
 *
 * VS Code keeps a document it still holds and does not ask the provider again, so a URI is never
 * used twice: the serial counts up within one provider, the token tells the providers of two
 * activations apart.
 */

import { randomUUID } from "node:crypto";
import * as vscode from "vscode";

export const READONLY_VIEW_SCHEME = "pi-studio-view";

const UNAVAILABLE = "This view is no longer available. Run the command again.";

/** Open `body` as a read-only document named `title`. */
export type OpenReadonlyView = (title: string, body: string) => Promise<void>;

/** The URI of a read-only document named `title` holding `body`, for the caller to show. */
export type ReadonlyViewUri = (title: string, body: string) => vscode.Uri;

export interface ReadonlyViewsOptions {
  /** Whether a chat editor tab is the active editor, which the new document must not cover. */
  isChatEditorActive(): boolean;
}

export class ReadonlyViews implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly bodies = new Map<string, string>();
  private readonly token = randomUUID();
  private serial = 0;
  private readonly closeSubscription: vscode.Disposable;

  constructor(private readonly options: ReadonlyViewsOptions) {
    this.closeSubscription = vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === READONLY_VIEW_SCHEME) this.bodies.delete(doc.uri.toString());
    });
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.bodies.get(uri.toString()) ?? UNAVAILABLE;
  }

  /**
   * A new URI whose document holds `body`, without showing it: for a caller that shows it its own
   * way (the left side of `vscode.diff`). The text is dropped when VS Code closes the document.
   */
  readonly uri: ReadonlyViewUri = (title, body) => {
    this.serial += 1;
    const uri = vscode.Uri.from({
      scheme: READONLY_VIEW_SCHEME,
      path: `/${this.serial}/${title}`,
      query: new URLSearchParams({ v: this.token }).toString(),
    });
    this.bodies.set(uri.toString(), body);
    return uri;
  };

  /**
   * Open `body` as a preview tab that leaves the focus where it was: beside the chat when a chat
   * editor tab is the active editor, in the active group otherwise.
   */
  readonly open: OpenReadonlyView = async (title, body) => {
    const uri = this.uri(title, body);
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, {
      preview: true,
      preserveFocus: true,
      viewColumn: this.options.isChatEditorActive()
        ? vscode.ViewColumn.Beside
        : vscode.ViewColumn.Active,
    });
  };

  dispose(): void {
    this.closeSubscription.dispose();
  }
}
