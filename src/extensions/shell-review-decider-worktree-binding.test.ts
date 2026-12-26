import * as path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";
import { answerWith, requestOf } from "./shell-review-decider-test-support.ts";

const vscodeState = vi.hoisted(() => ({
  folders: undefined as unknown,
  config: {} as Record<string, unknown>,
}));
const recorded = vi.hoisted(() => ({
  gitRoots: [] as string[][],
  scores: {} as Record<string, number>,
}));

vi.mock("vscode", () => ({
  workspace: {
    get workspaceFolders() {
      return vscodeState.folders;
    },
    getConfiguration: () => ({
      get: (k: string, d?: unknown) =>
        k in vscodeState.config
          ? vscodeState.config[k]
          : k === "workspaceSandbox.shellReviewEngine"
            ? "decider"
            : d,
    }),
  },
  window: { showWarningMessage: vi.fn() },
}));

vi.mock("@gigamori/pi-decision-models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gigamori/pi-decision-models")>();
  return { ...actual, classifyWithRole: vi.fn() };
});

vi.mock("./git-state.ts", () => ({
  collectGitState: vi.fn(async (roots: string[]) => {
    recorded.gitRoots.push([...roots]);
    return [];
  }),
  formatGitStateForPrompt: () => "GIT-STATE",
}));

const { classifyWithRole } = await import("@gigamori/pi-decision-models");
const { buildDeciderState } = await import("./shell-review-decider.ts");
const { QUESTION_META } = await import("./shell-review-questions.ts");
const { reviewShellCommand, SHELL_REVIEW_FLAGGED_HEADING } = await import("./shell-review.ts");
const { runBashPrepass } = await import("./bash-prepass.ts");
const { buildShellPreamble } = await import("./worktree-binding-guard.ts");
const { WorktreeBindingRegistry } = await import("./worktree-binding-registry.ts");

const SESSION_ID = "session-under-review";
const DRIVE_ROOT = process.platform === "win32" ? "C:\\" : "/";
const DRIVE_GIT = process.platform === "win32" ? "C:" : "";
const ROOT = path.join(DRIVE_ROOT, "w9", "root");
const BOUND = path.join(ROOT, "b");
const BUNDLED_ROOT = path.join(DRIVE_ROOT, "w9", "install");
const bundledCommand = `uv run --script "${path.join(BUNDLED_ROOT, "bin", "llmwiki")}" ingest wiki/x.md`;
const NODE_MODULES = path.join(process.cwd(), "node_modules");
const locate = (name: string) =>
  name === "tree-sitter-bash.wasm"
    ? path.join(NODE_MODULES, "tree-sitter-bash", name)
    : path.join(NODE_MODULES, "web-tree-sitter", name);

interface PathCheck {
  p: string;
  cwd: string;
  roots: string[];
}

function bindingTo(root: string) {
  return {
    kind: "bound" as const,
    root,
    commonDir: path.join(ROOT, "m", ".git"),
    gitDir: path.join(root, ".git"),
    branch: "b",
  };
}

function registryWith(
  state: Parameters<InstanceType<typeof WorktreeBindingRegistry>["register"]>[1] | undefined,
) {
  const registry = new WorktreeBindingRegistry();
  if (state) registry.register(SESSION_ID, state, {});
  return registry;
}

function makeCtx(confirm = vi.fn().mockResolvedValue(true)) {
  return {
    cwd: ROOT,
    hasUI: true,
    ui: { confirm },
    sessionManager: {
      getSessionName: () => "test-session",
      getSessionId: () => SESSION_ID,
    },
  };
}

function deciderStates(): string[] {
  return vi.mocked(classifyWithRole).mock.calls.map((call) => requestOf(call).state);
}

const redirectPrepass = (command: string) => ({
  input: command,
  run: (input: string) => runBashPrepass(input, locate),
});

