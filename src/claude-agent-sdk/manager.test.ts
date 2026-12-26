import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerPlatform, type NotifyLevel, type Platform } from "../core/platform.ts";
import { type CliVersionResult } from "./cli-version.ts";
import {
  ClaudeAgentSdkManager,
  CLAUDE_AGENT_SDK_CHANNEL,
  hasStoredVersion,
  readClaudeAgentSdkSettings,
  SDK_STATE_FILE,
  type ClaudeAgentSdkManagerOptions,
} from "./manager.ts";
import { pinFor, serve, startRegistry, type RegistryFixture } from "./registry-fixture.ts";
import {
  claudeAgentSdkReady,
  claudeAgentSdkSource,
  publishClaudeAgentSdkReady,
  registerClaudeAgentSdkHost,
  SDK_UNAVAILABLE_CODE,
} from "./source.ts";
import { SDK_MARKER_FILE } from "./store.ts";
import type { ClaudeAgentSdkSource } from "@gigamori/pi-claude-agent-sdk";
import { file, tarball } from "./tar-fixture.ts";

const made: string[] = [];
const servers: RegistryFixture[] = [];
const managers: ClaudeAgentSdkManager[] = [];

interface Settings {
  enabled: boolean;
  autoDownload: boolean;
  path: string;
  registry: string | undefined;
}

const settings: Settings = {
  enabled: true,
  autoDownload: true,
  path: "",
  registry: undefined,
};

const notify = vi.fn<(level: NotifyLevel, message: string) => void>();
const ask =
  vi.fn<
    (
      level: NotifyLevel,
      message: string,
      options: { modal: boolean },
      items: readonly string[],
    ) => Promise<string | undefined>
  >();
const setStatusMessage = vi.fn<(text: string, timeoutMs: number) => void>();

function fakePlatform(): Platform {
  return {
    config: {
      getConfiguration: () => ({
        get: <T>(key: string): T | undefined => {
          switch (key) {
            case "claudeAgentSdk.enabled":
              return settings.enabled as T;
            case "claudeAgentSdk.autoDownload":
              return settings.autoDownload as T;
            case "claudeAgentSdk.path":
              return settings.path as T;
            case "claudeAgentSdk.registry":
              return settings.registry as T | undefined;
            default:
              return undefined;
          }
        },
      }),
    },
    workspace: { folders: () => [], readFile: async () => new Uint8Array() },
    ui: {
      notify,
      ask,
      setStatusMessage,
      withProgress: (_title, task) => task(new AbortController().signal),
      showSaveDialog: async () => undefined,
    },
    env: {
      clipboardWrite: async () => {},
      openExternal: async () => {},
      extensionPath: "/ext",
      globalStoragePath: "/storage",
    },
    commands: { execute: async () => undefined },
  };
}

beforeEach(() => {
  settings.enabled = true;
  settings.autoDownload = true;
  settings.path = "";
  settings.registry = undefined;
  notify.mockReset();
  ask.mockReset();
  ask.mockResolvedValue(undefined);
  setStatusMessage.mockReset();
  registerPlatform(fakePlatform());
});

afterEach(async () => {
  for (const manager of managers.splice(0)) manager.dispose();
  for (const server of servers.splice(0)) await server.close();
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  registerClaudeAgentSdkHost(undefined);
  publishClaudeAgentSdkReady(undefined);
});

const sdkPackage = (claudeCodeVersion = "2.1.354") =>
  tarball([
    file(
      "package/package.json",
      JSON.stringify({
        name: "@anthropic-ai/claude-agent-sdk",
        version: "1.2.3",
        claudeCodeVersion,
      }),
    ),
    file(
      "package/sdk.mjs",
      "export const query = () => 'q';\nexport const createSdkMcpServer = () => 's';\n",
    ),
  ]);

const good = sdkPackage();
const pin = pinFor(good);
const fakeSdk = { query: () => "q", createSdkMcpServer: () => "s" };
const fast = { retries: { retries: 3, minTimeout: 10, maxTimeout: 20 } };

async function registry(handler: Parameters<typeof startRegistry>[0]): Promise<RegistryFixture> {
  const started = await startRegistry(handler);
  servers.push(started);
  return started;
}

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-manager-"));
  made.push(dir);
  return dir;
}

