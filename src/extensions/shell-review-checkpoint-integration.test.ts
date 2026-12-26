import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const config = vi.hoisted(() => ({ enabled: true, folders: undefined as unknown }));
const recorded = vi.hoisted(() => ({
  judgeGitStates: [] as (string | undefined)[],
  verdict: { paths: [] as string[], verdict: "ok", reason: "" },
  duringJudge: undefined as undefined | (() => Promise<void>),
}));

vi.mock("vscode", () => ({
  workspace: {
    get workspaceFolders() {
      return config.folders;
    },
    getConfiguration: () => ({
      get: (key: string, d?: unknown) => (key === "gitCheckpoint.enabled" ? config.enabled : d),
    }),
  },
  window: { showInformationMessage: vi.fn(), showWarningMessage: vi.fn() },
}));

vi.mock("./shell-review-core.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./shell-review-core.ts")>();
  return {
    ...actual,
    callJudge: vi.fn(
      async (
        _command: string,
        _cwd: string,
        _mode: string,
        _dialect: string,
        _model: unknown,
        _provider: unknown,
        _auth: unknown,
        gitState?: string,
      ) => {
        recorded.judgeGitStates.push(gitState);
        await recorded.duringJudge?.();
        return {
          outcome: { ok: true, value: { ...recorded.verdict, paths: [...recorded.verdict.paths] } },
          rawText: "",
          thinkingBlockPresent: false,
        };
      },
    ),
  };
});

await import("../vscode-platform.ts");
const { CheckpointManager, checkpointPlaceAccess } = await import("../checkpoint-manager.ts");
const { reviewShellCommand } = await import("./shell-review.ts");
const { compileAccessRoot, parseAccessRules } = await import("./access-rules.ts");
import type { CheckpointHost } from "../checkpoint-manager.ts";
import type { CompiledAccessRoot } from "./access-rules.ts";

vi.setConfig({ testTimeout: 30_000 });

