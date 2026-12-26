import { describe, expect, it } from "vitest";
import {
  CODEX_FIVE_HOUR_MAX_MINUTES,
  DEFAULT_PROVIDER_FAMILIES,
  classifyLimitError,
  isOutOfScope,
  type LimitClassificationResult,
} from "./parse.ts";

const DOT = String.fromCharCode(0xb7);
const CURLY_APOSTROPHE = String.fromCharCode(0x2019);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function at(iso: string): number {
  return Date.parse(iso);
}

function buildZai(code: string, message: string): string {
  return `429: ${JSON.stringify({ code, message })}`;
}

function buildClaude(window: "session" | "weekly", resets: string): string {
  return `You've hit your ${window} limit ${DOT} resets ${resets}`;
}

function inScope(result: LimitClassificationResult) {
  if (isOutOfScope(result)) throw new Error(`out of scope: ${result.reason}`);
  return result;
}

const templateZai = buildZai;
const constructedZai = buildZai;
const templateClaude = buildClaude;
const constructedClaude = buildClaude;
const templateCodex = buildCodex;
const constructedCodex = buildCodex;

const CONSTRUCTED_CODEX_NO_PLAN = "You have hit your ChatGPT usage limit. Try again in ~104 min.";
const CONSTRUCTED_CODEX_HUGE_N =
  "You have hit your ChatGPT usage limit (plus plan). Try again in ~99999999999999999999 min.";
const REAL_CLAUDE_10PM = `Subprocess failed: You've hit your session limit ${DOT} resets 10pm (Asia/Tokyo)`;
const TEMPLATE_ZAI_1308 = templateZai(
  "1308",
  "Usage limit reached for 5 hour. Your limit will reset at 2026-09-14 04:09:12",
);
const TEMPLATE_ZAI_1310 = templateZai(
  "1310",
  "Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-10-06 14:56:56",
);

function buildCodex(minutes: number): string {
  return `You have hit your ChatGPT usage limit (plus plan). Try again in ~${minutes} min.`;
}

describe("classifyLimitError: zai", () => {
  const observedAt = at("2026-09-13T19:36:00Z");

  it("reads a 1308 reset time as +08:00 and classifies it as five-hour", () => {
    const result = inScope(
      classifyLimitError({ provider: "zai", errorMessage: TEMPLATE_ZAI_1308, observedAt }),
    );
    expect(result.family).toBe("zai");
    expect(result.window).toBe("five-hour");
    expect(result.resetAt).toBe(at("2026-09-13T20:09:12Z"));
    expect(result.wallClock).toBeUndefined();
  });

  it("differs from the +09:00 reading, which would fall before the error", () => {
    const result = inScope(
      classifyLimitError({ provider: "zai", errorMessage: TEMPLATE_ZAI_1308, observedAt }),
    );
    const plus09 = at("2026-09-14T04:09:12+09:00");
    expect(plus09, "the +09:00 reading is before the error, the +08:00 reading after").toBeLessThan(
      observedAt,
    );
    expect(result.resetAt).toBeGreaterThan(observedAt);
    expect(result.resetAt - plus09).toBe(60 * MINUTE);
  });

  it("classifies 1310 as weekly-or-longer with the +08:00 reading", () => {
    const result = inScope(
      classifyLimitError({
        provider: "zai",
        errorMessage: TEMPLATE_ZAI_1310,
        observedAt: at("2026-10-05T10:00:00Z"),
      }),
    );
    expect(result.window).toBe("weekly-or-longer");
    expect(result.resetAt).toBe(at("2026-10-06T06:56:56Z"));
  });

  it("falls back to the code pattern when the JSON is cut off", () => {
    const cut =
      '429: {"code":"1308","message":"Usage limit reached for 5 hour. Your limit will reset at 2026-09-14 04:09:12';
    const result = inScope(classifyLimitError({ provider: "zai", errorMessage: cut, observedAt }));
    expect(result.window).toBe("five-hour");
    expect(result.resetAt).toBe(at("2026-09-13T20:09:12Z"));
  });

  it("falls back to the code pattern when the JSON has no top-level code", () => {
    const nested = `429: ${JSON.stringify({
      error: {
        code: "1308",
        message: "Usage limit reached for 5 hour. Your limit will reset at 2026-09-14 04:09:12",
      },
    })}`;
    const result = inScope(
      classifyLimitError({ provider: "zai", errorMessage: nested, observedAt }),
    );
    expect(result.window).toBe("five-hour");
    expect(result.resetAt).toBe(at("2026-09-13T20:09:12Z"));
  });

  it("accepts a numeric code", () => {
    const numeric = `429: ${JSON.stringify({
      code: 1310,
      message: "Weekly/Monthly Limit Exhausted. Your limit will reset at 2026-10-06 14:56:56",
    })}`;
    const result = inScope(
      classifyLimitError({
        provider: "zai",
        errorMessage: numeric,
        observedAt: at("2026-10-05T10:00:00Z"),
      }),
    );
    expect(result.window).toBe("weekly-or-longer");
  });

  it("rejects a reset time that is not a real calendar time", () => {
    const impossible = constructedZai(
      "1308",
      "Usage limit reached for 5 hour. Your limit will reset at 2026-02-30 10:00:00",
    );
    expect(classifyLimitError({ provider: "zai", errorMessage: impossible, observedAt })).toEqual({
      outOfScope: true,
      reason: "zai-invalid-reset-time",
    });
  });
});

