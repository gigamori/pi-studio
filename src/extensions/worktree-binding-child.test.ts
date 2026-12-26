import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WORKTREE_BINDING_CUSTOM_TYPE } from "./worktree-binding-core.ts";
import { createWorktreeBindingExtension } from "./worktree-binding.ts";
import { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";

function git(cwd: string, ...args: string[]): void {
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { cwd, stdio: ["ignore", "pipe", "pipe"] },
  );
}

let top: string;
let main: string;
let linked: string;
let commonDir: string;

beforeAll(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "worktree-binding-child-unit-")));
  main = join(top, "main");
  linked = join(top, "wt", "b");
  commonDir = join(main, ".git");
  mkdirSync(main, { recursive: true });
  git(main, "init", "-q");
  git(main, "config", "core.autocrlf", "false");
  git(main, "commit", "-q", "--allow-empty", "-m", "first");
  git(main, "worktree", "add", "-q", "-b", "b", linked);
});

afterAll(() => {
  for (let attempt = 0; attempt < 5; attempt++) {
    rmSync(top, { recursive: true, force: true });
    if (!existsSync(top)) break;
  }
});

type Handler = (event: any, ctx: any) => any;

function loadExtension(options: Parameters<typeof createWorktreeBindingExtension>[0]) {
  const handlers = new Map<string, Handler>();
  const pi: any = { on: (name: string, handler: Handler) => handlers.set(name, handler) };
  void createWorktreeBindingExtension(options)(pi);
  const call = (name: string, event: any, ctx: any) => handlers.get(name)?.(event, ctx);
  return { call };
}

const CLEANUP_HUB_KEY = Symbol.for("@gigamori/pi-child-session-core:session-cleanups");

function cleanupHub(): Set<(sessionId: string) => void> | undefined {
  const hub = (globalThis as Record<symbol, unknown>)[CLEANUP_HUB_KEY];
  return hub instanceof Set ? (hub as Set<(sessionId: string) => void>) : undefined;
}

function endChild(sessionId: string): void {
  for (const cleanup of cleanupHub() ?? []) cleanup(sessionId);
}

const NONE = { kind: "none" } as const;

describe("the registry's hook into the child cleanup set", () => {
  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[CLEANUP_HUB_KEY];
  });

  it("adds one cleanup function on the first child registration, however many children follow, and none before", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("main-1", () => NONE, {});
    expect(cleanupHub()?.size ?? 0).toBe(0);
    registry.registerChild("child-1", () => NONE, {});
    registry.registerChild("child-2", () => NONE, {});
    registry.registerChild("child-1", () => NONE, {});
    expect(cleanupHub()?.size).toBe(1);
  });

  it("drops a child's registration when the set is called with its id, and only a child's", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("main-1", () => NONE, {});
    registry.registerChild("child-1", () => NONE, {});
    registry.registerChild("child-2", () => NONE, {});
    endChild("child-1");
    expect(registry.lookup("child-1")).toBeUndefined();
    expect(registry.lookup("child-2")).toEqual(NONE);
    endChild("main-1");
    endChild("never-registered");
    expect(registry.lookup("main-1")).toEqual(NONE);
    expect(registry.lookup("child-2")).toEqual(NONE);
  });

  it("registers a child again after its run ended", () => {
    const registry = new WorktreeBindingRegistry();
    registry.registerChild("child-1", () => NONE, {});
    endChild("child-1");
    registry.registerChild("child-1", () => NONE, {});
    expect(registry.lookup("child-1")).toEqual(NONE);
  });

  it("adds to a set another package already made, and leaves that package's function in it", () => {
    const other = (_sessionId: string): void => undefined;
    const existing = new Set<(sessionId: string) => void>([other]);
    (globalThis as Record<symbol, unknown>)[CLEANUP_HUB_KEY] = existing;
    const registry = new WorktreeBindingRegistry();
    registry.registerChild("child-1", () => NONE, {});
    expect(cleanupHub()).toBe(existing);
    expect(existing.size).toBe(2);
    expect(existing.has(other)).toBe(true);
    registry.dispose();
    expect(cleanupHub()).toBe(existing);
    expect([...existing]).toEqual([other]);
  });

  it("takes its function out of the set on dispose, ignores a second dispose, and hooks again for a later child", () => {
    const registry = new WorktreeBindingRegistry();
    registry.registerChild("child-1", () => NONE, {});
    registry.dispose();
    registry.dispose();
    expect(cleanupHub()?.size).toBe(0);
    endChild("child-1");
    expect(registry.lookup("child-1")).toEqual(NONE);
    registry.registerChild("child-2", () => NONE, {});
    expect(cleanupHub()?.size).toBe(1);
    endChild("child-2");
    expect(registry.lookup("child-2")).toBeUndefined();
  });

  it("keeps two registries apart: ending a child touches only the registry that holds it", () => {
    const first = new WorktreeBindingRegistry();
    const second = new WorktreeBindingRegistry();
    first.registerChild("child-1", () => NONE, {});
    second.registerChild("child-2", () => NONE, {});
    endChild("child-1");
    expect(first.lookup("child-1")).toBeUndefined();
    expect(second.lookup("child-2")).toEqual(NONE);
    first.dispose();
    endChild("child-2");
    expect(second.lookup("child-2")).toBeUndefined();
  });
});

