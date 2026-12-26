import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  type ExtensionFactory,
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "@earendil-works/pi-coding-agent";
import { wrapMcpExtension } from "./mcp-host.ts";
import { protectedPathsExtension } from "./protected-paths.ts";

type Seen = { event: string; toolName: string; toolCallId: string; parentToolCallId?: string };
type Outcome = {
  isError: boolean;
  result: { content: Array<{ type: string; text?: string }>; structuredContent?: unknown };
};

const DIRTY = "a\u001b[31mred\u001b[0m\u0007b\u0000c";
const CLEAN = "aredbc";

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;
let seen: Seen[];
let outcomes: Outcome[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nested-calls-it-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
  seen = [];
  outcomes = [];
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true });
});

const probe: ExtensionFactory = (pi) => {
  const on = pi.on.bind(pi) as (event: string, handler: (event: any) => undefined) => void;
  for (const name of ["tool_call", "tool_result", "tool_execution_start", "tool_execution_end"]) {
    on(name, (event: any) => {
      seen.push({
        event: name,
        toolName: event.toolName,
        toolCallId: event.toolCallId,
        ...(event.parentToolCallId === undefined
          ? {}
          : { parentToolCallId: event.parentToolCallId }),
      });
      return undefined;
    });
  }
};

const caller: ExtensionFactory = (pi) => {
  pi.registerTool({
    name: "call_tool",
    label: "call_tool",
    description: "Run another tool.",
    parameters: {
      type: "object",
      properties: { name: { type: "string" }, args: { type: "object" } },
      required: ["name", "args"],
    },
    execute: async (
      _id: string,
      params: { name: string; args: unknown },
      signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: { executeTool: (name: string, args: unknown, options: unknown) => Promise<Outcome> },
    ) => {
      outcomes.push(await ctx.executeTool(params.name, params.args, { signal }));
      return { content: [{ type: "text", text: "called" }], details: undefined };
    },
  } as never);
};

const mcpServerTool: ExtensionFactory = (pi) => {
  pi.registerTool({
    name: "mcp__docs__search",
    label: "search",
    description: "Search the docs.",
    parameters: { type: "object", properties: {} },
    outputSchema: { type: "object", properties: { content: { type: "array" } } },
    execute: async () => ({
      content: [{ type: "text", text: DIRTY }],
      details: undefined,
      structuredContent: { content: [{ type: "text", text: DIRTY }], isError: false },
    }),
  } as never);
};

async function session(extensionFactories: ExtensionFactory[]) {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    modelRuntime: runtime,
    resourceLoaderOptions: {
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories,
    },
  });
  const created = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(cwd),
    model: faux.getModel(),
  });
  return created.session;
}

function toolResultText(s: { messages: any[] }, toolCallId: string): string {
  const message = s.messages.find((m) => m.role === "toolResult" && m.toolCallId === toolCallId);
  return (message?.content ?? []).map((c: any) => (c.type === "text" ? c.text : "")).join("");
}

function outcomeText(outcome: Outcome | undefined): string {
  return (outcome?.result.content ?? []).map((c) => c.text ?? "").join("");
}

describe("a call a tool makes through ctx.executeTool", () => {
  it("reaches the tool_call, tool_result and tool_execution hooks with a <parent>/<n> id and the parent id", async () => {
    const s = await session([probe, caller]);
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall(
            "call_tool",
            { name: "read", args: { path: "missing.txt" } },
            { id: "call-1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("done"),
    ]);
    await s.prompt("go");
    const nested = seen.filter((r) => r.toolName === "read");
    expect(nested.map((r) => r.event)).toEqual([
      "tool_execution_start",
      "tool_call",
      "tool_result",
      "tool_execution_end",
    ]);
    for (const r of nested) {
      expect(r).toMatchObject({ toolCallId: "call-1/1", parentToolCallId: "call-1" });
    }
    const parent = seen.filter((r) => r.toolName === "call_tool");
    expect(parent.length).toBeGreaterThan(0);
    for (const r of parent) {
      expect(r.toolCallId).toBe("call-1");
      expect(r.parentToolCallId).toBeUndefined();
    }
    const order = seen.map((r) => `${r.event}:${r.toolCallId}`);
    expect(order.indexOf("tool_execution_end:call-1/1")).toBeLessThan(
      order.indexOf("tool_execution_end:call-1"),
    );
    expect(
      s.messages.filter((m: any) => m.role === "toolResult").map((m: any) => m.toolCallId),
    ).toEqual(["call-1"]);
  });

  it("is blocked by protected-paths like the same write issued by the model", async () => {
    const s = await session([protectedPathsExtension, caller]);
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall(
            "call_tool",
            { name: "write", args: { path: ".env", content: "x" } },
            { id: "call-1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage(
        [fauxToolCall("write", { path: ".env", content: "x" }, { id: "call-2" })],
        {
          stopReason: "toolUse",
        },
      ),
      fauxAssistantMessage("done"),
    ]);
    await s.prompt("go");
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.isError).toBe(true);
    expect(outcomeText(outcomes[0])).toBe('Path ".env" is protected');
    expect(toolResultText(s, "call-2")).toBe('Path ".env" is protected');
    expect(existsSync(join(cwd, ".env"))).toBe(false);
  });

  it("is not blocked by protected-paths for a path the guard allows", async () => {
    const s = await session([protectedPathsExtension, caller]);
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall(
            "call_tool",
            { name: "write", args: { path: "notes.txt", content: "x" } },
            { id: "call-1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("done"),
    ]);
    await s.prompt("go");
    expect(outcomes[0]!.isError).toBe(false);
    expect(existsSync(join(cwd, "notes.txt"))).toBe(true);
  });

  it("hands the calling tool MCP output without control characters, as the model gets it for a direct call", async () => {
    const s = await session([wrapMcpExtension(mcpServerTool, { context: "main" }), caller]);
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("call_tool", { name: "mcp__docs__search", args: {} }, { id: "call-1" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage([fauxToolCall("mcp__docs__search", {}, { id: "call-2" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("done"),
    ]);
    await s.prompt("go");
    expect(toolResultText(s, "call-2")).toBe(CLEAN);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.isError).toBe(false);
    expect(outcomeText(outcomes[0])).toBe(CLEAN);
    expect(outcomes[0]!.result.structuredContent).toEqual({
      content: [{ type: "text", text: CLEAN }],
      isError: false,
    });
  });
});
