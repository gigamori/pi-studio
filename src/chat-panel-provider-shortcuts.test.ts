import { beforeEach, describe, expect, it, vi } from "vitest";

const vs = vi.hoisted(() => ({
  showQuickPick: vi.fn(),
  showInformationMessage: vi.fn(),
  showErrorMessage: vi.fn(),
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vs.showInformationMessage,
    showErrorMessage: vs.showErrorMessage,
    showQuickPick: vs.showQuickPick,
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: [],
  },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: {},
  SettingsManager: { create: () => ({}) },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: async () => ({}),
  getAgentDir: () => "",
  collectEntriesForBranchSummary: () => [],
  generateBranchSummary: async () => ({}),
}));
vi.mock("@gigamori/pi-subagent", () => ({
  createSubagentTool: () => ({}),
  discoverAgents: async () => [],
}));
vi.mock("@gigamori/pi-todolist", () => ({
  buildTodolistProgress: () => ({}),
  getTodolistState: () => undefined,
  restoreActiveTodolist: () => {},
  setTodolistStateChangeCallback: () => {},
  cleanupTodolistSession: () => {},
}));

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function providerWith(shortcuts: Record<string, unknown>[]) {
  const ctx = { marker: "context" };
  const runner = {
    getShortcuts: vi.fn(() => new Map(shortcuts.map((s) => [s.shortcut as string, s] as const))),
    createContext: vi.fn(() => ctx),
  };
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  Object.defineProperty(provider, "session", { get: () => ({ extensionRunner: runner }) });
  return { provider, runner, ctx };
}

function surfaceOf(provider: any, id: string) {
  const postMessage = vi.fn();
  provider.surfaces.set(id, {
    id,
    host: { webview: { postMessage } },
    subscriptions: [],
    initSeen: false,
    kind: "sidebar",
  });
  provider.sidebarSurfaceId = id;
  provider.postEvent = vi.fn();
  return provider;
}

describe("ChatPanelProvider hotkeys", () => {
  const manifest = {
    contributes: {
      keybindings: [{ command: "pi-studio.open", key: "ctrl+alt+3" }],
      commands: [{ command: "pi-studio.open", title: "Pi: Open" }],
    },
  };

  function hotkeyProvider(shortcuts: Record<string, unknown>[] = []) {
    const { provider } = providerWith(shortcuts);
    provider.extensionContext = { extension: { packageJSON: manifest } };
    return surfaceOf(provider, "s1");
  }

  it("lists /hotkeys as a built-in command that is not an extension command", () => {
    const provider = hotkeyProvider();
    const session = {
      extensionRunner: { getRegisteredCommands: () => [] },
      resourceLoader: { getSkills: () => ({ skills: [] }), getPrompts: () => ({ prompts: [] }) },
    };

    const listed = provider.buildCommandCatalog(session).filter((c: any) => c.label === "/hotkeys");

    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ category: "built-in" });
    expect(listed[0].isExtension).toBeUndefined();
    expect(provider.isUnknownSlashCommand("/hotkeys", session)).toBeUndefined();
  });

  it("shows the keys of the manifest and the extension shortcuts on the face that typed /hotkeys", async () => {
    const provider = hotkeyProvider([
      {
        shortcut: "ctrl+alt+p",
        description: "Toggle plan mode",
        handler: vi.fn(),
        extensionPath: "/ext/plan/index.js",
      },
    ]);

    await provider.executeCommandByLabel("/hotkeys", "s1");

    const [target, message] = provider.postEvent.mock.calls[0];
    expect(target).toEqual({ to: "surface", surfaceId: "s1" });
    expect(message).toMatchObject({ kind: "info", title: "Keyboard shortcuts" });
    expect(message.body).toMatch(/Ctrl\+Alt\+3\s+Pi: Open/);
    expect(message.body).toMatch(/Ctrl\+Alt\+P\s+Toggle plan mode/);
    expect(message.copyText).toBe(message.body);
  });

  it("ignores an argument typed after /hotkeys", async () => {
    const provider = hotkeyProvider();

    await provider.executeCommandByLabel("/hotkeys now", "s1");

    expect(provider.postEvent).toHaveBeenCalledTimes(1);
    expect(provider.postEvent.mock.calls[0][1]).toMatchObject({ kind: "info" });
  });

  it("shows the list on the active face for the palette command", async () => {
    const provider = hotkeyProvider();

    await provider.showHotkeys();

    expect(provider.postEvent.mock.calls[0][0]).toEqual({ to: "surface", surfaceId: "s1" });
  });

  it("says so when no chat is open for the palette command", async () => {
    vs.showInformationMessage.mockClear();
    const { provider } = providerWith([]);
    provider.postEvent = vi.fn();

    await provider.showHotkeys();

    expect(provider.postEvent).not.toHaveBeenCalled();
    expect(vs.showInformationMessage).toHaveBeenCalledTimes(1);
  });
});

describe("ChatPanelProvider extension shortcuts", () => {
  beforeEach(() => {
    for (const fn of Object.values(vs)) fn.mockReset();
  });

  it("says so when no extension registered a shortcut", async () => {
    const { provider } = providerWith([]);

    await provider.showExtensionShortcuts();

    expect(vs.showInformationMessage).toHaveBeenCalledTimes(1);
    expect(vs.showQuickPick).not.toHaveBeenCalled();
  });

  it("lists the shortcuts in a pick list and runs the chosen one with the extension context", async () => {
    const handler = vi.fn();
    const { provider, ctx } = providerWith([
      {
        shortcut: "ctrl+alt+p",
        description: "Toggle plan mode",
        handler,
        extensionPath: "/ext/plan/index.js",
      },
      { shortcut: "f5", handler: vi.fn(), extensionPath: "/ext/other/index.js" },
    ]);
    vs.showQuickPick.mockImplementation(async (items: any[]) => items[0]);

    await provider.showExtensionShortcuts();

    const [items] = vs.showQuickPick.mock.calls[0]!;
    expect(items.map((i: any) => [i.label, i.description, i.detail])).toEqual([
      ["Ctrl+Alt+P", "Toggle plan mode", "/ext/plan/index.js"],
      ["F5", "", "/ext/other/index.js"],
    ]);
    expect(handler).toHaveBeenCalledWith(ctx);
  });

  it("runs nothing when the pick list is dismissed", async () => {
    const handler = vi.fn();
    const { provider } = providerWith([
      { shortcut: "f5", handler, extensionPath: "/ext/a/index.js" },
    ]);
    vs.showQuickPick.mockResolvedValue(undefined);

    await provider.showExtensionShortcuts();

    expect(handler).not.toHaveBeenCalled();
  });

  it("reports a failing handler instead of throwing", async () => {
    const { provider } = providerWith([
      {
        shortcut: "f5",
        handler: () => {
          throw new Error("kaboom");
        },
        extensionPath: "/ext/a/index.js",
      },
    ]);
    vs.showQuickPick.mockImplementation(async (items: any[]) => items[0]);

    await expect(provider.showExtensionShortcuts()).resolves.toBeUndefined();

    expect(vs.showErrorMessage).toHaveBeenCalledTimes(1);
    expect(vs.showErrorMessage.mock.calls[0]![0]).toContain("kaboom");
  });
});
