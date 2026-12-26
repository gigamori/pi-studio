// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { messageItems } from "./scroll-anchor.ts";
import { TabsController } from "./tabs.ts";
import { TabPicker } from "./tab-picker.ts";
import { JumpNav } from "./jump-nav.ts";

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const posted: Array<{ kind?: string; sessionId?: string }> = [];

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

const HISTORY = { kind: "history", data: [], entryIds: [] };
const CONVERSATION = {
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
const TABS = [
  { tabId: "tab-1", sessionId: "session-1", sessionPath: "", name: "A" },
  { tabId: "tab-2", sessionId: "session-2", sessionPath: "", name: "B" },
];

type Ui = HTMLElement & {
  autoScroll: boolean;
  scrollContainer: HTMLElement | null;
  setAutoScroll(enabled: boolean): void;
};

let restore: ReturnType<typeof vi.spyOn>;
let ui: Ui | null = null;

const resizeObservers: Array<{ callback: ResizeObserverCallback; targets: Element[] }> = [];

class RecordingResizeObserver {
  private readonly entry: { callback: ResizeObserverCallback; targets: Element[] };
  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback, targets: [] };
    resizeObservers.push(this.entry);
  }
  observe(target: Element): void {
    this.entry.targets.push(target);
  }
  unobserve(): void {}
  disconnect(): void {}
}

async function switchTo(
  sessionId: string,
  tabId: string,
  history: unknown = HISTORY,
): Promise<void> {
  hostSays({ kind: "save_tab_view" });
  hostSays(history);
  hostSays(snapshot(sessionId));
  hostSays({ kind: "tabs", tabs: TABS, activeTabId: tabId });
  await settle(100);
}

beforeAll(async () => {
  restore = vi.spyOn(
    TabsController.prototype as unknown as { restoreTabState(tabId: string): void },
    "restoreTabState",
  );

  (window as any).__PI_SURFACE_ID__ = "";
  (window as any).__PI_TAB_ID__ = "";
  (window as any).__PI_SURFACE_KIND__ = "sidebar";
  document.body.innerHTML = '<div id="app"></div>';
  (globalThis as any).ResizeObserver = RecordingResizeObserver;
  (globalThis as any).acquireVsCodeApi = () => ({
    postMessage: (m: { kind?: string; sessionId?: string }) => {
      posted.push(m);
    },
    getState: () => undefined,
    setState: () => {},
  });
  await import("./webview-entry.ts");
  await settle(100);

  hostSays({ kind: "session_up" });
  hostSays(snapshot("session-1"));
  hostSays(HISTORY);
  hostSays({ kind: "tabs", tabs: TABS, activeTabId: "tab-1" });
  await settle(500);
  ui = document.querySelector("agent-interface") as Ui | null;
});

describe("auto-scroll across a tab switch in the real sidebar page", () => {
  it("gives each tab back the auto-scroll state it was left in", async () => {
    expect(ui, "the page mounts <agent-interface>").not.toBeNull();
    expect(restore, "the first tabs message restores nothing").toHaveBeenCalledTimes(0);
    expect(ui!.autoScroll, "a fresh page follows new content").toBe(true);

    await switchTo("session-2", "tab-2");
    expect(restore, "switching to B restores").toHaveBeenCalledTimes(1);

    ui!.setAutoScroll(false);

    await switchTo("session-1", "tab-1");
    expect(restore, "switching back to A restores").toHaveBeenCalledTimes(2);
    expect(ui!.autoScroll, "A was left following new content, so it follows again").toBe(true);

    await switchTo("session-2", "tab-2");
    expect(restore, "switching back to B restores").toHaveBeenCalledTimes(3);
    expect(ui!.autoScroll, "B was left scrolled up, so auto-scroll stays paused").toBe(false);
  });
});

