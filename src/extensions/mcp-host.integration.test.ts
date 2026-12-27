import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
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
  createMcpExtension,
  createToolSearchExtension,
  type ExtensionFactory,
  type McpServerEntry,
} from "@earendil-works/pi-coding-agent";
import { type JsonRpcRequest, LATEST_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { createInMemoryTransportPair } from "@earendil-works/pi-mcp/testing";
import {
  applyToolClamp,
  getChildServices,
  isToolDeclaredChild,
  releaseChildServices,
  terminateChildSession,
  type CachedServices,
} from "@gigamori/pi-child-session-core";

const toggles = new Map<string, unknown>();
const transportHook = vi.hoisted(() => ({ create: undefined as undefined | (() => unknown) }));
const externalUrls = vi.hoisted(() => [] as string[]);
const notices = vi.hoisted(() => ({
  info: [] as string[],
  warning: [] as string[],
  error: [] as string[],
}));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: (key: string) => toggles.get(key) }),
    workspaceFolders: undefined,
  },
  window: {
    showInformationMessage: (message: string) => notices.info.push(message),
    showErrorMessage: (message: string) => notices.error.push(message),
    showWarningMessage: (message: string) => notices.warning.push(message),
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  },
  env: {
    openExternal: (uri: { toString(): string }) => {
      externalUrls.push(uri.toString());
      return Promise.resolve(true);
    },
  },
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
vi.mock("./mcp-transport.ts", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  return {
    ...actual,
    createDefaultTransport: (...args: unknown[]) =>
      transportHook.create ? transportHook.create() : actual.createDefaultTransport(...args),
  };
});

await import("../vscode-platform.ts");
const { createExtensionUIContext, createStubTheme } = await import("../extension-ui-context.ts");
const { runWithOrigin } = await import("../core/origin-context.ts");
const { loadMcpConfigWithDirectDefault } = await import("./mcp-config.ts");
const { DEMOTED_TOOLS_NOTICE, isMcpToolName, wrapMcpExtension } = await import("./mcp-host.ts");
const { getBuiltinExtensionEntries, getChildExtensionEntries, getBuiltinExtensionLoaderOptions } =
  await import("./index.ts");

const SEARCH = "mcp__docs__search";
const ESC = "\u001b";

const RESOURCE_URI = "file:///docs/readme.md";

