import { describe, expect, it, vi } from "vitest";

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: (bridge: any) => bridge,
  createStubTheme: () => ({}),
}));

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
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: [],
  },
  Uri: {
    file: (p: string) => ({ fsPath: p }),
    joinPath: (base: unknown, ...segs: string[]) => ({
      fsPath: `${(base as any).fsPath}/${segs.join("/")}`,
    }),
  },
  ViewColumn: { Active: -1, Beside: 2, One: 1, Two: 2, Three: 3, Four: 4 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: { list: vi.fn(async () => []) },
  SettingsManager: { create: () => ({}) },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: async () => ({}),
  getAgentDir: () => "",
  collectEntriesForBranchSummary: () => [],
  generateBranchSummary: async () => ({}),
  keyText: (keybinding: string) => `key:${keybinding}`,
  keyHint: (keybinding: string, description: string) => `key:${keybinding} ${description}`,
}));
vi.mock("@gigamori/pi-subagent", () => ({
  createSubagentTool: () => ({}),
  discoverAgents: async () => [],
}));
vi.mock("@gigamori/pi-todolist", () => ({
  buildTodolistProgress: () => ({}),
  getTodolistState: () => undefined,
  restoreActiveTodolist: () => {},
  setTodolistStateChangeCallback: () => {},
  cleanupTodolistSession: () => {},
}));

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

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
    globalState: {
      get: (_key: string, def?: unknown) => def,
      update: () => Promise.resolve(),
    },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

interface Harness {
  provider: any;
  posted: any[];
  renderCalls: string[];
  renderResults: string[];
  contexts: any[];
}

const sessionOf = new WeakMap<object, unknown>();

function makeHarness(): Harness {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  const posted: any[] = [];
  const renderCalls: string[] = [];
  const renderResults: string[] = [];
  const contexts: any[] = [];
  sessionOf.set(provider, {
    settingsManager: { getOutputPad: () => 0 },
    getToolDefinition: () => ({
      renderCall: (_args: unknown, _theme: unknown, context: any) => {
        renderCalls.push(context.toolCallId);
        contexts.push(context);
        return { render: () => ["call line"] };
      },
      renderResult: (_result: unknown, _options: unknown, _theme: unknown, context: any) => {
        renderResults.push(context.toolCallId);
        contexts.push(context);
        return { render: () => ["result line"] };
      },
    }),
  });
  provider.hasSurfaceForSession = () => true;
  provider.postEvent = (_target: unknown, event: unknown) => {
    posted.push(event);
  };
  return { provider, posted, renderCalls, renderResults, contexts };
}

function feed(provider: any, events: unknown[]): void {
  const entry = {
    sessionId: "session-A",
    session: sessionOf.get(provider),
    pendingToolCallIds: new Set<string>(),
  };
  const subscriber = provider.createSessionSubscriber(entry) as (event: unknown) => void;
  for (const event of events) subscriber(event);
}

const start = (toolCallId: string, parentToolCallId?: string) => ({
  type: "tool_execution_start",
  toolCallId,
  toolName: "toolX",
  args: { path: "a.txt" },
  ...(parentToolCallId === undefined ? {} : { parentToolCallId }),
});

const update = (toolCallId: string, parentToolCallId?: string) => ({
  type: "tool_execution_update",
  toolCallId,
  toolName: "toolX",
  args: { path: "a.txt" },
  partialResult: { content: [{ type: "text", text: "part" }] },
  ...(parentToolCallId === undefined ? {} : { parentToolCallId }),
});

const end = (toolCallId: string, parentToolCallId?: string) => ({
  type: "tool_execution_end",
  toolCallId,
  toolName: "toolX",
  result: { content: [{ type: "text", text: "ok" }] },
  isError: false,
  ...(parentToolCallId === undefined ? {} : { parentToolCallId }),
});

const toolMessages = (posted: any[]) =>
  posted.filter((m) => /^tool_(begin|delta|done)$/.test(m.kind));

describe("tool events of a call another tool made", () => {
  it("carry the id of the calling tool call on begin, delta and done", () => {
    const { provider, posted } = makeHarness();
    feed(provider, [
      start("call-1/1", "call-1"),
      update("call-1/1", "call-1"),
      end("call-1/1", "call-1"),
    ]);
    expect(toolMessages(posted).map((m) => [m.kind, m.callId, m.parentToolCallId])).toEqual([
      ["tool_begin", "call-1/1", "call-1"],
      ["tool_delta", "call-1/1", "call-1"],
      ["tool_done", "call-1/1", "call-1"],
    ]);
  });

  it("name the immediate caller when a nested call itself makes a call", () => {
    const { provider, posted } = makeHarness();
    feed(provider, [start("call-1/4/1", "call-1/4"), end("call-1/4/1", "call-1/4")]);
    expect(toolMessages(posted).map((m) => m.parentToolCallId)).toEqual(["call-1/4", "call-1/4"]);
  });

  it("leave the field off the messages of a call the model issued", () => {
    const { provider, posted } = makeHarness();
    feed(provider, [start("call-1"), update("call-1"), end("call-1")]);
    const messages = toolMessages(posted);
    expect(messages).toHaveLength(3);
    for (const message of messages) {
      expect(message, "a top-level message must stay free of the field").not.toHaveProperty(
        "parentToolCallId",
      );
    }
  });

  it("are not pre-rendered, while the same events of a model-issued call are", () => {
    const { provider, posted, renderCalls, renderResults } = makeHarness();
    feed(provider, [start("call-1/1", "call-1"), end("call-1/1", "call-1")]);
    expect(renderCalls).toEqual([]);
    expect(renderResults).toEqual([]);
    for (const message of toolMessages(posted)) {
      expect(message).not.toHaveProperty("preRenderedCall");
      expect(message).not.toHaveProperty("preRenderedResult");
    }

    const control = makeHarness();
    feed(control.provider, [start("call-2"), end("call-2")]);
    expect(control.renderCalls.length).toBeGreaterThan(0);
    expect(control.renderResults).toEqual(["call-2"]);
    const done = toolMessages(control.posted).find((m) => m.kind === "tool_done");
    expect(done.preRenderedResult).toEqual(["result line"]);
    for (const context of control.contexts) {
      expect(typeof context.keyText, "the renderer gets pi's keyText").toBe("function");
      expect(typeof context.keyHint, "the renderer gets pi's keyHint").toBe("function");
    }
  });
});
