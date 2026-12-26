// plugins.ts — the rolldown plugins and source patches a bundle needs when it inlines pi's coding
// agent (the extension host bundle, and any other Node host that bundles pi-studio's chat code).
//
// Importing this module starts no build and reads nothing from disk: everything that depends on
// where pi-studio's dependencies are installed is resolved by `createPiBuild(root)`, from the
// pi-studio root the caller names. The root's `node_modules` holds the packages the patches target.
// `thirdPartyNoticesPlugin` takes its collector as an argument for the same reason: it is the
// caller's build that decides what to collect.
//
// One thing the root's coding-agent is used for besides patching: `llamaExtensionPlugin` resolves the
// import `virtual:pi-coding-agent/llama-extension` to coding-agent's own `dist/extensions/llama/index.js`.
// pi's root export has neither that factory nor `builtInExtensions`, and its `exports` map has no
// deep path, so the file is reached by path (scripts/llama-extension-path.cjs).

import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Plugin } from "rolldown";

export function bindCodingAgentVersion(source: string, version: string): string {
  const initializer = 'export const VERSION = pkg.version || "0.0.0";';
  const occurrences = source.split(initializer).length - 1;
  if (occurrences !== 1) {
    throw new Error(
      `[bind-coding-agent-version] expected exactly one VERSION initializer, found ${occurrences}`,
    );
  }
  return source.replace(initializer, `export const VERSION = ${JSON.stringify(version)};`);
}

// pi-ai's Anthropic and ChatGPT sign-in flows read PI_OAUTH_CALLBACK_HOST once, into a
// module-level constant. `extension.ts` imports pi-ai's `bun-oauth`, which imports both
// flows statically, so the bundle evaluates the constant at activation, before the first
// `applyCallbackHost()` (`auth-model-controller.ts`, run per login) writes the
// `pi.oauth.callbackHost` setting into the environment. The listener then stays on
// 127.0.0.1 whatever the setting says. The Codex and OpenRouter flows already read the
// variable per call; make these two read it per call too. Every message names the removal
// route: the patch must go once pi-ai reads the host lazily itself.
const PER_LOGIN_CALLBACK_HOST_INITIALIZER =
  'const CALLBACK_HOST = getProviderEnvValue("PI_OAUTH_CALLBACK_HOST") || "127.0.0.1";';
// One line, so the module's line numbers (and the sourcemap) stay valid.
const PER_LOGIN_CALLBACK_HOST_GETTER =
  'function getCallbackHost() { return getProviderEnvValue("PI_OAUTH_CALLBACK_HOST") || "127.0.0.1"; }';

export function readCallbackHostPerLogin(source: string, moduleName: string): string {
  const where = `[per-login-callback-host] ${moduleName}`;
  const hint = "pi-ai may now read the host lazily itself: remove this patch if so";
  const initializers = source.split(PER_LOGIN_CALLBACK_HOST_INITIALIZER).length - 1;
  if (initializers !== 1) {
    throw new Error(
      `${where}: expected exactly one CALLBACK_HOST initializer of the known shape, found ${initializers} (${hint})`,
    );
  }
  if (/\bgetCallbackHost\b/.test(source)) {
    throw new Error(`${where}: getCallbackHost is already defined (${hint})`);
  }
  const withoutInitializer = source.replace(PER_LOGIN_CALLBACK_HOST_INITIALIZER, "");
  const uses = withoutInitializer.match(/\bCALLBACK_HOST\b/g)?.length ?? 0;
  if (uses !== 1) {
    throw new Error(`${where}: expected exactly one CALLBACK_HOST use, found ${uses} (${hint})`);
  }
  return source
    .replace(PER_LOGIN_CALLBACK_HOST_INITIALIZER, PER_LOGIN_CALLBACK_HOST_GETTER)
    .replace(/\bCALLBACK_HOST\b/, "getCallbackHost()");
}

