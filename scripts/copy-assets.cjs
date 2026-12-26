/**
 * Copy non-JS assets that pi-coding-agent reads from disk at runtime.
 *
 * After rolldown bundles everything into dist/extension.cjs, the bundled
 * `getPackageDir()` resolves __dirname → walks up to pi-studio's package.json.
 * Functions like `getThemesDir()` and `getExportTemplateDir()` then look for
 * assets relative to that root under dist/. We must place them there.
 *
 * pi's README, CHANGELOG, docs and examples go to dist/pi/: coding-agent's system prompt and the codemode
 * tool description name `getReadmePath()`, `getDocsPath()` and `getExamplesPath()`, which
 * rolldown.config.ts points there (the package dir is the extension root, whose own `docs/` is
 * not shipped and whose README is pi-studio's).
 *
 * pi's five JSON schemas (settings, models, keybindings, theme, mcp) go to dist/schemas/, where
 * package.json's contributes.jsonValidation points the editor at them. mcp.schema.json is rewritten
 * on the way (PI_SCHEMA_PATCHES in vsix-entries.cjs): the default of a server's `exposure` is direct,
 * the pi-studio default.
 *
 * It also copies the runtime packages the bundle loads from dist/node_modules/
 * (quickjs-wasi, @anthropic-ai/claude-agent-sdk, typebox, @sinclair/typebox), which
 * pnpm does not hoist to where dist/ can resolve them, so the F5 dev build can run
 * codemode and the claude-agent-sdk provider (its SDK copy is a dev-build place the provider
 * finds, src/claude-agent-sdk/source.ts; the package does not ship it). copy-vendor.cjs, which
 * `package` runs after `build`, adds the llm-wiki copy that only the package needs and removes
 * the SDK copy (PACKAGE_EXCLUDED_SPECIFIERS in vsix-entries.cjs).
 *
 * The two wasm files of the bash pre-pass parser (web-tree-sitter and tree-sitter-bash) go beside
 * dist/extension.cjs, which inlines the web-tree-sitter JS and loads both files from its own
 * directory.
 */
const fs = require("fs");
const path = require("path");
const {
  copyVendorTree,
  copyPiReference,
  copyPiSchemas,
  copyRuntimePackages,
} = require("./vsix-entries.cjs");

require("./build-guard.cjs").assertBuildAllowed();

const PKG = "node_modules/@earendil-works/pi-coding-agent/dist";

const copies = [
  // WebView CSS
  { src: "src/webview/webview.css", dst: "dist/webview.css" },
  { src: "src/browser/web-theme.css", dst: "dist/web-theme.css" },
  { src: "node_modules/@gigamori/pi-web-ui/dist/app.css", dst: "dist/pi-web-ui.css" },
  // Session Dashboard CSS
  { src: "src/session-dashboard/session-dashboard.css", dst: "dist/session-dashboard.css" },

  // bash pre-pass parser: the web-tree-sitter runtime and the bash grammar (both direct
  // dependencies, so they sit in the top-level node_modules)
  { src: "node_modules/web-tree-sitter/web-tree-sitter.wasm", dst: "dist/web-tree-sitter.wasm" },
  { src: "node_modules/tree-sitter-bash/tree-sitter-bash.wasm", dst: "dist/tree-sitter-bash.wasm" },

  // Export HTML templates  (getExportTemplateDir → dist/core/export-html/)
  { src: `${PKG}/core/export-html/template.html`, dst: "dist/core/export-html/template.html" },
  { src: `${PKG}/core/export-html/template.css`, dst: "dist/core/export-html/template.css" },
  { src: `${PKG}/core/export-html/template.js`, dst: "dist/core/export-html/template.js" },
  {
    src: `${PKG}/core/export-html/vendor/marked.min.js`,
    dst: "dist/core/export-html/vendor/marked.min.js",
  },
  {
    src: `${PKG}/core/export-html/vendor/marked-cjk-friendly.min.js`,
    dst: "dist/core/export-html/vendor/marked-cjk-friendly.min.js",
  },
  {
    src: `${PKG}/core/export-html/vendor/highlight.min.js`,
    dst: "dist/core/export-html/vendor/highlight.min.js",
  },

  // DOMPurify (kanban md sanitizer; loaded into the kanban webview via asWebviewUri)
  { src: "node_modules/dompurify/dist/purify.min.js", dst: "dist/vendor/purify.min.js" },

  // Theme JSON files  (getThemesDir → dist/modes/interactive/theme/)
  {
    src: `${PKG}/modes/interactive/theme/dark.json`,
    dst: "dist/modes/interactive/theme/dark.json",
  },
  {
    src: `${PKG}/modes/interactive/theme/light.json`,
    dst: "dist/modes/interactive/theme/light.json",
  },

  // role-mode default modes YAML (bundled into pi-studio so the extension does
  // not require a separate `cp -r` install under ~/.pi/agent/extensions/)
  {
    src: "node_modules/@gigamori/pi-role-mode/dist/default-modes.yaml",
    dst: "dist/role-mode/default-modes.yaml",
  },
];

