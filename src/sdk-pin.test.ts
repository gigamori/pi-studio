import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseSdkPin, readSdkPin as readPinFile, SDK_PIN_FILE } from "./claude-agent-sdk/pin.ts";

type Pin = { name: string; version: string; integrity: string };
const require = createRequire(import.meta.url);
const {
  SdkPinError,
  parseLockSdkEntry,
  checkProviderVersion,
  readSdkPin,
}: {
  SdkPinError: new (message: string) => Error;
  parseLockSdkEntry(text: string): Pin;
  checkProviderVersion(text: string, pin: Pin): void;
  readSdkPin(root?: string, options?: { checkProvider?: boolean }): Pin;
} = require("../scripts/sdk-pin.cjs");
const { findPackageRoot } = require("../scripts/vsix-entries.cjs") as {
  findPackageRoot(name: string): string;
};

const SCRIPTS = path.join(__dirname, "..", "scripts");
const ROOT = path.join(__dirname, "..");
const DIGEST_A = `sha512-${Buffer.alloc(64, 1).toString("base64")}`;
const DIGEST_B = `sha512-${Buffer.alloc(64, 2).toString("base64")}`;
const made: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-pin-"));
  made.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function lockText(
  options: { packages?: string[]; snapshots?: string[]; omitPackages?: boolean } = {},
): string {
  const lines = [
    "lockfileVersion: '9.0'",
    "",
    "importers:",
    "",
    "  .:",
    "    dependencies:",
    "      '@anthropic-ai/claude-agent-sdk':",
    "        specifier: 0.3.354",
    "",
  ];
  if (options.omitPackages !== true) {
    lines.push("packages:", "");
    for (const block of options.packages ?? []) lines.push(block, "");
  }
  lines.push("snapshots:", "");
  for (const block of options.snapshots ?? []) lines.push(block, "");
  return `${lines.join("\n")}\n`;
}

function entry(
  version: string,
  digest: string = DIGEST_A,
  name = "@anthropic-ai/claude-agent-sdk",
): string {
  return [
    `  '${name}@${version}':`,
    `    resolution: {integrity: ${digest}}`,
    "    engines: {node: '>=18.14.0'}",
  ].join("\n");
}

const platformEntry = entry("0.3.354", DIGEST_B, "@anthropic-ai/claude-agent-sdk-win32-x64");
const unrelated = entry("1.0.0", DIGEST_B, "left-pad");
const suffixedSnapshot =
  "  '@anthropic-ai/claude-agent-sdk@0.3.354(zod@4.3.6)':\n    dependencies:\n      zod: 4.3.6";
const bareSnapshot = "  '@anthropic-ai/claude-agent-sdk@0.3.354':\n    optional: true";

