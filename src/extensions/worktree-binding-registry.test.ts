import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WORKTREE_BINDING_CUSTOM_TYPE, defaultWorktreeFsIo } from "./worktree-binding-core.ts";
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
  top = realpathSync(mkdtempSync(join(tmpdir(), "worktree-binding-registry-")));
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
  const pi: any = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerCommand: () => {},
    registerTool: () => {},
  };
  void createWorktreeBindingExtension(options)(pi);
  const call = (name: string, event: any, ctx: any) => handlers.get(name)?.(event, ctx);
  return { handlers, call };
}

function boundSession(): SessionManager {
  const sm = SessionManager.inMemory(top);
  sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: linked, commonDir });
  return sm;
}

describe("a request to change a session's binding", () => {
  it("is answered by the host the registry was built with, which gets the session id and the binding", () => {
    const seen: unknown[][] = [];
    const registry = new WorktreeBindingRegistry({
      requestBinding: (sessionId, data) => {
        seen.push([sessionId, data]);
        return "deferred";
      },
    });
    expect(registry.requestBinding("s1", { root: null })).toBe("deferred");
    expect(registry.requestBinding("s2", { root: "/path/to/b", commonDir: "/path/to/k" })).toBe(
      "deferred",
    );
    expect(seen).toEqual([
      ["s1", { root: null }],
      ["s2", { root: "/path/to/b", commonDir: "/path/to/k" }],
    ]);
  });

  it("is unavailable when the registry has no host", () => {
    expect(new WorktreeBindingRegistry().requestBinding("s1", { root: null })).toBe("unavailable");
  });
});

describe("a call run in the bound worktree", () => {
  it("is told to the host with the session id of the call", () => {
    const seen: string[] = [];
    const registry = new WorktreeBindingRegistry({
      requestBinding: () => "written",
      redirected: (sessionId) => seen.push(sessionId),
    });
    registry.noteRedirect("s1");
    registry.noteRedirect("s2");
    expect(seen).toEqual(["s1", "s2"]);
  });

  it("does not throw without a host, without a redirected member, or when the host throws", () => {
    expect(() => new WorktreeBindingRegistry().noteRedirect("s1")).not.toThrow();
    expect(() =>
      new WorktreeBindingRegistry({ requestBinding: () => "written" }).noteRedirect("s1"),
    ).not.toThrow();
    const throwing = new WorktreeBindingRegistry({
      requestBinding: () => "written",
      redirected: () => {
        throw new Error("boom");
      },
    });
    expect(() => throwing.noteRedirect("s1")).not.toThrow();
  });
});

describe("the registry of session bindings", () => {
  it("answers for a registered session and not for an unknown one", () => {
    const registry = new WorktreeBindingRegistry();
    const owner = {};
    registry.register("s1", () => ({ kind: "none" }), owner);
    expect(registry.lookup("s1")).toEqual({ kind: "none" });
    expect(registry.lookup("s2")).toBeUndefined();
  });

  it("reads the state at the moment of the lookup", () => {
    const registry = new WorktreeBindingRegistry();
    let state: any = { kind: "none" };
    registry.register("s1", () => state, {});
    state = { kind: "stopped", root: "/path/to/b", commonDir: undefined, cause: "root-missing" };
    expect(registry.lookup("s1")).toMatchObject({ kind: "stopped" });
  });

  it("gives the bound root as the tool working place and the fallback for everything else", () => {
    const registry = new WorktreeBindingRegistry();
    registry.register(
      "bound",
      () => ({ kind: "bound", root: "/path/to/b", commonDir: "/c", gitDir: "/g", branch: "b" }),
      {},
    );
    registry.register("plain", () => ({ kind: "none" }), {});
    registry.register(
      "stopped",
      () => ({ kind: "stopped", root: "/path/to/b", commonDir: "/c", cause: "root-missing" }),
      {},
    );
    expect(registry.toolWorkplace("bound", "/path/to/r")).toBe("/path/to/b");
    expect(registry.toolWorkplace("plain", "/path/to/r")).toBe("/path/to/r");
    expect(registry.toolWorkplace("stopped", "/path/to/r")).toBe("/path/to/r");
    expect(registry.toolWorkplace("unknown", "/path/to/r")).toBe("/path/to/r");
  });

  it("removes a session only for the owner that registered it", () => {
    const registry = new WorktreeBindingRegistry();
    const first = {};
    const second = {};
    registry.register("s1", () => ({ kind: "none" }), first);
    registry.register("s1", () => ({ kind: "none" }), second);
    registry.unregister("s1", first);
    expect(registry.lookup("s1")).toEqual({ kind: "none" });
    registry.unregister("s1", second);
    expect(registry.lookup("s1")).toBeUndefined();
  });
});

