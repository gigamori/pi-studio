import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

const factoryCalls = vi.hoisted(() => ({ args: [] as unknown[][] }));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: (bridge: any) => bridge,
  createStubTheme: () => ({}),
}));

vi.mock("./extensions/index.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./extensions/index.ts")>()),
  getEnabledExtensionFactories: (...args: unknown[]) => {
    factoryCalls.args.push(args);
    return [];
  },
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    showQuickPick: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
    workspaceFolders: [],
  },
  env: { remoteName: undefined, openExternal: vi.fn() },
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

type Disposition = "started" | "handled" | "queued";
type PromptOptions = { preflightResult?: (disposition: Disposition) => void } & Record<
  string,
  unknown
>;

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

function makeProvider(): any {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  vi.spyOn(provider, "pushState").mockImplementation(() => {});
  vi.spyOn(provider, "regenerateIfDeferred").mockImplementation(() => {});
  return provider;
}

interface FakeSession {
  sessionId: string;
  isIdle: boolean;
  isStreaming: boolean;
  isCompacting: boolean;
  prompt: ReturnType<typeof vi.fn>;
}

function fakeSession(
  sessionId: string,
  prompt: (text: string, options: PromptOptions) => Promise<void>,
): FakeSession {
  return {
    sessionId,
    isIdle: true,
    isStreaming: false,
    isCompacting: false,
    prompt: vi.fn(prompt),
  };
}

function seed(provider: any, session: FakeSession): any {
  const entry = {
    session,
    tabId: `tab-${session.sessionId}`,
    sessionId: session.sessionId,
    sessionPath: "",
    unsubscribe: () => {},
    uiCache: createSessionExtUiCache(),
    promptsInFlight: 0,
  };
  provider.sessionTabRegistry.sessionRegistry.set(session.sessionId, entry);
  return entry;
}

const startsRun = async (_text: string, options: PromptOptions): Promise<void> => {
  options.preflightResult?.("started");
};

const UNRESOLVED = Symbol("unresolved");

function settledWithin(promise: Promise<unknown>, ms: number): Promise<unknown> {
  return Promise.race([
    promise,
    new Promise((resolve) => {
      setTimeout(() => resolve(UNRESOLVED), ms);
    }),
  ]);
}

beforeEach(() => {
  factoryCalls.args.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the main extension factories get the host's resume send path", () => {
  it("passes startResume as the 17th argument, and it starts a prompt on the session it names", async () => {
    const provider = makeProvider();
    const session = fakeSession("session-A", startsRun);
    seed(provider, session);

    provider.buildMainExtensionFactories(true, {});
    const args = factoryCalls.args.at(-1) ?? [];
    const startResume = args[16];

    expect(
      args.length,
      "onResumeScheduledChange is the 18th argument, askUser the 19th, the worktree binding registry the 20th, the checkpoint bridge the 21st, the /remove leave the 22nd, the delegation deadline the 23rd, the access rules reader the 24th, the shared-host policy (none in VS Code) the 25th and last",
    ).toBe(25);
    expect(args[17]).toBeTypeOf("function");
    expect(args[18]).toBeTypeOf("function");
    expect(startResume).toBeTypeOf("function");
    await expect(
      (startResume as (sessionId: string, text: string) => Promise<unknown>)(
        "session-A",
        "resume text",
      ),
    ).resolves.toBe("started");
    expect(session.prompt).toHaveBeenCalledTimes(1);
    expect(session.prompt.mock.calls[0]?.[0]).toBe("resume text");
  });
});

