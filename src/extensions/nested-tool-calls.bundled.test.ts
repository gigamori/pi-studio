import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  TOOL_WATCH_CUSTOM_TYPE,
  buildToolWatchPromptNote,
  createPiClaudeAgentExtension,
} from "@gigamori/pi-claude-agent-sdk";
import { createSkillForkExtension } from "@gigamori/pi-skill-fork";
import { createTaskflowExtension } from "@gigamori/pi-taskflow";
import { createTodolistExtension } from "@gigamori/pi-todolist";
import { createToolLoopGuardExtension } from "@gigamori/pi-tool-loop-guard";

type Handler = (event: any, ctx: any) => unknown;

function fakePi() {
  const handlers = new Map<string, Handler[]>();
  const tools = new Map<string, any>();
  const sent: unknown[] = [];
  const pi = new Proxy({} as Record<string | symbol, unknown>, {
    get(_target, prop) {
      if (prop === "then") return undefined;
      if (prop === "on") {
        return (event: string, handler: Handler) => {
          handlers.set(event, [...(handlers.get(event) ?? []), handler]);
        };
      }
      if (prop === "registerTool") return (tool: { name: string }) => tools.set(tool.name, tool);
      if (prop === "sendMessage") return (message: unknown) => sent.push(message);
      if (prop === "events") return { on: () => () => {}, emit: () => {} };
      return () => undefined;
    },
  });
  const fire = async (event: string, payload: unknown, ctx: unknown) => {
    const results: unknown[] = [];
    for (const handler of handlers.get(event) ?? []) results.push(await handler(payload, ctx));
    return results;
  };
  return { pi: pi as never, handlers, tools, sent, fire };
}

const topLevel = (id: string) => ({ toolCallId: id });
const nested = (parent: string, n: number) => ({
  toolCallId: `${parent}/${n}`,
  parentToolCallId: parent,
});

let root: string;
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "nested-calls-bundled-")));
  for (const key of ["PI_CODING_AGENT_DIR", "CLAUDE_CODE_EXECUTABLE"])
    saved[key] = process.env[key];
  mkdirSync(join(root, "agent"), { recursive: true });
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  process.env.CLAUDE_CODE_EXECUTABLE = join(root, "no-claude");
});

afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

describe("tool-loop-guard: a nested call's end counts toward the session's run", () => {
  const unknownTool = (ids: object) => ({
    type: "tool_execution_end",
    toolName: "nope",
    isError: true,
    result: { content: [{ type: "text", text: "Tool nope not found" }], details: {} },
    ...ids,
  });
  const success = (toolName: string, ids: object) => ({
    type: "tool_execution_end",
    toolName,
    isError: false,
    result: { content: [{ type: "text", text: "ok" }], details: {} },
    ...ids,
  });

  function guard(sid: string) {
    const { pi, fire } = fakePi();
    createToolLoopGuardExtension()(pi);
    let aborts = 0;
    const ctx = { sessionManager: { getSessionId: () => sid }, abort: () => void aborts++ };
    return {
      end: (event: unknown) => fire("tool_execution_end", event, ctx),
      aborts: () => aborts,
    };
  }

  it.each([
    ["the model", [topLevel("call-1"), topLevel("call-2"), topLevel("call-3")]],
    ["another tool", [nested("call-1", 1), nested("call-1", 2), nested("call-1", 3)]],
    [
      "the model and then another tool",
      [topLevel("call-1"), nested("call-2", 1), nested("call-2", 2)],
    ],
  ])("aborts after three unknown-tool failures in a row that %s made", async (label, ids) => {
    const g = guard(`loop-${label}`);
    for (const id of ids) await g.end(unknownTool(id));
    expect(g.aborts()).toBe(1);
  });

  it.each([
    ["a nested success", success("read", nested("call-1", 2))],
    ["the calling tool's own end", success("call_tool", topLevel("call-1"))],
  ])("does not abort when %s breaks the run", async (label, breaker) => {
    const g = guard(`reset-${label}`);
    await g.end(unknownTool(nested("call-1", 1)));
    await g.end(unknownTool(nested("call-1", 3)));
    await g.end(breaker);
    await g.end(unknownTool(nested("call-2", 1)));
    expect(g.aborts()).toBe(0);
  });
});