describe("the worktree binding extension of a main session", () => {
  it("registers a session that has no binding", () => {
    const registry = new WorktreeBindingRegistry();
    const { call } = loadExtension({ context: "main", registry });
    const sm = SessionManager.inMemory(top);
    call("session_start", { type: "session_start", reason: "startup" }, { sessionManager: sm });
    expect(registry.lookup(sm.getSessionId())).toEqual({ kind: "none" });
  });

  it("registers a bound session with the state of its worktree", () => {
    const registry = new WorktreeBindingRegistry();
    const { call } = loadExtension({ context: "main", registry });
    const sm = boundSession();
    call("session_start", { type: "session_start", reason: "startup" }, { sessionManager: sm });
    expect(registry.lookup(sm.getSessionId())).toMatchObject({
      kind: "bound",
      root: linked,
      branch: "b",
    });
    expect(registry.toolWorkplace(sm.getSessionId(), top)).toBe(linked);
  });

  it("follows a binding written after the session started", () => {
    const registry = new WorktreeBindingRegistry();
    const { call } = loadExtension({ context: "main", registry });
    const sm = SessionManager.inMemory(top);
    call("session_start", { type: "session_start", reason: "startup" }, { sessionManager: sm });
    expect(registry.toolWorkplace(sm.getSessionId(), top)).toBe(top);
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: linked, commonDir });
    expect(registry.toolWorkplace(sm.getSessionId(), top)).toBe(linked);
  });

  it("unregisters the session at shutdown", () => {
    const registry = new WorktreeBindingRegistry();
    const { call } = loadExtension({ context: "main", registry });
    const sm = SessionManager.inMemory(top);
    call("session_start", { type: "session_start", reason: "startup" }, { sessionManager: sm });
    call("session_shutdown", { type: "session_shutdown", reason: "quit" }, { sessionManager: sm });
    expect(registry.lookup(sm.getSessionId())).toBeUndefined();
  });

  it("keeps the registration of a rebuilt session when the old instance shuts down afterwards", () => {
    const registry = new WorktreeBindingRegistry();
    const oldRun = loadExtension({ context: "main", registry });
    const newRun = loadExtension({ context: "main", registry });
    const sm = SessionManager.inMemory(top);
    const start = { type: "session_start", reason: "startup" };
    oldRun.call("session_start", start, { sessionManager: sm });
    newRun.call("session_start", start, { sessionManager: sm });
    oldRun.call(
      "session_shutdown",
      { type: "session_shutdown", reason: "reload" },
      { sessionManager: sm },
    );
    expect(registry.lookup(sm.getSessionId())).toEqual({ kind: "none" });
  });

  it("does nothing without a registry", () => {
    const { call } = loadExtension({ context: "main" });
    const sm = SessionManager.inMemory(top);
    expect(() =>
      call("session_start", { type: "session_start", reason: "startup" }, { sessionManager: sm }),
    ).not.toThrow();
  });

  it("leaves the system prompt alone, without touching the file system, for a session with no binding", () => {
    const touched: string[] = [];
    const io = {
      realpath: (path: string) => (touched.push(path), defaultWorktreeFsIo.realpath(path)),
      stat: (path: string) => (touched.push(path), defaultWorktreeFsIo.stat(path)),
      readFile: (path: string) => (touched.push(path), defaultWorktreeFsIo.readFile(path)),
      readdir: (path: string) => (touched.push(path), defaultWorktreeFsIo.readdir(path)),
    };
    const { call } = loadExtension({ context: "main", io });
    const sm = SessionManager.inMemory(top);
    expect(
      call(
        "before_agent_start",
        { messageType: "user", systemPrompt: "base", prompt: "go" },
        { sessionManager: sm },
      ),
    ).toBeUndefined();
    expect(touched).toEqual([]);
  });

  it("appends the bound line to the system prompt", () => {
    const { call } = loadExtension({ context: "main" });
    const result = call(
      "before_agent_start",
      { messageType: "user", systemPrompt: "base", prompt: "go" },
      { sessionManager: boundSession() },
    );
    expect(result.systemPrompt).toBe(
      `base\n\n[worktree] This session is bound to ${linked} (branch b). Relative paths in file tools and shell commands resolve in ${linked}. Paths into other checkouts of this repository are redirected to the same place in ${linked}. When you write an instruction that starts a new session to continue this work, begin its first line with wt:${linked} so that session binds to this worktree.`,
    );
    expect(result.message).toBeUndefined();
  });

  it("adds no line for a binding that has stopped", () => {
    const { call } = loadExtension({ context: "main" });
    const sm = SessionManager.inMemory(top);
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, {
      root: join(top, "wt", "never-created"),
      commonDir,
    });
    expect(
      call(
        "before_agent_start",
        { messageType: "user", systemPrompt: "base", prompt: "go" },
        { sessionManager: sm },
      ),
    ).toBeUndefined();
  });

  it("passes the binding change on as a message that is not displayed", () => {
    const { call } = loadExtension({ context: "main" });
    const sm = SessionManager.inMemory(top);
    sm.appendMessage({ role: "user", content: "hi", timestamp: 1 } as any);
    sm.appendMessage({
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
    } as any);
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: linked, commonDir });
    const result = call(
      "before_agent_start",
      { messageType: "user", systemPrompt: "base", prompt: "go" },
      { sessionManager: sm },
    );
    expect(result.message).toEqual({
      customType: "pi-studio-worktree-change",
      content: `[worktree] binding changed: none → ${linked}`,
      display: false,
    });
    expect(result.systemPrompt).toContain(`This session is bound to ${linked}`);
  });

  it("gives a custom run the bound line but leaves the change message to the next user run", () => {
    const { call } = loadExtension({ context: "main" });
    const sm = SessionManager.inMemory(top);
    sm.appendMessage({ role: "user", content: "hi", timestamp: 1 } as any);
    sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: linked, commonDir });
    const custom = call(
      "before_agent_start",
      {
        messageType: "custom",
        systemPrompt: "base",
        message: { customType: "skill-fork-result", content: "done", display: true },
      },
      { sessionManager: sm },
    );
    expect(custom.message).toBeUndefined();
    expect(custom.systemPrompt).toContain(`This session is bound to ${linked}`);
    const user = call(
      "before_agent_start",
      { messageType: "user", systemPrompt: "base", prompt: "go" },
      { sessionManager: sm },
    );
    expect(user.message?.content).toBe(`[worktree] binding changed: none → ${linked}`);
  });
});
