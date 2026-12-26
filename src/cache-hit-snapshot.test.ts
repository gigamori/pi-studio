import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { getCacheHitSnapshot } from "./cache-hit-snapshot.ts";

type Usage = { input: number; cacheRead: number; cacheWrite: number };

function assistant(usage: Usage, stopReason: string = "stop", totalTokens?: number): any {
  return {
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    api: "faux",
    provider: "faux",
    model: "faux-1",
    usage: {
      ...usage,
      output: 10,
      totalTokens: totalTokens ?? usage.input + usage.cacheRead + usage.cacheWrite + 10,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: 1,
  };
}

function user(text = "hi"): any {
  return { role: "user", content: text, timestamp: 1 };
}

const A: Usage = { input: 30, cacheRead: 970, cacheWrite: 0 };
const B: Usage = { input: 7, cacheRead: 400, cacheWrite: 53 };
const C: Usage = { input: 11, cacheRead: 0, cacheWrite: 600 };

function sessionOf(sm: SessionManager): any {
  return { sessionManager: sm };
}

function newManager(): SessionManager {
  return SessionManager.inMemory("/path/to/project");
}

describe("getCacheHitSnapshot", () => {
  it("returns the usage of the latest response, not an earlier one", () => {
    const sm = newManager();
    sm.appendMessage(user());
    sm.appendMessage(assistant(A));
    sm.appendMessage(user());
    sm.appendMessage(assistant(B));
    expect(A, "the two responses differ, so choosing the wrong one is visible").not.toEqual(B);
    expect(getCacheHitSnapshot(sessionOf(sm))).toEqual(B);
  });

  it("ignores cache warming refreshes recorded after the response", () => {
    const sm = newManager();
    sm.appendMessage(user());
    sm.appendMessage(assistant(A));
    sm.appendUsage("cache_warm", "faux", "faux-1", {
      input: 1,
      output: 0,
      cacheRead: 999_999,
      cacheWrite: 0,
      totalTokens: 1_000_000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    });
    expect(getCacheHitSnapshot(sessionOf(sm))).toEqual(A);
  });

  it.each(["error", "aborted"])(
    "returns nothing when the latest response ended with %s, even though it reports usage",
    (stopReason) => {
      const sm = newManager();
      sm.appendMessage(user());
      sm.appendMessage(assistant(A));
      sm.appendMessage(user());
      sm.appendMessage(assistant(B, stopReason));
      expect(getCacheHitSnapshot(sessionOf(sm))).toBeUndefined();
    },
  );

  it.each(["error", "aborted"])(
    "shows the next response again after a %s response",
    (stopReason) => {
      const sm = newManager();
      sm.appendMessage(user());
      sm.appendMessage(assistant(A, stopReason));
      sm.appendMessage(user());
      sm.appendMessage(assistant(C));
      expect(getCacheHitSnapshot(sessionOf(sm))).toEqual(C);
    },
  );

  it("returns nothing when the latest response ended normally with all-zero usage", () => {
    const sm = newManager();
    sm.appendMessage(user());
    sm.appendMessage(assistant(A));
    sm.appendMessage(user());
    const zero = assistant({ input: 0, cacheRead: 0, cacheWrite: 0 }, "stop", 0);
    zero.usage.output = 0;
    sm.appendMessage(zero);
    expect(
      getCacheHitSnapshot(sessionOf(sm)),
      "must not fall back to the earlier response",
    ).toBeUndefined();
  });

  it("shows the next response again after an all-zero usage response", () => {
    const sm = newManager();
    sm.appendMessage(user());
    const zero = assistant({ input: 0, cacheRead: 0, cacheWrite: 0 }, "stop", 0);
    zero.usage.output = 0;
    sm.appendMessage(zero);
    sm.appendMessage(user());
    sm.appendMessage(assistant(B));
    expect(getCacheHitSnapshot(sessionOf(sm))).toEqual(B);
  });

  it("returns nothing after a compaction until a new response arrives", () => {
    const sm = newManager();
    const firstUser = sm.appendMessage(user());
    sm.appendMessage(assistant(A));
    sm.appendCompaction("summary", firstUser, 1000);
    expect(getCacheHitSnapshot(sessionOf(sm))).toBeUndefined();
    sm.appendMessage(user());
    expect(getCacheHitSnapshot(sessionOf(sm))).toBeUndefined();
  });

  it("returns the new response after a compaction, not the one before it", () => {
    const sm = newManager();
    const firstUser = sm.appendMessage(user());
    sm.appendMessage(assistant(A));
    sm.appendCompaction("summary", firstUser, 1000);
    sm.appendMessage(user());
    sm.appendMessage(assistant(B));
    expect(getCacheHitSnapshot(sessionOf(sm))).toEqual(B);
  });

  it("returns nothing after a context edit until a new response arrives", () => {
    const sm = newManager();
    const firstUser = sm.appendMessage(user("first"));
    sm.appendMessage(assistant(A));
    sm.appendContextEdit(firstUser, { content: "edited" });
    expect(getCacheHitSnapshot(sessionOf(sm))).toBeUndefined();
  });

  it("returns the new response after a context edit, not the one before it", () => {
    const sm = newManager();
    const firstUser = sm.appendMessage(user("first"));
    sm.appendMessage(assistant(A));
    sm.appendContextEdit(firstUser, { content: "edited" });
    sm.appendMessage(user());
    sm.appendMessage(assistant(C));
    expect(getCacheHitSnapshot(sessionOf(sm))).toEqual(C);
  });

  it("returns nothing when there is no response", () => {
    const sm = newManager();
    expect(getCacheHitSnapshot(sessionOf(sm))).toBeUndefined();
    sm.appendMessage(user());
    expect(getCacheHitSnapshot(sessionOf(sm))).toBeUndefined();
  });

  it("returns nothing, and does not throw, when the branch cannot be read", () => {
    const session = {
      sessionManager: {
        getBranch: () => {
          throw new Error("branch unavailable");
        },
      },
    } as never;
    expect(getCacheHitSnapshot(session)).toBeUndefined();
    expect(getCacheHitSnapshot(undefined)).toBeUndefined();
  });

  it("follows the current branch after navigating to an earlier entry", () => {
    const sm = newManager();
    sm.appendMessage(user());
    const firstResponse = sm.appendMessage(assistant(A));
    sm.appendMessage(user());
    sm.appendMessage(assistant(B));
    expect(getCacheHitSnapshot(sessionOf(sm))).toEqual(B);
    sm.branch(firstResponse);
    expect(getCacheHitSnapshot(sessionOf(sm)), "the later response is on another branch").toEqual(
      A,
    );
  });
});
