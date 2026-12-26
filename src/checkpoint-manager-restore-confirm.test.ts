import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { git, removeTree, writeText } from "./extensions/worktree-binding-test-support.ts";
import { gitTemplate, type GitTemplate } from "./git-template-test-support.ts";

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
import type { Checkpoint, CheckpointHost, CheckpointWorkplace } from "./checkpoint-manager.ts";

vi.setConfig({ testTimeout: 30_000 });

const REF_PREFIX = "refs/pi-checkpoints/";
const MISSING = "<missing>";

interface Ask {
  message: string;
  buttons: string[];
  owner: string | undefined;
}

interface Item {
  id: string;
  label: string;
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

interface Driver {
  createCheckpoint(
    origin: "manual" | "auto",
    label: string,
    opts: { attribution: { sessionId: string; sessionName: string; entryId: string } },
  ): Promise<Checkpoint | undefined>;
  handleManualCheckpoint(label: string, origin: string): Promise<void>;
  maybeCreateAutoCheckpointForTool(
    toolName: string,
    args: unknown,
    toolCallId: string,
    sessionId: string,
  ): Promise<void>;
}

let root: string;
let store: Map<string, unknown>;
let asked: Ask[];
let answer: (ask: Ask, n: number) => string | null;
let choose: (items: Item[]) => string | null;
let workplaces: Map<string, CheckpointWorkplace>;
let faces: Map<string, Fake>;
let registry: Map<string, { session: Fake; turnFirstMutatingSeen: boolean }>;
let defaultCwd: string;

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

function under(dir: string): boolean {
  const real = realpathSync(dir);
  const base = realpathSync(root);
  return real === base || real.startsWith(base + path.sep);
}

function guardFixture(dir: string): void {
  expect(under(dir), "the working directory is inside the fixture root").toBe(true);
  const top = git(dir, "rev-parse", "--show-toplevel").trim();
  expect(under(top), "the repository top is inside the fixture root").toBe(true);
  const common = path.resolve(dir, git(dir, "rev-parse", "--git-common-dir").trim());
  expect(under(common), "the git directory is inside the fixture root").toBe(true);
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) {
    expect(process.env[name], `${name} is not set`).toBeUndefined();
  }
}

const templates = new Map<string, GitTemplate>();

function templateFor(key: string, build: (dir: string) => void): GitTemplate {
  let template = templates.get(key);
  if (template === undefined) {
    template = gitTemplate(build, { prefix: "checkpoint-restore-confirm-template-" });
    templates.set(key, template);
  }
  return template;
}

afterAll(() => {
  for (const template of templates.values()) template.dispose();
  templates.clear();
});

function initPlain(dir: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  templateFor(`plain:${JSON.stringify(files)}`, (template) => {
    git(template, "init", "-q");
    git(template, "config", "core.autocrlf", "false");
    for (const [name, text] of Object.entries(files)) writeText(path.join(template, name), text);
    git(template, "add", "-A");
    git(template, "commit", "-qm", "base", "--allow-empty");
  }).copyTo(dir);
}

function initEmptyHead(dir: string): void {
  mkdirSync(dir, { recursive: true });
  templateFor("empty-head", (template) => {
    git(template, "init", "-q");
    git(template, "config", "core.autocrlf", "false");
    git(template, "commit", "-qm", "init", "--allow-empty");
  }).copyTo(dir);
}

function addInnerRepo(dir: string, name: string): void {
  const inner = path.join(dir, name);
  mkdirSync(inner, { recursive: true });
  templateFor("inner", (template) => {
    git(template, "init", "-q");
    git(template, "config", "core.autocrlf", "false");
    writeText(path.join(template, "i.txt"), "inner\n");
    git(template, "add", "-A");
    git(template, "commit", "-qm", "inner");
  }).copyTo(inner);
}

function read(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : MISSING;
}

function readAll(dir: string, names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((n) => [n, read(path.join(dir, n))]));
}