describe("classifyLimitError: claude", () => {
  it("resolves 10pm in Asia/Tokyo to the same instant Claude Code reported", () => {
    const result = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: REAL_CLAUDE_10PM,
        observedAt: at("2026-10-06T19:37:00+09:00"),
      }),
    );
    expect(result.family).toBe("claude");
    expect(result.window).toBe("five-hour");
    expect(result.resetAt).toBe(1791291600 * 1000);
    expect(result.wallClock).toEqual({ hour: 22, minute: 0, timeZone: "Asia/Tokyo" });
  });

  it("rolls 1:10am over to the next day when the error is late at night", () => {
    const result = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: templateClaude("session", "1:10am (Asia/Tokyo)"),
        observedAt: at("2026-09-13T23:17:00+09:00"),
      }),
    );
    expect(result.resetAt).toBe(at("2026-09-14T01:10:00+09:00"));
    expect(result.wallClock).toEqual({ hour: 1, minute: 10, timeZone: "Asia/Tokyo" });
  });

  it("uses the date when present and gives a result two days off when the date is removed", () => {
    const observedAt = at("2026-09-15T14:43:00+09:00");
    const dated = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: templateClaude("weekly", "Sep 17, 3pm (Asia/Tokyo)"),
        observedAt,
      }),
    );
    const stripped = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: constructedClaude("weekly", "3pm (Asia/Tokyo)"),
        observedAt,
      }),
    );
    expect(dated.window).toBe("weekly-or-longer");
    expect(dated.resetAt).toBe(at("2026-09-17T15:00:00+09:00"));
    expect(stripped.resetAt).toBe(at("2026-09-15T15:00:00+09:00"));
    expect(dated.resetAt, "the date-stripped reading is the wrong one").not.toBe(stripped.resetAt);
    expect(dated.resetAt - stripped.resetAt).toBe(2 * DAY);
    expect(dated.wallClock).toEqual({
      month: 9,
      day: 17,
      hour: 15,
      minute: 0,
      timeZone: "Asia/Tokyo",
    });
    expect(stripped.wallClock).toEqual({ hour: 15, minute: 0, timeZone: "Asia/Tokyo" });
  });

  it("moves to the next year when the dated time has already passed this year", () => {
    const result = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: constructedClaude("weekly", "Jan 2, 3pm (Asia/Tokyo)"),
        observedAt: at("2026-12-30T10:00:00+09:00"),
      }),
    );
    expect(result.resetAt).toBe(at("2027-01-02T15:00:00+09:00"));
  });

  it("matches inside a Subprocess failed prefix, a progress saved suffix and a joined message", () => {
    const observedAt = at("2026-10-06T19:37:00+09:00");
    const core = `You've hit your session limit ${DOT} resets 10pm (Asia/Tokyo)`;
    const variants = [
      core,
      `Subprocess failed: ${core}`,
      `${core} ${DOT} progress saved`,
      `Subprocess failed: ${core} ${DOT} progress saved`,
      `something went wrong; ${core}; another problem`,
    ];
    for (const errorMessage of variants) {
      const result = inScope(
        classifyLimitError({ provider: "pi-claude-agent-sdk", errorMessage, observedAt }),
      );
      expect(result.resetAt, errorMessage).toBe(at("2026-10-06T22:00:00+09:00"));
    }
  });

  it("accepts a typographic apostrophe", () => {
    const result = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: `You${CURLY_APOSTROPHE}ve hit your session limit ${DOT} resets 10pm (Asia/Tokyo)`,
        observedAt: at("2026-10-06T19:37:00+09:00"),
      }),
    );
    expect(result.resetAt).toBe(at("2026-10-06T22:00:00+09:00"));
  });

  it("picks the same day when the error is observed 30 seconds after the hour", () => {
    const result = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: REAL_CLAUDE_10PM,
        observedAt: at("2026-10-06T22:00:30+09:00"),
      }),
    );
    expect(result.resetAt).toBe(at("2026-10-06T22:00:00+09:00"));
  });

  it("switches to the next day exactly when the observation is five minutes after the hour", () => {
    const justBefore = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: REAL_CLAUDE_10PM,
        observedAt: at("2026-10-06T22:04:59.999+09:00"),
      }),
    );
    const atBoundary = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: REAL_CLAUDE_10PM,
        observedAt: at("2026-10-06T22:05:00+09:00"),
      }),
    );
    expect(justBefore.resetAt).toBe(at("2026-10-06T22:00:00+09:00"));
    expect(atBoundary.resetAt).toBe(at("2026-10-07T22:00:00+09:00"));
  });

  it("converts 12am to hour 0 and 12pm to hour 12", () => {
    const midnight = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: constructedClaude("session", "12am (Asia/Tokyo)"),
        observedAt: at("2026-10-06T20:00:00+09:00"),
      }),
    );
    const noon = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: constructedClaude("session", "12:30pm (Asia/Tokyo)"),
        observedAt: at("2026-10-06T09:00:00+09:00"),
      }),
    );
    expect(midnight.resetAt).toBe(at("2026-10-07T00:00:00+09:00"));
    expect(midnight.wallClock?.hour).toBe(0);
    expect(noon.resetAt).toBe(at("2026-10-06T12:30:00+09:00"));
    expect(noon.wallClock?.hour).toBe(12);
  });

  it("applies the offset in force on the target day across a daylight saving change", () => {
    const result = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: constructedClaude("session", "3pm (America/New_York)"),
        observedAt: at("2026-03-07T21:00:00Z"),
      }),
    );
    expect(result.resetAt).toBe(at("2026-03-08T19:00:00Z"));
    expect(result.resetAt, "using the offset at observation time would give 20:00Z").not.toBe(
      at("2026-03-08T20:00:00Z"),
    );
  });

  it("is out of scope for an unknown time zone, and in scope for the same text with a known one", () => {
    const observedAt = at("2026-10-06T19:37:00+09:00");
    expect(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: constructedClaude("session", "10pm (Mars/Phobos)"),
        observedAt,
      }),
    ).toEqual({ outOfScope: true, reason: "claude-invalid-time-zone" });
    expect(
      isOutOfScope(
        classifyLimitError({
          provider: "pi-claude-agent-sdk",
          errorMessage: templateClaude("session", "10pm (Asia/Tokyo)"),
          observedAt,
        }),
      ),
    ).toBe(false);
  });

  it("is out of scope for a clock or date that does not exist", () => {
    const observedAt = at("2026-10-06T19:37:00+09:00");
    for (const resets of ["13pm (Asia/Tokyo)", "0am (Asia/Tokyo)", "3:75pm (Asia/Tokyo)"]) {
      expect(
        classifyLimitError({
          provider: "pi-claude-agent-sdk",
          errorMessage: constructedClaude("session", resets),
          observedAt,
        }),
        resets,
      ).toEqual({ outOfScope: true, reason: "claude-invalid-time" });
    }
    expect(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: constructedClaude("weekly", "Feb 30, 3pm (Asia/Tokyo)"),
        observedAt,
      }),
    ).toEqual({ outOfScope: true, reason: "claude-invalid-time" });
  });
});

