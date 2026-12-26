import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore, isModelType } from "@earendil-works/pi-ai";
import {
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "@earendil-works/pi-coding-agent";

const notices = vi.hoisted(() => ({
  info: [] as string[],
  warning: [] as string[],
  error: [] as string[],
}));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: () => undefined, update: vi.fn() }),
    workspaceFolders: undefined,
  },
  window: {
    showInformationMessage: (message: string) => notices.info.push(message),
    showErrorMessage: (message: string) => notices.error.push(message),
    showWarningMessage: (message: string) => notices.warning.push(message),
    showQuickPick: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  },
  env: { openExternal: () => Promise.resolve(true), clipboard: { writeText: vi.fn() } },
  commands: { registerCommand: () => ({ dispose() {} }) },
  Uri: {
    parse: (value: string) => ({ toString: () => value }),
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
  CancellationTokenSource: class {
    token = { isCancellationRequested: false };
    cancel() {
      this.token.isCancellationRequested = true;
    }
    dispose() {}
  },
}));
vi.mock("../project-trust.ts", () => ({ getProjectTrust: () => true }));
vi.mock("@gigamori/pi-todolist", () => ({ createTodolistExtension: () => () => {} }));
vi.mock("@gigamori/pi-role-mode", () => ({ createRoleModeExtension: () => () => {} }));
vi.mock("@gigamori/pi-skill-fork", () => ({ createSkillForkExtension: () => () => {} }));
vi.mock("@gigamori/pi-taskflow", () => ({ createTaskflowExtension: () => () => {} }));
vi.mock("@gigamori/pi-claude-agent-sdk", () => ({ createPiClaudeAgentExtension: () => () => {} }));

await import("../vscode-platform.ts");
const { createExtensionUIContext, createStubTheme } = await import("../extension-ui-context.ts");
const { AuthModelController } = await import("../auth-model-controller.ts");
const { getBuiltinExtensionEntries, getBuiltinExtensionLoaderOptions } = await import("./index.ts");
import type { AuthModelHost } from "../auth-model-controller.ts";

interface StubEntry {
  id: string;
  source?: string;
  status: { value: string; args?: string[]; failed?: boolean };
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
}

interface StubRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  body: any;
}

const REASONING_LEVELS: Record<string, string[]> = { "preset-a": ["low", "medium", "high"] };

function initialCatalog(): StubEntry[] {
  return [
    {
      id: "preset-a",
      source: "preset",
      status: { value: "loaded", args: ["--ctx-size", "8192", "--hf-repo", "org/dup:Q4"] },
    },
    { id: "models-dir-b", source: "models_dir", status: { value: "unloaded" } },
    { id: "org/repo:Q4_K_M", source: "cache", status: { value: "unloaded" } },
    { id: "org/dup:Q4", source: "cache", status: { value: "unloaded" } },
    {
      id: "decider",
      source: "models_dir",
      status: { value: "unloaded" },
      architecture: { input_modalities: ["text", "image"], output_modalities: ["decisions"] },
    },
  ];
}

