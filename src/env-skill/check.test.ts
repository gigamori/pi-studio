import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diffLines, formatCheck, runCheck } from "./check.ts";
import { fakeDeps, type FakeCall } from "./fake-deps.ts";
import { createObserver, generateBlock } from "./generate.ts";
import { findPolicy, renderPolicyBlock } from "./policies.ts";

const SHELL = "C:/Tools/git/bin/bash.exe";

let root: string;
let agentDir: string;
let projectDir: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "env-skill-check-"));
  agentDir = join(root, "agent");
  projectDir = join(root, "proj");
  cwd = join(projectDir, "sub");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function observer(options: Parameters<typeof fakeDeps>[0] = {}) {
  return createObserver({
    platform: "win32",
    shellPath: SHELL,
    agentDir,
    deps: fakeDeps(options),
  });
}

const check = (observe = observer()) => runCheck({ agentDir, cwd, observe, ceiling: root });

const write = (dir: string, name: string, text: string) =>
  writeFileSync(join(dir, name), text, "utf-8");

describe("diffLines", () => {
  it("lists what only one side carries, each side in its own order", () => {
    expect(diffLines(["a", "b", "c"], ["b", "x", "a"])).toEqual({
      onlyGenerated: ["c"],
      onlyUser: ["x"],
    });
  });

  it("counts a repeated line once per occurrence", () => {
    expect(diffLines(["a", "a"], ["a"])).toEqual({ onlyGenerated: ["a"], onlyUser: [] });
    expect(diffLines(["a"], ["a", "a"])).toEqual({ onlyGenerated: [], onlyUser: ["a"] });
  });
});

describe("check: a block compared with the text generated for its location", () => {
  it("reports a block just generated as up to date, and a block with one line rewritten as differing", async () => {
    const block = await generateBlock(observer(), "global", cwd);
    write(agentDir, "AGENTS.md", `# Mine\n\n${block}\n`);

    const fresh = await check();
    expect(fresh.blocks.map((b) => b.status)).toEqual(["up-to-date"]);
    expect(fresh.warnings).toEqual([]);

    const original = "OS: Windows.";
    expect(block).toContain(original);
    write(agentDir, "AGENTS.md", `# Mine\n\n${block.replace(original, "OS: Windows 11.")}\n`);

    const edited = await check();
    expect(edited.blocks.map((b) => b.status)).toEqual(["differs"]);
    expect(edited.blocks[0]?.onlyUser).toEqual(["OS: Windows 11."]);
    expect(edited.blocks[0]?.onlyGenerated).toEqual([original]);
  });

  it("compares a global block and a project block with the same text, for either file", async () => {
    const o = observer();
    const globalBlock = await generateBlock(o, "global", projectDir);
    const projectBlock = await generateBlock(o, "project", projectDir);
    expect(globalBlock).toBe(projectBlock);

    write(agentDir, "AGENTS.md", `${globalBlock}\n`);
    write(projectDir, "AGENTS.md", `${projectBlock}\n`);
    const matched = await check(o);
    expect(matched.blocks.map((b) => [b.scope, b.status])).toEqual([
      ["global", "up-to-date"],
      ["project", "up-to-date"],
    ]);

    const original = "OS: Windows.";
    write(projectDir, "AGENTS.md", `${projectBlock.replace(original, "OS: Windows 11.")}\n`);
    const edited = await check(o);
    expect(edited.blocks.map((b) => [b.scope, b.status])).toEqual([
      ["global", "up-to-date"],
      ["project", "differs"],
    ]);
  });

  it("names the ancestor as the directory a project block was generated for", async () => {
    const o = observer();
    write(projectDir, "AGENTS.md", `${await generateBlock(o, "project", projectDir)}\n`);

    const report = await check(o);

    expect(report.blocks).toHaveLength(1);
    expect(report.blocks[0]?.factsCwd).toBe(projectDir);
    expect(report.blocks[0]?.status).toBe("up-to-date");
  });

  it.each([
    [
      "the =true form",
      "- core.autocrlf=true: text files check out as CRLF. `edit` preserves a file's line endings; a `write` over an existing file lands as LF (a full-file diff), so prefer `edit`.",
    ],
    [
      "the global form",
      "- core.autocrlf=input in the global git config (a repository can override it): git converts CRLF to LF on commit and does not convert on checkout.",
    ],
    [
      "the is-not-set form",
      "- core.autocrlf is not set (line endings follow .gitattributes, if any).",
    ],
  ])(
    "does not report a block that still carries an old line endings line (%s)",
    async (_name, stale) => {
      const block = await generateBlock(observer(), "global", cwd);
      const withStale = block.replace("\n</pi-studio-env>", `\n${stale}\n</pi-studio-env>`);
      expect(withStale).toContain(stale);

      write(agentDir, "AGENTS.md", `${withStale}\n`);
      const stalePresent = await check();
      expect(stalePresent.blocks.map((b) => b.status)).toEqual(["up-to-date"]);
      expect(stalePresent.blocks[0]?.onlyUser).toEqual([]);

      const other = "- Always say good morning.";
      write(
        agentDir,
        "AGENTS.md",
        `${withStale.replace("\n</pi-studio-env>", `\n${other}\n</pi-studio-env>`)}\n`,
      );
      const differing = await check();
      expect(differing.blocks.map((b) => b.status)).toEqual(["differs"]);
      expect(differing.blocks[0]?.onlyUser).toEqual([other]);
    },
  );

  it("reads a CRLF file the same way as an LF file", async () => {
    const block = await generateBlock(observer(), "global", cwd);
    write(agentDir, "AGENTS.md", `# Mine\n\n${block}\n`.replace(/\n/g, "\r\n"));

    const report = await check();

    expect(report.blocks.map((b) => b.status)).toEqual(["up-to-date"]);
  });

  it("ignores trailing whitespace and blank lines when comparing", async () => {
    const block = await generateBlock(observer(), "global", cwd);
    write(agentDir, "AGENTS.md", `${block.replace(/\n/g, "  \n\n")}\n`);

    expect((await check()).blocks.map((b) => b.status)).toEqual(["up-to-date"]);
  });
});

