// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabsController, type TabsDeps } from "./tabs.ts";
import type { HostBoundMsg, TabInfo, WorktreeDisplay } from "./protocol.ts";
import type { AgentInterface } from "@gigamori/pi-web-ui";

function makeTab(tabId: string, name = tabId.toUpperCase()): TabInfo {
  return { tabId, sessionId: `s-${tabId}`, sessionPath: `/p/${tabId}`, name };
}

const ABC = [makeTab("a"), makeTab("b"), makeTab("c")];

const mounted: HTMLElement[] = [];

afterEach(() => {
  for (const el of mounted.splice(0)) el.remove();
});

function setup(overrides: Partial<TabsDeps> = {}) {
  const posts: HostBoundMsg[] = [];
  const order: string[] = [];
  let ownSessionChanged = true;
  const deps: TabsDeps = {
    postMsg: (m) => {
      posts.push(m);
      order.push(m.kind === "tab_switch" ? `switch:${m.sessionId}` : m.kind);
    },
    ui: {
      setInput: vi.fn(),
      setAutoScroll: vi.fn(),
      autoScroll: true,
    } as unknown as AgentInterface,
    getScrollContainer: () => null,
    getInputTextarea: () => null,
    captureViewToggles: () => ({
      systemPromptExpanded: false,
      todolistStepsExpanded: false,
      simpleMode: false,
    }),
    applyViewToggles: () => {},
    getDefaultDraft: () => "",
    reprefixDraft: (d) => d,
    consumeDisplayedSessionChanged: () => ownSessionChanged,
    surfaceKind: "sidebar",
    whenRendered: () => Promise.resolve(),
    ...overrides,
  };
  const tabs = new TabsController(deps);
  const save = tabs.saveTabState.bind(tabs);
  vi.spyOn(tabs, "saveTabState").mockImplementation((id: string) => {
    order.push(`save:${id}`);
    save(id);
  });
  document.body.appendChild(tabs.el);
  mounted.push(tabs.el);
  const picker = tabs.picker!;
  const trigger = tabs.el.querySelector(".tab-picker") as HTMLElement;
  const taken: boolean[] = [];
  const keyAt = (target: EventTarget, key: string, init: KeyboardEventInit = {}): boolean => {
    const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    let result = false;
    const listener = (e: Event) => {
      result = picker.handleKey(e as KeyboardEvent);
    };
    document.addEventListener("keydown", listener, true);
    target.dispatchEvent(ev);
    document.removeEventListener("keydown", listener, true);
    taken.push(result);
    return result;
  };
  return {
    tabs,
    picker,
    trigger,
    posts,
    order,
    switches: () => posts.filter((m) => m.kind === "tab_switch"),
    rows: () => [...picker.list.querySelectorAll<HTMLElement>(".tab-picker-option")],
    highlighted: () =>
      picker.list.querySelector<HTMLElement>(".tab-picker-option.highlighted")?.dataset.tabId,
    key: (key: string, init: KeyboardEventInit = {}) => keyAt(trigger, key, init),
    keyAt,
    setOwnSessionChanged: (v: boolean) => {
      ownSessionChanged = v;
    },
  };
}

