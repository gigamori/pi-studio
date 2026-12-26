// @vitest-environment happy-dom
import "@gigamori/pi-web-ui";
import { afterEach, describe, expect, it } from "vitest";
import { markdownLinkTarget } from "./file-link-click.ts";

type MarkdownBlock = HTMLElement & { content?: string; updateComplete: Promise<boolean> };

afterEach(() => {
  document.body.replaceChildren();
});

async function hrefOf(markdown: string): Promise<string | null> {
  const block = document.createElement("markdown-block") as MarkdownBlock;
  block.content = markdown;
  document.body.appendChild(block);
  await block.updateComplete;
  return block.querySelector("a")?.getAttribute("href") ?? null;
}

describe("the href a markdown-block writes for a link's destination", () => {
  it("keeps a relative path as it is, and percent-encodes Japanese", async () => {
    expect(await hrefOf("[a](docs/guide.md)")).toBe("docs/guide.md");
    expect(await hrefOf("[a](docs/日本語.md)")).toBe("docs/%E6%97%A5%E6%9C%AC%E8%AA%9E.md");
  });

  it("keeps %20 as written, without encoding the percent sign again", async () => {
    expect(await hrefOf("[a](docs/my%20file.md)")).toBe("docs/my%20file.md");
  });

  it("writes a Windows path's backslashes as %5C", async () => {
    expect(await hrefOf("[a](C:\\Users\\me\\a.ts)")).toBe("C:%5CUsers%5Cme%5Ca.ts");
  });

  it("writes the same file for each spelling after classification", async () => {
    expect(markdownLinkTarget((await hrefOf("[a](docs/日本語.md#L2)"))!)).toEqual({
      kind: "file",
      path: "docs/日本語.md",
      line: 2,
      col: undefined,
    });
    expect(markdownLinkTarget((await hrefOf("[a](C:\\Users\\me\\a.ts)"))!)).toEqual({
      kind: "file",
      path: "C:\\Users\\me\\a.ts",
      line: undefined,
      col: undefined,
    });
  });

  it("adds target=_blank to a link, which the click handling keeps from opening a tab", async () => {
    const block = document.createElement("markdown-block") as MarkdownBlock;
    block.content = "[a](docs/guide.md)";
    document.body.appendChild(block);
    await block.updateComplete;
    expect(block.querySelector("a")?.getAttribute("target")).toBe("_blank");
  });
});
