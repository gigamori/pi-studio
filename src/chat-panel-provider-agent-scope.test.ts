import { ChildServicesCache } from "@gigamori/pi-child-session-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

let trusted = false;
vi.mock("./project-trust.ts", () => ({
  getProjectTrust: (_cwd: string) => trusted,
}));

let discoverAgentsCalls: Array<{ cwd: string; scope: string }> = [];
let subagentToolCalls: Array<{ options: any; depth: any; servicesCache: any; catalogEnv: any }> =
  [];
let executionProfileInputs: unknown[] = [];
let parsedExecutionProfiles: unknown = { profiles: {}, errors: [] };
vi.mock("@gigamori/pi-subagent", () => ({
  createDelegationContractTool: (contract: any, scope: string) => ({
    name: "delegation_contract",
    contract,
    scope,
  }),
  createSubagentTool: (options: any, depth: any, servicesCache: any, catalogEnv: any) => {
    subagentToolCalls.push({ options, depth, servicesCache, catalogEnv });
    return { __tag: "subagentTool" };
  },
  discoverAgents: (cwd: string, scope: string) => {
    discoverAgentsCalls.push({ cwd, scope });
    return { agents: [] };
  },
}));
vi.mock("@gigamori/pi-child-session-core", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  parseExecutionProfiles: (value: unknown) => {
    executionProfileInputs.push(value);
    return parsedExecutionProfiles;
  },
  readNearestPackageName: () => undefined,
}));

const sandboxOptionsSeen = vi.hoisted(() => [] as any[]);
vi.mock("./extensions/workspace-sandbox.ts", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  return {
    ...actual,
    createWorkspaceSandboxExtension: (options: unknown) => {
      sandboxOptionsSeen.push(options);
      return actual.createWorkspaceSandboxExtension(options);
    },
  };
});

let subagentEnabledForBuild = true;
const subagentSettings: Record<string, unknown> = {};
vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: (scope?: string) => {
      if (scope === "pi") {
        return {
          get: (key: string) =>
            key === "subagent.enabled" ? subagentEnabledForBuild : subagentSettings[key],
        };
      }
      return { get: (key: string) => subagentSettings[key] };
    },
    workspaceFolders: [],
  },
  Uri: {
    file: (p: string) => ({ fsPath: p }),
    joinPath: (...parts: Array<{ fsPath?: string } | string>) => ({
      fsPath: parts.map((p) => (typeof p === "string" ? p : (p.fsPath ?? ""))).join("/"),
    }),
  },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: {},
  SettingsManager: { create: () => ({}) },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: async () => ({}),
  getAgentDir: () => "",
  collectEntriesForBranchSummary: () => [],
  generateBranchSummary: async () => ({}),
}));
vi.mock("@gigamori/pi-todolist", () => ({
  buildTodolistProgress: () => ({}),
  getTodolistState: () => undefined,
  restoreActiveTodolist: () => {},
  setTodolistStateChangeCallback: () => {},
  cleanupTodolistSession: () => {},
}));

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

