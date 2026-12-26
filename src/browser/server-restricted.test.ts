import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { WebSocket } from "ws";
import { frontSecretReader, renewFrontSecret, ensureFrontSecret } from "../web-host-directory.ts";
import { CLOSE_REAUTH, CLOSE_RESTART } from "./close-codes.ts";
import { KEY_PROTOCOL_PREFIX, type PageTexts } from "./page.ts";
import { RESTRICTED_IDENTITY_TEXT, type Member } from "./restricted.ts";
import {
  IDENTITY_PATH,
  IDENTITY_TEXT,
  startWebServer,
  type FaceChannel,
  type RestrictedDownload,
  type RestrictedDownloadOpened,
  type RestrictedRoute,
  type RestrictedSessionList,
  type RestrictedWorkspace,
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

const ORIGIN = "https://pc.example:8444";
const FRONT_HOST = "pc.example:8444";
const WS_ID = "0123456789abcdefabcd";
const OTHER_ID = "abcdefabcd0123456789";
const THIRD_ID = "fedcba9876543210fedc";

function request(
  port: number,
  pathname: string,
  headers: Record<string, string | string[]> = {},
  method = "GET",
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method,
        headers: { host: FRONT_HOST, ...headers },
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

function connect(
  port: number,
  wsPath: string,
  headers: Record<string, string>,
  protocols: string[] = [],
): Promise<{ ws?: WebSocket; status?: number }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`, protocols, {
      headers: { host: FRONT_HOST, ...headers },
    });
    ws.on("open", () => resolve({ ws }));
    ws.on("unexpected-response", (_req, res) => resolve({ status: res.statusCode }));
    ws.on("error", () => resolve({}));
  });
}

function closed(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.on("close", (code) => resolve(code)));
}

const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

interface Harness {
  dist: string;
  agentDir: string;
  server: WebServer;
  base: string;
  faces: { channel: FaceChannel; tabId: string; member: Member | undefined }[];
  workspaces: RestrictedWorkspace[];
  reauthMs: number;
  sessions: RestrictedSessionList;
}

async function start(
  extra: Partial<WebServerOptions> = {},
  route: Partial<RestrictedRoute> = {},
): Promise<Harness> {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "web-restricted-"));
  fs.writeFileSync(path.join(dist, "webview.js"), "console.log(1)");
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-restricted-agent-"));
  ensureFrontSecret(agentDir);
  const h = {
    dist,
    agentDir,
    faces: [],
    workspaces: [],
    reauthMs: 60_000,
    sessions: { shared: [] },
  } as unknown as Harness;
  const reader = frontSecretReader(agentDir);
  h.server = await startWebServer({
    port: 0,
    distDir: dist,
    layout: "tabs",
    page: PAGE,
    proxyOrigins: () => [ORIGIN],
    acceptor: {
      attachFace: (channel, tabId, member) => {
        h.faces.push({ channel, tabId, member });
      },
    },
    restricted: {
      workspaceId: WS_ID,
      frontSecret: reader,
      reauthMs: () => h.reauthMs,
      workspaces: async () => h.workspaces,
      sessions: async () => h.sessions,
      ...route,
    },
    ...extra,
  });
  h.base = `/p/${h.server.port}/w/${WS_ID}`;
  h.workspaces = [
    { port: h.server.port, workspaceId: WS_ID, workspace: "alpha" },
    { port: h.server.port + 1, workspaceId: OTHER_ID, workspace: "bravo" },
    { port: h.server.port + 2, workspaceId: THIRD_ID, workspace: "charlie" },
  ];
  return h;
}

async function stop(h: Harness): Promise<void> {
  await h.server.close();
  fs.rmSync(h.dist, { recursive: true, force: true });
  fs.rmSync(h.agentDir, { recursive: true, force: true });
}

function secretOf(h: Harness): string {
  return fs.readFileSync(path.join(h.agentDir, "web-host", "front-secret"), "utf8");
}

function front(h: Harness, over: Record<string, string | undefined> = {}): Record<string, string> {
  const headers: Record<string, string | undefined> = {
    "x-pi-front": "x-pi-front" in over ? over["x-pi-front"] : secretOf(h),
    "x-pi-user": "alice@example.com",
    "x-pi-workspaces": WS_ID,
    ...over,
  };
  return Object.fromEntries(
    Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

describe("startWebServer's Restricted access", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await start();
  });

  afterEach(async () => {
    await stop(h);
  });

  it("serves a member that comes through the front with every header: page, static file, ping", async () => {
    const page = await request(h.server.port, `${h.base}/s/tab-1`, front(h));
    expect(page.status).toBe(200);
    expect(page.headers["content-security-policy"]).toContain(
      "connect-src 'self' wss://pc.example:8444",
    );
    expect(page.body).toContain(`${h.base}/ws?tab=tab-1`);
    expect((await request(h.server.port, `${h.base}/static/webview.js`, front(h))).status).toBe(
      200,
    );
    expect((await request(h.server.port, `${h.base}/ping`, front(h))).status).toBe(204);
  });

  it("binds the member the front named to the connection, and asks for no key", async () => {
    const { ws } = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
      ...front(h, { "x-pi-workspaces": `${OTHER_ID} ${WS_ID}` }),
      origin: ORIGIN,
    });
    expect(ws).toBeDefined();
    expect(ws!.protocol).toBe("");
    await settle();
    expect(h.faces).toHaveLength(1);
    expect(h.faces[0]!.tabId).toBe("tab-1");
    expect(h.faces[0]!.member).toEqual({
      user: "alice@example.com",
      workspaces: [OTHER_ID, WS_ID],
      origin: ORIGIN,
    });
    ws!.close();
  });

  it("answers only the health check on the direct route, with its own text", async () => {
    for (const host of [`127.0.0.1:${h.server.port}`, `localhost:${h.server.port}`]) {
      const health = await request(h.server.port, IDENTITY_PATH, { host });
      expect(health.status).toBe(200);
      expect(health.body).toBe(RESTRICTED_IDENTITY_TEXT);
      expect(health.body).not.toBe(IDENTITY_TEXT);
      for (const pathname of [
        "/",
        `${h.base}/s/tab-1`,
        `${h.base}/ping`,
        `${h.base}/static/webview.js`,
      ]) {
        const res = await request(h.server.port, pathname, { ...front(h), host });
        expect(res.status, `${host} ${pathname}`).toBe(403);
      }
      const upgrade = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
        ...front(h),
        host,
        origin: `http://${host}`,
      });
      expect(upgrade.status).toBe(403);
    }
    expect(h.faces).toHaveLength(0);
  });

  it("answers the health check through the front only with the front's headers", async () => {
    expect((await request(h.server.port, IDENTITY_PATH, front(h))).body).toBe(
      RESTRICTED_IDENTITY_TEXT,
    );
    expect((await request(h.server.port, IDENTITY_PATH)).status).toBe(403);
  });

  it("refuses a Host that is neither the direct route nor a members' entry", async () => {
    const res = await request(h.server.port, `${h.base}/s/tab-1`, {
      ...front(h),
      host: "evil.example",
    });
    expect(res.status).toBe(421);
    const upgrade = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
      ...front(h),
      host: "evil.example",
      origin: ORIGIN,
    });
    expect(upgrade.status).toBe(421);
  });

  const REFUSED: readonly [string, Record<string, string | undefined>][] = [
    ["no front proof", { "x-pi-front": undefined }],
    ["a wrong front proof", { "x-pi-front": "A".repeat(43) }],
    ["an empty front proof", { "x-pi-front": "" }],
    ["no member id", { "x-pi-user": undefined }],
    ["an empty member id", { "x-pi-user": "" }],
    ["a member id with a space", { "x-pi-user": "alice smith" }],
    ["a member id with a comma", { "x-pi-user": "alice,bob" }],
    ["a member id with a percent sign", { "x-pi-user": "%61lice" }],
    ["a member id outside ASCII", { "x-pi-user": "al\u00efce" }],
    ["a member id of 129 characters", { "x-pi-user": "a".repeat(129) }],
    ["no workspace list", { "x-pi-workspaces": undefined }],
    ["an empty workspace list", { "x-pi-workspaces": "" }],
    ["a workspace id in capitals", { "x-pi-workspaces": WS_ID.toUpperCase() }],
    ["a workspace list with commas", { "x-pi-workspaces": `${WS_ID},${OTHER_ID}` }],
    ["a star among ids", { "x-pi-workspaces": `* ${WS_ID}` }],
  ];

  it.each(REFUSED)(
    "refuses a page, a ping, the list and an upgrade with %s",
    async (_name, over) => {
      for (const pathname of [
        `${h.base}/s/tab-1`,
        `${h.base}/ping`,
        "/",
        `${h.base}/static/webview.js`,
      ]) {
        const res = await request(h.server.port, pathname, front(h, over));
        expect(res.status, pathname).toBe(403);
      }
      const upgrade = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
        ...front(h, over),
        origin: ORIGIN,
      });
      expect(upgrade.status).toBe(403);
      expect(h.faces).toHaveLength(0);
    },
  );

  it("accepts a member id of 128 characters of every allowed kind", async () => {
    const user = `Az09._@+-${"b".repeat(119)}`;
    expect(user).toHaveLength(128);
    expect(
      (await request(h.server.port, `${h.base}/ping`, front(h, { "x-pi-user": user }))).status,
    ).toBe(204);
  });

  it("refuses a front header sent twice", async () => {
    const twice = { ...front(h), "x-pi-front": [secretOf(h), secretOf(h)] };
    expect((await request(h.server.port, `${h.base}/ping`, twice)).status).toBe(403);
    const userTwice = { ...front(h), "x-pi-user": ["alice", "alice"] };
    expect((await request(h.server.port, `${h.base}/ping`, userTwice)).status).toBe(403);
  });

  it("refuses an upgrade without the members' entry origin", async () => {
    for (const origin of [undefined, "https://evil.example", "http://pc.example:8444"]) {
      const upgrade = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
        ...front(h),
        ...(origin ? { origin } : {}),
      });
      expect(upgrade.status, String(origin)).toBe(403);
    }
    expect(h.faces).toHaveLength(0);
  });

  it("refuses a member whose list does not have this workspace, but for the list at /", async () => {
    const other = front(h, { "x-pi-workspaces": OTHER_ID });
    expect((await request(h.server.port, `${h.base}/s/tab-1`, other)).status).toBe(403);
    expect((await request(h.server.port, `${h.base}/ping`, other)).status).toBe(403);
    expect((await request(h.server.port, `${h.base}/static/webview.js`, other)).status).toBe(403);
    const upgrade = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
      ...other,
      origin: ORIGIN,
    });
    expect(upgrade.status).toBe(403);
    const list = await request(h.server.port, "/", other);
    expect(list.status).toBe(200);
    expect(list.body).toContain("bravo");
    expect(list.body).not.toContain("alpha");
  });

  it("lets a star use this workspace", async () => {
    const all = front(h, { "x-pi-workspaces": "*" });
    expect((await request(h.server.port, `${h.base}/ping`, all)).status).toBe(204);
  });

  it("lists at / only the workspaces the member may use, names included", async () => {
    const list = await request(
      h.server.port,
      "/",
      front(h, { "x-pi-workspaces": `${WS_ID}  ${THIRD_ID}` }),
    );
    expect(list.status).toBe(200);
    expect(list.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(list.body).toContain(`href="/p/${h.server.port}/w/${WS_ID}/"`);
    expect(list.body).toContain(`href="/p/${h.server.port + 2}/w/${THIRD_ID}/"`);
    expect(list.body).toContain("alpha");
    expect(list.body).toContain("charlie");
    expect(list.body).not.toContain("bravo");
    expect(list.body).not.toContain(OTHER_ID);

    const star = await request(h.server.port, "/", front(h, { "x-pi-workspaces": "*" }));
    for (const name of ["alpha", "bravo", "charlie"]) expect(star.body).toContain(name);
  });

  it("leaves out of the list a row whose workspace id is not of its form", async () => {
    h.workspaces.push({ port: 9000, workspaceId: "../../x", workspace: "broken" });
    const star = await request(h.server.port, "/", front(h, { "x-pi-workspaces": "*" }));
    expect(star.body).not.toContain("broken");
  });

  it("sends /?w=<id> on to the current port of a workspace the member may use", async () => {
    const reply = await request(
      h.server.port,
      `/?w=${THIRD_ID}`,
      front(h, { "x-pi-workspaces": `${WS_ID} ${THIRD_ID}` }),
    );
    expect(reply.status).toBe(302);
    expect(reply.headers.location).toBe(`/p/${h.server.port + 2}/w/${THIRD_ID}/`);
    expect(reply.headers["cache-control"]).toBe("no-store");
  });

  it("answers /?w=<id> with the list, naming nothing of it, when the member may not use it", async () => {
    const reply = await request(
      h.server.port,
      `/?w=${OTHER_ID}`,
      front(h, { "x-pi-workspaces": `${WS_ID} ${THIRD_ID}` }),
    );
    expect(reply.status).toBe(200);
    expect(reply.headers.location).toBeUndefined();
    expect(reply.body).not.toContain("bravo");
    expect(reply.body).not.toContain(OTHER_ID);
    expect(reply.body).toContain("alpha");
  });

  it("answers /?w=<id> with the list when no server of that workspace runs", async () => {
    const unknown = "99999999999999999999";
    const reply = await request(
      h.server.port,
      `/?w=${unknown}`,
      front(h, { "x-pi-workspaces": "*" }),
    );
    expect(reply.status).toBe(200);
    expect(reply.body).not.toContain(unknown);
    for (const name of ["alpha", "bravo", "charlie"]) expect(reply.body).toContain(name);
  });

  it("refuses /?w=<id> without the front's headers", async () => {
    const reply = await request(
      h.server.port,
      `/?w=${WS_ID}`,
      front(h, { "x-pi-front": undefined }),
    );
    expect(reply.status).toBe(403);
    expect(reply.headers.location).toBeUndefined();
  });

  it("tells a path outside its port and workspace to go to the list", async () => {
    for (const pathname of [
      "/s/tab-1",
      `/p/${h.server.port + 1}/w/${WS_ID}/s/tab-1`,
      `/p/${h.server.port}/w/${OTHER_ID}/s/tab-1`,
      `/p/${h.server.port}/s/tab-1`,
      `/p/${h.server.port}/w/${WS_ID}`,
      "/.pi-studio/api/windows",
    ]) {
      const res = await request(h.server.port, pathname, front(h, { "x-pi-workspaces": "*" }));
      expect(res.status, pathname).toBe(404);
      expect(res.body, pathname).toContain('<a href="/">');
    }
    const upgrade = await connect(h.server.port, `/p/${h.server.port}/w/${OTHER_ID}/ws?tab=tab-1`, {
      ...front(h, { "x-pi-workspaces": "*" }),
      origin: ORIGIN,
    });
    expect(upgrade.status).toBe(404);
  });

  it("uses no one-time URL, connection key or Power access path", async () => {
    expect(() => h.server.issueUrl({ tabId: "tab-1" })).toThrow();
    const withToken = await request(h.server.port, `${h.base}/?t=anything`, front(h));
    expect(withToken.status).toBe(200);
    expect(withToken.headers["set-cookie"]).toBeUndefined();
    expect(withToken.body).toContain("Pi chats");
    expect((await request(h.server.port, `${h.base}/api/sessions`, front(h), "POST")).status).toBe(
      405,
    );
    expect((await request(h.server.port, "/.pi-studio/api/device", front(h), "POST")).status).toBe(
      405,
    );
    expect((await request(h.server.port, `${h.base}/s/tab-1`, {}, "POST")).status).toBe(403);
  });

  it("takes the X-Pi-* values it gets as the front's: taking out a client's own is the front's part", async () => {
    const { ws } = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
      ...front(h, { "x-pi-user": "mallory", "x-pi-workspaces": "*" }),
      origin: ORIGIN,
    });
    expect(ws).toBeDefined();
    await settle();
    expect(h.faces[0]!.member).toEqual({ user: "mallory", workspaces: "*", origin: ORIGIN });
    ws!.close();
  });

  it("closes a member's page with the sign-in-again code after its time", async () => {
    h.reauthMs = 150;
    const { ws } = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
      ...front(h),
      origin: ORIGIN,
    });
    expect(ws).toBeDefined();
    const opened = Date.now();
    const code = await closed(ws!);
    expect(code).toBe(CLOSE_REAUTH);
    expect(Date.now() - opened).toBeGreaterThanOrEqual(100);
  });

  it("keeps a member's page open before its time", async () => {
    h.reauthMs = 5_000;
    const { ws } = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
      ...front(h),
      origin: ORIGIN,
    });
    let code: number | undefined;
    ws!.on("close", (c) => (code = c));
    await settle(300);
    expect(code).toBeUndefined();
    ws!.close();
  });

  it("closes the pages with the code it stops with, and takes no request after", async () => {
    const { ws } = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
      ...front(h),
      origin: ORIGIN,
    });
    const code = closed(ws!);
    const port = h.server.port;
    await h.server.close(CLOSE_RESTART);
    expect(await code).toBe(CLOSE_RESTART);
    await expect(request(port, `${h.base}/ping`, front(h))).rejects.toThrow();
  });
});

