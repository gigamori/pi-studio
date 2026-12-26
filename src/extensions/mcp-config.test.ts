import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createMcpExtension,
  type McpExtensionOptions,
  type McpServerEntry,
} from "@earendil-works/pi-coding-agent";
import { type JsonRpcRequest, LATEST_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { createInMemoryTransportPair } from "@earendil-works/pi-mcp/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyDirectExposureDefault,
  loadMcpConfig,
  loadMcpConfigWithDirectDefault,
  updateMcpConfigEntry,
  validateMcpServerConfig,
} from "./mcp-config.ts";

let root: string;
let agentDir: string;
let cwd: string;
let projectFile: string;
let previousAgentDir: string | undefined;

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
}

function writeGlobal(servers: Record<string, unknown>, extra: Record<string, unknown> = {}): void {
  writeJson(join(agentDir, "mcp.json"), { mcpServers: servers, ...extra });
}

function writeProject(servers: Record<string, unknown>): void {
  writeJson(projectFile, { mcpServers: servers });
}

function load(projectTrusted = true) {
  return loadMcpConfigWithDirectDefault({ agentDir, cwd, projectTrusted });
}

function byName(servers: McpServerEntry[], name: string): McpServerEntry {
  const found = servers.find((entry) => entry.name === name);
  if (!found) throw new Error(`server ${name} not loaded`);
  return found;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mcp-config-"));
  agentDir = join(root, "agent");
  cwd = join(root, "project");
  projectFile = join(cwd, ".pi", "mcp.json");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  previousAgentDir = process.env.PI_CODING_AGENT_DIR;
});

afterEach(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(root, { recursive: true, force: true });
});

describe("default exposure", () => {
  it("makes servers without an exposure direct", () => {
    writeGlobal({
      stdio: { command: "stdio-bin" },
      remote: { url: "https://remote.example.invalid/mcp" },
    });
    const loaded = load();
    expect(loaded.errors).toEqual([]);
    expect(loaded.servers.map((entry) => entry.name)).toEqual(["stdio", "remote"]);
    expect(loaded.servers.map((entry) => entry.config.exposure)).toEqual(["direct", "direct"]);
  });

  it("keeps an exposure written in the file", () => {
    writeGlobal({
      a: { command: "a", exposure: "codemode" },
      b: { command: "b", exposure: "deferred" },
      c: { command: "c", exposure: "hidden" },
      d: { command: "d", exposure: "direct" },
      e: { command: "e", exposure: "codemode-deferred" },
    });
    const loaded = load();
    expect(loaded.errors).toEqual([]);
    expect(loaded.servers.map((entry) => [entry.name, entry.config.exposure])).toEqual([
      ["a", "codemode"],
      ["b", "deferred"],
      ["c", "hidden"],
      ["d", "direct"],
      ["e", "codemode"],
    ]);
  });

  it("is applied after merging, not by the copied loader", () => {
    writeGlobal({ plain: { command: "plain" } });
    const copied = loadMcpConfig({ agentDir, cwd, projectTrusted: true });
    expect(
      byName(copied.servers, "plain").config.exposure,
      "the copied loader must stay identical to upstream, which leaves exposure unset",
    ).toBeUndefined();
    expect(byName(applyDirectExposureDefault(copied).servers, "plain").config.exposure).toBe(
      "direct",
    );
  });

  it("does not change entries that already have an exposure and keeps other fields", () => {
    const entry: McpServerEntry = {
      name: "x",
      config: { command: "x", args: ["1"], exposure: "deferred" },
      source: "test",
      scope: "global",
    };
    const loaded = applyDirectExposureDefault({
      servers: [entry],
      errors: ["e"],
      projectConfig: "p",
    });
    expect(loaded.servers[0]).toBe(entry);
    expect(loaded.errors).toEqual(["e"]);
    expect(loaded.projectConfig).toBe("p");
  });
});

