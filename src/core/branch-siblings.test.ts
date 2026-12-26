import { describe, expect, it } from "vitest";
import { buildBranchIndex, type BranchEntry } from "./branch-siblings.ts";

type Spec = {
  id: string;
  parent: string | null;
  type?: string;
  display?: boolean;
  role?: string;
};

type Stamped = BranchEntry & { timestamp: string };

const fixture = (specs: readonly Spec[]): Stamped[] =>
  specs.map((spec, at) => ({
    id: spec.id,
    parentId: spec.parent,
    type: spec.type ?? "message",
    ...(spec.display === undefined ? {} : { display: spec.display }),
    ...(spec.role === undefined ? {} : { message: { role: spec.role } }),
    timestamp: `2026-01-01T00:00:${String(59 - (at % 60)).padStart(2, "0")}.000Z`,
  }));

const rawSiblingCount = (entries: readonly BranchEntry[], id: string): number => {
  const parentId = entries.find((entry) => entry.id === id)?.parentId;
  return entries.filter((entry) => entry.parentId === parentId).length;
};

const lastAppendedEntry = (entries: readonly BranchEntry[], rootId: string): string => {
  const inSubtree = new Set([rootId]);
  for (const entry of entries) {
    if (entry.parentId !== null && inSubtree.has(entry.parentId)) inSubtree.add(entry.id);
  }
  const eligible = entries.filter(
    (entry) => inSubtree.has(entry.id) && entry.type !== "branch_summary",
  );
  return eligible[eligible.length - 1]!.id;
};

describe("which entries are the unit of a branch", () => {
  const index = buildBranchIndex(
    fixture([
      { id: "m", parent: null },
      { id: "shown", parent: "m", type: "custom_message", display: true },
      { id: "hidden", parent: "m", type: "custom_message", display: false },
      { id: "plain", parent: "m", type: "custom_message" },
      { id: "c", parent: "m", type: "custom" },
      { id: "u", parent: "m", type: "usage" },
      { id: "l", parent: "m", type: "label" },
      { id: "mc", parent: "m", type: "model_change" },
      { id: "tl", parent: "m", type: "thinking_level_change" },
      { id: "si", parent: "m", type: "session_info" },
      { id: "ce", parent: "m", type: "context_edit" },
      { id: "cp", parent: "m", type: "compaction" },
      { id: "bs", parent: "m", type: "branch_summary" },
      { id: "future", parent: "m", type: "a_type_added_later" },
    ]),
  );

  it("counts a message and a shown custom_message", () => {
    expect(index.isUnit("m")).toBe(true);
    expect(index.isUnit("shown")).toBe(true);
  });

  it("counts a custom_message whose display is not false", () => {
    expect(index.isUnit("plain")).toBe(true);
  });

  it("passes through a custom_message that is not shown", () => {
    expect(index.isUnit("hidden")).toBe(false);
  });

  it.each(["user", "assistant", "toolResult", "bashExecution"])(
    "counts a message whose role is %s",
    (role) => {
      const roled = buildBranchIndex(fixture([{ id: "r", parent: null, role }]));
      expect(roled.isUnit("r")).toBe(true);
    },
  );

  it("passes through a message whose role is system", () => {
    const roled = buildBranchIndex(
      fixture([
        { id: "u", parent: null, role: "user" },
        { id: "sys", parent: "u", role: "system" },
      ]),
    );
    expect(roled.isUnit("sys")).toBe(false);
    expect(roled.siblings("sys")).toBeUndefined();
    expect(roled.effectiveParent("sys")).toBe("u");
  });

  it.each(["c", "u", "l", "mc", "tl", "si", "ce", "cp", "bs", "future"])(
    "passes through an entry of type %s",
    (id) => {
      expect(index.isUnit(id)).toBe(false);
      expect(index.siblings(id)).toBeUndefined();
      expect(index.effectiveParent(id)).toBe("m");
    },
  );

  it("knows nothing of an id that is not an entry", () => {
    expect(index.isUnit("nope")).toBe(false);
    expect(index.effectiveParent("nope")).toBeUndefined();
    expect(index.siblings("nope")).toBeUndefined();
    expect(index.landingTip("nope")).toBeUndefined();
  });
});

