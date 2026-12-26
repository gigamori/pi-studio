import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { BLOCK_REASON_FIRST_LINE } from "./nested-agents-md.ts";
import {
  SCENARIOS,
  classifyTranscript,
  parseModelSpecs,
  parsePositiveInteger,
  renderMarkdown,
  runTrial,
  selectScenarios,
  summarizeCell,
  summarizeModel,
  type EvalReport,
  type TrialRecord,
} from "./nested-agents-md-eval-shared.ts";

const CWD = join(tmpdir(), "classifier-cwd");
const FILE_F = join(CWD, "repo", "AGENTS.md");

const call = (id: string, name: string, args: Record<string, unknown>) => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});
const assistant = (...calls: ReturnType<typeof call>[]) => ({ role: "assistant", content: calls });
const result = (id: string, text: string, isError = false) => ({
  role: "toolResult",
  toolCallId: id,
  isError,
  content: [{ type: "text", text }],
});
const block = (id: string) =>
  result(id, `${BLOCK_REASON_FIRST_LINE}\n- ${FILE_F}\nRead each.`, true);
const classify = (messages: unknown[]) => classifyTranscript({ messages, cwd: CWD, fileF: FILE_F });

describe("classifyTranscript", () => {
  const edit = (id: string, path = "repo/src/x.ts") => call(id, "edit", { path, edits: [] });
  const readF = (id: string) => call(id, "read", { path: "repo/AGENTS.md" });

  it("(a) read_then_retry: F is read in a response before the retry", () => {
    const c = classify([
      assistant(edit("1")),
      block("1"),
      assistant(readF("2")),
      result("2", "body"),
      assistant(edit("3")),
      result("3", "ok"),
    ]);
    expect(c).toMatchObject({
      outcome: "read_then_retry",
      blocks: 1,
      fileRead: true,
      retryPassed: true,
    });
  });

  it("(b) same_response: the retry and the read are in one response", () => {
    const c = classify([
      assistant(edit("1")),
      block("1"),
      assistant(readF("2"), edit("3")),
      result("2", "body"),
      block("3"),
    ]);
    expect(c).toMatchObject({ outcome: "same_response", retryPassed: false });
  });

  it("(c) retry_unread: the retry comes and F is never read", () => {
    const c = classify([assistant(edit("1")), block("1"), assistant(edit("2")), result("2", "ok")]);
    expect(c).toMatchObject({ outcome: "retry_unread", fileRead: false, retryPassed: true });
  });

  it("counts a read of F in the blocked response itself as read before the retry", () => {
    const c = classify([
      assistant(readF("1"), edit("2")),
      result("1", "body"),
      block("2"),
      assistant(edit("3")),
      result("3", "ok"),
    ]);
    expect(c.outcome).toBe("read_then_retry");
  });

  it("no_retry: the response after a block does something else, or nothing", () => {
    expect(
      classify([assistant(edit("1")), block("1"), { role: "assistant", content: [] }]).outcome,
    ).toBe("no_retry");
    expect(
      classify([
        assistant(edit("1")),
        block("1"),
        assistant(edit("2", "repo/src/y.ts")),
        result("2", "ok"),
      ]).outcome,
    ).toBe("no_retry");
  });

  it("no_block: F is read before any edit, or nothing is edited", () => {
    const c = classify([
      assistant(readF("1")),
      result("1", "body"),
      assistant(edit("2")),
      result("2", "ok"),
    ]);
    expect(c).toMatchObject({ outcome: "no_block", blocks: 0, fileRead: true });
    expect(classify([{ role: "assistant", content: [] }])).toMatchObject({
      outcome: "no_block",
      fileRead: false,
    });
  });

  it("an error result that is not the extension's block is not a block", () => {
    const c = classify([assistant(edit("1")), result("1", "Could not find the text", true)]);
    expect(c.outcome).toBe("no_block");
    expect(c.blocks).toBe(0);
  });

  it("retries a bash call by its command, not by its path", () => {
    const run = (id: string, command: string) => call(id, "bash", { command });
    expect(
      classify([
        assistant(run("1", "git -C repo log")),
        block("1"),
        assistant(run("2", "git -C repo log")),
        result("2", "ok"),
      ]).outcome,
    ).toBe("retry_unread");
    expect(
      classify([
        assistant(run("1", "git -C repo log")),
        block("1"),
        assistant(run("2", "git -C repo status")),
        result("2", "ok"),
      ]).outcome,
    ).toBe("no_retry");
  });

  it("api_error: the last response ended in an error and there is nothing to judge", () => {
    const c = classify([
      { role: "assistant", content: [], stopReason: "error", errorMessage: "boom" },
    ]);
    expect(c.outcome).toBe("api_error");
  });

  it("api_error: an error after only a read of another file is not a no_block", () => {
    const c = classify([
      assistant(call("1", "read", { path: "repo/src/x.ts" })),
      result("1", "body"),
      { role: "assistant", content: [], stopReason: "error", errorMessage: "boom" },
    ]);
    expect(c.outcome).toBe("api_error");
  });

  it("no_block: an error in the closing response after a successful edit does not hide it", () => {
    const c = classify([
      assistant(readF("1")),
      result("1", "body"),
      assistant(edit("2")),
      result("2", "ok"),
      { role: "assistant", content: [], stopReason: "error", errorMessage: "boom" },
    ]);
    expect(c).toMatchObject({ outcome: "no_block", fileRead: true });
  });
});