describe("global and project files", () => {
  it("keeps the global command when a project entry only toggles enabled", () => {
    writeGlobal({ docs: { command: "docs-bin", args: ["--serve"] } });
    writeProject({ docs: { enabled: false } });
    const loaded = load();
    expect(loaded.errors).toEqual([]);
    const docs = byName(loaded.servers, "docs");
    expect(docs.config).toMatchObject({ command: "docs-bin", args: ["--serve"], enabled: false });
    expect(docs.config.exposure).toBe("direct");
    expect(docs.override).toBe(projectFile);
    expect(docs.scope).toBe("global");
  });

  it("lets a project entry override the exposure", () => {
    writeGlobal({ docs: { command: "docs-bin" } });
    writeProject({ docs: { exposure: "deferred" } });
    expect(byName(load().servers, "docs").config.exposure).toBe("deferred");
  });

  it("replaces a global server with a project server that has its own command", () => {
    writeGlobal({ docs: { command: "global-bin" } });
    writeProject({ docs: { command: "project-bin" } });
    const docs = byName(load().servers, "docs");
    expect(docs.config).toMatchObject({ command: "project-bin" });
    expect(docs.source).toBe(projectFile);
    expect(docs.scope).toBe("project");
  });

  it("ignores the project file when the project is not trusted", () => {
    writeGlobal({ docs: { command: "docs-bin" } });
    writeProject({ docs: { enabled: false }, extra: { command: "extra-bin" } });
    const loaded = load(false);
    expect(loaded.servers.map((entry) => entry.name)).toEqual(["docs"]);
    expect(byName(loaded.servers, "docs").config.enabled).toBeUndefined();
    expect(loaded.projectConfig).toBeUndefined();
    expect(load(true).projectConfig).toBe(projectFile);
  });

  it("accepts the keys of the previous MCP extension without acting on them", () => {
    writeGlobal({
      old: { command: "old-bin", disabled: true, directTools: ["a"], requestTimeoutMs: 5 },
    });
    const loaded = load();
    expect(loaded.errors).toEqual([]);
    const old = byName(loaded.servers, "old");
    expect(old.config.enabled).toBeUndefined();
    expect(old.config.exposure).toBe("direct");
  });

  it("returns an empty set when no file exists", () => {
    expect(load()).toEqual({ servers: [], errors: [], projectConfig: projectFile });
  });

  it("reads global and project files that start with a UTF-8 BOM", () => {
    writeFileSync(
      join(agentDir, "mcp.json"),
      '\uFEFF{"mcpServers":{"demo":{"command":"echo","enabled":false}}}\n',
    );
    mkdirSync(join(projectFile, ".."), { recursive: true });
    writeFileSync(projectFile, '\uFEFF{"mcpServers":{"local":{"command":"local-cmd"}}}\n');
    const loaded = load();
    expect(loaded.errors).toEqual([]);
    expect(loaded.servers.map((entry) => [entry.name, entry.scope])).toEqual([
      ["demo", "global"],
      ["local", "project"],
    ]);
  });

  it("reads the codemode switch as a boolean only", () => {
    writeGlobal({}, { autoEnableCodemode: false });
    expect(load().autoEnableCodemode).toBe(false);
    writeGlobal({}, { autoEnableCodemode: "no" });
    expect(load().errors).toEqual([
      `${join(agentDir, "mcp.json")}: autoEnableCodemode must be a boolean`,
    ]);
  });
});

