import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "@earendil-works/pi-coding-agent";
import { createSessionExtUiCache } from "./ui-routing.ts";

const clipboard = vi.hoisted(() => ({ writeText: vi.fn(async (_text: string) => {}) }));
const notices = vi.hoisted(() => ({ info: vi.fn() }));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({}),
  createStubTheme: () => ({}),
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: notices.info,
    showErrorMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  env: { clipboard },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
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

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "copy-last-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
  clipboard.writeText.mockClear();
  notices.info.mockClear();
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

type Turn = AssistantMessage | "toolResult";

const EDITOR_ORIGIN = "editor-1";

async function openSession(turns: Turn[]) {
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
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
  });
  const build = async (history: Turn[]) => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage({ role: "user", content: "question", timestamp: Date.now() });
    for (const turn of history) {
      if (turn === "toolResult") {
        manager.appendMessage({
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "read",
          content: [{ type: "text", text: "file body" }],
          isError: false,
          timestamp: Date.now(),
        });
      } else {
        manager.appendMessage(turn);
      }
    }
    const { session: built } = await createAgentSessionFromServices({
      services,
      sessionManager: manager,
      model: faux.getModel(),
    });
    return built;
  };
  const session = await build(turns);

  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  const register = (registered: typeof session) =>
    provider.sessionTabRegistry.sessionRegistry.set(registered.sessionId, {
      sessionId: registered.sessionId,
      tabId: `tab-${registered.sessionId}`,
      session: registered,
      uiCache: createSessionExtUiCache(),
      pendingToolCallIds: new Set<string>(),
    });
  register(session);
  (provider.sessionTabRegistry as any)._activeSessionId = session.sessionId;

  return {
    session,
    provider,
    async showInEditorSurface(editorTurns: Turn[]) {
      const shown = await build(editorTurns);
      register(shown);
      provider.surfaces.set(EDITOR_ORIGIN, {
        id: EDITOR_ORIGIN,
        kind: "editor",
        sessionId: shown.sessionId,
        host: { webview: { postMessage: vi.fn() } },
        subscriptions: [],
        initSeen: false,
      });
      return shown;
    },
    async copy(): Promise<{ copied: string | undefined; upstream: string | undefined }> {
      clipboard.writeText.mockClear();
      await provider.copyLastMessage();
      const written = clipboard.writeText.mock.calls.map((call) => call[0]);
      expect(written.length).toBeLessThanOrEqual(1);
      return { copied: written[0], upstream: session.getLastAssistantText() };
    },
  };
}

const text = (value: string) => fauxText(value);
const toolCall = () => fauxToolCall("read", { path: "a.ts" }, { id: "call-1" });

describe("/copy and the runtime's getLastAssistantText give the same text", () => {
  it("a plain answer", async () => {
    const { copy } = await openSession([fauxAssistantMessage([text("Hello, world.")])]);

    const { copied, upstream } = await copy();

    expect(upstream).toBe("Hello, world.");
    expect(copied).toBe(upstream);
  });

  it("an answer that contains a tool call, before and after the tool result", async () => {
    const calling = fauxAssistantMessage([text("Let me read it."), toolCall()], {
      stopReason: "toolUse",
    });
    const paused = await openSession([calling]);
    const answered = await openSession([
      calling,
      "toolResult",
      fauxAssistantMessage([text("The file says X.")]),
    ]);

    const pausedResult = await paused.copy();
    const answeredResult = await answered.copy();

    expect(pausedResult.upstream).toBe("Let me read it.");
    expect(pausedResult.copied).toBe(pausedResult.upstream);
    expect(answeredResult.upstream).toBe("The file says X.");
    expect(answeredResult.copied).toBe(answeredResult.upstream);
  });

  it("an interrupted answer that kept some text, and one that kept nothing", async () => {
    const earlier = fauxAssistantMessage([text("Earlier answer.")]);
    const partial = await openSession([
      fauxAssistantMessage([text("The answer starts")], { stopReason: "aborted" }),
    ]);
    const empty = await openSession([earlier, fauxAssistantMessage([], { stopReason: "aborted" })]);

    const partialResult = await partial.copy();
    const emptyResult = await empty.copy();

    expect(partialResult.upstream).toBe("The answer starts");
    expect(partialResult.copied).toBe(partialResult.upstream);
    expect(emptyResult.upstream).toBe("Earlier answer.");
    expect(emptyResult.copied).toBe(emptyResult.upstream);
  });
});

