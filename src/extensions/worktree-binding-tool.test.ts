import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  BIND_TITLES,
  WORKTREE_BINDING_CUSTOM_TYPE,
  comparablePath,
  isMainCheckout,
  mainCheckoutOf,
  measureWorkplaces,
  planWorkplaces,
  resolveBindingState,
  type BindingState,
} from "./worktree-binding-core.ts";
import { createWorktreeBindingExtension } from "./worktree-binding.ts";
import { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";
import {
  addWorktree,
  git,
  makeFixture,
  removeTree,
  type BindingData,
  type Fixture,
} from "./worktree-binding-test-support.ts";

let fx: Fixture;
let ownWorktree: string;
let otherWorktree: string;

beforeAll(() => {
  fx = makeFixture("worktree-binding-tool-");
  ownWorktree = addWorktree(fx.main, join(fx.main, ".wt", "own"), "own");
  otherWorktree = addWorktree(fx.other, join(fx.root, "wt", "o1"), "o1");
}, 60_000);

afterAll(async () => {
  await removeTree(fx.root);
});

type Handler = (event: any, ctx: any) => any;

interface RigOptions {
  cwd?: string;
  hasUI?: boolean;
  context?: "main" | "child";
  binding?: BindingData;
  noRegistry?: boolean;
  labels?: Record<string, string>;
  write?: "ok" | "unavailable" | "throw";
  confirm?: (title: string, message: string, opts: { signal?: AbortSignal }) => Promise<boolean>;
}

const counts = new Map<string, number | undefined>();

function setCount(path: string, count: number | undefined): void {
  counts.set(comparablePath(path), count);
}

const countUncommitted = vi.fn(async (root: string): Promise<number | undefined> => {
  const key = comparablePath(root);
  return counts.has(key) ? counts.get(key) : 0;
});

function rig(options: RigOptions = {}) {
  counts.clear();
  countUncommitted.mockClear();
  const handlers = new Map<string, Handler>();
  const tools = new Map<string, any>();
  const registerTool = vi.fn((tool: any) => tools.set(tool.name, tool));
  const cwd = options.cwd ?? fx.root;
  const sessionManager = SessionManager.inMemory(cwd);
  if (options.binding) {
    sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, options.binding);
  }
  const written: BindingData[] = [];
  const registry = options.noRegistry
    ? undefined
    : new WorktreeBindingRegistry({
        requestBinding: () => "written",
        label: (id) => options.labels?.[id],
        bindNow: (_id, data) => {
          if (options.write === "throw") throw new Error("disk full");
          if (options.write === "unavailable") return "unavailable";
          written.push(data);
          sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, data);
          return "written";
        },
      });
  const sessionId = sessionManager.getSessionId();
  registry?.register(sessionId, () => resolveBindingState(sessionManager), {});
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerCommand: () => {},
    registerTool,
  };
  void createWorktreeBindingExtension({
    context: options.context ?? "main",
    registry,
    countUncommitted,
  })(pi as never);
  const confirm = vi.fn(options.confirm ?? (async () => true));
  const notify = vi.fn();
  const ctx = { sessionManager, cwd, hasUI: options.hasUI ?? true, ui: { confirm, notify } };
  const tool = tools.get("bind_worktree");
  const execute = (
    params: { path: string | null; reason?: string },
    id = "id1",
    signal?: AbortSignal,
  ): Promise<any> =>
    tool.execute(id, { reason: "because", ...params }, signal, undefined, ctx) as Promise<any>;
  const assistant = (...calls: [string, string][]): void => {
    handlers.get("message_end")!(
      {
        message: {
          role: "assistant",
          content: calls.map(([id, name]) => ({ type: "toolCall", id, name, arguments: {} })),
        },
      },
      ctx,
    );
  };
  const toolCall = (id: string, name = "write", input: object = { path: "x.txt" }): any =>
    handlers.get("tool_call")!({ toolName: name, toolCallId: id, input }, ctx);
  const fire = (name: string, event: object = {}): unknown => handlers.get(name)?.(event, ctx);
  return {
    tool,
    tools,
    registerTool,
    registry,
    sessionId,
    sessionManager,
    ctx,
    confirm,
    notify,
    written,
    execute,
    assistant,
    toolCall,
    fire,
    handlers,
  };
}

