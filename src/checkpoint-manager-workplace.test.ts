import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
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
const { CheckpointManager, isCheckpointShownInTree } = await import("./checkpoint-manager.ts");
import type { Checkpoint, CheckpointHost, CheckpointWorkplace } from "./checkpoint-manager.ts";

vi.setConfig({ testTimeout: 30_000 });

const REF_PREFIX = "refs/pi-checkpoints/";

interface Item {
  id: string;
  label: string;
  description?: string;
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
let diffed: Array<{ cwd: string; to: Checkpoint | undefined }>;
let picked: Item[][];
let choose: (items: Item[]) => string | null;
let workplaces: Map<string, CheckpointWorkplace | (() => CheckpointWorkplace)>;
let faces: Map<string, Fake>;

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

function registerSessions(
  tags: string[],
): Map<string, { session: Fake; turnFirstMutatingSeen: boolean }> {
  const registry = new Map<string, { session: Fake; turnFirstMutatingSeen: boolean }>();
  for (const tag of tags) {
    const session = fake(tag);
    faces.set(`face-${tag}`, session);
    registry.set(session.sessionId, { session, turnFirstMutatingSeen: false });
  }
  return registry;
}

function makeHost(
  sessionCwd: string,
  registry: Map<string, { session: Fake; turnFirstMutatingSeen: boolean }>,
  activeTag: string,
) {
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
    sessionCwd,
    activeSession: registry.get(`session-${activeTag}`)?.session,
    activeUiCache: { gitBranch: undefined },
    refreshTreeIfOpen: () => {},
    confirmViaWebView: async (message: string, buttons: string[]) =>
      message.startsWith("Delete checkpoint")
        ? "Delete"
        : buttons.includes("Restore")
          ? "Restore"
          : "Restore without backup",
    inputViaWebView: async () => null,
    selectViaWebView: async (_pickerId: string, _title: string, items: Item[]) => {
      picked.push(items);
      return choose(items);
    },
    originSession: (origin: string) => faces.get(origin),
    isBrowserOrigin: () => false,
    getGitRepoRoot: repoRootOf,
    sessionWorkplace: (sessionId: string): CheckpointWorkplace => {
      const place = workplaces.get(sessionId);
      if (typeof place === "function") return place();
      return place ?? { kind: "dir", cwd: host.sessionCwd };
    },
    getSessionPathById: async () => "/sessions/s.jsonl",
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

function makeManager(sessionCwd: string, tags: string[], activeTag: string) {
  const registry = registerSessions(tags);
  const host = makeHost(sessionCwd, registry, activeTag);
  const mgr = new CheckpointManager(host);
  mgr.loadCheckpoints();
  return { host, mgr, registry };
}

interface Driver {
  handleManualCheckpoint(label: string, origin: string): Promise<void>;
  maybeCreateAutoCheckpointForTool(
    toolName: string,
    args: unknown,
    toolCallId: string,
    sessionId: string,
  ): Promise<void>;
}

async function takeManual(
  t: { mgr: InstanceType<typeof CheckpointManager> },
  label: string,
  tag: string,
): Promise<Checkpoint | undefined> {
  const before = new Set(t.mgr.getCheckpoints().map((c) => c.id));
  await (t.mgr as unknown as Driver).handleManualCheckpoint(label, `face-${tag}`);
  return t.mgr.getCheckpoints().find((c) => !before.has(c.id));
}

function layout() {
  const m = path.join(root, "m");
  initRepo(m);
  git(m, "config", "user.name", "t");
  git(m, "config", "user.email", "t@t");
  const b = addWorktree(m, path.join(root, "wt", "b"), "b");
  return { m: realpathSync(m), b, k: realpathSync(path.join(m, ".git")) };
}

function layoutWithT() {
  const l = layout();
  const t = addWorktree(path.join(root, "m"), path.join(root, "wt", "t"), "t");
  return { ...l, t };
}

function refsIn(gitDir: string): string[] {
  return git(root, "--git-dir", gitDir, "for-each-ref", "--format=%(refname)", REF_PREFIX)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function itemIds(items: Item[]): string[] {
  return items.map((item) => item.id);
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "worktree-checkpoint-")));
  store = new Map();
  diffed = [];
  picked = [];
  choose = () => null;
  workplaces = new Map();
  faces = new Map();
  ui.warnings.length = 0;
  ui.infos.length = 0;
  settings.clear();
  settings.set("pi.gitCheckpoint.enabled", true);
});

