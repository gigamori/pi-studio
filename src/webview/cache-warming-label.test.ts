import { describe, expect, it } from "vitest";
import {
  CACHE_WARMING_STALE_GRACE_MS,
  describeCacheWarming,
  formatCountdown,
} from "./cache-warming-label.ts";
import type { CacheWarmingSnapshot } from "./protocol.ts";

const decision = {
  action: "warm",
  phase: "idle",
  expectedSavings: 0.0176,
  warmCost: 0.0004,
  missCost: 0.03,
  continuationProbability: 0.6,
  economicsAvailable: true,
} as const;

function snapshot(over: Partial<CacheWarmingSnapshot>): CacheWarmingSnapshot {
  return { observedAt: 1_000_000, mode: "idle", state: "scheduled", ...over };
}

describe("formatCountdown", () => {
  it.each([
    [0, "0:00"],
    [-5000, "0:00"],
    [999, "0:01"],
    [1000, "0:01"],
    [59_000, "0:59"],
    [252_000, "4:12"],
    [3_599_000, "59:59"],
    [3_600_000, "1:00:00"],
    [3_723_000, "1:02:03"],
  ])("renders %d ms as %s", (ms, text) => {
    expect(formatCountdown(ms)).toBe(text);
  });
});

describe("describeCacheWarming", () => {
  it("shows nothing without a snapshot", () => {
    expect(describeCacheWarming(undefined, 0, 0)).toBeUndefined();
  });

  it("counts down to the next refresh", () => {
    const scheduled = snapshot({ nextWarmAt: 1_252_000, decision });
    const label = describeCacheWarming(scheduled, 50_000, 50_000);
    expect(label?.text).toBe("cache: warm 4:12");
    expect(label?.title).toContain("Prompt cache warming (idle mode)");
    expect(label?.title).toContain("Next refresh in 4:12.");
    expect(label?.title).toContain("Expected savings $0.0176");
    expect(label?.title).toContain("60% chance");
    expect(describeCacheWarming(scheduled, 50_000, 50_000 + 12_000)?.text).toBe("cache: warm 4:00");
  });

  it("counts on the local clock from the host's own readings, whatever the clocks say apart", () => {
    const scheduled = snapshot({ observedAt: 5_000_000, nextWarmAt: 5_090_000 });
    expect(describeCacheWarming(scheduled, 123, 123)?.text).toBe("cache: warm 1:30");
    expect(describeCacheWarming(scheduled, 123, 123 + 30_000)?.text).toBe("cache: warm 1:00");
  });

  it("keeps drawing every second until the grace window after the due time has passed", () => {
    const scheduled = snapshot({ nextWarmAt: 1_060_000 });
    const label = describeCacheWarming(scheduled, 0, 0);
    expect(label?.liveUntil).toBe(60_000 + CACHE_WARMING_STALE_GRACE_MS);
  });

  it("shows a refresh in progress once the due time has passed", () => {
    const scheduled = snapshot({ nextWarmAt: 1_060_000 });
    const label = describeCacheWarming(scheduled, 0, 60_000);
    expect(label?.text).toBe("cache: refreshing");
    expect(label?.title).toContain("Refreshing the cache now.");
  });

  it("drops a schedule that ran out more than the grace window ago", () => {
    const scheduled = snapshot({ nextWarmAt: 1_060_000 });
    const edge = 60_000 + CACHE_WARMING_STALE_GRACE_MS;
    expect(describeCacheWarming(scheduled, 0, edge)?.text).toBe("cache: refreshing");
    expect(describeCacheWarming(scheduled, 0, edge + 1)).toBeUndefined();
  });

  it("shows a refresh in flight, and drops it when nothing replaced it within the grace window", () => {
    const refreshing = snapshot({ state: "refreshing", nextWarmAt: 900_000 });
    expect(describeCacheWarming(refreshing, 10_000, 10_000)?.text).toBe("cache: refreshing");
    expect(
      describeCacheWarming(refreshing, 10_000, 10_000 + CACHE_WARMING_STALE_GRACE_MS)?.text,
    ).toBe("cache: refreshing");
    expect(
      describeCacheWarming(refreshing, 10_000, 10_001 + CACHE_WARMING_STALE_GRACE_MS),
    ).toBeUndefined();
  });

  it("shows that nothing is scheduled, with the reason, and never expires", () => {
    const stopped = snapshot({
      state: "inactive",
      reason: "expected savings below threshold",
      decision: { ...decision, action: "stop", expectedSavings: 0.001 },
    });
    const label = describeCacheWarming(stopped, 0, 99_999_999);
    expect(label?.text).toBe("cache: not warming");
    expect(label?.title).toContain("Not warming: expected savings below threshold.");
    expect(label?.title).toContain("Decision: stop.");
    expect(label?.liveUntil).toBeUndefined();
  });

  it("notes an extension override and unavailable economics", () => {
    const stopped = snapshot({
      state: "inactive",
      reason: "stopped by extension",
      extensionOverride: true,
      decision: { ...decision, economicsAvailable: false },
    });
    const label = describeCacheWarming(stopped, 0, 0);
    expect(label?.title).toContain("An extension changed the decision.");
    expect(label?.title).toContain("Cache economics are unavailable.");
  });

  it("says so when the SDK gives no reason", () => {
    const label = describeCacheWarming(snapshot({ state: "inactive" }), 0, 0);
    expect(label?.title).toContain("Not warming: unknown reason.");
  });

  it("does not count down a schedule that has no time", () => {
    const label = describeCacheWarming(snapshot({ state: "scheduled" }), 0, 10);
    expect(label?.text).toBe("cache: refreshing");
  });
});
