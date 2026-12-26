import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
  window: {
    showInformationMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showErrorMessage: vi.fn(),
  },
}));

await import("./vscode-platform.ts");
const vscode = await import("vscode");
const { CheckpointManager } = await import("./checkpoint-manager.ts");
import type { Checkpoint, CheckpointHost } from "./checkpoint-manager.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const PAGE = "page-1";
const REL = "sub dir/b.txt";

let repo: string;
let savedEnv: Record<string, string | undefined>;

function checkpoint(id: string, sessionId: string, createdAt: number, label?: string): Checkpoint {
  return {
    id,
    ref: `refs/pi-checkpoints/${id}`,
    stashSha: `sha-${id}`,
    label,
    origin: "manual",
    entryId: `entry-${id}`,
    sessionId,
    headSha: "head",
    branchName: "main",
    createdAt,
    repoRoot: repo,
  };
}

const entry = (relPath: string) => ({ path: relPath, status: "M", leftUri: {}, rightUri: {} });

const viewer = {
  list: vi.fn(),
  openSingle: vi.fn(async (_entry: { path: string }, _title: string) => {}),
  openMulti: vi.fn(async (_entries: unknown[], _title: string) => {}),
  readText: vi.fn(),
  filteredPaths: vi.fn(),
};
const postEvent = vi.fn();

function makeManager(
  options: { page?: boolean; withReadText?: boolean; withFilteredPaths?: boolean } = {},
): InstanceType<typeof CheckpointManager> {
  const { page = true, withReadText = true, withFilteredPaths = true } = options;
  const records = [
    checkpoint("c1", "s1", 1, "before"),
    checkpoint("c2", "s1", 2),
    checkpoint("c3", "s2", 3),
  ];
  const host = {
    sessionCwd: repo,
    getGitRepoRoot: () => repo,
    originSession: () => undefined,
    isBrowserOrigin: (origin: string) => page && origin === PAGE,
    postEvent,
    diffViewer: {
      list: viewer.list,
      openSingle: viewer.openSingle,
      openMulti: viewer.openMulti,
      ...(withReadText ? { readText: viewer.readText } : {}),
      ...(withFilteredPaths ? { filteredPaths: viewer.filteredPaths } : {}),
    },
    workspaceState: { get: () => records, update: async () => {}, keys: () => [] },
  } as unknown as CheckpointHost;
  const manager = new CheckpointManager(host);
  manager.loadCheckpoints();
  return manager;
}

const told = () => [
  ...vi.mocked(vscode.window.showInformationMessage).mock.calls.map(([text]) => `info: ${text}`),
  ...vi.mocked(vscode.window.showWarningMessage).mock.calls.map(([text]) => `warning: ${text}`),
];
const diffViewsPosted = () =>
  postEvent.mock.calls.filter(([, event]) => (event as { kind: string }).kind === "diff_view");

beforeAll(() => {
  repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi cp diff text ")));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  fs.mkdirSync(path.join(repo, "sub dir"), { recursive: true });
  fs.writeFileSync(path.join(repo, REL), "base\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  for (const id of ["c1", "c2", "c3"]) git("update-ref", `refs/pi-checkpoints/${id}`, "HEAD");
  savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = repo;
  process.env.USERPROFILE = repo;
});

afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    fs.rmSync(repo, { recursive: true, force: true });
  } catch {}
});

beforeEach(() => {
  vi.mocked(vscode.window.showInformationMessage).mockClear();
  vi.mocked(vscode.window.showWarningMessage).mockClear();
  postEvent.mockClear();
  viewer.openSingle.mockClear();
  viewer.openMulti.mockClear();
  viewer.list.mockReset();
  viewer.list.mockReturnValue([entry(REL), entry("other.txt")]);
  viewer.readText.mockReset();
  viewer.readText.mockResolvedValue({ text: "diff --git a/x b/x\n+y\n", truncated: false });
  viewer.filteredPaths.mockReset();
  viewer.filteredPaths.mockReturnValue([]);
});