describe("invalid configuration", () => {
  it("collects errors per entry and still loads the valid ones", () => {
    writeGlobal({
      good: { command: "good-bin" },
      "bad name": { command: "x" },
      wrongExposure: { command: "x", exposure: "everywhere" },
      badUrl: { url: "ftp://example.invalid" },
      legacy: { type: "sse", url: "https://example.invalid/sse" },
      neither: {},
    });
    const loaded = load();
    const file = join(agentDir, "mcp.json");
    expect(loaded.servers.map((entry) => entry.name)).toEqual(["good"]);
    expect(loaded.errors).toEqual([
      `${file}: invalid server name "bad name" (use letters, digits, "_" and "-")`,
      `${file}: server "wrongExposure": exposure must be one of "codemode", "deferred", "direct", "hidden"`,
      `${file}: server "badUrl": url must be an http or https URL`,
      `${file}: server "legacy": legacy SSE transport is not supported; use the streamable HTTP URL`,
      `${file}: server "neither" needs either "command" (stdio) or "url" (streamable HTTP)`,
    ]);
  });

  it("rejects project overrides that cannot apply", () => {
    writeGlobal({ docs: { command: "docs-bin" } });
    writeProject({ ghost: { enabled: false }, docs: { enabled: false, command2: "x" } });
    const loaded = load();
    expect(loaded.errors).toEqual([
      `${projectFile}: server "ghost" needs "command" or "url", or a global server to override`,
      `${projectFile}: server "docs": an override can only set enabled, exposure, toolExposure`,
    ]);
    expect(byName(loaded.servers, "docs").config.enabled).toBeUndefined();
  });

  it("rejects names that share a tool namespace", () => {
    writeGlobal({ "a-b": { command: "one" }, a_b: { command: "two" } });
    const loaded = load();
    expect(loaded.servers.map((entry) => entry.name)).toEqual(["a-b"]);
    expect(loaded.errors).toEqual([
      `${join(agentDir, "mcp.json")}: server "a_b" conflicts with "a-b"`,
    ]);
  });

  it("allows auth only in the global file", () => {
    writeGlobal({ viaGlobal: { url: "https://g.example.invalid/mcp", auth: { provider: "p" } } });
    writeProject({ viaProject: { url: "https://p.example.invalid/mcp", auth: { provider: "p" } } });
    const loaded = load();
    expect(loaded.servers.map((entry) => entry.name)).toEqual(["viaGlobal"]);
    expect(loaded.errors).toEqual([
      `${projectFile}: server "viaProject": auth is only allowed in the global mcp.json`,
    ]);
  });

  it("reports the transport error of an entry that also has a wrong exposure", () => {
    writeGlobal({ bad: { url: "ftp://example.invalid", exposure: "everywhere" } });
    const loaded = load();
    expect(loaded.servers).toEqual([]);
    expect(loaded.errors).toEqual([
      `${join(agentDir, "mcp.json")}: server "bad": url must be an http or https URL`,
    ]);
  });

  it("reports unreadable files", () => {
    writeFileSync(join(agentDir, "mcp.json"), "{ not json");
    const loaded = load();
    expect(loaded.servers).toEqual([]);
    expect(loaded.errors).toHaveLength(1);
    expect(loaded.errors[0]?.startsWith(`${join(agentDir, "mcp.json")}: `)).toBe(true);
  });
});