describe("check: what else it reports", () => {
  it("warns that a directory's AGENTS.md is not read when an override sits beside it, and names the block it holds", async () => {
    const block = await generateBlock(observer(), "project", projectDir);
    write(projectDir, "AGENTS.override.md", "# Override\n");
    write(projectDir, "AGENTS.md", `${block}\n`);

    const report = await check();

    expect(report.blocks).toEqual([]);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]).toContain("AGENTS.md is not read");
    expect(report.warnings[0]).toContain("AGENTS.override.md wins");
    expect(report.warnings[0]).toContain(
      "holds 1 <pi-studio-env> block(s) that never reach the model",
    );
  });

  it("reads the override file's own block", async () => {
    const block = await generateBlock(observer(), "project", projectDir);
    write(projectDir, "AGENTS.override.md", `${block}\n`);
    write(projectDir, "AGENTS.md", "# Plain\n");

    const report = await check();

    expect(report.blocks.map((b) => [b.file.endsWith("AGENTS.override.md"), b.status])).toEqual([
      [true, "up-to-date"],
    ]);
    expect(report.warnings.join("\n")).toContain("AGENTS.md is not read");
  });

  it("reports a missing closing tag, counts it as a body and does not compare it", async () => {
    write(agentDir, "AGENTS.md", "<pi-studio-env>\nOS: Windows.\n");

    const report = await check();

    expect(report.blocks.map((b) => b.status)).toEqual(["unclosed"]);
    expect(report.withBody).toBe(1);
    expect(report.warnings.join("\n")).toContain("no closing tag");
  });

  it("treats an empty block as the stop marker, not as a stale block", async () => {
    write(agentDir, "AGENTS.md", "<pi-studio-env></pi-studio-env>\n");

    const report = await check();

    expect(report.blocks.map((b) => b.status)).toEqual(["empty"]);
    expect(report.withBody).toBe(0);
    expect(formatCheck(report)).toContain("stop marker");
  });

  it("reports several blocks with a body, and an empty one does not count among them", async () => {
    const o = observer();
    write(agentDir, "AGENTS.md", `${await generateBlock(o, "global", cwd)}\n`);
    write(projectDir, "AGENTS.md", `${await generateBlock(o, "project", projectDir)}\n`);

    const two = await check(o);
    expect(two.withBody).toBe(2);
    expect(two.warnings.join("\n")).toContain("2 blocks with a body are delivered");

    write(projectDir, "AGENTS.md", "<pi-studio-env></pi-studio-env>\n");
    const one = await check(o);
    expect(one.withBody).toBe(1);
    expect(one.warnings).toEqual([]);
  });

  it("says so when no context file holds a block", async () => {
    write(agentDir, "AGENTS.md", "# Nothing here\n");

    const report = await check();

    expect(report.blocks).toEqual([]);
    expect(formatCheck(report)).toContain("No environment block");
  });

  it("lists the lines only in the generated text and only in the block in the text report", async () => {
    const block = await generateBlock(observer(), "global", cwd);
    write(agentDir, "AGENTS.md", `${block.replace("OS: Windows.", "OS: Windows 11.")}\n`);

    const text = formatCheck(await check());

    expect(text).toContain("differs from the freshly generated text");
    expect(text).toContain("    - OS: Windows.");
    expect(text).toContain("    + OS: Windows 11.");
  });

  it("observes each location once however many blocks share it", async () => {
    const calls: FakeCall[] = [];
    const o = createObserver({
      platform: "win32",
      shellPath: SHELL,
      agentDir,
      deps: fakeDeps({ codePage: 932, calls }),
    });
    const block = await generateBlock(o, "global", cwd);
    calls.length = 0;
    write(agentDir, "AGENTS.md", `${block}\n\n${block}\n`);

    await check(o);

    expect(calls.filter((c) => c.file === "powershell")).toHaveLength(1);
  });
});

