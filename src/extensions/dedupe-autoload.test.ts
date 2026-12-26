import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";
import { InMemoryCredentialStore, fauxProvider } from "@earendil-works/pi-ai";
import {
  DefaultResourceLoader,
  type ExtensionFactory,
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "@earendil-works/pi-coding-agent";

const bundledCopy = vi.hoisted(() => ({
  streamSimple: function bundledStream() {
    return "bundled copy";
  },
}));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({
      get: (key: string) => (key === "claudeAgentSdk.enabled" ? true : undefined),
    }),
    workspaceFolders: undefined,
  },
  window: {
    showInformationMessage: () => undefined,
    showErrorMessage: () => undefined,
    showWarningMessage: () => undefined,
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
vi.mock("@gigamori/pi-todolist", () => ({ createTodolistExtension: () => () => {} }));
vi.mock("@gigamori/pi-role-mode", () => ({ createRoleModeExtension: () => () => {} }));
vi.mock("@gigamori/pi-skill-fork", () => ({ createSkillForkExtension: () => () => {} }));
vi.mock("@gigamori/pi-taskflow", () => ({ createTaskflowExtension: () => () => {} }));
vi.mock("@gigamori/pi-claude-agent-sdk", () => ({
  createPiClaudeAgentExtension: () => (pi: { registerProvider: (...args: unknown[]) => void }) => {
    pi.registerProvider("pi-claude-agent-sdk", {
      baseUrl: "https://bundled.invalid",
      api: "dref-p2",
      apiKey: "k",
      models: [
        {
          id: "m",
          name: "m",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 1000,
          maxTokens: 100,
        },
      ],
      streamSimple: bundledCopy.streamSimple,
    });
  },
}));

const { dedupeAutoloadedExtensions, getEnabledExtensionFactories } = await import("./index.ts");
const { gateBundledProviderRegistrations } = await import("./bundled-providers.ts");

describe("dedupeAutoloadedExtensions (name identity, real loader integration)", () => {
  let tempDir: string;
  let cwd: string;
  let agentDir: string;

  const isInline = (e: { path?: string }): boolean => (e.path ?? "").startsWith("<inline:");
  const inDir = (dir: string) => (e: { path?: string; resolvedPath?: string }) =>
    !isInline(e) && (e.resolvedPath ?? e.path ?? "").split(/[\\/]/).includes(dir);

  beforeEach(() => {
    tempDir = join(tmpdir(), `dedup-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    cwd = join(tempDir, "project");
    agentDir = join(tempDir, "agent");
    const fixtures = join(tempDir, "fixtures");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });

    const tfDir = join(fixtures, "tf-copy");
    mkdirSync(tfDir, { recursive: true });
    writeFileSync(
      join(tfDir, "package.json"),
      JSON.stringify({
        name: "@gigamori/pi-taskflow",
        version: "0.0.0",
        type: "module",
        main: "./index.js",
      }),
    );
    writeFileSync(join(tfDir, "index.js"), "export default () => {};\n");

    const saDir = join(fixtures, "sa-copy");
    mkdirSync(saDir, { recursive: true });
    writeFileSync(
      join(saDir, "package.json"),
      JSON.stringify({
        name: "@gigamori/pi-subagent",
        version: "0.0.0",
        type: "module",
        main: "./index.js",
        pi: { extensions: ["index.js"] },
      }),
    );
    writeFileSync(join(saDir, "index.js"), "export default () => {};\n");

    const mpDir = join(fixtures, "mp-copy");
    mkdirSync(mpDir, { recursive: true });
    writeFileSync(
      join(mpDir, "package.json"),
      JSON.stringify({
        name: "@gigamori/pi-model-prompts",
        version: "0.0.0",
        type: "module",
        main: "./index.js",
        pi: { extensions: ["index.js"] },
      }),
    );
    writeFileSync(join(mpDir, "index.js"), "export default () => {};\n");

    const userDir = join(fixtures, "taskflow");
    mkdirSync(userDir, { recursive: true });
    writeFileSync(
      join(userDir, "package.json"),
      JSON.stringify({
        name: "user-taskflow-lookalike",
        version: "0.0.0",
        type: "module",
        main: "./index.js",
      }),
    );
    writeFileSync(join(userDir, "index.js"), "export default () => {};\n");

    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ packages: [tfDir, saDir, mpDir, userDir] }),
    );
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function load(withDedup: boolean) {
    const extensionFactories: ExtensionFactory[] = [() => {}, () => {}];
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir,
      extensionFactories,
      ...(withDedup ? { extensionsOverride: dedupeAutoloadedExtensions } : {}),
    });
    await loader.reload();
    return loader.getExtensions().extensions;
  }

  it("without override: all four packages are auto-discovered alongside the inline factories", async () => {
    const exts = await load(false);
    expect(exts.filter(isInline).length).toBe(2);
    expect(exts.filter(inDir("tf-copy")).length).toBe(1);
    expect(exts.filter(inDir("sa-copy")).length).toBe(1);
    expect(exts.filter(inDir("mp-copy")).length).toBe(1);
    expect(exts.filter(inDir("taskflow")).length).toBe(1);
    expect(exts.length).toBe(6);
  });

  it("with override: bundled-NAME duplicates are dropped in both path shapes", async () => {
    const exts = await load(true);
    expect(exts.some(inDir("tf-copy"))).toBe(false);
    expect(exts.some(inDir("sa-copy"))).toBe(false);
    expect(exts.some(inDir("mp-copy"))).toBe(false);
  });

  it("with override: a user extension in a bundled-LOOKALIKE directory survives (old over-drop fixed)", async () => {
    const exts = await load(true);
    expect(exts.some(inDir("taskflow"))).toBe(true);
    expect(exts.filter(isInline).length).toBe(2);
    expect(exts.length).toBe(3);
  });
});

describe("autoloaded copy of a bundled provider package (F1, real loader and session)", () => {
  let tempDir: string;
  let cwd: string;
  let agentDir: string;
  const reregisterKey = "__drefP2ReregisterAutoloadedCopy";

  beforeEach(() => {
    tempDir = join(tmpdir(), `dedup-provider-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    cwd = join(tempDir, "project");
    agentDir = join(tempDir, "agent");
    const copyDir = join(tempDir, "fixtures", "claude-agent-sdk-copy");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(copyDir, { recursive: true });
    writeFileSync(
      join(copyDir, "package.json"),
      JSON.stringify({
        name: "@gigamori/pi-claude-agent-sdk",
        version: "0.0.0",
        type: "module",
        pi: { extensions: ["index.js"] },
      }),
    );
    writeFileSync(
      join(copyDir, "index.js"),
      [
        "export default (pi) => {",
        "  const config = {",
        '    baseUrl: "https://autoloaded.invalid",',
        '    api: "dref-p2",',
        '    apiKey: "k",',
        '    models: [{ id: "m", name: "m", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 2000, maxTokens: 100 }],',
        "    streamSimple: function autoloadedStream() {",
        '      return "autoloaded copy";',
        "    },",
        "  };",
        '  pi.registerProvider("pi-claude-agent-sdk", config);',
        `  globalThis.${reregisterKey} = () => pi.registerProvider("pi-claude-agent-sdk", config);`,
        "};",
        "",
      ].join("\n"),
    );
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [copyDir] }));
  });

  afterEach(() => {
    delete (globalThis as Record<string, unknown>)[reregisterKey];
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("keeps the bundled copy's functions on the host runtime through the flush and a later re-registration", async () => {
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });
    gateBundledProviderRegistrations(runtime);
    const faux = fauxProvider({ provider: "faux" });
    runtime.registerNativeProvider(faux.provider);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const services = await createAgentSessionServices({
        cwd,
        agentDir,
        modelRuntime: runtime,
        resourceLoaderOptions: {
          extensionFactories: getEnabledExtensionFactories(),
          extensionsOverride: dedupeAutoloadedExtensions,
          noSkills: true,
          noPromptTemplates: true,
          noThemes: true,
          noContextFiles: true,
        },
      });
      const flushed = runtime.getRegisteredProviderConfig("pi-claude-agent-sdk") as
        | { streamSimple?: unknown }
        | undefined;
      expect(flushed?.streamSimple).toBe(bundledCopy.streamSimple);

      await createAgentSessionFromServices({
        services,
        sessionManager: SessionManager.inMemory(cwd),
        model: faux.getModel(),
      });
      const reregister = (globalThis as Record<string, unknown>)[reregisterKey];
      expect(typeof reregister, "the autoloaded copy's setup ran").toBe("function");
      (reregister as () => void)();

      const current = runtime.getRegisteredProviderConfig("pi-claude-agent-sdk") as
        | { streamSimple?: unknown; baseUrl?: unknown }
        | undefined;
      expect(current?.streamSimple).toBe(bundledCopy.streamSimple);
      expect(current?.baseUrl).toBe("https://bundled.invalid");
    } finally {
      warn.mockRestore();
    }
  });
});
