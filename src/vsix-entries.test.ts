import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import config from "../rolldown.config.ts";

type SchemaPatch = { file: string; pointer: string; from: unknown; to: unknown };

const {
  findForbidden,
  findMissingRequired,
  findBedrockPlacement,
  copyVendorTree,
  copyPiReference,
  copyPiSchemas,
  PI_SCHEMA_FILES,
  PI_SCHEMA_PATCHES,
  copyPackageDir,
  copyRuntimePackages,
  findPackageRoot,
  RUNTIME_SPECIFIERS,
  PACKAGE_EXCLUDED_SPECIFIERS,
  SDK_BANNER,
  hasSdkBanner,
  findEagerSdkRequire,
  findPinMismatch,
  isExcludedPackagePath,
  localPathNeedles,
  findContentHits,
} = createRequire(import.meta.url)("../scripts/vsix-entries.cjs") as {
  findForbidden: (entries: string[]) => string[];
  findMissingRequired: (entries: string[]) => string[];
  findBedrockPlacement: (extensionText: string, bedrockText: string) => string[];
  copyVendorTree: (src: string, dst: string) => void;
  copyPiReference: (codingAgentDir: string, piDir: string) => { docs: number; examples: number };
  copyPiSchemas: (codingAgentDir: string, schemasDir: string, patches?: SchemaPatch[]) => number;
  PI_SCHEMA_FILES: string[];
  PI_SCHEMA_PATCHES: SchemaPatch[];
  copyPackageDir: (src: string, dst: string) => void;
  findPackageRoot: (specifier: string) => string;
  copyRuntimePackages: (
    outRoot: string,
    options?: { exclude?: string[] },
  ) => Array<{ spec: string; root: string; bytes: number }>;
  RUNTIME_SPECIFIERS: string[];
  PACKAGE_EXCLUDED_SPECIFIERS: string[];
  SDK_BANNER: string;
  hasSdkBanner: (text: string) => boolean;
  findEagerSdkRequire: (text: string) => number | undefined;
  findPinMismatch: (
    pinText: string,
    lockPin: { name: string; version: string; integrity: string },
  ) => string[];
  isExcludedPackagePath: (entry: string) => boolean;
  localPathNeedles: (roots: string[]) => string[];
  findContentHits: (text: string, needles: string[]) => string[];
};

const COPY_TIMEOUT_MS = 60_000;

const BUILD_ROOTS = ["C:\\path\\to\\workspace", "C:\\Users\\<user>"];

const VENDOR = "extension/dist/taskflow/vendor/taskflow";

describe("VSIX entry rules", () => {
  it("rejects Python bytecode shipped under the taskflow vendor tree", () => {
    const entries = [
      `${VENDOR}/hooks/__pycache__/session_init.cpython-312.pyc`,
      `${VENDOR}/scripts/stray.pyc`,
    ];

    expect(findForbidden(entries)).toHaveLength(2);
  });

  it("rejects Python bytecode anywhere in the package", () => {
    const entries = [
      "extension/dist/node_modules/@gigamori/pi-llm-wiki/llmwiki/__pycache__/cli.cpython-312.pyc",
    ];

    expect(findForbidden(entries)).toHaveLength(1);
  });

  it("rejects node_modules/.bin shims in the package", () => {
    const entries = ["extension/dist/node_modules/quickjs-wasi/node_modules/.bin/quickjs-tool"];

    expect(findForbidden(entries)).toHaveLength(1);
  });

  it("keeps the vendored scripts directory while still rejecting source maps and repo scripts", () => {
    const allowed = [`${VENDOR}/scripts/rebuild_progress.py`, `${VENDOR}/hooks/session_init.py`];
    const rejected = [`${VENDOR}/hooks/hook.js.map`, "extension/scripts/build.cjs"];

    expect({ allowed: findForbidden(allowed), rejected: findForbidden(rejected).length }).toEqual({
      allowed: [],
      rejected: 2,
    });
  });
});

describe("VSIX pi examples", () => {
  const EXAMPLES = "extension/dist/pi/examples";

  it("keeps the sources of pi's example plugin, which sit in a src/ directory", () => {
    expect(
      findForbidden([
        `${EXAMPLES}/plugins/pi-example-plugin/src/index.ts`,
        `${EXAMPLES}/extensions/subagent/index.ts`,
      ]),
    ).toEqual([]);
  });

  it("still rejects a src/ outside pi's examples and the other patterns inside them", () => {
    const rejected = [
      "extension/dist/pi/src/index.ts",
      "extension/dist/pi/examples-extra/src/index.ts",
      "extension/dist/src/index.ts",
      `${EXAMPLES}/plugins/pi-example-plugin/index.js.map`,
      `${EXAMPLES}/scripts/build.cjs`,
      `${EXAMPLES}/sdk/__pycache__/x.pyc`,
    ];
    expect(findForbidden(rejected).map((hit) => hit.split("  ")[0])).toEqual(rejected);
  });
});