describe("siblings", () => {
  const entries = fixture([
    { id: "u1", parent: null },
    { id: "a1", parent: "u1" },
    { id: "u2a", parent: "a1" },
    { id: "u2b", parent: "a1" },
    { id: "u2c", parent: "a1" },
    { id: "a2", parent: "u2c" },
  ]);
  const index = buildBranchIndex(entries);

  it("numbers the siblings from 1 in the order they were appended", () => {
    expect(index.siblings("u2a")).toEqual({ index: 1, total: 3, nextId: "u2b" });
    expect(index.siblings("u2b")).toEqual({ index: 2, total: 3, prevId: "u2a", nextId: "u2c" });
    expect(index.siblings("u2c")).toEqual({ index: 3, total: 3, prevId: "u2b" });
  });

  it("gives a lone unit a total of 1 and no neighbour", () => {
    expect(index.siblings("u1")).toEqual({ index: 1, total: 1 });
    expect(index.siblings("a2")).toEqual({ index: 1, total: 1 });
  });

  it("orders by the position in the file, not by timestamp", () => {
    const stamps = entries.map((entry) => entry.timestamp);
    expect(stamps[2]! > stamps[3]!, "the fixture's timestamps run backwards").toBe(true);
    expect(index.siblings("u2a")?.index).toBe(1);
    expect(index.siblings("u2b")?.index).toBe(2);
  });

  it("lists the units under a parent, and under the root with null", () => {
    expect(index.effectiveChildren("a1")).toEqual(["u2a", "u2b", "u2c"]);
    expect(index.effectiveChildren(null)).toEqual(["u1"]);
    expect(index.effectiveChildren("a2")).toEqual([]);
  });
});

