/**
 * Pure decision for the post-restore notification.
 *
 * Extracted from `CheckpointManager.restoreCheckpoint` so the info/warning branch
 * is unit-testable without the VS Code host. This makes the swallowed `git clean`
 * / `git reset` failures fail-visible: without it, a partial restore still showed
 * the unconditional "Checkpoint restored" success toast, giving the user a false
 * success impression while the failed step's effects silently remained.
 */

export interface RestoreNotice {
  level: "info" | "warning";
  message: string;
}

/** A restore step that was attempted, failed, and whose failure was swallowed. */
export interface RestoreWarning {
  /** Failed step, e.g. "git clean -fd". */
  step: string;
  /** User-facing consequence of that step failing, e.g. "untracked files may remain". */
  consequence: string;
}

/**
 * Build the restore-complete notice.
 *
 * - empty `warnings` → the exact legacy success text (unchanged), shown as info.
 * - non-empty `warnings` → the restore still ran, but a swallowed step failed, so
 *   surface it as a warning carrying each failed step's own consequence.
 * - `filesChanged` undefined → the changed paths could not be counted; the notice says
 *   so instead of showing a number.
 */
export function buildRestoreNotice(
  filesChanged: number | undefined,
  warnings: RestoreWarning[],
): RestoreNotice {
  const base =
    filesChanged === undefined
      ? "Checkpoint restored (the changed paths could not be counted)"
      : `Checkpoint restored: ${filesChanged} file(s) changed`;
  if (warnings.length === 0) return { level: "info", message: base };
  const steps = warnings.map((w) => w.step).join(" and ");
  const consequences = warnings.map((w) => w.consequence).join("; ");
  return { level: "warning", message: `${base}, but ${steps} failed — ${consequences}.` };
}
