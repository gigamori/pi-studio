// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLOSE_MESSAGE_TOO_BIG,
  CLOSE_REAUTH,
  CLOSE_TAB_CLOSED,
  CLOSE_SHUTDOWN,
} from "./close-codes.ts";
import {
  directoryBodyHtml,
  DEVICE_ITEM,
  FAVICON_DATA_URL,
  getDownloadRefusedHtml,
  getNotServedHereHtml,
  getPowerAccessHtml,
  getRestrictedDirectoryHtml,
  getRestrictedSessionsHtml,
  getWebHtml,
  KEY_HEADER,
  KEY_PROTOCOL_PREFIX,
  BACK_TO_LIST_TEXT,
  MESSAGE_TOO_BIG_BANNER,
  PAGE_FILES_GLOBAL,
  PAGE_CONNECTION_EVENT,
  PAGE_CONNECTION_GLOBAL,
  PAGE_HOST_GLOBAL,
  PAGE_WRITE_LOCK_GLOBAL,
  PAGE_PROBE_KIND,
  PAGE_PROBE_REPLY_KIND,
  PAGE_TAB_KIND,
  PAGE_TITLE_KIND,
  renderShim,
  startGoneBodyHtml,
  startListBodyHtml,
  START_PAGE_CSP,
  TAB_ID_PATTERN,
  type PageOptions,
  type WindowMenu,
} from "./page.ts";

const OPTIONS: PageOptions = {
  nonce: "nonce-value",
  tabId: "tab-1",
  wsPath: "/ws?tab=tab-1",
  closeBanners: { 4002: "stopped banner", 4005: "custom banner" },
  stopCodes: [4002],
  unreachableBanner: "unreachable banner",
  notSignedInMessage: "sign-in message",
};

describe("getWebHtml", () => {
  it("embeds the tab id, the socket path and the texts the page was given", () => {
    const html = getWebHtml(OPTIONS);

    expect(html).toContain('window.__PI_TAB_ID__ = "tab-1"');
    expect(html).toContain('"wsPath":"/ws?tab=tab-1"');
    expect(html).toContain('"stopCodes":[4002]');
    expect(html).toContain("stopped banner");
    expect(html).toContain("unreachable banner");
    expect(html).toContain(`"tabKind":"${PAGE_TAB_KIND}"`);
  });

  it("embeds the frame kinds of the connection check and how long the page waits for a reply", () => {
    const html = getWebHtml(OPTIONS);

    expect(html).toContain('"probeKind":"pi_browser_probe"');
    expect(html).toContain('"probeReplyKind":"pi_browser_probe_reply"');
    expect(html).toContain('"probeTimeoutMs":10000');
  });

  it("embeds the prefix of its window's name, the tab it shows and the kind of the frame that titles it", () => {
    const html = getWebHtml({ ...OPTIONS, windowNamePrefix: "pi-5000-" });

    expect(html).toContain('"windowNamePrefix":"pi-5000-"');
    expect(html).toContain('"tabId":"tab-1"');
    expect(html).toContain('"titleKind":"pi_browser_title"');
  });

  it("puts its static files and the base path the shim uses under the base path it was given", () => {
    const html = getWebHtml({
      ...OPTIONS,
      basePath: "/p/8101",
      staticVersions: { "webview.js": "v1" },
    });

    expect(html).toContain('src="/p/8101/static/webview.js?v=v1"');
    expect(html).toContain('href="/p/8101/static/web-theme.css"');
    expect(html).toContain('"basePath":"/p/8101"');
    expect(html).not.toMatch(/(src|href)="\/static\//);
  });

  it("keeps its static files at /static/ and an empty base path without one", () => {
    const html = getWebHtml(OPTIONS);

    expect(html).toContain('href="/static/web-theme.css"');
    expect(html).toContain('"basePath":""');
  });

  it("embeds no prefix of a window name for a page that was given none", () => {
    expect(getWebHtml(OPTIONS)).toContain('"windowNamePrefix":""');
  });

  it("starts with the title Pi, which the first title frame replaces", () => {
    expect(getWebHtml(OPTIONS)).toContain("<title>Pi</title>");
  });

  it("carries the tab icon as a data: URL drawn with the symbol of assets/logo.svg", () => {
    const logo = readFileSync(join(process.cwd(), "assets", "logo.svg"), "utf8");
    const symbol = /\sd="([^"]+)"/.exec(logo)?.[1];

    expect(getWebHtml(OPTIONS)).toContain(
      `<link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URL}">`,
    );
    expect(FAVICON_DATA_URL.startsWith("data:image/svg+xml,")).toBe(true);
    expect(symbol).toBeDefined();
    expect(decodeURIComponent(FAVICON_DATA_URL.slice("data:image/svg+xml,".length))).toContain(
      `d="${symbol}"`,
    );
  });

  it("gives every inline script the nonce and loads the webview script from the static path", () => {
    const html = getWebHtml(OPTIONS);

    expect(html.match(/<script nonce="nonce-value"/g)).toHaveLength(3);
    expect(html).toContain('<script nonce="nonce-value" src="/static/webview.js"></script>');
  });

  it("sizes the page to the height a phone shows, keeping vh for browsers without dvh", () => {
    const html = getWebHtml(OPTIONS);

    expect(html).toContain('<html lang="en" class="dark" style="height:100vh;height:100dvh;');
    expect(html).toContain('<body class="dark" style="height:100vh;height:100dvh;');
    expect(html).toContain('<div id="app" style="height:100vh;height:100dvh"></div>');
  });

  it("puts each known version of a static file in its URL, and none for the others", () => {
    const html = getWebHtml({
      ...OPTIONS,
      staticVersions: { "webview.js": "AbC-_9", "web-theme.css": "tHeMe" },
    });

    expect(html).toContain(
      '<script nonce="nonce-value" src="/static/webview.js?v=AbC-_9"></script>',
    );
    expect(html).toContain('href="/static/web-theme.css?v=tHeMe"');
    expect(html).toContain('href="/static/webview.css"');
    expect(html).toContain('href="/static/pi-web-ui.css"');
  });

  it("keeps a tab id from ending the script it is written into", () => {
    const html = getWebHtml({ ...OPTIONS, tabId: '</script><script>alert("x")</script>' });

    expect(html).not.toContain("</script><script>alert");
    expect(html).toContain("\\u003c/script\\u003e");
  });

  it("keeps a banner text from ending the script it is written into", () => {
    const html = getWebHtml({
      ...OPTIONS,
      closeBanners: { 4002: "</script><b>x</b>" },
    });

    expect(html).not.toContain("</script><b>");
  });

  it("makes the page the editor kind of face, with no face id of its own", () => {
    const html = getWebHtml(OPTIONS);

    expect(html).toContain('window.__PI_SURFACE_KIND__ = "editor"');
    expect(html).toContain('window.__PI_SURFACE_ID__ = ""');
  });

  it("starts the page in Simple Mode", () => {
    const html = getWebHtml(OPTIONS);

    expect(html).toContain("window.__PI_DEFAULT_SIMPLE_MODE__ = true;");
  });
});

