/**
 * Third-party notices for the VSIX: dist/THIRD-PARTY-NOTICES.txt lists every package whose code
 * the rolldown bundles carry or whose files the build copies into dist/, with the license and
 * notice files each package ships. MIT, BSD and Apache-2.0 ask that the copyright and license
 * text travel with the distributed code; a bundle keeps only some of the license comments.
 *
 * rolldown.config.ts collects the module ids of each bundle (`generateBundle`) and writes the
 * file once every bundle of the build has reported (`thirdPartyNoticesCollector`). The packages
 * copied rather than bundled are listed by `copiedPackageRoots`. A package that ships no license
 * file but whose repository root holds one gets it from `REPOSITORY_LICENSE_FILES`, a license
 * file a package ships below its root comes from `PACKAGED_LICENSE_FILES`, and check-vsix checks
 * the text of both tables with `findNoticesGaps`. The text names packages,
 * versions, declared licenses and repositories only, never a local path, so check-vsix's
 * content scan stays clean.
 */
const fs = require("fs");
const path = require("path");
const {
  findPackageRoot,
  RUNTIME_SPECIFIERS,
  PACKAGE_EXCLUDED_SPECIFIERS,
} = require("./vsix-entries.cjs");

const REPO_ROOT = path.resolve(__dirname, "..");
const LICENSE_FILE = /^(licen[cs]e|copying|notice)([.\-_].*)?$/i;

/**
 * Packages that ship no license file of their own, mapped to the license file at the root of
 * their repository. The pi monorepo keeps its LICENSE only at the root, and the published
 * packages do not carry it, so the text is kept in scripts/pi-license/LICENSE: a copy of the
 * LICENSE of the pi release whose version package.json pins. A missing file fails the build
 * instead of dropping the text.
 */
const PI_REPOSITORY_LICENSE = path.join(__dirname, "pi-license", "LICENSE");
const REPOSITORY_LICENSE_FILES = new Map(
  [
    "@earendil-works/pi-agent-core",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-codemode",
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-mcp",
    "@earendil-works/pi-schema",
    "@earendil-works/pi-telemetry",
    "@earendil-works/pi-tui",
  ].map((name) => [name, PI_REPOSITORY_LICENSE]),
);
/**
 * License files a package ships below its root, which the root-level scan does not read, mapped
 * to their paths inside the package (posix, used as the heading). pi-mcp carries code adapted
 * from the MCP TypeScript SDK and ships that SDK's license in THIRD_PARTY_NOTICES/. The file is
 * read from the package root the build resolved (pnpm's injected copy); a missing file fails the
 * build.
 */
const PACKAGED_LICENSE_FILES = new Map([
  ["@earendil-works/pi-mcp", ["THIRD_PARTY_NOTICES/modelcontextprotocol-typescript-sdk.txt"]],
]);
const REPOSITORY_LICENSE_SUFFIX = " (repository root)";
const RULE = "=".repeat(80);

function readText(file) {
  return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").trimEnd();
}

/**
 * The root of the package that holds `file`: the nearest ancestor directory whose package.json
 * has both a name and a version (a nested `{"type": "module"}` package.json is skipped).
 * Undefined when there is none.
 */
function packageRootOf(file) {
  let dir = path.dirname(file);
  while (dir !== path.dirname(dir)) {
    const pkgPath = path.join(dir, "package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      if (typeof pkg.name === "string" && typeof pkg.version === "string") {
        return dir;
      }
    }
    dir = path.dirname(dir);
  }
  return undefined;
}

/** The roots of the packages the module ids belong to. Virtual ids (no absolute path) are skipped. */
function packageRootsOfModules(moduleIds) {
  const roots = new Set();
  for (const id of moduleIds) {
    const file = id.split("?", 1)[0];
    if (!path.isAbsolute(file) || !fs.existsSync(file)) {
      continue;
    }
    const root = packageRootOf(fs.realpathSync(file));
    if (root !== undefined) {
      roots.add(root);
    }
  }
  return roots;
}

function repositoryOf(pkg) {
  const repo = pkg.repository;
  const url =
    typeof repo === "string" ? repo : repo && typeof repo.url === "string" ? repo.url : "";
  return url.replace(/^git\+/, "");
}

function licenseOf(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license && typeof pkg.license.type === "string") return pkg.license.type;
  if (Array.isArray(pkg.licenses)) {
    return pkg.licenses.map((l) => (typeof l === "string" ? l : l.type)).join(" OR ");
  }
  return "UNKNOWN";
}

/**
 * `{ name, version, license, repository, files: [{ name, text }] }` for a package root. A package
 * in `packagedLicenseFiles` also carries those files, after its root-level ones, and a package in
 * `repositoryLicenseFiles` carries that file last; throws when a named file is missing.
 */
