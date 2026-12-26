// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { linkifyBlock } from "./linkify.ts";
import "./linked-console-block.ts";
import type { LinkedConsoleBlock } from "./linked-console-block.ts";
import {
  findMatchOffsets,
  installMessageSearch,
  MessageSearchController,
  scopeCategory,
} from "./message-search.ts";
import { HIDE_THINKING_CLASS, applyThinkingVisibility } from "./thinking-visibility.ts";
import { setLinkTargetsShown } from "./link-targets.ts";

describe("findMatchOffsets", () => {
  it("finds all non-overlapping case-insensitive matches", () => {
    expect(findMatchOffsets("Foo bar FOO baz foo", "foo")).toEqual([0, 8, 16]);
  });

  it("returns an empty array for an empty query", () => {
    expect(findMatchOffsets("anything", "")).toEqual([]);
  });

  it("returns an empty array when there is no match", () => {
    expect(findMatchOffsets("hello world", "xyz")).toEqual([]);
  });

  it("does not double-count overlapping occurrences (advances past each match)", () => {
    expect(findMatchOffsets("aaaa", "aa")).toEqual([0, 2]);
  });
});

describe("scopeCategory", () => {
  function build(html: string): HTMLElement {
    const root = document.createElement("div");
    root.innerHTML = html;
    return root;
  }

  it("classifies text under user-message / assistant-message / tool-message as base", () => {
    const root = build("<user-message><p>hi</p></user-message>");
    expect(scopeCategory(root.querySelector("p"))).toBe("base");
  });

  it("classifies text under thinking-block as thinking, even nested inside assistant-message", () => {
    const root = build(
      "<assistant-message><thinking-block><p>musing</p></thinking-block></assistant-message>",
    );
    expect(scopeCategory(root.querySelector("p"))).toBe("thinking");
  });

  it("classifies unrelated bubbles (e.g. a notice div) as other", () => {
    const root = build('<div class="notice"><p>notice text</p></div>');
    expect(scopeCategory(root.querySelector("p"))).toBe("other");
  });

  it("returns other for null", () => {
    expect(scopeCategory(null)).toBe("other");
  });
});

