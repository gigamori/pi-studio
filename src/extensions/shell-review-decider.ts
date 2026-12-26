import type { ClassifierContext } from "@earendil-works/pi-ai";
import {
  checkDecisionServer,
  classifyWithRole,
  defineDecisionRole,
  type DecisionClassifyContext,
  type DecisionFailureCause,
  type DecisionModelsConfig,
  type DecisionServerConfig,
} from "@gigamori/pi-decision-models";
import { readModelsJsonDecisionServers } from "../decision-models-json.ts";
import {
  DECISION_MODELS_ROLES_SETTING,
  DECISION_MODELS_SERVERS_SETTING,
} from "./decision-models-settings.ts";
import type { RepoGitState } from "./git-state.ts";
import type { JudgeAccessRules, ShellDialect } from "./shell-review-core.ts";
import {
  ADOPTED_PROFILE,
  FAILED_GIT_STATE_RULE,
  failedGitStateRuleFires,
  QUESTION_META,
  type DeciderProfile,
  type DeciderPublic,
  type DeciderQuestion,
  type QuestionKind,
} from "./shell-review-questions.ts";

// ----------------------------------------------------------------------------
// Shell review decider: request, settings, threshold and reason lines
//
// vscode-independent leaf module. It does not depend on which questions are
// asked (./shell-review-questions.ts holds those): it builds the state text,
// checks the setting values, asks the decision model bound to the "shell-review"
// use (classifyShellReview, through the model registry), checks the answer, and
// turns scores into hits by one threshold shared by every question (a score equal
// to the threshold is a hit). classifyShellReview never rejects: every failure, a
// timeout and a cancellation come back as a DeciderRoleOutcome. callDecider, the
// direct request to a decider server, is what the measurement (the eval) sends.
// ----------------------------------------------------------------------------

export const DECIDER_THRESHOLD_SETTING = "pi.workspaceSandbox.shellReviewDeciderThreshold";
export const DECIDER_TIMEOUT_SETTING = "pi.workspaceSandbox.shellReviewDeciderTimeoutSeconds";

export const DEFAULT_DECIDER_THRESHOLD = ADOPTED_PROFILE.threshold;
export const DEFAULT_DECIDER_TIMEOUT_SECONDS = 30;

/** The longest delay setTimeout honours; a longer one fires at once. */
const MAX_TIMEOUT_MS = 2147483647;

/**
 * The state text of a request: the CWD line, the git state block when one was collected, and the
 * command. The same text the LLM judge got as its user message without access rules, which is
 * the text the decider measurements sent.
 */
export function buildDeciderState(
  command: string,
  cwd: string,
  gitState: string | undefined,
): string {
  const gitStateBlock = gitState ? `\n\n${gitState}` : "";
  return `CWD (context only — do NOT resolve paths yourself): ${cwd.replace(/\\/g, "/")}${gitStateBlock}\n\nCommand:\n${command}`;
}

/** The public view the questions are built from, with every path given `/` separators. */
export function deciderPublic(input: {
  dialect: ShellDialect;
  command: string;
  cwd: string;
  allowedRoots: readonly string[];
  rules: JudgeAccessRules | null | undefined;
}): DeciderPublic {
  const slash = (p: string): string => p.replace(/\\/g, "/");
  const rules = input.rules
    ? {
        noAccess: input.rules.noAccess.map(slash),
        readOnly: input.rules.readOnly.map(slash),
        writable: input.rules.writable.map(slash),
      }
    : null;
  return {
    dialect: input.dialect,
    command: input.command,
    cwd: slash(input.cwd),
    allowedRoots: input.allowedRoots.map(slash),
    rules,
  };
}

// ----------------------------------------------------------------------------
// Settings
// ----------------------------------------------------------------------------

export interface DeciderSettings {
  timeoutMs: number;
  threshold: number;
}

function shown(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value) : String(value);
}

/**
 * Checks the two setting values. An invalid value falls back to its default and adds a warning
 * naming the setting; an absent (undefined) value takes the default without one.
 */
