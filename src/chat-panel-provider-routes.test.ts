import { describe, expect, it, vi, beforeEach } from "vitest";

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
  },
  Uri: { file: (p: string) => ({ fsPath: p }) },
  ViewColumn: { Beside: 2 },
  ProgressLocation: { Notification: 15 },
}));
vi.mock("@earendil-works/pi-coding-agent", () => ({
  ModelRegistry: {},
  SessionManager: {},
  SettingsManager: { create: () => ({}) },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: async () => ({}),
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

const { ChatPanelProvider, selectStreamingTransient } = await import("./chat-panel-provider.ts");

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
  opts: { id?: string; kind?: "sidebar" | "editor" } = {},
): { id: string; postMessage: ReturnType<typeof vi.fn> } {
  const id = opts.id ?? "surface-current";
  const kind = opts.kind ?? "sidebar";
  const postMessage = vi.fn();
  provider.surfaces.set(id, {
    id,
    host: { webview: { postMessage } },
    subscriptions: [],
    initSeen: false,
    kind,
  });
  if (kind === "sidebar") provider.sidebarSurfaceId = id;
  return { id, postMessage };
}

const EXPECTED_KINDS = [
  "init",
  "set_system_prompt",
  "submit",
  "submit_rich",
  "edit_and_resend",
  "branch_switch",
  "cancel",
  "steer",
  "follow_up",
  "set_thinking",
  "choose_model",
  "apply_model",
  "model_picker_closed",
  "exec_command",
  "reload",
  "debug",
  "trust_workspace",
  "switch_primary_root",
  "open_in_editor",
  "open_in_browser",
  "copy_browser_list_url",
  "browser_close_tab",
  "close_session",
  "open_waiting_session",
  "new_session",
  "compact",
  "resume",
  "import_session",
  "export_html",
  "share_session",
  "show_changelog",
  "stats",
  "copy_last",
  "copy_messages",
  "fork",
  "rename",
  "run_cmd",
  "session_dashboard",
  "tab_switch",
  "tab_close",
  "tab_rename",
  "auth_status",
  "auth_login",
  "remove_key",
  "oauth_stop",
  "pick_file",
  "pick_item",
  "file_query",
  "cmd_arg_complete",
  "compose_draft",
  "overlay_focus",
  "surface_focus",
  "confirm_result",
  "input_result",
  "ask_user_result",
  "ext_overlay_key",
  "ext_overlay_paste",
  "ext_overlay_text",
  "ext_overlay_click",
  "ext_custom_dismiss",
  "ext_viewport_width",
  "markdown_columns",
  "open_file",
  "open_external",
  "checkpoint_create",
  "checkpoint_open_menu",
  "checkpoint_show_diff",
  "tree_open",
  "tree_navigate",
  "tree_navigate_with_summary",
  "tree_abort_summary",
  "tree_label_edit",
  "tree_closed",
  "fork_from",
  "tree_detail",
  "tree_summarize_branch",
  "tree_show_summary",
  "composer_dispatch",
  "project_create",
  "tools_open",
  "enable_user_defined_tools",
  "apply_tool_changes",
  "providers_open",
  "apply_provider_changes",
  "providers_open_config",
  "models_dev_open",
  "models_dev_select",
  "models_dev_models_open",
  "models_dev_models_select",
  "models_dev_confirm",
  "models_dev_release",
  "settings_open",
  "settings_write",
  "settings_open_vscode",
  "model_thinking_set",
  "model_thinking_clear",
  "decision_server_check",
  "decision_server_move",
];

describe("ChatPanelProvider command routing table (P6)", () => {
  let provider: any;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    provider = makeProvider();
  });

  it("builds the routing table in the constructor without throwing", () => {
    expect(provider.commandRoutes).toBeDefined();
  });

  it("lists /mcp only when the MCP extension registers it, as an extension command that takes its arguments", () => {
    const session = (commands: Array<{ name: string; description?: string }>) => ({
      extensionRunner: { getRegisteredCommands: () => commands },
      resourceLoader: {
        getSkills: () => ({ skills: [] }),
        getPrompts: () => ({ prompts: [] }),
      },
    });
    const withMcp = session([{ name: "mcp", description: "Manage MCP servers" }]);
    const listed = provider.buildCommandCatalog(withMcp).filter((c: any) => c.label === "/mcp");
    expect(listed).toEqual([expect.objectContaining({ label: "/mcp", isExtension: true })]);
    expect(provider.isUnknownSlashCommand("/mcp login docs", withMcp)).toBeUndefined();
    const withoutMcp = session([]);
    expect(provider.buildCommandCatalog(withoutMcp).some((c: any) => c.label === "/mcp")).toBe(
      false,
    );
    expect(provider.isUnknownSlashCommand("/mcp", withoutMcp)).toBe("mcp");
  });

  it("lists /settings as a built-in command that is not an extension command", () => {
    const session = {
      extensionRunner: { getRegisteredCommands: () => [] },
      resourceLoader: {
        getSkills: () => ({ skills: [] }),
        getPrompts: () => ({ prompts: [] }),
      },
    };
    const listed = provider
      .buildCommandCatalog(session)
      .filter((c: any) => c.label === "/settings");
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ category: "built-in" });
    expect(listed[0].isExtension).toBeUndefined();
    expect(provider.isUnknownSlashCommand("/settings", session)).toBeUndefined();
  });

  it("registers exactly the HostBoundMsg kinds, each a function", () => {
    const keys = Object.keys(provider.commandRoutes);
    expect(keys).toHaveLength(EXPECTED_KINDS.length);
    expect(new Set(keys)).toEqual(new Set(EXPECTED_KINDS));
    for (const k of keys) {
      expect(typeof provider.commandRoutes[k]).toBe("function");
    }
  });

  it("registers tree_closed, the close command of the session-scoped tree overlay (T2)", () => {
    expect(Object.keys(provider.commandRoutes)).toContain("tree_closed");
  });

  it("copies the Power access URL without a picker from the toolbar", async () => {
    await provider.commandRoutes.copy_browser_list_url({ kind: "copy_browser_list_url" });
    expect((await import("vscode")).commands.executeCommand).toHaveBeenCalledWith(
      "pi-studio.copyPowerAccessUrl",
      { pick: false },
    );
  });

  it("warns and does not throw on an unregistered kind (S4 silent-drop guard)", async () => {
    await expect(
      provider.handleCommand({ kind: "___not_a_real_kind___" }),
    ).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(
      "[handleCommand] unhandled kind:",
      "___not_a_real_kind___",
    );
  });

  it.each(["toString", "constructor", "hasOwnProperty", "__proto__"])(
    "warns on inherited Object.prototype key %s (Object.hasOwn guard, 10-review L1)",
    async (kind) => {
      await provider.handleCommand({ kind });
      expect(warnSpy).toHaveBeenCalledWith("[handleCommand] unhandled kind:", kind);
    },
  );

  it("dispatches a registered kind to its handler with the cmd", async () => {
    const spy = vi.fn();
    provider.commandRoutes.debug = spy;
    const cmd = { kind: "debug", origin: "s1" };
    await provider.handleCommand(cmd);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(cmd);
  });

  it("tree_summarize_branch wraps the in-tab summary of a face of VS Code in a cancellable Notification progress", async () => {
    const vscode = await import("vscode");
    attachFakeSurface(provider, { id: "s1", kind: "sidebar" });
    vi.spyOn(provider, "originSession").mockReturnValue({ sessionManager: { id: "active" } });
    const summarizeSpy = vi
      .spyOn(provider, "handleSummarizeBranch")
      .mockResolvedValue({ status: "summarized" });
    const abort = vi.fn();
    provider._summarizeAbort = { abort };
    (vscode.window.withProgress as any).mockImplementation(async (opts: any, cb: any) => {
      expect(opts.cancellable).toBe(true);
      expect(opts.location).toBe(vscode.ProgressLocation.Notification);
      let cancelCb: () => void = () => {};
      const token = { onCancellationRequested: (fn: () => void) => (cancelCb = fn) };
      const p = cb({ report() {} }, token);
      cancelCb();
      await p;
    });

    await provider.commandRoutes.tree_summarize_branch({
      kind: "tree_summarize_branch",
      leafId: "leaf",
      origin: "s1",
    });

    expect(vscode.window.withProgress).toHaveBeenCalledTimes(1);
    expect(summarizeSpy).toHaveBeenCalledWith({ id: "active" }, "leaf", "s1");
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("routes ext_overlay_paste through overlayEntry(origin, overlayId) to the uiContext with the overlay id and text", async () => {
    const handleOverlayPaste = vi.fn();
    const overlayEntrySpy = vi
      .spyOn(provider, "overlayEntry")
      .mockReturnValue({ uiContext: { handleOverlayPaste } });

    await provider.handleCommand({
      kind: "ext_overlay_paste",
      overlayId: "o1",
      text: "pasted",
      origin: "s1",
    });

    expect(overlayEntrySpy).toHaveBeenCalledWith("s1", "o1");
    expect(handleOverlayPaste).toHaveBeenCalledWith("o1", "pasted");
  });

  it("routes ext_overlay_click through overlayEntry(origin, overlayId) to the uiContext with the overlay id, line and revision", async () => {
    const handleOverlayClick = vi.fn();
    const overlayEntrySpy = vi
      .spyOn(provider, "overlayEntry")
      .mockReturnValue({ uiContext: { handleOverlayClick } });

    await provider.handleCommand({
      kind: "ext_overlay_click",
      overlayId: "o1",
      line: 3,
      rev: 9,
      origin: "s1",
    });

    expect(overlayEntrySpy).toHaveBeenCalledWith("s1", "o1");
    expect(handleOverlayClick).toHaveBeenCalledWith("o1", 3, 9);
  });

  it("routes ext_viewport_width through originEntry(origin) to reach the uiContext", async () => {
    const setViewportWidth = vi.fn();
    const originEntrySpy = vi
      .spyOn(provider, "originEntry")
      .mockReturnValue({ sessionId: "session-1", uiContext: { setViewportWidth } });
    provider.editorSurfaceBySession.set("session-1", "s1");

    await provider.handleCommand({ kind: "ext_viewport_width", columns: 120, origin: "s1" });

    expect(originEntrySpy).toHaveBeenCalledWith("s1");
    expect(setViewportWidth).toHaveBeenCalledWith(120);
  });

  it("backfills a missing inbound origin with the current surface, so a surface-targeted reply still arrives", async () => {
    const { postMessage } = attachFakeSurface(provider, { id: "cur-surface" });

    await provider.handleCommand({ kind: "cancel" });

    expect(warnSpy).toHaveBeenCalledWith("[handleCommand] message without origin:", "cancel");
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: "fault" }));
  });

  it("cancel drops queued steer/follow-up after abort settles and restores them to the origin input", async () => {
    const { id, postMessage } = attachFakeSurface(provider, { id: "s1" });
    const calls: string[] = [];
    vi.spyOn(provider, "originSession").mockReturnValue({
      clearQueue: vi.fn(() => {
        calls.push("clearQueue");
        return { steering: ["steer one"], followUp: ["later"] };
      }),
      abort: vi.fn(async () => {
        await Promise.resolve();
        calls.push("abort settled");
      }),
    });

    await provider.handleCommand({ kind: "cancel", origin: id });

    expect(calls).toEqual(["abort settled", "clearQueue"]);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "inject_text", text: "steer one\n\nlater", raw: true }),
    );
  });

  it("routes run_cmd to showCommandQuickPick with the requesting surface", async () => {
    const spy = vi.spyOn(provider, "showCommandQuickPick").mockImplementation(() => {});

    await provider.commandRoutes.run_cmd({ kind: "run_cmd", origin: "surface-x" });

    expect(spy).toHaveBeenCalledWith("surface-x");
  });

  it("opens the model picker with the typed search term for /model <term> and /models <term>", async () => {
    const send = vi
      .spyOn(provider.authModelController, "sendModelList")
      .mockResolvedValue(undefined);

    await provider.executeCommandByLabel("/model  sonnet 4 ", "surface-x");
    await provider.executeCommandByLabel("/models haiku", "surface-x");
    await provider.executeCommandByLabel("/model", "surface-x");

    expect(send.mock.calls).toEqual([
      ["surface-x", "open", "sonnet 4"],
      ["surface-x", "open", "haiku"],
      ["surface-x"],
    ]);
  });

  it("hands /login <provider> to the provider resolution of the auth controller", async () => {
    attachFakeSurface(provider, { id: "surface-x" });
    const login = vi
      .spyOn(provider.authModelController, "loginByReference")
      .mockResolvedValue(undefined);

    await provider.executeCommandByLabel("/login  Anthropic ", "surface-x");

    expect(login).toHaveBeenCalledWith("Anthropic", undefined);
  });

  it("passes the typed path of /import <path> and /export <path> to the session commands", async () => {
    attachFakeSurface(provider, { id: "surface-x" });
    const imported = vi.spyOn(provider, "importSession").mockResolvedValue(undefined);
    const exported = vi.spyOn(provider, "exportSession").mockResolvedValue(undefined);

    await provider.executeCommandByLabel('/import "my dir/a.jsonl" extra', "surface-x");
    await provider.executeCommandByLabel("/export out.html", "surface-x");

    expect(imported).toHaveBeenCalledWith("surface-x", "my dir/a.jsonl");
    expect(exported).toHaveBeenCalledWith("surface-x", "out.html");
  });

  it("warns instead of running /import or /export when the typed path has an unclosed quote", async () => {
    const vscode = await import("vscode");
    attachFakeSurface(provider, { id: "surface-x" });
    const imported = vi.spyOn(provider, "importSession").mockResolvedValue(undefined);
    const exported = vi.spyOn(provider, "exportSession").mockResolvedValue(undefined);

    await provider.executeCommandByLabel('/import "oops', "surface-x");
    await provider.executeCommandByLabel('/export "oops', "surface-x");

    expect(imported).not.toHaveBeenCalled();
    expect(exported).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(2);
  });

  it("routes /help to showCommandQuickPick with the requesting surface", async () => {
    const spy = vi.spyOn(provider, "showCommandQuickPick").mockImplementation(() => {});

    await provider.executeCommandByLabel("/help", "surface-x");

    expect(spy).toHaveBeenCalledWith("surface-x");
  });
});