// coding-agent's `getReadmePath()`, `getDocsPath()` and `getExamplesPath()` resolve
// `<package dir>/README.md`, `<package dir>/docs` and `<package dir>/examples`. They feed the
// system prompt's "Main documentation", "Additional docs" and "Examples" lines (the section for
// questions about pi itself) and the `CODEMODE_DOCS_PATH` constant of the codemode tool
// description. In this bundle the package dir is the extension root: its `docs/` is not shipped,
// and its README is pi-studio's, whose links point at a `docs/manual/` the VSIX does not carry.
// `scripts/copy-assets.cjs` places pi's README, docs and examples under `dist/pi/`; this patch
// points the three functions there (the README's relative `docs/*.md` links then resolve too).
// Applied to the module's ESM source (like `bindCodingAgentVersion`), where the bodies are plain
// text, and fail closed on any drift.
const PI_ASSET_PATH_FUNCTIONS = [
  { name: "getReadmePath", entry: "README.md" },
  { name: "getDocsPath", entry: "docs" },
  { name: "getExamplesPath", entry: "examples" },
] as const;
const PI_ASSET_PATH_HINT =
  "pi may now resolve its README, docs and examples itself: remove this patch if so";
// The arguments that go between `getPackageDir()` and the file or directory name. One string, so
// the patch and its tests name the same place.
export const PI_ASSET_PATH_PREFIX = '"dist", "pi", ';

export function pinPiAssetPaths(source: string): string {
  let result = source;
  for (const { name, entry } of PI_ASSET_PATH_FUNCTIONS) {
    const declarations = result.match(new RegExp(`function ${name}\\(`, "g"))?.length ?? 0;
    if (declarations !== 1) {
      throw new Error(
        `[pin-pi-asset-paths] expected exactly one ${name} declaration, found ${declarations} (${PI_ASSET_PATH_HINT})`,
      );
    }
    const body = new RegExp(
      `(export function ${name}\\(\\) \\{\\s*return resolve\\(join\\(getPackageDir\\(\\), )"${entry.replaceAll(".", "\\.")}"(\\)\\);\\s*\\})`,
      "g",
    );
    const sites = result.match(body)?.length ?? 0;
    if (sites !== 1) {
      throw new Error(
        `[pin-pi-asset-paths] expected exactly one ${name} body of the known shape, found ${sites} (${PI_ASSET_PATH_HINT})`,
      );
    }
    result = result.replace(
      body,
      (_match, head: string, tail: string) => `${head}${PI_ASSET_PATH_PREFIX}"${entry}"${tail}`,
    );
  }
  return result;
}

// coding-agent's `getThemesDir()` and `getExportTemplateDir()` look for pi's built-in themes and
// its HTML export template under `<package dir>/src` when that directory exists (taking the package
// dir for a checkout of pi's sources) and under `<package dir>/dist` otherwise. In a bundle the
// package dir is the nearest directory above the bundle that has a package.json: the pi-studio or
// web host checkout when the bundle runs from one, and that has a `src/` of its own. The files are
// only ever placed in `dist/` (`scripts/copy-assets.cjs`, and the web host's
// `scripts/runtime-files.cjs`), so from a checkout the lookup finds no theme (`buildPiTheme` swallows
// that) and the export template read fails with ENOENT. An installed VSIX has no `src/` and takes
// `dist`; pin that choice. `getInteractiveAssetsDir()` makes the same choice and is left alone:
// nothing places `modes/interactive/assets` in `dist/`. Applied to the module's ESM source (like
// `pinPiAssetPaths`), and fails closed on any drift.
const PI_BUILTIN_DIR_FUNCTIONS = [
  { name: "getThemesDir", tail: '"modes", "interactive", "theme"' },
  { name: "getExportTemplateDir", tail: '"core", "export-html"' },
] as const;
const PI_BUILTIN_DIR_HINT = "pi may now choose dist/ itself: remove this patch if so";
// The statement that goes in place of the `existsSync(...) ? "src" : "dist"` choice. One string,
// so the patch and its tests name the same text.
export const PI_BUILTIN_DIR_CHOICE = 'const srcOrDist = "dist";';

export function pinPiBuiltinDirs(source: string): string {
  let result = source;
  for (const { name, tail } of PI_BUILTIN_DIR_FUNCTIONS) {
    const declarations = result.match(new RegExp(`function ${name}\\(`, "g"))?.length ?? 0;
    if (declarations !== 1) {
      throw new Error(
        `[pin-pi-builtin-dirs] expected exactly one ${name} declaration, found ${declarations} (${PI_BUILTIN_DIR_HINT})`,
      );
    }
    // From the declaration to its choice and the return after it, never past the function's end.
    const body = new RegExp(
      `(export function ${name}\\(\\) \\{(?:(?!\\n\\})[\\s\\S])*?)const srcOrDist = existsSync\\(join\\(packageDir, "src"\\)\\) \\? "src" : "dist";(\\s*return join\\(packageDir, srcOrDist, ${tail}\\);\\s*\\})`,
      "g",
    );
    const sites = result.match(body)?.length ?? 0;
    if (sites !== 1) {
      throw new Error(
        `[pin-pi-builtin-dirs] expected exactly one ${name} body of the known shape, found ${sites} (${PI_BUILTIN_DIR_HINT})`,
      );
    }
    result = result.replace(
      body,
      (_match, head: string, rest: string) => `${head}${PI_BUILTIN_DIR_CHOICE}${rest}`,
    );
  }
  return result;
}

