import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { copyPackageDir, findPackageRoot } = require("../scripts/vsix-entries.cjs") as {
  copyPackageDir: (src: string, dst: string) => void;
  findPackageRoot: (specifier: string) => string;
};

const PROBE = join(import.meta.dirname, "..", "scripts", "sdk-import-probe.mjs");
const SDK = "@anthropic-ai/claude-agent-sdk";
const COPY_TIMEOUT_MS = 60_000;

type Probe = {
  imported: boolean;
  exports: string[];
  mcp: { type: string; name: string; hasInstance: boolean } | null;
  violations: Array<{ specifier: string; from?: string; to?: string; error?: string }>;
  resolutions: string[];
  error: string | null;
};

function probe(sdkDir: string, zodDir: string | undefined, entry?: string): Probe {
  const args = [PROBE, sdkDir, zodDir ?? "", entry ?? "sdk.mjs"];
  const run = spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true });
  expect(run.status, run.stderr).toBe(0);
  return JSON.parse(run.stdout) as Probe;
}

function hostZodDir(): string {
  const provider = realpathSync(
    join(import.meta.dirname, "..", "node_modules", "@gigamori", "pi-claude-agent-sdk"),
  );
  return dirname(createRequire(join(provider, "package.json")).resolve("zod/package.json"));
}

const made: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "sdk-isolated-import-"));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the probe of an isolated import", () => {
  it("reports a package that a file of the SDK directory needs from outside it", () => {
    const root = scratch();
    const sdkDir = join(root, "outer", "sdk");
    const peerDir = join(root, "outer", "node_modules", "canary-peer");
    mkdirSync(sdkDir, { recursive: true });
    mkdirSync(peerDir, { recursive: true });
    writeFileSync(
      join(peerDir, "package.json"),
      '{"name":"canary-peer","version":"1.0.0","type":"module","main":"index.js"}',
    );
    writeFileSync(join(peerDir, "index.js"), "export const marker = 1;\n");
    writeFileSync(
      join(sdkDir, "sdk.mjs"),
      'import { marker } from "canary-peer";\nexport const seen = marker;\n',
    );

    const result = probe(sdkDir, undefined);

    expect(result.imported).toBe(true);
    expect(result.violations.map((violation) => violation.specifier)).toEqual(["canary-peer"]);
  });

  it("reports a package that is not there at all", () => {
    const root = scratch();
    const sdkDir = join(root, "sdk");
    mkdirSync(sdkDir, { recursive: true });
    writeFileSync(join(sdkDir, "sdk.mjs"), 'import "absent-peer-package";\n');

    const result = probe(sdkDir, undefined);

    expect(result.imported).toBe(false);
    expect(result.violations).toEqual([
      expect.objectContaining({ specifier: "absent-peer-package", error: "ERR_MODULE_NOT_FOUND" }),
    ]);
  });

  it("reports nothing for a package that imports only its own files and Node's", () => {
    const root = scratch();
    const sdkDir = join(root, "sdk");
    mkdirSync(sdkDir, { recursive: true });
    writeFileSync(
      join(sdkDir, "inner.mjs"),
      'import { sep } from "node:path";\nexport const inner = sep;\n',
    );
    writeFileSync(
      join(sdkDir, "sdk.mjs"),
      'import { inner } from "./inner.mjs";\nexport const seen = inner;\n',
    );

    const result = probe(sdkDir, undefined);

    expect({
      imported: result.imported,
      violations: result.violations,
      resolutions: result.resolutions,
    }).toEqual({
      imported: true,
      violations: [],
      resolutions: ["./inner.mjs"],
    });
  });
});

describe("the Claude Agent SDK copied into a directory of its own", () => {
  function isolatedSdk(): string {
    const sdkDir = join(scratch(), "sdk");
    copyPackageDir(findPackageRoot(SDK), sdkDir);
    return sdkDir;
  }

  it(
    "imports its main entry with the host's zod alone and builds an MCP server, resolving nothing outside its directory",
    () => {
      const result = probe(isolatedSdk(), hostZodDir());

      expect(result).toEqual({
        imported: true,
        exports: ["query:function", "createSdkMcpServer:function", "tool:function"],
        mcp: { type: "sdk", name: "cc", hasInstance: true },
        violations: [],
        resolutions: [],
        error: null,
      });
    },
    COPY_TIMEOUT_MS,
  );

  it.skipIf(!existsSync(join(findPackageRoot(SDK), "core.mjs")))(
    "reports the peer package its core entry needs, which the provider never loads, whether or not a directory above provides it",
    () => {
      const result = probe(isolatedSdk(), undefined, "core.mjs");

      expect(result.violations.map((violation) => violation.specifier)).toContain(
        "@modelcontextprotocol/sdk/server/mcp.js",
      );
    },
    COPY_TIMEOUT_MS,
  );
});
