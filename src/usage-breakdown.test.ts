import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  type Usage,
} from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
  type AgentSessionServices,
} from "@earendil-works/pi-coding-agent";
import { aggregateUsageByModel, costBreakdownLines, withRemainderRow } from "./usage-breakdown.ts";

function usage(total: number, input = 100, output = 50, cacheRead = 0, cacheWrite = 0): Usage {
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: { input: total / 2, output: total / 2, cacheRead: 0, cacheWrite: 0, total },
  };
}

function answer(provider: string, model: string, total: number, responseModel?: string) {
  return {
    ...fauxAssistantMessage("answer"),
    provider,
    model,
    ...(responseModel ? { responseModel } : {}),
    usage: usage(total),
  };
}

function toolResult(total: number) {
  return {
    role: "toolResult" as const,
    toolCallId: "call-1",
    toolName: "probe",
    content: [{ type: "text" as const, text: "result" }],
    isError: false,
    timestamp: Date.now(),
    usage: usage(total),
  };
}

function userMessage() {
  return { role: "user" as const, content: "question", timestamp: Date.now() };
}

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let services: AgentSessionServices;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "usage-breakdown-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(fauxProvider({ provider: "faux" }).provider);
  services = await createAgentSessionServices({
    cwd,
    agentDir,
    modelRuntime: runtime,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
  });
});

afterAll(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function sessionTotals(manager: SessionManager) {
  const { session } = await createAgentSessionFromServices({ services, sessionManager: manager });
  const stats = session.getSessionStats();
  return { cost: stats.cost, tokens: stats.tokens.total };
}

function buildSessionWithEveryUsageKind(): SessionManager {
  const manager = SessionManager.inMemory(cwd);
  const userId = manager.appendMessage(userMessage());
  manager.appendMessage({
    ...answer("faux", "m1", 1.0),
    usage: { ...usage(1.0), imageOutput: 20 },
  });
  manager.appendMessage(answer("faux", "m2", 0.5, "m2-resolved"));
  manager.appendUsage("cache_warm", "faux", "m1", usage(0.25));
  manager.appendMessage(toolResult(0.125));
  manager.appendCompaction("summary", null, 1000, undefined, false, usage(0.0625));
  manager.branchWithSummary(userId, "branch summary", undefined, false, usage(0.03125));
  manager.appendMessage(answer("faux", "m3", 2.0));
  return manager;
}

describe("aggregateUsageByModel", () => {
  it("adds up to the session total over assistant, usage, tool result, compaction and branch summary entries", async () => {
    const manager = buildSessionWithEveryUsageKind();
    const rows = aggregateUsageByModel(manager.getEntries());
    const total = await sessionTotals(manager);

    expect(rows.reduce((sum, row) => sum + row.cost, 0)).toBeCloseTo(total.cost, 10);
    expect(rows.reduce((sum, row) => sum + row.tokens, 0)).toBe(total.tokens);
    expect(total.cost).toBeCloseTo(3.96875, 10);
    expect(total.tokens).toBe(1050);
    expect(withRemainderRow(rows, total)).toEqual(rows);
  });

  it("keys each kind of entry by the rule that names the model that produced it", () => {
    const rows = aggregateUsageByModel(buildSessionWithEveryUsageKind().getEntries());

    expect(rows.map((row) => row.key)).toEqual([
      "faux/m3",
      "faux/m1",
      "faux/m2-resolved",
      "Tools/summaries",
    ]);
    expect(rows.map((row) => row.cost)).toEqual([2.0, 1.25, 0.5, 0.21875]);
    expect(rows.map((row) => row.tokens)).toEqual([150, 300, 150, 450]);
  });

  it("reads every branch of the session, not only the current one", () => {
    const manager = buildSessionWithEveryUsageKind();

    const everything = aggregateUsageByModel(manager.getEntries());
    const currentBranch = aggregateUsageByModel(manager.getBranch());

    expect(everything.map((row) => row.key)).toContain("faux/m1");
    expect(currentBranch.map((row) => row.key)).not.toContain("faux/m1");
    expect(everything.reduce((sum, row) => sum + row.cost, 0)).toBeGreaterThan(
      currentBranch.reduce((sum, row) => sum + row.cost, 0),
    );
  });

  it("uses the response model when the provider reports one and the requested model otherwise", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(answer("router", "auto", 1.0, "faux-resolved"));
    manager.appendMessage(answer("router", "auto", 0.5));

    expect(aggregateUsageByModel(manager.getEntries()).map((row) => row.key)).toEqual([
      "router/faux-resolved",
      "router/auto",
    ]);
  });

  it("files usage entries under the provider and model they record", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendUsage("cache_warm", "faux", "warm-model", usage(0.25));

    expect(aggregateUsageByModel(manager.getEntries())).toEqual([
      { key: "faux/warm-model", cost: 0.25, tokens: 150 },
    ]);
  });

  it("counts cache read and cache write tokens", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage({ ...answer("faux", "m1", 1.0), usage: usage(1.0, 10, 20, 30, 40) });

    expect(aggregateUsageByModel(manager.getEntries())[0]?.tokens).toBe(100);
  });

  it("drops a row with neither cost nor tokens and keeps a free row that used tokens", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage({ ...answer("router", "auto", 0), usage: usage(0, 0, 0) });
    manager.appendMessage({ ...answer("local", "free-model", 0), usage: usage(0, 10, 5) });
    manager.appendMessage(answer("faux", "m1", 0.5));

    const rows = aggregateUsageByModel(manager.getEntries());

    expect(rows.map((row) => row.key)).toEqual(["faux/m1", "local/free-model"]);
    expect(rows[1]).toEqual({ key: "local/free-model", cost: 0, tokens: 15 });
  });

  it("orders the rows by cost, highest first", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage(answer("faux", "cheap", 0.1));
    manager.appendMessage(answer("faux", "dear", 3.0));
    manager.appendMessage(answer("faux", "middle", 1.0));

    expect(aggregateUsageByModel(manager.getEntries()).map((row) => row.key)).toEqual([
      "faux/dear",
      "faux/middle",
      "faux/cheap",
    ]);
  });
});

