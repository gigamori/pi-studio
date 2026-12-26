import { describe, expect, it } from "vitest";
import {
  classifyLimitError,
  type ClaudeWallClock,
  type LimitClassification,
  type LimitClassificationResult,
  type LimitWindow,
} from "./parse.ts";
import {
  FIVE_HOUR_UPPER_BOUND_MS,
  MAX_REHITS,
  RESUME_MARGIN_MS,
  WEEKLY_UPPER_BOUND_MS,
  backoffMs,
  computeResumeAt,
  decideFirstDetection,
  decideRehit,
  hasSuccessBetween,
  isFirstDetectionResetValid,
  isWindowEnabled,
  sameWallClock,
  type RehitInput,
  type UsageLimitToggles,
} from "./policy.ts";

const DOT = String.fromCharCode(0xb7);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const REAL_CLAUDE_10PM = `Subprocess failed: You've hit your session limit ${DOT} resets 10pm (Asia/Tokyo)`;
const TEMPLATE_CLAUDE_WEEKLY_DATED = `You've hit your weekly limit ${DOT} resets Sep 17, 3pm (Asia/Tokyo)`;
const BOTH_ON: UsageLimitToggles = { fiveHour: true, weeklyOrLonger: true };

function at(iso: string): number {
  return Date.parse(iso);
}

function zai(resetAt: number, window: LimitWindow = "five-hour"): LimitClassification {
  return { family: "zai", window, resetAt, source: "message" };
}

function codex(resetAt: number, window: LimitWindow = "five-hour"): LimitClassification {
  return { family: "codex", window, resetAt, source: "message" };
}

describe("constants", () => {
  it("fixes the margin, the rehit limit and the bounds", () => {
    expect(RESUME_MARGIN_MS).toBe(2 * MINUTE);
    expect(MAX_REHITS).toBe(3);
    expect(FIVE_HOUR_UPPER_BOUND_MS).toBe(310 * MINUTE);
    expect(WEEKLY_UPPER_BOUND_MS).toBe(32 * DAY);
  });

  it("backs off 5, 15 and 30 minutes and holds at 30", () => {
    expect([0, 1, 2].map(backoffMs)).toEqual([5 * MINUTE, 15 * MINUTE, 30 * MINUTE]);
    expect(backoffMs(3)).toBe(30 * MINUTE);
    expect(backoffMs(-1)).toBe(5 * MINUTE);
  });
});

describe("isWindowEnabled", () => {
  const combinations: [boolean, boolean][] = [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ];

  it("reads each toggle for its own window across all four combinations", () => {
    for (const [fiveHour, weeklyOrLonger] of combinations) {
      const toggles = { fiveHour, weeklyOrLonger };
      expect(isWindowEnabled(toggles, "five-hour"), JSON.stringify(toggles)).toBe(fiveHour);
      expect(isWindowEnabled(toggles, "weekly-or-longer"), JSON.stringify(toggles)).toBe(
        weeklyOrLonger,
      );
    }
  });

  it("treats missing toggles as off", () => {
    for (const window of ["five-hour", "weekly-or-longer"] as const) {
      expect(isWindowEnabled(undefined, window)).toBe(false);
      expect(isWindowEnabled({}, window)).toBe(false);
    }
    expect(isWindowEnabled({ fiveHour: true }, "weekly-or-longer")).toBe(false);
    expect(isWindowEnabled({ weeklyOrLonger: true }, "five-hour")).toBe(false);
  });
});

describe("computeResumeAt", () => {
  it("adds the margin to the later of the reset time and now", () => {
    const now = at("2026-10-06T12:00:00Z");
    expect(computeResumeAt(now + 60 * MINUTE, now)).toBe(now + 62 * MINUTE);
    expect(computeResumeAt(now - 60 * MINUTE, now)).toBe(now + 2 * MINUTE);
    expect(computeResumeAt(now, now)).toBe(now + 2 * MINUTE);
  });
});

