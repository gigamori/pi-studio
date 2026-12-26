import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import * as os from "node:os";
import * as fs from "node:fs";
import * as path from "node:path";

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
  },
  workspace: { getConfiguration: () => ({ get: () => undefined }) },
}));

const h = vi.hoisted(() => ({
  fromServicesQueue: [] as any[],
  fromServicesCalls: 0,
  gate: null as null | Promise<void>,
  sessionList: [] as { id: string; path: string }[],
  openPaths: [] as string[],
  appended: [] as { path: string; name: string }[],
  openThrows: false,
}));

vi.mock("@earendil-works/pi-coding-agent", () => ({
  SessionManager: {
    open: (p?: string) => {
      h.openPaths.push(p ?? "");
      if (h.openThrows) throw new Error("open failed");
      return {
        getCwd: () => "",
        getSessionDir: () => "",
        appendSessionInfo: (name: string) => h.appended.push({ path: p ?? "", name }),
      };
    },
    create: () => ({ getCwd: () => "", getSessionDir: () => "" }),
    list: async () => h.sessionList,
  },
  createAgentSessionServices: async () => ({}),
  createAgentSessionFromServices: async () => {
    h.fromServicesCalls++;
    if (h.gate) await h.gate;
    return { session: h.fromServicesQueue.shift() };
  },
}));

await import("./vscode-platform.ts");
const vscode = await import("vscode");
const piCodingAgent = await import("@earendil-works/pi-coding-agent");
const { SessionTabRegistry, pickRestoreTarget } = await import("./session-tab-registry.ts");
import type { SessionTabRegistryHost } from "./session-tab-registry.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeSession(
  id: string,
  opts?: {
    sessionName?: string;
    sessionFile?: string;
    isStreaming?: boolean;
    messages?: any[];
  },
): any {
  return {
    sessionId: id,
    sessionName: opts?.sessionName,
    sessionFile: opts?.sessionFile,
    isStreaming: opts?.isStreaming ?? false,
    messages: opts?.messages ?? [],
    model: undefined,
    thinkingLevel: undefined,
    agent: { waitForIdle: vi.fn() },
    sessionManager: {},
    subscribe: vi.fn(() => vi.fn()),
    abort: vi.fn(async () => {}),
    dispose: vi.fn(),
    bindExtensions: vi.fn(async () => {}),
    setModel: vi.fn(async () => {}),
    setThinkingLevel: vi.fn(),
    setSessionName: vi.fn(),
  };
}

interface Tracked {
  host: SessionTabRegistryHost;
  posted: any[];
  postedTargets: any[];
  uiContexts: { sessionId: string; dispose: ReturnType<typeof vi.fn> }[];
  newSession: ReturnType<typeof vi.fn>;
  dropSessionState: ReturnType<typeof vi.fn>;
  buildSessionUiContext: ReturnType<typeof vi.fn>;
  buildCommandContextActions: ReturnType<typeof vi.fn>;
  notifySessionRenamed: ReturnType<typeof vi.fn>;
  syncSurfaceTitles: ReturnType<typeof vi.fn>;
  closeSession: ReturnType<typeof vi.fn>;
  store: Map<string, unknown>;
}

function makeHost(initialTabs?: any[]): Tracked {
  const posted: any[] = [];
  const postedTargets: any[] = [];
  const uiContexts: Tracked["uiContexts"] = [];
  const store = new Map<string, unknown>();
  if (initialTabs) store.set("pi.openTabs.v1", initialTabs);
  const newSession = vi.fn(async () => {});
  const dropSessionState = vi.fn();
  const buildSessionUiContext = vi.fn((sessionId: string) => {
    const dispose = vi.fn();
    uiContexts.push({ sessionId, dispose });
    return { dispose } as any;
  });
  const buildCommandContextActions = vi.fn(() => ({}) as any);
  const notifySessionRenamed = vi.fn();
  const syncSurfaceTitles = vi.fn();
  const closeSession = vi.fn(async (_session: any, _reason: string, _target?: string) => {});
  const host: SessionTabRegistryHost = {
    postEvent: (t, e) => {
      postedTargets.push(t);
      posted.push(e);
    },
    pushState: vi.fn(),
    pushMessages: vi.fn(),
    pushSystemPrompt: vi.fn(),
    pushCommandList: vi.fn(),
    restoreProjectFromState: vi.fn(),
    clearExtensionUiState: vi.fn(),
    replayExtensionUiState: vi.fn(),
    servicesReady: true,
    sessionCwd: "/cwd",
    getConfiguredSessionDir: () => undefined,
    createSession: async (sessionManager) =>
      (await piCodingAgent.createAgentSessionFromServices({ services: {} as any, sessionManager }))
        .session,
    closeSession,
    workspaceState: {
      get: (k: string, d: unknown) => (store.has(k) ? store.get(k) : d),
      update: async (k: string, v: unknown) => {
        store.set(k, v);
      },
    } as any,
    buildSessionUiContext,
    buildCommandContextActions,
    createSessionSubscriber: () => () => {},
    onEntryActivated: vi.fn(),
    resolveModel: vi.fn(async () => undefined),
    newSession,
    dropSessionState,
    notifySessionRenamed,
    syncSurfaceTitles,
  };
  return {
    host,
    posted,
    postedTargets,
    uiContexts,
    newSession,
    dropSessionState,
    buildSessionUiContext,
    buildCommandContextActions,
    notifySessionRenamed,
    syncSurfaceTitles,
    closeSession,
    store,
  };
}

function closed(t: Tracked): [string, string][] {
  return t.closeSession.mock.calls.map((call) => [call[0].sessionId, call[1]]);
}

beforeEach(() => {
  h.fromServicesQueue = [];
  h.fromServicesCalls = 0;
  h.gate = null;
  h.sessionList = [];
  h.openPaths = [];
  h.appended = [];
  h.openThrows = false;
  (vscode.window.showWarningMessage as any).mockClear?.();
});

describe("SessionTabRegistry — entry factory / uiContext unification (Phase 5b)", () => {
  it("registerNewTab builds a uiContext for the new entry and activates it", () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"), { sessionPath: "" });
    expect(t.buildSessionUiContext).toHaveBeenCalledWith("a", expect.anything());
    expect(reg.activeSessionId).toBe("a");
    expect(reg.tabs).toHaveLength(1);
    expect(t.buildCommandContextActions).toHaveBeenCalledTimes(1);
  });

  it("setActiveTab calls host.syncSurfaceTitles when the active tab changes", () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"), { sessionPath: "" });
    expect(t.syncSurfaceTitles).toHaveBeenCalledTimes(1);
  });

  it("cold-loaded tab (handleTabSwitch) now carries a uiContext and reaches bind — regression for the former uiContext-less cold load", async () => {
    const t = makeHost([{ tabId: "tab-y", sessionId: "y", sessionPath: "", name: "Y" }]);
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("x"));
    t.buildSessionUiContext.mockClear();
    t.buildCommandContextActions.mockClear();
    h.fromServicesQueue.push(makeSession("ynew"));
    await reg.handleTabSwitch("y", "");
    expect(t.buildSessionUiContext).toHaveBeenCalledWith("ynew", expect.anything());
    expect(t.buildCommandContextActions).toHaveBeenCalled();
    expect(reg.activeSessionId).toBe("ynew");
  });

  it("activateSession creates an entry with a uiContext", () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("s1"));
    expect(t.buildSessionUiContext).toHaveBeenCalledWith("s1", expect.anything());
    expect(reg.activeSessionId).toBe("s1");
  });
});

describe("SessionTabRegistry — pushTabs target argument", () => {
  it("forwards an explicit target through to host.postEvent instead of dropping it", () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"), { sessionPath: "" });
    t.posted.length = 0;
    t.postedTargets.length = 0;
    const target = { to: "surface", surfaceId: "surface-x" };

    reg.pushTabs(target as any);

    const tabsCallIndex = t.posted.findIndex((e) => e?.kind === "tabs");
    expect(tabsCallIndex).toBeGreaterThanOrEqual(0);
    expect(t.postedTargets[tabsCallIndex]).toEqual(target);
  });

  it('defaults to {to:"allSurfaces"} when no target is given (D-1, U-E: every face gets the tab strip update)', () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"), { sessionPath: "" });
    t.posted.length = 0;
    t.postedTargets.length = 0;

    reg.pushTabs();

    const tabsCallIndex = t.posted.findIndex((e) => e?.kind === "tabs");
    expect(tabsCallIndex).toBeGreaterThanOrEqual(0);
    expect(t.postedTargets[tabsCallIndex]).toEqual({ to: "allSurfaces" });
  });
});

