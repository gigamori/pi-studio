import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const h = vi.hoisted(() => ({
  closeAllSessions: vi.fn(async () => {}),
  closeBrowserSurfaces: vi.fn(),
  providers: [] as unknown[],
  webHostSetting: false,
  remoteName: undefined as string | undefined,
  registeredCommands: [] as string[],
  commandHandlers: new Map<string, (...args: unknown[]) => unknown>(),
  config: {} as Record<string, unknown>,
  showInformationMessage: vi.fn(),
  showWarningMessage: vi.fn(),
  openSessionById: vi.fn(async (..._args: unknown[]) => {}),
  reviewAccessRules: vi.fn(async () => {}),
}));

vi.mock("vscode", () => {
  const disposable = () => ({ dispose: vi.fn() });
  return {
    window: {
      activeColorTheme: { kind: 2 },
      onDidChangeActiveColorTheme: vi.fn(disposable),
      createOutputChannel: vi.fn(() => ({ appendLine: vi.fn(), dispose: vi.fn() })),
      createStatusBarItem: vi.fn(() => ({ show: vi.fn(), dispose: vi.fn() })),
      registerWebviewViewProvider: vi.fn(disposable),
      registerWebviewPanelSerializer: vi.fn(disposable),
      registerUriHandler: vi.fn(disposable),
      showInformationMessage: h.showInformationMessage,
      showWarningMessage: h.showWarningMessage,
    },
    workspace: {
      registerTextDocumentContentProvider: vi.fn(disposable),
      onDidChangeWorkspaceFolders: vi.fn(disposable),
      onDidChangeConfiguration: vi.fn(disposable),
      getConfiguration: vi.fn(() => ({
        get: (key: string) => (key in h.config ? h.config[key] : undefined),
        inspect: (key: string) => ({
          globalValue: key === "browserAccess.power.enabled" ? h.webHostSetting : undefined,
        }),
      })),
    },
    env: {
      get remoteName() {
        return h.remoteName;
      },
    },
    commands: {
      executeCommand: vi.fn(),
      registerCommand: vi.fn((id: string, handler: (...args: unknown[]) => unknown) => {
        h.registeredCommands.push(id);
        h.commandHandlers.set(id, handler);
        return disposable();
      }),
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
  };
});
vi.mock("@earendil-works/pi-ai/bun-oauth", () => ({ registerBunOAuthFlows: vi.fn() }));
vi.mock("./chat-panel-provider.ts", () => ({
  ChatPanelProvider: class {
    static viewType = "pi-studio.chatPanel";
    static editorViewType = "pi-studio.chatPanelEditor";
    closeAllSessions = h.closeAllSessions;
    closeBrowserSurfaces = h.closeBrowserSurfaces;
    openSessionById = h.openSessionById;
    reviewAccessRules = h.reviewAccessRules;
    browserChatAvailability: () => boolean = () => false;
    constructor() {
      h.providers.push(this);
    }
  },
}));
vi.mock("./diff-provider.ts", () => ({
  PI_CHECKPOINT_SCHEME: "pi-checkpoint",
  PiCheckpointContentProvider: class {},
}));
vi.mock("./kanban/kanban-panel.ts", () => ({
  openKanbanPanel: vi.fn(),
  refreshKanbanPanel: vi.fn(),
}));
vi.mock("./tui-theme.ts", () => ({
  setUiThemeKind: vi.fn(),
  uiTheme: {},
  uiThemeKindForVscode: vi.fn(() => "dark"),
}));
vi.mock("./packages-controller.ts", () => ({ PackagesController: class {} }));
vi.mock("./readonly-view.ts", () => ({
  READONLY_VIEW_SCHEME: "pi-studio-view",
  ReadonlyViews: class {
    open = vi.fn();
    uri = vi.fn();
    dispose = vi.fn();
  },
}));
vi.mock("./extensions/index.ts", () => ({
  preloadLlmWikiFactory: vi.fn(),
  handOverClaudeAgentSdkSource: vi.fn(),
}));
vi.mock("./undelivered-fault-log.ts", () => ({
  createUndeliveredFaultSink: vi.fn(() => vi.fn()),
  UNDELIVERED_FAULT_CHANNEL: "Pi Errors",
}));

const { activate, deactivate } = await import("./extension.ts");
const { openKanbanPanel } = await import("./kanban/kanban-panel.ts");
const { BrowserChat } = await import("./browser-chat.ts");
const { RELOAD_RECORD_FILE, RestrictedAccess } = await import("./restricted-access.ts");
const { BrowserAccessOperations } = await import("./browser-access-operations.ts");
const { pinFor, startRegistry } = await import("./claude-agent-sdk/registry-fixture.ts");
const { claudeAgentSdkSource, registerClaudeAgentSdkHost } =
  await import("./claude-agent-sdk/source.ts");

const THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");
let savedTheme: unknown;

function makeContext(): any {
  return {
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
    extension: { packageJSON: { contributes: { configuration: [] } } },
    workspaceState: { get: vi.fn(() => undefined), update: vi.fn(async () => {}) },
  };
}

beforeEach(() => {
  savedTheme = (globalThis as Record<symbol, unknown>)[THEME_KEY];
  h.closeAllSessions.mockReset();
  h.closeAllSessions.mockImplementation(async () => {});
  h.closeBrowserSurfaces.mockReset();
  h.providers.length = 0;
  h.registeredCommands.length = 0;
  h.commandHandlers.clear();
  h.config = {};
  h.showInformationMessage.mockReset();
  h.showWarningMessage.mockReset();
  h.openSessionById.mockReset();
  h.openSessionById.mockImplementation(async () => {});
  h.webHostSetting = false;
  h.remoteName = undefined;
});

afterEach(async () => {
  await deactivate();
  (globalThis as Record<symbol, unknown>)[THEME_KEY] = savedTheme;
});

describe("deactivate", () => {
  it("resolves without closing anything when activate never created the provider", async () => {
    await expect(deactivate()).resolves.toBeUndefined();

    expect(h.closeAllSessions).not.toHaveBeenCalled();
  });

  it("closes every session of the provider activate created, once", async () => {
    await activate(makeContext());
    expect(h.providers).toHaveLength(1);

    await deactivate();
    await deactivate();

    expect(h.closeAllSessions).toHaveBeenCalledTimes(1);
    expect(h.closeAllSessions.mock.contexts[0]).toBe(h.providers[0]);
  });

  it("stops Restricted access for the end of the extension host before it closes the sessions", async () => {
    const order: string[] = [];
    const stop = vi.spyOn(RestrictedAccess.prototype, "stop").mockImplementation(async (reason) => {
      order.push(`restricted access: ${reason}`);
    });
    h.closeAllSessions.mockImplementation(async () => {
      order.push("sessions");
    });
    try {
      await activate(makeContext());

      await deactivate();

      expect(
        order,
        "the stop reason exit is the one the child closes the pages for with the restart code",
      ).toEqual(["restricted access: exit", "sessions"]);
    } finally {
      stop.mockRestore();
    }
  });

  it("sends the stop of a running Restricted access and writes the stop time before deactivate settles", async () => {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), "reload-record-"));
    const stop = vi.spyOn(RestrictedAccess.prototype, "stop").mockResolvedValue(undefined);
    const current = vi
      .spyOn(RestrictedAccess.prototype, "current", "get")
      .mockReturnValue({ state: "running", notices: [] });
    const context = makeContext();
    context.storageUri = { fsPath: path.join(storage, "ext") };
    context.workspaceState.update = vi.fn(() => new Promise(() => {}));
    try {
      await activate(context);
      const before = Date.now();

      await deactivate();

      expect(stop.mock.calls).toEqual([["exit"]]);
      const record = JSON.parse(
        fs.readFileSync(path.join(storage, "ext", RELOAD_RECORD_FILE), "utf8"),
      ) as Record<string, unknown>;
      expect(Object.keys(record), "the record holds the stop time only").toEqual(["stoppedAt"]);
      expect(record.stoppedAt).toBeGreaterThanOrEqual(before);
      expect(context.workspaceState.update).not.toHaveBeenCalled();
    } finally {
      stop.mockRestore();
      current.mockRestore();
      fs.rmSync(storage, { recursive: true, force: true });
    }
  });

  it("writes no reload record when Restricted access was not running", async () => {
    const storage = fs.mkdtempSync(path.join(os.tmpdir(), "reload-record-"));
    const context = makeContext();
    context.storageUri = { fsPath: storage };
    try {
      await activate(context);

      await deactivate();

      expect(fs.existsSync(path.join(storage, RELOAD_RECORD_FILE))).toBe(false);
    } finally {
      fs.rmSync(storage, { recursive: true, force: true });
    }
  });

  it("waits for the sessions to close before it settles", async () => {
    let finishClose!: () => void;
    h.closeAllSessions.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishClose = resolve;
        }),
    );
    await activate(makeContext());
    let settled = false;

    const deactivating = deactivate().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    finishClose();
    await deactivating;

    expect(settled).toBe(true);
  });

  it.each([
    [
      "rejects",
      () => {
        h.closeAllSessions.mockImplementation(async () => {
          throw new Error("close failed");
        });
      },
    ],
    [
      "throws synchronously",
      () => {
        h.closeAllSessions.mockImplementation((() => {
          throw new Error("close failed");
        }) as any);
      },
    ],
  ])("resolves and warns when closing the sessions %s", async (_label, arrange) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      arrange();
      await activate(makeContext());

      await expect(deactivate()).resolves.toBeUndefined();

      expect(h.closeAllSessions).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("Open in Browser", () => {
  it("registers the open and stop commands", async () => {
    await activate(makeContext());

    expect(h.registeredCommands).toContain("pi-studio.openChatInBrowser");
    expect(h.registeredCommands).toContain("pi-studio.stopBrowserChat");
  });

  it.each([
    [undefined, undefined],
    [{ pick: false, sessionId: "ignored" }, { pick: false }],
    [{ pick: true }, undefined],
    [{ pick: 0 }, undefined],
    [false, undefined],
    [null, undefined],
  ])(
    "passes only an explicit picker opt-out to the Power access URL command: %j",
    async (args, expected) => {
      const copy = vi
        .spyOn(BrowserChat.prototype, "copyPowerAccessUrl")
        .mockResolvedValue(undefined);
      try {
        await activate(makeContext());
        await h.commandHandlers.get("pi-studio.copyPowerAccessUrl")!(args);
        expect(copy).toHaveBeenCalledTimes(1);
        expect(copy.mock.calls[0]?.[0]).toEqual(expected);
      } finally {
        copy.mockRestore();
      }
    },
  );

  it("closes the browser pages before it closes the sessions", async () => {
    const order: string[] = [];
    h.closeBrowserSurfaces.mockImplementation(() => {
      order.push("pages");
    });
    h.closeAllSessions.mockImplementation(async () => {
      order.push("sessions");
    });
    await activate(makeContext());

    await deactivate();

    expect(order).toEqual(["pages", "sessions"]);
  });

  it.each([
    ["the setting is off", false, undefined, false],
    ["the setting is on in a local window", true, undefined, true],
    ["the setting is on in a remote window", true, "ssh-remote", false],
  ])(
    "lets the chat panel offer the button only when %s",
    async (_label, setting, remote, offered) => {
      h.webHostSetting = setting;
      h.remoteName = remote;
      await activate(makeContext());

      const provider = h.providers[0] as { browserChatAvailability(): boolean };

      expect(provider.browserChatAvailability()).toBe(offered);
    },
  );
});

describe("Pi: Open Kanban Board", () => {
  it.each([
    ["both settings are off", {}, false],
    ["only the kanban setting is on", { "taskflow.kanban.enabled": true }, false],
    ["only taskflow is on", { "taskflow.enabled": true }, false],
    [
      "taskflow and kanban are on",
      { "taskflow.enabled": true, "taskflow.kanban.enabled": true },
      true,
    ],
  ])("opens the board only while taskflow is on as well: %s", async (_label, config, opens) => {
    vi.mocked(openKanbanPanel).mockClear();
    h.config = config;
    await activate(makeContext());

    await h.commandHandlers.get("pi-studio.openKanban")!();

    expect(vi.mocked(openKanbanPanel).mock.calls.length).toBe(opens ? 1 : 0);
    expect(h.showInformationMessage.mock.calls.length).toBe(opens ? 0 : 1);
  });
});

describe("a vscode:// link that names a session", () => {
  const OPEN_BUTTON = "Open";

  async function uriHandler(): Promise<{ handleUri(uri: { query: string }): void }> {
    const vscode = await import("vscode");
    vi.mocked(vscode.window.registerUriHandler).mockClear();
    await activate(makeContext());
    return vi.mocked(vscode.window.registerUriHandler).mock.calls[0]![0] as any;
  }

  function askedToOpen(): (session: unknown) => Promise<boolean> {
    return h.openSessionById.mock.calls[0]![1] as any;
  }

  function stored(over: Record<string, unknown> = {}): unknown {
    return { id: "0123456789abcdef", name: undefined, firstMessage: "", ...over };
  }

  it("hands the session to the provider together with the question to ask first", async () => {
    const handler = await uriHandler();

    handler.handleUri({ query: "session=abc" });

    expect(h.openSessionById).toHaveBeenCalledTimes(1);
    expect(h.openSessionById.mock.calls[0]![0]).toBe("abc");
    expect(typeof h.openSessionById.mock.calls[0]![1]).toBe("function");
  });

  it.each(["", "other=1", "session="])("opens nothing for the link query %j", async (query) => {
    const handler = await uriHandler();

    handler.handleUri({ query });

    expect(h.openSessionById).not.toHaveBeenCalled();
  });

  it.each([
    ["Open is chosen", OPEN_BUTTON, true],
    ["the dialog is dismissed", undefined, false],
    ["another button is chosen", "Cancel", false],
  ])("lets the session open only when %s", async (_label, answer, opens) => {
    const handler = await uriHandler();
    handler.handleUri({ query: "session=abc" });
    h.showWarningMessage.mockResolvedValue(answer);

    const result = await askedToOpen()(stored({ name: "My work" }));

    expect(result).toBe(opens);
  });

  it("asks in a modal dialog, and names the session by its own name", async () => {
    const handler = await uriHandler();
    handler.handleUri({ query: "session=abc" });

    await askedToOpen()(stored({ name: "My work", firstMessage: "hello" }));

    expect(h.showWarningMessage).toHaveBeenCalledTimes(1);
    const [message, options, ...buttons] = h.showWarningMessage.mock.calls[0]!;
    expect(message).toBe('Open Pi session "My work"?');
    expect(options).toMatchObject({ modal: true });
    expect(buttons).toEqual([OPEN_BUTTON]);
  });

  it.each([
    [
      "the first message when the session has no name",
      { firstMessage: "fix\nthe   bug" },
      "fix the bug",
    ],
    ["the first message when the name is blank", { name: "  ", firstMessage: "hello" }, "hello"],
    ["the start of the id when there is neither", {}, "01234567"],
    ["a name cut to 80 characters", { name: "n".repeat(120) }, "n".repeat(80)],
  ])("names the session by %s", async (_label, over, expected) => {
    const handler = await uriHandler();
    handler.handleUri({ query: "session=abc" });

    await askedToOpen()(stored(over));

    expect(h.showWarningMessage.mock.calls[0]![0]).toBe(`Open Pi session "${expected}"?`);
  });

  it("is not asked about when the command opens the session", async () => {
    await activate(makeContext());

    await h.commandHandlers.get("pi-studio.openSessionById")!("abc");

    expect(h.openSessionById.mock.calls).toEqual([["abc"]]);
    expect(h.showWarningMessage).not.toHaveBeenCalled();
  });

  it("is not asked about when the kanban board opens the session", async () => {
    h.config = { "taskflow.enabled": true, "taskflow.kanban.enabled": true };
    vi.mocked(openKanbanPanel).mockClear();
    await activate(makeContext());
    await h.commandHandlers.get("pi-studio.openKanban")!();
    const callbacks = vi.mocked(openKanbanPanel).mock.calls[0]![1];

    await callbacks.openSessionById("abc");

    expect(h.openSessionById.mock.calls).toEqual([["abc"]]);
    expect(h.showWarningMessage).not.toHaveBeenCalled();
  });
});

describe("the read-only views", () => {
  it("registers the provider of the pi-studio-view scheme, keeps it to dispose, and hands the chat panel its open function", async () => {
    const vscode = await import("vscode");
    vi.mocked(vscode.workspace.registerTextDocumentContentProvider).mockClear();
    const context = makeContext();

    await activate(context);

    const registered = vi
      .mocked(vscode.workspace.registerTextDocumentContentProvider)
      .mock.calls.filter(([scheme]) => scheme === "pi-studio-view");
    expect(registered).toHaveLength(1);
    const provider = registered[0]![1] as unknown as { open: unknown; uri: unknown };
    expect(context.subscriptions).toContain(provider);
    expect((h.providers[0] as { openReadonlyView?: unknown }).openReadonlyView).toBe(provider.open);
    expect((h.providers[0] as { readonlyViewUri?: unknown }).readonlyViewUri).toBe(provider.uri);
  });
});

describe("Pi: Review Access Rules", () => {
  it("is a command of the window that runs the chat panel's review", async () => {
    h.reviewAccessRules.mockClear();
    await activate(makeContext());

    await h.commandHandlers.get("pi-studio.reviewAccessRules")!();

    expect(h.reviewAccessRules).toHaveBeenCalledTimes(1);
    expect(h.reviewAccessRules.mock.contexts[0]).toBe(h.providers[0]);
  });
});

describe("Restricted access after a window reload", () => {
  let storage: string;
  beforeEach(() => {
    storage = fs.mkdtempSync(path.join(os.tmpdir(), "reload-record-"));
  });
  afterEach(() => {
    fs.rmSync(storage, { recursive: true, force: true });
  });
  const activateWith = async (record: string | undefined) => {
    if (record !== undefined) fs.writeFileSync(path.join(storage, RELOAD_RECORD_FILE), record);
    const start = vi
      .spyOn(BrowserAccessOperations.prototype, "startRestricted")
      .mockResolvedValue(true);
    const context = makeContext();
    context.storageUri = { fsPath: storage };
    try {
      await activate(context);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return start.mock.calls.map((call) => call[0]);
    } finally {
      start.mockRestore();
    }
  };

  it("starts again for a record written 19 seconds ago, and removes it", async () => {
    const calls = await activateWith(JSON.stringify({ stoppedAt: Date.now() - 19_000 }));
    expect(calls).toEqual(["reload"]);
    expect(fs.existsSync(path.join(storage, RELOAD_RECORD_FILE))).toBe(false);
  });

  it("stays off for a record written 21 seconds ago, and removes it", async () => {
    const calls = await activateWith(JSON.stringify({ stoppedAt: Date.now() - 21_000 }));
    expect(calls).toEqual([]);
    expect(fs.existsSync(path.join(storage, RELOAD_RECORD_FILE))).toBe(false);
  });

  it("stays off without a record, and for a broken one, which it removes", async () => {
    expect(await activateWith(undefined)).toEqual([]);
    expect(await activateWith('{"stoppedAt":')).toEqual([]);
    expect(fs.existsSync(path.join(storage, RELOAD_RECORD_FILE))).toBe(false);
  });
});

describe("the Claude Agent SDK at activation", () => {
  let base: string;
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "activate-sdk-"));
  });
  afterEach(() => {
    registerClaudeAgentSdkHost(undefined);
    fs.rmSync(base, { recursive: true, force: true });
  });

  const contextWithPin = () => {
    const ext = path.join(base, "ext");
    fs.mkdirSync(path.join(ext, "dist"), { recursive: true });
    const pin = pinFor(Buffer.from("never delivered"), "1.2.3");
    fs.writeFileSync(path.join(ext, "dist", "claude-agent-sdk-pin.json"), JSON.stringify(pin));
    const context = makeContext();
    context.extensionUri = { fsPath: ext };
    context.globalStorageUri = { fsPath: path.join(base, "storage") };
    return context;
  };

  it("finishes activating while the download has not answered, and takes it down with the subscriptions", async () => {
    const registry = await startRegistry(() => {});
    try {
      h.config = {
        "claudeAgentSdk.enabled": true,
        "claudeAgentSdk.registry": registry.origin,
      };
      const context = contextWithPin();
      await activate(context);
      expect(h.providers).toHaveLength(1);
      expect(claudeAgentSdkSource()?.version).toBe("1.2.3");
      await vi.waitFor(() => expect(registry.hits).toHaveLength(1));
      expect(h.showInformationMessage).toHaveBeenCalledTimes(1);
      expect(String(h.showInformationMessage.mock.calls[0]![0])).toMatch(
        /downloading the Claude Agent SDK 1\.2\.3/,
      );

      for (const subscription of context.subscriptions as Array<{ dispose?: () => void }>) {
        try {
          subscription.dispose?.();
        } catch {
          continue;
        }
      }
      expect(claudeAgentSdkSource()).toBeUndefined();
    } finally {
      await registry.close();
    }
  });

  it("starts no download while the provider is off, and registers its source for a later reload", async () => {
    const registry = await startRegistry(() => {});
    try {
      h.config = { "claudeAgentSdk.registry": registry.origin };
      await activate(contextWithPin());
      expect(claudeAgentSdkSource()?.version).toBe("1.2.3");
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(registry.hits).toEqual([]);
      expect(h.showInformationMessage).not.toHaveBeenCalled();
      expect(h.showWarningMessage).not.toHaveBeenCalled();
    } finally {
      await registry.close();
    }
  });

  it("warns once and leaves the provider alone when this build has no pin and the provider is on", async () => {
    h.config = { "claudeAgentSdk.enabled": true };
    const context = makeContext();
    context.globalStorageUri = { fsPath: path.join(base, "storage") };
    await activate(context);
    expect(h.providers).toHaveLength(1);
    expect(claudeAgentSdkSource()).toBeUndefined();
    expect(h.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(String(h.showWarningMessage.mock.calls[0]![0])).toMatch(
      /Claude Agent SDK pin of this build cannot be read/,
    );
  });

  it("says nothing about a missing pin while the provider is off", async () => {
    const context = makeContext();
    context.globalStorageUri = { fsPath: path.join(base, "storage") };
    await activate(context);
    expect(claudeAgentSdkSource()).toBeUndefined();
    expect(h.showWarningMessage).not.toHaveBeenCalled();
  });
});