describe("the message list structure the scroll anchor relies on", () => {
  it("renders one item per plain user and assistant message, in the same order after a switch away and back", async () => {
    await switchTo("session-1", "tab-1", CONVERSATION);
    const scroller = ui!.scrollContainer;
    expect(scroller, "the page exposes its scroll container").not.toBeNull();
    const before = messageItems(scroller!).map((el) => el.tagName);
    expect(before).toHaveLength(2);

    await switchTo("session-2", "tab-2");
    expect(messageItems(scroller!), "B shows an empty history").toHaveLength(0);

    await switchTo("session-1", "tab-1", CONVERSATION);
    expect(messageItems(ui!.scrollContainer!).map((el) => el.tagName)).toEqual(before);
  });
});

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
  );
}

function stubRect(el: Element, top: number, height = 100): void {
  el.getBoundingClientRect = () =>
    ({ top, bottom: top + height, left: 0, right: 0, width: 0, height }) as DOMRect;
}

describe("the timeline navigation in the real sidebar page", () => {
  it("is the last child of the copy bar above the input, outside the scroll container, and adds none of the classes the scroll container lookups use", async () => {
    await switchTo("session-1", "tab-1", CONVERSATION);
    const scroller = ui!.scrollContainer!;
    const bar = document.getElementById("sdk-copy-bar");
    expect(bar, "the page mounts the copy bar above the input").not.toBeNull();
    const nav = document.querySelector('.pi-jump-nav[role="toolbar"]');
    expect(nav, "the navigation is mounted").not.toBeNull();
    expect(bar!.lastElementChild, "the navigation is the last child of the copy bar").toBe(nav);
    expect(scroller.contains(nav), "the navigation is outside the scroll container").toBe(false);
    expect(messageItems(scroller)).toHaveLength(2);
    expect(nav!.matches(".max-w-3xl, .mx-auto, .overflow-y-auto")).toBe(false);
    expect(nav!.querySelector(".max-w-3xl, .mx-auto, .overflow-y-auto")).toBeNull();
    expect(ui!.querySelector(".overflow-y-auto")).toBe(scroller);
    expect(nav!.querySelectorAll("button")).toHaveLength(4);
    expect(nav!.textContent).toBe("");

    const activity = document.getElementById("sdk-activity");
    expect(activity, "the copy bar holds the activity label").not.toBeNull();
    expect(activity!.style.whiteSpace, "the activity label does not wrap").toBe("nowrap");
    expect(activity!.style.overflow, "the activity label clips").toBe("hidden");
    expect(activity!.style.textOverflow, "the activity label ends in an ellipsis").toBe("ellipsis");
    expect(activity!.style.minWidth, "the activity label can shrink to nothing").toMatch(
      /^0(px)?$/,
    );
    expect(bar!.style.flexWrap, "the copy bar wraps").toBe("wrap");
    expect(bar!.style.gap, "rows are 2px apart and columns 8px apart").toBe("2px 8px");

    const layout = emulateLayout(scroller, 400);
    try {
      layout.resize(1000);
      scroller.scrollTop = 300;
      layout.scrolled();
      const button = nav!.querySelector('[data-jump="first"]') as HTMLButtonElement;
      button.focus();
      expect(document.activeElement, "a navigation button has the focus").toBe(button);
      press(button, "Home", { ctrlKey: true });
      expect(scroller.scrollTop, "Ctrl+Home from a focused navigation button moves").toBe(0);
    } finally {
      layout.remove();
    }
  });

  it("gives the activity label the same text as its title during a run, and removes the title when the run ends", async () => {
    const activity = document.getElementById("sdk-activity");
    expect(activity, "the copy bar holds the activity label").not.toBeNull();
    expect(activity!.hasAttribute("title"), "an idle label has no title").toBe(false);
    hostSays({ kind: "run_start" });
    await settle(50);
    expect(activity!.textContent, "a run shows its activity").not.toBe("");
    expect(activity!.getAttribute("title"), "the title carries the full text").toBe(
      activity!.textContent,
    );
    hostSays({ kind: "run_end" });
    await settle(50);
    expect(activity!.textContent, "the activity is cleared when the run ends").toBe("");
    expect(activity!.hasAttribute("title"), "the title is removed with the text").toBe(false);
  });

  it("moves to the latest message on Ctrl+End from the page but not from the input", async () => {
    await switchTo("session-1", "tab-1", CONVERSATION);
    const cancel = vi.spyOn(TabsController.prototype, "cancelPendingScrollRestore");
    cancel.mockClear();
    ui!.setAutoScroll(false);
    press(document.body, "End", { ctrlKey: true });
    expect(ui!.autoScroll, "Ctrl+End from the page body follows the latest message").toBe(true);
    expect(cancel, "a jump cancels a pending tab restore").toHaveBeenCalledTimes(1);

    ui!.setAutoScroll(false);
    const textarea = ui!.querySelector("message-editor .rounded-xl textarea");
    expect(textarea, "the page mounts the message input").not.toBeNull();
    press(textarea!, "End", { ctrlKey: true });
    expect(ui!.autoScroll, "Ctrl+End from the input keeps its own caret movement").toBe(false);
    expect(cancel, "a key left to the input does not cancel a restore").toHaveBeenCalledTimes(1);
    cancel.mockRestore();
  });

  it("leaves Alt+ArrowUp to the tree list while it is open", async () => {
    await switchTo("session-1", "tab-1", CONVERSATION);
    const scroller = ui!.scrollContainer!;
    const items = messageItems(scroller);
    stubRect(scroller, 100, 400);
    stubRect(items[0]!, -50);
    stubRect(items[1]!, 300);

    ui!.setAutoScroll(true);
    press(document.body, "ArrowUp", { altKey: true });
    expect(ui!.autoScroll, "with nothing open, the previous user message is reached").toBe(false);

    ui!.setAutoScroll(true);
    hostSays({
      kind: "tree_data",
      nodes: [
        {
          id: "n1",
          parentId: null,
          type: "message",
          role: "user",
          text: "hello",
          isLeaf: true,
          childCount: 0,
        },
      ],
      leafId: "n1",
    });
    await settle(50);
    press(document.body, "ArrowUp", { altKey: true });
    expect(ui!.autoScroll, "with the tree open, the key belongs to the tree").toBe(true);

    press(document.body, "Escape");
    await settle(50);
    press(document.body, "ArrowUp", { altKey: true });
    expect(ui!.autoScroll, "once the tree is closed, the key navigates again").toBe(false);
  });

  it("adds no text for the conversation search to find", async () => {
    const glyph = "\u25B2";
    await switchTo("session-1", "tab-1", CONVERSATION);
    press(document.body, "f", { ctrlKey: true });
    const input = document.querySelector(".pi-search-input") as HTMLInputElement;
    const scope = document.querySelector(".pi-search-scope-label input") as HTMLInputElement;
    const count = document.querySelector(".pi-search-count")!;
    scope.checked = true;
    scope.dispatchEvent(new Event("change"));
    input.value = glyph;
    input.dispatchEvent(new Event("input"));
    expect(count.textContent, "no match for the glyph in the page").toBe("0/0");

    await switchTo("session-1", "tab-1", {
      kind: "history",
      data: [
        { role: "user", content: "go " + glyph + " now", timestamp: 1 },
        {
          role: "assistant",
          content: [{ type: "text", text: "ok" }],
          stopReason: "stop",
          timestamp: 2,
        },
      ],
      entryIds: [],
    });
    input.value = "";
    input.dispatchEvent(new Event("input"));
    input.value = glyph;
    input.dispatchEvent(new Event("input"));
    expect(count.textContent, "a user message with the glyph is found").toBe("1/1");

    press(input, "Escape");
    press(input, "Escape");
  });
});

