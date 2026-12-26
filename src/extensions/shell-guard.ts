import { existsSync } from "node:fs";
import * as path from "node:path";
// Aliased: evaluateShellGuard takes an OS `platform` parameter.
import { platform as hostPlatform } from "../core/platform.ts";
import {
  getShellConfig,
  type ExtensionAPI,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { classifyShell, POSIX, resolveConfiguredShellPath } from "./workspace-sandbox.ts";

// ----------------------------------------------------------------------------
// Shell guard — Windows-only MSYS enforcement
// (2026-08-07_sandbox-msys-path-dialect.md, layer 1 of the two-layer design)
//
// Runs ALWAYS (no `pi.workspaceSandbox.enabled` toggle — decision 2026-08-07):
// blocks (or warns on) bash tool calls when the resolved shell is not an
// MSYS-family bash (Git Bash / MSYS2 / PortableGit). Independent from
// workspace-sandbox.ts's shellReview path-review feature, which still requires
// its own opt-in.
// ----------------------------------------------------------------------------

export type ShellGuardPolicy = "block" | "warn";

const MSYS_RUNTIME_DLL = "msys-2.0.dll";

/**
 * Detect an MSYS-family bash runtime (Git Bash, MSYS2, PortableGit) by
 * probing for msys-2.0.dll near the shell executable, rather than
 * `classifyShell`'s path-segment heuristic (design review H2,
 * 2026-08-07_sandbox-msys-path-dialect.md R-H2). `classifyShell` was built as
 * advisory text for the env preamble, where a misclassification only costs
 * one wrong sentence. Used as an enforcement gate, that same heuristic
 * false-blocks PortableGit (`...\PortableGit\bin\bash.exe` — a real, common
 * install layout whose path has no "git"/"msys"/"mingw" segment).
 * msys-2.0.dll is the actual MSYS2 runtime DLL every MSYS-family bash links
 * against; probing for it is a fact check, not a name guess.
 *
 * Two candidate locations (measured 2026-08-07, this machine's Git for
 * Windows install):
 *  - `<dir>/msys-2.0.dll` next to bash.exe itself — true for
 *    `<gitroot>/usr/bin/bash.exe` (the `where bash.exe` PATH-fallback result,
 *    and MSYS2's own standard layout).
 *  - `<dir>/../usr/bin/msys-2.0.dll` — true for `<gitroot>/bin/bash.exe`,
 *    a thin shim with no DLL beside it; Git for Windows AND PortableGit both
 *    ship this exact `bin/` + `usr/bin/` layout.
 *
 * `exists` is injected (default `existsSync`) so tests can probe fixed
 * fixture paths without touching the real filesystem.
 */
export function isMsysRuntime(
  shellPath: string,
  exists: (p: string) => boolean = existsSync,
): boolean {
  const dir = path.dirname(shellPath);
  if (exists(path.join(dir, MSYS_RUNTIME_DLL))) return true;
  const parentUsrBin = path.join(path.dirname(dir), "usr", "bin", MSYS_RUNTIME_DLL);
  return exists(parentUsrBin);
}

/** Human-readable shell kind for the block/warn message only (not the gate decision). */
function describeShellKind(shellPath: string): string {
  switch (classifyShell(shellPath)) {
    case "wsl":
      return "WSL";
    case "cygwin":
      return "Cygwin";
    case "msys":
      // Should not reach here (isMsysRuntime already returned true), kept for
      // exhaustiveness — a shell classifyShell calls "msys" without the DLL
      // present would be a broken/partial install.
      return "an MSYS-classified shell missing its runtime DLL";
    default:
      return "an unrecognized shell";
  }
}

const NON_GIT_BASH_SETTING = "pi.shellGuard.nonGitBash";

export interface ShellGuardOptions {
  /**
   * The shellPath the bash tool will ACTUALLY resolve with — i.e. pi's
   * `SettingsManager.getShellPath()`, which is what `bash.ts` passes to
   * `getShellConfig` (agent-session.ts → createLocalBashOperations).
   *
   * Injected rather than read from VS Code config because the two can disagree
   * (measured 2026-08-07): the VS Code setting is only ever *written into* the
   * SettingsManager, so a value already stored in the global
   * `~/.pi/agent/settings.json` — put there by an earlier session, by the pi
   * CLI, or by hand — keeps driving bash even when the VS Code setting reads
   * empty. Gating on the VS Code value in that state checks a DIFFERENT shell
   * than the one that runs, which is exactly the divergence this guard exists
   * to close.
   *
   * Omitted (unit tests, child sessions whose deps are not threaded through)
   * → falls back to the VS Code setting, preserving prior behaviour.
   */
  getEffectiveShellPath?: () => string | undefined;
}

export function createShellGuardExtension(options: ShellGuardOptions = {}): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    shellGuardBody(pi, options);
  };
}

