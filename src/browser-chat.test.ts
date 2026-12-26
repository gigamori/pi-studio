import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import type { StartOpenResult } from "./browser/server.ts";

const h = vi.hoisted(() => ({
  setting: true as unknown,
  writes: [] as [string, unknown][],
  unresponsiveSeconds: undefined as unknown,
  allowRemoteImages: undefined as unknown,
  portRange: undefined as unknown,
  proxyOrigins: undefined as unknown,
  restrictedOrigins: undefined as unknown,
  restrictedPortRange: undefined as unknown,
  caddyDir: undefined as unknown,
  ensuredKey: undefined as string | undefined,
  workspaceName: undefined as string | undefined,
  quickPick: vi.fn(async (items: { label: string }[], _options?: unknown) => items[0]),
  confirm: undefined as string | undefined,
  openTextDocument: vi.fn(async (options: { content: string; language?: string }) => options),
  showTextDocument: vi.fn(async (_doc: unknown) => {}),
  remoteName: undefined as string | undefined,
  appName: "VSCodium",
  configListeners: [] as ((event: { affectsConfiguration(key: string): boolean }) => void)[],
  watchDisposed: vi.fn(),
  openExternal: vi.fn(async (_uri: unknown) => true),
  clipboard: vi.fn(async (_text: string) => {}),
  executeCommand: vi.fn(async (..._args: unknown[]) => {}),
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
}));

vi.mock("vscode", () => ({
  workspace: {
    get name() {
      return h.workspaceName;
    },
    openTextDocument: h.openTextDocument,
    getConfiguration: () => ({
      get: (key: string) =>
        key === "browserChat.allowRemoteImages" ? h.allowRemoteImages : undefined,
      inspect: (key: string) => ({
        globalValue: {
          "browserAccess.power.enabled": h.setting,
          "browserAccess.power.unresponsiveTimeoutSeconds": h.unresponsiveSeconds,
          "browserAccess.power.portRange": h.portRange,
          "browserAccess.power.origins": h.proxyOrigins,
          "browserAccess.restricted.origins": h.restrictedOrigins,
          "browserAccess.restricted.portRange": h.restrictedPortRange,
          "browserAccess.caddyDir": h.caddyDir,
        }[key],
      }),
      update: async (key: string, value: unknown) => {
        h.writes.push([key, value]);
      },
    }),
    onDidChangeConfiguration: (
      listener: (event: { affectsConfiguration(key: string): boolean }) => void,
    ) => {
      h.configListeners.push(listener);
      return { dispose: h.watchDisposed };
    },
  },
  env: {
    get remoteName() {
      return h.remoteName;
    },
    get appName() {
      return h.appName;
    },
    openExternal: h.openExternal,
    clipboard: { writeText: h.clipboard },
  },
  window: {
    showWarningMessage: vi.fn((...args: unknown[]) => {
      h.warn(...args);
      return Promise.resolve(h.confirm);
    }),
    showInformationMessage: h.info,
    showErrorMessage: h.error,
    showQuickPick: h.quickPick,
    showTextDocument: h.showTextDocument,
  },
  commands: { executeCommand: h.executeCommand },
  ConfigurationTarget: { Global: 1 },
  Uri: {
    parse: (value: string) => ({ value }),
    file: (fsPath: string) => ({ fsPath }),
  },
}));

vi.mock("./browser-directory.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./browser-directory.ts")>();
  return {
    ...original,
    ensureAccessKey: (agentDir: string, make?: () => string): string => {
      const key = original.ensureAccessKey(agentDir, make);
      return h.ensuredKey ?? key;
    },
  };
});

const {
  BrowserChat,
  BROWSER_CHAT_PAGE,
  LAST_PORT_KEY,
  START_FAILED_MESSAGE,
  URL_LIFETIME_MS,
  readOpenArgs,
} = await import("./browser-chat.ts");
const { ensureAccessKey, liveWindows, makeAccessKeyAgain, readAccessKey, writeWindowRecord } =
  await import("./browser-directory.ts");
const { authFileTemplate, buildCaddyfile } = await import("./browser-caddyfile.ts");
const { readCaddyfileWriter, writeGeneratedCaddyfile } = await import("./browser-caddy-files.ts");
const { frontSecretFileOf, readFrontSecret } = await import("./web-host-directory.ts");
const {
  CADDY_DIR_SETTING,
  POWER_ENABLED_SETTING,
  POWER_ORIGINS_SETTING,
  POWER_PORT_RANGE_SETTING,
  RESTRICTED_ORIGINS_SETTING,
  RESTRICTED_PORT_RANGE_SETTING,
} = await import("./browser-access-config.ts");

interface FakeServer {
  port: number;
  issueUrl: ReturnType<typeof vi.fn>;
  runId: string;
  checkAccess: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
}

function fakeServer(): FakeServer {
  let issued = 0;
  return {
    port: 4321,
    issueUrl: vi.fn(() => `http://127.0.0.1:4321/p/4321/?t=token-${++issued}`),
    runId: "run-1",
    checkAccess: vi.fn(),
    close: vi.fn(async () => {}),
  };
}

function fakeProvider() {
  return {
    browserTabFor: vi.fn((sessionId?: string) =>
      sessionId === undefined || sessionId === "session-1"
        ? { tabId: "tab-1", sessionId: "session-1" }
        : undefined,
    ),
    attachBrowserSurface: vi.fn((_channel: unknown, tabId: string) => tabId === "tab-1"),
    closeBrowserSurfaces: vi.fn(),
    refreshUiConfig: vi.fn(),
    openBrowserStartTab: vi.fn(async (): Promise<string | undefined> => "tab-new"),
    browserStartList: vi.fn(async (_options: { all: boolean; page: number }) => ({
      open: [{ sessionId: "session-1", title: "Session 1", active: true }],
      recent: [],
      recentTotal: 0,
      page: 1,
      pageCount: 1,
    })),
    openBrowserStartSession: vi.fn(
      async (sessionId: string): Promise<StartOpenResult> => ({
        kind: "opened",
        tabId: `tab-of-${sessionId}`,
      }),
    ),
  };
}

function fakeChannel() {
  return {
    send: vi.fn(),
    close: vi.fn(),
    onMessage: vi.fn(),
    onClose: vi.fn(),
  };
}

function fakeState(initial: Record<string, unknown> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    get: vi.fn(<T>(key: string) => store.get(key) as T | undefined),
    update: vi.fn(async (key: string, value: unknown) => {
      store.set(key, value);
    }),
  };
}

let agentDir: string;

function make(
  overrides: {
    server?: FakeServer;
    startServer?: any;
    state?: ReturnType<typeof fakeState>;
    writer?: { editor: string; settingsFile: string };
  } = {},
) {
  const server = overrides.server ?? fakeServer();
  const provider = fakeProvider();
  const startServer = overrides.startServer ?? vi.fn(async () => server);
  const state = overrides.state ?? fakeState();
  const chat = new BrowserChat({
    provider,
    extensionPath: "/path/to/extension",
    startServer,
    agentDir,
    workspaceState: state,
    ...(overrides.writer ? { writer: overrides.writer } : {}),
  });
  return { chat, provider, server, startServer, state };
}

