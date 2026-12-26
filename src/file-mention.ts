/**
 * Pure helpers for the `@` file mention list (no `vscode` import, so they unit-test
 * without the extension host): the exclude glob handed to `findFiles`, the parent folders
 * derived from the scanned paths, and the ranking of those entries against what the user typed
 * after `@`. An entry that ends in `/` is a folder.
 */

import { FILE_SCAN_LIMIT } from "./webview/protocol.ts";

export { FILE_SCAN_LIMIT };

/** Paths returned to the WebView per query. */
export const FILE_RESULT_LIMIT = 100;

const ALWAYS_EXCLUDED = "**/node_modules/**";
const MAX_BRACE_EXPANSION = 64;

type ExcludeSetting = Record<string, unknown> | null | undefined;

function splitTopLevel(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of inner) {
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

/** `a/{b,c}` -> `a/b`, `a/c`. An unbalanced brace is left in the text for the caller to reject. */
function expandBraces(glob: string): string[] {
  const open = glob.indexOf("{");
  if (open < 0) return [glob];
  let depth = 0;
  let close = -1;
  for (let i = open; i < glob.length; i++) {
    if (glob[i] === "{") depth++;
    else if (glob[i] === "}") {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close < 0) return [glob];
  const head = glob.slice(0, open);
  const tail = glob.slice(close + 1);
  const expanded: string[] = [];
  for (const part of splitTopLevel(glob.slice(open + 1, close))) {
    for (const rest of expandBraces(head + part + tail)) {
      expanded.push(rest);
      if (expanded.length > MAX_BRACE_EXPANSION) return expanded;
    }
  }
  return expanded;
}

/**
 * One exclude glob for `findFiles` from `files.exclude` and `search.exclude`. Only entries set to
 * `true` count: a `{ when }` entry depends on a sibling file and cannot be written as a glob.
 * The result is a single brace list, so a glob that carries its own brace group is expanded
 * first and a glob that still has a comma or brace afterwards is skipped.
 */
export function composeExcludePattern(...settings: ExcludeSetting[]): string {
  const globs = new Set<string>([ALWAYS_EXCLUDED]);
  for (const setting of settings) {
    if (setting === null || typeof setting !== "object" || Array.isArray(setting)) continue;
    for (const [glob, enabled] of Object.entries(setting)) {
      if (enabled !== true) continue;
      const expanded = expandBraces(glob);
      if (expanded.length > MAX_BRACE_EXPANSION) continue;
      for (const candidate of expanded) {
        if (candidate === "" || /[,{}]/.test(candidate)) continue;
        globs.add(candidate);
      }
    }
  }
  const list = [...globs];
  return list.length === 1 ? list[0]! : `{${list.join(",")}}`;
}

/**
 * The scanned file paths followed by their parent folders, each folder once and with a trailing
 * `/`. The folders come from the paths alone, so a folder that holds no scanned file (empty,
 * excluded, or past the scan limit) is not offered. A path is cut at every `/` but a leading one:
 * a backslash path has no parent entries.
 */
export function withParentFolders(files: readonly string[]): string[] {
  const folders = new Set<string>();
  for (const file of files) {
    for (let at = file.indexOf("/", 1); at >= 0; at = file.indexOf("/", at + 1)) {
      folders.add(file.slice(0, at + 1));
    }
  }
  return [...files, ...folders];
}

const BOUNDARY = new Set(["/", "-", "_", ".", " "]);

/** Subsequence score of `query` in `text` (both lower-case), or undefined when it is not one. */
function subsequenceScore(text: string, query: string): number | undefined {
  let at = 0;
  let score = 0;
  let previous = -2;
  for (const ch of query) {
    const found = text.indexOf(ch, at);
    if (found < 0) return undefined;
    if (found === 0 || BOUNDARY.has(text[found - 1]!)) score += 10;
    if (found === previous + 1) score += 5;
    previous = found;
    at = found + 1;
  }
  return Math.min(score, 499);
}

function scorePath(path: string, query: string): number | undefined {
  const lower = path.toLowerCase();
  const base = lower.slice(lower.lastIndexOf("/") + 1);
  if (base.startsWith(query)) return 4000;
  if (base.includes(query)) return 3000;
  if (lower.includes(query)) return 2000;
  const inBase = subsequenceScore(base, query);
  if (inBase !== undefined) return 1500 + inBase;
  const inPath = subsequenceScore(lower, query);
  if (inPath !== undefined) return 1000 + inPath;
  return undefined;
}

const isFolder = (entry: string) => entry.endsWith("/");

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** How many folders lie between the first `baseLength` characters of `entry` and its name. */
function depthBelow(entry: string, baseLength: number): number {
  const end = isFolder(entry) ? entry.length - 1 : entry.length;
  let depth = 0;
  for (let i = baseLength; i < end; i++) if (entry[i] === "/") depth++;
  return depth;
}

/**
 * The entries that `query` selects, best first. Up to the last `/` of the query, the query names a
 * folder: only the entries below it are offered, and the rest of the query is ranked inside it. A
 * leading `./` of the query is dropped. An empty rest lists the folder's content, entries directly
 * in it first, then by length and name. Otherwise the rest is ranked as a file-name prefix, a
 * file-name substring, a path substring, a subsequence of the file name, a subsequence of the
 * path; equal scores put a folder before a file, then the shorter entry. When the folder part names
 * no listed folder, nothing is scoped: the whole query is ranked against the whole paths.
 */
export function rankFileMentions(
  entries: readonly string[],
  query: string,
  limit: number = FILE_RESULT_LIMIT,
): string[] {
  const q = (query.startsWith("./") ? query.slice(2) : query).toLowerCase();
  let base = q.slice(0, q.lastIndexOf("/") + 1);
  let rest = q.slice(base.length);
  let inside =
    base === ""
      ? entries
      : entries.filter(
          (entry) =>
            entry.length > base.length && entry.slice(0, base.length).toLowerCase() === base,
        );
  if (base !== "" && inside.length === 0) {
    base = "";
    rest = q.endsWith("/") ? q.slice(0, -1) : q;
    inside = entries;
    if (rest === "") return [];
  }
  if (rest === "") {
    return [...inside]
      .sort(
        (a, b) =>
          depthBelow(a, base.length) - depthBelow(b, base.length) ||
          a.length - b.length ||
          compareText(a, b),
      )
      .slice(0, limit);
  }
  const scored: { entry: string; score: number }[] = [];
  for (const entry of inside) {
    const name = isFolder(entry) ? entry.slice(base.length, -1) : entry.slice(base.length);
    const score = scorePath(name, rest);
    if (score !== undefined) scored.push({ entry, score });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      Number(isFolder(b.entry)) - Number(isFolder(a.entry)) ||
      a.entry.length - b.entry.length ||
      compareText(a.entry, b.entry),
  );
  return scored.slice(0, limit).map((item) => item.entry);
}
