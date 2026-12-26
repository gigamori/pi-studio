import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showSaveDialog: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  workspace: { workspaceFolders: undefined },
  commands: { executeCommand: vi.fn() },
  env: { openExternal: vi.fn() },
  Uri: { joinPath: vi.fn(), file: vi.fn() },
  ViewColumn: { One: 1 },
  ProgressLocation: { Notification: 15 },
}));

const sessionManagerMock = {
  list: vi.fn(),
  listAll: vi.fn(),
  open: vi.fn(),
};
vi.mock("@earendil-works/pi-coding-agent", () => ({
  SessionManager: sessionManagerMock,
}));

const unlinkMock = vi.fn();
const writeFileMock = vi.fn();
const accessMock = vi.fn(async (_path: string) => {});
vi.mock("node:fs", () => ({
  promises: { unlink: unlinkMock, writeFile: writeFileMock, access: accessMock },
}));

const vscode = await import("vscode");
const { SessionDashboardController } = await import("./session-dashboard-controller.ts");
import type { SessionDashboardHost } from "./session-dashboard-controller.ts";
import type { CheckpointManager } from "./checkpoint-manager.ts";

function makeHost(
  overrides: Partial<Record<keyof SessionDashboardHost | "isSessionBusy", unknown>> = {},
) {
  const posted: any[] = [];
  const host = {
    postEvent: (_t: any, e: any) => posted.push(e),
    activeEntry: undefined,
    sessionRegistry: new Map(),
    workspaceState: { get: () => undefined, update: async () => {}, keys: () => [] },
    pushState: vi.fn(),
    pushMessages: vi.fn(),
    pushTabs: vi.fn(),
    extensionUri: { fsPath: "/ext" },
    sessionCwd: "/repoA",
    getConfiguredSessionDir: () => undefined,
    hasSessionServices: true,
    activeSession: undefined,
    isSessionBusy: (session?: { isStreaming: boolean }) => !!session?.isStreaming,
    activeSessionId: undefined,
    openTabs: [] as any[],
    saveTabs: vi.fn(async () => {}),
    findOpenTabByPath: vi.fn(() => undefined),
    handleTabSwitch: vi.fn(async () => {}),
    openSessionFromPath: vi.fn(async () => undefined),
    confirmResume: vi.fn(async () => true),
    resumeStartEvent: vi.fn(() => ({ type: "session_start", reason: "resume" })),
    activateSession: vi.fn(),
    addCurrentSessionToTabs: vi.fn(),
    teardownTab: vi.fn(async () => {}),
    renameTabFromUser: vi.fn(),
    flattenTreeToDTO: vi.fn(() => []),
    summarizeBranch: vi.fn(async () => ({ status: "summarized" })),
    forkActiveSession: vi.fn(async () => undefined),
    abortSummarize: vi.fn(),
    ...overrides,
  };
  return { host: host as unknown as SessionDashboardHost, posted };
}

function makeCheckpointManager(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    getCheckpoints: vi.fn(() => []),
    pruneCheckpointsForSession: vi.fn(),
    showCheckpointDiff: vi.fn(async () => {}),
    ...overrides,
  } as unknown as CheckpointManager;
}

function fakePanel(posted: any[]) {
  return {
    webview: { postMessage: (m: any) => posted.push(m) },
    reveal: vi.fn(),
    onDidDispose: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getDashboardSessions", () => {
  it("shapes DTOs: checkpoint count per session, 200-char firstMessage, ISO dates", async () => {
    const { host } = makeHost();
    const cm = makeCheckpointManager({
      getCheckpoints: vi.fn(() => [{ sessionId: "s1" }, { sessionId: "s1" }, { sessionId: "s2" }]),
    });
    (sessionManagerMock.list as any).mockResolvedValue([
      {
        id: "s1",
        path: "/p/s1.jsonl",
        name: "one",
        cwd: "/repoA",
        created: new Date("2026-01-01T00:00:00.000Z"),
        modified: new Date("2026-01-02T00:00:00.000Z"),
        messageCount: 5,
        firstMessage: "x".repeat(500),
        parentSessionPath: undefined,
      },
    ]);
    const controller = new SessionDashboardController(host, cm);

    const dtos = await (controller as any).getDashboardSessions("workspace");

    expect(sessionManagerMock.list).toHaveBeenCalledWith("/repoA");
    expect(dtos).toHaveLength(1);
    expect(dtos[0].checkpointCount).toBe(2);
    expect(dtos[0].firstMessage).toHaveLength(200);
    expect(dtos[0].created).toBe("2026-01-01T00:00:00.000Z");
    expect(dtos[0].modified).toBe("2026-01-02T00:00:00.000Z");
  });

  it("uses listAll for the 'all' scope", async () => {
    const { host } = makeHost();
    (sessionManagerMock.listAll as any).mockResolvedValue([]);
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    await (controller as any).getDashboardSessions("all");
    expect(sessionManagerMock.listAll).toHaveBeenCalled();
    expect(sessionManagerMock.list).not.toHaveBeenCalled();
  });

  it("reads the configured session dir as well in the workspace scope", async () => {
    const configured = join(tmpdir(), "configured-sessions");
    const { host } = makeHost({ getConfiguredSessionDir: () => configured });
    (sessionManagerMock.list as any).mockResolvedValue([]);
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    await (controller as any).getDashboardSessions("workspace");
    expect(sessionManagerMock.list).toHaveBeenCalledWith("/repoA", configured);
    expect(sessionManagerMock.list).toHaveBeenCalledWith("/repoA");
  });

  it("reads the configured session dir for every cwd in the 'all' scope", async () => {
    const configured = join(tmpdir(), "configured-sessions");
    const { host } = makeHost({ getConfiguredSessionDir: () => configured });
    (sessionManagerMock.listAll as any).mockResolvedValue([]);
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    await (controller as any).getDashboardSessions("all");
    expect(sessionManagerMock.listAll).toHaveBeenCalledWith(configured);
    expect(sessionManagerMock.listAll).toHaveBeenCalledWith();
  });
});