function childContext(parentSessionId: string | undefined, extra: object = {}) {
  const sessionManager = SessionManager.create(top, join(top, "sessions"));
  expect(sessionManager.getSessionFile()).toBeTruthy();
  sessionManager.appendCustomEntry("session-lineage", {
    kind: "subagent",
    ...(parentSessionId === undefined ? {} : { parentSessionId }),
    parentSessionPath: "/path/to/parent.jsonl",
    goal: "child goal",
  });
  return { sessionManager, cwd: top, hasUI: false, ...extra };
}

function boundParentState() {
  return {
    kind: "bound" as const,
    root: linked,
    commonDir,
    gitDir: join(commonDir, "worktrees", "b"),
    branch: "b",
  };
}

const BASH_CALL = { toolName: "bash", input: { command: "echo hi" } };

describe("the worktree binding extension of a child session", () => {
  it("takes its parent's binding at its first event, registers itself under its own id, and keeps that binding when the parent changes", () => {
    const registry = new WorktreeBindingRegistry();
    let parentState: any = boundParentState();
    registry.register("parent-1", () => parentState, {});
    const { call } = loadExtension({ context: "child", registry });
    const ctx = childContext("parent-1");
    const start = call(
      "before_agent_start",
      { messageType: "user", systemPrompt: "base", prompt: "go" },
      ctx,
    );
    expect(start.systemPrompt).toContain(`This session is bound to ${linked}`);
    expect(start.message).toBeUndefined();
    const childId = ctx.sessionManager.getSessionId();
    expect(registry.lookup(childId)).toMatchObject({ kind: "bound", root: linked });
    parentState = NONE;
    const later = call(
      "tool_call",
      { toolCallId: "t1", ...BASH_CALL, input: { command: "x" } },
      ctx,
    );
    expect(later).toBeUndefined();
    expect(registry.lookup(childId)).toMatchObject({ kind: "bound", root: linked });
  });

  it("does not register at session_start or unregister at session_shutdown, which a child never gets", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("parent-1", () => NONE, {});
    const { call } = loadExtension({ context: "child", registry });
    const ctx = childContext("parent-1");
    call("session_start", {}, ctx);
    expect(registry.lookup(ctx.sessionManager.getSessionId())).toBeUndefined();
    call("before_agent_start", { messageType: "user", systemPrompt: "base", prompt: "go" }, ctx);
    expect(registry.lookup(ctx.sessionManager.getSessionId())).toEqual(NONE);
    call("session_shutdown", {}, ctx);
    expect(registry.lookup(ctx.sessionManager.getSessionId())).toEqual(NONE);
  });

  it("registers itself again at the next event after its registration was dropped", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("parent-1", () => boundParentState(), {});
    const { call } = loadExtension({ context: "child", registry });
    const ctx = childContext("parent-1");
    const id = ctx.sessionManager.getSessionId();
    call("before_agent_start", { messageType: "user", systemPrompt: "base", prompt: "go" }, ctx);
    endChild(id);
    expect(registry.lookup(id)).toBeUndefined();
    call("before_agent_start", { messageType: "user", systemPrompt: "base", prompt: "again" }, ctx);
    expect(registry.lookup(id)).toMatchObject({ kind: "bound", root: linked });
    endChild(id);
    call("tool_call", { toolCallId: "t2", toolName: "ls", input: {} }, ctx);
    expect(registry.lookup(id)).toMatchObject({ kind: "bound", root: linked });
  });

  it("stops a child whose lineage names a parent the registry does not know, or names none, or has no registry at all", () => {
    const known = new WorktreeBindingRegistry();
    known.register("parent-1", () => NONE, {});
    const cases = [
      [
        "unknown parent",
        loadExtension({ context: "child", registry: known }),
        childContext("other"),
      ],
      [
        "no parent id",
        loadExtension({ context: "child", registry: known }),
        childContext(undefined),
      ],
      ["no registry", loadExtension({ context: "child" }), childContext("parent-1")],
    ] as const;
    for (const [label, { call }, ctx] of cases) {
      const verdict = call("tool_call", { toolCallId: `t-${label}`, ...BASH_CALL }, ctx);
      expect(verdict?.block, label).toBe(true);
      expect(verdict?.reason, label).toContain("parent session's worktree binding is unknown");
      expect(
        call(
          "before_agent_start",
          { messageType: "user", systemPrompt: "base", prompt: "go" },
          ctx,
        ),
        label,
      ).toBeUndefined();
    }
  });

  it("registers a stopped child under its own id as stopped, so its own children are stopped too", () => {
    const registry = new WorktreeBindingRegistry();
    const { call } = loadExtension({ context: "child", registry });
    const ctx = childContext("never-registered");
    call("tool_call", { toolCallId: "t3", ...BASH_CALL }, ctx);
    const grandchild = loadExtension({ context: "child", registry });
    const grandchildCtx = childContext(ctx.sessionManager.getSessionId());
    const verdict = grandchild.call("tool_call", { toolCallId: "t4", ...BASH_CALL }, grandchildCtx);
    expect(verdict?.block).toBe(true);
    expect(verdict?.reason).toContain("parent session's worktree binding is unknown");
  });

  it("takes the last binding entry of a copied branch when it has no lineage, and no binding when it has none", () => {
    const registry = new WorktreeBindingRegistry();
    const { call } = loadExtension({ context: "child", registry });
    const copied = SessionManager.inMemory(top);
    copied.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: "/path/to/old", commonDir });
    copied.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: linked, commonDir });
    const bound = call(
      "before_agent_start",
      { messageType: "user", systemPrompt: "base", prompt: "go" },
      { sessionManager: copied, cwd: top, hasUI: false },
    );
    expect(bound.systemPrompt).toContain(`This session is bound to ${linked}`);
    const plain = SessionManager.inMemory(top);
    expect(
      call(
        "before_agent_start",
        { messageType: "user", systemPrompt: "base", prompt: "go" },
        { sessionManager: plain, cwd: top, hasUI: false },
      ),
    ).toBeUndefined();
    expect(registry.lookup(plain.getSessionId())).toEqual(NONE);
  });

  it("does nothing, and throws nothing, for a session manager that cannot list its entries", () => {
    const registry = new WorktreeBindingRegistry();
    const { call } = loadExtension({ context: "child", registry });
    const broken = {
      getSessionId: () => "broken-1",
      getEntries: () => {
        throw new Error("stale");
      },
    };
    const ctx = { sessionManager: broken, cwd: top, hasUI: false };
    expect(call("tool_call", { toolCallId: "t5", ...BASH_CALL }, ctx)).toBeUndefined();
    expect(
      call("before_agent_start", { messageType: "user", systemPrompt: "base", prompt: "go" }, ctx),
    ).toBeUndefined();
    expect(registry.lookup("broken-1")).toBeUndefined();
  });

  it("keeps each child's binding apart in one extension instance shared by children of different parents", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("parent-1", () => boundParentState(), {});
    registry.register("parent-2", () => NONE, {});
    const { call } = loadExtension({ context: "child", registry });
    const first = childContext("parent-1");
    const second = childContext("parent-2");
    const a = call(
      "before_agent_start",
      { messageType: "user", systemPrompt: "base", prompt: "go" },
      first,
    );
    const b = call(
      "before_agent_start",
      { messageType: "user", systemPrompt: "base", prompt: "go" },
      second,
    );
    expect(a.systemPrompt).toContain(linked);
    expect(b).toBeUndefined();
    expect(registry.lookup(first.sessionManager.getSessionId())).toMatchObject({ kind: "bound" });
    expect(registry.lookup(second.sessionManager.getSessionId())).toEqual(NONE);
  });

  it("still guards a child, bound or stopped, when its registration in the registry throws", () => {
    const registry = {
      lookup: (id: string) => (id === "parent-1" ? boundParentState() : undefined),
      registerChild: () => {
        throw new Error("registry broke");
      },
    } as unknown as WorktreeBindingRegistry;
    const bound = childContext("parent-1");
    const { call } = loadExtension({ context: "child", registry });
    const input = { path: join(main, "l1.txt"), content: "x" };
    expect(
      call("tool_call", { toolCallId: "l1", toolName: "write", input }, bound),
    ).toBeUndefined();
    expect(input.path).toBe(join(linked, "l1.txt"));
    const start = call(
      "before_agent_start",
      { messageType: "user", systemPrompt: "base", prompt: "go" },
      bound,
    );
    expect(start.systemPrompt).toContain(`This session is bound to ${linked}`);
    const stopped = call("tool_call", { toolCallId: "l1s", ...BASH_CALL }, childContext("other"));
    expect(stopped?.block).toBe(true);
    expect(stopped?.reason).toContain("parent session's worktree binding is unknown");
  });
});

