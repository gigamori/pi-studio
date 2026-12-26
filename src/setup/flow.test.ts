import { describe, expect, it, vi } from "vitest";
import type { InstallPlan } from "../env-skill/install.ts";
import type { AgentsMdTarget } from "./agents-md.ts";
import type { ChildModelsUi, ModelPick } from "./child-models.ts";
import type { OrchestratorResult } from "./orchestrator.ts";
import {
  NO_MODELS_MESSAGE,
  NO_REVIEW_MODELS_MESSAGE,
  runSetup,
  type AgentsMdStage,
  type ChildModelsStage,
  type OrchestratorStage,
  type ReviewModelStage,
  type SetupHost,
  type SetupUi,
} from "./flow.ts";
import type { SettingReader } from "./plan.ts";
import type { GuardLevel, SettingValue } from "./presets.ts";
import type { ReviewModelMode } from "./review-model.ts";

interface Fakes {
  ui: SetupUi;
  host: SetupHost;
  writes: [string, SettingValue | undefined][];
  confirmed: string[];
  infos: string[];
  errors: string[];
  reload: ReturnType<typeof vi.fn>;
  pickConvenience: ReturnType<typeof vi.fn>;
}

function fakes(options: {
  guard?: GuardLevel;
  convenience?: boolean;
  approve?: boolean;
  user?: Record<string, unknown>;
  defaults?: Record<string, unknown>;
  overrides?: Record<string, unknown[]>;
  failOn?: string;
  reloadFails?: boolean;
}): Fakes {
  const writes: [string, SettingValue | undefined][] = [];
  const confirmed: string[] = [];
  const infos: string[] = [];
  const errors: string[] = [];
  const reload = vi.fn(async () => {
    if (options.reloadFails) throw new Error("blocked");
  });
  const pickConvenience = vi.fn(async () => options.convenience);
  const read: SettingReader = (key) => ({
    userValue: options.user?.[key],
    defaultValue: options.defaults?.[key] ?? false,
    overrideValues: options.overrides?.[key] ?? [],
  });
  return {
    ui: {
      pickGuard: async () => options.guard,
      pickConvenience,
      confirm: async (detail) => {
        confirmed.push(detail);
        return options.approve ?? true;
      },
      info: (message) => infos.push(message),
      error: (message) => errors.push(message),
    },
    host: {
      read,
      write: async (key, value) => {
        if (key === options.failOn) throw new Error("rejected");
        writes.push([key, value]);
      },
      reload,
    },
    writes,
    confirmed,
    infos,
    errors,
    reload,
    pickConvenience,
  };
}

