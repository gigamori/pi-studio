import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  appendCacheWarmNotice,
  cacheMissText,
  collectCacheMisses,
  collectReasoningDropTexts,
  compactionCostText,
  formatCacheWarmingUsage,
  formatTokens,
  type CacheMiss,
} from "./transcript-notices.ts";

interface UsageInit {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost?: Partial<Record<"input" | "output" | "cacheRead" | "cacheWrite" | "total", number>>;
}

function usageOf(init: UsageInit = {}): any {
  const input = init.input ?? 0;
  const output = init.output ?? 0;
  const cacheRead = init.cacheRead ?? 0;
  const cacheWrite = init.cacheWrite ?? 0;
  const cost = {
    input: (input * 3) / 1e6,
    output: (output * 15) / 1e6,
    cacheRead: (cacheRead * 0.3) / 1e6,
    cacheWrite: (cacheWrite * 3.75) / 1e6,
    ...init.cost,
  };
  const total = init.cost?.total ?? cost.input + cost.output + cost.cacheRead + cost.cacheWrite;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: { ...cost, total },
  };
}

function assistant(
  init: UsageInit & {
    timestamp: number;
    model?: string;
    responseModel?: string;
    stopReason?: string;
  },
) {
  return {
    role: "assistant",
    content: [],
    api: "anthropic-messages",
    provider: "anthropic",
    model: init.model ?? "claude-a",
    ...(init.responseModel === undefined ? {} : { responseModel: init.responseModel }),
    usage: usageOf(init),
    stopReason: init.stopReason ?? "stop",
    timestamp: init.timestamp,
  } as any;
}

let entryCounter = 0;
function messageEntry(message: any): any {
  entryCounter += 1;
  return {
    type: "message",
    id: `m${entryCounter}`,
    parentId: null,
    timestamp: new Date(message.timestamp).toISOString(),
    message,
  };
}

function warmEntry(init: UsageInit & { timestamp: number; note?: string; model?: string }): any {
  entryCounter += 1;
  return {
    type: "usage",
    kind: "cache_warm",
    id: `u${entryCounter}`,
    parentId: null,
    timestamp: new Date(init.timestamp).toISOString(),
    provider: "anthropic",
    model: init.model ?? "claude-a",
    usage: usageOf(init),
    ...(init.note === undefined ? {} : { note: init.note }),
  };
}

function summaryEntry(type: "compaction" | "branch_summary"): any {
  entryCounter += 1;
  return {
    type,
    id: `s${entryCounter}`,
    parentId: null,
    timestamp: new Date(0).toISOString(),
    summary: "s",
  };
}

const models = {
  getModel: (_provider: string, modelId: string) =>
    modelId === "unpriced" ? undefined : { cost: { cacheRead: 0.3 } },
};

function sessionOfMisses(): any[] {
  const entries: any[] = [];
  let at = 1_000_000;
  const push = (init: UsageInit & { model?: string; stopReason?: string; gap?: number }) => {
    at += init.gap ?? 1000;
    const message = assistant({ ...init, timestamp: at });
    entries.push(messageEntry(message));
    return message;
  };
  push({ input: 50_000, cacheWrite: 0, cacheRead: 0 });
  push({ input: 10, cacheRead: 49_000, cacheWrite: 900 });
  push({ input: 60_000, cacheRead: 0, cacheWrite: 0, gap: 7 * 60_000 });
  push({ input: 80_000, cacheRead: 0, cacheWrite: 0, model: "claude-b" });
  push({ input: 20, cacheRead: 80_000, cacheWrite: 100 });
  entries.push(warmEntry({ input: 5, cacheRead: 80_100, timestamp: at + 10 }));
  push({ input: 90_000, cacheRead: 100, cacheWrite: 0, gap: 40 * 60_000 });
  entries.push(summaryEntry("compaction"));
  push({ input: 70_000, cacheRead: 0, cacheWrite: 0 });
  push({ input: 1500, cacheRead: 0, cacheWrite: 70_000 });
  push({ input: 30, cacheRead: 70_000, cacheWrite: 10, stopReason: "error" });
  return entries;
}

const piDist = fileURLToPath(
  new URL("../../node_modules/@earendil-works/pi-coding-agent/dist/", import.meta.url),
);
const piCacheStats = join(piDist, "core", "cache-stats.js");
const piCacheWarmer = join(piDist, "core", "cache-warmer.js");
const piFooter = join(piDist, "modes", "interactive", "components", "footer.js");
const piBuildPresent = [piCacheStats, piCacheWarmer, piFooter].every((file) => existsSync(file));

