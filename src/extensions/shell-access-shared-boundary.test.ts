import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveAccess } from "./access-rules.ts";
import { sharedAccessRoots } from "./access-rules-service.ts";
import { runBashPrepass } from "./bash-prepass.ts";
import type { ShellReviewResult } from "./shell-review-core.ts";
import { checkShellAccess, sharedLinkedReadProblem } from "./shell-review.ts";
import { defaultWorktreeFsIo } from "./worktree-binding-core.ts";
import { isPathAllowed } from "./workspace-sandbox.ts";

const locate = (name: string) =>
  resolve(
    "node_modules",
    name === "tree-sitter-bash.wasm" ? "tree-sitter-bash" : "web-tree-sitter",
    name,
  );
const slash = (p: string) => p.replace(/\\/g, "/");

let fixture: string;
let ws: string;
let agent: string;
let dataDir: string;
let scratchRoot: string;
let own: string;
let parent: string;
let other: string;
let openInBrowser: string;
let skill: string;

beforeAll(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), "pi-shell-boundary-")));
  ws = join(fixture, "ws");
  agent = join(fixture, "agent");
  dataDir = join(agent, "pi-studio-web", "shared");
  scratchRoot = join(dataDir, "scratch");
  own = join(scratchRoot, "own-session");
  parent = join(scratchRoot, "parent-session");
  other = join(scratchRoot, "other-session");
  openInBrowser = join(agent, "open-in-browser");
  skill = join(agent, "skills", "demo");
  for (const dir of [
    join(ws, "src"),
    join(ws, ".pi", "rules"),
    own,
    parent,
    other,
    openInBrowser,
    skill,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  for (const file of ["settings.json", "models.json", "mcp.json", "auth.json"]) {
    writeFileSync(join(agent, file), "{}");
  }
  writeFileSync(join(skill, "SKILL.md"), "x");
  writeFileSync(join(openInBrowser, "access-key"), "x");
  writeFileSync(join(own, "mine.txt"), "x");
  writeFileSync(join(parent, "p.txt"), "x");
  writeFileSync(join(other, "secret.txt"), "x");
  writeFileSync(join(ws, "README.md"), "x");
  writeFileSync(join(ws, "src", "a.ts"), "x");
  writeFileSync(join(ws, ".pi", "mcp.json"), "{}");
  writeFileSync(join(ws, ".pi", "rules", "rule1.md"), "x");
  symlinkSync(openInBrowser, join(ws, "jn"), "junction");
});

afterAll(() => {
  rmSync(fixture, { recursive: true, force: true });
});

const accessRoots = () =>
  sharedAccessRoots([], {
    agentDir: agent,
    dataDir,
    scratchRoot,
    scratchDir: own,
    readableScratch: [parent],
    closedDirectories: [openInBrowser],
    workspaceFolders: [ws],
    skillDirs: [skill],
  });

const closedPlaces = () => [openInBrowser, agent, scratchRoot, join(ws, ".pi", "mcp.json")];

const EMPTY_JUDGE: ShellReviewResult = {
  paths: [],
  reads: [],
  restricted: [],
  verdict: "ok",
  reason: "",
};

type JudgeForm = "empty" | "reads" | "both";

function judge(form: JudgeForm, path: string | undefined): ShellReviewResult {
  if (form === "empty" || path === undefined) return EMPTY_JUDGE;
  if (form === "reads") return { ...EMPTY_JUDGE, reads: [path] };
  return { ...EMPTY_JUDGE, paths: [path], reads: [path] };
}

interface BoundaryCheck {
  result?: ShellReviewResult;
  shared?: boolean;
  wide?: boolean;
}

