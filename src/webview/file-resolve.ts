/**
 * Pure path-resolution logic for the `open_file` host command
 * (specs/chat-search-filelink-design.md §4.4). Given a candidate path (as
 * produced by `detectPaths` — possibly relative, possibly with its Windows
 * drive prefix, which `detectPaths` keeps) and a priority-ordered list of
 * workspace roots (session cwd first, then workspace folders), returns the first candidate
 * that both stays within its root and satisfies the injected `exists` check.
 *
 * `exists` is injected (rather than calling node:fs directly) so this stays
 * unit-testable without touching the real filesystem; the real caller wires
 * it to `fs.statSync(...).isFile()`.
 */

import * as path from "node:path";

export function resolveWorkspacePath(
  candidatePath: string,
  roots: readonly string[],
  exists: (absPath: string) => boolean,
): string | undefined {
  for (const root of roots) {
    const resolved = path.resolve(root, candidatePath);
    const rel = path.relative(root, resolved);
    // Escapes this root (either via ".." segments, or lands on a different
    // drive/root entirely) — try the next root rather than opening it.
    if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
    if (exists(resolved)) return resolved;
  }
  return undefined;
}
