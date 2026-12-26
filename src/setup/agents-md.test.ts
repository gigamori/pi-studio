import { describe, expect, it, vi } from "vitest";
import type { InstallPlan } from "../env-skill/install.ts";
import type { PolicyTemplate } from "../env-skill/policies.ts";
import {
  ENV_BLOCK_ID,
  ENV_BLOCK_ITEM,
  agentsMdItems,
  describePlan,
  runAgentsMd,
  summarizeAgentsMd,
  type AgentsMdDeps,
  type AgentsMdTarget,
  type AgentsMdUi,
} from "./agents-md.ts";

const TEMPLATES: PolicyTemplate[] = ["alpha", "beta", "gamma"].map((id) => ({
  id,
  description: `${id} rule`,
  lines: [`## ${id}`],
}));

function planOf(action: InstallPlan["action"], next = "next", extra: Partial<InstallPlan> = {}) {
  return {
    targetPath: "/agent/AGENTS.md",
    created: false,
    action,
    warnings: [],
    diff: "@@ diff @@",
    next: action === "append" || action === "replace" ? next : undefined,
    ...extra,
  } satisfies InstallPlan;
}

interface Setup {
  ui: AgentsMdUi;
  deps: AgentsMdDeps;
  planCalls: [string, AgentsMdTarget][];
  applied: InstallPlan[];
  asked: string[];
  pickTarget: ReturnType<typeof vi.fn>;
  pickTemplates: ReturnType<typeof vi.fn>;
}

function setup(options: {
  ids?: string[];
  target?: AgentsMdTarget;
  plans?: Record<string, InstallPlan[]>;
  append?: boolean;
  replace?: boolean;
  applyFails?: string;
  env?: InstallPlan[];
}): Setup {
  const planCalls: [string, AgentsMdTarget][] = [];
  const applied: InstallPlan[] = [];
  const asked: string[] = [];
  const queues = new Map(
    Object.entries(options.plans ?? {}).map(([id, plans]) => [id, [...plans]]),
  );
  const pickTarget = vi.fn(async () => options.target);
  const pickTemplates = vi.fn(async () => options.ids);
  const envQueue = options.env ? [...options.env] : undefined;
  return {
    ui: {
      pickTemplates,
      pickTarget,
      confirmAppend: async ({ template }) => {
        asked.push(`append:${template.id}`);
        return options.append ?? true;
      },
      confirmReplace: async ({ template }) => {
        asked.push(`replace:${template.id}`);
        return options.replace ?? false;
      },
    },
    deps: {
      templates: TEMPLATES,
      plan: async (template, target) => {
        planCalls.push([template.id, target]);
        const queue = queues.get(template.id);
        const next = queue && queue.length > 1 ? queue.shift() : queue?.[0];
        return next ?? planOf("none");
      },
      ...(envQueue
        ? {
            planEnv: async (target: AgentsMdTarget) => {
              planCalls.push([ENV_BLOCK_ID, target]);
              const next = envQueue.length > 1 ? envQueue.shift() : envQueue[0];
              return next ?? planOf("none");
            },
          }
        : {}),
      apply: (plan) => {
        if (options.applyFails !== undefined && plan.next === options.applyFails) {
          throw new Error("disk full");
        }
        applied.push(plan);
      },
      digest: (plan) => `${plan.targetPath}|${plan.next ?? ""}`,
    },
    planCalls,
    applied,
    asked,
    pickTarget,
    pickTemplates,
  };
}