function makeManager(
  over: Partial<ClaudeAgentSdkManagerOptions> = {},
  where = { base: tempDir() },
): {
  manager: ClaudeAgentSdkManager;
  lines: string[];
  show: ReturnType<typeof vi.fn>;
  storeRoot: string;
  extensionPath: string;
  handOvers: ClaudeAgentSdkSource[];
} {
  const lines: string[] = [];
  const show = vi.fn();
  const handOvers: ClaudeAgentSdkSource[] = [];
  const storeRoot = path.join(where.base, "storage", "claude-agent-sdk");
  const extensionPath = path.join(where.base, "ext");
  const manager = new ClaudeAgentSdkManager({
    pin,
    extensionPath,
    storeRoot,
    output: { appendLine: (line) => lines.push(line), show },
    env: {},
    installLock: fast,
    importModule: async () => fakeSdk,
    probeCli: async () => ({ kind: "unknown", reason: "not probed" }),
    now: () => new Date("2026-12-23T00:00:00.000Z"),
    handOverSource: (source) => handOvers.push(source),
    ...over,
  });
  managers.push(manager);
  return { manager, lines, show, storeRoot, extensionPath, handOvers };
}

async function okRegistry(): Promise<RegistryFixture> {
  return registry(serve(good));
}

function pointAt(server: RegistryFixture): void {
  settings.registry = server.origin;
}

function writeSdkDir(dir: string, version = "1.2.3", marker = false): string {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: "@anthropic-ai/claude-agent-sdk",
      version,
      claudeCodeVersion: "2.1.354",
    }),
  );
  fs.writeFileSync(path.join(dir, "sdk.mjs"), "export const query = () => 'q';\n");
  if (marker) {
    fs.writeFileSync(
      path.join(dir, SDK_MARKER_FILE),
      JSON.stringify({
        version,
        integrity: pin.integrity,
        files: 2,
        extractedAt: "2026-12-23T00:00:00.000Z",
      }),
    );
  }
  return dir;
}

async function rejection(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as Error & { code?: string };
  }
  throw new Error("expected a rejection");
}

describe("the Output channel and the settings", () => {
  it("is named like the other Pi channels", () => {
    expect(CLAUDE_AGENT_SDK_CHANNEL).toBe("Pi: Claude Agent SDK");
  });

  it("reads the four settings with the defaults of the manifest", () => {
    settings.enabled = undefined as unknown as boolean;
    settings.autoDownload = undefined as unknown as boolean;
    settings.path = undefined as unknown as string;
    expect(readClaudeAgentSdkSettings()).toEqual({
      enabled: false,
      autoDownload: true,
      path: "",
      registry: "https://registry.npmjs.org",
    });
  });

  it("takes a blank registry as the default and trims a set one", () => {
    settings.registry = "   ";
    expect(readClaudeAgentSdkSettings().registry).toBe("https://registry.npmjs.org");
    settings.registry = " https://mirror.example/npm ";
    expect(readClaudeAgentSdkSettings().registry).toBe("https://mirror.example/npm");
  });
});