type Rig = ReturnType<typeof rig>;

function otherSession(r: Rig, id: string, state: BindingState | (() => BindingState)): void {
  r.registry!.register(id, typeof state === "function" ? state : () => state, {});
}

function boundState(root: string): BindingState {
  return { kind: "bound", root, commonDir: fx.commonDir, gitDir: root, branch: "b" };
}

const bindingB = (): BindingData => ({ root: fx.b, commonDir: fx.commonDir });
const bindingT2 = (): BindingData => ({ root: fx.t2, commonDir: fx.commonDir });

function text(result: any): string {
  return (result.content as { text: string }[]).map((block) => block.text).join("\n");
}

function lastEntry(r: Rig): unknown {
  const entries = r.sessionManager
    .getEntries()
    .filter(
      (entry: any) => entry.type === "custom" && entry.customType === WORKTREE_BINDING_CUSTOM_TYPE,
    );
  return (entries.at(-1) as any)?.data;
}

describe("registering bind_worktree", () => {
  it("registers one sequential tool in a main session and none in a child", () => {
    const main = rig();
    expect(main.registerTool).toHaveBeenCalledTimes(1);
    expect(main.tool.name).toBe("bind_worktree");
    expect(main.tool.executionMode).toBe("sequential");
    const child = rig({ context: "child" });
    expect(child.registerTool).not.toHaveBeenCalled();
    expect(child.tool).toBeUndefined();
  });
});

