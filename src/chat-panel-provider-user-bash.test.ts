import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionExtUiCache } from "./ui-routing.ts";

const vs = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  warning: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  shellGuard: vi.fn((): { kind: string; reason?: string } => ({ kind: "pass" })),
  cancel: { callback: undefined as undefined | (() => void) },
}));

vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: () => ({}),
  createStubTheme: () => ({}),
}));

vi.mock("./extensions/shell-guard.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./extensions/shell-guard.ts")>()),
  evaluateShellGuard: vs.shellGuard,
}));

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vs.warning,
    showInformationMessage: vs.info,
    showErrorMessage: vs.error,
    setStatusBarMessage: vi.fn(),
    createWebviewPanel: vi.fn(),
    withProgress: vi.fn(async (_options: unknown, task: (...args: any[]) => Promise<unknown>) =>
      task(
        { report: vi.fn() },
        {
          onCancellationRequested: (callback: () => void) => {
            vs.cancel.callback = callback;
          },
        },
      ),
    ),
  },
  env: { clipboard: { writeText: vi.fn() }, openExternal: vi.fn() },
  commands: { executeCommand: vi.fn() },
  workspace: {
    getConfiguration: () => ({
      get: (key: string, fallback?: unknown) => (key in vs.config ? vs.config[key] : fallback),
    }),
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

const SIDEBAR = "sidebar-1";
const OK_RESULT = { output: "hi\n", exitCode: 0, cancelled: false, truncated: false };

function makeContext(): any {
  return {
    workspaceState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    globalState: { get: (_key: string, def?: unknown) => def, update: () => Promise.resolve() },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function setup(overrides: Record<string, unknown> = {}) {
  const provider: any = new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
  const session: any = {
    sessionId: "session-A",
    sessionName: "Session A",
    isStreaming: false,
    isBashRunning: false,
    hasPendingBashMessages: false,
    sessionManager: { getCwd: () => "/work" },
    settingsManager: { getShellCommandPrefix: (): string | undefined => undefined },
    extensionRunner: { emitUserBash: vi.fn(async (_event: unknown): Promise<any> => undefined) },
    executeBash: vi.fn(async (..._args: unknown[]): Promise<any> => OK_RESULT),
    recordBashResult: vi.fn(),
    abortBash: vi.fn(),
    ...overrides,
  };
  provider.sessionTabRegistry.sessionRegistry.set(session.sessionId, {
    sessionId: session.sessionId,
    tabId: "tab-A",
    session,
    uiCache: createSessionExtUiCache(),
    pendingToolCallIds: new Set<string>(),
  });
  provider.sessionTabRegistry._activeSessionId = session.sessionId;
  provider.surfaces.set(SIDEBAR, {
    id: SIDEBAR,
    kind: "sidebar",
    host: { webview: { postMessage: vi.fn() } },
    subscriptions: [],
    initSeen: false,
  });
  provider.sidebarSurfaceId = SIDEBAR;
  provider.settingsManager = { getShellPath: () => undefined };
  provider.postEvent = vi.fn();
  provider.pushMessages = vi.fn();
  provider.confirmViaWebView = vi.fn(async (..._args: unknown[]) => "Yes");
  provider.insertTextToInput = vi.fn();
  provider.focusChat = vi.fn();
  return { provider, session };
}

beforeEach(() => {
  vs.config = {};
  vs.warning.mockReset();
  vs.info.mockReset();
  vs.error.mockReset();
  vs.shellGuard.mockReset();
  vs.shellGuard.mockReturnValue({ kind: "pass" });
  vs.cancel.callback = undefined;
});

describe("/bash and /bash!", () => {
  it("runs the command in the session of the surface, with its output in the context for /bash and out of it for /bash!", async () => {
    const { provider, session } = setup();

    await provider.executeCommandByLabel("/bash echo hi", SIDEBAR);
    await provider.executeCommandByLabel("/bash!   cat secret.txt ", SIDEBAR);

    expect(session.executeBash.mock.calls).toEqual([
      ["echo hi", undefined, { excludeFromContext: false, operations: undefined }],
      ["cat secret.txt", undefined, { excludeFromContext: true, operations: undefined }],
    ]);
    const target = { to: "session", sessionId: "session-A" };
    expect(provider.pushMessages.mock.calls).toEqual([
      [target, "session-A"],
      [target, "session-A"],
    ]);
  });

  it("offers no default: a name without a command inserts the name into the input and runs nothing", async () => {
    const { provider, session } = setup();

    await provider.executeCommandByLabel("/bash", SIDEBAR);
    await provider.executeCommandByLabel("/bash!", SIDEBAR);

    expect(provider.insertTextToInput.mock.calls).toEqual([
      ["/bash ", SIDEBAR],
      ["/bash! ", SIDEBAR],
    ]);
    expect(session.executeBash).not.toHaveBeenCalled();
  });

  it("refuses to start a second command while one is running", async () => {
    const { provider, session } = setup({ isBashRunning: true });

    await provider.executeCommandByLabel("/bash echo hi", SIDEBAR);

    expect(session.executeBash).not.toHaveBeenCalled();
    expect(vs.warning).toHaveBeenCalledWith(expect.stringContaining("already running"));
  });

  it("aborts the command from the progress notification's cancel button", async () => {
    const { provider, session } = setup();
    session.executeBash.mockImplementation(async () => {
      vs.cancel.callback?.();
      return { ...OK_RESULT, cancelled: true };
    });

    await provider.executeCommandByLabel("/bash sleep 100", SIDEBAR);

    expect(session.abortBash).toHaveBeenCalledTimes(1);
  });

  it("says where the output goes when the agent is streaming and the result is held back", async () => {
    const { provider } = setup({ isStreaming: true, hasPendingBashMessages: true });

    await provider.executeCommandByLabel("/bash echo hi", SIDEBAR);

    expect(vs.info).toHaveBeenCalledWith(expect.stringContaining("current response"));
  });

  it("reports a failure to start without recording anything", async () => {
    const { provider, session } = setup();
    session.executeBash.mockRejectedValue(new Error("spawn failed"));

    await provider.executeCommandByLabel("/bash echo hi", SIDEBAR);

    expect(vs.error).toHaveBeenCalledWith(expect.stringContaining("spawn failed"));
    expect(session.recordBashResult).not.toHaveBeenCalled();
  });
});

describe("/bash typed while the agent is answering", () => {
  it("is refused like any other built-in command instead of reaching the model as a steer message", async () => {
    const { provider, session } = setup();
    session.steer = vi.fn();

    await provider.enqueueUserMessage("/bash ls", "steer", SIDEBAR);
    await provider.enqueueUserMessage("/bash! ls", "followUp", SIDEBAR);

    expect(session.steer).not.toHaveBeenCalled();
    const notices = provider.postEvent.mock.calls.map((call: any[]) => call[1]);
    expect(notices.map((event: any) => event.kind)).toEqual(["notice", "notice"]);
    expect(notices[0].text).toContain("/bash cannot run while a response is being generated");
    expect(notices[1].text).toContain("/bash! cannot run while a response is being generated");
  });
});

describe("/bash and the shell guard", () => {
  it("does not run the command when the shell guard blocks the resolved shell, and says why", async () => {
    const { provider, session } = setup();
    vs.shellGuard.mockReturnValue({ kind: "block", reason: "not Git Bash" });

    await provider.executeCommandByLabel("/bash echo hi", SIDEBAR);

    expect(session.executeBash).not.toHaveBeenCalled();
    expect(vs.warning).toHaveBeenCalledWith("not Git Bash");
  });

  it("warns and runs the command when the shell guard only warns", async () => {
    const { provider, session } = setup();
    vs.shellGuard.mockReturnValue({ kind: "warn", reason: "allowed anyway" });

    await provider.executeCommandByLabel("/bash echo hi", SIDEBAR);

    expect(vs.warning).toHaveBeenCalledWith("allowed anyway");
    expect(session.executeBash).toHaveBeenCalledTimes(1);
  });

  it("asks the shell guard about the shell pi will really use", async () => {
    const { provider } = setup();
    provider.settingsManager = { getShellPath: () => "C:/tools/bash.exe" };

    await provider.executeCommandByLabel("/bash echo hi", SIDEBAR);

    const options = (vs.shellGuard.mock.calls[0] as unknown as any[])[0];
    expect(options.getEffectiveShellPath()).toBe("C:/tools/bash.exe");
  });
});

describe("/bash and the permission gate's dangerous commands", () => {
  it("asks first, with the gate's own wording, when the gate is on, and stops on No", async () => {
    vs.config = { "permissionGate.enabled": true };
    const { provider, session } = setup();
    provider.confirmViaWebView.mockResolvedValue("No");

    await provider.executeCommandByLabel("/bash rm -rf build", SIDEBAR);

    expect(provider.confirmViaWebView).toHaveBeenCalledWith(
      "[Session A] Dangerous command detected\n\nrm -rf build",
      ["Yes", "No"],
      undefined,
      "session-A",
    );
    expect(session.executeBash).not.toHaveBeenCalled();
  });

  it("runs the command after Yes, and does not ask for a harmless one", async () => {
    vs.config = { "permissionGate.enabled": true };
    const { provider, session } = setup();

    await provider.executeCommandByLabel("/bash sudo apt update", SIDEBAR);
    await provider.executeCommandByLabel("/bash ls", SIDEBAR);

    expect(provider.confirmViaWebView).toHaveBeenCalledTimes(1);
    expect(session.executeBash).toHaveBeenCalledTimes(2);
  });

  it("asks first when the prefix in front of the command is dangerous, showing both, and stops on No", async () => {
    vs.config = { "permissionGate.enabled": true };
    const { provider, session } = setup({
      settingsManager: { getShellCommandPrefix: () => "rm -rf ~/work" },
    });
    provider.confirmViaWebView.mockResolvedValue("No");

    await provider.executeCommandByLabel("/bash ls", SIDEBAR);

    expect(provider.confirmViaWebView).toHaveBeenCalledWith(
      "[Session A] Dangerous command detected\n\nrm -rf ~/work\nls",
      ["Yes", "No"],
      undefined,
      "session-A",
    );
    expect(session.executeBash).not.toHaveBeenCalled();
  });

  it("passes the command without the prefix to the run, which puts the prefix in front itself", async () => {
    vs.config = { "permissionGate.enabled": true };
    const { provider, session } = setup({
      settingsManager: { getShellCommandPrefix: () => "rm -rf ~/work" },
    });

    await provider.executeCommandByLabel("/bash ls", SIDEBAR);

    expect(session.executeBash.mock.calls[0]?.[0]).toBe("ls");
  });

  it("does not ask when the gate is off, as for the agent's own commands", async () => {
    const { provider, session } = setup();

    await provider.executeCommandByLabel("/bash rm -rf build", SIDEBAR);

    expect(provider.confirmViaWebView).not.toHaveBeenCalled();
    expect(session.executeBash).toHaveBeenCalledTimes(1);
  });
});

describe("/bash and the user_bash event", () => {
  it("sends the event with the command, the context flag and the cwd before anything runs", async () => {
    const { provider, session } = setup();

    await provider.executeCommandByLabel("/bash! echo hi", SIDEBAR);

    expect(session.extensionRunner.emitUserBash).toHaveBeenCalledWith({
      type: "user_bash",
      command: "echo hi",
      excludeFromContext: true,
      cwd: "/work",
    });
  });

  it("records the result an extension returns and runs nothing", async () => {
    const { provider, session } = setup();
    const result = { output: "from extension", exitCode: 0, cancelled: false, truncated: false };
    session.extensionRunner.emitUserBash.mockResolvedValue({ result });

    await provider.executeCommandByLabel("/bash echo hi", SIDEBAR);

    expect(session.executeBash).not.toHaveBeenCalled();
    expect(session.recordBashResult).toHaveBeenCalledWith("echo hi", result, {
      excludeFromContext: false,
    });
    expect(provider.pushMessages).toHaveBeenCalledTimes(1);
  });

  it("runs with the operations an extension returns", async () => {
    const { provider, session } = setup();
    const operations = { exec: vi.fn() };
    session.extensionRunner.emitUserBash.mockResolvedValue({ operations });

    await provider.executeCommandByLabel("/bash echo hi", SIDEBAR);

    expect(session.executeBash).toHaveBeenCalledWith("echo hi", undefined, {
      excludeFromContext: false,
      operations,
    });
  });

  it("does not fall back to a local run when a handler throws", async () => {
    const { provider, session } = setup();
    session.extensionRunner.emitUserBash.mockRejectedValue(new Error("handler failed"));

    await provider.executeCommandByLabel("/bash echo hi", SIDEBAR);

    expect(session.executeBash).not.toHaveBeenCalled();
    expect(session.recordBashResult).not.toHaveBeenCalled();
  });
});

describe("/bash in the command catalog and the slash guard", () => {
  it("lists /bash and /bash! as built-ins and does not call either unknown", () => {
    const { provider, session } = setup();

    const labels = provider.buildCommandCatalog(session).map((entry: any) => entry.label);

    expect(labels).toEqual(expect.arrayContaining(["/bash", "/bash!"]));
    expect(provider.isUnknownSlashCommand("/bash! ls", session)).toBeUndefined();
    expect(provider.isUnknownSlashCommand("/bash ls", session)).toBeUndefined();
    expect(provider.builtInOnlyToken("/bash! ls", session)).toBe("bash!");
  });

  it("does not turn other text that ends in ! after a slash into a command token", () => {
    const { provider, session } = setup();

    expect(provider.firstSlashToken("/wow! nice")).toBeUndefined();
    expect(provider.isUnknownSlashCommand("/wow! nice", session)).toBeUndefined();
    expect(provider.firstSlashToken("/bash! ls")).toBe("bash!");
  });
});

describe("! / !! typed in the input", () => {
  it("runs `! <command>` with the output in the context and `!! <command>` out of it", async () => {
    const { provider, session } = setup();
    provider.promptTracked = vi.fn(async () => {});

    await provider.handleSubmit({ kind: "submit", text: "! echo hi", origin: SIDEBAR });
    await provider.handleSubmit({ kind: "submit", text: "!!  cat secret.txt ", origin: SIDEBAR });

    expect(session.executeBash.mock.calls).toEqual([
      ["echo hi", undefined, { excludeFromContext: false, operations: undefined }],
      ["cat secret.txt", undefined, { excludeFromContext: true, operations: undefined }],
    ]);
    expect(provider.promptTracked).not.toHaveBeenCalled();
  });

  it.each([
    ["it runs", () => {}],
    [
      "the shell guard blocks it",
      () => vs.shellGuard.mockReturnValue({ kind: "block", reason: "x" }),
    ],
    ["the user answers No to the gate", () => (vs.config["permissionGate.enabled"] = true)],
  ])(
    "sends the surface its state back when `! <command>` ends (%s), so the input can send again",
    async (_case, arrange) => {
      arrange();
      const { provider } = setup();
      provider.confirmViaWebView = vi.fn(async () => "No");
      provider.pushState = vi.fn();

      await provider.handleSubmit({ kind: "submit", text: "! rm -rf build", origin: SIDEBAR });

      expect(provider.pushState).toHaveBeenCalledWith(
        { to: "surface", surfaceId: SIDEBAR },
        "session-A",
      );
    },
  );

  it("keeps pastes and prose as prompts: no space after the bang, bare !, bare !!", async () => {
    const { provider, session } = setup();
    provider.promptTracked = vi.fn(async (_session: unknown, prompt: string) => prompt);

    await provider.handleSubmit({ kind: "submit", text: "![alt](url.png)", origin: SIDEBAR });
    await provider.handleSubmit({ kind: "submit", text: "!important note", origin: SIDEBAR });
    await provider.handleSubmit({ kind: "submit", text: "!", origin: SIDEBAR });
    await provider.handleSubmit({ kind: "submit", text: "!! ", origin: SIDEBAR });

    expect(session.executeBash).not.toHaveBeenCalled();
    expect(provider.promptTracked.mock.calls.map((call: any[]) => call[1])).toEqual([
      "![alt](url.png)",
      "!important note",
      "!",
      "!! ",
    ]);
  });

  it("refuses `!` on the steer path like /bash, with the same notice", async () => {
    const { provider, session } = setup({ steer: vi.fn(async () => {}) });

    await provider.enqueueUserMessage("! echo hi", "steer", SIDEBAR);

    expect(session.executeBash).not.toHaveBeenCalled();
    expect(session.steer).not.toHaveBeenCalled();
    const notice = provider.postEvent.mock.calls[0][1];
    expect(notice.kind).toBe("notice");
    expect(notice.text).toContain("cannot run while a response is being generated");
    expect(notice.text).toContain("Input: ! echo hi");
  });
});

describe("a path the @ completion wrote at the start of the input", () => {
  const paths = ["./!date", '"./! notes.md"', '"/export"', "/ws/a.ts", "/tmp/", "src/a.ts"];

  it.each(paths)(
    "sends %j as a prompt: no shell command and no unknown-command refusal",
    async (text) => {
      const { provider, session } = setup();
      provider.promptTracked = vi.fn(async (_session: unknown, prompt: string) => prompt);

      await provider.handleSubmit({ kind: "submit", text, origin: SIDEBAR });

      expect(session.executeBash).not.toHaveBeenCalled();
      expect(provider.promptTracked.mock.calls.map((call: any[]) => call[1])).toEqual([text]);
      expect(provider.isUnknownSlashCommand(text, session)).toBeUndefined();
    },
  );

  it.each(paths)("queues %j on the steer path without a notice", async (text) => {
    const { provider, session } = setup({ steer: vi.fn(async () => {}) });

    await provider.enqueueUserMessage(text, "steer", SIDEBAR);

    expect(session.executeBash).not.toHaveBeenCalled();
    expect(session.steer).toHaveBeenCalledTimes(1);
    expect(provider.postEvent.mock.calls.some((call: any[]) => call[1].kind === "notice")).toBe(
      false,
    );
  });

  it("is told apart from the forms it replaces: `! notes.md` runs a shell command and an unknown /name is refused", async () => {
    const { provider, session } = setup();
    provider.promptTracked = vi.fn(async () => {});

    await provider.handleSubmit({ kind: "submit", text: "! notes.md", origin: SIDEBAR });

    expect(session.executeBash).toHaveBeenCalledTimes(1);
    expect(provider.isUnknownSlashCommand("/nosuchcmd", session)).toBe("nosuchcmd");
  });
});
