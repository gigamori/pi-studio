import { describe, expect, it } from "vitest";
import { detectBlocks } from "../env-facts/index.ts";
import {
  findPolicy,
  hasCanonicalId,
  policyBody,
  policyList,
  policyUsage,
  POLICY_ID_RE,
  POLICY_TEMPLATES,
  renderPolicyBlock,
} from "./policies.ts";
import type { PolicyTemplate } from "./policies.ts";

function lineProblems(template: PolicyTemplate): string[] {
  const problems: string[] = [];
  for (const [i, line] of template.lines.entries()) {
    const at = `${template.id} line ${i + 1}`;
    if (!(line === "" || line.startsWith("## ") || line.startsWith("- "))) {
      problems.push(`${at}: not a heading, a bullet or empty`);
    }
    if (line.startsWith("<pi-studio-env")) problems.push(`${at}: starts with the tag name`);
    if (line.includes("</pi-studio-env>")) problems.push(`${at}: holds the closing tag`);
    if (line.includes("\n") || line.includes("\r")) problems.push(`${at}: holds a line break`);
  }
  return problems;
}

describe("bundled policy templates", () => {
  it("ships the bundled ids in order", () => {
    expect(POLICY_TEMPLATES.map((t) => t.id)).toEqual([
      "shared-checkout",
      "build-output",
      "worktree",
      "long-runs",
      "line-endings",
    ]);
  });

  it("has unique ids that fit the id rule and never use env", () => {
    const ids = POLICY_TEMPLATES.map((t) => t.id);

    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(POLICY_ID_RE.test(id)).toBe(true);
    expect(ids).not.toContain("env");
  });

  it.each(POLICY_TEMPLATES.map((t) => [t.id, t] as const))(
    "%s: every body line is a heading, a bullet or empty, with no line-leading tag",
    (_id, template) => {
      expect(lineProblems(template)).toEqual([]);
    },
  );

  it.each(POLICY_TEMPLATES.map((t) => [t.id, t] as const))(
    "%s: starts with a level-2 heading and has a one-line description",
    (_id, template) => {
      expect(template.lines[0]?.startsWith("## ")).toBe(true);
      expect(template.description).not.toBe("");
      expect(template.description).not.toMatch(/[\r\n]/);
    },
  );

  it("heads every template with a Pi Studio heading except the line-endings one", () => {
    const pi = POLICY_TEMPLATES.filter((t) => t.lines[0]?.startsWith("## Pi Studio: "));

    expect(pi.map((t) => t.id)).toEqual([
      "shared-checkout",
      "build-output",
      "worktree",
      "long-runs",
    ]);
    expect(findPolicy("line-endings")?.lines[0]).toBe("## Line endings");
  });

  it.each(POLICY_TEMPLATES.map((t) => [t.id, t] as const))(
    "%s: renders LF-joined with no trailing newline, and reads back as one closed policy block",
    (_id, template) => {
      const block = renderPolicyBlock(template);

      expect(block.startsWith(`<pi-studio-env id="${template.id}">\n`)).toBe(true);
      expect(block.endsWith("\n</pi-studio-env>")).toBe(true);
      expect(block).not.toContain("\r");
      expect(policyBody(template)).toBe(template.lines.join("\n"));
      const read = detectBlocks(block);
      expect(read).toHaveLength(1);
      expect(read[0]).toMatchObject({
        kind: "policy",
        id: template.id,
        closed: true,
        empty: false,
      });
      expect(read[0]?.body).toBe(`\n${policyBody(template)}\n`);
    },
  );

  it("finds a template by id and not env or an unknown id", () => {
    expect(findPolicy("worktree")?.id).toBe("worktree");
    expect(findPolicy("long-runs")?.id).toBe("long-runs");
    expect(findPolicy("env")).toBeUndefined();
    expect(findPolicy("nope")).toBeUndefined();
  });

  it("lists every id with its description, one line each, in the usage", () => {
    const list = policyList().split("\n");

    expect(list).toHaveLength(POLICY_TEMPLATES.length);
    for (const [i, t] of POLICY_TEMPLATES.entries()) {
      expect(list[i]).toContain(t.id);
      expect(list[i]).toContain(t.description);
    }
    expect(policyUsage()).toContain(policyList());
  });
});

