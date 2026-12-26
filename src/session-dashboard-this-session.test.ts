import { describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => ({ sm: undefined as unknown }));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showQuickPick: vi.fn(),
    showOpenDialog: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(),
  },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({ get: () => undefined, inspect: () => undefined }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  env: { openExternal: vi.fn() },
  Uri: { file: (p: string) => ({ fsPath: p }), joinPath: vi.fn() },
  ViewColumn: { Beside: 2, One: 1 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@gigamori/pi-subagent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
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
vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@earendil-works/pi-coding-agent")>();
  class SessionManager extends (orig.SessionManager as any) {
    static open() {
      return opened.sm;
    }
  }
  return { ...orig, SessionManager };
});

const { ChatPanelProvider } = await import("./chat-panel-provider.ts");
const { SessionDashboardController } = await import("./session-dashboard-controller.ts");
const { renderSessionTree } = await import("./session-dashboard/tree-renderer.ts");
const { SessionManager } = await import("@earendil-works/pi-coding-agent");

const ACTIVE_ID = "active-session-id";
const WORKTREE = "/repo";

function checkpoint(id: string, sessionId: string, sessionName: string, entryId: string) {
  return {
    id,
    ref: `refs/pi-checkpoints/${id}`,
    stashSha: `sha-${id}`,
    label: id,
    origin: "manual",
    entryId,
    sessionId,
    sessionName,
    headSha: "head",
    branchName: "main",
    createdAt: 1,
    repoRoot: WORKTREE,
  };
}

describe("dashboard tree: isCurrentSession for a non-active expanded session", () => {
  it("marks the expanded session's own checkpoint 'this session' (not the active session's)", async () => {
    const expanded = (SessionManager as any).inMemory(WORKTREE);
    const entryId: string = expanded.appendMessage({
      role: "user",
      content: "hi",
      timestamp: 1,
    } as any);
    const expandedId: string = expanded.getSessionId();
    expect(expandedId, "the expanded session is not the active one").not.toBe(ACTIVE_ID);
    opened.sm = expanded;

    const provider: any = Object.create(ChatPanelProvider.prototype);
    Object.defineProperty(provider, "session", { value: { sessionId: ACTIVE_ID } });
    Object.defineProperty(provider, "checkpointManager", {
      value: {
        getCheckpoints: () => [
          checkpoint("cp-expanded", expandedId, "expanded-name", entryId),
          checkpoint("cp-active", ACTIVE_ID, "active-name", entryId),
        ],
      },
    });
    provider.checkpointWorkplace = () => ({ kind: "dir", cwd: WORKTREE });
    provider.getGitRepoRoot = () => WORKTREE;

    const posted: any[] = [];
    const seam = provider.createSessionDashboardHost();
    const host: any = {
      postEvent: () => {},
      sessionRegistry: new Map(),
      sessionCwd: WORKTREE,
      flattenTreeToDTO: seam.flattenTreeToDTO,
    };
    const controller: any = new SessionDashboardController(host, {} as any);
    controller.dashboardPanel = { webview: { postMessage: (m: any) => posted.push(m) } };

    await controller.expandSessionTree("/p/expanded.jsonl");

    const msg = posted.find((m) => m.kind === "session_tree");
    expect(msg, "expandSessionTree posted session_tree").toBeDefined();
    const flags: Record<string, boolean> = {};
    for (const n of msg.nodes)
      for (const c of n.checkpoints ?? []) flags[c.id] = c.isCurrentSession;

    const html = renderSessionTree(msg.nodes, msg.leafId, new Set());
    const titles = [...html.matchAll(/class="tree-checkpoint" title="([^"]*)"/g)].map((m) => m[1]);

    expect(flags["cp-expanded"], "expanded session's own checkpoint").toBe(true);
    expect(flags["cp-active"], "active session's checkpoint seen in the expanded tree").toBe(false);
    expect(titles.join("\n")).toMatch(/cp-expanded[^\n]*this session/);
    expect(titles.join("\n")).toMatch(/cp-active[^\n]*session: active-name/);
  });
});
