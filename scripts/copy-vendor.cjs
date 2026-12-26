/**
 * Copy externalized runtime dependencies into dist/node_modules/ so that
 * `require("<pkg>")` from dist/extension.cjs resolves at runtime inside the
 * installed VSIX. Resolves pnpm symlinks to physical files so vsce captures them.
 *
 * The runtime packages themselves (quickjs-wasi, @anthropic-ai/claude-agent-sdk,
 * typebox, @sinclair/typebox) are listed and copied by `copyRuntimePackages` in
 * vsix-entries.cjs, which `build` also runs through copy-assets.cjs so that the F5
 * dev build has them; this script repeats that copy and adds the llm-wiki subset and
 * its smoke import, which only the package needs.
 *
 * The package does not ship the Claude Agent SDK (PACKAGE_EXCLUDED_SPECIFIERS in vsix-entries.cjs):
 * this script, which only `package` runs, leaves it out of dist/node_modules/ and removes the copy
 * `build` made, so the dist/ that vsce packs has none. `pnpm build` puts the copy back, and a dist/
 * left by `pnpm package` has to be built again before F5.
 */
const fs = require("fs");
const path = require("path");
const {
  copyPackageDir,
  copyRuntimePackages,
  dirSize,
  PACKAGE_EXCLUDED_SPECIFIERS,
} = require("./vsix-entries.cjs");

require("./build-guard.cjs").assertBuildAllowed();

const OUT_ROOT = path.join(__dirname, "..", "dist", "node_modules");

let totalBytes = 0;
for (const { spec, root, bytes } of copyRuntimePackages(OUT_ROOT, {
  exclude: PACKAGE_EXCLUDED_SPECIFIERS,
})) {
  totalBytes += bytes;
  console.log(`copied ${spec} (${(bytes / 1024).toFixed(1)} KB) from ${root}`);
}
for (const spec of PACKAGE_EXCLUDED_SPECIFIERS) {
  if (fs.existsSync(path.join(OUT_ROOT, ...spec.split("/")))) {
    throw new Error(`[copy-vendor] ${spec} is still in ${OUT_ROOT}: the package must not ship it`);
  }
  console.log(`left out ${spec}: the user's machine fetches it (src/claude-agent-sdk/)`);
}

// NOTE: the pi-mono loader <-> rolldown CJS bundle patches (罠 1/3/4/5) now live
// in rolldown.config.ts's `shim-import-meta-resolve` renderChunk plugin so that
// `pnpm build` (= F5 dev) ships a fully-patched bundle. This script is purely the
// package-time vendor copy. See docs/architecture.md "ハマりどころ".

// ---------------------------------------------------------------------------
// @gigamori/pi-llm-wiki: subset copy (A′ architecture — non-inline ESM, dynamic import)
// Copies bin/, llmwiki/, templates/, dist/, package.json, pyproject.toml, uv.lock
// from the llm-wiki package to dist/node_modules/@gigamori/pi-llm-wiki/.
// The physical placement makes import.meta.url resolve correctly for both
// src/index.ts closure and exec-bridge.ts internal resolveBaseDir() call.
// Fail-closed: missing required entries abort the build (C3 spec).
// ---------------------------------------------------------------------------

function findLlmWikiRoot() {
  // The installed package's `files` entries cover everything copied below (bin/, llmwiki/,
  // templates/, dist/, pyproject.toml, uv.lock). LLM_WIKI_REQUIRED fails the build when one is missing.
  const link = path.join(__dirname, "..", "node_modules", "@gigamori", "pi-llm-wiki");
  return fs.existsSync(link) ? fs.realpathSync(link) : undefined;
}

const LLM_WIKI_REQUIRED = [
  path.join("dist", "index.js"),
  path.join("bin", "llmwiki"),
  "llmwiki",
  "templates",
  path.join("dist", "skills"),
  path.join("dist", "prompts"),
  path.join("dist", "agents"),
];

const LLM_WIKI_INCLUDE = [
  "bin",
  "llmwiki",
  "templates",
  "dist",
  "package.json",
  "pyproject.toml",
  "uv.lock",
];

