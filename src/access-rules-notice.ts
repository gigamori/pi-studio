/**
 * What the hosts say about the access rules of the workspace roots (`AccessRulesService`).
 *
 * The service decides which rules are in effect and returns notices; each host shows them its own
 * way. VS Code offers Review and Approve; the web host keeps its approvals in memory and has no
 * approval UI, so it only says what is in effect and what it will not apply.
 *
 * No `vscode` import: both hosts and plain unit tests use it.
 */

import { createHash } from "node:crypto";
import * as nodePath from "node:path";
import type { AccessRootState, AccessRulesNotice } from "./extensions/access-rules-service.ts";
import {
  ACCESS_RULES_DIR,
  ACCESS_RULES_FILE_NAME,
  rootAccessLevel,
  type CompiledAccessRoot,
} from "./extensions/access-rules.ts";

const RULES_FILE_LABEL = `${ACCESS_RULES_DIR}/${ACCESS_RULES_FILE_NAME}`;

/** Where a notice is shown: the extension's window, or the web host's page. */
export type AccessRulesAudience = "vscode" | "webHost";

export interface AccessRulesNoticeText {
  level: "info" | "warning";
  message: string;
}

/** The name of the review command, as the palette shows it. */
export const REVIEW_ACCESS_RULES_TITLE = "Pi: Review Access Rules";

function brokenReason(state: AccessRootState): string {
  return state.current.kind === "broken" ? state.current.reason : "";
}

function stillInEffect(state: AccessRootState, until: string): string {
  return state.rootNoneReason === undefined
    ? `The approved rules stay in effect ${until}.`
    : `Pi treats the whole folder as no access ${until}: ${state.rootNoneReason}`;
}

function vscodeText(notice: AccessRulesNotice): AccessRulesNoticeText {
  const { state } = notice;
  if (notice.kind === "applied") {
    return {
      level: "info",
      message: `The access rules of ${state.root} now apply (${RULES_FILE_LABEL}, seen for the first time). Later changes to the file wait for your approval.`,
    };
  }
  if (notice.kind === "broken") {
    return {
      level: "warning",
      message: `The access rules of ${state.root} cannot be used, so pi treats the whole folder as no access: ${state.rootNoneReason ?? ""} Fix the file, then run /reload or ${REVIEW_ACCESS_RULES_TITLE}.`,
    };
  }
  if (state.change === "deleted") {
    return {
      level: "warning",
      message: `The access rules file of ${state.root} was deleted. ${stillInEffect(state, "until you approve the deletion")}`,
    };
  }
  if (state.change === "broken") {
    return {
      level: "warning",
      message: `The access rules file of ${state.root} is broken: ${brokenReason(state)} ${stillInEffect(state, "until the file is fixed and the change approved")} A broken file cannot be approved.`,
    };
  }
  return {
    level: "warning",
    message: `The access rules of ${state.root} changed (${RULES_FILE_LABEL}). ${stillInEffect(state, "until you approve the change")}`,
  };
}

function webHostText(notice: AccessRulesNotice): AccessRulesNoticeText {
  const { state } = notice;
  if (notice.kind === "applied") {
    return {
      level: "info",
      message: `The access rules of ${state.root} apply (${RULES_FILE_LABEL}).`,
    };
  }
  if (notice.kind === "broken") {
    return {
      level: "warning",
      message: `The access rules of ${state.root} cannot be used, so the whole folder is no access: ${state.rootNoneReason ?? ""} Fix the file, then run /reload.`,
    };
  }
  const what =
    state.change === "deleted"
      ? "was deleted"
      : state.change === "broken"
        ? `is broken (${brokenReason(state)})`
        : "changed";
  const inEffect =
    state.rootNoneReason === undefined
      ? "The rules this host read before stay in effect until it restarts."
      : `The whole folder is no access until the web host restarts: ${state.rootNoneReason}`;
  return {
    level: "warning",
    message: `The access rules file of ${state.root} ${what} after the web host read it. ${inEffect} The web host cannot approve changes.`,
  };
}

/** The text of a notice for `audience`. */
export function describeAccessRulesNotice(
  notice: AccessRulesNotice,
  audience: AccessRulesAudience,
): AccessRulesNoticeText {
  return audience === "vscode" ? vscodeText(notice) : webHostText(notice);
}

/**
 * Names what a root waits on (a pending change or a broken state), so a host can tell a notice it
 * has shown from a new one; `undefined` for a root that waits on nothing (no rules file, or the
 * file says what was approved).
 */
export function accessRulesWaitSignature(state: AccessRootState): string | undefined {
  if (state.status !== "pending" && state.status !== "broken") return undefined;
  const current =
    state.current.kind === "broken" ? [state.current.reason, state.current.text ?? null] : null;
  return createHash("sha256")
    .update(
      JSON.stringify([
        state.status,
        state.pendingId ?? null,
        state.rootNoneReason ?? null,
        current,
      ]),
    )
    .digest("hex")
    .slice(0, 16);
}

