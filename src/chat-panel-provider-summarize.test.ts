import { describe, expect, it, vi, beforeEach } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

const { collectMock, convertMock, generateMock } = vi.hoisted(() => ({
  collectMock: vi.fn(),
  convertMock: vi.fn(),
  generateMock: vi.fn(),
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: [],
  },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: {},
  SettingsManager: { create: () => ({}) },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: async () => ({}),
  getAgentDir: () => "",
  collectEntriesForBranchSummary: collectMock,
  convertToLlm: convertMock,
  generateBranchSummary: generateMock,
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
const actualPi = await vi.importActual<typeof import("@earendil-works/pi-coding-agent")>(
  "@earendil-works/pi-coding-agent",
);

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
    globalState: { get: (_k: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(): any {
  const p = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  p.postEvent = vi.fn();
  return p;
}

function setSession(provider: any, session: unknown): void {
  Object.defineProperty(provider, "session", { configurable: true, get: () => session });
}

function physicalRuntime(): any {
  return {
    getModel: (provider: string, id: string) => ({ provider, id }),
    getPhysicalModel: (provider: string, id: string) => ({ provider, id }),
    resolveModel: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("handleSummarizeBranch — F2 stale-leaf recapture", () => {
  it("restores the head to the leaf re-read after the await, not the stale one", async () => {
    const provider = makeProvider();
    let currentLeaf = "L0";
    const branchCalls: string[] = [];
    const targetSm = {
      getLeafId: () => currentLeaf,
      branch: (id: string) => branchCalls.push(id),
      branchWithSummary: vi.fn(),
    };
    setSession(provider, {
      sessionManager: { id: "active" },
      model: { provider: "x" },
      modelRuntime: physicalRuntime(),
      agent: { streamFunction: vi.fn() },
    });
    collectMock.mockReturnValue({ entries: [{}] });
    generateMock.mockImplementation(async () => {
      currentLeaf = "L1";
      return { summary: "SUMMARY" };
    });

    const outcome = await provider.handleSummarizeBranch(targetSm, "leaf");

    expect(outcome).toEqual({ status: "summarized" });
    expect(targetSm.branchWithSummary).toHaveBeenCalledTimes(1);
    expect(branchCalls).toEqual(["leaf", "L1"]);
  });

  it("folds a missing leaf into null for collection, and returns the head with resetLeaf", async () => {
    const provider = makeProvider();
    const branchCalls: string[] = [];
    const targetSm = {
      getLeafId: () => undefined,
      branch: (id: string) => branchCalls.push(id),
      resetLeaf: vi.fn(),
      branchWithSummary: vi.fn(),
    };
    setSession(provider, {
      sessionManager: { id: "active" },
      model: { provider: "x" },
      modelRuntime: physicalRuntime(),
      agent: { streamFunction: vi.fn() },
    });
    collectMock.mockReturnValue({ entries: [{}] });
    generateMock.mockResolvedValue({ summary: "SUMMARY" });

    const outcome = await provider.handleSummarizeBranch(targetSm, "leaf");

    expect(outcome).toEqual({ status: "summarized" });
    expect(collectMock).toHaveBeenCalledWith(targetSm, "leaf", null);
    expect(targetSm.branchWithSummary).toHaveBeenCalledTimes(1);
    expect(branchCalls).toEqual(["leaf"]);
    expect(targetSm.resetLeaf).toHaveBeenCalledTimes(1);
  });

  it("restores the head to the leaf that appeared during the await when it started as null", async () => {
    const provider = makeProvider();
    let currentLeaf: string | null = null;
    const branchCalls: string[] = [];
    const targetSm = {
      getLeafId: () => currentLeaf,
      branch: (id: string) => branchCalls.push(id),
      resetLeaf: vi.fn(),
      branchWithSummary: vi.fn(),
    };
    setSession(provider, {
      sessionManager: { id: "active" },
      model: { provider: "x" },
      modelRuntime: physicalRuntime(),
      agent: { streamFunction: vi.fn() },
    });
    collectMock.mockReturnValue({ entries: [{}] });
    generateMock.mockImplementation(async () => {
      currentLeaf = "L1";
      return { summary: "SUMMARY" };
    });

    const outcome = await provider.handleSummarizeBranch(targetSm, "leaf");

    expect(outcome).toEqual({ status: "summarized" });
    expect(collectMock).toHaveBeenCalledWith(targetSm, "leaf", null);
    expect(branchCalls).toEqual(["leaf", "L1"]);
    expect(targetSm.resetLeaf).not.toHaveBeenCalled();
  });
});

describe("handleSummarizeBranch — F3 concurrent guard", () => {
  it("refuses a second run while one is already in progress", async () => {
    const provider = makeProvider();
    setSession(provider, {
      sessionManager: { id: "active" },
      model: { provider: "x" },
      agent: { streamFunction: vi.fn() },
    });
    provider._summarizeAbort = new AbortController();

    const outcome = await provider.handleSummarizeBranch({ id: "target" }, "leaf");

    expect(outcome.status).toBe("error");
    expect(outcome.message).toMatch(/already in progress/);
    expect(collectMock).not.toHaveBeenCalled();
    expect(generateMock).not.toHaveBeenCalled();
  });
});

describe("handleSummarizeBranch -- the entries it collects from a real session", () => {
  function buildTree() {
    const sm = actualPi.SessionManager.inMemory("/project");
    const user = (text: string) => sm.appendMessage({ role: "user", content: text, timestamp: 1 });
    const assistant = (text: string) =>
      sm.appendMessage({
        role: "assistant",
        content: [{ type: "text", text }],
        timestamp: 1,
      } as any);
    const u1 = user("first");
    const a1 = assistant("first answer");
    const u2a = user("target try");
    const a2a = assistant("target answer");
    sm.branch(a1);
    const u2b = user("current try");
    const a2b = assistant("current answer");
    const u3b = user("current follow up");
    return { sm, u1, a1, u2a, a2a, u2b, a2b, u3b };
  }

  function setup() {
    const provider = makeProvider();
    setSession(provider, {
      sessionId: "session-A",
      sessionManager: {},
      model: { provider: "x", id: "m" },
      modelRuntime: physicalRuntime(),
      agent: { streamFunction: vi.fn() },
    });
    collectMock.mockImplementationOnce(actualPi.collectEntriesForBranchSummary);
    generateMock.mockResolvedValue({ summary: "SUMMARY" });
    return { provider, ...buildTree() };
  }

  it("summarizes the entries only the target branch has, oldest first", async () => {
    const { provider, sm, u2a, a2a } = setup();

    const outcome = await provider.handleSummarizeBranch(sm, a2a);

    expect(outcome).toEqual({ status: "summarized" });
    const entries = generateMock.mock.calls[0]![0] as Array<{ id: string }>;
    expect(entries.map((entry) => entry.id)).toEqual([u2a, a2a]);
  });

  it("summarizes the whole target branch when the head is before any entry, and leaves the head there", async () => {
    const { provider, sm, u1, a1, u2a, a2a } = setup();
    sm.resetLeaf();
    expect(sm.getLeafId()).toBeNull();

    const outcome = await provider.handleSummarizeBranch(sm, a2a);

    expect(outcome).toEqual({ status: "summarized" });
    const entries = generateMock.mock.calls[0]![0] as Array<{ id: string }>;
    expect(entries.map((entry) => entry.id)).toEqual([u1, a1, u2a, a2a]);
    const summaries = sm.getEntries().filter((entry) => entry.type === "branch_summary");
    expect(summaries.map((entry) => entry.parentId)).toEqual([a2a]);
    expect(sm.getLeafId()).toBeNull();
  });

  it("keeps the head on an entry that was appended while the summary ran from a head before any entry", async () => {
    const { provider, sm, a2a } = setup();
    sm.resetLeaf();
    let appended: string | undefined;
    generateMock.mockImplementation(async () => {
      appended = sm.appendMessage({ role: "user", content: "typed meanwhile", timestamp: 1 });
      return { summary: "SUMMARY" };
    });

    const outcome = await provider.handleSummarizeBranch(sm, a2a);

    expect(outcome).toEqual({ status: "summarized" });
    expect(appended).toBeDefined();
    expect(sm.getLeafId()).toBe(appended);
  });

  it("control arm -- a node on the path to the current leaf has nothing to summarize", async () => {
    const { provider, sm, a1 } = setup();

    const outcome = await provider.handleSummarizeBranch(sm, a1);

    expect(outcome).toMatchObject({ status: "empty" });
    expect(generateMock).not.toHaveBeenCalled();
  });
});

describe("handleSummarizeBranch — tree reopen after summarizing the active session", () => {
  function setup() {
    const provider = makeProvider();
    const sm = {
      getLeafId: () => "L0",
      branch: vi.fn(),
      branchWithSummary: vi.fn(),
      getTree: () => [],
      getEntry: () => undefined,
      getLabel: () => undefined,
    };
    setSession(provider, {
      sessionId: "session-A",
      sessionManager: sm,
      model: { provider: "x" },
      modelRuntime: physicalRuntime(),
      agent: { streamFunction: vi.fn() },
    });
    provider.checkpointManager = { validateCheckpoints: vi.fn(), getCheckpoints: () => [] };
    provider.handleTreeOpen = vi.fn(async () => {});
    collectMock.mockReturnValue({ entries: [{}] });
    generateMock.mockResolvedValue({ summary: "SUMMARY" });
    return { provider, sm };
  }

  it("reopens the tree on the surface that started the summary", async () => {
    const { provider, sm } = setup();

    const outcome = await provider.handleSummarizeBranch(sm, "leaf", "surface-origin");

    expect(outcome).toEqual({ status: "summarized" });
    expect(provider.handleTreeOpen).toHaveBeenCalledWith("surface-origin");
  });

  it("control arm -- the dashboard flow, with no origin, sends the tree to the active surface", async () => {
    const { provider, sm } = setup();

    const outcome = await provider.handleSummarizeBranch(sm, "leaf");

    expect(outcome).toEqual({ status: "summarized" });
    expect(provider.handleTreeOpen).not.toHaveBeenCalled();
    expect(provider.postEvent).toHaveBeenCalledWith(
      { to: "activeSurface" },
      expect.objectContaining({ kind: "tree_data", nodes: [] }),
    );
  });
});

describe("handleSummarizeBranch -- a surface that shows a session other than the active one", () => {
  const PAGE = "page-1";
  const EDITOR = "editor-1";

  function makeSm(id: string): any {
    return {
      id,
      getLeafId: () => "L0",
      branch: vi.fn(),
      branchWithSummary: vi.fn(),
    };
  }

  function makeSession(id: string, model: string, reserve: number, thinkingLevel: string): any {
    const retrySettings = { enabled: true, maxRetries: 3, baseDelayMs: 2000, maxDelayMs: 60000 };
    return {
      sessionId: id,
      sessionManager: makeSm(id),
      model: { provider: `provider-${id}`, id: model },
      thinkingLevel,
      modelRuntime: physicalRuntime(),
      agent: { streamFunction: vi.fn() },
      settingsManager: {
        getBranchSummarySettings: () => ({ reserveTokens: reserve }),
        getRetrySettings: () => retrySettings,
      },
      abortBranchSummary: vi.fn(),
    };
  }

  function setup() {
    const provider = makeProvider();
    const active = makeSession("session-A", "model-a", 111, "low");
    const shown = makeSession("session-B", "model-b", 222, "high");
    setSession(provider, active);
    for (const session of [active, shown]) {
      provider.sessionTabRegistry.sessionRegistry.set(session.sessionId, {
        sessionId: session.sessionId,
        tabId: `tab-${session.sessionId}`,
        session,
      });
    }
    provider.surfaces.set(PAGE, {
      id: PAGE,
      kind: "browser",
      sessionId: shown.sessionId,
      host: {},
      subscriptions: [],
      initSeen: false,
    });
    provider.surfaces.set(EDITOR, {
      id: EDITOR,
      kind: "editor",
      sessionId: shown.sessionId,
      panelActive: false,
      host: { webview: { postMessage: vi.fn() } },
      subscriptions: [],
      initSeen: false,
    });
    provider.checkpointManager = { validateCheckpoints: vi.fn(), getCheckpoints: () => [] };
    provider.handleTreeOpen = vi.fn(async () => {});
    collectMock.mockReturnValue({ entries: [{}] });
    generateMock.mockResolvedValue({ summary: "SUMMARY" });
    return { provider, active, shown };
  }

  const posted = (provider: any): Array<[any, any]> => provider.postEvent.mock.calls;
  const toSurface = (id: string) => ({ to: "surface", surfaceId: id });

  it.each([
    ["a page", PAGE],
    ["an editor surface", EDITOR],
  ])(
    "takes the model, stream function and settings from the session %s shows, not from the active one",
    async (_label, origin) => {
      const { provider, active, shown } = setup();

      const outcome = await provider.handleSummarizeBranch(shown.sessionManager, "leaf", origin);

      expect(outcome).toEqual({ status: "summarized" });
      expect(generateMock).toHaveBeenCalledTimes(1);
      const options = generateMock.mock.calls[0]![1];
      expect(options).toMatchObject({ model: shown.model, reserveTokens: 222 });
      expect(options.streamFn).toBe(shown.agent.streamFunction);
      expect(options.streamFn).not.toBe(active.agent.streamFunction);
    },
  );

  it.each([
    ["a page", PAGE],
    ["an editor surface", EDITOR],
  ])(
    "leaves the key to the runtime and takes the retry settings from the session %s shows",
    async (_label, origin) => {
      const { provider, active, shown } = setup();

      await provider.handleSummarizeBranch(shown.sessionManager, "leaf", origin);

      const options = generateMock.mock.calls[0]![1];
      expect(options).not.toHaveProperty("apiKey");
      expect(options).not.toHaveProperty("headers");
      expect(options.retry).toBe(shown.settingsManager.getRetrySettings());
      expect(options.retry).not.toBe(active.settingsManager.getRetrySettings());
    },
  );

  it.each([
    { flow: "a page", origin: PAGE, expected: "high" },
    { flow: "an editor surface", origin: EDITOR, expected: "high" },
    { flow: "the dashboard flow with no origin", origin: undefined, expected: "low" },
  ])(
    "passes the thinking level of the session the summary acts on, for $flow",
    async ({ origin, expected }) => {
      const { provider, shown } = setup();

      await provider.handleSummarizeBranch(shown.sessionManager, "leaf", origin);

      expect(generateMock.mock.calls[0]![1].thinkingLevel).toBe(expected);
    },
  );

  it("shows a scheduled retry on the status line of the surface that asked", async () => {
    const { provider, shown } = setup();
    generateMock.mockImplementation(
      async (
        _entries: unknown,
        options: { callbacks?: { onRetryScheduled?: (...args: unknown[]) => void } },
      ) => {
        options.callbacks?.onRetryScheduled?.(1, 3, 2000, "503");
        return { summary: "SUMMARY" };
      },
    );

    await provider.handleSummarizeBranch(shown.sessionManager, "leaf", PAGE);

    const retryNotices = posted(provider).filter(
      ([, event]) =>
        event.kind === "tree_summary_progress" && event.text.includes("retry 1/3: 503"),
    );
    expect(retryNotices.map(([target]) => target)).toEqual([toSurface(PAGE)]);
  });

  it("fails without calling the summary when the session has no agent to stream through", async () => {
    const { provider, shown } = setup();
    shown.agent = undefined;

    const outcome = await provider.handleSummarizeBranch(shown.sessionManager, "leaf", PAGE);

    expect(outcome.status).toBe("error");
    expect(generateMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a page", PAGE],
    ["an editor surface", EDITOR],
  ])(
    "sends progress and completion to %s that asked, and reopens its tree",
    async (_label, origin) => {
      const { provider, shown } = setup();

      await provider.handleSummarizeBranch(shown.sessionManager, "leaf", origin);

      expect(posted(provider).map(([target, event]) => [target, event.kind])).toEqual([
        [toSurface(origin), "tree_summary_progress"],
        [toSurface(origin), "tree_summary_complete"],
      ]);
      expect(provider.handleTreeOpen).toHaveBeenCalledWith(origin);
    },
  );

  it("tells the surface that asked when the summary was cancelled", async () => {
    const { provider, shown } = setup();
    generateMock.mockResolvedValue({ aborted: true });

    const outcome = await provider.handleSummarizeBranch(shown.sessionManager, "leaf", PAGE);

    expect(outcome).toEqual({ status: "cancelled" });
    expect(posted(provider).map(([target, event]) => [target, event.kind])).toEqual([
      [toSurface(PAGE), "tree_summary_progress"],
      [toSurface(PAGE), "tree_summary_cancelled"],
    ]);
  });

  it("tells the surface that asked when the summary failed", async () => {
    const { provider, shown } = setup();
    generateMock.mockResolvedValue({ error: "boom" });

    const outcome = await provider.handleSummarizeBranch(shown.sessionManager, "leaf", PAGE);

    expect(outcome).toEqual({ status: "error", message: "boom" });
    expect(posted(provider).at(-1)).toEqual([
      toSurface(PAGE),
      { kind: "fault", error: "Branch summary failed: boom" },
    ]);
  });

  it("tells the surface that asked when the session it shows has no model, though the active one has", async () => {
    const { provider, shown } = setup();
    shown.model = undefined;

    const outcome = await provider.handleSummarizeBranch(shown.sessionManager, "leaf", PAGE);

    expect(outcome).toEqual({ status: "error", message: "No model selected" });
    expect(posted(provider)).toEqual([
      [toSurface(PAGE), { kind: "tree_summary_failed", sessionId: "session-B" }],
      [toSurface(PAGE), { kind: "fault", error: "No model selected" }],
    ]);
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("tells the surface that asked when a summary is already running", async () => {
    const { provider, shown } = setup();
    provider._summarizeAbort = new AbortController();

    const outcome = await provider.handleSummarizeBranch(shown.sessionManager, "leaf", PAGE);

    expect(outcome.status).toBe("error");
    expect(posted(provider)).toEqual([
      [toSurface(PAGE), { kind: "tree_summary_failed", sessionId: "session-B" }],
      [toSurface(PAGE), { kind: "fault", error: "A branch summary is already in progress." }],
    ]);
  });

  it.each([
    {
      when: "a summary is already running",
      arrange: (s: any) => {
        s.provider._summarizeAbort = new AbortController();
      },
      fault: "A branch summary is already in progress.",
    },
    {
      when: "the session shows no model",
      arrange: (s: any) => {
        s.shown.model = undefined;
      },
      fault: "No model selected",
    },
    {
      when: "the run throws",
      arrange: () => {
        generateMock.mockRejectedValue(new Error("down"));
      },
      fault: "Branch summary failed: down",
    },
    {
      when: "the run returns an error",
      arrange: () => {
        generateMock.mockResolvedValue({ error: "boom" });
      },
      fault: "Branch summary failed: boom",
    },
  ])(
    "tells the surface that asked the summary failed, before it says why, when $when",
    async ({ arrange, fault }) => {
      const s = setup();
      arrange(s);

      await s.provider.handleSummarizeBranch(s.shown.sessionManager, "leaf", PAGE);

      expect(posted(s.provider).slice(-2)).toEqual([
        [toSurface(PAGE), { kind: "tree_summary_failed", sessionId: "session-B" }],
        [toSurface(PAGE), { kind: "fault", error: fault }],
      ]);
    },
  );

  it("tells the surface that asked the summary failed when there is no session to act on", async () => {
    const { provider, shown } = setup();
    setSession(provider, undefined);

    const outcome = await provider.handleSummarizeBranch(
      shown.sessionManager,
      "leaf",
      "closed-surface",
    );

    expect(outcome).toEqual({ status: "error", message: "No active session" });
    expect(posted(provider)).toEqual([
      [toSurface("closed-surface"), { kind: "tree_summary_failed" }],
      [toSurface("closed-surface"), { kind: "fault", error: "No active session" }],
    ]);
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("tells the surface that asked the summary failed when the command finds no session for it", async () => {
    const { provider } = setup();
    setSession(provider, undefined);

    await provider.commandRoutes.tree_summarize_branch({
      kind: "tree_summarize_branch",
      leafId: "leaf",
      origin: "closed-surface",
    });

    expect(posted(provider)).toEqual([
      [toSurface("closed-surface"), { kind: "tree_summary_failed" }],
      [toSurface("closed-surface"), { kind: "fault", error: "No active session" }],
    ]);
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("does not say the summary failed after it said the summary completed, when reopening the tree throws", async () => {
    const { provider, shown } = setup();
    provider.handleTreeOpen = vi.fn(async () => {
      throw new Error("tree down");
    });

    const outcome = await provider.handleSummarizeBranch(shown.sessionManager, "leaf", PAGE);

    expect(outcome).toEqual({ status: "error", message: "tree down" });
    expect(shown.sessionManager.branchWithSummary).toHaveBeenCalledTimes(1);
    expect(posted(provider)).toEqual([
      [toSurface(PAGE), { kind: "tree_summary_progress", text: "", sessionId: "session-B" }],
      [toSurface(PAGE), { kind: "tree_summary_complete", sessionId: "session-B" }],
      [toSurface(PAGE), { kind: "fault", error: "Branch summary failed: tree down" }],
    ]);
  });

  it("remembers the surface that asked while it runs, and forgets it afterwards", async () => {
    const { provider, shown } = setup();
    let during: unknown = "unset";
    generateMock.mockImplementation(async () => {
      during = provider._summarizeOrigin;
      return { summary: "SUMMARY" };
    });

    await provider.handleSummarizeBranch(shown.sessionManager, "leaf", PAGE);

    expect(during).toBe(PAGE);
    expect(provider._summarizeOrigin).toBeUndefined();
    expect(provider._summarizeAbort).toBeUndefined();
  });

  it("forgets the surface that asked when the run throws", async () => {
    const { provider, shown } = setup();
    generateMock.mockRejectedValue(new Error("down"));

    await provider.handleSummarizeBranch(shown.sessionManager, "leaf", PAGE);

    expect(provider._summarizeOrigin).toBeUndefined();
    expect(provider._summarizeAbort).toBeUndefined();
  });

  it("stops a running summary when the page that started it sends tree_abort_summary", async () => {
    const { provider, shown } = setup();
    generateMock.mockImplementation(
      (_entries: unknown, options: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          options.signal.addEventListener("abort", () => resolve({ aborted: true }));
          queueMicrotask(() => {
            provider.commandRoutes.tree_abort_summary({ kind: "tree_abort_summary", origin: PAGE });
          });
        }),
    );

    const outcome = await provider.handleSummarizeBranch(shown.sessionManager, "leaf", PAGE);

    expect(outcome).toEqual({ status: "cancelled" });
    expect(posted(provider).at(-1)).toEqual([
      toSurface(PAGE),
      { kind: "tree_summary_cancelled", sessionId: "session-B" },
    ]);
  });

  it("does not abort a held summary when the same page aborts another session", async () => {
    const { provider, active, shown } = setup();
    let signal: AbortSignal | undefined;
    let finish: (value: any) => void = () => {};
    generateMock.mockImplementation(
      (_entries: unknown, options: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          signal = options.signal;
          finish = resolve;
          signal.addEventListener("abort", () => resolve({ aborted: true }));
        }),
    );

    const run = provider.handleSummarizeBranch(shown.sessionManager, "leaf", PAGE);
    try {
      await vi.waitFor(() => expect(signal).toBeDefined());
      provider.surfaces.get(PAGE).sessionId = active.sessionId;
      await provider.commandRoutes.tree_abort_summary({
        kind: "tree_abort_summary",
        origin: PAGE,
        sessionId: active.sessionId,
      });
      expect(active.abortBranchSummary).toHaveBeenCalledTimes(1);
      expect(signal!.aborted).toBe(false);
      provider.surfaces.get(PAGE).sessionId = shown.sessionId;
      await provider.commandRoutes.tree_abort_summary({
        kind: "tree_abort_summary",
        origin: PAGE,
        sessionId: shown.sessionId,
      });
      expect(signal!.aborted).toBe(true);
      expect(await run).toEqual({ status: "cancelled" });
    } finally {
      finish({ aborted: true });
      await run;
    }
  });

  it("control arm -- the dashboard flow takes the model of the active session, and sends nothing for another session", async () => {
    const { provider, active, shown } = setup();

    const outcome = await provider.handleSummarizeBranch(shown.sessionManager, "leaf");

    expect(outcome).toEqual({ status: "summarized" });
    expect(generateMock.mock.calls[0]![1]).toMatchObject({
      model: active.model,
      reserveTokens: 111,
    });
    expect(posted(provider)).toEqual([]);
    expect(provider.handleTreeOpen).not.toHaveBeenCalled();
  });

  it("runs the dashboard flow on the stream function and the retry settings of the active session", async () => {
    const { provider, active, shown } = setup();

    await provider.handleSummarizeBranch(shown.sessionManager, "leaf");

    const options = generateMock.mock.calls[0]![1];
    expect(options.streamFn).toBe(active.agent.streamFunction);
    expect(options.streamFn).not.toBe(shown.agent.streamFunction);
    expect(options.retry).toBe(active.settingsManager.getRetrySettings());
    expect(options).not.toHaveProperty("apiKey");
  });

  it("tells the surface that asked to move with a summary that it failed when the session it shows is gone", async () => {
    const { provider, shown } = setup();
    provider.sessionTabRegistry.sessionRegistry.delete(shown.sessionId);

    await provider.commandRoutes.tree_navigate_with_summary({
      kind: "tree_navigate_with_summary",
      targetId: "leaf",
      origin: PAGE,
    });

    expect(posted(provider)).toEqual([
      [
        toSurface(PAGE),
        { kind: "tree_navigate_result", success: false, error: "No active session" },
      ],
    ]);
  });
});

describe("handleSummarizeBranch -- a session on a virtual model", () => {
  const ORIGIN = "surface-origin";
  const VIRTUAL = { provider: "router", id: "auto", api: "pi-virtual", reasoning: true };
  const ROUTED = { provider: "vendor", id: "large", api: "openai-responses", reasoning: true };
  const LLM_MESSAGES = [{ role: "user", content: "converted", timestamp: 1 }];

  function virtualRuntime(): any {
    const isVirtual = (provider: string, id: string) =>
      provider === VIRTUAL.provider && id === VIRTUAL.id;
    return {
      getModel: (provider: string, id: string) =>
        isVirtual(provider, id) ? VIRTUAL : { provider, id },
      getPhysicalModel: (provider: string, id: string) =>
        isVirtual(provider, id) ? undefined : { provider, id },
      resolveModel: vi.fn(async () => ({ model: ROUTED, thinkingLevel: "low" })),
    };
  }

  function setup(model: unknown, modelRuntime: any) {
    const provider = makeProvider();
    const session = {
      sessionId: "session-V",
      sessionManager: { getLeafId: () => "L0", branch: vi.fn(), branchWithSummary: vi.fn() },
      model,
      thinkingLevel: "high",
      messages: [{ role: "user", content: "hello", timestamp: 1 }],
      modelRuntime,
      agent: { streamFunction: vi.fn() },
    };
    setSession(provider, session);
    provider.handleTreeOpen = vi.fn(async () => {});
    collectMock.mockReturnValue({ entries: [{}] });
    convertMock.mockReturnValue(LLM_MESSAGES);
    generateMock.mockResolvedValue({ summary: "SUMMARY" });
    return { provider, session };
  }

  it("summarizes on the model and the thinking level the virtual model routed to", async () => {
    const runtime = virtualRuntime();
    const { provider, session } = setup(VIRTUAL, runtime);

    const outcome = await provider.handleSummarizeBranch(session.sessionManager, "leaf", ORIGIN);

    expect(outcome).toEqual({ status: "summarized" });
    const options = generateMock.mock.calls[0]![1];
    expect(options.model).toBe(ROUTED);
    expect(options.thinkingLevel).toBe("low");
  });

  it("asks the session's runtime to route the session's messages at the session's thinking level", async () => {
    const runtime = virtualRuntime();
    const { provider, session } = setup(VIRTUAL, runtime);

    await provider.handleSummarizeBranch(session.sessionManager, "leaf", ORIGIN);

    expect(convertMock).toHaveBeenCalledWith(session.messages);
    expect(runtime.resolveModel).toHaveBeenCalledTimes(1);
    const [model, messages, options] = runtime.resolveModel.mock.calls[0];
    expect(model).toBe(VIRTUAL);
    expect(messages).toBe(LLM_MESSAGES);
    expect(options).toMatchObject({ reason: "direct", thinkingLevel: "high" });
    expect(options.signal).toBe(generateMock.mock.calls[0]![1].signal);
  });

  it("tells the surface that asked the summary failed, without summarizing, when routing fails", async () => {
    const runtime = virtualRuntime();
    runtime.resolveModel.mockRejectedValue(new Error("no route"));
    const { provider, session } = setup(VIRTUAL, runtime);

    const outcome = await provider.handleSummarizeBranch(session.sessionManager, "leaf", ORIGIN);

    expect(outcome).toEqual({ status: "error", message: "no route" });
    expect(generateMock).not.toHaveBeenCalled();
    expect(provider.postEvent.mock.calls.slice(-2)).toEqual([
      [
        { to: "surface", surfaceId: ORIGIN },
        { kind: "tree_summary_failed", sessionId: "session-V" },
      ],
      [
        { to: "surface", surfaceId: ORIGIN },
        { kind: "fault", error: "Branch summary failed: no route" },
      ],
    ]);
  });

  it.each([
    ["a physical model", { provider: "vendor", id: "small" }],
    ["a model the runtime does not list", { provider: "gone", id: "old" }],
  ])(
    "control arm -- passes %s and the session's thinking level as they are, without routing",
    async (_label, model) => {
      const runtime = virtualRuntime();
      runtime.getModel = (provider: string, id: string) =>
        provider === "gone" ? undefined : { provider, id };
      runtime.getPhysicalModel = (provider: string, id: string) =>
        provider === "gone" ? undefined : { provider, id };
      const { provider, session } = setup(model, runtime);

      await provider.handleSummarizeBranch(session.sessionManager, "leaf", ORIGIN);

      expect(runtime.resolveModel).not.toHaveBeenCalled();
      const options = generateMock.mock.calls[0]![1];
      expect(options.model).toBe(model);
      expect(options.thinkingLevel).toBe("high");
    },
  );
});

describe("session-scoped tree overlay (fix/overlay-session-scoped regression)", () => {
  const SIDEBAR = "surface-sidebar";
  const EDITOR_P = "surface-editor-P";

  function makeUserEntry(id: string): any {
    return { id, parentId: "p0", type: "message", message: { role: "user", content: "q" } };
  }

  function makeTreeSession(tag: "S" | "F"): any {
    const lower = tag.toLowerCase();
    return {
      sessionId: `session-${tag}`,
      sessionFile: `/sessions/${lower}.jsonl`,
      model: { provider: "x", id: "m" },
      modelRuntime: physicalRuntime(),
      agent: { streamFunction: vi.fn() },
      navigateTree: vi.fn().mockResolvedValue({ cancelled: false }),
      getAvailableThinkingLevels: () => [],
      getAllTools: () => [],
      settingsManager: { getDefaultTools: () => undefined },
      messages: [],
      isStreaming: false,
      subscribe: vi.fn(() => () => {}),
      sessionManager: {
        getBranch: () => [],
        getEntries: () => [],
        getEntryCount: () => 0,
        buildContextEntries: () => [],
        getTree: () => [{ entry: makeUserEntry(`${lower}-1`), children: [] }],
        getLeafId: () => `${lower}-1`,
        getEntry: (id: string) => makeUserEntry(id),
        getLabel: () => undefined,
        appendLabelChange: vi.fn(),
        branch: vi.fn(),
        branchWithSummary: vi.fn(),
        getSessionDir: () => "/dir",
      },
    };
  }

  function register(provider: any, session: any, active: boolean): any {
    const entry = {
      sessionId: session.sessionId,
      tabId: `tab-${session.sessionId}`,
      session,
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(session.sessionId, entry);
    if (active) (provider.sessionTabRegistry as any)._activeSessionId = session.sessionId;
    return entry;
  }

  function attachFakeSurface(
    provider: any,
    opts: { id: string; kind: "sidebar" | "editor"; sessionId?: string; panelActive?: boolean },
  ): { id: string; postMessage: ReturnType<typeof vi.fn> } {
    const postMessage = vi.fn();
    const surface: any = {
      id: opts.id,
      host: { webview: { postMessage } },
      subscriptions: [],
      initSeen: false,
      kind: opts.kind,
    };
    if (opts.kind === "editor") {
      surface.sessionId = opts.sessionId;
      surface.panelActive = opts.panelActive ?? false;
    }
    provider.surfaces.set(opts.id, surface);
    if (opts.kind === "sidebar") provider.sidebarSurfaceId = opts.id;
    if (opts.kind === "editor") provider.editorSurfaceBySession.set(surface.sessionId, opts.id);
    return { id: opts.id, postMessage };
  }

  function buildFixture(opts: { active: "S" | "F"; editorShows: "S" | "F" }): any {
    const provider = makeProvider();
    provider.checkpointManager = {
      updateGitBranch: vi.fn(),
      loadCheckpoints: vi.fn(),
      validateCheckpoints: vi.fn(),
      rebuildToolCheckpointMapFromHistory: vi.fn(),
      pushToolCheckpointMap: vi.fn(),
      isCheckpointEnabled: () => false,
      getCheckpoints: () => [],
    };
    provider.servicesConfig = {};
    const S = makeTreeSession("S");
    const F = makeTreeSession("F");
    register(provider, S, opts.active === "S");
    register(provider, F, opts.active === "F");
    attachFakeSurface(provider, { id: SIDEBAR, kind: "sidebar" });
    attachFakeSurface(provider, {
      id: EDITOR_P,
      kind: "editor",
      sessionId: `session-${opts.editorShows}`,
      panelActive: true,
    });
    const host = provider.surfaces.get(EDITOR_P).host;
    host.reveal = vi.fn();
    host.setTitle = vi.fn();
    provider.lastActiveSurfaceId = SIDEBAR;
    return { provider, S, F };
  }

  function posted(provider: any, kind: string): any[] {
    return provider.postEvent.mock.calls
      .map((call: any[]) => call[1])
      .filter((event: any) => event?.kind === kind);
  }

  function retargetTargets(provider: any): any[] {
    return provider.postEvent.mock.calls
      .filter((call: any[]) => call[1]?.reshow === true)
      .map((call: any[]) => call[0]);
  }

  function retargetEditorFace(provider: any, fromSessionId: string, toSession: any): void {
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    vi.spyOn(provider, "syncSurfaceTitles").mockImplementation(() => {});
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
    provider.projectSelector.restoreProjectFromState = vi.fn();
    const fromEntry = provider.sessionTabRegistry.sessionRegistry.get(fromSessionId);
    (provider as any).followOriginAndRepaint(fromEntry, fromEntry?.uiCache, toSession, false);
  }

  function stubInitPlumbing(provider: any): void {
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
    provider.projectSelector.loadProjectIndex = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.restoreProjectFromState = vi.fn();
    for (const method of [
      "pushState",
      "pushMessages",
      "pushSystemPrompt",
      "pushCommandList",
      "pushUiConfig",
      "syncSurfaceTitles",
    ] as const) {
      vi.spyOn(provider, method).mockImplementation(() => {});
    }
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
  }

  it("T4: tree_label_edit naming its owner session-F is refused when the face now shows session-S (Q3)", async () => {
    const { provider, S, F } = buildFixture({ active: "S", editorShows: "F" });
    (provider.surfaces.get(EDITOR_P) as any).sessionId = "session-S";

    await provider.handleCommand({
      kind: "tree_label_edit",
      origin: EDITOR_P,
      entryId: "f-1",
      label: "renamed",
      sessionId: "session-F",
    });

    expect(S.sessionManager.appendLabelChange).not.toHaveBeenCalled();
    expect(F.sessionManager.appendLabelChange).not.toHaveBeenCalled();
    expect(posted(provider, "tree_label_updated")).toEqual([]);
  });

  it("T3: returning to the owner re-shows the held tree on that face as tree_data with sessionId and reshow: true", async () => {
    const { provider, S, F } = buildFixture({ active: "S", editorShows: "F" });

    await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });
    expect(posted(provider, "tree_data")).toHaveLength(1);

    retargetEditorFace(provider, "session-F", S);
    retargetEditorFace(provider, "session-S", F);

    const reshowed = posted(provider, "tree_data").filter((event: any) => event.reshow === true);
    expect(reshowed).toHaveLength(1);
    expect(reshowed[0]).toMatchObject({ sessionId: "session-F" });
    expect(retargetTargets(provider)).toEqual([{ to: "surface", surfaceId: EDITOR_P }]);
  });

  it("T2 (M3): the record is keyed by face and session — F's tree survives opening and closing S's tree on the same face", async () => {
    const { provider, S, F } = buildFixture({ active: "S", editorShows: "F" });

    await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });
    retargetEditorFace(provider, "session-F", S);
    await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await provider.handleCommand({
      kind: "tree_closed",
      origin: EDITOR_P,
      sessionId: "session-S",
    });
    warnSpy.mockRestore();
    retargetEditorFace(provider, "session-S", F);

    const reshowed = posted(provider, "tree_data").filter((event: any) => event.reshow === true);
    expect(reshowed).toHaveLength(1);
    expect(reshowed[0]).toMatchObject({ sessionId: "session-F" });
    expect(reshowed[0].nodes.map((node: any) => node.id)).toEqual(["f-1"]);
  });

  it("T5/T1: a branch summary finishing while its face shows another session delivers neither complete nor reopen, and the write stays on the owner (Q2)", async () => {
    const { provider, S, F } = buildFixture({ active: "S", editorShows: "F" });
    await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });
    let resolveGenerate: (value: any) => void = () => {};
    collectMock.mockReturnValueOnce({ entries: [{}] });
    generateMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveGenerate = resolve;
        }),
    );

    const run = provider.handleSummarizeBranch(F.sessionManager, "f-1", EDITOR_P);
    const progress = posted(provider, "tree_summary_progress");
    expect(progress).toHaveLength(1);
    expect(progress[0]).toMatchObject({ sessionId: "session-F" });

    (provider.surfaces.get(EDITOR_P) as any).sessionId = "session-S";
    resolveGenerate({ summary: "SUMMARY" });
    await run;

    expect(F.sessionManager.branchWithSummary).toHaveBeenCalledTimes(1);
    expect(posted(provider, "tree_summary_complete")).toEqual([]);
    expect(posted(provider, "tree_data")).toHaveLength(1);
  });

  it("T3/T5: returning after a held branch summary re-shows the tree with the complete state, and the state is spent after delivery (L1)", async () => {
    const { provider, S, F } = buildFixture({ active: "S", editorShows: "F" });
    await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });
    let resolveGenerate: (value: any) => void = () => {};
    collectMock.mockReturnValueOnce({ entries: [{}] });
    generateMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveGenerate = resolve;
        }),
    );
    const run = provider.handleSummarizeBranch(F.sessionManager, "f-1", EDITOR_P);
    retargetEditorFace(provider, "session-F", S);
    resolveGenerate({ summary: "SUMMARY" });
    await run;

    retargetEditorFace(provider, "session-S", F);

    const reshowed = posted(provider, "tree_data").filter((event: any) => event.reshow === true);
    expect(reshowed).toHaveLength(1);
    expect(reshowed[0]).toMatchObject({
      sessionId: "session-F",
      summary: { kind: "branch", state: "complete" },
    });

    retargetEditorFace(provider, "session-F", S);
    retargetEditorFace(provider, "session-S", F);

    const rounds = posted(provider, "tree_data").filter((event: any) => event.reshow === true);
    expect(rounds).toHaveLength(2);
    expect(rounds[1].summary).toBeUndefined();
  });

  it("T5 (M2): returning while the summarizing move still runs re-shows the tree with the running state", async () => {
    const { provider, S, F } = buildFixture({ active: "S", editorShows: "F" });
    await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });
    let resolveNav: (value: any) => void = () => {};
    F.navigateTree.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveNav = resolve;
        }),
    );

    const move = provider.handleTreeNavigate(EDITOR_P, "f-1", true);
    retargetEditorFace(provider, "session-F", S);
    retargetEditorFace(provider, "session-S", F);

    const reshowed = posted(provider, "tree_data").filter((event: any) => event.reshow === true);
    expect(reshowed).toHaveLength(1);
    expect(reshowed[0]).toMatchObject({
      sessionId: "session-F",
      summary: { kind: "navigate", state: "running", targetId: "f-1" },
    });

    resolveNav({ cancelled: false });
    await move;
    expect(F.navigateTree).toHaveBeenCalledWith("f-1", { summarize: true });
  });

  it("T5 (M2): a summarizing move that succeeds while its face shows another session delivers no result", async () => {
    const { provider, S, F } = buildFixture({ active: "S", editorShows: "F" });
    await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });
    let resolveNav: (value: any) => void = () => {};
    F.navigateTree.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveNav = resolve;
        }),
    );

    const move = provider.handleTreeNavigate(EDITOR_P, "f-1", true);
    (provider.surfaces.get(EDITOR_P) as any).sessionId = "session-S";
    resolveNav({ cancelled: false });
    await move;

    expect(F.navigateTree).toHaveBeenCalledWith("f-1", { summarize: true });
    expect(posted(provider, "tree_navigate_result")).toEqual([]);
  });

  it("T5: the inject_text of a move that finished while its face shows another session is not delivered", async () => {
    const { provider, S, F } = buildFixture({ active: "S", editorShows: "F" });
    await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });
    let resolveNav: (value: any) => void = () => {};
    F.navigateTree.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveNav = resolve;
        }),
    );

    const move = provider.handleTreeNavigate(EDITOR_P, "f-1", true);
    (provider.surfaces.get(EDITOR_P) as any).sessionId = "session-S";
    resolveNav({ cancelled: false, editorText: "moved text" });
    await move;

    expect(posted(provider, "inject_text")).toEqual([]);
  });

  it("does not inject a plain navigation's text after the face changes sessions", async () => {
    const { provider, F } = buildFixture({ active: "S", editorShows: "F" });
    let resolveNav: (value: any) => void = () => {};
    F.navigateTree.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveNav = resolve;
        }),
    );

    const move = provider.handleTreeNavigate(EDITOR_P, "f-1", false);
    (provider.surfaces.get(EDITOR_P) as any).sessionId = "session-S";
    resolveNav({ cancelled: false, editorText: "moved text" });
    await move;

    expect(posted(provider, "inject_text")).toEqual([]);
  });

  it("does not reopen a tree when its running summary finishes after re-init", async () => {
    const { provider, F } = buildFixture({ active: "S", editorShows: "F" });
    stubInitPlumbing(provider);
    await provider.handleCommand({ kind: "init", origin: EDITOR_P });
    await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });
    let resolveGenerate: (value: any) => void = () => {};
    collectMock.mockReturnValueOnce({ entries: [{}] });
    generateMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveGenerate = resolve;
        }),
    );
    const run = provider.handleSummarizeBranch(F.sessionManager, "f-1", EDITOR_P);
    await provider.handleCommand({ kind: "init", origin: EDITOR_P });
    resolveGenerate({ summary: "SUMMARY" });
    await run;

    expect(F.sessionManager.branchWithSummary).toHaveBeenCalledTimes(1);
    expect(posted(provider, "tree_data")).toHaveLength(1);
    expect(posted(provider, "tree_summary_complete")).toEqual([]);
  });

  it("T3b: re-initialising a face tells its tree tree_close", async () => {
    const { provider, F } = buildFixture({ active: "S", editorShows: "F" });
    stubInitPlumbing(provider);

    await provider.handleCommand({ kind: "init", origin: EDITOR_P });
    await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });
    expect(posted(provider, "tree_data")).toHaveLength(1);

    await provider.handleCommand({ kind: "init", origin: EDITOR_P });

    expect(posted(provider, "tree_close")).toHaveLength(1);
  });

  it("control arm -- a delayed branch summary is delivered while the face keeps its webview", async () => {
    const { provider, F } = buildFixture({ active: "S", editorShows: "F" });
    stubInitPlumbing(provider);
    await provider.handleCommand({ kind: "init", origin: EDITOR_P });
    F.sessionManager.getEntry = (id: string) =>
      id === "b-1"
        ? { id: "b-1", parentId: "f-1", type: "branch_summary", summary: "SUM" }
        : makeUserEntry(id);
    let resolveNav: (value: any) => void = () => {};
    F.navigateTree.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveNav = resolve;
        }),
    );

    const run = provider.handleCommand({
      kind: "tree_show_summary",
      summaryId: "b-1",
      origin: EDITOR_P,
      sessionId: "session-F",
    });
    resolveNav({ cancelled: false });
    await run;

    expect(posted(provider, "show_branch_summary")).toHaveLength(1);
    expect(posted(provider, "show_branch_summary")[0]).toMatchObject({
      summaryId: "b-1",
      parentId: "f-1",
      summary: "SUM",
      sessionId: "session-F",
    });
  });

  it("does not show a delayed branch summary that crosses a re-init of the same owner", async () => {
    const { provider, F } = buildFixture({ active: "S", editorShows: "F" });
    stubInitPlumbing(provider);
    await provider.handleCommand({ kind: "init", origin: EDITOR_P });
    F.sessionManager.getEntry = (id: string) =>
      id === "b-1"
        ? { id: "b-1", parentId: "f-1", type: "branch_summary", summary: "SUM" }
        : makeUserEntry(id);
    let resolveNav: (value: any) => void = () => {};
    F.navigateTree.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveNav = resolve;
        }),
    );

    const run = provider.handleCommand({
      kind: "tree_show_summary",
      summaryId: "b-1",
      origin: EDITOR_P,
      sessionId: "session-F",
    });
    await provider.handleCommand({ kind: "init", origin: EDITOR_P });
    resolveNav({ cancelled: false });
    await run;

    expect(posted(provider, "show_branch_summary")).toEqual([]);
  });
});
