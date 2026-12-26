import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown, type Plugin, type RolldownLog } from "rolldown";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import config, {
  bindCodingAgentVersion,
  forceEmbeddedExtensionModules,
  IMAGE_RESIZE_WORKER_BANNER,
  isWebTreeSitterEvalLog,
  PI_ASSET_PATH_PREFIX,
  perLoginCallbackHostPlugin,
  PI_BUILTIN_DIR_CHOICE,
  PINNED_CODEMODE_WORKER_URL,
  pinCodemodeWorkerUrl,
  pinPiAssetPaths,
  pinPiAssetPathsPlugin,
  pinPiBuiltinDirs,
  pinPiBuiltinDirsPlugin,
  readCallbackHostPerLogin,
  tagExportAllNamespaces,
} from "../rolldown.config.ts";

describe("bindCodingAgentVersion", () => {
  it("replaces the runtime package lookup with the dependency version", () => {
    expect(bindCodingAgentVersion('export const VERSION = pkg.version || "0.0.0";', "0.84.4")).toBe(
      'export const VERSION = "0.84.4";',
    );
  });

  it("fails closed when the upstream initialization marker drifts", () => {
    expect(() => bindCodingAgentVersion("export const VERSION = pkg.version;", "0.84.4")).toThrow(
      "expected exactly one VERSION initializer, found 0",
    );
  });
});

describe("forceEmbeddedExtensionModules", () => {
  const jitiChoice =
    "createJitiPromise ??= (usesEmbeddedModules ? Promise.resolve().then(() => (init_jiti_static_loader(), jiti_static_loader_exports)) : Promise.resolve().then(() => (init_jiti_loader(), jiti_loader_exports))).then((module) => module.createJiti);";
  const resolutionChoice =
    "const resolutionOptions = usesEmbeddedModules ? { virtualModules: await getVirtualModules(), tryNative: false } : isTypeScriptSourceRuntime ? { virtualModules: await getVirtualModules(), tsconfigPaths: true } : { alias: getAliases() };";
  const initializer = "usesEmbeddedModules = isBunBinary || isNodeSeaBinary || isBundledNode;";
  const chunk = [jitiChoice, resolutionChoice, initializer].join("\n");

  it("pins the embedded-module flag so the alias branch never runs", () => {
    const patched = forceEmbeddedExtensionModules(chunk);
    expect(
      patched,
      "the bundled host must take static jiti and virtual modules: the filesystem alias branch breaks inside an installed VSIX",
    ).toContain("usesEmbeddedModules = true;");
    expect(patched).not.toContain(initializer);
    expect(patched).toContain(jitiChoice);
    expect(patched).toContain(resolutionChoice);
  });

  it("fails closed when the initializer drifts", () => {
    expect(() => forceEmbeddedExtensionModules([jitiChoice, resolutionChoice].join("\n"))).toThrow(
      "expected exactly one usesEmbeddedModules initializer, found 0",
    );
  });

  it("fails closed when the flag no longer drives both choices", () => {
    expect(() => forceEmbeddedExtensionModules([resolutionChoice, initializer].join("\n"))).toThrow(
      "expected exactly two usesEmbeddedModules branches, found 1",
    );
  });
});

describe("pinCodemodeWorkerUrl", () => {
  const defaultWorkerUrl = [
    "function defaultWorkerUrl() {",
    '\treturn new URL(require("url").pathToFileURL(__filename).href.endsWith(".ts") ? "./worker.ts" : "./worker.js", require("url").pathToFileURL(__filename).href);',
    "}",
  ].join("\n");
  const neighbour =
    "var DEFAULT_TIMEOUT_MS$1, IDENTIFIER, RESERVED_GLOBALS, BridgeError, Execution, CodemodeSandbox;";
  const chunk = [defaultWorkerUrl, neighbour].join("\n");

  it("points the codemode worker at dist/worker.js next to the bundle", () => {
    const patched = pinCodemodeWorkerUrl(chunk);
    expect(
      patched,
      "the bundle has no worker.ts, and the worker is built as its own entry beside extension.cjs",
    ).toBe(
      [
        "function defaultWorkerUrl() {",
        `\treturn ${PINNED_CODEMODE_WORKER_URL};`,
        "}",
        neighbour,
      ].join("\n"),
    );
  });

  it("keeps the name the bundler gave the function", () => {
    const renamed = chunk.replace("function defaultWorkerUrl()", "function defaultWorkerUrl$2()");
    expect(pinCodemodeWorkerUrl(renamed)).toContain(
      `function defaultWorkerUrl$2() {\n\treturn ${PINNED_CODEMODE_WORKER_URL};\n}`,
    );
  });

  it("fails closed when the function body drifts", () => {
    const drifted = chunk.replace('"./worker.js"', '"./worker.mjs"');
    expect(() => pinCodemodeWorkerUrl(drifted)).toThrow(
      "expected exactly one defaultWorkerUrl body of the known shape, found 0",
    );
  });

  it("fails closed when the function is gone", () => {
    expect(() => pinCodemodeWorkerUrl(neighbour)).toThrow(
      "expected exactly one defaultWorkerUrl declaration, found 0",
    );
  });

  it("fails closed when the bundle carries two copies of the function", () => {
    const twoCopies = [
      defaultWorkerUrl,
      defaultWorkerUrl.replace("defaultWorkerUrl", "defaultWorkerUrl$1"),
    ].join("\n");
    expect(
      () => pinCodemodeWorkerUrl(twoCopies),
      "two copies mean two pi-codemode instances in the bundle, and only one would be pinned",
    ).toThrow("expected exactly one defaultWorkerUrl declaration, found 2");
  });
});

