// page.ts — the page the browser servers serve: the chat webview's shell (webview-html.ts getHtml)
// with an inline shim that gives the webview its VS Code API over a WebSocket.
//
// The shim must run before webview.js: webview-entry.ts starts only when acquireVsCodeApi exists.
// The face id is left empty; the host stamps every message with the connection's own id.
//
// The extension's chat server and the separate web host serve this one page and differ only in
// the options below: the tab the page shows, the WebSocket path, and what each close code means.

import { randomBytes } from "node:crypto";
import { SESSION_STATUS_DOT, type SessionStatus } from "../webview/session-status.ts";
import { DEVICE_HEADER } from "./access.ts";
import { CLOSE_MESSAGE_TOO_BIG, CLOSE_REAUTH, CLOSE_TAB_CLOSED } from "./close-codes.ts";

/** Script, style and font files the page may load, served from dist/. */
export const STATIC_FILES = [
  "webview.js",
  "webview.css",
  "pi-web-ui.css",
  "web-theme.css",
] as const;

export type StaticFile = (typeof STATIC_FILES)[number];

/**
 * Each static file's version (the hash of its content) as the server read it; a page puts it in
 * the file's URL, and the server lets the browser keep a URL that names the current version for
 * good. A file left out gets a URL without one.
 */
export type StaticVersions = Readonly<Partial<Record<StaticFile, string>>>;

/** The URL of a static file under `basePath`, with its version when it is known. */
function staticUrl(file: StaticFile, versions: StaticVersions | undefined, basePath = ""): string {
  const version = versions?.[file];
  const url = `${basePath}/static/${file}`;
  return version ? `${url}?v=${encodeURIComponent(version)}` : url;
}

/**
 * The `kind` of the one frame the server sends that is not a chat event: the VS Code tab the page
 * shows changed. The shim takes it out of the stream and fixes the page's address; the webview
 * never sees it.
 */
export const PAGE_TAB_KIND = "pi_browser_tab";

/**
 * The `kind` of the frame the server sends to title the page: `{ kind, title }`, the name of the tab
 * the page shows. The shim takes it out of the stream and sets the browser tab's title; the webview
 * never sees it.
 */
export const PAGE_TITLE_KIND = "pi_browser_title";

/**
 * The `kind` of the frame the page sends when it comes back to the front, to learn whether its
 * connection still works, and of the one the server answers it with. The server answers a probe
 * itself and passes it to no listener of the host; the shim takes the reply out of the stream, so
 * the webview sees neither frame.
 */
export const PAGE_PROBE_KIND = "pi_browser_probe";
export const PAGE_PROBE_REPLY_KIND = "pi_browser_probe_reply";

/** How long the page waits for the reply to a probe before it gives the connection up. */
export const PAGE_PROBE_TIMEOUT_MS = 10_000;

/** The characters a tab id may have, as a path segment and as a query value. */
export const TAB_ID_PATTERN = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,127}$/;

/**
 * How the page shows the server its connection key: the WebSocket subprotocol is this prefix and
 * the key, and the "/ping" request carries the key in this header. The key reaches the page in
 * the redirect fragment of a one-time URL, "#c=<key>", and the page keeps it in sessionStorage.
 */
export const KEY_PROTOCOL_PREFIX = "pi.";
export const KEY_HEADER = "x-pi-key";

/** The name a Power access page keeps the device credential under, in localStorage. */
export const DEVICE_ITEM = "pi-power-device";

/** What the page says, by what happened to its connection. */
export interface PageTexts {
  /** The banner for a close code. A code with no entry shows "Reconnecting...". */
  readonly closeBanners: Readonly<Record<number, string>>;
  /** Close codes that stop reconnecting and automatic reload; tab close may navigate away. */
  readonly stopCodes: readonly number[];
  /** The banner when the server answers again, but no longer takes this page's key. */
  readonly unreachableBanner: string;
  /** The banner of a page that has no key: it was opened without the one-time URL. */
  readonly notSignedInMessage: string;
}

export interface PageOptions extends PageTexts {
  /** Must match the response's Content-Security-Policy. */
  readonly nonce: string;
  /** The VS Code tab the page shows; "" for a page that is not tied to a tab. */
  readonly tabId: string;
  /** The path (and query) the page opens its WebSocket on. */
  readonly wsPath: string;
  /**
   * The path the chat and start routes are under: `/p/<port>` for an extension window's server, which a
   * reverse proxy serves next to the other windows' at one origin; empty for the web host. The page's
   * static files, the shim's `/ping` and `/s/<tab>`, and the names it keeps in sessionStorage
   * follow it. The directory link goes to the root instead. Empty (or absent) keeps the paths
   * and names at the root.
   */
  readonly basePath?: string;
  /**
   * What the page's window name starts with: the window is named `<prefix>t-<tabId>`, so that a link
   * of the start URL's list with that target opens in it again. Empty (or absent) leaves the window
   * unnamed.
   */
  readonly windowNamePrefix?: string;
  readonly staticVersions?: StaticVersions;
  /**
   * The session list of Power access (`<basePath>/`): the page's way back to it, and, with the
   * device credential, its way to open its tab again when the server no longer takes its key.
   * Absent for a page that has none.
   */
  readonly sessionListPath?: string;
  /**
   * A Restricted access page: it comes through the front and has no key. When its socket is closed
   * with CLOSE_REAUTH it asks the server through the front at once, and when the front or the server
   * refuses (or later, after a lost connection) it shows this and stops. Absent for other pages.
   */
  readonly frontRefusedBanner?: string;
  /**
   * A Restricted access page: it keeps the write token of each session it was given in
   * sessionStorage and sends it in `write_claim` as the first frame of every connection, tells the
   * webview it is such a page, links its stop banner to the session list, and says what a close
   * with CLOSE_MESSAGE_TOO_BIG means (MESSAGE_TOO_BIG_BANNER) unless `closeBanners` says it.
   */
  readonly restricted?: boolean;
  /**
   * A Restricted access page: the path its download links are under (`<basePath>/files/`), which
   * the page gives its webview in PAGE_FILES_GLOBAL. Ignored for other pages.
   */
  readonly filesPath?: string;
}

/** The name of the global the page's webview reads to know a Restricted access page. */
export const PAGE_HOST_GLOBAL = "__PI_PAGE_HOST__";

/**
 * The name of the global a Restricted access page gives its webview the path of its download
 * links in (`<basePath>/files/`): a link is that path, the session id, and `?path=` the file.
 */
