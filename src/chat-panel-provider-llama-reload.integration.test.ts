import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  isModelType,
} from "@earendil-works/pi-ai";
import {
  ModelRegistry,
  ModelRuntime,
  SettingsManager,
  type AgentSession,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";

const config = vi.hoisted(() => new Map<string, unknown>());

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({
    dispose: () => {},
    dismissOverlaysOn: () => {},
    notify: () => {},
    confirm: async () => true,
  }),
  createStubTheme: () => ({}),
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showQuickPick: vi.fn(),
    showOpenDialog: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: (key: string) => config.get(key), inspect: () => undefined }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@gigamori/pi-subagent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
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
const { getBuiltinExtensionEntries } = await import("./extensions/index.ts");

const TIMEOUT_MS = 30_000;
const LLAMA = "llama.cpp";

interface StubRequest {
  method: string;
  path: string;
}

async function startStub() {
  const requests: StubRequest[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://stub");
      requests.push({ method: req.method ?? "", path: url.pathname });
      const json = (status: number, payload: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (req.method === "GET" && url.pathname === "/models") {
        json(200, {
          object: "list",
          data: [{ id: "preset-a", source: "preset", status: { value: "loaded" } }],
        });
      } else if (req.method === "GET" && url.pathname === "/props") {
        json(200, url.searchParams.get("model") ? { chat_template_caps: {} } : {});
      } else if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const chunk = (delta: unknown, finish: string | null) =>
          `data: ${JSON.stringify({
            id: "c1",
            object: "chat.completion.chunk",
            model: "preset-a",
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`;
        res.write(chunk({ role: "assistant", content: "stub says hi" }, null));
        res.write(chunk({}, "stop"));
        res.end("data: [DONE]\n\n");
      } else {
        json(404, { error: { message: "no route" } });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    count: (method: string, path: string) =>
      requests.filter((request) => request.method === method && request.path === path).length,
    stop: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

type Stub = Awaited<ReturnType<typeof startStub>>;

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
let savedBaseUrl: string | undefined;
let stub: Stub;
let createdProviders: any[];

function writeSettings(settings: Record<string, unknown>): void {
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ retry: { baseDelayMs: 1 }, cacheWarming: "off", ...settings }),
  );
}

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "llama-reload-int-")));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  writeSettings({});
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  savedBaseUrl = process.env.LLAMA_BASE_URL;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  delete process.env.PI_OFFLINE;
  stub = await startStub();
  process.env.LLAMA_BASE_URL = stub.url;
  config.clear();
  createdProviders = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const provider of createdProviders) {
    for (const entry of provider.sessionTabRegistry.sessionRegistry.values()) {
      entry.session.dispose();
    }
  }
  await stub.stop();
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
  if (savedBaseUrl === undefined) delete process.env.LLAMA_BASE_URL;
  else process.env.LLAMA_BASE_URL = savedBaseUrl;
  for (let attempt = 0; attempt < 10; attempt++) {
    rmSync(root, { recursive: true, force: true });
    if (!existsSync(root)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
});

interface Tab {
  provider: any;
  runtime: ModelRuntime;
  session: AgentSession;
}

