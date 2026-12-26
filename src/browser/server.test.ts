import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { WebSocket } from "ws";
import { CLOSE_SHUTDOWN, CLOSE_TAB_NOT_OPEN } from "./close-codes.ts";
import { FAVICON_DATA_URL, KEY_HEADER, KEY_PROTOCOL_PREFIX, type PageTexts } from "./page.ts";
import {
  startWebServer,
  type FaceChannel,
  type ServerLayout,
  type StartList,
  type StartOpenResult,
  type WebServer,
  type WebServerOptions,
} from "./server.ts";

type Reply = { status: number; headers: http.IncomingHttpHeaders; body: string };

const PAGE: PageTexts = {
  closeBanners: { 4002: "stopped banner" },
  stopCodes: [4002],
  unreachableBanner: "unreachable banner",
  notSignedInMessage: "sign-in message",
};

function request(
  port: number,
  pathname: string,
  headers: Record<string, string> = {},
  method = "GET",
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method,
        headers: { host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function requestRaw(
  port: number,
  pathname: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        headers: { host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function connect(
  port: number,
  headers: Record<string, string>,
  wsPath = "/ws",
  key?: string,
): Promise<{ ws?: WebSocket; status?: number }> {
  return new Promise((resolve) => {
    const protocols = key === undefined ? [] : [`${KEY_PROTOCOL_PREFIX}${key}`];
    const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`, protocols, { headers });
    ws.on("open", () => resolve({ ws }));
    ws.on("unexpected-response", (_req, res) => resolve({ status: res.statusCode }));
    ws.on("error", () => resolve({}));
  });
}

function tokenOf(url: string): string {
  return new URL(url).searchParams.get("t")!;
}

const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

interface Harness {
  dist: string;
  server: WebServer;
  channels: { channel: FaceChannel; tabId: string }[];
  onAttach: (channel: FaceChannel, tabId: string) => void;
}

async function start(
  layout: ServerLayout,
  extra: Partial<WebServerOptions> = {},
): Promise<Harness> {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "web-server-"));
  fs.writeFileSync(path.join(dist, "webview.js"), "console.log(1)");
  fs.writeFileSync(path.join(dist, "secret.txt"), "no");
  const harness = { dist, channels: [], onAttach: () => {} } as unknown as Harness;
  harness.server = await startWebServer({
    port: 0,
    distDir: dist,
    layout,
    page: PAGE,
    acceptor: {
      attachFace: (channel, tabId) => {
        harness.channels.push({ channel, tabId });
        harness.onAttach(channel, tabId);
      },
    },
    ...extra,
  });
  return harness;
}

async function stop(harness: Harness): Promise<void> {
  await harness.server.close();
  fs.rmSync(harness.dist, { recursive: true, force: true });
}

async function signIn(harness: Harness, url = harness.server.issueUrl()): Promise<string> {
  const issued = new URL(url);
  const res = await request(harness.server.port, issued.pathname + issued.search);
  expect(res.status).toBe(302);
  expect(res.headers["set-cookie"]).toBeUndefined();
  const key = /#c=([A-Za-z0-9_-]{43})$/.exec(res.headers.location ?? "")?.[1];
  expect(key).toBeDefined();
  return key!;
}

describe("startWebServer in the root layout", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await start("root");
  });

  afterEach(async () => {
    await stop(h);
  });

  it("listens on 127.0.0.1 only and issues a URL with the token", () => {
    expect(h.server.issueUrl()).toMatch(
      new RegExp(`^http://127\\.0\\.0\\.1:${h.server.port}/\\?t=[A-Za-z0-9_-]{43}$`),
    );
  });

  it("answers 421 to a request for another host name", async () => {
    expect(
      (await request(h.server.port, "/", { host: `evil.example:${h.server.port}` })).status,
    ).toBe(421);
    expect((await request(h.server.port, "/", { host: "127.0.0.1:1" })).status).toBe(421);
  });

  it("accepts localhost as the host name", async () => {
    expect((await request(h.server.port, "/", { host: `localhost:${h.server.port}` })).status).toBe(
      200,
    );
  });

  it("refuses methods other than GET", async () => {
    expect((await request(h.server.port, "/", {}, "POST")).status).toBe(405);
  });

  it("serves the page to anyone: it holds no secret, and the texts of the host are in it", async () => {
    const page = await request(h.server.port, "/");
    expect(page.status).toBe(200);
    expect(page.body).toContain("/static/webview.js");
    expect(page.body).toContain('"wsPath":"/ws"');
    expect(page.body).toContain('window.__PI_TAB_ID__ = ""');
    expect(page.body).toContain("sign-in message");
    expect(page.headers["content-security-policy"]).toMatch(/frame-ancestors 'none'/);
  });

  it("serves a page that gives its window no name", async () => {
    const page = await request(h.server.port, "/");

    expect(page.body).toContain('"windowNamePrefix":""');
  });

  it("swaps the token once for the key, in the fragment of a redirect to the page, with no cookie", async () => {
    const url = h.server.issueUrl();
    const res = await request(h.server.port, `/?t=${tokenOf(url)}`);
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^\/#c=[A-Za-z0-9_-]{43}$/);
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect((await request(h.server.port, `/?t=${tokenOf(url)}`)).status).toBe(403);
  });

  it("gives every exchange the same key, one for the server", async () => {
    expect(await signIn(h)).toBe(await signIn(h));
  });

  it("holds several tokens at once, each good for one exchange", async () => {
    const first = h.server.issueUrl();
    const second = h.server.issueUrl();
    expect((await request(h.server.port, `/?t=${tokenOf(second)}`)).status).toBe(302);
    expect((await request(h.server.port, `/?t=${tokenOf(first)}`)).status).toBe(302);
    expect((await request(h.server.port, `/?t=${tokenOf(first)}`)).status).toBe(403);
    expect((await request(h.server.port, `/?t=${tokenOf(second)}`)).status).toBe(403);
  });

  it("refuses a token past its lifetime, and one without a lifetime does not expire", async () => {
    const short = h.server.issueUrl({ ttlMs: 5 });
    const long = h.server.issueUrl();
    await settle(40);
    expect((await request(h.server.port, `/?t=${tokenOf(short)}`)).status).toBe(403);
    expect((await request(h.server.port, `/?t=${tokenOf(long)}`)).status).toBe(302);
  });

  it("refuses a token meant for a tab and a lifetime that is not a positive number", () => {
    expect(() => h.server.issueUrl({ tabId: "tab-1" })).toThrow();
    expect(() => h.server.issueUrl({ ttlMs: 0 })).toThrow();
    expect(() => h.server.issueUrl({ ttlMs: Number.NaN })).toThrow();
  });

  it("answers the browser's favicon request with no content instead of 404", async () => {
    const res = await request(h.server.port, "/favicon.ico");
    expect(res.status).toBe(204);
    expect(res.body).toBe("");
  });

  it("refuses a wrong token", async () => {
    expect((await request(h.server.port, "/?t=wrong")).status).toBe(403);
  });

  it("serves no page of a tab", async () => {
    expect((await request(h.server.port, "/s/tab-1")).status).toBe(404);
  });

  it("serves only the listed static files", async () => {
    const js = await request(h.server.port, "/static/webview.js");
    expect(js.status).toBe(200);
    expect(js.headers["content-type"]).toMatch(/javascript/);
    expect((await request(h.server.port, "/static/secret.txt")).status).toBe(404);
    expect((await request(h.server.port, "/static/../secret.txt")).status).toBe(404);
  });

  it("labels its error replies as plain text, so a phone shows them instead of saving a file", async () => {
    const replies = [
      await request(h.server.port, "/?t=wrong"),
      await request(h.server.port, "/static/secret.txt"),
      await request(h.server.port, "/", { host: "127.0.0.1:1" }),
      await request(h.server.port, "/", {}, "POST"),
    ];
    expect(replies.map((r) => r.status)).toEqual([403, 404, 421, 405]);
    for (const r of replies) expect(r.headers["content-type"]).toBe("text/plain; charset=utf-8");
  });

  it("compresses a static file for a browser that accepts br or gzip, and sends it as is otherwise", async () => {
    const source = "console.log('a static file the page loads');\n".repeat(2000);
    fs.writeFileSync(path.join(h.dist, "webview.js"), source);
    const br = await requestRaw(h.server.port, "/static/webview.js", {
      "accept-encoding": "gzip, deflate, br",
    });
    expect(br.headers["content-encoding"]).toBe("br");
    expect(zlib.brotliDecompressSync(br.body).toString("utf8")).toBe(source);
    expect(br.body.length).toBeLessThan(source.length / 10);
    const gz = await requestRaw(h.server.port, "/static/webview.js", { "accept-encoding": "gzip" });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(zlib.gunzipSync(gz.body).toString("utf8")).toBe(source);
    const plain = await requestRaw(h.server.port, "/static/webview.js");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.body.toString("utf8")).toBe(source);
    const refused = await requestRaw(h.server.port, "/static/webview.js", {
      "accept-encoding": "br;q=0, gzip;q=0",
    });
    expect(refused.headers["content-encoding"]).toBeUndefined();
    for (const r of [br, gz, plain]) expect(r.headers.vary).toMatch(/Accept-Encoding/);
  });

  it("lets the browser keep a static file and ask whether it changed (ETag, 304)", async () => {
    const first = await request(h.server.port, "/static/webview.js");
    expect(first.headers["cache-control"]).toBe("no-cache");
    const etag = first.headers.etag;
    expect(etag).toMatch(/^"[A-Za-z0-9_-]+"$/);
    const again = await request(h.server.port, "/static/webview.js", { "if-none-match": etag! });
    expect(again.status).toBe(304);
    expect(again.body).toBe("");
    fs.writeFileSync(path.join(h.dist, "webview.js"), "console.log('a new build')");
    const changed = await request(h.server.port, "/static/webview.js", { "if-none-match": etag! });
    expect(changed.status).toBe(200);
    expect(changed.body).toBe("console.log('a new build')");
    expect(changed.headers.etag).not.toBe(etag);
  });

  it("names each static file in the page by its version and lets the browser keep that version for good", async () => {
    const version = (text: string) => createHash("sha256").update(text).digest("base64url");
    const v1 = version("console.log(1)");
    const page = await request(h.server.port, "/");
    expect(page.body).toContain(`src="/static/webview.js?v=${v1}"`);
    expect(page.body).toContain('href="/static/webview.css"');
    const kept = await request(h.server.port, `/static/webview.js?v=${v1}`);
    expect(kept.status).toBe(200);
    expect(kept.headers["cache-control"]).toBe("max-age=31536000, immutable");
    expect(kept.headers.etag).toBe(`"${v1}"`);
    const unchanged = await request(h.server.port, `/static/webview.js?v=${v1}`, {
      "if-none-match": `"${v1}"`,
    });
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers["cache-control"]).toBe("max-age=31536000, immutable");

    fs.writeFileSync(path.join(h.dist, "webview.js"), "console.log('rebuilt')");
    const v2 = version("console.log('rebuilt')");
    expect((await request(h.server.port, "/")).body).toContain(`src="/static/webview.js?v=${v2}"`);
    const stale = await request(h.server.port, `/static/webview.js?v=${v1}`);
    expect(stale.status).toBe(200);
    expect(stale.body).toBe("console.log('rebuilt')");
    expect(stale.headers["cache-control"]).toBe("no-cache");
    const bare = await request(h.server.port, "/static/webview.js");
    expect(bare.headers["cache-control"]).toBe("no-cache");
  });

  it("keeps the page itself uncached and uncompressed", async () => {
    const page = await requestRaw(h.server.port, "/", { "accept-encoding": "gzip, br" });
    expect(page.status).toBe(200);
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(page.headers["content-encoding"]).toBeUndefined();
    expect(page.headers.etag).toBeUndefined();
  });

  it("answers the page's ping for its key: 204 for the server's key, 403 otherwise", async () => {
    const key = await signIn(h);
    expect((await request(h.server.port, "/ping", { [KEY_HEADER]: key })).status).toBe(204);
    expect((await request(h.server.port, "/ping", { [KEY_HEADER]: "wrong" })).status).toBe(403);
    expect((await request(h.server.port, "/ping")).status).toBe(403);
  });

  it("refuses a WebSocket without the key, or with a wrong one", async () => {
    const origin = `http://127.0.0.1:${h.server.port}`;
    expect((await connect(h.server.port, { origin })).status).toBe(403);
    expect((await connect(h.server.port, { origin }, "/ws", "wrong")).status).toBe(403);
    expect(h.channels).toHaveLength(0);
  });

  it("refuses a WebSocket that brings a cookie instead of the key", async () => {
    await signIn(h);
    const r = await connect(h.server.port, {
      origin: `http://127.0.0.1:${h.server.port}`,
      cookie: `pi_web_${h.server.port}=anything`,
    });
    expect(r.status).toBe(403);
    expect(h.channels).toHaveLength(0);
  });

  it.each([
    ["no Origin", undefined],
    ["the null Origin", "null"],
    ["another port", "http://127.0.0.1:1"],
    ["another scheme", "https://127.0.0.1:PORT"],
    ["another site", "https://evil.example"],
  ])("refuses a WebSocket with %s", async (_label, origin) => {
    const key = await signIn(h);
    const headers: Record<string, string> = {};
    if (origin) headers.origin = origin.replace("PORT", String(h.server.port));
    const r = await connect(h.server.port, headers, "/ws", key);
    expect(r.status).toBe(403);
    expect(h.channels).toHaveLength(0);
  });

  it("attaches a face for a WebSocket with the key and the page's Origin, and passes text frames", async () => {
    const key = await signIn(h);
    const origin = `http://127.0.0.1:${h.server.port}`;
    const r = await connect(h.server.port, { origin }, "/ws", key);
    expect(r.ws).toBeDefined();
    expect(r.ws!.protocol).toBe(`${KEY_PROTOCOL_PREFIX}${key}`);
    await settle(20);
    expect(h.channels).toHaveLength(1);
    expect(h.channels[0]!.tabId).toBe("");
    const { channel } = h.channels[0]!;
    const got = new Promise<string>((resolve) => channel.onMessage(resolve));
    r.ws!.send('{"kind":"init"}');
    expect(await got).toBe('{"kind":"init"}');
    const back = new Promise<string>((resolve) =>
      r.ws!.on("message", (d) => resolve(d.toString())),
    );
    channel.send('{"kind":"notice","text":"hi"}');
    expect(await back).toBe('{"kind":"notice","text":"hi"}');
    r.ws!.close();
  });

  it("closes the pages with the shutdown code when it is closed, and says so before it goes", async () => {
    const key = await signIn(h);
    const origin = `http://127.0.0.1:${h.server.port}`;
    const r = await connect(h.server.port, { origin }, "/ws", key);
    const closed = new Promise<number>((resolve) => r.ws!.on("close", (code) => resolve(code)));

    await h.server.close();

    expect(await closed).toBe(CLOSE_SHUTDOWN);
  });
});

