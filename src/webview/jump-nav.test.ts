// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findUserTarget, JumpNav, jumpKeyAction, type JumpAction } from "./jump-nav.ts";
import { messageItems } from "./scroll-anchor.ts";

const flushRaf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

function stubRect(el: Element, top: number, height = 250): void {
  el.getBoundingClientRect = () =>
    ({ top, bottom: top + height, left: 0, right: 0, width: 0, height }) as DOMRect;
}

function stubSize(el: HTMLElement, scrollHeight: number, clientHeight: number): void {
  Object.defineProperty(el, "scrollHeight", { value: scrollHeight, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: clientHeight, configurable: true });
}

function timeline(tags: string[], tops: number[], refTop = 100) {
  const scroller = document.createElement("div");
  scroller.innerHTML = `<message-list><div>${tags.map((t) => `<${t}></${t}>`).join("")}</div></message-list>`;
  const items = messageItems(scroller);
  stubRect(scroller, refTop, 400);
  items.forEach((el, i) => stubRect(el, tops[i]!));
  return { scroller, items };
}

const FIVE = [
  "user-message",
  "assistant-message",
  "user-message",
  "assistant-message",
  "user-message",
];
const FIVE_TOPS = [-300, -150, 40, 250, 500];

interface HarnessOptions {
  tags?: string[];
  tops?: number[];
  refTop?: number;
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
  autoScroll?: boolean;
  noContainer?: boolean;
  skipRefresh?: boolean;
}

function harness(opts: HarnessOptions = {}) {
  const { scroller, items } = timeline(opts.tags ?? FIVE, opts.tops ?? FIVE_TOPS, opts.refTop);
  stubSize(scroller, opts.scrollHeight ?? 1000, opts.clientHeight ?? 400);
  const log: string[] = [];
  let scrollTop = opts.scrollTop ?? 300;
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (v: number) => {
      log.push(`scrollTop=${v}`);
      scrollTop = v;
    },
  });
  const ui = {
    autoScroll: opts.autoScroll ?? false,
    setAutoScroll: vi.fn((v: boolean) => {
      log.push(`auto=${v}`);
      ui.autoScroll = v;
    }),
  };
  const cancel = vi.fn(() => {
    log.push("cancel");
  });
  let current: HTMLElement | null = opts.noContainer ? null : scroller;
  const nav = new JumpNav({
    ui,
    getScrollContainer: () => current,
    cancelPendingScrollRestore: cancel,
  });
  if (!opts.skipRefresh) nav.refresh();
  const button = (action: JumpAction) =>
    nav.el.querySelector(`[data-jump="${action}"]`) as HTMLElement;
  return {
    scroller,
    items,
    nav,
    ui,
    log,
    cancel,
    button,
    setContainer: (el: HTMLElement | null) => {
      current = el;
    },
    setScrollTop: (v: number) => {
      scrollTop = v;
    },
    shown: () =>
      [nav.el, ...Array.from(nav.el.querySelectorAll("*"))].some((node) =>
        node.classList.contains("pi-jump-nav--visible"),
      ),
    disabled: (action: JumpAction) => button(action).getAttribute("aria-disabled") === "true",
  };
}

