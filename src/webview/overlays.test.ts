// @vitest-environment happy-dom
import { CURSOR_MARKER, Input } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildExtRegionStyle,
  ExtRegion,
  FIT_MIN_FONT_PX,
  fitFontSize,
  OverlayConfirm,
  OverlayCustom,
  OverlayDiffView,
  OverlayFilePreview,
  OverlayInfo,
  OverlayInput,
  OverlayList,
  OverlayMarkdownDoc,
  OverlayTree,
} from "./overlays.ts";
import type { TreeNodeDTO } from "./protocol.ts";

describe("OverlayInput with a sign-in link", () => {
  const url = "https://provider.test/authorize?state=1";
  const button = (o: OverlayInput, text: string) =>
    Array.from(o.el.querySelectorAll("button")).find((b) => b.textContent === text);
  const linkRow = (o: OverlayInput) => o.el.querySelector<HTMLElement>(".overlay-input-link")!;

  function make(link?: { url: string }) {
    const posted: unknown[] = [];
    const o = new OverlayInput((m) => posted.push(m));
    o.open("i1", "Paste the code", undefined, false, undefined, false, false, link);
    return { o, posted };
  }

  it("draws the URL, and Open posts open_external with it", () => {
    const { o, posted } = make({ url });

    expect(linkRow(o).style.display).toBe("block");
    expect(linkRow(o).textContent).toContain(url);
    expect(posted).toEqual([]);
    button(o, "Open")!.click();

    expect(posted).toEqual([{ kind: "open_external", url }]);
    expect(o.isOpen).toBe(true);
  });

  it("draws no link for an input without one, or for a URL that may not be opened", () => {
    for (const link of [undefined, { url: "javascript:alert(1)" }]) {
      const { o } = make(link);
      expect(linkRow(o).style.display).toBe("none");
      expect(button(o, "Open")).toBeUndefined();
    }
  });

  it("drops the link when the next input is opened", () => {
    const { o } = make({ url });

    o.open("i2", "API key");

    expect(linkRow(o).style.display).toBe("none");
    expect(linkRow(o).textContent).toBe("");
  });

  it("says to select the URL where there is no clipboard", async () => {
    vi.stubGlobal("navigator", {});
    const { o } = make({ url });

    const copy = button(o, "Copy URL")!;
    copy.click();

    await vi.waitFor(() => expect(copy.textContent).toBe("Copy failed, select the URL"));
    vi.unstubAllGlobals();
  });
});

describe("OverlayCustom (b:36)", () => {
  function make() {
    const posted: unknown[] = [];
    const o = new OverlayCustom((m) => posted.push(m));
    document.body.appendChild(o.el);
    return { o, posted };
  }

  it("tracks the currently-shown overlayId (the id a close is gated against)", () => {
    const { o } = make();
    expect(o.isOpen).toBe(false);
    o.open("A", ["hi"]);
    expect(o.isOpen).toBe(true);
    expect(o.overlayId).toBe("A");
  });

  it("posts ext_custom_dismiss for the OLD id when a new overlay replaces it", () => {
    const { o, posted } = make();
    o.open("A", ["a"]);
    o.open("B", ["b"]);
    expect(o.overlayId).toBe("B");
    const dismisses = posted.filter(
      (m): m is { kind: string; overlayId: string } =>
        typeof m === "object" && m !== null && (m as any).kind === "ext_custom_dismiss",
    );
    expect(dismisses).toHaveLength(1);
    expect(dismisses[0]!.overlayId).toBe("A");
  });

  it("does not post a dismiss when re-opening the SAME id (no spurious reap)", () => {
    const { o, posted } = make();
    o.open("A", ["a"]);
    o.open("A", ["a2"]);
    const dismisses = posted.filter(
      (m) => typeof m === "object" && m !== null && (m as any).kind === "ext_custom_dismiss",
    );
    expect(dismisses).toHaveLength(0);
  });

  it("does not post a dismiss for the first open (nothing to replace)", () => {
    const { o, posted } = make();
    o.open("A", ["a"]);
    const dismisses = posted.filter(
      (m) => typeof m === "object" && m !== null && (m as any).kind === "ext_custom_dismiss",
    );
    expect(dismisses).toHaveLength(0);
  });

  it("close only fires for the matching id — the gate the receiver applies (b:36)", () => {
    const { o } = make();
    o.open("A", ["a"]);
    o.open("B", ["b"]);
    const staleId = "A";
    if (o.overlayId === staleId) o.close();
    expect(o.isOpen).toBe(true);
    const liveId = "B";
    if (o.overlayId === liveId) o.close();
    expect(o.isOpen).toBe(false);
  });
});

describe("OverlayCustom paste", () => {
  function make() {
    const posted: any[] = [];
    const o = new OverlayCustom((m) => posted.push(m));
    document.body.appendChild(o.el);
    return { o, posted };
  }

  const keydown = (init: KeyboardEventInit) =>
    new KeyboardEvent("keydown", { cancelable: true, bubbles: true, ...init });

  const pasteEvent = (text: string | null) => {
    const e = new Event("paste", { cancelable: true, bubbles: true });
    Object.defineProperty(e, "clipboardData", {
      value:
        text === null ? null : { getData: (type: string) => (type === "text/plain" ? text : "") },
    });
    return e as ClipboardEvent;
  };

  const keyPosts = (posted: any[]) => posted.filter((m) => m.kind === "ext_overlay_key");
  const pastePosts = (posted: any[]) => posted.filter((m) => m.kind === "ext_overlay_paste");

  it.each([
    ["Ctrl+V", { key: "v", ctrlKey: true }],
    ["Cmd+V", { key: "v", metaKey: true }],
    ["Ctrl+Shift+V", { key: "V", ctrlKey: true, shiftKey: true }],
    ["Shift+Insert", { key: "Insert", shiftKey: true }],
  ] as const)("leaves %s to the browser so a paste event follows", (_name, init) => {
    const { o, posted } = make();
    o.open("A", ["row"]);
    const e = keydown(init);
    let reachedLaterListener = false;
    document.body.addEventListener(
      "keydown",
      () => {
        reachedLaterListener = true;
      },
      { once: true },
    );

    o.el.dispatchEvent(e);

    expect(e.defaultPrevented).toBe(false);
    expect(keyPosts(posted)).toEqual([]);
    expect(reachedLaterListener).toBe(true);
  });

  it("captures every other key chord, including Ctrl+C, a plain v and AltGr+V, while leaving Ctrl+V alone", () => {
    const { o, posted } = make();
    o.open("A", ["row"]);

    for (const init of [
      { key: "c", ctrlKey: true },
      { key: "v" },
      { key: "v", ctrlKey: true, altKey: true },
      { key: "Insert" },
    ]) {
      const e = keydown(init);
      o.handleKey(e);
      expect(e.defaultPrevented, JSON.stringify(init)).toBe(true);
    }
    const paste = keydown({ key: "v", ctrlKey: true });
    o.handleKey(paste);

    expect(paste.defaultPrevented).toBe(false);
    expect(keyPosts(posted).map((m) => m.key)).toEqual(["c", "v", "v", "Insert"]);
  });

  it("posts the clipboard text of a paste as ext_overlay_paste for the shown overlay", () => {
    const { o, posted } = make();
    o.open("A", ["row"]);
    const e = pasteEvent("https://example.com/x");

    o.handlePaste(e);

    expect(pastePosts(posted)).toEqual([
      { kind: "ext_overlay_paste", overlayId: "A", text: "https://example.com/x" },
    ]);
    expect(e.defaultPrevented).toBe(true);
  });

  it("posts nothing for a paste without text and while no overlay is open", () => {
    const { o, posted } = make();
    const closed = pasteEvent("text");
    o.handlePaste(closed);
    o.open("A", ["row"]);
    o.handlePaste(pasteEvent(""));
    o.handlePaste(pasteEvent(null));

    expect(pastePosts(posted)).toEqual([]);
    expect(closed.defaultPrevented).toBe(false);
  });

  it("targets the overlay that is shown now after a replacement", () => {
    const { o, posted } = make();
    o.open("A", ["a"]);
    o.open("B", ["b"]);

    o.handlePaste(pasteEvent("x"));

    expect(pastePosts(posted).map((m) => m.overlayId)).toEqual(["B"]);
  });

  it("shows the lines of a focused pi-tui Input without the cursor marker or escapes", () => {
    const { o } = make();
    const input = new Input();
    input.focused = true;
    input.setValue("typed");

    o.open("A", input.render(40));

    const shown = o.el.querySelector("pre")?.textContent ?? "";
    expect(input.render(40).join("\n")).toContain(CURSOR_MARKER);
    expect(shown).toContain("typed");
    expect(shown).not.toContain("_pi:c");
    expect(shown).not.toContain("\x1b");
  });
});

