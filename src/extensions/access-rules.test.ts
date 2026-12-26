import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  accessAllows,
  compileAccessRoot,
  parseAccessRules,
  resolveAccess,
  strictestAccess,
  validateAccessRules,
  type AccessRuleFile,
  type CompiledAccessRoot,
  type RequiredAccess,
} from "./access-rules.ts";
import {
  defaultWorktreeFsIo,
  isPathWithin,
  isSamePath,
  type WorktreeFsIo,
} from "./worktree-binding-core.ts";

type Row = [path: string, need: RequiredAccess, allowed: boolean];

const EMPTY: AccessRuleFile = { version: 1, rules: [] };

function rules(value: unknown): AccessRuleFile {
  const parsed = validateAccessRules(value);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.file;
}

function compile(
  root: string,
  file: AccessRuleFile | undefined,
  io?: WorktreeFsIo,
): CompiledAccessRoot {
  const compiled = compileAccessRoot(root, file, io);
  if (!compiled.ok) throw new Error(compiled.reason);
  return compiled.root;
}

function verdicts(rows: readonly Row[], roots: readonly CompiledAccessRoot[], io?: WorktreeFsIo) {
  return rows.map(([path, need]) => ({
    path,
    need,
    allowed: accessAllows(resolveAccess(path, roots, io).access, need),
  }));
}

function expected(rows: readonly Row[]) {
  return rows.map(([path, need, allowed]) => ({ path, need, allowed }));
}

function allAllowed(rows: readonly Row[]) {
  return rows.map(([path, need]) => ({ path, need, allowed: true }));
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

function aliasIo(alias: string, target: string): WorktreeFsIo {
  const route = (path: string) =>
    isPathWithin(path, alias) ? join(target, relative(alias, path)) : path;
  return {
    realpath: (path) => defaultWorktreeFsIo.realpath(route(path)),
    stat: (path) => defaultWorktreeFsIo.stat(route(path)),
    readFile: (path) => defaultWorktreeFsIo.readFile(route(path)),
    readdir: (path) => defaultWorktreeFsIo.readdir(route(path)),
  };
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "commit", "-q", "--allow-empty", "-m", "first");
}

let base: string;