async function check(command: string, options: BoundaryCheck = {}) {
  const parsed = await runBashPrepass(command, locate);
  expect(parsed.status, command).toBe("ok");
  const readRoots = options.wide ? [ws, own, parent, skill, fixture] : [ws, own, parent, skill];
  return checkShellAccess({
    result: options.result ?? EMPTY_JUDGE,
    parsed,
    workplace: ws,
    dialect: "bash",
    roots: accessRoots(),
    io: defaultWorktreeFsIo,
    mountInfo: undefined,
    sharedPaths:
      options.shared === false
        ? undefined
        : {
            writePlaces: [own],
            canRead: (p) => isPathAllowed(p, ws, readRoots),
            readRoots,
            closedPlaces: closedPlaces(),
          },
  });
}

const FORMS: readonly JudgeForm[] = ["empty", "reads", "both"];

describe("shared Bash reads of other sessions' scratch directories", () => {
  const cases = (): [string, string][] => [
    [`cat ${slash(other)}/secret.txt`, `${slash(other)}/secret.txt`],
    [`ls ${slash(other)}`, slash(other)],
    [`grep -r SECRET ${slash(scratchRoot)}`, slash(scratchRoot)],
    [
      "cat ../agent/pi-studio-web/shared/scratch/other-session/secret.txt",
      "../agent/pi-studio-web/shared/scratch/other-session/secret.txt",
    ],
    [`cat ${slash(scratchRoot)}/other-*/secret.txt`, `${slash(scratchRoot)}/other-*/secret.txt`],
  ];
  for (const form of FORMS) {
    it(`refuses each form when the judge answer is ${form}`, async () => {
      for (const [command, path] of cases()) {
        const access = await check(command, { result: judge(form, path) });
        expect(access.kind, command).toBe("block");
      }
    });
  }

  it("reads the session's own and its ancestors' scratch directories", async () => {
    for (const command of [
      `cat ${slash(own)}/mine.txt`,
      `cat ${slash(parent)}/p.txt`,
      `ls ${slash(own)}`,
      `cat ${slash(own)}/*.txt`,
      `cd ${slash(own)} && cat mine.txt`,
    ]) {
      expect((await check(command)).kind, command).toBe("checked");
    }
  });
});

describe("shared Bash reads of a workspace's .pi/mcp.json", () => {
  const cases = (): [string, string][] => [
    [`cat ${slash(ws)}/.pi/mcp.json`, `${slash(ws)}/.pi/mcp.json`],
    ["cat .pi/mcp.json", ".pi/mcp.json"],
    ["cd .pi && cat mcp.json", "mcp.json"],
    ["grep --file=.pi/mcp.json x README.md", ".pi/mcp.json"],
  ];
  for (const form of FORMS) {
    it(`refuses each form when the judge answer is ${form}`, async () => {
      for (const [command, path] of cases()) {
        const access = await check(command, { result: judge(form, path) });
        expect(access.kind, command).toBe("block");
        if (access.kind === "block" && form === "empty") {
          expect(access.reason, command).toContain("no-access");
        }
      }
    });
  }

  it("refuses a relative word after a directory change it cannot follow that may name it", async () => {
    expect((await check("cd - && cat mcp.json")).kind).toBe("block");
    expect((await check("cd - && cat src/a.ts")).kind).toBe("checked");
  });

  it("leaves a recursive read of the workspace to the judge", async () => {
    for (const command of [
      `grep -r SECRET ${slash(ws)}`,
      "grep -r SECRET .",
      `find ${slash(ws)} -name mcp.json -exec cat {} +`,
    ]) {
      expect((await check(command)).kind, command).toBe("checked");
    }
  });

  it("is not checked outside a shared session", async () => {
    expect((await check("cat .pi/mcp.json", { shared: false })).kind).toBe("checked");
  });
});