function describeStatus(state: AccessRootState): string {
  switch (state.status) {
    case "unruled":
      return "no rules file";
    case "approved":
      return "the rules file says what was approved";
    case "broken":
      return "cannot be used; the whole folder is no access";
    case "pending":
      return `waiting for approval (${state.change ?? "changed"})`;
  }
}

/**
 * - `sandbox-off`: some root has rules in effect, but the Workspace Sandbox is off, so none apply.
 * - `shell-review-off`: some root has rules in effect and the Sandbox is on, but Shell Review is
 *   off, so shell commands are not checked against them.
 * - `no-scratch`: with the Sandbox on, a root's rules make the root read-only as a whole and name
 *   no scratch directory, so the agent is given no place there for work and temporary files.
 */
export type AccessRulesWarningKind = "sandbox-off" | "shell-review-off" | "no-scratch";

export interface AccessRulesWarning {
  readonly kind: AccessRulesWarningKind;
  /** Names the warning so a host says it once: the kind, and for `no-scratch` the root too. */
  readonly id: string;
  readonly message: string;
}

/** The two settings the access rules depend on, as the services were built with them. */
export interface AccessRulesGuardSettings {
  /** `pi.workspaceSandbox.enabled` */
  readonly sandbox: boolean;
  /** `pi.workspaceSandbox.shellReview` */
  readonly shellReview: boolean;
}

/**
 * The warnings that hold for the rules in effect (`roots`, the service's `effectiveRoots`) and the
 * guard settings. A root has rules in effect when its rules file, its record or a broken file has
 * given it some (`file` set), the same test the Sandbox uses. Both hosts show the same text.
 */
export function findAccessRulesWarnings(
  roots: readonly CompiledAccessRoot[],
  settings: AccessRulesGuardSettings,
): AccessRulesWarning[] {
  const ruled = roots.filter((root) => root.file !== undefined);
  if (ruled.length === 0) return [];
  const names = ruled.map((root) => root.root).join(", ");
  if (!settings.sandbox) {
    return [
      {
        kind: "sandbox-off",
        id: "sandbox-off",
        message: `The access rules of ${names} are not enforced: pi.workspaceSandbox.enabled is off. Turn on the Workspace Sandbox to apply them.`,
      },
    ];
  }
  const warnings: AccessRulesWarning[] = [];
  if (!settings.shellReview) {
    warnings.push({
      kind: "shell-review-off",
      id: "shell-review-off",
      message: `The access rules of ${names} apply to the file tools only: pi.workspaceSandbox.shellReview is off, so shell commands are not checked against them. Turn on Shell Review to apply them to the shell as well.`,
    });
  }
  for (const root of ruled) {
    if (rootAccessLevel(root) !== "read" || root.file?.scratchDir !== undefined) continue;
    const rulesFile = nodePath.join(root.root, ACCESS_RULES_DIR, ACCESS_RULES_FILE_NAME);
    warnings.push({
      kind: "no-scratch",
      id: `no-scratch:${root.key}`,
      message: `The access rules make ${root.root} read-only and name no scratch directory, so the agent has no place there for work files and temporary files. Add "scratchDir" to ${rulesFile}.`,
    });
  }
  return warnings;
}

/**
 * Which of `warnings` to show, given the ids shown before (`shown`): those not shown yet. `shown`
 * becomes the ids of `warnings`, so a warning that no longer holds is forgotten and is shown again
 * when it comes back, and one that still holds is not repeated.
 */
export function claimAccessRulesWarnings(
  shown: readonly string[],
  warnings: readonly AccessRulesWarning[],
): { show: AccessRulesWarning[]; shown: string[] } {
  const before = new Set(shown);
  return {
    show: warnings.filter((warning) => !before.has(warning.id)),
    shown: warnings.map((warning) => warning.id),
  };
}

/** The text of the read-only document that shows the rules in effect for every root. */
export function describeEffectiveAccessRules(states: readonly AccessRootState[]): string {
  if (states.length === 0) {
    return "No workspace folder is open, so no access rules apply.\n";
  }
  const lines: string[] = [
    "Access rules in effect",
    "",
    "A path that no rule names is write. The rules file itself is never more than read.",
  ];
  for (const state of states) {
    lines.push("", state.root, `  Rules file: ${state.rulesFile}`);
    lines.push(`  Status: ${describeStatus(state)}`);
    if (state.rootNoneReason !== undefined) lines.push(`  Why no access: ${state.rootNoneReason}`);
    const file = state.effective.file;
    if (file === undefined) {
      lines.push("  In effect: no rules");
      continue;
    }
    if (file.scratchDir !== undefined) lines.push(`  Scratch directory: ${file.scratchDir}`);
    lines.push("  In effect:");
    for (const rule of file.rules) lines.push(`    ${rule.access.padEnd(5)}  ${rule.path}`);
  }
  return `${lines.join("\n")}\n`;
}
