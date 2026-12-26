import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  addWorktree,
  git,
  initRepo,
  removeTree,
  writeText,
} from "./extensions/worktree-binding-test-support.ts";
import { isSamePath } from "./extensions/worktree-binding-core.ts";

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
const { CheckpointManager } = await import("./checkpoint-manager.ts");
import type { Checkpoint, CheckpointHost } from "./checkpoint-manager.ts";

vi.setConfig({ testTimeout: 30_000 });

const STATE_KEY = "pi.gitCheckpoint.v2";
const REF_PREFIX = "refs/pi-checkpoints/";

interface Maker {
  createCheckpoint(
    origin: "manual" | "auto",
    label?: string,
    opts?: { attribution?: { sessionId: string; sessionName?: string; entryId: string } },
  ): Promise<Checkpoint | undefined>;
}

interface Diffed {
  cwd: string;
  to: Checkpoint | undefined;
}

let root: string;
let store: Map<string, unknown>;
let diffed: Diffed[];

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

function makeHost(sessionCwd: string) {
  const host = {
    postEvent: () => {},
    activeEntry: undefined,
    sessionRegistry: new Map(),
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
    sessionCwd,
    activeSession: undefined,
    activeUiCache: { gitBranch: undefined },
    refreshTreeIfOpen: () => {},
    confirmViaWebView: async () => "Delete",
    inputViaWebView: async () => null,
    selectViaWebView: async () => null,
    originSession: () => undefined,
    isBrowserOrigin: () => false,
    getGitRepoRoot: repoRootOf,
    getSessionPathById: async () => null,
    openSourceSession: async () => {},
    diffViewer: {
      list: (cwd: string, _from: Checkpoint, to: Checkpoint | undefined) => {
        diffed.push({ cwd, to });
        return [{ path: "a.txt" }];
      },
      openSingle: async () => {},
      openMulti: async () => {},
    },
  };
  return host as unknown as CheckpointHost & { sessionCwd: string };
}

function makeManager(sessionCwd: string) {
  const host = makeHost(sessionCwd);
  const mgr = new CheckpointManager(host);
  mgr.loadCheckpoints();
  return { host, mgr };
}

async function take(
  t: { host: { sessionCwd: string }; mgr: InstanceType<typeof CheckpointManager> },
  cwd: string,
  sessionId: string,
  origin: "manual" | "auto" = "manual",
  label?: string,
): Promise<Checkpoint> {
  t.host.sessionCwd = cwd;
  const record = await (t.mgr as unknown as Maker).createCheckpoint(origin, label, {
    attribution: { sessionId, entryId: `entry-${sessionId}` },
  });
  expect(record, `a checkpoint is taken in ${cwd}`).toBeDefined();
  return record!;
}

function refsIn(gitDir: string): string[] {
  return git(root, "--git-dir", gitDir, "for-each-ref", "--format=%(refname)", REF_PREFIX)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function setUser(dir: string): void {
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@t");
}

function stored(): Checkpoint[] {
  return (store.get(STATE_KEY) as Checkpoint[]) ?? [];
}

function seedRecord(partial: Partial<Checkpoint> & { id: string }): Checkpoint {
  return {
    ref: `${REF_PREFIX}${partial.id}`,
    stashSha: `sha-${partial.id}`,
    origin: "manual",
    entryId: `entry-${partial.id}`,
    sessionId: "s1",
    headSha: "head",
    branchName: "main",
    createdAt: 1,
    ...partial,
  };
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "worktree-checkpoint-")));
  store = new Map();
  diffed = [];
  ui.warnings.length = 0;
  ui.infos.length = 0;
  settings.clear();
  settings.set("pi.gitCheckpoint.enabled", true);
});

afterEach(async () => {
  await removeTree(root);
});

function sameRepoLayout() {
  const m = path.join(root, "m");
  initRepo(m);
  setUser(m);
  const b = addWorktree(m, path.join(root, "wt", "b"), "b");
  return { m: realpathSync(m), b, k: realpathSync(path.join(m, ".git")) };
}

function sameRepoLayoutWithT() {
  const l = sameRepoLayout();
  const t = addWorktree(path.join(root, "m"), path.join(root, "wt", "t"), "t");
  return { ...l, t };
}

function nestedRepoLayout() {
  const r = path.join(root, "r");
  initRepo(r);
  setUser(r);
  const n = path.join(r, "n");
  initRepo(n);
  setUser(n);
  const bn = addWorktree(n, path.join(r, "wt", "bn"), "bn");
  return {
    r: realpathSync(r),
    n: realpathSync(n),
    bn,
    nGit: realpathSync(path.join(n, ".git")),
  };
}