describe("MessageSearchController", () => {
  function setup(html: string) {
    const root = document.createElement("div");
    root.innerHTML = html;
    document.body.appendChild(root);
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const ctrl = new MessageSearchController(root, mount);
    return { root, mount, ctrl };
  }

  it("finds matches within the default scope and reports a count", () => {
    const { ctrl } = setup("<user-message><p>see config.ts and again config.ts</p></user-message>");
    ctrl.open();
    ctrl.setQuery("config.ts");
    expect(ctrl.matchCount).toBe(2);
    expect(ctrl.currentMatchIndex).toBe(0);
  });

  it("excludes thinking-block text under the default scope, includes it under all", () => {
    const { ctrl } = setup(
      "<assistant-message><thinking-block><p>needle here</p></thinking-block></assistant-message>",
    );
    ctrl.open();
    ctrl.setQuery("needle");
    expect(ctrl.matchCount).toBe(0);
    ctrl.setScope("all");
    expect(ctrl.matchCount).toBe(1);
  });

  it("finds a shown link target while targets are shown, and the link text either way", () => {
    const { root, ctrl } = setup(
      '<assistant-message><markdown-block><p><a href="docs/a.md">guide</a></p></markdown-block></assistant-message>',
    );
    try {
      ctrl.open();
      setLinkTargetsShown(root, true);
      ctrl.setQuery("docs/a.md");
      expect(ctrl.matchCount).toBe(1);
      ctrl.setQuery("guide");
      expect(ctrl.matchCount).toBe(1);
      setLinkTargetsShown(root, false);
      ctrl.setQuery("docs/a.md");
      expect(ctrl.matchCount).toBe(0);
      ctrl.setQuery("guide");
      expect(ctrl.matchCount).toBe(1);
    } finally {
      setLinkTargetsShown(root, false);
      root.remove();
    }
  });

  it("leaves thinking-block text out of all while pi.hideThinkingBlock hides it, and counts it again once it is shown", () => {
    const { ctrl } = setup(
      "<assistant-message><thinking-block><p>needle in thinking</p></thinking-block><p>needle in answer</p></assistant-message>",
    );
    try {
      ctrl.open();
      ctrl.setQuery("needle");
      expect(ctrl.matchCount).toBe(1);
      ctrl.setScope("all");
      expect(ctrl.matchCount).toBe(2);
      applyThinkingVisibility(document.body, true);
      ctrl.setScope("all");
      expect(ctrl.matchCount).toBe(1);
      ctrl.setScope("default");
      expect(ctrl.matchCount).toBe(1);
      applyThinkingVisibility(document.body, false);
      ctrl.setScope("all");
      expect(ctrl.matchCount).toBe(2);
    } finally {
      document.body.classList.remove(HIDE_THINKING_CLASS);
    }
  });

  it("next()/prev() wrap around", () => {
    const { ctrl } = setup("<user-message><p>a x b x c x</p></user-message>");
    ctrl.open();
    ctrl.setQuery("x");
    expect(ctrl.matchCount).toBe(3);
    expect(ctrl.currentMatchIndex).toBe(0);
    ctrl.next();
    expect(ctrl.currentMatchIndex).toBe(1);
    ctrl.next();
    ctrl.next();
    expect(ctrl.currentMatchIndex).toBe(0);
    ctrl.prev();
    expect(ctrl.currentMatchIndex).toBe(2);
  });

  it("close() clears matches and current index", () => {
    const { ctrl } = setup("<user-message><p>needle</p></user-message>");
    ctrl.open();
    ctrl.setQuery("needle");
    expect(ctrl.matchCount).toBe(1);
    ctrl.close();
    expect(ctrl.isOpen).toBe(false);
    expect(ctrl.matchCount).toBe(0);
    expect(ctrl.currentMatchIndex).toBe(-1);
  });

  it("is frozen while open: a background DOM mutation doesn't change matchCount until the query/scope changes (A4)", () => {
    const { root, ctrl } = setup("<user-message><p>needle</p></user-message>");
    ctrl.open();
    ctrl.setQuery("needle");
    expect(ctrl.matchCount).toBe(1);

    const extra = document.createElement("user-message");
    extra.innerHTML = "<p>needle needle</p>";
    root.appendChild(extra);
    expect(ctrl.matchCount).toBe(1);

    ctrl.setQuery("needle");
    expect(ctrl.matchCount).toBe(3);
  });

  it("navigating to a match opens ancestor <details> elements (A5-1)", () => {
    const { ctrl } = setup(
      "<user-message><details><summary>s</summary><p>needle</p></details></user-message>",
    );
    const details = document.querySelector("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    ctrl.open();
    ctrl.setQuery("needle");
    expect(details.open).toBe(true);
  });

  it("adjusts a scrollable ancestor's scrollTop to reveal a match buried inside a long text node (F2)", () => {
    const { root, ctrl } = setup(
      '<user-message><div class="console-scroll"><pre>needle</pre></div></user-message>',
    );
    const container = root.querySelector(".console-scroll") as HTMLElement;
    Object.defineProperty(container, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(container, "clientHeight", { value: 100, configurable: true });
    container.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: 100,
        left: 0,
        right: 200,
        width: 200,
        height: 100,
        x: 0,
        y: 0,
      }) as DOMRect;
    container.scrollTop = 0;

    const originalRangeRect = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = () =>
      ({
        top: 500,
        bottom: 520,
        left: 0,
        right: 60,
        width: 60,
        height: 20,
        x: 0,
        y: 500,
      }) as DOMRect;

    try {
      ctrl.open();
      ctrl.setQuery("needle");
    } finally {
      Range.prototype.getBoundingClientRect = originalRangeRect;
    }

    expect(container.scrollTop).toBe(428);
  });

  it("Escape clears the query first, then closes on a second Escape", () => {
    const { ctrl, mount } = setup("<user-message><p>needle</p></user-message>");
    ctrl.open();
    ctrl.setQuery("needle");
    const input = mount.querySelector<HTMLInputElement>(".pi-search-input")!;
    input.value = "needle";

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(ctrl.isOpen).toBe(true);
    expect(ctrl.matchCount).toBe(0);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(ctrl.isOpen).toBe(false);
  });

  it("folds the query the same way as the text (Greek word-final sigma)", () => {
    const { ctrl } = setup("<user-message><p>ΑΣ ΒΗΤΑ</p></user-message>");
    ctrl.open();
    ctrl.setQuery("ΑΣ");
    expect(ctrl.matchCount).toBe(1);
  });

  it("does not throw when the CSS Custom Highlight API is unavailable (feature-detection guard)", () => {
    const { ctrl } = setup("<user-message><p>needle</p></user-message>");
    expect(() => {
      ctrl.open();
      ctrl.setQuery("needle");
      ctrl.next();
      ctrl.close();
    }).not.toThrow();
  });
});

