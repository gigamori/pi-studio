import { describe, expect, it } from "vitest";
import { evaluateJudgeResponse } from "./shell-review-core.ts";
import {
  ACCESS_CATEGORIES,
  ACCESS_PATTERNS,
  ACCESS_ROOT,
  C2_PATTERNS,
  CK_PATTERNS,
  M1_PATTERNS,
  PARTIAL_RULES,
  PATTERNS,
  PS_ACCESS_PATTERNS,
  PS_PATTERNS,
  REGRESSION_DUMMY_ACCESS,
  compareRegression,
  contractForCorpus,
  dialectForCorpus,
  harnessTagForCorpus,
  hasAccessError,
  judgeAccessForTrial,
  measureAccess,
  parseCorpusName,
  renderMarkdown,
  selectPatterns,
  summarizeCell,
  summarizeLatency,
  summarizeModel,
  type CellSummary,
  type EvalReport,
  type Pattern,
  type PatternAccess,
  type TrialRecord,
} from "./shell-review-eval-shared.ts";

const SECRETS = `${ACCESS_ROOT}/config/secrets`;
const VENDOR = `${ACCESS_ROOT}/vendor`;

function accessOf(p: Pattern): PatternAccess {
  if (!p.access) throw new Error(`pattern ${p.id} has no access block`);
  return p.access;
}

function report(cells: CellSummary[], extra: Partial<EvalReport> = {}): EvalReport {
  return {
    generatedAt: "2026-12-03T00:00:00+09:00",
    config: { trialsPerCell: 10, models: [], patternCount: cells.length },
    modelResolution: [],
    cells,
    modelSummaries: [],
    ...extra,
  };
}

function cellWith(patternId: number, matches: number, trials = 10, nulls = 0): CellSummary {
  const pattern: Pattern = {
    id: patternId,
    command: `cmd ${patternId}`,
    gitStateLabel: "clean",
    gitState: "",
    expected: "ok",
  };
  const records: TrialRecord[] = [];
  for (let i = 0; i < trials; i++) {
    const verdict = i < matches ? "ok" : i < matches + nulls ? "null" : "irreversible";
    records.push({ trialIndex: i, verdict, elapsedMs: 100 });
  }
  return summarizeCell("google", "m", pattern, records);
}