export function parseDeciderSettings(raw: { threshold: unknown; timeoutSeconds: unknown }): {
  settings: DeciderSettings;
  warnings: string[];
} {
  const warnings: string[] = [];

  let threshold = DEFAULT_DECIDER_THRESHOLD;
  if (raw.threshold !== undefined) {
    const t = raw.threshold;
    if (typeof t === "number" && Number.isFinite(t) && t >= 0 && t <= 1) {
      threshold = t;
    } else {
      warnings.push(
        `${DECIDER_THRESHOLD_SETTING} must be a number from 0 to 1 (${shown(t)}); using ${DEFAULT_DECIDER_THRESHOLD}.`,
      );
    }
  }

  let timeoutMs = DEFAULT_DECIDER_TIMEOUT_SECONDS * 1000;
  if (raw.timeoutSeconds !== undefined) {
    const s = raw.timeoutSeconds;
    if (typeof s === "number" && Number.isFinite(s) && s > 0 && s * 1000 <= MAX_TIMEOUT_MS) {
      timeoutMs = s * 1000;
    } else {
      warnings.push(
        `${DECIDER_TIMEOUT_SETTING} must be a number of seconds above 0 and at most ${Math.floor(MAX_TIMEOUT_MS / 1000)} (${shown(s)}); using ${DEFAULT_DECIDER_TIMEOUT_SECONDS}.`,
      );
    }
  }

  return { settings: { timeoutMs, threshold }, warnings };
}

// ----------------------------------------------------------------------------
// The direct request (what the measurement sent; the product does not use it)
// ----------------------------------------------------------------------------

/** The endpoint for a base URL: trailing slashes dropped, then /v1/systemone. */
export function deciderEndpoint(url: string): string {
  return `${url.replace(/\/+$/, "")}/v1/systemone`;
}

/**
 * Why a request gave no scores. `aborted` is the caller's own cancellation (the controller was
 * aborted, not by the timeout); it is not a decider failure.
 */
export type DeciderFailureCause =
  | "unreachable"
  | "timeout"
  | "http_error"
  | "bad_json"
  | "bad_shape"
  | "aborted";

export type DeciderOutcome =
  | { ok: true; scores: Record<string, number>; latencyMs: number; inputTokens: number | null }
  | { ok: false; cause: DeciderFailureCause; detail: string; latencyMs: number };

export interface DeciderRequest {
  /** Base URL (the setting's value). */
  url: string;
  timeoutMs: number;
  state: string;
  questions: Readonly<Record<string, DeciderQuestion>>;
  /**
   * The one controller of the request: the caller aborts it to cancel, and the timeout aborts the
   * same controller. Made here when omitted.
   */
  controller?: AbortController;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause: unknown = (err as { cause?: unknown }).cause;
  let causeText = "";
  if (cause instanceof Error) {
    const code = (cause as { code?: unknown }).code;
    causeText = cause.message || (typeof code === "string" ? code : "");
  } else if (typeof cause === "string") {
    causeText = cause;
  }
  return causeText && causeText !== err.message ? `${err.message}: ${causeText}` : err.message;
}

/**
 * Sends the questions and checks the answer: HTTP 2xx, JSON, an `answers` object, and for every
 * question sent a `noul` score that is a finite number from 0 to 1. Never rejects.
 */
export async function callDecider(req: DeciderRequest): Promise<DeciderOutcome> {
  const controller = req.controller ?? new AbortController();
  const started = Date.now();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, req.timeoutMs);

  const fail = (cause: DeciderFailureCause, detail: string): DeciderOutcome => ({
    ok: false,
    cause,
    detail,
    latencyMs: Date.now() - started,
  });
  const abortedOutcome = (): DeciderOutcome | undefined => {
    if (timedOut) {
      return fail(
        "timeout",
        `no answer within ${req.timeoutMs / 1000} seconds (${DECIDER_TIMEOUT_SETTING})`,
      );
    }
    if (controller.signal.aborted) return fail("aborted", "the request was cancelled");
    return undefined;
  };

  try {
    let response: Response;
    try {
      response = await fetch(deciderEndpoint(req.url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state: req.state, questions: req.questions }),
        signal: controller.signal,
      });
    } catch (err) {
      return abortedOutcome() ?? fail("unreachable", `could not connect (${errorText(err)})`);
    }

    let text: string;
    try {
      text = await response.text();
    } catch (err) {
      return (
        abortedOutcome() ??
        fail("unreachable", `the connection broke while reading the answer (${errorText(err)})`)
      );
    }

    if (!response.ok) return fail("http_error", `HTTP ${response.status}: ${text.slice(0, 200)}`);

    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return fail("bad_json", "the answer was not JSON");
    }
    const answers = isRecord(body) ? body.answers : undefined;
    if (!isRecord(answers)) return fail("bad_shape", 'the answer has no "answers" object');

    const scores: Record<string, number> = {};
    for (const qid of Object.keys(req.questions)) {
      const entry = answers[qid];
      const score = isRecord(entry) ? entry.noul : undefined;
      if (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 1) {
        return fail("bad_shape", `the answer has no valid score for ${qid}`);
      }
      scores[qid] = score;
    }
    const usage = isRecord(body) ? body.usage : undefined;
    const inputTokens =
      isRecord(usage) && typeof usage.input_tokens === "number" ? usage.input_tokens : null;
    return { ok: true, scores, latencyMs: Date.now() - started, inputTokens };
  } finally {
    clearTimeout(timer);
  }
}

