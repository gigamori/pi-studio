/**
 * The text of `/hotkeys` and `Pi: Show Hotkeys`: the keys pi-studio really has, not the pi CLI's
 * table. Most of the CLI's `app.*` keys do nothing here, so a copy of its table would list keys
 * that do not work. The keys come from the extension manifest (so the list cannot drift from
 * what `package.json` binds), plus the few keys the chat panel handles itself, plus the
 * shortcuts that extensions registered.
 */

import * as nodePath from "node:path";
import { formatShortcutKey } from "./extension-shortcuts.ts";

export interface ManifestKeybinding {
  key: string;
  command: string;
  when?: string;
}

export interface ManifestCommand {
  command: string;
  title?: string;
}

export interface HotkeyShortcut {
  label: string;
  description?: string;
  extensionPath: string;
}

export interface HotkeysInput {
  keybindings: readonly ManifestKeybinding[];
  commands: readonly ManifestCommand[];
  shortcuts: readonly HotkeyShortcut[];
}

/** Context key that the chat panel sets while one of its lists or dialogs is open. */
const OVERLAY_CONTEXT = "pi-studio.overlayActive";

const CHAT_PANEL_KEYS: readonly (readonly [string, string])[] = [
  ["Ctrl+Enter", "Send while the agent is running (steer or follow-up)"],
  ["Ctrl+F", "Search the conversation"],
  ["Ctrl+Home", "Jump to the first message"],
  ["Ctrl+End", "Jump to the latest message"],
  ["Alt+\u2191", "Jump to the previous message you sent"],
  ["Alt+\u2193", "Jump to the next message you sent"],
];

function table(rows: readonly (readonly [string, string])[]): string[] {
  const width = Math.max(...rows.map(([key]) => key.length));
  return rows.map(([key, text]) => `  ${key.padEnd(width)}  ${text}`);
}

export function buildHotkeysText(input: HotkeysInput): string {
  const titles = new Map(input.commands.map((c) => [c.command, c.title ?? c.command] as const));
  const overlayKeys: string[] = [];
  const bound: [string, string][] = [];
  for (const binding of input.keybindings) {
    const key = formatShortcutKey(binding.key);
    if (binding.when?.includes(OVERLAY_CONTEXT)) {
      overlayKeys.push(key);
      continue;
    }
    const title = titles.get(binding.command) ?? binding.command;
    bound.push([key, binding.when ? `${title} (when ${binding.when})` : title]);
  }

  const sections: string[][] = [];
  if (bound.length > 0) sections.push(["Keys bound by pi-studio", ...table(bound)]);
  if (overlayKeys.length > 0) {
    sections.push(["While a list or dialog in the chat is open", `  ${overlayKeys.join(", ")}`]);
  }
  sections.push(["In the chat panel", ...table(CHAT_PANEL_KEYS)]);
  sections.push([
    'Extension shortcuts (not bound; run "Pi: Extension Shortcuts" to use one)',
    ...(input.shortcuts.length > 0
      ? table(
          input.shortcuts.map(
            (s) => [s.label, s.description ?? nodePath.basename(s.extensionPath)] as const,
          ),
        )
      : ["  None registered in this session."]),
  ]);
  sections.push([
    "Change a key",
    '  Run "Preferences: Open Keyboard Shortcuts" and search for @command:pi-studio',
  ]);
  return sections.map((lines) => lines.join("\n")).join("\n\n");
}