describe("claude-agent-sdk: a nested call's end is not recorded, so it never stands for a model call", () => {
  const PROVIDER = "pi-claude-agent-sdk";

  function provider(providerId = PROVIDER) {
    const { pi, fire } = fakePi();
    createPiClaudeAgentExtension({ onProviderError: () => {} })(pi);
    const appended: Array<{ customType: string; data: any }> = [];
    const sid = `sdk-${Math.random().toString(36).slice(2)}`;
    const ctx = {
      model: { provider: providerId },
      sessionManager: {
        getSessionId: () => sid,
        appendCustomEntry: (customType: string, data: unknown) => {
          appended.push({ customType, data });
          return `entry-${appended.length}`;
        },
      },
    };
    const end = (toolName: string, text: string, ids: object) =>
      fire(
        "tool_execution_end",
        {
          type: "tool_execution_end",
          toolName,
          isError: false,
          result: { content: [{ type: "text", text }], details: {} },
          ...ids,
        },
        ctx,
      );
    return { end, appended, key: `session:${sid}` };
  }

  const missingResultOf = (id: string, name: string) => ({
    messages: [
      {
        role: "assistant",
        content: [{ type: "toolCall", id, name, arguments: {} }],
        timestamp: 1,
      },
    ],
  });

  it("appends a tool-watch entry for the end of a model-issued call and none for a nested call's", async () => {
    const p = provider();
    await p.end("read", "inner", nested("call-1", 1));
    await p.end("call_tool", "outer", topLevel("call-1"));
    expect(p.appended.map((e) => e.customType)).toEqual([TOOL_WATCH_CUSTOM_TYPE]);
    expect(p.appended.map((e) => [e.data.toolCallId, e.data.toolName, e.data.content])).toEqual([
      ["call-1", "call_tool", "outer"],
    ]);
  });

  it("recovers a missing model call's result from that call's own record, not from its nested calls", async () => {
    const p = provider();
    await p.end("read", "inner", nested("call-1", 1));
    await p.end("call_tool", "outer", topLevel("call-1"));
    const note = buildToolWatchPromptNote(p.key, missingResultOf("call-1", "call_tool") as never);
    expect(note).toContain("id=call-1, status=ok");
    expect(note).toContain("outer");
    expect(note).not.toContain("inner");
    expect(note).not.toContain("call-1/1");
  });

  it("records nothing for another provider, whichever made the call", async () => {
    const p = provider("faux");
    await p.end("read", "inner", nested("call-1", 1));
    await p.end("call_tool", "outer", topLevel("call-1"));
    expect(p.appended).toEqual([]);
  });

  it("drops an older record after 256 later model calls", async () => {
    const p = provider();
    await p.end("read", "first", topLevel("call-1"));
    for (let i = 0; i < 256; i++) await p.end("read", "later", topLevel(`call-${i + 2}`));
    const note = buildToolWatchPromptNote(p.key, missingResultOf("call-1", "read") as never);
    expect(note).toContain("missing execution");
    expect(note).not.toContain("first");
  });

  it("keeps an older record however many nested calls end after it", async () => {
    const p = provider();
    await p.end("read", "first", topLevel("call-1"));
    for (let i = 0; i < 300; i++) await p.end("read", "later", nested("call-2", i + 1));
    const note = buildToolWatchPromptNote(p.key, missingResultOf("call-1", "read") as never);
    expect(note, "nested ends must not take the 256 tracked slots").toContain(
      "id=call-1, status=ok",
    );
    expect(note).toContain("first");
  });
});

describe("todolist: the draft gate blocks a nested call like a model call", () => {
  async function gate() {
    const { pi, tools, fire } = fakePi();
    createTodolistExtension()(pi);
    const sid = `todo-${Math.random().toString(36).slice(2)}`;
    const ctx = { sessionManager: { getSessionId: () => sid, getSessionName: () => undefined } };
    const call = async (toolName: string, ids: object) =>
      (await fire("tool_call", { type: "tool_call", toolName, input: {}, ...ids }, ctx))[0];
    const write = (status: string) =>
      tools
        .get("todo_write")
        .execute(
          "call-0",
          { origin: "user_directed", todos: [{ id: "t1", text: "plan", status }] },
          undefined,
          undefined,
          ctx,
        );
    return { call, write };
  }

  it.each([
    ["the model", topLevel("call-1")],
    ["another tool", nested("call-1", 1)],
  ])(
    "blocks a call that %s makes while a draft waits, and lets todo_write through",
    async (_l, ids) => {
      const g = await gate();
      expect(await g.call("read", ids)).toBeUndefined();
      await g.write("draft");
      expect(await g.call("read", ids)).toMatchObject({ block: true });
      expect(await g.call("todo_write", ids)).toBeUndefined();
    },
  );
});

