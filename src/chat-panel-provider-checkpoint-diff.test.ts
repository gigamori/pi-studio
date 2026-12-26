import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

const vs = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  executeCommand: vi.fn(async (..._args: unknown[]) => undefined as unknown),
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vs.warn,
    showInformationMessage: vs.info,
    showErrorMessage: vs.error,
    showTextDocument: vi.fn(),
    showQuickPick: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: {
    executeCommand: vs.executeCommand,
    getCommands: vi.fn(async () => ["vscode.changes"]),
  },
  workspace: {
    getConfiguration: () => ({
      get: (key: string) => (key === "gitCheckpoint.enabled" ? true : undefined),
    }),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
    get workspaceFolders() {
      return [];
    },
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  env: { remoteName: undefined, openExternal: vi.fn(), clipboard: { writeText: vi.fn() } },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }), from: (parts: object) => parts },
  Position: class {},
  Range: class {},
  ViewColumn: { Active: -1, Beside: 2 },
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

const vscode = await import("vscode");
const { ChatPanelProvider } = await import("./chat-panel-provider.ts");

vi.setConfig({ testTimeout: 30_000 });

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(repoRoot: string): any {
  const provider = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.sessionCwd = repoRoot;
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

function seedSession(provider: any, sessionId: string, cwd: string): void {
  const entry: any = {
    session: {
      sessionId,
      isStreaming: false,
      sessionFile: undefined,
      messages: [],
      sessionManager: { getEntries: () => [], getCwd: () => cwd },
    },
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

function openPage(provider: any, sessionId: string): { id: string; channel: FakeChannel } {
  const before = new Set<string>(provider.surfaces.keys());
  const channel = fakeChannel();
  const tab = provider.sessionTabRegistry.tabs.find((t: any) => t.sessionId === sessionId);
  expect(provider.attachBrowserSurface(channel, tab.tabId)).toBe(true);
  const id = [...provider.surfaces.keys()].find((key) => !before.has(key as string)) as string;
  return { id, channel };
}

function fakeSidebar(provider: any): {
  id: string;
  webview: { postMessage: ReturnType<typeof vi.fn> };
} {
  const id = "sidebar-face";
  const webview = { postMessage: vi.fn() };
  provider.surfaces.set(id, {
    id,
    host: {
      kind: "sidebar",
      webview,
      setTitle: vi.fn(),
      reveal: vi.fn(),
      onDidDispose: () => ({ dispose: () => {} }),
    },
    subscriptions: [],
    initSeen: false,
    kind: "sidebar",
  });
  provider.sidebarSurfaceId = id;
  return { id, webview };
}

const diffViewsOf = (channel: FakeChannel) => channel.sent.filter((m) => m.kind === "diff_view");
const noticesOf = (channel: FakeChannel) =>
  channel.sent.filter((m) => m.kind === "notice").map((m) => m.text);
const shownInVsCode = () =>
  [vs.info, vs.warn, vs.error].reduce((count, fn) => count + fn.mock.calls.length, 0);
const diffEditorsOpened = () =>
  vs.executeCommand.mock.calls.filter(([command]) => command === "vscode.diff");

function checkpoint(id: string, createdAt: number, repo: string): any {
  return {
    id,
    ref: `refs/pi-checkpoints/${id}`,
    stashSha: `sha-${id}`,
    label: id === "cp1" ? "first" : undefined,
    origin: "manual",
    entryId: `entry-${id}`,
    sessionId: "session-B",
    headSha: "head",
    branchName: "main",
    createdAt,
    repoRoot: repo,
  };
}

let base: string;
let repo: string;
let savedEnv: Record<string, string | undefined>;

function git(...args: string[]): void {
  execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
}

function write(name: string, content: string): void {
  const file = path.join(repo, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

beforeAll(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pi-diff-provider-")));
  repo = path.join(base, "repo");
  fs.mkdirSync(repo);
  savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = base;
  process.env.USERPROFILE = base;
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  git("config", "core.autocrlf", "false");
  write("a.txt", "one\n");
  write("kept.txt", "kept\n");
  git("add", "-A");
  git("commit", "-qm", "first");
  git("update-ref", "refs/pi-checkpoints/cp1", "HEAD");
  write("a.txt", "one\ntwo\n");
  git("add", "-A");
  git("commit", "-qm", "second");
  git("update-ref", "refs/pi-checkpoints/cp2", "HEAD");
});

afterAll(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  vs.info.mockClear();
  vs.warn.mockClear();
  vs.error.mockClear();
  vs.executeCommand.mockClear();
  fs.rmSync(path.join(repo, "untracked.txt"), { force: true });
  fs.rmSync(path.join(repo, "huge.txt"), { force: true });
  write("a.txt", "one\ntwo\n");
});

afterEach(() => {
  vi.restoreAllMocks();
});

function setup() {
  const provider = makeProvider(repo);
  seedSession(provider, "session-B", repo);
  provider.checkpointManager.checkpoints = [checkpoint("cp1", 1, repo), checkpoint("cp2", 2, repo)];
  const page = openPage(provider, "session-B");
  const other = openPage(provider, "session-B");
  const sidebar = fakeSidebar(provider);
  return { provider, page, other, sidebar };
}

describe("a checkpoint diff that a page asked for", () => {
  it("is the diff of the file as text for that page alone, and no diff editor opens in VS Code", async () => {
    const { provider, page, other, sidebar } = setup();

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp1",
      path: "a.txt",
      origin: page.id,
    });
    await vi.waitFor(() => expect(diffViewsOf(page.channel)).toHaveLength(1));

    const [view] = diffViewsOf(page.channel);
    expect(view.title).toBe("Checkpoint diff: first → next checkpoint — a.txt");
    expect(view.truncated).toBe(false);
    expect(view.text).toContain("diff --git a/a.txt b/a.txt");
    expect(view.text).toContain("+two\n");
    expect(other.channel.sent).toEqual([]);
    expect(sidebar.webview.postMessage).not.toHaveBeenCalled();
    expect(diffEditorsOpened()).toEqual([]);
    expect(shownInVsCode()).toBe(0);
  });

  it("compares with the working tree when no checkpoint follows, an untracked file included", async () => {
    const { provider, page } = setup();
    write("a.txt", "one\ntwo\nthree\n");
    write("untracked.txt", "fresh\n");

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp2",
      path: "untracked.txt",
      origin: page.id,
    });
    await vi.waitFor(() => expect(diffViewsOf(page.channel)).toHaveLength(1));

    const [view] = diffViewsOf(page.channel);
    expect(view.title).toBe("Checkpoint diff → working tree — untracked.txt");
    expect(view.text).toContain("new file mode");
    expect(view.text).toContain("+fresh\n");
    expect(view.text).not.toContain("a.txt");
    expect(shownInVsCode()).toBe(0);
  });

  it("is cut at 1 MiB, and says so", async () => {
    const { provider, page } = setup();
    write("huge.txt", "line of the huge file\n".repeat(120_000));

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp2",
      path: "huge.txt",
      origin: page.id,
    });
    await vi.waitFor(() => expect(diffViewsOf(page.channel)).toHaveLength(1));

    const [view] = diffViewsOf(page.channel);
    expect(view.truncated).toBe(true);
    expect(Buffer.byteLength(view.text)).toBe(1024 * 1024);
  });

  it("is answered on that page when a file has no change: no VS Code message, no diff", async () => {
    const { provider, page, other } = setup();

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp2",
      path: "kept.txt",
      origin: page.id,
    });
    await vi.waitFor(() => expect(noticesOf(page.channel)).toEqual(["No changes for kept.txt"]));

    expect(diffViewsOf(page.channel)).toEqual([]);
    expect(other.channel.sent).toEqual([]);
    expect(shownInVsCode()).toBe(0);
  });

  it("is answered on that page when the checkpoint is not known", async () => {
    const { provider, page } = setup();

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "nope",
      path: "a.txt",
      origin: page.id,
    });
    await vi.waitFor(() => expect(noticesOf(page.channel)).toEqual(["Checkpoint not found"]));

    expect(shownInVsCode()).toBe(0);
  });

  it("is answered on that page when the checkpoint's ref is gone", async () => {
    const { provider, page } = setup();
    provider.checkpointManager.checkpoints.push(checkpoint("gone", 3, repo));

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "gone",
      path: "a.txt",
      origin: page.id,
    });
    await vi.waitFor(() =>
      expect(noticesOf(page.channel)).toEqual([
        "Checkpoint no longer available in this workspace.",
      ]),
    );

    expect(shownInVsCode()).toBe(0);
  });
});