describe("SessionTabRegistry — post-bind command list re-push (catalog race fix)", () => {
  it("calls host.pushCommandList() after bindExtensions resolves, not before", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const gate = deferred();
    const session = makeSession("a");
    session.bindExtensions = vi.fn(async () => {
      await gate.promise;
    });

    reg.registerNewTab(session);
    expect(t.host.pushCommandList).not.toHaveBeenCalled();

    gate.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(t.host.pushCommandList).toHaveBeenCalledTimes(1);
  });

  it("does not call host.pushCommandList() when bindExtensions rejects", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const session = makeSession("a");
    session.bindExtensions = vi.fn(async () => {
      throw new Error("bind failed");
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    reg.registerNewTab(session);
    await Promise.resolve();
    await Promise.resolve();

    expect(t.host.pushCommandList).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it("calls host.pushCommandList() addressed to the entry that just finished bind, not the later-activated session", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const gate = deferred();
    const sessionA = makeSession("a");
    sessionA.bindExtensions = vi.fn(async () => {
      await gate.promise;
    });

    reg.registerNewTab(sessionA);
    reg.registerNewTab(makeSession("b"));
    await Promise.resolve();
    await Promise.resolve();
    expect(reg.activeSessionId).toBe("b");
    (t.host.pushCommandList as any).mockClear();

    gate.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(t.host.pushCommandList).toHaveBeenCalledTimes(1);
    expect(t.host.pushCommandList).toHaveBeenCalledWith(
      { to: "sessionIfShown", sessionId: "a" },
      "a",
    );
    expect(reg.activeSessionId).toBe("b");
  });

  it("does not re-push the command list when the bound entry was retired before bind finished", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const gate = deferred();
    const sessionA = makeSession("a");
    sessionA.bindExtensions = vi.fn(async () => {
      await gate.promise;
    });

    reg.registerNewTab(sessionA);
    reg.registerNewTab(makeSession("b"));
    await Promise.resolve();
    await Promise.resolve();
    reg.takeEntry("a");
    (t.host.pushCommandList as any).mockClear();

    gate.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(t.host.pushCommandList).not.toHaveBeenCalled();
  });
});

describe("SessionTabRegistry — registerNewTab activate order", () => {
  it("onEntryActivated observes the new session as already active (activate-order regression)", () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("old"));
    let activeWhenActivated: string | undefined;
    (t.host as any).onEntryActivated = vi.fn(() => {
      activeWhenActivated = reg.activeSessionId;
    });

    reg.registerNewTab(makeSession("new"));

    expect(activeWhenActivated).toBe("new");
  });
});

describe("SessionTabRegistry — teardown transitions (D3/D4)", () => {
  it("non-active tab removal: pushTabs only, GC via dropSessionState, uiContext disposed, no respawn", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));
    reg.registerNewTab(makeSession("b"));
    const aCtx = t.uiContexts.find((c) => c.sessionId === "a")!;
    t.posted.length = 0;
    await reg.teardownTab("a");
    expect(t.newSession).not.toHaveBeenCalled();
    expect(t.dropSessionState).toHaveBeenCalledWith("a");
    expect(aCtx.dispose).toHaveBeenCalledTimes(1);
    expect(reg.activeSessionId).toBe("b");
    expect(t.posted.some((m) => m.kind === "tabs")).toBe(true);
  });

  it("active tab removal with a next tab: switches to the next tab", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));
    reg.registerNewTab(makeSession("b"));
    await reg.teardownTab("b");
    expect(t.newSession).not.toHaveBeenCalled();
    expect(reg.activeSessionId).toBe("a");
    expect(reg.sessionRegistry.has("b")).toBe(false);
  });

  it("last tab removal: clears active id and asks the host to spawn a fresh session (D4)", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));
    await reg.teardownTab("a");
    expect(reg.activeSessionId).toBeUndefined();
    expect(t.newSession).toHaveBeenCalledTimes(1);
    expect(reg.tabs).toHaveLength(0);
  });

  it("aborts a streaming entry before teardown", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const streaming = makeSession("a", { isStreaming: true });
    reg.registerNewTab(streaming);
    reg.registerNewTab(makeSession("b"));
    await reg.teardownTab("a");
    expect(streaming.abort).toHaveBeenCalledTimes(1);
  });
});

describe("SessionTabRegistry — closing the session of a closed tab", () => {
  it("closing a background tab closes only that session, once, with reason quit", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));
    reg.registerNewTab(makeSession("b"));
    await reg.teardownTab("a");
    expect(closed(t)).toEqual([["a", "quit"]]);
  });

  it("closing the active tab closes the closed session and not the session of the tab it switches to", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));
    reg.registerNewTab(makeSession("b"));
    await reg.teardownTab("b");
    expect(reg.activeSessionId).toBe("a");
    expect(closed(t)).toEqual([["b", "quit"]]);
  });

  it("closing a streaming tab aborts the run before closing its session", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const streaming = makeSession("a", { isStreaming: true });
    reg.registerNewTab(streaming);
    reg.registerNewTab(makeSession("b"));
    await reg.teardownTab("a");
    expect(streaming.abort).toHaveBeenCalledTimes(1);
    expect(t.closeSession.mock.calls).toEqual([[streaming, "quit"]]);
    expect(streaming.abort.mock.invocationCallOrder[0]).toBeLessThan(
      t.closeSession.mock.invocationCallOrder[0]!,
    );
  });

  it("closing a restored tab whose session was never loaded removes the tab without closing any session", async () => {
    const t = makeHost([{ tabId: "tab-y", sessionId: "y", sessionPath: "", name: "Y" }]);
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("x"));
    await reg.teardownTab("y");
    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["x"]);
    expect(t.closeSession).not.toHaveBeenCalled();
  });
});

describe("SessionTabRegistry — closing the tab of a session that ctx.newSession replaced", () => {
  it("closes only that session, once, with reason new and the file it moves to, and settles after the close has finished", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const replaced = makeSession("old");
    reg.registerNewTab(replaced);
    reg.registerNewTab(makeSession("next"));
    let finished = false;
    t.closeSession.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      finished = true;
    });

    await reg.closeReplacedTab("old", "/path/to/next.jsonl");

    expect(finished, "the caller goes on only once session_shutdown and dispose are done").toBe(
      true,
    );
    expect(t.closeSession.mock.calls).toEqual([[replaced, "new", "/path/to/next.jsonl"]]);
  });

  it("removes the tab and the entry, drops the session state, and keeps the active tab", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("old"));
    reg.registerNewTab(makeSession("next"));

    await reg.closeReplacedTab("old");

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["next"]);
    expect(reg.sessionRegistry.has("old")).toBe(false);
    expect(reg.sessionRegistry.has("next")).toBe(true);
    expect(reg.activeSessionId).toBe("next");
    expect(t.dropSessionState.mock.calls).toEqual([["old"]]);
    expect(t.uiContexts.find((u) => u.sessionId === "old")!.dispose).toHaveBeenCalledTimes(1);
  });

  it("aborts a streaming session before closing it", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const streaming = makeSession("old", { isStreaming: true });
    reg.registerNewTab(streaming);
    reg.registerNewTab(makeSession("next"));

    await reg.closeReplacedTab("old");

    expect(streaming.abort).toHaveBeenCalledTimes(1);
    expect(t.closeSession).toHaveBeenCalledTimes(1);
    expect(streaming.abort.mock.invocationCallOrder[0]).toBeLessThan(
      t.closeSession.mock.invocationCallOrder[0]!,
    );
  });

  it("does nothing for the active tab and for a tab that is not open", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("old"));
    reg.registerNewTab(makeSession("next"));

    await reg.closeReplacedTab("next");
    await reg.closeReplacedTab("missing");

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["old", "next"]);
    expect(t.closeSession).not.toHaveBeenCalled();
    expect(t.dropSessionState).not.toHaveBeenCalled();
  });
});

