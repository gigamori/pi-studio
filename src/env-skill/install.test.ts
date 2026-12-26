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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectBlocks } from "../env-facts/index.ts";
import { runCheck } from "./check.ts";
import { fakeDeps } from "./fake-deps.ts";
import { createObserver, generateBlock } from "./generate.ts";
import {
  applyInstall,
  planDigest,
  planInstall,
  planPolicyInstall,
  realTargetPath,
  samePath,
  unifiedDiff,
} from "./install.ts";
import { probeLinkSupport } from "./link-fixture.ts";
import { findPolicy, renderPolicyBlock } from "./policies.ts";

const SHELL = "C:/Tools/git/bin/bash.exe";

let root: string;
let agentDir: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "env-skill-install-"));
  agentDir = join(root, "agent");
  cwd = join(root, "proj");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const observe = createObserver({
  platform: "win32",
  shellPath: SHELL,
  agentDir: "agent",
  deps: fakeDeps({}),
});

const plan = (target: "global" | "project" = "global") =>
  planInstall({ target, agentDir, cwd, observe });

const read = (dir: string, name: string) => readFileSync(join(dir, name), "utf-8");
const write = (dir: string, name: string, text: string) =>
  writeFileSync(join(dir, name), text, "utf-8");

describe("unifiedDiff", () => {
  it("shows removed and added lines with context and no unchanged lines elsewhere", () => {
    const before = ["1", "2", "3", "4", "5", "6", "7", "8"].join("\n");
    const after = ["1", "2", "3", "4", "X", "6", "7", "8"].join("\n");

    expect(unifiedDiff("f", before, after)).toBe(
      [
        "--- f",
        "+++ f (proposed)",
        "@@ -2,7 +2,7 @@",
        " 2",
        " 3",
        " 4",
        "-5",
        "+X",
        " 6",
        " 7",
        " 8",
      ].join("\n"),
    );
  });

  it("starts a new file's hunk at line 0 with an empty old side", () => {
    expect(unifiedDiff("f", "", "a\nb\n")).toBe(
      ["--- f", "+++ f (proposed)", "@@ -0,0 +1,2 @@", "+a", "+b"].join("\n"),
    );
  });

  it("is empty when nothing changes", () => {
    expect(unifiedDiff("f", "a\nb\n", "a\nb\n")).toBe("");
  });
});

