import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function read(relative: string): string {
  return fs.readFileSync(path.join(root, relative), "utf-8");
}

describe("Pi: Open Settings command", () => {
  it("is declared in the manifest with a palette title", () => {
    const manifest = JSON.parse(read("package.json"));
    const command = manifest.contributes.commands.find(
      (c: { command: string }) => c.command === "pi-studio.openSettings",
    );
    expect(command).toEqual({ command: "pi-studio.openSettings", title: "Pi: Open Settings" });
  });

  it("is registered by the extension and opens the settings panel", () => {
    const source = read("src/extension.ts");
    const registration =
      /registerCommand\(\s*"pi-studio\.openSettings",\s*\(\)\s*=>\s*chatPanelProvider\.openSettingsPanel\(\)/;
    expect(source).toMatch(registration);
  });

  it("is not hidden from the palette", () => {
    const manifest = JSON.parse(read("package.json"));
    const declared = manifest.contributes.commands.filter(
      (c: { command: string }) => c.command === "pi-studio.openSettings",
    );
    expect(declared).toHaveLength(1);
    const hidden = (manifest.contributes.menus.commandPalette ?? []).filter(
      (entry: { command: string; when?: string }) =>
        entry.command === "pi-studio.openSettings" && entry.when === "false",
    );
    expect(hidden).toEqual([]);
  });
});