function refsOf(dir: string): string[] {
  return git(dir, "for-each-ref", "--format=%(refname)", REF_PREFIX)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

function treeNames(dir: string, ref: string): string[] {
  return git(dir, "ls-tree", "-r", "--name-only", ref)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

function makeManager(cwd: string, tags: string[], activeTag: string) {
  defaultCwd = cwd;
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
    activeSession: registry.get(`session-${activeTag}`)?.session,
    activeUiCache: { gitBranch: undefined },
    refreshTreeIfOpen: () => {},
    confirmViaWebView: async (
      message: string,
      buttons: string[],
      _s?: AbortSignal,
      owner?: string,
    ) => {
      const ask = { message, buttons, owner };
      asked.push(ask);
      return answer(ask, asked.length);
    },
    inputViaWebView: async () => null,
    selectViaWebView: async (_pickerId: string, _title: string, items: Item[]) => choose(items),
    originSession: (origin: string) => faces.get(origin),
    isBrowserOrigin: () => false,
    getGitRepoRoot: repoRootOf,
    sessionWorkplace: (sessionId: string): CheckpointWorkplace =>
      workplaces.get(sessionId) ?? { kind: "dir", cwd: defaultCwd },
    getSessionPathById: async () => "/sessions/s.jsonl",
    openSourceSession: async () => {},
    diffViewer: { list: () => [], openSingle: async () => {}, openMulti: async () => {} },
  };
  const mgr = new CheckpointManager(host as unknown as CheckpointHost);
  mgr.loadCheckpoints();
  return mgr;
}

type Mgr = ReturnType<typeof makeManager>;

function drive(mgr: Mgr): Driver {
  return mgr as unknown as Driver;
}

function chooseRestore(id: string): void {
  choose = (items) => items.find((i) => i.id === `restore:${id}`)?.id ?? null;
}

function lines(message: string): string[] {
  return message.split("\n").map((l) => l.trim());
}

function listed(message: string): string[] {
  return lines(message)
    .map((l) => l.match(/^(deleted|changed|created)\s+(.+)$/))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => `${m[1]} ${m[2]}`);
}

function restoredEntry(mgr: Mgr, tag: string) {
  const calls = registry.get(`session-${tag}`)!.session.sessionManager.appendCustomEntry.mock.calls;
  return calls.filter((c) => c[0] === "checkpoint_restored").map((c) => c[1] as any);
}

const FILES = ["a.txt", "a-new.txt", "b.txt", "b-new.txt", "dirB/deep.txt", "ignored.log"];

async function sameCheckout(extraTags: string[] = []) {
  const repo = path.join(root, "repo");
  initPlain(repo, {
    "a.txt": "a-base\n",
    "b.txt": "b-base\n",
    ".gitignore": "ignored.log\n",
  });
  const mgr = makeManager(repo, ["A", "B", ...extraTags], "B");
  writeText(path.join(repo, "a.txt"), "a-edit-1\n");
  await mgr.maybeCreateAutoCheckpointForTool("write", { path: "a.txt" }, "tc1", "session-A");
  const ckpt = mgr.getCheckpoints().find((c) => c.origin === "auto" && !c.isPreRestore);
  expect(ckpt, "the automatic checkpoint of session A exists").toBeDefined();
  writeText(path.join(repo, "a.txt"), "a-edit-2\n");
  writeText(path.join(repo, "a-new.txt"), "a untracked\n");
  writeText(path.join(repo, "b.txt"), "b-edit\n");
  writeText(path.join(repo, "b-new.txt"), "b untracked\n");
  writeText(path.join(repo, "dirB", "deep.txt"), "b deep\n");
  writeText(path.join(repo, "ignored.log"), "b ignored\n");
  return { repo, mgr, ckpt: ckpt! };
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "checkpoint-restore-confirm-")));
  store = new Map();
  asked = [];
  answer = () => "Cancel";
  choose = () => null;
  workplaces = new Map();
  faces = new Map();
  registry = new Map();
  ui.warnings.length = 0;
  ui.infos.length = 0;
  settings.clear();
  settings.set("pi.gitCheckpoint.enabled", true);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await removeTree(root);
});