describe("settings panel routes", () => {
  let provider: any;

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    provider = makeProvider();
    vi.spyOn(provider, "ensureSession").mockResolvedValue(undefined);
  });

  it("hands each settings message to the message layer with the asking surface", async () => {
    attachFakeSurface(provider, { id: "s1" });
    const messages = provider.settingsPanelMessages;
    const open = vi.spyOn(messages, "open").mockResolvedValue(undefined);
    const write = vi.spyOn(messages, "write").mockResolvedValue(undefined);
    const modelWrite = vi.spyOn(messages, "writeModelThinking").mockResolvedValue(undefined);
    const vscodeSetting = vi.spyOn(messages, "openVscodeSetting").mockReturnValue(true);
    const serverCheck = vi.spyOn(messages, "checkDecisionServer").mockResolvedValue(undefined);

    await provider.handleCommand({ kind: "settings_open", origin: "s1" });
    await provider.handleCommand({
      kind: "settings_write",
      origin: "s1",
      key: "transport",
      request: { kind: "value", value: "sse" },
    });
    await provider.handleCommand({
      kind: "model_thinking_set",
      origin: "s1",
      provider: "anthropic",
      modelId: "thinker",
      level: "high",
    });
    await provider.handleCommand({
      kind: "model_thinking_clear",
      origin: "s1",
      provider: "anthropic",
      modelId: "thinker",
    });
    await provider.handleCommand({
      kind: "settings_open_vscode",
      origin: "s1",
      key: "pi.autoCompact",
    });

    expect(open).toHaveBeenCalledWith("s1");
    expect(write).toHaveBeenCalledWith("s1", "transport", { kind: "value", value: "sse" });
    expect(modelWrite).toHaveBeenNthCalledWith(1, "s1", "set", "anthropic", "thinker", "high");
    expect(modelWrite).toHaveBeenNthCalledWith(2, "s1", "clear", "anthropic", "thinker");
    expect(vscodeSetting).toHaveBeenCalledWith("s1", "pi.autoCompact");
    await provider.handleCommand({
      kind: "decision_server_check",
      origin: "s1",
      name: "local-decider",
    });
    expect(serverCheck).toHaveBeenCalledWith("s1", "local-decider");
  });

  it("answers the surface that asked, not the active one", async () => {
    const active = attachFakeSurface(provider, { id: "surface-active" });
    const asking = attachFakeSurface(provider, { id: "surface-asking", kind: "editor" });
    vi.spyOn(provider.settingsPanelController, "snapshot").mockResolvedValue({
      rows: [],
      projectTrusted: true,
      loadErrors: [],
    });
    vi.spyOn(provider.settingsPanelController, "write").mockResolvedValue({
      ok: true,
      key: "transport",
      reflect: "session-setter",
      priorErrors: [],
      warnings: [],
    });

    await provider.handleCommand({ kind: "settings_open", origin: asking.id });
    await provider.handleCommand({
      kind: "settings_write",
      origin: asking.id,
      key: "transport",
      request: { kind: "value", value: "sse" },
    });

    const kindsOf = (mock: ReturnType<typeof vi.fn>) => mock.mock.calls.map((c) => c[0].kind);
    expect(kindsOf(asking.postMessage)).toEqual([
      "settings_state",
      "model_thinking_state",
      "settings_write_result",
      "settings_state",
    ]);
    expect(active.postMessage).not.toHaveBeenCalled();
  });

  it("opens the panel on the active face from the palette command", async () => {
    const { id } = attachFakeSurface(provider, { id: "surface-current" });
    const vscode = await import("vscode");
    const open = vi.spyOn(provider.settingsPanelMessages, "open").mockResolvedValue(undefined);

    await provider.openSettingsPanel();

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith("pi-studio.chatPanel.focus");
    expect(open).toHaveBeenCalledWith(id);
  });

  it("tells the user to retry when the chat panel has no face yet", async () => {
    const vscode = await import("vscode");
    const open = vi.spyOn(provider.settingsPanelMessages, "open").mockResolvedValue(undefined);

    await provider.openSettingsPanel();

    expect(open).not.toHaveBeenCalled();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining("Pi: Open Settings"),
    );
  });
});