describe("runSetup", () => {
  it("does nothing when the guard question is dismissed", async () => {
    const f = fakes({});
    expect(await runSetup(f.ui, f.host)).toBe("cancelled");
    expect(f.writes).toEqual([]);
    expect(f.reload).not.toHaveBeenCalled();
  });

  it("does nothing when the convenience question is dismissed", async () => {
    const f = fakes({ guard: "recommended" });
    expect(await runSetup(f.ui, f.host)).toBe("cancelled");
    expect(f.confirmed).toEqual([]);
    expect(f.writes).toEqual([]);
  });

  it("does not ask about convenience at the pi level", async () => {
    const f = fakes({ guard: "pi", user: { "permissionGate.enabled": true } });
    expect(await runSetup(f.ui, f.host)).toBe("applied");
    expect(f.pickConvenience).not.toHaveBeenCalled();
  });

  it("removes a guard that is on when the pi level is chosen", async () => {
    const f = fakes({ guard: "pi", user: { "permissionGate.enabled": true } });
    await runSetup(f.ui, f.host);
    expect(f.writes).toEqual([["permissionGate.enabled", undefined]]);
  });

  it("writes the recommended guards and removes shell review", async () => {
    const f = fakes({
      guard: "recommended",
      convenience: false,
      user: { "workspaceSandbox.shellReview": true },
    });
    expect(await runSetup(f.ui, f.host)).toBe("applied");
    expect(f.writes).toEqual([
      ["workspaceSandbox.enabled", true],
      ["protectedPaths.enabled", true],
      ["permissionGate.enabled", true],
      ["shellTimeout.enabled", true],
      ["workspaceSandbox.shellReview", undefined],
    ]);
    expect(f.reload).toHaveBeenCalledTimes(1);
    expect(f.infos.at(-1)).toContain("Applied 5 setting(s)");
  });

  it("shows the plan and the notes before writing anything", async () => {
    const f = fakes({ guard: "strict", convenience: true, approve: false });
    expect(await runSetup(f.ui, f.host)).toBe("cancelled");
    expect(f.confirmed).toHaveLength(1);
    expect(f.confirmed[0]).toContain("pi.workspaceSandbox.shellReview: false -> true");
    expect(f.confirmed[0]).toContain("not registered");
    expect(f.confirmed[0]).toContain("skillFork");
    expect(f.writes).toEqual([]);
    expect(f.reload).not.toHaveBeenCalled();
  });

  it("reports nothing to do when the settings already match", async () => {
    const f = fakes({ guard: "pi" });
    expect(await runSetup(f.ui, f.host)).toBe("nothing");
    expect(f.confirmed).toEqual([]);
    expect(f.infos).toEqual(["Your user settings already match this choice."]);
    expect(f.reload).not.toHaveBeenCalled();
  });

  it("names the workspace override when only an override differs", async () => {
    const f = fakes({
      guard: "pi",
      overrides: { "permissionGate.enabled": [true] },
    });
    expect(await runSetup(f.ui, f.host)).toBe("nothing");
    expect(f.infos[0]).toContain("pi.permissionGate.enabled");
  });

  it("stops at the first failed write and tells how many were written", async () => {
    const f = fakes({
      guard: "recommended",
      convenience: false,
      failOn: "permissionGate.enabled",
    });
    expect(await runSetup(f.ui, f.host)).toBe("failed");
    expect(f.writes.map(([key]) => key)).toEqual([
      "workspaceSandbox.enabled",
      "protectedPaths.enabled",
    ]);
    expect(f.errors[0]).toContain("pi.permissionGate.enabled");
    expect(f.errors[0]).toContain("2 of 4");
    expect(f.reload).not.toHaveBeenCalled();
  });

  it("reports a failed reload after the settings were written", async () => {
    const f = fakes({ guard: "recommended", convenience: false, reloadFails: true });
    expect(await runSetup(f.ui, f.host)).toBe("failed");
    expect(f.writes).toHaveLength(4);
    expect(f.errors[0]).toContain("reload failed");
  });

  it("is a no-op when run again after applying", async () => {
    const first = fakes({ guard: "recommended", convenience: true });
    await runSetup(first.ui, first.host);
    const user = Object.fromEntries(first.writes.filter(([, v]) => v !== undefined));
    const second = fakes({
      guard: "recommended",
      convenience: true,
      user,
      defaults: { "subagent.depthLimit": 2 },
    });
    expect(await runSetup(second.ui, second.host)).toBe("nothing");
  });
});

function agentsStage(options: {
  ids?: string[];
  action?: InstallPlan["action"];
  applyFails?: boolean;
}): { stage: AgentsMdStage; applied: InstallPlan[] } {
  const applied: InstallPlan[] = [];
  const action = options.action ?? "append";
  const plan: InstallPlan = {
    targetPath: "/agent/AGENTS.md",
    created: false,
    action,
    warnings: [],
    diff: "@@",
    next: action === "append" ? "text" : undefined,
  };
  return {
    applied,
    stage: {
      projectAvailable: true,
      ui: {
        pickTemplates: async () => options.ids,
        pickTarget: async (): Promise<AgentsMdTarget> => "global",
        confirmAppend: async () => true,
        confirmReplace: async () => false,
      },
      deps: {
        templates: [{ id: "alpha", description: "alpha", lines: ["## alpha"] }],
        plan: async () => plan,
        apply: (p) => {
          if (options.applyFails) throw new Error("disk full");
          applied.push(p);
        },
        digest: (p) => p.next ?? "",
      },
    },
  };
}