describe("a download in the background", () => {
  it("starts at once, tells the user once, and ends ready with the pinned SDK in the store", async () => {
    const server = await okRegistry();
    pointAt(server);
    const { manager, storeRoot, lines } = makeManager();
    expect(manager.state).toEqual({ kind: "absent" });

    const started = manager.start();
    expect(manager.state).toEqual({ kind: "fetching" });
    await started;
    await manager.idle();

    expect(server.hits).toEqual(["/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-1.2.3.tgz"]);
    expect(manager.state).toEqual({
      kind: "ready",
      dir: path.join(storeRoot, "1.2.3"),
      version: "1.2.3",
      origin: "storage",
    });
    expect(fs.existsSync(path.join(storeRoot, "1.2.3", SDK_MARKER_FILE))).toBe(true);
    expect(claudeAgentSdkReady()).toEqual({ dir: path.join(storeRoot, "1.2.3"), version: "1.2.3" });
    expect(notify).toHaveBeenCalledTimes(1);
    const [level, message] = notify.mock.calls[0]!;
    expect(level).toBe("info");
    expect(message).toContain("1.2.3");
    expect(message).toContain("127.0.0.1");
    expect(message).toContain("SHA-512");
    expect(message).toContain("pi.claudeAgentSdk.autoDownload");
    expect(ask).not.toHaveBeenCalled();
    expect(setStatusMessage).not.toHaveBeenCalled();
    expect(lines.some((line) => /sha512 matches the pin/.test(line))).toBe(true);
    expect(lines.every((line) => line.startsWith("2026-12-23T00:00:00.000Z "))).toBe(true);
  });

  it("shows an update as a status bar message only, and removes the older version", async () => {
    const server = await okRegistry();
    pointAt(server);
    const { manager, storeRoot } = makeManager();
    writeSdkDir(path.join(storeRoot, "1.2.2"), "1.2.2", true);
    expect(hasStoredVersion(storeRoot)).toBe(true);

    await manager.start();
    await manager.idle();

    expect(manager.state.kind).toBe("ready");
    expect(notify).not.toHaveBeenCalled();
    expect(setStatusMessage).toHaveBeenCalledTimes(1);
    expect(setStatusMessage.mock.calls[0]![0]).toMatch(/updating the Claude Agent SDK to 1\.2\.3/);
    expect(fs.readdirSync(storeRoot).sort()).toEqual(["1.2.3"]);
  });

  it("does not count a directory without its marker as a stored version", () => {
    const { storeRoot } = makeManager();
    writeSdkDir(path.join(storeRoot, "1.2.2"), "1.2.2", false);
    expect(hasStoredVersion(storeRoot)).toBe(false);
    expect(hasStoredVersion(path.join(storeRoot, "missing"))).toBe(false);
  });

  it("answers a request while it downloads at once, and a request that waits when it is done", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const server = await registry((req, res, hit) => {
      void gate.then(() => serve(good)(req, res, hit));
    });
    pointAt(server);
    const { manager } = makeManager();
    void manager.start();

    const early = await rejection(manager.load());
    expect(early.code).toBe(SDK_UNAVAILABLE_CODE);
    expect(early.message).toMatch(/downloading the Claude Agent SDK 1\.2\.3/);
    expect(early.message).toMatch(/Send the message again/);

    const waiting = manager.load({ wait: true });
    release();
    const loaded = await waiting;
    expect(loaded.packageDir).toBe((manager.state as { dir: string }).dir);
    expect(loaded.sdk).toEqual(fakeSdk);
    expect(server.hits).toHaveLength(1);
  });

  it("starts a download itself when a request finds none under way and nothing stops it", async () => {
    const server = await okRegistry();
    pointAt(server);
    const { manager } = makeManager();
    const first = await rejection(manager.load());
    expect(first.code).toBe(SDK_UNAVAILABLE_CODE);
    expect(first.message).toMatch(/downloading/);
    await manager.idle();
    expect(manager.state.kind).toBe("ready");
    expect(server.hits).toHaveLength(1);
    const loaded = await manager.load();
    expect(loaded.sdk).toEqual(fakeSdk);
  });

  it("waits for the download when the first request asks to wait", async () => {
    const server = await okRegistry();
    pointAt(server);
    const { manager } = makeManager();
    const loaded = await manager.load({ wait: true });
    expect(loaded.sdk).toEqual(fakeSdk);
    expect(server.hits).toHaveLength(1);
  });

  it("imports the SDK once and reuses it", async () => {
    const server = await okRegistry();
    pointAt(server);
    const importModule = vi.fn(async () => fakeSdk);
    const { manager } = makeManager({ importModule });
    await manager.load({ wait: true });
    await manager.load();
    await manager.load({ wait: true });
    expect(importModule).toHaveBeenCalledTimes(1);
  });

  it("version of the source is the pin's, before anything is loaded", () => {
    const { manager } = makeManager();
    expect(manager.source.version).toBe("1.2.3");
  });
});

