import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  WORKTREE_BINDING_CUSTOM_TYPE,
  bindConfirmMessage,
  defaultWorktreeFsIo,
  describeBindingChange,
  describeOtherSessions,
  findWorkTree,
  inheritWorktreeBinding,
  isSamePath,
  readBindingEntry,
  readBranch,
  readSessionBinding,
  renderBindingLine,
  resolveBindingState,
  resolveBindTarget,
  startedByHandoff,
  validateBinding,
  type BindTarget,
  type BindingChangePlan,
  type WorktreeFsIo,
} from "./worktree-binding-core.ts";

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "commit", "-q", "--allow-empty", "-m", "first");
}

function assistant(): any {
  return {
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    api: "faux",
    provider: "faux",
    model: "faux-1",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1,
  };
}

function user(text = "hi"): any {
  return { role: "user", content: text, timestamp: 1 };
}

function bindingEntry(root: string | null, commonDir = "/path/to/common"): unknown {
  return root === null ? { root: null } : { root, commonDir };
}

function entry(data: unknown, type = "custom", customType = WORKTREE_BINDING_CUSTOM_TYPE): any {
  return { type, customType, data };
}

let top: string;
let main: string;
let linked: string;
let other: string;
let plain: string;

beforeAll(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "worktree-binding-core-")));
  main = join(top, "main");
  linked = join(top, "wt", "b");
  other = join(top, "other");
  plain = join(top, "_projects");
  initRepo(main);
  git(main, "worktree", "add", "-q", "-b", "b", linked);
  initRepo(other);
  mkdirSync(plain, { recursive: true });
});

afterAll(() => {
  for (let attempt = 0; attempt < 5; attempt++) {
    rmSync(top, { recursive: true, force: true });
    if (!existsSync(top)) break;
  }
});

describe("the binding recorded in a session", () => {
  it("is the last binding entry in the order of the list", () => {
    expect(
      readBindingEntry([
        entry(bindingEntry("/path/to/a")),
        entry(bindingEntry("/path/to/b")),
        { type: "message" },
      ]),
    ).toEqual({ root: "/path/to/b", commonDir: "/path/to/common" });
  });

  it("is undefined when no entry carries a binding", () => {
    expect(readBindingEntry([])).toBeUndefined();
    expect(readBindingEntry([entry({ other: 1 }, "custom", "something-else")])).toBeUndefined();
  });

  it("skips an entry whose data is not a binding", () => {
    expect(
      readBindingEntry([entry(bindingEntry("/path/to/a")), entry({ root: 5 }), entry("text")]),
    ).toEqual({ root: "/path/to/a", commonDir: "/path/to/common" });
  });

  it("is removed by an entry with a null root", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, bindingEntry("/path/to/a"));
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: null });
    expect(readSessionBinding(sm)).toEqual({ root: null });
  });

  it("still counts an entry that is on another branch after going back on the tree", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    const firstUser = sm.appendMessage(user("first"));
    sm.appendMessage(assistant());
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, bindingEntry("/path/to/a"));
    sm.branch(firstUser);
    sm.appendMessage(user("second"));
    expect(readBindingEntry(sm.getBranch())).toBeUndefined();
    expect(readSessionBinding(sm)).toEqual({ root: "/path/to/a", commonDir: "/path/to/common" });
  });

  it("is read again from the session file when the session is opened later", () => {
    const dir = mkdtempSync(join(top, "sessions-"));
    const sm = SessionManager.create(top, dir);
    sm.appendMessage(user());
    sm.appendMessage(assistant());
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, bindingEntry("/path/to/a"));
    const file = sm.getSessionFile()!;
    expect(existsSync(file)).toBe(true);
    const reopened = SessionManager.open(file, dir);
    expect(readSessionBinding(reopened)).toEqual({
      root: "/path/to/a",
      commonDir: "/path/to/common",
    });
  });
});