export const PAGE_FILES_GLOBAL = "__PI_FILES_PATH__";

/**
 * What a Restricted access page says when its socket is closed with CLOSE_MESSAGE_TOO_BIG, before
 * it reloads: the message it sent (attachments included) was over the server's limit.
 */
export const MESSAGE_TOO_BIG_BANNER =
  "The message you sent was too large. Remove some attachments and send it again.";

/**
 * The name of the global the shim keeps the last `write_lock` frame in, for a webview that starts
 * after it arrived (the frame answers the shim's own first frame, which may go before the webview
 * listens).
 */
export const PAGE_WRITE_LOCK_GLOBAL = "__PI_WRITE_LOCK__";

/**
 * The name of the global the shim keeps what its connection is in (a Restricted access page only):
 * "open", "reconnecting" (the socket closed and the page waits to reload) or "stopped" (the page
 * stays closed). The webview reads it when it starts, and the event ({@link PAGE_CONNECTION_EVENT},
 * on window, `detail.state`) tells it of every change after.
 */
export const PAGE_CONNECTION_GLOBAL = "__PI_PAGE_CONNECTION__";
export const PAGE_CONNECTION_EVENT = "pi-page-connection";

/** What the stop banner of a Restricted access page links to the session list with. */
export const BACK_TO_LIST_TEXT = "Open the list of chats";

/**
 * The tab icon of every page: the tile of `assets/icon.svg` with a larger symbol, so that it still
 * reads at 16px. A `data:` URL, which the `img-src` of each page's Content-Security-Policy allows
 * (the chat page's, START_PAGE_CSP and the Power access pages').
 */
