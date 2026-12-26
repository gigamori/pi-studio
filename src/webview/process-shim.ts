/**
 * Minimal polyfill for the Node.js `process` global.
 * Required by bundled dependencies that probe `process.env` or
 * `process.versions.node` at import time.
 */
const BROWSER_PROCESS = Object.freeze({
  browser: true,
  env: Object.create(null),
  platform: "browser" as const,
  versions: Object.freeze({ node: "" }),
  cwd: () => "/",
  getBuiltinModule: () => null,
});

export default BROWSER_PROCESS;
