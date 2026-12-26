import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import "../vscode-platform.ts";
import { platform } from "../core/platform.ts";
import { registerClaudeAgentSdkHost } from "../claude-agent-sdk/source.ts";
import { buildCatalog, selectExtensions } from "@gigamori/pi-child-session-core";
import { collectDecisionRoles, DECISION_MODEL_TOOL_NAME } from "@gigamori/pi-decision-models";
import { createEventBus } from "@earendil-works/pi-coding-agent";

const toggles = new Map<string, unknown>();
vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: (key: string) => toggles.get(key) }),
    workspaceFolders: undefined,
  },
  window: {
    showInformationMessage: () => undefined,
    showErrorMessage: () => undefined,
    showWarningMessage: () => undefined,
    showSaveDialog: () => Promise.resolve(undefined),
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  },
  commands: { registerCommand: () => ({ dispose() {} }) },
  Uri: {
    joinPath: (...parts: Array<{ fsPath?: string } | string>) => ({
      fsPath: parts.map((p) => (typeof p === "string" ? p : (p.fsPath ?? ""))).join("/"),
    }),
    file: (p: string) => ({ fsPath: p }),
  },
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire() {}
    dispose() {}
  },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
}));
vi.mock("@gigamori/pi-todolist", () => ({ createTodolistExtension: () => () => {} }));
vi.mock("@gigamori/pi-role-mode", () => ({ createRoleModeExtension: () => () => {} }));
const skillForkOptionsSeen = vi.hoisted(() => [] as any[]);
vi.mock("@gigamori/pi-skill-fork", () => ({
  createSkillForkExtension: (options: unknown) => {
    skillForkOptionsSeen.push(options);
    return () => {};
  },
}));
const taskflowOptionsSeen = vi.hoisted(() => [] as any[]);
vi.mock("@gigamori/pi-taskflow", () => ({
  createTaskflowExtension: (options: unknown) => {
    taskflowOptionsSeen.push(options);
    return () => {};
  },
}));
const claudeAgentOptionsSeen = vi.hoisted(() => [] as any[]);
vi.mock("@gigamori/pi-claude-agent-sdk", () => ({
  createPiClaudeAgentExtension: (options: unknown) => {
    claudeAgentOptionsSeen.push(options);
    return (pi: { on?: (event: string, fn: unknown) => void }) =>
      pi?.on?.("before_agent_start", "sdk-own-handler");
  },
}));

const usageLimitResumeOptionsSeen = vi.hoisted(() => [] as any[]);
vi.mock("./usage-limit-resume/index.ts", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  return {
    ...actual,
    createUsageLimitResumeExtension: (options: unknown) => {
      usageLimitResumeOptionsSeen.push(options);
      return actual.createUsageLimitResumeExtension(options);
    },
  };
});

const workspaceSandboxOptionsSeen = vi.hoisted(() => [] as any[]);
vi.mock("./workspace-sandbox.ts", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  return {
    ...actual,
    createWorkspaceSandboxExtension: (options: unknown) => {
      workspaceSandboxOptionsSeen.push(options);
      return actual.createWorkspaceSandboxExtension(options);
    },
  };
});

vi.mock("../project-trust.ts", () => ({ getProjectTrust: () => "trusted" }));
const mcpHostsSeen = vi.hoisted(() => [] as any[]);
vi.mock("./mcp-host.ts", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  return {
    ...actual,
    createStudioMcpExtension: (host: unknown, options: unknown) => {
      mcpHostsSeen.push(host);
      return actual.createStudioMcpExtension(host, options);
    },
  };
});

const { createSharedHostPolicy } = await import("../core/shared-host-policy.ts");

const {
  awaitLlmWikiPreload,
  llmWikiBuildersOf,
  llmWikiSharedForm,
  preloadLlmWikiFactory,
  buildExtensionRegistrations,
  getBuiltinExtensionEntries,
  getBundledPackageIds,
  getChildExtensionEntries,
  getChildExtensionEntriesReader,
  getEnabledExtensionFactories,
  EXTENSION_TOGGLE_KEYS,
  snapshotExtensionToggles,
} = await import("./index.ts");

const vscodeModule = (await import("vscode")) as unknown as {
  workspace: { getConfiguration: () => unknown };
};

describe("snapshotExtensionToggles — reload diff correctness", () => {
  const KEYS_BAKED_INTO_THE_SANDBOX_FACTORY = [
    "workspaceSandbox.allowedPaths",
    "workspaceSandbox.shellReview",
    "shellPath",
  ];

  it("lists every config key baked into the workspace-sandbox factory", () => {
    for (const key of KEYS_BAKED_INTO_THE_SANDBOX_FACTORY) {
      expect(EXTENSION_TOGGLE_KEYS).toContain(key);
    }
  });

  const snapshotTwice = (values: string[][]) => {
    toggles.clear();
    let call = 0;
    const cfg = {
      get: (k: string) =>
        k === "workspaceSandbox.allowedPaths"
          ? values[Math.min(call++, values.length - 1)]
          : toggles.get(k),
    };
    const original = vscodeModule.workspace.getConfiguration;
    vscodeModule.workspace.getConfiguration = () => cfg;
    try {
      return [
        snapshotExtensionToggles()["workspaceSandbox.allowedPaths"],
        snapshotExtensionToggles()["workspaceSandbox.allowedPaths"],
        call,
      ] as const;
    } finally {
      vscodeModule.workspace.getConfiguration = original;
    }
  };

  it("an unchanged array-valued key does not report a change (would rebuild on every reload)", () => {
    const [a, b, reads] = snapshotTwice([
      ["C:\\a", "C:\\b"],
      ["C:\\a", "C:\\b"],
    ]);
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(a).toBe(b);
  });

  it("a changed array-valued key does report a change (narrowing allowedPaths must apply)", () => {
    const [a, b] = snapshotTwice([["C:\\a", "C:\\b"], ["C:\\a"]]);
    expect(a).not.toBe(b);
  });

  it("every EXTENSION_TOGGLE_KEYS entry is section-relative (never starts with 'pi.'", () => {
    for (const key of EXTENSION_TOGGLE_KEYS) {
      expect(
        key.startsWith("pi."),
        `${key} must stay section-relative — getConfiguration("pi").get() would double the prefix to "pi.pi.*" and silently break the reload diff`,
      ).toBe(false);
    }
  });

  it("snapshots the section-relative stop-grace value for reload diff", () => {
    toggles.clear();
    expect(EXTENSION_TOGGLE_KEYS).toContain("childSession.stopGraceSeconds");
    toggles.set("childSession.stopGraceSeconds", 30);
    const before = snapshotExtensionToggles()["childSession.stopGraceSeconds"];
    const unchanged = snapshotExtensionToggles()["childSession.stopGraceSeconds"];
    toggles.set("childSession.stopGraceSeconds", 2.5);
    const after = snapshotExtensionToggles()["childSession.stopGraceSeconds"];
    expect(before).toBe(30);
    expect(unchanged).toBe(before);
    expect(after).toBe(2.5);
  });

  it("snapshot reflects a set subagent model value under section-faithful VS Code semantics", () => {
    const key = "childSession.model.ultraModel";
    toggles.clear();
    toggles.set(key, "reviewer");
    const cfg = {
      get: (k: string) => (k === key ? toggles.get(k) : undefined),
    };
    const original = vscodeModule.workspace.getConfiguration;
    vscodeModule.workspace.getConfiguration = (section?: string) =>
      section === "pi" ? cfg : { get: (k: string) => toggles.get(k) };
    try {
      expect(snapshotExtensionToggles()[key]).toBe("reviewer");
    } finally {
      vscodeModule.workspace.getConfiguration = original;
    }
  });
});

