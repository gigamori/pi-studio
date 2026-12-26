import { describe, expect, it } from "vitest";
import { describeCacheHit } from "./cache-hit-label.ts";

describe("describeCacheHit", () => {
  it.each([
    ["97% read", { input: 30, cacheRead: 970, cacheWrite: 0 }, "hit 97%"],
    ["100% only when nothing missed", { input: 0, cacheRead: 1000, cacheWrite: 0 }, "hit 100%"],
    ["only writes", { input: 10, cacheRead: 0, cacheWrite: 990 }, "hit 0%"],
    ["writes count in the denominator", { input: 0, cacheRead: 500, cacheWrite: 500 }, "hit 50%"],
  ])("shows %s", (_name, snapshot, text) => {
    expect(describeCacheHit(snapshot, true)?.text).toBe(`, ${text}`);
    expect(describeCacheHit(snapshot, false)?.text).toBe(`cache: ${text}`);
  });

  it("rounds down, so 99.5% is not shown as 100%", () => {
    expect(describeCacheHit({ input: 5, cacheRead: 995, cacheWrite: 0 }, false)?.text).toBe(
      "cache: hit 99%",
    );
  });

  it("starts with `, ` after the warming label and with `cache: ` without it", () => {
    const snapshot = { input: 30, cacheRead: 970, cacheWrite: 0 };
    expect(describeCacheHit(snapshot, true)?.text).toBe(", hit 97%");
    expect(describeCacheHit(snapshot, false)?.text).toBe("cache: hit 97%");
  });

  it("shows a not-reported state when neither reads nor writes were reported", () => {
    const snapshot = { input: 500, cacheRead: 0, cacheWrite: 0 };
    expect(describeCacheHit(snapshot, true)?.text).toBe(", hit –");
    const label = describeCacheHit(snapshot, false);
    expect(label?.text).toBe("cache: hit –");
    expect(label?.text, "no percentage is claimed").not.toContain("%");
    expect(label?.title).toContain("Not reported");
    expect(label?.title).toContain("Prompt tokens: 500");
  });

  it("shows nothing without a snapshot or without prompt tokens", () => {
    for (const warmingShown of [true, false]) {
      expect(describeCacheHit(undefined, warmingShown)).toBeUndefined();
      expect(
        describeCacheHit({ input: 0, cacheRead: 0, cacheWrite: 0 }, warmingShown),
      ).toBeUndefined();
    }
  });

  it("keeps the same tooltip whether or not the warming label is shown", () => {
    const snapshot = { input: 30, cacheRead: 970, cacheWrite: 0 };
    expect(describeCacheHit(snapshot, true)?.title).toBe(describeCacheHit(snapshot, false)?.title);
  });

  it("explains the figure in the tooltip, including that the model may have changed", () => {
    const title = describeCacheHit(
      { input: 56, cacheRead: 120_345, cacheWrite: 1_234 },
      false,
    )?.title;
    expect(title?.split("\n")[0]).toContain("whichever model answered it");
    expect(title).toContain("Read from cache: 120,345 tokens");
    expect(title).toContain("Written to cache: 1,234 tokens");
    expect(title).toContain("Not cached: 56 tokens");
    expect(title).toContain("Rate = read / (read + written + not cached)");
    expect(title).toContain("Cache warming refreshes are not counted.");
  });
});