function makeContext(): any {
  return {
    workspaceState: { get: (_k: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_k: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(): any {
  const p = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  p.sessionCwd = "/workspace";
  return p;
}

describe("buildCommandCatalog agent scope (C6)", () => {
  it("requests both-scope agents when the workspace is trusted", () => {
    trusted = true;
    discoverAgentsCalls = [];
    const provider = makeProvider();
    (provider as any).buildCommandCatalog();
    expect(discoverAgentsCalls).toHaveLength(1);
    expect(discoverAgentsCalls[0]!.scope).toBe("both");
  });

  it("requests user-only scope when the workspace is untrusted", () => {
    trusted = false;
    discoverAgentsCalls = [];
    const provider = makeProvider();
    (provider as any).buildCommandCatalog();
    expect(discoverAgentsCalls).toHaveLength(1);
    expect(discoverAgentsCalls[0]!.scope).toBe("user");
  });
});

describe("handleSubmitRich agent rewrite (C7)", () => {
  it("applies agent rewrite before skill rewrite, in that order", async () => {
    const provider = makeProvider();
    const order: string[] = [];
    vi.spyOn(provider as any, "rewriteAgentSlashCommand").mockImplementation((t: any) => {
      order.push("agent");
      return t;
    });
    vi.spyOn(provider as any, "rewriteSkillSlashCommand").mockImplementation((t: any) => {
      order.push("skill");
      return t;
    });
    const prompt = vi.fn().mockResolvedValue(undefined);
    const session = { sessionId: "session-x", prompt };
    Object.defineProperty(provider, "session", { configurable: true, get: () => session });
    vi.spyOn(provider as any, "originSession").mockReturnValue(session);

    await provider.handleSubmitRich({
      kind: "submit_rich",
      text: "/subagent scout do it",
      origin: "surface-x",
    });

    expect(order).toEqual(["agent", "skill"]);
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});

describe("independent delegation contract registration", () => {
  it("registers observation when the subagent execution tool is disabled", async () => {
    subagentEnabledForBuild = false;
    parsedExecutionProfiles = { profiles: {}, errors: [] };
    const provider = makeProvider();
    provider.subagentTool = provider.buildSubagentTool("/path/to/workspace", true);
    expect(provider.subagentTool).toBeUndefined();
    const create = vi
      .spyOn(provider.webTools, "createSession")
      .mockImplementation(async (options: any) => options);
    const result = await provider.createSessionFromServices({ services: {}, sessionManager: {} });
    expect(result.customTools.map((tool: any) => tool.name)).toEqual(["delegation_contract"]);
    expect(result.customTools[0].scope).toBe("both");
    const observed = result.customTools[0].contract.observe({ cwd: "/path/to/workspace" });
    expect(observed).toMatchObject({
      routes: {
        native: {
          state: "unavailable",
          reason: "pi.subagent.enabled is off; the subagent tool is not registered.",
        },
      },
    });
    expect(observed).not.toHaveProperty("state");
    expect(observed.routes).not.toHaveProperty("cli");
    create.mockRestore();
  });
});

describe("buildSubagentTool catalogEnv wiring (S1/decision3/decision4)", () => {
  beforeEach(() => {
    subagentEnabledForBuild = true;
    subagentToolCalls = [];
    executionProfileInputs = [];
    Object.keys(subagentSettings).forEach((k) => delete subagentSettings[k]);
    parsedExecutionProfiles = { profiles: {}, errors: [] };
  });

  it("V1-1: passes { cwd, isProjectTrusted } reflecting the given args as the 4th arg", () => {
    const provider = makeProvider();
    const tool = (provider as any).buildSubagentTool("/some/cwd", true);

    expect(subagentToolCalls).toHaveLength(1);
    const call = subagentToolCalls[0]!;
    expect(call.catalogEnv.cwd).toBe("/some/cwd");
    expect(call.catalogEnv.isProjectTrusted()).toBe(true);
    expect(tool).toEqual({ __tag: "subagentTool" });

    subagentToolCalls = [];
    (provider as any).buildSubagentTool("/some/cwd", false);
    expect(subagentToolCalls[0]!.catalogEnv.isProjectTrusted()).toBe(false);
  });

  it("V1-2: passes the provider's one services cache, emptied at each build, and agentScope: 'both'", () => {
    const provider = makeProvider();
    (provider as any).buildSubagentTool("/some/cwd", true);

    expect(subagentToolCalls).toHaveLength(1);
    const call = subagentToolCalls[0]!;
    expect(call.depth).toBe(0);
    expect(call.servicesCache).toBeInstanceOf(ChildServicesCache);
    expect(call.options.agentScope).toBe("both");

    call.servicesCache.set("bundle of the previous build", {
      modelRuntime: { dispose: async () => {} },
    });
    (provider as any).buildSubagentTool("/some/cwd", true);
    expect(subagentToolCalls[1]!.servicesCache).toBe(call.servicesCache);
    expect(call.servicesCache.size).toBe(0);
  });

  it("V1-3: returns undefined and does not call createSubagentTool when subagent.enabled is false (regression)", () => {
    subagentEnabledForBuild = false;
    const provider = makeProvider();
    const tool = (provider as any).buildSubagentTool("/some/cwd", true);

    expect(subagentToolCalls).toHaveLength(0);
    expect(tool).toBeUndefined();
  });

  it("hands the subagent's child extensions the provider's binding registry, so a child finds its parent there", async () => {
    const provider = makeProvider();
    (provider as any).buildSubagentTool("/some/cwd", true);
    const { entries } = await subagentToolCalls[0]!.options.childExtensionsProvider();
    const row = entries.find((entry: any) => entry.id === "local:worktree-binding");
    expect(row?.mandatory).toBe(true);
    const handlers = new Map<string, (event: any, ctx: any) => any>();
    row.factory.factory({ on: (name: string, handler: any) => handlers.set(name, handler) });
    (provider as any).worktreeBindings.register(
      "parent-1",
      () => ({
        kind: "stopped",
        root: "/path/to/bound-worktree",
        commonDir: "/path/to/main/.git",
        cause: "root-missing",
      }),
      {},
    );
    const childSession = {
      getSessionId: () => "child-1",
      getSessionFile: () => "/path/to/child.jsonl",
      getEntries: () => [
        { type: "custom", customType: "session-lineage", data: { parentSessionId: "parent-1" } },
      ],
    };
    const verdict = handlers.get("tool_call")!(
      { toolCallId: "t1", toolName: "bash", input: { command: "echo hi" } },
      { sessionManager: childSession, cwd: "/workspace", hasUI: false },
    );
    expect(verdict?.block).toBe(true);
    expect(verdict?.reason).toContain("/path/to/bound-worktree");
    expect(verdict?.reason).not.toContain("parent session's worktree binding");
    expect((provider as any).worktreeBindings.lookup("child-1")?.kind).toBe("stopped");
  });

  it("hands the subagent's child table the provider's access rules reader", async () => {
    subagentSettings["workspaceSandbox.enabled"] = true;
    sandboxOptionsSeen.length = 0;
    const provider = makeProvider();
    (provider as any).buildSubagentTool("/some/cwd", true);
    const { entries } = await subagentToolCalls[0]!.options.childExtensionsProvider();

    expect(entries.some((entry: any) => entry.id === "local:workspace-sandbox")).toBe(true);
    expect(sandboxOptionsSeen.length).toBeGreaterThan(0);
    for (const options of sandboxOptionsSeen) {
      expect(options.accessRules).toBe((provider as any).accessRules.effectiveRoots);
    }
  });

  it("passes the normalized configured profiles to the subagent tool", () => {
    subagentSettings["childSession.model.ultraProvider"] = "test";
    subagentSettings["childSession.model.ultraModel"] = "reviewer";
    subagentSettings["childSession.model.ultraThinking"] = "high";

    const expectedProfiles = {
      ultra: { candidates: [{ provider: "test", model: "reviewer", thinking: "high" }] },
    };
    const parsedObject = {
      ultra: { candidates: [{ provider: "test", model: "reviewer", thinking: "high" }] },
    };
    parsedExecutionProfiles = { profiles: parsedObject, errors: [] };

    const provider = makeProvider();
    (provider as any).buildSubagentTool("/some/cwd", true);

    expect(executionProfileInputs).toEqual([expectedProfiles]);
    expect(subagentToolCalls[0]!.options.executionProfiles).toEqual(parsedObject);
  });

  it("publishes the child profiles the subagent tool was built with until the next build", () => {
    const provider = makeProvider();
    parsedExecutionProfiles = { profiles: {}, errors: [] };
    (provider as any).buildSubagentTool("/some/cwd", true);
    const contract = subagentToolCalls[0]!.options.delegationContract;
    const env = {
      sessionId: "s",
      cwd: "/some/cwd",
      projectTrusted: true,
      registry: { getAvailable: () => [], find: () => undefined },
      isVirtual: () => false,
    };
    expect(contract.observe(env).settings.ultra.state).toBe("unset");

    subagentSettings["childSession.model.ultraProvider"] = "test";
    subagentSettings["childSession.model.ultraModel"] = "reviewer";
    parsedExecutionProfiles = {
      profiles: { ultra: { candidates: [{ provider: "test", model: "reviewer" }] } },
      errors: [],
    };
    expect(contract.observe(env).settings.ultra.state).toBe("unset");

    (provider as any).buildSubagentTool("/some/cwd", true);
    expect(contract.observe(env).settings.ultra.state).toBe("configured");
  });

  it("excludes levels with empty provider and model", () => {
    subagentSettings["childSession.model.ultraProvider"] = "test";
    subagentSettings["childSession.model.ultraModel"] = "reviewer";
    subagentSettings["childSession.model.ultraThinking"] = "high";

    const expectedProfiles = {
      ultra: { candidates: [{ provider: "test", model: "reviewer", thinking: "high" }] },
    };
    const parsedObject = {
      ultra: { candidates: [{ provider: "test", model: "reviewer", thinking: "high" }] },
    };
    parsedExecutionProfiles = { profiles: parsedObject, errors: [] };

    const provider = makeProvider();
    (provider as any).buildSubagentTool("/some/cwd", true);

    expect(executionProfileInputs).toEqual([expectedProfiles]);
  });

  it("reads the inherited entries at each call, so a plain /reload reaches the tool an open session holds", async () => {
    const provider = makeProvider();
    (provider as any).buildSubagentTool("/some/cwd", true);
    const options = subagentToolCalls[0]!.options;
    expect(options.childExtensions).toBeUndefined();

    (provider as any).inheritedChildEntries = [{ id: "@t/late", paths: ["/p/late/index.js"] }];
    const config = await options.childExtensionsProvider("/some/cwd");

    expect(config.defaultAll).toBe(true);
    expect(config.entries.map((e: { id: string }) => e.id)).toContain("@t/late");
  });

  it("returns undefined when half-set error occurs (provider set but model not)", () => {
    subagentSettings["childSession.model.ultraProvider"] = "test";
    subagentSettings["childSession.model.ultraModel"] = "";

    const provider = makeProvider();
    const tool = (provider as any).buildSubagentTool("/some/cwd", true);

    expect(tool).toBeUndefined();
    expect(subagentToolCalls).toHaveLength(0);
  });
});

describe("delegation reference across rebuilds", () => {
  const model = {
    id: "unique-v1",
    provider: "test",
    api: "test",
    name: "unique-v1",
    reasoning: true,
  };
  const env = {
    sessionId: "session-x",
    cwd: "/some/cwd",
    projectTrusted: true,
    thinkingLevel: "low",
    registry: {
      getAvailable: () => [model],
      find: (provider: string, id: string) =>
        provider === model.provider && id === model.id ? model : undefined,
    },
    isVirtual: () => false,
  };

  function buildWithContract() {
    const provider = makeProvider();
    provider.sessionTabRegistry = {
      sessionRegistry: {
        get: () => ({ session: { getCallableToolNames: () => ["subagent"] } }),
      },
    };
    provider.buildSubagentTool("/some/cwd", true);
    return { provider, contract: subagentToolCalls.at(-1)!.options.delegationContract };
  }

  beforeEach(() => {
    subagentEnabledForBuild = true;
    subagentToolCalls = [];
    executionProfileInputs = [];
    Object.keys(subagentSettings).forEach((k) => delete subagentSettings[k]);
    parsedExecutionProfiles = {
      profiles: {
        pro: { candidates: [{ provider: "test", model: "unique-v1", thinking: "high" }] },
      },
      errors: [],
    };
  });

  it("stays ready after the subagent tool is rebuilt, as a /reload does", () => {
    const { provider, contract } = buildWithContract();
    const resolution = contract.resolve(env, { effort: "pro" }, "pro");
    expect(resolution.state).toBe("resolved");
    expect(contract.check(env, resolution.resolutionRef).state).toBe("ready");
    const revision = contract.observe(env).revision;

    provider.buildSubagentTool("/some/cwd", true);
    provider.buildSubagentTool("/some/cwd", true);
    expect(contract.observe(env).revision).toBe(revision);
    const checked = contract.check(env, resolution.resolutionRef);
    expect(checked).toMatchObject({ state: "ready", binding: resolution.binding });
  });

  it("stays ready in a new provider built from the same settings, as a restart does", () => {
    const first = buildWithContract();
    const resolution = first.contract.resolve(env, { effort: "pro" }, "pro");
    expect(resolution.state).toBe("resolved");

    const second = buildWithContract();
    expect(second.contract).not.toBe(first.contract);
    expect(second.contract.check(env, resolution.resolutionRef)).toMatchObject({
      state: "ready",
      binding: resolution.binding,
    });
  });
});
