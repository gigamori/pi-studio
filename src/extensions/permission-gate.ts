import { platform } from "../core/platform.ts";
import { type ExtensionAPI, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { trackShellCommandPrefix, withShellCommandPrefix } from "./shell-command-prefix.ts";

// Non-rm dangerous patterns. Kept as-is — no scope expansion beyond the claimed set.
const otherDangerousPatterns = [/\bsudo\b/i, /\b(chmod|chown)\b.*777/i];

/**
 * Detect a recursive `rm` regardless of flag spelling: `-r`, `-R`, bundled (`-rf`,
 * `-fr`), separated (`rm -f -r`), `--recursive`, and post-positional (`rm dir -r`).
 * The old single regex only matched `-r`/`-rf`/`--recursive` directly after `rm`, so
 * `rm -fr` / `rm -f -r` / `rm --force --recursive` slipped through (review H2).
 *
 * Known limitation: a textual heuristic on the literal command. It can false-POSITIVE
 * on an `rm`-like token inside an unquoted argument (e.g. `echo rm -rf`) — the fail-safe
 * direction (an extra confirm, never a missed one). It cannot see into variables, eval,
 * or scripts; bash is a best-effort hint, not a security boundary.
 */
export function isRecursiveRm(command: string): boolean {
  for (const segment of command.split(/[;|&\n]+/)) {
    const tokens = segment.trim().split(/\s+/);
    const rmIdx = tokens.findIndex((t) => t === "rm" || t.endsWith("/rm"));
    if (rmIdx === -1) continue;
    const hasRecursive = tokens.slice(rmIdx + 1).some(
      // short-flag bundle: single leading '-' (not '--') containing r/R, or `--recursive`
      (a) => /^-[a-zA-Z]*[rR]/.test(a) || a === "--recursive",
    );
    if (hasRecursive) return true;
  }
  return false;
}

// ----------------------------------------------------------------------------
// PowerShell patterns (2026-09-02, powershell-tool-guard-coverage.md §2.3)
//
// pi v0.84.4 ships a `powershell` built-in whose input schema is the same
// `{ command, timeout? }` bash uses, so the handler below gates both tools.
// The PATTERNS cannot be shared: PowerShell spells the same acts differently.
//
// Why isRecursiveRm above is NOT already enough, despite firing on some
// PowerShell text: its command test is `t === "rm" || t.endsWith("/rm")`, so
// it catches `rm -r <dir>` and — by accident, since `-Recurse` happens to
// satisfy its bundled-short-flag regex — `rm -Recurse <dir>`. It catches
// NOTHING else. `Remove-Item -Recurse`, `ri -r`, `del -Recurse` all pass it.
// Those accidental hits must not be read as "PowerShell is covered".
//
// `-Force` is deliberately absent from every signal below. On a PowerShell
// cmdlet it suppresses the confirmation prompt and permits read-only/hidden
// items; it is not bash's `-f` and says nothing about recoverability.
// ----------------------------------------------------------------------------

/** Remove-Item and its aliases. Compared lowercased; `rm` overlaps isRecursiveRm on purpose. */
const POWERSHELL_REMOVE_COMMANDS = new Set([
  "remove-item",
  "ri",
  "rm",
  "del",
  "erase",
  "rd",
  "rmdir",
]);

/**
 * `-Recurse` and any unambiguous abbreviation of it (`-r` through `-Recurs`).
 * Of Remove-Item's parameters only `-Recurse` begins with `r`, so the short
 * forms cannot collide with another parameter of the same cmdlet.
 *
 * An explicit switch value is accepted only when it TURNS THE SWITCH ON
 * (`-Recurse:$true` / `-Recurse:true`). `-Recurse:$false` states that the
 * delete is not recursive, so matching it would raise a confirm on a command
 * the user explicitly narrowed — noise that teaches people to click through
 * this dialog, not a fail-safe.
 */
const POWERSHELL_RECURSE_FLAG = /^-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?(?::\$?true)?$/i;

/**
 * Detect a recursive PowerShell delete in any alias spelling and with the
 * recursion flag in any position (`Remove-Item -Recurse x`, `ri x -r`,
 * `del -Recurse -Force x`).
 *
 * Same class of heuristic — and the same known limitation — as isRecursiveRm:
 * a textual scan of the literal command that can false-POSITIVE on a matching
 * token inside an unquoted argument, and cannot see into variables,
 * Invoke-Expression, or scripts. The fail-safe direction is an extra confirm,
 * never a missed one.
 */
export function isPowerShellRecursiveRemove(command: string): boolean {
  for (const segment of command.split(/[;|&\n]+/)) {
    const tokens = segment.trim().split(/\s+/);
    const cmdIdx = tokens.findIndex((t) => POWERSHELL_REMOVE_COMMANDS.has(t.toLowerCase()));
    if (cmdIdx === -1) continue;
    if (tokens.slice(cmdIdx + 1).some((a) => POWERSHELL_RECURSE_FLAG.test(a))) return true;
  }
  return false;
}

/**
 * Non-delete PowerShell danger signals. Each is bounded to one statement
 * (`[^;\n]*`) so a match cannot be assembled from two unrelated statements.
 *
 * Coverage choice. The first two are the direct category analogues of the
 * bash tier's existing entries — `Start-Process -Verb RunAs` for `sudo`, a
 * permissive `Set-ExecutionPolicy` for `chmod 777` — so they belong in a tier
 * that already claims that category. The last two (`-EncodedCommand`,
 * `Invoke-Expression`/`iex`) are the analogue of bash's `eval $VAR` /
 * `curl | sh`, which the bash tier leaves to the judge's "undetermined"
 * verdict. They are still included here because the two tiers are EXCLUSIVE
 * (index.ts's buildFactory): with `workspaceSandbox.shellReview` off there is
 * no judge to leave them to, and an opaque payload is precisely the case a
 * human should be shown. Matching is on the literal flag/cmdlet text only —
 * nothing here inspects what the payload does.
 *
 * `-e` (the shortest legal abbreviation of `-EncodedCommand`) is deliberately
 * not matched: it collides with too many unrelated single-letter arguments to
 * be a signal rather than noise. `-ec` is matched: PowerShell accepts it as
 * an unambiguous abbreviation of `-EncodedCommand` (review L-1), and unlike
 * `-e` it does not collide with another parameter's short form.
 */
const powershellDangerousPatterns = [
  /\bStart-Process\b[^;\n]*-Verb[\s:]+RunAs\b/i,
  /\bSet-ExecutionPolicy\b[^;\n]*\b(Bypass|Unrestricted)\b/i,
  /-(EncodedCommand|enc|ec)\b/i,
  /\b(Invoke-Expression|iex)\b/i,
];

/** Tools whose `{ command }` input this gate inspects. */
const GATED_SHELL_TOOLS = new Set(["bash", "powershell"]);

/**
 * Whether the gate asks before this command runs. The bash signals run for BOTH tools: `rm -rf` is
 * a legal PowerShell invocation (rm is an alias of Remove-Item) and Windows 11 ships a real
 * `sudo`, so dropping them for powershell would open a hole. The PowerShell signals run for the
 * powershell tool ONLY, so the bash tool's behavior is unchanged — widening bash's own danger set
 * would need its own decision. Shared by the tool_call hook below and by `/bash`. The caller
 * passes the string the shell actually runs: for bash, the command with `shellCommandPrefix`
 * put in front of it.
 */
export function isDangerousShellCommand(command: string, toolName: "bash" | "powershell"): boolean {
  return (
    isRecursiveRm(command) ||
    otherDangerousPatterns.some((p) => p.test(command)) ||
    (toolName === "powershell" &&
      (isPowerShellRecursiveRemove(command) ||
        powershellDangerousPatterns.some((p) => p.test(command))))
  );
}

export const permissionGateExtension: ExtensionFactory = (pi: ExtensionAPI) => {
  const prefixes = trackShellCommandPrefix(pi);

  pi.on("tool_call", async (event, ctx) => {
    if (!GATED_SHELL_TOOLS.has(event.toolName)) return undefined;
    const command = (event.input as { command?: string }).command;
    if (!command) return undefined;

    // Only the bash tool puts `shellCommandPrefix` in front of the command; powershell does not.
    const toolName = event.toolName as "bash" | "powershell";
    const judged =
      toolName === "bash" ? withShellCommandPrefix(command, prefixes.prefixFor(ctx)) : command;

    if (!isDangerousShellCommand(judged, toolName)) return undefined;

    let allow: boolean;
    if (ctx.hasUI) {
      // No session label here: the session's UI context puts the tab's name before the title of
      // every extension dialog (ChatCore.buildSessionUiContext), so the dialog stays attributable
      // when a background tab raises it, and a label here would show twice.
      allow = await ctx.ui.confirm("Dangerous command detected", judged);
    } else {
      const choice = await platform().ui.ask(
        "warning",
        `Dangerous command detected:\n\n${judged}`,
        { modal: true },
        ["Allow"],
      );
      allow = choice === "Allow";
    }

    if (!allow) {
      return { block: true, reason: "Blocked by user" };
    }
    return undefined;
  });
};