describe("findUserTarget", () => {
  it("returns the user message that straddles the top edge for previous and the next user message after it", () => {
    const { scroller, items } = timeline(FIVE, FIVE_TOPS);
    expect(findUserTarget(scroller, "prev")).toBe(items[2]);
    expect(findUserTarget(scroller, "next")).toBe(items[4]);
  });

  it("treats a user message sitting on the top edge as already reached", () => {
    const edge = timeline(
      ["user-message", "assistant-message", "user-message", "assistant-message", "user-message"],
      [-200, 0, 102, 300, 500],
    );
    expect(findUserTarget(edge.scroller, "prev")).toBe(edge.items[0]);
    expect(findUserTarget(edge.scroller, "next")).toBe(edge.items[4]);

    const exact = timeline(["user-message", "user-message", "user-message"], [-200, 100, 400]);
    expect(findUserTarget(exact.scroller, "prev")).toBe(exact.items[0]);
    expect(findUserTarget(exact.scroller, "next")).toBe(exact.items[2]);
  });

  it("returns nothing when there is no user message in that direction", () => {
    const only = timeline(
      ["assistant-message", "user-message", "assistant-message"],
      [-100, 100, 300],
    );
    expect(findUserTarget(only.scroller, "prev")).toBeUndefined();
    expect(findUserTarget(only.scroller, "next")).toBeUndefined();
  });

  it("does not count items that are not user messages, and counts the same layout once they are", () => {
    const custom = timeline(["div", "div", "div"], [-300, 40, 500]);
    expect(findUserTarget(custom.scroller, "prev")).toBeUndefined();
    expect(findUserTarget(custom.scroller, "next")).toBeUndefined();

    const real = timeline(["user-message", "user-message", "user-message"], [-300, 40, 500]);
    expect(findUserTarget(real.scroller, "prev")).toBe(real.items[1]);
    expect(findUserTarget(real.scroller, "next")).toBe(real.items[2]);
  });

  it("agrees with a linear scan over 200 random timelines", () => {
    let seed = 12345;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    let compared = 0;
    for (let n = 0; n < 200; n++) {
      const count = 1 + Math.floor(rand() * 12);
      const tags: string[] = [];
      const tops: number[] = [];
      let top = -400 + Math.floor(rand() * 200);
      for (let i = 0; i < count; i++) {
        tags.push(rand() < 0.5 ? "user-message" : rand() < 0.5 ? "assistant-message" : "div");
        tops.push(top);
        top += 20 + Math.floor(rand() * 200);
      }
      const refTop = Math.floor(rand() * 300) - 100;
      const { scroller, items } = timeline(tags, tops, refTop);
      const users = items.filter((el) => el.tagName === "USER-MESSAGE");
      const topOf = (el: HTMLElement) => el.getBoundingClientRect().top;
      const prev = users.filter((el) => topOf(el) < refTop - 4).pop();
      const next = users.find((el) => topOf(el) > refTop + 4);
      expect(findUserTarget(scroller, "prev")).toBe(prev);
      expect(findUserTarget(scroller, "next")).toBe(next);
      compared++;
    }
    expect(compared).toBe(200);
  });
});

describe("JumpNav actions", () => {
  const cases: Array<[JumpAction, boolean, string[]]> = [
    ["first", true, ["cancel", "auto=false", "scrollTop=0"]],
    ["latest", false, ["cancel", "auto=true", "scrollTop=1000"]],
    ["prevUser", true, ["cancel", "auto=false", "scrollTop=240"]],
    ["nextUser", true, ["cancel", "auto=false", "scrollTop=700"]],
  ];

  it.each(cases)(
    "%s cancels the pending restore, then sets auto-scroll, then assigns the scroll position, once each",
    (action, autoBefore, expected) => {
      const h = harness({ autoScroll: autoBefore });
      h.log.length = 0;
      h.nav.run(action);
      expect(h.log).toEqual(expected);
      expect(h.cancel).toHaveBeenCalledTimes(1);
      expect(h.ui.setAutoScroll).toHaveBeenCalledTimes(1);
    },
  );

  it("does nothing without a scroll container and acts again once one is returned", () => {
    const h = harness();
    h.setContainer(null);
    for (const action of ["first", "prevUser", "nextUser", "latest"] as const) h.nav.run(action);
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.ui.setAutoScroll).not.toHaveBeenCalled();
    expect(h.log).toEqual([]);

    h.setContainer(h.scroller);
    h.nav.run("first");
    expect(h.cancel).toHaveBeenCalledTimes(1);
    expect(h.ui.setAutoScroll).toHaveBeenCalledWith(false);
  });

  it("ignores a press on a button that is marked unavailable and acts on it once it is available", () => {
    const h = harness({ scrollTop: 0 });
    expect(h.button("first").getAttribute("aria-disabled")).toBe("true");
    h.button("first").click();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.log).toEqual([]);

    h.setScrollTop(300);
    h.nav.refresh();
    expect(h.button("first").getAttribute("aria-disabled")).toBeNull();
    h.button("first").click();
    expect(h.log).toEqual(["cancel", "auto=false", "scrollTop=0"]);
  });

  it("runs the action of the button that was pressed", () => {
    const h = harness({ autoScroll: false });
    h.log.length = 0;
    h.button("latest").click();
    expect(h.log).toEqual(["cancel", "auto=true", "scrollTop=1000"]);
  });
});

