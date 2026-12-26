import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { registerPlatform, type Platform } from "../core/platform.ts";
import { WORKTREE_BINDING_CUSTOM_TYPE, defaultWorktreeFsIo } from "./worktree-binding-core.ts";
import {
  buildShellPreamble,
  createWorkTreeListCache,
  listWorkTreeRoots,
  rewriteShellCommand,
  stripShellPreamble,
} from "./worktree-binding-guard.ts";
import { createWorktreeBindingExtension } from "./worktree-binding.ts";
import { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";
import {
  addWorktree,
  git,
  makeFixture,
  removeTree,
  type Fixture,
} from "./worktree-binding-test-support.ts";

const WIN32 = process.platform === "win32";

let fx: Fixture;

beforeAll(() => {
  fx = makeFixture("worktree-binding-unit-");
}, 60_000);

afterAll(async () => {
  await removeTree(fx.root);
});

type Handler = (event: any, ctx: any) => unknown;

function buildHandlers(options: Parameters<typeof createWorktreeBindingExtension>[0]) {
  const handlers = new Map<string, Handler>();
  const factory = createWorktreeBindingExtension(options);
  factory({
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerCommand: () => {},
    registerTool: () => {},
  } as never);
  const call = (name: string, event: unknown, ctx: unknown): any => handlers.get(name)!(event, ctx);
  return { call };
}

function boundContext(binding = { root: fx.b, commonDir: fx.commonDir }, extra: object = {}) {
  const sessionManager = SessionManager.inMemory(fx.root);
  sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, binding);
  return { sessionManager, cwd: fx.root, hasUI: false, ...extra };
}

function toolCall(toolCallId: string, toolName: string, input: Record<string, unknown>) {
  return { type: "tool_call", toolCallId, toolName, input };
}

function toolResult(toolCallId: string, toolName: string, structuredContent?: unknown) {
  return {
    type: "tool_result",
    toolCallId,
    toolName,
    input: {},
    content: [{ type: "text", text: "tool output" }],
    structuredContent,
    isError: false,
  };
}

describe("the note added to the result of a rewritten call", () => {
  it("puts one line per rewrite in front of the content and hands back the structured content unchanged", () => {
    const { call } = buildHandlers({ context: "main" });
    const ctx = boundContext();
    const input = { path: join(fx.main, "n.txt"), content: "x" };
    call("tool_call", toolCall("t1", "write", input), ctx);
    const structured = { output: "o", exit_code: 0 };
    const result = call("tool_result", toolResult("t1", "write", structured), ctx);
    expect(result.content).toEqual([
      {
        type: "text",
        text: `[worktree] Ran in the bound worktree: ${join(fx.main, "n.txt")} → ${join(fx.b, "n.txt")}`,
      },
      { type: "text", text: "tool output" },
    ]);
    expect(result.structuredContent).toBe(structured);
    expect("isError" in result).toBe(false);
  });

  it("writes one line for each other-worktree path in a shell command", () => {
    const { call } = buildHandlers({ context: "main" });
    const ctx = boundContext();
    const first = join(fx.main, "one.txt").replace(/\\/g, "/");
    const second = join(fx.t2, "two.txt").replace(/\\/g, "/");
    call("tool_call", toolCall("t2", "bash", { command: `cp ${first} ${second}` }), ctx);
    const result = call("tool_result", toolResult("t2", "bash"), ctx);
    const text: string = result.content[0].text;
    expect(text.split("\n")).toHaveLength(2);
    expect(text).toContain(first);
    expect(text).toContain(second);
  });

  it("adds nothing for a relative path, a path no other worktree holds, or a command that names none", () => {
    const { call } = buildHandlers({ context: "main" });
    const ctx = boundContext();
    call("tool_call", toolCall("a", "write", { path: "rel.txt", content: "x" }), ctx);
    call(
      "tool_call",
      toolCall("b", "write", { path: join(fx.projects, "p.txt"), content: "x" }),
      ctx,
    );
    call("tool_call", toolCall("c", "bash", { command: "echo hi" }), ctx);
    for (const id of ["a", "b", "c"]) {
      expect(call("tool_result", toolResult(id, "write"), ctx)).toBeUndefined();
    }
  });

  it("adds the line for a nested call too", () => {
    const { call } = buildHandlers({ context: "main" });
    const ctx = boundContext();
    call(
      "tool_call",
      { ...toolCall("p/1", "read", { path: join(fx.main, "a.txt") }), parentToolCallId: "p" },
      ctx,
    );
    const result = call(
      "tool_result",
      { ...toolResult("p/1", "read"), parentToolCallId: "p" },
      ctx,
    );
    expect(result.content[0].text).toContain("[worktree] Ran in the bound worktree:");
  });

  it("forgets a call at its tool_execution_end whether or not its result passed through", () => {
    let pending: (() => number) | undefined;
    const { call } = buildHandlers({
      context: "main",
      inspectPending: (reader) => {
        pending = reader;
      },
    });
    const ctx = boundContext();
    call(
      "tool_call",
      toolCall("x1", "write", { path: join(fx.main, "x1.txt"), content: "x" }),
      ctx,
    );
    call(
      "tool_call",
      toolCall("x2", "write", { path: join(fx.main, "x2.txt"), content: "x" }),
      ctx,
    );
    expect(pending!()).toBe(2);
    call("tool_result", toolResult("x1", "write"), ctx);
    expect(pending!()).toBe(1);
    call("tool_execution_end", { type: "tool_execution_end", toolCallId: "x2" }, ctx);
    expect(pending!()).toBe(0);
  });
});

