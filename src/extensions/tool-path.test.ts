import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createEditToolDefinition,
  createFindToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  expandToolPath,
  readCandidates,
  resolveReadPath,
  resolveToCwd,
  resolveToolPath,
} from "./tool-path.ts";

const IS_WIN32 = process.platform === "win32";
const EXECUTE_ARGS = [undefined, undefined, undefined as never] as const;

interface Places {
  cwd: string;
  home: string;
}

interface Spelling {
  label: string;
  entries: (p: Places) => string[];
  spelling: (p: Places) => string;
}

function shellDriveForms(absolutePath: string): string[] {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(absolutePath);
  if (!match) return [];
  const drive = match[1]!.toLowerCase();
  const rest = match[2]!.replace(/\\/g, "/");
  return [`/${drive}/${rest}`, `/mnt/${drive}/${rest}`, `/cygdrive/${drive}/${rest}`];
}

const SPELLINGS: Spelling[] = [
  {
    label: "a leading @ with only the name without it present",
    entries: (p) => [path.join(p.cwd, "x.txt")],
    spelling: () => "@x.txt",
  },
  {
    label: "a leading @ with the name that has it present",
    entries: (p) => [path.join(p.cwd, "@x.txt"), path.join(p.cwd, "x.txt")],
    spelling: () => "@x.txt",
  },
  {
    label: "a leading @ on an absolute path",
    entries: (p) => [path.join(p.cwd, "x.txt")],
    spelling: (p) => `@${path.join(p.cwd, "x.txt")}`,
  },
  {
    label: "an ideographic space with only the ASCII name present",
    entries: (p) => [path.join(p.cwd, "a b.txt")],
    spelling: () => "a\u3000b.txt",
  },
  {
    label: "an ideographic space with both names present",
    entries: (p) => [path.join(p.cwd, "a\u3000b.txt"), path.join(p.cwd, "a b.txt")],
    spelling: () => "a\u3000b.txt",
  },
  {
    label: "a no-break space with only the ASCII name present",
    entries: (p) => [path.join(p.cwd, "a b.txt")],
    spelling: () => "a\u00a0b.txt",
  },
  {
    label: "a no-break space with both names present",
    entries: (p) => [path.join(p.cwd, "a\u00a0b.txt"), path.join(p.cwd, "a b.txt")],
    spelling: () => "a\u00a0b.txt",
  },
  {
    label: "a leading @ before ~/ with only the home file present",
    entries: (p) => [path.join(p.home, "h.txt")],
    spelling: () => "@~/h.txt",
  },
  {
    label: "a precomposed accent with only the decomposed name present",
    entries: (p) => [path.join(p.cwd, "e\u0301.txt")],
    spelling: () => "\u00e9.txt",
  },
  {
    label: "a straight apostrophe with only the curly name present",
    entries: (p) => [path.join(p.cwd, "it\u2019s.txt")],
    spelling: () => "it's.txt",
  },
  {
    label: "a plain space before AM with only the narrow no-break name present",
    entries: (p) => [path.join(p.cwd, "shot 1\u202fAM.png")],
    spelling: () => "shot 1 AM.png",
  },
  {
    label: "a narrow no-break space with only the plain name present",
    entries: (p) => [path.join(p.cwd, "shot 1 AM.png")],
    spelling: () => "shot 1\u202fAM.png",
  },
  {
    label: "a ~/ path",
    entries: (p) => [path.join(p.home, "h.txt")],
    spelling: () => "~/h.txt",
  },
  {
    label: "a file:// URL",
    entries: (p) => [path.join(p.cwd, "u v.txt")],
    spelling: (p) => pathToFileURL(path.join(p.cwd, "u v.txt")).href,
  },
  {
    label: "a file:// URL with an ideographic space and only the ASCII name present",
    entries: (p) => [path.join(p.cwd, "u v.txt")],
    spelling: (p) => pathToFileURL(path.join(p.cwd, "u\u3000v.txt")).href,
  },
  {
    label: "a name present nowhere",
    entries: () => [],
    spelling: () => "missing.txt",
  },
];

