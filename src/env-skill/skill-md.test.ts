import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectBlocks, detectEnvBlocks } from "../env-facts/index.ts";
import { POLICY_TEMPLATES } from "./policies.ts";
import {
  currentSkillRuntime,
  ensureSkill,
  renderSkillMd,
  SKILL_DESCRIPTION,
  SKILL_NAME,
} from "./skill-md.ts";

let root: string;
let script: string;
let rootDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "env-skill-md-"));
  script = join(root, "dist", "skills", "pi-studio-env", "pi-studio-env.mjs");
  mkdirSync(join(root, "dist", "skills", "pi-studio-env"), { recursive: true });
  writeFileSync(script, "export {};\n", "utf-8");
  rootDir = join(root, "storage", "pi-studio-env", "skills");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const options = () => ({
  scriptPath: script,
  rootDir,
  agentDir: join(root, "agent"),
  shellPath: "C:/Tools/git/bin/bash.exe",
});

describe("SKILL.md content", () => {
  it("has a single-line description that cannot be read as the user's block", () => {
    expect(SKILL_DESCRIPTION).not.toContain("\n");
    expect(SKILL_DESCRIPTION).not.toContain("<pi-studio-env");
    const asListed = `<available_skills>\n  <skill>\n    <name>${SKILL_NAME}</name>\n    <description>${SKILL_DESCRIPTION}</description>\n  </skill>\n</available_skills>`;
    expect(detectEnvBlocks(asListed).present).toBe(false);
  });

  it("names the skill after its directory and carries the description in the frontmatter", () => {
    const md = renderSkillMd(options());

    expect(
      md.startsWith(`---\nname: ${SKILL_NAME}\ndescription: ${SKILL_DESCRIPTION}\n---\n`),
    ).toBe(true);
  });

  it("embeds the script, agent directory and shell as quoted forward-slash paths", () => {
    const md = renderSkillMd({
      scriptPath: "C:\\ext\\dist\\skills\\pi-studio-env\\pi-studio-env.mjs",
      agentDir: "C:\\Users\\<user>\\.pi\\agent",
      shellPath: "C:\\Tools\\git\\bin\\bash.exe",
    });

    expect(md).toContain(
      'node "C:/ext/dist/skills/pi-studio-env/pi-studio-env.mjs" --agent-dir "C:/Users/<user>/.pi/agent" --shell "C:/Tools/git/bin/bash.exe"',
    );
  });

  it("starts the script with the extension host executable, as Node.js, when that is Electron", () => {
    const md = renderSkillMd({
      scriptPath: "C:\\ext\\s.mjs",
      agentDir: "/a",
      runtime: { execPath: "C:\\Program Files\\VSCodium\\VSCodium.exe", electron: true },
    });

    expect(md).toContain(
      'ELECTRON_RUN_AS_NODE=1 "C:/Program Files/VSCodium/VSCodium.exe" "C:/ext/s.mjs" --agent-dir "/a"',
    );
  });

  it("starts the script with a plain node executable without the Electron variable", () => {
    const md = renderSkillMd({
      scriptPath: "/p/s.mjs",
      agentDir: "/a",
      runtime: { execPath: "/usr/bin/node", electron: false },
    });

    expect(md).toContain('\n"/usr/bin/node" "/p/s.mjs" --agent-dir "/a"\n');
    expect(md).not.toContain("ELECTRON_RUN_AS_NODE");
  });

  it("reads the runtime of this process", () => {
    expect(currentSkillRuntime()).toEqual({
      execPath: process.execPath,
      electron: Boolean(process.versions.electron),
    });
  });

  it("leaves out --shell when no shell was resolved", () => {
    const md = renderSkillMd({ scriptPath: "/path/to/s.mjs", agentDir: "/path/to/agent" });

    expect(md).toContain('node "/path/to/s.mjs" --agent-dir "/path/to/agent"\n');
    expect(md).not.toContain("--shell");
  });

  it("escapes characters a double-quoted shell argument would expand", () => {
    const md = renderSkillMd({ scriptPath: '/p/a"b$c`d.mjs', agentDir: "/a" });

    expect(md).toContain('"/p/a\\"b\\$c\\`d.mjs"');
  });

  it("tells the model to ask the user before running install with --yes", () => {
    const md = renderSkillMd(options());

    expect(md).toContain("without \\`--yes\\`".replace(/\\/g, ""));
    expect(md).toContain("Only after the user agrees");
    expect(md).toContain("--yes <digest>");
    expect(md).toContain("generate [global|project]");
    expect(md).toContain("install [global|project]");
    expect(md).toContain("check");
  });
});