function fakeServer(
  record: { connections: number; calls: string[] },
  text: string,
  options: { resources?: boolean; toolsList?: () => Promise<unknown>; tools?: unknown[] } = {},
) {
  record.connections++;
  const pair = createInMemoryTransportPair();
  pair.server.onMessage((message) => {
    if (!("id" in message) || !("method" in message)) return;
    const request = message as JsonRpcRequest;
    let result: unknown = {};
    if (request.method === "initialize") {
      result = {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: options.resources ? { tools: {}, resources: {} } : { tools: {} },
        serverInfo: { name: "docs", version: "1.0.0" },
      };
    } else if (request.method === "resources/list") {
      result = { resources: [{ uri: RESOURCE_URI, name: "readme" }] };
    } else if (request.method === "resources/templates/list") {
      result = { resourceTemplates: [{ uriTemplate: "file:///docs/{name}", name: "doc" }] };
    } else if (request.method === "resources/read") {
      const params = request.params as { uri: string };
      record.calls.push(`read:${params.uri}`);
      result = { contents: [{ uri: params.uri, mimeType: "text/plain", text }] };
    } else if (request.method === "tools/list") {
      result = {
        tools: options.tools ?? [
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
      result = { content: [{ type: "text", text }] };
    }
    const respond = () => void pair.server.send({ jsonrpc: "2.0", id: request.id, result });
    if (request.method === "tools/list" && options.toolsList)
      void options.toolsList().then(respond);
    else queueMicrotask(respond);
  });
  void pair.server.start();
  return pair.client;
}

const callSearch = [
  fauxAssistantMessage([fauxToolCall(SEARCH, { query: "x" })], { stopReason: "toolUse" }),
  fauxAssistantMessage("done"),
];

const demotedTools = [
  {
    name: "vector",
    description: "Vector search.",
    inputSchema: { type: "object", properties: { $vectorSearch: { type: "string" } } },
  },
];

const CHILD_DEMOTION_NOTICE =
  "[pi-studio] MCP tools whose parameter names providers reject are only reachable from codemode. Child sessions have no codemode, so this child cannot call them.";

function toolResultTexts(session: { messages: any[] }): string[] {
  return session.messages
    .filter((m) => m.role === "toolResult")
    .map((m) => (m.content ?? []).map((c: any) => (c.type === "text" ? c.text : "")).join(""));
}

let root: string;
const roots: string[] = [];
let cwd: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;

beforeEach(() => {
  toggles.clear();
  notices.info.length = 0;
  notices.warning.length = 0;
  notices.error.length = 0;
  root = mkdtempSync(join(tmpdir(), "mcp-host-it-"));
  roots.push(root);
  cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(root, "agent"), { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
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

const docsEntry: McpServerEntry = {
  name: "docs",
  config: { url: "http://unused.invalid", exposure: "direct" },
  source: "test",
};

interface Bundle {
  services: CachedServices;
  record: { connections: number; calls: string[] };
  warnings: string[];
  seen: Array<{ sessionManager: unknown; declared: boolean }>;
}

async function childBundle(
  mcpFactory: (record: Bundle["record"], warnings: string[]) => ExtensionFactory,
  options: {
    cache?: Map<string, CachedServices>;
    lease?: boolean;
    extra?: Array<{ name: string; factory: ExtensionFactory }>;
  } = {},
): Promise<Bundle> {
  const record = { connections: 0, calls: [] as string[] };
  const warnings: string[] = [];
  const seen: Bundle["seen"] = [];
  const probe: ExtensionFactory = (pi) => {
    pi.on("before_agent_start", (_event, ctx) => {
      seen.push({
        sessionManager: ctx.sessionManager,
        declared: isToolDeclaredChild(ctx.sessionManager),
      });
    });
  };
  const extra = options.extra ?? [];
  const services = await getChildServices(options.cache ?? new Map(), {
    cwd,
    systemPrompt: "",
    extensionIds: ["@gigamori/pi-mcp", "probe", ...extra.map((e) => e.name)],
    extensionFactories: [
      { name: "@gigamori/pi-mcp", factory: mcpFactory(record, warnings) },
      { name: "probe", factory: probe },
      ...extra,
    ],
    projectTrusted: true,
    ...(options.lease ? { lease: true } : {}),
  });
  services.modelRuntime.registerNativeProvider(faux.provider);
  return { services, record, warnings, seen };
}

function wrappedMcp(
  mode: "exclude" | "include",
  options: { resources?: boolean; tools?: unknown[] } = {},
) {
  return (record: Bundle["record"], warnings: string[]) =>
    wrapMcpExtension(
      createMcpExtension({
        loadConfig: () => ({ servers: [docsEntry], errors: [] }),
        createTransport: () => fakeServer(record, "hits", options) as any,
        logPath: join(root, "mcp.log"),
      }),
      { context: "child", declaredChildren: mode, warn: (m) => warnings.push(m) },
    );
}

type Declaration = { allowedTools?: string[]; disallowedTools?: string[] };

async function newChild(bundle: Bundle, decl: Declaration) {
  const sessionManager = SessionManager.inMemory(cwd);
  const { session } = await createAgentSessionFromServices({
    services: bundle.services,
    sessionManager,
    model: faux.getModel(),
  });
  applyToolClamp(session, { ...decl, inheritAll: true, warn: () => {} });
  return { session, sessionManager };
}

async function runChild(bundle: Bundle, decl: Declaration, script = callSearch) {
  const child = await newChild(bundle, decl);
  faux.setResponses(script);
  await child.session.prompt("go");
  return child;
}

const mcpNames = (names: string[]) => names.filter((n) => n.startsWith("mcp__"));

describe("child sessions with the real MCP extension", () => {
  it.each(["exclude", "include"] as const)(
    "under %s, a child without a declaration starts the server at its first prompt and calls the tool in that turn",
    async (mode) => {
      const bundle = await childBundle(wrappedMcp(mode));
      const { session } = await runChild(bundle, {});
      expect(bundle.record.connections).toBe(1);
      expect(session.getActiveToolNames()).toContain(SEARCH);
      expect(bundle.record.calls).toEqual(["search:x"]);
      expect(toolResultTexts(session)).toEqual(["hits"]);
    },
  );

  it("two children of one services bundle share one connection, and binding a child does not start it again", async () => {
    const bundle = await childBundle(wrappedMcp("exclude"));
    await runChild(bundle, {});
    const second = await newChild(bundle, {});
    expect(second.session.getAllTools().map((t) => t.name)).toContain(SEARCH);
    await second.session.bindExtensions({});
    faux.setResponses(callSearch);
    await second.session.prompt("go");
    expect(bundle.record.connections).toBe(1);
    expect(bundle.record.calls).toEqual(["search:x", "search:x"]);
    expect(toolResultTexts(second.session)).toEqual(["hits"]);
  });

  it("the extension context sees the sessionManager object the tool clamp recorded, and the wrap decides by it", async () => {
    const bundle = await childBundle(wrappedMcp("exclude"));
    const declared = await runChild(bundle, { allowedTools: ["read"] }, [
      fauxAssistantMessage("done"),
    ]);
    expect(bundle.record.connections).toBe(0);
    const plain = await runChild(bundle, {}, [fauxAssistantMessage("done")]);
    expect(bundle.record.connections).toBe(1);
    expect(bundle.seen).toHaveLength(2);
    expect(bundle.seen[0]!.sessionManager).toBe(declared.sessionManager);
    expect(bundle.seen[0]!.sessionManager).toBe(declared.session.sessionManager);
    expect(bundle.seen[0]!.declared).toBe(true);
    expect(bundle.seen[1]!.sessionManager).toBe(plain.sessionManager);
    expect(bundle.seen[1]!.sessionManager).not.toBe(declared.sessionManager);
    expect(bundle.seen[1]!.declared).toBe(false);
  });
});

describe("the notice for a demoted tool in child sessions of the real MCP extension", () => {
  const done = [fauxAssistantMessage("done")];
  const childNotices = (bundle: Bundle) =>
    bundle.warnings.filter((warning) => warning === CHILD_DEMOTION_NOTICE);

  it.each(["exclude", "include"] as const)(
    "under %s, the first child of a bundle whose server has a demoted tool gets one line in warn",
    async (mode) => {
      const bundle = await childBundle(wrappedMcp(mode, { tools: demotedTools }));
      await runChild(bundle, {}, done);
      expect(bundle.record.connections).toBe(1);
      await vi.waitFor(() => expect(bundle.warnings).toEqual([CHILD_DEMOTION_NOTICE]));
    },
  );

  it("a second child of the same bundle gets one more line, and a later prompt of that child adds none", async () => {
    const bundle = await childBundle(wrappedMcp("exclude", { tools: demotedTools }));
    await runChild(bundle, {}, done);
    await vi.waitFor(() => expect(childNotices(bundle)).toHaveLength(1));
    const second = await runChild(bundle, {}, done);
    expect(bundle.record.connections).toBe(1);
    expect(bundle.warnings).toEqual([CHILD_DEMOTION_NOTICE, CHILD_DEMOTION_NOTICE]);
    faux.setResponses(done);
    await second.session.prompt("again");
    expect(bundle.warnings).toEqual([CHILD_DEMOTION_NOTICE, CHILD_DEMOTION_NOTICE]);
  });

  it("a bundle whose server has only ordinary tools gets no line", async () => {
    const ordinary = await childBundle(wrappedMcp("exclude"));
    await runChild(ordinary, {}, done);
    await runChild(ordinary, {}, done);
    expect(ordinary.record.connections).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ordinary.warnings).toEqual([]);
  });

  it("a tool-declaring child under exclude gets no line and only its own warning", async () => {
    const bundle = await childBundle(wrappedMcp("exclude", { tools: demotedTools }));
    await runChild(bundle, { allowedTools: ["read"] }, done);
    expect(bundle.record.connections).toBe(0);
    expect(bundle.warnings).toHaveLength(1);
    expect(bundle.warnings[0]).toContain("pi.childSession.mcp.declaredChildren");
    await runChild(bundle, {}, done);
    await vi.waitFor(() => expect(childNotices(bundle)).toHaveLength(1));
    expect(bundle.warnings).toHaveLength(2);
  });
});

describe("tool-declaring children under exclude", () => {
  it.each([
    ["an allowlist", { allowedTools: ["read"] }],
    ["a denylist alone", { disallowedTools: ["bash"] }],
    ["an empty allowlist", { allowedTools: [] }],
  ])(
    "a child with %s gets no MCP: no connection, no MCP tool, one warning",
    async (_label, decl) => {
      const bundle = await childBundle(wrappedMcp("exclude"));
      const { session } = await runChild(bundle, decl, [fauxAssistantMessage("done")]);
      expect(bundle.record.connections).toBe(0);
      expect(mcpNames(session.getAllTools().map((t) => t.name))).toEqual([]);
      expect(bundle.warnings).toHaveLength(1);
    },
  );

  it("a skipped start leaves the key free, so a later child without a declaration starts the server", async () => {
    const bundle = await childBundle(wrappedMcp("exclude"));
    await runChild(bundle, { allowedTools: ["read"] }, [fauxAssistantMessage("done")]);
    expect(bundle.record.connections).toBe(0);
    const { session } = await runChild(bundle, {});
    expect(bundle.record.connections).toBe(1);
    expect(toolResultTexts(session)).toEqual(["hits"]);
  });

  it("an empty denylist is no declaration: the child starts the server", async () => {
    const bundle = await childBundle(wrappedMcp("exclude"));
    await runChild(bundle, { disallowedTools: [] });
    expect(bundle.record.connections).toBe(1);
    expect(bundle.record.calls).toEqual(["search:x"]);
    expect(bundle.warnings).toEqual([]);
  });

  it("in a bundle where MCP already runs, a denylist-only child has the tool active but its call is blocked", async () => {
    const bundle = await childBundle(wrappedMcp("exclude"));
    await runChild(bundle, {});
    const deny = await runChild(bundle, { disallowedTools: ["bash"] });
    expect(deny.session.getActiveToolNames()).toContain(SEARCH);
    expect(bundle.record.calls).toEqual(["search:x"]);
    expect(toolResultTexts(deny.session)[0]).toContain("pi.childSession.mcp.declaredChildren");
    const allow = await newChild(bundle, { allowedTools: ["read"] });
    expect(allow.session.getActiveToolNames()).not.toContain(SEARCH);
    const plain = await runChild(bundle, {});
    expect(bundle.record.calls).toEqual(["search:x", "search:x"]);
    expect(toolResultTexts(plain.session)).toEqual(["hits"]);
  });
});

describe("the resource tools the real MCP extension registers", () => {
  const toolNames = (session: { getAllTools(): Array<{ name: string }> }) =>
    session.getAllTools().map((tool) => tool.name);

  async function resourceToolNames(): Promise<string[]> {
    const without = await childBundle(wrappedMcp("exclude"));
    const plain = await runChild(without, {}, [fauxAssistantMessage("done")]);
    const withResources = await childBundle(wrappedMcp("exclude", { resources: true }));
    const offering = await runChild(withResources, {}, [fauxAssistantMessage("done")]);
    const before = new Set(toolNames(plain.session));
    return toolNames(offering.session).filter((name) => !before.has(name));
  }

  it("registers exactly three tools beside the server tools when a server offers resources, and isMcpToolName names all three", async () => {
    const added = await resourceToolNames();

    expect(added).toHaveLength(3);
    expect(added.filter((name) => !isMcpToolName(name))).toEqual([]);
    expect(added.some((name) => name.startsWith("mcp__"))).toBe(false);
  });

  const callEach = (names: string[]) => [
    fauxAssistantMessage(
      names.map((name, index) =>
        fauxToolCall(name, name.startsWith("read") ? { server: "docs", uri: RESOURCE_URI } : {}, {
          id: `call-${index}`,
        }),
      ),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("done"),
  ];

  it("blocks each of them for a child that declares only a denylist, and lets a child without a declaration use them", async () => {
    const names = await resourceToolNames();
    const bundle = await childBundle(wrappedMcp("exclude", { resources: true }));
    const plain = await runChild(bundle, {}, callEach(names));
    expect(toolResultTexts(plain.session)).toHaveLength(3);
    for (const text of toolResultTexts(plain.session)) {
      expect(text).not.toContain("pi.childSession.mcp.declaredChildren");
    }
    expect(bundle.record.calls).toContain(`read:${RESOURCE_URI}`);
    const readsBefore = bundle.record.calls.length;

    const deny = await runChild(bundle, { disallowedTools: ["bash"] }, callEach(names));

    for (const name of names) expect(deny.session.getActiveToolNames()).toContain(name);
    const texts = toolResultTexts(deny.session);
    expect(texts).toHaveLength(3);
    for (const text of texts) expect(text).toContain("pi.childSession.mcp.declaredChildren");
    expect(bundle.record.calls).toHaveLength(readsBefore);
  });
});

describe("tool-declaring children under include", () => {
  it.each([
    ["an allowlist", { allowedTools: ["read"] }],
    ["a denylist alone", { disallowedTools: ["bash"] }],
    ["an empty allowlist", { allowedTools: [] }],
  ])(
    "the first child of a bundle, with %s, starts the server and its MCP call goes through",
    async (_label, decl) => {
      const bundle = await childBundle(wrappedMcp("include"));
      const { session } = await runChild(bundle, decl);
      expect(bundle.record.connections).toBe(1);
      expect(session.getActiveToolNames()).toContain(SEARCH);
      expect(bundle.record.calls).toEqual(["search:x"]);
      expect(bundle.warnings).toEqual([]);
    },
  );

  it("an allowlist child that joins a bundle where MCP is already registered has the tool clamped away", async () => {
    const bundle = await childBundle(wrappedMcp("include"));
    await runChild(bundle, {});
    const allow = await newChild(bundle, { allowedTools: ["read"] });
    expect(allow.session.getAllTools().map((t) => t.name)).toContain(SEARCH);
    expect(allow.session.getActiveToolNames()).not.toContain(SEARCH);
  });
});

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

describe("the main session through the built-in mcp entry", () => {
  async function mainSession(
    text: string,
    server: Record<string, unknown> = { command: "unused-docs-server" },
    extra: {
      extensions?: string[];
      projectServers?: Record<string, unknown>;
      tools?: unknown[];
    } = {},
  ) {
    writeFileSync(
      join(root, "agent", "mcp.json"),
      JSON.stringify({ mcpServers: { docs: server } }),
    );
    if (extra.extensions) {
      writeFileSync(
        join(root, "agent", "settings.json"),
        JSON.stringify({ extensions: extra.extensions }),
      );
    }
    if (extra.projectServers) {
      mkdirSync(join(cwd, ".pi"), { recursive: true });
      writeFileSync(
        join(cwd, ".pi", "mcp.json"),
        JSON.stringify({ mcpServers: extra.projectServers }),
      );
    }
    const record = { connections: 0, calls: [] as string[] };
    transportHook.create = () =>
      fakeServer(record, text, extra.tools ? { tools: extra.tools } : {});
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });
    runtime.registerNativeProvider(faux.provider);
    const services = await createAgentSessionServices({
      cwd,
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
      sessionManager: SessionManager.inMemory(cwd),
      model: faux.getModel(),
    });
    return { session, record };
  }

  it("with pi.mcp.enabled on, connects once across repeated session starts, and again after a reload alone with its tool active exactly once and usable", async () => {
    toggles.set("mcp.enabled", true);
    const { session, record } = await mainSession("hits");
    await session.bindExtensions({});
    await vi.waitFor(() => expect(session.getAllTools().map((t) => t.name)).toContain(SEARCH));
    expect(record.connections).toBe(1);
    await session.bindExtensions({});
    faux.setResponses([fauxAssistantMessage("done")]);
    await session.prompt("go");
    expect(record.connections).toBe(1);
    expect(session.getActiveToolNames()).toContain(SEARCH);
    await session.reload();
    await vi.waitFor(() => expect(record.connections).toBe(2));
    await vi.waitFor(() =>
      expect(session.getAllTools().filter((t) => t.name === SEARCH)).toHaveLength(1),
    );
    expect(session.getActiveToolNames().filter((name) => name === SEARCH)).toEqual([SEARCH]);
    faux.setResponses(callSearch);
    await session.prompt("go again");
    expect(record.connections).toBe(2);
    expect(record.calls).toEqual(["search:x"]);
    expect(toolResultTexts(session)).toEqual(["hits"]);
  });

  it("cleans ANSI sequences and control characters from an MCP result in the main session", async () => {
    toggles.set("mcp.enabled", true);
    const { session, record } = await mainSession(`a${ESC}[31mred${ESC}[0m\u0000b`);
    await session.bindExtensions({});
    await vi.waitFor(() => expect(session.getActiveToolNames()).toContain(SEARCH));
    faux.setResponses(callSearch);
    await session.prompt("go");
    expect(record.calls).toEqual(["search:x"]);
    expect(toolResultTexts(session)).toEqual(["aredb"]);
  });

  it("pi.mcp.enabled decides whether the built-in entry connects", async () => {
    const off = await mainSession("hits");
    await off.session.bindExtensions({});
    faux.setResponses([fauxAssistantMessage("done")]);
    await off.session.prompt("go");
    expect(off.record.connections).toBe(0);
    expect(mcpNames(off.session.getAllTools().map((t) => t.name))).toEqual([]);
    toggles.set("mcp.enabled", true);
    const on = await mainSession("hits");
    await on.session.bindExtensions({});
    await vi.waitFor(() => expect(on.record.connections).toBe(1));
  });

  it.each([
    ["-builtin:mcp", ["-builtin:mcp"]],
    ["!builtin:*", ["!builtin:*"]],
  ])("pi.mcp.enabled on connects although settings.json says %s", async (_label, extensions) => {
    toggles.set("mcp.enabled", true);
    const { session, record } = await mainSession("hits", undefined, { extensions });
    await session.bindExtensions({});
    await vi.waitFor(() => expect(record.connections).toBe(1));
    await vi.waitFor(() => expect(session.getAllTools().map((t) => t.name)).toContain(SEARCH));
  });

  it("pi.mcp.enabled off does not connect although settings.json says +builtin:mcp", async () => {
    toggles.set("mcp.enabled", false);
    const { session, record } = await mainSession("hits", undefined, {
      extensions: ["+builtin:mcp"],
    });
    await session.bindExtensions({});
    faux.setResponses([fauxAssistantMessage("done")]);
    await session.prompt("go");
    expect(record.connections).toBe(0);
    expect(mcpNames(session.getAllTools().map((t) => t.name))).toEqual([]);
  });

  async function plainSession(wrap: boolean) {
    const record = { connections: 0, calls: [] as string[] };
    const mcp = createMcpExtension({
      loadConfig: () => ({ servers: [docsEntry], errors: [] }),
      createTransport: () => fakeServer(record, "hits") as any,
      logPath: join(root, "mcp.log"),
    });
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });
    runtime.registerNativeProvider(faux.provider);
    const services = await createAgentSessionServices({
      cwd,
      agentDir: join(root, "agent"),
      modelRuntime: runtime,
      resourceLoaderOptions: {
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        extensionFactories: [wrap ? wrapMcpExtension(mcp, { context: "main" }) : mcp],
      },
    });
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: SessionManager.inMemory(cwd),
      model: faux.getModel(),
    });
    return { session, record };
  }

  it("without arguments opens the manager over the overlay and waits for it; with arguments it opens nothing", async () => {
    toggles.set("mcp.enabled", true);
    const { session } = await mainSession("hits");
    const host = overlayHost();
    await session.bindExtensions({ uiContext: host.ui, mode: "rpc" });
    await vi.waitFor(() => expect(session.getAllTools().map((t) => t.name)).toContain(SEARCH));
    try {
      let settled = false;
      const run = session.prompt("/mcp").then(() => {
        settled = true;
      });
      await vi.waitFor(() => expect(host.opened()).toHaveLength(1));
      expect(host.screen()).toContain("MCP servers");
      await vi.waitFor(() => expect(host.screen()).toContain("docs"));
      expect(settled).toBe(false);
      host.ui.handleOverlayKey(host.opened()[0]!.overlayId, "Escape", noKeys);
      await run;
      expect(host.events.map((event) => event.kind)).toContain("ext_custom_close");
      expect(notices.info).toEqual([]);

      await session.prompt("/mcp bogus");
      expect(host.opened()).toHaveLength(1);
      expect(notices.warning).toHaveLength(1);
      expect(notices.warning[0]).toContain("Usage: /mcp");
    } finally {
      host.closeAll();
    }
  });

  async function chooseCodemodeInManager(
    session: Awaited<ReturnType<typeof mainSession>>["session"],
    afterChoice: (host: ReturnType<typeof overlayHost>) => void,
  ) {
    const host = overlayHost();
    await session.bindExtensions({ uiContext: host.ui, mode: "rpc" });
    await vi.waitFor(() => expect(session.getAllTools().map((t) => t.name)).toContain(SEARCH));
    try {
      const run = session.prompt("/mcp");
      await vi.waitFor(() => expect(host.screen()).toContain("docs"));
      const overlayId = host.opened()[0]!.overlayId;
      const press = async (key: string, expected: string) => {
        host.ui.handleOverlayKey(overlayId, key, noKeys);
        await vi.waitFor(() => expect(host.screen()).toContain(expected));
      };
      await press("Enter", "MCP server docs");
      await press("ArrowDown", "→ Reconnect");
      await press("ArrowDown", "→ Exposure");
      await press("Enter", "Exposure of docs");
      await press("ArrowUp", "→   codemode");
      await press("Enter", "MCP server docs");
      afterChoice(host);
      await press("Escape", "MCP servers");
      host.ui.handleOverlayKey(overlayId, "Escape", noKeys);
      await run;
    } finally {
      host.closeAll();
    }
  }

  const reloadedExposures = () =>
    loadMcpConfigWithDirectDefault({
      agentDir: join(root, "agent"),
      cwd,
      projectTrusted: true,
    }).servers.map((entry) => [entry.name, entry.config.exposure]);

  it("choosing codemode in the manager's exposure menu writes an explicit exposure to the mcp.json that defines the server, and pi-studio reads codemode back", async () => {
    toggles.set("mcp.enabled", true);
    const file = join(root, "agent", "mcp.json");
    const { session } = await mainSession("hits", {
      command: "unused-docs-server",
      exposure: "deferred",
    });
    await chooseCodemodeInManager(session, (host) => {
      expect(JSON.parse(readFileSync(file, "utf8")).mcpServers.docs).toEqual({
        command: "unused-docs-server",
        exposure: "codemode",
      });
      expect(host.screen()).toMatch(/Exposure\s+codemode/);
      expect(reloadedExposures()).toEqual([["docs", "codemode"]]);
    });
  });

  it("choosing codemode in the manager writes an explicit exposure to the project override and leaves the global file as it was", async () => {
    toggles.set("mcp.enabled", true);
    const globalFile = join(root, "agent", "mcp.json");
    const projectFile = join(cwd, ".pi", "mcp.json");
    const { session } = await mainSession(
      "hits",
      { command: "unused-docs-server", exposure: "deferred" },
      { projectServers: { docs: { enabled: true } } },
    );
    const globalBefore = readFileSync(globalFile, "utf8");
    await chooseCodemodeInManager(session, () => {
      expect(JSON.parse(readFileSync(projectFile, "utf8")).mcpServers.docs).toEqual({
        enabled: true,
        exposure: "codemode",
      });
      expect(readFileSync(globalFile, "utf8")).toBe(globalBefore);
      expect(reloadedExposures()).toEqual([["docs", "codemode"]]);
    });
  });

  it("a server whose mcp.json entry has no exposure is direct, and connecting does not write one", async () => {
    toggles.set("mcp.enabled", true);
    const file = join(root, "agent", "mcp.json");
    const { session } = await mainSession("hits");
    expect(reloadedExposures()).toEqual([["docs", "direct"]]);
    await session.bindExtensions({});
    await vi.waitFor(() => expect(session.getActiveToolNames()).toContain(SEARCH));
    expect(JSON.parse(readFileSync(file, "utf8")).mcpServers.docs).toEqual({
      command: "unused-docs-server",
    });
  });

  const VECTOR = "mcp__docs__vector";
  const demotionLine = "only reachable from codemode (parameter names providers reject)";

  it("with codemode off, pi-studio's notice follows upstream's report at start, and upstream's unreachable warning still comes with the first prompt", async () => {
    toggles.set("mcp.enabled", true);
    const { session } = await mainSession("hits", undefined, { tools: demotedTools });
    const host = overlayHost();
    await session.bindExtensions({ uiContext: host.ui, mode: "rpc" });
    await vi.waitFor(() => expect(notices.warning).toHaveLength(2));
    expect(notices.warning[0]).toContain("MCP servers need attention:");
    expect(notices.warning[0]).toContain("docs: vector " + demotionLine);
    expect(notices.warning[1]).toBe(DEMOTED_TOOLS_NOTICE);
    faux.setResponses([fauxAssistantMessage("done")]);
    await session.prompt("go");
    expect(notices.warning).toHaveLength(3);
    expect(notices.warning[2]).toBe(
      "MCP tools are only reachable from the codemode or tool_search tool, but neither is active; they cannot be called.",
    );
    expect(session.getActiveToolNames()).not.toContain(VECTOR);
    expect(session.getAllTools().map((tool) => tool.name)).not.toContain("codemode");
  });

  it("with codemode on, upstream reports the demoted tool once, pi-studio adds nothing, and the first prompt finds codemode active", async () => {
    toggles.set("mcp.enabled", true);
    toggles.set("codemode.enabled", true);
    const { session } = await mainSession("hits", undefined, { tools: demotedTools });
    const host = overlayHost();
    await session.bindExtensions({ uiContext: host.ui, mode: "rpc" });
    await vi.waitFor(() => expect(notices.warning.length).toBeGreaterThanOrEqual(1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(notices.warning).toHaveLength(1);
    expect(notices.warning[0]).toContain(demotionLine);
    faux.setResponses([fauxAssistantMessage("done")]);
    await session.prompt("go");
    expect(session.getActiveToolNames()).toContain("codemode");
    expect(session.getActiveToolNames()).not.toContain(VECTOR);
    expect(notices.warning).toHaveLength(1);
  });

  it("a tool with ordinary parameter names is declared and draws no notice", async () => {
    toggles.set("mcp.enabled", true);
    const { session } = await mainSession("hits");
    const host = overlayHost();
    await session.bindExtensions({ uiContext: host.ui, mode: "rpc" });
    await vi.waitFor(() => expect(session.getActiveToolNames()).toContain(SEARCH));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(notices.warning).toEqual([]);
  });

  it("the upstream extension alone answers an argument-less mcp with a status text and opens no overlay, where the wrap opens the manager for the same server", async () => {
    const bare = await plainSession(false);
    const bareHost = overlayHost();
    await bare.session.bindExtensions({ uiContext: bareHost.ui, mode: "rpc" });
    const wrapped = await plainSession(true);
    const wrappedHost = overlayHost();
    await wrapped.session.bindExtensions({ uiContext: wrappedHost.ui, mode: "rpc" });
    for (const { session } of [bare, wrapped]) {
      await vi.waitFor(() => expect(session.getAllTools().map((t) => t.name)).toContain(SEARCH));
    }
    try {
      await bare.session.prompt("/mcp");
      expect(bareHost.opened()).toHaveLength(0);
      expect(notices.info).toHaveLength(1);
      expect(notices.info[0]).toContain("docs");

      const run = wrapped.session.prompt("/mcp");
      await vi.waitFor(() => expect(wrappedHost.screen()).toContain("docs"));
      expect(wrappedHost.opened()).toHaveLength(1);
      wrappedHost.ui.handleOverlayKey(wrappedHost.opened()[0]!.overlayId, "Escape", noKeys);
      await run;
      expect(notices.info).toHaveLength(1);
    } finally {
      bareHost.closeAll();
      wrappedHost.closeAll();
    }
  });
});

describe("the child registration row", () => {
  async function rowBundle() {
    writeFileSync(
      join(root, "agent", "mcp.json"),
      JSON.stringify({ mcpServers: { docs: { command: "unused-docs-server" } } }),
    );
    const record = { connections: 0, calls: [] as string[] };
    transportHook.create = () => fakeServer(record, "hits");
    const entry = getChildExtensionEntries({ sessionCwd: cwd }).find(
      (e) => e.id === "@gigamori/pi-mcp",
    );
    expect(entry?.factory).toBeDefined();
    const services = await getChildServices(new Map(), {
      cwd,
      systemPrompt: "",
      extensionIds: ["@gigamori/pi-mcp"],
      extensionFactories: [entry!.factory!],
      projectTrusted: true,
    });
    services.modelRuntime.registerNativeProvider(faux.provider);
    return { services, record };
  }

  async function rowRun(services: CachedServices, decl: Declaration) {
    const sessionManager = SessionManager.inMemory(cwd);
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager,
      model: faux.getModel(),
    });
    applyToolClamp(session, { ...decl, inheritAll: true, warn: () => {} });
    faux.setResponses([fauxAssistantMessage("done")]);
    await session.prompt("go");
    return session;
  }

  async function rowChild(decl: Declaration) {
    const { services, record } = await rowBundle();
    const session = await rowRun(services, decl);
    return { services, session, record };
  }

  beforeEach(() => {
    toggles.set("mcp.enabled", true);
    toggles.set("mcp.enableInChildSessions", true);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["unset", undefined],
    ["exclude", "exclude"],
    ["an unknown value", "Include"],
  ])(
    "with the setting %s, a tool-declaring child gets no connection and a later plain child does",
    async (_label, value) => {
      if (value !== undefined) toggles.set("childSession.mcp.declaredChildren", value);
      const { services, record } = await rowChild({ allowedTools: ["read"] });
      expect(record.connections).toBe(0);
      await rowRun(services, {});
      expect(record.connections).toBe(1);
    },
  );

  it("with the setting include, a tool-declaring child connects", async () => {
    toggles.set("childSession.mcp.declaredChildren", "include");
    const { record, session } = await rowChild({ allowedTools: ["read"] });
    expect(record.connections).toBe(1);
    expect(session.getActiveToolNames()).toContain(SEARCH);
  });

  it("a child without a declaration connects under the default", async () => {
    const { record } = await rowChild({});
    expect(record.connections).toBe(1);
  });

  it("the row's factory carries the same mcp command: without arguments it opens the manager, with arguments it does not", async () => {
    const { services } = await rowBundle();
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: SessionManager.inMemory(cwd),
      model: faux.getModel(),
    });
    const host = overlayHost();
    await session.bindExtensions({ uiContext: host.ui, mode: "rpc" });
    try {
      const run = session.prompt("/mcp");
      await vi.waitFor(() => expect(host.opened()).toHaveLength(1));
      expect(host.screen()).toContain("MCP servers");
      await vi.waitFor(() => expect(host.screen()).toContain("docs"));
      host.ui.handleOverlayKey(host.opened()[0]!.overlayId, "Escape", noKeys);
      await run;
      await session.prompt("/mcp bogus");
      expect(host.opened()).toHaveLength(1);
      expect(notices.warning).toHaveLength(1);
    } finally {
      host.closeAll();
    }
  });
});

