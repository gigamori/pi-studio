import { describe, expect, it } from "vitest";
import {
  bodiesContain,
  detectBlocks,
  detectEnvBlocks,
  locateBlocks,
  locateEnvBlocks,
} from "./detect.ts";
import { renderBlock } from "./render.ts";

describe("detectEnvBlocks — where the tag counts", () => {
  it("matches an opening tag at the start of a line", () => {
    const d = detectEnvBlocks("intro\n<pi-studio-env>\nbody\n</pi-studio-env>\noutro");
    expect(d.present).toBe(true);
    expect(d.blocks).toHaveLength(1);
    expect(d.blocks[0]?.body).toBe("\nbody\n");
  });

  it("matches a tag at the very start of the prompt", () => {
    expect(detectEnvBlocks("<pi-studio-env>x</pi-studio-env>").present).toBe(true);
  });

  it("does not match a mention inside a sentence or inline code", () => {
    expect(detectEnvBlocks("Put a <pi-studio-env> block in AGENTS.md.").present).toBe(false);
    expect(detectEnvBlocks("Use `<pi-studio-env>` for it.").present).toBe(false);
    expect(detectEnvBlocks("  <pi-studio-env>indented</pi-studio-env>").present).toBe(false);
  });

  it("matches a line-leading tag inside a code fence", () => {
    const d = detectEnvBlocks("```\n<pi-studio-env>\nexample\n</pi-studio-env>\n```");
    expect(d.present).toBe(true);
    expect(d.hasBody).toBe(true);
  });

  it("does not match a tag that only shares the prefix", () => {
    expect(detectEnvBlocks("<pi-studio-env-other>\nx").present).toBe(false);
    expect(detectEnvBlocks("<env-preamble>\nx\n</env-preamble>").present).toBe(false);
  });

  it("matches with attributes and reads none of them", () => {
    const d = detectEnvBlocks('<pi-studio-env v="1" facts="x">\nbody\n</pi-studio-env>');
    expect(d.present).toBe(true);
    expect(d.blocks[0]?.body).toBe("\nbody\n");
  });

  it("matches the output of renderBlock exactly once", () => {
    const block = renderBlock({ platform: "linux" });
    const d = detectEnvBlocks(`base\n${block}\nafter`);
    expect(d.blocks).toHaveLength(1);
    expect(d.hasBody).toBe(true);
  });

  it("reports nothing for a prompt without the tag", () => {
    expect(detectEnvBlocks("plain system prompt")).toEqual({
      blocks: [],
      present: false,
      hasBody: false,
    });
  });
});

describe("detectEnvBlocks — block range and empty body", () => {
  it("treats a whitespace-only closed block as empty", () => {
    const d = detectEnvBlocks("<pi-studio-env></pi-studio-env>");
    expect(d.present).toBe(true);
    expect(d.hasBody).toBe(false);
    expect(d.blocks[0]).toEqual({ body: "", closed: true, empty: true });
    expect(detectEnvBlocks("<pi-studio-env>\n \t\n</pi-studio-env>").hasBody).toBe(false);
  });

  it("treats a block without a closing tag as having a body", () => {
    const d = detectEnvBlocks("<pi-studio-env>\nno close here");
    expect(d.blocks[0]?.closed).toBe(false);
    expect(d.blocks[0]?.empty).toBe(false);
    expect(d.hasBody).toBe(true);
  });

  it("treats an unclosed opening tag with nothing after it as having a body", () => {
    expect(detectEnvBlocks("<pi-studio-env>").hasBody).toBe(true);
  });

  it("ends the block at the first closing tag after the opening tag", () => {
    const d = detectEnvBlocks("<pi-studio-env>\na\n</pi-studio-env>\ntext\n</pi-studio-env>");
    expect(d.blocks).toHaveLength(1);
    expect(d.blocks[0]?.body).toBe("\na\n");
  });

  it("ignores a closing tag that comes before the opening tag", () => {
    const d = detectEnvBlocks("</pi-studio-env>\n<pi-studio-env>\nbody\n</pi-studio-env>");
    expect(d.blocks).toHaveLength(1);
    expect(d.blocks[0]?.body).toBe("\nbody\n");
  });
});

describe("detectEnvBlocks — several blocks", () => {
  const empty = "<pi-studio-env></pi-studio-env>";
  const filled = "<pi-studio-env>\nfacts\n</pi-studio-env>";

  it("is empty only when every block is empty", () => {
    const allEmpty = detectEnvBlocks(`${empty}\nmiddle\n${empty}`);
    expect(allEmpty.blocks).toHaveLength(2);
    expect(allEmpty.hasBody).toBe(false);
  });

  it("has a body as soon as one block has one (empty first, filled second)", () => {
    const d = detectEnvBlocks(`${empty}\nmiddle\n${filled}`);
    expect(d.blocks).toHaveLength(2);
    expect(d.hasBody).toBe(true);
  });

  it("adding a filled block to an all-empty prompt flips empty to has-body", () => {
    const before = detectEnvBlocks(`${empty}\n${empty}`);
    const after = detectEnvBlocks(`${empty}\n${empty}\n${filled}`);
    expect(before.hasBody).toBe(false);
    expect(after.hasBody).toBe(true);
  });

  it("has a body when the filled block comes first", () => {
    expect(detectEnvBlocks(`${filled}\n${empty}`).hasBody).toBe(true);
  });

  it("lets an unclosed block absorb a later opening tag", () => {
    const d = detectEnvBlocks("<pi-studio-env>\nfirst\n<pi-studio-env></pi-studio-env>");
    expect(d.blocks).toHaveLength(1);
    expect(d.blocks[0]?.closed).toBe(true);
  });
});

