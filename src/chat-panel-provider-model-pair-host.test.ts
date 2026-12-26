import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsManager } from "@earendil-works/pi-coding-agent";

const shared = vi.hoisted(() => ({
  calls: [] as unknown[][],
}));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({}),
  createStubTheme: () => ({}),
}));

vi.mock("./settings-panel/model-pair-controller.ts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("./settings-panel/model-pair-controller.ts")>();
  return {
    ...original,
    writeDefaultModelAndProvider: (
      ...args: Parameters<typeof original.writeDefaultModelAndProvider>
    ) => {
      shared.calls.push(args);
      return original.writeDefaultModelAndProvider(...args);
    },
  };
});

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
  env: { remoteName: undefined },
  workspace: {
    getConfiguration: () => ({
      get: () => undefined,
      inspect: () => undefined,
      update: async () => {},
    }),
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

function makeProvider(): any {
  const context = {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
  return new (ChatPanelProvider as any)({ fsPath: "/ext" }, context);
}

let root: string;
let agentDir: string;
let cwd: string;
let savedAgentDir: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "settings-model-pair-host-"));
  agentDir = path.join(root, "agent");
  cwd = path.join(root, "work");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, "settings.json"),
    JSON.stringify({ theme: "dark" }),
    "utf-8",
  );
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  shared.calls.length = 0;
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("the model lookup of the settings panel host", () => {
  it("asks the auth and model controller, the picker's availability rule, for the model", () => {
    const provider = makeProvider();
    const found = { provider: "anthropic", id: "thinker" };
    const lookup = vi.fn(() => found);
    provider.authModelController.findSettingsModel = lookup;

    const result = provider.createSettingsPanelHost().findSettingsModel("anthropic", "thinker");

    expect(lookup).toHaveBeenCalledExactlyOnceWith("anthropic", "thinker");
    expect(result).toBe(found);
  });

  it("finds nothing for a model the controller does not give", () => {
    const provider = makeProvider();
    provider.authModelController.findSettingsModel = vi.fn(() => undefined);

    expect(provider.createSettingsPanelHost().findSettingsModel("google", "gone")).toBeUndefined();
  });

  it("is the lookup the settings panel controller checks a pair write with", async () => {
    const provider = makeProvider();
    provider.settingsManager = SettingsManager.create(cwd, agentDir);
    provider.authModelController.findSettingsModel = vi.fn(() => undefined);

    const outcome = await provider
      .getSettingsPanelController()
      .write(
        "modelPair:default",
        { kind: "model-pair", verb: "set", provider: "google", modelId: "gone" },
        { surface: "vscode" },
      );

    expect(!outcome.ok && outcome.reason).toBe("unavailable");
    expect(JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf-8"))).toEqual({
      theme: "dark",
    });
  });
});

describe("the default model write of the auth and model host", () => {
  function authModelHost(provider: any) {
    return provider.createAuthModelHost();
  }

  it("goes through the write the default pair uses, with the provider and the model", async () => {
    const provider = makeProvider();
    provider.settingsManager = SettingsManager.create(cwd, agentDir);

    const message = await authModelHost(provider).writeDefaultModel("anthropic", "thinker");

    expect(message).toBeUndefined();
    expect(shared.calls).toHaveLength(1);
    expect(shared.calls[0]!.slice(2)).toEqual(["anthropic", "thinker"]);
  });

  it("writes both keys of settings.json in one save", async () => {
    const provider = makeProvider();
    provider.settingsManager = SettingsManager.create(cwd, agentDir);
    const spy = vi.spyOn(provider.settingsManager, "setDefaultModelAndProvider");

    await authModelHost(provider).writeDefaultModel("anthropic", "thinker");

    expect(spy).toHaveBeenCalledExactlyOnceWith("anthropic", "thinker");
    expect(JSON.parse(fs.readFileSync(path.join(agentDir, "settings.json"), "utf-8"))).toEqual({
      theme: "dark",
      defaultProvider: "anthropic",
      defaultModel: "thinker",
    });
  });

  it("reports the reason, as a message, when the settings are not loaded", async () => {
    const provider = makeProvider();

    const message = await authModelHost(provider).writeDefaultModel("anthropic", "thinker");

    expect(message).toContain("not loaded");
  });
});