describe("checkpoint records and the git common directory", () => {
  it("records the common directory of the work tree it was taken in", async () => {
    const l = sameRepoLayout();
    const t = makeManager(l.m);

    const record = await take(t, l.b, "s1");

    expect(record.gitCommonDir, "the record names a common directory").toBeDefined();
    expect(isSamePath(record.gitCommonDir!, l.k), "it is the common directory of the repo").toBe(
      true,
    );
    expect(refsIn(l.k)).toContain(record.ref);
  });

  it("fills in the common directory of an older record only while its repoRoot is a work tree", async () => {
    const l = sameRepoLayout();
    const o = path.join(root, "o");
    initRepo(o);
    setUser(o);
    const p = path.join(o, "p");
    initRepo(p);
    await removeTree(path.join(p, ".git"));
    const gone = path.join(root, "gone");
    store.set(STATE_KEY, [
      seedRecord({ id: "in-work-tree", repoRoot: repoRootOf(l.m) }),
      seedRecord({ id: "not-a-work-tree", repoRoot: realpathSync(p) }),
      seedRecord({ id: "missing-dir", repoRoot: gone }),
    ]);

    const t = makeManager(l.m);

    const byId = new Map(t.mgr.getCheckpoints().map((c) => [c.id, c]));
    expect(byId.get("in-work-tree")?.gitCommonDir, "a work tree root gets it").toBeDefined();
    expect(isSamePath(byId.get("in-work-tree")!.gitCommonDir!, l.k)).toBe(true);
    expect(
      byId.get("not-a-work-tree")?.gitCommonDir,
      "a directory inside another repo does not get that repo's directory",
    ).toBeUndefined();
    expect(byId.get("missing-dir")?.gitCommonDir).toBeUndefined();
    const saved = new Map(stored().map((c) => [c.id, c]));
    expect(saved.get("in-work-tree")?.gitCommonDir).toBeDefined();
    expect(saved.get("not-a-work-tree")?.gitCommonDir).toBeUndefined();
    expect(saved.get("missing-dir")?.gitCommonDir).toBeUndefined();
  });
});

describe("checkpoint working set across repos", () => {
  it("holds the records of another repo after the window is reloaded", async () => {
    const l = nestedRepoLayout();
    const first = makeManager(l.r);
    const inR = await take(first, l.r, "s1");
    const inBn = await take(first, l.bn, "s2");

    const reloaded = makeManager(l.r);

    const ids = reloaded.mgr.getCheckpoints().map((c) => c.id);
    expect(ids).toContain(inR.id);
    expect(ids, "the record made in the other repo is in the working set").toContain(inBn.id);
    expect(reloaded.mgr.getCheckpointSessionId(inBn.id)).toBe("s2");
  });

  it("keeps the records of other repos when validating, and drops one whose ref was removed", async () => {
    const l = nestedRepoLayout();
    const t = makeManager(l.r);
    const inR = await take(t, l.r, "s1");
    const inBn = await take(t, l.bn, "s2");
    t.host.sessionCwd = l.r;

    t.mgr.validateCheckpoints();

    expect(t.mgr.getCheckpoints().map((c) => c.id)).toEqual([inR.id, inBn.id]);

    git(l.n, "update-ref", "-d", inBn.ref);
    t.mgr.validateCheckpoints();

    expect(t.mgr.getCheckpoints().map((c) => c.id)).toEqual([inR.id]);
  });

  it("drops a record whose common directory is gone and keeps one that names no directory", async () => {
    const l = nestedRepoLayout();
    const o = path.join(root, "o");
    initRepo(o);
    setUser(o);
    const p = path.join(o, "p");
    initRepo(p);
    await removeTree(path.join(p, ".git"));
    const t = makeManager(l.r);
    const inBn = await take(t, l.bn, "s2");
    store.set(STATE_KEY, [
      ...stored(),
      seedRecord({ id: "no-directory", repoRoot: realpathSync(p) }),
    ]);
    const second = makeManager(l.r);
    expect(second.mgr.getCheckpoints().map((c) => c.id)).toEqual([inBn.id, "no-directory"]);
    await removeTree(l.n);

    second.mgr.validateCheckpoints();

    expect(
      second.mgr.getCheckpoints().map((c) => c.id),
      "only the record that cannot be judged is left",
    ).toEqual(["no-directory"]);
  });

  it("keeps every record when git cannot be started", async () => {
    const l = nestedRepoLayout();
    const t = makeManager(l.r);
    const inR = await take(t, l.r, "s1");
    const inBn = await take(t, l.bn, "s2");
    const savedPath = process.env.PATH;
    const savedPathCased = process.env.Path;
    try {
      process.env.PATH = "";
      process.env.Path = "";
      t.mgr.validateCheckpoints();
    } finally {
      if (savedPath === undefined) delete process.env.PATH;
      else process.env.PATH = savedPath;
      if (savedPathCased === undefined) delete process.env.Path;
      else process.env.Path = savedPathCased;
    }

    expect(t.mgr.getCheckpoints().map((c) => c.id)).toEqual([inR.id, inBn.id]);
  });
});

