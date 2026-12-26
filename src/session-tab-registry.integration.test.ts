import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import "./vscode-platform.ts";

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
  },
  workspace: { getConfiguration: () => ({ get: () => undefined }) },
}));

import {
  type AgentSession,
  type EventBusController,
  type ExtensionAPI,
  type ExtensionFactory,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSessionFromServices,
  createEventBus,
} from "@earendil-works/pi-coding-agent";
import {
  InMemoryCredentialStore,
  registerSessionResourceCleanup,
  type Usage,
} from "@earendil-works/pi-ai";
import { SessionTabRegistry } from "./session-tab-registry.ts";
import type { SessionTabRegistryHost } from "./session-tab-registry.ts";
import { buildOwner, type SessionServicesOwner } from "./main-session-services.ts";
import { StudioWebTools } from "./web-tools-host.ts";

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function writeRealSession(cwd: string, label: string): SessionManager {
  const sm = SessionManager.create(cwd);
  sm.newSession();
  sm.appendMessage({
    role: "user",
    content: [{ type: "text", text: `hello from ${label}` }],
    timestamp: Date.now(),
  });
  sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: `reply from ${label}` }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "test-model",
    usage: ZERO_USAGE,
    stopReason: "stop",
    timestamp: Date.now(),
  });
  return sm;
}

function makeDoubleSession(sessionId: string, name: string): unknown {
  return {
    sessionId,
    sessionName: name,
    isStreaming: false,
    subscribe: () => () => {},
    bindExtensions: async () => {},
  };
}

function makeHost(
  cwd: string,
  tabs: { tabId: string; sessionId: string; sessionPath: string; name: string }[],
): { host: SessionTabRegistryHost; dropSessionState: ReturnType<typeof vi.fn> } {
  const store = new Map<string, unknown>();
  store.set("pi.openTabs.v1", tabs);
  const dropSessionState = vi.fn();
  const host: SessionTabRegistryHost = {
    postEvent: () => {},
    pushState: () => {},
    pushMessages: () => {},
    pushSystemPrompt: () => {},
    pushCommandList: () => {},
    restoreProjectFromState: () => {},
    clearExtensionUiState: () => {},
    replayExtensionUiState: () => {},
    servicesReady: true,
    sessionCwd: cwd,
    getConfiguredSessionDir: () => undefined,
    createSession: async (sessionManager) =>
      (await createAgentSessionFromServices({ services: {} as any, sessionManager })).session,
    closeSession: async () => {},
    workspaceState: {
      get: (k: string, d: unknown) => (store.has(k) ? store.get(k) : d),
      update: async (k: string, v: unknown) => {
        store.set(k, v);
      },
    } as any,
    buildSessionUiContext: () => ({ dispose: () => {} }) as any,
    buildCommandContextActions: () => ({}) as any,
    createSessionSubscriber: () => () => {},
    onEntryActivated: () => {},
    resolveModel: async () => undefined,
    newSession: async () => {},
    dropSessionState,
    notifySessionRenamed: () => {},
    syncSurfaceTitles: () => {},
  };
  return { host, dropSessionState };
}

