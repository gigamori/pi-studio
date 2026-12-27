// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function hostSays(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

const HISTORY = {
  kind: "history",
  data: [
    { role: "user", content: "hello", timestamp: 1 },
    {
      role: "assistant",
      content: [{ type: "text", text: "hi" }],
      stopReason: "stop",
      timestamp: 2,
    },
  ],
  entryIds: [],
};

beforeAll(async () => {
  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "";
  (window as any).__PI_SURFACE_KIND__ = "sidebar";
  document.body.innerHTML = '<div id="app"></div>';
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: () => {},
    getState: () => undefined,
    setState: () => {},
  });
  await import("./webview-entry.ts");
  await settle(100);
  hostSays({ kind: "session_up" });
  hostSays({
    kind: "snapshot",
    data: {
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      sessionId: "session-1",
      messageCount: 2,
    },
  });
  hostSays(HISTORY);
  await settle(500);
});

let documentDescriptor: PropertyDescriptor | undefined;

function restoreDocumentGlobal(): void {
  if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
  documentDescriptor = undefined;
}

async function advancePastDelayWithoutDocument(): Promise<unknown> {
  await new Promise((resolve) => setImmediate(resolve));
  documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  expect(documentDescriptor, "the environment installs document on globalThis").toBeDefined();
  delete (globalThis as any).document;
  expect(typeof (globalThis as any).document).toBe("undefined");
  try {
    vi.advanceTimersByTime(250);
    return undefined;
  } catch (error) {
    return error;
  } finally {
    restoreDocumentGlobal();
  }
}

afterEach(() => {
  restoreDocumentGlobal();
  vi.useRealTimers();
});

describe("the webview's delayed passes once the environment has removed the DOM globals", () => {
  it("the history handler's pass does not reach document after it is gone", async () => {
    expect(
      document.querySelectorAll("user-message, assistant-message").length,
      "the conversation is rendered, so the pass has bubbles to walk",
    ).toBeGreaterThan(0);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    hostSays(HISTORY);
    expect(await advancePastDelayWithoutDocument()).toBeUndefined();
  });

  it("the branch summary pass does not reach document after it is gone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    hostSays({
      kind: "show_branch_summary",
      sessionId: "session-1",
      parentId: "p",
      summary: "s",
      summaryId: "summary-1",
    });
    expect(await advancePastDelayWithoutDocument()).toBeUndefined();
  });
});
