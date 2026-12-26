/**
 * Host side of extension markdown transformers (`pi.registerMarkdownTransformer`).
 *
 * The transformers exist only in the extension host and the webview cannot call them, so the
 * host runs them on the assistant parts of the messages it sends and attaches each result that
 * differs from the text as `markdownOverrides`. The webview's markdown slot looks a part up by
 * its original text (`src/webview/markdown-overrides.ts`). The messages themselves are not
 * changed: copy and the session file keep the original text.
 *
 * `applyMarkdownTransformers` is copied from pi v1.5.2
 * `packages/coding-agent/src/modes/interactive/components/markdown-transform.ts`
 * (`applyMarkdownTransformers`, not exported): the transformers run in order on the previous
 * output, a throw keeps the current text and moves on, and a result that is not a string is
 * dropped. Unlike pi, a text part with only whitespace is skipped, as pi-web-ui skips it.
 * Drift check: compare the function with the lines named by its PARITY SOURCE comment, ignoring
 * whitespace.
 */
import type {
  MarkdownTransformContext,
  MarkdownTransformer,
} from "@earendil-works/pi-coding-agent";
import type { MarkdownOverride } from "./webview/protocol.ts";

/** What a host fills in `availableWidth` with until a face reports its column count. */
export const DEFAULT_MARKDOWN_COLUMNS = 80;

// PARITY SOURCE: pi coding-agent modes/interactive/components/markdown-transform.ts
// applyMarkdownTransformers (v1.5.2 :19-36).
export function applyMarkdownTransformers(
  markdown: string,
  context: MarkdownTransformContext,
  transformers: readonly MarkdownTransformer[],
): string {
  let transformedMarkdown = markdown;
  for (const transformer of transformers) {
    try {
      const transformed = transformer(transformedMarkdown, context);
      if (typeof transformed === "string") {
        transformedMarkdown = transformed;
      }
    } catch {
      // Keep the current Markdown and continue with the next transformer.
    }
  }
  return transformedMarkdown;
}

/**
 * `markdown` after the transformers, for a document the host sends whole as the `changelog`
 * surface: `/changelog` and the "Extension Updates" card, as pi runs its transformers on its own
 * `/changelog` and extension-update notice. The document is not a message, so nothing is attached
 * for the webview's slot: the host sends the result as the document's text, which
 * `<markdown-block>` escapes as it does a message. No transformers gives `markdown` itself.
 */
export function transformMarkdownDocument(
  transformers: readonly MarkdownTransformer[],
  markdown: string,
  availableWidth: number,
): string {
  if (transformers.length === 0) return markdown;
  return applyMarkdownTransformers(
    markdown,
    { messageType: "changelog", isStreaming: false, availableWidth },
    transformers,
  );
}

/** The part of a session this module reads: the runner's transformers, in extension load order. */
export interface MarkdownTransformerSource {
  extensionRunner?: { getMarkdownTransformers?: () => MarkdownTransformer[] };
}

/** The transformers of `session`'s extensions; empty when there are none or the session has no runner. */
export function markdownTransformersOf(
  session: MarkdownTransformerSource | undefined,
): MarkdownTransformer[] {
  return session?.extensionRunner?.getMarkdownTransformers?.() ?? [];
}

export interface MarkdownOverrideOptions {
  /** True for a message still being streamed. */
  isStreaming: boolean;
  /** Columns the transcript holds, from the face that shows the session. */
  availableWidth: number;
  /** The id and ISO timestamp of the session entry behind `message`; history only. */
  identify?: (message: Record<string, unknown>) => { messageId?: string; timestamp?: string };
}

function partOf(part: unknown): { type: MarkdownOverride["type"]; source: string } | undefined {
  if (typeof part !== "object" || part === null) return undefined;
  const p = part as { type?: unknown; text?: unknown; thinking?: unknown };
  if (p.type === "text" && typeof p.text === "string") {
    return { type: "assistant", source: p.text };
  }
  if (p.type === "thinking" && typeof p.thinking === "string") {
    return { type: "assistant-thinking", source: p.thinking };
  }
  return undefined;
}

/**
 * Run `transformers` on the text and thinking parts of the assistant messages in `messages` and
 * return the parts whose text changed, once per distinct (type, text). No transformers, or no
 * change, gives an empty list.
 */
export function collectMarkdownOverrides(
  transformers: readonly MarkdownTransformer[],
  messages: readonly unknown[],
  options: MarkdownOverrideOptions,
): MarkdownOverride[] {
  if (transformers.length === 0) return [];
  const overrides: MarkdownOverride[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    if (typeof message !== "object" || message === null) continue;
    const record = message as Record<string, unknown>;
    if (record.role !== "assistant" || !Array.isArray(record.content)) continue;
    const identity = options.identify?.(record) ?? {};
    for (const raw of record.content) {
      const part = partOf(raw);
      if (!part || part.source.trim() === "") continue;
      const key = `${part.type}\u0000${part.source}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const display = applyMarkdownTransformers(
        part.source,
        {
          messageType: part.type,
          isStreaming: options.isStreaming,
          availableWidth: options.availableWidth,
          messageId: identity.messageId,
          timestamp: identity.timestamp,
        },
        transformers,
      );
      if (display !== part.source) {
        overrides.push({ type: part.type, source: part.source, display });
      }
    }
  }
  return overrides;
}
