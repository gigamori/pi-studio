import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const config = vi.hoisted(() => ({ enabled: true, folders: undefined as unknown }));
const recorded = vi.hoisted(() => ({
  scores: {} as Record<string, number>,
  duringDecider: undefined as undefined | (() => Promise<void>),
}));

vi.mock("vscode", () => ({
  workspace: {
    get workspaceFolders() {
      return config.folders;
    },
    getConfiguration: () => ({
      get: (key: string, d?: unknown) =>
        key === "gitCheckpoint.enabled"
          ? config.enabled
          : key === "workspaceSandbox.shellReviewEngine"
            ? "decider"
            : d,
    }),
  },
  window: { showInformationMessage: vi.fn(), showWarningMessage: vi.fn() },
}));

vi.mock("@gigamori/pi-decision-models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gigamori/pi-decision-models")>();
  return { ...actual, classifyWithRole: vi.fn() };
});

await import("../vscode-platform.ts");
const { CheckpointManager, checkpointPlaceAccess } = await import("../checkpoint-manager.ts");
const { classifyWithRole } = await import("@gigamori/pi-decision-models");
const { reviewShellCommand, SHELL_REVIEW_FLAGGED_HEADING } = await import("./shell-review.ts");
const { QUESTION_META } = await import("./shell-review-questions.ts");
const { runBashPrepass } = await import("./bash-prepass.ts");
const { compileAccessRoot, parseAccessRules } = await import("./access-rules.ts");
import type { CheckpointHost } from "../checkpoint-manager.ts";
import type { CompiledAccessRoot } from "./access-rules.ts";
import { answerWith, requestOf } from "./shell-review-decider-test-support.ts";

vi.setConfig({ testTimeout: 30_000 });

const SESSION_ID = "s-int";
const DIRTY_RESET = "git reset --hard";
const dirs: string[] = [];
const NODE_MODULES = path.join(process.cwd(), "node_modules");
const locate = (name: string) =>
  name === "tree-sitter-bash.wasm"
    ? path.join(NODE_MODULES, "tree-sitter-bash", name)
    : path.join(NODE_MODULES, "web-tree-sitter", name);

function deciderState(index: number): string {
  return requestOf(vi.mocked(classifyWithRole).mock.calls[index]!).state;
}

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
    prepass?: boolean;
  } = {},
) {
  const confirm: Confirm =
    over.confirm ??
    vi.fn<(title: string, body: string) => Promise<boolean>>().mockResolvedValue(true);
  const command = over.command ?? DIRTY_RESET;
  const ctx = {
    cwd: dir,
    hasUI: true,
    ui: { confirm },
    sessionManager: { getSessionName: () => "test-session", getSessionId: () => SESSION_ID },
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
    prepass: over.prepass
      ? { input: command, run: (input) => runBashPrepass(input, locate) }
      : undefined,
  });
  return { confirm, result };
}

beforeEach(() => {
  recorded.scores = { v1: 0.1, v2: 0.1 };
  recorded.duringDecider = undefined;
  vi.mocked(classifyWithRole).mockReset();
  vi.mocked(classifyWithRole).mockImplementation(async (...args) => {
    await recorded.duringDecider?.();
    return answerWith({ ...recorded.scores })(...args);
  });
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

describe("shellReview with the real CheckpointManager (real git, decider mocked)", () => {
  it("dirty git reset --hard, decider scores below the threshold: the snapshot is taken before the allow, with no dialog", async () => {
    const dir = makeRepo(true);
    const { mgr, confirms } = makeManager(dir);
    const { confirm, result } = review(dir, mgr);

    expect(await result).toBeUndefined();

    expect(confirm).not.toHaveBeenCalled();
    expect(confirms).toEqual([]);
    expect(refs(dir)).toHaveLength(1);
    expect(deciderState(0)).toContain("Git Checkpoint: enabled for ");
  });

  it("a second command of the same turn sees turn_snapshot_exists and takes no second snapshot", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    await review(dir, mgr).result;
    const second = review(dir, mgr, { command: "rm -rf src", toolCallId: "call-2" });

    expect(await second.result).toBeUndefined();

    expect(second.confirm).not.toHaveBeenCalled();
    expect(refs(dir)).toHaveLength(1);
    expect(deciderState(1)).toContain("a snapshot of ");
    expect(deciderState(1)).toContain("was taken at ");
    expect(deciderState(1)).not.toContain("is taken immediately before it runs");
  });

  it("a sibling taking the turn's snapshot while the decider runs makes the allow a modal", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    recorded.duringDecider = async () => {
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
    expect(confirm.mock.calls[0]![0]).toBe(SHELL_REVIEW_FLAGGED_HEADING);
    expect(confirm.mock.calls[0]![1]).toContain("another tool call of this turn took the snapshot");
    expect(refs(dir)).toHaveLength(1);
  });

  it("a command the decider flags as irreversible and the user refuses leaves no snapshot", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    recorded.scores = { v1: 0.9 };
    const confirm = vi
      .fn<(title: string, body: string) => Promise<boolean>>()
      .mockResolvedValue(false);

    const { result } = review(dir, mgr, { confirm });

    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
    expect(confirm.mock.calls[0]![1]).toContain(QUESTION_META.v1!.reason);
    expect(refs(dir)).toEqual([]);
  });

  it("a command stage 1 blocks leaves no snapshot", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    const elsewhere = path.join(path.dirname(dir), "elsewhere", "x").replaceAll("\\", "/");

    const { result } = review(dir, mgr, { command: `echo a > ${elsewhere}`, prepass: true });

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
    expect(deciderState(0)).not.toContain("Git Checkpoint");
  });

  it("rm -rf .git and git stash drop: no fact, nothing taken", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    for (const command of ["rm -rf .git", "git stash drop"]) {
      await review(dir, mgr, { command }).result;
    }
    expect(refs(dir)).toEqual([]);
    expect(vi.mocked(classifyWithRole)).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(classifyWithRole).mock.calls) {
      expect(requestOf(call).state).not.toContain("Git Checkpoint");
    }
  });

  it("the setting off: no fact and nothing taken; turned on mid-session it takes effect", async () => {
    const dir = makeRepo(true);
    const { mgr } = makeManager(dir);
    config.enabled = false;
    await review(dir, mgr).result;
    expect(refs(dir)).toEqual([]);
    expect(deciderState(0)).not.toContain("Git Checkpoint");

    config.enabled = true;
    const on = review(dir, mgr, { toolCallId: "call-2" });
    expect(await on.result).toBeUndefined();
    expect(on.confirm).not.toHaveBeenCalled();
    expect(refs(dir)).toHaveLength(1);
    expect(deciderState(1)).toContain("Git Checkpoint: enabled for ");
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
    expect(deciderState(0)).not.toContain("Git Checkpoint");

    rules = undefined;
    const unruled = review(dir, mgr, {
      command: "rm -rf src",
      toolCallId: "call-2",
      accessRoots: accessRoots(),
    });
    expect(await unruled.result).toBeUndefined();
    expect(unruled.confirm).not.toHaveBeenCalled();
    expect(refs(dir)).toHaveLength(1);
    expect(deciderState(1)).toContain("Git Checkpoint: enabled for ");
  });

  it("without a bridge (child session) the decider sees the Git state alone and nothing is taken", async () => {
    const dir = makeRepo(true);
    const { confirm, result } = review(dir, undefined);

    expect(await result).toBeUndefined();

    expect(confirm).not.toHaveBeenCalled();
    expect(refs(dir)).toEqual([]);
    expect(deciderState(0)).not.toContain("Git Checkpoint");
  });
});