describe("check: the environment block form and policy blocks", () => {
  const POLICY =
    '<pi-studio-env id="shared-checkout">\n## Pi Studio: shared checkout\n- Keep it.\n</pi-studio-env>';

  it('judges an id="env" block by its body and reports no id note', async () => {
    const block = await generateBlock(observer(), "global", cwd);
    write(agentDir, "AGENTS.md", `${block}\n`);

    const report = await check();

    expect(block.startsWith('<pi-studio-env id="env">\n')).toBe(true);
    expect(report.blocks.map((b) => [b.status, b.idless])).toEqual([["up-to-date", false]]);
    expect(formatCheck(report)).not.toContain("no id attribute");
  });

  it('compares only the body: an id-less and an id="env" opening tag with the same body are both up to date', async () => {
    const block = await generateBlock(observer(), "global", cwd);
    const body = block.slice(block.indexOf("\n") + 1, block.lastIndexOf("\n"));

    write(agentDir, "AGENTS.md", `<pi-studio-env>\n${body}\n</pi-studio-env>\n`);
    const idless = await check();
    write(agentDir, "AGENTS.md", `<pi-studio-env id="env">\n${body}\n</pi-studio-env>\n`);
    const tagged = await check();

    expect(idless.blocks.map((b) => b.status)).toEqual(["up-to-date"]);
    expect(tagged.blocks.map((b) => b.status)).toEqual(["up-to-date"]);
  });

  it("notes that an id-less block is read as the environment block and that install can rewrite it", async () => {
    write(agentDir, "AGENTS.md", "<pi-studio-env>\nOS: Windows.\n</pi-studio-env>\n");

    const report = await check();
    const text = formatCheck(report);

    expect(report.blocks.map((b) => [b.status, b.idless])).toEqual([["differs", true]]);
    expect(text).toContain("no id attribute");
    expect(text).toContain("read as the environment block");
    expect(text).toContain('`install` can rewrite it to the `id="env"` form');
  });

  it("does not offer install for an id-less stop marker: it would replace the marker with the generated body", async () => {
    write(agentDir, "AGENTS.md", "<pi-studio-env></pi-studio-env>\n");

    const text = formatCheck(await check());

    expect(text).toContain("no id attribute");
    expect(text).toContain("it stops the harness as it is");
    expect(text).toContain('write `<pi-studio-env id="env"></pi-studio-env>` by hand');
    expect(text).toContain("`install` would replace it with the generated body");
    expect(text).not.toContain("`install` can rewrite");
  });

  it("tells the user to close an unclosed id-less block first instead of offering install", async () => {
    write(agentDir, "AGENTS.md", "<pi-studio-env>\nmine\n");

    const report = await check();
    const text = formatCheck(report);

    expect(report.blocks.map((b) => [b.status, b.idless])).toEqual([["unclosed", true]]);
    expect(text).toContain("no id attribute");
    expect(text).toContain("Close it first");
    expect(text).toContain("`install` refuses a block with no closing tag");
    expect(text).not.toContain("`install` can rewrite");
  });

  it("keeps the stop marker in both forms and notes only the id-less one", async () => {
    write(agentDir, "AGENTS.md", '<pi-studio-env id="env"></pi-studio-env>\n');
    const tagged = await check();
    write(agentDir, "AGENTS.md", "<pi-studio-env></pi-studio-env>\n");
    const idless = await check();

    expect(tagged.blocks.map((b) => [b.status, b.idless])).toEqual([["empty", false]]);
    expect(tagged.withBody).toBe(0);
    expect(formatCheck(tagged)).toContain("stop marker");
    expect(formatCheck(tagged)).not.toContain("no id attribute");
    expect(idless.blocks.map((b) => [b.status, b.idless])).toEqual([["empty", true]]);
    expect(idless.withBody).toBe(0);
  });

  it('reports an unclosed id="env" block', async () => {
    write(agentDir, "AGENTS.md", '<pi-studio-env id="env">\nOS: Windows.\n');

    const report = await check();

    expect(report.blocks.map((b) => [b.status, b.idless])).toEqual([["unclosed", false]]);
    expect(report.withBody).toBe(1);
  });

  it("never compares a policy block as the environment block", async () => {
    write(agentDir, "AGENTS.md", `${POLICY}\n`);

    const report = await check();

    expect(report.blocks).toEqual([]);
    expect(report.withBody).toBe(0);
    expect(report.files.map((f) => f.blocks)).toEqual([0]);
    const text = formatCheck(report);
    expect(text).toContain(
      'No environment block (`<pi-studio-env id="env">`, or one without an id)',
    );
    expect(text).not.toContain("No <pi-studio-env> block");
    expect(text).toContain("environment blocks: 0, policy blocks: 1");
  });

  it("compares the environment block next to a policy block and numbers only environment blocks", async () => {
    const block = await generateBlock(observer(), "global", cwd);
    const other = POLICY.replace("shared-checkout", "worktree");
    write(agentDir, "AGENTS.md", `${POLICY}\n\n${block}\n\n${other}\n`);

    const report = await check();

    expect(report.blocks.map((b) => [b.index, b.status])).toEqual([[1, "up-to-date"]]);
    expect(report.files.map((f) => f.blocks)).toEqual([1]);
    expect(report.withBody).toBe(1);
    expect(report.warnings).toEqual([]);
  });

  it("does not count a policy body toward the several-blocks warning", async () => {
    const block = await generateBlock(observer(), "global", cwd);
    write(agentDir, "AGENTS.md", `${block}\n`);
    write(projectDir, "AGENTS.md", `${POLICY}\n`);

    const report = await check();

    expect(report.withBody).toBe(1);
    expect(report.warnings).toEqual([]);
  });

  it("does not read a policy block's body as a stale environment block", async () => {
    write(
      agentDir,
      "AGENTS.md",
      `${POLICY}\n\n<pi-studio-env>\nUser line only.\n</pi-studio-env>\n`,
    );

    const report = await check();

    expect(report.blocks.map((b) => [b.index, b.status, b.idless])).toEqual([[1, "differs", true]]);
    expect(report.blocks[0]?.onlyUser).toEqual(["User line only."]);
  });
});

