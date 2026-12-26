import type { ListEntry } from "./protocol.ts";

/**
 * The item picker's search predicate: a lower-cased query matches when it is a substring of the
 * item's label, description, detail or searchText (extra, never-rendered text such as a session
 * id). Callers lower-case the query (OverlayList does before it calls `matchText`).
 */
export function itemMatchesQuery(
  item: Pick<ListEntry, "label" | "description" | "detail" | "searchText">,
  lowerQuery: string,
): boolean {
  return (
    item.label.toLowerCase().includes(lowerQuery) ||
    (item.description ?? "").toLowerCase().includes(lowerQuery) ||
    (item.detail ?? "").toLowerCase().includes(lowerQuery) ||
    (item.searchText ?? "").toLowerCase().includes(lowerQuery)
  );
}