describe("MessageSearchController — cross-node matches (spec: chat-search-cross-node-match.md)", () => {
  function setupLinkified(text: string) {
    const root = document.createElement("div");
    const userMsg = document.createElement("user-message");
    const block = document.createElement("plain-text-block");
    block.textContent = text;
    userMsg.appendChild(block);
    root.appendChild(userMsg);
    linkifyBlock(block);
    document.body.appendChild(root);
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const ctrl = new MessageSearchController(root, mount);
    return { root, mount, ctrl };
  }

  function setupHtml(html: string) {
    const root = document.createElement("div");
    root.innerHTML = html;
    document.body.appendChild(root);
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const ctrl = new MessageSearchController(root, mount);
    return { root, mount, ctrl };
  }

  it("mechanism A: query spans the dropped Windows drive-letter prefix and the linkified span", () => {
    const { ctrl } = setupLinkified("see C:\\ws\\proj\\foo.ts here");
    ctrl.open();
    ctrl.setQuery("C:\\ws");
    expect(ctrl.matchCount).toBe(1);
  });

  it("mechanism B: query spans the span end and a following non-digit colon", () => {
    const { ctrl } = setupLinkified("foo.ts: 説明");
    ctrl.open();
    ctrl.setQuery("foo.ts:");
    expect(ctrl.matchCount).toBe(1);
  });

  it("mechanism C: query spans the :line tail and trailing non-line-col text", () => {
    const { ctrl } = setupLinkified("foo.ts:1126-1137");
    ctrl.open();
    ctrl.setQuery("1126-1137");
    expect(ctrl.matchCount).toBe(1);
  });

  it("matches across an inline element boundary (markdown emphasis, no linkify involved)", () => {
    const { ctrl, root } = setupHtml(
      "<user-message><markdown-block><p>see <strong>config</strong>.ts here</p></markdown-block></user-message>",
    );
    expect(root.querySelector("strong")).not.toBeNull();
    ctrl.open();
    ctrl.setQuery("config.ts");
    expect(ctrl.matchCount).toBe(1);
  });

  it("matches across the tool bubble's Lit part boundaries (zone (c), never linkified post-hoc)", async () => {
    const root = document.createElement("div");
    const toolMsg = document.createElement("tool-message");
    const consoleBlock = document.createElement("linked-console-block") as LinkedConsoleBlock;
    toolMsg.appendChild(consoleBlock);
    root.appendChild(toolMsg);
    document.body.appendChild(root);
    consoleBlock.content = "Reading C:\\ws\\proj\\foo.ts now";
    await consoleBlock.updateComplete;
    expect(consoleBlock.querySelector(".pi-file-link")).not.toBeNull();

    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const ctrl = new MessageSearchController(root, mount);
    ctrl.open();
    ctrl.setQuery("C:\\ws");
    expect(ctrl.matchCount).toBe(1);
  });

  it("next()/prev()/close() do not throw for a cross-node match", () => {
    const { ctrl } = setupLinkified("see C:\\ws\\proj\\foo.ts here");
    ctrl.open();
    ctrl.setQuery("C:\\ws");
    expect(ctrl.matchCount).toBe(1);
    expect(() => {
      ctrl.next();
      ctrl.prev();
      ctrl.close();
    }).not.toThrow();
  });
});

