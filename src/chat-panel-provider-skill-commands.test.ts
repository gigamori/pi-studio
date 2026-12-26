import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

const config = vi.hoisted(() => new Map<string, unknown>());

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
    getConfiguration: () => ({ get: (key: string) => config.get(key) }),
    workspaceFolders: [],
    asRelativePath: (uri: any) => uri.fsPath ?? String(uri),
  },
  languages: { getDiagnostics: vi.fn(() => []) },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: { list: vi.fn(async () => []) },
  SettingsManager: { create: () => ({}) },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: vi.fn(async () => ({})),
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

function makeSession(sessionId: string) {
  const prompt = vi.fn().mockResolvedValue(undefined);
  const steer = vi.fn().mockResolvedValue(undefined);
  const followUp = vi.fn().mockResolvedValue(undefined);
  const navigateTree = vi.fn().mockResolvedValue({ cancelled: false, aborted: false });
  const session = {
    sessionId,
    sessionName: sessionId,
    model: undefined,
    thinkingLevel: undefined,
    isStreaming: false,
    messages: [],
    prompt,
    steer,
    followUp,
    navigateTree,
    subscribe: () => () => {},
    getAvailableThinkingLevels: () => [],
    resourceLoader: {
      getSkills: () => ({ skills: [{ name: "handoff", description: "Hand the work over" }] }),
      getPrompts: () => ({ prompts: [{ name: "review", description: "Review the diff" }] }),
    },
    extensionRunner: {
      getRegisteredCommands: () => [{ name: "ping", invocationName: "ping", description: "Ping" }],
    },
    sessionManager: {
      getEntry: (id: string) => ({
        id,
        parentId: "entry-0",
        type: "message",
        message: { role: "user", content: "old text" },
      }),
      getBranch: () => [],
      buildContextEntries: () => [],
      getEntries: () => [],
      getEntryCount: () => 0,
      getLeafId: () => null,
    },
  };
  return { session, prompt, steer, followUp };
}

function makeFixture() {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  const made = makeSession("session-A");
  provider.sessionTabRegistry.sessionRegistry.set("session-A", {
    sessionId: "session-A",
    tabId: "tab-session-A",
    session: made.session,
    uiCache: createSessionExtUiCache(),
  });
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
  const faults = () =>
    postEvent.mock.calls
      .map((call: any[]) => call[1])
      .filter((event: any) => event.kind === "fault" || event.kind === "notice");
  return { provider, postEvent, faults, ...made };
}

const SEND_PATHS: Record<string, (provider: any, text: string) => Promise<void>> = {
  submit: (provider, text) => provider.handleSubmit({ kind: "submit", text, origin: ORIGIN }),
  "edit and resend": (provider, text) =>
    provider.handleEditAndResend({
      kind: "edit_and_resend",
      entryId: "entry-1",
      text,
      origin: ORIGIN,
    }),
  "submit with attachments": (provider, text) =>
    provider.handleSubmitRich({ kind: "submit_rich", text, origin: ORIGIN }),
  "command menu pick": (provider, text) => provider.executeCommandByLabel(text, ORIGIN),
};

beforeEach(() => {
  config.clear();
});

type Setting = boolean | undefined;

function fixtureWith(value: Setting) {
  config.clear();
  if (value !== undefined) config.set("enableSkillCommands", value);
  return makeFixture();
}

function catalogOf(value: Setting) {
  const { provider, session } = fixtureWith(value);
  return provider.buildCommandCatalog(session) as Array<{
    label: string;
    category: string;
    isExtension?: boolean;
  }>;
}

function listedSkills(provider: any, session: unknown): string[] {
  return (provider.buildCommandCatalog(session) as Array<{ label: string; category: string }>)
    .filter((entry) => entry.category === "skill")
    .map((entry) => entry.label);
}

describe("the slash-command catalog and pi.enableSkillCommands", () => {
  it("lists the loaded skills exactly when the setting is not false", () => {
    expect(
      catalogOf(false).filter((entry) => entry.category === "skill"),
      "setting false",
    ).toEqual([]);
    for (const value of [true, undefined]) {
      const skills = catalogOf(value).filter((entry) => entry.category === "skill");
      expect(
        skills.map((entry) => entry.label),
        `setting ${value}`,
      ).toEqual(["/handoff"]);
    }
  });

  it("changes no entry but the skills", () => {
    const off = catalogOf(false);
    expect(off.some((entry) => entry.category === "skill")).toBe(false);
    expect(off.some((entry) => entry.label === "/review" && entry.category === "prompt")).toBe(
      true,
    );
    expect(off.some((entry) => entry.label === "/ping" && entry.isExtension)).toBe(true);
    expect(off.some((entry) => entry.label === "/new" && entry.category === "built-in")).toBe(true);
    const rest = (catalog: typeof off) => catalog.filter((entry) => entry.category !== "skill");
    expect(rest(off)).toEqual(rest(catalogOf(true)));
    expect(rest(off)).toEqual(rest(catalogOf(undefined)));
  });
});

