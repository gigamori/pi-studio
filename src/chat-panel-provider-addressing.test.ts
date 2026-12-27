import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createSessionExtUiCache } from "./ui-routing.ts";
import { boundComposerCommand } from "./composer-test-helpers.ts";

const config = vi.hoisted(() => ({ taskflow: undefined as boolean | undefined }));
let capturedBridge: any;
vi.mock("./extension-ui-context.ts", () => ({
  createExtensionUIContext: (bridge: any) => {
    capturedBridge = bridge;
    return {};
  },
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
    getConfiguration: () => ({
      get: (key: string) => (key === "taskflow.enabled" ? config.taskflow : undefined),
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
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: { list: vi.fn(async () => []) },
  SettingsManager: { create: () => ({}) },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: vi.fn(async () => ({})),
  getAgentDir: () => "",
  collectEntriesForBranchSummary: () => [],
  generateBranchSummary: async () => ({}),
  convertToLlm: (messages: unknown[]) => messages,
  serializeConversation: () => "serialized conversation",
}));
vi.mock("./project-trust.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./project-trust.ts")>()),
  getProjectTrust: () => false,
  getStoredProjectTrust: () => null,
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

const { ChatPanelProvider, PALETTE_ORIGIN } = await import("./chat-panel-provider.ts");
const { SessionManager, createAgentSessionFromServices } =
  await import("@earendil-works/pi-coding-agent");
const { CheckpointManager } = await import("./checkpoint-manager.ts");
const { runWithOrigin } = await import("./core/origin-context.ts");
const { permissionGateExtension } = await import("./extensions/permission-gate.ts");
const { handoffExtension } = await import("./extensions/handoff.ts");
const { createExtensionUIContext: realExtensionUIContext, withDialogLink } = await vi.importActual<
  typeof import("./extension-ui-context.ts")
>("./extension-ui-context.ts");

vi.setConfig({ testTimeout: 30_000 });

function stubSessionFileExists(): void {
  const access = vi.spyOn(fs.promises, "access").mockResolvedValue(undefined);
  onTestFinished(() => access.mockRestore());
}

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
    globalState: {
      get: (_key: string, def?: unknown) => def,
      update: () => Promise.resolve(),
    },
    subscriptions: [],
    extensionUri: { fsPath: "/ext" },
  };
}

function makeProvider(): any {
  return new (ChatPanelProvider as any)({ fsPath: "/ext" }, makeContext());
}

function attachFakeSurface(
  provider: any,
  opts: {
    id?: string;
    kind?: "sidebar" | "editor";
    sessionId?: string;
    panelActive?: boolean;
  } = {},
): { id: string; postMessage: ReturnType<typeof vi.fn> } {
  const id = opts.id ?? "surface-current";
  const kind = opts.kind ?? "sidebar";
  const postMessage = vi.fn();
  const surface: any = {
    id,
    host: { webview: { postMessage } },
    subscriptions: [],
    initSeen: false,
    kind,
  };
  if (kind === "editor") {
    surface.sessionId = opts.sessionId ?? "session-active";
    surface.panelActive = opts.panelActive ?? false;
  }
  provider.surfaces.set(id, surface);
  if (kind === "sidebar") provider.sidebarSurfaceId = id;
  if (kind === "editor") provider.editorSurfaceBySession.set(surface.sessionId, id);
  return { id, postMessage };
}

describe("isAddressed", () => {
  it("session target is true for the active session id and false otherwise", () => {
    const provider = makeProvider();
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";

    expect(provider.isAddressed({ to: "session", sessionId: "session-active" })).toBe(true);
    expect(provider.isAddressed({ to: "session", sessionId: "session-other" })).toBe(false);
  });

  it("surface target is true for a live surface id and false otherwise", () => {
    const provider = makeProvider();
    attachFakeSurface(provider, { id: "surface-current" });

    expect(provider.isAddressed({ to: "surface", surfaceId: "surface-current" })).toBe(true);
    expect(provider.isAddressed({ to: "surface", surfaceId: "surface-other" })).toBe(false);
  });

  it("activeSurface target is always true", () => {
    const provider = makeProvider();

    expect(provider.isAddressed({ to: "activeSurface" })).toBe(true);
  });
});

describe("deliver", () => {
  it("does not post and warns once when the surface target does not match any live surface", () => {
    const provider = makeProvider();
    const { postMessage } = attachFakeSurface(provider, { id: "surface-current" });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    provider.deliver({ to: "surface", surfaceId: "surface-other" }, { kind: "run_start" });

    expect(postMessage).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it("S2: does not throw for any target variant with zero surfaces, and warns only for the id-addressed target that matches nothing", () => {
    const provider = makeProvider();
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(() => provider.deliver({ to: "activeSurface" }, { kind: "run_start" })).not.toThrow();
    expect(() =>
      provider.deliver({ to: "session", sessionId: "session-active" }, { kind: "run_start" }),
    ).not.toThrow();
    expect(() =>
      provider.deliver({ to: "surface", surfaceId: "surface-current" }, { kind: "run_start" }),
    ).not.toThrow();

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith("[deliver] not addressed: surface run_start");
    warnSpy.mockRestore();
  });

  it("S1: sidebar + 2 editor surfaces are all live; deliver({to:'surface', id}) reaches only that one surface's webview", () => {
    const provider = makeProvider();
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editor1 = attachFakeSurface(provider, {
      id: "surface-editor-1",
      kind: "editor",
      sessionId: "session-1",
    });
    const editor2 = attachFakeSurface(provider, {
      id: "surface-editor-2",
      kind: "editor",
      sessionId: "session-2",
    });

    provider.deliver({ to: "surface", surfaceId: "surface-editor-2" }, { kind: "run_start" });

    expect(editor2.postMessage).toHaveBeenCalledTimes(1);
    expect(editor1.postMessage).not.toHaveBeenCalled();
    expect(sidebar.postMessage).not.toHaveBeenCalled();
  });
});

describe("deliver undelivered-fault sink", () => {
  it("reports an undelivered fault to the injected sink when no surface displays the target session", () => {
    const provider = makeProvider();
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const sink = vi.fn();
    provider.onUndeliveredFault = sink;

    provider.deliver({ to: "session", sessionId: "session-bg" }, { kind: "fault", error: "boom" });

    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink).toHaveBeenCalledWith("session-bg", "boom");
  });

  it("does not report when a surface displays the target session, and the fault reaches that surface", () => {
    const provider = makeProvider();
    const { postMessage } = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const sink = vi.fn();
    provider.onUndeliveredFault = sink;

    provider.deliver(
      { to: "session", sessionId: "session-active" },
      { kind: "fault", error: "boom" },
    );

    expect(sink).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ kind: "fault", error: "boom" });
  });

  it("does not report a dropped non-fault event", () => {
    const provider = makeProvider();
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const sink = vi.fn();
    provider.onUndeliveredFault = sink;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    provider.deliver({ to: "session", sessionId: "session-bg" }, { kind: "run_start" });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(sink).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("does not report a dropped fault addressed to a surface that no longer exists", () => {
    const provider = makeProvider();
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const sink = vi.fn();
    provider.onUndeliveredFault = sink;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    provider.deliver(
      { to: "surface", surfaceId: "surface-gone" },
      { kind: "fault", error: "boom" },
    );

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(sink).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe("deliver({to:'sessionIfShown'})", () => {
  it("delivers a tool checkpoint map to the faces showing that session", () => {
    const provider = makeProvider();
    const editor = attachFakeSurface(provider, {
      id: "surface-editor",
      kind: "editor",
      sessionId: "session-background",
    });

    provider.deliver(
      { to: "sessionIfShown", sessionId: "session-background" },
      { kind: "tool_checkpoint_map", map: {} },
    );

    expect(editor.postMessage).toHaveBeenCalledTimes(1);
  });

  it("drops a tool checkpoint map for a session with no face without warning", () => {
    const provider = makeProvider();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    provider.deliver(
      { to: "sessionIfShown", sessionId: "session-nowhere" },
      { kind: "tool_checkpoint_map", map: {} },
    );
    expect(warnSpy).not.toHaveBeenCalled();

    provider.deliver(
      { to: "session", sessionId: "session-nowhere" },
      { kind: "tool_checkpoint_map", map: {} },
    );
    expect(warnSpy).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
  });
});

describe("buildSessionUiContext dispatcher isActive re-keying", () => {
  it("drops a non-active session's chunk_delta and warns once per kind", () => {
    const provider = makeProvider();
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const { postMessage } = attachFakeSurface(provider);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    provider.buildSessionUiContext("session-other", createSessionExtUiCache());
    capturedBridge.postEvent({ kind: "chunk_delta", message: {}, delta: {} });
    capturedBridge.postEvent({ kind: "chunk_delta", message: {}, delta: {} });

    expect(postMessage).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it("delivers inject_text from a non-active session to the face that shows it, not to the active session's face", () => {
    const provider = makeProvider();
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editor = attachFakeSurface(provider, {
      id: "surface-editor",
      kind: "editor",
      sessionId: "session-other",
    });
    provider.lastActiveSurfaceId = sidebar.id;

    provider.buildSessionUiContext("session-other", createSessionExtUiCache());
    capturedBridge.postEvent({ kind: "inject_text", text: "seeded" });

    expect(editor.postMessage.mock.calls).toEqual([[{ kind: "inject_text", text: "seeded" }]]);
    expect(sidebar.postMessage).not.toHaveBeenCalled();
  });

  it("drops inject_text from a session no face shows, with one warn", () => {
    const provider = makeProvider();
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      provider.buildSessionUiContext("session-other", createSessionExtUiCache());
      capturedBridge.postEvent({ kind: "inject_text", text: "seeded" });
      capturedBridge.postEvent({ kind: "inject_text", text: "seeded again" });

      expect(sidebar.postMessage).not.toHaveBeenCalled();
      const warned = warnSpy.mock.calls.filter((call) => String(call[0]).includes("inject_text"));
      expect(warned).toHaveLength(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  function attachBrowserPage(provider: any, sessionId: string) {
    const post = vi.fn();
    const page: any = {
      id: "browser-1",
      kind: "browser",
      sessionId,
      host: { post, showTab: vi.fn(), setTitle: vi.fn(), close: vi.fn() },
      subscriptions: [],
      initSeen: false,
    };
    provider.surfaces.set(page.id, page);
    provider.indexBrowserSurface(page);
    return { id: page.id as string, post };
  }

  it("delivers inject_text to the browser page a command came from while it shows the session, not to the sidebar showing it too", () => {
    const provider = makeProvider();
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const page = attachBrowserPage(provider, "session-active");
    provider.lastActiveSurfaceId = sidebar.id;
    provider.buildSessionUiContext("session-active", createSessionExtUiCache());

    runWithOrigin({ surfaceId: page.id, sessionId: "session-active", fromBrowser: true }, () =>
      capturedBridge.postEvent({ kind: "inject_text", text: "from the page" }),
    );
    capturedBridge.postEvent({ kind: "inject_text", text: "no origin" });

    expect(page.post.mock.calls).toEqual([[{ kind: "inject_text", text: "from the page" }]]);
    expect(sidebar.postMessage.mock.calls).toEqual([[{ kind: "inject_text", text: "no origin" }]]);
  });

  it("does not deliver inject_text to the origin face when that face shows another session", () => {
    const provider = makeProvider();
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editor = attachFakeSurface(provider, {
      id: "surface-editor",
      kind: "editor",
      sessionId: "session-other",
    });
    provider.lastActiveSurfaceId = editor.id;
    provider.buildSessionUiContext("session-active", createSessionExtUiCache());

    runWithOrigin({ surfaceId: editor.id, sessionId: "session-other" }, () =>
      capturedBridge.postEvent({ kind: "inject_text", text: "for session-active" }),
    );

    expect(editor.postMessage).not.toHaveBeenCalled();
    expect(sidebar.postMessage.mock.calls).toEqual([
      [{ kind: "inject_text", text: "for session-active" }],
    ]);
  });
});

describe("buildSessionUiContext dispatcher routes session-state to the faces showing the session (B4)", () => {
  function registerSession(
    provider: any,
    sessionId: string,
    opts: { active?: boolean } = {},
  ): { uiCache: ReturnType<typeof createSessionExtUiCache> } {
    const uiCache = createSessionExtUiCache();
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: { sessionId, prompt: vi.fn().mockResolvedValue(undefined) },
      uiCache,
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return { uiCache };
  }

  it("P1: a status of a non-active session reaches the editor face that shows it, not the sidebar", () => {
    const provider = makeProvider();
    registerSession(provider, "session-2", { active: true });
    const one = registerSession(provider, "session-1");
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editor = attachFakeSurface(provider, {
      id: "surface-E",
      kind: "editor",
      sessionId: "session-1",
    });

    provider.buildSessionUiContext("session-1", one.uiCache);
    capturedBridge.postEvent({ kind: "ext_status", key: "k", text: "waiting" });

    expect(editor.postMessage).toHaveBeenCalledTimes(1);
    expect(editor.postMessage).toHaveBeenCalledWith({
      kind: "ext_status",
      key: "k",
      text: "waiting",
    });
    expect(sidebar.postMessage).not.toHaveBeenCalled();
  });

  it("P2: the active session's status reaches the sidebar even when the last-focused face shows another session", () => {
    const provider = makeProvider();
    const two = registerSession(provider, "session-2", { active: true });
    registerSession(provider, "session-1");
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editor = attachFakeSurface(provider, {
      id: "surface-E",
      kind: "editor",
      sessionId: "session-1",
    });
    provider.lastActiveSurfaceId = "surface-E";

    provider.buildSessionUiContext("session-2", two.uiCache);
    capturedBridge.postEvent({ kind: "ext_status", key: "k", text: "active status" });

    expect(sidebar.postMessage).toHaveBeenCalledTimes(1);
    expect(sidebar.postMessage).toHaveBeenCalledWith({
      kind: "ext_status",
      key: "k",
      text: "active status",
    });
    expect(editor.postMessage).not.toHaveBeenCalled();
  });

  it("P3: a status reaches both faces exactly once when the sidebar and an editor face show the same session", () => {
    const provider = makeProvider();
    const one = registerSession(provider, "session-1", { active: true });
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editor = attachFakeSurface(provider, {
      id: "surface-E",
      kind: "editor",
      sessionId: "session-1",
    });
    provider.lastActiveSurfaceId = "surface-E";

    provider.buildSessionUiContext("session-1", one.uiCache);
    capturedBridge.postEvent({ kind: "ext_status", key: "k", text: "both" });

    expect(sidebar.postMessage).toHaveBeenCalledTimes(1);
    expect(editor.postMessage).toHaveBeenCalledTimes(1);
  });

  it("P4: a status posted while no face shows the session waits in the cache and reaches the init of a face that then shows it", async () => {
    const provider = makeProvider();
    const two = registerSession(provider, "session-2", { active: true });
    const one = registerSession(provider, "session-1");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    provider.buildSessionUiContext("session-2", two.uiCache);
    capturedBridge.postEvent({ kind: "ext_status", key: "k", text: "status of 2" });
    provider.buildSessionUiContext("session-1", one.uiCache);
    capturedBridge.postEvent({ kind: "ext_status", key: "k", text: "status of 1" });

    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();

    const editor = attachFakeSurface(provider, {
      id: "surface-E",
      kind: "editor",
      sessionId: "session-1",
    });
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
    provider.projectSelector.loadProjectIndex = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.restoreProjectFromState = vi.fn();
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    vi.spyOn(provider, "pushCommandList").mockImplementation(() => {});
    vi.spyOn(provider, "pushUiConfig").mockImplementation(() => {});
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});

    await provider.commandRoutes.init({ kind: "init", origin: "surface-E" });

    const statuses = editor.postMessage.mock.calls
      .map((call: any[]) => call[0])
      .filter((m: any) => m.kind === "ext_status");
    expect(statuses).toEqual([{ kind: "ext_status", key: "k", text: "status of 1" }]);
  });

  it("P5: retargeting a face to the active session clears the old session's keys, replays the new one, and later posts to the old session do not reach it", () => {
    const provider = makeProvider();
    const three = registerSession(provider, "session-3", { active: true });
    three.uiCache.extStatus.set("m", "status of 3");
    const one = registerSession(provider, "session-1");
    one.uiCache.extStatus.set("k", "status of 1");
    const editor = attachFakeSurface(provider, {
      id: "surface-E",
      kind: "editor",
      sessionId: "session-1",
    });
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    vi.spyOn(provider, "syncSurfaceTitles").mockImplementation(() => {});
    vi.spyOn(provider.sessionTabRegistry, "pushTabs").mockImplementation(() => {});
    provider.projectSelector.restoreProjectFromState = vi.fn();

    provider.followOriginAndRepaint(
      provider.sessionTabRegistry.sessionRegistry.get("session-1"),
      one.uiCache,
      { sessionId: "session-3" },
      true,
    );

    const statuses = () =>
      editor.postMessage.mock.calls
        .map((call: any[]) => call[0])
        .filter((m: any) => m.kind === "ext_status");
    expect(statuses()).toEqual([
      { kind: "ext_status", key: "k", text: undefined },
      { kind: "ext_status", key: "m", text: "status of 3" },
    ]);

    provider.buildSessionUiContext("session-1", one.uiCache);
    capturedBridge.postEvent({ kind: "ext_status", key: "k2", text: "late" });

    expect(statuses()).toHaveLength(2);
  });

  it("P6: switching the tab clears the outgoing session's keys and replays the switched-to one on both faces", () => {
    const provider = makeProvider();
    const two = registerSession(provider, "session-2", { active: true });
    const one = registerSession(provider, "session-1");
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editor = attachFakeSurface(provider, {
      id: "surface-E",
      kind: "editor",
      sessionId: "session-1",
    });

    provider.buildSessionUiContext("session-2", two.uiCache);
    capturedBridge.postEvent({ kind: "ext_status", key: "k2", text: "status of 2" });
    provider.buildSessionUiContext("session-1", one.uiCache);
    capturedBridge.postEvent({ kind: "ext_status", key: "k1", text: "status of 1" });

    vi.spyOn(provider, "pushState").mockImplementation(() => {});
    vi.spyOn(provider, "pushMessages").mockImplementation(() => {});
    vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});
    vi.spyOn(provider, "syncSurfaceTitles").mockImplementation(() => {});
    provider.projectSelector.restoreProjectFromState = vi.fn();

    (provider.sessionTabRegistry as any).setActiveTab("session-1");

    const fold = (face: { postMessage: ReturnType<typeof vi.fn> }): Map<string, string> => {
      const state = new Map<string, string>();
      for (const call of face.postMessage.mock.calls as any[][]) {
        const m = call[0];
        if (m.kind !== "ext_status") continue;
        if (m.text === undefined) state.delete(m.key);
        else state.set(m.key, m.text);
      }
      return state;
    };
    expect(fold(sidebar)).toEqual(new Map([["k1", "status of 1"]]));
    expect(fold(editor)).toEqual(new Map([["k1", "status of 1"]]));
  });
});

describe("buildSessionUiContext dialog abort wiring", () => {
  const items = [{ id: "a", label: "A" }];

  function mount() {
    const provider = makeProvider();
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const { postMessage } = attachFakeSurface(provider);
    provider.buildSessionUiContext("session-active", createSessionExtUiCache());
    const posted = () => postMessage.mock.calls.map((call: any[]) => call[0]);
    return { posted };
  }

  it("closes a select picker by id and resolves it null when the caller's signal aborts", async () => {
    const { posted } = mount();
    const controller = new AbortController();

    const answer = capturedBridge.selectViaWebView("pick", "Title", items, controller.signal);
    const opened = posted().find((m: any) => m.kind === "item_list");
    controller.abort();

    await expect(answer).resolves.toBeNull();
    expect(posted().filter((m: any) => m.kind === "dismiss_dialog")).toEqual([
      { kind: "dismiss_dialog", dialogId: opened.pickerId },
    ]);
  });

  it("closes a confirm dialog by id and resolves it null when the caller's signal aborts", async () => {
    const { posted } = mount();
    const controller = new AbortController();

    const answer = capturedBridge.confirmViaWebView("Proceed?", ["Yes", "No"], controller.signal);
    const opened = posted().find((m: any) => m.kind === "confirm");
    controller.abort();

    await expect(answer).resolves.toBeNull();
    expect(posted().filter((m: any) => m.kind === "dismiss_dialog")).toEqual([
      { kind: "dismiss_dialog", dialogId: opened.confirmId },
    ]);
  });

  it("leaves a select picker open while its signal has not aborted", async () => {
    const { posted } = mount();
    const controller = new AbortController();

    void capturedBridge.selectViaWebView("pick", "Title", items, controller.signal);

    expect(posted().filter((m: any) => m.kind === "dismiss_dialog")).toEqual([]);
  });
});

describe("buildSessionUiContext dialog label", () => {
  function mount(tabName: string) {
    const provider = makeProvider();
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    (provider.sessionTabRegistry as any).openTabs = [
      { tabId: "tab-1", sessionId: "session-active", sessionPath: "", name: tabName },
    ];
    const { postMessage } = attachFakeSurface(provider);
    provider.buildSessionUiContext("session-active", createSessionExtUiCache());
    const ui = realExtensionUIContext(capturedBridge);
    const posted = (kind: string) =>
      postMessage.mock.calls.map((call: any[]) => call[0]).filter((m: any) => m.kind === kind);
    return { ui, confirms: () => posted("confirm"), inputs: () => posted("input") };
  }

  it("puts the link given with an input dialog on what the face gets", async () => {
    const { ui, inputs } = mount("Link demo");
    const url = "https://auth.example.com/authorize";

    void ui.input("Paste the URL", undefined, withDialogLink(undefined, url));

    await vi.waitFor(() => expect(inputs()).toHaveLength(1));
    expect(inputs()[0]).toMatchObject({ message: "[Link demo] Paste the URL", link: { url } });
  });

  it.each([
    ["a named session", "Gate demo", "Gate demo"],
    ["a session without a name", "Please dis", undefined],
  ])(
    "puts the tab's name once before the Permission Gate's title for %s",
    async (_l, tabName, sessionName) => {
      const { ui, confirms } = mount(tabName);
      const handlers: Record<string, any> = {};
      permissionGateExtension({
        on: (evt: string, handler: any) => {
          handlers[evt] = handler;
        },
        getSettings: () => ({}),
      } as any);
      const ctx = {
        hasUI: true,
        ui,
        sessionManager: {
          getSessionName: () => sessionName,
          getSessionId: () => "0123456789abcdef",
        },
      };

      void handlers.tool_call({ toolName: "bash", input: { command: "rm -rf tmp" } }, ctx);

      await vi.waitFor(() => expect(confirms()).toHaveLength(1));
      expect(confirms()[0].message).toBe(`[${tabName}] Dangerous command detected\n\nrm -rf tmp`);
    },
  );

  it.each([
    ["a named session", "Handoff demo", "Handoff demo"],
    ["a session without a name", "Explain wh", undefined],
  ])(
    "puts the tab's name once before the /handoff editor's title for %s",
    async (_l, tabName, sessionName) => {
      const { ui, inputs } = mount(tabName);
      let handler: ((args: string, ctx: any) => Promise<void>) | undefined;
      handoffExtension({
        registerCommand: (_name: string, definition: { handler: typeof handler }) => {
          handler = definition.handler;
        },
      } as any);
      ui.custom = (async () => "<context>c</context><task>t</task>") as any;
      const ctx = {
        hasUI: true,
        ui,
        model: { provider: "p", id: "m" },
        sessionManager: {
          getBranch: () => [
            { type: "message", message: { role: "user", content: "hello", timestamp: 1 } },
          ],
          getSessionFile: () => "/path/to/parent.jsonl",
          getSessionName: () => sessionName,
          getSessionId: () => "01a29e43cafef00d",
        },
      };

      void handler!("goal", ctx);

      await vi.waitFor(() => expect(inputs()).toHaveLength(1));
      expect(inputs()[0]).toMatchObject({
        message: `[${tabName}] Edit handoff prompt`,
        value: "<context>c</context><task>t</task>",
        multiline: true,
      });
    },
  );
});

describe("dispatcher gate independence from isAddressed (G1)", () => {
  it("drops a non-active session's chunk_delta even when isAddressed is stubbed to always return true", () => {
    const provider = makeProvider();
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    const { postMessage } = attachFakeSurface(provider);
    provider.isAddressed = () => true;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    provider.buildSessionUiContext("session-other", createSessionExtUiCache());
    capturedBridge.postEvent({ kind: "chunk_delta", message: {}, delta: {} });

    expect(postMessage).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });
});

describe("command-palette entry points carry their addressing", () => {
  it("sendOverlayKey addresses the surface that has overlay open, not activeSurface() (U-C, rev 4)", async () => {
    const provider = makeProvider();
    const posted: any[] = [];
    provider.postEvent = (target: any, event: any) => posted.push([target, event]);
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editorE = attachFakeSurface(provider, {
      id: "surface-E",
      kind: "editor",
      sessionId: "session-E",
      panelActive: true,
    });

    await provider.commandRoutes.overlay_focus({
      kind: "overlay_focus",
      origin: editorE.id,
      active: true,
    });
    provider.sendOverlayKey("Escape");

    expect(posted).toEqual([
      [
        { to: "surface", surfaceId: "surface-E" },
        { kind: "relay_key", key: "Escape" },
      ],
    ]);
  });

  it("showSessionStats addresses the surface the command came from, or the session when none is attached", async () => {
    const provider = makeProvider();
    const posted: any[] = [];
    provider.postEvent = (target: any, event: any) => posted.push([target, event]);
    Object.defineProperty(provider, "session", {
      configurable: true,
      get: () => ({
        model: undefined,
        thinkingLevel: "off",
        isStreaming: false,
        sessionManager: { getEntries: () => [] },
        getSessionStats: () => ({
          sessionId: "s1",
          userMessages: 1,
          assistantMessages: 1,
          toolCalls: 0,
          toolResults: 0,
          totalMessages: 2,
          tokens: { input: 1, output: 2, cacheRead: 3, total: 6 },
          cost: 0.5,
        }),
      }),
    });

    await provider.showSessionStats();
    attachFakeSurface(provider, { id: "surface-current" });
    await provider.showSessionStats("surface-current");

    expect(posted).toHaveLength(2);
    expect(posted[0][0]).toEqual({ to: "session", sessionId: "" });
    expect(posted[1][0]).toEqual({ to: "surface", surfaceId: "surface-current" });
    expect(posted[0][1].kind).toBe("info");
    expect(posted[1][1].kind).toBe("info");
  });

  it("forkSession stamps the current surface as the inbound origin", async () => {
    const provider = makeProvider();
    attachFakeSurface(provider, { id: "surface-current" });
    const seen: any[] = [];
    provider.commandRoutes.fork = (cmd: any) => seen.push(cmd);

    await provider.forkSession();

    expect(seen).toEqual([{ kind: "fork", latest: true, origin: "surface-current" }]);
  });

  it("forkSession with no surface attached passes the origin of the palette, never undefined", async () => {
    const provider = makeProvider();
    const seen: any[] = [];
    provider.commandRoutes.fork = (cmd: any) => seen.push(cmd);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    await provider.forkSession();

    expect(seen).toEqual([{ kind: "fork", latest: true, origin: PALETTE_ORIGIN }]);
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  function registerSession(
    provider: any,
    sessionId: string,
    opts: { active?: boolean } = {},
  ): { prompt: ReturnType<typeof vi.fn> } {
    const prompt = vi.fn().mockResolvedValue(undefined);
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: { sessionId, prompt },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return { prompt };
  }

  function makeDiagnosticsFixture(provider: any) {
    const a = registerSession(provider, "session-A", { active: true });
    const b = registerSession(provider, "session-B");
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editorB = attachFakeSurface(provider, {
      id: "surface-editor-B",
      kind: "editor",
      sessionId: "session-B",
      panelActive: true,
    });
    return { a, b, sidebar, editorB };
  }

  async function mockOneDiagnostic() {
    const vscode: any = await import("vscode");
    vscode.languages.getDiagnostics.mockReturnValue([
      [
        { fsPath: "a.ts" },
        [
          {
            severity: vscode.DiagnosticSeverity.Error,
            message: "boom",
            range: { start: { line: 4 } },
          },
        ],
      ],
    ]);
    return vscode;
  }

  it("R9a-1: sendDiagnostics prompts the session shown by the focused editor face, not the active session", async () => {
    const provider = makeProvider();
    const { a, b } = makeDiagnosticsFixture(provider);
    await mockOneDiagnostic();

    await provider.sendDiagnostics();

    expect(b.prompt).toHaveBeenCalledTimes(1);
    expect(a.prompt).not.toHaveBeenCalled();
  });

  it("R9a-2: a failed prompt faults the session that owns the focused face, not activeSurface", async () => {
    const provider = makeProvider();
    const { b, sidebar, editorB } = makeDiagnosticsFixture(provider);
    b.prompt.mockRejectedValue(new Error("boom"));
    await mockOneDiagnostic();
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.sendDiagnostics();

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-B" },
      expect.objectContaining({ kind: "fault" }),
    );
    expect(editorB.postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "fault" }));
    expect(
      sidebar.postMessage,
      "the sidebar gets the session's status changes, which go to every face, but not its fault",
    ).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "fault" }));
  });

  it("R9a-3: with no face attached, sendDiagnostics still faults the active session, never an empty surfaceId", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    a.prompt.mockRejectedValue(new Error("boom"));
    await mockOneDiagnostic();
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.sendDiagnostics();

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-A" },
      expect.objectContaining({ kind: "fault" }),
    );
  });

  it("R9a-4: sendDiagnostics reports no diagnostics and never prompts when the workspace is clean", async () => {
    const provider = makeProvider();
    const { a, b } = makeDiagnosticsFixture(provider);
    const vscode: any = await import("vscode");
    vscode.languages.getDiagnostics.mockReturnValue([]);

    await provider.sendDiagnostics();

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith("No diagnostics found");
    expect(a.prompt).not.toHaveBeenCalled();
    expect(b.prompt).not.toHaveBeenCalled();
  });

  it("R9a-5: sendDiagnostics faults the origin surface, and never prompts, when the focused face's session left the registry", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    const ghostEditor = attachFakeSurface(provider, {
      id: "surface-ghost",
      kind: "editor",
      sessionId: "session-ghost",
      panelActive: true,
    });
    await mockOneDiagnostic();
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.sendDiagnostics();

    expect(a.prompt).not.toHaveBeenCalled();
    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "surface", surfaceId: ghostEditor.id },
      expect.objectContaining({ kind: "fault" }),
    );
  });
});

