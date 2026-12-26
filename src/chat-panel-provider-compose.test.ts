import { beforeEach, describe, expect, it, vi } from "vitest";

const vs = vi.hoisted(() => ({
  openTextDocument: vi.fn(),
  showTextDocument: vi.fn(async () => undefined),
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
    showTextDocument: vs.showTextDocument,
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: [],
    openTextDocument: vs.openTextDocument,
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

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider() {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.postEvent = vi.fn();
  const reveal = vi.fn();
  provider.surfaces.set("s1", {
    id: "s1",
    host: { webview: { postMessage: vi.fn() }, reveal },
    subscriptions: [],
    initSeen: false,
    kind: "sidebar",
  });
  provider.sidebarSurfaceId = "s1";
  (provider.sessionTabRegistry as any)._activeSessionId = "sess-1";
  return { provider, reveal };
}

describe("ChatPanelProvider compose in editor", () => {
  const document = { text: "", isClosed: false, getText: () => document.text };

  beforeEach(() => {
    document.text = "";
    document.isClosed = false;
    vs.openTextDocument.mockReset();
    vs.openTextDocument.mockImplementation(async (options: { content: string }) => {
      document.text = options.content;
      return document;
    });
  });

  it("asks the active chat for its input, opens it, and puts the edited text back as a replacement", async () => {
    const { provider, reveal } = makeProvider();

    const composing = provider.composeInEditor();
    const [target, request] = provider.postEvent.mock.calls[0];
    expect(target).toEqual({ to: "surface", surfaceId: "s1" });
    expect(request).toEqual({ kind: "compose_request", requestId: expect.any(String) });

    await provider.commandRoutes.compose_draft({
      kind: "compose_draft",
      origin: "s1",
      requestId: request.requestId,
      text: "outline the change",
    });
    await composing;
    expect(vs.openTextDocument).toHaveBeenCalledWith({
      content: "outline the change",
      language: "markdown",
    });

    document.text = "outline the change in three steps";
    await provider.useEditorContentAsPrompt();

    expect(provider.postEvent).toHaveBeenLastCalledWith(
      { to: "surface", surfaceId: "s1" },
      { kind: "inject_text", text: "outline the change in three steps", raw: true, replace: true },
    );
    expect(reveal).toHaveBeenCalled();
  });

  it("ignores a compose_draft that answers no request", async () => {
    const { provider } = makeProvider();

    await provider.commandRoutes.compose_draft({
      kind: "compose_draft",
      origin: "s1",
      requestId: "stray",
      text: "x",
    });

    expect(vs.openTextDocument).not.toHaveBeenCalled();
  });
});