describe("classifyLimitError: codex", () => {
  const observedAt = at("2026-10-05T07:00:00Z");

  it("treats N up to the boundary as five-hour and above it as weekly-or-longer", () => {
    const cases: [number, "five-hour" | "weekly-or-longer", (minutes: number) => string][] = [
      [20, "five-hour", templateCodex],
      [104, "five-hour", templateCodex],
      [CODEX_FIVE_HOUR_MAX_MINUTES, "five-hour", constructedCodex],
      [CODEX_FIVE_HOUR_MAX_MINUTES + 1, "weekly-or-longer", constructedCodex],
      [5187, "weekly-or-longer", templateCodex],
    ];
    expect(CODEX_FIVE_HOUR_MAX_MINUTES).toBe(300);
    for (const [minutes, window, build] of cases) {
      const result = inScope(
        classifyLimitError({
          provider: "openai-codex",
          errorMessage: build(minutes),
          observedAt,
        }),
      );
      expect(result.family).toBe("codex");
      expect(result.window, `N=${minutes}`).toBe(window);
      expect(result.resetAt, `N=${minutes}`).toBe(observedAt + minutes * MINUTE);
    }
  });

  it("accepts the message without a plan name", () => {
    const result = inScope(
      classifyLimitError({
        provider: "openai-codex",
        errorMessage: CONSTRUCTED_CODEX_NO_PLAN,
        observedAt,
      }),
    );
    expect(result.resetAt).toBe(observedAt + 104 * MINUTE);
  });

  it("is out of scope when N is too large to be a time", () => {
    expect(
      classifyLimitError({
        provider: "openai-codex",
        errorMessage: CONSTRUCTED_CODEX_HUGE_N,
        observedAt,
      }),
    ).toEqual({ outOfScope: true, reason: "codex-invalid-minutes" });
  });
});

