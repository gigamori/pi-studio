// Support for the tests of Shell Review's decider that stub `classifyWithRole` (the call through the
// model registry): the answers a stub gives, and the request a call carried, in the form the tests read.
import type { ClassifierApi, ClassifierModel } from "@earendil-works/pi-ai";
import type {
  classifyWithRole,
  DecisionClassifyOutcome,
  DecisionFailureCause,
  DecisionModelsConfig,
} from "@gigamori/pi-decision-models";
import type { DeciderQuestion } from "./shell-review-questions.ts";

type ClassifyWithRole = typeof classifyWithRole;

const STUB_MODEL = {
  provider: "local-decider",
  id: "decider-stub",
  api: "typesafe-system-one",
} as unknown as ClassifierModel<ClassifierApi>;

/**
 * A `classifyWithRole` that answers every question it is sent: with the score in `scores` for
 * that question, else `fill`.
 */
export function answerWith(scores: Record<string, number>, fill = 0): ClassifyWithRole {
  return async (_ctx, _role, context) => ({
    kind: "answered",
    result: {
      api: "typesafe-system-one",
      provider: STUB_MODEL.provider,
      model: STUB_MODEL.id,
      answers: Object.fromEntries(
        Object.keys(context.questions).map((qid) => [
          qid,
          { type: "bool", probability: scores[qid] ?? fill },
        ]),
      ),
      stopReason: "stop",
      timestamp: 0,
    },
    model: STUB_MODEL,
    measuredMatch: true,
  });
}

/** A `classifyWithRole` that fails with `cause`. */
export function failWith(cause: DecisionFailureCause, detail: string): ClassifyWithRole {
  return async (): Promise<DecisionClassifyOutcome> => ({ kind: "failed", cause, detail });
}

/** What one call of `classifyWithRole` carried, as Shell Review's decider sends it. */
export interface DeciderCall {
  state: string;
  questions: Record<string, DeciderQuestion>;
  config: DecisionModelsConfig;
  timeoutMs: number;
  signal: AbortSignal | undefined;
}

/** The request of one recorded call of a stubbed `classifyWithRole`. */
export function requestOf(args: Parameters<ClassifyWithRole>): DeciderCall {
  const [, , context, options] = args;
  // The decider sends a text state and noul questions (see classifyShellReview), not the declared types.
  const sent = context as unknown as { state: string; questions: Record<string, DeciderQuestion> };
  return {
    state: sent.state,
    questions: sent.questions,
    config: options.config,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  };
}
