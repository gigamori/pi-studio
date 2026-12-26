import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import "../vscode-platform.ts";

const showWarningMessage = vi.hoisted(() => vi.fn());
vi.mock("vscode", () => ({ window: { showWarningMessage } }));

const {
  parseRuleFile,
  globMatch,
  extractMentionedPaths,
  escapeXmlAttr,
  normalizeToolPathForRules,
  matchToolPathGlobs,
  createRulesDirectoryExtension,
} = await import("./rules-directory.ts");

describe("parseRuleFile frontmatter (B4 — real YAML parser)", () => {
  it("parses block-list globs (the form the old per-line regex mis-parsed)", () => {
    const raw = `---\nglobs:\n  - "*.ts"\n  - "src/**/*.tsx"\n---\nbody`;
    const r = parseRuleFile("a.md", raw);
    expect(r.globs).toEqual(["*.ts", "src/**/*.tsx"]);
    expect(r.content).toBe("body");
  });

  it("parses inline-array globs", () => {
    const r = parseRuleFile("a.md", `---\nglobs: ["*.ts", "*.tsx"]\n---\nx`);
    expect(r.globs).toEqual(["*.ts", "*.tsx"]);
  });

  it("parses scalar globs and the paths key", () => {
    expect(parseRuleFile("a.md", `---\nglobs: "*.md"\n---\nx`).globs).toEqual(["*.md"]);
    expect(parseRuleFile("a.md", `---\npaths:\n  - "docs/**"\n---\nx`).globs).toEqual(["docs/**"]);
  });

  it("parses description and leaves globs null when absent", () => {
    const r = parseRuleFile("a.md", `---\ndescription: My rule\n---\nx`);
    expect(r.description).toBe("My rule");
    expect(r.globs).toBeNull();
  });

  it("does not throw on malformed frontmatter (returns body, no globs)", () => {
    const r = parseRuleFile("a.md", `---\nglobs: [unclosed\n  : : :\n---\nx`);
    expect(r.content).toBe("x");
    expect(r.globs).toBeNull();
  });

  it("treats a file without frontmatter as always-on content", () => {
    const r = parseRuleFile("a.md", `just content`);
    expect(r.globs).toBeNull();
    expect(r.description).toBeNull();
    expect(r.content).toBe("just content");
  });
});

describe("globMatch (B4)", () => {
  it("matches ** across segments and * within a segment", () => {
    expect(globMatch("src/a/b.ts", "src/**/*.ts")).toBe(true);
    expect(globMatch("a.ts", "*.ts")).toBe(true);
    expect(globMatch("a.tsx", "*.ts")).toBe(false);
  });

  it("matchBase: a pattern without / matches the basename", () => {
    expect(globMatch("src/deep/file.md", "*.md")).toBe(true);
  });

  it("matches ? for a single non-/ char", () => {
    expect(globMatch("a.ts", "?.ts")).toBe(true);
    expect(globMatch("ab.ts", "?.ts")).toBe(false);
  });

  it("matches literal char classes [abc]", () => {
    expect(globMatch("a.ts", "[ab].ts")).toBe(true);
    expect(globMatch("c.ts", "[ab].ts")).toBe(false);
  });

  it("matches plain brace alternation {a,b} without glob metachars inside", () => {
    expect(globMatch("a.ts", "{a,b}.ts")).toBe(true);
    expect(globMatch("b.ts", "{a,b}.ts")).toBe(true);
    expect(globMatch("c.ts", "{a,b}.ts")).toBe(false);
  });

  it("escapes regex-special literal chars outside of glob syntax", () => {
    expect(globMatch("a.ts", "a.ts")).toBe(true);
    expect(globMatch("axts", "a.ts")).toBe(false);
  });

  it("matches * inside brace alternatives {*.js,*.ts}", () => {
    expect(globMatch("foo.js", "{*.js,*.ts}")).toBe(true);
    expect(globMatch("foo.ts", "{*.js,*.ts}")).toBe(true);
    expect(globMatch("foo.tsx", "{*.js,*.ts}")).toBe(false);
  });

  it("matches ? inside brace alternatives", () => {
    expect(globMatch("a.ts", "{?.ts,??.js}")).toBe(true);
    expect(globMatch("ab.js", "{?.ts,??.js}")).toBe(true);
    expect(globMatch("abc.js", "{?.ts,??.js}")).toBe(false);
  });
});

