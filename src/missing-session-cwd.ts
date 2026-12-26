// missing-session-cwd.ts — a session whose recorded working directory no longer exists: how to
// open it. Used by `/import` (chat-panel-provider.ts) and `ctx.switchSession` (core/chat-core.ts).
// ChatCore cannot import `vscode`, so the question goes through `platform().ui.ask`.
//
// A tab restored at start-up, the dashboard's Resume and `open-session-by-id` are not asked: they
// open the session in the current cwd.
//
// Drift check: compare each PARITY SOURCE range below with the v1.5.2 lines it names, ignoring
// whitespace and line breaks. They differ only in comments, `export` and the interface's name.

import { existsSync, readFileSync } from "node:fs";
import { posix, win32 } from "node:path";
import { parseSessionEntries, SessionManager } from "@earendil-works/pi-coding-agent";
import { platform } from "./core/platform.ts";

// PARITY SOURCE: pi coding-agent utils/paths.ts getPathComparisonKey, getPlatformPathApi and
// pathsEqual (v1.5.2 :46-60; introduced upstream in 1be312b46). The resolved absolute path,
// lower-cased on Windows; symlinks are not resolved. `process.platform` is read at call time so a
// test can simulate Windows.
function getPathComparisonKey(path: string): string {
  const pathApi = getPlatformPathApi();
  const resolvedPath = pathApi.resolve(path);
  return pathApi === win32 ? resolvedPath.toLowerCase() : resolvedPath;
}

function getPlatformPathApi(): typeof win32 {
  return process.platform === "win32" ? win32 : posix;
}

/** True when both paths name the same location (`c:\Users` and `C:\Users` on Windows). */
export function pathsEqual(left: string, right: string): boolean {
  return getPathComparisonKey(left) === getPathComparisonKey(right);
}

export interface MissingSessionCwdIssue {
  sessionFile?: string;
  sessionCwd: string;
  fallbackCwd: string;
}

interface SessionCwdSource {
  getCwd(): string;
  getSessionFile(): string | undefined;
}

// PARITY SOURCE: pi coding-agent core/session-cwd.ts SessionCwdIssue, getMissingSessionCwdIssue,
// formatMissingSessionCwdPrompt, MissingSessionCwdChoice and getMissingSessionCwdOptions (v1.5.2
// :3-56; introduced upstream in 4ea883792). The wording of the prompt and of the options is
// upstream's. An in-memory session has no file and no issue; neither has one whose header records
// no cwd. Upstream names the interface SessionCwdIssue; it is MissingSessionCwdIssue here. The
// error formatter and MissingSessionCwdError (:35-38, :58-73) are not copied: nothing throws.
export function getMissingSessionCwdIssue(
  sessionManager: SessionCwdSource,
  fallbackCwd: string,
): MissingSessionCwdIssue | undefined {
  const sessionFile = sessionManager.getSessionFile();
  if (!sessionFile) {
    return undefined;
  }

  const sessionCwd = sessionManager.getCwd();
  if (!sessionCwd || existsSync(sessionCwd)) {
    return undefined;
  }

  return {
    sessionFile,
    sessionCwd,
    fallbackCwd,
  };
}

export function formatMissingSessionCwdPrompt(issue: MissingSessionCwdIssue): string {
  return `Session cwd does not exist: ${issue.sessionCwd}`;
}

/** How to open a session whose stored cwd is missing: run it in the current cwd once, or fork it there. */
export type MissingSessionCwdChoice = "continue" | "fork";

/** Prompt options for a missing session cwd, naming the current cwd; `undefined` cancels. */
export function getMissingSessionCwdOptions(
  issue: MissingSessionCwdIssue,
): Array<{ label: string; value: MissingSessionCwdChoice | undefined }> {
  return [
    { label: `Continue in ${issue.fallbackCwd} (asks again next time)`, value: "continue" },
    { label: `Fork into ${issue.fallbackCwd} (new session ID, original kept)`, value: "fork" },
    { label: "Cancel", value: undefined },
  ];
}

/**
 * Ask which way to open the session. Cancel is the button each host adds to a modal question (a
 * dismissed question too), so only the two choices are passed as items. Undefined: cancelled.
 */
export async function askMissingSessionCwd(
  issue: MissingSessionCwdIssue,
): Promise<MissingSessionCwdChoice | undefined> {
  const options = getMissingSessionCwdOptions(issue);
  const items = options
    .filter((option) => option.value !== undefined)
    .map((option) => option.label);
  const label = await platform().ui.ask(
    "warning",
    formatMissingSessionCwdPrompt(issue),
    { modal: true },
    items,
  );
  return options.find((option) => option.label === label)?.value;
}

/**
 * The issue of the session file at `sessionPath`, read from its header, or undefined when it has
 * none. A file that is missing or cannot be read has none either: the open that follows reports
 * that. The file is only read: `SessionManager.open` would initialise an empty file and migrate an
 * old one, and the question may end in Cancel.
 */
export function findMissingSessionCwd(
  sessionPath: string,
  fallbackCwd: string,
): MissingSessionCwdIssue | undefined {
  try {
    const header = parseSessionEntries(readFileSync(sessionPath, "utf8")).find(
      (entry) => entry.type === "session",
    );
    const sessionCwd = (header as { cwd?: unknown } | undefined)?.cwd;
    if (typeof sessionCwd !== "string") return undefined;
    return getMissingSessionCwdIssue(
      { getCwd: () => sessionCwd, getSessionFile: () => sessionPath },
      fallbackCwd,
    );
  } catch {
    return undefined;
  }
}

/**
 * Fork the session at `sourcePath` into `cwd`: a new session ID and a header that records `cwd`,
 * in `cwd`'s default session dir, where the session lists look. The source is not changed.
 */
export function forkSessionIntoCwd(sourcePath: string, cwd: string): SessionManager {
  return SessionManager.forkFrom(sourcePath, cwd);
}
