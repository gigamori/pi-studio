import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { buildShellPreamble } from "./worktree-binding-guard.ts";
import { createWorktreeBindingExtension } from "./worktree-binding.ts";
import {
  addWorktree,
  git,
  initRepo,
  makeFixture,
  recorder,
  removeTree,
  startRig,
  writeText,
  type Fixture,
  type Rig,
} from "./worktree-binding-test-support.ts";

const WIN32 = process.platform === "win32";
const SHELL_TIMEOUT = 60_000;

let fx: Fixture;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
const rigs: Rig[] = [];
const extraRoots: string[] = [];
let seen: { toolName: string; input: Record<string, unknown> }[] = [];

beforeAll(() => {
  fx = makeFixture("worktree-binding-shell-");
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = fx.agentDir;
  process.env.PI_OFFLINE = "1";
}, 60_000);

afterAll(async () => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
  await removeTree(fx.root);
});

afterEach(async () => {
  for (const rig of rigs.splice(0)) rig.dispose();
  for (const dir of extraRoots.splice(0)) await removeTree(dir);
  seen = [];
});

async function boundRig(f: Fixture, binding?: { root: string; commonDir: string }): Promise<Rig> {
  seen = [];
  const rig = await startRig({
    cwd: f.root,
    agentDir: f.agentDir,
    factories: [createWorktreeBindingExtension({ context: "main" }), recorder(seen)],
    binding: binding ?? { root: f.b, commonDir: f.commonDir },
  });
  rigs.push(rig);
  return rig;
}

function slashForm(path: string): string {
  return path.replace(/\\/g, "/");
}

function msysForm(path: string): string {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(path)!;
  return `/${match[1]!.toLowerCase()}/${match[2]!.replace(/\\/g, "/")}`;
}

function lastCommand(): string {
  return String(seen.at(-1)!.input.command);
}

function has(text: string, expected: string): boolean {
  return text.toLowerCase().includes(expected.toLowerCase());
}

describe.runIf(WIN32)("the shells the guard runs commands in", () => {
  it(
    "runs bash 5.2 and Windows PowerShell 5.1",
    async () => {
      const plain = await startRig({
        cwd: fx.root,
        agentDir: fx.agentDir,
        factories: [],
      });
      rigs.push(plain);
      const bash = await plain.call("bash", { command: "echo $BASH_VERSION" });
      expect(bash.text).toMatch(/^5\.2\./);
      const ps = await plain.call("powershell", {
        command: "$PSVersionTable.PSVersion.ToString()",
      });
      expect(ps.text.trim()).toMatch(/^5\.1\./);
    },
    SHELL_TIMEOUT,
  );
});

