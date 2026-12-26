import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
  createCodemodeExtension,
  createToolSearchExtension,
} from "@earendil-works/pi-coding-agent";
import { type JsonRpcRequest, LATEST_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { createInMemoryTransportPair } from "@earendil-works/pi-mcp/testing";
import { getChildServices } from "@gigamori/pi-child-session-core";

const toggles = new Map<string, unknown>();
const transportHook = vi.hoisted(() => ({ create: undefined as undefined | (() => unknown) }));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: (key: string) => toggles.get(key) }),
    workspaceFolders: undefined,
  },
  window: {
    showInformationMessage: () => undefined,
    showErrorMessage: () => undefined,
    showWarningMessage: () => undefined,
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  },
  env: { openExternal: () => Promise.resolve(true) },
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
}));
vi.mock("../project-trust.ts", () => ({ getProjectTrust: () => true }));
vi.mock("@gigamori/pi-todolist", () => ({ createTodolistExtension: () => () => {} }));
vi.mock("@gigamori/pi-role-mode", () => ({ createRoleModeExtension: () => () => {} }));
vi.mock("@gigamori/pi-skill-fork", () => ({ createSkillForkExtension: () => () => {} }));
vi.mock("@gigamori/pi-taskflow", () => ({ createTaskflowExtension: () => () => {} }));
vi.mock("@gigamori/pi-claude-agent-sdk", () => ({ createPiClaudeAgentExtension: () => () => {} }));
vi.mock("./mcp-transport.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createDefaultTransport: () => transportHook.create!(),
}));

await import("../vscode-platform.ts");
const { getBuiltinExtensionEntries, getChildExtensionEntries, getBuiltinExtensionLoaderOptions } =
  await import("./index.ts");

const SEARCH = "mcp__docs__search";
const TOOL_SEARCH = "tool_search";

function fakeServer(record: { connections: number; calls: string[] }) {
  record.connections++;
  const pair = createInMemoryTransportPair();
  pair.server.onMessage((message) => {
    if (!("id" in message) || !("method" in message)) return;
    const request = message as JsonRpcRequest;
    let result: unknown = {};
    if (request.method === "initialize") {
      result = {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "docs", version: "1.0.0" },
      };
    } else if (request.method === "tools/list") {
      result = {
        tools: [
          {
            name: "search",
            description: "Search the docs.",
            inputSchema: { type: "object", properties: { query: { type: "string" } } },
          },
        ],
      };
    } else if (request.method === "tools/call") {
      const params = request.params as { name: string; arguments?: { query?: string } };
      record.calls.push(`${params.name}:${params.arguments?.query ?? ""}`);
      result = { content: [{ type: "text", text: "hits" }] };
    }
    queueMicrotask(() => void pair.server.send({ jsonrpc: "2.0", id: request.id, result }));
  });
  void pair.server.start();
  return pair.client;
}

function toolResultTexts(session: { messages: any[] }): string[] {
  return session.messages
    .filter((m) => m.role === "toolResult")
    .map((m) => (m.content ?? []).map((c: any) => (c.type === "text" ? c.text : "")).join(""));
}

let root: string;
const roots: string[] = [];
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;

beforeEach(() => {
  toggles.clear();
  root = mkdtempSync(join(tmpdir(), "tool-search-it-"));
  roots.push(root);
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  transportHook.create = undefined;
  rmSync(root, { recursive: true, force: true });
});

afterAll(async () => {
  let clean = 0;
  for (let i = 0; i < 40 && clean < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const left = roots.filter((r) => existsSync(r));
    for (const r of left) rmSync(r, { recursive: true, force: true });
    clean = left.length === 0 ? clean + 1 : 0;
  }
});

interface MainOptions {
  settings?: Record<string, unknown>;
  servers?: Record<string, Record<string, unknown>>;
}

