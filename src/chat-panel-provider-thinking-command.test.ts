import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore, fauxProvider } from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "@earendil-works/pi-coding-agent";
import { createSessionExtUiCache } from "./ui-routing.ts";
import { boundComposerCommand } from "./composer-test-helpers.ts";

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

const ORIGIN = "surface-1";
const EDITOR_ORIGIN = "editor-1";

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "thinking-command-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function openSession(options: {
  reasoning: boolean;
  editorSurfaceOfAnotherSession?: boolean;
}) {
  const faux = fauxProvider({
    provider: "faux",
    models: [{ id: "model-under-test", reasoning: options.reasoning }],
  });
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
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
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(cwd),
    model: faux.getModel(),
  });
  if (options.reasoning) session.setThinkingLevel("low");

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
  provider.surfaces.set(ORIGIN, {
    id: ORIGIN,
    kind: "sidebar",
    host: { webview: { postMessage: vi.fn() } },
    subscriptions: [],
    initSeen: false,
  });
  provider.sidebarSurfaceId = ORIGIN;

  let other: typeof session | undefined;
  if (options.editorSurfaceOfAnotherSession) {
    other = (
      await createAgentSessionFromServices({
        services,
        sessionManager: SessionManager.inMemory(cwd),
        model: faux.getModel(),
      })
    ).session;
    other.setThinkingLevel("low");
    provider.sessionTabRegistry.sessionRegistry.set(other.sessionId, {
      sessionId: other.sessionId,
      tabId: `tab-${other.sessionId}`,
      session: other,
      uiCache: createSessionExtUiCache(),
      pendingToolCallIds: new Set<string>(),
    });
    provider.surfaces.set(EDITOR_ORIGIN, {
      id: EDITOR_ORIGIN,
      kind: "editor",
      sessionId: other.sessionId,
      host: { webview: { postMessage: vi.fn() } },
      subscriptions: [],
      initSeen: false,
    });
  }

  for (const tabbed of [session, other]) {
    if (!tabbed) continue;
    provider.sessionTabRegistry.openTabs.push({
      tabId: `tab-${tabbed.sessionId}`,
      sessionId: tabbed.sessionId,
      sessionPath: "",
      name: tabbed.sessionId,
    });
  }

  const posted: Array<[any, any]> = [];
  provider.postEvent = (target: any, event: any) => posted.push([target, event]);
  provider.pushState = vi.fn();
  provider.sessionTabRegistry.saveSettingsToCurrentTab = vi.fn();
  const saveSettingsForSession = vi.spyOn(provider.sessionTabRegistry, "saveSettingsForSession");
  provider.authModelController.sendModelList = vi.fn();
  const setThinkingLevel = vi.spyOn(session, "setThinkingLevel");
  const prompt = vi.spyOn(session, "prompt").mockResolvedValue(undefined);

  return {
    provider,
    session,
    other,
    posted,
    setThinkingLevel,
    saveSettingsForSession,
    savedThinkingLevel: (target: { sessionId: string }) =>
      provider.sessionTabRegistry.tabs.find((tab: any) => tab.sessionId === target.sessionId)
        ?.thinkingLevel,
    prompt,
    faults: () =>
      posted.filter(([, event]) => event.kind === "fault").map(([, event]) => event.error),
  };
}