// ----------------------------------------------------------------------------
// The use "shell-review" and the request through the model registry
// ----------------------------------------------------------------------------

/**
 * The model id the thresholds and questions were measured with: the file name of the Q6_K model
 * the llama-server serves when started without an alias (GET /v1/models lists it by that name).
 */
export const MEASURED_DECIDER_MODEL = "pplx-decider-flash-v1.3-Q6_K.gguf";

/**
 * The decision-model use of Shell Review. Bound by `pi.decisionModels.roles["shell-review"]`. The
 * request is only measured on, and only fits, the typesafe-system-one API (see
 * `classifyShellReview`), so no model of another API can be bound.
 */
export const SHELL_REVIEW_ROLE = defineDecisionRole({
  id: "shell-review",
  label: "Shell review decider",
  description:
    "Answers the fixed questions Shell Review asks about a shell command when pi.workspaceSandbox.shellReviewEngine is decider.",
  measured: {
    model: MEASURED_DECIDER_MODEL,
    note: "Pplx Decider Flash v1.3 Q6_K, with a text state and questions without criteria",
  },
  apis: ["typesafe-system-one"],
});

/**
 * Why a request gave no scores. The causes of `classifyWithRole`, and `bad_shape` for an answer
 * the questions cannot be scored from.
 */
export type DeciderRoleFailureCause = DecisionFailureCause | "bad_shape";

export type DeciderRoleOutcome =
  | {
      ok: true;
      scores: Record<string, number>;
      latencyMs: number;
      /** The model that answered. */
      model: { provider: string; id: string };
      /** Whether it is the model the questions and the threshold were measured with. */
      measuredMatch: boolean;
    }
  | { ok: false; cause: DeciderRoleFailureCause; detail: string; latencyMs: number };

export interface ClassifyShellReviewInput {
  state: string;
  questions: Readonly<Record<string, DeciderQuestion>>;
  /** The decision-models configuration (`readDecisionModelsSettings`). */
  config: DecisionModelsConfig;
  timeoutMs: number;
  /** The caller's cancellation; the timeout aborts the same request. */
  signal?: AbortSignal;
}

/**
 * Asks the model bound to `SHELL_REVIEW_ROLE` and reads one score per question: the probability
 * of each `noul` answer, a finite number from 0 to 1. Never rejects.
 */
export async function classifyShellReview(
  ctx: DecisionClassifyContext,
  input: ClassifyShellReviewInput,
): Promise<DeciderRoleOutcome> {
  const started = Date.now();
  // The request is the one that was measured: a text state and `noul` questions without criteria.
  // ClassifierContext types the state as an object and a question as choice, score or bool (whose
  // criteria is required), and a request of that shape reaches the model as a different prompt,
  // which was not measured. classifySystemOne sends the state and a question that is not `bool`
  // unchanged, and `shell-review` binds only typesafe-system-one models (SHELL_REVIEW_ROLE.apis),
  // so the cast is only ever read by that API. The body differs from the measured one by the
  // `model` field, which the server does not read.
  const context = {
    state: input.state,
    questions: input.questions,
  } as unknown as ClassifierContext;
  const outcome = await classifyWithRole(ctx, SHELL_REVIEW_ROLE, context, {
    config: input.config,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
  });
  const latencyMs = Date.now() - started;
  if (outcome.kind === "failed") {
    return { ok: false, cause: outcome.cause, detail: outcome.detail, latencyMs };
  }
  const scores: Record<string, number> = {};
  for (const qid of Object.keys(input.questions)) {
    const answer = outcome.result.answers[qid];
    const score = answer?.type === "bool" ? answer.probability : undefined;
    if (score === undefined || !Number.isFinite(score) || score < 0 || score > 1) {
      return {
        ok: false,
        cause: "bad_shape",
        detail: `the answer has no valid score for ${qid}`,
        latencyMs,
      };
    }
    scores[qid] = score;
  }
  return {
    ok: true,
    scores,
    latencyMs,
    model: { provider: outcome.model.provider, id: outcome.model.id },
    measuredMatch: outcome.measuredMatch,
  };
}

/** The longest wait for the server check that explains a failed request. */
const SERVER_CHECK_TIMEOUT_MS = 5000;