beforeEach(() => {
  agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "browser-chat-agent-"));
  h.setting = true;
  h.writes = [];
  h.unresponsiveSeconds = undefined;
  h.allowRemoteImages = undefined;
  h.portRange = undefined;
  h.proxyOrigins = undefined;
  h.restrictedOrigins = undefined;
  h.restrictedPortRange = undefined;
  h.caddyDir = undefined;
  h.ensuredKey = undefined;
  h.workspaceName = undefined;
  h.confirm = undefined;
  h.remoteName = undefined;
  h.configListeners.length = 0;
  for (const fn of [
    h.watchDisposed,
    h.openExternal,
    h.clipboard,
    h.warn,
    h.info,
    h.error,
    h.quickPick,
    h.openTextDocument,
    h.showTextDocument,
    h.executeCommand,
  ]) {
    fn.mockClear();
  }
});

afterEach(() => {
  fs.rmSync(agentDir, { recursive: true, force: true });
});

describe("opening the chat in a browser", () => {
  it("starts the server for tabs on a port of the range 8101-8120 and serves the extension's dist", async () => {
    const { chat, startServer, server } = make();

    await chat.open();

    expect(startServer).toHaveBeenCalledTimes(1);
    const options = startServer.mock.calls[0]![0];
    expect(options).toMatchObject({ layout: "tabs", page: BROWSER_CHAT_PAGE });
    expect(options.port).toEqual(Array.from({ length: 20 }, (_, i) => 8101 + i));
    expect(options.distDir).toBe(path.join("/path/to/extension", "dist"));
    expect(options.acceptor).toBe(chat);
    expect(server.close).not.toHaveBeenCalled();
  });

  it("issues a URL for the tab, good for a short time, and opens it in the system browser", async () => {
    const { chat, server } = make();

    const url = await chat.open();

    expect(server.issueUrl).toHaveBeenCalledWith({ tabId: "tab-1", ttlMs: URL_LIFETIME_MS });
    expect(URL_LIFETIME_MS).toBe(60_000);
    expect(url).toBe("http://127.0.0.1:4321/p/4321/?t=token-1");
    expect(h.openExternal).toHaveBeenCalledTimes(1);
    expect(h.openExternal).toHaveBeenCalledWith({ value: url });
  });

  it("returns the URL without opening it when it is asked not to", async () => {
    const { chat } = make();

    const url = await chat.open({ open: false });

    expect(url).toBe("http://127.0.0.1:4321/p/4321/?t=token-1");
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it("opens the session it is asked for, and the active face's when it is asked for none", async () => {
    const { chat, provider } = make();

    await chat.open({ sessionId: "session-1", open: false });
    await chat.open({ open: false });

    expect(provider.browserTabFor.mock.calls).toEqual([["session-1"], [undefined]]);
  });

  it("starts the server once and issues a new URL for each open", async () => {
    const { chat, startServer, server } = make();

    const first = await chat.open({ open: false });
    const second = await chat.open({ open: false });

    expect(startServer).toHaveBeenCalledTimes(1);
    expect(server.issueUrl).toHaveBeenCalledTimes(2);
    expect(first).not.toBe(second);
  });

  it("opens nothing, and says why, when there is no tab to show", async () => {
    const { chat, server } = make();

    const url = await chat.open({ sessionId: "session-9" });

    expect(url).toBeUndefined();
    expect(server.issueUrl).not.toHaveBeenCalled();
    expect(h.info).toHaveBeenCalledTimes(1);
    expect(h.openExternal).not.toHaveBeenCalled();
  });

  it("opens nothing, and says why, when the setting is off", async () => {
    h.setting = false;
    const { chat, provider, startServer } = make();

    const url = await chat.open();

    expect(url).toBeUndefined();
    expect(startServer).not.toHaveBeenCalled();
    expect(provider.browserTabFor).not.toHaveBeenCalled();
    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.warn.mock.calls[0]![0]).toContain(POWER_ENABLED_SETTING);
  });

  it("opens nothing, and says why, in a remote window", async () => {
    h.remoteName = "ssh-remote";
    const { chat, startServer } = make();

    const url = await chat.open();

    expect(url).toBeUndefined();
    expect(startServer).not.toHaveBeenCalled();
    expect(h.warn.mock.calls[0]![0]).toContain("remote");
  });

  it("reports a server that could not start, and tries again at the next open", async () => {
    const server = fakeServer();
    const startServer = vi
      .fn()
      .mockRejectedValueOnce(new Error("port busy"))
      .mockResolvedValue(server);
    const { chat } = make({ startServer });

    const failed = await chat.open({ open: false });
    const retried = await chat.open({ open: false });

    expect(failed).toBeUndefined();
    expect(h.error.mock.calls[0]![0]).toContain("port busy");
    expect(retried).toBe("http://127.0.0.1:4321/p/4321/?t=token-1");
    expect(startServer).toHaveBeenCalledTimes(2);
  });
});

describe("availability", () => {
  it.each([
    ["the setting is on in a local window", true, undefined, true],
    ["the setting is off", false, undefined, false],
    ["the window is remote", true, "ssh-remote", false],
  ])("is %s", (_label, setting, remote, expected) => {
    h.setting = setting;
    h.remoteName = remote;
    const { chat } = make();

    expect(chat.isAvailable()).toBe(expected);
  });
});

describe("a page connecting", () => {
  it("is handed to the chat panel for its tab", () => {
    const { chat, provider } = make();
    const channel = fakeChannel();

    chat.attachFace(channel, "tab-1");

    expect(provider.attachBrowserSurface).toHaveBeenCalledWith(channel, "tab-1");
    expect(channel.close).not.toHaveBeenCalled();
  });

  it("is closed with the not-open code when the tab is not open in VS Code", () => {
    const { chat } = make();
    const channel = fakeChannel();

    chat.attachFace(channel, "tab-gone");

    expect(channel.close).toHaveBeenCalledWith(4004, "This chat is not open in VS Code.");
  });
});

describe("stopping", () => {
  it("closes the pages with the stopped code and then the server", async () => {
    const { chat, provider, server } = make();
    await chat.open({ open: false });

    await chat.stop();

    expect(provider.closeBrowserSurfaces).toHaveBeenCalledWith(
      4002,
      "The chat in VS Code stopped.",
    );
    expect(server.close).toHaveBeenCalledTimes(1);
    expect(provider.closeBrowserSurfaces.mock.invocationCallOrder[0]).toBeLessThan(
      server.close.mock.invocationCallOrder[0]!,
    );
  });

  it("starts a new server at the next open", async () => {
    const { chat, startServer } = make();
    await chat.open({ open: false });
    await chat.stop();

    await chat.open({ open: false });

    expect(startServer).toHaveBeenCalledTimes(2);
  });

  it("still closes the pages when no server was ever started, and is safe to repeat", async () => {
    const { chat, provider } = make();

    await chat.stop();
    await chat.stop();

    expect(provider.closeBrowserSurfaces).toHaveBeenCalledTimes(2);
  });

  it("does not fail when the server cannot be closed", async () => {
    const server = fakeServer();
    server.close.mockRejectedValue(new Error("close failed"));
    const { chat } = make({ server });
    await chat.open({ open: false });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(chat.stop()).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("is what disposing it does, after it stops watching the setting", async () => {
    const { chat, provider } = make();

    chat.dispose();

    expect(h.watchDisposed).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(provider.closeBrowserSurfaces).toHaveBeenCalledTimes(1);
  });
});

describe("the setting changing", () => {
  function change(key: string): void {
    for (const listener of h.configListeners) {
      listener({ affectsConfiguration: (candidate) => candidate === key });
    }
  }

  it("stops the server and tells the faces when it is turned off", async () => {
    const { chat, provider, server } = make();
    await chat.open({ open: false });
    h.setting = false;

    change(POWER_ENABLED_SETTING);
    await Promise.resolve();
    await Promise.resolve();

    expect(provider.closeBrowserSurfaces).toHaveBeenCalledWith(
      4002,
      "The chat in VS Code stopped.",
    );
    expect(server.close).toHaveBeenCalledTimes(1);
    expect(provider.refreshUiConfig).toHaveBeenCalledTimes(1);
  });

  it("only tells the faces when it is turned on", async () => {
    h.setting = false;
    const { chat, provider } = make();
    h.setting = true;

    change(POWER_ENABLED_SETTING);

    expect(provider.refreshUiConfig).toHaveBeenCalledTimes(1);
    expect(provider.closeBrowserSurfaces).not.toHaveBeenCalled();
    void chat;
  });

  it("ignores a change of another setting", () => {
    const { provider } = make();

    change("pi.roleMode.enabled");

    expect(provider.refreshUiConfig).not.toHaveBeenCalled();
    expect(provider.closeBrowserSurfaces).not.toHaveBeenCalled();
  });
});

describe("readOpenArgs", () => {
  it.each([
    ["nothing", undefined, {}],
    ["a string", "session-1", {}],
    ["null", null, {}],
    ["an empty object", {}, {}],
    ["a session", { sessionId: "session-1" }, { sessionId: "session-1" }],
    ["a session that is empty", { sessionId: "" }, {}],
    ["a session that is not a string", { sessionId: 3 }, {}],
    ["open: false", { open: false }, { open: false }],
    ["open that is not a boolean", { open: "no" }, {}],
    ["both, and more", { sessionId: "s", open: false, other: 1 }, { sessionId: "s", open: false }],
  ])("reads %s", (_label, raw, expected) => {
    expect(readOpenArgs(raw)).toEqual(expected);
  });
});

describe("the page's texts", () => {
  it("stop the page for every way the chat can end", () => {
    expect([...BROWSER_CHAT_PAGE.stopCodes].sort()).toEqual([4002, 4003, 4004, 4005]);
    expect(BROWSER_CHAT_PAGE.closeBanners[4002]).toBe("The chat in VS Code stopped.");
    expect(BROWSER_CHAT_PAGE.closeBanners[4003]).toBe("This chat was closed in VS Code.");
    expect(BROWSER_CHAT_PAGE.closeBanners[4004]).toBe("This chat is not open in VS Code.");
    expect(BROWSER_CHAT_PAGE.closeBanners[4005]).toContain("Power access was reset");
  });
});

type Reply = { status: number; headers: http.IncomingHttpHeaders; body: string };

function get(port: number, pathname: string, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        headers: { host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("serving a real page", () => {
  let dist: string;
  let chat: InstanceType<typeof BrowserChat>;
  let provider: ReturnType<typeof fakeProvider>;

  beforeEach(async () => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), "browser-chat-"));
    fs.mkdirSync(path.join(dist, "dist"));
    fs.writeFileSync(path.join(dist, "dist", "webview.js"), "console.log(1)");
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
    const first = (probe.address() as { port: number }).port;
    h.portRange = `${first}-${Math.min(first + 9, 65535)}`;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    provider = fakeProvider();
    chat = new BrowserChat({
      provider,
      extensionPath: dist,
      agentDir,
      workspaceState: fakeState(),
    });
  });

  afterEach(async () => {
    await chat.stop();
    fs.rmSync(dist, { recursive: true, force: true });
  });

  it("signs the browser in from the URL, serves the tab's page, attaches a page for the tab and closes one for an unknown tab", async () => {
    const url = new URL((await chat.open({ open: false }))!);
    const port = Number(url.port);

    const exchange = await get(port, url.pathname + url.search);
    expect(exchange.status).toBe(302);
    expect(exchange.headers.location).toMatch(new RegExp(`^/p/${port}/s/tab-1#c=`));
    const key = /#c=(.+)$/.exec(exchange.headers.location!)![1]!;
    expect((await get(port, `/p/${port}/s/tab-1`)).status).toBe(200);
    expect((await get(port, `/p/${port}/static/webview.js`)).status).toBe(200);
    const headers = { origin: `http://127.0.0.1:${port}` };
    const protocols = [`pi.${key}`];

    const open = new WebSocket(`ws://127.0.0.1:${port}/p/${port}/ws?tab=tab-1`, protocols, {
      headers,
    });
    await new Promise<void>((resolve) => open.on("open", () => resolve()));
    const gone = new WebSocket(`ws://127.0.0.1:${port}/p/${port}/ws?tab=tab-gone`, protocols, {
      headers,
    });
    const code = await new Promise<number>((resolve) => gone.on("close", (c) => resolve(c)));

    expect(code).toBe(4004);
    expect(provider.attachBrowserSurface.mock.calls.map(([, tabId]) => tabId)).toEqual([
      "tab-1",
      "tab-gone",
    ]);
    const stopped = new Promise<number>((resolve) => open.on("close", (c) => resolve(c)));
    await chat.stop();
    expect(await stopped).toBe(4002);
  });

  it("refuses the same URL a second time", async () => {
    const url = new URL((await chat.open({ open: false }))!);
    const port = Number(url.port);

    expect((await get(port, url.pathname + url.search)).status).toBe(302);
    expect((await get(port, url.pathname + url.search)).status).toBe(403);
  });
});

describe("the start URL", () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  function change(key: string): void {
    for (const listener of h.configListeners) {
      listener({ affectsConfiguration: (candidate) => candidate === key });
    }
  }

  it("starts no server with the extension while the setting is off", async () => {
    h.setting = false;
    const { startServer } = make();
    await flush();

    expect(startServer).not.toHaveBeenCalled();
  });

  it("starts the server with the extension, serving the session list, while the setting is on", async () => {
    const { startServer } = make();
    await flush();

    expect(startServer).toHaveBeenCalledTimes(1);
    const options = startServer.mock.calls[0]![0];
    expect(options).toMatchObject({ layout: "tabs" });
    expect(options.port).toEqual(Array.from({ length: 20 }, (_, i) => 8101 + i));
    expect(options.start.failedMessage).toBe(START_FAILED_MESSAGE);
    expect(options.access).toBeDefined();
  });

  it("does not start when Power access is off, or in a remote window", async () => {
    h.setting = false;
    const off = make();
    h.setting = true;
    h.remoteName = "ssh-remote";
    const remote = make();
    await flush();

    expect(off.startServer).not.toHaveBeenCalled();
    expect(remote.startServer).not.toHaveBeenCalled();
  });

  it("starts the server with the session list when the setting is turned on, and stops it when turned off", async () => {
    h.setting = false;
    const { provider, server, startServer } = make();
    await flush();
    expect(startServer).not.toHaveBeenCalled();
    h.setting = true;

    change(POWER_ENABLED_SETTING);
    await flush();

    expect(startServer).toHaveBeenCalledTimes(1);
    expect(startServer.mock.calls[0]![0].start).toBeDefined();
    expect(provider.refreshUiConfig).toHaveBeenCalledTimes(1);
    h.setting = false;

    change(POWER_ENABLED_SETTING);
    await flush();

    expect(server.close).toHaveBeenCalledTimes(1);
    expect(provider.closeBrowserSurfaces).toHaveBeenCalledTimes(1);
  });

  it("opens one tab for each visit, one visit after another", async () => {
    const { provider, startServer } = make();
    await flush();
    const route = startServer.mock.calls[0]![0].start;
    const order: string[] = [];
    let release: () => void = () => {};
    provider.openBrowserStartTab
      .mockImplementationOnce(async () => {
        order.push("first begins");
        await new Promise<void>((resolve) => (release = resolve));
        order.push("first ends");
        return "tab-a";
      })
      .mockImplementationOnce(async () => {
        order.push("second begins");
        return "tab-b";
      });

    const first = route.openTab();
    const second = route.openTab();
    await flush();
    release();

    expect(await first).toBe("tab-a");
    expect(await second).toBe("tab-b");
    expect(order).toEqual(["first begins", "first ends", "second begins"]);
  });

  it("says in VS Code why a visit opened no tab", async () => {
    const { provider, startServer } = make();
    await flush();
    const route = startServer.mock.calls[0]![0].start;
    provider.openBrowserStartTab.mockResolvedValueOnce(undefined);
    provider.openBrowserStartTab.mockRejectedValueOnce(new Error("services failed"));

    expect(await route.openTab()).toBeUndefined();
    expect(await route.openTab()).toBeUndefined();

    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.error.mock.calls[0]![0]).toContain("services failed");
  });

  it("lists the provider's tabs and sessions for the session list, for the page asked", async () => {
    const { provider, startServer } = make();
    await flush();
    const route = startServer.mock.calls[0]![0].start;

    expect((await route.list({ all: false, page: 2 })).open).toEqual([
      { sessionId: "session-1", title: "Session 1", active: true },
    ]);
    expect(provider.browserStartList).toHaveBeenCalledWith({ all: false, page: 2 });
  });

  it("opens a listed session after a New chat that is still opening, not alongside it", async () => {
    const { provider, startServer } = make();
    await flush();
    const route = startServer.mock.calls[0]![0].start;
    const order: string[] = [];
    let release: () => void = () => {};
    provider.openBrowserStartTab.mockImplementationOnce(async () => {
      order.push("new begins");
      await new Promise<void>((resolve) => (release = resolve));
      order.push("new ends");
      return "tab-new";
    });
    provider.openBrowserStartSession.mockImplementationOnce(async (sessionId: string) => {
      order.push(`open ${sessionId}`);
      return { kind: "opened", tabId: "tab-1" };
    });

    const created = route.openTab();
    const loaded = route.openSession("session-1");
    await flush();
    release();

    expect(await created).toBe("tab-new");
    expect(await loaded).toEqual({ kind: "opened", tabId: "tab-1" });
    expect(order).toEqual(["new begins", "new ends", "open session-1"]);
  });

  it("says in VS Code why a listed session could not be opened, and not that it is gone", async () => {
    const { provider, startServer } = make();
    await flush();
    const route = startServer.mock.calls[0]![0].start;
    provider.openBrowserStartSession.mockResolvedValueOnce({ kind: "failed" });
    provider.openBrowserStartSession.mockRejectedValueOnce(new Error("load failed"));
    provider.openBrowserStartSession.mockResolvedValueOnce({ kind: "gone" });

    expect(await route.openSession("session-1")).toEqual({ kind: "failed" });
    expect(await route.openSession("session-1")).toEqual({ kind: "failed" });
    expect(await route.openSession("session-1")).toEqual({ kind: "gone" });

    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.error).toHaveBeenCalledTimes(1);
    expect(h.error.mock.calls[0]![0]).toContain("load failed");
  });
});

