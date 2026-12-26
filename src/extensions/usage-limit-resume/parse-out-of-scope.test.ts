import { describe, expect, it } from "vitest";
import { classifyLimitError, isOutOfScope, type OutOfScopeReason } from "./parse.ts";

const DOT = String.fromCharCode(0xb7);
const OBSERVED_AT = Date.parse("2026-10-06T19:37:00+09:00");

interface Sample {
  provider: string;
  errorMessage: string;
  reason: OutOfScopeReason;
}

const real = (provider: string, errorMessage: string, reason: OutOfScopeReason): Sample => ({
  provider,
  errorMessage,
  reason,
});

const constructed = (provider: string, errorMessage: string, reason: OutOfScopeReason): Sample => ({
  provider,
  errorMessage,
  reason,
});

const constructedClaude = (
  errorMessage: string,
  reason: OutOfScopeReason = "claude-no-target-form",
): Sample => constructed("pi-claude-agent-sdk", errorMessage, reason);

const REAL_CODEX_WS = "Codex error: The usage limit has been reached";
const REAL_ZAI_1302 = '429: {"code":"1302","message":"Rate limit reached for requests"}';
const REAL_CLAUDE_10PM = `Subprocess failed: You've hit your session limit ${DOT} resets 10pm (Asia/Tokyo)`;
const TEMPLATE_CODEX_104 =
  "You have hit your ChatGPT usage limit (plus plan). Try again in ~104 min.";
const TEMPLATE_ZAI_1308 =
  '429: {"code":"1308","message":"Usage limit reached for 5 hour. Your limit will reset at 2026-10-06 22:30:00"}';

function expectAllOutOfScope(samples: Sample[]): void {
  for (const sample of samples) {
    expect(
      classifyLimitError({
        provider: sample.provider,
        errorMessage: sample.errorMessage,
        observedAt: OBSERVED_AT,
      }),
      sample.errorMessage,
    ).toEqual({ outOfScope: true, reason: sample.reason });
  }
}

describe("classifyLimitError: forms that are not targets", () => {
  it("rejects the codex forms without a try-again time, and accepts the SSE form with one", () => {
    expectAllOutOfScope([
      real("openai-codex", REAL_CODEX_WS, "codex-no-target-form"),
      constructed(
        "openai-codex",
        "You have hit your ChatGPT usage limit (plus plan).",
        "codex-no-target-form",
      ),
      constructed(
        "openai-codex",
        "You have hit your ChatGPT usage limit (plus plan). Try again later.",
        "codex-no-target-form",
      ),
      constructed("openai-codex", "429 Too Many Requests", "codex-no-target-form"),
    ]);
    const control = classifyLimitError({
      provider: "openai-codex",
      errorMessage: TEMPLATE_CODEX_104,
      observedAt: OBSERVED_AT,
    });
    expect(isOutOfScope(control)).toBe(false);
    expect(control).toMatchObject({ family: "codex", window: "five-hour" });
  });

  it("rejects zai 1302 and other codes, and accepts 1308 in the same shape", () => {
    expectAllOutOfScope([
      real("zai", REAL_ZAI_1302, "zai-code-not-covered"),
      constructed(
        "zai",
        '429: {"code":"1234","message":"Something else. Your limit will reset at 2026-10-06 14:56:56"}',
        "zai-code-not-covered",
      ),
      constructed(
        "zai",
        '429: {"code":"1305","message":"Too many requests"}',
        "zai-code-not-covered",
      ),
      constructed("zai", "429 Too Many Requests", "zai-no-code"),
      constructed(
        "zai",
        '429: {"code":"1308","message":"Usage limit reached for 5 hour."}',
        "zai-no-reset-time",
      ),
    ]);
    const control = classifyLimitError({
      provider: "zai",
      errorMessage: TEMPLATE_ZAI_1308,
      observedAt: OBSERVED_AT,
    });
    expect(isOutOfScope(control)).toBe(false);
    expect(control).toMatchObject({ family: "zai", window: "five-hour" });
  });

  it("rejects claude windows, credit and spend forms, and messages without a reset, and accepts the session form", () => {
    expectAllOutOfScope([
      constructedClaude(`You've hit your Opus limit ${DOT} resets 3pm (Asia/Tokyo)`),
      constructedClaude(`You've hit your Sonnet limit ${DOT} resets 3pm (Asia/Tokyo)`),
      constructedClaude(`You've hit your Fable limit ${DOT} resets 3pm (Asia/Tokyo)`),
      constructedClaude(`You've hit your usage credit limit ${DOT} resets 3pm (Asia/Tokyo)`),
      constructedClaude(`You've reached your Fable 5 limit ${DOT} resets 3pm (Asia/Tokyo)`),
      constructedClaude("You've hit your organization's monthly spend limit"),
      constructedClaude("Usage credits are required to continue"),
      constructedClaude("You're out of extra usage"),
      constructedClaude("You've hit your session limit"),
      constructedClaude("Subprocess failed: You've hit your weekly limit"),
      constructedClaude("Subprocess failed: Claude Code returned an error result"),
    ]);
    const control = classifyLimitError({
      provider: "pi-claude-agent-sdk",
      errorMessage: REAL_CLAUDE_10PM,
      observedAt: OBSERVED_AT,
    });
    expect(isOutOfScope(control)).toBe(false);
    expect(control).toMatchObject({ family: "claude", window: "five-hour" });
  });

  it("rejects providers outside the three families, even with a target message", () => {
    expectAllOutOfScope([
      constructed("anthropic", REAL_CLAUDE_10PM, "provider-not-covered"),
      constructed("anthropic", TEMPLATE_CODEX_104, "provider-not-covered"),
      constructed("openai", REAL_CODEX_WS, "provider-not-covered"),
      constructed("", REAL_ZAI_1302, "provider-not-covered"),
    ]);
    const control = classifyLimitError({
      provider: "pi-claude-agent-sdk",
      errorMessage: REAL_CLAUDE_10PM,
      observedAt: OBSERVED_AT,
    });
    expect(isOutOfScope(control)).toBe(false);
  });

  it("keeps a target form whose time cannot be used apart from forms that are not targets", () => {
    const unusableTime = classifyLimitError({
      provider: "pi-claude-agent-sdk",
      errorMessage: `You've hit your session limit ${DOT} resets 10pm (Mars/Phobos)`,
      observedAt: OBSERVED_AT,
    });
    const notATarget = classifyLimitError({
      provider: "pi-claude-agent-sdk",
      errorMessage: "You've hit your session limit",
      observedAt: OBSERVED_AT,
    });
    expect(unusableTime).toEqual({ outOfScope: true, reason: "claude-invalid-time-zone" });
    expect(notATarget).toEqual({ outOfScope: true, reason: "claude-no-target-form" });
    expect(unusableTime).not.toEqual(notATarget);
  });
});
