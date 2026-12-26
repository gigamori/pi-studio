import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACCESS_RULES_VERSION, compileAccessRoot } from "./access-rules.ts";
import { sharedAccessRoots } from "./access-rules-service.ts";
import { runBashPrepass } from "./bash-prepass.ts";
import type { ShellReviewResult } from "./shell-review-core.ts";
import { checkShellAccess } from "./shell-review.ts";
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
let scratch: string;
let other: string;
let agent: string;
let closed: string;
let skill: string;

beforeAll(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), "pi-shell-places-")));
  ws = join(fixture, "workspace");
  scratch = join(fixture, "scratch", "own");
  other = join(fixture, "scratch", "other");
  agent = join(fixture, "agent");
  closed = join(fixture, "closed");
  skill = join(agent, "skills", "loaded");
  for (const dir of [join(ws, "out"), join(ws, "secret"), scratch, other, closed, skill]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(agent, "settings.json"), "{}");
  writeFileSync(join(closed, "secret.txt"), "x");
  writeFileSync(join(skill, "SKILL.md"), "x");
  writeFileSync(join(ws, "a.txt"), "x");
});

afterAll(() => {
  rmSync(fixture, { recursive: true, force: true });
});

async function check(command: string) {
  const parsed = await runBashPrepass(command, locate);
  expect(parsed.status, command).toBe("ok");
  return checkShellAccess({
    parsed,
    workplace: ws,
    dialect: "bash",
    roots: [],
    io: defaultWorktreeFsIo,
    mountInfo: undefined,
    sharedPaths: {
      writePlaces: [scratch, join(ws, "out")],
      canRead: (p) => isPathAllowed(p, ws, [ws, scratch]),
      readRoots: [ws, scratch],
      closedPlaces: [],
    },
  });
}

const EMPTY_JUDGE: ShellReviewResult = {
  paths: [],
  reads: [],
  restricted: [],
  verdict: "ok",
  reason: "",
};

function judgeReading(path: string): ShellReviewResult {
  return { ...EMPTY_JUDGE, reads: [path] };
}

interface ClosedCheck {
  result?: ShellReviewResult;
  shared?: boolean;
  readable?: string[];
  roots?: Parameters<typeof checkShellAccess>[0]["roots"];
  dialect?: "bash" | "powershell";
  mountInfo?: Parameters<typeof checkShellAccess>[0]["mountInfo"];
}

async function checkClosed(command: string, options: ClosedCheck = {}) {
  const dialect = options.dialect ?? "bash";
  const parsed = dialect === "bash" ? await runBashPrepass(command, locate) : undefined;
  if (parsed) expect(parsed.status, command).toBe("ok");
  const readable = options.readable ?? [ws, scratch, skill];
  return checkShellAccess({
    result: options.result ?? EMPTY_JUDGE,
    parsed,
    workplace: ws,
    dialect,
    roots: options.roots ?? [],
    io: defaultWorktreeFsIo,
    mountInfo: options.mountInfo,
    sharedPaths:
      options.shared === false
        ? undefined
        : {
            writePlaces: [scratch],
            canRead: (p) => isPathAllowed(p, ws, readable),
            readRoots: readable,
            closedPlaces: [closed, agent],
          },
  });
}

const blockReason = (check: Awaited<ReturnType<typeof checkShellAccess>>) =>
  check.kind === "block" ? check.reason : "";

describe("shell commands against a shared session's write places", () => {
  it.each([
    ["a redirect into the own scratch", () => `echo x > "${slash(join(scratch, "a.txt"))}"`, true],
    [
      "a redirect into a writable place",
      () => `echo x > "${slash(join(ws, "out", "a.txt"))}"`,
      true,
    ],
    ["a relative redirect into a writable place", () => "echo x > out/a.txt", true],
    ["a redirect into the workspace", () => "echo x > notes.txt", false],
    ["a redirect into another scratch", () => `echo x > "${slash(join(other, "a.txt"))}"`, false],
  ])("%s", async (_name, command, allowed) => {
    const result = await check(command());
    expect(result.kind === "checked", command()).toBe(allowed);
  });
});

