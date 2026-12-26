import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { buildVscodeRows } from "./settings-panel/vscode-rows.ts";
import { globalSettingsFilePath } from "./settings-panel/settings-file-write.ts";

const fakeConfiguration = vi.hoisted(() => ({
  updates: [] as { id: string; value: unknown; target: unknown }[],
  inspected: [] as string[],
  inspection: undefined as unknown,
  values: {} as Record<string, unknown>,
  gets: [] as string[],
  order: [] as string[],
  remoteName: undefined as string | undefined,
}));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({}),
  createStubTheme: () => ({}),
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  env: {
    get remoteName() {
      return fakeConfiguration.remoteName;
    },
  },
  workspace: {
    getConfiguration: (section?: string) => {
      const settingId = (key: string) => (section ? `${section}.${key}` : key);
      return {
        get: (key: string) => {
          fakeConfiguration.gets.push(settingId(key));
          return fakeConfiguration.values[settingId(key)];
        },
        inspect: (key: string) => {
          fakeConfiguration.inspected.push(settingId(key));
          return fakeConfiguration.inspection;
        },
        update: async (key: string, value: unknown, target: unknown) => {
          fakeConfiguration.updates.push({ id: settingId(key), value, target });
          fakeConfiguration.order.push(`update:${settingId(key)}`);
        },
      };
    },
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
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
const { EXTENSION_TOGGLE_KEYS } = await import("./extensions/index.ts");

function makeProvider(contextExtras: Record<string, unknown> = {}): any {
  const context = {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
    ...contextExtras,
  };
  return new (ChatPanelProvider as any)({ fsPath: "/ext" }, context);
}

const manifest = JSON.parse(
  fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"),
    "utf-8",
  ),
);

let savedAgentDir: string | undefined;

beforeEach(() => {
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  fakeConfiguration.updates.length = 0;
  fakeConfiguration.inspected.length = 0;
  fakeConfiguration.inspection = undefined;
  fakeConfiguration.values = {};
  fakeConfiguration.gets.length = 0;
  fakeConfiguration.order.length = 0;
  fakeConfiguration.remoteName = undefined;
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
});

const onWindows = process.platform === "win32";

describe.skipIf(!onWindows)(
  "the agent directory the settings panel writes under, on Windows",
  () => {
    it.each([
      ["/c/Users/<user>/.pi/agent", "C:\\Users\\<user>\\.pi\\agent"],
      ["/mnt/d/work/agent", "D:\\work\\agent"],
      ["/cygdrive/e/agent", "E:\\agent"],
    ])("is the Windows form of the Git Bash, WSL or Cygwin drive path %s", (given, expected) => {
      process.env.PI_CODING_AGENT_DIR = given;

      const dir = makeProvider().createSettingsPanelHost().agentDir();

      expect(dir).toBe(expected);
      expect(globalSettingsFilePath(dir)).toBe(`${expected}\\settings.json`);
    });

    it.each(["C:\\Users\\<user>\\.pi\\agent", "D:/work/agent", "\\\\server\\share\\agent"])(
      "keeps the path %s as it is",
      (given) => {
        process.env.PI_CODING_AGENT_DIR = given;

        expect(makeProvider().createSettingsPanelHost().agentDir()).toBe(given);
      },
    );
  },
);

describe("the settings panel host reads and writes pi.* VS Code settings", () => {
  it("updates the setting under the pi section without the pi. prefix, at the Global target", async () => {
    const host = makeProvider().createSettingsPanelHost();

    await host.vscodeUpdate("pi.subagent.enabled", true);

    expect(fakeConfiguration.updates).toEqual([
      { id: "pi.subagent.enabled", value: true, target: 1 },
    ]);
  });

  it("clears the Global value by updating it with undefined", async () => {
    const host = makeProvider().createSettingsPanelHost();

    await host.vscodeUpdate("pi.subagent.depthLimit", undefined);

    expect(fakeConfiguration.updates).toEqual([
      { id: "pi.subagent.depthLimit", value: undefined, target: 1 },
    ]);
  });

  it.each(["workbench.colorTheme", "subagent.enabled", "pi.", "pi"])(
    "refuses to update the key %j, which is not a key of the pi section written in full",
    async (key) => {
      const host = makeProvider().createSettingsPanelHost();

      await expect(host.vscodeUpdate(key, "x")).rejects.toThrow(key);

      expect(fakeConfiguration.updates).toEqual([]);
    },
  );

  it("inspects the setting under the pi section without the pi. prefix", () => {
    const host = makeProvider().createSettingsPanelHost();
    fakeConfiguration.inspection = { workspaceValue: true };

    expect(host.vscodeInspect("pi.subagent.enabled")).toEqual({ workspaceValue: true });
    expect(fakeConfiguration.inspected).toEqual(["pi.subagent.enabled"]);
  });

  it("inspects nothing outside the pi section", () => {
    const host = makeProvider().createSettingsPanelHost();
    fakeConfiguration.inspection = { workspaceValue: true };

    expect(host.vscodeInspect("workbench.colorTheme")).toBeUndefined();
    expect(host.vscodeInspect("subagent.enabled")).toBeUndefined();
    expect(fakeConfiguration.inspected).toEqual([]);
  });
});

