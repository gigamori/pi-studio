import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { gitTemplate } from "../git-template-test-support.ts";

const { CHECKOUT_PRESERVING_GIT_SUBCOMMANDS } = await import("./shell-review.ts");

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function tryGit(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args).trim();
  } catch {
    return null;
  }
}

interface Fixture {
  repo: string;
  out: string;
  remote: string;
}

const dirs: string[] = [];

function buildFixture(base: string): void {
  const repo = path.join(base, "repo");
  const out = path.join(base, "out");
  const remote = path.join(base, "remote.git");
  fs.mkdirSync(repo);
  fs.mkdirSync(out);
  git(base, ["init", "-q", "--bare", "-b", "main", remote]);
  git(repo, ["init", "-q", "-b", "main"]);
  for (const [key, value] of [
    ["user.email", "t@t"],
    ["user.name", "t"],
    ["core.autocrlf", "false"],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
  ]) {
    git(repo, ["config", key!, value!]);
  }
  fs.mkdirSync(path.join(repo, "sub"));
  fs.writeFileSync(path.join(repo, "a.txt"), "alpha\n");
  fs.writeFileSync(path.join(repo, "sub", "b.txt"), "beta 1\n");
  fs.writeFileSync(path.join(repo, ".gitignore"), "*.log\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-qm", "first"]);
  git(repo, ["branch", "other"]);
  fs.writeFileSync(path.join(repo, "sub", "b.txt"), "beta 2\n");
  git(repo, ["commit", "-qam", "second"]);
  git(repo, ["remote", "add", "origin", remote]);
  fs.writeFileSync(path.join(repo, "a.txt"), "alpha changed\n");
  fs.writeFileSync(path.join(repo, "untracked.txt"), "untracked\n");
}

const template = gitTemplate(buildFixture, { prefix: "git-preserving-template-" });

function makeFixture(): Fixture {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "git-preserving-")));
  dirs.push(base);
  template.copyTo(base);
  const repo = path.join(base, "repo");
  const out = path.join(base, "out");
  const remote = path.join(base, "remote.git");
  git(repo, ["remote", "set-url", "origin", remote]);
  return { repo, out, remote };
}

interface CheckoutState {
  files: Record<string, string>;
  index: string;
  head: { ref: string | null; commit: string | null };
}

function workTreeFiles(repo: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (dir === repo && entry.name === ".git") continue;
      if (entry.isDirectory()) walk(full);
      else {
        const rel = path.relative(repo, full).replace(/\\/g, "/");
        files[rel] = createHash("sha256").update(fs.readFileSync(full)).digest("hex");
      }
    }
  };
  walk(repo);
  return files;
}

const lastState = new Map<string, CheckoutState>();

function checkoutState(repo: string): CheckoutState {
  lastState.delete(repo);
  const state: CheckoutState = {
    files: workTreeFiles(repo),
    index: git(repo, ["ls-files", "-s"]),
    head: {
      ref: tryGit(repo, ["symbolic-ref", "-q", "HEAD"]),
      commit: tryGit(repo, ["rev-parse", "HEAD"]),
    },
  };
  lastState.set(repo, state);
  return state;
}

function stateBeforeCommand(repo: string): CheckoutState {
  const state = lastState.get(repo) ?? checkoutState(repo);
  lastState.delete(repo);
  return state;
}

const REPRESENTATIVE_CALLS: Record<string, (f: Fixture) => string[]> = {
  status: () => ["status"],
  diff: () => ["diff"],
  log: () => ["log", "--oneline"],
  show: () => ["show", "HEAD"],
  blame: () => ["blame", "a.txt"],
  grep: () => ["grep", "-n", "alpha"],
  "ls-files": () => ["ls-files"],
  "ls-tree": () => ["ls-tree", "-r", "HEAD"],
  "cat-file": () => ["cat-file", "-p", "HEAD"],
  "rev-parse": () => ["rev-parse", "HEAD"],
  "rev-list": () => ["rev-list", "HEAD"],
  describe: () => ["describe", "--always"],
  shortlog: () => ["shortlog", "-s", "HEAD"],
  "for-each-ref": () => ["for-each-ref"],
  "show-ref": () => ["show-ref"],
  "merge-base": () => ["merge-base", "HEAD", "other"],
  "name-rev": () => ["name-rev", "HEAD"],
  "count-objects": () => ["count-objects", "-v"],
  fsck: () => ["fsck"],
  version: () => ["version"],
  help: () => ["help", "-a"],
  "check-ignore": () => ["check-ignore", "-v", "x.log"],
  "check-attr": () => ["check-attr", "-a", "a.txt"],
  "diff-tree": () => ["diff-tree", "-r", "HEAD"],
  fetch: () => ["fetch", "-q", "origin"],
  push: () => ["push", "-q", "origin", "main"],
  branch: () => ["branch", "feature"],
  tag: () => ["tag", "v1"],
  remote: (f) => ["remote", "add", "mirror", f.remote],
  config: () => ["config", "pi.check", "value"],
  worktree: (f) => ["worktree", "add", "-q", "-b", "side", path.join(f.out, "side")],
  gc: () => ["gc", "--quiet"],
  prune: () => ["prune"],
  "update-ref": () => ["update-ref", "refs/heads/moved", "HEAD"],
  notes: () => ["notes", "add", "-m", "note", "HEAD"],
  reflog: () => ["reflog"],
  clone: (f) => ["clone", "-q", f.repo, path.join(f.out, "clone")],
  init: (f) => ["init", "-q", path.join(f.out, "init")],
  archive: (f) => ["archive", "-o", path.join(f.out, "a.tar"), "HEAD"],
  bundle: (f) => ["bundle", "create", path.join(f.out, "b.bundle"), "HEAD"],
  "format-patch": (f) => ["format-patch", "-q", "-1", "-o", path.join(f.out, "patches")],
};

let fixture: Fixture;

beforeAll(() => {
  fixture = makeFixture();
});

afterAll(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  template.dispose();
});

describe("git subcommands that leave a checkout alone", () => {
  it("has a representative call for every listed subcommand and no other", () => {
    expect(Object.keys(REPRESENTATIVE_CALLS).sort()).toEqual(
      [...CHECKOUT_PRESERVING_GIT_SUBCOMMANDS].sort(),
    );
  });

  it.each(Object.keys(REPRESENTATIVE_CALLS))(
    "git %s leaves the work tree, the index and HEAD as they were",
    (subcommand) => {
      const args = REPRESENTATIVE_CALLS[subcommand]!(fixture);
      expect(args[0]).toBe(subcommand);
      const before = stateBeforeCommand(fixture.repo);
      git(fixture.repo, args);
      expect(checkoutState(fixture.repo)).toEqual(before);
    },
  );
});

describe("the same check catches subcommands that change a checkout", () => {
  it.each([
    ["add", ["add", "a.txt", "untracked.txt"], ["index"]],
    ["commit", ["commit", "-q", "--allow-empty", "-m", "third"], ["head"]],
    ["checkout", ["checkout", "-q", "other"], ["files", "head"]],
  ] as [string, string[], (keyof CheckoutState)[]][])(
    "sees git %s change the checkout",
    (_name, args, changed) => {
      const own = makeFixture();
      const before = checkoutState(own.repo);
      git(own.repo, args);
      const after = checkoutState(own.repo);
      expect(after).not.toEqual(before);
      for (const key of changed) expect(after[key], key).not.toEqual(before[key]);
    },
  );
});
