import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Check } from "typebox/schema";
import { describe, expect, it } from "vitest";
import { validateAccessRules } from "./extensions/access-rules.ts";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

interface SchemaValidation {
  fileMatch: string | string[];
  url: string;
}

function rulesFileValidation(): SchemaValidation {
  const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf-8"));
  const entries = (pkg.contributes.yamlValidation as SchemaValidation[]).filter((entry) =>
    [entry.fileMatch].flat().includes(".pi/access-rules.yaml"),
  );
  expect(entries, "exactly one yamlValidation entry names the rules file").toHaveLength(1);
  return entries[0]!;
}

function loadSchema(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(REPO, rulesFileValidation().url), "utf-8"));
}

const schema = loadSchema();

function rulesWithPath(path: unknown): unknown {
  return { version: 1, rules: [{ path, access: "read" }] };
}

function rulesWithScratch(scratchDir: unknown): unknown {
  return { version: 1, scratchDir, rules: [] };
}

describe("the JSON schema of .pi/access-rules.yaml", () => {
  it("is registered in package.json from a file the package ships", () => {
    const { url } = rulesFileValidation();
    expect(url.startsWith("./assets/"), "assets/ is shipped in the package as it is").toBe(true);
    expect(schema.type).toBe("object");
  });

  const valid: [string, unknown][] = [
    [
      "the documented example",
      {
        version: 1,
        scratchDir: "tmp",
        rules: [
          { path: ".", access: "read" },
          { path: "secrets", access: "none" },
        ],
      },
    ],
    ["no rules", { version: 1, rules: [] }],
    [
      "every access level",
      {
        version: 1,
        rules: [
          { path: "a", access: "none" },
          { path: "b", access: "read" },
          { path: "c", access: "write" },
        ],
      },
    ],
    ["a path with empty and dot segments", rulesWithPath("./a//b/./c/")],
    ["a rule on .git or .pi", rulesWithPath(".pi/tools.yaml")],
    ["a nested scratch directory", rulesWithScratch("build/tmp")],
    ["a scratch directory whose name only starts like .git", rulesWithScratch(".github/tmp")],
    [
      "the same path twice",
      {
        version: 1,
        rules: [
          { path: "a", access: "read" },
          { path: "a", access: "none" },
        ],
      },
    ],
  ];

  it.each(valid)("accepts %s", (_name, value) => {
    expect(validateAccessRules(value).ok).toBe(true);
    expect(Check(schema, value)).toBe(true);
  });

  const invalid: [string, unknown][] = [
    ["an array", []],
    ["a string", "rules"],
    ["no version", { rules: [] }],
    ["version 2", { version: 2, rules: [] }],
    ["version as a string", { version: "1", rules: [] }],
    ["no rules", { version: 1 }],
    ["rules that are not an array", { version: 1, rules: {} }],
    ["an unknown top-level key", { version: 1, rules: [], order: "allow,deny" }],
    ["a $schema key", { $schema: "./schema.json", version: 1, rules: [] }],
    ["a rule that is not an object", { version: 1, rules: ["secrets"] }],
    [
      "a rule with an unknown key",
      { version: 1, rules: [{ path: "a", access: "read", glob: true }] },
    ],
    ["a rule with no path", { version: 1, rules: [{ access: "read" }] }],
    ["a rule with no access", { version: 1, rules: [{ path: "a" }] }],
    ["a path that is not a string", rulesWithPath(1)],
    ["an empty path", rulesWithPath("")],
    ["an absolute POSIX path", rulesWithPath("/etc")],
    ["an absolute drive path", rulesWithPath("C:/work")],
    ["a drive-relative path", rulesWithPath("c:work")],
    ["a backslash", rulesWithPath("a\\b")],
    ["..", rulesWithPath("a/../b")],
    ["a leading ..", rulesWithPath("../a")],
    ["~", rulesWithPath("~/a")],
    ["a $ variable", rulesWithPath("$HOME/a")],
    ["a % variable", rulesWithPath("%APPDATA%")],
    ["*", rulesWithPath("src/*.ts")],
    ["?", rulesWithPath("a?")],
    ["[", rulesWithPath("a[1")],
    ["]", rulesWithPath("a]")],
    ["{", rulesWithPath("a{b")],
    ["}", rulesWithPath("a}")],
    ["a path that ends in a line break", rulesWithPath("secrets\n")],
    ["a path with a tab", rulesWithPath("a\tb")],
    ["a path with a NUL", rulesWithPath("a\u0000b")],
    ["a path with a DEL", rulesWithPath("a\u007f")],
    ["a scratch directory that ends in a line break", rulesWithScratch("tmp\n")],
    ["a segment of dots", rulesWithPath("a/.../b")],
    ["a segment of a space", rulesWithPath("a/ /b")],
    ["a segment of dots and spaces", rulesWithPath(".. ")],
    ["a segment that is only a stream name", rulesWithPath("a/:x")],
    [
      "an access level outside none, read and write",
      { version: 1, rules: [{ path: "a", access: "Read" }] },
    ],
    ["a scratch directory that is not a string", rulesWithScratch(["tmp"])],
    ["an empty scratch directory", rulesWithScratch("")],
    ["the root as the scratch directory", rulesWithScratch(".")],
    ["the root as the scratch directory, spelled ./", rulesWithScratch("./")],
    ["an absolute scratch directory", rulesWithScratch("/tmp")],
    ["a scratch directory outside the root", rulesWithScratch("../tmp")],
    ["a scratch directory in .git", rulesWithScratch(".git/tmp")],
    ["a scratch directory in .pi", rulesWithScratch(".pi")],
    ["a scratch directory in .git, in another case", rulesWithScratch("a/.Git")],
    ["a scratch directory in .pi, with a trailing dot", rulesWithScratch(".pi./x")],
    ["a scratch directory in .pi, with a stream name", rulesWithScratch(".pi:x")],
  ];

  it.each(invalid)("rejects %s", (_name, value) => {
    expect(validateAccessRules(value).ok).toBe(false);
    expect(Check(schema, value)).toBe(false);
  });

  it("agrees with the rules-file check on every path built from tricky pieces", () => {
    const pieces = ["a", ".", "..", " ", "/", ":", ".git", ".Pi", "~", "$", "*", "\\", "C:", "x."];
    const paths: string[] = [];
    const grow = (prefix: string, depth: number): void => {
      if (depth === 0) return;
      for (const piece of pieces) {
        paths.push(prefix + piece);
        grow(prefix + piece, depth - 1);
      }
    };
    grow("", 3);
    const disagreements = paths.flatMap((path) =>
      [rulesWithPath(path), rulesWithScratch(path)]
        .filter((value) => Check(schema, value) !== validateAccessRules(value).ok)
        .map((value) => JSON.stringify(value)),
    );
    expect(paths.length).toBe(14 + 14 ** 2 + 14 ** 3);
    expect(disagreements, "the editor must flag exactly the files pi-studio refuses").toEqual([]);
  });
});