describe("the settings panel controller of the provider", () => {
  it("has a row for each pi.* key of the extension manifest", () => {
    const controller = makeProvider({
      extension: { packageJSON: manifest },
    }).getSettingsPanelController();

    const rows = buildVscodeRows(manifest);
    expect(rows.length).toBeGreaterThan(50);
    for (const row of rows) {
      expect(controller.findVscodeRow(row.key)?.kind, row.key).toBe(row.kind);
    }
  });

  it("has no VS Code rows, and still starts, when the context carries no extension", () => {
    const controller = makeProvider().getSettingsPanelController();

    expect(controller.findVscodeRow("pi.shellPath")).toBeUndefined();
  });

  it("writes a row through its own host to the pi section at the Global target", async () => {
    const controller = makeProvider({
      extension: { packageJSON: manifest },
    }).getSettingsPanelController();

    const outcome = await controller.write(
      "pi.subagent.enabled",
      { kind: "value", value: true },
      { surface: "vscode" },
    );

    expect(outcome.ok).toBe(true);
    expect(fakeConfiguration.updates).toEqual([
      { id: "pi.subagent.enabled", value: true, target: 1 },
    ]);
  });

  it("warns, through its own host, that a workspace value overrides the one it wrote", async () => {
    fakeConfiguration.inspection = { workspaceFolderValue: false };
    const controller = makeProvider({
      extension: { packageJSON: manifest },
    }).getSettingsPanelController();

    const outcome = await controller.write(
      "pi.subagent.enabled",
      { kind: "value", value: true },
      { surface: "vscode" },
    );

    expect(outcome.ok && outcome.warnings).toHaveLength(1);
    expect(fakeConfiguration.inspected).toEqual(["pi.subagent.enabled"]);
  });
});

describe("the kind of surface the settings panel messages report for an origin", () => {
  function messagesHostWith(kind?: string) {
    const provider = makeProvider();
    if (kind !== undefined) provider.surfaces.set("origin-1", { id: "origin-1", kind });
    return provider.createSettingsPanelMessagesHost();
  }

  it.each([
    ["sidebar", "vscode"],
    ["editor", "vscode"],
    ["browser", "page"],
  ])("reports a %s face as %s", (kind, expected) => {
    expect(messagesHostWith(kind).surfaceKind("origin-1")).toBe(expected);
  });

  it("reports an origin that is no known face as a page", () => {
    expect(messagesHostWith().surfaceKind("origin-1")).toBe("page");
  });
});

describe("opening a VS Code setting from the settings panel of the provider", () => {
  async function openSettingsCalls() {
    const vscode = await import("vscode");
    return vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.filter((call) => call[0] === "workbench.action.openSettings");
  }

  function providerWithFaces() {
    const provider = makeProvider({ extension: { packageJSON: manifest } });
    const face = (id: string, kind: string) =>
      provider.surfaces.set(id, {
        id,
        host: { webview: { postMessage: vi.fn() }, post: vi.fn() },
        subscriptions: [],
        initSeen: false,
        kind,
      });
    face("side-1", "sidebar");
    face("editor-1", "editor");
    face("page-1", "browser");
    return provider;
  }

  beforeEach(async () => {
    vi.mocked((await import("vscode")).commands.executeCommand).mockClear();
  });

  it.each(["side-1", "editor-1"])(
    "opens a read-only row in the VS Code settings, by its full key, for the face %s",
    async (origin) => {
      const provider = providerWithFaces();

      await provider.handleCommand({
        kind: "settings_open_vscode",
        origin,
        key: "pi.experimental.modelsDevImport",
      });

      expect(await openSettingsCalls()).toEqual([
        ["workbench.action.openSettings", "pi.experimental.modelsDevImport"],
      ]);
    },
  );

  it.each(["pi.shellPath", "pi.mcp.enabled", "pi.subagent.enabled", "pi.notInTheManifest"])(
    "opens nothing for %s, a face asking for a row that it edits or that does not exist",
    async (key) => {
      const provider = providerWithFaces();

      await provider.handleCommand({ kind: "settings_open_vscode", origin: "side-1", key });

      expect(await openSettingsCalls()).toEqual([]);
    },
  );

  it("opens nothing for a page, through the command route and in the message layer alike", async () => {
    const provider = providerWithFaces();
    const key = "pi.experimental.modelsDevImport";

    await provider.handleCommand({ kind: "settings_open_vscode", origin: "page-1", key });
    const opened = provider.settingsPanelMessages.openVscodeSetting("page-1", key);

    expect(opened).toBe(false);
    expect(await openSettingsCalls()).toEqual([]);
  });

  it("opens nothing for an origin that is no known face", async () => {
    const provider = providerWithFaces();

    const opened = provider.settingsPanelMessages.openVscodeSetting(
      "gone-1",
      "pi.experimental.modelsDevImport",
    );

    expect(opened).toBe(false);
    expect(await openSettingsCalls()).toEqual([]);
  });
});

