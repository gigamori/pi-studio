/**
 * Write dist/claude-agent-sdk-pin.json: the Claude Agent SDK version and integrity this build of
 * pi-studio fetches at run time (src/claude-agent-sdk/pin.ts reads it). The values come from the
 * pnpm-lock.yaml SDK entry through scripts/sdk-pin.cjs; the build stops when the lock does not
 * have exactly one such entry or the installed provider depends on another SDK version.
 *
 * `pnpm build` runs this after copy-assets.cjs and before write-build-id.cjs.
 *
 * Usage: node scripts/write-sdk-pin.cjs [<dist dir>]   (default: this package's dist/)
 */
const fs = require("node:fs");
const path = require("node:path");
const { SdkPinError, readSdkPin } = require("./sdk-pin.cjs");

const PIN_FILE = "claude-agent-sdk-pin.json";

const distDir = path.resolve(process.argv[2] ?? path.join(__dirname, "..", "dist"));
if (!fs.statSync(distDir, { throwIfNoEntry: false })?.isDirectory()) {
  console.error(`write-sdk-pin: ${distDir} is not a directory: build first`);
  process.exit(1);
}
try {
  const pin = readSdkPin();
  fs.writeFileSync(path.join(distDir, PIN_FILE), `${JSON.stringify(pin)}\n`);
  console.log(`write-sdk-pin: ${pin.name}@${pin.version}`);
} catch (error) {
  if (!(error instanceof SdkPinError)) throw error;
  console.error(`write-sdk-pin: ${error.message}`);
  process.exit(1);
}