export const FAVICON_DATA_URL = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 800 800"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4C86EC"/><stop offset="1" stop-color="#3A6FE3"/></linearGradient></defs><rect width="800" height="800" rx="150" fill="url(#g)"/><g transform="translate(400 400) scale(0.8) translate(-400 -400)"><path fill="#FFFFFF" d="M60 380A340 320 0 0 1 740 380V708A32 32 0 0 1 708 740H92A32 32 0 0 1 60 708ZM124 388H676V380A276 256 0 0 0 124 380ZM124 452V676H265V452ZM329 452V676H471V452ZM535 452V676H676V452Z"/></g></svg>',
)}`;

export function newNonce(): string {
  return randomBytes(16).toString("base64");
}

/** JSON that is safe inside an inline <script>: nothing in it can end the element or the line. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll(" ", "\\u2028")
    .replaceAll(" ", "\\u2029");
}

/** The browser half of the transport: acquireVsCodeApi over the WebSocket. */
const SHIM = String.raw`(function () {
  var CONFIG = __PI_SHIM_CONFIG__;
  var TAB_ID = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,127}$/;
  var queue = [];
  var socket;
  var acquired = false;
  var stopped = false;
  var closeRequested = false;
  var currentTab = CONFIG.tabId;
  var probeTimer;
  // Behind a reverse proxy every window's pages share one origin, so the names in sessionStorage
  // carry the base path: a page does not take another window's key or state.
  var STORAGE_SUFFIX = CONFIG.basePath ? ":" + CONFIG.basePath : "";
  var STATE_KEY = "pi-web-state" + STORAGE_SUFFIX;
  var KEY_ITEM = "pi-web-key" + STORAGE_SUFFIX;
  // Restricted access: the write token of each session this tab was given, by session id. It stays
  // with this browser tab (a reload keeps it; another tab has its own), and never goes in the URL.
  var WRITE_TOKEN_ITEM = "pi-write-token" + STORAGE_SUFFIX + ":";
  var WRITE_TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

  function writeToken(sessionId) {
    if (!TAB_ID.test(sessionId)) return "";
    try {
      var token = sessionStorage.getItem(WRITE_TOKEN_ITEM + sessionId) || "";
      return WRITE_TOKEN.test(token) ? token : "";
    } catch (e) {
      return "";
    }
  }
  function keepWriteToken(sessionId, token) {
    if (!TAB_ID.test(sessionId) || !WRITE_TOKEN.test(token)) return;
    try {
      sessionStorage.setItem(WRITE_TOKEN_ITEM + sessionId, token);
    } catch (e) {}
  }

  // The connection key comes from the redirect or this tab's earlier load, and leaves the address
  // at once. Storage names keep different windows behind a proxy apart.
  function takeKey() {
    var m = /^#c=([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (m) {
      try {
        sessionStorage.setItem(KEY_ITEM, m[1]);
      } catch (e) {}
      try {
        history.replaceState(null, "", location.pathname + location.search);
      } catch (e) {}
      return m[1];
    }
    try {
      return sessionStorage.getItem(KEY_ITEM) || "";
    } catch (e) {
      return "";
    }
  }
  var key = takeKey();
  if (CONFIG.sessionListPath) window.__PI_START_LIST_PATH__ = CONFIG.sessionListPath;

  // The server answers again but no longer takes this page's key (it started again). With a
  // device credential of Power access, ask for a one-time URL of this page's tab and go there;
  // without one, say so.
  function reopen() {
    var device = "";
    try {
      device = localStorage.getItem(CONFIG.deviceItem) || "";
    } catch (e) {}
    if (!CONFIG.sessionListPath || !device || !TAB_ID.test(currentTab)) {
      banner(CONFIG.unreachableBanner);
      return;
    }
    var headers = { "Content-Type": "application/json" };
    headers[CONFIG.deviceHeader] = device;
    fetch(CONFIG.basePath + "/api/open", {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      headers: headers,
      body: JSON.stringify({ tabId: currentTab }),
    }).then(function (res) {
      var renewed = res.headers.get(CONFIG.deviceHeader);
      if (renewed) {
        try {
          localStorage.setItem(CONFIG.deviceItem, renewed);
        } catch (e) {}
      }
      if (!res.ok) throw new Error("refused");
      return res.json();
    }).then(
      function (data) {
        if (data && typeof data.url === "string" && data.url.indexOf(CONFIG.basePath + "/?t=") === 0) location.replace(data.url);
        else banner(CONFIG.unreachableBanner);
      },
      function () {
        banner(CONFIG.unreachableBanner);
      },
    );
  }

  // A Restricted access page tells its webview what the connection is: the webview's input box
  // cannot send through a closed socket, and the page never opens another in its place (it
  // reloads, or it stays as it is).
  function connection(state) {
    if (!CONFIG.restricted) return;
    window[CONFIG.connectionGlobal] = state;
    window.dispatchEvent(new CustomEvent(CONFIG.connectionEvent, { detail: { state: state } }));
  }

  // toList: a Restricted access page that stopped links the session list after the text.
  function banner(text, toList) {
    var el = document.getElementById("pi-web-banner");
    if (!el) {
      el = document.createElement("div");
      el.id = "pi-web-banner";
      document.body.appendChild(el);
    }
    el.textContent = text;
    if (text && toList && CONFIG.restricted && CONFIG.sessionListPath) {
      var link = document.createElement("a");
      link.href = CONFIG.sessionListPath;
      link.textContent = CONFIG.backToListText;
      el.appendChild(document.createTextNode(" "));
      el.appendChild(link);
    }
    el.hidden = !text;
  }

  // After an unexpected close, wait for the host to answer again, then reload the page so the
  // webview starts over with a new face. A reload while the host is down would lose this script.
  // The host is asked whether it still takes this page's key: a restarted host has a new one.
  function waitAndReload(delayMs) {
    setTimeout(function () {
      var headers = {};
      headers[CONFIG.keyHeader] = key;
      var init = { cache: "no-store", headers: headers };
      // A Restricted access page asks through the front, without a key. A redirect (to a sign-in
      // page) or a refusal means the member has to sign in again; a server error is waited out.
      if (CONFIG.frontRefusedBanner) init = { cache: "no-store", redirect: "manual" };
      fetch(CONFIG.basePath + "/ping", init).then(
        function (res) {
          if (res.ok) location.reload();
          else if (!CONFIG.frontRefusedBanner) reopen();
          else if (res.status >= 500) waitAndReload(Math.min(Math.max(delayMs, 1000) * 2, 30000));
          else {
            stopped = true;
            connection("stopped");
            banner(CONFIG.frontRefusedBanner);
          }
        },
        function () {
          waitAndReload(Math.min(Math.max(delayMs, 1000) * 2, 30000));
        },
      );
    }, delayMs);
  }

  // The window is named for the tab it shows, so that a link of the start URL's list that targets
  // that name opens in this window instead of a new one. No prefix, no name.
  function nameWindow(tabId) {
    if (!CONFIG.windowNamePrefix || !TAB_ID.test(tabId)) return;
    try {
      window.name = CONFIG.windowNamePrefix + "t-" + tabId;
    } catch (e) {}
  }

  function stopProbe() {
    if (probeTimer === undefined) return;
    clearTimeout(probeTimer);
    probeTimer = undefined;
  }

  // The page came back to the front (the screen turned on, the browser tab was switched back to):
  // a connection that died while it was away shows no sign of it, so ask the server. One probe
  // waits at a time. Without its reply in time, the socket is let go of and the page takes the path
  // of a lost connection: wait for the host, then reload.
  function checkConnection() {
    if (stopped || probeTimer !== undefined || !socket || socket.readyState !== 1) return;
    socket.send(JSON.stringify({ kind: CONFIG.probeKind }));
    probeTimer = setTimeout(function () {
      probeTimer = undefined;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.close();
      connection("reconnecting");
      banner("Reconnecting...");
      waitAndReload(1000);
    }, CONFIG.probeTimeoutMs);
  }

  function connect() {
    if (!key && !CONFIG.frontRefusedBanner) {
      stopped = true;
      banner(CONFIG.notSignedInMessage);
      return;
    }
    // A Restricted access page has no key: the front vouches for it.
    socket = new WebSocket(
      (location.protocol === "https:" ? "wss://" : "ws://") + location.host + CONFIG.wsPath,
      CONFIG.frontRefusedBanner ? [] : [CONFIG.keyProtocolPrefix + key],
    );
    socket.onopen = function () {
      connection("open");
      banner("");
      // Restricted access: the first frame asks for the write lock of the session this page shows,
      // with the token this tab was given for it, if any.
      if (CONFIG.restricted) {
        var claim = { kind: "write_claim" };
        var token = writeToken(currentTab);
        if (token) claim.token = token;
        socket.send(JSON.stringify(claim));
      }
      queue.splice(0).forEach(function (text) {
        socket.send(text);
      });
    };
    socket.onmessage = function (event) {
      var data;
      try {
        data = JSON.parse(event.data);
      } catch (e) {
        return;
      }
      // The server's answer to a probe: the connection works. Not for the webview.
      if (data && data.kind === CONFIG.probeReplyKind) {
        stopProbe();
        return;
      }
      // The name of the tab this page shows: the browser tab's title. Not for the webview.
      if (data && data.kind === CONFIG.titleKind) {
        if (typeof data.title === "string") {
          document.title = data.title ? data.title + " \u2014 Pi" : "Pi";
        }
        return;
      }
      // The tab this page shows changed (the chat followed a /new): keep the address and the window
      // name on it, so a reload does not bring back the old tab and the list finds this window by
      // the new one. This frame is not for the webview.
      if (data && data.kind === CONFIG.tabKind) {
        if (typeof data.tabId === "string" && TAB_ID.test(data.tabId)) {
          currentTab = data.tabId;
          try {
            history.replaceState(null, "", CONFIG.basePath + "/s/" + data.tabId);
          } catch (e) {}
          nameWindow(data.tabId);
        }
        return;
      }
      // The write lock of the session this page shows: keep the writer's token, and the frame for a
      // webview that does not listen yet. The webview gets it too. It names the session the page
      // shows, also when the page was opened as a new chat: the address follows it, so a reload
      // opens this session again with its token.
      if (CONFIG.restricted && data && data.kind === "write_lock" && typeof data.sessionId === "string") {
        if (typeof data.token === "string") keepWriteToken(data.sessionId, data.token);
        if (TAB_ID.test(data.sessionId) && data.sessionId !== currentTab) {
          currentTab = data.sessionId;
          try {
            history.replaceState(null, "", CONFIG.basePath + "/s/" + data.sessionId);
          } catch (e) {}
          nameWindow(data.sessionId);
        }
        window[CONFIG.writeLockGlobal] = data;
      }
      window.dispatchEvent(new MessageEvent("message", { data: data }));
    };
    socket.onclose = function (event) {
      stopProbe();
      if (stopped) return;
      var text = CONFIG.closeBanners[String(event.code)];
      if (CONFIG.stopCodes.indexOf(event.code) !== -1) {
        stopped = true;
        connection("stopped");
        if (event.code === CONFIG.tabClosedCode && closeRequested && typeof window.__PI_START_LIST_PATH__ === "string") {
          location.replace(window.__PI_START_LIST_PATH__);
          return;
        }
        banner(text || "", true);
        return;
      }
      connection("reconnecting");
      banner(text || "Reconnecting...");
      // Time to come through the front again: ask at once.
      waitAndReload(CONFIG.frontRefusedBanner && event.code === CONFIG.reauthCode ? 0 : 1000);
    };
  }

  window.acquireVsCodeApi = function () {
    if (acquired) throw new Error("acquireVsCodeApi can be called only once");
    acquired = true;
    return {
      postMessage: function (msg) {
        // Links open here, in the browser: the host never opens one for the page.
        if (msg && msg.kind === "open_external") {
          try {
            var protocol = new URL(msg.url).protocol;
            if (protocol === "http:" || protocol === "https:") window.open(msg.url, "_blank", "noopener,noreferrer");
          } catch (e) {}
          return;
        }
        if (msg && msg.kind === "browser_close_tab") closeRequested = true;
        var text = JSON.stringify(msg);
        if (socket && socket.readyState === 1) socket.send(text);
        else queue.push(text);
      },
      getState: function () {
        try {
          var s = sessionStorage.getItem(STATE_KEY);
          return s ? JSON.parse(s) : undefined;
        } catch (e) {
          return undefined;
        }
      },
      setState: function (state) {
        try {
          sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
        } catch (e) {}
      },
    };
  };

  // iOS Safari moves the whole page to keep a focused field above the keyboard, and the page has
  // no scroll of its own to move it back (body is overflow:hidden): the top of the chat stays out
  // of sight. Once no field has the focus, put the page back at the top.
  function isField(el) {
    return !!el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT" || el.isContentEditable);
  }
  document.addEventListener("focusout", function () {
    setTimeout(function () {
      if (isField(document.activeElement)) return;
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    }, 100);
  });

  // The same Safari shrinks only the visual viewport when the keyboard opens, so the page (100dvh)
  // stays taller than what shows, and a swipe pans past the page's bottom edge into blank space.
  // While a field has the focus, size the page to the visual viewport (web-theme.css reads
  // --pi-vvh) and keep the window at the top. A pinch-zoomed page is left alone.
  var vv = window.visualViewport;
  if (vv) {
    var fit = function () {
      var root = document.documentElement;
      if (!isField(document.activeElement) || Math.abs(vv.scale - 1) > 0.01) {
        root.style.removeProperty("--pi-vvh");
        return;
      }
      root.style.setProperty("--pi-vvh", vv.height + "px");
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    };
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
    document.addEventListener("focusin", function () { setTimeout(fit, 50); });
    document.addEventListener("focusout", function () { setTimeout(fit, 100); });
  }

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") checkConnection();
  });
  window.addEventListener("pageshow", function (event) {
    if (event.persisted) checkConnection();
  });

  nameWindow(CONFIG.tabId);
  connect();
})();`;

/** The shim with this page's options filled in. */
export function renderShim(options: PageOptions): string {
  const config = {
    wsPath: options.wsPath,
    basePath: options.basePath ?? "",
    closeBanners: options.restricted
      ? { [CLOSE_MESSAGE_TOO_BIG]: MESSAGE_TOO_BIG_BANNER, ...options.closeBanners }
      : options.closeBanners,
    stopCodes: options.stopCodes,
    tabClosedCode: CLOSE_TAB_CLOSED,
    unreachableBanner: options.unreachableBanner,
    notSignedInMessage: options.notSignedInMessage,
    tabId: options.tabId,
    windowNamePrefix: options.windowNamePrefix ?? "",
    tabKind: PAGE_TAB_KIND,
    titleKind: PAGE_TITLE_KIND,
    probeKind: PAGE_PROBE_KIND,
    probeReplyKind: PAGE_PROBE_REPLY_KIND,
    probeTimeoutMs: PAGE_PROBE_TIMEOUT_MS,
    keyProtocolPrefix: KEY_PROTOCOL_PREFIX,
    keyHeader: KEY_HEADER,
    sessionListPath: options.sessionListPath ?? "",
    deviceHeader: DEVICE_HEADER,
    deviceItem: DEVICE_ITEM,
    frontRefusedBanner: options.frontRefusedBanner ?? "",
    reauthCode: CLOSE_REAUTH,
    restricted: options.restricted === true,
    writeLockGlobal: PAGE_WRITE_LOCK_GLOBAL,
    connectionGlobal: PAGE_CONNECTION_GLOBAL,
    connectionEvent: PAGE_CONNECTION_EVENT,
    backToListText: BACK_TO_LIST_TEXT,
  };
  return SHIM.replace("__PI_SHIM_CONFIG__", () => scriptJson(config));
}

/** The chat page. */
export function getWebHtml(options: PageOptions): string {
  const { nonce } = options;
  const base = options.basePath ?? "";
  return /* html */ `<!DOCTYPE html>
