// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { TabsController, type TabsDeps, type ViewToggles } from "./tabs.ts";
import type { HostBoundMsg, TabInfo } from "./protocol.ts";
import type { AgentInterface } from "@gigamori/pi-web-ui";

const flushRaf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const settleRestore = async () => {
  await flushRaf();
  await flushRaf();
};

const renames = (posts: HostBoundMsg[]) => posts.filter((m) => m.kind === "tab_rename");

const blur = (input: HTMLElement) => input.dispatchEvent(new FocusEvent("blur"));

function makeTab(tabId: string, sessionId = `s-${tabId}`, name = tabId): TabInfo {
  return { tabId, sessionId, sessionPath: `/p/${tabId}`, name };
}

function setup(overrides: Partial<TabsDeps> = {}) {
  const posts: HostBoundMsg[] = [];
  const textarea = document.createElement("textarea");
  const scrollEl = document.createElement("div");
  let toggles: ViewToggles = {
    systemPromptExpanded: false,
    todolistStepsExpanded: false,
    simpleMode: false,
  };
  const applyViewToggles = vi.fn<(t: ViewToggles | undefined) => void>();
  const uiState = { setInput: vi.fn(), setAutoScroll: vi.fn(), autoScroll: true };
  const ui = uiState as unknown as AgentInterface;
  let ownSessionChanged = true;
  const deps: TabsDeps = {
    postMsg: (m) => posts.push(m),
    ui,
    getScrollContainer: () => scrollEl,
    getInputTextarea: () => textarea,
    captureViewToggles: () => ({ ...toggles }),
    applyViewToggles,
    getDefaultDraft: () => "",
    reprefixDraft: (d) => d,
    consumeDisplayedSessionChanged: () => ownSessionChanged,
    surfaceKind: "sidebar",
    whenRendered: () => Promise.resolve(),
    ...overrides,
  };
  const tabs = new TabsController(deps);
  return {
    tabs,
    posts,
    textarea,
    scrollEl,
    applyViewToggles,
    ui,
    uiState,
    setToggles: (t: ViewToggles) => (toggles = t),
    setOwnSessionChanged: (v: boolean) => {
      ownSessionChanged = v;
    },
  };
}

describe("TabsController.renderTabs (via handleTabs)", () => {
  it("renders each tab plus the always-present + button (even with zero tabs)", () => {
    const { tabs } = setup();
    tabs.handleTabs([], "");
    expect(tabs.el.querySelectorAll(".tab-item").length).toBe(0);
    expect(tabs.el.querySelector(".tab-new")).not.toBeNull();
    expect(tabs.el.style.display).toBe("flex");

    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    expect(tabs.el.querySelectorAll(".tab-item").length).toBe(2);
    expect(tabs.el.querySelector(".tab-item.active")?.getAttribute("data-session-id")).toBe("s-a");
  });

  it("posts new_session / tab_close / tab_switch with correct payloads", () => {
    const { tabs, posts } = setup();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");

    (tabs.el.querySelector(".tab-new") as HTMLElement).click();
    expect(posts.at(-1)).toEqual({ kind: "new_session" });

    (tabs.el.querySelectorAll(".tab-close")[1] as HTMLElement).click();
    expect(posts.at(-1)).toEqual({ kind: "tab_close", sessionId: "s-b" });

    (tabs.el.querySelectorAll(".tab-item")[1] as HTMLElement).click();
    expect(posts.at(-1)).toEqual({ kind: "tab_switch", sessionId: "s-b", sessionPath: "/p/b" });
  });

  it("puts a dot before the name of a tab whose session the statuses name, and none on the others", () => {
    const { tabs } = setup();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a", { "s-b": "question" });

    const [a, b] = [...tabs.el.querySelectorAll(".tab-item")] as HTMLElement[];
    expect(a!.querySelector(".tab-status")).toBeNull();
    const dot = b!.firstElementChild as HTMLElement;
    expect(dot.className).toBe("tab-status");
    expect(dot.textContent).toBe("●");
    expect(dot.getAttribute("role")).toBe("img");
    expect(dot.title).toBe("Waiting for your answer");
    expect(dot.getAttribute("aria-label")).toBe("Waiting for your answer");
    expect(dot.nextElementSibling?.className).toBe("tab-label");

    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    expect(tabs.el.querySelector(".tab-status")).toBeNull();
  });

  it("commits a tab rename via tab_rename on Enter", () => {
    const { tabs, posts } = setup();
    tabs.handleTabs([makeTab("a")], "a");
    const label = tabs.el.querySelector(".tab-label") as HTMLElement;
    label.dispatchEvent(new Event("dblclick", { bubbles: true }));
    const input = tabs.el.querySelector(".tab-rename-input") as HTMLInputElement;
    input.value = "renamed";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(posts.at(-1)).toEqual({ kind: "tab_rename", sessionId: "s-a", name: "renamed" });
    blur(input);
    expect(renames(posts)).toEqual([{ kind: "tab_rename", sessionId: "s-a", name: "renamed" }]);
  });
});

