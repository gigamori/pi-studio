// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { captureAnchor, messageItems, resolveAnchor } from "./scroll-anchor.ts";

function stubRect(el: Element, top: number, height: number): void {
  el.getBoundingClientRect = () =>
    ({ top, bottom: top + height, left: 0, right: 0, width: 0, height }) as DOMRect;
}

function scrollerWith(tags: string[]): { scroller: HTMLElement; items: HTMLElement[] } {
  const scroller = document.createElement("div");
  scroller.innerHTML = `<message-list><div>${tags.map((t) => `<${t}></${t}>`).join("")}</div></message-list>`;
  return { scroller, items: messageItems(scroller) };
}

describe("captureAnchor", () => {
  it("picks the first item still visible at the scroller top and records how far into it the top sits", () => {
    const { scroller, items } = scrollerWith(["user-message", "assistant-message", "user-message"]);
    stubRect(scroller, 100, 300);
    stubRect(items[0]!, -200, 250);
    stubRect(items[1]!, 50, 250);
    stubRect(items[2]!, 300, 100);
    expect(captureAnchor(scroller)).toEqual({
      index: 1,
      offset: 50,
      count: 3,
      tag: "ASSISTANT-MESSAGE",
    });
  });

  it("returns nothing when no item reaches the scroller top or there is no message list", () => {
    const { scroller, items } = scrollerWith(["user-message"]);
    stubRect(scroller, 100, 300);
    stubRect(items[0]!, -200, 250);
    expect(captureAnchor(scroller)).toBeUndefined();

    const bare = document.createElement("div");
    stubRect(bare, 100, 300);
    expect(messageItems(bare)).toEqual([]);
    expect(captureAnchor(bare)).toBeUndefined();
  });
});

describe("resolveAnchor", () => {
  it("returns the scroll position that puts the same item at the same offset after content above it grew", () => {
    const { scroller, items } = scrollerWith(["user-message", "assistant-message"]);
    stubRect(scroller, 100, 300);
    stubRect(items[0]!, -200, 250);
    stubRect(items[1]!, 50, 250);
    scroller.scrollTop = 400;
    const anchor = captureAnchor(scroller)!;

    scroller.scrollTop = 0;
    stubRect(items[0]!, 100, 370);
    stubRect(items[1]!, 670, 250);
    expect(resolveAnchor(scroller, anchor)).toBe(620);
  });

  it("cannot resolve when the item at the saved index has a different tag, is missing, or there is no message list", () => {
    const anchor = { index: 1, offset: 50, count: 2, tag: "ASSISTANT-MESSAGE" };

    const differentTag = scrollerWith(["user-message", "user-message"]);
    expect(resolveAnchor(differentTag.scroller, anchor)).toBeUndefined();

    const tooFew = scrollerWith(["user-message"]);
    expect(resolveAnchor(tooFew.scroller, anchor)).toBeUndefined();

    expect(resolveAnchor(document.createElement("div"), anchor)).toBeUndefined();

    const matching = scrollerWith(["user-message", "assistant-message"]);
    stubRect(matching.scroller, 0, 300);
    stubRect(matching.items[1]!, 20, 100);
    expect(
      resolveAnchor(matching.scroller, anchor),
      "the same anchor resolves on a matching list",
    ).toBe(70);
  });
});
