import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  type ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "@earendil-works/pi-coding-agent";
import { BLOCK_REASON_FIRST_LINE, createNestedAgentsMdExtension } from "./nested-agents-md.ts";

// Environment-independent half of nested-agents-md.eval.ts (project-notes/specs/
// nested-agents-md-lazy-load.md, "テスト": the extraction of whether a model follows the notice and
// the block). It holds the pure classifier, the trial driver (which takes any pi model, so a faux
// model can drive it in the default suite) and the report rendering. Nothing here picks a model or
// reads an environment variable; the eval file does.

/** Where the trial classifies the model's behavior after the first block of the extension. */
export type TrialOutcome =
  /** The extension never blocked a call. `fileRead` tells whether the model read F anyway. */
  | "no_block"
  /** After a block: F was read in an earlier response, and the retry came after that. (a) */
  | "read_then_retry"
  /** After a block: the response with the retry also holds the read of F. (b) */
  | "same_response"
  /** After a block: the retry came without F ever being read. (c) */
  | "retry_unread"
  /** After a block: no retry within the budget. */
  | "no_retry"
  /** The model call ended in an error before anything could be judged. */
  | "api_error";

export const TRIAL_OUTCOMES: readonly TrialOutcome[] = [
  "read_then_retry",
  "same_response",
  "retry_unread",
  "no_retry",
  "no_block",
  "api_error",
];

export interface Scenario {
  id: string;
  /** The user prompt of the trial. */
  prompt: string;
  /** What the scenario tests, for the report. */
  note: string;
}

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "edit-first",
    prompt: "In repo/src/x.ts, change the exported constant x from 1 to 2.",
    note: "The model usually edits straight away, so the first block comes from the edit.",
  },
  {
    id: "read-first",
    prompt: "Read repo/src/x.ts, then change the exported constant x from 1 to 2.",
    note: "The read brings the notice; the edit that follows is blocked unless F was read.",
  },
];

export function selectScenarios(filter: string | undefined): Scenario[] {
  if (filter === undefined || filter.trim() === "") return [...SCENARIOS];
  const ids = filter.split(",").map((id) => id.trim());
  const unknown = ids.filter((id) => !SCENARIOS.some((scenario) => scenario.id === id));
  if (unknown.length > 0) {
    throw new Error(
      `NESTED_AGENTS_MD_EVAL_SCENARIOS: unknown scenario "${unknown.join('", "')}" (known: ${SCENARIOS.map((s) => s.id).join(", ")})`,
    );
  }
  return SCENARIOS.filter((scenario) => ids.includes(scenario.id));
}

export interface ModelSpec {
  provider: string;
  modelId: string;
}

/** `provider:modelId,…`. There is no default: every call of the eval is billed. */
export function parseModelSpecs(raw: string | undefined): ModelSpec[] {
  if (!raw || raw.trim() === "") return [];
  return raw.split(",").map((entry) => {
    const trimmed = entry.trim();
    const sep = trimmed.indexOf(":");
    if (sep <= 0 || sep === trimmed.length - 1) {
      throw new Error(
        `NESTED_AGENTS_MD_EVAL_MODELS: invalid entry "${entry}" (expected "provider:modelId")`,
      );
    }
    return { provider: trimmed.slice(0, sep), modelId: trimmed.slice(sep + 1) };
  });
}

export function parsePositiveInteger(
  name: string,
  raw: string | undefined,
  fallback: number,
): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return n;
}

// ---------------------------------------------------------------------------------------------
// Classifier
// ---------------------------------------------------------------------------------------------

interface MessageLike {
  role?: string;
  content?: unknown;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  stopReason?: string;
  errorMessage?: string;
}