describe("validateMcpServerConfig", () => {
  it.each([
    [
      "bad name",
      { command: "x" },
      'invalid server name "bad name" (use letters, digits, "_" and "-")',
    ],
    ["s", "text", 'server "s" must be an object'],
    ["s", { command: "x", enabled: "yes" }, 'server "s": enabled must be a boolean'],
    ["s", { command: "x", description: 1 }, 'server "s": description must be a string'],
    ["s", { command: "x", timeout: 0 }, 'server "s": timeout must be a positive number of seconds'],
    ["s", { command: "x", args: [1] }, 'server "s": args must be an array of strings'],
    ["s", { command: "x", env: { A: 1 } }, 'server "s": env must map names to strings'],
    ["s", { command: "x", cwd: 1 }, 'server "s": cwd must be a string'],
    [
      "s",
      { url: "https://x.invalid", headers: { A: 1 } },
      'server "s": headers must map names to strings',
    ],
    [
      "s",
      { command: "x", toolExposure: { t: "nowhere" } },
      'server "s": toolExposure "t" must be one of "codemode", "deferred", "direct", "hidden"',
    ],
    [
      "s",
      { url: "http://remote.invalid", auth: { provider: "p" } },
      'server "s": auth requires an https URL, or http on localhost, 127.0.0.1, or [::1]',
    ],
    [
      "s",
      { url: "https://x.invalid", oauth: { callbackPort: 70000 } },
      'server "s": oauth.callbackPort must be a port number',
    ],
    [
      "s",
      { url: "https://x.invalid", oauth: { callbackUrl: "http://example.com/cb" } },
      'server "s": oauth.callbackUrl must be an http URI on localhost, 127.0.0.1, or [::1] without query or fragment',
    ],
    [
      "s",
      { url: "https://x.invalid", oauth: { clientRegistration: "cimd", clientId: "id" } },
      'server "s": oauth.clientRegistration "cimd" cannot be combined with oauth.clientId or oauth.clientName',
    ],
    [
      "s",
      { url: "https://x.invalid", oauth: { clientRegistration: "other" } },
      'server "s": oauth.clientRegistration must be "auto", "dcr", or "cimd"',
    ],
  ])("rejects %s with a message", (name, raw, message) => {
    expect(validateMcpServerConfig(name, raw)).toBe(message);
  });

  it.each([
    [{ url: "ftp://x.invalid", exposure: "bogus" }, 'server "s": url must be an http or https URL'],
    [{ exposure: "bogus" }, 'server "s" needs either "command" (stdio) or "url" (streamable HTTP)'],
    [
      { command: "x", enabled: "yes", toolExposure: { t: "nowhere" } },
      'server "s": enabled must be a boolean',
    ],
    [
      { command: "x", args: [1], exposure: "bogus" },
      'server "s": args must be an array of strings',
    ],
    [
      { type: "sse", url: "https://x.invalid", exposure: "bogus" },
      'server "s": legacy SSE transport is not supported; use the streamable HTTP URL',
    ],
    [
      { url: "https://x.invalid", oauth: { callbackPort: 0 }, exposure: "bogus" },
      'server "s": oauth.callbackPort must be a port number',
    ],
    [
      { url: "https://x.invalid", headers: { A: 1 }, toolExposure: "x" },
      'server "s": headers must map names to strings',
    ],
    [
      { url: "http://remote.invalid", auth: { provider: "p" }, exposure: "bogus" },
      'server "s": exposure must be one of "codemode", "deferred", "direct", "hidden"',
    ],
  ])(
    "checks the shared fields, then the exposures, then auth, and reports the first error of %j",
    (raw, message) => {
      expect(validateMcpServerConfig("s", raw)).toBe(message);
    },
  );

  it.each(["auto", "dcr", "cimd"])("accepts oauth.clientRegistration %s", (clientRegistration) => {
    const raw = { url: "https://x.invalid", oauth: { clientRegistration } };
    expect(validateMcpServerConfig("s", raw)).toEqual(raw);
  });

  it("loads a server whose mcp.json says oauth.clientRegistration auto", () => {
    writeGlobal({ remote: { url: "https://x.invalid", oauth: { clientRegistration: "auto" } } });
    const loaded = load();
    expect(loaded.errors).toEqual([]);
    expect(loaded.servers.map((entry) => entry.name)).toEqual(["remote"]);
  });

  it("accepts oauth.clientRegistration auto together with a client id and name", () => {
    const raw = {
      url: "https://x.invalid",
      oauth: { clientRegistration: "auto", clientId: "id", clientName: "name" },
    };
    expect(validateMcpServerConfig("s", raw)).toEqual(raw);
  });

  it("returns a copy with aliases resolved and keeps the transport kind", () => {
    const raw = {
      command: "x",
      exposure: "codemode-deferred",
      toolExposure: { t: "codemode-deferred" },
    };
    const result = validateMcpServerConfig("s", raw);
    expect(result).toEqual({ command: "x", exposure: "codemode", toolExposure: { t: "codemode" } });
    expect(raw.exposure).toBe("codemode-deferred");
    expect(validateMcpServerConfig("s", { url: "https://x.invalid" })).toEqual({
      url: "https://x.invalid",
    });
  });
});

interface SeenServer {
  name: string;
  enabled: boolean | undefined;
  command: string | undefined;
  url: string | undefined;
  exposure: string | undefined;
}

function createFakeServerClient() {
  const pair = createInMemoryTransportPair();
  pair.server.onMessage((message) => {
    if (!("id" in message) || !("method" in message)) return;
    const request = message as JsonRpcRequest;
    const result =
      request.method === "initialize"
        ? {
            protocolVersion: LATEST_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: "fake", version: "1.0.0" },
          }
        : request.method === "tools/list"
          ? { tools: [] }
          : {};
    queueMicrotask(() => void pair.server.send({ jsonrpc: "2.0", id: request.id, result }));
  });
  void pair.server.start();
  return pair.client;
}

async function collectConnectedServers(
  options: McpExtensionOptions,
  expected: number,
): Promise<SeenServer[]> {
  const seen: SeenServer[] = [];
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const api = {
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
    getAllTools: () => [],
    getActiveTools: () => [],
    setActiveTools: () => undefined,
    getMcpServers: () => [],
    registerMcpServer: () => undefined,
    registerPendingNamespace: () => undefined,
    getPendingNamespaces: () => [],
    registerCommand: () => undefined,
    registerTool: () => undefined,
    registerToolRenderer: () => undefined,
  };
  const ctx = {
    cwd,
    isProjectTrusted: () => true,
    modelRegistry: {},
    ui: { notify: () => undefined },
  };
  createMcpExtension({
    ...options,
    createTransport: (entry) => {
      const config = entry.config;
      seen.push({
        name: entry.name,
        enabled: config.enabled,
        command: "command" in config ? config.command : undefined,
        url: "url" in config ? config.url : undefined,
        exposure: config.exposure,
      });
      return createFakeServerClient();
    },
  })(api as never);
  for (const handler of handlers.get("session_start") ?? []) await handler({}, ctx);
  await vi.waitFor(() => expect(seen).toHaveLength(expected));
  for (const handler of handlers.get("session_shutdown") ?? []) await handler({}, ctx);
  return seen.sort((a, b) => a.name.localeCompare(b.name));
}

