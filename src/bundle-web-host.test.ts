import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  webHostDirOf,
  webHostCheckoutProblem,
  nodeStepsOf,
  copyBundle,
  excludedPackagesIn,
  readBuildId,
  buildIdProblem,
  missingBundleFiles,
} = require("../scripts/bundle-web-host.cjs");
const {
  findBuildIdMismatch,
  findForbidden,
  findMissingRequired,
} = require("../scripts/vsix-entries.cjs");

const ID = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";

const made: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "bundle-web-host-"));
  made.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of made.splice(0)) {
    const link = join(dir, "pi-studio-web-host", "node_modules", "pi-studio");
    if (existsSync(link)) rmSync(link);
    rmSync(dir, { recursive: true, force: true });
  }
});

function checkouts(): { root: string; studio: string; webHost: string } {
  const root = scratch();
  const studio = join(root, "pi-studio");
  const webHost = join(root, "pi-studio-web-host");
  mkdirSync(studio, { recursive: true });
  mkdirSync(join(webHost, "node_modules"), { recursive: true });
  writeFileSync(join(webHost, "package.json"), "{}");
  return { root, studio, webHost };
}

describe("the web host checkout next to pi-studio", () => {
  it("is the pi-studio-web-host directory beside the repository", () => {
    expect(webHostDirOf(join("a", "pi-studio"))).toBe(
      join(process.cwd(), "a", "pi-studio-web-host"),
    );
  });

  it("refuses a missing checkout, a missing install and a link to another pi-studio", () => {
    const { root, studio, webHost } = checkouts();
    expect(webHostCheckoutProblem(join(root, "absent"), studio)).toMatch(/is not there: check out/);
    expect(webHostCheckoutProblem(webHost, studio)).toMatch(/npm ci --ignore-scripts/);
    const other = join(root, "other-pi-studio");
    mkdirSync(other);
    symlinkSync(other, join(webHost, "node_modules", "pi-studio"), "junction");
    expect(webHostCheckoutProblem(webHost, studio)).toMatch(/not to this pi-studio/);
    rmSync(join(webHost, "node_modules", "pi-studio"));
    symlinkSync(studio, join(webHost, "node_modules", "pi-studio"), "junction");
    expect(webHostCheckoutProblem(webHost, studio)).toBeUndefined();
  });
});

describe("the web host's build steps", () => {
  it("runs the node steps of the real build script", () => {
    const pkg = JSON.parse(
      readFileSync(join(process.cwd(), "..", "pi-studio-web-host", "package.json"), "utf8"),
    );
    const steps = nodeStepsOf(pkg.scripts.build);
    expect(steps.length).toBeGreaterThan(1);
    expect(steps[0]).toEqual(["scripts/clean-dist.cjs"]);
  });

  it("refuses a step that is not a plain node command", () => {
    for (const script of [
      "",
      undefined,
      "npm run build",
      "node a.cjs && rm -rf dist",
      'node "a b.cjs"',
      "node a.cjs; node b.cjs",
      "node a.cjs | tee log",
      "node $X",
      "node",
    ]) {
      expect(() => nodeStepsOf(script), `script ${String(script)}`).toThrow();
    }
  });
});

describe("the copied bundle", () => {
  it("copies everything but source maps and lists what is missing", () => {
    const root = scratch();
    const from = join(root, "from");
    mkdirSync(join(from, "pi", "docs"), { recursive: true });
    writeFileSync(join(from, "web-host.cjs"), "launcher");
    writeFileSync(join(from, "web-host-main.cjs"), "main");
    writeFileSync(join(from, "web-host-main.cjs.map"), "map");
    writeFileSync(join(from, "pi", "docs", "codemode.md"), "doc");
    const to = join(root, "dist", "web-host");
    mkdirSync(to, { recursive: true });
    writeFileSync(join(to, "stale.cjs"), "old");
    copyBundle(from, to);
    expect(existsSync(join(to, "web-host.cjs"))).toBe(true);
    expect(existsSync(join(to, "pi", "docs", "codemode.md"))).toBe(true);
    expect(existsSync(join(to, "web-host-main.cjs.map"))).toBe(false);
    expect(existsSync(join(to, "stale.cjs"))).toBe(false);
    expect(missingBundleFiles(to, ["web-host.cjs", "pi/docs/codemode.md", "worker.js"])).toEqual([
      "worker.js",
    ]);
  });
});