describe("OverlayCustom copy of a selection", () => {
  function make() {
    const posted: any[] = [];
    const o = new OverlayCustom((m) => posted.push(m));
    document.body.appendChild(o.el);
    o.open("A", ["first row", "second row"]);
    return { o, posted };
  }

  const keydown = (init: KeyboardEventInit) =>
    new KeyboardEvent("keydown", { cancelable: true, bubbles: true, ...init });

  const keyPosts = (posted: any[]) => posted.filter((m) => m.kind === "ext_overlay_key");

  const selectTextOf = (node: Node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const sel = document.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
  };

  const selectInside = (o: OverlayCustom) => selectTextOf(o.el.querySelector("pre")!);

  const outsideNodes: HTMLElement[] = [];
  const outsideText = () => {
    const p = document.createElement("p");
    p.textContent = "text outside the overlay";
    document.body.appendChild(p);
    outsideNodes.push(p);
    return p;
  };

  afterEach(() => {
    document.getSelection()?.removeAllRanges();
    for (const n of outsideNodes.splice(0)) n.remove();
  });

  it.each([
    ["Ctrl+C", { key: "c", ctrlKey: true }],
    ["Cmd+C", { key: "c", metaKey: true }],
    ["Ctrl+Insert", { key: "Insert", ctrlKey: true }],
  ] as const)("leaves %s to the browser while text of the overlay is selected", (_name, init) => {
    const { o, posted } = make();
    selectInside(o);
    const e = keydown(init);
    let reachedLaterListener = false;
    document.body.addEventListener(
      "keydown",
      () => {
        reachedLaterListener = true;
      },
      { once: true },
    );

    o.el.dispatchEvent(e);

    expect(e.defaultPrevented).toBe(false);
    expect(keyPosts(posted)).toEqual([]);
    expect(reachedLaterListener).toBe(true);
  });

  it("leaves Ctrl+C to the browser when the selection ends on the backdrop of the overlay", () => {
    const { o, posted } = make();
    const sel = document.getSelection()!;
    sel.setBaseAndExtent(o.el.querySelector("pre")!.firstChild!, 0, o.el, o.el.childNodes.length);
    const e = keydown({ key: "c", ctrlKey: true });

    o.handleKey(e);

    expect(e.defaultPrevented).toBe(false);
    expect(keyPosts(posted)).toEqual([]);
  });

  it.each([
    ["Ctrl+Shift+C", { key: "C", ctrlKey: true, shiftKey: true }],
    ["Cmd+Shift+C", { key: "C", metaKey: true, shiftKey: true }],
    ["AltGr+C", { key: "c", ctrlKey: true, altKey: true }],
  ] as const)("still captures %s while text of the overlay is selected", (_name, init) => {
    const { o, posted } = make();
    selectInside(o);
    const e = keydown(init);

    o.handleKey(e);

    expect(e.defaultPrevented).toBe(true);
    expect(keyPosts(posted).map((m) => m.key)).toEqual([init.key]);
  });

  it.each([
    ["Ctrl+C", { key: "c", ctrlKey: true }],
    ["Cmd+C", { key: "c", metaKey: true }],
    ["Ctrl+Insert", { key: "Insert", ctrlKey: true }],
  ] as const)("captures %s and sends it on when nothing is selected", (_name, init) => {
    const { o, posted } = make();
    document.getSelection()!.removeAllRanges();
    const e = keydown(init);

    o.handleKey(e);

    expect(e.defaultPrevented).toBe(true);
    expect(keyPosts(posted)).toEqual([
      {
        kind: "ext_overlay_key",
        overlayId: "A",
        key: init.key,
        modifiers: {
          ctrl: "ctrlKey" in init,
          alt: false,
          shift: false,
          meta: "metaKey" in init,
        },
      },
    ]);
  });

  it("captures Ctrl+C when the selection is collapsed inside the overlay", () => {
    const { o, posted } = make();
    const text = o.el.querySelector("pre")!.firstChild!;
    document.getSelection()!.setBaseAndExtent(text, 2, text, 2);
    const e = keydown({ key: "c", ctrlKey: true });

    o.handleKey(e);

    expect(e.defaultPrevented).toBe(true);
    expect(keyPosts(posted).map((m) => m.key)).toEqual(["c"]);
  });

  it("captures Ctrl+C when the selected text is outside the overlay", () => {
    const { o, posted } = make();
    selectTextOf(outsideText());
    const e = keydown({ key: "c", ctrlKey: true });

    o.handleKey(e);

    expect(e.defaultPrevented).toBe(true);
    expect(keyPosts(posted).map((m) => m.key)).toEqual(["c"]);
  });
});