describe("the count of calls run in the bound worktree", () => {
  function counting(context: "main" | "child") {
    const seen: string[] = [];
    const registry = new WorktreeBindingRegistry({
      requestBinding: () => "written",
      redirected: (sessionId) => seen.push(sessionId),
    });
    return { seen, ...buildHandlers({ context, registry }) };
  }

  it("counts a call that was rewritten once, at its result, under the session id of the call", () => {
    const { call, seen } = counting("main");
    const ctx = boundContext();
    call(
      "tool_call",
      toolCall("r1", "bash", { command: `cd ${fx.main} && echo a > ${join(fx.main, "a.txt")}` }),
      ctx,
    );
    expect(seen).toEqual([]);
    call("tool_result", toolResult("r1", "bash"), ctx);
    expect(seen).toEqual([ctx.sessionManager.getSessionId()]);
  });

  it("does not count a call with nothing rewritten, or one stopped before it ran", () => {
    const { call, seen } = counting("main");
    const ctx = boundContext();
    call("tool_call", toolCall("a", "write", { path: "rel.txt", content: "x" }), ctx);
    call("tool_result", toolResult("a", "write"), ctx);
    call("tool_call", toolCall("b", "write", { path: join(fx.main, "b.txt"), content: "x" }), ctx);
    call("tool_execution_end", { type: "tool_execution_end", toolCallId: "b" }, ctx);
    expect(seen).toEqual([]);
  });

  it("does not count a call of a child session", () => {
    const { call, seen } = counting("child");
    const ctx = boundContext();
    call("tool_call", toolCall("c1", "write", { path: join(fx.main, "c.txt"), content: "x" }), ctx);
    const result = call("tool_result", toolResult("c1", "write"), ctx);
    expect(result.content[0].text).toContain("[worktree] Ran in the bound worktree:");
    expect(seen).toEqual([]);
  });
});