describe("getDashboardSessions: the state of a session", () => {
  const row = (id: string) => ({
    id,
    path: `/p/${id}.jsonl`,
    name: id,
    cwd: "/repoA",
    created: new Date("2026-01-01T00:00:00.000Z"),
    modified: new Date("2026-01-02T00:00:00.000Z"),
    messageCount: 1,
    firstMessage: "hello",
    parentSessionPath: undefined,
  });

  async function entriesWith(
    loaded: Record<string, string | undefined>,
    listed: string[],
  ): Promise<Record<string, any>> {
    const { host } = makeHost({
      sessionRegistry: new Map(Object.keys(loaded).map((id) => [id, {}])),
      sessionStatus: (id: string) => loaded[id],
    });
    (sessionManagerMock.list as any).mockResolvedValue(listed.map(row));
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    const dtos = await (controller as any).getDashboardSessions("workspace");
    return Object.fromEntries(dtos.map((d: any) => [d.id, d]));
  }

  it.each(["question", "running", "waiting", "error"] as const)(
    "puts the %s status on the entry of a session loaded in this window",
    async (status) => {
      const entries = await entriesWith({ s1: status }, ["s1"]);

      expect(entries.s1.status).toBe(status);
    },
  );

  it("puts no status field on a loaded session that has none", async () => {
    const entries = await entriesWith({ s1: undefined }, ["s1"]);

    expect(entries.s1).not.toHaveProperty("status");
  });

  it("puts no status on a session that is only a file on disk, even when the host has a status for its id", async () => {
    const { host } = makeHost({
      sessionRegistry: new Map([["s-loaded", {}]]),
      sessionStatus: () => "running",
    });
    (sessionManagerMock.list as any).mockResolvedValue([row("s-loaded"), row("s-disk")]);
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    const dtos = await (controller as any).getDashboardSessions("workspace");

    const byId = Object.fromEntries(dtos.map((d: any) => [d.id, d]));
    expect(byId["s-loaded"].status).toBe("running");
    expect(byId["s-disk"]).not.toHaveProperty("status");
  });

  it("asks the host for the status of the loaded sessions only", async () => {
    const sessionStatus = vi.fn(() => "running");
    const { host } = makeHost({
      sessionRegistry: new Map([["s-loaded", {}]]),
      sessionStatus,
    });
    (sessionManagerMock.list as any).mockResolvedValue([row("s-loaded"), row("s-disk")]);
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await (controller as any).getDashboardSessions("workspace");

    expect(sessionStatus.mock.calls).toEqual([["s-loaded"]]);
  });
});

describe("handleDashboardMessage dispatch", () => {
  const cases: Array<[any, string, unknown[]]> = [
    [{ action: "resume", sessionPath: "p" }, "resume", ["p"]],
    [{ action: "expand", sessionPath: "p" }, "expandSessionTree", ["p"]],
    [{ action: "refresh" }, "refreshDashboard", ["workspace"]],
    [{ action: "set_scope", scope: "all" }, "refreshDashboard", ["all"]],
    [{ action: "rename", sessionPath: "p", newName: "n" }, "dashboardRename", ["p", "n"]],
    [{ action: "export", sessionPath: "p" }, "dashboardExport", ["p"]],
    [{ action: "delete", sessionPaths: ["p"] }, "dashboardDelete", [["p"]]],
    [{ action: "fork", sessionPath: "p", entryId: "e" }, "dashboardFork", ["p", "e"]],
    [{ action: "diff", checkpointIds: ["c"] }, "dashboardDiff", [["c"]]],
    [
      { action: "label", sessionPath: "p", entryId: "e", label: "l" },
      "dashboardLabel",
      ["p", "e", "l"],
    ],
    [
      { action: "summarize", sessionPath: "p", leafId: "leaf" },
      "dashboardSummarize",
      ["p", "leaf"],
    ],
  ];

  it("routes all 11 actions to the matching handler", async () => {
    for (const [msg, method, args] of cases) {
      const { host } = makeHost();
      const controller = new SessionDashboardController(host, makeCheckpointManager());
      const spy = vi.spyOn(controller as any, method).mockResolvedValue(undefined);
      await (controller as any).handleDashboardMessage(msg);
      expect(spy, `action ${msg.action} → ${method}`).toHaveBeenCalledWith(...args);
    }
  });
});