describe("checkpoint limits and deletes by the record's own repository", () => {
  it("applies the automatic limit to the work tree the new record was taken in", async () => {
    const l = sameRepoLayout();
    settings.set("pi.gitCheckpoint.autoLimit", 1);
    const t = makeManager(l.m);
    const inM = await take(t, l.m, "s1", "auto");
    const firstInB = await take(t, l.b, "s2", "auto");
    const secondInB = await take(t, l.b, "s2", "auto");

    const ids = t.mgr.getCheckpoints().map((c) => c.id);

    expect(ids, "the work tree that is over its limit loses its oldest record").toEqual([
      inM.id,
      secondInB.id,
    ]);
    const refs = refsIn(l.k);
    expect(refs).toContain(inM.ref);
    expect(refs).toContain(secondInB.ref);
    expect(refs, "the dropped record's ref is deleted from the shared directory").not.toContain(
      firstInB.ref,
    );
  });

  it("deletes the ref of a record whose work tree is gone, from the common directory", async () => {
    const l = sameRepoLayoutWithT();
    const t = makeManager(l.m);
    const inT = await take(t, l.t, "s1");
    await removeTree(l.t);
    t.host.sessionCwd = l.m;

    t.mgr.validateCheckpoints();

    expect(
      t.mgr.getCheckpoints().map((c) => c.id),
      "a missing work tree does not drop it",
    ).toEqual([inT.id]);
    expect(refsIn(l.k)).toContain(inT.ref);

    await t.mgr.deleteCheckpoint(inT.id);

    expect(refsIn(l.k), "the ref is deleted").not.toContain(inT.ref);
    expect(t.mgr.getCheckpoints()).toEqual([]);
  });

  it("deletes a record of another repo from that repo's common directory", async () => {
    const l = nestedRepoLayout();
    const t = makeManager(l.r);
    const inBn = await take(t, l.bn, "s2");
    t.host.sessionCwd = l.r;
    expect(refsIn(l.nGit)).toContain(inBn.ref);

    await t.mgr.deleteCheckpoint(inBn.id);

    expect(refsIn(l.nGit), "the ref is deleted in the repo that holds it").not.toContain(inBn.ref);
    expect(t.mgr.getCheckpoints()).toEqual([]);
  });

  it("deletes a session's refs in every repo its records were taken in", async () => {
    const l = nestedRepoLayout();
    const t = makeManager(l.r);
    const inR = await take(t, l.r, "s1");
    const inBn = await take(t, l.bn, "s1");
    t.host.sessionCwd = l.r;

    t.mgr.pruneCheckpointsForSession("s1");

    expect(
      git(l.r, "for-each-ref", "--format=%(refname)", REF_PREFIX).trim(),
      "the ref in the window's repo is deleted",
    ).not.toContain(inR.ref);
    expect(refsIn(l.nGit), "the ref in the other repo is deleted").not.toContain(inBn.ref);
    expect(t.mgr.getCheckpoints()).toEqual([]);
  });
});

describe("restore and diff across work trees", () => {
  it("does not restore a record of another work tree into this one", async () => {
    const l = sameRepoLayout();
    const t = makeManager(l.m);
    const inB = await take(t, l.b, "s1");
    writeText(path.join(l.m, "a.txt"), "changed in m\n");
    writeText(path.join(l.m, "scratch.txt"), "untracked in m\n");
    t.host.sessionCwd = l.m;
    const before = t.mgr.getCheckpoints().length;

    await t.mgr.restoreCheckpoint(inB.id);

    expect(readFileSync(path.join(l.m, "a.txt"), "utf8")).toBe("changed in m\n");
    expect(readFileSync(path.join(l.m, "scratch.txt"), "utf8"), "untracked files stay").toBe(
      "untracked in m\n",
    );
    expect(t.mgr.getCheckpoints().length, "no safety snapshot is taken").toBe(before);
    expect(ui.warnings.some((w) => w.includes("another worktree"))).toBe(true);
  });

  it("compares a record only with the next record of the same work tree", async () => {
    const l = sameRepoLayout();
    const t = makeManager(l.m);
    const inM = await take(t, l.m, "s1");
    await take(t, l.b, "s1");
    t.host.sessionCwd = l.m;

    await t.mgr.showCheckpointDiff(inM.id);

    expect(diffed).toHaveLength(1);
    expect(diffed[0]?.cwd).toBe(l.m);
    expect(diffed[0]?.to, "the record of the other work tree is not the next one").toBeUndefined();
  });
});