describe("a call the guard must leave alone or stop cleanly", () => {
  const touching = {
    ...defaultWorktreeFsIo,
    realpath: () => {
      throw new Error("the file system was touched");
    },
    stat: () => {
      throw new Error("the file system was touched");
    },
    readFile: () => {
      throw new Error("the file system was touched");
    },
    readdir: () => {
      throw new Error("the file system was touched");
    },
  };

  it("does nothing, and does not touch the file system, for a session with no binding", () => {
    const { call } = buildHandlers({ context: "main", io: touching });
    const ctx = { sessionManager: SessionManager.inMemory(fx.root), cwd: fx.root, hasUI: false };
    const input = { path: join(fx.main, "u.txt"), content: "x" };
    expect(call("tool_call", toolCall("u", "write", input), ctx)).toBeUndefined();
    expect(input.path).toBe(join(fx.main, "u.txt"));
  });

  it("does nothing for a session whose session manager has no entries to read", () => {
    const { call } = buildHandlers({ context: "main" });
    const ctx = { sessionManager: { getSessionId: () => "s" }, cwd: fx.root, hasUI: false };
    expect(call("tool_call", toolCall("u", "bash", { command: "echo" }), ctx)).toBeUndefined();
  });

  it("does nothing for a tool that is neither a file tool nor a shell", () => {
    const { call } = buildHandlers({ context: "main", io: touching });
    const ctx = boundContext();
    expect(
      call("tool_call", toolCall("c", "custom_tool", { path: join(fx.main, "c") }), ctx),
    ).toBeUndefined();
  });

  it("blocks with a reason, instead of throwing, when the guard fails inside a bound session", () => {
    const { call } = buildHandlers({ context: "main" });
    const ctx = boundContext();
    const input: Record<string, unknown> = {};
    Object.defineProperty(input, "path", {
      get() {
        throw new Error("boom");
      },
    });
    const verdict = call("tool_call", toolCall("e", "write", input), ctx);
    expect(verdict.block).toBe(true);
    expect(verdict.reason).toContain("boom");
  });

  it("tells the user through the session's own UI when it has one, once, and not through the platform", () => {
    const notify = vi.fn();
    registerPlatform({
      ui: {
        notify: () => {
          throw new Error("the platform was used");
        },
      },
    } as unknown as Platform);
    const { call } = buildHandlers({ context: "main" });
    const missing = join(fx.root, "no-such-worktree");
    const ctx = boundContext(
      { root: missing, commonDir: fx.commonDir },
      { hasUI: true, ui: { notify } },
    );
    const first = call("tool_call", toolCall("s1", "bash", { command: "echo" }), ctx);
    call("tool_call", toolCall("s2", "bash", { command: "echo" }), ctx);
    expect(first.block).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![1]).toBe("warning");
    expect(notify.mock.calls[0]![0]).toContain(missing);
  });

  it("blocks, whatever the repository, a path in any worktree when the parent session is unknown", async () => {
    const { guardFileToolPath } = await import("./worktree-binding-guard.ts");
    const state = {
      kind: "stopped" as const,
      root: undefined,
      commonDir: undefined,
      cause: "parent-unknown" as const,
    };
    const cache = createWorkTreeListCache();
    const verdict = (path: string) =>
      guardFileToolPath({
        toolName: "write",
        rawPath: path,
        state,
        cwd: fx.root,
        io: defaultWorktreeFsIo,
        cache,
        audience: "main",
      });
    expect(verdict(join(fx.main, "x")).action).toBe("block");
    expect(verdict(join(fx.other, "x")).action).toBe("block");
    expect(verdict(join(fx.projects, "x")).action).toBe("pass");
    const reason = (verdict(join(fx.main, "x")) as { reason: string }).reason;
    expect(reason).toContain("parent session's worktree binding");
  });
});

