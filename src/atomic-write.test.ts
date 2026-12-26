import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    writeFileSync: vi.fn(actual.writeFileSync),
    renameSync: vi.fn(actual.renameSync),
    unlinkSync: vi.fn(actual.unlinkSync),
  };
});

import * as nodeFs from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import { writeFileAtomic } from "./atomic-write.ts";

let tmpDir: string;
beforeEach(() => {
  tmpDir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "pi-atomic-write-test-"));
});
afterEach(() => {
  vi.clearAllMocks();
  nodeFs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("writeFileAtomic", () => {
  it("writes content to the target path (happy path)", () => {
    const targetPath = nodePath.join(tmpDir, "out.txt");
    writeFileAtomic(targetPath, "hello atomic\n");
    expect(nodeFs.existsSync(targetPath)).toBe(true);
    expect(nodeFs.readFileSync(targetPath, "utf-8")).toBe("hello atomic\n");
  });

  it("writes the tmp file next to the target, not under os.tmpdir() (adjacency)", () => {
    const targetPath = nodePath.join(tmpDir, "out.txt");
    writeFileAtomic(targetPath, "content");
    const tmpArg = vi.mocked(nodeFs.writeFileSync).mock.calls[0]?.[0] as string;
    expect(nodePath.dirname(tmpArg)).toBe(nodePath.dirname(targetPath));
    expect(tmpArg.startsWith(`${targetPath}.`)).toBe(true);
  });

  it("unlinks the tmp file and rethrows on rename failure", () => {
    const targetPath = nodePath.join(tmpDir, "out.txt");
    vi.mocked(nodeFs.renameSync).mockImplementationOnce(() => {
      throw new Error("EXDEV");
    });
    expect(() => writeFileAtomic(targetPath, "content")).toThrow("EXDEV");
    expect(nodeFs.unlinkSync).toHaveBeenCalledWith(`${targetPath}.${process.pid}.tmp`);
  });
});
