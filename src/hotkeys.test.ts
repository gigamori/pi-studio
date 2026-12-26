import { describe, expect, it } from "vitest";
import { buildHotkeysText } from "./hotkeys.ts";

const KEYBINDINGS = [
  { command: "pi-studio.open", key: "ctrl+alt+3" },
  { command: "pi-studio.sendSelection", key: "ctrl+alt+l", when: "editorHasSelection" },
  {
    command: "pi-studio.overlayArrowDown",
    key: "down",
    when: "(focusedView == 'pi-studio.chatPanel') && pi-studio.overlayActive",
  },
  {
    command: "pi-studio.overlayArrowUp",
    key: "up",
    when: "(focusedView == 'pi-studio.chatPanel') && pi-studio.overlayActive",
  },
  {
    command: "pi-studio.overlayAccept",
    key: "enter",
    when: "(focusedView == 'pi-studio.chatPanel') && pi-studio.overlayActive",
  },
  {
    command: "pi-studio.overlayAccept",
    key: "tab",
    when: "(focusedView == 'pi-studio.chatPanel') && pi-studio.overlayActive",
  },
];

const COMMANDS = [
  { command: "pi-studio.open", title: "Pi: Open" },
  { command: "pi-studio.sendSelection", title: "Pi: Send Selection" },
  { command: "pi-studio.overlayArrowDown", title: "Pi: Overlay Arrow Down" },
];

function build(overrides: Partial<Parameters<typeof buildHotkeysText>[0]> = {}) {
  return buildHotkeysText({
    keybindings: KEYBINDINGS,
    commands: COMMANDS,
    shortcuts: [],
    ...overrides,
  });
}

describe("buildHotkeysText", () => {
  it("lists the keys the extension binds, with the title of the command and the condition", () => {
    const text = build();

    expect(text).toContain("Ctrl+Alt+3");
    expect(text).toMatch(/Ctrl\+Alt\+3\s+Pi: Open\n/);
    expect(text).toMatch(/Ctrl\+Alt\+L\s+Pi: Send Selection \(when editorHasSelection\)/);
  });

  it("gathers the keys that only work while a list or dialog is open on one line", () => {
    const text = build();

    expect(text).toContain("Down, Up, Enter, Tab");
    expect(text).not.toContain("Pi: Overlay Arrow Down");
    expect(text).not.toContain("pi-studio.overlayActive");
  });

  it("names the command id when the manifest has no title for it", () => {
    const text = build({
      keybindings: [{ command: "pi-studio.unknown", key: "ctrl+alt+9" }],
    });

    expect(text).toMatch(/Ctrl\+Alt\+9\s+pi-studio\.unknown/);
  });

  it("lists the keys that work inside the chat panel itself", () => {
    const text = build();

    expect(text).toMatch(/Ctrl\+Enter\s+Send while the agent is running/);
    expect(text).toMatch(/Ctrl\+F\s+Search the conversation/);
  });

  it("lists the four keys that move around the timeline", () => {
    const text = build();

    expect(text).toMatch(/Ctrl\+Home\s+Jump to the first message/);
    expect(text).toMatch(/Ctrl\+End\s+Jump to the latest message/);
    expect(text).toMatch(/Alt\+\u2191\s+Jump to the previous message you sent/);
    expect(text).toMatch(/Alt\+\u2193\s+Jump to the next message you sent/);
  });

  it("lists extension shortcuts with their description, or the extension file name without one", () => {
    const text = build({
      shortcuts: [
        {
          label: "Ctrl+Alt+P",
          description: "Toggle plan mode",
          extensionPath: "/ext/plan/index.js",
        },
        { label: "F5", extensionPath: "/ext/runner/main.js" },
      ],
    });

    expect(text).toMatch(/Ctrl\+Alt\+P\s+Toggle plan mode/);
    expect(text).toMatch(/F5\s+main\.js/);
    expect(text).toContain("Pi: Extension Shortcuts");
  });

  it("says that no extension shortcut is registered", () => {
    expect(build()).toContain("None registered in this session.");
  });

  it("ends with how to change a key", () => {
    const text = build();

    expect(text.trimEnd().split("\n").at(-1)).toContain("@command:pi-studio");
  });

  it("leaves out the list-and-dialog line when the manifest has no such key", () => {
    const text = build({ keybindings: KEYBINDINGS.slice(0, 2) });

    expect(text).not.toContain("list or dialog");
  });
});