describe("TabsController inline rename input", () => {
  const open = (name?: string) => {
    const ctx = setup();
    ctx.tabs.handleTabs([makeTab("a", "s-a", name ?? "a")], "a");
    const label = ctx.tabs.el.querySelector(".tab-label") as HTMLElement;
    label.dispatchEvent(new Event("dblclick", { bubbles: true }));
    const input = ctx.tabs.el.querySelector(".tab-rename-input") as HTMLInputElement;
    return { ...ctx, input, label };
  };
  const key = (input: HTMLElement, k: string, init: KeyboardEventInit = {}) =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init }));

  it("sends one tab_rename for Enter followed by a blur", () => {
    const { posts, input } = open();
    input.value = "renamed";
    key(input, "Enter");
    blur(input);
    expect(renames(posts)).toHaveLength(1);
  });

  it("sends nothing for Escape followed by a blur, and closes the input", () => {
    const { tabs, posts, input, label } = open();
    input.value = "typed then cancelled";
    key(input, "Escape");
    blur(input);
    expect(renames(posts)).toHaveLength(0);
    expect(tabs.el.contains(input)).toBe(false);
    expect(label.textContent).toBe("a");
  });

  it("sends nothing when a redraw closes the input and a blur follows", () => {
    const { tabs, posts, input } = open();
    input.value = "half typed";
    tabs.handleTabs([makeTab("a")], "a");
    blur(input);
    expect(renames(posts)).toHaveLength(0);
    expect(tabs.el.contains(input)).toBe(false);
  });

  it("sends one tab_rename when the input loses focus without Enter", () => {
    const { posts, input } = open();
    input.value = "clicked away";
    blur(input);
    expect(renames(posts)).toEqual([
      { kind: "tab_rename", sessionId: "s-a", name: "clicked away" },
    ]);
  });

  it("sends nothing for Enter on an unchanged name, and closes the input", () => {
    const { tabs, posts, input } = open("same");
    input.value = "same";
    key(input, "Enter");
    blur(input);
    expect(renames(posts)).toHaveLength(0);
    expect(tabs.el.contains(input)).toBe(false);
  });

  it("ignores Enter while an IME composition is in progress, leaving the input open", () => {
    const { tabs, posts, input } = open();
    input.value = "composing";
    const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true });
    expect(ev.isComposing).toBe(true);
    input.dispatchEvent(ev);
    expect(renames(posts)).toHaveLength(0);
    expect(tabs.el.contains(input)).toBe(true);
  });
});

describe("TabsController W3 / S3 wiring", () => {
  it("invokes onTabsReplaced with the live sessionId set", () => {
    const { tabs } = setup();
    const seen: string[][] = [];
    tabs.onTabsReplaced = (ids) => seen.push(ids);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    expect(seen).toEqual([["s-a", "s-b"]]);
  });

  it("restores view toggles only when the active tab changes", () => {
    const { tabs, applyViewToggles } = setup();
    tabs.handleTabs([makeTab("a")], "a");
    expect(applyViewToggles).not.toHaveBeenCalled();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    expect(applyViewToggles).toHaveBeenCalledTimes(1);
  });
});

describe("TabsController per-tab cache (save / restore / seedDraft, S3 GC)", () => {
  it("saves and restores the input draft for a still-live tab", async () => {
    const { tabs, textarea, ui } = setup();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    textarea.value = "draft-a";
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await flushRaf();
    expect(ui.setInput).toHaveBeenLastCalledWith("draft-a");
  });

  it("drops the cache of a tab that disappears (S3 GC): restore falls back to empty", async () => {
    const { tabs, textarea, ui } = setup();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    textarea.value = "draft-a";
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("b")], "b");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await flushRaf();
    expect(ui.setInput).toHaveBeenLastCalledWith("");
  });

  it("seedDraft carries an injected draft into the active tab and survives restore", async () => {
    const { tabs, ui } = setup();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    tabs.seedDraft("injected-a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await flushRaf();
    expect(ui.setInput).toHaveBeenLastCalledWith("injected-a");
  });

  it("seedDraft is a no-op when there is no active tab", () => {
    const { tabs } = setup();
    expect(() => tabs.seedDraft("x")).not.toThrow();
    expect(tabs.activeTabId).toBe("");
  });

  it("re-derives a saved draft's prefix at rAF time so a project list handled first is kept", async () => {
    let project = "bb";
    const reprefixDraft = (d: string) => `pj:${project} ${d.replace(/^pj:\S+\s*/, "")}`;
    const { tabs, textarea, ui } = setup({ reprefixDraft });
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    textarea.value = "pj:bb hello";
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    project = "zz";
    await flushRaf();
    expect(ui.setInput).toHaveBeenLastCalledWith("pj:zz hello");
  });

  it("restores an injected draft verbatim without re-deriving its prefix", async () => {
    const { tabs, ui } = setup({ reprefixDraft: () => "re-prefixed" });
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    tabs.seedDraft("injected-b");
    await flushRaf();
    expect(ui.setInput).toHaveBeenLastCalledWith("injected-b");
  });
});

