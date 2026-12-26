import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = join(import.meta.dirname, "..");
const { findMissingRequired, SDK_BANNER } = require("../scripts/vsix-entries.cjs") as {
  findMissingRequired: (entries: string[]) => string[];
  SDK_BANNER: string;
};
const { renderNotices, REPOSITORY_LICENSE_FILES, PACKAGED_LICENSE_FILES } =
  require("../scripts/third-party-notices.cjs") as {
    renderNotices: (roots: string[], selfRoot: string) => { text: string };
    REPOSITORY_LICENSE_FILES: Map<string, string>;
    PACKAGED_LICENSE_FILES: Map<string, string[]>;
  };
const { readSdkPin } = require("../scripts/sdk-pin.cjs") as {
  readSdkPin: (
    root: string,
    options: { checkProvider: boolean },
  ) => { name: string; version: string; integrity: string };
};

const BUILD_ID = "0123456789abcdef0123456789abcdef";
const EXTENSION = "extension/dist/extension.cjs";
const WEB_HOST_MAIN = "extension/dist/web-host/web-host-main.cjs";
const BEDROCK = "extension/dist/bedrock.cjs";
const PIN = "extension/dist/claude-agent-sdk-pin.json";
const NOTICES = "extension/dist/THIRD-PARTY-NOTICES.txt";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const hasUnzip = spawnSync("unzip", ["-v"], { windowsHide: true }).status === 0;

function zipOf(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, "utf8");
    const data = Buffer.from(content, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    parts.push(local, nameBytes, data);
    central.push(entry, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

function noticesText(): string {
  const dir = mkdtempSync(join(tmpdir(), "check-vsix-notices-"));
  made.push(dir);
  const roots: string[] = [];
  for (const name of REPOSITORY_LICENSE_FILES.keys()) {
    if (PACKAGED_LICENSE_FILES.has(name)) continue;
    const root = join(dir, ...name.split("/"));
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name, version: "1.0.0", license: "MIT" }),
    );
    roots.push(root);
  }
  for (const name of PACKAGED_LICENSE_FILES.keys()) {
    roots.push(realpathSync(join(ROOT, "node_modules", ...name.split("/"))));
  }
  return renderNotices(roots, ROOT).text;
}

let cleanBase: Record<string, string> | undefined;
function cleanPackage(): Record<string, string> {
  if (cleanBase === undefined) {
    const files: Record<string, string> = {};
    for (const hit of findMissingRequired([])) files[hit.split("  ")[0] as string] = "x";
    files[EXTENSION] = 'const bedrock = "bedrock.cjs";\n';
    files[BEDROCK] = "ConverseStreamCommand\n";
    files["extension/dist/build-id.json"] = JSON.stringify({ buildId: BUILD_ID });
    files[WEB_HOST_MAIN] = `const EMBEDDED_BUILD_ID = "${BUILD_ID}";\n`;
    files[PIN] = `${JSON.stringify(readSdkPin(ROOT, { checkProvider: false }))}\n`;
    files[NOTICES] = noticesText();
    cleanBase = files;
  }
  return { ...cleanBase };
}