describe("skill-fork: a nested read of a forkable SKILL.md is replaced like a model read", () => {
  let skillFile: string;

  beforeAll(() => {
    const dir = join(root, "agent", "skills", "worker");
    mkdirSync(dir, { recursive: true });
    skillFile = join(dir, "SKILL.md");
    writeFileSync(skillFile, "---\nname: worker\ndescription: Works.\ncontext: fork\n---\nBody\n");
    writeFileSync(join(root, "plain.md"), "plain\n");
  });

  async function readHook() {
    const { pi, fire } = fakePi();
    createSkillForkExtension({
      childExtensions: { entries: [], defaultAll: false },
      stopGraceSeconds: 0.02,
    })(pi);
    const ctx = {
      cwd: root,
      isProjectTrusted: () => true,
      sessionManager: { getSessionId: () => "fork-host", getSessionFile: () => undefined },
      model: {
        id: "none",
        name: "none",
        api: "nested-test-none",
        provider: "nested-test-none",
        baseUrl: "http://127.0.0.1:9",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 1000,
        maxTokens: 100,
      },
      modelRegistry: {},
      signal: undefined,
    };
    return async (path: string, ids: object, isError = false) =>
      (
        await fire(
          "tool_result",
          {
            type: "tool_result",
            toolName: "read",
            input: { path },
            content: [{ type: "text", text: readFileSync(path, "utf-8") }],
            isError,
            ...ids,
          },
          ctx,
        )
      )[0] as { content: Array<{ text: string }> } | undefined;
  }

  const withoutRunId = (text: string | undefined) => text?.replace(/ run="[^"]*"/, "");

  it("replaces the read result with the fork's result tag for both", async () => {
    const read = await readHook();
    const top = await read(skillFile, topLevel("call-1"));
    const inner = await read(skillFile, nested("call-2", 1));
    expect(top?.content[0]?.text).toMatch(/^<skill-fork-result name="worker" outcome="error"/);
    expect(top?.content[0]?.text).toContain("No API key found for nested-test-none.");
    expect(withoutRunId(inner?.content[0]?.text)).toBe(withoutRunId(top?.content[0]?.text));
  });

  it("leaves a read of another file and a failed read alone for both", async () => {
    const read = await readHook();
    for (const ids of [topLevel("call-1"), nested("call-2", 1)]) {
      expect(await read(join(root, "plain.md"), ids)).toBeUndefined();
      expect(await read(skillFile, ids, true)).toBeUndefined();
    }
  });
});

const HAS_UV = spawnSync("uv", ["--version"], { shell: false }).status === 0;

describe.skipIf(!HAS_UV)(
  "taskflow: the vendored hooks decide a nested call like a model call",
  () => {
    let project: string;
    let counter = 0;
    const freshSessionId = () => {
      counter += 1;
      return `eeeeeeee-eeee-7eee-8eee-${String(counter).padStart(12, "0")}`;
    };

    beforeEach(() => {
      project = join(root, `taskflow-${counter}`);
      mkdirSync(join(project, "_projects", "_state"), { recursive: true });
    });

    function hooks(sid: string) {
      const { pi, fire } = fakePi();
      createTaskflowExtension({ mode: "full", log: () => {} })(pi);
      const ctx = {
        cwd: project,
        sessionManager: {
          getSessionId: () => sid,
          getSessionFile: () => undefined,
          getEntries: () => [],
        },
        signal: undefined,
      };
      return {
        call: async (input: object, ids: object) =>
          (
            await fire("tool_call", { type: "tool_call", toolName: "grep", input, ...ids }, ctx)
          )[0] as { block?: boolean; reason?: string } | undefined,
        result: (path: string, ids: object, isError = false) =>
          fire(
            "tool_result",
            {
              type: "tool_result",
              toolName: "write",
              input: { path, content: "x" },
              content: [],
              isError,
              ...ids,
            },
            ctx,
          ),
      };
    }

    it("denies an unanchored Grep over project-notes/ with the same reason, and allows an anchored one", async () => {
      const h = hooks(freshSessionId());
      const unanchored = { path: "project-notes/foo.md", pattern: "widget" };
      const top = await h.call(unanchored, topLevel("call-1"));
      expect(top?.block).toBe(true);
      expect(await h.call(unanchored, nested("call-2", 1))).toEqual(top);
      const anchored = { path: "project-notes/foo.md", pattern: "foo.md::widget" };
      expect(await h.call(anchored, topLevel("call-3"))).toBeUndefined();
      expect(await h.call(anchored, nested("call-4", 1))).toBeUndefined();
    });

    it("records a successful write in the touched ledger, and skips a failed one", async () => {
      const sid = freshSessionId();
      writeFileSync(join(project, "_projects", "_state", `${sid}.json`), "{}", "utf-8");
      const h = hooks(sid);
      await h.result("project-notes/specs/top.md", topLevel("call-1"));
      await h.result("project-notes/specs/inner.md", nested("call-2", 1));
      await h.result("project-notes/specs/failed.md", nested("call-2", 2), true);
      const ledger = join(project, "_projects", "_state", `${sid}.touched`);
      expect(existsSync(ledger)).toBe(true);
      const lines = readFileSync(ledger, "utf-8").split(/\r?\n/).filter(Boolean);
      expect(lines).toEqual(["project-notes/specs/top.md", "project-notes/specs/inner.md"]);
    });
  },
);
