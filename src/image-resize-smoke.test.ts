import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const { assertImageResizeWorker, runImageResizeSmoke, solidPng, RESPONSE_TYPE } = createRequire(
  import.meta.url,
)("../scripts/image-resize-smoke.cjs") as {
  assertImageResizeWorker: (distDir: string, packageJson: string, options?: object) => string[];
  runImageResizeSmoke: (
    workerFile: string,
    options?: { timeoutMs?: number },
  ) => Array<{ name: string; failure: string | undefined }>;
  solidPng: (width: number, height: number) => Buffer;
  RESPONSE_TYPE: string;
};

const respond = (body: string) =>
  [
    'import { parentPort } from "node:worker_threads";',
    `const type = ${JSON.stringify(RESPONSE_TYPE)};`,
    'parentPort.once("message", (message) => {',
    body,
    "});",
  ].join("\n");

const WIDTH_FROM_PNG = "const width = Buffer.from(message.inputBytes).readUInt32BE(16);";

const WORKERS = {
  resizing: respond(
    [
      WIDTH_FROM_PNG,
      "const resized = width > 2000;",
      "parentPort.postMessage({ type, result: { width: resized ? 2000 : width, height: 1, originalWidth: width, originalHeight: 1, wasResized: resized, mimeType: 'image/png', data: '' } });",
    ].join("\n"),
  ),
  resizingAfterUnrelatedMessage: respond(
    [
      WIDTH_FROM_PNG,
      "parentPort.postMessage({ 'watch:require': ['x'] });",
      "const resized = width > 2000;",
      "parentPort.postMessage({ type, result: { width: resized ? 2000 : width, wasResized: resized } });",
    ].join("\n"),
  ),
  answersNull: respond("parentPort.postMessage({ type, result: null });"),
  answersError: respond("parentPort.postMessage({ type, error: 'photon failed to start' });"),
  doesNotResize: respond(
    [
      WIDTH_FROM_PNG,
      "parentPort.postMessage({ type, result: { width, wasResized: false } });",
    ].join("\n"),
  ),
  neverAnswers: respond("setInterval(() => undefined, 1000);"),
  crashesOnLoad: 'throw new Error("cannot load");',
} as const;

describe("image resize worker smoke", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  function workerFile(source: string): string {
    const root = mkdtempSync(join(tmpdir(), "image-resize-smoke-"));
    roots.push(root);
    const file = join(root, "worker.mjs");
    writeFileSync(file, source);
    return file;
  }

  const outcome = (source: string, timeoutMs = 20_000) =>
    Object.fromEntries(
      runImageResizeSmoke(workerFile(source), { timeoutMs }).map((r) => [r.name, r.failure]),
    );

  it("builds PNGs of the sizes it claims", () => {
    const widths = [solidPng(4, 4), solidPng(2400, 120)].map((png) => png.readUInt32BE(16));
    expect(widths).toEqual([4, 2400]);
  });

  it("accepts a worker that leaves the small image and resizes the large one to 2000 wide", () => {
    expect(outcome(WORKERS.resizing)).toEqual({ "4x4": undefined, "2400x120": undefined });
  });

  it("takes only the worker's tagged reply for the answer", () => {
    expect(outcome(WORKERS.resizingAfterUnrelatedMessage)).toEqual({
      "4x4": undefined,
      "2400x120": undefined,
    });
  });

  it("rejects a worker that answers null, which is how a worker without Photon fails", () => {
    const failures = outcome(WORKERS.answersNull);
    expect(
      failures,
      "coding-agent reports the image as omitted on null and raises no error",
    ).toEqual({
      "4x4": expect.stringContaining("answered null"),
      "2400x120": expect.stringContaining("answered null"),
    });
  });

  it("rejects a worker that answers with an error", () => {
    expect(outcome(WORKERS.answersError)["4x4"]).toContain("photon failed to start");
  });

  it("rejects a worker that does not resize the large image", () => {
    expect(outcome(WORKERS.doesNotResize)).toEqual({
      "4x4": undefined,
      "2400x120": expect.stringContaining("expected wasResized=true width=2000"),
    });
  });

  it("rejects a worker that never answers instead of waiting for it", () => {
    expect(outcome(WORKERS.neverAnswers, 400)).toEqual({
      "4x4": expect.stringContaining("no answer"),
      "2400x120": expect.stringContaining("no answer"),
    });
  });

  it("rejects a worker that fails to load", () => {
    expect(outcome(WORKERS.crashesOnLoad)["4x4"]).toContain("cannot load");
  });
});

describe("assertImageResizeWorker", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  function distWith(worker: string | undefined, wasm: boolean): { dist: string; pkg: string } {
    const root = mkdtempSync(join(tmpdir(), "image-resize-smoke-"));
    roots.push(root);
    const dist = join(root, "dist");
    mkdirSync(dist);
    if (worker !== undefined) writeFileSync(join(dist, "image-resize-worker.js"), worker);
    if (wasm) writeFileSync(join(dist, "photon_rs_bg.wasm"), "");
    const pkg = join(root, "package.json");
    writeFileSync(pkg, '{"type":"module"}');
    return { dist, pkg };
  }

  it("runs the worker from a copy laid out like the installed extension", () => {
    const { dist, pkg } = distWith(WORKERS.resizing, true);
    expect(assertImageResizeWorker(dist, pkg)).toEqual(["4x4", "2400x120"]);
  });

  it("throws, naming each image that failed, when the worker answers null", () => {
    const { dist, pkg } = distWith(WORKERS.answersNull, true);
    expect(() => assertImageResizeWorker(dist, pkg)).toThrow(
      /4x4 PNG: answered null[\s\S]*2400x120 PNG: answered null/,
    );
  });

  it.each([
    ["the worker", undefined, true, "image-resize-worker.js"],
    ["the wasm", WORKERS.resizing, false, "photon_rs_bg.wasm"],
  ])("throws when %s is not in dist", (_label, worker, wasm, missing) => {
    const { dist, pkg } = distWith(worker, wasm);
    expect(() => assertImageResizeWorker(dist, pkg)).toThrow(`${join(dist, missing)} not found`);
  });

  it("runs from the package step", () => {
    const copyVendor = readFileSync(
      join(import.meta.dirname, "..", "scripts", "copy-vendor.cjs"),
      "utf8",
    );
    expect(
      copyVendor,
      "a worker that answers null packages and loads; only an image the model reads is omitted",
    ).toContain("assertImageResizeWorker(");
  });
});