describe("startResume on the host", () => {
  it("is busy while a host prompt on the session has not settled, and sends nothing", async () => {
    const provider = makeProvider();
    const session = fakeSession("session-A", startsRun);
    const entry = seed(provider, session);
    entry.promptsInFlight = 1;

    await expect(provider.startUsageLimitResume("session-A", "resume text")).resolves.toBe("busy");
    expect(session.prompt).not.toHaveBeenCalled();
    expect(entry.promptsInFlight).toBe(1);
  });

  it("is busy while a run is active", async () => {
    const provider = makeProvider();
    const session = fakeSession("session-A", startsRun);
    session.isIdle = false;
    session.isStreaming = true;
    seed(provider, session);

    await expect(provider.startUsageLimitResume("session-A", "resume text")).resolves.toBe("busy");
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it("is busy during a manual compaction, while pi reports no streaming", async () => {
    const provider = makeProvider();
    const session = fakeSession("session-A", startsRun);
    session.isIdle = false;
    session.isStreaming = false;
    session.isCompacting = true;
    seed(provider, session);

    await expect(provider.startUsageLimitResume("session-A", "resume text")).resolves.toBe("busy");
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it("is busy for a session the registry does not hold", async () => {
    const provider = makeProvider();
    const session = fakeSession("session-A", startsRun);
    seed(provider, session);

    await expect(provider.startUsageLimitResume("session-gone", "resume text")).resolves.toBe(
      "busy",
    );
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it("starts a counted extension prompt on an idle session and reports started", async () => {
    const provider = makeProvider();
    const counts: number[] = [];
    const session = fakeSession("session-A", async (_text, options) => {
      counts.push(entry.promptsInFlight);
      options.preflightResult?.("started");
    });
    const entry = seed(provider, session);
    const tracked = vi.spyOn(provider, "promptTracked");

    const result = provider.startUsageLimitResume("session-A", "resume text");

    expect(
      entry.promptsInFlight,
      "the prompt is counted in the same synchronous step as the busy check",
    ).toBe(1);
    await expect(result).resolves.toBe("started");
    expect(tracked).toHaveBeenCalledTimes(1);
    expect(counts).toEqual([1]);
    const [text, options] = session.prompt.mock.calls[0] ?? [];
    expect(text).toBe("resume text");
    expect(options).toMatchObject({ source: "extension", expandPromptTemplates: false });
    expect(options?.preflightResult).toBeTypeOf("function");
  });

  it.each(["handled", "queued"] as const)(
    "reports not-started when the prompt was %s instead of starting a run",
    async (disposition) => {
      const provider = makeProvider();
      const session = fakeSession("session-A", async (_text, options) => {
        options.preflightResult?.(disposition);
      });
      seed(provider, session);

      await expect(provider.startUsageLimitResume("session-A", "resume text")).resolves.toBe(
        "not-started",
      );
    },
  );

  it("reports the error when the prompt is rejected before it starts", async () => {
    const provider = makeProvider();
    const session = fakeSession("session-A", async () => {
      throw new Error("Authentication failed");
    });
    seed(provider, session);

    await expect(provider.startUsageLimitResume("session-A", "resume text")).resolves.toEqual({
      error: "Authentication failed",
    });
  });

  it("keeps started when the prompt fails after the run started", async () => {
    const provider = makeProvider();
    const session = fakeSession("session-A", async (_text, options) => {
      options.preflightResult?.("started");
      throw new Error("run failed later");
    });
    seed(provider, session);

    await expect(provider.startUsageLimitResume("session-A", "resume text")).resolves.toBe(
      "started",
    );
  });

  it("stays unresolved when the prompt returns without reporting how it was dispatched", async () => {
    const provider = makeProvider();
    const reporting = fakeSession("session-A", startsRun);
    const silent = fakeSession("session-B", async () => {});
    seed(provider, reporting);
    seed(provider, silent);

    expect(
      await settledWithin(provider.startUsageLimitResume("session-A", "resume text"), 20),
      "the same wait observes a prompt that reports started",
    ).toBe("started");
    expect(
      await settledWithin(provider.startUsageLimitResume("session-B", "resume text"), 20),
    ).toBe(UNRESOLVED);
    expect(silent.prompt).toHaveBeenCalledTimes(1);
  });
});
