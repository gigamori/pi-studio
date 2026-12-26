/**
 * (a)/(b) linkify pass — turns file-path-shaped text inside message-body blocks
 * (specs/chat-search-filelink-design.md §4.2) into clickable
 * `data-path`/`data-line`/`data-col` spans that `file-link-click.ts` resolves
 * on click.
 *
 * Kept out of the direct-Lit-binding zone entirely (tool bubbles are handled
 * separately in renderers.ts per B6-1 — see §4.3) since post-hoc DOM mutation
 * there would corrupt Lit's ChildPart bookkeeping (review F1).
 */

import { LINK_TARGET_CLASS } from "./link-targets.ts";
import { detectPaths, type DetectPathsOptions } from "./path-detect.ts";

export const FILE_LINK_CLASS = "pi-file-link";

/**
 * Message-body zones whose light DOM is safe to post-process: mini-lit's
 * `<markdown-block>` (unsafeHTML output) and pi-web-ui's `<plain-text-block>`
 * (imperative textContent, used for sent user messages). Neither tracks its
 * children through a lit-html ChildPart, which is what makes span replacement
 * safe here — unlike the tool-bubble zone described above.
 */
const LINKIFY_ZONE_SELECTOR = "markdown-block, plain-text-block";

/**
 * Text-node ancestors that must never be linkified: existing links, raw
 * `<pre>` blocks, (idempotency, F4) our own previously-inserted link
 * spans, and the shown link targets (link-targets.ts), which stay plain text
 * as pi prints them. `<code>` (inline single-backtick spans) is deliberately NOT
 * excluded: mini-lit's MarkdownBlock renders fenced ``` blocks as a
 * `<code-block>` custom element with base64-encoded content (never light-DOM
 * text this TreeWalker sees), so in practice the only `<code>` this
 * exclusion would hit is inline code — and assistant replies routinely
 * backtick-wrap filenames (e.g. "see `config.ts`"), which is exactly the
 * text that should link. Excluding it silently broke the file-path case
 * (only user-message text, never natural assistant phrasing, got linked).
 */
const EXCLUDED_ANCESTOR_SELECTOR = `a, pre, .${FILE_LINK_CLASS}, .${LINK_TARGET_CLASS}`;

function acceptTextNode(node: Node): number {
  const parent = (node as Text).parentElement;
  if (!parent) return NodeFilter.FILTER_REJECT;
  if (parent.closest(EXCLUDED_ANCESTOR_SELECTOR)) return NodeFilter.FILTER_REJECT;
  return NodeFilter.FILTER_ACCEPT;
}

function replaceTextNodeWithLinks(textNode: Text, options: DetectPathsOptions): void {
  const text = textNode.data;
  const paths = detectPaths(text, options);
  if (paths.length === 0) return;

  const doc = textNode.ownerDocument;
  const frag = doc.createDocumentFragment();
  let cursor = 0;
  for (const p of paths) {
    if (p.start > cursor) frag.appendChild(doc.createTextNode(text.slice(cursor, p.start)));
    const span = doc.createElement("span");
    span.className = FILE_LINK_CLASS;
    span.setAttribute("data-path", p.path);
    if (p.line !== undefined) span.setAttribute("data-line", String(p.line));
    if (p.col !== undefined) span.setAttribute("data-col", String(p.col));
    span.textContent = text.slice(p.start, p.end);
    frag.appendChild(span);
    cursor = p.end;
  }
  if (cursor < text.length) frag.appendChild(doc.createTextNode(text.slice(cursor)));
  textNode.replaceWith(frag);
}

/**
 * Linkify one message-body block's current text content in place.
 * Idempotent (safe to call repeatedly on the same, unchanged block — already
 * -linkified spans are excluded by the TreeWalker filter) and a no-op while
 * the block is part of an in-flight streaming message (F2: streaming skip —
 * re-linkified once the message lands in the stable list and this function
 * is called again by the observer). `options` choose what counts as a path
 * (path-detect.ts; a Restricted access page passes `broad`).
 */
export function linkifyBlock(block: Element, options: DetectPathsOptions = {}): void {
  if (block.closest("streaming-message-container")) return;

  const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
    acceptNode: acceptTextNode,
  });
  const textNodes: Text[] = [];
  let n: Node | null;
  // eslint-disable-next-line no-cond-assign
  while ((n = walker.nextNode())) textNodes.push(n as Text);
  for (const textNode of textNodes) replaceTextNodeWithLinks(textNode, options);
}

/**
 * Find and linkify the block that `node` belongs to (self or any ancestor —
 * review F1: a MutationRecord's addedNodes are often *inside* an already-
 * mounted block, e.g. Lit patching a subset of children rather than replacing
 * the whole block, so descendant-only lookup misses them), plus every block at
 * or below `node` for the case where a whole new block (or a container of
 * blocks) was added.
 */
function linkifySubtree(node: Node, options: DetectPathsOptions): void {
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as Element;
  const ancestorBlock = el.closest(LINKIFY_ZONE_SELECTOR);
  if (ancestorBlock) {
    linkifyBlock(ancestorBlock, options);
    return;
  }
  for (const block of Array.from(el.querySelectorAll(LINKIFY_ZONE_SELECTOR))) {
    linkifyBlock(block, options);
  }
}

export interface LinkifyController {
  disconnect(): void;
}

/**
 * Install the linkify pass over `root`'s subtree: an initial pass over
 * whatever is already there, then a MutationObserver that re-linkifies newly
 * added/changed block content as messages stream in and complete.
 *
 * Re-entrancy guard (F4): our own `replaceTextNodeWithLinks` mutations happen
 * with the observer disconnected, so they never re-trigger this callback —
 * observation resumes only after the batch is fully applied. `options` are
 * passed to every detection (see `linkifyBlock`).
 */
export function installLinkify(root: Element, options: DetectPathsOptions = {}): LinkifyController {
  const observer = new MutationObserver((records) => {
    observer.disconnect();
    try {
      for (const record of records) {
        for (const added of Array.from(record.addedNodes)) linkifySubtree(added, options);
        if (record.type === "characterData" && record.target.parentElement) {
          linkifySubtree(record.target.parentElement, options);
        }
      }
    } finally {
      observer.observe(root, { childList: true, subtree: true, characterData: true });
    }
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true });

  linkifySubtree(root, options);

  return { disconnect: () => observer.disconnect() };
}