describe("restoring a checkpoint in a checkout that another chat also works in", () => {
  it("asks first, lists what changes, and changes nothing when the answer is Cancel", async () => {
    const t = await sameCheckout();
    const before = readAll(t.repo, FILES);
    const refsBefore = refsOf(t.repo);
    const recordsBefore = t.mgr.getCheckpoints().length;
    chooseRestore(t.ckpt.id);
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.ckpt.id], "face-A");

    expect(asked, "one question is asked").toHaveLength(1);
    const ask = asked[0]!;
    expect(ask.owner).toBe("session-A");
    expect(ask.buttons).toEqual(["Restore", "Cancel"]);
    expect(listed(ask.message).sort()).toEqual(
      [
        "changed a.txt",
        "changed b.txt",
        "deleted a-new.txt",
        "deleted b-new.txt",
        "deleted dirB/deep.txt",
      ].sort(),
    );
    expect(ask.message).not.toContain("ignored.log");
    expect(ask.message).toContain("Deleted: 3");
    expect(ask.message).toContain("Changed: 2");
    expect(ask.message).toContain("Created: 0");
    expect(ask.message).toContain("Other chats in this window working here: 1");
    expect(readAll(t.repo, FILES), "no file is touched").toEqual(before);
    expect(refsOf(t.repo), "no ref is created or deleted").toEqual(refsBefore);
    expect(t.mgr.getCheckpoints(), "no record is created or deleted").toHaveLength(recordsBefore);
    expect(restoredEntry(t.mgr, "A")).toHaveLength(0);
    expect(ui.infos).toContain("Checkpoint restore cancelled.");
  });

  it("changes nothing when the question is closed without an answer", async () => {
    const t = await sameCheckout();
    const before = readAll(t.repo, FILES);
    const refsBefore = refsOf(t.repo);
    answer = () => null;
    chooseRestore(t.ckpt.id);
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.ckpt.id], "face-A");

    expect(asked).toHaveLength(1);
    expect(readAll(t.repo, FILES)).toEqual(before);
    expect(refsOf(t.repo)).toEqual(refsBefore);
    expect(restoredEntry(t.mgr, "A")).toHaveLength(0);
  });

  it("restores the tree when the answer is Restore and counts the changed paths", async () => {
    const t = await sameCheckout();
    const recordsBefore = t.mgr.getCheckpoints().length;
    const head = git(t.repo, "rev-parse", "HEAD").trim();
    answer = () => "Restore";
    chooseRestore(t.ckpt.id);
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.ckpt.id], "face-A");

    expect(asked).toHaveLength(1);
    expect(readAll(t.repo, FILES)).toEqual({
      "a.txt": "a-edit-1\n",
      "a-new.txt": MISSING,
      "b.txt": "b-base\n",
      "b-new.txt": MISSING,
      "dirB/deep.txt": MISSING,
      "ignored.log": "b ignored\n",
    });
    expect(git(t.repo, "rev-parse", "HEAD").trim(), "HEAD is unchanged").toBe(head);
    expect(t.mgr.getCheckpoints()).toHaveLength(recordsBefore + 1);
    const pre = t.mgr.getCheckpoints().find((c) => c.isPreRestore)!;
    expect(treeNames(t.repo, pre.ref)).toEqual(
      expect.arrayContaining(["b.txt", "b-new.txt", "dirB/deep.txt", "a-new.txt"]),
    );
    expect(git(t.repo, "show", `${pre.ref}:b.txt`)).toBe("b-edit\n");
    expect(ui.infos).toContain("Checkpoint restored: 5 file(s) changed");
    const entries = restoredEntry(t.mgr, "A");
    expect(entries).toHaveLength(1);
    expect(entries[0].diffStat).toEqual({ added: 0, modified: 2, deleted: 3, total: 5 });
    expect(entries[0].body).toContain("Files changed: 5 (added 0, modified 2, deleted 3)");
  });

  it("puts a change made while the question is open into the safety snapshot and the count", async () => {
    const t = await sameCheckout();
    answer = () => {
      writeText(path.join(t.repo, "late-write.txt"), "late\n");
      writeText(path.join(t.repo, "b.txt"), "b-late\n");
      return "Restore";
    };
    chooseRestore(t.ckpt.id);
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.ckpt.id], "face-A");

    expect(listed(asked[0]!.message).join("\n")).not.toContain("late-write.txt");
    const pre = t.mgr.getCheckpoints().find((c) => c.isPreRestore)!;
    expect(treeNames(t.repo, pre.ref)).toContain("late-write.txt");
    expect(git(t.repo, "show", `${pre.ref}:b.txt`)).toBe("b-late\n");
    expect(read(path.join(t.repo, "late-write.txt"))).toBe(MISSING);
    expect(ui.infos).toContain("Checkpoint restored: 6 file(s) changed");
  });

  it("counts only chats of this window that work in the same work tree", async () => {
    const t = await sameCheckout(["C", "X"]);
    const other = path.join(root, "other");
    initPlain(other, { "o.txt": "o\n" });
    workplaces.set("session-C", { kind: "dir", cwd: other });
    workplaces.set("session-X", { kind: "stopped", root: t.repo });
    chooseRestore(t.ckpt.id);
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.ckpt.id], "face-A");

    expect(asked[0]!.message).toContain("Other chats in this window working here: 1");
  });

  it("asks nothing when the restore would change no path", async () => {
    const repo = path.join(root, "repo");
    initPlain(repo, { "a.txt": "a-base\n" });
    const mgr = makeManager(repo, ["A"], "A");
    await mgr.maybeCreateAutoCheckpointForTool("write", { path: "a.txt" }, "tc1", "session-A");
    const ckpt = mgr.getCheckpoints().find((c) => !c.isPreRestore)!;
    chooseRestore(ckpt.id);
    guardFixture(repo);

    await mgr.openCheckpointMenu([ckpt.id], "face-A");

    expect(asked).toHaveLength(0);
    expect(ui.infos).toContain("Checkpoint restored: 0 file(s) changed");
    expect(restoredEntry(mgr, "A")).toHaveLength(1);
  });

  it("lists the first twenty paths and the number of the rest", async () => {
    const repo = path.join(root, "repo");
    initPlain(repo, { "a.txt": "a-base\n" });
    const mgr = makeManager(repo, ["A"], "A");
    await mgr.maybeCreateAutoCheckpointForTool("write", { path: "a.txt" }, "tc1", "session-A");
    const ckpt = mgr.getCheckpoints().find((c) => !c.isPreRestore)!;
    for (let i = 0; i < 25; i++) writeText(path.join(repo, "many", `f${i}.txt`), `${i}\n`);
    chooseRestore(ckpt.id);
    guardFixture(repo);

    await mgr.openCheckpointMenu([ckpt.id], "face-A");

    expect(asked[0]!.message).toContain("Deleted: 25");
    expect(listed(asked[0]!.message)).toHaveLength(20);
    expect(asked[0]!.message).toContain("… and 5 more");
  });

  it("does not list or change the repository inside the checkout", async () => {
    const repo = path.join(root, "repo");
    initPlain(repo, { "a.txt": "a-base\n" });
    addInnerRepo(repo, "inner");
    const mgr = makeManager(repo, ["A"], "A");
    await mgr.maybeCreateAutoCheckpointForTool("write", { path: "a.txt" }, "tc1", "session-A");
    const ckpt = mgr.getCheckpoints().find((c) => !c.isPreRestore)!;
    writeText(path.join(repo, "a.txt"), "a-edit\n");
    writeText(path.join(repo, "inner", "j.txt"), "j\n");
    git(path.join(repo, "inner"), "add", "-A");
    git(path.join(repo, "inner"), "commit", "-qm", "later");
    const innerHead = git(path.join(repo, "inner"), "rev-parse", "HEAD").trim();
    answer = () => "Restore";
    chooseRestore(ckpt.id);
    guardFixture(repo);

    await mgr.openCheckpointMenu([ckpt.id], "face-A");

    expect(listed(asked[0]!.message)).toEqual(["changed a.txt"]);
    expect(read(path.join(repo, "a.txt"))).toBe("a-base\n");
    expect(git(path.join(repo, "inner"), "rev-parse", "HEAD").trim()).toBe(innerHead);
    expect(read(path.join(repo, "inner", "j.txt"))).toBe("j\n");
    expect(ui.infos).toContain("Checkpoint restored: 1 file(s) changed");
  });
});