describe("classifyLimitError: provider mapping", () => {
  const observedAt = at("2026-10-06T19:37:00+09:00");

  it("maps the three provider ids by default", () => {
    expect(DEFAULT_PROVIDER_FAMILIES).toEqual({
      zai: "zai",
      "pi-claude-agent-sdk": "claude",
      "openai-codex": "codex",
    });
  });

  it("is out of scope for the same claude text under the anthropic provider", () => {
    expect(
      classifyLimitError({ provider: "anthropic", errorMessage: REAL_CLAUDE_10PM, observedAt }),
    ).toEqual({ outOfScope: true, reason: "provider-not-covered" });
    expect(
      isOutOfScope(
        classifyLimitError({
          provider: "pi-claude-agent-sdk",
          errorMessage: REAL_CLAUDE_10PM,
          observedAt,
        }),
      ),
    ).toBe(false);
  });

  it("replaces the default table when providerFamilies is given", () => {
    const providerFamilies = { "faux-zai": "zai", "faux-claude": "claude" } as const;
    const mapped = classifyLimitError({
      provider: "faux-zai",
      errorMessage: TEMPLATE_ZAI_1308,
      observedAt: at("2026-09-13T19:36:00Z"),
      providerFamilies,
    });
    expect(inScope(mapped).family).toBe("zai");
    expect(
      classifyLimitError({
        provider: "zai",
        errorMessage: TEMPLATE_ZAI_1308,
        observedAt: at("2026-09-13T19:36:00Z"),
        providerFamilies,
      }),
    ).toEqual({ outOfScope: true, reason: "provider-not-covered" });
    expect(
      inScope(
        classifyLimitError({
          provider: "faux-claude",
          errorMessage: REAL_CLAUDE_10PM,
          observedAt,
          providerFamilies,
        }),
      ).family,
    ).toBe("claude");
  });

  it("does not resolve object prototype keys as providers", () => {
    for (const provider of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(
        classifyLimitError({ provider, errorMessage: REAL_CLAUDE_10PM, observedAt }),
        provider,
      ).toEqual({ outOfScope: true, reason: "provider-not-covered" });
    }
  });

  it("is out of scope for a missing message or a non-finite observation time", () => {
    expect(classifyLimitError({ provider: "zai", errorMessage: "", observedAt: 0 })).toEqual({
      outOfScope: true,
      reason: "no-error-message",
    });
    expect(
      classifyLimitError({
        provider: "zai",
        errorMessage: TEMPLATE_ZAI_1308,
        observedAt: Number.NaN,
      }),
    ).toEqual({ outOfScope: true, reason: "invalid-observed-at" });
  });
});