describe("SessionTabRegistry.replaceTabSession real disk round trip (X-1)", () => {
  let savedAgentDir: string | undefined;
  let agentDir: string;
  let cwd: string;

  beforeEach(() => {
    savedAgentDir = process.env.PI_CODING_AGENT_DIR;
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
    agentDir = mkdtempSync(join(tmpdir(), "pi-studio-x1-agentdir-"));
    cwd = mkdtempSync(join(tmpdir(), "pi-studio-x1-cwd-"));
    process.env.PI_CODING_AGENT_DIR = agentDir;
  });

  afterEach(() => {
    if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  });

  it("X-1: replaceTabSession backfills a resumed tab's sessionPath through a genuine on-disk SessionManager round trip, retireEntry drops the superseded registry entry exactly once, and the same backfill leaves a tab's sessionPath empty when the new session has no file on disk", async () => {
    const smA = writeRealSession(cwd, "A");
    const idA = smA.getSessionId();

    const smB = writeRealSession(cwd, "B");
    const idB = smB.getSessionId();
    const pathB = smB.getSessionFile();

    const { host, dropSessionState } = makeHost(cwd, [
      { tabId: "tab-a", sessionId: idA, sessionPath: "", name: "A" },
      { tabId: "tab-c", sessionId: "prev-c", sessionPath: "", name: "C" },
    ]);
    const registry = new SessionTabRegistry(host);

    registry.activateSession(makeDoubleSession(idA, "A") as any);
    registry.activateSession(makeDoubleSession(idB, "B") as any);
    registry.replaceTabSession(idA);

    await vi.waitFor(() => {
      const tab = registry.tabs.find((t) => t.tabId === "tab-a");
      if (!tab || tab.sessionPath === "") throw new Error("pending");
    });

    const tabA = registry.tabs.find((t) => t.tabId === "tab-a");
    expect(tabA?.sessionId).toBe(idB);
    expect(tabA?.sessionPath).toBe(pathB);

    await registry.retireEntry(idA);
    expect(dropSessionState).toHaveBeenCalledTimes(1);
    expect(dropSessionState).toHaveBeenCalledWith(idA);

    registry.activateSession(makeDoubleSession("nonexistent-on-disk", "fake") as any);
    registry.replaceTabSession("prev-c");
    await new Promise((resolve) => setTimeout(resolve, 200));

    const tabC = registry.tabs.find((t) => t.tabId === "tab-c");
    expect(tabC?.sessionId).toBe("nonexistent-on-disk");
    expect(tabC?.sessionPath).toBe("");
  });
});

