import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type ConversationPipeline = {
  convertToLlm(messages: any[]): any[];
  serializeConversation(messages: any[]): string;
};

const { bundledComplete, loaders, pipeline } = vi.hoisted(() => ({
  bundledComplete: vi.fn(),
  loaders: [] as Array<{ signal: AbortSignal }>,
  pipeline: {
    converted: [] as unknown[][],
    real: undefined as ConversationPipeline | undefined,
  },
}));

vi.mock("@earendil-works/pi-ai/compat", () => ({ complete: bundledComplete }));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  BorderedLoader: class {
    signal = new AbortController().signal;
    onAbort: (() => void) | undefined;
    constructor() {
      loaders.push(this);
    }
  },
  convertToLlm: (messages: any[]) => {
    pipeline.converted.push(messages);
    return pipeline.real ? pipeline.real.convertToLlm(messages) : messages;
  },
  serializeConversation: (messages: any[]) =>
    pipeline.real ? pipeline.real.serializeConversation(messages) : "serialized conversation",
}));

const { handoffExtension } = await import("./handoff.ts");
const { startedByHandoff } = await import("./worktree-binding-core.ts");
const { SessionManager } = await vi.importActual<typeof import("@earendil-works/pi-coding-agent")>(
  "@earendil-works/pi-coding-agent",
);

type Handler = (args: string, ctx: any) => Promise<void>;

function commandHandler(): Handler {
  let handler: Handler | undefined;
  handoffExtension({
    registerCommand: (_name: string, definition: { handler: Handler }) => {
      handler = definition.handler;
    },
  } as any);
  return handler!;
}

let response: any;

const textResponse = (text: string) => ({
  stopReason: "stop",
  content: [{ type: "text", text }],
});

function makeCtx(auth: unknown): any {
  return {
    hasUI: true,
    model: { provider: "e2e-faux", id: "faux-1" },
    sessionManager: {
      getBranch: () => [
        { type: "message", message: { role: "user", content: "hello", timestamp: 1 } },
      ],
      getSessionFile: () => "/path/to/parent.jsonl",
      getSessionName: () => "parent",
      getSessionId: () => "parent-id-0000",
      getLeafId: () => "leaf-1",
    },
    modelRegistry: {
      getApiKeyAndHeaders: vi.fn(async () => auth),
      complete: vi.fn(async (..._args: unknown[]) => response),
    },
    ui: {
      notify: vi.fn(),
      custom: vi.fn(
        (factory: (...args: unknown[]) => unknown) =>
          new Promise((resolve) => {
            factory({}, {}, {}, resolve);
          }),
      ),
      editor: vi.fn(async () => undefined),
      setEditorText: vi.fn(),
    },
    newSession: vi.fn(async () => ({ cancelled: true })),
  };
}

const errorNotices = (ctx: any): string[] =>
  ctx.ui.notify.mock.calls
    .filter(([, level]: [string, string]) => level === "error")
    .map(([text]: [string]) => text);