describe("a session with no binding keeps the input of every tool call as it was", () => {
  const calls: { toolName: string; input: Record<string, unknown> }[] = [
    { toolName: "read", input: { path: "notes/a.txt" } },
    { toolName: "write", input: { path: "notes/b.txt", content: "x" } },
    {
      toolName: "edit",
      input: { path: "notes/c.txt", edits: [{ oldText: "a", newText: "b" }] },
    },
    { toolName: "grep", input: { pattern: "x" } },
    { toolName: "find", input: { pattern: "*.ts" } },
    { toolName: "ls", input: {} },
    { toolName: "bash", input: { command: "echo hi > out.txt\ncat < in.txt" } },
    { toolName: "powershell", input: { command: "'hi' | Out-File out.txt" } },
  ];

  function plainContext(context: "main" | "child", registry: WorktreeBindingRegistry) {
    if (context === "main") {
      return { sessionManager: SessionManager.inMemory(fx.root), cwd: fx.root, hasUI: false };
    }
    registry.register("parent-plain", () => ({ kind: "none" }), {});
    const sessionManager = SessionManager.create(fx.root, join(fx.root, "sessions", "plain"));
    sessionManager.appendCustomEntry("session-lineage", {
      kind: "subagent",
      parentSessionId: "parent-plain",
      parentSessionPath: "/path/to/parent.jsonl",
      goal: "child goal",
    });
    return { sessionManager, cwd: fx.root, hasUI: false };
  }

  it.each(["main", "child"] as const)(
    "%s: returns nothing, leaves the input equal to what came in, and leaves no note for any of the eight tools",
    (context) => {
      const registry = new WorktreeBindingRegistry();
      let pendingCount: (() => number) | undefined;
      const { call } = buildHandlers({
        context,
        registry,
        inspectPending: (reader) => {
          pendingCount = reader;
        },
      });
      const ctx = plainContext(context, registry);
      if (context === "main") call("session_start", { type: "session_start" }, ctx);
      try {
        const changed: string[] = [];
        calls.forEach(({ toolName, input }, index) => {
          const id = `w11-${context}-${index}`;
          const live = structuredClone(input);
          const verdict = call("tool_call", toolCall(id, toolName, live), ctx);
          if (verdict !== undefined)
            changed.push(`${toolName}: returned ${JSON.stringify(verdict)}`);
          if (!isDeepStrictEqual(live, input)) {
            changed.push(`${toolName}: input became ${JSON.stringify(live)}`);
          }
          const note = call("tool_result", toolResult(id, toolName), ctx);
          if (note !== undefined) changed.push(`${toolName}: result got a note`);
        });
        expect(changed).toEqual([]);
        expect(
          call(
            "before_agent_start",
            { messageType: "user", systemPrompt: "base", prompt: "go" },
            ctx,
          ),
        ).toBeUndefined();
        expect(pendingCount!()).toBe(0);
        expect(registry.lookup(ctx.sessionManager.getSessionId())).toEqual({ kind: "none" });
      } finally {
        registry.dispose();
      }
    },
  );
});