describe("dashboardDelete ordering contract", () => {
  it("streaming guard → confirm → teardownTab → prune → unlink → session_deleted", async () => {
    const order: string[] = [];
    const { host, posted } = makeHost({
      findOpenTabByPath: vi.fn(() => ({ sessionId: "s1", sessionPath: "/p/s1.jsonl" })),
      sessionRegistry: new Map([["s1", { session: { isStreaming: false } }]]) as any,
      teardownTab: vi.fn(async () => {
        order.push("teardown");
      }),
    });
    const cm = makeCheckpointManager({
      getCheckpoints: vi.fn(() => []),
      pruneCheckpointsForSession: vi.fn(() => order.push("prune")),
    });
    unlinkMock.mockImplementation(async () => {
      order.push("unlink");
    });
    (vscode.window.showWarningMessage as any).mockResolvedValue("Delete");
    const controller = new SessionDashboardController(host, cm);
    (controller as any).dashboardPanel = fakePanel(posted);

    await (controller as any).dashboardDelete(["/p/s1.jsonl"]);

    expect(order).toEqual(["teardown", "prune", "unlink"]);
    expect(posted.at(-1)).toEqual({ kind: "session_deleted", sessionPath: "/p/s1.jsonl" });
  });

  it("streaming target is refused (no teardown, no delete)", async () => {
    const { host } = makeHost({
      findOpenTabByPath: vi.fn(() => ({ sessionId: "s1", sessionPath: "/p/s1.jsonl" })),
      sessionRegistry: new Map([["s1", { session: { isStreaming: true } }]]) as any,
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    await (controller as any).dashboardDelete(["/p/s1.jsonl"]);
    expect(host.teardownTab).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect((vscode.window.showWarningMessage as any).mock.calls[0][1]).toBeUndefined();
  });

  it("ENOENT on unlink is silent, session_deleted still fires", async () => {
    const posted: any[] = [];
    const { host } = makeHost({ findOpenTabByPath: vi.fn(() => undefined) });
    unlinkMock.mockRejectedValue({ code: "ENOENT" });
    (vscode.window.showWarningMessage as any).mockResolvedValue("Delete");
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    (controller as any).dashboardPanel = fakePanel(posted);

    await (controller as any).dashboardDelete(["/p/gone.jsonl"]);

    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(posted.at(-1)).toEqual({ kind: "session_deleted", sessionPath: "/p/gone.jsonl" });
  });

  it("multi-select: deletes each path in order, posting session_deleted per path", async () => {
    const posted: any[] = [];
    const teardownCalls: string[] = [];
    const { host } = makeHost({
      findOpenTabByPath: vi.fn(() => undefined),
      teardownTab: vi.fn(async (id: string) => {
        teardownCalls.push(id);
      }),
    });
    unlinkMock.mockResolvedValue(undefined);
    (vscode.window.showWarningMessage as any).mockResolvedValue("Delete");
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    (controller as any).dashboardPanel = fakePanel(posted);

    await (controller as any).dashboardDelete(["/p/a.jsonl", "/p/b.jsonl"]);

    expect(unlinkMock).toHaveBeenCalledTimes(2);
    expect(posted).toEqual([
      { kind: "session_deleted", sessionPath: "/p/a.jsonl" },
      { kind: "session_deleted", sessionPath: "/p/b.jsonl" },
    ]);
  });

  it("mixed selection: streaming sessions are excluded, the rest are deleted", async () => {
    const posted: any[] = [];
    const { host } = makeHost({
      findOpenTabByPath: vi.fn((p: string) =>
        p === "/p/streaming.jsonl" ? { sessionId: "s1", sessionPath: p } : undefined,
      ),
      sessionRegistry: new Map([["s1", { session: { isStreaming: true } }]]) as any,
    });
    unlinkMock.mockResolvedValue(undefined);
    (vscode.window.showWarningMessage as any).mockResolvedValue("Delete");
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    (controller as any).dashboardPanel = fakePanel(posted);

    await (controller as any).dashboardDelete(["/p/streaming.jsonl", "/p/ok.jsonl"]);

    expect(host.teardownTab).not.toHaveBeenCalled();
    expect(unlinkMock).toHaveBeenCalledTimes(1);
    expect(posted).toEqual([{ kind: "session_deleted", sessionPath: "/p/ok.jsonl" }]);
  });
});

describe("dashboardSummarize switchless contract", () => {
  beforeEach(() => {
    (vscode.window.withProgress as any).mockImplementation(async (_opts: unknown, cb: any) =>
      cb({ report() {} }, { onCancellationRequested() {} }),
    );
  });

  it("open tab: reuses the live SessionManager, never swaps the active session", async () => {
    const liveSm = { id: "live" };
    const { host } = makeHost({
      findOpenTabByPath: vi.fn(() => ({ sessionId: "s1", sessionPath: "/p/target.jsonl" })),
      sessionRegistry: new Map([["s1", { session: { sessionManager: liveSm } }]]) as any,
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    const expandSpy = vi.spyOn(controller as any, "expandSessionTree").mockResolvedValue(undefined);

    await (controller as any).dashboardSummarize("/p/target.jsonl", "leaf");

    expect(host.summarizeBranch).toHaveBeenCalledWith(liveSm, "leaf");
    expect(sessionManagerMock.open).not.toHaveBeenCalled();
    expect(host.activateSession).not.toHaveBeenCalled();
    expect(expandSpy).toHaveBeenCalledWith("/p/target.jsonl");
  });

  it("not open: opens a standalone SessionManager for the file", async () => {
    const standaloneSm = { id: "standalone" };
    (sessionManagerMock.open as any).mockReturnValue(standaloneSm);
    const { host } = makeHost({ findOpenTabByPath: vi.fn(() => undefined) });
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    vi.spyOn(controller as any, "expandSessionTree").mockResolvedValue(undefined);

    await (controller as any).dashboardSummarize("/p/target.jsonl", "leaf");

    expect(sessionManagerMock.open).toHaveBeenCalledWith("/p/target.jsonl", undefined, "/repoA");
    expect(host.summarizeBranch).toHaveBeenCalledWith(standaloneSm, "leaf");
    expect(host.activateSession).not.toHaveBeenCalled();
  });

  it("summarizeBranch throw: surfaced as a warning, tree still refreshed", async () => {
    (sessionManagerMock.open as any).mockReturnValue({ id: "standalone" });
    const { host } = makeHost({
      findOpenTabByPath: vi.fn(() => undefined),
      summarizeBranch: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    const expandSpy = vi.spyOn(controller as any, "expandSessionTree").mockResolvedValue(undefined);

    await (controller as any).dashboardSummarize("/p/target.jsonl", "leaf");

    expect(vscode.window.showWarningMessage).toHaveBeenCalled();
    expect(expandSpy).toHaveBeenCalledWith("/p/target.jsonl");
  });

  it("SessionManager.open throw: warns, does not summarize, tree still refreshed (F1)", async () => {
    (sessionManagerMock.open as any).mockImplementation(() => {
      throw new Error("ENOENT: session file gone");
    });
    const { host } = makeHost({ findOpenTabByPath: vi.fn(() => undefined) });
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    const expandSpy = vi.spyOn(controller as any, "expandSessionTree").mockResolvedValue(undefined);

    await (controller as any).dashboardSummarize("/p/gone.jsonl", "leaf");

    expect(vscode.window.showWarningMessage).toHaveBeenCalled();
    expect(host.summarizeBranch).not.toHaveBeenCalled();
    expect(expandSpy).toHaveBeenCalledWith("/p/gone.jsonl");
  });

  it("streaming target: refused, does not summarize, tree still refreshed (F2)", async () => {
    const { host } = makeHost({
      findOpenTabByPath: vi.fn(() => ({ sessionId: "s1", sessionPath: "/p/target.jsonl" })),
      sessionRegistry: new Map([
        ["s1", { session: { isStreaming: true, sessionManager: { id: "live" } } }],
      ]) as any,
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    const expandSpy = vi.spyOn(controller as any, "expandSessionTree").mockResolvedValue(undefined);

    await (controller as any).dashboardSummarize("/p/target.jsonl", "leaf");

    expect(vscode.window.showWarningMessage).toHaveBeenCalled();
    expect(host.summarizeBranch).not.toHaveBeenCalled();
    expect(sessionManagerMock.open).not.toHaveBeenCalled();
    expect(expandSpy).toHaveBeenCalledWith("/p/target.jsonl");
  });
});

describe("show() message handler catch (D-a)", () => {
  it("catches a handleDashboardMessage rejection instead of letting it become an unhandled rejection", async () => {
    let messageHandler: ((msg: unknown) => void) | undefined;
    const fakeWebview = {
      html: "",
      postMessage: vi.fn(),
      asWebviewUri: vi.fn(() => "uri"),
      cspSource: "vscode-resource:",
      onDidReceiveMessage: vi.fn((cb: (msg: unknown) => void) => {
        messageHandler = cb;
      }),
    };
    const fakePanel = {
      webview: fakeWebview,
      reveal: vi.fn(),
      onDidDispose: vi.fn(),
    };
    (vscode.window.createWebviewPanel as any).mockReturnValue(fakePanel);
    (sessionManagerMock.list as any).mockResolvedValue([]);
    const { host } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    vi.spyOn(controller as any, "handleDashboardMessage").mockRejectedValue(new Error("boom"));

    await controller.show();
    expect(messageHandler).toBeTypeOf("function");

    expect(() => messageHandler!({ action: "refresh" })).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("Dashboard action failed"),
    );
  });
});

describe("show() tab icon", () => {
  it("sets the Pi logo as the dashboard panel's tab icon", async () => {
    const joinPath = vscode.Uri.joinPath as any;
    joinPath.mockImplementation((base: any, ...segs: string[]) => ({
      fsPath: `${base.fsPath}/${segs.join("/")}`,
    }));
    try {
      const fakePanel: any = {
        webview: {
          html: "",
          postMessage: vi.fn(),
          asWebviewUri: vi.fn(() => "uri"),
          cspSource: "vscode-resource:",
          onDidReceiveMessage: vi.fn(),
        },
        reveal: vi.fn(),
        onDidDispose: vi.fn(),
      };
      (vscode.window.createWebviewPanel as any).mockReturnValue(fakePanel);
      (sessionManagerMock.list as any).mockResolvedValue([]);
      const { host } = makeHost();
      const controller = new SessionDashboardController(host, makeCheckpointManager());

      await controller.show();

      expect(fakePanel.iconPath).toEqual({
        light: { fsPath: "/ext/assets/logo-light.svg" },
        dark: { fsPath: "/ext/assets/logo.svg" },
      });
    } finally {
      joinPath.mockReset();
    }
  });
});

describe("notifySessionStatus seam", () => {
  it.each(["question", "running", "waiting", "error"] as const)(
    "posts session_status with %s to an open dashboard panel",
    (status) => {
      const posted: any[] = [];
      const { host } = makeHost();
      const controller = new SessionDashboardController(host, makeCheckpointManager());
      (controller as any).dashboardPanel = fakePanel(posted);

      controller.notifySessionStatus("s1", status);

      expect(posted).toEqual([{ kind: "session_status", sessionId: "s1", status }]);
    },
  );

  it("posts session_status without a status field when the session has none any more", () => {
    const posted: any[] = [];
    const { host } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    (controller as any).dashboardPanel = fakePanel(posted);

    controller.notifySessionStatus("s1", undefined);

    expect(posted).toEqual([{ kind: "session_status", sessionId: "s1" }]);
    expect(posted[0]).not.toHaveProperty("status");
  });

  it("is a no-op when the dashboard panel is closed", () => {
    const { host } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    expect(() => controller.notifySessionStatus("s1", "running")).not.toThrow();
  });

  it("does not call refreshDashboard, so the list is not read again", () => {
    const posted: any[] = [];
    const { host } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    (controller as any).dashboardPanel = fakePanel(posted);
    const refresh = vi.spyOn(controller as any, "refreshDashboard").mockResolvedValue(undefined);

    controller.notifySessionStatus("s1", "running");

    expect(refresh).not.toHaveBeenCalled();
    expect(sessionManagerMock.list).not.toHaveBeenCalled();
  });
});

describe("notifySessionRenamed seam", () => {
  it("posts session_renamed to an open dashboard panel", () => {
    const posted: any[] = [];
    const { host } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    (controller as any).dashboardPanel = fakePanel(posted);

    controller.notifySessionRenamed("/p/s1.jsonl", "New");

    expect(posted).toEqual([
      { kind: "session_renamed", sessionPath: "/p/s1.jsonl", newName: "New" },
    ]);
  });

  it("is a no-op when the dashboard panel is closed", () => {
    const { host } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    expect(() => controller.notifySessionRenamed("/p/s1.jsonl", "New")).not.toThrow();
  });

  it("dashboardRename: open tab routes to host.renameTabFromUser, does not touch SessionManager.open (live-session priority)", async () => {
    const renameTabFromUser = vi.fn();
    const { host } = makeHost({
      findOpenTabByPath: vi.fn(() => ({ sessionId: "s1", sessionPath: "/p/s1.jsonl" })),
      renameTabFromUser,
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await (controller as any).dashboardRename("/p/s1.jsonl", "New");

    expect(renameTabFromUser).toHaveBeenCalledWith("s1", "New");
    expect(sessionManagerMock.open).not.toHaveBeenCalled();
  });

  it("dashboardRename persists via SessionManager.open + appendSessionInfo and notifies (seam regression)", async () => {
    const posted: any[] = [];
    const appendSessionInfo = vi.fn();
    (sessionManagerMock.open as any).mockReturnValue({ appendSessionInfo });
    const { host } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    (controller as any).dashboardPanel = fakePanel(posted);

    await (controller as any).dashboardRename("/p/s1.jsonl", "New");

    expect(sessionManagerMock.open).toHaveBeenCalledWith("/p/s1.jsonl", undefined, "/repoA");
    expect(appendSessionInfo).toHaveBeenCalledWith("New");
    expect(posted.at(-1)).toEqual({
      kind: "session_renamed",
      sessionPath: "/p/s1.jsonl",
      newName: "New",
    });
  });
});

describe("dashboardExport content rendering", () => {
  it("bashExecution message renders as `$ <command>` + output instead of throwing (content-undefined TypeError regression)", async () => {
    (sessionManagerMock.open as any).mockReturnValue({
      getEntries: () => [],
      getBranch: () => [
        {
          type: "message",
          message: { role: "bashExecution", command: "ls", output: "a\nb" },
        },
      ],
    });
    (vscode.window.showSaveDialog as any).mockResolvedValue({ fsPath: "/out/export.html" });
    const { host } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await (controller as any).dashboardExport("/p/s1.jsonl");

    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(writeFileMock).toHaveBeenCalledTimes(1);
    const html = writeFileMock.mock.calls[0]?.[1] as string;
    expect(html).toContain("$ ls");
    expect(html).toContain("a\nb");
  });
});

describe("dashboardFork open-tab guard", () => {
  it("open tab: activates the live registry session, does not call openSessionFromPath (orphan AgentSession guard)", async () => {
    const liveSession = { id: "live-session" };
    const { host } = makeHost({
      findOpenTabByPath: vi.fn(() => ({ sessionId: "s1", sessionPath: "/p/s1.jsonl" })),
      sessionRegistry: new Map([["s1", { session: liveSession }]]) as any,
      forkActiveSession: vi.fn(async () => ({ id: "forked" })),
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await (controller as any).dashboardFork("/p/s1.jsonl", "e");

    expect(host.activateSession).toHaveBeenCalledWith(liveSession);
    expect(host.openSessionFromPath).not.toHaveBeenCalled();
    expect(host.forkActiveSession).toHaveBeenCalledWith("e");
  });
});

describe("dashboardLabel addressing", () => {
  it("addresses the session it just mutated, and that session is the active one", async () => {
    const addressed: any[] = [];
    const appendLabelChange = vi.fn();
    const { host } = makeHost({
      postEvent: (target: any, event: any) => addressed.push([target, event]),
      openTabs: [{ sessionId: "s-active", sessionPath: "/p/active.jsonl" }] as any,
      activeSessionId: "s-active",
      activeSession: { sessionManager: { appendLabelChange } } as any,
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await (controller as any).dashboardLabel("/p/active.jsonl", "e1", "renamed");

    expect(appendLabelChange).toHaveBeenCalledWith("e1", "renamed");
    expect(addressed).toHaveLength(1);
    expect(addressed[0][0]).toEqual({ to: "session", sessionId: "s-active" });
    expect(addressed[0][1].kind).toBe("tree_label_updated");
  });

  it("leaves the active session untouched when the edited file is a different session", async () => {
    const addressed: any[] = [];
    const appendLabelChange = vi.fn();
    const { host } = makeHost({
      postEvent: (target: any, event: any) => addressed.push([target, event]),
      openTabs: [{ sessionId: "s-active", sessionPath: "/p/active.jsonl" }] as any,
      activeSessionId: "s-active",
      activeSession: { sessionManager: { appendLabelChange } } as any,
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await (controller as any).dashboardLabel("/p/other.jsonl", "e1", "renamed");

    expect(appendLabelChange).not.toHaveBeenCalled();
    expect(addressed).toHaveLength(0);
  });

  it("open but non-active tab: writes through its live SessionManager and addresses that session", async () => {
    const addressed: any[] = [];
    const liveAppend = vi.fn();
    const activeAppend = vi.fn();
    const standaloneAppend = vi.fn();
    (sessionManagerMock.open as any).mockReturnValue({ appendLabelChange: standaloneAppend });
    const bgTab = { sessionId: "s-bg", sessionPath: "/p/bg.jsonl" };
    const { host } = makeHost({
      postEvent: (target: any, event: any) => addressed.push([target, event]),
      openTabs: [{ sessionId: "s-active", sessionPath: "/p/active.jsonl" }, bgTab] as any,
      activeSessionId: "s-active",
      activeSession: { sessionManager: { appendLabelChange: activeAppend } } as any,
      findOpenTabByPath: vi.fn((p: string) => (p === "/p/bg.jsonl" ? bgTab : undefined)),
      sessionRegistry: new Map([
        ["s-bg", { session: { sessionManager: { appendLabelChange: liveAppend } } }],
      ]) as any,
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await (controller as any).dashboardLabel("/p/bg.jsonl", "e1", "L1");

    expect(liveAppend).toHaveBeenCalledWith("e1", "L1");
    expect(activeAppend).not.toHaveBeenCalled();
    expect(standaloneAppend).not.toHaveBeenCalled();
    expect(sessionManagerMock.open).not.toHaveBeenCalled();
    expect(addressed).toHaveLength(1);
    expect(addressed[0][0]).toEqual({ to: "sessionIfShown", sessionId: "s-bg" });
    expect(addressed[0][1]).toMatchObject({
      kind: "tree_label_updated",
      entryId: "e1",
      label: "L1",
    });
  });

  it("open but non-active tab: a failed live write warns and does not fall back to standalone", async () => {
    const addressed: any[] = [];
    const liveAppend = vi.fn(() => {
      throw new Error("Entry e1 not found");
    });
    const standaloneAppend = vi.fn();
    (sessionManagerMock.open as any).mockReturnValue({ appendLabelChange: standaloneAppend });
    const bgTab = { sessionId: "s-bg", sessionPath: "/p/bg.jsonl" };
    const { host } = makeHost({
      postEvent: (target: any, event: any) => addressed.push([target, event]),
      openTabs: [bgTab] as any,
      findOpenTabByPath: vi.fn((p: string) => (p === "/p/bg.jsonl" ? bgTab : undefined)),
      sessionRegistry: new Map([
        ["s-bg", { session: { sessionManager: { appendLabelChange: liveAppend } } }],
      ]) as any,
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await (controller as any).dashboardLabel("/p/bg.jsonl", "e1", "L1");

    expect(liveAppend).toHaveBeenCalledWith("e1", "L1");
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      "Label update failed: Entry e1 not found",
    );
    expect(sessionManagerMock.open).not.toHaveBeenCalled();
    expect(standaloneAppend).not.toHaveBeenCalled();
    expect(addressed).toHaveLength(0);
  });

  it.each([
    ["not open", undefined],
    ["open but no live registry entry", { sessionId: "s-bg", sessionPath: "/p/bg.jsonl" }],
  ])(
    "%s: appends through a standalone SessionManager and addresses nothing",
    async (_name, tab) => {
      const addressed: any[] = [];
      const standaloneAppend = vi.fn();
      (sessionManagerMock.open as any).mockReturnValue({ appendLabelChange: standaloneAppend });
      const { host } = makeHost({
        postEvent: (target: any, event: any) => addressed.push([target, event]),
        findOpenTabByPath: vi.fn(() => tab),
      });
      const controller = new SessionDashboardController(host, makeCheckpointManager());

      await (controller as any).dashboardLabel("/p/bg.jsonl", "e1", "L1");

      expect(sessionManagerMock.open).toHaveBeenCalledWith("/p/bg.jsonl", undefined, "/repoA");
      expect(standaloneAppend).toHaveBeenCalledWith("e1", "L1");
      expect(addressed).toHaveLength(0);
    },
  );
});

describe("busy-session guard", () => {
  const SWITCH_WARNING = "Cannot switch session while streaming is in progress.";
  const FORK_WARNING = "Cannot fork while streaming is in progress.";

  function hostWith(busy: boolean) {
    return makeHost({
      activeSession: { isStreaming: false },
      isSessionBusy: () => busy,
    }).host;
  }

  it("G9: resume is refused while the session is busy and isStreaming is false", async () => {
    const host = hostWith(true);
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await controller.resume("/p/s1.jsonl");

    expect.soft(vscode.window.showWarningMessage).toHaveBeenCalledWith(SWITCH_WARNING);
    expect.soft(host.openSessionFromPath).not.toHaveBeenCalled();
    expect.soft(host.handleTabSwitch).not.toHaveBeenCalled();
  });

  it("G9: control arm -- resume proceeds to open the session when it is idle", async () => {
    const host = hostWith(false);
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await controller.resume("/p/s1.jsonl");

    expect.soft(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect
      .soft(host.openSessionFromPath)
      .toHaveBeenCalledWith("/p/s1.jsonl", { type: "session_start", reason: "resume" });
  });

  it("G9: dashboardFork is refused while the session is busy and isStreaming is false", async () => {
    const host = hostWith(true);
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await (controller as any).dashboardFork("/p/s1.jsonl", "e");

    expect.soft(vscode.window.showWarningMessage).toHaveBeenCalledWith(FORK_WARNING);
    expect.soft(host.openSessionFromPath).not.toHaveBeenCalled();
    expect.soft(host.forkActiveSession).not.toHaveBeenCalled();
  });

  it("G9: control arm -- dashboardFork proceeds to open the session when it is idle", async () => {
    const host = hostWith(false);
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    await (controller as any).dashboardFork("/p/s1.jsonl", "e");

    expect.soft(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect.soft(host.openSessionFromPath).toHaveBeenCalledWith("/p/s1.jsonl");
  });
});

describe("resume of a session whose file is gone", () => {
  const GONE =
    "This session no longer exists. It may have been deleted. The list has been updated.";
  const RESUME_EVENT = { type: "session_start", reason: "resume" };
  const fsError = (code: string) => Object.assign(new Error(code), { code });

  beforeEach(() => {
    accessMock.mockReset();
    accessMock.mockResolvedValue(undefined);
  });

  it("opens no tab, warns, and tells the dashboard to drop the row", async () => {
    accessMock.mockRejectedValue(fsError("ENOENT"));
    const { host, posted } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    (controller as any).dashboardPanel = fakePanel(posted);

    await controller.resume("/p/gone.jsonl");

    expect(accessMock).toHaveBeenCalledWith("/p/gone.jsonl");
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(GONE);
    expect(posted).toEqual([{ kind: "session_deleted", sessionPath: "/p/gone.jsonl" }]);
    expect(host.confirmResume).not.toHaveBeenCalled();
    expect(host.openSessionFromPath).not.toHaveBeenCalled();
    expect(host.activateSession).not.toHaveBeenCalled();
    expect(host.addCurrentSessionToTabs).not.toHaveBeenCalled();
    expect(host.pushTabs).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it("resumes as before when the file exists (control)", async () => {
    const session = { sessionId: "n1" };
    const { host, posted } = makeHost({
      openSessionFromPath: vi.fn(async () => session),
      activeSessionId: "n1",
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    (controller as any).dashboardPanel = fakePanel(posted);

    await controller.resume("/p/s1.jsonl");

    expect(host.confirmResume).toHaveBeenCalledWith("/p/s1.jsonl");
    expect(host.openSessionFromPath).toHaveBeenCalledWith("/p/s1.jsonl", RESUME_EVENT);
    expect(host.activateSession).toHaveBeenCalledWith(session);
    expect(host.addCurrentSessionToTabs).toHaveBeenCalledTimes(1);
    expect(host.pushTabs).toHaveBeenCalledTimes(1);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith("pi-studio.open");
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it("leaves a failure that is not ENOENT to the open", async () => {
    accessMock.mockRejectedValue(fsError("EACCES"));
    const { host, posted } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    (controller as any).dashboardPanel = fakePanel(posted);

    await controller.resume("/p/locked.jsonl");

    expect(host.openSessionFromPath).toHaveBeenCalledWith("/p/locked.jsonl", RESUME_EVENT);
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it("switches to a session that is open in a tab without looking at the file", async () => {
    accessMock.mockRejectedValue(fsError("ENOENT"));
    const { host, posted } = makeHost({
      findOpenTabByPath: vi.fn(() => ({ sessionId: "s1", sessionPath: "/p/s1.jsonl" })),
    });
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    (controller as any).dashboardPanel = fakePanel(posted);

    await controller.resume("/p/s1.jsonl");

    expect(accessMock).not.toHaveBeenCalled();
    expect(host.handleTabSwitch).toHaveBeenCalledWith("s1", "/p/s1.jsonl");
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });
});

describe("isPanelActive", () => {
  async function shown() {
    let dispose: (() => void) | undefined;
    const panel = {
      active: false,
      webview: {
        html: "",
        postMessage: vi.fn(),
        asWebviewUri: vi.fn(() => "uri"),
        cspSource: "vscode-resource:",
        onDidReceiveMessage: vi.fn(),
      },
      reveal: vi.fn(),
      onDidDispose: vi.fn((cb: () => void) => {
        dispose = cb;
      }),
    };
    (vscode.window.createWebviewPanel as any).mockReturnValue(panel);
    (sessionManagerMock.list as any).mockResolvedValue([]);
    const { host } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());
    await controller.show();
    return { controller, panel, dispose: () => dispose!() };
  }

  it("is false before the dashboard is shown", () => {
    const { host } = makeHost();
    const controller = new SessionDashboardController(host, makeCheckpointManager());

    expect(controller.isPanelActive()).toBe(false);
  });

  it("follows whether the dashboard is the active editor", async () => {
    const { controller, panel } = await shown();

    expect(controller.isPanelActive()).toBe(false);
    panel.active = true;
    expect(controller.isPanelActive()).toBe(true);
    panel.active = false;
    expect(controller.isPanelActive()).toBe(false);
  });

  it("is false once the dashboard is closed", async () => {
    const { controller, panel, dispose } = await shown();
    panel.active = true;

    dispose();

    expect(controller.isPanelActive()).toBe(false);
  });
});