describe("taking a binding over into another session", () => {
  function sessionWith(...bindings: unknown[]): SessionManager {
    const sm = SessionManager.inMemory("/path/to/project");
    for (const data of bindings) sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, data);
    return sm;
  }

  it("writes the binding the source has when the target has none", () => {
    const from = sessionWith(bindingEntry("/path/to/a"));
    const to = sessionWith();
    expect(inheritWorktreeBinding(from, to)).toBe(true);
    expect(readSessionBinding(to)).toEqual({ root: "/path/to/a", commonDir: "/path/to/common" });
  });

  it("writes nothing when the target already has the same binding", () => {
    const from = sessionWith(bindingEntry("/path/to/a"));
    const to = sessionWith(bindingEntry("/path/to/a"));
    expect(inheritWorktreeBinding(from, to)).toBe(false);
    expect(to.getEntries()).toHaveLength(1);
  });

  it("writes a removal when the source is not bound and the target is", () => {
    const from = sessionWith(bindingEntry("/path/to/a"), { root: null });
    const to = sessionWith(bindingEntry("/path/to/a"));
    expect(inheritWorktreeBinding(from, to)).toBe(true);
    expect(readSessionBinding(to)).toEqual({ root: null });
  });

  it("writes nothing when neither session is bound", () => {
    const from = sessionWith({ root: null });
    const to = sessionWith();
    expect(inheritWorktreeBinding(from, to)).toBe(false);
    expect(to.getEntries()).toHaveLength(0);
  });
});

describe("telling a session a handoff started", () => {
  function sessionWith(...entries: Array<[string, unknown]>): SessionManager {
    const sm = SessionManager.inMemory("/path/to/project");
    for (const [customType, data] of entries) sm.appendCustomEntry(customType, data);
    return sm;
  }

  const lineage = (kind: unknown): [string, unknown] => [
    "session-lineage",
    { kind, parentSessionId: "parent-id", parentSessionPath: "/path/to/parent.jsonl" },
  ];

  it("is true for a session whose lineage entry says handoff", () => {
    expect(startedByHandoff(sessionWith(lineage("handoff")).getEntries())).toBe(true);
  });

  it("is true when other entries come after the lineage entry", () => {
    const sm = sessionWith(lineage("handoff"), [
      WORKTREE_BINDING_CUSTOM_TYPE,
      bindingEntry("/path/to/a"),
    ]);
    sm.appendMessage(user());
    expect(startedByHandoff(sm.getEntries())).toBe(true);
  });

  it("is false for a session with no entries", () => {
    expect(startedByHandoff(sessionWith().getEntries())).toBe(false);
  });

  it("is false for a session with no lineage entry", () => {
    const sm = sessionWith([WORKTREE_BINDING_CUSTOM_TYPE, bindingEntry("/path/to/a")]);
    sm.appendMessage(user());
    expect(startedByHandoff(sm.getEntries())).toBe(false);
  });

  it("is false for a lineage entry of another kind", () => {
    expect(startedByHandoff(sessionWith(lineage("subagent")).getEntries())).toBe(false);
    expect(startedByHandoff(sessionWith(lineage("skill-fork")).getEntries())).toBe(false);
  });

  it("is false when a custom entry of another type says handoff", () => {
    const sm = sessionWith(["pi-studio-other", { kind: "handoff" }]);
    expect(startedByHandoff(sm.getEntries())).toBe(false);
  });

  it("is false for a lineage entry that carries no readable kind", () => {
    expect(startedByHandoff(sessionWith(["session-lineage", undefined]).getEntries())).toBe(false);
    expect(startedByHandoff(sessionWith(["session-lineage", null]).getEntries())).toBe(false);
    expect(startedByHandoff(sessionWith(lineage(undefined)).getEntries())).toBe(false);
  });

  it("is false for a message that mentions handoff", () => {
    const sm = sessionWith();
    sm.appendMessage(user("kind handoff"));
    expect(startedByHandoff(sm.getEntries())).toBe(false);
  });
});