describe("JumpNav placement and labels", () => {
  it("stays out of the scroll container and is itself a horizontal toolbar", () => {
    const h = harness();
    expect(h.scroller.contains(h.nav.el), "the element is not inside the scroll container").toBe(
      false,
    );
    expect(messageItems(h.scroller)).toHaveLength(5);

    h.scroller.append(document.createElement("div"));
    h.nav.refresh();
    expect(h.scroller.contains(h.nav.el), "still outside after a refresh").toBe(false);
    expect(h.nav.el.getAttribute("role")).toBe("toolbar");
    expect(h.nav.el.hasAttribute("aria-orientation")).toBe(false);
  });

  it("holds four labelled buttons directly, with no text nodes", () => {
    const h = harness();
    const buttons = Array.from(h.nav.el.children) as HTMLButtonElement[];
    expect(buttons, "the toolbar element holds the four buttons directly").toHaveLength(4);
    expect(buttons.every((b) => b.tagName === "BUTTON")).toBe(true);
    expect(buttons.map((b) => b.getAttribute("data-jump"))).toEqual([
      "first",
      "prevUser",
      "nextUser",
      "latest",
    ]);
    expect(buttons.map((b) => b.getAttribute("aria-keyshortcuts"))).toEqual([
      "Control+Home",
      "Alt+ArrowUp",
      "Alt+ArrowDown",
      "Control+End",
    ]);
    const shown = ["Ctrl+Home", "Alt+↑", "Alt+↓", "Ctrl+End"];
    buttons.forEach((b, i) => {
      expect(b.type).toBe("button");
      expect(b.getAttribute("aria-label")).toBeTruthy();
      expect(b.title).toContain(shown[i]!);
    });
    expect(h.nav.el.textContent).toBe("");
    const drawn = new Set<string>();
    buttons.forEach((b) => {
      const icons = b.querySelectorAll("svg");
      expect(icons).toHaveLength(1);
      expect(icons[0]!.getAttribute("aria-hidden")).toBe("true");
      drawn.add(icons[0]!.innerHTML);
    });
    expect(drawn.size).toBe(4);
    expect(h.nav.el.matches(".max-w-3xl, .mx-auto, .overflow-y-auto")).toBe(false);
    expect(h.nav.el.querySelector(".max-w-3xl, .mx-auto, .overflow-y-auto")).toBeNull();
  });
});

describe("JumpNav display", () => {
  it("never adds a visibility class, and re-measures the first button on a scroll event", async () => {
    const states: HarnessOptions[] = [
      { scrollTop: 540, autoScroll: true },
      { scrollTop: 595, autoScroll: true },
      { scrollTop: 595, autoScroll: false },
      { scrollTop: 0, autoScroll: true },
      { scrollHeight: 400, clientHeight: 400, scrollTop: 0, autoScroll: false },
    ];
    for (const state of states) {
      const h = harness(state);
      const before = h.nav.el.className;
      const label = JSON.stringify(state);
      expect(h.shown(), `no visibility class for ${label}`).toBe(false);
      h.scroller.dispatchEvent(new MouseEvent("mouseenter"));
      await flushRaf();
      expect(h.shown(), `still none after the pointer enters, ${label}`).toBe(false);
      expect(h.nav.el.className, `the class list is unchanged for ${label}`).toBe(before);
    }

    const h = harness({ scrollTop: 0 });
    expect(h.disabled("first"), "first is unavailable at the top").toBe(true);
    h.setScrollTop(300);
    h.scroller.dispatchEvent(new Event("scroll"));
    await flushRaf();
    expect(h.disabled("first"), "a scroll event makes first available").toBe(false);
    h.setScrollTop(0);
    h.scroller.dispatchEvent(new Event("scroll"));
    await flushRaf();
    expect(h.disabled("first"), "a scroll event makes first unavailable again").toBe(true);
  });
});

describe("JumpNav without a scroll container", () => {
  const actions = ["first", "prevUser", "nextUser", "latest"] as const;

  it("marks all four buttons unavailable until a scroll container is returned, and again once it is gone", () => {
    const h = harness({ noContainer: true, skipRefresh: true });
    for (const action of actions) {
      expect(h.disabled(action), `${action} is unavailable right after construction`).toBe(true);
    }
    h.nav.refresh();
    for (const action of actions) {
      expect(
        h.disabled(action),
        `${action} is unavailable after a refresh without a container`,
      ).toBe(true);
    }

    h.setContainer(h.scroller);
    h.nav.refresh();
    expect(h.disabled("first"), "first is available at scrollTop 300").toBe(false);

    h.setContainer(null);
    h.nav.refresh();
    for (const action of actions) {
      expect(h.disabled(action), `${action} is unavailable again once the container is gone`).toBe(
        true,
      );
    }
  });
});

interface RecordedObserver {
  callback: ResizeObserverCallback;
  targets: Set<Element>;
}

