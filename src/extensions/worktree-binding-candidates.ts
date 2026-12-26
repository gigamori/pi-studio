import * as nodePath from "node:path";
import {
  defaultWorktreeFsIo,
  findWorkTree,
  isPathWithin,
  isSamePath,
  readBranch,
  readWorkTreeRoot,
  type WorkTree,
  type WorktreeFsIo,
} from "./worktree-binding-core.ts";
import { listWorkTreeRoots, type WorkTreeListCache } from "./worktree-binding-guard.ts";

// Leaf module: no `vscode` import and no process is started. The worktrees the command palette
// offers for a session whose working directory is R.

export interface BindCandidate {
  /** The worktree root, as the realpath spells it. */
  root: string;
  /** K: the common git dir of the repository the worktree belongs to. */
  commonDir: string;
  /** The branch checked out there; `undefined` for an unreadable HEAD. */
  branch: string | undefined;
  /** The worktree belongs to the repository R itself is in. */
  ownRepo: boolean;
  /** The worktree is the main checkout of its repository. */
  mainCheckout: boolean;
}

interface Origin {
  commonDir: string;
  ownRepo: boolean;
}

function readRoot(dir: string, io: WorktreeFsIo): WorkTree | undefined {
  try {
    return readWorkTreeRoot(dir, io);
  } catch {
    return undefined;
  }
}

/**
 * The worktrees under R that can be bound, from the repository R is in and the repositories whose
 * root or linked worktree sits directly in R. For each repository, the worktrees its `K/worktrees`
 * records that still exist as the root of a worktree of that repository and lie under R (a
 * repository nested deeper is chosen by browsing). The repository R is in comes first; inside a
 * repository the main checkout comes first, then the roots in path order.
 */
export function listBindCandidates(
  cwd: string,
  cache: WorkTreeListCache,
  io: WorktreeFsIo = defaultWorktreeFsIo,
): BindCandidate[] {
  let realR: string;
  try {
    realR = io.realpath(cwd);
  } catch {
    return [];
  }
  const origins: Origin[] = [];
  const addOrigin = (commonDir: string, ownRepo: boolean): void => {
    const known = origins.find((origin) => isSamePath(origin.commonDir, commonDir));
    if (known) known.ownRepo = known.ownRepo || ownRepo;
    else origins.push({ commonDir, ownRepo });
  };
  const own = findWorkTree(realR, io);
  if (own.kind === "tree" || own.kind === "repo-internal") addOrigin(own.tree.commonDir, true);
  let names: string[] = [];
  try {
    names = io.readdir(realR).sort();
  } catch {
    // R cannot be listed: only R's own repository is a starting point.
  }
  for (const name of names) {
    if (name === ".git") continue;
    const dir = nodePath.join(realR, name);
    try {
      if (!io.stat(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const tree = readRoot(dir, io);
    if (tree) addOrigin(tree.commonDir, false);
  }

  const groups: BindCandidate[][] = [];
  const seen: string[] = [];
  for (const origin of origins) {
    const group: BindCandidate[] = [];
    for (const root of listWorkTreeRoots(origin.commonDir, cache, io)) {
      let real: string;
      try {
        real = io.realpath(root);
        if (!io.stat(real).isDirectory()) continue;
      } catch {
        continue;
      }
      if (!isPathWithin(real, realR)) continue;
      const tree = readRoot(real, io);
      if (!tree || !isSamePath(tree.commonDir, origin.commonDir)) continue;
      if (seen.some((known) => isSamePath(known, real))) continue;
      seen.push(real);
      group.push({
        root: real,
        commonDir: tree.commonDir,
        branch: readBranch(tree.gitDir, io),
        ownRepo: origin.ownRepo,
        mainCheckout:
          nodePath.basename(origin.commonDir).toLowerCase() === ".git" &&
          isSamePath(nodePath.dirname(origin.commonDir), real),
      });
    }
    group.sort(
      (a, b) =>
        Number(b.mainCheckout) - Number(a.mainCheckout) ||
        (a.root < b.root ? -1 : a.root > b.root ? 1 : 0),
    );
    groups.push(group);
  }
  const ownGroups = groups.filter((_, index) => origins[index]!.ownRepo);
  const otherGroups = groups.filter((_, index) => !origins[index]!.ownRepo);
  return [...ownGroups, ...otherGroups].flat();
}
