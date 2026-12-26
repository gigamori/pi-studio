import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin, type RolldownLog, type RolldownOptions } from "rolldown";
import {
  createPiBuild,
  IMAGE_RESIZE_WORKER_BANNER,
  isUnresolvedLlamaExtensionImport,
  shimImportMetaResolvePlugin,
  thirdPartyNoticesPlugin as buildThirdPartyNoticesPlugin,
  type ThirdPartyNotices,
} from "./src/build/plugins.ts";

// The plugins and source patches live in src/build/plugins.ts, which builds nothing on import and
// takes pi-studio's root as an argument; this file is the pi-studio build that uses them.
export {
  bindCodingAgentVersion,
  forceEmbeddedExtensionModules,
  IMAGE_RESIZE_WORKER_BANNER,
  PI_ASSET_PATH_PREFIX,
  PI_BUILTIN_DIR_CHOICE,
  PINNED_CODEMODE_WORKER_URL,
  pinCodemodeWorkerUrl,
  pinPiAssetPaths,
  pinPiBuiltinDirs,
  readCallbackHostPerLogin,
  tagExportAllNamespaces,
} from "./src/build/plugins.ts";

const piBuild = createPiBuild(path.dirname(fileURLToPath(import.meta.url)));

// web-tree-sitter's ESM build (the one the `import` condition resolves to) carries Emscripten glue
// that calls `eval` directly, which rolldown reports as an `[EVAL]` warning. The glue is vendored
// and its use of `eval` is not ours to change, so only that module's warning is dropped: the log
// must carry code EVAL and the id of a file under node_modules/web-tree-sitter/ (the id is an
// absolute path, with backslashes on Windows). An `[EVAL]` from any other module still reaches
// the build output.
const WEB_TREE_SITTER_MODULE = /[\\/]node_modules[\\/]web-tree-sitter[\\/]/;

export function isWebTreeSitterEvalLog(log: Pick<RolldownLog, "code" | "id">): boolean {
  return log.code === "EVAL" && typeof log.id === "string" && WEB_TREE_SITTER_MODULE.test(log.id);
}

export function pinPiAssetPathsPlugin(): Plugin {
  return piBuild.pinPiAssetPathsPlugin();
}

export function pinPiBuiltinDirsPlugin(): Plugin {
  return piBuild.pinPiBuiltinDirsPlugin();
}

export function perLoginCallbackHostPlugin(): Plugin {
  return piBuild.perLoginCallbackHostPlugin();
}

// Third-party notices (scripts/third-party-notices.cjs): every bundle below reports the modules it
// carries, and dist/THIRD-PARTY-NOTICES.txt is written once all of them have, together with the
// packages the build copies into dist/ without bundling. The packages in `required` sit in
// different bundles or copies; a notice without one of them means the collection broke, and the
// build fails instead of shipping a short list.
const { thirdPartyNoticesCollector } = createRequire(import.meta.url)(
  "./scripts/third-party-notices.cjs",
) as {
  thirdPartyNoticesCollector(options: {
    bundles: string[];
    outFile: string;
    required: string[];
  }): ThirdPartyNotices;
};
export const THIRD_PARTY_NOTICES_BUNDLES = [
  "extension",
  "webview",
  "session-dashboard",
  "codemode-worker",
  "image-resize-worker",
  "env-skill",
  "bedrock",
];
const thirdPartyNotices = thirdPartyNoticesCollector({
  bundles: THIRD_PARTY_NOTICES_BUNDLES,
  outFile: "dist/THIRD-PARTY-NOTICES.txt",
  required: [
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-schema",
    "@earendil-works/pi-telemetry",
    "lit",
    "quickjs-wasi",
    "@silvia-odwyer/photon-node",
    "dompurify",
    "@aws-sdk/client-bedrock-runtime",
  ],
});

export function thirdPartyNoticesPlugin(
  bundle: string,
  notices: ThirdPartyNotices = thirdPartyNotices,
): Plugin {
  return buildThirdPartyNoticesPlugin(bundle, notices);
}

