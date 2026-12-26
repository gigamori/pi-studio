import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: { getConfiguration: () => ({ get: () => undefined }), workspaceFolders: [] },
  Uri: {
    file: (p: string) => ({ fsPath: p }),
    joinPath: (base: unknown, ...segs: string[]) => ({
      fsPath: `${(base as any).fsPath}/${segs.join("/")}`,
    }),
  },
  ViewColumn: { Active: -1, Beside: 2, One: 1, Two: 2, Three: 3, Four: 4 },
  ProgressLocation: { Notification: 15 },
}));

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nested-wire-it-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true });
});

function makeContext(): any {
  const store = new Map<string, unknown>();
  return {
    workspaceState: {
      get: (key: string, def?: unknown) => (store.has(key) ? store.get(key) : def),
      update: (key: string, val: unknown) => {
        store.set(key, val);
        return Promise.resolve();
      },
    },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

const caller: ExtensionFactory = (pi) => {
  pi.registerTool({
    name: "call_tool",
    label: "call_tool",
    description: "Run other tools.",
    parameters: {
      type: "object",
      properties: { calls: { type: "array" } },
      required: ["calls"],
    },
    execute: async (
      _id: string,
      params: { calls: Array<{ name: string; args: unknown }> },
      signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: { executeTool: (name: string, args: unknown, options: unknown) => Promise<unknown> },
    ) => {
      for (const call of params.calls) await ctx.executeTool(call.name, call.args, { signal });
      return { content: [{ type: "text", text: "called" }], details: undefined };
    },
  } as never);
};

describe("nested calls of a real session on their way to the WebView", () => {
  it("post every nested event with the id of its caller and every model-issued event without one", async () => {
    const faux = fauxProvider({ provider: "faux" });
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
        extensionFactories: [caller],
      },
    });
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: SessionManager.inMemory(cwd),
      model: faux.getModel(),
    });

    const same = { path: "same.txt" };
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall(
            "call_tool",
            {
              calls: [
                { name: "write", args: { path: "a.txt", content: "x" } },
                { name: "read", args: same },
                { name: "read", args: same },
                { name: "call_tool", args: { calls: [{ name: "read", args: { path: "a.txt" } }] } },
              ],
            },
            { id: "call-1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage([fauxToolCall("read", same, { id: "call-2" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("done"),
    ]);

    const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
    provider.hasSurfaceForSession = () => true;
    const posted: any[] = [];
    provider.postEvent = (_target: unknown, event: unknown) => {
      posted.push(event);
    };
    const subscriber = provider.createSessionSubscriber({
      sessionId: session.sessionId,
      session,
      pendingToolCallIds: new Set<string>(),
    }) as (event: unknown) => void;

    const raw: any[] = [];
    session.subscribe((event: any) => {
      if (String(event.type).startsWith("tool_execution_")) raw.push(event);
      subscriber(event);
    });
    await session.prompt("go");

    const wire = posted.filter((m) => m.kind === "tool_begin" || m.kind === "tool_done");
    const brief = (id: string, parent: string | undefined) => `${id}<-${parent ?? "-"}`;
    expect(wire.map((m) => brief(m.callId, m.parentToolCallId))).toEqual(
      raw.map((e) => brief(e.toolCallId, e.parentToolCallId)),
    );
    expect(
      wire.filter((m) => m.parentToolCallId !== undefined).map((m) => `${m.kind}:${m.callId}`),
    ).toEqual([
      "tool_begin:call-1/1",
      "tool_done:call-1/1",
      "tool_begin:call-1/2",
      "tool_done:call-1/2",
      "tool_begin:call-1/3",
      "tool_done:call-1/3",
      "tool_begin:call-1/4",
      "tool_begin:call-1/4/1",
      "tool_done:call-1/4/1",
      "tool_done:call-1/4",
    ]);
    expect(wire.find((m) => m.callId === "call-1/4/1").parentToolCallId).toBe("call-1/4");
    for (const topLevel of wire.filter((m) => m.callId === "call-1" || m.callId === "call-2")) {
      expect(topLevel).not.toHaveProperty("parentToolCallId");
    }
    expect(wire.map((m) => `${m.kind}:${m.callId}`).slice(-2)).toEqual([
      "tool_begin:call-2",
      "tool_done:call-2",
    ]);
  }, 60_000);
});
