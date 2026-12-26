import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { WORKTREE_BINDING_CUSTOM_TYPE } from "./worktree-binding-core.ts";
import { buildShellPreamble, isWorktreeAddCommand } from "./worktree-binding-guard.ts";
import { createWorktreeBindingExtension } from "./worktree-binding.ts";
import { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";
import {
  makeFixture,
  removeTree,
  startRig,
  type Fixture,
  type Rig,
} from "./worktree-binding-test-support.ts";

const L1_SENTENCE =
  "Never have a session started in a worktree; bind this chat to it, or run commands there as `cd <its path> && …`. Child sessions inherit the binding.";
const MAIN_LINE =
  "[worktree] Never have a session started in it; run commands there as `cd <its path> && …`; to edit in it or have subagents work in it, bind this chat with bind_worktree.";
const CHILD_LINE =
  "[worktree] Never have a session started in it; run commands there as `cd <its path> && …`, or report it to the parent session.";

let fx: Fixture;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
const rigs: Rig[] = [];

beforeAll(() => {
  fx = makeFixture("worktree-binding-start-guard-");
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

afterEach(() => {
  for (const rig of rigs.splice(0)) rig.dispose();
});

type Handler = (event: any, ctx: any) => any;

function load(options: Parameters<typeof createWorktreeBindingExtension>[0]) {
  const handlers = new Map<string, Handler>();
  const tools = new Map<string, any>();
  createWorktreeBindingExtension(options)({
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerCommand: () => {},
    registerTool: (tool: any) => tools.set(tool.name, tool),
  } as never);
  const call = (name: string, event: unknown, ctx: unknown): any => handlers.get(name)!(event, ctx);
  return { call, tools };
}

function counting(context: "main" | "child") {
  const redirected: string[] = [];
  const registry = new WorktreeBindingRegistry({
    requestBinding: () => "written",
    redirected: (sessionId) => redirected.push(sessionId),
  });
  return { redirected, ...load({ context, registry }) };
}

function plainContext() {
  return { sessionManager: SessionManager.inMemory(fx.root), cwd: fx.root, hasUI: false };
}

function boundContext() {
  const sessionManager = SessionManager.inMemory(fx.root);
  sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, {
    root: fx.b,
    commonDir: fx.commonDir,
  });
  return { sessionManager, cwd: fx.root, hasUI: false };
}

function resultOf(
  toolName: string,
  input: Record<string, unknown>,
  extra: { isError?: boolean; structuredContent?: unknown; toolCallId?: string } = {},
) {
  return {
    type: "tool_result",
    toolCallId: extra.toolCallId ?? "call-1",
    toolName,
    input,
    content: [{ type: "text", text: "Preparing worktree" }],
    structuredContent: extra.structuredContent,
    isError: extra.isError ?? false,
  };
}

function slashForm(path: string): string {
  return path.replace(/\\/g, "/");
}

describe("the bind_worktree description", () => {
  it("ends with the sentence that forbids having a session started in a worktree", () => {
    const { tools } = load({ context: "main" });
    const description: string = tools.get("bind_worktree").description;
    expect(description).toContain(L1_SENTENCE);
    expect(description.endsWith(L1_SENTENCE)).toBe(true);
  });
});

describe("recognising a command that adds a worktree", () => {
  const bashLine = buildShellPreamble("bash", "/path/to/worktree");
  const powershellLine = buildShellPreamble("powershell", "/path/to/worktree");

  it.each([
    "git worktree add p",
    "git worktree add",
    'git -C "a b" worktree add p',
    "git -C 'a b' worktree add p",
    "git -C a worktree add p",
    "git -c k=v worktree add -b b p",
    "git -c core.x=y -C a worktree add p",
    "git --git-dir=.git worktree add p",
    "git --git-dir .git worktree add p",
    "git --work-tree=w --no-pager worktree add p",
    "git --namespace n worktree add p",
    "git.exe worktree add p",
    "GIT.EXE worktree add p",
    "/usr/bin/git worktree add p",
    '"C:\\Program Files\\Git\\cmd\\git.exe" worktree add p',
    '"git" worktree add p',
    "cd x && git worktree add p",
    "cd x || git worktree add p",
    "echo a | git worktree add p",
    "echo a; git worktree add p",
    "echo a\ngit worktree add p",
    "echo a\r\ngit worktree add p",
    "if git worktree add p; then :; fi",
    "while git worktree add p; do :; done",
    "until git worktree add p; do :; done",
    "echo a; then git worktree add p",
    "echo a; elif git worktree add p",
    "echo a; else git worktree add p",
    "echo a; do git worktree add p",
    "! git worktree add p",
    "time git worktree add p",
    "command git worktree add p",
    "exec git worktree add p",
    "env X=1 git worktree add p",
    "( git worktree add p )",
    "{ git worktree add p; }",
    "X=1 git worktree add p",
    "X=1 Y=2 git worktree add p",
    "echo $(git worktree add p)",
    "echo `git worktree add p`",
    "& git worktree add p",
    "& 'git' worktree add p",
    "git worktree add p 2>&1",
    `${bashLine}git worktree add p`,
    `${bashLine}cd x && git worktree add p`,
    `${powershellLine}git worktree add p`,
    `${powershellLine}& git worktree add p`,
  ])("is true for %j", (command) => {
    expect(isWorktreeAddCommand(command)).toBe(true);
  });

  it.each([
    "git worktree list",
    "git worktree remove p",
    "git worktree prune",
    "git worktree",
    "git status",
    "git",
    'git commit -m "git worktree add"',
    'grep "git worktree add" f',
    "echo git worktree add",
    "echo 'git worktree add p'",
    "mygit worktree add p",
    "git-worktree add p",
    "git.exe.bak worktree add p",
    "git -C worktree add p",
    "X=1",
    "X=1 echo git worktree add p",
    "command -v git worktree add",
    "",
    "   ",
    `${bashLine}git worktree list`,
    `${powershellLine}echo hi`,
  ])("is false for %j", (command) => {
    expect(isWorktreeAddCommand(command)).toBe(false);
  });

  it.each([
    "$GIT worktree add p",
    "sh -c 'git worktree add p'",
    'eval "git worktree add p"',
    "./make-worktree.sh p",
    "node -e \"require('child_process').execSync('git worktree add p')\"",
  ])("does not see the form the design accepts missing: %j", (command) => {
    expect(isWorktreeAddCommand(command)).toBe(false);
  });

  it("is true for a separator and the words inside a quote, which the design accepts", () => {
    expect(isWorktreeAddCommand('echo "a; git worktree add p"')).toBe(true);
  });
});

describe("the line a successful git worktree add gets in its result", () => {
  it("is the main line, ahead of the content, in a session with no binding, with the structured content kept and no redirect counted", () => {
    const { call, redirected } = counting("main");
    const structured = { output: "Preparing worktree", exit_code: 0 };
    const result = call(
      "tool_result",
      resultOf("bash", { command: "git worktree add p" }, { structuredContent: structured }),
      plainContext(),
    );
    expect(result.content).toEqual([
      { type: "text", text: MAIN_LINE },
      { type: "text", text: "Preparing worktree" },
    ]);
    expect(result.structuredContent).toBe(structured);
    expect("isError" in result).toBe(false);
    expect(redirected).toEqual([]);
  });

  it("is the same for powershell", () => {
    const { call } = counting("main");
    const result = call(
      "tool_result",
      resultOf("powershell", { command: "& git worktree add p" }),
      plainContext(),
    );
    expect(result.content[0]).toEqual({ type: "text", text: MAIN_LINE });
    expect(result.content).toHaveLength(2);
  });

  it("is the child line in a child session, whether or not the child is bound", () => {
    const { call, redirected } = counting("child");
    for (const ctx of [plainContext(), boundContext()]) {
      const result = call("tool_result", resultOf("bash", { command: "git worktree add p" }), ctx);
      expect(result.content).toEqual([
        { type: "text", text: CHILD_LINE },
        { type: "text", text: "Preparing worktree" },
      ]);
    }
    expect(redirected).toEqual([]);
  });

  it("is added to a bound session's result when nothing was rewritten, and counts no redirect", () => {
    const { call, redirected } = counting("main");
    const ctx = boundContext();
    const input = { command: "git worktree add p" };
    call("tool_call", { type: "tool_call", toolCallId: "call-1", toolName: "bash", input }, ctx);
    expect(String(input.command).startsWith(buildShellPreamble("bash", fx.b))).toBe(true);
    const result = call("tool_result", resultOf("bash", input), ctx);
    expect(result.content).toEqual([
      { type: "text", text: MAIN_LINE },
      { type: "text", text: "Preparing worktree" },
    ]);
    expect(redirected).toEqual([]);
  });

  it("comes after the redirect note when the same call was rewritten, and the call is counted once", () => {
    const { call, redirected } = counting("main");
    const ctx = boundContext();
    const input = { command: `git -C ${slashForm(fx.main)} worktree add ../q` };
    call("tool_call", { type: "tool_call", toolCallId: "call-1", toolName: "bash", input }, ctx);
    const structured = { exit_code: 0 };
    const result = call(
      "tool_result",
      resultOf("bash", input, { structuredContent: structured }),
      ctx,
    );
    expect(result.content).toHaveLength(3);
    expect(result.content[0].text.startsWith("[worktree] Ran in the bound worktree:")).toBe(true);
    expect(result.content[0].text.split("\n")).toHaveLength(1);
    expect(result.content[1]).toEqual({ type: "text", text: MAIN_LINE });
    expect(result.content[2]).toEqual({ type: "text", text: "Preparing worktree" });
    expect(result.structuredContent).toBe(structured);
    expect(redirected).toEqual([ctx.sessionManager.getSessionId()]);
  });

  it("is added to a child's rewritten call after the note too", () => {
    const { call, redirected } = counting("child");
    const ctx = boundContext();
    const input = { command: `git -C ${slashForm(fx.main)} worktree add ../q` };
    call("tool_call", { type: "tool_call", toolCallId: "call-1", toolName: "bash", input }, ctx);
    const result = call("tool_result", resultOf("bash", input), ctx);
    expect(result.content[0].text.startsWith("[worktree] Ran in the bound worktree:")).toBe(true);
    expect(result.content[1]).toEqual({ type: "text", text: CHILD_LINE });
    expect(redirected).toEqual([]);
  });

  it.each(["main", "child"] as const)(
    "%s: is not added to a failed call, to git worktree list, or to a tool that is no shell",
    (context) => {
      const { call } = counting(context);
      const ctx = plainContext();
      expect(
        call(
          "tool_result",
          resultOf("bash", { command: "git worktree add p" }, { isError: true }),
          ctx,
        ),
      ).toBeUndefined();
      expect(
        call("tool_result", resultOf("bash", { command: "git worktree list" }), ctx),
      ).toBeUndefined();
      expect(
        call("tool_result", resultOf("powershell", { command: "git worktree remove p" }), ctx),
      ).toBeUndefined();
      expect(
        call("tool_result", resultOf("write", { command: "git worktree add p" }), ctx),
      ).toBeUndefined();
      expect(call("tool_result", resultOf("bash", {}), ctx)).toBeUndefined();
      expect(call("tool_result", resultOf("bash", { command: 7 }), ctx)).toBeUndefined();
    },
  );

  it("leaves a failed call's redirect note alone and adds no line after it", () => {
    const { call } = counting("main");
    const ctx = boundContext();
    const input = { command: `git -C ${slashForm(fx.main)} worktree add ../q` };
    call("tool_call", { type: "tool_call", toolCallId: "call-1", toolName: "bash", input }, ctx);
    const result = call("tool_result", resultOf("bash", input, { isError: true }), ctx);
    expect(result.content).toHaveLength(2);
    expect(result.content[0].text.startsWith("[worktree] Ran in the bound worktree:")).toBe(true);
    expect(result.content[1]).toEqual({ type: "text", text: "Preparing worktree" });
  });
});

describe("the result of a real git worktree add in a session", () => {
  async function plainRig(): Promise<Rig> {
    const rig = await startRig({
      cwd: fx.root,
      agentDir: fx.agentDir,
      factories: [createWorktreeBindingExtension({ context: "main" })],
    });
    rigs.push(rig);
    return rig;
  }

  it("starts with the main line when the command succeeds and not when it fails", async () => {
    const rig = await plainRig();
    const main = slashForm(fx.main);
    const target = slashForm(join(fx.root, "wt", "start-guard"));
    const added = await rig.call("bash", {
      command: `git -C "${main}" worktree add -q -b start-guard "${target}"`,
    });
    expect(added.isError).toBe(false);
    expect(added.text.split("\n")[0]).toBe(MAIN_LINE);
    const again = await rig.call("bash", {
      command: `git -C "${main}" worktree add -q -b start-guard "${target}"`,
    });
    expect(again.isError).toBe(true);
    expect(again.text).not.toContain(MAIN_LINE);
    const listed = await rig.call("bash", { command: `git -C "${main}" worktree list` });
    expect(listed.isError).toBe(false);
    expect(listed.text).not.toContain(MAIN_LINE);
  }, 60_000);
});