describe("withRemainderRow", () => {
  const rows = [
    { key: "faux/m1", cost: 1.0, tokens: 100 },
    { key: "faux/m2", cost: 0.5, tokens: 50 },
  ];

  it("adds a row for the cost and tokens the rows do not explain", () => {
    expect(withRemainderRow(rows, { cost: 1.75, tokens: 180 })).toEqual([
      ...rows,
      { key: "other", cost: 0.25, tokens: 30 },
    ]);
  });

  it("adds nothing when the rows account for the total", () => {
    expect(withRemainderRow(rows, { cost: 1.5, tokens: 150 })).toEqual(rows);
  });

  it("ignores a gap that floating point addition leaves behind", () => {
    expect(withRemainderRow(rows, { cost: 1.5 + 1e-12, tokens: 150 })).toEqual(rows);
  });

  it("ignores a gap too small to show in the cost shown to four decimals", () => {
    expect(withRemainderRow(rows, { cost: 1.5 + 0.000025, tokens: 150 })).toEqual(rows);
  });

  it("adds a row when the gap is just over the tolerance", () => {
    const withGap = withRemainderRow(rows, { cost: 1.5 + 0.0001, tokens: 150 });

    expect(withGap.at(-1)?.key).toBe("other");
  });

  it("adds a negative row when the rows add up to more than the total", () => {
    const withGap = withRemainderRow(rows, { cost: 1.0, tokens: 150 });

    expect(withGap.at(-1)).toEqual({ key: "other", cost: -0.5, tokens: 0 });
  });

  it("explains the whole total when there are no rows", () => {
    expect(withRemainderRow([], { cost: 0.4, tokens: 40 })).toEqual([
      { key: "other", cost: 0.4, tokens: 40 },
    ]);
  });
});

describe("costBreakdownLines", () => {
  function entriesOf(...messages: Array<ReturnType<typeof answer>>) {
    const manager = SessionManager.inMemory(cwd);
    for (const message of messages) manager.appendMessage(message);
    return manager.getEntries();
  }

  it("lists each model with its cost and tokens under the total", () => {
    const entries = entriesOf(answer("faux", "m1", 1.0), answer("faux", "m2", 0.5));

    expect(costBreakdownLines(entries, { cost: 1.5, tokens: 300 }, "faux/m1")).toEqual([
      "  faux/m1: 1.0000 (150 tokens)",
      "  faux/m2: 0.5000 (150 tokens)",
    ]);
  });

  it("separates thousands in the token count", () => {
    const manager = SessionManager.inMemory(cwd);
    manager.appendMessage({ ...answer("faux", "m1", 1.0), usage: usage(1.0, 1000, 234) });

    expect(costBreakdownLines(manager.getEntries(), { cost: 1.0, tokens: 1234 }, "none")).toEqual([
      "  faux/m1: 1.0000 (1,234 tokens)",
    ]);
  });

  it("leaves out a single row that only repeats the total for the selected model", () => {
    const entries = entriesOf(answer("faux", "m1", 1.0));

    expect(costBreakdownLines(entries, { cost: 1.0, tokens: 150 }, "faux/m1")).toEqual([]);
  });

  it("shows a single row that names a model other than the selected one", () => {
    const entries = entriesOf(answer("faux", "m1", 1.0));

    expect(costBreakdownLines(entries, { cost: 1.0, tokens: 150 }, "router/auto")).toEqual([
      "  faux/m1: 1.0000 (150 tokens)",
    ]);
  });

  it("shows the row of a response model that differs from the selected model", () => {
    const entries = entriesOf(answer("router", "auto", 1.0, "faux-resolved"));

    expect(costBreakdownLines(entries, { cost: 1.0, tokens: 150 }, "router/auto")).toEqual([
      "  router/faux-resolved: 1.0000 (150 tokens)",
    ]);
  });

  it("shows nothing for a session with no cost", () => {
    expect(costBreakdownLines([], { cost: 0, tokens: 0 }, "faux/m1")).toEqual([]);
  });

  it("shows the unexplained part of a total, also next to a single row for the selected model", () => {
    const entries = entriesOf(answer("faux", "m1", 1.0));

    expect(costBreakdownLines(entries, { cost: 1.25, tokens: 150 }, "faux/m1")).toEqual([
      "  faux/m1: 1.0000 (150 tokens)",
      "  other: 0.2500 (0 tokens)",
    ]);
    expect(costBreakdownLines([], { cost: 0.25, tokens: 20 }, "faux/m1")).toEqual([
      "  other: 0.2500 (20 tokens)",
    ]);
  });
});
