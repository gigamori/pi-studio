import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { git, removeTree, writeText } from "./extensions/worktree-binding-test-support.ts";
import { gitTemplate } from "./git-template-test-support.ts";
import {
  compileAccessRoot,
  parseAccessRules,
  type AccessRuleFile,
  type CompiledAccessRoot,
} from "./extensions/access-rules.ts";

const settings = vi.hoisted(() => new Map<string, unknown>());
const ui = vi.hoisted(() => ({ warnings: [] as string[], infos: [] as string[] }));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: (section: string) => ({
      get: (key: string) => settings.get(`${section}.${key}`),
    }),
  },
  window: {
    showInformationMessage: (message: string) => {
      ui.infos.push(message);
    },
    showWarningMessage: (message: string) => {
      ui.warnings.push(message);
    },
  },
}));

await import("./vscode-platform.ts");
const { CheckpointManager, checkpointPlaceAccess } = await import("./checkpoint-manager.ts");
import type {
  CheckpointHost,
  CheckpointPlaceAccess,
  CheckpointWorkplace,
} from "./checkpoint-manager.ts";
import type { RepoGitState } from "./extensions/git-state.ts";

vi.setConfig({ testTimeout: 30_000 });

const REF_PREFIX = "refs/pi-checkpoints/";
const SID = "session-A";
const FACE = "face-A";
const DIRTY_RESET = "git reset --hard";

const READ_ROOT = { version: 1, scratchDir: "tmp", rules: [{ path: ".", access: "read" }] };
const NONE_ROOT = { version: 1, rules: [{ path: ".", access: "none" }] };

interface Ask {
  message: string;
  buttons: string[];
}

interface Driver {
  restoreCheckpoint(id: string, originSessionId?: string): Promise<void>;
  createCheckpoint(
    origin: "manual" | "auto",
    label?: string,
    opts?: { attribution?: { sessionId: string; sessionName?: string; entryId: string } },
  ): Promise<{ id: string } | undefined>;
}

let base: string;
let repo: string;
let store: Map<string, unknown>;
let asked: Ask[];
let answer: (ask: Ask) => string | null;
let workplace: CheckpointWorkplace | undefined;
let rules: unknown;
let accessCalls: number;
let placeAccessOverride: ((dir: string, n: number) => CheckpointPlaceAccess) | undefined;
let diffCalls: { list: number; opened: string[] };
let appended: unknown[][];

const slash = (p: string) => p.replace(/\\/g, "/");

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

function roots(): CompiledAccessRoot[] {
  let file: AccessRuleFile | undefined;
  if (rules !== undefined) {
    const parsed = parseAccessRules(JSON.stringify(rules));
    if (!parsed.ok) throw new Error(parsed.reason);
    file = parsed.file;
  }
  const compiled = compileAccessRoot(repo, file);
  if (!compiled.ok) throw new Error(compiled.reason);
  return [compiled.root];
}