describe("writing a guard setting from the settings panel of the provider", () => {
  function providerWithFaces() {
    const provider = makeProvider({ extension: { packageJSON: manifest } });
    provider.ensureSession = vi.fn(async () => {});
    const face = (id: string, kind: string) =>
      provider.surfaces.set(id, {
        id,
        host: { webview: { postMessage: vi.fn() }, post: vi.fn() },
        subscriptions: [],
        initSeen: false,
        kind,
      });
    face("side-1", "sidebar");
    face("editor-1", "editor");
    face("page-1", "browser");
    return provider;
  }

  function send(provider: any, origin: string, key: string, request: unknown) {
    return provider.handleCommand({ kind: "settings_write", origin, key, request });
  }

  const guards: [string, unknown][] = [
    ["pi.permissionGate.enabled", true],
    ["pi.shellGuard.nonGitBash", "warn"],
    ["pi.oauth.callbackHost", "0.0.0.0"],
  ];
  const accepted: [string, unknown][] = [["pi.claudeAgentSdk.strictMcpConfig", false]];

  it.each(guards)(
    "stores nothing of %s sent by a page, for a write or for a reset",
    async (key, written) => {
      const provider = providerWithFaces();

      await send(provider, "page-1", key, { kind: "value", value: written });
      await send(provider, "page-1", key, { kind: "reset" });

      expect(fakeConfiguration.updates).toEqual([]);
    },
  );

  it.each(guards)(
    "stores %s sent by a face of VS Code in a local window under the pi section without the pi. prefix, at the Global target",
    async (key, written) => {
      for (const origin of ["side-1", "editor-1"]) {
        fakeConfiguration.updates.length = 0;
        const provider = providerWithFaces();

        await send(provider, origin, key, { kind: "value", value: written });
        await send(provider, origin, key, { kind: "reset" });

        expect(fakeConfiguration.updates, origin).toEqual([
          { id: key, value: written, target: 1 },
          { id: key, value: undefined, target: 1 },
        ]);
      }
    },
  );

  it.each(accepted)("stores %s sent by a page", async (key, written) => {
    const provider = providerWithFaces();

    await send(provider, "page-1", key, { kind: "value", value: written });
    await send(provider, "page-1", key, { kind: "reset" });

    expect(fakeConfiguration.updates).toEqual([
      { id: key, value: written, target: 1 },
      { id: key, value: undefined, target: 1 },
    ]);
  });

  it("stores nothing for a write sent by an origin that is no known face", async () => {
    const provider = providerWithFaces();

    await provider.settingsPanelMessages.write("gone-1", "pi.permissionGate.enabled", {
      kind: "value",
      value: true,
    });

    expect(fakeConfiguration.updates).toEqual([]);
  });
});