describe("first detection bounds", () => {
  const observedAt = at("2026-10-06T10:00:00Z");

  it("requires a reset time strictly later than five minutes before the error", () => {
    expect(isFirstDetectionResetValid("five-hour", observedAt - 5 * MINUTE, observedAt)).toBe(
      false,
    );
    expect(isFirstDetectionResetValid("five-hour", observedAt - 5 * MINUTE + 1, observedAt)).toBe(
      true,
    );
    expect(
      isFirstDetectionResetValid("weekly-or-longer", observedAt - 5 * MINUTE, observedAt),
    ).toBe(false);
    expect(
      isFirstDetectionResetValid("weekly-or-longer", observedAt - 5 * MINUTE + 1, observedAt),
    ).toBe(true);
  });

  it("allows up to 5 hours 10 minutes for five-hour and 32 days for weekly-or-longer", () => {
    const fiveHourEdge = observedAt + FIVE_HOUR_UPPER_BOUND_MS;
    expect(isFirstDetectionResetValid("five-hour", fiveHourEdge, observedAt)).toBe(true);
    expect(isFirstDetectionResetValid("five-hour", fiveHourEdge + 1, observedAt)).toBe(false);
    expect(isFirstDetectionResetValid("weekly-or-longer", fiveHourEdge + 1, observedAt)).toBe(true);
    const weeklyEdge = observedAt + 32 * DAY;
    expect(isFirstDetectionResetValid("weekly-or-longer", weeklyEdge, observedAt)).toBe(true);
    expect(isFirstDetectionResetValid("weekly-or-longer", weeklyEdge + 1, observedAt)).toBe(false);
  });
});

describe("decideFirstDetection", () => {
  const observedAt = at("2026-10-06T10:00:00Z");

  it("plans a pending record that resumes two minutes after a future reset time", () => {
    const decision = decideFirstDetection({
      classification: zai(observedAt + 60 * MINUTE),
      observedAt,
      now: observedAt,
      toggles: BOTH_ON,
    });
    expect(decision).toEqual({
      action: "pending",
      family: "zai",
      window: "five-hour",
      resetAt: observedAt + 60 * MINUTE,
      resumeAt: observedAt + 62 * MINUTE,
      rehits: 0,
      source: "message",
    });
  });

  it("resumes two minutes after now when the reset time is within the lookback", () => {
    const now = observedAt + 3 * MINUTE;
    const decision = decideFirstDetection({
      classification: codex(observedAt - 4 * MINUTE),
      observedAt,
      now,
      toggles: BOTH_ON,
    });
    expect(decision).toMatchObject({ action: "pending", resumeAt: now + 2 * MINUTE });
  });

  it("carries the claude wall clock into the plan", () => {
    const classification = classifyLimitError({
      provider: "pi-claude-agent-sdk",
      errorMessage: REAL_CLAUDE_10PM,
      observedAt: at("2026-10-06T19:37:00+09:00"),
    });
    const decision = decideFirstDetection({
      classification,
      observedAt: at("2026-10-06T19:37:00+09:00"),
      now: at("2026-10-06T19:37:00+09:00"),
      toggles: BOTH_ON,
    });
    expect(decision).toMatchObject({
      action: "pending",
      family: "claude",
      resumeAt: at("2026-10-06T22:02:00+09:00"),
      wallClock: { hour: 22, minute: 0, timeZone: "Asia/Tokyo" },
    });
  });

  it("ignores a window whose toggle is off and plans the same error when it is on", () => {
    const classification = zai(observedAt + 10 * DAY, "weekly-or-longer");
    const input = { classification, observedAt, now: observedAt };
    expect(decideFirstDetection({ ...input, toggles: { fiveHour: true } })).toEqual({
      action: "ignore",
      reason: "toggle-off",
    });
    expect(decideFirstDetection({ ...input, toggles: { weeklyOrLonger: true } }).action).toBe(
      "pending",
    );
    expect(decideFirstDetection({ ...input, toggles: undefined })).toEqual({
      action: "ignore",
      reason: "toggle-off",
    });
  });

  it("ignores a past reset time at first detection", () => {
    const decision = decideFirstDetection({
      classification: zai(observedAt - 6 * MINUTE),
      observedAt,
      now: observedAt,
      toggles: BOTH_ON,
    });
    expect(decision).toEqual({ action: "ignore", reason: "out-of-range" });
    const control = decideFirstDetection({
      classification: zai(observedAt - 4 * MINUTE),
      observedAt,
      now: observedAt,
      toggles: BOTH_ON,
    });
    expect(control.action, "a reset time inside the lookback is accepted").toBe("pending");
  });

  it("checks the range before the toggle", () => {
    expect(
      decideFirstDetection({
        classification: zai(observedAt - 6 * MINUTE),
        observedAt,
        now: observedAt,
        toggles: {},
      }),
    ).toEqual({ action: "ignore", reason: "out-of-range" });
  });

  it("ignores an unclassifiable error and passes its reason on", () => {
    const classification: LimitClassificationResult = {
      outOfScope: true,
      reason: "zai-code-not-covered",
    };
    expect(
      decideFirstDetection({ classification, observedAt, now: observedAt, toggles: BOTH_ON }),
    ).toEqual({ action: "ignore", reason: "zai-code-not-covered" });
  });
});

