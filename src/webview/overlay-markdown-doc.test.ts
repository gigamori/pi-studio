// @vitest-environment happy-dom
import "@gigamori/pi-web-ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { transformMarkdownDocument } from "../markdown-overrides.ts";
import { OverlayMarkdownDoc } from "./overlays.ts";

type MarkdownBlock = HTMLElement & { content?: string; updateComplete: Promise<boolean> };

afterEach(() => {
  document.body.replaceChildren();
});

function mount() {
  const overlay = new OverlayMarkdownDoc();
  document.body.appendChild(overlay.el);
  return overlay;
}

async function rendered(overlay: OverlayMarkdownDoc): Promise<MarkdownBlock> {
  const block = overlay.el.querySelector("markdown-block") as MarkdownBlock;
  await block.updateComplete;
  return block;
}

describe("OverlayMarkdownDoc", () => {
  it("opens with the title and the markdown rendered as a message is, and shows nothing before", async () => {
    const overlay = mount();
    expect(overlay.isOpen).toBe(false);
    expect(overlay.el.style.display).toBe("none");

    overlay.open("Extension Updates", "## pi-fixture [1.2.0]\n\n- the **new** thing");
    const block = await rendered(overlay);

    expect(overlay.isOpen).toBe(true);
    expect(overlay.el.style.display).toBe("flex");
    expect(overlay.el.querySelector(".markdown-doc-title")!.textContent).toBe("Extension Updates");
    expect(block.querySelector("h2")?.textContent).toBe("pi-fixture [1.2.0]");
    expect(block.querySelector("li strong")?.textContent).toBe("new");
  });

  it("writes a title that looks like HTML as text", () => {
    const overlay = mount();

    overlay.open("<img src=x onerror=alert(1)>", "body");

    expect(overlay.el.querySelector("img")).toBeNull();
    expect(overlay.el.querySelector(".markdown-doc-title")!.textContent).toBe(
      "<img src=x onerror=alert(1)>",
    );
  });

  it("does not turn HTML in the markdown into elements: a script and an image with a handler are text", async () => {
    const overlay = mount();

    overlay.open(
      "Extension Updates",
      '## pkg [1.0.0]\n\n- <script>window.__changelogXss = 1</script>\n- <img src=x onerror="window.__changelogXss = 2">\n',
    );
    const block = await rendered(overlay);

    expect(block.querySelector("script")).toBeNull();
    expect(block.querySelector("img")).toBeNull();
    expect(block.querySelector("[onerror]")).toBeNull();
    expect(block.textContent).toContain("<script>window.__changelogXss = 1</script>");
    expect(block.textContent).toContain('<img src=x onerror="window.__changelogXss = 2">');
    expect((window as unknown as { __changelogXss?: number }).__changelogXss).toBeUndefined();
  });

  it("shows the output of an extension markdown transformer as text, the way a message shows it", async () => {
    const overlay = mount();
    const hostile = (markdown: string) =>
      `${markdown}\n\n<script>window.__changelogXss = 3</script>\n\n<img src=x onerror="window.__changelogXss = 4">`;

    overlay.open(
      "pi changelog",
      transformMarkdownDocument([hostile], "## [1.0.0]\n\n- pi one", 80),
    );
    const block = await rendered(overlay);

    expect(block.querySelector("h2")?.textContent).toBe("[1.0.0]");
    expect(block.querySelector("script")).toBeNull();
    expect(block.querySelector("img")).toBeNull();
    expect(block.querySelector("[onerror]")).toBeNull();
    expect(block.textContent).toContain("<script>window.__changelogXss = 3</script>");
    expect(block.textContent).toContain('<img src=x onerror="window.__changelogXss = 4">');
    expect((window as unknown as { __changelogXss?: number }).__changelogXss).toBeUndefined();
  });

  it("closes on Escape, tells its owner, and ignores other keys", () => {
    const overlay = mount();
    const onClose = vi.fn();
    overlay.onClose = onClose;
    overlay.open("pi changelog", "text");

    overlay.handleKey(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(overlay.isOpen).toBe(true);
    overlay.handleKey(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(overlay.isOpen).toBe(false);
    expect(overlay.el.style.display).toBe("none");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on the Close button and on a click on the backdrop, but not on a click inside the card", () => {
    const overlay = mount();
    overlay.open("pi changelog", "text");
    overlay.el
      .querySelector(".overlay-markdown-doc")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(overlay.isOpen).toBe(true);

    overlay.el.dispatchEvent(new MouseEvent("click"));
    expect(overlay.isOpen).toBe(false);

    overlay.open("pi changelog", "text");
    overlay.el.querySelector("button")!.click();
    expect(overlay.isOpen).toBe(false);
  });

  it("scrolls inside the card, so a long document does not grow the page", () => {
    const overlay = mount();

    overlay.open("pi changelog", "line\n\n".repeat(500));
    const card = overlay.el.querySelector<HTMLElement>(".overlay-markdown-doc")!;
    const scroll = overlay.el.querySelector<HTMLElement>(".markdown-doc-scroll")!;

    expect(card.style.maxHeight).toBe("88vh");
    expect(scroll.style.overflow).toBe("auto");
  });

  it("is drawn above the file preview and the diff, below the info card", async () => {
    const { OverlayDiffView, OverlayFilePreview, OverlayInfo } = await import("./overlays.ts");
    const level = (el: HTMLElement) => Number(el.style.zIndex);

    const doc = level(new OverlayMarkdownDoc().el);

    expect(doc).toBeGreaterThan(level(new OverlayFilePreview().el));
    expect(doc).toBeGreaterThan(level(new OverlayDiffView().el));
    expect(doc).toBeLessThan(level(new OverlayInfo().el));
  });

  it("empties its content on close, so a long document is not kept", async () => {
    const overlay = mount();
    overlay.open("pi changelog", "kept?");
    const block = await rendered(overlay);

    overlay.close();

    expect(block.content).toBe("");
  });
});
