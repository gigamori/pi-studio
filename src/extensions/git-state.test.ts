import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { RepoGitState } from "./git-state.ts";

const { collectGitState, formatGitStateForPrompt } = await import("./git-state.ts");

vi.setConfig({ testTimeout: 30_000 });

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-git-state-"));
  repos.push(dir);
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "t@t"]);
  git(dir, ["config", "user.name", "t"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  return dir;
}

function makeNonRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-git-state-nonrepo-"));
  repos.push(dir);
  return dir;
}

function commit(dir: string, message: string): void {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", message]);
}

const posix = (p: string) => p.replace(/\\/g, "/");

describe("collectGitState", () => {
  it("reports a clean repo as not dirty with no entries", async () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    commit(dir, "init");

    const states = await collectGitState([dir]);
    expect(states).toHaveLength(1);
    const state = states[0]!;
    expect(posix(state.root)).toBe(posix(dir));
    expect(state.isRepo).toBe(true);
    expect(state.failed).toBe(false);
    expect(state.dirty).toBe(false);
    expect(state.entries).toEqual([]);
    expect(state.truncated).toBe(0);
  });

  it("reports a dirty repo with the changed path in entries", async () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    commit(dir, "init");
    fs.writeFileSync(path.join(dir, "a.txt"), "changed\n");

    const states = await collectGitState([dir]);
    expect(states).toHaveLength(1);
    const state = states[0]!;
    expect(state.isRepo).toBe(true);
    expect(state.failed).toBe(false);
    expect(state.dirty).toBe(true);
    expect(state.entries).toEqual([" M a.txt"]);
    expect(state.truncated).toBe(0);
  });

  it("lists a new untracked nested file individually (--untracked-files=all)", async () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    commit(dir, "init");
    fs.mkdirSync(path.join(dir, "newdir", "nested"), { recursive: true });
    fs.writeFileSync(path.join(dir, "newdir", "nested", "f.txt"), "hi\n");

    const states = await collectGitState([dir]);
    const state = states[0]!;
    expect(state.dirty).toBe(true);
    expect(state.entries).toContain("?? newdir/nested/f.txt");
    expect(state.entries).not.toContain("?? newdir/");
  });

  it("reports a non-git directory as isRepo:false without treating it as a failure", async () => {
    const dir = makeNonRepo();

    const states = await collectGitState([dir]);
    expect(states).toHaveLength(1);
    const state = states[0]!;
    expect(state.root).toBe(dir);
    expect(state.isRepo).toBe(false);
    expect(state.dirty).toBe(false);
    expect(state.failed).toBe(false);
    expect(state.entries).toEqual([]);
    expect(state.truncated).toBe(0);
  });

  it("dedupes two roots that resolve to the same repo toplevel", async () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    commit(dir, "init");
    fs.mkdirSync(path.join(dir, "sub"));
    fs.writeFileSync(path.join(dir, "a.txt"), "changed\n");

    const states = await collectGitState([dir, path.join(dir, "sub")]);

    expect(states).toHaveLength(1);
    const state = states[0]!;
    expect(posix(state.root)).toBe(posix(dir));
    expect(state.dirty).toBe(true);
    expect(state.entries).toEqual([" M a.txt"]);
  });

  it("truncates entries at maxEntries and reports the truncated count", async () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "base.txt"), "base\n");
    commit(dir, "init");
    for (let i = 0; i < 5; i++) {
      fs.writeFileSync(path.join(dir, `untracked-${i}.txt`), `${i}\n`);
    }

    const states = await collectGitState([dir], { maxEntries: 3 });
    expect(states).toHaveLength(1);
    const state = states[0]!;
    expect(state.dirty).toBe(true);
    expect(state.entries).toHaveLength(3);
    expect(state.truncated).toBe(2);
  });

  it("reports failed:true and dirty:true when the git call cannot complete", async () => {
    const missing = path.join(os.tmpdir(), `pi-git-state-missing-${process.pid}-${Date.now()}`);

    const states = await collectGitState([missing]);
    expect(states).toHaveLength(1);
    const state = states[0]!;
    expect(state.root).toBe(missing);
    expect(state.isRepo).toBe(true);
    expect(state.dirty).toBe(true);
    expect(state.failed).toBe(true);
    expect(state.entries).toEqual([]);
    expect(state.truncated).toBe(0);
  });

  it("parses a staged rename as a single entry without desyncing later records", async () => {
    const dir = makeRepo();
    fs.writeFileSync(
      path.join(dir, "a1.txt"),
      "line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\n",
    );
    commit(dir, "init");
    git(dir, ["mv", "a1.txt", "a2.txt"]);
    fs.mkdirSync(path.join(dir, "newdir", "nested"), { recursive: true });
    fs.writeFileSync(path.join(dir, "newdir", "nested", "f.txt"), "hi\n");

    const states = await collectGitState([dir]);
    const state = states[0]!;
    expect(state.dirty).toBe(true);
    expect(state.failed).toBe(false);
    expect(state.entries).toHaveLength(2);
    expect(state.entries).toContain("R  a2.txt");
    expect(state.entries).not.toContain("a1.txt");
    expect(state.entries).toContain("?? newdir/nested/f.txt");
  });

  it("leaves the index alone when only a tracked file's timestamps changed", async () => {
    const dir = makeRepo();
    const file = path.join(dir, "a.txt");
    fs.writeFileSync(file, "a\n");
    commit(dir, "init");
    const index = path.join(dir, ".git", "index");

    fs.utimesSync(file, new Date("2002-01-01T00:00:00Z"), new Date("2002-01-01T00:00:00Z"));
    const before = fs.readFileSync(index);
    const states = await collectGitState([dir]);
    expect(states[0]!.dirty).toBe(false);
    expect(
      fs.readFileSync(index).equals(before),
      "the probe must not refresh the index of a checkout it only reads",
    ).toBe(true);

    fs.utimesSync(file, new Date("2003-01-01T00:00:00Z"), new Date("2003-01-01T00:00:00Z"));
    const control = fs.readFileSync(index);
    git(dir, ["status", "--porcelain"]);
    expect(
      fs.readFileSync(index).equals(control),
      "a plain git status after the same kind of change does rewrite the index, so the check above can fail",
    ).toBe(false);
  });
});

describe("formatGitStateForPrompt", () => {
  it("renders a mix of clean / dirty / non-repo / failed states", () => {
    const states: RepoGitState[] = [
      { root: "/repo/clean", isRepo: true, dirty: false, failed: false, entries: [], truncated: 0 },
      {
        root: "/repo/dirty",
        isRepo: true,
        dirty: true,
        failed: false,
        entries: [" M a.txt", "?? new.txt"],
        truncated: 3,
      },
      { root: "/plain/dir", isRepo: false, dirty: false, failed: false, entries: [], truncated: 0 },
      { root: "/repo/broken", isRepo: true, dirty: true, failed: true, entries: [], truncated: 0 },
    ];

    const text = formatGitStateForPrompt(states);

    expect(text).toContain("/repo/clean");
    expect(text).toContain("clean");
    expect(text).toContain("/repo/dirty");
    expect(text).toContain(" M a.txt");
    expect(text).toContain("?? new.txt");
    expect(text).toContain("...and 3 more");
    expect(text).toContain("/plain/dir");
    expect(text).toContain("not a git repository");
    expect(text).toContain("/repo/broken");
    expect(text).toContain("state unknown");
    expect(text).toContain("treat as dirty");
  });

  it("returns a graceful message for an empty state list", () => {
    expect(formatGitStateForPrompt([])).toBe("Git state: (no workspace roots)");
  });
});
