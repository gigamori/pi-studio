// @vitest-environment happy-dom
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { SessionBridge } from "./agent-proxy.ts";
import type { ViewBoundMsg } from "./protocol.ts";
import "@gigamori/pi-web-ui";

const RERENDER_KINDS = new Set([
  "snapshot",
  "history",
  "run_start",
  "run_end",
  "chunk_start",
  "chunk_delta",
  "chunk_end",
  "tool_begin",
  "tool_delta",
  "tool_done",
  "fault",
  "notice",
]);

const CALL_ID = "call-1";
const WARNING = "[subagent] warning: agentScope demoted to 'user' (project untrusted)";

const assistantWithCall = {
  role: "assistant",
  content: [
    { type: "toolCall", id: CALL_ID, name: "subagent", arguments: { agent: "crit", task: "x" } },
  ],
  stopReason: "toolUse",
  timestamp: 1,
};
const toolResultMsg = {
  role: "toolResult",
  toolCallId: CALL_ID,
  toolName: "subagent",
  content: [{ type: "text", text: `${WARNING}\nsubagent output body` }],
  isError: false,
  timestamp: 2,
};
const assistantReply = {
  role: "assistant",
  content: [{ type: "text", text: "done." }],
  stopReason: "stop",
  timestamp: 3,
};

function mountUi() {
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const bridge = new SessionBridge({
    postMessage: () => {},
    getState: () => undefined,
    setState: () => {},
  });
  bridge.state.model = { id: "test-model", api: "anthropic" } as any;
  bridge.state.availableThinkingLevels = [];
  bridge.state.tools = [];

  const ui = document.createElement("agent-interface") as any;
  ui.session = bridge;
  document.body.appendChild(ui);
  return { bridge, ui };
}

describe("live timeline: tool card visibility during a tool-calling turn", () => {
  let bridge: SessionBridge;
  let ui: any;

  beforeEach(async () => {
    ({ bridge, ui } = mountUi());
    await ui.updateComplete;
  });

  afterEach(() => {
    ui.remove();
  });

  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await ui.updateComplete;
      const ml = document.querySelector("message-list") as any;
      if (ml?.updateComplete) await ml.updateComplete;
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  const deliver = async (msg: ViewBoundMsg) => {
    bridge.dispatch(msg);
    if (RERENDER_KINDS.has(msg.kind)) ui.requestUpdate();
    await settle();
  };
  const toolCardCount = () => document.querySelectorAll("tool-message").length;
  const bodyHas = (s: string) => (document.body.textContent ?? "").includes(s);

  it("shows a pending tool card while the tool is still executing (not just after turn_end)", async () => {
    await deliver({ kind: "run_start" } as any);
    await deliver({ kind: "turn_begin" } as any);
    await deliver({ kind: "chunk_start", message: assistantWithCall } as any);
    await deliver({ kind: "chunk_end", message: assistantWithCall } as any);

    await deliver({
      kind: "tool_begin",
      callId: CALL_ID,
      tool: "subagent",
      args: { agent: "crit", task: "x" },
    } as any);

    expect(toolCardCount()).toBe(1);
    expect(document.querySelector(".animate-spin")).not.toBeNull();
  });

  it("shows Output + the fail-visible warning as soon as the tool result message lands, without waiting for turn_end's history push", async () => {
    await deliver({ kind: "run_start" } as any);
    await deliver({ kind: "turn_begin" } as any);
    await deliver({ kind: "chunk_start", message: assistantWithCall } as any);
    await deliver({ kind: "chunk_end", message: assistantWithCall } as any);
    await deliver({
      kind: "tool_begin",
      callId: CALL_ID,
      tool: "subagent",
      args: { agent: "crit", task: "x" },
    } as any);
    await deliver({
      kind: "tool_done",
      callId: CALL_ID,
      tool: "subagent",
      result: toolResultMsg,
      failed: false,
    } as any);
    await deliver({ kind: "chunk_start", message: toolResultMsg } as any);
    await deliver({ kind: "chunk_end", message: toolResultMsg } as any);

    expect(toolCardCount()).toBe(1);
    expect(bodyHas("agentScope demoted")).toBe(true);
    expect(bodyHas("Output")).toBe(true);
    expect(document.querySelector(".animate-spin")).toBeNull();
  });

  it("never shows two cards for the same tool call across the whole turn lifecycle", async () => {
    await deliver({ kind: "run_start" } as any);
    await deliver({ kind: "turn_begin" } as any);
    await deliver({ kind: "chunk_start", message: assistantWithCall } as any);
    await deliver({ kind: "chunk_end", message: assistantWithCall } as any);
    expect(toolCardCount()).toBeLessThanOrEqual(1);

    await deliver({
      kind: "tool_begin",
      callId: CALL_ID,
      tool: "subagent",
      args: { agent: "crit", task: "x" },
    } as any);
    expect(toolCardCount()).toBe(1);

    await deliver({
      kind: "tool_done",
      callId: CALL_ID,
      tool: "subagent",
      result: toolResultMsg,
      failed: false,
    } as any);
    await deliver({ kind: "chunk_start", message: toolResultMsg } as any);
    await deliver({ kind: "chunk_end", message: toolResultMsg } as any);
    expect(toolCardCount()).toBe(1);

    await deliver({
      kind: "turn_done",
      message: assistantWithCall,
      toolResults: [toolResultMsg],
    } as any);
    expect(toolCardCount()).toBe(1);

    const full = [assistantWithCall, toolResultMsg];
    await deliver({
      kind: "history",
      data: full,
      entryIds: full.map((_: any, i: number) => `e${i}`),
    } as any);
    expect(toolCardCount()).toBe(1);

    await deliver({ kind: "chunk_start", message: assistantReply } as any);
    await deliver({ kind: "chunk_end", message: assistantReply } as any);
    expect(toolCardCount()).toBe(1);

    await deliver({ kind: "run_end", messages: [] } as any);
    expect(toolCardCount()).toBe(1);
  });

  it("clears the streaming container on a mid-turn fault (no stale streaming bubble left behind)", async () => {
    await deliver({ kind: "run_start" } as any);
    await deliver({ kind: "turn_begin" } as any);
    const partial = {
      role: "assistant",
      content: [{ type: "text", text: "partial output..." }],
      timestamp: 9,
    };
    await deliver({ kind: "chunk_start", message: partial } as any);
    await deliver({ kind: "chunk_delta", message: partial, delta: {} } as any);

    expect(bodyHas("partial output...")).toBe(true);

    await deliver({ kind: "fault", error: "boom" } as any);

    expect(bodyHas("partial output...")).toBe(false);
  });

  it("drops the previous session's partial bubble when a snapshot swaps the displayed session", async () => {
    await deliver({ kind: "run_start" } as any);
    await deliver({ kind: "turn_begin" } as any);
    const partial = {
      role: "assistant",
      content: [{ type: "text", text: "tab A partial..." }],
      timestamp: 9,
    };
    await deliver({ kind: "chunk_start", message: partial } as any);
    await deliver({ kind: "chunk_delta", message: partial, delta: {} } as any);

    expect(bodyHas("tab A partial...")).toBe(true);

    await deliver({
      kind: "snapshot",
      data: {
        model: { id: "test-model", api: "anthropic" },
        availableThinkingLevels: [],
        thinkingLevel: "off",
        streaming: true,
        streamingMessage: undefined,
        pendingToolCallIds: [],
      },
    } as any);

    expect(bodyHas("tab A partial...")).toBe(false);
  });
});
