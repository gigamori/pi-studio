/**
 * Pure file-path detection over plain text. Shared by the (a)/(b) linkify pass
 * (markdown-block / plain-text-block text nodes) and the (c) tool-bubble renderer injection
 * (specs/chat-search-filelink-design.md §4.1/§4.3) — single detection
 * implementation so all three surfaces agree on what counts as a path.
 *
 * No DOM/VS Code dependency: callers are responsible for excluding
 * <code>/<pre>/<a> regions before calling this (that exclusion is a DOM
 * concern, not a text concern).
 */

export interface DetectedPath {
  /** The detected path text (as it appears in source, including any leading
   *  `./`, `../` (and a dot that starts the first segment after them), `~/`,
   *  Windows drive prefix like `C:\`, root `/`, or a dot that starts the first
   *  segment). */
  path: string;
  line?: number;
  col?: number;
  /** Offsets into the original text, covering `path` plus any `:line[:col]` suffix. */
  start: number;
  end: number;
}

/**
 * Extensions that make a token path-like. Required for every match — a
 * token with no recognized extension (a bare directory, `Makefile`,
 * `.gitignore`) is never detected in this initial version (2026-07-22
 * decision: conservative — prefer under-detection over false positives).
 */
export const PATH_EXTENSIONS: ReadonlySet<string> = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "mts",
  "cts",
  "json",
  "jsonc",
  "md",
  "mdx",
  "yaml",
  "yml",
  "toml",
  "py",
  "go",
  "rs",
  "java",
  "kt",
  "kts",
  "c",
  "h",
  "cc",
  "cpp",
  "cxx",
  "hpp",
  "hh",
  "cs",
  "rb",
  "php",
  "swift",
  "sh",
  "bash",
  "zsh",
  "ps1",
  "psm1",
  "sql",
  "css",
  "scss",
  "sass",
  "less",
  "html",
  "htm",
  "xml",
  "svg",
  "txt",
  "csv",
  "tsv",
  "ini",
  "cfg",
  "conf",
  "env",
  "lock",
  "gradle",
  "vue",
  "svelte",
  "proto",
  "graphql",
  "gql",
]);

/**
 * The extensions a Restricted access page also links (`DetectPathsOptions.broad`): documents,
 * images, archives and data files, the files a member downloads.
 */
export const BROAD_PATH_EXTENSIONS: ReadonlySet<string> = new Set([
  "xlsx",
  "xls",
  "xlsm",
  "docx",
  "doc",
  "pptx",
  "ppt",
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "zip",
  "gz",
  "tgz",
  "7z",
  "parquet",
  "jsonl",
  "ipynb",
]);

export interface DetectPathsOptions {
  /**
   * A Restricted access page: also the extensions of BROAD_PATH_EXTENSIONS, and words with letters
   * or digits outside ASCII, but such a word only when it stands alone: the character before it
   * and the one after it are the text's start or end, a space, or one of `()[]"'`, the backquote
   * and `「」『』（）`. Japanese has no spaces between words, so a word that does not stand alone may
   * take in the word before it or lose its extension to the word after it; no link is better than
   * a wrong one. A word of ASCII only is detected as without this. Absent: the detection of the
   * VS Code chat and Power access.
   */
  readonly broad?: boolean;
}