async function openTab(
  options: { modelsJson?: object; extensions?: ExtensionFactory[] } = {},
): Promise<Tab> {
  let modelsPath: string | null = null;
  if (options.modelsJson) {
    modelsPath = join(agentDir, "models.json");
    writeFileSync(modelsPath, JSON.stringify(options.modelsJson));
  }
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath,
    refreshOnCreate: false,
  });
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  createdProviders.push(provider);
  provider.modelRuntime = runtime;
  provider.modelRegistry = new ModelRegistry(runtime);
  provider.settingsManager = SettingsManager.create(cwd, agentDir);
  provider.sessionCwd = cwd;
  provider.servicesConfig = {
    cwd,
    projectTrusted: false,
    settingsManager: provider.settingsManager,
    modelRuntime: runtime,
    generation: 0,
  };
  provider.buildMainExtensionFactories = () => [
    ...getBuiltinExtensionEntries(),
    ...(options.extensions ?? []),
  ];
  provider.resolveInheritedChildEntries = async () => {};
  provider.buildSubagentTool = () => undefined;
  provider.pushState = () => {};
  provider.pushMessages = () => {};
  provider.pushCommandList = () => {};
  provider.pushCommandListForActive = () => {};
  provider.pushUiConfig = () => {};
  provider.checkpointManager = {
    updateGitBranch: vi.fn(),
    loadCheckpoints: vi.fn(),
    validateCheckpoints: vi.fn(),
    rebuildToolCheckpointMapFromHistory: vi.fn(),
    pushToolCheckpointMap: vi.fn(),
    isCheckpointEnabled: () => false,
    getCheckpoints: () => [],
  };
  await provider.rebuildSessionServices();
  await provider.newSession();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const session: AgentSession = provider.sessionTabRegistry.activeEntry.session;
  return { provider, runtime, session };
}

function fauxNamedLlama() {
  return fauxProvider({ provider: LLAMA, api: "llama-faux-api", models: [{ id: "faux-llama" }] });
}

function activeSession(tab: Tab): AgentSession {
  return tab.provider.sessionTabRegistry.activeEntry.session;
}

function loadedPaths(tab: Tab): string[] {
  return activeSession(tab).extensionRunner.getExtensionPaths();
}

function llamaModelIds(tab: Tab): string[] {
  return tab.runtime
    .getAllModels(LLAMA)
    .filter((model) => isModelType(model, "chat"))
    .map((model) => model.id);
}

async function refreshLlama(tab: Tab): Promise<void> {
  const result = await tab.runtime.refresh({ providers: [LLAMA], allowNetwork: true });
  expect(result.errors.size).toBe(0);
}

