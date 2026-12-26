import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { McpServerEntry } from "@earendil-works/pi-coding-agent";
import {
  type AuthProvider,
  type JsonRpcMessage,
  StdioTransport,
  StreamableHttpTransport,
} from "@earendil-works/pi-mcp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createDefaultTransport,
  getInheritedEnvironment,
  INHERITED_ENV_VARS_POSIX,
  INHERITED_ENV_VARS_WIN32,
  resolveConfigValueOrThrow,
  resolveHeadersOrThrow,
} from "./mcp-transport.ts";

const WIN32_NAMES = [
  "APPDATA",
  "HOMEDRIVE",
  "HOMEPATH",
  "LOCALAPPDATA",
  "PATH",
  "PROCESSOR_ARCHITECTURE",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "USERNAME",
  "USERPROFILE",
  "PROGRAMFILES",
];
const POSIX_NAMES = ["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"];
const ADDED_BY_WINDOWS = ["LOGONSERVER", "USERDOMAIN", "WINDIR"];

const TOUCHED = [
  "PI_TEST_HOST_ONLY",
  "PI_TEST_PASSED",
  "PI_TEST_TOKEN",
  "PI_TEST_UNSET_VARIABLE",
  "PI_TEST_OTHER_UNSET_VARIABLE",
];
let saved: Record<string, string | undefined>;
let cwd: string;

beforeEach(() => {
  saved = Object.fromEntries(TOUCHED.map((name) => [name, process.env[name]]));
  for (const name of TOUCHED) delete process.env[name];
  cwd = resolve(".");
});