function describePackage(
  root,
  repositoryLicenseFiles = REPOSITORY_LICENSE_FILES,
  packagedLicenseFiles = PACKAGED_LICENSE_FILES,
) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const files = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isFile() && LICENSE_FILE.test(e.name))
    .map((e) => e.name)
    .sort()
    .map((name) => ({ name, text: readText(path.join(root, name)) }));
  for (const rel of packagedLicenseFiles.get(pkg.name) ?? []) {
    const file = path.join(root, ...rel.split("/"));
    const text = fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? readText(file) : "";
    if (text === "") {
      throw new Error(`[third-party-notices] ${pkg.name}: license file ${rel} not found or empty`);
    }
    files.push({ name: rel, text });
  }
  const repositoryLicense = repositoryLicenseFiles.get(pkg.name);
  if (repositoryLicense !== undefined) {
    const text = fs.statSync(repositoryLicense, { throwIfNoEntry: false })?.isFile()
      ? readText(repositoryLicense)
      : "";
    if (text === "") {
      throw new Error(
        `[third-party-notices] ${pkg.name}: repository license file not found or empty: ${repositoryLicense}`,
      );
    }
    files.push({ name: `${path.basename(repositoryLicense)}${REPOSITORY_LICENSE_SUFFIX}`, text });
  }
  return {
    name: pkg.name,
    version: pkg.version,
    license: licenseOf(pkg),
    repository: repositoryOf(pkg),
    files,
  };
}

/**
 * The packages the build copies into dist/ instead of bundling: the runtime packages under
 * dist/node_modules/ (vsix-entries.cjs), DOMPurify (dist/vendor/purify.min.js), the bash grammar
 * (dist/tree-sitter-bash.wasm; no module of it is bundled), the parser runtime's wasm
 * (dist/web-tree-sitter.wasm; its JS is bundled and reported by the collector too, and the same
 * name and version is listed once) and Photon's wasm package
 * (dist/photon_rs_bg.wasm, resolved from coding-agent like copy-assets.cjs does). A runtime
 * package the package does not ship (PACKAGE_EXCLUDED_SPECIFIERS: the Claude Agent SDK, which the
 * F5 dev build still copies) is not listed: the notices describe what the VSIX carries.
 */
function copiedPackageRoots() {
  const roots = RUNTIME_SPECIFIERS.filter(
    (spec) => !PACKAGE_EXCLUDED_SPECIFIERS.includes(spec),
  ).map((spec) => findPackageRoot(spec));
  roots.push(fs.realpathSync(path.join(REPO_ROOT, "node_modules", "dompurify")));
  roots.push(fs.realpathSync(path.join(REPO_ROOT, "node_modules", "tree-sitter-bash")));
  roots.push(fs.realpathSync(path.join(REPO_ROOT, "node_modules", "web-tree-sitter")));
  const codingAgent = fs.realpathSync(
    path.join(REPO_ROOT, "node_modules", "@earendil-works", "pi-coding-agent"),
  );
  roots.push(
    path.dirname(
      require.resolve("@silvia-odwyer/photon-node/package.json", { paths: [codingAgent] }),
    ),
  );
  return roots;
}

/**
 * The notices text for the package roots, sorted by name and version. The package at `selfRoot`
 * (pi-studio) is left out. One entry per name and version.
 */
