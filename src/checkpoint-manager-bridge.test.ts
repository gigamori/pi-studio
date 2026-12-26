import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { gitTemplate } from "./git-template-test-support.ts";

const config = vi.hoisted(() => ({ enabled: true }));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({
      get: (key: string) => (key === "gitCheckpoint.enabled" ? config.enabled : undefined),
    }),
  },
  window: { showInformationMessage: vi.fn(), showWarningMessage: vi.fn() },
}));

await import("./vscode-platform.ts");
const { CheckpointManager, touchesGitInternals } = await import("./checkpoint-manager.ts");
import type { CheckpointHost, CheckpointWorkplace } from "./checkpoint-manager.ts";
import type { RepoGitState } from "./extensions/git-state.ts";

vi.setConfig({ testTimeout: 30_000 });

const DECLINED_KEY = "pi.gitCheckpoint.autoDeclined";
const DIRTY_RESET = "git reset --hard";

const dirs: string[] = [];

afterEach(() => {
  config.enabled = true;
  for (const dir of dirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initRepo(dir: string): void {
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "t@t"]);
  git(dir, ["config", "user.name", "t"]);
  git(dir, ["config", "core.autocrlf", "false"]);
}

const emptyRepoTemplate = gitTemplate(initRepo, { prefix: "pi-cp-bridge-template-" });

const committedTemplate = gitTemplate(
  (dir) => {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "a.txt"), "base\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "init"]);
  },
  { prefix: "pi-cp-bridge-template-" },
);

afterAll(() => {
  emptyRepoTemplate.dispose();
  committedTemplate.dispose();
});

function makeDir(state: "plain" | "empty-repo" | "committed"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-cp-bridge-"));
  dirs.push(dir);
  if (state === "plain") return dir;
  if (state === "empty-repo") {
    emptyRepoTemplate.copyTo(dir);
    return dir;
  }
  committedTemplate.copyTo(dir);
  fs.writeFileSync(path.join(dir, "a.txt"), "dirty\n");
  return dir;
}

function refs(dir: string): string[] {
  return git(dir, ["for-each-ref", "--format=%(refname)", "refs/pi-checkpoints/"])
    .split("\n")
    .filter(Boolean);
}

function hasHead(dir: string): boolean {
  try {
    git(dir, ["rev-parse", "--verify", "HEAD"]);
    return true;
  } catch {
    return false;
  }
}

function stateOf(dir: string, over: Partial<RepoGitState> = {}): RepoGitState {
  return {
    root: dir,
    isRepo: true,
    dirty: true,
    failed: false,
    entries: [],
    truncated: 0,
    ...over,
  };
}

function setup(dir: string, opts: { workplace?: CheckpointWorkplace; gitRepoRoot?: string } = {}) {
  const store = new Map<string, unknown>();
  const posted: any[] = [];
  const confirms: string[] = [];
  const session = {
    sessionId: "s1",
    sessionName: "S1",
    sessionManager: {
      getLeafId: () => "leaf-1",
      getEntry: () => ({ id: "leaf-1", type: "message" }),
    },
  };
  const entry = {
    session,
    turnFirstMutatingSeen: false,
    pendingTurnCheckpoint: undefined as Promise<string | undefined> | undefined,
    currentTurnCheckpointId: undefined as string | undefined,
  };
  const host = {
    postEvent: (_t: unknown, e: unknown) => posted.push(e),
    activeEntry: undefined,
    sessionRegistry: new Map([["s1", entry]]),
    workspaceState: {
      get: (k: string, d: unknown) => (store.has(k) ? store.get(k) : d),
      update: async (k: string, v: unknown) => {
        store.set(k, v);
      },
      keys: () => [...store.keys()],
    },
    pushState: () => {},
    pushMessages: () => {},
    pushTabs: () => {},
    sessionCwd: dir,
    sessionWorkplace: opts.workplace ? () => opts.workplace : undefined,
    activeSession: session,
    activeUiCache: { gitBranch: undefined },
    refreshTreeIfOpen: () => {},
    confirmViaWebView: async (message: string) => {
      confirms.push(message);
      return null;
    },
    inputViaWebView: async () => null,
    selectViaWebView: async () => null,
    originSession: () => undefined,
    getGitRepoRoot: () => opts.gitRepoRoot ?? dir,
    getSessionPathById: async () => null,
    openSourceSession: async () => {},
  };
  const mgr = new CheckpointManager(host as unknown as CheckpointHost);
  return { mgr, entry, store, posted, confirms };
}

function outlookInput(dir: string, over: Record<string, unknown> = {}) {
  return {
    sessionId: "s1",
    toolName: "bash",
    rawCommand: DIRTY_RESET,
    workplaceGitState: stateOf(dir),
    ...over,
  };
}