<html lang="en" class="dark" style="height:100vh;height:100dvh;margin:0;padding:0">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Pi</title>
  <link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URL}">
  <link rel="stylesheet" href="${escapeHtml(staticUrl("pi-web-ui.css", options.staticVersions, base))}">
  <link rel="stylesheet" href="${escapeHtml(staticUrl("webview.css", options.staticVersions, base))}">
  <link rel="stylesheet" href="${escapeHtml(staticUrl("web-theme.css", options.staticVersions, base))}">
</head>
<body class="dark" style="height:100vh;height:100dvh;margin:0;padding:0;overflow:hidden">
  <div id="app" style="height:100vh;height:100dvh"></div>
  <script nonce="${nonce}">
    window.__PI_SURFACE_ID__ = "";
    window.__PI_TAB_ID__ = ${scriptJson(options.tabId)};
    window.__PI_SURFACE_KIND__ = "editor";
    window.__PI_DEFAULT_SIMPLE_MODE__ = true;${options.restricted ? `\n    window.${PAGE_HOST_GLOBAL} = "restricted";` : ""}${options.restricted && options.filesPath ? `\n    window.${PAGE_FILES_GLOBAL} = ${scriptJson(options.filesPath)};` : ""}
  </script>
  <script nonce="${nonce}">${renderShim(options)}</script>
  <script nonce="${nonce}" src="${escapeHtml(staticUrl("webview.js", options.staticVersions, base))}"></script>