// First char must be alnum/underscore (excludes a bare leading separator);
// the rest allows path separators (both `/` and `\` — Windows tool output in
// this codebase commonly uses backslash-separated relative paths) and dots.
const RAW_TOKEN_RE = /[A-Za-z0-9_][A-Za-z0-9_./\\-]*/g;
// The same for any letter or digit (with the marks that combine with them), for the broad option.
const WIDE_TOKEN_RE = /[\p{L}\p{N}_][\p{L}\p{N}\p{M}_./\\-]*/gu;
// What stands on either side of a word with letters outside ASCII that the broad option links.
const WORD_BOUNDARY_RE = /[\s()[\]"'`「」『』（）]/u;
// A leading relative-path prefix ("./", "../", "../../", ...) is not itself
// alnum-initial, so RAW_TOKEN_RE's match starts *after* it; re-attach it when
// present so "./relative/path/foo.py" isn't reported as "relative/path/foo.py".
// A single dot directly before the token (a dot-initial first segment, as in
// "./.claude/x.md") is kept as part of that prefix.
const REL_PREFIX_RE = /(?:\.\.?\/)+$/;
const REL_PREFIX_BOUNDARY_RE = /[A-Za-z0-9_./\\-]/;
// Anchor + leading-dot prefix that RAW_TOKEN_RE cannot start on. At most 4 chars
// (`C:\.`), so only that window before the token is inspected. The prefix is attached
// only when the char before it is in LEFT_BOUNDARY_RE (or the text starts there).
const ANCHOR_PREFIX_WINDOW = 4;
const ANCHOR_PREFIX_RE = /(?:~\/|[A-Za-z]:[\\/]|\/)?\.?$/;
const LEFT_BOUNDARY_RE = /[\s(["'`（「、。：]/;
const TRAILING_DOT_RE = /\.+$/;
const EXT_SHAPE_RE = /^[a-z][a-z0-9]*$/;
const LINE_COL_RE = /^:(\d+)(?::(\d+))?/;

function hasNonAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0x7f) return true;
  return false;
}

/** Whether the text from `start` to `end` has a word boundary (or an end of the text) on each side. */
function standsAlone(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text.charAt(start - 1) : "";
  const after = end < text.length ? text.charAt(end) : "";
  return (
    (before === "" || WORD_BOUNDARY_RE.test(before)) &&
    (after === "" || WORD_BOUNDARY_RE.test(after))
  );
}

export function detectPaths(text: string, options: DetectPathsOptions = {}): DetectedPath[] {
  if (!options.broad) return collectPaths(text, RAW_TOKEN_RE, false);
  const ascii = collectPaths(text, RAW_TOKEN_RE, true);
  const wide = collectPaths(text, WIDE_TOKEN_RE, true).filter(
    (p) => hasNonAscii(p.path) && standsAlone(text, p.start, p.end),
  );
  if (wide.length === 0) return ascii;
  // A word with letters outside ASCII holds the ASCII words inside it: it is the path, not they.
  const outside = ascii.filter((a) => !wide.some((w) => a.start < w.end && w.start < a.end));
  return [...outside, ...wide].sort((a, b) => a.start - b.start);
}

function collectPaths(text: string, tokenRe: RegExp, broad: boolean): DetectedPath[] {
  const results: DetectedPath[] = [];
  tokenRe.lastIndex = 0;
  let match: RegExpExecArray | null;
  // eslint-disable-next-line no-cond-assign
  while ((match = tokenRe.exec(text)) !== null) {
    let matchStart = match.index;
    let raw = match[0];
    let end = matchStart + raw.length;

    let prefixed = false;
    const dotLen = text.charAt(matchStart - 1) === "." ? 1 : 0;
    const prefixMatch = REL_PREFIX_RE.exec(text.slice(0, matchStart - dotLen));
    if (prefixMatch) {
      const prefixStart = matchStart - dotLen - prefixMatch[0].length;
      const before = text.charAt(prefixStart - 1);
      if (!REL_PREFIX_BOUNDARY_RE.test(before)) {
        raw = text.slice(prefixStart, matchStart) + raw;
        matchStart = prefixStart;
        prefixed = true;
      }
    }

    if (!prefixed) {
      const window = text.slice(Math.max(0, matchStart - ANCHOR_PREFIX_WINDOW), matchStart);
      const anchor = ANCHOR_PREFIX_RE.exec(window)![0];
      if (anchor.length > 0) {
        const prefixStart = matchStart - anchor.length;
        if (prefixStart === 0 || LEFT_BOUNDARY_RE.test(text.charAt(prefixStart - 1))) {
          raw = anchor + raw;
          matchStart = prefixStart;
        }
      }
    }

    // Sentence-final period (or run of dots): not part of the path.
    const trimmedLen = raw.length - raw.replace(TRAILING_DOT_RE, "").length;
    if (trimmedLen > 0) {
      raw = raw.slice(0, raw.length - trimmedLen);
      end -= trimmedLen;
    }
    if (raw.length === 0) continue;

    const lastDot = raw.lastIndexOf(".");
    if (lastDot <= 0 || lastDot === raw.length - 1) continue; // no ext, or dot at start/end
    const stem = raw.slice(0, lastDot);
    if (stem.endsWith("/") || stem.endsWith("\\")) continue; // e.g. "src/.ts"
    const ext = raw.slice(lastDot + 1).toLowerCase();
    const known =
      (EXT_SHAPE_RE.test(ext) && PATH_EXTENSIONS.has(ext)) ||
      (broad && BROAD_PATH_EXTENSIONS.has(ext));
    if (!known) continue;

    // Guard: skip tokens immediately following "://" (URL authority/path,
    // e.g. https://example.com/readme.md) — not a workspace file reference.
    if (text.slice(Math.max(0, matchStart - 3), matchStart) === "://") continue;

    let line: number | undefined;
    let col: number | undefined;
    const lc = LINE_COL_RE.exec(text.slice(end));
    if (lc) {
      line = Number(lc[1]);
      if (lc[2] !== undefined) col = Number(lc[2]);
      end += lc[0].length;
    }

    results.push({ path: raw, line, col, start: matchStart, end });
  }
  return results;
}
