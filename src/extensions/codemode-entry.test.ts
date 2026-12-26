import { beforeEach, describe, expect, it, vi } from "vitest";

const factoryCalls = vi.hoisted(() => ({ ran: [] as string[] }));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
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
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createCodemodeExtension: vi.fn(() => () => {
      factoryCalls.ran.push("codemode");
    }),
    createToolSearchExtension: vi.fn(() => () => {
      factoryCalls.ran.push("tool-search");
    }),
    createMcpExtension: vi.fn(() => () => {
      factoryCalls.ran.push("mcp");
    }),
  };
});

const { createCodemodeExtension, createMcpExtension, createToolSearchExtension } =
  await import("@earendil-works/pi-coding-agent");
const { getBuiltinExtensionEntries } = await import("./index.ts");

beforeEach(() => {
  factoryCalls.ran.length = 0;
  vi.mocked(createCodemodeExtension).mockClear();
  vi.mocked(createToolSearchExtension).mockClear();
  vi.mocked(createMcpExtension).mockClear();
});

describe("the built-in extension entries of the main session", () => {
  it("name mcp, codemode, tool-search and llama.cpp, each a built-in, replaceable except llama.cpp as in the pi CLI", () => {
    const entries = getBuiltinExtensionEntries();
    expect(entries.map((entry) => entry.name)).toEqual([
      "mcp",
      "codemode",
      "tool-search",
      "llama.cpp",
    ]);
    for (const entry of entries) {
      expect(entry.builtin).toBe(true);
      expect(entry.replaceable).toBe(entry.name !== "llama.cpp");
    }
  });

  it("build the codemode and tool-search extensions only when the loader runs their factory", () => {
    const entries = getBuiltinExtensionEntries();
    expect(createCodemodeExtension).not.toHaveBeenCalled();
    expect(createToolSearchExtension).not.toHaveBeenCalled();
    const codemode = entries.find((entry) => entry.name === "codemode")!;
    codemode.factory({} as never);
    expect(createCodemodeExtension).toHaveBeenCalledTimes(1);
    expect(createToolSearchExtension).not.toHaveBeenCalled();
    expect(factoryCalls.ran).toEqual(["codemode"]);
  });

  it("build codemode with the package's defaults, so its mode and budget come from the codemode.* settings", () => {
    const codemode = getBuiltinExtensionEntries().find((entry) => entry.name === "codemode")!;
    codemode.factory({} as never);
    expect(createCodemodeExtension).toHaveBeenCalledWith();
  });

  it.each([
    ["a Restricted access host", true, false],
    ["another host", undefined, true],
  ])(
    "tell the mcp wrap whether the demoted-tools notice is wanted: %s",
    async (_name, sharedHost, noticed) => {
      const report =
        "MCP servers need attention:\n  docs: $search only reachable from codemode (parameter names providers reject)\nRun /mcp to fix.";
      const sent: string[] = [];
      vi.mocked(createMcpExtension).mockImplementationOnce(() => (pi: any) => {
        pi.on("session_start", (_event: unknown, ctx: any) => ctx.ui.notify(report, "warning"));
      });
      const handlers: Array<(event: unknown, ctx: unknown) => unknown> = [];
      const pi: any = {
        on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
          if (event === "session_start") handlers.push(handler);
          return () => {};
        },
        registerCommand: () => {},
        getAllTools: () => [],
      };
      const mcp = getBuiltinExtensionEntries(sharedHost === undefined ? {} : { sharedHost }).find(
        (entry) => entry.name === "mcp",
      )!;
      await mcp.factory(pi);
      const ctx = {
        cwd: "/w",
        isProjectTrusted: () => true,
        sessionManager: {},
        ui: { notify: (message: string) => sent.push(message) },
      };
      for (const handler of handlers) await handler({ type: "session_start" }, ctx);
      expect(sent).toHaveLength(noticed ? 2 : 1);
      expect(sent[0]).toBe(report);
    },
  );

  it("are new objects on each call", () => {
    const [first, second] = [getBuiltinExtensionEntries(), getBuiltinExtensionEntries()];
    expect(second.map((entry) => entry.name)).toEqual(first.map((entry) => entry.name));
    first.forEach((entry, index) => expect(second[index]).not.toBe(entry));
  });
});
