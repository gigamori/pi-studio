// @vitest-environment happy-dom
import "@gigamori/pi-web-ui";
import { afterEach, describe, expect, it } from "vitest";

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

function shownText(block: HTMLElement): string {
  return (block.textContent ?? "").replace(/\s+/g, " ").trim();
}

function hrefs(block: HTMLElement): Array<string | null> {
  return Array.from(block.querySelectorAll("a")).map((a) => a.getAttribute("href"));
}

const RAW_ELEMENTS = "script, style, iframe, img, b, i, kbd, details, summary";

function rawElements(block: HTMLElement): string[] {
  return Array.from(block.querySelectorAll(RAW_ELEMENTS)).map((el) => el.tagName.toLowerCase());
}

function eventAttributes(block: HTMLElement): string[] {
  return Array.from(block.querySelectorAll("*")).flatMap((el) =>
    Array.from(el.attributes)
      .filter((attr) => /^on/i.test(attr.name))
      .map((attr) => `${el.tagName.toLowerCase()}[${attr.name}]`),
  );
}

function commentTexts(block: HTMLElement): string[] {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_COMMENT);
  const texts: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const data = (node as Comment).data;
    if (data !== "" && !data.startsWith("?")) texts.push(data);
  }
  return texts;
}

const RAW_HTML_CASES = [
  "<script>alert(1)</script>",
  "<img src=x onerror=alert(1)>",
  "<div>hi</div>",
  "a <b>bold</b> c",
  '<a href="javascript:alert(1)">x</a>',
  "</div>",
  "<kbd>Ctrl</kbd>",
];

const RAW_HTML_AFTER_OPENING_CASES: Array<[string, string]> = [
  ["an unclosed <script>", "a <script> <img src=x onerror=alert(1)//"],
  ["a ](< with no [ before it", "x](<img src=x onerror=alert(1)>)"],
];

describe("<markdown-block> shows raw HTML in a reply as text", () => {
  it.each(RAW_HTML_CASES)("shows %j as written and makes no element from it", async (markdown) => {
    const block = await render(markdown);

    expect(shownText(block)).toBe(markdown);
    expect(rawElements(block)).toEqual([]);
    expect(eventAttributes(block)).toEqual([]);
    expect(hrefs(block)).toEqual([]);
    expect(block.querySelectorAll("div").length).toBe(1);
  });

  it.each(RAW_HTML_AFTER_OPENING_CASES)(
    "makes no element from the tag after %s",
    async (_after, markdown) => {
      const block = await render(markdown);

      expect(shownText(block)).toBe(markdown);
      expect(rawElements(block)).toEqual([]);
      expect(eventAttributes(block)).toEqual([]);
    },
  );

  it("shows the lines of an HTML block as text", async () => {
    const block = await render("<details>\n<summary>s</summary>\n\n**b**\n</details>");

    expect(shownText(block)).toBe("<details> <summary>s</summary> b </details>");
    expect(rawElements(block)).toEqual([]);
    expect(block.querySelector("strong")?.textContent).toBe("b");
  });

  it("shows a processing instruction, CDATA and a doctype as text", async () => {
    const markdown = "<?php x ?> <![CDATA[y]]> <!DOCTYPE html>";
    const block = await render(markdown);

    expect(shownText(block)).toBe(markdown);
    expect(commentTexts(block)).toEqual([]);
  });

  it("reads a tag in <…> after a link text as the link's destination, not as an element", async () => {
    const block = await render("[x](<img src=x onerror=alert(1)>)");

    expect(hrefs(block)).toEqual(["img%20src=x%20onerror=alert(1)"]);
    expect(rawElements(block)).toEqual([]);
    expect(eventAttributes(block)).toEqual([]);
  });
});

const ALT_INJECTION_CASES: Array<[string, string]> = [
  ['![a" onerror="alert(1)](x)', 'a" onerror="alert(1)'],
  ['![a" style="position:fixed;inset:0](x)', 'a" style="position:fixed;inset:0'],
  ['![a" data-path="src/a.ts"](x)', 'a" data-path="src/a.ts"'],
  ['![`"x`](y)', '"x'],
];

describe("<markdown-block> keeps an image's alt text inside the alt attribute", () => {
  it.each(ALT_INJECTION_CASES)("keeps the alt text of %j as written", async (markdown, alt) => {
    const block = await render(markdown);
    const img = block.querySelector("img");

    expect(img?.getAttribute("alt")).toBe(alt);
    expect(Array.from(img?.attributes ?? []).map((attr) => attr.name)).toEqual(["src", "alt"]);
  });

  it("does not escape an entity written in the alt text twice", async () => {
    const block = await render("![a &amp; b &copy; c & d](x)");

    expect(block.querySelector("img")?.getAttribute("alt")).toBe("a & b © c & d");
  });

  it("keeps a quote in an image's title inside the title attribute", async () => {
    const block = await render('![x](y "t\\"q")');

    expect(block.querySelector("img")?.getAttribute("title")).toBe('t"q');
  });
});