describe("siblings across entries that pass through", () => {
  const between = ["custom", "usage", "label"] as const;

  it.each(between)("counts versions whose raw parents differ by a %s entry", (type) => {
    const entries = fixture([
      { id: "u0", parent: null },
      { id: "a0", parent: "u0" },
      { id: "pass", parent: "a0", type },
      { id: "v1", parent: "pass" },
      { id: "r1", parent: "v1" },
      { id: "v2", parent: "a0" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.effectiveParent("v1")).toBe("a0");
    expect(index.effectiveParent("v2")).toBe("a0");
    expect(index.siblings("v1")).toEqual({ index: 1, total: 2, nextId: "v2" });
    expect(index.siblings("v2")).toEqual({ index: 2, total: 2, prevId: "v1" });
    expect(rawSiblingCount(entries, "v1"), "raw parent counting must miss this sibling").not.toBe(
      index.siblings("v1")?.total,
    );
  });

  it("counts a chain of several entries that pass through", () => {
    const entries = fixture([
      { id: "a0", parent: null },
      { id: "p1", parent: "a0", type: "model_change" },
      { id: "p2", parent: "p1", type: "label" },
      { id: "p3", parent: "p2", type: "usage" },
      { id: "v1", parent: "p3" },
      { id: "v2", parent: "a0" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.siblings("v1")?.total).toBe(2);
    expect(index.siblings("v2")?.total).toBe(2);
    expect(rawSiblingCount(entries, "v1")).not.toBe(index.siblings("v1")?.total);
  });

  it("counts versions whose raw parents differ by a system message pi added before one of them", () => {
    const entries = fixture([
      { id: "u0", parent: null, role: "user" },
      { id: "a0", parent: "u0", role: "assistant" },
      { id: "v1", parent: "a0", role: "user" },
      { id: "sys", parent: "a0", role: "system" },
      { id: "v2", parent: "sys", role: "user" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.effectiveParent("v2")).toBe("a0");
    expect(index.effectiveChildren("a0")).toEqual(["v1", "v2"]);
    expect(index.siblings("v1")).toEqual({ index: 1, total: 2, nextId: "v2" });
    expect(index.siblings("v2")).toEqual({ index: 2, total: 2, prevId: "v1" });
    expect(rawSiblingCount(entries, "v2"), "raw parent counting must miss this sibling").not.toBe(
      index.siblings("v2")?.total,
    );
  });

  it("counts versions as siblings of the root when a system message leads both", () => {
    const entries = fixture([
      { id: "s0", parent: null, role: "system" },
      { id: "v1", parent: "s0", role: "user" },
      { id: "s1", parent: "s0", role: "system" },
      { id: "v2", parent: "s1", role: "user" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.effectiveParent("v1")).toBeNull();
    expect(index.effectiveParent("v2")).toBeNull();
    expect(index.siblings("v1")).toEqual({ index: 1, total: 2, nextId: "v2" });
    expect(index.siblings("v2")).toEqual({ index: 2, total: 2, prevId: "v1" });
    expect(rawSiblingCount(entries, "v2"), "raw parent counting must miss this sibling").toBe(1);
  });

  it("counts the first messages under the session's settings entries as siblings of the root", () => {
    const entries = fixture([
      { id: "model", parent: null, type: "model_change" },
      { id: "think", parent: "model", type: "thinking_level_change" },
      { id: "first", parent: "think" },
      { id: "reply", parent: "first" },
      { id: "again", parent: null },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.effectiveParent("first")).toBeNull();
    expect(index.effectiveParent("again")).toBeNull();
    expect(index.siblings("first")).toEqual({ index: 1, total: 2, nextId: "again" });
    expect(index.siblings("again")).toEqual({ index: 2, total: 2, prevId: "first" });
    expect(rawSiblingCount(entries, "first")).not.toBe(index.siblings("first")?.total);
  });

  it("counts versions on both sides of a compaction", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "cmp", parent: "x", type: "compaction" },
      { id: "v1", parent: "cmp" },
      { id: "v2", parent: "x" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.siblings("v1")).toEqual({ index: 1, total: 2, nextId: "v2" });
    expect(rawSiblingCount(entries, "v1")).not.toBe(index.siblings("v1")?.total);
  });

  it("treats a custom_message that is not shown as transparent", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "hidden", parent: "x", type: "custom_message", display: false },
      { id: "v1", parent: "hidden" },
      { id: "v2", parent: "x" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.effectiveParent("v1")).toBe("x");
    expect(index.siblings("v1")?.total).toBe(2);
    expect(rawSiblingCount(entries, "v1")).not.toBe(index.siblings("v1")?.total);
  });

  it("treats an entry of a type it does not know as transparent", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "novel", parent: "x", type: "a_type_added_later" },
      { id: "v1", parent: "novel" },
      { id: "v2", parent: "x" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.siblings("v1")?.total).toBe(2);
    expect(rawSiblingCount(entries, "v1")).not.toBe(index.siblings("v1")?.total);
  });

  it("does not count a branch_summary as a sibling", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "v1", parent: "x" },
      { id: "sum", parent: "x", type: "branch_summary" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.siblings("v1")).toEqual({ index: 1, total: 1 });
    expect(index.effectiveChildren("x")).toEqual(["v1"]);
    expect(rawSiblingCount(entries, "v1")).not.toBe(index.siblings("v1")?.total);
  });

  it("counts a shown custom_message and a tool result among the siblings", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "note", parent: "x", type: "custom_message", display: true },
      { id: "tool", parent: "x" },
      { id: "user", parent: "x" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.siblings("note")).toEqual({ index: 1, total: 3, nextId: "tool" });
    expect(index.siblings("tool")).toEqual({ index: 2, total: 3, prevId: "note", nextId: "user" });
    expect(index.siblings("user")).toEqual({ index: 3, total: 3, prevId: "tool" });
  });

  it("makes a version resent from a shown custom_message a sibling of that custom_message", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "note", parent: "x", type: "custom_message", display: true },
      { id: "old", parent: "note" },
      { id: "reply", parent: "old" },
      { id: "fresh", parent: "x" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.effectiveParent("old")).toBe("note");
    expect(index.effectiveParent("fresh")).toBe("x");
    expect(index.siblings("old")).toEqual({ index: 1, total: 1 });
    expect(index.siblings("fresh")).toEqual({ index: 2, total: 2, prevId: "note" });
    expect(index.siblings("note")).toEqual({ index: 1, total: 2, nextId: "fresh" });
  });

  it("is not thrown by a parent that is missing or a loop in the parents", () => {
    const entries = fixture([
      { id: "orphan", parent: "gone" },
      { id: "p", parent: "q", type: "custom" },
      { id: "q", parent: "p", type: "custom" },
      { id: "v", parent: "p" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.effectiveParent("orphan")).toBeNull();
    expect(index.effectiveParent("v")).toBeNull();
    expect(index.siblings("v")?.total).toBe(2);
  });
});