describe.skipIf(!piBuildPresent)("copies against the installed pi build", () => {
  it("counts the same cache misses as pi on the same entries", async () => {
    const pi = await import(pathToFileURL(piCacheStats).href);
    const entries = sessionOfMisses();
    const mine = [...collectCacheMisses(entries, models).entries()];
    const theirs = [...pi.collectCacheMisses(entries, models).entries()];
    expect(mine.length).toBeGreaterThan(3);
    expect(mine).toEqual(theirs);
  });

  it("agrees with pi on random single-turn pairs", async () => {
    const pi = await import(pathToFileURL(piCacheStats).href);
    let seed = 12345;
    const next = (limit: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % limit;
    };
    for (let round = 0; round < 200; round++) {
      const entries: any[] = [];
      let at = 1_000_000;
      for (let turn = 0; turn < 4; turn++) {
        at += next(10 * 60_000);
        const message = assistant({
          input: next(90_000),
          output: next(500),
          cacheRead: next(3) === 0 ? 0 : next(90_000),
          cacheWrite: next(3) === 0 ? 0 : next(5000),
          model: next(4) === 0 ? "claude-b" : next(9) === 0 ? "unpriced" : "claude-a",
          responseModel: next(3) === 0 ? (next(2) === 0 ? "claude-a" : "claude-served") : undefined,
          timestamp: at,
        });
        entries.push(messageEntry(message));
        if (next(5) === 0)
          entries.push(
            warmEntry({
              input: 1,
              cacheRead: next(90_000),
              timestamp: at + 1,
              model: next(3) === 0 ? "claude-served" : undefined,
            }),
          );
        if (next(9) === 0)
          entries.push(summaryEntry(next(2) === 0 ? "compaction" : "branch_summary"));
      }
      expect([...collectCacheMisses(entries, models).entries()]).toEqual([
        ...pi.collectCacheMisses(entries, models).entries(),
      ]);
    }
  });

  it("does not read a differently spelled served id as a model switch, like pi", async () => {
    const pi = await import(pathToFileURL(piCacheStats).href);
    const configured = "claude-opus-5.5";
    const served = "claude-opus-5-5";
    const entries: any[] = [];
    entries.push(
      messageEntry(
        assistant({
          input: 60_000,
          model: configured,
          responseModel: served,
          timestamp: 1_000_000,
        }),
      ),
    );
    entries.push(warmEntry({ input: 5, cacheRead: 60_000, timestamp: 1_000_500, model: served }));
    entries.push(
      messageEntry(
        assistant({
          input: 70_000,
          model: configured,
          responseModel: served,
          timestamp: 1_000_000 + 40 * 60_000,
        }),
      ),
    );
    const mine = [...collectCacheMisses(entries, models).entries()];
    const theirs = [...pi.collectCacheMisses(entries, models).entries()];
    expect(theirs).toHaveLength(1);
    expect(theirs[0]![1].modelChanged).toBe(false);
    expect(mine).toEqual(theirs);
  });

  it("reads a changed served id as a model switch when the configured id is the same, like pi", async () => {
    const pi = await import(pathToFileURL(piCacheStats).href);
    const entries: any[] = [];
    entries.push(
      messageEntry(
        assistant({
          input: 100,
          cacheWrite: 60_000,
          model: "claude-a",
          responseModel: "claude-a-one",
          timestamp: 1_000_000,
        }),
      ),
    );
    entries.push(
      messageEntry(
        assistant({
          input: 70_000,
          model: "claude-a",
          responseModel: "claude-a-two",
          timestamp: 1_000_000 + 1000,
        }),
      ),
    );
    const mine = [...collectCacheMisses(entries, models).entries()];
    const theirs = [...pi.collectCacheMisses(entries, models).entries()];
    expect(theirs).toHaveLength(1);
    expect(theirs[0]![1].modelChanged).toBe(true);
    expect(mine).toEqual(theirs);
  });

  it("formats token counts like the pi footer", async () => {
    const pi = await import(pathToFileURL(piFooter).href);
    for (const count of [
      0, 7, 999, 1000, 1049, 9999, 10_000, 45_499, 999_999, 1_000_000, 9_999_999, 10_000_000,
      123_456_789,
    ]) {
      expect(formatTokens(count)).toBe(pi.formatTokens(count));
    }
  });

  it("formats cache warming usage like pi", async () => {
    const pi = await import(pathToFileURL(piCacheWarmer).href);
    for (const cost of [0, 0.0012, 0.001, 0.123456789, 1, 12.5, 0.000001]) {
      for (const note of [undefined, "idle", "streaming warm"]) {
        expect(formatCacheWarmingUsage(cost, note)).toBe(pi.formatCacheWarmingUsage(cost, note));
      }
    }
  });
});