describe("VSIX required entries", () => {
  const BEDROCK = "extension/dist/bedrock.cjs";
  const WORKER = "extension/dist/worker.js";
  const QUICKJS_PACKAGE = "extension/dist/node_modules/quickjs-wasi/package.json";
  const QUICKJS_WASM = "extension/dist/node_modules/quickjs-wasi/quickjs.wasm";
  const IMAGE_WORKER = "extension/dist/image-resize-worker.js";
  const PHOTON_WASM = "extension/dist/photon_rs_bg.wasm";
  const CODEMODE_GUIDE = "extension/dist/pi/docs/codemode.md";
  const PI_README = "extension/dist/pi/README.md";
  const PI_CHANGELOG = "extension/dist/pi/CHANGELOG.md";
  const NOTICES = "extension/dist/THIRD-PARTY-NOTICES.txt";
  const WEB_THEME = "extension/dist/web-theme.css";
  const ENV_SKILL_SCRIPT = "extension/dist/skills/pi-studio-env/pi-studio-env.mjs";
  const PARSER_RUNTIME_WASM = "extension/dist/web-tree-sitter.wasm";
  const BASH_GRAMMAR_WASM = "extension/dist/tree-sitter-bash.wasm";
  const SDK_PIN = "extension/dist/claude-agent-sdk-pin.json";
  const EXPORT_HTML = [
    "extension/dist/core/export-html/template.html",
    "extension/dist/core/export-html/template.css",
    "extension/dist/core/export-html/template.js",
    "extension/dist/core/export-html/vendor/marked.min.js",
    "extension/dist/core/export-html/vendor/highlight.min.js",
    "extension/dist/core/export-html/vendor/marked-cjk-friendly.min.js",
  ];
  const SCHEMAS = ["settings", "models", "keybindings", "theme", "mcp"].map(
    (name) => `extension/dist/schemas/${name}.schema.json`,
  );
  const RESTRICTED_HOST = [
    "extension/dist/build-id.json",
    "extension/dist/web-host/web-host.cjs",
    "extension/dist/web-host/web-host-main.cjs",
    "extension/dist/web-host/worker.js",
  ];
  const complete = [
    SDK_PIN,
    "extension/package.json",
    "extension/dist/extension.cjs",
    BEDROCK,
    WORKER,
    QUICKJS_PACKAGE,
    QUICKJS_WASM,
    IMAGE_WORKER,
    PHOTON_WASM,
    CODEMODE_GUIDE,
    PI_README,
    PI_CHANGELOG,
    NOTICES,
    WEB_THEME,
    ENV_SKILL_SCRIPT,
    PARSER_RUNTIME_WASM,
    BASH_GRAMMAR_WASM,
    ...EXPORT_HTML,
    ...SCHEMAS,
    ...RESTRICTED_HOST,
  ];

  it("accepts a package that carries the Bedrock bundle, the codemode worker, the QuickJS wasm, the image resize worker with its Photon wasm, pi's codemode guide, pi's README, pi's CHANGELOG, the third-party notices, the browser page's theme, the pi-studio-env skill script, the two wasm files of the bash parser, the six files of pi's HTML export and the five JSON schemas of pi's files", () => {
    expect(findMissingRequired(complete)).toEqual([]);
  });

  it("reports each required entry when it is missing", () => {
    const without = (entry: string) => complete.filter((e) => e !== entry);
    expect({
      sdkPin: findMissingRequired(without(SDK_PIN)),
      bedrock: findMissingRequired(without(BEDROCK)),
      worker: findMissingRequired(without(WORKER)),
      wasm: findMissingRequired(without(QUICKJS_WASM)),
      packageJson: findMissingRequired(without(QUICKJS_PACKAGE)),
      imageWorker: findMissingRequired(without(IMAGE_WORKER)),
      photonWasm: findMissingRequired(without(PHOTON_WASM)),
      codemodeGuide: findMissingRequired(without(CODEMODE_GUIDE)),
      piReadme: findMissingRequired(without(PI_README)),
      piChangelog: findMissingRequired(without(PI_CHANGELOG)),
      notices: findMissingRequired(without(NOTICES)),
      webTheme: findMissingRequired(without(WEB_THEME)),
      envSkillScript: findMissingRequired(without(ENV_SKILL_SCRIPT)),
      parserRuntimeWasm: findMissingRequired(without(PARSER_RUNTIME_WASM)),
      bashGrammarWasm: findMissingRequired(without(BASH_GRAMMAR_WASM)),
      exportHtml: EXPORT_HTML.map((entry) => findMissingRequired(without(entry))),
      schemas: SCHEMAS.map((entry) => findMissingRequired(without(entry))),
      restrictedHost: RESTRICTED_HOST.map((entry) => findMissingRequired(without(entry))),
    }).toEqual({
      sdkPin: [`${SDK_PIN}  [required entry missing]`],
      bedrock: [`${BEDROCK}  [required entry missing]`],
      worker: [`${WORKER}  [required entry missing]`],
      wasm: [`${QUICKJS_WASM}  [required entry missing]`],
      packageJson: [`${QUICKJS_PACKAGE}  [required entry missing]`],
      imageWorker: [`${IMAGE_WORKER}  [required entry missing]`],
      photonWasm: [`${PHOTON_WASM}  [required entry missing]`],
      codemodeGuide: [`${CODEMODE_GUIDE}  [required entry missing]`],
      piReadme: [`${PI_README}  [required entry missing]`],
      piChangelog: [`${PI_CHANGELOG}  [required entry missing]`],
      notices: [`${NOTICES}  [required entry missing]`],
      webTheme: [`${WEB_THEME}  [required entry missing]`],
      envSkillScript: [`${ENV_SKILL_SCRIPT}  [required entry missing]`],
      parserRuntimeWasm: [`${PARSER_RUNTIME_WASM}  [required entry missing]`],
      bashGrammarWasm: [`${BASH_GRAMMAR_WASM}  [required entry missing]`],
      exportHtml: EXPORT_HTML.map((entry) => [`${entry}  [required entry missing]`]),
      schemas: SCHEMAS.map((entry) => [`${entry}  [required entry missing]`]),
      restrictedHost: RESTRICTED_HOST.map((entry) => [`${entry}  [required entry missing]`]),
    });
  });

  it("does not take an entry of the same name elsewhere for the required one", () => {
    const misplaced = [
      "extension/package.json",
      "extension/dist/bedrock/bedrock.cjs",
      "extension/dist/taskflow/worker.js",
      "extension/dist/node_modules/other/quickjs.wasm",
      QUICKJS_PACKAGE,
      "extension/dist/taskflow/image-resize-worker.js",
      "extension/dist/node_modules/photon/photon_rs_bg.wasm",
      "extension/docs/codemode.md",
      "extension/dist/docs/codemode.md",
      "extension/README.md",
      "extension/CHANGELOG.md",
      "extension/dist/pi/docs/CHANGELOG.md",
      "extension/dist/pi/docs/README.md",
      "extension/THIRD-PARTY-NOTICES.txt",
      "extension/src/web/web-theme.css",
      "extension/dist/pi-studio-env.mjs",
      "extension/dist/skills/pi-studio-env.mjs",
      "extension/dist/skills/pi-studio-env/pi-studio-env.cjs",
      "extension/dist/node_modules/web-tree-sitter/web-tree-sitter.wasm",
      "extension/dist/node_modules/tree-sitter-bash/tree-sitter-bash.wasm",
      "extension/dist/template.html",
      "extension/dist/core/export-html/marked-cjk-friendly.min.js",
      "extension/dist/pi/schemas/settings.schema.json",
      "extension/schemas/models.schema.json",
      "extension/dist/schemas/keybindings.json",
      "extension/dist/web-host/build-id.json",
      "extension/dist/web-host/claude-agent-sdk-pin.json",
      "extension/dist/web-host.cjs",
      "extension/dist/web-host-main.cjs",
    ];
    expect(
      findMissingRequired(misplaced),
      "the host loads the workers beside extension.cjs, resolves the QuickJS wasm through quickjs-wasi's own exports, Photon reads its wasm from the directory of the bundle that inlines it, the README at the extension root is pi-studio's, not pi's, pi's HTML export reads its files from dist/core/export-html/ and its vendor/ directory, and package.json's jsonValidation reads the schemas from dist/schemas/ under their own names",
    ).toEqual([
      `${SDK_PIN}  [required entry missing]`,
      `${BEDROCK}  [required entry missing]`,
      `${WORKER}  [required entry missing]`,
      `${QUICKJS_WASM}  [required entry missing]`,
      `${IMAGE_WORKER}  [required entry missing]`,
      `${PHOTON_WASM}  [required entry missing]`,
      `${CODEMODE_GUIDE}  [required entry missing]`,
      `${PI_README}  [required entry missing]`,
      `${PI_CHANGELOG}  [required entry missing]`,
      `${NOTICES}  [required entry missing]`,
      `${WEB_THEME}  [required entry missing]`,
      `${ENV_SKILL_SCRIPT}  [required entry missing]`,
      `${PARSER_RUNTIME_WASM}  [required entry missing]`,
      `${BASH_GRAMMAR_WASM}  [required entry missing]`,
      ...EXPORT_HTML.map((entry) => `${entry}  [required entry missing]`),
      ...SCHEMAS.map((entry) => `${entry}  [required entry missing]`),
      ...RESTRICTED_HOST.map((entry) => `${entry}  [required entry missing]`),
    ]);
  });
});

