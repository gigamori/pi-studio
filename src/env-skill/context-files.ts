// The AGENTS.md-style files pi reads for a session, in pi's order and with pi's one-file-per-
// directory rule. pi's functions are not importable here: the skill script is a standalone node
// bundle that must not pull in the pi packages. Each range copied from pi has a PARITY SOURCE
// comment naming its source at v1.10.0. The duplicate check compares files by real path,
// case-folded on Windows, as pi does.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, posix, resolve, win32 } from "node:path";

// PARITY SOURCE: pi coding-agent core/resource-loader.ts loadContextFileFromDir (v1.10.0 :215,
// the candidate list and its order)
export const CONTEXT_FILE_CANDIDATES = [
  "AGENTS.override.md",
  "AGENTS.md",
  "AGENTS.MD",
  "CLAUDE.md",
  "CLAUDE.MD",
] as const;

export interface ContextFile {
  path: string;
  dir: string;
  /** `global` for the agent directory's file, `project` for a file in cwd or one of its ancestors. */
  scope: "global" | "project";
  /** Content with the BOM removed (pi strips it before embedding). */
  content: string;
  /** Other candidate files in the same directory that pi does not read because this one won. */
  shadowed: string[];
}

export interface DiscoverOptions {
  agentDir: string;
  cwd: string;
  /** Stops the ancestor walk after this directory. For tests; pi has no such limit. */
  ceiling?: string;
}

// PARITY SOURCE: pi coding-agent utils/paths.ts canonicalizePath (v1.10.0 :28-34)
function canonicalizePath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

// PARITY SOURCE: pi coding-agent utils/paths.ts getPathComparisonKey and getPlatformPathApi
// (v1.10.0 :46-50, :53-55). getPlatformPathApi is inlined.
function getPathComparisonKey(path: string): string {
  const pathApi = process.platform === "win32" ? win32 : posix;
  const resolvedPath = pathApi.resolve(path);
  return pathApi === win32 ? resolvedPath.toLowerCase() : resolvedPath;
}

// PARITY SOURCE: pi coding-agent core/source-info.ts getResourcePathKey (v1.10.0 :46-48). The
// synthetic-path branch is dropped: every path here is a file path.
function getResourcePathKey(path: string): string {
  return getPathComparisonKey(canonicalizePath(path));
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function listDir(dir: string): Set<string> {
  try {
    return new Set(readdirSync(dir));
  } catch {
    return new Set();
  }
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// PARITY SOURCE: pi coding-agent core/resource-loader.ts loadContextFileFromDir (v1.10.0
// :214-233). Differences: also reports the shadowed candidates; a file that cannot be read is
// skipped without pi's warning.
/** The file pi reads in `dir`: the first candidate that exists, is a file and is readable. */
export function winnerInDir(
  dir: string,
): { path: string; content: string; shadowed: string[] } | null {
  for (const name of CONTEXT_FILE_CANDIDATES) {
    const path = join(dir, name);
    if (!existsSync(path) || !isFile(path)) continue;
    let content: string;
    try {
      content = stripBom(readFileSync(path, "utf-8"));
    } catch {
      continue;
    }
    const listed = listDir(dir);
    const shadowed = CONTEXT_FILE_CANDIDATES.filter(
      (other) =>
        other !== name &&
        other.toLowerCase() !== name.toLowerCase() &&
        listed.has(other) &&
        isFile(join(dir, other)),
    ).map((other) => join(dir, other));
    return { path, content, shadowed };
  }
  return null;
}

// PARITY SOURCE: pi coding-agent core/resource-loader.ts loadProjectContextFiles (v1.10.0
// :262-310). Differences: the `ceiling` option; findShadowedContextFile (:283, :288-294) is not
// modelled.
/**
 * Global file first, then the ancestors of cwd from the outermost down to cwd itself. A file
 * already taken (the agent directory being an ancestor of cwd) is not listed twice; files are
 * the same when their real paths are equal, compared case-insensitively on Windows, as in pi's
 * loadProjectContextFiles. The listed path stays as found.
 * Not modelled: pi's skipping of the main repository's file inside a nested linked worktree.
 */
export function discoverContextFiles(options: DiscoverOptions): ContextFile[] {
  const agentDir = resolve(options.agentDir);
  const cwd = resolve(options.cwd);
  const ceiling = options.ceiling ? resolve(options.ceiling) : undefined;
  const out: ContextFile[] = [];
  const seen = new Set<string>();

  const global = winnerInDir(agentDir);
  if (global) {
    out.push({ ...global, dir: agentDir, scope: "global" });
    seen.add(getResourcePathKey(global.path));
  }

  const ancestors: ContextFile[] = [];
  let current = cwd;
  while (true) {
    const found = winnerInDir(current);
    if (found) {
      const key = getResourcePathKey(found.path);
      if (!seen.has(key)) {
        ancestors.unshift({ ...found, dir: current, scope: "project" });
        seen.add(key);
      }
    }
    if (ceiling !== undefined && current === ceiling) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return [...out, ...ancestors];
}