if (IS_WIN32) {
  for (const [index, label] of ["Git Bash /c/", "WSL /mnt/c/", "Cygwin /cygdrive/c/"].entries()) {
    SPELLINGS.push({
      label: `the ${label} form`,
      entries: (p) => [path.join(p.cwd, "d.txt")],
      spelling: (p) => shellDriveForms(path.join(p.cwd, "d.txt"))[index]!,
    });
  }
}

const DIRECTORIES: Spelling[] = [
  {
    label: "a leading @ with only the name without it present",
    entries: (p) => [path.join(p.cwd, "d")],
    spelling: () => "@d",
  },
  {
    label: "a leading @ with the name that has it present",
    entries: (p) => [path.join(p.cwd, "@d"), path.join(p.cwd, "d")],
    spelling: () => "@d",
  },
  {
    label: "an ideographic space with only the ASCII name present",
    entries: (p) => [path.join(p.cwd, "d e")],
    spelling: () => "d\u3000e",
  },
  {
    label: "an ideographic space with both names present",
    entries: (p) => [path.join(p.cwd, "d\u3000e"), path.join(p.cwd, "d e")],
    spelling: () => "d\u3000e",
  },
  {
    label: "a ~/ path",
    entries: (p) => [path.join(p.home, "hd")],
    spelling: () => "~/hd",
  },
  {
    label: "the working directory when no path is given",
    entries: (p) => [p.cwd],
    spelling: () => ".",
  },
];

let base: string;
let places: Places;
let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi tool path ")));
  places = { cwd: path.join(base, "work"), home: path.join(base, "home") };
  fs.mkdirSync(places.cwd, { recursive: true });
  fs.mkdirSync(places.home, { recursive: true });
  savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = places.home;
  process.env.USERPROFILE = places.home;
});

afterEach(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(base, { recursive: true, force: true });
});

function createFiles(entries: string[]): void {
  for (const absolute of entries) {
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, `MARK${absolute}`);
  }
}

function createDirs(entries: string[]): void {
  for (const [index, absolute] of entries.entries()) {
    fs.mkdirSync(absolute, { recursive: true });
    fs.writeFileSync(path.join(absolute, `marker-${index}.txt`), "x");
  }
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map((part) => part.text ?? "").join("");
}

const COMBINED_SPELLINGS: Array<(p: Places) => string> = [
  () => "a\u3000b'.txt",
  () => "e\u0301\u3000it's.txt",
  () => "shot\u30001 AM.png",
  () => "\u00e9\u00a0x'y 2 PM.png",
  (p) => pathToFileURL(path.join(p.cwd, "u\u3000v's.txt")).href,
  (p) => pathToFileURL(path.join(p.cwd, "it's\u3000AM.txt")).href,
  () => "@a\u3000b.txt",
  () => "~/h\u3000i.txt",
];