describe("VSIX without the Claude Agent SDK", () => {
  const SDK_ROOT = "extension/dist/node_modules/@anthropic-ai/claude-agent-sdk";

  it("rejects the SDK and its platform packages under any directory of the package", () => {
    const rejected = [
      `${SDK_ROOT}/package.json`,
      `${SDK_ROOT}/sdk.mjs`,
      `${SDK_ROOT}/node_modules/zod/index.js`,
      `${SDK_ROOT}/`,
      "extension/dist/web-host/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs",
      "extension/dist/node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe",
      "extension/dist/node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64-musl/claude",
      "node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs",
    ];
    expect(findForbidden(rejected).map((hit) => hit.split("  ")[0])).toEqual(rejected);
  });

  it("keeps the pin, the other packages and look-alike names", () => {
    expect(
      findForbidden([
        "extension/dist/claude-agent-sdk-pin.json",
        "extension/dist/node_modules/@anthropic-ai/other/index.js",
        "extension/dist/node_modules/@gigamori/pi-claude-agent-sdk/package.json",
        "extension/dist/node_modules/quickjs-wasi/package.json",
        "extension/dist/claude-agent-sdk/sdk.mjs",
        "extension/dist/pi/docs/node_modules-@anthropic-ai/claude-agent-sdk.md",
      ]),
    ).toEqual([]);
  });

  it("keeps the packages it does not ship external in the extension host bundle, so none is inlined", () => {
    const extensionBundle = [config].flat().find((entry) => entry.input === "src/extension.ts");
    expect(extensionBundle?.external).toEqual(expect.arrayContaining(PACKAGE_EXCLUDED_SPECIFIERS));
  });

  it("names the SDK among the packages the copy of the runtime packages knows", () => {
    expect(PACKAGE_EXCLUDED_SPECIFIERS).toEqual(["@anthropic-ai/claude-agent-sdk"]);
    for (const spec of PACKAGE_EXCLUDED_SPECIFIERS) expect(RUNTIME_SPECIFIERS).toContain(spec);
  });

  it("tells a path inside an excluded package from the same name elsewhere, on either separator", () => {
    expect({
      slash: isExcludedPackagePath("node_modules/@anthropic-ai/claude-agent-sdk"),
      backslash: isExcludedPackagePath("node_modules\\@anthropic-ai\\claude-agent-sdk\\sdk.mjs"),
      platform: isExcludedPackagePath("node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64"),
      scopeOnly: isExcludedPackagePath("node_modules/@anthropic-ai"),
      other: isExcludedPackagePath("node_modules/@anthropic-ai/sdk/index.js"),
      pin: isExcludedPackagePath("claude-agent-sdk-pin.json"),
    }).toEqual({
      slash: true,
      backslash: true,
      platform: true,
      scopeOnly: false,
      other: false,
      pin: false,
    });
  });

  it("finds the banner sentence in the files of the installed SDK package", () => {
    const sdkRoot = findPackageRoot("@anthropic-ai/claude-agent-sdk");
    expect({
      main: hasSdkBanner(readFileSync(join(sdkRoot, "sdk.mjs"), "utf8")),
      license: hasSdkBanner(readFileSync(join(sdkRoot, "LICENSE.md"), "utf8")),
    }).toEqual({ main: true, license: true });
  });

  it("finds the banner sentence in any text and nothing else", () => {
    expect({
      banner: hasSdkBanner(`// (c) Anthropic PBC. All rights reserved. ${SDK_BANNER}.\n`),
      inside: hasSdkBanner(`var a = 1;\n/* ${SDK_BANNER} */\nvar b = 2;`),
      license: hasSdkBanner("MIT License. Permission is hereby granted"),
      urlOnly: hasSdkBanner("https://code.claude.com/docs/en/legal-and-compliance"),
      empty: hasSdkBanner(""),
    }).toEqual({ banner: true, inside: true, license: false, urlOnly: false, empty: false });
  });

  describe("load-time require of the SDK", () => {
    const SDK = '"@anthropic-ai/claude-agent-sdk"';

    it("finds each form rolldown writes at the margin and reports its line", () => {
      const at = (line: string) =>
        findEagerSdkRequire(`"use strict";\nvar x = 1;\n${line}\nvar y = 2;\n`);
      expect({
        let: at(`let _anthropic_ai_claude_agent_sdk = require(${SDK});`),
        const: at(`const sdk = require(${SDK});`),
        var: at(`var sdk = require(${SDK});`),
        interop: at(`const sdk = __toESM(require(${SDK}));`),
        bare: at(`require(${SDK});`),
        subpath: at(`let core = require("@anthropic-ai/claude-agent-sdk/core");`),
      }).toEqual({ let: 3, const: 3, var: 3, interop: 3, bare: 3, subpath: 3 });
    });

    it("counts the lines of a file with CRLF line ends the same way", () => {
      expect(findEagerSdkRequire(`a\r\nb\r\nlet s = require(${SDK});\r\n`)).toBe(3);
    });

    it("does not take the lazy loads, strings, comments or other packages for one", () => {
      const lazy = [
        `\tconst module = await import(${SDK});`,
        `\treq = (0, module$1.createRequire)(sdkPackageDir ? (0, path.join)(sdkPackageDir, "package.json") : __import_meta_resolve(${SDK}));`,
        `  let sdk = require(${SDK});`,
        `if (name !== ${SDK}) throw new Error(\`names \${name}\`);`,
        `// let sdk = require(${SDK});`,
        `let sdk = require("@anthropic-ai/claude-agent-sdk-win32-x64");`,
        `let sdk = require("@gigamori/pi-claude-agent-sdk");`,
        `let sdk = lazyRequire(${SDK});`,
      ];
      expect(lazy.map((line) => findEagerSdkRequire(`a\n${line}\nb\n`))).toEqual(
        lazy.map(() => undefined),
      );
    });
  });

  describe("pin of the package", () => {
    const lockPin = {
      name: "@anthropic-ai/claude-agent-sdk",
      version: "0.3.354",
      integrity: `sha512-${"A".repeat(86)}==`,
    };

    it("agrees with the lock's entry", () => {
      expect(findPinMismatch(`${JSON.stringify(lockPin)}\n`, lockPin)).toEqual([]);
    });

    it("names each field that differs", () => {
      const pinned = (change: object) =>
        findPinMismatch(JSON.stringify({ ...lockPin, ...change }), lockPin);
      expect({
        version: pinned({ version: "0.3.353" }).map((hit) => hit.includes("version")),
        integrity: pinned({ integrity: `sha512-${"B".repeat(86)}==` }).map((hit) =>
          hit.includes("integrity"),
        ),
        name: pinned({ name: "@anthropic-ai/other" }).map((hit) => hit.includes("name")),
        all: pinned({ name: "x", version: "y", integrity: "z" }).length,
      }).toEqual({ version: [true], integrity: [true], name: [true], all: 3 });
    });

    it("rejects a pin that is missing a field, not JSON or not an object", () => {
      expect({
        missing: findPinMismatch(
          JSON.stringify({ name: lockPin.name, version: lockPin.version }),
          lockPin,
        ).length,
        text: findPinMismatch("{", lockPin).length,
        array: findPinMismatch("[]", lockPin).length,
        nul: findPinMismatch("null", lockPin).length,
        number: findPinMismatch("3", lockPin).length,
      }).toEqual({ missing: 1, text: 1, array: 1, nul: 1, number: 1 });
    });
  });
});

