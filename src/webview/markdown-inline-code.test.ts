// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "@gigamori/pi-web-ui";

const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "webview.css"), "utf-8");

async function renderMarkdown(content: string): Promise<HTMLElement> {
  const block = document.createElement("markdown-block") as HTMLElement & {
    content: string;
    updateComplete: Promise<boolean>;
  };
  block.content = content;
  document.body.append(block);
  await block.updateComplete;
  return block;
}

describe("spaces in inline code", () => {
  const style = document.createElement("style");
  style.textContent = source;

  beforeEach(() => {
    document.head.appendChild(style);
  });

  afterEach(() => {
    style.remove();
    document.body.innerHTML = "";
  });

  it("keeps a run of spaces: the markup has both, and the stylesheet stops the browser collapsing them", async () => {
    const block = await renderMarkdown('Change `"Hello,  "` to `"Hello, "`.');
    const codes = [...block.querySelectorAll("code")];
    expect(codes.map((c) => c.textContent)).toEqual(['"Hello,  "', '"Hello, "']);
    expect(getComputedStyle(codes[0] as Element).whiteSpace).toBe("break-spaces");
  });

  it("leaves a <pre><code> without the highlight class scrolling", () => {
    const block = document.createElement("div");
    block.className = "markdown-content";
    block.innerHTML = "<pre><code>int  x;</code></pre>";
    document.body.append(block);
    const code = block.querySelector("pre > code");
    expect(getComputedStyle(code as Element).whiteSpace).not.toBe("pre-wrap");
    expect(getComputedStyle(code as Element).whiteSpace).not.toBe("break-spaces");
  });
});
