import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({}),
  createStubTheme: () => ({}),
}));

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
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", async () => {
  const actual = await vi.importActual<typeof import("@earendil-works/pi-coding-agent")>(
    "@earendil-works/pi-coding-agent",
  );
  return {
    ...actual,
    ModelRegistry: {},
    SettingsManager: { create: () => ({}) },
    createAgentSessionServices: async () => ({}),
    createAgentSessionFromServices: vi.fn(async () => ({})),
    getAgentDir: () => "",
    collectEntriesForBranchSummary: () => [],
    generateBranchSummary: async () => ({}),
  };
});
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

const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { ChatPanelProvider } = await import("./chat-panel-provider.ts");
const { BROWSER_ACCESS_FILES_TYPE, filesCardItem } = await import("./core/browser-access-files.ts");
const { buildBranchIndex } = await import("./core/branch-siblings.ts");
const { forkSessionManager } = await import("./core/restricted-history.ts");
const { runWithOrigin } = await import("./core/origin-context.ts");

const ORIGIN = "surface-sidebar";

function makeContext(): any {
  const store = new Map<string, unknown>();
  return {
    workspaceState: {
      get: (key: string, def?: unknown) => (store.has(key) ? store.get(key) : def),
      update: (key: string, val: unknown) => {
        store.set(key, val);
        return Promise.resolve();
      },
    },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeFixture() {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  provider.checkpointManager.pushToolCheckpointMap = vi.fn();
  const prompt = vi.fn().mockResolvedValue(undefined);
  const sessionManager = SessionManager.inMemory("/project");
  const session = {
    sessionId: "session-A",
    sessionName: "session-A",
    model: undefined,
    thinkingLevel: undefined,
    isStreaming: false,
    messages: [],
    prompt,
    subscribe: () => () => {},
    getAvailableThinkingLevels: () => [],
    resourceLoader: {
      getSkills: () => ({ skills: [{ name: "handoff", description: "Hand the work over" }] }),
      getPrompts: () => ({ prompts: [] }),
    },
    extensionRunner: { getRegisteredCommands: () => [] },
    sessionManager,
  };
  const entry = {
    sessionId: "session-A",
    tabId: "tab-session-A",
    session,
    uiCache: createSessionExtUiCache(),
    promptsInFlight: 0,
  };
  provider.sessionTabRegistry.sessionRegistry.set("session-A", entry);
  (provider.sessionTabRegistry as any)._activeSessionId = "session-A";
  provider.surfaces.set(ORIGIN, {
    id: ORIGIN,
    host: { webview: { postMessage: vi.fn() } },
    subscriptions: [],
    initSeen: false,
    kind: "sidebar",
  });
  provider.sidebarSurfaceId = ORIGIN;
  const postEvent = vi.spyOn(provider, "postEvent");
  const events = (kind: string) =>
    postEvent.mock.calls.map((call: any[]) => call[1]).filter((event: any) => event.kind === kind);
  return { provider, prompt, session, entry, sessionManager, postEvent, events };
}

const IMAGE = {
  id: "i1",
  type: "image",
  fileName: "shot.png",
  mimeType: "image/png",
  size: 3,
  content: "AAAA",
  preview: "AAAA",
};
const STORED = {
  id: "z1",
  type: "document",
  fileName: "data.zip",
  mimeType: "application/zip",
  size: 3,
  content: "AAAA",
  storeOnly: true,
};
const UPLOADED =
  "[Uploaded files] saved in this session's scratch directory:\n- /scratch/uploads/data.zip (3 bytes)";

function record(rows: Record<string, unknown>[]) {
  return { version: 1, runStartedAt: 1000, scannedAt: 2000, rows, cuts: [] };
}

const ROW = {
  path: path.join(path.sep, "scratch", "session-A", "out", "report.xlsx"),
  root: path.join(path.sep, "scratch", "session-A"),
  place: "scratch",
  change: "created",
  size: 1234,
  mtimeMs: 1500,
};

function assistant(text: string) {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "fixture",
    provider: "fixture",
    model: "fixture",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 2,
  } as any;
}

function lastHistory(events: (kind: string) => any[]): any {
  return events("history").at(-1);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a send with attachments", () => {
  it("adds nothing by default: the prompt has the text, and the images as images", async () => {
    const f = makeFixture();

    await f.provider.handleSubmitRich({
      kind: "submit_rich",
      text: "look at these",
      attachments: [IMAGE, STORED],
      origin: ORIGIN,
    });

    expect(f.prompt).toHaveBeenCalledExactlyOnceWith("look at these", {
      images: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
    });
  });

  it("puts what the host returns after the text, so a command at the start stays first", async () => {
    const f = makeFixture();
    const receive = vi
      .spyOn(f.provider, "receiveAttachments")
      .mockResolvedValue({ ok: true, append: UPLOADED });

    await f.provider.handleSubmitRich({
      kind: "submit_rich",
      text: "/handoff now",
      attachments: [STORED],
      origin: ORIGIN,
    });

    expect(receive).toHaveBeenCalledExactlyOnceWith(f.session, [STORED], ORIGIN);
    expect(f.prompt).toHaveBeenCalledExactlyOnceWith(
      `/skill:handoff now\n\n${UPLOADED}`,
      undefined,
    );
  });

  it("sends the host's text alone for files sent without a message", async () => {
    const f = makeFixture();
    vi.spyOn(f.provider, "receiveAttachments").mockResolvedValue({ ok: true, append: UPLOADED });

    await f.provider.handleSubmitRich({
      kind: "submit_rich",
      text: "",
      attachments: [STORED],
      origin: ORIGIN,
    });

    expect(f.prompt).toHaveBeenCalledExactlyOnceWith(UPLOADED, undefined);
  });

  it.each([
    ["a prompt of the session is still in flight", { inFlight: 1 }, "notice"],
    ["the command is unknown", { text: "/nosuchcommand go" }, "fault"],
    ["the command is pi-studio's own", { text: "/new" }, "fault"],
    ["the host does not allow the line", { refusedLine: true }, "notice"],
  ])(
    "does not give the host the attachments when %s",
    async (_name, setup: { inFlight?: number; text?: string; refusedLine?: boolean }, answer) => {
      const f = makeFixture();
      const receive = vi.spyOn(f.provider, "receiveAttachments");
      f.entry.promptsInFlight = setup.inFlight ?? 0;
      if (setup.refusedLine) {
        f.provider.sharedHost = {};
        vi.spyOn(f.provider, "submitAllowed").mockReturnValue(false);
      }

      await f.provider.handleSubmitRich({
        kind: "submit_rich",
        text: setup.text ?? "hello",
        attachments: [STORED],
        origin: ORIGIN,
      });

      expect(receive).not.toHaveBeenCalled();
      expect(f.prompt).not.toHaveBeenCalled();
      expect(f.events(answer).length).toBeGreaterThan(0);
    },
  );

  it("refuses the send when the host does, and answers the composer's request so the page can restore it", async () => {
    const f = makeFixture();
    vi.spyOn(f.provider, "receiveAttachments").mockResolvedValue({
      ok: false,
      reason: "Could not save data.zip.",
    });
    f.provider.composerBindings.set(ORIGIN, { sessionId: "session-A", revision: 7 });

    await f.provider.handleCommand({
      kind: "composer_dispatch",
      context: { sessionId: "session-A", bindingRevision: 7, requestId: "7:1:prompt" },
      action: { kind: "submit_rich", text: "hello", attachments: [STORED] },
      origin: ORIGIN,
    });

    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.events("composer_rejected")).toEqual([
      {
        kind: "composer_rejected",
        requestId: "7:1:prompt",
        sessionId: "session-A",
        reason: "Could not save data.zip.",
      },
    ]);
    expect(f.events("snapshot").length).toBeGreaterThan(0);
  });

  it("tells a send that came without the composer why it was refused, as a notice", async () => {
    const f = makeFixture();
    vi.spyOn(f.provider, "receiveAttachments").mockResolvedValue({
      ok: false,
      reason: "Could not save data.zip.",
    });

    await runWithOrigin({ surfaceId: ORIGIN, sessionId: "session-A" }, () =>
      f.provider.handleSubmitRich({
        kind: "submit_rich",
        text: "hello",
        attachments: [STORED],
        origin: ORIGIN,
      }),
    );

    expect(f.prompt).not.toHaveBeenCalled();
    expect(f.events("composer_rejected")).toEqual([]);
    expect(f.events("notice")).toEqual([{ kind: "notice", text: "Could not save data.zip." }]);
  });
});