describe("Bedrock placement", () => {
  const loader = 'const BEDROCK_BUNDLE_FILE = "bedrock.cjs";';
  const sdk = "var ConverseStreamCommand = class extends Command {}";

  it("accepts the AWS SDK in bedrock.cjs with extension.cjs naming that file", () => {
    expect(findBedrockPlacement(loader, sdk)).toEqual([]);
  });

  it("reports an extension bundle that inlines the SDK, lacks the loader, or a Bedrock bundle without the SDK", () => {
    expect({
      inlined: findBedrockPlacement(`${loader}\n${sdk}`, sdk),
      noLoader: findBedrockPlacement("", sdk),
      emptyBedrock: findBedrockPlacement(loader, ""),
    }).toEqual({
      inlined: ["extension/dist/extension.cjs  [carries the Bedrock implementation]"],
      noLoader: ["extension/dist/extension.cjs  [does not name bedrock.cjs]"],
      emptyBedrock: ["extension/dist/bedrock.cjs  [lacks the Bedrock implementation]"],
    });
  });
});

describe("pi reference copy", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  function codingAgentFixture(files: string[]): { root: string; src: string; dst: string } {
    const root = mkdtempSync(join(tmpdir(), "vsix-entries-"));
    roots.push(root);
    const src = join(root, "coding-agent");
    for (const file of files) {
      mkdirSync(dirname(join(src, file)), { recursive: true });
      writeFileSync(join(src, file), "");
    }
    return { root, src, dst: join(root, "dist", "pi") };
  }

  const FILES = [
    "README.md",
    "CHANGELOG.md",
    "docs/codemode.md",
    "docs/sub/guide.md",
    "docs/docs.json",
    "docs/images/shot.png",
    "docs/images/sub/diagram.md",
    "examples/README.md",
    "examples/plugins/pi-example-plugin/src/index.ts",
    "examples/with-deps/node_modules/dep/index.js",
    "examples/sdk/__pycache__/x.cpython-312.pyc",
  ];

  it("copies the README, the Markdown docs without images and the examples without install artifacts", () => {
    const { src, dst } = codingAgentFixture(FILES);

    const counts = copyPiReference(src, dst);

    expect(
      {
        copied: readdirSync(dst, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => relative(dst, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
          .sort(),
        counts,
      },
      "docs.json is not Markdown; images/ is most of the docs' size; node_modules and bytecode are not examples",
    ).toEqual({
      copied: [
        "CHANGELOG.md",
        "README.md",
        "docs/codemode.md",
        "docs/sub/guide.md",
        "examples/README.md",
        "examples/plugins/pi-example-plugin/src/index.ts",
      ],
      counts: { docs: 2, examples: 2 },
    });
  });

  it("replaces a copy that is already there instead of merging into it", () => {
    const { src, dst } = codingAgentFixture(FILES);
    mkdirSync(join(dst, "docs"), { recursive: true });
    writeFileSync(join(dst, "docs", "stale.md"), "");

    copyPiReference(src, dst);

    expect(existsSync(join(dst, "docs", "stale.md"))).toBe(false);
    expect(existsSync(join(dst, "docs", "codemode.md"))).toBe(true);
  });

  it.each([
    ["the docs", ["README.md", "CHANGELOG.md", "examples/README.md"], "docs"],
    ["the examples", ["README.md", "CHANGELOG.md", "docs/codemode.md"], "examples"],
    ["the README", ["CHANGELOG.md", "docs/codemode.md", "examples/README.md"], "README.md"],
    ["the CHANGELOG", ["README.md", "docs/codemode.md", "examples/README.md"], "CHANGELOG.md"],
  ])("throws when %s are not shipped", (_label, files, missing) => {
    const { src, dst } = codingAgentFixture(files);
    expect(() => copyPiReference(src, dst)).toThrow(`${join(src, missing)} not found`);
  });

  it("throws when the codemode guide is not in the docs", () => {
    const { src, dst } = codingAgentFixture([
      "README.md",
      "CHANGELOG.md",
      "docs/other.md",
      "examples/README.md",
    ]);
    expect(
      () => copyPiReference(src, dst),
      "the codemode tool description names this file",
    ).toThrow("codemode.md");
  });

  it(
    "copies the installed coding-agent's README, docs, including the codemode guide, and its examples",
    () => {
      const root = mkdtempSync(join(tmpdir(), "vsix-entries-"));
      roots.push(root);
      const codingAgent = realpathSync(
        join(import.meta.dirname, "..", "node_modules", "@earendil-works", "pi-coding-agent"),
      );

      const counts = copyPiReference(codingAgent, join(root, "pi"));

      expect(existsSync(join(root, "pi", "docs", "codemode.md"))).toBe(true);
      expect(readFileSync(join(root, "pi", "README.md"), "utf8")).toBe(
        readFileSync(join(codingAgent, "README.md"), "utf8"),
      );
      expect(readFileSync(join(root, "pi", "CHANGELOG.md"), "utf8")).toBe(
        readFileSync(join(codingAgent, "CHANGELOG.md"), "utf8"),
      );
      expect(counts.docs).toBeGreaterThan(0);
      expect(counts.examples).toBeGreaterThan(0);
      expect(existsSync(join(root, "pi", "docs", "images"))).toBe(false);
    },
    COPY_TIMEOUT_MS,
  );
});

describe("pi schema copy", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  function schemasFixture(files: string[]): { src: string; dst: string } {
    const root = mkdtempSync(join(tmpdir(), "vsix-entries-"));
    roots.push(root);
    const src = join(root, "coding-agent");
    for (const file of files) {
      mkdirSync(dirname(join(src, "schemas", file)), { recursive: true });
      writeFileSync(join(src, "schemas", file), "{}");
    }
    return { src, dst: join(root, "dist", "schemas") };
  }

  function listed(dir: string): string[] {
    return readdirSync(dir).sort();
  }

  it("copies the schema files of schemas/ and nothing else", () => {
    const { src, dst } = schemasFixture([...PI_SCHEMA_FILES, "extra.schema.json", "README.md"]);

    const count = copyPiSchemas(src, dst, []);

    expect({ count, copied: listed(dst) }).toEqual({
      count: 6,
      copied: [...PI_SCHEMA_FILES, "extra.schema.json"].sort(),
    });
  });

  it("replaces a copy that is already there instead of merging into it", () => {
    const { src, dst } = schemasFixture(PI_SCHEMA_FILES);
    mkdirSync(dst, { recursive: true });
    writeFileSync(join(dst, "stale.schema.json"), "{}");

    copyPiSchemas(src, dst, []);

    expect(listed(dst)).toEqual([...PI_SCHEMA_FILES].sort());
  });

  it.each(PI_SCHEMA_FILES)("throws when coding-agent does not ship %s", (missing) => {
    const { src, dst } = schemasFixture(PI_SCHEMA_FILES.filter((file) => file !== missing));
    expect(
      () => copyPiSchemas(src, dst),
      "package.json's jsonValidation points at this file, so the build must not go on without it",
    ).toThrow(`${join(src, "schemas", missing)} not found`);
  });

  it("throws when coding-agent ships no schemas directory", () => {
    const { src, dst } = schemasFixture([]);
    expect(() => copyPiSchemas(src, dst)).toThrow("not found");
  });

  it("copies the installed coding-agent's schemas byte for byte, except the rows of PI_SCHEMA_PATCHES, each one valid JSON", () => {
    const root = mkdtempSync(join(tmpdir(), "vsix-entries-"));
    roots.push(root);
    const codingAgent = realpathSync(
      join(import.meta.dirname, "..", "node_modules", "@earendil-works", "pi-coding-agent"),
    );
    const dst = join(root, "schemas");

    copyPiSchemas(codingAgent, dst);

    for (const file of PI_SCHEMA_FILES) {
      const copied = readFileSync(join(dst, file), "utf8");
      const original = readFileSync(join(codingAgent, "schemas", file), "utf8");
      const rows = PI_SCHEMA_PATCHES.filter((row) => row.file === file);
      if (rows.length === 0) {
        expect(copied, file).toBe(original);
      } else {
        const expected = JSON.parse(original);
        for (const row of rows) {
          const [parent, key] = pointerParent(expected, row.pointer);
          parent[key] = row.to;
        }
        expect(copied, `${file} is pi's file with the rows applied`).toBe(
          `${JSON.stringify(expected, null, 2)}\n`,
        );
      }
      expect(() => JSON.parse(copied), file).not.toThrow();
    }
  });

  function pointerParent(doc: unknown, pointer: string): [Record<string, unknown>, string] {
    const tokens = pointer
      .split("/")
      .slice(1)
      .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
    const key = tokens.pop() as string;
    let parent = doc as Record<string, unknown>;
    for (const token of tokens) parent = parent[token] as Record<string, unknown>;
    return [parent, key];
  }

  function pointerGet(doc: unknown, pointer: string): unknown {
    const [parent, key] = pointerParent(doc, pointer);
    return parent[key];
  }

  function mcpFixture(mcpSchema: unknown): { src: string; dst: string } {
    const fixture = schemasFixture(PI_SCHEMA_FILES);
    writeFileSync(join(fixture.src, "schemas", "mcp.schema.json"), JSON.stringify(mcpSchema));
    return fixture;
  }

  it("writes pi-studio's exposure default and descriptions into the installed mcp.schema.json", () => {
    const root = mkdtempSync(join(tmpdir(), "vsix-entries-"));
    roots.push(root);
    const codingAgent = realpathSync(
      join(import.meta.dirname, "..", "node_modules", "@earendil-works", "pi-coding-agent"),
    );
    const dst = join(root, "schemas");
    const serverExposureDefaults = [0, 1].map(
      (branch) =>
        `/properties/mcpServers/patternProperties/^[A-Za-z0-9_-]+$/anyOf/${branch}/properties/exposure/default`,
    );

    copyPiSchemas(codingAgent, dst);

    const original = JSON.parse(
      readFileSync(join(codingAgent, "schemas", "mcp.schema.json"), "utf8"),
    );
    const copied = JSON.parse(readFileSync(join(dst, "mcp.schema.json"), "utf8"));
    expect(
      serverExposureDefaults.map((pointer) => pointerGet(original, pointer)),
      "pi ships codemode as the default of a server's exposure; the patch is what changes it",
    ).toEqual(["codemode", "codemode"]);
    expect(serverExposureDefaults.map((pointer) => pointerGet(copied, pointer))).toEqual([
      "direct",
      "direct",
    ]);
    const rows = PI_SCHEMA_PATCHES.filter((row) => row.file === "mcp.schema.json");
    expect(rows.length).toBeGreaterThan(serverExposureDefaults.length);
    const expected = structuredClone(original);
    for (const row of rows) {
      expect(pointerGet(original, row.pointer), row.pointer).toBe(row.from);
      expect(pointerGet(copied, row.pointer), row.pointer).toBe(row.to);
      const [parent, key] = pointerParent(expected, row.pointer);
      parent[key] = row.to;
    }
    expect(copied, "nothing but the rows of PI_SCHEMA_PATCHES differs from pi's file").toEqual(
      expected,
    );
  });

  it("throws when the value at a patch's pointer is not the one pi shipped", () => {
    const row = { file: "mcp.schema.json", pointer: "/a/b", from: "codemode", to: "direct" };
    const changed = mcpFixture({ a: { b: "deferred" } });

    expect(() => copyPiSchemas(changed.src, changed.dst, [row])).toThrow(
      /mcp\.schema\.json \/a\/b: the value is "deferred", not "codemode"/,
    );

    const shipped = mcpFixture({ a: { b: "codemode" } });
    copyPiSchemas(shipped.src, shipped.dst, [row]);
    expect(
      JSON.parse(readFileSync(join(shipped.dst, "mcp.schema.json"), "utf8")),
      "the same row applies when the value is the one pi shipped",
    ).toEqual({ a: { b: "direct" } });
  });

  it("throws when the pointer of a patch resolves to nothing", () => {
    const row = { file: "mcp.schema.json", from: "codemode", to: "direct" };
    const { src, dst } = mcpFixture({ a: { b: "codemode" } });

    expect(() => copyPiSchemas(src, dst, [{ ...row, pointer: "/a/x/b" }])).toThrow(
      /mcp\.schema\.json \/a\/x\/b: "x" not found/,
    );
    expect(() => copyPiSchemas(src, dst, [{ ...row, pointer: "/a/c" }])).toThrow(
      /mcp\.schema\.json \/a\/c: "c" not found/,
    );
  });

  it("runs from the build", () => {
    expect(
      readFileSync(join(import.meta.dirname, "..", "scripts", "copy-assets.cjs"), "utf8"),
    ).toContain("copyPiSchemas(");
  });
});

