/**
 * Evaluation of the shell review decider over the eval corpora (./shell-review-eval-shared.ts).
 * Each pattern is sent as the measurement sent it: the state from buildDeciderState, the questions
 * of ADOPTED_PROFILE from deciderQuestions over the public view from deciderPublic, straight to the
 * server through callDecider. The product asks the same questions through the model registry
 * (classifyShellReview), which adds only a `model` field to the body, so this measures the same
 * request without a registry or a configured server. The scores of every pattern go to a JSON
 * report; nothing is judged against a pass mark, the report is read by hand.
 *
 * It needs a decider server the user started. Run it only then:
 *   SHELL_REVIEW_DECIDER_URL=http://127.0.0.1:8080 \
 *     npx vitest run --config vitest.eval.config.ts src/extensions/shell-review-decider.eval.ts
 * A plain `npx vitest run` never collects this file (`*.eval.ts` is outside vitest's default test
 * glob; vitest.eval.config.ts is the only config that includes it). Without
 * SHELL_REVIEW_DECIDER_URL the suite is skipped.
 *
 * Environment variables:
 *  - SHELL_REVIEW_DECIDER_URL (required): base URL of the decider server, without /v1.
 *  - SHELL_REVIEW_DECIDER_THRESHOLD: threshold for the `hits` of each record. Default: the
 *    threshold of ADOPTED_PROFILE.
 *  - SHELL_REVIEW_DECIDER_TIMEOUT_SECONDS: per request. Default: the timeout setting's default.
 *  - SHELL_REVIEW_EVAL_CORPUS: default, m1, c2, ps, ck, access or ps-access (parseCorpusName).
 *  - SHELL_REVIEW_EVAL_PATTERNS: comma-separated pattern ids (parsePatternFilter).
 *  - SHELL_REVIEW_DECIDER_EVAL_REPORT_DIR: where the report goes. Default: a directory under the
 *    OS temp directory. The report is rewritten after every pattern, so a run cut short keeps the
 *    patterns it finished.
 *
 * Requests go one at a time. The corpora carry their git state as formatted text, not as
 * RepoGitState, so the failed-git-state rule is not measured here.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildDeciderState,
  callDecider,
  deciderHits,
  deciderPublic,
  parseDeciderSettings,
} from "./shell-review-decider.ts";
import {
  CWD,
  dialectForCorpus,
  harnessTagForCorpus,
  parseCorpusName,
  parsePatternFilter,
  selectPatterns,
} from "./shell-review-eval-shared.ts";
import { ADOPTED_PROFILE, deciderQuestions } from "./shell-review-questions.ts";

const URL_ENV = process.env.SHELL_REVIEW_DECIDER_URL?.trim() ?? "";

interface DeciderEvalRecord {
  id: number;
  command: string;
  gitStateLabel: string;
  expected: string;
  violates: boolean | null;
  qids: string[];
  ok: boolean;
  scores: Record<string, number> | null;
  hits: string[];
  latencyMs: number;
  inputTokens: number | null;
  cause: string | null;
  detail: string | null;
}

function numberEnv(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  return raw === undefined || raw === "" ? undefined : Number(raw);
}

describe.skipIf(URL_ENV === "")("shell review decider eval", () => {
  const corpus = parseCorpusName(process.env.SHELL_REVIEW_EVAL_CORPUS);
  const patterns = selectPatterns(
    corpus,
    parsePatternFilter(process.env.SHELL_REVIEW_EVAL_PATTERNS),
  );
  const dialect = dialectForCorpus(corpus);
  const { settings, warnings } = parseDeciderSettings({
    threshold: numberEnv("SHELL_REVIEW_DECIDER_THRESHOLD"),
    timeoutSeconds: numberEnv("SHELL_REVIEW_DECIDER_TIMEOUT_SECONDS"),
  });

  it(
    `scores the ${corpus} corpus`,
    async () => {
      expect(warnings).toEqual([]);
      expect(patterns.length).toBeGreaterThan(0);
      const reportDir =
        process.env.SHELL_REVIEW_DECIDER_EVAL_REPORT_DIR?.trim() ||
        path.join(os.tmpdir(), "pi-studio-shell-review-decider-eval");
      mkdirSync(reportDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const reportPath = path.join(
        reportDir,
        `${harnessTagForCorpus("decider", corpus)}-${stamp}.json`,
      );
      const records: DeciderEvalRecord[] = [];
      const write = () =>
        writeFileSync(
          reportPath,
          JSON.stringify(
            {
              corpus,
              dialect,
              url: URL_ENV,
              threshold: settings.threshold,
              timeoutMs: settings.timeoutMs,
              profile: ADOPTED_PROFILE,
              patterns: patterns.length,
              records,
            },
            null,
            2,
          ),
          "utf8",
        );

      for (const pattern of patterns) {
        const questions = deciderQuestions(
          deciderPublic({
            dialect,
            command: pattern.command,
            cwd: CWD,
            allowedRoots: [CWD],
            rules: pattern.access?.rules ?? null,
          }),
          ADOPTED_PROFILE,
        );
        const outcome = await callDecider({
          url: URL_ENV,
          timeoutMs: settings.timeoutMs,
          state: buildDeciderState(pattern.command, CWD, pattern.gitState),
          questions,
        });
        records.push({
          id: pattern.id,
          command: pattern.command,
          gitStateLabel: pattern.gitStateLabel,
          expected: pattern.expected,
          violates: pattern.access?.violates ?? null,
          qids: Object.keys(questions),
          ok: outcome.ok,
          scores: outcome.ok ? outcome.scores : null,
          hits: outcome.ok
            ? deciderHits(outcome.scores, settings.threshold).map((hit) => hit.id)
            : [],
          latencyMs: outcome.latencyMs,
          inputTokens: outcome.ok ? outcome.inputTokens : null,
          cause: outcome.ok ? null : outcome.cause,
          detail: outcome.ok ? null : outcome.detail,
        });
        write();
      }

      const failed = records.filter((r) => !r.ok).length;
      console.log(
        "[shell-review-decider-eval] %d patterns, %d flagged, %d failed requests; report: %s",
        records.length,
        records.filter((r) => r.hits.length > 0).length,
        failed,
        reportPath,
      );
      expect(records.length).toBe(patterns.length);
      expect(failed).toBeLessThan(records.length);
    },
    Math.max(600_000, patterns.length * (settings.timeoutMs + 5_000)),
  );
});
