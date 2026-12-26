// @vitest-environment happy-dom
import "@gigamori/pi-web-ui";
import { afterEach, describe, expect, it } from "vitest";

type LitElementLike = HTMLElement & { updateComplete: Promise<boolean> };
type MarkdownBlock = LitElementLike & { content?: string };

afterEach(() => {
  document.body.replaceChildren();
});

async function render(content: string): Promise<MarkdownBlock> {
  const block = document.createElement("markdown-block") as MarkdownBlock;
  block.content = content;
  document.body.appendChild(block);
  await block.updateComplete;
  return block;
}

async function codeBlocks(block: HTMLElement): Promise<LitElementLike[]> {
  const els = Array.from(block.querySelectorAll("code-block")) as LitElementLike[];
  await Promise.all(els.map((el) => el.updateComplete));
  return els;
}

function decodedCode(el: Element): string {
  return new TextDecoder()
    .decode(Uint8Array.from(atob(el.getAttribute("code") ?? ""), (c) => c.charCodeAt(0)))
    .trim();
}

function preOutsideCodeBlock(block: HTMLElement): number {
  return Array.from(block.querySelectorAll("pre")).filter(
    (pre) => pre.closest("code-block") === null,
  ).length;
}

const NON_WORD_LANGUAGES = ["objective-c", "c++", "c#", "objective-c++", "shell-session"];

describe("<markdown-block> turns a fence into a <code-block> whatever its language name", () => {
  it.each(NON_WORD_LANGUAGES)("draws the fence %j as a code block", async (lang) => {
    const block = await render(`AAA\n\n\`\`\`${lang}\nint  x;\n\`\`\`\n\nBBB`);
    const els = await codeBlocks(block);

    expect(els.length).toBe(1);
    expect(els[0]?.getAttribute("language")).toBe(lang);
    expect(decodedCode(els[0] as Element)).toBe("int  x;");
    expect(preOutsideCodeBlock(block)).toBe(0);
    expect(els[0]?.querySelector("span")?.textContent).toBe(lang);
    expect(els[0]?.querySelector("pre > code.hljs")?.classList.contains(`language-${lang}`)).toBe(
      true,
    );
  });

  it.each([
    ["python", "```python\nprint(1)\n```"],
    ["text", "```\nprint(1)\n```"],
  ])("still draws a fence as a code block with the language %j", async (lang, markdown) => {
    const block = await render(markdown);
    const els = await codeBlocks(block);

    expect(els.map((el) => el.getAttribute("language"))).toEqual([lang]);
    expect(decodedCode(els[0] as Element)).toBe("print(1)");
  });

  it("keeps a language name with quotes inside the language attribute", async () => {
    const lang = 'x"onmouseover="alert(1)';
    const block = await render(`\`\`\`${lang}\nbody\n\`\`\``);
    const els = await codeBlocks(block);

    expect(els.map((el) => el.getAttribute("language"))).toEqual([lang]);
    expect(block.querySelector("[onmouseover]")).toBeNull();
    expect(decodedCode(els[0] as Element)).toBe("body");
  });

  it("keeps a language name with angle brackets as text", async () => {
    const lang = "a<b>c";
    const block = await render(`\`\`\`${lang}\nbody\n\`\`\``);
    const els = await codeBlocks(block);

    expect(els.map((el) => el.getAttribute("language"))).toEqual([lang]);
    expect(block.querySelector("b")).toBeNull();
    expect(els[0]?.querySelector("span")?.textContent).toBe(lang);
  });
});