describe("startWebServer in the tabs layout", () => {
  let h: Harness;

  const pre = (): string => `/p/${h.server.port}`;

  beforeEach(async () => {
    h = await start("tabs");
  });

  afterEach(async () => {
    await stop(h);
  });

  it("issues a URL only for a tab with a plain id", () => {
    expect(() => h.server.issueUrl()).toThrow();
    expect(() => h.server.issueUrl({ tabId: "a/b" })).toThrow();
    expect(() => h.server.issueUrl({ tabId: ".." })).toThrow();
    expect(() => h.server.issueUrl({ tabId: "tab-1", ttlMs: 60_000 })).not.toThrow();
  });

  it("sends a token for a tab to that tab's page after the exchange, with the key", async () => {
    const res = await request(
      h.server.port,
      `${pre()}/?t=${tokenOf(h.server.issueUrl({ tabId: "tab-1" }))}`,
    );
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(new RegExp(`^${pre()}/s/tab-1#c=[A-Za-z0-9_-]{43}$`));
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("serves no page at the root", async () => {
    expect((await request(h.server.port, "/")).status).toBe(404);
  });

  it("serves a tab's page with the tab id and the socket path of that tab", async () => {
    const page = await request(h.server.port, `${pre()}/s/tab-1`);
    expect(page.status).toBe(200);
    expect(page.body).toContain('window.__PI_TAB_ID__ = "tab-1"');
    expect(page.body).toContain(`"wsPath":"${pre()}/ws?tab=tab-1"`);
    expect(page.body).toContain("stopped banner");
  });

  it("serves a tab's page with the prefix of its window's name, which holds the port the server listens on", async () => {
    const page = await request(h.server.port, `${pre()}/s/tab-1`);

    expect(page.body).toContain(`"windowNamePrefix":"pi-${h.server.port}-"`);
    expect(page.body).toContain('"tabId":"tab-1"');
  });

  it.each(["a%22b", "..%2Fx", "%3Cscript%3E", ".hidden"])(
    "refuses a page for the tab id %s",
    async (id) => {
      expect((await request(h.server.port, `${pre()}/s/${id}`)).status).toBe(404);
    },
  );

  it("refuses an expired token for a tab", async () => {
    const url = h.server.issueUrl({ tabId: "tab-1", ttlMs: 5 });
    await settle(40);
    expect((await request(h.server.port, `${pre()}/?t=${tokenOf(url)}`)).status).toBe(403);
  });

  it("lets the one key open a socket for any tab, whatever tab the token named", async () => {
    const key = await signIn(h, h.server.issueUrl({ tabId: "tab-1" }));
    const origin = `http://127.0.0.1:${h.server.port}`;

    const r = await connect(h.server.port, { origin }, `${pre()}/ws?tab=tab-2`, key);

    expect(r.ws).toBeDefined();
    await settle(20);
    expect(h.channels.map((c) => c.tabId)).toEqual(["tab-2"]);
    r.ws!.close();
  });

  it.each(["/ws", "/ws?tab=", "/ws?tab=a%22b", "/ws?tab=..%2Fx"])(
    "refuses a socket at %s, which names no usable tab",
    async (wsPath) => {
      const key = await signIn(h, h.server.issueUrl({ tabId: "tab-1" }));
      const origin = `http://127.0.0.1:${h.server.port}`;
      const r = await connect(h.server.port, { origin }, `${pre()}${wsPath}`, key);
      expect(r.status).toBe(404);
      expect(h.channels).toHaveLength(0);
    },
  );

  it("lets the acceptor close a socket for a tab that is not open, and the page sees the code", async () => {
    h.onAttach = (channel) =>
      channel.close(CLOSE_TAB_NOT_OPEN, "This chat is not open in VS Code.");
    const key = await signIn(h, h.server.issueUrl({ tabId: "tab-1" }));
    const origin = `http://127.0.0.1:${h.server.port}`;
    const ws = new WebSocket(
      `ws://127.0.0.1:${h.server.port}${pre()}/ws?tab=gone`,
      [`${KEY_PROTOCOL_PREFIX}${key}`],
      { headers: { origin } },
    );

    const code = await new Promise<number>((resolve) => ws.on("close", (c) => resolve(c)));

    expect(code).toBe(CLOSE_TAB_NOT_OPEN);
  });

  it("closes a socket whose acceptor throws instead of leaving it open", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    h.onAttach = () => {
      throw new Error("acceptor failed");
    };
    const key = await signIn(h, h.server.issueUrl({ tabId: "tab-1" }));
    const origin = `http://127.0.0.1:${h.server.port}`;
    const ws = new WebSocket(
      `ws://127.0.0.1:${h.server.port}${pre()}/ws?tab=tab-1`,
      [`${KEY_PROTOCOL_PREFIX}${key}`],
      { headers: { origin } },
    );

    const code = await new Promise<number>((resolve) => ws.on("close", (c) => resolve(c)));

    expect(code).toBe(1011);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});

function post(
  port: number,
  pathname: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: "POST",
        headers: {
          host: `127.0.0.1:${port}`,
          origin: `http://127.0.0.1:${port}`,
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(payload)),
          ...headers,
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }),
        );
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

describe("startWebServer's Power access", () => {
  let dist: string;
  let servers: WebServer[];
  let accessKey: string | undefined;
  let windows: { port: number; runId: string; workspace?: string }[];
  let opened: number;
  let listed: { all: boolean; page: number }[];
  let openSession: (sessionId: string) => Promise<StartOpenResult>;
  let openTab: () => Promise<string | undefined>;
  let list: StartList;
  let proxyOrigins: string[];

  async function accessServer(extra: Partial<WebServerOptions> = {}): Promise<WebServer> {
    const server = await startWebServer({
      port: 0,
      distDir: dist,
      layout: "tabs",
      page: PAGE,
      acceptor: { attachFace: () => {} },
      proxyOrigins: () => proxyOrigins,
      access: { accessKey: () => accessKey, windows: async () => windows },
      start: {
        list: async (options) => {
          listed.push({ ...options });
          return list;
        },
        openSession: (sessionId) => openSession(sessionId),
        openTab: () => openTab(),
        failedMessage: "start failed",
      },
      ...extra,
    });
    servers.push(server);
    return server;
  }

  async function register(server: WebServer, key = accessKey): Promise<string> {
    const reply = await post(server.port, "/.pi-studio/api/device", { key });
    expect(reply.status).toBe(200);
    return (JSON.parse(reply.body) as { device: string }).device;
  }

  async function api(
    server: WebServer,
    name: string,
    body: unknown,
    device: string | undefined,
    headers: Record<string, string> = {},
  ): Promise<Reply> {
    return post(server.port, `/p/${server.port}/api/${name}`, body, {
      ...(device === undefined ? {} : { "x-pi-device": device }),
      ...headers,
    });
  }

  async function connectionKey(server: WebServer): Promise<string> {
    const issued = new URL(server.issueUrl({ tabId: "tab-1" }));
    const res = await request(server.port, issued.pathname + issued.search);
    return /#c=([A-Za-z0-9_-]{43})$/.exec(res.headers.location ?? "")![1]!;
  }

  async function openSocket(server: WebServer): Promise<WebSocket> {
    const r = await connect(
      server.port,
      { origin: `http://127.0.0.1:${server.port}` },
      `/p/${server.port}/ws?tab=tab-1`,
      await connectionKey(server),
    );
    expect(r.ws).toBeDefined();
    return r.ws!;
  }

  function closeCodeOf(ws: WebSocket): Promise<number> {
    return new Promise((resolve) => ws.on("close", (code) => resolve(code)));
  }

  beforeEach(() => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), "web-server-"));
    fs.writeFileSync(path.join(dist, "webview.js"), "console.log(1)");
    servers = [];
    accessKey = "access-key-1";
    windows = [];
    opened = 0;
    listed = [];
    proxyOrigins = [];
    openTab = async () => `tab-${++opened}`;
    openSession = async (sessionId) => ({ kind: "opened", tabId: `tab-of-${sessionId}` });
    list = {
      open: [{ sessionId: "open-a", title: "First chat", meta: "just now · 4 messages" }],
      recent: [{ sessionId: "old-1", title: "An old chat", meta: "2 days ago · 9 messages" }],
      recentTotal: 1,
      page: 1,
      pageCount: 1,
    };
  });

  afterEach(async () => {
    for (const server of servers) await server.close();
    fs.rmSync(dist, { recursive: true, force: true });
  });

  it("has a run id of its own and no start URL", async () => {
    const a = await accessServer();
    const b = await accessServer();
    expect(a.runId).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(a.runId).not.toBe(b.runId);
    expect("startUrl" in a).toBe(false);
  });

  it("needs access with start, and the tabs layout for either", async () => {
    const base = { port: 0, distDir: dist, page: PAGE, acceptor: { attachFace: () => {} } };
    const start = {
      list: async () => list,
      openSession: async () => ({ kind: "gone" }) as StartOpenResult,
      openTab: async () => "t",
      failedMessage: "",
    };
    await expect(startWebServer({ ...base, layout: "tabs", start })).rejects.toThrow();
    await expect(
      startWebServer({
        ...base,
        layout: "root",
        start,
        access: { accessKey: () => "k", windows: async () => [] },
      }),
    ).rejects.toThrow();
    await expect(
      startWebServer({
        ...base,
        layout: "root",
        access: { accessKey: () => "k", windows: async () => [] },
      }),
    ).rejects.toThrow();
  });

  describe("the device credential", () => {
    it("is given for the access key only", async () => {
      const server = await accessServer();
      const device = await register(server);
      expect(device).toMatch(/^[A-Za-z0-9_-]{22}\.[0-9]+\.[A-Za-z0-9_-]{43}$/);
      expect((await post(server.port, "/.pi-studio/api/device", { key: "other" })).status).toBe(
        403,
      );
      expect((await post(server.port, "/.pi-studio/api/device", {})).status).toBe(403);
      accessKey = undefined;
      expect(
        (await post(server.port, "/.pi-studio/api/device", { key: "access-key-1" })).status,
      ).toBe(403);
    });

    it("is checked by every API route", async () => {
      const server = await accessServer();
      const device = await register(server);
      expect((await post(server.port, "/.pi-studio/api/windows", {})).status).toBe(401);
      expect(
        (await post(server.port, "/.pi-studio/api/windows", {}, { "x-pi-device": "bad" })).status,
      ).toBe(401);
      expect(
        (await post(server.port, "/.pi-studio/api/windows", {}, { "x-pi-device": device })).status,
      ).toBe(200);
      expect((await api(server, "sessions", {}, undefined)).status).toBe(401);
      expect((await api(server, "open", { new: true }, undefined)).status).toBe(401);
    });
  });

  describe("the entry page", () => {
    it("lists the windows in the form of the route the request came by", async () => {
      const server = await accessServer();
      const device = await register(server);
      windows = [
        { port: 8101, runId: "r1", workspace: "alpha" },
        { port: 8102, runId: "r2" },
      ];
      proxyOrigins = ["https://pc.example"];

      const direct = await post(
        server.port,
        "/.pi-studio/api/windows",
        {},
        { "x-pi-device": device },
      );
      const html = (JSON.parse(direct.body) as { html: string }).html;
      expect(html).toContain('href="http://127.0.0.1:8101/p/8101/"');
      expect(html).toContain('href="http://127.0.0.1:8102/p/8102/"');
      expect(html).toContain("alpha");
      const proxied = await post(
        server.port,
        "/.pi-studio/api/windows",
        {},
        { host: "pc.example", origin: "https://pc.example", "x-pi-device": device },
      );
      const proxiedHtml = (JSON.parse(proxied.body) as { html: string }).html;
      expect(proxiedHtml).toContain('href="/p/8101/"');
      expect(proxiedHtml).not.toContain("http://127.0.0.1");
    });

    it("is a page without a secret whose script has the nonce of its policy", async () => {
      const server = await accessServer();
      for (const p of ["/", `/p/${server.port}/`]) {
        const reply = await request(server.port, p);
        expect(reply.status).toBe(200);
        const csp = String(reply.headers["content-security-policy"]);
        const policyNonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
        expect(policyNonce).toBeDefined();
        const scriptNonces = [...reply.body.matchAll(/<script nonce="([^"]+)"/g)].map((m) => m[1]);
        expect(scriptNonces.length).toBeGreaterThan(0);
        expect(scriptNonces.every((n) => n === policyNonce)).toBe(true);
        expect(reply.body).not.toContain(accessKey!);
      }
      const first = /script-src 'nonce-([^']+)'/.exec(
        String((await request(server.port, "/")).headers["content-security-policy"]),
      )![1];
      const second = /script-src 'nonce-([^']+)'/.exec(
        String((await request(server.port, "/")).headers["content-security-policy"]),
      )![1];
      expect(first).not.toBe(second);
    });

    it("carries the tab icon, which its policy lets it show as a data: image only", async () => {
      const server = await accessServer();
      for (const p of ["/", `/p/${server.port}/`]) {
        const reply = await request(server.port, p);
        const imgSrc = String(reply.headers["content-security-policy"])
          .split("; ")
          .filter((part) => part.startsWith("img-src "));

        expect(reply.body).toContain(
          `<link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URL}">`,
        );
        expect(imgSrc).toEqual(["img-src data:"]);
      }
    });

    it("lets the browser keep the pages for Back, while the API answers stay no-store", async () => {
      const server = await accessServer();
      for (const p of ["/", `/p/${server.port}/`]) {
        expect((await request(server.port, p)).headers["cache-control"]).toBe("no-cache");
      }
      const api = await request(
        server.port,
        `/p/${server.port}/api/sessions`,
        { origin: `http://127.0.0.1:${server.port}` },
        "POST",
      );
      expect(api.headers["cache-control"]).toBe("no-store");
    });

    it("is not served without access, and the session list is not served without start", async () => {
      const plain = await startWebServer({
        port: 0,
        distDir: dist,
        layout: "tabs",
        page: PAGE,
        acceptor: { attachFace: () => {} },
      });
      servers.push(plain);
      expect((await request(plain.port, "/")).status).toBe(404);
      expect((await post(plain.port, "/.pi-studio/api/device", { key: "k" })).status).toBe(404);
      const noList = await accessServer({ start: undefined });
      expect((await request(noList.port, `/p/${noList.port}/`)).status).toBe(404);
      const device = await register(noList);
      expect((await api(noList, "sessions", {}, device)).status).toBe(404);
    });
  });

  describe("the session list", () => {
    it("lists VS Code's tabs and the other sessions, and opens nothing", async () => {
      const server = await accessServer();
      const device = await register(server);
      const reply = await api(server, "sessions", {}, device);
      const { html, title } = JSON.parse(reply.body) as { html: string; title: string };

      expect(reply.status).toBe(200);
      expect(title).toBe("Pi chats");
      expect(html).toContain("First chat");
      expect(html).toContain("An old chat");
      expect(html).toContain("2 days ago · 9 messages");
      expect(html).toContain("New chat");
      expect(listed).toEqual([{ all: false, page: 1 }]);
      expect(opened).toBe(0);
    });

    it("asks the host for the page and for every session, and the first page for a bad page", async () => {
      const server = await accessServer();
      const device = await register(server);
      await api(server, "sessions", { page: 3 }, device);
      await api(server, "sessions", { all: true }, device);
      await api(server, "sessions", { page: "x" }, device);
      await api(server, "sessions", { page: 0 }, device);
      expect(listed).toEqual([
        { all: false, page: 3 },
        { all: true, page: 1 },
        { all: false, page: 1 },
        { all: false, page: 1 },
      ]);
    });

    it("answers 503 when the host cannot list", async () => {
      const server = await accessServer({
        start: {
          list: async () => {
            throw new Error("boom");
          },
          openSession: async () => ({ kind: "gone" }),
          openTab: async () => "t",
          failedMessage: "start failed",
        },
      });
      const device = await register(server);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      expect((await api(server, "sessions", {}, device)).status).toBe(503);
      logged.mockRestore();
    });

    it("names this window by its run id in the menu", async () => {
      const server = await accessServer();
      const device = await register(server);
      windows = [
        { port: server.port, runId: server.runId, workspace: "alpha" },
        { port: 9001, runId: "other-run", workspace: "beta" },
      ];
      const reply = await api(server, "sessions", {}, device);
      const { html } = JSON.parse(reply.body) as { html: string };
      expect(html).toContain('href="http://127.0.0.1:9001/p/9001/"');
      expect(html).toContain('aria-current="page"');
      expect(html).toContain('<a href="/">All windows</a>');
    });
  });

  describe("opening a chat", () => {
    async function followOneTimeUrl(server: WebServer, url: string): Promise<Reply> {
      return request(server.port, url);
    }

    it("gives a one-time URL of the tab the host opened for a session", async () => {
      const server = await accessServer();
      const device = await register(server);
      const reply = await api(server, "open", { sessionId: "old-1" }, device);
      const { url } = JSON.parse(reply.body) as { url: string };

      expect(reply.status).toBe(200);
      expect(url).toMatch(new RegExp(`^/p/${server.port}/\\?t=[A-Za-z0-9_-]+$`));
      const first = await followOneTimeUrl(server, url);
      expect(first.status).toBe(302);
      expect(first.headers.location).toMatch(
        new RegExp(`^/p/${server.port}/s/tab-of-old-1#c=[A-Za-z0-9_-]{43}$`),
      );
      expect((await followOneTimeUrl(server, url)).status).toBe(403);
    });

    it("opens a new tab for each New chat", async () => {
      const server = await accessServer();
      const device = await register(server);
      const a = JSON.parse((await api(server, "open", { new: true }, device)).body) as {
        url: string;
      };
      const b = JSON.parse((await api(server, "open", { new: true }, device)).body) as {
        url: string;
      };
      expect(opened).toBe(2);
      expect((await followOneTimeUrl(server, a.url)).headers.location).toContain("/s/tab-1#c=");
      expect((await followOneTimeUrl(server, b.url)).headers.location).toContain("/s/tab-2#c=");
    });

    it("gives a one-time URL of a tab a page showed, without asking the host", async () => {
      const server = await accessServer();
      const device = await register(server);
      const reply = await api(server, "open", { tabId: "tab-a" }, device);
      const { url } = JSON.parse(reply.body) as { url: string };
      expect((await followOneTimeUrl(server, url)).headers.location).toContain("/s/tab-a#c=");
      expect(opened).toBe(0);
    });

    it("tells a session the workspace no longer has, and refuses a bad id", async () => {
      const server = await accessServer();
      const device = await register(server);
      openSession = async () => ({ kind: "gone" });
      const gone = await api(server, "open", { sessionId: "s-gone" }, device);
      expect(gone.status).toBe(200);
      expect((JSON.parse(gone.body) as { gone?: boolean }).gone).toBe(true);
      for (const sessionId of ["../x", "a b", "", 5]) {
        expect((await api(server, "open", { sessionId }, device)).status).toBe(400);
      }
      expect((await api(server, "open", {}, device)).status).toBe(400);
    });

    it("answers 503 when no tab was opened, or the host fails", async () => {
      const server = await accessServer();
      const device = await register(server);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      openTab = async () => undefined;
      const none = await api(server, "open", { new: true }, device);
      expect(none.status).toBe(503);
      expect((JSON.parse(none.body) as { error: string }).error).toBe("start failed");
      openSession = async () => {
        throw new Error("boom");
      };
      expect((await api(server, "open", { sessionId: "old-1" }, device)).status).toBe(503);
      logged.mockRestore();
    });

    it("lets a one-time URL it gave work for a connection of its tab", async () => {
      const server = await accessServer();
      const device = await register(server);
      const { url } = JSON.parse((await api(server, "open", { tabId: "tab-1" }, device)).body) as {
        url: string;
      };
      const key = /#c=([A-Za-z0-9_-]{43})$/.exec(
        (await followOneTimeUrl(server, url)).headers.location ?? "",
      )![1]!;
      const r = await connect(
        server.port,
        { origin: `http://127.0.0.1:${server.port}` },
        `/p/${server.port}/ws?tab=tab-1`,
        key,
      );
      expect(r.ws).toBeDefined();
      r.ws!.close();
    });
  });

  describe("the requests of the API", () => {
    it("refuses an Origin that is not the route's own, and a GET", async () => {
      const server = await accessServer();
      const device = await register(server);
      proxyOrigins = ["https://pc.example"];
      const paths = [
        `/p/${server.port}/api/sessions`,
        `/p/${server.port}/api/open`,
        "/.pi-studio/api/windows",
      ];

      for (const p of paths) {
        for (const origin of [
          "http://evil.example",
          `http://localhost:${server.port}`,
          "https://pc.example",
        ]) {
          expect(
            (await post(server.port, p, { new: true }, { origin, "x-pi-device": device })).status,
          ).toBe(403);
        }
        const noOrigin = await post(server.port, p, {}, { origin: "", "x-pi-device": device });
        expect(noOrigin.status).toBe(403);
        const get = await request(server.port, p, { "x-pi-device": device });
        expect(get.status).toBe(405);
        expect(get.headers.allow).toBe("POST");
      }
      expect(
        (
          await post(
            server.port,
            "/.pi-studio/api/device",
            { key: accessKey },
            { origin: "http://evil.example" },
          )
        ).status,
      ).toBe(403);
      expect((await request(server.port, "/.pi-studio/api/device")).status).toBe(405);
      expect(opened).toBe(0);
    });

    it("takes the proxy origin for a request that came by the proxy", async () => {
      const server = await accessServer();
      const device = await register(server);
      proxyOrigins = ["https://pc.example"];
      const viaProxy = await post(
        server.port,
        "/.pi-studio/api/windows",
        {},
        { host: "pc.example", origin: "https://pc.example", "x-pi-device": device },
      );
      expect(viaProxy.status).toBe(200);
    });

    it("answers 404 for an API name it has not, and 400 for a body that is not an object", async () => {
      const server = await accessServer();
      const device = await register(server);
      expect((await api(server, "nothing", {}, device)).status).toBe(404);
      expect((await post(server.port, "/.pi-studio/api/nothing", {})).status).toBe(404);
      expect((await post(server.port, "/.pi-studio/api/device", [1])).status).toBe(400);
    });
  });

  describe("the URLs of earlier versions", () => {
    it("answers a list URL with a key like the entry page, with no redirect and no key read from the query", async () => {
      const server = await accessServer();
      for (const p of ["/?k=access-key-1", "/?k=other", "/?k="]) {
        const reply = await request(server.port, p);
        expect(reply.status, p).toBe(200);
        expect(reply.headers.location, p).toBeUndefined();
        expect(reply.body, p).not.toContain("access-key-1");
      }
      expect(opened).toBe(0);
    });

    it("answers a start URL with 404", async () => {
      const server = await accessServer();
      for (const p of ["/start?k=x", "/start/session?k=x&id=old-1", "/start/new?k=x"]) {
        const reply = await request(server.port, `/p/${server.port}${p}`);
        expect(reply.status, p).toBe(404);
      }
      expect(opened).toBe(0);
    });
  });

  describe("a reset of the access key", () => {
    it("closes a page, drops an unused one-time URL, and turns away the old device credential", async () => {
      const server = await accessServer();
      const oldDevice = await register(server);
      const unused = new URL(server.issueUrl({ tabId: "tab-1" }));
      const ws = await openSocket(server);
      const closed = closeCodeOf(ws);

      accessKey = "access-key-2";
      server.checkAccess();

      expect(await closed).toBe(4005);
      expect((await request(server.port, unused.pathname + unused.search)).status).toBe(403);
      expect((await api(server, "sessions", {}, oldDevice)).status).toBe(401);
      const fresh = await register(server);
      expect((await api(server, "sessions", {}, fresh)).status).toBe(200);
    });

    it("turns away the old connection key", async () => {
      const server = await accessServer();
      const key = await connectionKey(server);
      accessKey = "access-key-2";
      server.checkAccess();
      const r = await connect(
        server.port,
        { origin: `http://127.0.0.1:${server.port}` },
        `/p/${server.port}/ws?tab=tab-1`,
        key,
      );
      expect(r.ws).toBeUndefined();
      expect(r.status).toBe(403);
    });

    it("is not a reset when a key comes where there was none, or when it does not change", async () => {
      accessKey = undefined;
      const server = await accessServer();
      const url = new URL(server.issueUrl({ tabId: "tab-1" }));
      accessKey = "access-key-1";
      server.checkAccess();
      server.checkAccess();
      expect((await request(server.port, url.pathname + url.search)).status).toBe(302);
    });

    it("is noticed at the next request of a server that was not asked", async () => {
      const server = await accessServer();
      const ws = await openSocket(server);
      const closed = closeCodeOf(ws);
      accessKey = "access-key-2";
      await request(server.port, "/.pi-studio");
      expect(await closed).toBe(4005);
    });

    it("is noticed by every server that shares the key, and stopping one leaves the other", async () => {
      const a = await accessServer({ accessCheckIntervalMs: 50 });
      const b = await accessServer({ accessCheckIntervalMs: 50 });
      const wsB = await openSocket(b);
      const closedB = closeCodeOf(wsB);
      const spy = vi.spyOn(b, "checkAccess");

      accessKey = "shared-key-2";

      expect(await closedB).toBe(4005);
      expect(spy).not.toHaveBeenCalled();
      await a.close();
      expect((await request(b.port, "/.pi-studio")).status).toBe(200);
      const device = await register(b);
      expect((await api(b, "sessions", {}, device)).status).toBe(200);
    });
  });
});