describe("decideRehit", () => {
  const NOW = at("2026-10-06T12:00:00Z");
  const base: RehitInput = {
    classification: zai(NOW - 10 * MINUTE),
    observedAt: NOW,
    now: NOW,
    toggles: BOTH_ON,
    rehits: 0,
    previous: { window: "five-hour" },
  };
  const unparseable: LimitClassificationResult = { outOfScope: true, reason: "zai-no-reset-time" };

  it("cancels when the toggle is off, even at the rehit limit", () => {
    expect(decideRehit({ ...base, toggles: { fiveHour: false }, rehits: 0 })).toEqual({
      action: "cancelled",
      reason: "toggle-off",
    });
    expect(decideRehit({ ...base, toggles: { fiveHour: false }, rehits: MAX_REHITS })).toEqual({
      action: "cancelled",
      reason: "toggle-off",
    });
    expect(decideRehit({ ...base, rehits: MAX_REHITS })).toEqual({
      action: "gave-up",
      reason: "limit",
    });
  });

  it("gives up with limit before it gives up as unparseable", () => {
    expect(decideRehit({ ...base, classification: unparseable, rehits: MAX_REHITS })).toEqual({
      action: "gave-up",
      reason: "limit",
    });
    expect(decideRehit({ ...base, classification: unparseable, rehits: 0 })).toEqual({
      action: "gave-up",
      reason: "unparseable",
    });
  });

  it("judges the toggle by the previous window when the new error cannot be classified", () => {
    const toggles = { fiveHour: true, weeklyOrLonger: false };
    expect(
      decideRehit({
        ...base,
        toggles,
        classification: unparseable,
        previous: { window: "weekly-or-longer" },
      }),
    ).toEqual({ action: "cancelled", reason: "toggle-off" });
    expect(
      decideRehit({
        ...base,
        toggles,
        classification: unparseable,
        previous: { window: "five-hour" },
      }),
    ).toEqual({ action: "gave-up", reason: "unparseable" });
  });

  it("judges the toggle by the window of the new error when it can be classified", () => {
    expect(
      decideRehit({
        ...base,
        toggles: { fiveHour: true, weeklyOrLonger: false },
        classification: codex(NOW + 6000 * MINUTE, "weekly-or-longer"),
        previous: { window: "five-hour" },
      }),
    ).toEqual({ action: "cancelled", reason: "toggle-off" });
  });

  it("gives up as unparseable beyond the upper bound and accepts the bound itself", () => {
    const fiveHourEdge = NOW + FIVE_HOUR_UPPER_BOUND_MS;
    expect(decideRehit({ ...base, classification: zai(fiveHourEdge) }).action).toBe("pending");
    expect(decideRehit({ ...base, classification: zai(fiveHourEdge + 1) })).toEqual({
      action: "gave-up",
      reason: "unparseable",
    });
    const weeklyEdge = NOW + WEEKLY_UPPER_BOUND_MS;
    const weekly = { ...base, previous: { window: "weekly-or-longer" as const } };
    expect(
      decideRehit({ ...weekly, classification: zai(weeklyEdge, "weekly-or-longer") }).action,
    ).toBe("pending");
    expect(
      decideRehit({ ...weekly, classification: zai(weeklyEdge + 1, "weekly-or-longer") }),
    ).toEqual({ action: "gave-up", reason: "unparseable" });
  });

  it("applies no lower bound to a rehit: a past reset time backs off instead of giving up", () => {
    const stale = zai(NOW - 6 * MINUTE);
    expect(
      decideFirstDetection({ classification: stale, observedAt: NOW, now: NOW, toggles: BOTH_ON }),
      "the same stale reset time is rejected at first detection",
    ).toEqual({ action: "ignore", reason: "out-of-range" });
    expect(decideRehit({ ...base, classification: stale })).toEqual({
      action: "pending",
      wait: "backoff",
      family: "zai",
      window: "five-hour",
      resetAt: NOW - 6 * MINUTE,
      resumeAt: NOW + 5 * MINUTE,
      rehits: 1,
      source: "message",
    });
  });

  it("waits for a new reset time later than now plus the margin", () => {
    const resetAt = NOW + 60 * MINUTE;
    expect(decideRehit({ ...base, classification: codex(resetAt), rehits: 1 })).toEqual({
      action: "pending",
      wait: "reset",
      family: "codex",
      window: "five-hour",
      resetAt,
      resumeAt: resetAt + 2 * MINUTE,
      rehits: 2,
      source: "message",
    });
  });

  it("backs off when the reset time is exactly the margin away and waits one millisecond later", () => {
    const atMargin = decideRehit({ ...base, classification: zai(NOW + 2 * MINUTE) });
    const pastMargin = decideRehit({ ...base, classification: zai(NOW + 2 * MINUTE + 1) });
    expect(atMargin).toMatchObject({ wait: "backoff", resumeAt: NOW + 5 * MINUTE });
    expect(pastMargin).toMatchObject({
      wait: "reset",
      resumeAt: NOW + 2 * MINUTE + 1 + 2 * MINUTE,
    });
  });

  it("measures the margin from now rather than from the error time", () => {
    const observedAt = NOW - 30 * MINUTE;
    const resetAt = NOW + MINUTE;
    expect(decideRehit({ ...base, observedAt, classification: zai(resetAt) })).toMatchObject({
      wait: "backoff",
    });
  });

  it("backs off 5, 15 and 30 minutes, then gives up on the fourth rehit", () => {
    const stale = zai(NOW - 10 * MINUTE);
    const resumeOffsets: number[] = [];
    let rehits = 0;
    let last = decideRehit({ ...base, classification: stale, rehits });
    while (last.action === "pending") {
      resumeOffsets.push(last.resumeAt - NOW);
      expect(last.wait).toBe("backoff");
      expect(last.rehits).toBe(rehits + 1);
      rehits = last.rehits;
      last = decideRehit({ ...base, classification: stale, rehits });
    }
    expect(resumeOffsets).toEqual([5 * MINUTE, 15 * MINUTE, 30 * MINUTE]);
    expect(new Set(resumeOffsets).size).toBe(3);
    expect(rehits).toBe(3);
    expect(last).toEqual({ action: "gave-up", reason: "limit" });
  });

  describe("claude with an unchanged wall clock", () => {
    const firstObservedAt = at("2026-10-06T19:37:00+09:00");
    const errorMessage = REAL_CLAUDE_10PM;
    const first = classifyLimitError({
      provider: "pi-claude-agent-sdk",
      errorMessage,
      observedAt: firstObservedAt,
    });
    const previousWallClock: ClaudeWallClock = { hour: 22, minute: 0, timeZone: "Asia/Tokyo" };

    function rehitAt(observed: string, wallClock: ClaudeWallClock | undefined, rehits = 1) {
      const observedAt = at(observed);
      return decideRehit({
        classification: classifyLimitError({
          provider: "pi-claude-agent-sdk",
          errorMessage,
          observedAt,
        }),
        observedAt,
        now: observedAt,
        toggles: BOTH_ON,
        rehits,
        previous: { window: "five-hour", ...(wallClock ? { wallClock } : {}) },
      });
    }

    it("starts from a first detection that records the wall clock", () => {
      expect(first).toMatchObject({ wallClock: previousWallClock });
    });

    it("backs off instead of moving to the next day when observed long after the time", () => {
      const decision = rehitAt("2026-10-06T22:30:00+09:00", previousWallClock);
      expect(decision).toMatchObject({
        action: "pending",
        wait: "backoff",
        resumeAt: at("2026-10-06T22:30:00+09:00") + 15 * MINUTE,
        rehits: 2,
        wallClock: previousWallClock,
      });
    });

    it("waits for the reset time instead of backing off when the same wall clock is still ahead", () => {
      const decision = rehitAt("2026-10-06T20:10:00+09:00", previousWallClock);
      expect(decision).toMatchObject({
        action: "pending",
        wait: "reset",
        resetAt: at("2026-10-06T22:00:00+09:00"),
        resumeAt: at("2026-10-06T22:02:00+09:00"),
        rehits: 2,
        wallClock: previousWallClock,
      });
    });

    it("gives up as unparseable for the same observation when the wall clock differs", () => {
      const decision = rehitAt("2026-10-06T22:30:00+09:00", { ...previousWallClock, hour: 21 });
      expect(decision).toEqual({ action: "gave-up", reason: "unparseable" });
    });

    it("keeps backing off 5, 15, 30 minutes across rehits observed after the time", () => {
      const offsets = [0, 1, 2].map((rehits) => {
        const decision = rehitAt("2026-10-06T23:00:00+09:00", previousWallClock, rehits);
        return decision.action === "pending"
          ? decision.resumeAt - at("2026-10-06T23:00:00+09:00")
          : -1;
      });
      expect(offsets).toEqual([5 * MINUTE, 15 * MINUTE, 30 * MINUTE]);
    });

    it("compares the date as well for a dated weekly time", () => {
      const message = TEMPLATE_CLAUDE_WEEKLY_DATED;
      const observedAt = at("2026-09-17T16:00:00+09:00");
      const classification = classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: message,
        observedAt,
      });
      const dated: ClaudeWallClock = {
        month: 9,
        day: 17,
        hour: 15,
        minute: 0,
        timeZone: "Asia/Tokyo",
      };
      const common = {
        classification,
        observedAt,
        now: observedAt,
        toggles: BOTH_ON,
        rehits: 0,
      };
      expect(
        decideRehit({ ...common, previous: { window: "weekly-or-longer", wallClock: dated } }),
      ).toMatchObject({ action: "pending", wait: "backoff", resumeAt: observedAt + 5 * MINUTE });
      expect(
        decideRehit({
          ...common,
          previous: { window: "weekly-or-longer", wallClock: { ...dated, day: 16 } },
        }),
      ).toEqual({ action: "gave-up", reason: "unparseable" });
    });
  });
});