describe("MessageSearchController — segment boundaries (no false positives)", () => {
  function setupPlain(html: string) {
    const root = document.createElement("div");
    root.innerHTML = html;
    document.body.appendChild(root);
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const ctrl = new MessageSearchController(root, mount);
    return { root, mount, ctrl };
  }

  it("does not merge separate <p> blocks within the same message", () => {
    const { ctrl } = setupPlain("<user-message><p>foo</p><p>bar</p></user-message>");
    ctrl.open();
    ctrl.setQuery("foobar");
    expect(ctrl.matchCount).toBe(0);
  });

  it("does not merge across separate messages", () => {
    const { ctrl } = setupPlain(
      "<user-message><p>foo</p></user-message><user-message><p>bar</p></user-message>",
    );
    ctrl.open();
    ctrl.setQuery("foobar");
    expect(ctrl.matchCount).toBe(0);
  });

  it("does not merge across a thinking-block, under either scope", () => {
    const { ctrl } = setupPlain(
      "<assistant-message><p>foo</p><thinking-block><p>X</p></thinking-block><p>bar</p></assistant-message>",
    );
    ctrl.open();
    ctrl.setQuery("foobar");
    expect(ctrl.matchCount).toBe(0);
    ctrl.setScope("all");
    expect(ctrl.matchCount).toBe(0);
  });

  it("does not merge across a <br> within the same block", () => {
    const { ctrl } = setupPlain("<user-message><p>foo<br>bar</p></user-message>");
    ctrl.open();
    ctrl.setQuery("foobar");
    expect(ctrl.matchCount).toBe(0);
  });
});

describe("MessageSearchController — the branch switch controls", () => {
  function setupBranch() {
    const root = document.createElement("div");
    root.innerHTML =
      "<user-message><p>ask 7</p><div data-pi-branch-nav><button>‹</button><span>7/9</span><button>›</button></div></user-message>" +
      "<div data-pi-branch-row>row of 7/9 and ask 7<span data-pi-branch-nav>7/9</span></div>";
    document.body.appendChild(root);
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const ctrl = new MessageSearchController(root, mount);
    ctrl.open();
    return ctrl;
  }

  it("does not match the position text of the control in a user bubble", () => {
    const ctrl = setupBranch();
    ctrl.setQuery("7/9");
    expect(ctrl.matchCount).toBe(0);
  });

  it("still matches the text of the bubble itself, and none of the branch row", () => {
    const ctrl = setupBranch();
    ctrl.setQuery("ask 7");
    expect(ctrl.matchCount).toBe(1);
    ctrl.setScope("all");
    expect(ctrl.matchCount).toBe(1);
  });
});

describe("MessageSearchController — placement below an element", () => {
  function rect(top: number, height: number): DOMRect {
    return {
      top,
      bottom: top + height,
      left: 0,
      right: 200,
      width: 200,
      height,
      x: 0,
      y: top,
    } as DOMRect;
  }

  function setup(withBelow: boolean) {
    const root = document.createElement("div");
    root.innerHTML = "<user-message><p>needle</p></user-message>";
    const mount = document.createElement("div");
    const below = document.createElement("div");
    mount.append(below, root);
    document.body.appendChild(mount);
    mount.getBoundingClientRect = () => rect(10, 600);
    const ctrl = new MessageSearchController(root, mount, withBelow ? below : undefined);
    const box = mount.querySelector<HTMLElement>(".pi-search-box")!;
    return { mount, below, ctrl, box };
  }

  it("opens the box 4 px below the element, measured from the mount point's top", () => {
    const { below, ctrl, box } = setup(true);
    below.getBoundingClientRect = () => rect(10, 30);
    ctrl.open();
    expect(box.style.top).toBe("34px");
  });

  it("measures again on every open, so a moved element moves the box", () => {
    const { below, ctrl, box } = setup(true);
    below.getBoundingClientRect = () => rect(10, 30);
    ctrl.open();
    expect(box.style.top).toBe("34px");
    below.getBoundingClientRect = () => rect(50, 30);
    ctrl.open();
    expect(box.style.top).toBe("74px");
  });

  it("sets no inline top when no element is given", () => {
    const { below, ctrl, box } = setup(false);
    below.getBoundingClientRect = () => rect(10, 30);
    ctrl.open();
    expect(box.style.top).toBe("");
  });

  it("sets no inline top when the element has no height", () => {
    const { below, ctrl, box } = setup(true);
    below.getBoundingClientRect = () => rect(10, 0);
    ctrl.open();
    expect(box.style.top).toBe("");
  });
});

