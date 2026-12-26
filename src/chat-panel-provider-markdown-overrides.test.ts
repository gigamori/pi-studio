import { describe, expect, it, vi } from "vitest";
import type {
  MarkdownTransformContext,
  MarkdownTransformer,
} from "@earendil-works/pi-coding-agent";
import { createSessionExtUiCache } from "./ui-routing.ts";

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

function makeProvider(): any {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.checkpointManager.pushToolCheckpointMap = vi.fn();
  return provider;
}

function runnerOf(...transformers: MarkdownTransformer[]) {
  return { getMarkdownTransformers: () => transformers };
}

const BOLD_FOO: MarkdownTransformer = (markdown) => markdown.replaceAll("FOO", "**BAR**");

function assistantMessage(text: string, thinking?: string) {
  return {
    role: "assistant",
    content: [...(thinking ? [{ type: "thinking", thinking }] : []), { type: "text", text }],
    stopReason: "stop",
    timestamp: 2,
  };
}

function registerSession(provider: any, runner: unknown, sessionId = "session-A") {
  const session = {
    sessionId,
    sessionName: sessionId,
    model: undefined,
    thinkingLevel: undefined,
    isStreaming: true,
    messages: [],
    getAvailableThinkingLevels: () => [],
    sessionManager: { getBranch: () => [], buildContextEntries: () => [] },
    extensionRunner: runner,
  };
  const entry: any = {
    sessionId,
    tabId: `tab-${sessionId}`,
    session,
    uiCache: createSessionExtUiCache(),
    pendingToolCallIds: new Set<string>(),
  };
  provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
  provider.sessionTabRegistry._activeSessionId = sessionId;
  return entry;
}

function eventsOf(posted: ReturnType<typeof vi.fn>, kind: string): any[] {
  return posted.mock.calls.map((args) => args[1]).filter((e) => e.kind === kind);
}

describe("extension markdown transformers in the events the host sends", () => {
  function streamingFixture(runner: unknown) {
    const provider = makeProvider();
    const entry = registerSession(provider, runner);
    vi.spyOn(provider, "hasSurfaceForSession").mockReturnValue(true);
    const posted = vi.fn();
    provider.postEvent = posted;
    return { provider, entry, posted, subscriber: provider.createSessionSubscriber(entry) };
  }

  it("adds the override of a streamed text to chunk_start and chunk_delta as streaming, and to chunk_end as not", () => {
    const seen: MarkdownTransformContext[] = [];
    const { subscriber, posted } = streamingFixture(
      runnerOf((markdown, context) => {
        seen.push(context);
        return BOLD_FOO(markdown, context);
      }),
    );
    const message = assistantMessage("say FOO");

    subscriber({ type: "message_start", message });
    subscriber({ type: "message_update", message, assistantMessageEvent: { type: "text_delta" } });
    subscriber({ type: "message_end", message });

    const override = { type: "assistant", source: "say FOO", display: "say **BAR**" };
    expect(eventsOf(posted, "chunk_start")[0].markdownOverrides).toEqual([override]);
    expect(eventsOf(posted, "chunk_delta")[0].markdownOverrides).toEqual([override]);
    expect(eventsOf(posted, "chunk_end")[0].markdownOverrides).toEqual([override]);
    expect(seen.map((c) => c.isStreaming)).toEqual([true, true, false]);
    expect(seen.every((c) => c.messageId === undefined && c.timestamp === undefined)).toBe(true);
    expect(seen.every((c) => c.availableWidth === 80)).toBe(true);
  });

  it("sends the message itself unchanged, so a copy of it is the original text", () => {
    const { subscriber, posted } = streamingFixture(runnerOf(BOLD_FOO));
    const message = assistantMessage("say FOO");

    subscriber({ type: "message_end", message });

    expect(eventsOf(posted, "chunk_end")[0].message).toEqual(assistantMessage("say FOO"));
  });

  it("adds the overrides of the run's messages to run_end", () => {
    const { subscriber, posted } = streamingFixture(runnerOf(BOLD_FOO));

    subscriber({
      type: "agent_end",
      messages: [{ role: "user", content: "FOO" }, assistantMessage("done FOO", "think FOO")],
    });

    expect(eventsOf(posted, "run_end")[0].markdownOverrides).toEqual([
      { type: "assistant-thinking", source: "think FOO", display: "think **BAR**" },
      { type: "assistant", source: "done FOO", display: "done **BAR**" },
    ]);
  });

  it("adds nothing when no extension registered a transformer, or when the transformers change nothing", () => {
    for (const runner of [runnerOf(), runnerOf((markdown) => markdown), undefined, {}]) {
      const { subscriber, posted } = streamingFixture(runner);
      const message = assistantMessage("say FOO");
      subscriber({ type: "message_start", message });
      subscriber({ type: "message_end", message });
      subscriber({ type: "agent_end", messages: [message] });
      for (const kind of ["chunk_start", "chunk_end", "run_end"]) {
        expect(Object.hasOwn(eventsOf(posted, kind)[0], "markdownOverrides")).toBe(false);
      }
    }
  });

  it("never calls the transformers when no face shows the session", () => {
    const transformer = vi.fn((markdown: string) => markdown);
    const { provider, subscriber, posted } = streamingFixture(runnerOf(transformer));
    vi.spyOn(provider, "hasSurfaceForSession").mockReturnValue(false);

    subscriber({ type: "message_start", message: assistantMessage("FOO") });

    expect(posted).not.toHaveBeenCalled();
    expect(transformer).not.toHaveBeenCalled();
  });

  it("uses the column count a face reported as availableWidth", () => {
    const widths: number[] = [];
    const { provider, subscriber } = streamingFixture(
      runnerOf((markdown, context) => {
        widths.push(context.availableWidth);
        return markdown;
      }),
    );
    provider.sidebarSurfaceId = "sidebar-1";

    subscriber({ type: "message_start", message: assistantMessage("a") });
    provider.commandRoutes.markdown_columns({
      kind: "markdown_columns",
      columns: 64,
      origin: "sidebar-1",
    });
    subscriber({ type: "message_start", message: assistantMessage("b") });
    provider.commandRoutes.markdown_columns({
      kind: "markdown_columns",
      columns: 0,
      origin: "sidebar-1",
    });
    subscriber({ type: "message_start", message: assistantMessage("c") });

    expect(widths).toEqual([80, 64, 64]);
  });

  it("adds the override of the in-flight message to the snapshot, as streaming", () => {
    const seen: boolean[] = [];
    const { provider, entry, posted } = streamingFixture(
      runnerOf((markdown, context) => {
        seen.push(context.isStreaming);
        return BOLD_FOO(markdown, context);
      }),
    );
    entry.streamingMessage = assistantMessage("half FOO");

    provider.pushState({ to: "activeSurface" });

    const snapshot = eventsOf(posted, "snapshot")[0];
    expect(snapshot.markdownOverrides).toEqual([
      { type: "assistant", source: "half FOO", display: "half **BAR**" },
    ]);
    expect(snapshot.data.streamingMessage).toEqual(assistantMessage("half FOO"));
    expect(seen).toEqual([true]);
  });

  it("adds no override to a snapshot of a session that is not streaming", () => {
    const { provider, entry, posted } = streamingFixture(runnerOf(BOLD_FOO));
    entry.session.isStreaming = false;
    entry.streamingMessage = assistantMessage("half FOO");

    provider.pushState({ to: "activeSurface" });

    expect(Object.hasOwn(eventsOf(posted, "snapshot")[0], "markdownOverrides")).toBe(false);
  });
});