beforeAll(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "access-rules-")));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("parseAccessRules", () => {
  it("reads a file with rules and a scratch directory", () => {
    const parsed = parseAccessRules(
      JSON.stringify({
        version: 1,
        scratchDir: "tmp",
        rules: [
          { path: ".", access: "read" },
          { path: "secrets", access: "none" },
        ],
      }),
    );
    expect(parsed).toEqual({
      ok: true,
      file: {
        version: 1,
        scratchDir: "tmp",
        rules: [
          { path: ".", access: "read" },
          { path: "secrets", access: "none" },
        ],
      },
    });
  });

  it("reads a file without a scratch directory and with no rules", () => {
    expect(parseAccessRules('{"version":1,"rules":[]}')).toEqual({
      ok: true,
      file: { version: 1, rules: [] },
    });
  });

  it("ignores one leading byte-order mark", () => {
    expect(parseAccessRules("\uFEFFversion: 1\nrules: []\n").ok).toBe(true);
  });

  const BLOCK = "version: 1\nscratchDir: tmp\nrules:\n  - path: src\n    access: read\n";
  const BLOCK_FILE: AccessRuleFile = {
    version: 1,
    scratchDir: "tmp",
    rules: [{ path: "src", access: "read" }],
  };

  it.each([
    ["block YAML", BLOCK],
    ["YAML with comments", `# rules\n${BLOCK.replace("read\n", "read # only\n")}`],
    ["YAML with CRLF line ends", BLOCK.replaceAll("\n", "\r\n")],
    ["YAML after a byte-order mark", `\uFEFF${BLOCK}`],
    [
      "JSON written in the YAML file",
      JSON.stringify({ version: 1, scratchDir: "tmp", rules: [{ path: "src", access: "read" }] }),
    ],
    [
      "YAML with quoted values",
      'version: 1\nscratchDir: "tmp"\nrules:\n  - path: "src"\n    access: "read"\n',
    ],
  ])("reads %s", (_name, text) => {
    expect(parseAccessRules(text)).toEqual({ ok: true, file: BLOCK_FILE });
  });

  it("reads an unquoted yes as the path of a rule", () => {
    expect(parseAccessRules("version: 1\nrules:\n  - path: yes\n    access: read\n")).toEqual({
      ok: true,
      file: { version: 1, rules: [{ path: "yes", access: "read" }] },
    });
  });

  it("spells rule paths and the scratch directory in one canonical form", () => {
    const parsed = parseAccessRules(
      JSON.stringify({
        version: 1,
        scratchDir: "./work//tmp/",
        rules: [
          { path: "./", access: "read" },
          { path: "secrets/", access: "none" },
          { path: "a//./b", access: "write" },
        ],
      }),
    );
    expect(parsed).toEqual({
      ok: true,
      file: {
        version: 1,
        scratchDir: "work/tmp",
        rules: [
          { path: ".", access: "read" },
          { path: "secrets", access: "none" },
          { path: "a/b", access: "write" },
        ],
      },
    });
  });

  const rule = (path: unknown, access: unknown = "read") => ({
    version: 1,
    rules: [{ path, access }],
  });
  const scratch = (scratchDir: unknown) => ({ version: 1, scratchDir, rules: [] });

  const invalid: [string, string][] = [
    ["an unclosed flow mapping", "{version: 1"],
    ["an empty flow sequence", "[]"],
    ["a quoted string", '"x"'],
    ["an empty file", ""],
    ["a file of comments only", "# nothing here\n"],
    ["a block list at the top", "- a\n- b\n"],
    ["a duplicate key", "version: 1\nrules: []\nversion: 1\n"],
    ["two documents", "version: 1\nrules: []\n---\nversion: 1\nrules: []\n"],
    ["a tab as indentation", "version: 1\nrules:\n\t- path: a\n"],
    ["an unquoted numeric path", "version: 1\nrules:\n  - path: 2024\n    access: read\n"],
    ["an unquoted ~ path", "version: 1\nrules:\n  - path: ~\n    access: read\n"],
    ["an unquoted true path", "version: 1\nrules:\n  - path: true\n    access: read\n"],
    ["an empty path value", "version: 1\nrules:\n  - path:\n    access: read\n"],
    ["version 2", JSON.stringify({ version: 2, rules: [] })],
    ["version as a string", JSON.stringify({ version: "1", rules: [] })],
    ["no version", JSON.stringify({ rules: [] })],
    ["an unknown top-level key", JSON.stringify({ version: 1, rules: [], order: "allow,deny" })],
    ["no rules", JSON.stringify({ version: 1 })],
    ["rules as an object", JSON.stringify({ version: 1, rules: {} })],
    ["a rule that is not an object", JSON.stringify({ version: 1, rules: ["secrets"] })],
    [
      "a rule with an unknown key",
      JSON.stringify({ version: 1, rules: [{ path: "a", access: "read", glob: true }] }),
    ],
    ["a rule without a path", JSON.stringify({ version: 1, rules: [{ access: "read" }] })],
    ["a rule without an access", JSON.stringify({ version: 1, rules: [{ path: "a" }] })],
    ["a numeric path", JSON.stringify(rule(1))],
    ["an empty path", JSON.stringify(rule(""))],
    ["a POSIX absolute path", JSON.stringify(rule("/etc"))],
    ["a drive path", JSON.stringify(rule("C:/work"))],
    ["a drive-relative path", JSON.stringify(rule("C:work"))],
    ["a backslash separator", JSON.stringify(rule("a\\b"))],
    ["a parent segment", JSON.stringify(rule(".."))],
    ["a parent segment in the middle", JSON.stringify(rule("a/../b"))],
    ["a parent segment with a trailing space", JSON.stringify(rule("a/.. /b"))],
    ["a segment of three dots", JSON.stringify(rule("a/.../b"))],
    ["a segment of one space", JSON.stringify(rule("a/ /b"))],
    ["a tilde", JSON.stringify(rule("~/x"))],
    ["a tilde inside a name", JSON.stringify(rule("PROGRA~1"))],
    ["a dollar variable", JSON.stringify(rule("$HOME/x"))],
    ["a percent variable", JSON.stringify(rule("%APPDATA%/x"))],
    ["a star", JSON.stringify(rule("*.env"))],
    ["a question mark", JSON.stringify(rule("a?"))],
    ["brackets", JSON.stringify(rule("[ab]"))],
    ["braces", JSON.stringify(rule("{a,b}"))],
    ["an unknown access", JSON.stringify(rule("a", "deny"))],
    ["an access in capitals", JSON.stringify(rule("a", "READ"))],
    ["a numeric scratch directory", JSON.stringify(scratch(1))],
    ["the root as the scratch directory", JSON.stringify(scratch("."))],
    ["the root spelled ./ as the scratch directory", JSON.stringify(scratch("./"))],
    ["an absolute scratch directory", JSON.stringify(scratch("/tmp"))],
    ["a scratch directory above the root", JSON.stringify(scratch("../tmp"))],
    ["a scratch directory with a glob", JSON.stringify(scratch("tmp*"))],
    ["a scratch directory in .git", JSON.stringify(scratch(".git/tmp"))],
    ["the .pi directory as the scratch directory", JSON.stringify(scratch(".pi"))],
    ["a scratch directory in a nested .git", JSON.stringify(scratch("sub/.git"))],
    ["a scratch directory in .PI", JSON.stringify(scratch(".PI/tmp"))],
    ["a scratch directory in .git with a trailing dot", JSON.stringify(scratch(".git./tmp"))],
  ];

  it.each(invalid)("refuses %s", (_name, text) => {
    const parsed = parseAccessRules(text);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.reason.length).toBeGreaterThan(0);
      expect(parsed.reason).not.toContain("\n");
    }
  });

  const valid: [string, string][] = [
    ["a nested path", JSON.stringify(rule("src/gen"))],
    ["a dotted name", JSON.stringify(rule(".env"))],
    ["a name with two dots inside", JSON.stringify(rule("a..b"))],
    ["a rule on .git", JSON.stringify(rule(".git", "none"))],
    ["a rule on .pi", JSON.stringify(rule(".pi", "read"))],
    ["a nested scratch directory", JSON.stringify(scratch("work/tmp"))],
    ["a scratch directory named like .github", JSON.stringify(scratch(".github"))],
  ];

  it.each(valid)("accepts %s", (_name, text) => {
    expect(parseAccessRules(text).ok).toBe(true);
  });

  function reasonOf(text: string): string {
    const parsed = parseAccessRules(text);
    if (parsed.ok) throw new Error("the file was accepted");
    return parsed.reason;
  }

  const BROKEN_FLOW = "version: 1\nrules:\n  - path: a\n    access: [\n";

  describe("where the first problem is", () => {
    it("names the line and column of a syntax error", () => {
      expect(reasonOf(BROKEN_FLOW)).toMatch(
        /^The rules file is not valid YAML at line 5, column 1: /,
      );
    });

    it("names the same place when the lines end in CRLF", () => {
      expect(reasonOf(BROKEN_FLOW.replaceAll("\n", "\r\n"))).toMatch(
        /^The rules file is not valid YAML at line 5, column 1: /,
      );
    });

    it("counts the columns after a byte-order mark", () => {
      expect(reasonOf(`\uFEFF${BROKEN_FLOW}`)).toMatch(/ at line 5, column 1: /);
    });

    it("names the second key of a duplicate", () => {
      expect(reasonOf("version: 1\nrules: []\nversion: 1\n")).toMatch(/ at line 3, column 1: /);
    });

    it("names the start of the second document", () => {
      expect(reasonOf("version: 1\nrules: []\n---\nversion: 1\nrules: []\n")).toMatch(
        / at line 3, column 1: /,
      );
    });

    it("names the line of a tab used as indentation", () => {
      expect(reasonOf("version: 1\nrules:\n\t- path: a\n")).toMatch(/ at line 3, column 1: /);
    });

    it("names the value of an access that is not a level", () => {
      expect(reasonOf("version: 1\nrules:\n  - path: a\n    access: maybe\n")).toBe(
        'At line 4, column 13: rules[0].access must be "none", "read" or "write".',
      );
    });

    it.each([
      ["a number", "2024"],
      ["a null", "~"],
    ])("names the value of a path that is %s", (_name, value) => {
      expect(reasonOf(`version: 1\nrules:\n  - path: ${value}\n    access: read\n`)).toBe(
        "At line 3, column 11: rules[0].path must be a string.",
      );
    });

    it("names the second rule when the first is fine", () => {
      expect(
        reasonOf(
          "version: 1\nrules:\n  - path: a\n    access: read\n  - path: b\n    access: no\n",
        ),
      ).toMatch(/^At line 6, column 13: rules\[1\]\.access /);
    });

    describe("an access written as a block scalar", () => {
      const blockAccess = (header: string) =>
        `version: 1\nrules:\n  - path: a\n    access: ${header}\n      read\n`;

      it.each([["|"], [">"]])(
        "refuses %s, whose text ends in a line break, and says how to write it",
        (header) => {
          expect(reasonOf(blockAccess(header))).toBe(
            'At line 4, column 13: rules[0].access must be "none", "read" or "write" (the text contains a control character; a | or > block scalar ends with a line break, so write |- or >-).',
          );
        },
      );

      it.each([["|-"], [">-"]])("reads %s as the level", (header) => {
        expect(parseAccessRules(blockAccess(header))).toEqual({
          ok: true,
          file: { version: 1, rules: [{ path: "a", access: "read" }] },
        });
      });

      it("adds no hint to an access that is only misspelled", () => {
        expect(reasonOf("version: 1\nrules:\n  - path: a\n    access: reed\n")).toBe(
          'At line 4, column 13: rules[0].access must be "none", "read" or "write".',
        );
      });
    });

    describe("an unknown key that holds a line break", () => {
      it.each([
        ["a line feed", "\\n", "\\n"],
        ["a carriage return", "\\r", "\\r"],
        ["a tab", "\\t", "\\t"],
        ["NEL", "\\u0085", "\\u0085"],
        ["LINE SEPARATOR", "\\u2028", "\\u2028"],
        ["PARAGRAPH SEPARATOR", "\\u2029", "\\u2029"],
        ["DEL", "\\x7f", "\\u007f"],
      ])("escapes %s in a reason, at the top level and in a rule", (_name, written, escaped) => {
        expect(reasonOf(`version: 1\nrules: []\n"a${written}b": 1\n`)).toBe(
          `At line 3, column 1: Unknown key "a${escaped}b".`,
        );
        expect(
          reasonOf(`version: 1\nrules:\n  - path: x\n    access: read\n    "k${written}l": 1\n`),
        ).toBe(`At line 5, column 5: rules[0] has an unknown key "k${escaped}l".`);
      });
    });

    it("names an unknown top-level key at the key", () => {
      expect(reasonOf("version: 1\nrules: []\norder: x\n")).toBe(
        'At line 3, column 1: Unknown key "order".',
      );
    });

    it("names an unknown top-level key written as a null key at the key", () => {
      expect(reasonOf("version: 1\nrules: []\n~: x\n")).toBe(
        'At line 3, column 1: Unknown key "".',
      );
    });

    it("names an unknown key of a rule at the key", () => {
      expect(
        reasonOf("version: 1\nrules:\n  - path: a\n    access: read\n    glob: true\n"),
      ).toMatch(/^At line 5, column 5: rules\[0\] has an unknown key "glob"\./);
    });

    it("names a rule that is not a mapping", () => {
      expect(reasonOf("version: 1\nrules:\n  - secrets\n")).toMatch(
        /^At line 3, column 5: rules\[0\] is not an object\./,
      );
    });

    it("names the top-level mapping when a key is missing", () => {
      expect(reasonOf("version: 1\n")).toMatch(/^At line 1, column 1: "rules" must be an array\./);
    });

    it("names the value of a version that is not 1", () => {
      expect(reasonOf("version: 2\nrules: []\n")).toMatch(
        /^At line 1, column 10: "version" must be 1\./,
      );
    });

    it("names the value of a scratch directory that is refused", () => {
      expect(reasonOf("version: 1\nrules: []\nscratchDir: .pi\n")).toMatch(
        /^At line 3, column 13: "scratchDir" cannot lie in \.git or \.pi\./,
      );
    });

    it("names the start of a top-level list", () => {
      expect(reasonOf("- a\n- b\n")).toBe(
        "At line 1, column 1: The rules file is not a mapping of keys to values.",
      );
    });

    it("gives an empty file no place", () => {
      expect(reasonOf("")).toBe("The rules file is not a mapping of keys to values.");
    });

    it("never puts a line break in the reason", () => {
      for (const text of [
        BROKEN_FLOW,
        "version: 1\nrules: [\n  {a: b\n",
        "version: 1\nrules: !foo [\n",
        "{ broken",
        "version: 1\nrules:\n  - path: a\n   access: read\n",
      ]) {
        expect(reasonOf(text), text).not.toContain("\n");
      }
    });
  });

  it("refuses a file that expands through aliases without hanging", () => {
    let text = "a0: &a0 [x, x, x, x, x, x, x, x, x, x]\n";
    for (let i = 1; i < 12; i += 1) {
      text += `a${i}: &a${i} [${Array(10)
        .fill(`*a${i - 1}`)
        .join(", ")}]\n`;
    }
    const started = Date.now();
    const reason = reasonOf(text);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(reason).not.toContain("\n");
  });

  describe("an unknown tag somewhere other than a rule path", () => {
    const WHOLE = "version: 1\nrules:\n  - path: secrets\n    access: read\nscratchDir: tmp\n";

    it.each([
      ["the access", WHOLE.replace("access: read", "access: !x read")],
      ["the scratch directory", WHOLE.replace("scratchDir: tmp", "scratchDir: !x tmp")],
      ["the list of rules", WHOLE.replace("rules:", "rules: !x")],
      ["a rule", WHOLE.replace("  - path", "  - !x\n    path")],
      ["the whole file", `!x\n${WHOLE}`],
      ["a key", WHOLE.replace("  - path", "  - !x path")],
    ])("drops the tag on %s, so the file reads as it does without it", (_name, text) => {
      const bare = parseAccessRules(WHOLE);
      expect(bare.ok).toBe(true);
      expect(parseAccessRules(text)).toEqual(bare);
    });

    it("reads a tagged version as text and refuses it at the value", () => {
      expect(reasonOf("version: !x 1\nrules: []\n")).toBe(
        'At line 1, column 13: "version" must be 1.',
      );
    });
  });

  describe("a rule path written with a tag, an anchor, an alias or a merge key", () => {
    const ruleOf = (value: string) => `version: 1\nrules:\n  - path: ${value}\n    access: none\n`;

    function pathsOf(text: string): string[] {
      const parsed = parseAccessRules(text);
      if (!parsed.ok) throw new Error(parsed.reason);
      return parsed.file.rules.map((entry) => entry.path);
    }

    it.each([
      ["an unknown tag", "!x secrets", "secrets"],
      ["an unknown tag in front of a quoted text", '!x "secrets"', "secrets"],
      ["an unknown tag with spaces around the text", "!x   secrets   ", "secrets"],
      ["an unknown tag in front of a number", "!x 2024", "2024"],
      ["an unknown tag in front of true", "!x true", "true"],
      ["an unknown tag in front of null", "!x null", "null"],
      ["the !!str tag", "!!str secrets", "secrets"],
      ["the !!str tag in front of a number", "!!str 2024", "2024"],
      ["the !!str tag spelled in full", "!<tag:yaml.org,2002:str> secrets", "secrets"],
      ["the bare ! tag in front of a number", "! 2024", "2024"],
      ["an anchor", "&a secrets", "secrets"],
    ])("reads %s on a path as the text after it: %s", (_name, value, path) => {
      expect(pathsOf(ruleOf(value))).toEqual([path]);
    });

    it("drops an unknown tag instead of making it part of the path or another path", () => {
      for (const value of ["!x secrets", "!!x secrets", "!x 2024", "!x null"]) {
        const bare = value.replace(/^!\S* +/, "");
        expect(parseAccessRules(ruleOf(value)), value).toEqual(
          parseAccessRules(ruleOf(`"${bare}"`)),
        );
      }
      expect(
        parseAccessRules(`%TAG !e! tag:example.com,2000:\n---\n${ruleOf("!e!x secrets")}`),
      ).toEqual(parseAccessRules(ruleOf("secrets")));
    });

    it.each([
      ["a tag with no text", "!x", 13, "is empty"],
      ["a tag with no text and a slash", "!x/secrets", 21, "is empty"],
      ["the !!str tag with no text", "!!str", 16, "is empty"],
      ["an unknown tag in front of a tilde", "!x ~", 14, "contains ~"],
      ["the !!str tag in front of a tilde", "!!str ~", 17, "contains ~"],
      ["an unknown tag in front of a list", "!x [secrets]", 14, "must be a string"],
      ["an unknown tag in front of a map", "!x {a: b}", 14, "must be a string"],
      ["the !!int tag", "!!int 5", 17, "must be a string"],
      ["the !!float tag", "!!float 1.5", 19, "must be a string"],
      ["the !!bool tag", "!!bool true", 18, "must be a string"],
      ["the !!null tag", "!!null ''", 18, "must be a string"],
      ["the !!binary tag", "!!binary c2VjcmV0cw==", 20, "must be a string"],
    ])("refuses %s on a path with the place of the value", (_name, value, column, problem) => {
      expect(reasonOf(ruleOf(value))).toMatch(
        new RegExp(`^At line 3, column ${column}: rules\\[0\\]\\.path .*${problem}`),
      );
    });

    it("refuses an alias to a number at the alias", () => {
      expect(reasonOf("version: &n 1\nrules:\n  - path: *n\n    access: none\n")).toBe(
        "At line 3, column 11: rules[0].path must be a string.",
      );
    });

    it("refuses an anchored number at the anchored value, before it reaches an alias", () => {
      const text =
        "version: 1\nrules:\n  - path: &a 2024\n    access: none\n  - path: *a\n    access: read\n";
      expect(reasonOf(text)).toBe("At line 3, column 14: rules[0].path must be a string.");
    });

    describe("a path that ends in a control character", () => {
      const blockRule = (header: string) =>
        `version: 1\nrules:\n  - path: ${header}\n      secrets\n    access: none\n`;

      it.each([
        ["a literal block scalar", blockRule("|"), 11],
        ["a folded block scalar", blockRule(">"), 11],
        ["a literal block scalar under the !!str tag", blockRule("!!str |"), 17],
        ["a literal block scalar under an unknown tag", blockRule("!x |"), 14],
        ["a double-quoted line break", ruleOf('"secrets\\n"'), 11],
        ["a double-quoted tab", ruleOf('"secrets\\t"'), 11],
        ["a double-quoted NUL in the middle", ruleOf('"se\\0crets"'), 11],
        ["a double-quoted DEL", ruleOf('"secrets\\x7f"'), 11],
      ])("refuses %s with the place of the value", (_name, text, column) => {
        expect(reasonOf(text)).toMatch(
          new RegExp(
            `^At line 3, column ${column}: rules\\[0\\]\\.path .*contains a control character`,
          ),
        );
      });

      it("reads a block scalar that keeps no final line break as that text", () => {
        expect(pathsOf(blockRule("|-"))).toEqual(["secrets"]);
        expect(pathsOf(blockRule(">-"))).toEqual(["secrets"]);
      });

      it("refuses the scratch directory too, in a reason that stays on one line", () => {
        expect(reasonOf("version: 1\nrules: []\nscratchDir: |\n  tmp\n")).toBe(
          'At line 3, column 13: "scratchDir" "tmp\\n" contains a control character (a line break or a tab).',
        );
      });

      it("escapes the control character in the path it quotes", () => {
        expect(reasonOf(blockRule("|"))).toBe(
          'At line 3, column 11: rules[0].path "secrets\\n" contains a control character (a line break or a tab).',
        );
      });
    });

    it("reads an alias to a text as that text, and refuses an alias with no anchor", () => {
      expect(
        pathsOf(
          "version: 1\nrules:\n  - path: &a secrets\n    access: none\n  - path: *a\n    access: read\n",
        ),
      ).toEqual(["secrets", "secrets"]);
      expect(reasonOf(ruleOf("*nope"))).toMatch(
        /^The rules file is not valid YAML: Unresolved alias/,
      );
    });

    it("refuses an unquoted << key as an unknown key, and merges when !!merge is written", () => {
      const anchored = "version: 1\nrules:\n  - &d {path: secrets, access: none}\n";
      expect(reasonOf(`${anchored}  - <<: *d\n    access: read\n`)).toBe(
        'At line 4, column 5: rules[1] has an unknown key "<<".',
      );
      expect(reasonOf(`${anchored}  - "<<": *d\n`)).toBe(
        'At line 4, column 5: rules[1] has an unknown key "<<".',
      );
      expect(pathsOf(`${anchored}  - !!merge <<: *d\n    path: other\n`)).toEqual([
        "secrets",
        "other",
      ]);
    });

    it("merges an unquoted << key under a %YAML 1.1 directive, even with no !!merge", () => {
      const anchored = "%YAML 1.1\n---\nversion: 1\nrules:\n  - &d {path: secrets, access: none}\n";
      expect(pathsOf(`${anchored}  - <<: *d\n    path: other\n`)).toEqual(["secrets", "other"]);
    });
  });
});

