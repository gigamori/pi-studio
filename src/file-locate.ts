// file-locate.ts — find the file a chat link names, under the roots of a session.
//
// A link in the chat is often only a name (`index.ts`, `chat.md`) or a path from some other root
// than the ones the session has. The path is tried as it stands first. Only a path that is
// relative, and plain enough to be put in a glob, is then looked for by name under each root.
// A path that is absolute and not found is never looked for by name: the file at the end of it
// is not the one the link names.
//
// Everything that touches the machine is injected, so the logic is testable without a file
// system or an editor. A caller wires `search` to the search of the editor or to a walk.

import * as nodeFs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { resolveWorkspacePath } from "./webview/file-resolve.ts";

/** The most candidates a result lists. A search is asked for one more, to know it was cut. */
export const LOCATE_LIMIT = 50;

const MAX_PATH_CHARS = 4096;

/** What a name may be made of to go into a glob unescaped. */
const NAME_CHARS = /^[A-Za-z0-9_./\\-]+$/;
const MSYS_DRIVE = /^\/([A-Za-z])\/(.*)$/s;
const DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/**
 * Whether `target` lies inside `root`; both are real paths. The case of a path counts except on
 * win32, where the file system ignores it: a sibling that differs from the root only in case is
 * not inside it anywhere else. `path.relative` is not used, since it ignores case wherever it
 * runs on Windows, whatever `platform` says. A sibling that only starts with the name of the root
 * (`/w/Work-evil` for `/w/Work`) is not inside it.
 */
export function isInsideRoot(root: string, target: string, platform: NodeJS.Platform): boolean {
  const fold = platform === "win32" ? (p: string) => p.toLowerCase() : (p: string) => p;
  const base = fold(path.resolve(root));
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  return fold(path.resolve(target)).startsWith(prefix);
}

export interface LocatedFile {
  /** The file's absolute path. */
  path: string;
  /** The root the file was found under. */
  root: string;
  /** The file's path from `root`, with `/` as the separator. */
  relative: string;
}

export type LocateResult =
  | ({ kind: "found"; byName: boolean } & LocatedFile)
  /**
   * `candidates` are sorted and at most `LOCATE_LIMIT` long. `truncated` means the list is not
   * all there is; the list may then be empty or hold one file, and the candidate is not unique.
   */
  | { kind: "ambiguous"; candidates: LocatedFile[]; truncated: boolean }
  | { kind: "not-found" }
  | { kind: "directory" }
  | { kind: "outside" }
  | { kind: "invalid" };

export interface LocateEnv {
  /**
   * The files under `root` that match `glob` (`**` + `/` + a relative path), at most `limit`,
   * as absolute paths. A failure counts as no files for that root.
   */
  search: (root: string, glob: string, limit: number) => Promise<string[]>;
  platform?: NodeJS.Platform;
  homedir?: () => string;
  isFile?: (absPath: string) => boolean;
  isDirectory?: (absPath: string) => boolean;
  realpath?: (absPath: string) => Promise<string>;
}

function statIs(check: (s: nodeFs.Stats) => boolean): (p: string) => boolean {
  return (p) => {
    try {
      return check(nodeFs.statSync(p));
    } catch {
      return false;
    }
  };
}

/**
 * The roots a chat link is looked up under: the bound worktree B first (a session bound to one),
 * then the window's primary root and the workspace folders, each once. The order is the order
 * `locateFile` tries a path as given.
 */
export function linkRoots(
  bound: string | undefined,
  primary: string,
  folders: readonly string[],
): string[] {
  return [...new Set([...(bound ? [bound] : []), primary, ...folders])];
}

function located(root: string, absPath: string): LocatedFile {
  const relative = path.relative(root, absPath).split(path.sep).join("/");
  return { path: absPath, root, relative };
}

function foldFor(platform: NodeJS.Platform): (s: string) => string {
  return platform === "win32" ? (s) => s.toLowerCase() : (s) => s;
}

interface Checks {
  platform: NodeJS.Platform;
  isFile: (absPath: string) => boolean;
  isDirectory: (absPath: string) => boolean;
}

/** The file or directory `text` names as it stands, relative to a root or absolute inside one. */
function matchAsGiven(text: string, roots: readonly string[], c: Checks): LocateResult | undefined {
  for (const root of roots) {
    const hit = resolveWorkspacePath(text, [root], c.isFile);
    if (hit) return { kind: "found", byName: false, ...located(root, hit) };
  }
  for (const root of roots) {
    if (resolveWorkspacePath(text, [root], c.isDirectory)) return { kind: "directory" };
  }
  return undefined;
}

function insideSomeRoot(text: string, roots: readonly string[], platform: NodeJS.Platform) {
  return roots.some((root) => isInsideRoot(root, path.resolve(root, text), platform));
}

