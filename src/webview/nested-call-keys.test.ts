// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { getToolRenderer } from "@gigamori/pi-web-ui";
import {
  cacheToolPreRendered,
  clearToolCaches,
  ensurePreRenderedFallback,
  setDisplayedSession,
} from "./renderers.ts";

const TOOL = "nestedkeyprobe";
const OTHER_TOOL = "nestedkeyprobeother";
ensurePreRenderedFallback(TOOL);
ensurePreRenderedFallback(OTHER_TOOL);

const SAME = { path: "same.txt" };

function pendingOutput(args: unknown, tool = TOOL): string | undefined {
  const out = getToolRenderer(tool)!.render(tool, args as any, undefined, true) as any;
  const values = (out.content?.values as unknown[] | undefined) ?? [];
  return values.find((v): v is string => typeof v === "string");
}

function begin(callId: string, line: string, parentToolCallId?: string, tool = TOOL) {
  cacheToolPreRendered({
    kind: "tool_begin",
    callId,
    tool,
    args: SAME,
    preRenderedCall: [line],
    ...(parentToolCallId === undefined ? {} : { parentToolCallId }),
  } as any);
}

beforeEach(() => {
  clearToolCaches();
  setDisplayedSession("s1");
});

describe("a pending card finds its pre-rendered output by the arguments it was called with", () => {
  it("is not taken over by a nested call that was made with the same arguments", () => {
    begin("call-9", "TOP");
    begin("call-1/1", "NESTED", "call-1");
    expect(pendingOutput(SAME)).toBe("TOP");
  });

  it("is not taken over by several nested calls that were made with the same arguments", () => {
    begin("call-9", "TOP");
    begin("call-1/1", "NESTED-1", "call-1");
    begin("call-1/2", "NESTED-2", "call-1");
    begin("call-1/3", "NESTED-3", "call-1/2");
    expect(pendingOutput(SAME)).toBe("TOP");
  });

  it("resolves two pending model-issued calls with equal arguments to the later one", () => {
    begin("call-5", "FIRST");
    begin("call-6", "SECOND");
    expect(pendingOutput(SAME)).toBe("SECOND");
  });

  it("is not taken over by a pending call of another tool that has the same arguments", () => {
    begin("call-5", "ONE");
    begin("call-6", "OTHER", undefined, OTHER_TOOL);
    expect(pendingOutput(SAME, TOOL)).toBe("ONE");
    expect(pendingOutput(SAME, OTHER_TOOL)).toBe("OTHER");
  });
});
