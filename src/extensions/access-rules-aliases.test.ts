import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { probeLinkSupport } from "../env-skill/link-fixture.ts";
import {
  accessAllows,
  compileAccessRoot,
  resolveAccess,
  validateAccessRules,
  type AccessRuleFile,
  type CompiledAccessRoot,
  type RequiredAccess,
} from "./access-rules.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

type Row = [name: string, path: string, need: RequiredAccess, allowed: boolean];

const onWindows = process.platform === "win32";
const links = onWindows
  ? probeLinkSupport()
  : { files: false, directories: false, reason: "not win32" };
if (onWindows && !links.files) {
  console.warn(`access-rules alias tests: symlink rows skipped (${links.reason})`);
}

function rules(value: unknown): AccessRuleFile {
  const parsed = validateAccessRules(value);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.file;
}

function compile(root: string, file: AccessRuleFile): CompiledAccessRoot {
  const compiled = compileAccessRoot(root, file);
  if (!compiled.ok) throw new Error(compiled.reason);
  return compiled.root;
}

function verdicts(rows: readonly Row[], roots: readonly CompiledAccessRoot[]) {
  return rows.map(([name, path, need]) => ({
    name,
    allowed: accessAllows(resolveAccess(path, roots).access, need),
  }));
}

function expected(rows: readonly Row[]) {
  return rows.map(([name, , , allowed]) => ({ name, allowed }));
}

let base: string;

beforeAll(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "access-rules-aliases-")));
});

afterAll(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});