export function forceEmbeddedExtensionModules(source: string): string {
  const initializer = "usesEmbeddedModules = isBunBinary || isNodeSeaBinary || isBundledNode;";
  const initializers = source.split(initializer).length - 1;
  if (initializers !== 1) {
    throw new Error(
      `[force-embedded-extension-modules] expected exactly one usesEmbeddedModules initializer, found ${initializers}`,
    );
  }
  const branches = source.split("usesEmbeddedModules ?").length - 1;
  if (branches !== 2) {
    throw new Error(
      `[force-embedded-extension-modules] expected exactly two usesEmbeddedModules branches, found ${branches}`,
    );
  }
  return source.replace(initializer, "usesEmbeddedModules = true;");
}

const CODEMODE_WORKER_URL_DECLARATION = /function defaultWorkerUrl(?:\$\d+)?\(\)/g;
const CODEMODE_WORKER_URL_FUNCTION =
  /function (defaultWorkerUrl(?:\$\d+)?)\(\) \{\s*return new URL\(require\("url"\)\.pathToFileURL\(__filename\)\.href\.endsWith\("\.ts"\) \? "\.\/worker\.ts" : "\.\/worker\.js", require\("url"\)\.pathToFileURL\(__filename\)\.href\);\s*\}/g;
// The pinned expression is also how the bundle shows the patch: rolldown drops
// comments and folds constants after renderChunk, so a separate marker would not survive.
export const PINNED_CODEMODE_WORKER_URL =
  'new URL("./worker.js", require("url").pathToFileURL(__filename).href)';

export function pinCodemodeWorkerUrl(source: string): string {
  const declarations = source.match(CODEMODE_WORKER_URL_DECLARATION)?.length ?? 0;
  if (declarations !== 1) {
    throw new Error(
      `[pin-codemode-worker-url] expected exactly one defaultWorkerUrl declaration, found ${declarations}`,
    );
  }
  const sites = source.match(CODEMODE_WORKER_URL_FUNCTION)?.length ?? 0;
  if (sites !== 1) {
    throw new Error(
      `[pin-codemode-worker-url] expected exactly one defaultWorkerUrl body of the known shape, found ${sites}`,
    );
  }
  return source.replace(
    CODEMODE_WORKER_URL_FUNCTION,
    (_match, name: string) => `function ${name}() {\n\treturn ${PINNED_CODEMODE_WORKER_URL};\n}`,
  );
}