describe("the wait before a prompt", () => {
  it("does not hold a prompt by default: it starts in the same step", () => {
    const f = makeFixture();

    void f.provider.promptTracked(f.session, "hello");

    expect(f.prompt).toHaveBeenCalledExactlyOnceWith("hello");
  });

  it("holds the prompt until the host's wait ends, counted in flight, and refuses a second send meanwhile", async () => {
    const f = makeFixture();
    let release!: () => void;
    const inFlightAtWait: number[] = [];
    vi.spyOn(f.provider, "beforePrompt").mockImplementation(() => {
      inFlightAtWait.push(f.entry.promptsInFlight);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });

    const first = f.provider.handleSubmit({ kind: "submit", text: "first", origin: ORIGIN });
    await vi.waitFor(() => expect(inFlightAtWait).toEqual([1]));
    expect(f.prompt).not.toHaveBeenCalled();

    await f.provider.handleSubmit({ kind: "submit", text: "second", origin: ORIGIN });
    expect(f.events("notice").map((event: any) => event.text)).toEqual([
      expect.stringContaining("still processing the previous message"),
    ]);
    expect(f.prompt).not.toHaveBeenCalled();

    release();
    await first;
    expect(f.prompt).toHaveBeenCalledExactlyOnceWith("first");
    expect(f.entry.promptsInFlight).toBe(0);
  });
});