describe("the llama.cpp provider across /reload", () => {
  it(
    "is registered by the built-in extension and stays across a reload that leaves it loaded",
    async () => {
      const tab = await openTab();
      expect(loadedPaths(tab)).toContain("builtin:llama.cpp");
      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBeDefined();
      await refreshLlama(tab);
      expect(llamaModelIds(tab)).toEqual(["preset-a"]);

      await tab.provider.reloadSession();

      expect(loadedPaths(tab)).toContain("builtin:llama.cpp");
      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBeDefined();
      expect(tab.runtime.getProvider(LLAMA)).toBeDefined();
    },
    TIMEOUT_MS,
  );

  it.each([
    ["-builtin:llama.cpp", ["-builtin:llama.cpp"]],
    ["!builtin:*", ["!builtin:*"]],
  ])(
    "is removed from the shared runtime by a reload after settings.json lists %s",
    async (_label, extensions) => {
      const tab = await openTab();
      await refreshLlama(tab);
      expect(tab.runtime.getProvider(LLAMA)).toBeDefined();
      expect(llamaModelIds(tab)).toEqual(["preset-a"]);

      writeSettings({ extensions });
      await tab.provider.reloadSession();

      expect(loadedPaths(tab)).not.toContain("builtin:llama.cpp");
      expect(tab.runtime.getProvider(LLAMA)).toBeUndefined();
      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBeUndefined();
      expect(tab.runtime.getRegisteredProviderIds()).not.toContain(LLAMA);
      expect(llamaModelIds(tab)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "is registered again by a reload after the exclusion is taken out of settings.json",
    async () => {
      const tab = await openTab();
      writeSettings({ extensions: ["-builtin:llama.cpp"] });
      await tab.provider.reloadSession();
      expect(tab.runtime.getProvider(LLAMA)).toBeUndefined();

      writeSettings({});
      await tab.provider.reloadSession();

      expect(loadedPaths(tab)).toContain("builtin:llama.cpp");
      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBeDefined();
      await refreshLlama(tab);
      expect(llamaModelIds(tab)).toEqual(["preset-a"]);
    },
    TIMEOUT_MS,
  );

  it(
    "is removed by a reload that rebuilds the services because a toggle changed",
    async () => {
      const tab = await openTab();
      const before = activeSession(tab);
      writeSettings({ extensions: ["-builtin:llama.cpp"] });
      config.set("skillFork.enabled", true);

      await tab.provider.reloadSession();

      expect(activeSession(tab)).not.toBe(before);
      expect(loadedPaths(tab)).not.toContain("builtin:llama.cpp");
      expect(tab.runtime.getProvider(LLAMA)).toBeUndefined();
      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBeUndefined();
    },
    TIMEOUT_MS,
  );

  it(
    "is not removed by a reload that excludes another built-in extension",
    async () => {
      const tab = await openTab();
      writeSettings({ extensions: ["-builtin:tool-search"] });

      await tab.provider.reloadSession();

      expect(loadedPaths(tab)).not.toContain("builtin:tool-search");
      expect(loadedPaths(tab)).toContain("builtin:llama.cpp");
      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBeDefined();
    },
    TIMEOUT_MS,
  );

  it.each([
    ["a plain reload", false],
    ["a reload that rebuilds the services", true],
  ])(
    "keeps a provider another extension registers under the same id across %s",
    async (_label, rebuild) => {
      const other = fauxNamedLlama();
      const tab = await openTab({
        extensions: [
          (pi) => {
            pi.registerProvider(other.provider);
          },
        ],
      });
      expect(loadedPaths(tab)).toContain("builtin:llama.cpp");
      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBeDefined();

      writeSettings({ extensions: ["-builtin:llama.cpp"] });
      if (rebuild) config.set("skillFork.enabled", true);
      await tab.provider.reloadSession();

      expect(loadedPaths(tab)).not.toContain("builtin:llama.cpp");
      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBe(other.provider);
      expect(tab.runtime.getProvider(LLAMA)).toBeDefined();
    },
    TIMEOUT_MS,
  );

  it(
    "keeps a provider another extension registers anew on every session start under the same id",
    async () => {
      const created: Array<ReturnType<typeof fauxNamedLlama>> = [];
      const registersOnStart: ExtensionFactory = (pi) => {
        pi.on("session_start", () => {
          const next = fauxNamedLlama();
          created.push(next);
          pi.registerProvider(next.provider);
        });
        pi.on("session_shutdown", () => {
          pi.unregisterProvider(LLAMA);
        });
      };
      const tab = await openTab({ extensions: [registersOnStart] });
      const startsBefore = created.length;
      expect(startsBefore).toBeGreaterThan(0);
      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBe(created.at(-1)!.provider);

      writeSettings({ extensions: ["-builtin:llama.cpp"] });
      await tab.provider.reloadSession();

      expect(loadedPaths(tab)).not.toContain("builtin:llama.cpp");
      expect(created.length).toBeGreaterThan(startsBefore);
      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBe(created.at(-1)!.provider);
    },
    TIMEOUT_MS,
  );

  it(
    "leaves every other provider registered when it is removed",
    async () => {
      const other = fauxProvider({
        provider: "zai",
        api: "zai-faux-api",
        models: [{ id: "faux-a" }],
      });
      const tab = await openTab();
      tab.runtime.registerNativeProvider(other.provider);
      const idsBefore = tab.runtime.getRegisteredProviderIds().filter((id) => id !== LLAMA);
      expect(idsBefore).toContain("zai");

      writeSettings({ extensions: ["-builtin:llama.cpp"] });
      await tab.provider.reloadSession();

      expect(tab.runtime.getRegisteredProviderIds().toSorted()).toEqual(idsBefore.toSorted());
      expect(tab.runtime.getProvider("zai")).toBeDefined();
    },
    TIMEOUT_MS,
  );

  it(
    "keeps a provider models.json defines under the same id when the built-in one is removed",
    async () => {
      const tab = await openTab({
        modelsJson: {
          providers: {
            [LLAMA]: {
              baseUrl: `${stub.url}/v1`,
              api: "openai-completions",
              apiKey: "none",
              models: [{ id: "from-models-json" }],
            },
          },
        },
      });
      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBeDefined();

      writeSettings({ extensions: ["-builtin:llama.cpp"] });
      await tab.provider.reloadSession();

      expect(tab.runtime.getRegisteredNativeProvider(LLAMA)).toBeUndefined();
      expect(tab.runtime.getProvider(LLAMA)).toBeDefined();
      expect(llamaModelIds(tab)).toEqual(["from-models-json"]);
    },
    TIMEOUT_MS,
  );

  it(
    "stops asking the server for its models once removed",
    async () => {
      const tab = await openTab();
      await refreshLlama(tab);
      const listedBefore = stub.count("GET", "/models");
      expect(listedBefore).toBeGreaterThan(0);

      writeSettings({ extensions: ["-builtin:llama.cpp"] });
      await tab.provider.reloadSession();
      const listedAfterReload = stub.count("GET", "/models");
      await tab.runtime.refresh({ allowNetwork: true });
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(stub.count("GET", "/models")).toBe(listedAfterReload);
    },
    TIMEOUT_MS,
  );
  it(
    "leaves a session on one of its models open: the next prompt is refused without reaching the server, and another model answers",
    async () => {
      const other = fauxProvider({
        provider: "zai",
        api: "zai-faux-api",
        models: [{ id: "faux-a" }],
      });
      const tab = await openTab();
      tab.runtime.registerNativeProvider(other.provider);
      await refreshLlama(tab);
      const model = tab.runtime.getAllModels(LLAMA).find((m) => isModelType(m, "chat"))!;
      await tab.session.setModel(model as never);

      writeSettings({ extensions: ["-builtin:llama.cpp"] });
      await tab.provider.reloadSession();
      await tab.runtime.refresh({ allowNetwork: false });
      const session = activeSession(tab);

      expect(session.model?.provider).toBe(LLAMA);
      const chatsBefore = stub.count("POST", "/v1/chat/completions");
      await expect(session.prompt("after the reload")).rejects.toThrow(
        "No API key found for llama.cpp",
      );
      expect(stub.count("POST", "/v1/chat/completions")).toBe(chatsBefore);
      expect(session.messages).toEqual([]);

      await session.setModel(other.getModel());
      other.setResponses([async () => fauxAssistantMessage("answered")]);
      await session.prompt("on another model");
      expect(JSON.stringify(session.messages.at(-1))).toContain("answered");
    },
    TIMEOUT_MS,
  );
  it(
    "takes the rows of its models out of the model picker, which would keep them as unavailable",
    async () => {
      const tab = await openTab();
      await refreshLlama(tab);
      const picker = tab.provider.authModelController.modelPicker;
      const rowsBefore = picker.reconcileModelEntries(
        await tab.provider.modelRegistry.getAvailable(),
      );
      expect(rowsBefore.map((row: any) => row.id)).toContain("preset-a");

      writeSettings({ extensions: ["-builtin:llama.cpp"] });
      await tab.provider.reloadSession();
      const rowsAfter = picker.reconcileModelEntries(
        await tab.provider.modelRegistry.getAvailable(),
      );

      expect(rowsAfter.filter((row: any) => row.provider === LLAMA)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "keeps the picker rows of the models a models.json provider of the same id still has",
    async () => {
      const tab = await openTab({
        modelsJson: {
          providers: {
            [LLAMA]: {
              baseUrl: stub.url + "/v1",
              api: "openai-completions",
              apiKey: "none",
              models: [{ id: "from-models-json" }],
            },
          },
        },
      });
      const picker = tab.provider.authModelController.modelPicker;
      picker.reconcileModelEntries(await tab.provider.modelRegistry.getAvailable());

      writeSettings({ extensions: ["-builtin:llama.cpp"] });
      await tab.provider.reloadSession();
      const rows = picker.reconcileModelEntries(await tab.provider.modelRegistry.getAvailable());

      expect(rows.filter((row: any) => row.provider === LLAMA)).toEqual([
        expect.objectContaining({ id: "from-models-json" }),
      ]);
      expect(rows.find((row: any) => row.id === "from-models-json").unavailable).toBeUndefined();
    },
    TIMEOUT_MS,
  );
});