describe("the settings snapshot of the provider", () => {
  function providerWithSession() {
    const provider = makeProvider({ extension: { packageJSON: manifest } });
    provider.settingsManager = SettingsManager.inMemory();
    return provider;
  }

  async function snapshotOf(provider: any) {
    fakeConfiguration.gets.length = 0;
    fakeConfiguration.inspected.length = 0;
    return (await provider.getSettingsPanelController().snapshot())!;
  }

  function reflectOf(snapshot: any, key: string): string | undefined {
    const row = snapshot.vscodeRows.find((candidate: any) => candidate.key === key);
    if (row) return row.reflect;
    return snapshot.modelPairs.find((pair: any) => Object.values(pair.keys).includes(key))?.reflect;
  }

  it("reads the value of each row under the pi section without the pi. prefix", async () => {
    fakeConfiguration.values = { "pi.subagent.depthLimit": 5 };

    const snapshot = await snapshotOf(providerWithSession());

    expect(snapshot.vscodeRows.find((row: any) => row.key === "pi.subagent.depthLimit").value).toBe(
      5,
    );
    expect(fakeConfiguration.gets).toContain("pi.subagent.depthLimit");
    expect(fakeConfiguration.gets.filter((id) => id.startsWith("pi.pi."))).toEqual([]);
  });

  it("inspects the rows under the pi section, and shows an override on every row but a machine-scoped one", async () => {
    fakeConfiguration.inspection = { workspaceValue: 9 };

    const snapshot = await snapshotOf(providerWithSession());

    const viewOf = (key: string) => snapshot.vscodeRows.find((row: any) => row.key === key);
    expect(viewOf("pi.subagent.depthLimit").workspaceOverride).toEqual({
      layer: "workspace",
      value: 9,
    });
    expect(viewOf("pi.subagent.depthLimit").reflect).toBe("workspace-override");
    expect(viewOf("pi.shellGuard.nonGitBash").workspaceOverride).toBeUndefined();
    expect(fakeConfiguration.inspected).toContain("pi.subagent.depthLimit");
    expect(fakeConfiguration.inspected).not.toContain("pi.shellGuard.nonGitBash");
    expect(fakeConfiguration.inspected.filter((id) => id.startsWith("pi.pi."))).toEqual([]);
  });

  it("classes every key of the extension toggle list, written with its pi. prefix, as rebuilding the services", async () => {
    const snapshot = await snapshotOf(providerWithSession());

    expect(EXTENSION_TOGGLE_KEYS.length).toBeGreaterThan(30);
    for (const key of EXTENSION_TOGGLE_KEYS) {
      expect(reflectOf(snapshot, `pi.${key}`), key).toBe("services-rebuild");
    }
  });

  it("classes no row outside the extension toggle list as rebuilding the services", async () => {
    const snapshot = await snapshotOf(providerWithSession());
    const listed = new Set<string>(EXTENSION_TOGGLE_KEYS.map((key) => `pi.${key}`));

    const others = snapshot.vscodeRows.filter((row: any) => !listed.has(row.key));

    expect(others.length).toBeGreaterThan(20);
    expect(others.filter((row: any) => row.reflect === "services-rebuild")).toEqual([]);
  });

  it("tells the controller a change of a toggle-list key rebuilds the services, by its full key only", () => {
    const host = makeProvider().createSettingsPanelHost();

    expect(host.vscodeRebuildsServices("pi.shellPath")).toBe(true);
    expect(host.vscodeRebuildsServices("shellPath")).toBe(false);
    expect(host.vscodeRebuildsServices("pi.pi.shellPath")).toBe(false);
    expect(host.vscodeRebuildsServices("pi.tabNameMaxLength")).toBe(false);
  });

  it.each([
    ["pi.subagent.enabled", "subagent-rebuild"],
    ["pi.subagent.depthLimit", "subagent-rebuild"],
    ["pi.hideThinkingBlock", "ui-config"],
    ["pi.taskflow.reminderMode", "session-reload"],
    ["pi.taskflow.sweepMax", "session-reload"],
    ["pi.taskflow.routerModel", "next-use"],
    ["pi.tabNameMaxLength", "next-use"],
  ])("gives %s the class %s", async (key, expected) => {
    const snapshot = await snapshotOf(providerWithSession());

    expect(reflectOf(snapshot, key)).toBe(expected);
  });

  const KEYS_OF_CLASS: Record<string, string[]> = {
    "services-rebuild": [
      "pi.skillFork.enabled",
      "pi.projectTrust.requireExplicitTrust",
      "pi.workspaceSandbox.enabled",
      "pi.shellGuard.nonGitBash",
      "pi.workspaceSandbox.allowedPaths",
      "pi.workspaceSandbox.shellReview",
      "pi.shellPath",
      "pi.permissionGate.enabled",
      "pi.protectedPaths.enabled",
      "pi.rulesDirectory.enabled",
      "pi.rulesDirectory.supportClaudeRules",
      "pi.nestedAgentsMd.enabled",
      "pi.todolist.enabled",
      "pi.roleMode.enabled",
      "pi.btw.enabled",
      "pi.remove.enabled",
      "pi.shellTimeout.enabled",
      "pi.shellTimeout.seconds",
      "pi.decisionModels.servers",
      "pi.askUser.enabled",
      "pi.taskflow.enabled",
      "pi.claudeAgentSdk.enabled",
      "pi.taskflow.kanban.enabled",
      "pi.handoff.enabled",
      "pi.userDefinedTools.enabled",
      "pi.experimental.stripAvailableTools",
      "pi.gitCheckpoint.enabled",
      "pi.experimental.systemPromptEditor",
      "pi.llmWiki.enabled",
      "pi.llmWiki.execTimeoutMs",
      "pi.mcp.enabled",
      "pi.codemode.enabled",
      "pi.mcp.enableInChildSessions",
      "pi.childSession.mcp.declaredChildren",
      "pi.childSession.model.basicProvider",
      "pi.childSession.model.basicModel",
      "pi.childSession.model.basicThinking",
      "pi.childSession.model.proProvider",
      "pi.childSession.model.proModel",
      "pi.childSession.model.proThinking",
      "pi.childSession.model.ultraProvider",
      "pi.childSession.model.ultraModel",
      "pi.childSession.model.ultraThinking",
      "pi.childSession.stopGraceSeconds",
      "pi.childSession.timeoutSeconds",
    ],
    "subagent-rebuild": [
      "pi.subagent.enabled",
      "pi.subagent.contextMode",
      "pi.subagent.nested",
      "pi.subagent.depthLimit",
      "pi.subagent.explicitModels",
    ],
    "ui-config": ["pi.hideThinkingBlock"],
    "session-reload": ["pi.taskflow.reminderMode", "pi.taskflow.sweepMax"],
    "reload-only": [
      "pi.claudeAgentSdk.autoDownload",
      "pi.claudeAgentSdk.path",
      "pi.claudeAgentSdk.registry",
    ],
    "next-use": [
      "pi.enableSkillCommands",
      "pi.tabNameMaxLength",
      "pi.oauth.callbackHost",
      "pi.decisionModels.roles",
      "pi.workspaceSandbox.shellReviewDeciderThreshold",
      "pi.workspaceSandbox.shellReviewDeciderTimeoutSeconds",
      "pi.workspaceSandbox.shellReviewEngine",
      "pi.workspaceSandbox.shellReviewProvider",
      "pi.workspaceSandbox.shellReviewModel",
      "pi.gitCheckpoint.autoLimit",
      "pi.gitCheckpoint.manualLimit",
      "pi.browserChat.allowRemoteImages",
      "pi.taskflow.routerProvider",
      "pi.taskflow.routerModel",
      "pi.claudeAgentSdk.residentSession",
      "pi.claudeAgentSdk.promptCacheTtl",
      "pi.claudeAgentSdk.entrypoint",
      "pi.claudeAgentSdk.settingSources",
      "pi.claudeAgentSdk.strictMcpConfig",
      "pi.claudeAgentSdk.webTools",
      "pi.experimental.modelsDevImport",
      "pi.experimental.modelsDevImportExclude",
      "pi.browserAccess.caddyDir",
      "pi.browserAccess.power.enabled",
      "pi.browserAccess.power.origins",
      "pi.browserAccess.power.portRange",
      "pi.browserAccess.power.unresponsiveTimeoutSeconds",
      "pi.browserAccess.restricted.auditDir",
      "pi.browserAccess.restricted.graceSeconds",
      "pi.browserAccess.restricted.origins",
      "pi.browserAccess.restricted.portRange",
      "pi.browserAccess.restricted.reauthSeconds",
      "pi.browserAccess.restricted.scratchDir",
      "pi.browserAccess.restricted.shareVsCodeHistory",
      "pi.browserAccess.restricted.writablePaths",
      "pi.usageLimitResume.fiveHour",
      "pi.usageLimitResume.weeklyOrLonger",
    ],
  };
  const classified = Object.entries(KEYS_OF_CLASS).flatMap(([reflect, keys]) =>
    keys.map((key) => [key, reflect] as const),
  );

  it("classifies each pi.* key of the manifest once, so a key added to package.json needs a decision here", () => {
    const manifestKeys = manifest.contributes.configuration.flatMap((section: any) =>
      Object.keys(section.properties),
    );
    const listed = classified.map(([key]) => key);

    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...manifestKeys].sort());
  });

  it("gives every key of the manifest the class listed for it", async () => {
    const snapshot = await snapshotOf(providerWithSession());

    const actual = Object.fromEntries([
      ...snapshot.vscodeRows.map((row: any) => [row.key, row.reflect]),
      ...snapshot.modelPairs.flatMap((pair: any) =>
        (Object.values(pair.keys) as string[])
          .filter((key) => key.startsWith("pi."))
          .map((key) => [key, pair.reflect]),
      ),
    ]);

    expect(actual).toEqual(Object.fromEntries(classified));
  });

  it("gives the toggle-list keys exactly the services-rebuild class, with no key of that class outside the list", () => {
    const listed = EXTENSION_TOGGLE_KEYS.map((key) => `pi.${key}`);

    expect([...KEYS_OF_CLASS["services-rebuild"]!].sort()).toEqual([...listed].sort());
  });
});

