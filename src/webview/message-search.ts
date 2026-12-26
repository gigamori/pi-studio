/**
 * Session-scoped chat search (specs/chat-search-filelink-design.md §3). Ctrl+F
 * opens a floating search box over the currently-displayed session; CSS
 * Custom Highlight API marks matches (no DOM mutation, so it never conflicts
 * with `linkify.ts`'s span insertion or Lit's own re-rendering).
 *
 * Confirmed decisions (2026-07-21/22):
 * - A1: CSS Custom Highlight API for highlighting.
 * - A2+A5: a scope checkbox — default OFF ("default" scope, mirrors the /tree
 *   overlay's `"default"` filter: user/assistant/tool-message text, excluding
 *   thinking blocks and the misc "custom" message bubbles), ON = "all" (adds
 *   thinking blocks + custom bubbles). While `pi.hideThinkingBlock` hides the
 *   thinking blocks, "all" leaves them out too: they are still in the DOM, but a
 *   match there could not be shown or scrolled to. For the same reason, while
 *   Simple Mode hides the tool rows, neither scope counts them
 *   (specs/chat-search-simple-mode.md).
 * - A3: Ctrl+F is the only way to open the box (no toolbar button).
 * - A4: the match index is frozen while the box is open — rebuilt only on
 *   open, query change, or scope change, never by background DOM mutation
 *   (streaming, etc.). Stale ranges from a since-replaced subtree simply
 *   stop being visible; this is accepted (spec §3.3), not a bug. One exception:
 *   `refresh()` rebuilds while the box is open when Simple Mode is toggled
 *   (specs/chat-search-simple-mode.md D2); a tab switch does not rebuild.
 * - A5-1: navigating to a match opens any ancestor <details> and scrolls the
 *   match into view (scrollIntoView({block:"nearest"}) walks nested scroll
 *   containers, e.g. a tool bubble's .console-scroll, on its own).
 */

import { isThinkingHidden } from "./thinking-visibility.ts";

export type SearchScope = "default" | "all";

/** Tags whose text is always in scope (both "default" and "all"). */
const BASE_SELECTOR = "user-message, assistant-message, tool-message";
/** Tags in scope only for "all" (in addition to everything outside BASE_SELECTOR). */
const THINKING_TAG = "THINKING-BLOCK";

/**
 * Classify an element by its nearest matching ancestor (closest() picks the
 * DOM-nearest match among the combined selector, so a `thinking-block`
 * nested inside an `assistant-message` correctly classifies as "thinking",
 * not "base").
 */
export function scopeCategory(el: Element | null): "base" | "thinking" | "other" {
  if (!el) return "other";
  const match = el.closest(`${BASE_SELECTOR}, ${THINKING_TAG.toLowerCase()}`);
  if (!match) return "other";
  return match.tagName === THINKING_TAG ? "thinking" : "base";
}

// Simple Mode: webview-entry.ts toggles `simple-mode` on <agent-interface>, and the
// "Simple mode" rules of webview.css hide these with `display: none`. Keep the three
// constants in step with those rules; message-search.test.ts compares the two. The
// attributes are set by nested-calls.ts, webview-entry.ts (Show diff) and ask-user-form.ts.
const SIMPLE_MODE_ROOT = "agent-interface.simple-mode";
const SIMPLE_MODE_HIDDEN = "tool-message, [data-pi-nested-for], [data-pi-diff-for]";
/** A tool row holding this stays visible (webview.css `tool-message:has(...)`). */
const SIMPLE_MODE_SHOWN = "pi-ask-user[data-waiting]";

/** The elements under `root` that Simple Mode hides, the waiting-form exception applied. */
function simpleModeHidden(root: Element): Set<Element> {
  const hidden = new Set<Element>();
  if (!root.closest(SIMPLE_MODE_ROOT) && !root.querySelector(SIMPLE_MODE_ROOT)) return hidden;
  for (const el of Array.from(root.querySelectorAll(SIMPLE_MODE_HIDDEN))) {
    if (!el.parentElement?.closest(SIMPLE_MODE_ROOT)) continue;
    if (el.tagName === "TOOL-MESSAGE" && el.querySelector(SIMPLE_MODE_SHOWN)) continue;
    hidden.add(el);
  }
  return hidden;
}

