import * as nodeFs from "node:fs";

/**
 * Atomically write `content` to `targetPath`: write to a temp file NEXT TO the
 * target, then rename over it. The temp lives in the same directory as the target
 * (never os.tmpdir()) so the rename stays on one volume — a cross-drive rename
 * (e.g. TEMP on another Windows volume) fails with EXDEV. On rename failure the
 * temp is unlinked before rethrowing so no stray `.tmp` is left behind.
 */
export function writeFileAtomic(targetPath: string, content: string): void {
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  nodeFs.writeFileSync(tmpPath, content, "utf-8");
  try {
    nodeFs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      nodeFs.unlinkSync(tmpPath);
    } catch {
      // best-effort cleanup; keep the original rename error as the thrown cause
    }
    throw err;
  }
}
