// file-preview.ts — read a file of the workspace for a browser page to show, read-only.
//
// A page cannot open an editor of VS Code, so the file's text is sent to it instead. The page is
// not trusted with a path: it is resolved against the roots of the session the page shows, and a
// file counts only when its real path, with every link followed, is still inside the root that
// found it. The read is cut at 512 KiB, and a file with a NUL byte near its start is not text.

import * as nodeFs from "node:fs";
import {
  isInsideRoot,
  locateFile,
  LOCATE_LIMIT,
  type LocatedFile,
  type LocateEnv,
} from "./file-locate.ts";
import { utf8CutPoint } from "./utf8-limit.ts";

export { isInsideRoot };

/** The most of a file a page is sent, in bytes. A longer file is cut here, and the page is told. */
export const FILE_PREVIEW_LIMIT_BYTES = 512 * 1024;

/** A NUL byte among this many first bytes makes the file binary. */
export const BINARY_SNIFF_BYTES = 8 * 1024;

const MAX_PATH_CHARS = 4096;
const SHOWN_PATH_CHARS = 200;

export type FilePreviewRefusal =
  | "invalid"
  | "not-found"
  | "directory"
  | "outside"
  | "binary"
  | "unreadable"
  | "too-many";

/** The other files that have the name a page asked for, when it was not an exact path. */
export interface FilePreviewAlso {
  /** Their paths from their roots, with `/` as the separator, in the order of `locateFile`. */
  paths: string[];
  /** The search was cut off: there are more files with that name than the ones listed. */
  truncated: boolean;
}

export type FilePreviewResult =
  /**
   * `path` is the file's path from the root that found it, with `/` as the separator. `also` is
   * set when several files have the name and this is the first of them that the page may have.
   */
  | { kind: "file"; path: string; text: string; truncated: boolean; also?: FilePreviewAlso }
  | { kind: "refused"; reason: FilePreviewRefusal };

/** What a test swaps; the defaults are the machine's. */
export interface FilePreviewEnv {
  platform?: NodeJS.Platform;
  realpath?: (p: string) => Promise<string>;
  /** Looks a name up under a root (see `LocateEnv.search`). Without it, only exact paths count. */
  search?: LocateEnv["search"];
}

function refused(reason: FilePreviewRefusal): FilePreviewResult {
  return { kind: "refused", reason };
}

async function readText(realFile: string, shownPath: string): Promise<FilePreviewResult> {
  let handle: nodeFs.promises.FileHandle | undefined;
  try {
    handle = await nodeFs.promises.open(realFile, "r");
    const stat = await handle.stat();
    if (!stat.isFile()) return refused(stat.isDirectory() ? "directory" : "not-found");
    const buffer = Buffer.alloc(FILE_PREVIEW_LIMIT_BYTES + 1);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    const bytes = buffer.subarray(0, filled);
    if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return refused("binary");
    const truncated = filled > FILE_PREVIEW_LIMIT_BYTES;
    const end = truncated ? utf8CutPoint(bytes, FILE_PREVIEW_LIMIT_BYTES) : filled;
    return {
      kind: "file",
      path: shownPath,
      text: bytes.subarray(0, end).toString("utf8"),
      truncated,
    };
  } catch {
    return refused("unreadable");
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * The text of `file` once its real path, with every link followed, is checked to be inside its
 * root. `outside` when it is not.
 */
async function readLocated(
  file: LocatedFile,
  platform: NodeJS.Platform,
  realpath: (p: string) => Promise<string>,
  also?: FilePreviewAlso,
): Promise<FilePreviewResult> {
  let realRoot: string;
  let realFile: string;
  try {
    realRoot = await realpath(file.root);
    realFile = await realpath(file.path);
  } catch {
    return refused("unreadable");
  }
  if (!isInsideRoot(realRoot, realFile, platform)) return refused("outside");

  const result = await readText(realFile, file.relative);
  return result.kind === "file" && also ? { ...result, also } : result;
}

/**
 * The text of the file `candidatePath` names, found by `locateFile` under `roots` in order. A path
 * that exists as it stands is read from the first root that has it: a link out of that root
 * refuses the file, and the next root is not tried. A bare name is looked for by `env.search`;
 * when one file has it, that is read, and when several do, the first of them whose real path stays
 * inside its root is read and the rest are listed in `also`. Only a link out of the root moves on
 * to the next of them; a file that is binary or unreadable is refused as it is.
 */
export async function readFilePreview(
  candidatePath: unknown,
  roots: readonly string[],
  env: FilePreviewEnv = {},
): Promise<FilePreviewResult> {
  if (
    typeof candidatePath !== "string" ||
    candidatePath === "" ||
    candidatePath.length > MAX_PATH_CHARS ||
    candidatePath.includes("\0")
  ) {
    return refused("invalid");
  }
  const platform = env.platform ?? process.platform;
  const realpath = env.realpath ?? ((p: string) => nodeFs.promises.realpath(p));

  const located = await locateFile(candidatePath, roots, {
    search: env.search ?? (async () => []),
    platform,
    realpath,
  });
  if (located.kind === "found") return readLocated(located, platform, realpath);
  if (located.kind !== "ambiguous") return refused(located.kind);

  const { candidates, truncated } = located;
  if (candidates.length === 0) return refused("too-many");
  for (const [index, file] of candidates.entries()) {
    const paths = candidates.slice(index + 1).map((other) => other.relative);
    const also = paths.length > 0 || truncated ? { paths, truncated } : undefined;
    const result = await readLocated(file, platform, realpath, also);
    if (result.kind !== "refused" || result.reason !== "outside") return result;
  }
  return refused("outside");
}

/**
 * The notice that goes with the file shown for a name that other files have too: where it was
 * read from, and the others (the search may have been cut off).
 */
export function filePreviewAlsoText(shownPath: string, also: FilePreviewAlso): string {
  const head = also.truncated
    ? `Showing ${shownPath}. More than ${LOCATE_LIMIT} files have this name, so it may not be the one meant.`
    : `Showing ${shownPath}.`;
  const others =
    also.paths.length > 0 ? ` Other files with this name: ${also.paths.join(", ")}.` : "";
  return head + others;
}

/**
 * The notice for a file that could not be shown: to a page, which previews it; or in VS Code,
 * which opens it (`verb`).
 */
export function filePreviewRefusalText(
  candidatePath: unknown,
  reason: FilePreviewRefusal,
  verb: "preview" | "open" = "preview",
): string {
  if (reason === "invalid" || typeof candidatePath !== "string") {
    return `Cannot ${verb}: the path is not valid.`;
  }
  const shown =
    candidatePath.length > SHOWN_PATH_CHARS
      ? `${candidatePath.slice(0, SHOWN_PATH_CHARS)}…`
      : candidatePath;
  const why: Record<Exclude<FilePreviewRefusal, "invalid">, string> = {
    "not-found": "no such file in the workspace",
    directory: "it is a directory",
    outside: "it is outside the workspace",
    binary: "it is a binary file",
    unreadable: "the file could not be read",
    "too-many": "too many files have that name",
  };
  return `Cannot ${verb} ${shown}: ${why[reason]}.`;
}
