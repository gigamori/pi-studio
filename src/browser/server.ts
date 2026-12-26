// server.ts — the HTTP and WebSocket server that serves the chat to a browser on this PC. The
// extension host runs one for "Open in Browser", and the separate web host runs one of its own;
// both use this file and differ in the options (layout and page texts) only.
//
// Local only, no accounts. What stands between the chat and other pages or users:
//   - it listens on 127.0.0.1 only;
//   - every request must carry Host 127.0.0.1:<port> or localhost:<port> (DNS rebinding), or the
//     host of one of the origins a reverse proxy serves the pages at (`proxyOrigins`, which the
//     host lists by name); the route the Host names decides the Origin a socket must bring and the
//     page's connect-src;
//   - a one-time URL's token works once, within its lifetime, and is swapped for the server's
//     connection key: the redirect carries the key in the fragment, which the browser sends to no
//     server, and the page keeps it in its sessionStorage, which is this origin's (port included);
//   - the WebSocket upgrade needs that key (as the subprotocol "pi.<key>") and an exact Origin.
//     No cookie: cookies are not kept apart by port, so another local server opened in the same
//     browser would receive one and could replay it from outside the browser;
//   - the page's own origin field is never trusted (the host stamps each message).
// The page and its static files hold no secret and are served to anyone who passes the Host check.
// The static files are the only replies a browser may keep (ETag, no-cache; for good when the URL
// names the file's current version, as the pages' URLs do) and the only ones sent compressed; the
// pages and everything else are no-store and sent as they are.
//
// Layouts. "root": one chat page at "/" and one socket at "/ws" (the web host). "tabs": one page
// per VS Code tab at "/s/<tabId>" and a socket at "/ws?tab=<tabId>" (the extension). A token may
// name the tab it opens first; that decides where the redirect goes and nothing else: the key is
// one for the whole server, so it opens any tab's page.
//
// Prefix ("tabs" layout). Every path of a window's server is under "/p/<its port>" (the pages, the
// socket, the static files, "/ping", the one-time URLs, the window's API, the redirects), so a
// reverse proxy can serve every window at one origin by the path. Outside it are only the entry
// level paths, ENTRY_LEVEL_PATHS: "/" (the entry page, when the host passes `access`),
// "/favicon.ico", "/.pi-studio", which answers a fixed text without a key so that the proxy sends
// the entry level only to a server that is this one, and the entry API under "/.pi-studio/api/". A
// path without the prefix, or under another port's, is 404. The "root" layout has no prefix.
//
// Connections. Every 30 seconds the server pings each page and checks when it last heard from it (a
// pong or a message). A page silent for longer than `unresponsiveTimeoutMs` is cut at that check, and
// so is a page with more than 256 MiB of what was sent to it still waiting to go out. Each page's
// close is logged as one line with its reason (no key, URL or message text). A page that breaks the
// WebSocket protocol (a frame over 32 MiB, text that is not UTF-8) is closed by the library, which
// also raises an error on the socket: the server logs a warning with the library's error code, and
// that code follows `protocol-error` in the close line. A page that comes back to the front sends a
// probe frame; the server answers it with a reply frame at once, counts it as hearing from the page,
// and passes it to no listener of the host (page.ts, PAGE_PROBE_KIND).
//
// Window names ("tabs" layout). Each page names its browser window `pi-<port>-t-<tabId>` (page.ts),
// and the session list opens a chat in the window of that name: a chat that a browser tab already
// shows opens in that tab. The windowNamePrefix function below gives the `pi-<port>-` part.
//
// Power access ("tabs" layout, only when the host passes `access`; access.ts). The entry URL is
// "/#k=<access key>": the fragment reaches no server, and no secret is put in a query or a cookie.
// The entry page "/" holds no secret; its script sends the key in the body of a POST to
// "/.pi-studio/api/device" and keeps the device credential it gets back in the browser's
// localStorage (one per origin, port included). From then on every API request is a POST that
// carries the credential in the X-Pi-Device header and the route's exact Origin: "/.pi-studio/api/
// windows" (the windows that serve Power access, each a link to its session list) and, under the
// prefix, "api/sessions" (VS Code's tabs and a page of the workspace's other sessions) and
// "api/open" (a session, a new tab, or the tab a page showed, made ready now). "api/open" answers
// with a one-time URL of this server, which works once within 60 seconds. A GET changes nothing
// beyond using up a one-time URL. A credential a day old or more comes back issued again in the
// reply's X-Pi-Device header. The session list page is "/p/<port>/" (no one-time token).
//
// Reset. The host reads the access key at every request; the server also reads it at every HTTP
// request and every 30 seconds, and when it changed, drops the unused one-time URLs, makes a new
// connection key and closes every page with CLOSE_ACCESS_RESET.
//
// Restricted access ("tabs" layout, only when the host passes `restricted`, never with `access`;
// restricted.ts). The members come through a front (a reverse proxy) that authenticates them; no
// one-time URL, connection key or access key is used. The prefix is "/p/<port>/w/<workspace id>".
// The direct route (Host 127.0.0.1:<port> or localhost:<port>) answers only the health check
// (IDENTITY_PATH, RESTRICTED_IDENTITY_TEXT) and refuses everything else. Through the front, every
// HTTP request and upgrade needs the front proof (X-Pi-Front, compared in constant time with the
// value the host reads from its file), the member's id (X-Pi-User) and the workspaces the member
// may use (X-Pi-Workspaces), each of its exact form; an upgrade also needs the route's exact
// Origin. One of them missing refuses the request, and it is never served as on the direct route.
// The front takes out the X-Pi-* headers a client sent: the server only checks what it gets. "/" is
// the list of the workspaces the member may use and passes without this one among them; the health
// check passes too; every other path needs this workspace among them and the prefix, and a path
// without the prefix (another port's, or this port's with another workspace) is told to go to "/".
// The member is bound to the connection at the upgrade and passed to the acceptor; the page's own
// word is never asked. Each page is closed with CLOSE_REAUTH after the host's time, and every page
// when the front proof changes (read at every request and every 30 seconds); the page asks through
// the front at once and, refused, says to sign in again.
//
// Downloads (Restricted access). "<prefix>/files/<session id>?path=<path>" gives a file through the
// session the member shows (RestrictedRoute.download), after the same checks as every member
// request, a GET like the rest. A request whose Sec-Fetch-Site is there and is not `same-origin` is
// refused before the host is asked, so another site cannot make a download or its audit line. The
// host judges the request and names the file; the server opens it, gives it only when the opened
// file is still the one judged (its dev and ino), and only once the host recorded it. The reply is
// a download, never a page: attachment, application/octet-stream, nosniff, a sandbox CSP, no-store
// and a same-origin CORP. A refusal is a short page (403, 404).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import type { Duplex } from "node:stream";
import * as zlib from "node:zlib";
import { WebSocket, WebSocketServer } from "ws";
import { checkDeviceCredential, DEVICE_HEADER, issueDeviceCredential } from "./access.ts";
import { CLOSE_ACCESS_RESET, CLOSE_REAUTH, CLOSE_SHUTDOWN } from "./close-codes.ts";
import {
  directoryBodyHtml,
  getDownloadRefusedHtml,
  getNotServedHereHtml,
  getPowerAccessHtml,
  getRestrictedDirectoryHtml,
  getRestrictedSessionsHtml,
  getWebHtml,
  KEY_HEADER,
  KEY_PROTOCOL_PREFIX,
  newNonce,
  PAGE_PROBE_KIND,
  PAGE_PROBE_REPLY_KIND,
  SESSION_ID_PATTERN,
  START_PAGE_CSP,
  startGoneBodyHtml,
  startListBodyHtml,
  STATIC_FILES,
  TAB_ID_PATTERN,
  type PageTexts,
  type StaticFile,
  type StaticVersions,
  type StartList,
  type StartRow,
  type WindowMenu,
} from "./page.ts";
import {
  FRONT_HEADER,
  memberMayUse,
  parseMemberWorkspaces,
  RESTRICTED_IDENTITY_TEXT,
  USER_HEADER,
  USER_ID_PATTERN,
  WORKSPACE_ID_PATTERN,
  WORKSPACES_HEADER,
  type Member,
} from "./restricted.ts";

export type { StartList, StartRow };

