// workspace-cwd.ts — cwd resolution basis for pi-studio.
//
// Workspace-relative resolution must be based on
// session cwd (primary workspace root), never the Extension Host's process.cwd()
// (which points at the host install directory, not the workspace).

import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { platform } from "./core/platform.ts";

/**
 * Resolve a workspace-basis cwd: prefer the given session cwd, then the first
 * workspace folder, then the agent config dir (no-folder fallback, matches
 * determineSessionCwd's D6 anchor). Never falls back to process.cwd().
 */
export function resolveWorkspaceCwd(sessionCwd?: string): string {
  return sessionCwd || platform().workspace.folders()[0]?.fsPath || getAgentDir();
}