describe("CheckpointManager.showCheckpointDiff for a face that is a page", () => {
  it("sends the page the diff of the one file as text, to that page alone, and opens no editor", async () => {
    await makeManager().showCheckpointDiff("c1", REL, PAGE);

    expect(viewer.readText).toHaveBeenCalledTimes(1);
    const [cwd, from, to, paths] = viewer.readText.mock.calls[0]!;
    expect(cwd).toBe(repo);
    expect(from).toMatchObject({ id: "c1", ref: "refs/pi-checkpoints/c1" });
    expect(to).toMatchObject({ id: "c2" });
    expect(paths).toEqual([REL]);
    expect(postEvent).toHaveBeenCalledTimes(1);
    expect(postEvent).toHaveBeenCalledWith(
      { to: "surface", surfaceId: PAGE },
      {
        kind: "diff_view",
        title: `Checkpoint diff: before → next checkpoint — ${REL}`,
        text: "diff --git a/x b/x\n+y\n",
        truncated: false,
      },
    );
    expect(viewer.openSingle).not.toHaveBeenCalled();
    expect(viewer.openMulti).not.toHaveBeenCalled();
    expect(told()).toEqual([]);
  });

  it("compares the checkpoint with the working tree when no checkpoint of its session follows", async () => {
    await makeManager().showCheckpointDiff("c2", REL, PAGE);

    const [, from, to] = viewer.readText.mock.calls[0]!;
    expect(from).toMatchObject({ id: "c2" });
    expect(to).toBeUndefined();
    expect(diffViewsPosted()[0]![1]).toMatchObject({
      title: `Checkpoint diff → working tree — ${REL}`,
    });
  });

  it("does not take a checkpoint of another session for the next one", async () => {
    await makeManager().showCheckpointDiff("c2", REL, PAGE);

    expect(viewer.readText.mock.calls[0]![2]).toBeUndefined();
  });

  it("passes on that the host cut the text", async () => {
    viewer.readText.mockResolvedValue({ text: "cut", truncated: true });

    await makeManager().showCheckpointDiff("c1", REL, PAGE);

    expect(diffViewsPosted()[0]![1]).toMatchObject({ text: "cut", truncated: true });
  });

  it("sends the diff of every changed file when no path was asked for", async () => {
    await makeManager().showCheckpointDiff("c1", undefined, PAGE);

    expect(viewer.readText.mock.calls[0]![3]).toBeUndefined();
    expect(diffViewsPosted()).toHaveLength(1);
    expect(diffViewsPosted()[0]![1]).toMatchObject({
      title: "Checkpoint diff: before → next checkpoint",
    });
  });

  it("says there are no changes, and reads no text, for a path no changed file has", async () => {
    await makeManager().showCheckpointDiff("c1", "missing.txt", PAGE);

    expect(told()).toEqual(["info: No changes for missing.txt"]);
    expect(viewer.readText).not.toHaveBeenCalled();
    expect(diffViewsPosted()).toEqual([]);
  });

  it("says there are no changes when the text comes back empty", async () => {
    viewer.readText.mockResolvedValue({ text: "", truncated: false });

    await makeManager().showCheckpointDiff("c1", REL, PAGE);

    expect(told()).toEqual([`info: No changes for ${REL}`]);
    expect(diffViewsPosted()).toEqual([]);
  });

  it("says so when git could not give the diff", async () => {
    viewer.readText.mockResolvedValue(undefined);

    await makeManager().showCheckpointDiff("c1", REL, PAGE);

    expect(told()).toEqual(["warning: Could not read the checkpoint diff."]);
    expect(diffViewsPosted()).toEqual([]);
  });

  it("says so, and does not reject, when reading the diff fails", async () => {
    viewer.readText.mockRejectedValue(new Error("spawn git ENOENT"));

    await expect(makeManager().showCheckpointDiff("c1", REL, PAGE)).resolves.toBeUndefined();

    expect(told()).toEqual(["warning: Could not read the checkpoint diff."]);
  });

  it("keeps the notices it gave before: an unknown checkpoint", async () => {
    await makeManager().showCheckpointDiff("nope", REL, PAGE);

    expect(told()).toEqual(["info: Checkpoint not found"]);
    expect(viewer.readText).not.toHaveBeenCalled();
  });
});

describe("CheckpointManager.showCheckpointDiff for any other caller", () => {
  it("opens the diff editor when no face asked, as the session dashboard does", async () => {
    await makeManager().showCheckpointDiff("c1", REL);

    expect(viewer.openSingle).toHaveBeenCalledTimes(1);
    expect(viewer.readText).not.toHaveBeenCalled();
    expect(diffViewsPosted()).toEqual([]);
  });

  it("opens the diff editor when the face is not a page", async () => {
    await makeManager({ page: false }).showCheckpointDiff("c1", REL, "sidebar-1");

    expect(viewer.openSingle).toHaveBeenCalledTimes(1);
    expect(viewer.readText).not.toHaveBeenCalled();
    expect(diffViewsPosted()).toEqual([]);
  });

  it("does what the host does for an editor when the host has no way to read text", async () => {
    await makeManager({ withReadText: false }).showCheckpointDiff("c1", REL, PAGE);

    expect(viewer.openSingle).toHaveBeenCalledTimes(1);
    expect(diffViewsPosted()).toEqual([]);
  });
});

