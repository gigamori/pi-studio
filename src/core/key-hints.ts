import { keyHint as piKeyHint, keyText as piKeyText } from "@earendil-works/pi-coding-agent";

type KeybindingId = Parameters<typeof piKeyText>[0];

/**
 * pi's `keyText`, unchanged. The package's global keybindings hold only the `tui.*` ids here (the
 * host never sets pi's own manager), so an `app.*` id gives "".
 */
export function keyText(keybinding: KeybindingId): string {
  return piKeyText(keybinding);
}

/**
 * pi's `keyHint`, or "" when the id has no key here. An `app.*` operation (expand a tool card,
 * copy, interrupt) is not bound to anything in pi-studio, so a hint for it would read " to expand"
 * with no key in front.
 */
export function keyHint(keybinding: KeybindingId, description: string): string {
  return piKeyText(keybinding) === "" ? "" : piKeyHint(keybinding, description);
}
