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
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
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

const isBodylessCompletion = (ChatPanelProvider as any).isBodylessCompletion as (
  message: unknown,
) => boolean;

describe("ChatPanelProvider.isBodylessCompletion", () => {
  it("EC-1: true for an assistant stop turn with only a thinking block", () => {
    expect(
      isBodylessCompletion({
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "thinking", thinking: "reasoning only" }],
      }),
    ).toBe(true);
  });

  it("EC-2: true for an assistant stop turn whose text block is blank", () => {
    expect(
      isBodylessCompletion({
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "   " }],
      }),
    ).toBe(true);
  });

  it("EC-3: false when a text block has visible content", () => {
    expect(
      isBodylessCompletion({
        role: "assistant",
        stopReason: "stop",
        content: [
          { type: "thinking", thinking: "reasoning" },
          { type: "text", text: "hello" },
        ],
      }),
    ).toBe(false);
  });

  it("EC-4: false for a tool-call-only turn mid-run", () => {
    expect(
      isBodylessCompletion({
        role: "assistant",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "1", name: "read", arguments: {} }],
      }),
    ).toBe(false);
  });

  it("EC-5: false for a tool-call-only turn even when stopReason is stop", () => {
    expect(
      isBodylessCompletion({
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "toolCall", id: "1", name: "read", arguments: {} }],
      }),
    ).toBe(false);
  });

  it("EC-6: false for an error-stop turn with empty text content", () => {
    expect(
      isBodylessCompletion({
        role: "assistant",
        stopReason: "error",
        content: [{ type: "text", text: "" }],
      }),
    ).toBe(false);
  });

  it("EC-7: false for non-assistant roles and an undefined message", () => {
    expect(
      isBodylessCompletion({
        role: "user",
        content: [{ type: "text", text: "hi" }],
      }),
    ).toBe(false);
    expect(
      isBodylessCompletion({
        role: "toolResult",
        content: [],
      }),
    ).toBe(false);
    expect(isBodylessCompletion(undefined)).toBe(false);
  });

  it("EC-11: false for a stop turn whose content is only a non-empty text block and carries no thinking block", () => {
    expect(
      isBodylessCompletion({
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "reply" }],
      }),
    ).toBe(false);
  });
});