describe("classifyLimitError: claude 5-hour wording", () => {
  const observedAt = at("2026-11-05T06:01:18.070Z");
  const REAL_5_HOUR = `Subprocess failed: You've hit your 5-hour limit ${DOT} resets 4:40pm (Asia/Tokyo)`;

  it("reads the 2026-11-05 wording as five-hour with the reset time 4:40pm JST", () => {
    const result = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: REAL_5_HOUR,
        observedAt,
      }),
    );
    expect(result.family).toBe("claude");
    expect(result.window).toBe("five-hour");
    expect(result.resetAt).toBe(1793864400000);
    expect(result.source).toBe("message");
    expect(result.wallClock).toEqual({ hour: 16, minute: 40, timeZone: "Asia/Tokyo" });
  });

  it("keeps session as five-hour and weekly as weekly-or-longer", () => {
    const session = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: buildClaude("session", "4:40pm (Asia/Tokyo)"),
        observedAt,
      }),
    );
    const weekly = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: buildClaude("weekly", "4:40pm (Asia/Tokyo)"),
        observedAt,
      }),
    );
    expect(session.window).toBe("five-hour");
    expect(weekly.window).toBe("weekly-or-longer");
  });

  it("still leaves a window name that is none of session, 5-hour and weekly out of scope", () => {
    const result = classifyLimitError({
      provider: "pi-claude-agent-sdk",
      errorMessage: `You've hit your 7-day limit ${DOT} resets 4:40pm (Asia/Tokyo)`,
      observedAt,
    });
    expect(isOutOfScope(result) && result.reason).toBe("claude-no-target-form");
  });
});