describe("pinPiAssetPaths", () => {
  const configPath = fileURLToPath(
    new URL("../node_modules/@earendil-works/pi-coding-agent/dist/config.js", import.meta.url),
  );
  const accessor = (name: string, directory: string) =>
    [
      `export function ${name}() {`,
      `    return resolve(join(getPackageDir(), "${directory}"));`,
      "}",
    ].join("\n");
  const pinned = (name: string, directory: string) =>
    accessor(name, directory).replace(`"${directory}"`, `${PI_ASSET_PATH_PREFIX}"${directory}"`);
  const chunk = [
    accessor("getReadmePath", "README.md"),
    accessor("getDocsPath", "docs"),
    accessor("getExamplesPath", "examples"),
    "export function getChangelogPath() {",
  ].join("\n");

  it("points the README, docs and examples accessors at dist/pi under the package dir", () => {
    expect(
      pinPiAssetPaths(chunk),
      "the extension root has no docs/ or examples/, and its README is pi-studio's own, so the prompt would name files that do not exist or are not pi's",
    ).toBe(
      [
        pinned("getReadmePath", "README.md"),
        pinned("getDocsPath", "docs"),
        pinned("getExamplesPath", "examples"),
        "export function getChangelogPath() {",
      ].join("\n"),
    );
  });

  it("fails closed when an accessor body drifts", () => {
    const drifted = chunk.replace('getPackageDir(), "docs"', 'getPackageDir(), "doc"');
    expect(() => pinPiAssetPaths(drifted)).toThrow(
      "expected exactly one getDocsPath body of the known shape, found 0",
    );
  });

  it("matches the README file name literally", () => {
    const drifted = chunk.replace('getPackageDir(), "README.md"', 'getPackageDir(), "READMEXmd"');
    expect(() => pinPiAssetPaths(drifted)).toThrow(
      "expected exactly one getReadmePath body of the known shape, found 0",
    );
  });

  it("fails closed when an accessor is gone", () => {
    const gone = chunk.replace(accessor("getExamplesPath", "examples"), "");
    expect(() => pinPiAssetPaths(gone)).toThrow(
      "expected exactly one getExamplesPath declaration, found 0",
    );
  });

  it("fails closed when the module is patched twice", () => {
    expect(
      () => pinPiAssetPaths(pinPiAssetPaths(chunk)),
      "a second pass means the patch ran on a module it already changed, or pi now points there itself",
    ).toThrow("expected exactly one getReadmePath body of the known shape, found 0");
  });

  it("fails closed when the module declares an accessor twice", () => {
    expect(() => pinPiAssetPaths([chunk, accessor("getDocsPath", "docs")].join("\n"))).toThrow(
      "expected exactly one getDocsPath declaration, found 2",
    );
  });

  it("names the removal route in every failure", () => {
    expect(() => pinPiAssetPaths("var other = 1;")).toThrow("remove this patch if so");
  });

  it("applies to the installed coding-agent config module", () => {
    const patched = pinPiAssetPaths(readFileSync(configPath, "utf8"));
    expect(
      {
        docs: patched.includes(`getPackageDir(), ${PI_ASSET_PATH_PREFIX}"docs"`),
        examples: patched.includes(`getPackageDir(), ${PI_ASSET_PATH_PREFIX}"examples"`),
        readme: patched.includes(`getPackageDir(), ${PI_ASSET_PATH_PREFIX}"README.md"`),
      },
      "a pi upgrade that reshapes the accessors must fail here, not only in the build",
    ).toEqual({ docs: true, examples: true, readme: true });
  });
});