afterEach(() => {
  for (const name of TOUCHED) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function stdioEntry(config: Record<string, unknown>): McpServerEntry {
  return {
    name: "srv",
    config: { command: "server-bin", ...config },
    source: "test",
  } as McpServerEntry;
}

function httpEntry(config: Record<string, unknown>): McpServerEntry {
  return {
    name: "srv",
    config: { url: "https://srv.example.invalid/mcp", ...config },
    source: "test",
  } as McpServerEntry;
}

function stdioTransport(entry: McpServerEntry): StdioTransport {
  const transport = createDefaultTransport(entry, cwd, undefined);
  expect(transport).toBeInstanceOf(StdioTransport);
  return transport as StdioTransport;
}

function stdioOptions(entry: McpServerEntry) {
  return stdioTransport(entry).options;
}

describe("inherited environment", () => {
  it("lists the Windows variables", () => {
    expect(INHERITED_ENV_VARS_WIN32).toEqual(WIN32_NAMES);
    expect(INHERITED_ENV_VARS_WIN32).toHaveLength(12);
  });

  it("lists the POSIX variables", () => {
    expect(INHERITED_ENV_VARS_POSIX).toEqual(POSIX_NAMES);
    expect(INHERITED_ENV_VARS_POSIX).toHaveLength(6);
  });

  it("copies only the listed variables of the platform", () => {
    const source: Record<string, string> = { SECRET_TOKEN: "s", APPDATA: "a", HOME: "h" };
    for (const name of [...WIN32_NAMES, ...POSIX_NAMES]) source[name] = `value-of-${name}`;
    const windows = getInheritedEnvironment("win32", source);
    expect(Object.keys(windows).sort()).toEqual([...WIN32_NAMES].sort());
    expect(windows.SECRET_TOKEN).toBeUndefined();
    const linux = getInheritedEnvironment("linux", source);
    expect(Object.keys(linux).sort()).toEqual([...POSIX_NAMES].sort());
    expect(linux.APPDATA).toBeUndefined();
    expect(getInheritedEnvironment("darwin", source)).toEqual(linux);
  });

  it("leaves out variables that are not set", () => {
    expect(getInheritedEnvironment("linux", { PATH: "/bin" })).toEqual({ PATH: "/bin" });
    expect(getInheritedEnvironment("linux", { PATH: undefined, HOME: "" })).toEqual({ HOME: "" });
  });

  it("leaves out values that start like an exported shell function", () => {
    const env = getInheritedEnvironment("linux", {
      SHELL: "() { :; }; echo injected",
      PATH: "/bin",
      TERM: "x()",
    });
    expect(env).toEqual({ PATH: "/bin", TERM: "x()" });
  });
});

describe("stdio transport", () => {
  it("passes the whitelist and the server env, and does not inherit the host", () => {
    process.env.PI_TEST_HOST_ONLY = "hidden";
    process.env.PI_TEST_PASSED = "passed";
    const options = stdioOptions(stdioEntry({ env: { A: "${PI_TEST_PASSED}", B: "literal" } }));
    expect(options.inheritEnv).toBe(false);
    expect(options.env?.A).toBe("passed");
    expect(options.env?.B).toBe("literal");
    expect(options.env?.PI_TEST_HOST_ONLY).toBeUndefined();
    const allowed = new Set(
      [...(process.platform === "win32" ? WIN32_NAMES : POSIX_NAMES), "A", "B"].map((name) =>
        name.toUpperCase(),
      ),
    );
    const unexpected = Object.keys(options.env ?? {}).filter(
      (name) => !allowed.has(name.toUpperCase()),
    );
    expect(unexpected).toEqual([]);
    expect(options.env?.PATH).toBe(process.env.PATH);
  });

  it("lets the server env win over an inherited variable of the same name", () => {
    const options = stdioOptions(stdioEntry({ env: { PATH: "custom-path" } }));
    expect(options.env?.PATH).toBe("custom-path");
  });

  it("resolves a shell command in env", () => {
    const options = stdioOptions(stdioEntry({ env: { A: "!echo shellvalue" } }));
    expect(options.env?.A).toBe("shellvalue");
  });

  it("throws when an env reference or command cannot be resolved", () => {
    expect(() => stdioOptions(stdioEntry({ env: { A: "${PI_TEST_UNSET_VARIABLE}" } }))).toThrow(
      'Failed to resolve MCP server "srv" env "A" from environment variable: PI_TEST_UNSET_VARIABLE',
    );
    expect(() => stdioOptions(stdioEntry({ env: { A: "!exit 1" } }))).toThrow(
      'Failed to resolve MCP server "srv" env "A" from shell command: exit 1',
    );
  });

  it("expands a home directory prefix in the command, arguments and working directory", () => {
    const options = stdioOptions(
      stdioEntry({ command: "~/bin/server", args: ["~/data", "plain"], cwd: "~/work" }),
    );
    expect(options.command).toBe(join(homedir(), "bin/server"));
    expect(options.args).toEqual([join(homedir(), "data"), "plain"]);
    expect(options.cwd).toBe(join(homedir(), "work"));
    expect(stdioOptions(stdioEntry({})).cwd).toBe(cwd);
    expect(stdioOptions(stdioEntry({ cwd: "sub" })).cwd).toBe(resolve(cwd, "sub"));
  });
});

const REPORT_ENV_SCRIPT = [
  'process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/env", params: { env: process.env } }) + "\\n");',
  "setInterval(() => {}, 1000);",
].join("");

async function childEnvironment(transport: StdioTransport): Promise<Record<string, string>> {
  let timer: NodeJS.Timeout | undefined;
  const received = new Promise<JsonRpcMessage>((resolveMessage, reject) => {
    transport.onMessage(resolveMessage);
    transport.onError(reject);
    timer = setTimeout(() => reject(new Error("child did not report its environment")), 15_000);
  });
  await transport.start();
  try {
    const message = (await received) as { params?: { env?: Record<string, string> } };
    return message.params?.env ?? {};
  } finally {
    clearTimeout(timer);
    await transport.close();
  }
}

describe("environment seen by a spawned server", () => {
  it("does not see host variables that the config does not name", async () => {
    process.env.PI_TEST_HOST_ONLY = "hidden";
    process.env.PI_TEST_PASSED = "passed";
    const env = await childEnvironment(
      stdioTransport(
        stdioEntry({
          command: process.execPath,
          args: ["-e", REPORT_ENV_SCRIPT],
          env: { EXPLICIT: "${PI_TEST_PASSED}", LITERAL: "literal" },
        }),
      ),
    );
    expect(env.PI_TEST_HOST_ONLY).toBeUndefined();
    expect(env.EXPLICIT).toBe("passed");
    expect(env.LITERAL).toBe("literal");
    expect(env.PATH ?? env.Path).toBeDefined();
    const allowed = new Set(
      [
        ...(process.platform === "win32" ? [...WIN32_NAMES, ...ADDED_BY_WINDOWS] : POSIX_NAMES),
        "EXPLICIT",
        "LITERAL",
      ].map((name) => name.toUpperCase()),
    );
    expect(Object.keys(env).filter((name) => !allowed.has(name.toUpperCase()))).toEqual([]);
  }, 30_000);

  it("would see the host variable if the host environment were inherited", async () => {
    process.env.PI_TEST_HOST_ONLY = "hidden";
    const env = await childEnvironment(
      new StdioTransport({ command: process.execPath, args: ["-e", REPORT_ENV_SCRIPT] }),
    );
    expect(
      env.PI_TEST_HOST_ONLY,
      "this arm proves the observation path can see a leaked variable",
    ).toBe("hidden");
  }, 30_000);
});

describe("http transport", () => {
  it("resolves header values and passes the auth provider", () => {
    process.env.PI_TEST_TOKEN = "tok";
    const authProvider = {} as AuthProvider;
    const transport = createDefaultTransport(
      httpEntry({ headers: { Authorization: "Bearer ${PI_TEST_TOKEN}", "X-Plain": "plain" } }),
      cwd,
      authProvider,
    );
    expect(transport).toBeInstanceOf(StreamableHttpTransport);
    const options = (transport as StreamableHttpTransport).options;
    expect(options.url).toBe("https://srv.example.invalid/mcp");
    expect(options.headers).toEqual({ Authorization: "Bearer tok", "X-Plain": "plain" });
    expect(options.authProvider).toBe(authProvider);
  });

  it("has no headers when none are configured", () => {
    const transport = createDefaultTransport(
      httpEntry({}),
      cwd,
      undefined,
    ) as StreamableHttpTransport;
    expect(transport.options.headers).toBeUndefined();
  });

  it("throws when a header reference cannot be resolved", () => {
    expect(() =>
      createDefaultTransport(
        httpEntry({ headers: { Authorization: "Bearer ${PI_TEST_UNSET_VARIABLE}" } }),
        cwd,
        undefined,
      ),
    ).toThrow(
      'Failed to resolve MCP server "srv" header "Authorization" from environment variable: PI_TEST_UNSET_VARIABLE',
    );
  });
});

describe("config value resolution", () => {
  it("interpolates references and unescapes dollar and bang", () => {
    const env = { X: "1", Y: "2" };
    expect(resolveConfigValueOrThrow("a${X}b$Y", "value", env)).toBe("a1b2");
    expect(resolveConfigValueOrThrow("price$$", "value", env)).toBe("price$");
    expect(resolveConfigValueOrThrow("$!literal", "value", env)).toBe("!literal");
    expect(resolveConfigValueOrThrow("${NOT-A-NAME}", "value", env)).toBe("${NOT-A-NAME}");
    expect(resolveConfigValueOrThrow("plain", "value", env)).toBe("plain");
  });

  it("names every missing variable", () => {
    expect(() =>
      resolveConfigValueOrThrow(
        "${PI_TEST_UNSET_VARIABLE}-${PI_TEST_OTHER_UNSET_VARIABLE}",
        "value",
      ),
    ).toThrow(
      "Failed to resolve value from environment variables: PI_TEST_UNSET_VARIABLE, PI_TEST_OTHER_UNSET_VARIABLE",
    );
    expect(() => resolveConfigValueOrThrow("${PI_TEST_UNSET_VARIABLE}", "value")).toThrow(
      "Failed to resolve value from environment variable: PI_TEST_UNSET_VARIABLE",
    );
  });

  it("returns undefined for no headers and resolves each given header", () => {
    expect(resolveHeadersOrThrow(undefined, "d")).toBeUndefined();
    expect(resolveHeadersOrThrow({}, "d")).toBeUndefined();
    expect(resolveHeadersOrThrow({ A: "${X}" }, "d", { X: "1" })).toEqual({ A: "1" });
  });
});
