import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listBindCandidates, type BindCandidate } from "./worktree-binding-candidates.ts";
import { isSamePath } from "./worktree-binding-core.ts";
import { createWorkTreeListCache } from "./worktree-binding-guard.ts";
import { addWorktree, initRepo, removeTree } from "./worktree-binding-test-support.ts";

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-candidates-")));
});

afterEach(async () => {
  await removeTree(root);
});

function entryFor(list: BindCandidate[], dir: string): BindCandidate | undefined {
  const real = realpathSync.native(dir);
  return list.find((candidate) => isSamePath(candidate.root, real));
}

describe("the worktrees offered for binding a chat", () => {
  it("lists the worktrees of the repository R is in that lie under R, and none outside R", () => {
    const r = join(root, "r");
    initRepo(r);
    const inside = addWorktree(r, join(r, "wt", "b"), "b");
    const outside = addWorktree(r, join(root, "outside"), "outside");

    const list = listBindCandidates(r, createWorkTreeListCache());

    expect(entryFor(list, r)).toBeDefined();
    expect(entryFor(list, inside)).toBeDefined();
    expect(entryFor(list, outside)).toBeUndefined();
    expect(list).toHaveLength(2);
    expect(entryFor(list, r)).toMatchObject({ ownRepo: true, mainCheckout: true });
    expect(entryFor(list, inside)).toMatchObject({
      ownRepo: true,
      mainCheckout: false,
      branch: "b",
    });
  });

  it("lists a repository directly under R with its worktrees, and does not call it R's own", () => {
    const r = join(root, "r");
    initRepo(r);
    const n = join(r, "n");
    initRepo(n);
    const bn = addWorktree(n, join(r, "wt-n", "bn"), "bn");

    const list = listBindCandidates(r, createWorkTreeListCache());

    expect(list).toHaveLength(3);
    expect(isSamePath(list[0]!.root, realpathSync.native(r))).toBe(true);
    expect(entryFor(list, r)).toMatchObject({ ownRepo: true });
    expect(entryFor(list, n)).toMatchObject({ ownRepo: false, mainCheckout: true });
    expect(entryFor(list, bn)).toMatchObject({ ownRepo: false, mainCheckout: false, branch: "bn" });
  });

  it("leaves out a worktree whose directory is gone although the repository still records it", async () => {
    const r = join(root, "r");
    initRepo(r);
    const gone = addWorktree(r, join(r, "wt", "b2"), "b2");
    await removeTree(gone);
    expect(existsSync(join(r, ".git", "worktrees", "b2"))).toBe(true);

    const list = listBindCandidates(r, createWorkTreeListCache());

    expect(list).toHaveLength(1);
    expect(entryFor(list, r)).toBeDefined();
  });

  it("starts from the repositories directly under R when R is not a repository, and not from deeper ones", () => {
    const plain = join(root, "plain");
    mkdirSync(plain, { recursive: true });
    const n = join(plain, "n");
    initRepo(n);
    const bn = addWorktree(n, join(plain, "wt-n", "bn"), "bn");
    const deep = join(plain, "deep", "x");
    initRepo(deep);

    const list = listBindCandidates(plain, createWorkTreeListCache());

    expect(list).toHaveLength(2);
    expect(entryFor(list, n)).toMatchObject({ ownRepo: false, mainCheckout: true });
    expect(entryFor(list, bn)).toMatchObject({ ownRepo: false, branch: "bn" });
    expect(entryFor(list, deep)).toBeUndefined();
  });
});