describe("pinPiAssetPathsPlugin", () => {
  const configPath = fileURLToPath(
    new URL("../node_modules/@earendil-works/pi-coding-agent/dist/config.js", import.meta.url),
  );
  const entryId = "virtual:pi-asset-paths";
  const entryPlugin: Plugin = {
    name: "pi-asset-paths-entry",
    resolveId(id) {
      return id === entryId ? { id } : null;
    },
    load(id) {
      if (id !== entryId) return null;
      return `export { getDocsPath, getExamplesPath, getReadmePath } from ${JSON.stringify(configPath)};`;
    },
  };

  type Paths = { getDocsPath(): string; getExamplesPath(): string; getReadmePath(): string };

  let extensionRoot: string;
  let savedPackageDir: string | undefined;
  let bundleCount = 0;

  beforeEach(() => {
    extensionRoot = realpathSync(mkdtempSync(join(tmpdir(), "pi-asset-paths-")));
    mkdirSync(join(extensionRoot, "dist"));
    writeFileSync(join(extensionRoot, "package.json"), '{"name":"fixture","version":"0.0.0"}');
    savedPackageDir = process.env.PI_PACKAGE_DIR;
    delete process.env.PI_PACKAGE_DIR;
  });

  afterEach(() => {
    if (savedPackageDir === undefined) delete process.env.PI_PACKAGE_DIR;
    else process.env.PI_PACKAGE_DIR = savedPackageDir;
    rmSync(extensionRoot, { recursive: true, force: true });
  });

  async function loadPathsFromBundleInDist(plugins: Plugin[]): Promise<Paths> {
    const build = await rolldown({
      input: entryId,
      platform: "node",
      plugins: [entryPlugin, ...plugins],
      onLog(level, log, handler) {
        if (log.code === "EMPTY_IMPORT_META") return;
        handler(level, log);
      },
    });
    const { output } = await build.generate({ format: "cjs" });
    await build.close();
    const file = join(extensionRoot, "dist", `paths-${bundleCount++}.cjs`);
    writeFileSync(file, output[0].code);
    return createRequire(import.meta.url)(file) as Paths;
  }

  it("resolves the README, docs and examples under dist/pi of the extension root", async () => {
    const paths = await loadPathsFromBundleInDist([pinPiAssetPathsPlugin()]);
    expect({
      docs: paths.getDocsPath(),
      examples: paths.getExamplesPath(),
      readme: paths.getReadmePath(),
    }).toEqual({
      docs: resolve(extensionRoot, "dist", "pi", "docs"),
      examples: resolve(extensionRoot, "dist", "pi", "examples"),
      readme: resolve(extensionRoot, "dist", "pi", "README.md"),
    });
  });

  it("resolves the README, docs and examples at the extension root without the plugin", async () => {
    const paths = await loadPathsFromBundleInDist([]);
    expect(
      {
        docs: paths.getDocsPath(),
        examples: paths.getExamplesPath(),
        readme: paths.getReadmePath(),
      },
      "this is the defect the plugin removes: the VSIX has no docs/ or examples/ at the extension root and the README there is pi-studio's; when it stops holding, pi resolves them itself and the plugin can go",
    ).toEqual({
      docs: resolve(extensionRoot, "docs"),
      examples: resolve(extensionRoot, "examples"),
      readme: resolve(extensionRoot, "README.md"),
    });
  });
});