describe("TabsController new-tab default draft (pj-prefix F1)", () => {
  it("restores getDefaultDraft() (not '') when switching into a no-cache tab", async () => {
    const getDefaultDraft = vi.fn(() => "pj:aaa ");
    const { tabs, ui } = setup({ getDefaultDraft });
    tabs.handleTabs([makeTab("a")], "a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    expect(getDefaultDraft).toHaveBeenCalledTimes(1);
    expect(ui.setInput).toHaveBeenLastCalledWith("pj:aaa ");
  });

  it("computes the default draft at rAF time, not at switch time (order independence)", async () => {
    let draft = "pj:old ";
    const { tabs, ui } = setup({ getDefaultDraft: () => draft });
    tabs.handleTabs([makeTab("a")], "a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    draft = "pj:new ";
    await flushRaf();
    expect(ui.setInput).toHaveBeenLastCalledWith("pj:new ");
  });

  it("does NOT consult getDefaultDraft when the incoming tab has a cached draft", async () => {
    const getDefaultDraft = vi.fn(() => "pj:aaa ");
    const { tabs, textarea, ui } = setup({ getDefaultDraft });
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    textarea.value = "draft-a";
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    getDefaultDraft.mockClear();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await flushRaf();
    expect(getDefaultDraft).not.toHaveBeenCalled();
    expect(ui.setInput).toHaveBeenLastCalledWith("draft-a");
  });

  it("seedDraft (handoff) takes precedence over the default draft", async () => {
    const getDefaultDraft = vi.fn(() => "pj:aaa ");
    const { tabs, ui } = setup({ getDefaultDraft });
    tabs.handleTabs([makeTab("a")], "a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    tabs.seedDraft("injected-b");
    await flushRaf();
    expect(getDefaultDraft).not.toHaveBeenCalled();
    expect(ui.setInput).toHaveBeenLastCalledWith("injected-b");
  });
});

describe("TabsController D-1 restore/track gating (own-session-change detection)", () => {
  it("P10: does not restore when a tabs broadcast only moves the globally active tab, and my own displayed session is unchanged", () => {
    const { tabs, applyViewToggles, setOwnSessionChanged } = setup();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    applyViewToggles.mockClear();
    setOwnSessionChanged(false);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    expect(applyViewToggles).not.toHaveBeenCalled();
  });

  it("P10: never restores on the very first tabs message (webview init), even if my own session already changed", () => {
    const { tabs, applyViewToggles, setOwnSessionChanged } = setup();
    setOwnSessionChanged(true);
    tabs.handleTabs([makeTab("a")], "a");
    expect(applyViewToggles).not.toHaveBeenCalled();
  });

  it("P10: tracks the very first tabs message as my own tab even when the flag is unset, since init is always a self-targeted send", () => {
    const { tabs, setOwnSessionChanged } = setup();
    setOwnSessionChanged(false);
    tabs.handleTabs([makeTab("a")], "a");
    expect(tabs.activeTabId).toBe("a");
  });

  it("P11 (control arm of P10): restores when my own displayed session actually changed", () => {
    const { tabs, applyViewToggles, setOwnSessionChanged } = setup();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    applyViewToggles.mockClear();
    setOwnSessionChanged(true);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    expect(applyViewToggles).toHaveBeenCalledTimes(1);
  });

  it("P12: saveTabState still saves the draft under my own tab id, not the globally active one, after a tabs broadcast for someone else's switch, and the draft comes back correctly on a later real switch away and back", async () => {
    const { tabs, textarea, ui, setOwnSessionChanged } = setup();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    setOwnSessionChanged(false);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    textarea.value = "draft-a";
    tabs.saveTabState(tabs.activeTabId);
    setOwnSessionChanged(true);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    setOwnSessionChanged(true);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await flushRaf();
    expect(ui.setInput).toHaveBeenLastCalledWith("draft-a");
  });

  it("P12 (tab-strip click path): clicking a different tab on my own strip saves the draft under my own tab id, not the globally active one shown in the strip", async () => {
    const { tabs, textarea, posts, ui, setOwnSessionChanged } = setup();
    tabs.handleTabs([makeTab("a"), makeTab("b"), makeTab("c")], "a");
    setOwnSessionChanged(false);
    tabs.handleTabs([makeTab("a"), makeTab("b"), makeTab("c")], "c");
    textarea.value = "draft-a";
    (tabs.el.querySelectorAll(".tab-item")[1] as HTMLElement).click();
    expect(posts.at(-1)).toEqual({ kind: "tab_switch", sessionId: "s-b", sessionPath: "/p/b" });
    setOwnSessionChanged(true);
    tabs.handleTabs([makeTab("a"), makeTab("b"), makeTab("c")], "b");
    setOwnSessionChanged(true);
    tabs.handleTabs([makeTab("a"), makeTab("b"), makeTab("c")], "a");
    await flushRaf();
    expect(ui.setInput).toHaveBeenLastCalledWith("draft-a");
  });
});

describe("TabsController seeded/unseeded split (P4 U-P2)", () => {
  it("W1: a seeded (ownTabId) face keeps its own tabId across the first tabs message and never restores, regardless of consumeDisplayedSessionChanged()", () => {
    for (const ownSessionChanged of [true, false]) {
      const { tabs, applyViewToggles, setOwnSessionChanged } = setup({ ownTabId: "tab-B" });
      setOwnSessionChanged(ownSessionChanged);
      tabs.handleTabs([makeTab("tab-A"), makeTab("tab-B")], "tab-A");
      expect(tabs.activeTabId).toBe("tab-B");
      expect(applyViewToggles).not.toHaveBeenCalled();
    }
  });

  it("W2 (control arm): without ownTabId (sidebar), the first tabs still adopts activeTabId and a later own-session-changed broadcast still restores — unseeded behavior is unchanged", () => {
    const { tabs, applyViewToggles, setOwnSessionChanged } = setup();
    tabs.handleTabs([makeTab("tab-A"), makeTab("tab-B")], "tab-A");
    expect(tabs.activeTabId).toBe("tab-A");
    applyViewToggles.mockClear();
    setOwnSessionChanged(true);
    tabs.handleTabs([makeTab("tab-A"), makeTab("tab-B")], "tab-B");
    expect(tabs.activeTabId).toBe("tab-B");
    expect(applyViewToggles).toHaveBeenCalledTimes(1);
  });
});

describe("TabsController tab-strip drawing per surface kind", () => {
  it("an editor face draws no tab strip at all: no tab items, no new-session button, and nothing posted to the host, even though it carries no tab id of its own", () => {
    const { tabs, posts } = setup({ surfaceKind: "editor" });
    tabs.handleTabs([makeTab("a"), makeTab("b"), makeTab("c")], "a");
    expect(tabs.el.querySelectorAll(".tab-item").length).toBe(0);
    expect(tabs.el.querySelector(".tab-new")).toBeNull();
    expect(posts).toEqual([]);
  });

  it("an editor face has no drop-down trigger, list or scroller in its strip element, and books no frame to scroll a tab into view", () => {
    const raf = vi.spyOn(window, "requestAnimationFrame");
    try {
      const { tabs, setOwnSessionChanged } = setup({ surfaceKind: "editor" });
      tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
      setOwnSessionChanged(false);
      tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
      expect(tabs.el.querySelector(".tab-scroller, .tab-picker, .tab-picker-list")).toBeNull();
      expect(tabs.el.childElementCount).toBe(0);
      expect(tabs.picker).toBeUndefined();
      expect(raf).not.toHaveBeenCalled();
    } finally {
      raf.mockRestore();
    }
  });

  it("control arm: the same fixture as a sidebar face draws every tab it was handed with no filtering by which face opened them, plus the new-session button, and a tab click posts tab_switch", () => {
    const { tabs, posts } = setup({ surfaceKind: "sidebar" });
    tabs.handleTabs([makeTab("a"), makeTab("b"), makeTab("c")], "a");
    expect(tabs.el.querySelectorAll(".tab-item").length).toBe(3);
    expect(tabs.el.querySelector(".tab-new")).not.toBeNull();

    (tabs.el.querySelectorAll(".tab-item")[1] as HTMLElement).click();
    expect(posts.at(-1)).toEqual({ kind: "tab_switch", sessionId: "s-b", sessionPath: "/p/b" });
  });
});

describe("TabsController scrolls the active tab into view on the next frame", () => {
  const abc = () => [makeTab("a"), makeTab("b"), makeTab("c")];

  function record(root: HTMLElement) {
    const calls: Array<{ sessionId: string | undefined; options: unknown }> = [];
    const spy = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
      options?: boolean | ScrollIntoViewOptions,
    ) {
      if (!root.contains(this)) return;
      calls.push({ sessionId: (this as HTMLElement).dataset.sessionId, options });
    });
    return { calls, restore: () => spy.mockRestore() };
  }

  async function revealedAt(active: string) {
    const ctx = setup();
    ctx.tabs.handleTabs(abc(), active);
    await flushRaf();
    ctx.setOwnSessionChanged(false);
    return { ...ctx, rec: record(ctx.tabs.el) };
  }

  it("does not scroll while the tabs message is handled, and scrolls the active tab once on the next frame, also on the first drawing", async () => {
    const { tabs, setOwnSessionChanged } = setup();
    const rec = record(tabs.el);
    try {
      tabs.handleTabs(abc(), "a");
      expect(rec.calls).toEqual([]);
      await flushRaf();
      expect(rec.calls).toEqual([
        { sessionId: "s-a", options: { block: "nearest", inline: "nearest" } },
      ]);

      setOwnSessionChanged(false);
      tabs.handleTabs(abc(), "c");
      expect(rec.calls).toHaveLength(1);
      await flushRaf();
      expect(rec.calls).toHaveLength(2);
      expect(rec.calls[1]).toEqual({
        sessionId: "s-c",
        options: { block: "nearest", inline: "nearest" },
      });
      expect(tabs.el.querySelector(".tab-item.active")?.getAttribute("data-session-id")).toBe(
        "s-c",
      );
    } finally {
      rec.restore();
    }
  });

  it("books no frame and does not scroll when the active tab did not change", async () => {
    const { tabs, rec } = await revealedAt("a");
    try {
      const raf = vi.spyOn(window, "requestAnimationFrame");
      tabs.handleTabs([makeTab("a", "s-a", "renamed"), makeTab("b"), makeTab("c")], "a");
      expect(raf).not.toHaveBeenCalled();
      raf.mockRestore();
      await flushRaf();
      expect(rec.calls).toEqual([]);
    } finally {
      rec.restore();
    }
  });

  it("books one frame for two changes of the active tab before it, and scrolls only the last active tab once", async () => {
    const { tabs, rec } = await revealedAt("a");
    try {
      const raf = vi.spyOn(window, "requestAnimationFrame");
      tabs.handleTabs(abc(), "b");
      tabs.handleTabs(abc(), "c");
      expect(raf).toHaveBeenCalledTimes(1);
      raf.mockRestore();
      await flushRaf();
      expect(rec.calls.map((c) => c.sessionId)).toEqual(["s-c"]);
    } finally {
      rec.restore();
    }
  });

  it("does not scroll when the active tab goes back to the tab last scrolled to before the frame", async () => {
    const { tabs, rec } = await revealedAt("a");
    try {
      tabs.handleTabs(abc(), "b");
      tabs.handleTabs(abc(), "a");
      await flushRaf();
      expect(rec.calls).toEqual([]);
    } finally {
      rec.restore();
    }
  });

  it("control: a change of the active tab that is not taken back is scrolled to", async () => {
    const { tabs, rec } = await revealedAt("a");
    try {
      tabs.handleTabs(abc(), "b");
      await flushRaf();
      expect(rec.calls.map((c) => c.sessionId)).toEqual(["s-b"]);
    } finally {
      rec.restore();
    }
  });
});

describe("TabsController tool-cache pruning survives on a face with no tab strip", () => {
  it("an editor face still reports the live sessionId set through onTabsReplaced on every tabs message, so the tool caches keep being garbage-collected there", () => {
    const { tabs } = setup({ surfaceKind: "editor" });
    const seen: string[][] = [];
    tabs.onTabsReplaced = (ids) => seen.push(ids);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    tabs.handleTabs([makeTab("b")], "b");
    expect(seen).toEqual([["s-a", "s-b"], ["s-b"]]);
  });

  it("reports an empty session set for an empty tabs message and stays silent when no onTabsReplaced hook was installed", () => {
    const withoutHook = setup({ surfaceKind: "editor" });
    expect(() => withoutHook.tabs.handleTabs([makeTab("a")], "a")).not.toThrow();

    const { tabs } = setup({ surfaceKind: "sidebar" });
    const seen: string[][] = [];
    tabs.onTabsReplaced = (ids) => seen.push(ids);
    tabs.handleTabs([], "");
    expect(seen).toEqual([[]]);
  });
});

describe("TabsController draft restore is still driven by the own-session-changed flag, not by the surface kind", () => {
  it("a sidebar face with no tab id of its own restores the cached draft when its own displayed session changed", async () => {
    const { tabs, textarea, ui, setOwnSessionChanged } = setup({ surfaceKind: "sidebar" });
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    textarea.value = "draft-a";
    tabs.saveTabState("a");
    setOwnSessionChanged(true);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    setOwnSessionChanged(true);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await flushRaf();
    expect(ui.setInput).toHaveBeenLastCalledWith("draft-a");
  });

  it("control arm: the same sidebar fixture never touches the input when the flag is false, so another face switching does not clobber this face's draft", async () => {
    const { tabs, textarea, ui, setOwnSessionChanged } = setup({ surfaceKind: "sidebar" });
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    textarea.value = "draft-a";
    tabs.saveTabState("a");
    setOwnSessionChanged(false);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    expect(ui.setInput).not.toHaveBeenCalled();
  });
});

describe("TabsController reports the draft it wrote", () => {
  it("calls onInputWritten after ui.setInput for a cached draft", async () => {
    const order: string[] = [];
    const onInputWritten = vi.fn(() => order.push("written"));
    const { tabs, textarea, uiState } = setup({ onInputWritten });
    uiState.setInput.mockImplementation(() => order.push("setInput"));
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    textarea.value = "draft-a";
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    order.length = 0;
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await flushRaf();
    expect(order).toEqual(["setInput", "written"]);
  });

  it("calls onInputWritten after ui.setInput for the default draft of a tab with no cache", async () => {
    const order: string[] = [];
    const onInputWritten = vi.fn(() => order.push("written"));
    const { tabs, uiState } = setup({ onInputWritten, getDefaultDraft: () => "pj:a " });
    uiState.setInput.mockImplementation(() => order.push("setInput"));
    tabs.handleTabs([makeTab("a")], "a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    expect(order.slice(-2)).toEqual(["setInput", "written"]);
  });

  it("does not call it when the composer owns the draft and nothing is written", async () => {
    const onInputWritten = vi.fn();
    const { tabs, ui } = setup({ ownsDraft: true, onInputWritten });
    tabs.handleTabs([makeTab("a")], "a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    expect(ui.setInput).not.toHaveBeenCalled();
    expect(onInputWritten).not.toHaveBeenCalled();
  });
});

describe("TabsController when the composer owns the draft", () => {
  it("leaves the input alone on a switch back to a tab with a cached draft", async () => {
    const { tabs, textarea, ui, uiState, scrollEl } = setup({ ownsDraft: true });
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    textarea.value = "draft-a";
    uiState.autoScroll = false;
    scrollEl.scrollTop = 7;
    tabs.saveTabState("a");
    scrollEl.scrollTop = 0;
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await settleRestore();
    expect(ui.setInput).not.toHaveBeenCalled();
    expect(scrollEl.scrollTop).toBe(7);
  });

  it("leaves the input alone on a switch into a tab with no cache", async () => {
    const { tabs, ui } = setup({ ownsDraft: true, getDefaultDraft: () => "pj:a " });
    tabs.handleTabs([makeTab("a")], "a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    expect(ui.setInput).not.toHaveBeenCalled();
  });
});

function stubScrollHeight(el: HTMLElement, height: number): void {
  Object.defineProperty(el, "scrollHeight", { value: height, configurable: true });
}

describe("TabsController auto-scroll state per tab", () => {
  it("returns to the saved position and pauses auto-scroll for a tab that was left scrolled up", async () => {
    const { tabs, uiState, scrollEl } = setup();
    stubScrollHeight(scrollEl, 500);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    uiState.autoScroll = false;
    scrollEl.scrollTop = 7;
    tabs.saveTabState("a");
    scrollEl.scrollTop = 0;
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    uiState.setAutoScroll.mockClear();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    expect(uiState.setAutoScroll).toHaveBeenCalledTimes(1);
    expect(uiState.setAutoScroll).toHaveBeenLastCalledWith(false);
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(7);
  });

  it("follows new content again and moves to the end for a tab that was left at the end", async () => {
    const { tabs, uiState, scrollEl } = setup();
    stubScrollHeight(scrollEl, 500);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    uiState.autoScroll = true;
    scrollEl.scrollTop = 3;
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    uiState.autoScroll = false;
    scrollEl.scrollTop = 0;
    uiState.setAutoScroll.mockClear();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    expect(uiState.setAutoScroll).toHaveBeenCalledTimes(1);
    expect(uiState.setAutoScroll).toHaveBeenLastCalledWith(true);
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(500);
  });

  it("follows new content and moves to the end on a switch into a tab with nothing saved", async () => {
    const { tabs, uiState, scrollEl } = setup();
    stubScrollHeight(scrollEl, 500);
    tabs.handleTabs([makeTab("a")], "a");
    uiState.autoScroll = false;
    scrollEl.scrollTop = 3;
    uiState.setAutoScroll.mockClear();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    expect(uiState.setAutoScroll).toHaveBeenCalledTimes(1);
    expect(uiState.setAutoScroll).toHaveBeenLastCalledWith(true);
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(500);
  });

  it("treats a tab that holds only a seeded draft as having nothing saved", async () => {
    const { tabs, uiState, scrollEl } = setup();
    stubScrollHeight(scrollEl, 500);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    tabs.seedDraft("injected-a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    uiState.autoScroll = false;
    scrollEl.scrollTop = 3;
    uiState.setAutoScroll.mockClear();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    expect(uiState.setAutoScroll).toHaveBeenCalledTimes(1);
    expect(uiState.setAutoScroll).toHaveBeenLastCalledWith(true);
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(500);
  });

  it("records no position when there is no scroll container, so the restore follows new content", async () => {
    const { tabs, uiState } = setup({ getScrollContainer: () => null });
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    uiState.autoScroll = false;
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    uiState.setAutoScroll.mockClear();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await flushRaf();
    expect(uiState.setAutoScroll).toHaveBeenCalledTimes(1);
    expect(uiState.setAutoScroll).toHaveBeenLastCalledWith(true);
  });

  it("leaves auto-scroll alone on a seeded face and when its own session did not change", async () => {
    const seeded = setup({ ownTabId: "tab-B" });
    seeded.tabs.handleTabs([makeTab("tab-A"), makeTab("tab-B")], "tab-A");
    seeded.tabs.handleTabs([makeTab("tab-A"), makeTab("tab-B")], "tab-B");
    await flushRaf();
    expect(seeded.uiState.setAutoScroll).not.toHaveBeenCalled();

    const unchanged = setup();
    unchanged.tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    unchanged.setOwnSessionChanged(false);
    unchanged.tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    expect(unchanged.uiState.setAutoScroll).not.toHaveBeenCalled();
  });
});

function gatedRender() {
  const gates: Array<() => void> = [];
  return {
    whenRendered: () => new Promise<void>((resolve) => gates.push(resolve)),
    open: (i: number) => gates[i]?.(),
  };
}

function stubRect(el: Element, top: number, height: number): void {
  el.getBoundingClientRect = () =>
    ({ top, bottom: top + height, left: 0, right: 0, width: 0, height }) as DOMRect;
}

function mountItems(scrollEl: HTMLElement, tags: string[]): HTMLElement[] {
  scrollEl.innerHTML = `<message-list><div>${tags.map((t) => `<${t}></${t}>`).join("")}</div></message-list>`;
  return Array.from(scrollEl.querySelector("message-list > div")!.children) as HTMLElement[];
}

function savedAboveSecondItem(scrollEl: HTMLElement): void {
  const [first, second] = mountItems(scrollEl, ["user-message", "assistant-message"]);
  stubRect(scrollEl, 100, 300);
  stubRect(first!, -200, 250);
  stubRect(second!, 50, 250);
  scrollEl.scrollTop = 400;
}

describe("TabsController restore waits for the render and keeps to the message at the top", () => {
  it("leaves the position alone until the message list has rendered, then restores it", async () => {
    const render = gatedRender();
    const { tabs, uiState, scrollEl } = setup({ whenRendered: render.whenRendered });
    stubScrollHeight(scrollEl, 500);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    uiState.autoScroll = false;
    scrollEl.scrollTop = 7;
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    render.open(0);
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(500);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await flushRaf();
    await flushRaf();
    expect(scrollEl.scrollTop, "no restore before the render completes").toBe(500);
    render.open(1);
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(7);
  });

  it("applies only the latest restore when the tabs are switched back and forth before a render completes", async () => {
    const render = gatedRender();
    const { tabs, uiState, scrollEl } = setup({ whenRendered: render.whenRendered });
    stubScrollHeight(scrollEl, 500);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    uiState.autoScroll = false;
    scrollEl.scrollTop = 7;
    tabs.saveTabState("a");
    scrollEl.scrollTop = 0;
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    render.open(1);
    await settleRestore();
    expect(scrollEl.scrollTop, "an earlier restore of the same tab is dropped").toBe(0);
    render.open(3);
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(7);
    render.open(0);
    render.open(2);
    await settleRestore();
    expect(scrollEl.scrollTop, "earlier restores of the other tab are dropped").toBe(7);
  });

  it("keeps the saved position of a tab that is saved again before its restore has run", async () => {
    const render = gatedRender();
    const { tabs, uiState, scrollEl } = setup({ whenRendered: render.whenRendered });
    stubScrollHeight(scrollEl, 500);
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    uiState.autoScroll = false;
    scrollEl.scrollTop = 7;
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    render.open(0);
    await settleRestore();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    uiState.autoScroll = true;
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    render.open(2);
    await settleRestore();
    uiState.setAutoScroll.mockClear();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    expect(uiState.setAutoScroll).toHaveBeenLastCalledWith(false);
    render.open(3);
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(7);
  });

  it("restores to the message that was at the top, even when content above it changed height", async () => {
    const { tabs, uiState, scrollEl } = setup();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    uiState.autoScroll = false;
    savedAboveSecondItem(scrollEl);
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await settleRestore();
    const [first, second] = mountItems(scrollEl, ["user-message", "assistant-message"]);
    stubRect(scrollEl, 100, 300);
    stubRect(first!, 100, 370);
    stubRect(second!, 670, 250);
    scrollEl.scrollTop = 0;
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(620);
  });

  it("falls back to the saved pixel position when the message at the top can no longer be matched", async () => {
    const matched = setup();
    matched.tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    matched.uiState.autoScroll = false;
    savedAboveSecondItem(matched.scrollEl);
    matched.tabs.saveTabState("a");
    matched.tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await settleRestore();
    const [m0, m1] = mountItems(matched.scrollEl, ["user-message", "assistant-message"]);
    stubRect(matched.scrollEl, 100, 300);
    stubRect(m0!, 100, 370);
    stubRect(m1!, 670, 250);
    matched.scrollEl.scrollTop = 0;
    matched.tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await settleRestore();
    expect(matched.scrollEl.scrollTop, "the same fixture resolves while the tag matches").toBe(620);

    const { tabs, uiState, scrollEl } = setup();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    uiState.autoScroll = false;
    savedAboveSecondItem(scrollEl);
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await settleRestore();
    const [first, second] = mountItems(scrollEl, ["user-message", "user-message"]);
    stubRect(scrollEl, 100, 300);
    stubRect(first!, 100, 370);
    stubRect(second!, 670, 250);
    scrollEl.scrollTop = 0;
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(400);
  });

  it("restores the draft on the next frame without waiting for the render", async () => {
    const render = gatedRender();
    const { tabs, textarea, ui } = setup({ whenRendered: render.whenRendered });
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    textarea.value = "draft-a";
    tabs.saveTabState("a");
    tabs.handleTabs([makeTab("a"), makeTab("b")], "b");
    await flushRaf();
    tabs.handleTabs([makeTab("a"), makeTab("b")], "a");
    await flushRaf();
    expect(ui.setInput).toHaveBeenLastCalledWith("draft-a");
  });
});

describe("TabsController cancelPendingScrollRestore", () => {
  const pair = [makeTab("a"), makeTab("b")];

  it("drops a restore that is still waiting for the render, so a position set meanwhile stays", async () => {
    const render = gatedRender();
    const { tabs, uiState, scrollEl } = setup({ whenRendered: render.whenRendered });
    stubScrollHeight(scrollEl, 500);
    tabs.handleTabs(pair, "a");
    uiState.autoScroll = false;
    scrollEl.scrollTop = 7;
    tabs.saveTabState("a");
    tabs.handleTabs(pair, "b");
    render.open(0);
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(500);

    tabs.handleTabs(pair, "a");
    render.open(1);
    await settleRestore();
    expect(scrollEl.scrollTop, "a restore that is not cancelled applies").toBe(7);

    tabs.handleTabs(pair, "b");
    render.open(2);
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(500);
    tabs.handleTabs(pair, "a");
    tabs.cancelPendingScrollRestore();
    scrollEl.scrollTop = 123;
    render.open(3);
    await settleRestore();
    expect(scrollEl.scrollTop, "the cancelled restore does not overwrite it").toBe(123);
  });

  it("measures the current position on a save after the cancel instead of keeping the stored one", async () => {
    const render = gatedRender();
    const { tabs, uiState, scrollEl } = setup({ whenRendered: render.whenRendered });
    stubScrollHeight(scrollEl, 500);
    tabs.handleTabs(pair, "a");
    uiState.autoScroll = false;
    scrollEl.scrollTop = 7;
    tabs.saveTabState("a");
    tabs.handleTabs(pair, "b");
    render.open(0);
    await settleRestore();

    tabs.handleTabs(pair, "a");
    tabs.cancelPendingScrollRestore();
    scrollEl.scrollTop = 123;
    tabs.saveTabState("a");
    tabs.handleTabs(pair, "b");
    render.open(2);
    await settleRestore();
    tabs.handleTabs(pair, "a");
    render.open(3);
    await settleRestore();
    expect(scrollEl.scrollTop).toBe(123);
  });
});

describe("the worktree suffix of a bound tab", () => {
  const pair = [makeTab("a"), makeTab("b")];
  const display = (name: string, extra: object = {}) => ({
    root: `/path/to/${name}`,
    name,
    branch: "feat",
    redirects: 0,
    stopped: false,
    ...extra,
  });
  const suffixes = (tabs: TabsController): Record<string, string | null> =>
    Object.fromEntries(
      [...tabs.el.querySelectorAll<HTMLElement>(".tab-item")].map((el) => [
        el.dataset.sessionId!,
        el.querySelector(".tab-worktree")?.textContent ?? null,
      ]),
    );

  it("draws the name of the worktree after the label of a bound tab only, and leaves the label text as the tab name", () => {
    const { tabs } = setup();
    tabs.handleTabs(pair, "a", undefined, { "s-b": display("wt-b") });
    expect(suffixes(tabs)).toEqual({ "s-a": null, "s-b": " wt-b" });
    const [a, b] = [...tabs.el.querySelectorAll<HTMLElement>(".tab-item")];
    expect(a!.querySelector(".tab-worktree")).toBeNull();
    const labelB = b!.querySelector(".tab-label") as HTMLElement;
    expect(labelB.textContent).toBe("b");
    expect(labelB.title).toBe("b");
    expect(labelB.nextElementSibling?.className).toBe("tab-worktree");
    expect((labelB.nextElementSibling as HTMLElement).title).toBe(
      "Bound to /path/to/wt-b (branch feat)",
    );
  });

  it("starts the rename input from the tab name, not from the name with the suffix", () => {
    const { tabs } = setup();
    tabs.handleTabs(pair, "a", undefined, { "s-a": display("wt-a") });
    const label = tabs.el.querySelector(".tab-label") as HTMLElement;
    label.dispatchEvent(new Event("dblclick", { bubbles: true }));
    const input = tabs.el.querySelector(".tab-rename-input") as HTMLInputElement;
    expect(input.value).toBe("a");
  });

  it("marks a stopped binding and says so in the title", () => {
    const { tabs } = setup();
    tabs.handleTabs(pair, "a", undefined, { "s-a": display("gone", { stopped: true }) });
    const span = tabs.el.querySelector<HTMLElement>(".tab-worktree")!;
    expect(span.dataset.stopped).toBe("true");
    expect(span.title).toBe("Binding stopped: /path/to/gone not found");
  });

  it("replaces the suffix in place on session_bindings, takes it away for a session not named, and keeps an open rename input", () => {
    const { tabs, posts } = setup();
    tabs.handleTabs(pair, "a", undefined, { "s-a": display("one"), "s-b": display("two") });
    const label = tabs.el.querySelector(".tab-label") as HTMLElement;
    label.dispatchEvent(new Event("dblclick", { bubbles: true }));
    const input = tabs.el.querySelector(".tab-rename-input") as HTMLInputElement;
    input.value = "half typed";

    tabs.handleBindings({ "s-a": display("three") });

    expect(suffixes(tabs)).toEqual({ "s-a": " three", "s-b": null });
    expect(tabs.el.querySelector(".tab-rename-input")).toBe(input);
    expect(input.value).toBe("half typed");
    blur(input);
    expect(renames(posts)).toHaveLength(1);
  });

  it("leaves a suffix whose text and title did not change as the same element, and does nothing on a face with no strip", () => {
    const { tabs } = setup();
    tabs.handleTabs(pair, "a", undefined, { "s-a": display("one") });
    const before = tabs.el.querySelector(".tab-worktree");
    tabs.handleBindings({ "s-a": display("one", { redirects: 5 }) });
    expect(tabs.el.querySelector(".tab-worktree")).toBe(before);

    const editor = setup({ surfaceKind: "editor" });
    editor.tabs.handleBindings({ "s-a": display("one") });
    expect(editor.tabs.el.querySelector(".tab-worktree")).toBeNull();
  });
});

describe("TabsController.handleStatuses (the session_statuses message)", () => {
  const pair = [makeTab("a"), makeTab("b")];
  const dotsOf = (tabs: TabsController): Record<string, string | null> =>
    Object.fromEntries(
      [...tabs.el.querySelectorAll<HTMLElement>(".tab-item")].map((el) => [
        el.dataset.sessionId!,
        el.querySelector(".tab-status")?.getAttribute("data-status") ?? null,
      ]),
    );

  it.each([
    ["permission", "Waiting for your permission"],
    ["question", "Waiting for your answer"],
    ["auth", "Waiting for authentication"],
    ["running", "Running"],
    ["waiting", "Waiting to resume automatically"],
    ["error", "Stopped with an error"],
  ] as const)(
    "puts a %s dot before the name of a drawn tab, with its title and aria-label",
    (status, label) => {
      const { tabs } = setup();
      tabs.handleTabs(pair, "a");
      expect(tabs.el.querySelector(".tab-status")).toBeNull();

      tabs.handleStatuses({ "s-b": status });

      const [a, b] = [...tabs.el.querySelectorAll<HTMLElement>(".tab-item")];
      expect(a!.querySelector(".tab-status")).toBeNull();
      const dot = b!.firstElementChild as HTMLElement;
      expect(dot.className).toBe("tab-status");
      expect(dot.textContent).toBe("●");
      expect(dot.getAttribute("role")).toBe("img");
      expect(dot.title).toBe(label);
      expect(dot.getAttribute("aria-label")).toBe(label);
      expect(dot.nextElementSibling?.className).toBe("tab-label");
      expect(b!.querySelectorAll(".tab-status")).toHaveLength(1);
    },
  );

  it("replaces a dot with the dot of the new status, and takes it away when the session is not named", () => {
    const { tabs } = setup();
    tabs.handleTabs(pair, "a", { "s-a": "running", "s-b": "question" });
    expect(dotsOf(tabs)).toEqual({ "s-a": "running", "s-b": "question" });

    tabs.handleStatuses({ "s-a": "error", "s-b": "question" });
    expect(dotsOf(tabs)).toEqual({ "s-a": "error", "s-b": "question" });

    tabs.handleStatuses({ "s-b": "question" });
    expect(dotsOf(tabs)).toEqual({ "s-a": null, "s-b": "question" });

    tabs.handleStatuses({});
    expect(dotsOf(tabs)).toEqual({ "s-a": null, "s-b": null });
  });

  it("leaves a dot whose status did not change as the same element", () => {
    const { tabs } = setup();
    tabs.handleTabs(pair, "a", { "s-a": "running", "s-b": "question" });
    const before = tabs.el.querySelectorAll(".tab-status");

    tabs.handleStatuses({ "s-a": "running", "s-b": "error" });

    const after = tabs.el.querySelectorAll(".tab-status");
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
  });

  it("keeps the rename input that is open, while a redraw by handleTabs drops it", () => {
    const { tabs, posts } = setup();
    tabs.handleTabs(pair, "a");
    const label = tabs.el.querySelector(".tab-label") as HTMLElement;
    label.dispatchEvent(new Event("dblclick", { bubbles: true }));
    const input = tabs.el.querySelector(".tab-rename-input") as HTMLInputElement;
    input.value = "half typed";
    expect(tabs.el.contains(input)).toBe(true);

    tabs.handleStatuses({ "s-a": "running", "s-b": "question" });

    expect(dotsOf(tabs)).toEqual({ "s-a": "running", "s-b": "question" });
    expect(tabs.el.querySelector(".tab-rename-input")).toBe(input);
    expect(tabs.el.contains(input)).toBe(true);
    expect(input.value).toBe("half typed");

    tabs.handleTabs(pair, "a", { "s-a": "running", "s-b": "question" });
    expect(tabs.el.contains(input), "the redraw of handleTabs removes the input").toBe(false);
    expect(tabs.el.querySelector(".tab-rename-input")).toBeNull();
    blur(input);
    expect(renames(posts)).toHaveLength(0);
  });

  it("does not read the flag that tells a face its own session changed, while handleTabs reads it", () => {
    const consume = vi.fn(() => true);
    const { tabs, applyViewToggles } = setup({ consumeDisplayedSessionChanged: consume });
    tabs.handleTabs(pair, "a");
    expect(consume).toHaveBeenCalledTimes(1);

    tabs.handleStatuses({ "s-a": "running" });
    tabs.handleStatuses({});

    expect(consume).toHaveBeenCalledTimes(1);
    expect(applyViewToggles).not.toHaveBeenCalled();
    tabs.handleTabs(pair, "b");
    expect(consume).toHaveBeenCalledTimes(2);
  });

  it("posts nothing to the host", () => {
    const { tabs, posts } = setup();
    tabs.handleTabs(pair, "a");
    posts.length = 0;

    tabs.handleStatuses({ "s-a": "running" });

    expect(posts).toEqual([]);
  });

  it("adds no dot on a face that does not draw the strip, where the same tab on the sidebar gets one", () => {
    const editor = setup({ surfaceKind: "editor" });
    const sidebar = setup({ surfaceKind: "sidebar" });
    for (const face of [editor, sidebar]) {
      const item = document.createElement("div");
      item.className = "tab-item";
      item.dataset.sessionId = "s-a";
      face.tabs.el.appendChild(item);
    }

    editor.tabs.handleStatuses({ "s-a": "running" });
    sidebar.tabs.handleStatuses({ "s-a": "running" });

    expect(editor.tabs.el.querySelector(".tab-status")).toBeNull();
    expect(sidebar.tabs.el.querySelector(".tab-status")?.getAttribute("data-status")).toBe(
      "running",
    );
  });

  it("ignores a status named for a session that has no tab drawn", () => {
    const { tabs } = setup();
    tabs.handleTabs(pair, "a");

    tabs.handleStatuses({ "s-gone": "running" });

    expect(dotsOf(tabs)).toEqual({ "s-a": null, "s-b": null });
  });
});