const llmWikiSrc = findLlmWikiRoot();
if (!llmWikiSrc) {
  throw new Error(
    "[copy-vendor] @gigamori/pi-llm-wiki not found in node_modules. Run `pnpm install` first.",
  );
}

// Fail-closed: verify all required entries exist in the source.
for (const rel of LLM_WIKI_REQUIRED) {
  const full = path.join(llmWikiSrc, rel);
  if (!fs.existsSync(full)) {
    throw new Error(
      `[copy-vendor] @gigamori/pi-llm-wiki required entry missing: ${rel} (at ${full}). ` +
        "Build the llm-wiki package first (pnpm --filter @gigamori/pi-llm-wiki build).",
    );
  }
}

const llmWikiDst = path.join(OUT_ROOT, "@gigamori/pi-llm-wiki");
if (fs.existsSync(llmWikiDst)) fs.rmSync(llmWikiDst, { recursive: true, force: true });
fs.mkdirSync(llmWikiDst, { recursive: true });

let llmWikiBytes = 0;
for (const entry of LLM_WIKI_INCLUDE) {
  const s = path.join(llmWikiSrc, entry);
  const d = path.join(llmWikiDst, entry);
  if (!fs.existsSync(s)) continue; // optional entries (pyproject.toml / uv.lock may be absent)
  const stat = fs.statSync(s);
  if (stat.isDirectory()) {
    copyPackageDir(s, d);
  } else {
    fs.copyFileSync(s, d);
  }
}
llmWikiBytes = dirSize(llmWikiDst);
totalBytes += llmWikiBytes;
console.log(
  `copied @gigamori/pi-llm-wiki (${(llmWikiBytes / 1024).toFixed(1)} KB) from ${llmWikiSrc}`,
);

