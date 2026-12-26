import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";
import { buildShellPreamble } from "./worktree-binding-guard.ts";
import { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";

vi.mock("vscode", () => {
  const state: { folders: unknown; config: Record<string, unknown> } = {
    folders: undefined,
    config: {},
  };
  return {
    workspace: {
      get workspaceFolders() {
        return state.folders;
      },
      getConfiguration: () => ({
        get: (k: string, d?: unknown) => (k in state.config ? state.config[k] : d),
      }),
    },
    extensions: { getExtension: () => undefined },
    __setWorkspace: (folders: unknown, config: Record<string, unknown> = {}) => {
      state.folders = folders;
      state.config = config;
    },
  };
});

vi.mock("@earendil-works/pi-coding-agent", () => ({
  getAgentDir: () => path.join("C:", "agent"),
  getShellConfig: () => ({ shell: "C:\\Program Files\\Git\\bin\\bash.exe", args: ["-c"] }),
}));

const reviewCalls = vi.hoisted(
  () =>
    [] as {
      command: string;
      rawCommand: string;
      toolName: string;
      toolCallId: string;
      dialect: string;
      worktree: unknown;
      prepassInput: string | undefined;
      prepassRun: ((input: string) => Promise<{ status: string }>) | undefined;
      accessRoots: unknown;
    }[],
);

vi.mock("./shell-review.ts", () => ({
  fetchMsysMountInfo: () => Promise.resolve(null),
  reviewShellCommand: ({
    command,
    rawCommand,
    toolName,
    toolCallId,
    dialect,
    worktree,
    prepass,
    accessRoots,
  }: {
    command: string;
    rawCommand: string;
    toolName: string;
    toolCallId: string;
    dialect: string;
    worktree: unknown;
    prepass?: { input: string; run: (input: string) => Promise<{ status: string }> };
    accessRoots?: unknown;
  }) => {
    reviewCalls.push({
      command,
      rawCommand,
      toolName,
      toolCallId,
      dialect,
      worktree,
      prepassInput: prepass?.input,
      prepassRun: prepass?.run,
      accessRoots,
    });
    return Promise.resolve(undefined);
  },
}));

const { createWorkspaceSandboxExtension } = await import("./workspace-sandbox.ts");
const vscodeMock = (await import("vscode")) as unknown as {
  __setWorkspace: (folders: unknown, config?: Record<string, unknown>) => void;
};

const SESSION_ID = "session-in-sandbox";
const ROOT = path.join("C:", "w9", "root");
const BOUND = path.join(ROOT, "b");
const BODY = 'uv run --script "C:\\install\\bin\\llmwiki" ingest wiki/x.md';

function start(options: {
  registry?: WorktreeBindingRegistry;
  shellCommandPrefix?: string;
  ctx?: object;
  accessRules?: () => readonly never[];
}) {
  vscodeMock.__setWorkspace([{ name: "root", uri: { fsPath: ROOT } }], {
    "workspaceSandbox.shellReview": true,
  });
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  createWorkspaceSandboxExtension({
    worktreeBindings: options.registry,
    accessRules: options.accessRules,
  })({
    on: (name: string, handler: (event: unknown, ctx: unknown) => Promise<unknown>) => {
      handlers[name] = handler;
    },
    getSettings: () => ({ shellCommandPrefix: options.shellCommandPrefix }),
  } as never);
  const ctx = options.ctx ?? { cwd: ROOT, sessionManager: { getSessionId: () => SESSION_ID } };
  return {
    call: (toolName: string, command: string) =>
      handlers.tool_call!({ toolName, toolCallId: "tc-1", input: { command } }, ctx),
  };
}

function registryWith(state: Parameters<WorktreeBindingRegistry["register"]>[1]) {
  const registry = new WorktreeBindingRegistry();
  registry.register(SESSION_ID, state, {});
  return registry;
}

const bound = () => ({
  kind: "bound" as const,
  root: BOUND,
  commonDir: path.join(ROOT, "m", ".git"),
  gitDir: path.join(BOUND, ".git"),
  branch: "b",
});

afterEach(() => {
  reviewCalls.length = 0;
  vscodeMock.__setWorkspace(undefined);
});

describe("workspace-sandbox hands shell-review the working place of a bound session", () => {
  it("gives the string without the line that moves the shell as the exemption string", async () => {
    const registry = registryWith(bound);
    await start({ registry }).call("bash", `${buildShellPreamble("bash", BOUND)}${BODY}`);
    expect(reviewCalls).toHaveLength(1);
    expect(reviewCalls[0]!.command).toBe(`${buildShellPreamble("bash", BOUND)}${BODY}`);
    expect(reviewCalls[0]!.worktree).toEqual({ readout: registry, exemptionCommand: BODY });
    expect(reviewCalls[0]!.prepassInput).toBe(BODY);
    expect(reviewCalls[0]!.rawCommand).toBe(`${buildShellPreamble("bash", BOUND)}${BODY}`);
    expect(reviewCalls[0]!.toolName).toBe("bash");
    expect(reviewCalls[0]!.toolCallId).toBe("tc-1");
  });

  it("puts shellCommandPrefix in front of the exemption string and of the reviewed string", async () => {
    const registry = registryWith(bound);
    await start({ registry, shellCommandPrefix: "export A=1" }).call(
      "bash",
      `${buildShellPreamble("bash", BOUND)}${BODY}`,
    );
    expect(reviewCalls[0]!.command).toBe(`export A=1\n${buildShellPreamble("bash", BOUND)}${BODY}`);
    expect(reviewCalls[0]!.worktree).toEqual({
      readout: registry,
      exemptionCommand: `export A=1\n${BODY}`,
    });
    expect(reviewCalls[0]!.prepassInput).toBe(`export A=1\n${BODY}`);
    expect(reviewCalls[0]!.rawCommand).toBe(`${buildShellPreamble("bash", BOUND)}${BODY}`);
  });

  it("gives no exemption string for a powershell command", async () => {
    const registry = registryWith(bound);
    await start({ registry }).call(
      "powershell",
      `${buildShellPreamble("powershell", BOUND)}Get-Date`,
    );
    expect(reviewCalls[0]!.dialect).toBe("powershell");
    expect(reviewCalls[0]!.worktree).toEqual({ readout: registry, exemptionCommand: undefined });
    expect(reviewCalls[0]!.prepassInput).toBeUndefined();
    expect(reviewCalls[0]!.toolName).toBe("powershell");
  });

  it("gives no exemption string when the session has no binding", async () => {
    const registry = registryWith(() => ({ kind: "none" as const }));
    await start({ registry }).call("bash", BODY);
    expect(reviewCalls[0]!.worktree).toEqual({ readout: registry, exemptionCommand: undefined });
    expect(reviewCalls[0]!.prepassInput).toBe(BODY);
  });

  it("warns once per session and notifies once per process when the parser cannot load", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const notify = vi.fn();
      const ctx = {
        cwd: ROOT,
        hasUI: true,
        ui: { notify },
        sessionManager: { getSessionId: () => SESSION_ID },
      };
      const parserWarnings = () =>
        warn.mock.calls.filter((c) => String(c[0]).includes("command parser unavailable")).length;

      await start({ ctx }).call("bash", "ls");
      const firstSession = reviewCalls[0]!.prepassRun!;
      expect((await firstSession("ls")).status).toBe("unavailable");
      expect((await firstSession("ls")).status).toBe("unavailable");
      expect(parserWarnings()).toBe(1);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(String(notify.mock.calls[0]![0])).toContain("llm-wiki");

      await start({ ctx }).call("bash", "ls");
      expect((await reviewCalls[1]!.prepassRun!("ls")).status).toBe("unavailable");
      expect(parserWarnings()).toBe(2);
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("gives no worktree argument when no registry was given", async () => {
    await start({}).call("bash", BODY);
    expect(reviewCalls[0]!.worktree).toBeUndefined();
    expect(reviewCalls[0]!.prepassInput).toBe(BODY);
  });
});

describe("workspace-sandbox hands shell-review the access rules in effect", () => {
  it("reads the access rules at each bash and powershell call and passes what it read", async () => {
    const first = [] as never[];
    const second = [] as never[];
    const reads = [first, second];
    const accessRules = vi.fn(() => reads.shift() ?? []);
    const sandbox = start({ accessRules });
    await sandbox.call("bash", "ls");
    await sandbox.call("powershell", "Get-Date");
    expect(accessRules).toHaveBeenCalledTimes(2);
    expect(reviewCalls[0]!.accessRoots).toBe(first);
    expect(reviewCalls[1]!.accessRoots).toBe(second);
  });

  it("passes an empty list when no reader was given", async () => {
    await start({}).call("bash", "ls");
    expect(reviewCalls[0]!.accessRoots).toEqual([]);
  });
});