describe("the value the provider reads for a VS Code setting", () => {
  function hostWithValues(values: Record<string, unknown>) {
    fakeConfiguration.values = values;
    fakeConfiguration.gets.length = 0;
    return makeProvider().createSettingsPanelHost();
  }

  it("reads a full key once, under the pi section without the pi. prefix", () => {
    const host = hostWithValues({ "pi.shellPath": "/bin/zsh" });

    expect(host.vscodeSetting("pi.shellPath")).toBe("/bin/zsh");
    expect(fakeConfiguration.gets).toEqual(["pi.shellPath"]);
  });

  it.each(["shellPath", "pi.", "pi", ""])(
    "reads nothing for the key %j, which is not a pi.* setting",
    (key) => {
      const host = hostWithValues({ "pi.shellPath": "/bin/zsh" });

      expect(host.vscodeSetting(key)).toBeUndefined();
      expect(fakeConfiguration.gets).toEqual([]);
    },
  );
});

describe("what the provider does after the panel saved a VS Code setting", () => {
  function providerWithRefreshLog() {
    const provider = makeProvider({ extension: { packageJSON: manifest } });
    vi.spyOn(provider, "refreshUiConfig").mockImplementation(() => {
      fakeConfiguration.order.push("refresh");
    });
    return provider;
  }

  it("sends the faces their interface settings again after the hide-thinking setting is written and after it is reset", async () => {
    const controller = providerWithRefreshLog().getSettingsPanelController();

    await controller.write(
      "pi.hideThinkingBlock",
      { kind: "value", value: true },
      { surface: "vscode" },
    );
    await controller.write("pi.hideThinkingBlock", { kind: "reset" }, { surface: "vscode" });

    expect(fakeConfiguration.order).toEqual([
      "update:pi.hideThinkingBlock",
      "refresh",
      "update:pi.hideThinkingBlock",
      "refresh",
    ]);
  });

  it("does not send them again after another setting is written", async () => {
    const controller = providerWithRefreshLog().getSettingsPanelController();

    await controller.write(
      "pi.subagent.enabled",
      { kind: "value", value: true },
      { surface: "vscode" },
    );
    await controller.write(
      "pi.tabNameMaxLength",
      { kind: "value", value: 12 },
      { surface: "page" },
    );

    expect(fakeConfiguration.order).toEqual([
      "update:pi.subagent.enabled",
      "update:pi.tabNameMaxLength",
    ]);
  });

  it("neither saves nor sends them again for a value the row refuses", async () => {
    const controller = providerWithRefreshLog().getSettingsPanelController();

    const outcome = await controller.write(
      "pi.hideThinkingBlock",
      { kind: "value", value: "yes" },
      { surface: "vscode" },
    );

    expect(outcome.ok).toBe(false);
    expect(fakeConfiguration.order).toEqual([]);
  });

  it.each(["hideThinkingBlock", "pi.hideThinkingBlockX", "pi.subagent.enabled", ""])(
    "does not send them again for the key %j",
    (key) => {
      const host = providerWithRefreshLog().createSettingsPanelHost();

      host.afterVscodeWrite(key);

      expect(fakeConfiguration.order).toEqual([]);
    },
  );

  it("sends them again for the full key of the hide-thinking setting", () => {
    const host = providerWithRefreshLog().createSettingsPanelHost();

    host.afterVscodeWrite("pi.hideThinkingBlock");

    expect(fakeConfiguration.order).toEqual(["refresh"]);
  });
});

