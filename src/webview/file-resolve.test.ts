import { describe, expect, it } from "vitest";
import * as path from "node:path";
import { resolveWorkspacePath } from "./file-resolve.ts";

const ROOT_A = path.resolve("/workspace/project-a");
const ROOT_B = path.resolve("/workspace/project-b");

function existsSetOf(paths: string[]): (p: string) => boolean {
  const set = new Set(paths.map((p) => path.resolve(p)));
  return (p) => set.has(path.resolve(p));
}

describe("resolveWorkspacePath", () => {
  it("resolves a relative path under the first root that has it", () => {
    const exists = existsSetOf([path.join(ROOT_A, "src/foo.ts")]);
    const r = resolveWorkspacePath("src/foo.ts", [ROOT_A, ROOT_B], exists);
    expect(r).toBe(path.join(ROOT_A, "src/foo.ts"));
  });

  it("falls through to the second root when the first doesn't have it", () => {
    const exists = existsSetOf([path.join(ROOT_B, "src/foo.ts")]);
    const r = resolveWorkspacePath("src/foo.ts", [ROOT_A, ROOT_B], exists);
    expect(r).toBe(path.join(ROOT_B, "src/foo.ts"));
  });

  it("returns undefined when no root has the file (safe no-op)", () => {
    const exists = existsSetOf([]);
    const r = resolveWorkspacePath("src/foo.ts", [ROOT_A, ROOT_B], exists);
    expect(r).toBeUndefined();
  });

  it("rejects a path that escapes the root via ../ traversal", () => {
    const outside = path.resolve("/etc/passwd");
    const exists = existsSetOf([outside]);
    const r = resolveWorkspacePath("../../../../etc/passwd", [ROOT_A], exists);
    expect(r).toBeUndefined();
  });

  it("rejects a root-relative absolute path landing outside every root", () => {
    const exists = existsSetOf([path.resolve("/etc/passwd")]);
    const r = resolveWorkspacePath("/etc/passwd", [ROOT_A, ROOT_B], exists);
    expect(r).toBeUndefined();
  });

  it("accepts an absolute path that happens to live inside a root", () => {
    const absInRoot = path.join(ROOT_A, "src/foo.ts");
    const exists = existsSetOf([absInRoot]);
    const r = resolveWorkspacePath(absInRoot, [ROOT_A, ROOT_B], exists);
    expect(r).toBe(absInRoot);
  });

  it("de-prioritizes a root that has a same-name file: first match wins", () => {
    const exists = existsSetOf([path.join(ROOT_A, "src/foo.ts"), path.join(ROOT_B, "src/foo.ts")]);
    const r = resolveWorkspacePath("src/foo.ts", [ROOT_A, ROOT_B], exists);
    expect(r).toBe(path.join(ROOT_A, "src/foo.ts"));
  });
});