const LISTEN_HOST = "127.0.0.1";
/** A frame carries one message; an image paste (submit_rich, base64) is the largest. */
const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const PING_INTERVAL_MS = 30_000;
/** How long a page may send nothing before it is cut, when the host sets no other (10 minutes). */
export const DEFAULT_UNRESPONSIVE_TIMEOUT_MS = 600_000;
/**
 * The shortest time a page may send nothing before it is cut. The check runs once per ping
 * interval, so a shorter time could cut a page that is answering.
 */
const MIN_UNRESPONSIVE_TIMEOUT_MS = 2 * PING_INTERVAL_MS;
/** A page is cut when more than this much of what was sent to it is still waiting to go out. */
const MAX_BUFFERED_BYTES = 256 * 1024 * 1024;
/** How long `close` lets the pages finish their closing handshake before it cuts them off. */
const CLOSE_GRACE_MS = 1_000;
/** A probe is a few bytes of JSON: a longer frame is not one, and is not parsed to find out. */
const MAX_PROBE_BYTES = 256;
const PROBE_REPLY = JSON.stringify({ kind: PAGE_PROBE_REPLY_KIND });

/**
 * The path outside the prefix that tells a reverse proxy this is a window's server ("tabs" layout),
 * and the fixed text it answers with. No key, no secret.
 */
export const IDENTITY_PATH = "/.pi-studio";
export const IDENTITY_TEXT = "pi-studio-open-in-browser";

/** The prefix of the entry level API (Power access): device registration and the windows. */
export const ENTRY_API_PREFIX = "/.pi-studio/api/";

/**
 * The paths of a window's server outside "/p/<port>" ("tabs" layout): exact paths, and the API
 * prefix (ending in "/"), under which every path is the entry level's.
 */
export const ENTRY_LEVEL_PATHS = ["/", "/favicon.ico", IDENTITY_PATH, ENTRY_API_PREFIX] as const;

/** How many one-time URLs that were not used yet a server keeps; the oldest goes first. */
export const MAX_UNUSED_URLS = 20;

/** How long a one-time URL the session list asks for works (Power access). Not a setting. */
export const ONE_TIME_URL_LIFETIME_MS = 60_000;

/** The largest body an API request may have. */
const MAX_API_BODY_BYTES = 4096;

/** How long a member's page stays connected when the host's time is not a positive number. */
const DEFAULT_REAUTH_MS = 900_000;
/** The longest time a timer takes (about 24.8 days): a longer one would fire at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** What a Restricted access page shows when the front or the server refuses it: it stops. */
const SIGN_IN_AGAIN = "Restricted access needs you to sign in again. Reload this page to sign in.";

/**
 * Restricted access: the path under the prefix that downloads take, "<prefix>/files/<session id>"
 * with the file in the `path` query (see the top of this file).
 */
export const RESTRICTED_FILES_PATH = "/files/";

/** What a refused download says, by status, when the host gives no text of its own. */
const DOWNLOAD_TEXTS: Readonly<Record<403 | 404 | 500, string>> = {
  403: "This file cannot be downloaded from this chat.",
  404: "This file was not found.",
  500: "The file could not be given. Try again later.",
};

/**
 * The `filename*` value of a Content-Disposition for `name` (RFC 8187: UTF-8, percent-encoded but
 * for the attr-chars). A name that is not well-formed UTF-16 is given as "download".
 */