async function startStub(requireKey?: string) {
  const catalog = initialCatalog();
  const requests: StubRequest[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://stub");
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = raw ? JSON.parse(raw) : undefined;
      const authorization = req.headers.authorization;
      requests.push({
        method: req.method ?? "",
        path: url.pathname + url.search,
        authorization,
        body,
      });
      const json = (status: number, payload: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (requireKey !== undefined && authorization !== `Bearer ${requireKey}`) {
        json(401, { error: { message: "unauthorized" } });
        return;
      }
      if (req.method === "GET" && url.pathname === "/models") {
        json(200, { object: "list", data: catalog });
      } else if (req.method === "GET" && url.pathname === "/props") {
        const model = url.searchParams.get("model");
        if (!model) json(200, { models_autoload: true });
        else
          json(200, {
            chat_template_caps: { reasoning_effort_levels: REASONING_LEVELS[model] ?? [] },
          });
      } else if (req.method === "POST" && url.pathname === "/models/load") {
        const entry = catalog.find((candidate) => candidate.id === body.model);
        if (entry) entry.status = { value: "loaded", args: entry.status.args };
        json(200, { success: true });
      } else if (req.method === "POST" && url.pathname === "/models/unload") {
        const entry = catalog.find((candidate) => candidate.id === body.model);
        if (entry) entry.status = { value: "unloaded", args: entry.status.args };
        json(200, { success: true });
      } else if (req.method === "GET" && url.pathname === "/models/sse") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(": open\n\n");
      } else if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const chunk = (delta: unknown, finish: string | null) =>
          `data: ${JSON.stringify({
            id: "c1",
            object: "chat.completion.chunk",
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          })}\n\n`;
        res.write(chunk({ role: "assistant", content: "stub says hi" }, null));
        res.write(chunk({}, "stop"));
        res.end("data: [DONE]\n\n");
      } else {
        json(404, { error: { message: `no route ${req.method} ${url.pathname}` } });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    catalog,
    requests,
    seen: (method: string, path: string) =>
      requests.filter((request) => request.method === method && request.path === path),
    stop: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

type Stub = Awaited<ReturnType<typeof startStub>>;

const noKeys = { ctrl: false, alt: false, shift: false, meta: false };
const THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");
let stubThemeInstalled = false;

afterAll(() => {
  if (stubThemeInstalled) delete (globalThis as Record<symbol, unknown>)[THEME_KEY];
});

function overlayHost() {
  const scope = globalThis as Record<symbol, unknown>;
  if (!scope[THEME_KEY]) {
    scope[THEME_KEY] = createStubTheme();
    stubThemeInstalled = true;
  }
  const events: Array<Record<string, any>> = [];
  const bridge = {
    confirmViaWebView: async () => null,
    inputViaWebView: async () => null,
    editorViaWebView: async () => null,
    selectViaWebView: async () => null,
    postEvent: (message: Record<string, any>) => {
      events.push(message);
    },
    setWebViewTitle: () => {},
  };
  const ui = createExtensionUIContext(bridge as never);
  const opened = () => events.filter((event) => event.kind === "ext_custom_open");
  const screen = () => {
    const shown = events.filter(
      (event) => event.kind === "ext_custom_open" || event.kind === "ext_custom_update",
    );
    return (shown.at(-1)?.lines ?? []).join("\n");
  };
  const closeAll = () => {
    for (const event of opened()) ui.dismissOverlay(event.overlayId);
  };
  return { ui, events, opened, screen, closeAll };
}

describe("the built-in llama.cpp extension against a stub llama.cpp server", () => {
  let root: string;
  let stub: Stub;
  let savedBaseUrl: string | undefined;
  let savedApiKey: string | undefined;

  beforeEach(() => {
    notices.info.length = 0;
    notices.warning.length = 0;
    notices.error.length = 0;
    root = mkdtempSync(join(tmpdir(), "llama-int-"));
    mkdirSync(join(root, "project"), { recursive: true });
    mkdirSync(join(root, "agent"), { recursive: true });
    savedBaseUrl = process.env.LLAMA_BASE_URL;
    savedApiKey = process.env.LLAMA_API_KEY;
    delete process.env.LLAMA_API_KEY;
  });

  afterEach(async () => {
    await stub?.stop();
    if (savedBaseUrl === undefined) delete process.env.LLAMA_BASE_URL;
    else process.env.LLAMA_BASE_URL = savedBaseUrl;
    if (savedApiKey === undefined) delete process.env.LLAMA_API_KEY;
    else process.env.LLAMA_API_KEY = savedApiKey;
    rmSync(root, { recursive: true, force: true });
  });

  async function boot(requireKey?: string) {
    stub = await startStub(requireKey);
    process.env.LLAMA_BASE_URL = stub.url;
    const store = new InMemoryCredentialStore();
    const runtime = await ModelRuntime.create({
      credentials: store,
      modelsPath: null,
      refreshOnCreate: false,
    });
    const services = await createAgentSessionServices({
      cwd: join(root, "project"),
      agentDir: join(root, "agent"),
      modelRuntime: runtime,
      resourceLoaderOptions: {
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        extensionFactories: getBuiltinExtensionEntries(),
        ...getBuiltinExtensionLoaderOptions(),
      },
    });
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: SessionManager.inMemory(join(root, "project")),
    });
    await session.bindExtensions({});
    return { store, runtime, session, registry: new ModelRegistry(runtime) };
  }

  function loginHost(runtime: ModelRuntime, answers: string[]) {
    const posted: any[] = [];
    const inputViaWebView = vi.fn(async () => answers.shift() ?? null);
    const host = {
      postEvent: (_to: unknown, event: unknown) => posted.push(event),
      activeEntry: undefined,
      sessionRegistry: new Map(),
      workspaceState: { get: () => undefined, update: async () => {}, keys: () => [] },
      pushState: vi.fn(),
      pushMessages: vi.fn(),
      pushTabs: vi.fn(),
      modelRuntime: runtime,
      modelRegistry: undefined,
      activeSession: undefined,
      saveSettingsToCurrentTab: vi.fn(),
      getDeviceId: () => "device",
      inputViaWebView,
    } as unknown as AuthModelHost;
    return { host, posted, inputViaWebView };
  }

  const doneEvents = (posted: any[]) => posted.filter((event) => event.kind === "auth_done");

  describe("login", () => {
    it("with the URL and the key left empty, stores the URL from LLAMA_BASE_URL and no key, and asks the server without credentials", async () => {
      const { store, runtime } = await boot();
      const { host, posted, inputViaWebView } = loginHost(runtime, ["", ""]);

      await new AuthModelController(host).handleLogin("llama.cpp", "api_key");

      expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
      expect(inputViaWebView).toHaveBeenCalledTimes(2);
      const calls = inputViaWebView.mock.calls as unknown as unknown[][];
      expect(calls[0]!.slice(0, 4)).toEqual(["llama.cpp server URL", stub.url, true, false]);
      expect(calls[1]!.slice(0, 4)).toEqual(["API key (optional)", undefined, true, true]);
      const credential = await store.read("llama.cpp");
      expect(credential).toEqual({ type: "api_key", env: { LLAMA_BASE_URL: stub.url } });
      expect((credential as { key?: string }).key).toBeUndefined();
      const listed = stub.seen("GET", "/models");
      expect(listed.length).toBeGreaterThan(0);
      expect(listed.every((request) => request.authorization === undefined)).toBe(true);
    });

    it("with a URL and a key typed in, stores both, with the URL normalized, and sends the key as a bearer token", async () => {
      const { store, runtime } = await boot("sesame");
      process.env.LLAMA_BASE_URL = "http://127.0.0.1:1";
      const { host, posted, inputViaWebView } = loginHost(runtime, [`${stub.url}/v1/`, " sesame "]);

      await new AuthModelController(host).handleLogin("llama.cpp", "api_key");

      expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: true }]);
      expect((inputViaWebView.mock.calls as unknown as unknown[][])[0]![1]).toBe(
        "http://127.0.0.1:1",
      );
      expect(await store.read("llama.cpp")).toEqual({
        type: "api_key",
        key: "sesame",
        env: { LLAMA_BASE_URL: stub.url },
      });
      const listed = stub.seen("GET", "/models");
      expect(listed.length).toBeGreaterThan(0);
      expect(listed.every((request) => request.authorization === "Bearer sesame")).toBe(true);
    });

    it("stores nothing when the server refuses the key", async () => {
      const { store, runtime } = await boot("sesame");
      const { host, posted } = loginHost(runtime, [stub.url, "wrong"]);

      await new AuthModelController(host).handleLogin("llama.cpp", "api_key");

      expect(doneEvents(posted)).toEqual([{ kind: "auth_done", ok: false, error: "unauthorized" }]);
      expect(await store.read("llama.cpp")).toBeUndefined();
    });
  });

  describe("after a refresh", () => {
    async function loggedIn(requireKey?: string) {
      const booted = await boot(requireKey);
      const { host } = loginHost(booted.runtime, [stub.url, requireKey ?? ""]);
      await new AuthModelController(host).handleLogin("llama.cpp", "api_key");
      const result = await booted.runtime.refresh({ providers: ["llama.cpp"], allowNetwork: true });
      expect(result.errors.size).toBe(0);
      return booted;
    }

    it("lists the chat models with their label, rank and thinking levels, and the classifiers beside them", async () => {
      const { runtime } = await loggedIn();

      const all = runtime.getAllModels("llama.cpp");
      const chat = all.filter((model) => isModelType(model, "chat"));
      const classifiers = all.filter((model) => isModelType(model, "classifier"));

      expect(chat.map((model) => model.id)).toEqual([
        "preset-a",
        "models-dir-b",
        "org/repo:Q4_K_M",
        "org/dup:Q4",
      ]);
      const byId = new Map(chat.map((model) => [model.id, model as any]));
      expect(
        [...byId.values()].map((model) => [model.id, model.label, model.rank, model.reasoning]),
      ).toEqual([
        ["preset-a", "preset", 0, true],
        ["models-dir-b", "models-dir", 0, false],
        ["org/repo:Q4_K_M", "hf cache", 1, false],
        ["org/dup:Q4", "hf cache · same repo as preset-a", 2, false],
      ]);
      const thinking = byId.get("preset-a")!;
      expect(thinking.thinkingLevelMap).toEqual({
        minimal: null,
        low: "low",
        medium: "medium",
        high: "high",
        xhigh: null,
        max: null,
      });
      expect(thinking.baseUrl).toBe(`${stub.url}/v1`);
      expect(thinking.compat).toMatchObject({ thinkingFormat: "chat-template" });
      expect(byId.get("models-dir-b")!.thinkingLevelMap).toBeUndefined();
      expect(stub.seen("GET", "/props?model=preset-a&autoload=false")).not.toHaveLength(0);
      expect(stub.seen("GET", "/props?model=models-dir-b&autoload=false")).toHaveLength(0);

      expect(
        Object.fromEntries(
          classifiers.map((model) => [model.id, [(model as any).api, (model as any).label]]),
        ),
      ).toEqual({
        "preset-a": ["llama-cpp-classify", "preset"],
        decider: ["typesafe-system-one", "models-dir"],
        "models-dir-b": ["llama-cpp-classify", "models-dir"],
        "org/repo:Q4_K_M": ["llama-cpp-classify", "hf cache"],
        "org/dup:Q4": ["llama-cpp-classify", "hf cache · same repo as preset-a"],
      });
      const decider = classifiers.find((model) => model.id === "decider") as any;
      expect(decider.baseUrl).toBe(`${stub.url}/v1`);
      expect(decider.input).toEqual(["text", "image"]);
      expect((classifiers.find((model) => model.id === "preset-a") as any).baseUrl).toBe(stub.url);
    });

    it("sends the chosen thinking level to the server as the template's effort, and the key as a bearer token", async () => {
      const { registry } = await loggedIn("sesame");
      const model = registry.find("llama.cpp", "preset-a")!;
      expect(model).toBeDefined();

      const message = await registry
        .streamSimple(
          model,
          { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] },
          { reasoning: "high" },
        )
        .result();

      expect(message.stopReason).toBe("stop");
      const sent = stub.seen("POST", "/v1/chat/completions");
      expect(sent).toHaveLength(1);
      expect(sent[0]!.authorization).toBe("Bearer sesame");
      expect(sent[0]!.body.model).toBe("preset-a");
      expect(sent[0]!.body.chat_template_kwargs).toEqual({
        enable_thinking: true,
        reasoning_effort: "high",
      });
    });
  });

  describe("/llama", () => {
    it("without a login and without LLAMA_BASE_URL asks for a login and opens nothing", async () => {
      const { session } = await boot();
      delete process.env.LLAMA_BASE_URL;
      const host = overlayHost();
      await session.bindExtensions({ uiContext: host.ui, mode: "rpc" });

      await session.prompt("/llama");

      expect(host.opened()).toHaveLength(0);
      expect(notices.warning.join("\n")).toContain("/login llama.cpp");
      expect(notices.warning.join("\n")).not.toContain("interactive mode");
    });

    it("draws a row per model with its id and kind, and loads and unloads on the server", async () => {
      const { runtime, session } = await boot();
      const { host: authHost } = loginHost(runtime, [stub.url, ""]);
      await new AuthModelController(authHost).handleLogin("llama.cpp", "api_key");
      const host = overlayHost();
      await session.bindExtensions({ uiContext: host.ui, mode: "rpc" });
      const wait = { timeout: 5000 };

      let settled = false;
      const run = session.prompt("/llama").then(() => {
        settled = true;
      });
      await vi.waitFor(() => expect(host.opened()).toHaveLength(1), wait);
      const overlayId = host.opened()[0]!.overlayId;
      await vi.waitFor(() => expect(host.screen()).toContain("llama.cpp models"), wait);
      const first = host.screen();
      for (const id of ["preset-a", "decider", "models-dir-b", "org/repo:Q4_K_M", "org/dup:Q4"]) {
        expect(first).toContain(id);
      }
      expect(first).toContain("Download model");
      expect(first).toMatch(/preset-a\s+preset · loaded · 8k context/);
      expect(first).toMatch(/models-dir-b\s+models-dir/);
      expect(first).toContain(stub.url);
      expect(settled).toBe(false);

      const press = (key: string) => host.ui.handleOverlayKey(overlayId, key, noKeys);
      press("Enter");
      await vi.waitFor(() => expect(host.screen()).toContain("Unload model?"), wait);
      expect(host.screen()).toContain("preset-a");
      press("Enter");
      await vi.waitFor(() => expect(stub.seen("POST", "/models/unload")).toHaveLength(1), wait);
      expect(stub.seen("POST", "/models/unload")[0]!.body).toEqual({ model: "preset-a" });
      await vi.waitFor(() => expect(host.screen()).toContain("llama.cpp models"), wait);
      await vi.waitFor(() => expect(host.screen()).not.toContain("preset · loaded"), wait);
      expect(notices.info).toContain("Unloaded preset-a");

      press("ArrowDown");
      press("Enter");
      await vi.waitFor(() => expect(stub.seen("POST", "/models/load")).toHaveLength(1), wait);
      expect(stub.seen("POST", "/models/load")[0]!.body).toEqual({ model: "models-dir-b" });
      await vi.waitFor(() => expect(notices.info).toContain("Loaded models-dir-b"), wait);
      await vi.waitFor(
        () => expect(host.screen()).toMatch(/models-dir-b\s+models-dir · loaded/),
        wait,
      );
      expect(stub.seen("GET", "/models/sse")).not.toHaveLength(0);
      expect(stub.catalog.find((entry) => entry.id === "models-dir-b")!.status.value).toBe(
        "loaded",
      );
      expect(stub.catalog.find((entry) => entry.id === "preset-a")!.status.value).toBe("unloaded");

      press("Escape");
      await run;
      expect(host.events.map((event) => event.kind)).toContain("ext_custom_close");
      expect(settled).toBe(true);
      expect(notices.warning).toEqual([]);
      expect(notices.error).toEqual([]);
    });
  });
});