describe("access levels", () => {
  it("orders none, read and write", () => {
    expect(strictestAccess("write", "read")).toBe("read");
    expect(strictestAccess("read", "none")).toBe("none");
    expect(strictestAccess("write", "write")).toBe("write");
    expect([
      accessAllows("none", "read"),
      accessAllows("read", "read"),
      accessAllows("read", "write"),
      accessAllows("write", "write"),
    ]).toEqual([false, true, false, true]);
  });
});

describe("resolveAccess: longest match, scratch directory and ties", () => {
  let root: string;
  let rows: Row[];
  const file = () =>
    rules({
      version: 1,
      scratchDir: "tmp",
      rules: [
        { path: ".", access: "read" },
        { path: "secrets", access: "none" },
        { path: "secrets/shared", access: "read" },
        { path: "src/gen", access: "write" },
        { path: "dup", access: "write" },
        { path: "dup", access: "none" },
      ],
    });

  beforeAll(() => {
    root = join(base, "longest");
    mkdirSync(join(root, "secrets", "shared"), { recursive: true });
    writeFileSync(join(root, "README.md"), "x");
    const at = (relative: string) => join(root, ...relative.split("/"));
    rows = [
      [at("README.md"), "read", true],
      [at("README.md"), "write", false],
      [at("secrets"), "read", false],
      [at("secrets/key"), "read", false],
      [at("secrets/shared/a.txt"), "read", true],
      [at("secrets/shared/a.txt"), "write", false],
      [at("secrets-old/a.txt"), "read", true],
      [at("secrets-old/a.txt"), "write", false],
      [at("src/gen/out.ts"), "write", true],
      [at("src/genx/out.ts"), "write", false],
      [at("tmp"), "write", true],
      [at("tmp/new/out.txt"), "write", true],
      [at("dup/x"), "read", false],
      [at(".pi/skills/a/SKILL.md"), "write", false],
      [at("."), "write", false],
    ];
  });

  it("follows the rules", () => {
    expect(verdicts(rows, [compile(root, file())])).toEqual(expected(rows));
  });

  it("allows every row when the rules are empty", () => {
    expect(verdicts(rows, [compile(root, EMPTY)])).toEqual(allAllowed(rows));
  });

  it("allows every row when the root has no rules", () => {
    expect(verdicts(rows, [compile(root, undefined)])).toEqual(allAllowed(rows));
  });

  it("names the entry that decided", () => {
    const roots = [compile(root, file())];
    expect(resolveAccess(join(root, "secrets", "key"), roots).source).toEqual({
      kind: "rule",
      root,
      rulePath: "secrets",
    });
    expect(resolveAccess(join(root, "tmp", "x"), roots).source).toEqual({
      kind: "scratch",
      root,
      rulePath: "tmp",
    });
    expect(resolveAccess(join(root, "README.md"), roots).source).toEqual({
      kind: "rule",
      root,
      rulePath: ".",
    });
    expect(resolveAccess(join(root, "README.md"), [compile(root, EMPTY)])).toEqual({
      access: "write",
      source: { kind: "default" },
    });
  });

  it("lets a stricter rule on the scratch directory's own path win", () => {
    const roots = [
      compile(
        root,
        rules({ version: 1, scratchDir: "tmp", rules: [{ path: "tmp", access: "read" }] }),
      ),
    ];
    expect(resolveAccess(join(root, "tmp", "x"), roots).access).toBe("read");
  });
});