function childStage(options: {
  placed?: boolean;
  mode?: "keep" | "one" | "each";
  pick?: ModelPick | "none" | undefined;
}): { stage: ChildModelsStage; pickMode: ReturnType<typeof vi.fn> } {
  const pickMode = vi.fn(async () => options.mode);
  const ui: ChildModelsUi = {
    pickMode,
    pickModel: async () => options.pick,
    pickThinking: async () => "low",
  };
  return { stage: { ui, isOrchestratorPlaced: () => options.placed ?? true }, pickMode };
}

const CHILD_MODEL: ModelPick = {
  provider: "p",
  modelId: "m",
  thinkingLevels: ["off", "low", "medium", "high"],
};

describe("runSetup with the child session models stage", () => {
  it("writes the nine child model settings in the same plan as the others", async () => {
    const f = fakes({ guard: "recommended", convenience: true });
    const c = childStage({ mode: "one", pick: CHILD_MODEL });
    expect(await runSetup(f.ui, f.host, { childModels: c.stage })).toBe("applied");
    expect(f.confirmed).toHaveLength(1);
    expect(f.confirmed[0]).toContain('pi.childSession.model.proModel: false -> "m"');
    const keys = f.writes.map(([key]) => key);
    expect(keys).toContain("childSession.model.basicProvider");
    expect(keys).toContain("childSession.model.ultraThinking");
    expect(f.writes.find(([k]) => k === "childSession.model.ultraThinking")?.[1]).toBe("high");
  });

  it("does not ask when the orchestrator skill is not placed", async () => {
    const f = fakes({ guard: "recommended", convenience: true });
    const c = childStage({ placed: false, mode: "one", pick: CHILD_MODEL });
    await runSetup(f.ui, f.host, { childModels: c.stage });
    expect(c.pickMode).not.toHaveBeenCalled();
  });

  it("does not ask when the convenience features are not selected", async () => {
    const f = fakes({ guard: "recommended", convenience: false });
    const c = childStage({ mode: "one", pick: CHILD_MODEL });
    await runSetup(f.ui, f.host, { childModels: c.stage });
    expect(c.pickMode).not.toHaveBeenCalled();
  });

  it("does not ask at the pi level", async () => {
    const f = fakes({ guard: "pi" });
    const c = childStage({ mode: "one", pick: CHILD_MODEL });
    await runSetup(f.ui, f.host, { childModels: c.stage });
    expect(c.pickMode).not.toHaveBeenCalled();
  });

  it("writes no child model setting when the current ones are kept", async () => {
    const user = Object.fromEntries(
      ["basic", "pro", "ultra"].flatMap((level) => [
        [`childSession.model.${level}Provider`, "p"],
        [`childSession.model.${level}Model`, "m"],
        [`childSession.model.${level}Thinking`, "low"],
      ]),
    );
    const f = fakes({ guard: "recommended", convenience: true, user });
    const c = childStage({ mode: "keep" });
    await runSetup(f.ui, f.host, { childModels: c.stage });
    expect(f.writes.some(([key]) => key.startsWith("childSession."))).toBe(false);
  });

  it("changes nothing and points to the sign-in when no model is available", async () => {
    const f = fakes({ guard: "recommended", convenience: true });
    const c = childStage({ mode: "one", pick: "none" });
    expect(await runSetup(f.ui, f.host, { childModels: c.stage })).toBe("cancelled");
    expect(f.errors).toEqual([NO_MODELS_MESSAGE]);
    expect(NO_MODELS_MESSAGE).toContain("/auth");
    expect(f.confirmed).toEqual([]);
    expect(f.writes).toEqual([]);
  });

  it("changes nothing when the required question is dismissed", async () => {
    const f = fakes({ guard: "recommended", convenience: true });
    const c = childStage({});
    expect(await runSetup(f.ui, f.host, { childModels: c.stage })).toBe("cancelled");
    expect(f.writes).toEqual([]);
    expect(f.confirmed).toEqual([]);
  });
});