describe("OverlayCustom cursor of a pi-tui Input", () => {
  function make() {
    const o = new OverlayCustom(() => {});
    document.body.appendChild(o.el);
    return { o };
  }

  const reversedCells = (o: OverlayCustom) =>
    Array.from(o.el.querySelectorAll("pre .ansi-reverse")).map((el) => el.textContent);

  const typeInto = (input: Input, text: string) => {
    for (const ch of text) input.handleInput(ch);
  };

  const shownText = (o: OverlayCustom) => o.el.querySelector("pre")?.textContent ?? "";

  it("shows the blank cell after the value as a reversed cell", () => {
    const { o } = make();
    const input = new Input();
    input.focused = true;
    typeInto(input, "typed");

    o.open("A", input.render(40));

    expect(reversedCells(o)).toEqual([" "]);
  });

  it("shows the character under the cursor as the reversed cell", () => {
    const { o } = make();
    const input = new Input();
    input.focused = true;
    input.setValue("abc");
    input.handleInput("\x01");

    o.open("A", input.render(40));

    expect(reversedCells(o)).toEqual(["a"]);
  });

  it("shows the cursor of an Input that has no focus, which pi-tui draws all the same", () => {
    const { o } = make();
    const input = new Input();
    typeInto(input, "typed");

    o.open("A", input.render(40));

    expect(reversedCells(o)).toEqual([" "]);
  });

  it("moves the reversed cell when the overlay is updated", () => {
    const { o } = make();
    const input = new Input();
    input.focused = true;
    input.setValue("abc");
    o.open("A", input.render(40));

    input.handleInput("\x01");
    o.updateContent(input.render(40));

    expect(reversedCells(o)).toEqual(["a"]);
  });

  it("leaves the text of the overlay as the stripped lines", () => {
    const { o } = make();
    const input = new Input();
    input.focused = true;
    typeInto(input, "typed");
    const lines = input.render(40);

    o.open("A", lines);

    expect(shownText(o)).toBe(
      lines
        .join("\n")
        .replace(CURSOR_MARKER, "")
        .replace(/\x1b_pi:\/?fc\x07/g, "")
        .replace(/\x1b\[\d+m/g, ""),
    );
  });

  it("shows no reversed cell for lines without reverse video", () => {
    const { o } = make();

    o.open("A", ["plain", "\x1b[31mred\x1b[0m"]);

    expect(reversedCells(o)).toEqual([]);
    expect(shownText(o)).toBe("plain\nred");
  });

  it("builds the reversed cell from text nodes, never from markup in the line", () => {
    const { o } = make();

    o.open("A", ["\x1b[7m<img src=x onerror=alert(1)>\x1b[27m"]);

    expect(o.el.querySelector("pre img")).toBeNull();
    expect(reversedCells(o)).toEqual(["<img src=x onerror=alert(1)>"]);
  });
});

describe("OverlayCustom colors", () => {
  function make() {
    const o = new OverlayCustom(() => {});
    document.body.appendChild(o.el);
    return { o };
  }

  const spans = (o: OverlayCustom) => Array.from(o.el.querySelectorAll<HTMLElement>("pre span"));

  it("shows the text of a colored run in its color and the rest unstyled", () => {
    const { o } = make();

    o.open("A", ["\x1b[38;2;1;2;3mred\x1b[0m plain"]);

    expect(o.el.querySelector("pre")?.textContent).toBe("red plain");
    expect(spans(o).map((s) => [s.textContent, s.style.color])).toEqual([["red", "rgb(1, 2, 3)"]]);
  });

  it("shows a bold run in bold", () => {
    const { o } = make();

    o.open("A", ["\x1b[1mhead\x1b[22m tail"]);

    expect(spans(o).map((s) => [s.textContent, s.style.fontWeight])).toEqual([["head", "bold"]]);
  });

  it("keeps the reversed cell findable when it has a color", () => {
    const { o } = make();

    o.open("A", ["\x1b[38;2;1;2;3m\x1b[7mc\x1b[27m\x1b[0mx"]);

    expect(
      Array.from(o.el.querySelectorAll("pre .ansi-reverse")).map((el) => el.textContent),
    ).toEqual(["c"]);
  });

  it("shows an OSC 8 link as an anchor that names its target and cannot navigate", () => {
    const { o } = make();

    o.open("A", ["\x1b]8;;https://example.test/login\x1b\\Open\x1b]8;;\x1b\\"]);

    const a = o.el.querySelector("pre a");
    expect(a?.textContent).toBe("Open");
    expect(a?.getAttribute("data-href")).toBe("https://example.test/login");
    expect(a?.getAttribute("title")).toBe("https://example.test/login");
    expect(a?.hasAttribute("href")).toBe(false);
  });

  it("shows the colors of an update in place of the earlier ones", () => {
    const { o } = make();
    o.open("A", ["\x1b[38;2;1;2;3mold\x1b[0m"]);

    o.updateContent(["new"]);

    expect(spans(o)).toEqual([]);
    expect(o.el.querySelector("pre")?.textContent).toBe("new");
  });
});

describe("buildExtRegionStyle", () => {
  it("header variant: muted 11px face, border-bottom", () => {
    const css = buildExtRegionStyle("header");
    expect(css).toContain("font-size:11px");
    expect(css).toContain("color:var(--muted-foreground, oklch(0.55 0 0))");
    expect(css).toContain("border-bottom:1px solid var(--border, oklch(0.25 0 0))");
    expect(css).not.toContain("border-top:");
  });

  it("footer variant: muted 11px face, border-top", () => {
    const css = buildExtRegionStyle("footer");
    expect(css).toContain("font-size:11px");
    expect(css).toContain("border-top:1px solid var(--border, oklch(0.25 0 0))");
    expect(css).not.toContain("border-bottom:");
  });

  it("editor variant: input-surface font-size var (not hardcoded), border-top (F1)", () => {
    const css = buildExtRegionStyle("editor");
    expect(css).toContain("font-size:var(--vscode-editor-font-size, 13px)");
    expect(css).not.toContain("font-size:13px;");
    expect(css).toContain("color:var(--foreground, oklch(0.9 0 0))");
    expect(css).toContain("border-top:1px solid var(--border, oklch(0.25 0 0))");
  });
});

describe("ExtRegion", () => {
  it("strips raw ANSI from update() output instead of showing literal escapes", () => {
    const r = new ExtRegion("ext-footer-area", "footer");
    r.update(["\x1b[31mred\x1b[0m:50"]);
    expect(r.el.textContent).toBe("red:50");
    expect(r.el.style.display).toBe("block");
  });

  it("shows the colors of a line", () => {
    const r = new ExtRegion("ext-footer-area", "footer");
    r.update(["\x1b[38;2;1;2;3mred\x1b[0m:50"]);
    const spans = Array.from(r.el.querySelectorAll<HTMLElement>("span"));
    expect(spans.map((s) => [s.textContent, s.style.color])).toEqual([["red", "rgb(1, 2, 3)"]]);
    expect(r.el.textContent).toBe("red:50");
  });

  it("does not draw reversed cells, since nothing in the region takes input", () => {
    const r = new ExtRegion("ext-editor-area", "editor");
    r.update(["> ab\x1b[7m \x1b[27m"]);
    expect(r.el.querySelector(".ansi-reverse")).toBeNull();
    expect(r.el.textContent).toBe("> ab ");
  });

  it("hides on null (clear)", () => {
    const r = new ExtRegion("ext-footer-area", "footer");
    r.update(["visible"]);
    expect(r.el.style.display).toBe("block");
    r.update(null);
    expect(r.el.style.display).toBe("none");
    expect(r.el.textContent).toBe("");
  });

  it("hides on an empty (non-null) render instead of showing an empty muted card (F3)", () => {
    const r = new ExtRegion("ext-footer-area", "footer");
    r.update([]);
    expect(r.el.style.display).toBe("none");
    r.update([""]);
    expect(r.el.style.display).toBe("none");
  });

  it("hides when content strips down to nothing (control sequences only)", () => {
    const r = new ExtRegion("ext-footer-area", "footer");
    r.update(["\x1b[0m"]);
    expect(r.el.style.display).toBe("none");
    expect(r.el.textContent).toBe("");
  });
});

describe("OverlayTree opens with the initial filter of the treeFilterMode setting", () => {
  const NODES: TreeNodeDTO[] = [
    {
      id: "u1",
      parentId: null,
      type: "message",
      role: "user",
      text: "ask",
      isLeaf: false,
      childCount: 1,
    },
    {
      id: "a1",
      parentId: "u1",
      type: "message",
      role: "assistant",
      text: "reply",
      isLeaf: true,
      childCount: 0,
    },
  ];

  function open(filterMode?: string) {
    const t = new OverlayTree(() => {});
    document.body.appendChild(t.el);
    (t as any).open(NODES, "a1", filterMode);
    return { t, select: t.el.querySelector("select") as HTMLSelectElement };
  }
  const rowCount = (t: OverlayTree) => t.el.querySelectorAll("[data-vi]").length;

  it("applies the filter the host sends, and shows it in the filter select", () => {
    const { t, select } = open("user-only");

    expect(select.value).toBe("user-only");
    expect(rowCount(t)).toBe(1);
  });

  it("starts from the default filter when the host sends none, and ignores an unknown one", () => {
    const withNone = open();
    const withUnknown = open("sideways");

    expect(withNone.select.value).toBe("default");
    expect(withUnknown.select.value).toBe("default");
    expect(rowCount(withNone.t)).toBe(2);
  });

  it("goes back to the setting each time it is opened, not to the filter chosen last", () => {
    const { t, select } = open("user-only");
    select.value = "all";
    select.dispatchEvent(new Event("change"));
    expect(rowCount(t)).toBe(2);

    (t as any).open(NODES, "a1", "user-only");

    expect(select.value).toBe("user-only");
    expect(rowCount(t)).toBe(1);
  });
});

describe("OverlayTree.close (D-k-2)", () => {
  function makeTree() {
    const posted: unknown[] = [];
    const t = new OverlayTree((m) => posted.push(m));
    document.body.appendChild(t.el);
    return { t, posted };
  }

  const NODES: TreeNodeDTO[] = [
    { id: "n1", parentId: null, type: "message", text: "hello", isLeaf: true, childCount: 0 },
  ];

  it("posts tree_abort_summary and clears summaryTargetId when closed mid-summary", () => {
    const { t, posted } = makeTree();
    t.open(NODES, "n1");
    t.handleKey(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true }));
    const navigatePosts = posted.filter(
      (m): m is { kind: string } =>
        typeof m === "object" &&
        m !== null &&
        (m as { kind?: unknown }).kind === "tree_navigate_with_summary",
    );
    expect(navigatePosts).toHaveLength(1);

    t.close();
    const abortPosts = posted.filter(
      (m): m is { kind: string } =>
        typeof m === "object" &&
        m !== null &&
        (m as { kind?: unknown }).kind === "tree_abort_summary",
    );
    expect(abortPosts).toHaveLength(1);
  });

  it("does not post tree_abort_summary when there is no pending summary", () => {
    const { t, posted } = makeTree();
    t.open(NODES, "n1");
    t.close();
    const abortPosts = posted.filter(
      (m): m is { kind: string } =>
        typeof m === "object" &&
        m !== null &&
        (m as { kind?: unknown }).kind === "tree_abort_summary",
    );
    expect(abortPosts).toHaveLength(0);
  });

  const kindsOf = (posted: unknown[]) => posted.map((m) => (m as { kind?: unknown }).kind);
  const summarizeButton = (t: OverlayTree) =>
    t.el.querySelector<HTMLButtonElement>('button[title="Summarize this branch"]')!;

  it("posts tree_abort_summary when the tree is closed after the S button started a summary", () => {
    const { t, posted } = makeTree();
    t.open(NODES, "n1");

    summarizeButton(t).click();
    t.close();

    expect(kindsOf(posted)).toEqual(["tree_summarize_branch", "tree_abort_summary"]);
    expect(posted[0]).toMatchObject({ leafId: "n1" });
  });

  it("posts tree_abort_summary once when Escape closes the tree after the S button started a summary", () => {
    const { t, posted } = makeTree();
    t.open(NODES, "n1");

    summarizeButton(t).click();
    t.handleKey(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(kindsOf(posted)).toEqual(["tree_summarize_branch", "tree_abort_summary"]);
  });

  it.each(["complete", "cancelled"] as const)("shows the held %s notice", (state) => {
    const { t } = makeTree();
    t.reshow(NODES, "n1", undefined, { kind: "branch", targetId: "n1", state }, "session-A");

    const status = Array.from(t.el.querySelectorAll<HTMLElement>("div")).find(
      (el) => el.textContent === `Summary ${state}.`,
    )!;
    expect(status.style.display).toBe("block");
    t.el.remove();
  });

  it("posts nothing more on close once the summary of the S button has finished or been cancelled", () => {
    const finished = makeTree();
    finished.t.open(NODES, "n1");
    summarizeButton(finished.t).click();
    finished.t.showSummaryComplete();
    finished.t.close();

    const cancelled = makeTree();
    cancelled.t.open(NODES, "n1");
    summarizeButton(cancelled.t).click();
    cancelled.t.showSummaryCancelled();
    cancelled.t.close();

    expect(kindsOf(finished.posted)).toEqual(["tree_summarize_branch"]);
    expect(kindsOf(cancelled.posted)).toEqual(["tree_summarize_branch"]);
  });
});