describe("the drop-down trigger at the right end of the sidebar's tab strip", () => {
  it("is one focusable combobox that shows only a caret icon, and stays the same element across redraws", () => {
    const { tabs, trigger } = setup();
    tabs.handleTabs(ABC, "a");
    expect(tabs.el.querySelectorAll(".tab-picker")).toHaveLength(1);
    expect(trigger.textContent).toBe("");
    expect(trigger.children).toHaveLength(1);
    expect(trigger.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(trigger.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(trigger.title).toBe("Switch session tab");
    expect(trigger.getAttribute("role")).toBe("combobox");
    expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-label")).toBe("Switch session tab");
    expect(trigger.tabIndex).toBe(0);
    expect(trigger.tagName).toBe("DIV");

    tabs.handleTabs(ABC, "b");
    expect(tabs.el.querySelector(".tab-picker")).toBe(trigger);
    expect(trigger.textContent).toBe("");
    expect(trigger.title).toBe("Switch session tab");
  });

  it("sits after the scrolling part of the strip, which holds only the tabs, and after the new-session button", () => {
    const { tabs, trigger, picker } = setup();
    tabs.handleTabs(ABC, "a");
    const scroller = tabs.el.querySelector(".tab-scroller")!;
    const plus = tabs.el.querySelector(".tab-new");
    expect([...tabs.el.children]).toEqual([scroller, plus, trigger, picker.list]);
    expect(scroller.querySelectorAll(".tab-item")).toHaveLength(3);
    expect(scroller.children).toHaveLength(3);
  });

  it("is hidden with zero tabs, closing an open list, and shown again when tabs come back", () => {
    const { tabs, trigger, picker } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    expect(picker.isOpen).toBe(true);
    tabs.handleTabs([], "");
    expect(trigger.style.display).toBe("none");
    expect(picker.isOpen).toBe(false);
    expect(picker.list.style.display).toBe("none");
    tabs.handleTabs(ABC, "a");
    expect(trigger.style.display).toBe("");
  });
});

describe("the new-session button between the scrolling tabs and the trigger", () => {
  it("is a button outside the scroller, named New session, and stays the same element across redraws", () => {
    const { tabs, trigger, picker } = setup();
    tabs.handleTabs(ABC, "a");
    const scroller = tabs.el.querySelector(".tab-scroller")!;
    const plus = tabs.el.querySelector(".tab-new") as HTMLButtonElement;
    expect([...tabs.el.children]).toEqual([scroller, plus, trigger, picker.list]);
    expect(scroller.querySelector(".tab-new")).toBeNull();
    expect(plus.tagName).toBe("BUTTON");
    expect(plus.type).toBe("button");
    expect(plus.textContent).toBe("");
    expect(plus.children).toHaveLength(1);
    expect(plus.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(plus.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    expect(plus.title).toBe("New session");
    expect(plus.getAttribute("aria-label")).toBe("New session");

    tabs.handleTabs(ABC, "b");
    tabs.handleTabs([...ABC, makeTab("d")], "d");
    expect(tabs.el.querySelector(".tab-new")).toBe(plus);
    expect(tabs.el.querySelectorAll(".tab-new")).toHaveLength(1);
  });

  it("posts new_session once per click", () => {
    const { tabs, posts } = setup();
    tabs.handleTabs(ABC, "a");
    (tabs.el.querySelector(".tab-new") as HTMLElement).click();
    expect(posts.filter((m) => m.kind === "new_session")).toEqual([{ kind: "new_session" }]);
  });

  it("stays shown with zero tabs while the trigger is hidden", () => {
    const { tabs, trigger } = setup();
    tabs.handleTabs(ABC, "a");
    const plus = tabs.el.querySelector(".tab-new") as HTMLElement;
    tabs.handleTabs([], "");
    expect(tabs.el.querySelector(".tab-new")).toBe(plus);
    expect(plus.style.display).toBe("");
    expect(trigger.style.display).toBe("none");
  });
});

describe("opening and closing the drop-down list", () => {
  it("opens on a click of the trigger, closes on the next click, and points the trigger at the list", () => {
    const { tabs, trigger, picker } = setup();
    tabs.handleTabs(ABC, "a");
    expect(picker.list.style.display).toBe("none");
    expect(picker.list.getAttribute("role")).toBe("listbox");
    expect(trigger.getAttribute("aria-controls")).toBe(picker.list.id);

    trigger.click();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(picker.list.style.display).toBe("block");
    expect(document.activeElement).toBe(trigger);

    trigger.click();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(picker.list.style.display).toBe("none");
    expect(trigger.hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("closes when the trigger loses the focus, and a row's mousedown does not take the focus", () => {
    const { tabs, trigger, picker, rows } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    rows()[1]!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(picker.isOpen).toBe(true);

    const input = document.createElement("input");
    document.body.appendChild(input);
    mounted.push(input);
    input.focus();
    expect(picker.isOpen).toBe(false);
  });
});

describe("the rows of the drop-down list", () => {
  const display = (name: string): WorktreeDisplay => ({
    name,
    root: `/w/${name}`,
    redirects: 0,
    stopped: false,
  });

  it("follows the tab order with the dot, the name and the worktree name, and marks only the active tab", () => {
    const { tabs, trigger, rows } = setup();
    tabs.handleTabs(ABC, "b", { "s-a": "question" }, { "s-c": display("wt") });
    trigger.click();
    const [a, b, c] = rows();
    expect(rows().map((r) => r.querySelector(".tab-picker-name")?.textContent)).toEqual([
      "A",
      "B",
      "C",
    ]);
    expect(rows().map((r) => r.getAttribute("role"))).toEqual(["option", "option", "option"]);
    expect(rows().map((r) => r.querySelector(".tab-picker-check")?.textContent)).toEqual([
      "",
      "✓",
      "",
    ]);
    expect(rows().map((r) => r.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);

    const dot = a!.querySelector<HTMLElement>(".tab-status")!;
    const stripDot = tabs.el.querySelector<HTMLElement>(".tab-item .tab-status")!;
    expect(dot.textContent).toBe("●");
    expect(dot.style.color).toBe(stripDot.style.color);
    expect(dot.getAttribute("aria-label")).toBe("Waiting for your answer");
    expect(b!.querySelector(".tab-status")).toBeNull();

    expect(c!.querySelector(".tab-worktree")?.textContent).toBe(" wt");
    expect(a!.querySelector(".tab-worktree")).toBeNull();

    expect(new Set(rows().map((r) => r.id)).size).toBe(3);
  });

  it("leaves the number of .tab-item elements in the strip equal to the number of tabs while it is open", () => {
    const { tabs, trigger, rows } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    expect(rows()).toHaveLength(3);
    expect(tabs.el.querySelectorAll(".tab-item")).toHaveLength(3);
  });

  it("has no rows while it is closed", () => {
    const { tabs, trigger, rows } = setup();
    tabs.handleTabs(ABC, "a");
    expect(rows()).toHaveLength(0);
    trigger.click();
    trigger.click();
    expect(rows()).toHaveLength(0);
  });
});

describe("keys on the closed trigger", () => {
  for (const [name, key, init] of [
    ["ArrowDown", "ArrowDown", {}],
    ["ArrowUp", "ArrowUp", {}],
    ["Enter", "Enter", {}],
    ["Space", " ", {}],
  ] as const) {
    it(`${name} opens the list with the active tab highlighted and switches nothing`, () => {
      const { tabs, picker, key: press, highlighted, switches } = setup();
      tabs.handleTabs(ABC, "b");
      expect(press(key, init)).toBe(true);
      expect(picker.isOpen).toBe(true);
      expect(highlighted()).toBe("b");
      expect(switches()).toEqual([]);
    });
  }

  it("leaves Alt+ArrowDown, Alt+ArrowUp, Tab, Ctrl+Home, a modified arrow and a key aimed elsewhere alone", () => {
    const { tabs, picker, key, keyAt } = setup();
    tabs.handleTabs(ABC, "a");
    expect(key("ArrowDown", { altKey: true })).toBe(false);
    expect(key("ArrowUp", { altKey: true })).toBe(false);
    expect(key("Tab")).toBe(false);
    expect(key("Home", { ctrlKey: true })).toBe(false);
    expect(key("ArrowDown", { shiftKey: true })).toBe(false);
    expect(keyAt(document.body, "ArrowDown")).toBe(false);
    expect(picker.isOpen).toBe(false);
  });

  it("control: opening, ArrowDown and Enter does send tab_switch", () => {
    const { tabs, key, switches } = setup();
    tabs.handleTabs(ABC, "a");
    key("ArrowDown");
    key("ArrowDown");
    key("Enter");
    expect(switches()).toEqual([{ kind: "tab_switch", sessionId: "s-b", sessionPath: "/p/b" }]);
  });
});

describe("keys on the open list", () => {
  it("moves the highlight one row with the arrows, stops at both ends, and jumps with Home and End", () => {
    const { tabs, trigger, key, highlighted, rows } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    expect(highlighted()).toBe("a");
    expect(key("ArrowUp")).toBe(true);
    expect(highlighted()).toBe("a");
    key("ArrowDown");
    expect(highlighted()).toBe("b");
    expect(trigger.getAttribute("aria-activedescendant")).toBe(rows()[1]!.id);
    key("ArrowDown");
    key("ArrowDown");
    expect(highlighted()).toBe("c");
    key("Home");
    expect(highlighted()).toBe("a");
    key("End");
    expect(highlighted()).toBe("c");
    expect(trigger.getAttribute("aria-activedescendant")).toBe(rows()[2]!.id);
  });

  for (const [name, k] of [
    ["Enter", "Enter"],
    ["Space", " "],
  ] as const) {
    it(`${name} saves under this face's own tab, then sends one tab_switch to the highlighted tab and closes`, () => {
      const { tabs, trigger, picker, key, order, switches, setOwnSessionChanged } = setup();
      tabs.handleTabs(ABC, "a");
      setOwnSessionChanged(false);
      tabs.handleTabs(ABC, "c");
      trigger.click();
      key("ArrowUp");
      order.length = 0;
      expect(key(k)).toBe(true);
      expect(order).toEqual(["save:a", "switch:s-b"]);
      expect(switches()).toHaveLength(1);
      expect(picker.isOpen).toBe(false);
    });
  }

  it("closes without sending anything when Enter is pressed on the active tab's row", () => {
    const { tabs, trigger, picker, key, posts } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    key("Enter");
    expect(posts).toEqual([]);
    expect(picker.isOpen).toBe(false);
  });

  it("Escape closes without sending anything", () => {
    const { tabs, trigger, picker, key, posts } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    key("ArrowDown");
    expect(key("Escape")).toBe(true);
    expect(posts).toEqual([]);
    expect(picker.isOpen).toBe(false);
  });

  it("leaves Alt+ArrowUp, Alt+ArrowDown and Tab alone, staying open with the highlight in place", () => {
    const { tabs, trigger, picker, key, highlighted, posts } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    key("ArrowDown");
    expect(highlighted()).toBe("b");
    expect(key("ArrowUp", { altKey: true })).toBe(false);
    expect(key("ArrowDown", { altKey: true })).toBe(false);
    expect(key("Tab")).toBe(false);
    expect(picker.isOpen).toBe(true);
    expect(highlighted()).toBe("b");
    expect(posts).toEqual([]);
  });

  it("ignores keys during an IME composition", () => {
    const { tabs, trigger, picker, key, highlighted } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    expect(key("ArrowDown", { isComposing: true })).toBe(false);
    expect(key("Process")).toBe(false);
    expect(highlighted()).toBe("a");
    expect(picker.isOpen).toBe(true);
  });

  it("moves the list's scrollTop to bring the highlighted row into view, and leaves it while that row is visible", () => {
    const ROW = 24;
    const many = Array.from({ length: 10 }, (_, i) => makeTab(`t${i}`));
    const indexOf = (el: HTMLElement) => many.findIndex((t) => t.tabId === el.dataset.tabId);
    const isRow = (el: HTMLElement) => el.classList.contains("tab-picker-option");
    const offsetTop = vi
      .spyOn(HTMLElement.prototype, "offsetTop", "get")
      .mockImplementation(function (this: HTMLElement) {
        return isRow(this) ? indexOf(this) * ROW : 0;
      });
    const offsetHeight = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return isRow(this) ? ROW : 0;
      });
    try {
      const { tabs, trigger, picker, key, highlighted } = setup();
      Object.defineProperty(picker.list, "clientHeight", { configurable: true, value: 3 * ROW });
      tabs.handleTabs(many, "t0");
      trigger.click();
      expect(picker.list.scrollTop).toBe(0);
      key("ArrowDown");
      key("ArrowDown");
      expect(highlighted()).toBe("t2");
      expect(picker.list.scrollTop).toBe(0);
      key("ArrowDown");
      expect(highlighted()).toBe("t3");
      expect(picker.list.scrollTop).toBe(1 * ROW);
      key("End");
      expect(highlighted()).toBe("t9");
      expect(picker.list.scrollTop).toBe(7 * ROW);
      key("ArrowUp");
      key("ArrowUp");
      expect(highlighted()).toBe("t7");
      expect(picker.list.scrollTop).toBe(7 * ROW);
      key("ArrowUp");
      expect(highlighted()).toBe("t6");
      expect(picker.list.scrollTop).toBe(6 * ROW);
      key("Home");
      expect(picker.list.scrollTop).toBe(0);
    } finally {
      offsetTop.mockRestore();
      offsetHeight.mockRestore();
    }
  });
});

describe("the mouse on the open list", () => {
  it("sends one tab_switch for a click on a row and closes", () => {
    const { tabs, trigger, picker, rows, switches } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    rows()[2]!.click();
    expect(switches()).toEqual([{ kind: "tab_switch", sessionId: "s-c", sessionPath: "/p/c" }]);
    expect(picker.isOpen).toBe(false);
  });

  it("moves the highlight to the row the mouse enters", () => {
    const { tabs, trigger, rows, highlighted } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    rows()[1]!.dispatchEvent(new MouseEvent("mouseenter"));
    expect(highlighted()).toBe("b");
  });
});

describe("updates that arrive while the list is open", () => {
  it("keeps the list open with the highlight on the same tab when tabs arrive", () => {
    const { tabs, trigger, picker, key, highlighted, setOwnSessionChanged } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    key("ArrowDown");
    setOwnSessionChanged(false);
    tabs.handleTabs([makeTab("d"), ...ABC], "a");
    expect(picker.isOpen).toBe(true);
    expect(highlighted()).toBe("b");
  });

  it("moves the highlight to the active tab's row when the highlighted tab is gone", () => {
    const { tabs, trigger, key, highlighted, setOwnSessionChanged } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    key("ArrowDown");
    setOwnSessionChanged(false);
    tabs.handleTabs([makeTab("a"), makeTab("c")], "c");
    expect(highlighted()).toBe("c");
  });

  it("control: a tabs message that keeps the highlighted tab does not move the highlight to the active tab", () => {
    const { tabs, trigger, key, highlighted, setOwnSessionChanged } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    key("ArrowDown");
    setOwnSessionChanged(false);
    tabs.handleTabs(ABC, "c");
    expect(highlighted()).toBe("b");
  });

  it("redraws the dots and the worktree names of the rows on session_statuses and session_bindings", () => {
    const { tabs, trigger, picker, rows } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    tabs.handleStatuses({ "s-b": "running" });
    expect(rows()[1]!.querySelector(".tab-status")?.getAttribute("data-status")).toBe("running");
    tabs.handleBindings({ "s-a": { name: "wt", root: "/w/wt", redirects: 0, stopped: false } });
    expect(rows()[0]!.querySelector(".tab-worktree")?.textContent).toBe(" wt");
    expect(rows()[1]!.querySelector(".tab-status")).not.toBeNull();
    expect(picker.isOpen).toBe(true);
  });

  it("closes when the last tab goes away", () => {
    const { tabs, trigger, picker } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    tabs.handleTabs([], "");
    expect(picker.isOpen).toBe(false);
  });
});

describe("closing a tab from the open list", () => {
  const closes = (posts: HostBoundMsg[]) => posts.filter((m) => m.kind === "tab_close");
  const closeButton = (row: HTMLElement) =>
    row.querySelector<HTMLElement>(".tab-picker-close") as HTMLElement;

  it("puts one hidden-from-assistive-tech × on each row and leaves the strip's own close buttons alone", () => {
    const { tabs, trigger, rows } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    for (const row of rows()) {
      const buttons = row.querySelectorAll(".tab-picker-close");
      expect(buttons).toHaveLength(1);
      const button = buttons[0] as HTMLElement;
      expect(button.textContent).toBe("×");
      expect(button.getAttribute("aria-hidden")).toBe("true");
      expect(button.title).toBe("Close tab");
      expect(button.hasAttribute("tabindex")).toBe(false);
    }
    expect(tabs.el.querySelectorAll(".tab-close")).toHaveLength(ABC.length);
  });

  it("sends one tab_close for a click on the ×, switches nothing, and keeps the list open", () => {
    const { tabs, trigger, picker, posts, switches, rows } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    closeButton(rows()[1]!).click();
    expect(closes(posts)).toEqual([{ kind: "tab_close", sessionId: "s-b" }]);
    expect(switches()).toEqual([]);
    expect(picker.isOpen).toBe(true);
  });

  it("control: a click on a row's name sends tab_switch and closes the list", () => {
    const { tabs, trigger, picker, posts, switches, rows } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    (rows()[1]!.querySelector(".tab-picker-name") as HTMLElement).click();
    expect(switches()).toHaveLength(1);
    expect(closes(posts)).toEqual([]);
    expect(picker.isOpen).toBe(false);
  });

  it("does not take the focus from the trigger on a mousedown on the ×", () => {
    const { tabs, trigger, rows } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    closeButton(rows()[1]!).dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it("sends tab_close for the highlighted row on Delete, takes the key, and keeps the list open", () => {
    const { tabs, trigger, picker, posts, key } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    key("ArrowDown");
    expect(key("Delete")).toBe(true);
    expect(closes(posts)).toEqual([{ kind: "tab_close", sessionId: "s-b" }]);
    expect(picker.isOpen).toBe(true);
  });

  it("leaves Delete alone on the closed trigger, with Shift, and during an IME composition", () => {
    const { tabs, trigger, posts, key } = setup();
    tabs.handleTabs(ABC, "a");
    expect(key("Delete")).toBe(false);
    trigger.click();
    expect(key("Delete", { shiftKey: true })).toBe(false);
    expect(key("Delete", { isComposing: true })).toBe(false);
    expect(closes(posts)).toEqual([]);
  });

  for (const how of ["×", "Delete"] as const) {
    const close = (s: ReturnType<typeof setup>, at: number) => {
      if (how === "×") {
        s.rows()[at]!.dispatchEvent(new MouseEvent("mouseenter"));
        closeButton(s.rows()[at]!).click();
      } else {
        s.key("Home");
        for (let i = 0; i < at; i++) s.key("ArrowDown");
        s.key("Delete");
      }
    };

    it(`${how}: moves the highlight to the next row once the closed tab is gone`, () => {
      const s = setup();
      s.tabs.handleTabs(ABC, "a");
      s.trigger.click();
      close(s, 1);
      s.setOwnSessionChanged(false);
      s.tabs.handleTabs([makeTab("a"), makeTab("c")], "a");
      expect(s.highlighted()).toBe("c");
    });

    it(`${how}: moves the highlight to the previous row when the last row was closed`, () => {
      const s = setup();
      s.tabs.handleTabs(ABC, "a");
      s.trigger.click();
      close(s, 2);
      s.setOwnSessionChanged(false);
      s.tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
      expect(s.highlighted()).toBe("b");
    });

    it(`${how}: keeps the highlight on the closing tab while a tabs message still holds it`, () => {
      const s = setup();
      s.tabs.handleTabs(ABC, "a");
      s.trigger.click();
      close(s, 1);
      s.setOwnSessionChanged(false);
      s.tabs.handleTabs(ABC, "a");
      expect(s.highlighted()).toBe("b");
    });
  }

  it("control: a tab that went away without being closed from the list moves the highlight to the active tab", () => {
    const { tabs, trigger, key, highlighted, setOwnSessionChanged } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    key("ArrowDown");
    setOwnSessionChanged(false);
    tabs.handleTabs([makeTab("a"), makeTab("c")], "a");
    expect(highlighted()).toBe("a");
  });

  it("forgets a close when the list is closed and opened again", () => {
    const { tabs, trigger, picker, key, highlighted, setOwnSessionChanged } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    key("ArrowDown");
    key("Delete");
    picker.close();
    trigger.click();
    key("ArrowDown");
    expect(highlighted()).toBe("b");
    setOwnSessionChanged(false);
    tabs.handleTabs([makeTab("a"), makeTab("c")], "a");
    expect(highlighted()).toBe("a");
  });

  it("sends nothing for a tab the strip no longer knows", () => {
    const { tabs, trigger, posts, rows } = setup();
    tabs.handleTabs(ABC, "a");
    trigger.click();
    const stale = closeButton(rows()[1]!);
    (tabs as unknown as { lastTabs: TabInfo[] }).lastTabs = [makeTab("a"), makeTab("c")];
    stale.click();
    expect(closes(posts)).toEqual([]);
  });
});

describe("the height of the open list", () => {
  const withHeight = (innerHeight: number, stripBottom: number): string => {
    const { tabs, trigger, picker } = setup();
    const saved = Object.getOwnPropertyDescriptor(window, "innerHeight");
    Object.defineProperty(window, "innerHeight", { configurable: true, value: innerHeight });
    tabs.el.getBoundingClientRect = () => ({ bottom: stripBottom }) as DOMRect;
    try {
      tabs.handleTabs(ABC, "a");
      trigger.click();
      return picker.list.style.maxHeight;
    } finally {
      if (saved) Object.defineProperty(window, "innerHeight", saved);
      else Reflect.deleteProperty(window, "innerHeight");
    }
  };

  it("is at most 320 px", () => {
    expect(withHeight(800, 30)).toBe("320px");
  });

  it("ends 8 px above the bottom of the webview when that is less than 320 px", () => {
    expect(withHeight(200, 30)).toBe("162px");
  });

  it("is at least 72 px", () => {
    expect(withHeight(90, 30)).toBe("72px");
  });
});