describe("startWebServer's front proof", () => {
  let h: Harness;
  let logged: string[];

  beforeEach(async () => {
    logged = [];
    for (const name of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, name).mockImplementation((...args: unknown[]) => {
        logged.push(
          args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(" "),
        );
      });
    }
    h = await start({ accessCheckIntervalMs: 50 });
  });

  afterEach(async () => {
    await stop(h);
    vi.restoreAllMocks();
  });

  const secretFile = (): string => path.join(h.agentDir, "web-host", "front-secret");

  it("refuses everything while the file is missing, empty, or not readable", async () => {
    const proof = secretOf(h);
    expect((await request(h.server.port, `${h.base}/ping`, front(h))).status).toBe(204);
    for (const make of [
      () => {},
      () => fs.writeFileSync(secretFile(), ""),
      () => fs.mkdirSync(secretFile()),
    ]) {
      fs.rmSync(secretFile(), { recursive: true, force: true });
      make();
      const headers = front(h, { "x-pi-front": proof });
      for (const pathname of [`${h.base}/ping`, "/", `${h.base}/s/tab-1`, IDENTITY_PATH]) {
        expect((await request(h.server.port, pathname, headers)).status, pathname).toBe(403);
      }
      const upgrade = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
        ...headers,
        origin: ORIGIN,
      });
      expect(upgrade.status).toBe(403);
    }
    expect(h.faces).toHaveLength(0);
  });

  it("refuses everything when the host cannot give the proof", async () => {
    const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-restricted-throw-"));
    const server = await startWebServer({
      port: 0,
      distDir: h.dist,
      layout: "tabs",
      page: PAGE,
      proxyOrigins: () => [ORIGIN],
      acceptor: { attachFace: () => {} },
      restricted: {
        workspaceId: WS_ID,
        frontSecret: () => {
          throw new Error("cannot read");
        },
        reauthMs: () => 60_000,
        workspaces: async () => [],
      },
    });
    try {
      const res = await request(server.port, `/p/${server.port}/w/${WS_ID}/ping`, front(h));
      expect(res.status).toBe(403);
    } finally {
      await server.close();
      fs.rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it("closes every page with the sign-in-again code when the proof is made again, then takes only the new one", async () => {
    const old = secretOf(h);
    const first = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
      ...front(h),
      origin: ORIGIN,
    });
    const second = await connect(h.server.port, `${h.base}/ws?tab=tab-2`, {
      ...front(h),
      origin: ORIGIN,
    });
    const codes = Promise.all([closed(first.ws!), closed(second.ws!)]);

    const renewed = renewFrontSecret(h.agentDir);

    expect(await codes).toEqual([CLOSE_REAUTH, CLOSE_REAUTH]);
    expect(renewed).not.toBe(old);
    expect(
      (await request(h.server.port, `${h.base}/ping`, front(h, { "x-pi-front": old }))).status,
    ).toBe(403);
    expect(
      (await request(h.server.port, `${h.base}/ping`, front(h, { "x-pi-front": renewed }))).status,
    ).toBe(204);
  });

  it("puts the proof in no reply, page or log line", async () => {
    const proof = secretOf(h);
    const replies: Reply[] = [];
    for (const headers of [front(h), front(h, { "x-pi-front": "wrong" }), {}]) {
      for (const pathname of [
        "/",
        `${h.base}/s/tab-1`,
        `${h.base}/ping`,
        `${h.base}/static/webview.js`,
        "/elsewhere",
        IDENTITY_PATH,
      ]) {
        replies.push(await request(h.server.port, pathname, headers));
      }
    }
    replies.push(
      await request(h.server.port, IDENTITY_PATH, { host: `127.0.0.1:${h.server.port}` }),
    );
    const { ws } = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
      ...front(h),
      origin: ORIGIN,
    });
    const code = closed(ws!);
    renewFrontSecret(h.agentDir);
    await code;
    const refused = await connect(h.server.port, `${h.base}/ws?tab=tab-1`, {
      ...front(h, { "x-pi-front": proof }),
      origin: ORIGIN,
    });
    expect(refused.status).toBe(403);

    for (const reply of replies) {
      expect(reply.body).not.toContain(proof);
      expect(JSON.stringify(reply.headers)).not.toContain(proof);
    }
    expect(logged.some((line) => line.includes("front proof changed"))).toBe(true);
    const latest = secretOf(h);
    for (const line of logged) {
      expect(line).not.toContain(proof);
      expect(line).not.toContain(latest);
    }
  });
});