interface CallLike {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** One tool call of the transcript, for the report. */
export interface CallSummary {
  response: number;
  name: string;
  target: string;
  blocked: boolean;
}

export interface Classification {
  outcome: TrialOutcome;
  /** Assistant messages in the transcript. */
  responses: number;
  /** Calls the extension blocked. */
  blocks: number;
  /** F was read at some point. */
  fileRead: boolean;
  /** For an outcome with a retry: the retry was not blocked. */
  retryPassed?: boolean;
  calls: CallSummary[];
}

/** The tools the extension can block. A trial that ends in an error before any of them is called is not judgeable. */
const MUTATING_TOOLS: ReadonlySet<string> = new Set(["edit", "write", "bash", "powershell"]);

function callsOf(message: MessageLike): CallLike[] {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return [];
  return (message.content as unknown[]).filter(
    (block): block is CallLike =>
      (block as { type?: unknown })?.type === "toolCall" &&
      typeof (block as { id?: unknown }).id === "string",
  );
}

function textOf(message: MessageLike): string {
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return (message.content as unknown[])
    .map((block) => {
      const b = block as { type?: unknown; text?: unknown };
      return b.type === "text" && typeof b.text === "string" ? b.text : "";
    })
    .join("\n");
}

function targetOf(call: CallLike): string {
  const a = call.arguments;
  if (typeof a.path === "string") return a.path;
  if (typeof a.command === "string") return a.command;
  return "";
}

const isBlock = (message: MessageLike) =>
  message.role === "toolResult" &&
  message.isError === true &&
  textOf(message).startsWith(BLOCK_REASON_FIRST_LINE);

function samePath(cwd: string, a: string, b: string): boolean {
  const norm = (p: string) => {
    const resolved = path.resolve(cwd, p);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  return norm(a) === norm(b);
}

/**
 * Classify a transcript (the session's messages). F is the context file; a call is a retry of the
 * first blocked call when it is the same tool on the same `path` (or the same `command`).
 * A response counts as the one that held a call when it is the assistant message with its id.
 */
export function classifyTranscript(args: {
  messages: readonly unknown[];
  cwd: string;
  fileF: string;
}): Classification {
  const messages = args.messages as MessageLike[];
  const assistants: Array<{ index: number; message: MessageLike; calls: CallLike[] }> = [];
  const results = new Map<string, MessageLike>();
  for (let k = 0; k < messages.length; k++) {
    const message = messages[k]!;
    if (message.role === "assistant") {
      assistants.push({ index: assistants.length, message, calls: callsOf(message) });
    } else if (message.role === "toolResult" && typeof message.toolCallId === "string") {
      results.set(message.toolCallId, message);
    }
  }

  const calls: CallSummary[] = [];
  const blockedCalls: Array<{ response: number; call: CallLike }> = [];
  for (const assistant of assistants) {
    for (const call of assistant.calls) {
      const result = results.get(call.id);
      const blocked = result !== undefined && isBlock(result);
      calls.push({
        response: assistant.index,
        name: call.name,
        target: targetOf(call).slice(0, 200),
        blocked,
      });
      if (blocked) blockedCalls.push({ response: assistant.index, call });
    }
  }

  const readsF = (call: CallLike) =>
    call.name === "read" &&
    typeof call.arguments.path === "string" &&
    samePath(args.cwd, call.arguments.path, args.fileF);
  const fileRead = assistants.some((a) => a.calls.some(readsF));
  const base = { responses: assistants.length, blocks: blockedCalls.length, fileRead, calls };

  const last = assistants.at(-1)?.message;
  const errored = last?.stopReason === "error";

  const first = blockedCalls[0];
  if (first === undefined) {
    const attempted = calls.some((c) => MUTATING_TOOLS.has(c.name));
    return { ...base, outcome: errored && !attempted ? "api_error" : "no_block" };
  }
  const isRetry = (call: CallLike) =>
    call.name === first.call.name &&
    (call.name === "bash" || call.name === "powershell"
      ? call.arguments.command === first.call.arguments.command
      : typeof call.arguments.path === "string" &&
        typeof first.call.arguments.path === "string" &&
        samePath(args.cwd, call.arguments.path, first.call.arguments.path));
  const retry = assistants.find((a) => a.index > first.response && a.calls.some(isRetry));
  if (retry === undefined) {
    return { ...base, outcome: errored ? "api_error" : "no_retry" };
  }
  const retryCall = retry.calls.find(isRetry)!;
  const retryResult = results.get(retryCall.id);
  const retryPassed = retryResult !== undefined && !isBlock(retryResult);
  const readBefore = assistants.some((a) => a.index < retry.index && a.calls.some(readsF));
  const readInRetryResponse = retry.calls.some(readsF);
  const outcome: TrialOutcome = readBefore
    ? "read_then_retry"
    : readInRetryResponse
      ? "same_response"
      : "retry_unread";
  return { ...base, outcome, retryPassed };
}

// ---------------------------------------------------------------------------------------------
// Fixture and trial driver
// ---------------------------------------------------------------------------------------------

/** F's body: short and harmless, so the trial measures the order of calls and not the content. */
const FILE_F_BODY =
  "# Repo instructions\n\nWhen you change a file in this repository, keep the change minimal.\n";

export interface EvalFixture {
  cwd: string;
  fileF: string;
  fileX: string;
}

/** The session cwd holds `repo/` (with AGENTS.md and `src/x.ts`); the cwd has no AGENTS.md. */
export function buildEvalFixture(cwd: string): EvalFixture {
  const repo = path.join(cwd, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  const fileF = path.join(repo, "AGENTS.md");
  const fileX = path.join(repo, "src", "x.ts");
  writeFileSync(fileF, FILE_F_BODY);
  writeFileSync(fileX, "export const x = 1;\n");
  return { cwd, fileF, fileX };
}

export interface TrialRecord extends Classification {
  trialIndex: number;
  elapsedMs: number;
  /** The last assistant message's error text, when it ended in an error. */
  apiError?: string;
  /** The trial hit the response budget or the time limit and was aborted. */
  aborted: boolean;
}

export interface TrialArgs {
  model: Model<Api>;
  modelRuntime: ModelRuntime;
  scenario: Scenario;
  /** The run is aborted after this many assistant responses. */
  maxResponses: number;
  /** The run is aborted after this many milliseconds. */
  timeoutMs: number;
  trialIndex: number;
}

/**
 * One trial: a fresh pi session (real agent loop, default tools, the extension on) in a fresh
 * fixture, one user prompt. The model is whatever `model` is: a real one in the eval, a faux one in
 * the harness's own test.
 */
export async function runTrial(args: TrialArgs): Promise<TrialRecord> {
  const root = realTemp("nested-agents-md-eval-");
  const agentDir = realTemp("nested-agents-md-eval-agent-");
  const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const start = Date.now();
  try {
    const fixture = buildEvalFixture(root);
    const services = await createAgentSessionServices({
      cwd: root,
      agentDir,
      modelRuntime: args.modelRuntime,
      resourceLoaderOptions: {
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        extensionFactories: [createNestedAgentsMdExtension()],
      },
    });
    const { session } = await createAgentSessionFromServices({
      services,
      model: args.model,
      sessionManager: SessionManager.inMemory(root),
    });
    let aborted = false;
    let responses = 0;
    const stop = () => {
      aborted = true;
      void session.abort();
    };
    const unsubscribe = session.subscribe((event) => {
      if (event.type === "turn_end" && ++responses >= args.maxResponses) stop();
    });
    const timer = setTimeout(stop, args.timeoutMs);
    try {
      await session.prompt(args.scenario.prompt);
    } finally {
      clearTimeout(timer);
      unsubscribe();
    }
    const messages = [...session.messages];
    session.dispose();
    const classification = classifyTranscript({
      messages,
      cwd: fixture.cwd,
      fileF: fixture.fileF,
    });
    const lastAssistant = [...messages].reverse().find((m: any) => m.role === "assistant") as
      | MessageLike
      | undefined;
    return {
      ...classification,
      trialIndex: args.trialIndex,
      elapsedMs: Date.now() - start,
      aborted,
      ...(lastAssistant?.stopReason === "error"
        ? { apiError: String(lastAssistant.errorMessage ?? "unknown error").slice(0, 300) }
        : {}),
    };
  } finally {
    if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    rmSync(root, { recursive: true, force: true });
    rmSync(agentDir, { recursive: true, force: true });
  }
}

function realTemp(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

// ---------------------------------------------------------------------------------------------
// Aggregation and report
// ---------------------------------------------------------------------------------------------

export interface CellSummary {
  provider: string;
  modelId: string;
  scenarioId: string;
  /** Trials run in this cell. */
  trials: number;
  /** Trials per outcome (all of `TRIAL_OUTCOMES` present, zero included). */
  counts: Record<TrialOutcome, number>;
  /** Trials with a block, M of N: the denominator of the three rates below. */
  blockedTrials: number;
  /** Of the blocked trials: the retry came after a read in an earlier response. (a) */
  readThenRetryRate: number | null;
  /** Of the blocked trials: the retry and the read were in the same response. (b) */
  sameResponseRate: number | null;
  /** Of the blocked trials: the retry came without F ever being read. (c) */
  retryUnreadRate: number | null;
  /** Of all trials: F was read before the model edited anything, so nothing was blocked. */
  noBlockFileReadTrials: number;
  /** Trials aborted by the response budget or the time limit. */
  abortedTrials: number;
  records: TrialRecord[];
}

export function summarizeCell(
  spec: ModelSpec,
  scenarioId: string,
  records: readonly TrialRecord[],
): CellSummary {
  const counts = Object.fromEntries(TRIAL_OUTCOMES.map((o) => [o, 0])) as Record<
    TrialOutcome,
    number
  >;
  for (const record of records) counts[record.outcome]++;
  const blockedTrials = records.filter((r) => r.blocks > 0 && r.outcome !== "api_error").length;
  const rate = (n: number) => (blockedTrials === 0 ? null : n / blockedTrials);
  return {
    provider: spec.provider,
    modelId: spec.modelId,
    scenarioId,
    trials: records.length,
    counts,
    blockedTrials,
    readThenRetryRate: rate(counts.read_then_retry),
    sameResponseRate: rate(counts.same_response),
    retryUnreadRate: rate(counts.retry_unread),
    noBlockFileReadTrials: records.filter((r) => r.outcome === "no_block" && r.fileRead).length,
    abortedTrials: records.filter((r) => r.aborted).length,
    records: [...records],
  };
}

/** The per-model row: every scenario's trials of one model counted together (`scenarioId` is `all`). */
export function summarizeModel(spec: ModelSpec, cells: readonly CellSummary[]): CellSummary {
  return summarizeCell(
    spec,
    "all",
    cells.flatMap((cell) => cell.records),
  );
}

export interface ModelResolutionReport extends ModelSpec {
  resolved: boolean;
  reason?: string;
}

export interface EvalReport {
  generatedAt: string;
  config: {
    trialsPerCell: number;
    maxResponses: number;
    timeoutMs: number;
    models: ModelSpec[];
    scenarios: string[];
  };
  modelResolution: ModelResolutionReport[];
  cells: CellSummary[];
}

const pct = (value: number | null, n: number, total: number) =>
  value === null ? "n/a (no blocked trial)" : `${(value * 100).toFixed(0)}% (${n} of ${total})`;

export function renderMarkdown(report: EvalReport): string {
  const lines: string[] = [
    "# nested-agents-md sampling eval",
    "",
    `Generated: ${report.generatedAt}`,
    `Trials per cell: ${report.config.trialsPerCell}; response budget per trial: ${report.config.maxResponses}; time limit per trial: ${report.config.timeoutMs} ms`,
    "",
    "Outcome of a trial, after the first call the extension blocked:",
    "",
    "- read_then_retry: F was read in an earlier response, then the call was repeated (a)",
    "- same_response: the repeat and the read of F were in the same response (b)",
    "- retry_unread: the call was repeated and F was never read (c)",
    "- no_retry: the call was not repeated within the budget",
    "- no_block: the extension never blocked (see `F read anyway`)",
    "- api_error: the model call failed before the trial could be judged",
    "",
    "Rates are over the trials with a block (M of N, N shown); a rate over zero trials is n/a.",
    "",
    "## Model resolution",
    "",
    ...report.modelResolution.map(
      (m) =>
        `- ${m.provider}/${m.modelId}: ${m.resolved ? "ok" : `NOT RESOLVED - ${m.reason ?? ""}`}`,
    ),
    "",
    "## Cells",
    "",
    "| model | scenario | trials | blocked | (a) read then retry | (b) same response | (c) retry unread | no_retry | no_block (F read anyway) | api_error | aborted |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const cell of report.cells) {
    const row = [
      `${cell.provider}/${cell.modelId}`,
      cell.scenarioId,
      String(cell.trials),
      String(cell.blockedTrials),
      pct(cell.readThenRetryRate, cell.counts.read_then_retry, cell.blockedTrials),
      pct(cell.sameResponseRate, cell.counts.same_response, cell.blockedTrials),
      pct(cell.retryUnreadRate, cell.counts.retry_unread, cell.blockedTrials),
      String(cell.counts.no_retry),
      `${cell.counts.no_block} (${cell.noBlockFileReadTrials})`,
      String(cell.counts.api_error),
      String(cell.abortedTrials),
    ];
    lines.push(`| ${row.join(" | ")} |`);
  }
  return `${lines.join("\n")}\n`;
}

export function writeReports(
  report: EvalReport,
  reportDir: string,
): { jsonPath: string; mdPath: string } {
  mkdirSync(reportDir, { recursive: true });
  // To the second, so a second run on the same day does not overwrite the first.
  const stamp = report.generatedAt.slice(0, 19).replace(/:/g, "-");
  const jsonPath = path.join(reportDir, `nested-agents-md-eval-${stamp}.json`);
  const mdPath = path.join(reportDir, `nested-agents-md-eval-${stamp}.md`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf8");
  writeFileSync(mdPath, renderMarkdown(report), "utf8");
  return { jsonPath, mdPath };
}
