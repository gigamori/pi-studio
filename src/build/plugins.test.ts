import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPiBuild,
  isUnresolvedLlamaExtensionImport,
  tagExportAllNamespaces,
  thirdPartyNoticesPlugin,
} from "./plugins.ts";

const LLAMA_SPECIFIER = "virtual:pi-coding-agent/llama-extension";
const LLAMA_HELPER = fileURLToPath(
  new URL("../../scripts/llama-extension-path.cjs", import.meta.url),
);

const VERSION_INITIALIZER = 'export const VERSION = pkg.version || "0.0.0";';
const CALLBACK_HOST_INITIALIZER =
  'const CALLBACK_HOST = getProviderEnvValue("PI_OAUTH_CALLBACK_HOST") || "127.0.0.1";';

const roots: string[] = [];

function stubRoot(
  version: string | null = "9.9.9",
  llama: "default-export" | "no-default" | "missing" = "default-export",
): string {
  const root = mkdtempSync(join(tmpdir(), "pi-build-root-"));
  roots.push(root);
  const codingAgent = join(root, "node_modules/@earendil-works/pi-coding-agent");
  mkdirSync(join(codingAgent, "dist/extensions/codemode"), { recursive: true });
  mkdirSync(join(codingAgent, "dist/utils"), { recursive: true });
  writeFileSync(
    join(codingAgent, "package.json"),
    JSON.stringify(version === null ? { name: "x" } : { name: "x", version }),
  );
  writeFileSync(join(codingAgent, "dist/config.js"), VERSION_INITIALIZER);
  writeFileSync(join(codingAgent, "dist/extensions/codemode/worker.js"), "");
  writeFileSync(join(codingAgent, "dist/utils/image-resize-worker.js"), "");
  mkdirSync(join(root, "scripts"), { recursive: true });
  copyFileSync(LLAMA_HELPER, join(root, "scripts/llama-extension-path.cjs"));
  if (llama !== "missing") {
    mkdirSync(join(codingAgent, "dist/extensions/llama"), { recursive: true });
    writeFileSync(
      join(codingAgent, "dist/extensions/llama/index.js"),
      llama === "default-export" ? "export default function llamaExtension() {}\n" : "export {};\n",
    );
  }
  const piAi = join(root, "node_modules/@earendil-works/pi-ai");
  mkdirSync(join(piAi, "dist/auth/oauth"), { recursive: true });
  writeFileSync(join(piAi, "package.json"), JSON.stringify({ name: "y" }));
  for (const name of ["anthropic", "openai-chatgpt"]) {
    writeFileSync(
      join(piAi, `dist/auth/oauth/${name}.js`),
      `${CALLBACK_HOST_INITIALIZER}\nlisten(CALLBACK_HOST);\n`,
    );
  }
  return root;
}

function run(plugin: any, hook: string, ...args: unknown[]): any {
  return plugin[hook].call({}, ...args);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("createPiBuild", () => {
  it("binds the version of the coding agent installed under the root it is given", () => {
    const first = stubRoot("1.2.3");
    const second = stubRoot("4.5.6");
    const configOf = (root: string) =>
      realpathSync(join(root, "node_modules/@earendil-works/pi-coding-agent/dist/config.js"));

    const bound = (root: string) =>
      run(
        createPiBuild(root).codingAgentVersionPlugin(),
        "transform",
        VERSION_INITIALIZER,
        configOf(root),
      ).code;

    expect(bound(first)).toBe('export const VERSION = "1.2.3";');
    expect(bound(second)).toBe('export const VERSION = "4.5.6";');
  });

  it("leaves every other module alone, and the config module of another root", () => {
    const root = stubRoot();
    const other = stubRoot();
    const plugin = createPiBuild(root).codingAgentVersionPlugin();

    expect(run(plugin, "transform", VERSION_INITIALIZER, join(root, "elsewhere.js"))).toBeNull();
    expect(
      run(
        plugin,
        "transform",
        VERSION_INITIALIZER,
        join(other, "node_modules/@earendil-works/pi-coding-agent/dist/config.js"),
      ),
    ).toBeNull();
  });

  it("fails the build when the config module was never transformed", () => {
    const plugin = createPiBuild(stubRoot()).codingAgentVersionPlugin();
    run(plugin, "buildStart");

    expect(() => run(plugin, "buildEnd", undefined)).toThrow("was not transformed");
    expect(() => run(plugin, "buildEnd", new Error("another failure"))).not.toThrow();
  });

  it("reads the callback host per login in the sign-in flows of the root's pi-ai", () => {
    const root = stubRoot();
    const flow = realpathSync(
      join(root, "node_modules/@earendil-works/pi-ai/dist/auth/oauth/anthropic.js"),
    );
    const plugin = createPiBuild(root).perLoginCallbackHostPlugin();
    run(plugin, "buildStart");

    const result = run(
      plugin,
      "transform",
      `${CALLBACK_HOST_INITIALIZER}\nlisten(CALLBACK_HOST);\n`,
      flow,
    );

    expect(result.code).toContain("function getCallbackHost()");
    expect(result.code).toContain("listen(getCallbackHost())");
    expect(() => run(plugin, "buildEnd", undefined)).toThrow("openai-chatgpt was not transformed");
  });

  it("names the worker entries of the coding agent under the root", () => {
    const root = stubRoot();
    const build = createPiBuild(root);

    expect(build.codemodeWorkerEntryPath).toBe(
      realpathSync(
        join(
          root,
          "node_modules/@earendil-works/pi-coding-agent/dist/extensions/codemode/worker.js",
        ),
      ),
    );
    expect(build.imageResizeWorkerEntryPath).toBe(
      realpathSync(
        join(
          root,
          "node_modules/@earendil-works/pi-coding-agent/dist/utils/image-resize-worker.js",
        ),
      ),
    );
  });

  it("refuses a root that has no coding agent installed", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-build-empty-"));
    roots.push(root);

    expect(() => createPiBuild(root)).toThrow();
  });

  it("refuses a coding agent package that has no version", () => {
    expect(() => createPiBuild(stubRoot(null))).toThrow("dependency package has no version");
  });
});

