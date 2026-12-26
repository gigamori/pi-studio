// close-codes.ts — the WebSocket close codes the browser page and the hosts agree on. The page
// shows a banner by code (page.ts `PageTexts`); each host says which of them it uses.

/** The page was replaced by a newer one: the web host keeps one tab. The page does not reconnect. */
export const CLOSE_REPLACED = 4001;

/** The server stopped (the extension's chat server, or the web host). */
export const CLOSE_SHUTDOWN = 4002;

/** The VS Code tab the page showed was closed. */
export const CLOSE_TAB_CLOSED = 4003;

/** The tab the page asked for is not open in VS Code (unknown, or restored but not loaded yet). */
export const CLOSE_TAB_NOT_OPEN = 4004;

/**
 * Power access was reset: the access key was made again. The page does not reconnect; the user
 * opens the Power access URL again.
 */
export const CLOSE_ACCESS_RESET = 4005;

/**
 * Restricted access: the page has to come through the front again (its time ran out, or the front
 * proof changed). The page asks at once; when the front or the server refuses, it says the member
 * has to sign in again and stops.
 */
export const CLOSE_REAUTH = 4006;

/**
 * Restricted access is restarting (the administrator restarted it, or reloaded the VS Code window).
 * The page comes back through the front once the server is up again.
 */
export const CLOSE_RESTART = 4007;

/**
 * Restricted access cannot write its audit now, so it takes no new connection. The page stops and
 * asks the member to tell the administrator; it may be opened again later.
 */
export const CLOSE_AUDIT_UNAVAILABLE = 4008;

/**
 * The page sent a message over the server's frame limit (server.ts, MAX_FRAME_BYTES), which the
 * WebSocket library closes with this standard code (Message Too Big). The page reloads as after
 * any lost connection; a Restricted access page says why first (page.ts).
 */
export const CLOSE_MESSAGE_TOO_BIG = 1009;
