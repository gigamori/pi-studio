// cli-version.ts — the version of the user's `claude` CLI, to compare with the `claudeCodeVersion`
// the pinned SDK is built for (a CLI older than that may not list the newest models).
//
// The version comes from running the native executable the provider would run
// (`resolveClaudeCodeExecutable(packageDir)`) with `--version`: no shell, a short timeout, and
// never a `.cmd`/`.bat`/`.ps1` (those need cmd.exe or PowerShell). Anything that does not yield a
// version leaves it unknown, and an unknown version is never reported to the user.
import { execFile } from "node:child_process";
import * as path from "node:path";
import { resolveClaudeCodeExecutable } from "@gigamori/pi-claude-agent-sdk";

export const CLI_VERSION_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
const SHELL_SCRIPT_EXTENSIONS = new Set([".cmd", ".bat", ".ps1"]);
const VERSION_AT_START = /^(\d+)\.(\d+)\.(\d+)(?![\d.])/;

export type CliVersionResult =
  | { kind: "version"; version: string; executable: string }
  | { kind: "unknown"; reason: string; executable?: string };

/** The result of running the executable with `--version`. */
export interface CliRun {
  readonly code: number;
  readonly stdout: string;
}

export interface CliVersionDeps {
  /** Defaults to the provider's `resolveClaudeCodeExecutable`. */
  readonly resolveExecutable?: (packageDir: string) => string;
  /**
   * Runs `file` with `args` and resolves with its exit code and stdout. Rejects when it cannot start
   * or exceeds `timeoutMs`. Must not use a shell.
   */
  readonly run?: (file: string, args: readonly string[], timeoutMs: number) => Promise<CliRun>;
  readonly timeoutMs?: number;
}

/** `2.1.326 (Claude Code)` → `2.1.326`; undefined when the text does not start with x.y.z. */
export function parseCliVersion(stdout: string): string | undefined {
  const match = VERSION_AT_START.exec(stdout.trim());
  return match ? `${match[1]}.${match[2]}.${match[3]}` : undefined;
}

/** Numeric x.y.z comparison: negative when `a` is older than `b`, 0 when equal, positive when newer. */
export function compareVersions(a: string, b: string): number {
  const left = VERSION_AT_START.exec(a);
  const right = VERSION_AT_START.exec(b);
  if (!left || !right)
    throw new Error(`not x.y.z versions: ${JSON.stringify(a)}, ${JSON.stringify(b)}`);
  for (let i = 1; i <= 3; i++) {
    const diff = Number(left[i]) - Number(right[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}

export type CliVersionCheck =
  | { kind: "older"; cli: string; required: string }
  | { kind: "same"; cli: string; required: string }
  | { kind: "newer"; cli: string; required: string }
  | { kind: "unknown"; reason: string };

/** Compares a probe result with the CLI version the SDK is built for. */
export function checkCliVersion(
  result: CliVersionResult,
  required: string | undefined,
): CliVersionCheck {
  if (result.kind === "unknown") return { kind: "unknown", reason: result.reason };
  if (required === undefined || !VERSION_AT_START.test(required)) {
    return { kind: "unknown", reason: "the SDK's package.json has no claudeCodeVersion" };
  }
  const order = compareVersions(result.version, required);
  const kind = order < 0 ? "older" : order > 0 ? "newer" : "same";
  return { kind, cli: result.version, required };
}

function defaultRun(file: string, args: readonly string[], timeoutMs: number): Promise<CliRun> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { shell: false, timeout: timeoutMs, windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES },
      (error, stdout) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
          if (typeof code === "number") resolve({ code, stdout });
          else reject(error);
          return;
        }
        resolve({ code: 0, stdout });
      },
    );
  });
}

/** Runs the CLI the provider would run with `--version`. Never rejects. */
export async function probeCliVersion(
  packageDir: string,
  deps: CliVersionDeps = {},
): Promise<CliVersionResult> {
  const resolveExecutable = deps.resolveExecutable ?? resolveClaudeCodeExecutable;
  const run = deps.run ?? defaultRun;
  let executable: string;
  try {
    executable = resolveExecutable(packageDir);
  } catch (error) {
    return { kind: "unknown", reason: error instanceof Error ? error.message : String(error) };
  }
  if (SHELL_SCRIPT_EXTENSIONS.has(path.extname(executable).toLowerCase())) {
    return {
      kind: "unknown",
      reason: `${executable} is a shell script, which is not run to read a version`,
      executable,
    };
  }
  try {
    const { code, stdout } = await run(
      executable,
      ["--version"],
      deps.timeoutMs ?? CLI_VERSION_TIMEOUT_MS,
    );
    if (code !== 0) {
      return { kind: "unknown", reason: `${executable} --version exited with ${code}`, executable };
    }
    const version = parseCliVersion(stdout);
    if (version === undefined) {
      return {
        kind: "unknown",
        reason: `${executable} --version printed no x.y.z version`,
        executable,
      };
    }
    return { kind: "version", version, executable };
  } catch (error) {
    return {
      kind: "unknown",
      reason: `${executable} --version failed: ${error instanceof Error ? error.message : String(error)}`,
      executable,
    };
  }
}
