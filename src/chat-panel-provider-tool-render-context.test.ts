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
  keyText: (keybinding: string) => (keybinding.startsWith("app.") ? "" : `key:${keybinding}`),
  keyHint: (keybinding: string, description: string) =>
    `${keybinding.startsWith("app.") ? "" : `key:${keybinding}`} ${description}`,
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

interface RenderHarness {
  provider: any;
  callContexts: any[];
  resultContexts: any[];
  posted: any[];
}

const sessionOf = new WeakMap<object, unknown>();

function makeHarness(sessionPad: number, providerPad: number): RenderHarness {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  const callContexts: any[] = [];
  const resultContexts: any[] = [];
  const posted: any[] = [];
  sessionOf.set(provider, {
    settingsManager: { getOutputPad: () => sessionPad },
    getToolDefinition: () => ({
      renderCall: (_args: unknown, _theme: unknown, context: any) => {
        callContexts.push(context);
        return { render: () => ["call line"] };
      },
      renderResult: (_result: unknown, _options: unknown, _theme: unknown, context: any) => {
        resultContexts.push(context);
        return { render: () => ["result line"] };
      },
    }),
  });
  Object.defineProperty(provider, "session", {
    configurable: true,
    get: () => ({
      settingsManager: { getOutputPad: () => providerPad },
      getToolDefinition: () => undefined,
    }),
  });
  provider.settingsManager = { getOutputPad: () => providerPad };
  provider.hasSurfaceForSession = () => true;
  provider.postEvent = (_target: unknown, event: unknown) => {
    posted.push(event);
  };
  return { provider, callContexts, resultContexts, posted };
}

function feed(provider: any, events: unknown[]): void {
  const entry = {
    sessionId: "session-A",
    session: sessionOf.get(provider),
    pendingToolCallIds: new Set<string>(),
  };
  const subscriber = provider.createSessionSubscriber(entry) as (event: unknown) => void;
  for (const event of events) subscriber(event);
}

const toolStart = {
  type: "tool_execution_start",
  toolCallId: "call-1",
  toolName: "toolX",
  args: { path: "a.txt" },
};

function toolEnd(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "tool_execution_end",
    toolCallId: "call-1",
    toolName: "toolX",
    result: { content: [{ type: "text", text: "ok" }] },
    isError: false,
    ...extra,
  };
}

describe("tool renderers receive a context carrying the output padding of the session that ran the tool", () => {
  it.each([
    { sessionPad: 0, providerPad: 1 },
    { sessionPad: 1, providerPad: 0 },
  ])(
    "outputPad is the setting ($sessionPad) of the session that ran the tool, not the active or provider-level one ($providerPad), in both the call and result contexts",
    ({ sessionPad, providerPad }) => {
      const { provider, callContexts, resultContexts } = makeHarness(sessionPad, providerPad);

      feed(provider, [toolStart, toolEnd({ durationMs: 10 })]);

      expect(callContexts.length, "renderCall ran for tool start and tool end").toBe(2);
      expect(resultContexts.length, "renderResult ran once for tool end").toBe(1);
      for (const context of [...callContexts, ...resultContexts]) {
        expect(context.outputPad, "outputPad comes from the session's settings manager").toBe(
          sessionPad,
        );
      }
    },
  );
});

describe("tool renderers receive keybinding helpers that show only a hint with a key", () => {
  it("gives both the call and the result context a keyHint that is empty for an app.* id and keeps the key of a tui.* id", () => {
    const { provider, callContexts, resultContexts } = makeHarness(1, 1);

    feed(provider, [toolStart, toolEnd({ durationMs: 5 })]);

    expect(callContexts.length + resultContexts.length).toBe(3);
    for (const context of [...callContexts, ...resultContexts]) {
      expect(typeof context.keyText).toBe("function");
      expect(typeof context.keyHint).toBe("function");
      expect(context.keyHint("app.tools.expand", "to expand"), "no key, so no hint").toBe("");
      expect(context.keyHint("tui.select.confirm", "to select")).toBe(
        "key:tui.select.confirm to select",
      );
    }
  });

  it("leaves keyText as pi's: empty for an app.* id, the key for a tui.* id", () => {
    const { provider, callContexts, resultContexts } = makeHarness(1, 1);

    feed(provider, [toolStart, toolEnd({ durationMs: 5 })]);

    for (const context of [...callContexts, ...resultContexts]) {
      expect(context.keyText("app.tools.expand")).toBe("");
      expect(context.keyText("tui.select.confirm")).toBe("key:tui.select.confirm");
    }
  });
});

describe("tool renderers receive the measured execution time", () => {
  it("passes the end event's durationMs to both the call and the result context when the tool finishes", () => {
    const { provider, callContexts, resultContexts } = makeHarness(1, 1);

    feed(provider, [toolStart, toolEnd({ durationMs: 1234 })]);

    expect(callContexts[1].durationMs, "call context rendered at tool end").toBe(1234);
    expect(resultContexts[0].durationMs, "result context rendered at tool end").toBe(1234);
  });

  it("keeps durationMs undefined, but present, while the tool is still running", () => {
    const { provider, callContexts } = makeHarness(1, 1);

    feed(provider, [toolStart]);

    expect(callContexts.length).toBe(1);
    expect(
      callContexts[0],
      "a required context field must exist even without a value",
    ).toHaveProperty("durationMs");
    expect(callContexts[0].durationMs).toBeUndefined();
  });

  it("keeps durationMs undefined when the end event reports none", () => {
    const { provider, callContexts, resultContexts } = makeHarness(1, 1);

    feed(provider, [toolStart, toolEnd({})]);

    expect(callContexts[1].durationMs).toBeUndefined();
    expect(resultContexts[0].durationMs).toBeUndefined();
    expect(resultContexts[0]).toHaveProperty("durationMs");
  });

  it("still ships both pre-rendered outputs to the view", () => {
    const { provider, posted } = makeHarness(1, 1);

    feed(provider, [toolStart, toolEnd({ durationMs: 5 })]);

    const done = posted.find((event) => event.kind === "tool_done");
    expect(done?.preRenderedCall).toEqual(["call line"]);
    expect(done?.preRenderedResult).toEqual(["result line"]);
  });
});