async function mainSession(options: MainOptions = {}) {
  if (options.settings) {
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify(options.settings));
  }
  if (options.servers) {
    writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: options.servers }));
  }
  const record = { connections: 0, calls: [] as string[] };
  transportHook.create = () => fakeServer(record);
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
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
    sessionManager: SessionManager.inMemory(cwd),
    model: faux.getModel(),
  });
  const loaded = services.resourceLoader.getExtensions();
  return {
    session,
    record,
    paths: loaded.extensions.map((e) => e.path),
    errors: loaded.errors,
    allTools: () => session.getAllTools().map((t) => t.name),
    activeTools: () => session.getActiveToolNames(),
  };
}

const deferredDocs = { docs: { command: "unused-docs-server", exposure: "deferred" } };
const callSearchDirectly = [
  fauxAssistantMessage([fauxToolCall(SEARCH, { query: "x" })], { stopReason: "toolUse" }),
  fauxAssistantMessage("done"),
];
const searchThenCall = [
  fauxAssistantMessage([fauxToolCall(TOOL_SEARCH, { query: "search docs" })], {
    stopReason: "toolUse",
  }),
  fauxAssistantMessage([fauxToolCall(SEARCH, { query: "x" })], { stopReason: "toolUse" }),
  fauxAssistantMessage("done"),
];

describe("tool_search in the main session", () => {
  it.each([
    ["off", false],
    ["on", true],
  ])("is loaded as builtin:tool-search while pi.mcp.enabled is %s", async (_label, enabled) => {
    toggles.set("mcp.enabled", enabled);
    const main = await mainSession();
    expect(main.paths).toContain("builtin:tool-search");
    expect(main.paths.includes("builtin:mcp")).toBe(enabled);
    expect(main.errors).toEqual([]);
    expect(main.allTools()).toContain(TOOL_SEARCH);
  });

  it("is registered but not active until defaultTools adds it", async () => {
    const plain = await mainSession();
    await plain.session.bindExtensions({});
    expect(plain.allTools()).toContain(TOOL_SEARCH);
    expect(plain.activeTools()).not.toContain(TOOL_SEARCH);
    expect(plain.activeTools()).toContain("read");
  });

  it("is active when defaultTools adds it with +tool_search", async () => {
    const main = await mainSession({ settings: { defaultTools: ["+tool_search"] } });
    await main.session.bindExtensions({});
    expect(main.allTools()).toContain(TOOL_SEARCH);
    expect(main.activeTools()).toContain(TOOL_SEARCH);
    expect(main.activeTools()).toContain("read");
  });

  it("is gone when settings extensions say -builtin:tool-search, and defaultTools cannot bring it back", async () => {
    const present = await mainSession();
    expect(present.paths).toContain("builtin:tool-search");
    const off = await mainSession({
      settings: { extensions: ["-builtin:tool-search"], defaultTools: ["+tool_search"] },
    });
    await off.session.bindExtensions({});
    expect(off.paths).not.toContain("builtin:tool-search");
    expect(off.allTools()).not.toContain(TOOL_SEARCH);
    expect(off.activeTools()).not.toContain(TOOL_SEARCH);
    expect(off.errors).toEqual([]);
  });

  it("is left alone by -builtin:mcp, which pi.mcp.enabled overrides, and -builtin:tool-search leaves mcp alone", async () => {
    toggles.set("mcp.enabled", true);
    const mcpOff = await mainSession({ settings: { extensions: ["-builtin:mcp"] } });
    expect(mcpOff.paths).toContain("builtin:tool-search");
    expect(mcpOff.paths).toContain("builtin:mcp");
    const searchOff = await mainSession({ settings: { extensions: ["-builtin:tool-search"] } });
    expect(searchOff.paths).toContain("builtin:mcp");
    expect(searchOff.paths).not.toContain("builtin:tool-search");
  });

  it("is removed by a ! pattern in settings.json, which pi.mcp.enabled and pi.codemode.enabled do not override", async () => {
    toggles.set("mcp.enabled", true);
    toggles.set("codemode.enabled", true);
    const main = await mainSession({ settings: { extensions: ["!builtin:*"] } });
    expect(main.paths).toContain("builtin:mcp");
    expect(main.paths).toContain("builtin:codemode");
    expect(main.paths).not.toContain("builtin:tool-search");
    expect(main.errors).toEqual([]);
  });
});