afterEach(async () => {
  await removeTree(root);
});

describe("checkpoints taken and restored in the working place of the session", () => {
  it("snapshots and restores the bound worktree and leaves the window's work tree alone", async () => {
    const l = layout();
    const t = makeManager(l.m, ["B", "M"], "M");
    workplaces.set("session-B", { kind: "dir", cwd: l.b });
    workplaces.set("session-M", { kind: "dir", cwd: l.m });

    const record = await takeManual(t, "base", "B");
    expect(record, "a checkpoint is taken for the bound session").toBeDefined();
    expect(isSamePath(record!.repoRoot!, l.b), "it records the bound worktree").toBe(true);
    expect(isSamePath(record!.gitCommonDir!, l.k)).toBe(true);

    writeText(path.join(l.b, "a.txt"), "changed in b\n");
    writeText(path.join(l.b, "src", "new.ts"), "export const n = 1;\n");
    writeText(path.join(l.m, "scratch.txt"), "scratch in m\n");
    writeText(path.join(l.m, "a.txt"), "changed in m\n");
    choose = (items) => items.find((i) => i.id === `restore:${record!.id}`)?.id ?? null;

    await t.mgr.openCheckpointMenu([record!.id], "face-B");

    expect(
      readFileSync(path.join(l.m, "scratch.txt"), "utf8"),
      "the window's work tree is untouched",
    ).toBe("scratch in m\n");
    expect(
      readFileSync(path.join(l.m, "a.txt"), "utf8"),
      "the window's work tree is untouched",
    ).toBe("changed in m\n");
    expect(readFileSync(path.join(l.b, "a.txt"), "utf8"), "the bound worktree is restored").toBe(
      "one\n",
    );
    expect(existsSync(path.join(l.b, "src", "new.ts")), "its untracked file is removed").toBe(
      false,
    );
    const pre = t.mgr.getCheckpoints().filter((c) => c.isPreRestore);
    expect(pre, "one safety snapshot is taken").toHaveLength(1);
    expect(isSamePath(pre[0]!.repoRoot!, l.b), "it is taken in the bound worktree").toBe(true);
    expect(pre[0]!.sessionId).toBe("session-B");
  });

  it("takes the automatic checkpoint in the worktree of the session that ran the tool", async () => {
    const l = layout();
    const t = makeManager(l.m, ["B", "M"], "M");
    workplaces.set("session-B", { kind: "dir", cwd: l.b });
    writeText(path.join(l.b, "a.txt"), "changed in b\n");

    await (t.mgr as unknown as Driver).maybeCreateAutoCheckpointForTool(
      "write",
      { path: "x" },
      "call-1",
      "session-B",
    );

    const records = t.mgr.getCheckpoints();
    expect(records, "one checkpoint is taken").toHaveLength(1);
    expect(isSamePath(records[0]!.repoRoot!, l.b), "it is taken in the bound worktree").toBe(true);
    expect(records[0]!.sessionId).toBe("session-B");
    expect(
      git(root, "--git-dir", l.k, "show", `${records[0]!.ref}:a.txt`).trim(),
      "it holds the change made in the bound worktree",
    ).toBe("changed in b");
    expect(readFileSync(path.join(l.m, "a.txt"), "utf8")).toBe("one\n");
  });

  it("takes nothing and restores nothing for a session whose binding is stopped", async () => {
    const l = layout();
    const t = makeManager(l.m, ["B", "X"], "B");
    workplaces.set("session-B", { kind: "dir", cwd: l.b });
    workplaces.set("session-X", { kind: "stopped", root: l.b });
    const inB = await takeManual(t, "in b", "B");
    expect(inB).toBeDefined();
    const before = t.mgr.getCheckpoints().length;
    writeText(path.join(l.m, "a.txt"), "changed in m\n");
    writeText(path.join(l.m, "scratch.txt"), "scratch in m\n");

    const manual = await takeManual(t, "from x", "X");
    await (t.mgr as unknown as Driver).maybeCreateAutoCheckpointForTool(
      "write",
      { path: "x" },
      "call-1",
      "session-X",
    );
    const warningsAfterTake = [...ui.warnings];
    await t.mgr.restoreCheckpoint(inB!.id, "session-X");

    expect(manual, "no manual checkpoint is taken").toBeUndefined();
    expect(t.mgr.getCheckpoints(), "no checkpoint of any kind is added").toHaveLength(before);
    expect(
      warningsAfterTake.filter((w) => w.includes("not taken")),
      "the manual command is answered once, the automatic one not at all",
    ).toHaveLength(1);
    expect(ui.warnings.some((w) => w.includes("not restored"))).toBe(true);
    expect(readFileSync(path.join(l.m, "a.txt"), "utf8")).toBe("changed in m\n");
    expect(existsSync(path.join(l.m, "scratch.txt"))).toBe(true);
  });
});

