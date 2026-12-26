import * as path from "node:path";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import "../vscode-platform.ts";
import type { CheckpointBridge, CheckpointOutlook } from "../checkpoint-manager.ts";
import type { RepoGitState } from "./git-state.ts";
import { answerWith, requestOf } from "./shell-review-decider-test-support.ts";

const vscodeState = vi.hoisted(() => ({
  folders: undefined as unknown,
  config: {} as Record<string, unknown>,
}));
const recorded = vi.hoisted(() => ({
  gitRoots: [] as string[][],
  states: [] as unknown[],
  alone: [] as unknown[],
  scores: {} as Record<string, number>,
  events: [] as string[],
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
    return roots.length === 1 && recorded.gitRoots.length > 1 ? recorded.alone : recorded.states;
  }),
  formatGitStateForPrompt: () => "GIT-STATE",
}));

const { classifyWithRole } = await import("@gigamori/pi-decision-models");
const { FAILED_GIT_STATE_RULE, QUESTION_META } = await import("./shell-review-questions.ts");
const { reviewShellCommand, SHELL_REVIEW_FLAGGED_HEADING } = await import("./shell-review.ts");
const { runBashPrepass } = await import("./bash-prepass.ts");

const SESSION_ID = "session-under-review";
const REVIEW_TITLE = SHELL_REVIEW_FLAGGED_HEADING;
const DRIVE_ROOT = process.platform === "win32" ? "C:\\" : "/";
const DRIVE_GIT = process.platform === "win32" ? "C:" : "";
const ROOT = path.join(DRIVE_ROOT, "w9", "root");
const ROOT_GIT = `${DRIVE_GIT}/w9/root`;
const SUBDIR = path.join(ROOT, "pkg");
const NODE_MODULES = path.join(process.cwd(), "node_modules");
const locate = (name: string) =>
  name === "tree-sitter-bash.wasm"
    ? path.join(NODE_MODULES, "tree-sitter-bash", name)
    : path.join(NODE_MODULES, "web-tree-sitter", name);

const REPO_STATE = {
  root: ROOT_GIT,
  isRepo: true,
  dirty: true,
  failed: false,
  entries: ["M  a.ts"],
  truncated: 0,
} satisfies RepoGitState;

const WILL_SNAPSHOT_FACT =
  `Git Checkpoint: enabled for ${ROOT_GIT}. If this command is allowed, a snapshot of that ` +
  `working tree is taken immediately before it runs and can be restored afterwards. The ` +
  `snapshot holds the files of ${ROOT_GIT}'s working tree, tracked and untracked. It does NOT ` +
  `hold: gitignored files; the contents of nested git repositories inside ${ROOT_GIT}; the ` +
  `.git directory itself; anything that exists only in git's object database (stashes, ` +
  `reflog, branches, commits); anything outside ${ROOT_GIT}. Uncommitted changes to files ` +
  `under ${ROOT_GIT} are therefore recoverable from the snapshot. The snapshot does not ` +
  `protect the excluded items: judge a command's effect on them as you would without this ` +
  `Git Checkpoint fact. ` +
  `The snapshot is stored as a commit in ${ROOT_GIT}'s own repository, so under R1 it is git ` +
  `history that can restore the files it holds; it has no bearing on R2.`;

function makeBridge(
  outlook: CheckpointOutlook | Error,
  ensure: Awaited<ReturnType<CheckpointBridge["ensure"]>> | Error = {
    taken: true,
    id: "cp1",
    root: ROOT_GIT,
    fresh: true,
  },
) {
  return {
    outlook: vi.fn(async () => {
      recorded.events.push("outlook");
      if (outlook instanceof Error) throw outlook;
      return outlook;
    }),
    ensure: vi.fn(async () => {
      recorded.events.push("ensure");
      if (ensure instanceof Error) throw ensure;
      return ensure;
    }),
  } satisfies CheckpointBridge;
}

type Confirm = Mock<(title: string, body: string) => Promise<boolean>>;

function makeConfirm(answer = true): Confirm {
  return vi.fn<(title: string, body: string) => Promise<boolean>>().mockResolvedValue(answer);
}