describe("activeSurface() resolution order: lastActiveSurfaceId first when alive, then panelActive (S-1, U-S1, P3)", () => {
  it("P13: a live lastActiveSurfaceId wins the command-palette origin over a panelActive editor surface", async () => {
    const provider = makeProvider();
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    attachFakeSurface(provider, {
      id: "surface-E",
      kind: "editor",
      sessionId: "session-E",
      panelActive: true,
    });
    provider.lastActiveSurfaceId = "surface-sidebar";
    const seen: any[] = [];
    provider.commandRoutes.fork = (cmd: any) => seen.push(cmd);

    await provider.forkSession();

    expect(seen).toEqual([{ kind: "fork", latest: true, origin: "surface-sidebar" }]);
    provider.deliver({ to: "activeSurface" }, { kind: "run_start" });
    expect(sidebar.postMessage).toHaveBeenCalledWith({ kind: "run_start" });
  });

  it("P14: control arm — with no editor surface focused, resolution still falls back to lastActiveSurfaceId (proves the P13 fixture is live)", async () => {
    const provider = makeProvider();
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    attachFakeSurface(provider, {
      id: "surface-E",
      kind: "editor",
      sessionId: "session-E",
      panelActive: false,
    });
    provider.lastActiveSurfaceId = "surface-sidebar";
    const seen: any[] = [];
    provider.commandRoutes.fork = (cmd: any) => seen.push(cmd);

    await provider.forkSession();

    expect(seen).toEqual([{ kind: "fork", latest: true, origin: "surface-sidebar" }]);
  });

  it("P15: panelActive never gates delivery — activeSurface still resolves to exactly one surface, a panelActive=false editor surface still receives session/allSurfaces sends, and isAddressed(activeSurface) stays true", () => {
    const provider = makeProvider();
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editor = attachFakeSurface(provider, {
      id: "surface-editor",
      kind: "editor",
      sessionId: "session-x",
      panelActive: false,
    });

    expect(provider.resolveTargets({ to: "activeSurface" })).toHaveLength(1);

    provider.deliver({ to: "session", sessionId: "session-x" }, { kind: "run_start" });
    provider.deliver({ to: "allSurfaces" }, { kind: "run_start" });
    expect(editor.postMessage).toHaveBeenCalledTimes(2);

    expect(provider.isAddressed({ to: "activeSurface" })).toBe(true);
  });

  it("P16: sidebar-origin determinism is preserved when no editor surface has focus", () => {
    const provider = makeProvider();
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    attachFakeSurface(provider, {
      id: "surface-editor",
      kind: "editor",
      sessionId: "session-x",
      panelActive: false,
    });
    provider.lastActiveSurfaceId = "surface-sidebar";

    provider.deliver({ to: "activeSurface" }, { kind: "run_start" });

    expect(sidebar.postMessage).toHaveBeenCalledWith({ kind: "run_start" });
  });

  it("P17: editor-origin determinism is preserved by the tiebreak when two editor surfaces both report panelActive", () => {
    const provider = makeProvider();
    const editorB = attachFakeSurface(provider, {
      id: "surface-B",
      kind: "editor",
      sessionId: "session-B",
      panelActive: true,
    });
    attachFakeSurface(provider, {
      id: "surface-C",
      kind: "editor",
      sessionId: "session-C",
      panelActive: true,
    });
    provider.lastActiveSurfaceId = "surface-B";

    provider.deliver({ to: "activeSurface" }, { kind: "run_start" });

    expect(editorB.postMessage).toHaveBeenCalledWith({ kind: "run_start" });
  });
});

describe("the Role button of a face", () => {
  function makeTwoSessionProvider(): any {
    const provider = makeProvider();
    for (const sessionId of ["session-active", "session-other"]) {
      provider.sessionTabRegistry.sessionRegistry.set(sessionId, {
        sessionId,
        tabId: `tab-${sessionId}`,
        session: { sessionId },
        uiCache: createSessionExtUiCache(),
      });
    }
    (provider.sessionTabRegistry as any)._activeSessionId = "session-active";
    return provider;
  }

  it("asks for the role on the face whose Role button was pressed, for the session it shows, and puts role: in that face's input, not in the active session's", async () => {
    const provider = makeTwoSessionProvider();
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editor = attachFakeSurface(provider, {
      id: "surface-editor",
      kind: "editor",
      sessionId: "session-other",
    });
    provider.surfaces.get(editor.id).host.reveal = vi.fn();
    provider.surfaces.get(sidebar.id).host.reveal = vi.fn();
    const sent = (post: ReturnType<typeof vi.fn>, kind: string) =>
      post.mock.calls.map((call: any[]) => call[0]).filter((m: any) => m.kind === kind);

    await provider.handleCommand({ kind: "surface_focus", origin: editor.id });
    const picking = provider.handleCommand({
      kind: "exec_command",
      label: "role-pick",
      origin: editor.id,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const asked = sent(editor.postMessage, "input");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ message: "Role for next turn", sessionId: "session-other" });
    expect(sent(sidebar.postMessage, "input")).toEqual([]);

    await provider.handleCommand({
      kind: "input_result",
      inputId: asked[0].inputId,
      value: "reviewer",
      origin: editor.id,
    });
    await picking;

    expect(sent(editor.postMessage, "inject_text")).toEqual([
      { kind: "inject_text", text: "role:reviewer " },
    ]);
    expect(sent(sidebar.postMessage, "inject_text")).toEqual([]);
  });

  it("puts role: in the face that shows the session when the face that asked has moved to another session before the answer", async () => {
    const provider = makeTwoSessionProvider();
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editor = attachFakeSurface(provider, {
      id: "surface-editor",
      kind: "editor",
      sessionId: "session-other",
    });
    provider.surfaces.get(editor.id).host.reveal = vi.fn();
    provider.surfaces.get(sidebar.id).host.reveal = vi.fn();
    const sent = (post: ReturnType<typeof vi.fn>, kind: string) =>
      post.mock.calls.map((call: any[]) => call[0]).filter((m: any) => m.kind === kind);

    await provider.handleCommand({ kind: "surface_focus", origin: editor.id });
    const picking = provider.handleCommand({
      kind: "exec_command",
      label: "role-pick",
      origin: editor.id,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const asked = sent(editor.postMessage, "input");
    expect(asked).toHaveLength(1);

    provider.surfaces.get(editor.id).sessionId = "session-active";
    provider.editorSurfaceBySession.delete("session-other");
    provider.editorSurfaceBySession.set("session-active", editor.id);
    (provider.sessionTabRegistry as any)._activeSessionId = "session-other";

    await provider.handleCommand({
      kind: "input_result",
      inputId: asked[0].inputId,
      value: "reviewer",
      origin: sidebar.id,
    });
    await picking;

    expect(sent(sidebar.postMessage, "inject_text")).toEqual([
      { kind: "inject_text", text: "role:reviewer " },
    ]);
    expect(sent(editor.postMessage, "inject_text")).toEqual([]);
  });
});

describe("surface_focus is the sole write path for lastActiveSurfaceId (P3)", () => {
  it("a surface_focus command from a live surface records that surface as lastActiveSurfaceId", async () => {
    const provider = makeProvider();
    attachFakeSurface(provider, { id: "surface-A", kind: "sidebar" });

    await provider.handleCommand({ kind: "surface_focus", origin: "surface-A" });

    expect(provider.lastActiveSurfaceId).toBe("surface-A");
  });

  it("an unrelated inbound kind (ext_viewport_width) leaves lastActiveSurfaceId untouched", async () => {
    const provider = makeProvider();
    attachFakeSurface(provider, { id: "surface-A", kind: "sidebar" });
    attachFakeSurface(provider, {
      id: "surface-B",
      kind: "editor",
      sessionId: "session-B",
    });
    provider.lastActiveSurfaceId = "surface-A";

    await provider.handleCommand({
      kind: "ext_viewport_width",
      columns: 100,
      origin: "surface-B",
    });

    expect(provider.lastActiveSurfaceId).toBe("surface-A");
  });
});

describe("sendOverlayKey tiebreak follows lastActiveSurfaceId only, never panelActive (M-10, U-C)", () => {
  it("picks the lastActiveSurfaceId face over a panelActive face that also has overlay open", async () => {
    const provider = makeProvider();
    const editorB = attachFakeSurface(provider, {
      id: "surface-B",
      kind: "editor",
      sessionId: "session-B",
      panelActive: false,
    });
    const editorC = attachFakeSurface(provider, {
      id: "surface-C",
      kind: "editor",
      sessionId: "session-C",
      panelActive: true,
    });
    await provider.commandRoutes.overlay_focus({
      kind: "overlay_focus",
      origin: editorB.id,
      active: true,
    });
    await provider.commandRoutes.overlay_focus({
      kind: "overlay_focus",
      origin: editorC.id,
      active: true,
    });
    provider.lastActiveSurfaceId = "surface-B";

    provider.sendOverlayKey("Enter");

    expect(editorB.postMessage).toHaveBeenCalledWith({ kind: "relay_key", key: "Enter" });
    expect(editorC.postMessage).not.toHaveBeenCalled();
  });
});

describe("ensureSession() early return is a true no-op (R-9)", () => {
  function registerActiveSession(provider: any, sessionId: string): void {
    const entry = {
      sessionId,
      session: {
        sessionId,
        sessionName: sessionId,
        model: undefined,
        thinkingLevel: undefined,
        isStreaming: false,
        messages: [],
        getAvailableThinkingLevels: () => [],
        sessionManager: {
          getBranch: () => [],
          buildContextEntries: () => [],
          getEntries: () => [],
          getEntryCount: () => 0,
          getLeafId: () => null,
        },
      },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
  }

  it("does not repaint any face when a session is already alive", async () => {
    const provider = makeProvider();
    registerActiveSession(provider, "session-A");
    const editorA = attachFakeSurface(provider, {
      id: "surface-A",
      kind: "editor",
      sessionId: "session-A",
      panelActive: false,
    });
    const editorC = attachFakeSurface(provider, {
      id: "surface-C",
      kind: "editor",
      sessionId: "session-C",
      panelActive: true,
    });

    await provider.ensureSession();

    expect(editorA.postMessage).not.toHaveBeenCalled();
    expect(editorC.postMessage).not.toHaveBeenCalled();
  });

  it("does not focus or clear the banner on an unrelated face when a session is already alive", async () => {
    const provider = makeProvider();
    registerActiveSession(provider, "session-A");
    attachFakeSurface(provider, {
      id: "surface-C",
      kind: "editor",
      sessionId: "session-C",
      panelActive: true,
    });
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.ensureSession();

    expect(postEventSpy.mock.calls.map((call: any[]) => call[1].kind)).not.toContain("session_up");
  });
});

describe("handleInit addresses session_up to the initializing surface only (R-9)", () => {
  function registerActiveSession(provider: any, sessionId: string): void {
    const entry = {
      sessionId,
      session: {
        sessionId,
        sessionName: sessionId,
        model: undefined,
        thinkingLevel: undefined,
        isStreaming: false,
        messages: [],
        getAvailableThinkingLevels: () => [],
        sessionManager: {
          getBranch: () => [],
          buildContextEntries: () => [],
          getEntries: () => [],
          getEntryCount: () => 0,
          getLeafId: () => null,
        },
      },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
  }

  it("sends session up only to the surface that asked to initialize", async () => {
    const provider = makeProvider();
    registerActiveSession(provider, "session-A");
    provider.ensureSession = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.loadProjectIndex = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.restoreProjectFromState = vi.fn();
    const posted: any[] = [];
    provider.postEvent = (target: any, event: any) => posted.push([target, event]);
    const surface = attachFakeSurface(provider, { id: "surface-init" });

    await provider.handleInit(surface.id);

    expect(posted).toContainEqual([
      { to: "surface", surfaceId: surface.id },
      { kind: "session_up" },
    ]);
  });

  it("does not send session up when the session failed to start", async () => {
    const provider = makeProvider();
    provider.ensureSession = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.loadProjectIndex = vi.fn().mockResolvedValue(undefined);
    provider.projectSelector.restoreProjectFromState = vi.fn();
    const posted: any[] = [];
    provider.postEvent = (target: any, event: any) => posted.push([target, event]);
    const surface = attachFakeSurface(provider, { id: "surface-init" });

    await provider.handleInit(surface.id);

    expect(posted.map(([, event]: any[]) => event.kind)).not.toContain("session_up");
  });
});

describe("handleSubmit addresses the submitting face's session (U-O2)", () => {
  function registerSession(
    provider: any,
    sessionId: string,
    opts: { active?: boolean } = {},
  ): { prompt: ReturnType<typeof vi.fn> } {
    const prompt = vi.fn().mockResolvedValue(undefined);
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: { sessionId, prompt },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return { prompt };
  }

  function makeBackgroundFaceFixture() {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    const b = registerSession(provider, "session-B");
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editorB = attachFakeSurface(provider, {
      id: "surface-editor-B",
      kind: "editor",
      sessionId: "session-B",
    });
    return { provider, a, b, sidebar, editorB };
  }

  function postedKinds(...faces: { postMessage: ReturnType<typeof vi.fn> }[]): string[] {
    return faces.flatMap((f) => f.postMessage.mock.calls.map((call: any[]) => call[0].kind));
  }

  it("S-1: submit from a background editor face prompts that face's session, not the active one", async () => {
    const { provider, a, b } = makeBackgroundFaceFixture();

    await provider.handleSubmit({ kind: "submit", text: "hello", origin: "surface-editor-B" });

    expect(b.prompt).toHaveBeenCalledTimes(1);
    expect(b.prompt).toHaveBeenCalledWith("hello");
    expect(a.prompt).not.toHaveBeenCalled();
  });

  it('S-2: the advance run_start is posted to {to:"session", sessionId:"session-B"}', async () => {
    const { provider, sidebar, editorB } = makeBackgroundFaceFixture();
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.handleSubmit({ kind: "submit", text: "hello", origin: "surface-editor-B" });

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-B" },
      { kind: "run_start" },
    );
    expect(editorB.postMessage).toHaveBeenCalledWith({ kind: "run_start" });
    expect(postedKinds(sidebar)).not.toContain("run_start");
  });

  it("S-3: control arm -- an unknown origin falls back to the active session, raises no fault, and the origin-addressed path in the same fixture still reaches session-B", async () => {
    const { provider, a, b } = makeBackgroundFaceFixture();
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.handleSubmit({ kind: "submit", text: "hello", origin: "surface-gone" });

    expect(a.prompt).toHaveBeenCalledTimes(1);
    expect(a.prompt).toHaveBeenCalledWith("hello");
    expect(b.prompt).not.toHaveBeenCalled();

    await provider.handleSubmit({ kind: "submit", text: "hi", origin: "surface-editor-B" });
    expect(b.prompt).toHaveBeenCalledTimes(1);
    expect(b.prompt).toHaveBeenCalledWith("hi");

    expect(postEventSpy.mock.calls.map((call: any[]) => call[1].kind)).not.toContain("fault");
  });

  it("S-4: a cold start bootstraps once via ensureSession, then prompts the session it resolved", async () => {
    const provider = makeProvider();
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    let booted: { prompt: ReturnType<typeof vi.fn> } | undefined;
    const ensureSession = vi.fn(async () => {
      booted = registerSession(provider, "session-boot", { active: true });
    });
    provider.ensureSession = ensureSession;

    await provider.handleSubmit({ kind: "submit", text: "first", origin: "surface-sidebar" });

    expect(ensureSession).toHaveBeenCalledTimes(1);
    expect(booted?.prompt).toHaveBeenCalledTimes(1);
    expect(booted?.prompt).toHaveBeenCalledWith("first");
    expect(postedKinds(sidebar)).toContain("run_start");
    expect(postedKinds(sidebar)).not.toContain("fault");
  });
});

describe("rewriteSkillSlashCommand reads the addressed session, not the active tab (F3)", () => {
  function registerSessionWithSkills(
    provider: any,
    sessionId: string,
    skillNames: string[],
    opts: { active?: boolean } = {},
  ): { prompt: ReturnType<typeof vi.fn> } {
    const prompt = vi.fn().mockResolvedValue(undefined);
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: {
        sessionId,
        prompt,
        resourceLoader: {
          getSkills: () => ({ skills: skillNames.map((name) => ({ name, description: "" })) }),
        },
      },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return { prompt };
  }

  it("expands a skill known to the background face's origin session even when the active tab lacks it", async () => {
    const provider = makeProvider();
    registerSessionWithSkills(provider, "session-active", [], { active: true });
    const bg = registerSessionWithSkills(provider, "session-bg", ["handoff"]);
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    attachFakeSurface(provider, {
      id: "surface-editor-bg",
      kind: "editor",
      sessionId: "session-bg",
    });

    await provider.handleSubmit({ kind: "submit", text: "/handoff", origin: "surface-editor-bg" });

    expect(bg.prompt).toHaveBeenCalledWith("/skill:handoff");
  });
});

describe("showSessionQuickPick addresses the requesting face's session (U-O3)", () => {
  function makeResumeSessionInfo(id: string, path: string): any {
    return {
      path,
      id,
      cwd: "",
      created: new Date(1),
      modified: new Date(1),
      messageCount: 1,
      firstMessage: `msg-${id}`,
      allMessagesText: `msg-${id}`,
    };
  }

  function makeResumeFixture() {
    const provider = makeProvider();
    provider.sessionTabRegistry.sessionRegistry.set("session-A", { sessionId: "session-A" });
    provider.sessionTabRegistry.sessionRegistry.set("session-B", { sessionId: "session-B" });
    (provider.sessionTabRegistry as any)._activeSessionId = "session-A";
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editorB = attachFakeSurface(provider, {
      id: "surface-editor-B",
      kind: "editor",
      sessionId: "session-B",
    });
    return { provider, sidebar, editorB };
  }

  it('Q-1: resume from a background editor face posts item_list to {to:"session", sessionId:"session-B"}', async () => {
    const { provider, sidebar, editorB } = makeResumeFixture();
    (SessionManager.list as any).mockResolvedValueOnce([makeResumeSessionInfo("sess-b1", "/b1")]);
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.commandRoutes.resume({ kind: "resume", origin: "surface-editor-B" });

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-B" },
      expect.objectContaining({ kind: "item_list", pickerId: "resume" }),
    );
    expect(editorB.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "item_list" }),
    );
    expect(sidebar.postMessage).not.toHaveBeenCalled();
  });

  it("Q-2: control arm -- resumeSession() (no origin) still addresses the active session", async () => {
    const { provider, sidebar, editorB } = makeResumeFixture();
    (SessionManager.list as any).mockResolvedValueOnce([makeResumeSessionInfo("sess-a1", "/a1")]);
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.resumeSession();

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-A" },
      expect.objectContaining({ kind: "item_list", pickerId: "resume" }),
    );
    expect(sidebar.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "item_list" }),
    );
    expect(editorB.postMessage).not.toHaveBeenCalled();
  });
});