describe("the session tab drop-down in the real sidebar page", () => {
  const parts = () => {
    const trigger = document.querySelector("#tab-strip .tab-picker") as HTMLElement | null;
    const list = document.querySelector("#tab-strip .tab-picker-list") as HTMLElement | null;
    return { trigger: trigger!, list: list! };
  };
  const highlighted = () =>
    (document.querySelector(".tab-picker-option.highlighted") as HTMLElement | null)?.dataset.tabId;

  it("puts the trigger and the list in the strip next to the scrolling tabs", async () => {
    await switchTo("session-1", "tab-1", CONVERSATION);
    const strip = document.getElementById("tab-strip");
    expect(strip, "the sidebar page mounts the strip").not.toBeNull();
    const { trigger, list } = parts();
    expect(trigger, "the strip holds the trigger").not.toBeNull();
    expect(list, "the strip holds the list").not.toBeNull();
    expect(strip!.querySelector(".tab-scroller")?.querySelectorAll(".tab-item")).toHaveLength(2);
    expect(trigger.querySelector("svg")).not.toBeNull();
  });

  it("gets the arrow keys while its list is open, also when a completion list is open", async () => {
    await switchTo("session-1", "tab-1", CONVERSATION);
    const { trigger, list } = parts();
    trigger.click();
    expect(list.style.display, "a click opens the list").toBe("block");
    expect(highlighted()).toBe("tab-1");
    press(trigger, "ArrowDown");
    expect(highlighted(), "ArrowDown reaches the list").toBe("tab-2");
    press(trigger, "Escape");
    expect(list.style.display, "Escape closes the list").toBe("none");

    const textarea = ui!.querySelector(
      "message-editor .rounded-xl textarea",
    ) as HTMLTextAreaElement | null;
    expect(textarea, "the page mounts the message input").not.toBeNull();
    textarea!.focus();
    textarea!.value = "/";
    textarea!.setSelectionRange(1, 1);
    textarea!.dispatchEvent(new Event("input", { bubbles: true }));
    const slash = document.getElementById("sdk-slash-completion");
    expect(slash?.style.display, "typing / opens the slash completion").toBe("block");

    trigger.focus();
    expect(document.activeElement, "the trigger has the focus").toBe(trigger);
    expect(slash!.style.display, "the completion list stays open on blur").toBe("block");
    press(trigger, "ArrowDown");
    expect(list.style.display, "ArrowDown on the trigger opens the drop-down").toBe("block");
    expect(highlighted()).toBe("tab-1");
    press(trigger, "ArrowDown");
    expect(highlighted(), "ArrowDown reaches the drop-down, not the completion").toBe("tab-2");
    press(trigger, "Escape");
    expect(list.style.display, "Escape closes the drop-down").toBe("none");
    expect(slash!.style.display, "Escape did not reach the completion").toBe("block");

    press(textarea!, "Escape");
    expect(slash!.style.display, "Escape from the input closes the completion").toBe("none");
    textarea!.value = "";
    textarea!.dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("leaves Alt+ArrowDown and Alt+ArrowUp on the focused trigger to the timeline, list closed or open", async () => {
    await switchTo("session-1", "tab-1", CONVERSATION);
    const { trigger, list } = parts();
    const run = vi.spyOn(JumpNav.prototype, "run");
    try {
      trigger.focus();
      expect(document.activeElement, "the trigger has the focus").toBe(trigger);
      press(trigger, "ArrowDown", { altKey: true });
      expect(run, "Alt+ArrowDown on the closed trigger moves the timeline").toHaveBeenCalledTimes(
        1,
      );
      expect(list.style.display, "Alt+ArrowDown does not open the list").toBe("none");
      press(trigger, "ArrowUp", { altKey: true });
      expect(run, "Alt+ArrowUp on the closed trigger moves the timeline").toHaveBeenCalledTimes(2);
      expect(list.style.display, "Alt+ArrowUp does not open the list").toBe("none");

      press(trigger, "ArrowDown");
      expect(list.style.display, "ArrowDown opens the list").toBe("block");
      expect(run, "opening the list does not move the timeline").toHaveBeenCalledTimes(2);
      press(trigger, "ArrowDown");
      expect(highlighted(), "control: ArrowDown on the open list reaches the list").toBe("tab-2");
      expect(
        run,
        "control: ArrowDown on the open list does not move the timeline",
      ).toHaveBeenCalledTimes(2);

      press(trigger, "ArrowDown", { altKey: true });
      expect(run, "Alt+ArrowDown on the open list moves the timeline").toHaveBeenCalledTimes(3);
      expect(list.style.display, "Alt+ArrowDown leaves the list open").toBe("block");
      expect(highlighted(), "Alt+ArrowDown leaves the highlight in place").toBe("tab-2");
      press(trigger, "ArrowUp", { altKey: true });
      expect(run, "Alt+ArrowUp on the open list moves the timeline").toHaveBeenCalledTimes(4);
      expect(list.style.display, "Alt+ArrowUp leaves the list open").toBe("block");
      expect(highlighted(), "Alt+ArrowUp leaves the highlight in place").toBe("tab-2");
      press(trigger, "Escape");
      expect(list.style.display, "Escape closes the list").toBe("none");

      press(trigger, "Home", { ctrlKey: true });
      expect(run, "Ctrl+Home on the trigger moves the timeline").toHaveBeenCalledTimes(5);
    } finally {
      run.mockRestore();
    }
  });

  it("closes the highlighted tab on Delete while its list is open, also when a completion list is open", async () => {
    await switchTo("session-1", "tab-1", CONVERSATION);
    const { trigger, list } = parts();
    const closes = () => posted.filter((m) => m.kind === "tab_close");
    const before = closes().length;
    trigger.click();
    press(trigger, "ArrowDown");
    expect(highlighted()).toBe("tab-2");
    press(trigger, "Delete");
    expect(closes().slice(before), "Delete sends tab_close for the highlighted tab").toMatchObject([
      { kind: "tab_close", sessionId: "session-2" },
    ]);
    expect(list.style.display, "Delete leaves the list open").toBe("block");
    press(trigger, "Escape");

    const textarea = ui!.querySelector(
      "message-editor .rounded-xl textarea",
    ) as HTMLTextAreaElement | null;
    textarea!.focus();
    textarea!.value = "/";
    textarea!.setSelectionRange(1, 1);
    textarea!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(document.getElementById("sdk-slash-completion")?.style.display).toBe("block");
    trigger.focus();
    press(trigger, "ArrowDown");
    press(trigger, "Delete");
    expect(closes().slice(before), "Delete reaches the list, not the completion").toHaveLength(2);
    press(trigger, "Escape");
    press(textarea!, "Escape");
    textarea!.value = "";
    textarea!.dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("leaves Delete in the input alone while the list is closed", async () => {
    await switchTo("session-1", "tab-1", CONVERSATION);
    const { list } = parts();
    const textarea = ui!.querySelector(
      "message-editor .rounded-xl textarea",
    ) as HTMLTextAreaElement | null;
    expect(list.style.display).toBe("none");
    textarea!.focus();
    const before = posted.filter((m) => m.kind === "tab_close").length;
    const ev = new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true });
    textarea!.dispatchEvent(ev);
    expect(ev.defaultPrevented, "the input still deletes its text").toBe(false);
    expect(posted.filter((m) => m.kind === "tab_close")).toHaveLength(before);
  });

  it("gets no key while a modal overlay is open", async () => {
    await switchTo("session-1", "tab-1", CONVERSATION);
    const { trigger, list } = parts();
    const handleKey = vi.spyOn(TabPicker.prototype, "handleKey");
    try {
      hostSays({
        kind: "tree_data",
        nodes: [
          {
            id: "n1",
            parentId: null,
            type: "message",
            role: "user",
            text: "hello",
            isLeaf: true,
            childCount: 0,
          },
        ],
        leafId: "n1",
      });
      await settle(50);
      press(trigger, "ArrowDown");
      expect(handleKey, "the tree takes the key first").not.toHaveBeenCalled();
      expect(list.style.display).toBe("none");

      press(document.body, "Escape");
      await settle(50);
      press(trigger, "ArrowDown");
      expect(
        handleKey,
        "once the tree is closed, the key reaches the drop-down",
      ).toHaveBeenCalled();
      expect(list.style.display).toBe("block");
      press(trigger, "Escape");
      expect(list.style.display).toBe("none");
    } finally {
      handleKey.mockRestore();
    }
  });
});

describe("the conversation search box in the real sidebar page", () => {
  it("opens on Ctrl+F 4 px below the tab strip, measured from the top of #app", async () => {
    await switchTo("session-1", "tab-1", CONVERSATION);
    const strip = document.getElementById("tab-strip")!;
    const app = document.getElementById("app")!;
    stubRect(strip, 12, 30);
    stubRect(app, 2, 600);
    try {
      press(document.body, "f", { ctrlKey: true });
      const box = document.querySelector(".pi-search-box") as HTMLElement;
      expect(box.style.display, "Ctrl+F opens the box").toBe("flex");
      expect(box.style.top).toBe("44px");
      (box.querySelector('button[title="Close (Esc)"]') as HTMLElement).click();
      expect(box.style.display).toBe("none");
    } finally {
      Reflect.deleteProperty(strip, "getBoundingClientRect");
      Reflect.deleteProperty(app, "getBoundingClientRect");
    }
  });
});

function emulateLayout(scroller: HTMLElement, clientHeight: number) {
  let height = clientHeight;
  let top = 0;
  const clamp = () => {
    top = Math.max(0, Math.min(top, height - clientHeight));
  };
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => clientHeight });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => height });
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value;
      clamp();
    },
  });
  return {
    resize(next: number): void {
      height = next;
      clamp();
    },
    scrolled(): void {
      scroller.dispatchEvent(new Event("scroll"));
    },
    remove(): void {
      for (const key of ["clientHeight", "scrollHeight", "scrollTop"]) {
        Reflect.deleteProperty(scroller, key);
      }
    },
  };
}