describe("the grace period for a page that stops answering", () => {
  async function graceOf(): Promise<() => number> {
    const { chat, startServer } = make();
    await chat.open({ open: false });
    return startServer.mock.calls[0]![0].unresponsiveTimeoutMs;
  }

  it("is 600 seconds while the setting is not set", async () => {
    const grace = await graceOf();

    expect(grace()).toBe(600_000);
  });

  it.each([
    [0, 0],
    [60, 60_000],
    [90, 90_000],
    [900, 900_000],
  ])("is the setting's %i seconds in milliseconds", async (seconds, ms) => {
    h.unresponsiveSeconds = seconds;
    const grace = await graceOf();

    expect(grace()).toBe(ms);
  });

  it.each([-1, Number.NaN, "90", true, null])(
    "is 600 seconds when the setting holds %s, which is not a length of time",
    async (value) => {
      h.unresponsiveSeconds = value;
      const grace = await graceOf();

      expect(grace()).toBe(600_000);
    },
  );

  it("is read each time it is asked, so a change reaches a server that is already running", async () => {
    const grace = await graceOf();
    expect(grace()).toBe(600_000);

    h.unresponsiveSeconds = 120;
    expect(grace()).toBe(120_000);

    h.unresponsiveSeconds = 0;
    expect(grace()).toBe(0);
  });
});

