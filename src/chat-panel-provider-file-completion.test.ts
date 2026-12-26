import { beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
const search = vi.hoisted(() => ({ findFiles: vi.fn() }));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: (section?: string) => ({
      get: (key: string) => config.values[section ? `${section}.${key}` : key],
    }),
    workspaceFolders: [{ uri: { fsPath: "/w" } }],
    findFiles: search.findFiles,
    asRelativePath: (uri: { path: string }) => uri.path,
  },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: {},
  SettingsManager: { create: () => ({}) },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: async () => ({}),
  getAgentDir: () => "",
  collectEntriesForBranchSummary: () => [],
  generateBranchSummary: async () => ({}),
}));
vi.mock("@gigamori/pi-subagent", () => ({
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

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(): any {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.postEvent = vi.fn();
  return provider;
}

function uris(paths: string[]) {
  return paths.map((path) => ({ path }));
}

beforeEach(() => {
  config.values = {};
  search.findFiles.mockReset();
});

describe("ChatPanelProvider @-mention file list", () => {
  it("excludes the globs enabled in files.exclude and search.exclude from the scan", async () => {
    config.values["files.exclude"] = { "**/.git": true, "**/hidden": false };
    config.values["search.exclude"] = { "**/dist": true };
    search.findFiles.mockResolvedValue(uris(["src/a.ts"]));
    const provider = makeProvider();

    await provider.sendFileList("", "s1");

    expect(search.findFiles).toHaveBeenCalledWith(
      "**/*",
      "{**/node_modules/**,**/.git,**/dist}",
      5000,
    );
  });

  it("answers the face that asked with ranked files and no truncation flag for a complete scan", async () => {
    search.findFiles.mockResolvedValue(uris(["docs/z.md", "src/chat-panel.ts", "src/other.ts"]));
    const provider = makeProvider();

    await provider.sendFileList("cp", "s1");

    expect(provider.postEvent).toHaveBeenCalledWith(
      { to: "surface", surfaceId: "s1" },
      { kind: "file_results", files: ["src/chat-panel.ts"], truncated: false },
    );
  });

  it("reports a scan that stopped at the limit and keeps that flag when the list is served from cache", async () => {
    const full = uris(Array.from({ length: 5000 }, (_, i) => `f${i}.ts`));
    search.findFiles.mockResolvedValue(full);
    const provider = makeProvider();

    await provider.sendFileList("f1", "s1");
    await provider.sendFileList("f2", "s1");

    expect(search.findFiles).toHaveBeenCalledTimes(1);
    for (const call of provider.postEvent.mock.calls) {
      expect(call[1]).toMatchObject({ kind: "file_results", truncated: true });
    }
  });

  it("answers with an empty list when the scan fails", async () => {
    search.findFiles.mockRejectedValue(new Error("boom"));
    const provider = makeProvider();

    await provider.sendFileList("a", "s1");

    expect(provider.postEvent).toHaveBeenCalledWith(
      { to: "surface", surfaceId: "s1" },
      { kind: "file_results", files: [] },
    );
  });
});

describe("ChatPanelProvider @-mention folders", () => {
  const posted = (provider: any) => provider.postEvent.mock.calls.at(-1)![1];

  it("offers the parent folders of the scanned files next to the files", async () => {
    search.findFiles.mockResolvedValue(uris(["src/webview/b.ts", "src/a.ts", "z.ts"]));
    const provider = makeProvider();

    await provider.sendFileList("", "s1");

    expect(posted(provider).files).toEqual(
      expect.arrayContaining(["src/", "src/webview/", "src/a.ts", "src/webview/b.ts", "z.ts"]),
    );
    expect(posted(provider).files).toHaveLength(5);
  });

  it("finds a folder by its name", async () => {
    search.findFiles.mockResolvedValue(uris(["docs/z.md", "src/webview/b.ts"]));
    const provider = makeProvider();

    await provider.sendFileList("webv", "s1");

    expect(posted(provider).files[0]).toBe("src/webview/");
  });

  it("searches inside the folder when the query names one", async () => {
    search.findFiles.mockResolvedValue(
      uris(["src/a.ts", "src/webview/b.ts", "scripts/rc/a.ts", "a.ts"]),
    );
    const provider = makeProvider();

    await provider.sendFileList("src/", "s1");

    expect(posted(provider).files).toEqual(["src/a.ts", "src/webview/", "src/webview/b.ts"]);
  });

  it("serves the folders from the cache too", async () => {
    search.findFiles.mockResolvedValue(uris(["src/a.ts", "src/b/c.ts"]));
    const provider = makeProvider();

    await provider.sendFileList("", "s1");
    await provider.sendFileList("src/", "s1");

    expect(search.findFiles).toHaveBeenCalledTimes(1);
    expect(posted(provider).files).toEqual(["src/b/", "src/a.ts", "src/b/c.ts"]);
  });

  it("decides truncation by the number of files scanned, not by the folders added", async () => {
    search.findFiles.mockResolvedValue(uris(Array.from({ length: 4999 }, (_, i) => `d${i}/f.ts`)));
    const provider = makeProvider();

    await provider.sendFileList("", "s1");

    expect(posted(provider)).toMatchObject({ kind: "file_results", truncated: false });
    expect(posted(provider).files.some((f: string) => f.endsWith("/"))).toBe(true);
  });
});