describe.runIf(onWindows)("resolveAccess on the Windows file system: spellings and links", () => {
  let root: string;
  let shortNames = false;
  const rows: Row[] = [];
  const file = () =>
    rules({
      version: 1,
      scratchDir: "tmp",
      rules: [
        { path: ".", access: "read" },
        { path: "secrets", access: "none" },
        { path: "confidential-data", access: "none" },
        { path: "generated", access: "none" },
        { path: "ext-secrets", access: "none" },
      ],
    });

  beforeAll(() => {
    root = join(base, "root");
    const outside = join(base, "outside");
    const at = (...segments: string[]) => join(root, ...segments);
    for (const dir of ["secrets", "confidential-data", "tmp", "docs"]) {
      mkdirSync(at(dir), { recursive: true });
    }
    execFileSync("git", ["init", "-q"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    for (const dir of ["secrets", "area"]) mkdirSync(join(outside, dir), { recursive: true });
    writeFileSync(at("secrets", "key"), "k");
    writeFileSync(at("confidential-data", "x"), "x");
    writeFileSync(at("docs", "README.md"), "r");
    writeFileSync(join(outside, "secrets", "key"), "k");
    symlinkSync(at("secrets"), at("j-secrets"), "junction");
    symlinkSync(at("tmp"), at("to-tmp"), "junction");
    symlinkSync(at("secrets"), at("tmp", "peek"), "junction");
    symlinkSync(join(outside, "area"), at("out-link"), "junction");
    symlinkSync(join(outside, "secrets"), at("ext-secrets"), "junction");
    symlinkSync(root, at("tmp", "to-self"), "junction");
    if (links.files) {
      symlinkSync(at("secrets"), at("s-secrets"), "dir");
      symlinkSync(at("secrets", "key"), at("key-link"), "file");
    }
    try {
      shortNames =
        realpathSync.native(at("CONFID~1")).toLowerCase() === at("confidential-data").toLowerCase();
    } catch {
      shortNames = false;
    }
    if (!shortNames) {
      console.warn(
        "access-rules alias tests: 8.3 short-name rows skipped (CONFID~1 does not resolve)",
      );
    }
    rows.push(
      ["direct read of a read-only file", at("docs", "README.md"), "read", true],
      ["direct write of a read-only file", at("docs", "README.md"), "write", false],
      ["direct write in the scratch directory", at("tmp", "out.txt"), "write", true],
      ["direct read of a no-access file", at("secrets", "key"), "read", false],
      ["trailing dot", `${at("secrets")}.\\key`, "read", false],
      ["trailing space", `${at("secrets")} \\key`, "read", false],
      ["trailing dots and spaces", `${at("secrets")}. .\\key`, "read", false],
      ["trailing dot into the scratch directory", `${at("tmp")}.\\out.txt`, "write", true],
      ["stream suffix on a no-access directory", `${at("secrets")}:hidden\\key`, "read", false],
      ["stream suffix on the scratch directory", `${at("tmp")}:stream`, "write", true],
      ["data stream of a read-only file", `${at("docs", "README.md")}::$DATA`, "write", false],
      ["upper case of a no-access file", at("SECRETS", "KEY"), "read", false],
      ["upper case in the scratch directory", at("TMP", "OUT.TXT"), "write", true],
      ["upper case of a missing no-access path", at("GENERATED", "out.txt"), "read", false],
      [
        "junction in the read-only root to a no-access directory",
        at("j-secrets", "key"),
        "read",
        true,
      ],
      [
        "missing path under a junction to a no-access directory",
        at("j-secrets", "new", "file.txt"),
        "write",
        false,
      ],
      [
        "junction in the read-only root to the scratch directory",
        at("to-tmp", "out.txt"),
        "write",
        false,
      ],
      [
        "junction in the scratch directory to a no-access directory",
        at("tmp", "peek", "key"),
        "read",
        true,
      ],
      [
        "junction in the read-only root to a directory outside the root",
        at("out-link", "new.txt"),
        "write",
        false,
      ],
      [
        "no-access junction to a directory outside the root",
        at("ext-secrets", "key"),
        "read",
        false,
      ],
      [
        "junction in the scratch directory to the main checkout itself, no-access file",
        at("tmp", "to-self", "secrets", "key"),
        "read",
        false,
      ],
      [
        "junction in the scratch directory to the main checkout itself, read-only file",
        at("tmp", "to-self", "docs", "README.md"),
        "write",
        true,
      ],
    );
    if (links.files) {
      rows.push(
        ["directory symlink to a no-access directory", at("s-secrets", "key"), "read", true],
        ["file symlink to a no-access file", at("key-link"), "read", true],
      );
    }
    if (shortNames) {
      rows.push(["8.3 short name of a no-access directory", at("CONFID~1", "x"), "read", true]);
    }
  });

  it("judges every spelling and link by the path as written", () => {
    expect(verdicts(rows, [compile(root, file())])).toEqual(expected(rows));
  });

  it("applies a rule on a junction at the junction, not at its target", () => {
    const aliased = join(base, "rule-alias");
    mkdirSync(join(aliased, "real-secret"), { recursive: true });
    writeFileSync(join(aliased, "real-secret", "k"), "k");
    symlinkSync(join(aliased, "real-secret"), join(aliased, "alias"), "junction");
    const roots = [
      compile(aliased, rules({ version: 1, rules: [{ path: "alias", access: "none" }] })),
    ];
    const ruleRows: Row[] = [
      ["through the junction", join(aliased, "alias", "k"), "read", false],
      ["at the target", join(aliased, "real-secret", "k"), "read", true],
    ];
    expect(verdicts(ruleRows, roots)).toEqual(expected(ruleRows));
  });
});

describe.runIf(onWindows)(
  "compileAccessRoot on the Windows file system: the scratch directory",
  () => {
    const setup = (name: string, link: ((root: string) => string) | undefined) => {
      const root = join(base, "scratch", name);
      mkdirSync(join(root, ".pi", "work"), { recursive: true });
      mkdirSync(join(root, ".git"), { recursive: true });
      if (link) symlinkSync(link(root), join(root, "tmp"), "junction");
      else mkdirSync(join(root, "tmp"));
      return compileAccessRoot(root, rules({ version: 1, scratchDir: "tmp", rules: [] }));
    };

    it("accepts a scratch directory that is a plain directory in the root", () => {
      expect(setup("plain", undefined).ok).toBe(true);
    });

    it("accepts a scratch directory that is a junction to another directory in the root", () => {
      const compiled = setup("inside", (root) => {
        mkdirSync(join(root, "work"));
        return join(root, "work");
      });
      expect(compiled.ok).toBe(true);
    });

    const refused: [string, (root: string) => string][] = [
      [
        "a junction out of the root",
        (root) => {
          const outside = join(root, "..", "outside-target");
          mkdirSync(outside, { recursive: true });
          return outside;
        },
      ],
      ["a junction to the root itself", (root) => root],
      ["a junction into .pi", (root) => join(root, ".pi", "work")],
      ["a junction to .git", (root) => join(root, ".git")],
    ];

    it.each(refused)("refuses a scratch directory that is %s", (name, link) => {
      const compiled = setup(name.replaceAll(" ", "-"), link);
      expect(compiled.ok).toBe(false);
    });
  },
);