describe("the line-endings template", () => {
  const template = findPolicy("line-endings") as PolicyTemplate;

  it("is the fifth template, with the approved description and text", () => {
    expect(POLICY_TEMPLATES.indexOf(template)).toBe(4);
    expect(template.description).toBe("Keep each file's line endings; in Git Bash use sed -b -i");
    expect(policyBody(template)).toBe(
      [
        "## Line endings",
        "- Keep each file's current line endings: CRLF stays CRLF and LF stays LF. Do not convert a file's line endings unless the user asks for it.",
        "- In Git Bash, `sed -i` without `-b` rewrites CRLF line endings to LF: use `sed -b -i`.",
      ].join("\n"),
    );
  });

  it("is listed in the usage with its description", () => {
    expect(policyList()).toContain("line-endings");
    expect(policyUsage()).toContain("Keep each file's line endings; in Git Bash use sed -b -i");
  });
});

describe("the long-runs template", () => {
  const body = policyBody(findPolicy("long-runs") as PolicyTemplate);
  const bullets = body.split("\n").filter((l) => l.startsWith("- "));

  it("holds one bullet per rule, each on one line", () => {
    expect(bullets).toHaveLength(9);
    expect(body.split("\n")[0]).toBe("## Pi Studio: long-running commands");
  });

  it.each([
    ["a deadline always, set from the work and not from earlier runs", /with no deadline/],
    ["deadline from what the command does", /never from how long earlier runs took/],
    ["foreground deadline of at most 600 seconds", /at most 600 seconds/],
    [
      "background run with stdin closed, a log, an rc= line and the PID",
      /stdin closed.*`rc=` line/,
    ],
    ["the completion-line command", /\( <cmd>; echo "rc=\$\?" \) <\/dev\/null > <log> 2>&1 &/],
    [
      "polling every 10 minutes whatever the output cadence",
      /every 10 minutes, whatever its output cadence/,
    ],
    ["stuck commands stopped by PID, never by name", /stop it by PID \(never by name\)/],
    ["no blocking on a multi-turn child", /never block the parent on a child/],
    ["no poll for a child of 600 seconds or less", /600 seconds or less need not be polled/],
    ["the delegation limit setting", /`pi\.childSession\.timeoutSeconds`/],
    ["short single-purpose tests", /is short and has one purpose/],
  ])("carries %s", (_what, pattern) => {
    expect(body).toMatch(pattern);
  });
});

describe("hasCanonicalId", () => {
  it.each([
    ['<pi-studio-env id="worktree">', true],
    ['<pi-studio-env id="a-1">', true],
    ['<pi-studio-env v="1" id="worktree" facts="x">', true],
    ["<pi-studio-env id='worktree'>", false],
    ["<pi-studio-env id=worktree>", false],
    ['<pi-studio-env id = "worktree">', false],
    ['<pi-studio-env id="Worktree">', false],
    ['<pi-studio-env id="">', false],
    ['<pi-studio-env id="a_b">', false],
    ['<pi-studio-env id="a b">', false],
    ["<pi-studio-env>", false],
  ])("%s -> %s", (tag, expected) => {
    expect(hasCanonicalId(tag)).toBe(expected);
  });

  it("accepts every bundled template's own opening tag", () => {
    for (const t of POLICY_TEMPLATES) {
      expect(hasCanonicalId(renderPolicyBlock(t).split("\n")[0] ?? "")).toBe(true);
    }
  });
});

describe("the line rules catch a template that breaks them", () => {
  const ok: PolicyTemplate = { id: "x", description: "d", lines: ["## Pi Studio: x", "- a", ""] };

  it("accepts a well-formed template", () => {
    expect(lineProblems(ok)).toEqual([]);
  });

  it("flags a wrapped continuation line", () => {
    const wrapped = { ...ok, lines: ["## Pi Studio: x", "- first half", "second half"] };

    expect(lineProblems(wrapped)).toHaveLength(1);
  });

  it("flags a line that starts with the tag name", () => {
    const tagged = { ...ok, lines: ["## Pi Studio: x", '<pi-studio-env id="y">'] };

    expect(lineProblems(tagged).length).toBeGreaterThan(0);
  });

  it("flags a closing tag inside the body", () => {
    const closing = { ...ok, lines: ["## Pi Studio: x", "- a </pi-studio-env> b"] };

    expect(lineProblems(closing)).toHaveLength(1);
  });
});
