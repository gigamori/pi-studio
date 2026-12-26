// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from "vitest";

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function hostSays(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

function snapshot(sessionId: string): unknown {
  return {
    kind: "snapshot",
    data: {
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      sessionId,
      messageCount: 0,
    },
  };
}

function tabs(sessionId: string): unknown {
  return {
    kind: "tabs",
    tabs: [{ tabId: "tab-1", sessionId, sessionPath: "", name: "Chat" }],
    activeTabId: "tab-1",
  };
}

const ui = () => document.querySelector("agent-interface")!;
const button = () => document.getElementById("sdk-simple-mode-btn") as HTMLButtonElement;

beforeAll(async () => {
  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "";
  (window as any).__PI_SURFACE_KIND__ = "editor";
  (window as any).__PI_DEFAULT_SIMPLE_MODE__ = true;
  document.body.innerHTML = '<div id="app"></div>';
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: () => {},
    getState: () => undefined,
    setState: () => {},
  });
  await import("./webview-entry.ts");
  await settle(100);
}, 30_000);

describe("a web host page (no tab id) that page.ts starts in Simple Mode", () => {
  it("is in Simple Mode before the host answers", () => {
    expect(ui().classList.contains("simple-mode")).toBe(true);
  });

  it("stays in Simple Mode once the host sends the session and its tab", async () => {
    hostSays({ kind: "session_up" });
    hostSays(snapshot("session-1"));
    hostSays({ kind: "history", data: [], entryIds: [] });
    hostSays(tabs("session-1"));
    await settle(100);

    expect(ui().classList.contains("simple-mode")).toBe(true);
  });

  it("can be turned off with the button", () => {
    button().click();

    expect(ui().classList.contains("simple-mode")).toBe(false);
  });

  it("starts a session that replaces the one in its tab in Simple Mode again", async () => {
    hostSays(snapshot("session-2"));
    hostSays({ kind: "history", data: [], entryIds: [] });
    hostSays(tabs("session-2"));
    await settle(100);

    expect(ui().classList.contains("simple-mode")).toBe(true);
  });
});