describe("startWebServer's Restricted access options", () => {
  it("needs the tabs layout, no Power access, and a workspace id of its form", async () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), "web-restricted-opts-"));
    const restricted = {
      workspaceId: WS_ID,
      frontSecret: () => "x",
      reauthMs: () => 60_000,
      workspaces: async () => [],
    };
    const base = { port: 0, distDir: dist, page: PAGE, acceptor: { attachFace: () => {} } };
    try {
      await expect(startWebServer({ ...base, layout: "root", restricted })).rejects.toThrow();
      await expect(
        startWebServer({
          ...base,
          layout: "tabs",
          restricted,
          access: { accessKey: () => "k", windows: async () => [] },
        }),
      ).rejects.toThrow();
      await expect(
        startWebServer({
          ...base,
          layout: "tabs",
          restricted: { ...restricted, workspaceId: "../x" },
        }),
      ).rejects.toThrow();
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  });

  it("does not answer a Power access key on a Restricted access server", async () => {
    const h = await start();
    try {
      const upgrade = await connect(
        h.server.port,
        `${h.base}/ws?tab=tab-1`,
        { host: `127.0.0.1:${h.server.port}`, origin: `http://127.0.0.1:${h.server.port}` },
        [`${KEY_PROTOCOL_PREFIX}${"k".repeat(43)}`],
      );
      expect(upgrade.status).toBe(403);
    } finally {
      await stop(h);
    }
  });
});