describe("a skill that is not listed can still be run when pi.enableSkillCommands is false", () => {
  it.each(Object.keys(SEND_PATHS))(
    "%s: the skill is not listed, a typed /name and /skill:name are sent as /skill:name, an unknown name still faults",
    async (name) => {
      const { provider, session, prompt, faults } = fixtureWith(false);
      expect(listedSkills(provider, session)).toEqual([]);
      await SEND_PATHS[name]!(provider, "/handoff");
      await SEND_PATHS[name]!(provider, "/skill:handoff");
      expect(prompt.mock.calls.map((call: any[]) => call[0])).toEqual([
        "/skill:handoff",
        "/skill:handoff",
      ]);
      expect(faults()).toEqual([]);
      await SEND_PATHS[name]!(provider, "/no-such-command");
      expect(prompt).toHaveBeenCalledTimes(2);
      expect(faults().length).toBeGreaterThan(0);
    },
  );

  it.each(["steer", "followUp"] as const)(
    "%s while a response runs: the skill is not listed, a typed /name is queued as /skill:name, an unknown name gets the notice",
    async (mode) => {
      const { provider, session, steer, followUp, faults } = fixtureWith(false);
      expect(listedSkills(provider, session)).toEqual([]);
      const queue = mode === "steer" ? steer : followUp;
      await provider.enqueueUserMessage("/handoff", mode, ORIGIN);
      expect(queue.mock.calls.map((call: any[]) => call[0])).toEqual(["/skill:handoff"]);
      expect(faults()).toEqual([]);
      await provider.enqueueUserMessage("/no-such-command", mode, ORIGIN);
      expect(queue).toHaveBeenCalledTimes(1);
      expect(faults().length).toBeGreaterThan(0);
    },
  );
});

describe("the command menu pick sends a skill the same way a typed line does", () => {
  it("rewrites before it checks for an unknown command, whatever the setting says", async () => {
    for (const value of [false, true, undefined]) {
      const { provider, session, prompt, faults } = fixtureWith(value);
      expect(listedSkills(provider, session).length > 0, `listed with setting ${value}`).toBe(
        value !== false,
      );
      await provider.executeCommandByLabel("/handoff", ORIGIN);
      expect(
        prompt.mock.calls.map((call: any[]) => call[0]),
        `setting ${value}`,
      ).toEqual(["/skill:handoff"]);
      expect(faults()).toEqual([]);
    }
  });

  it("still runs a prompt template and an extension command by their own names while skills are not listed", async () => {
    const { provider, session, prompt } = fixtureWith(false);
    expect(listedSkills(provider, session)).toEqual([]);
    await provider.executeCommandByLabel("/review", ORIGIN);
    await provider.executeCommandByLabel("/ping", ORIGIN);
    expect(prompt.mock.calls.map((call: any[]) => call[0])).toEqual(["/review", "/ping"]);
  });
});

describe("/browser is the chat host's operation on every send path", () => {
  it.each(["submit", "submit with attachments", "command menu pick"])(
    "runs it from %s and never sends it to the model",
    async (sendPath) => {
      const { provider, prompt } = makeFixture();
      const operation = vi.fn(async (..._args: unknown[]) => {});
      provider.browserOperation = operation;

      await SEND_PATHS[sendPath]!(provider, "/browser restricted on");

      expect(operation).toHaveBeenCalledTimes(1);
      expect(operation.mock.calls[0]?.slice(0, 2)).toEqual(["restricted on", ORIGIN]);
      expect(prompt).not.toHaveBeenCalled();
    },
  );

  it("runs it when a file is attached, and sends neither the line nor the file", async () => {
    const { provider, prompt } = makeFixture();
    const operation = vi.fn(async (..._args: unknown[]) => {});
    provider.browserOperation = operation;

    await provider.handleSubmitRich({
      kind: "submit_rich",
      text: " /browser",
      attachments: [{ type: "text", extractedText: "notes" }],
      origin: ORIGIN,
    });

    expect(operation).toHaveBeenCalledTimes(1);
    expect(operation.mock.calls[0]?.[0]).toBeUndefined();
    expect(prompt).not.toHaveBeenCalled();
  });
});