const SESSION_ID = "s-int";
const DIRTY_RESET = "git reset --hard";
const dirs: string[] = [];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function makeRepo(committed: boolean): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi-cp-review-")));
  dirs.push(dir);
  config.folders = [{ name: "repo", uri: { fsPath: dir } }];
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "t@t"]);
  git(dir, ["config", "user.name", "t"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  if (committed) {
    fs.writeFileSync(path.join(dir, "a.txt"), "base\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "init"]);
    fs.writeFileSync(path.join(dir, "a.txt"), "dirty\n");
  }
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

function compiledRules(dir: string, rules: unknown): CompiledAccessRoot[] {
  let file;
  if (rules !== undefined) {
    const parsed = parseAccessRules(JSON.stringify(rules));
    if (!parsed.ok) throw new Error(parsed.reason);
    file = parsed.file;
  }
  const compiled = compileAccessRoot(dir, file);
  if (!compiled.ok) throw new Error(compiled.reason);
  return [compiled.root];
}

function makeManager(dir: string, accessRoots?: () => readonly CompiledAccessRoot[]) {
  const confirms: string[] = [];
  const entry = {
    session: {
      sessionId: SESSION_ID,
      sessionName: "S",
      sessionManager: {
        getLeafId: () => "leaf-1",
        getEntry: () => ({ id: "leaf-1", type: "message" }),
      },
    },
    turnFirstMutatingSeen: false,
    pendingTurnCheckpoint: undefined as Promise<string | undefined> | undefined,
    currentTurnCheckpointId: undefined as string | undefined,
  };
  const store = new Map<string, unknown>();
  const host = {
    postEvent: () => {},
    activeEntry: undefined,
    sessionRegistry: new Map([[SESSION_ID, entry]]),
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
    activeSession: entry.session,
    activeUiCache: { gitBranch: undefined },
    refreshTreeIfOpen: () => {},
    confirmViaWebView: async (message: string) => {
      confirms.push(message);
      return null;
    },
    inputViaWebView: async () => null,
    selectViaWebView: async () => null,
    originSession: () => undefined,
    getGitRepoRoot: () => dir,
    placeAccess: accessRoots
      ? (place: string) => checkpointPlaceAccess(place, accessRoots())
      : undefined,
    getSessionPathById: async () => null,
    openSourceSession: async () => {},
  };
  return {
    mgr: new CheckpointManager(host as unknown as CheckpointHost),
    entry,
    confirms,
  };
}

type Confirm = Mock<(title: string, body: string) => Promise<boolean>>;

function review(
  dir: string,
  bridge: InstanceType<typeof CheckpointManager> | undefined,
  over: {
    command?: string;
    confirm?: Confirm;
    toolCallId?: string;
    accessRoots?: readonly CompiledAccessRoot[];
  } = {},
) {
  const confirm: Confirm =
    over.confirm ??
    vi.fn<(title: string, body: string) => Promise<boolean>>().mockResolvedValue(true);
  const command = over.command ?? DIRTY_RESET;
  const ctx = {
    cwd: dir,
    model: { id: "fake-review-model" },
    hasUI: true,
    ui: { confirm },
    sessionManager: { getSessionName: () => "test-session", getSessionId: () => SESSION_ID },
    modelRegistry: {
      getApiKeyAndHeaders: vi.fn().mockResolvedValue({ ok: true, apiKey: "test-key" }),
      find: vi.fn(),
      getProvider: vi.fn().mockReturnValue({ streamSimple: vi.fn() }),
    },
  };
  const result = reviewShellCommand({
    command: `PREFIX ${command}`,
    rawCommand: command,
    toolName: "bash",
    toolCallId: over.toolCallId ?? "call-1",
    allowedRoots: [dir],
    bundledRoots: [],
    mode: "single",
    ctx: ctx as never,
    isPathAllowed: (p: string, cwd: string, roots: string[]) => {
      const rel = path.relative(roots[0]!, path.resolve(cwd, p));
      return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
    },
    dialect: "bash",
    checkpoint: bridge,
    accessRoots: over.accessRoots,
  });
  return { confirm, result };
}

beforeEach(() => {
  recorded.judgeGitStates.length = 0;
  recorded.verdict = { paths: [], verdict: "ok", reason: "" };
  recorded.duringJudge = undefined;
  config.enabled = true;
  config.folders = undefined;
});

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe("shellReview with the real CheckpointManager (real git, judge mocked)", () => {
  it("dirty git reset --hard, judge ok: the snapshot is taken before the allow, with no dialog", async () => {
    const dir = makeRepo(true);
    const { mgr, confirms } = makeManager(dir);
    const { confirm, result } = review(dir, mgr);

    expect(await result).toBeUndefined();

    expect(confirm).not.toHaveBeenCalled();
    expect(confirms).toEqual([]);
    expect(refs(dir)).toHaveLength(1);
    expect(recorded.judgeGitStates[0]).toContain("Git Checkpoint: enabled for ");
  });

  it("a second command of the same turn sees turn_snapshot_exists and takes no second snapshot", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    await review(dir, mgr).result;
    const second = review(dir, mgr, { command: "rm -rf src", toolCallId: "call-2" });

    expect(await second.result).toBeUndefined();

    expect(second.confirm).not.toHaveBeenCalled();
    expect(refs(dir)).toHaveLength(1);
    expect(recorded.judgeGitStates[1]).toContain("a snapshot of ");
    expect(recorded.judgeGitStates[1]).toContain("was taken at ");
    expect(recorded.judgeGitStates[1]).not.toContain("is taken immediately before it runs");
  });

  it("a sibling taking the turn's snapshot while the judge runs makes the allow a modal", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    recorded.duringJudge = async () => {
      await mgr.ensure({
        sessionId: SESSION_ID,
        toolName: "bash",
        rawCommand: "rm sibling",
        toolCallId: "sibling",
      });
    };
    const { confirm, result } = review(dir, mgr);

    expect(await result).toBeUndefined();

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]![1]).toContain("another tool call of this turn took the snapshot");
    expect(refs(dir)).toHaveLength(1);
  });

  it("a command the judge calls irreversible and the user refuses leaves no snapshot", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    recorded.verdict = { paths: [], verdict: "irreversible", reason: "destroys work" };
    const confirm = vi
      .fn<(title: string, body: string) => Promise<boolean>>()
      .mockResolvedValue(false);

    const { result } = review(dir, mgr, { confirm });

    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
    expect(refs(dir)).toEqual([]);
  });

  it("a command stage 1 blocks leaves no snapshot", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    recorded.verdict = {
      paths: [path.join(path.dirname(dir), "elsewhere", "x")],
      verdict: "ok",
      reason: "",
    };

    const { result } = review(dir, mgr);

    expect((await result)?.block).toBe(true);
    expect(refs(dir)).toEqual([]);
  });

  it("a repo without a first commit: no fact, no dialog, no git init, and the allow is as without Checkpoint", async () => {
    const dir = makeRepo(false);
    const { mgr, confirms } = makeManager(dir);
    const { confirm, result } = review(dir, mgr);

    expect(await result).toBeUndefined();

    expect(confirm).not.toHaveBeenCalled();
    expect(confirms).toEqual([]);
    expect(hasHead(dir)).toBe(false);
    expect(recorded.judgeGitStates[0] ?? "").not.toContain("Git Checkpoint");
  });

  it("rm -rf .git and git stash drop: no fact, nothing taken", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    for (const command of ["rm -rf .git", "git stash drop"]) {
      await review(dir, mgr, { command }).result;
    }
    expect(refs(dir)).toEqual([]);
    for (const gitState of recorded.judgeGitStates) {
      expect(gitState ?? "").not.toContain("Git Checkpoint");
    }
  });

  it("the setting off: no fact and nothing taken; turned on mid-session it takes effect", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    config.enabled = false;
    await review(dir, mgr).result;
    expect(refs(dir)).toEqual([]);
    expect(recorded.judgeGitStates[0] ?? "").not.toContain("Git Checkpoint");

    config.enabled = true;
    const on = review(dir, mgr, { toolCallId: "call-2" });
    expect(await on.result).toBeUndefined();
    expect(on.confirm).not.toHaveBeenCalled();
    expect(refs(dir)).toHaveLength(1);
    expect(recorded.judgeGitStates[1]).toContain("Git Checkpoint: enabled for ");
  });

  it("a working place the access rules make read-only: no fact, nothing taken; with the rules removed, both", async () => {
    const dir = makeRepo(true);
    let rules: unknown = { version: 1, scratchDir: "tmp", rules: [{ path: ".", access: "read" }] };
    const accessRoots = () => compiledRules(dir, rules);
    const { mgr, confirms } = makeManager(dir, accessRoots);

    const ruled = review(dir, mgr, { command: "rm -rf src", accessRoots: accessRoots() });
    expect(await ruled.result).toBeUndefined();
    expect(ruled.confirm).not.toHaveBeenCalled();
    expect(confirms).toEqual([]);
    expect(refs(dir)).toEqual([]);
    expect(recorded.judgeGitStates[0] ?? "").not.toContain("Git Checkpoint");

    rules = undefined;
    const unruled = review(dir, mgr, {
      command: "rm -rf src",
      toolCallId: "call-2",
      accessRoots: accessRoots(),
    });
    expect(await unruled.result).toBeUndefined();
    expect(unruled.confirm).not.toHaveBeenCalled();
    expect(refs(dir)).toHaveLength(1);
    expect(recorded.judgeGitStates[1]).toContain("Git Checkpoint: enabled for ");
  });

  it("without a bridge (child session) the judge sees the Git state alone and nothing is taken", async () => {
    const dir = makeRepo(true);
    const { confirm, result } = review(dir, undefined);

    expect(await result).toBeUndefined();

    expect(confirm).not.toHaveBeenCalled();
    expect(refs(dir)).toEqual([]);
    expect(recorded.judgeGitStates[0] ?? "").not.toContain("Git Checkpoint");
  });
});
