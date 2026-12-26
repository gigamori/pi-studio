import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({
      get: (key: string) => (key === "gitCheckpoint.enabled" ? true : undefined),
    }),
  },
  window: { showInformationMessage: vi.fn(), showWarningMessage: vi.fn() },
}));

await import("./vscode-platform.ts");
const { CheckpointManager } = await import("./checkpoint-manager.ts");
import type { Checkpoint, CheckpointHost } from "./checkpoint-manager.ts";
import { autoCheckpointExtension } from "./extensions/auto-checkpoint.ts";

vi.setConfig({ testTimeout: 30_000 });

const CHECKPOINT_STATE_KEY = "pi.gitCheckpoint.v2";

function cp(id: string, sessionId: string, repoRoot?: string): Checkpoint {
  return {
    id,
    ref: `refs/pi-checkpoints/${id}`,
    stashSha: `sha-${id}`,
    origin: "manual",
    entryId: `entry-${id}`,
    sessionId,
    headSha: "head",
    branchName: "main",
    createdAt: 1,
    repoRoot,
  };
}

function makeHost(stored: Checkpoint[], repoRoot: string | undefined) {
  const store = new Map<string, unknown>([[CHECKPOINT_STATE_KEY, stored]]);
  const posted: any[] = [];
  const postedTargets: any[] = [];
  const host = {
    postEvent: (t: any, e: any) => {
      posted.push(e);
      postedTargets.push(t);
    },
    activeEntry: undefined,
    sessionRegistry: new Map(),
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
    sessionCwd: "/repoA",
    activeSession: undefined,
    activeUiCache: { gitBranch: undefined },
    refreshTreeIfOpen: () => {},
    confirmViaWebView: async () => null,
    inputViaWebView: async () => null,
    selectViaWebView: async () => null,
    originSession: () => undefined,
    getGitRepoRoot: (_cwd: string) => repoRoot,
    getSessionPathById: async () => null,
    openSourceSession: async () => {},
  };
  return { host: host as unknown as CheckpointHost, store, posted, postedTargets };
}

describe("CheckpointManager.loadCheckpoints", () => {
  it("keeps every record of the workspace and gives a legacy record the window's repo", async () => {
    const legacy = cp("legacy", "s1");
    const mineA = cp("a", "s1", "/repoA");
    const otherB = cp("b", "s2", "/repoB");
    const { host, store } = makeHost([legacy, mineA, otherB], "/repoA");
    const mgr = new CheckpointManager(host);

    mgr.loadCheckpoints();

    const ids = mgr
      .getCheckpoints()
      .map((c) => c.id)
      .sort();
    expect(ids).toEqual(["a", "b", "legacy"]);
    expect(mgr.getCheckpoints().find((c) => c.id === "legacy")?.repoRoot).toBe("/repoA");
    expect(mgr.getCheckpoints().find((c) => c.id === "b")?.repoRoot).toBe("/repoB");
    expect(mgr.getCheckpointSessionId("b")).toBe("s2");
    const persisted = store.get(CHECKPOINT_STATE_KEY) as Checkpoint[];
    expect(persisted.map((c) => c.id).sort()).toEqual(["a", "b", "legacy"]);
  });

  it("resolves a checkpoint's owning session id", async () => {
    const { host } = makeHost([cp("x", "sX", "/repoA")], "/repoA");
    const mgr = new CheckpointManager(host);
    mgr.loadCheckpoints();
    expect(mgr.getCheckpointSessionId("x")).toBe("sX");
    expect(mgr.getCheckpointSessionId("missing")).toBeUndefined();
  });
});