describe("a checkpoint diff that a face of VS Code asked for", () => {
  it("opens the diff editor and sends no text", async () => {
    const { provider, page, sidebar } = setup();

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp1",
      path: "a.txt",
      origin: sidebar.id,
    });
    await vi.waitFor(() => expect(diffEditorsOpened()).toHaveLength(1));

    expect(diffViewsOf(page.channel)).toEqual([]);
    const posted = sidebar.webview.postMessage.mock.calls.map(([m]) => m.kind);
    expect(posted).not.toContain("diff_view");
  });
});

describe("where the diff editor of a checkpoint diff opens", () => {
  const optionsOfDiff = () => diffEditorsOpened().map((call) => call[4]);
  const editorFace = (provider: any, panelActive: boolean) =>
    provider.surfaces.set("editor-face", { id: "editor-face", kind: "editor", panelActive });

  it("is the active group, keeping the focus, where the chat is only in the sidebar", async () => {
    const { provider, sidebar } = setup();

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp1",
      path: "a.txt",
      origin: sidebar.id,
    });
    await vi.waitFor(() => expect(diffEditorsOpened()).toHaveLength(1));

    expect(optionsOfDiff()).toEqual([{ viewColumn: -1, preserveFocus: true }]);
  });

  it("is beside the chat, keeping the focus, where a chat editor tab is the active editor", async () => {
    const { provider, sidebar } = setup();
    editorFace(provider, true);

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp1",
      path: "a.txt",
      origin: sidebar.id,
    });
    await vi.waitFor(() => expect(diffEditorsOpened()).toHaveLength(1));

    expect(optionsOfDiff()).toEqual([{ viewColumn: 2, preserveFocus: true }]);
  });

  it("is the active group, keeping the focus, where a chat editor tab is open but not the active editor", async () => {
    const { provider, sidebar } = setup();
    editorFace(provider, false);

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp1",
      path: "a.txt",
      origin: sidebar.id,
    });
    await vi.waitFor(() => expect(diffEditorsOpened()).toHaveLength(1));

    expect(optionsOfDiff()).toEqual([{ viewColumn: -1, preserveFocus: true }]);
  });

  it("is what it was, with no options, where the session dashboard is the active editor", async () => {
    const { provider, sidebar } = setup();
    editorFace(provider, true);
    provider.sessionDashboardController.dashboardPanel = { active: true };

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp1",
      path: "a.txt",
      origin: sidebar.id,
    });
    await vi.waitFor(() => expect(diffEditorsOpened()).toHaveLength(1));

    expect(diffEditorsOpened()[0]).toHaveLength(4);
  });

  it("is decided once for all the files of one request, though the first diff editor changes the active editor", async () => {
    const { provider } = setup();
    vi.mocked(vscode.commands.getCommands).mockResolvedValueOnce([]);
    const active = vi.spyOn(provider, "isChatEditorActive");
    active.mockReturnValueOnce(true).mockReturnValue(false);
    const entries = ["x.txt", "y.txt", "z.txt"].map((name) => ({
      path: name,
      status: "M",
      leftUri: { fsPath: `left-${name}` },
      rightUri: { fsPath: `right-${name}` },
    }));

    await provider.checkpointDiffViewer().openMulti(entries, "Checkpoint diff");

    expect(active).toHaveBeenCalledTimes(1);
    expect(optionsOfDiff()).toEqual([
      { viewColumn: 2, preview: false, preserveFocus: true },
      { viewColumn: 2, preview: false, preserveFocus: true },
      { viewColumn: 2, preview: false, preserveFocus: true },
    ]);
  });
});

