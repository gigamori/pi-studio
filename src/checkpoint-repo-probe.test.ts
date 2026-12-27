import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { classifyRepoProbe, runRepoProbe, type RepoProbeOutput } from "./checkpoint-repo-probe.ts";
import {
  addWorktree,
  git,
  removeTree,
  writeText,
} from "./extensions/worktree-binding-test-support.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const SHA256 = SHA + "0123456789abcdef01234567";

function out(status: number | null, stdout: string, code?: string): RepoProbeOutput {
  return { status, stdout, code };
}

function printed(...lines: string[]): string {
  return lines.map((l) => `${l}\n`).join("");
}

const READY = printed(".git", "/r", "/r/.git", SHA, "main");

describe("classifying the output of the merged rev-parse", () => {
  it("reads a successful run with five lines and a commit id as ready, with the facts", () => {
    expect(classifyRepoProbe(out(0, READY))).toEqual({
      kind: "ready",
      facts: { top: "/r", commonDir: "/r/.git", head: SHA, branch: "main" },
    });
  });

  it("accepts a 64-digit commit id", () => {
    const result = classifyRepoProbe(out(0, printed(".git", "/r", "/r/.git", SHA256, "main")));
    expect(result.kind).toBe("ready");
  });

  it("reads CRLF output like LF output", () => {
    expect(classifyRepoProbe(out(0, READY.replace(/\n/g, "\r\n")))).toEqual(
      classifyRepoProbe(out(0, READY)),
    );
  });

  it("trims each line", () => {
    const padded = printed(" .git ", " /r ", " /r/.git ", ` ${SHA} `, " main ");
    expect(classifyRepoProbe(out(0, padded))).toEqual(classifyRepoProbe(out(0, READY)));
  });

  it("keeps the branch name HEAD of a detached checkout", () => {
    const result = classifyRepoProbe(out(0, printed(".git", "/r", "/r/.git", SHA, "HEAD")));
    expect(result).toMatchObject({ kind: "ready", facts: { branch: "HEAD" } });
  });

  it("does not take a line 4 that is not a commit id for a HEAD commit", () => {
    expect(classifyRepoProbe(out(0, printed(".git", "/r", "/r/.git", "HEAD", "main"))).kind).toBe(
      "repoHeadUnknown",
    );
  });

  it("does not take an uppercase or short id for a commit id", () => {
    expect(
      classifyRepoProbe(out(0, printed(".git", "/r", "/r/.git", SHA.toUpperCase(), "main"))).kind,
    ).toBe("repoHeadUnknown");
    expect(
      classifyRepoProbe(out(0, printed(".git", "/r", "/r/.git", SHA.slice(0, 12), "main"))).kind,
    ).toBe("repoHeadUnknown");
  });

  it("does not take four or six lines for a ready run", () => {
    expect(classifyRepoProbe(out(0, printed(".git", "/r", "/r/.git", SHA))).kind).toBe(
      "repoHeadUnknown",
    );
    expect(classifyRepoProbe(out(0, printed(".git", "/r", "/r/.git", SHA, "main", "x"))).kind).toBe(
      "repoHeadUnknown",
    );
  });

  it("does not take a run with an empty line inside for a ready run", () => {
    expect(classifyRepoProbe(out(0, printed(".git", "", "/r/.git", SHA, "main"))).kind).toBe(
      "repoHeadUnknown",
    );
  });

  it("reads exit 128 with no output as not a repository", () => {
    expect(classifyRepoProbe(out(128, ""))).toEqual({ kind: "notRepo" });
    expect(classifyRepoProbe(out(128, " \r\n"))).toEqual({ kind: "notRepo" });
  });

  it("reads a repository that fails after printing as a repository with an unknown HEAD", () => {
    expect(classifyRepoProbe(out(128, printed(".git", "/r", "/r/.git", "HEAD"))).kind).toBe(
      "repoHeadUnknown",
    );
    expect(classifyRepoProbe(out(128, printed("."))).kind).toBe("repoHeadUnknown");
    expect(
      classifyRepoProbe(out(128, printed(".git", "/r", "/r/.git", "HEAD", "--abbrev-ref"))).kind,
    ).toBe("repoHeadUnknown");
  });

  it("gives no verdict for a run that did not exit", () => {
    expect(classifyRepoProbe(out(null, ""))).toEqual({ kind: "unknown" });
    expect(classifyRepoProbe(out(null, "", "ENOENT"))).toEqual({ kind: "unknown" });
    expect(classifyRepoProbe(out(null, "", "ETIMEDOUT"))).toEqual({ kind: "unknown" });
    expect(classifyRepoProbe(out(null, READY))).toEqual({ kind: "unknown" });
  });

  it("gives no verdict for an unexpected exit without output", () => {
    expect(classifyRepoProbe(out(1, ""))).toEqual({ kind: "unknown" });
    expect(classifyRepoProbe(out(0, ""))).toEqual({ kind: "unknown" });
  });
});

let root: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "checkpoint-repo-probe-")));
});

afterAll(async () => {
  await removeTree(root);
});

