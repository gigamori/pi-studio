// browser-operation.ts — the `/browser` operations of the chat host (Browser Access). A leaf module:
// the command reading (core/command-policy.ts), the page policy (browser/policy.ts) and the
// extension's operations (browser-access-operations.ts) read the same names.

/** The operations `/browser [<words>]` names. */
export const BROWSER_OPERATIONS = [
  "menu",
  "open",
  "power url",
  "power reset",
  "power stop",
  "restricted on",
  "restricted off",
  "restricted restart",
  "restricted url",
] as const;

export type BrowserOperation = (typeof BROWSER_OPERATIONS)[number];

/** Whether a line is a `/browser` line (the name alone, or followed by words). */
export function isBrowserOperationLine(line: string): boolean {
  return /^\/browser(?:\s|$)/.test(line.trim());
}

/** The operation the words after `/browser` name, or undefined when they name none. */
export function parseBrowserOperation(words: string | undefined): BrowserOperation | undefined {
  const text = (words ?? "").trim().split(/\s+/).filter(Boolean).join(" ").toLowerCase();
  if (text === "") return "menu";
  return (BROWSER_OPERATIONS as readonly string[]).includes(text)
    ? (text as BrowserOperation)
    : undefined;
}