</body>
</html>`;
}

/** A session id of the session list: what the host looks the session up by, nothing more. */
export const SESSION_ID_PATTERN = TAB_ID_PATTERN;

/** How many of the workspace's other sessions one page of the session list shows. */
export const START_PAGE_SIZE = 30;

/** A session as the session list shows it; the host has made every text ready to show. */
export interface StartRow {
  readonly sessionId: string;
  /**
   * The VS Code tab that shows the session; only on the rows of VS Code's open tabs. The row's link
   * opens in the window the page of that tab names itself.
   */
  readonly tabId?: string;
  readonly title: string;
  /** When it was last changed and how many messages it has. */
  readonly meta?: string;
  /** The project its taskflow state file records, shown before `meta`; absent when it has none. */
  readonly project?: string;
  /** The tab VS Code shows now. */
  readonly active?: boolean;
  /** The session's state (rows of VS Code's open tabs only), as when the list was made. */
  readonly status?: SessionStatus;
}

/** The session list: VS Code's chat tabs, then one page of the workspace's other sessions. */
export interface StartList {
  /** VS Code's chat tabs, in the order of its tab strip. */
  readonly open: readonly StartRow[];
  /** The page asked for of the other sessions, newest first. */
  readonly recent: readonly StartRow[];
  /** How many other sessions there are in all. */
  readonly recentTotal: number;
  /** The page `recent` is (from 1), after the host brought it within `pageCount`. */
  readonly page: number;
  readonly pageCount: number;
  /** The name of the VS Code window the list is of; it titles the list. Absent when it has none. */
  readonly workspace?: string;
}

/**
 * The Content-Security-Policy of the pages without script: the theme's style sheet, plain links
 * and the tab icon ({@link FAVICON_DATA_URL}).
 */
export const START_PAGE_CSP =
  "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Text for an HTML text node or a double-quoted attribute. */
function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function startPage(
  title: string,
  body: string,
  versions?: StaticVersions,
  basePath = "",
  script?: { readonly nonce: string; readonly code: string },
  themed = true,
): string {
  const theme = themed
    ? `\n  <link rel="stylesheet" href="${escapeHtml(staticUrl("web-theme.css", versions, basePath))}">`
    : "";
  return /* html */ `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URL}">${theme}
  <style>
    body { margin: 0; }
    main { box-sizing: border-box; max-width: 48rem; margin: 0 auto; padding: 1.5rem 16px 3rem; }
    a { color: var(--vscode-textLink-foreground); }
    .top { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 1.5rem; }
    .tools { display: flex; align-items: center; gap: 0.75rem; min-width: 0; margin-left: auto; }
    .visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; border: 0;
      overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; }
    .menu { position: relative; flex: none; max-width: 100%; }
    .menu summary { display: flex; align-items: center; gap: 0.35rem; max-width: 12rem; padding: 0.3rem 0.5rem;
      border-radius: 4px; cursor: pointer; list-style: none; }
    .menu summary::-webkit-details-marker { display: none; }
    .menu summary:hover { background: var(--vscode-list-hoverBackground); }
    .menu .menu-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .menu .menu-list { position: absolute; z-index: 10; top: 100%; right: 0; box-sizing: border-box; width: max-content; min-width: 14rem;
      max-width: min(22rem, calc(100vw - 32px)); margin: 0.25rem 0 0; padding: 0.25rem 0; list-style: none;
      background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-editorWidget-border);
      border-radius: 4px; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35); }
    .menu .menu-list a, .menu .menu-list li[aria-current] { display: flex; align-items: baseline;
      justify-content: space-between; gap: 0.75rem; padding: 0.4rem 0.75rem; color: var(--vscode-foreground);
      text-decoration: none; }
    .menu .menu-list a:hover { background: var(--vscode-list-hoverBackground); }
    .menu .menu-list li[aria-current] { font-weight: 600; }
    .menu .menu-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .menu .menu-port { flex: none; font-size: 0.85em; font-weight: 400; opacity: 0.7; }
    .menu .menu-all { margin-top: 0.25rem; border-top: 1px solid var(--vscode-editorWidget-border); padding-top: 0.25rem; }
    h1 { font-size: 1.5rem; font-weight: 600; margin: 0; }
    h2 { font-size: 0.85rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.7; margin: 1.5rem 0 0.5rem; }
    .new { padding: 0.4rem 0.9rem; border-radius: 4px; text-decoration: none; white-space: nowrap;
      background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .new:hover { background: var(--vscode-button-hoverBackground); }
    .rows { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--vscode-editorWidget-border); }
    .rows li { border-bottom: 1px solid var(--vscode-editorWidget-border); }
    .row { display: block; padding: 0.6rem 0.75rem; color: var(--vscode-foreground); text-decoration: none; }
    .row:hover { background: var(--vscode-list-hoverBackground); }
    .line { display: flex; align-items: center; gap: 0.5rem; min-width: 0; }
    .title { flex: 1; min-width: 0; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow-wrap: anywhere; font-size: 1.05em; }
    .status { flex: none; }
    .badge { flex: none; padding: 0.05rem 0.45rem; border-radius: 8px; font-size: 0.8em;
      background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
    .meta { margin-top: 0.2rem; font-size: 0.85em; opacity: 0.7; }
    .project { margin-right: 0.25rem; padding: 0 0.4rem; border: 1px solid var(--vscode-editorWidget-border); border-radius: 4px; }
    .pager { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; margin-top: 0.75rem; font-size: 0.9em; }
    .pager .count { opacity: 0.7; }
    .empty { opacity: 0.7; }
  </style>
</head>
<body class="dark">
<main${script ? ' id="pi-start"' : ""}>
${body}
</main>${script ? `\n<script nonce="${escapeHtml(script.nonce)}">${script.code}</script>` : ""}
</body>
</html>`;
}

/**
 * The window a row's link opens in, so that a chat that is open in a browser tab is shown there
 * again: the name the page of the row's tab gives its window (`<prefix>t-<tabId>`), or, for a
 * session no tab shows, a name of the session (`<prefix>s-<sessionId>`). None when there is no
 * prefix or the id is not one a page could name its window after (the link then opens where it is).
 */
function rowWindowName(row: StartRow, prefix: string): string | undefined {
  if (!prefix) return undefined;
  if (row.tabId !== undefined) {
    return TAB_ID_PATTERN.test(row.tabId) ? `${prefix}t-${row.tabId}` : undefined;
  }
  return SESSION_ID_PATTERN.test(row.sessionId) ? `${prefix}s-${row.sessionId}` : undefined;
}

/** The window the page's script opens a link's chat in (see rowWindowName). */
function windowAttribute(name: string | undefined): string {
  return name === undefined ? "" : ` data-window="${escapeHtml(name)}"`;
}

function startRowHtml(row: StartRow, prefix: string): string {
  const open = ` data-open="session" data-session="${escapeHtml(row.sessionId)}"`;
  const target = windowAttribute(rowWindowName(row, prefix));
  const title = escapeHtml(row.title || "(Untitled chat)");
  const badge = row.active ? `<span class="badge">Active in VS Code</span>` : "";
  const mark = row.status ? SESSION_STATUS_DOT[row.status] : undefined;
  const status = mark
    ? `<span class="status" role="img" style="color:${escapeHtml(mark.color)}" title="${escapeHtml(mark.label)}" aria-label="${escapeHtml(mark.label)}">●</span>`
    : "";
  const project = row.project ? `<span class="project">${escapeHtml(row.project)}</span>` : "";
  const meta =
    project || row.meta
      ? `<div class="meta">${project}${project && row.meta ? " " : ""}${row.meta ? escapeHtml(row.meta) : ""}</div>`
      : "";
  return `      <li><a class="row" href="#"${open}${target}><div class="line">${status}<span class="title">${title}</span>${badge}</div>${meta}</a></li>`;
}

function startRowsHtml(rows: readonly StartRow[], prefix: string): string {
  return `    <ul class="rows">\n${rows.map((row) => startRowHtml(row, prefix)).join("\n")}\n    </ul>`;
}

/** The links under the other sessions: newer and older pages, where the page is, and all of them. */
function startPagerHtml(list: StartList): string {
  const link = (attribute: string, text: string): string =>
    `<a href="#" ${attribute}>${escapeHtml(text)}</a>`;
  const first = (list.page - 1) * START_PAGE_SIZE + 1;
  const last = first + list.recent.length - 1;
  const parts = [
    list.page > 1 ? link(`data-page="${list.page - 1}"`, "← Newer") : "",
    `<span class="count">${first}–${last} of ${list.recentTotal}</span>`,
    list.page < list.pageCount ? link(`data-page="${list.page + 1}"`, "Older →") : "",
    link(`data-all="1"`, `Show all (${list.recentTotal})`),
  ].filter((part) => part !== "");
  return `    <nav class="pager">${parts.join("")}</nav>`;
}

/** A window in the menu on the session list: where it goes and which window it is. */
export interface WindowMenuRow {
  /** The window's session list, in the form of the route the page was asked on. */
  readonly href: string;
  /** The name of the VS Code window; "" when it has none. */
  readonly title: string;
  readonly port: number;
  /** The window whose server renders the page; it is shown, not linked. */
  readonly current: boolean;
}

/**
 * The menu at the top of the session list and of its "no longer in this workspace" page: the other
 * windows' session lists, and the entry page. A `<details>`, so it does not close when the page
 * outside it is pressed. It is at the top right, after "New chat".
 */
export interface WindowMenu {
  /** Shown next to the menu button: the name of this window. */
  readonly label?: string;
  readonly windows: readonly WindowMenuRow[];
  /** The entry page, "/". */
  readonly allHref: string;
}

function windowMenuHtml(menu: WindowMenu): string {
  const items = menu.windows.map((row) => {
    const name = `<span class="menu-name">${escapeHtml(row.title || "(Untitled window)")}</span>`;
    return row.current
      ? `          <li aria-current="page">${name}<span class="menu-port">Port ${row.port} · this window</span></li>`
      : `          <li><a href="${escapeHtml(row.href)}">${name}<span class="menu-port">Port ${row.port}</span></a></li>`;
  });
  items.push(
    `          <li class="menu-all"><a href="${escapeHtml(menu.allHref)}">All windows</a></li>`,
  );
  const label = menu.label
    ? `: </span><span class="menu-label">${escapeHtml(menu.label)}</span>`
    : `</span>`;
  return `      <details class="menu">
        <summary><span aria-hidden="true">☰</span> <span class="visually-hidden">Switch window${label} <span aria-hidden="true">▾</span></summary>
        <ul class="menu-list">
${items.join("\n")}
        </ul>
      </details>`;
}

/**
 * The session list's content: "New chat", VS Code's chat tabs (on the first page, or with `all`),
 * and the workspace's other sessions, one page of them or, with `all`, every one. The session list
 * page's script puts it in the page (see getPowerAccessHtml) and opens a row's session, or a new
 * chat, through the API.
 *
 * With a `windowNamePrefix`, each row names the window its chat opens in (see `rowWindowName`), and
 * New chat names a window made for this rendering of the list. The list is titled by
 * `list.workspace`; the optional `windowMenu` is at the top right.
 */
export function startListBodyHtml(
  list: StartList,
  options: {
    readonly all: boolean;
    readonly windowNamePrefix?: string;
    readonly windowMenu?: WindowMenu;
  } = { all: false },
): string {
  const prefix = options.windowNamePrefix ?? "";
  const sections: string[] = [];
  const showOpen = options.all || list.page === 1;
  if (showOpen && list.open.length > 0) {
    sections.push(
      `  <section>\n    <h2>Open in VS Code</h2>\n${startRowsHtml(list.open, prefix)}\n  </section>`,
    );
  }
  if (list.recent.length > 0) {
    const pager =
      !options.all && list.recentTotal > START_PAGE_SIZE ? `\n${startPagerHtml(list)}` : "";
    sections.push(
      `  <section>\n    <h2>Recent sessions</h2>\n${startRowsHtml(list.recent, prefix)}${pager}\n  </section>`,
    );
  }
  if (list.open.length === 0 && list.recentTotal === 0) {
    sections.push(`  <p class="empty">No sessions yet.</p>`);
  }
  const newChatWindow = windowAttribute(
    prefix ? `${prefix}new-${randomBytes(6).toString("hex")}` : undefined,
  );
  const newChat = `<a class="new" href="#" data-open="new"${newChatWindow}>New chat</a>`;
  const tools = options.windowMenu
    ? `    <div class="tools">\n      ${newChat}\n${windowMenuHtml(options.windowMenu)}\n    </div>`
    : `    ${newChat}`;
  return `  <header class="top">
    <h1>Pi chats</h1>
${tools}
  </header>
${sections.join("\n")}`;
}

/** The session list's content for a session it offered that is no longer in the workspace. */
export function startGoneBodyHtml(windowMenu?: WindowMenu): string {
  const header = windowMenu
    ? `  <header class="top">\n    <div class="tools">\n${windowMenuHtml(windowMenu)}\n    </div>\n  </header>\n`
    : "";
  return `${header}  <p>This session is no longer in this workspace.</p>
  <p><a href="#" data-page="1">Back to the list</a></p>`;
}

/** A window of the entry page's list: the link to its session list, its name, and its port. */
export interface DirectoryRow {
  readonly href: string;
  /** The name of the VS Code window; "" when it has none. */
  readonly title: string;
  readonly port: number;
}

/**
 * The entry page's content: every VS Code window (and editor) of this user that serves Power
 * access, each a link to its session list.
 */
export function directoryBodyHtml(rows: readonly DirectoryRow[]): string {
  const items = rows.map((row) => {
    const title = escapeHtml(row.title || "(Untitled window)");
    return `      <li><a class="row" href="${escapeHtml(row.href)}"><div class="line"><span class="title">${title}</span></div><div class="meta">Port ${row.port}</div></a></li>`;
  });
  const body =
    rows.length === 0
      ? `  <p class="empty">No VS Code window serves Power access.</p>`
      : `  <section>\n    <ul class="rows">\n${items.join("\n")}\n    </ul>\n  </section>`;
  return `  <header class="top">
    <h1>Pi windows</h1>
  </header>
${body}`;
}

/**
 * The script of the entry page and the session list page. The entry page takes the access key out
 * of the address (`#k=`) at once, sends it in a POST body and keeps the device credential it gets
 * in localStorage. Both pages then ask the API for their content with the credential in a header;
 * a link with `data-open` asks for a one-time URL and goes there, in the window it names when there
 * is one. Without a credential, or when the server refuses it, the page says to open the Power
 * access URL again.
 */
const POWER_SCRIPT = String.raw`(function () {
  var CONFIG = __PI_POWER_CONFIG__;
  var main = document.getElementById("pi-start");
  var page = 1;
  var all = false;

  function say(text) {
    main.textContent = "";
    var p = document.createElement("p");
    p.className = "empty";
    p.textContent = text;
    main.appendChild(p);
  }
  function device() {
    try {
      return localStorage.getItem(CONFIG.deviceItem) || "";
    } catch (e) {
      return "";
    }
  }
  function keep(value) {
    try {
      if (value) localStorage.setItem(CONFIG.deviceItem, value);
      else localStorage.removeItem(CONFIG.deviceItem);
    } catch (e) {}
  }
  function post(path, body) {
    var headers = { "Content-Type": "application/json" };
    var credential = device();
    if (credential) headers[CONFIG.deviceHeader] = credential;
    return fetch(path, {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      headers: headers,
      body: JSON.stringify(body || {}),
    }).then(function (res) {
      var renewed = res.headers.get(CONFIG.deviceHeader);
      if (renewed) keep(renewed);
      if (res.status === 401) keep("");
      return res.json().then(
        function (data) {
          if (!res.ok) throw { text: data && typeof data.error === "string" ? data.error : "" };
          return data;
        },
        function () {
          throw { text: "" };
        },
      );
    });
  }
  function fail(error) {
    say((error && error.text) || CONFIG.failedText);
  }

  function register() {
    var m = /^#k=([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (!m) return Promise.resolve();
    try {
      history.replaceState(null, "", location.pathname);
    } catch (e) {}
    return post(CONFIG.entryApiPrefix + "device", { key: m[1] }).then(function (data) {
      if (data && typeof data.device === "string") keep(data.device);
    });
  }

  function ask() {
    return CONFIG.kind === "entry"
      ? post(CONFIG.entryApiPrefix + "windows", {})
      : post(CONFIG.basePath + "/api/sessions", { page: page, all: all });
  }
  function show(data) {
    if (data && typeof data.title === "string") document.title = data.title;
    main.innerHTML = data && typeof data.html === "string" ? data.html : "";
  }
  function load() {
    if (!device()) {
      say(CONFIG.notRegisteredText);
      return;
    }
    ask().then(show, fail);
  }
  // Back or Forward gives this page back as it was left: it is shown at once, and brought up to date
  // behind it. A refused request leaves what is shown, unless the credential is gone.
  function refresh() {
    if (!device()) {
      say(CONFIG.notRegisteredText);
      return;
    }
    ask().then(show, function () {
      if (!device()) say(CONFIG.notRegisteredText);
    });
  }

  // A page that has opened a window by name keeps a reference to it, and the browser does not keep
  // such a page for Back. A touch device has one window to show, so it opens in this tab.
  function touch() {
    try {
      return !!window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
    } catch (e) {
      return false;
    }
  }

  function open(link) {
    var name = (!touch() && link.getAttribute("data-window")) || "";
    var target = null;
    if (name) {
      try {
        target = window.open("", name);
      } catch (e) {}
    }
    var fresh = false;
    try {
      fresh = !!target && target.location.href === "about:blank";
    } catch (e) {}
    var body =
      link.getAttribute("data-open") === "new" ? { new: true } : { sessionId: link.getAttribute("data-session") || "" };
    post(CONFIG.basePath + "/api/open", body).then(
      function (data) {
        if (data && typeof data.url === "string" && data.url.indexOf(CONFIG.basePath + "/?t=") === 0) {
          if (target && target !== window) target.location.replace(data.url);
          else location.assign(data.url);
          return;
        }
        if (fresh) target.close();
        main.innerHTML = data && typeof data.html === "string" ? data.html : "";
      },
      function (error) {
        if (fresh) target.close();
        fail(error);
      },
    );
  }

  main.addEventListener("click", function (event) {
    var link = event.target && event.target.closest ? event.target.closest("a[data-open], a[data-page], a[data-all]") : null;
    if (!link) return;
    event.preventDefault();
    if (link.hasAttribute("data-open")) return open(link);
    if (link.hasAttribute("data-all")) {
      all = true;
    } else {
      all = false;
      page = Number(link.getAttribute("data-page")) || 1;
    }
    load();
  });

  window.addEventListener("pageshow", function (event) {
    if (event.persisted) refresh();
  });

  register().then(load, fail);
})();`;

/** What a Power access page needs from the server. */
export interface PowerAccessPageOptions {
  /** "entry": the entry page at "/"; "sessions": a window's session list at `<basePath>/`. */
  readonly kind: "entry" | "sessions";
  /** Must match the response's Content-Security-Policy. */
  readonly nonce: string;
  /** "/p/<port>": the window's API and style sheet are under it. */
  readonly basePath: string;
  /** Where the entry level API is: "/.pi-studio/api/". */
  readonly entryApiPrefix: string;
  readonly staticVersions?: StaticVersions;
}

/**
 * The entry page or a window's session list page: no secret in it. Its script (POWER_SCRIPT) takes
 * the content from the API with the device credential.
 */
export function getPowerAccessHtml(options: PowerAccessPageOptions): string {
  const config = {
    kind: options.kind,
    basePath: options.basePath,
    entryApiPrefix: options.entryApiPrefix,
    deviceHeader: DEVICE_HEADER,
    deviceItem: DEVICE_ITEM,
    notRegisteredText:
      "This browser is not signed in to Power access. Open the Power access URL (Pi: Browser Access: Copy Power Access URL in VS Code).",
    failedText: "Could not reach VS Code. Reload this page to try again.",
  };
  const code = POWER_SCRIPT.replace("__PI_POWER_CONFIG__", () => scriptJson(config));
  return startPage(
    options.kind === "entry" ? "Pi windows" : "Pi chats",
    `  <p class="empty">Loading…</p>`,
    options.staticVersions,
    options.basePath,
    { nonce: options.nonce, code },
  );
}

/**
 * The list of Restricted access ("/"): the workspaces the member may use, each a link to its own
 * prefix. Without the theme's style sheet: the server that answers may serve a workspace the member
 * may not use, and its files are not given to that member.
 */
export function getRestrictedDirectoryHtml(rows: readonly DirectoryRow[]): string {
  const items = rows.map((row) => {
    const title = escapeHtml(row.title || "(Untitled workspace)");
    return `      <li><a class="row" href="${escapeHtml(row.href)}"><div class="line"><span class="title">${title}</span></div></a></li>`;
  });
  const list =
    rows.length === 0
      ? `  <p class="empty">No workspace you may use is served now.</p>`
      : `  <section>\n    <ul class="rows">\n${items.join("\n")}\n    </ul>\n  </section>`;
  return startPage(
    "Pi workspaces",
    `  <header class="top">
    <h1>Pi workspaces</h1>
  </header>
${list}`,
    undefined,
    "",
    undefined,
    false,
  );
}

/** A session on the session list of Restricted access (server.ts's RestrictedSessionRow). */
export interface RestrictedSessionListRow {
  readonly id: string;
  readonly name: string;
  readonly modified: number;
  readonly running: boolean;
  readonly writer?: string;
}

/**
 * The session list of a Restricted access workspace ("<prefix>/"): New chat, then the sessions of
 * the shared history, newest first, each a link to "<prefix>/s/<id>" with its name, when it last
 * changed, whether it runs, and who writes in it. No script, and no file path.
 */
export function getRestrictedSessionsHtml(
  basePath: string,
  rows: readonly RestrictedSessionListRow[],
  versions?: StaticVersions,
  history?: readonly Pick<RestrictedSessionListRow, "id" | "name" | "modified">[],
): string {
  const sorted = [...rows].sort((a, b) => b.modified - a.modified);
  const items = sorted.map((row) => {
    const title = escapeHtml(row.name || "(Untitled chat)");
    const modified = Number.isFinite(row.modified) ? new Date(row.modified).toISOString() : "";
    const state = [
      row.running ? "running" : "",
      row.writer !== undefined ? `in use by ${escapeHtml(row.writer)}` : "",
    ]
      .filter((s) => s)
      .join(" · ");
    const meta = [modified ? `<time datetime="${modified}">${modified}</time>` : "", state]
      .filter((s) => s)
      .join(" · ");
    const href = `${basePath}/s/${encodeURIComponent(row.id)}`;
    return `      <li><a class="row" href="${escapeHtml(href)}"><div class="line"><span class="title">${title}</span></div><div class="line">${meta}</div></a></li>`;
  });
  const list =
    rows.length === 0
      ? `  <p class="empty">No chat yet.</p>`
      : `  <section>\n    <ul class="rows">\n${items.join("\n")}\n    </ul>\n  </section>`;
  // The VS Code history the workspace shares: read only, and a fork makes a chat of the list above.
  const historyItems = [...(history ?? [])]
    .sort((a, b) => b.modified - a.modified)
    .map((row) => {
      const title = escapeHtml(row.name || "(Untitled chat)");
      const modified = Number.isFinite(row.modified) ? new Date(row.modified).toISOString() : "";
      const meta = [modified ? `<time datetime="${modified}">${modified}</time>` : "", "read only"]
        .filter((s) => s)
        .join(" · ");
      const href = `${basePath}/s/${encodeURIComponent(row.id)}`;
      return `      <li><a class="row" href="${escapeHtml(href)}"><div class="line"><span class="title">${title}</span></div><div class="line">${meta}</div></a></li>`;
    });
  const historyList =
    historyItems.length === 0
      ? ""
      : `\n  <section>\n    <h2>VS Code history</h2>\n    <ul class="rows">\n${historyItems.join("\n")}\n    </ul>\n  </section>`;
  return startPage(
    "Pi chats",
    `  <header class="top">
    <h1>Pi chats</h1>
    <a class="new" href="${escapeHtml(`${basePath}/s/new`)}">New chat</a>
  </header>
${list}${historyList}`,
    versions,
    basePath,
  );
}

/**
 * What a Restricted access request outside this server's prefix is told (another port's, or a
 * workspace this port no longer serves): go to the list.
 */
export function getNotServedHereHtml(): string {
  return startPage(
    "Pi workspaces",
    `  <p>This address is not served here: the workspace may have moved.</p>
  <p><a href="/">Open the list of the workspaces</a></p>`,
    undefined,
    "",
    undefined,
    false,
  );
}

/**
 * What a refused download of Restricted access is told (server.ts): `text` alone, without script or
 * the theme. The link that asked opens in its own browser tab, so the chat stays where it was.
 */
export function getDownloadRefusedHtml(text: string): string {
  return startPage("Pi", `  <p>${escapeHtml(text)}</p>`, undefined, "", undefined, false);
}
