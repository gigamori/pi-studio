// @vitest-environment happy-dom
import "@gigamori/pi-web-ui";
import { afterEach, describe, expect, it } from "vitest";
import { OverlayMarkdownDoc } from "./overlays.ts";

type MarkdownBlock = HTMLElement & { content?: string; updateComplete: Promise<boolean> };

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

function inlineCode(block: HTMLElement): string[] {
  return Array.from(block.querySelectorAll("code"))
    .filter((code) => code.closest("code-block") === null)
    .map((code) => code.textContent ?? "");
}

function fencedCode(block: HTMLElement): string[] {
  return Array.from(block.querySelectorAll("code-block")).map((el) =>
    new TextDecoder()
      .decode(Uint8Array.from(atob(el.getAttribute("code") ?? ""), (c) => c.charCodeAt(0)))
      .trim(),
  );
}

function shownText(block: HTMLElement): string {
  return (block.textContent ?? "").replace(/\s+/g, " ").trim();
}

function paragraphText(block: HTMLElement): string {
  return block.querySelector("p")?.textContent ?? "";
}

function displayMath(block: HTMLElement): number {
  return block.querySelectorAll(".katex-display").length;
}

function anyMath(block: HTMLElement): number {
  return block.querySelectorAll(".katex").length;
}

function occurrences(text: string, word: string): number {
  return text.split(word).length - 1;
}

const INLINE_CASES: Array<[string, string]> = [
  ["$&", "AAA `$&` BBB"],
  ["$'", "AAA `$'` BBB"],
  ["$", "AAA `$` BBB"],
  ["cost$", "AAA `cost$` BBB"],
  ["$'\\n'", "AAA `$'\\n'` BBB"],
];

const DOUBLE_DOLLAR_CASES: Array<[string, string]> = [
  ["$$", "AAA `$$` BBB"],
  ["echo $$", "AAA `echo $$` BBB"],
];

const FENCED_CASES: Array<[string, string]> = [
  ["echo $$", "AAA\n\n```bash\necho $$\n```\n\nBBB"],
  ['let s = "$\'";', 'AAA\n\n```\nlet s = "$\'";\n```\n\nBBB'],
];

const CHANGELOG = [
  "# Changelog",
  "",
  "## [3.0.0] - 2026-03-01",
  "",
  "- MARK-THREE the `$$` of a shell",
  "",
  "## [2.0.0] - 2026-02-01",
  "",
  "- MARK-TWO the `$` prompt",
  "",
  "## [1.0.0] - 2026-01-01",
  "",
  "- MARK-ONE first release",
  "",
].join("\n");

describe("<markdown-block> keeps a dollar sign in code as written", () => {
  it("renders a changelog card once per version when a version has code with a dollar sign", async () => {
    const overlay = new OverlayMarkdownDoc();
    document.body.appendChild(overlay.el);

    overlay.open("pi changelog", CHANGELOG);
    const block = overlay.el.querySelector("markdown-block") as MarkdownBlock;
    await block.updateComplete;

    expect(Array.from(block.querySelectorAll("h2")).map((h) => h.textContent)).toEqual([
      "[3.0.0] - 2026-03-01",
      "[2.0.0] - 2026-02-01",
      "[1.0.0] - 2026-01-01",
    ]);
    expect(inlineCode(block)).toEqual(["$$", "$"]);
    for (const mark of ["MARK-THREE", "MARK-TWO", "MARK-ONE"]) {
      expect(occurrences(shownText(block), mark)).toBe(1);
    }
  });

  it.each(INLINE_CASES)("shows the inline code %j as written", async (code, markdown) => {
    const block = await render(markdown);

    expect(inlineCode(block)).toEqual([code]);
    expect(shownText(block)).toBe(`AAA ${code} BBB`);
  });

  it.each(DOUBLE_DOLLAR_CASES)(
    "keeps both dollar signs of the inline code %j",
    async (code, markdown) => {
      const block = await render(markdown);

      expect(inlineCode(block)).toEqual([code]);
      expect(paragraphText(block)).toBe(`AAA ${code} BBB`);
    },
  );

  it.each(FENCED_CASES)("shows the fenced block %j as written", async (code, markdown) => {
    const block = await render(markdown);

    expect(fencedCode(block)).toEqual([code]);
    expect(occurrences(shownText(block), "AAA")).toBe(1);
    expect(occurrences(shownText(block), "BBB")).toBe(1);
  });

  it("shows a dollar sign followed by a stray backtick as written", async () => {
    const block = await render("AAA `$`` BBB");

    expect(shownText(block)).toBe("AAA `$`` BBB");
  });

  it.each([
    ["x", "AAA `x` BBB"],
    ["$1", "AAA `$1` BBB"],
  ])("shows the inline code %j as written (not a replacement token)", async (code, markdown) => {
    const block = await render(markdown);

    expect(inlineCode(block)).toEqual([code]);
    expect(shownText(block)).toBe(`AAA ${code} BBB`);
  });

  it("shows a fenced block without a dollar sign as written", async () => {
    const block = await render("AAA\n\n```bash\necho hi\n```\n\nBBB");

    expect(fencedCode(block)).toEqual(["echo hi"]);
    expect(occurrences(shownText(block), "AAA")).toBe(1);
    expect(occurrences(shownText(block), "BBB")).toBe(1);
  });
});