describe("SessionTabRegistry — closing the entry of a session that ctx.newSession replaced on a tab the host moved", () => {
  function movedTab(t: Tracked, opts?: { isStreaming?: boolean }) {
    const reg = new SessionTabRegistry(t.host);
    const replaced = makeSession("old", { isStreaming: opts?.isStreaming });
    reg.registerNewTab(replaced);
    reg.activateSession(makeSession("next"));
    reg.replaceTabSession("old");
    return { reg, replaced };
  }

  it("starts from an entry without a tab, which closeReplacedTab leaves alone", async () => {
    const t = makeHost();
    const { reg } = movedTab(t);

    await reg.closeReplacedTab("old");

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["next"]);
    expect(reg.sessionRegistry.has("old")).toBe(true);
    expect(t.closeSession).not.toHaveBeenCalled();
  });

  it("closes only that session, once, with reason new and the file it moves to, and settles after the close has finished", async () => {
    const t = makeHost();
    const { reg, replaced } = movedTab(t);
    let finished = false;
    t.closeSession.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      finished = true;
    });

    await reg.closeReplacedEntry("old", "/path/to/next.jsonl");

    expect(finished, "the caller goes on only once session_shutdown and dispose are done").toBe(
      true,
    );
    expect(t.closeSession.mock.calls).toEqual([[replaced, "new", "/path/to/next.jsonl"]]);
  });

  it("drops the entry and the session state and leaves the tab list and the active session alone", async () => {
    const t = makeHost();
    const { reg } = movedTab(t);
    const tabsBefore = reg.tabs.map((tab) => ({ ...tab }));
    const pushedBefore = t.posted.length;

    await reg.closeReplacedEntry("old");

    expect(reg.sessionRegistry.has("old")).toBe(false);
    expect(reg.sessionRegistry.has("next")).toBe(true);
    expect(reg.activeSessionId).toBe("next");
    expect(reg.tabs).toEqual(tabsBefore);
    expect(t.posted).toHaveLength(pushedBefore);
    expect(t.dropSessionState.mock.calls).toEqual([["old"]]);
    expect(t.uiContexts.find((u) => u.sessionId === "old")!.dispose).toHaveBeenCalledTimes(1);
  });

  it("aborts a streaming session before closing it", async () => {
    const t = makeHost();
    const { reg, replaced } = movedTab(t, { isStreaming: true });

    await reg.closeReplacedEntry("old");

    expect(replaced.abort).toHaveBeenCalledTimes(1);
    expect(t.closeSession).toHaveBeenCalledTimes(1);
    expect(replaced.abort.mock.invocationCallOrder[0]).toBeLessThan(
      t.closeSession.mock.invocationCallOrder[0]!,
    );
  });

  it("does nothing for the active session and for a session without an entry", async () => {
    const t = makeHost();
    const { reg } = movedTab(t);

    await reg.closeReplacedEntry("next");
    await reg.closeReplacedEntry("missing");

    expect(reg.sessionRegistry.has("next")).toBe(true);
    expect(reg.sessionRegistry.has("old")).toBe(true);
    expect(t.closeSession).not.toHaveBeenCalled();
    expect(t.dropSessionState).not.toHaveBeenCalled();
  });

  it("closes nothing when the session became active again while the abort was pending", async () => {
    const t = makeHost();
    const { reg, replaced } = movedTab(t, { isStreaming: true });
    replaced.abort.mockImplementation(async () => {
      (reg as any)._activeSessionId = "old";
    });

    await reg.closeReplacedEntry("old");

    expect(reg.sessionRegistry.has("old")).toBe(true);
    expect(t.closeSession).not.toHaveBeenCalled();
    expect(t.dropSessionState).not.toHaveBeenCalled();
  });

  it("closes it once when two calls overlap on an abort", async () => {
    const t = makeHost();
    const { reg } = movedTab(t, { isStreaming: true });

    await Promise.all([reg.closeReplacedEntry("old"), reg.closeReplacedEntry("old")]);

    expect(t.closeSession).toHaveBeenCalledTimes(1);
  });
});

describe("SessionTabRegistry — closing a tab whose session is still loading", () => {
  const files: string[] = [];

  function sessionFile(label: string): string {
    const file = path.join(
      os.tmpdir(),
      `pi-reg-loading-${label}-${process.pid}-${Date.now()}-${files.length}.jsonl`,
    );
    fs.writeFileSync(file, "{}\n");
    files.push(file);
    return file;
  }

  afterEach(() => {
    for (const file of files.splice(0)) fs.rmSync(file, { force: true });
  });

  it("closing a tab while its session is loading never registers or activates the loaded session, and closes it", async () => {
    const file = sessionFile("y");
    const t = makeHost([{ tabId: "tab-y", sessionId: "y", sessionPath: file, name: "Y" }]);
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("x"));
    t.buildSessionUiContext.mockClear();
    (t.host.onEntryActivated as any).mockClear();
    const gate = deferred();
    h.gate = gate.promise;
    const loaded = makeSession("y");
    h.fromServicesQueue.push(loaded);

    const switching = reg.handleTabSwitch("y", file);
    await vi.waitFor(() => expect(h.fromServicesCalls).toBe(1));
    await reg.teardownTab("y");
    gate.resolve();
    await switching;

    expect(reg.activeSessionId).toBe("x");
    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["x"]);
    expect(reg.sessionRegistry.has("y")).toBe(false);
    expect(loaded.bindExtensions).not.toHaveBeenCalled();
    expect(loaded.subscribe).not.toHaveBeenCalled();
    expect(t.buildSessionUiContext).not.toHaveBeenCalled();
    expect(t.host.onEntryActivated).not.toHaveBeenCalled();
    expect(t.closeSession.mock.calls).toEqual([[loaded, "quit"]]);
  });

  it("closing a tab while its saved model is being restored closes that session once and keeps the previous tab active", async () => {
    const file = sessionFile("y");
    const t = makeHost([
      {
        tabId: "tab-y",
        sessionId: "y",
        sessionPath: file,
        name: "Y",
        model: { provider: "p", id: "m" },
      },
    ]);
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("x"));
    const modelGate = deferred();
    (t.host.resolveModel as any).mockImplementation(async () => {
      await modelGate.promise;
      return undefined;
    });
    h.fromServicesQueue.push(makeSession("y"));

    const switching = reg.handleTabSwitch("y", file);
    await vi.waitFor(() => expect(t.host.resolveModel).toHaveBeenCalledTimes(1));
    expect(reg.sessionRegistry.has("y")).toBe(true);
    await reg.teardownTab("y");
    modelGate.resolve();
    await switching;

    expect(reg.activeSessionId).toBe("x");
    expect(reg.sessionRegistry.has("y")).toBe(false);
    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["x"]);
    expect(closed(t)).toEqual([["y", "quit"]]);
  });

  it("switching to a registered tab does not resolve or apply its saved model and thinking level", async () => {
    const t = makeHost([
      {
        tabId: "tab-z",
        sessionId: "z",
        sessionPath: "",
        name: "Z",
        model: { provider: "p", id: "m" },
        thinkingLevel: "high",
      },
    ]);
    const reg = new SessionTabRegistry(t.host);
    const z = makeSession("z");
    reg.activateSession(z);
    reg.activateSession(makeSession("x"));

    await reg.handleTabSwitch("z", "");

    expect(reg.activeSessionId).toBe("z");
    expect(t.host.resolveModel).not.toHaveBeenCalled();
    expect(z.setModel).not.toHaveBeenCalled();
    expect(z.setThinkingLevel).not.toHaveBeenCalled();
  });

  it("closing the tab that an automatic switch is loading moves on to the next remaining tab", async () => {
    const file = sessionFile("y");
    const t = makeHost([
      { tabId: "tab-x", sessionId: "x", sessionPath: "", name: "X" },
      { tabId: "tab-y", sessionId: "y", sessionPath: file, name: "Y" },
      { tabId: "tab-z", sessionId: "z", sessionPath: "", name: "Z" },
    ]);
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("z"));
    reg.activateSession(makeSession("x"));
    const gate = deferred();
    h.gate = gate.promise;
    const loaded = makeSession("y");
    h.fromServicesQueue.push(loaded);

    const closingActive = reg.teardownTab("x");
    await vi.waitFor(() => expect(h.fromServicesCalls).toBe(1));
    await reg.teardownTab("y");
    gate.resolve();
    await closingActive;

    expect(reg.activeSessionId).toBe("z");
    expect(t.newSession).not.toHaveBeenCalled();
    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["z"]);
    expect(reg.sessionRegistry.has("y")).toBe(false);
    expect(loaded.bindExtensions).not.toHaveBeenCalled();
  });

  it("closing the last remaining tab that an automatic switch is loading spawns a fresh session once", async () => {
    const file = sessionFile("y");
    const t = makeHost([
      { tabId: "tab-x", sessionId: "x", sessionPath: "", name: "X" },
      { tabId: "tab-y", sessionId: "y", sessionPath: file, name: "Y" },
    ]);
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("x"));
    const gate = deferred();
    h.gate = gate.promise;
    const loaded = makeSession("y");
    h.fromServicesQueue.push(loaded);

    const closingActive = reg.teardownTab("x");
    await vi.waitFor(() => expect(h.fromServicesCalls).toBe(1));
    await reg.teardownTab("y");
    gate.resolve();
    await closingActive;

    expect(reg.activeSessionId).toBeUndefined();
    expect(t.newSession).toHaveBeenCalledTimes(1);
    expect(reg.tabs).toHaveLength(0);
    expect(reg.sessionRegistry.has("y")).toBe(false);
    expect(loaded.bindExtensions).not.toHaveBeenCalled();
  });

  it("closing a tab that has no session file while its new session is being created discards the created session", async () => {
    const t = makeHost([{ tabId: "tab-y", sessionId: "y", sessionPath: "", name: "Y" }]);
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("x"));
    const gate = deferred();
    h.gate = gate.promise;
    const created = makeSession("y-created");
    h.fromServicesQueue.push(created);

    const switching = reg.handleTabSwitch("y", "");
    await vi.waitFor(() => expect(h.fromServicesCalls).toBe(1));
    await reg.teardownTab("y");
    gate.resolve();
    await switching;

    expect(reg.activeSessionId).toBe("x");
    expect(reg.sessionRegistry.has("y-created")).toBe(false);
    expect(created.bindExtensions).not.toHaveBeenCalled();
    expect(t.dropSessionState.mock.calls).toEqual([["y"]]);
  });

  it("closing a still-loading tab twice removes it once and leaves the active tab unchanged", async () => {
    const file = sessionFile("y");
    const t = makeHost([{ tabId: "tab-y", sessionId: "y", sessionPath: file, name: "Y" }]);
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("x"));
    const gate = deferred();
    h.gate = gate.promise;
    h.fromServicesQueue.push(makeSession("y"));

    const switching = reg.handleTabSwitch("y", file);
    await vi.waitFor(() => expect(h.fromServicesCalls).toBe(1));
    await reg.teardownTab("y");
    await reg.teardownTab("y");
    gate.resolve();
    await switching;

    expect(t.dropSessionState.mock.calls).toEqual([["y"]]);
    expect(reg.activeSessionId).toBe("x");
    expect(reg.sessionRegistry.has("y")).toBe(false);
  });

  it("closing a restored tab while it is being hydrated registers nothing and keeps the active session", async () => {
    const file = sessionFile("a");
    const t = makeHost([{ tabId: "tab-a", sessionId: "orig-a", sessionPath: file, name: "A" }]);
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("active-session"));
    (t.host.onEntryActivated as any).mockClear();
    const sizeBefore = reg.sessionRegistry.size;
    const gate = deferred();
    h.gate = gate.promise;
    const hydrated = makeSession("hydrated-a");
    h.fromServicesQueue.push(hydrated);

    const hydrating = reg.hydrateTab("tab-a");
    await vi.waitFor(() => expect(h.fromServicesCalls).toBe(1));
    await reg.teardownTab("orig-a");
    gate.resolve();

    expect(await hydrating).toBeUndefined();
    expect(reg.sessionRegistry.size).toBe(sizeBefore);
    expect(reg.sessionRegistry.has("hydrated-a")).toBe(false);
    expect(reg.activeSessionId).toBe("active-session");
    expect(hydrated.bindExtensions).not.toHaveBeenCalled();
    expect(t.host.onEntryActivated).not.toHaveBeenCalled();
  });

  it("closing the active tab skips a next tab whose session file has vanished and lands on the tab after it", async () => {
    const missing = path.join(
      os.tmpdir(),
      `pi-reg-loading-missing-${process.pid}-${Date.now()}.jsonl`,
    );
    const t = makeHost([
      { tabId: "tab-x", sessionId: "x", sessionPath: "", name: "X" },
      { tabId: "tab-y", sessionId: "y", sessionPath: missing, name: "Y" },
      { tabId: "tab-z", sessionId: "z", sessionPath: "", name: "Z" },
    ]);
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("z"));
    reg.activateSession(makeSession("x"));

    await reg.teardownTab("x");

    expect(reg.activeSessionId).toBe("z");
    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["z"]);
    expect(h.fromServicesCalls).toBe(0);
    expect(t.newSession).not.toHaveBeenCalled();
  });

  it("closing the active tab tries the switch to a next tab that cannot be loaded once and leaves that tab open", async () => {
    const file = sessionFile("y");
    const t = makeHost([
      { tabId: "tab-x", sessionId: "x", sessionPath: "", name: "X" },
      { tabId: "tab-y", sessionId: "y", sessionPath: file, name: "Y" },
    ]);
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("x"));
    Object.assign(t.host, { servicesReady: false });
    const original = reg.handleTabSwitch.bind(reg);
    let attempts = 0;
    const switchSpy = vi.spyOn(reg, "handleTabSwitch").mockImplementation(async (...args) => {
      attempts += 1;
      if (attempts > 3) throw new Error("switch attempted more often than expected");
      return original(...args);
    });

    await reg.teardownTab("x");

    expect(switchSpy).toHaveBeenCalledTimes(1);
    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["y"]);
    expect(h.fromServicesCalls).toBe(0);
  });
});

