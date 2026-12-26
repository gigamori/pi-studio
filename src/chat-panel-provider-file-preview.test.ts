import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

const vs = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  showTextDocument: vi.fn(async (_uri: unknown, _options?: unknown) => {}),
  quickPick: vi.fn(async (_items: unknown, _options?: unknown): Promise<unknown> => undefined),
  setStatus: vi.fn(),
  findFiles: vi.fn(async (_pattern: any, _exclude: unknown, _limit: number): Promise<any[]> => []),
  folders: [] as { name: string; uri: { fsPath: string } }[],
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vs.warn,
    showInformationMessage: vs.info,
    showErrorMessage: vs.error,
    showTextDocument: vs.showTextDocument,
    showQuickPick: vs.quickPick,
    setStatusBarMessage: vs.setStatus,
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({
      get: () => undefined,
    }),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
    get workspaceFolders() {
      return vs.folders;
    },
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
    findFiles: vs.findFiles,
  },
  RelativePattern: class {
    constructor(
      readonly base: unknown,
      readonly pattern: string,
    ) {}
  },
  env: { remoteName: undefined, openExternal: vi.fn(), clipboard: { writeText: vi.fn() } },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  Position: class {
    constructor(
      readonly line: number,
      readonly character: number,
    ) {}
  },
  Range: class {
    constructor(
      readonly start: unknown,
      readonly end: unknown,
    ) {}
  },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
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

function makeProvider(primaryRoot = ""): any {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.sessionCwd = primaryRoot;
  return provider;
}

interface FakeChannel {
  sent: any[];
  send(text: string): void;
  close(code: number, reason: string): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: () => void): void;
}

function fakeChannel(): FakeChannel {
  const channel: FakeChannel = {
    sent: [],
    send: (text) => {
      const frame = JSON.parse(text);
      if (frame.kind !== "pi_browser_title") channel.sent.push(frame);
    },
    close: () => {},
    onMessage: () => {},
    onClose: () => {},
  };
  return channel;
}

function fakeSession(sessionId: string, cwd: string): any {
  return {
    sessionId,
    isStreaming: false,
    sessionFile: undefined,
    messages: [],
    sessionManager: { getEntries: () => [], getCwd: () => cwd },
  };
}

function seedSession(provider: any, sessionId: string, cwd: string): void {
  const entry: any = {
    session: fakeSession(sessionId, cwd),
    tabId: `tab-${sessionId}`,
    sessionId,
    sessionPath: "",
    unsubscribe: () => {},
    uiCache: createSessionExtUiCache(),
    promptsInFlight: 0,
  };
  provider.sessionTabRegistry.registry.set(sessionId, entry);
  provider.sessionTabRegistry.openTabs.push({
    tabId: entry.tabId,
    sessionId,
    sessionPath: "",
    name: sessionId,
  });
}

function activate(provider: any, sessionId: string): void {
  provider.sessionTabRegistry._activeSessionId = sessionId;
}

function openPage(provider: any, sessionId: string): { id: string; channel: FakeChannel } {
  const before = new Set<string>(provider.surfaces.keys());
  const channel = fakeChannel();
  const tab = provider.sessionTabRegistry.tabs.find((t: any) => t.sessionId === sessionId);
  expect(provider.attachBrowserSurface(channel, tab.tabId)).toBe(true);
  const id = [...provider.surfaces.keys()].find((key) => !before.has(key as string)) as string;
  return { id, channel };
}