describe("restoring from a session folder that is below the top of the repository", () => {
  async function subdirFixture() {
    const repo = path.join(root, "repo");
    initPlain(repo, {
      "a.txt": "a-base\n",
      "sub/s.txt": "s-base\n",
      "other/o.txt": "o-base\n",
      "other/o2.txt": "o2-base\n",
      ".gitignore": "ignored.log\n",
    });
    const sub = path.join(repo, "sub");
    const mgr = makeManager(sub, ["A"], "A");
    writeText(path.join(repo, "a.txt"), "a-ckpt\n");
    writeText(path.join(repo, "sub", "s.txt"), "s-ckpt\n");
    writeText(path.join(repo, "other", "o.txt"), "o-ckpt\n");
    await mgr.maybeCreateAutoCheckpointForTool("write", { path: "x" }, "tc1", "session-A");
    const ckpt = mgr.getCheckpoints().find((c) => !c.isPreRestore)!;
    writeText(path.join(repo, "a.txt"), "a-after\n");
    writeText(path.join(repo, "sub", "s.txt"), "s-after\n");
    writeText(path.join(repo, "other", "o.txt"), "o-after\n");
    await removeTree(path.join(repo, "other", "o2.txt"));
    writeText(path.join(repo, "other", "o3.txt"), "o3\n");
    git(repo, "add", "other/o3.txt");
    for (const name of [
      "root-new.txt",
      "other/new.txt",
      "other/deepdir/x.txt",
      "sub/sub-new.txt",
      "sub/deepsub/y.txt",
    ]) {
      writeText(path.join(repo, name), `${name}\n`);
    }
    writeText(path.join(repo, "ignored.log"), "ignored\n");
    return { repo, sub, mgr, ckpt };
  }

  it("lists what the restore changes and not what it leaves", async () => {
    const t = await subdirFixture();
    chooseRestore(t.ckpt.id);
    guardFixture(t.sub);

    await t.mgr.openCheckpointMenu([t.ckpt.id], "face-A");

    const names = listed(asked[0]!.message).sort();
    expect(names).toEqual(
      [
        "changed a.txt",
        "changed other/o.txt",
        "changed sub/s.txt",
        "created other/o2.txt",
        "deleted other/o3.txt",
        "deleted sub/deepsub/y.txt",
        "deleted sub/sub-new.txt",
      ].sort(),
    );
    expect(asked[0]!.message).toContain("untracked files under");
  });

  it("counts what the restore changed and leaves the files outside the folder", async () => {
    const t = await subdirFixture();
    answer = () => "Restore";
    chooseRestore(t.ckpt.id);
    guardFixture(t.sub);

    await t.mgr.openCheckpointMenu([t.ckpt.id], "face-A");

    expect(readAll(t.repo, ["root-new.txt", "other/new.txt", "other/deepdir/x.txt"])).toEqual({
      "root-new.txt": "root-new.txt\n",
      "other/new.txt": "other/new.txt\n",
      "other/deepdir/x.txt": "other/deepdir/x.txt\n",
    });
    expect(readAll(t.repo, ["sub/sub-new.txt", "sub/deepsub/y.txt", "other/o3.txt"])).toEqual({
      "sub/sub-new.txt": MISSING,
      "sub/deepsub/y.txt": MISSING,
      "other/o3.txt": MISSING,
    });
    expect(restoredEntry(t.mgr, "A")[0].diffStat).toEqual({
      added: 1,
      modified: 3,
      deleted: 3,
      total: 7,
    });
    expect(ui.infos).toContain("Checkpoint restored: 7 file(s) changed");
  });
});

