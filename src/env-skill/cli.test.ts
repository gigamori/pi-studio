import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultAgentDir, main, USAGE, type CliIo } from "./cli.ts";
import { fakeDeps } from "./fake-deps.ts";
import { probeLinkSupport } from "./link-fixture.ts";
import { findPolicy, POLICY_TEMPLATES, renderPolicyBlock } from "./policies.ts";

const SHELL = "C:/Tools/git/bin/bash.exe";

let root: string;
let agentDir: string;
let cwd: string;
let out: string[];
let err: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "env-skill-cli-"));
  agentDir = join(root, "agent");
  cwd = join(root, "proj");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  out = [];
  err = [];
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function io(extra: Partial<CliIo> = {}): CliIo {
  return {
    cwd,
    env: {},
    platform: "win32",
    deps: fakeDeps({ codePage: 932 }),
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    ...extra,
  };
}

const run = (args: string[], extra: Partial<CliIo> = {}) =>
  main(["--agent-dir", agentDir, "--shell", SHELL, ...args], io(extra));

async function dryRunDigest(args: string[], extra: Partial<CliIo> = {}): Promise<string> {
  out.length = 0;
  expect(await run(["install", ...args], extra)).toBe(0);
  const digest = /Plan digest: ([0-9a-f]+)/.exec(out.join("\n"))?.[1];
  expect(digest).toBeDefined();
  out.length = 0;
  return digest ?? "";
}

async function installWritten(args: string[] = []): Promise<number> {
  const digest = await dryRunDigest(args);
  return run(["install", ...args, "--yes", digest]);
}

describe("cli: generate", () => {
  it("prints the same block for the global default and the project target, with no core.autocrlf", async () => {
    expect(await run(["generate"])).toBe(0);
    expect(out[0]).toContain("OS: Windows.");
    expect(out[0]).not.toContain("core.autocrlf");

    const globalBlock = out[0];
    out.length = 0;
    expect(await run(["generate", "project"])).toBe(0);
    expect(out[0]).toBe(globalBlock);
  });

  it("uses --shell for the shell line", async () => {
    await run(["generate"]);

    expect(out[0]).toContain("bash is Git Bash/MSYS");
  });
});