describe("a download that must not happen", () => {
  it("PI_OFFLINE: no request reaches the registry and the state says why", async () => {
    const server = await okRegistry();
    pointAt(server);
    const { manager, lines } = makeManager({ env: { PI_OFFLINE: "1" } });
    await manager.start();
    await manager.idle();
    expect(server.hits).toHaveLength(0);
    expect(manager.state).toEqual({ kind: "absent", reason: "offline" });
    expect(lines.join("\n")).toMatch(/not downloading: PI_OFFLINE is set/);
    const error = await rejection(manager.load({ wait: true }));
    expect(error.code).toBe(SDK_UNAVAILABLE_CODE);
    expect(error.message).toMatch(/PI_OFFLINE is set/);
    expect(error.message).toMatch(/pi\.claudeAgentSdk\.path/);
    expect(server.hits).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });

  it("PI_OFFLINE: the same setup without it sends one request and ends ready", async () => {
    const server = await okRegistry();
    pointAt(server);
    const { manager } = makeManager({ env: {} });
    await manager.start();
    await manager.idle();
    expect(server.hits).toHaveLength(1);
    expect(manager.state.kind).toBe("ready");
  });

  it.each(["0", "", "false"])("PI_OFFLINE=%j counts as offline", async (value) => {
    const server = await okRegistry();
    pointAt(server);
    const { manager } = makeManager({ env: { PI_OFFLINE: value } });
    await manager.start();
    expect(server.hits).toHaveLength(0);
    expect(manager.state).toEqual({ kind: "absent", reason: "offline" });
  });

  it("autoDownload off: no request reaches the registry and the state says why", async () => {
    const server = await okRegistry();
    pointAt(server);
    settings.autoDownload = false;
    const { manager } = makeManager();
    await manager.start();
    await manager.idle();
    expect(server.hits).toHaveLength(0);
    expect(manager.state).toEqual({ kind: "absent", reason: "autoDownload-off" });
    const error = await rejection(manager.load({ wait: true }));
    expect(error.code).toBe(SDK_UNAVAILABLE_CODE);
    expect(error.message).toMatch(/pi\.claudeAgentSdk\.autoDownload is off/);
    expect(error.message).toMatch(/Reload Extensions & Settings/);
    expect(server.hits).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
  });

  it("autoDownload: the same setup with it on sends one request and ends ready", async () => {
    const server = await okRegistry();
    pointAt(server);
    settings.autoDownload = true;
    const { manager } = makeManager();
    await manager.start();
    await manager.idle();
    expect(server.hits).toHaveLength(1);
    expect(manager.state.kind).toBe("ready");
  });

  it("the next request after the download was switched on starts it, without a reload", async () => {
    const server = await okRegistry();
    pointAt(server);
    settings.autoDownload = false;
    const { manager } = makeManager();
    await manager.start();
    const stopped = await rejection(manager.load());
    expect(stopped.message).toMatch(/autoDownload is off/);
    expect(server.hits).toHaveLength(0);

    settings.autoDownload = true;
    const started = await rejection(manager.load());
    expect(started.message).toMatch(/downloading/);
    await manager.idle();
    expect(server.hits).toHaveLength(1);
    expect(manager.state.kind).toBe("ready");
  });

  it("the next request after a path was set uses it, without a reload", async () => {
    const server = await okRegistry();
    pointAt(server);
    settings.autoDownload = false;
    const where = tempDir();
    const { manager } = makeManager({}, { base: where });
    await manager.start();
    expect((await rejection(manager.load())).message).toMatch(/autoDownload is off/);
    settings.path = writeSdkDir(path.join(where, "by-hand"));
    const loaded = await manager.load();
    expect(loaded.packageDir).toBe(settings.path);
    expect(server.hits).toHaveLength(0);
  });

  it("neither setting stops an SDK that is already on the machine", async () => {
    const server = await okRegistry();
    pointAt(server);
    settings.autoDownload = false;
    const { manager, storeRoot } = makeManager({ env: { PI_OFFLINE: "1" } });
    writeSdkDir(path.join(storeRoot, "1.2.3"), "1.2.3", true);
    await manager.start();
    expect(manager.state.kind).toBe("ready");
    expect(server.hits).toHaveLength(0);
    expect((await manager.load()).sdk).toEqual(fakeSdk);
  });

  it("while pi.claudeAgentSdk.enabled is off: no attempt, and a request is refused", async () => {
    const server = await okRegistry();
    pointAt(server);
    settings.enabled = false;
    const { manager } = makeManager();
    await manager.start();
    manager.reloaded();
    manager.reloaded();
    expect(manager.state).toEqual({ kind: "absent" });
    const error = await rejection(manager.load({ wait: true }));
    expect(error.code).toBe(SDK_UNAVAILABLE_CODE);
    expect(error.message).toMatch(/pi\.claudeAgentSdk\.enabled is off/);
    expect(server.hits).toHaveLength(0);
  });
});