describe("SKILL.md AGENTS.md initial setup", () => {
  const setupSection = (): string => {
    const md = renderSkillMd(options());
    const start = md.indexOf("\n## AGENTS.md initial setup\n");
    expect(start).toBeGreaterThan(-1);
    const next = md.indexOf("\n## ", start + 1);
    return md.slice(start, next === -1 ? undefined : next);
  };

  it("adds the setup procedure: check, then policy and a choice of what and where, then install one at a time", () => {
    const section = setupSection();
    const check = section.indexOf("`check`");
    const list = section.indexOf("`policy`");
    const choice = section.indexOf("global");
    const install = section.indexOf("--policy <id>");
    const yes = section.indexOf("--yes <digest>");

    expect(check).toBeGreaterThan(-1);
    expect(list).toBeGreaterThan(check);
    expect(choice).toBeGreaterThan(list);
    expect(install).toBeGreaterThan(choice);
    expect(yes).toBeGreaterThan(install);
    expect(section).toContain("one-line description");
    expect(section).toContain("one at a time");
    expect(section).toContain("Only after the user agrees");
  });

  it("gives the environment block a fixed description that the policy list does not carry", () => {
    const section = setupSection().replace(/\s+/g, " ");

    expect(section).toContain(
      "Present the environment block with this fixed description: facts about this machine (shell path dialect, code page, clock) that replace the harness's default body.",
    );
    expect(section).toContain(
      "Present each template with its one-line description from that list.",
    );
  });

  it("has the model point out conflicts with the user's existing text before writing", () => {
    const section = setupSection();

    expect(section).toContain("conflicts with");
    expect(section.indexOf("conflicts with")).toBeLessThan(section.indexOf("--yes <digest>"));
  });

  it("says install prints both paths and warns when the target is a link", () => {
    const section = setupSection();

    expect(section).toContain("both paths");
    expect(section).toContain("link");
  });

  it("lists policy and install --policy next to the other subcommands", () => {
    const md = renderSkillMd(options());
    const list = md.slice(md.indexOf("## Subcommands"), md.indexOf("## install"));

    expect(list).toContain("- `policy [<id>]`");
    expect(list).toContain("- `install [global|project] --policy <id>`");
  });

  it("adds the initial setup to the description in the description's own style", () => {
    expect(SKILL_DESCRIPTION).toContain(
      "AGENTS.md initial setup (shared-checkout, build-output, worktree, long-runs and line-endings rules)",
    );
    expect(SKILL_DESCRIPTION).toContain("machine-environment facts block");
    expect(SKILL_DESCRIPTION).not.toContain("\n");
  });

  it("names every bundled template id in the description, and lists no line endings fact", () => {
    expect(POLICY_TEMPLATES).toHaveLength(5);
    for (const template of POLICY_TEMPLATES) expect(SKILL_DESCRIPTION).toContain(template.id);
    expect(SKILL_DESCRIPTION).toContain("(shell path dialect, console code page, clock)");
  });

  it("states no core.autocrlf fact in the body, and says global and project state the same facts", () => {
    const md = renderSkillMd(options());

    expect(md).not.toContain("core.autocrlf");
    expect(md).toContain("Both\n  targets state the same facts");
  });

  it("keeps the description a plain YAML scalar, which the frontmatter holds unquoted", () => {
    expect(SKILL_DESCRIPTION).not.toMatch(/: |\s#/);
    expect(SKILL_DESCRIPTION.length).toBeLessThanOrEqual(1024);
  });

  it("has no line-start opening tag in the description, listed as the system prompt lists it", () => {
    const lineStart = /^<pi-studio-env/m;
    const asListed = `<available_skills>\n  <skill>\n    <description>${SKILL_DESCRIPTION}</description>\n  </skill>\n</available_skills>`;

    expect(lineStart.test(SKILL_DESCRIPTION)).toBe(false);
    expect(lineStart.test(asListed)).toBe(false);
    expect(detectBlocks(asListed)).toEqual([]);
  });

  it('shows the stop marker as an empty block with id="env" and says an id-less empty tag also stops', () => {
    const md = renderSkillMd(options());

    expect(md).toContain('`<pi-studio-env id="env"></pi-studio-env>`');
    expect(md).not.toContain("`<pi-studio-env></pi-studio-env>`");
    expect(md).toMatch(/without an `id`[^.]*also stops/);
  });

  it("keeps every opening tag in the body off the start of a line, so the body is no user block", () => {
    const md = renderSkillMd(options());

    expect(md).toContain("<pi-studio-env");
    expect(/^<pi-studio-env/m.test(md)).toBe(false);
    expect(detectBlocks(md)).toEqual([]);
    expect(detectEnvBlocks(md).present).toBe(false);
  });
});

describe("SKILL.md notes on where a block counts", () => {
  it("limits the detection to what the harness can see, instead of claiming the whole prompt", () => {
    const md = renderSkillMd(options());

    expect(md).not.toContain("anywhere in the system prompt");
    expect(md).toContain("SYSTEM.md and APPEND_SYSTEM.md count");
    expect(md).toContain(".pi/rules/*.md");
    expect(md).toContain("is not seen");
  });
});

describe("ensureSkill", () => {
  it("writes SKILL.md under <rootDir>/pi-studio-env and returns that directory", () => {
    const placed = ensureSkill(options());

    expect(placed).toEqual({ ok: true, dir: join(rootDir, SKILL_NAME) });
    expect(readFileSync(join(rootDir, SKILL_NAME, "SKILL.md"), "utf-8")).toBe(
      renderSkillMd(options()),
    );
  });

  it("does not rewrite an unchanged file and leaves no temporary file behind", () => {
    ensureSkill(options());
    const file = join(rootDir, SKILL_NAME, "SKILL.md");
    const before = statSync(file).mtimeMs;

    ensureSkill(options());

    expect(statSync(file).mtimeMs).toBe(before);
    expect(readdirSync(join(rootDir, SKILL_NAME))).toEqual(["SKILL.md"]);
  });

  it("rewrites the file when the embedded values change", () => {
    ensureSkill(options());

    ensureSkill({ ...options(), shellPath: undefined });

    expect(readFileSync(join(rootDir, SKILL_NAME, "SKILL.md"), "utf-8")).not.toContain("--shell");
  });

  it("offers nothing, and writes nothing, when the bundled script is missing", () => {
    rmSync(script);

    const placed = ensureSkill(options());

    expect(placed.ok).toBe(false);
    expect(placed.ok === false && placed.reason).toContain("bundled script is missing");
    expect(existsSync(rootDir)).toBe(false);
  });

  it("reports a write failure instead of throwing", () => {
    mkdirSync(join(root, "storage"), { recursive: true });
    writeFileSync(join(root, "storage", "pi-studio-env"), "a file where a directory is needed");

    const placed = ensureSkill(options());

    expect(placed.ok).toBe(false);
    expect(placed.ok === false && placed.reason).toContain("cannot write");
  });
});