describe("cacheMissText", () => {
  const miss = (init: Partial<CacheMiss>): CacheMiss => ({
    missedTokens: 45_000,
    missedCost: 0.123,
    idleMs: 1000,
    modelChanged: false,
    ...init,
  });

  it("words a plain miss with tokens and cost", () => {
    expect(cacheMissText(miss({}))).toBe("Cache miss: 45k tokens re-billed (~$0.12)");
  });

  it("names a model switch before an idle gap", () => {
    expect(cacheMissText(miss({ modelChanged: true, idleMs: 9 * 60_000 }))).toBe(
      "Cache miss after model switch: 45k tokens re-billed (~$0.12)",
    );
  });

  it("names an idle gap past the cache TTL in minutes", () => {
    expect(cacheMissText(miss({ idleMs: 7 * 60_000 }))).toBe(
      "Cache miss after 7m idle: 45k tokens re-billed (~$0.12)",
    );
  });

  it("leaves the cost out below one cent", () => {
    expect(cacheMissText(miss({ missedCost: 0.004 }))).toBe("Cache miss: 45k tokens re-billed");
  });

  it("shows a miss that is small in tokens when it cost 10 cents", () => {
    expect(cacheMissText(miss({ missedTokens: 5000, missedCost: 0.1 }))).toBe(
      "Cache miss: 5.0k tokens re-billed (~$0.10)",
    );
  });

  it("hides a miss under both thresholds", () => {
    expect(cacheMissText(miss({ missedTokens: 19_999, missedCost: 0.0999 }))).toBeUndefined();
  });
});

describe("compactionCostText", () => {
  it("words a compaction with the billed tokens and cost", () => {
    const usage = usageOf({
      input: 100_000,
      output: 5000,
      cacheRead: 14_000,
      cacheWrite: 1000,
      cost: { total: 0.3 },
    });
    expect(compactionCostText("compaction", usage)).toBe("Compaction: 120k tokens billed (~$0.30)");
  });

  it("words a branch summary and drops a cost under one cent", () => {
    const usage = usageOf({ input: 800, output: 100, cost: { total: 0.004 } });
    expect(compactionCostText("branch_summary", usage)).toBe("Branch summary: 900 tokens billed");
  });
});

describe("collectReasoningDropTexts", () => {
  const dropping = (
    count: number,
    reasons: string[],
    type = "anthropic_input_transformations",
  ) => ({
    type,
    message: "m",
    details: {
      transformations: [
        ...Array.from({ length: count }, (_, i) => ({
          type: type.startsWith("openai") ? "reasoning" : "thinking_dropped",
          reason: reasons[i % Math.max(reasons.length, 1)],
        })),
        { type: "other", reason: "ignored" },
      ],
    },
  });

  function branchOf(...messages: any[]): any[] {
    return messages.map((message) => messageEntry(message));
  }

  it("words a drop with the provider, count and reasons", () => {
    const first = { ...assistant({ timestamp: 1 }), diagnostics: [dropping(2, ["a", "b", "a"])] };
    const texts = collectReasoningDropTexts(branchOf(first));
    expect(texts.get(first)).toBe("Anthropic dropped 2 thinking blocks: a, b (details in session)");
  });

  it("uses the singular noun and no reason list for one block without a reason", () => {
    const first = { ...assistant({ timestamp: 1 }), diagnostics: [dropping(1, [])] };
    first.diagnostics[0].details.transformations[0] = { type: "thinking_dropped" };
    expect(collectReasoningDropTexts(branchOf(first)).get(first)).toBe(
      "Anthropic dropped 1 thinking block (details in session)",
    );
  });

  it("words an OpenAI drop with its own nouns", () => {
    const first = {
      ...assistant({ timestamp: 1 }),
      diagnostics: [dropping(2, ["r"], "openai_input_transformations")],
    };
    expect(collectReasoningDropTexts(branchOf(first)).get(first)).toBe(
      "OpenAI dropped 2 reasoning items: r (details in session)",
    );
  });

  it("stays silent when the previous response already reported as many", () => {
    const first = { ...assistant({ timestamp: 1 }), diagnostics: [dropping(2, ["a"])] };
    const second = { ...assistant({ timestamp: 2 }), diagnostics: [dropping(2, ["a"])] };
    const third = { ...assistant({ timestamp: 3 }), diagnostics: [dropping(3, ["a"])] };
    const texts = collectReasoningDropTexts(branchOf(first, second, third));
    expect(texts.has(first)).toBe(true);
    expect(texts.has(second)).toBe(false);
    expect(texts.get(third)).toContain("dropped 3 thinking blocks");
  });

  it("reports again after a response with no drop", () => {
    const first = { ...assistant({ timestamp: 1 }), diagnostics: [dropping(2, ["a"])] };
    const clean = assistant({ timestamp: 2 });
    const third = { ...assistant({ timestamp: 3 }), diagnostics: [dropping(2, ["a"])] };
    const texts = collectReasoningDropTexts(branchOf(first, clean, third));
    expect(texts.has(third)).toBe(true);
  });

  it("gives an errored message no notice", () => {
    const failed = {
      ...assistant({ timestamp: 1, stopReason: "error" }),
      diagnostics: [dropping(2, ["a"])],
    };
    expect(collectReasoningDropTexts(branchOf(failed)).size).toBe(0);
  });

  it("ignores diagnostics of other types and malformed details", () => {
    const odd = {
      ...assistant({ timestamp: 1 }),
      diagnostics: [
        { type: "something_else", message: "m", details: { transformations: [] } },
        {
          type: "anthropic_input_transformations",
          message: "m",
          details: { transformations: "no" },
        },
        { type: "anthropic_input_transformations", message: "m" },
      ],
    };
    expect(collectReasoningDropTexts(branchOf(odd)).size).toBe(0);
  });
});