describe("shared Bash glob words", () => {
  it("refuses a glob whose fixed folder lands in a closed place, whatever the judge says", async () => {
    for (const form of FORMS) {
      for (const [command, path] of [
        [`cat ${slash(agent)}/open-in-b*/access-key`, `${slash(agent)}/open-in-b*/access-key`],
        [`cat ${slash(agent)}/sett?ngs.json`, `${slash(agent)}/sett?ngs.json`],
        [`cat "${slash(agent)}"/open-in-b[r]owser/access-key`, undefined],
      ] as [string, string | undefined][]) {
        const access = await check(command, { result: judge(form, path) });
        expect(access.kind, `${form}: ${command}`).toBe("block");
      }
    }
  });

  it("passes globs on ordinary files and words that are not paths", async () => {
    for (const command of [
      "cat src/*.ts",
      `cat ${slash(ws)}/src/*.ts`,
      "echo '*'",
      "ls /usr/bin",
      "cat /dev/null",
      "grep -r foo .",
      "cat README.md",
      "cat .pi/rules/rule1.md",
      "find . -name '*.ts' -exec cat {} +",
      "cat *.md",
    ]) {
      expect((await check(command)).kind, command).toBe("checked");
    }
  });
});

describe("the agent directory in a shared session", () => {
  it("is no-access as a whole under the shared access rules, except what is granted", () => {
    const roots = accessRoots();
    for (const file of ["settings.json", "models.json", "mcp.json", "auth.json"]) {
      expect(resolveAccess(join(agent, file), roots).access, file).toBe("none");
    }
    expect(resolveAccess(join(agent, "web-search.json"), roots).access).toBe("none");
    expect(resolveAccess(join(skill, "SKILL.md"), roots).access).toBe("read");
    expect(resolveAccess(join(own, "mine.txt"), roots).access).toBe("write");
    expect(resolveAccess(join(parent, "p.txt"), roots).access).toBe("read");
    expect(resolveAccess(join(other, "secret.txt"), roots).access).toBe("none");
  });

  it("refuses settings, models and mcp.json in Bash even when a read root holds the agent directory", async () => {
    for (const form of FORMS) {
      for (const file of ["settings.json", "models.json", "mcp.json"]) {
        const path = `${slash(agent)}/${file}`;
        const access = await check(`cat ${path}`, { result: judge(form, path), wide: true });
        expect(access.kind, `${form}: ${file}`).toBe("block");
      }
    }
  });

  it("reads a loaded skill's file in Bash", async () => {
    for (const form of FORMS) {
      const path = `${slash(skill)}/SKILL.md`;
      expect((await check(`cat ${path}`, { result: judge(form, path), wide: true })).kind).toBe(
        "checked",
      );
    }
  });
});

describe("shared reads through a link", () => {
  it("refuses a closed file reached through a junction in the workspace", async () => {
    for (const form of FORMS) {
      for (const [command, path] of [
        [`cat ${slash(ws)}/jn/access-key`, `${slash(ws)}/jn/access-key`],
        ["cat jn/access-key", "jn/access-key"],
      ] as [string, string][]) {
        const access = await check(command, { result: judge(form, path) });
        expect(access.kind, `${form}: ${command}`).toBe("block");
      }
    }
  });

  it("names where the read really lands", () => {
    const problem = sharedLinkedReadProblem(
      join(ws, "jn", "access-key"),
      [ws, own],
      accessRoots(),
      defaultWorktreeFsIo,
    );
    expect(problem).toContain("really lies at");
    expect(problem).toContain("outside the allowed roots");
  });

  it("leaves a path with no link, and one that does not exist yet, to the checks of its spelling", () => {
    for (const path of [join(ws, "README.md"), join(ws, "new", "file.txt"), join(own, "x.txt")]) {
      expect(
        sharedLinkedReadProblem(path, [ws, own], accessRoots(), defaultWorktreeFsIo),
        path,
      ).toBeUndefined();
    }
  });

  it("reads through a link whose target is a read root", () => {
    expect(
      sharedLinkedReadProblem(
        join(ws, "jn", "access-key"),
        [ws, openInBrowser],
        [],
        defaultWorktreeFsIo,
      ),
    ).toBeUndefined();
  });
});