describe("pinPiBuiltinDirs", () => {
  const configPath = fileURLToPath(
    new URL("../node_modules/@earendil-works/pi-coding-agent/dist/config.js", import.meta.url),
  );
  const lookup = (name: string, tail: string, choice: string) =>
    [
      `export function ${name}() {`,
      "    if (isBunBinary) {",
      '        return join(getPackageDir(), "bun");',
      "    }",
      "    const packageDir = getPackageDir();",
      `    const srcOrDist = ${choice};`,
      `    return join(packageDir, srcOrDist, ${tail});`,
      "}",
    ].join("\n");
  const searching = 'existsSync(join(packageDir, "src")) ? "src" : "dist"';
  const themesTail = '"modes", "interactive", "theme"';
  const templateTail = '"core", "export-html"';
  const assetsTail = '"modes", "interactive", "assets"';
  const themes = lookup("getThemesDir", themesTail, searching);
  const template = lookup("getExportTemplateDir", templateTail, searching);
  const assets = lookup("getInteractiveAssetsDir", assetsTail, searching);
  const chunk = [themes, template, assets].join("\n");

  it("makes the theme and export template lookups use dist and leaves the assets lookup alone", () => {
    expect(
      pinPiBuiltinDirs(chunk),
      "from a checkout that has a src/ the lookups would name src/modes and src/core, where no theme or template is placed",
    ).toBe(
      [
        lookup("getThemesDir", themesTail, '"dist"'),
        lookup("getExportTemplateDir", templateTail, '"dist"'),
        assets,
      ].join("\n"),
    );
    expect(PI_BUILTIN_DIR_CHOICE).toBe('const srcOrDist = "dist";');
  });

  it("fails closed when a lookup body drifts", () => {
    const drifted = chunk.replace(themesTail, '"modes", "interactive", "themes"');
    expect(() => pinPiBuiltinDirs(drifted)).toThrow(
      "expected exactly one getThemesDir body of the known shape, found 0",
    );
  });

  it("fails closed when the choice is not the one of the known shape", () => {
    const drifted = chunk.replace(
      searching,
      'existsSync(join(packageDir, "lib")) ? "lib" : "dist"',
    );
    expect(() => pinPiBuiltinDirs(drifted)).toThrow(
      "expected exactly one getThemesDir body of the known shape, found 0",
    );
  });

  it("does not take the choice of the next function for a lookup that has none", () => {
    const drifted = chunk.replace(themes, themes.replace("const srcOrDist = ", "const other = "));
    expect(() => pinPiBuiltinDirs(drifted)).toThrow(
      "expected exactly one getThemesDir body of the known shape, found 0",
    );
  });

  it("fails closed when a lookup is gone", () => {
    expect(() => pinPiBuiltinDirs(chunk.replace(template, ""))).toThrow(
      "expected exactly one getExportTemplateDir declaration, found 0",
    );
  });

  it("fails closed when the module declares a lookup twice", () => {
    expect(() => pinPiBuiltinDirs([chunk, themes].join("\n"))).toThrow(
      "expected exactly one getThemesDir declaration, found 2",
    );
  });

  it("fails closed when the module is patched twice", () => {
    expect(
      () => pinPiBuiltinDirs(pinPiBuiltinDirs(chunk)),
      "a second pass means the patch ran on a module it already changed, or pi now chooses dist/ itself",
    ).toThrow("expected exactly one getThemesDir body of the known shape, found 0");
  });

  it("names the removal route in every failure", () => {
    expect(() => pinPiBuiltinDirs("var other = 1;")).toThrow("remove this patch if so");
  });

  it("applies to the installed coding-agent config module", () => {
    const source = readFileSync(configPath, "utf8");
    const patched = pinPiBuiltinDirs(source);
    const count = (text: string, part: string) => text.split(part).length - 1;
    expect(
      {
        pinned: count(patched, PI_BUILTIN_DIR_CHOICE),
        searching: count(patched, searching),
        wasSearching: count(source, searching),
      },
      "a pi upgrade that reshapes the lookups must fail here, not only in the build; the interactive assets lookup keeps its search",
    ).toEqual({ pinned: 2, searching: 1, wasSearching: 3 });
  });
});