describe("parseLockSdkEntry", () => {
  it("returns the one SDK entry of the packages section", () => {
    const text = lockText({
      packages: [unrelated, platformEntry, entry("0.3.354")],
      snapshots: [suffixedSnapshot, bareSnapshot],
    });
    expect(parseLockSdkEntry(text)).toEqual({
      name: "@anthropic-ai/claude-agent-sdk",
      version: "0.3.354",
      integrity: DIGEST_A,
    });
  });

  it("reads a lock with CRLF line ends the same way", () => {
    const text = lockText({ packages: [platformEntry, entry("0.3.354")] });
    expect(parseLockSdkEntry(text.replace(/\n/g, "\r\n"))).toEqual(parseLockSdkEntry(text));
  });

  it.each([
    ["no SDK entry", lockText({ packages: [unrelated, platformEntry] }), /found 0/],
    [
      "no packages section",
      lockText({ omitPackages: true, snapshots: [suffixedSnapshot] }),
      /no packages: section/,
    ],
    [
      "two versions",
      lockText({ packages: [entry("0.3.353", DIGEST_B), entry("0.3.354")] }),
      /found 2 \(0\.3\.353, 0\.3\.354\)/,
    ],
    [
      "the same entry twice",
      lockText({ packages: [entry("0.3.354"), entry("0.3.354")] }),
      /found 2/,
    ],
    [
      "only a snapshot entry with a peer suffix",
      lockText({ packages: [platformEntry], snapshots: [suffixedSnapshot] }),
      /found 0/,
    ],
    [
      "only a bare snapshot entry",
      lockText({ packages: [platformEntry], snapshots: [bareSnapshot] }),
      /found 0/,
    ],
    [
      "no integrity",
      lockText({
        packages: [
          "  '@anthropic-ai/claude-agent-sdk@0.3.354':\n    resolution: {tarball: https://example.com/x.tgz}",
        ],
      }),
      /no sha512 integrity/,
    ],
    [
      "an entry with nothing after it",
      lockText({ packages: ["  '@anthropic-ai/claude-agent-sdk@0.3.354':"] }),
      /no sha512 integrity/,
    ],
    [
      "a sha1 integrity",
      lockText({ packages: [entry("0.3.354", "sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=")] }),
      /no sha512 integrity/,
    ],
    [
      "a sha512 integrity that is too short",
      lockText({ packages: [entry("0.3.354", "sha512-AAAA")] }),
      /64-byte/,
    ],
    ["a prerelease version", lockText({ packages: [entry("0.3.354-beta.1")] }), /found 0/],
    [
      "the entry only inside another section",
      `importers:\n\n${entry("0.3.354")}\n\npackages:\n\n${platformEntry}\n`,
      /found 0/,
    ],
  ])("fails on %s", (_title, text, message) => {
    let caught: unknown;
    try {
      parseLockSdkEntry(text);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SdkPinError);
    expect((caught as Error).message).toMatch(message);
  });
});

describe("checkProviderVersion", () => {
  const pin: Pin = {
    name: "@anthropic-ai/claude-agent-sdk",
    version: "0.3.354",
    integrity: DIGEST_A,
  };
  const manifest = (dependency: unknown): string =>
    JSON.stringify({
      name: "@gigamori/pi-claude-agent-sdk",
      version: "0.1.2",
      dependencies: { "@anthropic-ai/claude-agent-sdk": dependency },
    });

  it("accepts a provider that depends on exactly the pinned version", () => {
    expect(() => checkProviderVersion(manifest("0.3.354"), pin)).not.toThrow();
  });

  it.each([
    ["another version", manifest("0.3.353")],
    ["a range", manifest("^0.3.354")],
    ["no dependency", JSON.stringify({ dependencies: {} })],
    ["no dependencies", "{}"],
    ["text that is not JSON", "{"],
  ])("fails on %s", (_title, text) => {
    expect(() => checkProviderVersion(text, pin)).toThrowError(SdkPinError);
  });
});

describe("readSdkPin on this repository", () => {
  it("returns the version of the SDK that pnpm installed from the lock", () => {
    const pin = readSdkPin();
    const installed = JSON.parse(
      fs.readFileSync(
        path.join(findPackageRoot("@anthropic-ai/claude-agent-sdk"), "package.json"),
        "utf8",
      ),
    ) as { version: string };
    expect(pin.name).toBe("@anthropic-ai/claude-agent-sdk");
    expect(pin.version).toBe(installed.version);
    expect(pin.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    expect(fs.readFileSync(path.join(ROOT, "pnpm-lock.yaml"), "utf8")).toContain(
      `resolution: {integrity: ${pin.integrity}}`,
    );
  });

  it("fails when the installed provider depends on another version", () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), lockText({ packages: [entry("0.3.354")] }));
    const providerDir = path.join(root, "node_modules", "@gigamori", "pi-claude-agent-sdk");
    fs.mkdirSync(providerDir, { recursive: true });
    fs.writeFileSync(
      path.join(providerDir, "package.json"),
      JSON.stringify({
        version: "0.1.0",
        dependencies: { "@anthropic-ai/claude-agent-sdk": "0.3.352" },
      }),
    );
    expect(() => readSdkPin(root)).toThrowError(/depends on .*0\.3\.352.*pins 0\.3\.354/);
    expect(readSdkPin(root, { checkProvider: false }).version).toBe("0.3.354");
    fs.writeFileSync(
      path.join(providerDir, "package.json"),
      JSON.stringify({
        version: "0.1.2",
        dependencies: { "@anthropic-ai/claude-agent-sdk": "0.3.354" },
      }),
    );
    expect(readSdkPin(root).version).toBe("0.3.354");
  });

  it("fails when the provider is not installed or the lock is missing", () => {
    const root = tempDir();
    expect(() => readSdkPin(root)).toThrowError(/cannot read .*pnpm-lock\.yaml/);
    fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), lockText({ packages: [entry("0.3.354")] }));
    expect(() => readSdkPin(root)).toThrowError(/cannot read the installed provider/);
  });
});