describe("OverlayInfo card", () => {
  it("scrolls inside 80vh when its body is longer than the screen", () => {
    const info = new OverlayInfo();
    document.body.appendChild(info.el);
    info.open("Session tree", "line\n".repeat(500));

    const card = info.el.querySelector<HTMLElement>(".overlay-info")!;

    expect(card.style.maxHeight).toBe("80vh");
    expect(card.style.overflow).toBe("auto");
    expect(card.textContent).toContain("line");
  });

  it("closes on Escape and ignores other keys", () => {
    const info = new OverlayInfo();
    document.body.appendChild(info.el);
    info.open("Session tree", "body");

    info.handleKey(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(info.isOpen).toBe(true);
    info.handleKey(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(info.isOpen).toBe(false);
  });

  it("is drawn above an extension overlay that stays open", () => {
    const info = new OverlayInfo();
    const custom = new OverlayCustom(() => {});

    const infoLevel = Number(info.el.style.zIndex);
    const customLevel = Number(custom.el.style.zIndex);

    expect(customLevel).toBeGreaterThan(0);
    expect(infoLevel).toBeGreaterThan(customLevel);
  });
});

describe("OverlayInfo Copy button", () => {
  const BODY = "first line\nsecond line";

  function openCard(body = BODY, copyText: string | undefined = body) {
    const info = new OverlayInfo();
    document.body.appendChild(info.el);
    info.open("Copy", body, copyText);
    const buttons = Array.from(info.el.querySelectorAll<HTMLButtonElement>("button"));
    const copyButton = buttons.find((button) => button.textContent === "Copy")!;
    return { info, copyButton };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const selected = () => document.getSelection()?.toString() ?? "";

  afterEach(() => {
    vi.restoreAllMocks();
    document.getSelection()?.removeAllRanges();
    document.body.innerHTML = "";
  });

  it("writes the whole text to copy, not the body the card shows", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const { copyButton } = openCard("the first part", "the first part and the rest");

    copyButton.click();
    await settle();

    expect(writeText).toHaveBeenCalledWith("the first part and the rest");
  });

  it("shows Copied! and selects nothing when the clipboard takes the text", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const { copyButton } = openCard();

    copyButton.click();
    await settle();

    expect(copyButton.textContent).toBe("Copied!");
    expect(selected()).toBe("");
  });

  it("selects the body and tells to copy by hand when the clipboard refuses the text", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    const { copyButton } = openCard();

    copyButton.click();
    await settle();

    expect(selected()).toBe(BODY);
    expect(copyButton.textContent).toContain("by hand");
  });

  it("selects the body and tells to copy by hand when the browser has no clipboard", async () => {
    vi.spyOn(navigator, "clipboard", "get").mockReturnValue(undefined as never);
    const { copyButton } = openCard();

    copyButton.click();
    await settle();

    expect(selected()).toBe(BODY);
    expect(copyButton.textContent).toContain("by hand");
  });

  it("selects the body when the clipboard throws at once instead of refusing later", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(() => {
      throw new Error("not allowed");
    });
    const { copyButton } = openCard();

    copyButton.click();
    await settle();

    expect(selected()).toBe(BODY);
    expect(copyButton.textContent).toContain("by hand");
  });

  it("shows Copy again when the card is opened for another text after a failure", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    const { info, copyButton } = openCard();
    copyButton.click();
    await settle();

    info.open("Copy", "another text", "another text");

    expect(copyButton.textContent).toBe("Copy");
  });
});

describe("OverlayTree picks where a selected row moves the session", () => {
  const msg = (
    id: string,
    parentId: string | null,
    role: string,
    text: string,
    childCount: number,
  ): TreeNodeDTO => ({
    id,
    parentId,
    type: "message",
    role,
    text,
    isLeaf: childCount === 0,
    childCount,
  });

  const NODES: TreeNodeDTO[] = [
    msg("u1", null, "user", "first question", 1),
    msg("a1", "u1", "assistant", "first answer", 3),
    msg("u2", "a1", "user", "second question", 1),
    msg("a2", "u2", "assistant", "second answer", 0),
    msg("u3", "a1", "user", "third question", 1),
    msg("a3", "u3", "assistant", "third answer", 0),
    msg("u4", "a1", "user", "fourth question", 0),
  ];

  function openTree(nodes: TreeNodeDTO[], leafId: string, filterMode?: string) {
    const posted: unknown[] = [];
    const t = new OverlayTree((m) => posted.push(m));
    document.body.appendChild(t.el);
    t.open(nodes, leafId, filterMode);
    return { t, posted };
  }

  function rowOf(t: OverlayTree, text: string): HTMLElement {
    const row = Array.from(t.el.querySelectorAll<HTMLElement>("[data-vi]")).find((el) =>
      el.textContent?.includes(text),
    );
    expect(row, `row "${text}" is rendered`).toBeDefined();
    return row!;
  }

  function click(t: OverlayTree, text: string): void {
    rowOf(t, text).dispatchEvent(new MouseEvent("click"));
  }

  const navigations = (posted: unknown[]) =>
    posted.filter((m) => {
      const kind = (m as { kind?: unknown }).kind;
      return kind === "tree_navigate" || kind === "tree_navigate_with_summary";
    });

  it("passes the id of a user message on another branch, to land on its parent", () => {
    const answered = openTree(NODES, "a2");
    click(answered.t, "third question");
    const unanswered = openTree(NODES, "a2");
    click(unanswered.t, "fourth question");

    expect(navigations(answered.posted)).toEqual([
      { kind: "tree_navigate", targetId: "u3", scrollToId: "a1" },
    ]);
    expect(navigations(unanswered.posted)).toEqual([
      { kind: "tree_navigate", targetId: "u4", scrollToId: "a1" },
    ]);
  });

  it("still moves to the end of another branch from its assistant row", () => {
    const { t, posted } = openTree(NODES, "a2");
    click(t, "third answer");

    expect(navigations(posted)).toEqual([
      { kind: "tree_navigate", targetId: "a3", scrollToId: "a3" },
    ]);
  });

  it("only scrolls for rows on the current branch, a user message included", () => {
    const user = openTree(NODES, "a2");
    click(user.t, "second question");
    const assistant = openTree(NODES, "a2");
    click(assistant.t, "first answer");

    expect(navigations(user.posted)).toEqual([]);
    expect(navigations(assistant.posted)).toEqual([]);
  });

  it("gives no scroll target for a user message at the root of another branch", () => {
    const roots: TreeNodeDTO[] = [
      msg("r1", null, "user", "rooted question", 1),
      msg("ra1", "r1", "assistant", "rooted answer", 0),
      msg("r2", null, "user", "other root question", 0),
    ];
    const { t, posted } = openTree(roots, "ra1");
    click(t, "other root question");

    expect(navigations(posted)).toEqual([{ kind: "tree_navigate", targetId: "r2" }]);
    expect((navigations(posted)[0] as { scrollToId?: unknown }).scrollToId).toBeUndefined();
  });

  it("posts the same move for Enter as for a click, and the row's id for Shift+Enter", () => {
    const enter = openTree(NODES, "a2");
    rowOf(enter.t, "third question").dispatchEvent(new MouseEvent("mouseenter"));
    enter.t.handleKey(new KeyboardEvent("keydown", { key: "Enter" }));
    const summary = openTree(NODES, "a2");
    rowOf(summary.t, "third question").dispatchEvent(new MouseEvent("mouseenter"));
    summary.t.handleKey(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true }));

    expect(navigations(enter.posted)).toEqual([
      { kind: "tree_navigate", targetId: "u3", scrollToId: "a1" },
    ]);
    expect(navigations(summary.posted)).toEqual([
      { kind: "tree_navigate_with_summary", targetId: "u3" },
    ]);
  });

  it("moves the same way when the tree is open with the user-only filter", () => {
    const { t, posted } = openTree(NODES, "a2", "user-only");
    click(t, "third question");

    expect(navigations(posted)).toEqual([
      { kind: "tree_navigate", targetId: "u3", scrollToId: "a1" },
    ]);
  });
});

describe("OverlayList close notification", () => {
  function make() {
    const closed: number[] = [];
    const selected: string[] = [];
    const o = new OverlayList<{ id: string; label: string }>(
      {
        id: "test-picker",
        dismissOnOutsideClick: false,
        matchText: (it, q) => it.label.toLowerCase().includes(q),
        renderItem: (it) => {
          const el = document.createElement("div");
          el.textContent = it.label;
          return el;
        },
        onSelect: (it) => {
          o.close();
          selected.push(it.id);
        },
      },
      true,
    );
    o.onClose = () => closed.push(1);
    document.body.appendChild(o.el);
    return { o, closed, selected };
  }
  it("opens with an initial search term already applied", () => {
    const { o } = make();
    const items = [
      { id: "a", label: "claude sonnet" },
      { id: "b", label: "gpt mini" },
      { id: "c", label: "claude haiku" },
    ];

    o.open(items, "claude");

    expect(o.count).toBe(2);
    expect(o.el.querySelector("input")!.value).toBe("claude");

    o.open(items);

    expect(o.count).toBe(3);
    expect(o.el.querySelector("input")!.value).toBe("");
  });

  function pressEscape(o: OverlayList<{ id: string; label: string }>) {
    const input = o.el.querySelector("input")!;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  }

  it("notifies its close handler when Escape reaches the filter input", () => {
    const { o, closed } = make();
    o.open([{ id: "a", label: "alpha" }]);
    expect(closed).toHaveLength(0);
    pressEscape(o);
    expect(o.isOpen).toBe(false);
    expect(closed).toHaveLength(1);
  });

  it("notifies its close handler when an item is accepted, so no close path skips it", () => {
    const { o, closed, selected } = make();
    o.open([{ id: "a", label: "alpha" }]);
    o.accept();
    expect(selected).toEqual(["a"]);
    expect(closed).toHaveLength(1);
  });

  it("does not notify the close handler merely on open", () => {
    const { o, closed } = make();
    o.open([{ id: "a", label: "alpha" }]);
    expect(o.isOpen).toBe(true);
    expect(closed).toHaveLength(0);
  });

  it("updates only an open picker without losing its search, focus, or selection", () => {
    const { o } = make();
    o.open([
      { id: "a", label: "alpha" },
      { id: "b", label: "beta" },
      { id: "c", label: "betamax" },
    ]);
    const input = o.el.querySelector("input")!;
    input.value = "bet";
    input.dispatchEvent(new Event("input"));
    o.moveDown();
    input.focus();
    expect(o.selected?.id).toBe("c");

    expect(
      o.update(
        [
          { id: "c", label: "betamax" },
          { id: "b", label: "beta" },
          { id: "d", label: "better" },
        ],
        (item) => item.id,
      ),
    ).toBe(true);
    expect(input.value).toBe("bet");
    expect(document.activeElement).toBe(input);
    expect(o.selected?.id).toBe("c");

    o.close();
    expect(o.update([{ id: "d", label: "better" }], (item) => item.id)).toBe(false);
    expect(o.isOpen).toBe(false);
  });
});