describe("pinPiBuiltinDirsPlugin", () => {
  const configPath = fileURLToPath(
    new URL("../node_modules/@earendil-works/pi-coding-agent/dist/config.js", import.meta.url),
  );
  const entryId = "virtual:pi-builtin-dirs";
  const entryPlugin: Plugin = {
    name: "pi-builtin-dirs-entry",
    resolveId(id) {
      return id === entryId ? { id } : null;
    },
    load(id) {
      if (id !== entryId) return null;
      return `export { getExportTemplateDir, getThemesDir } from ${JSON.stringify(configPath)};`;
    },
  };

  type Dirs = { getExportTemplateDir(): string; getThemesDir(): string };

  let root: string;
  let savedPackageDir: string | undefined;
  let bundleCount = 0;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "pi-builtin-dirs-")));
    mkdirSync(join(root, "dist"));
    writeFileSync(join(root, "package.json"), '{"name":"fixture","version":"0.0.0"}');
    savedPackageDir = process.env.PI_PACKAGE_DIR;
    delete process.env.PI_PACKAGE_DIR;
  });

  afterEach(() => {
    if (savedPackageDir === undefined) delete process.env.PI_PACKAGE_DIR;
    else process.env.PI_PACKAGE_DIR = savedPackageDir;
    rmSync(root, { recursive: true, force: true });
  });

  async function loadDirsFromBundleInDist(plugins: Plugin[]): Promise<Dirs> {
    const build = await rolldown({
      input: entryId,
      platform: "node",
      plugins: [entryPlugin, ...plugins],
      onLog(level, log, handler) {
        if (log.code === "EMPTY_IMPORT_META") return;
        handler(level, log);
      },
    });
    const { output } = await build.generate({ format: "cjs" });
    await build.close();
    const file = join(root, "dist", `dirs-${bundleCount++}.cjs`);
    writeFileSync(file, output[0].code);
    return createRequire(import.meta.url)(file) as Dirs;
  }

  const underDist = () => ({
    export: join(root, "dist", "core", "export-html"),
    themes: join(root, "dist", "modes", "interactive", "theme"),
  });

  it("looks in dist for the themes and the export template when the root has a src", async () => {
    mkdirSync(join(root, "src"));

    const dirs = await loadDirsFromBundleInDist([pinPiBuiltinDirsPlugin()]);

    expect({ export: dirs.getExportTemplateDir(), themes: dirs.getThemesDir() }).toEqual(
      underDist(),
    );
  });

  it("looks in src for them without the plugin when the root has a src", async () => {
    mkdirSync(join(root, "src"));

    const dirs = await loadDirsFromBundleInDist([]);

    expect(
      { export: dirs.getExportTemplateDir(), themes: dirs.getThemesDir() },
      "this is the defect the plugin removes: a bundle run from a checkout looks where nothing is placed; when it stops holding, pi chooses dist/ itself and the plugin can go",
    ).toEqual({
      export: join(root, "src", "core", "export-html"),
      themes: join(root, "src", "modes", "interactive", "theme"),
    });
  });

  it("looks in dist when the root has no src, as without the plugin", async () => {
    const dirs = await loadDirsFromBundleInDist([pinPiBuiltinDirsPlugin()]);

    expect({ export: dirs.getExportTemplateDir(), themes: dirs.getThemesDir() }).toEqual(
      underDist(),
    );
  });
});

describe("tagExportAllNamespaces", () => {
  const moduleTag =
    'if (!no_symbols) { __defProp(target, Symbol.toStringTag, { value: "Module" }); }';
  const esModuleTag = '__defProp(target, "__esModule", { value: true });';
  const exportAll = (name: string, tag = moduleTag) =>
    [
      `var ${name} = (all, no_symbols) => {`,
      "\tlet target = {};",
      `\t${tag}`,
      "\treturn target;",
      "};",
    ].join("\n");
  const occurrences = (text: string, part: string) => text.split(part).length - 1;

  it("adds __esModule right after the Module tag of the namespace helper", () => {
    const patched = tagExportAllNamespaces(exportAll("__exportAll"));
    expect(occurrences(patched, esModuleTag)).toBe(1);
    expect(patched.indexOf(esModuleTag)).toBeGreaterThan(patched.indexOf("Symbol.toStringTag"));
  });

  it("tolerates the single-quoted form of the tag", () => {
    const single = moduleTag.replace('"Module"', "'Module'");
    expect(occurrences(tagExportAllNamespaces(exportAll("__exportAll", single)), esModuleTag)).toBe(
      1,
    );
  });

  it("tags every copy of the helper when the bundle carries more than one", () => {
    const twoCopies = [exportAll("__exportAll"), exportAll("__exportAll$1")].join("\n");
    expect(
      occurrences(tagExportAllNamespaces(twoCopies), esModuleTag),
      "a copy left untagged would hand jiti namespaces without __esModule",
    ).toBe(2);
  });

  it("fails closed when the helper is gone", () => {
    expect(() => tagExportAllNamespaces("var other = 1;")).toThrow("patch site not found");
  });
});

