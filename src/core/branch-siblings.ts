// branch-siblings.ts — the branches of a session, as the chat timeline counts them.
//
// A pure function of the session's entries (file order) and its leaf. It decides which entries are
// the unit of a branch, which units are siblings, where leaf navigation to a sibling should land,
// and whether the leaf sits at a branch point. It reads no session state and changes none.
//
// The unit is a message the user can see or press, or a custom_message that is shown. A message
// with role "system" is not one: pi appends it just before a user message when the system prompt's
// sections changed, and the timeline draws nothing for it, so counting it would add a sibling the
// user cannot see.

/** The fields of a session entry the branch rules read. A pi `SessionEntry` satisfies it. */
export interface BranchEntry {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: string;
  readonly display?: boolean;
  readonly message?: { readonly role?: string };
}

/** Where a unit stands among its siblings. `index` counts from 1; the ends carry no neighbour. */
export interface SiblingInfo {
  index: number;
  total: number;
  prevId?: string;
  nextId?: string;
}

/** The leaf sits at a branch point: `at` is the unit the leaf belongs to (null for the root). */
export interface BranchPoint {
  at: string | null;
  children: readonly string[];
}

export interface BranchIndex {
  /**
   * Whether the entry is a branch unit: a message whose role is not "system", or a custom_message
   * that is shown.
   */
  isUnit(id: string): boolean;
  /**
   * The nearest unit among the entry's ancestors; null for the root. Undefined for an id that is
   * not an entry.
   */
  effectiveParent(id: string): string | null | undefined;
  /** The unit's place among the units sharing its effective parent. Undefined for a non-unit. */
  siblings(id: string): SiblingInfo | undefined;
  /** The units whose effective parent is `parent` (null for the root), in append order. */
  effectiveChildren(parent: string | null): readonly string[];
  /** The entry to navigate to when switching to sibling `id`. Undefined for a non-unit. */
  landingTip(id: string): string | undefined;
  /**
   * Whether the leaf sits at a branch point. Undefined when it does not, or when the leaf is not
   * an entry of this session.
   */
  branchPoint(leafId: string | null): BranchPoint | undefined;
}

const NOT_A_LANDING_TIP = new Set(["branch_summary", "custom_message"]);

function isUnitEntry(entry: BranchEntry): boolean {
  if (entry.type === "message") return entry.message?.role !== "system";
  return entry.type === "custom_message" && entry.display !== false;
}

/** Build the branch rules' view of `entries`, which must be in the order they were appended. */
export function buildBranchIndex(entries: readonly BranchEntry[]): BranchIndex {
  const byId = new Map<string, BranchEntry>();
  const position = new Map<string, number>();
  entries.forEach((entry, at) => {
    byId.set(entry.id, entry);
    position.set(entry.id, at);
  });

  const rawChildren = new Map<string, string[]>();
  for (const entry of entries) {
    if (entry.parentId === null || !byId.has(entry.parentId)) continue;
    const siblings = rawChildren.get(entry.parentId);
    if (siblings) siblings.push(entry.id);
    else rawChildren.set(entry.parentId, [entry.id]);
  }

  const unit = (id: string): boolean => {
    const entry = byId.get(id);
    return entry !== undefined && isUnitEntry(entry);
  };

  const parentMemo = new Map<string, string | null>();
  const parentOf = (id: string): string | null => {
    const trail: string[] = [];
    const seen = new Set<string>();
    let current = id;
    let result: string | null = null;
    for (;;) {
      if (parentMemo.has(current)) {
        result = parentMemo.get(current) ?? null;
        break;
      }
      if (seen.has(current)) break;
      seen.add(current);
      trail.push(current);
      const parentId = byId.get(current)?.parentId ?? null;
      if (parentId === null || !byId.has(parentId)) break;
      if (unit(parentId)) {
        result = parentId;
        break;
      }
      current = parentId;
    }
    for (const visited of trail) parentMemo.set(visited, result);
    return result;
  };

  const effectiveChildren = new Map<string | null, string[]>();
  for (const entry of entries) {
    if (!isUnitEntry(entry)) continue;
    const parent = parentOf(entry.id);
    const children = effectiveChildren.get(parent);
    if (children) children.push(entry.id);
    else effectiveChildren.set(parent, [entry.id]);
  }

  const childrenOf = (parent: string | null): readonly string[] =>
    effectiveChildren.get(parent) ?? [];

  const nearestUnitOrSelf = (id: string): string | null => (unit(id) ? id : parentOf(id));

  const lastAppendedUnit = (root: string): string => {
    let best = root;
    let bestAt = position.get(root) ?? -1;
    const pending = [root];
    const visited = new Set<string>();
    while (pending.length > 0) {
      const id = pending.pop() as string;
      if (visited.has(id)) continue;
      visited.add(id);
      const at = position.get(id) ?? -1;
      if (unit(id) && at > bestAt) {
        best = id;
        bestAt = at;
      }
      for (const child of rawChildren.get(id) ?? []) pending.push(child);
    }
    return best;
  };

  const landingTip = (id: string): string | undefined => {
    if (!unit(id)) return undefined;
    const last = lastAppendedUnit(id);
    let tip = last;
    let tipAt = position.get(last) ?? -1;
    const pending = [...(rawChildren.get(last) ?? [])];
    const visited = new Set<string>([last]);
    while (pending.length > 0) {
      const candidate = pending.pop() as string;
      if (visited.has(candidate)) continue;
      visited.add(candidate);
      if (unit(candidate)) continue;
      const entry = byId.get(candidate) as BranchEntry;
      const at = position.get(candidate) ?? -1;
      if (!NOT_A_LANDING_TIP.has(entry.type) && at > tipAt) {
        tip = candidate;
        tipAt = at;
      }
      for (const child of rawChildren.get(candidate) ?? []) pending.push(child);
    }
    return tip;
  };

  return {
    isUnit: unit,
    effectiveParent(id) {
      return byId.has(id) ? parentOf(id) : undefined;
    },
    siblings(id) {
      if (!unit(id)) return undefined;
      const group = childrenOf(parentOf(id));
      const at = group.indexOf(id);
      const info: SiblingInfo = { index: at + 1, total: group.length };
      const prev = group[at - 1];
      const next = group[at + 1];
      if (prev !== undefined) info.prevId = prev;
      if (next !== undefined) info.nextId = next;
      return info;
    },
    effectiveChildren: childrenOf,
    landingTip,
    branchPoint(leafId) {
      let at: string | null = null;
      if (leafId !== null) {
        if (!byId.has(leafId)) return undefined;
        at = nearestUnitOrSelf(leafId);
      }
      const children = childrenOf(at);
      return children.length > 0 ? { at, children } : undefined;
    },
  };
}
