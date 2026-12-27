import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  addWorktree,
  git,
  removeTree,
  writeText,
} from "./extensions/worktree-binding-test-support.ts";

const settings = vi.hoisted(() => new Map<string, unknown>());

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

await import("./vscode-platform.ts");
const { CheckpointManager } = await import("./checkpoint-manager.ts");
import type { CheckpointHost, CheckpointWorkplace } from "./checkpoint-manager.ts";

vi.setConfig({ testTimeout: 30_000 });

interface Ask {
  message: string;
  buttons: string[];
}

interface Fake {
  sessionId: string;
  sessionName: string;
  sessionManager: {
    getLeafId: () => string;
    getEntry: () => { id: string; type: string };
    appendCustomEntry: ReturnType<typeof vi.fn>;
  };
}

let root: string;
let store: Map<string, unknown>;
let asked: Ask[];
let answer: (ask: Ask) => string | null;
let workplaces: Map<string, CheckpointWorkplace>;
let faces: Map<string, Fake>;
let registry: Map<string, { session: Fake; turnFirstMutatingSeen: boolean }>;
let rootCalls: string[];

function repoRootOf(cwd: string): string | undefined {
  rootCalls.push(cwd);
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

function fake(tag: string): Fake {
  return {
    sessionId: `session-${tag}`,
    sessionName: `Session ${tag}`,
    sessionManager: {
      getLeafId: () => `leaf-${tag}`,
      getEntry: () => ({ id: `leaf-${tag}`, type: "message" }),
      appendCustomEntry: vi.fn(),
    },
  };
}

function makeManager(cwd: string, tags: string[]) {
  for (const tag of tags) {
    const session = fake(tag);
    faces.set(`face-${tag}`, session);
    registry.set(session.sessionId, { session, turnFirstMutatingSeen: false });
  }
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
    activeSession: registry.get(`session-${tags[0]}`)?.session,
    activeUiCache: { gitBranch: undefined },
    refreshTreeIfOpen: () => {},
    confirmViaWebView: async (message: string, buttons: string[]) => {
      const ask = { message, buttons };
      asked.push(ask);
      return answer(ask);
    },
    inputViaWebView: async () => null,
    selectViaWebView: async () => null,
    originSession: (origin: string) => faces.get(origin),
    isBrowserOrigin: () => false,
    getGitRepoRoot: repoRootOf,
    sessionWorkplace: (sessionId: string): CheckpointWorkplace =>
      workplaces.get(sessionId) ?? { kind: "dir", cwd },
    getSessionPathById: async () => "/sessions/s.jsonl",
    openSourceSession: async () => {},
    diffViewer: { list: () => [], openSingle: async () => {}, openMulti: async () => {} },
  };
  const mgr = new CheckpointManager(host as unknown as CheckpointHost);
  mgr.loadCheckpoints();
  return mgr;
}

function initRepo(dir: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "core.autocrlf", "false");
  for (const [name, text] of Object.entries(files)) writeText(path.join(dir, name), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
}

function printedBy(cwd: string, ...args: string[]): string {
  return git(cwd, ...args).trim();
}

function parentOf(cwd: string, ref: string): string {
  return printedBy(cwd, "rev-parse", `${ref}^`);
}

function normalized(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "checkpoint-git-launches-")));
  store = new Map();
  asked = [];
  answer = () => "Cancel";
  workplaces = new Map();
  faces = new Map();
  registry = new Map();
  rootCalls = [];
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

