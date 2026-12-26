import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface LinkSupport {
  files: boolean;
  /** Directory links: junctions on Windows, symlinks elsewhere. */
  directories: boolean;
  /** Why a kind is unavailable, for the skip message. */
  reason: string;
}

/**
 * Probes, in the OS temp directory, whether this process can create the links the link tests
 * need. A junction needs no privilege on Windows; a file symlink needs developer mode or admin.
 */
export function probeLinkSupport(): LinkSupport {
  const probe = mkdtempSync(join(tmpdir(), "env-skill-link-probe-"));
  const reasons: string[] = [];
  let files = false;
  let directories = false;
  try {
    writeFileSync(join(probe, "target.md"), "x", "utf-8");
    try {
      symlinkSync(join(probe, "target.md"), join(probe, "file-link.md"), "file");
      files = true;
    } catch (err) {
      reasons.push(`file symlink: ${(err as NodeJS.ErrnoException).code ?? String(err)}`);
    }
    mkdirSync(join(probe, "dir"));
    try {
      symlinkSync(join(probe, "dir"), join(probe, "dir-link"), "junction");
      directories = true;
    } catch (err) {
      reasons.push(`directory link: ${(err as NodeJS.ErrnoException).code ?? String(err)}`);
    }
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
  return { files, directories, reason: reasons.join("; ") };
}