describe("fitFontSize", () => {
  it("keeps the base size when the text fits", () => {
    expect(fitFontSize(14, 300, 300, 9)).toBe(14);
    expect(fitFontSize(14, 500, 408, 9)).toBe(14);
  });

  it("shrinks the size in proportion to how much wider the text is than the room", () => {
    expect(fitFontSize(14, 300, 408, 9)).toBe(10.2);
  });

  it("never goes below the minimum", () => {
    expect(fitFontSize(14, 237, 408, 9)).toBe(9);
    expect(fitFontSize(14, 10, 4000, 9)).toBe(9);
  });

  it("keeps the base size for text with no measurable width", () => {
    expect(fitFontSize(14, 0, 0, 9)).toBe(14);
  });
});

describe("OverlayCustom fit to the card", () => {
  const BASE_FONT_PX = 14;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function make(naturalAtBase: number, room: number) {
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () => ({ fontSize: `${BASE_FONT_PX}px` }) as CSSStyleDeclaration,
    );
    const o = new OverlayCustom(() => {});
    document.body.appendChild(o.el);
    const pre = o.el.querySelector("pre") as HTMLElement;
    const size = () =>
      Number.parseFloat(pre.style.getPropertyValue("--ansi-fit-font")) || BASE_FONT_PX;
    Object.defineProperty(pre, "clientWidth", { configurable: true, get: () => room });
    Object.defineProperty(pre, "scrollWidth", {
      configurable: true,
      get: () => Math.max(room, (naturalAtBase * size()) / BASE_FONT_PX),
    });
    const card = o.el.firstElementChild as HTMLElement;
    return { o, pre, card, size };
  }

  it("leaves the font and the wrapping alone when the lines fit", () => {
    const { o, pre } = make(237, 237);

    o.open("A", ["row"]);

    expect(pre.style.getPropertyValue("--ansi-fit-font")).toBe("");
    expect(pre.style.whiteSpace).toBe("pre-wrap");
  });

  it("shrinks the font until the widest line fits the card", () => {
    const { o, pre, size } = make(408, 273);

    o.open("A", ["row"]);

    expect(size()).toBeLessThan(BASE_FONT_PX);
    expect(size()).toBeGreaterThanOrEqual(FIT_MIN_FONT_PX);
    expect(pre.scrollWidth).toBeLessThanOrEqual(pre.clientWidth);
    expect(pre.style.whiteSpace).toBe("pre-wrap");
  });

  it("stops at the minimum font and lets the card scroll sideways instead of wrapping a box", () => {
    const { o, pre, size } = make(900, 237);

    o.open("A", ["row"]);

    expect(size()).toBe(FIT_MIN_FONT_PX);
    expect(pre.style.whiteSpace).toBe("pre");
    expect(pre.style.overflowX).toBe("visible");
  });

  it("uses a tighter card while it shrinks the font, and the usual one once the lines fit", () => {
    const { o, pre, card, size } = make(408, 273);
    const usual = card.style.padding;

    o.open("A", ["row"]);
    const tight = card.style.padding;
    Object.defineProperty(pre, "scrollWidth", {
      configurable: true,
      get: () => Math.max(273, (200 * size()) / BASE_FONT_PX),
    });
    o.updateContent(["row"]);

    expect(tight).not.toBe(usual);
    expect(card.style.padding).toBe(usual);
  });

  it("fits again on every update, back to the base font when the lines get narrower", () => {
    const { o, pre, size } = make(408, 273);
    o.open("A", ["row"]);
    expect(size()).toBeLessThan(BASE_FONT_PX);

    Object.defineProperty(pre, "scrollWidth", {
      configurable: true,
      get: () => Math.max(273, (200 * size()) / BASE_FONT_PX),
    });
    o.updateContent(["row"]);

    expect(pre.style.getPropertyValue("--ansi-fit-font")).toBe("");
  });

  it("does not touch the font of a markdown overlay", () => {
    const { o, pre } = make(900, 237);

    o.open("A", [], undefined, "# heading");

    expect(pre.style.getPropertyValue("--ansi-fit-font")).toBe("");
  });
});

describe("OverlayConfirm placement", () => {
  function make() {
    const o = new OverlayConfirm(() => {});
    document.body.appendChild(o.el);
    const card = o.el.querySelector(".overlay-confirm") as HTMLElement;
    const message = o.el.querySelector(".overlay-confirm-message") as HTMLElement;
    return { o, card, message };
  }

  it("sits at the bottom of the panel, not in the middle where the transcript is", () => {
    const { o } = make();

    expect(o.el.style.alignItems).toBe("flex-end");
    expect(o.el.style.justifyContent).toBe("center");
  });

  it("takes at most half of the panel and scrolls a long message inside the card", () => {
    const { o, card, message } = make();

    o.open("c1", "a very long message", ["Yes", "No"]);

    expect(card.style.maxHeight).toBe("50%");
    expect(card.style.display).toBe("flex");
    expect(card.style.flexDirection).toBe("column");
    expect(message.style.overflowY).toBe("auto");
  });

  it("keeps the buttons outside the scrolling message", () => {
    const { o, card, message } = make();

    o.open("c1", "Proceed?", ["Yes", "No"]);

    expect(message.querySelectorAll("button")).toHaveLength(0);
    expect(card.querySelectorAll("button")).toHaveLength(2);
  });

  it("still answers with the button that was clicked", () => {
    const posts: unknown[] = [];
    const o = new OverlayConfirm((m) => posts.push(m));
    document.body.appendChild(o.el);
    o.open("c1", "Proceed?", ["Yes", "No"]);

    (o.el.querySelectorAll("button")[1] as HTMLButtonElement).click();

    expect(posts).toEqual([{ kind: "confirm_result", confirmId: "c1", choice: "No" }]);
    expect(o.isOpen).toBe(false);
  });
});

describe("OverlayConfirm opens with no button focused", () => {
  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  const keydown = (key: string, init: KeyboardEventInit = {}) =>
    new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true, ...init });

  let o: OverlayConfirm;
  let posts: any[];
  const onKeydown = (e: KeyboardEvent) => {
    if (o.isOpen) o.handleKey(e);
  };
  const card = () => o.el.querySelector(".overlay-confirm") as HTMLElement;
  const buttons = () => Array.from(o.el.querySelectorAll("button"));
  const press = (target: Element, key: string, init: KeyboardEventInit = {}) => {
    const e = keydown(key, init);
    target.dispatchEvent(e);
    return e;
  };

  function open() {
    posts = [];
    o = new OverlayConfirm((m) => posts.push(m));
    document.body.appendChild(o.el);
    document.addEventListener("keydown", onKeydown, true);
    o.open("c1", "Delete this session permanently?", ["Delete", "Cancel"]);
  }

  afterEach(() => {
    document.removeEventListener("keydown", onKeydown, true);
    document.body.replaceChildren();
  });

  it("puts the focus on the card and on none of the buttons", async () => {
    open();
    await frame();

    expect(document.activeElement).toBe(card());
    expect(buttons().map((b) => b === document.activeElement)).toEqual([false, false]);
  });

  it("does not answer on Enter", async () => {
    open();
    await frame();

    const e = press(document.activeElement!, "Enter");

    expect(posts).toEqual([]);
    expect(o.isOpen).toBe(true);
    expect(e.defaultPrevented).toBe(true);
  });

  it("keeps Enter from the composer while the focus has not moved to the card yet", () => {
    const composer = document.createElement("textarea");
    const composerKeys = vi.fn();
    composer.addEventListener("keydown", composerKeys);
    document.body.appendChild(composer);
    composer.focus();
    open();

    const e = press(composer, "Enter");

    expect(composerKeys).not.toHaveBeenCalled();
    expect(posts).toEqual([]);
    expect(o.isOpen).toBe(true);
    expect(e.defaultPrevented).toBe(true);
  });

  it("leaves Enter on a focused button to the button", async () => {
    open();
    await frame();
    buttons()[0]!.focus();

    const e = press(buttons()[0]!, "Enter");

    expect(e.defaultPrevented).toBe(false);
    expect(o.isOpen).toBe(true);
  });

  it("cancels on Escape", async () => {
    open();
    await frame();

    press(document.activeElement!, "Escape");

    expect(posts).toEqual([{ kind: "confirm_result", confirmId: "c1", choice: null }]);
    expect(o.isOpen).toBe(false);
  });

  it("moves to the first button on Tab", async () => {
    open();
    await frame();

    press(document.activeElement!, "Tab");

    expect(document.activeElement).toBe(buttons()[0]);
  });

  it("moves to the last button on Shift+Tab", async () => {
    open();
    await frame();

    press(document.activeElement!, "Tab", { shiftKey: true });

    expect(document.activeElement).toBe(buttons()[1]);
  });

  it("goes round the buttons from there as before", async () => {
    open();
    await frame();

    press(document.activeElement!, "Tab");
    press(document.activeElement!, "Tab");
    expect(document.activeElement).toBe(buttons()[1]);
    press(document.activeElement!, "Tab");
    expect(document.activeElement).toBe(buttons()[0]);
    press(document.activeElement!, "Tab", { shiftKey: true });
    expect(document.activeElement).toBe(buttons()[1]);
  });

  it("answers with the button that was clicked", async () => {
    open();
    await frame();

    buttons()[0]!.click();

    expect(posts).toEqual([{ kind: "confirm_result", confirmId: "c1", choice: "Delete" }]);
    expect(o.isOpen).toBe(false);
  });
});

