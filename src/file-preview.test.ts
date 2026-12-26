import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  BINARY_SNIFF_BYTES,
  FILE_PREVIEW_LIMIT_BYTES,
  filePreviewAlsoText,
  isInsideRoot,
  readFilePreview,
} from "./file-preview.ts";

let base: string;
let root: string;
let otherRoot: string;
let outside: string;

const links: string[] = [];

function write(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-file-preview-")));
  root = path.join(base, "Work");
  otherRoot = path.join(base, "Other");
  outside = path.join(base, "outside");

  write(path.join(root, "src", "a.txt"), "alpha\nbeta\n");
  write(path.join(root, "src", "日本語.txt"), "こんにちは\n");
  write(path.join(root, "same.txt"), "from the first root");
  write(path.join(root, "lib", "twin.txt"), "twin in lib");
  write(path.join(root, "src", "twin.txt"), "twin in src");
  write(path.join(otherRoot, "same.txt"), "from the other root");
  write(path.join(otherRoot, "only-other.txt"), "only in the other root");
  fs.mkdirSync(path.join(root, "empty-dir"), { recursive: true });
  write(path.join(root, "empty.txt"), "");
  write(path.join(outside, "secret.txt"), "outside secret");
  write(path.join(otherRoot, "j", "f.txt"), "real file of the other root");
  write(path.join(outside, "f.txt"), "file behind the link");

  const toOutside = path.join(root, "link-out");
  fs.symlinkSync(outside, toOutside, "junction");
  links.push(toOutside);
  const toInside = path.join(root, "link-in");
  fs.symlinkSync(path.join(root, "src"), toInside, "junction");
  links.push(toInside);
  const firstRootLink = path.join(root, "j");
  fs.symlinkSync(outside, firstRootLink, "junction");
  links.push(firstRootLink);
});

afterAll(() => {
  for (const link of links) {
    try {
      fs.unlinkSync(link);
    } catch {
      fs.rmdirSync(link);
    }
  }
  fs.rmSync(base, { recursive: true, force: true });
});

describe("isInsideRoot", () => {
  const rootPath = path.join(path.parse(process.cwd()).root, "w", "Work");

  it("holds for a path under the root and not for the root itself", () => {
    expect(isInsideRoot(rootPath, path.join(rootPath, "src", "a.ts"), "linux")).toBe(true);
    expect(isInsideRoot(rootPath, rootPath, "linux")).toBe(false);
  });

  it("does not take a sibling that starts with the name of the root for a path inside it", () => {
    expect(isInsideRoot(rootPath, path.join(`${rootPath}-evil`, "a.ts"), "linux")).toBe(false);
    expect(isInsideRoot(rootPath, path.join(`${rootPath}-evil`, "a.ts"), "win32")).toBe(false);
  });

  it("takes a root written with a trailing separator for the same root", () => {
    expect(isInsideRoot(rootPath + path.sep, path.join(rootPath, "a.ts"), "linux")).toBe(true);
  });

  it("ignores the case of a path on win32 only", () => {
    const upper = path.join(path.dirname(rootPath), "WORK", "src", "a.ts");

    expect(isInsideRoot(rootPath, upper, "win32")).toBe(true);
    expect(isInsideRoot(rootPath, upper, "linux")).toBe(false);
    expect(isInsideRoot(rootPath, upper, "darwin")).toBe(false);
  });
});

describe("filePreviewAlsoText", () => {
  it("names the file shown and lists the others", () => {
    expect(
      filePreviewAlsoText("lib/a.txt", { paths: ["src/a.txt", "b/a.txt"], truncated: false }),
    ).toBe("Showing lib/a.txt. Other files with this name: src/a.txt, b/a.txt.");
  });

  it("says the first 50 are not all there is when the search was cut off", () => {
    expect(filePreviewAlsoText("lib/a.txt", { paths: ["src/a.txt"], truncated: true })).toBe(
      "Showing lib/a.txt. More than 50 files have this name, so it may not be the one meant. Other files with this name: src/a.txt.",
    );
  });

  it("has no list when the search was cut off and nothing else is left", () => {
    expect(filePreviewAlsoText("lib/a.txt", { paths: [], truncated: true })).toBe(
      "Showing lib/a.txt. More than 50 files have this name, so it may not be the one meant.",
    );
  });
});

