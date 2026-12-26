import * as vscode from "vscode";

/** Name that shows in the VS Code Output panel's channel dropdown. */
export const UNDELIVERED_FAULT_CHANNEL = "Pi Errors";

const SHOW_LOG_ACTION = "Show Log";
const TOAST_TEXT = "Pi: a session with no open view reported an error.";

/**
 * Builds the receptacle for faults `deliver` could not address. The channel gets
 * every fault, in order, with nothing dropped; the toast is capped at one visible
 * notification at a time — a burst of faults appends to the channel but does not
 * stack toasts, since the channel already holds everything the toast would repeat.
 * The channel's lifetime belongs to the caller (extension.ts).
 */
export function createUndeliveredFaultSink(
  channel: vscode.OutputChannel,
): (sessionId: string, error: string) => void {
  let toastOpen = false;

  return (sessionId, error) => {
    channel.appendLine(`[${new Date().toISOString()}] ${sessionId}: ${error}`);

    if (toastOpen) return;
    toastOpen = true;
    void vscode.window.showErrorMessage(TOAST_TEXT, SHOW_LOG_ACTION).then(
      (choice) => {
        toastOpen = false;
        if (choice === SHOW_LOG_ACTION) channel.show(true);
      },
      () => {
        toastOpen = false;
      },
    );
  };
}