describe("CheckpointManager.showCheckpointDiff for a page, against the working tree", () => {
  it("reads the working tree without the git filters, after it has asked which files have one", async () => {
    await makeManager().showCheckpointDiff("c2", REL, PAGE);

    expect(viewer.filteredPaths).toHaveBeenCalledWith(repo, [REL]);
    expect(viewer.list.mock.calls[0]![3]).toEqual({ withoutFilters: true });
    expect(viewer.readText).toHaveBeenCalledTimes(1);
    expect(diffViewsPosted()).toHaveLength(1);
    expect(told()).toEqual([]);
  });

  it("asks about the path as the changed files are named", async () => {
    await makeManager().showCheckpointDiff("c2", `./${REL}`, PAGE);

    expect(viewer.filteredPaths).toHaveBeenCalledWith(repo, [REL]);
  });

  it("shows no diff, and says why, for a file that has a filter, before the working tree is read", async () => {
    viewer.filteredPaths.mockReturnValue([REL]);

    await makeManager().showCheckpointDiff("c2", REL, PAGE);

    expect(told()).toHaveLength(1);
    expect(told()[0]).toContain(REL);
    expect(told()[0]).toContain("filter");
    expect(viewer.list).not.toHaveBeenCalled();
    expect(viewer.readText).not.toHaveBeenCalled();
    expect(diffViewsPosted()).toEqual([]);
  });

  it("names every path that has a filter", async () => {
    viewer.filteredPaths.mockReturnValue(["a.dat", "b.dat"]);

    await makeManager().showCheckpointDiff("c2", REL, PAGE);

    expect(told()[0]).toContain("a.dat, b.dat");
    expect(viewer.readText).not.toHaveBeenCalled();
  });

  it("shows no diff when it cannot tell which files have a filter", async () => {
    viewer.filteredPaths.mockReturnValue(undefined);

    await makeManager().showCheckpointDiff("c2", REL, PAGE);

    expect(told()).toEqual([
      "warning: Could not check the git filter attributes, so no diff is shown.",
    ]);
    expect(viewer.list).not.toHaveBeenCalled();
    expect(viewer.readText).not.toHaveBeenCalled();
  });

  it("shows no diff when the host has no way to tell which files have a filter", async () => {
    await makeManager({ withFilteredPaths: false }).showCheckpointDiff("c2", REL, PAGE);

    expect(told()).toEqual([
      "warning: Could not check the git filter attributes, so no diff is shown.",
    ]);
    expect(viewer.list).not.toHaveBeenCalled();
    expect(viewer.readText).not.toHaveBeenCalled();
  });

  it.each([undefined, ""])(
    "shows no diff of the whole working tree, for the path %j",
    async (asked) => {
      await makeManager().showCheckpointDiff("c2", asked, PAGE);

      expect(told()).toEqual([
        "info: Checkpoint diff against the working tree is shown for one file at a time.",
      ]);
      expect(viewer.filteredPaths).not.toHaveBeenCalled();
      expect(viewer.list).not.toHaveBeenCalled();
      expect(viewer.readText).not.toHaveBeenCalled();
      expect(diffViewsPosted()).toEqual([]);
    },
  );

  it("asks nothing about filters, and reads no working tree, for a checkpoint that a checkpoint follows", async () => {
    await makeManager().showCheckpointDiff("c1", REL, PAGE);

    expect(viewer.filteredPaths).not.toHaveBeenCalled();
    expect(viewer.list.mock.calls[0]![3]).toBeUndefined();
    expect(diffViewsPosted()).toHaveLength(1);
  });

  it("lists the working tree as before for a face of VS Code", async () => {
    await makeManager({ page: false }).showCheckpointDiff("c2", REL, "sidebar-1");

    expect(viewer.filteredPaths).not.toHaveBeenCalled();
    expect(viewer.list).toHaveBeenCalledTimes(1);
    expect(viewer.list.mock.calls[0]![3]).toBeUndefined();
    expect(viewer.openSingle).toHaveBeenCalledTimes(1);
  });

  it("lists the working tree as before when no face asked, as the session dashboard does", async () => {
    await makeManager().showCheckpointDiff("c2", REL);

    expect(viewer.filteredPaths).not.toHaveBeenCalled();
    expect(viewer.list.mock.calls[0]![3]).toBeUndefined();
    expect(viewer.openSingle).toHaveBeenCalledTimes(1);
  });
});
