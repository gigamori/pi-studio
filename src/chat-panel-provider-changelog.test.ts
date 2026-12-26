import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarkdownTransformer } from "@earendil-works/pi-coding-agent";

const state = vi.hoisted(() => ({ readmePath: "" }));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    showQuickPick: vi.fn(),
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
  getReadmePath: () => state.readmePath,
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
const { registerPlatform } = await import("./core/platform.ts");

const PI_CHANGELOG =
  "# Changelog\n\n## [2.0.0] - 2026-11-01\n\n- pi two\n\n## [1.0.0]\n\n- pi one\n";
const PACKAGE_CHANGELOG =
  "# Changelog\n\n## [1.2.0] - 2026-11-01\n\n- the new thing\n\n## [1.1.0]\n\n- the old thing\n";

const roots: string[] = [];

beforeEach(() => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "changelog-provider-")));
  roots.push(root);
  mkdirSync(join(root, "pi"), { recursive: true });
  writeFileSync(join(root, "pi", "README.md"), "readme");
  writeFileSync(join(root, "pi", "CHANGELOG.md"), PI_CHANGELOG);
  state.readmePath = join(root, "pi", "README.md");
});

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider() {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.postEvent = vi.fn();
  return provider;
}

function registerSession(provider: any, transformers: MarkdownTransformer[]) {
  const session = {
    sessionId: "session-A",
    messages: [],
    extensionRunner: { getMarkdownTransformers: () => transformers },
  };
  provider.sessionTabRegistry.sessionRegistry.set("session-A", { sessionId: "session-A", session });
  provider.sessionTabRegistry._activeSessionId = "session-A";
  return session;
}

const SHOUT_ONE: MarkdownTransformer = (markdown, context) =>
  context.messageType === "changelog" ? markdown.replaceAll("pi one", "**PI ONE**") : markdown;

describe("/changelog", () => {
  it("is a built-in command that is not an extension command", () => {
    const provider = makeProvider();
    const session = {
      extensionRunner: { getRegisteredCommands: () => [] },
      resourceLoader: { getSkills: () => ({ skills: [] }), getPrompts: () => ({ prompts: [] }) },
    };

    const listed = provider
      .buildCommandCatalog(session)
      .filter((entry: any) => entry.label === "/changelog");

    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ category: "built-in" });
    expect(listed[0].isExtension).toBeUndefined();
    expect(provider.isUnknownSlashCommand("/changelog", session)).toBeUndefined();
  });

  it("shows pi's CHANGELOG, from the directory of the README, on the face that asked", async () => {
    const provider = makeProvider();

    await provider.executeCommandByLabel("/changelog", "face-1");

    expect(provider.postEvent).toHaveBeenCalledTimes(1);
    const [target, message] = provider.postEvent.mock.calls[0];
    expect(target).toEqual({ to: "surface", surfaceId: "face-1" });
    expect(message).toMatchObject({ kind: "markdown_doc", title: "pi changelog" });
    expect(message.markdown).toContain("## [2.0.0] - 2026-11-01");
    expect(message.markdown).toContain("- pi one");
    expect(message.markdown.indexOf("[2.0.0]")).toBeLessThan(message.markdown.indexOf("[1.0.0]"));
  });

  it("runs the session's extension markdown transformers on it as the changelog surface", async () => {
    const provider = makeProvider();
    const seen: unknown[] = [];
    registerSession(provider, [
      (markdown, context) => {
        seen.push(context);
        return markdown;
      },
      SHOUT_ONE,
    ]);
    provider.markdownColumnsBySurface.set("face-1", 61);

    await provider.executeCommandByLabel("/changelog", "face-1");

    const message = provider.postEvent.mock.calls[0][1];
    expect(message.markdown).toContain("- **PI ONE**");
    expect(message.markdown).not.toContain("- pi one");
    expect(message.markdown).toContain("- pi two");
    expect(seen).toEqual([{ messageType: "changelog", isStreaming: false, availableWidth: 61 }]);
  });

  it("falls back to the transcript's default width when no face reported one", async () => {
    const provider = makeProvider();
    const widths: number[] = [];
    registerSession(provider, [
      (markdown, context) => {
        widths.push(context.availableWidth);
        return markdown;
      },
    ]);

    await provider.executeCommandByLabel("/changelog", "face-1");

    expect(widths).toEqual([80]);
  });

  it("keeps pi's CHANGELOG as it is when a transformer throws or returns something that is not text", async () => {
    const provider = makeProvider();
    registerSession(provider, [
      () => {
        throw new Error("boom");
      },
      (() => 42) as unknown as MarkdownTransformer,
    ]);

    await provider.executeCommandByLabel("/changelog", "face-1");

    expect(provider.postEvent.mock.calls[0][1].markdown).toBe(
      "## [2.0.0] - 2026-11-01\n\n- pi two\n\n## [1.0.0]\n\n- pi one",
    );
  });

  it("leaves it as it is when the session has no markdown transformer", async () => {
    const provider = makeProvider();
    registerSession(provider, []);

    await provider.executeCommandByLabel("/changelog", "face-1");

    expect(provider.postEvent.mock.calls[0][1].markdown).toContain("- pi one");
  });

  it("says there are no entries when the CHANGELOG is not there", async () => {
    const provider = makeProvider();
    rmSync(join(state.readmePath, "..", "CHANGELOG.md"));

    await provider.executeCommandByLabel("/changelog", "face-1");

    expect(provider.postEvent.mock.calls[0][1]).toMatchObject({
      kind: "markdown_doc",
      markdown: "No changelog entries found.",
    });
  });
});

