import { describe, expect, it, vi } from "vitest";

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
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: {},
  SettingsManager: { create: () => ({}) },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: async () => ({}),
  getAgentDir: () => "",
  collectEntriesForBranchSummary: () => [],
  generateBranchSummary: async () => ({}),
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

const { SessionManager } = await vi.importActual<typeof import("@earendil-works/pi-coding-agent")>(
  "@earendil-works/pi-coding-agent",
);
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

describe("ChatPanelProvider history and the record of nested calls", () => {
  it("sends a tool result with the nestedCalls record the session saved on it", () => {
    const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
    provider.checkpointManager.pushToolCheckpointMap = vi.fn();
    const posted = vi.fn();
    provider.postEvent = posted;
    const sessionManager = SessionManager.inMemory("/project");
    sessionManager.appendMessage({ role: "user", content: "run it", timestamp: 1 });
    sessionManager.appendMessage({
      role: "assistant",
      content: [{ type: "toolCall", id: "call-1", name: "codemode", arguments: { script: "s" } }],
      stopReason: "toolUse",
      timestamp: 2,
    } as any);
    const nestedCalls = {
      calls: [
        { id: "call-1/1", name: "read", arguments: { path: "a.ts" }, status: "ok", durationMs: 4 },
        { id: "call-1/1/1", name: "bash", argumentsBytes: 9000, status: "error", error: "boom" },
      ],
      complete: false,
    };
    sessionManager.appendMessage({
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "codemode",
      content: [{ type: "text", text: "done" }],
      nestedCalls,
      isError: false,
      timestamp: 3,
    } as any);
    Object.defineProperty(provider, "session", {
      configurable: true,
      get: () => ({ sessionManager }),
    });

    provider.pushMessages();

    const history = posted.mock.calls.map((args) => args[1]).find((e) => e.kind === "history");
    const toolResult = (history.data as any[]).find((m) => m.role === "toolResult");
    expect(toolResult.nestedCalls).toEqual(nestedCalls);
  });
});

describe("ChatPanelProvider history and a truncated bash execution", () => {
  it("sends the reason the full output was not saved with the bash execution the session saved", () => {
    const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
    provider.checkpointManager.pushToolCheckpointMap = vi.fn();
    const posted = vi.fn();
    provider.postEvent = posted;
    const sessionManager = SessionManager.inMemory("/project");
    sessionManager.appendMessage({
      role: "bashExecution",
      command: "yes",
      output: "y\n",
      exitCode: 0,
      cancelled: false,
      truncated: true,
      fullOutputError: "ENOSPC: no space left on device",
      timestamp: 1,
    } as any);
    Object.defineProperty(provider, "session", {
      configurable: true,
      get: () => ({ sessionManager }),
    });

    provider.pushMessages();

    const history = posted.mock.calls.map((args) => args[1]).find((e) => e.kind === "history");
    const bash = (history.data as any[]).find((m) => m.role === "bashExecution");
    expect(bash.truncated).toBe(true);
    expect(bash.fullOutputError).toBe("ENOSPC: no space left on device");
  });
});