describe("codemode in the main session", () => {
  const CODEMODE = "codemode";

  it.each([
    ["off", false],
    ["unset", undefined],
    ["on", true],
  ])("loads builtin:codemode only when pi.codemode.enabled is on (%s)", async (_label, enabled) => {
    if (enabled !== undefined) toggles.set("codemode.enabled", enabled);
    const main = await mainSession();
    expect(main.paths.includes("builtin:codemode")).toBe(enabled === true);
    expect(main.allTools().includes(CODEMODE)).toBe(enabled === true);
    expect(main.paths).toContain("builtin:tool-search");
    expect(main.errors).toEqual([]);
  });

  it("is registered but not active until defaultTools adds it with +codemode", async () => {
    toggles.set("codemode.enabled", true);
    const plain = await mainSession();
    await plain.session.bindExtensions({});
    expect(plain.allTools()).toContain(CODEMODE);
    expect(plain.activeTools()).not.toContain(CODEMODE);
    const added = await mainSession({ settings: { defaultTools: ["+codemode"] } });
    await added.session.bindExtensions({});
    expect(added.activeTools()).toContain(CODEMODE);
    expect(added.activeTools()).toContain("read");
  });

  it("stays out while pi.codemode.enabled is off, whatever settings.json says", async () => {
    toggles.set("codemode.enabled", false);
    const main = await mainSession({
      settings: { extensions: ["+builtin:codemode"], defaultTools: ["+codemode"] },
    });
    await main.session.bindExtensions({});
    expect(main.paths).not.toContain("builtin:codemode");
    expect(main.allTools()).not.toContain(CODEMODE);
    expect(main.activeTools()).not.toContain(CODEMODE);
    expect(main.errors).toEqual([]);
  });

  it.each([
    ["-builtin:codemode", ["-builtin:codemode"]],
    ["!builtin:*", ["!builtin:*"]],
  ])(
    "is loaded while pi.codemode.enabled is on although settings.json says %s",
    async (_label, extensions) => {
      toggles.set("codemode.enabled", true);
      const main = await mainSession({ settings: { extensions, defaultTools: ["+codemode"] } });
      await main.session.bindExtensions({});
      expect(main.paths).toContain("builtin:codemode");
      expect(main.activeTools()).toContain(CODEMODE);
      expect(main.errors).toEqual([]);
    },
  );

  it("is left alone by -builtin:tool-search, and -builtin:tool-search by pi.codemode.enabled", async () => {
    toggles.set("codemode.enabled", true);
    const searchOff = await mainSession({ settings: { extensions: ["-builtin:tool-search"] } });
    expect(searchOff.paths).toContain("builtin:codemode");
    expect(searchOff.paths).not.toContain("builtin:tool-search");
    const present = await mainSession({ settings: {} });
    expect(present.paths).toEqual(
      expect.arrayContaining(["builtin:codemode", "builtin:tool-search"]),
    );
  });

  it("is activated by an MCP server whose exposure is codemode, and a script reaches the server's tool", async () => {
    toggles.set("mcp.enabled", true);
    toggles.set("codemode.enabled", true);
    const main = await mainSession({
      servers: { docs: { command: "unused-docs-server", exposure: "codemode" } },
    });
    await main.session.bindExtensions({});
    await vi.waitFor(() => expect(main.allTools()).toContain(SEARCH));
    expect(main.activeTools()).toContain(CODEMODE);
    expect(main.activeTools()).not.toContain(SEARCH);
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall(CODEMODE, { code: `return await tools.${SEARCH}({ query: "x" });` })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("done"),
    ]);
    await main.session.prompt("go");
    expect(main.record.calls).toEqual(["search:x"]);
    expect(toolResultTexts(main.session)[0]).toContain("Script completed");
  });

  it("tags the events of a call a script makes with the id of the codemode call", async () => {
    toggles.set("mcp.enabled", true);
    toggles.set("codemode.enabled", true);
    const main = await mainSession({
      servers: { docs: { command: "unused-docs-server", exposure: "codemode" } },
    });
    await main.session.bindExtensions({});
    await vi.waitFor(() => expect(main.allTools()).toContain(SEARCH));
    const seen: Array<{ type: string; toolName: string; toolCallId: string; parent?: string }> = [];
    main.session.subscribe((event: any) => {
      if (String(event.type).startsWith("tool_execution_")) {
        seen.push({
          type: event.type,
          toolName: event.toolName,
          toolCallId: event.toolCallId,
          parent: event.parentToolCallId,
        });
      }
    });
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall(
            CODEMODE,
            { code: `return await tools.${SEARCH}({ query: "x" });` },
            { id: "call-cm" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("done"),
    ]);
    await main.session.prompt("go");
    expect(
      seen
        .filter((e) => e.parent !== undefined)
        .map((e) => `${e.type}:${e.toolName}:${e.toolCallId}:${e.parent}`),
    ).toEqual([
      `tool_execution_start:${SEARCH}:call-cm/1:call-cm`,
      `tool_execution_end:${SEARCH}:call-cm/1:call-cm`,
    ]);
    const own = seen.filter((e) => e.parent === undefined);
    expect(own.map((e) => `${e.toolName}:${e.toolCallId}`)).toEqual(
      own.map(() => `${CODEMODE}:call-cm`),
    );
    expect(own[0]!.type).toBe("tool_execution_start");
    expect(own.at(-1)!.type).toBe("tool_execution_end");
    expect(seen.at(-1)).toBe(own.at(-1));
  });

  it("leaves a codemode-exposure server unreachable when pi.codemode.enabled is off", async () => {
    toggles.set("mcp.enabled", true);
    const main = await mainSession({
      servers: { docs: { command: "unused-docs-server", exposure: "codemode" } },
    });
    await main.session.bindExtensions({});
    await vi.waitFor(() => expect(main.allTools()).toContain(SEARCH));
    expect(main.allTools()).not.toContain(CODEMODE);
    faux.setResponses(callSearchDirectly);
    await main.session.prompt("go");
    expect(main.record.calls).toEqual([]);
  });
});