describe("failures", () => {
  it("a tampered download: nothing is stored, the state is failed, and the user gets Retry and Show Output", async () => {
    const tampered = Buffer.from(good);
    const at = tampered.length - 20;
    tampered.writeUInt8(tampered.readUInt8(at) ^ 0xff, at);
    const server = await registry(serve(tampered));
    pointAt(server);
    const { manager, storeRoot, lines } = makeManager();
    await manager.start();
    await manager.idle();

    expect(manager.state.kind).toBe("failed");
    expect((manager.state as { failure: string }).failure).toBe("integrity");
    expect(fs.existsSync(path.join(storeRoot, "1.2.3"))).toBe(false);
    expect(fs.readdirSync(storeRoot).filter((name) => name.startsWith(".staging-"))).toEqual([]);
    expect(claudeAgentSdkReady()).toBeUndefined();
    expect(ask).toHaveBeenCalledTimes(1);
    const [level, message, options, items] = ask.mock.calls[0]!;
    expect(level).toBe("warning");
    expect(message).toMatch(/does not match the SHA-512/);
    expect(options).toEqual({ modal: false });
    expect(items).toEqual(["Retry", "Show Output"]);
    expect(lines.some((line) => /failed \(integrity\)/.test(line))).toBe(true);

    const error = await rejection(manager.load({ wait: true }));
    expect(error.code).toBe(SDK_UNAVAILABLE_CODE);
    expect(error.message).toMatch(/does not match the SHA-512/);
    expect(error.message).toMatch(/Run "Pi: Reload Extensions & Settings" to try again/);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("Retry starts another attempt, which can end ready", async () => {
    let serving: Buffer = Buffer.from("not a tarball");
    const server = await registry((req, res, hit) => serve(serving)(req, res, hit));
    pointAt(server);
    ask.mockImplementation(async () => {
      serving = good;
      return "Retry";
    });
    const { manager } = makeManager();
    await manager.start();
    await vi.waitFor(() => expect(manager.state.kind).toBe("ready"));
    expect(server.hits).toHaveLength(2);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("Show Output opens the channel and starts nothing", async () => {
    const server = await registry(serve(Buffer.from("not a tarball")));
    pointAt(server);
    ask.mockResolvedValue("Show Output");
    const { manager, show } = makeManager();
    await manager.start();
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
    expect(show).toHaveBeenCalledWith(true);
    await manager.idle();
    expect(server.hits).toHaveLength(1);
    expect(manager.state.kind).toBe("failed");
  });

  it("an unreachable registry is a network failure", async () => {
    settings.registry = "http://127.0.0.1:1";
    const { manager } = makeManager();
    await manager.start();
    expect(manager.state).toMatchObject({ kind: "failed", failure: "network" });
    expect((manager.state as { message: string }).message).toMatch(
      /Cannot download the Claude Agent SDK 1\.2\.3 from 127\.0\.0\.1:1/,
    );
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("a registry that is not https and not on this machine fails before any request", async () => {
    settings.registry = "http://registry.example.com";
    const { manager } = makeManager({
      fetchImpl: () => {
        throw new Error("no request must be made");
      },
    });
    await manager.start();
    expect(manager.state).toMatchObject({ kind: "failed", failure: "registry" });
    expect((manager.state as { message: string }).message).toMatch(
      /pi\.claudeAgentSdk\.registry cannot be used/,
    );
    expect(notify).not.toHaveBeenCalled();
  });

  it("a registry the other window is busy installing from times out as a lock failure", async () => {
    const server = await okRegistry();
    pointAt(server);
    const { manager, storeRoot } = makeManager();
    fs.mkdirSync(`${storeRoot}.lock`, { recursive: true });
    await manager.start();
    expect(manager.state).toMatchObject({ kind: "failed", failure: "lock" });
    expect(server.hits).toHaveLength(0);
  });

  it("a path setting of another version fails and names the version needed, without any request", async () => {
    const server = await okRegistry();
    pointAt(server);
    const where = tempDir();
    settings.path = writeSdkDir(path.join(where, "by-hand"), "1.2.2");
    const { manager } = makeManager();
    await manager.start();
    expect(server.hits).toHaveLength(0);
    expect(manager.state).toMatchObject({ kind: "failed", failure: "path" });
    const message = (manager.state as { message: string }).message;
    expect(message).toMatch(/pi\.claudeAgentSdk\.path/);
    expect(message).toMatch(/needs 1\.2\.3/);
    expect(ask).toHaveBeenCalledTimes(1);
    const error = await rejection(manager.load({ wait: true }));
    expect(error.code).toBe(SDK_UNAVAILABLE_CODE);
    expect(error.message).toMatch(/needs 1\.2\.3/);
  });

  it("an SDK that fails to import is a failure the user is told about", async () => {
    const server = await okRegistry();
    pointAt(server);
    const { manager } = makeManager({
      importModule: async () => {
        throw new Error("sdk.mjs is damaged");
      },
    });
    const error = await rejection(manager.load({ wait: true }));
    expect(error.code).toBe(SDK_UNAVAILABLE_CODE);
    expect(error.message).toMatch(/Cannot load the Claude Agent SDK 1\.2\.3 .*sdk\.mjs is damaged/);
    expect(manager.state).toMatchObject({ kind: "failed", failure: "load" });
    expect(claudeAgentSdkReady()).toBeUndefined();
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe("where the SDK comes from, in order", () => {
  it("a valid path setting is used and nothing is downloaded, even with a dev copy and a store", async () => {
    const server = await okRegistry();
    pointAt(server);
    const where = tempDir();
    settings.path = writeSdkDir(path.join(where, "by-hand"));
    const made = makeManager({}, { base: where });
    writeSdkDir(
      path.join(made.extensionPath, "dist", "node_modules", "@anthropic-ai", "claude-agent-sdk"),
    );
    writeSdkDir(path.join(made.storeRoot, "1.2.3"), "1.2.3", true);
    await made.manager.start();
    expect(made.manager.state).toMatchObject({ kind: "ready", origin: "path-setting" });
    expect(server.hits).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it("the dev build's copy is used when its version is the pin's", async () => {
    const server = await okRegistry();
    pointAt(server);
    const made = makeManager();
    writeSdkDir(
      path.join(made.extensionPath, "dist", "node_modules", "@anthropic-ai", "claude-agent-sdk"),
    );
    await made.manager.start();
    expect(made.manager.state).toMatchObject({ kind: "ready", origin: "dev-copy" });
    expect(server.hits).toHaveLength(0);
  });

  it("the dev build's copy of another version is passed over and the pinned SDK is downloaded", async () => {
    const server = await okRegistry();
    pointAt(server);
    const made = makeManager();
    writeSdkDir(
      path.join(made.extensionPath, "dist", "node_modules", "@anthropic-ai", "claude-agent-sdk"),
      "1.2.2",
    );
    await made.manager.start();
    await made.manager.idle();
    expect(made.manager.state).toMatchObject({ kind: "ready", origin: "storage" });
    expect(server.hits).toHaveLength(1);
  });

  it("the store is used before a download", async () => {
    const server = await okRegistry();
    pointAt(server);
    const made = makeManager();
    writeSdkDir(path.join(made.storeRoot, "1.2.3"), "1.2.3", true);
    await made.manager.start();
    expect(made.manager.state).toMatchObject({ kind: "ready", origin: "storage" });
    expect(server.hits).toHaveLength(0);
  });
});

describe("triggers", () => {
  async function failingRegistry(): Promise<RegistryFixture> {
    return registry(serve(Buffer.from("not a tarball")));
  }

  it("each reload tries again after a failure", async () => {
    const server = await failingRegistry();
    pointAt(server);
    const { manager } = makeManager();
    await manager.start();
    expect(manager.state.kind).toBe("failed");
    expect(server.hits).toHaveLength(1);

    manager.reloaded();
    await manager.idle();
    expect(server.hits).toHaveLength(2);
    manager.reloaded();
    await manager.idle();
    expect(server.hits).toHaveLength(3);
    expect(manager.state.kind).toBe("failed");
  });

  it("a reload while the SDK is ready or being downloaded starts nothing", async () => {
    const server = await okRegistry();
    pointAt(server);
    const { manager } = makeManager();
    const started = manager.start();
    manager.reloaded();
    manager.reloaded();
    await started;
    await manager.idle();
    manager.reloaded();
    await manager.idle();
    expect(server.hits).toHaveLength(1);
    expect(manager.state.kind).toBe("ready");
  });

  it("a reload is the first attempt when the start found the provider off, and the provider is on by then", async () => {
    const server = await okRegistry();
    pointAt(server);
    settings.enabled = false;
    const { manager } = makeManager();
    await manager.start();
    expect(server.hits).toHaveLength(0);
    settings.enabled = true;
    manager.reloaded();
    await manager.idle();
    expect(server.hits).toHaveLength(1);
    expect(manager.state.kind).toBe("ready");
  });

  it("a reload picks up a setting that was changed after a stop on purpose", async () => {
    const server = await okRegistry();
    pointAt(server);
    settings.autoDownload = false;
    const { manager } = makeManager();
    await manager.start();
    expect(manager.state).toEqual({ kind: "absent", reason: "autoDownload-off" });
    manager.reloaded();
    await manager.idle();
    expect(server.hits).toHaveLength(0);
    settings.autoDownload = true;
    manager.reloaded();
    await manager.idle();
    expect(server.hits).toHaveLength(1);
    expect(manager.state.kind).toBe("ready");
  });

  it("a reload picks up a path that was fixed after a failure", async () => {
    const where = tempDir();
    settings.path = writeSdkDir(path.join(where, "by-hand"), "1.2.2");
    const { manager } = makeManager({}, { base: where });
    await manager.start();
    expect(manager.state).toMatchObject({ kind: "failed", failure: "path" });
    writeSdkDir(settings.path, "1.2.3");
    manager.reloaded();
    await manager.idle();
    expect(manager.state).toMatchObject({ kind: "ready", origin: "path-setting" });
  });

  it("a reload after a valid path was set while ready switches to it and hands a new source over, without a request", async () => {
    const server = await okRegistry();
    pointAt(server);
    const where = tempDir();
    const { manager, handOvers } = makeManager({}, { base: where });
    await manager.start();
    expect(manager.state).toMatchObject({ kind: "ready", origin: "storage" });
    const before = manager.source;

    settings.path = writeSdkDir(path.join(where, "by-hand"));
    manager.reloaded();
    await manager.idle();

    expect(manager.state).toMatchObject({
      kind: "ready",
      origin: "path-setting",
      dir: settings.path,
    });
    expect(server.hits).toHaveLength(1);
    expect(handOvers).toHaveLength(1);
    expect(handOvers[0]).toBe(manager.source);
    expect(manager.source).not.toBe(before);
    expect(claudeAgentSdkReady()?.dir).toBe(settings.path);
    expect((await manager.source.load()).packageDir).toBe(settings.path);
  });

  it("a reload after a path of another version was set while ready fails, tells the user and hands over", async () => {
    const server = await okRegistry();
    pointAt(server);
    const where = tempDir();
    const { manager, handOvers } = makeManager({}, { base: where });
    await manager.start();
    expect(manager.state.kind).toBe("ready");

    settings.path = writeSdkDir(path.join(where, "by-hand"), "1.2.2");
    manager.reloaded();
    await manager.idle();

    expect(manager.state).toMatchObject({ kind: "failed", failure: "path" });
    expect(ask).toHaveBeenCalledWith(
      "warning",
      expect.stringContaining("needs 1.2.3"),
      { modal: false },
      ["Retry", "Show Output"],
    );
    expect(handOvers).toHaveLength(1);
    expect(claudeAgentSdkReady()).toBeUndefined();
    const error = await rejection(manager.source.load());
    expect(error.code).toBe(SDK_UNAVAILABLE_CODE);
  });

  it("a reload after the path was cleared while ready downloads the SDK and hands over", async () => {
    const server = await okRegistry();
    pointAt(server);
    const where = tempDir();
    settings.path = writeSdkDir(path.join(where, "by-hand"));
    const { manager, handOvers } = makeManager({}, { base: where });
    await manager.start();
    expect(manager.state).toMatchObject({ kind: "ready", origin: "path-setting" });
    expect(server.hits).toHaveLength(0);

    settings.path = "  ";
    manager.reloaded();
    await manager.idle();

    expect(manager.state).toMatchObject({ kind: "ready", origin: "storage" });
    expect(server.hits).toHaveLength(1);
    expect(handOvers).toHaveLength(1);
  });

  it("a reload after only autoDownload or the registry changed while ready keeps the SDK and hands nothing over", async () => {
    const server = await okRegistry();
    pointAt(server);
    const probeCli = vi.fn(
      async (): Promise<CliVersionResult> => ({
        kind: "unknown",
        reason: "not probed",
      }),
    );
    const { manager, handOvers, lines } = makeManager({ probeCli });
    await manager.start();
    await manager.idle();
    const ready = manager.state;
    const source = manager.source;
    expect(probeCli).toHaveBeenCalledTimes(1);

    settings.autoDownload = false;
    manager.reloaded();
    await manager.idle();
    settings.registry = "https://mirror.example/npm";
    manager.reloaded();
    await manager.idle();

    expect(manager.state).toEqual(ready);
    expect(manager.source).toBe(source);
    expect(handOvers).toHaveLength(0);
    expect(server.hits).toHaveLength(1);
    expect(probeCli).toHaveBeenCalledTimes(1);
    expect(lines.filter((line) => line.includes("unchanged:"))).toHaveLength(2);
    expect(lines.some((line) => line.includes("pi.claudeAgentSdk.autoDownload changed"))).toBe(
      true,
    );
  });

  it("a reload during a download looks again when it has ended, if a lookup setting changed", async () => {
    const server = await okRegistry();
    pointAt(server);
    const where = tempDir();
    const { manager, handOvers } = makeManager({}, { base: where });
    const started = manager.start();
    expect(manager.state.kind).toBe("fetching");
    settings.path = writeSdkDir(path.join(where, "by-hand"));
    manager.reloaded();
    await started;
    await manager.idle();

    expect(manager.state).toMatchObject({ kind: "ready", origin: "path-setting" });
    expect(server.hits).toHaveLength(1);
    expect(handOvers).toHaveLength(1);
  });

  it("a manager that handed a source over leaves the registry when it is disposed", async () => {
    const where = tempDir();
    settings.path = writeSdkDir(path.join(where, "one"));
    const { manager, handOvers } = makeManager({}, { base: where });
    registerClaudeAgentSdkHost(manager);
    await manager.start();
    settings.path = writeSdkDir(path.join(where, "two"));
    manager.reloaded();
    await manager.idle();
    expect(handOvers).toHaveLength(1);
    expect(claudeAgentSdkSource()).toBe(handOvers[0]);

    manager.dispose();
    expect(claudeAgentSdkSource()).toBeUndefined();
  });

  it("a reload does nothing while the provider is off", async () => {
    const server = await failingRegistry();
    pointAt(server);
    const { manager } = makeManager();
    await manager.start();
    expect(server.hits).toHaveLength(1);
    settings.enabled = false;
    manager.reloaded();
    await manager.idle();
    expect(server.hits).toHaveLength(1);
  });

  it("a disposed manager starts nothing and leaves the registry", async () => {
    const server = await okRegistry();
    pointAt(server);
    const { manager } = makeManager();
    registerClaudeAgentSdkHost(manager);
    expect(claudeAgentSdkSource()).toBe(manager.source);
    manager.dispose();
    expect(claudeAgentSdkSource()).toBeUndefined();
    await manager.start();
    manager.reloaded();
    manager.reloaded();
    expect(server.hits).toHaveLength(0);
  });
});

describe("the claude CLI version", () => {
  const version = (v: string): CliVersionResult => ({
    kind: "version",
    version: v,
    executable: "/bin/claude",
  });

  async function readyManager(
    cli: CliVersionResult,
    where = { base: tempDir() },
    claudeCodeVersion = "2.1.354",
  ) {
    const bytes = sdkPackage(claudeCodeVersion);
    const server = await registry(serve(bytes));
    pointAt(server);
    const probeCli = vi.fn(async () => cli);
    const made = makeManager({ probeCli, pin: pinFor(bytes) }, where);
    await made.manager.start();
    await made.manager.idle();
    return { ...made, probeCli, server };
  }

  it("tells the user once when it is older than the SDK's, and says what to do", async () => {
    const { manager, probeCli, storeRoot } = await readyManager(version("2.1.326"));
    expect(manager.state.kind).toBe("ready");
    expect(probeCli).toHaveBeenCalledWith(path.join(storeRoot, "1.2.3"));
    const infos = notify.mock.calls.filter(([, message]) => /Claude Code 2\.1\.326/.test(message));
    expect(infos).toHaveLength(1);
    expect(infos[0]![0]).toBe("info");
    expect(infos[0]![1]).toMatch(
      /older than 2\.1\.354, the version the Claude Agent SDK 1\.2\.3 is built for/,
    );
    expect(infos[0]![1]).toMatch(/Update Claude Code the way you installed it/);
    const state = JSON.parse(fs.readFileSync(path.join(storeRoot, SDK_STATE_FILE), "utf8"));
    expect(state).toEqual({ cliNotices: ["2.1.326|2.1.354"] });
  });

  it("does not tell the user again for the same pair, in this window or the next", async () => {
    const where = { base: tempDir() };
    const first = await readyManager(version("2.1.326"), where);
    first.manager.dispose();
    notify.mockReset();
    const second = makeManager({ probeCli: async () => version("2.1.326") }, where);
    await second.manager.start();
    await second.manager.idle();
    expect(second.manager.state.kind).toBe("ready");
    expect(notify).not.toHaveBeenCalled();
  });

  it("tells the user again when the pair changes", async () => {
    const where = { base: tempDir() };
    const first = await readyManager(version("2.1.326"), where);
    first.manager.dispose();
    notify.mockReset();
    const second = makeManager({ probeCli: async () => version("2.1.340") }, where);
    await second.manager.start();
    await second.manager.idle();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![1]).toMatch(/Claude Code 2\.1\.340/);
    const state = JSON.parse(fs.readFileSync(path.join(first.storeRoot, SDK_STATE_FILE), "utf8"));
    expect(state.cliNotices).toEqual(["2.1.326|2.1.354", "2.1.340|2.1.354"]);
  });

  it.each([
    ["the same version", version("2.1.354")],
    ["a newer version", version("2.2.0")],
    [
      "a version that cannot be read",
      { kind: "unknown", reason: "no claude on PATH" } as CliVersionResult,
    ],
  ])("says nothing for %s", async (_title, cli) => {
    const { storeRoot, lines } = await readyManager(cli);
    expect(notify.mock.calls.filter(([, message]) => /Claude Code/.test(message))).toEqual([]);
    expect(fs.existsSync(path.join(storeRoot, SDK_STATE_FILE))).toBe(false);
    expect(lines.some((line) => /claude CLI/.test(line))).toBe(true);
  });

  it("says nothing when the check itself throws, and still ends ready", async () => {
    const bytes = good;
    const server = await registry(serve(bytes));
    pointAt(server);
    const { manager, lines } = makeManager({
      probeCli: async () => {
        throw new Error("probe bug");
      },
    });
    await manager.start();
    await manager.idle();
    expect(manager.state.kind).toBe("ready");
    expect(notify.mock.calls.filter(([, message]) => /Claude Code/.test(message))).toEqual([]);
    expect(
      lines.some((line) => /checking the claude CLI version failed: probe bug/.test(line)),
    ).toBe(true);
  });

  it("checks a path setting's SDK too, with the SDK's own claudeCodeVersion", async () => {
    const where = tempDir();
    settings.path = writeSdkDir(path.join(where, "by-hand"));
    fs.writeFileSync(
      path.join(settings.path, "package.json"),
      JSON.stringify({
        name: "@anthropic-ai/claude-agent-sdk",
        version: "1.2.3",
        claudeCodeVersion: "2.1.400",
      }),
    );
    const probeCli = vi.fn(async () => version("2.1.354"));
    const { manager } = makeManager({ probeCli }, { base: where });
    await manager.start();
    await manager.idle();
    expect(probeCli).toHaveBeenCalledWith(settings.path);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![1]).toMatch(/Claude Code 2\.1\.354 is older than 2\.1\.400/);
  });
});