describe("extension markdown transformers in history", () => {
  function historyFixture(runner: unknown) {
    const provider = makeProvider();
    const posted = vi.fn();
    provider.postEvent = posted;
    const sessionManager = SessionManager.inMemory("/project");
    sessionManager.appendMessage({ role: "user", content: "ask FOO", timestamp: 1 });
    sessionManager.appendMessage({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "think FOO" },
        { type: "text", text: "answer FOO" },
      ],
      stopReason: "stop",
      timestamp: 2,
    } as any);
    Object.defineProperty(provider, "session", {
      configurable: true,
      get: () => ({ sessionId: "session-A", sessionManager, extensionRunner: runner }),
    });
    return { provider, posted, sessionManager };
  }

  it("adds the overrides of the assistant parts, with the entry's id and timestamp in the context", () => {
    const seen: MarkdownTransformContext[] = [];
    const { provider, posted, sessionManager } = historyFixture(
      runnerOf((markdown, context) => {
        seen.push(context);
        return BOLD_FOO(markdown, context);
      }),
    );

    provider.pushMessages();

    const history = eventsOf(posted, "history")[0];
    expect(history.markdownOverrides).toEqual([
      { type: "assistant-thinking", source: "think FOO", display: "think **BAR**" },
      { type: "assistant", source: "answer FOO", display: "answer **BAR**" },
    ]);
    const assistantEntry = sessionManager
      .getBranch()
      .find((e: any) => e.message?.role === "assistant");
    expect(seen).toHaveLength(2);
    for (const context of seen) {
      expect(context.messageId).toBe(assistantEntry!.id);
      expect(context.timestamp).toBe(assistantEntry!.timestamp);
      expect(context.isStreaming).toBe(false);
    }
    expect(seen.map((c) => c.messageType)).toEqual(["assistant-thinking", "assistant"]);
  });

  it("leaves the text of the messages in history as it is", () => {
    const { provider, posted } = historyFixture(runnerOf(BOLD_FOO));

    provider.pushMessages();

    const texts = JSON.stringify(eventsOf(posted, "history")[0].data);
    expect(texts).toContain("answer FOO");
    expect(texts).toContain("think FOO");
    expect(texts).not.toContain("BAR");
  });

  it("applies a type filter of the extension to the parts of the right type only", () => {
    const { provider, posted } = historyFixture(
      runnerOf((markdown, context) =>
        context.messageType === "assistant" ? BOLD_FOO(markdown, context) : markdown,
      ),
    );

    provider.pushMessages();

    expect(eventsOf(posted, "history")[0].markdownOverrides).toEqual([
      { type: "assistant", source: "answer FOO", display: "answer **BAR**" },
    ]);
  });

  it("adds nothing when no extension registered a transformer", () => {
    const { provider, posted } = historyFixture(runnerOf());

    provider.pushMessages();

    expect(Object.hasOwn(eventsOf(posted, "history")[0], "markdownOverrides")).toBe(false);
  });
});
