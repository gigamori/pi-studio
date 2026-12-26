import { describe, expect, it } from "vitest";
import { getCacheWarmingSnapshot } from "./cache-warming-snapshot.ts";

const decision = {
  phase: "idle",
  warmCost: 0.0004,
  missCost: 0.03,
  continuationProbability: 0.6,
  expectedSavings: 0.0176,
  economicsAvailable: true,
  action: "warm",
} as const;

function sessionWith(mode: unknown, status: unknown) {
  return {
    settingsManager: { getCacheWarmingMode: () => mode },
    cacheWarmingStatus: status,
  } as never;
}

describe("getCacheWarmingSnapshot", () => {
  it("returns nothing while warming is off, whatever the status says", () => {
    expect(
      getCacheWarmingSnapshot(sessionWith("off", { state: "scheduled", nextWarmAt: 5, decision })),
    ).toBeUndefined();
  });

  it("carries a scheduled refresh with its time, mode and decision", () => {
    expect(
      getCacheWarmingSnapshot(
        sessionWith("idle", { state: "scheduled", nextWarmAt: 1_700_000_000_000, decision }),
        1_699_999_999_000,
      ),
    ).toEqual({
      observedAt: 1_699_999_999_000,
      mode: "idle",
      state: "scheduled",
      nextWarmAt: 1_700_000_000_000,
      decision,
    });
  });

  it("carries a refresh in flight", () => {
    const snapshot = getCacheWarmingSnapshot(
      sessionWith("streaming", { state: "refreshing", nextWarmAt: 7, decision }),
    );
    expect(snapshot?.mode).toBe("streaming");
    expect(snapshot?.state).toBe("refreshing");
  });

  it("carries why nothing is scheduled", () => {
    expect(
      getCacheWarmingSnapshot(
        sessionWith("idle", { state: "inactive", reason: "waiting for first request" }),
        42,
      ),
    ).toEqual({
      observedAt: 42,
      mode: "idle",
      state: "inactive",
      reason: "waiting for first request",
    });
  });

  it("carries the decision that stopped warming and an extension override", () => {
    const stopped = { ...decision, action: "stop", expectedSavings: 0.001 };
    expect(
      getCacheWarmingSnapshot(
        sessionWith("idle", {
          state: "inactive",
          reason: "stopped by extension",
          decision: stopped,
          extensionOverride: true,
        }),
        7,
      ),
    ).toEqual({
      observedAt: 7,
      mode: "idle",
      state: "inactive",
      reason: "stopped by extension",
      extensionOverride: true,
      decision: stopped,
    });
  });

  it("returns nothing for a session without a warmer", () => {
    expect(getCacheWarmingSnapshot(sessionWith("idle", undefined))).toBeUndefined();
  });

  it("returns nothing when the mode is not one the SDK defines", () => {
    expect(
      getCacheWarmingSnapshot(sessionWith("sometimes", { state: "inactive" })),
    ).toBeUndefined();
    expect(getCacheWarmingSnapshot(sessionWith(undefined, { state: "inactive" }))).toBeUndefined();
  });

  it("returns nothing for a session that lacks the settings manager", () => {
    expect(getCacheWarmingSnapshot({ cacheWarmingStatus: { state: "inactive" } } as never)).toBe(
      undefined,
    );
  });

  it("returns nothing, and does not throw, when reading the status throws", () => {
    const session = {
      settingsManager: { getCacheWarmingMode: () => "idle" },
      get cacheWarmingStatus(): never {
        throw new Error("status unavailable");
      },
    } as never;
    expect(getCacheWarmingSnapshot(session)).toBeUndefined();
  });

  it("returns nothing for an undefined session", () => {
    expect(getCacheWarmingSnapshot(undefined)).toBeUndefined();
  });
});