describe("extension registration table (dou2 decisions 6/8/14)", () => {
  it("default toggles: childEntries = the default-on include rows, in table order", () => {
    toggles.clear();
    const { childEntries } = buildExtensionRegistrations({});
    expect(childEntries.map((e) => e.id)).toEqual([
      "local:worktree-binding",
      "local:shell-guard",
      "local:env-preamble",
      "local:model-prompts",
      "local:line-endings",
      "@gigamori/pi-tool-loop-guard",
      "@gigamori/pi-decision-models",
      "local:handoff",
    ]);
  });

  it("all include toggles on: childEntries = the old subagent-safe set + tools-yaml-dispatcher", () => {
    toggles.clear();
    for (const key of [
      "skillFork.enabled",
      "workspaceSandbox.enabled",
      "permissionGate.enabled",
      "protectedPaths.enabled",
      "rulesDirectory.enabled",
      "nestedAgentsMd.enabled",
      "roleMode.enabled",
      "taskflow.enabled",
      "userDefinedTools.enabled",
    ]) {
      toggles.set(key, true);
    }
    const { childEntries } = buildExtensionRegistrations({
      extensionPath: "/ext",
    });
    expect(childEntries.map((e) => e.id)).toEqual([
      "@gigamori/pi-skill-fork",
      "local:worktree-binding",
      "local:shell-guard",
      "local:nested-agents-md",
      "local:env-preamble",
      "local:model-prompts",
      "local:workspace-sandbox",
      "local:permission-gate",
      "local:protected-paths",
      "local:rules-directory",
      "local:line-endings",
      "@gigamori/pi-tool-loop-guard",
      "@gigamori/pi-decision-models",
      "@gigamori/pi-taskflow",
      "@gigamori/pi-role-mode",
      "local:handoff",
      "@gigamori/pi-tools-yaml-dispatcher",
    ]);
  });

  it("rules-directory main and child factories both register before_agent_start and the tool_result handler", () => {
    toggles.clear();
    toggles.set("rulesDirectory.enabled", true);
    const { registrations, childEntries } = buildExtensionRegistrations({});
    const eventsOf = (factory: unknown) => {
      expect(factory).toBeTypeOf("function");
      const events: string[] = [];
      (factory as (pi: unknown) => void)({
        on: (event: string) => {
          events.push(event);
        },
        sendMessage: () => {},
      });
      return events;
    };
    const row = registrations.find((r) => r.id === "local:rules-directory");
    const mainEvents = eventsOf(row?.buildFactory("main"));
    expect(mainEvents).toContain("before_agent_start");
    expect(mainEvents).toContain("tool_result");
    const childEntry = childEntries.find((e) => e.id === "local:rules-directory");
    const childEvents = eventsOf(
      (childEntry?.factory as { factory?: unknown } | undefined)?.factory,
    );
    expect(childEvents).toContain("before_agent_start");
    expect(childEvents).toContain("tool_result");
  });

  it("rules-directory yields no factory for main or child while the toggle is unset or false, and one for each when it is true", () => {
    const factoriesFor = () => {
      const row = buildExtensionRegistrations({}).registrations.find(
        (r) => r.id === "local:rules-directory",
      );
      expect(row).toBeDefined();
      return [row?.buildFactory("main"), row?.buildFactory("child")];
    };
    toggles.clear();
    expect(factoriesFor()).toEqual([undefined, undefined]);
    toggles.set("rulesDirectory.enabled", false);
    expect(factoriesFor()).toEqual([undefined, undefined]);
    toggles.set("rulesDirectory.enabled", true);
    const [mainFactory, childFactory] = factoriesFor();
    expect(mainFactory).toBeTypeOf("function");
    expect(childFactory).toBeTypeOf("function");
  });

  it("rules-directory hands pi.rulesDirectory.supportClaudeRules to the factory: .claude/rules is read only when it is true", async () => {
    const root = mkdtempSync(join(tmpdir(), "rules-directory-table-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, ".claude", "rules"), { recursive: true });
    writeFileSync(join(root, ".claude", "rules", "a.md"), "CLAUDE-RULE-BODY\n");
    const systemPromptOf = async () => {
      const row = buildExtensionRegistrations({}).registrations.find(
        (r) => r.id === "local:rules-directory",
      );
      const factory = row?.buildFactory("main") as ((pi: unknown) => void) | undefined;
      const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
      factory?.({
        on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
          handlers.set(event, handler);
        },
        sendMessage: () => {},
      });
      const result = (await handlers.get("before_agent_start")!(
        { type: "before_agent_start", messageType: "user", prompt: "hi", systemPrompt: "BASE" },
        {
          cwd: root,
          isProjectTrusted: () => false,
          sessionManager: {
            getSessionId: () => "session-1",
            buildSessionProjection: () => ({ entries: [] }),
          },
        },
      )) as { systemPrompt: string } | undefined;
      return result?.systemPrompt ?? "BASE";
    };
    toggles.clear();
    toggles.set("rulesDirectory.enabled", true);
    expect(await systemPromptOf()).toBe("BASE");
    toggles.set("rulesDirectory.supportClaudeRules", false);
    expect(await systemPromptOf()).toBe("BASE");
    toggles.set("rulesDirectory.supportClaudeRules", true);
    expect(await systemPromptOf()).toContain("CLAUDE-RULE-BODY");
  });

  it("nested-agents-md yields no factory for main or child while the toggle is unset or false, and one for each when it is true", () => {
    const factoriesFor = () => {
      const row = buildExtensionRegistrations({}).registrations.find(
        (r) => r.id === "local:nested-agents-md",
      );
      expect(row).toBeDefined();
      return [row?.buildFactory("main"), row?.buildFactory("child")];
    };
    toggles.clear();
    expect(factoriesFor()).toEqual([undefined, undefined]);
    toggles.set("nestedAgentsMd.enabled", false);
    expect(factoriesFor()).toEqual([undefined, undefined]);
    toggles.set("nestedAgentsMd.enabled", true);
    const [mainFactory, childFactory] = factoriesFor();
    expect(mainFactory).toBeTypeOf("function");
    expect(childFactory).toBeTypeOf("function");
  });

  it("nested-agents-md is an included, non-mandatory row after shell-guard and before workspace-sandbox, and handles tool calls and read results", () => {
    toggles.clear();
    toggles.set("nestedAgentsMd.enabled", true);
    const { registrations, childEntries } = buildExtensionRegistrations({});
    const row = registrations.find((r) => r.id === "local:nested-agents-md");
    expect(row?.childPolicy).toBe("include");
    expect(row?.childMandatory).toBeUndefined();
    const childEntry = childEntries.find((e) => e.id === "local:nested-agents-md");
    expect(childEntry).toBeDefined();
    expect(childEntry?.mandatory).toBeUndefined();
    const at = (id: string) => registrations.findIndex((r) => r.id === id);
    expect(at("local:worktree-binding")).toBeLessThan(at("local:nested-agents-md"));
    expect(at("local:shell-guard")).toBeLessThan(at("local:nested-agents-md"));
    expect(at("local:nested-agents-md")).toBeLessThan(at("local:workspace-sandbox"));
    const events: string[] = [];
    row!.buildFactory("main")!({
      on: (event: string) => {
        events.push(event);
      },
      sendMessage: () => {},
    } as any);
    for (const event of ["tool_call", "tool_result", "turn_start", "agent_end"]) {
      expect(events).toContain(event);
    }
  });

  it("nested-agents-md is a reload toggle: a changed value is seen by the snapshot", () => {
    toggles.clear();
    expect(EXTENSION_TOGGLE_KEYS).toContain("nestedAgentsMd.enabled");
    const before = snapshotExtensionToggles()["nestedAgentsMd.enabled"];
    toggles.set("nestedAgentsMd.enabled", true);
    expect(snapshotExtensionToggles()["nestedAgentsMd.enabled"]).not.toBe(before);
  });

  it("systemPrompt-contributing extensions stay in the designed pipeline order (editor/strip first, role-mode last)", () => {
    toggles.clear();
    const { registrations } = buildExtensionRegistrations({});
    const order = [
      "local:system-prompt-editor",
      "local:strip-available-tools",
      "local:env-preamble",
      "local:model-prompts",
      "local:workspace-sandbox",
      "local:rules-directory",
      "@gigamori/pi-taskflow",
      "@gigamori/pi-role-mode",
    ];
    const indices = order.map((id) => registrations.findIndex((r) => r.id === id));
    expect(indices.every((i) => i >= 0)).toBe(true);
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
  });

  it("local:model-prompts is on by default for main and child, mandatory, directly after env-preamble and before workspace-sandbox", () => {
    toggles.clear();
    const { registrations, childEntries } = buildExtensionRegistrations({});
    const row = registrations.find((r) => r.id === "local:model-prompts");
    expect(row?.childPolicy).toBe("include");
    expect(row?.childMandatory).toBe(true);
    expect(row?.npmId).toBe("@gigamori/pi-model-prompts");
    expect(getBundledPackageIds().has("@gigamori/pi-model-prompts")).toBe(true);
    const events: string[] = [];
    for (const ctx of ["main", "child"] as const) {
      const factory = row?.buildFactory(ctx);
      expect(factory).toBeTypeOf("function");
      factory!({ on: (event: string) => events.push(event) } as any);
    }
    expect(events).toEqual(["before_agent_start", "before_agent_start"]);
    expect(childEntries.find((e) => e.id === "local:model-prompts")?.mandatory).toBe(true);
    const at = (id: string) => registrations.findIndex((r) => r.id === id);
    expect(at("local:env-preamble")).toBeGreaterThanOrEqual(0);
    expect(at("local:model-prompts")).toBe(at("local:env-preamble") + 1);
    expect(at("local:model-prompts")).toBeLessThan(at("local:workspace-sandbox"));
  });

  it("the forced-prompt pipeline rows carry their child-correction slots and copy them to childEntries", () => {
    toggles.clear();
    toggles.set("workspaceSandbox.enabled", true);
    const { registrations, childEntries } = buildExtensionRegistrations({});
    const slotOf = (id: string) => registrations.find((r) => r.id === id)?.pipelineOrder;
    expect(slotOf("local:env-preamble")).toBe(1);
    expect(slotOf("local:model-prompts")).toBe(2);
    expect(slotOf("local:workspace-sandbox")).toBe(3);
    for (const id of ["local:env-preamble", "local:model-prompts", "local:workspace-sandbox"]) {
      expect(childEntries.find((e) => e.id === id)?.pipelineOrder).toBe(slotOf(id));
    }
  });

  it("an inherited entry whose id is a bundled row's npm identity is dropped from the child catalog", () => {
    toggles.clear();
    const inherited = [
      { id: "@gigamori/pi-model-prompts", paths: ["/tmp/external-mp/dist/index.js"] },
      { id: "@gigamori/pi-unrelated-tool", paths: ["/tmp/external-tool/dist/index.js"] },
    ];
    const { readChildEntries } = buildExtensionRegistrations({
      getInheritedChildEntries: () => inherited as any,
    });
    const ids = readChildEntries().map((e) => e.id);
    expect(ids).not.toContain("@gigamori/pi-model-prompts");
    expect(ids).toContain("@gigamori/pi-unrelated-tool");
  });

  it("local:env-preamble is on by default for main and child, mandatory, between shell-guard and workspace-sandbox and after the editor", () => {
    toggles.clear();
    const { registrations, childEntries } = buildExtensionRegistrations({});
    const row = registrations.find((r) => r.id === "local:env-preamble");
    expect(row?.childPolicy).toBe("include");
    expect(row?.childMandatory).toBe(true);
    expect(row?.buildFactory("main")).toBeTypeOf("function");
    expect(row?.buildFactory("child")).toBeTypeOf("function");
    expect(childEntries.find((e) => e.id === "local:env-preamble")?.mandatory).toBe(true);
    const at = (id: string) => registrations.findIndex((r) => r.id === id);
    expect(at("local:system-prompt-editor")).toBeGreaterThanOrEqual(0);
    expect(at("local:system-prompt-editor")).toBeLessThan(at("local:env-preamble"));
    expect(at("local:shell-guard")).toBeLessThan(at("local:env-preamble"));
    expect(at("local:env-preamble")).toBeLessThan(at("local:workspace-sandbox"));
  });

  it("local:line-endings is always on for main and child with no setting, mandatory, directly after rules-directory and after every guard", () => {
    toggles.clear();
    const { registrations, childEntries } = buildExtensionRegistrations({});
    const row = registrations.find((r) => r.id === "local:line-endings");
    expect(row?.childPolicy).toBe("include");
    expect(row?.childMandatory).toBe(true);
    expect(row?.buildFactory("main")).toBeTypeOf("function");
    expect(row?.buildFactory("child")).toBeTypeOf("function");
    expect(childEntries.find((e) => e.id === "local:line-endings")?.mandatory).toBe(true);
    const at = (id: string) => registrations.findIndex((r) => r.id === id);
    expect(at("local:rules-directory")).toBeGreaterThanOrEqual(0);
    expect(at("local:line-endings")).toBe(at("local:rules-directory") + 1);
    for (const guard of [
      "local:worktree-binding",
      "local:shell-guard",
      "local:nested-agents-md",
      "local:workspace-sandbox",
      "local:permission-gate",
      "local:protected-paths",
    ]) {
      expect(at(guard)).toBeGreaterThanOrEqual(0);
      expect(at(guard)).toBeLessThan(at("local:line-endings"));
    }
  });

  it("local:line-endings registers the same handlers for main and child", () => {
    toggles.clear();
    const { registrations } = buildExtensionRegistrations({});
    const row = registrations.find((r) => r.id === "local:line-endings");
    const eventsOf = (audience: "main" | "child"): string[] => {
      const events: string[] = [];
      row!.buildFactory(audience)!({
        on: (event: string) => {
          events.push(event);
        },
        sendMessage: () => {},
      } as any);
      return events;
    };
    expect(eventsOf("main").sort()).toEqual([
      "agent_end",
      "tool_call",
      "tool_result",
      "turn_start",
    ]);
    expect(eventsOf("child")).toEqual(eventsOf("main"));
  });

  it("local:line-endings is built in a shared host too, for main and child, where worktree-binding is not", () => {
    toggles.clear();
    const sharedHost = {
      dataDir: "/shared",
      sessionsDir: "/shared/sessions",
      taskflowStateDir: "/shared/taskflow-state",
      scratchDir: () => "/shared/scratch/fixture",
      ownsSessionPath: () => false,
      createSettings: () => {
        throw new Error("settings were not requested");
      },
    };
    const { registrations, childEntries } = buildExtensionRegistrations({ sharedHost });
    const lineEndings = registrations.find((r) => r.id === "local:line-endings");
    expect(lineEndings?.buildFactory("main")).toBeTypeOf("function");
    expect(lineEndings?.buildFactory("child")).toBeTypeOf("function");
    expect(childEntries.map((e) => e.id)).toContain("local:line-endings");
    const binding = registrations.find((r) => r.id === "local:worktree-binding");
    expect(binding?.buildFactory("main")).toBeUndefined();
    expect(childEntries.map((e) => e.id)).not.toContain("local:worktree-binding");
  });

  it("local:line-endings reaches a child that declares no extensions, and a non-mandatory row does not", () => {
    toggles.clear();
    const { childEntries } = buildExtensionRegistrations({});
    const selection = selectExtensions(buildCatalog(childEntries), [], {
      defaultAll: true,
      warn: () => undefined,
    });
    expect(selection.ids).toContain("local:line-endings");
    expect(childEntries.map((e) => e.id)).toContain("@gigamori/pi-tool-loop-guard");
    expect(selection.ids).not.toContain("@gigamori/pi-tool-loop-guard");
  });

  it("local:worktree-binding is always on for main, mandatory for children, after the editor and strip-available-tools and before shell-guard", () => {
    toggles.clear();
    const { registrations } = buildExtensionRegistrations({});
    const row = registrations.find((r) => r.id === "local:worktree-binding");
    expect(row?.childPolicy).toBe("include");
    expect(row?.childMandatory).toBe(true);
    expect(row?.buildFactory("main")).toBeTypeOf("function");
    expect(row?.buildFactory("child")).toBeTypeOf("function");
    const at = (id: string) => registrations.findIndex((r) => r.id === id);
    expect(at("local:system-prompt-editor")).toBeGreaterThanOrEqual(0);
    expect(at("local:system-prompt-editor")).toBeLessThan(at("local:worktree-binding"));
    expect(at("local:strip-available-tools")).toBeLessThan(at("local:worktree-binding"));
    expect(at("local:worktree-binding")).toBeLessThan(at("local:shell-guard"));
  });

  it("local:worktree-binding comes before taskflow, so the wt: line is stripped before a leading pj: is read", () => {
    toggles.clear();
    const { registrations } = buildExtensionRegistrations({});
    const at = (id: string) => registrations.findIndex((r) => r.id === id);
    expect(at("local:worktree-binding")).toBeGreaterThanOrEqual(0);
    expect(at("local:worktree-binding")).toBeLessThan(at("@gigamori/pi-taskflow"));
  });

  it("local:worktree-binding registers bind_worktree for the main session only", () => {
    toggles.clear();
    const { registrations } = buildExtensionRegistrations({});
    const row = registrations.find((r) => r.id === "local:worktree-binding");
    const toolsOf = (audience: "main" | "child"): string[] => {
      const tools: string[] = [];
      row!.buildFactory(audience)!({
        on: () => {},
        registerCommand: () => {},
        registerTool: (tool: { name: string }) => tools.push(tool.name),
      } as any);
      return tools;
    };
    expect(toolsOf("main")).toEqual(["bind_worktree"]);
    expect(toolsOf("child")).toEqual([]);
  });

  it("local:env-preamble offers the pi-studio-env skill only when it has both the extension path and the storage path", () => {
    toggles.clear();
    const eventsFor = (deps: Parameters<typeof buildExtensionRegistrations>[0]) => {
      const row = buildExtensionRegistrations(deps).registrations.find(
        (r) => r.id === "local:env-preamble",
      );
      const events: string[] = [];
      const factory = row?.buildFactory("main");
      expect(factory).toBeTypeOf("function");
      (factory as (pi: unknown) => void)({
        on: (event: string) => {
          events.push(event);
        },
      });
      return events;
    };
    expect(eventsFor({ extensionPath: "/ext", globalStoragePath: "/storage" })).toContain(
      "resources_discover",
    );
    expect(eventsFor({ extensionPath: "/ext" })).not.toContain("resources_discover");
    expect(eventsFor({ globalStoragePath: "/storage" })).not.toContain("resources_discover");
    expect(eventsFor({})).toEqual(["before_agent_start"]);
  });

  it("excluded-host-bound / excluded-self rows never appear in childEntries, even fully toggled on", () => {
    toggles.clear();
    for (const key of [
      "todolist.enabled",
      "btw.enabled",
      "remove.enabled",
      "claudeAgentSdk.enabled",
      "taskflow.kanban.enabled",
      "gitCheckpoint.enabled",
      "experimental.systemPromptEditor",
    ]) {
      toggles.set(key, true);
    }
    const built = buildExtensionRegistrations({
      maybeCreateAutoCheckpoint: async () => {},
      getCustomSystemPrompt: () => null,
    });
    const childIds = new Set(built.childEntries.map((e) => e.id));
    for (const r of built.registrations) {
      if (r.childPolicy !== "include") {
        expect(childIds.has(r.id)).toBe(false);
      }
    }
  });

  it.each([
    ["kanban alone", { "taskflow.kanban.enabled": true }, false],
    ["taskflow alone", { "taskflow.enabled": true }, false],
    ["both", { "taskflow.enabled": true, "taskflow.kanban.enabled": true }, true],
  ])("loads /kanban only while taskflow is on as well: %s", (_label, on, loaded) => {
    toggles.clear();
    for (const [key, value] of Object.entries(on)) toggles.set(key, value);
    const { registrations } = buildExtensionRegistrations({});
    const kanban = registrations.find((r) => r.id === "local:kanban");

    expect(kanban).toBeDefined();
    expect(kanban!.buildFactory("main") !== undefined).toBe(loaded);
  });

  it("main list keeps skill-fork first when enabled (interception order)", () => {
    toggles.clear();
    toggles.set("skillFork.enabled", true);
    const { registrations } = buildExtensionRegistrations({});
    expect(registrations[0]?.id).toBe("@gigamori/pi-skill-fork");
    expect(registrations[0]?.buildFactory("main")).toBeDefined();
  });

  it("bundled package ids cover every npm row plus inline rows' npm identities (dedup identity)", () => {
    toggles.clear();
    const ids = getBundledPackageIds();
    expect([...ids].sort()).toEqual([
      "@gigamori/pi-btw",
      "@gigamori/pi-claude-agent-sdk",
      "@gigamori/pi-decision-models",
      "@gigamori/pi-llm-wiki",
      "@gigamori/pi-mcp",
      "@gigamori/pi-model-prompts",
      "@gigamori/pi-remove",
      "@gigamori/pi-role-mode",
      "@gigamori/pi-shell-timeout",
      "@gigamori/pi-skill-fork",
      "@gigamori/pi-subagent",
      "@gigamori/pi-taskflow",
      "@gigamori/pi-todolist",
      "@gigamori/pi-tool-loop-guard",
      "@gigamori/pi-tools-yaml-dispatcher",
    ]);
    for (const id of ids) {
      expect(id.startsWith("local:")).toBe(false);
    }
  });

  it("getChildExtensionEntries mirrors the table's include evaluation, mandatory flag included", () => {
    toggles.clear();
    toggles.set("workspaceSandbox.enabled", true);
    toggles.set("permissionGate.enabled", true);
    toggles.set("protectedPaths.enabled", true);
    const entries = getChildExtensionEntries({});
    const direct = buildExtensionRegistrations({}).childEntries;
    expect(entries.map((e) => e.id)).toEqual(direct.map((e) => e.id));
    expect(entries.map((e) => e.mandatory ?? false)).toEqual(
      direct.map((e) => e.mandatory ?? false),
    );
    expect(entries.filter((e) => e.mandatory).map((e) => e.id)).toEqual([
      "local:worktree-binding",
      "local:shell-guard",
      "local:env-preamble",
      "local:model-prompts",
      "local:workspace-sandbox",
      "local:permission-gate",
      "local:protected-paths",
      "local:line-endings",
    ]);
  });

  it("safety-mechanism rows carry mandatory:true in childEntries when active", () => {
    toggles.clear();
    toggles.set("workspaceSandbox.shellReview", false);
    toggles.set("workspaceSandbox.enabled", true);
    toggles.set("permissionGate.enabled", true);
    toggles.set("protectedPaths.enabled", true);
    const { childEntries } = buildExtensionRegistrations({});
    const mandatoryIds = childEntries.filter((e) => e.mandatory === true).map((e) => e.id);
    expect(mandatoryIds.sort()).toEqual([
      "local:env-preamble",
      "local:line-endings",
      "local:model-prompts",
      "local:permission-gate",
      "local:protected-paths",
      "local:shell-guard",
      "local:workspace-sandbox",
      "local:worktree-binding",
    ]);
  });

  describe("workspace-sandbox gets the Git Checkpoint bridge for the main session only", () => {
    const bridge = { outlook: vi.fn(), ensure: vi.fn() };
    const sandboxRow = (deps: Parameters<typeof buildExtensionRegistrations>[0]) => {
      toggles.clear();
      toggles.set("workspaceSandbox.enabled", true);
      const row = buildExtensionRegistrations(deps).registrations.find(
        (r) => r.id === "local:workspace-sandbox",
      );
      expect(row).toBeDefined();
      workspaceSandboxOptionsSeen.length = 0;
      return row!;
    };

    it("passes the bridge as options.checkpoint for ctx main", () => {
      const row = sandboxRow({ checkpointBridge: bridge as any });
      expect(row.buildFactory("main")).toBeTypeOf("function");
      expect(workspaceSandboxOptionsSeen).toHaveLength(1);
      expect(workspaceSandboxOptionsSeen[0].checkpoint).toBe(bridge);
    });

    it("passes no bridge for ctx child, even when the host supplied one", () => {
      const row = sandboxRow({ checkpointBridge: bridge as any });
      expect(row.buildFactory("child")).toBeTypeOf("function");
      expect(workspaceSandboxOptionsSeen).toHaveLength(1);
      expect(workspaceSandboxOptionsSeen[0].checkpoint).toBeUndefined();
    });

    it("passes no bridge when the host supplied none", () => {
      const row = sandboxRow({});
      row.buildFactory("main");
      expect(workspaceSandboxOptionsSeen).toHaveLength(1);
      expect(workspaceSandboxOptionsSeen[0].checkpoint).toBeUndefined();
    });

    it("does not depend on pi.gitCheckpoint.enabled (the bridge reads it live)", () => {
      const row = sandboxRow({ checkpointBridge: bridge as any });
      toggles.set("gitCheckpoint.enabled", false);
      row.buildFactory("main");
      expect(workspaceSandboxOptionsSeen[0].checkpoint).toBe(bridge);
    });

    it("the positional main builder takes the bridge as its last argument", () => {
      toggles.clear();
      toggles.set("workspaceSandbox.enabled", true);
      workspaceSandboxOptionsSeen.length = 0;
      const build = getEnabledExtensionFactories as (...args: unknown[]) => unknown[];
      build(...Array.from({ length: 20 }), bridge);
      const seen = workspaceSandboxOptionsSeen.map((o) => o.checkpoint);
      expect(seen.filter((c) => c === bridge)).toHaveLength(1);
      expect(seen.filter((c) => c === undefined)).toHaveLength(seen.length - 1);
    });
  });

  describe("workspace-sandbox gets the host's access rules reader in the main session and in children", () => {
    const reader = () => [];
    const enableSandbox = () => {
      toggles.clear();
      toggles.set("workspaceSandbox.enabled", true);
      workspaceSandboxOptionsSeen.length = 0;
    };

    it("passes the reader itself as options.accessRules for ctx main and ctx child", () => {
      enableSandbox();
      const row = buildExtensionRegistrations({ accessRules: reader }).registrations.find(
        (r) => r.id === "local:workspace-sandbox",
      )!;
      workspaceSandboxOptionsSeen.length = 0;
      row.buildFactory("main");
      row.buildFactory("child");
      expect(workspaceSandboxOptionsSeen.map((o) => o.accessRules)).toEqual([reader, reader]);
    });

    it("passes no reader when the host supplied none", () => {
      enableSandbox();
      buildExtensionRegistrations({})
        .registrations.find((r) => r.id === "local:workspace-sandbox")!
        .buildFactory("main");
      expect(workspaceSandboxOptionsSeen.at(-1).accessRules).toBeUndefined();
    });

    it("builds the child table's sandbox with the reader", () => {
      enableSandbox();
      const entries = getChildExtensionEntriesReader({ accessRules: reader })();
      expect(entries.some((e) => e.id === "local:workspace-sandbox")).toBe(true);
      expect(workspaceSandboxOptionsSeen.length).toBeGreaterThan(0);
      expect(workspaceSandboxOptionsSeen.every((o) => o.accessRules === reader)).toBe(true);
    });

    it("the positional main builder takes the reader as its last argument", () => {
      enableSandbox();
      const build = getEnabledExtensionFactories as (...args: unknown[]) => unknown[];
      build(...Array.from({ length: 23 }), reader);
      const atLast = workspaceSandboxOptionsSeen.map((o) => o.accessRules);
      workspaceSandboxOptionsSeen.length = 0;
      build(...Array.from({ length: 22 }), reader);
      const oneBefore = workspaceSandboxOptionsSeen.map((o) => o.accessRules);

      expect(atLast.length).toBeGreaterThan(0);
      expect(atLast.every((r) => r === reader)).toBe(true);
      expect(oneBefore.some((r) => r === reader)).toBe(false);
    });
  });

  it("non-mandatory rows carry no mandatory flag", () => {
    toggles.clear();
    const { childEntries } = buildExtensionRegistrations({});
    const safetyIds = new Set([
      "local:worktree-binding",
      "local:shell-guard",
      "local:env-preamble",
      "local:model-prompts",
      "local:workspace-sandbox",
      "local:permission-gate",
      "local:protected-paths",
      "local:line-endings",
    ]);
    const nonMandatory = childEntries.filter((e) => !safetyIds.has(e.id));
    expect(nonMandatory.length).toBeGreaterThan(0);
    for (const e of nonMandatory) {
      expect(e.mandatory).toBeUndefined();
    }
  });

  it("a toggled-off mandatory row never appears in childEntries — childMandatory does not force a dead row back in", () => {
    toggles.clear();
    toggles.set("permissionGate.enabled", false);
    const { childEntries } = buildExtensionRegistrations({});
    expect(childEntries.map((e) => e.id)).not.toContain("local:permission-gate");
  });
});

describe("permission-gate tiering (superseded by shellReview)", () => {
  const withToggles = (t: Record<string, unknown>) => {
    toggles.clear();
    for (const [k, v] of Object.entries(t)) toggles.set(k, v);
    return buildExtensionRegistrations({});
  };
  const hasPermissionGate = (r: ReturnType<typeof buildExtensionRegistrations>) =>
    r.registrations.find((x) => x.id === "local:permission-gate")?.buildFactory("main") !==
    undefined;

  it("shellReview active (sandbox on + shellReview on) → permission-gate is NOT registered", () => {
    const r = withToggles({
      "workspaceSandbox.enabled": true,
      "workspaceSandbox.shellReview": true,
    });
    expect(hasPermissionGate(r)).toBe(false);
    expect(r.childEntries.map((e) => e.id)).not.toContain("local:permission-gate");
  });

  it("shellReview off → permission-gate IS registered (the non-LLM fallback stays alive)", () => {
    const r = withToggles({
      "permissionGate.enabled": true,
      "workspaceSandbox.enabled": true,
      "workspaceSandbox.shellReview": false,
    });
    expect(hasPermissionGate(r)).toBe(true);
    expect(r.childEntries.map((e) => e.id)).toContain("local:permission-gate");
  });

  it("gate on, rest default (shellReview defaults to false) → permission-gate IS registered", () => {
    const r = withToggles({ "permissionGate.enabled": true });
    expect(hasPermissionGate(r)).toBe(true);
  });

  it("all-default toggles → permission-gate is NOT registered", () => {
    const r = withToggles({});
    expect(hasPermissionGate(r)).toBe(false);
  });

  it("shellReview on but sandbox off → permission-gate IS registered (shellReview cannot run)", () => {
    const r = withToggles({
      "permissionGate.enabled": true,
      "workspaceSandbox.enabled": false,
      "workspaceSandbox.shellReview": true,
    });
    expect(hasPermissionGate(r)).toBe(true);
  });

  it("permissionGate.enabled=false still wins over the tiering", () => {
    const r = withToggles({
      "permissionGate.enabled": false,
      "workspaceSandbox.enabled": true,
      "workspaceSandbox.shellReview": false,
    });
    expect(hasPermissionGate(r)).toBe(false);
  });
});

describe("inherited child entries (parent's third-party extensions)", () => {
  const router = { id: "@t/router", paths: ["/p/router/index.js"] };
  const localExt = { id: "local:my-ext", paths: ["/p/my-ext.js"] };

  it("appends them after the table's include rows without changing those rows", () => {
    toggles.clear();
    const plain = buildExtensionRegistrations({}).childEntries.map((e) => e.id);
    const built = buildExtensionRegistrations({
      getInheritedChildEntries: () => [router, localExt],
    });
    expect(built.childEntries.map((e) => e.id)).toEqual([...plain, "@t/router", "local:my-ext"]);
  });

  it("keeps the main factory list identical", () => {
    toggles.clear();
    const without = buildExtensionRegistrations({}).registrations.map((r) => r.id);
    const withInherited = buildExtensionRegistrations({
      getInheritedChildEntries: () => [router],
    }).registrations.map((r) => r.id);
    expect(withInherited).toEqual(without);
  });

  it("never lets an inherited entry reuse any table row's id, whatever that row's child policy", () => {
    toggles.clear();
    toggles.set("mcp.enabled", true);
    const { registrations } = buildExtensionRegistrations({});
    const collisions = registrations.map((r) => ({ id: r.id, paths: ["/p/copy.js"] }));
    const built = buildExtensionRegistrations({
      getInheritedChildEntries: () => [...collisions, router],
    });
    const plain = buildExtensionRegistrations({}).childEntries;
    expect(built.childEntries.map((e) => e.id)).toEqual([...plain.map((e) => e.id), "@t/router"]);
    expect(built.childEntries.filter((e) => e.paths?.[0] === "/p/copy.js")).toEqual([]);
  });

  it("does not add the same inherited id twice and never marks one mandatory", () => {
    toggles.clear();
    const built = buildExtensionRegistrations({ getInheritedChildEntries: () => [router, router] });
    const routers = built.childEntries.filter((e) => e.id === "@t/router");
    expect(routers).toHaveLength(1);
    expect(routers[0]?.mandatory).toBeUndefined();
  });

  it("reaches the subagent tool through getChildExtensionEntries", () => {
    toggles.clear();
    const ids = getChildExtensionEntries({ getInheritedChildEntries: () => [router] }).map(
      (e) => e.id,
    );
    expect(ids).toContain("@t/router");
  });

  it("the subagent reader returns the inherited set as it is when read, not when built (plain /reload)", () => {
    toggles.clear();
    let inherited = [router];
    const read = getChildExtensionEntriesReader({ getInheritedChildEntries: () => inherited });
    expect(read().map((e) => e.id)).not.toContain("local:my-ext");
    inherited = [router, localExt];
    expect(read().map((e) => e.id)).toContain("local:my-ext");
  });

  it("skill-fork asks for the set at each fork, so an inherited entry added later reaches it", async () => {
    toggles.clear();
    toggles.set("skillFork.enabled", true);
    skillForkOptionsSeen.length = 0;
    let inherited = [router];
    const { registrations } = buildExtensionRegistrations({
      getInheritedChildEntries: () => inherited,
    });
    for (const r of registrations) r.buildFactory("main");
    const options = skillForkOptionsSeen.at(-1);
    expect(options.childExtensions).toBeUndefined();
    inherited = [router, localExt];
    const config = await options.childExtensionsProvider("/cwd");
    expect(config.defaultAll).toBe(true);
    expect(config.entries.map((e: { id: string }) => e.id)).toContain("local:my-ext");
  });
});

describe("remove row", () => {
  const ROW_ID = "@gigamori/pi-remove";
  const rowOf = (built: ReturnType<typeof buildExtensionRegistrations>) =>
    built.registrations.find((r) => r.id === ROW_ID);

  it("has a main factory and none for children once pi.remove.enabled is true", () => {
    toggles.clear();
    toggles.set("remove.enabled", true);
    const built = buildExtensionRegistrations({});
    const row = rowOf(built);
    expect(row).toBeDefined();
    expect(row!.childPolicy).toBe("excluded-host-bound");
    expect(row!.buildFactory("main")).toBeTypeOf("function");
    expect(row!.buildFactory("child")).toBeUndefined();
    expect(built.childEntries.map((e) => e.id)).not.toContain(ROW_ID);
  });

  it.each([
    ["unset", undefined],
    ["false", false],
  ])("has no factory for main or child while the toggle is %s", (_label, value) => {
    toggles.clear();
    if (value !== undefined) toggles.set("remove.enabled", value);
    const row = rowOf(buildExtensionRegistrations({}));
    expect(
      row,
      "the row stays in the table so the autoload dedupe still sees its id",
    ).toBeDefined();
    expect(row!.buildFactory("main")).toBeUndefined();
    expect(row!.buildFactory("child")).toBeUndefined();
  });

  it("registers the /remove command through the factory it builds", async () => {
    toggles.clear();
    toggles.set("remove.enabled", true);
    const factory = rowOf(buildExtensionRegistrations({}))!.buildFactory("main")!;
    const registered: string[] = [];
    await factory({
      on: () => {},
      registerCommand: (name: string) => registered.push(name),
    } as never);
    expect(registered).toEqual(["remove"]);
  });

  async function runConfirmedCommand(deps: Parameters<typeof buildExtensionRegistrations>[0]) {
    toggles.clear();
    toggles.set("remove.enabled", true);
    const dir = mkdtempSync(join(tmpdir(), "remove-row-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const sessionFile = join(dir, "session.jsonl");
    writeFileSync(
      sessionFile,
      `${JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: "2026-01-01T00:00:00.000Z", cwd: dir })}\n`,
    );
    const factory = rowOf(buildExtensionRegistrations(deps))!.buildFactory("main")!;
    const commands = new Map<string, any>();
    await factory({
      on: () => {},
      registerCommand: (name: string, options: unknown) => commands.set(name, options),
    } as never);
    const confirm = vi.fn(async () => true);
    const ctx = {
      hasUI: true,
      isIdle: () => true,
      hasPendingMessages: () => false,
      sessionManager: {
        getSessionFile: () => sessionFile,
        getSessionName: () => "s1",
        getEntries: () => [],
        getSessionId: () => "s1",
      },
      ui: { confirm, notify: vi.fn() },
      newSession: vi.fn(async () => ({ cancelled: true })),
    };
    await commands.get("remove").handler("", ctx);
    expect(confirm).toHaveBeenCalledTimes(1);
    return ctx;
  }

  it("leaves the session through the host's removeLeave, not ctx.newSession, when one is given", async () => {
    const removeLeave = vi.fn(async (_ctx: unknown, _afterLeave: unknown) => ({
      cancelled: true,
    }));

    const ctx = await runConfirmedCommand({ removeLeave });

    expect(removeLeave).toHaveBeenCalledTimes(1);
    expect(removeLeave.mock.calls[0]![0]).toBe(ctx);
    expect(ctx.newSession).not.toHaveBeenCalled();
  });

  it("leaves the session through ctx.newSession when no removeLeave is given", async () => {
    const ctx = await runConfirmedCommand({});

    expect(ctx.newSession).toHaveBeenCalledTimes(1);
  });

  it("is a reload toggle: a changed value is seen by the snapshot", () => {
    toggles.clear();
    expect(EXTENSION_TOGGLE_KEYS).toContain("remove.enabled");
    const before = snapshotExtensionToggles()["remove.enabled"];
    toggles.set("remove.enabled", true);
    const after = snapshotExtensionToggles()["remove.enabled"];
    expect(after).toBe(true);
    expect(after).not.toBe(before);
  });
});

describe("shell-timeout row", () => {
  const ROW_ID = "@gigamori/pi-shell-timeout";
  const rowOf = (built: ReturnType<typeof buildExtensionRegistrations>) =>
    built.registrations.find((r) => r.id === ROW_ID);

  async function timeoutAfterHandler(toolName: string, input: Record<string, unknown>) {
    const factory = rowOf(buildExtensionRegistrations({}))!.buildFactory("main")!;
    const handlers = new Map<string, (event: unknown) => Promise<unknown>>();
    await factory({
      on: (event: string, handler: (event: unknown) => Promise<unknown>) =>
        handlers.set(event, handler),
    } as never);
    await handlers.get("tool_call")!({ toolName, input });
    return input.timeout;
  }

  it("has a main factory and none for children once pi.shellTimeout.enabled is true", () => {
    toggles.clear();
    toggles.set("shellTimeout.enabled", true);
    const built = buildExtensionRegistrations({});
    const row = rowOf(built);
    expect(row).toBeDefined();
    expect(row!.childPolicy).toBe("excluded-host-bound");
    expect(row!.buildFactory("main")).toBeTypeOf("function");
    expect(
      row!.buildFactory("child"),
      "child-session-core adds its own copy to every child, so a table copy would run twice",
    ).toBeUndefined();
    expect(built.childEntries.map((e) => e.id)).not.toContain(ROW_ID);
  });

  it.each([
    ["unset", undefined],
    ["false", false],
  ])("has no factory for main or child while the toggle is %s", (_label, value) => {
    toggles.clear();
    if (value !== undefined) toggles.set("shellTimeout.enabled", value);
    const row = rowOf(buildExtensionRegistrations({}));
    expect(
      row,
      "the row stays in the table so the autoload dedupe still sees its id",
    ).toBeDefined();
    expect(row!.buildFactory("main")).toBeUndefined();
    expect(row!.buildFactory("child")).toBeUndefined();
  });

  it.each(["bash", "powershell"])(
    "gives a %s call with no timeout 600 seconds when pi.shellTimeout.seconds is unset",
    async (toolName) => {
      toggles.clear();
      toggles.set("shellTimeout.enabled", true);
      expect(await timeoutAfterHandler(toolName, { command: "x" })).toBe(600);
    },
  );

  it("cuts a longer timeout back to pi.shellTimeout.seconds and leaves a shorter one", async () => {
    toggles.clear();
    toggles.set("shellTimeout.enabled", true);
    toggles.set("shellTimeout.seconds", 30);
    expect(await timeoutAfterHandler("bash", { command: "x", timeout: 3600 })).toBe(30);
    expect(await timeoutAfterHandler("bash", { command: "x", timeout: 10 })).toBe(10);
    expect(await timeoutAfterHandler("bash", { command: "x" })).toBe(30);
  });

  it("leaves the other tools alone", async () => {
    toggles.clear();
    toggles.set("shellTimeout.enabled", true);
    expect(await timeoutAfterHandler("read", { path: "a" })).toBeUndefined();
  });

  it("warns through the host and uses 600 for an invalid pi.shellTimeout.seconds", async () => {
    const agentDir = mkdtempSync(join(tmpdir(), "shell-timeout-row-"));
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
    const notify = vi.spyOn(platform().ui, "notify");
    onTestFinished(() => {
      vi.unstubAllEnvs();
      notify.mockRestore();
      rmSync(agentDir, { recursive: true, force: true });
    });
    toggles.clear();
    toggles.set("shellTimeout.enabled", true);
    toggles.set("shellTimeout.seconds", -5);

    expect(await timeoutAfterHandler("bash", { command: "x" })).toBe(600);

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toBe("warning");
    expect(notify.mock.calls[0]![1]).toContain("invalid seconds option -5");
  });

  it.each(["shellTimeout.enabled", "shellTimeout.seconds", "childSession.timeoutSeconds"])(
    "is a reload toggle: a changed %s is seen by the snapshot",
    (key) => {
      toggles.clear();
      expect(EXTENSION_TOGGLE_KEYS).toContain(key);
      const before = snapshotExtensionToggles()[key];
      toggles.set(key, key === "shellTimeout.enabled" ? true : 1200);
      const after = snapshotExtensionToggles()[key];
      expect(after).not.toBe(before);
    },
  );
});

describe("decision-models row", () => {
  const ROW_ID = "@gigamori/pi-decision-models";
  const rowOf = (built: ReturnType<typeof buildExtensionRegistrations>) =>
    built.registrations.find((r) => r.id === ROW_ID);

  function runFactory(factory: (pi: never) => unknown) {
    const handlers = new Map<string, unknown>();
    const tools: string[] = [];
    const commands: string[] = [];
    const events = createEventBus();
    factory({
      on: (event: string, handler: unknown) => handlers.set(event, handler),
      registerTool: (tool: { name: string }) => tools.push(tool.name),
      registerCommand: (name: string) => commands.push(name),
      registerProvider: () => {},
      unregisterProvider: () => {},
      events,
    } as never);
    return { handlers, tools, commands, events };
  }

  it("is built for main and for a child with no toggle, and is not forced into a child that declares extensions", () => {
    toggles.clear();
    const built = buildExtensionRegistrations({});
    const row = rowOf(built);
    expect(row?.childPolicy).toBe("include");
    expect(row?.childMandatory).toBeUndefined();
    expect(row?.buildFactory("main")).toBeTypeOf("function");
    expect(row?.buildFactory("child")).toBeTypeOf("function");
    expect(built.childEntries.map((e) => e.id)).toContain(ROW_ID);
  });

  it.each(["main", "child"] as const)(
    "registers the session hooks and the decision_model tool, and no /decision-models command, in a %s session",
    (ctx) => {
      toggles.clear();
      const { handlers, tools, commands } = runFactory(
        rowOf(buildExtensionRegistrations({}))!.buildFactory(ctx)! as never,
      );
      expect([...handlers.keys()].sort()).toEqual(["session_shutdown", "session_start"]);
      expect(tools).toEqual([DECISION_MODEL_TOOL_NAME]);
      expect(commands).toEqual([]);
    },
  );

  it("answers the collection of uses with Shell Review's, which accepts only typesafe-system-one", () => {
    toggles.clear();
    const { events } = runFactory(
      rowOf(buildExtensionRegistrations({}))!.buildFactory("main")! as never,
    );
    expect(collectDecisionRoles(events)).toEqual([
      expect.objectContaining({ id: "shell-review", apis: ["typesafe-system-one"] }),
    ]);
  });

  it("is a reload toggle for the servers, which are registered at session start, and not for the uses, which are read per call", () => {
    expect(EXTENSION_TOGGLE_KEYS).toContain("decisionModels.servers");
    expect(EXTENSION_TOGGLE_KEYS).not.toContain("decisionModels.roles");
    toggles.clear();
    const before = snapshotExtensionToggles()["decisionModels.servers"];
    toggles.set("decisionModels.servers", [
      { name: "a", url: "http://127.0.0.1:1", models: ["m"] },
    ]);
    expect(snapshotExtensionToggles()["decisionModels.servers"]).not.toBe(before);
  });
});

describe("claude-agent-sdk provider settings", () => {
  const providerSettings = () => {
    toggles.set("claudeAgentSdk.enabled", true);
    claudeAgentOptionsSeen.length = 0;
    const { registrations } = buildExtensionRegistrations({});
    registrations.find((r) => r.id === "@gigamori/pi-claude-agent-sdk")!.buildFactory("main");
    return claudeAgentOptionsSeen.at(-1).getProviderSettings;
  };

  it("passes the package defaults when nothing is set", () => {
    toggles.clear();
    expect(providerSettings()()).toEqual({
      entrypoint: "my-ps10",
      residentSession: "on",
      promptCacheTtl: "auto",
      settingSources: [],
      strictMcpConfig: true,
      webTools: "auto",
    });
  });

  it("reads the VS Code settings at each call, not at factory build", () => {
    toggles.clear();
    const getSettings = providerSettings();
    toggles.set("claudeAgentSdk.entrypoint", "studio-label");
    toggles.set("claudeAgentSdk.residentSession", "off");
    toggles.set("claudeAgentSdk.promptCacheTtl", "1h");
    toggles.set("claudeAgentSdk.settingSources", ["user"]);
    toggles.set("claudeAgentSdk.strictMcpConfig", false);
    toggles.set("claudeAgentSdk.webTools", "off");
    expect(getSettings()).toEqual({
      entrypoint: "studio-label",
      residentSession: "off",
      promptCacheTtl: "1h",
      settingSources: ["user"],
      strictMcpConfig: false,
      webTools: "off",
    });
  });
});

describe("claude-agent-sdk source", () => {
  const ROW_ID = "@gigamori/pi-claude-agent-sdk";
  const setup = (deps: Parameters<typeof buildExtensionRegistrations>[0] = {}) => {
    toggles.clear();
    toggles.set("claudeAgentSdk.enabled", true);
    claudeAgentOptionsSeen.length = 0;
    return buildExtensionRegistrations(deps).registrations.find((r) => r.id === ROW_ID)!;
  };
  const register = () => {
    const source = { version: "1.2.3", load: vi.fn() };
    registerClaudeAgentSdkHost({ source, reloaded: vi.fn() });
    onTestFinished(() => registerClaudeAgentSdkHost(undefined));
    return { source };
  };

  it("hands the registered source to the main and the child provider", () => {
    const { source } = register();
    const row = setup();
    claudeAgentOptionsSeen.length = 0;
    row.buildFactory("main");
    expect(claudeAgentOptionsSeen.at(-1).claudeAgentSdk).toBe(source);
    row.buildFactory("child");
    expect(claudeAgentOptionsSeen.at(-1).claudeAgentSdk).toBe(source);
  });

  it("leaves the option out when this host registered no source", () => {
    const row = setup();
    claudeAgentOptionsSeen.length = 0;
    row.buildFactory("main");
    row.buildFactory("child");
    expect(claudeAgentOptionsSeen).toHaveLength(2);
    for (const options of claudeAgentOptionsSeen) {
      expect("claudeAgentSdk" in options).toBe(false);
    }
  });
});

describe("usage-limit-resume row", () => {
  const ROW_ID = "local:usage-limit-resume";
  const resumeRow = (deps: Parameters<typeof buildExtensionRegistrations>[0] = {}) => {
    usageLimitResumeOptionsSeen.length = 0;
    const built = buildExtensionRegistrations(deps);
    return { built, row: built.registrations.find((r) => r.id === ROW_ID) };
  };

  it("has a main factory, none for children, and stays out of the child set", () => {
    toggles.clear();
    const { built, row } = resumeRow();
    expect(row).toBeDefined();
    expect(row!.childPolicy).toBe("excluded-host-bound");
    expect(row!.buildFactory("main")).toBeTypeOf("function");
    expect(row!.buildFactory("child")).toBeUndefined();
    expect(built.childEntries.map((e) => e.id)).not.toContain(ROW_ID);
  });

  it("is the last row of the table", () => {
    toggles.clear();
    const { built } = resumeRow();
    expect(
      built.registrations.at(-1)?.id,
      "its before_agent_start must run after every row that returns a system prompt",
    ).toBe(ROW_ID);
  });

  it("reads both toggles as false when nothing is set", () => {
    toggles.clear();
    const { row } = resumeRow();
    row!.buildFactory("main");
    expect(usageLimitResumeOptionsSeen.at(-1).getToggles()).toEqual({
      fiveHour: false,
      weeklyOrLonger: false,
    });
  });

  it("reads the toggles at each call, not at factory build", () => {
    toggles.clear();
    const { row } = resumeRow();
    row!.buildFactory("main");
    const getToggles = usageLimitResumeOptionsSeen.at(-1).getToggles;
    toggles.set("usageLimitResume.fiveHour", true);
    expect(getToggles()).toEqual({ fiveHour: true, weeklyOrLonger: false });
    toggles.set("usageLimitResume.weeklyOrLonger", true);
    toggles.set("usageLimitResume.fiveHour", false);
    expect(getToggles()).toEqual({ fiveHour: false, weeklyOrLonger: true });
  });

  it("hands the main factory the host's startResume from the deps, and nothing without it", () => {
    toggles.clear();
    const startResume = vi.fn(async () => "busy" as const);
    resumeRow({ startResume }).row!.buildFactory("main");
    expect(usageLimitResumeOptionsSeen.at(-1).startResume).toBe(startResume);
    resumeRow().row!.buildFactory("main");
    expect(usageLimitResumeOptionsSeen.at(-1).startResume).toBeUndefined();
  });

  it("gets startResume through the positional main factory builder", () => {
    toggles.clear();
    const startResume = vi.fn(async () => "busy" as const);
    usageLimitResumeOptionsSeen.length = 0;
    const build = getEnabledExtensionFactories as (...args: unknown[]) => unknown;
    build(...Array.from({ length: 16 }), startResume);
    expect(usageLimitResumeOptionsSeen).toHaveLength(1);
    expect(usageLimitResumeOptionsSeen[0].startResume).toBe(startResume);
  });

  describe("in a shared host", () => {
    const sharedHost = {
      dataDir: "/shared",
      sessionsDir: "/shared/sessions",
      taskflowStateDir: "/shared/taskflow-state",
      scratchDir: () => "/shared/scratch/fixture",
      ownsSessionPath: () => false,
      createSettings: () => {
        throw new Error("settings were not requested");
      },
    };

    it("builds no factory for main or child while both toggles are on", () => {
      toggles.clear();
      toggles.set("usageLimitResume.fiveHour", true);
      toggles.set("usageLimitResume.weeklyOrLonger", true);
      const startResume = vi.fn(async () => "busy" as const);
      const { built, row } = resumeRow({ sharedHost, startResume });
      expect(row).toBeDefined();
      expect(row!.buildFactory("main")).toBeUndefined();
      expect(row!.buildFactory("child")).toBeUndefined();
      expect(usageLimitResumeOptionsSeen).toHaveLength(0);
      expect(built.childEntries.map((e) => e.id)).not.toContain(ROW_ID);
    });

    it("registers nothing through the positional main factory builder", () => {
      toggles.clear();
      toggles.set("usageLimitResume.fiveHour", true);
      usageLimitResumeOptionsSeen.length = 0;
      const args: unknown[] = Array.from({ length: 25 });
      args[16] = vi.fn(async () => "busy" as const);
      args[24] = sharedHost;
      (getEnabledExtensionFactories as (...a: unknown[]) => unknown)(...args);
      expect(usageLimitResumeOptionsSeen).toHaveLength(0);
    });
  });
});

describe("claude-agent-sdk web tools wiring", () => {
  const sdkRow = (deps: Parameters<typeof buildExtensionRegistrations>[0] = {}) => {
    toggles.clear();
    toggles.set("claudeAgentSdk.enabled", true);
    claudeAgentOptionsSeen.length = 0;
    const built = buildExtensionRegistrations(deps);
    return {
      built,
      row: built.registrations.find((r) => r.id === "@gigamori/pi-claude-agent-sdk")!,
    };
  };

  it("children get the provider by default, on pi.events and without the main handle", () => {
    const handle = { bind: vi.fn(), receiver: undefined };
    const { built, row } = sdkRow({ webTools: { handle, gateBySessionManager: vi.fn() } });
    expect(row.childPolicy).toBe("include");
    expect(built.childEntries.map((e) => e.id)).toContain("@gigamori/pi-claude-agent-sdk");
    claudeAgentOptionsSeen.length = 0;
    expect(row.buildFactory("child")).toBeDefined();
    const options = claudeAgentOptionsSeen.at(-1);
    expect(options.receivePrepareOnEvents).toBe(true);
    expect(options.webToolsPrepareHandle).toBeUndefined();
    expect(typeof options.getProviderSettings).toBe("function");
  });

  it("neither variant exists while the provider is off", () => {
    toggles.clear();
    const off = buildExtensionRegistrations({});
    const row = off.registrations.find((r) => r.id === "@gigamori/pi-claude-agent-sdk")!;
    expect(row.buildFactory("main")).toBeUndefined();
    expect(row.buildFactory("child")).toBeUndefined();
    expect(off.childEntries.map((e) => e.id)).not.toContain(row.id);
  });

  it("the main factory gets the build's handle and gates each agent start by SessionManager", async () => {
    const handle = { bind: vi.fn(), receiver: undefined };
    const gateBySessionManager = vi.fn();
    const { row } = sdkRow({ webTools: { handle, gateBySessionManager } });
    const factory = row.buildFactory("main")!;
    const options = claudeAgentOptionsSeen.at(-1);
    expect(options.webToolsPrepareHandle).toBe(handle);
    expect(options.receivePrepareOnEvents).toBeUndefined();
    const registered: Array<[string, any]> = [];
    await factory({ on: (name: string, fn: any) => registered.push([name, fn]) } as any);
    expect(registered.map(([name]) => name)).toEqual(["before_agent_start", "before_agent_start"]);
    expect(registered[0]![1]).toBe("sdk-own-handler");
    const sessionManager = {};
    expect(registered[1]![1]({ messageType: "user" }, { sessionManager })).toBeUndefined();
    expect(gateBySessionManager).toHaveBeenCalledWith(sessionManager);
  });

  it("without the host wiring the main factory has no handle and adds no handler of its own", async () => {
    const { row } = sdkRow();
    const factory = row.buildFactory("main")!;
    expect(claudeAgentOptionsSeen.at(-1).webToolsPrepareHandle).toBeUndefined();
    const on = vi.fn();
    await factory({ on } as any);
    expect(on.mock.calls).toEqual([["before_agent_start", "sdk-own-handler"]]);
  });

  it("skill-fork children decide the implicit provider by the VS Code webTools value", async () => {
    toggles.clear();
    toggles.set("skillFork.enabled", true);
    skillForkOptionsSeen.length = 0;
    const { registrations } = buildExtensionRegistrations({});
    for (const r of registrations) r.buildFactory("main");
    const config = await skillForkOptionsSeen.at(-1).childExtensionsProvider("/cwd");
    expect(config.readWebToolsMode("/cwd", false)).toBe("auto");
    toggles.set("claudeAgentSdk.webTools", "off");
    expect(config.readWebToolsMode("/cwd", true)).toBe("off");
  });

  it("a hand-edited webTools value outside the enum reads as the default auto, for the provider too", () => {
    const { row } = sdkRow();
    row.buildFactory("main");
    const getSettings = claudeAgentOptionsSeen.at(-1).getProviderSettings;
    toggles.set("claudeAgentSdk.webTools", "Off");
    expect(getSettings().webTools).toBe("auto");
    toggles.set("claudeAgentSdk.webTools", "confirm");
    expect(getSettings().webTools).toBe("confirm");
  });
});

describe("MCP registration", () => {
  const mcpRow = () =>
    buildExtensionRegistrations({}).registrations.find((r) => r.id === "@gigamori/pi-mcp")!;

  it("the old package id stays a table row with no main factory, a child factory gated by pi.mcp.enabled, and the child policy of pi.mcp.enableInChildSessions", () => {
    toggles.clear();
    toggles.set("mcp.enabled", true);
    expect(mcpRow().buildFactory("main")).toBeUndefined();
    expect(mcpRow().buildFactory("child")).toBeTypeOf("function");
    toggles.set("mcp.enabled", false);
    expect(mcpRow().buildFactory("child")).toBeUndefined();
    toggles.set("mcp.enabled", true);
    expect(mcpRow().childPolicy).toBe("excluded-config");
    toggles.set("mcp.enableInChildSessions", true);
    expect(mcpRow().childPolicy).toBe("include");
    expect(getBundledPackageIds().has("@gigamori/pi-mcp")).toBe(true);
    const entry = getChildExtensionEntries({}).find((e) => e.id === "@gigamori/pi-mcp");
    expect(entry?.factory?.name).toBe("@gigamori/pi-mcp");
    expect((entry?.factory as { builtin?: boolean } | undefined)?.builtin).toBeUndefined();
  });

  it.each([
    ["unset", undefined, "exclude"],
    ["exclude", "exclude", "exclude"],
    ["include", "include", "include"],
    ["a hand-edited value", "Include", "exclude"],
    ["a non-string value", true, "exclude"],
  ])(
    "with pi.childSession.mcp.declaredChildren %s (value %s) the child factory wraps MCP with %s",
    (_label, value, expected) => {
      toggles.clear();
      toggles.set("mcp.enabled", true);
      if (value !== undefined) toggles.set("childSession.mcp.declaredChildren", value);
      mcpHostsSeen.length = 0;
      mcpRow().buildFactory("child");
      expect(mcpHostsSeen).toEqual([
        expect.objectContaining({ context: "child", declaredChildren: expected }),
      ]);
    },
  );

  it("the main session gets MCP as the built-in entry mcp, wrapped for the main session", () => {
    toggles.clear();
    mcpHostsSeen.length = 0;
    const entries = getBuiltinExtensionEntries();
    const mcp = entries.find((e) => e.name === "mcp");
    expect(mcp).toMatchObject({ name: "mcp", builtin: true, replaceable: true });
    expect(mcp?.factory).toBeTypeOf("function");
    expect(mcpHostsSeen).toEqual([{ context: "main" }]);
  });

  it("pi.childSession.mcp.declaredChildren is a reload toggle: a changed value is seen by the snapshot and reaches children built afterwards", () => {
    toggles.clear();
    toggles.set("mcp.enabled", true);
    toggles.set("mcp.enableInChildSessions", true);
    expect(EXTENSION_TOGGLE_KEYS).toContain("childSession.mcp.declaredChildren");
    mcpHostsSeen.length = 0;
    const before = buildExtensionRegistrations({});
    const snapBefore = snapshotExtensionToggles();
    toggles.set("childSession.mcp.declaredChildren", "include");
    const snapAfter = snapshotExtensionToggles();
    expect(snapBefore["childSession.mcp.declaredChildren"]).toBeUndefined();
    expect(snapAfter["childSession.mcp.declaredChildren"]).toBe("include");
    const after = buildExtensionRegistrations({});
    expect(mcpHostsSeen.map((h) => h.declaredChildren)).toEqual(["exclude", "include"]);
    const factoryOf = (built: typeof before) =>
      (
        built.childEntries.find((e) => e.id === "@gigamori/pi-mcp")?.factory as
          | { factory?: unknown }
          | undefined
      )?.factory;
    expect(factoryOf(before)).toBeTypeOf("function");
    expect(factoryOf(after)).not.toBe(factoryOf(before));
  });
});

describe("the taskflow row and its env settings, pi.taskflow.sweepMax and pi.taskflow.reminderMode", () => {
  const taskflowMainFactory = () => {
    toggles.clear();
    toggles.set("taskflow.enabled", true);
    taskflowOptionsSeen.length = 0;
    const row = buildExtensionRegistrations({ extensionPath: "/ext" }).registrations.find(
      (r) => r.id === "@gigamori/pi-taskflow",
    )!;
    return row.buildFactory("main") as (pi: unknown) => unknown;
  };
  const mainEnvs = () =>
    taskflowOptionsSeen.filter((options) => options.mode === undefined).map((o) => o.env);

  it("sets the shared taskflow hook environment for main and child only", () => {
    toggles.clear();
    toggles.set("taskflow.enabled", true);
    taskflowOptionsSeen.length = 0;
    const sharedHost = {
      dataDir: "/shared",
      sessionsDir: "/shared/sessions",
      taskflowStateDir: "/shared/taskflow-state",
      scratchDir: () => "/shared/scratch/fixture",
      ownsSessionPath: () => false,
      createSettings: () => {
        throw new Error("settings were not requested");
      },
    };
    const { registrations } = buildExtensionRegistrations({ extensionPath: "/ext", sharedHost });
    const row = registrations.find((candidate) => candidate.id === "@gigamori/pi-taskflow")!;
    row.buildFactory("main")?.({} as never);
    row.buildFactory("child");
    expect(mainEnvs()).toEqual([
      {
        TASKFLOW_SWEEP_MAX: "50",
        TASKFLOW_GUIDELINES_REMINDER: "full",
        TASKFLOW_READONLY: "1",
        TASKFLOW_STATE_DIR: sharedHost.taskflowStateDir,
      },
    ]);
    expect(taskflowOptionsSeen.find((options) => options.mode === "child-ledger")?.env).toEqual(
      mainEnvs()[0],
    );
    const normal = taskflowMainFactory();
    normal({});
    expect(mainEnvs()).toEqual([
      { TASKFLOW_SWEEP_MAX: "50", TASKFLOW_GUIDELINES_REMINDER: "full" },
    ]);
  });

  it("builds the main instance only when pi instantiates the factory", () => {
    const factory = taskflowMainFactory();

    expect(factory).toBeTypeOf("function");
    expect(mainEnvs()).toEqual([]);
    factory({});
    expect(mainEnvs()).toEqual([
      { TASKFLOW_SWEEP_MAX: "50", TASKFLOW_GUIDELINES_REMINDER: "full" },
    ]);
  });

  it("reads the two env settings again each time pi instantiates the same main factory, which a plain /reload does", () => {
    const factory = taskflowMainFactory();

    factory({});
    toggles.set("taskflow.sweepMax", 7);
    toggles.set("taskflow.reminderMode", "manifest");
    factory({});
    toggles.set("taskflow.reminderMode", "full");
    factory({});

    expect(mainEnvs()).toEqual([
      { TASKFLOW_SWEEP_MAX: "50", TASKFLOW_GUIDELINES_REMINDER: "full" },
      { TASKFLOW_SWEEP_MAX: "7", TASKFLOW_GUIDELINES_REMINDER: "manifest" },
      { TASKFLOW_SWEEP_MAX: "7", TASKFLOW_GUIDELINES_REMINDER: "full" },
    ]);
  });

  it("leaves the two env settings out of the reload snapshot, so changing only them reloads the session without rebuilding the services", () => {
    taskflowMainFactory();
    expect(EXTENSION_TOGGLE_KEYS).not.toContain("taskflow.sweepMax");
    expect(EXTENSION_TOGGLE_KEYS).not.toContain("taskflow.reminderMode");
    const before = snapshotExtensionToggles();

    toggles.set("taskflow.sweepMax", 7);
    toggles.set("taskflow.reminderMode", "manifest");

    expect(snapshotExtensionToggles()).toEqual(before);
  });
});

describe("xml-wf decision row", () => {
  it("registers the tool in main without a toggle and excludes it from child sessions", () => {
    toggles.clear();
    const id = "local:xmlwf-decision";
    const built = buildExtensionRegistrations({});
    const row = built.registrations.find((entry) => entry.id === id)!;
    const registerTool = vi.fn<(tool: { name: string }) => void>();
    row.buildFactory("main")!({ registerTool } as never);
    expect(registerTool.mock.calls.map(([tool]) => tool.name)).toEqual(["xmlwf_present_decision"]);
    expect(row.childPolicy).toBe("excluded-host-bound");
    expect(row.buildFactory("child")).toBeUndefined();
    expect(built.childEntries.map((entry) => entry.id)).not.toContain(id);
  });
});

describe("ask-user row", () => {
  const ROW_ID = "local:ask-user";
  const askUser = vi.fn(async () => null);
  const askUserRow = (deps: Parameters<typeof buildExtensionRegistrations>[0] = { askUser }) => {
    const built = buildExtensionRegistrations(deps);
    return { built, row: built.registrations.find((r) => r.id === ROW_ID)! };
  };

  it("is a main-only row that stays out of the child set", () => {
    toggles.clear();
    toggles.set("askUser.enabled", true);
    const { built, row } = askUserRow();
    expect(row.childPolicy).toBe("excluded-host-bound");
    expect(row.buildFactory("main")).toBeTypeOf("function");
    expect(row.buildFactory("child")).toBeUndefined();
    expect(built.childEntries.map((e) => e.id)).not.toContain(ROW_ID);
  });

  it("has no main factory while both pi.askUser.enabled and pi.taskflow.enabled are off", () => {
    toggles.clear();
    expect(askUserRow().row.buildFactory("main")).toBeUndefined();
  });

  it("has a main factory when pi.taskflow.enabled is on, whatever pi.askUser.enabled says", () => {
    toggles.clear();
    toggles.set("taskflow.enabled", true);
    toggles.set("askUser.enabled", false);
    expect(askUserRow().row.buildFactory("main")).toBeTypeOf("function");
  });

  it("has no main factory without the host's askUser", () => {
    toggles.clear();
    toggles.set("askUser.enabled", true);
    expect(askUserRow({}).row.buildFactory("main")).toBeUndefined();
  });

  it("registers the ask_user tool with the host's askUser", async () => {
    toggles.clear();
    toggles.set("askUser.enabled", true);
    const tools: any[] = [];
    askUserRow().row.buildFactory("main")!({ registerTool: (t: any) => tools.push(t) } as any);
    expect(tools.map((t) => t.name)).toEqual(["ask_user"]);
    askUser.mockClear();
    await tools[0].execute("call-1", { questions: [] }, undefined, undefined, {
      sessionManager: { getSessionId: () => "s" },
    });
    expect(askUser).toHaveBeenCalledTimes(1);
  });

  it("is rebuilt on /reload when pi.askUser.enabled changes", () => {
    expect(EXTENSION_TOGGLE_KEYS).toContain("askUser.enabled");
  });

  it("gets askUser through the positional main factory builder", () => {
    toggles.clear();
    toggles.set("askUser.enabled", true);
    const build = getEnabledExtensionFactories as (...args: unknown[]) => unknown[];
    const without = build(...Array.from({ length: 18 })).length;
    const withHost = build(...Array.from({ length: 18 }), askUser).length;
    expect(withHost).toBe(without + 1);
  });
});

describe("llm-wiki in a shared host", () => {
  const LLM_WIKI_ID = "@gigamori/pi-llm-wiki";
  type WikiCalls = { opts: any[] };
  const wikiCalls = (): WikiCalls => {
    const g = globalThis as { __llmWikiCalls?: WikiCalls };
    g.__llmWikiCalls ??= { opts: [] };
    return g.__llmWikiCalls;
  };

  function fakeModuleDir(marker: string): string {
    const ext = mkdtempSync(join(tmpdir(), "llm-wiki-form-"));
    onTestFinished(() => rmSync(ext, { recursive: true, force: true }));
    const dir = join(ext, "dist", "node_modules", "@gigamori", "pi-llm-wiki", "dist");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "index.js"),
      `${marker}\nexport function createLlmWiki(opts) { globalThis.__llmWikiCalls.opts.push(opts); return () => {}; }\nexport default () => {};\n`,
    );
    return ext;
  }

  function sharedPolicy() {
    const root = mkdtempSync(join(tmpdir(), "llm-wiki-shared-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const readable = join(root, "readable");
    const wiki = join(readable, "wiki");
    const outside = join(root, "outside", "wiki");
    mkdirSync(wiki, { recursive: true });
    mkdirSync(outside, { recursive: true });
    const policy = createSharedHostPolicy(join(root, "data"), {
      workspaceFolders: [],
      writablePaths: [readable],
    });
    return { policy, wiki, outside };
  }

  async function preload(marker: string): Promise<void> {
    toggles.clear();
    wikiCalls().opts = [];
    preloadLlmWikiFactory(fakeModuleDir(marker));
    await awaitLlmWikiPreload();
    toggles.set("llmWiki.enabled", true);
  }

  it("offers the read-only builder only for the read-only form this host knows", () => {
    const seen: any[] = [];
    const createLlmWiki = (opts: unknown) => {
      seen.push(opts);
      return () => {};
    };
    const known = llmWikiBuildersOf({ createLlmWiki, LLM_WIKI_READ_ONLY_FORM: 1 }, () => "/agent");
    const isReadableRoot = () => true;
    known.readOnly?.(5000, { isReadableRoot, taskflowStateDir: "/state" });
    expect(seen).toEqual([
      {
        execTimeoutMs: 5000,
        agentDir: "/agent",
        readOnly: { isReadableRoot, taskflowStateDir: "/state" },
      },
    ]);
    for (const marker of [undefined, 0, 2, "1", true]) {
      expect(
        llmWikiBuildersOf({ createLlmWiki, LLM_WIKI_READ_ONLY_FORM: marker }, () => "/agent")
          .readOnly,
        `a module whose LLM_WIKI_READ_ONLY_FORM is ${String(marker)} must get no read-only builder`,
      ).toBeUndefined();
    }
    expect(
      llmWikiBuildersOf({ default: () => {}, LLM_WIKI_READ_ONLY_FORM: 1 }, () => "/agent").readOnly,
    ).toBeUndefined();
  });

  it("loads the read-only form with the host's readable roots and the taskflow state directory", async () => {
    await preload("export const LLM_WIKI_READ_ONLY_FORM = 1;");
    expect(llmWikiSharedForm()).toBe("read-only");
    const { policy, wiki, outside } = sharedPolicy();
    const { registrations } = buildExtensionRegistrations({ sharedHost: policy });
    const row = registrations.find((r) => r.id === LLM_WIKI_ID);
    expect(row?.buildFactory("main")).toBeDefined();
    expect(row?.buildFactory("child")).toBeDefined();
    expect(wikiCalls().opts.length).toBeGreaterThanOrEqual(2);
    for (const call of wikiCalls().opts) {
      expect(call.readOnly, "every llm-wiki factory of a shared host is read-only").toBeDefined();
    }
    const opts = wikiCalls().opts[0];
    expect(opts.readOnly.taskflowStateDir).toBe(policy.taskflowStateDir);
    expect(opts.readOnly.isReadableRoot(wiki)).toBe(true);
    expect(opts.readOnly.isReadableRoot(outside)).toBe(false);
    expect(opts.readOnly.isReadableRoot(join(wiki, "missing"))).toBe(false);
  });

  it("loads no llm-wiki in a shared host when the module does not state the read-only form", async () => {
    for (const marker of ["", "export const LLM_WIKI_READ_ONLY_FORM = 2;"]) {
      await preload(marker);
      expect(llmWikiSharedForm()).toBe("no-read-only-form");
      const { registrations } = buildExtensionRegistrations({ sharedHost: sharedPolicy().policy });
      const row = registrations.find((r) => r.id === LLM_WIKI_ID);
      expect(row?.buildFactory("main"), `marker "${marker}"`).toBeUndefined();
      expect(row?.buildFactory("child"), `marker "${marker}"`).toBeUndefined();
      expect(wikiCalls().opts).toEqual([]);
    }
  });

  it("keeps the full form outside a shared host and loads nothing while llm-wiki is off", async () => {
    await preload("");
    const row = buildExtensionRegistrations({}).registrations.find((r) => r.id === LLM_WIKI_ID);
    expect(row?.buildFactory("main")).toBeDefined();
    expect(wikiCalls().opts[0].readOnly).toBeUndefined();
    await preload("export const LLM_WIKI_READ_ONLY_FORM = 1;");
    toggles.set("llmWiki.enabled", false);
    const shared = buildExtensionRegistrations({ sharedHost: sharedPolicy().policy });
    expect(
      shared.registrations.find((r) => r.id === LLM_WIKI_ID)?.buildFactory("main"),
    ).toBeUndefined();
    expect(wikiCalls().opts).toEqual([]);
  });

  it("reports not-loaded when the module cannot be imported", async () => {
    const ext = mkdtempSync(join(tmpdir(), "llm-wiki-none-"));
    onTestFinished(() => rmSync(ext, { recursive: true, force: true }));
    toggles.clear();
    preloadLlmWikiFactory(ext);
    await awaitLlmWikiPreload();
    expect(llmWikiSharedForm()).toBe("not-loaded");
  });
});