describe("the card of the files a run made", () => {
  it("is in the history where its entry is, as a timeline item that is no message", () => {
    const f = makeFixture();
    const sm = f.sessionManager;
    const u1 = sm.appendMessage({ role: "user", content: "make a report", timestamp: 1 });
    const a1 = sm.appendMessage(assistant("done"));
    sm.appendCustomEntry(BROWSER_ACCESS_FILES_TYPE, record([ROW]));
    const u2 = sm.appendMessage({ role: "user", content: "thanks", timestamp: 3 });

    f.provider.pushMessages({ to: "session", sessionId: "session-A" }, "session-A");

    const history = lastHistory(f.events);
    expect(history.entryIds).toEqual([u1, a1, u2]);
    const shown = history.data.map((item: any) => item.customType ?? item.role);
    expect(shown).toEqual(["user", "assistant", BROWSER_ACCESS_FILES_TYPE, "user"]);
    expect(history.data[2]).toMatchObject({
      role: "custom",
      display: true,
      rows: [
        {
          path: ROW.path,
          name: "out/report.xlsx",
          place: "scratch",
          change: "created",
          size: 1234,
        },
      ],
    });
    expect(history.data[2].entryId).toBeUndefined();
  });

  it("is sent at once as the same item the history will show", () => {
    const f = makeFixture();
    const sm = f.sessionManager;
    sm.appendMessage({ role: "user", content: "make a report", timestamp: 1 });
    const card = sm.appendCustomEntry(BROWSER_ACCESS_FILES_TYPE, record([ROW]));
    const other = sm.appendCustomEntry("something-else", { version: 1 });

    f.provider.pushFilesCard("session-A", card);
    f.provider.pushFilesCard("session-A", other);
    f.provider.pushFilesCard("session-gone", card);
    f.provider.pushMessages({ to: "session", sessionId: "session-A" }, "session-A");

    const sent = f.events("files_card");
    expect(sent).toEqual([{ kind: "files_card", item: filesCardItem(sm.getEntry(card)) }]);
    expect(f.postEvent.mock.calls.find((call: any[]) => call[1].kind === "files_card")![0]).toEqual(
      {
        to: "session",
        sessionId: "session-A",
      },
    );
    const fromHistory = lastHistory(f.events).data.find(
      (item: any) => item.customType === BROWSER_ACCESS_FILES_TYPE,
    );
    expect(fromHistory).toEqual(sent[0].item);
  });

  it("changes no branch: a resend of the next message is its sibling, and a switch lands after the branch's card", () => {
    const sm = SessionManager.inMemory("/project");
    sm.appendMessage({ role: "user", content: "make a report", timestamp: 1 });
    const a1 = sm.appendMessage(assistant("done"));
    const c1 = sm.appendCustomEntry(BROWSER_ACCESS_FILES_TYPE, record([ROW]));
    const u2 = sm.appendMessage({ role: "user", content: "again", timestamp: 3 });
    sm.appendMessage(assistant("again done"));
    const c2 = sm.appendCustomEntry(BROWSER_ACCESS_FILES_TYPE, record([ROW]));
    sm.branch(c1);
    const u2b = sm.appendMessage({ role: "user", content: "again, edited", timestamp: 4 });

    const index = buildBranchIndex(sm.getEntries());

    expect(index.effectiveParent(u2)).toBe(a1);
    expect(index.siblings(u2b)).toEqual({ index: 2, total: 2, prevId: u2 });
    expect(index.landingTip(u2)).toBe(c2);
  });

  it("shows in a fork made from a later message", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-files-card-fork-")));
    try {
      const time = "2026-12-01T00:00:00.000Z";
      const lines = [
        { type: "session", version: 3, id: "source", timestamp: time, cwd: dir },
        {
          type: "message",
          id: "u1",
          parentId: null,
          timestamp: time,
          message: { role: "user", content: "make a report", timestamp: 1 },
        },
        { type: "message", id: "a1", parentId: "u1", timestamp: time, message: assistant("done") },
        {
          type: "custom",
          id: "c1",
          parentId: "a1",
          timestamp: time,
          customType: BROWSER_ACCESS_FILES_TYPE,
          data: record([ROW]),
        },
        {
          type: "message",
          id: "u2",
          parentId: "c1",
          timestamp: time,
          message: { role: "user", content: "next", timestamp: 3 },
        },
      ];
      const file = path.join(dir, "2026-12-01T00-00-00-000Z_source.jsonl");
      fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
      const sessionsDir = path.join(dir, "sessions");
      fs.mkdirSync(sessionsDir);
      const { manager } = forkSessionManager({
        file,
        entryId: "u2",
        sessionsDir,
        cwd: dir,
        sourceSessionId: "source",
        sourceKind: "shared",
      });
      const f = makeFixture();
      f.session.sessionManager = manager as any;

      f.provider.pushMessages({ to: "session", sessionId: "session-A" }, "session-A");

      const card = lastHistory(f.events).data.find(
        (item: any) => item.customType === BROWSER_ACCESS_FILES_TYPE,
      );
      expect(card).toMatchObject({ rows: [{ path: ROW.path, name: "out/report.xlsx" }] });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