describe("a side child of a session that /handoff made", () => {
  function handoffCopy(binding: { root: string; commonDir: string } | undefined) {
    const parent = SessionManager.create(top, join(top, "sessions"));
    parent.appendCustomEntry("session-lineage", {
      kind: "handoff",
      parentSessionId: "old-main",
      parentSessionPath: "/path/to/old.jsonl",
      goal: "next goal",
    });
    if (binding) parent.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, binding);
    const sessionManager = SessionManager.inMemory(top, undefined, parent.getBranch());
    expect(sessionManager.getSessionFile()).toBeUndefined();
    const notify = vi.fn();
    return { sessionManager, cwd: top, hasUI: true, ui: { notify } };
  }

  it("is not stopped for the lineage entry in its copy when the session it came from is gone, and has no binding of its own", () => {
    const registry = new WorktreeBindingRegistry();
    const { call } = loadExtension({ context: "child", registry });
    const ctx = handoffCopy(undefined);
    expect(call("tool_call", { toolCallId: "h1", ...BASH_CALL }, ctx)).toBeUndefined();
    const read = { path: join(main, "a.txt") };
    expect(
      call("tool_call", { toolCallId: "h1r", toolName: "read", input: read }, ctx),
    ).toBeUndefined();
    expect(read.path).toBe(join(main, "a.txt"));
    expect(
      call("before_agent_start", { messageType: "user", systemPrompt: "base", prompt: "go" }, ctx),
    ).toBeUndefined();
    expect(ctx.ui.notify).not.toHaveBeenCalled();
    expect(registry.lookup(ctx.sessionManager.getSessionId())).toEqual(NONE);
  });

  it("takes the binding in its copy, not the current state of the session it came from", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("old-main", () => NONE, {});
    const { call } = loadExtension({ context: "child", registry });
    const ctx = handoffCopy({ root: linked, commonDir });
    const start = call(
      "before_agent_start",
      { messageType: "user", systemPrompt: "base", prompt: "go" },
      ctx,
    );
    expect(start.systemPrompt).toContain(`This session is bound to ${linked}`);
    const read = { path: join(main, "a.txt") };
    expect(
      call("tool_call", { toolCallId: "h2", toolName: "read", input: read }, ctx),
    ).toBeUndefined();
    expect(read.path).toBe(join(linked, "a.txt"));
    expect(ctx.ui.notify).not.toHaveBeenCalled();
    expect(registry.lookup(ctx.sessionManager.getSessionId())).toMatchObject({
      kind: "bound",
      root: linked,
    });
  });

  it("takes no binding from a session it came from that is bound now, when its copy has none", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("old-main", () => boundParentState(), {});
    const { call } = loadExtension({ context: "child", registry });
    const ctx = handoffCopy(undefined);
    const read = { path: join(main, "a.txt") };
    expect(
      call("tool_call", { toolCallId: "h3", toolName: "read", input: read }, ctx),
    ).toBeUndefined();
    expect(read.path).toBe(join(main, "a.txt"));
    expect(
      call("before_agent_start", { messageType: "user", systemPrompt: "base", prompt: "go" }, ctx),
    ).toBeUndefined();
    expect(registry.lookup(ctx.sessionManager.getSessionId())).toEqual(NONE);
  });
});

