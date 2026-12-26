import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function read(relative: string): string {
  return fs.readFileSync(path.join(root, relative), "utf-8");
}

const manifest = JSON.parse(read("package.json"));
const extensionSource = read("src/extension.ts");

const COMMANDS = [
  {
    id: "pi-studio.composeInEditor",
    title: "Pi: Compose in Editor",
    handler: "composeInEditor",
  },
  {
    id: "pi-studio.useEditorContentAsPrompt",
    title: "Pi: Use Editor Content as Prompt",
    handler: "useEditorContentAsPrompt",
  },
  {
    id: "pi-studio.extensionShortcuts",
    title: "Pi: Extension Shortcuts",
    handler: "showExtensionShortcuts",
  },
  {
    id: "pi-studio.showHotkeys",
    title: "Pi: Show Hotkeys",
    handler: "showHotkeys",
  },
  {
    id: "pi-studio.bindChatToWorktree",
    title: "Pi: Bind Chat to Worktree…",
    handler: "bindChatToWorktree",
  },
];

describe.each(COMMANDS)("$title", ({ id, title, handler }) => {
  it("is declared once in the manifest with its palette title", () => {
    const declared = manifest.contributes.commands.filter(
      (c: { command: string }) => c.command === id,
    );
    expect(declared).toEqual([{ command: id, title }]);
  });

  it("is registered by the extension and calls the chat panel", () => {
    const registration = new RegExp(
      `registerCommand\\(\\s*"${id.replace(".", "\\.")}",\\s*\\(\\)\\s*=>\\s*chatPanelProvider\\.${handler}\\(\\)`,
    );
    expect(extensionSource).toMatch(registration);
  });

  it("stays in the command palette and has no default key binding", () => {
    const hidden = (manifest.contributes.menus.commandPalette ?? []).filter(
      (entry: { command: string; when?: string }) => entry.command === id && entry.when === "false",
    );
    expect(hidden).toEqual([]);
    const bound = manifest.contributes.keybindings.filter(
      (entry: { command: string }) => entry.command === id,
    );
    expect(bound, "a default key would compete with VS Code's own keys").toEqual([]);
  });
});