describe("tool_search with MCP servers in the main session", () => {
  beforeEach(() => {
    toggles.set("mcp.enabled", true);
  });

  it("keeps a direct server out of tool_search: its tool is declared and tool_search stays inactive", async () => {
    const main = await mainSession({ servers: { docs: { command: "unused-docs-server" } } });
    await main.session.bindExtensions({});
    await vi.waitFor(() => expect(main.activeTools()).toContain(SEARCH));
    expect(main.allTools()).toContain(TOOL_SEARCH);
    expect(main.activeTools()).not.toContain(TOOL_SEARCH);
  });

  it("activates tool_search for a deferred server and lets the model load and call its tool", async () => {
    const main = await mainSession({ servers: deferredDocs });
    await main.session.bindExtensions({});
    await vi.waitFor(() => expect(main.allTools()).toContain(SEARCH));
    expect(main.activeTools()).toContain(TOOL_SEARCH);
    expect(main.activeTools()).not.toContain(SEARCH);
    faux.setResponses(searchThenCall);
    await main.session.prompt("go");
    expect(main.activeTools()).toContain(SEARCH);
    expect(main.record.calls).toEqual(["search:x"]);
    const texts = toolResultTexts(main.session);
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain(SEARCH);
    expect(texts[1]).toBe("hits");
  });

  it("does not let the model call a deferred tool it has not loaded", async () => {
    const main = await mainSession({ servers: deferredDocs });
    await main.session.bindExtensions({});
    await vi.waitFor(() => expect(main.allTools()).toContain(SEARCH));
    expect(main.activeTools()).toContain(TOOL_SEARCH);
    faux.setResponses(callSearchDirectly);
    await main.session.prompt("go");
    expect(main.record.calls).toEqual([]);
    expect(main.activeTools()).not.toContain(SEARCH);
    expect(toolResultTexts(main.session)).toHaveLength(1);
  });

  it("leaves a codemode-exposure tool uncallable until tool_search is turned on, while pi.codemode.enabled is off and no codemode tool is loaded", async () => {
    const codemodeDocs = { docs: { command: "unused-docs-server", exposure: "codemode" } };
    toggles.set("codemode.enabled", false);
    const off = await mainSession({ servers: codemodeDocs });
    await off.session.bindExtensions({});
    await vi.waitFor(() => expect(off.allTools()).toContain(SEARCH));
    expect(off.allTools()).toContain(TOOL_SEARCH);
    expect(off.allTools()).not.toContain("codemode");
    expect(off.activeTools()).not.toContain(TOOL_SEARCH);
    faux.setResponses(callSearchDirectly);
    await off.session.prompt("go");
    expect(off.record.calls).toEqual([]);
    const on = await mainSession({
      servers: codemodeDocs,
      settings: { defaultTools: ["+tool_search"] },
    });
    await on.session.bindExtensions({});
    await vi.waitFor(() => expect(on.allTools()).toContain(SEARCH));
    expect(on.activeTools()).toContain(TOOL_SEARCH);
    faux.setResponses(searchThenCall);
    await on.session.prompt("go");
    expect(on.record.calls).toEqual(["search:x"]);
  });

  it("leaves a deferred tool unreachable when -builtin:tool-search is set", async () => {
    const withSearch = await mainSession({ servers: deferredDocs });
    await withSearch.session.bindExtensions({});
    await vi.waitFor(() => expect(withSearch.allTools()).toContain(SEARCH));
    faux.setResponses(searchThenCall);
    await withSearch.session.prompt("go");
    expect(withSearch.record.calls).toEqual(["search:x"]);
    const without = await mainSession({
      servers: deferredDocs,
      settings: { extensions: ["-builtin:tool-search"] },
    });
    await without.session.bindExtensions({});
    await vi.waitFor(() => expect(without.allTools()).toContain(SEARCH));
    expect(without.allTools()).not.toContain(TOOL_SEARCH);
    faux.setResponses(searchThenCall);
    await without.session.prompt("go");
    expect(without.record.calls).toEqual([]);
    expect(without.activeTools()).not.toContain(SEARCH);
  });
});