describe("whether the page may show images from https addresses", () => {
  async function allowedOf(): Promise<() => boolean> {
    const { chat, startServer } = make();
    await chat.open({ open: false });
    return startServer.mock.calls[0]![0].allowRemoteImages;
  }

  it("is on while the setting is not set", async () => {
    const allowed = await allowedOf();

    expect(allowed()).toBe(true);
  });

  it.each([
    [true, true],
    [false, false],
  ])("is %s while the setting is %s", async (value, expected) => {
    h.allowRemoteImages = value;
    const allowed = await allowedOf();

    expect(allowed()).toBe(expected);
  });

  it("is read each time it is asked, so a change reaches a server that is already running", async () => {
    const allowed = await allowedOf();
    expect(allowed()).toBe(true);

    h.allowRemoteImages = false;
    expect(allowed()).toBe(false);

    h.allowRemoteImages = true;
    expect(allowed()).toBe(true);
  });
});

describe("the setting keys the chat server watches", () => {
  const manifestKeys: string[] = (
    JSON.parse(
      fs.readFileSync(
        path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"),
        "utf-8",
      ),
    ) as { contributes: { configuration: { properties: Record<string, unknown> }[] } }
  ).contributes.configuration.flatMap((section) => Object.keys(section.properties));

  it("spells the keys the server watches as full keys, which affectsConfiguration takes", () => {
    expect(POWER_ENABLED_SETTING).toBe("pi.browserAccess.power.enabled");
    for (const key of [
      POWER_ENABLED_SETTING,
      POWER_ORIGINS_SETTING,
      POWER_PORT_RANGE_SETTING,
      CADDY_DIR_SETTING,
    ]) {
      expect(manifestKeys).toContain(key);
    }
  });
});