describe("literal paths in a shared session's closed places that the judge does not report", () => {
  it.each([
    ["an absolute agent directory file", () => `cat "${slash(join(agent, "settings.json"))}"`],
    ["an absolute closed directory file", () => `cat ${slash(join(closed, "secret.txt"))}`],
    ["the agent directory itself", () => `ls "${slash(agent)}"`],
    ["a parent-relative agent directory file", () => "cat ../agent/settings.json"],
    ["a parent-relative closed directory file", () => "head -n 1 ../closed/secret.txt"],
    ["an option value in the agent directory", () => `jq . --from-file=${slash(agent)}/x.jq`],
    [
      "a parent-relative word after a directory change the parser cannot follow",
      () => "cd - && cat ../agent/settings.json",
    ],
    [
      "a parent-relative word naming the closed place after an unfollowed change",
      () => "cd - && ls ../../closed",
    ],
    [
      "a parent-relative short name after an unfollowed change",
      () => "cd - && cat ../AGENT~1/settings.json",
    ],
    [
      "a parent-relative segment of dots after an unfollowed change",
      () => "cd - && cat ../.../settings.json",
    ],
  ])("blocks %s", async (_name, command) => {
    const result = await checkClosed(command());
    expect(result.kind, command()).toBe("block");
  });

  it("blocks a word whose MSYS form cannot be translated", async () => {
    const result = await checkClosed("cat /proc/self/cwd", {
      mountInfo: { mounts: [], cygdrivePrefix: "/" },
    });
    expect(blockReason(result)).toContain("cannot be located");
  });

  it("names the place outside the read roots", async () => {
    const result = await checkClosed(`cat "${slash(join(agent, "settings.json"))}"`);
    expect(blockReason(result)).toContain(
      `read access to "${slash(join(agent, "settings.json"))}" is outside the allowed roots`,
    );
  });

  it.runIf(process.platform === "win32")(
    "blocks a spelling with a trailing dot that Windows opens as the agent directory",
    async () => {
      const result = await checkClosed(`cat "${slash(agent)}./settings.json"`);
      expect(result.kind).toBe("block");
    },
  );

  it.each([
    ["a relative workspace file", () => "cat a.txt"],
    ["an absolute workspace file", () => `cat "${slash(join(ws, "a.txt"))}"`],
    ["a loaded skill inside the agent directory", () => `cat "${slash(join(skill, "SKILL.md"))}"`],
    ["a program path", () => "/usr/bin/env ls"],
    ["a device path", () => "diff a.txt /dev/null"],
    ["a regex", () => "awk '/re/' a.txt"],
    ["an option value outside the closed places", () => "./configure --prefix=/usr/local"],
    ["a parent-relative word outside the closed places", () => "cat ../workspace/a.txt"],
    [
      "a parent-relative word after an unfollowed change that names no closed place",
      () => "cd - && cat ../src/a.ts",
    ],
    ["a climb only after an unfollowed change", () => "cd - && ls ../.."],
  ])("lets through %s", async (_name, command) => {
    const result = await checkClosed(command());
    expect(result.kind, `${command()}: ${blockReason(result)}`).toBe("checked");
  });

  it("blocks a closed directory file that a read root contains, through the host's rules", async () => {
    const roots = sharedAccessRoots([], {
      agentDir: agent,
      dataDir: join(fixture, "data"),
      closedDirectories: [closed],
    });
    const command = `cat ${slash(join(closed, "secret.txt"))}`;
    const result = await checkClosed(command, { readable: [fixture], roots });
    expect(blockReason(result)).toContain("no-access");
  });

  it("leaves the same literal paths unchecked outside a shared session", async () => {
    for (const command of [
      `cat "${slash(join(agent, "settings.json"))}"`,
      "cat ../closed/secret.txt",
    ]) {
      const result = await checkClosed(command, { shared: false });
      expect(result.kind, command).toBe("checked");
    }
  });
});

describe("a judge result whose reads name a path its paths leave out", () => {
  it("blocks the read of an agent directory file in a shared session", async () => {
    const result = await checkClosed('cat "$F"', {
      result: judgeReading(join(agent, "settings.json")),
    });
    expect(blockReason(result)).toContain("read access to");
  });

  it("blocks the read of a closed directory file in a shared session", async () => {
    const result = await checkClosed('cat "$F"', {
      result: judgeReading(join(closed, "secret.txt")),
    });
    expect(result.kind).toBe("block");
  });

  it("blocks the read for a powershell command, which has no parse", async () => {
    const result = await checkClosed("Get-Content $F", {
      dialect: "powershell",
      result: judgeReading(join(agent, "settings.json")),
    });
    expect(result.kind).toBe("block");
  });

  it("blocks the read of a no-access path outside a shared session", async () => {
    const compiled = compileAccessRoot(ws, {
      version: ACCESS_RULES_VERSION,
      rules: [{ path: "secret", access: "none" }],
    });
    if (!compiled.ok) throw new Error(compiled.reason);
    const result = await checkClosed('cat "$F"', {
      shared: false,
      roots: [compiled.root],
      result: judgeReading(join(ws, "secret", "key.txt")),
    });
    expect(blockReason(result)).toContain("no-access");
  });

  it("lets a read the judge also lists in paths through as before", async () => {
    const path = join(ws, "a.txt");
    const result = await checkClosed("cat a.txt", {
      result: { ...EMPTY_JUDGE, paths: [path], reads: [path] },
    });
    expect(result.kind).toBe("checked");
  });
});