describe("install: what is written and where", () => {
  it("creates AGENTS.md with the block when the directory has no context file", async () => {
    const p = await plan();

    expect(p.action).toBe("append");
    expect(p.created).toBe(true);
    expect(existsSync(join(agentDir, "AGENTS.md"))).toBe(false);
    applyInstall(p);
    const block = await generateBlock(observe, "global", cwd);
    expect(read(agentDir, "AGENTS.md")).toBe(`${block}\n`);
  });

  it("appends after the existing text, separated by one blank line", async () => {
    write(agentDir, "AGENTS.md", "# Mine\nkeep this\n");

    const p = await plan();
    applyInstall(p);

    const block = await generateBlock(observe, "global", cwd);
    expect(read(agentDir, "AGENTS.md")).toBe(`# Mine\nkeep this\n\n${block}\n`);
  });

  it("replaces only the existing block and leaves the text around it alone", async () => {
    const block = await generateBlock(observe, "global", cwd);
    const stale = block.replace("OS: Windows.", "OS: Windows 11.");
    write(agentDir, "AGENTS.md", `before\n\n${stale}\n\nafter\n`);

    const p = await plan();
    expect(p.action).toBe("replace");
    applyInstall(p);

    expect(read(agentDir, "AGENTS.md")).toBe(`before\n\n${block}\n\nafter\n`);
    const report = await runCheck({ agentDir, cwd, observe, ceiling: root });
    expect(report.blocks.map((b) => b.status)).toEqual(["up-to-date"]);
  });

  it("reports no change, and offers nothing to write, when the block is already current", async () => {
    const block = await generateBlock(observe, "global", cwd);
    write(agentDir, "AGENTS.md", `${block}\n`);

    const p = await plan();

    expect(p.action).toBe("none");
    expect(p.next).toBeUndefined();
    expect(() => applyInstall(p)).toThrow("nothing to write");
  });

  it("writes into the CLAUDE.md pi reads rather than creating an AGENTS.md that would hide it", async () => {
    write(agentDir, "CLAUDE.md", "# Claude notes\n");

    const p = await plan();
    applyInstall(p);

    expect(existsSync(join(agentDir, "AGENTS.md"))).toBe(false);
    expect(read(agentDir, "CLAUDE.md")).toContain('<pi-studio-env id="env">');
    expect(read(agentDir, "CLAUDE.md").startsWith("# Claude notes\n")).toBe(true);
    expect(p.warnings.join("\n")).toContain("is the file pi reads");
  });

  it("writes into AGENTS.override.md when one exists, because AGENTS.md would not be read", async () => {
    write(agentDir, "AGENTS.override.md", "# Override\n");
    write(agentDir, "AGENTS.md", "# Plain\n");

    const p = await plan();
    applyInstall(p);

    expect(read(agentDir, "AGENTS.override.md")).toContain('<pi-studio-env id="env">');
    expect(read(agentDir, "AGENTS.md")).toBe("# Plain\n");
  });

  it("targets the working directory for project, with a warning about the tracked file", async () => {
    const p = await plan("project");

    expect(p.targetPath).toBe(join(cwd, "AGENTS.md"));
    expect(p.warnings.join("\n")).toContain("usually tracked");
    const globalPlan = await plan("global");
    expect(globalPlan.warnings.join("\n")).not.toContain("usually tracked");
  });

  it("names only facts the block holds in the project warning", async () => {
    const warning = (await plan("project")).warnings.join("\n");

    expect(warning).toContain("(shell path, file name case, code page)");
    expect(warning).not.toContain("line-ending");
  });

  it("puts a block without a core.autocrlf line into a project file", async () => {
    const projectObserve = createObserver({
      platform: "win32",
      shellPath: SHELL,
      agentDir: "agent",
      deps: fakeDeps({ codePage: 932 }),
    });

    const p = await planInstall({ target: "project", agentDir, cwd, observe: projectObserve });

    expect(p.next).toContain("932 (Shift_JIS)");
    expect(p.next).not.toContain("core.autocrlf");
  });

  it("keeps CRLF line endings and a BOM", async () => {
    write(agentDir, "AGENTS.md", "\ufeff# Mine\r\nkeep\r\n");

    const p = await plan();
    applyInstall(p);

    const written = read(agentDir, "AGENTS.md");
    expect(written.startsWith('\ufeff# Mine\r\nkeep\r\n\r\n<pi-studio-env id="env">\r\n')).toBe(
      true,
    );
    expect(/(^|[^\r])\n/.test(written)).toBe(false);
  });

  it("refuses a file that mixes CRLF and LF, and writes nothing", async () => {
    write(agentDir, "AGENTS.md", "a\r\nb\nc\r\n");

    const p = await plan();

    expect(p.action).toBe("refused");
    expect(p.refusal).toContain("mixes CRLF and LF");
    expect(p.next).toBeUndefined();
  });

  it("refuses to replace a block that has no closing tag", async () => {
    write(agentDir, "AGENTS.md", "<pi-studio-env>\nOS: Windows.\n");

    const p = await plan();

    expect(p.action).toBe("refused");
    expect(p.refusal).toContain("no closing tag");
    expect(read(agentDir, "AGENTS.md")).toBe("<pi-studio-env>\nOS: Windows.\n");
  });

  it('refuses to replace an id="env" block that has no closing tag', async () => {
    const text = '<pi-studio-env id="env">\nOS: Windows.\n';
    write(agentDir, "AGENTS.md", text);

    const p = await plan();

    expect(p.action).toBe("refused");
    expect(p.refusal).toContain("no closing tag");
    expect(p.next).toBeUndefined();
    expect(read(agentDir, "AGENTS.md")).toBe(text);
  });

  it("replaces the first block, leaves the second as it is and says so", async () => {
    write(
      agentDir,
      "AGENTS.md",
      "<pi-studio-env>\nold\n</pi-studio-env>\n\n<pi-studio-env>\nsecond\n</pi-studio-env>\n",
    );

    const p = await plan();
    applyInstall(p);

    const written = read(agentDir, "AGENTS.md");
    expect(written).toContain("<pi-studio-env>\nsecond\n</pi-studio-env>\n");
    expect(written).not.toContain("\nold\n");
    expect(p.warnings.join("\n")).toContain("1 more <pi-studio-env> block(s)");
  });

  it("shows the change as a diff before anything is written", async () => {
    write(agentDir, "AGENTS.md", "# Mine\n");

    const p = await plan();

    expect(p.diff).toContain('+<pi-studio-env id="env">');
    expect(p.diff).toContain(" # Mine");
    expect(read(agentDir, "AGENTS.md")).toBe("# Mine\n");
  });

  it("creates the agent directory when it does not exist yet", async () => {
    const fresh = join(root, "not-yet", "agent");

    const p = await planInstall({ target: "global", agentDir: fresh, cwd, observe });
    applyInstall(p);

    expect(existsSync(join(fresh, "AGENTS.md"))).toBe(true);
  });
});