describe("what the provider does after the panel saved the skill-commands setting", () => {
  const SKILL_COMMANDS = "pi.enableSkillCommands";

  function providerWithFaces() {
    const provider = makeProvider({ extension: { packageJSON: manifest } });
    provider.sessionTabRegistry._activeSessionId = "session-A";
    const face = (id: string, kind: string, sessionId?: string) =>
      provider.surfaces.set(id, {
        id,
        host: { webview: { postMessage: vi.fn() }, post: vi.fn() },
        subscriptions: [],
        initSeen: false,
        kind,
        ...(sessionId === undefined ? {} : { sessionId }),
      });
    face("side-1", "sidebar");
    face("editor-1", "editor", "session-B");
    face("page-1", "browser", "session-C");
    const commandLists = vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
    const uiConfigs = vi.spyOn(provider, "refreshUiConfig").mockImplementation(() => {});
    return { provider, commandLists, uiConfigs };
  }

  const EACH_FACE_WITH_ITS_OWN_SESSION = [
    [{ to: "surface", surfaceId: "side-1" }, "session-A"],
    [{ to: "surface", surfaceId: "editor-1" }, "session-B"],
    [{ to: "surface", surfaceId: "page-1" }, "session-C"],
  ];

  it("sends each face the command list of the session that face shows, after a write", async () => {
    const { provider, commandLists } = providerWithFaces();

    await provider
      .getSettingsPanelController()
      .write(SKILL_COMMANDS, { kind: "value", value: false }, { surface: "vscode" });

    expect(commandLists.mock.calls).toEqual(EACH_FACE_WITH_ITS_OWN_SESSION);
  });

  it("sends them again after a reset", async () => {
    const { provider, commandLists } = providerWithFaces();

    await provider
      .getSettingsPanelController()
      .write(SKILL_COMMANDS, { kind: "reset" }, { surface: "vscode" });

    expect(commandLists.mock.calls).toEqual(EACH_FACE_WITH_ITS_OWN_SESSION);
  });

  it("sends them after a write from a browser page, which may change this setting", async () => {
    const { provider, commandLists } = providerWithFaces();

    await provider
      .getSettingsPanelController()
      .write(SKILL_COMMANDS, { kind: "value", value: true }, { surface: "page" });

    expect(commandLists.mock.calls).toEqual(EACH_FACE_WITH_ITS_OWN_SESSION);
  });

  it("does not resend the interface settings for it", async () => {
    const { provider, uiConfigs } = providerWithFaces();

    await provider
      .getSettingsPanelController()
      .write(SKILL_COMMANDS, { kind: "value", value: false }, { surface: "vscode" });

    expect(uiConfigs).not.toHaveBeenCalled();
  });

  it("sends nothing for a value the row refuses, and saves nothing", async () => {
    const { provider, commandLists } = providerWithFaces();

    const outcome = await provider
      .getSettingsPanelController()
      .write(SKILL_COMMANDS, { kind: "value", value: "no" }, { surface: "vscode" });

    expect(outcome.ok).toBe(false);
    expect(fakeConfiguration.updates).toEqual([]);
    expect(commandLists).not.toHaveBeenCalled();
  });

  it.each([
    "enableSkillCommands",
    "pi.enableSkillCommandsX",
    "pi.hideThinkingBlock",
    "pi.subagent.enabled",
    "",
  ])("sends no command list for the key %j", (key) => {
    const { provider, commandLists } = providerWithFaces();

    provider.createSettingsPanelHost().afterVscodeWrite(key);

    expect(commandLists).not.toHaveBeenCalled();
  });

  it("sends the command list of the window with no face open to nobody, without failing", () => {
    const provider = makeProvider({ extension: { packageJSON: manifest } });
    const commandLists = vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});

    provider.createSettingsPanelHost().afterVscodeWrite(SKILL_COMMANDS);

    expect(commandLists).not.toHaveBeenCalled();
  });
});