describe("OverlayCustom IME", () => {
  function make() {
    const posted: any[] = [];
    const o = new OverlayCustom((m) => posted.push(m));
    document.body.appendChild(o.el);
    const textarea = o.el.querySelector("textarea") as HTMLTextAreaElement;
    return { o, posted, textarea };
  }

  const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  const compositionEnd = (target: Element, data: string) => {
    const e = new Event("compositionend", { bubbles: true });
    Object.defineProperty(e, "data", { value: data });
    target.dispatchEvent(e);
  };

  const textPosts = (posted: any[]) => posted.filter((m) => m.kind === "ext_overlay_text");
  const keyPosts = (posted: any[]) => posted.filter((m) => m.kind === "ext_overlay_key");

  const keydown = (init: KeyboardEventInit) =>
    new KeyboardEvent("keydown", { cancelable: true, bubbles: true, ...init });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("holds an invisible textarea an IME can compose into", () => {
    const { textarea } = make();
    expect(textarea).not.toBeNull();
    expect(textarea.style.opacity).toBe("0");
    expect(textarea.getAttribute("aria-hidden")).toBe("true");
  });

  it("focuses the textarea when the overlay opens", async () => {
    const { o, textarea } = make();
    o.open("A", ["row"]);
    await frame();
    expect(document.activeElement).toBe(textarea);
  });

  it("posts the text an IME committed for the shown overlay and empties the textarea", () => {
    const { o, posted, textarea } = make();
    o.open("A", ["row"]);
    textarea.value = "にほん";

    compositionEnd(textarea, "日本");

    expect(textPosts(posted)).toEqual([{ kind: "ext_overlay_text", overlayId: "A", text: "日本" }]);
    expect(textarea.value).toBe("");
  });

  it("posts nothing for a composition that ended empty or while no overlay is open", () => {
    const { o, posted, textarea } = make();
    compositionEnd(textarea, "あ");
    o.open("A", ["row"]);
    compositionEnd(textarea, "");
    o.close();
    compositionEnd(textarea, "い");

    expect(textPosts(posted)).toEqual([]);
  });

  it("targets the overlay that is shown now after a replacement", () => {
    const { o, posted, textarea } = make();
    o.open("A", ["a"]);
    o.open("B", ["b"]);

    compositionEnd(textarea, "あ");

    expect(textPosts(posted).map((m) => m.overlayId)).toEqual(["B"]);
  });

  it.each([
    ["a key an IME is processing", { key: "Process", keyCode: 229, isComposing: true }],
    ["a key inside a composition", { key: "a", isComposing: true }],
    ["an IME key code on its own", { key: "a", keyCode: 229 }],
    ["a dead key", { key: "Dead" }],
  ] as const)("leaves %s alone: not stopped and not sent", (_name, init) => {
    const { o, posted } = make();
    o.open("A", ["row"]);
    const e = keydown(init);

    o.handleKey(e);

    expect(e.defaultPrevented).toBe(false);
    expect(keyPosts(posted)).toEqual([]);
  });

  it("still takes an ordinary key, including Enter after a composition ended", () => {
    const { o, posted, textarea } = make();
    o.open("A", ["row"]);
    textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    compositionEnd(textarea, "あ");
    const enter = keydown({ key: "Enter", keyCode: 13 });

    o.handleKey(enter);

    expect(enter.defaultPrevented).toBe(true);
    expect(keyPosts(posted).map((m) => m.key)).toEqual(["Enter"]);
  });

  it("does not take the focus back while a composition runs, and takes it back after", async () => {
    const { o, textarea } = make();
    o.open("A", ["row"]);
    await frame();
    textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    textarea.blur();

    o.updateContent(["row 2"]);
    expect(document.activeElement).not.toBe(textarea);

    compositionEnd(textarea, "あ");
    o.updateContent(["row 3"]);
    expect(document.activeElement).toBe(textarea);
  });

  it("keeps the focus on the textarea through content updates", async () => {
    const { o, textarea } = make();
    o.open("A", ["row"]);
    await frame();

    o.updateContent(["row 2"]);

    expect(document.activeElement).toBe(textarea);
  });

  it("leaves the focus elsewhere in VS Code for an update while the webview does not hold it", async () => {
    const { o, textarea } = make();
    o.open("A", ["row"]);
    await frame();
    textarea.blur();
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);

    try {
      o.updateContent(["row 2"]);

      expect(
        document.activeElement,
        "a redraw while a VS Code quick pick holds the focus must not move it into the webview",
      ).not.toBe(textarea);
    } finally {
      hasFocus.mockRestore();
    }
  });

  describe("when the focus comes back to the webview", () => {
    const task = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    it("puts the focus on the textarea when nothing in the page holds it", async () => {
      const { o, textarea } = make();
      o.open("A", ["row"]);
      await frame();
      textarea.blur();

      window.dispatchEvent(new Event("focus"));
      await task();

      expect(
        document.activeElement,
        "a key binding that focuses the view must leave an IME an element to compose into",
      ).toBe(textarea);
      o.close();
    });

    it("leaves the focus on the element a click gave it", async () => {
      const { o, textarea } = make();
      o.open("A", ["row"], [{ label: "Copy", key: "c" }]);
      await frame();
      textarea.blur();
      const button = o.el.querySelector("button") as HTMLButtonElement;

      window.dispatchEvent(new Event("focus"));
      button.focus();
      await task();

      expect(document.activeElement).toBe(button);
      o.close();
    });

    it("does nothing while no overlay is open", async () => {
      const { o, textarea } = make();
      o.open("A", ["row"]);
      await frame();
      o.close();
      textarea.blur();

      window.dispatchEvent(new Event("focus"));
      await task();

      expect(document.activeElement).not.toBe(textarea);
    });
  });

  it("puts the focus back on a click on the text of the card", async () => {
    const { o, textarea } = make();
    o.open("A", ["row"]);
    await frame();
    textarea.blur();

    o.el.querySelector("pre")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(document.activeElement).toBe(textarea);
  });

  it("puts the focus back on a click on a link of the card", async () => {
    const { o, textarea } = make();
    o.open("A", ["\x1b]8;;https://example.test\x07link\x1b]8;;\x07"]);
    await frame();
    textarea.blur();

    o.el.querySelector("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(document.activeElement).toBe(textarea);
  });

  it("leaves the focus alone when the click ended a text selection", async () => {
    const { o, textarea } = make();
    o.open("A", ["row"]);
    await frame();
    textarea.blur();
    const pre = o.el.querySelector("pre")!;
    document.getSelection()?.selectAllChildren(pre);

    pre.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(document.activeElement).not.toBe(textarea);
    document.getSelection()?.removeAllRanges();
  });

  it("gives the focus back to the textarea after an action button", async () => {
    const { o, posted, textarea } = make();
    o.open("A", ["row"], [{ label: "Copy", key: "c" }]);
    await frame();
    textarea.blur();

    (o.el.querySelectorAll("button")[0] as HTMLButtonElement).click();

    expect(keyPosts(posted).map((m) => m.key)).toEqual(["c"]);
    expect(document.activeElement).toBe(textarea);
  });

  it("empties the textarea and forgets a composition when the overlay closes", () => {
    const { o, posted, textarea } = make();
    o.open("A", ["row"]);
    textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    textarea.value = "ni";

    o.close();

    expect(textarea.value).toBe("");
    o.open("B", ["row"]);
    compositionEnd(textarea, "あ");
    expect(textPosts(posted).map((m) => m.overlayId)).toEqual(["B"]);
  });
});

