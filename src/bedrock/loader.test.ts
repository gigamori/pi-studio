import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setBedrockProviderLoader = vi.fn();
vi.mock("@earendil-works/pi-ai/compat", () => ({ setBedrockProviderLoader }));

const { BEDROCK_BUNDLE_FILE, loadBundledBedrock, registerBundledBedrockProvider } =
  await import("./loader.ts");

describe("bundled Bedrock loader", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bedrock-loader-"));
    setBedrockProviderLoader.mockClear();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const writeBundle = (source: string) => writeFileSync(join(dir, BEDROCK_BUNDLE_FILE), source);

  it("returns the module bedrock.cjs exports", () => {
    writeBundle(
      "module.exports = { bedrockProviderModule: { stream: () => 's', streamSimple: () => 'ss' } };",
    );
    const module = loadBundledBedrock(dir);
    expect([typeof module.stream, typeof module.streamSimple]).toEqual(["function", "function"]);
  });

  it("fails naming the file when bedrock.cjs is missing", () => {
    expect(() => loadBundledBedrock(dir)).toThrow(BEDROCK_BUNDLE_FILE);
  });

  it("fails when bedrock.cjs exports no Bedrock module", () => {
    writeBundle("module.exports = {};");
    expect(() => loadBundledBedrock(dir)).toThrow("does not export bedrockProviderModule");
  });

  it("registers a loader that reads bedrock.cjs only when pi-ai calls it", async () => {
    registerBundledBedrockProvider(dir);
    expect(setBedrockProviderLoader).toHaveBeenCalledTimes(1);
    const loader = setBedrockProviderLoader.mock.calls[0]?.[0] as () => Promise<unknown>;

    await expect(loader(), "nothing is read at registration").rejects.toThrow(BEDROCK_BUNDLE_FILE);

    writeBundle("module.exports = { bedrockProviderModule: { stream() {}, streamSimple() {} } };");
    await expect(loader()).resolves.toHaveProperty("streamSimple");
  });
});