describe("/thinking <level>", () => {
  it("sets the level of the session the command came from, whatever the case of the typed level", async () => {
    const { provider, session, setThinkingLevel, saveSettingsForSession } = await openSession({
      reasoning: true,
    });

    await provider.executeCommandByLabel("/thinking HIGH", ORIGIN);

    expect(setThinkingLevel).toHaveBeenCalledTimes(1);
    expect(setThinkingLevel).toHaveBeenCalledWith("high");
    expect(session.thinkingLevel).toBe("high");
    expect(saveSettingsForSession).toHaveBeenCalledTimes(1);
    expect(saveSettingsForSession).toHaveBeenCalledWith(session);
    expect(provider.pushState).toHaveBeenCalledWith(
      { to: "session", sessionId: session.sessionId },
      session.sessionId,
    );
  });

  it("applies the level to the session the command came from, not to the active one", async () => {
    const { provider, session, other } = await openSession({
      reasoning: true,
      editorSurfaceOfAnotherSession: true,
    });

    await provider.executeCommandByLabel("/thinking high", EDITOR_ORIGIN);

    expect(other!.thinkingLevel).toBe("high");
    expect(session.thinkingLevel).toBe("low");
    expect(provider.pushState).toHaveBeenCalledWith(
      { to: "session", sessionId: other!.sessionId },
      other!.sessionId,
    );
  });

  it("is what an exec_command message from the WebView runs", async () => {
    const { provider, session } = await openSession({ reasoning: true });

    await provider.handleCommand({
      kind: "exec_command",
      label: "/thinking minimal",
      origin: ORIGIN,
    });

    expect(session.thinkingLevel).toBe("minimal");
  });

  it("refuses a level the model does not offer, names the levels it does, and leaves the session alone", async () => {
    const { provider, session, setThinkingLevel, faults, prompt } = await openSession({
      reasoning: true,
    });

    await provider.executeCommandByLabel("/thinking ultra", ORIGIN);
    await provider.executeCommandByLabel("/thinking xhigh", ORIGIN);

    expect(faults()).toEqual([
      'Unknown thinking level "ultra". Available levels: off, minimal, low, medium, high.',
      'Unknown thinking level "xhigh". Available levels: off, minimal, low, medium, high.',
    ]);
    expect(setThinkingLevel).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(session.thinkingLevel).toBe("low");
    expect(provider.pushState).not.toHaveBeenCalled();
  });

  it("offers only off to a model that cannot think", async () => {
    const { provider, session, setThinkingLevel, faults } = await openSession({ reasoning: false });

    await provider.executeCommandByLabel("/thinking high", ORIGIN);

    expect(faults()).toEqual(['Unknown thinking level "high". Available levels: off.']);
    expect(setThinkingLevel).not.toHaveBeenCalled();
    expect(session.thinkingLevel).toBe("off");
  });

  it("keeps the toolbar picker's set_thinking working", async () => {
    const { provider, session, saveSettingsForSession } = await openSession({ reasoning: true });

    await provider.handleCommand({ kind: "set_thinking", level: "medium", origin: ORIGIN });

    expect(session.thinkingLevel).toBe("medium");
    expect(saveSettingsForSession).toHaveBeenCalledTimes(1);
    expect(saveSettingsForSession).toHaveBeenCalledWith(session);
    expect(provider.pushState).toHaveBeenCalledTimes(1);
  });

  it.each(["/thinking high", "set_thinking"])(
    "stores the level on the tab of the session it was applied to when the command came from another session (%s)",
    async (route) => {
      const { provider, session, other, saveSettingsForSession, savedThinkingLevel } =
        await openSession({ reasoning: true, editorSurfaceOfAnotherSession: true });

      if (route === "set_thinking") {
        await provider.handleCommand({
          kind: "set_thinking",
          level: "high",
          origin: EDITOR_ORIGIN,
        });
      } else {
        await provider.executeCommandByLabel(route, EDITOR_ORIGIN);
      }

      expect(other!.thinkingLevel).toBe("high");
      expect(saveSettingsForSession).toHaveBeenCalledWith(other);
      expect(savedThinkingLevel(other!)).toBe("high");
      expect(savedThinkingLevel(session)).toBeUndefined();
      expect(provider.sessionTabRegistry.saveSettingsToCurrentTab).not.toHaveBeenCalled();
    },
  );
});

describe("edit and resend of a command that only pi-studio runs", () => {
  async function editedEntry(options: Parameters<typeof openSession>[0]) {
    const opened = await openSession(options);
    const entryId = opened.session.sessionManager.appendMessage({
      role: "user",
      content: "first words",
      timestamp: Date.now(),
    });
    const navigate = vi.spyOn(opened.provider, "handleTreeNavigate").mockResolvedValue(true);
    const resend = (text: string) =>
      opened.provider.handleEditAndResend({
        kind: "edit_and_resend",
        entryId,
        text,
        origin: ORIGIN,
      });
    return { ...opened, navigate, resend };
  }

  it.each(["/thinking high", "/new", "/copy"])(
    "refuses %s before the session tree moves and sends nothing to the model",
    async (text) => {
      const { session, faults, navigate, prompt, resend } = await editedEntry({ reasoning: true });

      await resend(text);

      expect(faults()).toEqual([
        `${text.split(" ")[0]} is a pi-studio command and can't be resent from an edited message.`,
      ]);
      expect(navigate).not.toHaveBeenCalled();
      expect(prompt).not.toHaveBeenCalled();
      expect(session.thinkingLevel).toBe("low");
    },
  );

  it("still moves the tree and sends an edited message that is plain text", async () => {
    const { faults, navigate, prompt, resend } = await editedEntry({ reasoning: true });

    await resend("second words");

    expect(faults()).toEqual([]);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(prompt.mock.calls[0]?.[0]).toBe("second words");
  });

  it("still names an unknown command as unknown", async () => {
    const { faults, navigate, prompt, resend } = await editedEntry({ reasoning: true });

    await resend("/not-a-command");

    expect(faults()).toEqual([
      "Unknown command: /not-a-command. Type /help to see available commands.",
    ]);
    expect(navigate).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
  });
});