// Directories to copy recursively (@gigamori/pi-taskflow runtime assets).
// Since 0.2.0 the package ships the CC plugin verbatim under vendor/ instead of
// emitting prompts/skills into dist/. The adapter spawns those scripts via `uv`
// and resolves them by relative path under the vendorRoot it is handed, so the
// tree is copied whole (hooks / scripts / prompts / agents / skills), less the
// Python bytecode a run leaves behind (see vsix-entries.cjs).
const dirCopies = [
  {
    src: "node_modules/@gigamori/pi-taskflow/vendor/taskflow",
    dst: "dist/taskflow/vendor/taskflow",
  },
];

for (const { src, dst } of copies) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

// Photon's wasm (image resize and conversion). The Photon JS that rolldown inlines into
// dist/extension.cjs and dist/image-resize-worker.js reads photon_rs_bg.wasm from its own
// directory, so the file goes next to both. It is taken from the photon-node install that
// coding-agent resolves (the one rolldown inlined), so the wasm and the JS glue are one version.
// Without it every image is reported as omitted and never reaches the model.
function photonWasmSource() {
  const codingAgentDir = fs.realpathSync("node_modules/@earendil-works/pi-coding-agent");
  const packageJson = require.resolve("@silvia-odwyer/photon-node/package.json", {
    paths: [codingAgentDir],
  });
  const wasm = path.join(path.dirname(packageJson), "photon_rs_bg.wasm");
  if (!fs.existsSync(wasm)) {
    throw new Error(`[copy-assets] Photon wasm not found at ${wasm}`);
  }
  return wasm;
}
fs.copyFileSync(photonWasmSource(), "dist/photon_rs_bg.wasm");

// pi's README, CHANGELOG, docs (Markdown) and examples, from the coding-agent install that rolldown bundled.
const piReference = copyPiReference(
  fs.realpathSync("node_modules/@earendil-works/pi-coding-agent"),
  "dist/pi",
);

// pi's JSON schemas, from the same install: package.json's contributes.jsonValidation reads them
// from dist/schemas/, so the editor checks pi's files against the schemas of the bundled pi. The
// mcp schema is copied with its `exposure` default and descriptions rewritten (PI_SCHEMA_PATCHES).
const piSchemas = copyPiSchemas(
  fs.realpathSync("node_modules/@earendil-works/pi-coding-agent"),
  "dist/schemas",
);

// Strip sourcemap references from webview vendor scripts. The kanban webview runs
// under CSP `default-src 'none'` (no connect-src), so when devtools is open the
// browser's attempt to fetch the `.map` is blocked and reported as a CSP violation.
// The maps aren't shipped anyway; drop the `//# sourceMappingURL=` comment.
for (const vendorJs of [
  "dist/vendor/purify.min.js",
  "dist/core/export-html/vendor/highlight.min.js",
]) {
  if (!fs.existsSync(vendorJs)) continue;
  const stripped = fs
    .readFileSync(vendorJs, "utf8")
    .replace(/\s*\/\/[#@]\s*sourceMappingURL=\S+\s*$/, "");
  fs.writeFileSync(vendorJs, stripped);
}

for (const { src, dst } of dirCopies) {
  copyVendorTree(src, dst);
}

const runtimePackages = copyRuntimePackages(path.join(__dirname, "..", "dist", "node_modules"));

console.log(
  `Copied ${copies.length + dirCopies.length + 1} assets, ${piReference.docs} pi docs, ${piReference.examples} pi examples, ${piSchemas} pi schemas and ${runtimePackages.length} runtime packages to dist/`,
);
