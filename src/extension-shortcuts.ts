/**
 * The shortcuts that extensions register with `pi.registerShortcut()`, as a plain list. A VS Code
 * key binding is a static declaration in `package.json`, so pi-studio cannot bind the keys an
 * extension asks for at run time; `Pi: Extension Shortcuts` lists them instead and runs the
 * chosen one, and the user can give that command a key of their own.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export interface ExtensionShortcutEntry {
  /** The key as the extension wrote it, lower-case (`ctrl+alt+p`). */
  key: string;
  /** The key for display (`Ctrl+Alt+P`). */
  label: string;
  description?: string;
  extensionPath: string;
  run(ctx: ExtensionContext): Promise<void>;
}

/** The part of an `ExtensionRunner` this module reads. */
export interface ShortcutRunner {
  getShortcuts(resolvedKeybindings: Record<string, never>): ReadonlyMap<
    string,
    {
      description?: string;
      extensionPath: string;
      handler: (ctx: ExtensionContext) => Promise<void> | void;
    }
  >;
}

/** `ctrl+alt+p` -> `Ctrl+Alt+P`. */
export function formatShortcutKey(key: string): string {
  return key
    .split("+")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("+");
}

/**
 * Every shortcut the runner knows, ordered by key. The runner is asked with no built-in key
 * bindings, so none is dropped for clashing with a pi key that does not exist here.
 */
export function listExtensionShortcuts(
  runner: ShortcutRunner | undefined,
): ExtensionShortcutEntry[] {
  let registered: ReturnType<ShortcutRunner["getShortcuts"]>;
  try {
    if (!runner) return [];
    registered = runner.getShortcuts({});
  } catch {
    return [];
  }
  return [...registered.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, shortcut]) => ({
      key,
      label: formatShortcutKey(key),
      description: shortcut.description,
      extensionPath: shortcut.extensionPath,
      run: async (ctx) => {
        await shortcut.handler(ctx);
      },
    }));
}