describe("install: environment block versus policy blocks", () => {
  const POLICY =
    '<pi-studio-env id="shared-checkout">\n## Pi Studio: shared checkout\n- Keep it.\n</pi-studio-env>';
  const OPEN_ENV = '<pi-studio-env id="env">';

  it('writes the id="env" form into a new file', async () => {
    const p = await plan();
    applyInstall(p);

    expect(read(agentDir, "AGENTS.md").startsWith(`${OPEN_ENV}\n`)).toBe(true);
    expect(detectBlocks(read(agentDir, "AGENTS.md")).map((b) => [b.kind, b.id])).toEqual([
      ["env", "env"],
    ]);
  });

  it('replaces an id-less environment block, and the result carries id="env"', async () => {
    write(agentDir, "AGENTS.md", "before\n\n<pi-studio-env>\nold\n</pi-studio-env>\n\nafter\n");

    const p = await plan();
    expect(p.action).toBe("replace");
    applyInstall(p);

    const block = await generateBlock(observe, "global", cwd);
    expect(read(agentDir, "AGENTS.md")).toBe(`before\n\n${block}\n\nafter\n`);
    expect(read(agentDir, "AGENTS.md")).not.toContain("<pi-studio-env>\n");
    expect(p.diff).toContain("-<pi-studio-env>");
    expect(p.diff).toContain(`+${OPEN_ENV}`);
  });

  it('replaces an id="env" block in place', async () => {
    write(agentDir, "AGENTS.md", `${OPEN_ENV}\nold\n</pi-studio-env>\n`);

    const p = await plan();
    applyInstall(p);

    const block = await generateBlock(observe, "global", cwd);
    expect(read(agentDir, "AGENTS.md")).toBe(`${block}\n`);
  });

  it("keeps CRLF when it rewrites an id-less block", async () => {
    write(agentDir, "AGENTS.md", "# Mine\r\n<pi-studio-env>\r\nold\r\n</pi-studio-env>\r\n");

    const p = await plan();
    applyInstall(p);

    const written = read(agentDir, "AGENTS.md");
    expect(written.startsWith(`# Mine\r\n${OPEN_ENV}\r\n`)).toBe(true);
    expect(/(^|[^\r])\n/.test(written)).toBe(false);
  });

  it("does not replace a policy block placed before the environment block", async () => {
    write(agentDir, "AGENTS.md", `${POLICY}\n\n<pi-studio-env>\nold\n</pi-studio-env>\n`);

    const p = await plan();
    expect(p.action).toBe("replace");
    applyInstall(p);

    const block = await generateBlock(observe, "global", cwd);
    expect(read(agentDir, "AGENTS.md")).toBe(`${POLICY}\n\n${block}\n`);
    expect(p.warnings.join("\n")).not.toContain("more <pi-studio-env> block(s)");
  });

  it("does not replace a policy block placed after the environment block", async () => {
    write(agentDir, "AGENTS.md", `${OPEN_ENV}\nold\n</pi-studio-env>\n\n${POLICY}\n`);

    const p = await plan();
    applyInstall(p);

    const block = await generateBlock(observe, "global", cwd);
    expect(read(agentDir, "AGENTS.md")).toBe(`${block}\n\n${POLICY}\n`);
  });

  it("appends after a policy block when the file has no environment block, leaving it untouched", async () => {
    write(agentDir, "AGENTS.md", `# Mine\n\n${POLICY}\n`);

    const p = await plan();
    expect(p.action).toBe("append");
    applyInstall(p);

    const block = await generateBlock(observe, "global", cwd);
    expect(read(agentDir, "AGENTS.md")).toBe(`# Mine\n\n${POLICY}\n\n${block}\n`);
  });

  it("leaves a second environment block as it is and warns, with policy blocks not counted", async () => {
    write(
      agentDir,
      "AGENTS.md",
      `${POLICY}\n\n${OPEN_ENV}\nold\n</pi-studio-env>\n\n<pi-studio-env>\nsecond\n</pi-studio-env>\n`,
    );

    const p = await plan();
    applyInstall(p);

    const written = read(agentDir, "AGENTS.md");
    expect(written).toContain(`${POLICY}\n\n`);
    expect(written).toContain("<pi-studio-env>\nsecond\n</pi-studio-env>\n");
    expect(written).not.toContain("\nold\n");
    expect(p.warnings.join("\n")).toContain("1 more <pi-studio-env> block(s)");
  });

  it("refuses to append when an unclosed policy block would absorb the new block", async () => {
    const text = '# Mine\n\n<pi-studio-env id="shared-checkout">\n## Pi Studio: shared checkout\n';
    write(agentDir, "AGENTS.md", text);

    const p = await plan();

    expect(p.action).toBe("refused");
    expect(p.refusal).toContain("no closing tag");
    expect(p.next).toBeUndefined();
    expect(p.diff).toBe("");
    expect(read(agentDir, "AGENTS.md")).toBe(text);
  });

  it("refuses when an unclosed policy block absorbs a later, also unclosed, environment block", async () => {
    const text = `<pi-studio-env id="shared-checkout">\n- Keep it.\n\n${OPEN_ENV}\nmine\n`;
    write(agentDir, "AGENTS.md", text);

    const p = await plan();

    expect(p.action).toBe("refused");
    expect(p.refusal).toContain("no closing tag");
    expect(read(agentDir, "AGENTS.md")).toBe(text);
  });

  it("replaces a closed environment block even when an unclosed policy block follows it", async () => {
    const tail = '<pi-studio-env id="worktree">\n- Open.\n';
    write(agentDir, "AGENTS.md", `${OPEN_ENV}\nold\n</pi-studio-env>\n\n${tail}`);

    const p = await plan();
    expect(p.action).toBe("replace");
    applyInstall(p);

    const block = await generateBlock(observe, "global", cwd);
    expect(read(agentDir, "AGENTS.md")).toBe(`${block}\n\n${tail}`);
  });

  it('reports an install over an up-to-date id="env" block as no change', async () => {
    const block = await generateBlock(observe, "global", cwd);
    write(agentDir, "AGENTS.md", `${POLICY}\n\n${block}\n`);

    const p = await plan();

    expect(p.action).toBe("none");
    expect(p.next).toBeUndefined();
  });

  it("is read back as up-to-date by check after a replace", async () => {
    write(agentDir, "AGENTS.md", `${POLICY}\n\n<pi-studio-env>\nold\n</pi-studio-env>\n`);

    applyInstall(await plan());

    const report = await runCheck({ agentDir, cwd, observe, ceiling: root });
    expect(report.blocks.map((b) => [b.status, b.idless])).toEqual([["up-to-date", false]]);
  });
});