describe("resolveAccess: several roots", () => {
  let rows: Row[];
  let r1: string;
  let r2: string;
  let r3: string;
  let r4: string;

  beforeAll(() => {
    r1 = join(base, "multi", "r1");
    r2 = join(r1, "sub");
    r3 = join(base, "multi", "r3");
    r4 = join(base, "multi", "r4");
    for (const dir of [r2, r3, r4]) mkdirSync(dir, { recursive: true });
    rows = [
      [join(r1, "a.txt"), "write", true],
      [join(r1, "secrets", "key"), "read", false],
      [join(r2, "x.txt"), "read", true],
      [join(r2, "x.txt"), "write", false],
      [join(r3, "x.txt"), "read", false],
      [join(r4, "x.txt"), "write", true],
      [join(base, "multi", "elsewhere", "x.txt"), "write", true],
    ];
  });

  it("applies each root's rules to that root and takes the strictest where roots overlap", () => {
    const roots = [
      compile(r1, rules({ version: 1, rules: [{ path: "secrets", access: "none" }] })),
      compile(r2, rules({ version: 1, rules: [{ path: ".", access: "read" }] })),
      compile(r3, rules({ version: 1, rules: [{ path: ".", access: "none" }] })),
      compile(r4, undefined),
    ];
    expect(verdicts(rows, roots)).toEqual(expected(rows));
  });

  it("allows every row when the rules are empty", () => {
    const roots = [r1, r2, r3, r4].map((root) => compile(root, EMPTY));
    expect(verdicts(rows, roots)).toEqual(allAllowed(rows));
  });
});