describe("OverlayCustom click on a line", () => {
  const LINES = [
    "\x1b[36m──────── MCP servers ────────\x1b[39m",
    "\x1b[1m→ e2e\x1b[22m    connected",
    "  other  \x1b[2mdisabled\x1b[22m",
    "\x1b[2menter manage • escape close\x1b[22m",
  ];

  function make() {
    const posted: any[] = [];
    const o = new OverlayCustom((m) => posted.push(m));
    document.body.appendChild(o.el);
    const pre = o.el.querySelector("pre") as HTMLElement;
    const textarea = o.el.querySelector("textarea") as HTMLTextAreaElement;
    return { o, posted, pre, textarea };
  }

  const clickPosts = (posted: any[]) => posted.filter((m) => m.kind === "ext_overlay_click");

  function caretIn(pre: HTMLElement, line: number, column = 1): { node: Node; offset: number } {
    const text = pre.textContent ?? "";
    let at = 0;
    for (let n = 0; n < line; n++) at = text.indexOf("\n", at) + 1;
    at += column;
    const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (at <= length) return { node, offset: at };
      at -= length;
    }
    throw new Error(`no line ${line}`);
  }

  function pointAt(caret: { node: Node; offset: number }, api: "position" | "range" = "position") {
    if (api === "position") {
      Object.defineProperty(document, "caretPositionFromPoint", {
        configurable: true,
        value: () => ({ offsetNode: caret.node, offset: caret.offset }),
      });
    } else {
      Object.defineProperty(document, "caretRangeFromPoint", {
        configurable: true,
        value: () => {
          const range = document.createRange();
          range.setStart(caret.node, caret.offset);
          return range;
        },
      });
    }
  }

  function click(target: EventTarget, init: MouseEventInit = {}) {
    target.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, ...init }),
    );
  }

  function clickLine(pre: HTMLElement, line: number, init: MouseEventInit = {}) {
    const caret = caretIn(pre, line);
    pointAt(caret);
    click(caret.node.parentElement ?? pre, init);
  }

  afterEach(() => {
    delete (document as any).caretPositionFromPoint;
    delete (document as any).caretRangeFromPoint;
    document.getSelection()?.removeAllRanges();
    document.body.replaceChildren();
  });

  it("posts the clicked line with the revision of the lines shown", () => {
    const { o, posted, pre } = make();
    o.open("A", LINES, undefined, undefined, 7);

    clickLine(pre, 2);
    o.updateContent(LINES, undefined, undefined, 8);
    clickLine(pre, 1);

    expect(clickPosts(posted)).toEqual([
      { kind: "ext_overlay_click", overlayId: "A", line: 2, rev: 7 },
      { kind: "ext_overlay_click", overlayId: "A", line: 1, rev: 8 },
    ]);
  });

  it("finds the line inside a colored run and at either end of a line", () => {
    const { o, posted, pre } = make();
    o.open("A", LINES, undefined, undefined, 1);

    clickLine(pre, 1);
    const end = caretIn(pre, 2, "  other  disabled".length);
    pointAt(end);
    click(end.node.parentElement ?? pre);
    const start = caretIn(pre, 3, 0);
    pointAt(start);
    click(start.node.parentElement ?? pre);

    expect(clickPosts(posted).map((m) => m.line)).toEqual([1, 2, 3]);
  });

  it("uses caretRangeFromPoint where caretPositionFromPoint is missing", () => {
    const { o, posted, pre } = make();
    o.open("A", LINES, undefined, undefined, 1);
    const caret = caretIn(pre, 2);
    pointAt(caret, "range");

    click(caret.node.parentElement ?? pre);

    expect(clickPosts(posted).map((m) => m.line)).toEqual([2]);
  });

  it("still puts the focus on the textarea, as a click on the card did before", async () => {
    const { o, pre, textarea } = make();
    o.open("A", LINES, undefined, undefined, 1);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    textarea.blur();

    clickLine(pre, 2);

    expect(document.activeElement).toBe(textarea);
  });

  it.each([
    ["the second click of a double click", { detail: 2 }],
    ["a click with no pointer behind it (detail 0)", { detail: 0 }],
  ] as const)("posts nothing for %s", (_name, init) => {
    const { o, posted, pre } = make();
    o.open("A", LINES, undefined, undefined, 1);

    clickLine(pre, 2, init);

    expect(clickPosts(posted)).toEqual([]);
  });

  it("posts nothing for the end of a text selection", () => {
    const { o, posted, pre } = make();
    o.open("A", LINES, undefined, undefined, 1);
    const range = document.createRange();
    range.selectNodeContents(pre);
    document.getSelection()?.addRange(range);

    clickLine(pre, 2);

    expect(clickPosts(posted)).toEqual([]);
  });

  it("posts nothing for a click on a link of the text, or beside the text", () => {
    const { o, posted, pre } = make();
    o.open(
      "A",
      [...LINES, "Open \x1b]8;;https://example.test/authorize\x07the page\x1b]8;;\x07 now"],
      undefined,
      undefined,
      1,
    );
    const link = pre.querySelector(".ansi-link") as HTMLElement;
    expect(link, "the fixture must draw a link").not.toBeNull();
    pointAt({ node: link.firstChild!, offset: 1 });
    click(link);
    pointAt(caretIn(pre, 2));
    click(o.el);
    click(o.el.firstElementChild!);

    expect(clickPosts(posted)).toEqual([]);
  });

  it("posts nothing for the buttons, in markdown mode, without a revision, or once closed", () => {
    const { o, posted, pre } = make();
    o.open("A", LINES, [{ label: "Copy", key: "c" }], undefined, 1);
    pointAt(caretIn(pre, 2));
    for (const button of o.el.querySelectorAll("button")) {
      if (button.textContent !== "Close") click(button);
    }

    o.updateContent(LINES, undefined, "**text**", 2);
    clickLine(pre, 2);

    o.updateContent(LINES);
    clickLine(pre, 2);

    o.close();
    o.open("B", LINES);
    clickLine(pre, 2);

    expect(clickPosts(posted)).toEqual([]);
  });
});