function reviewStage(options: {
  mode?: ReviewModelMode;
  pick?: ModelPick | "none";
  recommended?: boolean;
}): { stage: ReviewModelStage; pickMode: ReturnType<typeof vi.fn> } {
  const pickMode = vi.fn(async () => options.mode);
  return {
    stage: {
      ui: { pickMode, pickModel: async () => options.pick },
      recommendedAvailable: async () => options.recommended ?? false,
    },
    pickMode,
  };
}

describe("runSetup with the review model stage", () => {
  it("writes the recommended review model in the same plan as the strict guards", async () => {
    const f = fakes({ guard: "strict", convenience: false, defaults: {} });
    const r = reviewStage({ mode: "recommended", recommended: true });
    expect(await runSetup(f.ui, f.host, { reviewModel: r.stage })).toBe("applied");
    expect(f.confirmed).toHaveLength(1);
    expect(f.confirmed[0]).toContain("Shell Review uses google / gemini-3.5-flash.");
    expect(f.writes).toContainEqual(["workspaceSandbox.shellReviewProvider", "google"]);
    expect(f.writes).toContainEqual(["workspaceSandbox.shellReviewModel", "gemini-3.5-flash"]);
    expect(f.writes).toContainEqual(["workspaceSandbox.shellReview", true]);
    expect(f.writes.some(([key]) => key === "workspaceSandbox.shellReviewEngine")).toBe(false);
  });

  it("removes the review model settings for the session's model", async () => {
    const f = fakes({
      guard: "strict",
      convenience: false,
      user: {
        "workspaceSandbox.shellReviewProvider": "p",
        "workspaceSandbox.shellReviewModel": "m",
      },
    });
    const r = reviewStage({ mode: "session" });
    await runSetup(f.ui, f.host, { reviewModel: r.stage });
    expect(f.writes).toContainEqual(["workspaceSandbox.shellReviewProvider", undefined]);
    expect(f.writes).toContainEqual(["workspaceSandbox.shellReviewModel", undefined]);
    expect(f.confirmed[0]).toContain("session's model");
  });

  it("does not ask below the strict level", async () => {
    for (const guard of ["pi", "recommended"] as const) {
      const f = fakes({ guard, convenience: false });
      const r = reviewStage({ mode: "recommended", recommended: true });
      await runSetup(f.ui, f.host, { reviewModel: r.stage });
      expect(r.pickMode).not.toHaveBeenCalled();
      expect(f.writes.some(([key]) => key.startsWith("workspaceSandbox.shellReviewP"))).toBe(false);
    }
  });

  it("changes nothing when the question is dismissed", async () => {
    const f = fakes({ guard: "strict", convenience: false });
    const r = reviewStage({});
    expect(await runSetup(f.ui, f.host, { reviewModel: r.stage })).toBe("cancelled");
    expect(f.confirmed).toEqual([]);
    expect(f.writes).toEqual([]);
  });

  it("changes nothing and points to the sign-in when no model is available", async () => {
    const f = fakes({ guard: "strict", convenience: false });
    const r = reviewStage({ mode: "pick", pick: "none" });
    expect(await runSetup(f.ui, f.host, { reviewModel: r.stage })).toBe("cancelled");
    expect(f.errors).toEqual([NO_REVIEW_MODELS_MESSAGE]);
    expect(NO_REVIEW_MODELS_MESSAGE).toContain("/auth");
    expect(f.writes).toEqual([]);
  });
});

function orchestratorStage(
  status: OrchestratorResult["status"],
  onRun?: () => void,
): { stage: OrchestratorStage; run: ReturnType<typeof vi.fn> } {
  const run = vi.fn(async (): Promise<OrchestratorResult> => {
    onRun?.();
    return { status, message: `orchestrator ${status}` };
  });
  return { stage: { run }, run };
}