describe("runAgentsMd", () => {
  it("is cancelled when the template question is dismissed", async () => {
    const s = setup({});
    expect(await runAgentsMd(s.ui, s.deps, true)).toBe("cancelled");
    expect(s.planCalls).toEqual([]);
  });

  it("skips the stage without asking for a target when none is chosen", async () => {
    const s = setup({ ids: [] });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(result).toMatchObject({ applied: [], unchanged: [] });
    expect(s.pickTarget).not.toHaveBeenCalled();
  });

  it("is cancelled when the target question is dismissed", async () => {
    const s = setup({ ids: ["alpha"] });
    expect(await runAgentsMd(s.ui, s.deps, true)).toBe("cancelled");
    expect(s.planCalls).toEqual([]);
  });

  it("tells the target question whether a project folder exists", async () => {
    const s = setup({ ids: ["alpha"], target: "global" });
    await runAgentsMd(s.ui, s.deps, false);
    expect(s.pickTarget).toHaveBeenCalledWith(false);
  });

  it("writes nothing for a block that is already there", async () => {
    const s = setup({ ids: ["alpha"], target: "global", plans: { alpha: [planOf("none")] } });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(result).toMatchObject({ unchanged: ["alpha"], applied: [] });
    expect(s.asked).toEqual([]);
    expect(s.applied).toEqual([]);
  });

  it("appends a new block after a confirmation and plans again before the write", async () => {
    const plan = planOf("append", "v1");
    const s = setup({ ids: ["alpha"], target: "project", plans: { alpha: [plan, plan] } });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(result).toMatchObject({ applied: ["alpha"] });
    expect(s.asked).toEqual(["append:alpha"]);
    expect(s.planCalls).toEqual([
      ["alpha", "project"],
      ["alpha", "project"],
    ]);
    expect(s.applied).toHaveLength(1);
  });

  it("skips a block the user declines to add", async () => {
    const s = setup({
      ids: ["alpha"],
      target: "global",
      plans: { alpha: [planOf("append")] },
      append: false,
    });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(result).toMatchObject({ skipped: ["alpha"], applied: [] });
    expect(s.applied).toEqual([]);
  });

  it("keeps a block that differs unless the user chooses to replace it", async () => {
    const s = setup({ ids: ["alpha"], target: "global", plans: { alpha: [planOf("replace")] } });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(result).toMatchObject({ kept: ["alpha"], applied: [] });
    expect(s.asked).toEqual(["replace:alpha"]);
    expect(s.applied).toEqual([]);
  });

  it("replaces a block that differs when the user chooses to", async () => {
    const plan = planOf("replace", "v2");
    const s = setup({
      ids: ["alpha"],
      target: "global",
      plans: { alpha: [plan, plan] },
      replace: true,
    });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(result).toMatchObject({ applied: ["alpha"], kept: [] });
  });

  it("reports a refused plan with its reason and goes on", async () => {
    const s = setup({
      ids: ["alpha", "beta"],
      target: "global",
      plans: {
        alpha: [planOf("refused", "", { refusal: "two blocks share the id" })],
        beta: [planOf("none")],
      },
    });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(result).toMatchObject({
      refused: [{ id: "alpha", reason: "two blocks share the id" }],
      unchanged: ["beta"],
    });
  });

  it("refuses to write when the file changed after the diff was shown", async () => {
    const s = setup({
      ids: ["alpha"],
      target: "global",
      plans: { alpha: [planOf("append", "v1"), planOf("append", "v2")] },
    });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(s.applied).toEqual([]);
    expect(result).toMatchObject({ applied: [] });
    expect((result as { failed: { reason: string }[] }).failed[0]?.reason).toContain(
      "changed after the diff was shown",
    );
  });

  it("refuses to write when the second plan finds the block already there", async () => {
    const s = setup({
      ids: ["alpha"],
      target: "global",
      plans: { alpha: [planOf("append", "v1"), planOf("none")] },
    });
    await runAgentsMd(s.ui, s.deps, true);
    expect(s.applied).toEqual([]);
  });

  it("stops at a failed write and leaves the later templates alone", async () => {
    const s = setup({
      ids: ["alpha", "beta"],
      target: "global",
      plans: { alpha: [planOf("append", "v1")], beta: [planOf("append", "v9")] },
      applyFails: "v1",
    });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(result).toMatchObject({ failed: [{ id: "alpha", reason: "disk full" }] });
    expect(s.planCalls.some(([id]) => id === "beta")).toBe(false);
  });

  it("plans each template after the earlier one was written", async () => {
    const s = setup({
      ids: ["alpha", "beta"],
      target: "global",
      plans: { alpha: [planOf("append", "a")], beta: [planOf("append", "b")] },
    });
    await runAgentsMd(s.ui, s.deps, true);
    expect(s.planCalls.map(([id]) => id)).toEqual(["alpha", "alpha", "beta", "beta"]);
    expect(s.applied.map((p) => p.next)).toEqual(["a", "b"]);
  });

  it("handles the templates in the order the list has them", async () => {
    const s = setup({
      ids: ["gamma", "alpha"],
      target: "global",
      plans: { alpha: [planOf("none")], gamma: [planOf("none")] },
    });
    await runAgentsMd(s.ui, s.deps, true);
    expect(s.planCalls.map(([id]) => id)).toEqual(["alpha", "gamma"]);
  });
});