describe("the entry from a device", () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  const fire = (key: string): void => {
    for (const listener of h.configListeners) {
      listener({ affectsConfiguration: (k: string) => k === key });
    }
  };

  it("tries the port this workspace used last first, then the rest of the range", async () => {
    h.portRange = "9001-9003";
    const { chat, startServer } = make({ state: fakeState({ [LAST_PORT_KEY]: 9002 }) });

    await chat.open({ open: false });

    expect(startServer.mock.calls[0]![0].port).toEqual([9002, 9001, 9003]);
  });

  it("does not try a last port that is outside the range now", async () => {
    h.portRange = "9001-9003";
    const { chat, startServer } = make({ state: fakeState({ [LAST_PORT_KEY]: 8000 }) });

    await chat.open({ open: false });

    expect(startServer.mock.calls[0]![0].port).toEqual([9001, 9002, 9003]);
  });

  it("remembers the port the server took for this workspace", async () => {
    h.portRange = "9001-9003";
    const { chat, state } = make({ server: { ...fakeServer(), port: 9003 } });

    await chat.open({ open: false });

    expect(state.update).toHaveBeenCalledWith(LAST_PORT_KEY, 9003);
  });

  it.each(["65530-65540", "0-5", "8101-8100", "8101.5-8103", "8101", "a-b", 8101, "8101-70000"])(
    "starts no server, and says why, for the range %s",
    async (range) => {
      h.portRange = range;
      const { chat, startServer } = make();

      expect(await chat.open({ open: false })).toBeUndefined();

      expect(startServer).not.toHaveBeenCalled();
      expect(h.error).toHaveBeenCalled();
      for (const [message] of h.error.mock.calls) {
        expect(String(message)).toContain(POWER_PORT_RANGE_SETTING);
      }
    },
  );

  it("hands the server only the entries that are origins, and says once which it left out", async () => {
    h.proxyOrigins = [
      "https://pc.example",
      "https://pc.example/",
      "https://pc.example/x",
      "ftp://pc.example",
      5,
      "http://10.8.0.4:8443",
    ];
    const { chat, startServer } = make();

    await chat.open({ open: false });
    const proxyOrigins = startServer.mock.calls[0]![0].proxyOrigins as () => string[];

    expect(proxyOrigins()).toEqual(["https://pc.example", "http://10.8.0.4:8443"]);
    expect(proxyOrigins()).toEqual(["https://pc.example", "http://10.8.0.4:8443"]);
    const warnings = h.warn.mock.calls.filter(([m]) => String(m).includes(POWER_ORIGINS_SETTING));
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0]![0])).toContain("https://pc.example/x");
    expect(String(warnings[0]![0])).toContain("ftp://pc.example");
  });

  it("reads the origins at every call, so a change reaches the next request", async () => {
    const { chat, startServer } = make();
    await chat.open({ open: false });
    const proxyOrigins = startServer.mock.calls[0]![0].proxyOrigins as () => string[];

    expect(proxyOrigins()).toEqual([]);
    h.proxyOrigins = ["https://pc.example"];
    expect(proxyOrigins()).toEqual(["https://pc.example"]);
  });

  it("issues a URL good for 60 seconds", async () => {
    const { chat, server } = make();

    await chat.open({ open: false });

    expect(server.issueUrl).toHaveBeenCalledWith({ tabId: "tab-1", ttlMs: 60_000 });
  });

  it("records this window with its port, run id and editor while it serves Power access, and removes the record when it stops", async () => {
    h.workspaceName = "alpha";
    const { chat } = make();
    await flush();

    expect(liveWindows(agentDir)).toEqual([
      {
        pid: process.pid,
        port: 4321,
        runId: "run-1",
        workspace: "alpha",
        editor: h.appName,
      },
    ]);
    expect(readAccessKey(agentDir)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await chat.stop();
    expect(liveWindows(agentDir)).toEqual([]);
  });

  it("gives the server an access route that reads the key file and the live records at each request", async () => {
    const { startServer } = make();
    await flush();
    const access = startServer.mock.calls.at(-1)![0].access;

    expect(access.accessKey()).toBe(readAccessKey(agentDir));
    const made = makeAccessKeyAgain(agentDir);
    expect(access.accessKey()).toBe(made);
    expect(await access.windows()).toEqual([{ port: 4321, runId: "run-1" }]);
  });

  it("says, when the range no longer holds the running server's port, that the next server takes the new range and the Caddyfile must be made again", async () => {
    h.portRange = "9001-9003";
    const server = { ...fakeServer(), port: 9001 };
    const { chat } = make({ server });
    await chat.open({ open: false });

    h.portRange = "9002-9003";
    fire(POWER_PORT_RANGE_SETTING);
    expect(h.info.mock.calls.filter(([m]) => /Caddyfile/.test(String(m)))).toHaveLength(1);

    h.info.mockClear();
    h.portRange = "9001-9005";
    fire(POWER_PORT_RANGE_SETTING);
    expect(h.info).not.toHaveBeenCalled();
    expect(server.close).not.toHaveBeenCalled();
  });

  it("copies the Power access URL in the form the user picks, direct or through the proxy", async () => {
    h.proxyOrigins = ["https://pc.example"];
    h.quickPick.mockImplementationOnce(async (items) => items[1]);
    const { chat } = make();

    const url = await chat.copyPowerAccessUrl();

    const key = readAccessKey(agentDir);
    expect(url).toBe(`https://pc.example/#k=${key}`);
    expect(h.clipboard).toHaveBeenCalledWith(url);
    expect(h.quickPick).toHaveBeenCalledTimes(1);
    const items = h.quickPick.mock.calls[0]![0] as { label: string; description?: string }[];
    expect(items).toHaveLength(2);
    expect(JSON.stringify(items)).not.toContain(key!);
    expect(h.info).toHaveBeenLastCalledWith(
      expect.stringContaining(
        "Copied the Power access URL (through the proxy: https://pc.example/).",
      ),
    );
    expect(String(h.info.mock.calls.at(-1)![0])).not.toContain(key!);
  });

  it.each([
    [
      ["https://first.example", "https://second.example"],
      "https://first.example/",
      "through the proxy",
    ],
    [[], "http://127.0.0.1:4321/", "direct"],
  ])("copies the preferred Power access URL without asking: %j", async (origins, origin, form) => {
    h.proxyOrigins = origins;
    const { chat } = make();
    const url = await chat.copyPowerAccessUrl({ pick: false });
    expect(url).toBe(`${origin}#k=${readAccessKey(agentDir)}`);
    expect(h.clipboard).toHaveBeenCalledExactlyOnceWith(url);
    expect(h.quickPick).not.toHaveBeenCalled();
    expect(h.info).toHaveBeenLastCalledWith(
      expect.stringContaining(`Copied the Power access URL (${form}: ${origin}).`),
    );
    expect(h.info).toHaveBeenLastCalledWith(expect.stringContaining("keep it to yourself"));
    expect(h.info).toHaveBeenLastCalledWith(
      expect.stringContaining("Pi: Browser Access: Reset Power Access"),
    );
  });

  it("copies the direct form without asking when there is no proxy", async () => {
    const { chat } = make();

    const url = await chat.copyPowerAccessUrl();

    expect(url).toBe(`http://127.0.0.1:4321/#k=${readAccessKey(agentDir)}`);
    expect(h.quickPick).not.toHaveBeenCalled();
  });

  it("copies the Power access URL with the key the file holds, not the one this window made when another window's key replaced it", async () => {
    h.ensuredKey = "key-this-window-made";
    const { chat } = make();

    const url = await chat.copyPowerAccessUrl();

    const key = readAccessKey(agentDir);
    expect(key).not.toBe("key-this-window-made");
    expect(url).toBe(`http://127.0.0.1:4321/#k=${key}`);
  });

  it("offers no Power access URL while the setting is off", async () => {
    h.setting = false;
    const { chat } = make();

    expect(await chat.copyPowerAccessUrl()).toBeUndefined();
    expect(h.warn.mock.calls[0]![0]).toContain(POWER_ENABLED_SETTING);
    expect(h.clipboard).not.toHaveBeenCalled();
  });

  it("makes the access key again only after the user confirms", async () => {
    const before = ensureAccessKey(agentDir);
    const { chat, server } = make();
    await chat.open({ open: false });

    await chat.resetPowerAccess();
    expect(readAccessKey(agentDir)).toBe(before);
    expect(server.checkAccess).not.toHaveBeenCalled();

    h.confirm = "Reset";
    await chat.resetPowerAccess();
    expect(readAccessKey(agentDir)).not.toBe(before);
    expect(server.checkAccess).toHaveBeenCalledTimes(1);
  });

  it("opens the Caddyfile of the settings as they are now in a new editor", async () => {
    h.portRange = "9001-9002";
    h.proxyOrigins = ["https://pc.example", "not an origin"];
    const { chat } = make();

    await chat.createCaddyfile();

    const doc = h.openTextDocument.mock.calls[0]![0];
    expect(doc.content).toBe(
      buildCaddyfile({
        power: { origins: ["https://pc.example"], portBase: 9001, portCount: 2 },
        restricted: undefined,
      }),
    );
    expect(h.showTextDocument).toHaveBeenCalledWith(doc);
  });

  it("makes no Caddyfile, and says why, without an origin or with a range past 65535", async () => {
    const { chat } = make();

    await chat.createCaddyfile();
    h.proxyOrigins = ["https://pc.example"];
    h.portRange = "65530-65539";
    await chat.createCaddyfile();

    expect(h.openTextDocument).not.toHaveBeenCalled();
    expect(h.warn.mock.calls.some(([m]) => String(m).includes(POWER_ORIGINS_SETTING))).toBe(true);
    expect(h.error.mock.calls.some(([m]) => /port/i.test(String(m)))).toBe(true);
  });

  it("names the settings it reports by their full keys, which the manifest declares", () => {
    const manifest = fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"),
      "utf-8",
    );
    for (const key of [POWER_PORT_RANGE_SETTING, POWER_ORIGINS_SETTING, CADDY_DIR_SETTING]) {
      expect(key.startsWith("pi.browserAccess.")).toBe(true);
      expect(manifest).toContain(`"${key}"`);
    }
  });
});

