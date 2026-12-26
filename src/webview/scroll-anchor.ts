/**
 * Scroll anchor for the per-tab scroll restore (tabs.ts): the message item at the
 * top edge of the scroller and how far the scroller top sits inside it.
 *
 * DOM only. Like tabs.ts, this module has no pi-web-ui runtime import; it relies
 * only on <message-list> rendering its items as the element children of its first
 * child (light DOM). The index is an element-child index, not a message index: one
 * message is not guaranteed to be one element (custom renderers), but the same
 * history renders the same structure, so the index taken on save matches on restore.
 */

export interface ScrollAnchor {
  /** Element-child index inside <message-list>'s list container. */
  index: number;
  /** Scroller top minus the item's top, in px, at save time. */
  offset: number;
  /** Item count at save time (diagnostic; an item beyond the current count is unresolvable). */
  count: number;
  /** tagName of the item at save time; a different tag at restore = unresolvable. */
  tag: string;
}

export function messageItems(scroller: HTMLElement): HTMLElement[] {
  const list = scroller.querySelector("message-list")?.firstElementChild;
  return list ? (Array.from(list.children) as HTMLElement[]) : [];
}

export function captureAnchor(scroller: HTMLElement): ScrollAnchor | undefined {
  const items = messageItems(scroller);
  const top = scroller.getBoundingClientRect().top;
  for (let i = 0; i < items.length; i++) {
    const el = items[i]!;
    const rect = el.getBoundingClientRect();
    if (rect.bottom > top) {
      return { index: i, offset: top - rect.top, count: items.length, tag: el.tagName };
    }
  }
  return undefined;
}

export function resolveAnchor(scroller: HTMLElement, anchor: ScrollAnchor): number | undefined {
  const el = messageItems(scroller)[anchor.index];
  if (!el || el.tagName !== anchor.tag) return undefined;
  return (
    scroller.scrollTop +
    (el.getBoundingClientRect().top - scroller.getBoundingClientRect().top) +
    anchor.offset
  );
}