describe("a checkpoint records what git says about the repository", () => {
  it("records the HEAD commit, the branch, the common directory and the root of a repository", async () => {
    const repo = path.join(root, "repo");
    initRepo(repo, { "a.txt": "a\n" });
    const mgr = makeManager(repo, ["A"]);
    writeText(path.join(repo, "a.txt"), "a-edit\n");
    writeText(path.join(repo, "new.txt"), "new\n");

    await mgr.handleManualCheckpoint("first", "face-A");

    const [record] = mgr.getCheckpoints();
    expect(record).toBeDefined();
    expect(asked).toHaveLength(0);
    expect(record!.headSha).toBe(printedBy(repo, "rev-parse", "HEAD"));
    expect(record!.branchName).toBe("main");
    expect(record!.gitCommonDir).toBe(
      printedBy(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"),
    );
    expect(record!.repoRoot).toBe(normalized(printedBy(repo, "rev-parse", "--show-toplevel")));
    expect(parentOf(repo, record!.ref)).toBe(record!.headSha);
    expect(printedBy(repo, "show", `${record!.ref}:a.txt`)).toBe("a-edit");
    expect(printedBy(repo, "show", `${record!.ref}:new.txt`)).toBe("new");
  });

  it("records the facts of the linked work tree the session works in, not of the main one", async () => {
    const main = path.join(root, "main");
    initRepo(main, { "a.txt": "a\n" });
    const linked = addWorktree(main, path.join(root, "linked"), "lk");
    writeText(path.join(main, "m.txt"), "m\n");
    git(main, "add", "-A");
    git(main, "commit", "-qm", "second on main");
    workplaces.set("session-A", { kind: "dir", cwd: linked });
    const mgr = makeManager(main, ["A"]);

    await mgr.handleManualCheckpoint("in linked", "face-A");

    const [record] = mgr.getCheckpoints();
    expect(record).toBeDefined();
    expect(record!.branchName).toBe("lk");
    expect(record!.headSha).toBe(printedBy(linked, "rev-parse", "HEAD"));
    expect(record!.headSha).not.toBe(printedBy(main, "rev-parse", "HEAD"));
    expect(record!.repoRoot).toBe(normalized(linked));
    expect(normalized(record!.gitCommonDir!)).toBe(normalized(path.join(main, ".git")));
    expect(parentOf(linked, record!.ref)).toBe(record!.headSha);
  });

  it("records a detached HEAD as the branch name HEAD", async () => {
    const repo = path.join(root, "repo");
    initRepo(repo, { "a.txt": "a\n" });
    git(repo, "checkout", "-q", "--detach");
    const mgr = makeManager(repo, ["A"]);

    await mgr.handleManualCheckpoint("detached", "face-A");

    const [record] = mgr.getCheckpoints();
    expect(record!.branchName).toBe("HEAD");
    expect(record!.headSha).toBe(printedBy(repo, "rev-parse", "HEAD"));
  });

  it("records a checkpoint made from a subdirectory of the repository", async () => {
    const repo = path.join(root, "repo");
    initRepo(repo, { "a.txt": "a\n", "sub/s.txt": "s\n" });
    const sub = path.join(repo, "sub");
    workplaces.set("session-A", { kind: "dir", cwd: sub });
    const mgr = makeManager(repo, ["A"]);
    writeText(path.join(sub, "s.txt"), "s-edit\n");

    await mgr.handleManualCheckpoint("sub", "face-A");

    const [record] = mgr.getCheckpoints();
    expect(record).toBeDefined();
    expect(record!.repoRoot).toBe(normalized(repo));
    expect(printedBy(repo, "show", `${record!.ref}:sub/s.txt`)).toBe("s-edit");
  });
});

describe("a checkpoint in a directory that needs git set up", () => {
  it("initializes git and makes the first commit when both questions are answered yes", async () => {
    const dir = path.join(root, "plain");
    mkdirSync(dir, { recursive: true });
    writeText(path.join(dir, "a.txt"), "a\n");
    answer = (ask) => ask.buttons[0]!;
    const mgr = makeManager(dir, ["A"]);

    await mgr.handleManualCheckpoint("first", "face-A");

    expect(asked.map((a) => a.buttons)).toEqual([
      ["Run git init", "Cancel"],
      ["Create initial commit", "Cancel"],
    ]);
    const [record] = mgr.getCheckpoints();
    expect(record).toBeDefined();
    expect(existsSync(path.join(dir, ".git"))).toBe(true);
    expect(record!.headSha).toBe(printedBy(dir, "rev-parse", "HEAD"));
    expect(record!.branchName).toBe(printedBy(dir, "rev-parse", "--abbrev-ref", "HEAD"));
    expect(record!.branchName).not.toBe("");
    expect(record!.repoRoot).toBe(normalized(printedBy(dir, "rev-parse", "--show-toplevel")));
    expect(record!.gitCommonDir).toBe(
      printedBy(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"),
    );
    expect(parentOf(dir, record!.ref)).toBe(record!.headSha);
    expect(printedBy(dir, "show", `${record!.ref}:a.txt`)).toBe("a");
  });

  it("asks only for the first commit in a repository that has none", async () => {
    const dir = path.join(root, "unborn");
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    writeText(path.join(dir, "a.txt"), "a\n");
    answer = (ask) => ask.buttons[0]!;
    const mgr = makeManager(dir, ["A"]);

    await mgr.handleManualCheckpoint("first", "face-A");

    expect(asked.map((a) => a.buttons)).toEqual([["Create initial commit", "Cancel"]]);
    const [record] = mgr.getCheckpoints();
    expect(record).toBeDefined();
    expect(record!.headSha).toBe(printedBy(dir, "rev-parse", "HEAD"));
    expect(record!.branchName).toBe("main");
  });

  it("leaves the directory alone when git init is declined", async () => {
    const dir = path.join(root, "plain");
    mkdirSync(dir, { recursive: true });
    writeText(path.join(dir, "a.txt"), "a\n");
    const mgr = makeManager(dir, ["A"]);

    await mgr.handleManualCheckpoint("first", "face-A");

    expect(asked.map((a) => a.buttons)).toEqual([["Run git init", "Cancel"]]);
    expect(existsSync(path.join(dir, ".git"))).toBe(false);
    expect(mgr.getCheckpoints()).toHaveLength(0);
  });

  it("asks an automatic checkpoint once, and stops asking after Don't ask again", async () => {
    const dir = path.join(root, "plain");
    mkdirSync(dir, { recursive: true });
    writeText(path.join(dir, "a.txt"), "a\n");
    answer = () => "Don't ask again";
    const mgr = makeManager(dir, ["A"]);

    await mgr.maybeCreateAutoCheckpointForTool("write", { path: "a.txt" }, "tc1", "session-A");
    registry.get("session-A")!.turnFirstMutatingSeen = false;
    await mgr.maybeCreateAutoCheckpointForTool("write", { path: "a.txt" }, "tc2", "session-A");

    expect(asked.map((a) => a.buttons)).toEqual([["Set up git checkpoint", "Don't ask again"]]);
    expect(existsSync(path.join(dir, ".git"))).toBe(false);
    expect(mgr.getCheckpoints()).toHaveLength(0);
  });

  it("sets git up and takes the checkpoint when an automatic checkpoint is accepted", async () => {
    const dir = path.join(root, "plain");
    mkdirSync(dir, { recursive: true });
    writeText(path.join(dir, "a.txt"), "a\n");
    answer = () => "Set up git checkpoint";
    const mgr = makeManager(dir, ["A"]);

    await mgr.maybeCreateAutoCheckpointForTool("write", { path: "a.txt" }, "tc1", "session-A");

    expect(asked.map((a) => a.buttons)).toEqual([["Set up git checkpoint", "Don't ask again"]]);
    const [record] = mgr.getCheckpoints();
    expect(record).toBeDefined();
    expect(record!.headSha).toBe(printedBy(dir, "rev-parse", "HEAD"));
    expect(printedBy(dir, "show", `${record!.ref}:a.txt`)).toBe("a");
  });
});

describe("a restore asks the host for the root of each directory once before its question", () => {
  async function restoreWithQuestion(withOtherChats: boolean) {
    const repo = path.join(root, "repo");
    initRepo(repo, { "a.txt": "a\n", "b.txt": "b\n" });
    const elsewhere = path.join(root, "elsewhere");
    initRepo(elsewhere, { "e.txt": "e\n" });
    const tags = withOtherChats ? ["A", "B", "C"] : ["A"];
    if (withOtherChats) workplaces.set("session-C", { kind: "dir", cwd: elsewhere });
    const mgr = makeManager(repo, tags);
    writeText(path.join(repo, "a.txt"), "a-edit-1\n");
    await mgr.maybeCreateAutoCheckpointForTool("write", { path: "a.txt" }, "tc1", "session-A");
    const ckpt = mgr.getCheckpoints().find((c) => !c.isPreRestore);
    expect(ckpt).toBeDefined();
    writeText(path.join(repo, "a.txt"), "a-edit-2\n");
    writeText(path.join(repo, "b.txt"), "b-edit\n");
    asked.length = 0;
    rootCalls.length = 0;
    let callsAtQuestion: string[] = [];
    answer = () => {
      callsAtQuestion = [...rootCalls];
      return "Restore";
    };
    await mgr.restoreCheckpoint(ckpt!.id, "session-A");
    return { repo, elsewhere, callsAtQuestion, callsAfter: [...rootCalls], mgr };
  }

  it("asks for the root of the working directory once before the question", async () => {
    const t = await restoreWithQuestion(false);

    expect(asked).toHaveLength(1);
    expect(t.callsAtQuestion).toEqual([t.repo]);
    expect(printedBy(t.repo, "show", "HEAD:a.txt")).toBe("a");
  });

  it("asks once more for the safety snapshot after the question", async () => {
    const t = await restoreWithQuestion(false);

    expect(t.callsAfter).toEqual([t.repo, t.repo]);
  });

  it("asks for another chat's directory once, and not at all when it is the same directory", async () => {
    const t = await restoreWithQuestion(true);

    expect(asked).toHaveLength(1);
    expect(asked[0]!.message).toContain("Other chats in this window working here: 1");
    expect(t.callsAtQuestion).toEqual([t.repo, t.elsewhere]);
    expect(t.callsAfter).toEqual([t.repo, t.elsewhere, t.repo]);
  });
});
