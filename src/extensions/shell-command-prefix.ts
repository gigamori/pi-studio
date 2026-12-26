import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// Leaf module: no `vscode` import, so the guards and `/bash` can share it without a vscode mock.

/**
 * The string the bash tool actually runs: pi's bash tool puts `shellCommandPrefix` and a newline
 * in front of the command (an empty prefix adds nothing, as in pi's own truthy test). A guard that
 * judges `event.input.command` alone never sees the prefix.
 */
export function withShellCommandPrefix(command: string, prefix: string | undefined): string {
  return prefix ? `${prefix}\n${command}` : command;
}

export interface ShellCommandPrefixSource {
  prefixFor(ctx: ExtensionContext): string | undefined;
}

type PrefixRead = { ok: true; value: string | undefined } | { ok: false };

/**
 * Tracks the `shellCommandPrefix` a session's bash tool will put in front of its commands.
 *
 * The bash tool captures the prefix when the runtime is built, so a later settings change does
 * not reach it until the next `/reload`. This returns the value taken once per session rather
 * than the live one, so the guards judge the prefix that is really used. The first
 * `session_start` of a session follows the runtime build and takes the value. A later
 * `session_start` on the same runtime (pi sends it again on every `bindExtensions`) keeps it,
 * since the tool was not rebuilt. `/reload` builds a new extension instance, which takes the value
 * at its own first `session_start`. A child session (subagent, skill-fork) gets no
 * `session_start`; its value is taken at the first judgment. While the settings cannot be read,
 * `prefixFor` returns no prefix, which judges the command alone as before, warns once, and reads
 * again on the next call.
 */
export function trackShellCommandPrefix(pi: ExtensionAPI): ShellCommandPrefixSource {
  const snapshots = new Map<string, string | undefined>();
  let warned = false;

  const keyOf = (ctx: ExtensionContext): string => {
    try {
      return ctx.sessionManager.getSessionId();
    } catch {
      return "";
    }
  };

  const read = (): PrefixRead => {
    try {
      const value = pi.getSettings().shellCommandPrefix;
      return { ok: true, value: typeof value === "string" && value.length > 0 ? value : undefined };
    } catch (e) {
      if (!warned) {
        warned = true;
        const message = e instanceof Error ? e.message : String(e);
        console.warn(
          `[shell-command-prefix] shellCommandPrefix could not be read; bash commands are judged without it: ${message}`,
        );
      }
      return { ok: false };
    }
  };

  pi.on("session_start", async (_event, ctx) => {
    const key = keyOf(ctx);
    if (snapshots.has(key)) return undefined;
    const result = read();
    if (result.ok) snapshots.set(key, result.value);
    return undefined;
  });

  return {
    prefixFor(ctx) {
      const key = keyOf(ctx);
      if (snapshots.has(key)) return snapshots.get(key);
      const result = read();
      if (!result.ok) return undefined;
      snapshots.set(key, result.value);
      return result.value;
    },
  };
}