const recorded: RecordedObserver[] = [];

class RecordingResizeObserver {
  private readonly entry: RecordedObserver;
  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback, targets: new Set() };
    recorded.push(this.entry);
  }
  observe(target: Element): void {
    this.entry.targets.add(target);
  }
  unobserve(target: Element): void {
    this.entry.targets.delete(target);
  }
  disconnect(): void {
    this.entry.targets.clear();
  }
}

describe("JumpNav resize observation", () => {
  beforeEach(() => {
    recorded.length = 0;
    vi.stubGlobal("ResizeObserver", RecordingResizeObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const watched = (el: Element) => recorded.some((o) => o.targets.has(el));

  it("watches the scroll container and the message list, and both again once the list is replaced", () => {
    const h = harness();
    expect(watched(h.scroller.querySelector("message-list")!), "the message list is watched").toBe(
      true,
    );
    expect(watched(h.scroller), "the scroll container itself is watched").toBe(true);

    const list = document.createElement("message-list");
    list.innerHTML = "<div></div>";
    h.scroller.querySelector("message-list")!.replaceWith(list);
    h.nav.refresh();
    expect(watched(list), "the new message list is watched").toBe(true);
    expect(
      watched(h.scroller),
      "the scroll container is watched again after the list changed",
    ).toBe(true);
  });

  it("re-measures when the observer fires without a scroll event", async () => {
    const h = harness({ scrollTop: 600, autoScroll: true });
    expect(h.disabled("latest"), "latest is unavailable at the end while following").toBe(true);

    stubSize(h.scroller, 1000, 300);
    await flushRaf();
    expect(h.disabled("latest"), "nothing re-measures before the observer fires").toBe(true);

    expect(recorded.length, "an observer was created").toBeGreaterThan(0);
    for (const o of recorded) o.callback([], {} as ResizeObserver);
    await flushRaf();
    expect(h.disabled("latest"), "the observer callback makes latest available").toBe(false);
  });
});

describe("JumpNav availability", () => {
  it("disables the first button only at the top", () => {
    expect(harness({ scrollTop: 0 }).disabled("first")).toBe(true);
    expect(harness({ scrollTop: 300 }).disabled("first")).toBe(false);
  });

  it("disables the previous button when no user message is above the top edge", () => {
    const none = harness({
      tags: ["assistant-message", "user-message"],
      tops: [-100, 200],
    });
    expect(none.disabled("prevUser")).toBe(true);
    expect(harness().disabled("prevUser")).toBe(false);
  });

  it("disables the next button with no user message below the top edge or at the end", () => {
    const noneBelow = harness({
      tags: ["user-message", "assistant-message"],
      tops: [-200, 50],
    });
    expect(noneBelow.disabled("nextUser")).toBe(true);

    const atEnd = harness({ scrollTop: 600 });
    expect(atEnd.disabled("nextUser")).toBe(true);

    expect(harness({ scrollTop: 300 }).disabled("nextUser")).toBe(false);
  });

  it("disables the latest button only at the end while following", () => {
    expect(harness({ scrollTop: 600, autoScroll: true }).disabled("latest")).toBe(true);
    expect(harness({ scrollTop: 600, autoScroll: false }).disabled("latest")).toBe(false);
    expect(harness({ scrollTop: 300, autoScroll: true }).disabled("latest")).toBe(false);
  });
});

function key(
  k: string,
  mods: Partial<
    Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "isComposing", boolean>
  > = {},
) {
  return {
    key: k,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    isComposing: false,
    ...mods,
  };
}

describe("jumpKeyAction", () => {
  it("maps the four keys to the four actions when focus is on the page", () => {
    expect(jumpKeyAction(key("Home", { ctrlKey: true }), document.body, [])).toBe("first");
    expect(jumpKeyAction(key("End", { ctrlKey: true }), document.body, [])).toBe("latest");
    expect(jumpKeyAction(key("ArrowUp", { altKey: true }), document.body, [])).toBe("prevUser");
    expect(jumpKeyAction(key("ArrowDown", { altKey: true }), document.body, [])).toBe("nextUser");
    expect(jumpKeyAction(key("End", { ctrlKey: true }), document.documentElement, [])).toBe(
      "latest",
    );
  });

  it("returns nothing for editable targets", () => {
    const region = document.createElement("div");
    region.innerHTML =
      '<textarea></textarea><input><select></select><div contenteditable="true"><span id="inner"></span></div><div contenteditable=""></div><button></button>';
    document.body.append(region);
    const pick = (selector: string) => region.querySelector(selector)!;
    for (const selector of ["textarea", "input", "select", "#inner", '[contenteditable=""]']) {
      expect(
        jumpKeyAction(key("End", { ctrlKey: true }), pick(selector), [region]),
      ).toBeUndefined();
      expect(
        jumpKeyAction(key("ArrowDown", { altKey: true }), pick(selector), [region]),
      ).toBeUndefined();
    }
    expect(jumpKeyAction(key("End", { ctrlKey: true }), pick("button"), [region])).toBe("latest");
    region.remove();
  });

  it("returns nothing while composing and for other modifier combinations or bare keys", () => {
    expect(
      jumpKeyAction(key("End", { ctrlKey: true, isComposing: true }), document.body, []),
    ).toBeUndefined();
    expect(jumpKeyAction(key("Process", { ctrlKey: true }), document.body, [])).toBeUndefined();
    expect(
      jumpKeyAction(key("End", { ctrlKey: true, shiftKey: true }), document.body, []),
    ).toBeUndefined();
    expect(
      jumpKeyAction(key("ArrowUp", { altKey: true, ctrlKey: true }), document.body, []),
    ).toBeUndefined();
    expect(jumpKeyAction(key("Home", { metaKey: true }), document.body, [])).toBeUndefined();
    expect(
      jumpKeyAction(key("Home", { ctrlKey: true, metaKey: true }), document.body, []),
    ).toBeUndefined();
    expect(
      jumpKeyAction(key("ArrowUp", { altKey: true, shiftKey: true }), document.body, []),
    ).toBeUndefined();
    expect(jumpKeyAction(key("Home"), document.body, [])).toBeUndefined();
    expect(jumpKeyAction(key("ArrowUp"), document.body, [])).toBeUndefined();
    expect(jumpKeyAction(key("End"), document.body, [])).toBeUndefined();
  });

  it("returns nothing outside the allowed regions and an action once the same element is inside one", () => {
    const panel = document.createElement("div");
    panel.innerHTML = "<button></button>";
    const region = document.createElement("div");
    document.body.append(panel, region);
    const button = panel.querySelector("button")!;
    expect(jumpKeyAction(key("End", { ctrlKey: true }), button, [region])).toBeUndefined();

    region.append(button);
    expect(jumpKeyAction(key("End", { ctrlKey: true }), button, [region])).toBe("latest");
    panel.remove();
    region.remove();
  });

  it("ignores targets that are not elements other than the document", () => {
    expect(jumpKeyAction(key("End", { ctrlKey: true }), null, [])).toBeUndefined();
    expect(jumpKeyAction(key("End", { ctrlKey: true }), document, [])).toBe("latest");
  });
});

describe("the stylesheet for an unavailable jump button", () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "webview.css"),
    "utf-8",
  );
  const style = document.createElement("style");
  style.textContent = source;

  beforeEach(() => {
    document.head.appendChild(style);
  });

  afterEach(() => {
    style.remove();
    document.body.innerHTML = "";
  });

  function bar() {
    const nav = document.createElement("div");
    nav.className = "pi-jump-nav";
    const make = (jump: string, unavailable: boolean) => {
      const b = document.createElement("button");
      b.className = "pi-jump-btn";
      b.dataset.jump = jump;
      if (unavailable) b.setAttribute("aria-disabled", "true");
      nav.append(b);
      return b;
    };
    const off = make("first", true);
    const on = make("nextUser", false);
    document.body.append(nav);
    return { nav, off, on };
  }

  it("shows the toolbar and lets it take pointer events without any extra class", () => {
    const { nav } = bar();
    const computed = getComputedStyle(nav);
    expect(computed.display, "the stylesheet applies to the toolbar").toBe("flex");
    expect(["", "1"], `the toolbar is not faded: opacity is '${computed.opacity}'`).toContain(
      computed.opacity,
    );
    expect(computed.pointerEvents, "the toolbar takes pointer events").not.toBe("none");
  });

  it("gives an unavailable button the same opacity as an available one, so its focus ring is not dimmed", () => {
    const { off, on } = bar();
    expect(getComputedStyle(off).opacity).toBe(getComputedStyle(on).opacity);
  });

  it("dims the icon of an unavailable button", () => {
    expect(source).toMatch(/\.pi-jump-btn\[aria-disabled="true"\] svg\s*\{[^}]*opacity:\s*0\.35;/);
  });
});