describe("handleEditAndResend addresses the submitting face's session (U-O4)", () => {
  function registerSession(
    provider: any,
    sessionId: string,
    opts: { active?: boolean } = {},
  ): { prompt: ReturnType<typeof vi.fn> } {
    const prompt = vi.fn().mockResolvedValue(undefined);
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: { sessionId, prompt },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return { prompt };
  }

  function makeBackgroundFaceFixture() {
    const provider = makeProvider();
    registerSession(provider, "session-A", { active: true });
    registerSession(provider, "session-B");
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editorB = attachFakeSurface(provider, {
      id: "surface-editor-B",
      kind: "editor",
      sessionId: "session-B",
    });
    return { provider, sidebar, editorB };
  }

  it("E-1: edit_and_resend from a background editor face faults and repaints that face's session, not activeSurface", async () => {
    const { provider, sidebar, editorB } = makeBackgroundFaceFixture();
    const postEventSpy = vi.spyOn(provider, "postEvent");
    const pushMessagesSpy = vi.spyOn(provider, "pushMessages").mockImplementation(() => {});

    await provider.handleEditAndResend({
      kind: "edit_and_resend",
      entryId: "entry-1",
      text: "edited",
      origin: "surface-editor-B",
    });

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-B" },
      expect.objectContaining({ kind: "fault" }),
    );
    expect(pushMessagesSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-B" },
      "session-B",
    );
    expect(editorB.postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "fault" }));
    expect(sidebar.postMessage).not.toHaveBeenCalled();
  });
});

describe("createSessionSubscriber forwards a background session's run to its own face (U-O5)", () => {
  function registerSession(provider: any, sessionId: string, opts: { active?: boolean } = {}): any {
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: {
        sessionId,
        sessionName: sessionId,
        model: undefined,
        thinkingLevel: undefined,
        isStreaming: false,
        messages: [],
        getAvailableThinkingLevels: () => [],
        sessionManager: {
          getBranch: () => [],
          buildContextEntries: () => [],
          getEntries: () => [],
          getEntryCount: () => 0,
          getLeafId: () => null,
        },
      },
      uiCache: createSessionExtUiCache(),
      pendingToolCallIds: new Set<string>(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return entry;
  }

  function makeBackgroundRunFixture(opts: { faceForB?: boolean } = {}) {
    const provider = makeProvider();
    provider.checkpointManager.pushToolCheckpointMap = vi.fn();
    registerSession(provider, "session-A", { active: true });
    const entryB = registerSession(provider, "session-B");
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editorB =
      opts.faceForB === false
        ? undefined
        : attachFakeSurface(provider, {
            id: "surface-editor-B",
            kind: "editor",
            sessionId: "session-B",
          });
    const subscriber = provider.createSessionSubscriber(entryB);
    return { provider, entryB, sidebar, editorB, subscriber };
  }

  function kindsOf(face: { postMessage: ReturnType<typeof vi.fn> }): string[] {
    return face.postMessage.mock.calls.map((call: any[]) => call[0].kind);
  }

  it('B-1: agent_start on a background session is posted to {to:"session", sessionId:"session-B"} and reaches that session\'s face', () => {
    const { provider, sidebar, editorB, subscriber } = makeBackgroundRunFixture();
    const postEventSpy = vi.spyOn(provider, "postEvent");

    subscriber({ type: "agent_start" });

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-B" },
      { kind: "run_start" },
    );
    expect(editorB!.postMessage).toHaveBeenCalledWith({ kind: "run_start" });
    expect(kindsOf(sidebar)).not.toContain("run_start");
  });

  it("B-2: control arm -- a session no face displays delivers nothing and warns nothing, while the same event reaches the face once one is attached", () => {
    const { provider, sidebar, subscriber } = makeBackgroundRunFixture({ faceForB: false });
    const postEventSpy = vi.spyOn(provider, "postEvent");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    subscriber({ type: "agent_start" });

    expect(postEventSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(kindsOf(sidebar)).not.toContain("run_start");

    const editorB = attachFakeSurface(provider, {
      id: "surface-editor-B",
      kind: "editor",
      sessionId: "session-B",
    });
    subscriber({ type: "agent_start" });

    expect(editorB.postMessage).toHaveBeenCalledWith({ kind: "run_start" });
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("B-3: turn_end on a background session repaints that session's own face with its own snapshot and leaves the active session's face alone", () => {
    const { sidebar, editorB, subscriber } = makeBackgroundRunFixture();

    subscriber({ type: "turn_end" });

    expect(kindsOf(editorB!)).toContain("snapshot");
    expect(kindsOf(editorB!)).toContain("history");
    const snapshot = editorB!.postMessage.mock.calls.find(
      (call: any[]) => call[0].kind === "snapshot",
    );
    expect(snapshot![0].data.sessionId).toBe("session-B");
    expect(kindsOf(sidebar)).not.toContain("snapshot");
    expect(kindsOf(sidebar)).not.toContain("history");
  });

  it("B-3: compaction_end and a custom message_end on a background session repaint its own face while the status bar and the warning toast stay with the active session", async () => {
    const vscode: any = await import("vscode");
    const { sidebar, editorB, subscriber } = makeBackgroundRunFixture();
    vscode.window.setStatusBarMessage.mockClear();
    vscode.window.showWarningMessage.mockClear();

    subscriber({ type: "compaction_end", reason: "manual", aborted: false });

    expect(kindsOf(editorB!)).toContain("snapshot");
    expect(kindsOf(editorB!)).toContain("history");
    expect(vscode.window.setStatusBarMessage).not.toHaveBeenCalled();

    subscriber({ type: "compaction_end", reason: "manual", errorMessage: "boom" });

    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();

    editorB!.postMessage.mockClear();
    subscriber({ type: "message_end", message: { role: "custom" } });

    expect(kindsOf(editorB!)).toContain("history");
    expect(kindsOf(sidebar)).not.toContain("history");
  });

  it("EC-8: a turn_end whose message has no visible body posts a notice to that session's own face and not to an unrelated face", () => {
    const { provider, sidebar, editorB, subscriber } = makeBackgroundRunFixture();
    const postEventSpy = vi.spyOn(provider, "postEvent");

    subscriber({
      type: "turn_end",
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "thinking", thinking: "reasoning only" }],
      },
    });

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-B" },
      expect.objectContaining({ kind: "notice" }),
    );
    expect(kindsOf(editorB!)).toContain("notice");
    expect(kindsOf(sidebar)).not.toContain("notice");
  });

  it("EC-9: a turn_end whose message carries visible text does not post a notice", () => {
    const { provider, editorB, subscriber } = makeBackgroundRunFixture();
    const postEventSpy = vi.spyOn(provider, "postEvent");

    subscriber({
      type: "turn_end",
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "hello" }],
      },
    });

    expect(postEventSpy).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "notice" }),
    );
    expect(kindsOf(editorB!)).not.toContain("notice");
  });

  it("EC-10: the bodyless-turn notice reaches the face only after the history repaint it depends on", () => {
    const { editorB, subscriber } = makeBackgroundRunFixture();

    subscriber({
      type: "turn_end",
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "thinking", thinking: "reasoning only" }],
      },
    });

    const kinds = kindsOf(editorB!);
    const historyIndex = kinds.indexOf("history");
    const noticeIndex = kinds.indexOf("notice");
    expect(historyIndex).toBeGreaterThanOrEqual(0);
    expect(noticeIndex).toBeGreaterThan(historyIndex);
  });
});

describe("enqueueUserMessage addresses the submitting face's session (U-O7)", () => {
  function registerSession(
    provider: any,
    sessionId: string,
    opts: { active?: boolean } = {},
  ): { steer: ReturnType<typeof vi.fn>; followUp: ReturnType<typeof vi.fn> } {
    const steer = vi.fn().mockResolvedValue(undefined);
    const followUp = vi.fn().mockResolvedValue(undefined);
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: { sessionId, steer, followUp },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return { steer, followUp };
  }

  function makeBackgroundFaceFixture() {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    const b = registerSession(provider, "session-B");
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editorB = attachFakeSurface(provider, {
      id: "surface-editor-B",
      kind: "editor",
      sessionId: "session-B",
    });
    return { provider, a, b, sidebar, editorB };
  }

  it("N7-1: steer from a background editor face queues to that face's session, not the active one", async () => {
    const { provider, a, b } = makeBackgroundFaceFixture();

    await provider.commandRoutes.steer({
      kind: "steer",
      text: "keep going",
      origin: "surface-editor-B",
    });

    expect(b.steer).toHaveBeenCalledTimes(1);
    expect(b.steer).toHaveBeenCalledWith("keep going");
    expect(a.steer).not.toHaveBeenCalled();
  });

  it("N7-2: follow_up from a face whose displayed session is gone faults that face directly, not activeSurface", async () => {
    const provider = makeProvider();
    registerSession(provider, "session-A", { active: true });
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editorGone = attachFakeSurface(provider, {
      id: "surface-editor-gone",
      kind: "editor",
      sessionId: "session-gone",
    });
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.commandRoutes.follow_up({
      kind: "follow_up",
      text: "one more thing",
      origin: "surface-editor-gone",
    });

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "surface", surfaceId: "surface-editor-gone" },
      expect.objectContaining({ kind: "fault" }),
    );
    expect(editorGone.postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "fault" }));
    expect(sidebar.postMessage).not.toHaveBeenCalled();
  });

  it("N7-3: a blocked built-in command from a background editor face posts the notice to that face's session", async () => {
    const { provider, sidebar, editorB } = makeBackgroundFaceFixture();
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.commandRoutes.steer({
      kind: "steer",
      text: "/model",
      origin: "surface-editor-B",
    });

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-B" },
      expect.objectContaining({ kind: "notice" }),
    );
    expect(editorB.postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "notice" }));
    expect(sidebar.postMessage).not.toHaveBeenCalled();
  });

  it("N7-4: a steer() rejection on a background face's session faults that face's session, not activeSurface", async () => {
    const { provider, sidebar, b, editorB } = makeBackgroundFaceFixture();
    b.steer.mockRejectedValueOnce(new Error("boom"));
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.commandRoutes.steer({
      kind: "steer",
      text: "keep going",
      origin: "surface-editor-B",
    });

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-B" },
      expect.objectContaining({ kind: "fault", error: expect.stringContaining("boom") }),
    );
    expect(editorB.postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "fault" }));
    expect(sidebar.postMessage).not.toHaveBeenCalled();
  });

  it("does not queue an unrecognized slash token from steer to the model", async () => {
    const { provider, b, editorB } = makeBackgroundFaceFixture();

    await provider.commandRoutes.steer({
      kind: "steer",
      text: "/no-such-command",
      origin: "surface-editor-B",
    });

    expect(b.steer).not.toHaveBeenCalled();
    expect(editorB.postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "notice" }));
  });

  it("does not queue an unrecognized slash token from follow_up to the model", async () => {
    const { provider, b, editorB } = makeBackgroundFaceFixture();

    await provider.commandRoutes.follow_up({
      kind: "follow_up",
      text: "/no-such-command",
      origin: "surface-editor-B",
    });

    expect(b.followUp).not.toHaveBeenCalled();
    expect(editorB.postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "notice" }));
  });

  it("R4: a leading-space registered command is blocked, not enqueued as literal text mid-run", async () => {
    const provider = makeProvider();
    const steer = vi.fn().mockResolvedValue(undefined);
    const handoffCommand = {
      name: "handoff",
      invocationName: "handoff",
      description: "",
      handler: vi.fn(),
    };
    const entry = {
      sessionId: "session-A",
      tabId: "tab-session-A",
      session: {
        sessionId: "session-A",
        steer,
        extensionRunner: { getRegisteredCommands: () => [handoffCommand] },
      },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set("session-A", entry);
    (provider.sessionTabRegistry as any)._activeSessionId = "session-A";
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.commandRoutes.steer({
      kind: "steer",
      text: " /handoff",
      origin: "surface-sidebar",
    });

    expect(steer).not.toHaveBeenCalled();
    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-A" },
      expect.objectContaining({ kind: "notice" }),
    );
  });
});

describe("handleEditAndResend on a face whose session is gone (F-A)", () => {
  function registerSession(
    provider: any,
    sessionId: string,
    opts: { active?: boolean } = {},
  ): void {
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: { sessionId, prompt: vi.fn().mockResolvedValue(undefined) },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
  }

  it("faults the origin face and never repaints it with the active session's history", async () => {
    const provider = makeProvider();
    registerSession(provider, "session-A", { active: true });
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const editorGone = attachFakeSurface(provider, {
      id: "surface-editor-gone",
      kind: "editor",
      sessionId: "session-gone",
    });
    const pushMessagesSpy = vi.spyOn(provider, "pushMessages").mockImplementation(() => {});

    await provider.handleEditAndResend({
      kind: "edit_and_resend",
      entryId: "entry-1",
      text: "edited",
      origin: "surface-editor-gone",
    });

    expect(pushMessagesSpy).not.toHaveBeenCalled();
    expect(editorGone.postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "fault" }));
    expect(sidebar.postMessage).not.toHaveBeenCalled();
  });
});

describe("handleEditAndResend does not forward an unrecognized slash token to the model", () => {
  function registerSession(
    provider: any,
    sessionId: string,
    opts: { active?: boolean } = {},
  ): {
    prompt: ReturnType<typeof vi.fn>;
    navigateTree: ReturnType<typeof vi.fn>;
  } {
    const prompt = vi.fn().mockResolvedValue(undefined);
    const navigateTree = vi.fn().mockResolvedValue({ cancelled: false, aborted: false });
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: {
        sessionId,
        sessionName: sessionId,
        model: undefined,
        thinkingLevel: undefined,
        isStreaming: false,
        messages: [],
        prompt,
        navigateTree,
        subscribe: () => () => {},
        getAvailableThinkingLevels: () => [],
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
      },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return { prompt, navigateTree };
  }

  it("R3: does not prompt and does not navigate the tree for an unrecognized slash token", async () => {
    const provider = makeProvider();
    const { prompt, navigateTree } = registerSession(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.handleEditAndResend({
      kind: "edit_and_resend",
      entryId: "entry-1",
      text: "/no-such-command",
      origin: "surface-sidebar",
    });

    expect(navigateTree).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-A" },
      expect.objectContaining({ kind: "fault" }),
    );
  });

  it("sends a recognized edit back to the model and navigates the tree", async () => {
    const provider = makeProvider();
    const { prompt, navigateTree } = registerSession(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    await provider.handleEditAndResend({
      kind: "edit_and_resend",
      entryId: "entry-1",
      text: "edited text",
      origin: "surface-sidebar",
    });

    expect(navigateTree).toHaveBeenCalledTimes(1);
    expect(prompt).toHaveBeenCalledWith("edited text", undefined);
  });
});

describe("executeCommandByLabel addresses the invoking face's own session (R-7)", () => {
  function registerSession(
    provider: any,
    sessionId: string,
    opts: { active?: boolean; extensionCommands?: string[] } = {},
  ): { prompt: ReturnType<typeof vi.fn> } {
    const prompt = vi.fn().mockResolvedValue(undefined);
    const commands = (opts.extensionCommands ?? []).map((name) => ({
      name,
      invocationName: name,
      description: "",
      handler: vi.fn(),
    }));
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: {
        sessionId,
        prompt,
        extensionRunner: { getRegisteredCommands: () => commands },
      },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return { prompt };
  }

  it("sends a registered extension command to the invoking face's own session, not the active one", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    const b = registerSession(provider, "session-B", { extensionCommands: ["mycommand"] });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    attachFakeSurface(provider, {
      id: "surface-editor-B",
      kind: "editor",
      sessionId: "session-B",
    });

    await provider.executeCommandByLabel("/mycommand", "surface-editor-B");

    expect(b.prompt).toHaveBeenCalledTimes(1);
    expect(b.prompt).toHaveBeenCalledWith("/mycommand");
    expect(a.prompt).not.toHaveBeenCalled();
  });

  it("faults the invoking face directly when its session is gone, without falling back to the active session", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    const editorGone = attachFakeSurface(provider, {
      id: "surface-editor-gone",
      kind: "editor",
      sessionId: "session-gone",
    });
    const sidebar = attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.executeCommandByLabel("/mycommand", "surface-editor-gone");

    expect(postEventSpy).toHaveBeenCalledWith(
      { to: "surface", surfaceId: "surface-editor-gone" },
      expect.objectContaining({ kind: "fault" }),
    );
    expect(editorGone.postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "fault" }));
    expect(a.prompt).not.toHaveBeenCalled();
    expect(sidebar.postMessage).not.toHaveBeenCalled();
  });

  it("does not send an unrecognized slash token to the model as a prompt", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.executeCommandByLabel("/no-such-command", "surface-sidebar");

    expect(a.prompt).not.toHaveBeenCalled();
    expect(postEventSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "fault" }),
    );
  });
});

describe("submit does not forward an unrecognized slash token to the model", () => {
  function registerSession(
    provider: any,
    sessionId: string,
    opts: { active?: boolean } = {},
  ): { prompt: ReturnType<typeof vi.fn> } {
    const prompt = vi.fn().mockResolvedValue(undefined);
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: { sessionId, prompt },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return { prompt };
  }

  it("does not send an unrecognized slash token typed into the input box to the model", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.commandRoutes.submit({
      kind: "submit",
      text: "/no-such-command",
      origin: "surface-sidebar",
    });

    expect(a.prompt).not.toHaveBeenCalled();
    expect(postEventSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "fault" }),
    );
  });

  it("does not send an unrecognized slash token prefixed with an ideographic space to the model", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.commandRoutes.submit({
      kind: "submit",
      text: "\u3000/no-such-command",
      origin: "surface-sidebar",
    });

    expect(a.prompt).not.toHaveBeenCalled();
    expect(postEventSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "fault" }),
    );
  });

  it("sends ordinary text typed into the input box to the model", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });

    await provider.commandRoutes.submit({
      kind: "submit",
      text: "hello",
      origin: "surface-sidebar",
    });

    expect(a.prompt).toHaveBeenCalledWith("hello");
  });

  it("sends a path-like string with multiple slashes to the model", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });

    await provider.commandRoutes.submit({
      kind: "submit",
      text: "/usr/bin/env is missing",
      origin: "surface-sidebar",
    });

    expect(a.prompt).toHaveBeenCalledWith("/usr/bin/env is missing");
  });

  it("sends multi-line text starting with a slash line to the model", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });

    await provider.commandRoutes.submit({
      kind: "submit",
      text: "/no-such-command\nmore text",
      origin: "surface-sidebar",
    });

    expect(a.prompt).toHaveBeenCalledWith("/no-such-command\nmore text");
  });

  it("R1: still faults on an unknown token when the session has an input-event extension handler registered", async () => {
    const provider = makeProvider();
    const prompt = vi.fn().mockResolvedValue(undefined);
    const entry = {
      sessionId: "session-A",
      tabId: "tab-session-A",
      session: {
        sessionId: "session-A",
        prompt,
        hasExtensionHandlers: (_event: string) => true,
      },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set("session-A", entry);
    (provider.sessionTabRegistry as any)._activeSessionId = "session-A";
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.commandRoutes.submit({
      kind: "submit",
      text: "/no-such-command",
      origin: "surface-sidebar",
    });

    expect(prompt).not.toHaveBeenCalled();
    expect(postEventSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "fault" }),
    );
  });
});