describe("the page's stylesheet on a phone", () => {
  const css = readFileSync(join(process.cwd(), "src", "browser", "web-theme.css"), "utf8");

  it("keeps every field's text at 16px or more on a touch screen, so iOS does not zoom in on focus", () => {
    const coarse = /@media \(pointer: coarse\) \{([^}]*)\}/.exec(css);

    expect(coarse).not.toBeNull();
    expect(coarse![1]).toMatch(/textarea,\s*input,\s*select\s*\{\s*font-size: 16px !important;/);
  });

  it("turns off double-tap zoom and sizes the page to the visible height", () => {
    expect(css).toMatch(/html\s*\{[^}]*touch-action: manipulation;/);
    expect(css).toMatch(/html,\s*body,\s*#app\s*\{\s*height: 100dvh;/);
  });

  it("lets the page take the height the shim sets while a field has the focus, over the inline heights", () => {
    expect(css).toMatch(
      /@supports \(height: 100dvh\) \{\s*html,\s*body,\s*#app\s*\{\s*height: var\(--pi-vvh, 100dvh\) !important;/,
    );
  });
});

describe("the frame kinds of the connection check", () => {
  it("are the ones the page and the server agree on", () => {
    expect(PAGE_PROBE_KIND).toBe("pi_browser_probe");
    expect(PAGE_PROBE_REPLY_KIND).toBe("pi_browser_probe_reply");
  });
});

describe("the frame kind that titles the page", () => {
  it("is the one the host and the page agree on", () => {
    expect(PAGE_TITLE_KIND).toBe("pi_browser_title");
  });
});

describe("TAB_ID_PATTERN", () => {
  it.each(["tab-1", "0f8fad5b-d9cb-469f-a165-70867728950e", "a.b_c~d"])("accepts %s", (id) => {
    expect(TAB_ID_PATTERN.test(id)).toBe(true);
  });

  it.each(["", ".", "..", ".hidden", "a/b", "a b", 'a"b', "<x>", "a".repeat(129)])(
    "refuses %j",
    (id) => {
      expect(TAB_ID_PATTERN.test(id)).toBe(false);
    },
  );
});

class FakeSocket {
  static instances: FakeSocket[] = [];
  static made: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closeCalls = 0;
  onopen: (() => void) | undefined;
  onmessage: ((event: { data: string }) => void) | undefined;
  onclose: ((event: { code: number }) => void) | undefined;

  constructor(
    readonly url: string,
    readonly protocols?: string[],
  ) {
    FakeSocket.instances.push(this);
    FakeSocket.made.push(this);
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    this.closeCalls += 1;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  receive(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) });
  }

  closeWith(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

function runShim(options: PageOptions = OPTIONS): void {
  new Function(renderShim(options))();
}

type VsCodeApi = { postMessage(msg: unknown): void };
let acquired: VsCodeApi | undefined;

function acquire(): VsCodeApi {
  return (window as unknown as { acquireVsCodeApi(): VsCodeApi }).acquireVsCodeApi();
}

function api(): VsCodeApi {
  acquired ??= acquire();
  return acquired;
}

function banner(): HTMLElement | null {
  return document.getElementById("pi-web-banner");
}

function showPage(state: "visible" | "hidden"): void {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
}

function restorePage(persisted: boolean): void {
  const event = new Event("pageshow");
  Object.defineProperty(event, "persisted", { value: persisted });
  window.dispatchEvent(event);
}

describe("the page's transport shim", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
    fetchMock = vi.fn(() => Promise.resolve({ ok: true }));
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("fetch", fetchMock);
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
      "http://127.0.0.1:5000/s/tab-1#c=key-1",
    );
    sessionStorage.clear();
    document.body.innerHTML = "";
    document.title = "";
    window.name = "";
    acquired = undefined;
    delete (window as unknown as { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
    delete (window as any).__PI_START_LIST_PATH__;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const socket of FakeSocket.made) socket.readyState = 3;
    FakeSocket.made = [];
  });

  it("opens its socket on the path the page was given, on the page's own host, offering the key", () => {
    runShim();

    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0]!.url).toBe("ws://127.0.0.1:5000/ws?tab=tab-1");
    expect(FakeSocket.instances[0]!.protocols).toEqual([`${KEY_PROTOCOL_PREFIX}key-1`]);
  });

  it("drops the key from the address and keeps it in this tab's storage", () => {
    const replace = vi.spyOn(window.history, "replaceState");

    runShim();

    expect(replace).toHaveBeenCalledWith(null, "", "/s/tab-1");
    expect(sessionStorage.getItem("pi-web-key")).toBe("key-1");
  });

  it("takes the key from the fragment, removes the fragment and sets the session list path from the option", () => {
    (window as any).happyDOM.setURL("https://pc.example/p/8101/s/tab-1#c=key-1");
    const replace = vi.spyOn(window.history, "replaceState");
    runShim({ ...OPTIONS, basePath: "/p/8101", sessionListPath: "/p/8101/" });
    expect(FakeSocket.instances[0]!.protocols).toEqual([`${KEY_PROTOCOL_PREFIX}key-1`]);
    expect(sessionStorage.getItem("pi-web-key:/p/8101")).toBe("key-1");
    expect((window as any).__PI_START_LIST_PATH__).toBe("/p/8101/");
    expect(replace).toHaveBeenCalledWith(null, "", "/p/8101/s/tab-1");
  });

  it("does not read a start key from the fragment", () => {
    (window as any).happyDOM.setURL("https://pc.example/p/8101/s/tab-1#c=key-1&s=start-1");
    runShim({ ...OPTIONS, basePath: "/p/8101" });
    expect(FakeSocket.instances).toHaveLength(0);
    expect(sessionStorage.getItem("pi-web-start:/p/8101")).toBeNull();
    expect((window as any).__PI_START_LIST_PATH__).toBeUndefined();
  });

  it("sets no session list path when the option is absent", () => {
    runShim();
    expect((window as any).__PI_START_LIST_PATH__).toBeUndefined();
    expect(getWebHtml(OPTIONS)).not.toContain("start-1");
  });

  it("keeps the session list path on reload and after changing the displayed tab", () => {
    (window as any).happyDOM.setURL("http://127.0.0.1:5000/s/tab-1");
    sessionStorage.setItem("pi-web-key", "key-kept");
    runShim({ ...OPTIONS, sessionListPath: "/" });
    FakeSocket.instances[0]!.receive({ kind: PAGE_TAB_KIND, tabId: "tab-2" });
    expect((window as any).__PI_START_LIST_PATH__).toBe("/");
  });

  it.each([
    [true, true, CLOSE_TAB_CLOSED, true],
    [false, true, CLOSE_TAB_CLOSED, false],
    [true, false, CLOSE_TAB_CLOSED, false],
    [true, true, CLOSE_SHUTDOWN, false],
  ])(
    "returns to Sessions only for its own close request and tab-closed code: %j %j %j",
    (requested, hasList, code, moves) => {
      (window as any).happyDOM.setURL("http://127.0.0.1:5000/p/5000/s/tab-1#c=key-1");
      runShim({
        ...OPTIONS,
        stopCodes: [CLOSE_TAB_CLOSED, CLOSE_SHUTDOWN],
        closeBanners: { [CLOSE_TAB_CLOSED]: "closed banner", [CLOSE_SHUTDOWN]: "shutdown banner" },
        windowNamePrefix: "pi-5000-",
        ...(hasList ? { sessionListPath: "/p/5000/" } : {}),
      });
      const socket = FakeSocket.instances[0]!;
      socket.open();
      const replace = vi.spyOn(window.location, "replace").mockImplementation(() => {});
      if (requested) api().postMessage({ kind: "browser_close_tab" });
      expect(socket.sent).toEqual(requested ? ['{"kind":"browser_close_tab"}'] : []);
      socket.closeWith(code);
      if (moves) expect(replace).toHaveBeenCalledExactlyOnceWith("/p/5000/");
      else {
        expect(replace).not.toHaveBeenCalled();
        expect(banner()?.textContent).toBe(
          code === CLOSE_TAB_CLOSED ? "closed banner" : "shutdown banner",
        );
      }
      expect(window.name).toBe("pi-5000-t-tab-1");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("does not keep a close request across a reload", () => {
    (window as any).happyDOM.setURL("http://127.0.0.1:5000/s/tab-1#c=key-1");
    const options = {
      ...OPTIONS,
      sessionListPath: "/",
      stopCodes: [CLOSE_TAB_CLOSED],
      closeBanners: { [CLOSE_TAB_CLOSED]: "closed banner" },
    };
    runShim(options);
    api().postMessage({ kind: "browser_close_tab" });
    runShim(options);
    const replace = vi.spyOn(window.location, "replace").mockImplementation(() => {});
    FakeSocket.instances.at(-1)!.closeWith(CLOSE_TAB_CLOSED);
    expect(replace).not.toHaveBeenCalled();
    expect(banner()?.textContent).toBe("closed banner");
  });

  it("puts the page back at the top once no field has the focus, and not while one does", () => {
    runShim();
    const first = document.createElement("textarea");
    const second = document.createElement("input");
    document.body.append(first, second);
    Object.defineProperty(window, "scrollY", { value: 120, configurable: true });
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});

    first.focus();
    second.focus();
    vi.advanceTimersByTime(200);
    expect(scrollTo).not.toHaveBeenCalled();

    second.blur();
    vi.advanceTimersByTime(200);
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  });

  describe("while a field has the focus and the keyboard shrinks the visual viewport", () => {
    type FakeViewport = EventTarget & { height: number; scale: number };

    function stubViewport(height: number, scale = 1): FakeViewport {
      const vv = Object.assign(new EventTarget(), { height, scale });
      Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
      return vv;
    }

    const pageHeight = () => document.documentElement.style.getPropertyValue("--pi-vvh");

    afterEach(() => {
      delete (window as unknown as { visualViewport?: unknown }).visualViewport;
      Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
    });

    it("sizes the page to the visual viewport, follows it, and gives the height back when the field loses the focus", () => {
      const vv = stubViewport(400);
      runShim();
      const field = document.createElement("textarea");
      document.body.append(field);

      field.focus();
      vi.advanceTimersByTime(100);
      expect(pageHeight()).toBe("400px");

      vv.height = 380;
      vv.dispatchEvent(new Event("resize"));
      expect(pageHeight()).toBe("380px");

      field.blur();
      vi.advanceTimersByTime(200);
      expect(pageHeight()).toBe("");
    });

    it("puts the window back at the top while the field has the focus", () => {
      const vv = stubViewport(400);
      runShim();
      const field = document.createElement("textarea");
      document.body.append(field);
      Object.defineProperty(window, "scrollY", { value: 120, configurable: true });
      const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});

      field.focus();
      vi.advanceTimersByTime(100);
      vv.dispatchEvent(new Event("scroll"));

      expect(scrollTo).toHaveBeenCalledWith(0, 0);
    });

    it("leaves the page's height alone when no field has the focus, and when the page is pinch-zoomed", () => {
      const vv = stubViewport(400);
      runShim();
      vv.dispatchEvent(new Event("resize"));
      expect(pageHeight()).toBe("");

      const field = document.createElement("input");
      document.body.append(field);
      vv.scale = 2;
      field.focus();
      vi.advanceTimersByTime(100);
      vv.dispatchEvent(new Event("resize"));
      expect(pageHeight()).toBe("");
    });
  });

  it("takes the key it kept when the page is loaded again without one in the address", () => {
    sessionStorage.setItem("pi-web-key", "key-kept");
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
      "http://127.0.0.1:5000/s/tab-1",
    );

    runShim();

    expect(FakeSocket.instances[0]!.protocols).toEqual([`${KEY_PROTOCOL_PREFIX}key-kept`]);
  });

  it("opens no socket and says why when it has no key", () => {
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
      "http://127.0.0.1:5000/s/tab-1",
    );

    runShim();

    expect(FakeSocket.instances).toHaveLength(0);
    expect(banner()?.textContent).toBe("sign-in message");
  });

  it("holds what the webview posts until the socket is open, then sends it in order", () => {
    runShim();
    const socket = FakeSocket.instances[0]!;
    api().postMessage({ kind: "init" });
    api().postMessage({ kind: "stats" });
    expect(socket.sent).toEqual([]);

    socket.open();

    expect(socket.sent).toEqual(['{"kind":"init"}', '{"kind":"stats"}']);
  });

  it("gives the webview the frames the host sends", () => {
    runShim();
    const got: unknown[] = [];
    window.addEventListener("message", (event) => got.push((event as MessageEvent).data));

    FakeSocket.instances[0]!.receive({ kind: "notice", text: "hi" });

    expect(got).toEqual([{ kind: "notice", text: "hi" }]);
  });

  it("raises the frames as events with no source window, which is the source the webview's guard takes for the page", () => {
    runShim();
    const sources: unknown[] = [];
    window.addEventListener("message", (event) => sources.push((event as MessageEvent).source));

    FakeSocket.instances[0]!.receive({ kind: "notice", text: "hi" });

    expect(
      sources,
      "the page raises its frames with no source window; the webview's guard takes that, its own window and its parent, and drops a message from any other window",
    ).toEqual([null]);
  });

  it("keeps the address on the tab the host says the page shows, and does not pass the frame on", () => {
    runShim();
    const got: unknown[] = [];
    window.addEventListener("message", (event) => got.push((event as MessageEvent).data));
    const replace = vi.spyOn(window.history, "replaceState");

    FakeSocket.instances[0]!.receive({ kind: PAGE_TAB_KIND, tabId: "tab-2" });

    expect(replace).toHaveBeenCalledWith(null, "", "/s/tab-2");
    expect(got).toEqual([]);
  });

  it.each(["a/b", "../x", "", 3, null])(
    "leaves the address alone for a tab frame carrying %j",
    (tabId) => {
      runShim();
      const got: unknown[] = [];
      window.addEventListener("message", (event) => got.push((event as MessageEvent).data));
      const replace = vi.spyOn(window.history, "replaceState");

      FakeSocket.instances[0]!.receive({ kind: PAGE_TAB_KIND, tabId });

      expect(replace).not.toHaveBeenCalled();
      expect(got).toEqual([]);
    },
  );

  describe("under the base path of an extension window's server", () => {
    const BASE: PageOptions = { ...OPTIONS, basePath: "/p/8101", wsPath: "/p/8101/ws?tab=tab-1" };

    beforeEach(() => {
      (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
        "https://pc.example/p/8101/s/tab-1#c=key-1",
      );
    });

    it("asks the base path's /ping before it reloads", async () => {
      runShim(BASE);
      const socket = FakeSocket.instances[0]!;
      socket.open();
      fetchMock.mockImplementation(() => Promise.reject(new Error("down")));

      socket.closeWith(4005);
      await vi.advanceTimersByTimeAsync(1000);

      expect(fetchMock).toHaveBeenLastCalledWith("/p/8101/ping", {
        cache: "no-store",
        headers: { [KEY_HEADER]: "key-1" },
      });
    });

    describe("as a Restricted access page", () => {
      const MEMBER: PageOptions = {
        ...OPTIONS,
        basePath: "/p/8201/w/0123456789abcdefabcd",
        wsPath: "/p/8201/w/0123456789abcdefabcd/ws?tab=tab-1",
        frontRefusedBanner: "sign in again banner",
      };

      beforeEach(() => {
        (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
          "https://pc.example:8444/p/8201/w/0123456789abcdefabcd/s/tab-1",
        );
      });

      it("connects without a key and offers no subprotocol", () => {
        runShim(MEMBER);

        expect(FakeSocket.instances).toHaveLength(1);
        expect(FakeSocket.instances[0]!.url).toBe(
          "wss://pc.example:8444/p/8201/w/0123456789abcdefabcd/ws?tab=tab-1",
        );
        expect(FakeSocket.instances[0]!.protocols).toEqual([]);
        expect(banner()?.textContent ?? "").not.toBe("sign-in message");
      });

      it("asks through the front at once on the sign-in-again code, without a key, and reloads when let through", async () => {
        runShim(MEMBER);
        const socket = FakeSocket.instances[0]!;
        socket.open();
        const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
        fetchMock.mockImplementation(() => Promise.resolve({ ok: true, status: 204 }));

        socket.closeWith(CLOSE_REAUTH);
        await vi.advanceTimersByTimeAsync(0);

        expect(fetchMock).toHaveBeenCalledExactlyOnceWith("/p/8201/w/0123456789abcdefabcd/ping", {
          cache: "no-store",
          redirect: "manual",
        });
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it.each([401, 403, 0])(
        "says to sign in again and stops when the front refuses with %s",
        async (status) => {
          runShim(MEMBER);
          const socket = FakeSocket.instances[0]!;
          socket.open();
          const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
          fetchMock.mockImplementation(() => Promise.resolve({ ok: false, status }));

          socket.closeWith(CLOSE_REAUTH);
          await vi.advanceTimersByTimeAsync(60_000);

          expect(banner()?.textContent).toBe("sign in again banner");
          expect(fetchMock).toHaveBeenCalledTimes(1);
          expect(reload).not.toHaveBeenCalled();
          expect(FakeSocket.instances).toHaveLength(1);
        },
      );

      it("waits out a server error and asks again", async () => {
        runShim(MEMBER);
        const socket = FakeSocket.instances[0]!;
        socket.open();
        const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
        fetchMock.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 502 }));
        fetchMock.mockImplementation(() => Promise.resolve({ ok: true, status: 204 }));

        socket.closeWith(CLOSE_REAUTH);
        await vi.advanceTimersByTimeAsync(0);
        expect(reload).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(2000);

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(banner()?.textContent).not.toBe("sign in again banner");
      });

      describe("when the server closes it for a message over its frame limit", () => {
        it("says the message was too large, then waits for the server and reloads as after a lost connection", async () => {
          runShim({ ...MEMBER, restricted: true });
          const socket = FakeSocket.instances[0]!;
          socket.open();
          const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
          fetchMock.mockImplementation(() => Promise.resolve({ ok: true, status: 204 }));

          socket.closeWith(CLOSE_MESSAGE_TOO_BIG);

          expect(banner()?.textContent).toBe(MESSAGE_TOO_BIG_BANNER);
          expect(reload).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(1000);
          expect(fetchMock).toHaveBeenCalledTimes(1);
          expect(reload).toHaveBeenCalledTimes(1);
        });

        it("keeps a text the host gives for the code", () => {
          runShim({
            ...MEMBER,
            restricted: true,
            closeBanners: { [CLOSE_MESSAGE_TOO_BIG]: "host's own text" },
          });
          const socket = FakeSocket.instances[0]!;
          socket.open();

          socket.closeWith(CLOSE_MESSAGE_TOO_BIG);

          expect(banner()?.textContent).toBe("host's own text");
        });

        it("says only Reconnecting... on a page that is not of Restricted access", () => {
          (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
            "http://127.0.0.1:5000/s/tab-1#c=key-1",
          );
          runShim();
          const socket = FakeSocket.instances[0]!;
          socket.open();

          socket.closeWith(CLOSE_MESSAGE_TOO_BIG);

          expect(banner()?.textContent).toBe("Reconnecting...");
        });
      });

      it("gives its webview the path of its downloads, which no other page gets", () => {
        const filesPath = "/p/8201/w/0123456789abcdefabcd/files/";

        expect(getWebHtml({ ...MEMBER, restricted: true, filesPath })).toContain(
          `window.${PAGE_FILES_GLOBAL} = "${filesPath}";`,
        );
        expect(getWebHtml({ ...MEMBER, filesPath })).not.toContain(PAGE_FILES_GLOBAL);
        expect(getWebHtml({ ...MEMBER, restricted: true })).not.toContain(PAGE_FILES_GLOBAL);
      });

      describe("with the write lock", () => {
        const LOCKED: PageOptions = {
          ...MEMBER,
          tabId: "session-1",
          wsPath: "/p/8201/w/0123456789abcdefabcd/ws?tab=session-1",
          sessionListPath: "/p/8201/w/0123456789abcdefabcd/",
          closeBanners: { [CLOSE_TAB_CLOSED]: "gone banner" },
          stopCodes: [CLOSE_TAB_CLOSED],
          restricted: true,
        };
        const TOKEN = "token-of-session-1-abcdef";
        const TOKEN_ITEM = "pi-write-token:/p/8201/w/0123456789abcdefabcd:session-1";

        beforeEach(() => {
          sessionStorage.clear();
          delete (window as unknown as Record<string, unknown>)[PAGE_WRITE_LOCK_GLOBAL];
        });

        it("sends the claim as the first frame, before what the webview queued, and no token on a first visit", () => {
          runShim(LOCKED);
          api().postMessage({ kind: "init" });
          const socket = FakeSocket.instances[0]!;
          socket.open();

          expect(socket.sent.map((text) => JSON.parse(text))).toEqual([
            { kind: "write_claim" },
            { kind: "init" },
          ]);
        });

        it("keeps the writer's token by session and sends it back when it opens that session again", () => {
          runShim(LOCKED);
          const socket = FakeSocket.instances[0]!;
          socket.open();
          socket.receive({
            kind: "write_lock",
            sessionId: "session-1",
            role: "writer",
            canRetry: false,
            canFork: true,
            token: TOKEN,
          });

          expect(sessionStorage.getItem(TOKEN_ITEM)).toBe(TOKEN);
          expect(window.location.href).not.toContain(TOKEN);

          FakeSocket.instances = [];
          runShim(LOCKED);
          FakeSocket.instances[0]!.open();

          expect(JSON.parse(FakeSocket.instances[0]!.sent[0]!)).toEqual({
            kind: "write_claim",
            token: TOKEN,
          });
        });

        it("claims the session a new chat moved to with its own token, not another session's", () => {
          sessionStorage.setItem(TOKEN_ITEM, TOKEN);
          runShim({ ...LOCKED, tabId: "new" });
          const first = FakeSocket.instances[0]!;
          first.open();
          expect(JSON.parse(first.sent[0]!)).toEqual({ kind: "write_claim" });

          first.receive({ kind: PAGE_TAB_KIND, tabId: "session-1" });
          first.closeWith(1006);
          FakeSocket.instances = [];
          runShim({ ...LOCKED, tabId: "session-1" });
          FakeSocket.instances[0]!.open();

          expect(JSON.parse(FakeSocket.instances[0]!.sent[0]!)).toEqual({
            kind: "write_claim",
            token: TOKEN,
          });
        });

        it("keeps the address on the session the lock names when it was opened as a new chat", () => {
          runShim({ ...LOCKED, tabId: "new" });
          const replace = vi.spyOn(window.history, "replaceState");
          const socket = FakeSocket.instances[0]!;
          socket.open();
          socket.receive({
            kind: "write_lock",
            sessionId: "session-1",
            role: "writer",
            canRetry: false,
            canFork: true,
            token: TOKEN,
          });

          expect(replace).toHaveBeenCalledWith(
            null,
            "",
            "/p/8201/w/0123456789abcdefabcd/s/session-1",
          );
          replace.mockClear();
          socket.receive({
            kind: "write_lock",
            sessionId: "session-1",
            role: "viewer",
            canRetry: false,
            canFork: true,
          });
          expect(replace).not.toHaveBeenCalled();
        });

        it("does not send a kept value that is not a token", () => {
          sessionStorage.setItem(TOKEN_ITEM, "short");
          runShim(LOCKED);
          FakeSocket.instances[0]!.open();

          expect(JSON.parse(FakeSocket.instances[0]!.sent[0]!)).toEqual({ kind: "write_claim" });
        });

        it("keeps the last lock for a webview that starts later, and passes it to the webview too", () => {
          runShim(LOCKED);
          const seen: unknown[] = [];
          const listen = (event: MessageEvent) => seen.push(event.data);
          window.addEventListener("message", listen);
          try {
            const lock = {
              kind: "write_lock",
              sessionId: "session-1",
              role: "viewer",
              writer: "alice",
              canRetry: false,
              canFork: true,
              state: "held",
            };
            FakeSocket.instances[0]!.receive(lock);

            expect((window as unknown as Record<string, unknown>)[PAGE_WRITE_LOCK_GLOBAL]).toEqual(
              lock,
            );
            expect(seen).toEqual([lock]);
            expect(sessionStorage.getItem(TOKEN_ITEM)).toBeNull();
          } finally {
            window.removeEventListener("message", listen);
          }
        });

        it("stops on a closed session and links the session list", async () => {
          runShim(LOCKED);
          const socket = FakeSocket.instances[0]!;
          socket.open();

          socket.closeWith(CLOSE_TAB_CLOSED);
          await vi.advanceTimersByTimeAsync(60_000);

          expect(banner()?.textContent).toBe(`gone banner ${BACK_TO_LIST_TEXT}`);
          expect(banner()?.querySelector("a")?.getAttribute("href")).toBe(
            "/p/8201/w/0123456789abcdefabcd/",
          );
          expect(fetchMock).not.toHaveBeenCalled();
          expect(FakeSocket.instances).toHaveLength(1);
        });

        it("tells the webview it is a page of Restricted access", () => {
          const html = getWebHtml(LOCKED);

          expect(html).toContain(`window.${PAGE_HOST_GLOBAL} = "restricted";`);
          expect(getWebHtml(MEMBER)).not.toContain(PAGE_HOST_GLOBAL);
        });
      });

      describe("telling the webview what its connection is", () => {
        const CLOSING: PageOptions = {
          ...MEMBER,
          restricted: true,
          closeBanners: { 4002: "stopped banner", 4007: "restarting banner" },
          stopCodes: [4002, 4003, 4008],
        };
        let seen: unknown[];
        const listener = (event: Event) => seen.push((event as CustomEvent).detail);
        const state = () => (window as unknown as Record<string, unknown>)[PAGE_CONNECTION_GLOBAL];

        beforeEach(() => {
          seen = [];
          delete (window as unknown as Record<string, unknown>)[PAGE_CONNECTION_GLOBAL];
          window.addEventListener(PAGE_CONNECTION_EVENT, listener);
        });
        afterEach(() => {
          window.removeEventListener(PAGE_CONNECTION_EVENT, listener);
        });

        it("says open when the socket opens", () => {
          runShim(CLOSING);
          FakeSocket.instances[0]!.open();

          expect(state()).toBe("open");
          expect(seen).toEqual([{ state: "open" }]);
        });

        it.each([4002, 4003, 4008])(
          "says stopped when the server closes with %s, a code that stops the page",
          (code) => {
            runShim(CLOSING);
            const socket = FakeSocket.instances[0]!;
            socket.open();

            socket.closeWith(code);

            expect(state()).toBe("stopped");
            expect(seen.at(-1)).toEqual({ state: "stopped" });
          },
        );

        it.each([4007, 1006, 1008])(
          "says reconnecting when the connection closes with %s, which the page waits out and reloads from",
          (code) => {
            runShim(CLOSING);
            const socket = FakeSocket.instances[0]!;
            socket.open();

            socket.closeWith(code);

            expect(state()).toBe("reconnecting");
            expect(seen.at(-1)).toEqual({ state: "reconnecting" });
          },
        );

        it("says stopped when the page is closed before it opened, as the audit does to a new connection", () => {
          runShim(CLOSING);

          FakeSocket.instances[0]!.closeWith(4008);

          expect(state()).toBe("stopped");
        });

        it("says reconnecting on the sign-in-again code, and stopped when the front then refuses", async () => {
          runShim(CLOSING);
          const socket = FakeSocket.instances[0]!;
          socket.open();
          fetchMock.mockImplementation(() => Promise.resolve({ ok: false, status: 403 }));

          socket.closeWith(CLOSE_REAUTH);
          expect(state()).toBe("reconnecting");
          await vi.advanceTimersByTimeAsync(0);

          expect(state()).toBe("stopped");
          expect(banner()?.textContent).toBe("sign in again banner");
        });

        it("keeps saying reconnecting while the server errors, and reloads from it", async () => {
          runShim(CLOSING);
          const socket = FakeSocket.instances[0]!;
          socket.open();
          const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
          fetchMock.mockImplementationOnce(() => Promise.resolve({ ok: false, status: 502 }));
          fetchMock.mockImplementation(() => Promise.resolve({ ok: true, status: 204 }));

          socket.closeWith(1006);
          await vi.advanceTimersByTimeAsync(1000);
          expect(state()).toBe("reconnecting");
          await vi.advanceTimersByTimeAsync(2000);

          expect(reload).toHaveBeenCalledTimes(1);
        });

        it("says reconnecting when the connection check gets no reply, and the page goes on to reload", async () => {
          runShim(CLOSING);
          FakeSocket.instances[0]!.open();

          showPage("visible");
          await vi.advanceTimersByTimeAsync(10_000);

          expect(state()).toBe("reconnecting");
        });

        it("says nothing on a page that is not Restricted access", () => {
          runShim({ ...CLOSING, restricted: false });
          const socket = FakeSocket.instances[0]!;
          socket.open();
          socket.closeWith(4002);

          expect(state()).toBeUndefined();
          expect(seen).toEqual([]);
        });
      });

      it("sends no claim and keeps no lock without the write lock", () => {
        runShim(MEMBER);
        const socket = FakeSocket.instances[0]!;
        api().postMessage({ kind: "init" });
        socket.open();
        socket.receive({
          kind: "write_lock",
          sessionId: "tab-1",
          role: "writer",
          canRetry: false,
          canFork: true,
          token: "token-of-session-1-abcdef",
        });

        const kept = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i));
        expect(socket.sent.map((text) => JSON.parse(text).kind)).toEqual(["init"]);
        expect(kept.filter((name) => name?.startsWith("pi-write-token"))).toEqual([]);
      });
    });

    it("keeps the address on the new tab under the base path", () => {
      runShim(BASE);
      const replace = vi.spyOn(window.history, "replaceState");

      FakeSocket.instances[0]!.receive({ kind: PAGE_TAB_KIND, tabId: "tab-2" });

      expect(replace).toHaveBeenCalledWith(null, "", "/p/8101/s/tab-2");
    });

    it("keeps the key and the webview's state under names of the base path", () => {
      runShim(BASE);
      api().postMessage({ kind: "noop" });
      (api() as unknown as { setState(s: unknown): void }).setState({ a: 1 });

      expect(sessionStorage.getItem("pi-web-key:/p/8101")).toBe("key-1");
      expect(sessionStorage.getItem("pi-web-state:/p/8101")).toBe('{"a":1}');
      expect(sessionStorage.getItem("pi-web-key")).toBeNull();
      expect(sessionStorage.getItem("pi-web-state")).toBeNull();
    });

    it("does not take the key another window's page kept in the same origin", () => {
      sessionStorage.setItem("pi-web-key:/p/8102", "key-of-8102");
      (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
        "https://pc.example/p/8101/s/tab-1",
      );

      runShim(BASE);

      expect(FakeSocket.instances).toHaveLength(0);
      expect(banner()?.textContent).toBe("sign-in message");
    });

    it("keeps the names and paths it has today without a base path", async () => {
      runShim();
      (api() as unknown as { setState(s: unknown): void }).setState({ b: 2 });
      const replace = vi.spyOn(window.history, "replaceState");
      FakeSocket.instances[0]!.receive({ kind: PAGE_TAB_KIND, tabId: "tab-2" });
      const socket = FakeSocket.instances[0]!;
      socket.open();
      fetchMock.mockImplementation(() => Promise.reject(new Error("down")));
      socket.closeWith(4005);
      await vi.advanceTimersByTimeAsync(1000);

      expect(sessionStorage.getItem("pi-web-state")).toBe('{"b":2}');
      expect(replace).toHaveBeenCalledWith(null, "", "/s/tab-2");
      expect(fetchMock).toHaveBeenLastCalledWith("/ping", expect.anything());
    });
  });

  describe("the name of its window", () => {
    const NAMED: PageOptions = { ...OPTIONS, windowNamePrefix: "pi-5000-" };

    it("is the prefix and the tab the page shows, as soon as the page loads", () => {
      runShim(NAMED);

      expect(window.name).toBe("pi-5000-t-tab-1");
    });

    it("changes to the new tab when the host says the page shows another", () => {
      runShim(NAMED);

      FakeSocket.instances[0]!.receive({ kind: PAGE_TAB_KIND, tabId: "tab-2" });

      expect(window.name).toBe("pi-5000-t-tab-2");
    });

    it.each(["a/b", "../x", "", 3, null])(
      "stays on the tab it has for a tab frame carrying %j",
      (tabId) => {
        runShim(NAMED);

        FakeSocket.instances[0]!.receive({ kind: PAGE_TAB_KIND, tabId });

        expect(window.name).toBe("pi-5000-t-tab-1");
      },
    );

    it.each([undefined, ""])("is left alone when the prefix is %j", (prefix) => {
      window.name = "kept";
      runShim(prefix === undefined ? OPTIONS : { ...OPTIONS, windowNamePrefix: prefix });

      FakeSocket.instances[0]!.receive({ kind: PAGE_TAB_KIND, tabId: "tab-2" });

      expect(window.name).toBe("kept");
    });

    it("is left alone when the page shows no tab", () => {
      window.name = "kept";

      runShim({ ...NAMED, tabId: "" });

      expect(window.name).toBe("kept");
    });
  });

  describe("the title of the page", () => {
    const TITLE = (title: unknown) => ({ kind: "pi_browser_title", title });

    it("follows the title frame the host sends, and the frame is not passed on", () => {
      runShim();
      const got: unknown[] = [];
      window.addEventListener("message", (event) => got.push((event as MessageEvent).data));

      FakeSocket.instances[0]!.receive(TITLE("Release notes"));

      expect(document.title).toBe("Release notes — Pi");
      expect(got).toEqual([]);
    });

    it("changes with each title frame", () => {
      runShim();
      const socket = FakeSocket.instances[0]!;

      socket.receive(TITLE("First"));
      socket.receive(TITLE("Second"));

      expect(document.title).toBe("Second — Pi");
    });

    it("is Pi for a title with nothing in it", () => {
      runShim();

      FakeSocket.instances[0]!.receive(TITLE(""));

      expect(document.title).toBe("Pi");
    });

    it.each([3, null, undefined, { a: 1 }])(
      "keeps the title it has for a title frame carrying %j, and does not pass the frame on",
      (title) => {
        runShim();
        document.title = "kept";
        const got: unknown[] = [];
        window.addEventListener("message", (event) => got.push((event as MessageEvent).data));

        FakeSocket.instances[0]!.receive(TITLE(title));

        expect(document.title).toBe("kept");
        expect(got).toEqual([]);
      },
    );

    it("takes the title as text, not as markup", () => {
      runShim();

      FakeSocket.instances[0]!.receive(TITLE("<b>bold</b>"));

      expect(document.title).toBe("<b>bold</b> — Pi");
      expect(document.querySelector("b")).toBeNull();
    });

    it("is not changed by a frame for the webview that has a title field", () => {
      runShim();
      document.title = "kept";

      FakeSocket.instances[0]!.receive({ kind: "notice", title: "not a page title" });

      expect(document.title).toBe("kept");
    });
  });

  it("stops at a stop code: shows the banner of the code and neither reloads nor asks the host", async () => {
    runShim();
    const socket = FakeSocket.instances[0]!;
    socket.open();

    socket.closeWith(4002);
    await vi.advanceTimersByTimeAsync(120_000);

    expect(banner()?.textContent).toBe("stopped banner");
    expect(banner()?.hidden).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("after any other close, shows the banner of the code and asks the page's own address until it answers", async () => {
    runShim();
    const socket = FakeSocket.instances[0]!;
    socket.open();
    fetchMock.mockImplementation(() => Promise.reject(new Error("down")));

    socket.closeWith(4005);
    expect(banner()?.textContent).toBe("custom banner");
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenLastCalledWith("/ping", {
      cache: "no-store",
      headers: { [KEY_HEADER]: "key-1" },
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("says it is reconnecting for a code that has no banner", async () => {
    runShim();
    FakeSocket.instances[0]!.closeWith(1006);

    expect(banner()?.textContent).toBe("Reconnecting...");
  });

  it("tells the user the chat cannot be reached when the host no longer takes the page's key", async () => {
    runShim();
    FakeSocket.instances[0]!.closeWith(1006);
    fetchMock.mockImplementation(() => Promise.resolve({ ok: false }));

    await vi.advanceTimersByTimeAsync(1000);

    expect(banner()?.textContent).toBe("unreachable banner");
  });

  it("clears the banner once the socket is open", () => {
    runShim();
    const socket = FakeSocket.instances[0]!;
    socket.closeWith(1006);
    expect(banner()?.hidden).toBe(false);

    socket.open();

    expect(banner()?.hidden).toBe(true);
  });

  it("opens a link the webview asks for in the browser instead of sending it to the host", () => {
    runShim();
    const socket = FakeSocket.instances[0]!;
    socket.open();
    const open = vi.spyOn(window, "open").mockImplementation(() => null);

    api().postMessage({ kind: "open_external", url: "https://example.test/x" });
    api().postMessage({ kind: "open_external", url: "javascript:alert(1)" });

    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("https://example.test/x", "_blank", "noopener,noreferrer");
    expect(socket.sent).toEqual([]);
  });

  it("allows the webview to take its API only once", () => {
    runShim();
    acquire();

    expect(() => acquire()).toThrow("acquireVsCodeApi can be called only once");
  });

  describe("when the page comes back to the front", () => {
    const PROBE = '{"kind":"pi_browser_probe"}';
    const REPLY = { kind: "pi_browser_probe_reply" };

    function openSocket(): FakeSocket {
      runShim();
      const socket = FakeSocket.instances[0]!;
      socket.open();
      return socket;
    }

    it("sends one probe when the page becomes visible, and nothing more happens once the reply comes", async () => {
      const socket = openSocket();

      showPage("visible");
      expect(socket.sent).toEqual([PROBE]);
      socket.receive(REPLY);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(socket.closeCalls).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(FakeSocket.instances).toHaveLength(1);
      expect(banner()?.hidden).toBe(true);
    });

    it("sends nothing when the page becomes hidden", async () => {
      const socket = openSocket();

      showPage("hidden");
      await vi.advanceTimersByTimeAsync(60_000);

      expect(socket.sent).toEqual([]);
      expect(socket.closeCalls).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends a probe when the page is restored from the back-forward cache", () => {
      const socket = openSocket();

      restorePage(true);

      expect(socket.sent).toEqual([PROBE]);
    });

    it("sends nothing when the page is shown without having been in the back-forward cache", () => {
      const socket = openSocket();

      restorePage(false);

      expect(socket.sent).toEqual([]);
    });

    it("sends no second probe while one waits for its reply, and sends the next one after the reply", () => {
      const socket = openSocket();

      showPage("visible");
      showPage("hidden");
      showPage("visible");
      restorePage(true);
      expect(socket.sent).toEqual([PROBE]);

      socket.receive(REPLY);
      showPage("visible");
      expect(socket.sent).toEqual([PROBE, PROBE]);
    });

    it("waits 10 seconds for the reply and not less", async () => {
      const socket = openSocket();

      showPage("visible");
      await vi.advanceTimersByTimeAsync(9_999);
      expect(socket.closeCalls).toBe(0);
      expect(banner()?.hidden).toBe(true);

      await vi.advanceTimersByTimeAsync(1);
      expect(socket.closeCalls).toBe(1);
    });

    it("lets go of the socket without a reply: no handler left, the reconnecting banner shown", async () => {
      const socket = openSocket();

      showPage("visible");
      await vi.advanceTimersByTimeAsync(10_000);

      expect(socket.onopen).toBeFalsy();
      expect(socket.onmessage).toBeFalsy();
      expect(socket.onclose).toBeFalsy();
      expect(banner()?.textContent).toBe("Reconnecting...");
      expect(banner()?.hidden).toBe(false);
      expect(FakeSocket.instances).toHaveLength(1);
    });

    it("then asks the host whether it takes the page's key, and keeps asking while it is down", async () => {
      const socket = openSocket();
      fetchMock.mockImplementation(() => Promise.reject(new Error("down")));

      showPage("visible");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fetchMock).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchMock).toHaveBeenLastCalledWith("/ping", {
        cache: "no-store",
        headers: { [KEY_HEADER]: "key-1" },
      });
      await vi.advanceTimersByTimeAsync(2000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(socket.closeCalls).toBe(1);
    });

    it("then reloads the page once the host answers", async () => {
      openSocket();
      const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});

      showPage("visible");
      await vi.advanceTimersByTimeAsync(11_000);

      expect(reload).toHaveBeenCalledTimes(1);
    });

    it("then says the chat cannot be reached when the host no longer takes the page's key", async () => {
      openSocket();
      const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
      fetchMock.mockImplementation(() => Promise.resolve({ ok: false }));

      showPage("visible");
      await vi.advanceTimersByTimeAsync(11_000);

      expect(banner()?.textContent).toBe("unreachable banner");
      expect(reload).not.toHaveBeenCalled();
    });

    it("does not wait a second time when the socket it let go of reports its close later", async () => {
      const socket = openSocket();
      fetchMock.mockImplementation(() => Promise.resolve({ ok: false }));

      showPage("visible");
      await vi.advanceTimersByTimeAsync(11_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      socket.closeWith(1006);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(banner()?.textContent).toBe("unreachable banner");
    });

    it("leaves a close that comes while it waits to the close path, which waits once", async () => {
      const socket = openSocket();
      fetchMock.mockImplementation(() => Promise.resolve({ ok: false }));

      showPage("visible");
      socket.closeWith(1006);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(socket.closeCalls).toBe(0);
    });

    it("stays stopped at a stop code that comes while it waits", async () => {
      const socket = openSocket();

      showPage("visible");
      socket.closeWith(4002);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(socket.closeCalls).toBe(0);
      expect(banner()?.textContent).toBe("stopped banner");
    });

    it("does not pass the reply on to the webview", () => {
      const socket = openSocket();
      const got: unknown[] = [];
      window.addEventListener("message", (event) => got.push((event as MessageEvent).data));

      showPage("visible");
      socket.receive(REPLY);
      socket.receive({ kind: "notice", text: "hi" });

      expect(got).toEqual([{ kind: "notice", text: "hi" }]);
    });

    it("does nothing while the socket is still connecting", async () => {
      runShim();
      const socket = FakeSocket.instances[0]!;

      showPage("visible");
      restorePage(true);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(socket.sent).toEqual([]);
      expect(socket.closeCalls).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("does nothing once the socket has closed, leaving the close path to wait", async () => {
      const socket = openSocket();
      fetchMock.mockImplementation(() => Promise.resolve({ ok: false }));
      socket.closeWith(1006);

      showPage("visible");
      restorePage(true);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(socket.sent).toEqual([]);
      expect(socket.closeCalls).toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("does nothing for a page that has no key", async () => {
      (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
        "http://127.0.0.1:5000/s/tab-1",
      );
      runShim();

      showPage("visible");
      restorePage(true);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(FakeSocket.instances).toHaveLength(0);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(banner()?.textContent).toBe("sign-in message");
    });
  });
});

describe("the session list's content", () => {
  const one = (
    rows: {
      sessionId: string;
      tabId?: string;
      title: string;
      meta?: string;
      active?: boolean;
      project?: string;
    }[],
  ) => ({
    open: rows,
    recent: [],
    recentTotal: 0,
    page: 1,
    pageCount: 1,
  });

  function attributeOf(tag: string, name: string): string | null {
    return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
  }

  function tagsOf(html: string): string[] {
    return html.match(/<a [^>]*>/g) ?? [];
  }

  function windowsBySession(html: string): Record<string, string | null> {
    const windows: Record<string, string | null> = {};
    for (const tag of tagsOf(html)) {
      const session = attributeOf(tag, "data-session");
      if (session !== null) windows[session] = attributeOf(tag, "data-window");
    }
    return windows;
  }

  it("lists each session as a link by id, and New chat, with no script and no address", () => {
    const html = startListBodyHtml({
      open: [
        { sessionId: "s-a", title: "Alpha", meta: "just now · 2 messages", active: true },
        { sessionId: "s-b", title: "" },
      ],
      recent: [{ sessionId: "s-c", title: "Gamma", meta: "3 days ago · 1 message" }],
      recentTotal: 1,
      page: 1,
      pageCount: 1,
    });

    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('<a class="row" href="#" data-open="session" data-session="s-a">');
    expect(html).toContain('<a class="row" href="#" data-open="session" data-session="s-b">');
    expect(html).toContain('<a class="row" href="#" data-open="session" data-session="s-c">');
    expect(html).toContain('<a class="new" href="#" data-open="new">New chat</a>');
    expect(html).not.toMatch(/href="[^#]/);
    expect(html).not.toContain("k=");
    expect(html).toContain(
      '<span class="title">Alpha</span><span class="badge">Active in VS Code</span>',
    );
    expect(html).toContain('<div class="meta">just now · 2 messages</div>');
    expect(html).toContain('<span class="title">(Untitled chat)</span>');
    expect(html).toContain("Open in VS Code");
    expect(html).toContain("Recent sessions");
    expect(html).toContain("<h1>Pi chats</h1>");
  });

  it("holds the content only, not a page", () => {
    const html = startListBodyHtml(one([{ sessionId: "s-a", title: "Alpha" }]));

    expect(html).not.toContain("<html");
    expect(html).not.toContain("<head>");
    expect(html).not.toContain("<style");
  });

  it("shows the project after the title line, before when and how many, and apart from the active badge", () => {
    const html = startListBodyHtml(
      one([
        { sessionId: "s-a", title: "Alpha", meta: "just now · 2 messages", project: "docs-site" },
        { sessionId: "s-b", title: "Beta", project: "only-project" },
        { sessionId: "s-c", title: "Gamma", meta: "3 days ago · 1 message" },
      ]),
    );

    expect(html).toContain(
      '<div class="meta"><span class="project">docs-site</span> just now · 2 messages</div>',
    );
    expect(html).toContain('<div class="meta"><span class="project">only-project</span></div>');
    expect(html).toContain('<div class="meta">3 days ago · 1 message</div>');
    expect(html.match(/class="project"/g)).toHaveLength(2);
  });

  it("shows no project for a row that has none or an empty one", () => {
    const html = startListBodyHtml(
      one([
        { sessionId: "s-a", title: "Alpha", meta: "just now · 2 messages", project: "" },
        { sessionId: "s-b", title: "Beta", meta: "3 days ago · 1 message" },
        { sessionId: "s-c", title: "Gamma", meta: "1 hour ago · 5 messages", project: "control" },
      ]),
    );

    expect(html.match(/class="project"/g)).toHaveLength(1);
    expect(html).toContain('<span class="project">control</span> 1 hour ago · 5 messages');
    expect(html).toContain('<div class="meta">just now · 2 messages</div>');
    expect(html).toContain('<div class="meta">3 days ago · 1 message</div>');
  });

  it("escapes what a session's title, details and id hold", () => {
    const title = '"><img src=x onerror=alert(1)>';
    const html = startListBodyHtml(
      one([{ sessionId: 'a"><b>', title, meta: title, project: title }]),
    );

    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&quot;&gt;&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain('data-session="a&quot;&gt;&lt;b&gt;"');
    expect(html).toContain(
      '<span class="project">&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</span>',
    );
  });

  it("says when there is no session, and offers New chat", () => {
    const html = startListBodyHtml(one([]));

    expect(html).toContain("No sessions yet.");
    expect(html).toContain('data-open="new"');
  });

  it("is served under a policy that allows no script, for the pages without one", () => {
    expect(START_PAGE_CSP).toContain("default-src 'none'");
    expect(START_PAGE_CSP).not.toContain("script-src");
  });

  describe("shows the pager", () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ sessionId: `r-${i}`, title: "R" }));

    it("with newer and older pages by number, and all of them, for a page in the middle", () => {
      const html = startListBodyHtml({
        open: [],
        recent: rows,
        recentTotal: 75,
        page: 2,
        pageCount: 3,
      });

      expect(html).toContain('<a href="#" data-page="1">← Newer</a>');
      expect(html).toContain('<a href="#" data-page="3">Older →</a>');
      expect(html).toContain('<a href="#" data-all="1">Show all (75)</a>');
      expect(html).toContain("31–60 of 75");
    });

    it("with no newer link on the first page and no older link on the last", () => {
      const first = startListBodyHtml({
        open: [],
        recent: rows,
        recentTotal: 75,
        page: 1,
        pageCount: 3,
      });
      const last = startListBodyHtml({
        open: [],
        recent: rows.slice(0, 15),
        recentTotal: 75,
        page: 3,
        pageCount: 3,
      });

      expect(first).not.toContain("Newer");
      expect(first).toContain('data-page="2"');
      expect(last).not.toContain("Older");
      expect(last).toContain('data-page="2"');
    });

    it("not when every session is shown, and not when one page holds them all", () => {
      const all = startListBodyHtml(
        { open: [], recent: rows, recentTotal: 75, page: 1, pageCount: 3 },
        { all: true },
      );
      const small = startListBodyHtml({
        open: [],
        recent: rows.slice(0, 5),
        recentTotal: 5,
        page: 1,
        pageCount: 1,
      });

      expect(all).not.toContain('class="pager"');
      expect(small).not.toContain('class="pager"');
    });

    it("shows the open tabs on the first page and with all, not on the others", () => {
      const list = (page: number) => ({
        open: [{ sessionId: "s-open", title: "Alpha" }],
        recent: rows,
        recentTotal: 75,
        page,
        pageCount: 3,
      });

      expect(startListBodyHtml(list(1))).toContain("Open in VS Code");
      expect(startListBodyHtml(list(2))).not.toContain("Open in VS Code");
      expect(startListBodyHtml(list(2), { all: true })).toContain("Open in VS Code");
    });
  });

  describe("names the window each link opens in", () => {
    const WINDOWS = { all: false, windowNamePrefix: "pi-5000-" } as const;
    const list = {
      open: [
        { sessionId: "s-a", tabId: "tab-a", title: "Alpha" },
        { sessionId: "s-b", tabId: "0f8fad5b-d9cb-469f-a165-70867728950e", title: "Beta" },
      ],
      recent: [{ sessionId: "s-c", title: "Gamma" }],
      recentTotal: 1,
      page: 1,
      pageCount: 1,
    };

    it("for the tab for a session VS Code has open, and for the session for any other", () => {
      const windows = windowsBySession(startListBodyHtml(list, WINDOWS));

      expect(windows["s-a"]).toBe("pi-5000-t-tab-a");
      expect(windows["s-b"]).toBe("pi-5000-t-0f8fad5b-d9cb-469f-a165-70867728950e");
      expect(windows["s-c"]).toBe("pi-5000-s-s-c");
    });

    it("for this rendering of the page for New chat, and for another rendering by another name", () => {
      const newName = (html: string): string | null =>
        attributeOf(
          tagsOf(html).find((tag) => tag.includes('data-open="new"')) ?? "",
          "data-window",
        );
      const first = newName(startListBodyHtml(list, WINDOWS));
      const second = newName(startListBodyHtml(list, WINDOWS));

      expect(first).toMatch(/^pi-5000-new-[A-Za-z0-9]{8,}$/);
      expect(second).toMatch(/^pi-5000-new-[A-Za-z0-9]{8,}$/);
      expect(second).not.toBe(first);
    });

    it("never as _blank, and never with noopener", () => {
      const html = startListBodyHtml(list, WINDOWS);

      expect(html).not.toContain("_blank");
      expect(html).not.toContain("noopener");
      expect(html).not.toContain("target=");
      expect(html).not.toMatch(/<a [^>]*\brel=/);
    });

    it("by a name of the characters of an id, which does not begin with an underscore", () => {
      const html = startListBodyHtml(
        {
          open: [{ sessionId: "_s.1~x", tabId: "_t.1~x", title: "Alpha" }],
          recent: [{ sessionId: "_s.2~y", title: "Gamma" }],
          recentTotal: 1,
          page: 1,
          pageCount: 1,
        },
        WINDOWS,
      );
      const names = Object.values(windowsBySession(html)).filter((name) => name !== null);

      expect(names).toHaveLength(2);
      for (const name of names) {
        expect(name).toMatch(/^[A-Za-z0-9][A-Za-z0-9._~-]*$/);
      }
    });

    it.each([
      ["a session id with a space", { sessionId: "a b", title: "x" }],
      ["a session id with a quote", { sessionId: 'a"b', title: "x" }],
      ["a session id with a slash", { sessionId: "a/b", title: "x" }],
      ["a session id that is empty", { sessionId: "", title: "x" }],
    ])("with no name for %s, so the link opens where it is", (_label, row) => {
      const tags = tagsOf(startListBodyHtml(one([row]), WINDOWS)).filter((tag) =>
        tag.includes('data-open="session"'),
      );

      expect(tags).toHaveLength(1);
      expect(attributeOf(tags[0]!, "data-window")).toBeNull();
    });

    it.each([
      ["no prefix", { all: false }],
      ["an empty prefix", { all: false, windowNamePrefix: "" }],
    ])("with no name at all for %s", (_label, options) => {
      const html = startListBodyHtml(list, options);

      expect(html).not.toContain("data-window=");
    });

    it("only for the links that open a chat, not the pager's", () => {
      const rows = Array.from({ length: 30 }, (_, i) => ({ sessionId: `r-${i}`, title: "R" }));
      const html = startListBodyHtml(
        { open: list.open, recent: rows, recentTotal: 75, page: 2, pageCount: 3 },
        WINDOWS,
      );
      const pagerTags = tagsOf(html).filter(
        (tag) => tag.includes("data-page=") || tag.includes("data-all="),
      );

      expect(pagerTags).toHaveLength(3);
      for (const tag of pagerTags) expect(tag).not.toContain("data-window");
    });

    it("not for the link back from a session that is gone", () => {
      expect(startGoneBodyHtml()).not.toContain("data-window");
    });
  });
});

describe("the content for a session that is gone", () => {
  it("says so and links back to the list, with no script", () => {
    const html = startGoneBodyHtml();

    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("This session is no longer in this workspace.");
    expect(html).toContain('<a href="#" data-page="1">Back to the list</a>');
  });
});

describe("the content of the entry page's list of windows", () => {
  it("links each window's session list under its name and port, with no script", () => {
    const html = directoryBodyHtml([
      { href: "/p/8101/", title: "docs <site>", port: 8101 },
      { href: "http://127.0.0.1:8102/p/8102/", title: "", port: 8102 },
    ]);

    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('href="/p/8101/"');
    expect(html).toContain('href="http://127.0.0.1:8102/p/8102/"');
    expect(html).toContain("docs &lt;site&gt;");
    expect(html).not.toContain("<site>");
    expect(html).toContain("(Untitled window)");
    expect(html).toContain("Port 8101");
    expect(html).toContain("Port 8102");
    expect(html).toContain("<h1>Pi windows</h1>");
  });

  it("escapes the address of a window", () => {
    const html = directoryBodyHtml([{ href: '/p/1/"><b>', title: "x", port: 1 }]);

    expect(html).not.toContain("<b>");
    expect(html).toContain('href="/p/1/&quot;&gt;&lt;b&gt;"');
  });

  it("says so when no window serves Power access", () => {
    expect(directoryBodyHtml([])).toContain("No VS Code window serves Power access.");
  });
});

describe("the Power access pages", () => {
  const POWER = {
    nonce: "nonce-value",
    basePath: "/p/8101",
    entryApiPrefix: "/.pi-studio/api/",
  } as const;
  const scriptOf = (html: string): string =>
    /<script nonce="[^"]*">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";

  it.each(["entry", "sessions"] as const)(
    "carries the nonce on its one script, on the %s page",
    (kind) => {
      const html = getPowerAccessHtml({ ...POWER, kind });

      expect(html.match(/<script/gi)).toHaveLength(1);
      expect(html).toContain('<script nonce="nonce-value">');
      expect(scriptOf(html)).toContain("localStorage");
    },
  );

  it("escapes the nonce in the attribute", () => {
    const html = getPowerAccessHtml({ ...POWER, kind: "entry", nonce: 'a"b' });

    expect(html).toContain('<script nonce="a&quot;b">');
  });

  it("holds no key: no key in any link or address, and the key is read from the fragment only at run time", () => {
    for (const kind of ["entry", "sessions"] as const) {
      const html = getPowerAccessHtml({ ...POWER, kind });

      expect(html).not.toMatch(/[?&]k=/);
      expect(html).not.toMatch(/href="[^"]*k=/);
      expect(scriptOf(html)).toContain("location.hash");
      expect(scriptOf(html)).not.toMatch(/[?&]k=/);
    }
  });

  it("tells the script its kind, base path, entry API prefix, device header and storage name", () => {
    const code = scriptOf(getPowerAccessHtml({ ...POWER, kind: "sessions" }));

    expect(code).toContain('"kind":"sessions"');
    expect(code).toContain('"basePath":"/p/8101"');
    expect(code).toContain('"entryApiPrefix":"/.pi-studio/api/"');
    expect(code).toContain('"deviceHeader":"x-pi-device"');
    expect(code).toContain(`"deviceItem":"${DEVICE_ITEM}"`);
    expect(scriptOf(getPowerAccessHtml({ ...POWER, kind: "entry" }))).toContain('"kind":"entry"');
  });

  it("keeps a base path that closes the script out of the script", () => {
    const html = getPowerAccessHtml({ ...POWER, kind: "entry", basePath: "/p/</script><b>" });

    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html).not.toContain("<b>");
  });

  it("is titled Pi windows for the entry page and Pi chats for a session list, and says it is loading", () => {
    const entry = getPowerAccessHtml({ ...POWER, kind: "entry" });
    const sessions = getPowerAccessHtml({ ...POWER, kind: "sessions" });

    expect(entry).toContain("<title>Pi windows</title>");
    expect(sessions).toContain("<title>Pi chats</title>");
    expect(entry).toContain('<main id="pi-start">');
    expect(entry).toContain("Loading");
  });

  it("puts the style sheet under the base path, with its version when it is known", () => {
    expect(getPowerAccessHtml({ ...POWER, kind: "sessions" })).toContain(
      'href="/p/8101/static/web-theme.css"',
    );
    expect(
      getPowerAccessHtml({
        ...POWER,
        kind: "sessions",
        staticVersions: { "web-theme.css": "tHeMe" },
      }),
    ).toContain('href="/p/8101/static/web-theme.css?v=tHeMe"');
    expect(getPowerAccessHtml({ ...POWER, basePath: "", kind: "entry" })).toContain(
      'href="/static/web-theme.css"',
    );
  });

  it("styles what the script fills in: links in the theme's color, titles cut at two lines, the project and the hidden words", () => {
    const html = getPowerAccessHtml({ ...POWER, kind: "sessions" });
    const titleRule = /\.title \{[^}]*\}/.exec(html)?.[0] ?? "";

    expect(html).toContain("a { color: var(--vscode-textLink-foreground); }");
    expect(html).toContain("color: var(--vscode-foreground)");
    expect(titleRule).toContain("-webkit-line-clamp: 2");
    expect(titleRule).toContain("-webkit-box-orient: vertical");
    expect(titleRule).toContain("overflow-wrap: anywhere");
    expect(titleRule).not.toContain("white-space: nowrap");
    expect(titleRule).not.toContain("text-overflow");
    expect(html).toMatch(/\.project \{[^}]*border-radius/);
    expect(html).toContain(".visually-hidden {");
  });
});