describe("what a child registers about itself for the other sessions' confirmation", () => {
  function lineageChild(kind: string, parentSessionId: unknown) {
    const sessionManager = SessionManager.create(top, join(top, "sessions"));
    sessionManager.appendCustomEntry("session-lineage", {
      kind,
      ...(parentSessionId === undefined ? {} : { parentSessionId }),
      parentSessionPath: "/path/to/parent.jsonl",
      goal: "child goal",
    });
    return { sessionManager, cwd: top, hasUI: false };
  }

  function listed(registry: WorktreeBindingRegistry, childId: string) {
    return registry
      .listBoundTo(linked, "asker")
      .bound.filter((entry) => entry.sessionId === childId);
  }

  it("is its parent's id and its lineage kind, for a subagent and for a skill-fork child", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("parent-1", () => boundParentState(), {});
    const { call } = loadExtension({ context: "child", registry });
    for (const kind of ["subagent", "skill-fork"] as const) {
      const ctx = lineageChild(kind, "parent-1");
      call("before_agent_start", { messageType: "user", systemPrompt: "base", prompt: "go" }, ctx);
      expect(listed(registry, ctx.sessionManager.getSessionId())).toEqual([
        {
          sessionId: ctx.sessionManager.getSessionId(),
          kind: "child",
          parentId: "parent-1",
          childKind: kind,
        },
      ]);
    }
  });

  it("has no parent and no kind for a child without a lineage entry (a copied branch)", () => {
    const registry = new WorktreeBindingRegistry();
    const { call } = loadExtension({ context: "child", registry });
    const copied = SessionManager.inMemory(top);
    copied.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: linked, commonDir });
    const ctx = { sessionManager: copied, cwd: top, hasUI: false };
    call("before_agent_start", { messageType: "user", systemPrompt: "base", prompt: "go" }, ctx);
    expect(listed(registry, copied.getSessionId())).toEqual([
      { sessionId: copied.getSessionId(), kind: "child" },
    ]);
  });

  it("has no parent and no kind for a copy that holds the parent's own handoff lineage", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("old-main", () => boundParentState(), {});
    const { call } = loadExtension({ context: "child", registry });
    const parent = SessionManager.create(top, join(top, "sessions"));
    parent.appendCustomEntry("session-lineage", {
      kind: "handoff",
      parentSessionId: "old-main",
      parentSessionPath: "/path/to/old.jsonl",
      goal: "next goal",
    });
    parent.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: linked, commonDir });
    const copy = SessionManager.inMemory(top, undefined, parent.getBranch());
    call(
      "before_agent_start",
      { messageType: "user", systemPrompt: "base", prompt: "go" },
      {
        sessionManager: copy,
        cwd: top,
        hasUI: false,
      },
    );
    expect(listed(registry, copy.getSessionId())).toEqual([
      { sessionId: copy.getSessionId(), kind: "child" },
    ]);
  });

  it("drops a lineage kind that is not a child kind, keeping the parent", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("parent-1", () => boundParentState(), {});
    const { call } = loadExtension({ context: "child", registry });
    const ctx = lineageChild("something-else", "parent-1");
    call("before_agent_start", { messageType: "user", systemPrompt: "base", prompt: "go" }, ctx);
    expect(listed(registry, ctx.sessionManager.getSessionId())).toEqual([
      { sessionId: ctx.sessionManager.getSessionId(), kind: "child", parentId: "parent-1" },
    ]);
  });
});
