import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createEditToolDefinition,
  createWriteToolDefinition,
} from "@earendil-works/pi-coding-agent";

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({
      get: (key: string) => (key === "gitCheckpoint.enabled" ? true : undefined),
    }),
  },
  window: { showInformationMessage: vi.fn(), showWarningMessage: vi.fn() },
}));

const diff = vi.hoisted(() => ({
  listCheckpointDiff: vi.fn(),
  openSingleFileDiff: vi.fn(async (_entry: { path: string }, _title: string) => {}),
  openMultiFileDiff: vi.fn(async () => {}),
}));

await import("./vscode-platform.ts");
const vscode = await import("vscode");
const { CheckpointManager } = await import("./checkpoint-manager.ts");
import type { Checkpoint, CheckpointHost } from "./checkpoint-manager.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const NBSP = " ";
const IS_WIN32 = process.platform === "win32";
const REL = "sub dir/b.txt";

let repo: string;
let savedEnv: Record<string, string | undefined>;

function entry(relPath: string) {
  return { path: relPath, status: "M", leftUri: {}, rightUri: {} };
}

function makeManager() {
  const checkpoint: Checkpoint = {
    id: "c1",
    ref: "refs/pi-checkpoints/c1",
    stashSha: "sha-c1",
    origin: "manual",
    entryId: "entry-c1",
    sessionId: "s1",
    headSha: "head",
    branchName: "main",
    createdAt: 1,
    repoRoot: repo,
  };
  const host = {
    sessionCwd: repo,
    getGitRepoRoot: () => repo,
    diffViewer: {
      list: diff.listCheckpointDiff,
      openSingle: diff.openSingleFileDiff,
      openMulti: diff.openMultiFileDiff,
    },
    workspaceState: { get: () => [checkpoint], update: async () => {}, keys: () => [] },
  } as unknown as CheckpointHost;
  const mgr = new CheckpointManager(host);
  mgr.loadCheckpoints();
  return mgr;
}

async function writtenByWriteTool(spelling: string): Promise<string | undefined> {
  let written: string | undefined;
  const tool = createWriteToolDefinition(repo, {
    operations: {
      mkdir: async () => {},
      writeFile: async (absolutePath: string) => {
        written = absolutePath;
      },
    },
  });
  await tool.execute(
    "probe",
    { path: spelling, content: "x" },
    undefined,
    undefined,
    undefined as never,
  );
  return written;
}

async function openedByEditTool(spelling: string): Promise<string | undefined> {
  let opened: string | undefined;
  const tool = createEditToolDefinition(repo, {
    operations: {
      access: (absolutePath: string) => fs.promises.access(absolutePath),
      readFile: async (absolutePath: string) => {
        opened = absolutePath;
        return Buffer.from("base\n");
      },
      writeFile: async () => {},
    },
  });
  await tool.execute(
    "probe",
    { path: spelling, edits: [{ oldText: "base", newText: "edited" }] },
    undefined,
    undefined,
    undefined as never,
  );
  return opened;
}

function shellDriveForms(absolutePath: string): string[] {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(absolutePath);
  if (!match) return [];
  const drive = match[1]!.toLowerCase();
  const rest = match[2]!.replace(/\\/g, "/");
  return [`/${drive}/${rest}`, `/mnt/${drive}/${rest}`, `/cygdrive/${drive}/${rest}`];
}