describe("when the changed paths cannot be listed", () => {
  it("says so in the question and in the notice, and records no number", async () => {
    const t = await sameCheckout();
    vi.spyOn(
      t.mgr as unknown as { listChangedPaths(): undefined },
      "listChangedPaths",
    ).mockReturnValue(undefined);
    answer = () => "Restore";
    chooseRestore(t.ckpt.id);
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.ckpt.id], "face-A");

    expect(asked).toHaveLength(1);
    expect(asked[0]!.message).toContain("could not list the paths this restore changes");
    expect(read(path.join(t.repo, "b-new.txt"))).toBe(MISSING);
    expect(ui.infos.some((m) => m.startsWith("Checkpoint restored") && !/\d+ file/.test(m))).toBe(
      true,
    );
    const entries = restoredEntry(t.mgr, "A");
    expect(entries).toHaveLength(1);
    expect(entries[0].diffStat).toBeUndefined();
    expect(entries[0].body).toContain("Files changed: unknown");
  });
});

describe("restoring when no safety snapshot can be taken", () => {
  it("asks about restoring without a backup only after the changed paths were confirmed", async () => {
    const t = await sameCheckout();
    vi.spyOn(
      t.mgr as unknown as { createCheckpoint(): Promise<undefined> },
      "createCheckpoint",
    ).mockResolvedValue(undefined);
    const before = readAll(t.repo, FILES);
    answer = (_ask, n) => (n === 1 ? "Restore" : "Cancel");
    chooseRestore(t.ckpt.id);
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.ckpt.id], "face-A");

    expect(asked).toHaveLength(2);
    expect(asked[0]!.buttons).toEqual(["Restore", "Cancel"]);
    expect(asked[1]!.buttons).toEqual(["Restore without backup", "Cancel"]);
    expect(asked[1]!.owner).toBe("session-A");
    expect(readAll(t.repo, FILES)).toEqual(before);
  });

  it("counts a change written while the question about restoring without a backup is open", async () => {
    const t = await sameCheckout();
    vi.spyOn(
      t.mgr as unknown as { createCheckpoint(): Promise<undefined> },
      "createCheckpoint",
    ).mockResolvedValue(undefined);
    answer = (_ask, n) => {
      if (n === 1) return "Restore";
      writeText(path.join(t.repo, "late-write.txt"), "late\n");
      return "Restore without backup";
    };
    chooseRestore(t.ckpt.id);
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.ckpt.id], "face-A");

    expect(asked).toHaveLength(2);
    expect(read(path.join(t.repo, "late-write.txt"))).toBe(MISSING);
    expect(ui.infos).toContain("Checkpoint restored: 6 file(s) changed");
    expect(restoredEntry(t.mgr, "A")[0].diffStat.total).toBe(6);
  });
});