describe("the safety snapshot of a restore", () => {
  it("is taken in the working place the restore itself runs in, even if the session's binding changes meanwhile", async () => {
    const l = layout();
    const t = makeManager(l.m, ["B"], "B");
    workplaces.set("session-B", { kind: "dir", cwd: l.b });
    const record = await takeManual(t, "base", "B");
    expect(record).toBeDefined();
    let asked = 0;
    workplaces.set("session-B", () => ({ kind: "dir", cwd: asked++ === 0 ? l.b : l.m }));
    writeText(path.join(l.b, "a.txt"), "changed in b\n");

    await t.mgr.restoreCheckpoint(record!.id, "session-B");

    const pre = t.mgr.getCheckpoints().filter((c) => c.isPreRestore);
    expect(pre, "one safety snapshot is taken").toHaveLength(1);
    expect(isSamePath(pre[0]!.repoRoot!, l.b), "it is taken where the restore ran").toBe(true);
    expect(readFileSync(path.join(l.b, "a.txt"), "utf8")).toBe("one\n");
  });
});

describe("a restore whose ref is not in the repo it runs in", () => {
  it("removes nothing from the work tree and takes no safety snapshot", async () => {
    const l = layout();
    const t = makeManager(l.m, ["B"], "B");
    workplaces.set("session-B", { kind: "dir", cwd: l.b });
    const record = await takeManual(t, "base", "B");
    expect(record).toBeDefined();
    git(root, "--git-dir", l.k, "update-ref", "-d", record!.ref);
    writeText(path.join(l.b, "scratch.txt"), "keep\n");

    await t.mgr.restoreCheckpoint(record!.id, "session-B");

    expect(existsSync(path.join(l.b, "scratch.txt")), "the untracked file is still there").toBe(
      true,
    );
    expect(ui.warnings.some((w) => w.includes("no longer available"))).toBe(true);
    expect(t.mgr.getCheckpoints().filter((c) => c.isPreRestore)).toHaveLength(0);
  });
});

