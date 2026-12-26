import * as path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { answerWith } from "./shell-review-decider-test-support.ts";

const vscodeState = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));

vi.mock("vscode", () => ({
  workspace: {
    workspaceFolders: undefined,
    getConfiguration: () => ({
      get: (k: string, d?: unknown) => (k in vscodeState.config ? vscodeState.config[k] : d),
    }),
  },
  window: { showWarningMessage: vi.fn() },
}));

vi.mock("./shell-review-core.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./shell-review-core.ts")>();
  return { ...actual, callJudge: vi.fn(actual.callJudge) };
});

vi.mock("@gigamori/pi-decision-models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gigamori/pi-decision-models")>();
  return { ...actual, classifyWithRole: vi.fn() };
});

await import("../vscode-platform.ts");
const { callJudge } = await import("./shell-review-core.ts");
const { classifyWithRole } = await import("@gigamori/pi-decision-models");
const { reviewShellCommand } = await import("./shell-review.ts");

const CWD = path.join("C:", "ws", "engine");
const ENGINE = "workspaceSandbox.shellReviewEngine";

const judgeResult = vi.fn();
const provider = { streamSimple: vi.fn(() => ({ result: judgeResult })) };

function makeCtx() {
  return {
    cwd: CWD,
    model: { id: "fake-review-model" },
    hasUI: true,
    ui: { confirm: vi.fn().mockResolvedValue(true) },
    sessionManager: {
      getSessionName: () => "test-session",
      getSessionId: () => "0123456789abcdef",
    },
    modelRegistry: {
      getApiKeyAndHeaders: vi.fn().mockResolvedValue({ ok: true, apiKey: "test-key" }),
      find: vi.fn(),
      getProvider: vi.fn().mockReturnValue(provider),
    },
  };
}

function review(ctx: ReturnType<typeof makeCtx>) {
  return reviewShellCommand({
    command: "cat a.ts",
    rawCommand: "cat a.ts",
    toolName: "bash",
    toolCallId: "call-1",
    allowedRoots: [CWD],
    bundledRoots: [],
    mode: "single",
    ctx: ctx as never,
    isPathAllowed: () => true,
    dialect: "bash",
  });
}

beforeEach(() => {
  vscodeState.config = {};
  judgeResult.mockReset();
  judgeResult.mockResolvedValue({
    content: [{ type: "text", text: '{"paths": [], "verdict": "ok", "reason": ""}' }],
  });
  provider.streamSimple.mockClear();
  vi.mocked(callJudge).mockClear();
  vi.mocked(classifyWithRole).mockReset();
  vi.mocked(classifyWithRole).mockImplementation(answerWith({ v1: 0.1, v2: 0.1 }));
});

describe("reviewShellCommand — the engine setting picks the engine of each command", () => {
  it("runs the judge and never the decider when the engine is not set", async () => {
    const ctx = makeCtx();
    expect(await review(ctx)).toBeUndefined();
    expect(callJudge).toHaveBeenCalledTimes(1);
    expect(provider.streamSimple).toHaveBeenCalledTimes(1);
    expect(classifyWithRole).not.toHaveBeenCalled();
  });

  it("runs the judge and never the decider with the engine llm", async () => {
    vscodeState.config = { [ENGINE]: "llm" };
    const ctx = makeCtx();
    expect(await review(ctx)).toBeUndefined();
    expect(callJudge).toHaveBeenCalledTimes(1);
    expect(classifyWithRole).not.toHaveBeenCalled();
  });

  it("runs the decider and never the judge, the review model's auth or its provider with the engine decider", async () => {
    vscodeState.config = { [ENGINE]: "decider" };
    const ctx = makeCtx();
    expect(await review(ctx)).toBeUndefined();
    expect(classifyWithRole).toHaveBeenCalledTimes(1);
    expect(callJudge).not.toHaveBeenCalled();
    expect(provider.streamSimple).not.toHaveBeenCalled();
    expect(ctx.modelRegistry.getApiKeyAndHeaders).not.toHaveBeenCalled();
    expect(ctx.modelRegistry.getProvider).not.toHaveBeenCalled();
    expect(ctx.modelRegistry.find).not.toHaveBeenCalled();
  });

  it.each([["bogus"], ["LLM"], [""], [3]])(
    "blocks with the setting and its value, running neither engine, when the engine is %j",
    async (value) => {
      vscodeState.config = { [ENGINE]: value };
      const ctx = makeCtx();
      expect(await review(ctx)).toEqual({
        block: true,
        reason:
          `Shell sandbox: pi.workspaceSandbox.shellReviewEngine is ${JSON.stringify(value)}, ` +
          `which names no engine — set it to "llm" or "decider"`,
      });
      expect(callJudge).not.toHaveBeenCalled();
      expect(classifyWithRole).not.toHaveBeenCalled();
      expect(ctx.modelRegistry.getApiKeyAndHeaders).not.toHaveBeenCalled();
      expect(ctx.ui.confirm).not.toHaveBeenCalled();
    },
  );

  it("uses the engine set at each command, so a change applies from the next command", async () => {
    const ctx = makeCtx();
    vscodeState.config = { [ENGINE]: "llm" };
    await review(ctx);
    expect([
      vi.mocked(callJudge).mock.calls.length,
      vi.mocked(classifyWithRole).mock.calls.length,
    ]).toEqual([1, 0]);

    vscodeState.config = { [ENGINE]: "decider" };
    await review(ctx);
    expect([
      vi.mocked(callJudge).mock.calls.length,
      vi.mocked(classifyWithRole).mock.calls.length,
    ]).toEqual([1, 1]);

    vscodeState.config = { [ENGINE]: "llm" };
    await review(ctx);
    expect([
      vi.mocked(callJudge).mock.calls.length,
      vi.mocked(classifyWithRole).mock.calls.length,
    ]).toEqual([2, 1]);
  });
});