describe("bodiesContain", () => {
  const line = "bash is WSL, not Git Bash/MSYS: use /mnt/c/...";

  it("is true when a block's body holds the text", () => {
    const d = detectEnvBlocks(`<pi-studio-env>\n${line}\n</pi-studio-env>`);
    expect(bodiesContain(d, line)).toBe(true);
  });

  it("is false when the text sits outside every block", () => {
    const d = detectEnvBlocks(`${line}\n<pi-studio-env>\nother\n</pi-studio-env>`);
    expect(bodiesContain(d, line)).toBe(false);
  });

  it("looks at every block, not only the first", () => {
    const d = detectEnvBlocks(
      `<pi-studio-env>\nother\n</pi-studio-env>\n<pi-studio-env>\n${line}\n</pi-studio-env>`,
    );
    expect(bodiesContain(d, line)).toBe(true);
  });

  it("is false when there is no block", () => {
    expect(bodiesContain(detectEnvBlocks(line), line)).toBe(false);
  });
});

describe("detectBlocks — classification by id", () => {
  const policy = (attrs: string, body = "\nrule\n") =>
    `<pi-studio-env ${attrs}>${body}</pi-studio-env>`;

  it("reads a block without an id as an environment block", () => {
    const [b] = detectBlocks("<pi-studio-env>\nbody\n</pi-studio-env>");
    expect(b).toEqual({ body: "\nbody\n", closed: true, empty: false, kind: "env", id: undefined });
  });

  it('reads id="env" as an environment block and returns the raw id', () => {
    const [b] = detectBlocks('<pi-studio-env id="env">\nbody\n</pi-studio-env>');
    expect(b?.kind).toBe("env");
    expect(b?.id).toBe("env");
  });

  it("reads any other id as a policy block with the raw id", () => {
    const blocks = detectBlocks(
      [policy('id="git-worktrees"'), policy('id="shared-checkout"'), policy('id="a1-b2"')].join(
        "\n",
      ),
    );
    expect(blocks.map((b) => [b.kind, b.id])).toEqual([
      ["policy", "git-worktrees"],
      ["policy", "shared-checkout"],
      ["policy", "a1-b2"],
    ]);
  });

  it.each([
    ['id="Env"', "Env"],
    ['id="ENV"', "ENV"],
    ["id='env'", "env"],
    ["id='git'", "git"],
    ['id=""', ""],
    ['id="has space"', "has space"],
    ['id="under_score"', "under_score"],
    ["id=env", "env"],
    ["id=", ""],
    ['id = "env"', "env"],
    ['id ="env"', "env"],
    ['id="env "', "env "],
    ['id="env2"', "env2"],
  ])("reads %s as a policy block", (attrs, id) => {
    const [b] = detectBlocks(policy(attrs));
    expect(b?.kind).toBe("policy");
    expect(b?.id).toBe(id);
  });

  it("reads only the id attribute and ignores the others", () => {
    const kinds = (attrs: string) => detectBlocks(policy(attrs)).map((b) => b.kind);
    expect(kinds('v="1" id="env" facts="x"')).toEqual(["env"]);
    expect(kinds('v="1" facts="x"')).toEqual(["env"]);
    expect(kinds('data-id="x"')).toEqual(["env"]);
    expect(kinds('class="id=x"')).toEqual(["env"]);
    expect(kinds('v="1" id="rules" facts="x"')).toEqual(["policy"]);
  });

  it("classifies a self-closing-looking tag by its id too", () => {
    expect(detectBlocks('<pi-studio-env id="env"/>\nx\n</pi-studio-env>')[0]?.kind).toBe("env");
    expect(detectBlocks('<pi-studio-env id="rules"/>\nx\n</pi-studio-env>')[0]?.kind).toBe(
      "policy",
    );
  });

  it("returns blocks of both kinds in order", () => {
    const text = [
      '<pi-studio-env id="env">\nfacts\n</pi-studio-env>',
      "middle",
      '<pi-studio-env id="rules">\nrule\n</pi-studio-env>',
      "<pi-studio-env></pi-studio-env>",
    ].join("\n");
    expect(detectBlocks(text).map((b) => [b.kind, b.id, b.empty])).toEqual([
      ["env", "env", false],
      ["policy", "rules", false],
      ["env", undefined, true],
    ]);
  });

  it("uses the same extent for both kinds: first closing tag after the opening tag", () => {
    const text = '<pi-studio-env id="rules">\na\n</pi-studio-env>\ntext\n</pi-studio-env>';
    const blocks = detectBlocks(text);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.body).toBe("\na\n");
    expect(blocks[0]?.closed).toBe(true);
  });

  it("lets an unclosed policy block absorb a later environment block", () => {
    const text =
      '<pi-studio-env id="rules">\nrule\n<pi-studio-env id="env">\nfacts\n</pi-studio-env>';
    const blocks = detectBlocks(text);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind).toBe("policy");
    expect(blocks[0]?.closed).toBe(true);
    expect(blocks[0]?.body).toContain("facts");
    expect(detectEnvBlocks(text).present).toBe(false);
    expect(locateEnvBlocks(text)).toEqual([]);
  });

  it("lets an unclosed policy block run to the end and hide every later block", () => {
    const text = '<pi-studio-env id="rules">\nrule\n<pi-studio-env></pi-studio-env>\nmore';
    const blocks = detectBlocks(text);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind).toBe("policy");
    expect(blocks[0]?.closed).toBe(true);
    const unclosed = detectBlocks('<pi-studio-env id="rules">\nrule\n<pi-studio-env id="env">');
    expect(unclosed).toHaveLength(1);
    expect(unclosed[0]?.closed).toBe(false);
    expect(unclosed[0]?.empty).toBe(false);
  });

  it("lets an unclosed environment block absorb a later policy block", () => {
    const blocks = detectBlocks('<pi-studio-env id="env">\nfacts\n<pi-studio-env id="rules">\nx');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.kind).toBe("env");
    expect(blocks[0]?.closed).toBe(false);
  });

  it("does not match a policy tag that is not at the start of a line", () => {
    expect(detectBlocks('Use <pi-studio-env id="rules"> here.')).toEqual([]);
    expect(detectBlocks('  <pi-studio-env id="rules">x</pi-studio-env>')).toEqual([]);
    expect(detectBlocks('<pi-studio-env-other id="rules">\nx')).toEqual([]);
  });

  it("reports nothing for a prompt without blocks", () => {
    expect(detectBlocks("plain system prompt")).toEqual([]);
  });
});

