import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const inspections = vi.hoisted(() => new Map<string, Record<string, unknown>>());
const showWarningMessage = vi.hoisted(() => vi.fn());
const executeCommand = vi.hoisted(() => vi.fn());

vi.mock("vscode", () => ({
  window: { showErrorMessage: vi.fn(), showInformationMessage: vi.fn(), showWarningMessage },
  commands: { executeCommand },
  workspace: {
    getConfiguration: vi.fn(() => ({
      get: () => undefined,
      inspect: (key: string) => inspections.get(key),
    })),
  },
  Uri: { parse: vi.fn() },
  ConfigurationTarget: { Global: 1 },
}));

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

const STATE_KEY = "pi.weakenedTogglesNoticeShown";

let state: Map<string, unknown>;

function provider() {
  const instance = Object.create(ChatPanelProvider.prototype);
  instance.extensionContext = {
    workspaceState: {
      get: (key: string) => state.get(key),
      update: async (key: string, value: unknown) => {
        state.set(key, value);
      },
    },
  };
  return instance as { maybeWarnWeakenedToggles(): void };
}

beforeEach(() => {
  state = new Map();
  inspections.clear();
  showWarningMessage.mockReset();
  showWarningMessage.mockResolvedValue(undefined);
  executeCommand.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ChatPanelProvider.maybeWarnWeakenedToggles", () => {
  it("warns once with the settings that work against the user's, and not again for the same set", () => {
    inspections.set("permissionGate.enabled", { globalValue: true, workspaceValue: false });
    inspections.set("mcp.enabled", { defaultValue: false, workspaceValue: true });

    provider().maybeWarnWeakenedToggles();
    provider().maybeWarnWeakenedToggles();

    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    const message = showWarningMessage.mock.calls[0]![0] as string;
    expect(message).toContain("pi.permissionGate.enabled is off here");
    expect(message).toContain("pi.mcp.enabled is on here");
    expect(state.get(STATE_KEY)).toBe("pi.mcp.enabled,pi.permissionGate.enabled");
  });

  it("warns again when the set changes, and after the workspace values went away and came back", () => {
    inspections.set("permissionGate.enabled", { globalValue: true, workspaceValue: false });
    provider().maybeWarnWeakenedToggles();
    inspections.set("codemode.enabled", { defaultValue: false, workspaceValue: true });
    provider().maybeWarnWeakenedToggles();
    expect(showWarningMessage).toHaveBeenCalledTimes(2);

    inspections.clear();
    provider().maybeWarnWeakenedToggles();
    expect(showWarningMessage).toHaveBeenCalledTimes(2);
    expect(state.get(STATE_KEY)).toBe("");

    inspections.set("permissionGate.enabled", { globalValue: true, workspaceValue: false });
    provider().maybeWarnWeakenedToggles();
    expect(showWarningMessage).toHaveBeenCalledTimes(3);
  });

  it("says nothing when no workspace value works against the user's", () => {
    inspections.set("permissionGate.enabled", { globalValue: true, workspaceValue: true });
    inspections.set("mcp.enabled", { defaultValue: false });
    provider().maybeWarnWeakenedToggles();
    expect(showWarningMessage).not.toHaveBeenCalled();
    expect(state.has(STATE_KEY)).toBe(false);
  });

  it("opens the workspace settings from the action, and only from the action", async () => {
    inspections.set("protectedPaths.enabled", { globalValue: true, workspaceValue: false });
    showWarningMessage.mockResolvedValueOnce("Open workspace settings");
    provider().maybeWarnWeakenedToggles();
    await vi.waitFor(() =>
      expect(executeCommand).toHaveBeenCalledWith("workbench.action.openWorkspaceSettings"),
    );

    executeCommand.mockReset();
    state.clear();
    showWarningMessage.mockResolvedValueOnce(undefined);
    provider().maybeWarnWeakenedToggles();
    await Promise.resolve();
    await Promise.resolve();
    expect(executeCommand).not.toHaveBeenCalled();
  });

  it("never throws: a notice is not worth a failed start", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const instance = Object.create(ChatPanelProvider.prototype);
    instance.extensionContext = {};
    expect(() => instance.maybeWarnWeakenedToggles()).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("weakened guards"));
  });
});
