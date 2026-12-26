/**
 * Measures how many mermaid art cells fit in the transcript column, for
 * `createMermaidTransformer`'s `getColumns` (pi-web-ui's transformer slot does
 * not pass a width). A count above 0 is cached; a ResizeObserver on the root
 * element drops the cache, and when the count changes the transcript is
 * re-rendered so a diagram drawn as its fence at one width is redrawn at the new
 * one. A count of 0 (nothing laid out yet, or a hidden panel) is never cached:
 * the next call measures again, and one animation frame later the meter measures
 * again itself and re-renders if the column has appeared.
 */
import { columnsFor } from "./mermaid-transform.ts";

const PROBE_CELLS = 40;
// A box-drawing character: the art is made of these, and the fallback font that
// supplies them can be wider than the inline code font's ASCII.
const PROBE_TEXT = "─".repeat(PROBE_CELLS);
// pi-web-ui's AssistantMessage puts its parts in a `px-4` column.
const BODY_BLOCK_SELECTOR = "assistant-message .px-4 > markdown-block";

/** Ask each transcript message (and expanded thinking) to render again. */
export function rerenderTranscript(doc: Document): void {
  for (const el of Array.from(doc.querySelectorAll("assistant-message, thinking-block"))) {
    (el as HTMLElement & { requestUpdate?: () => void }).requestUpdate?.();
  }
}

function px(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

export function createMermaidColumnMeter(doc: Document, onChange: () => void): () => number {
  let probe: HTMLElement | undefined;
  let cached: number | undefined;
  let lastReturned: number | undefined;
  let retryScheduled = false;

  function probeCode(): HTMLElement {
    if (!probe || !probe.isConnected) {
      probe = doc.createElement("div");
      probe.className = "markdown-content";
      probe.setAttribute("aria-hidden", "true");
      probe.style.cssText =
        "position:absolute;left:-10000px;top:0;visibility:hidden;pointer-events:none;white-space:pre;";
      const code = doc.createElement("code");
      code.textContent = PROBE_TEXT;
      probe.appendChild(code);
      doc.body.appendChild(probe);
    }
    return probe.firstElementChild as HTMLElement;
  }

  function textColumnWidth(): number {
    const block = doc.querySelector(BODY_BLOCK_SELECTOR) as HTMLElement | null;
    if (block && block.clientWidth > 0) return block.clientWidth;
    // No laid-out message yet: the message list less the column's px-4 padding.
    const list = doc.querySelector("message-list") as HTMLElement | null;
    if (!list || list.clientWidth <= 0) return 0;
    const rem = px(doc.defaultView?.getComputedStyle(doc.documentElement).fontSize ?? "") || 16;
    return list.clientWidth - 2 * rem;
  }

  function measure(): number {
    const view = doc.defaultView;
    if (!view) return 0;
    const code = probeCode();
    const style = view.getComputedStyle(code);
    const padding = px(style.paddingLeft) + px(style.paddingRight);
    const cellWidth = (code.getBoundingClientRect().width - padding) / PROBE_CELLS;
    return columnsFor(textColumnWidth(), padding, cellWidth);
  }

  const Observer = doc.defaultView?.ResizeObserver;
  if (Observer) {
    new Observer(() => {
      cached = undefined;
      if (lastReturned === undefined) return;
      const next = measure();
      if (next > 0) cached = next;
      if (next !== lastReturned) onChange();
    }).observe(doc.documentElement);
  }

  function retryLater(): void {
    const view = doc.defaultView;
    if (retryScheduled || !view?.requestAnimationFrame) return;
    retryScheduled = true;
    view.requestAnimationFrame(() => {
      retryScheduled = false;
      if (cached !== undefined) return;
      const next = measure();
      if (next > 0) {
        cached = next;
        onChange();
      }
    });
  }

  return () => {
    const columns = cached ?? measure();
    if (columns > 0) cached = columns;
    else retryLater();
    lastReturned = columns;
    return columns;
  };
}