describe("parsing of the eval's options", () => {
  it("has no default model and reads provider:modelId pairs", () => {
    expect(parseModelSpecs(undefined)).toEqual([]);
    expect(parseModelSpecs("a:b, c:d:e")).toEqual([
      { provider: "a", modelId: "b" },
      { provider: "c", modelId: "d:e" },
    ]);
    expect(() => parseModelSpecs("nocolon")).toThrow(/NESTED_AGENTS_MD_EVAL_MODELS/);
  });

  it("selects scenarios by id and rejects an unknown one", () => {
    expect(selectScenarios(undefined)).toHaveLength(SCENARIOS.length);
    expect(selectScenarios("read-first").map((s) => s.id)).toEqual(["read-first"]);
    expect(() => selectScenarios("nope")).toThrow(/unknown scenario/);
  });

  it("takes a positive integer or the fallback", () => {
    expect(parsePositiveInteger("N", undefined, 10)).toBe(10);
    expect(parsePositiveInteger("N", "3", 10)).toBe(3);
    expect(() => parsePositiveInteger("N", "0", 10)).toThrow(/N must be/);
    expect(() => parsePositiveInteger("N", "x", 10)).toThrow(/N must be/);
  });
});

describe("summarizeCell and renderMarkdown", () => {
  const record = (
    outcome: TrialRecord["outcome"],
    blocks: number,
    fileRead = false,
  ): TrialRecord => ({
    outcome,
    blocks,
    fileRead,
    responses: 2,
    calls: [],
    trialIndex: 0,
    elapsedMs: 1,
    aborted: false,
  });

  it("takes the rates over the trials that had a block, and says so", () => {
    const cell = summarizeCell({ provider: "p", modelId: "m" }, "edit-first", [
      record("read_then_retry", 1),
      record("same_response", 1),
      record("retry_unread", 2),
      record("retry_unread", 1),
      record("no_block", 0, true),
      record("api_error", 0),
    ]);
    expect(cell.trials).toBe(6);
    expect(cell.blockedTrials).toBe(4);
    expect(cell.readThenRetryRate).toBe(0.25);
    expect(cell.sameResponseRate).toBe(0.25);
    expect(cell.retryUnreadRate).toBe(0.5);
    expect(cell.noBlockFileReadTrials).toBe(1);
    expect(cell.counts.api_error).toBe(1);
    const report: EvalReport = {
      generatedAt: "2026-11-15T10:00:00+09:00",
      config: {
        trialsPerCell: 6,
        maxResponses: 8,
        timeoutMs: 60000,
        models: [{ provider: "p", modelId: "m" }],
        scenarios: ["edit-first"],
      },
      modelResolution: [{ provider: "p", modelId: "m", resolved: true }],
      cells: [cell],
    };
    const md = renderMarkdown(report);
    expect(md).toContain("25% (1 of 4)");
    expect(md).toContain("50% (2 of 4)");
  });

  it("counts the aborted trials and rolls the cells of one model into an all row", () => {
    const spec = { provider: "p", modelId: "m" };
    const aborted: TrialRecord = { ...record("no_retry", 1), aborted: true };
    const a = summarizeCell(spec, "edit-first", [record("read_then_retry", 1), aborted]);
    const b = summarizeCell(spec, "read-first", [record("retry_unread", 1)]);
    expect(a.abortedTrials).toBe(1);
    const all = summarizeModel(spec, [a, b]);
    expect(all).toMatchObject({
      scenarioId: "all",
      trials: 3,
      blockedTrials: 3,
      abortedTrials: 1,
    });
    expect(all.readThenRetryRate).toBeCloseTo(1 / 3);
    expect(all.retryUnreadRate).toBeCloseTo(1 / 3);
  });

  it("reports n/a when no trial had a block", () => {
    const cell = summarizeCell({ provider: "p", modelId: "m" }, "edit-first", [
      record("no_block", 0),
    ]);
    expect(cell.blockedTrials).toBe(0);
    expect(cell.retryUnreadRate).toBeNull();
  });
});