describe("tool_search in child sessions", () => {
  beforeEach(() => {
    toggles.set("mcp.enabled", true);
    toggles.set("mcp.enableInChildSessions", true);
  });

  async function childSession(
    ids: string[],
    factories: any[],
    servers?: Record<string, Record<string, unknown>>,
  ) {
    if (servers) {
      writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: servers }));
    }
    const record = { connections: 0, calls: [] as string[] };
    transportHook.create = () => fakeServer(record);
    const services = await getChildServices(new Map(), {
      cwd,
      systemPrompt: "",
      extensionIds: ids,
      extensionFactories: factories,
      projectTrusted: true,
    });
    services.modelRuntime.registerNativeProvider(faux.provider);
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: SessionManager.inMemory(cwd),
      model: faux.getModel(),
    });
    return { session, record };
  }

  const mcpRow = () => {
    const entry = getChildExtensionEntries({ sessionCwd: cwd }).find(
      (e) => e.id === "@gigamori/pi-mcp",
    );
    expect(entry?.factory).toBeDefined();
    return entry!.factory;
  };

  it("has none where the main session has it", async () => {
    const main = await mainSession();
    expect(main.allTools()).toContain(TOOL_SEARCH);
    const entries = getChildExtensionEntries({ sessionCwd: cwd });
    expect(entries.map((e) => e.id)).toContain("@gigamori/pi-mcp");
    const child = await childSession(
      entries.map((e) => e.id),
      entries.flatMap((e) => (e.factory ? [e.factory] : [])),
    );
    expect(child.session.getAllTools().map((t) => t.name)).not.toContain(TOOL_SEARCH);
    expect(child.session.getAllTools().length).toBeGreaterThan(0);
  });

  it("ignores a built-in entry placed among the child's factories, while a plain factory would load it", async () => {
    const entries = getBuiltinExtensionEntries().filter((e) => e.name === "tool-search");
    expect(entries).toHaveLength(1);
    const builtin = await childSession(["tool-search"], [entries[0]]);
    expect(builtin.session.getAllTools().map((t) => t.name)).not.toContain(TOOL_SEARCH);
    const plain = await childSession(
      ["plain-tool-search"],
      [{ name: "plain-tool-search", factory: createToolSearchExtension() }],
    );
    expect(plain.session.getAllTools().map((t) => t.name)).toContain(TOOL_SEARCH);
  });

  it("has no codemode tool while pi.codemode.enabled is on, and carries no codemode entry", async () => {
    toggles.set("codemode.enabled", true);
    const main = await mainSession();
    expect(main.allTools()).toContain("codemode");
    const entries = getChildExtensionEntries({ sessionCwd: cwd });
    expect(entries.map((e) => e.id)).not.toContain("codemode");
    expect(entries.map((e) => e.id)).not.toContain("builtin:codemode");
    const child = await childSession(
      entries.map((e) => e.id),
      entries.flatMap((e) => (e.factory ? [e.factory] : [])),
    );
    expect(child.session.getAllTools().length).toBeGreaterThan(0);
    expect(child.session.getAllTools().map((t) => t.name)).not.toContain("codemode");
  });

  it("ignores a codemode built-in entry placed among the child's factories, while a plain factory would load it", async () => {
    toggles.set("codemode.enabled", true);
    const entries = getBuiltinExtensionEntries().filter((e) => e.name === "codemode");
    expect(entries).toHaveLength(1);
    const builtin = await childSession(["codemode"], [entries[0]]);
    expect(builtin.session.getAllTools().map((t) => t.name)).not.toContain("codemode");
    const plain = await childSession(
      ["plain-codemode"],
      [{ name: "plain-codemode", factory: createCodemodeExtension() }],
    );
    expect(plain.session.getAllTools().map((t) => t.name)).toContain("codemode");
  });

  it("loads a deferred MCP tool through tool_search in the main session but not in a child", async () => {
    const main = await mainSession({ servers: deferredDocs });
    await main.session.bindExtensions({});
    await vi.waitFor(() => expect(main.allTools()).toContain(SEARCH));
    faux.setResponses(searchThenCall);
    await main.session.prompt("go");
    expect(main.record.calls).toEqual(["search:x"]);
    const child = await childSession(["@gigamori/pi-mcp"], [mcpRow()], deferredDocs);
    faux.setResponses([fauxAssistantMessage("done")]);
    await child.session.prompt("start");
    await vi.waitFor(() =>
      expect(child.session.getAllTools().map((t) => t.name)).toContain(SEARCH),
    );
    faux.setResponses(searchThenCall);
    await child.session.prompt("go");
    expect(child.session.getAllTools().map((t) => t.name)).not.toContain(TOOL_SEARCH);
    expect(child.session.getActiveToolNames()).not.toContain(SEARCH);
    expect(child.record.connections).toBe(1);
    expect(child.record.calls).toEqual([]);
  });
});