describe("when the user is asked", () => {
  it("does not ask for a bind to a linked worktree nobody else uses, writes at once and tells the user", async () => {
    const r = rig({ hasUI: true });
    setCount(fx.main, 3);
    setCount(fx.b, 1);
    const result = await r.execute({ path: fx.b, reason: "work on b" });
    expect(result.isError).not.toBe(true);
    expect(r.confirm).not.toHaveBeenCalled();
    expect(r.written).toEqual([bindingB()]);
    expect(lastEntry(r)).toEqual(bindingB());
    expect(r.notify).toHaveBeenCalledTimes(1);
    expect(r.notify.mock.calls[0]![0]).toContain(fx.b);
    expect(r.notify.mock.calls[0]![0]).toContain("work on b");
    expect(result.details.confirmed).toBe(false);
    expect(result.details.asked).toBe(false);
    expect(result.details.triggers).toEqual([]);
    expect(result.details.repos).toEqual([
      {
        before: { path: fx.main, uncommitted: 3 },
        after: { path: fx.b, uncommitted: 1 },
      },
    ]);
    expect(text(result)).toContain("3 uncommitted changes");
    expect(text(result)).toContain("1 uncommitted change");
  });

  it("writes without asking when the host has no UI", async () => {
    const r = rig({ hasUI: false });
    const result = await r.execute({ path: fx.b });
    expect(result.isError).not.toBe(true);
    expect(r.confirm).not.toHaveBeenCalled();
    expect(r.written).toHaveLength(1);
  });

  it("does not ask to unbind from a worktree counted as clean", async () => {
    const r = rig({ binding: bindingB() });
    setCount(fx.b, 0);
    const result = await r.execute({ path: null });
    expect(result.isError).not.toBe(true);
    expect(r.confirm).not.toHaveBeenCalled();
    expect(lastEntry(r)).toEqual({ root: null });
    expect(r.notify).toHaveBeenCalledTimes(1);
    expect(text(result)).toContain("0 uncommitted changes");
  });

  it("does not ask to switch within a repository from a worktree counted as clean", async () => {
    const r = rig({ binding: bindingB() });
    const result = await r.execute({ path: fx.t2 });
    expect(result.isError).not.toBe(true);
    expect(r.confirm).not.toHaveBeenCalled();
    expect(lastEntry(r)).toEqual(bindingT2());
    expect(result.details.repos).toHaveLength(1);
    expect(result.details.repos[0].before.path).toBe(fx.b);
    expect(result.details.repos[0].after.path).toBe(fx.t2);
  });

  it("asks for a worktree of the repository the session runs in", async () => {
    const r = rig({ cwd: fx.main });
    const result = await r.execute({ path: ownWorktree });
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(r.confirm.mock.calls[0]![0]).toBe(BIND_TITLES.bind);
    expect(r.confirm.mock.calls[0]![1]).toContain(
      "is a worktree of the repository this session runs in",
    );
    expect(result.details.triggers).toEqual(["own-repo"]);
    expect(result.isError).not.toBe(true);
    expect(r.notify).not.toHaveBeenCalled();
  });

  it("asks for a main checkout", async () => {
    const r = rig();
    const result = await r.execute({ path: fx.main });
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(result.details.triggers).toEqual(["main-checkout"]);
    expect(r.confirm.mock.calls[0]![1]).toContain("main checkout");
    expect(isMainCheckout(fx.main)).toBe(true);
    expect(isMainCheckout(fx.b)).toBe(false);
  });

  it("asks when another session of this window is bound to the target, and names it", async () => {
    const r = rig({ labels: { "other-session": "fix-dialog" } });
    otherSession(r, "other-session", boundState(fx.b));
    const result = await r.execute({ path: fx.b });
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(result.details.triggers).toEqual(["shared-target"]);
    expect(result.details.otherSessions).toEqual({
      count: 1,
      unreadable: 0,
      sessions: [{ sessionId: "other-session", kind: "main" }],
    });
    const listing = `Other sessions of this window are already bound to ${fx.b}:\n- chat "fix-dialog"`;
    expect(r.confirm.mock.calls[0]![1]).toContain(listing);
    expect(text(result)).toContain(listing);
  });

  it("counts a child session of this window as another session, and says what kind of child it is", async () => {
    const r = rig({ labels: { "parent-session": "fix-dialog" } });
    r.registry!.registerChild(
      "child-session",
      () => boundState(fx.b),
      {},
      {
        parentId: "parent-session",
        childKind: "skill-fork",
      },
    );
    const result = await r.execute({ path: fx.b });
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(result.details.otherSessions.sessions).toEqual([
      {
        sessionId: "child-session",
        kind: "child",
        parentId: "parent-session",
        childKind: "skill-fork",
      },
    ]);
    expect(r.confirm.mock.calls[0]![1]).toContain('- a skill-fork child of chat "fix-dialog"');
    expect(text(result)).toContain('- a skill-fork child of chat "fix-dialog"');
    r.registry!.dispose();
  });

  it("says a child with no recorded parent has none, and names a parent the host cannot label by its short id", async () => {
    const r = rig();
    r.registry!.registerChild("child-a", () => boundState(fx.b), {});
    r.registry!.registerChild(
      "child-b",
      () => boundState(fx.b),
      {},
      {
        parentId: "0123456789abcdef",
        childKind: "subagent",
      },
    );
    const result = await r.execute({ path: fx.b });
    const message: string = r.confirm.mock.calls[0]![1];
    expect(message).toContain("- a child session whose parent is not recorded");
    expect(message).toContain("- a subagent of session 01234567");
    expect(text(result)).toContain("- a subagent of session 01234567");
    r.registry!.dispose();
  });

  it("does not ask because of another session whose binding has stopped", async () => {
    const r = rig();
    otherSession(r, "stopped-session", {
      kind: "stopped",
      root: fx.b,
      commonDir: fx.commonDir,
      cause: "root-missing",
    });
    await r.execute({ path: fx.b });
    expect(r.confirm).not.toHaveBeenCalled();
  });

  it("asks when another session's binding cannot be read", async () => {
    const r = rig();
    otherSession(r, "broken-session", () => {
      throw new Error("unreadable");
    });
    const result = await r.execute({ path: fx.b });
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(result.details.triggers).toEqual(["shared-target"]);
    expect(result.details.otherSessions).toEqual({ count: 0, unreadable: 1, sessions: [] });
    expect(r.confirm.mock.calls[0]![1]).toContain("could not be read");
    expect(r.confirm.mock.calls[0]![1]).not.toContain("already bound");
  });

  it("asks to unbind from a worktree with uncommitted changes and shows both places", async () => {
    const r = rig({ binding: bindingB() });
    setCount(fx.b, 2);
    setCount(fx.main, 5);
    const result = await r.execute({ path: null, reason: "finish" });
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(r.confirm.mock.calls[0]![0]).toBe(BIND_TITLES.unbind);
    const message = r.confirm.mock.calls[0]![1] as string;
    expect(message).toContain("Reason: finish");
    expect(message).toContain(`${fx.b} (2 uncommitted changes)`);
    expect(message).toContain(`${fx.main} (5 uncommitted changes)`);
    expect(result.details.triggers).toEqual(["leaving-uncommitted"]);
    expect(text(result)).toContain(`${fx.b} (2 uncommitted changes)`);
    expect(text(result)).toContain(`${fx.main} (5 uncommitted changes)`);
    expect(r.notify).not.toHaveBeenCalled();
  });

  it("asks to unbind from a worktree whose changes cannot be counted, and says unknown", async () => {
    const r = rig({ binding: bindingB() });
    setCount(fx.b, undefined);
    const result = await r.execute({ path: null });
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(r.confirm.mock.calls[0]![1]).toContain("uncommitted changes unknown");
    expect(result.details.triggers).toEqual(["leaving-uncommitted"]);
  });

  it("asks to switch away from a worktree with uncommitted changes", async () => {
    const r = rig({ binding: bindingB() });
    setCount(fx.b, 1);
    const result = await r.execute({ path: fx.t2 });
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(r.confirm.mock.calls[0]![0]).toBe(BIND_TITLES.rebind);
    expect(result.details.triggers).toEqual(["leaving-uncommitted"]);
  });

  it("asks to leave a binding whose worktree is gone, without counting it", async () => {
    const gone = addWorktree(fx.main, join(fx.root, "wt", "gone-tool"), "gone-tool");
    const r = rig({ binding: { root: gone, commonDir: fx.commonDir } });
    git(fx.main, "worktree", "remove", "--force", gone);
    expect(resolveBindingState(r.sessionManager).kind).toBe("stopped");
    const result = await r.execute({ path: null });
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(r.confirm.mock.calls[0]![1]).toContain("could not be counted");
    expect(result.details.triggers).toEqual(["leaving-uncommitted"]);
    expect(countUncommitted).not.toHaveBeenCalledWith(gone);
    expect(lastEntry(r)).toEqual({ root: null });
  });

  it("says unchanged and writes nothing when the chat already is in the asked state", async () => {
    const bound = rig({ binding: bindingB() });
    const same = await bound.execute({ path: fx.b });
    expect(same.isError).not.toBe(true);
    expect(same.details.outcome).toBe("unchanged");
    expect(bound.confirm).not.toHaveBeenCalled();
    expect(bound.written).toEqual([]);
    expect(bound.notify).not.toHaveBeenCalled();
    const none = rig();
    const unbound = await none.execute({ path: null });
    expect(unbound.details.outcome).toBe("unchanged");
    expect(none.written).toEqual([]);
  });

  it("reads the string none as unbinding", async () => {
    const r = rig({ binding: bindingB() });
    const result = await r.execute({ path: "none" });
    expect(result.isError).not.toBe(true);
    expect(lastEntry(r)).toEqual({ root: null });
  });

  it.each(["null", " null "])(
    "reads the string %j as unbinding, as a model may send for an intended null",
    async (path) => {
      const r = rig({ binding: bindingB() });
      const result = await r.execute({ path });
      expect(result.isError).not.toBe(true);
      expect(result.details.outcome).toBe("written");
      expect(lastEntry(r)).toEqual({ root: null });
    },
  );
});