describe("the menu of the work tree the session works in", () => {
  it("lists the records of that work tree and none of another one that still exists", async () => {
    const l = layout();
    const first = makeManager(l.m, ["B"], "B");
    workplaces.set("session-B", { kind: "dir", cwd: l.m });
    const inM = await takeManual(first, "in m", "B");
    workplaces.set("session-B", { kind: "dir", cwd: l.b });
    const inB = await takeManual(first, "in b", "B");
    expect(inM && inB).toBeTruthy();
    const reloaded = makeManager(l.m, ["B"], "B");
    workplaces.set("session-B", { kind: "dir", cwd: l.b });

    await reloaded.mgr.openCheckpointMenu([inM!.id, inB!.id], "face-B");

    expect(picked, "one menu is shown").toHaveLength(1);
    const ids = itemIds(picked[0]!);
    expect(ids).toContain(`restore:${inB!.id}`);
    expect(ids).toContain(`diff:${inB!.id}`);
    expect(
      ids.filter((id) => id.endsWith(inM!.id)),
      "nothing is offered for the record of the other work tree",
    ).toEqual([]);

    picked = [];
    ui.infos.length = 0;
    await reloaded.mgr.openCheckpointMenu([inM!.id], "face-B");

    expect(picked, "no menu is shown when every record is another work tree's").toHaveLength(0);
    expect(ui.infos.some((info) => info.includes("another worktree"))).toBe(true);
  });

  it("offers a record of a work tree that is gone for deletion only, and deletes its ref on request", async () => {
    const l = layoutWithT();
    const t = makeManager(l.m, ["B", "T"], "B");
    workplaces.set("session-B", { kind: "dir", cwd: l.b });
    workplaces.set("session-T", { kind: "dir", cwd: l.t });
    const inB = await takeManual(t, "in b", "B");
    const inT = await takeManual(t, "in t", "T");
    expect(inB && inT).toBeTruthy();
    await removeTree(l.t);

    await t.mgr.openCheckpointMenu([inB!.id], "face-B");

    expect(picked).toHaveLength(1);
    const items = picked[0]!;
    const forT = items.filter((i) => i.id.endsWith(inT!.id));
    expect(
      forT.map((i) => i.id),
      "only a delete is offered",
    ).toEqual([`delete:${inT!.id}`]);
    expect(forT[0]!.label).toContain("worktree gone");
    expect(forT[0]!.description).toContain(inT!.stashSha.slice(0, 7));
    expect(
      t.mgr.getCheckpoints().map((c) => c.id),
      "nothing is removed by showing the menu",
    ).toContain(inT!.id);
    expect(refsIn(l.k)).toContain(inT!.ref);

    choose = (list) => list.find((i) => i.id === `delete:${inT!.id}`)?.id ?? null;
    await t.mgr.openCheckpointMenu([inB!.id], "face-B");

    expect(refsIn(l.k), "the ref is deleted from the common directory").not.toContain(inT!.ref);
    expect(t.mgr.getCheckpoints().map((c) => c.id)).not.toContain(inT!.id);
  });

  it("shows the session's own records and those of its work tree in its tree, and no others", async () => {
    const l = layout();
    const t = makeManager(l.m, ["B", "M", "O"], "M");
    const place = (tag: string, cwd: string) =>
      workplaces.set(`session-${tag}`, { kind: "dir", cwd });
    place("B", l.m);
    const ownInM = await takeManual(t, "own in m", "B");
    place("B", l.b);
    const ownInB = await takeManual(t, "own in b", "B");
    place("O", l.b);
    const otherInB = await takeManual(t, "other in b", "O");
    place("O", l.m);
    const otherInM = await takeManual(t, "other in m", "O");
    const records = [ownInM!, ownInB!, otherInB!, otherInM!];
    const shown = (sessionId: string, workTreeRoot: string | undefined) =>
      records
        .filter((c) => isCheckpointShownInTree(c, sessionId, workTreeRoot))
        .map((c) => c.label);

    expect(shown("session-B", repoRootOf(l.b))).toEqual(["own in m", "own in b", "other in b"]);
    expect(shown("session-M", repoRootOf(l.m))).toEqual(["own in m", "other in m"]);
    expect(shown("session-B", undefined)).toEqual(["own in m", "own in b"]);
  });
});

describe("the diff of a checkpoint runs in the work tree it was made in", () => {
  it("lists the changes in the work tree of the record, from a face of another work tree too", async () => {
    const l = layout();
    const t = makeManager(l.m, ["B", "M"], "M");
    workplaces.set("session-B", { kind: "dir", cwd: l.b });
    workplaces.set("session-M", { kind: "dir", cwd: l.m });
    const inB = await takeManual(t, "in b", "B");
    expect(inB).toBeDefined();

    await t.mgr.showCheckpointDiff(inB!.id, undefined, "face-B");
    await t.mgr.showCheckpointDiff(inB!.id);

    expect(diffed, "a diff is listed for each request").toHaveLength(2);
    expect(isSamePath(diffed[0]!.cwd, l.b), "from the session working there").toBe(true);
    expect(isSamePath(diffed[1]!.cwd, l.b), "from the active session of another work tree").toBe(
      true,
    );
  });

  it("lists the diff of a record of a live work tree for a stopped session, and says so for one that is gone", async () => {
    const l = layoutWithT();
    const t = makeManager(l.m, ["B", "T", "X"], "B");
    workplaces.set("session-B", { kind: "dir", cwd: l.b });
    workplaces.set("session-T", { kind: "dir", cwd: l.t });
    workplaces.set("session-X", { kind: "stopped", root: l.b });
    const inB = await takeManual(t, "in b", "B");
    const inT = await takeManual(t, "in t", "T");
    expect(inB && inT).toBeTruthy();
    await removeTree(l.t);

    await t.mgr.showCheckpointDiff(inB!.id, undefined, "face-X");

    expect(diffed).toHaveLength(1);
    expect(isSamePath(diffed[0]!.cwd, l.b)).toBe(true);

    diffed = [];
    await t.mgr.showCheckpointDiff(inT!.id, undefined, "face-X");

    expect(diffed, "no diff is listed for a work tree that is gone").toEqual([]);
    expect(ui.infos.some((info) => info.includes("no longer exists"))).toBe(true);
  });
});