describe("MessageSearchController — Simple Mode", () => {
  function setup(inner: string, simpleMode: boolean) {
    const root = document.createElement("div");
    root.innerHTML = `<agent-interface${simpleMode ? ' class="simple-mode"' : ""}><assistant-message><div>${inner}</div></assistant-message></agent-interface>`;
    document.body.appendChild(root);
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const ctrl = new MessageSearchController(root, mount);
    const ui = root.querySelector("agent-interface") as HTMLElement;
    return { root, ctrl, ui };
  }

  const ANSWER_AND_TOOL =
    "<p>needle in the answer</p><tool-message><p>needle in the tool output</p></tool-message>";

  const TOOL_CARD_ROWS =
    "<p>answer</p><tool-message><p>tool output</p></tool-message>" +
    '<div data-pi-nested-for="c1"><span>needle in a nested call</span></div>' +
    '<button data-pi-diff-for="c1">needle in Show diff</button>';

  it("counts the answer and the tool output of one message while Simple Mode is off", () => {
    const { ctrl } = setup(ANSWER_AND_TOOL, false);
    ctrl.open();
    ctrl.setQuery("needle");
    expect(ctrl.matchCount).toBe(2);
  });

  it("counts only the answer of that message while Simple Mode is on, under either scope", () => {
    const { ctrl } = setup(ANSWER_AND_TOOL, true);
    ctrl.open();
    ctrl.setQuery("needle");
    expect(ctrl.matchCount).toBe(1);
    ctrl.setScope("all");
    expect(ctrl.matchCount).toBe(1);
  });

  it("keeps a tool row whose ask_user form waits for an answer and drops one whose form was answered", () => {
    const { ctrl } = setup(
      "<tool-message><p>needle waiting</p><pi-ask-user data-waiting></pi-ask-user></tool-message>" +
        "<tool-message><p>needle answered</p><pi-ask-user></pi-ask-user></tool-message>",
      true,
    );
    ctrl.open();
    ctrl.setQuery("needle");
    expect(ctrl.matchCount).toBe(1);
    ctrl.setQuery("needle waiting");
    expect(ctrl.matchCount).toBe(1);
  });

  it("counts the nested-call rows and the Show diff button under both scopes while off, and under neither while on", () => {
    const off = setup(TOOL_CARD_ROWS, false);
    off.ctrl.open();
    off.ctrl.setQuery("needle");
    expect(off.ctrl.matchCount).toBe(2);
    off.ctrl.setScope("all");
    expect(off.ctrl.matchCount).toBe(2);

    const on = setup(TOOL_CARD_ROWS, true);
    on.ctrl.open();
    on.ctrl.setQuery("needle");
    expect(on.ctrl.matchCount).toBe(0);
    on.ctrl.setScope("all");
    expect(on.ctrl.matchCount).toBe(0);
  });

  it("keeps the matches when Simple Mode changes while open, recounts on refresh(), and does nothing on refresh() once closed", () => {
    const { ctrl, ui } = setup(ANSWER_AND_TOOL, false);
    ctrl.open();
    ctrl.setQuery("needle");
    expect(ctrl.matchCount).toBe(2);
    ctrl.next();
    expect(ctrl.currentMatchIndex).toBe(1);

    ui.classList.add("simple-mode");
    expect(ctrl.matchCount).toBe(2);
    ctrl.refresh();
    expect(ctrl.matchCount).toBe(1);
    expect(ctrl.currentMatchIndex).toBe(0);

    ui.classList.remove("simple-mode");
    ctrl.refresh();
    expect(ctrl.matchCount).toBe(2);

    ctrl.close();
    ctrl.refresh();
    expect(ctrl.isOpen).toBe(false);
    expect(ctrl.matchCount).toBe(0);
  });

  it("leaves the tool rows out when the search root is the agent-interface that carries the class", () => {
    const ui = document.createElement("agent-interface");
    ui.innerHTML = `<assistant-message><div>${ANSWER_AND_TOOL}</div></assistant-message>`;
    document.body.appendChild(ui);
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const ctrl = new MessageSearchController(ui, mount);
    ctrl.open();
    ctrl.setQuery("needle");
    expect(ctrl.matchCount).toBe(2);

    ui.classList.add("simple-mode");
    ctrl.refresh();
    expect(ctrl.matchCount).toBe(1);
  });
});