function fakeSidebar(provider: any): string {
  const id = "sidebar-face";
  provider.surfaces.set(id, {
    id,
    host: {
      kind: "sidebar",
      webview: { postMessage: vi.fn() },
      setTitle: vi.fn(),
      reveal: vi.fn(),
      onDidDispose: () => ({ dispose: () => {} }),
    },
    subscriptions: [],
    initSeen: false,
    kind: "sidebar",
  });
  provider.sidebarSurfaceId = id;
  return id;
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function fakeFindFiles(pattern: any, _exclude: unknown, limit: number): Promise<any[]> {
  const base: string = typeof pattern.base === "string" ? pattern.base : pattern.base.fsPath;
  const tail = String(pattern.pattern).replace(/^\*\*\//, "");
  const hits = walkFiles(base)
    .sort()
    .filter((file) => {
      const relative = path.relative(base, file).split(path.sep).join("/");
      return relative === tail || relative.endsWith(`/${tail}`);
    });
  return Promise.resolve(hits.slice(0, limit).map((fsPath) => ({ fsPath })));
}

const previewsOf = (channel: FakeChannel) => channel.sent.filter((m) => m.kind === "file_preview");
const noticesOf = (channel: FakeChannel) =>
  channel.sent.filter((m) => m.kind === "notice").map((m) => m.text);
const shownInVsCode = () =>
  [vs.info, vs.warn, vs.error].reduce((count, fn) => count + fn.mock.calls.length, 0);

let base: string;
let dirA: string;
let dirB: string;
let boundDir: string;
let primary: string;
let folder: string;
let outside: string;
const links: string[] = [];

function write(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-preview-provider-")));
  dirA = path.join(base, "a");
  dirB = path.join(base, "b");
  boundDir = path.join(base, "bound");
  primary = path.join(base, "primary");
  folder = path.join(base, "folder");
  outside = path.join(base, "outside");
  write(path.join(dirA, "src", "only-a.txt"), "only in the cwd of session A");
  write(path.join(dirB, "src", "only-b.txt"), "line one\nline two\nline three\n");
  write(path.join(dirB, "src", "only-cwd-b.txt"), "only in the cwd of session B");
  write(path.join(boundDir, "src", "only-b.txt"), "the copy of the bound worktree");
  write(path.join(boundDir, "src", "only-bound.txt"), "only in the bound worktree");
  write(path.join(primary, "only-primary.txt"), "only in the primary root");
  write(path.join(folder, "only-folder.txt"), "only in a workspace folder");
  write(path.join(primary, "deep", "nested", "unique-name.txt"), "found only by its name");
  write(path.join(primary, "one", "dup.txt"), "first of two");
  write(path.join(primary, "two", "dup.txt"), "second of two");
  for (let i = 0; i < 51; i++) {
    write(path.join(primary, "pile", String(i).padStart(2, "0"), "pile.txt"), "one of many");
  }
  write(path.join(dirB, "src", "blob.bin"), Buffer.from([0x61, 0x00, 0x62]));
  write(path.join(outside, "secret.txt"), "outside secret");
  fs.mkdirSync(path.join(dirB, "src", "sub"), { recursive: true });
  const link = path.join(dirB, "link-out");
  fs.symlinkSync(outside, link, "junction");
  links.push(link);
});

afterAll(() => {
  for (const link of links) {
    try {
      fs.unlinkSync(link);
    } catch {
      fs.rmdirSync(link);
    }
  }
  fs.rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  vs.info.mockClear();
  vs.warn.mockClear();
  vs.error.mockClear();
  vs.showTextDocument.mockClear();
  vs.quickPick.mockReset();
  vs.setStatus.mockClear();
  vs.findFiles.mockReset();
  vs.findFiles.mockImplementation(fakeFindFiles);
  vs.folders.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a file link that a page opened", () => {
  function pageOfB() {
    const provider = makeProvider(primary);
    seedSession(provider, "session-A", dirA);
    seedSession(provider, "session-B", dirB);
    activate(provider, "session-A");
    const page = openPage(provider, "session-B");
    return { provider, page };
  }

  it("is read-only text for that page, and nothing is opened in VS Code", async () => {
    const { provider, page } = pageOfB();
    const other = openPage(provider, "session-B");

    await provider.handleCommand({ kind: "open_file", path: "src/only-b.txt", origin: page.id });

    expect(previewsOf(page.channel)).toEqual([
      {
        kind: "file_preview",
        path: "src/only-b.txt",
        text: "line one\nline two\nline three\n",
        truncated: false,
      },
    ]);
    expect(other.channel.sent).toEqual([]);
    expect(vs.showTextDocument).not.toHaveBeenCalled();
    expect(shownInVsCode()).toBe(0);
  });

  it("carries the line to scroll to, and drops a line that is no line number", async () => {
    const { provider, page } = pageOfB();

    await provider.handleCommand({
      kind: "open_file",
      path: "src/only-b.txt",
      line: 2,
      col: 5,
      origin: page.id,
    });
    for (const line of [0, -3, 1.5, Number.NaN, "2", null]) {
      await provider.handleCommand({
        kind: "open_file",
        path: "src/only-b.txt",
        line,
        origin: page.id,
      });
    }

    const previews = previewsOf(page.channel);
    expect(previews).toHaveLength(7);
    expect(previews[0]).toMatchObject({ line: 2 });
    for (const preview of previews.slice(1)) expect(preview).not.toHaveProperty("line");
  });

  it("is looked up in the cwd of the session the page shows, not in the active session's or the primary root's", async () => {
    const { provider, page } = pageOfB();
    const pageOfA = openPage(provider, "session-A");

    await provider.handleCommand({ kind: "open_file", path: "src/only-b.txt", origin: page.id });
    await provider.handleCommand({ kind: "open_file", path: "src/only-a.txt", origin: page.id });
    await provider.handleCommand({ kind: "open_file", path: "only-primary.txt", origin: page.id });
    await provider.handleCommand({ kind: "open_file", path: "src/only-a.txt", origin: pageOfA.id });
    await provider.handleCommand({ kind: "open_file", path: "src/only-b.txt", origin: pageOfA.id });

    expect(previewsOf(page.channel).map((m) => m.path)).toEqual(["src/only-b.txt"]);
    expect(noticesOf(page.channel)).toEqual([
      "Cannot preview src/only-a.txt: no such file in the workspace.",
      "Cannot preview only-primary.txt: no such file in the workspace.",
    ]);
    expect(previewsOf(pageOfA.channel).map((m) => m.path)).toEqual(["src/only-a.txt"]);
    expect(noticesOf(pageOfA.channel)).toEqual([
      "Cannot preview src/only-b.txt: no such file in the workspace.",
    ]);
  });

  it("is looked up in the worktree its session is bound to first, then in the cwd of the session", async () => {
    const { provider, page } = pageOfB();
    const pageOfA = openPage(provider, "session-A");
    const spy = vi
      .spyOn(provider, "boundWorktreeRoot")
      .mockImplementation((sessionId: unknown) =>
        sessionId === "session-B" ? boundDir : undefined,
      );

    await provider.handleCommand({ kind: "open_file", path: "src/only-b.txt", origin: page.id });
    await provider.handleCommand({
      kind: "open_file",
      path: "src/only-bound.txt",
      origin: page.id,
    });
    await provider.handleCommand({
      kind: "open_file",
      path: "src/only-cwd-b.txt",
      origin: page.id,
    });
    await provider.handleCommand({
      kind: "open_file",
      path: "src/only-bound.txt",
      origin: pageOfA.id,
    });
    await provider.handleCommand({ kind: "open_file", path: "src/only-a.txt", origin: pageOfA.id });

    expect(previewsOf(page.channel).map((m) => [m.path, m.text])).toEqual([
      ["src/only-b.txt", "the copy of the bound worktree"],
      ["src/only-bound.txt", "only in the bound worktree"],
      ["src/only-cwd-b.txt", "only in the cwd of session B"],
    ]);
    expect(previewsOf(pageOfA.channel).map((m) => m.path)).toEqual(["src/only-a.txt"]);
    expect(noticesOf(pageOfA.channel)).toEqual([
      "Cannot preview src/only-bound.txt: no such file in the workspace.",
    ]);
    expect(spy.mock.calls.map((call) => call[0])).toEqual([
      "session-B",
      "session-B",
      "session-B",
      "session-A",
      "session-A",
    ]);
    expect(vs.showTextDocument).not.toHaveBeenCalled();
    expect(shownInVsCode()).toBe(0);
  });

  it("is also looked up in the folders of the workspace", async () => {
    const { provider, page } = pageOfB();
    vs.folders.push({ name: "folder", uri: { fsPath: folder } });

    await provider.handleCommand({ kind: "open_file", path: "only-folder.txt", origin: page.id });

    expect(previewsOf(page.channel)).toEqual([
      expect.objectContaining({ path: "only-folder.txt", text: "only in a workspace folder" }),
    ]);
  });

  it.each([
    ["a directory", "src/sub", "Cannot preview src/sub: it is a directory."],
    [
      "a missing file",
      "src/none.txt",
      "Cannot preview src/none.txt: no such file in the workspace.",
    ],
    [
      "a path that leaves the root",
      "../outside/secret.txt",
      "Cannot preview ../outside/secret.txt: no such file in the workspace.",
    ],
    [
      "a link that leads out of the root",
      "link-out/secret.txt",
      "Cannot preview link-out/secret.txt: it is outside the workspace.",
    ],
    ["a binary file", "src/blob.bin", "Cannot preview src/blob.bin: it is a binary file."],
  ])("gives only a notice for %s", async (_name, candidate, notice) => {
    const { provider, page } = pageOfB();

    await provider.handleCommand({ kind: "open_file", path: candidate, origin: page.id });
    expect(previewsOf(page.channel)).toEqual([]);
    expect(noticesOf(page.channel)).toEqual([notice]);

    await provider.handleCommand({ kind: "open_file", path: "src/only-b.txt", origin: page.id });
    expect(previewsOf(page.channel)).toHaveLength(1);
    expect(noticesOf(page.channel)).toEqual([notice]);
    expect(vs.showTextDocument).not.toHaveBeenCalled();
    expect(shownInVsCode()).toBe(0);
  });

  describe("that is only a name", () => {
    function pageOfBWithPrimary() {
      const made = pageOfB();
      vs.folders.push({ name: "primary", uri: { fsPath: primary } });
      return made;
    }

    it("is read when one file has it under the roots of the page, and nothing else is said", async () => {
      const { provider, page } = pageOfBWithPrimary();

      await provider.handleCommand({
        kind: "open_file",
        path: "unique-name.txt",
        line: 1,
        origin: page.id,
      });

      expect(page.channel.sent).toEqual([
        {
          kind: "file_preview",
          path: "deep/nested/unique-name.txt",
          text: "found only by its name",
          line: 1,
          truncated: false,
        },
      ]);
      expect(vs.findFiles).toHaveBeenCalledTimes(2);
      const bases = vs.findFiles.mock.calls.map((call) => (call[0] as any).base.fsPath);
      expect(bases).toEqual([dirB, primary]);
      expect(vs.showTextDocument).not.toHaveBeenCalled();
      expect(shownInVsCode()).toBe(0);
    });

    it("is not looked for under a root the page does not have", async () => {
      const { provider, page } = pageOfB();

      await provider.handleCommand({ kind: "open_file", path: "unique-name.txt", origin: page.id });

      expect(previewsOf(page.channel)).toEqual([]);
      expect(noticesOf(page.channel)).toEqual([
        "Cannot preview unique-name.txt: no such file in the workspace.",
      ]);
    });

    it("gives the page the first of several files, then a notice that lists the others", async () => {
      const { provider, page } = pageOfBWithPrimary();
      const other = openPage(provider, "session-B");

      await provider.handleCommand({ kind: "open_file", path: "dup.txt", origin: page.id });

      expect(page.channel.sent).toEqual([
        { kind: "file_preview", path: "one/dup.txt", text: "first of two", truncated: false },
        { kind: "notice", text: "Showing one/dup.txt. Other files with this name: two/dup.txt." },
      ]);
      expect(other.channel.sent).toEqual([]);
      expect(vs.quickPick).not.toHaveBeenCalled();
      expect(vs.showTextDocument).not.toHaveBeenCalled();
      expect(shownInVsCode()).toBe(0);
    });

    it("says there are more when the search was cut off, and lists no more than the first 50", async () => {
      const { provider, page } = pageOfBWithPrimary();

      await provider.handleCommand({ kind: "open_file", path: "pile.txt", origin: page.id });

      expect(previewsOf(page.channel).map((m) => m.path)).toEqual(["pile/00/pile.txt"]);
      const notices = noticesOf(page.channel);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatch(
        /^Showing pile\/00\/pile\.txt\. More than 50 files have this name, so it may not be the one meant\. Other files with this name: pile\/01\/pile\.txt, /,
      );
      expect(notices[0]).toContain("pile/49/pile.txt");
      expect(notices[0]).not.toContain("pile/50/pile.txt");
    });

    it("gives only a notice when the search was cut off and nothing it returned is that file", async () => {
      const { provider, page } = pageOfBWithPrimary();
      vs.findFiles.mockImplementation(async () =>
        Array.from({ length: 51 }, (_, i) => ({
          fsPath: path.join(primary, `x${i}`, "other.txt"),
        })),
      );

      await provider.handleCommand({ kind: "open_file", path: "wanted.txt", origin: page.id });

      expect(previewsOf(page.channel)).toEqual([]);
      expect(noticesOf(page.channel)).toEqual([
        "Cannot preview wanted.txt: too many files have that name.",
      ]);
    });

    it("gives a notice for a name no file has", async () => {
      const { provider, page } = pageOfBWithPrimary();

      await provider.handleCommand({ kind: "open_file", path: "Node.js", origin: page.id });

      expect(page.channel.sent).toEqual([
        { kind: "notice", text: "Cannot preview Node.js: no such file in the workspace." },
      ]);
    });
  });

  it("gives a notice for a path that is not a string, and the page stays usable", async () => {
    const { provider, page } = pageOfB();

    await provider.handleCommand({ kind: "open_file", path: 42, origin: page.id });
    await provider.handleCommand({ kind: "open_file", origin: page.id });
    await provider.handleCommand({ kind: "open_file", path: "src/only-b.txt", origin: page.id });

    expect(noticesOf(page.channel)).toEqual([
      "Cannot preview: the path is not valid.",
      "Cannot preview: the path is not valid.",
    ]);
    expect(page.channel.sent.filter((m) => m.kind === "fault")).toEqual([]);
    expect(previewsOf(page.channel)).toHaveLength(1);
  });
});

describe("a file link that a face of VS Code opened", () => {
  it("is opened in an editor at its line, found from the primary root as it always was", async () => {
    const provider = makeProvider(primary);
    seedSession(provider, "session-B", dirB);
    activate(provider, "session-B");
    const sidebar = fakeSidebar(provider);
    const page = openPage(provider, "session-B");

    await provider.handleCommand({
      kind: "open_file",
      path: "only-primary.txt",
      line: 1,
      col: 3,
      origin: sidebar,
    });

    expect(vs.showTextDocument).toHaveBeenCalledTimes(1);
    const [uri, options] = vs.showTextDocument.mock.calls[0] as [any, any];
    expect(uri).toEqual({ fsPath: path.join(primary, "only-primary.txt") });
    expect(options.selection.start).toMatchObject({ line: 0, character: 2 });
    expect(page.channel.sent).toEqual([]);
    expect(vs.findFiles).not.toHaveBeenCalled();
    expect(vs.setStatus).not.toHaveBeenCalled();
    expect(vs.quickPick).not.toHaveBeenCalled();
    expect(shownInVsCode()).toBe(0);
  });

  describe("that no root has by that path", () => {
    function sidebarOfB() {
      const provider = makeProvider(primary);
      seedSession(provider, "session-B", dirB);
      activate(provider, "session-B");
      const sidebar = fakeSidebar(provider);
      const page = openPage(provider, "session-B");
      return { provider, sidebar, page };
    }
    const infoTexts = () => vs.info.mock.calls.map((call) => call[0]);

    it("says so in VS Code, opens nothing, and tells no page", async () => {
      const { provider, sidebar, page } = sidebarOfB();

      await provider.handleCommand({ kind: "open_file", path: "src/only-b.txt", origin: sidebar });
      await provider.handleCommand({ kind: "open_file", path: "missing.txt", origin: sidebar });

      expect(infoTexts()).toEqual([
        "Cannot open src/only-b.txt: no such file in the workspace.",
        "Cannot open missing.txt: no such file in the workspace.",
      ]);
      expect(vs.showTextDocument).not.toHaveBeenCalled();
      expect(vs.quickPick).not.toHaveBeenCalled();
      expect(vs.setStatus).not.toHaveBeenCalled();
      expect(page.channel.sent).toEqual([]);
    });

    it.each([
      ["a directory", "deep", "Cannot open deep: it is a directory."],
      ["a path that is not a string", 42, "Cannot open: the path is not valid."],
    ])("says so for %s", async (_name, candidate, notice) => {
      const { provider, sidebar } = sidebarOfB();

      await provider.handleCommand({ kind: "open_file", path: candidate, origin: sidebar });

      expect(infoTexts()).toEqual([notice]);
      expect(vs.showTextDocument).not.toHaveBeenCalled();
    });

    it("says so for an absolute path outside every root, and looks for nothing by name", async () => {
      const { provider, sidebar } = sidebarOfB();

      await provider.handleCommand({
        kind: "open_file",
        path: path.join(outside, "secret.txt"),
        origin: sidebar,
      });

      expect(infoTexts()).toHaveLength(1);
      expect(vs.showTextDocument).not.toHaveBeenCalled();
      if (process.platform === "win32") {
        expect(infoTexts()[0]).toMatch(/^Cannot open .+: it is outside the workspace\.$/);
        expect(vs.findFiles).not.toHaveBeenCalled();
      } else {
        expect(infoTexts()[0]).toMatch(/^Cannot open .+: no such file in the workspace\.$/);
        for (const call of vs.findFiles.mock.calls) {
          expect(String((call[0] as any).pattern)).not.toBe("**/secret.txt");
        }
      }
    });
  });

  describe("that is only a name", () => {
    function sidebarOfB() {
      const provider = makeProvider(primary);
      seedSession(provider, "session-B", dirB);
      activate(provider, "session-B");
      return { provider, sidebar: fakeSidebar(provider) };
    }

    it("is opened at its line when one file has it, and the status bar says where it was found", async () => {
      const { provider, sidebar } = sidebarOfB();

      await provider.handleCommand({
        kind: "open_file",
        path: "unique-name.txt",
        line: 2,
        col: 4,
        origin: sidebar,
      });

      expect(vs.showTextDocument).toHaveBeenCalledTimes(1);
      const [uri, options] = vs.showTextDocument.mock.calls[0] as [any, any];
      expect(uri).toEqual({ fsPath: path.join(primary, "deep", "nested", "unique-name.txt") });
      expect(options.selection.start).toMatchObject({ line: 1, character: 3 });
      expect(vs.setStatus).toHaveBeenCalledTimes(1);
      const [status, timeout] = vs.setStatus.mock.calls[0] as [string, number];
      expect(status).toBe("Opened deep/nested/unique-name.txt (matched by name)");
      expect(timeout).toBeGreaterThan(0);
      expect(vs.quickPick).not.toHaveBeenCalled();
      expect(shownInVsCode()).toBe(0);
    });

    it("is searched for under the primary root with the excludes of the workspace, one more than the list holds", async () => {
      const { provider, sidebar } = sidebarOfB();

      await provider.handleCommand({ kind: "open_file", path: "unique-name.txt", origin: sidebar });

      expect(vs.findFiles).toHaveBeenCalledTimes(1);
      const [pattern, exclude, limit] = vs.findFiles.mock.calls[0] as [any, string, number];
      expect(pattern.base).toEqual({ fsPath: primary });
      expect(pattern.pattern).toBe("**/unique-name.txt");
      expect(exclude).toContain("**/node_modules/**");
      expect(limit).toBe(51);
    });

    it("asks which one when several files have it, and opens the one picked at its line", async () => {
      const { provider, sidebar } = sidebarOfB();
      vs.quickPick.mockImplementation(async (items: any) => items[1]);

      await provider.handleCommand({
        kind: "open_file",
        path: "dup.txt",
        line: 3,
        col: 2,
        origin: sidebar,
      });

      expect(vs.quickPick).toHaveBeenCalledTimes(1);
      const [items, options] = vs.quickPick.mock.calls[0] as [any[], any];
      expect(items.map((item) => item.label)).toEqual(["one/dup.txt", "two/dup.txt"]);
      expect(items.map((item) => item.detail)).toEqual([
        path.join(primary, "one", "dup.txt"),
        path.join(primary, "two", "dup.txt"),
      ]);
      expect(options.placeHolder).not.toMatch(/first/);
      expect(vs.showTextDocument).toHaveBeenCalledTimes(1);
      const [uri, shown] = vs.showTextDocument.mock.calls[0] as [any, any];
      expect(uri).toEqual({ fsPath: path.join(primary, "two", "dup.txt") });
      expect(shown.selection.start).toMatchObject({ line: 2, character: 1 });
      expect(shownInVsCode()).toBe(0);
    });

    it("opens nothing, and says nothing, when the choice is dismissed", async () => {
      const { provider, sidebar } = sidebarOfB();
      vs.quickPick.mockImplementation(async () => undefined);

      await provider.handleCommand({ kind: "open_file", path: "dup.txt", origin: sidebar });

      expect(vs.quickPick).toHaveBeenCalledTimes(1);
      expect(vs.showTextDocument).not.toHaveBeenCalled();
      expect(vs.setStatus).not.toHaveBeenCalled();
      expect(shownInVsCode()).toBe(0);
    });

    it("lists the first 50 and says there are more when the search was cut off", async () => {
      const { provider, sidebar } = sidebarOfB();

      await provider.handleCommand({ kind: "open_file", path: "pile.txt", origin: sidebar });

      expect(vs.quickPick).toHaveBeenCalledTimes(1);
      const [items, options] = vs.quickPick.mock.calls[0] as [any[], any];
      expect(items).toHaveLength(50);
      expect(items[0].label).toBe("pile/00/pile.txt");
      expect(options.placeHolder).toMatch(/first 50/);
      expect(vs.showTextDocument).not.toHaveBeenCalled();
    });

    it("says so, with no pick, when the search was cut off and nothing it returned is that file", async () => {
      const { provider, sidebar } = sidebarOfB();
      vs.findFiles.mockImplementation(async () =>
        Array.from({ length: 51 }, (_, i) => ({
          fsPath: path.join(primary, `x${i}`, "other.txt"),
        })),
      );

      await provider.handleCommand({ kind: "open_file", path: "wanted.txt", origin: sidebar });

      expect(vs.info.mock.calls.map((call) => call[0])).toEqual([
        "Cannot open wanted.txt: too many files have that name.",
      ]);
      expect(vs.quickPick).not.toHaveBeenCalled();
      expect(vs.showTextDocument).not.toHaveBeenCalled();
    });
  });
});