describe("the working places and their counts", () => {
  it("names the main checkout of the target's repository as the place before a bind", async () => {
    const r = rig();
    setCount(fx.other, 7);
    setCount(otherWorktree, 4);
    const result = await r.execute({ path: otherWorktree });
    expect(result.details.repos).toEqual([
      {
        before: { path: fx.other, uncommitted: 7 },
        after: { path: otherWorktree, uncommitted: 4 },
      },
    ]);
  });

  it("gives each repository its before and after when switching to another repository", async () => {
    const r = rig({ binding: bindingB() });
    setCount(fx.b, 0);
    setCount(fx.main, 5);
    setCount(fx.other, 7);
    setCount(otherWorktree, 2);
    const result = await r.execute({ path: otherWorktree });
    expect(r.confirm).not.toHaveBeenCalled();
    expect(result.details.repos).toEqual([
      { before: { path: fx.b, uncommitted: 0 }, after: { path: fx.main, uncommitted: 5 } },
      {
        before: { path: fx.other, uncommitted: 7 },
        after: { path: otherWorktree, uncommitted: 2 },
      },
    ]);
    const lines = text(result);
    for (const place of [fx.b, fx.main, fx.other, otherWorktree]) expect(lines).toContain(place);
    expect(lines).toContain("repository 1 of 2");
    expect(lines).toContain("repository 2 of 2");
  });

  it("asks to switch to another repository only for the worktree it leaves", async () => {
    const r = rig({ binding: bindingB() });
    setCount(fx.b, 1);
    setCount(fx.main, 0);
    const result = await r.execute({ path: otherWorktree });
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(result.details.triggers).toEqual(["leaving-uncommitted"]);
    const message = r.confirm.mock.calls[0]![1] as string;
    for (const place of [fx.b, fx.main, fx.other, otherWorktree]) expect(message).toContain(place);
  });

  it("puts the counts in the result of a change the user declined", async () => {
    const r = rig({ binding: bindingB(), confirm: async () => false });
    setCount(fx.b, 2);
    setCount(fx.main, 9);
    const result = await r.execute({ path: null });
    expect(result.isError).toBe(true);
    expect(result.details.outcome).toBe("declined");
    expect(text(result)).toContain(`${fx.b} (2 uncommitted changes)`);
    expect(text(result)).toContain(`${fx.main} (9 uncommitted changes)`);
    expect(lastEntry(r)).toEqual(bindingB());
  });

  it("plans a place with no main checkout and counts it as unknown", async () => {
    const state: BindingState = {
      kind: "bound",
      root: fx.b,
      commonDir: join(fx.root, "bare-repo.git"),
      gitDir: fx.b,
      branch: "b",
    };
    expect(mainCheckoutOf(join(fx.root, "bare-repo.git"))).toBeUndefined();
    expect(mainCheckoutOf(fx.commonDir)).toBe(fx.main);
    const plan = planWorkplaces(state, null);
    expect(plan).toEqual([{ before: fx.b, after: undefined }]);
    const measured = await measureWorkplaces(plan, undefined, async () => 3);
    expect(measured).toEqual([
      {
        before: { path: fx.b, uncommitted: 3 },
        after: { path: undefined, uncommitted: undefined },
      },
    ]);
  });

  it("counts a place once and treats a counting that throws as unknown", async () => {
    const count = vi.fn(async (root: string): Promise<number | undefined> => {
      if (root === "/path/to/bad") throw new Error("no git");
      return 4;
    });
    const measured = await measureWorkplaces(
      [
        { before: "/path/to/a", after: "/path/to/bad" },
        { before: "/path/to/a", after: "/path/to/b" },
      ],
      undefined,
      count,
    );
    expect(count).toHaveBeenCalledTimes(3);
    expect(measured[0]!.after.uncommitted).toBeUndefined();
    expect(measured[1]!.before.uncommitted).toBe(4);
  });

  it("counts the other sessions bound to a root, never the one asking", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("asker", () => boundState(fx.b), {});
    registry.register("same", () => boundState(fx.b), {});
    registry.registerChild("child", () => boundState(fx.b), {});
    registry.register("elsewhere", () => boundState(fx.t2), {});
    registry.register("free", () => ({ kind: "none" }), {});
    registry.register(
      "broken",
      () => {
        throw new Error("x");
      },
      {},
    );
    const { count, unreadable } = registry.countBoundTo(fx.b, "asker");
    expect(unreadable).toBe(1);
    expect(count).toBe(2);
    registry.dispose();
  });

  it("lists the other sessions bound to a root with their kind and parent, never the one asking", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register("asker", () => boundState(fx.b), {});
    registry.register("same", () => boundState(fx.b), {});
    registry.registerChild("plain-child", () => boundState(fx.b), {});
    registry.registerChild(
      "sub",
      () => boundState(fx.b),
      {},
      {
        parentId: "same",
        childKind: "subagent",
      },
    );
    registry.registerChild("orphan", () => boundState(fx.b), {}, { childKind: "skill-fork" });
    registry.register("elsewhere", () => boundState(fx.t2), {});
    registry.register("free", () => ({ kind: "none" }), {});
    registry.register(
      "stopped",
      () => ({ kind: "stopped", root: fx.b, commonDir: fx.commonDir, cause: "root-missing" }),
      {},
    );
    registry.register(
      "broken",
      () => {
        throw new Error("x");
      },
      {},
    );
    const { bound, unreadable } = registry.listBoundTo(fx.b, "asker");
    expect(unreadable).toBe(1);
    expect(bound).toEqual([
      { sessionId: "same", kind: "main" },
      { sessionId: "plain-child", kind: "child" },
      { sessionId: "sub", kind: "child", parentId: "same", childKind: "subagent" },
      { sessionId: "orphan", kind: "child", childKind: "skill-fork" },
    ]);
    expect(bound.length).toBe(registry.countBoundTo(fx.b, "asker").count);
    registry.dispose();
  });

  it("drops a child's meta when it registers again without one", () => {
    const registry = new WorktreeBindingRegistry();
    registry.registerChild(
      "c",
      () => boundState(fx.b),
      {},
      { parentId: "p", childKind: "subagent" },
    );
    registry.registerChild("c", () => boundState(fx.b), {});
    expect(registry.listBoundTo(fx.b, "asker").bound).toEqual([{ sessionId: "c", kind: "child" }]);
    registry.dispose();
  });

  it("asks the host for a session's label, and has none without a host or a host with no label", () => {
    const labelled = new WorktreeBindingRegistry({
      requestBinding: () => "written",
      label: (id) => (id === "s1" ? "fix-dialog" : undefined),
    });
    expect(labelled.label("s1")).toBe("fix-dialog");
    expect(labelled.label("s2")).toBeUndefined();
    expect(
      new WorktreeBindingRegistry({ requestBinding: () => "written" }).label("s1"),
    ).toBeUndefined();
    expect(new WorktreeBindingRegistry().label("s1")).toBeUndefined();
  });
});