export function contentDispositionFilename(name: string): string {
  let encoded: string;
  try {
    encoded = encodeURIComponent(name);
  } catch {
    encoded = "download";
  }
  return `UTF-8''${encoded.replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

/**
 * A static file as last read, with its ETag and the compressed copies made so far. The page loads
 * webview.js (about 5 MiB, minified) on every visit; a phone reaches it through a VPN or an SSH
 * forward, so the server sends it compressed and lets the browser keep it: for good under a URL that
 * names its current version (no round trip), otherwise no-cache + ETag (one round trip, 304 when
 * unchanged). Read again when the file's size or time changes (a rebuild while the server runs).
 */
interface StaticEntry {
  readonly size: number;
  readonly mtimeMs: number;
  readonly body: Buffer;
  /** The sha256 of the content (base64url): the ETag, and the `?v=` the pages put in the URL. */
  readonly version: string;
  readonly etag: string;
  br?: Buffer;
  gzip?: Buffer;
}

/**
 * brotli quality 5: the minified webview.js 4.84 MiB -> 1.04 MiB in about 0.06 s, made once per
 * file. Quality 11 gives 0.91 MiB but takes about 6 s.
 */
const BROTLI_QUALITY = 5;

/**
 * For a static file's URL that names its current version: the content behind that URL never
 * changes, so the browser uses its copy without asking again (no round trip on the next visit).
 */
const KEEP_FOR_GOOD = "max-age=31536000, immutable";

/** The encodings an Accept-Encoding header allows (q > 0), by name. */
function acceptedEncodings(header: string | string[] | undefined): Set<string> {
  const value = Array.isArray(header) ? header.join(",") : (header ?? "");
  const accepted = new Set<string>();
  for (const part of value.split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (!name) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    if (q !== undefined && !(Number(q.slice(2)) > 0)) continue;
    accepted.add(name.trim());
  }
  return accepted;
}

/** Whether an If-None-Match header names `etag` (weak or strong, or "*"). */
function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((t) => t.trim().replace(/^W\//, ""))
    .some((t) => t === etag || t === "*");
}

/** A browser connection, as the chat needs it. */
export interface FaceChannel {
  send(text: string): void;
  close(code: number, reason: string): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: () => void): void;
}

/** Whoever takes the faces the server accepts: the extension's chat, or the web host's. */
export interface FaceAcceptor {
  /**
   * A browser connection arrived. `tabId` is the tab it asked for in the "tabs" layout, and ""
   * in the "root" layout. The acceptor owns the connection from here: it closes it when it
   * cannot serve it (a tab that is not open). `member` is who the connection comes from in
   * Restricted access, as checked at the upgrade; it does not change while the connection lasts.
   */
  attachFace(channel: FaceChannel, tabId: string, member?: Member): void;
}

export type ServerLayout = "root" | "tabs";

/** The session list of Power access: VS Code's tabs, or a new one (see the top of this file). */
export interface StartRoute {
  /**
   * VS Code's chat tabs and page `page` (from 1) of the workspace's other sessions, or every one of
   * them with `all`. A page past the last is brought back to the last.
   */
  readonly list: (options: { readonly all: boolean; readonly page: number }) => Promise<StartList>;
  /**
   * Find session `sessionId` now and make a tab ready for a page with it: the tab that has it, or a
   * new one. "gone" when the workspace has no such session, "failed" when it could not be opened.
   */
  readonly openSession: (sessionId: string) => Promise<StartOpenResult>;
  /** Open a new tab and return its id, or undefined when none was opened. */
  readonly openTab: () => Promise<string | undefined>;
  /** What the browser is told when no tab was opened. */
  readonly failedMessage: string;
}

/** What `StartRoute.openSession` found. */
export type StartOpenResult =
  | { readonly kind: "opened"; readonly tabId: string }
  | { readonly kind: "gone" }
  | { readonly kind: "failed" };

/** What the browser is told when the list, or a session from it, could not be had. */
const START_LIST_FAILED = "Could not list the chats in VS Code.";
const START_TAB_FAILED = "Could not open this chat in VS Code.";
const DIRECTORY_FAILED = "Could not list the VS Code windows.";
/** What the page is told when the device credential does not work (none, expired, or reset). */
const NOT_REGISTERED =
  "This browser is not signed in to Power access. Open the Power access URL again (Pi: Browser Access: Copy Power Access URL in VS Code).";
/** What the entry page is told when the key it brought is not the access key. */
const ENTRY_URL_REFUSED =
  "This Power access URL does not work: Power access may have been reset. Copy the URL again in VS Code (Pi: Browser Access: Copy Power Access URL).";
const BAD_REQUEST = "Bad request.";

/** A window of the entry page's list: the port of its server, the run id, and its name. */
export interface DirectoryWindow {
  readonly port: number;
  readonly runId: string;
  readonly workspace?: string;
}

/** A workspace a Restricted access server serves now, for the list at "/". */
export interface RestrictedWorkspace {
  readonly port: number;
  readonly workspaceId: string;
  /** The name of the workspace; absent when it has none. */
  readonly workspace?: string;
}

/** Restricted access: the front proof, the members, the time to sign in again (see the top of this file). */
export interface RestrictedRoute {
  /** The workspace this server serves (WORKSPACE_ID_PATTERN): the prefix is "/p/<port>/w/<it>". */
  readonly workspaceId: string;
  /**
   * The front proof as it is now, asked at every request and upgrade; undefined (no file, empty, or
   * not readable) refuses every member request.
   */
  readonly frontSecret: () => string | undefined;
  /**
   * How long, in milliseconds, a page stays connected before it is closed with CLOSE_REAUTH. Read
   * when each page connects; anything but a positive number counts as 900,000.
   */
  readonly reauthMs: () => number;
  /** The workspaces served now, this one included, for the list at "/". */
  readonly workspaces: () => Promise<readonly RestrictedWorkspace[]>;
  /**
   * The sessions of this workspace, for the session list at "<prefix>/"; every member who may use
   * the workspace gets the same list. Without it, "<prefix>/" lists none.
   */
  readonly sessions?: () => Promise<RestrictedSessionList>;
  /**
   * A download, "<prefix>/files/<session id>?path=<path>": asked once the request passed every
   * check of a member request, its Sec-Fetch-Site is absent or `same-origin`, the session id has
   * SESSION_ID_PATTERN's form and `path` is not empty. The host judges whether `member` may have
   * `path` through session `sessionId` and answers a refusal or the file to give; the server opens
   * and streams it (see RestrictedDownloadFile). The host writes the audit line of a refusal before
   * it answers, and that of a file in its `record`. A rejection is answered 500. Without it, every
   * download is 404.
   */
  readonly download?: (
    member: Member,
    sessionId: string,
    path: string,
  ) => Promise<RestrictedDownload>;
}

/** What the host answers a download with (RestrictedRoute.download). */
export type RestrictedDownload = RestrictedDownloadFile | RestrictedDownloadRefusal;

/** A download the host refuses: the server answers `status` with a short page and gives nothing. */
export interface RestrictedDownloadRefusal {
  readonly ok: false;
  /** 403: the place, the session or the audit does not allow it; 404: nothing is there. */
  readonly status: 403 | 404;
  /** What the page says; without it, the server's own text for the status. */
  readonly message?: string;
}

/**
 * A file the host allows. The server opens `path`, compares the opened file with `dev` and `ino`,
 * calls `record` with what it found, and streams the opened file only when it is the file judged
 * and `record` answered nothing. The browser saves it under the last part of `path`.
 */
export interface RestrictedDownloadFile {
  readonly ok: true;
  /** The absolute path to open (links are followed, as the host's check followed them). */
  readonly path: string;
  /** The identity of the file when the host judged it: `fs.stat`'s dev and ino. */
  readonly dev: number;
  readonly ino: number;
  /**
   * Called once, after the server opened the file and before any byte goes out, with what it
   * found: the host writes the download's audit line with that result here. Nothing (undefined)
   * lets an "ok" file go; a refusal stops it, as when the audit line could not be written. A file
   * that is not "ok" is refused whatever this answers (403 for "replaced", 404 for "unopened",
   * unless it answers a refusal of its own). A throw is answered 403.
   */
  readonly record: (
    opened: RestrictedDownloadOpened,
  ) => RestrictedDownloadRefusal | undefined | Promise<RestrictedDownloadRefusal | undefined>;
}

/** What the server found when it opened a file the host allowed. */
export type RestrictedDownloadOpened =
  /** The opened file is the one judged (same dev and ino) and a regular file: `size` bytes go. */
  | { readonly result: "ok"; readonly size: number }
  /** Another file is there now (dev or ino differ, or it is not a regular file). */
  | { readonly result: "replaced" }
  /** It could not be opened (gone, no permission). */
  | { readonly result: "unopened" };

/** One session on the session list of Restricted access. No file path: the page never gets one. */
export interface RestrictedSessionRow {
  /** The session id: the row opens "<prefix>/s/<id>". */
  readonly id: string;
  /** Its name, or the start of its first message; "" when it has neither. */
  readonly name: string;
  /** When it last changed, in milliseconds since the epoch. */
  readonly modified: number;
  /** Whether a response runs in it now. */
  readonly running: boolean;
  /** The member id of its writer (or of the member whose run goes on with no writer), if any. */
  readonly writer?: string;
}

/**
 * One session of the VS Code history on the session list of Restricted access: it opens read-only
 * ("<prefix>/s/<id>"), and can be forked. No file path.
 */
export interface RestrictedHistoryRow {
  readonly id: string;
  /** Its name, or the start of its first message; "" when it has neither. */
  readonly name: string;
  /** When it last changed, in milliseconds since the epoch. */
  readonly modified: number;
}

/**
 * The session list of Restricted access: the sessions of the shared history, and the VS Code
 * history of the workspace when its settings share it.
 */
export interface RestrictedSessionList {
  readonly shared: readonly RestrictedSessionRow[];
  readonly vscode?: readonly RestrictedHistoryRow[];
}

/** Power access: the entry page, the device credentials, the reset (see the top of this file). */
export interface AccessRoute {
  /** The access key as it is now, asked at every request; undefined when there is none. */
  readonly accessKey: () => string | undefined;
  /** The windows that serve Power access now, this one included. */
  readonly windows: () => Promise<readonly DirectoryWindow[]>;
}

export interface WebServerOptions {
  /**
   * The port to listen on. 0 lets the system pick a free one. A list is tried in order and the first
   * free one is taken; the start fails when none of them is.
   */
  readonly port: number | readonly number[];
  /** Where STATIC_FILES are read from. */
  readonly distDir: string;
  readonly acceptor: FaceAcceptor;
  readonly layout: ServerLayout;
  readonly page: PageTexts;
  /** The session list of Power access. "tabs" layout only, and only with `access`. */
  readonly start?: StartRoute;
  /**
   * How long, in milliseconds, a page may send nothing (no pong, no message) before the server cuts
   * it; 0 never cuts for silence, and anything from 1 to 59,999 counts as 60,000. Read at every
   * check, so a change reaches pages that are already open. Without it, 600,000.
   */
  readonly unresponsiveTimeoutMs?: () => number;
  /**
   * Whether a page may show images from `https:` addresses (the `img-src` of its
   * Content-Security-Policy). Read at every page response, so a change reaches the next page that
   * loads or reloads; a page that is already open keeps the policy it was sent with. Without it,
   * images from `https:` are allowed.
   */
  readonly allowRemoteImages?: () => boolean;
  /**
   * The origins a reverse proxy serves the pages at (`scheme://host[:port]`, as the host checked
   * them). A request whose Host is one of their hosts takes that route. Asked at every request, so a
   * change applies to the next one.
   */
  readonly proxyOrigins?: () => readonly string[];
  /** Power access. "tabs" layout only. */
  readonly access?: AccessRoute;
  /**
   * How often the server reads the access key (Power access) or the front proof (Restricted access)
   * between requests; without it, every 30 seconds.
   */
  readonly accessCheckIntervalMs?: number;
  /**
   * Restricted access. "tabs" layout only, and not with `access`; `proxyOrigins` are the members'
   * entry origins then.
   */
  readonly restricted?: RestrictedRoute;
}

export interface IssueUrlOptions {
  /** The tab the page opens first. Required in the "tabs" layout, and not allowed in "root". */
  readonly tabId?: string;
  /** How long the URL works. Without it the URL does not expire. */
  readonly ttlMs?: number;
}

export interface WebServer {
  readonly port: number;
  /** A one-time URL to open; it carries a token. */
  issueUrl(options?: IssueUrlOptions): string;
  /** Made when the server starts; no secret. It tells this run of the server in the window list. */
  readonly runId: string;
  /** Read the access key now, and reset the server when it changed (see the top of this file). */
  checkAccess(): void;
  /**
   * Stop listening, close the pages with `code` (CLOSE_SHUTDOWN when not given), wait briefly for
   * them, then end the connections left.
   */
  close(code?: number): Promise<void>;
}

interface TokenRecord {
  readonly value: string;
  readonly tabId: string | undefined;
  readonly expiresAt: number | undefined;
}

function secureEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** The list page the session list asks for: a whole number from 1, or else the first page. */
function startPageOf(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) return 1;
  return Math.min(raw, 999_999_999);
}