describe("whether the provider's window is a remote one", () => {
  it("is not, when VS Code reports no remote name", () => {
    const host = makeProvider().createSettingsPanelHost();

    expect(host.vscodeRemoteWindow()).toBe(false);
  });

  it.each(["ssh-remote", "wsl", "dev-container", "codespaces"])(
    "is, when VS Code reports the remote name %s",
    (remoteName) => {
      fakeConfiguration.remoteName = remoteName;

      expect(makeProvider().createSettingsPanelHost().vscodeRemoteWindow()).toBe(true);
    },
  );

  it("is read each time it is asked, not once when the host is made", () => {
    const host = makeProvider().createSettingsPanelHost();

    expect(host.vscodeRemoteWindow()).toBe(false);
    fakeConfiguration.remoteName = "ssh-remote";
    expect(host.vscodeRemoteWindow()).toBe(true);
    fakeConfiguration.remoteName = undefined;
    expect(host.vscodeRemoteWindow()).toBe(false);
  });
});

describe("the settings panel of the provider holds back machine-scoped settings in a remote window", () => {
  function providerWithFaces() {
    const provider = makeProvider({ extension: { packageJSON: manifest } });
    provider.ensureSession = vi.fn(async () => {});
    provider.settingsManager = SettingsManager.inMemory();
    const face = (id: string, kind: string) =>
      provider.surfaces.set(id, {
        id,
        host: { webview: { postMessage: vi.fn() }, post: vi.fn() },
        subscriptions: [],
        initSeen: false,
        kind,
      });
    face("side-1", "sidebar");
    face("editor-1", "editor");
    face("page-1", "browser");
    return provider;
  }

  function send(provider: any, origin: string, key: string, request: unknown) {
    return provider.handleCommand({ kind: "settings_write", origin, key, request });
  }

  async function openSettingsCalls() {
    const vscode = await import("vscode");
    return vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.filter((call) => call[0] === "workbench.action.openSettings");
  }

  const machine: [string, unknown][] = [
    ["pi.claudeAgentSdk.strictMcpConfig", false],
    ["pi.shellGuard.nonGitBash", "warn"],
    ["pi.childSession.stopGraceSeconds", 5],
  ];

  beforeEach(async () => {
    vi.mocked((await import("vscode")).commands.executeCommand).mockClear();
  });

  it.each(machine)(
    "stores nothing of %s sent by a face of VS Code, for a write or for a reset",
    async (key, written) => {
      fakeConfiguration.remoteName = "ssh-remote";
      for (const origin of ["side-1", "editor-1"]) {
        const provider = providerWithFaces();

        await send(provider, origin, key, { kind: "value", value: written });
        await send(provider, origin, key, { kind: "reset" });

        expect(fakeConfiguration.updates, origin).toEqual([]);
      }
    },
  );

  it.each(machine)(
    "stores %s sent by a face of VS Code in a local window, under the pi section at the Global target",
    async (key, written) => {
      const provider = providerWithFaces();

      await send(provider, "side-1", key, { kind: "value", value: written });
      await send(provider, "side-1", key, { kind: "reset" });

      expect(fakeConfiguration.updates).toEqual([
        { id: key, value: written, target: 1 },
        { id: key, value: undefined, target: 1 },
      ]);
    },
  );

  it("still stores a setting that is not machine-scoped, sent by a face of VS Code", async () => {
    fakeConfiguration.remoteName = "ssh-remote";
    const provider = providerWithFaces();

    await send(provider, "side-1", "pi.subagent.enabled", { kind: "value", value: true });

    expect(fakeConfiguration.updates).toEqual([
      { id: "pi.subagent.enabled", value: true, target: 1 },
    ]);
  });

  it("decides on the window at the time of each write", async () => {
    const provider = providerWithFaces();
    const key = "pi.shellGuard.nonGitBash";

    fakeConfiguration.remoteName = "ssh-remote";
    await send(provider, "side-1", key, { kind: "value", value: "warn" });
    fakeConfiguration.remoteName = undefined;
    await send(provider, "side-1", key, { kind: "value", value: "block" });

    expect(fakeConfiguration.updates).toEqual([{ id: key, value: "block", target: 1 }]);
  });

  it.each(machine)(
    "opens the machine-scoped row %s for a face of VS Code in the VS Code settings, by its full key",
    async (key) => {
      fakeConfiguration.remoteName = "ssh-remote";
      const provider = providerWithFaces();

      await provider.handleCommand({ kind: "settings_open_vscode", origin: "side-1", key });

      expect(await openSettingsCalls()).toEqual([["workbench.action.openSettings", key]]);
    },
  );

  it.each(machine)(
    "opens nothing for the machine-scoped row %s in a local window, where a face edits it",
    async (key) => {
      const provider = providerWithFaces();

      await provider.handleCommand({ kind: "settings_open_vscode", origin: "side-1", key });

      expect(await openSettingsCalls()).toEqual([]);
    },
  );

  it("opens nothing for a page, whatever the window", async () => {
    fakeConfiguration.remoteName = "ssh-remote";
    const provider = providerWithFaces();

    await provider.handleCommand({
      kind: "settings_open_vscode",
      origin: "page-1",
      key: "pi.shellGuard.nonGitBash",
    });

    expect(await openSettingsCalls()).toEqual([]);
  });

  it("tells a face of VS Code in the snapshot which machine-scoped rows it cannot edit, and gives them the button", async () => {
    fakeConfiguration.remoteName = "ssh-remote";
    const controller = providerWithFaces().getSettingsPanelController();

    const snapshot = (await controller.snapshot("vscode"))!;

    const viewOf = (key: string) => snapshot.vscodeRows.find((row: any) => row.key === key)!;
    expect(
      ["pi.claudeAgentSdk.strictMcpConfig", "pi.shellGuard.nonGitBash"].map((key) => [
        viewOf(key).editable,
        viewOf(key).readOnlyReason,
        viewOf(key).openInVscode,
      ]),
    ).toEqual([
      [false, "remote-machine", true],
      [false, "remote-machine", true],
    ]);
    expect([
      viewOf("pi.subagent.enabled").editable,
      viewOf("pi.subagent.enabled").openInVscode,
    ]).toEqual([true, false]);
  });

  it("tells a face of VS Code in a local window that it edits those rows", async () => {
    const controller = providerWithFaces().getSettingsPanelController();

    const snapshot = (await controller.snapshot("vscode"))!;

    const view = snapshot.vscodeRows.find((row: any) => row.key === "pi.shellGuard.nonGitBash");
    expect([view.editable, view.readOnlyReason, view.openInVscode]).toEqual([true, null, false]);
  });
});