describe("finding the worktree of a path", () => {
  it("finds a main checkout, a linked worktree and a path that does not exist yet", () => {
    const fromMain = findWorkTree(join(main, "a.txt"));
    expect(fromMain).toMatchObject({ kind: "tree" });
    const mainTree = (fromMain as any).tree;
    expect(isSamePath(mainTree.root, main)).toBe(true);
    expect(isSamePath(mainTree.commonDir, join(main, ".git"))).toBe(true);

    const fromLinked = findWorkTree(join(linked, "src", "deep", "new.ts"));
    expect(fromLinked).toMatchObject({ kind: "tree" });
    const linkedTree = (fromLinked as any).tree;
    expect(isSamePath(linkedTree.root, linked)).toBe(true);
    expect(isSamePath(linkedTree.commonDir, join(main, ".git"))).toBe(true);
    expect(isSamePath(linkedTree.gitDir, join(main, ".git", "worktrees", "b"))).toBe(true);
  });

  it("calls the shared repository content internal to no worktree", () => {
    expect(findWorkTree(join(main, ".git", "info", "exclude"))).toMatchObject({
      kind: "repo-internal",
    });
    expect(findWorkTree(join(main, ".git", "worktrees", "b", "HEAD"))).toMatchObject({
      kind: "repo-internal",
    });
    expect(findWorkTree(join(linked, ".git"))).toMatchObject({ kind: "repo-internal" });
  });

  it("tells another repository apart by its common dir", () => {
    const found = findWorkTree(join(other, "x.txt"));
    expect(found).toMatchObject({ kind: "tree" });
    expect(isSamePath((found as any).tree.commonDir, join(other, ".git"))).toBe(true);
  });

  it("finds nothing for a directory outside any repository", () => {
    expect(findWorkTree(join(plain, "notes", "x.md"))).toEqual({ kind: "none" });
  });

  it("reports a failure other than a missing path instead of guessing", () => {
    const failing: WorktreeFsIo = {
      ...defaultWorktreeFsIo,
      realpath: (path) => {
        if (isSamePath(path, join(main, "locked"))) {
          throw Object.assign(new Error("denied"), { code: "EPERM" });
        }
        return defaultWorktreeFsIo.realpath(path);
      },
    };
    expect(findWorkTree(join(main, "locked", "a.txt"), failing)).toMatchObject({ kind: "error" });
    expect(findWorkTree(join(main, "a.txt"), failing)).toMatchObject({ kind: "tree" });
  });
});

describe("checking a recorded binding", () => {
  function addWorktree(name: string): { root: string; commonDir: string } {
    const root = join(top, "wt", name);
    git(main, "worktree", "add", "-q", "-b", name, root);
    return { root, commonDir: join(main, ".git") };
  }

  it("accepts a worktree that is still there with the same common dir", () => {
    const result = validateBinding({ root: linked, commonDir: join(main, ".git") });
    expect(result.ok).toBe(true);
  });

  it("stops when the directory is gone", () => {
    const data = addWorktree("gone");
    rmSync(data.root, { recursive: true, force: true });
    expect(validateBinding(data)).toEqual({ ok: false, cause: "root-missing" });
  });

  it("stops when the directory is no longer the root of a worktree", () => {
    const data = addWorktree("plain");
    rmSync(data.root, { recursive: true, force: true });
    mkdirSync(data.root, { recursive: true });
    expect(validateBinding(data)).toEqual({ ok: false, cause: "not-a-worktree" });
  });

  it("stops when the same path now holds a different repository", () => {
    const data = addWorktree("replaced");
    rmSync(data.root, { recursive: true, force: true });
    initRepo(data.root);
    expect(validateBinding(data)).toEqual({ ok: false, cause: "common-dir-mismatch" });
  });

  it("keeps using a worktree recreated from the same repository", () => {
    const data = addWorktree("again");
    git(main, "worktree", "remove", "--force", data.root);
    git(main, "worktree", "add", "-q", "-b", "again2", data.root);
    expect(validateBinding(data).ok).toBe(true);
  });

  it("reports a failure other than a missing directory as a file-system error", () => {
    const failing: WorktreeFsIo = {
      ...defaultWorktreeFsIo,
      realpath: () => {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      },
    };
    expect(validateBinding({ root: linked, commonDir: join(main, ".git") }, failing)).toEqual({
      ok: false,
      cause: "fs-error",
    });
  });
});

describe("the branch of a worktree", () => {
  it("is read from HEAD without starting a process", () => {
    const tree = (findWorkTree(linked) as any).tree;
    expect(readBranch(tree.gitDir)).toBe("b");
  });

  it("reads a detached HEAD as a short hash", () => {
    const root = join(top, "wt", "detached");
    git(main, "worktree", "add", "-q", "--detach", root);
    const tree = (findWorkTree(root) as any).tree;
    const hash = git(root, "rev-parse", "HEAD").trim();
    expect(readBranch(tree.gitDir)).toBe(`detached ${hash.slice(0, 7)}`);
  });

  it("is undefined when HEAD cannot be read", () => {
    expect(readBranch(join(top, "no-such-git-dir"))).toBeUndefined();
  });
});