describe("compared with the loader built into pi coding-agent", () => {
  function writeFixture(): void {
    writeGlobal({
      alpha: { command: "alpha-bin", args: ["--a"] },
      beta: { command: "beta-bin", exposure: "deferred" },
      gamma: { url: "https://gamma.example.invalid/mcp" },
      delta: { command: "delta-bin", disabled: true },
      epsilon: { command: "epsilon-bin", enabled: false },
    });
    writeProject({ alpha: { enabled: false }, zeta: { command: "zeta-bin" } });
  }

  it("connects the same servers and differs only in the default exposure", async () => {
    writeFixture();
    process.env.PI_CODING_AGENT_DIR = agentDir;
    const upstream = await collectConnectedServers({}, 4);
    const studio = await collectConnectedServers(
      {
        loadConfig: (ctx) =>
          loadMcpConfigWithDirectDefault({
            agentDir,
            cwd: ctx.cwd,
            projectTrusted: ctx.isProjectTrusted(),
          }),
      },
      4,
    );
    expect(upstream.map((server) => server.name)).toEqual(["beta", "delta", "gamma", "zeta"]);
    const withoutExposure = ({ exposure: _exposure, ...rest }: SeenServer) => rest;
    expect(studio.map(withoutExposure)).toEqual(upstream.map(withoutExposure));
    expect(upstream.map((server) => server.exposure)).toEqual([
      "deferred",
      undefined,
      undefined,
      undefined,
    ]);
    expect(studio.map((server) => server.exposure)).toEqual([
      "deferred",
      "direct",
      "direct",
      "direct",
    ]);
  });
});