describe("extractMentionedPaths (D-m-1 — Windows backslash paths)", () => {
  it("extracts a full @-prefixed path containing backslashes", () => {
    expect(extractMentionedPaths("see @src\\foo for context")).toContain("src\\foo");
  });

  it("still strips the :L1-L2 suffix from an @-prefixed backslash path", () => {
    expect(extractMentionedPaths("see @src\\foo.ts:1-5 for context")).toContain("src\\foo.ts");
  });

  it("extracts a bare path whose segments contain backslashes", () => {
    expect(extractMentionedPaths("touches src\\foo/bar.ts today")).toContain("src\\foo/bar.ts");
  });
});

describe("escapeXmlAttr (D-m-3)", () => {
  it("escapes double quotes so they cannot close the attribute early", () => {
    expect(escapeXmlAttr('say "hi"')).toBe("say &quot;hi&quot;");
  });

  it("escapes & before other entities so entities are not double-escaped", () => {
    expect(escapeXmlAttr("a & b")).toBe("a &amp; b");
  });

  it("escapes < and >", () => {
    expect(escapeXmlAttr("<tag>")).toBe("&lt;tag&gt;");
  });
});

describe("globMatch case handling", () => {
  it("is case-sensitive by default and case-insensitive only on request", () => {
    expect(globMatch("src/a.ts", "src/**")).toBe(true);
    expect(globMatch("Src/a.ts", "src/**")).toBe(false);
    expect(globMatch("Src/a.ts", "src/**", { ignoreCase: false })).toBe(false);
    expect(globMatch("Src/a.ts", "src/**", { ignoreCase: true })).toBe(true);
  });
});

const isWin = process.platform === "win32";
const FAKE_CWD = isWin ? "C:\\work\\proj" : "/work/proj";

describe("normalizeToolPathForRules and matchToolPathGlobs", () => {
  const globs = ["pi-extensions/packages/**"];
  const inside = "pi-extensions/packages/a/b.ts";
  const matches = (raw: string) => {
    const rel = normalizeToolPathForRules(raw, FAKE_CWD);
    return rel !== undefined && matchToolPathGlobs(rel, globs);
  };

  it("matches a relative path and returns it POSIX-shaped", () => {
    expect(normalizeToolPathForRules(inside, FAKE_CWD)).toBe(inside);
    expect(matches(inside)).toBe(true);
    expect(matches("other/b.ts")).toBe(false);
  });

  it("accepts a leading ./ and keeps a leading @ as part of the name", () => {
    expect(normalizeToolPathForRules(`./${inside}`, FAKE_CWD)).toBe(inside);
    expect(matches(`./${inside}`)).toBe(true);
    expect(matches(`@${inside}`)).toBe(false);
    expect(normalizeToolPathForRules(`@${inside}`, FAKE_CWD)).toBe(`@${inside}`);
    expect(matches("./other/b.ts")).toBe(false);
    expect(matches("@other/b.ts")).toBe(false);
  });

  it("accepts an absolute path under the cwd", () => {
    const absolute = path.join(FAKE_CWD, "pi-extensions", "packages", "a", "b.ts");
    expect(normalizeToolPathForRules(absolute, FAKE_CWD)).toBe(inside);
    expect(matches(absolute)).toBe(true);
    expect(matches(path.join(FAKE_CWD, "other", "b.ts"))).toBe(false);
  });

  it("rejects a path outside the cwd, the cwd itself and a sibling-prefix directory", () => {
    expect(matches(inside)).toBe(true);
    expect(normalizeToolPathForRules(`../x/${inside}`, FAKE_CWD)).toBeUndefined();
    expect(matches(`../x/${inside}`)).toBe(false);
    expect(normalizeToolPathForRules(FAKE_CWD, FAKE_CWD)).toBeUndefined();
    expect(normalizeToolPathForRules(".", FAKE_CWD)).toBeUndefined();
    expect(matches("pi-extensions/packagesX/a.ts")).toBe(false);
  });

  it.skipIf(!isWin)("accepts an MSYS drive path", () => {
    expect(matches(`/c/work/proj/${inside}`)).toBe(true);
    expect(matches("/c/work/other/pi-extensions/packages/a.ts")).toBe(false);
  });

  it.skipIf(!isWin)("accepts a drive letter written in the other case", () => {
    expect(matches("c:\\work\\proj\\pi-extensions\\packages\\a\\b.ts")).toBe(true);
    expect(matches("c:\\work\\proj\\other\\b.ts")).toBe(false);
  });

  it.skipIf(!isWin)("rejects a path on another drive", () => {
    expect(matches(inside)).toBe(true);
    expect(
      normalizeToolPathForRules("D:\\x\\pi-extensions\\packages\\a.ts", FAKE_CWD),
    ).toBeUndefined();
    expect(matches("D:\\x\\pi-extensions\\packages\\a.ts")).toBe(false);
  });

  it.skipIf(!isWin)("matches a directory name written in a different case", () => {
    expect(matches("pi-extensions/packages/a.ts")).toBe(true);
    expect(matches("Pi-Extensions/packages/a.ts")).toBe(true);
    expect(matches("Other/a.ts")).toBe(false);
  });

  it.skipIf(isWin)("does not match a directory name written in a different case", () => {
    expect(matches("pi-extensions/packages/a.ts")).toBe(true);
    expect(matches("Pi-Extensions/packages/a.ts")).toBe(false);
  });
});