describe("the state of a session's binding", () => {
  const countingIo = () => {
    const calls: string[] = [];
    const io: WorktreeFsIo = {
      realpath: (path) => (calls.push("realpath"), defaultWorktreeFsIo.realpath(path)),
      stat: (path) => (calls.push("stat"), defaultWorktreeFsIo.stat(path)),
      readFile: (path) => (calls.push("readFile"), defaultWorktreeFsIo.readFile(path)),
      readdir: (path) => (calls.push("readdir"), defaultWorktreeFsIo.readdir(path)),
    };
    return { io, calls };
  };

  it("is none, without touching the file system, for a session with no binding", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    sm.appendMessage(user());
    const { io, calls } = countingIo();
    expect(resolveBindingState(sm, io)).toEqual({ kind: "none" });
    expect(calls).toEqual([]);
  });

  it("is bound, with the branch, for a worktree that is there", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, {
      root: linked,
      commonDir: join(main, ".git"),
    });
    const state = resolveBindingState(sm);
    expect(state).toMatchObject({ kind: "bound", root: linked, branch: "b" });
  });

  it("is stopped, keeping the recorded root, when the worktree is not usable", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    const missing = join(top, "wt", "never-created");
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, {
      root: missing,
      commonDir: join(main, ".git"),
    });
    expect(resolveBindingState(sm)).toEqual({
      kind: "stopped",
      root: missing,
      commonDir: join(main, ".git"),
      cause: "root-missing",
    });
  });

  it("renders the line the model reads, with the branch", () => {
    expect(renderBindingLine({ root: "/path/to/b", branch: "feat/x" })).toBe(
      "[worktree] This session is bound to /path/to/b (branch feat/x). Relative paths in file tools and shell commands resolve in /path/to/b. Paths into other checkouts of this repository are redirected to the same place in /path/to/b. When you write an instruction that starts a new session to continue this work, begin its first line with wt:/path/to/b so that session binds to this worktree.",
    );
  });
});

describe("listing the other sessions bound to the target", () => {
  const ROOT = "/path/to/wt";
  const names: Record<string, string> = { "main-1": "fix-dialog", "main-2": "review" };
  const label = (sessionId: string): string | undefined => names[sessionId];
  const others = (
    sessions: Parameters<typeof describeOtherSessions>[1]["sessions"],
    unreadable = 0,
  ) => ({ count: sessions.length, unreadable, sessions });

  it("says nothing when no session is bound and none could not be read", () => {
    expect(describeOtherSessions(ROOT, others([]), label)).toBeUndefined();
  });

  it("names a main session by its label", () => {
    expect(
      describeOtherSessions(ROOT, others([{ sessionId: "main-1", kind: "main" }]), label),
    ).toBe(`Other sessions of this window are already bound to ${ROOT}:\n- chat "fix-dialog"`);
  });

  it("names a subagent, a skill-fork child and a child with no recorded parent, by kind and parent", () => {
    expect(
      describeOtherSessions(
        ROOT,
        others([
          { sessionId: "main-1", kind: "main" },
          { sessionId: "c1", kind: "child", parentId: "main-1", childKind: "subagent" },
          { sessionId: "c2", kind: "child", parentId: "main-2", childKind: "skill-fork" },
          { sessionId: "c3", kind: "child" },
        ]),
        label,
      ),
    ).toBe(
      [
        `Other sessions of this window are already bound to ${ROOT}:`,
        '- chat "fix-dialog"',
        '- a subagent of chat "fix-dialog"',
        '- a skill-fork child of chat "review"',
        "- a child session whose parent is not recorded",
      ].join("\n"),
    );
  });

  it("falls back to the first 8 characters of an id the label does not know", () => {
    expect(
      describeOtherSessions(
        ROOT,
        others([
          { sessionId: "0123456789abcdef", kind: "main" },
          {
            sessionId: "c1",
            kind: "child",
            parentId: "fedcba9876543210",
            childKind: "subagent",
          },
        ]),
        label,
      ),
    ).toBe(
      [
        `Other sessions of this window are already bound to ${ROOT}:`,
        "- session 01234567",
        "- a subagent of session fedcba98",
      ].join("\n"),
    );
  });

  it("names sessions by short id when there is no label function at all", () => {
    expect(describeOtherSessions(ROOT, others([{ sessionId: "main-1-long", kind: "main" }]))).toBe(
      `Other sessions of this window are already bound to ${ROOT}:\n- session main-1-l`,
    );
  });

  it("describes a child of an unrecorded kind as a child session of its parent", () => {
    expect(
      describeOtherSessions(
        ROOT,
        others([{ sessionId: "c1", kind: "child", parentId: "main-2" }]),
        label,
      ),
    ).toBe(
      `Other sessions of this window are already bound to ${ROOT}:\n- a child session of chat "review"`,
    );
  });

  it("keeps the unreadable count as its own sentence, after the list", () => {
    expect(
      describeOtherSessions(ROOT, others([{ sessionId: "main-1", kind: "main" }], 2), label),
    ).toBe(
      [
        `Other sessions of this window are already bound to ${ROOT}:`,
        '- chat "fix-dialog"',
        "2 other sessions in this window could not be read and may be bound to it.",
      ].join("\n"),
    );
    expect(describeOtherSessions(ROOT, others([], 1), label)).toBe(
      "1 other session in this window could not be read and may be bound to it.",
    );
  });

  it("puts the same list into the confirmation of a shared target, through the plan's label", () => {
    const plan: BindingChangePlan = {
      action: "bind",
      reason: "because",
      from: undefined,
      to: ROOT,
      branch: "b",
      changes: [],
      others: others([
        { sessionId: "main-1", kind: "main" },
        { sessionId: "c1", kind: "child", parentId: "main-1", childKind: "subagent" },
      ]),
      label,
    };
    const message = bindConfirmMessage(plan, ["shared-target"]);
    expect(message).toContain(
      `Other sessions of this window are already bound to ${ROOT}:\n- chat "fix-dialog"\n- a subagent of chat "fix-dialog"`,
    );
    expect(bindConfirmMessage(plan, [])).not.toContain("already bound");
  });
});