describe("SessionTabRegistry — closing tabs while a streaming run is being aborted", () => {
  it("closing a streaming background tab twice removes only that tab, once, and closes its session once", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const gate = deferred();
    const streaming = makeSession("a", { isStreaming: true });
    streaming.abort.mockImplementation(() => gate.promise);
    reg.registerNewTab(streaming);
    reg.registerNewTab(makeSession("b"));
    reg.registerNewTab(makeSession("c"));

    const first = reg.teardownTab("a");
    const second = reg.teardownTab("a");
    gate.resolve();
    await Promise.all([first, second]);

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["b", "c"]);
    expect([...reg.sessionRegistry.keys()]).toEqual(["b", "c"]);
    expect(reg.activeSessionId).toBe("c");
    expect(closed(t)).toEqual([["a", "quit"]]);
    expect(t.dropSessionState.mock.calls).toEqual([["a"]]);
  });

  it("closing the tab to the left of a streaming tab while its run is being aborted removes both tabs and keeps the active tab", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const gate = deferred();
    const streaming = makeSession("a", { isStreaming: true });
    streaming.abort.mockImplementation(() => gate.promise);
    reg.registerNewTab(makeSession("x"));
    reg.registerNewTab(streaming);
    reg.registerNewTab(makeSession("c"));

    const closing = reg.teardownTab("a");
    await reg.teardownTab("x");
    gate.resolve();
    await closing;

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["c"]);
    expect([...reg.sessionRegistry.keys()]).toEqual(["c"]);
    expect(reg.activeSessionId).toBe("c");
    expect(closed(t)).toEqual([
      ["x", "quit"],
      ["a", "quit"],
    ]);
  });
});

