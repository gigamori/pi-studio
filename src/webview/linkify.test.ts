// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { FILE_LINK_CLASS, installLinkify, linkifyBlock } from "./linkify.ts";

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function makeMarkdownBlock(text: string): HTMLElement {
  const block = document.createElement("markdown-block");
  block.textContent = text;
  return block;
}

describe("linkifyBlock", () => {
  it("wraps a detected path in a data-path span", () => {
    const block = makeMarkdownBlock("see src/webview/renderers.ts for details");
    linkifyBlock(block);
    const span = block.querySelector(`.${FILE_LINK_CLASS}`);
    expect(span).not.toBeNull();
    expect(span?.getAttribute("data-path")).toBe("src/webview/renderers.ts");
    expect(span?.textContent).toBe("src/webview/renderers.ts");
    expect(block.textContent).toBe("see src/webview/renderers.ts for details");
  });

  it("carries line/col onto the span", () => {
    const block = makeMarkdownBlock("renderers.ts:244:12");
    linkifyBlock(block);
    const span = block.querySelector(`.${FILE_LINK_CLASS}`)!;
    expect(span.getAttribute("data-line")).toBe("244");
    expect(span.getAttribute("data-col")).toBe("12");
  });

  it("DOES linkify text inside inline <code> (single-backtick spans) — mini-lit's MarkdownBlock renders `path` as <code>path</code>, and assistant replies routinely backtick-wrap filenames; excluding <code> silently broke that case", () => {
    const block = document.createElement("markdown-block");
    block.innerHTML = "<p>before</p><code>config.ts</code><p>after</p>";
    linkifyBlock(block);
    const span = block.querySelector(`.${FILE_LINK_CLASS}`);
    expect(span).not.toBeNull();
    expect(span?.getAttribute("data-path")).toBe("config.ts");
  });

  it("linkifies a backtick-wrapped filename in a realistic assistant-reply shape (repro of the live E2E report)", () => {
    const block = document.createElement("markdown-block");
    block.innerHTML =
      "<p><code>_pi_link_fixture.md</code> の7行目は以下の通りです。</p>" +
      '<div class="mt-2"><code-block language="markdown" code="...base64..."></code-block></div>' +
      "<p>この行の内容を確認しました。</p>";
    linkifyBlock(block);
    const span = block.querySelector(`.${FILE_LINK_CLASS}`);
    expect(span).not.toBeNull();
    expect(span?.getAttribute("data-path")).toBe("_pi_link_fixture.md");
    expect(block.querySelector("code-block")?.querySelector(`.${FILE_LINK_CLASS}`)).toBeNull();
  });

  it("does not linkify text inside <pre>", () => {
    const block = document.createElement("markdown-block");
    block.innerHTML = "<pre>config.ts</pre>";
    linkifyBlock(block);
    expect(block.querySelector(`.${FILE_LINK_CLASS}`)).toBeNull();
  });

  it("does not linkify text inside an existing <a>", () => {
    const block = document.createElement("markdown-block");
    block.innerHTML = '<a href="x">config.ts</a>';
    linkifyBlock(block);
    expect(block.querySelector(`.${FILE_LINK_CLASS}`)).toBeNull();
  });

  it("is idempotent: a second pass does not nest spans", () => {
    const block = makeMarkdownBlock("see config.ts here");
    linkifyBlock(block);
    linkifyBlock(block);
    const spans = block.querySelectorAll(`.${FILE_LINK_CLASS}`);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.querySelector(`.${FILE_LINK_CLASS}`)).toBeNull();
  });

  it("linkifies a plain-text-block (the sent-user-message zone) the same way", () => {
    const block = document.createElement("plain-text-block");
    block.textContent = "see src/webview/renderers.ts for details";
    linkifyBlock(block);
    const span = block.querySelector(`.${FILE_LINK_CLASS}`);
    expect(span?.getAttribute("data-path")).toBe("src/webview/renderers.ts");
    expect(block.textContent).toBe("see src/webview/renderers.ts for details");
  });

  it("skips a block that is inside a streaming-message-container", () => {
    const container = document.createElement("streaming-message-container");
    const block = makeMarkdownBlock("see config.ts here");
    container.appendChild(block);
    linkifyBlock(block);
    expect(block.querySelector(`.${FILE_LINK_CLASS}`)).toBeNull();
  });
});