describe("CheckpointManager.validateCheckpoints (C1)", () => {
  const dirs: string[] = [];

  afterEach(() => {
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

  it("keeps a ref that another window or worktree recorded, even with no records of its own", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-cp-validate-"));
    dirs.push(dir);
    git(dir, ["init", "-q"]);
    git(dir, ["config", "user.email", "t@t"]);
    git(dir, ["config", "user.name", "t"]);
    fs.writeFileSync(path.join(dir, "a.txt"), "base\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "init"]);
    const foreign = "refs/pi-checkpoints/foreign-window";
    git(dir, ["update-ref", foreign, "HEAD"]);
    const { host } = makeHost([], dir);
    (host as any).sessionCwd = dir;
    const mgr = new CheckpointManager(host);
    mgr.loadCheckpoints();

    mgr.validateCheckpoints();

    expect(
      git(dir, ["for-each-ref", "--format=%(refname)", "refs/pi-checkpoints/"]),
      "a checkpoint ref this window holds no record of is not deleted",
    ).toBe(foreign);
  });
});

describe("CheckpointManager.pushToolCheckpointMap", () => {
  it("posts an (empty) tool_checkpoint_map to the given session/target", async () => {
    const { host, posted, postedTargets } = makeHost([], "/repoA");
    const mgr = new CheckpointManager(host);
    mgr.pushToolCheckpointMap("s1", { to: "session", sessionId: "s1" });
    expect(posted).toEqual([{ kind: "tool_checkpoint_map", map: {} }]);
    expect(postedTargets).toEqual([{ to: "session", sessionId: "s1" }]);
  });
});

describe("CheckpointManager.recordToolCheckpoint (K-3)", () => {
  it("posts to the owning session even when it is not the active session", async () => {
    const { host, postedTargets } = makeHost([], "/repoA");
    const mgr = new CheckpointManager(host) as unknown as {
      recordToolCheckpoint(sessionId: string, toolCallId: string, checkpointId: string): void;
    };
    mgr.recordToolCheckpoint("B", "tc-1", "cp-1");
    expect(postedTargets).toEqual([{ to: "sessionIfShown", sessionId: "B" }]);
  });

  it("is idempotent: recording the same tool call and checkpoint again leaves the map unchanged", async () => {
    const { host, posted } = makeHost([], "/repoA");
    const mgr = new CheckpointManager(host) as unknown as {
      recordToolCheckpoint(sessionId: string, toolCallId: string, checkpointId: string): void;
    };
    mgr.recordToolCheckpoint("B", "tc-1", "cp-1");
    mgr.recordToolCheckpoint("B", "tc-1", "cp-1");
    mgr.recordToolCheckpoint("B", "tc-1", "cp-1");
    const maps = posted.filter((e) => e.kind === "tool_checkpoint_map").map((e) => e.map);
    expect(maps).toHaveLength(3);
    for (const map of maps) expect(map).toEqual({ "tc-1": "cp-1" });
  });

  it("keeps other tool calls and other sessions' maps when one entry is recorded again", async () => {
    const { host, posted } = makeHost([], "/repoA");
    const mgr = new CheckpointManager(host) as unknown as {
      recordToolCheckpoint(sessionId: string, toolCallId: string, checkpointId: string): void;
    };
    mgr.recordToolCheckpoint("B", "tc-1", "cp-1");
    mgr.recordToolCheckpoint("B", "tc-2", "cp-1");
    mgr.recordToolCheckpoint("C", "tc-9", "cp-9");
    mgr.recordToolCheckpoint("B", "tc-1", "cp-1");
    const last = posted.filter((e) => e.kind === "tool_checkpoint_map").at(-1);
    expect(last.map).toEqual({ "tc-1": "cp-1", "tc-2": "cp-1" });
  });
});

describe("CheckpointManager confirm dialog owner attribution", () => {
  function setup() {
    const { host, store, posted } = makeHost([], "/repoA");
    const confirms: Array<{
      message: string;
      buttons: string[];
      signal: AbortSignal | undefined;
      owner: string | undefined;
    }> = [];
    (host as unknown as { confirmViaWebView: unknown }).confirmViaWebView = async (
      message: string,
      buttons: string[],
      signal?: AbortSignal,
      owner?: string,
    ) => {
      confirms.push({ message, buttons, signal, owner });
      return null;
    };
    return { host, store, posted, confirms, mgr: new CheckpointManager(host) };
  }

  it("attributes the auto-checkpoint git-init dialog to the session that ran the mutating tool", async () => {
    const { host, confirms, mgr } = setup();
    (host as unknown as { sessionRegistry: Map<string, unknown> }).sessionRegistry = new Map([
      [
        "B",
        {
          session: { sessionName: "Session B" },
          turnFirstMutatingSeen: false,
          pendingTurnCheckpoint: undefined,
          currentTurnCheckpointId: undefined,
        },
      ],
    ]);

    await mgr.maybeCreateAutoCheckpointForTool("write", {}, "tc-1", "B");

    expect(confirms).toHaveLength(1);
    expect(confirms[0]?.owner).toBe("B");
  });

  it("leaves the manual checkpoint git-init dialog ownerless even when the same session context is available", async () => {
    const { host, confirms, mgr } = setup();
    (host as unknown as { sessionRegistry: Map<string, unknown> }).sessionRegistry = new Map([
      [
        "B",
        {
          session: { sessionName: "Session B" },
          turnFirstMutatingSeen: false,
          pendingTurnCheckpoint: undefined,
          currentTurnCheckpointId: undefined,
        },
      ],
    ]);

    await mgr.handleManualCheckpoint("label");

    expect(confirms).toHaveLength(1);
    expect(confirms[0]?.owner).toBeUndefined();
  });
});

describe("CheckpointManager.handleManualCheckpoint origin", () => {
  it("owns the label dialog by the session the originating face shows, and by none without an origin", async () => {
    const { host } = makeHost([], "/repoA");
    const inputs: unknown[][] = [];
    Object.assign(host, {
      originSession: (origin: string) =>
        origin === "surface-F" ? { sessionId: "session-F" } : undefined,
      inputViaWebView: async (...args: unknown[]) => {
        inputs.push(args);
        return null;
      },
    });
    const mgr = new CheckpointManager(host);

    await mgr.handleManualCheckpoint(undefined, "surface-F");
    await mgr.handleManualCheckpoint();

    expect(inputs.map((args) => args[5])).toEqual(["session-F", undefined]);
  });
});

describe("CheckpointManager.handleManualCheckpoint attribution", () => {
  const dirs: string[] = [];

  afterEach(() => {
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

  function makeDir(state: "plain" | "empty-repo" | "committed"): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-cp-manual-"));
    dirs.push(dir);
    if (state === "plain") return dir;
    git(dir, ["init", "-q"]);
    git(dir, ["config", "user.email", "t@t"]);
    git(dir, ["config", "user.name", "t"]);
    git(dir, ["config", "core.autocrlf", "false"]);
    if (state === "committed") {
      fs.writeFileSync(path.join(dir, "a.txt"), "base\n");
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-qm", "init"]);
    }
    return dir;
  }

  function fakeSession(tag: string) {
    return {
      sessionId: `session-${tag}`,
      sessionName: `Session ${tag}`,
      sessionManager: {
        getLeafId: () => `leaf-${tag}`,
        getEntry: () => ({ id: `leaf-${tag}`, type: "message" }),
      },
    };
  }

  function setup(cwd: string) {
    const faceSession = fakeSession("F");
    const activeSession = fakeSession("S");
    const { host } = makeHost([], undefined);
    const confirms: Array<{ message: string; owner: string | undefined }> = [];
    Object.assign(host, {
      sessionCwd: cwd,
      activeSession,
      originSession: (origin: string) => (origin === "surface-F" ? faceSession : undefined),
      sessionRegistry: new Map([
        ["session-F", { session: faceSession }],
        ["session-S", { session: activeSession }],
      ]),
      confirmViaWebView: async (
        message: string,
        _buttons: string[],
        _signal?: AbortSignal,
        owner?: string,
      ) => {
        confirms.push({ message, owner });
        return "Cancel";
      },
    });
    const pushes: unknown[][] = [];
    Object.assign(host, { pushState: (...args: unknown[]) => pushes.push(args) });
    return { mgr: new CheckpointManager(host), confirms, pushes };
  }

  it("records a checkpoint taken from a face against the session that face shows", async () => {
    const { mgr } = setup(makeDir("committed"));

    await mgr.handleManualCheckpoint("mine", "surface-F");

    const [record, ...rest] = mgr.getCheckpoints();
    expect(rest, "one checkpoint is taken").toHaveLength(0);
    expect.soft(record?.sessionId).toBe("session-F");
    expect.soft(record?.sessionName).toBe("Session F");
    expect.soft(record?.entryId).toBe("leaf-F");
  });

  it("records the active session when the command comes without an origin", async () => {
    const { mgr } = setup(makeDir("committed"));

    await mgr.handleManualCheckpoint("mine");

    const [record, ...rest] = mgr.getCheckpoints();
    expect(rest, "one checkpoint is taken").toHaveLength(0);
    expect.soft(record?.sessionId).toBe("session-S");
    expect.soft(record?.entryId).toBe("leaf-S");
  });

  it("repaints the session the checkpoint is attributed to, after the default push", async () => {
    const { mgr, pushes } = setup(makeDir("committed"));

    await mgr.handleManualCheckpoint("mine", "surface-F");

    expect(mgr.getCheckpoints(), "one checkpoint is taken").toHaveLength(1);
    expect(pushes.at(-1)).toEqual([{ to: "session", sessionId: "session-F" }, "session-F"]);
  });

  it("makes only the default push when the command comes without an origin", async () => {
    const { mgr, pushes } = setup(makeDir("committed"));

    await mgr.handleManualCheckpoint("mine");

    expect(mgr.getCheckpoints(), "one checkpoint is taken").toHaveLength(1);
    expect(pushes.every((args) => args.length === 0)).toBe(true);
  });

  it("makes no push for a checkpoint that was not taken", async () => {
    const { mgr, pushes } = setup(makeDir("plain"));

    await mgr.handleManualCheckpoint("mine", "surface-F");

    expect(mgr.getCheckpoints()).toHaveLength(0);
    expect(pushes).toEqual([]);
  });

  it("addresses the git init question to the session the face shows", async () => {
    const { mgr, confirms } = setup(makeDir("plain"));

    await mgr.handleManualCheckpoint("mine", "surface-F");

    expect(confirms, "the user is asked once and declines").toHaveLength(1);
    expect(confirms[0]?.message).toContain("Initialize git here?");
    expect(confirms[0]?.owner).toBe("session-F");
  });

  it("addresses the initial commit question to the session the face shows", async () => {
    const { mgr, confirms } = setup(makeDir("empty-repo"));

    await mgr.handleManualCheckpoint("mine", "surface-F");

    expect(confirms, "the user is asked once and declines").toHaveLength(1);
    expect(confirms[0]?.message).toContain("Create an empty initial commit?");
    expect(confirms[0]?.owner).toBe("session-F");
  });

  it("leaves both questions without an owner when the command comes without an origin", async () => {
    const plain = setup(makeDir("plain"));
    const empty = setup(makeDir("empty-repo"));

    await plain.mgr.handleManualCheckpoint("mine");
    await empty.mgr.handleManualCheckpoint("mine");

    expect(plain.confirms.map((c) => c.owner)).toEqual([undefined]);
    expect(empty.confirms.map((c) => c.owner)).toEqual([undefined]);
  });
});

describe("CheckpointManager.openCheckpointMenu origin", () => {
  it("K1o: opening another session's checkpoint from the menu hands the originating face to the host", async () => {
    const { host } = makeHost([cp("cp-x", "sX", "/repoA")], "/repoA");
    const opened: unknown[][] = [];
    Object.assign(host, {
      getSessionPathById: async () => "/sessions/x.jsonl",
      selectViaWebView: async () => "open:cp-x",
      openSourceSession: async (...args: unknown[]) => {
        opened.push(args);
      },
    });
    const mgr = new CheckpointManager(host);
    mgr.loadCheckpoints();
    vi.spyOn(mgr, "validateCheckpoints").mockImplementation(() => {});

    await mgr.openCheckpointMenu(["cp-x"], "surface-P");

    expect(opened).toEqual([["cp-x", "surface-P"]]);
  });
});

describe("CheckpointManager restore and delete chosen from the menu of a face showing another session", () => {
  const repos: string[] = [];

  afterEach(() => {
    for (const dir of repos.splice(0)) {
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

  function makeRepo(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-cp-menu-"));
    repos.push(dir);
    git(dir, ["init", "-q"]);
    git(dir, ["config", "user.email", "t@t"]);
    git(dir, ["config", "user.name", "t"]);
    git(dir, ["config", "core.autocrlf", "false"]);
    fs.writeFileSync(path.join(dir, "a.txt"), "base\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "init"]);
    return dir;
  }

  function fakeSession(tag: string) {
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

  function setup(opts: {
    cwd: string;
    action: "restore" | "delete";
    answer?: string | null | ((buttons: string[]) => string | null);
  }) {
    const faceSession = fakeSession("F");
    const activeSession = fakeSession("S");
    const { host } = makeHost([], undefined);
    const confirms: Array<{ message: string; buttons: string[]; owner: string | undefined }> = [];
    const pushes: Array<{ kind: "state" | "messages"; args: unknown[] }> = [];
    Object.assign(host, {
      sessionCwd: opts.cwd,
      activeSession,
      originSession: () => faceSession,
      sessionRegistry: new Map([
        ["session-F", { session: faceSession }],
        ["session-S", { session: activeSession }],
      ]),
      confirmViaWebView: async (
        message: string,
        buttons: string[],
        _signal?: AbortSignal,
        owner?: string,
      ) => {
        confirms.push({ message, buttons, owner });
        return typeof opts.answer === "function" ? opts.answer(buttons) : (opts.answer ?? null);
      },
      selectViaWebView: async (_pickerId: string, _title: string, items: Array<{ id: string }>) =>
        items.find((i) => i.id.startsWith(`${opts.action}:`))?.id ?? null,
      pushState: (...args: unknown[]) => pushes.push({ kind: "state", args }),
      pushMessages: (...args: unknown[]) => pushes.push({ kind: "messages", args }),
    });
    const mgr = new CheckpointManager(host);
    vi.spyOn(mgr, "validateCheckpoints").mockImplementation(() => {});
    const lastPush = (kind: "state" | "messages") =>
      pushes.filter((p) => p.kind === kind).at(-1)?.args;
    return { mgr, faceSession, activeSession, confirms, pushes, lastPush };
  }

  async function restoreFixture(
    answer: string | ((buttons: string[]) => string | null) = "Restore",
  ) {
    const dir = makeRepo();
    const t = setup({ cwd: dir, action: "restore", answer });
    const base = await (
      t.mgr as unknown as {
        createCheckpoint(
          origin: "manual" | "auto",
          label: string,
          opts: { attribution: { sessionId: string; sessionName: string; entryId: string } },
        ): Promise<Checkpoint | undefined>;
      }
    ).createCheckpoint("manual", "base", {
      attribution: { sessionId: "session-F", sessionName: "Session F", entryId: "leaf-F" },
    });
    expect(base, "the base checkpoint is created in the temp repo").toBeDefined();
    fs.writeFileSync(path.join(dir, "a.txt"), "changed\n");
    t.pushes.length = 0;
    return { ...t, dir, base: base! };
  }

  it("restore: the pre-restore snapshot is attributed to the session the face shows", async () => {
    const t = await restoreFixture();

    await t.mgr.openCheckpointMenu([t.base.id], "surface-P");

    expect(fs.readFileSync(path.join(t.dir, "a.txt"), "utf8"), "the tree is restored").toBe(
      "base\n",
    );
    const pre = t.mgr.getCheckpoints().filter((c) => c.isPreRestore);
    expect(pre, "one pre-restore snapshot is taken").toHaveLength(1);
    expect.soft(pre[0]?.sessionId).toBe("session-F");
    expect.soft(pre[0]?.sessionName).toBe("Session F");
    expect.soft(pre[0]?.entryId).toBe("leaf-F");
  });

  it("restore: the restore notice is appended to the session the face shows", async () => {
    const t = await restoreFixture();

    await t.mgr.openCheckpointMenu([t.base.id], "surface-P");

    expect(fs.readFileSync(path.join(t.dir, "a.txt"), "utf8"), "the tree is restored").toBe(
      "base\n",
    );
    expect.soft(t.faceSession.sessionManager.appendCustomEntry).toHaveBeenCalledTimes(1);
    expect
      .soft(t.faceSession.sessionManager.appendCustomEntry.mock.calls[0]?.[0])
      .toBe("checkpoint_restored");
    expect.soft(t.activeSession.sessionManager.appendCustomEntry).not.toHaveBeenCalled();
  });

  it("restore: the repaint targets the session the face shows", async () => {
    const t = await restoreFixture();

    await t.mgr.openCheckpointMenu([t.base.id], "surface-P");

    expect(fs.readFileSync(path.join(t.dir, "a.txt"), "utf8"), "the tree is restored").toBe(
      "base\n",
    );
    const target = { to: "session", sessionId: "session-F" };
    expect.soft(t.lastPush("state")).toEqual([target, "session-F"]);
    expect.soft(t.lastPush("messages")).toEqual([target, "session-F"]);
  });

  it("restore: the confirmation shown when no safety snapshot can be taken is addressed to the session the face shows", async () => {
    const t = await restoreFixture((buttons) =>
      buttons.includes("Restore") ? "Restore" : "Cancel",
    );
    vi.spyOn(
      t.mgr as unknown as { createCheckpoint(): Promise<undefined> },
      "createCheckpoint",
    ).mockResolvedValue(undefined);

    await t.mgr.openCheckpointMenu([t.base.id], "surface-P");

    expect(
      t.confirms.map((c) => c.buttons),
      "the changed paths are confirmed first, then the missing backup",
    ).toEqual([
      ["Restore", "Cancel"],
      ["Restore without backup", "Cancel"],
    ]);
    expect.soft(t.confirms[0]?.owner).toBe("session-F");
    expect.soft(t.confirms[1]?.owner).toBe("session-F");
    expect(fs.readFileSync(path.join(t.dir, "a.txt"), "utf8"), "nothing is restored").toBe(
      "changed\n",
    );
  });

  it("delete: the confirmation for a manual checkpoint is addressed to the session the face shows", async () => {
    const t = setup({ cwd: "", action: "delete", answer: "Delete" });
    (t.mgr as unknown as { checkpoints: Checkpoint[] }).checkpoints = [cp("cp-1", "session-F")];

    await t.mgr.openCheckpointMenu(["cp-1"], "surface-P");

    expect(t.mgr.getCheckpoints(), "the checkpoint is deleted").toHaveLength(0);
    expect(t.confirms, "a manual checkpoint is confirmed").toHaveLength(1);
    expect.soft(t.confirms[0]?.owner).toBe("session-F");
  });

  it("delete: the repaint targets the session the face shows", async () => {
    const t = setup({ cwd: "", action: "delete", answer: "Delete" });
    (t.mgr as unknown as { checkpoints: Checkpoint[] }).checkpoints = [cp("cp-1", "session-F")];

    await t.mgr.openCheckpointMenu(["cp-1"], "surface-P");

    expect(t.mgr.getCheckpoints(), "the checkpoint is deleted").toHaveLength(0);
    expect
      .soft(t.lastPush("state"))
      .toEqual([{ to: "session", sessionId: "session-F" }, "session-F"]);
  });

  it("delete: an orphaned checkpoint of a vanished session is confirmed and repainted on the session the face shows", async () => {
    const t = setup({ cwd: "", action: "delete", answer: "Delete" });
    (t.mgr as unknown as { checkpoints: Checkpoint[] }).checkpoints = [cp("cp-1", "session-gone")];

    await t.mgr.openCheckpointMenu(["cp-1"], "surface-P");

    expect(t.mgr.getCheckpoints(), "the orphan is force-deleted").toHaveLength(0);
    expect(t.confirms, "a manual checkpoint is confirmed").toHaveLength(1);
    expect.soft(t.confirms[0]?.owner).toBe("session-F");
    expect
      .soft(t.lastPush("state"))
      .toEqual([{ to: "session", sessionId: "session-F" }, "session-F"]);
  });
});

describe("CheckpointManager.maybeCreateAutoCheckpointForTool — PowerShell-only destructive patterns", () => {
  function setup() {
    const { host, store, posted } = makeHost([], "/repoA");
    const confirms: Array<{
      message: string;
      buttons: string[];
      signal: AbortSignal | undefined;
      owner: string | undefined;
    }> = [];
    (host as unknown as { confirmViaWebView: unknown }).confirmViaWebView = async (
      message: string,
      buttons: string[],
      signal?: AbortSignal,
      owner?: string,
    ) => {
      confirms.push({ message, buttons, signal, owner });
      return null;
    };
    (host as unknown as { sessionRegistry: Map<string, unknown> }).sessionRegistry = new Map([
      [
        "B",
        {
          session: { sessionName: "Session B" },
          turnFirstMutatingSeen: false,
          pendingTurnCheckpoint: undefined,
          currentTurnCheckpointId: undefined,
        },
      ],
    ]);
    return { host, store, posted, confirms, mgr: new CheckpointManager(host) };
  }

  it("treats a PowerShell-only destructive command as mutating for the powershell tool", async () => {
    const { confirms, mgr } = setup();
    await mgr.maybeCreateAutoCheckpointForTool(
      "powershell",
      { command: "Remove-Item -Recurse x" },
      "tc-1",
      "B",
    );
    expect(confirms).toHaveLength(1);
    expect(confirms[0]?.owner).toBe("B");
  });

  it("does not treat the same command as mutating for the bash tool", async () => {
    const { confirms, mgr } = setup();
    await mgr.maybeCreateAutoCheckpointForTool(
      "bash",
      { command: "Remove-Item -Recurse x" },
      "tc-1",
      "B",
    );
    expect(confirms).toHaveLength(0);
  });
});

describe("auto-checkpoint — calls a tool makes through ctx.executeTool", () => {
  function setup() {
    const { host, posted } = makeHost([], "/repoA");
    (host as unknown as { sessionRegistry: Map<string, unknown> }).sessionRegistry = new Map([
      [
        "B",
        {
          session: { sessionName: "Session B" },
          turnFirstMutatingSeen: false,
          pendingTurnCheckpoint: undefined,
          currentTurnCheckpointId: undefined,
        },
      ],
    ]);
    const mgr = new CheckpointManager(host);
    const created: string[] = [];
    (mgr as unknown as { createCheckpoint: unknown }).createCheckpoint = async (
      _origin: string,
      label: string,
    ) => {
      created.push(label);
      return { id: `cp-${created.length}` };
    };
    let handler: any;
    autoCheckpointExtension((toolName, args, toolCallId, sessionId) =>
      mgr.maybeCreateAutoCheckpointForTool(toolName, args, toolCallId, sessionId),
    )({
      on: (evt: string, h: any) => {
        if (evt === "tool_call") handler = h;
      },
    } as never);
    const ctx = { sessionManager: { getSessionId: () => "B" } };
    const maps = () =>
      posted.filter((e) => e.kind === "tool_checkpoint_map").map((e) => e.map as object);
    return { handler, ctx, created, maps };
  }

  const write = (ids: object) => ({
    type: "tool_call",
    toolName: "write",
    input: { path: "a.txt", content: "x" },
    ...ids,
  });

  it.each([
    ["the model", { toolCallId: "call-6" }],
    ["another tool", { toolCallId: "call-6/1", parentToolCallId: "call-6" }],
  ])(
    "creates the turn's checkpoint before the first mutating call that %s issues and maps the call id to it",
    async (_l, ids) => {
      const { handler, ctx, created, maps } = setup();
      expect(await handler(write(ids), ctx)).toBeUndefined();
      expect(created).toEqual(["auto: before write"]);
      expect(maps().at(-1)).toEqual({ [ids.toolCallId]: "cp-1" });
    },
  );

  it("maps a parent's nested calls and a later model call in one turn to the one checkpoint", async () => {
    const { handler, ctx, created, maps } = setup();
    for (const ids of [
      { toolCallId: "call-6/1", parentToolCallId: "call-6" },
      { toolCallId: "call-6/2", parentToolCallId: "call-6" },
      { toolCallId: "call-7" },
    ]) {
      await handler(write(ids), ctx);
    }
    expect(created).toHaveLength(1);
    expect(maps().at(-1)).toEqual({ "call-6/1": "cp-1", "call-6/2": "cp-1", "call-7": "cp-1" });
  });

  it.each([
    ["the model", { toolCallId: "call-8" }],
    ["another tool", { toolCallId: "call-8/1", parentToolCallId: "call-8" }],
  ])("creates no checkpoint for a read that %s issues", async (_l, ids) => {
    const { handler, ctx, created, maps } = setup();
    await handler({ type: "tool_call", toolName: "read", input: { path: "a.txt" }, ...ids }, ctx);
    expect(created).toEqual([]);
    expect(maps()).toEqual([]);
  });
});
