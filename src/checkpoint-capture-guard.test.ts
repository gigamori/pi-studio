import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  analyzeSkippedPaths,
  captureExpectedPaths,
  SkipWarningDeduper,
} from "./checkpoint-capture-guard.ts";

vi.setConfig({ testTimeout: 30_000 });

const repos: string[] = [];

afterEach(() => {
  for (const dir of repos.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", args, {
    cwd,
    env: env ?? process.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function makeRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-cp-guard-"));
  repos.push(dir);
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "t@t"]);
  git(dir, ["config", "user.name", "t"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  return dir;
}

function commit(dir: string, message: string): void {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", message]);
}

function capture(dir: string): { snapshot: ReturnType<typeof captureExpectedPaths>; tree: string } {
  const snapshot = captureExpectedPaths(dir);
  const tmpIndex = path.join(os.tmpdir(), `pi-cp-guard-index-${process.pid}-${Date.now()}`);
  const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
  try {
    try {
      git(dir, ["read-tree", "HEAD"], env);
    } catch {}
    try {
      git(dir, ["add", "-A", "--ignore-errors"], env);
    } catch {}
    return { snapshot, tree: git(dir, ["write-tree"], env) };
  } finally {
    try {
      fs.rmSync(tmpIndex, { force: true });
    } catch {}
  }
}

describe("analyzeSkippedPaths", () => {
  it("reports no skip for an ordinary set of changes (regression: normal flow)", () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    commit(dir, "init");
    fs.writeFileSync(path.join(dir, "a.txt"), "a-modified\n");
    fs.writeFileSync(path.join(dir, "new.txt"), "new\n");

    const { snapshot, tree } = capture(dir);
    const result = analyzeSkippedPaths(snapshot, tree);

    expect(result.skipped).toEqual([]);
    expect(result.hasValidSkip).toBe(false);
  });

  it("does NOT flag a new untracked DIRECTORY as a skip (regression: F1 false warning)", () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    commit(dir, "init");
    fs.mkdirSync(path.join(dir, "newdir", "sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "newdir", "f.txt"), "f\n");
    fs.writeFileSync(path.join(dir, "newdir", "sub", "g.txt"), "g\n");

    const { snapshot, tree } = capture(dir);
    const result = analyzeSkippedPaths(snapshot, tree);

    expect(result.skipped).toEqual([]);
    expect(result.hasValidSkip).toBe(false);
    const treePaths = git(dir, ["ls-tree", "-r", "--name-only", tree]).split("\n");
    expect(treePaths).toContain("newdir/f.txt");
    expect(treePaths).toContain("newdir/sub/g.txt");
  });

  it("respects .gitignore when expanding untracked files", () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    fs.writeFileSync(path.join(dir, ".gitignore"), "ignored/\n");
    commit(dir, "init");
    fs.mkdirSync(path.join(dir, "ignored"), { recursive: true });
    fs.writeFileSync(path.join(dir, "ignored", "junk.txt"), "junk\n");
    fs.writeFileSync(path.join(dir, "tracked-new.txt"), "new\n");

    const { snapshot, tree } = capture(dir);
    const result = analyzeSkippedPaths(snapshot, tree);

    expect(result.skipped).toEqual([]);
    expect(snapshot.expected).toContain("tracked-new.txt");
    expect(snapshot.expected.some((p) => p.startsWith("ignored/"))).toBe(false);
  });

  it("does NOT flag a worktree deletion as a skip", () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "keep.txt"), "keep\n");
    fs.writeFileSync(path.join(dir, "del.txt"), "del\n");
    commit(dir, "init");
    fs.rmSync(path.join(dir, "del.txt"));

    const { snapshot, tree } = capture(dir);
    const result = analyzeSkippedPaths(snapshot, tree);

    expect(result.skipped).toEqual([]);
    expect(result.hasValidSkip).toBe(false);
  });

  it("does NOT flag the vanished old side of a rename as a skip", () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "content\n");
    commit(dir, "init");
    git(dir, ["mv", "a.txt", "b.txt"]);

    const { snapshot, tree } = capture(dir);
    const result = analyzeSkippedPaths(snapshot, tree);

    expect(result.skipped).toEqual([]);
    expect(result.hasValidSkip).toBe(false);
  });

  it("flags a representable path missing from the tree as a valid (unsafe) skip", () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "base.txt"), "base\n");
    commit(dir, "init");
    fs.writeFileSync(path.join(dir, "keep.txt"), "keep\n");

    const snapshot = captureExpectedPaths(dir);
    const tmpIndex = path.join(os.tmpdir(), `pi-cp-guard-omit-${process.pid}-${Date.now()}`);
    const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
    git(dir, ["read-tree", "HEAD"], env);
    const tree = git(dir, ["write-tree"], env);
    fs.rmSync(tmpIndex, { force: true });

    const result = analyzeSkippedPaths(snapshot, tree);

    expect(result.skipped).toEqual(["keep.txt"]);
    expect(result.hasValidSkip).toBe(true);
  });

  it.runIf(process.platform === "win32")(
    "captures a partial tree and reports an invalid-name skip (nul)",
    () => {
      const dir = makeRepo();
      fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
      commit(dir, "init");
      fs.writeFileSync(path.join(dir, "a.txt"), "changed\n");
      fs.writeFileSync(path.join(dir, "good.txt"), "good\n");
      const nulExt = "\\\\?\\" + path.join(dir, "nul");
      fs.writeFileSync(nulExt, "x");
      try {
        const { snapshot, tree } = capture(dir);
        const treePaths = git(dir, ["ls-tree", "-r", "--name-only", tree]).split("\n");
        expect(treePaths).toContain("a.txt");
        expect(treePaths).toContain("good.txt");
        expect(treePaths).not.toContain("nul");

        const result = analyzeSkippedPaths(snapshot, tree);
        expect(result.skipped).toEqual(["nul"]);
        expect(result.hasValidSkip).toBe(false);
      } finally {
        try {
          fs.rmSync(nulExt, { force: true });
        } catch {}
      }
    },
  );

  it.runIf(process.platform === "win32")(
    "still reports only nul when a new untracked directory is also present (F1 + nul)",
    () => {
      const dir = makeRepo();
      fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
      commit(dir, "init");
      fs.mkdirSync(path.join(dir, "newdir"), { recursive: true });
      fs.writeFileSync(path.join(dir, "newdir", "f.txt"), "f\n");
      const nulExt = "\\\\?\\" + path.join(dir, "nul");
      fs.writeFileSync(nulExt, "x");
      try {
        const { snapshot, tree } = capture(dir);
        const result = analyzeSkippedPaths(snapshot, tree);
        expect(result.skipped).toEqual(["nul"]);
        expect(result.hasValidSkip).toBe(false);
      } finally {
        try {
          fs.rmSync(nulExt, { force: true });
        } catch {}
      }
    },
  );
});