describe.runIf(WIN32)("bash in a session bound to a linked worktree", () => {
  it(
    "starts in the bound worktree",
    async () => {
      const rig = await boundRig(fx);
      const outcome = await rig.call("bash", { command: "pwd -W" });
      expect(has(outcome.text, slashForm(fx.b))).toBe(true);
      expect(lastCommand().startsWith(buildShellPreamble("bash", fx.b))).toBe(true);
    },
    SHELL_TIMEOUT,
  );

  it(
    "still moves into the bound worktree when the first statement ends with an ampersand, and for an empty body",
    async () => {
      const rig = await boundRig(fx);
      const amp = await rig.call("bash", { command: "echo bg & pwd -W" });
      expect(amp.text).toContain("bg");
      expect(has(amp.text, slashForm(fx.b))).toBe(true);
      const empty = await rig.call("bash", { command: "" });
      expect(empty.isError).toBe(false);
    },
    SHELL_TIMEOUT,
  );

  it(
    "adds only the move line to a command that names no other worktree",
    async () => {
      const rig = await boundRig(fx);
      await rig.call("bash", { command: "echo hello" });
      expect(lastCommand()).toBe(`${buildShellPreamble("bash", fx.b)}echo hello`);
    },
    SHELL_TIMEOUT,
  );

  it(
    "runs nothing of the body when the bound directory is gone",
    async () => {
      const plain = await startRig({ cwd: fx.root, agentDir: fx.agentDir, factories: [] });
      rigs.push(plain);
      const gone = join(fx.root, "no-such-dir");
      const outcome = await plain.call("bash", {
        command: `${buildShellPreamble("bash", gone)}echo ran-the-body`,
      });
      expect(outcome.isError).toBe(true);
      expect(outcome.text).not.toContain("ran-the-body");
    },
    SHELL_TIMEOUT,
  );

  it(
    "moves a write that cd's into the main checkout, and git -C into it, to the bound worktree",
    async () => {
      const rig = await boundRig(fx);
      const m = slashForm(fx.main);
      const written = await rig.call("bash", { command: `cd ${m} && echo c > from-cd.txt` });
      expect(written.isError).toBe(false);
      expect(readFileSync(join(fx.b, "from-cd.txt"), "utf8")).toContain("c");
      expect(existsSync(join(fx.main, "from-cd.txt"))).toBe(false);
      const top = await rig.call("bash", { command: `git -C ${m} rev-parse --show-toplevel` });
      expect(has(top.text, slashForm(fx.b))).toBe(true);
      expect(written.text).toContain("[worktree] Ran in the bound worktree:");
    },
    SHELL_TIMEOUT,
  );

  it(
    "moves each spelling of the main checkout's path written as a redirect target",
    async () => {
      const rig = await boundRig(fx);
      const forms = [
        `${slashForm(fx.main)}/r-slash.txt`,
        `${msysForm(fx.main)}/r-msys.txt`,
        `'${fx.main}\\r-back.txt'`,
        `"${slashForm(fx.main)}/r-dq.txt"`,
      ];
      for (const target of forms) {
        const outcome = await rig.call("bash", { command: `echo r > ${target}` });
        expect(outcome.isError, target).toBe(false);
      }
      for (const name of ["r-slash.txt", "r-msys.txt", "r-back.txt", "r-dq.txt"]) {
        expect(existsSync(join(fx.b, name)), name).toBe(true);
        expect(existsSync(join(fx.main, name)), name).toBe(false);
      }
    },
    SHELL_TIMEOUT,
  );

  it(
    "does not rewrite a path under the main checkout's git directory",
    async () => {
      const rig = await boundRig(fx);
      const hooks = `${slashForm(fx.main)}/.git/hooks`;
      const outcome = await rig.call("bash", { command: `ls ${hooks}` });
      expect(lastCommand()).toBe(`${buildShellPreamble("bash", fx.b)}ls ${hooks}`);
      expect(outcome.isError).toBe(false);
      expect(outcome.text).toContain("sample");
    },
    SHELL_TIMEOUT,
  );

  it(
    "uses a worktree moved after the list was first built",
    async () => {
      const src = addWorktree(fx.main, join(fx.root, "wt", "mv-src"), "mv-src");
      const rig = await boundRig(fx);
      await rig.call("bash", { command: `echo ${slashForm(src)}/probe.txt` });
      const dst = join(fx.root, "wt", "mv-dst");
      git(fx.main, "worktree", "move", src, dst);
      const outcome = await rig.call("bash", {
        command: `echo moved > ${slashForm(dst)}/moved.txt`,
      });
      expect(outcome.isError).toBe(false);
      expect(readFileSync(join(fx.b, "moved.txt"), "utf8")).toContain("moved");
      expect(existsSync(join(dst, "moved.txt"))).toBe(false);
    },
    SHELL_TIMEOUT,
  );

  it(
    "starts in the bound worktree when its name holds a space, a quote or a typographic quote",
    async () => {
      const names = ["sp ace", "q'uote", "l\u2018q", "r\u2019q", "s\u201Aq", "h\u201Bq"];
      for (const [index, name] of names.entries()) {
        const dir = addWorktree(fx.main, join(fx.root, "odd", name), `odd-${index}`);
        const rig = await boundRig(fx, { root: dir, commonDir: fx.commonDir });
        const bash = await rig.call("bash", { command: "echo marker > marker-bash.txt" });
        expect(bash.isError, name).toBe(false);
        expect(existsSync(join(dir, "marker-bash.txt")), name).toBe(true);
        const ps = await rig.call("powershell", {
          command: "[System.IO.File]::WriteAllText('marker-ps.txt', 'x')",
        });
        expect(ps.isError, name).toBe(false);
        expect(existsSync(join(dir, "marker-ps.txt")), name).toBe(true);
        expect(existsSync(join(fx.root, "marker-ps.txt")), name).toBe(false);
      }
    },
    SHELL_TIMEOUT * 3,
  );
});