describe("startWebServer's prefix and routes in the tabs layout", () => {
  let dist: string;
  let servers: WebServer[];
  let proxyOrigins: string[];

  async function tabsServer(extra: Partial<WebServerOptions> = {}): Promise<WebServer> {
    const server = await startWebServer({
      port: 0,
      distDir: dist,
      layout: "tabs",
      page: PAGE,
      acceptor: { attachFace: () => {} },
      proxyOrigins: () => proxyOrigins,
      access: { accessKey: () => "access-key-1", windows: async () => [] },
      start: {
        list: async () => ({ open: [], recent: [], recentTotal: 0, page: 1, pageCount: 1 }),
        openSession: async () => ({ kind: "gone" }),
        openTab: async () => "tab-1",
        failedMessage: "start failed",
      },
      ...extra,
    });
    servers.push(server);
    return server;
  }

  async function keyOf(server: WebServer): Promise<string> {
    const issued = new URL(server.issueUrl({ tabId: "tab-1" }));
    const res = await request(server.port, issued.pathname + issued.search);
    return /#c=([A-Za-z0-9_-]{43})$/.exec(res.headers.location ?? "")![1]!;
  }

  function cspOf(reply: Reply): string {
    return String(reply.headers["content-security-policy"] ?? "");
  }

  beforeEach(() => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), "web-server-"));
    fs.writeFileSync(path.join(dist, "webview.js"), "console.log(1)");
    servers = [];
    proxyOrigins = [];
  });

  afterEach(async () => {
    for (const server of servers) await server.close();
    fs.rmSync(dist, { recursive: true, force: true });
  });

  it("serves every path under /p/<its port>/, and the same path without it, or under another port, is 404", async () => {
    const server = await tabsServer();
    const pre = `/p/${server.port}`;
    const key = await keyOf(server);
    const paths: [string, number, Record<string, string>][] = [
      ["/s/tab-1", 200, {}],
      ["/static/webview.js", 200, {}],
      ["/api/sessions", 405, {}],
      ["/ping", 204, { [KEY_HEADER]: key }],
    ];

    for (const [p, status, headers] of paths) {
      expect((await request(server.port, `${pre}${p}`, headers)).status).toBe(status);
      expect((await request(server.port, p, headers)).status).toBe(404);
      expect((await request(server.port, `/p/${server.port + 1}${p}`, headers)).status).toBe(404);
    }
  });

  it("gives out its URLs and sends its redirects under the prefix", async () => {
    const server = await tabsServer();
    const pre = `/p/${server.port}`;

    expect(server.issueUrl({ tabId: "tab-1" })).toMatch(
      new RegExp(`^http://127\\.0\\.0\\.1:${server.port}${pre}/\\?t=`),
    );
    const issued = new URL(server.issueUrl({ tabId: "tab-1" }));
    const res = await request(server.port, issued.pathname + issued.search);
    expect(res.headers.location).toMatch(new RegExp(`^${pre}/s/tab-1#c=`));
  });

  it("opens a socket only under the prefix", async () => {
    const server = await tabsServer();
    const key = await keyOf(server);
    const origin = `http://127.0.0.1:${server.port}`;

    expect((await connect(server.port, { origin }, "/ws?tab=tab-1", key)).status).toBe(404);
    const r = await connect(server.port, { origin }, `/p/${server.port}/ws?tab=tab-1`, key);
    expect(r.ws).toBeDefined();
    r.ws!.close();
  });

  it("answers /.pi-studio with its fixed text, without a key, for an allowed Host only", async () => {
    const server = await tabsServer();

    const ok = await request(server.port, "/.pi-studio");
    expect(ok.status).toBe(200);
    expect(ok.body).toBe("pi-studio-open-in-browser");
    expect(ok.headers["content-type"]).toMatch(/^text\/plain/);
    expect((await request(server.port, "/.pi-studio", { host: "pc.example" })).status).toBe(421);

    proxyOrigins = ["https://pc.example"];
    expect((await request(server.port, "/.pi-studio", { host: "pc.example" })).status).toBe(200);
  });

  it("has no /.pi-studio in the root layout", async () => {
    const root = await startWebServer({
      port: 0,
      distDir: dist,
      layout: "root",
      page: PAGE,
      acceptor: { attachFace: () => {} },
    });
    servers.push(root);

    expect((await request(root.port, "/.pi-studio")).status).toBe(404);
  });

  it("takes the Host of each proxy origin as a browser sends it, and no other form", async () => {
    const server = await tabsServer();
    const page = `/p/${server.port}/s/tab-1`;
    proxyOrigins = ["https://pc.example", "http://10.8.0.4:8443"];

    expect((await request(server.port, page, { host: "pc.example" })).status).toBe(200);
    expect((await request(server.port, page, { host: "pc.example:443" })).status).toBe(421);
    expect((await request(server.port, page, { host: "10.8.0.4:8443" })).status).toBe(200);
    expect((await request(server.port, page, { host: "10.8.0.4" })).status).toBe(421);
    expect((await request(server.port, page, { host: "other.example" })).status).toBe(421);
  });

  it("reads the proxy origins at every request", async () => {
    const server = await tabsServer();
    const page = `/p/${server.port}/s/tab-1`;

    expect((await request(server.port, page, { host: "pc.example" })).status).toBe(421);
    proxyOrigins = ["https://pc.example"];
    expect((await request(server.port, page, { host: "pc.example" })).status).toBe(200);
    proxyOrigins = [];
    expect((await request(server.port, page, { host: "pc.example" })).status).toBe(421);
  });

  it("takes for a socket only the Origin of the route its Host matched", async () => {
    const server = await tabsServer();
    const wsPath = `/p/${server.port}/ws?tab=tab-1`;
    const direct = `http://127.0.0.1:${server.port}`;
    proxyOrigins = ["https://pc.example"];
    const key = await keyOf(server);
    const open = async (headers: Record<string, string>): Promise<number | "open"> => {
      const r = await connect(server.port, headers, wsPath, key);
      r.ws?.close();
      return r.ws ? "open" : (r.status ?? 0);
    };

    expect(await open({ host: "pc.example", origin: direct })).toBe(403);
    expect(await open({ host: "pc.example", origin: "https://pc.example" })).toBe("open");
    expect(await open({ host: `127.0.0.1:${server.port}`, origin: "https://pc.example" })).toBe(
      403,
    );
    expect(await open({ host: `127.0.0.1:${server.port}`, origin: direct })).toBe("open");
    expect(await open({ host: "other.example", origin: "https://pc.example" })).toBe(421);
  });

  it("names in the page's connect-src the origin of the route its Host matched", async () => {
    const server = await tabsServer();
    const page = `/p/${server.port}/s/tab-1`;
    proxyOrigins = ["https://pc.example", "http://10.8.0.4:8443"];

    const direct = cspOf(await request(server.port, page));
    expect(direct).toContain(
      `connect-src 'self' ws://127.0.0.1:${server.port} ws://localhost:${server.port}`,
    );
    const secure = cspOf(await request(server.port, page, { host: "pc.example" }));
    expect(secure).toContain("connect-src 'self' wss://pc.example;");
    expect(secure).not.toContain("ws://127.0.0.1");
    const plain = cspOf(await request(server.port, page, { host: "10.8.0.4:8443" }));
    expect(plain).toContain("connect-src 'self' ws://10.8.0.4:8443;");
  });

  it("keeps only the 20 newest one-time URLs that were not used", async () => {
    const server = await tabsServer();
    const urls = Array.from({ length: 21 }, () => new URL(server.issueUrl({ tabId: "tab-1" })));

    expect((await request(server.port, urls[0]!.pathname + urls[0]!.search)).status).toBe(403);
    expect((await request(server.port, urls[1]!.pathname + urls[1]!.search)).status).toBe(302);
  });

  it("takes the first free port of the ones it was given, and fails when none is free", async () => {
    const taken = http.createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", () => resolve()));
    const takenPort = (taken.address() as { port: number }).port;
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
    const freePort = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    try {
      const server = await tabsServer({ port: [takenPort, freePort] });
      expect(server.port).toBe(freePort);
      await expect(tabsServer({ port: [takenPort] })).rejects.toThrow(/port/i);
    } finally {
      await new Promise<void>((resolve) => taken.close(() => resolve()));
    }
  });
});