describe("runSetup with the orchestrator stage", () => {
  it("reloads when only the orchestrator skill was placed", async () => {
    const f = fakes({ guard: "pi" });
    const o = orchestratorStage("placed");
    expect(await runSetup(f.ui, f.host, { orchestrator: o.stage })).toBe("applied");
    expect(f.reload).toHaveBeenCalledTimes(1);
    expect(f.infos.at(-1)).toContain(
      "Applied 0 setting(s) and the orchestrator skill and reloaded",
    );
  });

  it("runs before the settings so the child model stage sees the placed skill", async () => {
    let placed = false;
    const f = fakes({ guard: "recommended", convenience: true });
    const o = orchestratorStage("placed", () => {
      placed = true;
    });
    const c = childStage({ mode: "one", pick: CHILD_MODEL });
    const stage: ChildModelsStage = { ui: c.stage.ui, isOrchestratorPlaced: () => placed };
    await runSetup(f.ui, f.host, { orchestrator: o.stage, childModels: stage });
    expect(c.pickMode).toHaveBeenCalledTimes(1);
    expect(f.writes.some(([key]) => key === "childSession.model.proModel")).toBe(true);
  });

  it("does not ask for child models when no skill was placed", async () => {
    let placed = false;
    const f = fakes({ guard: "recommended", convenience: true });
    const o = orchestratorStage("declined");
    const c = childStage({ mode: "one", pick: CHILD_MODEL });
    const stage: ChildModelsStage = { ui: c.stage.ui, isOrchestratorPlaced: () => placed };
    await runSetup(f.ui, f.host, { orchestrator: o.stage, childModels: stage });
    expect(placed).toBe(false);
    expect(c.pickMode).not.toHaveBeenCalled();
  });

  it("tells the user to reload when the skill was placed and the settings were dismissed", async () => {
    const f = fakes({});
    const o = orchestratorStage("placed");
    expect(await runSetup(f.ui, f.host, { orchestrator: o.stage })).toBe("cancelled");
    expect(f.infos.some((m) => m.includes("Reload Extensions & Settings"))).toBe(true);
    expect(f.reload).not.toHaveBeenCalled();
  });

  it("shows a failure as an error and still runs the other stages", async () => {
    const f = fakes({ guard: "recommended", convenience: false });
    const o = orchestratorStage("failed");
    expect(await runSetup(f.ui, f.host, { orchestrator: o.stage })).toBe("failed");
    expect(f.errors).toContain("orchestrator failed");
    expect(f.writes).toHaveLength(4);
    expect(f.reload).toHaveBeenCalledTimes(1);
  });

  it("reports nothing for a link, a decline or an up-to-date skill", async () => {
    for (const status of ["linked", "declined", "up-to-date"] as const) {
      const f = fakes({ guard: "pi" });
      const o = orchestratorStage(status);
      expect(await runSetup(f.ui, f.host, { orchestrator: o.stage })).toBe("nothing");
      expect(f.infos).toContain(`orchestrator ${status}`);
      expect(f.reload).not.toHaveBeenCalled();
    }
  });
});