describe("a checkpoint diff of the working tree that a page asked for, in a repository with a git filter", () => {
  let filterCount = 0;

  function useCleanFilter(): string {
    const marker = path.join(base, `clean-ran-${++filterCount}`).replace(/\\/g, "/");
    git("config", "filter.up.clean", `sh -c 'echo ran >> "$1"; tr a-z A-Z' sh "${marker}"`);
    write(".gitattributes", "*.dat filter=up\n");
    return marker;
  }

  function trackChangedDat(marker: string): void {
    write("f.dat", "one\n");
    git("add", "f.dat");
    fs.rmSync(marker, { force: true });
    write("f.dat", "two\n");
    const earlier = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(repo, "f.dat"), earlier, earlier);
  }

  afterEach(() => {
    try {
      git("config", "--remove-section", "filter.up");
    } catch {}
    try {
      git("rm", "--cached", "-f", "-q", "f.dat");
    } catch {}
    fs.rmSync(path.join(repo, ".gitattributes"), { force: true });
    fs.rmSync(path.join(repo, "f.dat"), { force: true });
  });

  it("runs no clean command of the user's, and gives the diff of a file that has no filter", async () => {
    const marker = useCleanFilter();
    trackChangedDat(marker);
    write("a.txt", "one\ntwo\nthree\n");
    const { provider, page } = setup();

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp2",
      path: "a.txt",
      origin: page.id,
    });
    await vi.waitFor(() => expect(diffViewsOf(page.channel)).toHaveLength(1));

    expect(diffViewsOf(page.channel)[0].text).toContain("+three\n");
    expect(fs.existsSync(marker), "the clean command did not run").toBe(false);
  });

  it("still gives the diff when the filter is required and its clean command fails", async () => {
    const marker = useCleanFilter();
    trackChangedDat(marker);
    git("config", "filter.up.clean", `sh -c 'echo ran >> "$1"; exit 1' sh "${marker}"`);
    git("config", "filter.up.required", "true");
    write("a.txt", "one\ntwo\nthree\n");
    const { provider, page } = setup();

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp2",
      path: "a.txt",
      origin: page.id,
    });
    await vi.waitFor(() => expect(diffViewsOf(page.channel)).toHaveLength(1));

    expect(diffViewsOf(page.channel)[0].text).toContain("+three\n");
    expect(noticesOf(page.channel)).toEqual([]);
    expect(fs.existsSync(marker), "the clean command did not run").toBe(false);
  });

  it("shows no diff of a file that has a filter, and says so, before any clean command runs", async () => {
    const marker = useCleanFilter();
    trackChangedDat(marker);
    const { provider, page } = setup();

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp2",
      path: "f.dat",
      origin: page.id,
    });
    await vi.waitFor(() => expect(noticesOf(page.channel)).toHaveLength(1));

    expect(noticesOf(page.channel)[0]).toContain("f.dat");
    expect(noticesOf(page.channel)[0]).toContain("filter");
    expect(diffViewsOf(page.channel)).toEqual([]);
    expect(fs.existsSync(marker), "the clean command did not run").toBe(false);
  });

  it("says there are no changes, as it did, for a file outside the workspace", async () => {
    const marker = useCleanFilter();
    trackChangedDat(marker);
    const { provider, page } = setup();
    const outside = path.join(base, "outside.txt");

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp2",
      path: outside,
      origin: page.id,
    });
    await vi.waitFor(() => expect(noticesOf(page.channel)).toEqual([`No changes for ${outside}`]));

    expect(diffViewsOf(page.channel)).toEqual([]);
    expect(fs.existsSync(marker), "the clean command did not run").toBe(false);
  });

  it("shows no diff of the whole working tree, which only a crafted message can ask a page for", async () => {
    const marker = useCleanFilter();
    trackChangedDat(marker);
    const { provider, page } = setup();

    await provider.handleCommand({ kind: "checkpoint_show_diff", id: "cp2", origin: page.id });
    await vi.waitFor(() => expect(noticesOf(page.channel)).toHaveLength(1));

    expect(noticesOf(page.channel)[0]).toContain("one file at a time");
    expect(diffViewsOf(page.channel)).toEqual([]);
    expect(fs.existsSync(marker), "the clean command did not run").toBe(false);
  });

  it("still gives the whole diff from one checkpoint to the next, which reads no working tree", async () => {
    const marker = useCleanFilter();
    trackChangedDat(marker);
    const { provider, page } = setup();

    await provider.handleCommand({ kind: "checkpoint_show_diff", id: "cp1", origin: page.id });
    await vi.waitFor(() => expect(diffViewsOf(page.channel)).toHaveLength(1));

    expect(diffViewsOf(page.channel)[0].text).toContain("+two\n");
    expect(fs.existsSync(marker), "the clean command did not run").toBe(false);
  });

  it("still runs the clean command for a face of VS Code, which is not changed", async () => {
    const marker = useCleanFilter();
    trackChangedDat(marker);
    write("a.txt", "one\ntwo\nthree\n");
    const { provider, sidebar } = setup();

    await provider.handleCommand({
      kind: "checkpoint_show_diff",
      id: "cp2",
      path: "a.txt",
      origin: sidebar.id,
    });
    await vi.waitFor(() => expect(diffEditorsOpened()).toHaveLength(1));

    expect(fs.existsSync(marker), "the clean command ran, as it does for git").toBe(true);
  });
});