describe("startWebServer's care of the connections", () => {
  const MIB = 1024 * 1024;
  const CHECK_EVERY_MS = 30_000;
  let h: Harness;
  let harnesses: Harness[];
  let pages: WebSocket[];
  let graceMs: number;
  let logged: string[];

  interface Page {
    readonly ws: WebSocket;
    readonly key: string;
    readonly token: string;
    readonly closed: Promise<number>;
    readonly closedWith: number | undefined;
  }

  async function begin(layout: ServerLayout, extra: Partial<WebServerOptions>): Promise<Harness> {
    const harness = await start(layout, extra);
    harnesses.push(harness);
    return harness;
  }

  async function openPage(
    harness: Harness,
    options: { tab?: string; autoPong?: boolean } = {},
  ): Promise<Page> {
    const url =
      options.tab === undefined
        ? harness.server.issueUrl()
        : harness.server.issueUrl({ tabId: options.tab });
    const key = await signIn(harness, url);
    const wsPath =
      options.tab === undefined ? "/ws" : `/p/${harness.server.port}/ws?tab=${options.tab}`;
    const ws = new WebSocket(
      `ws://127.0.0.1:${harness.server.port}${wsPath}`,
      [`${KEY_PROTOCOL_PREFIX}${key}`],
      {
        headers: { origin: `http://127.0.0.1:${harness.server.port}` },
        ...(options.autoPong === undefined ? {} : { autoPong: options.autoPong }),
      },
    );
    pages.push(ws);
    let closedWith: number | undefined;
    const closed = new Promise<number>((resolve) => {
      ws.on("close", (code) => {
        closedWith = code;
        resolve(code);
      });
    });
    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", reject);
    });
    await settle(20);
    return {
      ws,
      key,
      token: tokenOf(url),
      closed,
      get closedWith() {
        return closedWith;
      },
    };
  }

  async function tick(times = 1): Promise<void> {
    for (let i = 0; i < times; i++) {
      vi.advanceTimersByTime(CHECK_EVERY_MS);
      await settle(20);
    }
  }

  beforeEach(async () => {
    graceMs = 600_000;
    logged = [];
    pages = [];
    harnesses = [];
    vi.spyOn(console, "info").mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
    h = await begin("tabs", { unresponsiveTimeoutMs: () => graceMs });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const ws of pages) ws.terminate();
    for (const harness of harnesses) await stop(harness);
    vi.restoreAllMocks();
  });

  it("cuts a page that sends nothing only at the first check after the grace period", async () => {
    graceMs = 60_000;
    const page = await openPage(h, { tab: "tab-1", autoPong: false });

    await tick(2);
    expect(page.closedWith, "a page silent for exactly the grace period is not past it").toBe(
      undefined,
    );

    await tick();
    expect(page.closedWith).toBe(1006);
  });

  it("keeps pinging a silent page every 30 seconds while it waits", async () => {
    const page = await openPage(h, { tab: "tab-1", autoPong: false });
    let pings = 0;
    page.ws.on("ping", () => {
      pings += 1;
    });

    await tick(4);

    expect(pings).toBe(4);
    expect(page.closedWith).toBeUndefined();
  });

  it("counts a pong as hearing from the page", async () => {
    graceMs = 60_000;
    const page = await openPage(h, { tab: "tab-1", autoPong: false });

    for (let i = 0; i < 6; i++) {
      page.ws.pong();
      await settle(20);
      await tick();
    }
    expect(page.closedWith, "a pong every 30 seconds keeps a 60 second grace period").toBe(
      undefined,
    );

    await tick(3);
    expect(page.closedWith).toBe(1006);
  });

  it("counts a message from the page as hearing from it", async () => {
    graceMs = 60_000;
    const page = await openPage(h, { tab: "tab-1", autoPong: false });

    for (let i = 0; i < 6; i++) {
      page.ws.send("{}");
      await settle(20);
      await tick();
    }
    expect(page.closedWith, "a message every 30 seconds keeps a 60 second grace period").toBe(
      undefined,
    );

    await tick(3);
    expect(page.closedWith).toBe(1006);
  });

  it("never cuts a silent page when the grace period is 0", async () => {
    graceMs = 0;
    const page = await openPage(h, { tab: "tab-1", autoPong: false });

    vi.advanceTimersByTime(2 * 60 * 60 * 1000);
    await settle(20);

    expect(page.closedWith).toBeUndefined();
  });

  it.each([1_000, 30_000, 59_000])("treats a grace period of %i ms as 60 seconds", async (ms) => {
    graceMs = ms;
    const page = await openPage(h, { tab: "tab-1", autoPong: false });

    await tick(2);
    expect(
      page.closedWith,
      "a check comes every 30 seconds, so a shorter grace period could cut a page that is answering",
    ).toBeUndefined();

    await tick();
    expect(page.closedWith).toBe(1006);
  });

  it("reads the grace period at each check, so a change reaches a page that is already open", async () => {
    graceMs = 60_000;
    const page = await openPage(h, { tab: "tab-1", autoPong: false });
    await tick();

    graceMs = 600_000;
    await tick(8);
    expect(page.closedWith).toBeUndefined();

    graceMs = 60_000;
    await tick();
    expect(page.closedWith).toBe(1006);
  });

  it("keeps a silent page for 600 seconds when the host sets no grace period", async () => {
    const plain = await begin("tabs", {});
    const page = await openPage(plain, { tab: "tab-1", autoPong: false });

    vi.advanceTimersByTime(600_000);
    await settle(20);
    expect(page.closedWith).toBeUndefined();

    await tick();
    expect(page.closedWith).toBe(1006);
  });

  it.each([Number.NaN, -1])(
    "uses 600 seconds for a grace period of %s, which is not a length of time",
    async (ms) => {
      graceMs = ms;
      const page = await openPage(h, { tab: "tab-1", autoPong: false });

      vi.advanceTimersByTime(600_000);
      await settle(20);
      expect(page.closedWith).toBeUndefined();

      await tick();
      expect(page.closedWith).toBe(1006);
    },
  );

  it("cuts a page once more than 256 MiB of what was sent to it is still waiting to go out", async () => {
    const page = await openPage(h, { tab: "tab-1" });
    vi.spyOn(WebSocket.prototype, "bufferedAmount", "get").mockReturnValue(256 * MIB + 1);

    h.channels[0]!.channel.send('{"kind":"notice"}');

    expect(await page.closed).toBe(1006);
  });

  it("keeps a page whose waiting output is exactly 256 MiB, and still sends to it", async () => {
    const page = await openPage(h, { tab: "tab-1" });
    vi.spyOn(WebSocket.prototype, "bufferedAmount", "get").mockReturnValue(256 * MIB);
    const got = new Promise<string>((resolve) =>
      page.ws.on("message", (data) => resolve(data.toString())),
    );

    h.channels[0]!.channel.send("hello");

    expect(await got).toBe("hello");
    await settle(20);
    expect(page.closedWith).toBeUndefined();
  });

  it("logs a page cut for not answering, with how long it was connected and silent", async () => {
    graceMs = 60_000;
    const page = await openPage(h, { tab: "tab-1", autoPong: false });

    await tick(3);
    await page.closed;
    await settle(20);

    expect(logged).toEqual([
      "[pi-studio browser] page closed: tab=tab-1 connected=90s silent=90s reason=unresponsive",
    ]);
  });

  it("logs a page cut for output piling up", async () => {
    const page = await openPage(h, { tab: "tab-1", autoPong: false });
    await tick();
    vi.spyOn(WebSocket.prototype, "bufferedAmount", "get").mockReturnValue(256 * MIB + 1);

    h.channels[0]!.channel.send("x");
    await page.closed;
    await settle(20);

    expect(logged).toEqual([
      "[pi-studio browser] page closed: tab=tab-1 connected=30s silent=30s reason=backlog",
    ]);
  });

  it.each([1000, 1001])("logs a page that closes itself with its close code %i", async (code) => {
    const page = await openPage(h, { tab: "tab-1", autoPong: false });
    await tick(2);
    page.ws.send("{}");
    await settle(20);
    await tick();

    page.ws.close(code);
    await page.closed;
    await settle(20);

    expect(logged).toEqual([
      `[pi-studio browser] page closed: tab=tab-1 connected=90s silent=30s reason=page-closed code=${code}`,
    ]);
  });

  it("logs a page closed because the server stopped, with the code it was closed with", async () => {
    await openPage(h, { tab: "tab-1" });

    await h.server.close();
    await settle(20);

    expect(logged).toEqual([
      `[pi-studio browser] page closed: tab=tab-1 connected=0s silent=0s reason=server-closed code=${CLOSE_SHUTDOWN}`,
    ]);
  });

  it("logs a page the host closes through its channel, with the code it gave", async () => {
    const page = await openPage(h, { tab: "tab-1" });

    h.channels[0]!.channel.close(CLOSE_TAB_NOT_OPEN, "This chat is not open in VS Code.");
    await page.closed;
    await settle(20);

    expect(logged).toEqual([
      `[pi-studio browser] page closed: tab=tab-1 connected=0s silent=0s reason=server-closed code=${CLOSE_TAB_NOT_OPEN}`,
    ]);
  });

  it("logs a connection that ended without a close frame as the network", async () => {
    const page = await openPage(h, { tab: "tab-1" });

    page.ws.terminate();
    await page.closed;
    await settle(20);

    expect(logged).toEqual([
      "[pi-studio browser] page closed: tab=tab-1 connected=0s silent=0s reason=network",
    ]);
  });

  it("leaves the connection key, the token and the page's own close reason out of the line", async () => {
    const page = await openPage(h, { tab: "tab-1" });

    page.ws.close(1000, "reason-chosen-by-the-page");
    await page.closed;
    await settle(20);

    expect(logged).toHaveLength(1);
    const line = logged[0]!;
    expect(line).not.toContain(page.key);
    expect(line).not.toContain(page.token);
    expect(line).not.toContain("reason-chosen-by-the-page");
    expect(line).not.toContain("/ws");
  });

  it("writes a dash for the tab in the layout that has none", async () => {
    const root = await begin("root", {});
    const page = await openPage(root);

    page.ws.close(1000);
    await page.closed;
    await settle(20);

    expect(logged).toEqual([
      "[pi-studio browser] page closed: tab=- connected=0s silent=0s reason=page-closed code=1000",
    ]);
  });

  describe("a page that breaks the WebSocket protocol", () => {
    const LINE = "[pi-studio browser] page closed: tab=tab-1 connected=0s silent=0s";
    const cases = [
      {
        title: "a frame over the 32 MiB limit",
        code: "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH",
        message: "Max payload size exceeded",
        closeCode: 1009,
        send: (ws: WebSocket): void => {
          ws.send("secret-text-".repeat(Math.ceil((32 * MIB + 1) / 12)));
        },
      },
      {
        title: "a text frame that is not UTF-8",
        code: "WS_ERR_INVALID_UTF8",
        message: "invalid UTF-8 sequence",
        closeCode: 1007,
        send: (ws: WebSocket): void => {
          const raw = ws as unknown as { send(data: Buffer, options: { binary: boolean }): void };
          raw.send(Buffer.concat([Buffer.from("secret-text-"), Buffer.from([0xc3, 0x28])]), {
            binary: false,
          });
        },
      },
    ];
    let uncaught: unknown[];
    let warned: string[];
    const onUncaught = (error: unknown): void => {
      uncaught.push(error);
    };

    async function closeLogged(): Promise<void> {
      for (let waited = 0; logged.length === 0 && waited < 2_000; waited += 10) await settle(10);
      await settle(20);
    }

    beforeEach(() => {
      uncaught = [];
      warned = [];
      process.on("uncaughtException", onUncaught);
      vi.spyOn(console, "warn").mockImplementation((line: unknown) => {
        warned.push(String(line));
      });
    });

    afterEach(() => {
      process.off("uncaughtException", onUncaught);
    });

    it.each(cases)(
      "closes the connection on $title without an uncaught error",
      async ({ send, closeCode }) => {
        const page = await openPage(h, { tab: "tab-1" });

        send(page.ws);

        expect(await page.closed).toBe(closeCode);
        await closeLogged();
        expect(uncaught).toEqual([]);
      },
    );

    it.each(cases)(
      "logs $title as a protocol error with the library's code",
      async ({ send, code }) => {
        const page = await openPage(h, { tab: "tab-1" });

        send(page.ws);
        await page.closed;
        await closeLogged();

        expect(logged).toEqual([`${LINE} reason=protocol-error code=${code}`]);
        expect(warned).toEqual([`[pi-studio browser] page protocol error: tab=tab-1 code=${code}`]);
      },
    );

    it.each(cases)(
      "keeps the key, the token, the page's data and the error text out of the lines for $title",
      async ({ send, message }) => {
        const page = await openPage(h, { tab: "tab-1" });

        send(page.ws);
        await page.closed;
        await closeLogged();

        const lines = [...logged, ...warned];
        expect(lines).toHaveLength(2);
        for (const line of lines) {
          expect(line).not.toContain(page.key);
          expect(line).not.toContain(page.token);
          expect(line).not.toContain("secret-text-");
          expect(line).not.toContain(message);
          expect(line).not.toContain("/ws");
        }
      },
    );
  });

  describe("a probe from the page", () => {
    const PROBE = '{"kind":"pi_browser_probe"}';
    const REPLY = '{"kind":"pi_browser_probe_reply"}';

    function framesTo(ws: WebSocket): string[] {
      const frames: string[] = [];
      ws.on("message", (data) => {
        frames.push(data.toString());
      });
      return frames;
    }

    function listenersOf(harness: Harness, count = 1): string[] {
      const received: string[] = [];
      harness.onAttach = (channel) => {
        for (let i = 0; i < count; i++) channel.onMessage((text) => received.push(text));
      };
      return received;
    }

    it("is answered with a probe reply", async () => {
      const page = await openPage(h, { tab: "tab-1" });
      const frames = framesTo(page.ws);

      page.ws.send(PROBE);
      await settle(50);

      expect(frames).toEqual([REPLY]);
    });

    it("is answered in the layout that has no tabs as well", async () => {
      const root = await begin("root", {});
      const page = await openPage(root);
      const frames = framesTo(page.ws);

      page.ws.send(PROBE);
      await settle(50);

      expect(frames).toEqual([REPLY]);
    });

    it("is answered once however many listeners the host has on the connection", async () => {
      listenersOf(h, 3);
      const page = await openPage(h, { tab: "tab-1" });
      const frames = framesTo(page.ws);

      page.ws.send(PROBE);
      page.ws.send(PROBE);
      await settle(50);

      expect(frames).toEqual([REPLY, REPLY]);
    });

    it("is kept from the host's listeners, which still get the frames around it", async () => {
      const received = listenersOf(h, 2);
      const page = await openPage(h, { tab: "tab-1" });

      page.ws.send('{"kind":"before"}');
      page.ws.send(PROBE);
      page.ws.send('{"kind":"after"}');
      await settle(50);

      expect(received).toEqual([
        '{"kind":"before"}',
        '{"kind":"before"}',
        '{"kind":"after"}',
        '{"kind":"after"}',
      ]);
    });

    it("is told from the frames that only look like one", async () => {
      const received = listenersOf(h);
      const page = await openPage(h, { tab: "tab-1" });
      const frames = framesTo(page.ws);
      const others = [
        '{"kind":"init"}',
        "not json",
        REPLY,
        '{"kind":"pi_browser_probe_"}',
        '"pi_browser_probe"',
        JSON.stringify({ kind: "pi_browser_probe", pad: "x".repeat(1024) }),
        "null",
        "[]",
      ];

      for (const other of others) page.ws.send(other);
      await settle(50);

      expect(received).toEqual(others);
      expect(frames).toEqual([]);
    });

    it("counts as hearing from the page", async () => {
      graceMs = 60_000;
      const page = await openPage(h, { tab: "tab-1", autoPong: false });

      for (let i = 0; i < 6; i++) {
        page.ws.send(PROBE);
        await settle(20);
        await tick();
      }
      expect(page.closedWith, "a probe every 30 seconds keeps a 60 second grace period").toBe(
        undefined,
      );

      await tick(3);
      expect(page.closedWith).toBe(1006);
    });
  });
});

