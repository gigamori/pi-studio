/**
 * Post-package guard: inspect the generated .vsix (a zip) and fail the build if
 * any forbidden entry leaked in or a required entry is missing. The
 * .vscodeignore allowlist (deny-by-default) is the primary defense; this script
 * is a deterministic second gate so that a regression in packaging cannot
 * silently ship dev-config, source maps, or a latent `.specstory` leak, nor
 * silently drop the codemode worker or its wasm.
 *
 * Usage:
 *   node scripts/check-vsix.cjs [<file.vsix>] [--content]
 *
 * Without <file.vsix> it checks `<name>-<version>.vsix` in the repository root,
 * the file `vsce package` writes there, with name and version from package.json.
 *
 * Filename-level checks (always on): forbidden filename patterns and missing
 * required entries → exit 1.
 * Bedrock placement (always on): the AWS SDK sits in extension/dist/bedrock.cjs, not in
 *   extension/dist/extension.cjs, which names bedrock.cjs (vsix-entries.cjs
 *   `findBedrockPlacement`) → exit 1.
 * Restricted access host (always on): extension/dist/web-host/web-host-main.cjs must hold
 *   the build ID of extension/dist/build-id.json (vsix-entries.cjs `findBuildIdMismatch`)
 *   → exit 1.
 * Notices check (always on): extension/dist/THIRD-PARTY-NOTICES.txt must carry
 *   the repository license text for each package in REPOSITORY_LICENSE_FILES
 *   and the text of each file in PACKAGED_LICENSE_FILES (third-party-notices.cjs
 *   `findNoticesGaps`) → exit 1.
 * No Claude Agent SDK (always on): the package does not ship it (the license grants no
 *   redistribution; the user's machine fetches it). A path of the SDK or of its platform packages
 *   fails the filename check (FORBIDDEN), and a text file of any path that holds the SDK's banner
 *   sentence fails the content check below (a copy of an SDK file under another path, or a text that
 *   quotes the SDK's license). The scan reads text files only: a file with a NUL byte is skipped.
 *   rolldown drops the banner when it inlines the SDK, so an SDK inlined into a bundle is not found
 *   by it (rolldown.config.ts keeps the SDK external). Neither extension/dist/extension.cjs nor
 *   extension/dist/web-host/web-host-main.cjs may start a line with a load-time require of the SDK
 *   (vsix-entries.cjs `findEagerSdkRequire`): the lazy loads of the provider sit indented inside
 *   functions, and a package without the SDK cannot start with an eager one. A line that
 *   does not start at the margin is not seen by that check.
 * Pin (always on): extension/dist/claude-agent-sdk-pin.json must name the SDK entry of this
 *   repository's pnpm-lock.yaml (scripts/sdk-pin.cjs; vsix-entries.cjs `findPinMismatch`).
 *   It compares with the lock of the repository that runs this script only; whether the
 *   development and the public lock agree is not decided here.
 * Content-level checks (--content; the package script always passes it):
 *   extract text files and look for the build environment's own paths (the
 *   directory above this repo and the home directory, in every spelling) and
 *   for a workspace_id carrying a value. The rules live in vsix-entries.cjs.
 *
 * Requires `unzip` on PATH (available under Git Bash on Windows).
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  findForbidden,
  findMissingRequired,
  findBedrockPlacement,
  findBuildIdMismatch,
  findContentHits,
  findEagerSdkRequire,
  findPinMismatch,
  hasSdkBanner,
  localPathNeedles,
} = require("./vsix-entries.cjs");
const { findNoticesGaps } = require("./third-party-notices.cjs");
const { readSdkPin, SdkPinError } = require("./sdk-pin.cjs");

const NOTICES_ENTRY = "extension/dist/THIRD-PARTY-NOTICES.txt";
const EXTENSION_ENTRY = "extension/dist/extension.cjs";
const BEDROCK_ENTRY = "extension/dist/bedrock.cjs";
const BUILD_ID_ENTRY = "extension/dist/build-id.json";
const WEB_HOST_MAIN_ENTRY = "extension/dist/web-host/web-host-main.cjs";
const PIN_ENTRY = "extension/dist/claude-agent-sdk-pin.json";

const argv = process.argv.slice(2);
const contentScan = argv.includes("--content");
const repoRoot = path.join(__dirname, "..");
const vsix =
  argv.find((a) => !a.startsWith("--")) ?? path.join(repoRoot, defaultVsixName(repoRoot));

function defaultVsixName(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  if (typeof pkg.name !== "string" || typeof pkg.version !== "string") {
    console.error("[check-vsix] package.json has no name or version to derive the .vsix name from");
    process.exit(2);
  }
  return `${pkg.name}-${pkg.version}.vsix`;
}
if (!fs.existsSync(vsix)) {
  console.error(`[check-vsix] file not found: ${vsix}`);
  process.exit(2);
}

// --- list entries via unzip (案ii: enumerate the real artifact) -------------
function listEntries(file) {
  // `unzip -Z1` prints one entry name per line (zipinfo short format). This is
  // locale-independent, unlike `unzip -l` whose date/time column formatting
  // varies by locale/build — under a non-C locale the previous date-anchored
  // regex matched zero rows and failed with "produced nothing" on a valid vsix.
  const out = execFileSync("unzip", ["-Z1", file], { encoding: "utf8" });
  return out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

// --- filename-level forbidden patterns (always enforced) --------------------
// The patterns and the taskflow vendor exemption live in vsix-entries.cjs.
const entries = listEntries(vsix);
if (entries.length === 0) {
  console.error(`[check-vsix] no entries listed for ${vsix} (unzip -Z1 produced nothing)`);
  process.exit(2);
}

const filenameHits = [...findForbidden(entries), ...findMissingRequired(entries)];

// --- notices content (always enforced; a missing file is a required-entry hit) ---
const noticesHits = [];
if (entries.includes(NOTICES_ENTRY)) {
  const notices = execFileSync("unzip", ["-p", vsix, NOTICES_ENTRY], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  for (const gap of findNoticesGaps(notices)) {
    noticesHits.push(`${NOTICES_ENTRY}  [${gap}]`);
  }
}

// --- Bedrock placement (always enforced; a missing file is a required-entry hit) ---
const readEntry = (entry) =>
  execFileSync("unzip", ["-p", vsix, entry], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const bedrockHits =
  entries.includes(EXTENSION_ENTRY) && entries.includes(BEDROCK_ENTRY)
    ? findBedrockPlacement(readEntry(EXTENSION_ENTRY), readEntry(BEDROCK_ENTRY))
    : [];

// --- Restricted access host's build ID (always enforced; a missing file is a required-entry hit) ---
const buildIdHits =
  entries.includes(BUILD_ID_ENTRY) && entries.includes(WEB_HOST_MAIN_ENTRY)
    ? findBuildIdMismatch(readEntry(BUILD_ID_ENTRY), readEntry(WEB_HOST_MAIN_ENTRY))
    : [];

// --- SDK: no load-time require in the two bundles (always enforced; a missing file is a required-entry hit) ---
const sdkRequireHits = [];
for (const entry of [EXTENSION_ENTRY, WEB_HOST_MAIN_ENTRY]) {
  if (!entries.includes(entry)) continue;
  const line = findEagerSdkRequire(readEntry(entry));
  if (line !== undefined) {
    sdkRequireHits.push(`${entry}  [requires the Claude Agent SDK at load (line ${line})]`);
  }
}

// --- SDK pin: the VSIX's copy is the lock's entry (always enforced; a missing file is a required-entry hit) ---
const pinHits = [];
if (entries.includes(PIN_ENTRY)) {
  try {
    pinHits.push(
      ...findPinMismatch(readEntry(PIN_ENTRY), readSdkPin(repoRoot, { checkProvider: false })),
    );
  } catch (error) {
    if (!(error instanceof SdkPinError)) throw error;
    pinHits.push(`${PIN_ENTRY}  [cannot be compared with pnpm-lock.yaml: ${error.message}]`);
  }
}

// --- content-level scan: the SDK's banner always, the build environment's paths with --content ---
const contentHits = [];
{
  const needles = contentScan
    ? localPathNeedles([path.resolve(__dirname, "..", ".."), os.homedir()])
    : [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "check-vsix-"));
  try {
    execFileSync("unzip", ["-o", "-q", vsix, "-d", tmp], { encoding: "utf8" });
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full);
          continue;
        }
        let text;
        try {
          text = fs.readFileSync(full, "utf8");
        } catch {
          continue; // unreadable / binary
        }
        if (text.includes("\0")) continue; // skip binary
        const rel = path.relative(tmp, full);
        if (hasSdkBanner(text)) {
          contentHits.push(
            `${rel.split(path.sep).join("/")}  [carries the Claude Agent SDK (its banner sentence)]`,
          );
        }
        if (!contentScan) continue;
        for (const label of findContentHits(text, needles)) {
          contentHits.push(`${rel}  [${label}]`);
        }
      }
    };
    walk(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// --- report -----------------------------------------------------------------
const hits = [
  ...filenameHits,
  ...bedrockHits,
  ...buildIdHits,
  ...noticesHits,
  ...sdkRequireHits,
  ...pinHits,
  ...contentHits,
];
if (hits.length > 0) {
  console.error(`[check-vsix] FAIL: forbidden or missing entries in ${vsix}:`);
  for (const h of hits) console.error(`  - ${h}`);
  process.exit(1);
}

console.log(
  `[check-vsix] OK: ${entries.length} entries, no forbidden patterns, required entries present, notices carry the mapped license files, no Claude Agent SDK and its pin is the lock's${
    contentScan ? " (incl. content scan)" : ""
  } in ${vsix}`,
);