describe("readFilePreview", () => {
  it("reads a file by a path relative to the root, and says the path from the root", async () => {
    const result = await readFilePreview("src/a.txt", [root]);

    expect(result).toEqual({
      kind: "file",
      path: "src/a.txt",
      text: "alpha\nbeta\n",
      truncated: false,
    });
  });

  it("reads a file by its absolute path when it lies in the root", async () => {
    const result = await readFilePreview(path.join(root, "src", "a.txt"), [root]);

    expect(result).toMatchObject({ kind: "file", path: "src/a.txt", text: "alpha\nbeta\n" });
  });

  it("decodes UTF-8", async () => {
    const result = await readFilePreview("src/日本語.txt", [root]);

    expect(result).toMatchObject({ kind: "file", text: "こんにちは\n" });
  });

  it("reads an empty file as an empty text", async () => {
    const result = await readFilePreview("empty.txt", [root]);

    expect(result).toEqual({ kind: "file", path: "empty.txt", text: "", truncated: false });
  });

  it("takes the file from the first root that has it", async () => {
    const first = await readFilePreview("same.txt", [root, otherRoot]);
    const reversed = await readFilePreview("same.txt", [otherRoot, root]);
    const later = await readFilePreview("only-other.txt", [root, otherRoot]);

    expect(first).toMatchObject({ kind: "file", text: "from the first root" });
    expect(reversed).toMatchObject({ kind: "file", text: "from the other root" });
    expect(later).toMatchObject({ kind: "file", text: "only in the other root" });
  });

  it("refuses a path that leaves the root with .., and reads one that stays", async () => {
    const stays = await readFilePreview("src/../src/a.txt", [root]);
    const leaves = await readFilePreview("../outside/secret.txt", [root]);

    expect(stays).toMatchObject({ kind: "file", text: "alpha\nbeta\n" });
    expect(leaves).toEqual({ kind: "refused", reason: "not-found" });
  });

  it("refuses an absolute path outside the roots, and does not look for its name", async () => {
    const search = vi.fn(async (_root: string, _glob: string, _limit: number) => [
      path.join(root, "src", "a.txt"),
    ]);

    const absolute = await readFilePreview(path.join(outside, "secret.txt"), [root], { search });

    expect(absolute).toEqual({
      kind: "refused",
      reason: process.platform === "win32" ? "outside" : "not-found",
    });
    if (process.platform === "win32") {
      expect(search).not.toHaveBeenCalled();
    } else {
      expect(search).toHaveBeenCalledTimes(1);
      expect(search.mock.calls[0]![1]).toMatch(/outside\/secret\.txt$/);
      expect(search.mock.calls[0]![1]).not.toBe("**/secret.txt");
    }
  });

  it("refuses a directory and a file that does not exist, each for its own reason", async () => {
    expect(await readFilePreview("empty-dir", [root])).toEqual({
      kind: "refused",
      reason: "directory",
    });
    expect(await readFilePreview("src", [root])).toEqual({ kind: "refused", reason: "directory" });
    expect(await readFilePreview("src/none.txt", [root])).toEqual({
      kind: "refused",
      reason: "not-found",
    });
  });

  it("refuses a path through a link that leads out of the root, and reads one through a link that stays inside", async () => {
    const inside = await readFilePreview("link-in/a.txt", [root]);
    const leaves = await readFilePreview("link-out/secret.txt", [root]);

    expect(inside).toMatchObject({ kind: "file", text: "alpha\nbeta\n" });
    expect(leaves).toEqual({ kind: "refused", reason: "outside" });
  });

  it("does not fall through to another root when a link out of the first root is refused", async () => {
    const result = await readFilePreview("j/f.txt", [root, otherRoot]);
    const direct = await readFilePreview("j/f.txt", [otherRoot]);

    expect(result).toEqual({ kind: "refused", reason: "outside" });
    expect(direct).toMatchObject({ kind: "file", text: "real file of the other root" });
  });

  it.each([
    ["a number", 7],
    ["undefined", undefined],
    ["an empty string", ""],
    ["a string with a NUL", "src/a.txt\0"],
    ["a very long string", "a".repeat(5000)],
  ])("refuses %s as a path", async (_name, candidate) => {
    expect(await readFilePreview(candidate, [root])).toEqual({
      kind: "refused",
      reason: "invalid",
    });
    expect(await readFilePreview("src/a.txt", [root])).toMatchObject({ kind: "file" });
  });

  it("cuts a file larger than 512 KiB and says so", async () => {
    write(path.join(base, "big", "big.txt"), "x".repeat(FILE_PREVIEW_LIMIT_BYTES + 100));

    const result = await readFilePreview("big.txt", [path.join(base, "big")]);

    expect(result).toMatchObject({ kind: "file", truncated: true });
    expect((result as { text: string }).text).toBe("x".repeat(FILE_PREVIEW_LIMIT_BYTES));
  });

  it("takes a file of exactly 512 KiB whole, and one byte more as cut", async () => {
    const dir = path.join(base, "edge");
    write(path.join(dir, "exact.txt"), "y".repeat(FILE_PREVIEW_LIMIT_BYTES));
    write(path.join(dir, "over.txt"), "y".repeat(FILE_PREVIEW_LIMIT_BYTES + 1));

    const exact = await readFilePreview("exact.txt", [dir]);
    const over = await readFilePreview("over.txt", [dir]);

    expect(exact).toMatchObject({ kind: "file", truncated: false });
    expect((exact as { text: string }).text).toHaveLength(FILE_PREVIEW_LIMIT_BYTES);
    expect(over).toMatchObject({ kind: "file", truncated: true });
    expect((over as { text: string }).text).toHaveLength(FILE_PREVIEW_LIMIT_BYTES);
  });

  it("cuts at the start of a character, not inside one", async () => {
    const chars = Math.floor(FILE_PREVIEW_LIMIT_BYTES / 3) + 1;
    expect(chars * 3).toBeGreaterThan(FILE_PREVIEW_LIMIT_BYTES);
    expect(FILE_PREVIEW_LIMIT_BYTES % 3).not.toBe(0);
    write(path.join(base, "wide", "wide.txt"), "あ".repeat(chars));

    const result = await readFilePreview("wide.txt", [path.join(base, "wide")]);

    expect(result).toMatchObject({ kind: "file", truncated: true });
    const text = (result as { text: string }).text;
    expect(text).not.toContain("�");
    expect(text).toBe("あ".repeat(Math.floor(FILE_PREVIEW_LIMIT_BYTES / 3)));
  });

  it("refuses a file with a NUL among its first 8 KiB as binary, and reads one whose NUL comes later", async () => {
    const dir = path.join(base, "bin");
    const early = Buffer.alloc(100, 0x61);
    early[50] = 0;
    write(path.join(dir, "early.bin"), early);
    const edge = Buffer.alloc(BINARY_SNIFF_BYTES + 10, 0x61);
    edge[BINARY_SNIFF_BYTES - 1] = 0;
    write(path.join(dir, "edge.bin"), edge);
    const late = Buffer.alloc(BINARY_SNIFF_BYTES + 10, 0x61);
    late[BINARY_SNIFF_BYTES] = 0;
    write(path.join(dir, "late.txt"), late);

    expect(await readFilePreview("early.bin", [dir])).toEqual({
      kind: "refused",
      reason: "binary",
    });
    expect(await readFilePreview("edge.bin", [dir])).toEqual({
      kind: "refused",
      reason: "binary",
    });
    expect(await readFilePreview("late.txt", [dir])).toMatchObject({
      kind: "file",
      truncated: false,
    });
  });

  it("compares the real paths with the case of the platform it runs on", async () => {
    const realRoot = await fs.promises.realpath(root);
    const realpath = async (p: string): Promise<string> =>
      p === root ? realRoot.toUpperCase() : fs.promises.realpath(p);

    const onWindows = await readFilePreview("src/a.txt", [root], { platform: "win32", realpath });
    const onLinux = await readFilePreview("src/a.txt", [root], { platform: "linux", realpath });
    const onMac = await readFilePreview("src/a.txt", [root], { platform: "darwin", realpath });

    expect(onWindows).toMatchObject({ kind: "file", text: "alpha\nbeta\n" });
    expect(onLinux).toEqual({ kind: "refused", reason: "outside" });
    expect(onMac).toEqual({ kind: "refused", reason: "outside" });
  });

  it("reads the platform it runs on when none is given", async () => {
    const realRoot = await fs.promises.realpath(root);
    const realpath = async (p: string): Promise<string> =>
      p === root ? realRoot.toUpperCase() : fs.promises.realpath(p);

    const result = await readFilePreview("src/a.txt", [root], { realpath });

    expect(result.kind).toBe(process.platform === "win32" ? "file" : "refused");
  });

  describe("a bare name", () => {
    let twinsInLib: string;
    let twinsInSrc: string;

    beforeAll(() => {
      twinsInLib = path.join(root, "lib", "twin.txt");
      twinsInSrc = path.join(root, "src", "twin.txt");
    });

    it("is not looked for when there is no search, as before", async () => {
      expect(await readFilePreview("a.txt", [root])).toEqual({
        kind: "refused",
        reason: "not-found",
      });
    });

    it("is read when one file under a root has it, and its path from the root is said", async () => {
      const search = vi.fn(async () => [path.join(root, "src", "a.txt")]);

      const result = await readFilePreview("a.txt", [root], { search });

      expect(result).toEqual({
        kind: "file",
        path: "src/a.txt",
        text: "alpha\nbeta\n",
        truncated: false,
      });
      expect(search).toHaveBeenCalledWith(root, "**/a.txt", 51);
    });

    it("is refused as not found when nothing has it", async () => {
      const result = await readFilePreview("Node.js", [root], { search: async () => [] });

      expect(result).toEqual({ kind: "refused", reason: "not-found" });
    });

    it("gives the first of several files and lists the others", async () => {
      const search = async () => [twinsInSrc, twinsInLib];

      const result = await readFilePreview("twin.txt", [root], { search });

      expect(result).toEqual({
        kind: "file",
        path: "lib/twin.txt",
        text: "twin in lib",
        truncated: false,
        also: { paths: ["src/twin.txt"], truncated: false },
      });
    });

    it("goes on to the next file when the first one's real path has left its root", async () => {
      const calls = new Map<string, number>();
      const realpath = async (p: string): Promise<string> => {
        const count = (calls.get(p) ?? 0) + 1;
        calls.set(p, count);
        return p === twinsInLib && count > 1 ? path.join(outside, "twin.txt") : p;
      };
      const search = async () => [twinsInLib, twinsInSrc];

      const result = await readFilePreview("twin.txt", [root], { search, realpath });

      expect(calls.get(twinsInLib)).toBe(2);
      expect(result).toEqual({
        kind: "file",
        path: "src/twin.txt",
        text: "twin in src",
        truncated: false,
      });
    });

    it("is refused as outside when every file has left its root", async () => {
      const seen = new Set<string>();
      const realpath = async (p: string): Promise<string> => {
        if (p === root) return p;
        if (!seen.has(p)) {
          seen.add(p);
          return p;
        }
        return path.join(outside, "twin.txt");
      };
      const search = async () => [twinsInLib, twinsInSrc];

      const result = await readFilePreview("twin.txt", [root], { search, realpath });

      expect(result).toEqual({ kind: "refused", reason: "outside" });
    });

    it("does not move on to the next file when the first is binary", async () => {
      const dir = path.join(base, "binfirst");
      write(path.join(dir, "a", "dup.bin"), Buffer.from([0x61, 0x00, 0x62]));
      write(path.join(dir, "b", "dup.bin"), "text");
      const search = async () => [path.join(dir, "b", "dup.bin"), path.join(dir, "a", "dup.bin")];

      const result = await readFilePreview("dup.bin", [dir], { search });

      expect(result).toEqual({ kind: "refused", reason: "binary" });
    });

    it("gives the first file and says there are more when the search was cut off", async () => {
      const strangers = Array.from({ length: 50 }, (_, i) =>
        path.join(root, `x${String(i).padStart(2, "0")}`, "twin.txt"),
      );
      const search = vi.fn(async () => [twinsInLib, ...strangers]);
      const realpath = async (p: string): Promise<string> => p;

      const result = await readFilePreview("twin.txt", [root], { search, realpath });

      expect(search).toHaveBeenCalledWith(root, "**/twin.txt", 51);
      expect(result).toMatchObject({ kind: "file", path: "lib/twin.txt", text: "twin in lib" });
      const also = (result as { also: { paths: string[]; truncated: boolean } }).also;
      expect(also.truncated).toBe(true);
      expect(also.paths).toHaveLength(49);
      expect(also.paths[0]).toBe("x00/twin.txt");
    });

    it("is refused as too many when the search was cut off and none of what it returned is that file", async () => {
      const search = async () =>
        Array.from({ length: 51 }, (_, i) => path.join(root, `x${i}`, "other.txt"));

      const result = await readFilePreview("twin.txt", [root], { search });

      expect(result).toEqual({ kind: "refused", reason: "too-many" });
    });

    it("is not looked for when the path exists as it stands", async () => {
      const search = vi.fn(async () => [twinsInSrc]);

      const result = await readFilePreview("lib/twin.txt", [root], { search });

      expect(result).toMatchObject({ kind: "file", path: "lib/twin.txt" });
      expect(result).not.toHaveProperty("also");
      expect(search).not.toHaveBeenCalled();
    });
  });

  it("refuses a file whose real path cannot be found", async () => {
    const realpath = async (): Promise<string> => {
      throw new Error("gone");
    };

    expect(await readFilePreview("src/a.txt", [root], { realpath })).toEqual({
      kind: "refused",
      reason: "unreadable",
    });
  });
});
