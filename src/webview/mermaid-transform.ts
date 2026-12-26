/**
 * Transcript mermaid: rewrites top-level mermaid code fences in assistant
 * markdown into Unicode box-drawing art (`lovely-mermaid`), one inline code span
 * per diagram row. Registered in pi-web-ui's markdown transformer slot
 * (`setMarkdownTransformer`), which runs right before `<markdown-block>`.
 *
 * Ported from pi's `modes/interactive/components/mermaid.ts`, with these
 * differences:
 * - the width comes from `getColumns` (the slot has no `availableWidth`); an
 *   unknown width (0 / NaN) keeps the fence until the next render
 * - expanded thinking is drawn too (pi skips `assistant-thinking`)
 * - fence languages and the size limit follow VS Code's `markdown-mermaid.languages`
 *   / `markdown-mermaid.maxTextSize`; the mode follows pi's `markdown.mermaid`
 * - spaces become U+00A0: HTML inline code collapses runs of spaces
 * - each fence is drawn in its own try/catch: a failure keeps that fence as written
 * - a row is `toAnsi` output (colors, OSC 8 links on label text only, as pi does) after
 *   `MERMAID_ROW_MARK`; `mermaid-ansi.ts` turns such a `<code>` into colored nodes after
 *   `<markdown-block>` renders it
 *
 * Copy reads `message.content`, not the rendered text (see `extractMessageMarkdown`).
 */
import type { MarkdownTransformer } from "@gigamori/pi-web-ui";
import { type MermaidArt, render as renderMermaid, toAnsi } from "lovely-mermaid";
import { Marked, type Token } from "marked";

export type MermaidRenderingMode = "off" | "final" | "streaming";

/**
 * Starts the inline code of every diagram row, so the DOM pass (`mermaid-ansi.ts`) knows which
 * `<code>` holds `toAnsi` output. A private-use character: no text the transformer leaves alone
 * starts with it unless a model writes it.
 */
export const MERMAID_ROW_MARK = "\uE000";

/** The SGR and OSC 8 sequences `toAnsi` writes. */
// oxlint-disable-next-line no-control-regex -- the escape sequences are what is matched
const ANSI_SEQUENCE = /\x1b\[[0-9;]*m|\x1b\]8;[^\x07\x1b]*(?:\x1b\\|\x07)/g;

export interface MermaidSettings {
  /** pi's `markdown.mermaid`. */
  mode: MermaidRenderingMode;
  /** VS Code's `markdown-mermaid.languages`, lower-cased. */
  languages: string[];
  /** VS Code's `markdown-mermaid.maxTextSize`: longer sources stay as written. */
  maxTextSize: number;
}

export const DEFAULT_MERMAID_SETTINGS: Readonly<MermaidSettings> = Object.freeze({
  mode: "streaming",
  languages: ["mermaid"],
  maxTextSize: 50000,
});

const MODES: readonly MermaidRenderingMode[] = ["off", "final", "streaming"];

/** Read the `mermaid` field of `ui_config`; anything missing or malformed takes the default. */
export function readMermaidSettings(raw: unknown): MermaidSettings {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mode = MODES.includes(value.mode as MermaidRenderingMode)
    ? (value.mode as MermaidRenderingMode)
    : DEFAULT_MERMAID_SETTINGS.mode;
  const languages = Array.isArray(value.languages)
    ? value.languages
        .filter((l): l is string => typeof l === "string")
        .map((l) => l.trim().toLowerCase())
        .filter((l) => l !== "")
    : [...DEFAULT_MERMAID_SETTINGS.languages];
  const maxTextSize =
    typeof value.maxTextSize === "number" &&
    Number.isFinite(value.maxTextSize) &&
    value.maxTextSize > 0
      ? value.maxTextSize
      : DEFAULT_MERMAID_SETTINGS.maxTextSize;
  return { mode, languages, maxTextSize };
}

/** Whole art cells that fit in a text column of `textWidth` px; 0 when nothing is measurable. */
export function columnsFor(textWidth: number, codePadding: number, cellWidth: number): number {
  if (!(textWidth > 0) || !(cellWidth > 0)) return 0;
  return Math.max(0, Math.floor((textWidth - Math.max(0, codePadding)) / cellWidth));
}

