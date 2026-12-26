/**
 * Entry rules shared by the build and the post-package gate: which entries a
 * .vsix must not carry and which it must carry (check-vsix.cjs), the copy of the taskflow vendor tree
 * and of the runtime packages under dist/node_modules/ (copy-assets.cjs, which `build` runs;
 * copy-vendor.cjs repeats the package copy), the copy of pi's README, docs and examples under dist/pi/
 * (copy-assets.cjs), the copy of pi's JSON schemas under dist/schemas/ (copy-assets.cjs), and the bytecode test copy-vendor.cjs applies. Kept apart
 * from those scripts, which do their work as soon as they load, so tests can
 * require these rules directly.
 */
const fs = require("fs");
const path = require("path");

// `scripts/` and `src/` target THIS repo's build tooling and sources. The
// taskflow adapter ships the Claude Code plugin verbatim under
// dist/taskflow/vendor/, and that copy has a `scripts/` directory which is a
// runtime asset, not tooling: session_init.py expands ${CLAUDE_PLUGIN_ROOT} to
// vendor/scripts/rebuild_progress.py, and the /progress skill runs the rest
// through `uv`. Dropping them would ship a taskflow that cannot rebuild a
// progress table. The exemption is pinned to that one prefix, and only for the
// two repo-layout patterns — .map / .specstory / dotfile leaks stay forbidden
// everywhere, vendor included.
const VENDOR_RUNTIME_PREFIX = /(^|\/)dist\/taskflow\/vendor\//;

// pi's examples ship under dist/pi/examples/ (copyPiReference) so that the paths pi's system
// prompt names exist. One of them is a plugin whose sources are its `src/` directory. Only `src/`
// is exempt there: scripts/, source maps and the other patterns stay forbidden.
const PI_EXAMPLES_PREFIX = /(^|\/)dist\/(web-host\/)?pi\/examples\//;

// Python writes bytecode next to the sources it runs (`__pycache__/*.pyc`), so a
// tree copied from a checkout that has been run from carries it: the taskflow
// vendor tree (copy-assets.cjs) and llm-wiki's Python package (copy-vendor.cjs).
// Both copies leave it out, and no entry of the package may carry it.
const PYTHON_BYTECODE = /(^|[\\/])__pycache__([\\/]|$)|\.pyc$/;

// pnpm writes launcher shims into a package's node_modules/.bin/, and the shims
// hard-code NODE_PATH as absolute paths of the machine that installed them.
// copy-vendor copies whole package directories, so it leaves them out, and no
// entry of the package may carry one.
const NODE_BIN_SHIM = /(^|[\\/])node_modules[\\/]\.bin([\\/]|$)/;

// Runtime packages that `build` copies into dist/node_modules/ (RUNTIME_SPECIFIERS) so that the F5 dev
// build runs, and that the package never ships: copy-vendor.cjs removes them from dist/ at package
// time, bundle-web-host.cjs leaves them out of dist/web-host/, third-party-notices.cjs does not list
// them, and check-vsix.cjs refuses a VSIX that carries them. A user's machine fetches the Claude
// Agent SDK when the provider needs it (src/claude-agent-sdk/).
const PACKAGE_EXCLUDED_SPECIFIERS = ["@anthropic-ai/claude-agent-sdk"];

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

// The directory of an excluded package, or of a package that carries its name and a suffix (the
// platform-specific `claude` binary packages are `<name>-<platform>-<arch>`), anywhere in a
// "/"-separated path.
const EXCLUDED_PACKAGE_PATH = new RegExp(
  `(^|/)node_modules/(?:${PACKAGE_EXCLUDED_SPECIFIERS.map(escapeRegExp).join("|")})(-[a-z0-9-]+)?(/|$)`,
);

/** True when `entry` (a path with "/" or "\" separators) is inside a package the package must not carry. */
function isExcludedPackagePath(entry) {
  return EXCLUDED_PACKAGE_PATH.test(entry.replace(/\\/g, "/"));
}