describe("SessionTabRegistry with each session on services of its own", () => {
  let savedAgentDir: string | undefined;
  let agentDir: string;
  let cwd: string;
  let built: Built[];
  let owners: Map<AgentSession, SessionServicesOwner>;
  let cleanupSpy: Mock<(sessionId?: string) => void>;
  let unregisterCleanup: () => void;
  let sessionA: AgentSession;
  let sessionB: AgentSession;
  let registry: SessionTabRegistry;
  let host: SessionTabRegistryHost;

  interface Built {
    pi: ExtensionAPI;
    bus: EventBusController;
    probe: Mock<(data: unknown) => void>;
    shutdown: Mock<(event: { reason: string; targetSessionFile?: string }) => void>;
  }

  function ownedHost(
    tabs: { tabId: string; sessionId: string; sessionPath: string; name: string }[],
  ): SessionTabRegistryHost {
    const base = makeHost(cwd, tabs).host;
    return {
      ...base,
      servicesReady: true,
      createSession: async (sessionManager, sessionStartEvent) => {
        const record = {} as Built;
        const bus = createEventBus();
        const probe: ExtensionFactory = (pi) => {
          record.pi = pi;
          record.bus = bus;
          record.probe = vi.fn<(data: unknown) => void>();
          record.shutdown = vi.fn();
          pi.events.on("probe", record.probe);
          pi.on("session_shutdown", record.shutdown);
        };
        const owner = await buildOwner(
          {
            cwd,
            projectTrusted: false,
            settingsManager: SettingsManager.inMemory(),
            modelRuntime: await ModelRuntime.create({
              credentials: new InMemoryCredentialStore(),
              modelsPath: null,
              refreshOnCreate: false,
            }),
            generation: 1,
          },
          {
            webTools: new StudioWebTools(),
            extensionFactories: () => [probe],
            loaderOptions: () => ({ noExtensions: true, eventBus: bus }),
            resourceLoaderReloadOptions: () => undefined,
            snapshotToggles: () => ({}),
          },
        );
        const { session } = await createAgentSessionFromServices({
          services: owner.services,
          sessionManager,
          ...(sessionStartEvent ? { sessionStartEvent } : {}),
        });
        owner.attach(session);
        owners.set(session, owner);
        built.push(record);
        return session;
      },
      closeSession: (session, reason, targetSessionFile) =>
        owners.get(session)?.close(reason, targetSessionFile) ?? Promise.resolve(),
    };
  }

  async function settledClose(session: AgentSession): Promise<void> {
    await owners.get(session)?.close("quit");
  }

  function runtimeOf(session: AgentSession) {
    return owners.get(session)!.services.resourceLoader.getExtensions().runtime;
  }

  beforeEach(async () => {
    savedAgentDir = process.env.PI_CODING_AGENT_DIR;
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
    agentDir = mkdtempSync(join(tmpdir(), "pi-studio-owned-agentdir-"));
    cwd = mkdtempSync(join(tmpdir(), "pi-studio-owned-cwd-"));
    process.env.PI_CODING_AGENT_DIR = agentDir;
    built = [];
    owners = new Map();
    cleanupSpy = vi.fn<(sessionId?: string) => void>();
    unregisterCleanup = registerSessionResourceCleanup(cleanupSpy);
    host = ownedHost([]);
    sessionA = await host.createSession(SessionManager.inMemory(cwd));
    sessionB = await host.createSession(SessionManager.inMemory(cwd));
    const binds = [vi.spyOn(sessionA, "bindExtensions"), vi.spyOn(sessionB, "bindExtensions")];
    registry = new SessionTabRegistry(host);
    registry.registerNewTab(sessionA);
    registry.registerNewTab(sessionB);
    await Promise.all(binds.flatMap((spy) => spy.mock.results.map((r) => r.value)));
  });

  afterEach(() => {
    unregisterCleanup();
    if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  });

  it("gives each session its own extension instances and runtime", () => {
    expect(built).toHaveLength(2);
    expect(built[0]!.pi).not.toBe(built[1]!.pi);
    expect(runtimeOf(sessionA)).not.toBe(runtimeOf(sessionB));
  });

  it("closing a tab runs the registered provider cleanup for that session id only, once", async () => {
    await registry.teardownTab(sessionA.sessionId);
    await settledClose(sessionA);
    expect(cleanupSpy.mock.calls).toEqual([[sessionA.sessionId]]);
  });

  it("closing a tab delivers session_shutdown with reason quit once to the closed session's extensions only", async () => {
    await registry.teardownTab(sessionA.sessionId);
    await settledClose(sessionA);
    expect(built[0]!.shutdown).toHaveBeenCalledTimes(1);
    expect(built[0]!.shutdown.mock.calls[0]![0]).toMatchObject({
      type: "session_shutdown",
      reason: "quit",
    });
    expect(built[1]!.shutdown).not.toHaveBeenCalled();
  });

  it("closing a tab disposes its session, making its own captured api stale, and leaves the other tab's runtime and captured api usable", async () => {
    await registry.teardownTab(sessionA.sessionId);
    await settledClose(sessionA);
    expect(() => runtimeOf(sessionA).assertActive()).toThrow();
    expect(() => built[0]!.pi.events.emit("ping", 1)).toThrow();
    expect(() => runtimeOf(sessionB).assertActive()).not.toThrow();
    expect(() => built[1]!.pi.events.emit("ping", 1)).not.toThrow();
  });

  it("closing a tab unsubscribes the closed session's event-bus subscriptions and keeps the other's delivering", async () => {
    await registry.teardownTab(sessionA.sessionId);
    await settledClose(sessionA);
    built[0]!.bus.emit("probe", 1);
    built[1]!.bus.emit("probe", 2);
    expect(built[0]!.probe).not.toHaveBeenCalled();
    expect(built[1]!.probe.mock.calls).toEqual([[2]]);
  });

  it("disposing one session leaves the other session's runtime and captured api usable", () => {
    sessionB.dispose();
    expect(() => runtimeOf(sessionB).assertActive()).toThrow();
    expect(() => runtimeOf(sessionA).assertActive()).not.toThrow();
    expect(() => built[0]!.pi.events.emit("ping", 1)).not.toThrow();
  });

  it("emitting session_shutdown on a session's runner does reach the extension handler", async () => {
    await sessionA.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    expect(built[0]!.shutdown).toHaveBeenCalledTimes(1);
  });

  function watchBinds() {
    const spy = vi.spyOn(Object.getPrototypeOf(sessionA) as AgentSession, "bindExtensions");
    return { spy, settled: () => Promise.all(spy.mock.results.map((r) => r.value)) };
  }

  it("retiring a replaced session's entry closes it with reason resume and the file the tab moved to, and leaves the replacement and the other tab usable", async () => {
    const binds = watchBinds();
    let replacement: AgentSession;
    try {
      replacement = await host.createSession(SessionManager.inMemory(cwd));
      registry.activateSession(replacement);
      registry.replaceTabSession(sessionA.sessionId);
      await registry.retireEntry(sessionA.sessionId, "/path/to/replacement.jsonl");
      await settledClose(sessionA);
      await binds.settled();
      expect(registry.sessionRegistry.has(sessionA.sessionId)).toBe(false);
      expect(registry.sessionRegistry.has(replacement.sessionId)).toBe(true);
    } finally {
      binds.spy.mockRestore();
    }
    expect(cleanupSpy.mock.calls).toEqual([[sessionA.sessionId]]);
    expect(built[0]!.shutdown.mock.calls[0]![0]).toMatchObject({
      reason: "resume",
      targetSessionFile: "/path/to/replacement.jsonl",
    });
    expect(built[1]!.shutdown).not.toHaveBeenCalled();
    expect(built[2]!.shutdown).not.toHaveBeenCalled();
    expect(() => runtimeOf(replacement).assertActive()).not.toThrow();
    expect(() => runtimeOf(sessionB).assertActive()).not.toThrow();
  });

  it("restoring a saved tab opens its file on one services build of its own, closes no session, and leaves the restored session usable", async () => {
    const saved = writeRealSession(cwd, "saved");
    const savedPath = saved.getSessionFile()!;
    expect(existsSync(savedPath)).toBe(true);
    const binds = watchBinds();
    let restored: AgentSession;
    let restoring: SessionTabRegistry;
    try {
      const restoreHost = ownedHost([
        { tabId: "tab-empty", sessionId: "empty", sessionPath: "", name: "Empty" },
        {
          tabId: "tab-saved",
          sessionId: saved.getSessionId(),
          sessionPath: savedPath,
          name: "Saved",
        },
      ]);
      restoring = new SessionTabRegistry(restoreHost);
      const target = restoring.restoreTarget();
      expect(target?.tab.tabId).toBe("tab-saved");
      restored = await restoreHost.createSession(
        SessionManager.open(target!.tab.sessionPath, undefined, cwd),
      );
      restoring.activateSession(restored);

      restoring.restoreTabsOrInit(restored, target);
      await binds.settled();

      expect(restored.sessionId).toBe(saved.getSessionId());
      expect(restoring.activeSessionId).toBe(saved.getSessionId());
      expect(restoring.tabs.map((tab) => tab.tabId)).toEqual(["tab-saved"]);
      expect([...restoring.sessionRegistry.keys()]).toEqual([saved.getSessionId()]);
      expect(cleanupSpy).not.toHaveBeenCalled();
      expect(() => runtimeOf(restored).assertActive()).not.toThrow();
    } finally {
      binds.spy.mockRestore();
    }
    expect(built).toHaveLength(3);
    const restoredBuilt = built[2]!;
    expect(restoredBuilt.shutdown).not.toHaveBeenCalled();
    expect(() => restoredBuilt.pi.events.emit("ping", 1)).not.toThrow();
  });

  it("closing a tab whose session file is still being opened closes the opened session without binding it", async () => {
    const saved = writeRealSession(cwd, "saved");
    const savedId = saved.getSessionId();
    const savedPath = saved.getSessionFile()!;
    expect(existsSync(savedPath)).toBe(true);
    const binds = watchBinds();
    try {
      const switchHost = ownedHost([
        { tabId: "tab-saved", sessionId: savedId, sessionPath: savedPath, name: "Saved" },
      ]);
      const live = await switchHost.createSession(SessionManager.inMemory(cwd));
      const switching = new SessionTabRegistry(switchHost);
      switching.activateSession(live);

      const pending = switching.handleTabSwitch(savedId, savedPath);
      await switching.teardownTab(savedId);
      await pending;
      await binds.settled();

      expect(switching.activeSessionId).toBe(live.sessionId);
      expect(switching.sessionRegistry.has(savedId)).toBe(false);
      expect(switching.tabs).toHaveLength(0);
      expect(binds.spy).toHaveBeenCalledTimes(1);
      const opened = [...owners.keys()].find((session) => session.sessionId === savedId)!;
      await settledClose(opened);
      expect(() => runtimeOf(opened).assertActive()).toThrow();
      expect(cleanupSpy.mock.calls).toEqual([[savedId]]);
      expect(() => runtimeOf(live).assertActive()).not.toThrow();
    } finally {
      binds.spy.mockRestore();
    }
  });
});
