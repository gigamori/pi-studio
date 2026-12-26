import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pinFor } from "./registry-fixture.ts";
import {
  claudeAgentSdkReady,
  claudeAgentSdkSource,
  devCopyDirOf,
  loadSdkFromDir,
  noteReload,
  onClaudeAgentSdkReady,
  publishClaudeAgentSdkReady,
  registerClaudeAgentSdkHost,
  resolveLocalSdk,
  SDK_UNAVAILABLE_CODE,
  SdkPackageError,
  SdkUnavailableError,
  verifySdkPackage,
} from "./source.ts";
import { inspectSdk, SDK_MARKER_FILE } from "./store.ts";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  registerClaudeAgentSdkHost(undefined);
  publishClaudeAgentSdkReady(undefined);
});

const pin = pinFor(Buffer.from("pinned"), "1.2.3");

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-source-"));
  made.push(dir);
  return dir;
}

interface PackageSpec {
  name?: string;
  version?: string;
  claudeCodeVersion?: string;
  entry?: boolean;
  marker?: boolean;
}

function writePackage(dir: string, spec: PackageSpec = {}): string {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: spec.name ?? "@anthropic-ai/claude-agent-sdk",
      version: spec.version ?? "1.2.3",
      claudeCodeVersion: spec.claudeCodeVersion ?? "2.1.354",
    }),
  );
  if (spec.entry !== false) {
    fs.writeFileSync(
      path.join(dir, "sdk.mjs"),
      "export const query = () => 'q';\nexport const createSdkMcpServer = () => 's';\n",
    );
  }
  if (spec.marker) {
    fs.writeFileSync(
      path.join(dir, SDK_MARKER_FILE),
      JSON.stringify({
        version: pin.version,
        integrity: pin.integrity,
        files: 2,
        extractedAt: "2026-12-23T00:00:00.000Z",
      }),
    );
  }
  return dir;
}

describe("verifySdkPackage", () => {
  it("accepts the pinned package and reads the CLI version it is built for", () => {
    const dir = writePackage(path.join(tempDir(), "sdk"));
    expect(verifySdkPackage(dir, pin)).toEqual({
      dir,
      version: "1.2.3",
      claudeCodeVersion: "2.1.354",
    });
  });

  it.each<[string, PackageSpec, RegExp]>([
    [
      "another version",
      { version: "1.2.4" },
      /is version "1\.2\.4", but this build of Pi Studio needs 1\.2\.3/,
    ],
    ["another package", { name: "left-pad" }, /names "left-pad"/],
    ["no entry file", { entry: false }, /has no sdk\.mjs/],
  ])("rejects %s", (_title, spec, message) => {
    const dir = writePackage(path.join(tempDir(), "sdk"), spec);
    expect(() => verifySdkPackage(dir, pin)).toThrow(SdkPackageError);
    expect(() => verifySdkPackage(dir, pin)).toThrow(message);
  });

  it("rejects a directory with no package.json and one with a package.json that is not JSON", () => {
    const empty = path.join(tempDir(), "sdk");
    fs.mkdirSync(empty);
    expect(() => verifySdkPackage(empty, pin)).toThrow(/has no package\.json/);
    fs.writeFileSync(path.join(empty, "package.json"), "{");
    expect(() => verifySdkPackage(empty, pin)).toThrow(/cannot read the package\.json/);
  });

  it("rejects a sdk.mjs that is a directory", () => {
    const dir = writePackage(path.join(tempDir(), "sdk"), { entry: false });
    fs.mkdirSync(path.join(dir, "sdk.mjs"));
    expect(() => verifySdkPackage(dir, pin)).toThrow(/has no sdk\.mjs/);
  });

  it("leaves the CLI version undefined when the package.json has none", () => {
    const dir = writePackage(path.join(tempDir(), "sdk"));
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk", version: "1.2.3" }),
    );
    expect(verifySdkPackage(dir, pin).claudeCodeVersion).toBeUndefined();
  });
});

