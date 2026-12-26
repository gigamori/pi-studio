/**
 * Write dist/build-id.json: a new ID for this build of pi-studio (src/build-id.ts).
 *
 * `pnpm build` runs this last, after dist/ was removed and written again, so a build that stops
 * part way leaves no ID behind and every finished build has a new one. pi-studio-web-host's build
 * puts the ID into its bundle and refuses to build without one.
 *
 * Usage: node scripts/write-build-id.cjs [<dist dir>]   (default: this package's dist/)
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const distDir = path.resolve(process.argv[2] ?? path.join(__dirname, "..", "dist"));
if (!fs.statSync(distDir, { throwIfNoEntry: false })?.isDirectory()) {
  console.error(`write-build-id: ${distDir} is not a directory: build first`);
  process.exit(1);
}
const buildId = crypto.randomBytes(16).toString("hex");
fs.writeFileSync(path.join(distDir, "build-id.json"), `${JSON.stringify({ buildId })}\n`);
console.log(`write-build-id: ${buildId}`);