// Fail-closed: smoke-import the vendored llm-wiki entry under an INSTALLED-VSIX-
// EQUIVALENT layout, so a missing vendored runtime dependency (e.g. typebox,
// @earendil-works/pi-coding-agent) fails the BUILD instead of failing silently
// at extension preload time (the runtime failure surfaces only as a missable
// warning toast and llm-wiki never registers).
//
// S7 (vendor-smoke-false-negative, 2026-08-03): importing directly from
// OUT_ROOT (dist/node_modules) in place is a false-negative — Node's ESM
// resolution walks up past dist/node_modules to this repo's own
// node_modules/@earendil-works/pi-coding-agent (a real `file:` dependency of
// pi-studio itself), which does NOT exist in the installed VSIX
// (<ext>/dist/node_modules/... has no such ancestor). This missed two real
// defects that only broke after packaging (typebox 2026-07-13,
// @earendil-works/pi-coding-agent 2026-08-03 — see
// _projects/pi-extensions-dev/project-notes/specs/llm-wiki-studio-bundle-design.md
// §v3). Fix (案B, isolated execution): copy the fully-assembled OUT_ROOT into a
// fresh temp directory with no ancestor node_modules, then smoke-import from
// there — faithful to the installed layout, no exclusion logic needed for the
// llm-wiki-side dynamic `import("@earendil-works/pi-coding-agent")` fallback
// (dynamic import is evaluated lazily, not at module-load time, so it cannot
// produce a false failure here).
//
// K1 (vendor-smoke-false-negative, 2026-08-04): isolated execution alone is an
// environment-dependent hole — it relies on the isolated temp root having no
// ancestor node_modules. If a scoped package (e.g. @earendil-works/*) is ever
// installed above os.tmpdir() (observed in this environment: a stray package
// under C:\Users\<user>\node_modules), a genuinely-missing vendored dependency
// resolves from that ancestor instead and the smoke test false-PASSes again.
// Fix (案C, resolve-hook boundary check, layered on top of 案B): register a
// `node:module` resolve hook (registerHooks) before importing the entry, and
// require every resolution reached during module load (relative imports,
// `node:` builtins excepted) to land inside the isolated extension root. A
// resolution that escapes the boundary — regardless of whether it happens to
// succeed — is treated the same as ERR_MODULE_NOT_FOUND. This needs no static
// specifier enumeration (so it automatically covers vendored packages'
// transitive deps) and, like 案B, is unaffected by the llm-wiki dynamic
// `import("@earendil-works/pi-coding-agent")` fallback (dynamic import is not
// evaluated at module-load time, so it never reaches the hook here).
// registerHooks() is Release Candidate as of Node 22.15.0/23.5.0 (see
// package.json engines.node) — a hard capability check below fails the build
// on older Node rather than silently skipping the boundary check.
{
  const os = require("os");
  const { spawnSync } = require("child_process");

  if (typeof require("module").registerHooks !== "function") {
    throw new Error(
      "[copy-vendor] Node lacks node:module registerHooks() (added in v22.15.0 / v23.5.0; " +
        `see package.json engines.node). Running under ${process.version}. The K1 boundary-` +
        "check smoke test cannot run without it, and there is no silent fallback — upgrade Node.",
    );
  }

  // Shared driver: registers a resolve hook that requires every module-load-time
  // resolution to land inside a given boundary directory, then imports a given
  // entry file and reports { imported, error, violations } as JSON on stdout.
  // Used both for the real smoke test and for the D3 self-diagnosis below, so
  // both runs exercise the exact same hook logic (no drift between "the hook we
  // tested" and "the hook that actually gates the build").
  const DRIVER_SOURCE = `
import { registerHooks } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";

const [, , boundaryDirArg, entryPathArg] = process.argv;

function normalizeBoundary(dir) {
  const real = realpathSync(dir);
  let href = pathToFileURL(real).href;
  if (!href.endsWith("/")) href += "/";
  return process.platform === "win32" ? href.toLowerCase() : href;
}

function normalizeTarget(url) {
  if (url.startsWith("file:")) {
    try {
      const real = realpathSync(fileURLToPath(url));
      url = pathToFileURL(real).href;
    } catch {
      // Not on disk (e.g. a builtin-like virtual url) — compare the raw url.
    }
  }
  return process.platform === "win32" ? url.toLowerCase() : url;
}

const boundary = normalizeBoundary(boundaryDirArg);
const selfUrl = import.meta.url;
const violations = [];

registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    const url = result.url;
    if (/^(node|data):/.test(url) || url === selfUrl) return result;
    if (!normalizeTarget(url).startsWith(boundary)) {
      violations.push({ specifier, from: context.parentURL, to: url });
    }
    return result;
  },
});

let imported = true;
let error = null;
try {
  await import(pathToFileURL(entryPathArg).href);
} catch (e) {
  imported = false;
  error = e && e.stack ? e.stack : String(e);
}
process.stdout.write(JSON.stringify({ imported, error, violations }));
`;

  const driverRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-vendor-smoke-driver-"));
  const driverPath = path.join(driverRoot, "boundary-smoke-driver.mjs");
  fs.writeFileSync(driverPath, DRIVER_SOURCE);

  function runBoundarySmoke(boundaryDir, entryPath) {
    const proc = spawnSync(process.execPath, [driverPath, boundaryDir, entryPath], {
      encoding: "utf8",
    });
    if (proc.status !== 0 || !proc.stdout) {
      throw new Error(
        `[copy-vendor] boundary-smoke driver crashed (exit ${proc.status}):\n${proc.stderr}`,
      );
    }
    return JSON.parse(proc.stdout);
  }

  try {
    // D3: self-diagnosis. Plant a fixture where a "vendored" entry statically
    // imports a specifier that exists ONLY outside the boundary (ancestor
    // pollution), and confirm the hook reports it as a violation. If it
    // doesn't, the hook mechanism itself is broken/changed and the real smoke
    // test below cannot be trusted — fail the build instead of silently
    // degrading to 案B-only (no direct-resolution check).
    const selfDiagRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-vendor-smoke-selfdiag-"));
    try {
      const canaryName = "pi-vendor-smoke-selfdiag-canary";
      const canaryDir = path.join(selfDiagRoot, "node_modules", canaryName);
      fs.mkdirSync(canaryDir, { recursive: true });
      fs.writeFileSync(
        path.join(canaryDir, "package.json"),
        JSON.stringify({ name: canaryName, version: "1.0.0", type: "module", main: "index.js" }),
      );
      fs.writeFileSync(path.join(canaryDir, "index.js"), 'export const marker = "leak";\n');

      const probeDir = path.join(selfDiagRoot, "ext", "dist", "node_modules", "@probe", "entry");
      fs.mkdirSync(probeDir, { recursive: true });
      fs.writeFileSync(
        path.join(probeDir, "package.json"),
        JSON.stringify({
          name: "@probe/entry",
          version: "1.0.0",
          type: "module",
          main: "index.js",
        }),
      );
      fs.writeFileSync(
        path.join(probeDir, "index.js"),
        `import { marker } from ${JSON.stringify(canaryName)};\nexport const ok = marker;\n`,
      );

      const result = runBoundarySmoke(
        path.join(selfDiagRoot, "ext"),
        path.join(probeDir, "index.js"),
      );
      const caught = result.imported && result.violations.some((v) => v.specifier === canaryName);
      if (!caught) {
        throw new Error(
          "[copy-vendor] boundary-smoke self-diagnosis FAILED: a planted ancestor-pollution " +
            "import was not reported as a violation, so the K1 resolve-hook boundary check " +
            `cannot be trusted this run (driver result: ${JSON.stringify(result)}). ` +
            "Refusing to rely on it — fix the driver or the Node registerHooks() behavior.",
        );
      }
      console.log("[copy-vendor] boundary-smoke self-diagnosis OK (hook detects ancestor leaks)");
    } finally {
      fs.rmSync(selfDiagRoot, { recursive: true, force: true });
    }

    // Real smoke test. D1: nest the isolated copy one level (.../ext/dist/node_modules/...)
    // so the boundary is the extension root, not the temp root itself.
    const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-vendor-smoke-"));
    try {
      const isolatedExtRoot = path.join(isolatedRoot, "ext");
      const isolatedDistNodeModules = path.join(isolatedExtRoot, "dist", "node_modules");
      copyPackageDir(OUT_ROOT, isolatedDistNodeModules);
      const entryPath = path.join(
        isolatedDistNodeModules,
        "@gigamori",
        "pi-llm-wiki",
        "dist",
        "index.js",
      );

      const result = runBoundarySmoke(isolatedExtRoot, entryPath);
      if (!result.imported) {
        throw new Error(
          "[copy-vendor] vendored @gigamori/pi-llm-wiki fails to resolve under the installed-" +
            `VSIX-equivalent layout (isolated smoke test, no ancestor node_modules):\n${result.error}`,
        );
      }
      if (result.violations.length > 0) {
        throw new Error(
          "[copy-vendor] vendored @gigamori/pi-llm-wiki resolved a dependency OUTSIDE the " +
            "isolated extension root during module load — this would fail in the installed " +
            "VSIX even though it just succeeded here (K1: ancestor node_modules leak):\n" +
            JSON.stringify(result.violations, null, 2),
        );
      }
      console.log(
        "[copy-vendor] vendored @gigamori/pi-llm-wiki isolated smoke-import OK " +
          "(installed-layout equivalent, boundary-checked)",
      );
    } finally {
      fs.rmSync(isolatedRoot, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(driverRoot, { recursive: true, force: true });
  }
}

// Fail-closed: the image resize worker must resize an image. coding-agent answers `null`, not an
// error, when the worker cannot load Photon, and the host then reports every image as omitted,
// so a worker or wasm that is missing or broken ships without any other failure (the banner
// defect of v1.0.2, found only after two releases). The smoke runs the worker from a copy laid out
// like the installed extension; see image-resize-smoke.cjs.
{
  const { assertImageResizeWorker } = require("./image-resize-smoke.cjs");
  const checked = assertImageResizeWorker(
    path.join(__dirname, "..", "dist"),
    path.join(__dirname, "..", "package.json"),
  );
  console.log(
    `[copy-vendor] image resize worker smoke OK (${checked.join(", ")} PNG resized as expected, installed-layout equivalent)`,
  );
}

console.log(`vendor total: ${(totalBytes / 1024).toFixed(1)} KB at ${OUT_ROOT}`);