describe("/copy follows the runtime when the last assistant message has no text, several text blocks or surrounding whitespace", () => {
  it("a last message that is only a tool call", async () => {
    const { copy } = await openSession([
      fauxAssistantMessage([text("Earlier answer.")]),
      fauxAssistantMessage([toolCall()], { stopReason: "toolUse" }),
      "toolResult",
    ]);

    const { copied, upstream } = await copy();

    expect(upstream).toBe("Earlier answer.");
    expect(copied).toBe(upstream);
  });

  it("a last message that only thinks, cut off by an interruption", async () => {
    const { copy } = await openSession([
      fauxAssistantMessage([text("Earlier answer.")]),
      fauxAssistantMessage([fauxThinking("Let me think")], { stopReason: "aborted" }),
    ]);

    const { copied, upstream } = await copy();

    expect(upstream).toBe("Earlier answer.");
    expect(copied).toBe(upstream);
  });

  it("a last message that failed without any content", async () => {
    const { copy } = await openSession([
      fauxAssistantMessage([text("Earlier answer.")]),
      fauxAssistantMessage([], { stopReason: "error", errorMessage: "overloaded" }),
    ]);

    const { copied, upstream } = await copy();

    expect(upstream).toBe("Earlier answer.");
    expect(copied).toBe(upstream);
  });

  it("does not skip a successful message with no text", async () => {
    const { copy } = await openSession([
      fauxAssistantMessage([text("Earlier answer.")]),
      fauxAssistantMessage([], { stopReason: "stop" }),
    ]);
    const { copied, upstream } = await copy();
    expect(upstream).toBeUndefined();
    expect(copied).toBeUndefined();
    expect(notices.info).toHaveBeenCalledWith("No assistant message to copy");
  });

  it("a message with text blocks on both sides of a tool call", async () => {
    const { copy } = await openSession([
      fauxAssistantMessage([text("Before."), toolCall(), text("After.")], {
        stopReason: "toolUse",
      }),
    ]);

    const { copied, upstream } = await copy();

    expect(upstream).toBe("Before.After.");
    expect(copied).toBe(upstream);
  });

  it("an answer that ends with a line break", async () => {
    const { copy } = await openSession([fauxAssistantMessage([text("Done.\n")])]);

    const { copied, upstream } = await copy();

    expect(upstream).toBe("Done.");
    expect(copied).toBe(upstream);
  });
});

describe("/copy takes the text from the runtime", () => {
  it("copies what getLastAssistantText returns, whatever the transcript holds", async () => {
    const { session, copy } = await openSession([fauxAssistantMessage([text("Hello, world.")])]);
    vi.spyOn(session, "getLastAssistantText").mockReturnValue("from the runtime");

    const { copied } = await copy();

    expect(copied).toBe("from the runtime");
    expect(notices.info).toHaveBeenCalledWith("Copied to clipboard");
  });

  it("copies nothing and says so when the runtime has no text", async () => {
    const { session, copy } = await openSession([fauxAssistantMessage([text("Hello, world.")])]);
    vi.spyOn(session, "getLastAssistantText").mockReturnValue(undefined);

    const { copied } = await copy();

    expect(copied).toBeUndefined();
    expect(notices.info).toHaveBeenCalledWith("No assistant message to copy");
  });
});

describe("/copy takes the answer of the session the command came from", () => {
  const written = () => clipboard.writeText.mock.calls.map((call) => call[0]);

  async function twoSessions(
    editorTurns: Turn[] = [fauxAssistantMessage([text("Editor answer.")])],
  ) {
    const opened = await openSession([fauxAssistantMessage([text("Active answer.")])]);
    const shown = await opened.showInEditorSurface(editorTurns);
    return { ...opened, shown };
  }

  it("copies the answer of the session an editor surface shows, not the active tab's, for the command and for the route", async () => {
    const { provider } = await twoSessions();

    await provider.executeCommandByLabel("/copy", EDITOR_ORIGIN);
    await provider.handleCommand({ kind: "copy_last", origin: EDITOR_ORIGIN });

    expect(written()).toEqual(["Editor answer.", "Editor answer."]);
    expect(notices.info).toHaveBeenCalledWith("Copied to clipboard");
  });

  it("copies the active tab's answer for a surface that shows the active tab and for an origin it does not know", async () => {
    const { provider } = await twoSessions();

    await provider.executeCommandByLabel("/copy", "sidebar-1");
    await provider.handleCommand({ kind: "copy_last", origin: "" });

    expect(written()).toEqual(["Active answer.", "Active answer."]);
  });

  it("copies the answer of the surface the palette command is used from", async () => {
    const { provider } = await twoSessions();

    provider.lastActiveSurfaceId = EDITOR_ORIGIN;
    await provider.copyLastMessage();

    expect(written()).toEqual(["Editor answer."]);
  });

  it("does not fall back to the active tab's answer when the surface's own session has none", async () => {
    const { provider } = await twoSessions([
      fauxAssistantMessage([toolCall()], { stopReason: "toolUse" }),
      "toolResult",
    ]);

    await provider.executeCommandByLabel("/copy", EDITOR_ORIGIN);

    expect(written()).toEqual([]);
    expect(notices.info).toHaveBeenCalledWith("No assistant message to copy");
  });
});