describe("cli: install", () => {
  it("prints the diff and writes nothing without --yes", async () => {
    expect(await run(["install"])).toBe(0);

    expect(existsSync(join(agentDir, "AGENTS.md"))).toBe(false);
    const text = out.join("\n");
    expect(text).toContain("Creating");
    expect(text).toContain('+<pi-studio-env id="env">');
    expect(text).toContain("NOT WRITTEN");
  });

  it("uses --cwd as the working directory of the project target", async () => {
    const other = join(root, "other");
    mkdirSync(other);

    expect(await main(["--agent-dir", agentDir, "--cwd", other, "install", "project"], io())).toBe(
      0,
    );

    expect(out.join("\n")).toContain("AGENTS.md");
    expect(out.join("\n")).toContain(join(other, "AGENTS.md"));
    expect(out.join("\n")).not.toContain(join(cwd, "AGENTS.md"));
  });

  it("names the digest the write needs in the dry run output", async () => {
    const digest = await dryRunDigest([]);

    await run(["install"]);
    expect(out.join("\n")).toContain(`--yes ${digest}`);
  });

  it("writes with --yes and the digest of the plan that was shown", async () => {
    expect(await installWritten()).toBe(0);

    expect(readFileSync(join(agentDir, "AGENTS.md"), "utf-8")).toContain(
      '<pi-studio-env id="env">',
    );
    expect(out.join("\n")).toContain("Written:");
  });

  it("rejects --yes without a digest as a usage error and writes nothing", async () => {
    expect(await run(["install", "--yes"])).toBe(2);

    expect(err.join("\n")).toContain("usage:");
    expect(existsSync(join(agentDir, "AGENTS.md"))).toBe(false);
  });

  it("refuses a digest that is not the plan's and writes nothing", async () => {
    expect(await run(["install", "--yes", "0000000000000000"])).toBe(1);

    expect(err.join("\n")).toContain("REFUSED");
    expect(existsSync(join(agentDir, "AGENTS.md"))).toBe(false);
  });

  it("refuses when an observed fact changed after the diff was shown", async () => {
    const digest = await dryRunDigest([]);

    const code = await run(["install", "--yes", digest], { deps: fakeDeps({ codePage: 65001 }) });

    expect(code).toBe(1);
    expect(err.join("\n")).toContain("REFUSED");
    expect(existsSync(join(agentDir, "AGENTS.md"))).toBe(false);
  });

  it("refuses when the file changed after the diff was shown", async () => {
    const digest = await dryRunDigest([]);
    writeFileSync(join(agentDir, "AGENTS.md"), "added by someone else\n", "utf-8");

    expect(await run(["install", "--yes", digest])).toBe(1);

    expect(readFileSync(join(agentDir, "AGENTS.md"), "utf-8")).toBe("added by someone else\n");
  });

  it("warns about the tracked file before the diff for the project target", async () => {
    await run(["install", "project"]);

    expect(out[0]).toContain("WARNING:");
    expect(out[0]).toContain("usually tracked");
    expect(existsSync(join(cwd, "AGENTS.md"))).toBe(false);
  });

  it("says nothing changes the second time", async () => {
    await installWritten();
    out.length = 0;

    expect(await run(["install"])).toBe(0);

    expect(out.join("\n")).toContain("No change");
  });

  it("exits 1 and explains when the file cannot be edited safely", async () => {
    writeFileSync(join(agentDir, "AGENTS.md"), "<pi-studio-env>\nopen\n", "utf-8");

    expect(await run(["install"])).toBe(1);

    expect(err.join("\n")).toContain("REFUSED");
  });
});

describe("cli: check", () => {
  it("reports on the files pi reads", async () => {
    await installWritten();
    out.length = 0;

    expect(await run(["check"])).toBe(0);

    expect(out[0]).toContain("up to date");
  });
});

describe('cli: the id="env" form', () => {
  it('generate prints the block opening with id="env"', async () => {
    expect(await run(["generate"])).toBe(0);

    expect(out[0]?.startsWith('<pi-studio-env id="env">\n')).toBe(true);
  });

  it('install rewrites an id-less block to id="env", after which check has no id note', async () => {
    const file = join(agentDir, "AGENTS.md");
    writeFileSync(file, "<pi-studio-env>\nold\n</pi-studio-env>\n", "utf-8");

    expect(await run(["check"])).toBe(0);
    expect(out.join("\n")).toContain("no id attribute");

    expect(await installWritten()).toBe(0);
    expect(readFileSync(file, "utf-8").startsWith('<pi-studio-env id="env">\n')).toBe(true);

    out.length = 0;
    expect(await run(["check"])).toBe(0);
    expect(out.join("\n")).not.toContain("no id attribute");
    expect(out[0]).toContain("up to date");
  });
});

describe("cli: usage errors exit 2 and name the usage", () => {
  it.each([
    [[]],
    [["frobnicate"]],
    [["generate", "everywhere"]],
    [["generate", "global", "extra"]],
    [["check", "project"]],
    [["--nope", "generate"]],
  ])("%j", async (args) => {
    expect(await run(args)).toBe(2);

    expect(err.join("\n")).toContain("usage:");
  });
});

describe("defaultAgentDir", () => {
  it("follows PI_CODING_AGENT_DIR, expanding a leading ~, else ~/.pi/agent", () => {
    expect(defaultAgentDir({ PI_CODING_AGENT_DIR: "/path/to/agent" }, "/home/u")).toBe(
      "/path/to/agent",
    );
    expect(defaultAgentDir({ PI_CODING_AGENT_DIR: "~/x" }, "/home/u")).toBe(join("/home/u", "x"));
    expect(defaultAgentDir({}, "/home/u")).toBe(join("/home/u", ".pi", "agent"));
    expect(defaultAgentDir({}, homedir())).toBe(join(homedir(), ".pi", "agent"));
  });
});

