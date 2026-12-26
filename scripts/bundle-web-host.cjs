/**
 * Put the Restricted access host into dist/web-host/: build pi-studio-web-host, copy its bundles and
 * the files they read beside them, and check they carry this build's ID.
 *
 * `pnpm package` runs this after `pnpm build`. pi-studio-web-host is a separate repository checked
 * out next to this one (`../pi-studio-web-host`), installed with `npm ci --ignore-scripts`, so that
 * its `node_modules/pi-studio` links to this checkout: its build takes pi-studio's sources and the
 * build ID of dist/build-id.json from there. The steps of its `build` script are `node …` commands;
 * they run here with this Node, without a shell. Everything in its dist/ but source maps and the
 * packages named below is copied: the launcher (web-host.cjs, which the extension starts,
 * src/restricted-access.ts), the main bundle, bedrock.cjs and the run-time files its
 * scripts/runtime-files.cjs lists. The copied main bundle must hold dist/build-id.json's ID; the
 * child reports the ID it holds and the extension refuses another one.
 *
 * The copy leaves out the packages the package does not ship (PACKAGE_EXCLUDED_SPECIFIERS of
 * vsix-entries.cjs: the Claude Agent SDK, which web-host's own dist/ keeps for a standalone start
 * from its checkout). The child gets the place of the SDK the extension fetched through its
 * `init` message (src/web-host-ipc.ts), and a required file of the web host that is in such a
 * package is not required here.
 *
 * Any missing piece stops the package with the reason.
 *
 * Usage: node scripts/bundle-web-host.cjs
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const {
  isExcludedPackagePath,
  removeIfEmpty,
  PACKAGE_EXCLUDED_SPECIFIERS,
} = require("./vsix-entries.cjs");

const WEB_HOST_DIR_NAME = "pi-studio-web-host";
const BUNDLE_DIR = path.join("dist", "web-host");
const LAUNCHER = "web-host.cjs";
const MAIN = "web-host-main.cjs";
const PLACEHOLDER = "__PI_STUDIO_BUILD_ID__";
const BUILD_ID_PATTERN = /^[0-9a-f]{32}$/;

/** The pi-studio-web-host checkout next to `repoRoot`. */
function webHostDirOf(repoRoot) {
  return path.resolve(repoRoot, "..", WEB_HOST_DIR_NAME);
}

function samePath(a, b) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Why `webHostDir` cannot be built for `repoRoot`, or undefined. */
function webHostCheckoutProblem(webHostDir, repoRoot) {
  if (!fs.existsSync(path.join(webHostDir, "package.json"))) {
    return `${webHostDir} is not there: check out pi-studio-web-host next to pi-studio`;
  }
  const link = path.join(webHostDir, "node_modules", "pi-studio");
  let linked;
  try {
    linked = fs.realpathSync(link);
  } catch {
    return `${link} is not there: run "npm ci --ignore-scripts" in ${webHostDir}`;
  }
  const own = fs.realpathSync(repoRoot);
  if (!samePath(linked, own)) {
    return `${link} leads to ${linked}, not to this pi-studio (${own})`;
  }
  return undefined;
}