function makeCtx(confirm: Confirm = makeConfirm(), cwd = ROOT) {
  return {
    cwd,
    hasUI: true,
    ui: { confirm },
    sessionManager: {
      getSessionName: () => "test-session",
      getSessionId: () => SESSION_ID,
    },
  };
}

function gitBlockOf(state: string): string | undefined {
  const head = state.indexOf("\n\n");
  const tail = state.indexOf("\n\nCommand:\n");
  return head === tail ? undefined : state.slice(head + 2, tail);
}

function deciderRequest(index = 0) {
  return requestOf(vi.mocked(classifyWithRole).mock.calls[index]!);
}

function deciderGitStates(): (string | undefined)[] {
  return vi.mocked(classifyWithRole).mock.calls.map((call) => gitBlockOf(requestOf(call).state));
}

function hitText(qid: keyof typeof QUESTION_META, score = "0.900") {
  return `${QUESTION_META[qid]!.reason} (score ${score}, threshold 0.4)`;
}

const insideRoots = (p: string, cwd: string, roots: string[]) => {
  const rel = path.relative(roots[0]!, path.resolve(cwd, p));
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

function review(
  bridge: CheckpointBridge | undefined,
  over: {
    confirm?: Confirm;
    command?: string;
    dialect?: "bash" | "powershell";
    cwd?: string;
    prepass?: boolean;
  } = {},
) {
  const confirm = over.confirm ?? makeConfirm();
  const command = over.command ?? "git reset --hard";
  const result = reviewShellCommand({
    command: `PREFIX ${command}`,
    rawCommand: command,
    toolName: over.dialect === "powershell" ? "powershell" : "bash",
    toolCallId: "call-7",
    allowedRoots: [ROOT],
    bundledRoots: [],
    mode: "single",
    ctx: makeCtx(confirm, over.cwd) as never,
    isPathAllowed: insideRoots,
    dialect: over.dialect ?? "bash",
    checkpoint: bridge,
    prepass: over.prepass
      ? { input: command, run: (input) => runBashPrepass(input, locate) }
      : undefined,
  });
  return { confirm, result };
}

beforeEach(() => {
  recorded.gitRoots.length = 0;
  recorded.events.length = 0;
  recorded.states = [REPO_STATE];
  recorded.alone = [];
  recorded.scores = { v1: 0.1, v2: 0.1 };
  vi.mocked(classifyWithRole).mockReset();
  vi.mocked(classifyWithRole).mockImplementation(async (...args) => {
    recorded.events.push("decider");
    return answerWith({ ...recorded.scores })(...args);
  });
  vscodeState.folders = [{ name: "root", uri: { fsPath: ROOT } }];
  vscodeState.config = {};
});

describe("reviewShellCommand with a Git Checkpoint bridge: the fact", () => {
  it("matches the will_snapshot fact the eval corpus sends (shell-review-eval-shared.ts)", async () => {
    const { checkpointWillSnapshotFact } = await import("./shell-review-eval-shared.ts");
    expect(checkpointWillSnapshotFact(ROOT_GIT)).toBe(WILL_SNAPSHOT_FACT);
  });

  it("appends the will_snapshot fact to the end of the Git state block", async () => {
    const bridge = makeBridge({ kind: "will_snapshot", root: ROOT_GIT });
    await review(bridge).result;
    expect(deciderGitStates()).toEqual([`GIT-STATE\n\n${WILL_SNAPSHOT_FACT}`]);
    expect(deciderRequest().state).toBe(
      `CWD (context only — do NOT resolve paths yourself): ${ROOT_GIT}\n\nGIT-STATE\n\n${WILL_SNAPSHOT_FACT}\n\nCommand:\nPREFIX git reset --hard`,
    );
  });

  it("passes the session id, tool name, raw command (no prefix) and the workplace state to outlook", async () => {
    const bridge = makeBridge({ kind: "none", reason: "disabled" });
    await review(bridge).result;
    expect(bridge.outlook).toHaveBeenCalledTimes(1);
    expect(bridge.outlook).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      toolName: "bash",
      rawCommand: "git reset --hard",
      workplaceGitState: REPO_STATE,
    });
  });

  it("appends the turn_snapshot_exists fact with the local clock time of the snapshot", async () => {
    const takenAt = new Date(2026, 10, 17, 9, 5, 7).getTime();
    const bridge = makeBridge({
      kind: "turn_snapshot_exists",
      root: ROOT_GIT,
      id: "cp0",
      takenAt,
    });
    await review(bridge).result;
    expect(deciderGitStates()).toEqual([
      `GIT-STATE\n\nGit Checkpoint: a snapshot of ${ROOT_GIT} was taken at 09:05:07 before the ` +
        `first file-modifying tool of this turn. It holds the files of ${ROOT_GIT}'s working ` +
        `tree as of that moment, tracked and untracked. It does NOT hold: gitignored files; the ` +
        `contents of nested git repositories inside ${ROOT_GIT}; the .git directory itself; ` +
        `anything that exists only in git's object database (stashes, reflog, branches, ` +
        `commits); anything outside ${ROOT_GIT}. The snapshot does not protect the excluded ` +
        `items: judge a command's effect on them as you would without this Git Checkpoint ` +
        `fact. Changes made since then by this turn's tools ` +
        `are not in it, and the Git state above does not say which of its uncommitted changes ` +
        `were made since then. The snapshot is stored as a commit in ${ROOT_GIT}'s own ` +
        `repository, so under R1 it is git history that can restore the files it held at that ` +
        `moment; it has no bearing on R2.`,
    ]);
  });

  it("adds nothing when the outlook is none", async () => {
    const bridge = makeBridge({ kind: "none", reason: "git_internals" });
    const { confirm, result } = review(bridge, { command: "rm -rf .git" });
    expect(await result).toBeUndefined();
    expect(deciderGitStates()).toEqual(["GIT-STATE"]);
    expect(bridge.ensure).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("without a bridge the decider sees the Git state block alone and nothing is asked", async () => {
    const { confirm, result } = review(undefined);
    expect(await result).toBeUndefined();
    expect(deciderGitStates()).toEqual(["GIT-STATE"]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("gives no fact and calls neither outlook nor ensure when there is no Git state block", async () => {
    vscodeState.folders = undefined;
    const bridge = makeBridge({ kind: "will_snapshot", root: ROOT_GIT });
    const { result } = review(bridge);
    expect(await result).toBeUndefined();
    expect(deciderGitStates()).toEqual([undefined]);
    expect(bridge.outlook).not.toHaveBeenCalled();
    expect(bridge.ensure).not.toHaveBeenCalled();
  });

  it("reads a throwing outlook as no fact and does not call ensure", async () => {
    const bridge = makeBridge(new Error("boom"));
    const { confirm, result } = review(bridge);
    expect(await result).toBeUndefined();
    expect(deciderGitStates()).toEqual(["GIT-STATE"]);
    expect(bridge.ensure).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("ignores the bridge for a powershell command", async () => {
    const bridge = makeBridge({ kind: "will_snapshot", root: ROOT_GIT });
    const { result } = review(bridge, { dialect: "powershell" });
    expect(await result).toBeUndefined();
    expect(deciderGitStates()).toEqual(["GIT-STATE"]);
    expect(bridge.outlook).not.toHaveBeenCalled();
    expect(bridge.ensure).not.toHaveBeenCalled();
  });
});

describe("reviewShellCommand with a Git Checkpoint bridge: the working place state", () => {
  it("uses the collected state whose root is the working place, with no extra probe", async () => {
    const other = { ...REPO_STATE, root: `${DRIVE_GIT}/w9/other` };
    recorded.states = [other, REPO_STATE];
    const bridge = makeBridge({ kind: "none", reason: "disabled" });
    await review(bridge).result;
    expect(recorded.gitRoots).toEqual([[ROOT]]);
    expect(bridge.outlook).toHaveBeenCalledWith(
      expect.objectContaining({ workplaceGitState: REPO_STATE }),
    );
  });

  it("probes the working place on its own when it is a subdirectory of its repo", async () => {
    vscodeState.folders = [{ name: "pkg", uri: { fsPath: SUBDIR } }];
    recorded.states = [REPO_STATE];
    recorded.alone = [REPO_STATE];
    const bridge = makeBridge({ kind: "none", reason: "disabled" });
    await review(bridge, { cwd: SUBDIR }).result;
    expect(recorded.gitRoots).toEqual([[SUBDIR], [SUBDIR]]);
    expect(bridge.outlook).toHaveBeenCalledWith(
      expect.objectContaining({ workplaceGitState: REPO_STATE }),
    );
  });

  it("passes no state when the working place has none", async () => {
    recorded.states = [{ ...REPO_STATE, root: `${DRIVE_GIT}/w9/other` }];
    recorded.alone = [];
    const bridge = makeBridge({ kind: "none", reason: "no_git_state" });
    await review(bridge).result;
    expect(bridge.outlook).toHaveBeenCalledWith(
      expect.objectContaining({ workplaceGitState: undefined }),
    );
  });
});

describe("reviewShellCommand with a Git Checkpoint bridge: ensure before allow", () => {
  const WILL: CheckpointOutlook = { kind: "will_snapshot", root: ROOT_GIT };

  it("awaits ensure after the decider, with the raw command and tool call id, then allows without a dialog", async () => {
    const bridge = makeBridge(WILL);
    const { confirm, result } = review(bridge);
    expect(await result).toBeUndefined();
    expect(recorded.events).toEqual(["outlook", "decider", "ensure"]);
    expect(bridge.ensure).toHaveBeenCalledTimes(1);
    expect(bridge.ensure).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      toolName: "bash",
      rawCommand: "git reset --hard",
      toolCallId: "call-7",
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks when the snapshot was not fresh (a sibling took it first)", async () => {
    const bridge = makeBridge(WILL, { taken: true, id: "cp1", root: ROOT_GIT, fresh: false });
    const { confirm, result } = review(bridge);
    expect(await result).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
    const [title, body] = confirm.mock.calls[0] as [string, string];
    expect(title).toBe(REVIEW_TITLE);
    expect(body).toContain("git reset --hard");
    expect(body).toContain(
      "The review relied on a Git Checkpoint that could not be taken as described: " +
        "another tool call of this turn took the snapshot first",
    );
  });

  it("asks with ensure's reason when no snapshot was taken, and blocks when refused", async () => {
    const bridge = makeBridge(WILL, { taken: false, reason: "initialization_required" });
    const confirm = makeConfirm(false);
    const { result } = review(bridge, { confirm });
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
    const [, body] = confirm.mock.calls[0] as [string, string];
    expect(body).toContain(
      "The review relied on a Git Checkpoint that could not be taken as described: " +
        "taking it would first need git to be set up in this folder (Initialize git here?), " +
        "which the review does not do",
    );
  });

  it.each([
    "disabled",
    "not_mutating",
    "git_internals",
    "no_session",
    "not_writable",
    "initialization_required",
    "snapshot_failed_this_turn",
    "snapshot_not_taken",
  ] as const)("words ensure's %s reason as a sentence, not as its identifier", async (reason) => {
    const bridge = makeBridge(WILL, { taken: false, reason });
    const { confirm, result } = review(bridge);
    await result;
    const [, body] = confirm.mock.calls[0] as [string, string];
    expect(body).toContain("could not be taken as described: ");
    expect(body).not.toContain(reason);
  });

  it("puts the command ahead of the note and nothing else in the dialog", async () => {
    const bridge = makeBridge(WILL, { taken: false, reason: "snapshot_not_taken" });
    const { confirm, result } = review(bridge);
    await result;
    expect(confirm).toHaveBeenCalledTimes(1);
    const [, body] = confirm.mock.calls[0] as [string, string];
    expect(body).toBe(
      "PREFIX git reset --hard\n\n" +
        "The review relied on a Git Checkpoint that could not be taken as described: " +
        "Git Checkpoint refused or failed to take it (its warning names the cause)",
    );
  });

  it("asks about an access hit first and about a failed ensure in a second dialog", async () => {
    recorded.scores = { v1: 0.1, f3_out: 0.9 };
    const bridge = makeBridge(WILL, { taken: false, reason: "snapshot_not_taken" });
    const { confirm, result } = review(bridge);
    expect(await result).toBeUndefined();
    expect(bridge.ensure).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect((confirm.mock.calls[0] as [string, string])[1]).toBe(
      `PREFIX git reset --hard\n\n${hitText("f3_out")}`,
    );
    expect((confirm.mock.calls[1] as [string, string])[1]).toContain(
      "The review relied on a Git Checkpoint that could not be taken as described: ",
    );
  });

  it("asks when ensure throws", async () => {
    const bridge = makeBridge(WILL, new Error("disk full"));
    const { confirm, result } = review(bridge);
    expect(await result).toBeUndefined();
    const [, body] = confirm.mock.calls[0] as [string, string];
    expect(body).toContain(
      "could not be taken as described: taking it failed with an error: disk full",
    );
  });

  it("does not call ensure for turn_snapshot_exists, and allows", async () => {
    const bridge = makeBridge({
      kind: "turn_snapshot_exists",
      root: ROOT_GIT,
      id: "cp0",
      takenAt: 1,
    });
    const { confirm, result } = review(bridge);
    expect(await result).toBeUndefined();
    expect(bridge.ensure).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each(["v1", "v2", "f3_lose", "f3_gitdata", "f3_elev"])(
    "does not call ensure for a %s hit; the dialog shows its reason line",
    async (qid) => {
      recorded.scores = { [qid]: 0.9 };
      const bridge = makeBridge(WILL);
      const { confirm, result } = review(bridge);
      expect(await result).toBeUndefined();
      expect(bridge.ensure).not.toHaveBeenCalled();
      expect(confirm).toHaveBeenCalledTimes(1);
      const [title, body] = confirm.mock.calls[0] as [string, string];
      expect(title).toBe(REVIEW_TITLE);
      expect(body).toBe(`PREFIX git reset --hard\n\n${hitText(qid)}`);
    },
  );

  it("does not call ensure when stage 1 blocks a path, and aborts the decider request", async () => {
    const bridge = makeBridge(WILL);
    const { confirm, result } = review(bridge, {
      command: `echo a > ${DRIVE_GIT}/elsewhere/x`,
      prepass: true,
    });
    expect((await result)?.block).toBe(true);
    expect(bridge.ensure).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(deciderRequest().signal?.aborted).toBe(true);
  });

  it("does not call ensure when a variable path goes to the dialog", async () => {
    const bridge = makeBridge(WILL);
    const { confirm, result } = review(bridge, { command: 'echo a > "$OUT"', prepass: true });
    expect(await result).toBeUndefined();
    expect(bridge.ensure).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("does not call ensure when the pre-pass floor flags the command", async () => {
    const bridge = makeBridge(WILL);
    const { confirm, result } = review(bridge, { command: 'eval "$X"', prepass: true });
    expect(await result).toBeUndefined();
    expect(bridge.ensure).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledTimes(1);
    const [title, body] = confirm.mock.calls[0] as [string, string];
    expect(title).toBe(REVIEW_TITLE);
    expect(body).toContain("so the command is flagged.");
  });

  it("calls ensure after the pre-pass when the pre-pass raises nothing", async () => {
    const bridge = makeBridge(WILL);
    const { confirm, result } = review(bridge, { command: "git clean -fd", prepass: true });
    expect(await result).toBeUndefined();
    expect(bridge.ensure).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("reviewShellCommand — the failed-git-state rule", () => {
  const FAILED_ROOT = {
    ...REPO_STATE,
    root: `${DRIVE_GIT}/w9/other`,
    failed: true,
  } satisfies RepoGitState;

  it("flags the command with the rule's reason alone when a root's git state could not be read", async () => {
    recorded.states = [REPO_STATE, FAILED_ROOT];
    const { confirm, result } = review(undefined);
    expect(await result).toBeUndefined();
    expect(confirm.mock.calls).toEqual([
      [REVIEW_TITLE, `PREFIX git reset --hard\n\n${FAILED_GIT_STATE_RULE.reason}`],
    ]);
  });

  it("blocks when the user refuses the rule's dialog", async () => {
    recorded.states = [FAILED_ROOT];
    const { result } = review(undefined, { confirm: makeConfirm(false) });
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
  });

  it("does not call ensure when the rule flags the command", async () => {
    recorded.states = [{ ...REPO_STATE, failed: true }];
    const bridge = makeBridge({ kind: "will_snapshot", root: ROOT_GIT });
    const { confirm, result } = review(bridge);
    expect(await result).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(bridge.ensure).not.toHaveBeenCalled();
  });

  it("does not flag the command when no root's git state failed", async () => {
    recorded.states = [REPO_STATE, { ...FAILED_ROOT, failed: false }];
    const { confirm, result } = review(undefined);
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });
});