function blockOf(id: string): string {
  const found = findPolicy(id);
  if (!found) throw new Error(`no bundled template ${id}`);
  return renderPolicyBlock(found);
}

describe("cli: policy", () => {
  it.each(POLICY_TEMPLATES.map((t) => [t.id, t] as const))(
    "policy %s prints that block and exits 0",
    async (id, template) => {
      expect(await run(["policy", id])).toBe(0);

      expect(out).toEqual([renderPolicyBlock(template)]);
      expect(err).toEqual([]);
    },
  );

  it("policy with no id prints the usage with every id and its description, and exits 0", async () => {
    expect(await run(["policy"])).toBe(0);

    const text = out.join("\n");
    expect(text).toContain("usage: pi-studio-env policy");
    for (const t of POLICY_TEMPLATES) {
      expect(text).toContain(t.id);
      expect(text).toContain(t.description);
    }
    expect(err).toEqual([]);
  });

  it("an id that is not bundled prints the usage and the list and exits 2", async () => {
    expect(await run(["policy", "no-such-policy"])).toBe(2);

    const text = err.join("\n");
    expect(text).toContain("unknown policy id: no-such-policy");
    expect(text).toContain("usage: pi-studio-env policy");
    for (const t of POLICY_TEMPLATES) expect(text).toContain(t.id);
    expect(out).toEqual([]);
  });

  it("env prints the usage and the list, says generate and install handle it, and exits 2", async () => {
    expect(await run(["policy", "env"])).toBe(2);

    const text = err.join("\n");
    expect(text).toContain("generate");
    expect(text).toContain("install");
    expect(text).toContain("usage: pi-studio-env policy");
    for (const t of POLICY_TEMPLATES) expect(text).toContain(t.id);
    expect(out).toEqual([]);
  });

  it("rejects a second argument, --policy and --yes on the policy command with exit 2", async () => {
    expect(await run(["policy", "worktree", "extra"])).toBe(2);
    expect(await run(["policy", "--policy", "worktree"])).toBe(2);
    expect(await run(["policy", "worktree", "--yes", "abc"])).toBe(2);
    expect(out).toEqual([]);
  });

  it("the usage without a command names policy and install --policy", async () => {
    expect(await run([])).toBe(2);

    const text = err.join("\n");
    expect(text).toContain("policy");
    expect(text).toContain("--policy <id>");
    expect(USAGE).toContain("--policy <id>");
  });
});