describe("pi JSON schema contribution", () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as {
    contributes: {
      jsonValidation?: Array<{ fileMatch: string | string[]; url: string }>;
      yamlValidation?: Array<{ fileMatch: string | string[]; url: string }>;
    };
  };
  const validation = pkg.contributes.jsonValidation ?? [];
  const yamlValidation = pkg.contributes.yamlValidation ?? [];
  const piValidation = validation.filter((entry) => entry.url.startsWith("./dist/schemas/"));

  it("points each entry at a schema that the build copies to dist/schemas/, and uses every one", () => {
    expect(piValidation.map((entry) => entry.url).sort()).toEqual(
      PI_SCHEMA_FILES.map((file) => `./dist/schemas/${file}`).sort(),
    );
  });

  it("has no jsonValidation entry besides pi's schemas", () => {
    expect(validation.filter((entry) => !piValidation.includes(entry))).toEqual([]);
  });

  it("registers the access rules schema from assets/ under yamlValidation only", () => {
    expect(
      yamlValidation,
      "the access rules schema ships from assets/, which the build does not clear",
    ).toEqual([
      {
        fileMatch: ".pi/access-rules.yaml",
        url: "./assets/schemas/access-rules.schema.json",
      },
    ]);
  });

  const PACKAGE_ROOT = join(import.meta.dirname, "..");

  function accessRulesSchemaProblems(
    entries: Array<{ fileMatch: string | string[]; url: string }>,
    root: string,
  ): string[] {
    return entries.flatMap((entry) => {
      const file = join(root, entry.url);
      if (!existsSync(file)) return [`${entry.url} is not a file in the repository`];
      const schema = JSON.parse(readFileSync(file, "utf8")) as { title?: string };
      return schema.title === "pi-studio access rules"
        ? []
        : [`${entry.url} is not the access rules schema`];
    });
  }

  it("resolves the yamlValidation url to the access rules schema in the repository", () => {
    expect(
      accessRulesSchemaProblems(yamlValidation, PACKAGE_ROOT),
      "the editor reads the schema from this url, and a url that resolves to nothing turns the check of the rules file off without an error",
    ).toEqual([]);
  });

  it.each([
    [
      "a directory that is not there",
      "./assets/schema/access-rules.schema.json",
      "is not a file in the repository",
    ],
    [
      "a file name that is not there",
      "./assets/schemas/access-rules.schema.jsn",
      "is not a file in the repository",
    ],
    [
      "the dist/schemas/ of pi's files",
      "./dist/schemas/access-rules.schema.json",
      "is not a file in the repository",
    ],
    ["a file that is not the schema", "./package.json", "is not the access rules schema"],
  ])("reports a yamlValidation url that points at %s", (_name, url, problem) => {
    expect(
      accessRulesSchemaProblems(
        yamlValidation.map((entry) => ({ ...entry, url })),
        PACKAGE_ROOT,
      ),
    ).toEqual([`${url} ${problem}`]);
  });

  it("matches the places pi reads each file from", () => {
    const patterns = Object.fromEntries(
      piValidation.map((entry) => [basename(entry.url), [entry.fileMatch].flat().sort()]),
    );

    expect(
      patterns,
      "pi reads settings from <agent-dir>/settings.json and the project's .pi/settings.json, models.json and keybindings.json from <agent-dir> only, themes from <agent-dir>/themes/ and .pi/themes/, and mcp servers from <agent-dir>/mcp.json and the project's .pi/mcp.json",
    ).toEqual({
      "settings.schema.json": [".pi/agent/settings.json", ".pi/settings.json"],
      "models.schema.json": [".pi/agent/models.json"],
      "keybindings.schema.json": [".pi/agent/keybindings.json"],
      "theme.schema.json": [".pi/agent/themes/*.json", ".pi/themes/*.json"],
      "mcp.schema.json": [".pi/agent/mcp.json", ".pi/mcp.json"],
    });
  });
});