/** Back-compat bare factory (VS Code config only) — keeps existing call sites/tests working. */
export const shellGuardExtension: ExtensionFactory = createShellGuardExtension();

/** What the guard decides about running a command in the resolved shell. */
export type ShellGuardVerdict =
  | { kind: "pass" }
  | { kind: "warn"; reason: string }
  | { kind: "block"; reason: string };

/**
 * The guard's judgment, shared by the `bash` tool_call hook below and by the commands a user runs
 * with `/bash`: is the shell pi resolves an MSYS-family bash, and if not, does the policy block or
 * only warn. `platform` is injectable so the Windows-only rule can be tested anywhere.
 */
export function evaluateShellGuard(
  options: ShellGuardOptions = {},
  platform: NodeJS.Platform = process.platform,
): ShellGuardVerdict {
  if (platform !== "win32") return { kind: "pass" }; // MSYS-dialect concern is win32-only

  const config = hostPlatform().config.getConfiguration("pi");
  const configuredShellPath = options.getEffectiveShellPath
    ? options.getEffectiveShellPath()
    : resolveConfiguredShellPath(config);

  let shellPath: string;
  try {
    shellPath = getShellConfig(configuredShellPath).shell;
  } catch {
    // No bash found at all — the bash tool will fail on its own when invoked
    // (bash.ts calls the same getShellConfig and throws there); nothing to gate.
    return { kind: "pass" };
  }

  if (isMsysRuntime(shellPath)) return { kind: "pass" }; // Git Bash / MSYS2 / PortableGit.

  const policy = (config.get<string>("shellGuard.nonGitBash") ?? "block") as ShellGuardPolicy;
  // The call-to-action differs by policy (2026-08-07 wording fix): under
  // "block" it tells the user how to allow the shell anyway; under "warn" the
  // shell is ALREADY allowed, so the same "set it to warn" sentence would be
  // telling a user who already set "warn" to set "warn" — replaced with a
  // pointer to the setting instead of a redundant instruction.
  const baseReason =
    `Bash sandbox: the resolved shell (${POSIX(shellPath)}) is ${describeShellKind(shellPath)}, ` +
    `not Git Bash/MSYS.`;
  return policy === "warn"
    ? {
        kind: "warn",
        reason: `${baseReason} Allowed because "${NON_GIT_BASH_SETTING}" is set to "warn".`,
      }
    : {
        kind: "block",
        reason: `${baseReason} Set "${NON_GIT_BASH_SETTING}" to "warn" to allow it anyway.`,
      };
}

function shellGuardBody(pi: ExtensionAPI, options: ShellGuardOptions): void {
  const verdict = evaluateShellGuard(options);
  if (verdict.kind === "pass") return;
  const policy: ShellGuardPolicy = verdict.kind;
  const reason = verdict.reason;

  let warned = false;

  pi.on("tool_call", async (event, ctx) => {
    // bash ONLY, and pi v0.84.4's `powershell` built-in is deliberately NOT
    // added here (powershell-tool-guard-coverage.md §2.1/I-3). This guard's
    // entire judgment is "which bash binary did pi resolve, and is it
    // MSYS-family" — a question with no PowerShell counterpart. Widening the
    // condition would emit the block text below ("the resolved shell ... is
    // <kind>, not Git Bash/MSYS") against a tool that never consults that
    // shell, i.e. an unreadable block for a non-existent problem.
    //
    // powershell IS covered by the other three shell guards —
    // workspace-sandbox.ts's shellReview tier, permission-gate.ts, and
    // checkpoint-manager.ts. Its absence here is a decision, not an oversight.
    if (event.toolName !== "bash") return undefined;

    if (policy === "warn") {
      if (!warned) {
        warned = true;
        console.warn("[shell-guard] %s", reason);
        if (ctx.hasUI) {
          ctx.ui.notify(reason, "warning");
        } else {
          hostPlatform().ui.notify("warning", reason);
        }
      }
      return undefined;
    }

    return { block: true, reason };
  });
}