describe("check: policy blocks", () => {
  const policyBlock = (id: string) => {
    const found = findPolicy(id);
    if (!found) throw new Error(`no bundled template ${id}`);
    return renderPolicyBlock(found);
  };

  it("reports the current template as up to date", async () => {
    write(agentDir, "AGENTS.md", `# Mine\n\n${policyBlock("shared-checkout")}\n`);

    const report = await check();

    expect(report.policies).toEqual([
      {
        file: join(agentDir, "AGENTS.md"),
        scope: "global",
        index: 1,
        id: "shared-checkout",
        status: "up-to-date",
        onlyGenerated: [],
        onlyUser: [],
      },
    ]);
    expect(report.files.map((f) => f.policyBlocks)).toEqual([1]);
    expect(report.blocks).toEqual([]);
    expect(report.withBody).toBe(0);
  });

  it("reports a template with one line rewritten as differing and lists the lines of both sides", async () => {
    const block = policyBlock("worktree");
    const lines = block.split("\n");
    const original = lines[1] ?? "";
    lines[1] = "- Create git worktrees anywhere you like.";
    write(agentDir, "AGENTS.md", `${lines.join("\n")}\n`);

    const report = await check();

    expect(report.policies.map((p) => p.status)).toEqual(["differs"]);
    expect(report.policies[0]?.onlyGenerated).toEqual([original]);
    expect(report.policies[0]?.onlyUser).toEqual(["- Create git worktrees anywhere you like."]);
    const text = formatCheck(report);
    expect(text).toContain('id "worktree", global): differs from the bundled template');
    expect(text).toContain(`      - ${original}`);
    expect(text).toContain("      + - Create git worktrees anywhere you like.");
  });

  it("does not let an environment-block comparison read a policy block", async () => {
    write(agentDir, "AGENTS.md", `${policyBlock("build-output")}\n`);

    const report = await check();

    expect(report.blocks).toEqual([]);
    expect(report.policies.map((p) => p.status)).toEqual(["up-to-date"]);
  });

  it("reports an empty policy block, a malformed id, an unknown id and an unclosed block", async () => {
    write(
      agentDir,
      "AGENTS.md",
      [
        '<pi-studio-env id="worktree">\n  \n</pi-studio-env>',
        '<pi-studio-env id="Worktree">\n- Mine.\n</pi-studio-env>',
        '<pi-studio-env id="my-own-rule">\n- Mine.\n</pi-studio-env>',
        '<pi-studio-env id="build-output">\n- Open.\n',
      ].join("\n\n"),
    );

    const report = await check();

    expect(report.policies.map((p) => [p.index, p.id, p.status])).toEqual([
      [1, "worktree", "empty"],
      [2, "Worktree", "malformed-id"],
      [3, "my-own-rule", "unknown-id"],
      [4, "build-output", "unclosed"],
    ]);
    for (const p of report.policies) {
      expect(p.onlyGenerated).toEqual([]);
      expect(p.onlyUser).toEqual([]);
    }
    expect(report.warnings.join("\n")).toContain(
      'policy block 4 (id "build-output") has no closing tag',
    );
    const text = formatCheck(report);
    expect(text).toContain("empty block");
    expect(text).toContain('id is not spelled id="<value>"');
    expect(text).toContain("unknown id");
    expect(text).toContain("no closing tag, not compared");
  });

  it('treats an id that is not spelled id="value" as malformed and does not compare it', async () => {
    write(
      agentDir,
      "AGENTS.md",
      [
        "<pi-studio-env id='worktree'>\n- Mine.\n</pi-studio-env>",
        '<pi-studio-env id="">\n- Mine.\n</pi-studio-env>',
        '<pi-studio-env id = "worktree">\n- Mine.\n</pi-studio-env>',
        "<pi-studio-env id=worktree>\n- Mine.\n</pi-studio-env>",
      ].join("\n\n"),
    );

    const report = await check();

    expect(report.policies.map((p) => [p.id, p.status])).toEqual([
      ["worktree", "malformed-id"],
      ["", "malformed-id"],
      ["worktree", "malformed-id"],
      ["worktree", "malformed-id"],
    ]);
    expect(report.warnings).toEqual([]);
  });

  it('names the cause when a malformed id is a spelling of "env"', async () => {
    write(
      agentDir,
      "AGENTS.md",
      [
        "<pi-studio-env id='env'></pi-studio-env>",
        '<pi-studio-env id = "env">\n- Mine.\n</pi-studio-env>',
      ].join("\n\n"),
    );

    const report = await check();
    const text = formatCheck(report);

    expect(report.blocks).toEqual([]);
    expect(report.withBody).toBe(0);
    expect(report.policies.map((p) => [p.id, p.status])).toEqual([
      ["env", "malformed-id"],
      ["env", "malformed-id"],
    ]);
    expect(text).toContain('id is not spelled id="env"');
    expect(text).toContain("not read as the environment block");
    expect(text).toContain("an empty one does not stop the default body");
    expect(text).not.toContain("lowercase letters, digits and hyphens");
    expect(report.warnings).toEqual([]);
  });

  it("describes another malformed id by the spelling rule and not as an environment block problem", async () => {
    write(agentDir, "AGENTS.md", "<pi-studio-env id='worktree'>\n- Mine.\n</pi-studio-env>\n");

    const text = formatCheck(await check());

    expect(text).toContain(
      'id is not spelled id="<value>" with lowercase letters, digits and hyphens, not compared',
    );
    expect(text).not.toContain("not read as the environment block");
  });

  it("does not group a malformed id with the same id spelled correctly", async () => {
    write(
      agentDir,
      "AGENTS.md",
      `<pi-studio-env id='worktree'>\n- Mine.\n</pi-studio-env>\n\n${policyBlock("worktree")}\n`,
    );

    const report = await check();

    expect(report.policies.map((p) => [p.id, p.status])).toEqual([
      ["worktree", "malformed-id"],
      ["worktree", "up-to-date"],
    ]);
    expect(report.warnings).toEqual([]);
  });

  it("reports a repeated unknown id without recommending install --policy", async () => {
    const own = '<pi-studio-env id="my-own-rule">\n- Mine.\n</pi-studio-env>';
    write(agentDir, "AGENTS.md", `${own}\n\n${own}\n`);

    const dup = (await check()).warnings.filter((w) => w.startsWith("policy id "));

    expect(dup).toHaveLength(1);
    expect(dup[0]).toContain('policy id "my-own-rule" appears 2 times');
    expect(dup[0]).not.toContain("install --policy");
  });

  it("reports an id that appears more than once, in one file and across files", async () => {
    write(
      agentDir,
      "AGENTS.md",
      `${policyBlock("worktree")}\n\n${policyBlock("worktree")}\n\n${policyBlock("shared-checkout")}\n`,
    );
    write(projectDir, "AGENTS.md", `${policyBlock("shared-checkout")}\n`);

    const report = await check();

    const dup = report.warnings.filter((w) => w.startsWith("policy id "));
    expect(dup).toHaveLength(2);
    expect(dup[0]).toContain('policy id "worktree" appears 2 times');
    expect(dup[0]).toContain("`install --policy worktree` replaces only the first one in a file");
    expect(dup[1]).toContain('policy id "shared-checkout" appears 2 times');
    expect(dup[1]).toContain(join(projectDir, "AGENTS.md"));
  });

  it("does not report an id that appears once", async () => {
    write(agentDir, "AGENTS.md", `${policyBlock("worktree")}\n\n${policyBlock("build-output")}\n`);

    const report = await check();

    expect(report.warnings).toEqual([]);
  });

  it("numbers policy blocks among the file's policy blocks and keeps the environment block's own numbering", async () => {
    const env = await generateBlock(observer(), "global", cwd);
    write(
      agentDir,
      "AGENTS.md",
      `${policyBlock("worktree")}\n\n${env}\n\n${policyBlock("build-output")}\n`,
    );

    const report = await check();

    expect(report.blocks.map((b) => [b.index, b.status])).toEqual([[1, "up-to-date"]]);
    expect(report.policies.map((p) => [p.index, p.id, p.status])).toEqual([
      [1, "worktree", "up-to-date"],
      [2, "build-output", "up-to-date"],
    ]);
  });

  it("reads CRLF files and policy blocks in project files", async () => {
    write(projectDir, "AGENTS.md", `${policyBlock("worktree")}\n`.replace(/\n/g, "\r\n"));

    const report = await check();

    expect(report.policies.map((p) => [p.scope, p.status])).toEqual([["project", "up-to-date"]]);
  });

  it("names policy blocks in an unread file in the shadowed warning", async () => {
    write(agentDir, "AGENTS.override.md", "# Override\n");
    write(agentDir, "AGENTS.md", `${policyBlock("worktree")}\n`);

    const report = await check();

    expect(report.policies).toEqual([]);
    expect(report.warnings.join("\n")).toContain(
      "It holds 1 <pi-studio-env> block(s) that never reach the model.",
    );
  });

  it("prints a Policy blocks section only when there are policy blocks", async () => {
    write(agentDir, "AGENTS.md", "# Mine\n");
    expect(formatCheck(await check())).not.toContain("Policy blocks:");

    write(agentDir, "AGENTS.md", `${policyBlock("worktree")}\n`);
    const text = formatCheck(await check());
    expect(text).toContain("Policy blocks:");
    expect(text).toContain('policy block 1, id "worktree", global): up to date');
    expect(text).toContain("policy blocks: 1");
  });

  it("keeps the note for an id-less environment block next to a policy block", async () => {
    write(
      agentDir,
      "AGENTS.md",
      `${policyBlock("worktree")}\n\n<pi-studio-env>\nmine\n</pi-studio-env>\n`,
    );

    const report = await check();

    expect(report.blocks.map((b) => b.idless)).toEqual([true]);
    expect(formatCheck(report)).toContain("no id attribute");
  });
});