function check(files: Record<string, string>): { status: number | null; output: string } {
  const dir = mkdtempSync(join(tmpdir(), "check-vsix-test-"));
  made.push(dir);
  const file = join(dir, "pi-studio.vsix");
  writeFileSync(file, zipOf(files));
  const run = spawnSync(process.execPath, [join(ROOT, "scripts", "check-vsix.cjs"), file], {
    encoding: "utf8",
    windowsHide: true,
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

describe.skipIf(!hasUnzip)("check-vsix on a package without the Claude Agent SDK", () => {
  it("passes a package that has every required entry, no SDK and the lock's pin", () => {
    const result = check(cleanPackage());
    expect(result.output).toContain("[check-vsix] OK");
    expect(result.status).toBe(0);
  });

  it("fails a package that carries the SDK at its path in the package", () => {
    const sdk = "extension/dist/node_modules/@anthropic-ai/claude-agent-sdk";
    const result = check({
      ...cleanPackage(),
      [`${sdk}/package.json`]: "{}",
      [`${sdk}/sdk.mjs`]: `// (c) Anthropic PBC. ${SDK_BANNER}.\n`,
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`${sdk}/package.json  [Claude Agent SDK`);
    expect(result.output).toContain(`${sdk}/sdk.mjs  [Claude Agent SDK`);
    expect(result.output).toContain(`${sdk}/sdk.mjs  [carries the Claude Agent SDK`);
  });

  it("fails a package that carries a platform package of the SDK", () => {
    const result = check({
      ...cleanPackage(),
      "extension/dist/node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe": "x",
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain("claude-agent-sdk-win32-x64/claude.exe  [Claude Agent SDK");
  });

  it("fails a package whose file at another path holds the SDK's banner", () => {
    const result = check({
      ...cleanPackage(),
      "extension/dist/vendor/renamed-sdk.js": `/*! ${SDK_BANNER} */\nexport {};\n`,
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      "extension/dist/vendor/renamed-sdk.js  [carries the Claude Agent SDK (its banner sentence)]",
    );
  });

  it("fails a bundle that holds the SDK's banner sentence", () => {
    const result = check({
      ...cleanPackage(),
      [EXTENSION]: `const bedrock = "bedrock.cjs";\n// ${SDK_BANNER}\n`,
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      "extension/dist/extension.cjs  [carries the Claude Agent SDK (its banner sentence)]",
    );
  });

  it("fails when the notices list the SDK, whose license text holds the banner", () => {
    const result = check({
      ...cleanPackage(),
      [NOTICES]: `${noticesText()}\n--- LICENSE.md ---\n\n(c) Anthropic PBC. ${SDK_BANNER}.\n`,
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`${NOTICES}  [carries the Claude Agent SDK`);
  });

  it.each([
    ["the extension bundle", EXTENSION, 'const bedrock = "bedrock.cjs";\n'],
    ["the web host's main bundle", WEB_HOST_MAIN, `const EMBEDDED_BUILD_ID = "${BUILD_ID}";\n`],
  ])("fails %s when a line at the margin requires the SDK at load", (_name, entry, head) => {
    const result = check({
      ...cleanPackage(),
      [entry]: `${head}\nlet _anthropic_ai_claude_agent_sdk = require("@anthropic-ai/claude-agent-sdk");\n`,
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`${entry}  [requires the Claude Agent SDK at load (line 3)]`);
  });

  it("passes a bundle that loads the SDK only inside a function", () => {
    const result = check({
      ...cleanPackage(),
      [EXTENSION]: `const bedrock = "bedrock.cjs";\nasync function load() {\n\tconst module = await import("@anthropic-ai/claude-agent-sdk");\n\treturn module;\n}\n`,
    });
    expect(result.output).toContain("[check-vsix] OK");
    expect(result.status).toBe(0);
  });

  it.each([
    ["version", { version: "0.0.1" }],
    ["integrity", { integrity: `sha512-${"A".repeat(86)}==` }],
    ["name", { name: "@anthropic-ai/other" }],
  ])("fails a package whose pin has another %s than the lock's", (field, change) => {
    const result = check({
      ...cleanPackage(),
      [PIN]: JSON.stringify({ ...readSdkPin(ROOT, { checkProvider: false }), ...change }),
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`${PIN}  [${field} `);
  });

  it("fails a package whose pin is not JSON", () => {
    const result = check({ ...cleanPackage(), [PIN]: "{" });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`${PIN}  [not JSON]`);
  });

  it("fails a package without the pin", () => {
    const files = cleanPackage();
    delete files[PIN];
    const result = check(files);
    expect(result.status).toBe(1);
    expect(result.output).toContain(`${PIN}  [required entry missing]`);
  });
});