function ensureInput(over: Record<string, unknown> = {}) {
  return {
    sessionId: "s1",
    toolName: "bash",
    rawCommand: DIRTY_RESET,
    toolCallId: "tc-1",
    ...over,
  };
}

describe("touchesGitInternals", () => {
  it.each([
    "rm -rf .git",
    "rm -rf ./.git",
    "rm -rf sub/.git/hooks",
    'rm -rf ".git"',
    "rm -rf $PWD/.git",
    "git --git-dir=.git gc",
    "rm -rf .git*",
    "rm -rf C:\\proj\\.git",
    "git stash",
    "git stash drop",
    "git -C sub stash clear",
    "git --no-pager stash pop",
    "git -c core.x=y stash",
    "cd x && git stash drop",
  ])("is true for %s", (command) => {
    expect(touchesGitInternals(command)).toBe(true);
  });

  it.each([
    DIRTY_RESET,
    "git clean -fd",
    "rm -rf src",
    "rm -rf .venv",
    "rm .gitignore",
    "rm -rf .github",
    "rm .gitattributes",
    "rm -rf repo.git",
    "git push",
    "git log --stat",
    'git commit -m "stash notes"',
  ])("is false for %s", (command) => {
    expect(touchesGitInternals(command)).toBe(false);
  });
});

describe("CheckpointManager.outlook", () => {
  it("promises a snapshot for a mutating command in a repo with a commit, and starts nothing", async () => {
    const dir = makeDir("committed");
    const { mgr, entry, confirms } = setup(dir);

    const out = await mgr.outlook(outlookInput(dir));

    expect(out).toEqual({ kind: "will_snapshot", root: dir });
    expect(entry.turnFirstMutatingSeen).toBe(false);
    expect(entry.pendingTurnCheckpoint).toBeUndefined();
    expect(refs(dir)).toEqual([]);
    expect(confirms).toEqual([]);
  });

  it("reports disabled when the setting is off now", async () => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);
    config.enabled = false;
    expect(await mgr.outlook(outlookInput(dir))).toEqual({ kind: "none", reason: "disabled" });
  });

  it("follows the setting live: off, then on again", async () => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);
    config.enabled = false;
    expect(await mgr.outlook(outlookInput(dir))).toEqual({ kind: "none", reason: "disabled" });
    config.enabled = true;
    expect((await mgr.outlook(outlookInput(dir))).kind).toBe("will_snapshot");
  });

  it("reports not_mutating for a command no checkpoint is taken before", async () => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);
    expect(await mgr.outlook(outlookInput(dir, { rawCommand: "ls -la" }))).toEqual({
      kind: "none",
      reason: "not_mutating",
    });
  });

  it.each(["rm -rf .git", "git stash drop"])("reports git_internals for %s", async (cmd) => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);
    expect(await mgr.outlook(outlookInput(dir, { rawCommand: cmd }))).toEqual({
      kind: "none",
      reason: "git_internals",
    });
  });

  it("reports stopped when the session's worktree cannot be used", async () => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir, { workplace: { kind: "stopped", root: dir } });
    expect(await mgr.outlook(outlookInput(dir))).toEqual({ kind: "none", reason: "stopped" });
  });

  it("reports no_session for a session that is not registered", async () => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);
    expect(await mgr.outlook(outlookInput(dir, { sessionId: "other" }))).toEqual({
      kind: "none",
      reason: "no_session",
    });
  });

  it("reports no_git_state when the caller has no state for the working place", async () => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);
    expect(await mgr.outlook(outlookInput(dir, { workplaceGitState: undefined }))).toEqual({
      kind: "none",
      reason: "no_git_state",
    });
  });

  it.each([
    ["not a repo", { isRepo: false }],
    ["state collection failed", { failed: true }],
  ])("reports not_repo when %s", async (_name, over) => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);
    expect(await mgr.outlook(outlookInput(dir, { workplaceGitState: stateOf(dir, over) }))).toEqual(
      { kind: "none", reason: "not_repo" },
    );
  });

  it("reports no_initial_commit for a repo without a commit, and starts no dialog or git init", async () => {
    const dir = makeDir("empty-repo");
    const { mgr, confirms } = setup(dir);

    expect(await mgr.outlook(outlookInput(dir))).toEqual({
      kind: "none",
      reason: "no_initial_commit",
    });
    expect(confirms).toEqual([]);
    expect(hasHead(dir)).toBe(false);
  });

  it("reports no_initial_commit when git cannot answer for the directory", async () => {
    const dir = makeDir("plain");
    const { mgr } = setup(dir);
    expect(await mgr.outlook(outlookInput(dir))).toEqual({
      kind: "none",
      reason: "no_initial_commit",
    });
  });

  it("reports declined once the user declined automatic checkpoints", async () => {
    const dir = makeDir("committed");
    const { mgr, store } = setup(dir);
    store.set(DECLINED_KEY, true);
    expect(await mgr.outlook(outlookInput(dir))).toEqual({ kind: "none", reason: "declined" });
  });

  it("reports snapshot_failed_this_turn when this turn's attempt gave no checkpoint", async () => {
    const dir = makeDir("committed");
    const { mgr, entry } = setup(dir);
    entry.turnFirstMutatingSeen = true;
    entry.pendingTurnCheckpoint = Promise.resolve(undefined);
    expect(await mgr.outlook(outlookInput(dir))).toEqual({
      kind: "none",
      reason: "snapshot_failed_this_turn",
    });
  });

  it("reports turn_snapshot_exists with the record's root and time once the turn has a checkpoint", async () => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);
    const ensured = await mgr.ensure(ensureInput());
    expect(ensured.taken).toBe(true);

    const out = await mgr.outlook(outlookInput(dir, { rawCommand: "rm -rf src" }));

    const record = mgr.getCheckpoints()[0]!;
    expect(out).toEqual({
      kind: "turn_snapshot_exists",
      root: record.repoRoot,
      id: record.id,
      takenAt: record.createdAt,
    });
  });

  it.skipIf(process.platform !== "win32")(
    "names the turn's snapshot root in the Git state block's spelling, like will_snapshot",
    async () => {
      const dir = makeDir("committed");
      const hostSpelling = dir.toLowerCase().replaceAll("/", "\\");
      expect(hostSpelling).not.toBe(dir);
      const { mgr } = setup(dir, { gitRepoRoot: hostSpelling });
      expect((await mgr.ensure(ensureInput())).taken).toBe(true);
      expect(mgr.getCheckpoints()[0]!.repoRoot).toBe(hostSpelling);

      const out = await mgr.outlook(outlookInput(dir, { rawCommand: "rm -rf src" }));

      expect(out).toMatchObject({ kind: "turn_snapshot_exists", root: dir });
    },
  );

  it("gives no fact for git internals even when the turn has a checkpoint", async () => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);
    await mgr.ensure(ensureInput());
    expect(await mgr.outlook(outlookInput(dir, { rawCommand: "git stash drop" }))).toEqual({
      kind: "none",
      reason: "git_internals",
    });
  });
});