describe.runIf(WIN32)("powershell in a session bound to a linked worktree", () => {
  it(
    "writes a .NET relative path into the bound worktree",
    async () => {
      const rig = await boundRig(fx);
      const outcome = await rig.call("powershell", {
        command: "[System.IO.File]::WriteAllText('net-rel.txt', 'x')",
      });
      expect(outcome.isError).toBe(false);
      expect(existsSync(join(fx.b, "net-rel.txt"))).toBe(true);
      expect(existsSync(join(fx.root, "net-rel.txt"))).toBe(false);
    },
    SHELL_TIMEOUT,
  );

  it(
    "runs nothing of the body when the bound directory is gone",
    async () => {
      const plain = await startRig({ cwd: fx.root, agentDir: fx.agentDir, factories: [] });
      rigs.push(plain);
      const gone = join(fx.root, "no-such-dir-ps");
      const outcome = await plain.call("powershell", {
        command: `${buildShellPreamble("powershell", gone)}Write-Output 'ran-the-body'`,
      });
      expect(outcome.isError).toBe(true);
      expect(outcome.text).not.toContain("ran-the-body");
    },
    SHELL_TIMEOUT,
  );

  it(
    "moves cd-like commands into a worktree path to the bound worktree in every option form",
    async () => {
      const rig = await boundRig(fx);
      const t = fx.t2;
      const commands = [
        `Set-Location ${t}; Set-Content -Path ps-semi.txt -Value y`,
        `Set-Location -LiteralPath '${t}'; Set-Content -Path ps-lit.txt -Value y`,
        `sl ${t}; Set-Content -Path ps-sl.txt -Value y`,
        `chdir ${t}; Set-Content -Path ps-chdir.txt -Value y`,
        `Push-Location -Path ${t}; Set-Content -Path ps-push.txt -Value y`,
      ];
      for (const command of commands) {
        const outcome = await rig.call("powershell", { command });
        expect(outcome.isError, command).toBe(false);
      }
      for (const name of ["ps-semi", "ps-lit", "ps-sl", "ps-chdir", "ps-push"]) {
        expect(existsSync(join(fx.b, `${name}.txt`)), name).toBe(true);
        expect(existsSync(join(fx.t2, `${name}.txt`)), name).toBe(false);
      }
    },
    SHELL_TIMEOUT * 2,
  );
});

describe.runIf(WIN32)("commands aimed at another worktree itself", () => {
  let local: Fixture;

  async function fresh(): Promise<Rig> {
    local = makeFixture("worktree-binding-d8-");
    extraRoots.push(local.root);
    writeText(join(local.b, "keep.txt"), "bound\n");
    writeText(join(local.t2, "keep.txt"), "other\n");
    return boundRig(local);
  }

  function intact(): void {
    expect(readFileSync(join(local.b, "keep.txt"), "utf8")).toBe("bound\n");
    expect(readFileSync(join(local.t2, "keep.txt"), "utf8")).toBe("other\n");
  }

  it.each([
    ["rm -rf ROOT"],
    ["rm -rf ROOT/"],
    ["git worktree remove ROOT"],
    ["git worktree remove ROOT;"],
    ["git --work-tree=ROOT status"],
  ])(
    "stops %s with the way to drop the binding and removes nothing",
    async (template) => {
      const rig = await fresh();
      const command = template.replace("ROOT", slashForm(local.t2));
      const outcome = await rig.call("bash", { command });
      expect(outcome.isError).toBe(true);
      expect(outcome.text).toContain("/worktree none");
      expect(outcome.text).toContain('`bind_worktree` with path `"none"`');
      intact();
      expect(existsSync(local.t2)).toBe(true);
    },
    SHELL_TIMEOUT,
  );

  it.each([
    ["cd ROOT && pwd -W"],
    ["cd -P ROOT && pwd -W"],
    ["cd -- ROOT && pwd -W"],
    ["git -C ROOT rev-parse --show-toplevel"],
  ])(
    "runs %s in the bound worktree",
    async (template) => {
      const rig = await fresh();
      const command = template.replace("ROOT", slashForm(local.t2));
      const outcome = await rig.call("bash", { command });
      expect(outcome.isError).toBe(false);
      expect(has(outcome.text, slashForm(local.b))).toBe(true);
      intact();
    },
    SHELL_TIMEOUT,
  );

  it(
    "runs a write after cd ROOT; in the bound worktree",
    async () => {
      const rig = await fresh();
      const outcome = await rig.call("bash", {
        command: `cd ${slashForm(local.t2)};echo y > semi.txt`,
      });
      expect(outcome.isError).toBe(false);
      expect(existsSync(join(local.b, "semi.txt"))).toBe(true);
      expect(existsSync(join(local.t2, "semi.txt"))).toBe(false);
    },
    SHELL_TIMEOUT,
  );

  it(
    "writes into a repository nested in the other worktree where it is",
    async () => {
      const rig = await fresh();
      const nested = join(local.t2, "N");
      initRepo(nested);
      const outcome = await rig.call("bash", {
        command: `cd ${slashForm(nested)} && echo n > nested.txt`,
      });
      expect(outcome.isError).toBe(false);
      expect(existsSync(join(nested, "nested.txt"))).toBe(true);
      expect(existsSync(join(local.b, "N"))).toBe(false);
    },
    SHELL_TIMEOUT,
  );
});

