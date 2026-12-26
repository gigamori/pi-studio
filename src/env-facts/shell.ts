import { win32 } from "node:path";
import type { ShellFact, ShellKind } from "./types.ts";

// PARITY SOURCE: pi coding-agent utils/shell.ts isLegacyWslBashPath (v1.5.2)
function isLegacyWslBashPath(path: string): boolean {
  const normalized = win32.normalize(path).toLowerCase();
  const systemRoot = process.env.SystemRoot;
  if (systemRoot) {
    if (!/^[a-z]:[\\/]/i.test(systemRoot)) return false;
    return ["System32", "Sysnative"].some(
      (directory) => normalized === win32.join(systemRoot, directory, "bash.exe").toLowerCase(),
    );
  }
  // Fall back to conventional launcher paths only when the Windows directory is unknown.
  return /^[a-z]:\\windows\\(?:system32|sysnative)\\bash\.exe$/.test(normalized);
}

/**
 * Classify a resolved bash path by path SEGMENT, not bare substring — a plain
 * `includes("git")` also matches unrelated installs (`…\digitalis\bash.exe`).
 * The single implementation: extensions/workspace-sandbox.ts re-exports it for shell-guard, so
 * the shell the guard enforces and the shell the env-preamble describes come from one
 * classifier. It lives here because this module imports neither `vscode` nor pi, which the
 * skill scripts need.
 * The legacy WSL launcher test is pi's own `isLegacyWslBashPath`, copied above: `bash.exe` in
 * `System32` or `Sysnative` under `%SystemRoot%`, compared whole; the conventional
 * `X:\Windows\…` paths only when `SystemRoot` is unset. Keeping the two in agreement means a shell
 * pi treats as legacy-WSL is not described here as something else.
 */
export function classifyShell(shellPath: string): ShellKind {
  const norm = shellPath.replace(/\//g, "\\").toLowerCase();
  if (isLegacyWslBashPath(shellPath)) return "wsl";
  if (/(^|\\)wsl[^\\]*(\\|$)/.test(norm)) return "wsl";
  if (/(^|\\)cygwin[^\\]*(\\|$)/.test(norm)) return "cygwin";
  if (/(^|\\)(git|msys\d*|mingw\d*)(\\|$)/.test(norm)) return "msys";
  return "unknown";
}

/** The shell fact exists only on win32 (separator and mount-prefix drama is a Windows concern). */
export function shellFactFor(
  platform: NodeJS.Platform,
  shellPath: string | undefined,
): ShellFact | undefined {
  if (platform !== "win32" || !shellPath) return undefined;
  return { kind: classifyShell(shellPath), path: shellPath };
}