describe("CheckpointManager.ensure", () => {
  it("takes the turn's checkpoint, fresh, with no dialog, and ties it to the tool call", async () => {
    const dir = makeDir("committed");
    const { mgr, entry, posted, confirms } = setup(dir);

    const r = await mgr.ensure(ensureInput());

    expect(r.taken).toBe(true);
    if (!r.taken) return;
    expect(r.fresh).toBe(true);
    expect(r.root).toBe(dir);
    expect(refs(dir)).toEqual([`refs/pi-checkpoints/${r.id}`]);
    expect(entry.turnFirstMutatingSeen).toBe(true);
    expect(entry.currentTurnCheckpointId).toBe(r.id);
    expect(confirms).toEqual([]);
    const last = posted.filter((e) => e.kind === "tool_checkpoint_map").at(-1);
    expect(last.map).toEqual({ "tc-1": r.id });
  });

  it("is not fresh for a second call of the same turn, and takes no second snapshot", async () => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);

    const first = await mgr.ensure(ensureInput());
    const second = await mgr.ensure(ensureInput({ toolCallId: "tc-2" }));

    expect(first.taken && first.fresh).toBe(true);
    expect(second).toMatchObject({ taken: true, fresh: false });
    if (first.taken && second.taken) expect(second.id).toBe(first.id);
    expect(refs(dir)).toHaveLength(1);
  });

  it("gives exactly one fresh result when calls run in parallel", async () => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);

    const results = await Promise.all([
      mgr.ensure(ensureInput({ toolCallId: "tc-1" })),
      mgr.ensure(ensureInput({ toolCallId: "tc-2" })),
      mgr.ensure(ensureInput({ toolCallId: "tc-3" })),
    ]);

    expect(results.every((r) => r.taken)).toBe(true);
    expect(results.filter((r) => r.taken && r.fresh)).toHaveLength(1);
    expect(new Set(results.map((r) => (r.taken ? r.id : ""))).size).toBe(1);
    expect(refs(dir)).toHaveLength(1);
  });

  it("is not fresh when the auto-checkpoint handler already took the turn's checkpoint", async () => {
    const dir = makeDir("committed");
    const { mgr } = setup(dir);
    await mgr.maybeCreateAutoCheckpointForTool("bash", { command: "rm a" }, "tc-0", "s1");

    const r = await mgr.ensure(ensureInput());

    expect(r).toMatchObject({ taken: true, fresh: false });
    expect(refs(dir)).toHaveLength(1);
  });

  it("leaves the handler after it a no-op that maps the same checkpoint to its tool call", async () => {
    const dir = makeDir("committed");
    const { mgr, posted } = setup(dir);
    const r = await mgr.ensure(ensureInput({ toolCallId: "tc-1" }));

    await mgr.maybeCreateAutoCheckpointForTool("bash", { command: DIRTY_RESET }, "tc-1", "s1");
    await mgr.maybeCreateAutoCheckpointForTool("bash", { command: DIRTY_RESET }, "tc-1", "s1");

    expect(refs(dir)).toHaveLength(1);
    const last = posted.filter((e) => e.kind === "tool_checkpoint_map").at(-1);
    expect(last.map).toEqual({ "tc-1": r.taken ? r.id : "" });
  });

  it("ensure called twice for the same tool call records one map entry and one ref", async () => {
    const dir = makeDir("committed");
    const { mgr, posted } = setup(dir);

    const first = await mgr.ensure(ensureInput({ toolCallId: "tc-1" }));
    const second = await mgr.ensure(ensureInput({ toolCallId: "tc-1" }));

    expect(first.taken && first.fresh).toBe(true);
    expect(second).toMatchObject({ taken: true, fresh: false });
    expect(refs(dir)).toHaveLength(1);
    const maps = posted.filter((e) => e.kind === "tool_checkpoint_map").map((e) => e.map);
    const id = first.taken ? first.id : "";
    for (const map of maps) expect(map).toEqual({ "tc-1": id });
  });

  it.each([
    ["a repo without a commit", "empty-repo" as const],
    ["a directory that is not a repo", "plain" as const],
  ])("refuses without a dialog in %s and changes nothing there", async (_name, state) => {
    const dir = makeDir(state);
    const { mgr, entry, confirms } = setup(dir);

    const r = await mgr.ensure(ensureInput());

    expect(r).toEqual({ taken: false, reason: "initialization_required" });
    expect(confirms).toEqual([]);
    expect(hasHead(dir)).toBe(false);
    expect(fs.existsSync(path.join(dir, ".git"))).toBe(state === "empty-repo");
    expect(entry.turnFirstMutatingSeen).toBe(false);
    expect(entry.pendingTurnCheckpoint).toBeUndefined();
  });

  it("leaves the handler of an allowed command to ask to initialize git, as it does without ensure", async () => {
    const dir = makeDir("plain");
    const { mgr, confirms } = setup(dir);
    await mgr.ensure(ensureInput());

    await mgr.maybeCreateAutoCheckpointForTool("bash", { command: DIRTY_RESET }, "tc-1", "s1");

    expect(confirms).toHaveLength(1);
    expect(confirms[0]).toContain("Initialize git here?");
  });

  it("refuses when the user declined automatic checkpoints", async () => {
    const dir = makeDir("empty-repo");
    const { mgr, store, confirms } = setup(dir);
    store.set(DECLINED_KEY, true);

    const r = await mgr.ensure(ensureInput());

    expect(r.taken).toBe(false);
    expect(confirms).toEqual([]);
  });

  it("keeps a failed snapshot as this turn's outcome for a later call", async () => {
    const dir = makeDir("committed");
    const { mgr, entry } = setup(dir);
    entry.turnFirstMutatingSeen = true;
    entry.pendingTurnCheckpoint = Promise.resolve(undefined);

    expect(await mgr.ensure(ensureInput())).toEqual({
      taken: false,
      reason: "snapshot_failed_this_turn",
    });
  });

  it.each([
    ["the setting is off", { cfg: false }, "disabled"],
    ["the command is not mutating", { cmd: "ls" }, "not_mutating"],
    ["the command touches git internals", { cmd: "rm -rf .git" }, "git_internals"],
    ["the session is unknown", { session: "other" }, "no_session"],
  ])("refuses when %s, taking nothing", async (_name, over: any, reason) => {
    const dir = makeDir("committed");
    const { mgr, entry } = setup(dir);
    config.enabled = over.cfg ?? true;

    const r = await mgr.ensure(
      ensureInput({ rawCommand: over.cmd ?? DIRTY_RESET, sessionId: over.session ?? "s1" }),
    );

    expect(r).toEqual({ taken: false, reason });
    expect(refs(dir)).toEqual([]);
    expect(entry.turnFirstMutatingSeen).toBe(false);
  });
});