describe("the script of the Power access session list", () => {
  const POWER = {
    nonce: "nonce-value",
    basePath: "/p/8101",
    entryApiPrefix: "/.pi-studio/api/",
  } as const;
  const LIST_HTML =
    '<a data-open="session" data-session="s-a" data-window="pi-8101-s-s-a" href="#">Alpha</a>';
  let fetchMock: ReturnType<typeof vi.fn>;
  let opened: { location: { href: string; replace: ReturnType<typeof vi.fn> } };
  let openSpy: ReturnType<typeof vi.spyOn>;
  let assignSpy: ReturnType<typeof vi.spyOn>;
  let listeners: [string, EventListenerOrEventListenerObject][] = [];

  const reply = (status: number, data: unknown): Promise<unknown> =>
    Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      json: () => Promise.resolve(data),
    });
  const main = (): HTMLElement => document.getElementById("pi-start")!;
  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
  const touch = (coarse: boolean): void => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: coarse && query === "(pointer: coarse)",
    }));
  };
  const start = async (): Promise<void> => {
    const html = getPowerAccessHtml({ ...POWER, kind: "sessions" });
    const code = /<script nonce="[^"]*">([\s\S]*?)<\/script>/.exec(html)![1]!;
    new Function(code)();
    await flush();
  };
  const pageshow = (persisted: boolean): void => {
    const event = new Event("pageshow");
    Object.defineProperty(event, "persisted", { value: persisted });
    window.dispatchEvent(event);
  };
  const sessionCalls = (): number =>
    fetchMock.mock.calls.filter((call) => String(call[0]).endsWith("/api/sessions")).length;

  beforeEach(() => {
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
      "http://127.0.0.1:5000/p/8101/",
    );
    localStorage.clear();
    localStorage.setItem(DEVICE_ITEM, "credential");
    document.body.innerHTML = '<main id="pi-start"><p class="empty">Loading…</p></main>';
    fetchMock = vi.fn((path: string) =>
      String(path).endsWith("/api/open")
        ? reply(200, { url: "/p/8101/?t=one-time" })
        : reply(200, { title: "Pi chats", html: LIST_HTML }),
    );
    vi.stubGlobal("fetch", fetchMock);
    opened = { location: { href: "about:blank", replace: vi.fn() } };
    openSpy = vi.spyOn(window, "open").mockReturnValue(opened as unknown as Window);
    assignSpy = vi.spyOn(window.location, "assign").mockImplementation(() => {});
    touch(false);
    listeners = [];
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
      listeners.push([type, listener]);
      add(type, listener, options);
    });
  });

  afterEach(() => {
    for (const [type, listener] of listeners) window.removeEventListener(type, listener);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("opens a chat in the window its link names on a device with a mouse", async () => {
    await start();
    main().querySelector<HTMLElement>("a[data-open]")!.click();
    await flush();

    expect(openSpy).toHaveBeenCalledWith("", "pi-8101-s-s-a");
    expect(opened.location.replace).toHaveBeenCalledWith("/p/8101/?t=one-time");
    expect(assignSpy).not.toHaveBeenCalled();
  });

  it("opens a chat in this tab on a touch device, holding no window it opened", async () => {
    touch(true);
    await start();
    main().querySelector<HTMLElement>("a[data-open]")!.click();
    await flush();

    expect(openSpy).not.toHaveBeenCalled();
    expect(assignSpy).toHaveBeenCalledWith("/p/8101/?t=one-time");
  });

  it("shows a restored page as it was and brings it up to date behind it", async () => {
    await start();
    expect(sessionCalls()).toBe(1);
    fetchMock.mockImplementation(() =>
      reply(200, { title: "Pi chats", html: '<p id="newer">Newer</p>' }),
    );

    pageshow(true);
    expect(main().innerHTML).toContain("Alpha");
    await flush();

    expect(sessionCalls()).toBe(2);
    expect(main().innerHTML).toContain("Newer");
  });

  it("asks for nothing when the page is shown without having been kept", async () => {
    await start();
    pageshow(false);
    await flush();

    expect(sessionCalls()).toBe(1);
  });

  it("keeps the list of a restored page when the refresh fails, and says so when the sign-in is gone", async () => {
    await start();
    fetchMock.mockImplementation(() => reply(503, { error: "down" }));
    pageshow(true);
    await flush();
    expect(main().innerHTML).toContain("Alpha");

    fetchMock.mockImplementation(() => reply(401, { error: "not signed in" }));
    pageshow(true);
    await flush();
    expect(main().textContent).toContain("not signed in to Power access");
  });
});