/** `el` or one of its ancestors is in `set` (`display: none` hides the whole subtree). */
function isWithin(el: Element, set: ReadonlySet<Element>): boolean {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) if (set.has(cur)) return true;
  return false;
}

function inScope(el: Element | null, scope: SearchScope, hidden: ReadonlySet<Element>): boolean {
  if (el && hidden.size > 0 && isWithin(el, hidden)) return false;
  const cat = scopeCategory(el);
  if (scope === "all") return cat !== "thinking" || !isThinkingHidden(el?.ownerDocument.body);
  return cat === "base";
}

/** Inline elements whose text merges with the surrounding text for search
 *  purposes (spec: chat-search-cross-node-match.md §3.2) — most notably
 *  linkify's `.pi-file-link` <span>, so a query spanning a linkified file
 *  path (e.g. one that includes its `:line` suffix) still matches. Unknown
 *  tags and custom elements are deliberately NOT inline: under-matching
 *  (today's behavior) is safe, over-matching (a false positive) is not. */
const INLINE_TAGS = new Set([
  "A",
  "ABBR",
  "B",
  "BDI",
  "BDO",
  "CITE",
  "CODE",
  "DFN",
  "EM",
  "I",
  "KBD",
  "MARK",
  "Q",
  "RUBY",
  "S",
  "SAMP",
  "SMALL",
  "SPAN",
  "STRONG",
  "SUB",
  "SUP",
  "TIME",
  "U",
  "VAR",
  "WBR",
]);

function isInlineElement(el: Element): boolean {
  return INLINE_TAGS.has(el.tagName);
}

/** The nearest ancestor (or the element itself) that isn't an inline tag —
 *  two text nodes sharing this key merge into one search segment. */
function nearestBlockAncestor(el: Element): Element {
  let cur = el;
  while (isInlineElement(cur) && cur.parentElement) cur = cur.parentElement;
  return cur;
}

/** A run of scope-included text nodes sharing the same `nearestBlockAncestor`,
 *  with no `<br>` or scope/exclusion gap between them — the unit search
 *  matches within (spec §3.2). `lowerText` is the segment's case-folded
 *  text; `charNodes[i]`/`charOffsets[i]` map each `lowerText` UTF-16 code
 *  unit back to the source Text node + offset it came from, so a
 *  `toLowerCase()` length change (rare, e.g. İ) still round-trips correctly
 *  instead of drifting a Range off the end of a node (spec §3.5 — a
 *  pre-existing latent bug this also closes). */
interface Segment {
  lowerText: string;
  charNodes: Text[];
  charOffsets: number[];
}

/**
 * Case-fold one source character at a time — the single fold rule both the
 * segment text and the query go through.
 *
 * Folding a whole string at once is context-sensitive and can change length:
 * a word-final Σ folds to ς while a medial one folds to σ, and İ (U+0130)
 * folds to two code units. Either would desynchronize the offset map below.
 * Per-character folding keeps every produced code unit attributable to
 * exactly one source index — and applying the *same* function to the query
 * is what keeps the two sides comparable (fold the query whole and "ΑΣ"
 * becomes "ας" while its own source text becomes "ασ", so it never matches).
 *
 * Accepted consequence: a non-BMP letter is a surrogate pair here and a lone
 * surrogate has no case mapping, so matching degrades to case-sensitive for
 * scripts outside the BMP. Both sides degrade identically, so identical text
 * still matches.
 */
function foldPerChar(text: string): string {
  let folded = "";
  for (let i = 0; i < text.length; i++) folded += text[i]!.toLowerCase();
  return folded;
}