/** The argument lists of a package script made only of `node …` steps joined by `&&`. */
function nodeStepsOf(script) {
  if (typeof script !== "string" || script.trim() === "") {
    throw new Error("pi-studio-web-host has no build script");
  }
  return script.split("&&").map((step) => {
    const words = step.trim().split(/\s+/);
    if (words[0] !== "node" || words.length < 2 || /["'`$|<>;&()^%]/.test(step)) {
      throw new Error(`a build step is not a plain "node …" command: ${step.trim()}`);
    }
    return words.slice(1);
  });
}

/**
 * Copies `fromDist` into `toDir` but source maps and the packages the package does not ship
 * (isExcludedPackagePath); `toDir` is emptied first.
 */
function copyBundle(fromDist, toDir) {
  fs.rmSync(toDir, { recursive: true, force: true });
  fs.mkdirSync(toDir, { recursive: true });
  for (const name of fs.readdirSync(fromDist)) {
    fs.cpSync(path.join(fromDist, name), path.join(toDir, name), {
      recursive: true,
      dereference: true,
      filter: (src) =>
        !src.endsWith(".map") && !isExcludedPackagePath(path.relative(fromDist, src)),
    });
  }
  for (const spec of PACKAGE_EXCLUDED_SPECIFIERS) {
    removeIfEmpty(path.dirname(path.join(toDir, "node_modules", ...spec.split("/"))), toDir);
  }
}

/** The packages the package does not ship that `bundleDir` holds, as paths under it. */
function excludedPackagesIn(bundleDir) {
  return PACKAGE_EXCLUDED_SPECIFIERS.map((spec) => path.join("node_modules", ...spec.split("/")))
    .filter((rel) => fs.existsSync(path.join(bundleDir, rel)))
    .map((rel) => rel.split(path.sep).join("/"));
}

/** The build ID of dist/build-id.json, or throws. */
function readBuildId(distDir) {
  const file = path.join(distDir, "build-id.json");
  let id;
  try {
    id = JSON.parse(fs.readFileSync(file, "utf8")).buildId;
  } catch (error) {
    throw new Error(`${file} cannot be read (${error.message}): run "pnpm build" first`);
  }
  if (typeof id !== "string" || !BUILD_ID_PATTERN.test(id))
    throw new Error(`${file} holds no build ID`);
  return id;
}

/** Why the main bundle's text does not hold `buildId`, or undefined. */
function buildIdProblem(mainText, buildId) {
  if (mainText.includes(PLACEHOLDER))
    return "the main bundle holds no build ID (the placeholder is left)";
  if (!mainText.includes(JSON.stringify(buildId))) {
    return `the main bundle does not hold this build's ID ${buildId}`;
  }
  return undefined;
}

/**
 * The files of `required` (paths under the bundle directory, "/"-separated) that are not there. A file
 * inside a package the package does not ship is not required: the copy leaves it out.
 */
function missingBundleFiles(bundleDir, required) {
  return required
    .filter((file) => !isExcludedPackagePath(file))
    .filter((file) => !fs.existsSync(path.join(bundleDir, ...file.split("/"))));
}

function main() {
  const repoRoot = path.join(__dirname, "..");
  const distDir = path.join(repoRoot, "dist");
  const webHostDir = webHostDirOf(repoRoot);
  const fail = (message) => {
    console.error(`[bundle-web-host] ${message}`);
    process.exit(1);
  };
  try {
    const buildId = readBuildId(distDir);
    const problem = webHostCheckoutProblem(webHostDir, repoRoot);
    if (problem) fail(problem);
    const pkg = JSON.parse(fs.readFileSync(path.join(webHostDir, "package.json"), "utf8"));
    for (const args of nodeStepsOf(pkg.scripts?.build)) {
      console.log(`[bundle-web-host] node ${args.join(" ")}`);
      const run = spawnSync(process.execPath, args, {
        cwd: webHostDir,
        stdio: "inherit",
        shell: false,
        windowsHide: true,
      });
      if (run.status !== 0) {
        fail(
          `pi-studio-web-host's build failed (node ${args.join(" ")}: ${run.status ?? run.error})`,
        );
      }
    }
    const bundleDir = path.join(repoRoot, BUNDLE_DIR);
    copyBundle(path.join(webHostDir, "dist"), bundleDir);
    const { REQUIRED_FILES } = require(path.join(webHostDir, "scripts", "runtime-files.cjs"));
    const missing = missingBundleFiles(bundleDir, [LAUNCHER, MAIN, ...REQUIRED_FILES]);
    if (missing.length > 0) fail(`missing in ${BUNDLE_DIR}: ${missing.join(", ")}`);
    const shipped = excludedPackagesIn(bundleDir);
    if (shipped.length > 0) {
      fail(`${BUNDLE_DIR} holds ${shipped.join(", ")}: the package must not ship it`);
    }
    const idProblem = buildIdProblem(fs.readFileSync(path.join(bundleDir, MAIN), "utf8"), buildId);
    if (idProblem) fail(`${idProblem}: build pi-studio-web-host against this pi-studio`);
    console.log(
      `[bundle-web-host] ${BUNDLE_DIR} holds the Restricted access host built for ${buildId}`,
    );
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

if (require.main === module) main();

module.exports = {
  BUNDLE_DIR,
  LAUNCHER,
  MAIN,
  webHostDirOf,
  webHostCheckoutProblem,
  nodeStepsOf,
  copyBundle,
  excludedPackagesIn,
  readBuildId,
  buildIdProblem,
  missingBundleFiles,
};