describe("the img-src of the page's Content-Security-Policy", () => {
  let h: Harness | undefined;

  afterEach(async () => {
    if (h) await stop(h);
    h = undefined;
  });

  async function imgSrcOf(layout: ServerLayout, harness: Harness): Promise<string> {
    const route = layout === "root" ? "/" : `/p/${harness.server.port}/s/tab-1`;
    const page = await request(harness.server.port, route);
    expect(page.status, "the page must be served").toBe(200);
    const policy = String(page.headers["content-security-policy"] ?? "");
    const directive = policy
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("img-src "));
    expect(directive, "the policy must carry an img-src directive").toBeDefined();
    return directive!;
  }

  it.each<ServerLayout>(["root", "tabs"])(
    "lists https: sources in the %s layout when nothing is injected",
    async (layout) => {
      h = await start(layout);

      expect(await imgSrcOf(layout, h)).toBe("img-src 'self' data: https:");
    },
  );

  it.each<ServerLayout>(["root", "tabs"])(
    "lists https: sources in the %s layout when the injected function says true",
    async (layout) => {
      h = await start(layout, { allowRemoteImages: () => true });

      expect(await imgSrcOf(layout, h)).toBe("img-src 'self' data: https:");
    },
  );

  it.each<ServerLayout>(["root", "tabs"])(
    "leaves https: out in the %s layout when the injected function says false",
    async (layout) => {
      h = await start(layout, { allowRemoteImages: () => false });

      expect(await imgSrcOf(layout, h)).toBe("img-src 'self' data:");
    },
  );

  it("asks the function at every page response, so a change reaches the next page that loads", async () => {
    let allow = true;
    h = await start("root", { allowRemoteImages: () => allow });

    expect(await imgSrcOf("root", h)).toBe("img-src 'self' data: https:");
    allow = false;
    expect(await imgSrcOf("root", h)).toBe("img-src 'self' data:");
    allow = true;
    expect(await imgSrcOf("root", h)).toBe("img-src 'self' data: https:");
  });

  it("keeps https: for any value but false, as the function is typed to return a boolean", async () => {
    h = await start("root", { allowRemoteImages: (() => undefined) as unknown as () => boolean });

    expect(await imgSrcOf("root", h)).toBe("img-src 'self' data: https:");
  });

  it("changes nothing else in the policy", async () => {
    let allow = true;
    h = await start("root", { allowRemoteImages: () => allow });
    const policyOf = async () =>
      String((await request(h!.server.port, "/")).headers["content-security-policy"] ?? "")
        .replace(/nonce-[A-Za-z0-9+/=_-]+/, "nonce-N")
        .replace(/img-src [^;]*;?/, "")
        .trim();

    const withRemote = await policyOf();
    allow = false;
    const without = await policyOf();

    expect(without).toBe(withRemote);
    expect(without, "the policy must still carry the rest of its directives").toContain(
      "frame-ancestors 'none'",
    );
  });
});
