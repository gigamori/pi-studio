/**
 * Where pi's llama.cpp extension factory lives in the installed coding-agent package.
 *
 * pi-studio carries no copy of the extension: the bundle (rolldown plugin `pi-llama-extension`,
 * src/build/plugins.ts) and vitest (the `resolve.alias` in vitest.config.ts, here and in
 * pi-studio-web-host) resolve the import `virtual:pi-coding-agent/llama-extension` (declared in
 * src/extensions/llama-extension.d.ts) to the file this returns.
 * pi's root export has neither the factory nor `builtInExtensions`, and its `exports` map has no
 * deep path, so the path is built from the package directory. This is the only place the path is
 * built. CJS so that a vitest config and a rolldown config in either repo can `require` it.
 */
const fs = require("node:fs");
const path = require("node:path");

const LLAMA_EXTENSION_HINT =
  "pi may now root-export the llama.cpp extension factory or builtInExtensions: import that and remove this plugin";

/**
 * The real path of coding-agent's `dist/extensions/llama/index.js`, from `piStudioRoot`'s own
 * `node_modules`. Throws, with the HINT, when the file is not there.
 */
function llamaExtensionPath(piStudioRoot) {
  const packageJsonPath = path.join(
    piStudioRoot,
    "node_modules/@earendil-works/pi-coding-agent/package.json",
  );
  const packageDir = path.dirname(fs.realpathSync(packageJsonPath));
  const entry = path.join(packageDir, "dist/extensions/llama/index.js");
  if (!fs.existsSync(entry)) {
    throw new Error(`[pi-llama-extension] ${entry} is missing (${LLAMA_EXTENSION_HINT})`);
  }
  return fs.realpathSync(entry);
}

module.exports = { LLAMA_EXTENSION_HINT, llamaExtensionPath };