describe("a bind_worktree that did not take effect stops the calls after it in the same message", () => {
  async function stopsAfter(r: Rig, make: () => Promise<unknown>): Promise<void> {
    r.assistant(["id1", "bind_worktree"], ["id2", "write"], ["id3", "subagent"]);
    await make();
    for (const [id, name] of [
      ["id2", "write"],
      ["id3", "subagent"],
    ] as const) {
      const verdict = r.toolCall(id, name);
      expect(verdict.block, id).toBe(true);
      expect(verdict.reason).toContain("did not take effect");
    }
  }

  it("stops them when the user declines", async () => {
    const r = rig({ confirm: async () => false });
    await stopsAfter(r, async () => {
      const result = await r.execute({ path: fx.main });
      expect(result.isError).toBe(true);
      expect(result.details.outcome).toBe("declined");
      expect(result.details.laterCalls).toEqual({ scope: "listed", count: 2 });
      expect(text(result)).toContain("will not run");
    });
    expect(r.written).toEqual([]);
  });

  it("stops them when a declined unbind leaves the binding as it was", async () => {
    const r = rig({ binding: bindingB(), confirm: async () => false });
    setCount(fx.b, 1);
    r.assistant(["id1", "bind_worktree"], ["id2", "write"]);
    const result = await r.execute({ path: null });
    expect(result.details.outcome).toBe("declined");
    const verdict = r.toolCall("id2");
    expect(verdict.block).toBe(true);
    expect(verdict.reason).toContain(`bound to ${fx.b}`);
  });

  it("stops them when the confirmation is closed by an abort, which throws", async () => {
    const controller = new AbortController();
    const r = rig({
      confirm: async () => {
        controller.abort();
        return false;
      },
    });
    await stopsAfter(r, async () => {
      await expect(r.execute({ path: fx.main }, "id1", controller.signal)).rejects.toThrow(
        "aborted",
      );
    });
  });

  it("stops them when nobody can be asked", async () => {
    const r = rig({ hasUI: false });
    await stopsAfter(r, async () => {
      const result = await r.execute({ path: fx.main });
      expect(result.details.outcome).toBe("no-ui");
      expect(result.details.asked).toBe(false);
    });
    expect(r.confirm).not.toHaveBeenCalled();
  });

  it.each([
    ["a path outside the working directory", () => join(fx.root, "..")],
    ["a directory that is not a worktree root", () => fx.projects],
    ["a path that does not exist", () => join(fx.root, "no-such-dir")],
  ])("stops them for %s", async (_name, path) => {
    const r = rig();
    await stopsAfter(r, async () => {
      const result = await r.execute({ path: path() });
      expect(result.isError).toBe(true);
      expect(result.details.outcome).toBe("rejected");
      expect(result.details.repos).toEqual([]);
    });
    expect(r.confirm).not.toHaveBeenCalled();
  });

  it("stops them when the entry cannot be written", async () => {
    const r = rig({ write: "unavailable" });
    await stopsAfter(r, async () => {
      const result = await r.execute({ path: fx.b });
      expect(result.details.outcome).toBe("write-failed");
    });
  });

  it("stops them when writing the entry throws", async () => {
    const r = rig({ write: "throw" });
    await stopsAfter(r, async () => {
      const result = await r.execute({ path: fx.b });
      expect(result.details.outcome).toBe("error");
      expect(text(result)).toContain("disk full");
    });
  });

  it("stops them when the call ended as an error with no durationMs, so execute never ran (invalid arguments, a block, tool not found)", async () => {
    const r = rig();
    await stopsAfter(r, async () => {
      await r.fire("tool_execution_end", {
        type: "tool_execution_end",
        toolName: "bind_worktree",
        toolCallId: "id1",
        isError: true,
      });
    });
    expect(r.written).toEqual([]);
  });

  it("does not stop them for a bind_worktree error that ran (durationMs set), a success, or another tool", async () => {
    const ran = rig();
    ran.assistant(["id1", "bind_worktree"], ["id2", "write"]);
    await ran.fire("tool_execution_end", {
      toolName: "bind_worktree",
      toolCallId: "id1",
      isError: true,
      durationMs: 3,
    });
    expect(ran.toolCall("id2")).toBeUndefined();

    const ok = rig();
    ok.assistant(["id1", "bind_worktree"], ["id2", "write"]);
    await ok.fire("tool_execution_end", {
      toolName: "bind_worktree",
      toolCallId: "id1",
      isError: false,
    });
    expect(ok.toolCall("id2")).toBeUndefined();

    const other = rig();
    other.assistant(["id1", "read"], ["id2", "write"]);
    await other.fire("tool_execution_end", {
      toolName: "read",
      toolCallId: "id1",
      isError: true,
    });
    expect(other.toolCall("id2")).toBeUndefined();
  });

  it("does not stop a child's calls for such an error (a child has no bind_worktree)", async () => {
    const r = rig({ context: "child" });
    await r.fire("tool_execution_end", {
      toolName: "bind_worktree",
      toolCallId: "id1",
      isError: true,
    });
    expect(r.toolCall("id2")).toBeUndefined();
  });

  it("stops them when the host has no registry", async () => {
    const r = rig({ noRegistry: true });
    await stopsAfter(r, async () => {
      const result = await r.execute({ path: fx.b });
      expect(result.details.outcome).toBe("error");
    });
  });

  it("lets the calls after it run when the user approves", async () => {
    const r = rig();
    r.assistant(["id1", "bind_worktree"], ["id2", "write"]);
    const result = await r.execute({ path: fx.main });
    expect(result.isError).not.toBe(true);
    expect(result.details.confirmed).toBe(true);
    expect(r.toolCall("id2")).toBeUndefined();
  });

  it("lets the calls after it run when the chat already was in the asked state", async () => {
    const r = rig({ binding: bindingB() });
    r.assistant(["id1", "bind_worktree"], ["id2", "write"]);
    await r.execute({ path: fx.b });
    expect(r.toolCall("id2")).toBeUndefined();
  });

  it("lets the calls after it run when it succeeded without asking", async () => {
    const r = rig();
    r.assistant(["id1", "bind_worktree"], ["id2", "write"]);
    await r.execute({ path: fx.b });
    expect(r.toolCall("id2")).toBeUndefined();
  });

  it("stops each listed call once and leaves the calls before it alone", async () => {
    const r = rig({ confirm: async () => false });
    r.assistant(["id0", "read"], ["id1", "bind_worktree"], ["id2", "write"]);
    await r.execute({ path: fx.main });
    expect(r.toolCall("id0")).toBeUndefined();
    expect(r.toolCall("id2").block).toBe(true);
    expect(r.toolCall("id2")).toBeUndefined();
  });

  it("does not stop the calls of the next assistant message", async () => {
    const r = rig({ confirm: async () => false });
    r.assistant(["id1", "bind_worktree"], ["id2", "write"]);
    await r.execute({ path: fx.main });
    r.assistant(["id4", "write"]);
    expect(r.toolCall("id4")).toBeUndefined();
    expect(r.toolCall("id2")).toBeUndefined();
  });

  it("stops every call until the next assistant message when its own id was not in the message", async () => {
    const r = rig({ confirm: async () => false });
    r.assistant(["id1", "write"]);
    const result = await r.execute({ path: fx.main }, "nested-id");
    expect(result.details.laterCalls).toEqual({ scope: "all", count: 0 });
    expect(r.toolCall("anything").block).toBe(true);
    expect(r.toolCall("anything-else").block).toBe(true);
    r.assistant(["id5", "write"]);
    expect(r.toolCall("anything")).toBeUndefined();
  });

  it("stops every call when no assistant message was seen at all", async () => {
    const r = rig({ confirm: async () => false });
    const result = await r.execute({ path: fx.main });
    expect(result.details.laterCalls).toEqual({ scope: "all", count: 0 });
    expect(r.toolCall("id2").block).toBe(true);
  });

  it("forgets a stop when the run ends and when the session shuts down", async () => {
    const ended = rig({ confirm: async () => false });
    await ended.execute({ path: fx.main }, "nested-id");
    expect(ended.toolCall("x").block).toBe(true);
    ended.fire("agent_end");
    expect(ended.toolCall("x")).toBeUndefined();
    const closed = rig({ confirm: async () => false });
    await closed.execute({ path: fx.main }, "nested-id");
    closed.fire("session_shutdown");
    expect(closed.toolCall("x")).toBeUndefined();
  });

  it("blocks a stopped call before any file or shell rule looks at it", async () => {
    const r = rig({ binding: bindingB(), confirm: async () => false });
    setCount(fx.b, 1);
    r.assistant(["id1", "bind_worktree"], ["id2", "bash"]);
    await r.execute({ path: null });
    const verdict = r.toolCall("id2", "bash", { command: "echo hi" });
    expect(verdict.block).toBe(true);
    expect(verdict.reason).toContain("did not take effect");
  });
});