describe("SessionTabRegistry — closing a tab and waiting for its session's close", () => {
  async function threeTabs(active: "a" | "b" | "c") {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));
    reg.registerNewTab(makeSession("b"));
    reg.registerNewTab(makeSession("c"));
    await reg.handleTabSwitch(active, "");
    t.posted.length = 0;
    return { t, reg };
  }

  function settledWithin(p: Promise<unknown>, ms = 20): Promise<"settled" | "pending"> {
    return Promise.race([
      p.then(() => "settled" as const),
      new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), ms)),
    ]);
  }

  it("closing the active middle tab lands on the tab to its right", async () => {
    const { t, reg } = await threeTabs("b");

    await expect(reg.closeTabAndWait("b")).resolves.toEqual({ closed: true });

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["a", "c"]);
    expect(reg.activeSessionId).toBe("c");
    expect(t.newSession).not.toHaveBeenCalled();
  });

  it("closing the active rightmost tab lands on the tab to its left", async () => {
    const { reg } = await threeTabs("c");

    await reg.closeTabAndWait("c");

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["a", "b"]);
    expect(reg.activeSessionId).toBe("b");
  });

  it("closing the only tab asks the host for a new session", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));

    await expect(reg.closeTabAndWait("a")).resolves.toEqual({ closed: true });

    expect(reg.tabs).toHaveLength(0);
    expect(reg.activeSessionId).toBeUndefined();
    expect(t.newSession).toHaveBeenCalledTimes(1);
  });

  it("closing a background tab keeps the active tab and only re-sends the tabs", async () => {
    const { t, reg } = await threeTabs("a");

    await reg.closeTabAndWait("b");

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["a", "c"]);
    expect(reg.activeSessionId).toBe("a");
    expect(t.posted.some((m) => m.kind === "tabs")).toBe(true);
    expect(t.newSession).not.toHaveBeenCalled();
  });

  it("settles only once the session's close has finished, after the switch to the next tab", async () => {
    const { t, reg } = await threeTabs("b");
    const close = deferred();
    t.closeSession.mockImplementationOnce(() => close.promise);

    const waiting = reg.closeTabAndWait("b");

    expect(await settledWithin(waiting)).toBe("pending");
    expect(reg.activeSessionId).toBe("c");
    close.resolve();
    expect(await settledWithin(waiting)).toBe("settled");
    await expect(waiting).resolves.toEqual({ closed: true });
  });

  it("closes the session with reason quit and no target file", async () => {
    const { t, reg } = await threeTabs("b");
    const session = reg.sessionRegistry.get("b")!.session;

    await reg.closeTabAndWait("b");

    expect(t.closeSession.mock.calls).toEqual([[session, "quit"]]);
  });

  it("returns closed false and changes nothing for a session with no tab", async () => {
    const { t, reg } = await threeTabs("b");

    await expect(reg.closeTabAndWait("missing")).resolves.toEqual({ closed: false });

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["a", "b", "c"]);
    expect(reg.activeSessionId).toBe("b");
    expect(t.closeSession).not.toHaveBeenCalled();
    expect(t.dropSessionState).not.toHaveBeenCalled();
  });

  it("returns closed false and changes nothing for a tab whose session has no entry, which teardownTab would remove", async () => {
    const t = makeHost([{ tabId: "tab-y", sessionId: "y", sessionPath: "", name: "Y" }]);
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("x"));
    const tabsBefore = reg.tabs.map((tab) => tab.sessionId);

    await expect(reg.closeTabAndWait("y")).resolves.toEqual({ closed: false });

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(tabsBefore);
    expect(reg.activeSessionId).toBe("x");
    expect(t.closeSession).not.toHaveBeenCalled();
    expect(t.dropSessionState).not.toHaveBeenCalled();

    await reg.teardownTab("y");

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["x"]);
    expect(t.dropSessionState.mock.calls).toEqual([["y"]]);
  });

  it("returns closed false when another teardown removed the tab while the run was being aborted", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const gate = deferred();
    const streaming = makeSession("a", { isStreaming: true });
    streaming.abort.mockImplementation(() => gate.promise);
    reg.registerNewTab(streaming);
    reg.registerNewTab(makeSession("b"));

    const other = reg.teardownTab("a");
    const waiting = reg.closeTabAndWait("a");
    gate.resolve();
    await other;

    await expect(waiting).resolves.toEqual({ closed: false });
    expect(closed(t)).toEqual([["a", "quit"]]);
    expect(t.dropSessionState.mock.calls).toEqual([["a"]]);
    expect(reg.activeSessionId).toBe("b");
  });

  it("returns closed false and leaves the tab when the entry was taken while the run was being aborted", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const streaming = makeSession("a", { isStreaming: true });
    reg.registerNewTab(streaming);
    reg.registerNewTab(makeSession("b"));
    streaming.abort.mockImplementation(async () => {
      reg.takeEntry("a");
    });

    await expect(reg.closeTabAndWait("a")).resolves.toEqual({ closed: false });

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["a", "b"]);
    expect(reg.activeSessionId).toBe("b");
    expect(t.closeSession).not.toHaveBeenCalled();
    expect(t.dropSessionState).not.toHaveBeenCalled();
  });

  it("teardownTab settles while the session's close is still pending, which closeTabAndWait waits for", async () => {
    const { t, reg } = await threeTabs("b");
    t.closeSession.mockImplementation(() => new Promise<void>(() => {}));

    expect(await settledWithin(reg.teardownTab("b"))).toBe("settled");
    expect(await settledWithin(reg.closeTabAndWait("c"))).toBe("pending");
  });

  it("teardownTab of the active middle tab lands on the tab to its right", async () => {
    const { reg } = await threeTabs("b");

    await reg.teardownTab("b");

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["a", "c"]);
    expect(reg.activeSessionId).toBe("c");
  });

  it("waits for the close and returns the error when the switch to the next tab fails, where teardownTab rejects", async () => {
    const { t, reg } = await threeTabs("b");
    const close = deferred();
    t.closeSession.mockImplementationOnce(() => close.promise);
    const failure = new Error("switch failed");
    vi.spyOn(reg, "handleTabSwitch").mockRejectedValue(failure);

    const waiting = reg.closeTabAndWait("b");

    expect(await settledWithin(waiting)).toBe("pending");
    close.resolve();
    await expect(waiting).resolves.toEqual({ closed: true, switchError: failure });
    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["a", "c"]);

    const other = await threeTabs("b");
    vi.spyOn(other.reg, "handleTabSwitch").mockRejectedValue(failure);
    await expect(other.reg.teardownTab("b")).rejects.toBe(failure);
  });

  it("still removes and saves the tab and switches when dropSessionState throws, and returns that error", async () => {
    const { t, reg } = await threeTabs("b");
    const failure = new Error("drop failed");
    t.dropSessionState.mockImplementationOnce(() => {
      throw failure;
    });

    await expect(reg.closeTabAndWait("b")).resolves.toEqual({ closed: true, switchError: failure });

    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["a", "c"]);
    expect((t.store.get("pi.openTabs.v1") as any[]).map((tab) => tab.sessionId)).toEqual([
      "a",
      "c",
    ]);
    expect(reg.activeSessionId).toBe("c");
    expect(closed(t)).toEqual([["b", "quit"]]);
  });

  it("rejects without closing the session when a step before the close throws", async () => {
    const { t, reg } = await threeTabs("b");
    const failure = new Error("unsubscribe failed");
    (reg.sessionRegistry.get("b") as any).unsubscribe = () => {
      throw failure;
    };

    await expect(reg.closeTabAndWait("b")).rejects.toBe(failure);

    expect(t.closeSession).not.toHaveBeenCalled();
    await reg.closeTabAndWait("c");
    expect(closed(t)).toEqual([["c", "quit"]]);
  });
});

describe("SessionTabRegistry — re-entrancy guard", () => {
  it("concurrent handleTabSwitch for the same not-yet-loaded session creates only one instance", async () => {
    const t = makeHost([{ tabId: "tab-y", sessionId: "y", sessionPath: "", name: "Y" }]);
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("x"));
    const gate = deferred();
    h.gate = gate.promise;
    h.fromServicesQueue.push(makeSession("loaded"));
    const p1 = reg.handleTabSwitch("y", "");
    const p2 = reg.handleTabSwitch("y", "");
    gate.resolve();
    await Promise.all([p1, p2]);
    expect(h.fromServicesCalls).toBe(1);
    expect(reg.activeSessionId).toBe("loaded");
  });

  it("switching to the already-active session is a no-op", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("x"));
    await reg.handleTabSwitch("x", "");
    expect(h.fromServicesCalls).toBe(0);
  });

  it("handleTabSwitch for a sessionId with no owning tab warns and does not create a session (rev 3 / H-3 fallback)", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("x"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await reg.handleTabSwitch("y", "");
    expect(h.fromServicesCalls).toBe(0);
    expect(reg.activeSessionId).toBe("x");
    expect(reg.sessionRegistry.has("y")).toBe(false);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });
});