describe("the window menu of the session list", () => {
  const list = {
    open: [{ sessionId: "s-a", title: "Alpha" }],
    recent: [],
    recentTotal: 0,
    page: 1,
    pageCount: 1,
  };
  const menu: WindowMenu = {
    label: "docs <site>",
    windows: [
      { href: '/p/8102/?x="1"', title: "other <i>", port: 8102, current: false },
      { href: "/p/8101/", title: "docs <site>", port: 8101, current: true },
      { href: "/p/8103/", title: "", port: 8103, current: false },
    ],
    allHref: "/?y=2",
  };
  const menuOf = (html: string): string =>
    /<details class="menu">[\s\S]*?<\/details>/.exec(html)?.[0] ?? "";

  it.each([
    ["the list", () => startListBodyHtml(list, { all: false, windowMenu: menu })],
    ["the gone content", () => startGoneBodyHtml(menu)],
  ])(
    "is on %s: other windows linked, this one marked and not linked, All windows last, no script",
    (_, html) => {
      const page = html();
      const items = menuOf(page);

      expect(page).not.toMatch(/<script/i);
      expect(items).toContain('<a href="/p/8102/?x=&quot;1&quot;">');
      expect(items).toContain("other &lt;i&gt;");
      expect(items).not.toContain("<i>");
      expect(items).toContain("(Untitled window)");
      expect(items).toContain('<li aria-current="page">');
      expect(items).toContain("Port 8101 · this window");
      expect(items).not.toContain('href="/p/8101/"');
      expect(items).toContain('<li class="menu-all"><a href="/?y=2">All windows</a></li>');
      expect(items.indexOf("Port 8102")).toBeLessThan(items.indexOf("Port 8101"));
      expect(items.indexOf("Port 8101")).toBeLessThan(items.indexOf("Port 8103"));
      expect(items.indexOf("Port 8103")).toBeLessThan(items.indexOf("All windows"));
      expect(items).not.toContain("target=");
    },
  );

  it("sits at the top right, after the heading and New chat, and has no menu without one", () => {
    const withMenu = startListBodyHtml(list, { all: false, windowMenu: menu });
    expect(withMenu.indexOf("<h1>Pi chats</h1>")).toBeLessThan(withMenu.indexOf('class="new"'));
    expect(withMenu.indexOf('class="new"')).toBeLessThan(
      withMenu.indexOf('<details class="menu">'),
    );
    expect(withMenu).toContain('<div class="tools">');
    for (const html of [startListBodyHtml(list, { all: false }), startGoneBodyHtml()]) {
      expect(html).not.toContain("<details");
      expect(html).not.toContain("← Windows");
      expect(html).not.toContain("<summary>");
    }
  });

  it("reads as the name beside it, with only the visible words hidden from sight and the marks from speech", () => {
    const summary =
      /<summary>[\s\S]*?<\/summary>/.exec(
        menuOf(startListBodyHtml(list, { all: false, windowMenu: menu })),
      )?.[0] ?? "";

    expect(summary).not.toContain("aria-label");
    expect(summary).toContain('<span aria-hidden="true">☰</span>');
    expect(summary).toContain('<span aria-hidden="true">▾</span>');
    expect(summary).toContain(
      '<span class="visually-hidden">Switch window: </span><span class="menu-label">docs &lt;site&gt;</span>',
    );
    const unnamed =
      /<summary>[\s\S]*?<\/summary>/.exec(
        menuOf(startGoneBodyHtml({ ...menu, label: undefined })),
      )?.[0] ?? "";
    expect(unnamed).toContain('<span class="visually-hidden">Switch window</span>');
    expect(unnamed).not.toContain("menu-label");
  });

  it("keeps the session row classes out of the menu", () => {
    for (const html of [
      startListBodyHtml(list, { all: false, windowMenu: menu }),
      startGoneBodyHtml(menu),
    ]) {
      const items = menuOf(html);
      expect(items).not.toMatch(/class="(title|meta|row)"/);
      expect(items).not.toContain('class="line"');
    }
  });

  it("keeps the gone content's own text and its way back to the list", () => {
    const gone = startGoneBodyHtml(menu);

    expect(gone).toContain("This session is no longer in this workspace.");
    expect(gone).toContain('<a href="#" data-page="1">Back to the list</a>');
  });
});