describe("classifyLimitError: claude structured rate limit", () => {
  const observedAt = at("2026-11-05T06:01:18.070Z");
  const RESETS_AT_SECONDS = 1793864400;
  const NOT_A_TARGET_FORM = "Subprocess failed: Claude Code returned an error result";
  const OTHER_TIME_WORDING = buildClaude("session", "10pm (Asia/Tokyo)");

  function structured(
    rateLimit: { status: unknown; resetsAt: unknown; rateLimitType: unknown; errorCode?: unknown },
    errorMessage = NOT_A_TARGET_FORM,
    provider = "pi-claude-agent-sdk",
  ) {
    return classifyLimitError({ provider, errorMessage, observedAt, rateLimit });
  }

  it.each([
    ["five_hour", "five-hour"],
    ["seven_day", "weekly-or-longer"],
    ["seven_day_opus", "weekly-or-longer"],
    ["seven_day_sonnet", "weekly-or-longer"],
    ["seven_day_overage_included", "weekly-or-longer"],
  ] as const)(
    "classifies rateLimitType %s as %s from the structured fields alone",
    (type, window) => {
      const result = inScope(
        structured({ status: "rejected", resetsAt: RESETS_AT_SECONDS, rateLimitType: type }),
      );
      expect(result.family).toBe("claude");
      expect(result.window).toBe(window);
      expect(result.source).toBe("structured");
    },
  );

  it("reads resetsAt as epoch seconds and gives no wall clock", () => {
    const result = inScope(
      structured({ status: "rejected", resetsAt: RESETS_AT_SECONDS, rateLimitType: "five_hour" }),
    );
    expect(result.resetAt).toBe(RESETS_AT_SECONDS * 1000);
    expect(result.resetAt).toBe(at("2026-11-05T16:40:00+09:00"));
    expect(result.wallClock).toBeUndefined();
  });

  it("prefers the structured reset time over the one in the message", () => {
    const fromMessage = inScope(
      classifyLimitError({
        provider: "pi-claude-agent-sdk",
        errorMessage: OTHER_TIME_WORDING,
        observedAt,
      }),
    );
    const result = inScope(
      structured(
        { status: "rejected", resetsAt: RESETS_AT_SECONDS, rateLimitType: "five_hour" },
        OTHER_TIME_WORDING,
      ),
    );
    expect(fromMessage.source).toBe("message");
    expect(result.source).toBe("structured");
    expect(result.resetAt).toBe(RESETS_AT_SECONDS * 1000);
    expect(result.resetAt).not.toBe(fromMessage.resetAt);
  });

  it("uses the structured fields even when the message is empty", () => {
    const result = inScope(
      structured(
        { status: "rejected", resetsAt: RESETS_AT_SECONDS, rateLimitType: "five_hour" },
        "",
      ),
    );
    expect(result.source).toBe("structured");
  });

  it.each([
    ["overage", { status: "rejected", resetsAt: RESETS_AT_SECONDS, rateLimitType: "overage" }],
    [
      "an unknown type",
      { status: "rejected", resetsAt: RESETS_AT_SECONDS, rateLimitType: "monthly" },
    ],
    [
      "a missing type",
      { status: "rejected", resetsAt: RESETS_AT_SECONDS, rateLimitType: undefined },
    ],
    [
      "status allowed",
      { status: "allowed", resetsAt: RESETS_AT_SECONDS, rateLimitType: "five_hour" },
    ],
    [
      "status allowed_warning",
      { status: "allowed_warning", resetsAt: RESETS_AT_SECONDS, rateLimitType: "five_hour" },
    ],
    [
      "a missing status",
      { status: undefined, resetsAt: RESETS_AT_SECONDS, rateLimitType: "five_hour" },
    ],
    ["a missing resetsAt", { status: "rejected", resetsAt: undefined, rateLimitType: "five_hour" }],
    ["resetsAt 0", { status: "rejected", resetsAt: 0, rateLimitType: "five_hour" }],
    ["a negative resetsAt", { status: "rejected", resetsAt: -5, rateLimitType: "five_hour" }],
    ["resetsAt NaN", { status: "rejected", resetsAt: Number.NaN, rateLimitType: "five_hour" }],
    [
      "resetsAt Infinity",
      { status: "rejected", resetsAt: Number.POSITIVE_INFINITY, rateLimitType: "five_hour" },
    ],
    [
      "a string resetsAt",
      { status: "rejected", resetsAt: String(RESETS_AT_SECONDS), rateLimitType: "five_hour" },
    ],
    ["a null resetsAt", { status: "rejected", resetsAt: null, rateLimitType: "five_hour" }],
    [
      "a resetsAt beyond the Date range",
      { status: "rejected", resetsAt: 1e15, rateLimitType: "five_hour" },
    ],
  ])("falls back to the message when the structured fields have %s", (_label, rateLimit) => {
    const result = inScope(structured(rateLimit, OTHER_TIME_WORDING));
    expect(result.source).toBe("message");
    expect(result.window).toBe("five-hour");
    expect(result.wallClock).toEqual({ hour: 22, minute: 0, timeZone: "Asia/Tokyo" });
    expect(result.resetAt).not.toBe(RESETS_AT_SECONDS * 1000);
  });

  it.each([
    ["credits_required", "credits_required"],
    ["an unknown string", "some_future_code"],
    ["an empty string", ""],
    ["null", null],
  ])(
    "falls back to the message when the structured fields carry an errorCode (%s)",
    (_label, errorCode) => {
      const result = inScope(
        structured(
          {
            status: "rejected",
            resetsAt: RESETS_AT_SECONDS,
            rateLimitType: "five_hour",
            errorCode,
          },
          OTHER_TIME_WORDING,
        ),
      );
      expect(result.source).toBe("message");
      expect(result.wallClock).toEqual({ hour: 22, minute: 0, timeZone: "Asia/Tokyo" });
      expect(result.resetAt).not.toBe(RESETS_AT_SECONDS * 1000);
    },
  );

  it("stays out of scope when the fields carry an errorCode and the message is not a target form", () => {
    const result = structured(
      {
        status: "rejected",
        resetsAt: RESETS_AT_SECONDS,
        rateLimitType: "five_hour",
        errorCode: "credits_required",
      },
      NOT_A_TARGET_FORM,
    );
    expect(isOutOfScope(result) && result.reason).toBe("claude-no-target-form");
  });

  it("uses the structured fields when errorCode is undefined", () => {
    const result = inScope(
      structured({
        status: "rejected",
        resetsAt: RESETS_AT_SECONDS,
        rateLimitType: "five_hour",
        errorCode: undefined,
      }),
    );
    expect(result.source).toBe("structured");
  });

  it("stays out of scope when the fields are unusable and the message is not a target form", () => {
    const result = structured(
      { status: "rejected", resetsAt: RESETS_AT_SECONDS, rateLimitType: "overage" },
      NOT_A_TARGET_FORM,
    );
    expect(isOutOfScope(result) && result.reason).toBe("claude-no-target-form");
  });

  it("does not use the structured fields for a provider outside the claude family", () => {
    const rateLimit = {
      status: "rejected",
      resetsAt: RESETS_AT_SECONDS,
      rateLimitType: "five_hour",
    };
    const zai = classifyLimitError({
      provider: "zai",
      errorMessage: buildZai("1308", "Your limit will reset at 2026-11-05 16:00:00"),
      observedAt,
      rateLimit,
    });
    const codex = classifyLimitError({
      provider: "openai-codex",
      errorMessage: buildCodex(104),
      observedAt,
      rateLimit,
    });
    const anthropic = structured(rateLimit, OTHER_TIME_WORDING, "anthropic");
    expect(inScope(zai).source).toBe("message");
    expect(inScope(zai).resetAt).toBe(at("2026-11-05T16:00:00+08:00"));
    expect(inScope(codex).source).toBe("message");
    expect(inScope(codex).resetAt).toBe(observedAt + 104 * MINUTE);
    expect(isOutOfScope(anthropic) && anthropic.reason).toBe("provider-not-covered");
  });

  it("uses the structured fields for a provider id mapped to claude through providerFamilies", () => {
    const result = inScope(
      classifyLimitError({
        provider: "custom-claude",
        errorMessage: NOT_A_TARGET_FORM,
        observedAt,
        providerFamilies: { "custom-claude": "claude" },
        rateLimit: { status: "rejected", resetsAt: RESETS_AT_SECONDS, rateLimitType: "five_hour" },
      }),
    );
    expect(result.source).toBe("structured");
  });

  it("marks every message-based result with source message", () => {
    const observed = at("2026-09-13T19:36:00Z");
    const zai = classifyLimitError({
      provider: "zai",
      errorMessage: TEMPLATE_ZAI_1308,
      observedAt: observed,
    });
    const codex = classifyLimitError({
      provider: "openai-codex",
      errorMessage: buildCodex(104),
      observedAt: observed,
    });
    expect(inScope(zai).source).toBe("message");
    expect(inScope(codex).source).toBe("message");
  });

  it("still returns the existing out-of-scope reason when there is no rate limit", () => {
    const result = classifyLimitError({
      provider: "pi-claude-agent-sdk",
      errorMessage: NOT_A_TARGET_FORM,
      observedAt,
    });
    expect(isOutOfScope(result) && result.reason).toBe("claude-no-target-form");
  });

  it("keeps an invalid observedAt out of scope even with usable structured fields", () => {
    const result = classifyLimitError({
      provider: "pi-claude-agent-sdk",
      errorMessage: NOT_A_TARGET_FORM,
      observedAt: Number.NaN,
      rateLimit: { status: "rejected", resetsAt: RESETS_AT_SECONDS, rateLimitType: "five_hour" },
    });
    expect(isOutOfScope(result) && result.reason).toBe("invalid-observed-at");
  });
});