describe("describePlan", () => {
  it("puts the path, the warnings and the diff in one text", () => {
    const text = describePlan(planOf("append", "x", { warnings: ["two files"] }));
    expect(text).toContain("/agent/AGENTS.md");
    expect(text).toContain("WARNING: two files");
    expect(text).toContain("@@ diff @@");
  });

  it("names the file a link leads to", () => {
    const text = describePlan(planOf("append", "x", { realPath: "/real/AGENTS.md" }));
    expect(text).toContain("written through to /real/AGENTS.md");
  });
});

describe("summarizeAgentsMd", () => {
  it("lists every group that has entries", () => {
    const text = summarizeAgentsMd({
      applied: ["a"],
      unchanged: ["b"],
      kept: ["c"],
      skipped: ["d"],
      refused: [{ id: "e", reason: "why" }],
      failed: [{ id: "f", reason: "boom" }],
    });
    expect(text).toBe(
      "written: a; already there: b; kept as they are: c; skipped: d; refused e: why; failed f: boom",
    );
  });

  it("drops the final period of a refused or failed reason", () => {
    const text = summarizeAgentsMd({
      applied: [],
      unchanged: [],
      kept: [],
      skipped: [],
      refused: [{ id: "e", reason: "the file is a link." }],
      failed: [{ id: "f", reason: "boom." }],
    });
    expect(text).toBe("refused e: the file is a link; failed f: boom");
    expect(`${text}.`).not.toContain("..");
  });

  it("says so when nothing was chosen", () => {
    expect(
      summarizeAgentsMd({
        applied: [],
        unchanged: [],
        kept: [],
        skipped: [],
        refused: [],
        failed: [],
      }),
    ).toBe("no rules chosen");
  });
});

describe("runAgentsMd with the environment block", () => {
  it("lists the environment block first only when it can be planned", async () => {
    const withEnv = setup({ env: [] });
    await runAgentsMd(withEnv.ui, withEnv.deps, true);
    expect(withEnv.pickTemplates.mock.calls[0]?.[0].map((i: { id: string }) => i.id)).toEqual([
      ENV_BLOCK_ID,
      "alpha",
      "beta",
      "gamma",
    ]);
    const without = setup({});
    expect(agentsMdItems(without.deps).map((i) => i.id)).toEqual(["alpha", "beta", "gamma"]);
  });

  it("plans the environment block for the chosen target and writes it after a confirmation", async () => {
    const plan = planOf("append", "env-v1");
    const s = setup({ ids: [ENV_BLOCK_ID, "alpha"], target: "project", env: [plan, plan] });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(result).toMatchObject({ applied: [ENV_BLOCK_ID], unchanged: ["alpha"] });
    expect(s.asked).toEqual([`append:${ENV_BLOCK_ID}`]);
    expect(s.planCalls).toEqual([
      [ENV_BLOCK_ID, "project"],
      [ENV_BLOCK_ID, "project"],
      ["alpha", "project"],
    ]);
    expect(s.applied.map((p) => p.next)).toEqual(["env-v1"]);
  });

  it("keeps an environment block that differs unless the user replaces it", async () => {
    const s = setup({ ids: [ENV_BLOCK_ID], target: "global", env: [planOf("replace")] });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(result).toMatchObject({ kept: [ENV_BLOCK_ID], applied: [] });
    expect(s.applied).toEqual([]);
  });

  it("does not write when the observed facts changed after the diff was shown", async () => {
    const s = setup({
      ids: [ENV_BLOCK_ID],
      target: "global",
      env: [planOf("append", "first"), planOf("append", "second")],
    });
    const result = await runAgentsMd(s.ui, s.deps, true);
    expect(result).toMatchObject({ applied: [] });
    if (result !== "cancelled") expect(result.failed[0]?.reason).toContain("changed after");
    expect(s.applied).toEqual([]);
  });

  it("describes the environment block without claiming the line endings", () => {
    expect(ENV_BLOCK_ITEM.description).toContain("line endings are given when a file is touched");
  });
});