describe("nameSession → dashboard notify (M5)", () => {
  let provider: any;

  beforeEach(() => {
    provider = makeProvider();
    vi.spyOn(provider, "pushState").mockImplementation(() => {});
  });

  it("notifies the dashboard when the session file exists on disk", async () => {
    const os = await import("node:os");
    const fs = await import("node:fs");
    const path = await import("node:path");
    const file = path.join(os.tmpdir(), `pi-namesession-${Date.now()}.jsonl`);
    fs.writeFileSync(file, "{}\n");
    try {
      const setSessionName = vi.fn();
      Object.defineProperty(provider, "session", {
        configurable: true,
        get: () => ({ setSessionName, sessionFile: file }),
      });
      const notify = vi
        .spyOn(provider.sessionDashboardController, "notifySessionRenamed")
        .mockImplementation(() => {});

      await provider.nameSession("Named");

      expect(setSessionName).toHaveBeenCalledWith("Named");
      expect(notify).toHaveBeenCalledWith(file, "Named");
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it("does not notify when the session has no file on disk yet", async () => {
    const path = await import("node:path");
    const setSessionName = vi.fn();
    Object.defineProperty(provider, "session", {
      configurable: true,
      get: () => ({ setSessionName, sessionFile: path.join("/no/such", `x-${Date.now()}.jsonl`) }),
    });
    const notify = vi
      .spyOn(provider.sessionDashboardController, "notifySessionRenamed")
      .mockImplementation(() => {});

    await provider.nameSession("Named");

    expect(setSessionName).toHaveBeenCalledWith("Named");
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("selectStreamingTransient (a:52 / M1)", () => {
  it("carries the partial message + pending calls while streaming", () => {
    const t = selectStreamingTransient(
      true,
      { role: "assistant", text: "partial" },
      new Set(["c1", "c2"]),
    );
    expect(t.streamingMessage).toEqual({ role: "assistant", text: "partial" });
    expect(new Set(t.pendingToolCallIds)).toEqual(new Set(["c1", "c2"]));
  });

  it("omits pendingToolCallIds when the set is empty (undefined, not [])", () => {
    const t = selectStreamingTransient(true, { role: "assistant" }, new Set());
    expect(t.pendingToolCallIds).toBeUndefined();
  });

  it("carries NOTHING while not streaming — no phantom restore after a fault (M1)", () => {
    const t = selectStreamingTransient(
      false,
      { role: "assistant", text: "stale" },
      new Set(["c1"]),
    );
    expect(t.streamingMessage).toBeUndefined();
    expect(t.pendingToolCallIds).toBeUndefined();
  });
});

function countPendingAcrossOwnerBuckets(
  provider: any,
  key: "confirms" | "inputs" | "selects",
): number {
  let n = 0;
  for (const state of provider.dialogsByOwner.values()) n += state[key].size;
  return n;
}

describe("dialog supersede + unique select id (B3-2)", () => {
  let provider: any;
  let posted: any[];
  let postedTargets: any[];
  let surfaceId: string;

  beforeEach(() => {
    provider = makeProvider();
    surfaceId = attachFakeSurface(provider).id;
    (provider.sessionTabRegistry as any)._activeSessionId = "session-current";
    provider.sessionTabRegistry.sessionRegistry.set("session-current", {
      sessionId: "session-current",
    });
    posted = [];
    postedTargets = [];
    provider.postEvent = (t: any, e: any) => {
      postedTargets.push(t);
      posted.push(e);
    };
  });

  it("confirm: dialogs post addressed to the owner session, not {to:activeSurface} (H-3)", () => {
    provider.confirmViaWebView("A", ["Yes", "No"]);

    expect(postedTargets).toEqual([{ to: "session", sessionId: "session-current" }]);
  });

  it("confirm: superseding a pending confirm resolves the prior one with null; the new one resolves independently", async () => {
    const first = provider.confirmViaWebView("A", ["Yes", "No"]);
    const second = provider.confirmViaWebView("B", ["Yes", "No"]);

    await expect(first).resolves.toBeNull();
    expect(countPendingAcrossOwnerBuckets(provider, "confirms")).toBe(1);

    const id2 = posted.filter((e) => e.kind === "confirm").at(-1).confirmId;
    await provider.handleCommand({ kind: "confirm_result", confirmId: id2, choice: "Yes" });
    await expect(second).resolves.toBe("Yes");
  });

  it("select: same base pickerId twice mints distinct ids; both resolve independently and the stale id is harmless", async () => {
    const a = provider.selectViaWebView("copy-turn", "t", [{ id: "x", label: "x" }]);
    const b = provider.selectViaWebView("copy-turn", "t", [{ id: "y", label: "y" }]);

    const ids = posted.filter((e) => e.kind === "item_list").map((e) => e.pickerId);
    expect(ids[0]).not.toBe(ids[1]);

    await expect(a).resolves.toBeNull();
    expect(countPendingAcrossOwnerBuckets(provider, "selects")).toBe(1);

    await provider.handlePickerSelect(ids[1], "y", surfaceId);
    await expect(b).resolves.toBe("y");

    await provider.handlePickerSelect(ids[0], "z", surfaceId);
  });
});
