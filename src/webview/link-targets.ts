/**
 * Link targets: pi's `markdown.showLinkUrls` for the transcript. While the setting is on, a
 * Markdown link whose text is not its address gets its target after it, as ` (<target>)` in a
 * plain, dim, non-clickable `<span>` (pi's TUI prints it the same way, after the hyperlink and
 * outside it).
 *
 * pi shows the target when the setting is on or the link is not clickable. Here a link is
 * clickable when the transcript renders it as an `<a href>` inside a `<markdown-block>`, which
 * every marked link is, so in practice a target shows only while the setting is on. No href is
 * classified and nothing is looked up: what a click on a link does is not this pass's business.
 *
 * Same zone and rules as the linkify pass (linkify.ts): `<markdown-block>` light DOM only, blocks
 * of a streaming message skipped until the message lands, idempotent, and the pass's own
 * mutations made with its observer disconnected. Install it on the transcript root only: the
 * overlay cards (/btw, the changelog) sit outside it and show no targets.
 */

export const LINK_TARGET_CLASS = "pi-link-target";

const BLOCK_SELECTOR = "markdown-block";

/** Whether targets are shown: the face's copy of `ui_config.showLinkUrls` (off until told). */
let shown = false;

/** The value a `ui_config` carries: on only for `true`. */
export function readShowLinkUrls(msg: { showLinkUrls?: unknown } | undefined): boolean {
  return msg?.showLinkUrls === true;
}

/** `decodeURI`, or the input unchanged when it cannot be decoded. */
function safeDecodeURI(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

/** A link the transcript renders as an `<a href>` in a `<markdown-block>` counts as clickable. */
function isClickableForTarget(anchor: Element): boolean {
  return anchor.hasAttribute("href") && anchor.closest(BLOCK_SELECTOR) !== null;
}

/**
 * pi's rule: `(!clickable || showLinkUrls) && text !== href && "mailto:" + text !== href`.
 * `href` is the attribute as marked wrote it (percent-encoded), so a text equal to its decoded
 * form also counts as the address.
 */
function targetOf(anchor: Element): string | undefined {
  const href = anchor.getAttribute("href");
  if (href === null) return undefined;
  if (isClickableForTarget(anchor) && !shown) return undefined;
  const text = anchor.textContent ?? "";
  const decoded = safeDecodeURI(href);
  if (text === href || text === decoded || `mailto:${text}` === href) return undefined;
  return decoded;
}

function hasTarget(anchor: Element): boolean {
  const next = anchor.nextSibling;
  return next instanceof Element && next.classList.contains(LINK_TARGET_CLASS);
}

/** Add the targets of one block's links. A no-op while the block streams. */
export function applyLinkTargets(block: Element): void {
  if (block.closest("streaming-message-container")) return;
  for (const anchor of Array.from(block.querySelectorAll("a[href]"))) {
    if (hasTarget(anchor)) continue;
    const target = targetOf(anchor);
    if (target === undefined) continue;
    const span = anchor.ownerDocument.createElement("span");
    span.className = LINK_TARGET_CLASS;
    span.textContent = ` (${target})`;
    anchor.after(span);
  }
}

function applySubtree(node: Node): void {
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as Element;
  const ancestorBlock = el.closest(BLOCK_SELECTOR);
  if (ancestorBlock) {
    applyLinkTargets(ancestorBlock);
    return;
  }
  for (const block of Array.from(el.querySelectorAll(BLOCK_SELECTOR))) applyLinkTargets(block);
}

/** The installed passes, so a change of the setting runs with their observers disconnected. */
const installed = new Set<{ pause(run: () => void): void }>();

function withObserversPaused(run: () => void): void {
  let next = run;
  for (const pass of installed) {
    const inner = next;
    next = () => pass.pause(inner);
  }
  next();
}

/**
 * Show or hide every target under `root`. Turning it off removes the spans; turning it on adds
 * them to the finished blocks. The blocks are not rendered again.
 */
export function setLinkTargetsShown(root: Element, on: boolean): void {
  if (on === shown) return;
  shown = on;
  withObserversPaused(() => {
    if (on) {
      applySubtree(root);
    } else {
      for (const span of Array.from(root.querySelectorAll(`.${LINK_TARGET_CLASS}`))) span.remove();
    }
  });
}

export interface LinkTargetsController {
  disconnect(): void;
}

/**
 * Install the pass over `root`'s subtree: an initial pass, then a MutationObserver that adds the
 * targets of blocks as they render and land. Its own insertions happen with the observer
 * disconnected, so they never re-trigger it.
 */
export function installLinkTargets(root: Element): LinkTargetsController {
  const options: MutationObserverInit = { childList: true, subtree: true, characterData: true };
  const pause = (run: () => void): void => {
    observer.disconnect();
    try {
      run();
    } finally {
      observer.observe(root, options);
    }
  };
  const observer = new MutationObserver((records) => {
    pause(() => {
      for (const record of records) {
        for (const added of Array.from(record.addedNodes)) applySubtree(added);
        if (record.type === "characterData" && record.target.parentElement) {
          applySubtree(record.target.parentElement);
        }
      }
    });
  });
  const pass = { pause };
  installed.add(pass);
  observer.observe(root, options);
  applySubtree(root);
  return {
    disconnect: () => {
      installed.delete(pass);
      observer.disconnect();
    },
  };
}