const ANGLE_DESTINATION_CASES: Array<[string, string]> = [
  ["[x](<docs/my file.md>)", "docs/my%20file.md"],
  ["[x](<docs/file.md>)", "docs/file.md"],
  ["[x]\n\n[x]: <docs/my file.md>", "docs/my%20file.md"],
  ["[x](<https://example.com/a b>)", "https://example.com/a%20b"],
];

describe("<markdown-block> links a destination written in <…>", () => {
  it.each(ANGLE_DESTINATION_CASES)("links %j to %j", async (markdown, href) => {
    const block = await render(markdown);

    expect(hrefs(block)).toEqual([href]);
    expect(shownText(block)).toBe("x");
  });

  it("keeps the title of a destination written in <…>", async () => {
    const block = await render('[x](<a b.md> "t")');

    expect(hrefs(block)).toEqual(["a%20b.md"]);
    expect(block.querySelector("a")?.getAttribute("title")).toBe("t");
  });
});

const AUTOLINK_CASES: Array<[string, string, string]> = [
  ["<https://example.com>", "https://example.com", "https://example.com"],
  ["<HTTPS://EXAMPLE.COM/a>", "HTTPS://EXAMPLE.COM/a", "HTTPS://EXAMPLE.COM/a"],
  ["<me@example.com>", "mailto:me@example.com", "me@example.com"],
  ["<mailto:me@example.com>", "mailto:me@example.com", "mailto:me@example.com"],
];

const NOT_AUTOLINK_CASES = [
  "std::vector<std::string> works",
  "the <xs:element> tag",
  "<Foo:Bar>",
  "<javascript:alert(1)>",
  "<file:///C:/a.ts>",
  "<vscode://file/x>",
];

describe("<markdown-block> links <…> only for http, https and mailto", () => {
  it.each(AUTOLINK_CASES)(
    "links %j to %j without the angle brackets",
    async (markdown, href, text) => {
      const block = await render(markdown);

      expect(hrefs(block)).toEqual([href]);
      expect(shownText(block)).toBe(text);
    },
  );

  it.each(NOT_AUTOLINK_CASES)("shows %j as written, without a link", async (markdown) => {
    const block = await render(markdown);

    expect(hrefs(block)).toEqual([]);
    expect(shownText(block)).toBe(markdown);
  });
});

const HIDDEN_COMMENT_CASES: Array<[string, string, string, number]> = [
  ["a comment on its own line", "<!-- @log:begin -->", "", 0],
  ["a comment in the middle of a line", "a <!-- c --> b", "a b", 1],
  ["a comment over several lines", "<!--\nmulti\nline\n-->\n\nafter", "after", 1],
  ["a comment before text on its line", "<!-- a --> text", "text", 1],
  ["a comment between paragraphs", "AAA\n\n<!-- c -->\n\nBBB", "AAA BBB", 2],
  ["a comment in a list item", "- a\n  <!-- c -->\n- b", "a b", 0],
  ["a comment in a quote", "> q\n> <!-- c -->", "q", 1],
  ["empty comments", "x <!----> y <!--> z", "x y z", 1],
  ["an unclosed comment in its own block", "before\n\n<!-- unclosed\n\nmore text", "before", 1],
];

describe("<markdown-block> hides HTML comments, as pi does", () => {
  it.each(HIDDEN_COMMENT_CASES)("hides %s", async (_what, markdown, text, paragraphs) => {
    const block = await render(markdown);

    expect(shownText(block)).toBe(text);
    expect(block.querySelectorAll("p").length).toBe(paragraphs);
    expect(commentTexts(block)).toEqual([]);
  });

  it("shows an unclosed comment in the middle of a line as text", async () => {
    const block = await render("a <!-- unclosed b");

    expect(shownText(block)).toBe("a <!-- unclosed b");
  });

  it("shows a comment in code as text", async () => {
    const block = await render("`<!-- c -->`");

    expect(block.querySelector("code")?.textContent).toBe("<!-- c -->");
  });
});

describe("<markdown-block> keeps angle brackets that are not HTML as written", () => {
  it.each(["a < b and c<d", "Result<Vec<u8>, io::Error>"])(
    "shows %j as written",
    async (markdown) => {
      const block = await render(markdown);

      expect(shownText(block)).toBe(markdown);
    },
  );

  it("shows a tag in inline code as written", async () => {
    const block = await render("AAA `$$` BBB and `<b>`");

    expect(Array.from(block.querySelectorAll("code")).map((code) => code.textContent)).toEqual([
      "$$",
      "<b>",
    ]);
  });

  it("shows a <br> in a table cell as text", async () => {
    const block = await render("| a | b |\n|---|---|\n| x<br>y | z |");

    expect(block.querySelector("td")?.textContent).toBe("x<br>y");
    expect(block.querySelectorAll("br").length).toBe(0);
  });

  it("shows a tag in a link text as text", async () => {
    const block = await render("[<b>x</b>](y)");

    expect(hrefs(block)).toEqual(["y"]);
    expect(block.querySelector("a")?.textContent).toBe("<b>x</b>");
  });
});
