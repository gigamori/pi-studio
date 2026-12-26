// Detection of user-written `<pi-studio-env>` blocks in an assembled system prompt. Pure string
// work, shared by the harness extension and the pi-studio-env skill scripts.
import { ENV_TAG_CLOSE } from "./render.ts";

/**
 * An opening tag at the start of a line. The lookahead keeps `<pi-studio-env-other>` from
 * matching. A mention inside a sentence or an indented line does not match; a line-leading tag
 * inside a code fence does. Only the `id` attribute is read (see `classify`).
 */
const OPEN_RE = /^<pi-studio-env(?=[\s/>])([^>]*)>/gm;

/** `env` is the environment block; `policy` is any block carrying another `id`. */
export type BlockKind = "env" | "policy";

export interface EnvBlock {
  /** Text between the opening tag and the first closing tag after it (or the end of the prompt). */
  body: string;
  closed: boolean;
  /** Closed and whitespace-only. An unclosed block always counts as having a body. */
  empty: boolean;
}

export interface EnvDetection {
  blocks: EnvBlock[];
  /** At least one block exists. */
  present: boolean;
  /** At least one block has a body. */
  hasBody: boolean;
}

export interface EnvBlockSpan {
  /** Offset of the opening tag's `<`. */
  start: number;
  /** Offset just after the opening tag. */
  bodyStart: number;
  /** Offset where the body ends: at the closing tag, or the end of the text when unclosed. */
  bodyEnd: number;
  /** Offset just after the closing tag, or the end of the text when unclosed. */
  end: number;
  closed: boolean;
}

export interface ClassifiedBlockSpan extends EnvBlockSpan {
  kind: BlockKind;
  /** The raw `id` value when the opening tag has an `id` attribute; undefined otherwise. */
  id: string | undefined;
}

export interface ClassifiedBlock extends EnvBlock {
  kind: BlockKind;
  id: string | undefined;
}

const ID_ATTR_RE = /(?:^|\s)(id\s*=)/;
const ENV_ID_RE = /^"env"(?=\s|\/|$)/;

/**
 * Presence of `id` is `(^|\s)id\s*=` on the attribute text. No `id`, or exactly `id="env"`, is an
 * environment block; any other `id` (uppercase, single quotes, empty, unquoted, spaced around
 * `=`) is a policy block. Other attributes are ignored.
 */
function classify(attrs: string): { kind: BlockKind; id: string | undefined } {
  const m = ID_ATTR_RE.exec(attrs);
  if (!m) return { kind: "env", id: undefined };
  const rest = attrs.slice(m.index + m[0].length);
  const quoted = /^\s*(?:"([^"]*)"|'([^']*)')/.exec(rest);
  const id = quoted ? (quoted[1] ?? quoted[2] ?? "") : (/^\s*([^\s/>]*)/.exec(rest)?.[1] ?? "");
  const exact = m[1] === "id=" && ENV_ID_RE.test(rest);
  return { kind: exact ? "env" : "policy", id };
}

/**
 * Scans left to right: a block ends at the first closing tag after its opening tag and the next
 * search resumes after that closing tag, so blocks never overlap. An unclosed block runs to the
 * end of the text, which absorbs any later opening tag. The extent does not depend on the kind.
 * Returns every block, environment and policy, in order.
 */
export function locateBlocks(text: string): ClassifiedBlockSpan[] {
  const spans: ClassifiedBlockSpan[] = [];
  const re = new RegExp(OPEN_RE.source, OPEN_RE.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const bodyStart = m.index + m[0].length;
    const { kind, id } = classify(m[1] ?? "");
    const closeAt = text.indexOf(ENV_TAG_CLOSE, bodyStart);
    if (closeAt === -1) {
      spans.push({
        start: m.index,
        bodyStart,
        bodyEnd: text.length,
        end: text.length,
        closed: false,
        kind,
        id,
      });
      break;
    }
    const end = closeAt + ENV_TAG_CLOSE.length;
    spans.push({ start: m.index, bodyStart, bodyEnd: closeAt, end, closed: true, kind, id });
    re.lastIndex = end;
  }
  return spans;
}

/** The environment blocks only; policy blocks are returned by `locateBlocks`. */
export function locateEnvBlocks(text: string): EnvBlockSpan[] {
  return locateBlocks(text)
    .filter((span) => span.kind === "env")
    .map(({ start, bodyStart, bodyEnd, end, closed }) => ({
      start,
      bodyStart,
      bodyEnd,
      end,
      closed,
    }));
}

/** Every block, environment and policy, with its kind and raw `id`. */
export function detectBlocks(systemPrompt: string): ClassifiedBlock[] {
  return locateBlocks(systemPrompt).map((span) => {
    const body = systemPrompt.slice(span.bodyStart, span.bodyEnd);
    const { kind, id } = span;
    return span.closed
      ? { body, closed: true, empty: body.trim() === "", kind, id }
      : { body, closed: false, empty: false, kind, id };
  });
}

/** Environment blocks only: a prompt holding only policy blocks reports no tag. */
export function detectEnvBlocks(systemPrompt: string): EnvDetection {
  const blocks: EnvBlock[] = detectBlocks(systemPrompt)
    .filter((b) => b.kind === "env")
    .map(({ body, closed, empty }) => ({ body, closed, empty }));
  return {
    blocks,
    present: blocks.length > 0,
    hasBody: blocks.some((b) => !b.empty),
  };
}

/** Whether any environment block's body contains `text` verbatim. */
export function bodiesContain(detection: EnvDetection, text: string): boolean {
  return detection.blocks.some((b) => b.body.includes(text));
}