describe("sameWallClock", () => {
  const a: ClaudeWallClock = { hour: 22, minute: 0, timeZone: "Asia/Tokyo" };

  it("is true only when time, date and zone all match", () => {
    expect(sameWallClock(a, { ...a })).toBe(true);
    expect(sameWallClock(a, { ...a, hour: 21 })).toBe(false);
    expect(sameWallClock(a, { ...a, minute: 1 })).toBe(false);
    expect(sameWallClock(a, { ...a, timeZone: "UTC" })).toBe(false);
    expect(sameWallClock(a, { ...a, month: 9, day: 17 })).toBe(false);
    expect(sameWallClock({ ...a, month: 9, day: 17 }, { ...a, month: 9, day: 17 })).toBe(true);
    expect(sameWallClock({ ...a, month: 9, day: 17 }, { ...a, month: 9, day: 18 })).toBe(false);
  });

  it("is false when either side is missing", () => {
    expect(sameWallClock(undefined, a)).toBe(false);
    expect(sameWallClock(a, undefined)).toBe(false);
    expect(sameWallClock(undefined, undefined)).toBe(false);
  });
});

describe("hasSuccessBetween", () => {
  it("counts an assistant that neither errored nor was aborted", () => {
    expect(hasSuccessBetween([])).toBe(false);
    expect(hasSuccessBetween([{ role: "user" }])).toBe(false);
    expect(hasSuccessBetween([{ role: "assistant", stopReason: "error" }])).toBe(false);
    expect(hasSuccessBetween([{ role: "assistant", stopReason: "aborted" }])).toBe(false);
    expect(hasSuccessBetween([{ role: "toolResult" }])).toBe(false);
    expect(hasSuccessBetween([{ role: "assistant", stopReason: "stop" }])).toBe(true);
    expect(hasSuccessBetween([{ role: "assistant", stopReason: "toolUse" }])).toBe(true);
    expect(
      hasSuccessBetween([
        { role: "assistant", stopReason: "error" },
        { role: "toolResult" },
        { role: "assistant", stopReason: "stop" },
      ]),
    ).toBe(true);
  });
});

