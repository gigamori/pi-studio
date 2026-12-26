import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import lockfile from "proper-lockfile";
import { afterEach, describe, expect, it } from "vitest";
import { SdkFetchError, type FetchLike } from "./fetch.ts";
import {
  SDK_MARKER_FILE,
  cleanupSdkStore,
  inspectSdk,
  installSdk,
  writeEntries,
  SdkStoreError,
  type SdkLockOptions,
} from "./store.ts";
import { TarError, type TarEntry } from "./tar.ts";
import { directory, file, packageTree, tarball } from "./tar-fixture.ts";
import { pinFor, serve, startRegistry, type RegistryFixture } from "./registry-fixture.ts";

const made: string[] = [];
const servers: RegistryFixture[] = [];

function newRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-store-"));
  made.push(dir);
  return path.join(dir, "claude-agent-sdk");
}

async function registry(handler: Parameters<typeof startRegistry>[0]): Promise<RegistryFixture> {
  const started = await startRegistry(handler);
  servers.push(started);
  return started;
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const fast: SdkLockOptions = { retries: { retries: 3, minTimeout: 10, maxTimeout: 20 } };
const patient: SdkLockOptions = { retries: { retries: 200, minTimeout: 10, maxTimeout: 20 } };

const good = tarball(packageTree("1.2.3"));
const pin = pinFor(good);

function entriesOf(root: string): string[] {
  return fs.existsSync(root) ? fs.readdirSync(root).sort() : [];
}

function expectNoTrace(root: string): void {
  const names = entriesOf(root);
  expect(names.filter((name) => name === "1.2.3" || name.startsWith(".staging-"))).toEqual([]);
  expect(fs.existsSync(`${root}.lock`)).toBe(false);
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

function dummyInstall(root: string, version: string, integrity: string): void {
  const dir = path.join(root, version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  fs.writeFileSync(
    path.join(dir, SDK_MARKER_FILE),
    JSON.stringify({ version, integrity, files: 1, extractedAt: "2026-01-01T00:00:00.000Z" }),
  );
}

describe("installSdk with the registry's good bytes", () => {
  it("puts the version directory in place with its files and a marker", async () => {
    const root = newRoot();
    const server = await registry(serve(good));
    const logs: string[] = [];
    const installed = await installSdk({
      root,
      pin,
      registry: server.origin,
      lock: fast,
      log: (line) => logs.push(line),
      now: () => new Date("2026-12-23T00:00:00.000Z"),
    });
    expect(installed).toEqual({
      dir: path.join(root, "1.2.3"),
      version: "1.2.3",
      integrity: pin.integrity,
    });
    expect(fs.readFileSync(path.join(installed.dir, "sdk.mjs"), "utf8")).toBe(
      "export const query = () => 'q';\n",
    );
    expect(fs.readFileSync(path.join(installed.dir, "lib", "helper.js"), "utf8")).toBe(
      "module.exports = 1;\n",
    );
    expect(JSON.parse(fs.readFileSync(path.join(installed.dir, SDK_MARKER_FILE), "utf8"))).toEqual({
      version: "1.2.3",
      integrity: pin.integrity,
      files: 3,
      extractedAt: "2026-12-23T00:00:00.000Z",
    });
    expect(entriesOf(root)).toEqual(["1.2.3"]);
    expect(fs.existsSync(`${root}.lock`)).toBe(false);
    expect(logs.some((line) => line.includes("sha512 matches the pin"))).toBe(true);
    expect(inspectSdk(root, pin)).toEqual({ state: "ready", sdk: installed });
  });

  it("makes a second call return without a request", async () => {
    const root = newRoot();
    const server = await registry(serve(good));
    await installSdk({ root, pin, registry: server.origin, lock: fast });
    await installSdk({ root, pin, registry: "http://127.0.0.1:1", lock: fast });
    expect(server.hits).toHaveLength(1);
  });

  it("creates a root whose parents are missing", async () => {
    const root = path.join(newRoot(), "deeper", "claude-agent-sdk");
    const server = await registry(serve(good));
    await installSdk({ root, pin, registry: server.origin, lock: fast });
    expect(fs.existsSync(path.join(root, "1.2.3", "sdk.mjs"))).toBe(true);
  });
});

describe("installSdk with bytes that must not be installed", () => {
  const flipped = Buffer.from(good);
  flipped[Math.floor(good.length / 2)] = (flipped[Math.floor(good.length / 2)] ?? 0) ^ 1;

  const cases: [string, Parameters<typeof startRegistry>[0], (error: unknown) => void][] = [
    [
      "a tarball with one flipped byte",
      serve(flipped),
      (error) => expect((error as SdkFetchError).kind).toBe("integrity"),
    ],
    [
      "a tarball cut by the connection",
      (_req, res) => {
        res.writeHead(200, { "content-length": good.length });
        res.write(good.subarray(0, 50));
        setTimeout(() => res.destroy(), 30);
      },
      (error) => expect(["network", "size"]).toContain((error as SdkFetchError).kind),
    ],
    [
      "a tarball cut short with matching framing",
      serve(good.subarray(0, good.length - 20)),
      (error) => expect((error as SdkFetchError).kind).toBe("integrity"),
    ],
    [
      "a body that grows past 32 MiB",
      (_req, res) => {
        res.writeHead(200);
        const chunk = Buffer.alloc(1024 * 1024);
        const timer = setInterval(() => {
          if (res.destroyed) clearInterval(timer);
          else res.write(chunk);
        }, 1);
        res.on("close", () => clearInterval(timer));
      },
      (error) => expect((error as SdkFetchError).kind).toBe("size"),
    ],
    [
      "a declared length past 32 MiB",
      (_req, res) => {
        res.writeHead(200, { "content-length": 33 * 1024 * 1024 });
        res.write(Buffer.alloc(10));
      },
      (error) => expect((error as SdkFetchError).kind).toBe("size"),
    ],
    [
      "a 404",
      (_req, res) => {
        res.writeHead(404);
        res.end("no");
      },
      (error) => expect((error as SdkFetchError).kind).toBe("http"),
    ],
  ];

  it.each(cases)(
    "rejects %s and leaves no version, staging or lock directory",
    async (_title, handler, check) => {
      const root = newRoot();
      const server = await registry(handler);
      const error = await rejection(installSdk({ root, pin, registry: server.origin, lock: fast }));
      expect(error).toBeInstanceOf(SdkFetchError);
      check(error);
      expectNoTrace(root);
    },
  );

  it("installs the good bytes from the same kind of server (positive control)", async () => {
    const root = newRoot();
    const server = await registry(serve(good));
    await installSdk({ root, pin, registry: server.origin, lock: fast });
    expect(entriesOf(root)).toEqual(["1.2.3"]);
  });

  it("rejects a tarball that expands past 64 MiB although its sha512 is right", async () => {
    const root = newRoot();
    const bomb = zlib.gzipSync(Buffer.alloc(65 * 1024 * 1024));
    const server = await registry(serve(bomb));
    const error = await rejection(
      installSdk({ root, pin: pinFor(bomb), registry: server.origin, lock: fast }),
    );
    expect(error).toBeInstanceOf(TarError);
    expect((error as TarError).kind).toBe("limit");
    expectNoTrace(root);
  });

  it("rejects a tarball with a path outside package/ although its sha512 is right", async () => {
    const root = newRoot();
    const evil = tarball([...packageTree("1.2.3"), file("package/../../evil.txt", "x")]);
    const server = await registry(serve(evil));
    const error = await rejection(
      installSdk({ root, pin: pinFor(evil), registry: server.origin, lock: fast }),
    );
    expect(error).toBeInstanceOf(TarError);
    expect(fs.existsSync(path.join(path.dirname(root), "evil.txt"))).toBe(false);
    expect(fs.existsSync(path.join(root, "evil.txt"))).toBe(false);
    expectNoTrace(root);
  });

  it("rejects a tarball that holds a symlink although its sha512 is right", async () => {
    const root = newRoot();
    const linked = tarball([
      ...packageTree("1.2.3"),
      file("package/link", "", { type: "2", linkname: "/etc/passwd" }),
    ]);
    const server = await registry(serve(linked));
    const error = await rejection(
      installSdk({ root, pin: pinFor(linked), registry: server.origin, lock: fast }),
    );
    expect((error as TarError).kind).toBe("unsupported");
    expectNoTrace(root);
  });

  it.each([
    ["another version in package.json", tarball(packageTree("9.9.9"))],
    ["another package name", tarball(packageTree("1.2.3", {}, "left-pad"))],
    [
      "no sdk.mjs",
      tarball([
        file(
          "package/package.json",
          JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk", version: "1.2.3" }),
        ),
      ]),
    ],
    ["no package.json", tarball([file("package/sdk.mjs", "x")])],
    [
      "a package.json that is not JSON",
      tarball([file("package/package.json", "{"), file("package/sdk.mjs", "x")]),
    ],
  ])("rejects a tarball with %s and removes the staging directory", async (_title, bytes) => {
    const root = newRoot();
    const server = await registry(serve(bytes));
    const error = await rejection(
      installSdk({ root, pin: pinFor(bytes), registry: server.origin, lock: fast }),
    );
    expect(error).toBeInstanceOf(SdkStoreError);
    expect((error as SdkStoreError).kind).toBe("verify");
    expectNoTrace(root);
  });

  it("rejects an archive with two directories that differ only in case", async () => {
    const root = newRoot();
    const twice = tarball([...packageTree("1.2.3"), directory("package/Lib/")]);
    const server = await registry(serve(twice));
    const error = await rejection(
      installSdk({ root, pin: pinFor(twice), registry: server.origin, lock: fast }),
    );
    expect((error as TarError).kind).toBe("path");
    expectNoTrace(root);
  });

  it("fails before any request when the registry setting is not allowed", async () => {
    const root = newRoot();
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls++;
      return new Response(new Uint8Array(good));
    };
    const error = await rejection(
      installSdk({ root, pin, registry: "http://example.com", fetchImpl, lock: fast }),
    );
    expect((error as SdkFetchError).kind).toBe("registry");
    expect(calls).toBe(0);
    expectNoTrace(root);
  });
});

describe("the version directory and its marker", () => {
  it("replaces a version directory that has no marker", async () => {
    const root = newRoot();
    fs.mkdirSync(path.join(root, "1.2.3"), { recursive: true });
    fs.writeFileSync(path.join(root, "1.2.3", "half-written.js"), "partial");
    expect(inspectSdk(root, pin)).toEqual({ state: "unmarked", dir: path.join(root, "1.2.3") });
    const server = await registry(serve(good));
    await installSdk({ root, pin, registry: server.origin, lock: fast });
    expect(fs.existsSync(path.join(root, "1.2.3", "half-written.js"))).toBe(false);
    expect(inspectSdk(root, pin).state).toBe("ready");
  });

  it("replaces a version directory whose marker names another integrity", async () => {
    const root = newRoot();
    dummyInstall(root, "1.2.3", pinFor(Buffer.from("other")).integrity);
    expect(inspectSdk(root, pin).state).toBe("mismatch");
    const server = await registry(serve(good));
    await installSdk({ root, pin, registry: server.origin, lock: fast });
    expect(inspectSdk(root, pin).state).toBe("ready");
    expect(server.hits).toHaveLength(1);
  });

  it("treats a marker that is not JSON like a missing marker", () => {
    const root = newRoot();
    fs.mkdirSync(path.join(root, "1.2.3"), { recursive: true });
    fs.writeFileSync(path.join(root, "1.2.3", SDK_MARKER_FILE), "{");
    expect(inspectSdk(root, pin).state).toBe("unmarked");
  });

  it("reports an absent version", () => {
    expect(inspectSdk(newRoot(), pin)).toEqual({ state: "absent" });
  });

  it("keeps a failed install from touching a ready older version", async () => {
    const root = newRoot();
    dummyInstall(root, "1.0.0", "sha512-old");
    const flipped = Buffer.from(good);
    flipped[100] = (flipped[100] ?? 0) ^ 1;
    const server = await registry(serve(flipped));
    await rejection(installSdk({ root, pin, registry: server.origin, lock: fast }));
    expect(entriesOf(root)).toEqual(["1.0.0"]);
  });
});

describe("the lock", () => {
  it("makes two calls in one window download once", async () => {
    const root = newRoot();
    const server = await registry((req, res, hit) => {
      setTimeout(() => serve(good)(req, res, hit), 150);
    });
    const [first, second] = await Promise.all([
      installSdk({ root, pin, registry: server.origin, lock: patient }),
      installSdk({ root, pin, registry: server.origin, lock: patient }),
    ]);
    expect(first.dir).toBe(second.dir);
    expect(server.hits).toHaveLength(1);
    expect(entriesOf(root)).toEqual(["1.2.3"]);
    expect(fs.existsSync(`${root}.lock`)).toBe(false);
  });

  it("waits for another window's lock and then fails with kind lock without a request", async () => {
    const root = newRoot();
    fs.mkdirSync(root, { recursive: true });
    const release = await lockfile.lock(root, { realpath: false });
    const server = await registry(serve(good));
    const error = await rejection(installSdk({ root, pin, registry: server.origin, lock: fast }));
    expect(error).toBeInstanceOf(SdkStoreError);
    expect((error as SdkStoreError).kind).toBe("lock");
    expect(server.hits).toEqual([]);
    expect(fs.existsSync(`${root}.lock`)).toBe(true);
    await release();
    await installSdk({ root, pin, registry: server.origin, lock: fast });
    expect(server.hits).toHaveLength(1);
    expect(fs.existsSync(`${root}.lock`)).toBe(false);
  });

  it("returns the other window's result when it finishes while this call waits", async () => {
    const root = newRoot();
    fs.mkdirSync(root, { recursive: true });
    const release = await lockfile.lock(root, { realpath: false });
    const server = await registry(serve(good));
    const waiting = installSdk({ root, pin, registry: server.origin, lock: patient });
    await new Promise((resolve) => setTimeout(resolve, 100));
    dummyInstall(root, "1.2.3", pin.integrity);
    await release();
    const installed = await waiting;
    expect(installed.dir).toBe(path.join(root, "1.2.3"));
    expect(server.hits).toEqual([]);
  });

  it("takes over a lock whose owner stopped updating it", async () => {
    const root = newRoot();
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(`${root}.lock`);
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(`${root}.lock`, old, old);
    const server = await registry(serve(good));
    await installSdk({ root, pin, registry: server.origin, lock: fast });
    expect(inspectSdk(root, pin).state).toBe("ready");
    expect(fs.existsSync(`${root}.lock`)).toBe(false);
  });

  it("stops with kind compromised when the lock directory disappears during the download", async () => {
    const root = newRoot();
    const server = await registry((req, res, hit) => {
      setTimeout(() => serve(good)(req, res, hit), 2600);
    });
    const running = installSdk({
      root,
      pin,
      registry: server.origin,
      lock: { ...fast, stale: 2000, update: 1000 },
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    fs.rmSync(`${root}.lock`, { recursive: true, force: true });
    const error = await rejection(running);
    expect(error).toBeInstanceOf(SdkStoreError);
    expect((error as SdkStoreError).kind).toBe("compromised");
    expectNoTrace(root);
  }, 20_000);
});

describe("cleanupSdkStore", () => {
  function seed(root: string): void {
    dummyInstall(root, "1.2.3", pin.integrity);
    dummyInstall(root, "1.0.0", "sha512-old");
    dummyInstall(root, "0.9.9", "sha512-older");
    fs.mkdirSync(path.join(root, ".staging-1.2.3-4242-deadbeef", "inner"), { recursive: true });
    fs.writeFileSync(path.join(root, ".staging-1.2.3-4242-deadbeef", "inner", "x"), "x");
    fs.writeFileSync(path.join(root, "state.json"), "{}");
    fs.mkdirSync(path.join(root, "notes"));
  }

  it("removes other versions and leftover staging directories and nothing else", async () => {
    const root = newRoot();
    seed(root);
    const result = await cleanupSdkStore({ root, pin, lock: fast });
    expect(result.skipped).toEqual([]);
    expect(result.removed.map((target) => path.basename(target)).sort()).toEqual([
      ".staging-1.2.3-4242-deadbeef",
      "0.9.9",
      "1.0.0",
    ]);
    expect(entriesOf(root)).toEqual(["1.2.3", "notes", "state.json"]);
    expect(inspectSdk(root, pin).state).toBe("ready");
    expect(fs.existsSync(`${root}.lock`)).toBe(false);
  });

  it("skips a directory it cannot remove, reports its code and removes the others", async () => {
    const root = newRoot();
    seed(root);
    const removed: string[] = [];
    const result = await cleanupSdkStore({
      root,
      pin,
      lock: fast,
      removePath: (target) => {
        if (path.basename(target) === "1.0.0")
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        fs.rmSync(target, { recursive: true, force: true });
        removed.push(path.basename(target));
      },
    });
    expect(result.skipped).toEqual([{ path: path.join(root, "1.0.0"), code: "EBUSY" }]);
    expect(removed.sort()).toEqual([".staging-1.2.3-4242-deadbeef", "0.9.9"]);
    expect(entriesOf(root)).toEqual(["1.0.0", "1.2.3", "notes", "state.json"]);
    const again = await cleanupSdkStore({ root, pin, lock: fast });
    expect(again.removed.map((target) => path.basename(target))).toEqual(["1.0.0"]);
  });

  it("does nothing when the root does not exist", async () => {
    const root = newRoot();
    expect(await cleanupSdkStore({ root, pin, lock: fast })).toEqual({ removed: [], skipped: [] });
    expect(fs.existsSync(root)).toBe(false);
    expect(fs.existsSync(`${root}.lock`)).toBe(false);
  });

  it("does not run while another window holds the lock", async () => {
    const root = newRoot();
    seed(root);
    const release = await lockfile.lock(root, { realpath: false });
    const error = await rejection(cleanupSdkStore({ root, pin, lock: fast }));
    expect((error as SdkStoreError).kind).toBe("lock");
    expect(entriesOf(root)).toContain("0.9.9");
    await release();
  });

  it("removes a staging directory only under the lock, so none can be a running install's", async () => {
    const root = newRoot();
    const server = await registry((req, res, hit) => {
      setTimeout(() => serve(good)(req, res, hit), 200);
    });
    const installing = installSdk({ root, pin, registry: server.origin, lock: patient });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const cleaning = cleanupSdkStore({ root, pin, lock: patient });
    await installing;
    const result = await cleaning;
    expect(result.removed).toEqual([]);
    expect(inspectSdk(root, pin).state).toBe("ready");
  });
});

describe("writeEntries", () => {
  const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

  it("writes files and directories and counts the files", () => {
    const staging = newRoot();
    fs.mkdirSync(staging, { recursive: true });
    const entries: TarEntry[] = [
      { path: "a/b", kind: "directory", data: new Uint8Array(0) },
      { path: "a/b/c.txt", kind: "file", data: bytes("c") },
      { path: "d.txt", kind: "file", data: bytes("d") },
    ];
    expect(writeEntries(staging, entries)).toBe(2);
    expect(fs.readFileSync(path.join(staging, "a", "b", "c.txt"), "utf8")).toBe("c");
    expect(fs.readFileSync(path.join(staging, "d.txt"), "utf8")).toBe("d");
  });

  it.each(["../escape.txt", "a/../../escape.txt", "..", "."])(
    "refuses the path %s and writes nothing outside",
    (entryPath) => {
      const base = newRoot();
      const staging = path.join(base, "staging");
      fs.mkdirSync(staging, { recursive: true });
      const error = (() => {
        try {
          writeEntries(staging, [{ path: entryPath, kind: "file", data: bytes("x") }]);
        } catch (caught) {
          return caught;
        }
        return undefined;
      })();
      expect(error).toBeInstanceOf(SdkStoreError);
      expect(fs.existsSync(path.join(base, "escape.txt"))).toBe(false);
      expect(fs.readdirSync(staging)).toEqual([]);
    },
  );

  it("does not overwrite a file that is already there", () => {
    const staging = newRoot();
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, "x.txt"), "first");
    expect(() =>
      writeEntries(staging, [{ path: "x.txt", kind: "file", data: bytes("second") }]),
    ).toThrowError(/EEXIST/);
    expect(fs.readFileSync(path.join(staging, "x.txt"), "utf8")).toBe("first");
  });
});