describe("the scripts", () => {
  it("print the pin", () => {
    const run = spawnSync(process.execPath, [path.join(SCRIPTS, "sdk-pin.cjs")], {
      encoding: "utf8",
      windowsHide: true,
    });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(readSdkPin());
  });

  it("write-sdk-pin writes the pin file that readSdkPin of the extension reads back", () => {
    const dist = tempDir();
    const run = spawnSync(process.execPath, [path.join(SCRIPTS, "write-sdk-pin.cjs"), dist], {
      encoding: "utf8",
      windowsHide: true,
    });
    expect(run.status, run.stderr).toBe(0);
    expect(fs.existsSync(path.join(dist, SDK_PIN_FILE))).toBe(true);
    expect(readPinFile(dist)).toEqual(readSdkPin());
  });

  it("write-sdk-pin refuses a directory that is not there", () => {
    const run = spawnSync(
      process.execPath,
      [path.join(SCRIPTS, "write-sdk-pin.cjs"), path.join(tempDir(), "missing")],
      { encoding: "utf8", windowsHide: true },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("build first");
  });

  it("build runs write-sdk-pin after copy-assets and before write-build-id", () => {
    const build = (
      JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
        scripts: { build: string };
      }
    ).scripts.build;
    const steps = build.split(" && ");
    const at = (script: string): number =>
      steps.findIndex((step) => step === `node scripts/${script}`);
    expect(at("write-sdk-pin.cjs")).toBeGreaterThan(at("copy-assets.cjs"));
    expect(at("write-sdk-pin.cjs")).toBe(at("write-build-id.cjs") - 1);
    expect(at("copy-assets.cjs")).toBeGreaterThan(-1);
  });
});

describe("parseSdkPin", () => {
  const good = JSON.stringify({
    name: "@anthropic-ai/claude-agent-sdk",
    version: "0.3.354",
    integrity: DIGEST_A,
  });

  it("reads a pin", () => {
    expect(parseSdkPin(good)).toEqual({
      name: "@anthropic-ai/claude-agent-sdk",
      version: "0.3.354",
      integrity: DIGEST_A,
    });
  });

  it.each([
    ["text that is not JSON", "{"],
    ["JSON that is not an object", "[]"],
    [
      "another package name",
      JSON.stringify({ name: "left-pad", version: "1.0.0", integrity: DIGEST_A }),
    ],
    [
      "a version with a prerelease",
      JSON.stringify({
        name: "@anthropic-ai/claude-agent-sdk",
        version: "0.3.354-beta",
        integrity: DIGEST_A,
      }),
    ],
    [
      "a version that could climb out of a directory",
      JSON.stringify({
        name: "@anthropic-ai/claude-agent-sdk",
        version: "../1.0.0",
        integrity: DIGEST_A,
      }),
    ],
    [
      "no integrity",
      JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk", version: "0.3.354" }),
    ],
    [
      "a sha1 integrity",
      JSON.stringify({
        name: "@anthropic-ai/claude-agent-sdk",
        version: "0.3.354",
        integrity: "sha1-AAAA",
      }),
    ],
    [
      "a short sha512 integrity",
      JSON.stringify({
        name: "@anthropic-ai/claude-agent-sdk",
        version: "0.3.354",
        integrity: "sha512-AAAA",
      }),
    ],
  ])("rejects %s", (_title, text) => {
    expect(() => parseSdkPin(text)).toThrowError();
  });

  it("fails to read a missing file", () => {
    expect(() => readPinFile(tempDir())).toThrowError(/cannot read/);
  });
});