const FORBIDDEN = [
  { name: ".specstory", re: /\.specstory/ },
  { name: "source map (*.map)", re: /\.map$/ },
  { name: ".cursorindexingignore", re: /\.cursorindexingignore$/ },
  { name: ".oxfmtrc.json", re: /\.oxfmtrc\.json$/ },
  { name: "scripts/", re: /(^|\/)scripts\//, exemptVendorRuntime: true },
  { name: "src/", re: /(^|\/)src\//, exemptVendorRuntime: true, exemptPiExamples: true },
  { name: "Python bytecode", re: PYTHON_BYTECODE },
  { name: "node_modules/.bin/ shim", re: NODE_BIN_SHIM },
  { name: "Claude Agent SDK (fetched at run time, never shipped)", re: EXCLUDED_PACKAGE_PATH },
];

// The JSON schemas of pi's settings, models, keybindings, theme and mcp files. copyPiSchemas places
// them under dist/schemas/, where package.json's contributes.jsonValidation points at them.
const PI_SCHEMA_FILES = [
  "settings.schema.json",
  "models.schema.json",
  "keybindings.schema.json",
  "theme.schema.json",
  "mcp.schema.json",
];

// Edits copyPiSchemas applies to the schemas it copies, one row per value: the file, an RFC 6901 JSON
// pointer into it, the value pi ships there (`from`) and the value to write (`to`). The pointers name
// the places where mcp.schema.json states the default of a server's `exposure`: pi's CLI treats a
// server without `exposure` as codemode, pi-studio as direct (applyDirectExposureDefault), and the
// editor shows the schema's `default` in completion and its descriptions on hover. A pointer that
// does not resolve, or a value that is not `from`, stops the build: pi changed the schema, and the
// row has to be re-derived (the anyOf indexes follow the order of pi's branches).
const PI_SCHEMA_PATCHES = [
  {
    file: "mcp.schema.json",
    pointer:
      "/properties/mcpServers/patternProperties/^[A-Za-z0-9_-]+$/anyOf/0/properties/exposure/default",
    from: "codemode",
    to: "direct",
  },
  {
    file: "mcp.schema.json",
    pointer:
      "/properties/mcpServers/patternProperties/^[A-Za-z0-9_-]+$/anyOf/1/properties/exposure/default",
    from: "codemode",
    to: "direct",
  },
  {
    file: "mcp.schema.json",
    pointer: "/$defs/McpExposure/anyOf/0/description",
    from: "Callable from codemode scripts, but not declared to the model (default).",
    to: "Callable from codemode scripts, but not declared to the model. The pi CLI treats a server without exposure as codemode; pi-studio treats it as direct.",
  },
  {
    file: "mcp.schema.json",
    pointer: "/$defs/McpExposure/anyOf/2/description",
    from: "Declared to the model like a built-in tool.",
    to: "Declared to the model like a built-in tool. pi-studio treats a server without exposure as direct; the pi CLI treats it as codemode.",
  },
];

// Entries the package must carry that are not checked anywhere else at package
// time: the codemode sandbox worker (its own rolldown entry, loaded by URL next to
// extension.cjs) and the QuickJS wasm the codemode host resolves from dist/
// (copy-vendor); the image resize worker (its own rolldown entry, started by URL next
// to extension.cjs) and Photon's wasm, which the Photon code inlined in both
// extension.cjs and that worker reads from its own directory (copy-assets); pi's
// codemode guide, which the codemode tool description and pi's system prompt tell the
// model to read, and pi's README, which the system prompt names as pi's main
// documentation (copy-assets places pi's README and docs under dist/pi/,
// rolldown.config.ts points getReadmePath() and getDocsPath() there); pi's CHANGELOG.md beside
// that README, which `/changelog` reads from the directory getReadmePath() names (copy-assets;
// without it the command can only report that it has no changelog); the third-party
// notices that rolldown.config.ts writes once every bundle has reported its modules
// (third-party-notices.cjs). A build that drops one still packages and loads; codemode only
// fails when a script runs, an image is only reported as omitted when the model reads one,
// the model is only sent to a path that does not exist when it follows the prompt, and the
// bundled code ships without the license texts it carries no runtime trace of. The theme the
// "Open in Browser" page loads from dist/ (copy-assets): without it the server has no stylesheet
// to serve. The pi-studio-env skill's script (its own rolldown entry): without it the extension
// still loads, but the skill is silently not offered, because ensureSkill declines to advertise
// commands that cannot run. The two wasm files of the bash pre-pass parser (copy-assets): the
// web-tree-sitter JS is inlined in extension.cjs and loads both from dist/; without them the
// parser reports itself unavailable and the pre-pass features silently drop out. The six files
// pi's HTML export reads from dist/core/export-html/ (copy-assets): a missing one only fails
// with ENOENT when the user exports a session. The five schemas of pi's JSON files (copy-assets):
// package.json's jsonValidation points at them, and a missing one only turns the editor's check of
// that file off. The Bedrock bundle (its own rolldown entry, required by src/bedrock/loader.ts
// next to extension.cjs): without it every Bedrock request fails with a missing module. The pin of the
// Claude Agent SDK (write-sdk-pin.cjs): the package carries no SDK, so without the pin the provider
// has nothing to fetch and says so only when a request needs the SDK.
const REQUIRED = [
  "extension/dist/claude-agent-sdk-pin.json",
  "extension/dist/bedrock.cjs",
  "extension/dist/worker.js",
  "extension/dist/node_modules/quickjs-wasi/package.json",
  "extension/dist/node_modules/quickjs-wasi/quickjs.wasm",
  "extension/dist/image-resize-worker.js",
  "extension/dist/photon_rs_bg.wasm",
  "extension/dist/pi/docs/codemode.md",
  "extension/dist/pi/README.md",
  "extension/dist/pi/CHANGELOG.md",
  "extension/dist/THIRD-PARTY-NOTICES.txt",
  "extension/dist/web-theme.css",
  "extension/dist/skills/pi-studio-env/pi-studio-env.mjs",
  "extension/dist/web-tree-sitter.wasm",
  "extension/dist/tree-sitter-bash.wasm",
  "extension/dist/core/export-html/template.html",
  "extension/dist/core/export-html/template.css",
  "extension/dist/core/export-html/template.js",
  "extension/dist/core/export-html/vendor/marked.min.js",
  "extension/dist/core/export-html/vendor/highlight.min.js",
  "extension/dist/core/export-html/vendor/marked-cjk-friendly.min.js",
  ...PI_SCHEMA_FILES.map((file) => `extension/dist/schemas/${file}`),
  // Restricted access: the build ID and the host the extension starts (bundle-web-host.cjs).
  "extension/dist/build-id.json",
  "extension/dist/web-host/web-host.cjs",
  "extension/dist/web-host/web-host-main.cjs",
  "extension/dist/web-host/worker.js",
];

/**
 * The problem of the packaged Restricted access host's build ID: the main bundle must hold the ID of
 * dist/build-id.json, not the placeholder. Returns hit lines; [] when they match.
 */
function findBuildIdMismatch(buildIdJson, mainText) {
  let id;
  try {
    id = JSON.parse(buildIdJson).buildId;
  } catch {
    return ["extension/dist/build-id.json  [no build ID]"];
  }
  if (typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) {
    return ["extension/dist/build-id.json  [no build ID]"];
  }
  if (mainText.includes("__PI_STUDIO_BUILD_ID__") || !mainText.includes(JSON.stringify(id))) {
    return [`extension/dist/web-host/web-host-main.cjs  [does not hold the build ID ${id}]`];
  }
  return [];
}

// The sentence at the top of every file of the Claude Agent SDK package (sdk.mjs, the core-*.mjs
// files) and in its LICENSE.md. A text file of the package that holds it is a copy of an SDK file
// or quotes its license, whatever its path. rolldown drops this comment when it inlines the SDK
// (rolldown 1.2.14, plain and minified), so an inlined SDK is not found this way: rolldown.config.ts
// keeps the SDK external, and src/vsix-entries.test.ts holds the config to that.
const SDK_BANNER =
  "Use is subject to the Legal Agreements outlined here: https://code.claude.com/docs/en/legal-and-compliance";

/** True when `text` carries the Claude Agent SDK's banner. */
function hasSdkBanner(text) {
  return text.includes(SDK_BANNER);
}

// A top-level load-time require of the SDK, as rolldown writes an external import of an ESM-only
// package into a CJS bundle (`let _anthropic_ai_claude_agent_sdk = require("@anthropic-ai/claude-agent-sdk");`).
// It must start the line: the lazy loads of the provider sit inside functions, indented.
const EAGER_SDK_REQUIRE =
  /^(?:(?:let|var|const) [\w$]+ = )?(?:__toESM\()?require\("@anthropic-ai\/claude-agent-sdk(?:\/[^"]*)?"\)/m;

/**
 * The line number (1-based) of the first line of `text` that requires the Claude Agent SDK when the
 * bundle loads, or undefined. A package without the SDK cannot start with such a line.
 */
function findEagerSdkRequire(text) {
  const match = EAGER_SDK_REQUIRE.exec(text);
  if (!match) return undefined;
  return text.slice(0, match.index).split("\n").length;
}

/**
 * Each way the VSIX's pin differs from the pin of the repository's lock, as "<entry>  [<problem>]".
 * `pinText` is the text of extension/dist/claude-agent-sdk-pin.json, `lockPin` the `{ name, version,
 * integrity }` sdk-pin.cjs reads from pnpm-lock.yaml. [] when they agree.
 */
function findPinMismatch(pinText, lockPin) {
  const entry = "extension/dist/claude-agent-sdk-pin.json";
  let pin;
  try {
    pin = JSON.parse(pinText);
  } catch {
    return [`${entry}  [not JSON]`];
  }
  if (pin === null || typeof pin !== "object" || Array.isArray(pin)) {
    return [`${entry}  [not an object]`];
  }
  return ["name", "version", "integrity"]
    .filter((key) => pin[key] !== lockPin[key])
    .map(
      (key) =>
        `${entry}  [${key} ${JSON.stringify(pin[key])} is not ${JSON.stringify(lockPin[key])} of pnpm-lock.yaml]`,
    );
}

/** Each required entry the listing lacks, as "<entry>  [required entry missing]". */
function findMissingRequired(entries) {
  const present = new Set(entries);
  return REQUIRED.filter((entry) => !present.has(entry)).map(
    (entry) => `${entry}  [required entry missing]`,
  );
}

// The AWS SDK class pi-ai's Bedrock implementation sends requests with, and the file name
// src/bedrock/loader.ts requires. A rename in pi-ai or the AWS SDK fails this check rather than
// passing it silently.
const BEDROCK_SDK_MARKER = "ConverseStreamCommand";
const BEDROCK_LOADER_MARKER = '"bedrock.cjs"';

/**
 * Where the Bedrock implementation sits, from the text of extension.cjs and bedrock.cjs: in
 * bedrock.cjs only, with extension.cjs naming that file. Each problem as "<entry>  [<problem>]".
 * A bundle that inlines the AWS SDK parses it at every start; one without the loader fails every
 * Bedrock request.
 */
function findBedrockPlacement(extensionText, bedrockText) {
  const hits = [];
  if (extensionText.includes(BEDROCK_SDK_MARKER)) {
    hits.push("extension/dist/extension.cjs  [carries the Bedrock implementation]");
  }
  if (!extensionText.includes(BEDROCK_LOADER_MARKER)) {
    hits.push("extension/dist/extension.cjs  [does not name bedrock.cjs]");
  }
  if (!bedrockText.includes(BEDROCK_SDK_MARKER)) {
    hits.push("extension/dist/bedrock.cjs  [lacks the Bedrock implementation]");
  }
  return hits;
}

/** Each entry that matches a forbidden pattern, as "<entry>  [<pattern name>]". */
function findForbidden(entries) {
  const hits = [];
  for (const entry of entries) {
    const vendorRuntime = VENDOR_RUNTIME_PREFIX.test(entry);
    const piExample = PI_EXAMPLES_PREFIX.test(entry);
    for (const pat of FORBIDDEN) {
      if (pat.exemptVendorRuntime && vendorRuntime) {
        continue;
      }
      if (pat.exemptPiExamples && piExample) {
        continue;
      }
      if (pat.re.test(entry)) {
        hits.push(`${entry}  [${pat.name}]`);
      }
    }
  }
  return hits;
}

// Content-level checks (check-vsix --content) look for the build environment's
// own paths, not for path shapes: a shape test such as `[A-Za-z]:\\` also hits
// regex sources (`anchors:\s`) and escaped strings in vendored code. Each root
// is searched in the spellings a file can carry it in — forward slash, native
// backslash, JSON/JS-escaped backslash, and MSYS `/c/...` (which also covers the
// `/proc/cygdrive/c/...` form of pnpm shims) — case-insensitively. A root of
// fewer than two segments would match any path and is skipped.
const MIN_ROOT_SEGMENTS = 2;
const MSYS_DRIVE = /^([A-Za-z]):\//;
const WORKSPACE_ID_VALUE = /workspace_id["']?\s*[:=]\s*(["']?)([A-Za-z0-9_-]{8,})/gi;

/**
 * True when a workspace_id assignment carries a literal value. Two shapes in
 * bundled SDK code are not values: the key name used as its own example value
 * (`{ workspace_id: 'workspace_id' }`) and an unquoted expression that continues
 * with a member access or call (`workspace_id: response.headers.get(...)`).
 */
function hasWorkspaceIdValue(text) {
  for (const match of text.matchAll(WORKSPACE_ID_VALUE)) {
    const quoted = match[1] !== "";
    const value = match[2];
    if (value.toLowerCase() === "workspace_id") {
      continue;
    }
    const next = text.charAt(match.index + match[0].length);
    if (!quoted && (next === "." || next === "(")) {
      continue;
    }
    return true;
  }
  return false;
}

/** The spellings of the build environment's own paths that no shipped file may carry. */
function localPathNeedles(roots) {
  const needles = new Set();
  for (const root of roots) {
    const forward = root.replace(/\\/g, "/").replace(/\/+$/, "");
    if (forward.split("/").filter(Boolean).length < MIN_ROOT_SEGMENTS) {
      continue;
    }
    needles.add(forward);
    needles.add(forward.replace(/\//g, "\\"));
    needles.add(forward.replace(/\//g, "\\\\"));
    const drive = MSYS_DRIVE.exec(forward);
    if (drive) {
      needles.add(`/${drive[1]}/${forward.slice(drive[0].length)}`);
    }
  }
  return [...needles].map((needle) => needle.toLowerCase());
}

/** Labels for what a text file of the package carries: a build-environment path, or a workspace_id with a value. */
function findContentHits(text, needles) {
  const hits = [];
  const lower = text.toLowerCase();
  for (const needle of needles) {
    if (lower.includes(needle)) {
      hits.push(`local path ${needle}`);
    }
  }
  if (hasWorkspaceIdValue(text)) {
    hits.push("workspace_id");
  }
  return hits;
}

/**
 * Copies a package directory for dist/node_modules/, following symlinks so
 * pnpm's links become physical files vsce can capture, less Python bytecode
 * and node_modules/.bin/ shims.
 */
function copyPackageDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (isPythonBytecode(s) || NODE_BIN_SHIM.test(s)) {
      continue;
    }
    if (entry.isDirectory()) {
      copyPackageDir(s, d);
    } else if (entry.isSymbolicLink()) {
      const real = fs.realpathSync(s);
      if (fs.statSync(real).isDirectory()) {
        copyPackageDir(real, d);
      } else {
        fs.copyFileSync(real, d);
      }
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

/** True for a `__pycache__` directory or a `.pyc` file, on either path separator. */
function isPythonBytecode(p) {
  return PYTHON_BYTECODE.test(p);
}

/** Copies the vendored taskflow tree (hooks / scripts / prompts / agents / skills), less Python bytecode. */
function copyVendorTree(src, dst) {
  fs.cpSync(src, dst, { recursive: true, filter: (from) => !isPythonBytecode(from) });
}

/**
 * Copies pi's README, CHANGELOG, docs and examples from coding-agent's install to
 * `<piDir>/README.md`, `<piDir>/CHANGELOG.md`, `<piDir>/docs` and `<piDir>/examples` (dist/pi/). rolldown.config.ts points coding-agent's
 * getReadmePath(), getDocsPath() and getExamplesPath() there, so the "Main documentation",
 * "Additional docs" and "Examples" lines of pi's system prompt and the path in the codemode tool
 * description name files that exist in the package (the README's `docs/*.md` links resolve
 * against the copied docs). `/changelog` reads the CHANGELOG from the directory getReadmePath()
 * names, so it goes beside the README.
 *
 * Docs: Markdown only, without `images/` (about 2.4 MB of the 2.9 MB; the guides read as text).
 * That also leaves out `docs.json`. Examples: everything, less Python bytecode and
 * `node_modules/` (an install artifact that coding-agent's own package does not carry).
 * Throws when a source directory, `docs/codemode.md`, `README.md` or `CHANGELOG.md` is missing, so a
 * coding-agent that stops shipping them fails the build. Returns `{ docs, examples }` as file
 * counts.
 */
function copyPiReference(codingAgentDir, piDir) {
  const docsSrc = path.join(codingAgentDir, "docs");
  const examplesSrc = path.join(codingAgentDir, "examples");
  const readmeSrc = path.join(codingAgentDir, "README.md");
  const changelogSrc = path.join(codingAgentDir, "CHANGELOG.md");
  for (const src of [docsSrc, examplesSrc]) {
    if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
      throw new Error(`[copy-pi-reference] ${src} not found: coding-agent no longer ships it`);
    }
  }
  if (!fs.existsSync(path.join(docsSrc, "codemode.md"))) {
    throw new Error(`[copy-pi-reference] ${path.join(docsSrc, "codemode.md")} not found`);
  }
  if (!fs.existsSync(readmeSrc) || !fs.statSync(readmeSrc).isFile()) {
    throw new Error(`[copy-pi-reference] ${readmeSrc} not found: coding-agent no longer ships it`);
  }
  if (!fs.existsSync(changelogSrc) || !fs.statSync(changelogSrc).isFile()) {
    throw new Error(
      `[copy-pi-reference] ${changelogSrc} not found: coding-agent no longer ships it`,
    );
  }
  const isNodeModules = (p) => path.basename(p) === "node_modules";
  fs.rmSync(piDir, { recursive: true, force: true });
  fs.mkdirSync(piDir, { recursive: true });
  fs.copyFileSync(readmeSrc, path.join(piDir, "README.md"));
  fs.copyFileSync(changelogSrc, path.join(piDir, "CHANGELOG.md"));
  fs.cpSync(docsSrc, path.join(piDir, "docs"), {
    recursive: true,
    filter: (from) =>
      fs.statSync(from).isDirectory()
        ? path.basename(from) !== "images"
        : path.extname(from) === ".md",
  });
  fs.cpSync(examplesSrc, path.join(piDir, "examples"), {
    recursive: true,
    filter: (from) => !isPythonBytecode(from) && !isNodeModules(from),
  });
  const count = (dir) =>
    fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
  return { docs: count(path.join(piDir, "docs")), examples: count(path.join(piDir, "examples")) };
}

/**
 * Copies pi's `schemas/*.schema.json` from coding-agent's install to `<schemasDir>` (dist/schemas/),
 * replacing a copy already there. package.json's contributes.jsonValidation points at these files,
 * so the editor checks pi's settings, models, keybindings, theme and mcp files against the schemas
 * of the pi version the extension bundles, without a network request (a file that carries its own
 * `$schema` line is checked against that URL instead). Throws when one of the five schemas is
 * missing, so a coding-agent that stops shipping them fails the build. A file that has rows in
 * `patches` (PI_SCHEMA_PATCHES) is not copied byte for byte: it is parsed, the rows are applied and
 * it is written back with `JSON.stringify(doc, null, 2)` and a final newline; the build throws,
 * naming the file and the pointer, when a pointer does not resolve or its value is not the row's
 * `from`, and when a row names a file that is not among the copied schemas. Returns the file count.
 */
function copyPiSchemas(codingAgentDir, schemasDir, patches = PI_SCHEMA_PATCHES) {
  const src = path.join(codingAgentDir, "schemas");
  const missing = PI_SCHEMA_FILES.filter((file) => !fs.existsSync(path.join(src, file)));
  if (missing.length > 0) {
    throw new Error(
      `[copy-pi-schemas] ${missing.map((file) => path.join(src, file)).join(", ")} not found: coding-agent no longer ships it`,
    );
  }
  fs.rmSync(schemasDir, { recursive: true, force: true });
  fs.mkdirSync(schemasDir, { recursive: true });
  const files = fs.readdirSync(src).filter((file) => file.endsWith(".schema.json"));
  const unknown = patches.filter((patch) => !files.includes(patch.file));
  if (unknown.length > 0) {
    throw new Error(
      `[copy-pi-schemas] patch for ${unknown.map((patch) => `${patch.file} ${patch.pointer}`).join(", ")}: the file is not among the copied schemas`,
    );
  }
  for (const file of files) {
    const rows = patches.filter((patch) => patch.file === file);
    if (rows.length === 0) {
      fs.copyFileSync(path.join(src, file), path.join(schemasDir, file));
      continue;
    }
    const doc = JSON.parse(fs.readFileSync(path.join(src, file), "utf8"));
    for (const row of rows) applyPiSchemaPatch(doc, row);
    fs.writeFileSync(path.join(schemasDir, file), `${JSON.stringify(doc, null, 2)}\n`);
  }
  return files.length;
}

/**
 * Sets the value `patch.pointer` (RFC 6901) names in `doc` to `patch.to`. Throws, naming the file and
 * the pointer, when a token has no own property to follow or the value there is not `patch.from`.
 */
function applyPiSchemaPatch(doc, patch) {
  const fail = (why) => {
    throw new Error(`[copy-pi-schemas] ${patch.file} ${patch.pointer}: ${why}`);
  };
  const tokens = patch.pointer
    .split("/")
    .slice(1)
    .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
  if (!patch.pointer.startsWith("/") || tokens.length === 0) fail("not a JSON pointer");
  let parent = doc;
  for (const token of tokens.slice(0, -1)) {
    if (parent === null || typeof parent !== "object" || !Object.hasOwn(parent, token)) {
      fail(`"${token}" not found: pi changed the schema, re-derive the row of PI_SCHEMA_PATCHES`);
    }
    parent = parent[token];
  }
  const last = tokens[tokens.length - 1];
  if (parent === null || typeof parent !== "object" || !Object.hasOwn(parent, last)) {
    fail(`"${last}" not found: pi changed the schema, re-derive the row of PI_SCHEMA_PATCHES`);
  }
  if (parent[last] !== patch.from) {
    fail(
      `the value is ${JSON.stringify(parent[last])}, not ${JSON.stringify(patch.from)}: pi changed the schema, re-derive the row of PI_SCHEMA_PATCHES`,
    );
  }
  parent[last] = patch.to;
}

// Runtime packages the bundle loads from dist/node_modules/ (rolldown keeps them external or
// resolves their files from the bundle's location). `build` copies them (copy-assets.cjs) so the
// F5 dev build runs the same as the package; copy-vendor.cjs repeats the copy at package time.
//   @sinclair/typebox: external, see rolldown.config.ts.
//   @anthropic-ai/claude-agent-sdk: external; pi-claude-agent-sdk loads it from the place the host
//     names (src/claude-agent-sdk/source.ts), and the F5 dev build's copy here is one of them. The
//     package does not ship it (PACKAGE_EXCLUDED_SPECIFIERS): copy-vendor.cjs removes the copy, and
//     the user's machine fetches the SDK. Only the SDK core is copied; the platform-specific claude
//     binary (@anthropic-ai/claude-agent-sdk-<platform>-<arch>) is NOT bundled (license) and must
//     be user-installed.
//   typebox (v1, standalone package, NOT @sinclair/typebox): a runtime dependency of the vendored
//     @gigamori/pi-llm-wiki dist/index.js; without it the extension-preload dynamic import fails
//     with ERR_MODULE_NOT_FOUND and llm-wiki silently never registers.
//   quickjs-wasi: the codemode host resolves quickjs-wasi/quickjs.wasm (the sandbox VM) with
//     createRequire from the bundle's own location, so the package must sit under
//     dist/node_modules/. Its JS is inlined into dist/worker.js by rolldown.
const RUNTIME_SPECIFIERS = [
  "@sinclair/typebox",
  "@anthropic-ai/claude-agent-sdk",
  "typebox",
  "quickjs-wasi",
];

// Resolution bases for specifiers that pnpm does NOT hoist to the top-level node_modules (so a
// bare require.resolve from these scripts fails). The SDK is a transitive dep of
// @gigamori/pi-claude-agent-sdk and only resolvable from that package's (nested, ESM-only)
// install dir, so anchor resolution there.
function resolveBaseFor(specifier) {
  if (specifier === "@anthropic-ai/claude-agent-sdk") {
    const link = path.join(__dirname, "..", "node_modules", "@gigamori", "pi-claude-agent-sdk");
    return fs.existsSync(link) ? fs.realpathSync(link) : undefined;
  }
  if (specifier === "typebox") {
    // Dep of llm-wiki, not of pi-studio: anchor at llm-wiki's real install dir.
    const link = path.join(__dirname, "..", "node_modules", "@gigamori", "pi-llm-wiki");
    return fs.existsSync(link) ? fs.realpathSync(link) : undefined;
  }
  if (specifier === "quickjs-wasi") {
    // Dep of pi-coding-agent (exact pin), not of pi-studio: anchor at coding-agent's real
    // install dir so the copy is the version coding-agent runs with.
    const link = path.join(__dirname, "..", "node_modules", "@earendil-works", "pi-coding-agent");
    return fs.existsSync(link) ? fs.realpathSync(link) : undefined;
  }
  return undefined;
}

function findPackageRoot(specifier) {
  const base = resolveBaseFor(specifier);
  const entry = base ? require.resolve(specifier, { paths: [base] }) : require.resolve(specifier);
  let dir = path.dirname(entry);
  while (dir !== path.dirname(dir)) {
    const pkgPath = path.join(dir, "package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      if (pkg.name === specifier) {
        return dir;
      }
    }
    dir = path.dirname(dir);
  }
  throw new Error(`Could not find package root for ${specifier}`);
}

/** Total size in bytes of the files under a directory. */
function dirSize(p) {
  let bytes = 0;
  for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
    const full = path.join(p, entry.name);
    bytes += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return bytes;
}

/**
 * Copies each runtime package to `<outRoot>/<specifier>/`, replacing a copy already there, and
 * returns `{ spec, root, bytes }` for each. Throws when a package cannot be resolved. A package named
 * in `exclude` is not copied and a copy already there is removed (the package step passes
 * PACKAGE_EXCLUDED_SPECIFIERS); the scope directory it leaves empty is removed too, and it is not
 * in the result.
 */
function copyRuntimePackages(outRoot, { exclude = [] } = {}) {
  const copied = [];
  for (const spec of RUNTIME_SPECIFIERS) {
    const dst = path.join(outRoot, ...spec.split("/"));
    if (exclude.includes(spec)) {
      fs.rmSync(dst, { recursive: true, force: true });
      removeIfEmpty(path.dirname(dst), outRoot);
      continue;
    }
    const root = findPackageRoot(spec);
    fs.rmSync(dst, { recursive: true, force: true });
    copyPackageDir(root, dst);
    copied.push({ spec, root, bytes: dirSize(dst) });
  }
  return copied;
}

/** Removes `dir` when it is empty and below `stop` (a scope directory such as `@anthropic-ai`). */
function removeIfEmpty(dir, stop) {
  if (path.resolve(dir) === path.resolve(stop)) return;
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    // already gone
  }
}

module.exports = {
  findForbidden,
  findMissingRequired,
  findBedrockPlacement,
  findBuildIdMismatch,
  findEagerSdkRequire,
  findPinMismatch,
  hasSdkBanner,
  isExcludedPackagePath,
  removeIfEmpty,
  PACKAGE_EXCLUDED_SPECIFIERS,
  SDK_BANNER,
  copyVendorTree,
  copyPiReference,
  copyPiSchemas,
  PI_SCHEMA_FILES,
  PI_SCHEMA_PATCHES,
  copyPackageDir,
  copyRuntimePackages,
  findPackageRoot,
  dirSize,
  RUNTIME_SPECIFIERS,
  isPythonBytecode,
  localPathNeedles,
  findContentHits,
};