describe("the dot of a session's state on the session list", () => {
  const list = (open: { sessionId: string; title: string; status?: any }[]) => ({
    open,
    recent: [],
    recentTotal: 0,
    page: 1,
    pageCount: 1,
  });

  const parse = (html: string) => {
    const root = document.createElement("div");
    root.innerHTML = html;
    return root;
  };

  const dotsOf = (html: string) => [...parse(html).querySelectorAll(".status")];

  it.each([
    ["permission", "Waiting for your permission", "oklch(0.75 0.15 60)"],
    ["question", "Waiting for your answer", "oklch(0.75 0.15 60)"],
    ["auth", "Waiting for authentication", "oklch(0.75 0.15 60)"],
    ["running", "Running", "oklch(0.75 0.15 145)"],
    ["waiting", "Waiting to resume automatically", "oklch(0.65 0 0)"],
    ["error", "Stopped with an error", "oklch(0.65 0.2 25)"],
  ] as const)(
    "draws a %s dot in its color, with its title and aria-label, before the title of the row",
    (status, label, color) => {
      const html = startListBodyHtml(list([{ sessionId: "s-a", title: "Alpha", status }]));

      const dots = dotsOf(html);
      expect(dots).toHaveLength(1);
      const dot = dots[0]!;
      expect(dot.textContent).toBe("●");
      expect(dot.getAttribute("role")).toBe("img");
      expect(dot.getAttribute("title")).toBe(label);
      expect(dot.getAttribute("aria-label")).toBe(label);
      expect(dot.getAttribute("style")).toBe(`color:${color}`);
      expect(dot.nextElementSibling?.className).toBe("title");
      expect(dot.parentElement?.className).toBe("line");
    },
  );

  it("draws no dot on a row without a status, beside rows that have one", () => {
    const html = startListBodyHtml(
      list([
        { sessionId: "s-a", title: "Alpha" },
        { sessionId: "s-b", title: "Beta", status: "running" },
      ]),
    );

    const rows = [...parse(html).querySelectorAll("li")];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector(".status")).toBeNull();
    expect(rows[1]!.querySelector(".status")?.getAttribute("title")).toBe("Running");
  });

  it("draws a dot with no script in the content, so it is the state when the list was made", () => {
    const html = startListBodyHtml(list([{ sessionId: "s-a", title: "Alpha", status: "error" }]));

    expect(dotsOf(html)).toHaveLength(1);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/http-equiv="refresh"/i);
    expect(START_PAGE_CSP).toContain("style-src 'self' 'unsafe-inline'");
  });
});