function endsWithName(relative: string, name: string, fold: (s: string) => string): boolean {
  const rel = fold(relative);
  const tail = fold(name);
  return rel === tail || rel.endsWith(`/${tail}`);
}

async function matchByName(
  text: string,
  roots: readonly string[],
  env: LocateEnv,
  platform: NodeJS.Platform,
): Promise<LocateResult> {
  if (!NAME_CHARS.test(text)) return { kind: "not-found" };
  let name = text.replace(/\\/g, "/");
  while (name.startsWith("./")) name = name.slice(2);
  if (name.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return { kind: "not-found" };
  }

  const realpath = env.realpath ?? ((p: string) => nodeFs.promises.realpath(p));
  const fold = foldFor(platform);
  const glob = `**/${name}`;
  let truncated = false;
  const found: Array<LocatedFile & { rootIndex: number; real: string }> = [];

  for (const [rootIndex, root] of roots.entries()) {
    let raw: string[];
    try {
      raw = await env.search(root, glob, LOCATE_LIMIT + 1);
    } catch {
      raw = [];
    }
    if (raw.length > LOCATE_LIMIT) truncated = true;

    let realRoot: string;
    try {
      realRoot = await realpath(root);
    } catch {
      continue;
    }
    for (const file of raw) {
      const entry = located(root, file);
      if (entry.relative.startsWith("..") || path.isAbsolute(entry.relative)) continue;
      if (!endsWithName(entry.relative, name, fold)) continue;
      let real: string;
      try {
        real = await realpath(file);
      } catch {
        continue;
      }
      if (!isInsideRoot(realRoot, real, platform)) continue;
      found.push({ ...entry, rootIndex, real });
    }
  }

  found.sort(
    (a, b) =>
      a.rootIndex - b.rootIndex ||
      a.relative.split("/").length - b.relative.split("/").length ||
      (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0),
  );
  const seen = new Set<string>();
  const unique: LocatedFile[] = [];
  for (const { rootIndex: _rootIndex, real, ...entry } of found) {
    const key = fold(real);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }

  if (unique.length > LOCATE_LIMIT) truncated = true;
  if (truncated) return { kind: "ambiguous", candidates: unique.slice(0, LOCATE_LIMIT), truncated };
  if (unique.length === 1) return { kind: "found", byName: true, ...unique[0]! };
  if (unique.length === 0) return { kind: "not-found" };
  return { kind: "ambiguous", candidates: unique, truncated: false };
}

/**
 * The file `candidatePath` names, looked up under `roots` in order (the first is the session's
 * own root). Order of tries: the path as given under each root; for an absolute path, a refusal
 * (`outside`, or `not-found` when it points into a root and nothing is there); for a path of one
 * leading `/` that is outside every root, the same path without that `/`, as a path from a root;
 * and last a search by name, for a relative path that has no `..` and no glob character. A name
 * that matches several files is `ambiguous`, and so is one whose search was cut off, however few
 * files are left: the one that is left may not be the one meant. A match whose real path is
 * outside its root is dropped before any of this is counted.
 */
export async function locateFile(
  candidatePath: unknown,
  roots: readonly string[],
  env: LocateEnv,
): Promise<LocateResult> {
  if (
    typeof candidatePath !== "string" ||
    candidatePath === "" ||
    candidatePath.length > MAX_PATH_CHARS ||
    candidatePath.includes("\0")
  ) {
    return { kind: "invalid" };
  }
  const platform = env.platform ?? process.platform;
  const checks: Checks = {
    platform,
    isFile: env.isFile ?? statIs((s) => s.isFile()),
    isDirectory: env.isDirectory ?? statIs((s) => s.isDirectory()),
  };

  let text = candidatePath;
  let converted = false;
  if (text.startsWith("~/")) {
    text = path.join((env.homedir ?? os.homedir)(), text.slice(2));
    converted = true;
  } else if (platform === "win32") {
    const msys = MSYS_DRIVE.exec(text);
    if (msys) {
      text = `${msys[1]}:/${msys[2]}`;
      converted = true;
    }
  }

  const asGiven = matchAsGiven(text, roots, checks);
  if (asGiven) return asGiven;

  const drive = platform === "win32" && DRIVE_PATH.test(text);
  if (converted || drive || path.isAbsolute(text)) {
    if (insideSomeRoot(text, roots, platform)) return { kind: "not-found" };
    if (converted || drive) return { kind: "outside" };
    const fromRoot = text.replace(/^[\\/]+/, "");
    if (fromRoot === "") return { kind: "outside" };
    return matchAsGiven(fromRoot, roots, checks) ?? matchByName(fromRoot, roots, env, platform);
  }
  return matchByName(text, roots, env, platform);
}
