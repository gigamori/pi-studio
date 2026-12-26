// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  copyTextBySelection,
  installIosClipboardWorkaround,
  isIosWebKit,
} from "./ios-clipboard.ts";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Safari/605.1.15";

type CopyProbe = { value: string; start: number | null; end: number | null; readOnly: boolean };

function stubCopyCommand(result = true): { calls: CopyProbe[] } {
  const calls: CopyProbe[] = [];
  (document as unknown as { execCommand: unknown }).execCommand = vi.fn((command: string) => {
    const box = document.activeElement as HTMLTextAreaElement;
    calls.push({
      value: box.value,
      start: box.selectionStart,
      end: box.selectionEnd,
      readOnly: box.readOnly,
    });
    return command === "copy" && result;
  });
  return { calls };
}

afterEach(() => {
  document.body.innerHTML = "";
  delete (document as unknown as { execCommand?: unknown }).execCommand;
});

describe("isIosWebKit", () => {
  it("is true for iPhone, iPad and iPod user agents", () => {
    expect(isIosWebKit({ userAgent: IPHONE })).toBe(true);
    expect(isIosWebKit({ userAgent: "Mozilla/5.0 (iPad; CPU OS 17_2 like Mac OS X)" })).toBe(true);
    expect(isIosWebKit({ userAgent: "Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0)" })).toBe(true);
  });

  it("is true for an iPad that reports a Mac user agent, but not for a Mac without a touch screen", () => {
    expect(isIosWebKit({ userAgent: MAC, platform: "MacIntel", maxTouchPoints: 5 })).toBe(true);
    expect(isIosWebKit({ userAgent: MAC, platform: "MacIntel", maxTouchPoints: 0 })).toBe(false);
    expect(isIosWebKit({ userAgent: MAC })).toBe(false);
  });

  it("is false for Windows, Android and Linux", () => {
    expect(
      isIosWebKit({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130",
        platform: "Win32",
      }),
    ).toBe(false);
    expect(
      isIosWebKit({
        userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile",
        platform: "Linux armv8l",
      }),
    ).toBe(false);
  });
});

describe("copyTextBySelection", () => {
  it("copies the text from a hidden read-only box that holds all of it selected, then removes the box", () => {
    const { calls } = stubCopyCommand();
    const text = "pj:xxx --workflow=a b\n日本語 テスト: x y";

    expect(copyTextBySelection(text, document)).toBe(true);

    expect(calls).toEqual([{ value: text, start: 0, end: text.length, readOnly: true }]);
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("returns false and removes the box when the copy command does not run", () => {
    stubCopyCommand(false);
    expect(copyTextBySelection("a:b c", document)).toBe(false);
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("removes the box and puts the focus and the selection of the field back when the command throws", () => {
    (document as unknown as { execCommand: unknown }).execCommand = () => {
      throw new Error("refused");
    };
    const field = document.createElement("textarea");
    field.value = "draft text";
    document.body.appendChild(field);
    field.focus();
    field.setSelectionRange(2, 5);

    expect(() => copyTextBySelection("a:b c", document)).toThrow("refused");

    expect(document.querySelectorAll("textarea")).toHaveLength(1);
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([2, 5]);
  });

  it("puts the focus and the selection of the composer back", () => {
    stubCopyCommand();
    const field = document.createElement("textarea");
    field.value = "draft text";
    document.body.appendChild(field);
    field.focus();
    field.setSelectionRange(6, 10);

    copyTextBySelection("a:b c", document);

    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([6, 10]);
    expect(field.value).toBe("draft text");
  });

  it("puts a selected range of the page back", () => {
    stubCopyCommand();
    const p = document.createElement("p");
    p.textContent = "selected words";
    document.body.appendChild(p);
    const range = document.createRange();
    range.selectNodeContents(p);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    copyTextBySelection("a:b c", document);

    expect(selection.rangeCount).toBe(1);
    expect(selection.toString()).toBe("selected words");
  });
});

function fakeWindow(userAgent: string, writeText: (text: string) => Promise<void>) {
  const clipboard = { writeText };
  const win = {
    navigator: { userAgent, platform: "iPhone", maxTouchPoints: 5, clipboard },
    document,
  };
  return { win: win as unknown as Window & typeof globalThis, clipboard };
}

describe("installIosClipboardWorkaround", () => {
  it("leaves writeText alone off iOS", () => {
    const original = vi.fn(async () => {});
    const { win, clipboard } = fakeWindow("Mozilla/5.0 (Windows NT 10.0) Chrome/130", original);
    (win.navigator as { platform: string }).platform = "Win32";

    expect(installIosClipboardWorkaround(win)).toBe(false);
    expect(clipboard.writeText).toBe(original);
  });

  it("copies by selection on iOS and does not call the original", async () => {
    const { calls } = stubCopyCommand();
    const original = vi.fn(async () => {});
    const { win, clipboard } = fakeWindow(IPHONE, original);

    expect(installIosClipboardWorkaround(win)).toBe(true);
    await clipboard.writeText("pj:xxx --workflow=a b");

    expect(calls.map((c) => c.value)).toEqual(["pj:xxx --workflow=a b"]);
    expect(original).not.toHaveBeenCalled();
  });

  it("falls back to the original when the copy command does not run", async () => {
    stubCopyCommand(false);
    const original = vi.fn(async () => {});
    const { win, clipboard } = fakeWindow(IPHONE, original);
    installIosClipboardWorkaround(win);

    await clipboard.writeText("a:b c");

    expect(original).toHaveBeenCalledWith("a:b c");
  });

  it("falls back to the original when the copy command throws", async () => {
    (document as unknown as { execCommand: unknown }).execCommand = () => {
      throw new Error("refused");
    };
    const original = vi.fn(async () => {});
    const { win, clipboard } = fakeWindow(IPHONE, original);
    installIosClipboardWorkaround(win);

    await clipboard.writeText("a:b c");

    expect(original).toHaveBeenCalledWith("a:b c");
  });

  it("sends an empty string to the original", async () => {
    const { calls } = stubCopyCommand();
    const original = vi.fn(async () => {});
    const { win, clipboard } = fakeWindow(IPHONE, original);
    installIosClipboardWorkaround(win);

    await clipboard.writeText("");

    expect(calls).toEqual([]);
    expect(original).toHaveBeenCalledWith("");
  });

  it("installs once", () => {
    const { win } = fakeWindow(IPHONE, async () => {});
    expect(installIosClipboardWorkaround(win)).toBe(true);
    expect(installIosClipboardWorkaround(win)).toBe(false);
  });

  it("does nothing on a page that has no clipboard", () => {
    const win = {
      navigator: { userAgent: IPHONE, platform: "iPhone", maxTouchPoints: 5 },
      document,
    };
    expect(installIosClipboardWorkaround(win as unknown as Window & typeof globalThis)).toBe(false);
  });
});