describe("submit_rich does not forward an unrecognized slash token to the model", () => {
  function registerSession(
    provider: any,
    sessionId: string,
    opts: { active?: boolean } = {},
  ): { prompt: ReturnType<typeof vi.fn> } {
    const prompt = vi.fn().mockResolvedValue(undefined);
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session: { sessionId, prompt },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return { prompt };
  }

  it("does not send an unrecognized slash token attached with an image to the model", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const postEventSpy = vi.spyOn(provider, "postEvent");

    await provider.commandRoutes.submit_rich({
      kind: "submit_rich",
      text: "/no-such-command",
      attachments: [{ type: "image", content: "base64data", mimeType: "image/png" }],
      origin: "surface-sidebar",
    });

    expect(a.prompt).not.toHaveBeenCalled();
    expect(postEventSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "fault" }),
    );
  });

  it("sends ordinary text attached with an image to the model", async () => {
    const provider = makeProvider();
    const a = registerSession(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });

    await provider.commandRoutes.submit_rich({
      kind: "submit_rich",
      text: "hello",
      attachments: [{ type: "image", content: "base64data", mimeType: "image/png" }],
      origin: "surface-sidebar",
    });

    expect(a.prompt).toHaveBeenCalledWith("hello", expect.anything());
  });

  it("R2: strips a leading space before a registered command, same as the webview's D1, so the runtime still dispatches it", async () => {
    const provider = makeProvider();
    const prompt = vi.fn().mockResolvedValue(undefined);
    const handoffCommand = {
      name: "handoff",
      invocationName: "handoff",
      description: "",
      handler: vi.fn(),
    };
    const entry = {
      sessionId: "session-A",
      tabId: "tab-session-A",
      session: {
        sessionId: "session-A",
        prompt,
        extensionRunner: { getRegisteredCommands: () => [handoffCommand] },
      },
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set("session-A", entry);
    (provider.sessionTabRegistry as any)._activeSessionId = "session-A";
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });

    await provider.commandRoutes.submit_rich({
      kind: "submit_rich",
      text: " /handoff",
      attachments: [{ type: "image", content: "base64data", mimeType: "image/png" }],
      origin: "surface-sidebar",
    });

    expect(prompt).toHaveBeenCalledWith("/handoff", expect.anything());
  });
});

describe("switchSession follows the calling surface (ext-switchsession-surface-follow)", () => {
  const PATH_B = "/sessions/b.jsonl";
  const PATH_C = "/sessions/c.jsonl";

  function makeRichSession(sessionId: string): any {
    return {
      sessionId,
      getUserMessagesForForking: () => [],
      prompt: vi.fn().mockResolvedValue(undefined),
      messages: [],
      isStreaming: false,
      model: undefined,
      sessionName: undefined,
      getAvailableThinkingLevels: () => [],
      sessionManager: {
        getBranch: () => [],
        getEntries: () => [],
        buildContextEntries: () => [],
        getEntryCount: () => 0,
        getLeafId: () => null,
      },
      subscribe: vi.fn(() => () => {}),
      bindExtensions: vi.fn(async () => {}),
    };
  }

  function registerRich(
    provider: any,
    sessionId: string,
    opts: { active?: boolean; isStreaming?: boolean } = {},
  ): { session: any; entry: any } {
    const session = makeRichSession(sessionId);
    if (opts.isStreaming) session.isStreaming = true;
    const entry = {
      sessionId,
      tabId: `tab-${sessionId}`,
      session,
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(sessionId, entry);
    if (opts.active) (provider.sessionTabRegistry as any)._activeSessionId = sessionId;
    return { session, entry };
  }

  function stubHost(provider: any, surfaceId: string): void {
    const host = provider.surfaces.get(surfaceId).host;
    host.reveal = vi.fn();
    host.setTitle = vi.fn();
  }

  function stubRegistryCollaborators(provider: any): void {
    (provider as any).checkpointManager = {
      updateGitBranch: vi.fn(),
      loadCheckpoints: vi.fn(),
      validateCheckpoints: vi.fn(),
      rebuildToolCheckpointMapFromHistory: vi.fn(),
      pushToolCheckpointMap: vi.fn(),
      isCheckpointEnabled: () => false,
      getCheckpoints: () => [],
    };
    (provider as any).servicesConfig = {};
    const registry = provider.sessionTabRegistry;
    registry.registerNewTab = vi.fn((session: any, opts?: { sessionPath?: string }) => {
      registry.openTabs.push({
        tabId: `tab-${session.sessionId}`,
        sessionId: session.sessionId,
        sessionPath: opts?.sessionPath ?? "",
        name: `Session ${registry.openTabs.length + 1}`,
      });
      registry.sessionRegistry.set(session.sessionId, {
        sessionId: session.sessionId,
        tabId: `tab-${session.sessionId}`,
        session,
        uiCache: createSessionExtUiCache(),
      });
      (registry as any)._activeSessionId = session.sessionId;
      const target = { to: "session", sessionId: session.sessionId };
      registry.pushTabs();
      provider.pushMessages(target, session.sessionId);
      provider.pushState(target, session.sessionId);
    });
    registry.addCurrentSessionToTabs = vi.fn(() => {
      const id = (registry as any)._activeSessionId;
      if (registry.openTabs.some((t: any) => t.sessionId === id)) return;
      registry.openTabs.push({
        tabId: `tab-${id}`,
        sessionId: id,
        sessionPath: "",
        name: `Session ${registry.openTabs.length + 1}`,
      });
      registry.pushTabs();
    });
  }

  function postedKinds(...faces: { postMessage: ReturnType<typeof vi.fn> }[]): string[] {
    return faces.flatMap((f) => f.postMessage.mock.calls.map((call: any[]) => call[0].kind));
  }

  function snapshotsOf(surfaceId: string, provider: any): any[] {
    const webview = provider.surfaces.get(surfaceId).host.webview;
    return webview.postMessage.mock.calls
      .map((c: any[]) => c[0])
      .filter((e: any) => e.kind === "snapshot");
  }

  function attachSwitchFixture(provider: any): { a: any; b: any; entryA: any } {
    const a = registerRich(provider, "session-A", { active: true });
    attachFakeSurface(provider, {
      id: "surface-editor-P",
      kind: "editor",
      sessionId: "session-A",
      panelActive: true,
    });
    stubHost(provider, "surface-editor-P");
    (provider as any).lastActiveSurfaceId = "surface-editor-P";
    const b = registerRich(provider, "session-B");
    const entryA = provider.sessionTabRegistry.sessionRegistry.get("session-A");
    return { a, b, entryA };
  }

  it("T-1: switchSession retargets the calling editor surface to the target session", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    const { a, b, entryA } = attachSwitchFixture(provider);
    const openSession = vi.fn(async () => b.session);
    provider.sessionTabRegistry.openSessionFromPath = openSession;

    const result = await (provider as any).buildCommandContextActions(entryA).switchSession(PATH_B);

    expect(result).toEqual({ cancelled: false });
    expect(openSession).toHaveBeenCalledWith(
      PATH_B,
      expect.objectContaining({ type: "session_start", reason: "resume" }),
    );
    expect((provider.sessionTabRegistry as any)._activeSessionId).toBe("session-B");
    expect(provider.editorSurfaceBySession.get("session-B")).toBe("surface-editor-P");
    expect(provider.editorSurfaceBySession.has("session-A")).toBe(false);

    const snapshots = snapshotsOf("surface-editor-P", provider);
    expect(snapshots.at(-1)?.data?.sessionId).toBe("session-B");
    expect(postedKinds(provider.surfaces.get("surface-editor-P").host.webview)).toContain(
      "history",
    );

    await provider.handleSubmit({ kind: "submit", text: "hello", origin: "surface-editor-P" });
    expect(b.session.prompt).toHaveBeenCalledWith("hello");
    expect(a.session.prompt).not.toHaveBeenCalled();
  });

  it("switchSession paints the system prompt of the session it switched to", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    const { b, entryA } = attachSwitchFixture(provider);
    provider.sessionTabRegistry.openSessionFromPath = vi.fn(async () => b.session);
    const pushSystemPrompt = vi.spyOn(provider, "pushSystemPrompt").mockImplementation(() => {});

    await (provider as any).buildCommandContextActions(entryA).switchSession(PATH_B);

    expect(pushSystemPrompt).toHaveBeenCalledWith(
      { to: "session", sessionId: "session-B" },
      "session-B",
    );
  });

  it("T-2: control arm -- sidebar-origin switch paints the sidebar and routes submits to the target", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    registerRich(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const b = registerRich(provider, "session-B");
    provider.sessionTabRegistry.openSessionFromPath = vi.fn(async () => b.session);

    const entryA = provider.sessionTabRegistry.sessionRegistry.get("session-A");
    const result = await (provider as any).buildCommandContextActions(entryA).switchSession(PATH_B);

    expect(result).toEqual({ cancelled: false });
    expect(provider.editorSurfaceBySession.size).toBe(0);
    const snapshots = snapshotsOf("surface-sidebar", provider);
    expect(snapshots.at(-1)?.data?.sessionId).toBe("session-B");
    expect(postedKinds(provider.surfaces.get("surface-sidebar").host.webview)).toContain("history");

    await provider.handleSubmit({ kind: "submit", text: "hello", origin: "surface-sidebar" });
    expect(b.session.prompt).toHaveBeenCalledWith("hello");
  });

  it("T-3: a target that owns an editor surface is revealed; the calling surface is untouched", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    registerRich(provider, "session-A", { active: true });
    attachFakeSurface(provider, {
      id: "surface-editor-P",
      kind: "editor",
      sessionId: "session-A",
      panelActive: true,
    });
    stubHost(provider, "surface-editor-P");
    (provider as any).lastActiveSurfaceId = "surface-editor-P";
    registerRich(provider, "session-B");
    attachFakeSurface(provider, { id: "surface-editor-Q", kind: "editor", sessionId: "session-B" });
    stubHost(provider, "surface-editor-Q");
    provider.sessionTabRegistry.findOpenTabByPath = vi.fn(() => ({
      tabId: "tab-session-B",
      sessionId: "session-B",
      sessionPath: PATH_B,
      name: "B",
    }));
    const handleTabSwitch = vi.fn(async () => {
      (provider.sessionTabRegistry as any)._activeSessionId = "session-B";
    });
    provider.sessionTabRegistry.handleTabSwitch = handleTabSwitch;

    const entryA = provider.sessionTabRegistry.sessionRegistry.get("session-A");
    const result = await (provider as any).buildCommandContextActions(entryA).switchSession(PATH_B);

    expect(result).toEqual({ cancelled: false });
    expect(handleTabSwitch).toHaveBeenCalledWith("session-B", PATH_B);
    expect((provider.surfaces.get("surface-editor-Q").host as any).reveal).toHaveBeenCalledTimes(1);
    expect(provider.editorSurfaceBySession.get("session-A")).toBe("surface-editor-P");
    expect(postedKinds(provider.surfaces.get("surface-editor-P").host.webview)).not.toContain(
      "snapshot",
    );
  });

  it("T-4: the streaming guard still cancels before any session load", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    registerRich(provider, "session-A", { active: true, isStreaming: true });
    const openSession = vi.fn();
    provider.sessionTabRegistry.openSessionFromPath = openSession;

    const entryA = provider.sessionTabRegistry.sessionRegistry.get("session-A");
    const result = await (provider as any).buildCommandContextActions(entryA).switchSession(PATH_B);

    expect(result).toEqual({ cancelled: true });
    expect(openSession).not.toHaveBeenCalled();
  });

  it("T-5: a second switch issued from the retargeted surface moves ownership again", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    const { b } = attachSwitchFixture(provider);
    provider.sessionTabRegistry.openSessionFromPath = vi.fn(async () => b.session);
    const entryA = provider.sessionTabRegistry.sessionRegistry.get("session-A");
    await (provider as any).buildCommandContextActions(entryA).switchSession(PATH_B);

    const c = registerRich(provider, "session-C");
    provider.sessionTabRegistry.openSessionFromPath = vi.fn(async () => c.session);
    const entryB = provider.sessionTabRegistry.sessionRegistry.get("session-B");
    await (provider as any).buildCommandContextActions(entryB).switchSession(PATH_C);

    expect(provider.editorSurfaceBySession.get("session-C")).toBe("surface-editor-P");
    expect(provider.editorSurfaceBySession.has("session-B")).toBe(false);
    expect(snapshotsOf("surface-editor-P", provider).at(-1)?.data?.sessionId).toBe("session-C");

    await provider.handleSubmit({ kind: "submit", text: "go", origin: "surface-editor-P" });
    expect(c.session.prompt).toHaveBeenCalledWith("go");
    expect(b.session.prompt).not.toHaveBeenCalled();
  });

  describe("switchSession to the calling tab's own session file", () => {
    let ownFile: string;

    beforeEach(() => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-own-switch-"));
      ownFile = path.join(dir, "a.jsonl");
      fs.writeFileSync(ownFile, "");
      onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
    });

    function stubTabs(provider: any, tabSessionId: string, tabPath: string) {
      provider.sessionTabRegistry.findOpenTabByPath = vi.fn(() => ({
        tabId: `tab-${tabSessionId}`,
        sessionId: tabSessionId,
        sessionPath: tabPath,
        name: "tab",
      }));
      const handleTabSwitch = vi.fn(async () => {});
      const openSession = vi.fn();
      provider.sessionTabRegistry.handleTabSwitch = handleTabSwitch;
      provider.sessionTabRegistry.openSessionFromPath = openSession;
      const regenerate = vi.fn(async () => "session-A");
      provider.regenerateSessionWithNewServices = regenerate;
      return { handleTabSwitch, openSession, regenerate };
    }

    it("rebuilds the calling tab from its file instead of selecting the tab", async () => {
      const provider = makeProvider();
      stubRegistryCollaborators(provider);
      const { entryA } = attachSwitchFixture(provider);
      const { handleTabSwitch, openSession, regenerate } = stubTabs(provider, "session-A", ownFile);

      const result = await (provider as any)
        .buildCommandContextActions(entryA)
        .switchSession(ownFile);

      expect(result).toEqual({ cancelled: false });
      expect(regenerate).toHaveBeenCalledTimes(1);
      expect(regenerate).toHaveBeenCalledWith("session-A");
      expect(handleTabSwitch).not.toHaveBeenCalled();
      expect(openSession).not.toHaveBeenCalled();
    });

    it("rebuilds from the session's own file when no tab is found for the path", async () => {
      const provider = makeProvider();
      stubRegistryCollaborators(provider);
      const { entryA } = attachSwitchFixture(provider);
      const { handleTabSwitch, openSession, regenerate } = stubTabs(provider, "session-A", "");
      provider.sessionTabRegistry.findOpenTabByPath = vi.fn(() => undefined);
      entryA.session.sessionFile = ownFile;

      const result = await (provider as any)
        .buildCommandContextActions(entryA)
        .switchSession(ownFile);

      expect(result).toEqual({ cancelled: false });
      expect(regenerate).toHaveBeenCalledTimes(1);
      expect(regenerate).toHaveBeenCalledWith("session-A");
      expect(handleTabSwitch).not.toHaveBeenCalled();
      expect(openSession).not.toHaveBeenCalled();
    });

    it("still selects a tab that another session has open at that path", async () => {
      const provider = makeProvider();
      stubRegistryCollaborators(provider);
      const { entryA } = attachSwitchFixture(provider);
      const { handleTabSwitch, regenerate } = stubTabs(provider, "session-B", ownFile);

      const result = await (provider as any)
        .buildCommandContextActions(entryA)
        .switchSession(ownFile);

      expect(result).toEqual({ cancelled: false });
      expect(handleTabSwitch).toHaveBeenCalledWith("session-B", ownFile);
      expect(regenerate).not.toHaveBeenCalled();
    });

    it("runs the rebuild on the services chain, after the operation queued before it", async () => {
      const provider = makeProvider();
      stubRegistryCollaborators(provider);
      const { entryA } = attachSwitchFixture(provider);
      const { regenerate } = stubTabs(provider, "session-A", ownFile);
      let release!: () => void;
      const queued = provider.runServicesOp(
        () => new Promise<void>((resolve) => (release = resolve)),
      );

      const pending = (provider as any).buildCommandContextActions(entryA).switchSession(ownFile);
      await Promise.resolve();
      await Promise.resolve();
      expect(regenerate, "the rebuild must wait for the queued operation").not.toHaveBeenCalled();
      release();
      await queued;

      expect(await pending).toEqual({ cancelled: false });
      expect(regenerate).toHaveBeenCalledTimes(1);
    });

    it("is cancelled when the session is streaming", async () => {
      const provider = makeProvider();
      stubRegistryCollaborators(provider);
      const { a, entryA } = attachSwitchFixture(provider);
      const { regenerate } = stubTabs(provider, "session-A", ownFile);
      a.session.isStreaming = true;

      const result = await (provider as any)
        .buildCommandContextActions(entryA)
        .switchSession(ownFile);

      expect(result).toEqual({ cancelled: true });
      expect(regenerate).not.toHaveBeenCalled();
    });

    it("is cancelled when the session is compacting by the time the rebuild runs", async () => {
      const provider = makeProvider();
      stubRegistryCollaborators(provider);
      const { a, entryA } = attachSwitchFixture(provider);
      const { regenerate } = stubTabs(provider, "session-A", ownFile);
      a.session.isCompacting = true;

      const result = await (provider as any)
        .buildCommandContextActions(entryA)
        .switchSession(ownFile);

      expect(result).toEqual({ cancelled: true });
      expect(regenerate).not.toHaveBeenCalled();
    });

    it("is cancelled when the file is gone", async () => {
      const provider = makeProvider();
      stubRegistryCollaborators(provider);
      const { entryA } = attachSwitchFixture(provider);
      const gone = `${ownFile}.gone`;
      const { regenerate } = stubTabs(provider, "session-A", gone);

      const result = await (provider as any).buildCommandContextActions(entryA).switchSession(gone);

      expect(result).toEqual({ cancelled: true });
      expect(regenerate).not.toHaveBeenCalled();
    });

    it("is cancelled, and the services chain keeps running, when the rebuild fails", async () => {
      const provider = makeProvider();
      stubRegistryCollaborators(provider);
      const { entryA } = attachSwitchFixture(provider);
      const { regenerate } = stubTabs(provider, "session-A", ownFile);
      regenerate.mockRejectedValueOnce(new Error("boom"));

      const first = await (provider as any)
        .buildCommandContextActions(entryA)
        .switchSession(ownFile);
      const second = await (provider as any)
        .buildCommandContextActions(entryA)
        .switchSession(ownFile);

      expect(first).toEqual({ cancelled: true });
      expect(second).toEqual({ cancelled: false });
      expect(regenerate).toHaveBeenCalledTimes(2);
    });
  });

  it("T-6: handleForkFrom adds no undirected repaint of the calling surface", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    const a = registerRich(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    attachFakeSurface(provider, {
      id: "surface-editor-P",
      kind: "editor",
      sessionId: "session-A",
      panelActive: true,
    });
    stubHost(provider, "surface-editor-P");
    (provider as any).lastActiveSurfaceId = "surface-editor-P";
    const b = registerRich(provider, "session-B");
    provider.forkActiveSession = vi.fn(async () => {
      provider.sessionTabRegistry.registerNewTab(b.session);
      return b.session;
    });

    await provider.handleForkFrom("entry-1", a.session);

    expect(provider.forkActiveSession).toHaveBeenCalledWith("entry-1", a.session);
    const registerNewTab = provider.sessionTabRegistry.registerNewTab as ReturnType<typeof vi.fn>;
    expect(registerNewTab).toHaveBeenCalledTimes(1);
    expect(registerNewTab.mock.calls[0]?.[0]).toBe(b.session);
    expect((provider.sessionTabRegistry as any)._activeSessionId).toBe("session-B");
    expect(snapshotsOf("surface-sidebar", provider).at(-1)?.data?.sessionId).toBe("session-B");
    expect(snapshotsOf("surface-editor-P", provider)).toHaveLength(0);
  });

  it("T-7: the fork command action adds no undirected repaint of the calling surface", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    const { b, entryA } = attachSwitchFixture(provider);
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    provider.forkActiveSession = vi.fn(async () => {
      provider.sessionTabRegistry.registerNewTab(b.session);
      return b.session;
    });

    const result = await (provider as any).buildCommandContextActions(entryA).fork("entry-1");

    expect(result).toEqual({ cancelled: false });
    expect(provider.forkActiveSession).toHaveBeenCalledWith("entry-1", entryA.session, {
      position: undefined,
    });
    expect(provider.sessionTabRegistry.registerNewTab).toHaveBeenCalledTimes(1);
    expect(snapshotsOf("surface-editor-P", provider)).toHaveLength(0);
    expect(snapshotsOf("surface-sidebar", provider).at(-1)?.data?.sessionId).toBe("session-B");
  });

  it("T-9: a fork made from an editor face makes that face follow the forked session and keeps the source tab", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    const a = registerRich(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    attachFakeSurface(provider, {
      id: "surface-editor-P",
      kind: "editor",
      sessionId: "session-A",
      panelActive: true,
    });
    stubHost(provider, "surface-editor-P");
    const b = registerRich(provider, "session-B");
    provider.forkActiveSession = vi.fn(async () => {
      provider.sessionTabRegistry.registerNewTab(b.session);
      return b.session;
    });

    await provider.handleForkFrom("entry-1", a.session, "surface-editor-P");

    expect(provider.editorSurfaceBySession.get("session-B")).toBe("surface-editor-P");
    expect(provider.editorSurfaceBySession.has("session-A")).toBe(false);
    expect(provider.surfaces.get("surface-editor-P").sessionId).toBe("session-B");
    expect(snapshotsOf("surface-editor-P", provider).at(-1)?.data?.sessionId).toBe("session-B");
    expect(provider.sessionTabRegistry.sessionRegistry.has("session-A")).toBe(true);
  });

  function forkFixture(origin: string, forkedText: string | undefined) {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    const a = registerRich(provider, "session-A", { active: true });
    a.session.getUserMessagesForForking = () =>
      forkedText === undefined ? [] : [{ entryId: "entry-1", text: forkedText }];
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    attachFakeSurface(provider, {
      id: "surface-editor-P",
      kind: "editor",
      sessionId: "session-A",
      panelActive: true,
    });
    stubHost(provider, "surface-editor-P");
    const b = registerRich(provider, "session-B");
    provider.forkActiveSession = vi.fn(async () => {
      provider.sessionTabRegistry.registerNewTab(b.session);
      return b.session;
    });
    const injected = (surfaceId: string) =>
      provider.surfaces
        .get(surfaceId)
        .host.webview.postMessage.mock.calls.map((call: any[]) => call[0])
        .filter((message: any) => message.kind === "inject_text");
    return { provider, a, origin, injected };
  }

  it("T-9b: the text of the user message a fork started from goes back to the input of the editor face that follows the fork, and to no other face", async () => {
    const { provider, a, injected } = forkFixture("surface-editor-P", "reword this");

    await provider.handleForkFrom("entry-1", a.session, "surface-editor-P");

    expect(injected("surface-editor-P")).toEqual([
      { kind: "inject_text", text: "reword this", raw: true, replaceBody: true },
    ]);
    expect(injected("surface-sidebar")).toEqual([]);
  });

  it("T-9c: a fork made from the sidebar puts the text into the sidebar, not into the editor face that stays on the source", async () => {
    const { provider, a, injected } = forkFixture("surface-sidebar", "reword this");

    await provider.handleForkFrom("entry-1", a.session, "surface-sidebar");

    expect(injected("surface-sidebar")).toEqual([
      { kind: "inject_text", text: "reword this", raw: true, replaceBody: true },
    ]);
    expect(injected("surface-editor-P")).toEqual([]);
  });

  it("T-9d: a fork from a command with no origin sends the text to every face that shows the fork", async () => {
    const { provider, a, injected } = forkFixture("", "reword this");

    await provider.handleForkFrom("entry-1", a.session);

    expect(injected("surface-sidebar")).toHaveLength(1);
    expect(injected("surface-editor-P")).toEqual([]);
  });

  it("T-9e: nothing is put into the input when the entry has no text", async () => {
    const { provider, a, injected } = forkFixture("surface-sidebar", undefined);

    await provider.handleForkFrom("entry-1", a.session, "surface-sidebar");

    expect(injected("surface-sidebar")).toEqual([]);
  });

  it("T-9f: a fork whose editor face closed on the way, with no face left to show the fork, drops the text with one warn", async () => {
    const { provider, a } = forkFixture("surface-editor-P", "reword this");
    const editorPost = provider.surfaces.get("surface-editor-P").host.webview.postMessage;
    const sidebarPost = provider.surfaces.get("surface-sidebar").host.webview.postMessage;
    provider.detachSurface("surface-sidebar");
    const fork = provider.forkActiveSession;
    provider.forkActiveSession = vi.fn(async (...args: unknown[]) => {
      const forked = await fork(...args);
      provider.detachSurface("surface-editor-P");
      return forked;
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      await provider.handleForkFrom("entry-1", a.session, "surface-editor-P");

      const posted = [...editorPost.mock.calls, ...sidebarPost.mock.calls].map((c: any[]) => c[0]);
      expect(posted.filter((m: any) => m.kind === "inject_text")).toEqual([]);
      const warned = warnSpy.mock.calls.filter((call) => String(call[0]).includes("inject_text"));
      expect(warned).toHaveLength(1);
      expect(String(warned[0]![0])).toContain("session-B");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("T-10: a fork made from the sidebar leaves the editor face on its own session", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    const a = registerRich(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    attachFakeSurface(provider, {
      id: "surface-editor-P",
      kind: "editor",
      sessionId: "session-A",
      panelActive: true,
    });
    stubHost(provider, "surface-editor-P");
    const b = registerRich(provider, "session-B");
    provider.forkActiveSession = vi.fn(async () => {
      provider.sessionTabRegistry.registerNewTab(b.session);
      return b.session;
    });

    await provider.handleForkFrom("entry-1", a.session, "surface-sidebar");

    expect(provider.editorSurfaceBySession.get("session-A")).toBe("surface-editor-P");
    expect(provider.surfaces.get("surface-editor-P").sessionId).toBe("session-A");
    expect(snapshotsOf("surface-editor-P", provider)).toHaveLength(0);
    expect(snapshotsOf("surface-sidebar", provider).at(-1)?.data?.sessionId).toBe("session-B");
  });

  it("T-11: /new typed in an editor face makes that face follow the new session; the palette and the sidebar do not", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    registerRich(provider, "session-A", { active: true });
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    attachFakeSurface(provider, {
      id: "surface-editor-P",
      kind: "editor",
      sessionId: "session-A",
      panelActive: true,
    });
    stubHost(provider, "surface-editor-P");
    const created = [registerRich(provider, "session-B"), registerRich(provider, "session-C")];
    (SessionManager as any).create = vi.fn(() => ({ getEntries: () => [] }));
    provider.createMainSession = vi.fn(async () => ({ session: created.shift()!.session }));

    try {
      await provider.commandRoutes.new_session({ kind: "new_session", origin: "surface-sidebar" });
      expect(provider.editorSurfaceBySession.get("session-A")).toBe("surface-editor-P");

      await provider.commandRoutes.new_session({
        kind: "new_session",
        origin: "surface-editor-P",
      });
      expect(provider.editorSurfaceBySession.get("session-C")).toBe("surface-editor-P");
      expect(provider.editorSurfaceBySession.has("session-A")).toBe(false);
      expect(snapshotsOf("surface-editor-P", provider).at(-1)?.data?.sessionId).toBe("session-C");
    } finally {
      delete (SessionManager as any).create;
    }
  });

  it("T-8: switching to an already-live tab-less session reuses its registry entry", async () => {
    const provider = makeProvider();
    stubRegistryCollaborators(provider);
    const { entryA } = attachSwitchFixture(provider);
    attachFakeSurface(provider, { id: "surface-sidebar", kind: "sidebar" });
    const { entry: entryB } = registerRich(provider, "session-B");
    provider.sessionTabRegistry.openSessionFromPath = vi.fn(async () =>
      makeRichSession("session-B"),
    );

    await (provider as any).buildCommandContextActions(entryA).switchSession(PATH_B);

    expect(provider.sessionTabRegistry.registerNewTab).not.toHaveBeenCalled();
    expect(provider.sessionTabRegistry.sessionRegistry.get("session-B")).toBe(entryB);
    expect(
      provider.sessionTabRegistry.openTabs.filter((t: any) => t.sessionId === "session-B"),
    ).toHaveLength(1);
    expect(snapshotsOf("surface-sidebar", provider).at(-1)?.data?.sessionId).toBe("session-B");
    expect(snapshotsOf("surface-editor-P", provider).at(-1)?.data?.sessionId).toBe("session-B");
  });
});

describe("a submit whose prompt() has not settled", () => {
  const FACE = "surface-sidebar";

  function makePendingPromptFixture() {
    const provider = makeProvider();
    provider.checkpointManager.pushToolCheckpointMap = vi.fn();
    const releases: Array<() => void> = [];
    const session: any = {
      sessionId: "session-A",
      sessionName: undefined,
      model: undefined,
      thinkingLevel: "off",
      isStreaming: false,
      messages: [],
      prompt: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            releases.push(resolve);
          }),
      ),
      setThinkingLevel: vi.fn(),
      setModel: vi.fn(async () => {}),
      getAvailableThinkingLevels: () => [],
      sessionManager: {
        getBranch: () => [],
        buildContextEntries: () => [],
        getEntries: () => [],
        getEntryCount: () => 0,
        getLeafId: () => null,
      },
    };
    const entry = {
      sessionId: "session-A",
      tabId: "tab-session-A",
      session,
      uiCache: createSessionExtUiCache(),
      pendingToolCallIds: new Set<string>(),
    };
    provider.sessionTabRegistry.sessionRegistry.set("session-A", entry);
    (provider.sessionTabRegistry as any)._activeSessionId = "session-A";
    const face = attachFakeSurface(provider, { id: FACE, kind: "sidebar" });
    return { provider, session, entry, face, releases };
  }

  type PendingPromptFixture = ReturnType<typeof makePendingPromptFixture>;

  function submit(f: PendingPromptFixture, text: string): Promise<void> {
    return f.provider.handleCommand(
      boundComposerCommand(f.provider, { kind: "submit", text, origin: FACE }),
    );
  }

  function settle(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function snapshotsPosted(f: PendingPromptFixture): any[] {
    return f.face.postMessage.mock.calls
      .map((c: any[]) => c[0])
      .filter((e: any) => e.kind === "snapshot");
  }

  function kindsPosted(f: PendingPromptFixture): string[] {
    return f.face.postMessage.mock.calls.map((c: any[]) => c[0].kind);
  }

  async function withOpenWindow(
    run: (f: PendingPromptFixture, first: Promise<void>) => Promise<void>,
  ): Promise<void> {
    const f = makePendingPromptFixture();
    const first = submit(f, "first");
    try {
      expect(f.session.prompt, "the first submit must be inside prompt()").toHaveBeenCalledTimes(1);
      expect(f.session.isStreaming, "pre-processing leaves isStreaming false").toBe(false);
      f.face.postMessage.mockClear();
      await run(f, first);
    } finally {
      f.releases.forEach((release) => release());
      await first;
    }
  }

  it("set_thinking pushes a snapshot that still reports streaming", async () => {
    await withOpenWindow(async (f) => {
      await f.provider.handleCommand({ kind: "set_thinking", level: "high", origin: FACE });

      const snapshots = snapshotsPosted(f);
      expect(snapshots.length, "set_thinking must push a snapshot").toBeGreaterThan(0);
      expect(
        snapshots.at(-1).data.streaming,
        "the snapshot would flip the webview to idle while the submit is still inside prompt()",
      ).toBe(true);
    });
  });

  it("apply_model pushes a snapshot that still reports streaming", async () => {
    await withOpenWindow(async (f) => {
      const model = { provider: "openai", id: "model-x", contextWindow: 1000, reasoning: false };
      f.provider.modelRegistry = { getAvailable: () => [model], find: () => model };
      await f.provider.handleCommand({ kind: "choose_model", origin: FACE });
      const catalog = f.face.postMessage.mock.calls
        .map((c: any[]) => c[0])
        .find((e: any) => e.kind === "model_catalog");
      expect(catalog, "choose_model must open a model picker").toBeDefined();
      f.face.postMessage.mockClear();

      await f.provider.handleCommand({
        kind: "apply_model",
        modelId: model.id,
        provider: model.provider,
        requestId: catalog.requestId,
        origin: FACE,
      });

      expect(f.session.setModel, "apply_model must reach setModel").toHaveBeenCalledWith(model);
      const snapshots = snapshotsPosted(f);
      expect(snapshots.length, "apply_model must push a snapshot").toBeGreaterThan(0);
      expect(
        snapshots.at(-1).data.streaming,
        "the snapshot would flip the webview to idle while the submit is still inside prompt()",
      ).toBe(true);
    });
  });

  it("compaction_end pushes a snapshot that still reports streaming", async () => {
    await withOpenWindow(async (f) => {
      const subscriber = f.provider.createSessionSubscriber(f.entry);

      subscriber({ type: "compaction_end", reason: "threshold", aborted: false });

      const snapshots = snapshotsPosted(f);
      expect(snapshots.length, "compaction_end must push a snapshot").toBeGreaterThan(0);
      expect(
        snapshots.at(-1).data.streaming,
        "the snapshot would flip the webview to idle while the submit is still inside prompt()",
      ).toBe(true);
    });
  });

  it("control arm -- with no submit in flight a pushed snapshot reports not streaming", async () => {
    const f = makePendingPromptFixture();

    await f.provider.handleCommand({ kind: "set_thinking", level: "high", origin: FACE });

    const snapshots = snapshotsPosted(f);
    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots.at(-1).data.streaming).toBe(false);
  });

  it("a second normal submit does not call prompt() and is answered with a notice", async () => {
    await withOpenWindow(async (f) => {
      const second = submit(f, "second");
      await settle();

      expect(
        f.session.prompt,
        "the second submit must be stopped before it reaches the session",
      ).toHaveBeenCalledTimes(1);
      expect(kindsPosted(f), "the stop is reported as a notice").toContain("notice");
      expect(
        kindsPosted(f),
        "a fault would drop the webview out of streaming and hide the steer controls",
      ).not.toContain("fault");

      f.releases.forEach((release) => release());
      await second;
    });
  });

  it("pushes a final idle snapshot when prompt() settles after a snapshot taken inside the window", async () => {
    const f = makePendingPromptFixture();
    const first = submit(f, "first");
    expect(f.session.prompt, "the first submit must be inside prompt()").toHaveBeenCalledTimes(1);
    await f.provider.handleCommand({ kind: "set_thinking", level: "high", origin: FACE });
    const insideWindow = snapshotsPosted(f);
    expect(insideWindow.at(-1).data.streaming, "the in-window snapshot reports streaming").toBe(
      true,
    );

    f.releases.forEach((release) => release());
    await first;

    const afterSettle = snapshotsPosted(f);
    expect(afterSettle.length - insideWindow.length, "settling pushes exactly one snapshot").toBe(
      1,
    );
    expect(
      afterSettle.at(-1).data.streaming,
      "the final snapshot replaces the stale streaming:true the webview still holds",
    ).toBe(false);
  });

  it("control arm -- no final snapshot is pushed when the session is still streaming at settle", async () => {
    const f = makePendingPromptFixture();
    const first = submit(f, "first");
    expect(f.session.prompt, "the first submit must be inside prompt()").toHaveBeenCalledTimes(1);
    const beforeSettle = snapshotsPosted(f).length;

    f.session.isStreaming = true;
    f.releases.forEach((release) => release());
    await first;

    expect(
      snapshotsPosted(f).length - beforeSettle,
      "a run still in progress will end through run_end, not through a snapshot",
    ).toBe(0);
  });

  it("control arm -- a submit after the first prompt() settled calls prompt() again", async () => {
    const f = makePendingPromptFixture();
    const first = submit(f, "first");
    f.releases.forEach((release) => release());
    await first;

    const second = submit(f, "second");
    f.releases.forEach((release) => release());
    await second;

    expect(f.session.prompt).toHaveBeenCalledTimes(2);
    expect(kindsPosted(f)).not.toContain("notice");
  });
});

