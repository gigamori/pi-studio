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
const mcpOptionsSeen = vi.hoisted(() => [] as Array<{ openUrl?: (url: string) => boolean }>);
vi.mock("./mcp-host.ts", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>();
  return {
    ...actual,
    createStudioMcpExtension: (host: unknown, options: { openUrl?: (url: string) => boolean }) => {
      mcpOptionsSeen.push(options);
      return actual.createStudioMcpExtension(host, options);
    },
  };
});

await import("../vscode-platform.ts");
const { getBuiltinExtensionEntries } = await import("./index.ts");
const { runWithOrigin } = await import("../core/origin-context.ts");

function sessionOpenUrl(options: { sharedHost?: boolean } = {}): (url: string) => boolean {
  mcpOptionsSeen.length = 0;
  getBuiltinExtensionEntries(options);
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

const page = { surfaceId: "browser-1", sessionId: "s1", fromBrowser: true };
const vsCode = { surfaceId: "sidebar", sessionId: "s1", fromBrowser: false };
const URL_HERE = "https://auth.example.com/authorize?client_id=x";

describe("the URL opener and the face that started the sign-in", () => {
  beforeEach(() => {
    opened.length = 0;
    warnings.length = 0;
  });

  it("leaves the URL to a browser page that started the work, also after an await", async () => {
    const openUrl = sessionOpenUrl();

    const left = await runWithOrigin(page, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return openUrl(URL_HERE);
    });

    expect(left).toBe(true);
    expect(opened).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it.each([
    ["work with no face behind it", undefined, {}],
    ["a face of VS Code", vsCode, {}],
    ["a browser page of a Restricted access host", page, { sharedHost: true }],
  ])("opens the URL for %s", (_label, origin, options) => {
    const openUrl = sessionOpenUrl(options);

    const left = origin ? runWithOrigin(origin, () => openUrl(URL_HERE)) : openUrl(URL_HERE);

    expect(left).toBe(false);
    expect(opened).toEqual([URL_HERE]);
  });

  const TOO_LONG = `${URL_HERE}&pad=${"a".repeat(8192)}`;

  it("neither opens nor leaves to the page a URL too long for a link, and says so", () => {
    const openUrl = sessionOpenUrl();

    const left = runWithOrigin(page, () => openUrl(TOO_LONG));

    expect(left).toBe(false);
    expect(opened).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("8192");
  });

  it("opens a URL too long for a link from a face of VS Code", () => {
    const openUrl = sessionOpenUrl();

    const left = runWithOrigin(vsCode, () => openUrl(TOO_LONG));

    expect(left).toBe(false);
    expect(opened).toEqual([TOO_LONG]);
    expect(warnings).toEqual([]);
  });

  it("does not leave a URL that is not http or https to the page, and says so", () => {
    const openUrl = sessionOpenUrl();

    const left = runWithOrigin(page, () => openUrl("javascript:alert(1)"));

    expect(left).toBe(false);
    expect(opened).toEqual([]);
    expect(warnings).toHaveLength(1);
  });
});