describe("startWebServer's Restricted access session list", () => {
  let h: Harness;

  beforeEach(async () => {
    h = await start();
  });

  afterEach(async () => {
    await stop(h);
  });

  it("lists the sessions of the workspace with New chat, newest first, without file path or script", async () => {
    h.sessions = {
      shared: [
        { id: "s-old", name: "Old <chat>", modified: 1_000, running: false },
        { id: "s-new", name: "", modified: 2_000, running: true, writer: "bob@example.com" },
      ],
    };
    const res = await request(h.server.port, `${h.base}/`, front(h));
    expect(res.status).toBe(200);
    expect(res.headers["content-security-policy"]).not.toContain("script-src");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toContain(`href="${h.base}/s/new"`);
    expect(res.body).toContain(`href="${h.base}/s/s-new"`);
    expect(res.body).toContain("Old &lt;chat&gt;");
    expect(res.body).toContain("(Untitled chat)");
    expect(res.body).toContain("running · in use by bob@example.com");
    expect(res.body.indexOf("s/s-new")).toBeLessThan(res.body.indexOf("s/s-old"));
    expect(res.body).not.toContain("<script");
  });

  it("lists the shared VS Code history after the chats, read only, without file path", async () => {
    h.sessions = {
      shared: [{ id: "s-1", name: "chat", modified: 5, running: false }],
      vscode: [
        { id: "v-old", name: "older <v>", modified: 1_000 },
        { id: "v-new", name: "", modified: 2_000 },
      ],
    };
    const res = await request(h.server.port, `${h.base}/`, front(h));
    expect(res.status).toBe(200);
    expect(res.body).toContain("VS Code history");
    expect(res.body).toContain(`href="${h.base}/s/v-new"`);
    expect(res.body).toContain("older &lt;v&gt;");
    expect(res.body).toContain("read only");
    expect(res.body.indexOf("s/s-1")).toBeLessThan(res.body.indexOf("VS Code history"));
    expect(res.body.indexOf("s/v-new")).toBeLessThan(res.body.indexOf("s/v-old"));
    expect(res.body).not.toContain(".jsonl");
  });

  it("has no VS Code history section when none is shared", async () => {
    h.sessions = { shared: [{ id: "s-1", name: "chat", modified: 5, running: false }] };
    const res = await request(h.server.port, `${h.base}/`, front(h));
    expect(res.body).not.toContain("VS Code history");
  });

  it("shows every member the same list", async () => {
    h.sessions = { shared: [{ id: "s-1", name: "one", modified: 1, running: false }] };
    const alice = await request(h.server.port, `${h.base}/`, front(h));
    const bob = await request(h.server.port, `${h.base}/`, front(h, { "x-pi-user": "bob" }));
    expect(bob.body).toBe(alice.body);
  });

  it("says there is no chat yet when the list is empty", async () => {
    const res = await request(h.server.port, `${h.base}/`, front(h));
    expect(res.status).toBe(200);
    expect(res.body).toContain("No chat yet.");
  });

  it("refuses the list to a member who may not use the workspace, and without the front", async () => {
    const other = await request(
      h.server.port,
      `${h.base}/`,
      front(h, { "x-pi-workspaces": OTHER_ID }),
    );
    expect(other.status).toBe(403);
    const bare = await request(h.server.port, `${h.base}/`, front(h, { "x-pi-front": undefined }));
    expect(bare.status).toBe(403);
  });
});