describe.runIf(WIN32)("the move line and the paths rewritten in a shell command", () => {
  const cache = createWorkTreeListCache();
  const slash = (path: string): string => path.replace(/\\/g, "/");
  const bound = () => ({ root: fx.b, commonDir: fx.commonDir });
  const rewrite = (command: string, dialect: "bash" | "powershell" = "bash") =>
    rewriteShellCommand({
      command,
      dialect,
      bound: bound(),
      io: defaultWorktreeFsIo,
      cache,
      audience: "main",
    });

  it("builds the bash line with the path in forward slashes and a quote written as '\\''", () => {
    expect(buildShellPreamble("bash", "C:\\a\\b'c")).toBe("cd -- 'C:/a/b'\\''c' || exit 1\n");
  });

  it("builds the PowerShell line with every kind of single quote doubled and both statements", () => {
    const quotes = "'\u2018\u2019\u201A\u201B";
    expect(buildShellPreamble("powershell", `C:/a/${quotes}`)).toBe(
      `Set-Location -LiteralPath 'C:\\a\\${quotes
        .split("")
        .map((char) => char + char)
        .join(
          "",
        )}' -ErrorAction Stop; [Environment]::CurrentDirectory = (Get-Location -PSProvider FileSystem).ProviderPath\n`,
    );
  });

  it("strips the move line only when the command starts with exactly that line", () => {
    const line = buildShellPreamble("bash", fx.b);
    expect(stripShellPreamble(`${line}echo hi`, "bash", fx.b)).toBe("echo hi");
    expect(stripShellPreamble(`  ${line}echo hi`, "bash", fx.b)).toBe(`  ${line}echo hi`);
    expect(stripShellPreamble("echo hi", "bash", fx.b)).toBe("echo hi");
  });

  it("writes each spelling of the main checkout's path back in the same spelling of the bound path", () => {
    const m = fx.main;
    const result = rewrite(`echo ${m}\\a ${slash(m)}/b '${m}\\c'`);
    expect(result.action).toBe("ok");
    const command = (result as { command: string }).command;
    expect(command).toContain(`echo ${fx.b}\\a ${slash(fx.b)}/b '${fx.b}\\c'`);
  });

  it("treats a quote, a space, a separator or the end after the path as the end of the path", () => {
    const m = slash(fx.main);
    for (const tail of [`'`, `"`, ` `, `;`, `|`, `)`, `\u2019`, ``]) {
      const result = rewrite(`echo x > ${m}/f${tail}`);
      expect(result.action, tail).toBe("ok");
      expect((result as { command: string }).command, tail).toContain(`${slash(fx.b)}/f`);
    }
  });

  it("leaves a name that only starts with the path, the bound worktree, the common dir and git directories alone", () => {
    const m = slash(fx.main);
    for (const text of [
      `echo ${m}x/f`,
      `echo ${slash(fx.b)}/f`,
      `echo ${slash(fx.commonDir)}/config`,
      `echo ${m}/.git/hooks`,
      `echo ${slash(fx.b)}/.git`,
    ]) {
      const result = rewrite(text);
      expect(result.action, text).toBe("ok");
      expect((result as { command: string }).command, text).toBe(
        `${buildShellPreamble("bash", fx.b)}${text}`,
      );
    }
  });

  it("stops a path alone in an argument unless it follows cd or git -C, and stops the whole command", () => {
    const t = slash(fx.t2);
    for (const text of [
      `rm -rf ${t}`,
      `ls ${t}`,
      `echo ok; rm -rf ${t}`,
      `git --work-tree=${t} status`,
    ]) {
      expect(rewrite(text).action, text).toBe("block");
    }
    for (const text of [
      `cd ${t}`,
      `cd -P ${t}`,
      `echo a\ncd -- ${t}`,
      `git -C ${t} status`,
      `git --no-pager -C ${t} status`,
      `Set-Location -LiteralPath '${t}'`,
      `Set-Location \u2018${t}\u2019`,
      `Push-Location -Path ${t}`,
      `SL ${t}`,
    ]) {
      expect(rewrite(text).action, text).toBe("ok");
    }
    expect(rewrite("Set-Location -ErrorAction Stop " + t).action).toBe("block");
  });

  it("keeps an unrelated path and a path in another repository as written", () => {
    const o = slash(fx.other);
    const text = `cat ${o}/a.txt ${slash(fx.projects)}/note.md`;
    expect((rewrite(text) as { command: string }).command).toBe(
      `${buildShellPreamble("bash", fx.b)}${text}`,
    );
  });
});

describe.runIf(WIN32)("the list of a repository's worktree roots", () => {
  it("includes the main checkout and each linked worktree, and notices a worktree that was moved", () => {
    const local = makeFixture("worktree-binding-list-");
    try {
      const cache = createWorkTreeListCache();
      const first = listWorkTreeRoots(local.commonDir, cache);
      expect(first.map((root) => root.toLowerCase()).sort()).toEqual(
        [local.main, local.b, local.t2].map((root) => root.toLowerCase()).sort(),
      );
      const moved = join(local.root, "wt", "t2-moved");
      git(local.main, "worktree", "move", local.t2, moved);
      const second = listWorkTreeRoots(local.commonDir, cache);
      expect(second.map((root) => root.toLowerCase())).toContain(moved.toLowerCase());
      expect(second.map((root) => root.toLowerCase())).not.toContain(local.t2.toLowerCase());
      const extra = addWorktree(local.main, join(local.root, "wt", "t3"), "t3");
      expect(listWorkTreeRoots(local.commonDir, cache).map((root) => root.toLowerCase())).toContain(
        extra.toLowerCase(),
      );
    } finally {
      rmSync(local.root, { recursive: true, force: true });
    }
  });

  it("holds only the directory above a common dir that has no worktrees entry", () => {
    const gone = join(fx.root, "gone", ".git");
    mkdirSync(join(fx.root, "gone"), { recursive: true });
    expect(listWorkTreeRoots(gone, createWorkTreeListCache())).toEqual([join(fx.root, "gone")]);
    expect(existsSync(gone)).toBe(false);
  });
});

beforeEach(() => {
  registerPlatform({ ui: { notify: () => {} } } as unknown as Platform);
});