describe("a tool card shows the lines of a renderer without escape sequences", () => {
  it("removes color and hyperlink sequences from the call and the result", () => {
    const { provider, posted } = makeHarness(1, 1);
    sessionOf.set(provider, {
      settingsManager: { getOutputPad: () => 1 },
      getToolDefinition: () => ({
        renderCall: () => ({
          render: () => ["\x1b[38;2;1;2;3mcall\x1b[39m \x1b]8;;file:///a.txt\x07a.txt\x1b]8;;\x07"],
        }),
        renderResult: () => ({ render: () => ["\x1b[1m\x1b[31mfailed\x1b[0m"] }),
      }),
    });

    feed(provider, [toolStart, toolEnd({ durationMs: 5 })]);

    const done = posted.find((event) => event.kind === "tool_done");
    expect(done?.preRenderedCall).toEqual(["call a.txt"]);
    expect(done?.preRenderedResult).toEqual(["failed"]);
  });
});

describe("tool renderers use the session that ran the tool", () => {
  it("pre-renders from that session's tool definition while another session is active", () => {
    const { provider, posted } = makeHarness(1, 1);
    expect(
      provider.session.getToolDefinition("toolX"),
      "the active session must not know the tool",
    ).toBeUndefined();

    feed(provider, [toolStart, toolEnd({ durationMs: 5 })]);

    expect(posted.find((event) => event.kind === "tool_begin")?.preRenderedCall).toEqual([
      "call line",
    ]);
    expect(posted.find((event) => event.kind === "tool_done")?.preRenderedResult).toEqual([
      "result line",
    ]);
  });
});

describe("a codemode card does not list the calls the nested block lists", () => {
  const listed = [{ id: "call-1/1", name: "read", args: "{}", status: "ok" }];

  function renderedResults(toolName: string, details: unknown): any[] {
    const { provider } = makeHarness(1, 1);
    const seen: any[] = [];
    sessionOf.set(provider, {
      settingsManager: { getOutputPad: () => 1 },
      getToolDefinition: () => ({
        renderResult: (result: unknown) => {
          seen.push(result);
          return { render: () => ["result line"] };
        },
      }),
    });
    feed(provider, [
      { type: "tool_execution_start", toolCallId: "call-1", toolName, args: { script: "s" } },
      {
        type: "tool_execution_end",
        toolCallId: "call-1",
        toolName,
        result: { content: [{ type: "text", text: "out" }], details },
        isError: false,
      },
    ]);
    return seen;
  }

  it("hands renderResult a codemode result whose details.calls is empty and keeps the rest of the result", () => {
    const seen = renderedResults("codemode", { calls: listed, other: 1 });

    expect(seen).toHaveLength(1);
    expect(seen[0].details.calls, "the nested block draws these rows").toEqual([]);
    expect(seen[0].details.other).toBe(1);
    expect(seen[0].content).toEqual([{ type: "text", text: "out" }]);
  });

  it("leaves the result of another tool as it is", () => {
    const seen = renderedResults("toolX", { calls: listed });

    expect(seen[0].details.calls).toEqual(listed);
  });

  it("passes a codemode result through unchanged when details.calls is not an array", () => {
    const details = { calls: "none" };
    const seen = renderedResults("codemode", details);

    expect(seen[0].details).toBe(details);
  });
});

describe("tool renderers receive the arguments the tool started with", () => {
  it("passes the start event's arguments to the call and result contexts at tool end", () => {
    const { provider, callContexts, resultContexts } = makeHarness(1, 1);

    feed(provider, [toolStart, toolEnd({ durationMs: 5 })]);

    expect(callContexts[0].args, "call context rendered at tool start").toEqual({
      path: "a.txt",
    });
    expect(callContexts[1].args, "call context rendered at tool end").toEqual({ path: "a.txt" });
    expect(resultContexts[0].args, "result context rendered at tool end").toEqual({
      path: "a.txt",
    });
  });

  it("prefers the arguments an end event carries", () => {
    const { provider, callContexts, resultContexts } = makeHarness(1, 1);

    feed(provider, [toolStart, toolEnd({ args: { path: "b.txt" } })]);

    expect(callContexts[1].args).toEqual({ path: "b.txt" });
    expect(resultContexts[0].args).toEqual({ path: "b.txt" });
  });

  it("does not pass the result as the arguments when the start was not seen", () => {
    const { provider, callContexts, resultContexts } = makeHarness(1, 1);

    feed(provider, [toolEnd({})]);

    expect(callContexts[0].args, "a result is not the arguments of the call").toBeUndefined();
    expect(resultContexts[0].args).toBeUndefined();
  });

  it("forgets the arguments of a finished call", () => {
    const { provider, callContexts } = makeHarness(1, 1);

    feed(provider, [toolStart, toolEnd({}), toolEnd({})]);

    expect(callContexts[1].args).toEqual({ path: "a.txt" });
    expect(callContexts[2].args).toBeUndefined();
  });
});
