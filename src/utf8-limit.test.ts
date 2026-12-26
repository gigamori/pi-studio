import { describe, expect, it } from "vitest";
import {
  BROWSER_TEXT_LIMIT_BYTES,
  limitUtf8Bytes,
  textForBrowserCard,
  utf8CutPoint,
} from "./utf8-limit.ts";

describe("limitUtf8Bytes", () => {
  it("returns text within the limit as it is, with its byte count", () => {
    expect(limitUtf8Bytes("abcあ", 6)).toEqual({ text: "abcあ", truncated: false, totalBytes: 6 });
  });

  it("cuts ASCII at the byte count", () => {
    expect(limitUtf8Bytes("abcdef", 4)).toEqual({ text: "abcd", truncated: true, totalBytes: 6 });
  });

  it("backs up to the start of a character instead of splitting a 3-byte one", () => {
    expect(limitUtf8Bytes("あいう", 4).text).toBe("あ");
    expect(limitUtf8Bytes("あいう", 5).text).toBe("あ");
    expect(limitUtf8Bytes("あいう", 6).text).toBe("あい");
  });

  it("backs up past a 4-byte character that does not fit", () => {
    expect(limitUtf8Bytes("a😀b", 4).text).toBe("a");
    expect(limitUtf8Bytes("a😀b", 5).text).toBe("a😀");
  });

  it("keeps nothing when not even the first character fits", () => {
    expect(limitUtf8Bytes("あ", 2)).toEqual({ text: "", truncated: true, totalBytes: 3 });
  });

  it("never yields a replacement character", () => {
    const text = "あ".repeat(1000) + "😀".repeat(1000);
    for (const limit of [1, 2, 3, 4, 5, 7, 11, 1000, 2999, 3001, 5001]) {
      expect(limitUtf8Bytes(text, limit).text).not.toContain("�");
    }
  });

  it("states the limit of the cards a page shows as 256 KiB", () => {
    expect(BROWSER_TEXT_LIMIT_BYTES).toBe(256 * 1024);
  });
});

describe("textForBrowserCard", () => {
  it("returns a text within the limit as it is", () => {
    expect(textForBrowserCard("short")).toBe("short");
    const exact = "x".repeat(BROWSER_TEXT_LIMIT_BYTES);
    expect(textForBrowserCard(exact)).toBe(exact);
  });

  it("cuts a longer text at the limit and ends with a note of the sizes", () => {
    const card = textForBrowserCard("x".repeat(BROWSER_TEXT_LIMIT_BYTES + 1));

    expect(card.startsWith("x".repeat(BROWSER_TEXT_LIMIT_BYTES))).toBe(true);
    expect(card.slice(BROWSER_TEXT_LIMIT_BYTES)).toBe(
      "\n\n[Truncated: showing the first 256 KiB of 257 KiB.]",
    );
  });
});

describe("utf8CutPoint", () => {
  const bytes = Buffer.from("aあ😀b", "utf8");

  it("is the limit when a character starts there", () => {
    expect(utf8CutPoint(bytes, 1)).toBe(1);
    expect(utf8CutPoint(bytes, 4)).toBe(4);
    expect(utf8CutPoint(bytes, 8)).toBe(8);
  });

  it("backs up to the start of the character that the limit falls in", () => {
    expect(utf8CutPoint(bytes, 2)).toBe(1);
    expect(utf8CutPoint(bytes, 3)).toBe(1);
    expect(utf8CutPoint(bytes, 5)).toBe(4);
    expect(utf8CutPoint(bytes, 6)).toBe(4);
    expect(utf8CutPoint(bytes, 7)).toBe(4);
  });

  it("is the length when everything fits, and 0 when not even the first character does", () => {
    expect(utf8CutPoint(bytes, 9)).toBe(bytes.length);
    expect(utf8CutPoint(bytes, 1000)).toBe(bytes.length);
    expect(utf8CutPoint(Buffer.from("あ", "utf8"), 2)).toBe(0);
  });
});