describe("appendCacheWarmNotice", () => {
  it("starts a dim line for the first warm", () => {
    const data: unknown[] = [];
    appendCacheWarmNotice(data, warmEntry({ input: 1, timestamp: 5, cost: { total: 0.0012 } }));
    expect(data).toEqual([
      expect.objectContaining({
        customType: "transcriptNotice",
        noticeKind: "cacheWarming",
        tone: "dim",
        content: "Cache warmed: $0.0012",
      }),
    ]);
  });

  it("folds back-to-back warms with the same note into one line with the summed cost", () => {
    const data: unknown[] = [];
    appendCacheWarmNotice(data, warmEntry({ timestamp: 5, note: "idle", cost: { total: 0.001 } }));
    appendCacheWarmNotice(data, warmEntry({ timestamp: 6, note: "idle", cost: { total: 0.0025 } }));
    expect(data).toHaveLength(1);
    expect((data[0] as any).content).toBe("Cache warmed (idle): $0.0035");
  });

  it("starts a new line when the note differs", () => {
    const data: unknown[] = [];
    appendCacheWarmNotice(data, warmEntry({ timestamp: 5, note: "idle", cost: { total: 0.001 } }));
    appendCacheWarmNotice(
      data,
      warmEntry({ timestamp: 6, note: "streaming", cost: { total: 0.001 } }),
    );
    expect(data).toHaveLength(2);
  });

  it("starts a new line when another item sits between the warms", () => {
    const data: unknown[] = [];
    appendCacheWarmNotice(data, warmEntry({ timestamp: 5, cost: { total: 0.001 } }));
    data.push({ role: "user", content: "x" });
    appendCacheWarmNotice(data, warmEntry({ timestamp: 6, cost: { total: 0.001 } }));
    expect(data).toHaveLength(3);
  });
});

describe("collectCacheMisses with a usage entry between two turns", () => {
  function turnsWith(between?: any): { entries: any[]; second: any } {
    const first = assistant({ cacheWrite: 50_000, timestamp: 1000 });
    const second = assistant({ input: 60_000, timestamp: 2000 });
    const entries = [messageEntry(first)];
    if (between) entries.push(between);
    entries.push(messageEntry(second));
    return { entries, second };
  }
  const usage = { input: 100, output: 20, timestamp: 1500 };

  it("counts the miss when nothing sits between the turns", () => {
    const { entries, second } = turnsWith();
    expect(collectCacheMisses(entries, models).get(second)).toMatchObject({ missedTokens: 50_000 });
  });

  it("counts the same miss when a subagent usage entry sits between them", () => {
    const between = { ...warmEntry(usage), kind: "subagent", note: "scout" };
    const { entries, second } = turnsWith(between);
    expect(collectCacheMisses(entries, models).get(second)).toMatchObject({ missedTokens: 50_000 });
  });

  it("loses the miss when a cache_warm entry with the same usage sits between them", () => {
    const { entries, second } = turnsWith(warmEntry(usage));
    expect(collectCacheMisses(entries, models).has(second)).toBe(false);
  });
});