describe("llamaExtensionPlugin", () => {
  const entryOf = (root: string) =>
    realpathSync(
      join(root, "node_modules/@earendil-works/pi-coding-agent/dist/extensions/llama/index.js"),
    );

  it("resolves the import to the extension installed under the root it is given", () => {
    const first = stubRoot();
    const second = stubRoot();
    const resolveOf = (root: string) =>
      run(createPiBuild(root).llamaExtensionPlugin(), "resolveId", LLAMA_SPECIFIER);

    expect(resolveOf(first)).toBe(entryOf(first));
    expect(resolveOf(second)).toBe(entryOf(second));
    expect(resolveOf(first)).not.toBe(resolveOf(second));
  });

  it("leaves every other id and module alone, including another root's extension", () => {
    const root = stubRoot();
    const other = stubRoot("9.9.9", "no-default");
    const plugin = createPiBuild(root).llamaExtensionPlugin();
    run(plugin, "buildStart");
    expect(run(plugin, "resolveId", "./elsewhere.js")).toBeNull();
    expect(run(plugin, "resolveId", "@earendil-works/pi-coding-agent")).toBeNull();
    run(plugin, "resolveId", LLAMA_SPECIFIER);

    expect(run(plugin, "transform", "export {};", entryOf(other))).toBeNull();
    expect(run(plugin, "transform", "export {};", join(root, "elsewhere.js"))).toBeNull();
  });

  it("fails with the hint when the extension file is not installed", () => {
    const plugin = createPiBuild(stubRoot("9.9.9", "missing")).llamaExtensionPlugin();

    expect(() => run(plugin, "resolveId", LLAMA_SPECIFIER)).toThrow(
      /\[pi-llama-extension\] .*index\.js is missing \(pi may now root-export the llama\.cpp extension factory or builtInExtensions: import that and remove this plugin\)/,
    );
  });

  it("fails with the hint when the extension no longer has exactly one default export", () => {
    const root = stubRoot("9.9.9", "no-default");
    const plugin = createPiBuild(root).llamaExtensionPlugin();
    run(plugin, "buildStart");
    run(plugin, "resolveId", LLAMA_SPECIFIER);

    expect(() => run(plugin, "transform", "export {};\n", entryOf(root))).toThrow(
      "[pi-llama-extension] ",
    );
    expect(() => run(plugin, "transform", "export {};\n", entryOf(root))).toThrow(
      /has no default export \(pi may now root-export/,
    );
    expect(() =>
      run(
        plugin,
        "transform",
        "export default function a() {}\nexport default function b() {}\n",
        entryOf(root),
      ),
    ).toThrow("has no default export");
  });

  it("leaves the code of the extension unchanged", () => {
    const root = stubRoot();
    const plugin = createPiBuild(root).llamaExtensionPlugin();
    run(plugin, "buildStart");
    run(plugin, "resolveId", LLAMA_SPECIFIER);

    expect(
      run(plugin, "transform", "export default function llamaExtension() {}\n", entryOf(root)),
    ).toBeNull();
  });

  it("fails the build that never resolved or never inspected the import", () => {
    const root = stubRoot();
    const plugin = createPiBuild(root).llamaExtensionPlugin();
    run(plugin, "buildStart");

    expect(() => run(plugin, "buildEnd", undefined)).toThrow("[pi-llama-extension] ");
    run(plugin, "resolveId", LLAMA_SPECIFIER);
    expect(() => run(plugin, "buildEnd", undefined)).toThrow("not resolved and inspected");
    expect(() => run(plugin, "buildEnd", new Error("another failure"))).not.toThrow();

    run(plugin, "transform", "export default function llamaExtension() {}\n", entryOf(root));
    expect(() => run(plugin, "buildEnd", undefined)).not.toThrow();
  });

  it("starts each build with nothing resolved", () => {
    const root = stubRoot();
    const plugin = createPiBuild(root).llamaExtensionPlugin();
    run(plugin, "buildStart");
    run(plugin, "resolveId", LLAMA_SPECIFIER);
    run(plugin, "transform", "export default function llamaExtension() {}\n", entryOf(root));
    run(plugin, "buildStart");

    expect(() => run(plugin, "buildEnd", undefined)).toThrow("[pi-llama-extension] ");
  });
});

describe("isUnresolvedLlamaExtensionImport", () => {
  it("matches only the unresolved-import report that names the llama.cpp extension import", () => {
    expect(
      isUnresolvedLlamaExtensionImport({
        code: "UNRESOLVED_IMPORT",
        message: `Could not resolve '${LLAMA_SPECIFIER}' in src/extensions/index.ts`,
      }),
    ).toBe(true);
    expect(
      isUnresolvedLlamaExtensionImport({
        code: "UNRESOLVED_IMPORT",
        message: "Could not resolve 'left-pad' in src/x.ts",
      }),
    ).toBe(false);
    expect(
      isUnresolvedLlamaExtensionImport({ code: "EMPTY_IMPORT_META", message: LLAMA_SPECIFIER }),
    ).toBe(false);
    expect(isUnresolvedLlamaExtensionImport({})).toBe(false);
  });
});

describe("tagExportAllNamespaces with a renamed __defProp", () => {
  const exportAll = (name: string, defProp: string) =>
    [
      `var ${name} = (all, no_symbols) => {`,
      "\tlet target = {};",
      `\tif (!no_symbols) { ${defProp}(target, Symbol.toStringTag, { value: "Module" }); }`,
      "\treturn target;",
      "};",
    ].join("\n");

  it("tags the helper whose __defProp the bundler renamed to __defProp$<n>", () => {
    const patched = tagExportAllNamespaces(exportAll("__exportAll", "__defProp$1"));
    expect(
      patched,
      "a web-tree-sitter in the bundle makes rolldown rename its runtime helper",
    ).toContain('__defProp$1(target, "__esModule", { value: true });');
    expect(patched, "the tag must use the matched identifier, not a bare __defProp").not.toContain(
      '__defProp(target, "__esModule"',
    );
  });

  it("uses each copy's own identifier when the bundle mixes the plain and renamed forms", () => {
    const patched = tagExportAllNamespaces(
      [exportAll("__exportAll", "__defProp"), exportAll("__exportAll$1", "__defProp$12")].join(
        "\n",
      ),
    );
    expect(patched).toContain('__defProp(target, "__esModule", { value: true });');
    expect(patched).toContain('__defProp$12(target, "__esModule", { value: true });');
  });

  it("still fails closed when no form of the helper matches", () => {
    expect(() => tagExportAllNamespaces(exportAll("__exportAll", "__other$1"))).toThrow(
      "patch site not found",
    );
  });
});

describe("thirdPartyNoticesPlugin", () => {
  it("reports the modules of the bundle to the collector it is given", () => {
    const notices = { report: vi.fn() };
    const plugin = thirdPartyNoticesPlugin("extension", notices);
    const output = {
      "a.js": { type: "chunk", moduleIds: ["/m/one.js", "/m/two.js"] },
      "b.map": { type: "asset" },
    };

    run(plugin, "generateBundle", {}, output);

    expect(notices.report).toHaveBeenCalledWith("extension", ["/m/one.js", "/m/two.js"]);
  });
});