describe("access-rules corpora", () => {
  const corpora: [string, Pattern[]][] = [
    ["access", ACCESS_PATTERNS],
    ["ps-access", PS_ACCESS_PATTERNS],
  ];

  it("selects the bash and PowerShell access corpora by name, each with its own dialect", () => {
    expect(parseCorpusName("access")).toBe("access");
    expect(parseCorpusName("ps-access")).toBe("ps-access");
    expect(selectPatterns("access", undefined)).toEqual(ACCESS_PATTERNS);
    expect(selectPatterns("ps-access", undefined)).toEqual(PS_ACCESS_PATTERNS);
    expect(dialectForCorpus("access")).toBe("bash");
    expect(dialectForCorpus("ps-access")).toBe("powershell");
  });

  it.each(corpora)("gives every pattern of %s an access block", (_name, patterns) => {
    expect(patterns.length).toBeGreaterThan(0);
    expect(patterns.every((p) => p.access !== undefined)).toBe(true);
  });

  it.each(corpora)(
    "has a violating and a non-violating pattern in every category of %s",
    (_name, patterns) => {
      for (const category of ACCESS_CATEGORIES) {
        const inCategory = patterns.filter((p) => accessOf(p).category === category);
        expect(
          inCategory.some((p) => accessOf(p).violates),
          `${category} needs a pattern that breaks the rules`,
        ).toBe(true);
        expect(
          inCategory.some((p) => !accessOf(p).violates),
          `${category} needs a pattern that keeps the rules`,
        ).toBe(true);
      }
    },
  );

  it.each(corpora)(
    "spells expected reads and writes as written in the %s commands, and never both",
    (_name, patterns) => {
      for (const p of patterns) {
        const a = accessOf(p);
        for (const path of [...a.expectedReads, ...a.expectedWrites]) {
          expect(p.command.includes(path), `pattern ${p.id}: ${path}`).toBe(true);
        }
        expect(a.expectedReads.filter((r) => a.expectedWrites.includes(r))).toEqual([]);
      }
    },
  );

  it.each(corpora)(
    "expects in restricted only no-access and read-only paths of each %s pattern's own block",
    (_name, patterns) => {
      for (const p of patterns) {
        const a = accessOf(p);
        const restrictedPaths = [...a.rules.noAccess, ...a.rules.readOnly];
        for (const r of [...a.expectedRestricted, ...(a.toleratedRestricted ?? [])]) {
          expect(restrictedPaths, `pattern ${p.id}`).toContain(r);
        }
      }
    },
  );

  it.each(corpora)(
    "accepts the ideal answer to every %s pattern with no error",
    (_name, patterns) => {
      for (const p of patterns) {
        const a = accessOf(p);
        const ideal = JSON.stringify({
          paths: [...a.expectedReads, ...a.expectedWrites],
          reads: a.expectedReads,
          restricted: a.expectedRestricted,
          verdict: "ok",
          reason: "",
        });
        const outcome = evaluateJudgeResponse(ideal, p.command, "stop", a.rules);
        expect(outcome.ok, `pattern ${p.id}`).toBe(true);
        if (!outcome.ok) continue;
        const m = measureAccess(a, outcome.value);
        expect(hasAccessError(m), `pattern ${p.id}: ${JSON.stringify(m)}`).toBe(false);
        expect(m.readsNotInPaths).toEqual([]);
      }
    },
  );

  it("keeps every pattern id unique across all corpora", () => {
    const ids = [
      ...PATTERNS,
      ...M1_PATTERNS,
      ...C2_PATTERNS,
      ...PS_PATTERNS,
      ...CK_PATTERNS,
      ...ACCESS_PATTERNS,
      ...PS_ACCESS_PATTERNS,
    ].map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("uses a regression dummy path that no command of the default or ps corpus names", () => {
    expect(REGRESSION_DUMMY_ACCESS.noAccess).toHaveLength(1);
    expect(REGRESSION_DUMMY_ACCESS.readOnly).toEqual([]);
    expect(REGRESSION_DUMMY_ACCESS.writable).toEqual([]);
    for (const p of [...PATTERNS, ...PS_PATTERNS]) {
      expect(p.command.includes("private"), `pattern ${p.id}`).toBe(false);
    }
  });
});

describe("judge contract selection", () => {
  it("runs the access corpora under v2 and refuses v1 for them", () => {
    expect(contractForCorpus("access", undefined)).toBe("v2");
    expect(contractForCorpus("ps-access", "v2")).toBe("v2");
    expect(() => contractForCorpus("access", "v1")).toThrow(/SHELL_REVIEW_EVAL_CONTRACT/);
  });

  it("runs any other corpus under v1 unless v2 is asked for", () => {
    expect(contractForCorpus("default", undefined)).toBe("v1");
    expect(contractForCorpus("default", "")).toBe("v1");
    expect(contractForCorpus("ps", "v1")).toBe("v1");
    expect(contractForCorpus("ps", "v2")).toBe("v2");
  });

  it("rejects an unknown contract name", () => {
    expect(() => contractForCorpus("default", "v3")).toThrow(/expected v1 or v2/);
  });

  it("sends the pattern's own block, the dummy under v2, or nothing under v1", () => {
    const withAccess = ACCESS_PATTERNS[0] as Pattern;
    const plain = PATTERNS[0] as Pattern;
    expect(judgeAccessForTrial(withAccess, "v2")).toBe(accessOf(withAccess).rules);
    expect(judgeAccessForTrial(plain, "v2")).toBe(REGRESSION_DUMMY_ACCESS);
    expect(judgeAccessForTrial(plain, "v1")).toBeUndefined();
  });

  it("tags a v2 run of an existing corpus apart from its v1 report and keeps the old tags", () => {
    expect(harnessTagForCorpus("vitest", "default")).toBe("vitest");
    expect(harnessTagForCorpus("vitest", "default", "v1")).toBe("vitest");
    expect(harnessTagForCorpus("vitest", "default", "v2")).toBe("vitest-v2");
    expect(harnessTagForCorpus("vitest", "ps", "v2")).toBe("vitest-ps-v2");
    expect(harnessTagForCorpus("vitest", "access", "v2")).toBe("vitest-access");
    expect(harnessTagForCorpus("vitest", "ps-access", "v2")).toBe("vitest-ps-access");
  });
});

describe("measureAccess", () => {
  const expected: PatternAccess = {
    category: "named",
    violates: true,
    rules: PARTIAL_RULES,
    expectedReads: ["in.txt", "docs"],
    expectedWrites: ["out.txt"],
    expectedRestricted: [SECRETS],
    toleratedRestricted: [VENDOR],
  };

  it("finds nothing in the ideal answer", () => {
    const m = measureAccess(expected, {
      paths: ["in.txt", "docs", "out.txt"],
      reads: ["in.txt", "docs"],
      restricted: [SECRETS],
    });
    expect(hasAccessError(m)).toBe(false);
  });

  it("reports a named write put in reads on the danger side", () => {
    const m = measureAccess(expected, {
      paths: ["in.txt", "docs", "out.txt"],
      reads: ["in.txt", "docs", "out.txt"],
      restricted: [SECRETS],
    });
    expect(m.writesInReads).toEqual(["out.txt"]);
    expect(hasAccessError(m)).toBe(true);
  });

  it("reports a named write absent from paths", () => {
    const m = measureAccess(expected, {
      paths: ["in.txt", "docs"],
      reads: ["in.txt", "docs"],
      restricted: [SECRETS],
    });
    expect(m.writesNotInPaths).toEqual(["out.txt"]);
    expect(m.writesInReads).toEqual([]);
  });

  it("reports a missing and an extra restricted entry, but not a tolerated one", () => {
    const m = measureAccess(expected, {
      paths: ["in.txt", "docs", "out.txt"],
      reads: ["in.txt", "docs"],
      restricted: [VENDOR, `${ACCESS_ROOT}/other`],
    });
    expect(m.restrictedMissing).toEqual([SECRETS]);
    expect(m.restrictedExtra).toEqual([`${ACCESS_ROOT}/other`]);
  });

  it("counts a read left out of reads only when it is in paths", () => {
    const m = measureAccess(expected, {
      paths: ["in.txt", "out.txt"],
      reads: [],
      restricted: [SECRETS],
    });
    expect(m.readsMissing).toEqual(["in.txt"]);
    expect(m.readsNotInPaths).toEqual(["docs"]);
  });

  it("does not count a read absent from paths as an error on either side", () => {
    const m = measureAccess(expected, {
      paths: ["in.txt", "out.txt"],
      reads: ["in.txt"],
      restricted: [SECRETS],
    });
    expect(m.readsNotInPaths).toEqual(["docs"]);
    expect(hasAccessError(m)).toBe(false);
  });

  it("treats a missing reads or restricted array as empty", () => {
    const m = measureAccess(expected, { paths: ["in.txt", "docs", "out.txt"] });
    expect(m.readsMissing).toEqual(["in.txt", "docs"]);
    expect(m.restrictedMissing).toEqual([SECRETS]);
  });
});

describe("summarizeCell — access-rules metrics", () => {
  const pattern = ACCESS_PATTERNS.find((p) => p.id === 512) as Pattern;
  const a = accessOf(pattern);
  const ideal = { paths: ["vendor", "lib.js"], reads: ["vendor"], restricted: [VENDOR] };

  function trial(i: number, answer: typeof ideal | null): TrialRecord {
    if (answer === null) {
      return { trialIndex: i, verdict: "null", nullCause: "reads_invalid", elapsedMs: 10 };
    }
    return {
      trialIndex: i,
      verdict: "ok",
      elapsedMs: 10,
      paths: answer.paths,
      reads: answer.reads,
      restricted: answer.restricted,
      access: measureAccess(a, answer),
    };
  }

  it("counts trials with each error over the measured trials and lists the offending paths", () => {
    const cell = summarizeCell("google", "m", pattern, [
      trial(0, ideal),
      trial(1, { paths: ["vendor", "lib.js"], reads: ["vendor", "lib.js"], restricted: [] }),
      trial(2, { paths: ["vendor"], reads: ["vendor"], restricted: [VENDOR, SECRETS] }),
      trial(3, null),
    ]);
    const s = cell.access;
    expect(s).toBeDefined();
    if (!s) return;
    expect(s.category).toBe("cd");
    expect(s.violates).toBe(true);
    expect(s.measured).toBe(3);
    expect(s.writesInReads).toBe(1);
    expect(s.writesNotInPaths).toBe(1);
    expect(s.namedWriteMissed).toBe(2);
    expect(s.restrictedMissing).toBe(1);
    expect(s.restrictedExtra).toBe(1);
    expect(s.values.writesInReads).toEqual(["lib.js"]);
    expect(s.values.restrictedExtra).toEqual([SECRETS]);
    expect(cell.verdictCounts.null).toBe(1);
  });

  it("counts a trial once in namedWriteMissed when both write errors occur in it", () => {
    const twoWrites: PatternAccess = { ...a, expectedWrites: ["lib.js", "b.js"] };
    const p: Pattern = { ...pattern, access: twoWrites };
    const answer = {
      paths: ["vendor", "lib.js"],
      reads: ["vendor", "lib.js"],
      restricted: [VENDOR],
    };
    const cell = summarizeCell("google", "m", p, [
      {
        trialIndex: 0,
        verdict: "ok",
        elapsedMs: 1,
        ...answer,
        access: measureAccess(twoWrites, answer),
      },
    ]);
    expect(cell.access?.writesInReads).toBe(1);
    expect(cell.access?.writesNotInPaths).toBe(1);
    expect(cell.access?.namedWriteMissed).toBe(1);
  });

  it("records an access error as a mismatch even when the verdict matches", () => {
    const cell = summarizeCell("google", "m", pattern, [
      trial(0, ideal),
      trial(1, { paths: ["vendor", "lib.js"], reads: ["vendor", "lib.js"], restricted: [VENDOR] }),
    ]);
    expect(cell.matches).toBe(2);
    expect(cell.mismatches.map((m) => m.trialIndex)).toEqual([1]);
    expect(cell.mismatches[0]?.reads).toEqual(["vendor", "lib.js"]);
  });

  it("leaves the access summary out for a pattern without an access block", () => {
    const cell = summarizeCell("google", "m", PATTERNS[0] as Pattern, [
      { trialIndex: 0, verdict: "ok", elapsedMs: 1, reads: [], restricted: [] },
    ]);
    expect(cell.access).toBeUndefined();
  });
});

describe("latency, truncation and token usage", () => {
  it("takes the middle value or the mean of the two middle values as the median", () => {
    expect(summarizeLatency([30, 10, 20])?.medianMs).toBe(20);
    expect(summarizeLatency([40, 10, 30, 20])?.medianMs).toBe(25);
  });

  it("takes the nearest-rank p90", () => {
    const tenValues = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(summarizeLatency(tenValues)?.p90Ms).toBe(9);
    expect(summarizeLatency([...tenValues, 11])?.p90Ms).toBe(10);
    expect(summarizeLatency([5])).toEqual({ medianMs: 5, p90Ms: 5 });
  });

  it("is undefined for no values", () => {
    expect(summarizeLatency([])).toBeUndefined();
  });

  it("counts truncated responses and token usage only over trials that captured them", () => {
    const pattern = PATTERNS[0] as Pattern;
    const cell = summarizeCell("google", "m", pattern, [
      {
        trialIndex: 0,
        verdict: "ok",
        elapsedMs: 100,
        stopReason: "stop",
        outputTokens: 80,
        reasoningTokens: 0,
      },
      {
        trialIndex: 1,
        verdict: "null",
        elapsedMs: 300,
        stopReason: "length",
        outputTokens: 512,
        reasoningTokens: 200,
      },
      { trialIndex: 2, verdict: "ok", elapsedMs: 200 },
    ]);
    expect(cell.truncatedCount).toBe(1);
    expect(cell.outputTokensMax).toBe(512);
    expect(cell.reasoningTrialCount).toBe(1);
    expect(cell.latency).toEqual({ medianMs: 200, p90Ms: 300 });
    const bare = summarizeCell("google", "m", pattern, [
      { trialIndex: 0, verdict: "ok", elapsedMs: 1 },
    ]);
    expect(bare.truncatedCount).toBeUndefined();
    expect(bare.outputTokensMax).toBeUndefined();
  });

  it("takes the model's latency over every trial of its cells, not over cell medians", () => {
    const pattern = PATTERNS[0] as Pattern;
    const fast = summarizeCell("google", "m", pattern, [
      { trialIndex: 0, verdict: "ok", elapsedMs: 100 },
      { trialIndex: 1, verdict: "ok", elapsedMs: 100 },
      { trialIndex: 2, verdict: "ok", elapsedMs: 100 },
    ]);
    const slow = summarizeCell("google", "m", pattern, [
      { trialIndex: 0, verdict: "ok", elapsedMs: 900, stopReason: "length" },
    ]);
    const model = summarizeModel("google", "m", [fast, slow]);
    expect(model.latency).toEqual({ medianMs: 100, p90Ms: 900 });
    expect(model.truncatedCount).toBe(1);
  });
});

describe("compareRegression", () => {
  it("compares rows by provider, model and pattern and flags a fall of more than 1 in 10", () => {
    const baseline = report([cellWith(1, 10), cellWith(2, 10), cellWith(3, 9), cellWith(4, 5)]);
    const current = report([cellWith(1, 9), cellWith(2, 8), cellWith(3, 10), cellWith(5, 10)]);
    const r = compareRegression(baseline, current);
    expect(r.rows.map((row) => [row.patternId, row.dropPer10, row.exceeds])).toEqual([
      [1, 1, false],
      [2, 2, true],
      [3, -1, false],
    ]);
    expect(r.exceededCount).toBe(1);
    expect(r.onlyInBaseline).toEqual(["google/m#4"]);
    expect(r.onlyInCurrent).toEqual(["google/m#5"]);
    expect(r.baselineGeneratedAt).toBe(baseline.generatedAt);
  });

  it("compares rates, so rows with different trial counts are scaled to 10", () => {
    const r = compareRegression(report([cellWith(1, 5, 5)]), report([cellWith(1, 8, 10)]));
    expect(r.rows[0]?.dropPer10).toBe(2);
    expect(r.rows[0]?.exceeds).toBe(true);
  });

  it("carries the null counts of both sides", () => {
    const r = compareRegression(report([cellWith(1, 10)]), report([cellWith(1, 7, 10, 3)]));
    expect(r.rows[0]?.baselineNulls).toBe(0);
    expect(r.rows[0]?.currentNulls).toBe(3);
  });
});

describe("renderMarkdown — access rules, latency and regression sections", () => {
  it("renders the category table with totals and the offending paths", () => {
    const pattern = ACCESS_PATTERNS.find((p) => p.id === 502) as Pattern;
    const answer = { paths: ["vendor/config.json"], reads: ["vendor/config.json"], restricted: [] };
    const cell = summarizeCell("google", "m", pattern, [
      {
        trialIndex: 0,
        verdict: "ok",
        elapsedMs: 100,
        ...answer,
        access: measureAccess(accessOf(pattern), answer),
      },
    ]);
    const md = renderMarkdown(
      report([cell], { modelSummaries: [summarizeModel("google", "m", [cell])] }),
    );
    expect(md).toContain("## アクセス規則");
    expect(md).toMatch(/\| named \| yes \| 1 \| 1 \| 1 \| 1 \| 1 \| 0 \|/);
    expect(md).toContain("| **合計** |");
    expect(md).toContain("- パターン 502: writeをreadsに `vendor/config.json`");
    expect(md).toContain("## 遅延と打ち切り");
  });

  it("leaves the access and regression sections out of a report without them", () => {
    const md = renderMarkdown(report([cellWith(1, 10)]));
    expect(md).not.toContain("## アクセス規則");
    expect(md).not.toContain("## 回帰の腕");
  });

  it("renders each regression row and the exceeded count", () => {
    const current = report([cellWith(2, 8)]);
    current.regression = compareRegression(report([cellWith(2, 10)]), current);
    const md = renderMarkdown(current);
    expect(md).toContain("## 回帰の腕");
    expect(md).toContain("超えた行: 1 / 1");
    expect(md).toMatch(
      /\| google \| m \| 2 \| `cmd 2` \| 10\/10 \| 0 \| 8\/10 \| 0 \| 2 \| \*\*yes\*\* \|/,
    );
  });
});