describe("a switch back to a tab that cannot scroll as far down as the tab being left", () => {
  it("returns to the saved position with auto-scroll paused after the old position is clamped to its end", async () => {
    const scroller = ui!.scrollContainer!;
    const content = scroller.querySelector(".max-w-3xl");
    const follow = resizeObservers.find((o) => content !== null && o.targets.includes(content));
    expect(follow, "the page's resize observer on the message content is captured").toBeDefined();
    const layout = emulateLayout(scroller, 538);
    try {
      await switchTo("session-2", "tab-2");
      layout.resize(5063);
      ui!.setAutoScroll(false);
      scroller.scrollTop = 2425;
      layout.scrolled();

      await switchTo("session-1", "tab-1");
      layout.resize(11874);
      ui!.setAutoScroll(false);
      scroller.scrollTop = 7736;
      layout.scrolled();

      hostSays({ kind: "save_tab_view" });
      hostSays(HISTORY);
      hostSays(snapshot("session-2"));
      hostSays({ kind: "tabs", tabs: TABS, activeTabId: "tab-2" });
      expect(ui!.autoScroll, "B's paused state is applied when the tabs list arrives").toBe(false);
      layout.resize(5063);
      layout.scrolled();
      expect(scroller.scrollTop, "A's position is clamped to B's end").toBe(4525);
      expect(ui!.autoScroll, "the scroll at B's end turns auto-scroll back on").toBe(true);

      await settle(100);
      follow!.callback([], {} as ResizeObserver);
      expect(scroller.scrollTop, "B is back where it was left").toBe(2425);
      expect(ui!.autoScroll, "B's auto-scroll stays paused").toBe(false);
    } finally {
      layout.remove();
    }
  });
});