// A main checkout marked as shared is used by parallel sessions, and a build there replaces the
// dist/ they read (scripts/build-guard.cjs). The check runs in buildStart, not when this file loads,
// because the vitest suites import it; every bundle carries it, so `pnpm dev` and `rolldown -c` stop too.
const { buildRefusal } = createRequire(import.meta.url)("./scripts/build-guard.cjs") as {
  buildRefusal(root: string): string | undefined;
};

export function buildGuardPlugin(
  root: string = path.dirname(fileURLToPath(import.meta.url)),
): Plugin {
  return {
    name: "build-guard",
    buildStart() {
      const refusal = buildRefusal(root);
      if (refusal !== undefined) throw new Error(refusal);
    },
  };
}

function withBuildGuard(entries: RolldownOptions[]): RolldownOptions[] {
  return entries.map((entry) => ({ ...entry, plugins: [buildGuardPlugin(), entry.plugins] }));
}

export default defineConfig(
  withBuildGuard([
    // Extension host bundle (Node.js / CJS)
    {
      input: "src/extension.ts",
      // typebox must be external: pi-mono's jiti loader calls require.resolve("@sinclair/typebox")
      // at runtime from the bundle's location. scripts/copy-vendor.cjs ships the package alongside.
      // @anthropic-ai/claude-agent-sdk must be external too, and it must stay external: the package
      // does not ship the SDK (its license grants no redistribution), so a bundle that inlined it
      // would ship it (check-vsix cannot see an inlined SDK, so src/vsix-entries.test.ts holds this
      // list to it). pi-claude-agent-sdk
      // imports it from the directory the host names (src/claude-agent-sdk/source.ts), or, with no
      // host source, with a dynamic import that resolves from the bundle's location; the `build`
      // copy in dist/node_modules/ (copy-assets.cjs) is what the F5 dev build uses, and `package`
      // removes it (copy-vendor.cjs). The platform binary of the claude CLI is NOT bundled either
      // and must be user-installed.
      // ws (the "Open in Browser" server) loads its two native add-ons only when present, so they
      // stay external.
      external: [
        "vscode",
        "@sinclair/typebox",
        "@anthropic-ai/claude-agent-sdk",
        "bufferutil",
        "utf-8-validate",
      ],
      platform: "node",
      output: {
        file: "dist/extension.cjs",
        format: "cjs",
        sourcemap: true,
        codeSplitting: false,
        // Shim for import.meta.resolve — rolldown replaces import.meta with {}
        // in CJS output, so {}.resolve fails at runtime. This banner provides a
        // CJS-compatible polyfill used by the renderChunk replacement below. It stays although the
        // provider no longer resolves the SDK with it unless no host source is registered: pi's
        // loader and other bundled code resolve through it too.
        // fail-safe: getAliases()'s fallback may reach this even for unresolvable
        // specifiers, so return undefined instead of throwing (replaces the old
        // copy-vendor ALIAS_RE try/catch wrapper).
        banner:
          'var __import_meta_resolve = (s) => { try { return require("url").pathToFileURL(require.resolve(s)).href; } catch { return undefined; } };',
      },
      // Build-time patches for pi-mono ⇄ rolldown CJS bundle mismatches
      // (罠 1/3/4/6/7/10, see docs/architecture.md). `codingAgentVersionPlugin` binds
      // coding-agent's own package version before bundling and `pinPiAssetPathsPlugin`
      // points its README, docs and examples paths at dist/pi/ (罠 10), `pinPiBuiltinDirsPlugin`
      // makes its theme and export template lookups use dist/ also from a checkout; the
      // renderChunk patcher handles loader interop. All fail closed when their target site drifts.
      plugins: [
        piBuild.codingAgentVersionPlugin(),
        pinPiAssetPathsPlugin(),
        pinPiBuiltinDirsPlugin(),
        perLoginCallbackHostPlugin(),
        piBuild.llamaExtensionPlugin(),
        thirdPartyNoticesPlugin("extension"),
        shimImportMetaResolvePlugin,
      ],
      onLog(level, log, handler) {
        if (log.code === "EMPTY_IMPORT_META" || isWebTreeSitterEvalLog(log)) return;
        handler(isUnresolvedLlamaExtensionImport(log) ? "error" : level, log);
      },
    },
    // WebView bundle (browser / IIFE)
    {
      input: "src/webview/webview-entry.ts",
      platform: "browser",
      plugins: [thirdPartyNoticesPlugin("webview")],
      resolve: {
        alias: {
          process: path.resolve("src/webview/process-shim.ts"),
        },
      },
      output: {
        file: "dist/webview.js",
        format: "iife",
        sourcemap: false,
        // The browser page loads this file on every visit and a phone parses all of it (about 9 MiB
        // as written); minified, there is less to parse. Legal comments stay (output `comments`).
        minify: true,
      },
      transform: {
        define: {
          "import.meta.url": "'https://localhost/'",
        },
      },
    },
    // Session Dashboard WebviewPanel (browser / IIFE)
    {
      input: "src/session-dashboard/session-dashboard-entry.ts",
      platform: "browser",
      plugins: [thirdPartyNoticesPlugin("session-dashboard")],
      output: {
        file: "dist/session-dashboard.js",
        format: "iife",
        sourcemap: false,
      },
    },
    // Codemode sandbox worker (Node worker thread / ESM, see 罠 7). ESM because
    // package.json declares "type": "module". quickjs-wasi's JS is inlined; the
    // host reads quickjs-wasi/quickjs.wasm from dist/node_modules/ (copy-vendor).
    {
      input: piBuild.codemodeWorkerEntryPath,
      platform: "node",
      plugins: [thirdPartyNoticesPlugin("codemode-worker")],
      output: {
        file: "dist/worker.js",
        format: "esm",
        sourcemap: false,
        codeSplitting: false,
      },
    },
    // Image resize worker (Node worker thread / ESM, same reason as the codemode worker). Photon's
    // JS is inlined and reads photon_rs_bg.wasm from the directory of the file that holds it;
    // copy-assets.cjs places dist/photon_rs_bg.wasm for this worker and for the in-process
    // fallback inlined in dist/extension.cjs.
    {
      input: piBuild.imageResizeWorkerEntryPath,
      platform: "node",
      plugins: [thirdPartyNoticesPlugin("image-resize-worker")],
      output: {
        file: "dist/image-resize-worker.js",
        format: "esm",
        sourcemap: false,
        codeSplitting: false,
        banner: IMAGE_RESIZE_WORKER_BANNER,
      },
    },
    // Bedrock (Node / CJS). pi-ai's Bedrock implementation and the AWS SDK it imports, kept out of
    // dist/extension.cjs so the extension host does not parse them at every start;
    // src/bedrock/loader.ts requires this file on the first Bedrock request. CJS like the extension
    // bundle, ".cjs" because package.json declares "type": "module". It inlines no coding-agent
    // code, so the extension bundle's patches are not applied: they fail closed on a bundle without
    // their target sites.
    {
      input: "src/bedrock/entry.ts",
      platform: "node",
      plugins: [thirdPartyNoticesPlugin("bedrock")],
      output: {
        file: "dist/bedrock.cjs",
        format: "cjs",
        sourcemap: false,
        codeSplitting: false,
      },
    },
    // pi-studio-env skill script (Node / ESM, run as `node <file>` by the model through bash).
    // Standalone: it imports only src/env-skill and src/env-facts, which load no vscode or pi
    // package. The skill's SKILL.md is generated at runtime with this file's absolute path.
    {
      input: "src/env-skill/main.ts",
      platform: "node",
      plugins: [thirdPartyNoticesPlugin("env-skill")],
      output: {
        file: "dist/skills/pi-studio-env/pi-studio-env.mjs",
        format: "esm",
        sourcemap: false,
        codeSplitting: false,
      },
    },
  ]),
);