describe("rules-directory extension handlers", () => {
  let cwd: string;
  let errorSpy: MockInstance<typeof console.error>;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "rules-directory-test-"));
    showWarningMessage.mockClear();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  const writeRule = (name: string, text: string) => {
    const dir = path.join(cwd, ".pi", "rules");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  };

  const scoped = (globs: string[], body: string) =>
    `---\npaths:\n${globs.map((g) => `  - "${g}"`).join("\n")}\n---\n${body}\n`;

  const injectedEntry = (
    rules: string[],
    messages: unknown[] = [{ role: "user" }],
    customType = "rules-directory",
  ) => ({ sourceEntry: { type: "custom_message", customType, details: { rules } }, messages });

  const start = (toolTrigger = true) => {
    const handlers = new Map<string, (event: any, ctx: any) => any>();
    const sendMessage = vi.fn();
    const pi = {
      on: (name: string, handler: (event: any, ctx: any) => any) => {
        handlers.set(name, handler);
      },
      sendMessage,
    };
    createRulesDirectoryExtension({ toolTrigger, supportClaudeRules: false })(pi as never);
    const projection: { entries: unknown[] } = { entries: [] };
    const ctx = {
      cwd,
      isProjectTrusted: () => true,
      sessionManager: {
        getSessionId: () => "session-1",
        buildSessionProjection: () => ({ entries: projection.entries }),
      },
    };
    const fire = (name: string, event: Record<string, unknown> = {}) =>
      handlers.get(name)!({ type: name, ...event }, ctx);
    const toolResult = (
      toolName: string,
      input: Record<string, unknown>,
      extra: Record<string, unknown> = {},
    ) =>
      fire("tool_result", {
        toolName,
        toolCallId: "call-1",
        input,
        content: [],
        isError: false,
        ...extra,
      });
    return { handlers, sendMessage, projection, fire, toolResult };
  };

  it("registers the tool-trigger handlers only for the main variant", () => {
    const main = start(true);
    const child = start(false);
    expect([...main.handlers.keys()].sort()).toEqual([
      "agent_end",
      "agent_settled",
      "before_agent_start",
      "tool_result",
      "turn_start",
    ]);
    expect([...child.handlers.keys()]).toEqual(["before_agent_start"]);
  });

  it("sends one rules-directory message for a matching read, with no earlier before_agent_start", () => {
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    const h = start();
    expect(h.toolResult("read", { path: "other/b.ts" })).toBeUndefined();
    expect(h.sendMessage).not.toHaveBeenCalled();
    expect(h.toolResult("read", { path: "pkg/a.ts" })).toBeUndefined();
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    const [message, sendOptions] = h.sendMessage.mock.calls[0]!;
    expect(sendOptions).toEqual({ triggerTurn: false });
    expect(message).toMatchObject({
      customType: "rules-directory",
      display: false,
      details: {
        rules: [".pi/rules/x.md"],
        toolName: "read",
        path: "pkg/a.ts",
        toolCallId: "call-1",
      },
    });
    expect(message.content).toBe(
      '<rules-directory trigger="read" path="pkg/a.ts">\n<rules src=".pi/rules/x.md">\nRULE-X-BODY\n</rules>\n</rules-directory>',
    );
  });

  it("matches a read through the Unicode-space variant that exists, and a write by the name as written", () => {
    writeRule("x.md", scoped(["pkg dir/**"], "RULE-X-BODY"));
    fs.mkdirSync(path.join(cwd, "pkg dir"));
    fs.writeFileSync(path.join(cwd, "pkg dir", "a.ts"), "x");
    const h = start();
    h.toolResult("write", { path: "pkg\u3000dir/a.ts" });
    expect(h.sendMessage).not.toHaveBeenCalled();
    h.toolResult("read", { path: "pkg\u3000dir/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.sendMessage.mock.calls[0]![0].details.path).toBe("pkg dir/a.ts");
  });

  it("does not match a name that starts with @ against the rules of the name without it", () => {
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    const h = start();
    h.toolResult("read", { path: "@pkg/a.ts" });
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it.each(["read", "edit", "write"])("triggers on %s and records the tool name", (toolName) => {
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    const h = start();
    h.toolResult(toolName, { path: "other/b.ts" });
    expect(h.sendMessage).not.toHaveBeenCalled();
    h.toolResult(toolName, { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.sendMessage.mock.calls[0]![0].details.toolName).toBe(toolName);
  });

  it("ignores other tools and calls without a string path", () => {
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    const h = start();
    h.toolResult("grep", { path: "pkg/a.ts" });
    h.toolResult("ls", { path: "pkg/a.ts" });
    h.toolResult("bash", { command: "cat pkg/a.ts" });
    h.toolResult("read", {});
    h.toolResult("read", { path: 5 });
    h.toolResult("read", { path: null });
    expect(h.sendMessage).not.toHaveBeenCalled();
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("also triggers for a nested call that carries parentToolCallId", () => {
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    const h = start();
    h.toolResult(
      "read",
      { path: "pkg/a.ts" },
      { parentToolCallId: "parent-1", toolCallId: "parent-1/1" },
    );
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.sendMessage.mock.calls[0]![0].details.toolCallId).toBe("parent-1/1");
  });

  it("does not send the same rule twice in a turn and sends it again after turn_start or agent_end", () => {
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    const h = start();
    h.toolResult("read", { path: "pkg/a.ts" });
    h.toolResult("read", { path: "pkg/c.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    h.fire("turn_start");
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(2);
    h.toolResult("read", { path: "pkg/c.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(2);
    h.fire("agent_end");
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(3);
  });

  it("puts two rules that match the same path into one message", () => {
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    writeRule("y.md", scoped(["pkg/a.ts"], "RULE-Y-BODY"));
    const h = start();
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    const first = h.sendMessage.mock.calls[0]![0];
    expect([...first.details.rules].sort()).toEqual([".pi/rules/x.md", ".pi/rules/y.md"]);
    expect(first.content).toContain("RULE-X-BODY");
    expect(first.content).toContain("RULE-Y-BODY");
    h.fire("turn_start");
    h.toolResult("read", { path: "pkg/c.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(2);
    expect(h.sendMessage.mock.calls[1]![0].details.rules).toEqual([".pi/rules/x.md"]);
  });

  it("follows the session projection: visible entries suppress, emptied or missing entries do not", () => {
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    const h = start();
    h.projection.entries = [injectedEntry([".pi/rules/x.md"])];
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).not.toHaveBeenCalled();

    h.projection.entries = [injectedEntry([".pi/rules/x.md"], [])];
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);

    h.fire("turn_start");
    h.projection.entries = [injectedEntry([".pi/rules/x.md"], [{ role: "user" }], "other-type")];
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(2);

    h.fire("turn_start");
    h.projection.entries = [injectedEntry([".pi/rules/y.md"])];
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(3);

    h.fire("turn_start");
    h.projection.entries = [];
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(4);
  });

  it("keeps a failing sendMessage inside the handler and retries on the next match", () => {
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    const h = start();
    h.sendMessage.mockImplementationOnce(() => {
      throw new Error("stale runtime");
    });
    expect(h.toolResult("read", { path: "pkg/a.ts" })).toBeUndefined();
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(h.toolResult("read", { path: "pkg/a.ts" })).toBeUndefined();
    expect(h.sendMessage).toHaveBeenCalledTimes(2);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(2);
  });

  it("does not repeat a rule that a prompt match put into the system prompt until the run settles", async () => {
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    const h = start();
    const result = await h.fire("before_agent_start", {
      messageType: "user",
      prompt: "please edit @pkg/a.ts",
      systemPrompt: "BASE",
    });
    expect(result.systemPrompt).toContain("RULE-X-BODY");
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).not.toHaveBeenCalled();
    h.fire("agent_end");
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).not.toHaveBeenCalled();
    h.fire("agent_settled");
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "before_agent_start skips a prompt-matched rule that is already visible in context (toolTrigger %s)",
    async (toolTrigger) => {
      writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
      const h = start(toolTrigger);
      const event = { messageType: "user", prompt: "see @pkg/a.ts", systemPrompt: "BASE" };
      h.projection.entries = [injectedEntry([".pi/rules/x.md"])];
      expect(await h.fire("before_agent_start", event)).toBeUndefined();
      h.projection.entries = [injectedEntry([".pi/rules/x.md"], [])];
      const result = await h.fire("before_agent_start", event);
      expect(result.systemPrompt).toContain("RULE-X-BODY");
    },
  );

  it("keeps the always-on and on-demand system prompt output unchanged", async () => {
    writeRule("always.md", "ALWAYS-BODY\n");
    writeRule("demand.md", "---\ndescription: Use me\n---\nDEMAND-BODY\n");
    const h = start();
    const result = await h.fire("before_agent_start", {
      messageType: "user",
      prompt: "hello",
      systemPrompt: "BASE",
    });
    expect(result).toEqual({
      systemPrompt:
        'BASE\n<rules-directory>\n<rules>\nALWAYS-BODY\n</rules>\n<rules when="Use me" src=".pi/rules/demand.md" />\n</rules-directory>',
    });
  });

  it("leaves out only the prompt-matched rules for a run started by a custom message", async () => {
    writeRule("always.md", "ALWAYS-BODY\n");
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    const h = start();
    const custom = await h.fire("before_agent_start", {
      messageType: "custom",
      message: {
        role: "custom",
        customType: "next-step",
        content: "see @pkg/a.ts",
        display: true,
        timestamp: 1,
      },
      systemPrompt: "BASE",
    });
    expect(custom.systemPrompt).toContain("ALWAYS-BODY");
    expect(custom.systemPrompt, "a custom message is not read for paths").not.toContain(
      "RULE-X-BODY",
    );
    const user = await h.fire("before_agent_start", {
      messageType: "user",
      prompt: "see @pkg/a.ts",
      systemPrompt: "BASE",
    });
    expect(user.systemPrompt, "the same text as a user prompt matches the rule").toContain(
      "RULE-X-BODY",
    );
  });

  it("tries a failing scan once per run on the tool path and leaves the warning to before_agent_start", async () => {
    fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".pi", "rules"), "not a directory");
    const h = start();
    h.toolResult("read", { path: "pkg/a.ts" });
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(showWarningMessage).toHaveBeenCalledTimes(0);
    expect(errorSpy).toHaveBeenCalledTimes(1);

    await h.fire("before_agent_start", {
      messageType: "user",
      prompt: "hello",
      systemPrompt: "BASE",
    });
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(errorSpy).toHaveBeenCalledTimes(1);

    h.fire("agent_settled");
    h.toolResult("read", { path: "pkg/a.ts" });
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(errorSpy).toHaveBeenCalledTimes(2);
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    expect(h.sendMessage).not.toHaveBeenCalled();

    fs.rmSync(path.join(cwd, ".pi", "rules"));
    writeRule("x.md", scoped(["pkg/**"], "RULE-X-BODY"));
    h.fire("agent_settled");
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
  });
});

describe("rules directory: .pi/rules and .claude/rules (G1 a-f)", () => {
  let cwd: string;
  let extraDirs: string[];
  let errorSpy: MockInstance<typeof console.error>;

  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "rules-directory-g1-"));
    extraDirs = [];
    showWarningMessage.mockClear();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
    for (const dir of [cwd, ...extraDirs]) fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeRule = (root: string, dir: ".pi" | ".claude", name: string, text: string) => {
    const target = path.join(root, dir, "rules");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, name), text);
  };

  const scoped = (globs: string[], body: string) =>
    `---\npaths:\n${globs.map((g) => `  - "${g}"`).join("\n")}\n---\n${body}\n`;

  const demand = (description: string, body: string) =>
    `---\ndescription: ${description}\n---\n${body}\n`;

  const injectedEntry = (rules: string[]) => ({
    sourceEntry: { type: "custom_message", customType: "rules-directory", details: { rules } },
    messages: [{ role: "user" }],
  });

  const start = (opts: { supportClaudeRules?: boolean; trusted?: boolean } = {}) => {
    const handlers = new Map<string, (event: any, ctx: any) => any>();
    const sendMessage = vi.fn();
    const pi = {
      on: (name: string, handler: (event: any, ctx: any) => any) => {
        handlers.set(name, handler);
      },
      sendMessage,
    };
    createRulesDirectoryExtension({
      toolTrigger: true,
      supportClaudeRules: opts.supportClaudeRules ?? false,
    })(pi as never);
    const state = { trusted: opts.trusted ?? true, cwd };
    const projection: { entries: unknown[] } = { entries: [] };
    const ctx = {
      get cwd() {
        return state.cwd;
      },
      isProjectTrusted: () => state.trusted,
      sessionManager: {
        getSessionId: () => "session-1",
        buildSessionProjection: () => ({ entries: projection.entries }),
      },
    };
    const fire = (name: string, event: Record<string, unknown> = {}) =>
      handlers.get(name)!({ type: name, ...event }, ctx);
    const toolResult = (toolName: string, input: Record<string, unknown>) =>
      fire("tool_result", { toolName, toolCallId: "call-1", input, content: [], isError: false });
    const systemPrompt = async (prompt = "hello"): Promise<string> => {
      const result = await fire("before_agent_start", {
        messageType: "user",
        prompt,
        systemPrompt: "BASE",
      });
      return result?.systemPrompt ?? "BASE";
    };
    return { sendMessage, projection, state, fire, toolResult, systemPrompt };
  };

  const sentRulesOf = (h: ReturnType<typeof start>, call: number) =>
    h.sendMessage.mock.calls[call]![0] as { content: string; details: { rules: string[] } };

  it("(a) by default only .pi/rules reaches the system prompt and the tool message", async () => {
    writeRule(cwd, ".pi", "pi-always.md", "PI-ALWAYS\n");
    writeRule(cwd, ".pi", "pi-demand.md", demand("Use pi", "PI-DEMAND"));
    writeRule(cwd, ".pi", "pi-scoped.md", scoped(["pkg/**"], "PI-SCOPED"));
    writeRule(cwd, ".claude", "claude-always.md", "CLAUDE-ALWAYS\n");
    writeRule(cwd, ".claude", "claude-demand.md", demand("Use claude", "CLAUDE-DEMAND"));
    writeRule(cwd, ".claude", "claude-scoped.md", scoped(["pkg/**"], "CLAUDE-SCOPED"));
    const h = start();

    const prompt = await h.systemPrompt();
    expect(prompt).toContain("PI-ALWAYS");
    expect(prompt).toContain('<rules when="Use pi" src=".pi/rules/pi-demand.md" />');
    expect(prompt).not.toContain("CLAUDE-ALWAYS");
    expect(prompt).not.toContain("claude-demand.md");

    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    const sent = sentRulesOf(h, 0);
    expect(sent.details.rules).toEqual([".pi/rules/pi-scoped.md"]);
    expect(sent.content).toBe(
      '<rules-directory trigger="read" path="pkg/a.ts">\n<rules src=".pi/rules/pi-scoped.md">\nPI-SCOPED\n</rules>\n</rules-directory>',
    );
  });

  it("(b) with supportClaudeRules both directories are read and a same-named file is kept twice under different src", async () => {
    writeRule(cwd, ".pi", "same.md", "PI-SAME\n");
    writeRule(cwd, ".claude", "same.md", "CLAUDE-SAME\n");
    writeRule(cwd, ".pi", "demand.md", demand("Pi side", "PI-DEMAND"));
    writeRule(cwd, ".claude", "demand.md", demand("Claude side", "CLAUDE-DEMAND"));
    writeRule(cwd, ".pi", "scoped.md", scoped(["pkg/**"], "PI-SCOPED-SAME"));
    writeRule(cwd, ".claude", "scoped.md", scoped(["pkg/**"], "CLAUDE-SCOPED-SAME"));
    const h = start({ supportClaudeRules: true });

    const prompt = await h.systemPrompt();
    expect(prompt).toContain("PI-SAME");
    expect(prompt).toContain("CLAUDE-SAME");
    expect(prompt.indexOf("PI-SAME"), ".pi/rules is read first").toBeLessThan(
      prompt.indexOf("CLAUDE-SAME"),
    );
    expect(prompt).toContain('<rules when="Pi side" src=".pi/rules/demand.md" />');
    expect(prompt).toContain('<rules when="Claude side" src=".claude/rules/demand.md" />');

    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    const sent = sentRulesOf(h, 0);
    expect([...sent.details.rules].sort()).toEqual([
      ".claude/rules/scoped.md",
      ".pi/rules/scoped.md",
    ]);
    expect(sent.content).toContain('<rules src=".pi/rules/scoped.md">\nPI-SCOPED-SAME\n</rules>');
    expect(sent.content).toContain(
      '<rules src=".claude/rules/scoped.md">\nCLAUDE-SCOPED-SAME\n</rules>',
    );
  });

  it("(c1) untrusted and supportClaudeRules off: neither directory reaches the model", async () => {
    writeRule(cwd, ".pi", "pi-always.md", "PI-ALWAYS\n");
    writeRule(cwd, ".pi", "pi-scoped.md", scoped(["pkg/**"], "PI-SCOPED"));
    writeRule(cwd, ".claude", "claude-always.md", "CLAUDE-ALWAYS\n");
    writeRule(cwd, ".claude", "claude-scoped.md", scoped(["pkg/**"], "CLAUDE-SCOPED"));
    const h = start({ trusted: false });

    expect(await h.systemPrompt()).toBe("BASE");
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it("(c2) untrusted with supportClaudeRules: only .claude/rules reaches the model, and .pi/rules joins once trusted", async () => {
    writeRule(cwd, ".pi", "pi-always.md", "PI-ALWAYS\n");
    writeRule(cwd, ".pi", "pi-scoped.md", scoped(["pkg/**"], "PI-SCOPED"));
    writeRule(cwd, ".claude", "claude-always.md", "CLAUDE-ALWAYS\n");
    writeRule(cwd, ".claude", "claude-scoped.md", scoped(["pkg/**"], "CLAUDE-SCOPED"));
    const h = start({ supportClaudeRules: true, trusted: false });

    const untrusted = await h.systemPrompt();
    expect(untrusted).toContain("CLAUDE-ALWAYS");
    expect(untrusted).not.toContain("PI-ALWAYS");
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(sentRulesOf(h, 0).details.rules).toEqual([".claude/rules/claude-scoped.md"]);

    h.state.trusted = true;
    h.fire("turn_start");
    const trusted = await h.systemPrompt();
    expect(trusted).toContain("PI-ALWAYS");
    expect(trusted).toContain("CLAUDE-ALWAYS");
  });

  it("(d) a change of the trust value scans again, in both directions", async () => {
    writeRule(cwd, ".pi", "pi-always.md", "PI-ALWAYS\n");
    writeRule(cwd, ".pi", "pi-scoped.md", scoped(["pkg/**"], "PI-SCOPED"));
    const h = start({ trusted: false });
    expect(await h.systemPrompt()).toBe("BASE");

    h.state.trusted = true;
    expect(await h.systemPrompt()).toContain("PI-ALWAYS");
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(sentRulesOf(h, 0).details.rules).toEqual([".pi/rules/pi-scoped.md"]);

    h.state.trusted = false;
    h.fire("turn_start");
    expect(await h.systemPrompt()).toBe("BASE");
    h.toolResult("read", { path: "pkg/c.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("(e) a visible .claude/rules/a.md does not hide .pi/rules/a.md, and one src is not sent twice", () => {
    writeRule(cwd, ".pi", "a.md", scoped(["pkg/**"], "PI-A-BODY"));
    writeRule(cwd, ".claude", "a.md", scoped(["pkg/**"], "CLAUDE-A-BODY"));
    const h = start({ supportClaudeRules: true });

    h.projection.entries = [injectedEntry([".claude/rules/a.md"])];
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(sentRulesOf(h, 0).details.rules).toEqual([".pi/rules/a.md"]);
    expect(sentRulesOf(h, 0).content).toContain("PI-A-BODY");
    expect(sentRulesOf(h, 0).content).not.toContain("CLAUDE-A-BODY");
    h.toolResult("read", { path: "pkg/c.ts" });
    expect(h.sendMessage, "the same src is not sent again in the turn").toHaveBeenCalledTimes(1);

    h.fire("turn_start");
    h.projection.entries = [injectedEntry([".pi/rules/a.md"])];
    h.toolResult("read", { path: "pkg/a.ts" });
    expect(h.sendMessage).toHaveBeenCalledTimes(2);
    expect(sentRulesOf(h, 1).details.rules).toEqual([".claude/rules/a.md"]);
  });

  it("(e) the system prompt keeps a prompt-matched .pi/rules/a.md although .claude/rules/a.md is visible", async () => {
    writeRule(cwd, ".pi", "a.md", scoped(["pkg/**"], "PI-A-BODY"));
    writeRule(cwd, ".claude", "a.md", scoped(["pkg/**"], "CLAUDE-A-BODY"));
    const h = start({ supportClaudeRules: true });
    h.projection.entries = [injectedEntry([".claude/rules/a.md"])];

    const prompt = await h.systemPrompt("see @pkg/a.ts");
    expect(prompt).toContain("PI-A-BODY");
    expect(prompt).not.toContain("CLAUDE-A-BODY");
  });

  it("(f) one failing directory fails the whole scan, names the directory, and is retried", async () => {
    writeRule(cwd, ".claude", "c.md", "CLAUDE-OK\n");
    fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".pi", "rules"), "not a directory");
    const h = start({ supportClaudeRules: true });

    expect(await h.systemPrompt(), "nothing from the other directory either").toBe("BASE");
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    expect(String(showWarningMessage.mock.calls[0]![0])).toContain(".pi/rules");

    fs.rmSync(path.join(cwd, ".pi", "rules"));
    writeRule(cwd, ".pi", "p.md", "PI-OK\n");
    const retried = await h.systemPrompt();
    expect(retried).toContain("PI-OK");
    expect(retried).toContain("CLAUDE-OK");
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
  });

  it("(f) a failure in .claude/rules keeps the previous set and names .claude/rules", async () => {
    writeRule(cwd, ".pi", "a.md", "PI-A-OK\n");
    writeRule(cwd, ".claude", "a.md", "CLAUDE-A-OK\n");
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "rules-directory-g1-other-"));
    extraDirs.push(other);
    writeRule(other, ".pi", "b.md", "PI-B-OK\n");
    fs.mkdirSync(path.join(other, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(other, ".claude", "rules"), "not a directory");
    const h = start({ supportClaudeRules: true });

    const first = await h.systemPrompt();
    expect(first).toContain("PI-A-OK");
    expect(first).toContain("CLAUDE-A-OK");

    h.state.cwd = other;
    const failed = await h.systemPrompt();
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    expect(String(showWarningMessage.mock.calls[0]![0])).toContain(".claude/rules");
    expect(failed, "the previous set is kept").toContain("PI-A-OK");
    expect(failed).not.toContain("PI-B-OK");

    fs.rmSync(path.join(other, ".claude", "rules"));
    const retried = await h.systemPrompt();
    expect(retried).toContain("PI-B-OK");
    expect(retried).not.toContain("PI-A-OK");
  });

  it("(f) a failure while untrusted drops the kept .pi/rules rules and keeps .claude/rules ones", async () => {
    writeRule(cwd, ".pi", "p.md", "PI-KEPT\n");
    writeRule(cwd, ".claude", "c.md", "CLAUDE-KEPT\n");
    const h = start({ supportClaudeRules: true, trusted: true });

    const first = await h.systemPrompt();
    expect(first).toContain("PI-KEPT");
    expect(first).toContain("CLAUDE-KEPT");

    fs.rmSync(path.join(cwd, ".claude", "rules"), { recursive: true, force: true });
    fs.writeFileSync(path.join(cwd, ".claude", "rules"), "not a directory");
    h.state.trusted = false;

    const failed = await h.systemPrompt();
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    expect(String(showWarningMessage.mock.calls[0]![0])).toContain(".claude/rules");
    expect(failed, "a rule that needs trust is not kept while untrusted").not.toContain("PI-KEPT");
    expect(failed, "a rule that needs no trust is kept").toContain("CLAUDE-KEPT");
  });

  it("(f) a scan failure on the tool path logs the failing directory", () => {
    fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".pi", "rules"), "not a directory");
    const h = start();

    h.toolResult("read", { path: "pkg/a.ts" });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0]![0])).toContain(".pi/rules");
    expect(h.sendMessage).not.toHaveBeenCalled();
  });
});
