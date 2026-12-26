import * as nodeFs from "node:fs";
import {
  WORKTREE_BINDING_CUSTOM_TYPE,
  readBindingEntry,
  type WorktreeBindingData,
} from "./worktree-binding-core.ts";

// Leaf module: no `vscode` import. Reads the binding of a session that is not loaded (a restored
// tab that has not been opened yet) from its session file, so its tab can show the binding.

/** The file-system reads this makes, replaceable by a test. */
export interface SessionFileIo {
  stat(path: string): { mtimeMs: number; size: number };
  readFile(path: string): string;
}

const defaultSessionFileIo: SessionFileIo = {
  stat: (path) => nodeFs.statSync(path),
  readFile: (path) => nodeFs.readFileSync(path, "utf8"),
};

interface CacheEntry {
  mtimeMs: number;
  size: number;
  data: WorktreeBindingData | undefined;
}

const CACHE_LIMIT = 256;
const cache = new Map<string, CacheEntry>();

/**
 * The binding the session file at `sessionPath` gives: the last `pi-studio-worktree` entry of the
 * file (the same rule as `readSessionBinding`). `undefined` when the file has none or cannot be
 * read. The result is remembered by path, mtime and size, so a file nobody writes is read once.
 */
export function readSessionFileBinding(
  sessionPath: string,
  io: SessionFileIo = defaultSessionFileIo,
): WorktreeBindingData | undefined {
  try {
    const stat = io.stat(sessionPath);
    const hit = cache.get(sessionPath);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.data;
    const entries: unknown[] = [];
    for (const line of io.readFile(sessionPath).split("\n")) {
      if (!line.includes(WORKTREE_BINDING_CUSTOM_TYPE)) continue;
      try {
        entries.push(JSON.parse(line));
      } catch {
        // A line that does not parse is not an entry.
      }
    }
    const data = readBindingEntry(entries as Parameters<typeof readBindingEntry>[0]);
    if (cache.size >= CACHE_LIMIT) cache.clear();
    cache.set(sessionPath, { mtimeMs: stat.mtimeMs, size: stat.size, data });
    return data;
  } catch {
    return undefined;
  }
}

/** Forget what was read (tests). */
export function clearSessionFileBindingCache(): void {
  cache.clear();
}