describe("SessionTabRegistry — hydrateTab (P4 U-P3, active-preserving hydration)", () => {
  it("R1: hydrates a restored tab into the registry without moving activeSessionId", async () => {
    const file = path.join(os.tmpdir(), `pi-reg-hydrate-a-${Date.now()}.jsonl`);
    fs.writeFileSync(file, "{}\n");
    try {
      const t = makeHost([{ tabId: "tab-a", sessionId: "orig-a", sessionPath: file, name: "A" }]);
      const reg = new SessionTabRegistry(t.host);
      reg.activateSession(makeSession("active-session"));
      h.fromServicesQueue.push(makeSession("hydrated-a"));

      const result = await reg.hydrateTab("tab-a");

      expect(result).toBe("hydrated-a");
      expect(reg.sessionRegistry.has("hydrated-a")).toBe(true);
      expect(reg.activeSessionId).toBe("active-session");
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it("R1: hydrating 2 tabs never moves activeSessionId and calls host.onEntryActivated exactly once per entry (rev 2 / M-6)", async () => {
    const fileA = path.join(os.tmpdir(), `pi-reg-hydrate-b1-${Date.now()}.jsonl`);
    const fileB = path.join(os.tmpdir(), `pi-reg-hydrate-b2-${Date.now()}.jsonl`);
    fs.writeFileSync(fileA, "{}\n");
    fs.writeFileSync(fileB, "{}\n");
    try {
      const t = makeHost([
        { tabId: "tab-a", sessionId: "orig-a", sessionPath: fileA, name: "A" },
        { tabId: "tab-b", sessionId: "orig-b", sessionPath: fileB, name: "B" },
      ]);
      const reg = new SessionTabRegistry(t.host);
      reg.activateSession(makeSession("active-session"));
      (t.host.onEntryActivated as any).mockClear();
      h.fromServicesQueue.push(makeSession("hydrated-a"));
      h.fromServicesQueue.push(makeSession("hydrated-b"));

      await reg.hydrateTab("tab-a");
      await reg.hydrateTab("tab-b");

      expect(reg.activeSessionId).toBe("active-session");
      const activatedIds = (t.host.onEntryActivated as any).mock.calls.map(
        (call: any[]) => call[0].sessionId,
      );
      expect(activatedIds.filter((id: string) => id === "hydrated-a")).toHaveLength(1);
      expect(activatedIds.filter((id: string) => id === "hydrated-b")).toHaveLength(1);
    } finally {
      fs.rmSync(fileA, { force: true });
      fs.rmSync(fileB, { force: true });
    }
  });
});

describe("SessionTabRegistry — hydrateTab negative cases (R2, paired with a positive arm in the same fixture)", () => {
  it("hydrates the live tab but returns undefined and leaves the registry otherwise unchanged for a nonexistent tabId, an empty sessionPath, and a missing file", async () => {
    const liveFile = path.join(os.tmpdir(), `pi-reg-hydrate-r2-ok-${Date.now()}.jsonl`);
    fs.writeFileSync(liveFile, "{}\n");
    const missingFile = path.join(os.tmpdir(), `pi-reg-hydrate-r2-missing-${Date.now()}.jsonl`);
    try {
      const t = makeHost([
        { tabId: "tab-ok", sessionId: "orig-ok", sessionPath: liveFile, name: "Ok" },
        { tabId: "tab-empty", sessionId: "orig-empty", sessionPath: "", name: "Empty" },
        {
          tabId: "tab-missing",
          sessionId: "orig-missing",
          sessionPath: missingFile,
          name: "Missing",
        },
      ]);
      const reg = new SessionTabRegistry(t.host);
      const sizeBefore = reg.sessionRegistry.size;
      h.fromServicesQueue.push(makeSession("hydrated-ok"));

      expect(await reg.hydrateTab("tab-ok")).toBe("hydrated-ok");
      expect(reg.sessionRegistry.size).toBe(sizeBefore + 1);

      expect(await reg.hydrateTab("tab-does-not-exist")).toBeUndefined();
      expect(await reg.hydrateTab("tab-empty")).toBeUndefined();
      expect(await reg.hydrateTab("tab-missing")).toBeUndefined();

      expect(reg.sessionRegistry.size).toBe(sizeBefore + 1);
    } finally {
      fs.rmSync(liveFile, { force: true });
    }
  });
});

describe("SessionTabRegistry — hydrateTab re-entrancy (R3, shares _switchInFlight with handleTabSwitch)", () => {
  it("concurrent hydrateTab calls for the same tab create only one entry (createAgentSessionFromServices called once)", async () => {
    const file = path.join(os.tmpdir(), `pi-reg-hydrate-concurrent-${Date.now()}.jsonl`);
    fs.writeFileSync(file, "{}\n");
    try {
      const t = makeHost([{ tabId: "tab-c", sessionId: "orig-c", sessionPath: file, name: "C" }]);
      const reg = new SessionTabRegistry(t.host);
      const gate = deferred();
      h.gate = gate.promise;
      h.fromServicesQueue.push(makeSession("hydrated-c"));

      const p1 = reg.hydrateTab("tab-c");
      const p2 = reg.hydrateTab("tab-c");
      gate.resolve();
      const [r1, r2] = await Promise.all([p1, p2]);

      expect(h.fromServicesCalls).toBe(1);
      expect(r1).toBe("hydrated-c");
      expect(r2).toBe("hydrated-c");
      expect(reg.sessionRegistry.has("hydrated-c")).toBe(true);
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it("a handleTabSwitch racing an in-flight hydrateTab for the same tab waits, re-enters, and lands on the hydrated session with only one load", async () => {
    const file = path.join(os.tmpdir(), `pi-reg-hydrate-vs-switch-${Date.now()}.jsonl`);
    fs.writeFileSync(file, "{}\n");
    try {
      const t = makeHost([{ tabId: "tab-d", sessionId: "orig-d", sessionPath: file, name: "D" }]);
      const reg = new SessionTabRegistry(t.host);
      const gate = deferred();
      h.gate = gate.promise;
      h.fromServicesQueue.push(makeSession("hydrated-d"));

      const hydratePromise = reg.hydrateTab("tab-d");
      const switchPromise = reg.handleTabSwitch("orig-d", file);
      gate.resolve();
      const [hydrateResult] = await Promise.all([hydratePromise, switchPromise]);

      expect(h.fromServicesCalls).toBe(1);
      expect(hydrateResult).toBe("hydrated-d");
      expect(reg.activeSessionId).toBe("hydrated-d");
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});

describe("SessionTabRegistry — hydrateTab applies a tab's saved model to a session with no history", () => {
  const SAVED_MODEL = { provider: "p", id: "m" };
  const files: string[] = [];

  function hydrateFixture() {
    const file = path.join(
      os.tmpdir(),
      `pi-reg-hydrate-saved-${process.pid}-${Date.now()}-${files.length}.jsonl`,
    );
    fs.writeFileSync(file, "{}\n");
    files.push(file);
    const t = makeHost([
      {
        tabId: "tab-h",
        sessionId: "orig-h",
        sessionPath: file,
        name: "H",
        model: SAVED_MODEL,
        thinkingLevel: "high",
      },
    ]);
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("active-session"));
    return { t, reg };
  }

  afterEach(() => {
    for (const file of files.splice(0)) fs.rmSync(file, { force: true });
  });

  it("L1-T6: closing the tab while its saved model is being resolved registers nothing, closes the session once, and sets the model only before that", async () => {
    const { t, reg } = hydrateFixture();
    const modelGate = deferred();
    const resolved = { provider: "p", id: "m", name: "resolved" };
    (t.host.resolveModel as any).mockImplementation(async () => {
      await modelGate.promise;
      return resolved;
    });
    const hydrated = makeSession("hydrated-h");
    h.fromServicesQueue.push(hydrated);

    const hydrating = reg.hydrateTab("tab-h");
    await vi.waitFor(() => expect(t.host.resolveModel).toHaveBeenCalledTimes(1));
    await reg.teardownTab("orig-h");
    modelGate.resolve();

    expect(await hydrating).toBeUndefined();
    expect(t.host.resolveModel).toHaveBeenCalledWith("p", "m");
    expect(reg.sessionRegistry.has("hydrated-h")).toBe(false);
    expect(reg.activeSessionId).toBe("active-session");
    expect(closed(t)).toEqual([["hydrated-h", "quit"]]);
    expect(hydrated.setModel).toHaveBeenCalledWith(resolved);
    expect(hydrated.setThinkingLevel).toHaveBeenCalledWith("high");
    const closeOrder = t.closeSession.mock.invocationCallOrder[0]!;
    expect(hydrated.setModel.mock.invocationCallOrder[0]).toBeLessThan(closeOrder);
    expect(hydrated.setThinkingLevel.mock.invocationCallOrder[0]).toBeLessThan(closeOrder);
    expect(hydrated.bindExtensions).not.toHaveBeenCalled();
  });

  it("L1-T7: a saved model that cannot be applied does not fail the hydration", async () => {
    const { t, reg } = hydrateFixture();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    (t.host.resolveModel as any).mockImplementation(async () => ({ provider: "p", id: "m" }));
    const hydrated = makeSession("hydrated-h");
    hydrated.setModel.mockRejectedValue(new Error("No API key for p"));
    h.fromServicesQueue.push(hydrated);

    try {
      expect(await reg.hydrateTab("tab-h")).toBe("hydrated-h");
    } finally {
      warnSpy.mockRestore();
    }

    expect(reg.sessionRegistry.has("hydrated-h")).toBe(true);
    expect(closed(t)).toEqual([]);
    expect(reg.activeSessionId).toBe("active-session");
  });
});

describe("SessionTabRegistry — dispose paths (Phase 5b)", () => {
  it("takeEntry unsubscribes + disposes the uiContext once and drops the entry", () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));
    const aCtx = t.uiContexts.find((c) => c.sessionId === "a")!;
    const taken = reg.takeEntry("a");
    expect(taken?.sessionId).toBe("a");
    expect(aCtx.dispose).toHaveBeenCalledTimes(1);
    expect(reg.sessionRegistry.has("a")).toBe(false);
  });

  it("disposeAll disposes every entry's uiContext, clears the registry, closes every session with reason quit, and posts nothing to the WebView (M1 contract)", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const a = makeSession("a");
    const b = makeSession("b");
    reg.registerNewTab(a);
    reg.registerNewTab(b);
    const disposers = t.uiContexts.map((c) => c.dispose);
    t.posted.length = 0;
    const closing = reg.disposeAll();
    expect(reg.sessionRegistry.size).toBe(0);
    await closing;
    for (const d of disposers) expect(d).toHaveBeenCalledTimes(1);
    expect(t.posted).toHaveLength(0);
    expect(t.closeSession.mock.calls).toEqual([
      [a, "quit"],
      [b, "quit"],
    ]);
  });
});

describe("SessionTabRegistry — reload-path API", () => {
  it("retargetTabs re-points a tab's sessionId", () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));
    reg.retargetTabs("a", "a2");
    expect(reg.tabs.find((tab) => tab.sessionId === "a2")).toBeTruthy();
    expect(reg.tabs.find((tab) => tab.sessionId === "a")).toBeUndefined();
  });

  it("takeEntry → createEntry → adoptEntry → reactivate re-establishes the active session", () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));
    reg.takeEntry("a");
    const entry = reg.createEntry(makeSession("a2"), { sessionPath: "" });
    reg.adoptEntry(entry);
    reg.retargetTabs("a", "a2");
    reg.reactivate("a2");
    expect(reg.activeSessionId).toBe("a2");
    expect(reg.sessionRegistry.has("a2")).toBe(true);
  });
});