describe.runIf(WIN32)("a session bound to a worktree inside the main checkout", () => {
  it(
    "keeps the bound worktree's own path and the move line as written when the name holds a space and a quote",
    async () => {
      const local = makeFixture("worktree-binding-nested-");
      extraRoots.push(local.root);
      const inside = addWorktree(local.main, join(local.main, ".worktrees", "feat it's"), "feat");
      const rig = await boundRig(local, { root: inside, commonDir: local.commonDir });
      const pwd = await rig.call("bash", { command: "pwd -W" });
      expect(pwd.isError).toBe(false);
      expect(has(pwd.text, slashForm(inside))).toBe(true);
      expect(lastCommand().startsWith(buildShellPreamble("bash", inside))).toBe(true);
      const target = `"${slashForm(inside)}/out.txt"`;
      const outcome = await rig.call("bash", { command: `echo x > ${target}` });
      expect(outcome.isError).toBe(false);
      expect(existsSync(join(inside, "out.txt"))).toBe(true);
      expect(outcome.text).not.toContain("[worktree]");
    },
    SHELL_TIMEOUT,
  );
});

describe.runIf(WIN32)(
  "a session in a repository's own directory bound to its linked worktree",
  () => {
    it(
      "writes into another repository inside that directory where it is",
      async () => {
        const local = makeFixture("worktree-binding-self-");
        extraRoots.push(local.root);
        const base = join(local.root, "self");
        mkdirSync(base);
        initRepo(base);
        const linked = addWorktree(base, join(local.root, "self-wt"), "self-b");
        const inner = join(base, "inner");
        initRepo(inner);
        const rig = await startRig({
          cwd: base,
          agentDir: local.agentDir,
          factories: [createWorktreeBindingExtension({ context: "main" }), recorder(seen)],
          binding: { root: linked, commonDir: join(base, ".git") },
        });
        rigs.push(rig);
        const outcome = await rig.call("bash", {
          command: `cd ${slashForm(inner)} && echo n > nested.txt`,
        });
        expect(outcome.isError).toBe(false);
        expect(existsSync(join(inner, "nested.txt"))).toBe(true);
        expect(existsSync(join(linked, "inner"))).toBe(false);
      },
      SHELL_TIMEOUT,
    );
  },
);

describe.runIf(WIN32)("the result of a rewritten bash call", () => {
  it(
    "keeps the structured content a later handler reads, and the error flag",
    async () => {
      const structured: unknown[] = [];
      const observer: ExtensionFactory = (pi) => {
        pi.on("tool_result", (event) => {
          if (event.toolName === "bash") structured.push(event.structuredContent);
          return undefined;
        });
      };
      seen = [];
      const rig = await startRig({
        cwd: fx.root,
        agentDir: fx.agentDir,
        factories: [createWorktreeBindingExtension({ context: "main" }), observer],
        binding: { root: fx.b, commonDir: fx.commonDir },
      });
      rigs.push(rig);
      const m = slashForm(fx.main);
      const ok = await rig.call("bash", { command: `cd ${m} && echo out` });
      expect(ok.isError).toBe(false);
      expect(ok.text.split(String.fromCharCode(10))[0]).toContain(
        "[worktree] Ran in the bound worktree:",
      );
      expect(ok.text).toContain("out");
      const failed = await rig.call("bash", { command: `cd ${m} && exit 3` });
      expect(failed.isError).toBe(true);
      expect(failed.text).toContain("[worktree] Ran in the bound worktree:");
      expect(structured).toHaveLength(2);
      expect(structured[0]).toMatchObject({ exit_code: 0 });
      expect(structured[1]).toMatchObject({ exit_code: 3 });
    },
    SHELL_TIMEOUT,
  );
});
