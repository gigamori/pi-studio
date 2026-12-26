// @vitest-environment happy-dom
import "@gigamori/pi-web-ui";
import { afterEach, describe, expect, it } from "vitest";
import {
  LINK_TARGET_CLASS,
  applyLinkTargets,
  installLinkTargets,
  readShowLinkUrls,
  setLinkTargetsShown,
} from "./link-targets.ts";

type MarkdownBlock = HTMLElement & { content?: string; updateComplete: Promise<boolean> };

afterEach(() => {
  setLinkTargetsShown(document.body, false);
  document.body.replaceChildren();
});

async function render(content: string, parent: Element = document.body): Promise<MarkdownBlock> {
  const block = document.createElement("markdown-block") as MarkdownBlock;
  block.content = content;
  parent.appendChild(block);
  await block.updateComplete;
  return block;
}

function targets(root: Element): string[] {
  return Array.from(root.querySelectorAll(`.${LINK_TARGET_CLASS}`)).map((s) => s.textContent ?? "");
}

async function shownFor(content: string): Promise<string[]> {
  setLinkTargetsShown(document.body, true);
  const block = await render(content);
  applyLinkTargets(block);
  return targets(block);
}

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

describe("applyLinkTargets", () => {
  it("puts the target after a link whose text differs from it, as a plain sibling span", async () => {
    setLinkTargetsShown(document.body, true);
    const block = await render("[doc](docs/a.md)");
    applyLinkTargets(block);

    expect(targets(block)).toEqual([" (docs/a.md)"]);
    const anchor = block.querySelector("a")!;
    const span = anchor.nextSibling as HTMLElement;
    expect(span.classList.contains(LINK_TARGET_CLASS)).toBe(true);
    expect(span.hasAttribute("href")).toBe(false);
    expect(span.hasAttribute("data-href")).toBe(false);
    expect(span.hasAttribute("data-path")).toBe(false);
    expect(anchor.getAttributeNames().sort()).toEqual(["href", "rel", "target"]);
  });

  it("shows nothing while the setting is off", async () => {
    const block = await render("[doc](docs/a.md)");
    applyLinkTargets(block);
    expect(targets(block)).toEqual([]);
  });

  it("shows nothing for autolinks and bare URLs whose text is the address", async () => {
    expect(await shownFor("<https://x.test/a>")).toEqual([]);
    document.body.replaceChildren();
    expect(await shownFor("see https://x.test/a now")).toEqual([]);
  });

  it("shows the address marked gives a www autolink", async () => {
    expect(await shownFor("see www.x.test now")).toEqual([" (http://www.x.test)"]);
  });

  it("shows nothing for an email autolink, and the mailto address for a named mail link", async () => {
    expect(await shownFor("<me@x.test>")).toEqual([]);
    document.body.replaceChildren();
    expect(await shownFor("[mail](mailto:me@x.test)")).toEqual([" (mailto:me@x.test)"]);
  });

  it("shows a non-ASCII target decoded, and nothing when the text is that path", async () => {
    expect(await shownFor("[jp](docs/日本語.md)")).toEqual([" (docs/日本語.md)"]);
    document.body.replaceChildren();
    expect(await shownFor("[docs/日本語.md](docs/日本語.md)")).toEqual([]);
  });

  it("shows the raw target when it cannot be decoded", async () => {
    expect(await shownFor("[bad](a%E0%A4%A)")).toEqual([" (a%E0%A4%A)"]);
  });

  it("shows nothing when the code-styled text is the target, and the anchor for a heading link", async () => {
    expect(await shownFor("[`src/a.ts`](src/a.ts)")).toEqual([]);
    document.body.replaceChildren();
    expect(await shownFor("[sec](#section)")).toEqual([" (#section)"]);
  });

  it("writes markup-like targets as text only", async () => {
    setLinkTargetsShown(document.body, true);
    const block = await render("[x](a%3Cimg%20src=x%3E)");
    applyLinkTargets(block);
    const span = block.querySelector(`.${LINK_TARGET_CLASS}`)!;
    expect(span.textContent).toBe(" (a<img src=x>)");
    expect(span.children.length).toBe(0);
    expect(block.querySelector("img")).toBeNull();
  });

  it("adds one span however often it runs", async () => {
    setLinkTargetsShown(document.body, true);
    const block = await render("[doc](docs/a.md)");
    applyLinkTargets(block);
    applyLinkTargets(block);
    expect(targets(block)).toEqual([" (docs/a.md)"]);
  });

  it("skips a block inside a streaming message and covers it once it has moved out", async () => {
    setLinkTargetsShown(document.body, true);
    const streaming = document.createElement("streaming-message-container");
    document.body.appendChild(streaming);
    const block = await render("[doc](docs/a.md)", streaming);
    applyLinkTargets(block);
    expect(targets(block)).toEqual([]);

    document.body.appendChild(block);
    await block.updateComplete;
    applyLinkTargets(block);
    expect(targets(block)).toEqual([" (docs/a.md)"]);
  });

  it("leaves a link without href alone", async () => {
    setLinkTargetsShown(document.body, true);
    const block = await render("text");
    const anchor = document.createElement("a");
    anchor.setAttribute("data-href", "https://x.test/");
    anchor.textContent = "ansi link";
    block.querySelector("p")!.appendChild(anchor);
    applyLinkTargets(block);
    expect(targets(block)).toEqual([]);
  });
});

describe("setLinkTargetsShown", () => {
  it("adds and removes the targets of a rendered transcript without rendering it again", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const block = await render("[doc](docs/a.md) and [site](https://x.test/page)", container);
    const anchor = block.querySelector("a");
    const content = block.content;

    setLinkTargetsShown(container, true);
    expect(targets(container)).toEqual([" (docs/a.md)", " (https://x.test/page)"]);

    setLinkTargetsShown(container, false);
    expect(targets(container)).toEqual([]);

    setLinkTargetsShown(container, true);
    expect(targets(container)).toEqual([" (docs/a.md)", " (https://x.test/page)"]);
    expect(block.querySelector("a")).toBe(anchor);
    expect(block.content).toBe(content);
  });
});

describe("readShowLinkUrls", () => {
  it("is on only for a ui_config that carries true", () => {
    expect(readShowLinkUrls({ showLinkUrls: true })).toBe(true);
    expect(readShowLinkUrls({ showLinkUrls: false })).toBe(false);
    expect(readShowLinkUrls({ showLinkUrls: "true" })).toBe(false);
    expect(readShowLinkUrls({})).toBe(false);
    expect(readShowLinkUrls(undefined)).toBe(false);
  });
});

describe("installLinkTargets", () => {
  it("covers a block rendered after it was installed", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const controller = installLinkTargets(container);
    setLinkTargetsShown(container, true);

    await render("[doc](docs/a.md)", container);
    await flush();

    expect(targets(container)).toEqual([" (docs/a.md)"]);
    controller.disconnect();
  });
});
