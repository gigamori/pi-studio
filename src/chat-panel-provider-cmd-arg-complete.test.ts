import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function sessionWith(commands: Record<string, unknown>): any {
  return {
    extensionRunner: {
      getCommand: (name: string) => commands[name],
      getRegisteredCommands: () =>
        Object.entries(commands).map(([name, command]) => ({
          name,
          invocationName: name,
          ...(command as object),
        })),
    },
    resourceLoader: {
      getSkills: () => ({ skills: [] }),
      getPrompts: () => ({ prompts: [] }),
    },
  };
}

function makeProvider(session: any): any {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.postEvent = vi.fn();
  provider.originSession = () => session;
  return provider;
}

const ASK = { origin: "s1", requestId: "7", name: "mcp", prefix: "l" };
const TARGET = { to: "surface", surfaceId: "s1" };

async function ask(provider: any, overrides: Partial<typeof ASK> = {}) {
  await provider.commandRoutes.cmd_arg_complete({ kind: "cmd_arg_complete", ...ASK, ...overrides });
}

describe("ChatPanelProvider command argument completion", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
    vi.useRealTimers();
  });

  it("calls the extension command with the typed prefix and answers the asking face", async () => {
    const getArgumentCompletions = vi.fn(async () => [
      { value: "login ", label: "login", description: "sign in" },
    ]);
    const provider = makeProvider(sessionWith({ mcp: { getArgumentCompletions } }));

    await ask(provider);

    expect(getArgumentCompletions).toHaveBeenCalledWith("l");
    expect(provider.postEvent).toHaveBeenCalledWith(TARGET, {
      kind: "cmd_arg_results",
      requestId: "7",
      items: [{ value: "login ", label: "login", description: "sign in" }],
    });
  });

  it("keeps the command as the receiver of getArgumentCompletions", async () => {
    const command = {
      seen: undefined as unknown,
      getArgumentCompletions(this: any) {
        this.seen = "self";
        return [{ value: "a", label: "a" }];
      },
    };
    const provider = makeProvider(sessionWith({ mcp: command }));

    await ask(provider);

    expect(command.seen).toBe("self");
  });

  it("drops entries without a string value and caps the list at 50", async () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ value: `v${i}`, label: `v${i}` }));
    const provider = makeProvider(
      sessionWith({
        mcp: {
          getArgumentCompletions: () => [{ value: 3, label: "bad" }, null, { label: "x" }, ...many],
        },
      }),
    );

    await ask(provider);

    const [, message] = provider.postEvent.mock.calls[0];
    expect(message.items).toHaveLength(50);
    expect(message.items[0]).toEqual({ value: "v0", label: "v0" });
  });

  it("uses the value as the label when an entry has none", async () => {
    const provider = makeProvider(
      sessionWith({ mcp: { getArgumentCompletions: () => [{ value: "only" }] } }),
    );

    await ask(provider);

    expect(provider.postEvent.mock.calls[0][1].items).toEqual([{ value: "only", label: "only" }]);
  });

  it.each([
    ["null", () => null],
    ["a non-array", () => ({ value: "x" })],
    [
      "a throw",
      () => {
        throw new Error("boom");
      },
    ],
    ["a rejection", () => Promise.reject(new Error("boom"))],
  ])("answers with an empty list after %s", async (_name, getArgumentCompletions) => {
    const provider = makeProvider(sessionWith({ mcp: { getArgumentCompletions } }));

    await ask(provider);

    expect(provider.postEvent).toHaveBeenCalledWith(TARGET, {
      kind: "cmd_arg_results",
      requestId: "7",
      items: [],
    });
  });

  it("answers with an empty list for an unknown command, a command without completions, or no session", async () => {
    const provider = makeProvider(sessionWith({ plain: {} }));
    await ask(provider, { name: "nope" });
    await ask(provider, { name: "plain" });
    const detached = makeProvider(undefined);
    await ask(detached);

    for (const p of [provider, detached]) {
      for (const [target, message] of p.postEvent.mock.calls) {
        expect(target).toEqual(TARGET);
        expect(message).toMatchObject({ kind: "cmd_arg_results", items: [] });
      }
    }
    expect(provider.postEvent).toHaveBeenCalledTimes(2);
    expect(detached.postEvent).toHaveBeenCalledTimes(1);
  });

  it("gives up on a command that does not answer within 1.5 seconds", async () => {
    vi.useFakeTimers();
    const provider = makeProvider(
      sessionWith({ mcp: { getArgumentCompletions: () => new Promise(() => {}) } }),
    );

    const pending = ask(provider);
    await vi.advanceTimersByTimeAsync(1499);
    expect(provider.postEvent).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect(provider.postEvent).toHaveBeenCalledWith(TARGET, {
      kind: "cmd_arg_results",
      requestId: "7",
      items: [],
    });
  });

  it("flags only the extension commands that define getArgumentCompletions in the catalog", () => {
    const session = sessionWith({
      mcp: { getArgumentCompletions: () => null },
      plain: {},
    });
    const provider = makeProvider(session);

    const catalog = provider.buildCommandCatalog(session);

    expect(catalog.find((c: any) => c.label === "/mcp")).toMatchObject({
      isExtension: true,
      hasArgCompletions: true,
    });
    expect(catalog.find((c: any) => c.label === "/plain")).not.toHaveProperty("hasArgCompletions");
    expect(catalog.find((c: any) => c.label === "/new")).not.toHaveProperty("hasArgCompletions");
  });
});
