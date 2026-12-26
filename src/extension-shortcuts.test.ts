import { describe, expect, it, vi } from "vitest";
import { formatShortcutKey, listExtensionShortcuts } from "./extension-shortcuts.ts";

function shortcut(key: string, extra: Record<string, unknown> = {}) {
  return {
    shortcut: key,
    handler: vi.fn(),
    extensionPath: `/ext/${key.replace("+", "-")}/index.js`,
    ...extra,
  };
}

function runnerWith(entries: ReturnType<typeof shortcut>[]) {
  return {
    getShortcuts: vi.fn(() => new Map(entries.map((e) => [e.shortcut, e] as const))),
  };
}

describe("formatShortcutKey", () => {
  it.each([
    ["ctrl+alt+p", "Ctrl+Alt+P"],
    ["ctrl+shift+u", "Ctrl+Shift+U"],
    ["f5", "F5"],
    ["shift+tab", "Shift+Tab"],
    ["escape", "Escape"],
  ])("writes %s as %s", (key, expected) => {
    expect(formatShortcutKey(key)).toBe(expected);
  });
});

describe("listExtensionShortcuts", () => {
  it("lists every registered shortcut by key, with its description and extension", () => {
    const runner = runnerWith([
      shortcut("ctrl+shift+u", { description: "Switch preset" }),
      shortcut("ctrl+alt+p", { description: "Toggle plan mode" }),
    ]);

    const entries = listExtensionShortcuts(runner);

    expect(entries.map((e) => [e.key, e.label, e.description, e.extensionPath])).toEqual([
      ["ctrl+alt+p", "Ctrl+Alt+P", "Toggle plan mode", "/ext/ctrl-alt+p/index.js"],
      ["ctrl+shift+u", "Ctrl+Shift+U", "Switch preset", "/ext/ctrl-shift+u/index.js"],
    ]);
  });

  it("leaves the description out when an extension gave none", () => {
    const [entry] = listExtensionShortcuts(runnerWith([shortcut("f5")]));
    expect(entry!.description).toBeUndefined();
  });

  it("reads the shortcuts without any built-in key reserved, because no key is bound here", () => {
    const runner = runnerWith([shortcut("ctrl+c")]);

    expect(listExtensionShortcuts(runner)).toHaveLength(1);
    expect(runner.getShortcuts).toHaveBeenCalledWith({});
  });

  it("returns the registered handler so the entry can be run", async () => {
    const entry = shortcut("f5");
    const [listed] = listExtensionShortcuts(runnerWith([entry]));

    await listed!.run({} as never);

    expect(entry.handler).toHaveBeenCalledTimes(1);
  });

  it("returns nothing for a missing runner or one that cannot list", () => {
    expect(listExtensionShortcuts(undefined)).toEqual([]);
    expect(
      listExtensionShortcuts({
        getShortcuts: () => {
          throw new Error("boom");
        },
      }),
    ).toEqual([]);
  });
});
