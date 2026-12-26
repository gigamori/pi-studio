import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  window: { createWebviewPanel: vi.fn(), showErrorMessage: vi.fn() },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    workspaceFolders: [],
  },
  env: { uriScheme: "vscode", openExternal: vi.fn() },
  Uri: {
    file: (p: string) => ({ fsPath: p }),
    joinPath: (base: unknown, ...segs: string[]) => ({
      fsPath: `${(base as any).fsPath}/${segs.join("/")}`,
    }),
    parse: (value: string) => ({ value }),
  },
  ViewColumn: { One: 1 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  getAgentDir: () => "/agent-dir",
}));
vi.mock("../core/platform.ts", () => ({
  platform: () => ({ workspace: { folders: () => [{ fsPath: "/ws" }] } }),
}));
vi.mock("./kanban-data-provider.ts", () => ({
  findContainingProjectRoot: () => null,
  isInsideProjectRoots: () => false,
  resolveProjectRoots: () => [],
  loadKanbanData: vi.fn(),
}));
vi.mock("../session-list.ts", () => ({
  listSessionsUnion: vi.fn(),
}));

const vscode = (await import("vscode")) as any;
const provider = (await import("./kanban-data-provider.ts")) as any;
const sessionList = (await import("../session-list.ts")) as any;
const { openKanbanPanel } = await import("./kanban-panel.ts");

type Handler = (msg: unknown) => Promise<void>;

function boardData(marker: string) {
  return { projects: [], totalTasks: 0, generatedAt: marker, warnings: [] };
}