describe("resolveLocalSdk order", () => {
  function layout() {
    const base = tempDir();
    return {
      pathDir: path.join(base, "by-hand"),
      devCopy: path.join(base, "ext", "dist", "node_modules", "@anthropic-ai", "claude-agent-sdk"),
      extensionPath: path.join(base, "ext"),
      storeRoot: path.join(base, "storage", "claude-agent-sdk"),
    };
  }
  const resolve = (
    where: ReturnType<typeof layout>,
    pathSetting: string,
    log?: (line: string) => void,
  ) =>
    resolveLocalSdk({
      pin,
      pathSetting,
      devCopyDir: devCopyDirOf(where.extensionPath),
      storeRoot: where.storeRoot,
      inspectStore: inspectSdk,
      log,
    });

  it("derives the dev copy's place from the extension directory", () => {
    const where = layout();
    expect(devCopyDirOf(where.extensionPath)).toBe(where.devCopy);
  });

  it("uses the path setting before the dev copy and the store", () => {
    const where = layout();
    writePackage(where.pathDir);
    writePackage(where.devCopy);
    writePackage(path.join(where.storeRoot, "1.2.3"), { marker: true });
    const result = resolve(where, where.pathDir);
    expect(result).toMatchObject({
      kind: "ready",
      sdk: { dir: where.pathDir, origin: "path-setting" },
    });
  });

  it("uses the dev copy before the store when no path is set", () => {
    const where = layout();
    writePackage(where.devCopy);
    writePackage(path.join(where.storeRoot, "1.2.3"), { marker: true });
    expect(resolve(where, "")).toMatchObject({
      kind: "ready",
      sdk: { dir: where.devCopy, origin: "dev-copy" },
    });
    expect(resolve(where, "   ")).toMatchObject({ kind: "ready", sdk: { origin: "dev-copy" } });
  });

  it("uses the store when there is neither a path nor a dev copy", () => {
    const where = layout();
    const stored = writePackage(path.join(where.storeRoot, "1.2.3"), { marker: true });
    expect(resolve(where, "")).toMatchObject({
      kind: "ready",
      sdk: { dir: stored, origin: "storage" },
    });
  });

  it("skips a dev copy of another version and says so, then uses the store", () => {
    const where = layout();
    writePackage(where.devCopy, { version: "1.2.2" });
    const stored = writePackage(path.join(where.storeRoot, "1.2.3"), { marker: true });
    const lines: string[] = [];
    const result = resolve(where, "", (line) => lines.push(line));
    expect(result).toMatchObject({ kind: "ready", sdk: { dir: stored, origin: "storage" } });
    expect(lines.join("\n")).toMatch(/not using the dev build's copy.*needs 1\.2\.3/);
  });

  it("reports nothing local when only a dev copy of another version exists", () => {
    const where = layout();
    writePackage(where.devCopy, { version: "1.2.2" });
    expect(resolve(where, "")).toEqual({ kind: "none" });
  });

  it("ignores a store directory that has no marker", () => {
    const where = layout();
    writePackage(path.join(where.storeRoot, "1.2.3"));
    expect(resolve(where, "")).toEqual({ kind: "none" });
  });

  it("reports nothing local when there is no place at all", () => {
    const where = layout();
    expect(resolve(where, "")).toEqual({ kind: "none" });
  });

  it("fails on a path of another version and names the version it needs, without falling through", () => {
    const where = layout();
    writePackage(where.pathDir, { version: "1.2.2" });
    writePackage(where.devCopy);
    writePackage(path.join(where.storeRoot, "1.2.3"), { marker: true });
    const result = resolve(where, where.pathDir);
    expect(result.kind).toBe("invalid-path");
    expect((result as { message: string }).message).toMatch(/pi\.claudeAgentSdk\.path/);
    expect((result as { message: string }).message).toMatch(/needs 1\.2\.3/);
    expect((result as { message: string }).message).toMatch(/is version "1\.2\.2"/);
  });

  it("fails on a path that does not exist and on a relative path", () => {
    const where = layout();
    const missing = resolve(where, path.join(where.pathDir, "nowhere"));
    expect(missing.kind).toBe("invalid-path");
    expect((missing as { message: string }).message).toMatch(/has no package\.json/);
    const relative = resolve(where, "sdk/dir");
    expect(relative.kind).toBe("invalid-path");
    expect((relative as { message: string }).message).toMatch(/absolute path/);
  });

  it("reports a marked store directory that is not the pinned package as damaged", () => {
    const where = layout();
    const stored = writePackage(path.join(where.storeRoot, "1.2.3"), {
      marker: true,
      version: "9.9.9",
    });
    const result = resolve(where, "");
    expect(result.kind).toBe("damaged-storage");
    expect((result as { message: string }).message).toContain(stored);
  });
});

describe("loadSdkFromDir", () => {
  it("imports sdk.mjs of the directory as a file URL and returns the two functions", async () => {
    const dir = writePackage(path.join(tempDir(), "sdk"));
    const seen: string[] = [];
    const query = () => "q";
    const createSdkMcpServer = () => "s";
    const loaded = await loadSdkFromDir(dir, async (specifier) => {
      seen.push(specifier);
      return { query, createSdkMcpServer, extra: 1 };
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.startsWith("file:///")).toBe(true);
    expect(seen[0]!.endsWith("/sdk.mjs")).toBe(true);
    expect(loaded.packageDir).toBe(dir);
    expect(loaded.sdk).toEqual({ query, createSdkMcpServer });
  });

  it("imports a real module from disk", async () => {
    const dir = writePackage(path.join(tempDir(), "sdk"));
    const loaded = await loadSdkFromDir(dir);
    expect((loaded.sdk.query as unknown as () => string)()).toBe("q");
    expect((loaded.sdk.createSdkMcpServer as unknown as () => string)()).toBe("s");
  });

  it("rejects a module that lacks one of the functions", async () => {
    const dir = writePackage(path.join(tempDir(), "sdk"));
    await expect(loadSdkFromDir(dir, async () => ({ query: () => 1 }))).rejects.toThrow(
      /does not export query and createSdkMcpServer/,
    );
    await expect(loadSdkFromDir(dir, async () => null)).rejects.toThrow(/does not export/);
  });

  it("passes on an import that throws", async () => {
    const dir = writePackage(path.join(tempDir(), "sdk"));
    await expect(
      loadSdkFromDir(dir, async () => {
        throw new Error("syntax error in sdk.mjs");
      }),
    ).rejects.toThrow("syntax error in sdk.mjs");
  });
});

describe("SdkUnavailableError", () => {
  it("carries the code the provider looks for", () => {
    const error = new SdkUnavailableError("downloading");
    expect(error.code).toBe(SDK_UNAVAILABLE_CODE);
    expect(SDK_UNAVAILABLE_CODE).toBe("CLAUDE_AGENT_SDK_UNAVAILABLE");
    expect(error).toBeInstanceOf(Error);
  });
});

describe("the host registry", () => {
  it("has no source until a host registers, and none after it is removed", () => {
    expect(claudeAgentSdkSource()).toBeUndefined();
    const source = { version: "1.2.3", load: vi.fn() };
    const reloaded = vi.fn();
    registerClaudeAgentSdkHost({ source, reloaded });
    expect(claudeAgentSdkSource()).toBe(source);
    noteReload();
    expect(reloaded).toHaveBeenCalledTimes(1);
    registerClaudeAgentSdkHost(undefined);
    expect(claudeAgentSdkSource()).toBeUndefined();
    noteReload();
    expect(reloaded).toHaveBeenCalledTimes(1);
  });

  it("tells a listener the ready SDK at once, and each later one, until it unsubscribes", () => {
    expect(claudeAgentSdkReady()).toBeUndefined();
    publishClaudeAgentSdkReady({ dir: "/a", version: "1.2.3" });
    const seen: string[] = [];
    const stop = onClaudeAgentSdkReady((sdk) => seen.push(`${sdk.version}@${sdk.dir}`));
    expect(seen).toEqual(["1.2.3@/a"]);
    expect(claudeAgentSdkReady()).toEqual({ dir: "/a", version: "1.2.3" });
    publishClaudeAgentSdkReady({ dir: "/b", version: "1.2.4" });
    expect(seen).toEqual(["1.2.3@/a", "1.2.4@/b"]);
    stop();
    publishClaudeAgentSdkReady({ dir: "/c", version: "1.2.5" });
    expect(seen).toHaveLength(2);
  });

  it("says nothing to a listener that subscribes before the SDK is ready, until it is", () => {
    const seen: string[] = [];
    const stop = onClaudeAgentSdkReady((sdk) => seen.push(sdk.dir));
    expect(seen).toEqual([]);
    publishClaudeAgentSdkReady({ dir: "/x", version: "1.2.3" });
    expect(seen).toEqual(["/x"]);
    publishClaudeAgentSdkReady(undefined);
    expect(claudeAgentSdkReady()).toBeUndefined();
    expect(seen).toEqual(["/x"]);
    stop();
  });

  it("keeps calling the other listeners when one throws", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const seen: string[] = [];
    const stopBad = onClaudeAgentSdkReady(() => {
      throw new Error("listener bug");
    });
    const stopGood = onClaudeAgentSdkReady((sdk) => seen.push(sdk.dir));
    publishClaudeAgentSdkReady({ dir: "/y", version: "1.2.3" });
    expect(seen).toEqual(["/y"]);
    expect(warn).toHaveBeenCalledTimes(1);
    stopBad();
    stopGood();
    warn.mockRestore();
  });
});