function refsOf(dir: string): string[] {
  return git(dir, "for-each-ref", "--format=%(refname)", REF_PREFIX)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

function read(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : "<missing>";
}

function stateOf(dir: string): RepoGitState {
  return { root: dir, isRepo: true, dirty: true, failed: false, entries: [], truncated: 0 };
}

function makeManager(opts: { placeAccess?: boolean } = {}) {
  const session = {
    sessionId: SID,
    sessionName: "Session A",
    sessionManager: {
      getLeafId: () => "leaf-A",
      getEntry: () => ({ id: "leaf-A", type: "message" }),
      appendCustomEntry: (...args: unknown[]) => {
        appended.push(args);
      },
    },
  };
  const entry = {
    session,
    turnFirstMutatingSeen: false,
    pendingTurnCheckpoint: undefined as Promise<string | undefined> | undefined,
    currentTurnCheckpointId: undefined as string | undefined,
  };
  const host = {
    postEvent: () => {},
    activeEntry: undefined,
    sessionRegistry: new Map([[SID, entry]]),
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
    sessionCwd: repo,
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
    originSession: (origin: string) => (origin === FACE ? session : undefined),
    isBrowserOrigin: () => false,
    getGitRepoRoot: repoRootOf,
    sessionWorkplace: (): CheckpointWorkplace => workplace ?? { kind: "dir", cwd: repo },
    placeAccess:
      opts.placeAccess === false
        ? undefined
        : (dir: string): CheckpointPlaceAccess => {
            accessCalls++;
            if (placeAccessOverride) return placeAccessOverride(dir, accessCalls);
            return checkpointPlaceAccess(dir, roots());
          },
    getSessionPathById: async () => null,
    openSourceSession: async () => {},
    diffViewer: {
      list: () => {
        diffCalls.list++;
        return [{ path: "a.txt" }];
      },
      openSingle: async (_e: unknown, title: string) => {
        diffCalls.opened.push(title);
      },
      openMulti: async (_e: unknown, title: string) => {
        diffCalls.opened.push(title);
      },
    },
  };
  const mgr = new CheckpointManager(host as unknown as CheckpointHost);
  mgr.loadCheckpoints();
  return { mgr, entry, drive: mgr as unknown as Driver };
}

type Made = ReturnType<typeof makeManager>;

function newTurn(m: Made): void {
  m.entry.turnFirstMutatingSeen = false;
  m.entry.pendingTurnCheckpoint = undefined;
}

async function autoCheckpoint(m: Made, toolCallId = "tc1"): Promise<void> {
  newTurn(m);
  await m.mgr.maybeCreateAutoCheckpointForTool("write", { path: "a.txt" }, toolCallId, SID);
}

async function checkpointWithoutRules(m: Made): Promise<string> {
  const saved = rules;
  rules = undefined;
  try {
    await autoCheckpoint(m, "tc-before");
  } finally {
    rules = saved;
  }
  const record = m.mgr.getCheckpoints().at(-1);
  expect(record, "a checkpoint was taken with no rules").toBeDefined();
  return record!.id;
}

function notTakenNotice(level: "read-only" | "no-access", rule: string, hint: string): string {
  return (
    `Checkpoint not taken: the access rules do not let Git Checkpoint write in ${slash(repo)}, ` +
    `which is ${level}: the rule ".": "${rule}" in ${slash(repo)}/.pi/access-rules.yaml. ${hint}`
  );
}

function notRestoredNotice(): string {
  return (
    `Checkpoint not restored: the access rules do not let Git Checkpoint write in ${slash(repo)}, ` +
    `which is read-only: the rule ".": "read" in ${slash(repo)}/.pi/access-rules.yaml. ` +
    "Its diff can still be shown from the checkpoint menu."
  );
}

const template = gitTemplate(
  (dir) => {
    git(dir, "init", "-q");
    git(dir, "config", "core.autocrlf", "false");
    git(dir, "config", "user.name", "fixture");
    git(dir, "config", "user.email", "fixture@example.invalid");
    writeText(path.join(dir, "a.txt"), "base\n");
    writeText(path.join(dir, ".gitignore"), "tmp/\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "base");
  },
  { prefix: "checkpoint-access-rules-template-" },
);

afterAll(() => {
  template.dispose();
});

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(path.join(tmpdir(), "checkpoint-access-rules-")));
  repo = template.copyTo(path.join(base, "repo"));
  writeText(path.join(repo, "a.txt"), "edit-1\n");
  writeText(path.join(repo, ".pi", "access-rules.yaml"), "{}\n");
  store = new Map();
  asked = [];
  answer = () => "Restore";
  workplace = undefined;
  rules = READ_ROOT;
  accessCalls = 0;
  placeAccessOverride = undefined;
  diffCalls = { list: 0, opened: [] };
  appended = [];
  ui.warnings.length = 0;
  ui.infos.length = 0;
  settings.clear();
  settings.set("pi.gitCheckpoint.enabled", true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await removeTree(base);
});

describe("checkpointPlaceAccess", () => {
  it("gives the level of the directory, the rule that decided it and the scratch directory", () => {
    expect(checkpointPlaceAccess(repo, roots())).toEqual({
      access: "read",
      source: `the rule ".": "read" in ${slash(repo)}/.pi/access-rules.yaml`,
      scratches: [`${slash(repo)}/tmp`],
    });
    expect(checkpointPlaceAccess(path.join(repo, "tmp", "wt"), roots()).access).toBe("write");
  });

  it("gives write with no rules in effect", () => {
    rules = undefined;
    expect(checkpointPlaceAccess(repo, roots()).access).toBe("write");
    expect(checkpointPlaceAccess(repo, []).access).toBe("write");
  });
});