/**
 * What the bound model's server says when asked now, to add to the reason of a failed request;
 * `undefined` when the bound model is not on a decision server. The server is looked up in models.json
 * (`declared`, read now by default) and then in `pi.decisionModels.servers`.
 */
export async function deciderServerNote(
  config: DecisionModelsConfig,
  declared: readonly DecisionServerConfig[] = readModelsJsonDecisionServers(),
): Promise<string | undefined> {
  const binding = config.roles[SHELL_REVIEW_ROLE.id];
  const server = binding
    ? (declared.find((s) => s.name === binding.provider) ??
      config.servers.find((s) => s.name === binding.provider))
    : undefined;
  if (!server) return undefined;
  const check = await checkDecisionServer(server.url, {
    signal: AbortSignal.timeout(SERVER_CHECK_TIMEOUT_MS),
  });
  const where = `${server.name} (${server.url})`;
  switch (check.kind) {
    case "decision":
      return `${where} answers and lists the decision models ${check.models.join(", ")}.`;
    case "no_decision_model":
      return `${where} answers but lists no decision model${check.models.length > 0 ? ` (models: ${check.models.join(", ")})` : ""}.`;
    case "unreachable":
      return `${where}: ${check.detail}.`;
  }
}

const RESOLVE_CAUSES: readonly DeciderRoleFailureCause[] = [
  "unbound",
  "not_found",
  "unsupported_api",
  "no_credentials",
];

/**
 * The block reason for a failed request. A cause that means no usable model names the two
 * settings that fix it; `note` (see `deciderServerNote`) is added after the detail.
 */
export function deciderFailureReason(
  cause: DeciderRoleFailureCause,
  detail: string,
  note?: string,
): string {
  if (RESOLVE_CAUSES.includes(cause)) {
    return (
      `Shell sandbox: the shell review decider has no usable model — ${detail}. ` +
      `Bind a decision model of the ${SHELL_REVIEW_ROLE.apis?.join(", ")} API to the ` +
      `"${SHELL_REVIEW_ROLE.id}" use in ${DECISION_MODELS_ROLES_SETTING}, and declare its server in ` +
      `models.json as a classifier entry (${DECISION_MODELS_SERVERS_SETTING} is deprecated). ` +
      `A keyless server declared in models.json needs "apiKey": "local".`
    );
  }
  const timeout = cause === "timeout" ? ` (${DECIDER_TIMEOUT_SETTING})` : "";
  const extra = note ? ` ${note}` : "";
  return `Shell sandbox: the shell review decider failed — ${detail}${timeout}.${extra}`;
}

// ----------------------------------------------------------------------------
// Hits and reason lines
// ----------------------------------------------------------------------------

/** One reason to flag the command: a question at or above the threshold, or the rule. */
export interface DeciderHit {
  /** The qid, or FAILED_GIT_STATE_RULE.id. */
  id: string;
  kind: QuestionKind;
  reason: string;
  /** The question's score; null for the deterministic rule. */
  score: number | null;
}

/**
 * Every question whose score is at or above the threshold, in the order of `scores`. A qid
 * without an entry in QUESTION_META is still a hit, of the `access` kind (nothing skips it).
 */
export function deciderHits(
  scores: Readonly<Record<string, number>>,
  threshold: number,
): DeciderHit[] {
  const hits: DeciderHit[] = [];
  for (const [qid, score] of Object.entries(scores)) {
    if (!(score >= threshold)) continue;
    const meta = QUESTION_META[qid];
    hits.push({
      id: qid,
      kind: meta?.kind ?? "access",
      reason: meta?.reason ?? `The shell review decider flagged the question ${qid}.`,
      score,
    });
  }
  return hits;
}

/** The rule's hit when the profile enables it and the git state of a workspace root failed. */
export function ruleHits(
  profile: Readonly<DeciderProfile>,
  gitStates: readonly Pick<RepoGitState, "failed">[],
): DeciderHit[] {
  if (!profile.failedGitStateRule || !failedGitStateRuleFires(gitStates)) return [];
  return [
    {
      id: FAILED_GIT_STATE_RULE.id,
      kind: FAILED_GIT_STATE_RULE.kind,
      reason: FAILED_GIT_STATE_RULE.reason,
      score: null,
    },
  ];
}

/** One reason line: `<reason> (score <s>, threshold <t>)`, or the reason alone for the rule. */
export function hitLine(hit: DeciderHit, threshold: number): string {
  if (hit.score === null) return hit.reason;
  return `${hit.reason} (score ${hit.score.toFixed(3)}, threshold ${threshold})`;
}