describe("resolveAccess: the rules file", () => {
  let root: string;

  beforeAll(() => {
    root = join(base, "builtin");
    mkdirSync(join(root, ".pi"), { recursive: true });
  });

  const at = (...segments: string[]) => join(root, ...segments);

  it("keeps the rules file at read even in a root without rules", () => {
    const rows: Row[] = [
      [at(".pi", "access-rules.yaml"), "write", false],
      [at(".pi", "access-rules.yaml"), "read", true],
      [at(".pi", "settings.json"), "write", true],
      [at(".pi", "skills", "a", "SKILL.md"), "write", true],
      [at(".pi", "access-rules.yaml.bak"), "write", true],
      [at(".pi", "access-rules.json"), "write", true],
      [at(".pi", "access-rules.yml"), "write", true],
      [at(".pi"), "write", true],
    ];
    expect(verdicts(rows, [compile(root, undefined)])).toEqual(expected(rows));
    expect(verdicts(rows, [compile(root, EMPTY)])).toEqual(expected(rows));
  });

  it("does not let a write rule open the rules file", () => {
    const roots = [compile(root, rules({ version: 1, rules: [{ path: ".pi", access: "write" }] }))];
    expect(resolveAccess(at(".pi", "access-rules.yaml"), roots)).toEqual({
      access: "read",
      source: { kind: "rules-file", root },
    });
  });

  it("does not loosen a none rule over the rules file", () => {
    const roots = [compile(root, rules({ version: 1, rules: [{ path: ".pi", access: "none" }] }))];
    expect(resolveAccess(at(".pi", "access-rules.yaml"), roots).access).toBe("none");
  });
});