describe("SessionTabRegistry — retireEntry (B4-2 /resume replacement)", () => {
  it("resume replacement: after replaceTabSession repoints the tab, retireEntry drops the old registry entry", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("old"));
    const oldCtx = t.uiContexts.find((c) => c.sessionId === "old")!;
    reg.activateSession(makeSession("new"));
    reg.replaceTabSession("old");
    await reg.retireEntry("old");

    expect(reg.sessionRegistry.has("old")).toBe(false);
    expect(t.dropSessionState).toHaveBeenCalledWith("old");
    expect(oldCtx.dispose).toHaveBeenCalledTimes(1);
    expect(reg.sessionRegistry.has("new")).toBe(true);
    expect(reg.tabs).toHaveLength(1);
    expect(reg.tabs[0]!.sessionId).toBe("new");
  });

  it('repeated resume: a second replacement retires the previous entry ("new") when "r2" swaps in', async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("old"));
    reg.activateSession(makeSession("new"));
    reg.replaceTabSession("old");
    await reg.retireEntry("old");

    reg.activateSession(makeSession("r2"));
    reg.replaceTabSession("new");
    await reg.retireEntry("new");

    expect(reg.sessionRegistry.has("new")).toBe(false);
    expect(reg.sessionRegistry.has("r2")).toBe(true);
    expect(reg.tabs).toHaveLength(1);
  });

  it("active-guard: retireEntry is a no-op on the currently-active entry", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));

    await reg.retireEntry("a");

    expect(reg.sessionRegistry.has("a")).toBe(true);
    expect(t.dropSessionState).not.toHaveBeenCalled();
  });

  it("closes only the replaced session, once, with reason resume and the file the tab moved to", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const oldSession = makeSession("old");
    const newSession = makeSession("new");
    reg.registerNewTab(oldSession);
    reg.activateSession(newSession);
    reg.replaceTabSession("old");

    await reg.retireEntry("old", "/path/to/new.jsonl");

    expect(t.closeSession.mock.calls).toEqual([[oldSession, "resume", "/path/to/new.jsonl"]]);
  });

  it("aborts a streaming replaced session before closing it", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const oldSession = makeSession("old", { isStreaming: true });
    reg.registerNewTab(oldSession);
    reg.activateSession(makeSession("new"));
    reg.replaceTabSession("old");

    await reg.retireEntry("old");

    expect(oldSession.abort).toHaveBeenCalledTimes(1);
    expect(t.closeSession).toHaveBeenCalledTimes(1);
    expect(oldSession.abort.mock.invocationCallOrder[0]).toBeLessThan(
      t.closeSession.mock.invocationCallOrder[0]!,
    );
  });

  it("does not close the active session", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));

    await reg.retireEntry("a");

    expect(reg.sessionRegistry.has("a")).toBe(true);
    expect(t.closeSession).not.toHaveBeenCalled();
  });

  it("does not close anything for a session that has no registry entry", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a"));

    await reg.retireEntry("unregistered");

    expect(t.dropSessionState).not.toHaveBeenCalled();
    expect(t.closeSession).not.toHaveBeenCalled();
  });

  it("keeps a session that becomes active again while its retirement waits for the abort, without closing it", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const gate = deferred();
    const oldSession = makeSession("old", { isStreaming: true });
    oldSession.abort.mockImplementation(() => gate.promise);
    reg.registerNewTab(oldSession);
    reg.activateSession(makeSession("new"));
    reg.replaceTabSession("old");

    const retiring = reg.retireEntry("old");
    reg.activateSession(oldSession);
    gate.resolve();
    await retiring;

    expect(reg.activeSessionId).toBe("old");
    expect(reg.sessionRegistry.has("old")).toBe(true);
    expect(t.closeSession).not.toHaveBeenCalled();
    expect(t.dropSessionState).not.toHaveBeenCalled();
  });
});

describe("SessionTabRegistry — tab helpers", () => {
  it("findOpenTabByPath normalizes and ignores empty paths", () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const p = path.join(os.tmpdir(), "pi-reg-find.jsonl");
    reg.registerNewTab(makeSession("a", { sessionFile: p }), { sessionPath: p });
    expect(reg.findOpenTabByPath(p)?.sessionId).toBe("a");
    expect(reg.findOpenTabByPath("")).toBeUndefined();
    expect(reg.findOpenTabByPath(path.join(os.tmpdir(), "nope.jsonl"))).toBeUndefined();
  });

  it("saveTabs backfills sessionPath from the entry's session file and persists TAB keys", async () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    reg.registerNewTab(makeSession("a", { sessionFile: "/tmp/a.jsonl" }), { sessionPath: "" });
    await reg.saveTabs();
    const stored = t.store.get("pi.openTabs.v1") as any[];
    expect(stored.find((tab) => tab.sessionId === "a")?.sessionPath).toBe("/tmp/a.jsonl");
    expect(t.store.has("pi.activeTabId.v1")).toBe(true);
  });
});