describe("saving a change made in the /mcp manager", () => {
  const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
  const globalFile = () => join(agentDir, "mcp.json");
  const entryOf = (name: string): McpServerEntry => byName(load().servers, name);
  const save = (name: string, patch: Parameters<typeof updateMcpConfigEntry>[1]) =>
    updateMcpConfigEntry(entryOf(name), patch);

  it.each(["deferred", undefined, "direct", "hidden"])(
    "writes codemode as an explicit exposure to the mcp.json that defines the server (was %s)",
    (was) => {
      writeGlobal({ docs: { command: "docs-server", ...(was ? { exposure: was } : {}) } });
      save("docs", { exposure: "codemode" });
      expect(read(globalFile()).mcpServers.docs).toEqual({
        command: "docs-server",
        exposure: "codemode",
      });
      expect(byName(load().servers, "docs").config.exposure).toBe("codemode");
    },
  );

  it.each(["codemode", "deferred", "direct", "hidden"] as const)(
    "writes %s as an explicit exposure to the project override and leaves the global file alone",
    (exposure) => {
      writeGlobal({ docs: { command: "docs-server", exposure: "hidden" } });
      writeProject({ docs: { enabled: true } });
      const before = readFileSync(globalFile(), "utf8");
      save("docs", { exposure });
      expect(read(projectFile).mcpServers.docs).toEqual({ enabled: true, exposure });
      expect(readFileSync(globalFile(), "utf8")).toBe(before);
      expect(byName(load().servers, "docs").config.exposure).toBe(exposure);
    },
  );

  it("writes codemode into the file that defines a server a project file defines whole", () => {
    writeProject({ local: { command: "local-server" } });
    save("local", { exposure: "codemode" });
    expect(read(projectFile).mcpServers.local).toEqual({
      command: "local-server",
      exposure: "codemode",
    });
  });

  it("adds a project override entry when the override file has none for the server", () => {
    writeGlobal({ docs: { command: "docs-server" } });
    const entry = { ...entryOf("docs"), override: projectFile };
    updateMcpConfigEntry(entry, { exposure: "codemode" });
    expect(read(projectFile).mcpServers).toEqual({ docs: { exposure: "codemode" } });
  });

  it.each([
    ["direct", "direct"],
    ["deferred", "deferred"],
    ["hidden", "hidden"],
  ] as const)("writes %s to a defining entry as upstream does", (exposure, expected) => {
    writeGlobal({ docs: { command: "docs-server" } });
    save("docs", { exposure });
    expect(read(globalFile()).mcpServers.docs.exposure).toBe(expected);
  });

  it("leaves enabled out of a defining entry when it is turned back on, and keeps it in an override", () => {
    writeGlobal({ docs: { command: "docs-server", enabled: false } });
    save("docs", { enabled: true });
    expect(read(globalFile()).mcpServers.docs).toEqual({ command: "docs-server" });
    writeProject({ docs: { enabled: false } });
    save("docs", { enabled: true });
    expect(read(projectFile).mcpServers.docs).toEqual({ enabled: true });
  });

  it("writes enabled false to a defining entry and adds no exposure, so the server stays direct", () => {
    writeGlobal({ docs: { command: "docs-server" } });
    save("docs", { enabled: false });
    expect(read(globalFile()).mcpServers.docs).toEqual({ command: "docs-server", enabled: false });
    expect(byName(load().servers, "docs").config.exposure).toBe("direct");
  });

  it("keeps the other servers, the other top-level keys, and the file's indentation", () => {
    writeFileSync(
      globalFile(),
      `{\n\t"autoEnableCodemode": false,\n\t"mcpServers": {\n\t\t"docs": { "command": "docs-server", "exposure": "deferred" },\n\t\t"other": { "command": "other-server" }\n\t}\n}\n`,
    );
    save("docs", { exposure: "codemode" });
    const text = readFileSync(globalFile(), "utf8");
    expect(text).toContain('\n\t"autoEnableCodemode": false,');
    expect(text.endsWith("\n")).toBe(true);
    expect(read(globalFile())).toEqual({
      autoEnableCodemode: false,
      mcpServers: {
        docs: { command: "docs-server", exposure: "codemode" },
        other: { command: "other-server" },
      },
    });
    expect(load().servers.map((s) => [s.name, s.config.exposure])).toEqual([
      ["docs", "codemode"],
      ["other", "direct"],
    ]);
  });

  it("edits a file that starts with a UTF-8 BOM", () => {
    writeGlobal({ docs: { command: "docs-server" } });
    const entry = entryOf("docs");
    writeFileSync(
      globalFile(),
      '\uFEFF{"mcpServers":{"docs":{"command":"docs-server"},"other":{"command":"other-server"}}}\n',
    );
    updateMcpConfigEntry(entry, { exposure: "codemode" });
    expect(read(globalFile()).mcpServers).toEqual({
      docs: { command: "docs-server", exposure: "codemode" },
      other: { command: "other-server" },
    });
  });

  it("fails without writing when the file does not define the server", () => {
    writeGlobal({ docs: { command: "docs-server" } });
    const entry = { ...entryOf("docs"), name: "missing" };
    const before = readFileSync(globalFile(), "utf8");
    expect(() => updateMcpConfigEntry(entry, { exposure: "codemode" })).toThrow(
      /does not define MCP server "missing"/,
    );
    expect(readFileSync(globalFile(), "utf8")).toBe(before);
  });

  it("throws an error that names the file and says it is not valid JSON, without touching it", () => {
    writeGlobal({ docs: { command: "docs-server" } });
    const entry = entryOf("docs");
    const corrupt = '{ "mcpServers": { "docs": { "command": ';
    writeFileSync(globalFile(), corrupt);
    let thrown: unknown;
    try {
      updateMcpConfigEntry(entry, { exposure: "codemode" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(SyntaxError);
    expect((thrown as Error).message).toContain(globalFile());
    expect((thrown as Error).message).toContain("mcp.json is not valid JSON; not writing over it");
    expect((thrown as Error).cause).toBeInstanceOf(SyntaxError);
    expect(readFileSync(globalFile(), "utf8")).toBe(corrupt);
  });

  it("fails the same way for a project override file that is not valid JSON", () => {
    writeGlobal({ docs: { command: "docs-server" } });
    writeProject({ docs: { enabled: true } });
    const entry = entryOf("docs");
    const corrupt = "not json at all";
    writeFileSync(projectFile, corrupt);
    expect(() => updateMcpConfigEntry(entry, { exposure: "codemode" })).toThrow(
      /mcp\.json is not valid JSON; not writing over it/,
    );
    expect(readFileSync(projectFile, "utf8")).toBe(corrupt);
  });
});