describe("readCallbackHostPerLogin", () => {
  const initializer =
    'const CALLBACK_HOST = getProviderEnvValue("PI_OAUTH_CALLBACK_HOST") || "127.0.0.1";';
  const getter =
    'function getCallbackHost() { return getProviderEnvValue("PI_OAUTH_CALLBACK_HOST") || "127.0.0.1"; }';
  const anthropicUse = "        host: CALLBACK_HOST,";
  const chatgptUse = "        server.listen(CALLBACK_PORT, CALLBACK_HOST, () => {";
  const flow = (use: string) => [initializer, "const CALLBACK_PORT = 53692;", use].join("\n");

  it("reads the host where the Anthropic flow starts its callback server", () => {
    expect(readCallbackHostPerLogin(flow(anthropicUse), "anthropic")).toBe(
      [getter, "const CALLBACK_PORT = 53692;", "        host: getCallbackHost(),"].join("\n"),
    );
  });

  it("reads the host where the ChatGPT flow calls listen", () => {
    expect(readCallbackHostPerLogin(flow(chatgptUse), "openai-chatgpt")).toBe(
      [
        getter,
        "const CALLBACK_PORT = 53692;",
        "        server.listen(CALLBACK_PORT, getCallbackHost(), () => {",
      ].join("\n"),
    );
  });

  it("keeps the line count so the module's sourcemap stays valid", () => {
    const source = flow(anthropicUse);
    const patched = readCallbackHostPerLogin(source, "anthropic");
    expect(patched.split("\n")).toHaveLength(source.split("\n").length);
  });

  it("fails closed when pi-ai already reads the host lazily", () => {
    const lazy = [
      'function getCallbackHost() { return getProviderEnvValue("PI_OAUTH_CALLBACK_HOST") || "127.0.0.1"; }',
      "        host: getCallbackHost(),",
    ].join("\n");
    expect(() => readCallbackHostPerLogin(lazy, "anthropic")).toThrow(
      "expected exactly one CALLBACK_HOST initializer of the known shape, found 0",
    );
  });

  it("fails closed on a host that is hard-coded", () => {
    const hardCoded = ['const CALLBACK_HOST = "127.0.0.1";', anthropicUse].join("\n");
    expect(() => readCallbackHostPerLogin(hardCoded, "radius")).toThrow(
      "[per-login-callback-host] radius: expected exactly one CALLBACK_HOST initializer",
    );
  });

  it("fails closed when the module gains a second use of the host", () => {
    const twoUses = [flow(anthropicUse), chatgptUse].join("\n");
    expect(() => readCallbackHostPerLogin(twoUses, "anthropic")).toThrow(
      "expected exactly one CALLBACK_HOST use, found 2",
    );
  });

  it("fails closed when the module has no use of the host", () => {
    expect(() => readCallbackHostPerLogin(initializer, "anthropic")).toThrow(
      "expected exactly one CALLBACK_HOST use, found 0",
    );
  });

  it("fails closed when the getter name is already taken", () => {
    const taken = [flow(anthropicUse), "function getCallbackHost() {}"].join("\n");
    expect(() => readCallbackHostPerLogin(taken, "anthropic")).toThrow(
      "getCallbackHost is already defined",
    );
  });

  it("names the removal route in every failure", () => {
    expect(() => readCallbackHostPerLogin("var other = 1;", "anthropic")).toThrow(
      "remove this patch if so",
    );
  });
});