describe("automatic checkpoints under a working place the rules make read-only", () => {
  it("takes none and says nothing", async () => {
    const m = makeManager();
    await autoCheckpoint(m);
    expect(m.mgr.getCheckpoints()).toEqual([]);
    expect(refsOf(repo)).toEqual([]);
    expect(ui.warnings).toEqual([]);
    expect(asked).toEqual([]);
    expect(accessCalls).toBeGreaterThan(0);
  });

  it("control: with the rules removed, the same call takes one", async () => {
    rules = undefined;
    const m = makeManager();
    await autoCheckpoint(m);
    expect(m.mgr.getCheckpoints()).toHaveLength(1);
    expect(refsOf(repo)).toHaveLength(1);
  });

  it("does not set up git in a read-only folder that is not a repository yet", async () => {
    const plain = path.join(base, "plain");
    writeText(path.join(plain, "x.txt"), "x\n");
    const m = makeManager();
    workplace = { kind: "dir", cwd: plain };
    placeAccessOverride = () => ({ access: "read", source: "the rule", scratches: [] });
    await autoCheckpoint(m);
    expect(asked).toEqual([]);
    expect(existsSync(path.join(plain, ".git"))).toBe(false);
  });
});

describe("manual checkpoints under a working place the rules make read-only", () => {
  it("takes none and tells the user why and where to take one", async () => {
    const m = makeManager();
    await m.mgr.handleManualCheckpoint("mine", FACE);
    expect(m.mgr.getCheckpoints()).toEqual([]);
    expect(refsOf(repo)).toEqual([]);
    expect(ui.warnings).toEqual([
      notTakenNotice(
        "read-only",
        "read",
        `To take checkpoints, bind this chat to a git worktree under the scratch directory ${slash(repo)}/tmp (/worktree <path>).`,
      ),
    ]);
  });

  it("names no-access, and says when the rules name no scratch directory", async () => {
    rules = NONE_ROOT;
    const m = makeManager();
    await m.mgr.handleManualCheckpoint("mine", FACE);
    expect(refsOf(repo)).toEqual([]);
    expect(ui.warnings).toEqual([
      notTakenNotice("no-access", "none", "The access rules name no scratch directory."),
    ]);
  });

  it("takes none, and says so, when the rules cannot be checked", async () => {
    placeAccessOverride = () => {
      throw new Error("boom");
    };
    const m = makeManager();
    await m.mgr.handleManualCheckpoint("mine", FACE);
    expect(refsOf(repo)).toEqual([]);
    expect(ui.warnings).toHaveLength(1);
    expect(ui.warnings[0]).toContain(
      "which is no-access: while the access rules cannot be checked, a place counts as no-access (boom).",
    );
  });

  it("control: with the rules removed, the same command takes one and says nothing", async () => {
    rules = undefined;
    const m = makeManager();
    await m.mgr.handleManualCheckpoint("mine", FACE);
    expect(m.mgr.getCheckpoints().map((c) => [c.origin, c.label])).toEqual([["manual", "mine"]]);
    expect(refsOf(repo)).toHaveLength(1);
    expect(ui.warnings).toEqual([]);
  });
});