beforeEach(() => {
  loaders.length = 0;
  pipeline.converted.length = 0;
  pipeline.real = undefined;
  bundledComplete.mockReset();
  bundledComplete.mockImplementation(async () => response);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("/handoff generating the prompt", () => {
  it("asks the model registry to complete, with the loader's signal, no cache and a session id, and not the bundled complete", async () => {
    response = textResponse("<context>c</context><task>t</task>");
    const ctx = makeCtx({ ok: true, apiKey: "k" });

    await commandHandler()("goal of the new thread", ctx);

    expect(ctx.modelRegistry.complete).toHaveBeenCalledTimes(1);
    const [model, context, options] = ctx.modelRegistry.complete.mock.calls[0];
    expect(model).toBe(ctx.model);
    expect(context.messages).toHaveLength(1);
    expect(context.messages[0].content[0].text).toContain("goal of the new thread");
    expect(options.signal).toBe(loaders[0]!.signal);
    expect(options.cacheRetention).toBe("none");
    expect(typeof options.sessionId).toBe("string");
    expect(bundledComplete).not.toHaveBeenCalled();
  });

  it("goes on to the edit screen for a model that has no API key of its own", async () => {
    response = textResponse("<context>c</context><task>t</task>");
    const ctx = makeCtx({ ok: true });

    await commandHandler()("goal", ctx);

    expect(errorNotices(ctx)).toEqual([]);
    expect(ctx.ui.editor).toHaveBeenCalledWith(
      "Edit handoff prompt",
      "<context>c</context><task>t</task>",
    );
  });

  it("opens the new session with a setup that marks it as started by a handoff", async () => {
    response = textResponse("<context>c</context><task>t</task>");
    const ctx = makeCtx({ ok: true, apiKey: "k" });
    ctx.ui.editor = vi.fn(async () => "edited prompt");
    const written: Array<{ type: string; customType: string; data: unknown }> = [];
    ctx.newSession = vi.fn(async (options: any) => {
      await options.setup({
        appendCustomEntry: (customType: string, data: unknown) =>
          written.push({ type: "custom", customType, data }),
      });
      await options.withSession(newSessionCtx());
      return { cancelled: false };
    });

    await commandHandler()("goal", ctx);

    expect(ctx.newSession).toHaveBeenCalledTimes(1);
    expect(written).toHaveLength(1);
    expect(written[0]!.data).toMatchObject({ kind: "handoff", parentSessionId: "parent-id-0000" });
    expect(startedByHandoff(written)).toBe(true);
  });

  it("reports why the model failed, and starts no new session, when the response is an error", async () => {
    response = { stopReason: "error", errorMessage: "boom", content: [] };
    const ctx = makeCtx({ ok: true, apiKey: "k" });

    await commandHandler()("goal", ctx);

    expect(errorNotices(ctx)).toEqual(["Handoff generation failed: boom"]);
    expect(ctx.newSession).not.toHaveBeenCalled();
  });

  it("hands off only the last compaction's summary and the entries kept after it, when the branch was compacted", async () => {
    response = textResponse("<context>c</context><task>t</task>");
    const ctx = makeCtx({ ok: true, apiKey: "k" });
    const { branch, compactedAt } = compactedBranch();
    ctx.sessionManager.getBranch = () => branch;

    await commandHandler()("goal", ctx);

    expect(pipeline.converted).toEqual([
      [
        {
          role: "compactionSummary",
          summary: "LATEST SUMMARY",
          tokensBefore: 500,
          timestamp: Date.parse(compactedAt),
        },
        KEPT_QUESTION,
        KEPT_ANSWER,
      ],
    ]);
  });

  it("sends the compacted history through the real conversion, without the dropped turns or the assistant's thinking", async () => {
    const actual = await vi.importActual<typeof import("@earendil-works/pi-coding-agent")>(
      "@earendil-works/pi-coding-agent",
    );
    pipeline.real = {
      convertToLlm: actual.convertToLlm,
      serializeConversation: actual.serializeConversation,
    };
    response = textResponse("<context>c</context><task>t</task>");
    const ctx = makeCtx({ ok: true, apiKey: "k" });
    const { branch } = compactedBranch();
    ctx.sessionManager.getBranch = () => branch;

    await commandHandler()("goal", ctx);

    const sent: string = ctx.modelRegistry.complete.mock.calls[0][1].messages[0].content[0].text;
    expect(sent).toContain("<summary>\nLATEST SUMMARY\n</summary>");
    expect(sent).toContain("[User]: kept question");
    expect(sent).not.toContain("dropped");
    expect(sent.split("\n\n").filter((part) => part.startsWith("[Assistant"))).toEqual([
      "[Assistant]: kept answer",
    ]);
  });

  it("says it was cancelled, and nothing else, when the response is aborted", async () => {
    response = { stopReason: "aborted", content: [] };
    const ctx = makeCtx({ ok: true, apiKey: "k" });

    await commandHandler()("goal", ctx);

    expect(ctx.ui.notify).toHaveBeenCalledWith("Cancelled", "info");
    expect(errorNotices(ctx)).toEqual([]);
    expect(ctx.ui.editor).not.toHaveBeenCalled();
    expect(ctx.newSession).not.toHaveBeenCalled();
  });
});

const KEPT_QUESTION = { role: "user", content: "kept question", timestamp: 3 };
const KEPT_ANSWER = {
  role: "assistant",
  content: [
    { type: "thinking", thinking: "hidden reasoning" },
    { type: "text", text: "kept answer" },
  ],
  timestamp: 5,
};

function compactedBranch(): { branch: any[]; compactedAt: string } {
  const sm = SessionManager.inMemory("/path/to/project");
  const firstKeptByEarlier = sm.appendMessage({
    role: "user",
    content: "dropped question",
    timestamp: 1,
  });
  sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "dropped answer" }],
    timestamp: 2,
  } as any);
  sm.appendCompaction("dropped summary", firstKeptByEarlier, 100);
  const firstKeptByLatest = sm.appendMessage(KEPT_QUESTION as any);
  const latest = sm.appendCompaction("LATEST SUMMARY", firstKeptByLatest, 500);
  sm.appendMessage(KEPT_ANSWER as any);
  return { branch: sm.getBranch(), compactedAt: sm.getEntry(latest)!.timestamp };
}

const EDITED = "edited prompt";

function newSessionCtx(): any {
  return { ui: { setEditorText: vi.fn(), notify: vi.fn() } };
}

function readyToHandOff(): any {
  response = textResponse("<context>c</context><task>t</task>");
  const ctx = makeCtx({ ok: true, apiKey: "k" });
  ctx.ui.editor = vi.fn(async () => EDITED);
  return ctx;
}

function makeStale(ctx: any): string[] {
  const touched: string[] = [];
  for (const key of ["ui", "sessionManager"]) {
    Object.defineProperty(ctx, key, {
      configurable: true,
      get: () => {
        touched.push(key);
        throw new Error("stale ctx");
      },
    });
  }
  return touched;
}