describe("perLoginCallbackHostPlugin", () => {
  type Flow = { login(interaction: unknown, options?: unknown): Promise<unknown> };
  type Flows = { anthropicOAuth: Flow; openaiChatGPTOAuth: Flow };

  const oauthDir = fileURLToPath(
    new URL("../node_modules/@earendil-works/pi-ai/dist/auth/oauth/", import.meta.url),
  );
  const entryId = "virtual:callback-host-flows";
  const entryPlugin: Plugin = {
    name: "callback-host-flows-entry",
    resolveId(id) {
      return id === entryId ? { id } : null;
    },
    load(id) {
      if (id !== entryId) return null;
      return [
        `export { anthropicOAuth } from ${JSON.stringify(`${oauthDir}anthropic.js`)};`,
        `export { openaiChatGPTOAuth } from ${JSON.stringify(`${oauthDir}openai-chatgpt.js`)};`,
      ].join("\n");
    },
  };

  let workDir: string;
  let savedHost: string | undefined;
  let bundleCount = 0;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), "pi-callback-host-"));
    savedHost = process.env.PI_OAUTH_CALLBACK_HOST;
    delete process.env.PI_OAUTH_CALLBACK_HOST;
    vi.stubGlobal("fetch", async () => {
      throw new Error("no network in this test");
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (savedHost === undefined) delete process.env.PI_OAUTH_CALLBACK_HOST;
    else process.env.PI_OAUTH_CALLBACK_HOST = savedHost;
    rmSync(workDir, { recursive: true, force: true });
  });

  async function loadFlows(plugins: Plugin[]): Promise<Flows> {
    const build = await rolldown({
      input: entryId,
      platform: "node",
      plugins: [entryPlugin, ...plugins],
    });
    const { output } = await build.generate({ format: "cjs" });
    await build.close();
    const file = join(workDir, `flows-${bundleCount++}.cjs`);
    writeFileSync(file, output[0].code);
    return createRequire(import.meta.url)(file) as Flows;
  }

  async function hostsListenedOn(flow: Flow): Promise<unknown[]> {
    const hosts: unknown[] = [];
    const listen = vi
      .spyOn(net.Server.prototype, "listen")
      .mockImplementation((...args: unknown[]) => {
        hosts.push(args.find((arg) => typeof arg === "string"));
        throw new Error("not binding in this test");
      });
    const abort = new AbortController();
    const interaction = {
      signal: abort.signal,
      prompt: async (prompt: { type: string; options?: { id: string }[] }) =>
        prompt.type === "select"
          ? (prompt.options?.find((option) => /browser/i.test(option.id)) ?? prompt.options?.[0])
              ?.id
          : new Promise<string>((_resolve, reject) => {
              if (abort.signal.aborted) reject(new Error("aborted"));
              abort.signal.addEventListener("abort", () => reject(new Error("aborted")), {
                once: true,
              });
            }),
      notify: (event: { type: string }) => {
        if (event.type === "auth_url") abort.abort();
      },
    };
    try {
      await flow
        .login(interaction, { getDeviceId: () => "00000000-0000-4000-8000-000000000001" })
        .catch(() => undefined);
    } finally {
      listen.mockRestore();
    }
    return [...new Set(hosts)];
  }

  it.each([
    ["Anthropic", "anthropicOAuth"],
    ["ChatGPT", "openaiChatGPTOAuth"],
  ] as const)(
    "%s sign-in listens on the host set when it starts, not the one set when the bundle loaded",
    async (_label, exportName) => {
      const flows = await loadFlows([perLoginCallbackHostPlugin()]);

      process.env.PI_OAUTH_CALLBACK_HOST = "::";
      expect(await hostsListenedOn(flows[exportName])).toEqual(["::"]);

      delete process.env.PI_OAUTH_CALLBACK_HOST;
      expect(
        await hostsListenedOn(flows[exportName]),
        "clearing the setting must close the interface again without a reload",
      ).toEqual(["127.0.0.1"]);

      process.env.PI_OAUTH_CALLBACK_HOST = "::";
      expect(await hostsListenedOn(flows[exportName])).toEqual(["::"]);
    },
  );

  it.each([
    ["Anthropic", "anthropicOAuth"],
    ["ChatGPT", "openaiChatGPTOAuth"],
  ] as const)(
    "%s sign-in ignores a host set after the bundle loaded without the plugin",
    async (_label, exportName) => {
      const flows = await loadFlows([]);

      process.env.PI_OAUTH_CALLBACK_HOST = "::";
      expect(
        await hostsListenedOn(flows[exportName]),
        "the module constant is the defect the plugin removes; when this stops holding pi-ai reads the host lazily and the plugin can go",
      ).toEqual(["127.0.0.1"]);
    },
  );
});

describe("image resize worker entry", () => {
  const entries = [config].flat();
  const worker = entries.find((entry) => {
    const output = entry.output;
    return !Array.isArray(output) && output?.file === "dist/image-resize-worker.js";
  });
  const output = worker && !Array.isArray(worker.output) ? worker.output : undefined;

  it("builds coding-agent's image resize worker as ESM next to the extension bundle", () => {
    expect({
      input: typeof worker?.input === "string" ? worker.input.replaceAll("\\", "/") : worker?.input,
      format: output?.format,
      platform: worker?.platform,
    }).toEqual({
      input: expect.stringMatching(/\/dist\/utils\/image-resize-worker\.js$/),
      format: "esm",
      platform: "node",
    });
  });

  it("defines __dirname for the CommonJS Photon glue that rolldown inlines into the ESM worker", () => {
    expect(
      output?.banner,
      "Photon reads photon_rs_bg.wasm from __dirname; without it the worker loads no Photon and answers every image with null",
    ).toBe(IMAGE_RESIZE_WORKER_BANNER);
    expect(IMAGE_RESIZE_WORKER_BANNER).toContain("const __dirname =");
  });
});