describe("SkipWarningDeduper", () => {
  it("warns once per identical skipped set, regardless of order", () => {
    const d = new SkipWarningDeduper();
    expect(d.shouldWarn(["nul"])).toBe(true);
    expect(d.shouldWarn(["nul"])).toBe(false);
    expect(d.shouldWarn(["con", "aux"])).toBe(true);
    expect(d.shouldWarn(["aux", "con"])).toBe(false);
    expect(d.shouldWarn(["nul", "con"])).toBe(true);
  });
});

describe("captureExpectedPaths with a repository top the caller has read", () => {
  it("gives the same snapshot as the lookup when the top is the one git reports", () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    commit(dir, "init");
    fs.writeFileSync(path.join(dir, "new.txt"), "new\n");
    const top = git(dir, ["rev-parse", "--show-toplevel"]);

    const given = captureExpectedPaths(dir, [], top);

    expect(given).toEqual(captureExpectedPaths(dir));
    expect(given.repoTop).toBe(top);
    expect(given.expected).toEqual(["new.txt"]);
  });

  it("takes the given top as it is and does not look one up", () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    commit(dir, "init");
    const other = makeRepo();
    fs.writeFileSync(path.join(other, "other.txt"), "other\n");

    const given = captureExpectedPaths(dir, [], other);

    expect(given.repoTop).toBe(other);
    expect(given.expected).toEqual(["other.txt"]);
  });
});