describe("telling the model the binding changed", () => {
  function describeFor(sm: SessionManager): string | undefined {
    return describeBindingChange(sm.getEntries() as any, () => sm.getBranch() as any);
  }

  it("says so for the first prompt after a change in the middle of a conversation", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    sm.appendMessage(user());
    sm.appendMessage(assistant());
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, bindingEntry("/path/to/b"));
    expect(describeFor(sm)).toBe("[worktree] binding changed: none → /path/to/b");
  });

  it("names the previous root and says none when the binding is removed", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, bindingEntry("/path/to/a"));
    sm.appendMessage(user());
    sm.appendMessage(assistant());
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: null });
    expect(describeFor(sm)).toBe("[worktree] binding changed: /path/to/a → none");
  });

  it("says nothing once a user message follows the change", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    sm.appendMessage(user());
    sm.appendMessage(assistant());
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, bindingEntry("/path/to/b"));
    sm.appendMessage(user("next"));
    expect(describeFor(sm)).toBeUndefined();
  });

  it("says nothing for a session created with its binding and no conversation yet", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, bindingEntry("/path/to/b"));
    expect(describeFor(sm)).toBeUndefined();
  });

  it("says nothing when the entry before it gave the same root", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, bindingEntry("/path/to/b"));
    sm.appendMessage(user());
    sm.appendMessage(assistant());
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, bindingEntry("/path/to/b"));
    expect(describeFor(sm)).toBeUndefined();
  });

  it("says nothing when the effective entry is on another branch", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    const firstUser = sm.appendMessage(user());
    sm.appendMessage(assistant());
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, bindingEntry("/path/to/b"));
    sm.branch(firstUser);
    expect(describeFor(sm)).toBeUndefined();
  });

  it("says nothing for a session that was never bound", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    sm.appendMessage(user());
    sm.appendMessage(assistant());
    expect(describeFor(sm)).toBeUndefined();
  });

  it("does not need the active branch for a session that was never bound", () => {
    const sm = SessionManager.inMemory("/path/to/project");
    sm.appendMessage(user());
    let read = false;
    expect(
      describeBindingChange(sm.getEntries() as any, () => {
        read = true;
        return [];
      }),
    ).toBeUndefined();
    expect(read).toBe(false);
  });
});

