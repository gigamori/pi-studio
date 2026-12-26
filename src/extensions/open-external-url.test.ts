import { beforeEach, describe, expect, it, vi } from "vitest";

const opened: string[] = [];
const warnings: string[] = [];
vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: undefined,
  },
  window: {
    showInformationMessage: () => undefined,
    showErrorMessage: () => undefined,
    showWarningMessage: (message: string) => {
      warnings.push(message);
      return Promise.resolve(undefined);
    },
    showSaveDialog: () => Promise.resolve(undefined),
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  },
  env: {
    openExternal: (uri: { toString(): string }) => {
      opened.push(uri.toString());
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
vi.mock("../project-trust.ts", () => ({ getProjectTrust: () => "trusted" }));
vi.mock("@gigamori/pi-todolist", () => ({ createTodolistExtension: () => () => {} }));
vi.mock("@gigamori/pi-role-mode", () => ({ createRoleModeExtension: () => () => {} }));
vi.mock("@gigamori/pi-skill-fork", () => ({ createSkillForkExtension: () => () => {} }));
vi.mock("@gigamori/pi-taskflow", () => ({ createTaskflowExtension: () => () => {} }));
vi.mock("@gigamori/pi-claude-agent-sdk", () => ({ createPiClaudeAgentExtension: () => () => {} }));
const mcpOptionsSeen = vi.hoisted(() => [] as Array<{ openUrl?: (url: string) => void }>);
vi.mock("./mcp-host.ts", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  return {
    ...actual,
    createStudioMcpExtension: (host: unknown, options: { openUrl?: (url: string) => void }) => {
      mcpOptionsSeen.push(options);
      return actual.createStudioMcpExtension(host, options);
    },
  };
});

await import("../vscode-platform.ts");
const { getBuiltinExtensionEntries } = await import("./index.ts");

function sessionOpenUrl(): (url: string) => void {
  mcpOptionsSeen.length = 0;
  getBuiltinExtensionEntries();
  const openUrl = mcpOptionsSeen.at(-1)?.openUrl;
  if (!openUrl) throw new Error("the main session's MCP extension was given no openUrl");
  return openUrl;
}

describe("the URL opener the main session's MCP extension is given", () => {
  beforeEach(() => {
    opened.length = 0;
    warnings.length = 0;
  });

  it.each(["https://auth.example.com/authorize?client_id=x", "http://localhost:8080/authorize"])(
    "opens %s in the browser",
    (url) => {
      sessionOpenUrl()(url);

      expect(opened).toEqual([url]);
      expect(warnings).toEqual([]);
    },
  );

  it.each([
    "file:///c:/windows/system32/calc.exe",
    "javascript:alert(1)",
    "data:text/html,hello",
    "vscode://publisher.extension/path",
    "command:workbench.action.reloadWindow",
    "ftp://files.example.com/a",
    "not a url",
    "",
  ])("does not open %s, and says so", (url) => {
    sessionOpenUrl()(url);

    expect(opened).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("not http or https");
  });
});
