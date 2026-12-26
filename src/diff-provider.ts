/**
 * TextDocumentContentProvider for pi-checkpoint:// URIs.
 *
 * Resolves URIs of the form
 *   pi-checkpoint:/<refId>/<relativePath>?cwd=<encoded-cwd>
 * to the contents of the matching blob inside refs/pi-checkpoints/<refId>.
 *
 * Used by the diff editor (vscode.diff / vscode.changes) to render the
 * "before" side of a checkpoint -> current/next-checkpoint comparison.
 *
 * On any failure (missing ref, missing path, binary content, git error)
 * an empty string is returned, which renders as an empty document and
 * lets the diff editor fall back to its own treatment (file added /
 * binary differ).
 */

import * as vscode from "vscode";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const PI_CHECKPOINT_SCHEME = "pi-checkpoint";

const GIT_SHOW_TIMEOUT_MS = 10_000;
const GIT_SHOW_MAX_BUFFER = 50 * 1024 * 1024; // 50 MiB
const BINARY_DETECTION_WINDOW = 8192;

export class PiCheckpointContentProvider implements vscode.TextDocumentContentProvider {
  // Async (Thenable) so the multi-diff editor's many concurrent resolves do not
  // block the extension host on synchronous `git show` calls. The three result
  // branches (placeholder on error, "" on binary, content otherwise) are preserved.
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const cwd = parseCwd(uri.query);
    if (!cwd) return "";
    const parsed = parsePath(uri.path);
    if (!parsed) return "";
    const kind = parseKind(uri.query);
    return readBlob(cwd, parsed.refId, parsed.relativePath, kind);
  }
}

/**
 * Build a pi-checkpoint:// URI for a specific (cwd, id, relativePath).
 *
 * `kind` defaults to "ref" — `id` is treated as a checkpoint ref id and the
 * provider resolves it via `refs/pi-checkpoints/<id>`. When `kind` is "sha"
 * the id is treated as a raw commit SHA (used by listCheckpointDiff for
 * ephemeral working-tree snapshots) and resolved as `<sha>:<path>`.
 */
export function buildCheckpointUri(
  cwd: string,
  id: string,
  relativePath: string,
  kind: "ref" | "sha" = "ref",
): vscode.Uri {
  const params = new URLSearchParams();
  params.set("cwd", cwd);
  if (kind === "sha") params.set("kind", "sha");
  return vscode.Uri.from({
    scheme: PI_CHECKPOINT_SCHEME,
    path: `/${id}/${normalizePath(relativePath)}`,
    query: params.toString(),
  });
}

function parseCwd(query: string): string | undefined {
  if (!query) return undefined;
  const params = new URLSearchParams(query);
  const cwd = params.get("cwd");
  return cwd ? cwd : undefined;
}

function parseKind(query: string): "ref" | "sha" {
  if (!query) return "ref";
  const params = new URLSearchParams(query);
  return params.get("kind") === "sha" ? "sha" : "ref";
}

function parsePath(path: string): { refId: string; relativePath: string } | undefined {
  const trimmed = path.startsWith("/") ? path.slice(1) : path;
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx <= 0) return undefined;
  const refId = trimmed.slice(0, slashIdx);
  const relativePath = trimmed.slice(slashIdx + 1);
  if (!refId || !relativePath) return undefined;
  return { refId, relativePath };
}

function normalizePath(p: string): string {
  // git show expects forward-slash paths; ensure no leading slash.
  return p.replace(/\\/g, "/").replace(/^\/+/, "");
}

/**
 * Sentinel placeholder for "file does not exist in this checkpoint/ref".
 *
 * We deliberately return a placeholder STRING (not `undefined`) because
 * VSCode's multi-diff editor (`vscode.changes`) silently DROPS entries
 * whose resource resolves to undefined — making A/D files invisible in
 * the file list ("No Changed Files" when every entry is A, or partial
 * lists when D files are mixed in).
 *
 * The placeholder text is a recognizable comment-style marker so users
 * can tell "this side did not exist" apart from "empty file":
 *   A:    placeholder ↔ <new content>       (added)
 *   D:    <prior>     ↔ placeholder         (deleted)
 *   M:    <empty>     ↔ <new content>       (filled empty file)
 *   M:    <prior>     ↔ <empty>             (cleared content)
 */
const FILE_NOT_IN_REF_PLACEHOLDER = "/* (file does not exist in this checkpoint) */\n";

async function readBlob(
  cwd: string,
  id: string,
  relativePath: string,
  kind: "ref" | "sha",
): Promise<string> {
  const target = kind === "sha" ? id : `refs/pi-checkpoints/${id}`;
  let buf: Buffer;
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "show", `${target}:${relativePath}`],
      {
        cwd,
        timeout: GIT_SHOW_TIMEOUT_MS,
        maxBuffer: GIT_SHOW_MAX_BUFFER,
        encoding: "buffer",
      },
    );
    buf = stdout as Buffer;
  } catch {
    return FILE_NOT_IN_REF_PLACEHOLDER;
  }
  if (containsNullByte(buf)) return "";
  return buf.toString("utf8");
}

function containsNullByte(buf: Buffer): boolean {
  const limit = Math.min(buf.length, BINARY_DETECTION_WINDOW);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}