function markerOf(listing: any): string {
  if (!listing.ok) return "listing-failed";
  return "listed-" + (listing.sessions.map((s: { id: string }) => s.id).join("+") || "none");
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function session(id: string) {
  return { id, path: `/sessions/${id}.jsonl`, cwd: "/ws", firstMessage: "hi" };
}

function openBoard(callbacks: Record<string, unknown>): {
  send: Handler;
  close: () => void;
  panel: any;
  rendered: Promise<void>;
} {
  let onMessage: Handler | undefined;
  let onDispose: (() => void) | undefined;
  vscode.window.createWebviewPanel.mockReset();
  vscode.window.createWebviewPanel.mockImplementation(() => ({
    webview: {
      html: "",
      cspSource: "vscode-resource:",
      asWebviewUri: () => ({ toString: () => "vscode-resource:/asset" }),
      postMessage: vi.fn(),
      onDidReceiveMessage: (h: Handler) => {
        onMessage = h;
        return { dispose: vi.fn() };
      },
    },
    reveal: vi.fn(),
    onDidDispose: (h: () => void) => {
      onDispose = h;
      return { dispose: vi.fn() };
    },
  }));
  const rendered = openKanbanPanel({ fsPath: "/ext" } as any, callbacks as any);
  const panel = vscode.window.createWebviewPanel.mock.results[0]!.value;
  return { send: (msg) => onMessage!(msg), close: () => onDispose?.(), panel, rendered };
}

function makeCallbacks(
  getCwd: () => string,
  getSessionDir: () => string | undefined = () => undefined,
) {
  return {
    openSessionById: vi.fn(),
    startSessionWithInput: vi.fn(async (_buildText: () => string) => {}),
    getCwd,
    getSessionDir,
  };
}

let board: ReturnType<typeof openBoard> | undefined;

beforeEach(() => {
  vscode.commands.executeCommand.mockReset();
  vscode.env.openExternal.mockReset();
  vscode.window.showErrorMessage.mockReset();
  provider.loadKanbanData.mockReset();
  provider.loadKanbanData.mockImplementation((_cwd: string, _dir: unknown, listing: any) =>
    boardData(markerOf(listing)),
  );
  sessionList.listSessionsUnion.mockReset();
  sessionList.listSessionsUnion.mockResolvedValue([]);
});

afterEach(() => {
  board?.close();
  board = undefined;
});

describe("board tab icon", () => {
  it("sets the Pi logo as the board panel's tab icon", () => {
    board = openBoard(makeCallbacks(() => resolve("/ws")));

    const panel = vscode.window.createWebviewPanel.mock.results[0]!.value;
    expect(panel.iconPath).toEqual({
      light: { fsPath: "/ext/assets/logo-light.svg" },
      dark: { fsPath: "/ext/assets/logo.svg" },
    });
  });
});

describe("board Pi actions start a session through the single callback", () => {
  it("runProgress calls startSessionWithInput once with the progress line and runs no VS Code command itself", async () => {
    const callbacks = makeCallbacks(() => resolve("/ws"));
    board = openBoard(callbacks);

    await board.send({ kind: "runProgress", project: "demo", sub: "check" });

    expect(callbacks.startSessionWithInput).toHaveBeenCalledTimes(1);
    expect(callbacks.startSessionWithInput.mock.calls[0]![0]()).toBe("pj:demo /progress check");
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it("startTask for Pi calls startSessionWithInput once and builds the path against the cwd at build time", async () => {
    let cwd = resolve("/ws-a");
    const callbacks = makeCallbacks(() => cwd);
    board = openBoard(callbacks);
    const filePath = resolve("/ws-b/_projects/demo/task.md");

    await board.send({ kind: "startTask", project: "demo", filePath, target: "pi" });
    cwd = resolve("/ws-b");

    expect(callbacks.startSessionWithInput).toHaveBeenCalledTimes(1);
    expect(callbacks.startSessionWithInput.mock.calls[0]![0]()).toBe(
      "pj:demo @_projects/demo/task.md",
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it("startTask for Claude Code opens the external prompt and does not start a Pi session", async () => {
    const callbacks = makeCallbacks(() => resolve("/ws"));
    board = openBoard(callbacks);
    const filePath = resolve("/ws/_projects/demo/task.md");

    await board.send({ kind: "startTask", project: "demo", filePath, target: "cc" });

    expect(callbacks.startSessionWithInput).not.toHaveBeenCalled();
    expect(vscode.env.openExternal).toHaveBeenCalledTimes(1);
  });
});

describe("board session links open in the harness their source names", () => {
  const UUID = "019a0000-0000-7000-8000-00000000c0de";

  it("a pi link resumes the session in the chat and opens no external URI", async () => {
    const callbacks = makeCallbacks(() => resolve("/ws"));
    board = openBoard(callbacks);

    await board.send({ kind: "openSession", uuid: UUID, source: "pi" });

    expect(callbacks.openSessionById.mock.calls).toEqual([[UUID]]);
    expect(vscode.env.openExternal).not.toHaveBeenCalled();
  });

  it("a cc link opens the Claude Code URI and resumes nothing in the chat", async () => {
    const callbacks = makeCallbacks(() => resolve("/ws"));
    board = openBoard(callbacks);

    await board.send({ kind: "openSession", uuid: UUID, source: "cc" });

    expect(vscode.env.openExternal.mock.calls).toEqual([
      [{ value: `vscode://anthropic.claude-code/open?session=${UUID}` }],
    ]);
    expect(callbacks.openSessionById).not.toHaveBeenCalled();
  });

  it("an unknown link opens nothing in either harness", async () => {
    const callbacks = makeCallbacks(() => resolve("/ws"));
    board = openBoard(callbacks);

    await board.send({ kind: "openSession", uuid: UUID, source: "unknown" });

    expect(callbacks.openSessionById).not.toHaveBeenCalled();
    expect(vscode.env.openExternal).not.toHaveBeenCalled();
  });
});

describe("board checks its links against the Pi sessions the chat can open", () => {
  it("lists with the chat's cwd and settings sessionDir and hands the ids and paths to the data read", async () => {
    const cwd = resolve("/ws-list");
    const sessionDir = resolve("/settings-sessions");
    sessionList.listSessionsUnion.mockResolvedValue([session("s1"), session("s2")]);
    board = openBoard(
      makeCallbacks(
        () => cwd,
        () => sessionDir,
      ),
    );

    await board.rendered;

    expect(sessionList.listSessionsUnion.mock.calls).toEqual([[cwd, sessionDir]]);
    expect(provider.loadKanbanData.mock.calls).toEqual([
      [
        cwd,
        sessionDir,
        {
          ok: true,
          sessions: [
            { id: "s1", path: "/sessions/s1.jsonl" },
            { id: "s2", path: "/sessions/s2.jsonl" },
          ],
        },
      ],
    ]);
    expect(board.panel.webview.html).toContain("listed-s1+s2");
  });

  it("shows a loading page, not an unchecked board, until the listing settles", async () => {
    const pending = deferred<unknown[]>();
    sessionList.listSessionsUnion.mockReturnValueOnce(pending.promise);
    board = openBoard(makeCallbacks(() => resolve("/ws")));

    expect(board.panel.webview.html).toContain("Loading…");
    expect(provider.loadKanbanData).not.toHaveBeenCalled();

    pending.resolve([session("s1")]);
    await board.rendered;
    expect(board.panel.webview.html).toContain("listed-s1");
  });

  it("hands a failed listing to the data read as a failure, not as an empty list", async () => {
    sessionList.listSessionsUnion.mockRejectedValue(new Error("EACCES: session dir"));
    board = openBoard(makeCallbacks(() => resolve("/ws")));

    await board.rendered;

    expect(provider.loadKanbanData.mock.calls[0]![2]).toEqual({
      ok: false,
      error: "EACCES: session dir",
    });
    expect(board.panel.webview.html).toContain("listing-failed");
  });

  it("reports a render failure and a later refresh can recover", async () => {
    provider.loadKanbanData.mockImplementationOnce(() => {
      throw new Error("render failed");
    });
    board = openBoard(makeCallbacks(() => resolve("/ws")));

    await expect(board.rendered).resolves.toBeUndefined();
    expect(board.panel.webview.html).toContain("Could not render the kanban board");
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      "Could not render the kanban board: render failed",
    );

    await board.send({ kind: "refresh" });
    expect(board.panel.webview.html).toContain("listed-none");
    expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
  });

  it("a refresh that settles after a newer one leaves the newer board in place", async () => {
    board = openBoard(makeCallbacks(() => resolve("/ws")));
    await board.rendered;

    const older = deferred<unknown[]>();
    sessionList.listSessionsUnion.mockReturnValueOnce(older.promise);
    sessionList.listSessionsUnion.mockResolvedValueOnce([session("newer")]);
    const olderRefresh = board.send({ kind: "refresh" });
    await board.send({ kind: "refresh" });
    expect(board.panel.webview.html).toContain("listed-newer");

    older.resolve([session("older")]);
    await olderRefresh;
    expect(board.panel.webview.html).toContain("listed-newer");
    expect(board.panel.webview.html).not.toContain("listed-older");
  });

  it("control: a lone refresh that settles late does reach the board", async () => {
    board = openBoard(makeCallbacks(() => resolve("/ws")));
    await board.rendered;

    const late = deferred<unknown[]>();
    sessionList.listSessionsUnion.mockReturnValueOnce(late.promise);
    const refresh = board.send({ kind: "refresh" });
    late.resolve([session("older")]);
    await refresh;
    expect(board.panel.webview.html).toContain("listed-older");
  });

  it("a listing that settles after the board was closed writes nothing to the closed panel", async () => {
    const pending = deferred<unknown[]>();
    sessionList.listSessionsUnion.mockReturnValueOnce(pending.promise);
    board = openBoard(makeCallbacks(() => resolve("/ws")));

    board.close();
    pending.resolve([session("s1")]);
    await board.rendered;

    expect(provider.loadKanbanData).not.toHaveBeenCalled();
    expect(board.panel.webview.html).toContain("Loading…");
    expect(board.panel.webview.html).not.toContain("listed-s1");
  });
});