function makePathCheck() {
  const checks: PathCheck[] = [];
  const isPathAllowed = (p: string, cwd: string, roots: string[]) => {
    checks.push({ p, cwd, roots });
    const rel = path.relative(roots[0]!, path.resolve(cwd, p));
    return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  return { checks, isPathAllowed };
}

beforeEach(() => {
  recorded.gitRoots.length = 0;
  recorded.scores = { v1: 0.1, v2: 0.1 };
  vi.mocked(classifyWithRole).mockReset();
  vi.mocked(classifyWithRole).mockImplementation(async (...args) =>
    answerWith({ ...recorded.scores })(...args),
  );
  vscodeState.folders = [{ name: "root", uri: { fsPath: ROOT } }];
  vscodeState.config = {};
});

describe("reviewShellCommand for a session bound to a worktree", () => {
  it("runs the decider, the relative path check and the git state in the worktree", async () => {
    const command = "echo a > ../x";
    const { checks, isPathAllowed } = makePathCheck();
    const result = await reviewShellCommand({
      command,
      rawCommand: command,
      toolName: "bash",
      toolCallId: "call-1",
      allowedRoots: [ROOT],
      bundledRoots: [],
      mode: "single",
      ctx: makeCtx() as never,
      isPathAllowed,
      dialect: "bash",
      worktree: { readout: registryWith(() => bindingTo(BOUND)) },
      prepass: redirectPrepass(command),
    });
    expect(result).toBeUndefined();
    expect(deciderStates()).toEqual([buildDeciderState(command, BOUND, "GIT-STATE")]);
    expect(checks).toEqual([{ p: "../x", cwd: BOUND, roots: [ROOT] }]);
    expect(recorded.gitRoots).toEqual([[ROOT, BOUND]]);
  });

  it("does not add the worktree to the git state twice when it is a workspace folder", async () => {
    vscodeState.folders = [
      { name: "root", uri: { fsPath: ROOT } },
      { name: "b", uri: { fsPath: BOUND } },
    ];
    await reviewShellCommand({
      command: "ls",
      rawCommand: "ls",
      toolName: "bash",
      toolCallId: "call-1",
      allowedRoots: [ROOT],
      bundledRoots: [],
      mode: "multi",
      ctx: makeCtx() as never,
      isPathAllowed: makePathCheck().isPathAllowed,
      dialect: "bash",
      worktree: { readout: registryWith(() => bindingTo(BOUND)) },
    });
    expect(recorded.gitRoots).toEqual([[ROOT, BOUND]]);
  });

  it("collects the git state of the worktree when no workspace folder is open", async () => {
    vscodeState.folders = undefined;
    await reviewShellCommand({
      command: "ls",
      rawCommand: "ls",
      toolName: "bash",
      toolCallId: "call-1",
      allowedRoots: [ROOT],
      bundledRoots: [],
      mode: "no-folder",
      ctx: makeCtx() as never,
      isPathAllowed: makePathCheck().isPathAllowed,
      dialect: "bash",
      worktree: { readout: registryWith(() => bindingTo(BOUND)) },
    });
    expect(recorded.gitRoots).toEqual([[BOUND]]);
  });

  it("collects no git state for a session with no binding when no workspace folder is open", async () => {
    vscodeState.folders = undefined;
    await reviewShellCommand({
      command: "ls",
      rawCommand: "ls",
      toolName: "bash",
      toolCallId: "call-1",
      allowedRoots: [ROOT],
      bundledRoots: [],
      mode: "no-folder",
      ctx: makeCtx() as never,
      isPathAllowed: makePathCheck().isPathAllowed,
      dialect: "bash",
      worktree: { readout: registryWith(() => ({ kind: "none" as const })) },
    });
    expect(recorded.gitRoots).toEqual([]);
  });

  it("hands the decider the command as it runs, with the line that moves the shell", async () => {
    const command = `${buildShellPreamble("bash", BOUND)}cat ../x`;
    await reviewShellCommand({
      command,
      rawCommand: command,
      toolName: "bash",
      toolCallId: "call-1",
      allowedRoots: [ROOT],
      bundledRoots: [],
      mode: "single",
      ctx: makeCtx() as never,
      isPathAllowed: makePathCheck().isPathAllowed,
      dialect: "bash",
      worktree: { readout: registryWith(() => bindingTo(BOUND)) },
    });
    expect(deciderStates()).toEqual([buildDeciderState(command, BOUND, "GIT-STATE")]);
  });

  it.each([
    ["a session that is not registered", registryWith(undefined)],
    ["a session with no binding", registryWith(() => ({ kind: "none" as const }))],
  ])("works from the session's own directory for %s", async (_name, readout) => {
    const command = "echo a > ../x";
    const { checks, isPathAllowed } = makePathCheck();
    const result = await reviewShellCommand({
      command,
      rawCommand: command,
      toolName: "bash",
      toolCallId: "call-1",
      allowedRoots: [ROOT],
      bundledRoots: [],
      mode: "single",
      ctx: makeCtx() as never,
      isPathAllowed,
      dialect: "bash",
      worktree: { readout },
      prepass: redirectPrepass(command),
    });
    expect(result?.block).toBe(true);
    expect(deciderStates()).toEqual([buildDeciderState(command, ROOT, "GIT-STATE")]);
    expect(checks).toEqual([{ p: "../x", cwd: ROOT, roots: [ROOT] }]);
    expect(recorded.gitRoots).toEqual([[ROOT]]);
  });

  it("works from the session's own directory when no worktree argument is given", async () => {
    const command = "echo a > ../x";
    const { checks, isPathAllowed } = makePathCheck();
    const result = await reviewShellCommand({
      command,
      rawCommand: command,
      toolName: "bash",
      toolCallId: "call-1",
      allowedRoots: [ROOT],
      bundledRoots: [],
      mode: "single",
      ctx: makeCtx() as never,
      isPathAllowed,
      dialect: "bash",
      prepass: redirectPrepass(command),
    });
    expect(result?.block).toBe(true);
    expect(deciderStates()).toEqual([buildDeciderState(command, ROOT, "GIT-STATE")]);
    expect(requestOf(vi.mocked(classifyWithRole).mock.calls[0]!).signal?.aborted).toBe(true);
    expect(checks.map((c) => c.cwd)).toEqual([ROOT]);
    expect(recorded.gitRoots).toEqual([[ROOT]]);
  });
});

describe("the pre-pass for a session bound to a worktree", () => {
  const AGENT_DIR = path.join(DRIVE_ROOT, "w9", "agent");
  const ELSEWHERE = path.join(DRIVE_ROOT, "w9", "elsewhere");

  it.each([
    ["single", [{ name: "root", uri: { fsPath: ROOT } }], [ROOT], BOUND],
    [
      "multi",
      [
        { name: "root", uri: { fsPath: ROOT } },
        { name: "other", uri: { fsPath: path.join(DRIVE_ROOT, "w9", "other") } },
      ],
      [ROOT, path.join(DRIVE_ROOT, "w9", "other")],
      BOUND,
    ],
    ["no-folder", undefined, [AGENT_DIR], ELSEWHERE],
  ] as const)(
    "does not check the line that moves the shell as a path in a %s session",
    async (mode, folders, roots, boundTo) => {
      vscodeState.folders = folders;
      const { checks, isPathAllowed } = makePathCheck();
      const confirm = vi.fn().mockResolvedValue(true);
      const command = `${buildShellPreamble("bash", boundTo)}ls`;
      const result = await reviewShellCommand({
        command,
        rawCommand: command,
        toolName: "bash",
        toolCallId: "call-1",
        allowedRoots: [...roots],
        bundledRoots: [],
        mode,
        ctx: makeCtx(confirm) as never,
        isPathAllowed,
        dialect: "bash",
        worktree: { readout: registryWith(() => bindingTo(boundTo)), exemptionCommand: "ls" },
        prepass: { input: "ls", run: (input) => runBashPrepass(input, locate) },
      });
      expect(result).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
      expect(checks).toEqual([]);
    },
  );

  it("would block a no-folder session if the line that moves the shell were parsed", async () => {
    vscodeState.folders = undefined;
    const { isPathAllowed } = makePathCheck();
    const command = `${buildShellPreamble("bash", ELSEWHERE)}ls`;
    const result = await reviewShellCommand({
      command,
      rawCommand: command,
      toolName: "bash",
      toolCallId: "call-1",
      allowedRoots: [AGENT_DIR],
      bundledRoots: [],
      mode: "no-folder",
      ctx: makeCtx() as never,
      isPathAllowed,
      dialect: "bash",
      worktree: { readout: registryWith(() => bindingTo(ELSEWHERE)), exemptionCommand: "ls" },
      prepass: { input: command, run: (input) => runBashPrepass(input, locate) },
    });
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("outside allowed roots");
    expect(result?.reason).toContain(ELSEWHERE.replaceAll("\\", "/"));
  });
});

describe("the bundled-tooling exemption for a session bound to a worktree", () => {
  function review(exemptionCommand: string | undefined) {
    recorded.scores = { v1: 0.9 };
    const confirm = vi.fn().mockResolvedValue(true);
    const { checks, isPathAllowed } = makePathCheck();
    const reviewed = `${buildShellPreamble("bash", BOUND)}${bundledCommand}`;
    const result = reviewShellCommand({
      command: reviewed,
      rawCommand: reviewed,
      toolName: "bash",
      toolCallId: "call-1",
      allowedRoots: [ROOT],
      bundledRoots: [BUNDLED_ROOT],
      mode: "single",
      ctx: makeCtx(confirm) as never,
      isPathAllowed,
      dialect: "bash",
      worktree: { readout: registryWith(() => bindingTo(BOUND)), exemptionCommand },
      prepass: {
        input: exemptionCommand ?? reviewed,
        run: (input) => runBashPrepass(input, locate),
      },
    });
    return { confirm, checks, result };
  }

  it("skips the confirmation when the exemption is judged without the line that moves the shell", async () => {
    const { confirm, checks, result } = review(bundledCommand);
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
    expect(checks).toEqual([
      { p: path.join(BUNDLED_ROOT, "bin", "llmwiki"), cwd: BOUND, roots: [BUNDLED_ROOT] },
    ]);
  });

  it("asks for confirmation when the exemption is judged on the string with that line", async () => {
    const { confirm, result } = review(undefined);
    expect(await result).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
    const [title, body] = confirm.mock.calls[0] as [string, string];
    expect(title).toBe(SHELL_REVIEW_FLAGGED_HEADING);
    expect(body).toContain(QUESTION_META.v1!.reason);
  });
});
