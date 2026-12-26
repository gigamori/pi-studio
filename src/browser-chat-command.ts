// browser-chat-command.ts — the VS Code command ids of "Open in Browser" and what the open command
// takes. A leaf module: the chat panel provider calls the command (the toolbar button), and
// BrowserChat serves it, so neither can import the other for these.

/** `Pi: Browser Access: Open This Chat in Browser`. */
export const OPEN_CHAT_IN_BROWSER_COMMAND = "pi-studio.openChatInBrowser";

/** `Pi: Browser Access: Stop Power Access in This Window`. */
export const STOP_BROWSER_CHAT_COMMAND = "pi-studio.stopBrowserChat";

/** `Pi: Browser Access: Copy Power Access URL`. */
export const COPY_POWER_ACCESS_URL_COMMAND = "pi-studio.copyPowerAccessUrl";

/** `Pi: Browser Access: Reset Power Access`. */
export const RESET_POWER_ACCESS_COMMAND = "pi-studio.resetPowerAccess";

/** The argument of the open command; without one it opens the active face's session. */
export interface OpenChatInBrowserArgs {
  /** The session to open. */
  readonly sessionId?: string;
  /** False returns the URL without opening it (a test cannot use a URL the system browser took). */
  readonly open?: boolean;
}