function pushSegmentText(seg: Segment, textNode: Text): void {
  const data = textNode.data;
  for (let i = 0; i < data.length; i++) {
    for (const ch of foldPerChar(data[i]!)) {
      seg.lowerText += ch;
      seg.charNodes.push(textNode);
      seg.charOffsets.push(i);
    }
  }
}

/** Text a search never matches: scripts, styles, and the branch switch controls (webview-entry.ts, renderers.ts) that name a position ("1/2") and are no part of any message. */
const NOT_SEARCHED = "script, style, [data-pi-branch-nav], [data-pi-branch-row]";

function buildSegments(root: Element, scope: SearchScope): Segment[] {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const hidden = simpleModeHidden(root);
  const segments: Segment[] = [];
  let current: Segment | null = null;
  let currentKey: Element | null = null;
  let broken = true;

  let n: Node | null;
  // eslint-disable-next-line no-cond-assign
  while ((n = walker.nextNode())) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if ((n as Element).tagName === "BR") broken = true;
      continue;
    }
    const textNode = n as Text;
    const parent = textNode.parentElement;
    if (!parent || parent.closest(NOT_SEARCHED) || !inScope(parent, scope, hidden)) {
      broken = true;
      continue;
    }
    const key = nearestBlockAncestor(parent);
    if (broken || key !== currentKey) {
      current = { lowerText: "", charNodes: [], charOffsets: [] };
      segments.push(current);
      currentKey = key;
    }
    pushSegmentText(current!, textNode);
    broken = false;
  }
  return segments;
}

function segmentRange(doc: Document, seg: Segment, start: number, end: number): Range {
  const range = doc.createRange();
  range.setStart(seg.charNodes[start]!, seg.charOffsets[start]!);
  range.setEnd(seg.charNodes[end - 1]!, seg.charOffsets[end - 1]! + 1);
  return range;
}

/** Case-insensitive, non-overlapping substring match start offsets. Pure. */
export function findMatchOffsets(haystack: string, query: string): number[] {
  if (!query) return [];
  const h = haystack.toLowerCase();
  const q = query.toLowerCase();
  const offsets: number[] = [];
  let from = 0;
  for (;;) {
    const idx = h.indexOf(q, from);
    if (idx === -1) break;
    offsets.push(idx);
    from = idx + q.length;
  }
  return offsets;
}

interface MatchRange {
  range: Range;
}

function collectMatches(root: Element, query: string, scope: SearchScope): MatchRange[] {
  if (!query) return [];
  const doc = root.ownerDocument;
  // Fold the query exactly like the segment text (see foldPerChar), so
  // findMatchOffsets' own toLowerCase() is a no-op on both sides and its
  // offsets index straight into the segment's char map.
  const folded = foldPerChar(query);
  const matches: MatchRange[] = [];
  for (const seg of buildSegments(root, scope)) {
    for (const start of findMatchOffsets(seg.lowerText, folded)) {
      matches.push({ range: segmentRange(doc, seg, start, start + folded.length) });
    }
  }
  return matches;
}

/** A container whose content overflows it (regardless of computed overflow
 *  style — see revealRange doc). */
function isScrollableContainer(el: Element): boolean {
  return el.scrollHeight > el.clientHeight;
}

/**
 * A5-1: open ancestor <details> and scroll the match into view.
 *
 * `scrollIntoView({block:"nearest"})` alone (review F2) only scrolls when
 * the *element* isn't already partially visible — for a match buried deep
 * inside one long text node (e.g. a tool bubble's `.console-scroll` `<pre>`),
 * the element (the whole `<pre>`) can already be "visible" while the actual
 * match position is off-screen. So before that call, walk the match's
 * Range rect against each scrollable ancestor (scrollHeight > clientHeight —
 * a computed-style-independent proxy, testable without a real layout
 * engine) and adjust its scrollTop directly to bring the rect in.
 */