function template(id: string) {
  const found = findPolicy(id);
  if (!found) throw new Error(`no bundled template ${id}`);
  return found;
}

const policyPlan = (id: string, target: "global" | "project" = "global") =>
  planPolicyInstall({ template: template(id), target, agentDir, cwd });

const blockOf = (id: string) => renderPolicyBlock(template(id));

describe("install --policy: what is written and where", () => {
  const OTHER = '<pi-studio-env id="worktree">\n- Mine.\n</pi-studio-env>';
  const OLD_SHARED =
    '<pi-studio-env id="shared-checkout">\n## Pi Studio: shared checkout\n- Old.\n</pi-studio-env>';

  it("creates AGENTS.md holding only the template's block", async () => {
    const p = await policyPlan("shared-checkout");

    expect(p.action).toBe("append");
    expect(p.created).toBe(true);
    expect(existsSync(join(agentDir, "AGENTS.md"))).toBe(false);
    applyInstall(p);
    expect(read(agentDir, "AGENTS.md")).toBe(`${blockOf("shared-checkout")}\n`);
  });

  it("appends after the existing text, separated by one blank line, and touches nothing else", async () => {
    const env = await generateBlock(observe, "global", cwd);
    const before = `# Mine\nkeep this\n\n${env}\n\n${OTHER}\n`;
    write(agentDir, "AGENTS.md", before);

    const p = await policyPlan("build-output");
    expect(p.action).toBe("append");
    applyInstall(p);

    expect(read(agentDir, "AGENTS.md")).toBe(`${before}\n${blockOf("build-output")}\n`);
  });

  it("replaces the first block with that id and leaves the text and blocks around it alone", async () => {
    const env = await generateBlock(observe, "global", cwd);
    write(agentDir, "AGENTS.md", `before\n\n${env}\n\n${OLD_SHARED}\n\n${OTHER}\n\nafter\n`);

    const p = await policyPlan("shared-checkout");
    expect(p.action).toBe("replace");
    applyInstall(p);

    expect(read(agentDir, "AGENTS.md")).toBe(
      `before\n\n${env}\n\n${blockOf("shared-checkout")}\n\n${OTHER}\n\nafter\n`,
    );
  });

  it("replaces only the first of several blocks with the same id and warns about the rest", async () => {
    const second = '<pi-studio-env id="shared-checkout">\n- Second.\n</pi-studio-env>';
    write(agentDir, "AGENTS.md", `${OLD_SHARED}\n\n${second}\n`);

    const p = await policyPlan("shared-checkout");
    applyInstall(p);

    expect(read(agentDir, "AGENTS.md")).toBe(`${blockOf("shared-checkout")}\n\n${second}\n`);
    expect(p.warnings.join("\n")).toContain(
      '1 more <pi-studio-env id="shared-checkout"> block(s) with the same id',
    );
  });

  it("does not add a second block when run twice: the second plan changes nothing", async () => {
    write(agentDir, "AGENTS.md", "# Mine\n");

    applyInstall(await policyPlan("worktree"));
    const again = await policyPlan("worktree");
    expect(again.action).toBe("none");
    expect(again.next).toBeUndefined();
    const written = read(agentDir, "AGENTS.md");
    expect(written).toBe(`# Mine\n\n${blockOf("worktree")}\n`);
    expect(detectBlocks(written).filter((b) => b.id === "worktree")).toHaveLength(1);
  });

  it("does not replace the environment block or a block with another id: it appends", async () => {
    const env = '<pi-studio-env id="env">\nmine\n</pi-studio-env>';
    write(agentDir, "AGENTS.md", `${env}\n\n${OTHER}\n`);

    const p = await policyPlan("shared-checkout");
    expect(p.action).toBe("append");
    applyInstall(p);

    expect(read(agentDir, "AGENTS.md")).toBe(
      `${env}\n\n${OTHER}\n\n${blockOf("shared-checkout")}\n`,
    );
  });

  it.each([
    ["single quotes", "<pi-studio-env id='worktree'>\n- Mine.\n</pi-studio-env>"],
    ["no quotes", "<pi-studio-env id=worktree>\n- Mine.\n</pi-studio-env>"],
    ["spaces around =", '<pi-studio-env id = "worktree">\n- Mine.\n</pi-studio-env>'],
  ])("does not replace a block whose id is spelled with %s: it appends", async (_name, other) => {
    write(agentDir, "AGENTS.md", `${other}\n`);

    const p = await policyPlan("worktree");
    expect(p.action).toBe("append");
    expect(p.warnings.join("\n")).toContain('1 block(s) spell the id "worktree" differently');
    applyInstall(p);

    expect(read(agentDir, "AGENTS.md")).toBe(`${other}\n\n${blockOf("worktree")}\n`);
  });

  it.each([
    ["single quotes", "<pi-studio-env id='env'></pi-studio-env>"],
    ["spaces around =", '<pi-studio-env id = "env">\nmine\n</pi-studio-env>'],
  ])(
    "warns that a block whose id is spelled with %s is not the environment block, and appends",
    async (_name, other) => {
      write(agentDir, "AGENTS.md", `${other}\n`);

      const p = await plan();

      expect(p.action).toBe("append");
      expect(p.warnings.join("\n")).toContain('1 block(s) spell the id "env" differently');
      expect(p.warnings.join("\n")).toContain('not id="env"');
    },
  );

  it("gives no spelling warning for blocks that are spelled as they should be", async () => {
    const env = '<pi-studio-env id="env">\nmine\n</pi-studio-env>';
    write(agentDir, "AGENTS.md", `${env}\n\n${OTHER}\n`);

    const envPlan = await plan();
    const policy = await policyPlan("worktree");

    expect(envPlan.warnings.join("\n")).not.toContain("spell the id");
    expect(policy.warnings.join("\n")).not.toContain("spell the id");
  });

  it("leaves an id-less environment block as it is", async () => {
    const idless = "<pi-studio-env>\nmine\n</pi-studio-env>";
    write(agentDir, "AGENTS.md", `${idless}\n`);

    applyInstall(await policyPlan("worktree"));

    expect(read(agentDir, "AGENTS.md")).toBe(`${idless}\n\n${blockOf("worktree")}\n`);
  });

  it("keeps CRLF on append and on replace", async () => {
    const crlf = (text: string) => text.replace(/\n/g, "\r\n");
    write(agentDir, "AGENTS.md", "# Mine\r\nkeep\r\n");
    applyInstall(await policyPlan("worktree"));
    let written = read(agentDir, "AGENTS.md");
    expect(written).toBe(`# Mine\r\nkeep\r\n\r\n${crlf(blockOf("worktree"))}\r\n`);
    expect(/(^|[^\r])\n/.test(written)).toBe(false);

    write(agentDir, "AGENTS.md", `# Mine\r\n${crlf(OTHER)}\r\n`);
    applyInstall(await policyPlan("worktree"));
    written = read(agentDir, "AGENTS.md");
    expect(written).toBe(`# Mine\r\n${crlf(blockOf("worktree"))}\r\n`);
  });

  it("keeps a BOM, with LF and with CRLF", async () => {
    write(agentDir, "AGENTS.md", "\ufeff# Mine\n");
    applyInstall(await policyPlan("worktree"));
    expect(read(agentDir, "AGENTS.md")).toBe(`\ufeff# Mine\n\n${blockOf("worktree")}\n`);

    write(agentDir, "AGENTS.md", "\ufeff# Mine\r\n");
    applyInstall(await policyPlan("worktree"));
    const written = read(agentDir, "AGENTS.md");
    expect(written.startsWith("\ufeff# Mine\r\n\r\n<pi-studio-env")).toBe(true);
    expect(/(^|[^\r])\n/.test(written.slice(1))).toBe(false);
  });

  it("refuses a file that mixes CRLF and LF, and writes nothing", async () => {
    const text = "# Mine\r\nkeep\nmixed\r\n";
    write(agentDir, "AGENTS.md", text);

    const p = await policyPlan("worktree");

    expect(p.action).toBe("refused");
    expect(p.refusal).toContain("mixes CRLF and LF");
    expect(p.next).toBeUndefined();
    expect(read(agentDir, "AGENTS.md")).toBe(text);
  });

  it("refuses when the block with that id has no closing tag", async () => {
    const text = '# Mine\n\n<pi-studio-env id="worktree">\n- Open.\n';
    write(agentDir, "AGENTS.md", text);

    const p = await policyPlan("worktree");

    expect(p.action).toBe("refused");
    expect(p.refusal).toContain("no closing tag");
    expect(p.next).toBeUndefined();
    expect(p.diff).toBe("");
    expect(read(agentDir, "AGENTS.md")).toBe(text);
  });

  it.each([
    ["an unclosed block with another id", '<pi-studio-env id="shared-checkout">\n- Open.\n'],
    ["an unclosed environment block", '<pi-studio-env id="env">\nmine\n'],
    ["an unclosed id-less block", "<pi-studio-env>\nmine\n"],
  ])("refuses to append when the file holds %s", async (_name, tail) => {
    const text = `# Mine\n\n${tail}`;
    write(agentDir, "AGENTS.md", text);

    const p = await policyPlan("worktree");

    expect(p.action).toBe("refused");
    expect(p.refusal).toContain("no closing tag");
    expect(p.next).toBeUndefined();
    expect(read(agentDir, "AGENTS.md")).toBe(text);
  });

  it("replaces a closed block of its id even when an unclosed block follows", async () => {
    const tail = '<pi-studio-env id="build-output">\n- Open.\n';
    write(agentDir, "AGENTS.md", `${OLD_SHARED}\n\n${tail}`);

    const p = await policyPlan("shared-checkout");
    expect(p.action).toBe("replace");
    applyInstall(p);

    expect(read(agentDir, "AGENTS.md")).toBe(`${blockOf("shared-checkout")}\n\n${tail}`);
  });

  it("writes the file pi reads in the directory, not a new AGENTS.md", async () => {
    write(agentDir, "CLAUDE.md", "# Claude\n");

    const p = await policyPlan("worktree");
    applyInstall(p);

    expect(p.targetPath).toBe(join(agentDir, "CLAUDE.md"));
    expect(existsSync(join(agentDir, "AGENTS.md"))).toBe(false);
    expect(read(agentDir, "CLAUDE.md")).toBe(`# Claude\n\n${blockOf("worktree")}\n`);
    expect(p.warnings.join("\n")).toContain("an AGENTS.md would not be read");
  });

  it("writes into the project directory for the project target, without the machine-facts warning", async () => {
    const p = await policyPlan("worktree", "project");
    applyInstall(p);

    expect(read(cwd, "AGENTS.md")).toBe(`${blockOf("worktree")}\n`);
    expect(existsSync(join(agentDir, "AGENTS.md"))).toBe(false);
    expect(p.warnings.join("\n")).not.toContain("facts about this machine");
  });

  it("is read back by check as one up-to-date policy block", async () => {
    write(agentDir, "AGENTS.md", `${OLD_SHARED}\n`);

    applyInstall(await policyPlan("shared-checkout"));

    const report = await runCheck({ agentDir, cwd, observe, ceiling: root });
    expect(report.policies.map((q) => [q.id, q.status])).toEqual([
      ["shared-checkout", "up-to-date"],
    ]);
  });
});