describe("handlers address the session shown by the origin surface when it is not the active session", () => {
  const SIDEBAR = "surface-sidebar";
  const EDITOR_P = "surface-editor-P";
  const FILE_F = "/sessions/f.jsonl";
  const FILE_S = "/sessions/s.jsonl";

  type Face = { id: string; postMessage: ReturnType<typeof vi.fn> };

  function makeSession(tag: "S" | "F" | "X", opts: { isStreaming?: boolean } = {}): any {
    const lower = tag.toLowerCase();
    const userEntry = (id: string) => ({
      id,
      parentId: "p0",
      type: "message",
      message: { role: "user", content: "q" },
    });
    return {
      sessionId: `session-${tag}`,
      sessionFile: `/sessions/${lower}.jsonl`,
      prompt: vi.fn().mockResolvedValue(undefined),
      navigateTree: vi.fn().mockResolvedValue({ cancelled: false }),
      getUserMessagesForForking: vi.fn(() => [
        { entryId: "e1", text: "first question" },
        { entryId: "e2", text: "second  question\nwith a break" },
      ]),
      messages: [],
      isStreaming: opts.isStreaming ?? false,
      model: undefined,
      sessionName: undefined,
      getAvailableThinkingLevels: () => [],
      subscribe: vi.fn(() => () => {}),
      bindExtensions: vi.fn(async () => {}),
      sessionManager: {
        getBranch: () => [],
        getEntries: () => [],
        getEntryCount: () => 0,
        buildContextEntries: () => [],
        getTree: vi.fn(() => [{ entry: userEntry(`${lower}-1`), children: [] }]),
        getLeafId: vi.fn(() => `${lower}-1`),
        getEntry: vi.fn((id: string) => userEntry(id)),
        getLabel: vi.fn(() => undefined),
        appendLabelChange: vi.fn(),
        getSessionDir: () => "/dir",
        getSessionFile: () => undefined,
        getCustomSessionDir: () => undefined,
      },
    };
  }

  function register(provider: any, session: any, active: boolean): any {
    const entry = {
      sessionId: session.sessionId,
      tabId: `tab-${session.sessionId}`,
      session,
      uiCache: createSessionExtUiCache(),
    };
    provider.sessionTabRegistry.sessionRegistry.set(session.sessionId, entry);
    if (active) (provider.sessionTabRegistry as any)._activeSessionId = session.sessionId;
    return entry;
  }

  function buildFixture(opts: {
    active: "S" | "F";
    editorShows?: "S" | "F";
    lastActive: "sidebar" | "editor";
    sStreaming?: boolean;
    fStreaming?: boolean;
  }) {
    const provider = makeProvider();
    const checkpoints: any[] = [];
    provider.checkpointManager = {
      updateGitBranch: vi.fn(),
      loadCheckpoints: vi.fn(),
      validateCheckpoints: vi.fn(),
      rebuildToolCheckpointMapFromHistory: vi.fn(),
      pushToolCheckpointMap: vi.fn(),
      isCheckpointEnabled: () => false,
      getCheckpoints: () => checkpoints,
    };
    provider.servicesConfig = {};
    const S = makeSession("S", { isStreaming: opts.sStreaming });
    const F = makeSession("F", { isStreaming: opts.fStreaming });
    const entryS = register(provider, S, opts.active === "S");
    const entryF = register(provider, F, opts.active === "F");
    const sidebar: Face = attachFakeSurface(provider, { id: SIDEBAR, kind: "sidebar" });
    let editor: Face | undefined;
    if (opts.editorShows) {
      editor = attachFakeSurface(provider, {
        id: EDITOR_P,
        kind: "editor",
        sessionId: `session-${opts.editorShows}`,
        panelActive: true,
      });
      const host = provider.surfaces.get(EDITOR_P).host;
      host.reveal = vi.fn();
      host.setTitle = vi.fn();
    }
    provider.lastActiveSurfaceId = opts.lastActive === "editor" ? EDITOR_P : SIDEBAR;
    return { provider, checkpoints, S, F, entryS, entryF, sidebar, editor };
  }

  function posted(face: Face, kind: string): any[] {
    return face.postMessage.mock.calls.map((c: any[]) => c[0]).filter((m: any) => m.kind === kind);
  }

  function treeNodeIds(face: Face, kind: string): string[][] {
    return posted(face, kind).map((m) => m.nodes.map((n: any) => n.id));
  }

  function snapshotSessionIds(face: Face): string[] {
    return posted(face, "snapshot").map((m) => m.data?.sessionId);
  }

  function checkpointFor(sessionId: string, entryId: string): any {
    return {
      id: "cp-1",
      label: "cp",
      origin: "manual",
      createdAt: 1,
      sessionId,
      sessionName: "n",
      entryId,
    };
  }

  describe("tree handlers", () => {
    function expectTreeDataFromF(editor: Face, sidebar: Face): void {
      expect.soft(treeNodeIds(editor, "tree_data")).toEqual([["f-1"]]);
      expect
        .soft(
          posted(editor, "tree_data").flatMap((m) =>
            m.nodes.flatMap((n: any) => n.checkpoints ?? []).map((c: any) => c.isCurrentSession),
          ),
        )
        .toEqual([true]);
      expect.soft(treeNodeIds(sidebar, "tree_data")).toEqual([]);
    }

    it("G1a: tree_open from the focused editor surface showing F delivers tree_data built from F to that surface", async () => {
      const { provider, checkpoints, sidebar, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
      });
      checkpoints.push(checkpointFor("session-F", "f-1"));

      await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });

      expectTreeDataFromF(editor!, sidebar);
    });

    it("G1b: tree_open from the editor surface showing F is not answered on the focused sidebar", async () => {
      const { provider, checkpoints, sidebar, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "sidebar",
      });
      checkpoints.push(checkpointFor("session-F", "f-1"));

      await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });

      expectTreeDataFromF(editor!, sidebar);
    });

    it("G1c: control arm -- tree_open from an editor surface showing the active session delivers tree_data built from it", async () => {
      const { provider, editor } = buildFixture({
        active: "S",
        editorShows: "S",
        lastActive: "editor",
      });

      await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });

      expect(treeNodeIds(editor!, "tree_data")).toEqual([["s-1"]]);
    });

    it("G1x: the /tree command from the focused editor surface showing F delivers tree_data built from F to that surface", async () => {
      const { provider, checkpoints, sidebar, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
      });
      checkpoints.push(checkpointFor("session-F", "f-1"));

      await provider.handleCommand({ kind: "exec_command", label: "/tree", origin: EDITOR_P });

      expectTreeDataFromF(editor!, sidebar);
    });

    it("G1r: refreshTreeIfOpen sends each displayed session's tree to the surfaces showing it", () => {
      const { provider, sidebar, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
      });

      provider.refreshTreeIfOpen();

      expect.soft(treeNodeIds(editor!, "tree_refresh")).toEqual([["f-1"]]);
      expect.soft(treeNodeIds(sidebar, "tree_refresh")).toEqual([["s-1"]]);
    });

    it("G1n: tree_navigate from the editor surface showing F navigates F and reports to that surface", async () => {
      const { provider, S, F, sidebar, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "sidebar",
      });

      await provider.handleCommand({ kind: "tree_navigate", targetId: "f-1", origin: EDITOR_P });

      expect.soft(F.navigateTree).toHaveBeenCalledTimes(1);
      expect.soft(S.navigateTree).not.toHaveBeenCalled();
      expect.soft(posted(editor!, "tree_navigate_result").map((m) => m.success)).toEqual([true]);
      expect.soft(snapshotSessionIds(editor!).at(-1)).toBe("session-F");
      expect.soft(snapshotSessionIds(sidebar)).toEqual([]);
      expect.soft(posted(sidebar, "tree_navigate_result")).toHaveLength(0);
    });

    it("G3: tree_navigate onto a user message hands its text to the input of the surface that asked, to be used only while the input is empty", async () => {
      const { provider, F, sidebar, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "sidebar",
      });
      F.navigateTree.mockResolvedValueOnce({ cancelled: false, editorText: "reword me" });
      F.navigateTree.mockResolvedValueOnce({ cancelled: false });
      F.navigateTree.mockResolvedValueOnce({ cancelled: true, editorText: "never" });

      await provider.handleCommand({ kind: "tree_navigate", targetId: "f-1", origin: EDITOR_P });
      await provider.handleCommand({ kind: "tree_navigate", targetId: "f-1", origin: EDITOR_P });
      await provider.handleCommand({ kind: "tree_navigate", targetId: "f-1", origin: EDITOR_P });

      expect(posted(editor!, "inject_text")).toEqual([
        {
          kind: "inject_text",
          text: "reword me",
          raw: true,
          ifEmpty: true,
          sessionId: "session-F",
        },
      ]);
      expect(posted(sidebar, "inject_text")).toHaveLength(0);
    });

    it("G8: tree_open sends the initial filter of the treeFilterMode setting to the surface that opened it", async () => {
      const { provider, sidebar, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "sidebar",
      });
      provider.settingsManager = { getTreeFilterMode: () => "labeled-only" };

      await provider.handleCommand({ kind: "tree_open", origin: EDITOR_P });

      expect(posted(editor!, "tree_data").map((m) => m.filterMode)).toEqual(["labeled-only"]);
      expect(posted(sidebar, "tree_data")).toHaveLength(0);
    });

    it("G1e: edit_and_resend from the editor surface showing F navigates F before prompting F", async () => {
      const { provider, S, F } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "sidebar",
      });
      const firstCall = (fn: ReturnType<typeof vi.fn>) =>
        fn.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY;

      await provider.handleCommand({
        kind: "edit_and_resend",
        entryId: "f-1",
        text: "edited",
        origin: EDITOR_P,
      });

      expect.soft(F.navigateTree).toHaveBeenCalledTimes(1);
      expect.soft(S.navigateTree).not.toHaveBeenCalled();
      expect.soft(F.prompt).toHaveBeenCalledTimes(1);
      expect.soft(firstCall(F.navigateTree)).toBeLessThan(firstCall(F.prompt));
    });

    it("G1l: tree_label_edit from the editor surface showing F labels F's entry and reports to that surface", async () => {
      const { provider, S, F, sidebar, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "sidebar",
      });

      await provider.handleCommand({
        kind: "tree_label_edit",
        entryId: "f-1",
        label: "x",
        origin: EDITOR_P,
      });

      expect.soft(F.sessionManager.appendLabelChange).toHaveBeenCalledWith("f-1", "x");
      expect.soft(S.sessionManager.appendLabelChange).not.toHaveBeenCalled();
      expect.soft(posted(editor!, "tree_label_updated")).toHaveLength(1);
      expect.soft(posted(sidebar, "tree_label_updated")).toHaveLength(0);
    });

    it("G1s: tree_show_summary from the editor surface showing F reads F's entry and answers that surface", async () => {
      const { provider, S, F, sidebar, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "sidebar",
      });
      F.sessionManager.getEntry.mockImplementation((id: string) =>
        id === "b-1"
          ? { id: "b-1", parentId: "f-1", type: "branch_summary", summary: "sum" }
          : { id, parentId: "p0", type: "message", message: { role: "user", content: "q" } },
      );
      F.sessionManager.getBranch = () => [{ id: "f-1" }];

      await provider.handleCommand({
        kind: "tree_show_summary",
        summaryId: "b-1",
        origin: EDITOR_P,
      });

      expect.soft(F.sessionManager.getEntry).toHaveBeenCalledWith("b-1");
      expect.soft(S.sessionManager.getEntry).not.toHaveBeenCalledWith("b-1");
      expect
        .soft(
          posted(editor!, "show_branch_summary").map((m) => [m.summaryId, m.parentId, m.summary]),
        )
        .toEqual([["b-1", "f-1", "sum"]]);
      expect.soft(posted(sidebar, "show_branch_summary")).toHaveLength(0);
    });

    it("G1t: the navigateTree command action of F navigates F and repaints the surface showing F", async () => {
      const { provider, S, F, entryF, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "sidebar",
      });

      await (provider as any).buildCommandContextActions(entryF).navigateTree("f-1");

      expect.soft(F.navigateTree).toHaveBeenCalledTimes(1);
      expect.soft(S.navigateTree).not.toHaveBeenCalled();
      expect.soft((provider.sessionTabRegistry as any)._activeSessionId).toBe("session-S");
      expect.soft(snapshotSessionIds(editor!).at(-1)).toBe("session-F");
    });
  });

  describe("fork handlers", () => {
    let openSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      openSpy = vi.fn(() => ({ createBranchedSession: vi.fn(() => undefined) }));
      (SessionManager as any).open = openSpy;
    });

    afterEach(() => {
      delete (SessionManager as any).open;
    });

    it("G2a: fork_from on the editor surface showing F branches F's session file", async () => {
      const { provider } = buildFixture({ active: "S", editorShows: "F", lastActive: "editor" });

      await provider.handleCommand({ kind: "fork_from", entryId: "e1", origin: EDITOR_P });

      expect(openSpy.mock.calls).toEqual([[FILE_F, "/dir"]]);
    });

    async function openForkSelector(
      f: ReturnType<typeof buildFixture>,
      start: () => Promise<void>,
    ): Promise<{ list: any; running: Promise<void> }> {
      const running = start();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const list = posted(f.editor!, "item_list").at(-1);
      return { list, running };
    }

    async function chooseForkEntry(
      f: ReturnType<typeof buildFixture>,
      list: any,
      itemId: string,
      running: Promise<void>,
    ): Promise<void> {
      await f.provider.handleCommand({
        kind: "pick_item",
        pickerId: list.pickerId,
        itemId,
        origin: EDITOR_P,
      });
      await running;
    }

    const forkEntryPoints: Array<[string, (f: ReturnType<typeof buildFixture>) => Promise<void>]> =
      [
        [
          "a /fork submit",
          (f) =>
            f.provider.handleCommand(
              boundComposerCommand(f.provider, { kind: "submit", text: "/fork", origin: EDITOR_P }),
            ),
        ],
        ["the fork command", (f) => f.provider.handleCommand({ kind: "fork", origin: EDITOR_P })],
        [
          "the /fork command run by label",
          (f) =>
            f.provider.handleCommand({ kind: "exec_command", label: "/fork", origin: EDITOR_P }),
        ],
      ];

    for (const [name, run] of forkEntryPoints) {
      it(`G1a: ${name} from the editor surface showing F lists F's user messages, newest first, and forks from the one picked`, async () => {
        const f = buildFixture({ active: "S", editorShows: "F", lastActive: "editor" });

        const { list, running } = await openForkSelector(f, () => run(f));

        expect(list.title).toBe("Fork from message");
        expect(list.items.map((item: any) => [item.id, item.label])).toEqual([
          ["e2", "second question with a break"],
          ["e1", "first question"],
        ]);
        expect(posted(f.sidebar, "item_list")).toHaveLength(0);
        expect(f.S.getUserMessagesForForking).not.toHaveBeenCalled();
        expect(openSpy).not.toHaveBeenCalled();

        await chooseForkEntry(f, list, "e1", running);

        expect(openSpy.mock.calls).toEqual([[FILE_F, "/dir"]]);
      });
    }

    it("G1b: dismissing the fork selector forks nothing", async () => {
      const f = buildFixture({ active: "S", editorShows: "F", lastActive: "editor" });

      const { list, running } = await openForkSelector(f, () =>
        f.provider.handleCommand({ kind: "fork", origin: EDITOR_P }),
      );
      await chooseForkEntry(f, list, "__cancel__", running);

      expect(openSpy).not.toHaveBeenCalled();
    });

    it("G1c: the palette command forks from the latest message without a selector", async () => {
      const f = buildFixture({ active: "S", editorShows: "F", lastActive: "editor" });

      await f.provider.handleCommand({ kind: "fork", latest: true, origin: EDITOR_P });

      expect(posted(f.editor!, "item_list")).toHaveLength(0);
      expect(f.F.getUserMessagesForForking).toHaveBeenCalledTimes(1);
      expect(openSpy.mock.calls).toEqual([[FILE_F, "/dir"]]);
    });

    it("G1d: a session with no user message says so instead of opening an empty selector", async () => {
      const f = buildFixture({ active: "S", editorShows: "F", lastActive: "editor" });
      f.F.getUserMessagesForForking.mockReturnValue([]);

      await f.provider.handleCommand({ kind: "fork", origin: EDITOR_P });

      expect(posted(f.editor!, "item_list")).toHaveLength(0);
      expect(openSpy).not.toHaveBeenCalled();
    });

    it("G2c: control arm -- fork_from on an editor surface showing the active session branches its session file", async () => {
      const { provider } = buildFixture({ active: "S", editorShows: "S", lastActive: "editor" });

      await provider.handleCommand({ kind: "fork_from", entryId: "e1", origin: EDITOR_P });

      expect(openSpy.mock.calls).toEqual([[FILE_S, "/dir"]]);
    });

    it("G2d-1: the fork command action of F branches F's session file", async () => {
      const { provider, entryF } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
      });

      await (provider as any).buildCommandContextActions(entryF).fork("e1");

      expect(openSpy.mock.calls).toEqual([[FILE_F, "/dir"]]);
    });

    it("G2d-2: the fork command action of idle F is not cancelled by a streaming active session", async () => {
      const { provider, entryF } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
        sStreaming: true,
      });

      await (provider as any).buildCommandContextActions(entryF).fork("e1");

      expect(openSpy.mock.calls).toEqual([[FILE_F, "/dir"]]);
    });
  });

  describe("extension UI delivery from a session's bridge", () => {
    let warnSpy: any;

    beforeEach(() => {
      warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
      warnSpy.mockRestore();
    });

    function bridgeFor(provider: any, sessionId: string): any {
      provider.buildSessionUiContext(sessionId, createSessionExtUiCache());
      return capturedBridge;
    }

    function droppedWarnings(): number {
      return warnSpy.mock.calls.filter(
        (c: any[]) => typeof c[0] === "string" && c[0].startsWith("[ui-routing] dropped"),
      ).length;
    }

    function overlayMessages(face: Face): string[][] {
      return face.postMessage.mock.calls
        .map((c: any[]) => c[0])
        .filter((m: any) => String(m.kind).startsWith("ext_custom"))
        .map((m: any) => [m.kind, m.overlayId]);
    }

    const open = (overlayId: string) => ({ kind: "ext_custom_open", overlayId, lines: [] });

    it("G3a: an overlay opened by F while another session is active reaches the focused editor surface showing F", () => {
      const { provider, sidebar, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
      });

      bridgeFor(provider, "session-F").postEvent(open("o1"));

      expect.soft(overlayMessages(editor!)).toEqual([["ext_custom_open", "o1"]]);
      expect.soft(overlayMessages(sidebar)).toEqual([]);
      expect.soft(droppedWarnings()).toBe(0);
    });

    it("G3b: an overlay opened by F while the sidebar is focused reaches the only surface showing F", () => {
      const { provider, sidebar, editor } = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "sidebar",
      });

      bridgeFor(provider, "session-F").postEvent(open("o1"));

      expect.soft(overlayMessages(editor!)).toEqual([["ext_custom_open", "o1"]]);
      expect.soft(overlayMessages(sidebar)).toEqual([]);
      expect.soft(droppedWarnings()).toBe(0);
    });

    it("G3p: an open overlay keeps receiving its updates and close on the surface it opened on", () => {
      const { provider, sidebar, editor } = buildFixture({
        active: "F",
        editorShows: "F",
        lastActive: "editor",
      });
      const bridge = bridgeFor(provider, "session-F");

      bridge.postEvent(open("o1"));
      provider.lastActiveSurfaceId = SIDEBAR;
      bridge.postEvent({ kind: "ext_custom_update", overlayId: "o1", lines: [] });
      bridge.postEvent({ kind: "ext_custom_close", overlayId: "o1" });
      bridge.postEvent(open("o2"));

      expect.soft(overlayMessages(editor!)).toEqual([
        ["ext_custom_open", "o1"],
        ["ext_custom_update", "o1"],
        ["ext_custom_close", "o1"],
      ]);
      expect.soft(overlayMessages(sidebar)).toEqual([["ext_custom_open", "o2"]]);
    });

    it("G3c: control arm -- an overlay opened by the active session reaches the sidebar that shows it", () => {
      const { provider, sidebar } = buildFixture({ active: "F", lastActive: "sidebar" });

      bridgeFor(provider, "session-F").postEvent(open("o1"));

      expect(overlayMessages(sidebar)).toEqual([["ext_custom_open", "o1"]]);
    });

    it("G3e: an overlay from a session no surface shows is still dropped with a single warning", () => {
      const { provider, sidebar } = buildFixture({ active: "S", lastActive: "sidebar" });
      const bridge = bridgeFor(provider, "session-F");

      bridge.postEvent(open("o1"));
      bridge.postEvent(open("o2"));

      expect.soft(overlayMessages(sidebar)).toEqual([]);
      expect.soft(droppedWarnings()).toBe(1);
    });

    it("G4w: the bridge reports whether any surface shows its session", () => {
      const { provider } = buildFixture({ active: "S", editorShows: "F", lastActive: "editor" });

      const shownForF = bridgeFor(provider, "session-F").hasOverlaySurface();
      const shownForX = bridgeFor(provider, "session-X").hasOverlaySurface();

      expect(shownForF).toBe(true);
      expect(shownForX).toBe(false);
    });
  });

  describe("busy-session guards", () => {
    const STREAMING_SWITCH_WARNING = "Cannot switch session while streaming is in progress.";
    const STREAMING_FORK_WARNING = "Cannot fork while streaming is in progress.";
    const TRUST_DEFER_WARNING =
      "Trust decision saved — a tab that is still busy applies it when its response finishes.";
    const PATH_X = "/sessions/x.jsonl";

    type Fixture = ReturnType<typeof buildFixture>;

    let openSpy: ReturnType<typeof vi.fn>;
    let warnings: ReturnType<typeof vi.fn>;
    let closers: Array<() => Promise<void>>;

    beforeEach(async () => {
      openSpy = vi.fn(() => ({ createBranchedSession: vi.fn(() => undefined) }));
      (SessionManager as any).open = openSpy;
      const vscode: any = await import("vscode");
      warnings = vscode.window.showWarningMessage;
      warnings.mockClear();
      closers = [];
    });

    afterEach(async () => {
      for (const close of closers) await close();
      delete (SessionManager as any).open;
    });

    function warned(): string[] {
      return warnings.mock.calls.map((c: any[]) => c[0]);
    }

    function entryOf(f: Fixture, session: any): any {
      return f.provider.sessionTabRegistry.sessionRegistry.get(session.sessionId);
    }

    function openWindow(f: Fixture, session: any, origin: string): () => Promise<void> {
      const releases: Array<() => void> = [];
      session.prompt = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            releases.push(resolve);
          }),
      );
      const first = f.provider.handleCommand(
        boundComposerCommand(f.provider, { kind: "submit", text: "first", origin }),
      );
      expect(session.prompt, "the submit must be inside prompt()").toHaveBeenCalledTimes(1);
      expect(entryOf(f, session).promptsInFlight, "the submit must be counted in flight").toBe(1);
      expect(session.isStreaming, "pre-processing leaves isStreaming false").toBe(false);
      const close = async () => {
        releases.forEach((release) => release());
        await first;
      };
      closers.push(close);
      return close;
    }

    async function closeWindow(f: Fixture, session: any, close: () => Promise<void>) {
      await close();
      expect(entryOf(f, session).promptsInFlight, "the window must be closed").toBe(0);
    }

    function actionsOf(f: Fixture, entry: any): any {
      return (f.provider as any).buildCommandContextActions(entry);
    }

    function stubOpenSession(f: Fixture): ReturnType<typeof vi.fn> {
      const open = vi.fn(async () => undefined);
      f.provider.sessionTabRegistry.openSessionFromPath = open;
      return open;
    }

    function pick(f: Fixture, pickerId: string) {
      return f.provider.handleCommand({
        kind: "pick_item",
        pickerId,
        itemId: PATH_X,
        origin: EDITOR_P,
      });
    }

    it("GR1b: openSessionById is refused while a submit on the active session is inside prompt()", async () => {
      const f = buildFixture({ active: "S", lastActive: "sidebar" });
      openWindow(f, f.S, SIDEBAR);

      await f.provider.openSessionById("x");

      expect(warned()).toEqual([STREAMING_SWITCH_WARNING]);
    });

    it("GR1c: control arm -- openSessionById runs past the guard once that submit has settled", async () => {
      const f = buildFixture({ active: "S", lastActive: "sidebar" });
      await closeWindow(f, f.S, openWindow(f, f.S, SIDEBAR));

      await f.provider.openSessionById("x");

      expect(warned()).toEqual(["Session not found: x…"]);
    });

    it("G9: the dashboard resume action is refused while a submit on the active session is inside prompt()", async () => {
      const f = buildFixture({ active: "S", lastActive: "sidebar" });
      const open = stubOpenSession(f);
      openWindow(f, f.S, SIDEBAR);

      await f.provider.sessionDashboardController.handleDashboardMessage({
        action: "resume",
        sessionPath: PATH_X,
      });

      expect.soft(warned()).toEqual([STREAMING_SWITCH_WARNING]);
      expect.soft(open).not.toHaveBeenCalled();
    });

    it("G9: control arm -- the dashboard resume action opens the session once that submit has settled", async () => {
      stubSessionFileExists();
      const f = buildFixture({ active: "S", lastActive: "sidebar" });
      const open = stubOpenSession(f);
      await closeWindow(f, f.S, openWindow(f, f.S, SIDEBAR));

      await f.provider.sessionDashboardController.handleDashboardMessage({
        action: "resume",
        sessionPath: PATH_X,
      });

      expect.soft(warned()).toEqual([]);
      expect
        .soft(open)
        .toHaveBeenCalledWith(
          PATH_X,
          expect.objectContaining({ type: "session_start", reason: "resume" }),
        );
    });

    it("G9: the dashboard fork action is refused while a submit on the active session is inside prompt()", async () => {
      const f = buildFixture({ active: "S", lastActive: "sidebar" });
      const open = stubOpenSession(f);
      openWindow(f, f.S, SIDEBAR);

      await f.provider.sessionDashboardController.handleDashboardMessage({
        action: "fork",
        sessionPath: PATH_X,
        entryId: "e1",
      });

      expect.soft(warned()).toEqual([STREAMING_FORK_WARNING]);
      expect.soft(open).not.toHaveBeenCalled();
    });

    it("G9: control arm -- the dashboard fork action opens the session once that submit has settled", async () => {
      const f = buildFixture({ active: "S", lastActive: "sidebar" });
      const open = stubOpenSession(f);
      await closeWindow(f, f.S, openWindow(f, f.S, SIDEBAR));

      await f.provider.sessionDashboardController.handleDashboardMessage({
        action: "fork",
        sessionPath: PATH_X,
        entryId: "e1",
      });

      expect.soft(warned()).toEqual([]);
      expect.soft(open).toHaveBeenCalledWith(PATH_X);
    });

    it("GR2b: a trust change leaves the active session alone while a submit on it is inside prompt(), and regenerates it once the submit has settled", async () => {
      const f = buildFixture({ active: "S", lastActive: "sidebar" });
      const rebuild = vi.fn(async () => {});
      const regenerate = vi.fn(async (sessionId: string) => sessionId);
      f.provider.rebuildSessionServices = rebuild;
      f.provider.regenerateSessionWithNewServices = regenerate;
      f.provider.sessionOwners.set(f.S, { toggleSnapshot: { "projectTrust.decision": true } });
      const close = openWindow(f, f.S, SIDEBAR);

      await f.provider.applyTrustChangeOrDefer("applied");

      expect.soft(warned()).toEqual([TRUST_DEFER_WARNING]);
      expect.soft(rebuild).toHaveBeenCalledTimes(1);
      expect.soft(regenerate).not.toHaveBeenCalled();

      await closeWindow(f, f.S, close);

      await vi.waitFor(() => expect(regenerate).toHaveBeenCalledWith("session-S"));
      expect.soft(regenerate).toHaveBeenCalledTimes(1);
    });

    it("GR2c: control arm -- a trust change regenerates the active session at once when no submit is in flight", async () => {
      const f = buildFixture({ active: "S", lastActive: "sidebar" });
      const rebuild = vi.fn(async () => {});
      const regenerate = vi.fn(async (sessionId: string) => sessionId);
      f.provider.rebuildSessionServices = rebuild;
      f.provider.regenerateSessionWithNewServices = regenerate;
      f.provider.sessionOwners.set(f.S, { toggleSnapshot: { "projectTrust.decision": true } });
      f.provider.pushCommandListForActive = vi.fn();
      await closeWindow(f, f.S, openWindow(f, f.S, SIDEBAR));

      await f.provider.applyTrustChangeOrDefer("applied");

      expect.soft(warned()).toEqual([]);
      expect.soft(rebuild).toHaveBeenCalledTimes(1);
      expect.soft(regenerate).toHaveBeenCalledTimes(1);
      expect.soft(regenerate).toHaveBeenCalledWith("session-S");
    });

    it("GR3a1: fork_from on the surface showing idle F forks F while the active session streams", async () => {
      const f = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
        sStreaming: true,
      });

      await f.provider.handleCommand({ kind: "fork_from", entryId: "e1", origin: EDITOR_P });

      expect.soft(warned()).not.toContain(STREAMING_FORK_WARNING);
      expect.soft(openSpy.mock.calls).toEqual([[FILE_F, "/dir"]]);
    });

    it("GR3a2: fork_from on the surface showing streaming F is refused while the active session is idle", async () => {
      const f = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
        fStreaming: true,
      });

      await f.provider.handleCommand({ kind: "fork_from", entryId: "e1", origin: EDITOR_P });

      expect.soft(warned()).toContain(STREAMING_FORK_WARNING);
      expect.soft(openSpy).not.toHaveBeenCalled();
    });

    it("GR3b: fork_from on the surface showing F is refused while a submit on F is inside prompt()", async () => {
      const f = buildFixture({ active: "S", editorShows: "F", lastActive: "editor" });
      openWindow(f, f.F, EDITOR_P);

      await f.provider.handleCommand({ kind: "fork_from", entryId: "e1", origin: EDITOR_P });

      expect.soft(warned()).toContain(STREAMING_FORK_WARNING);
      expect.soft(openSpy).not.toHaveBeenCalled();
    });

    it("GR3c: control arm -- fork_from forks the shown session once its submit has settled", async () => {
      const f = buildFixture({ active: "S", editorShows: "S", lastActive: "editor" });
      await closeWindow(f, f.S, openWindow(f, f.S, EDITOR_P));

      await f.provider.handleCommand({ kind: "fork_from", entryId: "e1", origin: EDITOR_P });

      expect.soft(warned()).not.toContain(STREAMING_FORK_WARNING);
      expect.soft(openSpy.mock.calls).toEqual([[FILE_S, "/dir"]]);
    });

    it("GR4a: the fork command action of streaming F is refused while the active session is idle", async () => {
      const f = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
        fStreaming: true,
      });

      await actionsOf(f, f.entryF).fork("e1");

      expect(openSpy).not.toHaveBeenCalled();
    });

    it("GR4b: a session can fork from inside its own command while its prompt() is in flight", async () => {
      const f = buildFixture({ active: "S", editorShows: "S", lastActive: "editor" });
      const inFlight: number[] = [];
      f.S.prompt = vi.fn(async () => {
        inFlight.push(entryOf(f, f.S).promptsInFlight);
        await actionsOf(f, f.entryS).fork("e1");
      });

      await f.provider.handleCommand(
        boundComposerCommand(f.provider, { kind: "submit", text: "go", origin: EDITOR_P }),
      );

      expect.soft(inFlight, "the fork must be requested while the prompt is counted").toEqual([1]);
      expect.soft(openSpy.mock.calls).toEqual([[FILE_S, "/dir"]]);
    });

    it("GR4c: control arm -- the fork command action of the idle active session forks it", async () => {
      const f = buildFixture({ active: "S", editorShows: "S", lastActive: "editor" });

      await actionsOf(f, f.entryS).fork("e1");

      expect(openSpy.mock.calls).toEqual([[FILE_S, "/dir"]]);
    });

    it("GR5a1: the switchSession command action of idle F proceeds while the active session streams", async () => {
      const f = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
        sStreaming: true,
      });
      const open = stubOpenSession(f);

      await actionsOf(f, f.entryF).switchSession(PATH_X);

      expect(open).toHaveBeenCalledWith(
        PATH_X,
        expect.objectContaining({ type: "session_start", reason: "resume" }),
      );
    });

    it("GR5a2: the switchSession command action of streaming F is cancelled while the active session is idle", async () => {
      const f = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
        fStreaming: true,
      });
      const open = stubOpenSession(f);

      const result = await actionsOf(f, f.entryF).switchSession(PATH_X);

      expect.soft(result).toEqual({ cancelled: true });
      expect.soft(open).not.toHaveBeenCalled();
    });

    it("GR5b: a session can switch from inside its own command while its prompt() is in flight", async () => {
      const f = buildFixture({ active: "S", editorShows: "S", lastActive: "editor" });
      const open = stubOpenSession(f);
      const inFlight: number[] = [];
      f.S.prompt = vi.fn(async () => {
        inFlight.push(entryOf(f, f.S).promptsInFlight);
        await actionsOf(f, f.entryS).switchSession(PATH_X);
      });

      await f.provider.handleCommand(
        boundComposerCommand(f.provider, { kind: "submit", text: "go", origin: EDITOR_P }),
      );

      expect
        .soft(inFlight, "the switch must be requested while the prompt is counted")
        .toEqual([1]);
      expect
        .soft(open)
        .toHaveBeenCalledWith(
          PATH_X,
          expect.objectContaining({ type: "session_start", reason: "resume" }),
        );
    });

    it("GR5c: control arm -- the switchSession command action of the idle active session proceeds", async () => {
      const f = buildFixture({ active: "S", editorShows: "S", lastActive: "editor" });
      const open = stubOpenSession(f);

      await actionsOf(f, f.entryS).switchSession(PATH_X);

      expect(open).toHaveBeenCalledWith(
        PATH_X,
        expect.objectContaining({ type: "session_start", reason: "resume" }),
      );
    });

    it("GR6b: openSourceSession is refused while a submit on the active session is inside prompt()", async () => {
      const f = buildFixture({ active: "S", lastActive: "sidebar" });
      f.provider.checkpointManager.getCheckpointSessionId = vi.fn(() => "session-S");
      const pathOf = vi.fn(async () => undefined);
      f.provider.sessionTabRegistry.getSessionPathById = pathOf;
      openWindow(f, f.S, SIDEBAR);

      await f.provider.openSourceSession("cp-1");

      expect.soft(warned()).toEqual([STREAMING_SWITCH_WARNING]);
      expect.soft(pathOf).not.toHaveBeenCalled();
    });

    it("GR6c: control arm -- openSourceSession looks the source session up once the submit has settled", async () => {
      const f = buildFixture({ active: "S", lastActive: "sidebar" });
      f.provider.checkpointManager.getCheckpointSessionId = vi.fn(() => "session-S");
      const pathOf = vi.fn(async () => undefined);
      f.provider.sessionTabRegistry.getSessionPathById = pathOf;
      await closeWindow(f, f.S, openWindow(f, f.S, SIDEBAR));

      await f.provider.openSourceSession("cp-1");

      expect.soft(pathOf).toHaveBeenCalledWith("session-S");
      expect.soft(warned()).toEqual(["Source session not found."]);
    });

    it("GR7a1: the tree picker on the surface showing idle F proceeds while the active session streams", async () => {
      const f = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
        sStreaming: true,
      });
      const open = stubOpenSession(f);

      await pick(f, "tree");

      expect.soft(warned()).toEqual([]);
      expect.soft(open).toHaveBeenCalledWith(PATH_X);
    });

    it("GR7a2: the tree picker on the surface showing streaming F is refused while the active session is idle", async () => {
      const f = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
        fStreaming: true,
      });
      const open = stubOpenSession(f);

      await pick(f, "tree");

      expect.soft(warned()).toEqual([STREAMING_SWITCH_WARNING]);
      expect.soft(open).not.toHaveBeenCalled();
    });

    it("GR7b: the tree picker on the surface showing F is refused while a submit on F is inside prompt()", async () => {
      const f = buildFixture({ active: "S", editorShows: "F", lastActive: "editor" });
      const open = stubOpenSession(f);
      openWindow(f, f.F, EDITOR_P);

      await pick(f, "tree");

      expect.soft(warned()).toEqual([STREAMING_SWITCH_WARNING]);
      expect.soft(open).not.toHaveBeenCalled();
    });

    it("GR7c: control arm -- the tree picker proceeds once the submit on the shown session has settled", async () => {
      const f = buildFixture({ active: "S", editorShows: "S", lastActive: "editor" });
      const open = stubOpenSession(f);
      await closeWindow(f, f.S, openWindow(f, f.S, EDITOR_P));

      await pick(f, "tree");

      expect.soft(warned()).toEqual([]);
      expect.soft(open).toHaveBeenCalledWith(PATH_X);
    });

    it("GR8a1: the resume picker on the surface showing idle F proceeds while the active session streams", async () => {
      const f = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
        sStreaming: true,
      });
      const open = stubOpenSession(f);

      await pick(f, "resume");

      expect.soft(warned()).toEqual([]);
      expect
        .soft(open)
        .toHaveBeenCalledWith(
          PATH_X,
          expect.objectContaining({ type: "session_start", reason: "resume" }),
        );
    });

    it("GR8a2: the resume picker on the surface showing streaming F is refused while the active session is idle", async () => {
      const f = buildFixture({
        active: "S",
        editorShows: "F",
        lastActive: "editor",
        fStreaming: true,
      });
      const open = stubOpenSession(f);

      await pick(f, "resume");

      expect.soft(warned()).toEqual([STREAMING_SWITCH_WARNING]);
      expect.soft(open).not.toHaveBeenCalled();
    });

    it("GR8b: the resume picker on the surface showing F is refused while a submit on F is inside prompt()", async () => {
      const f = buildFixture({ active: "S", editorShows: "F", lastActive: "editor" });
      const open = stubOpenSession(f);
      openWindow(f, f.F, EDITOR_P);

      await pick(f, "resume");

      expect.soft(warned()).toEqual([STREAMING_SWITCH_WARNING]);
      expect.soft(open).not.toHaveBeenCalled();
    });

    it("GR8c: control arm -- the resume picker proceeds once the submit on the shown session has settled", async () => {
      const f = buildFixture({ active: "S", editorShows: "S", lastActive: "editor" });
      const open = stubOpenSession(f);
      await closeWindow(f, f.S, openWindow(f, f.S, EDITOR_P));

      await pick(f, "resume");

      expect.soft(warned()).toEqual([]);
      expect
        .soft(open)
        .toHaveBeenCalledWith(
          PATH_X,
          expect.objectContaining({ type: "session_start", reason: "resume" }),
        );
    });
  });

  describe("surface-originated switches to a session loaded from a file", () => {
    const PATH_X = "/sessions/x.jsonl";
    const X_NAME = "Name X";
    const EDITOR_Q = "surface-editor-Q";
    const STREAMING_SWITCH_WARNING = "Cannot switch session while streaming is in progress.";

    let warnings: ReturnType<typeof vi.fn>;
    let vscodeMock: any;

    beforeEach(async () => {
      vscodeMock = await import("vscode");
      warnings = vscodeMock.window.showWarningMessage;
      warnings.mockClear();
    });

    afterEach(() => {
      warnings.mockReset();
      (createAgentSessionFromServices as any).mockReset();
      delete vscodeMock.window.showOpenDialog;
      delete (SessionManager as any).open;
    });

    function seedTab(f: { provider: any }, session: any, name: string): void {
      f.provider.sessionTabRegistry.openTabs.push({
        tabId: `tab-${session.sessionId}`,
        sessionId: session.sessionId,
        sessionPath: session.sessionFile,
        name,
      });
    }

    function build(opts: Parameters<typeof buildFixture>[0]) {
      const f = buildFixture(opts);
      const X = makeSession("X");
      X.sessionName = X_NAME;
      seedTab(f, f.S, "Tab S");
      seedTab(f, f.F, "Tab F");
      return { ...f, X };
    }

    type SwitchFixture = ReturnType<typeof build>;

    function attachEditorFace(f: SwitchFixture, id: string, sessionId: string): Face {
      const face = attachFakeSurface(f.provider, {
        id,
        kind: "editor",
        sessionId,
        panelActive: false,
      });
      const host = f.provider.surfaces.get(id).host;
      host.reveal = vi.fn();
      host.setTitle = vi.fn();
      return face;
    }

    function holdTabBackfill(f: SwitchFixture, firstPath?: string): ReturnType<typeof vi.fn> {
      const lookup = vi.fn(() => new Promise<string | null>(() => {}));
      if (firstPath !== undefined) lookup.mockResolvedValueOnce(firstPath);
      f.provider.sessionTabRegistry.getSessionPathById = lookup;
      return lookup;
    }

    function loadsSession(f: SwitchFixture, session: any): ReturnType<typeof vi.fn> {
      const open = vi.fn(async () => session);
      f.provider.sessionTabRegistry.openSessionFromPath = open;
      return open;
    }

    function checkpointBelongsToX(f: SwitchFixture): void {
      f.provider.checkpointManager.getCheckpointSessionId = vi.fn(() => "session-X");
    }

    function warned(): string[] {
      return warnings.mock.calls.map((c: any[]) => c[0]);
    }

    function lastSnapshotId(face: Face): string | undefined {
      return snapshotSessionIds(face).at(-1);
    }

    function displayedBy(f: SwitchFixture, surfaceId: string): string | undefined {
      return f.provider.displayedSessionId(f.provider.surfaces.get(surfaceId));
    }

    function titleOf(f: SwitchFixture, surfaceId: string): string | undefined {
      return f.provider.surfaces.get(surfaceId).host.setTitle.mock.calls.at(-1)?.[0];
    }

    function tabsOf(f: SwitchFixture, sessionId: string): any[] {
      return f.provider.sessionTabRegistry.tabs.filter((t: any) => t.sessionId === sessionId);
    }

    async function expectEditorFollowedToX(f: SwitchFixture, left: "S" | "F"): Promise<void> {
      const { provider, X, editor, sidebar } = f;
      const leftId = `session-${left}`;
      expect.soft(provider.surfaces.get(EDITOR_P).sessionId, "P owns X").toBe("session-X");
      expect.soft(provider.editorSurfaceBySession.get("session-X"), "index X to P").toBe(EDITOR_P);
      expect.soft(provider.editorSurfaceBySession.has(leftId), "index drops the left").toBe(false);
      expect
        .soft(lastSnapshotId(editor!), "P's last snapshot is the session P displays")
        .toBe(displayedBy(f, EDITOR_P));
      expect.soft(displayedBy(f, SIDEBAR), "the sidebar displays the active X").toBe("session-X");
      expect
        .soft(lastSnapshotId(sidebar), "the sidebar's last snapshot is the session it displays")
        .toBe("session-X");
      expect.soft(titleOf(f, EDITOR_P), "P's title is X's tab name").toBe(X_NAME);
      expect.soft(tabsOf(f, leftId), "the left session keeps its tab").toHaveLength(1);
      expect.soft(tabsOf(f, "session-X"), "X has one tab already").toHaveLength(1);
      await provider.handleCommand(
        boundComposerCommand(provider, { kind: "submit", text: "go", origin: EDITOR_P }),
      );
      expect.soft(X.prompt, "a submit from P reaches X").toHaveBeenCalledTimes(1);
      expect.soft(f[left].prompt, "a submit from P does not reach the left").not.toHaveBeenCalled();
    }

    describe("openSourceSession", () => {
      it("K1a: the editor face showing the active S follows to X and owns it", async () => {
        const f = build({ active: "S", editorShows: "S", lastActive: "editor" });
        checkpointBelongsToX(f);
        holdTabBackfill(f, PATH_X);
        loadsSession(f, f.X);

        await f.provider.openSourceSession("cp-1", EDITOR_P);

        await expectEditorFollowedToX(f, "S");
      });

      it("K1b: the editor face showing F while S is active follows from F to X", async () => {
        const f = build({ active: "S", editorShows: "F", lastActive: "editor" });
        checkpointBelongsToX(f);
        holdTabBackfill(f, PATH_X);
        loadsSession(f, f.X);

        await f.provider.openSourceSession("cp-1", EDITOR_P);

        await expectEditorFollowedToX(f, "F");
      });

      it("K1c: an X that owns editor face Q is revealed there and the originating face is left alone", async () => {
        const f = build({ active: "S", editorShows: "S", lastActive: "editor" });
        register(f.provider, f.X, false);
        seedTab(f, f.X, "Tab X");
        const q = attachEditorFace(f, EDITOR_Q, "session-X");
        checkpointBelongsToX(f);
        f.provider.sessionTabRegistry.getSessionPathById = vi.fn(async () => PATH_X);

        await f.provider.openSourceSession("cp-1", EDITOR_P);

        expect
          .soft(f.provider.surfaces.get(EDITOR_Q).host.reveal, "Q is revealed")
          .toHaveBeenCalledTimes(1);
        expect.soft(f.provider.surfaces.get(EDITOR_P).sessionId, "P keeps S").toBe("session-S");
        expect
          .soft(snapshotSessionIds(f.editor!), "P gets no snapshot of X")
          .not.toContain("session-X");
        expect.soft(lastSnapshotId(q), "Q is painted with X").toBe("session-X");
        expect.soft(lastSnapshotId(f.sidebar), "the sidebar is painted with X").toBe("session-X");
      });

      it("K1d: control arm -- with no editor face a sidebar-origin open paints the sidebar with X", async () => {
        const f = build({ active: "S", lastActive: "sidebar" });
        checkpointBelongsToX(f);
        holdTabBackfill(f, PATH_X);
        loadsSession(f, f.X);

        await f.provider.openSourceSession("cp-1", SIDEBAR);

        expect(lastSnapshotId(f.sidebar)).toBe("session-X");
      });

      it("K1o: the checkpoint_open_menu route passes the originating face to openCheckpointMenu", async () => {
        const f = build({ active: "S", editorShows: "S", lastActive: "sidebar" });
        const openMenu = vi.fn(async () => {});
        f.provider.checkpointManager.openCheckpointMenu = openMenu;

        await f.provider.handleCommand({
          kind: "checkpoint_open_menu",
          checkpointIds: ["cp-x"],
          origin: EDITOR_P,
        });

        expect(openMenu).toHaveBeenCalledWith(["cp-x"], EDITOR_P);
      });

      it("K1o: the checkpoint host seam passes the originating face to openSourceSession", async () => {
        const f = build({ active: "S", editorShows: "S", lastActive: "sidebar" });
        const open = vi.fn(async () => {});
        f.provider.openSourceSession = open;

        await f.provider.createCheckpointHost().openSourceSession("cp-x", EDITOR_P);

        expect(open).toHaveBeenCalledWith("cp-x", EDITOR_P);
      });

      it("K6a: the busy check reads the face's session: a busy F refuses while S is idle", async () => {
        const f = build({ active: "S", editorShows: "F", lastActive: "editor", fStreaming: true });
        checkpointBelongsToX(f);
        const lookup = vi.fn(async () => undefined);
        f.provider.sessionTabRegistry.getSessionPathById = lookup;

        await f.provider.openSourceSession("cp-1", EDITOR_P);

        expect.soft(warned()).toEqual([STREAMING_SWITCH_WARNING]);
        expect.soft(lookup).not.toHaveBeenCalled();
      });

      it("K6b: the busy check reads the face's session: an idle F proceeds while S is busy", async () => {
        const f = build({ active: "S", editorShows: "F", lastActive: "editor", sStreaming: true });
        checkpointBelongsToX(f);
        const lookup = vi.fn(async () => undefined);
        f.provider.sessionTabRegistry.getSessionPathById = lookup;

        await f.provider.openSourceSession("cp-1", EDITOR_P);

        expect.soft(lookup).toHaveBeenCalledWith("session-X");
        expect.soft(warned()).toEqual(["Source session not found."]);
      });
    });

    describe("tree picker", () => {
      function pickTree(f: SwitchFixture, origin: string) {
        return f.provider.handleCommand({
          kind: "pick_item",
          pickerId: "tree",
          itemId: PATH_X,
          origin,
        });
      }

      it("K2a: a tree pick on the editor face showing the active S follows to X and owns it", async () => {
        const f = build({ active: "S", editorShows: "S", lastActive: "editor" });
        holdTabBackfill(f);
        loadsSession(f, f.X);

        await pickTree(f, EDITOR_P);

        await expectEditorFollowedToX(f, "S");
      });

      it("K2b: a tree pick on the sidebar paints the sidebar with X", async () => {
        const f = build({ active: "S", lastActive: "sidebar" });
        holdTabBackfill(f);
        loadsSession(f, f.X);

        await pickTree(f, SIDEBAR);

        expect(lastSnapshotId(f.sidebar)).toBe("session-X");
      });

      it("K2c: an X that owns editor face Q is revealed there and the originating face is left alone", async () => {
        const f = build({ active: "S", editorShows: "S", lastActive: "editor" });
        register(f.provider, f.X, false);
        seedTab(f, f.X, "Tab X");
        const q = attachEditorFace(f, EDITOR_Q, "session-X");
        loadsSession(f, makeSession("X"));

        await pickTree(f, EDITOR_P);

        expect
          .soft(f.provider.surfaces.get(EDITOR_Q).host.reveal, "Q is revealed")
          .toHaveBeenCalledTimes(1);
        expect.soft(f.provider.surfaces.get(EDITOR_P).sessionId, "P keeps S").toBe("session-S");
        expect
          .soft(snapshotSessionIds(f.editor!), "P gets no snapshot of X")
          .not.toContain("session-X");
        expect.soft(lastSnapshotId(q), "Q is painted with X").toBe("session-X");
      });

      it("K2d: control arm -- some face receives a snapshot of X after the tree pick", async () => {
        const f = build({ active: "S", editorShows: "S", lastActive: "editor" });
        holdTabBackfill(f);
        loadsSession(f, f.X);

        await pickTree(f, EDITOR_P);

        const seen = [f.editor!, f.sidebar].some((face) =>
          snapshotSessionIds(face).includes("session-X"),
        );
        expect(seen).toBe(true);
      });
    });

    describe("import", () => {
      function stubImportOf(f: SwitchFixture): void {
        vscodeMock.window.showOpenDialog = vi.fn(async () => [{ fsPath: "/dir/x.jsonl" }]);
        warnings.mockResolvedValueOnce("Import");
        (SessionManager as any).open = vi.fn(() => ({
          getCwd: () => os.tmpdir(),
          getSessionFile: () => "/dir/x.jsonl",
        }));
        f.provider.createMainSession = vi.fn(async () => ({ session: f.X }));
      }

      it("K3a: an import on the editor face showing the active S follows to the imported session", async () => {
        const f = build({ active: "S", editorShows: "S", lastActive: "editor" });
        stubImportOf(f);
        holdTabBackfill(f);

        await f.provider.handleCommand({ kind: "import_session", origin: EDITOR_P });

        await expectEditorFollowedToX(f, "S");
      });

      it("K3b: the /import command passes the originating face to importSession", async () => {
        const f = build({ active: "S", editorShows: "S", lastActive: "sidebar" });
        const importSession = vi.fn(async () => {});
        f.provider.importSession = importSession;

        await f.provider.executeCommandByLabel("/import", EDITOR_P);

        expect(importSession).toHaveBeenCalledWith(EDITOR_P);
      });

      it("K3c: control arm -- an import on the sidebar paints the sidebar with the imported session", async () => {
        const f = build({ active: "S", lastActive: "sidebar" });
        stubImportOf(f);
        holdTabBackfill(f);

        await f.provider.handleCommand({ kind: "import_session", origin: SIDEBAR });

        expect(lastSnapshotId(f.sidebar)).toBe("session-X");
      });
    });
  });

  describe("checkpoint menu opened from a face that does not show the active session", () => {
    function settle(): Promise<void> {
      return new Promise((resolve) => setTimeout(resolve, 0));
    }

    function menuFixture(opts: { active: "S" | "F"; editorShows: "S" | "F" }) {
      const f = buildFixture({ ...opts, lastActive: "editor" });
      const real = new CheckpointManager(f.provider.createCheckpointHost());
      vi.spyOn(real as any, "validateCheckpoints").mockImplementation(() => {});
      (real as any).checkpoints = [checkpointFor(`session-${opts.editorShows}`, "e1")];
      f.provider.checkpointManager.openCheckpointMenu = (ids: string[], origin: string) =>
        real.openCheckpointMenu(ids, origin);
      f.provider.sessionTabRegistry.getSessionPathById = vi.fn(
        async (id: string) => `/sessions/${id.replace("session-", "").toLowerCase()}.jsonl`,
      );
      return f;
    }

    async function openMenuFromEditor(f: ReturnType<typeof menuFixture>): Promise<any[]> {
      await f.provider.handleCommand({
        kind: "checkpoint_open_menu",
        checkpointIds: ["cp-1"],
        origin: EDITOR_P,
      });
      await settle();
      return [...posted(f.editor!, "item_list"), ...posted(f.sidebar, "item_list")];
    }

    function itemIds(lists: any[]): string[] {
      return lists.flatMap((m) => m.items.map((i: any) => i.id));
    }

    it("G6a: the menu for a checkpoint of F, opened from the face showing F while S is active, offers restore and delete", async () => {
      const f = menuFixture({ active: "S", editorShows: "F" });

      const lists = await openMenuFromEditor(f);

      expect(lists, "the menu must be delivered to some face").toHaveLength(1);
      expect.soft(itemIds(lists)).toContain("restore:cp-1");
      expect.soft(itemIds(lists)).toContain("delete:cp-1");
      expect.soft(itemIds(lists)).not.toContain("open:cp-1");
    });

    it("G6b: the menu for a checkpoint of F, opened from the face showing F while S is active, is delivered to that face", async () => {
      const f = menuFixture({ active: "S", editorShows: "F" });

      const lists = await openMenuFromEditor(f);

      expect(lists, "the menu must be delivered to some face").toHaveLength(1);
      expect.soft(posted(f.editor!, "item_list"), "the face showing F").toHaveLength(1);
      expect.soft(posted(f.sidebar, "item_list"), "the sidebar showing S").toHaveLength(0);
    });

    it("G6c: control arm -- the face shows the active session and the menu offers restore and delete", async () => {
      const f = menuFixture({ active: "S", editorShows: "S" });

      const lists = await openMenuFromEditor(f);

      expect(lists, "the menu must be delivered to some face").not.toHaveLength(0);
      expect.soft(itemIds(lists)).toContain("restore:cp-1");
      expect.soft(itemIds(lists)).toContain("delete:cp-1");
      expect.soft(itemIds(lists)).not.toContain("open:cp-1");
    });
  });

  describe(
    "restore and delete chosen in the checkpoint menu of a face that does not show the active session",
    { timeout: 30_000 },
    () => {
      const repos: string[] = [];

      afterEach(() => {
        for (const dir of repos.splice(0)) {
          try {
            fs.rmSync(dir, { recursive: true, force: true });
          } catch {}
        }
      });

      function settle(): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, 0));
      }

      function git(cwd: string, args: string[]): string {
        return execFileSync("git", args, {
          cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        }).trim();
      }

      function makeRepo(): string {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-cp-face-"));
        repos.push(dir);
        git(dir, ["init", "-q"]);
        git(dir, ["config", "user.email", "t@t"]);
        git(dir, ["config", "user.name", "t"]);
        git(dir, ["config", "core.autocrlf", "false"]);
        fs.writeFileSync(path.join(dir, "a.txt"), "base\n");
        git(dir, ["add", "-A"]);
        git(dir, ["commit", "-qm", "init"]);
        return dir;
      }

      function giveBranch(session: any, entryId: string): void {
        session.sessionManager.getBranch = () => [
          { id: entryId, type: "message", message: { role: "user", content: "q" } },
        ];
        session.sessionManager.buildContextEntries = () => [{ id: entryId }];
        session.sessionManager.appendCustomEntry = vi.fn();
      }

      function setup(opts: { editorShows: "S" | "F"; cwd?: string }) {
        const f = buildFixture({
          active: "S",
          editorShows: opts.editorShows,
          lastActive: "editor",
        });
        giveBranch(f.S, "s-1");
        giveBranch(f.F, "f-1");
        f.provider.sessionCwd = opts.cwd ?? "";
        const real = new CheckpointManager(f.provider.createCheckpointHost());
        vi.spyOn(real as any, "validateCheckpoints").mockImplementation(() => {});
        let menu: Promise<void> = Promise.resolve();
        f.provider.checkpointManager.openCheckpointMenu = (ids: string[], origin: string) =>
          (menu = real.openCheckpointMenu(ids, origin));
        f.provider.sessionTabRegistry.getSessionPathById = vi.fn(
          async (id: string) => `/sessions/${id.replace("session-", "").toLowerCase()}.jsonl`,
        );
        return { ...f, real, menuDone: () => menu };
      }

      function clearFaces(f: ReturnType<typeof setup>): void {
        f.sidebar.postMessage.mockClear();
        f.editor!.postMessage.mockClear();
      }

      async function chooseFromMenu(
        f: ReturnType<typeof setup>,
        action: "restore" | "delete",
        checkpointId: string,
      ): Promise<void> {
        await f.provider.handleCommand({
          kind: "checkpoint_open_menu",
          checkpointIds: [checkpointId],
          origin: EDITOR_P,
        });
        await settle();
        const list = posted(f.editor!, "item_list")[0];
        expect(list, "the menu is shown on the face the mark was clicked on").toBeDefined();
        await f.provider.handleCommand({
          kind: "pick_item",
          pickerId: list.pickerId,
          itemId: `${action}:${checkpointId}`,
          origin: EDITOR_P,
        });
        await settle();
      }

      async function answerConfirm(f: ReturnType<typeof setup>, choice: string): Promise<void> {
        const holder = [f.editor!, f.sidebar].find((face) => posted(face, "confirm").length > 0);
        expect(holder, "a face shows the confirmation").toBeDefined();
        await f.provider.handleCommand({
          kind: "confirm_result",
          confirmId: posted(holder!, "confirm")[0].confirmId,
          choice,
          origin: holder!.id,
        });
        await f.menuDone();
      }

      function lastHistoryEntryIds(face: Face): string[] | undefined {
        return posted(face, "history").at(-1)?.entryIds;
      }

      async function restoreScenario(editorShows: "S" | "F") {
        const dir = makeRepo();
        const f = setup({ editorShows, cwd: dir });
        vi.spyOn(f.real as any, "isCheckpointEnabled").mockReturnValue(true);
        const owner = `session-${editorShows}`;
        const base = await (f.real as any).createCheckpoint("manual", "base", {
          attribution: {
            sessionId: owner,
            sessionName: "n",
            entryId: `${editorShows.toLowerCase()}-1`,
          },
        });
        expect(base, "the base checkpoint is created in the temp repo").toBeDefined();
        fs.writeFileSync(path.join(dir, "a.txt"), "changed\n");
        clearFaces(f);
        expect(f.provider.sessionCwd, "restore runs git clean in the temp repo only").toBe(dir);
        expect(dir.startsWith(os.tmpdir())).toBe(true);
        await chooseFromMenu(f, "restore", base.id);
        await answerConfirm(f, "Restore");
        expect(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "the tree is restored").toBe(
          "base\n",
        );
        return f;
      }

      async function deleteScenario(editorShows: "S" | "F") {
        const f = setup({ editorShows });
        (f.real as any).checkpoints = [checkpointFor(`session-${editorShows}`, "e1")];
        await chooseFromMenu(f, "delete", "cp-1");
        return f;
      }

      it("restore: chosen on the face showing F while S is active, the repaint paints that face with F", async () => {
        const f = await restoreScenario("F");

        expect.soft(posted(f.editor!, "confirm"), "the face showing F").toHaveLength(1);
        expect.soft(posted(f.sidebar, "confirm"), "the face showing S").toHaveLength(0);
        expect.soft(snapshotSessionIds(f.editor!).at(-1)).toBe("session-F");
        expect.soft(lastHistoryEntryIds(f.editor!)).toEqual(["f-1"]);
      });

      it("restore: control arm -- chosen on the face showing the active session, the repaint paints that face with it", async () => {
        const f = await restoreScenario("S");

        expect.soft(snapshotSessionIds(f.editor!).at(-1)).toBe("session-S");
        expect.soft(lastHistoryEntryIds(f.editor!)).toEqual(["s-1"]);
      });

      it("delete: chosen on the face showing F while S is active, the confirmation reaches that face and not the face showing S", async () => {
        const f = await deleteScenario("F");

        expect.soft(posted(f.editor!, "confirm"), "the face showing F").toHaveLength(1);
        expect.soft(posted(f.sidebar, "confirm"), "the face showing S").toHaveLength(0);
        await answerConfirm(f, "Delete");
      });

      it("delete: chosen on the face showing F while S is active, the repaint paints that face with F", async () => {
        const f = await deleteScenario("F");
        await answerConfirm(f, "Delete");

        expect(f.real.getCheckpoints(), "the checkpoint is deleted").toHaveLength(0);
        expect.soft(snapshotSessionIds(f.editor!).at(-1)).toBe("session-F");
      });

      it("delete: control arm -- chosen on the face showing the active session, that face receives the confirmation and is repainted", async () => {
        const f = await deleteScenario("S");

        expect.soft(posted(f.editor!, "confirm"), "the face showing S").toHaveLength(1);
        await answerConfirm(f, "Delete");

        expect(f.real.getCheckpoints(), "the checkpoint is deleted").toHaveLength(0);
        expect.soft(snapshotSessionIds(f.editor!).at(-1)).toBe("session-S");
      });
    },
  );

  describe("set_thinking from a face that does not show the active session", () => {
    it("G12: set_thinking repaints the face showing F with F's snapshot while S is active", async () => {
      const f = buildFixture({ active: "S", editorShows: "F", lastActive: "editor" });
      f.F.setThinkingLevel = vi.fn();
      f.S.setThinkingLevel = vi.fn();

      await f.provider.handleCommand({ kind: "set_thinking", level: "high", origin: EDITOR_P });

      expect(
        f.F.setThinkingLevel,
        "the level is set on the session the face shows",
      ).toHaveBeenCalledWith("high");
      expect(f.S.setThinkingLevel, "the active session is left alone").not.toHaveBeenCalled();
      expect.soft(snapshotSessionIds(f.editor!).filter((id) => id !== "session-F")).toEqual([]);
      expect.soft(snapshotSessionIds(f.editor!).at(-1)).toBe("session-F");
    });

    it("G12: control arm -- set_thinking from the face showing the active session repaints that face", async () => {
      const f = buildFixture({ active: "S", editorShows: "S", lastActive: "editor" });
      f.S.setThinkingLevel = vi.fn();

      await f.provider.handleCommand({ kind: "set_thinking", level: "high", origin: EDITOR_P });

      expect(f.S.setThinkingLevel).toHaveBeenCalledWith("high");
      expect.soft(snapshotSessionIds(f.editor!).at(-1)).toBe("session-S");
    });
  });

  describe("pushes after a switch reach only the faces that show the pushed session", () => {
    const PATH_X = "/sessions/x.jsonl";
    const PATH_S = "/sessions/s.jsonl";

    let vscodeMock: any;
    let savedFolders: unknown;

    beforeEach(async () => {
      vscodeMock = await import("vscode");
      savedFolders = vscodeMock.workspace.workspaceFolders;
      (SessionManager as any).create = vi.fn(() => ({
        buildSessionContext: () => ({ messages: [] }),
        getEntries: () => [],
      }));
    });

    afterEach(() => {
      vscodeMock.workspace.workspaceFolders = savedFolders;
      delete (SessionManager as any).create;
    });

    function build() {
      const f = buildFixture({ active: "S", editorShows: "F", lastActive: "editor" });
      const X = makeSession("X");
      return { ...f, X };
    }

    type PushFixture = ReturnType<typeof build>;

    function seedTab(f: PushFixture, session: any, name: string): void {
      f.provider.sessionTabRegistry.openTabs.push({
        tabId: `tab-${session.sessionId}`,
        sessionId: session.sessionId,
        sessionPath: session.sessionFile,
        name,
      });
    }

    function holdTabBackfill(f: PushFixture): void {
      f.provider.sessionTabRegistry.getSessionPathById = vi.fn(
        () => new Promise<string | null>(() => {}),
      );
    }

    function lastSnapshotId(face: Face): string | undefined {
      return snapshotSessionIds(face).at(-1);
    }

    function expectFaceShowingFNotPainted(f: PushFixture): void {
      expect
        .soft(
          snapshotSessionIds(f.editor!).filter((id) => id !== "session-F"),
          "the face showing F receives no snapshot of another session",
        )
        .toEqual([]);
      expect
        .soft(posted(f.editor!, "history"), "the face showing F receives no history")
        .toHaveLength(0);
    }

    function stubReloadCollaborators(f: PushFixture): { regenerate: ReturnType<typeof vi.fn> } {
      f.provider.pickPrimaryRoot = vi.fn(async () => "/b");
      f.provider.getGitRepoRoot = vi.fn(() => "/repo");
      f.provider.rebuildSessionServices = vi.fn(async () => {});
      const regenerate = vi.fn(async () => ({ regenerated: new Map(), deferred: false }));
      f.provider.regenerateOutdatedSessions = regenerate;
      f.provider.sessionCwd = "/a";
      return { regenerate };
    }

    it("Q1: the dashboard resume of an open tab does not paint the face showing F with X", async () => {
      const f = build();
      register(f.provider, f.X, false);
      seedTab(f, f.S, "Tab S");
      seedTab(f, f.F, "Tab F");
      seedTab(f, f.X, "Tab X");

      await f.provider.sessionDashboardController.resume(PATH_X);

      expect(
        f.provider.sessionTabRegistry.activeSessionId,
        "the resume must make X the active session",
      ).toBe("session-X");
      expectFaceShowingFNotPainted(f);
      expect.soft(lastSnapshotId(f.sidebar), "the sidebar shows X").toBe("session-X");
    });

    it("Q1: the dashboard resume of a session without an open tab does not paint the face showing F with X", async () => {
      stubSessionFileExists();
      const f = build();
      seedTab(f, f.S, "Tab S");
      seedTab(f, f.F, "Tab F");
      const open = vi.fn(async () => f.X);
      f.provider.sessionTabRegistry.openSessionFromPath = open;
      holdTabBackfill(f);

      await f.provider.sessionDashboardController.resume(PATH_X);

      expect(open).toHaveBeenCalledWith(
        PATH_X,
        expect.objectContaining({ type: "session_start", reason: "resume" }),
      );
      expect(
        f.provider.sessionTabRegistry.activeSessionId,
        "the resume must make X the active session",
      ).toBe("session-X");
      expectFaceShowingFNotPainted(f);
      expect.soft(lastSnapshotId(f.sidebar), "the sidebar shows X").toBe("session-X");
    });

    it("Q2: the dashboard fork does not paint the face showing F with the forked session", async () => {
      const f = build();
      seedTab(f, f.S, "Tab S");
      seedTab(f, f.F, "Tab F");
      f.provider.forkActiveSession = vi.fn(async () => {
        f.provider.sessionTabRegistry.registerNewTab(f.X);
        return f.X;
      });

      await f.provider.sessionDashboardController.dashboardFork(PATH_S, "e1");

      expect(f.provider.forkActiveSession).toHaveBeenCalledTimes(1);
      expect(
        f.provider.sessionTabRegistry.activeSessionId,
        "the fork must make the forked session the active session",
      ).toBe("session-X");
      expectFaceShowingFNotPainted(f);
      expect
        .soft(lastSnapshotId(f.sidebar), "the sidebar shows the forked session")
        .toBe("session-X");
    });

    it("Q3: regenerating the active session does not paint the face showing F with S", async () => {
      const f = build();
      const regenerated = makeSession("S");
      f.provider.createMainSession = vi.fn(async () => ({ session: regenerated }));

      await f.provider.regenerateSessionWithNewServices("session-S");

      expect(
        f.provider.sessionTabRegistry.sessionRegistry.get("session-S")?.session,
        "the active session must be regenerated",
      ).toBe(regenerated);
      expectFaceShowingFNotPainted(f);
      expect.soft(lastSnapshotId(f.sidebar), "the sidebar shows S").toBe("session-S");
    });

    describe("a session whose project cannot be read", () => {
      const kinds = (f: PushFixture) =>
        f.sidebar.postMessage.mock.calls.map((call: any[]) => call[0].kind as string);

      afterEach(() => {
        config.taskflow = undefined;
      });

      it("gets its notice after the history that replaces the message list", () => {
        const f = build();
        config.taskflow = true;
        f.provider.projectSelector.store("session-S", null, "error");
        f.sidebar.postMessage.mockClear();
        f.provider.pushMessages({ to: "session", sessionId: "session-S" }, "session-S");
        expect(kinds(f).filter((k) => k === "history" || k === "notice")).toEqual([
          "history",
          "notice",
        ]);
      });

      it("gets no notice while taskflow is off", () => {
        const f = build();
        f.provider.projectSelector.store("session-S", null, "error");
        f.sidebar.postMessage.mockClear();
        f.provider.pushMessages({ to: "session", sessionId: "session-S" }, "session-S");
        expect(kinds(f)).not.toContain("notice");
      });
    });

    describe("a regeneration into a new session id hands the composer over", () => {
      async function regenerateSIntoX() {
        const f = build();
        f.provider.postEvent({ to: "surface", surfaceId: SIDEBAR }, { kind: "session_up" });
        f.provider.createMainSession = vi.fn(async () => ({ session: f.X }));
        await f.provider.regenerateSessionWithNewServices("session-S");
        return f;
      }

      it("records which session the new one takes its draft from", async () => {
        const f = await regenerateSIntoX();
        expect(f.provider.composerTransfers.get("session-X")).toMatchObject({ from: "session-S" });
      });

      it("names that session in the first snapshot of the new one", async () => {
        const f = await regenerateSIntoX();
        const snapshot = posted(f.sidebar, "snapshot").at(-1);
        expect(snapshot.data.sessionId).toBe("session-X");
        expect(snapshot.data.composer).toMatchObject({ transferFrom: "session-S" });
      });

      it("tells the face that the switch is a regeneration", async () => {
        const f = await regenerateSIntoX();
        expect(posted(f.sidebar, "composer_transition").at(-1)).toMatchObject({
          fromSessionId: "session-S",
          toSessionId: "session-X",
          reason: "regenerate",
        });
      });

      it("names that session in every snapshot of the new one, from the first", async () => {
        const f = await regenerateSIntoX();
        const snapshots = posted(f.sidebar, "snapshot").filter(
          (snapshot: any) => snapshot.data.sessionId === "session-X",
        );
        expect(snapshots.length).toBeGreaterThan(0);
        for (const snapshot of snapshots) {
          expect(snapshot.data.composer).toMatchObject({ transferFrom: "session-S" });
        }
      });

      it("tells a face that later switches into the new session from another session that it is an owner change", async () => {
        const f = await regenerateSIntoX();
        (f.provider.sessionTabRegistry as any).setActiveTab("session-F");
        (f.provider.sessionTabRegistry as any).setActiveTab("session-X");
        expect(posted(f.sidebar, "composer_transition").at(-1)).toMatchObject({
          fromSessionId: "session-F",
          toSessionId: "session-X",
          reason: "owner-change",
        });
      });

      it("tells a face showing a background tab that its regeneration is a regeneration", async () => {
        const f = build();
        f.provider.postEvent({ to: "surface", surfaceId: EDITOR_P }, { kind: "session_up" });
        f.provider.createMainSession = vi.fn(async () => ({ session: f.X }));
        await f.provider.regenerateSessionWithNewServices("session-F");
        expect(posted(f.editor!, "composer_transition").at(-1)).toMatchObject({
          fromSessionId: "session-F",
          toSessionId: "session-X",
          reason: "regenerate",
        });
        expect(
          posted(f.sidebar, "composer_transition").filter(
            (m: any) => m.toSessionId === "session-X",
          ),
          "the sidebar keeps its own session and is not moved into the new one",
        ).toEqual([]);
      });

      it("lists the transfer in the tabs message", async () => {
        const f = await regenerateSIntoX();
        const tabs = posted(f.sidebar, "tabs").at(-1);
        expect(tabs.composerTransfers).toEqual([
          expect.objectContaining({ fromSessionId: "session-S", toSessionId: "session-X" }),
        ]);
      });
    });

    it("Q4: regenerating every session does not paint the face showing F with S", async () => {
      const f = build();
      const regeneratedS = makeSession("S");
      const regeneratedF = makeSession("F");
      const queue = [regeneratedS, regeneratedF];
      f.provider.createMainSession = vi.fn(async () => ({ session: queue.shift() }));
      f.provider.builtOnOtherConfig = () => true;

      await f.provider.regenerateOutdatedSessions(undefined, "busy");

      const registry = f.provider.sessionTabRegistry.sessionRegistry;
      expect(registry.get("session-S")?.session, "S must be regenerated").toBe(regeneratedS);
      expect(registry.get("session-F")?.session, "F must be regenerated").toBe(regeneratedF);
      expect(f.provider.sessionTabRegistry.activeSessionId).toBe("session-S");
      expect(
        snapshotSessionIds(f.editor!).filter((id) => id !== "session-F"),
        "the face showing F receives no snapshot of another session",
      ).toEqual([]);
      expect(lastSnapshotId(f.editor!), "the face showing F is repainted with F").toBe("session-F");
      expect.soft(lastSnapshotId(f.sidebar), "the sidebar shows S").toBe("session-S");
    });

    it("Q4: switchPrimaryRoot does not paint the face showing F with S after the regeneration", async () => {
      const f = build();
      vscodeMock.workspace.workspaceFolders = [
        { uri: { fsPath: "/a" }, name: "a" },
        { uri: { fsPath: "/b" }, name: "b" },
      ];
      const { regenerate } = stubReloadCollaborators(f);

      await f.provider.switchPrimaryRoot();

      expect(regenerate, "the switch must reach the regeneration").toHaveBeenCalledTimes(1);
      expect(f.provider.sessionTabRegistry.activeSessionId).toBe("session-S");
      expectFaceShowingFNotPainted(f);
    });

    it("Q4: onWorkspaceFoldersChanged does not paint the face showing F with S after re-anchoring", async () => {
      const f = build();
      vscodeMock.workspace.workspaceFolders = [{ uri: { fsPath: "/b" }, name: "b" }];
      const { regenerate } = stubReloadCollaborators(f);

      await f.provider.onWorkspaceFoldersChanged();

      expect(regenerate, "the removal must reach the regeneration").toHaveBeenCalledTimes(1);
      expect(f.provider.sessionTabRegistry.activeSessionId).toBe("session-S");
      expectFaceShowingFNotPainted(f);
    });
  });
});