describe("resolveAccess: other worktrees of the same repository", () => {
  let root: string;
  let outside: string;
  let inside: string;
  let other: string;
  let rows: Row[];
  let alias: string;
  let viaAlias: WorktreeFsIo;
  let aliasRows: Row[];
  const file = () =>
    rules({
      version: 1,
      scratchDir: "tmp",
      rules: [
        { path: "secrets", access: "none" },
        { path: "docs", access: "read" },
      ],
    });

  beforeAll(() => {
    root = join(base, "wt", "repo");
    alias = join(base, "wt", "alias-of-repo");
    viaAlias = aliasIo(alias, root);
    outside = join(base, "wt", "outside");
    inside = join(root, "tmp", "inside");
    other = join(base, "wt", "other");
    initRepo(root);
    git(root, "worktree", "add", "-q", "--detach", outside);
    mkdirSync(join(root, "tmp"), { recursive: true });
    git(root, "worktree", "add", "-q", "--detach", inside);
    initRepo(other);
    rows = [
      [join(root, "secrets", "key"), "read", false],
      [join(outside, "secrets", "key"), "read", false],
      [join(outside, "secrets"), "read", false],
      [join(outside, "docs", "a.md"), "write", true],
      [join(outside, "src", "a.ts"), "write", true],
      [join(inside, "secrets", "key"), "read", false],
      [join(inside, "docs", "a.md"), "write", true],
      [join(inside, "src", "a.ts"), "write", true],
      [join(other, "secrets", "key"), "read", true],
    ];
    aliasRows = [
      [join(alias, "secrets", "key"), "read", false],
      [join(alias, "docs", "a.md"), "write", false],
      [join(outside, "secrets", "key"), "read", false],
      [join(outside, "docs", "a.md"), "write", true],
      [join(inside, "secrets", "key"), "read", false],
      [join(alias, "tmp", "inside", "secrets", "key"), "read", false],
      [join(root, "secrets", "key"), "read", false],
      [join(root, "docs", "a.md"), "write", true],
      [join(other, "secrets", "key"), "read", true],
    ];
  });

  it("carries none rules to the other worktrees and leaves read rules behind", () => {
    expect(verdicts(rows, [compile(root, file())])).toEqual(expected(rows));
  });

  it("allows every row when the rules are empty", () => {
    expect(verdicts(rows, [compile(root, EMPTY)])).toEqual(allAllowed(rows));
  });

  it("names the rule and the worktree it reached", () => {
    const decision = resolveAccess(join(outside, "secrets", "key"), [compile(root, file())]);
    expect(decision.access).toBe("none");
    expect(decision.source.kind).toBe("linked-worktree");
    if (decision.source.kind !== "linked-worktree") return;
    expect(decision.source.rulePath).toBe("secrets");
    expect(isSamePath(decision.source.worktree, outside)).toBe(true);
  });

  it("carries a linked worktree root's none rules to the main checkout", () => {
    const roots = [compile(outside, file())];
    const main: Row[] = [
      [join(root, "secrets", "key"), "read", false],
      [join(root, "docs", "a.md"), "write", true],
    ];
    expect(verdicts(main, roots)).toEqual(expected(main));
  });

  it("carries none rules of a root opened through an alias to the worktrees of its repository", () => {
    expect(verdicts(aliasRows, [compile(alias, file(), viaAlias)], viaAlias)).toEqual(
      expected(aliasRows),
    );
  });

  it("allows every row of the alias when the rules are empty", () => {
    expect(verdicts(aliasRows, [compile(alias, EMPTY, viaAlias)], viaAlias)).toEqual(
      allAllowed(aliasRows),
    );
  });

  it("names the worktree a none rule of the alias reached", () => {
    const roots = [compile(alias, file(), viaAlias)];
    const decision = resolveAccess(join(outside, "secrets", "key"), roots, viaAlias);
    expect(decision.source.kind).toBe("linked-worktree");
    if (decision.source.kind !== "linked-worktree") return;
    expect(isSamePath(decision.source.worktree, outside)).toBe(true);
    expect(isSamePath(decision.source.root, alias)).toBe(true);
  });
});

