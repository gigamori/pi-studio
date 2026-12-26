import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./project-trust.ts", () => ({
  getProjectTrust: (_cwd: string) => true,
}));

let subagentToolCalls: Array<{ options: any }> = [];
vi.mock("@gigamori/pi-subagent", () => ({
  createDelegationContractTool: (contract: any, scope: string) => ({
    name: "delegation_contract",
    contract,
    scope,
  }),
  createSubagentTool: (options: any) => {
    subagentToolCalls.push({ options });
    return { __tag: "subagentTool" };
  },
  discoverAgents: () => ({ agents: [] }),
}));

const subagentSettings: Record<string, unknown> = {};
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
    getConfiguration: () => ({
      get: (key: string) => (key === "subagent.enabled" ? true : subagentSettings[key]),
    }),
    workspaceFolders: [],
  },
  Uri: {
    file: (p: string) => ({ fsPath: p }),
    joinPath: (...parts: Array<{ fsPath?: string } | string>) => ({
      fsPath: parts.map((p) => (typeof p === "string" ? p : (p.fsPath ?? ""))).join("/"),
    }),
  },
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
    workspaceState: { get: (_k: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_k: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(openSessions: string[]): {
  provider: any;
  sent: Map<string, Array<{ message: any; options: any }>>;
} {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.sessionCwd = "/workspace";
  const sent = new Map<string, Array<{ message: any; options: any }>>();
  const registry = new Map<string, { session: any }>();
  for (const id of openSessions) {
    const log: Array<{ message: any; options: any }> = [];
    sent.set(id, log);
    registry.set(id, {
      session: {
        sessionId: id,
        sendCustomMessage: vi.fn(async (message: any, options: any) => {
          log.push({ message, options });
        }),
      },
    });
  }
  provider.sessionTabRegistry = { sessionRegistry: registry };
  return { provider, sent };
}

function buildTool(provider: any): any {
  subagentToolCalls = [];
  provider.buildSubagentTool("/workspace", true);
  return subagentToolCalls[0]!.options;
}

let childSerial = 0;

function pendingRun(routed: any, parentKey: string, deliver?: { pi: any; customType: string }) {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const child = {
    sessionId: `child-of-${parentKey}-${++childSerial}`,
    sessionFile: undefined,
    sessionManager: { appendCustomEntry: vi.fn() },
    subscribe: () => () => {},
    prompt: vi.fn(() => gate),
    abort: vi.fn(async () => finish()),
    abortCompaction: vi.fn(),
    clearQueue: vi.fn(() => ({ steering: [], followUp: [] })),
    steer: vi.fn(),
  };
  const handle = routed.start({
    parentKey,
    kind: "subagent",
    label: "single: worker",
    ...(deliver ? { deliver } : {}),
    execute: async (context: any) => {
      context.attach(child);
      const termination = await context.scope.run(child, "task");
      return {
        termination,
        output: `result for ${parentKey}`,
        details: { subagent: { mode: "single" } },
      };
    },
  });
  return { handle, child, finish };
}

beforeEach(() => {
  for (const key of Object.keys(subagentSettings)) delete subagentSettings[key];
});

describe("Studio subagent tool: background runs", () => {
  it("gives the tool a run manager and a result delivery", () => {
    const { provider } = makeProvider(["s1"]);
    const options = buildTool(provider);
    expect(options.childRuns).toBeDefined();
    expect(typeof options.childRuns.start).toBe("function");
    expect(options.resultDelivery.customType).toBe("subagent-result");
    expect(options.childRuns.timeoutSeconds).toBe(3300);
  });

  it("builds the manager from pi.childSession.timeoutSeconds and stopGraceSeconds", () => {
    subagentSettings["childSession.timeoutSeconds"] = 1200;
    subagentSettings["childSession.stopGraceSeconds"] = 7;
    const { provider } = makeProvider(["s1"]);
    const options = buildTool(provider);
    expect(options.childRuns.timeoutSeconds).toBe(1200);
    expect(options.childRuns.stopGraceSeconds).toBe(7);
  });

  it("keeps the manager across a rebuild with the same limits, so a running run keeps its runId", async () => {
    const { provider } = makeProvider(["s1"]);
    const first = buildTool(provider).childRuns;
    const { handle, finish } = pendingRun(first, "s1");
    const second = buildTool(provider).childRuns;
    expect(second).toBe(first);
    expect(second.status("s1", handle.runId)?.state).toBe("running");
    finish();
    await handle.result;
  });

  it("builds a new manager for new limits and leaves the old manager's runs running", async () => {
    const { provider } = makeProvider(["s1"]);
    const first = buildTool(provider).childRuns;
    const old = pendingRun(first, "s1", { pi: {}, customType: "subagent-result" });
    await vi.waitFor(() => expect(old.child.prompt).toHaveBeenCalled());
    subagentSettings["childSession.timeoutSeconds"] = 900;
    const second = buildTool(provider).childRuns;
    expect(second).not.toBe(first);
    expect(second.timeoutSeconds).toBe(900);
    expect(first.timeoutSeconds).toBe(3300);
    expect(first.status("s1", old.handle.runId)?.state).toBe("running");
    expect(old.child.abort).not.toHaveBeenCalled();
    old.finish();
    await old.handle.result;
  });

  it("delivers a finished run to its own parent session as a follow-up, and to no other", async () => {
    const { provider, sent } = makeProvider(["s1", "s2"]);
    const routed = buildTool(provider).childRuns;
    const run = pendingRun(routed, "s2", { pi: {}, customType: "subagent-result" });
    run.finish();
    await run.handle.result;
    await vi.waitFor(() => expect(sent.get("s2")).toHaveLength(1));
    expect(sent.get("s1")).toHaveLength(0);
    const { message, options } = sent.get("s2")![0]!;
    expect(message.customType).toBe("subagent-result");
    expect(message.display).toBe(true);
    expect(message.content).toContain("result for s2");
    expect(message.details).toMatchObject({
      runId: run.handle.runId,
      kind: "subagent",
      label: "single: worker",
    });
    expect(options).toEqual({ triggerTurn: true, deliverAs: "followUp" });
    expect(routed.status("s2", run.handle.runId)?.delivery?.state).toBe("delivered");
  });

  it("records a failed delivery when the parent session is no longer open", async () => {
    const { provider } = makeProvider(["s1"]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const routed = buildTool(provider).childRuns;
    const run = pendingRun(routed, "gone", { pi: {}, customType: "subagent-result" });
    run.finish();
    await run.handle.result;
    expect(routed.status("gone", run.handle.runId)?.delivery?.state).toBe("failed");
    errors.mockRestore();
  });

  it("passes a run started without a delivery target through unchanged", async () => {
    const { provider } = makeProvider(["s1"]);
    const routed = buildTool(provider).childRuns;
    const run = pendingRun(routed, "s1");
    run.finish();
    await run.handle.result;
    expect(routed.status("s1", run.handle.runId)?.delivery?.state).toBe("no_target");
  });
});

describe("Studio subagent tool: parent shutdown", () => {
  function shutdownHandlerOf(provider: any) {
    let handler: ((event: any, ctx: any) => Promise<void>) | undefined;
    const factory = provider.childRunsShutdownExtension();
    factory({
      on: (event: string, fn: any) => {
        if (event === "session_shutdown") handler = fn;
      },
    });
    return handler!;
  }
  const ctxOf = (sessionId: string) => ({ sessionManager: { getSessionId: () => sessionId } });

  it("stops the running runs of the session that shuts down, and only those", async () => {
    const { provider } = makeProvider(["s1", "s2"]);
    const routed = buildTool(provider).childRuns;
    const mine = pendingRun(routed, "s1", { pi: {}, customType: "subagent-result" });
    const other = pendingRun(routed, "s2", { pi: {}, customType: "subagent-result" });
    await vi.waitFor(() => expect(mine.child.prompt).toHaveBeenCalled());
    await vi.waitFor(() => expect(other.child.prompt).toHaveBeenCalled());
    const handler = shutdownHandlerOf(provider);

    await handler({ reason: "new" }, ctxOf("s1"));

    const settled = await mine.handle.result;
    expect(settled.execution.termination.outcome).toBe("stopped");
    expect(mine.child.abort).toHaveBeenCalled();
    expect(other.child.abort).not.toHaveBeenCalled();
    expect(routed.status("s2", other.handle.runId)?.state).toBe("running");
    expect(routed.status("s1", mine.handle.runId)?.delivery?.state).toBe("parent_gone");
    other.finish();
    await other.handle.result;
  });

  it("stops the session's runs on every manager, including one a newer tool replaced", async () => {
    const { provider } = makeProvider(["s1"]);
    const first = buildTool(provider).childRuns;
    const old = pendingRun(first, "s1", { pi: {}, customType: "subagent-result" });
    subagentSettings["childSession.timeoutSeconds"] = 900;
    const second = buildTool(provider).childRuns;
    const fresh = pendingRun(second, "s1", { pi: {}, customType: "subagent-result" });
    await vi.waitFor(() => expect(old.child.prompt).toHaveBeenCalled());
    await vi.waitFor(() => expect(fresh.child.prompt).toHaveBeenCalled());

    await shutdownHandlerOf(provider)({ reason: "quit" }, ctxOf("s1"));

    expect((await old.handle.result).execution.termination.outcome).toBe("stopped");
    expect((await fresh.handle.result).execution.termination.outcome).toBe("stopped");
  });

  it("does nothing when the session started no run, or no manager exists yet", async () => {
    const { provider } = makeProvider(["s1"]);
    const handler = shutdownHandlerOf(provider);
    await expect(handler({ reason: "quit" }, ctxOf("s1"))).resolves.toBeUndefined();
    buildTool(provider);
    await expect(handler({ reason: "quit" }, ctxOf("s1"))).resolves.toBeUndefined();
  });

  it("stops no run when the parent id cannot be read, rather than every run of every tab", async () => {
    const { provider } = makeProvider(["s1", "s2"]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const routed = buildTool(provider).childRuns;
    const run = pendingRun(routed, "s2", { pi: {}, customType: "subagent-result" });
    const handler = shutdownHandlerOf(provider);
    await handler(
      { reason: "quit" },
      {
        sessionManager: {
          getSessionId: () => {
            throw new Error("stale");
          },
        },
      },
    );
    expect(run.child.abort).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("parent id unavailable (stale)"));
    warn.mockRestore();
    run.finish();
    await run.handle.result;
  });

  it("is part of the main session's extensions whatever pi.subagent.enabled says", () => {
    const { provider } = makeProvider(["s1"]);
    const made: unknown[] = [];
    const original = provider.childRunsShutdownExtension.bind(provider);
    provider.childRunsShutdownExtension = () => {
      const factory = original();
      made.push(factory);
      return factory;
    };
    const factories = provider.buildMainExtensionFactories(true, {} as any);
    expect(made).toHaveLength(1);
    expect(factories).toContain(made[0]);
  });
});
