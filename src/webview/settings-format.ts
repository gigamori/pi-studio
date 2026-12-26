/**
 * Text shared by the settings panel and its per-model thinking section.
 */

import type { SettingsErrorInfo, SettingsWriteOutcomeInfo } from "./protocol.ts";

/** Shown wherever a trusted workspace's `.pi/settings.json` decides a value the panel edits. */
export const PROJECT_PRECEDENCE = "Trusted workspace .pi/settings.json value takes precedence";

/** Shown once when the project settings layer is not read (untrusted workspace). */
export const PROJECT_NOT_READ =
  "Project settings (.pi/settings.json) are not read: this workspace is not trusted.";

/**
 * Put every select that shows nothing (`data-selected-index="-1"`) back to that state. A select
 * is built detached and its selection can be reset when the tree is connected, so this runs once
 * the tree is attached.
 */
export function settleSelects(root: ParentNode): void {
  const selects = root.querySelectorAll<HTMLSelectElement>("select[data-selected-index]");
  for (const select of Array.from(selects)) {
    select.selectedIndex = Number(select.dataset.selectedIndex);
  }
}

export function formatValue(value: unknown): string {
  if (value === undefined || value === null) return "(default)";
  if (typeof value === "string") return value === "" ? "(empty)" : value;
  if (Array.isArray(value)) return value.length === 0 ? "(none)" : value.map(String).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function describeError(error: SettingsErrorInfo): string {
  const where = error.path ? `${error.scope} ${error.path}` : error.scope;
  return `${where}: ${error.message}`;
}

/**
 * The text for a failed write: the host's message, then the settings file errors it found. The
 * host's message says what was or was not written; this adds no claim of its own about that.
 */
export function describeFailure(outcome: Extract<SettingsWriteOutcomeInfo, { ok: false }>): string {
  if (outcome.errors.length === 0) return outcome.message;
  return `${outcome.message} (${outcome.errors.map(describeError).join("; ")})`;
}

/**
 * The text for a project settings file the host could not read while a write still succeeded. The
 * change is saved; what the unreadable file holds is not known, so it only says it may override.
 */
export function describeLayerWarning(warning: SettingsErrorInfo): string {
  return (
    `The project settings file could not be read (${describeError(warning)}). ` +
    "A value in it may override what was saved. Fix the file, then press Reload."
  );
}

/** One line under a row after a write: how it is shown, and what it says. */
export interface ResultNote {
  tone: "info" | "warn" | "error";
  text: string;
}

export const NOTE_CLASS: Record<ResultNote["tone"], string> = {
  info: "pi-settings-note",
  warn: "pi-settings-note pi-settings-note--warn",
  error: "pi-settings-note pi-settings-note--error",
};

/**
 * The notes to show under a row for a write result, in the order they are shown. A failure is one
 * error note. A success is "Saved.", the tools the write activated in open sessions when there
 * are any, and then, as warnings, the unreadable project files, the host's own warnings and the
 * failures that earlier writers left queued. The settings panel and
 * the per-model section both draw their result from this, so they cannot show different parts of
 * the same result.
 */
export function writeResultNotes(result: SettingsWriteOutcomeInfo): ResultNote[] {
  if (!result.ok) return [{ tone: "error", text: describeFailure(result) }];
  return [
    { tone: "info", text: "Saved." },
    ...(result.activated !== undefined && result.activated.length > 0
      ? [
          {
            tone: "info" as const,
            text: `Activated in open sessions: ${result.activated.join(", ")}.`,
          },
        ]
      : []),
    ...(result.layerWarnings ?? []).map((warning) => ({
      tone: "warn" as const,
      text: describeLayerWarning(warning),
    })),
    ...result.warnings.map((text) => ({ tone: "warn" as const, text })),
    ...result.priorErrors.map((prior) => ({
      tone: "warn" as const,
      text: `Earlier write failed: ${describeError(prior)}`,
    })),
  ];
}