describe("undoing a restore", () => {
  async function restored() {
    const t = await sameCheckout();
    answer = () => "Restore";
    chooseRestore(t.ckpt.id);
    await t.mgr.openCheckpointMenu([t.ckpt.id], "face-A");
    const pre = t.mgr.getCheckpoints().find((c) => c.isPreRestore)!;
    asked.length = 0;
    ui.infos.length = 0;
    chooseRestore(pre.id);
    return { ...t, pre };
  }

  it("asks first and changes nothing when the answer is Cancel", async () => {
    const t = await restored();
    const before = readAll(t.repo, FILES);
    const refsBefore = refsOf(t.repo);
    const recordsBefore = t.mgr.getCheckpoints().length;
    answer = () => "Cancel";
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.pre.id], "face-A");

    expect(asked).toHaveLength(1);
    const message = asked[0]!.message;
    expect(lines(message)[0]).toMatch(/^Undo the restore of /);
    expect(listed(message).sort()).toEqual(
      [
        "changed a.txt",
        "changed b.txt",
        "created a-new.txt",
        "created b-new.txt",
        "created dirB/deep.txt",
      ].sort(),
    );
    expect(message).toContain("Created: 3");
    expect(message).toContain("Changed: 2");
    expect(message).toContain("This cannot be undone from the checkpoint menu.");
    expect(readAll(t.repo, FILES)).toEqual(before);
    expect(refsOf(t.repo), "the safety snapshot and every other ref stay").toEqual(refsBefore);
    expect(t.mgr.getCheckpoints()).toHaveLength(recordsBefore);
    expect(t.mgr.getCheckpoints().map((c) => c.id)).toContain(t.pre.id);
  });

  it("brings the other chat's changes back when the answer is Restore", async () => {
    const t = await restored();
    const recordsBefore = t.mgr.getCheckpoints().length;
    answer = () => "Restore";
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.pre.id], "face-A");

    expect(asked).toHaveLength(1);
    expect(readAll(t.repo, FILES)).toEqual({
      "a.txt": "a-edit-2\n",
      "a-new.txt": "a untracked\n",
      "b.txt": "b-edit\n",
      "b-new.txt": "b untracked\n",
      "dirB/deep.txt": "b deep\n",
      "ignored.log": "b ignored\n",
    });
    expect(t.mgr.getCheckpoints(), "no new safety snapshot is taken").toHaveLength(recordsBefore);
    expect(ui.infos).toContain("Checkpoint restored: 5 file(s) changed");
    const entries = restoredEntry(t.mgr, "A");
    expect(entries.at(-1).diffStat).toEqual({ added: 3, modified: 2, deleted: 0, total: 5 });
  });

  it("counts and removes a change written while the undo question is open", async () => {
    const t = await restored();
    answer = () => {
      writeText(path.join(t.repo, "late-write.txt"), "late\n");
      return "Restore";
    };
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.pre.id], "face-A");

    expect(asked).toHaveLength(1);
    expect(listed(asked[0]!.message).join("\n")).not.toContain("late-write.txt");
    expect(read(path.join(t.repo, "late-write.txt"))).toBe(MISSING);
    expect(ui.infos).toContain("Checkpoint restored: 6 file(s) changed");
    expect(restoredEntry(t.mgr, "A").at(-1).diffStat).toEqual({
      added: 3,
      modified: 2,
      deleted: 1,
      total: 6,
    });
  });

  it("records no number when the work tree cannot be read again after the answer", async () => {
    const t = await restored();
    const original = (
      t.mgr as unknown as { captureWorkTreeTree(cwd: string): string | undefined }
    ).captureWorkTreeTree.bind(t.mgr);
    let calls = 0;
    vi.spyOn(
      t.mgr as unknown as { captureWorkTreeTree(cwd: string): string | undefined },
      "captureWorkTreeTree",
    ).mockImplementation((cwd: string) => (++calls === 1 ? original(cwd) : undefined));
    answer = () => "Restore";
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([t.pre.id], "face-A");

    expect(asked).toHaveLength(1);
    expect(read(path.join(t.repo, "b-new.txt"))).toBe("b untracked\n");
    expect(ui.infos.some((m) => m.startsWith("Checkpoint restored") && !/\d+ file/.test(m))).toBe(
      true,
    );
    const entry = restoredEntry(t.mgr, "A").at(-1);
    expect(entry.diffStat).toBeUndefined();
    expect(entry.body).toContain("Files changed: unknown");
  });
});