describe("environment detection ignores policy blocks", () => {
  const policyBlock = '<pi-studio-env id="rules">\nrule\n</pi-studio-env>';
  const envBlock = '<pi-studio-env id="env">\nfacts\n</pi-studio-env>';
  const policyOnly = `base\n${policyBlock}\nafter\n${policyBlock.replace("rules", "other")}`;

  it("reports no tag for a prompt holding only policy blocks", () => {
    expect(detectEnvBlocks(policyOnly)).toEqual({ blocks: [], present: false, hasBody: false });
    expect(locateEnvBlocks(policyOnly)).toEqual([]);
  });

  it("reports no tag for an empty policy block", () => {
    const d = detectEnvBlocks('<pi-studio-env id="rules"></pi-studio-env>');
    expect(d).toEqual({ blocks: [], present: false, hasBody: false });
  });

  it("counts only the environment block when both kinds are present", () => {
    const d = detectEnvBlocks(`${policyBlock}\n${envBlock}`);
    expect(d.blocks).toEqual([{ body: "\nfacts\n", closed: true, empty: false }]);
    expect(d.hasBody).toBe(true);
  });

  it("keeps an empty environment block empty next to a filled policy block", () => {
    const d = detectEnvBlocks(`${policyBlock}\n<pi-studio-env id="env"></pi-studio-env>`);
    expect(d.present).toBe(true);
    expect(d.hasBody).toBe(false);
  });

  it("locates the environment block at its own offsets, not the policy block's", () => {
    const text = `${policyBlock}\n${envBlock}`;
    const [span, ...rest] = locateEnvBlocks(text);
    expect(rest).toEqual([]);
    expect(span?.start).toBe(text.indexOf(envBlock));
    expect(text.slice(span?.start, span?.end)).toBe(envBlock);
    expect(Object.keys(span ?? {}).sort()).toEqual(
      ["bodyEnd", "bodyStart", "closed", "end", "start"].sort(),
    );
  });

  it("locateBlocks returns both kinds with offsets", () => {
    const text = `${policyBlock}\n${envBlock}`;
    const spans = locateBlocks(text);
    expect(spans.map((s) => [s.kind, s.id])).toEqual([
      ["policy", "rules"],
      ["env", "env"],
    ]);
    expect(text.slice(spans[0]?.start, spans[0]?.end)).toBe(policyBlock);
    expect(text.slice(spans[1]?.start, spans[1]?.end)).toBe(envBlock);
  });

  it("bodiesContain does not look at policy bodies", () => {
    const line = "bash is WSL, not Git Bash/MSYS: use /mnt/c/...";
    const text = `<pi-studio-env id="rules">\n${line}\n</pi-studio-env>\n${envBlock}`;
    expect(bodiesContain(detectEnvBlocks(text), line)).toBe(false);
    const inEnv = `${policyBlock}\n<pi-studio-env id="env">\n${line}\n</pi-studio-env>`;
    expect(bodiesContain(detectEnvBlocks(inEnv), line)).toBe(true);
  });
});
