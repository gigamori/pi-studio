import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";

const toggles = new Map<string, unknown>();
const shown = vi.hoisted(() => ({
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: (key: string) => toggles.get(key) }),
    workspaceFolders: undefined,
  },
  window: {
    showInformationMessage: shown.info,
    showErrorMessage: () => undefined,
    showWarningMessage: shown.warning,
    showSaveDialog: () => Promise.resolve(undefined),
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  },
  commands: { registerCommand: () => ({ dispose() {} }) },
  Uri: {
    joinPath: (...parts: Array<{ fsPath?: string } | string>) => ({
      fsPath: parts.map((p) => (typeof p === "string" ? p : (p.fsPath ?? ""))).join("/"),
    }),
    file: (p: string) => ({ fsPath: p }),
  },
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire() {}
    dispose() {}
  },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
}));
vi.mock("../project-trust.ts", () => ({ getProjectTrust: () => true }));
vi.mock("@gigamori/pi-todolist", () => ({ createTodolistExtension: () => () => {} }));
vi.mock("@gigamori/pi-role-mode", () => ({ createRoleModeExtension: () => () => {} }));
vi.mock("@gigamori/pi-skill-fork", () => ({ createSkillForkExtension: () => () => {} }));
vi.mock("@gigamori/pi-taskflow", () => ({ createTaskflowExtension: () => () => {} }));

const { buildExtensionRegistrations, getEnabledExtensionFactories } = await import("./index.ts");
const { ClaudeAgentSdkManager } = await import("../claude-agent-sdk/manager.ts");
const { pinFor, startRegistry } = await import("../claude-agent-sdk/registry-fixture.ts");
const { registerClaudeAgentSdkHost, claudeAgentSdkSource } =
  await import("../claude-agent-sdk/source.ts");

const PROVIDER_ROW = "@gigamori/pi-claude-agent-sdk";
const made: string[] = [];
const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
let registry: Awaited<ReturnType<typeof startRegistry>> | undefined;

beforeEach(() => {
  toggles.clear();
  shown.info.mockReset();
  shown.warning.mockReset();
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-missing-agent-"));
  made.push(agentDir);
  process.env.PI_CODING_AGENT_DIR = agentDir;
});

afterEach(async () => {
  registerClaudeAgentSdkHost(undefined);
  await registry?.close();
  registry = undefined;
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

interface FakePi {
  providers: string[];
  registerProvider(id: string, config: { models?: Array<{ id: string }> }): void;
  on(): void;
  events: { on(): void };
}

function fakePi(): FakePi {
  const providers: string[] = [];
  return {
    providers,
    registerProvider: (id) => {
      providers.push(id);
    },
    on: () => {},
    events: { on: () => {} },
  };
}

describe("an extension whose SDK has not arrived", () => {
  it("builds its factories and registers the provider and another provider while the download has not answered", async () => {
    registry = await startRegistry(() => {});
    toggles.set("claudeAgentSdk.enabled", true);
    toggles.set("claudeAgentSdk.registry", registry.origin);
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-missing-"));
    made.push(base);
    const storeRoot = path.join(base, "storage", "claude-agent-sdk");
    const manager = new ClaudeAgentSdkManager({
      pin: pinFor(Buffer.from("never delivered")),
      extensionPath: path.join(base, "ext"),
      storeRoot,
      output: { appendLine() {}, show() {} },
      env: {},
    });
    registerClaudeAgentSdkHost(manager);
    const load = vi.spyOn(manager.source, "load");
    let startSettled = false;
    void manager.start().then(() => {
      startSettled = true;
    });

    const factories = getEnabledExtensionFactories();
    expect(factories.length).toBeGreaterThan(0);
    const row = buildExtensionRegistrations({}).registrations.find((r) => r.id === PROVIDER_ROW)!;
    const providerFactory = row.buildFactory("main")!;
    expect(providerFactory).toBeTypeOf("function");

    const pi = fakePi();
    (providerFactory as unknown as (api: FakePi) => void)(pi);
    pi.registerProvider("another-provider", { models: [{ id: "m" }] });

    await vi.waitFor(() => expect(registry!.hits).toHaveLength(1));
    await vi.waitFor(() => expect(load).toHaveBeenCalledWith({ wait: true }));
    expect(pi.providers).toEqual(["pi-claude-agent-sdk", "another-provider"]);
    expect(manager.state).toEqual({ kind: "fetching" });
    expect(startSettled).toBe(false);
    expect(fs.existsSync(path.join(storeRoot, manager.source.version))).toBe(false);

    manager.dispose();
    await manager.idle();
  });

  it("registers the provider with no source at all, as the pi CLI does", () => {
    toggles.set("claudeAgentSdk.enabled", true);
    expect(claudeAgentSdkSource()).toBeUndefined();
    const row = buildExtensionRegistrations({}).registrations.find((r) => r.id === PROVIDER_ROW)!;
    const pi = fakePi();
    (row.buildFactory("main") as unknown as (api: FakePi) => void)(pi);
    expect(pi.providers).toEqual(["pi-claude-agent-sdk"]);
  });
});