describe("install --policy: the plan digest", () => {
  it("is the same for the same file and template, and differs by template and by file content", async () => {
    write(agentDir, "AGENTS.md", "# Mine\n");

    const a = planDigest(await policyPlan("worktree"));
    expect(planDigest(await policyPlan("worktree"))).toBe(a);
    expect(planDigest(await policyPlan("build-output"))).not.toBe(a);
    write(agentDir, "AGENTS.md", "# Mine, edited\n");
    expect(planDigest(await policyPlan("worktree"))).not.toBe(a);
  });

  it("differs from the digest of the environment block plan for the same file", async () => {
    write(agentDir, "AGENTS.md", "# Mine\n");

    expect(planDigest(await policyPlan("worktree"))).not.toBe(planDigest(await plan()));
  });
});

describe("samePath", () => {
  it("ignores letter case and separator style on win32", () => {
    expect(
      samePath("C:\\Users\\Me\\agent\\AGENTS.md", "c:/users/me/AGENT/agents.md", "win32"),
    ).toBe(true);
    expect(samePath("C:\\a\\b\\", "C:/a/b", "win32")).toBe(true);
  });

  it("tells different paths apart on win32", () => {
    expect(samePath("C:\\a\\b", "C:\\a\\c", "win32")).toBe(false);
    expect(samePath("C:\\a\\b", "D:\\a\\b", "win32")).toBe(false);
  });

  it("does not ignore letter case elsewhere", () => {
    expect(samePath("/a/B", "/a/b", "linux")).toBe(false);
    expect(samePath("/a/b/", "/a/b", "linux")).toBe(true);
  });
});