export interface MermaidTransformerOptions {
  getSettings: () => MermaidSettings;
  /** Art cells the transcript column holds right now. */
  getColumns: () => number;
  /** Defaults to `lovely-mermaid`'s `render`. */
  render?: (source: string) => MermaidArt | null;
}

// Own instance: mini-lit adds its math extensions to the global `marked` on every render.
const lexer = new Marked();

function fenceLanguage(token: Token): string | undefined {
  if (token.type !== "code") return undefined;
  return (token as { lang?: string }).lang?.trim().split(/\s+/, 1)[0]?.toLowerCase();
}

function codeSpan(line: string): string {
  // A blank line gets a no-break space so the span still has height.
  const content = line || "\u00a0";
  // CommonMark: the delimiter must be a backtick run longer than any run inside;
  // a space pads a leading/trailing backtick and is stripped when rendered.
  const longest = Math.max(0, ...Array.from(content.matchAll(/`+/g), (m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  const padding = content.startsWith("`") || content.endsWith("`") ? " " : "";
  return `${fence}${padding}${content}${padding}${fence}`;
}

/**
 * U+00A0 keeps the columns of an art row (HTML collapses runs of plain spaces in inline code).
 * Only the text's spaces: a space in an OSC 8 URL stays one.
 */
function keepColumnsOutsideSequences(line: string): string {
  let out = "";
  let last = 0;
  for (const match of line.matchAll(ANSI_SEQUENCE)) {
    out += line.slice(last, match.index).replace(/ /g, "\u00a0") + match[0];
    last = match.index + match[0].length;
  }
  return out + line.slice(last).replace(/ /g, "\u00a0");
}

/** The rows as `toAnsi` lines. Only label text links (pi's `mermaid.ts`), not the box around it. */
function styledRows(art: MermaidArt): string[] {
  const labelLinks: MermaidArt = {
    ...art,
    styled: art.styled.map((row) =>
      row.map((span) => {
        if (span.href === undefined || span.role === "text") return span;
        const unlinked = { ...span };
        delete unlinked.href;
        return unlinked;
      }),
    ),
  };
  return toAnsi(labelLinks);
}

function styledRowSpan(row: string): string {
  const text = keepColumnsOutsideSequences(row);
  // A blank row keeps a no-break space so the span still has height once the mark is removed.
  return codeSpan(`${MERMAID_ROW_MARK}${text.replace(ANSI_SEQUENCE, "") === "" ? "\u00a0" : text}`);
}

export function createMermaidTransformer(options: MermaidTransformerOptions): MarkdownTransformer {
  const render = options.render ?? renderMermaid;
  return (markdown, context) => {
    const settings = options.getSettings();
    if (settings.mode === "off" || (context.isStreaming && settings.mode !== "streaming")) {
      return markdown;
    }
    // Runs on every streamed token: return the input itself unless a language name occurs.
    const lower = markdown.toLowerCase();
    if (!settings.languages.some((l) => lower.includes(l))) return markdown;

    const tokens = lexer.lexer(markdown);
    let changed = false;
    const out = tokens.map((token) => {
      const lang = fenceLanguage(token);
      if (lang === undefined || !settings.languages.includes(lang)) return token.raw;
      const source = (token as { text: string }).text;
      if (source.length > settings.maxTextSize) return token.raw;
      let art: MermaidArt | null;
      try {
        art = render(source);
      } catch {
        return token.raw;
      }
      if (!art) return token.raw;
      const columns = options.getColumns();
      if (!(columns > 0) || art.width > columns) return token.raw;
      changed = true;
      if (!context.isStreaming && art.warnings.length > 0) {
        const suffix = art.warnings.length > 1 ? ` (+${art.warnings.length - 1} more)` : "";
        const warning = `Mermaid diagram not rendered: ${art.warnings[0]}${suffix}`;
        return `${token.raw.replace(/\n*$/, "\n")}\n${codeSpan(warning)}\n\n`;
      }
      // Blank lines around the rows keep neighbouring paragraphs from joining them;
      // hard breaks keep every row on its own line.
      return `\n${styledRows(art).map(styledRowSpan).join("  \n")}\n\n`;
    });
    return changed ? out.join("") : markdown;
  };
}