describe("resolveAccess: when the file system cannot answer", () => {
  let root: string;
  let linked: string;
  let locked: string;
  let io: WorktreeFsIo;
  let rows: Row[];
  const file = () =>
    rules({
      version: 1,
      rules: [
        { path: "docs", access: "read" },
        { path: "secrets", access: "none" },
      ],
    });

  beforeAll(() => {
    root = join(base, "unanswered");
    linked = join(base, "unanswered-linked");
    locked = join(root, "locked");
    initRepo(root);
    git(root, "worktree", "add", "-q", "--detach", linked);
    mkdirSync(join(root, ".pi"), { recursive: true });
    mkdirSync(locked, { recursive: true });
    const refuse = (path: string): never => {
      throw Object.assign(new Error(`EPERM: operation not permitted, ${path}`), {
        code: "EPERM",
      });
    };
    io = {
      ...defaultWorktreeFsIo,
      realpath: refuse,
      stat(path) {
        if (isPathWithin(path, locked)) refuse(path);
        return defaultWorktreeFsIo.stat(path);
      },
    };
    rows = [
      [join(root, "docs", "a.md"), "read", true],
      [join(root, "docs", "a.md"), "write", false],
      [join(root, "secrets", "key"), "read", false],
      [join(root, "src", "a.ts"), "write", true],
      [join(locked, "x.txt"), "read", false],
    ];
  });

  it("matches without realpath and makes a path none when its worktree cannot be found", () => {
    expect(verdicts(rows, [compile(root, file(), io)], io)).toEqual(expected(rows));
  });

  it("allows every row when the rules are empty", () => {
    expect(verdicts(rows, [compile(root, EMPTY, io)], io)).toEqual(allAllowed(rows));
  });

  it("names the failed worktree lookup", () => {
    const decision = resolveAccess(join(locked, "x.txt"), [compile(root, file(), io)], io);
    expect(decision.access).toBe("none");
    expect(decision.source.kind).toBe("unresolvable");
  });

  it("makes a path in another worktree none only where the repositories must be compared", () => {
    const roots = [compile(root, file(), io)];
    const decision = resolveAccess(join(linked, "secrets", "key"), roots, io);
    expect(decision.access).toBe("none");
    expect(decision.source.kind).toBe("unresolvable");
    expect(resolveAccess(join(linked, "docs", "a.md"), roots, io).access).toBe("write");
  });

  it("does not look up worktrees when no rule is none", () => {
    const roots = [
      compile(root, rules({ version: 1, rules: [{ path: "docs", access: "read" }] }), io),
    ];
    expect(resolveAccess(join(locked, "x.txt"), roots, io).access).toBe("write");
  });

  it("allows the path when no root has rules, but keeps the rules file at read", () => {
    const roots = [compile(root, undefined, io)];
    expect(resolveAccess(join(locked, "x.txt"), roots, io).access).toBe("write");
    expect(resolveAccess(join(root, ".pi", "access-rules.yaml"), roots, io).access).toBe("read");
  });

  it("refuses a scratch directory whose real location the file system cannot give", () => {
    const compiled = compileAccessRoot(
      root,
      rules({ version: 1, scratchDir: "tmp", rules: [] }),
      io,
    );
    expect(compiled.ok).toBe(false);
  });

  it.runIf(process.platform === "win32")(
    "treats a segment made only of dots as unresolvable on win32",
    () => {
      const withRules = [compile(root, EMPTY)];
      const withoutRules = [compile(root, undefined)];
      const path = join(root, "docs") + "\\...\\x.txt";
      expect(resolveAccess(path, withRules).access).toBe("none");
      expect(resolveAccess(path, withoutRules).access).toBe("write");
    },
  );
});