describe("realTargetPath", () => {
  it("joins the parent's real path and the file name when the file does not exist", () => {
    const missing = join(root, "agent", "AGENTS.md");

    expect(
      samePath(realTargetPath(missing), join(realpathSync.native(root), "agent", "AGENTS.md")),
    ).toBe(true);
  });

  it("goes up to the nearest existing directory when the parent is missing too", () => {
    const missing = join(root, "not", "yet", "AGENTS.md");

    expect(
      samePath(realTargetPath(missing), join(realpathSync.native(root), "not", "yet", "AGENTS.md")),
    ).toBe(true);
  });
});

const links = probeLinkSupport();
if (!links.files || !links.directories) {
  console.warn(`env-skill link tests: some cases skipped (${links.reason})`);
}

const SHORT_NAME_ROOT = "C:\\PROGRA~1";
const shortNamesExpand = (() => {
  if (process.platform !== "win32") return false;
  try {
    return realpathSync.native(SHORT_NAME_ROOT) !== SHORT_NAME_ROOT;
  } catch {
    return false;
  }
})();
if (process.platform === "win32" && !shortNamesExpand) {
  console.warn(
    `env-skill link tests: the 8.3 case is skipped (${SHORT_NAME_ROOT} does not resolve)`,
  );
}

describe("install: a link on the way to the context file", () => {
  let real: string;
  let realDir: string;

  beforeEach(() => {
    real = realpathSync.native(root);
    realDir = join(real, "elsewhere");
    mkdirSync(realDir);
  });

  const linkedFile = (name: string) => {
    const target = join(realDir, name);
    writeFileSync(target, "# Shared\n", "utf-8");
    symlinkSync(target, join(agentDir, "AGENTS.md"), "file");
    return target;
  };

  const linkedDir = () => {
    const linkDir = join(real, "linked-agent");
    symlinkSync(realDir, linkDir, "junction");
    return linkDir;
  };

  const policyAt = (dir: string, target: "global" | "project" = "global") =>
    planPolicyInstall({
      template: template("worktree"),
      target,
      agentDir: target === "global" ? dir : agentDir,
      cwd: target === "global" ? cwd : dir,
    });

  it("shows no real path and no warning when nothing is linked", async () => {
    const dir = join(real, "plain");
    mkdirSync(dir);
    write(dir, "AGENTS.md", "# Mine\n");

    const plans = [
      await planInstall({ target: "global", agentDir: dir, cwd, observe }),
      await policyAt(dir),
    ];

    for (const x of plans) {
      expect(x.realPath).toBeUndefined();
      expect(x.warnings.join("\n")).not.toContain("through a link");
    }
  });

  it("shows no real path and no warning for a file that does not exist yet", async () => {
    const dir = join(real, "fresh");
    mkdirSync(dir);

    const p = await planInstall({ target: "global", agentDir: dir, cwd, observe });

    expect(p.created).toBe(true);
    expect(p.realPath).toBeUndefined();
    expect(p.warnings).toEqual([]);
  });

  it.skipIf(!links.files)("reports both paths when the context file is a symlink", async () => {
    const target = linkedFile("CLAUDE.md");

    const plans = [await plan(), await policyAt(agentDir)];

    for (const p of plans) {
      expect(p.targetPath).toBe(join(agentDir, "AGENTS.md"));
      expect(p.realPath).toBe(target);
      const warning = p.warnings.find((w) => w.includes("through a link"));
      expect(warning).toContain(join(agentDir, "AGENTS.md"));
      expect(warning).toContain(target);
      expect(warning).toContain("Other programs may read the same file");
    }
  });

  it.skipIf(!links.files)(
    "writes through the symlink and keeps the plan keyed by the link path",
    async () => {
      const target = linkedFile("CLAUDE.md");

      const p = await policyAt(agentDir);
      expect(planDigest(p)).toMatch(/^[0-9a-f]{16}$/);
      applyInstall(p);

      expect(lstatSync(join(agentDir, "AGENTS.md")).isSymbolicLink()).toBe(true);
      expect(readFileSync(target, "utf-8")).toBe(`# Shared\n\n${blockOf("worktree")}\n`);
      expect((await policyAt(agentDir)).action).toBe("none");
    },
  );

  it.skipIf(!links.directories)(
    "reports both paths when the parent directory is a link and the file exists",
    async () => {
      const linkDir = linkedDir();
      writeFileSync(join(realDir, "AGENTS.md"), "# Shared\n", "utf-8");

      const plans = [
        await planInstall({ target: "global", agentDir: linkDir, cwd, observe }),
        await policyAt(linkDir),
      ];

      for (const p of plans) {
        expect(p.targetPath).toBe(join(linkDir, "AGENTS.md"));
        expect(p.realPath).toBe(join(realDir, "AGENTS.md"));
        const warning = p.warnings.find((w) => w.includes("through a link"));
        expect(warning).toContain(join(linkDir, "AGENTS.md"));
        expect(warning).toContain(join(realDir, "AGENTS.md"));
        expect(warning).toContain("Other programs may read the same file");
      }
    },
  );

  it.skipIf(!links.directories)(
    "reports the parent's real path joined with the name when the file is new",
    async () => {
      const linkDir = linkedDir();

      const p = await policyAt(linkDir);

      expect(p.created).toBe(true);
      expect(p.realPath).toBe(join(realDir, "AGENTS.md"));
      applyInstall(p);
      expect(readFileSync(join(realDir, "AGENTS.md"), "utf-8")).toBe(`${blockOf("worktree")}\n`);
    },
  );

  it.skipIf(!links.directories)("reports the link for the project target too", async () => {
    const linkDir = linkedDir();

    const p = await planInstall({ target: "project", agentDir, cwd: linkDir, observe });

    expect(p.realPath).toBe(join(realDir, "AGENTS.md"));
    expect(p.warnings.join("\n")).toContain("Other programs may read the same file");
  });

  it.skipIf(!links.files)("follows a symlink whose target does not exist yet", async () => {
    const target = join(realDir, "NEW.md");
    symlinkSync(target, join(agentDir, "AGENTS.md"), "file");

    const p = await policyAt(agentDir);

    expect(p.realPath).toBe(target);
    expect(p.warnings.join("\n")).toContain(target);
  });

  it.skipIf(!shortNamesExpand)(
    "treats an agent directory spelled with an 8.3 short name as no link",
    async () => {
      const dir = join(SHORT_NAME_ROOT, `env-skill-no-such-dir-${process.pid}`);
      expect(existsSync(dir)).toBe(false);

      const p = await policyAt(dir);

      expect(p.created).toBe(true);
      expect(p.realPath).toBeUndefined();
      expect(p.warnings.join("\n")).not.toContain("through a link");
      expect(samePath(realTargetPath(join(dir, "AGENTS.md")), join(dir, "AGENTS.md"))).toBe(true);
    },
  );

  it.skipIf(process.platform !== "win32")(
    "treats a path that differs from the real one only in letter case as no link",
    async () => {
      const dir = join(real, "Case-Dir");
      mkdirSync(dir);
      write(dir, "AGENTS.md", "# Mine\n");

      const p = await policyAt(dir.toUpperCase());

      expect(p.targetPath.toLowerCase()).toBe(join(dir, "AGENTS.md").toLowerCase());
      expect(p.realPath).toBeUndefined();
      expect(p.warnings.join("\n")).not.toContain("through a link");
    },
  );
});
