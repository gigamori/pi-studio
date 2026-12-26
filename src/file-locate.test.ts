import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { LOCATE_LIMIT, linkRoots, locateFile, type LocateEnv } from "./file-locate.ts";
import { resolveWorkspacePath } from "./webview/file-resolve.ts";

const ROOT_A = path.resolve("/workspace/project-a");
const ROOT_B = path.resolve("/workspace/project-b");
const OUTSIDE = path.resolve("/workspace/outside");
const HOME = path.resolve("/home/user");
const onWindows = process.platform === "win32";

const at = (root: string, relative: string) => path.join(root, relative);

interface Setup {
  files: string[];
  links?: Record<string, string>;
  platform?: NodeJS.Platform;
  homedir?: string;
  search?: (root: string, glob: string, limit: number) => string[];
}

function setup(s: Setup) {
  const platform = s.platform ?? process.platform;
  const key = (p: string) => {
    const resolved = path.resolve(p);
    return platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const fileKeys = new Set(s.files.map(key));
  const links = Object.entries(s.links ?? {});
  const isFile = (p: string) => fileKeys.has(key(p));
  const search = vi.fn(async (root: string, glob: string, limit: number) => {
    if (s.search) return s.search(root, glob, limit);
    const name = glob.slice(3);
    const base = key(root) + path.sep;
    return s.files
      .filter((f) => {
        if (!key(f).startsWith(base)) return false;
        const relative = path.relative(root, f).split(path.sep).join("/");
        return relative === name || relative.endsWith(`/${name}`);
      })
      .slice(0, limit);
  });
  const env: LocateEnv = {
    search,
    platform,
    homedir: () => s.homedir ?? HOME,
    isFile,
    isDirectory: (p) => {
      const prefix = key(p) + path.sep;
      return [...fileKeys].some((f) => f.startsWith(prefix));
    },
    realpath: async (p) => {
      const resolved = path.resolve(p);
      for (const [from, to] of links) {
        const f = key(from);
        const k = key(resolved);
        if (k === f || k.startsWith(f + path.sep))
          return path.join(to, resolved.slice(from.length));
      }
      return resolved;
    },
  };
  return { env, search, isFile };
}

describe("linkRoots", () => {
  it("puts the bound worktree first and each root once", () => {
    expect(linkRoots("B", "R", ["R", "F"])).toEqual(["B", "R", "F"]);
    expect(linkRoots(undefined, "R", ["R", "F"])).toEqual(["R", "F"]);
  });

  it("makes locateFile try the bound worktree, then the primary root, then search by name", async () => {
    const bound = at(ROOT_B, "wt");
    const same = "src/same.ts";
    const both = setup({ files: [at(bound, same), at(ROOT_A, same), at(ROOT_A, "only-r.ts")] });
    expect(await locateFile(same, linkRoots(bound, ROOT_A, []), both.env)).toMatchObject({
      kind: "found",
      byName: false,
      path: at(bound, same),
    });
    expect(await locateFile("only-r.ts", linkRoots(bound, ROOT_A, []), both.env)).toMatchObject({
      kind: "found",
      byName: false,
      path: at(ROOT_A, "only-r.ts"),
    });
    expect(await locateFile(same, linkRoots(undefined, ROOT_A, []), both.env)).toMatchObject({
      path: at(ROOT_A, same),
    });

    const none = setup({ files: [], search: () => [] });
    const result = await locateFile("nothing.ts", linkRoots(bound, ROOT_A, []), none.env);
    expect(result).toEqual({ kind: "not-found" });
    expect(none.search).toHaveBeenCalled();
  });
});

describe("locateFile", () => {
  describe("a path that exists as given", () => {
    it("is found without a search", async () => {
      const { env, search } = setup({ files: [at(ROOT_A, "src/foo.ts")] });
      const result = await locateFile("src/foo.ts", [ROOT_A, ROOT_B], env);
      expect(result).toEqual({
        kind: "found",
        byName: false,
        path: at(ROOT_A, "src/foo.ts"),
        root: ROOT_A,
        relative: "src/foo.ts",
      });
      expect(search).not.toHaveBeenCalled();
    });

    it("is found under a later root when the first has none", async () => {
      const { env } = setup({ files: [at(ROOT_B, "src/foo.ts")] });
      const result = await locateFile("src/foo.ts", [ROOT_A, ROOT_B], env);
      expect(result).toMatchObject({ kind: "found", byName: false, root: ROOT_B });
    });

    it("beats a name match, even one under an earlier root", async () => {
      const { env, search } = setup({
        files: [at(ROOT_A, "deep/foo.ts"), at(ROOT_B, "foo.ts")],
      });
      const result = await locateFile("foo.ts", [ROOT_A, ROOT_B], env);
      expect(result).toMatchObject({ kind: "found", byName: false, path: at(ROOT_B, "foo.ts") });
      expect(search).not.toHaveBeenCalled();
    });

    it("is a directory when it names one", async () => {
      const { env, search } = setup({ files: [at(ROOT_A, "src/foo.ts")] });
      expect(await locateFile("src", [ROOT_A], env)).toEqual({ kind: "directory" });
      expect(search).not.toHaveBeenCalled();
    });
  });

  describe("a bare name", () => {
    it("is found when one file under a root has it, which resolveWorkspacePath does not do", async () => {
      const { env, search, isFile } = setup({ files: [at(ROOT_A, "src/deep/foo.ts")] });
      expect(resolveWorkspacePath("foo.ts", [ROOT_A], isFile)).toBeUndefined();
      const result = await locateFile("foo.ts", [ROOT_A], env);
      expect(result).toEqual({
        kind: "found",
        byName: true,
        path: at(ROOT_A, "src/deep/foo.ts"),
        root: ROOT_A,
        relative: "src/deep/foo.ts",
      });
      expect(search).toHaveBeenCalledWith(ROOT_A, "**/foo.ts", LOCATE_LIMIT + 1);
    });

    it("searches each root, and a name with a leading ./ or backslashes as a glob of /", async () => {
      const { env, search } = setup({ files: [at(ROOT_B, "deep/src/foo.ts")] });
      const dotted = await locateFile("./foo.ts", [ROOT_A, ROOT_B], env);
      expect(dotted).toMatchObject({ kind: "found", byName: true, root: ROOT_B });
      expect(search).toHaveBeenCalledWith(ROOT_A, "**/foo.ts", LOCATE_LIMIT + 1);
      expect(search).toHaveBeenCalledWith(ROOT_B, "**/foo.ts", LOCATE_LIMIT + 1);
      await locateFile("src\\foo.ts", [ROOT_A], env);
      expect(search).toHaveBeenCalledWith(ROOT_A, "**/src/foo.ts", LOCATE_LIMIT + 1);
    });

    it("is ambiguous with its files sorted by root, then depth, then name", async () => {
      const files = [
        at(ROOT_B, "z/foo.ts"),
        at(ROOT_A, "a/b/foo.ts"),
        at(ROOT_B, "lib/foo.ts"),
        at(ROOT_A, "src/foo.ts"),
      ];
      const { env } = setup({ files });
      const ab = await locateFile("foo.ts", [ROOT_A, ROOT_B], env);
      expect(ab).toMatchObject({ kind: "ambiguous", truncated: false });
      if (ab.kind !== "ambiguous") return;
      expect(ab.candidates.map((c) => c.path)).toEqual([
        at(ROOT_A, "src/foo.ts"),
        at(ROOT_A, "a/b/foo.ts"),
        at(ROOT_B, "lib/foo.ts"),
        at(ROOT_B, "z/foo.ts"),
      ]);
      const ba = await locateFile("foo.ts", [ROOT_B, ROOT_A], env);
      if (ba.kind !== "ambiguous") throw new Error("expected ambiguous");
      expect(ba.candidates.map((c) => c.root)).toEqual([ROOT_B, ROOT_B, ROOT_A, ROOT_A]);
      expect(ba.candidates[0]).toMatchObject({ relative: "lib/foo.ts" });
    });

    it("is not found when no root has it", async () => {
      const { env } = setup({ files: [at(ROOT_A, "src/bar.ts")] });
      expect(await locateFile("foo.ts", [ROOT_A, ROOT_B], env)).toEqual({ kind: "not-found" });
    });

    it("is not found when the search fails", async () => {
      const { env } = setup({
        files: [],
        search: () => {
          throw new Error("search failed");
        },
      });
      expect(await locateFile("foo.ts", [ROOT_A], env)).toEqual({ kind: "not-found" });
    });
  });

  describe("a search that was cut off", () => {
    const junk = Array.from({ length: LOCATE_LIMIT }, (_, i) => at(ROOT_A, `junk/j${i}/foo.ts`));
    const good = at(ROOT_A, "src/foo.ts");
    const late = at(ROOT_A, "lib/foo.ts");
    const links = { [at(ROOT_A, "junk")]: OUTSIDE };

    it("is ambiguous, not found, when the right file is past the limit", async () => {
      const { env, search } = setup({ files: [...junk, good, late], links });
      const result = await locateFile("foo.ts", [ROOT_A], env);
      expect(result).toEqual({
        kind: "ambiguous",
        candidates: [{ path: good, root: ROOT_A, relative: "src/foo.ts" }],
        truncated: true,
      });
      expect(search).toHaveBeenCalledWith(ROOT_A, "**/foo.ts", LOCATE_LIMIT + 1);
      const returned = await search.mock.results[0]!.value;
      expect(returned).toHaveLength(LOCATE_LIMIT + 1);
      expect(returned).not.toContain(late);
    });

    it("is found when the same files fit under the limit", async () => {
      const { env } = setup({ files: [...junk.slice(0, LOCATE_LIMIT - 1), good], links });
      const result = await locateFile("foo.ts", [ROOT_A], env);
      expect(result).toMatchObject({ kind: "found", byName: true, path: good });
    });

    it("is ambiguous with no candidates when every file listed is dropped", async () => {
      const { env } = setup({
        files: [...junk, ...junk.map((j) => j.replace("junk", "junk2"))],
        links: { ...links, [at(ROOT_A, "junk2")]: OUTSIDE },
      });
      const result = await locateFile("foo.ts", [ROOT_A], env);
      expect(result).toEqual({ kind: "ambiguous", candidates: [], truncated: true });
    });

    it("lists at most the limit when the roots together have more", async () => {
      const many = (root: string) =>
        Array.from({ length: LOCATE_LIMIT }, (_, i) => at(root, `m${i}/foo.ts`));
      const { env } = setup({ files: [...many(ROOT_A), ...many(ROOT_B)] });
      const result = await locateFile("foo.ts", [ROOT_A, ROOT_B], env);
      if (result.kind !== "ambiguous") throw new Error("expected ambiguous");
      expect(result.truncated).toBe(true);
      expect(result.candidates).toHaveLength(LOCATE_LIMIT);
      expect(new Set(result.candidates.map((c) => c.root))).toEqual(new Set([ROOT_A]));
    });
  });

  describe("a match whose real path is outside its root", () => {
    const links = { [at(ROOT_A, "link")]: OUTSIDE };

    it("is dropped before counting, so one of two left is found", async () => {
      const { env } = setup({
        files: [at(ROOT_A, "link/foo.ts"), at(ROOT_A, "src/foo.ts")],
        links,
      });
      const result = await locateFile("foo.ts", [ROOT_A], env);
      expect(result).toMatchObject({
        kind: "found",
        byName: true,
        path: at(ROOT_A, "src/foo.ts"),
      });
    });

    it("leaves nothing when every match is dropped", async () => {
      const { env } = setup({ files: [at(ROOT_A, "link/foo.ts")], links });
      expect(await locateFile("foo.ts", [ROOT_A], env)).toEqual({ kind: "not-found" });
    });

    it("counts two paths to the same real file once", async () => {
      const { env } = setup({
        files: [at(ROOT_A, "src/foo.ts"), at(ROOT_A, "alias/foo.ts")],
        links: { [at(ROOT_A, "alias")]: at(ROOT_A, "src") },
      });
      expect((await locateFile("foo.ts", [ROOT_A], env)).kind).toBe("found");
    });
  });

  describe("a path that is not looked for by name", () => {
    const files = [
      at(ROOT_A, "deep/foo.ts"),
      at(ROOT_A, "deep/foo1.ts"),
      at(ROOT_A, "deep/foo.ts.bak"),
    ];

    it("has a .. segment or a glob character", async () => {
      const { env, search } = setup({ files });
      for (const candidate of [
        "../foo.ts",
        "src/../foo.ts",
        "deep/../other/foo.ts",
        "*.ts",
        "**/foo.ts",
        "fo?.ts",
        "{foo,bar}.ts",
        "foo[1].ts",
        "foo.ts/",
      ]) {
        expect(await locateFile(candidate, [ROOT_A], env), candidate).toEqual({
          kind: "not-found",
        });
      }
      expect(search).not.toHaveBeenCalled();
    });

    it("opens a path with a .. segment that exists as given, without a search", async () => {
      const { env, search } = setup({ files });
      const result = await locateFile("deep/../deep/foo.ts", [ROOT_A], env);
      expect(result).toMatchObject({ kind: "found", byName: false, relative: "deep/foo.ts" });
      expect(search).not.toHaveBeenCalled();
    });

    it("is absolute inside a root, and nothing is there", async () => {
      const { env, search } = setup({ files: [at(ROOT_A, "deep/missing.ts")] });
      const result = await locateFile(at(ROOT_A, "src/missing.ts"), [ROOT_A], env);
      expect(result).toEqual({ kind: "not-found" });
      expect(search).not.toHaveBeenCalled();
    });
  });

  describe("a path from a drive", () => {
    const files = [at(ROOT_A, "deep/missing.ts")];

    it.runIf(onWindows)(
      "inside a root with nothing there is not found, without a search",
      async () => {
        const { env, search } = setup({ files, platform: "win32" });
        const slashed = `${ROOT_A.replace(/\\/g, "/")}/src/missing.ts`;
        expect(await locateFile(slashed, [ROOT_A], env)).toEqual({ kind: "not-found" });
        expect(await locateFile(at(ROOT_A, "src/missing.ts"), [ROOT_A], env)).toEqual({
          kind: "not-found",
        });
        expect(search).not.toHaveBeenCalled();
      },
    );

    it.runIf(onWindows)("inside a root with the file there is found as given", async () => {
      const { env, search } = setup({ files: [at(ROOT_A, "src/foo.ts")], platform: "win32" });
      const slashed = `${ROOT_A.replace(/\\/g, "/")}/src/foo.ts`;
      expect(await locateFile(slashed, [ROOT_A], env)).toMatchObject({
        kind: "found",
        byName: false,
        path: at(ROOT_A, "src/foo.ts"),
      });
      expect(search).not.toHaveBeenCalled();
    });

    it.runIf(onWindows)("outside every root is refused, without a search", async () => {
      const { env, search } = setup({
        files: [path.resolve("/elsewhere/x.md"), at(ROOT_A, "x.md")],
        platform: "win32",
      });
      const result = await locateFile(`${ROOT_A.slice(0, 2)}/elsewhere/x.md`, [ROOT_A], env);
      expect(result).toEqual({ kind: "outside" });
      expect(search).not.toHaveBeenCalled();
    });
  });

  describe("an MSYS path", () => {
    const drive = ROOT_A.slice(0, 1).toLowerCase();
    const msys = (absolute: string) => `/${drive}${absolute.slice(2).replace(/\\/g, "/")}`;

    it.runIf(onWindows)("is read as a drive path on win32", async () => {
      const { env, search } = setup({ files: [at(ROOT_A, "src/foo.ts")], platform: "win32" });
      const result = await locateFile(msys(at(ROOT_A, "src/foo.ts")), [ROOT_A], env);
      expect(result).toMatchObject({ kind: "found", byName: false, relative: "src/foo.ts" });
      if (result.kind === "found") {
        expect(result.path.toLowerCase()).toBe(at(ROOT_A, "src/foo.ts").toLowerCase());
      }
      expect(search).not.toHaveBeenCalled();
    });

    it.runIf(onWindows)(
      "inside a root with nothing there is not found, without a search",
      async () => {
        const { env, search } = setup({
          files: [at(ROOT_A, "deep/missing.ts")],
          platform: "win32",
        });
        const result = await locateFile(msys(at(ROOT_A, "src/missing.ts")), [ROOT_A], env);
        expect(result).toEqual({ kind: "not-found" });
        expect(search).not.toHaveBeenCalled();
      },
    );

    it.runIf(onWindows)("outside every root is refused", async () => {
      const { env, search } = setup({ files: [], platform: "win32" });
      expect(await locateFile(`/${drive}/elsewhere/x.md`, [ROOT_A], env)).toEqual({
        kind: "outside",
      });
      expect(search).not.toHaveBeenCalled();
    });

    it("is left alone off win32", async () => {
      const { env } = setup({ files: [at(ROOT_A, "src/foo.ts")], platform: "linux" });
      const result = await locateFile(msys(at(ROOT_A, "src/foo.ts")), [ROOT_A], env);
      expect(result).toEqual({ kind: "not-found" });
    });
  });

  describe("a path from the home folder", () => {
    it("outside every root is refused, though a root has a file of that name", async () => {
      const { env, search } = setup({ files: [at(HOME, "x.md"), at(ROOT_A, "x.md")] });
      expect(await locateFile("~/x.md", [ROOT_A], env)).toEqual({ kind: "outside" });
      expect(search).not.toHaveBeenCalled();
    });

    it("inside a root is found as given", async () => {
      const { env, search } = setup({ files: [at(ROOT_A, "src/foo.ts")], homedir: ROOT_A });
      expect(await locateFile("~/src/foo.ts", [ROOT_A], env)).toMatchObject({
        kind: "found",
        byName: false,
        path: at(ROOT_A, "src/foo.ts"),
      });
      expect(search).not.toHaveBeenCalled();
    });

    it("inside a root with nothing there is not found, without a search", async () => {
      const { env, search } = setup({
        files: [at(ROOT_A, "deep/missing.ts")],
        homedir: ROOT_A,
      });
      expect(await locateFile("~/missing.ts", [ROOT_A], env)).toEqual({ kind: "not-found" });
      expect(search).not.toHaveBeenCalled();
    });
  });

  describe("a path with one leading slash", () => {
    it("opens /tmp/x.md as a path from a root when a root has tmp/x.md", async () => {
      const { env, search } = setup({ files: [at(ROOT_A, "tmp/x.md")] });
      const result = await locateFile("/tmp/x.md", [ROOT_A], env);
      expect(result).toEqual({
        kind: "found",
        byName: false,
        path: at(ROOT_A, "tmp/x.md"),
        root: ROOT_A,
        relative: "tmp/x.md",
      });
      expect(search).not.toHaveBeenCalled();
    });

    it("falls through to a name match when no root has it as a path", async () => {
      const { env } = setup({ files: [at(ROOT_A, "deep/src/foo.ts")] });
      expect(await locateFile("/src/foo.ts", [ROOT_A], env)).toMatchObject({
        kind: "found",
        byName: true,
        relative: "deep/src/foo.ts",
      });
    });

    it("does not open a file outside the roots that has that path", async () => {
      const outside = path.resolve("/etc/passwd");
      const { env } = setup({ files: [outside] });
      const result = await locateFile(outside, [ROOT_A], env);
      expect(result.kind).not.toBe("found");
    });
  });

  describe("case on win32", () => {
    it("keeps a search hit that differs in case from the name", async () => {
      const hit = at(ROOT_A, "deep/SRC/Foo.ts");
      const { env } = setup({ files: [hit], platform: "win32", search: () => [hit] });
      expect(await locateFile("src/foo.ts", [ROOT_A], env)).toMatchObject({
        kind: "found",
        byName: true,
        path: hit,
      });
    });

    it("drops that hit anywhere else", async () => {
      const hit = at(ROOT_A, "deep/SRC/Foo.ts");
      const { env } = setup({ files: [hit], platform: "linux", search: () => [hit] });
      expect(await locateFile("src/foo.ts", [ROOT_A], env)).toEqual({ kind: "not-found" });
    });

    it("does not widen the search for a name whose case differs, as the search does not", async () => {
      const { env } = setup({ files: [at(ROOT_A, "src/deep/Foo.ts")], platform: "win32" });
      expect(await locateFile("foo.ts", [ROOT_A], env)).toEqual({ kind: "not-found" });
    });

    it("counts two hits that differ only in case as one file", async () => {
      const lower = at(ROOT_A, "src/foo.ts");
      const upper = at(ROOT_A, "SRC/FOO.ts");
      const { env } = setup({
        files: [lower, upper],
        platform: "win32",
        search: () => [lower, upper],
      });
      expect((await locateFile("foo.ts", [ROOT_A], env)).kind).toBe("found");
    });
  });

  describe("input that is not a path", () => {
    it.each([
      ["undefined", undefined],
      ["null", null],
      ["a number", 42],
      ["an empty string", ""],
      ["a string over 4096 characters", "a".repeat(4097)],
      ["a string with a NUL", "a\0b"],
    ])("is invalid: %s", async (_label, candidate) => {
      const { env, search } = setup({ files: [] });
      expect(await locateFile(candidate, [ROOT_A], env)).toEqual({ kind: "invalid" });
      expect(search).not.toHaveBeenCalled();
    });
  });
});
