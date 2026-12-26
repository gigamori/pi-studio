// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FILE_LINK_CLASS, linkifyBlock } from "./linkify.ts";
import { makeBranchForkBtns, makeTurnCopyBtn } from "./webview-entry.ts";

type TextBlock = HTMLElement & { content: string; updateComplete: Promise<unknown> };

async function makeUserMessage(content: string): Promise<HTMLElement> {
  const el = document.createElement("user-message") as HTMLElement & {
    message: unknown;
    updateComplete: Promise<unknown>;
  };
  el.message = { role: "user", content, timestamp: 0 };
  document.body.appendChild(el);
  await el.updateComplete;
  await textBlock(el).updateComplete;
  return el;
}

function textBlock(el: HTMLElement): TextBlock {
  return el.querySelector("plain-text-block") as TextBlock;
}

function container(el: HTMLElement): HTMLElement {
  return el.querySelector(".user-message-container") as HTMLElement;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("sent user message renders as plain text", () => {
  it("does not interpret markdown emphasis (1*2*3= stays literal)", async () => {
    const el = await makeUserMessage("1*2*3=");
    expect(el.querySelector("em")).toBeNull();
    expect(textBlock(el).textContent).toBe("1*2*3=");
  });

  it("does not interpret headings, lists or inline code", async () => {
    const src = "# h1\n- item\n`config.ts`";
    const el = await makeUserMessage(src);
    expect(el.querySelector("h1")).toBeNull();
    expect(el.querySelector("li")).toBeNull();
    expect(el.querySelector("code")).toBeNull();
    expect(textBlock(el).textContent).toBe(src);
  });

  it("does not interpret HTML (textContent assignment, not unsafeHTML)", async () => {
    const src = "<script>alert(1)</script>";
    const el = await makeUserMessage(src);
    expect(el.querySelector("script")).toBeNull();
    expect(textBlock(el).textContent).toBe(src);
  });

  it("keeps the whitespace/wrapping/line-height utilities on the content div", async () => {
    const el = await makeUserMessage("a\n\nb");
    const div = textBlock(el).querySelector(".plain-text-content") as HTMLElement;
    expect(div.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["whitespace-pre-wrap", "break-words", "leading-relaxed"]),
    );
  });
});

describe("plain-text-block stays consistent under host DOM mutation", () => {
  it("replaces linkified spans wholesale when content changes (no ChildPart corruption)", async () => {
    const el = await makeUserMessage("see src/webview/linkify.ts here");
    const block = textBlock(el);
    linkifyBlock(block);
    expect(block.querySelector(`.${FILE_LINK_CLASS}`)).not.toBeNull();

    block.content = "plain replacement";
    await block.updateComplete;

    expect(block.textContent).toBe("plain replacement");
    expect(block.querySelector(`.${FILE_LINK_CLASS}`)).toBeNull();
  });

  it("adopts a restored content div instead of adding a second one (innerHTML round-trip)", async () => {
    const el = await makeUserMessage("hello world");
    const target = container(el);
    const saved = target.innerHTML;

    target.innerHTML = "<span>editing</span>";
    target.innerHTML = saved;

    const restored = textBlock(el);
    await restored.updateComplete;
    expect(target.querySelectorAll(".plain-text-content")).toHaveLength(1);
    expect(restored.textContent).toBe("hello world");
  });
});

describe("inline edit cancel restores the original nodes", () => {
  it("keeps the same plain-text-block instance and its content property", async () => {
    const el = await makeUserMessage("hello world");
    const before = textBlock(el);
    const btns = makeBranchForkBtns(el);
    el.appendChild(btns);

    (btns.querySelector("button") as HTMLButtonElement).click();
    const target = container(el);
    expect(target.querySelector("textarea")).not.toBeNull();
    expect(target.querySelector("plain-text-block")).toBeNull();

    (target.querySelector("button") as HTMLButtonElement).click();

    expect(target.querySelector("textarea")).toBeNull();
    const after = textBlock(el);
    expect(after).toBe(before);
    expect(after.content).toBe("hello world");
    expect(after.textContent).toBe("hello world");
    expect(target.querySelectorAll(".plain-text-content")).toHaveLength(1);
  });
});

describe("turn copy reads the sent text back", () => {
  it("copies the plain text of a user bubble", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const el = await makeUserMessage("1*2*3=");

    const btn = makeTurnCopyBtn(el);
    el.appendChild(btn);
    btn.click();

    expect(writeText).toHaveBeenCalledWith("1*2*3=");
    writeText.mockRestore();
  });
});