/** The JSON object of a request's body, or undefined when it is too long or not one. */
function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown> | undefined> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_API_BODY_BYTES) chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > MAX_API_BODY_BYTES) return resolve(undefined);
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        const value: unknown = JSON.parse(text.length > 0 ? text : "{}");
        resolve(
          value && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : undefined,
        );
      } catch {
        resolve(undefined);
      }
    });
    req.on("error", () => resolve(undefined));
  });
}

/** The subprotocols a WebSocket upgrade offers (Sec-WebSocket-Protocol, comma-separated). */
function offeredProtocols(header: string | undefined): string[] {
  return (header ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/** Whole seconds of a length of time in milliseconds, for the line logged when a page closes. */
function seconds(ms: number): number {
  return Math.round(ms / 1000);
}

/** Whether a text frame is the page's probe of its connection (see PAGE_PROBE_KIND). */
function isProbe(frame: Buffer): boolean {
  if (frame.length > MAX_PROBE_BYTES || !frame.includes(PAGE_PROBE_KIND)) return false;
  try {
    const parsed: unknown = JSON.parse(frame.toString("utf8"));
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { kind?: unknown }).kind === PAGE_PROBE_KIND
    );
  } catch {
    return false;
  }
}

/** The time a silent page is kept, from the host's value: 0 for no limit, else 60 seconds or more. */
function unresponsiveLimitMs(raw: number): number {
  if (!Number.isFinite(raw) || raw < 0) return DEFAULT_UNRESPONSIVE_TIMEOUT_MS;
  return raw === 0 ? 0 : Math.max(raw, MIN_UNRESPONSIVE_TIMEOUT_MS);
}

/**
 * How a request reached the server, by its Host: straight to the port (`hostName` is the name it
 * used), or through the reverse proxy that serves the pages at `origin`.
 */
type Route =
  | { readonly kind: "direct"; readonly hostName: string }
  | { readonly kind: "proxy"; readonly origin: string };

/**
 * Listen on the first of `ports` that is free. A port in use, or one the system does not let this
 * user take (Windows reserves ranges), moves on to the next; any other error ends the start.
 */
async function listenOnFirstFree(server: http.Server, ports: readonly number[]): Promise<number> {
  for (const candidate of ports) {
    const listened = await new Promise<boolean>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException): void => {
        server.off("listening", onListening);
        if (error.code === "EADDRINUSE" || error.code === "EACCES") resolve(false);
        else reject(error);
      };
      const onListening = (): void => {
        server.off("error", onError);
        resolve(true);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(candidate, LISTEN_HOST);
    });
    if (listened) return (server.address() as AddressInfo).port;
  }
  const range = ports.length > 1 ? `${ports[0]}-${ports[ports.length - 1]}` : `${ports[0]}`;
  throw new Error(`No free port to listen on (tried ${range})`);
}