describe("cli: install --policy", () => {
  const file = () => join(agentDir, "AGENTS.md");

  it("prints the diff and a digest without writing, then writes only with that digest", async () => {
    expect(await run(["install", "--policy", "worktree"])).toBe(0);
    expect(existsSync(file())).toBe(false);
    const text = out.join("\n");
    expect(text).toContain(`Creating ${file()}`);
    expect(text).toContain('+<pi-studio-env id="worktree">');
    expect(text).toContain("NOT WRITTEN");
    const digest = /Plan digest: ([0-9a-f]+)/.exec(text)?.[1] ?? "";
    expect(digest).not.toBe("");

    out.length = 0;
    expect(await run(["install", "--policy", "worktree", "--yes", digest])).toBe(0);
    expect(readFileSync(file(), "utf-8")).toBe(`${blockOf("worktree")}\n`);
    expect(out.join("\n")).toContain(`Written: ${file()}`);
  });

  it("writes nothing and exits 1 when --yes is not the digest of the plan", async () => {
    writeFileSync(file(), "# Mine\n", "utf-8");

    expect(await run(["install", "--policy", "worktree", "--yes", "0000000000000000"])).toBe(1);

    expect(readFileSync(file(), "utf-8")).toBe("# Mine\n");
    expect(err.join("\n")).toContain("REFUSED");
    expect(err.join("\n")).toContain("is not the digest of this plan");
  });

  it("refuses the digest of another template's plan", async () => {
    writeFileSync(file(), "# Mine\n", "utf-8");
    const other = await dryRunDigest(["--policy", "build-output"]);

    expect(await run(["install", "--policy", "worktree", "--yes", other])).toBe(1);

    expect(readFileSync(file(), "utf-8")).toBe("# Mine\n");
  });

  it("refuses a digest taken before the file changed", async () => {
    writeFileSync(file(), "# Mine\n", "utf-8");
    const digest = await dryRunDigest(["--policy", "worktree"]);
    writeFileSync(file(), "# Mine, edited\n", "utf-8");

    expect(await run(["install", "--policy", "worktree", "--yes", digest])).toBe(1);

    expect(readFileSync(file(), "utf-8")).toBe("# Mine, edited\n");
  });

  it("replaces the block of the id on a second run instead of adding another", async () => {
    writeFileSync(file(), "# Mine\n", "utf-8");
    const first = await dryRunDigest(["--policy", "worktree"]);
    expect(await run(["install", "--policy", "worktree", "--yes", first])).toBe(0);
    const once = readFileSync(file(), "utf-8");

    out.length = 0;
    expect(await run(["install", "--policy", "worktree"])).toBe(0);

    expect(out.join("\n")).toContain("No change");
    expect(out.join("\n")).toContain("already holds the worktree policy block");
    expect(readFileSync(file(), "utf-8")).toBe(once);
  });

  it("takes the target as a positional, before or after the option", async () => {
    const digest = await dryRunDigest(["project", "--policy", "worktree"]);
    expect(await run(["install", "--policy", "worktree", "project", "--yes", digest])).toBe(0);

    expect(readFileSync(join(cwd, "AGENTS.md"), "utf-8")).toContain(
      '<pi-studio-env id="worktree">',
    );
    expect(existsSync(file())).toBe(false);
  });

  it.each([["no-such-policy"], ["env"]])(
    "exits 2 for --policy %s and writes nothing",
    async (id) => {
      expect(await run(["install", "--policy", id])).toBe(2);

      const text = err.join("\n");
      expect(text).toContain("usage: pi-studio-env policy");
      for (const t of POLICY_TEMPLATES) expect(text).toContain(t.id);
      expect(existsSync(file())).toBe(false);
    },
  );

  it("exits 2 for --policy without a value and for --policy on another command", async () => {
    expect(await run(["install", "--policy"])).toBe(2);
    expect(await run(["generate", "--policy", "worktree"])).toBe(2);
    expect(await run(["check", "--policy", "worktree"])).toBe(2);
    expect(existsSync(file())).toBe(false);
  });

  it("exits 1 and writes nothing when the block of the id has no closing tag", async () => {
    const text = '<pi-studio-env id="worktree">\n- Open.\n';
    writeFileSync(file(), text, "utf-8");

    expect(await run(["install", "--policy", "worktree"])).toBe(1);

    expect(err.join("\n")).toContain("REFUSED");
    expect(readFileSync(file(), "utf-8")).toBe(text);
  });
});

describe("cli: long-runs", () => {
  it("is listed by policy, installed with the digest, and reported by check as up to date", async () => {
    expect(await run(["policy"])).toBe(0);
    expect(out.join("\n")).toMatch(/^ {2}long-runs +Long-running commands: /m);

    const digest = await dryRunDigest(["--policy", "long-runs"]);
    expect(existsSync(join(agentDir, "AGENTS.md"))).toBe(false);
    expect(await run(["install", "--policy", "long-runs", "--yes", digest])).toBe(0);
    expect(readFileSync(join(agentDir, "AGENTS.md"), "utf-8")).toBe(`${blockOf("long-runs")}\n`);

    out.length = 0;
    expect(await run(["check"])).toBe(0);
    expect(out.join("\n")).toMatch(/policy block 1, id "long-runs", global\): up to date/);
  });
});