describe("taskflow vendor copy", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("copies the vendored tree without Python bytecode", () => {
    const root = mkdtempSync(join(tmpdir(), "vsix-entries-"));
    roots.push(root);
    const src = join(root, "vendor");
    mkdirSync(join(src, "hooks", "__pycache__"), { recursive: true });
    writeFileSync(join(src, "hooks", "session_init.py"), "");
    writeFileSync(join(src, "hooks", "__pycache__", "session_init.cpython-312.pyc"), "");
    writeFileSync(join(src, "stray.pyc"), "");
    const dst = join(root, "dist");

    copyVendorTree(src, dst);

    expect(readdirSync(dst, { recursive: true }).map(String).sort()).toEqual([
      "hooks",
      join("hooks", "session_init.py"),
    ]);
  });

  it("copies a package without its node_modules/.bin shims", () => {
    const root = mkdtempSync(join(tmpdir(), "vsix-entries-"));
    roots.push(root);
    const src = join(root, "pkg");
    mkdirSync(join(src, "lib"), { recursive: true });
    mkdirSync(join(src, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(src, "lib", "index.js"), "");
    writeFileSync(join(src, "node_modules", ".bin", "tool"), "");
    const dst = join(root, "dist");

    copyPackageDir(src, dst);

    const copied = readdirSync(dst, { recursive: true }).map(String);
    expect({
      hasIndex: copied.includes(join("lib", "index.js")),
      hasShim: copied.some((p) => p.includes(".bin")),
    }).toEqual({ hasIndex: true, hasShim: false });
  });
});