describe("choosing what /worktree binds to", () => {
  let ownRoot: string;
  let ownRepo: string;
  let nestedRepo: string;

  beforeAll(() => {
    mkdirSync(join(linked, "pkg"), { recursive: true });
    ownRoot = realpathSync(mkdtempSync(join(tmpdir(), "worktree-bind-target-")));
    ownRepo = join(ownRoot, "repo");
    initRepo(ownRepo);
    git(ownRepo, "worktree", "add", "-q", "-b", "x", join(ownRepo, ".worktrees", "x"));
    nestedRepo = join(ownRepo, "sub", "nested");
    initRepo(nestedRepo);
  });

  afterAll(() => {
    for (let attempt = 0; attempt < 5; attempt++) {
      rmSync(ownRoot, { recursive: true, force: true });
      if (!existsSync(ownRoot)) break;
    }
  });

  function expectBound(result: BindTarget, root: string, commonDir: string) {
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.root !== null && isSamePath(result.data.root, root)).toBe(true);
    expect("commonDir" in result.data && isSamePath(result.data.commonDir, commonDir)).toBe(true);
  }

  it("unbinds for none, without a branch and without a question", () => {
    expect(resolveBindTarget("none", top)).toEqual({
      ok: true,
      data: { root: null },
      branch: undefined,
      ownRepo: false,
    });
    expect(resolveBindTarget("  none  ", top)).toMatchObject({ ok: true, data: { root: null } });
  });

  it("binds to a linked worktree given relative to the working directory", () => {
    const result = resolveBindTarget(join("wt", "b"), top);
    expectBound(result, linked, join(main, ".git"));
    expect(result).toMatchObject({ branch: "b", ownRepo: false });
  });

  it("binds to a main checkout under the working directory", () => {
    const result = resolveBindTarget("main", top);
    expectBound(result, main, join(main, ".git"));
    expect(result).toMatchObject({ ownRepo: false });
  });

  it("takes an absolute path, with or without quotes around it", () => {
    expectBound(resolveBindTarget(linked, top), linked, join(main, ".git"));
    expectBound(resolveBindTarget(`"${linked}"`, top), linked, join(main, ".git"));
    expectBound(resolveBindTarget(`'${linked}'`, top), linked, join(main, ".git"));
  });

  it("refuses a worktree that is not under the working directory", () => {
    const result = resolveBindTarget(linked, join(top, "_projects"));
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? "" : result.reason).toContain("is not under");
    expect(resolveBindTarget("..", join(top, "wt"))).toMatchObject({ ok: false });
  });

  it("keeps a leading @ as part of the name", () => {
    const result = resolveBindTarget(`@${join("wt", "b")}`, top);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.reason).toContain("does not exist");
  });

  it("refuses a path that does not exist", () => {
    const result = resolveBindTarget("no-such-dir", top);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.reason).toContain("does not exist");
  });

  it("refuses a directory that is not a worktree root", () => {
    for (const path of ["_projects", join("wt", "b", "pkg"), join("main", ".git")]) {
      const result = resolveBindTarget(path, top);
      expect(result, path).toMatchObject({ ok: false });
      expect(result.ok ? "" : result.reason, path).toContain("is not the root");
    }
  });

  it("refuses a file and an empty argument", () => {
    expect(resolveBindTarget(join("main", ".git", "HEAD"), top)).toMatchObject({ ok: false });
    expect(resolveBindTarget("", top)).toMatchObject({ ok: false });
  });

  it("reports a path it cannot resolve instead of treating it as absent", () => {
    const io: WorktreeFsIo = {
      ...defaultWorktreeFsIo,
      realpath: (path) => {
        if (path.endsWith(join("wt", "b")))
          throw Object.assign(new Error("denied"), { code: "EPERM" });
        return defaultWorktreeFsIo.realpath(path);
      },
    };
    const result = resolveBindTarget(join("wt", "b"), top, io);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.reason).toContain("Cannot resolve");
    expect(result.ok ? "" : result.reason).toContain("denied");
    expect(result.ok ? "" : result.reason).not.toContain("working directory");
  });

  it("asks first when the worktree belongs to the repository the working directory is in", () => {
    const own = join(ownRepo, ".worktrees", "x");
    const inside = resolveBindTarget(join(".worktrees", "x"), ownRepo);
    expectBound(inside, own, join(ownRepo, ".git"));
    expect(inside).toMatchObject({ ownRepo: true, branch: "x" });
    const itself = resolveBindTarget(".", ownRepo);
    expectBound(itself, ownRepo, join(ownRepo, ".git"));
    expect(itself).toMatchObject({ ownRepo: true });
  });

  it("does not ask for a repository nested inside the working directory's repository", () => {
    const result = resolveBindTarget(join("sub", "nested"), ownRepo);
    expectBound(result, nestedRepo, join(nestedRepo, ".git"));
    expect(result).toMatchObject({ ownRepo: false });
  });
});
