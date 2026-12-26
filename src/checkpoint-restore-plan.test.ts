import { describe, expect, it } from "vitest";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  LISTED_PATH_LIMIT,
  buildRestoreQuestion,
  computeChangedPaths,
  parseRawDiff,
  selectRestoredChanges,
  type ChangedPaths,
} from "./checkpoint-restore-plan.ts";

const SHA = "1".repeat(40);

function entry(oldMode: string, newMode: string, status: string, file: string): string {
  return `:${oldMode} ${newMode} ${SHA} ${SHA} ${status}\0${file}\0`;
}

function changes(parts: Partial<ChangedPaths> = {}): ChangedPaths {
  const base = { created: [], changed: [], deleted: [], atTop: true, ...parts };
  return { ...base, total: base.created.length + base.changed.length + base.deleted.length };
}

describe("parseRawDiff", () => {
  it("reads the modes, status letter and path of each entry", () => {
    const raw =
      entry("100644", "100644", "M", "a b.txt") + entry("000000", "100755", "A", "x/y.sh");

    expect(parseRawDiff(raw)).toEqual([
      { oldMode: "100644", newMode: "100644", status: "M", path: "a b.txt" },
      { oldMode: "000000", newMode: "100755", status: "A", path: "x/y.sh" },
    ]);
  });

  it("reads nothing from empty output", () => {
    expect(parseRawDiff("")).toEqual([]);
  });
});

describe("selectRestoredChanges", () => {
  const raw = parseRawDiff(
    entry("100644", "100644", "M", "m.txt") +
      entry("100644", "100644", "T", "t.txt") +
      entry("000000", "100644", "A", "c.txt") +
      entry("100644", "000000", "D", "outside.txt") +
      entry("100644", "000000", "D", "sub/inside.txt") +
      entry("100644", "000000", "D", "tracked.txt") +
      entry("160000", "160000", "M", "inner") +
      entry("000000", "160000", "A", "inner2") +
      entry("160000", "000000", "D", "inner3"),
  );

  it("drops links to other repositories and sorts each group, with no folder below the top", () => {
    const picked = selectRestoredChanges(raw, "", new Set());

    expect(picked.created).toEqual(["c.txt"]);
    expect(picked.changed).toEqual(["m.txt", "t.txt"]);
    expect(picked.deleted).toEqual(["outside.txt", "sub/inside.txt", "tracked.txt"]);
    expect(picked.total).toBe(6);
    expect(picked.atTop).toBe(true);
  });

  it("keeps a removed untracked file only under the folder, and a removed tracked file anywhere", () => {
    const picked = selectRestoredChanges(raw, "sub/", new Set(["tracked.txt"]));

    expect(picked.deleted).toEqual(["sub/inside.txt", "tracked.txt"]);
    expect(picked.created).toEqual(["c.txt"]);
    expect(picked.changed).toEqual(["m.txt", "t.txt"]);
    expect(picked.atTop).toBe(false);
  });
});

describe("buildRestoreQuestion", () => {
  const base = { root: "/work/repo", cwd: "/work/repo", label: "before edit", otherChats: 2 };

  it("names the checkpoint, the counts, the paths and the other chats", () => {
    const text = buildRestoreQuestion({
      ...base,
      undo: false,
      changes: changes({ deleted: ["d.txt"], changed: ["c.txt"], created: ["n.txt"] }),
    });

    expect(text.split("\n")[0]).toBe('Restore /work/repo to checkpoint "before edit"?');
    expect(text).toContain("Deleted: 1 · Changed: 1 · Created: 1");
    expect(text).toContain("  deleted  d.txt");
    expect(text).toContain("  changed  c.txt");
    expect(text).toContain("  created  n.txt");
    expect(text).toContain("Other chats in this window working here: 2");
    expect(text).toContain("This returns the whole working tree.");
    expect(text).toContain('You can undo it with "Undo restore"');
  });

  it("lists at most the first paths and counts the rest, deleted ones first", () => {
    const deleted = Array.from({ length: LISTED_PATH_LIMIT - 1 }, (_, i) => `d${i}.txt`);
    const text = buildRestoreQuestion({
      ...base,
      undo: false,
      changes: changes({ deleted, changed: ["c1.txt", "c2.txt", "c3.txt"] }),
    });

    expect(text).toContain("… and 2 more");
    expect(text).toContain("  changed  c1.txt");
    expect(text).not.toContain("  changed  c2.txt");
  });

  it("says that a restore cannot be undone from the menu when it undoes a restore", () => {
    const text = buildRestoreQuestion({
      ...base,
      undo: true,
      changes: changes({ changed: ["a"] }),
    });

    expect(text.split("\n")[0]).toBe("Undo the restore of /work/repo?");
    expect(text).toContain("This cannot be undone from the checkpoint menu.");
    expect(text).not.toContain("You can undo it");
  });

  it("names the folder when it is below the top of the repository", () => {
    const text = buildRestoreQuestion({
      ...base,
      cwd: "/work/repo/sub",
      undo: false,
      changes: changes({ atTop: false, changed: ["a"] }),
    });

    expect(text).toContain("removes untracked files under /work/repo/sub only");
    expect(text).not.toContain("This returns the whole working tree.");
  });

  it("says the paths could not be listed and gives no counts", () => {
    const text = buildRestoreQuestion({ ...base, undo: false, changes: undefined });

    expect(text).toContain("could not list the paths this restore changes");
    expect(text).not.toContain("Deleted:");
  });
});

describe("computeChangedPaths", () => {
  it("returns undefined, not an empty list, when git cannot answer", () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "restore-plan-")));
    try {
      expect(computeChangedPaths(path.join(root, "missing"), "HEAD", "HEAD")).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