async function listWithLocalFind(dir: string, searchDir: string | undefined) {
  const savedOffline = process.env.PI_OFFLINE;
  process.env.PI_OFFLINE = "1";
  try {
    const tool = createFindToolDefinition(dir);
    const input =
      searchDir === undefined ? { pattern: "*.txt" } : { pattern: "*.txt", path: searchDir };
    return textOf(await tool.execute("probe", input, ...EXECUTE_ARGS));
  } catch {
    return undefined;
  } finally {
    if (savedOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = savedOffline;
  }
}

const LOCAL_FIND_RUNS = await (async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi find probe "));
  try {
    fs.writeFileSync(path.join(dir, "probe.txt"), "x");
    return ((await listWithLocalFind(dir, undefined)) ?? "").includes("probe.txt");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

describe("expandToolPath", () => {
  it("keeps a leading @ and Unicode spaces as part of the name", () => {
    expect(expandToolPath("@x.txt")).toBe("@x.txt");
    expect(expandToolPath("@/etc/passwd")).toBe("@/etc/passwd");
    expect(expandToolPath("a\u3000b")).toBe("a\u3000b");
    expect(expandToolPath("a\u00a0b")).toBe("a\u00a0b");
  });

  it("expands ~ and file:// URLs", () => {
    expect(expandToolPath("~")).toBe(os.homedir());
    expect(path.resolve(expandToolPath("~/x"))).toBe(path.join(os.homedir(), "x"));
    expect(expandToolPath(pathToFileURL(path.join(base, "f.txt")).href)).toBe(
      path.join(base, "f.txt"),
    );
  });

  it("returns a malformed file:// URL unchanged", () => {
    expect(expandToolPath("file://%zz/x")).toBe("file://%zz/x");
  });

  it("leaves the shell drive form alone when asked", () => {
    if (!IS_WIN32) return;
    expect(expandToolPath("/c/x")).toBe("C:\\x");
    expect(expandToolPath("/c/x", { shellDriveForms: false })).toBe("/c/x");
  });
});

describe("readCandidates", () => {
  it("lists the path as written first and drops repeated places", () => {
    const candidates = readCandidates("plain.txt", places.cwd);
    expect(candidates.map((c) => c.spelling)).toEqual(["plain.txt"]);
    expect(candidates[0]!.absolutePath).toBe(path.join(places.cwd, "plain.txt"));
  });

  it("lists the plain-space form of an ideographic space after the name as written", () => {
    const places3 = readCandidates("a\u3000b.txt", places.cwd).map((c) => c.spelling);
    expect(places3[0]).toBe("a\u3000b.txt");
    expect(places3).toContain("a b.txt");
  });

  it("does not vary the working directory", () => {
    const cwd = path.join(base, "w\u3000d");
    const candidates = readCandidates("x.txt", cwd);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.absolutePath).toBe(path.join(cwd, "x.txt"));
  });
});

describe("parity with the file tools of the installed coding agent", () => {
  describe.each(SPELLINGS)("$label", ({ entries, spelling }) => {
    it("read opens the file resolveToolPath names", async () => {
      createFiles(entries(places));
      const written = spelling(places);
      const expected = resolveToolPath("read", written, places.cwd);
      const tool = createReadToolDefinition(places.cwd);
      let text: string | undefined;
      try {
        text = textOf(await tool.execute("probe", { path: written }, ...EXECUTE_ARGS));
      } catch {
        text = undefined;
      }
      if (fs.existsSync(expected)) expect(text).toContain(`MARK${expected}`);
      else expect(text).toBeUndefined();
      expect(resolveReadPath(written, places.cwd)).toBe(expected);
    });

    it("edit changes the file resolveToolPath names", async () => {
      const files = entries(places);
      createFiles(files);
      const written = spelling(places);
      const expected = resolveToolPath("edit", written, places.cwd);
      const tool = createEditToolDefinition(places.cwd);
      try {
        await tool.execute(
          "probe",
          { path: written, edits: [{ oldText: "MARK", newText: "DONE" }] },
          ...EXECUTE_ARGS,
        );
      } catch {}
      const changed = files.filter((file) => fs.readFileSync(file, "utf8").startsWith("DONE"));
      expect(changed).toEqual(fs.existsSync(expected) ? [expected] : []);
    });

    it("write creates the path resolveToCwd names", async () => {
      const written = spelling(places);
      let created: string | undefined;
      const tool = createWriteToolDefinition(places.cwd, {
        operations: {
          mkdir: async () => {},
          writeFile: async (absolutePath: string) => {
            created = absolutePath;
          },
        },
      });
      try {
        await tool.execute("probe", { path: written, content: "x" }, ...EXECUTE_ARGS);
      } catch {}
      expect(created).toBe(resolveToCwd(written, places.cwd));
      expect(resolveToolPath("write", written, places.cwd)).toBe(created);
    });
  });

  describe.each(DIRECTORIES)("directory: $label", ({ entries, spelling }) => {
    it("ls and find search the directory resolveToolPath names", async () => {
      const dirs = entries(places);
      createDirs(dirs);
      const written = spelling(places);
      const expected = resolveToolPath("ls", written, places.cwd);

      const ls = createLsToolDefinition(places.cwd);
      let listing: string | undefined;
      try {
        listing = textOf(await ls.execute("probe", { path: written }, ...EXECUTE_ARGS));
      } catch {
        listing = undefined;
      }
      const index = dirs.indexOf(expected);
      if (index >= 0) expect(listing).toContain(`marker-${index}.txt`);
      else expect(listing).toBeUndefined();

      let searched: string | undefined;
      const find = createFindToolDefinition(places.cwd, {
        operations: {
          exists: (absolutePath: string) => fs.existsSync(absolutePath),
          glob: (_pattern: string, searchPath: string) => {
            searched = searchPath;
            return [];
          },
        },
      });
      try {
        await find.execute("probe", { pattern: "*", path: written }, ...EXECUTE_ARGS);
      } catch {}
      expect(searched).toBe(index >= 0 ? expected : undefined);
    });

    it.skipIf(!LOCAL_FIND_RUNS)("find without custom operations lists that directory", async () => {
      const dirs = entries(places);
      createDirs(dirs);
      const written = spelling(places);
      const index = dirs.indexOf(resolveToolPath("find", written, places.cwd));
      const listing = await listWithLocalFind(places.cwd, written);
      if (index >= 0) expect(listing).toContain(`marker-${index}.txt`);
      else expect(listing ?? "").not.toContain("marker-");
    });
  });
});

describe("the candidates the installed edit tool tries", () => {
  const spellings = [...SPELLINGS.map((s) => s.spelling), ...COMBINED_SPELLINGS];

  it.each(spellings.map((spelling, index) => ({ index, spelling })))(
    "spelling $index is tried in the order readCandidates lists",
    async ({ spelling }) => {
      const written = spelling(places);
      const tried: string[] = [];
      const tool = createEditToolDefinition(places.cwd, {
        operations: {
          access: async (absolutePath: string) => {
            tried.push(absolutePath);
            throw Object.assign(new Error("absent"), { code: "ENOENT" });
          },
          readFile: async () => Buffer.from(""),
          writeFile: async () => {},
        },
      });
      await expect(
        tool.execute(
          "probe",
          { path: written, edits: [{ oldText: "a", newText: "b" }] },
          ...EXECUTE_ARGS,
        ),
      ).rejects.toThrow();
      expect(tried.length).toBeGreaterThan(0);
      expect(tried).toEqual(readCandidates(written, places.cwd).map((c) => c.absolutePath));
    },
  );

  it("tries more than the spelling as written for a combined form", async () => {
    expect(readCandidates(COMBINED_SPELLINGS[0]!(places), places.cwd).length).toBeGreaterThan(2);
    expect(readCandidates(COMBINED_SPELLINGS[4]!(places), places.cwd).length).toBeGreaterThan(1);
  });
});

describe("an absolute path whose directory name has an ideographic space", () => {
  let inside: string;
  let outside: string;

  beforeEach(() => {
    inside = path.join(base, "ws\u3000a");
    outside = path.join(base, "ws a");
    fs.mkdirSync(inside);
    createFiles([path.join(outside, "secret.md")]);
    createDirs([path.join(outside, "d")]);
  });

  it("read opens the name in the sibling directory when the directory has none", async () => {
    const written = path.join(inside, "secret.md");
    const expected = path.join(outside, "secret.md");
    const tool = createReadToolDefinition(inside);
    const text = textOf(await tool.execute("probe", { path: written }, ...EXECUTE_ARGS));
    expect(text).toContain(`MARK${expected}`);
    expect(resolveToolPath("read", written, inside)).toBe(expected);
    expect(path.relative(inside, expected).startsWith("..")).toBe(true);
  });

  it("edit changes the name in the sibling directory when the directory has none", async () => {
    const written = path.join(inside, "secret.md");
    const expected = path.join(outside, "secret.md");
    const tool = createEditToolDefinition(inside);
    await tool.execute(
      "probe",
      { path: written, edits: [{ oldText: "MARK", newText: "DONE" }] },
      ...EXECUTE_ARGS,
    );
    expect(fs.readFileSync(expected, "utf8").startsWith("DONE")).toBe(true);
    expect(resolveToolPath("edit", written, inside)).toBe(expected);
  });

  it("ls lists the sibling directory when the directory has none", async () => {
    const written = path.join(inside, "d");
    const tool = createLsToolDefinition(inside);
    const text = textOf(await tool.execute("probe", { path: written }, ...EXECUTE_ARGS));
    expect(text).toContain("marker-0.txt");
    expect(resolveToolPath("ls", written, inside)).toBe(path.join(outside, "d"));
  });

  it("write creates the path as written", () => {
    const written = path.join(inside, "secret.md");
    expect(resolveToolPath("write", written, inside)).toBe(written);
  });

  it("read opens the name in the directory when it has one", async () => {
    const written = path.join(inside, "own.md");
    createFiles([written, path.join(outside, "own.md")]);
    const tool = createReadToolDefinition(inside);
    const text = textOf(await tool.execute("probe", { path: written }, ...EXECUTE_ARGS));
    expect(text).toContain(`MARK${written}`);
    expect(resolveToolPath("read", written, inside)).toBe(written);
  });
});

describe("an injected probe", () => {
  const absent = () => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  };

  it("decides which spelling a read-path tool opens, not the real file system", () => {
    const written = path.join(base, "plain.txt");
    const spaced = path.join(base, "p\u00a0q.txt");
    const ascii = path.join(base, "p q.txt");
    const probe = (place: string) => {
      if (place !== ascii) absent();
    };
    expect(resolveToolPath("read", spaced, base, probe)).toBe(ascii);
    expect(resolveToolPath("write", spaced, base, probe)).toBe(spaced);
    expect(resolveToolPath("read", written, base, absent)).toBe(written);
  });

  it("counts an error other than ENOENT as an entry, as the default probe does", () => {
    const spaced = path.join(base, "p\u00a0q.txt");
    const denied = () => {
      throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    };
    expect(resolveToolPath("read", spaced, base, denied)).toBe(spaced);
  });
});

describe("a malformed file:// URL", () => {
  it("is opened or created by no tool", async () => {
    const written = "file://%zz/x";
    await expect(
      createReadToolDefinition(places.cwd).execute("probe", { path: written }, ...EXECUTE_ARGS),
    ).rejects.toThrow();
    await expect(
      createEditToolDefinition(places.cwd).execute(
        "probe",
        { path: written, edits: [{ oldText: "a", newText: "b" }] },
        ...EXECUTE_ARGS,
      ),
    ).rejects.toThrow();
    await expect(
      createWriteToolDefinition(places.cwd).execute(
        "probe",
        { path: written, content: "x" },
        ...EXECUTE_ARGS,
      ),
    ).rejects.toThrow();
    expect(fs.readdirSync(places.cwd)).toEqual([]);
  });
});

describe.skipIf(!IS_WIN32)("a no-break space after a name on win32", () => {
  it("edit does not open the name without it", async () => {
    const target = path.join(places.cwd, ".env");
    fs.writeFileSync(target, "MARK");
    const tool = createEditToolDefinition(places.cwd);
    await expect(
      tool.execute(
        "probe",
        { path: ".env\u00a0", edits: [{ oldText: "MARK", newText: "DONE" }] },
        ...EXECUTE_ARGS,
      ),
    ).rejects.toThrow();
    expect(fs.readFileSync(target, "utf8")).toBe("MARK");
    expect(resolveToolPath("edit", ".env\u00a0", places.cwd)).toBe(
      path.join(places.cwd, ".env\u00a0"),
    );
  });

  it("write creates a different entry and leaves the name without it", async () => {
    const target = path.join(places.cwd, ".env");
    fs.writeFileSync(target, "MARK");
    const tool = createWriteToolDefinition(places.cwd);
    await tool.execute("probe", { path: ".env\u00a0", content: "NEW" }, ...EXECUTE_ARGS);
    expect(fs.readFileSync(target, "utf8")).toBe("MARK");
    expect(fs.readdirSync(places.cwd)).toContain(".env\u00a0");
  });
});
