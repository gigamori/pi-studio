import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { git, removeTree, writeText } from "./extensions/worktree-binding-test-support.ts";

const settings = vi.hoisted(() => new Map<string, unknown>());
const probeRuns = vi.hoisted(() => ({ count: 0 }));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: (section: string) => ({
      get: (key: string) => settings.get(`${section}.${key}`),
    }),
  },
  window: {
    showInformationMessage: () => {},
    showWarningMessage: () => {},
  },
}));

vi.mock("./checkpoint-repo-probe.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./checkpoint-repo-probe.ts")>();
  return {
    ...actual,
    runRepoProbe: () => {
      probeRuns.count++;
      return { status: null, stdout: "", code: "ETIMEDOUT" };
    },
  };
});

await import("./vscode-platform.ts");
const { CheckpointManager } = await import("./checkpoint-manager.ts");
import type { CheckpointHost, CheckpointWorkplace } from "./checkpoint-manager.ts";

vi.setConfig({ testTimeout: 30_000 });

interface Ask {
  message: string;
  buttons: string[];
}

let root: string;
let store: Map<string, unknown>;
let asked: Ask[];
let answer: (ask: Ask) => string | null;

function repoRootOf(cwd: string): string | undefined {
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!top) return undefined;
    const resolved = path.resolve(top);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  } catch {
    return undefined;
  }
}

function makeManager(cwd: string) {
  const session = {
    sessionId: "session-A",
    sessionName: "Session A",
    sessionManager: {
      getLeafId: () => "leaf-A",
      getEntry: () => ({ id: "leaf-A", type: "message" }),
      appendCustomEntry: vi.fn(),
    },
  };
  const registry = new Map([["session-A", { session, turnFirstMutatingSeen: false }]]);
  const host = {
    postEvent: () => {},
    activeEntry: undefined,
    sessionRegistry: registry,
    workspaceState: {
      get: (key: string, fallback: unknown) => (store.has(key) ? store.get(key) : fallback),
      update: async (key: string, value: unknown) => {
        store.set(key, value);
      },
      keys: () => [...store.keys()],
    },
    pushState: () => {},
    pushMessages: () => {},
    pushTabs: () => {},
    sessionCwd: cwd,
    activeSession: session,
    activeUiCache: { gitBranch: undefined },
    refreshTreeIfOpen: () => {},
    confirmViaWebView: async (message: string, buttons: string[]) => {
      const ask = { message, buttons };
      asked.push(ask);
      return answer(ask);
    },
    inputViaWebView: async () => null,
    selectViaWebView: async () => null,
    originSession: (origin: string) => (origin === "face-A" ? session : undefined),
    isBrowserOrigin: () => false,
    getGitRepoRoot: repoRootOf,
    sessionWorkplace: (): CheckpointWorkplace => ({ kind: "dir", cwd }),
    getSessionPathById: async () => "/sessions/s.jsonl",
    openSourceSession: async () => {},
    diffViewer: { list: () => [], openSingle: async () => {}, openMulti: async () => {} },
  };
  const mgr = new CheckpointManager(host as unknown as CheckpointHost);
  mgr.loadCheckpoints();
  return mgr;
}

function printedBy(cwd: string, ...args: string[]): string {
  return git(cwd, ...args).trim();
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "checkpoint-probe-fallback-")));
  store = new Map();
  asked = [];
  answer = () => "Cancel";
  probeRuns.count = 0;
  settings.clear();
  settings.set("pi.gitCheckpoint.enabled", true);
  vi.stubEnv("GIT_AUTHOR_NAME", "fixture");
  vi.stubEnv("GIT_AUTHOR_EMAIL", "fixture@example.invalid");
  vi.stubEnv("GIT_COMMITTER_NAME", "fixture");
  vi.stubEnv("GIT_COMMITTER_EMAIL", "fixture@example.invalid");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await removeTree(root);
});

describe("a probe that ends without a verdict is settled by the separate checks", () => {
  it("takes the checkpoint of a repository without asking, and reads its facts from git", async () => {
    const repo = path.join(root, "repo");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "core.autocrlf", "false");
    writeText(path.join(repo, "a.txt"), "a\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "base");
    writeText(path.join(repo, "a.txt"), "a-edit\n");
    const mgr = makeManager(repo);

    await mgr.handleManualCheckpoint("first", "face-A");

    expect(probeRuns.count).toBeGreaterThan(0);
    expect(asked).toHaveLength(0);
    const [record] = mgr.getCheckpoints();
    expect(record).toBeDefined();
    expect(record!.headSha).toBe(printedBy(repo, "rev-parse", "HEAD"));
    expect(record!.branchName).toBe("main");
    expect(record!.gitCommonDir).toBe(
      printedBy(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"),
    );
    expect(record!.repoRoot).toBeTruthy();
    expect(printedBy(repo, "rev-parse", `${record!.ref}^`)).toBe(record!.headSha);
    expect(printedBy(repo, "show", `${record!.ref}:a.txt`)).toBe("a-edit");
  });

  it("takes an automatic checkpoint of a repository without the setup question", async () => {
    const repo = path.join(root, "repo");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "core.autocrlf", "false");
    writeText(path.join(repo, "a.txt"), "a\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "base");
    writeText(path.join(repo, "a.txt"), "a-edit\n");
    const mgr = makeManager(repo);

    await mgr.maybeCreateAutoCheckpointForTool("write", { path: "a.txt" }, "tc1", "session-A");

    expect(probeRuns.count).toBeGreaterThan(0);
    expect(asked).toHaveLength(0);
    const [record] = mgr.getCheckpoints();
    expect(record).toBeDefined();
    expect(record!.headSha).toBe(printedBy(repo, "rev-parse", "HEAD"));
    expect(printedBy(repo, "show", `${record!.ref}:a.txt`)).toBe("a-edit");
  });

  it("asks for git init in a directory that is no repository, and leaves it alone when declined", async () => {
    const dir = path.join(root, "plain");
    mkdirSync(dir, { recursive: true });
    writeText(path.join(dir, "a.txt"), "a\n");
    const mgr = makeManager(dir);

    await mgr.handleManualCheckpoint("first", "face-A");

    expect(probeRuns.count).toBeGreaterThan(0);
    expect(asked.map((a) => a.buttons)).toEqual([["Run git init", "Cancel"]]);
    expect(existsSync(path.join(dir, ".git"))).toBe(false);
    expect(mgr.getCheckpoints()).toHaveLength(0);
  });

  it("asks only for the first commit in a repository that has none", async () => {
    const dir = path.join(root, "unborn");
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    writeText(path.join(dir, "a.txt"), "a\n");
    const mgr = makeManager(dir);

    await mgr.handleManualCheckpoint("first", "face-A");

    expect(probeRuns.count).toBeGreaterThan(0);
    expect(asked.map((a) => a.buttons)).toEqual([["Create initial commit", "Cancel"]]);
    expect(mgr.getCheckpoints()).toHaveLength(0);
  });
});