export async function startWebServer(options: WebServerOptions): Promise<WebServer> {
  const tabs = options.layout === "tabs";
  if (options.access && !tabs) throw new Error("Power access needs the tabs layout");
  if (options.start && !options.access) throw new Error("The session list needs Power access");
  const restricted = options.restricted;
  if (restricted) {
    if (!tabs) throw new Error("Restricted access needs the tabs layout");
    if (options.access)
      throw new Error("One server does not serve both Power and Restricted access");
    if (!WORKSPACE_ID_PATTERN.test(restricted.workspaceId)) throw new Error("Not a workspace id");
  }
  const candidates = typeof options.port === "number" ? [options.port] : [...options.port];
  if (candidates.length === 0) throw new Error("No port to listen on");
  const start = options.start;
  const access = options.access;
  const runId = randomBytes(12).toString("base64url");
  // Both are made again when the access key changes (see checkAccess).
  let key = randomBytes(32).toString("base64url");
  let keyProtocol = `${KEY_PROTOCOL_PREFIX}${key}`;
  const tokens: TokenRecord[] = [];
  let port = 0;
  /**
   * "/p/<port>" in the "tabs" layout ("/p/<port>/w/<workspace id>" in Restricted access), set once
   * the server listens; "" in the "root" layout.
   */
  let base = "";

  /** The route a Host names, or undefined for a Host the server does not answer (421). */
  const routeOf = (host: string | undefined): Route | undefined => {
    if (host === `${LISTEN_HOST}:${port}`) return { kind: "direct", hostName: LISTEN_HOST };
    if (host === `localhost:${port}`) return { kind: "direct", hostName: "localhost" };
    if (host === undefined) return undefined;
    for (const origin of options.proxyOrigins?.() ?? []) {
      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        continue;
      }
      // A browser leaves the default port out of Host, as URL.host does.
      if (parsed.host === host) return { kind: "proxy", origin: parsed.origin };
    }
    return undefined;
  };
  /** The Origin a socket must bring on `route`: the proxy's own, or the direct forms. */
  const originAllowed = (route: Route, origin: string | undefined): boolean =>
    route.kind === "proxy"
      ? origin === route.origin
      : origin === `http://${LISTEN_HOST}:${port}` || origin === `http://localhost:${port}`;
  /** Where a page that came by `route` may open its socket. */
  const connectSrc = (route: Route): string =>
    route.kind === "proxy"
      ? `'self' ${route.origin.replace(/^http/, "ws")}`
      : `'self' ws://${LISTEN_HOST}:${port} ws://localhost:${port}`;
  /** Whether an upgrade offers the key as its subprotocol. */
  const keyOffered = (req: http.IncomingMessage): boolean =>
    offeredProtocols(req.headers["sec-websocket-protocol"]).some((p) =>
      secureEqual(p, keyProtocol),
    );

  /** The token's record, taken out so it works once; undefined when unknown or past its lifetime. */
  const takeToken = (given: string): TokenRecord | undefined => {
    const now = Date.now();
    for (let i = tokens.length - 1; i >= 0; i--) {
      const expiresAt = tokens[i]!.expiresAt;
      if (expiresAt !== undefined && expiresAt <= now) tokens.splice(i, 1);
    }
    let found = -1;
    for (let i = 0; i < tokens.length; i++) {
      if (secureEqual(given, tokens[i]!.value)) found = i;
    }
    return found < 0 ? undefined : tokens.splice(found, 1)[0];
  };

  const send = (
    res: http.ServerResponse,
    status: number,
    body: string | Buffer,
    headers: Record<string, string> = {},
  ): void => {
    // A reply with text and no type (the error replies) is labelled as text: with nosniff and no
    // type, a phone's browser saves it as a file instead of showing it.
    const typed =
      typeof body === "string" && body.length > 0 && !("Content-Type" in headers)
        ? { "Content-Type": "text/plain; charset=utf-8" }
        : {};
    res.writeHead(status, {
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      ...typed,
      ...headers,
    });
    res.end(body);
  };

  const staticFiles = new Map<string, StaticEntry>();
  /** The static file `file` as it is now on disk (read again when it changed), or undefined. */
  const staticEntry = (file: string): StaticEntry | undefined => {
    const full = path.join(options.distDir, file);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      return undefined;
    }
    const cached = staticFiles.get(file);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached;
    let body: Buffer;
    try {
      body = fs.readFileSync(full);
    } catch {
      return undefined;
    }
    const version = createHash("sha256").update(body).digest("base64url");
    const entry: StaticEntry = {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      body,
      version,
      etag: `"${version}"`,
    };
    staticFiles.set(file, entry);
    return entry;
  };
  /** Each static file's version as it is now, for the URLs a page puts its files at. */
  const staticVersions = (): StaticVersions => {
    const versions: Partial<Record<StaticFile, string>> = {};
    for (const file of STATIC_FILES) {
      const entry = staticEntry(file);
      if (entry) versions[file] = entry.version;
    }
    return versions;
  };
  /**
   * Send a static file: compressed when the browser accepts it, 304 when it already has this one.
   * `requested` is the URL's `?v=`; a URL without it, or with a version from before a rebuild, gets
   * the current content but is not kept for good, so the old URL never holds the new content.
   */
  const sendStatic = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    file: string,
    requested: string | null,
  ): void => {
    const entry = staticEntry(file);
    if (!entry) return send(res, 404, "Not Found");
    const common = {
      ETag: entry.etag,
      "Cache-Control": requested === entry.version ? KEEP_FOR_GOOD : "no-cache",
      Vary: "Accept-Encoding",
    };
    if (etagMatches(req.headers["if-none-match"], entry.etag)) return send(res, 304, "", common);
    const type = CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream";
    const accepted = acceptedEncodings(req.headers["accept-encoding"]);
    if (accepted.has("br")) {
      entry.br ??= zlib.brotliCompressSync(entry.body, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: entry.body.length,
        },
      });
      return send(res, 200, entry.br, {
        ...common,
        "Content-Type": type,
        "Content-Encoding": "br",
      });
    }
    if (accepted.has("gzip")) {
      entry.gzip ??= zlib.gzipSync(entry.body);
      return send(res, 200, entry.gzip, {
        ...common,
        "Content-Type": type,
        "Content-Encoding": "gzip",
      });
    }
    return send(res, 200, entry.body, { ...common, "Content-Type": type });
  };

  /**
   * What the window name of each page starts with. In the "tabs" layout the pages name their
   * windows `pi-<port>-t-<tabId>` and the list's links target the same names, so a chat that is
   * open in a browser tab opens there again; the port keeps the windows of different VS Code
   * windows apart where they share an origin. The "root" layout has one page and no list: no name.
   */
  const windowNamePrefix = (): string => (tabs ? `pi-${port}-` : "");

  const sendPage = (res: http.ServerResponse, tabId: string, route: Route): void => {
    const nonce = newNonce();
    // Only a `false` from the callback takes `https:` out: no callback, or any other value, keeps it.
    const remoteImages = options.allowRemoteImages?.() !== false;
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' data:",
      remoteImages ? "img-src 'self' data: https:" : "img-src 'self' data:",
      `connect-src ${connectSrc(route)}`,
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join("; ");
    const wsPath = tabs ? `${base}/ws?tab=${encodeURIComponent(tabId)}` : "/ws";
    send(
      res,
      200,
      getWebHtml({
        ...options.page,
        nonce,
        tabId,
        wsPath,
        basePath: base,
        windowNamePrefix: windowNamePrefix(),
        staticVersions: staticVersions(),
        ...(tabs && start ? { sessionListPath: `${base}/` } : {}),
        ...(restricted
          ? {
              frontRefusedBanner: SIGN_IN_AGAIN,
              restricted: true,
              sessionListPath: `${base}/`,
              filesPath: `${base}${RESTRICTED_FILES_PATH}`,
            }
          : {}),
      }),
      {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": csp,
      },
    );
  };

  const sendText = (res: http.ServerResponse, status: number, text: string): void =>
    send(res, status, text, { "Content-Type": "text/plain; charset=utf-8" });
  const sendJson = (
    res: http.ServerResponse,
    status: number,
    value: unknown,
    headers: Record<string, string> = {},
  ): void =>
    send(res, status, JSON.stringify(value), {
      "Content-Type": "application/json; charset=utf-8",
      ...headers,
    });
  /** A page without script. */
  const sendStaticPage = (res: http.ServerResponse, status: number, html: string): void =>
    send(res, status, html, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": START_PAGE_CSP,
    });
  /** The entry page or the session list page: no secret, a script with this response's nonce. */
  const sendPowerAccessPage = (res: http.ServerResponse, kind: "entry" | "sessions"): void => {
    const nonce = newNonce();
    send(
      res,
      200,
      getPowerAccessHtml({
        kind,
        nonce,
        basePath: base,
        entryApiPrefix: ENTRY_API_PREFIX,
        staticVersions: staticVersions(),
      }),
      {
        "Content-Type": "text/html; charset=utf-8",
        // No secret is in the page (its content comes from the API, which stays no-store). no-store
        // would keep Safari from holding the page for Back and Forward; no-cache still asks the
        // server each time the page is loaded afresh.
        "Cache-Control": "no-cache",
        "Content-Security-Policy": [
          "default-src 'none'",
          `script-src 'nonce-${nonce}'`,
          "style-src 'self' 'unsafe-inline'",
          // The tab icon (FAVICON_DATA_URL).
          "img-src data:",
          "connect-src 'self'",
          "frame-ancestors 'none'",
          "base-uri 'none'",
          "form-action 'none'",
        ].join("; "),
      },
    );
  };

  /** A one-time URL of this server, as a path: it opens `tabId` once, within `ttlMs`. */
  const issueToken = (tabId: string | undefined, ttlMs: number | undefined): string => {
    const value = randomBytes(32).toString("base64url");
    tokens.push({
      value,
      tabId,
      expiresAt: ttlMs === undefined ? undefined : Date.now() + ttlMs,
    });
    // A URL without a lifetime would stay forever; past the limit the oldest goes.
    while (tokens.length > MAX_UNUSED_URLS) tokens.shift();
    return `${base}/?t=${value}`;
  };

  /** A window's session list in the form of `route`: on the same origin behind the proxy. */
  const directoryLink = (window: DirectoryWindow, route: Route): string => {
    const listPath = `/p/${window.port}/`;
    return route.kind === "proxy" ? listPath : `http://${route.hostName}:${window.port}${listPath}`;
  };

  /**
   * The menu of the windows on the session list. This window is told by its run id, not its port:
   * a record that outlives its process can repeat a port. A list that cannot be read leaves "All
   * windows" alone, and a menu that cannot be made at all is left out: the menu is an extra, so it
   * never fails the list.
   */
  const windowMenu = async (route: Route): Promise<WindowMenu | undefined> => {
    try {
      if (!access) return undefined;
      let windows: readonly DirectoryWindow[] = [];
      try {
        windows = await access.windows();
      } catch (error) {
        console.warn("[pi-studio browser] the window menu could not list the windows:", error);
      }
      const rows = windows.map((window) => ({
        href: directoryLink(window, route),
        title: window.workspace ?? "",
        port: window.port,
        current: window.runId === runId,
      }));
      return { windows: rows, allHref: "/" };
    } catch (error) {
      console.warn("[pi-studio browser] the window menu could not be made:", error);
      return undefined;
    }
  };

  /** The menu with the name beside its button: the workspace the list gives, else this window's own. */
  const withMenuLabel = (menu: WindowMenu, workspace: string | undefined): WindowMenu => ({
    ...menu,
    label: workspace || menu.windows.find((row) => row.current)?.title || undefined,
  });

  /** The one origin a page that came by `route` has: the proxy's, or the Host's own. */
  const pageOrigin = (route: Route): string =>
    route.kind === "proxy" ? route.origin : `http://${route.hostName}:${port}`;

  /** "/.pi-studio/api/device": the entry page brings the access key, and gets a device credential. */
  const registerDevice = (
    res: http.ServerResponse,
    body: Record<string, unknown>,
    route: AccessRoute,
  ): void => {
    const accessKey = route.accessKey();
    const given = body.key;
    if (!accessKey || typeof given !== "string" || !secureEqual(given, accessKey)) {
      return sendJson(res, 403, { error: ENTRY_URL_REFUSED });
    }
    sendJson(res, 200, { device: issueDeviceCredential(accessKey, Date.now()) });
  };

  /** "api/sessions": VS Code's tabs and a page of the workspace's other sessions, as HTML. */
  const sessionsApi = (
    res: http.ServerResponse,
    body: Record<string, unknown>,
    route: Route,
    startRoute: StartRoute,
    headers: Record<string, string>,
  ): void => {
    const all = body.all === true;
    Promise.all([startRoute.list({ all, page: startPageOf(body.page) }), windowMenu(route)]).then(
      ([list, menu]) =>
        sendJson(
          res,
          200,
          {
            title: list.workspace ? `${list.workspace} — Pi chats` : "Pi chats",
            html: startListBodyHtml(list, {
              all,
              windowNamePrefix: windowNamePrefix(),
              windowMenu: menu && withMenuLabel(menu, list.workspace),
            }),
          },
          headers,
        ),
      (error) => {
        console.error("[pi-studio browser] the session list could not be made:", error);
        sendJson(res, 503, { error: START_LIST_FAILED }, headers);
      },
    );
  };

  /**
   * "api/open": a session of the list (`sessionId`), a new tab (`new`), or the tab a page showed
   * (`tabId`, a page whose connection key no longer works) made ready now, and a one-time URL of it.
   */
  const openApi = (
    res: http.ServerResponse,
    body: Record<string, unknown>,
    route: Route,
    startRoute: StartRoute,
    headers: Record<string, string>,
  ): void => {
    const opened = (tabId: string | undefined, failedText: string): void => {
      if (tabId === undefined || !TAB_ID_PATTERN.test(tabId)) {
        return sendJson(res, 503, { error: failedText }, headers);
      }
      sendJson(res, 200, { url: issueToken(tabId, ONE_TIME_URL_LIFETIME_MS) }, headers);
    };
    const failed = (error: unknown, text: string): void => {
      console.error("[pi-studio browser] the session list could not open a chat:", error);
      sendJson(res, 503, { error: text }, headers);
    };
    if (body.new === true) {
      startRoute.openTab().then(
        (tabId) => opened(tabId, startRoute.failedMessage),
        (error) => failed(error, startRoute.failedMessage),
      );
      return;
    }
    if (typeof body.tabId === "string") return opened(body.tabId, START_TAB_FAILED);
    const sessionId = body.sessionId;
    if (typeof sessionId !== "string" || !SESSION_ID_PATTERN.test(sessionId)) {
      return sendJson(res, 400, { error: BAD_REQUEST }, headers);
    }
    startRoute.openSession(sessionId).then(
      async (found) => {
        if (found.kind === "gone") {
          const menu = await windowMenu(route);
          return sendJson(
            res,
            200,
            { gone: true, html: startGoneBodyHtml(menu && withMenuLabel(menu, undefined)) },
            headers,
          );
        }
        opened(found.kind === "opened" ? found.tabId : undefined, START_TAB_FAILED);
      },
      (error) => failed(error, START_TAB_FAILED),
    );
  };

  /**
   * A request of the API (see the top of this file): `name` is the path after ENTRY_API_PREFIX
   * (`level` "entry") or after "<prefix>/api/" ("window"). POST only, with the route's own Origin;
   * every one but the device registration needs a device credential.
   */
  const apiRoute = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    route: Route,
    level: "entry" | "window",
    name: string,
  ): void => {
    const known =
      level === "entry"
        ? name === "device" || name === "windows"
        : name === "sessions" || name === "open";
    if (!access || !known || (level === "window" && !start)) return send(res, 404, "Not Found");
    if (req.method !== "POST") return send(res, 405, "Method Not Allowed", { Allow: "POST" });
    if (req.headers.origin !== pageOrigin(route)) return send(res, 403, "Forbidden");
    void readJsonBody(req).then((body) => {
      if (!body) return sendJson(res, 400, { error: BAD_REQUEST });
      if (name === "device") return registerDevice(res, body, access);
      const given = req.headers[DEVICE_HEADER];
      const device = checkDeviceCredential(
        access.accessKey(),
        typeof given === "string" ? given : undefined,
        Date.now(),
      );
      if (!device.ok) return sendJson(res, 401, { error: NOT_REGISTERED });
      const headers: Record<string, string> = device.renewed
        ? { [DEVICE_HEADER]: device.renewed }
        : {};
      if (name === "windows") {
        access.windows().then(
          (windows) =>
            sendJson(
              res,
              200,
              {
                html: directoryBodyHtml(
                  windows.map((window) => ({
                    href: directoryLink(window, route),
                    title: window.workspace ?? "",
                    port: window.port,
                  })),
                ),
              },
              headers,
            ),
          (error) => {
            console.error("[pi-studio browser] the list of the windows could not be made:", error);
            sendJson(res, 503, { error: DIRECTORY_FAILED }, headers);
          },
        );
        return;
      }
      if (name === "sessions") return sessionsApi(res, body, route, start!, headers);
      return openApi(res, body, route, start!, headers);
    });
  };

  /** "/": the entry page; the access key is in the fragment, which the page reads. */
  const entryRoute = (res: http.ServerResponse): void => {
    if (!access) return send(res, 404, "Not Found");
    sendPowerAccessPage(res, "entry");
  };

  /**
   * Who a member request comes from, by the front's headers (see the top of this file), or
   * undefined when one of them is missing, repeated, or not of its form, or the front proof is not
   * the one the host has (or the host has none).
   */
  const memberOf = (req: http.IncomingMessage, route: Route): Member | undefined => {
    if (!restricted || route.kind !== "proxy") return undefined;
    let secret: string | undefined;
    try {
      secret = restricted.frontSecret();
    } catch {
      secret = undefined;
    }
    const proof = req.headers[FRONT_HEADER];
    if (!secret || typeof proof !== "string" || !secureEqual(proof, secret)) return undefined;
    const user = req.headers[USER_HEADER];
    if (typeof user !== "string" || !USER_ID_PATTERN.test(user)) return undefined;
    const listed = req.headers[WORKSPACES_HEADER];
    const workspaces = typeof listed === "string" ? parseMemberWorkspaces(listed) : undefined;
    if (!workspaces) return undefined;
    return { user, workspaces, origin: route.origin };
  };

  /**
   * "/" of Restricted access: the workspaces the member may use, and no other names. "/?w=<id>"
   * sends the member on to the server of that workspace when the member may use it and it runs;
   * otherwise it is the list, which says nothing of that id.
   */
  const restrictedDirectory = (res: http.ServerResponse, member: Member, url: URL): void => {
    const wanted = url.searchParams.get("w");
    restricted!.workspaces().then(
      (workspaces) => {
        const rows = workspaces.filter(
          (row) =>
            WORKSPACE_ID_PATTERN.test(row.workspaceId) &&
            Number.isInteger(row.port) &&
            memberMayUse(member.workspaces, row.workspaceId),
        );
        const target = rows.find((row) => row.workspaceId === wanted);
        if (target) {
          res.writeHead(302, {
            Location: `/p/${target.port}/w/${target.workspaceId}/`,
            "Cache-Control": "no-store",
          });
          res.end();
          return;
        }
        sendStaticPage(
          res,
          200,
          getRestrictedDirectoryHtml(
            rows.map((row) => ({
              href: `/p/${row.port}/w/${row.workspaceId}/`,
              title: row.workspace ?? "",
              port: row.port,
            })),
          ),
        );
      },
      (error) => {
        console.error("[pi-studio browser] the list of the workspaces could not be made:", error);
        send(res, 503, "Could not list the workspaces.");
      },
    );
  };

  /** "<prefix>/" of Restricted access: the sessions of the workspace and New chat, without script. */
  const restrictedSessions = (res: http.ServerResponse): void => {
    const list = restricted!.sessions?.() ?? Promise.resolve<RestrictedSessionList>({ shared: [] });
    list.then(
      (sessions) =>
        send(
          res,
          200,
          getRestrictedSessionsHtml(base, sessions.shared, staticVersions(), sessions.vscode),
          {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": START_PAGE_CSP,
            "Cache-Control": "no-store",
          },
        ),
      (error) => {
        console.error("[pi-studio browser] the list of the sessions could not be made:", error);
        send(res, 503, "Could not list the sessions.");
      },
    );
  };

  /** A refused download: a short page without script, `text` or the default for the status. */
  const refuseDownload = (res: http.ServerResponse, status: 403 | 404 | 500, text?: string): void =>
    sendStaticPage(res, status, getDownloadRefusedHtml(text || DOWNLOAD_TEXTS[status]));

  /** "<prefix>/files/<session id>?path=<path>" of Restricted access (see the top of this file). */
  const restrictedDownload = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    member: Member,
    sessionId: string,
    url: URL,
  ): Promise<void> => {
    const site = req.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin") return refuseDownload(res, 403);
    const requested = url.searchParams.get("path");
    const download = restricted!.download;
    if (!SESSION_ID_PATTERN.test(sessionId) || !requested || !download) {
      return refuseDownload(res, 404);
    }
    let answer: RestrictedDownload;
    try {
      answer = await download(member, sessionId, requested);
    } catch (error) {
      console.error("[pi-studio browser] a download could not be judged:", error);
      return refuseDownload(res, 500);
    }
    if (!answer.ok) return refuseDownload(res, answer.status, answer.message);
    let handle: fs.promises.FileHandle | undefined;
    let opened: RestrictedDownloadOpened;
    try {
      handle = await fs.promises.open(answer.path, "r");
      const stat = await handle.stat();
      opened =
        stat.isFile() && stat.dev === answer.dev && stat.ino === answer.ino
          ? { result: "ok", size: stat.size }
          : { result: "replaced" };
    } catch {
      opened = { result: "unopened" };
    }
    let refusal: RestrictedDownloadRefusal | undefined;
    try {
      refusal = (await answer.record(opened)) ?? undefined;
    } catch (error) {
      console.error("[pi-studio browser] a download could not be recorded:", error);
      refusal = { ok: false, status: 403 };
    }
    if (opened.result !== "ok" || refusal) {
      await handle?.close().catch(() => {});
      const status = refusal?.status ?? (opened.result === "unopened" ? 404 : 403);
      return refuseDownload(res, status, refusal?.message);
    }
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=${contentDispositionFilename(path.basename(answer.path) || "download")}`,
      "Content-Length": String(opened.size),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Cache-Control": "no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
    });
    if (opened.size === 0) {
      res.end();
      await handle!.close().catch(() => {});
      return;
    }
    // Up to the size the opened file had: a file that grows meanwhile does not overrun the length.
    const stream = handle!.createReadStream({ start: 0, end: opened.size - 1 });
    stream.on("error", (error) => {
      console.warn("[pi-studio browser] a download stopped:", error.message);
      res.destroy();
    });
    res.on("close", () => stream.destroy());
    stream.pipe(res);
  };

  /** A request of Restricted access (see the top of this file). */
  const restrictedRequest = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    route: Route,
  ): void => {
    const url = new URL(req.url ?? "/", `http://${LISTEN_HOST}`);
    if (route.kind === "direct") {
      return req.method === "GET" && url.pathname === IDENTITY_PATH
        ? sendText(res, 200, RESTRICTED_IDENTITY_TEXT)
        : send(res, 403, "Forbidden");
    }
    // A front proof made again in VS Code takes effect at this server's next request.
    checkFront();
    const member = memberOf(req, route);
    if (!member) return send(res, 403, "Forbidden");
    if (req.method !== "GET") return send(res, 405, "Method Not Allowed", { Allow: "GET" });
    if (url.pathname === IDENTITY_PATH) return sendText(res, 200, RESTRICTED_IDENTITY_TEXT);
    if (url.pathname === "/") return restrictedDirectory(res, member, url);
    if (!url.pathname.startsWith(`${base}/`))
      return sendStaticPage(res, 404, getNotServedHereHtml());
    if (!memberMayUse(member.workspaces, restricted!.workspaceId)) {
      return send(res, 403, "This workspace is not one you may use. Open the list at /.");
    }
    const pathname = url.pathname.slice(base.length);
    if (pathname.startsWith("/s/")) {
      const tabId = pathname.slice("/s/".length);
      if (!TAB_ID_PATTERN.test(tabId)) return send(res, 404, "Not Found");
      return sendPage(res, tabId, route);
    }
    if (pathname.startsWith(RESTRICTED_FILES_PATH)) {
      const sessionId = pathname.slice(RESTRICTED_FILES_PATH.length);
      void restrictedDownload(req, res, member, sessionId, url).catch((error: unknown) => {
        console.error("[pi-studio browser] a download failed:", error);
        if (!res.headersSent) refuseDownload(res, 500);
        else res.destroy();
      });
      return;
    }
    if (pathname === "/") return restrictedSessions(res);
    // The page asks this through the front before it reloads: an answer means it may come back.
    if (pathname === "/ping") return send(res, 204, "");
    if (pathname.startsWith("/static/")) {
      const name = pathname.slice("/static/".length);
      const file = STATIC_FILES.find((f) => f === name);
      if (!file) return send(res, 404, "Not Found");
      return sendStatic(req, res, file, url.searchParams.get("v"));
    }
    return send(res, 404, "Not Found");
  };

  const server = http.createServer((req, res) => {
    const route = routeOf(req.headers.host);
    if (!route) return send(res, 421, "Misdirected Request");
    if (restricted) return restrictedRequest(req, res, route);
    // A reset made in another window takes effect at this server's next request.
    checkAccess();
    const url = new URL(req.url ?? "/", `http://${LISTEN_HOST}`);
    if (tabs && url.pathname.startsWith(ENTRY_API_PREFIX)) {
      return apiRoute(req, res, route, "entry", url.pathname.slice(ENTRY_API_PREFIX.length));
    }
    if (tabs && url.pathname.startsWith(`${base}/api/`)) {
      return apiRoute(req, res, route, "window", url.pathname.slice(`${base}/api/`.length));
    }
    if (req.method !== "GET") return send(res, 405, "Method Not Allowed", { Allow: "GET" });

    // Browsers ask for it on an answer that names no icon (the pages name theirs, a plain-text
    // answer does not); there is none here, and a 404 shows as a console error.
    if (url.pathname === "/favicon.ico") return send(res, 204, "");
    // Outside the prefix of a window's server: the proxy's check of who listens here, and the entry.
    if (tabs && url.pathname === IDENTITY_PATH) return sendText(res, 200, IDENTITY_TEXT);
    if (tabs && url.pathname === "/") return entryRoute(res);
    if (tabs && !url.pathname.startsWith(`${base}/`)) return send(res, 404, "Not Found");
    const pathname = url.pathname.slice(base.length);

    if (pathname === "/" && url.searchParams.has("t")) {
      const record = takeToken(url.searchParams.get("t") ?? "");
      if (!record) return send(res, 403, "Forbidden");
      const page = tabs && record.tabId !== undefined ? `/s/${record.tabId}` : "/";
      return send(res, 302, "", { Location: `${base}${page}#c=${key}` });
    }
    if (pathname === "/" && tabs) {
      return start ? sendPowerAccessPage(res, "sessions") : send(res, 404, "Not Found");
    }
    if (pathname === "/" && !tabs) return sendPage(res, "", route);
    if (tabs && pathname.startsWith("/s/")) {
      const tabId = pathname.slice("/s/".length);
      if (!TAB_ID_PATTERN.test(tabId)) return send(res, 404, "Not Found");
      return sendPage(res, tabId, route);
    }
    // The page asks whether its key still works before it reloads after a lost connection.
    if (pathname === "/ping") {
      const given = req.headers[KEY_HEADER];
      return typeof given === "string" && secureEqual(given, key)
        ? send(res, 204, "")
        : send(res, 403, "Forbidden");
    }
    if (pathname.startsWith("/static/")) {
      const name = pathname.slice("/static/".length);
      const file = STATIC_FILES.find((f) => f === name);
      if (!file) return send(res, 404, "Not Found");
      return sendStatic(req, res, file, url.searchParams.get("v"));
    }
    return send(res, 404, "Not Found");
  });

  // The page offers the key as its one subprotocol; the browser drops a socket whose answer
  // names none of the offered ones, so the key is echoed back.
  // A Restricted access page offers none, and none is answered.
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    handleProtocols: () => (restricted ? false : keyProtocol),
  });
  const live = new Set<WebSocket>();
  /** The code of each close the server began, for the line logged when the page's socket closes. */
  const closedByServer = new WeakMap<WebSocket, number>();
  const closeFromServer = (ws: WebSocket, code: number, reason: string): void => {
    if (ws.readyState === WebSocket.OPEN) closedByServer.set(ws, code);
    ws.close(code, reason);
  };
  let onNoneLive: (() => void) | undefined;

  /**
   * What the access key was at the last check: its sha256, null while there was none, undefined
   * before the first check. A key that comes where there was none is no reset: nothing was issued
   * from it.
   */
  let accessFingerprint: string | null | undefined;
  /**
   * Read the access key, and when it is not the one of the last check, reset: drop the unused
   * one-time URLs, make a new connection key, and close every page with CLOSE_ACCESS_RESET.
   */
  const checkAccess = (): void => {
    if (!access) return;
    let now: string | null;
    try {
      const accessKey = access.accessKey();
      now = accessKey ? createHash("sha256").update(accessKey).digest("base64url") : null;
    } catch (error) {
      console.warn("[pi-studio browser] the access key could not be read:", error);
      return;
    }
    const before = accessFingerprint;
    accessFingerprint = now;
    if (before === undefined || before === null || before === now) return;
    tokens.length = 0;
    key = randomBytes(32).toString("base64url");
    keyProtocol = `${KEY_PROTOCOL_PREFIX}${key}`;
    for (const ws of live) closeFromServer(ws, CLOSE_ACCESS_RESET, "Power access was reset");
    console.info(
      `[pi-studio browser] the access key changed: closed ${live.size} page(s) and dropped the unused one-time URLs`,
    );
  };

  /**
   * What the front proof was at the last check: its sha256, null while there was none, undefined
   * before the first check.
   */
  let frontFingerprint: string | null | undefined;
  /**
   * Read the front proof, and when it is not the one of the last check (made again, or gone), close
   * every page with CLOSE_REAUTH: each comes back through the front, with the proof the front has.
   */
  const checkFront = (): void => {
    if (!restricted) return;
    let now: string | null;
    try {
      const secret = restricted.frontSecret();
      now = secret ? createHash("sha256").update(secret).digest("base64url") : null;
    } catch {
      now = null;
    }
    const before = frontFingerprint;
    frontFingerprint = now;
    if (before === undefined || before === now) return;
    if (live.size === 0) return;
    for (const ws of live) closeFromServer(ws, CLOSE_REAUTH, "The front proof changed");
    console.info(`[pi-studio browser] the front proof changed: closed ${live.size} page(s)`);
  };

  /** How long a member's page stays connected now: the host's time, or the default. */
  const reauthLimitMs = (): number => {
    let raw: number;
    try {
      raw = restricted!.reauthMs();
    } catch {
      raw = DEFAULT_REAUTH_MS;
    }
    return Number.isFinite(raw) && raw > 0 ? Math.min(raw, MAX_TIMER_MS) : DEFAULT_REAUTH_MS;
  };

  const refuse = (socket: Duplex, status: string): void => {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };
  /** An upgrade of Restricted access (see the top of this file). */
  const restrictedUpgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer): void => {
    const route = routeOf(req.headers.host);
    if (!route) return refuse(socket, "421 Misdirected Request");
    if (route.kind === "direct") return refuse(socket, "403 Forbidden");
    checkFront();
    const member = memberOf(req, route);
    if (!member) return refuse(socket, "403 Forbidden");
    if (!originAllowed(route, req.headers.origin)) return refuse(socket, "403 Forbidden");
    const url = new URL(req.url ?? "/", `http://${LISTEN_HOST}`);
    if (url.pathname !== `${base}/ws`) return refuse(socket, "404 Not Found");
    if (!memberMayUse(member.workspaces, restricted!.workspaceId)) {
      return refuse(socket, "403 Forbidden");
    }
    const tabId = url.searchParams.get("tab") ?? "";
    if (!TAB_ID_PATTERN.test(tabId)) return refuse(socket, "404 Not Found");
    accept(req, socket, head, tabId, member);
  };

  server.on("upgrade", (req, socket, head) => {
    if (restricted) return restrictedUpgrade(req, socket, head);
    const url = new URL(req.url ?? "/", `http://${LISTEN_HOST}`);
    if (url.pathname !== `${base}/ws`) return refuse(socket, "404 Not Found");
    const route = routeOf(req.headers.host);
    if (!route) return refuse(socket, "421 Misdirected Request");
    checkAccess();
    if (!originAllowed(route, req.headers.origin)) return refuse(socket, "403 Forbidden");
    if (!keyOffered(req)) return refuse(socket, "403 Forbidden");
    let tabId = "";
    if (tabs) {
      tabId = url.searchParams.get("tab") ?? "";
      if (!TAB_ID_PATTERN.test(tabId)) return refuse(socket, "404 Not Found");
    }
    accept(req, socket, head, tabId, undefined);
  });

  /** Take the page's socket, care for it until it closes, and give it to the acceptor. */
  function accept(
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
    tabId: string,
    member: Member | undefined,
  ): void {
    wss.handleUpgrade(req, socket, head, (ws) => {
      live.add(ws);
      const openedAt = Date.now();
      // A member's page has to come through the front again after the host's time.
      const reauth = member
        ? setTimeout(() => closeFromServer(ws, CLOSE_REAUTH, "Sign in again"), reauthLimitMs())
        : undefined;
      let heardAt = openedAt;
      const heard = (): void => {
        heardAt = Date.now();
      };
      ws.on("pong", heard);
      let protocolError: string | undefined;
      ws.on("error", (error) => {
        // The library closes the socket before it raises this, so closeFromServer would record
        // nothing; the close line reads this instead. Only the error's code is kept, not its text.
        protocolError ??= typeof error.code === "string" ? error.code : "unknown";
        console.warn(
          `[pi-studio browser] page protocol error: tab=${tabId || "-"} code=${protocolError}`,
        );
      });
      ws.on("message", (data, isBinary) => {
        heard();
        if (!isBinary && isProbe(data) && ws.readyState === WebSocket.OPEN) ws.send(PROBE_REPLY);
      });
      let cutFor: "unresponsive" | "backlog" | undefined;
      const cut = (why: "unresponsive" | "backlog"): void => {
        cutFor ??= why;
        ws.terminate();
      };
      const pinger = setInterval(() => {
        const limit = unresponsiveLimitMs(
          options.unresponsiveTimeoutMs?.() ?? DEFAULT_UNRESPONSIVE_TIMEOUT_MS,
        );
        if (limit > 0 && Date.now() - heardAt > limit) {
          cut("unresponsive");
          return;
        }
        ws.ping();
      }, PING_INTERVAL_MS);
      ws.on("close", (code) => {
        clearInterval(pinger);
        if (reauth) clearTimeout(reauth);
        live.delete(ws);
        const now = Date.now();
        const sentCode = closedByServer.get(ws);
        const reason =
          cutFor ??
          (sentCode !== undefined
            ? `server-closed code=${sentCode}`
            : protocolError !== undefined
              ? `protocol-error code=${protocolError}`
              : code === 1006
                ? "network"
                : `page-closed code=${code}`);
        console.info(
          `[pi-studio browser] page closed: tab=${tabId || "-"} connected=${seconds(now - openedAt)}s silent=${seconds(now - heardAt)}s reason=${reason}`,
        );
        if (live.size === 0) onNoneLive?.();
      });
      const channel: FaceChannel = {
        send: (text) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(text);
          if (ws.bufferedAmount > MAX_BUFFERED_BYTES) cut("backlog");
        },
        close: (code, reason) => closeFromServer(ws, code, reason),
        onMessage: (listener) =>
          ws.on("message", (data, isBinary) => {
            if (isBinary) {
              closeFromServer(ws, 1003, "Text frames only");
              return;
            }
            if (isProbe(data)) return;
            listener(data.toString("utf8"));
          }),
        onClose: (listener) => ws.on("close", () => listener()),
      };
      try {
        if (member) options.acceptor.attachFace(channel, tabId, member);
        else options.acceptor.attachFace(channel, tabId);
      } catch (error) {
        console.error("[pi-studio browser] attaching a page failed:", error);
        closeFromServer(ws, 1011, "Server error");
      }
    });
  }

  port = await listenOnFirstFree(server, candidates);
  base = tabs ? `/p/${port}${restricted ? `/w/${restricted.workspaceId}` : ""}` : "";
  checkAccess();
  checkFront();
  const accessTimer =
    access || restricted
      ? setInterval(
          restricted ? checkFront : checkAccess,
          options.accessCheckIntervalMs ?? PING_INTERVAL_MS,
        )
      : undefined;
  accessTimer?.unref();

  let closing: Promise<void> | undefined;
  return {
    port,
    runId,
    checkAccess,
    issueUrl: (issue = {}) => {
      if (restricted) throw new Error("Restricted access has no one-time URLs");
      if (tabs) {
        if (issue.tabId === undefined) throw new Error("This server needs a tab for each URL");
        if (!TAB_ID_PATTERN.test(issue.tabId)) throw new Error("Not a tab id");
      } else if (issue.tabId !== undefined) {
        throw new Error("This server serves one chat page, not tabs");
      }
      if (issue.ttlMs !== undefined && !(Number.isFinite(issue.ttlMs) && issue.ttlMs > 0)) {
        throw new Error("The lifetime of a URL must be a positive number of milliseconds");
      }
      return `http://${LISTEN_HOST}:${port}${issueToken(issue.tabId, issue.ttlMs)}`;
    },
    close: (code = CLOSE_SHUTDOWN) =>
      (closing ??= (async () => {
        if (accessTimer) clearInterval(accessTimer);
        const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
        for (const ws of live) closeFromServer(ws, code, "The server stopped");
        if (live.size > 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, CLOSE_GRACE_MS);
            onNoneLive = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        }
        for (const ws of live) ws.terminate();
        wss.close();
        server.closeAllConnections();
        await stopped;
      })()),
  };
}