describe("/thinking with no level", () => {
  it("lists the levels of the model in a picker, marks the current one, and applies the choice", async () => {
    const { provider, session, setThinkingLevel, prompt } = await openSession({ reasoning: true });
    provider.selectViaWebView = vi.fn(async () => "medium");

    await provider.executeCommandByLabel("/thinking", ORIGIN);

    expect(provider.selectViaWebView).toHaveBeenCalledTimes(1);
    expect(provider.selectViaWebView).toHaveBeenCalledWith(
      "thinking",
      "Thinking level",
      [
        { id: "off", label: "off" },
        { id: "minimal", label: "minimal" },
        { id: "low", label: "low", description: "current" },
        { id: "medium", label: "medium" },
        { id: "high", label: "high" },
      ],
      undefined,
      session.sessionId,
    );
    expect(setThinkingLevel).toHaveBeenCalledWith("medium");
    expect(session.thinkingLevel).toBe("medium");
    expect(prompt).not.toHaveBeenCalled();
  });

  it("opens the picker for the session the command came from", async () => {
    const { provider, session, other } = await openSession({
      reasoning: true,
      editorSurfaceOfAnotherSession: true,
    });
    provider.selectViaWebView = vi.fn(async () => "minimal");

    await provider.executeCommandByLabel("/thinking", EDITOR_ORIGIN);

    expect(provider.selectViaWebView.mock.calls[0]?.[4]).toBe(other!.sessionId);
    expect(other!.thinkingLevel).toBe("minimal");
    expect(session.thinkingLevel).toBe("low");
  });

  it("changes nothing when the picker is dismissed", async () => {
    const { provider, session, setThinkingLevel } = await openSession({ reasoning: true });
    provider.selectViaWebView = vi.fn(async () => null);

    await provider.executeCommandByLabel("/thinking", ORIGIN);

    expect(provider.selectViaWebView).toHaveBeenCalledTimes(1);
    expect(setThinkingLevel).not.toHaveBeenCalled();
    expect(session.thinkingLevel).toBe("low");
    expect(provider.pushState).not.toHaveBeenCalled();
  });
});

describe("what the host does with commands the WebView no longer or newly routes", () => {
  it("lists /thinking as a built-in command of pi-studio's own, so the unknown-command guard lets it through", async () => {
    const { provider, session } = await openSession({ reasoning: true });

    const listed = provider
      .buildCommandCatalog(session)
      .filter((c: any) => c.label === "/thinking");

    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ category: "built-in" });
    expect(listed[0].isExtension).toBeUndefined();
    expect(provider.isUnknownSlashCommand("/thinking high", session)).toBeUndefined();
    expect(provider.builtInOnlyToken("/thinking high", session)).toBe("thinking");
  });

  it("answers /scoped-models with an Unknown command error, without a model picker or a model change", async () => {
    const { provider, session, faults, prompt } = await openSession({ reasoning: true });
    const model = session.model;

    expect(provider.isUnknownSlashCommand("/scoped-models", session)).toBe("scoped-models");
    expect(provider.isUnknownSlashCommand("/model", session)).toBeUndefined();
    await provider.handleCommand(
      boundComposerCommand(provider, { kind: "submit", text: "/scoped-models", origin: ORIGIN }),
    );
    await provider.executeCommandByLabel("/scoped-models", ORIGIN);

    expect(faults()).toEqual([
      "Unknown command: /scoped-models. Type /help to see available commands.\nInput: /scoped-models",
      "Unknown command: /scoped-models. Type /help to see available commands.\nInput: /scoped-models",
    ]);
    expect(provider.authModelController.sendModelList).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(session.model).toBe(model);
  });
});