describe("Simple Mode in the search and in the stylesheet", () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "webview.css"), "utf-8");
  const style = document.createElement("style");
  style.textContent = css;

  beforeEach(() => {
    document.head.appendChild(style);
  });

  afterEach(() => {
    style.remove();
  });

  it("counts a word under the all scope exactly when no element up to agent-interface is display: none", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<agent-interface class="simple-mode"><assistant-message><div>' +
      '<p id="w-kiwi">kiwi</p>' +
      '<tool-message><p id="w-plum">plum</p></tool-message>' +
      '<tool-message><p id="w-fig">fig</p><pi-ask-user data-waiting></pi-ask-user></tool-message>' +
      '<tool-message><p id="w-lime">lime</p><pi-ask-user></pi-ask-user></tool-message>' +
      '<div data-pi-nested-for="c1"><span id="w-pear">pear</span></div>' +
      '<button id="w-date" data-pi-diff-for="c1">date</button>' +
      "</div></assistant-message></agent-interface>";
    document.body.appendChild(root);
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const ctrl = new MessageSearchController(root, mount);
    ctrl.open();
    ctrl.setScope("all");

    const shown = (el: Element): boolean => {
      for (let cur: Element | null = el; cur && cur !== root; cur = cur.parentElement) {
        if (getComputedStyle(cur).display === "none") return false;
      }
      return true;
    };
    const rows = ["kiwi", "plum", "fig", "lime", "pear", "date"].map((word) => {
      ctrl.setQuery(word);
      return {
        word,
        searched: ctrl.matchCount > 0,
        shown: shown(document.getElementById(`w-${word}`)!),
      };
    });

    expect(rows.filter((r) => r.shown).map((r) => r.word)).toEqual(["kiwi", "fig"]);
    for (const r of rows) expect(r.searched, r.word).toBe(r.shown);
  });

  it("has four Simple Mode rules in the stylesheet: the three hidden kinds and the waiting-form exception", () => {
    expect(
      css.split("agent-interface.simple-mode").length - 1,
      "a Simple Mode rule of webview.css changed: update SIMPLE_MODE_* in message-search.ts and the elements of the test above",
    ).toBe(4);
  });
});

describe("installMessageSearch", () => {
  it("opens the search box on Ctrl+F", () => {
    const root = document.createElement("div");
    root.innerHTML = "<user-message><p>hi</p></user-message>";
    document.body.appendChild(root);
    const mount = document.createElement("div");
    document.body.appendChild(mount);

    const ctrl = installMessageSearch(root, mount);
    expect(ctrl.isOpen).toBe(false);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }),
    );
    expect(ctrl.isOpen).toBe(true);
  });
});