describe("source of the classification", () => {
  const NOW = at("2026-10-06T12:00:00Z");
  const structured: LimitClassification = {
    family: "claude",
    window: "five-hour",
    resetAt: NOW + 2 * 60 * MINUTE,
    source: "structured",
  };

  it("passes the source of a first detection into the pending plan", () => {
    const fromMessage = decideFirstDetection({
      classification: zai(NOW + 60 * MINUTE),
      observedAt: NOW,
      now: NOW,
      toggles: BOTH_ON,
    });
    const fromFields = decideFirstDetection({
      classification: structured,
      observedAt: NOW,
      now: NOW,
      toggles: BOTH_ON,
    });
    expect(fromMessage).toMatchObject({ action: "pending", source: "message" });
    expect(fromFields).toMatchObject({ action: "pending", source: "structured" });
    expect(fromFields).not.toHaveProperty("wallClock");
  });

  it("passes the source of the new error into a rehit plan", () => {
    const rehit = decideRehit({
      classification: structured,
      observedAt: NOW,
      now: NOW,
      toggles: BOTH_ON,
      rehits: 0,
      previous: { window: "five-hour", wallClock: { hour: 22, minute: 0, timeZone: "Asia/Tokyo" } },
    });
    expect(rehit).toMatchObject({
      action: "pending",
      wait: "reset",
      source: "structured",
      resumeAt: structured.resetAt + RESUME_MARGIN_MS,
    });
  });

  it("does not treat a structured claude time as the previous wall clock", () => {
    const rehit = decideRehit({
      classification: { ...structured, resetAt: NOW - MINUTE },
      observedAt: NOW,
      now: NOW,
      toggles: BOTH_ON,
      rehits: 0,
      previous: { window: "five-hour" },
    });
    expect(rehit).toMatchObject({ action: "pending", wait: "backoff", source: "structured" });
  });
});