describe("the generated Caddyfile in the Caddy directory", () => {
  const generated = () => path.join(agentDir, "caddy", "Caddyfile.generated");
  const settingsChange = (...keys: string[]) => {
    for (const listener of h.configListeners) {
      listener({ affectsConfiguration: (key: string) => keys.includes(key) });
    }
  };
  const infoTexts = () => h.info.mock.calls.map(([m]) => String(m));
  const warnTexts = () => h.warn.mock.calls.map(([m]) => String(m));
  const caddyDir = () => path.join(agentDir, "caddy");
  const authFile = () => path.join(caddyDir(), "restricted-auth.caddy");
  const read = () => fs.readFileSync(generated(), "utf-8");
  const bodyOf = (text: string) => text.slice(text.indexOf("\n") + 1);
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("is written at start from the range and the origins, and said where", () => {
    h.portRange = "9001-9002";
    h.proxyOrigins = ["https://pc.example"];

    make();

    expect(bodyOf(read())).toBe(
      buildCaddyfile({
        power: { origins: ["https://pc.example"], portBase: 9001, portCount: 2 },
        restricted: undefined,
      }),
    );
    expect(readCaddyfileWriter(read())).toEqual({
      inputs: expect.stringMatching(/^[0-9a-f]{64}$/),
      editor: h.appName,
      settingsFile: "",
    });
    expect(fs.existsSync(frontSecretFileOf(agentDir))).toBe(false);
    expect(fs.existsSync(authFile())).toBe(false);
    expect(
      infoTexts().some((m) => m.includes(generated()) && m.includes("/skill:pi-studio-caddy")),
    ).toBe(true);
  });

  it("is written while Power access is off, whenever an origin is set", () => {
    h.setting = false;
    h.proxyOrigins = ["https://pc.example"];

    make();

    expect(fs.existsSync(generated())).toBe(true);
  });

  it("records the editor and the settings file of the window that wrote it", () => {
    h.proxyOrigins = ["https://pc.example"];

    make({ writer: { editor: "Cursor", settingsFile: "/profiles/a/settings.json" } });

    expect(readCaddyfileWriter(read())).toMatchObject({
      editor: "Cursor",
      settingsFile: "/profiles/a/settings.json",
    });
  });

  it("is not written, and nothing is said, without an origin or in a remote window", () => {
    make();
    h.proxyOrigins = ["https://pc.example"];
    h.remoteName = "ssh-remote";
    make();

    expect(fs.existsSync(generated())).toBe(false);
    expect(h.info).not.toHaveBeenCalled();
    expect(h.warn).not.toHaveBeenCalled();
  });

  it("is left as it is, and nothing is said, when a window starts with the same settings", () => {
    h.proxyOrigins = ["https://pc.example"];
    make();
    const before = fs.statSync(generated()).mtimeMs;
    h.info.mockClear();

    make();

    expect(fs.statSync(generated()).mtimeMs).toBe(before);
    expect(h.info).not.toHaveBeenCalled();
  });

  it("is written again when a setting it copies changes, with a word that a running Caddy has to be restarted", () => {
    h.proxyOrigins = ["https://pc.example"];
    make();
    h.info.mockClear();

    h.proxyOrigins = ["https://pc.example", "https://10.8.0.4"];
    settingsChange(POWER_ORIGINS_SETTING);

    expect(fs.readFileSync(generated(), "utf-8")).toContain("https://10.8.0.4 {");
    const updated = infoTexts().find((m) => m.startsWith(`Updated ${generated()}`));
    expect(updated).toContain("restart");
    expect(updated).toContain("/skill:pi-studio-caddy");
  });

  it("is not written again for a change of the Power access switch or another setting", () => {
    h.proxyOrigins = ["https://pc.example"];
    make();
    fs.writeFileSync(generated(), "left alone", "utf-8");

    settingsChange(POWER_ENABLED_SETTING, "pi.roleMode.enabled");

    expect(fs.readFileSync(generated(), "utf-8")).toBe("left alone");
  });

  it("goes to the directory the setting names instead of the agent dir's caddy", () => {
    const dir = path.join(agentDir, "elsewhere");
    h.proxyOrigins = ["https://pc.example"];
    h.caddyDir = dir;

    make();

    expect(fs.existsSync(path.join(dir, "Caddyfile.generated"))).toBe(true);
    expect(fs.existsSync(generated())).toBe(false);
  });

  it("is not written, and the setting is named, when the Caddy directory is a relative path", () => {
    h.proxyOrigins = ["https://pc.example"];
    h.caddyDir = "caddy-here";

    make();

    expect(fs.existsSync(generated())).toBe(false);
    expect(h.warn.mock.calls.some(([m]) => String(m).includes(CADDY_DIR_SETTING))).toBe(true);
  });

  it("is written by the create command too, which says when it is up to date", async () => {
    h.proxyOrigins = ["https://pc.example"];
    const { chat } = make();
    fs.rmSync(generated());
    h.info.mockClear();

    await chat.createCaddyfile();
    await chat.createCaddyfile();

    expect(fs.existsSync(generated())).toBe(true);
    expect(h.openTextDocument).toHaveBeenCalledTimes(2);
    expect(infoTexts()[0]).toContain(`Wrote the Caddyfile for Browser Access to ${generated()}`);
    expect(infoTexts()[1]).toContain("is up to date");
  });

  it("gives the skill its setup only while the settings make a Caddyfile", () => {
    const { chat } = make();
    expect(chat.caddySetup()).toBeUndefined();

    h.proxyOrigins = ["https://pc.example"];
    expect(chat.caddySetup()).toEqual({
      dir: caddyDir(),
      generatedFile: generated(),
      authFile: authFile(),
      power: { origins: ["https://pc.example"], portBase: 8101, portCount: 20 },
      restricted: undefined,
    });

    h.caddyDir = "relative";
    expect(chat.caddySetup()).toBeUndefined();
  });

  it("gives the skill both entries, and only the members' alone when the admin has no origin", () => {
    const { chat } = make();
    h.proxyOrigins = ["https://pc.example:8443"];
    h.restrictedOrigins = ["https://pc.example:8444"];
    h.restrictedPortRange = "9001-9005";

    expect(chat.caddySetup()).toEqual({
      dir: caddyDir(),
      generatedFile: generated(),
      authFile: authFile(),
      power: { origins: ["https://pc.example:8443"], portBase: 8101, portCount: 20 },
      restricted: { origins: ["https://pc.example:8444"], portBase: 9001, portCount: 5 },
    });

    h.proxyOrigins = undefined;
    const setup = chat.caddySetup();
    expect(setup?.power).toBeUndefined();
    expect(setup?.restricted).toEqual({
      origins: ["https://pc.example:8444"],
      portBase: 9001,
      portCount: 5,
    });
  });

  it("gives the skill nothing while the ports of the two entries conflict", () => {
    const { chat } = make();
    h.proxyOrigins = ["https://a.example:8443"];
    h.restrictedOrigins = ["https://b.example:8443"];

    expect(chat.caddySetup()).toBeUndefined();
  });

  describe("with an origin for the members' entry", () => {
    beforeEach(() => {
      h.restrictedOrigins = ["https://pc.example:8444"];
    });

    it("makes the front secret and the template of the authentication file, and the file holds the secret", () => {
      expect(readFrontSecret(agentDir)).toBeUndefined();

      make();

      const secret = readFrontSecret(agentDir);
      expect(secret).toBeDefined();
      expect(fs.existsSync(frontSecretFileOf(agentDir))).toBe(true);
      expect(fs.readFileSync(authFile(), "utf-8")).toBe(authFileTemplate());
      expect(read()).toContain(`header_up X-Pi-Front "${secret}"`);
      expect(
        infoTexts().some((m) => m.includes(authFile()) && m.includes("nobody")),
        "the template that lets nobody in is told about",
      ).toBe(true);
    });

    it("is made from the secret that is there, and a second window changes neither file", () => {
      make();
      fs.writeFileSync(authFile(), "basic_auth {\n}\n", "utf-8");
      const secret = readFrontSecret(agentDir);
      const before = fs.statSync(generated()).mtimeMs;
      const text = read();
      h.info.mockClear();

      make();

      expect(readFrontSecret(agentDir)).toBe(secret);
      expect(read()).toBe(text);
      expect(fs.statSync(generated()).mtimeMs).toBe(before);
      expect(fs.readFileSync(authFile(), "utf-8")).toBe("basic_auth {\n}\n");
      expect(h.info).not.toHaveBeenCalled();
    });

    it("opens a copy without the secret, while the file keeps it", async () => {
      const { chat } = make();
      const secret = readFrontSecret(agentDir)!;

      await chat.createCaddyfile();

      const doc = h.openTextDocument.mock.calls[0]![0];
      expect(read()).toContain(secret);
      expect(doc.content).not.toContain(secret);
      expect(doc.content).toContain("(hidden)");
      expect(doc.content.replaceAll("(hidden)", secret)).toBe(bodyOf(read()));
      expect(h.showTextDocument).toHaveBeenCalledWith(doc);
    });

    it("has a site for the members' entry alone when the admin has no origin", () => {
      make();

      const text = read();
      expect(text).toMatch(/^https:\/\/pc\.example:8444 \{$/m);
      expect(text).toContain("pi.browserAccess.power.origins = (none)");
      expect(text).toContain("/p/8201/");
      expect(text).not.toContain("/p/8101/");
    });

    it("is written again when the members' origins or range change", () => {
      h.proxyOrigins = ["https://pc.example:8443"];
      make();

      h.restrictedOrigins = ["https://pc.example:8444", "https://10.8.0.4:8445"];
      settingsChange(RESTRICTED_ORIGINS_SETTING);
      expect(read()).toMatch(/^https:\/\/10\.8\.0\.4:8445 \{$/m);

      h.restrictedPortRange = "9001-9002";
      settingsChange(RESTRICTED_PORT_RANGE_SETTING);
      expect(read()).toContain("/p/9001/");
      expect(read()).not.toContain("/p/8201/");
    });

    it("leaves out the entries that are not origins, and says once which", () => {
      h.restrictedOrigins = ["https://pc.example:8444", "https://pc.example:8444/x", 5];

      make();
      settingsChange(RESTRICTED_ORIGINS_SETTING);

      const warnings = warnTexts().filter((m) => m.includes(RESTRICTED_ORIGINS_SETTING));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("https://pc.example:8444/x");
      expect(read()).toMatch(/^https:\/\/pc\.example:8444 \{$/m);
      expect(read()).not.toContain(":8444/x");
    });

    it("is not written, and the members' range is named, when its range is bad", () => {
      h.restrictedPortRange = "8220-8201";

      make();

      expect(fs.existsSync(generated())).toBe(false);
      expect(fs.existsSync(frontSecretFileOf(agentDir))).toBe(false);
      expect(warnTexts().some((m) => m.includes(RESTRICTED_PORT_RANGE_SETTING))).toBe(true);
    });
  });

  it("is written for the admin's entry although the members' range is bad while the members have no origin", () => {
    h.proxyOrigins = ["https://pc.example"];
    h.restrictedPortRange = "not a range";

    make();

    expect(fs.existsSync(generated())).toBe(true);
    expect(warnTexts().some((m) => m.includes(RESTRICTED_PORT_RANGE_SETTING))).toBe(false);
  });

  describe("when the ports of the two entries conflict", () => {
    it.each([
      [
        "the two origins share a port",
        () => {
          h.proxyOrigins = ["https://a.example:8443"];
          h.restrictedOrigins = ["https://b.example:8443"];
        },
        "both use port 8443",
      ],
      [
        "the two ranges overlap",
        () => {
          h.proxyOrigins = ["https://a.example:8443"];
          h.restrictedOrigins = ["https://b.example:8444"];
          h.restrictedPortRange = "8110-8130";
        },
        "overlap",
      ],
      [
        "an origin port is inside a range",
        () => {
          h.proxyOrigins = ["https://a.example:8443"];
          h.restrictedOrigins = ["https://b.example:8105"];
        },
        "port 8105",
      ],
    ])(
      "writes nothing, warns once and starts no server when %s",
      async (_label, arrange, wording) => {
        arrange();

        const { chat, startServer } = make();
        settingsChange(POWER_ORIGINS_SETTING);
        await flush();

        expect(fs.existsSync(caddyDir())).toBe(false);
        expect(fs.existsSync(frontSecretFileOf(agentDir))).toBe(false);
        expect(warnTexts().filter((m) => m.includes(wording))).toHaveLength(1);
        expect(startServer).not.toHaveBeenCalled();
        expect(chat.caddySetup()).toBeUndefined();
        expect(await chat.open({ open: false })).toBeUndefined();
        expect(startServer).not.toHaveBeenCalled();
        expect(h.error.mock.calls.some(([m]) => String(m).includes(wording))).toBe(true);
      },
    );

    it("refuses the create command too, saying why, and opens nothing", async () => {
      h.proxyOrigins = ["https://a.example:8443"];
      h.restrictedOrigins = ["https://b.example:8443"];
      const { chat } = make();

      await chat.createCaddyfile();

      expect(h.openTextDocument).not.toHaveBeenCalled();
      expect(fs.existsSync(caddyDir())).toBe(false);
      expect(h.error.mock.calls.some(([m]) => String(m).includes("both use port 8443"))).toBe(true);
    });
  });

  describe("a file another editor wrote from other settings", () => {
    const OTHER = {
      inputs: "other-inputs",
      editor: "Cursor",
      settingsFile: "/profiles/other/settings.json",
    };
    const MINE = { editor: "VSCodium", settingsFile: "/profiles/mine/settings.json" };
    const planted = (): string => {
      writeGeneratedCaddyfile(caddyDir(), "# planted\n", OTHER);
      return read();
    };
    const heldWarnings = () => warnTexts().filter((m) => m.includes("Did not write"));

    beforeEach(() => {
      h.proxyOrigins = ["https://pc.example"];
    });

    it("is held at start: not written over, and a warning names the other editor and its settings file", () => {
      const before = planted();

      make({ writer: MINE });

      expect(read()).toBe(before);
      const warnings = heldWarnings();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(generated());
      expect(warnings[0]).toContain(OTHER.editor);
      expect(warnings[0]).toContain(OTHER.settingsFile);
      expect(infoTexts().some((m) => m.includes(generated()))).toBe(false);
    });

    it("is held at a setting change too, and said once however often the settings change", () => {
      const before = planted();
      make({ writer: MINE });

      settingsChange(POWER_ORIGINS_SETTING);
      settingsChange(POWER_ORIGINS_SETTING);

      expect(read()).toBe(before);
      expect(heldWarnings()).toHaveLength(1);
    });

    it("is written over by Create Caddyfile, with this window's record", async () => {
      planted();
      const { chat } = make({ writer: MINE });
      h.warn.mockClear();
      h.info.mockClear();

      await chat.createCaddyfile();

      expect(readCaddyfileWriter(read())).toMatchObject(MINE);
      expect(read()).toMatch(/^https:\/\/pc\.example \{$/m);
      expect(heldWarnings()).toEqual([]);
      expect(infoTexts().some((m) => m.startsWith(`Updated ${generated()}`))).toBe(true);
    });

    it("is written over without asking when the same editor and settings file wrote it", () => {
      writeGeneratedCaddyfile(caddyDir(), "# planted\n", { inputs: "old", ...MINE });

      make({ writer: MINE });

      expect(readCaddyfileWriter(read())).toMatchObject(MINE);
      expect(read()).toMatch(/^https:\/\/pc\.example \{$/m);
      expect(heldWarnings()).toEqual([]);
    });
  });
});

describe("revealing Caddy's root certificate", () => {
  const caddyDir = () => path.join(agentDir, "caddy");
  const certFile = () => path.join(caddyDir(), "data", "pki", "authorities", "local", "root.crt");
  const putCertificate = () => {
    fs.mkdirSync(path.dirname(certFile()), { recursive: true });
    fs.writeFileSync(certFile(), "a certificate", "utf-8");
  };
  const texts = (fn: { mock: { calls: unknown[][] } }) => fn.mock.calls.map(([m]) => String(m));
  const revealed = () =>
    h.executeCommand.mock.calls.filter(([id]) => id === "revealFileInOS").map(([, uri]) => uri);

  it("shows the file where Caddy made it, not a copy, and says to give a device only that file", async () => {
    putCertificate();
    const { chat } = make();

    await chat.revealCaddyRootCertificateCommand();

    expect(revealed()).toEqual([{ fsPath: certFile() }]);
    const told = texts(h.info);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(certFile());
    expect(told[0]).toContain("Put only root.crt on a device");
    expect(told[0]).toContain("Never hand root.key or intermediate.key");
    expect(h.warn).not.toHaveBeenCalled();
    expect(fs.readdirSync(caddyDir())).toEqual(["data"]);
  });

  it("works with no origin and Power access off, as the Caddy directory is all it needs", async () => {
    h.setting = false;
    putCertificate();
    const { chat } = make();

    expect(chat.caddySetup()).toBeUndefined();
    expect(await chat.revealCaddyRootCertificate()).toEqual({ kind: "found", file: certFile() });
    expect(revealed()).toEqual([{ fsPath: certFile() }]);
  });

  it("follows the Caddy directory setting", async () => {
    const elsewhere = path.join(agentDir, "elsewhere");
    h.caddyDir = elsewhere;
    const file = path.join(elsewhere, "data", "pki", "authorities", "local", "root.crt");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "a certificate", "utf-8");
    const { chat } = make();

    expect(await chat.revealCaddyRootCertificate()).toEqual({ kind: "found", file });
    expect(revealed()).toEqual([{ fsPath: file }]);
  });

  it("shows nothing while Caddy has made no certificate, and says how to start Caddy", async () => {
    putCertificate();
    fs.rmSync(certFile());
    const { chat } = make();

    await chat.revealCaddyRootCertificateCommand();

    expect(revealed()).toEqual([]);
    expect(h.info).not.toHaveBeenCalled();
    const told = texts(h.warn);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain(`${certFile()} does not exist yet`);
    expect(told[0]).toContain("/skill:pi-studio-caddy");
  });

  it("shows nothing, and says why, when the place is a directory", async () => {
    fs.mkdirSync(certFile(), { recursive: true });
    const { chat } = make();

    await chat.revealCaddyRootCertificateCommand();

    expect(revealed()).toEqual([]);
    expect(texts(h.error)[0]).toContain(certFile());
  });

  it("says why when VS Code cannot show the file", async () => {
    putCertificate();
    const { chat } = make();
    h.executeCommand.mockRejectedValueOnce(new Error("no file manager"));

    await chat.revealCaddyRootCertificateCommand();

    expect(texts(h.error)[0]).toContain("no file manager");
    expect(h.info).not.toHaveBeenCalled();
  });

  it("refuses in a remote window, and when the Caddy directory is not an absolute path", async () => {
    putCertificate();
    const { chat } = make();

    h.remoteName = "ssh-remote";
    await chat.revealCaddyRootCertificateCommand();
    h.remoteName = undefined;
    h.caddyDir = "relative/caddy";
    await chat.revealCaddyRootCertificateCommand();

    expect(revealed()).toEqual([]);
    expect(texts(h.warn)[0]).toContain("remote window");
    expect(texts(h.error)[0]).toContain(CADDY_DIR_SETTING);
  });
});

describe("the Browser Access context key", () => {
  const contextCalls = () =>
    h.executeCommand.mock.calls.filter(
      ([command, key]) =>
        command === "setContext" && key === "pi-studio.browserAccess.powerEnabled",
    );

  it.each([
    [true, true],
    [false, false],
  ])("sets the context key to the switch (%s) at start", (setting, expected) => {
    h.setting = setting;
    make();

    expect(contextCalls().at(-1)![2]).toBe(expected);
  });

  it("sets the context key again when the switch changes", () => {
    h.setting = false;
    make();
    h.setting = true;

    for (const listener of h.configListeners) {
      listener({ affectsConfiguration: (key) => key === POWER_ENABLED_SETTING });
    }

    expect(contextCalls().map(([, , value]) => value)).toEqual([false, true]);
  });

  it("is off, and sets the context key to false, when the switch is not set", () => {
    h.setting = undefined;
    make();

    expect(contextCalls().at(-1)![2]).toBe(false);
  });

  it("says nothing at start", () => {
    make();

    expect(h.info).not.toHaveBeenCalled();
  });
});
