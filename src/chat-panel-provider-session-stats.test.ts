import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  type Usage,
} from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "@earendil-works/pi-coding-agent";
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

function usage(total: number): Usage {
  return {
    input: 100,
    output: 50,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 150,
    cost: { input: total / 2, output: total / 2, cacheRead: 0, cacheWrite: 0, total },
  };
}

function answer(model: string, total: number, responseModel?: string) {
  return {
    ...fauxAssistantMessage("answer"),
    provider: "faux",
    model,
    ...(responseModel ? { responseModel } : {}),
    usage: usage(total),
  };
}

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "session-stats-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function openSession(options: {
  selection: "virtual" | "physical";
  fill: (manager: SessionManager) => void;
}) {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const physical = faux.getModel();
  runtime.registerVirtualModel({
    provider: "router",
    id: "auto",
    name: "Auto",
    route: () => ({ model: physical, thinkingLevel: "off" }),
  });
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    modelRuntime: runtime,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
  });
  const manager = SessionManager.inMemory(cwd);
  options.fill(manager);
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: manager,
    model: options.selection === "virtual" ? runtime.getModel("router", "auto") : physical,
  });

  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  const entry = {
    sessionId: session.sessionId,
    tabId: `tab-${session.sessionId}`,
    session,
    uiCache: createSessionExtUiCache(),
    pendingToolCallIds: new Set<string>(),
  };
  provider.sessionTabRegistry.sessionRegistry.set(entry.sessionId, entry);
  (provider.sessionTabRegistry as any)._activeSessionId = entry.sessionId;
  const posted: Array<[any, any]> = [];
  provider.postEvent = (target: any, event: any) => posted.push([target, event]);

  const costSection = async (): Promise<string[]> => {
    posted.length = 0;
    await provider.showSessionStats();
    expect(posted).toHaveLength(1);
    const lines: string[] = posted[0]![1].body.split("\n");
    return lines.slice(lines.indexOf("Cost") + 1);
  };
  return { session, physical, costSection, posted };
}

function sumOfRows(section: string[]): number {
  return section
    .slice(1)
    .map((line) => Number(/: (-?[0-9.]+) \(/.exec(line)?.[1]))
    .reduce((sum, cost) => sum + cost, 0);
}

describe("the session info lists the cost per model", () => {
  it("names the physical model that answered while a virtual model is selected", async () => {
    const { costSection, physical } = await openSession({
      selection: "virtual",
      fill: (manager) => {
        manager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
        manager.appendMessage(answer(faux.getModel().id, 1.0));
      },
    });

    expect(await costSection()).toEqual([
      "Total: 1.0000",
      `  faux/${physical.id}: 1.0000 (150 tokens)`,
    ]);
  });

  it("shows only the total when the one model that answered is the selected one, and lists it when a virtual model is selected", async () => {
    const fill = (manager: SessionManager) => {
      manager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
      manager.appendMessage(answer(faux.getModel().id, 1.0));
    };
    const viaVirtual = await openSession({ selection: "virtual", fill });
    const direct = await openSession({ selection: "physical", fill });

    expect(await viaVirtual.costSection()).toEqual([
      "Total: 1.0000",
      `  faux/${faux.getModel().id}: 1.0000 (150 tokens)`,
    ]);
    expect(await direct.costSection()).toEqual(["Total: 1.0000"]);
  });

  it("lists every model of a session with each kind of usage on several branches, adding up to the total", async () => {
    const { costSection } = await openSession({
      selection: "physical",
      fill: (manager) => {
        const userId = manager.appendMessage({
          role: "user",
          content: "hello",
          timestamp: Date.now(),
        });
        manager.appendMessage(answer("m1", 1.0));
        manager.appendMessage(answer("m2", 0.5, "m2-resolved"));
        manager.appendUsage("cache_warm", "faux", "m1", usage(0.25));
        manager.appendMessage({
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "probe",
          content: [{ type: "text", text: "result" }],
          isError: false,
          timestamp: Date.now(),
          usage: usage(0.125),
        });
        manager.appendCompaction("summary", null, 1000, undefined, false, usage(0.0625));
        manager.branchWithSummary(userId, "branch summary", undefined, false, usage(0.03125));
        manager.appendMessage(answer("m3", 2.0));
      },
    });

    const section = await costSection();

    expect(section).toEqual([
      "Total: 3.9688",
      "  faux/m3: 2.0000 (150 tokens)",
      "  faux/m1: 1.2500 (300 tokens)",
      "  faux/m2-resolved: 0.5000 (150 tokens)",
      "  Tools/summaries: 0.2188 (450 tokens)",
    ]);
    expect(sumOfRows(section)).toBeCloseTo(3.96875, 3);
  });

  it("adds a row for the part of the total the entries do not explain", async () => {
    const { costSection, session } = await openSession({
      selection: "physical",
      fill: (manager) => {
        manager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
        manager.appendMessage(answer("m1", 1.0));
        manager.appendMessage(answer("m2", 0.5));
      },
    });
    const real = session.getSessionStats();
    vi.spyOn(session, "getSessionStats").mockReturnValue({
      ...real,
      cost: real.cost + 0.25,
      tokens: { ...real.tokens, total: real.tokens.total + 40 },
    });

    expect(await costSection()).toEqual([
      "Total: 1.7500",
      "  faux/m1: 1.0000 (150 tokens)",
      "  faux/m2: 0.5000 (150 tokens)",
      "  other: 0.2500 (40 tokens)",
    ]);
  });

  it("shows only the total for a session with no usage, and a row for a total that no entry explains", async () => {
    const { costSection, session } = await openSession({
      selection: "virtual",
      fill: (manager) => {
        manager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
      },
    });
    expect(await costSection()).toEqual(["Total: 0.0000"]);

    const real = session.getSessionStats();
    vi.spyOn(session, "getSessionStats").mockReturnValue({
      ...real,
      cost: 0.25,
      tokens: { ...real.tokens, total: 20 },
    });

    expect(await costSection()).toEqual(["Total: 0.2500", "  other: 0.2500 (20 tokens)"]);
  });
});
