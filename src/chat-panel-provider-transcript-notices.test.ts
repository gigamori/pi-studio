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

const { SessionManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");
const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

type Notices = {
  cacheMisses?: boolean;
  cacheWarming?: boolean;
  compactionCosts?: boolean;
  reasoningDrops?: boolean;
};

const ALL_ON: Notices = {
  cacheMisses: true,
  cacheWarming: true,
  compactionCosts: true,
  reasoningDrops: true,
};

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function usageOf(init: {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  total?: number;
}): any {
  const input = init.input ?? 0;
  const cacheRead = init.cacheRead ?? 0;
  const cacheWrite = init.cacheWrite ?? 0;
  const cost = {
    input: (input * 3) / 1e6,
    output: ((init.output ?? 0) * 15) / 1e6,
    cacheRead: (cacheRead * 0.3) / 1e6,
    cacheWrite: (cacheWrite * 3.75) / 1e6,
  };
  return {
    input,
    output: init.output ?? 0,
    cacheRead,
    cacheWrite,
    totalTokens: input + (init.output ?? 0) + cacheRead + cacheWrite,
    cost: { ...cost, total: init.total ?? Object.values(cost).reduce((a, b) => a + b, 0) },
  };
}

function assistantOf(
  timestamp: number,
  usage: any,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    role: "assistant",
    content: [{ type: "text", text: `reply ${timestamp}` }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-a",
    usage,
    stopReason: "stop",
    timestamp,
    ...extra,
  };
}

function thinkingDrop(count: number): any {
  return {
    type: "anthropic_input_transformations",
    message: "dropped",
    details: {
      transformations: Array.from({ length: count }, () => ({
        type: "thinking_dropped",
        reason: "signature",
      })),
    },
  };
}

function rig(notices: Notices) {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.checkpointManager.pushToolCheckpointMap = vi.fn();
  const posted = vi.fn();
  provider.postEvent = posted;
  const sessionManager = SessionManager.inMemory("/project");
  const settingsManager = SettingsManager.inMemory({ notices });
  const modelRuntime = { getModel: () => ({ cost: { cacheRead: 0.3 } }) };
  Object.defineProperty(provider, "session", {
    configurable: true,
    get: () => ({ sessionManager, settingsManager, modelRuntime }),
  });
  const history = (): any[] => {
    const events = posted.mock.calls
      .map((args) => args[1])
      .filter((e: any) => e.kind === "history");
    return events.at(-1).data;
  };
  const push = () => provider.pushMessages();
  return { provider, sessionManager, settingsManager, history, push, posted };
}

const notices = (data: any[]) => data.filter((item) => item.customType === "transcriptNotice");
const texts = (data: any[]) => notices(data).map((item) => item.content);
const user = (sm: any, text: string, timestamp = 1) =>
  sm.appendMessage({ role: "user", content: text, timestamp });

function appendMissPair(sm: any) {
  user(sm, "q1");
  sm.appendMessage(assistantOf(1000, usageOf({ cacheWrite: 50_000, output: 10 })));
  user(sm, "q2");
  sm.appendMessage(assistantOf(2000, usageOf({ input: 60_000, output: 10 })));
}

describe("cache miss notices in the timeline", () => {
  it("shows one line right after the assistant message that paid for the miss", () => {
    const { sessionManager, history, push } = rig({ cacheMisses: true });
    appendMissPair(sessionManager);
    sessionManager.appendMessage({ role: "user", content: "q3", timestamp: 3 } as any);

    push();

    const data = history();
    expect(texts(data)).toEqual([
      expect.stringMatching(/^Cache miss: 50k tokens re-billed \(~\$0\.1[34]\)$/),
    ]);
    const at = data.findIndex((item) => item.customType === "transcriptNotice");
    expect(data[at - 1]).toMatchObject({ role: "assistant", timestamp: 2000 });
    expect(data[at + 1]).toMatchObject({ role: "user", content: "q3" });
    expect(data[at]).toMatchObject({ noticeKind: "cacheMiss", tone: "warning", display: true });
    expect(data[at]).not.toHaveProperty("entryId");
  });

  it("shows nothing while notices.cacheMisses is off, and the same session shows it once on", () => {
    const { sessionManager, settingsManager, history, push } = rig({ cacheMisses: false });
    appendMissPair(sessionManager);

    push();
    expect(notices(history())).toHaveLength(0);

    settingsManager.setNotice("cacheMisses", true);
    push();
    expect(notices(history())).toHaveLength(1);

    settingsManager.setNotice("cacheMisses", false);
    push();
    expect(notices(history())).toHaveLength(0);
  });

  it("gives an errored or aborted message no line", () => {
    const { sessionManager, history, push } = rig({ cacheMisses: true });
    user(sessionManager, "q1");
    sessionManager.appendMessage(assistantOf(1000, usageOf({ cacheWrite: 50_000 })) as any);
    user(sessionManager, "q2");
    sessionManager.appendMessage(
      assistantOf(2000, usageOf({ input: 60_000 }), { stopReason: "error" }) as any,
    );

    push();

    expect(notices(history())).toHaveLength(0);
  });

  it("leaves a small miss out", () => {
    const { sessionManager, history, push } = rig({ cacheMisses: true });
    user(sessionManager, "q1");
    sessionManager.appendMessage(assistantOf(1000, usageOf({ cacheWrite: 8000 })) as any);
    user(sessionManager, "q2");
    sessionManager.appendMessage(assistantOf(2000, usageOf({ input: 8000 })) as any);

    push();

    expect(notices(history())).toHaveLength(0);
  });
});

describe("reasoning drop notices in the timeline", () => {
  it("shows a drop once and stays silent while later responses repeat the same count", () => {
    const { sessionManager, history, push } = rig({ reasoningDrops: true });
    user(sessionManager, "q1");
    sessionManager.appendMessage(
      assistantOf(1000, usageOf({ input: 10 }), { diagnostics: [thinkingDrop(2)] }) as any,
    );
    user(sessionManager, "q2");
    sessionManager.appendMessage(
      assistantOf(2000, usageOf({ input: 10 }), { diagnostics: [thinkingDrop(2)] }) as any,
    );
    user(sessionManager, "q3");
    sessionManager.appendMessage(
      assistantOf(3000, usageOf({ input: 10 }), { diagnostics: [thinkingDrop(3)] }) as any,
    );

    push();

    const data = history();
    expect(texts(data)).toEqual([
      "Anthropic dropped 2 thinking blocks: signature (details in session)",
      "Anthropic dropped 3 thinking blocks: signature (details in session)",
    ]);
    expect(notices(data).map((item) => item.noticeKind)).toEqual([
      "reasoningDrop",
      "reasoningDrop",
    ]);
  });

  it("shows nothing while notices.reasoningDrops is off", () => {
    const { sessionManager, history, push } = rig({ ...ALL_ON, reasoningDrops: false });
    user(sessionManager, "q1");
    sessionManager.appendMessage(
      assistantOf(1000, usageOf({ input: 10 }), { diagnostics: [thinkingDrop(2)] }) as any,
    );

    push();

    expect(notices(history())).toHaveLength(0);
  });
});

describe("compaction cost notices in the timeline", () => {
  const billed = usageOf({
    input: 100_000,
    output: 5000,
    cacheRead: 14_000,
    cacheWrite: 1000,
    total: 0.3,
  });

  it("shows the cost right after the compaction marker", () => {
    const { sessionManager, history, push } = rig({ compactionCosts: true });
    user(sessionManager, "old");
    const kept = user(sessionManager, "kept");
    sessionManager.appendCompaction("summary", kept, 1200, undefined, undefined, billed);

    push();

    const data = history();
    const marker = data.findIndex((item) => item.customType === "compactionMarker");
    expect(marker).toBeGreaterThan(-1);
    expect(data[marker + 1]).toMatchObject({
      customType: "transcriptNotice",
      noticeKind: "compactionCost",
      content: "Compaction: 120k tokens billed (~$0.30)",
    });
  });

  it("shows nothing for a compaction without recorded usage", () => {
    const { sessionManager, history, push } = rig({ compactionCosts: true });
    user(sessionManager, "old");
    const kept = user(sessionManager, "kept");
    sessionManager.appendCompaction("summary", kept, 1200);

    push();

    expect(notices(history())).toHaveLength(0);
  });

  it("shows nothing while notices.compactionCosts is off", () => {
    const { sessionManager, history, push } = rig({ ...ALL_ON, compactionCosts: false });
    user(sessionManager, "old");
    const kept = user(sessionManager, "kept");
    sessionManager.appendCompaction("summary", kept, 1200, undefined, undefined, billed);

    push();

    expect(notices(history())).toHaveLength(0);
  });

  it("shows only the latest compaction's cost, not an older one's", () => {
    const { sessionManager, history, push } = rig({ compactionCosts: true });
    user(sessionManager, "one");
    const keptOne = user(sessionManager, "kept one");
    sessionManager.appendCompaction("first", keptOne, 1000, undefined, undefined, billed);
    const keptTwo = user(sessionManager, "kept two");
    sessionManager.appendCompaction(
      "second",
      keptTwo,
      2000,
      undefined,
      undefined,
      usageOf({ input: 2000, total: 0.5 }),
    );

    push();

    expect(texts(history())).toEqual(["Compaction: 2.0k tokens billed (~$0.50)"]);
  });

  it("shows a branch summary's cost where the summary sits", () => {
    const { sessionManager, history, push } = rig({ compactionCosts: true });
    const first = user(sessionManager, "first");
    user(sessionManager, "second");
    sessionManager.branchWithSummary(first, "branch summary", undefined, undefined, billed);
    user(sessionManager, "after");

    push();

    const data = history();
    expect(texts(data)).toEqual(["Branch summary: 120k tokens billed (~$0.30)"]);
    const at = data.findIndex((item) => item.customType === "transcriptNotice");
    expect(data[at + 1]).toMatchObject({ role: "user", content: "after" });
  });
});

describe("cache warming notices in the timeline", () => {
  const warm = (sm: any, cost: number, note?: string) =>
    sm.appendUsage("cache_warm", "anthropic", "claude-a", usageOf({ input: 1, total: cost }), note);

  it("folds consecutive warms with one note into one dim line", () => {
    const { sessionManager, history, push } = rig({ cacheWarming: true });
    user(sessionManager, "q1");
    sessionManager.appendMessage(assistantOf(1000, usageOf({ input: 10 })) as any);
    warm(sessionManager, 0.001, "idle");
    warm(sessionManager, 0.0025, "idle");
    user(sessionManager, "q2");

    push();

    const data = history();
    expect(notices(data)).toHaveLength(1);
    const at = data.findIndex((item) => item.customType === "transcriptNotice");
    expect(data[at]).toMatchObject({
      noticeKind: "cacheWarming",
      tone: "dim",
      content: "Cache warmed (idle): $0.0035",
    });
    expect(data[at - 1]).toMatchObject({ role: "assistant" });
    expect(data[at + 1]).toMatchObject({ role: "user", content: "q2" });
  });

  it("shows nothing while notices.cacheWarming is off", () => {
    const { sessionManager, history, push } = rig({ ...ALL_ON, cacheWarming: false });
    user(sessionManager, "q1");
    warm(sessionManager, 0.001, "idle");

    push();

    expect(notices(history())).toHaveLength(0);
  });
});

describe("the settings panel host repaints open sessions after a notices write", () => {
  function hostRig() {
    const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
    const push = vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    for (const sessionId of ["s1", "s2"]) {
      provider.sessionTabRegistry.sessionRegistry.set(sessionId, { sessionId, session: {} });
    }
    return { host: provider.createSettingsPanelHost(), push };
  }

  it("pushes the history of every open session for a notices.* key", () => {
    const { host, push } = hostRig();

    host.afterSettingsWrite("notices.cacheMisses");

    expect(push.mock.calls).toEqual([
      [{ to: "sessionIfShown", sessionId: "s1" }, "s1"],
      [{ to: "sessionIfShown", sessionId: "s2" }, "s2"],
    ]);
  });

  it("pushes nothing for another settings key", () => {
    const { host, push } = hostRig();

    host.afterSettingsWrite("cacheWarming");
    host.afterSettingsWrite("noticesX");

    expect(push).not.toHaveBeenCalled();
  });
});