function newRepo(name: string, commit: boolean): string {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "core.autocrlf", "false");
  if (commit) {
    writeText(path.join(dir, "a.txt"), "a\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "first");
  }
  return dir;
}

function succeeds(cwd: string, ...args: string[]): boolean {
  try {
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

function printedBy(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
}

function oldPair(cwd: string): { isRepo: boolean; hasCommit: boolean } {
  const isRepo = succeeds(cwd, "rev-parse", "--git-dir");
  return { isRepo, hasCommit: isRepo && succeeds(cwd, "rev-parse", "--verify", "HEAD") };
}

interface Row {
  name: string;
  dir: () => string;
  kind: "ready" | "notRepo" | "repoHeadUnknown";
  env?: Record<string, string>;
}

const ROWS: Row[] = [
  {
    name: "a directory that is no repository",
    dir: () => {
      const dir = path.join(root, "plain");
      mkdirSync(dir, { recursive: true });
      return dir;
    },
    kind: "notRepo",
  },
  {
    name: "a repository without a commit",
    dir: () => newRepo("unborn", false),
    kind: "repoHeadUnknown",
  },
  {
    name: "a repository without a commit that holds a file named HEAD",
    dir: () => {
      const dir = newRepo("unborn-head-file", false);
      writeText(path.join(dir, "HEAD"), "x\n");
      return dir;
    },
    kind: "repoHeadUnknown",
  },
  { name: "a repository with a commit", dir: () => newRepo("normal", true), kind: "ready" },
  {
    name: "a subdirectory of a repository",
    dir: () => {
      const dir = newRepo("with-sub", true);
      const sub = path.join(dir, "sub");
      mkdirSync(sub, { recursive: true });
      return sub;
    },
    kind: "ready",
  },
  {
    name: "a linked work tree",
    dir: () => {
      const dir = newRepo("main-of-linked", true);
      return addWorktree(dir, path.join(root, "linked"), "lk");
    },
    kind: "ready",
  },
  {
    name: "a detached HEAD",
    dir: () => {
      const dir = newRepo("detached", true);
      git(dir, "checkout", "-q", "--detach");
      return dir;
    },
    kind: "ready",
  },
  {
    name: "a repository with a commit that holds a file named HEAD",
    dir: () => {
      const dir = newRepo("head-file", true);
      writeText(path.join(dir, "HEAD"), "x\n");
      return dir;
    },
    kind: "ready",
  },
  {
    name: "a tag named like the branch",
    dir: () => {
      const dir = newRepo("tag-like-branch", true);
      git(dir, "tag", "main");
      return dir;
    },
    kind: "ready",
  },
  {
    name: "a path with non-ASCII characters",
    dir: () => newRepo("日本語repo", true),
    kind: "ready",
  },
  {
    name: "the git directory itself",
    dir: () => path.join(newRepo("in-git-dir", true), ".git"),
    kind: "repoHeadUnknown",
  },
  {
    name: "a repository git refuses to open for its owner",
    dir: () => newRepo("dubious", true),
    kind: "notRepo",
    env: {
      GIT_TEST_ASSUME_DIFFERENT_OWNER: "1",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  },
];

describe("the merged rev-parse against real repositories", () => {
  for (const row of ROWS) {
    it(`gives the verdict of the separate checks for ${row.name}`, () => {
      const dir = row.dir();
      const saved: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(row.env ?? {})) {
        saved[k] = process.env[k];
        process.env[k] = v;
      }
      try {
        const old = oldPair(dir);
        const result = classifyRepoProbe(runRepoProbe(dir));

        expect(result.kind).toBe(row.kind);
        if (result.kind === "ready") {
          expect(old).toEqual({ isRepo: true, hasCommit: true });
          expect(result.facts).toEqual({
            top: printedBy(dir, "rev-parse", "--show-toplevel"),
            commonDir: printedBy(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"),
            head: printedBy(dir, "rev-parse", "HEAD"),
            branch: printedBy(dir, "rev-parse", "--abbrev-ref", "HEAD"),
          });
        } else if (result.kind === "notRepo") {
          expect(old.isRepo).toBe(false);
        } else {
          expect(old.isRepo).toBe(true);
        }
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    });
  }

  it("gives no verdict when the directory is missing", () => {
    const missing = path.join(root, "does-not-exist");
    const run = runRepoProbe(missing);

    expect(run.status).toBeNull();
    expect(classifyRepoProbe(run)).toEqual({ kind: "unknown" });
  });

  it("names the branch of a linked work tree and the common directory of the main one", () => {
    const main = newRepo("main-of-linked-2", true);
    const linked = addWorktree(main, path.join(root, "linked-2"), "feature");

    const result = classifyRepoProbe(runRepoProbe(linked));

    expect(result).toMatchObject({ kind: "ready", facts: { branch: "feature" } });
    if (result.kind === "ready") {
      expect(path.resolve(result.facts.commonDir)).toBe(path.resolve(main, ".git"));
      expect(path.resolve(result.facts.top)).toBe(path.resolve(linked));
    }
  });
});