describe("OverlayFilePreview", () => {
  function make() {
    const preview = new OverlayFilePreview();
    document.body.appendChild(preview.el);
    const part = (selector: string) => preview.el.querySelector<HTMLElement>(selector)!;
    return {
      preview,
      title: () => part(".file-preview-path").textContent,
      gutter: () => part(".file-preview-gutter").textContent,
      code: () => part(".file-preview-code").textContent,
      mark: () => part(".file-preview-mark"),
      note: () => part(".file-preview-note"),
      scroller: () => part(".file-preview-scroll"),
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("shows the path, a number for each line, and the text as it is", () => {
    const { preview, title, gutter, code } = make();

    preview.open("src/a.txt", "alpha\n  beta\n\tgamma\n", undefined, false);

    expect(preview.isOpen).toBe(true);
    expect(preview.el.style.display).toBe("flex");
    expect(title()).toBe("src/a.txt");
    expect(gutter()).toBe("1\n2\n3");
    expect(code()).toBe("alpha\n  beta\n\tgamma");
  });

  it("counts a last line that has no newline, and a blank line between lines", () => {
    const { preview, gutter, code } = make();

    preview.open("a", "one\n\nthree", undefined, false);

    expect(gutter()).toBe("1\n2\n3");
    expect(code()).toBe("one\n\nthree");
  });

  it("reads a line break of a Windows file as one", () => {
    const { preview, gutter, code } = make();

    preview.open("a", "one\r\ntwo\r\n", undefined, false);

    expect(gutter()).toBe("1\n2");
    expect(code()).toBe("one\ntwo");
  });

  it("shows an empty file as empty, with no line number", () => {
    const { preview, gutter, code } = make();

    preview.open("empty.txt", "", undefined, false);

    expect(gutter()).toBe("");
    expect(code()).toBe("");
    expect(preview.el.textContent).toContain("empty");
  });

  it("marks the line it was opened at, and scrolls so that the line is in view", () => {
    const { preview, mark, scroller } = make();
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n");
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);

    preview.open("a", lines, 120, false);

    expect(mark().style.display).not.toBe("none");
    expect(mark().getAttribute("data-line")).toBe("120");
    expect(Number.parseFloat(mark().style.top)).toBeGreaterThan(119 * 10);
    expect(scroller().scrollTop).toBeGreaterThan(0);
    expect(scroller().scrollTop).toBeLessThanOrEqual(Number.parseFloat(mark().style.top));
  });

  it("marks no line when none was asked for, or the file has no such line", () => {
    const { preview, mark } = make();

    preview.open("a", "one\ntwo", undefined, false);
    expect(mark().style.display).toBe("none");

    preview.open("a", "one\ntwo", 3, false);
    expect(mark().style.display).toBe("none");

    preview.open("a", "one\ntwo", 2, false);
    expect(mark().style.display).not.toBe("none");
    expect(mark().getAttribute("data-line")).toBe("2");
  });

  it("starts from the top and unmarked when a second file replaces the first", () => {
    const { preview, mark, scroller, gutter, code, title } = make();
    preview.open("first", "a\nb\nc", 3, true);
    scroller().scrollTop = 50;

    preview.open("second", "x", undefined, false);

    expect(title()).toBe("second");
    expect(gutter()).toBe("1");
    expect(code()).toBe("x");
    expect(mark().style.display).toBe("none");
    expect(scroller().scrollTop).toBe(0);
  });

  it("shows markup in a file or in a path as text, and runs nothing", () => {
    const { preview, title, code } = make();
    const hostile =
      '<img src="x" onerror="window.__previewRan = 1"><script>window.__previewRan = 2</script><b>bold</b>';

    preview.open(hostile, hostile, undefined, false);

    expect(preview.el.querySelector("img, script, b")).toBeNull();
    expect(code()).toBe(hostile);
    expect(title()).toBe(hostile);
    expect((window as any).__previewRan).toBeUndefined();
  });

  it("has nothing to edit", () => {
    const { preview } = make();

    preview.open("a", "text", undefined, false);

    expect(preview.el.querySelector("textarea, input, [contenteditable]")).toBeNull();
  });

  it("says that the file was cut only when it was", () => {
    const { preview, note } = make();

    preview.open("a", "text", undefined, true);
    expect(note().style.display).not.toBe("none");
    expect(note().textContent).toContain("512 KiB");

    preview.open("a", "text", undefined, false);
    expect(note().style.display).toBe("none");
  });

  it("closes on Escape, on the Close button and on the backdrop, and tells its owner each time", () => {
    const { preview } = make();
    const closed = vi.fn();
    preview.onClose = closed;
    const closeButton = () =>
      Array.from(preview.el.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent === "Close",
      )!;

    preview.open("a", "text", undefined, false);
    preview.handleKey(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(preview.isOpen).toBe(false);
    expect(preview.el.style.display).toBe("none");

    preview.open("a", "text", undefined, false);
    closeButton().click();
    expect(preview.isOpen).toBe(false);

    preview.open("a", "text", undefined, false);
    preview.el.click();
    expect(preview.isOpen).toBe(false);

    expect(closed).toHaveBeenCalledTimes(3);
  });

  it("stays open for a click inside the card and for keys other than Escape", () => {
    const { preview, scroller } = make();
    preview.open("a", "text", undefined, false);

    scroller().click();
    preview.handleKey(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    preview.handleKey(new KeyboardEvent("keydown", { key: "Enter" }));

    expect(preview.isOpen).toBe(true);
  });
});

describe("OverlayDiffView", () => {
  const SAMPLE = [
    "diff --git a/a.txt b/a.txt",
    "index 1111111..2222222 100644",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1,3 +1,4 @@ function f() {",
    " one",
    "-two",
    "--- dashes in a removed line",
    "+three",
    "+++ pluses in an added line",
    " four",
    "\\ No newline at end of file",
    "diff --git a/b.txt b/b.txt",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/b.txt",
    "@@ -0,0 +1 @@",
    "+new",
    "",
  ].join("\n");

  function make() {
    const view = new OverlayDiffView();
    document.body.appendChild(view.el);
    const part = (selector: string) => view.el.querySelector<HTMLElement>(selector)!;
    return {
      view,
      title: () => part(".diff-view-title").textContent,
      body: () => part(".diff-view-body"),
      note: () => part(".diff-view-note"),
      empty: () => part(".diff-view-empty"),
      scroller: () => part(".diff-view-scroll"),
      runs: () =>
        Array.from(part(".diff-view-body").children).map((run) => ({
          kind: run.className.replace(/\bdiff-view-run\b/, "").trim(),
          text: (run.textContent ?? "").replace(/\n$/, ""),
        })),
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("shows the title and the diff as it is", () => {
    const { view, title, body } = make();

    view.open("Checkpoint diff → working tree — a.txt", SAMPLE, false);

    expect(view.isOpen).toBe(true);
    expect(view.el.style.display).toBe("flex");
    expect(title()).toBe("Checkpoint diff → working tree — a.txt");
    expect(body().textContent).toBe(SAMPLE.replace(/\n$/, ""));
  });

  it("tells the header, the hunk heading, the added, removed and unchanged lines apart", () => {
    const { view, runs } = make();

    view.open("t", SAMPLE, false);

    expect(runs()).toEqual([
      {
        kind: "diff-view-meta",
        text: "diff --git a/a.txt b/a.txt\nindex 1111111..2222222 100644\n--- a/a.txt\n+++ b/a.txt",
      },
      { kind: "diff-view-hunk", text: "@@ -1,3 +1,4 @@ function f() {" },
      { kind: "diff-view-ctx", text: " one" },
      { kind: "diff-view-del", text: "-two\n--- dashes in a removed line" },
      { kind: "diff-view-add", text: "+three\n+++ pluses in an added line" },
      { kind: "diff-view-ctx", text: " four" },
      {
        kind: "diff-view-meta",
        text: "\\ No newline at end of file\ndiff --git a/b.txt b/b.txt\nnew file mode 100644\n--- /dev/null\n+++ b/b.txt",
      },
      { kind: "diff-view-hunk", text: "@@ -0,0 +1 @@" },
      { kind: "diff-view-add", text: "+new" },
    ]);
  });

  it("does not take a removed line that starts with dashes for a file header inside a hunk", () => {
    const { view, runs } = make();

    view.open("t", "@@ -1 +1 @@\n--- a removed line\n+++ an added line\n", false);

    expect(runs().map((run) => run.kind)).toEqual([
      "diff-view-hunk",
      "diff-view-del",
      "diff-view-add",
    ]);
  });

  it("reads a line break of a Windows file as one", () => {
    const { view, runs } = make();

    view.open("t", "@@ -1 +1 @@\r\n-a\r\n+b\r\n", false);

    expect(runs().map((run) => run.text)).toEqual(["@@ -1 +1 @@", "-a", "+b"]);
  });

  it("makes a few nodes of a long diff, not one for each line", () => {
    const { view, body } = make();
    const lines = Array.from({ length: 30_000 }, (_, i) => ` unchanged ${i}`);

    view.open("t", `@@ -1 +1 @@\n${lines.join("\n")}\n`, false);

    expect(body().children.length).toBe(2);
    expect(body().textContent).toContain(" unchanged 29999");
  });

  it("shows markup in a diff or in a title as text, and runs nothing", () => {
    const { view, title, body } = make();
    const hostile =
      '<img src="x" onerror="window.__diffRan = 1"><script>window.__diffRan = 2</script><b>bold</b>';

    view.open(hostile, `@@ -1 +1 @@\n-${hostile}\n+${hostile}\n`, false);

    expect(view.el.querySelector("img, script, b")).toBeNull();
    expect(title()).toBe(hostile);
    expect(body().textContent).toContain(`-${hostile}\n+${hostile}`);
    expect((window as any).__diffRan).toBeUndefined();
  });

  it("has nothing to edit", () => {
    const { view } = make();

    view.open("t", SAMPLE, false);

    expect(view.el.querySelector("textarea, input, [contenteditable]")).toBeNull();
  });

  it("says that the diff was cut only when it was", () => {
    const { view, note } = make();

    view.open("t", SAMPLE, true);
    expect(note().style.display).not.toBe("none");
    expect(note().textContent).toContain("1 MiB");

    view.open("t", SAMPLE, false);
    expect(note().style.display).toBe("none");
  });

  it("says so for a diff with no text", () => {
    const { view, empty, body } = make();

    view.open("t", "", false);

    expect(body().children.length).toBe(0);
    expect(empty().style.display).not.toBe("none");

    view.open("t", SAMPLE, false);
    expect(empty().style.display).toBe("none");
  });

  it("starts from the top and from nothing when a second diff replaces the first", () => {
    const { view, scroller, runs, title } = make();
    view.open("first", SAMPLE, true);
    scroller().scrollTop = 50;

    view.open("second", "@@ -1 +1 @@\n+x\n", false);

    expect(title()).toBe("second");
    expect(runs()).toEqual([
      { kind: "diff-view-hunk", text: "@@ -1 +1 @@" },
      { kind: "diff-view-add", text: "+x" },
    ]);
    expect(scroller().scrollTop).toBe(0);
  });

  it("closes on Escape, on the Close button and on the backdrop, and tells its owner each time", () => {
    const { view } = make();
    const closed = vi.fn();
    view.onClose = closed;
    const closeButton = () =>
      Array.from(view.el.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent === "Close",
      )!;

    view.open("t", SAMPLE, false);
    view.handleKey(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(view.isOpen).toBe(false);
    expect(view.el.style.display).toBe("none");

    view.open("t", SAMPLE, false);
    closeButton().click();
    expect(view.isOpen).toBe(false);

    view.open("t", SAMPLE, false);
    view.el.click();
    expect(view.isOpen).toBe(false);

    expect(closed).toHaveBeenCalledTimes(3);
  });

  it("stays open for a click inside the card and for keys other than Escape", () => {
    const { view, scroller } = make();
    view.open("t", SAMPLE, false);

    scroller().click();
    view.handleKey(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    view.handleKey(new KeyboardEvent("keydown", { key: "Enter" }));

    expect(view.isOpen).toBe(true);
  });

  it("draws on the level of the file preview", () => {
    expect(Number(new OverlayDiffView().el.style.zIndex)).toBe(
      Number(new OverlayFilePreview().el.style.zIndex),
    );
  });
});

describe("the order the overlays are drawn in", () => {
  const noop = () => {};

  function levels() {
    return {
      tree: Number(new OverlayTree(noop).el.style.zIndex),
      custom: Number(new OverlayCustom(noop).el.style.zIndex),
      preview: Number(new OverlayFilePreview().el.style.zIndex),
      diff: Number(new OverlayDiffView().el.style.zIndex),
      markdownDoc: Number(new OverlayMarkdownDoc().el.style.zIndex),
      info: Number(new OverlayInfo().el.style.zIndex),
      input: Number(new OverlayInput(noop).el.style.zIndex),
      confirm: Number(new OverlayConfirm(noop).el.style.zIndex),
    };
  }

  it("gives each overlay its level, from the tree at 200 up to the confirmation at 330", () => {
    expect(levels()).toEqual({
      tree: 200,
      custom: 300,
      preview: 310,
      diff: 310,
      markdownDoc: 315,
      info: 320,
      input: 325,
      confirm: 330,
    });
  });

  it("draws the tree, the extension overlay, the preview and the diff, the markdown document, the info card, the input and the confirmation in that order, each on a level of its own but the preview and the diff, which share one", () => {
    const { tree, custom, preview, diff, markdownDoc, info, input, confirm } = levels();
    const fromBottom = [tree, custom, preview, diff, markdownDoc, info, input, confirm];

    expect(fromBottom.every((level) => Number.isFinite(level) && level > 0)).toBe(true);
    expect(fromBottom).toEqual([...fromBottom].sort((a, b) => a - b));
    expect(preview).toBe(diff);
    expect(new Set(fromBottom).size).toBe(fromBottom.length - 1);
  });
});