describe("restore under a working place the rules make read-only", () => {
  it("restores nothing, takes no safety snapshot, asks nothing, and tells the user", async () => {
    const m = makeManager();
    const id = await checkpointWithoutRules(m);
    writeText(path.join(repo, "a.txt"), "edit-2\n");
    const refsBefore = refsOf(repo);

    await m.drive.restoreCheckpoint(id, SID);

    expect(read(path.join(repo, "a.txt"))).toBe("edit-2\n");
    expect(m.mgr.getCheckpoints().map((c) => c.id)).toEqual([id]);
    expect(refsOf(repo)).toEqual(refsBefore);
    expect(asked).toEqual([]);
    expect(appended).toEqual([]);
    expect(ui.warnings).toEqual([notRestoredNotice()]);
  });

  it("control: with the rules removed, the same restore takes the safety snapshot and restores", async () => {
    const m = makeManager();
    const id = await checkpointWithoutRules(m);
    writeText(path.join(repo, "a.txt"), "edit-2\n");
    rules = undefined;

    await m.drive.restoreCheckpoint(id, SID);

    expect(read(path.join(repo, "a.txt"))).toBe("edit-1\n");
    const pre = m.mgr.getCheckpoints().filter((c) => c.isPreRestore);
    expect(pre).toHaveLength(1);
    expect(refsOf(repo)).toHaveLength(2);
    expect(ui.warnings).toEqual([]);
  });

  it("stops after the question when the rules made the place read-only while it was open, with no safety snapshot", async () => {
    const m = makeManager();
    const id = await checkpointWithoutRules(m);
    writeText(path.join(repo, "a.txt"), "edit-2\n");
    rules = undefined;
    answer = () => {
      rules = READ_ROOT;
      return "Restore";
    };

    await m.drive.restoreCheckpoint(id, SID);

    expect(asked).toHaveLength(1);
    expect(read(path.join(repo, "a.txt"))).toBe("edit-2\n");
    expect(m.mgr.getCheckpoints().filter((c) => c.isPreRestore)).toEqual([]);
    expect(refsOf(repo)).toHaveLength(1);
    expect(appended).toEqual([]);
    expect(ui.warnings).toEqual([notRestoredNotice()]);
  });

  it("does not take the pre-restore snapshot through the common entry either, and does not offer to go on without it", async () => {
    const m = makeManager();
    const id = await checkpointWithoutRules(m);
    writeText(path.join(repo, "a.txt"), "edit-2\n");
    rules = undefined;
    const start = accessCalls;
    placeAccessOverride = (dir, n) =>
      n - start >= 3
        ? { access: "read", source: "the rule", scratches: [] }
        : checkpointPlaceAccess(dir, roots());
    answer = (ask) => (ask.buttons.includes("Restore") ? "Restore" : "Cancel");

    await m.drive.restoreCheckpoint(id, SID);

    expect(m.mgr.getCheckpoints().filter((c) => c.isPreRestore)).toEqual([]);
    expect(refsOf(repo)).toHaveLength(1);
    expect(asked.map((a) => a.buttons)).toEqual([["Restore", "Cancel"]]);
    expect(read(path.join(repo, "a.txt"))).toBe("edit-2\n");
    expect(ui.warnings).toEqual([
      `Checkpoint not restored: the access rules do not let Git Checkpoint write in ${slash(repo)}, ` +
        "which is read-only: the rule. Its diff can still be shown from the checkpoint menu.",
    ]);
  });
});

describe("the checkpoint diff under a working place the rules make read-only", () => {
  it("still shows", async () => {
    const m = makeManager();
    const id = await checkpointWithoutRules(m);
    writeText(path.join(repo, "a.txt"), "edit-2\n");

    await m.mgr.showCheckpointDiff(id);

    expect(diffCalls.list).toBe(1);
    expect(diffCalls.opened).toEqual([
      "Checkpoint diff: auto: before write → working tree — a.txt",
    ]);
    expect(ui.infos).toEqual([]);
    expect(ui.warnings).toEqual([]);
  });
});

describe("a session bound to a worktree under the scratch directory", () => {
  let wt: string;

  beforeEach(() => {
    wt = path.join(repo, "tmp", "wt");
    git(repo, "worktree", "add", "-q", "-b", "wt", wt);
    writeText(path.join(wt, "a.txt"), "wt-edit\n");
    workplace = { kind: "dir", cwd: wt };
  });

  it("takes automatic and manual checkpoints in that worktree", async () => {
    const m = makeManager();
    await autoCheckpoint(m);
    await m.mgr.handleManualCheckpoint("in-wt", FACE);
    const records = m.mgr.getCheckpoints();
    expect(records.map((c) => c.origin)).toEqual(["auto", "manual"]);
    for (const c of records) expect(c.repoRoot).toBe(repoRootOf(wt));
    expect(refsOf(wt)).toHaveLength(2);
    expect(ui.warnings).toEqual([]);
  });

  it("is promised a snapshot by outlook, and ensure takes it", async () => {
    const m = makeManager();
    expect(
      await m.mgr.outlook({
        sessionId: SID,
        toolName: "bash",
        rawCommand: DIRTY_RESET,
        workplaceGitState: stateOf(wt),
      }),
    ).toEqual({ kind: "will_snapshot", root: wt });
    const r = await m.mgr.ensure({
      sessionId: SID,
      toolName: "bash",
      rawCommand: DIRTY_RESET,
      toolCallId: "tc1",
    });
    expect(r).toMatchObject({ taken: true, fresh: true });
    expect(refsOf(wt)).toHaveLength(1);
  });

  it("restores in that worktree", async () => {
    const m = makeManager();
    await autoCheckpoint(m);
    const id = m.mgr.getCheckpoints()[0]!.id;
    writeText(path.join(wt, "a.txt"), "wt-edit-2\n");
    await m.drive.restoreCheckpoint(id, SID);
    expect(read(path.join(wt, "a.txt"))).toBe("wt-edit\n");
    expect(ui.warnings).toEqual([]);
  });
});