describe("runtime package copy", () => {
  const roots: string[] = [];
  const scriptsDir = join(import.meta.dirname, "..", "scripts");

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it(
    "copies each runtime package with the file the bundle resolves from it",
    () => {
      const root = mkdtempSync(join(tmpdir(), "vsix-entries-"));
      roots.push(root);

      const copied = copyRuntimePackages(root);

      expect(copied.map((entry) => entry.spec)).toEqual(RUNTIME_SPECIFIERS);
      expect(RUNTIME_SPECIFIERS).toEqual(
        expect.arrayContaining(["quickjs-wasi", "@anthropic-ai/claude-agent-sdk", "typebox"]),
      );
      for (const spec of RUNTIME_SPECIFIERS) {
        expect(existsSync(join(root, ...spec.split("/"), "package.json")), spec).toBe(true);
      }
      expect(existsSync(join(root, "quickjs-wasi", "quickjs.wasm"))).toBe(true);
    },
    COPY_TIMEOUT_MS,
  );

  it(
    "replaces a copy that is already there instead of merging into it",
    () => {
      const root = mkdtempSync(join(tmpdir(), "vsix-entries-"));
      roots.push(root);
      const stale = join(root, "quickjs-wasi", "stale.txt");
      mkdirSync(join(root, "quickjs-wasi"), { recursive: true });
      writeFileSync(stale, "");

      copyRuntimePackages(root);

      expect(existsSync(stale)).toBe(false);
      expect(existsSync(join(root, "quickjs-wasi", "quickjs.wasm"))).toBe(true);
    },
    COPY_TIMEOUT_MS,
  );

  it(
    "leaves out a package it is told to exclude and removes the copy a build made",
    () => {
      const root = mkdtempSync(join(tmpdir(), "vsix-entries-"));
      roots.push(root);
      const sdkDir = join(root, "@anthropic-ai", "claude-agent-sdk");
      mkdirSync(sdkDir, { recursive: true });
      writeFileSync(join(sdkDir, "sdk.mjs"), "");

      const copied = copyRuntimePackages(root, { exclude: PACKAGE_EXCLUDED_SPECIFIERS });

      expect({
        copied: copied.map((entry) => entry.spec),
        sdkDir: existsSync(sdkDir),
        scope: existsSync(join(root, "@anthropic-ai")),
        quickjs: existsSync(join(root, "quickjs-wasi", "quickjs.wasm")),
      }).toEqual({
        copied: RUNTIME_SPECIFIERS.filter((spec) => !PACKAGE_EXCLUDED_SPECIFIERS.includes(spec)),
        sdkDir: false,
        scope: false,
        quickjs: true,
      });
    },
    COPY_TIMEOUT_MS,
  );

  it(
    "keeps a scope directory that holds another package when it removes the SDK",
    () => {
      const root = mkdtempSync(join(tmpdir(), "vsix-entries-"));
      roots.push(root);
      mkdirSync(join(root, "@anthropic-ai", "claude-agent-sdk"), { recursive: true });
      mkdirSync(join(root, "@anthropic-ai", "other"), { recursive: true });
      writeFileSync(join(root, "@anthropic-ai", "other", "index.js"), "");

      copyRuntimePackages(root, { exclude: PACKAGE_EXCLUDED_SPECIFIERS });

      expect({
        sdkDir: existsSync(join(root, "@anthropic-ai", "claude-agent-sdk")),
        other: existsSync(join(root, "@anthropic-ai", "other", "index.js")),
      }).toEqual({ sdkDir: false, other: true });
    },
    COPY_TIMEOUT_MS,
  );

  it("runs from the build, not only from the package step", () => {
    const pkg = JSON.parse(readFileSync(join(scriptsDir, "..", "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.build).toContain("scripts/copy-assets.cjs");
    expect(readFileSync(join(scriptsDir, "copy-assets.cjs"), "utf8")).toContain(
      "copyRuntimePackages(",
    );
  });
});

describe("VSIX content rules", () => {
  it("finds the build environment's paths in each spelling", () => {
    const needles = localPathNeedles(BUILD_ROOTS);
    const texts = [
      'export NODE_PATH="/proc/cygdrive/c/path/to/workspace/studio/node_modules"',
      '@SET "NODE_PATH=C:\\path\\to\\workspace\\studio\\node_modules"',
      '{"file":"C:\\\\path\\\\to\\\\workspace\\\\studio"}',
      "C:/Users/<user>/AppData/Local/Temp/x",
    ];

    expect(texts.map((text) => findContentHits(text, needles).length > 0)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it("does not take text that only looks like a drive path for a local path", () => {
    const needles = localPathNeedles(BUILD_ROOTS);
    const texts = [
      "ANCHORS_KEY_RE = re.compile(r'^anchors:\\s*(.*)$')",
      'SYSTEMROOT||"C:\\\\Windows"',
      "`B:\\~BUN\\root\\...`",
      "if (p.startsWith('/Users/')) {",
    ];

    expect(texts.map((text) => findContentHits(text, needles))).toEqual([[], [], [], []]);
  });

  it("flags a workspace_id only when it carries a value", () => {
    expect({
      withValue: findContentHits('"workspace_id": "3f2c9a1e-5b7d-4c1e-9f00-123456789abc"', [])
        .length,
      configKey: findContentHits('workspace_id:be("ANTHROPIC_WORKSPACE_ID")', []).length,
    }).toEqual({ withValue: 1, configKey: 0 });
  });

  it("does not flag a workspace_id whose value is the key name itself or an expression", () => {
    expect(
      {
        headerRead: findContentHits(
          'workspace_id: response.headers.get("anthropic-workspace-id")',
          [],
        ).length,
        docExample: findContentHits("{ workspace_id: 'workspace_id' }", []).length,
        quotedLiteral: findContentHits("workspace_id = 'wrkspc_01ABCdef'", []).length,
      },
      "bundled SDK code reads the id from a response header and documents it by name; only a literal id value is a leak",
    ).toEqual({ headerRead: 0, docExample: 0, quotedLiteral: 1 });
  });
});