describe("the copied bundle without the Claude Agent SDK", () => {
  const SDK = ["node_modules", "@anthropic-ai", "claude-agent-sdk"];

  function webHostDist(root: string): string {
    const from = join(root, "from");
    mkdirSync(join(from, ...SDK, "node_modules", "zod"), { recursive: true });
    mkdirSync(join(from, "node_modules", "@anthropic-ai", "claude-agent-sdk-win32-x64"), {
      recursive: true,
    });
    mkdirSync(join(from, "node_modules", "quickjs-wasi"), { recursive: true });
    writeFileSync(join(from, ...SDK, "sdk.mjs"), "sdk");
    writeFileSync(join(from, ...SDK, "package.json"), "{}");
    writeFileSync(join(from, ...SDK, "node_modules", "zod", "index.js"), "zod");
    writeFileSync(
      join(from, "node_modules", "@anthropic-ai", "claude-agent-sdk-win32-x64", "claude.exe"),
      "binary",
    );
    writeFileSync(join(from, "node_modules", "quickjs-wasi", "package.json"), "{}");
    writeFileSync(join(from, "web-host.cjs"), "launcher");
    return from;
  }

  it("leaves out the SDK and its platform packages, and the scope directory they leave empty", () => {
    const root = scratch();
    const to = join(root, "to");
    copyBundle(webHostDist(root), to);
    expect({
      sdk: existsSync(join(to, ...SDK)),
      platform: existsSync(join(to, "node_modules", "@anthropic-ai", "claude-agent-sdk-win32-x64")),
      scope: existsSync(join(to, "node_modules", "@anthropic-ai")),
      quickjs: existsSync(join(to, "node_modules", "quickjs-wasi", "package.json")),
      launcher: existsSync(join(to, "web-host.cjs")),
      left: excludedPackagesIn(to),
    }).toEqual({
      sdk: false,
      platform: false,
      scope: false,
      quickjs: true,
      launcher: true,
      left: [],
    });
  });

  it("keeps another package of the same scope", () => {
    const root = scratch();
    const from = webHostDist(root);
    mkdirSync(join(from, "node_modules", "@anthropic-ai", "other"), { recursive: true });
    writeFileSync(join(from, "node_modules", "@anthropic-ai", "other", "index.js"), "other");
    const to = join(root, "to");
    copyBundle(from, to);
    expect(existsSync(join(to, "node_modules", "@anthropic-ai", "other", "index.js"))).toBe(true);
  });

  it("names the SDK that a copy still holds", () => {
    const root = scratch();
    const from = webHostDist(root);
    expect(excludedPackagesIn(from)).toEqual(["node_modules/@anthropic-ai/claude-agent-sdk"]);
    expect(excludedPackagesIn(join(root, "absent"))).toEqual([]);
  });

  it("does not require a file of the SDK, and still requires the others", () => {
    const root = scratch();
    const to = join(root, "to");
    copyBundle(webHostDist(root), to);
    const required = [
      "web-host.cjs",
      "node_modules/@anthropic-ai/claude-agent-sdk/package.json",
      "node_modules/quickjs-wasi/package.json",
      "node_modules/quickjs-wasi/quickjs.wasm",
    ];
    expect(missingBundleFiles(to, required)).toEqual(["node_modules/quickjs-wasi/quickjs.wasm"]);
  });
});

describe("the build ID", () => {
  it("reads dist/build-id.json and refuses a missing or malformed one", () => {
    const dist = scratch();
    expect(() => readBuildId(dist)).toThrow(/pnpm build/);
    writeFileSync(join(dist, "build-id.json"), JSON.stringify({ buildId: "short" }));
    expect(() => readBuildId(dist)).toThrow(/no build ID/);
    writeFileSync(join(dist, "build-id.json"), JSON.stringify({ buildId: ID }));
    expect(readBuildId(dist)).toBe(ID);
  });

  it("accepts a main bundle with this build's ID only", () => {
    expect(buildIdProblem(`const EMBEDDED_BUILD_ID = "${ID}";`, ID)).toBeUndefined();
    expect(buildIdProblem(`const EMBEDDED_BUILD_ID = "${OTHER}";`, ID)).toMatch(/does not hold/);
    expect(buildIdProblem('const EMBEDDED_BUILD_ID = "__PI_STUDIO_BUILD_ID__";', ID)).toMatch(
      /placeholder/,
    );
  });

  it("is checked in the packaged file as well", () => {
    const json = JSON.stringify({ buildId: ID });
    expect(findBuildIdMismatch(json, `x = "${ID}"`)).toEqual([]);
    expect(findBuildIdMismatch(json, `x = "${OTHER}"`)).toHaveLength(1);
    expect(findBuildIdMismatch(json, 'x = "__PI_STUDIO_BUILD_ID__"')).toHaveLength(1);
    expect(findBuildIdMismatch("{", `x = "${ID}"`)).toHaveLength(1);
  });
});

describe("the package's entries for the Restricted access host", () => {
  it("requires the build ID, the launcher, the main bundle and its worker", () => {
    const missing = findMissingRequired([]).join("\n");
    for (const entry of [
      "extension/dist/build-id.json",
      "extension/dist/web-host/web-host.cjs",
      "extension/dist/web-host/web-host-main.cjs",
      "extension/dist/web-host/worker.js",
    ]) {
      expect(missing).toContain(entry);
    }
  });

  it("lets pi's examples carry src/ beside the host and nothing else", () => {
    expect(findForbidden(["extension/dist/web-host/pi/examples/plugin/src/index.ts"])).toEqual([]);
    expect(findForbidden(["extension/dist/web-host/src/index.ts"])).toHaveLength(1);
    expect(findForbidden(["extension/dist/web-host/web-host-main.cjs.map"])).toHaveLength(1);
  });
});
