/**
 * Write the chat input in a VS Code editor, like the pi CLI's external editor (`Ctrl+G`) but
 * without a terminal or a spawned process: `compose()` opens the input's text as an untitled
 * markdown document, and `useContent()` puts the document's text back into the chat's input,
 * replacing what is there. Closing the document without running `useContent()` leaves the input
 * as it was.
 */

import * as vscode from "vscode";

/** How long `compose()` waits for the chat to hand over its input. */
export const DRAFT_REQUEST_TIMEOUT_MS = 3000;

/** What the module needs from the chat panel. Surfaces are named by their ids. */
export interface ComposeHost {
  /** The chat the user is looking at, if one is open. */
  activeSurfaceId(): string | undefined;
  surfaceExists(surfaceId: string): boolean;
  /** The session a chat shows right now. */
  displayedSessionId(surfaceId: string): string | undefined;
  /** Ask a chat for its input text; the answer must come back through `receiveDraft`. */
  requestDraft(surfaceId: string, requestId: string): void;
  /** Replace the input text of a chat. */
  injectReplace(surfaceId: string, text: string): void;
  focusChat(): void;
}

interface Draft {
  document: vscode.TextDocument;
  surfaceId: string;
  sessionId: string | undefined;
}

export class ComposeInEditor {
  private readonly pending = new Map<string, (text: string) => void>();
  private seq = 0;
  private draft: Draft | undefined;

  constructor(private readonly host: ComposeHost) {}

  /** `Pi: Compose in Editor`. */
  async compose(): Promise<void> {
    const surfaceId = this.host.activeSurfaceId();
    if (surfaceId === undefined) {
      void vscode.window.showInformationMessage("Open the Pi chat first, then compose its input.");
      return;
    }
    const text = await this.askForDraft(surfaceId);
    if (text === undefined) {
      void vscode.window.showWarningMessage("The Pi chat did not hand over its input. Try again.");
      return;
    }
    const document = await vscode.workspace.openTextDocument({
      content: text,
      language: "markdown",
    });
    this.draft = { document, surfaceId, sessionId: this.host.displayedSessionId(surfaceId) };
    await vscode.window.showTextDocument(document, {
      viewColumn: vscode.ViewColumn.Beside,
      preview: false,
    });
    vscode.window.setStatusBarMessage(
      'Pi: edit the draft, then run "Pi: Use Editor Content as Prompt".',
      8000,
    );
  }

  /** `Pi: Use Editor Content as Prompt`. */
  async useContent(): Promise<void> {
    const draft = this.draft;
    if (!draft || draft.document.isClosed) {
      void vscode.window.showInformationMessage(
        'No draft is open. Run "Pi: Compose in Editor" first.',
      );
      return;
    }
    const surfaceId = this.host.surfaceExists(draft.surfaceId)
      ? draft.surfaceId
      : this.host.activeSurfaceId();
    if (surfaceId === undefined) {
      void vscode.window.showInformationMessage("Open the Pi chat first, then use the draft.");
      return;
    }
    if (this.host.displayedSessionId(surfaceId) !== draft.sessionId) {
      void vscode.window.showWarningMessage(
        "The Pi chat now shows another session, so the draft was not inserted. Switch back to the session it came from.",
      );
      return;
    }
    this.host.injectReplace(surfaceId, draft.document.getText());
    this.host.focusChat();
  }

  /** The chat's answer to `requestDraft`. An answer nobody is waiting for is dropped. */
  receiveDraft(requestId: string, text: string): void {
    const resolve = this.pending.get(requestId);
    if (resolve) resolve(text);
  }

  private askForDraft(surfaceId: string): Promise<string | undefined> {
    const requestId = `compose-${++this.seq}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        resolve(undefined);
      }, DRAFT_REQUEST_TIMEOUT_MS);
      this.pending.set(requestId, (text) => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        resolve(text);
      });
      this.host.requestDraft(surfaceId, requestId);
    });
  }
}