describe("linkifyBlock and shown link targets", () => {
  it("does not turn a shown link target into a file link, while the same path elsewhere in the block still links", () => {
    const block = document.createElement("markdown-block");
    block.innerHTML =
      '<p><a href="src/a.ts">doc</a><span class="pi-link-target"> (src/a.ts)</span> and <span>src/a.ts</span></p>';
    linkifyBlock(block);
    const target = block.querySelector(".pi-link-target")!;
    expect(target.querySelector(`.${FILE_LINK_CLASS}`)).toBeNull();
    expect(target.textContent).toBe(" (src/a.ts)");
    expect(block.querySelectorAll(`.${FILE_LINK_CLASS}`)).toHaveLength(1);
  });
});

describe("installLinkify", () => {
  it("linkifies markdown-block content already present at install time", () => {
    const root = document.createElement("div");
    root.appendChild(makeMarkdownBlock("see config.ts here"));
    const ctrl = installLinkify(root);
    expect(root.querySelector(`.${FILE_LINK_CLASS}`)?.getAttribute("data-path")).toBe("config.ts");
    ctrl.disconnect();
  });

  it("linkifies a markdown-block added later via the MutationObserver", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const ctrl = installLinkify(root);

    root.appendChild(makeMarkdownBlock("see src/foo.ts here"));
    await flush();

    expect(root.querySelector(`.${FILE_LINK_CLASS}`)?.getAttribute("data-path")).toBe("src/foo.ts");
    ctrl.disconnect();
    document.body.removeChild(root);
  });

  it("linkifies new content added inside an already-mounted markdown-block (F1: ancestor lookup, not just descendant)", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const block = document.createElement("markdown-block");
    root.appendChild(block);
    const ctrl = installLinkify(root);

    const p = document.createElement("p");
    p.textContent = "see src/foo.ts here";
    block.appendChild(p);
    await flush();

    expect(block.querySelector(`.${FILE_LINK_CLASS}`)?.getAttribute("data-path")).toBe(
      "src/foo.ts",
    );
    ctrl.disconnect();
    document.body.removeChild(root);
  });

  it("linkifies a plain-text-block added later via the MutationObserver", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const ctrl = installLinkify(root);

    const block = document.createElement("plain-text-block");
    block.textContent = "see src/foo.ts here";
    root.appendChild(block);
    await flush();

    expect(root.querySelector(`.${FILE_LINK_CLASS}`)?.getAttribute("data-path")).toBe("src/foo.ts");
    ctrl.disconnect();
    document.body.removeChild(root);
  });

  it("does not infinitely re-trigger itself on its own span insertions (re-entrancy guard)", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const ctrl = installLinkify(root);

    root.appendChild(makeMarkdownBlock("see src/foo.ts and src/bar.ts here"));
    await flush();
    await flush();

    const spans = root.querySelectorAll(`.${FILE_LINK_CLASS}`);
    expect(spans).toHaveLength(2);
    for (const span of Array.from(spans)) {
      expect(span.querySelector(`.${FILE_LINK_CLASS}`)).toBeNull();
    }
    ctrl.disconnect();
    document.body.removeChild(root);
  });

  it("does not linkify a message that arrives inside a streaming-message-container, but does once it moves to a stable (non-streaming) block", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const ctrl = installLinkify(root);

    const container = document.createElement("streaming-message-container");
    const streamingBlock = makeMarkdownBlock("see config.ts here");
    container.appendChild(streamingBlock);
    root.appendChild(container);
    await flush();
    expect(root.querySelector(`.${FILE_LINK_CLASS}`)).toBeNull();

    root.removeChild(container);
    root.appendChild(makeMarkdownBlock("see config.ts here"));
    await flush();
    expect(root.querySelector(`.${FILE_LINK_CLASS}`)?.getAttribute("data-path")).toBe("config.ts");

    ctrl.disconnect();
    document.body.removeChild(root);
  });
});

describe("linkifyBlock with the broad option", () => {
  it("links a document named in Japanese in inline code, which the default leaves", () => {
    const html = "<p>作成しました: <code>出力/売上.xlsx</code></p>";
    const broad = document.createElement("markdown-block");
    broad.innerHTML = html;
    const plain = document.createElement("markdown-block");
    plain.innerHTML = html;

    linkifyBlock(broad, { broad: true });
    linkifyBlock(plain);

    expect(broad.querySelector(`.${FILE_LINK_CLASS}`)?.getAttribute("data-path")).toBe(
      "出力/売上.xlsx",
    );
    expect(plain.querySelector(`.${FILE_LINK_CLASS}`)).toBeNull();
  });

  it("passes the option to every block installLinkify sees", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const controller = installLinkify(root, { broad: true });
    root.appendChild(makeMarkdownBlock("report saved to out/summary.pdf"));
    await flush();

    expect(root.querySelector(`.${FILE_LINK_CLASS}`)?.getAttribute("data-path")).toBe(
      "out/summary.pdf",
    );
    controller.disconnect();
    root.remove();
  });
});
