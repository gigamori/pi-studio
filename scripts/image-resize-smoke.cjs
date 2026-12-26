/**
 * Package-time smoke test of the image resize worker (dist/image-resize-worker.js).
 *
 * coding-agent's resizeImage() runs a worker thread and answers `null`, not an error, when the
 * worker cannot load Photon (a missing banner, a missing wasm). The host then reports the image
 * as omitted and the model never sees it, so a regression of this kind shipped in two releases
 * without any failure. This sends the worker two small synthetic PNGs and requires the answers
 * the real Photon gives: the 4x4 one comes back unchanged and non-null, the 2400x120 one is
 * resized to 2000 wide.
 *
 * The worker and its wasm are copied into a layout shaped like the installed extension
 * (<root>/package.json, <root>/dist/...) in a fresh temp directory, so nothing found only in the
 * build tree can make it pass. It runs in a child process with a time limit, so a worker that
 * never answers fails the build instead of blocking it. Kept apart from copy-vendor.cjs, which
 * does its work as soon as it loads, so tests can require this directly.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { spawnSync } = require("child_process");

const RESPONSE_TYPE = "pi:image-resize-response";
const DEFAULT_TIMEOUT_MS = 30_000;
const PARENT_GRACE_MS = 10_000;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

/** A solid-colour RGB 8-bit PNG; no real image data. */
function solidPng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = 40;
    row[2 + x * 3] = 120;
    row[3 + x * 3] = 200;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** What pi's default limits (2000 px, 4.5 MB) make of each image. */
const FIXTURES = [
  { name: "4x4", png: solidPng(4, 4), expect: { wasResized: false, width: 4 } },
  { name: "2400x120", png: solidPng(2400, 120), expect: { wasResized: true, width: 2000 } },
];

// Runs in the child process: one worker per fixture, as resizeImage() starts one per call.
const DRIVER_SOURCE = `
import { Worker } from "node:worker_threads";
import { readFileSync } from "node:fs";

const [workerFile] = process.argv.slice(2);
const { fixtures, timeoutMs, responseType } = JSON.parse(readFileSync(0, "utf8"));

function ask(png) {
  return new Promise((resolve) => {
    const worker = new Worker(workerFile);
    const done = (outcome) => {
      clearTimeout(timer);
      void worker.terminate().catch(() => undefined);
      resolve(outcome);
    };
    const timer = setTimeout(() => done({ kind: "timeout" }), timeoutMs);
    worker.once("error", (error) => done({ kind: "error", message: String(error && error.message ? error.message : error) }));
    worker.once("exit", (code) => done({ kind: "exit", code }));
    worker.on("message", (message) => {
      if (!message || message.type !== responseType) return;
      if ("error" in message) done({ kind: "error", message: String(message.error) });
      else done({ kind: "result", result: message.result });
    });
    const bytes = new Uint8Array(Buffer.from(png, "base64"));
    worker.postMessage({ inputBytes: bytes, mimeType: "image/png" }, [bytes.buffer]);
  });
}

const outcomes = [];
for (const fixture of fixtures) outcomes.push({ name: fixture.name, outcome: await ask(fixture.png) });
process.stdout.write(JSON.stringify(outcomes), () => process.exit(0));
`;

/** The reason an outcome is not the answer a working worker gives, or undefined. */
function describeFailure(outcome, expect) {
  switch (outcome.kind) {
    case "timeout":
      return "no answer before the time limit";
    case "exit":
      return `the worker exited with code ${outcome.code} without answering`;
    case "error":
      return `the worker failed: ${outcome.message}`;
    default:
      break;
  }
  const result = outcome.result;
  if (result === null || result === undefined) {
    return "answered null (the worker could not load Photon, so the host would omit every image)";
  }
  if (result.wasResized !== expect.wasResized || result.width !== expect.width) {
    return `answered wasResized=${result.wasResized} width=${result.width}, expected wasResized=${expect.wasResized} width=${expect.width}`;
  }
  return undefined;
}

/**
 * Sends the fixtures to `<root>/dist/image-resize-worker.js` of an extension-shaped directory and
 * returns one `{ name, failure }` per fixture (`failure` undefined when the answer is right).
 * Throws when the child process cannot run or does not finish.
 */
function runImageResizeSmoke(workerFile, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const driverRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pi-image-smoke-driver-"));
  try {
    const driverPath = path.join(driverRoot, "image-resize-driver.mjs");
    fs.writeFileSync(driverPath, DRIVER_SOURCE);
    const proc = spawnSync(process.execPath, [driverPath, workerFile], {
      encoding: "utf8",
      input: JSON.stringify({
        fixtures: FIXTURES.map(({ name, png }) => ({ name, png: png.toString("base64") })),
        timeoutMs,
        responseType: RESPONSE_TYPE,
      }),
      timeout: timeoutMs * FIXTURES.length + PARENT_GRACE_MS,
    });
    if (proc.error || proc.status !== 0 || !proc.stdout) {
      throw new Error(
        `[image-resize-smoke] driver did not finish (status ${proc.status}, ${proc.error ? proc.error.message : "no error"}):\n${proc.stderr}`,
      );
    }
    const outcomes = JSON.parse(proc.stdout);
    return FIXTURES.map(({ name, expect }) => {
      const found = outcomes.find((o) => o.name === name);
      return {
        name,
        failure: found
          ? describeFailure(found.outcome, expect)
          : "the driver reported no outcome for this image",
      };
    });
  } finally {
    fs.rmSync(driverRoot, { recursive: true, force: true });
  }
}

/**
 * Copies `<distDir>/image-resize-worker.js` and `<distDir>/photon_rs_bg.wasm` into a temp
 * directory laid out like the installed extension (`package.json` at the root, the two files in
 * `dist/`), runs the smoke there and throws when any image is not resized as expected.
 * `packageJson` is the extension's package.json (the worker is ESM because of its "type").
 */
function assertImageResizeWorker(distDir, packageJson, options = {}) {
  const files = ["image-resize-worker.js", "photon_rs_bg.wasm"];
  for (const file of files) {
    if (!fs.existsSync(path.join(distDir, file))) {
      throw new Error(
        `[image-resize-smoke] ${path.join(distDir, file)} not found. Run the build first.`,
      );
    }
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-image-smoke-"));
  try {
    fs.mkdirSync(path.join(root, "dist"));
    fs.copyFileSync(packageJson, path.join(root, "package.json"));
    for (const file of files)
      fs.copyFileSync(path.join(distDir, file), path.join(root, "dist", file));
    const results = runImageResizeSmoke(path.join(root, "dist", "image-resize-worker.js"), options);
    const failed = results.filter((r) => r.failure);
    if (failed.length > 0) {
      throw new Error(
        "[image-resize-smoke] the packaged image resize worker does not resize images, so the " +
          "host would report every image as omitted:\n" +
          failed.map((r) => `  - ${r.name} PNG: ${r.failure}`).join("\n"),
      );
    }
    return results.map((r) => r.name);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

module.exports = {
  assertImageResizeWorker,
  runImageResizeSmoke,
  solidPng,
  FIXTURES,
  RESPONSE_TYPE,
};