function replaceWith(
  ctx: any,
  next: any,
  options: { stale?: boolean; rejectAfter?: Error } = {},
): { touched: string[]; outcomes: string[] } {
  const state = { touched: [] as string[], outcomes: [] as string[] };
  ctx.newSession = vi.fn(async (opts: any) => {
    await opts.setup({ appendCustomEntry: () => {} });
    if (options.stale !== false) state.touched = makeStale(ctx);
    state.outcomes.push(
      await opts.withSession(next).then(
        () => "resolved",
        () => "rejected",
      ),
    );
    if (options.rejectAfter) throw options.rejectAfter;
    return { cancelled: false };
  });
  return state;
}

const noticesOf = (ui: any, level: string): string[] =>
  ui.notify.mock.calls
    .filter(([, type]: [string, string]) => type === level)
    .map(([text]: [string]) => text);

describe("/handoff placing the edited prompt", () => {
  it("puts the prompt and the ready notice in the new session's ctx, and not in the caller's", async () => {
    const ctx = readyToHandOff();
    const callerUi = ctx.ui;
    const next = newSessionCtx();
    replaceWith(ctx, next, { stale: false });

    await expect(commandHandler()("goal", ctx)).resolves.toBeUndefined();

    expect(typeof ctx.newSession.mock.calls[0][0].withSession).toBe("function");
    expect(next.ui.setEditorText.mock.calls).toEqual([[EDITED]]);
    expect(next.ui.notify.mock.calls).toEqual([["Handoff ready. Submit when ready.", "info"]]);
    expect(callerUi.setEditorText).not.toHaveBeenCalled();
    expect(callerUi.notify).not.toHaveBeenCalled();
  });

  it("finishes without touching the caller's ctx once it has gone stale", async () => {
    const ctx = readyToHandOff();
    const next = newSessionCtx();
    const state = replaceWith(ctx, next);

    await expect(commandHandler()("goal", ctx)).resolves.toBeUndefined();

    expect(state.touched).toEqual([]);
    expect(next.ui.setEditorText.mock.calls).toEqual([[EDITED]]);
    expect(() => ctx.ui).toThrow("stale ctx");
    expect(state.touched).toEqual(["ui"]);
  });

  it("puts the prompt back in the caller's input when the new session is cancelled", async () => {
    const ctx = readyToHandOff();
    ctx.newSession = vi.fn(async () => ({ cancelled: true }));

    await commandHandler()("goal", ctx);

    expect(ctx.ui.setEditorText.mock.calls).toEqual([[EDITED]]);
    const infos = noticesOf(ctx.ui, "info");
    expect(infos).toHaveLength(1);
    expect(infos[0]!.startsWith("New session cancelled")).toBe(true);
  });

  it("puts the prompt back in the caller's input with a warning when the host never runs withSession", async () => {
    const ctx = readyToHandOff();
    ctx.newSession = vi.fn(async (opts: any) => {
      await opts.setup({ appendCustomEntry: () => {} });
      return { cancelled: false };
    });

    await commandHandler()("goal", ctx);

    expect(ctx.ui.setEditorText.mock.calls).toEqual([[EDITED]]);
    expect(noticesOf(ctx.ui, "warning")).toHaveLength(1);
    expect(noticesOf(ctx.ui, "info")).toEqual([]);
  });

  it("reports in the new session, without rejecting withSession or touching the caller, when the prompt cannot be put there", async () => {
    const ctx = readyToHandOff();
    const next = newSessionCtx();
    next.ui.setEditorText = vi.fn(() => {
      throw new Error("input gone");
    });
    const state = replaceWith(ctx, next);

    await expect(commandHandler()("goal", ctx)).resolves.toBeUndefined();

    expect(state.outcomes).toEqual(["resolved"]);
    const errors = noticesOf(next.ui, "error");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("input gone");
    expect(state.touched).toEqual([]);
  });

  it("puts the prompt back in the caller's input with the reason when newSession rejects before withSession", async () => {
    const ctx = readyToHandOff();
    ctx.newSession = vi.fn(async () => {
      throw new Error("no room for a session");
    });

    await expect(commandHandler()("goal", ctx)).resolves.toBeUndefined();

    expect(ctx.ui.setEditorText.mock.calls).toEqual([[EDITED]]);
    const errors = errorNotices(ctx);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("no room for a session");
  });

  it("only logs, and leaves the caller's ctx alone, when newSession rejects after withSession ran", async () => {
    const ctx = readyToHandOff();
    const next = newSessionCtx();
    const state = replaceWith(ctx, next, { rejectAfter: new Error("late failure") });

    await expect(commandHandler()("goal", ctx)).resolves.toBeUndefined();

    expect(state.touched).toEqual([]);
    const logged = vi
      .mocked(console.error)
      .mock.calls.filter((call) => String(call[0]).includes("after the new session took over"));
    expect(logged).toHaveLength(1);
    expect(logged[0]![1]).toMatchObject({ message: "late failure" });
  });
});