describe("SessionTabRegistry — renameTabFromUser (dashboard name sync)", () => {
  it("hydrated tab with an existing file: setSessionName + dashboard notify", () => {
    const file = path.join(os.tmpdir(), `pi-reg-rename-hyd-${Date.now()}.jsonl`);
    fs.writeFileSync(file, "{}\n");
    try {
      const t = makeHost();
      const reg = new SessionTabRegistry(t.host);
      const session = makeSession("a", { sessionFile: file });
      reg.registerNewTab(session, { sessionPath: file });
      reg.renameTabFromUser("a", "  New Name  ");
      expect(session.setSessionName).toHaveBeenCalledWith("New Name");
      expect(h.openPaths).toHaveLength(0);
      expect(t.notifySessionRenamed).toHaveBeenCalledWith(file, "New Name");
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it("empty tab (file not yet on disk): setSessionName in-memory, no notify, no orphan open (Cause C / Change 4)", () => {
    const t = makeHost();
    const reg = new SessionTabRegistry(t.host);
    const missing = path.join(os.tmpdir(), `pi-reg-rename-empty-${Date.now()}.jsonl`);
    const session = makeSession("a", { sessionFile: missing });
    reg.registerNewTab(session, { sessionPath: "" });
    reg.renameTabFromUser("a", "Named Before Send");
    expect(session.setSessionName).toHaveBeenCalledWith("Named Before Send");
    expect(t.notifySessionRenamed).not.toHaveBeenCalled();
    expect(h.openPaths).toHaveLength(0);
  });

  it("un-hydrated tab (restored, never switched): persist via open+appendSessionInfo + notify (Cause B / Change 1)", async () => {
    const file1 = path.join(os.tmpdir(), `pi-reg-rename-h1-${Date.now()}.jsonl`);
    const file2 = path.join(os.tmpdir(), `pi-reg-rename-h2-${Date.now()}.jsonl`);
    fs.writeFileSync(file1, "{}\n");
    fs.writeFileSync(file2, "{}\n");
    try {
      const t = makeHost([
        { tabId: "t1", sessionId: "s1", sessionPath: file1, name: "One" },
        { tabId: "t2", sessionId: "s2", sessionPath: file2, name: "Two" },
      ]);
      const reg = new SessionTabRegistry(t.host);
      const restored = makeSession("restored");
      reg.activateSession(restored);
      reg.restoreTabsOrInit(restored, reg.restoreTarget());
      expect(reg.sessionRegistry.has("s2")).toBe(false);
      h.openPaths = [];
      h.appended = [];
      t.notifySessionRenamed.mockClear();

      reg.renameTabFromUser("s2", "Renamed BG");

      expect(h.appended).toEqual([{ path: file2, name: "Renamed BG" }]);
      expect(t.notifySessionRenamed).toHaveBeenCalledWith(file2, "Renamed BG");
    } finally {
      fs.rmSync(file1, { force: true });
      fs.rmSync(file2, { force: true });
    }
  });

  it("un-hydrated fallback failure: warns, keeps the tab-name cache, does not notify (M1)", async () => {
    const file1 = path.join(os.tmpdir(), `pi-reg-rename-f1-${Date.now()}.jsonl`);
    const file2 = path.join(os.tmpdir(), `pi-reg-rename-f2-${Date.now()}.jsonl`);
    fs.writeFileSync(file1, "{}\n");
    fs.writeFileSync(file2, "{}\n");
    try {
      const t = makeHost([
        { tabId: "t1", sessionId: "s1", sessionPath: file1, name: "One" },
        { tabId: "t2", sessionId: "s2", sessionPath: file2, name: "Two" },
      ]);
      const reg = new SessionTabRegistry(t.host);
      const restored = makeSession("restored");
      reg.activateSession(restored);
      reg.restoreTabsOrInit(restored, reg.restoreTarget());
      t.notifySessionRenamed.mockClear();
      h.openThrows = true;

      reg.renameTabFromUser("s2", "Will Fail");

      expect(vscode.window.showWarningMessage).toHaveBeenCalled();
      expect(t.notifySessionRenamed).not.toHaveBeenCalled();
      expect(reg.tabs.find((tab) => tab.sessionId === "s2")?.name).toBe("Will Fail");
    } finally {
      fs.rmSync(file1, { force: true });
      fs.rmSync(file2, { force: true });
    }
  });
});

describe("pickRestoreTarget", () => {
  const tabs = [
    { tabId: "t-empty", sessionId: "e", sessionPath: "", name: "Empty" },
    { tabId: "t-gone", sessionId: "g", sessionPath: "/path/to/gone.jsonl", name: "Gone" },
    { tabId: "t-a", sessionId: "a", sessionPath: "/path/to/a.jsonl", name: "A" },
    { tabId: "t-b", sessionId: "b", sessionPath: "/path/to/b.jsonl", name: "B" },
  ];
  const exists = (p: string) => p !== "/path/to/gone.jsonl";

  it("targets the saved active tab and keeps only the file-backed tabs", () => {
    const target = pickRestoreTarget(tabs, "t-b", exists);
    expect(target?.tab.tabId).toBe("t-b");
    expect(target?.fileBacked.map((t) => t.tabId)).toEqual(["t-a", "t-b"]);
  });

  it("targets the first file-backed tab when the saved active tab is not file-backed or not saved", () => {
    expect(pickRestoreTarget(tabs, "t-gone", exists)?.tab.tabId).toBe("t-a");
    expect(pickRestoreTarget(tabs, "t-empty", exists)?.tab.tabId).toBe("t-a");
    expect(pickRestoreTarget(tabs, "", exists)?.tab.tabId).toBe("t-a");
  });

  it("has no target when no saved tab is file-backed", () => {
    expect(pickRestoreTarget(tabs.slice(0, 2), "t-empty", exists)).toBeUndefined();
    expect(pickRestoreTarget([], "", exists)).toBeUndefined();
  });
});

describe("SessionTabRegistry — restoreTabsOrInit", () => {
  it("points the restored tab at the first session, keeps the other file-backed tabs unloaded, and closes nothing", async () => {
    const other = path.join(os.tmpdir(), `pi-reg-restore-other-${process.pid}-${Date.now()}.jsonl`);
    const saved = path.join(os.tmpdir(), `pi-reg-restore-saved-${process.pid}-${Date.now()}.jsonl`);
    fs.writeFileSync(other, "{}\n");
    fs.writeFileSync(saved, "{}\n");
    try {
      const t = makeHost([
        { tabId: "tab-empty", sessionId: "empty", sessionPath: "", name: "Empty" },
        { tabId: "tab-other", sessionId: "other", sessionPath: other, name: "Other" },
        { tabId: "tab-saved", sessionId: "saved", sessionPath: saved, name: "Saved" },
      ]);
      t.store.set("pi.activeTabId.v1", "tab-saved");
      const reg = new SessionTabRegistry(t.host);
      const target = reg.restoreTarget();
      expect(target?.tab.tabId).toBe("tab-saved");
      const restored = makeSession("restored", { sessionName: "Restored", sessionFile: saved });
      reg.activateSession(restored);

      reg.restoreTabsOrInit(restored, target);

      expect(reg.activeSessionId).toBe("restored");
      expect(reg.tabs.map((tab) => [tab.tabId, tab.sessionId, tab.name])).toEqual([
        ["tab-other", "other", "Other"],
        ["tab-saved", "restored", "Restored"],
      ]);
      expect([...reg.sessionRegistry.keys()]).toEqual(["restored"]);
      expect(h.fromServicesCalls).toBe(0);
      expect(h.openPaths).toEqual([]);
      expect(t.closeSession).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(t.store.get("pi.activeTabId.v1")).toBe("tab-saved"));
    } finally {
      fs.rmSync(other, { force: true });
      fs.rmSync(saved, { force: true });
    }
  });

  it("starts over with the fresh session's one tab when no saved tab is file-backed", async () => {
    const t = makeHost([
      { tabId: "tab-empty", sessionId: "empty", sessionPath: "", name: "Empty" },
    ]);
    const reg = new SessionTabRegistry(t.host);
    const target = reg.restoreTarget();
    expect(target).toBeUndefined();
    const fresh = makeSession("fresh");
    reg.activateSession(fresh);

    reg.restoreTabsOrInit(fresh, target);

    await vi.waitFor(() => expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["fresh"]));
    expect(reg.activeSessionId).toBe("fresh");
    expect(t.closeSession).not.toHaveBeenCalled();
  });

  it("drops the saved tabs for the fresh session's one tab when the target could not be opened", async () => {
    const file = path.join(os.tmpdir(), `pi-reg-restore-fail-${process.pid}-${Date.now()}.jsonl`);
    fs.writeFileSync(file, "{}\n");
    try {
      const t = makeHost([
        { tabId: "tab-saved", sessionId: "saved", sessionPath: file, name: "Saved" },
      ]);
      const reg = new SessionTabRegistry(t.host);
      expect(reg.restoreTarget()?.tab.tabId).toBe("tab-saved");
      const fresh = makeSession("fresh");
      reg.activateSession(fresh);

      reg.restoreTabsOrInit(fresh, undefined);

      await vi.waitFor(() => expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["fresh"]));
      expect(reg.activeSessionId).toBe("fresh");
      expect(t.closeSession).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});

describe("SessionTabRegistry — openTabInBackground (a session opened for the browser's start URL)", () => {
  const files: string[] = [];

  function sessionFile(label: string): string {
    const file = path.join(
      os.tmpdir(),
      `pi-reg-background-${label}-${process.pid}-${Date.now()}-${files.length}.jsonl`,
    );
    fs.writeFileSync(file, "{}\n");
    files.push(file);
    return file;
  }

  afterEach(() => {
    for (const file of files.splice(0)) fs.rmSync(file, { force: true });
  });

  function withActiveTab(): { t: Tracked; reg: InstanceType<typeof SessionTabRegistry> } {
    const t = makeHost([{ tabId: "tab-x", sessionId: "x", sessionPath: "", name: "X" }]);
    const reg = new SessionTabRegistry(t.host);
    reg.activateSession(makeSession("x"));
    return { t, reg };
  }

  it("adds a tab at the end of the strip and loads the session there, leaving the active session", async () => {
    const { reg } = withActiveTab();
    const file = sessionFile("p");
    h.fromServicesQueue.push(makeSession("p"));

    const tabId = await reg.openTabInBackground({
      id: "p",
      path: file,
      firstMessage: "Explain the build output",
    });

    expect(tabId).toBeDefined();
    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["x", "p"]);
    expect(reg.tabs[1]).toMatchObject({ tabId, sessionPath: file, name: "Explain th" });
    expect(reg.sessionRegistry.has("p")).toBe(true);
    expect(reg.activeSessionId).toBe("x");
  });

  it("names the tab after the session's name when it has one", async () => {
    const { reg } = withActiveTab();
    h.fromServicesQueue.push(makeSession("p"));

    await reg.openTabInBackground({
      id: "p",
      path: sessionFile("p"),
      name: "Release notes",
      firstMessage: "x",
    });

    expect(reg.tabs[1]?.name).toBe("Release notes");
  });

  it("gives the tab the session already has, by id or by path, and loads nothing twice", async () => {
    const { reg } = withActiveTab();
    const file = sessionFile("p");
    h.fromServicesQueue.push(makeSession("p"));

    const first = await reg.openTabInBackground({ id: "p", path: file, firstMessage: "" });
    const again = await reg.openTabInBackground({ id: "p", path: file, firstMessage: "" });
    const byPath = await reg.openTabInBackground({ id: "other-id", path: file, firstMessage: "" });

    expect(again).toBe(first);
    expect(byPath).toBe(first);
    expect(reg.tabs).toHaveLength(2);
    expect(h.fromServicesCalls).toBe(1);
  });

  it("gives the tab a resume is adding, when the session is registered before its tab is", async () => {
    const { reg } = withActiveTab();
    let resolvePath: (p: string | null) => void = () => {};
    vi.spyOn(reg, "getSessionPathById").mockImplementation(
      () => new Promise<string | null>((resolve) => (resolvePath = resolve)),
    );
    const file = sessionFile("p");
    reg.activateSession(makeSession("p"));
    reg.addCurrentSessionToTabs();

    const opening = reg.openTabInBackground({ id: "p", path: file, firstMessage: "Hello there" });
    await Promise.resolve();
    resolvePath(file);
    const tabId = await opening;

    const tabsOfP = reg.tabs.filter((tab) => tab.sessionId === "p");
    expect(tabsOfP).toHaveLength(1);
    expect(tabId).toBe(tabsOfP[0]!.tabId);
    expect(h.fromServicesCalls).toBe(0);
  });

  it("closes the tab it added when the session cannot be loaded", async () => {
    const { t, reg } = withActiveTab();
    const missing = path.join(os.tmpdir(), `pi-reg-background-missing-${process.pid}.jsonl`);

    const tabId = await reg.openTabInBackground({ id: "p", path: missing, firstMessage: "" });

    expect(tabId).toBeUndefined();
    expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["x"]);
    expect(reg.activeSessionId).toBe("x");
    expect(t.newSession).not.toHaveBeenCalled();
  });

  it("closes the tab it added through the tab's own close when the user switched to it while it loaded", async () => {
    const { t, reg } = withActiveTab();
    const file = sessionFile("p");
    const gate = deferred();
    h.gate = gate.promise;
    h.fromServicesQueue.push(undefined, makeSession("p"));

    const opening = reg.openTabInBackground({ id: "p", path: file, firstMessage: "" });
    await vi.waitFor(() => expect(h.fromServicesCalls).toBe(1));
    const switching = reg.handleTabSwitch("p", file);
    gate.resolve();
    const tabId = await opening;
    await switching;
    await vi.waitFor(() => expect(reg.tabs.map((tab) => tab.sessionId)).toEqual(["x"]));

    expect(tabId).toBeUndefined();
    expect(reg.tabs.some((tab) => tab.sessionId === reg.activeSessionId)).toBe(true);
    expect(reg.sessionRegistry.has("p")).toBe(false);
    expect(t.newSession).not.toHaveBeenCalled();
  });
});
