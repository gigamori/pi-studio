import * as nodePath from "node:path";
import { describe, expect, it } from "vitest";
import { comparablePath, type BindingState, type WorktreeFsIo } from "./worktree-binding-core.ts";
import { createWorkTreeListCache, guardFileToolPath } from "./worktree-binding-guard.ts";

const NBSP = "\u00a0";
const ROOT = nodePath.resolve("/virtual-guard-root");
const at = (...names: string[]) => nodePath.join(ROOT, ...names);

interface FakeTree {
  dirs: string[];
  files?: string[];
}

function fakeIo(tree: FakeTree) {
  const dirs = new Set(tree.dirs.map(comparablePath));
  const files = new Set((tree.files ?? []).map(comparablePath));
  const absent = (path: string) =>
    Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" as const });
  const stat = (path: string) => {
    const key = comparablePath(path);
    if (dirs.has(key)) {
      return { isDirectory: () => true, isFile: () => false, mtimeMs: 0 };
    }
    if (files.has(key)) {
      return { isDirectory: () => false, isFile: () => true, mtimeMs: 0 };
    }
    throw absent(path);
  };
  const lstatCalls: string[] = [];
  const io: WorktreeFsIo = {
    realpath: (path) => {
      stat(path);
      return path;
    },
    stat,
    lstat: (path) => {
      lstatCalls.push(path);
      return stat(path);
    },
    readFile: (path) => {
      throw absent(path);
    },
    readdir: (path) => {
      throw absent(path);
    },
  };
  return { io, lstatCalls };
}

type Stopped = Extract<BindingState, { kind: "stopped" }>;

function stoppedAt(root: string): Stopped {
  return {
    kind: "stopped",
    root: at("work", "gone"),
    commonDir: nodePath.join(root, ".git"),
    cause: "root-missing",
  };
}

const repo = at("work", "main");
const mainRepo = stoppedAt(repo);
const asciiRepo = stoppedAt(at("work", "my repo"));
const spacedRepo = stoppedAt(at("work", `lone${NBSP}repo`));

const tree: FakeTree = {
  dirs: [
    ROOT,
    at("work"),
    repo,
    nodePath.join(repo, ".git"),
    at("work", "main", "sub"),
    at("work", "plain"),
    at("work", "my repo"),
    at("work", "my repo", ".git"),
    at("work", `lone${NBSP}repo`),
    at("work", `lone${NBSP}repo`, ".git"),
    at("work", "lone repo"),
  ],
  files: [
    at("work", "main", "a.txt"),
    at("work", "plain", "b.txt"),
    at("work", "my repo", "x.txt"),
    at("work", "lone repo", "f.txt"),
  ],
};

function verdict(
  toolName: string,
  rawPath: string,
  cwd: string,
  io: WorktreeFsIo,
  state: Stopped = mainRepo,
) {
  return guardFileToolPath({
    toolName,
    rawPath,
    state,
    cwd,
    io,
    cache: createWorkTreeListCache(),
    audience: "main",
  }).action;
}

describe("a stopped binding judges the path the tool opens or creates", () => {
  it("blocks a read of a path inside the stopped worktree's repository and passes one outside it", () => {
    const { io } = fakeIo(tree);
    expect(verdict("read", "main/a.txt", at("work"), io)).toBe("block");
    expect(verdict("read", "plain/b.txt", at("work"), io)).toBe("pass");
  });

  it("probes through the injected io, not the real file system", () => {
    const { io, lstatCalls } = fakeIo(tree);
    verdict("read", `my${NBSP}repo/x.txt`, at("work"), io, asciiRepo);
    expect(lstatCalls.length).toBeGreaterThan(0);
    expect(lstatCalls.every((call) => comparablePath(call).startsWith(comparablePath(ROOT)))).toBe(
      true,
    );
  });

  it.each(["read", "edit", "ls", "grep", "find"])(
    "%s opens the ASCII-spelled entry when only that one exists, so it is judged there",
    (toolName) => {
      const { io } = fakeIo(tree);
      expect(verdict(toolName, `my${NBSP}repo/x.txt`, at("work"), io, asciiRepo)).toBe("block");
    },
  );

  it("passes a read whose Unicode-space spelling opens an entry outside the stopped repository", () => {
    const { io } = fakeIo(tree);
    expect(verdict("read", `lone${NBSP}repo/f.txt`, at("work"), io, spacedRepo)).toBe("pass");
  });

  it("judges write by the path as written, whatever ASCII spelling exists", () => {
    const { io } = fakeIo(tree);
    expect(verdict("write", `my${NBSP}repo/x.txt`, at("work"), io, asciiRepo)).toBe("pass");
    expect(verdict("write", `lone${NBSP}repo/f.txt`, at("work"), io, spacedRepo)).toBe("block");
    expect(verdict("write", "main/new.txt", at("work"), io)).toBe("block");
  });

  it("keeps a leading @ as part of the name: it is a name under the working directory", () => {
    const { io } = fakeIo(tree);
    expect(verdict("read", "@main/a.txt", at("work"), io)).toBe("pass");
    expect(verdict("write", "@main/a.txt", at("work"), io)).toBe("pass");
    expect(verdict("read", "@../out.txt", repo, io)).toBe("block");
    expect(verdict("write", "@../out.txt", repo, io)).toBe("block");
  });

  it("judges a relative path from the working directory inside and outside the repository", () => {
    const { io } = fakeIo(tree);
    expect(verdict("read", "a.txt", repo, io)).toBe("block");
    expect(verdict("read", "b.txt", at("work", "plain"), io)).toBe("pass");
    expect(verdict("write", "sub/new.txt", repo, io)).toBe("block");
  });

  it("judges the path as written when the io does not model lstat", () => {
    const { io } = fakeIo(tree);
    const withoutLstat: WorktreeFsIo = {
      realpath: io.realpath,
      stat: io.stat,
      readFile: io.readFile,
      readdir: io.readdir,
    };
    expect(verdict("read", "main/a.txt", at("work"), withoutLstat)).toBe("block");
    expect(verdict("read", `my${NBSP}repo/x.txt`, at("work"), withoutLstat, asciiRepo)).toBe(
      "pass",
    );
  });
});