function renderNotices(
  roots,
  selfRoot = REPO_ROOT,
  repositoryLicenseFiles = REPOSITORY_LICENSE_FILES,
  packagedLicenseFiles = PACKAGED_LICENSE_FILES,
) {
  const self = path.resolve(selfRoot);
  const byKey = new Map();
  for (const root of [...roots].sort()) {
    if (path.resolve(root) === self) continue;
    const info = describePackage(root, repositoryLicenseFiles, packagedLicenseFiles);
    const key = `${info.name}@${info.version}`;
    if (!byKey.has(key)) byKey.set(key, info);
  }
  const entries = [...byKey.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const lines = [
    "THIRD-PARTY SOFTWARE NOTICES",
    "",
    "pi-studio bundles or copies the code of the packages below into this extension.",
    "Each entry names the package, its version, the license it declares and its repository,",
    "followed by the license and notice files the package ships. A file marked",
    `"${REPOSITORY_LICENSE_SUFFIX.trim()}" comes from the root of the package's repository,`,
    "for a package that ships none of its own. An entry that says",
    '"no license file" shipped none; its declared license applies.',
    "",
    `${entries.length} packages.`,
  ];
  for (const [key, info] of entries) {
    lines.push("", RULE, key, `License: ${info.license}`);
    if (info.repository) lines.push(`Repository: ${info.repository}`);
    if (info.files.length === 0) {
      lines.push("", "(no license file)");
    }
    for (const file of info.files) {
      lines.push("", `--- ${file.name} ---`, "", file.text);
    }
  }
  return {
    text: `${lines.join("\n")}\n`,
    packages: entries.map(([key]) => key),
    withoutLicenseFile: entries.filter(([, info]) => info.files.length === 0).map(([key]) => key),
  };
}

/**
 * Collects module ids per bundle and writes `outFile` once every bundle in `bundles` has reported
 * (rolldown's `-c` builds the configs of one array one after another, and watch mode reports a
 * bundle again on every rebuild, so the file is rewritten with the latest ids). Throws when a
 * package in `required` is missing, so a broken collection does not ship a short list.
 */
function thirdPartyNoticesCollector({
  bundles,
  outFile,
  required,
  extraRoots = copiedPackageRoots,
  repositoryLicenseFiles = REPOSITORY_LICENSE_FILES,
  packagedLicenseFiles = PACKAGED_LICENSE_FILES,
}) {
  const reported = new Map();
  return {
    report(bundle, moduleIds) {
      if (!bundles.includes(bundle)) {
        throw new Error(`[third-party-notices] unknown bundle ${bundle}`);
      }
      reported.set(bundle, packageRootsOfModules(moduleIds));
      if (reported.size < bundles.length) return undefined;
      const roots = new Set(extraRoots());
      for (const set of reported.values()) for (const root of set) roots.add(root);
      const notices = renderNotices(roots, REPO_ROOT, repositoryLicenseFiles, packagedLicenseFiles);
      const names = new Set(notices.packages.map((key) => key.slice(0, key.lastIndexOf("@"))));
      const missing = required.filter((name) => !names.has(name));
      if (missing.length > 0) {
        throw new Error(
          `[third-party-notices] expected packages missing from the notices: ${missing.join(", ")}`,
        );
      }
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, notices.text);
      return notices;
    },
  };
}

/** The installed root of a direct dependency (node_modules/<name>, symlinks resolved). */
function installedPackageRoot(name) {
  const dir = path.join(REPO_ROOT, "node_modules", ...name.split("/"));
  return fs.existsSync(dir) ? fs.realpathSync(dir) : undefined;
}

/**
 * Checks a notices text (check-vsix reads it from the packaged VSIX): each package in
 * `repositoryLicenseFiles` must have an entry that carries the text of its repository license
 * file, and each package in `packagedLicenseFiles` one that carries those files, read from the
 * package root `packageRootOfName` returns. Returns one message per gap; empty when there is none.
 */
function findNoticesGaps(
  text,
  repositoryLicenseFiles = REPOSITORY_LICENSE_FILES,
  packagedLicenseFiles = PACKAGED_LICENSE_FILES,
  packageRootOfName = installedPackageRoot,
) {
  const entries = new Map();
  for (const section of text.split(`\n${RULE}\n`).slice(1)) {
    const key = section.slice(0, section.indexOf("\n"));
    entries.set(key.slice(0, key.lastIndexOf("@")), section);
  }
  const gaps = [];
  for (const [name, file] of repositoryLicenseFiles) {
    const entry = entries.get(name);
    if (entry === undefined) {
      gaps.push(`${name}: no entry in the notices`);
      continue;
    }
    const expected = fs.statSync(file, { throwIfNoEntry: false })?.isFile()
      ? `\n--- ${path.basename(file)}${REPOSITORY_LICENSE_SUFFIX} ---\n\n${readText(file)}\n`
      : undefined;
    if (expected === undefined || !`${entry}\n`.includes(expected)) {
      gaps.push(`${name}: the repository license text is missing`);
    }
  }
  for (const [name, rels] of packagedLicenseFiles) {
    const entry = entries.get(name);
    if (entry === undefined) {
      gaps.push(`${name}: no entry in the notices`);
      continue;
    }
    const root = packageRootOfName(name);
    for (const rel of rels) {
      const file = root === undefined ? undefined : path.join(root, ...rel.split("/"));
      const expected =
        file !== undefined && fs.statSync(file, { throwIfNoEntry: false })?.isFile()
          ? `\n--- ${rel} ---\n\n${readText(file)}\n`
          : undefined;
      if (expected === undefined || !`${entry}\n`.includes(expected)) {
        gaps.push(`${name}: the ${rel} text is missing`);
      }
    }
  }
  return [...new Set(gaps)];
}

module.exports = {
  packageRootOf,
  packageRootsOfModules,
  describePackage,
  copiedPackageRoots,
  renderNotices,
  thirdPartyNoticesCollector,
  findNoticesGaps,
  REPOSITORY_LICENSE_FILES,
  PACKAGED_LICENSE_FILES,
};