describe("cli: check reports policy blocks", () => {
  it("lists a freshly installed policy block as up to date and a rewritten line as differing", async () => {
    const digest = await dryRunDigest(["--policy", "worktree"]);
    expect(await run(["install", "--policy", "worktree", "--yes", digest])).toBe(0);

    out.length = 0;
    expect(await run(["check"])).toBe(0);
    expect(out.join("\n")).toMatch(/policy block 1, id "worktree", global\): up to date/);

    const path = join(agentDir, "AGENTS.md");
    writeFileSync(
      path,
      readFileSync(path, "utf-8").replace("ask before adding one", "never add one"),
      "utf-8",
    );
    out.length = 0;
    expect(await run(["check"])).toBe(0);
    expect(out.join("\n")).toMatch(/id "worktree", global\): differs from the bundled template/);
  });
});

const links = probeLinkSupport();
if (!links.files || !links.directories) {
  console.warn(`env-skill cli link tests: some cases skipped (${links.reason})`);
}

const INSTALL_FORMS: Array<[string, string[]]> = [
  ["install", []],
  ["install --policy", ["--policy", "worktree"]],
];

describe("cli: install prints the real path when a link is on the way", () => {
  let real: string;
  let realDir: string;

  beforeEach(() => {
    real = realpathSync.native(root);
    realDir = join(real, "elsewhere");
    mkdirSync(realDir);
  });

  for (const [name, extra] of INSTALL_FORMS) {
    it.skipIf(!links.files)(`${name}: a symlinked context file`, async () => {
      const target = join(realDir, "CLAUDE.md");
      writeFileSync(target, "# Shared\n", "utf-8");
      const linkPath = join(agentDir, "AGENTS.md");
      symlinkSync(target, linkPath, "file");

      expect(await run(["install", ...extra])).toBe(0);

      const text = out.join("\n");
      expect(text).toContain(`WARNING: ${linkPath} is reached through a link`);
      expect(text).toContain(`its real path is ${target}`);
      expect(text).toContain("Other programs may read the same file");
      expect(readFileSync(target, "utf-8")).toBe("# Shared\n");
    });

    it.skipIf(!links.files)(`${name}: --yes writes through the symlink`, async () => {
      const target = join(realDir, "CLAUDE.md");
      writeFileSync(target, "# Shared\n", "utf-8");
      symlinkSync(target, join(agentDir, "AGENTS.md"), "file");
      const digest = await dryRunDigest(extra);

      expect(await run(["install", ...extra, "--yes", digest])).toBe(0);

      expect(lstatSync(join(agentDir, "AGENTS.md")).isSymbolicLink()).toBe(true);
      expect(readFileSync(target, "utf-8")).toContain("<pi-studio-env");
    });

    it.skipIf(!links.directories)(`${name}: a parent directory that is a link`, async () => {
      const linkDir = join(real, "linked-agent");
      symlinkSync(realDir, linkDir, "junction");

      const code = await main(
        ["--agent-dir", linkDir, "--shell", SHELL, "install", ...extra],
        io(),
      );

      expect(code).toBe(0);
      const text = out.join("\n");
      expect(text).toContain(`${join(linkDir, "AGENTS.md")} is reached through a link`);
      expect(text).toContain(`its real path is ${join(realDir, "AGENTS.md")}`);
      expect(text).toContain("Other programs may read the same file");
      expect(existsSync(join(realDir, "AGENTS.md"))).toBe(false);
    });
  }

  it("prints no link warning when nothing is linked", async () => {
    const plain = join(real, "plain");
    mkdirSync(plain);

    expect(await main(["--agent-dir", plain, "--shell", SHELL, "install"], io())).toBe(0);
    expect(
      await main(["--agent-dir", plain, "--shell", SHELL, "install", "--policy", "worktree"], io()),
    ).toBe(0);

    expect(out.join("\n")).not.toContain("through a link");
  });
});
