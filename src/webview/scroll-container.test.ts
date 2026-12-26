// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TabsController } from "./tabs.ts";

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function hostSays(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

const INIT_ANSWER: unknown[] = [
  { kind: "session_up" },
  {
    kind: "snapshot",
    data: {
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      sessionId: "session-1",
      messageCount: 0,
    },
  },
  { kind: "history", data: [], entryIds: [] },
  {
    kind: "tabs",
    tabs: [{ tabId: "tab-1", sessionId: "session-1", sessionPath: "", name: "Chat" }],
    activeTabId: "tab-1",
  },
];

let deps: { getScrollContainer(): HTMLElement | null } | undefined;

beforeAll(async () => {
  const handleTabs = TabsController.prototype.handleTabs;
  vi.spyOn(TabsController.prototype, "handleTabs").mockImplementation(function (
    this: TabsController,
    ...args: Parameters<TabsController["handleTabs"]>
  ) {
    deps = (this as unknown as { deps: typeof deps }).deps;
    return handleTabs.apply(this, args);
  });

  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "tab-1";
  (window as any).__PI_SURFACE_KIND__ = "editor";
  document.body.innerHTML = '<div id="app"></div>';
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: () => {},
    getState: () => undefined,
    setState: () => {},
  });
  await import("./webview-entry.ts");
  await settle(100);
  for (const answer of INIT_ANSWER) hostSays(answer);
  await settle(500);
}, 30_000);

describe("the scroll container the tab switch saves and restores", () => {
  it("is an element inside the real <agent-interface> that scrolls the messages", () => {
    const ui = document.querySelector("agent-interface") as HTMLElement | null;
    expect(ui, "the page mounts <agent-interface>").not.toBeNull();
    const scroller = ui!.querySelector(".overflow-y-auto");
    expect(
      scroller,
      "the real <agent-interface> renders its scrolling messages area",
    ).not.toBeNull();

    expect(deps, "webview-entry built a TabsController and fed it a `tabs` message").toBeDefined();
    const found = deps!.getScrollContainer();
    expect(found, "getScrollContainer() returns an element").not.toBeNull();
    expect(found, "getScrollContainer() returns the messages scroller").toBe(scroller);
  });
});
