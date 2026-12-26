// taskflow-state.ts — the project a taskflow state file (`_projects/_state/<sessionId>.json`) records.

import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The nearest ancestor of `start`, `start` included, that holds `_projects/_state`: where taskflow
 * writes a session's state file. The same rule as `_find_state_root` in taskflow's
 * `hooks/touched_capture.py` and `findStateRoot` in `@gigamori/pi-taskflow` (not exported from its
 * entry). Where taskflow falls back to `start` itself when none holds it, nothing is there to
 * read, so this returns `undefined`.
 */
export function findStateRoot(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    if (isDirectory(join(dir, "_projects", "_state"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * The `project` of session `sessionId`'s state file under `root`; `undefined` when the file is
 * missing, unreadable, not a JSON object, or its `project` is not a string or is empty. The id
 * becomes a file name, so the caller passes only an id that is one.
 */
export function readStateProject(root: string, sessionId: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      readFileSync(join(root, "_projects", "_state", `${sessionId}.json`), "utf-8"),
    );
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const project = (parsed as Record<string, unknown>).project;
  return typeof project === "string" && project !== "" ? project : undefined;
}
