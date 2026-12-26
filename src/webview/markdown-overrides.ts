/**
 * Webview side of extension markdown transformers. The host runs them (they exist only there,
 * see `src/markdown-overrides.ts`) and sends each changed part beside its message as
 * `markdownOverrides`. This store keeps them, and `withMarkdownOverrides` puts them in front of
 * pi-web-ui's markdown slot: the slot is called with the part's original text, so the lookup is by
 * message type and text, and the original text is used when nothing was sent for it.
 *
 * An entry from a streaming event is kept apart: every delta has a new text, so those entries are
 * replaced by the next streaming event instead of pushing the entries of finished messages out.
 * The store holds one entry per (type, text), whatever session sent it: two sessions with the
 * same text and different transformers show whichever result came last.
 */
import type { MarkdownTransformer } from "@gigamori/pi-web-ui";
import type { MarkdownOverride } from "./protocol.ts";

/** Entries kept for finished messages and history; the oldest are dropped first. */
export const MARKDOWN_OVERRIDE_LIMIT = 512;

export interface MarkdownOverrideStore {
  /**
   * Remember the overrides one event carried. A streaming event replaces what earlier streaming
   * events left; any other event adds to the finished entries. No list (the session has no
   * transformer, or nothing changed) adds nothing.
   */
  ingest(overrides: readonly MarkdownOverride[] | undefined, streaming: boolean): void;
  /** The displayed text for a part, or undefined when the host sent none. */
  lookup(type: MarkdownOverride["type"], source: string, streaming: boolean): string | undefined;
}

function keyOf(type: string, source: string): string {
  return `${type}\u0000${source}`;
}

export function createMarkdownOverrideStore(
  limit: number = MARKDOWN_OVERRIDE_LIMIT,
): MarkdownOverrideStore {
  const finished = new Map<string, string>();
  let streamed = new Map<string, string>();
  return {
    ingest(overrides, streaming) {
      if (streaming) {
        streamed = new Map((overrides ?? []).map((o) => [keyOf(o.type, o.source), o.display]));
        return;
      }
      for (const o of overrides ?? []) {
        const key = keyOf(o.type, o.source);
        finished.delete(key);
        finished.set(key, o.display);
      }
      while (finished.size > limit) {
        const oldest = finished.keys().next();
        if (oldest.done) break;
        finished.delete(oldest.value);
      }
    },
    lookup(type, source, streaming) {
      const key = keyOf(type, source);
      return streaming
        ? (streamed.get(key) ?? finished.get(key))
        : (finished.get(key) ?? streamed.get(key));
    },
  };
}

/** The store the transcript reads. `AgentProxy` fills it from the events that carry overrides. */
export const markdownOverrides: MarkdownOverrideStore = createMarkdownOverrideStore();

/** A slot function that looks the host's result up first, then runs `next` on it. */
export function withMarkdownOverrides(
  store: MarkdownOverrideStore,
  next?: MarkdownTransformer,
): MarkdownTransformer {
  return (markdown, context) => {
    const display = store.lookup(context.messageType, markdown, context.isStreaming) ?? markdown;
    return next ? next(display, context) : display;
  };
}
