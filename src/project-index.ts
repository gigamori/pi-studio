// project-index.ts — the single parser for `_projects/index.md` table rows.
//
// LOCKSTEP: this is a port of ai-agent-toolkit
// `plugins/taskflow/scripts/generate_kanban.py::parse_index` (with its
// `INDEX_SEPARATOR_RE` / `INDEX_LINK_RE` / `split_index_row` /
// `unwrap_index_name` helpers). The shared case table lives in
// `plugins/taskflow/tests/test_kanban_parse_index.py::CASES` (C01..C20); a case
// added on either side must be added on the other.
//
// Line splitting is part of that lockstep: `LINE_BREAK_RE` below reproduces
// Python `str.splitlines()`, which the canonical `parse_index` uses. A plain
// `split("\n")` would keep a lone `\r` (and `\v`, `\f`, `\x1c`-`\x1e`, `\x85`,
// U+2028, U+2029) inside one line and drop every row after it.
//
// Pure and vscode-free on purpose: both the chat-side `ProjectSelector` and the
// vscode-free `kanban-data-provider` import it.

/** A parsed `_projects/index.md` data row. */
export interface ProjectIndexRow {
  name: string;
  description: string;
}

/** A row whose WHOLE line is table framing (dashes, colons, pipes, spaces). */
const INDEX_SEPARATOR_RE = /^\|[-\s|:]+\|\s*$/;

/** A cell that is entirely one `[label](href)`. */
const INDEX_LINK_RE = /^\[([^\]]+)\]\([^)]*\)$/;

/**
 * Every boundary Python `str.splitlines()` breaks on. `\r\n` leads so a CRLF
 * pair counts as one break rather than two.
 */
// oxlint-disable-next-line no-control-regex -- the control characters ARE the line boundaries here
const LINE_BREAK_RE = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

/**
 * Split one table row into trimmed cells (rule 3): strip exactly ONE leading
 * and ONE trailing `|` (the GFM outer delimiters), then split on `|`.
 * `|| alpha | d |` therefore has an empty cell 0.
 */
function splitIndexRow(line: string): string[] {
  return line
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((p) => p.trim());
}

/**
 * `[label](href)` → `label` when the cell is entirely one link (rule 4).
 * Any other cell is taken verbatim. Not recursive.
 */
function unwrapIndexName(cell: string): string {
  const m = INDEX_LINK_RE.exec(cell);
  return m ? (m[1] ?? cell).trim() : cell;
}

/**
 * Parse the `_projects/index.md` markdown table into rows.
 *
 * The canonical 6-step rule, in order (applied to each line, where lines are
 * split per `LINE_BREAK_RE` — Python `str.splitlines()` equivalent):
 *   1. trim the line; drop it unless it starts with `|`
 *   2. drop it when the WHOLE line matches `INDEX_SEPARATOR_RE` (a data row
 *      whose Description merely contains `---` is NOT a separator)
 *   3. split into cells per `splitIndexRow`
 *   4. normalize cell 0 per `unwrapIndexName`
 *   5. drop the row when the resulting name is empty or `Project` (checked
 *      AFTER the link unwrap)
 *   6. description = cell 1, or "" when absent — never normalized
 *
 * Duplicates are not collapsed; dedup is the caller's job.
 */
export function parseProjectIndex(text: string): ProjectIndexRow[] {
  const rows: ProjectIndexRow[] = [];
  for (const raw of text.split(LINE_BREAK_RE)) {
    const line = raw.trim();
    if (!line.startsWith("|") || INDEX_SEPARATOR_RE.test(line)) continue;
    const parts = splitIndexRow(line);
    const name = unwrapIndexName(parts[0] ?? "");
    if (name === "" || name === "Project") continue;
    rows.push({ name, description: parts[1] ?? "" });
  }
  return rows;
}
