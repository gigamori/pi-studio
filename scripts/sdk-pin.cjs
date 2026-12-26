"use strict";

/**
 * The pin of the Claude Agent SDK: the version and the integrity of the registry tarball that this
 * build of pi-studio fetches at run time (src/claude-agent-sdk/). It is read from the SDK entry of
 * pnpm-lock.yaml, so the lock is the one source of both values. write-sdk-pin.cjs puts it into
 * dist/claude-agent-sdk-pin.json at build time, and check-vsix.cjs compares the VSIX's copy with it.
 *
 * Usage as a script: node scripts/sdk-pin.cjs   prints the pin as JSON (exit 1 with a reason when it cannot be read).
 */
const fs = require("node:fs");
const path = require("node:path");

const SDK_NAME = "@anthropic-ai/claude-agent-sdk";
const PROVIDER_NAME = "@gigamori/pi-claude-agent-sdk";

const ENTRY_KEY = /^ {2}'@anthropic-ai\/claude-agent-sdk@(\d+\.\d+\.\d+)':$/;
const RESOLUTION = /^ {4}resolution: \{integrity: (sha512-[A-Za-z0-9+/]+={0,2})\}$/;

class SdkPinError extends Error {
  constructor(message) {
    super(message);
    this.name = "SdkPinError";
  }
}

/** The lines of the top-level `packages:` section (snapshots: has the peer-suffixed keys and no resolution). */
function packagesSection(lockText) {
  const lines = lockText.replace(/\r\n/g, "\n").split("\n");
  const start = lines.indexOf("packages:");
  if (start === -1) throw new SdkPinError("pnpm-lock.yaml has no packages: section");
  const section = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\S/.test(line)) break;
    section.push(line);
  }
  return section;
}

/** `{ name, version, integrity }` of the one SDK entry of a pnpm-lock.yaml text; throws SdkPinError unless there is exactly one. */
function parseLockSdkEntry(lockText) {
  const section = packagesSection(lockText);
  const found = [];
  for (let i = 0; i < section.length; i++) {
    const key = ENTRY_KEY.exec(section[i]);
    if (!key) continue;
    const resolution = RESOLUTION.exec(section[i + 1] ?? "");
    if (!resolution) {
      throw new SdkPinError(
        `the lock entry of ${SDK_NAME}@${key[1]} has no sha512 integrity on its resolution line`,
      );
    }
    found.push({ name: SDK_NAME, version: key[1], integrity: resolution[1] });
  }
  if (found.length !== 1) {
    throw new SdkPinError(
      `expected exactly one ${SDK_NAME} entry in the packages: section of pnpm-lock.yaml, found ${found.length}` +
        (found.length > 1 ? ` (${found.map((entry) => entry.version).join(", ")})` : ""),
    );
  }
  const pin = found[0];
  if (Buffer.from(pin.integrity.slice("sha512-".length), "base64").length !== 64) {
    throw new SdkPinError(
      `the integrity of ${SDK_NAME}@${pin.version} is not a 64-byte sha512 digest`,
    );
  }
  return pin;
}

/** Throws SdkPinError unless the installed provider depends on exactly the pinned SDK version. */
function checkProviderVersion(providerPackageJsonText, pin) {
  let manifest;
  try {
    manifest = JSON.parse(providerPackageJsonText);
  } catch (error) {
    throw new SdkPinError(
      `the installed ${PROVIDER_NAME} package.json is not JSON: ${error.message}`,
    );
  }
  const declared = manifest?.dependencies?.[SDK_NAME];
  if (declared !== pin.version) {
    throw new SdkPinError(
      `${PROVIDER_NAME}@${manifest?.version ?? "?"} depends on ${SDK_NAME} ${JSON.stringify(declared)}, ` +
        `but pnpm-lock.yaml pins ${pin.version}`,
    );
  }
}

/**
 * The pin of the repository at `root` (the lock, and the installed provider's dependency when
 * `checkProvider` is not false). `root` defaults to this repository.
 */
function readSdkPin(root = path.resolve(__dirname, ".."), { checkProvider = true } = {}) {
  const lockFile = path.join(root, "pnpm-lock.yaml");
  let lockText;
  try {
    lockText = fs.readFileSync(lockFile, "utf8");
  } catch (error) {
    throw new SdkPinError(`cannot read ${lockFile}: ${error.message}`);
  }
  const pin = parseLockSdkEntry(lockText);
  if (checkProvider) {
    const manifestFile = path.join(
      root,
      "node_modules",
      ...PROVIDER_NAME.split("/"),
      "package.json",
    );
    let manifestText;
    try {
      manifestText = fs.readFileSync(manifestFile, "utf8");
    } catch (error) {
      throw new SdkPinError(`cannot read the installed provider ${manifestFile}: ${error.message}`);
    }
    checkProviderVersion(manifestText, pin);
  }
  return pin;
}

module.exports = {
  SDK_NAME,
  PROVIDER_NAME,
  SdkPinError,
  parseLockSdkEntry,
  checkProviderVersion,
  readSdkPin,
};

if (require.main === module) {
  try {
    process.stdout.write(`${JSON.stringify(readSdkPin())}\n`);
  } catch (error) {
    if (!(error instanceof SdkPinError)) throw error;
    console.error(`sdk-pin: ${error.message}`);
    process.exit(1);
  }
}