describe("where a switch lands", () => {
  it("lands on the sibling itself when nothing follows it", () => {
    const index = buildBranchIndex(
      fixture([
        { id: "x", parent: null },
        { id: "s", parent: "x" },
      ]),
    );

    expect(index.landingTip("s")).toBe("s");
  });

  it("lands on the unit appended last in the subtree, not the deepest one", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "a", parent: "s" },
      { id: "deep1", parent: "a" },
      { id: "deep2", parent: "deep1" },
      { id: "deep3", parent: "deep2" },
      { id: "other", parent: "a" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("other");
  });

  it("follows the append order across branches inside the subtree", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "a", parent: "s" },
      { id: "b1", parent: "a" },
      { id: "b2", parent: "a" },
      { id: "b1-reply", parent: "b1" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("b1-reply");
  });

  it("keeps a custom entry that follows the last unit", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "a1", parent: "s" },
      { id: "u", parent: "a1" },
      { id: "a2", parent: "u" },
      { id: "bind", parent: "a2", type: "custom" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("bind");
  });

  it("keeps a compaction that follows the last unit", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "a", parent: "s" },
      { id: "cmp", parent: "a", type: "compaction" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("cmp");
  });

  it("passes over entries that pass through and were added in the middle of the branch afterwards", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "a1", parent: "s" },
      { id: "u", parent: "a1" },
      { id: "a2", parent: "u" },
      { id: "bind", parent: "a2", type: "custom" },
      { id: "mc", parent: "a1", type: "model_change" },
      { id: "lbl", parent: "mc", type: "label" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("bind");
    expect(
      lastAppendedEntry(entries, "s"),
      "the last entry of the subtree is the label added in the middle",
    ).toBe("lbl");
    expect(index.landingTip("s")).not.toBe(lastAppendedEntry(entries, "s"));
  });

  it("lands on the last unit when a custom_message that is not shown was appended after it", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "a", parent: "s" },
      { id: "hidden", parent: "a", type: "custom_message", display: false },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("a");
    expect(index.landingTip("s")).not.toBe(lastAppendedEntry(entries, "s"));
  });

  it("does not land on a custom_message that is not shown when a custom entry came before it", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "a", parent: "s" },
      { id: "bind", parent: "a", type: "custom" },
      { id: "hidden", parent: "a", type: "custom_message", display: false },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("bind");
  });

  it("does not land on a branch_summary", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "a", parent: "s" },
      { id: "sum", parent: "a", type: "branch_summary" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("a");
  });

  it("lands on what passes through under a branch_summary that follows the last unit", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "a", parent: "s" },
      { id: "sum", parent: "a", type: "branch_summary" },
      { id: "mc", parent: "sum", type: "model_change" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("mc");
  });

  it("lands on a shown custom_message that ends the branch with nothing after it", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "a", parent: "s" },
      { id: "note", parent: "a", type: "custom_message", display: true },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("note");
  });

  it("lands past a shown custom_message on what passes through after it", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "note", parent: "s", type: "custom_message", display: true },
      { id: "bind", parent: "note", type: "custom" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("bind");
  });

  it("does not land on a custom_message that is not shown that follows a shown one", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s", parent: "x" },
      { id: "note", parent: "s", type: "custom_message", display: true },
      { id: "hidden", parent: "note", type: "custom_message", display: false },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s")).toBe("note");
  });

  it("does not look outside the sibling's own subtree", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "s1", parent: "x" },
      { id: "s2", parent: "x" },
      { id: "late", parent: "s2" },
      { id: "s1-late", parent: "s1" },
      { id: "s2-later", parent: "late" },
    ]);
    const index = buildBranchIndex(entries);

    expect(index.landingTip("s1")).toBe("s1-late");
    expect(index.landingTip("s2")).toBe("s2-later");
  });

  it("gives no landing for an entry that is not a unit", () => {
    const entries = fixture([
      { id: "x", parent: null },
      { id: "c", parent: "x", type: "custom" },
    ]);

    expect(buildBranchIndex(entries).landingTip("c")).toBeUndefined();
  });
});