function revealRange(range: Range): void {
  const startEl =
    range.startContainer.nodeType === Node.TEXT_NODE
      ? range.startContainer.parentElement
      : (range.startContainer as Element);

  let cur: Element | null = startEl;
  while (cur) {
    if (cur instanceof HTMLDetailsElement) cur.open = true;
    cur = cur.parentElement;
  }

  const rangeRect = range.getBoundingClientRect();
  const PADDING = 8;
  let ancestor: Element | null = startEl;
  while (ancestor) {
    if (isScrollableContainer(ancestor)) {
      const containerRect = ancestor.getBoundingClientRect();
      if (rangeRect.top < containerRect.top) {
        ancestor.scrollTop -= containerRect.top - rangeRect.top + PADDING;
      } else if (rangeRect.bottom > containerRect.bottom) {
        ancestor.scrollTop += rangeRect.bottom - containerRect.bottom + PADDING;
      }
    }
    ancestor = ancestor.parentElement;
  }

  startEl?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

/** Feature-detected: CSS Custom Highlight API isn't available everywhere. */
function highlightsSupported(): boolean {
  return typeof Highlight !== "undefined" && typeof CSS !== "undefined" && !!CSS.highlights;
}

const HIGHLIGHT_ALL = "pi-search";
const HIGHLIGHT_CURRENT = "pi-search-current";

export class MessageSearchController {
  private root: Element;
  private mountPoint: HTMLElement;
  private placeBelow: HTMLElement | undefined;
  private box: HTMLElement;
  private input: HTMLInputElement;
  private scopeCheckbox: HTMLInputElement;
  private countEl: HTMLElement;

  private query = "";
  private scope: SearchScope = "default";
  private matches: MatchRange[] = [];
  private currentIndex = -1;
  private open_ = false;

  /**
   * `placeBelow`: an element in `mountPoint` (the sidebar's tab strip) that the box opens
   * below instead of covering it. Without one, the box keeps its CSS position.
   */
  constructor(root: Element, mountPoint: HTMLElement, placeBelow?: HTMLElement) {
    this.root = root;
    this.mountPoint = mountPoint;
    this.placeBelow = placeBelow;
    const doc = mountPoint.ownerDocument;

    this.box = doc.createElement("div");
    this.box.className = "pi-search-box";
    this.box.style.display = "none";

    this.input = doc.createElement("input");
    this.input.type = "text";
    this.input.className = "pi-search-input";
    this.input.placeholder = "Search...";

    const scopeLabel = doc.createElement("label");
    scopeLabel.className = "pi-search-scope-label";
    this.scopeCheckbox = doc.createElement("input");
    this.scopeCheckbox.type = "checkbox";
    scopeLabel.appendChild(this.scopeCheckbox);
    scopeLabel.appendChild(doc.createTextNode("all"));

    this.countEl = doc.createElement("span");
    this.countEl.className = "pi-search-count";

    const prevBtn = doc.createElement("button");
    prevBtn.className = "pi-search-nav";
    prevBtn.textContent = "↑";
    prevBtn.title = "Previous (Shift+Enter)";
    prevBtn.addEventListener("click", () => this.prev());

    const nextBtn = doc.createElement("button");
    nextBtn.className = "pi-search-nav";
    nextBtn.textContent = "↓";
    nextBtn.title = "Next (Enter)";
    nextBtn.addEventListener("click", () => this.next());

    const closeBtn = doc.createElement("button");
    closeBtn.className = "pi-search-nav";
    closeBtn.textContent = "×";
    closeBtn.title = "Close (Esc)";
    closeBtn.addEventListener("click", () => this.close());

    this.box.append(this.input, scopeLabel, this.countEl, prevBtn, nextBtn, closeBtn);
    mountPoint.appendChild(this.box);

    this.input.addEventListener("input", () => this.setQuery(this.input.value));
    this.input.addEventListener("keydown", (e) => this.onInputKeydown(e));
    this.scopeCheckbox.addEventListener("change", () => {
      this.setScope(this.scopeCheckbox.checked ? "all" : "default");
    });
  }

  private onInputKeydown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (this.query) {
        this.input.value = "";
        this.setQuery("");
      } else {
        this.close();
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) this.prev();
      else this.next();
    }
  }

  get isOpen(): boolean {
    return this.open_;
  }

  get matchCount(): number {
    return this.matches.length;
  }

  get currentMatchIndex(): number {
    return this.currentIndex;
  }

  open(): void {
    this.open_ = true;
    this.place();
    this.box.style.display = "flex";
    this.rebuild();
    this.input.focus();
    this.input.select();
  }

  /**
   * Measured on every open: the tab strip moves down when the error banner is prepended to the
   * mount point, so a fixed CSS offset would cover it again.
   */
  private place(): void {
    const below = this.placeBelow;
    if (below && this.mountPoint.contains(below)) {
      const rect = below.getBoundingClientRect();
      if (rect.height > 0) {
        const top = rect.bottom - this.mountPoint.getBoundingClientRect().top + 4;
        this.box.style.top = `${top}px`;
        return;
      }
    }
    this.box.style.removeProperty("top");
  }

  close(): void {
    this.open_ = false;
    this.box.style.display = "none";
    this.matches = [];
    this.currentIndex = -1;
    this.applyHighlights();
  }

  setQuery(query: string): void {
    this.query = query;
    this.rebuild();
  }

  setScope(scope: SearchScope): void {
    this.scope = scope;
    this.rebuild();
  }

  /** Rebuild the matches while the box is open, for a change of what can be shown that the
   *  frozen index (A4) does not follow: Simple Mode being toggled. Does nothing while closed. */
  refresh(): void {
    if (this.open_) this.rebuild();
  }

  private rebuild(): void {
    this.matches = collectMatches(this.root, this.query, this.scope);
    this.currentIndex = this.matches.length > 0 ? 0 : -1;
    this.applyHighlights();
    this.updateCount();
    if (this.currentIndex >= 0) revealRange(this.matches[this.currentIndex]!.range);
  }

  next(): void {
    if (this.matches.length === 0) return;
    this.currentIndex = (this.currentIndex + 1) % this.matches.length;
    this.applyHighlights();
    this.updateCount();
    revealRange(this.matches[this.currentIndex]!.range);
  }

  prev(): void {
    if (this.matches.length === 0) return;
    this.currentIndex = (this.currentIndex - 1 + this.matches.length) % this.matches.length;
    this.applyHighlights();
    this.updateCount();
    revealRange(this.matches[this.currentIndex]!.range);
  }

  private updateCount(): void {
    this.countEl.textContent =
      this.matches.length === 0 ? "0/0" : `${this.currentIndex + 1}/${this.matches.length}`;
  }

  private applyHighlights(): void {
    if (!highlightsSupported()) return;
    const all = new Highlight(...this.matches.map((m) => m.range));
    CSS.highlights.set(HIGHLIGHT_ALL, all);
    if (this.currentIndex >= 0) {
      CSS.highlights.set(HIGHLIGHT_CURRENT, new Highlight(this.matches[this.currentIndex]!.range));
    } else {
      CSS.highlights.delete(HIGHLIGHT_CURRENT);
    }
    if (this.matches.length === 0) CSS.highlights.delete(HIGHLIGHT_ALL);
  }
}

/**
 * Wire Ctrl+F to open the search box over `root`'s message content. With `placeBelow`, the box
 * opens below that element (see `MessageSearchController`).
 */
export function installMessageSearch(
  root: Element,
  mountPoint: HTMLElement,
  placeBelow?: HTMLElement,
): MessageSearchController {
  const controller = new MessageSearchController(root, mountPoint, placeBelow);
  mountPoint.ownerDocument.addEventListener("keydown", (e) => {
    if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      controller.open();
    }
  });
  return controller;
}
