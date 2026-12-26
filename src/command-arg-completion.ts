/**
 * Host side of command argument completion: ask an extension command for the completions of
 * the argument text typed so far (`getArgumentCompletions`, the pi TUI's per-command hook).
 * The extension code runs on every query, so the call is bounded in time and the answer is
 * reduced to a short list of plain `{ value, label, description }` entries.
 */

import type { ArgCompletionItem } from "./webview/protocol.ts";

/** An extension that has not answered by now is treated as having nothing to offer. */
export const ARG_COMPLETION_TIMEOUT_MS = 1500;

/** Entries kept from one answer. */
export const ARG_COMPLETION_MAX_ITEMS = 50;

const MAX_VALUE_LENGTH = 1000;
const MAX_TEXT_LENGTH = 500;

export function normalizeArgCompletions(raw: unknown): ArgCompletionItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ArgCompletionItem[] = [];
  for (const entry of raw) {
    if (items.length >= ARG_COMPLETION_MAX_ITEMS) break;
    if (entry === null || typeof entry !== "object") continue;
    const { value, label, description } = entry as Record<string, unknown>;
    if (typeof value !== "string" || value.length > MAX_VALUE_LENGTH) continue;
    const item: ArgCompletionItem = {
      value,
      label: typeof label === "string" ? label.slice(0, MAX_TEXT_LENGTH) : value,
    };
    if (typeof description === "string") item.description = description.slice(0, MAX_TEXT_LENGTH);
    items.push(item);
  }
  return items;
}

/** The part of an `ExtensionRunner` this module reads. */
export interface ArgCompletionRunner {
  getCommand(name: string): { getArgumentCompletions?: (prefix: string) => unknown } | undefined;
}

/**
 * The completions the extension command `name` offers for `prefix`; an empty list when the
 * command is unknown, defines none, throws, answers with something else than a list, or does
 * not answer within {@link ARG_COMPLETION_TIMEOUT_MS}.
 */
export async function collectArgumentCompletions(
  runner: ArgCompletionRunner | undefined,
  name: string,
  prefix: string,
): Promise<ArgCompletionItem[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const command = runner?.getCommand(name);
    if (typeof command?.getArgumentCompletions !== "function") return [];
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ARG_COMPLETION_TIMEOUT_MS);
    });
    const raw = await Promise.race([
      Promise.resolve(command.getArgumentCompletions(prefix)),
      timedOut,
    ]);
    return normalizeArgCompletions(raw);
  } catch {
    return [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