describe("a checkout whose only commit is empty and that holds another repository", () => {
  function emptyHeadFixture() {
    const repo = path.join(root, "outer");
    initEmptyHead(repo);
    writeText(path.join(repo, "_projects", "spec.md"), "spec-v1\n");
    const mgr = makeManager(repo, ["A"], "A");
    return { repo, mgr };
  }

  const refusedRestore = (m: string) => m.startsWith("Checkpoint not restored:");
  const refusedTake = (m: string) => m.startsWith("Checkpoint not taken:");

  it("refuses to restore, points to the worktree binding, and changes nothing", async () => {
    const t = emptyHeadFixture();
    await drive(t.mgr).handleManualCheckpoint("early", "face-A");
    const ckpt = t.mgr.getCheckpoints()[0]!;
    expect(ckpt, "a checkpoint is taken while no repository is inside").toBeDefined();
    addInnerRepo(t.repo, "inner");
    writeText(path.join(t.repo, "_projects", "new-after.md"), "new\n");
    const refsBefore = refsOf(t.repo);
    const recordsBefore = t.mgr.getCheckpoints().length;
    answer = () => "Restore";
    guardFixture(t.repo);

    await t.mgr.restoreCheckpoint(ckpt.id, "session-A");

    expect(asked).toHaveLength(0);
    expect(ui.warnings.filter(refusedRestore)).toHaveLength(1);
    expect(ui.warnings.find(refusedRestore)).toContain("/worktree");
    expect(read(path.join(t.repo, "_projects", "new-after.md"))).toBe("new\n");
    expect(refsOf(t.repo)).toEqual(refsBefore);
    expect(t.mgr.getCheckpoints()).toHaveLength(recordsBefore);
    expect(restoredEntry(t.mgr, "A")).toHaveLength(0);
  });

  it("refuses a record that holds a repository even when the repository is gone", async () => {
    const t = emptyHeadFixture();
    addInnerRepo(t.repo, "inner");
    vi.spyOn(
      t.mgr as unknown as { refusalForRepoShape(): undefined },
      "refusalForRepoShape",
    ).mockReturnValueOnce(undefined);
    await drive(t.mgr).handleManualCheckpoint("old", "face-A");
    const ckpt = t.mgr.getCheckpoints()[0]!;
    expect(ckpt, "a checkpoint with the repository in its tree exists").toBeDefined();
    expect(git(t.repo, "ls-tree", ckpt.ref)).toContain("160000");
    await removeTree(path.join(t.repo, "inner"));
    writeText(path.join(t.repo, "_projects", "new-after.md"), "new\n");
    answer = () => "Restore";
    guardFixture(t.repo);

    await t.mgr.restoreCheckpoint(ckpt.id, "session-A");

    expect(asked).toHaveLength(0);
    expect(ui.warnings.filter(refusedRestore)).toHaveLength(1);
    expect(read(path.join(t.repo, "_projects", "new-after.md"))).toBe("new\n");
  });

  it("restores a plain folder that was given an empty first commit", async () => {
    const t = emptyHeadFixture();
    await drive(t.mgr).handleManualCheckpoint("plain", "face-A");
    const ckpt = t.mgr.getCheckpoints()[0]!;
    expect(ckpt).toBeDefined();
    writeText(path.join(t.repo, "_projects", "spec.md"), "spec-v2\n");
    answer = () => "Restore";
    chooseRestore(ckpt.id);
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([ckpt.id], "face-A");

    expect(asked).toHaveLength(1);
    expect(read(path.join(t.repo, "_projects", "spec.md"))).toBe("spec-v1\n");
    expect(ui.warnings.filter(refusedRestore)).toHaveLength(0);
  });

  it("takes no checkpoint of a repository that has another repository staged into it", async () => {
    const t = emptyHeadFixture();
    addInnerRepo(t.repo, "inner");
    git(t.repo, "add", "inner");
    expect(git(t.repo, "ls-files", "-s")).toContain("160000");
    guardFixture(t.repo);

    await drive(t.mgr).handleManualCheckpoint("staged", "face-A");

    expect(refsOf(t.repo)).toEqual([]);
    expect(t.mgr.getCheckpoints()).toHaveLength(0);
    expect(ui.warnings.filter(refusedTake)).toHaveLength(1);
  });

  it("refuses at the backup step when a repository appears while the question is open", async () => {
    const t = emptyHeadFixture();
    await drive(t.mgr).handleManualCheckpoint("early", "face-A");
    const ckpt = t.mgr.getCheckpoints()[0]!;
    expect(ckpt, "a checkpoint is taken while no repository is inside").toBeDefined();
    writeText(path.join(t.repo, "_projects", "spec.md"), "spec-v2\n");
    answer = (_ask, n) => {
      if (n === 1) addInnerRepo(t.repo, "inner");
      return "Restore";
    };
    chooseRestore(ckpt.id);
    guardFixture(t.repo);

    await t.mgr.openCheckpointMenu([ckpt.id], "face-A");

    expect(asked, "the question about restoring without a backup is not asked").toHaveLength(1);
    expect(ui.warnings.filter(refusedRestore)).toHaveLength(1);
    expect(ui.warnings.find(refusedRestore)).toContain("/worktree");
    expect(read(path.join(t.repo, "_projects", "spec.md"))).toBe("spec-v2\n");
    expect(restoredEntry(t.mgr, "A")).toHaveLength(0);
  });

  it("takes no automatic checkpoint and says so once per session", async () => {
    const t = emptyHeadFixture();
    addInnerRepo(t.repo, "inner");
    guardFixture(t.repo);

    await t.mgr.maybeCreateAutoCheckpointForTool("write", { path: "x" }, "tc1", "session-A");
    registry.get("session-A")!.turnFirstMutatingSeen = false;
    await t.mgr.maybeCreateAutoCheckpointForTool("write", { path: "x" }, "tc2", "session-A");

    expect(refsOf(t.repo)).toEqual([]);
    expect(t.mgr.getCheckpoints()).toHaveLength(0);
    expect(ui.warnings.filter(refusedTake)).toHaveLength(1);
    expect(ui.warnings.find(refusedTake)).toContain("/worktree");
  });

  it("takes no manual checkpoint, says so each time, and refuses the same repository's restore", async () => {
    const t = emptyHeadFixture();
    addInnerRepo(t.repo, "inner");
    guardFixture(t.repo);

    await drive(t.mgr).handleManualCheckpoint("one", "face-A");
    await drive(t.mgr).handleManualCheckpoint("two", "face-A");

    expect(refsOf(t.repo)).toEqual([]);
    expect(t.mgr.getCheckpoints()).toHaveLength(0);
    expect(ui.warnings.filter(refusedTake)).toHaveLength(2);

    vi.spyOn(
      t.mgr as unknown as { refusalForRepoShape(): undefined },
      "refusalForRepoShape",
    ).mockReturnValueOnce(undefined);
    await drive(t.mgr).handleManualCheckpoint("forced", "face-A");
    const forced = t.mgr.getCheckpoints()[0]!;
    expect(forced, "a record exists once the check is skipped").toBeDefined();
    await t.mgr.restoreCheckpoint(forced.id, "session-A");

    expect(asked).toHaveLength(0);
    expect(ui.warnings.filter(refusedRestore)).toHaveLength(1);
  });
});