describe("startWebServer's Restricted access downloads", () => {
  let h: Harness;
  let files: string;
  let recorded: RestrictedDownloadOpened[];
  let answer: (member: Member, sessionId: string, requested: string) => Promise<RestrictedDownload>;
  const download = vi.fn((member: Member, sessionId: string, requested: string) =>
    answer(member, sessionId, requested),
  );

  function allow(file: string, over: Partial<Extract<RestrictedDownload, { ok: true }>> = {}) {
    const stat = fs.statSync(file);
    return {
      ok: true as const,
      path: file,
      dev: stat.dev,
      ino: stat.ino,
      record: (opened: RestrictedDownloadOpened) => {
        recorded.push(opened);
        return undefined;
      },
      ...over,
    };
  }

  const filesUrl = (sessionId: string, requested: string) =>
    `${h.base}/files/${sessionId}?path=${encodeURIComponent(requested)}`;

  beforeEach(async () => {
    files = fs.mkdtempSync(path.join(os.tmpdir(), "web-restricted-files-"));
    recorded = [];
    download.mockClear();
    answer = async () => ({ ok: false, status: 404 });
    h = await start({}, { download });
  });

  afterEach(async () => {
    await stop(h);
    fs.rmSync(files, { recursive: true, force: true });
  });

  it("gives the file the host allows as a download, never as a page", async () => {
    const file = path.join(files, "売上 (1)'s.csv");
    fs.writeFileSync(file, "a,b\n1,2\n");
    answer = async () => allow(file);

    const res = await request(h.server.port, filesUrl("session-1", file), front(h));

    expect(res.status).toBe(200);
    expect(res.body).toBe("a,b\n1,2\n");
    expect(res.headers["content-disposition"]).toBe(
      "attachment; filename*=UTF-8''%E5%A3%B2%E4%B8%8A%20%281%29%27s.csv",
    );
    expect(res.headers["content-type"]).toBe("application/octet-stream");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBe("sandbox; default-src 'none'");
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(res.headers["content-length"]).toBe("8");
    expect(download).toHaveBeenCalledExactlyOnceWith(
      { user: "alice@example.com", workspaces: [WS_ID], origin: ORIGIN },
      "session-1",
      file,
    );
    expect(recorded).toEqual([{ result: "ok", size: 8 }]);
  });

  it("gives an empty file", async () => {
    const file = path.join(files, "empty.txt");
    fs.writeFileSync(file, "");
    answer = async () => allow(file);

    const res = await request(h.server.port, filesUrl("session-1", file), front(h));

    expect(res.status).toBe(200);
    expect(res.body).toBe("");
    expect(res.headers["content-length"]).toBe("0");
  });

  it.each([
    ["no Sec-Fetch-Site", undefined, 200],
    ["Sec-Fetch-Site same-origin", "same-origin", 200],
    ["Sec-Fetch-Site same-site", "same-site", 403],
    ["Sec-Fetch-Site cross-site", "cross-site", 403],
    ["Sec-Fetch-Site none", "none", 403],
  ])(
    "answers a request with %s with %s, asking the host only when it may go",
    async (_name, site, status) => {
      const file = path.join(files, "out.txt");
      fs.writeFileSync(file, "out");
      answer = async () => allow(file);
      const headers = site === undefined ? front(h) : { ...front(h), "sec-fetch-site": site };

      const res = await request(h.server.port, filesUrl("session-1", file), headers);

      expect(res.status).toBe(status);
      expect(download).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
      if (status !== 200) expect(res.body).not.toContain("out");
    },
  );

  it.each(["POST", "PUT", "DELETE", "HEAD"])(
    "takes GET only: %s is refused without asking the host",
    async (method) => {
      const res = await request(h.server.port, filesUrl("session-1", "a.txt"), front(h), method);

      expect(res.status).toBe(405);
      expect(res.headers.allow).toBe("GET");
      expect(download).not.toHaveBeenCalled();
    },
  );

  it("refuses a request without the front's headers, of a member who may not use the workspace, or on the direct route, without asking the host", async () => {
    const url = filesUrl("session-1", "a.txt");
    for (const over of [
      { "x-pi-front": undefined },
      { "x-pi-front": "A".repeat(43) },
      { "x-pi-user": undefined },
      { "x-pi-workspaces": undefined },
      { "x-pi-workspaces": OTHER_ID },
    ]) {
      expect((await request(h.server.port, url, front(h, over))).status, JSON.stringify(over)).toBe(
        403,
      );
    }
    const direct = await request(h.server.port, url, {
      ...front(h),
      host: `127.0.0.1:${h.server.port}`,
    });
    expect(direct.status).toBe(403);
    expect(download).not.toHaveBeenCalled();
  });

  it("asks the host for every member it lets through: who may write is not the server's to judge", async () => {
    const file = path.join(files, "shared.txt");
    fs.writeFileSync(file, "shared");
    answer = async () => allow(file);

    const alice = await request(h.server.port, filesUrl("session-1", file), front(h));
    const bob = await request(
      h.server.port,
      filesUrl("session-1", file),
      front(h, { "x-pi-user": "bob" }),
    );

    expect([alice.status, bob.status]).toEqual([200, 200]);
    expect(download.mock.calls.map((call) => call[0].user)).toEqual(["alice@example.com", "bob"]);
  });

  it("refuses a session id or a path not of their form without asking the host", async () => {
    for (const pathname of [
      `${h.base}/files/..%2Fsession-1?path=a.txt`,
      `${h.base}/files/?path=a.txt`,
      `${h.base}/files/session-1`,
      `${h.base}/files/session-1?path=`,
    ]) {
      expect((await request(h.server.port, pathname, front(h))).status, pathname).toBe(404);
    }
    expect(download).not.toHaveBeenCalled();
  });

  it("answers the host's refusal with a short page without script, in the host's words when it gives them", async () => {
    answer = async () => ({ ok: false, status: 404 });
    const missing = await request(h.server.port, filesUrl("session-1", "a.txt"), front(h));
    expect(missing.status).toBe(404);
    expect(missing.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(missing.body).toContain("This file was not found.");
    expect(missing.body).not.toContain("<script");

    answer = async () => ({
      ok: false,
      status: 403,
      message: "<b>Not recorded</b>: tell the admin",
    });
    const refused = await request(h.server.port, filesUrl("session-1", "a.txt"), front(h));
    expect(refused.status).toBe(403);
    expect(refused.body).toContain("&lt;b&gt;Not recorded&lt;/b&gt;: tell the admin");
  });

  it("answers 500 when the host fails to judge", async () => {
    answer = async () => {
      throw new Error("broken host");
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await request(h.server.port, filesUrl("session-1", "a.txt"), front(h));

    expect(res.status).toBe(500);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("refuses the file put in the judged file's place between the judgement and the open", async () => {
    const file = path.join(files, "report.txt");
    const swap = path.join(files, "swap.txt");
    fs.writeFileSync(file, "judged");
    fs.writeFileSync(swap, "put in its place");
    answer = async () => {
      const judged = allow(file);
      fs.renameSync(swap, file);
      return judged;
    };

    const res = await request(h.server.port, filesUrl("session-1", file), front(h));

    expect(res.status).toBe(403);
    expect(res.body).not.toContain("put in its place");
    expect(recorded).toEqual([{ result: "replaced" }]);
  });

  it("refuses a file whose identity is not the judged one, and one that cannot be opened", async () => {
    const file = path.join(files, "a.txt");
    const other = path.join(files, "b.txt");
    fs.writeFileSync(file, "a");
    fs.writeFileSync(other, "b");
    const otherStat = fs.statSync(other);
    answer = async () => allow(file, { dev: otherStat.dev, ino: otherStat.ino });
    const replaced = await request(h.server.port, filesUrl("session-1", file), front(h));
    expect(replaced.status).toBe(403);

    answer = async () => ({ ...allow(file), path: path.join(files, "gone.txt") });
    const gone = await request(h.server.port, filesUrl("session-1", file), front(h));
    expect(gone.status).toBe(404);

    expect(recorded).toEqual([{ result: "replaced" }, { result: "unopened" }]);
  });

  it("gives nothing when the host cannot record the download", async () => {
    const file = path.join(files, "secret-ish.txt");
    fs.writeFileSync(file, "contents");
    answer = async () =>
      allow(file, {
        record: () => ({ ok: false, status: 403, message: "Cannot be recorded now." }),
      });
    const unrecorded = await request(h.server.port, filesUrl("session-1", file), front(h));
    expect(unrecorded.status).toBe(403);
    expect(unrecorded.body).toContain("Cannot be recorded now.");
    expect(unrecorded.body).not.toContain("contents");

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    answer = async () =>
      allow(file, {
        record: () => {
          throw new Error("audit down");
        },
      });
    const thrown = await request(h.server.port, filesUrl("session-1", file), front(h));
    expect(thrown.status).toBe(403);
    expect(thrown.body).not.toContain("contents");
    error.mockRestore();
  });

  it("tells its pages where the downloads are", async () => {
    const page = await request(h.server.port, `${h.base}/s/session-1`, front(h));

    expect(page.body).toContain(`window.__PI_FILES_PATH__ = "${h.base}/files/";`);
  });
});

describe("startWebServer's Restricted access without a download route", () => {
  it("answers every download 404", async () => {
    const h = await start();
    try {
      const res = await request(h.server.port, `${h.base}/files/session-1?path=a.txt`, front(h));
      expect(res.status).toBe(404);
    } finally {
      await stop(h);
    }
  });
});