describe("Bedrock entry", () => {
  const entries = [config].flat();
  const bedrock = entries.find((entry) => {
    const output = entry.output;
    return !Array.isArray(output) && output?.file === "dist/bedrock.cjs";
  });
  const output = bedrock && !Array.isArray(bedrock.output) ? bedrock.output : undefined;

  it("builds pi-ai's Bedrock implementation as one CJS file next to the extension bundle", () => {
    expect({
      input: bedrock?.input,
      format: output?.format,
      platform: bedrock?.platform,
      codeSplitting: output?.codeSplitting,
    }).toEqual({
      input: "src/bedrock/entry.ts",
      format: "cjs",
      platform: "node",
      codeSplitting: false,
    });
  });

  it("applies none of the extension bundle's coding-agent patches, which fail closed without their sites", () => {
    const names = ([bedrock?.plugins] as unknown[])
      .flat(Infinity)
      .map((plugin) =>
        plugin && typeof plugin === "object" && "name" in plugin ? plugin.name : plugin,
      );
    expect(names).toEqual(["build-guard", "third-party-notices"]);
  });
});

describe("isWebTreeSitterEvalLog", () => {
  const piStudioRoot = dirname(fileURLToPath(import.meta.url));
  const wasmGlue = join(
    piStudioRoot,
    "..",
    "node_modules",
    "web-tree-sitter",
    "web-tree-sitter.js",
  );

  it("matches an EVAL log of a web-tree-sitter module, with either path separator", () => {
    const ids = [
      "/repo/node_modules/web-tree-sitter/web-tree-sitter.js",
      "C:\\repo\\node_modules\\web-tree-sitter\\web-tree-sitter.js",
      "/repo/node_modules/.pnpm/web-tree-sitter@0.27.2/node_modules/web-tree-sitter/web-tree-sitter.js",
    ];
    expect(ids.map((id) => isWebTreeSitterEvalLog({ code: "EVAL", id }))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("does not match another code, another module or a log without an id", () => {
    const logs: Pick<RolldownLog, "code" | "id">[] = [
      { code: "SOURCEMAP_BROKEN", id: "/repo/node_modules/web-tree-sitter/web-tree-sitter.js" },
      { code: "EVAL", id: "/repo/node_modules/other-package/index.js" },
      { code: "EVAL", id: "/repo/node_modules/web-tree-sitter-extra/index.js" },
      { code: "EVAL", id: "/repo/src/web-tree-sitter/index.ts" },
      { code: "EVAL" },
    ];
    expect(logs.map(isWebTreeSitterEvalLog)).toEqual([false, false, false, false, false]);
  });

  async function buildEntry(source: string, id: string) {
    const entry = [config]
      .flat()
      .find(
        (candidate) =>
          !Array.isArray(candidate.output) && candidate.output?.file === "dist/extension.cjs",
      );
    const configOnLog = entry?.onLog;
    if (typeof configOnLog !== "function") throw new Error("extension bundle has no onLog");
    const raw: RolldownLog[] = [];
    const forwarded: RolldownLog[] = [];
    const virtualEntry: Plugin = {
      name: "virtual-entry",
      resolveId: (importee) => (importee === id ? importee : null),
      load: (importee) => (importee === id ? source : null),
    };
    const build = await rolldown({
      input: id,
      platform: "node",
      plugins: [virtualEntry],
      onLog(level, log) {
        raw.push(log);
        configOnLog(level, log, (_level, kept) => forwarded.push(kept as RolldownLog));
      },
    });
    await build.generate({ format: "cjs" });
    await build.close();
    return { raw, forwarded };
  }

  it("drops the EVAL warning that bundling web-tree-sitter raises, and forwards the other logs", async () => {
    const { raw, forwarded } = await buildEntry(
      `import ${JSON.stringify(wasmGlue)};`,
      "virtual-web-tree-sitter-entry",
    );
    expect(
      raw.filter((log) => log.code === "EVAL").length,
      "the build must raise the warning at all, or the filter check below proves nothing",
    ).toBeGreaterThan(0);
    expect(forwarded.filter((log) => log.code === "EVAL")).toEqual([]);
  });

  it("forwards an EVAL warning of a module that is not web-tree-sitter", async () => {
    const { raw, forwarded } = await buildEntry(
      "export const run = (code) => eval(code);",
      "virtual-direct-eval-entry",
    );
    expect(raw.filter((log) => log.code === "EVAL").length).toBeGreaterThan(0);
    expect(forwarded.filter((log) => log.code === "EVAL").length).toBe(
      raw.filter((log) => log.code === "EVAL").length,
    );
  });
});