beforeAll(() => {
  repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi cp diff ")));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  fs.mkdirSync(path.join(repo, "sub dir"), { recursive: true });
  fs.writeFileSync(path.join(repo, "sub dir", "b.txt"), "base\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  git("update-ref", "refs/pi-checkpoints/c1", "HEAD");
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
  diff.openSingleFileDiff.mockClear();
  diff.openMultiFileDiff.mockClear();
  diff.listCheckpointDiff.mockReset();
  diff.listCheckpointDiff.mockReturnValue([entry(REL), entry("other.txt")]);
});

async function shownFor(spelling: string): Promise<string[]> {
  await makeManager().showCheckpointDiff("c1", spelling);
  expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  return diff.openSingleFileDiff.mock.calls.map(([shown]) => shown.path);
}

describe("CheckpointManager.showCheckpointDiff — spellings that matched before", () => {
  it.each([
    ["a relative path", () => REL],
    ["a path with ./", () => `./${REL}`],
    ["a path with backslashes", () => REL.replace(/\//g, "\\")],
    ["an absolute path", () => path.join(repo, REL)],
    ["an absolute path with forward slashes", () => path.join(repo, REL).replace(/\\/g, "/")],
  ])("still shows only the changed file for %s", async (_label, spelling) => {
    expect(await shownFor(spelling())).toEqual([REL]);
  });

  it("still reports a path no entry has", async () => {
    await makeManager().showCheckpointDiff("c1", "missing.txt");
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith("No changes for missing.txt");
    expect(diff.openSingleFileDiff).not.toHaveBeenCalled();
  });
});

describe("CheckpointManager.showCheckpointDiff — spellings the write tool resolves to the same file", () => {
  const cases: Array<[string, () => string]> = [
    ["a file:// URL", () => pathToFileURL(path.join(repo, REL)).href],
    ["a ~/ path", () => `~/${REL}`],
  ];
  if (IS_WIN32) {
    for (const [index, label] of ["Git Bash /c/", "WSL /mnt/c/", "Cygwin /cygdrive/c/"].entries()) {
      cases.push([`the ${label} form`, () => shellDriveForms(path.join(repo, REL))[index]!]);
    }
  }

  it.each(cases)(
    "%s: the write tool targets the entry and the diff shows it",
    async (_label, spelling) => {
      const written = await writtenByWriteTool(spelling());
      expect(written, "the write tool resolved the spelling").toBeDefined();
      expect(path.relative(repo, written!).replace(/\\/g, "/")).toBe(REL);
      expect(await shownFor(spelling())).toEqual([REL]);
    },
  );
});

describe("CheckpointManager.showCheckpointDiff — names the write tool creates as written", () => {
  const cases: Array<[string, () => string]> = [
    ["a leading @", () => `@${REL}`],
    ["a leading @ on the absolute path", () => `@${path.join(repo, REL)}`],
  ];

  it.each(cases)(
    "%s: the write tool creates another file and the diff finds no entry for it",
    async (_label, spelling) => {
      const written = await writtenByWriteTool(spelling());
      expect(written, "the write tool resolved the spelling").toBeDefined();
      expect(path.relative(repo, written!).replace(/\\/g, "/")).not.toBe(REL);
      await makeManager().showCheckpointDiff("c1", spelling());
      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        `No changes for ${spelling()}`,
      );
      expect(diff.openSingleFileDiff).not.toHaveBeenCalled();
    },
  );

  it("no-break spaces: the write tool creates the name as written and the diff shows that entry", async () => {
    const spelling = REL.replaceAll(" ", NBSP);
    const written = await writtenByWriteTool(spelling);
    expect(path.relative(repo, written!)).toBe(path.normalize(spelling));
    const dir = path.join(repo, path.dirname(spelling));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(repo, spelling), "created\n");
    try {
      diff.listCheckpointDiff.mockReturnValue([entry(REL), entry(spelling), entry("other.txt")]);
      expect(await shownFor(spelling)).toEqual([spelling]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CheckpointManager.showCheckpointDiff — names the edit tool opens through another spelling", () => {
  it("no-break spaces with only the ASCII file present: the edit tool opens it and the diff shows it", async () => {
    const spelling = REL.replaceAll(" ", NBSP);
    const opened = await openedByEditTool(spelling);
    expect(opened, "the edit tool opened a file").toBeDefined();
    expect(path.relative(repo, opened!).replace(/\\/g, "/")).toBe(REL);
    expect(await shownFor(spelling)).toEqual([REL]);
  });
});