const WHOLE_CODE_CASES: Array<[string, string, string]> = [
  ["$$", "`$$` BBB", "$$ BBB"],
  ["$$", "> AAA `$$` BBB", "AAA $$ BBB"],
  ["$$", "AAA`$$`BBB", "AAA$$BBB"],
  ["$$$", "AAA `$$$` BBB", "AAA $$$ BBB"],
  ["$$$$", "AAA `$$$$` BBB", "AAA $$$$ BBB"],
  ["\\[", "AAA `\\[` BBB", "AAA \\[ BBB"],
  ["a\\[0]", "AAA `a\\[0]` BBB", "AAA a\\[0] BBB"],
];

const NOT_MATH_CASES: Array<[string[], string]> = [
  [["$$x$$"], "AAA `$$x$$` BBB"],
  [["$$...$$"], "Use `$$...$$` for display math."],
  [["echo $$", "echo $$"], "pid `echo $$` A\n\nagain `echo $$` B"],
  [["\\[a\\]"], "AAA `\\[a\\]` BBB"],
];

const NESTED_CODE_CASES: Array<[string, string]> = [
  ["a list item", "- AAA `$$` BBB"],
  ["a heading", "# AAA `$$` BBB"],
  ["a table cell", "| a | b |\n| - | - |\n| `$$` | x |"],
];

const DISPLAY_MATH_CASES: Array<[string, string]> = [
  ["dollar signs on their own lines", "$$\nE=mc^2\n$$"],
  ["dollar signs at the start of a line after a paragraph line", "AAA\n$$E=mc^2$$\nBBB"],
  ["a bracket pair on its own lines", "\\[\nx^2\n\\]"],
];

describe("<markdown-block> keeps code whole around $$ and \\[", () => {
  it.each(WHOLE_CODE_CASES)(
    "keeps the inline code %j whole in %j",
    async (code, markdown, text) => {
      const block = await render(markdown);

      expect(inlineCode(block)).toEqual([code]);
      expect(paragraphText(block)).toBe(text);
    },
  );

  it.each(NOT_MATH_CASES)(
    "does not turn the inline code %j into math in %j",
    async (codes, markdown) => {
      const block = await render(markdown);

      expect(inlineCode(block)).toEqual(codes);
      expect(anyMath(block)).toBe(0);
    },
  );

  it("keeps a $$ outside code in the paragraph text", async () => {
    const block = await render("AAA $$ BBB");

    expect(paragraphText(block)).toBe("AAA $$ BBB");
    expect(block.querySelectorAll("p").length).toBe(1);
  });

  it("keeps a $$ inside a URL in the link", async () => {
    const block = await render("see https://example.com/a$$b end");

    expect(block.querySelector("a")?.getAttribute("href")).toBe("https://example.com/a$$b");
  });

  it("does not draw a $$ pair in the middle of a line as display math", async () => {
    const block = await render("AAA $$E=mc^2$$ BBB");

    expect(displayMath(block)).toBe(0);
    expect(block.querySelectorAll("p").length).toBe(1);
  });

  it.each(NESTED_CODE_CASES)("keeps the inline code in %s whole", async (_where, markdown) => {
    const block = await render(markdown);

    expect(inlineCode(block)).toEqual(["$$"]);
  });

  it.each(DISPLAY_MATH_CASES)("draws display math for %s", async (_where, markdown) => {
    const block = await render(markdown);

    expect(displayMath(block)).toBe(1);
  });

  it("draws inline math between single dollar signs", async () => {
    const block = await render("AAA $E=mc^2$ BBB");

    expect(anyMath(block)).toBe(1);
    expect(displayMath(block)).toBe(0);
  });
});