describe("whether the leaf sits at a branch point", () => {
  const entries = fixture([
    { id: "u1", parent: null },
    { id: "a1", parent: "u1" },
    { id: "u2a", parent: "a1" },
    { id: "a2a", parent: "u2a" },
    { id: "u2b", parent: "a1" },
    { id: "a2b", parent: "u2b" },
    { id: "u3b", parent: "a2b" },
    { id: "lbl", parent: "a2a", type: "label" },
    { id: "lone", parent: "a2a", type: "custom" },
  ]);
  const index = buildBranchIndex(entries);

  it("is not at one on a path with no fork under the leaf", () => {
    expect(index.branchPoint("a2a")).toBeUndefined();
    expect(index.branchPoint("u3b")).toBeUndefined();
  });

  it("is at one when the leaf is the parent of a user left unanswered", () => {
    expect(index.branchPoint("a1")).toEqual({ at: "a1", children: ["u2a", "u2b"] });
  });

  it("is at one when the leaf is deeper than the sibling it switched to", () => {
    expect(index.branchPoint("a2b")).toEqual({ at: "a2b", children: ["u3b"] });
  });

  it("is at one with a single child when the leaf sits above an unbranched path", () => {
    expect(index.branchPoint("u1")).toEqual({ at: "u1", children: ["a1"] });
  });

  it("reports a single child as a branch point too", () => {
    expect(index.branchPoint("a2b")?.children).toHaveLength(1);
  });

  it("belongs to the unit that precedes a leaf which passes through", () => {
    expect(index.branchPoint("lbl")).toBeUndefined();
    expect(index.branchPoint("lone")).toBeUndefined();
    const forked = buildBranchIndex(
      fixture([
        { id: "u1", parent: null },
        { id: "a1", parent: "u1" },
        { id: "u2a", parent: "a1" },
        { id: "u2b", parent: "a1" },
        { id: "mc", parent: "a1", type: "model_change" },
        { id: "lbl", parent: "mc", type: "label" },
      ]),
    );
    expect(forked.branchPoint("lbl")).toEqual({ at: "a1", children: ["u2a", "u2b"] });
    expect(forked.branchPoint("mc")).toEqual({ at: "a1", children: ["u2a", "u2b"] });
  });

  it("is at the root when the leaf is null and the session has messages", () => {
    expect(index.branchPoint(null)).toEqual({ at: null, children: ["u1"] });
  });

  it("is not at one in an empty session", () => {
    expect(buildBranchIndex([]).branchPoint(null)).toBeUndefined();
  });

  it("is at the root when the leaf passes through and nothing unit lies above it", () => {
    const rooted = buildBranchIndex(
      fixture([
        { id: "model", parent: null, type: "model_change" },
        { id: "first", parent: "model" },
        { id: "again", parent: null },
      ]),
    );

    expect(rooted.branchPoint("model")).toEqual({ at: null, children: ["first", "again"] });
  });

  it("is not at one for a leaf that is not an entry of the session", () => {
    expect(index.branchPoint("missing")).toBeUndefined();
  });
});