describe("runSetup with the AGENTS.md stage", () => {
  it("reloads once when only an AGENTS.md block was written", async () => {
    const f = fakes({ guard: "pi" });
    const a = agentsStage({ ids: ["alpha"] });
    expect(await runSetup(f.ui, f.host, { agentsMd: a.stage })).toBe("applied");
    expect(a.applied).toHaveLength(1);
    expect(f.reload).toHaveBeenCalledTimes(1);
    expect(f.infos.at(-1)).toContain("Applied 0 setting(s) and 1 AGENTS.md block(s) and reloaded");
  });

  it("reloads once for settings and a block together", async () => {
    const f = fakes({ guard: "recommended", convenience: false });
    const a = agentsStage({ ids: ["alpha"] });
    expect(await runSetup(f.ui, f.host, { agentsMd: a.stage })).toBe("applied");
    expect(f.reload).toHaveBeenCalledTimes(1);
    expect(f.infos.at(-1)).toContain("Applied 4 setting(s) and 1 AGENTS.md block(s)");
  });

  it("treats a dismissed AGENTS.md question as a skip and still reloads for the settings", async () => {
    const f = fakes({ guard: "recommended", convenience: false });
    const a = agentsStage({});
    expect(await runSetup(f.ui, f.host, { agentsMd: a.stage })).toBe("applied");
    expect(a.applied).toEqual([]);
    expect(f.reload).toHaveBeenCalledTimes(1);
  });

  it("does not run the AGENTS.md stage when the settings question is dismissed", async () => {
    const f = fakes({});
    const a = agentsStage({ ids: ["alpha"] });
    expect(await runSetup(f.ui, f.host, { agentsMd: a.stage })).toBe("cancelled");
    expect(a.applied).toEqual([]);
  });

  it("reports nothing when neither stage changed anything", async () => {
    const f = fakes({ guard: "pi" });
    const a = agentsStage({ ids: ["alpha"], action: "none" });
    expect(await runSetup(f.ui, f.host, { agentsMd: a.stage })).toBe("nothing");
    expect(f.reload).not.toHaveBeenCalled();
  });

  it("reports a failed block write, and still reloads for the settings already written", async () => {
    const f = fakes({ guard: "recommended", convenience: false });
    const a = agentsStage({ ids: ["alpha"], applyFails: true });
    expect(await runSetup(f.ui, f.host, { agentsMd: a.stage })).toBe("failed");
    expect(f.reload).toHaveBeenCalledTimes(1);
    expect(f.infos.some((m) => m.includes("failed alpha: disk full"))).toBe(true);
  });

  it("reports failed without a reload when only a block write failed", async () => {
    const f = fakes({ guard: "pi" });
    const a = agentsStage({ ids: ["alpha"], applyFails: true });
    expect(await runSetup(f.ui, f.host, { agentsMd: a.stage })).toBe("failed");
    expect(f.reload).not.toHaveBeenCalled();
  });
});

describe("runSetup with the settings diff", () => {
  it("opens the diff of the writes before the confirmation", async () => {
    const f = fakes({ guard: "recommended", convenience: false, approve: false });
    const order: string[] = [];
    const shown: { before: string; after: string }[] = [];
    const ui = {
      ...f.ui,
      showSettingsDiff: async (texts: { before: string; after: string }) => {
        order.push("diff");
        shown.push(texts);
      },
      confirm: async () => {
        order.push("confirm");
        return false;
      },
    };
    expect(await runSetup(ui, f.host)).toBe("cancelled");
    expect(order).toEqual(["diff", "confirm"]);
    expect(JSON.parse(shown[0]?.after ?? "{}")).toMatchObject({
      "pi.workspaceSandbox.enabled": true,
      "pi.permissionGate.enabled": true,
    });
    expect(JSON.parse(shown[0]?.before ?? "")).toEqual({});
  });

  it("still asks for the confirmation when the diff cannot be opened", async () => {
    const f = fakes({ guard: "recommended", convenience: false });
    const ui = {
      ...f.ui,
      showSettingsDiff: async () => {
        throw new Error("no editor");
      },
    };
    expect(await runSetup(ui, f.host)).toBe("applied");
    expect(f.errors).toEqual(["Could not open the diff of the settings: no editor"]);
    expect(f.confirmed).toHaveLength(1);
  });

  it("opens no diff when the settings already match", async () => {
    const f = fakes({ guard: "pi" });
    let opened = false;
    const ui = {
      ...f.ui,
      showSettingsDiff: async () => {
        opened = true;
      },
    };
    expect(await runSetup(ui, f.host)).toBe("nothing");
    expect(opened).toBe(false);
  });
});