describe("the notice about updated extension packages at start-up", () => {
  function install(version: string) {
    const root = roots[0]!;
    const baseDir = join(root, "ext-pkg");
    mkdirSync(baseDir, { recursive: true });
    writeFileSync(join(baseDir, "package.json"), JSON.stringify({ name: "pi-fixture", version }));
    writeFileSync(join(baseDir, "CHANGELOG.md"), PACKAGE_CHANGELOG);
    const sourceInfo = {
      path: join(baseDir, "index.ts"),
      source: "npm:pi-fixture",
      scope: "user",
      origin: "package",
      baseDir,
      changelogPath: join(baseDir, "CHANGELOG.md"),
    };
    return { sourceInfo, key: JSON.stringify({ source: "npm:pi-fixture", scope: "user" }) };
  }

  function setup(options: { collapse?: boolean; messages?: number; lastSeen?: string } = {}) {
    const { sourceInfo, key } = install("1.2.0");
    const seen = new Map<string, string>();
    if (options.lastSeen !== undefined) seen.set(key, options.lastSeen);
    const settingsManager = {
      getCollapseChangelog: () => options.collapse ?? false,
      getExtensionChangelogVersion: (k: string) => seen.get(k),
      setExtensionChangelogVersion: vi.fn((k: string, v: string) => void seen.set(k, v)),
    };
    const ui = { notify: vi.fn(), ask: vi.fn(async () => undefined as string | undefined) };
    registerPlatform({ ui } as any);
    const provider = makeProvider();
    provider.settingsManager = settingsManager;
    const session = {
      messages: Array.from({ length: options.messages ?? 0 }, () => ({})),
      resourceLoader: { getExtensions: () => ({ extensions: [{ sourceInfo }] }) },
    };
    return { provider, session, settingsManager, ui, key, seen };
  }

  it("names the updated package in a notification with a Show button", async () => {
    const { provider, session, ui, settingsManager, key } = setup({ lastSeen: "1.0.0" });

    provider.announceExtensionChangelog(session);

    expect(ui.ask).toHaveBeenCalledWith(
      "info",
      "Extension updates: pi-fixture v1.2.0",
      { modal: false },
      ["Show"],
    );
    expect(ui.notify).not.toHaveBeenCalled();
    expect(settingsManager.setExtensionChangelogVersion).toHaveBeenCalledWith(key, "1.2.0");
  });

  it("opens the new entries on the active face when Show is chosen", async () => {
    const { provider, session, ui } = setup({ lastSeen: "1.1.0" });
    ui.ask.mockResolvedValueOnce("Show");

    provider.announceExtensionChangelog(session);
    await vi.waitFor(() => expect(provider.postEvent).toHaveBeenCalledTimes(1));

    const [target, message] = provider.postEvent.mock.calls[0];
    expect(target).toEqual({ to: "activeSurface" });
    expect(message).toMatchObject({ kind: "markdown_doc", title: "Extension Updates" });
    expect(message.markdown).toContain("## pi-fixture [1.2.0]");
    expect(message.markdown).toContain("- the new thing");
    expect(message.markdown).not.toContain("the old thing");
  });

  it("runs the session's extension markdown transformers on the card that Show opens", async () => {
    const { provider, session, ui } = setup({ lastSeen: "1.1.0" });
    const seen: unknown[] = [];
    Object.assign(session, {
      sessionId: "session-A",
      extensionRunner: {
        getMarkdownTransformers: () => [
          (markdown: string, context: unknown) => {
            seen.push(context);
            return markdown.replaceAll("the new thing", "**THE NEW THING**");
          },
        ],
      },
    });
    ui.ask.mockResolvedValueOnce("Show");

    provider.announceExtensionChangelog(session);
    await vi.waitFor(() => expect(provider.postEvent).toHaveBeenCalledTimes(1));

    const [target, message] = provider.postEvent.mock.calls[0];
    expect(target).toEqual({ to: "activeSurface" });
    expect(message.markdown).toContain("## pi-fixture [1.2.0]");
    expect(message.markdown).toContain("- **THE NEW THING**");
    expect(message.markdown).not.toContain("- the new thing");
    expect(seen).toEqual([{ messageType: "changelog", isStreaming: false, availableWidth: 80 }]);
  });

  it("opens the card as it is when Show is chosen and a transformer throws", async () => {
    const { provider, session, ui } = setup({ lastSeen: "1.1.0" });
    Object.assign(session, {
      sessionId: "session-A",
      extensionRunner: {
        getMarkdownTransformers: () => [
          () => {
            throw new Error("boom");
          },
        ],
      },
    });
    ui.ask.mockResolvedValueOnce("Show");

    provider.announceExtensionChangelog(session);
    await vi.waitFor(() => expect(provider.postEvent).toHaveBeenCalledTimes(1));

    expect(provider.postEvent.mock.calls[0][1].markdown).toContain("- the new thing");
  });

  it("opens nothing when the notification is dismissed", async () => {
    const { provider, session, ui } = setup({ lastSeen: "1.1.0" });

    provider.announceExtensionChangelog(session);
    await vi.waitFor(() => expect(ui.ask).toHaveBeenCalledTimes(1));
    await Promise.resolve();

    expect(provider.postEvent).not.toHaveBeenCalled();
  });

  it("is one line per package, with no button, when collapseChangelog is on", () => {
    const { provider, session, ui } = setup({ lastSeen: "1.1.0", collapse: true });

    provider.announceExtensionChangelog(session);

    expect(ui.notify).toHaveBeenCalledWith("info", "Updated pi-fixture to v1.2.0.");
    expect(ui.ask).not.toHaveBeenCalled();
  });

  it("only records the version of a package seen for the first time", () => {
    const { provider, session, ui, settingsManager, key } = setup();

    provider.announceExtensionChangelog(session);

    expect(settingsManager.setExtensionChangelogVersion).toHaveBeenCalledWith(key, "1.2.0");
    expect(ui.ask).not.toHaveBeenCalled();
    expect(ui.notify).not.toHaveBeenCalled();
  });

  it("does nothing for a session that has messages, and records nothing", () => {
    const { provider, session, ui, settingsManager } = setup({ lastSeen: "1.0.0", messages: 2 });

    provider.announceExtensionChangelog(session);

    expect(ui.ask).not.toHaveBeenCalled();
    expect(ui.notify).not.toHaveBeenCalled();
    expect(settingsManager.setExtensionChangelogVersion).not.toHaveBeenCalled();
  });

  it("does nothing in a host that does not announce, and records nothing", () => {
    const { provider, session, ui, settingsManager } = setup({ lastSeen: "1.0.0" });
    provider.announcesExtensionChangelog = () => false;

    provider.announceExtensionChangelog(session);

    expect(ui.ask).not.toHaveBeenCalled();
    expect(settingsManager.setExtensionChangelogVersion).not.toHaveBeenCalled();
  });

  it("does not stop the start when the extensions cannot be read", () => {
    const { provider, ui } = setup({ lastSeen: "1.0.0" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const session = {
      messages: [],
      resourceLoader: {
        getExtensions: () => {
          throw new Error("no loader");
        },
      },
    };

    expect(() => provider.announceExtensionChangelog(session)).not.toThrow();

    expect(ui.ask).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
