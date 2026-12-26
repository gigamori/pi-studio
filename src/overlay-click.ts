import { SelectList, type TuiMouseEvent } from "@earendil-works/pi-tui";

/** A pi-tui `SelectList` and the lines of an overlay it drew. */
export interface OverlayListPlacement {
  list: SelectList;
  /** Index of the list's first line in the overlay's lines. */
  top: number;
  /** How many lines the list drew. */
  height: number;
}

/** How deep the search for lists goes from the overlay's component. */
const SEARCH_DEPTH = 8;
/** How many objects the search looks at, at most. */
const SEARCH_LIMIT = 500;

/**
 * The pi-tui `SelectList`s reachable from `root`: the component itself, the components it keeps in
 * its own fields (pi's `/mcp` manager keeps its content in one), and the `children` of containers.
 * Only data fields are read, so no getter runs. A function's closure is not reachable.
 */
function selectListsIn(root: unknown): SelectList[] {
  const lists: SelectList[] = [];
  const seen = new Set<object>();
  let queue: unknown[] = [root];
  for (let depth = 0; depth <= SEARCH_DEPTH && queue.length > 0; depth++) {
    const next: unknown[] = [];
    for (const node of queue) {
      if (typeof node !== "object" || node === null || seen.has(node)) continue;
      if (seen.size >= SEARCH_LIMIT) return lists;
      seen.add(node);
      if (node instanceof SelectList) {
        lists.push(node);
        continue;
      }
      for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(node))) {
        const value: unknown = descriptor.value;
        if (Array.isArray(value)) next.push(...value.filter(isComponent));
        else if (isComponent(value)) next.push(value);
      }
    }
    queue = next;
  }
  return lists;
}

function isComponent(value: unknown): value is { render: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { render?: unknown }).render === "function"
  );
}

/** Where `block` occurs in `lines` as consecutive lines. */
function blockStarts(lines: readonly string[], block: readonly string[]): number[] {
  const starts: number[] = [];
  for (let top = 0; top + block.length <= lines.length; top++) {
    if (block.every((line, i) => lines[top + i] === line)) starts.push(top);
  }
  return starts;
}

/**
 * The `SelectList` that drew line `line` of an overlay, found from the lines the overlay posted.
 * `lines` and `width` are the posted lines (before any theme recoloring) and the width they were
 * drawn at. A list is drawn again at `width` (its `render` changes nothing) and looked up among
 * the posted lines as one run of lines. A list found in more than one place, or not at all, is
 * passed over, and so is a line two lists claim: the click then does nothing. What a component
 * changed in a list's lines before showing them (a frame around each line) also hides the list.
 */
export function selectListAt(
  root: unknown,
  lines: readonly string[],
  width: number,
  line: number,
): OverlayListPlacement | undefined {
  const hits: OverlayListPlacement[] = [];
  for (const list of selectListsIn(root)) {
    let drawn: string[];
    try {
      drawn = list.render(width);
    } catch {
      continue;
    }
    if (drawn.length === 0) continue;
    const starts = blockStarts(lines, drawn);
    if (starts.length !== 1) continue;
    const top = starts[0]!;
    if (line >= top && line < top + drawn.length) hits.push({ list, top, height: drawn.length });
  }
  return hits.length === 1 ? hits[0] : undefined;
}

/**
 * Click line `line` of an overlay's posted lines: when a `SelectList` drew that line and it is one
 * of its items, move the list's cursor there and choose it, as Enter does. The list gets what pi's
 * terminal UI sends for a left click (`press`, `release`, `click`) through its own `handleMouse`,
 * which maps the row to the item with its scroll position. The column is not sent: a
 * `SelectList` takes the whole row. True when the list took the click.
 */
export function clickOverlayLine(
  root: unknown,
  lines: readonly string[],
  width: number,
  line: number,
): boolean {
  const placement = selectListAt(root, lines, width, line);
  if (!placement || typeof placement.list.handleMouse !== "function") return false;
  const { list, top, height } = placement;
  const event = (type: TuiMouseEvent["type"]): TuiMouseEvent => ({
    type,
    button: "left",
    x: 0,
    y: line - top,
    screenX: 0,
    screenY: line,
    width,
    height,
    shift: false,
    alt: false,
    ctrl: false,
    ...(type === "click" ? { clickCount: 1 } : {}),
  });
  // A row that is no item (the "(3/20)" scroll line) is not taken.
  if (!list.handleMouse(event("press"))?.handled) return false;
  list.handleMouse(event("release"));
  list.handleMouse(event("click"));
  return true;
}