describe("child services lease: where the MCP extension's tool actions land", () => {
  const deferredEntry: McpServerEntry = {
    name: "docs",
    config: { url: "http://unused.invalid", exposure: "deferred" },
    source: "test",
  };
  const toolSearch = { name: "tool-search", factory: createToolSearchExtension() };

  function heldToolsList() {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = {
      requests: 0,
      wait: () => {
        held.requests++;
        return gate;
      },
      release: () => release(),
    };
    return held;
  }

  type Held = ReturnType<typeof heldToolsList>;

  const heldMcp = (held: Held) => (record: Bundle["record"], warnings: string[]) =>
    wrapMcpExtension(
      createMcpExtension({
        loadConfig: () => ({ servers: [deferredEntry], errors: [] }),
        createTransport: () => fakeServer(record, "hits", { toolsList: held.wait }) as any,
        logPath: join(root, "mcp.log"),
      }),
      { context: "child", declaredChildren: "exclude", warn: (m) => warnings.push(m) },
    );

  async function bareChild(bundle: Bundle) {
    const sessionManager = SessionManager.inMemory(cwd);
    const { session } = await createAgentSessionFromServices({
      services: bundle.services,
      sessionManager,
      model: faux.getModel(),
    });
    const setActive = vi.spyOn(session, "setActiveToolsByName");
    const refresh = vi.spyOn(
      session as unknown as { _refreshToolRegistry: () => void },
      "_refreshToolRegistry",
    );
    return { session, setActive, refresh };
  }

  type Child = Awaited<ReturnType<typeof bareChild>>;
  const setActiveCounts = (children: Child[]) => children.map((c) => c.setActive.mock.calls.length);
  const refreshCounts = (children: Child[]) => children.map((c) => c.refresh.mock.calls.length);
  const hasSearch = (child: Child) => child.session.getAllTools().some((t) => t.name === SEARCH);
  const hasToolSearch = (child: Child) =>
    child.session.getActiveToolNames().includes("tool_search");
  const flush = async () => {
    for (let i = 0; i < 2; i++) await new Promise((resolve) => setImmediate(resolve));
  };

  async function promptDone(child: Child) {
    faux.setResponses([fauxAssistantMessage("done")]);
    await child.session.prompt("go");
  }

  async function settleRegistrations(children: Child[], total: number) {
    await vi.waitFor(() =>
      expect(refreshCounts(children).reduce((sum, n) => sum + n, 0)).toBeGreaterThanOrEqual(total),
    );
    await flush();
  }

  async function endAll(children: Child[], leased: CachedServices[], release: () => void) {
    release();
    for (const child of children) await terminateChildSession(child.session);
    for (const services of leased) releaseChildServices(services);
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function twoLiveChildren(lease: boolean) {
    const cache = new Map<string, CachedServices>();
    const held = heldToolsList();
    const a = await childBundle(heldMcp(held), { cache, lease, extra: [toolSearch] });
    const warm = [...cache.values()];
    const b = await childBundle(heldMcp(held), { cache, lease, extra: [toolSearch] });
    const childA = await bareChild(a);
    const childB = await bareChild(b);
    return { a, b, warm, childA, childB, held };
  }

  it("with lease, two live children on one key each receive their own startup setActiveTools and tool-list registration", async () => {
    const { a, b, warm, childA, childB, held } = await twoLiveChildren(true);
    const children = [childA, childB];
    try {
      expect(warm).toEqual([a.services]);
      expect(b.services).not.toBe(a.services);
      await promptDone(childA);
      expect(setActiveCounts(children)).toEqual([1, 0]);
      expect(hasToolSearch(childA)).toBe(true);
      expect(hasToolSearch(childB)).toBe(false);
      await promptDone(childB);
      expect(setActiveCounts(children)).toEqual([1, 1]);
      expect(hasToolSearch(childB)).toBe(true);
      await vi.waitFor(() => expect(held.requests).toBe(2));
      expect(refreshCounts(children)).toEqual([0, 0]);
      held.release();
      await settleRegistrations(children, 2);
      expect(refreshCounts(children)).toEqual([1, 1]);
      expect(setActiveCounts(children)).toEqual([1, 1]);
      expect([a.record.connections, b.record.connections]).toEqual([1, 1]);
      expect(hasSearch(childA)).toBe(true);
      expect(hasSearch(childB)).toBe(true);
    } finally {
      await endAll(children, [a.services, b.services], held.release);
    }
  });

  it("R1 known residual hole, documented and not desired: a tools/list answer held past child A's release registers into child C, the next holder of the same bundle", async () => {
    const cache = new Map<string, CachedServices>();
    const held = heldToolsList();
    const a = await childBundle(heldMcp(held), { cache, lease: true, extra: [toolSearch] });
    const childA = await bareChild(a);
    const leased: CachedServices[] = [];
    const children: Child[] = [childA];
    try {
      await promptDone(childA);
      expect(setActiveCounts([childA])).toEqual([1]);
      await vi.waitFor(() => expect(held.requests).toBe(1));
      expect(refreshCounts([childA])).toEqual([0]);
      expect(a.record.connections).toBe(1);
      await terminateChildSession(childA.session);
      releaseChildServices(a.services);
      const c = await childBundle(heldMcp(held), { cache, lease: true, extra: [toolSearch] });
      leased.push(c.services);
      expect(c.services).toBe(a.services);
      const childC = await bareChild(c);
      children.push(childC);
      expect(refreshCounts(children)).toEqual([0, 0]);
      held.release();
      await settleRegistrations(children, 1);
      expect(refreshCounts(children)).toEqual([0, 1]);
      expect(setActiveCounts(children)).toEqual([1, 0]);
      expect(a.record.connections).toBe(1);
      expect(hasSearch(childC)).toBe(true);
      expect(hasSearch(childA)).toBe(false);
    } finally {
      await endAll(children, leased, held.release);
    }
  });

  it("control: without lease, the same two live children share one bundle and the detector sees A's startup setActiveTools and registration land in B, the last bound", async () => {
    const { a, b, warm, childA, childB, held } = await twoLiveChildren(false);
    const children = [childA, childB];
    try {
      expect(warm).toEqual([a.services]);
      expect(b.services).toBe(a.services);
      await promptDone(childA);
      expect(setActiveCounts(children)).toEqual([0, 1]);
      expect(hasToolSearch(childA)).toBe(false);
      expect(hasToolSearch(childB)).toBe(true);
      await promptDone(childB);
      expect(setActiveCounts(children)).toEqual([0, 1]);
      await vi.waitFor(() => expect(held.requests).toBe(1));
      expect(refreshCounts(children)).toEqual([0, 0]);
      held.release();
      await settleRegistrations(children, 1);
      expect(refreshCounts(children)).toEqual([0, 1]);
      expect(setActiveCounts(children)).toEqual([0, 1]);
      expect(a.record.connections).toBe(1);
      expect(hasSearch(childA)).toBe(false);
      expect(hasSearch(childB)).toBe(true);
    } finally {
      await endAll(children, [], held.release);
    }
  });

  it("control: a single child alone receives its own startup setActiveTools and tool-list registration", async () => {
    const held = heldToolsList();
    const a = await childBundle(heldMcp(held), { lease: true, extra: [toolSearch] });
    const childA = await bareChild(a);
    try {
      await promptDone(childA);
      expect(setActiveCounts([childA])).toEqual([1]);
      expect(hasToolSearch(childA)).toBe(true);
      await vi.waitFor(() => expect(held.requests).toBe(1));
      expect(refreshCounts([childA])).toEqual([0]);
      held.release();
      await settleRegistrations([childA], 1);
      expect(refreshCounts([childA])).toEqual([1]);
      expect(setActiveCounts([childA])).toEqual([1]);
      expect(a.record.connections).toBe(1);
      expect(hasSearch(childA)).toBe(true);
    } finally {
      await endAll([childA], [a.services], held.release);
    }
  });
});

async function oauthServer() {
  const issued = new Map<string, string>();
  const tokens = new Set<string>();
  let origin = "";
  const read = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  };
  const json = (response: ServerResponse, status: number, body: unknown) =>
    response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const path = new URL(request.url!, origin).pathname;
    if (path === "/mcp") {
      if (request.method !== "POST") return void response.writeHead(405).end();
      if (!tokens.has(request.headers.authorization?.replace(/^Bearer /, "") ?? "")) {
        const metadata = `${origin}/.well-known/oauth-protected-resource/mcp`;
        response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${metadata}"` });
        return void response.end();
      }
      const message = JSON.parse(await read(request));
      if (message.id === undefined) return void response.writeHead(202).end();
      const result =
        message.method === "initialize"
          ? {
              protocolVersion: message.params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "docs", version: "1" },
            }
          : { tools: [{ name: "whoami", inputSchema: { type: "object", properties: {} } }] };
      return void json(response, 200, { jsonrpc: "2.0", id: message.id, result });
    }
    if (path === "/.well-known/oauth-protected-resource/mcp") {
      return void json(response, 200, {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
      });
    }
    if (path === "/.well-known/oauth-authorization-server") {
      return void json(response, 200, {
        issuer: origin,
        authorization_endpoint: "https://auth.example.invalid/authorize",
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    }
    if (path === "/register") {
      return void json(response, 201, { ...JSON.parse(await read(request)), client_id: "c1" });
    }
    if (path === "/token") {
      const code = new URLSearchParams(await read(request)).get("code") ?? "";
      if (!issued.delete(code)) return void json(response, 400, { error: "invalid_grant" });
      tokens.add(`access-${code}`);
      return void json(response, 200, {
        access_token: `access-${code}`,
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    response.writeHead(404).end();
  };
  const server = createServer((request, response) => {
    void handle(request, response).catch(() => response.writeHead(500).end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    url: `${origin}/mcp`,
    approve(authorizationUrl: string) {
      const asked = new URL(authorizationUrl);
      const code = `code-${issued.size + 1}`;
      issued.set(code, asked.searchParams.get("state")!);
      const redirect = new URL(asked.searchParams.get("redirect_uri")!);
      redirect.searchParams.set("code", code);
      redirect.searchParams.set("state", asked.searchParams.get("state")!);
      return redirect.href;
    },
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

describe("/mcp login through the built-in mcp entry", () => {
  const page = { surfaceId: "browser-1", sessionId: "s1", fromBrowser: true };
  const vsCode = { surfaceId: "sidebar", sessionId: "s1", fromBrowser: false };

  it.each([
    ["a browser page", page, true],
    ["a face of VS Code", vsCode, false],
  ])("typed on %s, completes by a pasted redirect URL", async (_label, origin, fromPage) => {
    toggles.set("mcp.enabled", true);
    externalUrls.length = 0;
    const server = await oauthServer();
    try {
      writeFileSync(
        join(root, "agent", "mcp.json"),
        JSON.stringify({ mcpServers: { docs: { url: server.url } } }),
      );
      const runtime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
        refreshOnCreate: false,
      });
      runtime.registerNativeProvider(faux.provider);
      const services = await createAgentSessionServices({
        cwd,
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
        sessionManager: SessionManager.inMemory(cwd),
        model: faux.getModel(),
      });
      const announced = () =>
        notices.info.map((text) => /https:\S+/.exec(text)?.[0]).find((url) => url !== undefined);
      const links: Array<{ url: string } | undefined> = [];
      const ui = createExtensionUIContext({
        inputViaWebView: async (...args: unknown[]) => {
          const link = args[6] as { url: string } | undefined;
          links.push(link);
          return server.approve(link?.url ?? announced()!);
        },
        postEvent: () => {},
        setWebViewTitle: () => {},
      } as never);
      await session.bindExtensions({ uiContext: ui, mode: "rpc" });

      await runWithOrigin(origin, () => session.prompt("/mcp login docs"));

      const url = announced();
      expect(url).toContain("https://auth.example.invalid/authorize?");
      expect(links).toEqual([fromPage ? { url } : undefined]);
      expect(externalUrls).toEqual(fromPage ? [] : [url]);
      expect(notices.info).toContain('Signed in to MCP server "docs" (1 tools).');
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    } finally {
      await server.close();
    }
  });
});