// rolldown's __exportAll sets Symbol.toStringTag="Module" but not __esModule, which jiti's
// interop branches on. renderChunk receives an EXPANDED form
//   `if (!no_symbols) { __defProp(target, Symbol.toStringTag, { value: "Module" }); }`
// which rolldown later compacts to a brace-less one-liner. Match only the invariant inner
// __defProp statement (unique to __exportAll: `target`, not the webpack/CJS `e`/`exports`
// variants) so the patch is stable across both forms; the quote class tolerates
// single/double normalization. rolldown renames its runtime helper to `__defProp$<n>` when a
// bundled module declares its own top-level `__defProp` (web-tree-sitter does), so the callee
// is `__defProp` or `__defProp$<n>`; the added statement reuses the matched identifier.
const EXPORT_ALL_MODULE_TAG =
  /((__defProp(?:\$\d+)?)\(target, Symbol\.toStringTag, \{ value: ['"]Module['"] \}\);)/g;

// The image resize worker is built as ESM (package.json declares "type": "module"), but Photon's
// entry is CommonJS and finds its wasm with `require("path").join(__dirname, "photon_rs_bg.wasm")`.
// rolldown inlines that code unchanged and ESM has no `__dirname`: without this the worker loads no
// Photon and answers every image with null, which the host reports as an omitted image.
export const IMAGE_RESIZE_WORKER_BANNER =
  'import { fileURLToPath as __photonFileURLToPath } from "node:url"; import { dirname as __photonDirname } from "node:path"; const __dirname = __photonDirname(__photonFileURLToPath(import.meta.url));';

export function tagExportAllNamespaces(source: string): string {
  const tagged = source.replace(
    EXPORT_ALL_MODULE_TAG,
    (_match, statement: string, defProp: string) =>
      `${statement}\n\t\t${defProp}(target, "__esModule", { value: true });`,
  );
  if (tagged === source) {
    throw new Error(
      "[shim-import-meta-resolve] patch site not found: 罠4 __exportAll __esModule tag",
    );
  }
  return tagged;
}

/** What `createPiBuild` resolved from a pi-studio root. */
export interface PiBuild {
  /** coding-agent's own worker entry for bundled builds; the codemode worker bundle's input. */
  readonly codemodeWorkerEntryPath: string;
  /** coding-agent's image resize worker; the image resize worker bundle's input. */
  readonly imageResizeWorkerEntryPath: string;
  codingAgentVersionPlugin(): Plugin;
  pinPiAssetPathsPlugin(): Plugin;
  pinPiBuiltinDirsPlugin(): Plugin;
  perLoginCallbackHostPlugin(): Plugin;
  /**
   * Resolves `virtual:pi-coding-agent/llama-extension` to coding-agent's llama.cpp extension and
   * checks that it still has one default export. Only a bundle that holds the import takes it: the
   * plugin fails the build of a bundle that never resolved the import.
   */
  llamaExtensionPlugin(): Plugin;
}

/** The import the source uses for pi's llama.cpp extension factory (src/extensions/llama-extension.d.ts). */
const LLAMA_EXTENSION_SPECIFIER = "virtual:pi-coding-agent/llama-extension";

/**
 * Whether `log` reports that the llama.cpp extension import was left unresolved, which rolldown
 * only warns about (the bundle would then `require` the id at run time). A bundle that holds the
 * import but not `llamaExtensionPlugin` is caught by this, so the config's `onLog` raises it to an
 * error; a bundle that has the plugin is caught by the plugin's own `buildEnd`.
 */
export function isUnresolvedLlamaExtensionImport(log: {
  code?: string;
  message?: string;
}): boolean {
  return (
    log.code === "UNRESOLVED_IMPORT" && (log.message ?? "").includes(LLAMA_EXTENSION_SPECIFIER)
  );
}

interface LlamaExtensionPathHelper {
  LLAMA_EXTENSION_HINT: string;
  llamaExtensionPath(piStudioRoot: string): string;
}

/**
 * Resolve the packages the plugins patch, from `root`'s own `node_modules`, and build the plugins
 * over them. Targets are matched by realpath, so a `node_modules` that links to a checkout (a
 * `file:` dependency) works.
 */
export function createPiBuild(root: string): PiBuild {
  const codingAgentPackageJsonPath = path.join(
    root,
    "node_modules/@earendil-works/pi-coding-agent/package.json",
  );
  const codingAgentPackageDir = path.dirname(realpathSync(codingAgentPackageJsonPath));
  const codingAgentConfigPath = realpathSync(path.join(codingAgentPackageDir, "dist/config.js"));
  const codingAgentPackage = JSON.parse(readFileSync(codingAgentPackageJsonPath, "utf8")) as {
    version?: unknown;
  };
  const rawCodingAgentVersion = codingAgentPackage.version;
  if (typeof rawCodingAgentVersion !== "string" || rawCodingAgentVersion.length === 0) {
    throw new Error("[bind-coding-agent-version] dependency package has no version");
  }
  const codingAgentVersion: string = rawCodingAgentVersion;
  // coding-agent's own worker entry for bundled builds; it only imports
  // `@earendil-works/pi-codemode/worker`, which resolves from coding-agent's install.
  const codemodeWorkerEntryPath = realpathSync(
    path.join(codingAgentPackageDir, "dist/extensions/codemode/worker.js"),
  );
  // pi-ai's two sign-in flows whose callback host is a module constant (see
  // `readCallbackHostPerLogin`). Keyed by realpath, like the coding-agent config above.
  const piAiPackageDir = path.dirname(
    realpathSync(path.join(root, "node_modules/@earendil-works/pi-ai/package.json")),
  );
  const perLoginCallbackHostModules = new Map(
    ["anthropic", "openai-chatgpt"].map((name) => [
      realpathSync(path.join(piAiPackageDir, `dist/auth/oauth/${name}.js`)),
      name,
    ]),
  );
  // coding-agent's image resize worker. resizeImage() starts it from
  // `new URL("./image-resize-worker.js", import.meta.url)`, which in the CJS bundle is dist/.
  const imageResizeWorkerEntryPath = realpathSync(
    path.join(codingAgentPackageDir, "dist/utils/image-resize-worker.js"),
  );

  return {
    codemodeWorkerEntryPath,
    imageResizeWorkerEntryPath,
    codingAgentVersionPlugin(): Plugin {
      let transformed = false;
      return {
        name: "bind-coding-agent-version",
        buildStart() {
          transformed = false;
        },
        transform(code, id) {
          const fileId = id.split("?", 1)[0] ?? id;
          let realId: string;
          try {
            realId = realpathSync(fileId);
          } catch {
            return null;
          }
          if (realId !== codingAgentConfigPath) return null;
          transformed = true;
          return { code: bindCodingAgentVersion(code, codingAgentVersion), map: null };
        },
        buildEnd(error) {
          if (!error && !transformed) {
            throw new Error(
              "[bind-coding-agent-version] coding-agent config module was not transformed",
            );
          }
        },
      };
    },
    pinPiAssetPathsPlugin(): Plugin {
      let transformed = false;
      return {
        name: "pin-pi-asset-paths",
        buildStart() {
          transformed = false;
        },
        transform(code, id) {
          const fileId = id.split("?", 1)[0] ?? id;
          let realId: string;
          try {
            realId = realpathSync(fileId);
          } catch {
            return null;
          }
          if (realId !== codingAgentConfigPath) return null;
          transformed = true;
          return { code: pinPiAssetPaths(code), map: null };
        },
        buildEnd(error) {
          if (!error && !transformed) {
            throw new Error("[pin-pi-asset-paths] coding-agent config module was not transformed");
          }
        },
      };
    },
    pinPiBuiltinDirsPlugin(): Plugin {
      let transformed = false;
      return {
        name: "pin-pi-builtin-dirs",
        buildStart() {
          transformed = false;
        },
        transform(code, id) {
          const fileId = id.split("?", 1)[0] ?? id;
          let realId: string;
          try {
            realId = realpathSync(fileId);
          } catch {
            return null;
          }
          if (realId !== codingAgentConfigPath) return null;
          transformed = true;
          return { code: pinPiBuiltinDirs(code), map: null };
        },
        buildEnd(error) {
          if (!error && !transformed) {
            throw new Error("[pin-pi-builtin-dirs] coding-agent config module was not transformed");
          }
        },
      };
    },
    perLoginCallbackHostPlugin(): Plugin {
      const transformed = new Set<string>();
      return {
        name: "per-login-callback-host",
        buildStart() {
          transformed.clear();
        },
        transform(code, id) {
          const fileId = id.split("?", 1)[0] ?? id;
          let realId: string;
          try {
            realId = realpathSync(fileId);
          } catch {
            return null;
          }
          const moduleName = perLoginCallbackHostModules.get(realId);
          if (moduleName === undefined) return null;
          transformed.add(moduleName);
          return { code: readCallbackHostPerLogin(code, moduleName), map: null };
        },
        buildEnd(error) {
          if (error) return;
          for (const moduleName of perLoginCallbackHostModules.values()) {
            if (!transformed.has(moduleName)) {
              throw new Error(`[per-login-callback-host] ${moduleName} was not transformed`);
            }
          }
        },
      };
    },
    llamaExtensionPlugin(): Plugin {
      let helper: LlamaExtensionPathHelper | undefined;
      let entryPath: string | undefined;
      let inspected = false;
      // Read from `root`, as the packages above are, and only when the import is met, so a root
      // whose build never imports the extension needs no helper.
      const loadHelper = (): LlamaExtensionPathHelper =>
        (helper ??= createRequire(path.join(root, "package.json"))(
          "./scripts/llama-extension-path.cjs",
        ) as LlamaExtensionPathHelper);
      return {
        name: "pi-llama-extension",
        buildStart() {
          entryPath = undefined;
          inspected = false;
        },
        resolveId(id) {
          if (id !== LLAMA_EXTENSION_SPECIFIER) return null;
          entryPath = loadHelper().llamaExtensionPath(root);
          return entryPath;
        },
        transform(code, id) {
          if (entryPath === undefined) return null;
          const fileId = id.split("?", 1)[0] ?? id;
          let realId: string;
          try {
            realId = realpathSync(fileId);
          } catch {
            return null;
          }
          if (realId !== entryPath) return null;
          const defaults = code.match(/^export default\b/gm)?.length ?? 0;
          if (defaults !== 1) {
            throw new Error(
              `[pi-llama-extension] ${entryPath} has no default export (${loadHelper().LLAMA_EXTENSION_HINT})`,
            );
          }
          inspected = true;
          return null;
        },
        buildEnd(error) {
          if (!error && !(entryPath !== undefined && inspected)) {
            throw new Error(
              "[pi-llama-extension] the llama.cpp extension import was not resolved and inspected",
            );
          }
        },
      };
    },
  };
}

/** The collector a build reports each bundle's modules to (scripts/third-party-notices.cjs). */
export type ThirdPartyNotices = {
  report(bundle: string, moduleIds: string[]): unknown;
};

export function thirdPartyNoticesPlugin(bundle: string, notices: ThirdPartyNotices): Plugin {
  return {
    name: "third-party-notices",
    generateBundle(_options, output) {
      const moduleIds = Object.values(output).flatMap((item) =>
        item.type === "chunk" ? item.moduleIds : [],
      );
      notices.report(bundle, moduleIds);
    },
  };
}

/**
 * renderChunk patches for pi-mono ⇄ rolldown CJS bundle mismatches (罠 1/3/4/7). Every Node bundle
 * that inlines coding-agent needs them: the extension host and the web host.
 */
export const shimImportMetaResolvePlugin: Plugin = {
  name: "shim-import-meta-resolve",
  renderChunk(code) {
    let result = code;
    const patch = (label: string, find: string | RegExp, replacement: string, all = false) => {
      const before = result;
      result =
        all && typeof find === "string"
          ? result.replaceAll(find, replacement)
          : result.replace(find, replacement);
      if (result === before) {
        throw new Error(`[shim-import-meta-resolve] patch site not found: ${label}`);
      }
    };

    // 罠 1: import.meta.resolve → {}.resolve (rolldown replaces import.meta
    // with {} in CJS). Route every occurrence through the fail-safe banner
    // shim; this also covers getAliases()'s fallback, so the old ALIAS_RE
    // try/catch is unnecessary.
    patch("罠1 {}.resolve shim", "{}.resolve", "__import_meta_resolve", true);

    // 罠 3: force jiti's embedded-module path even outside Bun/SEA/bundled-node —
    // dependencies are bundled inline, so the filesystem-alias branch
    // (broken inside an installed VSIX) must never run.
    // pi v1.0.2 drives both choices in loader.ts from one flag,
    // `usesEmbeddedModules`: the jiti entry (jiti/static vs lazy jiti) and the
    // resolution options ({ virtualModules, tryNative: false } vs
    // { alias: getAliases() }). In this CJS bundle the flag is false, so pin it
    // to true; that restores the pre-1.0 behaviour (static jiti + virtual
    // modules). Fails closed unless there is exactly one initializer and the
    // two expected branches.
    result = forceEmbeddedExtensionModules(result);

    // 罠 7: pi-codemode spawns its sandbox worker from
    // `new URL("./worker.js", import.meta.url)` unless the host passes a
    // worker. coding-agent passes one only in its own bundled builds, so in
    // this bundle the URL falls back to the default, next to extension.cjs.
    // The worker is built as its own entry (dist/worker.js, below). Pin the
    // URL to that file, dropping the `.ts` branch meant for source runs.
    // Fails closed unless there is exactly one defaultWorkerUrl of the
    // known shape.
    result = pinCodemodeWorkerUrl(result);

    // 罠 4: rolldown's __exportAll sets Symbol.toStringTag="Module" but not
    // __esModule, which jiti's interop branches on. Tag every namespace it
    // produces so named imports from user extensions resolve.
    result = tagExportAllNamespaces(result);

    // 罠 5 (VIRTUAL_MODULES var-hoisting lazy-populate) REMOVED 2026-06-25.
    // Headless installed-VSIX verification (pi-mono absent on disk, real
    // bundle structure) showed the external extension loads even without
    // this patch — the current rolldown rc.15 emission order does not
    // exhibit the hoisting hazard. `scripts/check-bundle-order.cjs`, which
    // `build` runs after rolldown, fails the build when the emitted order can
    // no longer be proved safe. If a future rolldown/pi-mono upgrade
    // reintroduces it (symptom: "Cannot read properties of undefined
    // (reading 'truncateTail')" when loading a packages: extension),
    // restore the lazy-populate patch (see git history / docs/architecture.md).

    return result;
  },
};