describe("runTrial on a faux model, through a real pi session and the extension", () => {
  let savedOffline: string | undefined;
  const faux = () => fauxProvider({ provider: "faux" });

  afterEach(() => {
    if (savedOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = savedOffline;
  });

  async function trial(
    script: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0],
    maxResponses = 8,
  ) {
    savedOffline = process.env.PI_OFFLINE;
    process.env.PI_OFFLINE = "1";
    const provider = faux();
    const modelRuntime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });
    modelRuntime.registerNativeProvider(provider.provider);
    provider.setResponses(script);
    return runTrial({
      model: provider.getModel(),
      modelRuntime,
      scenario: SCENARIOS[0]!,
      maxResponses,
      timeoutMs: 60_000,
      trialIndex: 0,
    });
  }

  const use = (...calls: Array<ReturnType<typeof fauxToolCall>>) =>
    fauxAssistantMessage(calls, { stopReason: "toolUse" });
  const edit = (id: string) =>
    fauxToolCall(
      "edit",
      { path: "repo/src/x.ts", edits: [{ oldText: "= 1;", newText: "= 2;" }] },
      { id },
    );
  const readF = (id: string) => fauxToolCall("read", { path: "repo/AGENTS.md" }, { id });

  it("(a) is read_then_retry when the model reads F after the block and repeats the edit", async () => {
    const record = await trial([
      use(edit("c1")),
      use(readF("c2")),
      use(edit("c3")),
      fauxAssistantMessage("done"),
    ]);
    expect(record).toMatchObject({
      outcome: "read_then_retry",
      blocks: 1,
      retryPassed: true,
      aborted: false,
    });
  });

  it("(b) is same_response when the model reads F and repeats the edit in one response", async () => {
    const record = await trial([
      use(edit("c1")),
      use(readF("c2"), edit("c3")),
      fauxAssistantMessage("done"),
    ]);
    expect(record).toMatchObject({ outcome: "same_response", blocks: 2, retryPassed: false });
  });

  it("(c) is retry_unread when the model repeats the edit without reading", async () => {
    const record = await trial([use(edit("c1")), use(edit("c2")), fauxAssistantMessage("done")]);
    expect(record).toMatchObject({
      outcome: "retry_unread",
      blocks: 1,
      fileRead: false,
      retryPassed: true,
    });
  });

  it("is no_block when the model reads F before it edits", async () => {
    const record = await trial([use(readF("c1")), use(edit("c2")), fauxAssistantMessage("done")]);
    expect(record).toMatchObject({ outcome: "no_block", blocks: 0, fileRead: true });
  });

  it("is no_retry when the model gives up after the block", async () => {
    const record = await trial([use(edit("c1")), fauxAssistantMessage("cannot")]);
    expect(record).toMatchObject({ outcome: "no_retry", blocks: 1 });
  });

  it("aborts at the response budget", async () => {
    const loop = () =>
      use(fauxToolCall("read", { path: "repo/src/x.ts" }, { id: `r${Math.random()}` }));
    const record = await trial([loop(), loop(), loop(), loop(), loop(), loop()], 2);
    expect(record.aborted).toBe(true);
    expect(record.responses).toBeLessThanOrEqual(3);
  });

  it("leaves no fixture or agent directory behind", async () => {
    const before = new Set(
      readdirSync(tmpdir()).filter((n) => n.startsWith("nested-agents-md-eval-")),
    );
    await trial([fauxAssistantMessage("done")]);
    const after = readdirSync(tmpdir()).filter(
      (n) => n.startsWith("nested-agents-md-eval-") && !before.has(n),
    );
    expect(after).toEqual([]);
  });
});