describe("outlook and ensure under a working place the rules make read-only", () => {
  const outlookInput = () => ({
    sessionId: SID,
    toolName: "bash",
    rawCommand: DIRTY_RESET,
    workplaceGitState: stateOf(repo),
  });
  const ensureInput = () => ({
    sessionId: SID,
    toolName: "bash",
    rawCommand: DIRTY_RESET,
    toolCallId: "tc1",
  });

  it("outlook promises no snapshot, with the not_writable reason", async () => {
    const m = makeManager();
    expect(await m.mgr.outlook(outlookInput())).toEqual({ kind: "none", reason: "not_writable" });
  });

  it("outlook asks again after its await, and promises nothing when the rules changed meanwhile", async () => {
    const m = makeManager();
    rules = undefined;
    const start = accessCalls;
    placeAccessOverride = (dir, n) =>
      n - start >= 2
        ? { access: "read", source: "the rule", scratches: [] }
        : checkpointPlaceAccess(dir, roots());
    expect(await m.mgr.outlook(outlookInput())).toEqual({ kind: "none", reason: "not_writable" });
    expect(accessCalls - start).toBe(2);
  });

  it("ensure takes nothing, with the not_writable reason", async () => {
    const m = makeManager();
    expect(await m.mgr.ensure(ensureInput())).toEqual({ taken: false, reason: "not_writable" });
    expect(refsOf(repo)).toEqual([]);
    expect(m.entry.turnFirstMutatingSeen).toBe(false);
  });

  it("control: with the rules removed, outlook promises a snapshot and ensure takes it", async () => {
    rules = undefined;
    const m = makeManager();
    expect(await m.mgr.outlook(outlookInput())).toEqual({ kind: "will_snapshot", root: repo });
    expect(await m.mgr.ensure(ensureInput())).toMatchObject({ taken: true, fresh: true });
    expect(refsOf(repo)).toHaveLength(1);
  });
});

describe("no rules in effect: the same as a host that does not ask the rules", () => {
  async function run(placeAccess: boolean) {
    rules = undefined;
    const m = makeManager({ placeAccess });
    const outlook = await m.mgr.outlook({
      sessionId: SID,
      toolName: "bash",
      rawCommand: DIRTY_RESET,
      workplaceGitState: stateOf(repo),
    });
    await autoCheckpoint(m);
    await m.mgr.handleManualCheckpoint("mine", FACE);
    const auto = m.mgr.getCheckpoints().find((c) => c.origin === "auto")!;
    writeText(path.join(repo, "a.txt"), `edit-${placeAccess}\n`);
    await m.drive.restoreCheckpoint(auto.id, SID);
    const result = {
      outlook,
      records: m.mgr.getCheckpoints().map((c) => [c.origin, c.label, c.isPreRestore ?? false]),
      refs: refsOf(repo).length,
      file: read(path.join(repo, "a.txt")),
      asked: asked.map((a) => a.buttons),
      warnings: [...ui.warnings],
    };
    for (const ref of refsOf(repo)) git(repo, "update-ref", "-d", ref);
    writeText(path.join(repo, "a.txt"), "edit-1\n");
    asked = [];
    ui.warnings.length = 0;
    store = new Map();
    return result;
  }

  it("outlook, automatic, manual and restore give the same results", async () => {
    const without = await run(false);
    const withReader = await run(true);
    expect(withReader).toEqual(without);
    expect(without.outlook).toEqual({ kind: "will_snapshot", root: repo });
    expect(without.records).toEqual([
      ["auto", "auto: before write", false],
      ["manual", "mine", false],
      ["auto", "pre-restore", true],
    ]);
    expect(without.file).toBe("edit-1\n");
    expect(accessCalls).toBeGreaterThan(0);
  });
});