describe("the pages of Restricted access without the chat", () => {
  it("lists only the rows it is given, each a link to its prefix, without the theme's style sheet", () => {
    const html = getRestrictedDirectoryHtml([
      { href: "/p/8201/w/0123456789abcdefabcd/", title: "<b>alpha</b>", port: 8201 },
      { href: "/p/8202/w/abcdefabcd0123456789/", title: "", port: 8202 },
    ]);

    expect(html).toContain('href="/p/8201/w/0123456789abcdefabcd/"');
    expect(html).toContain("&lt;b&gt;alpha&lt;/b&gt;");
    expect(html).toContain("(Untitled workspace)");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("web-theme.css");
  });

  it("says when no workspace the member may use is served", () => {
    expect(getRestrictedDirectoryHtml([])).toContain("No workspace you may use is served now.");
  });

  it("sends a request outside the prefix to the list", () => {
    const html = getNotServedHereHtml();

    expect(html).toContain('<a href="/">');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("web-theme.css");
  });
});

describe("the tab icon of the pages without the chat", () => {
  const POWER = { nonce: "n", basePath: "/p/8101", entryApiPrefix: "/.pi-studio/api/" } as const;
  const link = `<link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URL}">`;

  it.each([
    ["the Power access entry page", getPowerAccessHtml({ ...POWER, kind: "entry" })],
    ["the Power access session list", getPowerAccessHtml({ ...POWER, kind: "sessions" })],
    ["the Restricted access directory", getRestrictedDirectoryHtml([])],
    ["the Restricted access session list", getRestrictedSessionsHtml("/p/8101", [])],
    ["the page of a path not served here", getNotServedHereHtml()],
    ["the page of a refused download", getDownloadRefusedHtml("Not here.")],
  ])("carries the same icon as the chat page on %s", (_name, html) => {
    expect(html).toContain(link);
  });

  it("lets the pages without script show it, and no other image", () => {
    const imgSrc = START_PAGE_CSP.split("; ").filter((part) => part.startsWith("img-src "));

    expect(imgSrc).toEqual(["img-src data:"]);
  });
});
