import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

vi.mock("vscode", () => ({
  window: {
    showErrorMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showQuickPick: vi.fn(),
    createQuickPick: vi.fn(),
  },
  workspace: { getConfiguration: vi.fn(() => ({ update: vi.fn() })) },
  env: { openExternal: vi.fn() },
  Uri: { parse: vi.fn() },
  ConfigurationTarget: { Global: 1 },
}));

await import("./vscode-platform.ts");
const { AuthModelController } = await import("./auth-model-controller.ts");
import type { AuthModelHost } from "./auth-model-controller.ts";

const vscode = (await import("vscode")) as unknown as {
  window: {
    showQuickPick: ReturnType<typeof vi.fn>;
    createQuickPick: ReturnType<typeof vi.fn>;
    showErrorMessage: ReturnType<typeof vi.fn>;
    showInformationMessage: ReturnType<typeof vi.fn>;
  };
  workspace: { getConfiguration: ReturnType<typeof vi.fn> };
};

function makeHost(overrides: Partial<Record<keyof AuthModelHost, unknown>> = {}) {
  const posted: any[] = [];
  const host = {
    postEvent: (_t: any, e: any) => posted.push(e),
    activeEntry: undefined,
    sessionRegistry: new Map(),
    workspaceState: { get: () => undefined, update: async () => {}, keys: () => [] },
    pushState: vi.fn(),
    pushMessages: vi.fn(),
    pushTabs: vi.fn(),
    modelRuntime: undefined,
    modelRegistry: undefined,
    activeSession: undefined,
    ensureSession: vi.fn(async () => {}),
    saveSettingsToCurrentTab: vi.fn(),
    inputViaWebView: vi.fn(),
    ...overrides,
  } as unknown as AuthModelHost;
  return { host, posted };
}

describe("pushAuthStatus", () => {
  it("classifies each provider (api_key / oauth / env / none) and flags oauth availability", async () => {
    const modelRuntime = {
      getProviders: () => [
        { id: "openai", auth: {} },
        { id: "anthropic", auth: { oauth: {} } },
        { id: "groq", auth: {} },
      ],
      getProviderAuthStatus: (p: string) =>
        p === "groq"
          ? { configured: true, source: "environment" }
          : { configured: true, source: "stored" },
      isUsingOAuth: (p: string) => p === "anthropic",
      listCredentials: async () => [
        { providerId: "openai", type: "api_key" },
        { providerId: "anthropic", type: "oauth" },
      ],
    };
    const { host, posted } = makeHost({ modelRuntime });
    await new AuthModelController(host).pushAuthStatus();

    expect(posted).toHaveLength(1);
    expect(posted[0].kind).toBe("auth_providers");
    expect(posted[0].open).toBe(false);
    const byProvider = Object.fromEntries(posted[0].providers.map((p: any) => [p.provider, p]));
    expect(byProvider.openai).toMatchObject({ authType: "api_key", oauthAvailable: false });
    expect(byProvider.anthropic).toMatchObject({ authType: "oauth", oauthAvailable: true });
    expect(byProvider.groq).toMatchObject({ authType: "env", oauthAvailable: false });
  });

  it("maps every AuthStatus.source to authType / removable / sourceLabel / unresolved", async () => {
    const bySource: Record<string, { configured: boolean; source?: string; label?: string }> = {
      "p-stored": { configured: true, source: "stored" },
      "p-stored-oauth": { configured: true, source: "stored" },
      "p-stored-unresolved": { configured: false, source: "stored" },
      "p-stale-stored": { configured: false, source: "stored" },
      "p-runtime": { configured: true, source: "runtime" },
      "p-env": { configured: true, source: "environment", label: "FOO_API_KEY" },
      "p-json-key": { configured: true, source: "models_json_key" },
      "p-json-cmd": { configured: true, source: "models_json_command" },
      "p-fallback": { configured: true, source: "fallback" },
      "p-unset": { configured: false },
    };
    const modelRuntime = {
      getProviders: () => Object.keys(bySource).map((id) => ({ id, auth: { apiKey: {} } })),
      getProviderAuthStatus: (p: string) => bySource[p],
      isUsingOAuth: (p: string) => p === "p-stored-oauth",
      listCredentials: async () => [
        { providerId: "p-stored", type: "api_key" },
        { providerId: "p-stored-oauth", type: "oauth" },
        { providerId: "p-stored-unresolved", type: "api_key" },
      ],
    };
    const { host, posted } = makeHost({ modelRuntime });
    await new AuthModelController(host).pushAuthStatus();

    const byProvider = Object.fromEntries(posted[0].providers.map((p: any) => [p.provider, p]));
    expect(byProvider["p-stored-unresolved"]).toMatchObject({
      authType: "api_key",
      removable: true,
      configurable: false,
      unresolved: true,
    });
    expect(byProvider["p-stored-unresolved"].sourceLabel).toBeUndefined();
    expect(
      byProvider["p-stale-stored"],
      "the store no longer holds it, so the snapshot's stored entry is a removal it has not caught up with",
    ).toMatchObject({ authType: "none", removable: false, unresolved: false });
    expect(
      Object.fromEntries(Object.keys(bySource).map((id) => [id, byProvider[id].unresolved])),
    ).toEqual({
      "p-stored": false,
      "p-stored-oauth": false,
      "p-stored-unresolved": true,
      "p-stale-stored": false,
      "p-runtime": false,
      "p-env": false,
      "p-json-key": false,
      "p-json-cmd": false,
      "p-fallback": false,
      "p-unset": false,
    });
    expect(byProvider["p-stored"]).toMatchObject({ authType: "api_key", removable: true });
    expect(byProvider["p-stored"].sourceLabel).toBeUndefined();
    expect(byProvider["p-stored-oauth"]).toMatchObject({ authType: "oauth", removable: true });
    expect(byProvider["p-runtime"]).toMatchObject({
      authType: "api_key",
      removable: false,
      sourceLabel: "runtime",
    });
    expect(byProvider["p-env"]).toMatchObject({
      authType: "env",
      removable: false,
      sourceLabel: "FOO_API_KEY",
    });
    expect(byProvider["p-json-key"]).toMatchObject({
      authType: "config",
      removable: false,
      sourceLabel: "models.json",
    });
    expect(byProvider["p-json-cmd"]).toMatchObject({
      authType: "config",
      removable: false,
      sourceLabel: "models.json (command)",
    });
    expect(byProvider["p-fallback"]).toMatchObject({
      authType: "config",
      removable: false,
      sourceLabel: "extension default",
    });
    expect(byProvider["p-unset"]).toMatchObject({ authType: "none", removable: false });
    expect(byProvider["p-unset"].apiKeyAvailable).toBe(true);
  });

  it("lists an unconfigured api-key-only provider", async () => {
    const modelRuntime = {
      getProviders: () => [
        { id: "google", auth: { apiKey: {} } },
        { id: "nothing", auth: {} },
      ],
      getProviderAuthStatus: () => ({ configured: false }),
      isUsingOAuth: () => false,
      listCredentials: async () => [],
    };
    const { host, posted } = makeHost({ modelRuntime });
    await new AuthModelController(host).pushAuthStatus();

    expect(posted[0].providers.map((p: any) => p.provider)).toEqual(["google"]);
  });

  it("marks the event open:true only for an explicit open request", async () => {
    const modelRuntime = {
      getProviders: () => [],
      getProviderAuthStatus: () => ({ configured: false }),
      isUsingOAuth: () => false,
      listCredentials: async () => [],
    };
    const { host, posted } = makeHost({ modelRuntime });
    const c = new AuthModelController(host);
    await c.pushAuthStatus({ open: true });
    await c.pushAuthStatus();
    expect(posted.map((e) => e.open)).toEqual([true, false]);
  });
});

function makeQuickPicker() {
  let onAccept: () => void = () => {};
  let onHide: () => void = () => {};
  const picker = {
    items: [] as any[],
    activeItems: [] as any[],
    selectedItems: [] as any[],
    value: "",
    busy: false,
    title: "",
    placeholder: "",
    matchOnDescription: false,
    onDidAccept: vi.fn((callback: () => void) => {
      onAccept = callback;
      return { dispose: vi.fn() };
    }),
    onDidHide: vi.fn((callback: () => void) => {
      onHide = callback;
      return { dispose: vi.fn() };
    }),
    show: vi.fn(),
    hide: vi.fn(() => onHide()),
    dispose: vi.fn(),
    accept: () => onAccept(),
  };
  return picker;
}

function bridgeQuickPicker() {
  vscode.window.createQuickPick.mockImplementation(() => {
    const picker = makeQuickPicker();
    picker.show.mockImplementation(() => {
      const showLegacy = vscode.window.showQuickPick as unknown as (
        items: any[],
        options: { placeHolder: string; matchOnDescription: boolean },
      ) => Promise<any>;
      void Promise.resolve(
        showLegacy(picker.items, {
          placeHolder: picker.placeholder,
          matchOnDescription: picker.matchOnDescription,
        }),
      ).then((picked) => {
        if (!picked) {
          picker.hide();
          return;
        }
        picker.selectedItems = [picked];
        picker.accept();
      });
    });
    return picker;
  });
}

describe("model catalog discovery", () => {
  const cached = { provider: "openai", id: "cached", contextWindow: 1000 };
  const discovered = { provider: "openai", id: "new-model", contextWindow: 2000 };

  it("opens from the stored snapshot before the refresh resolves, then updates only the originating surface", async () => {
    let finish!: (result: { aborted: boolean; errors: Map<string, Error> }) => void;
    const refresh = vi.fn(
      () =>
        new Promise<{ aborted: boolean; errors: Map<string, Error> }>((resolve) => {
          finish = resolve;
        }),
    );
    let snapshot = [cached];
    const getAvailable = vi.fn(() => snapshot);
    const settingsManager = { getEnabledModels: () => ["anthropic/*"] };
    const session = { sessionId: "session-A", model: cached, setModel: vi.fn(), settingsManager };
    const posted: Array<{ target: unknown; event: any }> = [];
    const context = { origin: "sidebar-A", sessionId: "session-A", session };
    const { host } = makeHost({
      postEvent: (target: unknown, event: any) => posted.push({ target, event }),
      modelRuntime: { refresh },
      modelRegistry: { getAvailable, find: vi.fn() },
      modelSelectionContext: (origin?: string) => (origin === "sidebar-A" ? context : undefined),
    });
    const controller = new AuthModelController(host);

    await controller.sendModelList("sidebar-A");
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      target: { to: "surface", surfaceId: "sidebar-A" },
      event: { kind: "model_catalog", models: [cached], open: true },
    });
    expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ allowNetwork: true }));

    snapshot = [cached, discovered];
    finish({ aborted: false, errors: new Map() });
    await vi.waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toMatchObject({
      target: { to: "surface", surfaceId: "sidebar-A" },
      event: { kind: "model_catalog", models: [cached, discovered], open: false },
    });
  });

  it("sends each model's name, and keeps it on a row that became unavailable", async () => {
    const named = {
      provider: "openrouter",
      id: "minimax/minimax-m3",
      name: "MiniMax M3 [parasail]",
    };
    let snapshot = [named, cached];
    const session = { sessionId: "session-A", model: cached };
    const posted: any[] = [];
    const { host } = makeHost({
      postEvent: (_target: unknown, event: any) => posted.push(event),
      modelRuntime: { refresh: vi.fn() },
      modelRegistry: { getAvailable: vi.fn(() => snapshot) },
      modelSelectionContext: () => ({ origin: "sidebar-A", sessionId: "session-A", session }),
    });
    const controller = new AuthModelController(host);

    await controller.sendModelList("sidebar-A");
    expect(posted[0].models.map((m: any) => [m.id, m.name])).toEqual([
      ["minimax/minimax-m3", "MiniMax M3 [parasail]"],
      ["cached", undefined],
    ]);

    snapshot = [cached];
    await controller.sendModelList("sidebar-A", "update");
    const lost = posted.at(-1).models.find((m: any) => m.id === "minimax/minimax-m3");
    expect(lost).toMatchObject({ name: "MiniMax M3 [parasail]", unavailable: true });
  });

  it("sends each model's label, and keeps it on a row that became unavailable", async () => {
    const labelled = { provider: "llama.cpp", id: "qwen3-8b", label: "hf cache" };
    let snapshot = [labelled, cached];
    const session = { sessionId: "session-A", model: cached };
    const posted: any[] = [];
    const { host } = makeHost({
      postEvent: (_target: unknown, event: any) => posted.push(event),
      modelRuntime: { refresh: vi.fn() },
      modelRegistry: { getAvailable: vi.fn(() => snapshot) },
      modelSelectionContext: () => ({ origin: "sidebar-A", sessionId: "session-A", session }),
    });
    const controller = new AuthModelController(host);

    await controller.sendModelList("sidebar-A");
    expect(posted[0].models.map((m: any) => [m.id, m.label])).toEqual([
      ["qwen3-8b", "hf cache"],
      ["cached", undefined],
    ]);

    snapshot = [cached];
    await controller.sendModelList("sidebar-A", "update");
    const lost = posted.at(-1).models.find((m: any) => m.id === "qwen3-8b");
    expect(lost).toMatchObject({ label: "hf cache", unavailable: true });
  });

  it("reports a local registry read failure without rejecting the background refresh", async () => {
    const refresh = vi.fn();
    const { host } = makeHost({
      modelRuntime: { refresh },
      modelRegistry: {
        getAvailable: () => {
          throw new Error("registry read failed");
        },
      },
    });
    const controller = new AuthModelController(host);
    await expect(controller.refreshRemoteCatalog()).resolves.toBe("error");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("does not replace stored rows on a failed refresh", async () => {
    const getAvailable = vi.fn(() => [cached]);
    const refresh = vi
      .fn()
      .mockResolvedValue({ aborted: false, errors: new Map([["openai", new Error("offline")]]) });
    const session = { sessionId: "session-A", model: cached };
    const posted: any[] = [];
    const { host } = makeHost({
      postEvent: (_target: unknown, event: any) => posted.push(event),
      modelRuntime: { refresh },
      modelRegistry: { getAvailable },
      modelSelectionContext: () => ({ origin: "sidebar-A", sessionId: "session-A", session }),
    });
    await new AuthModelController(host).sendModelList("sidebar-A");
    await vi.waitFor(() => expect(posted.at(-1)?.status).toBe("error"));
    expect(posted.map((event) => event.models)).toEqual([[cached], [cached]]);
    expect(posted.at(-1)?.open).toBe(false);
  });

  it("does not reopen a dismissed picker after its shared refresh completes", async () => {
    let release!: (value: { aborted: boolean; errors: Map<string, Error> }) => void;
    const refresh = vi.fn(
      () =>
        new Promise<{ aborted: boolean; errors: Map<string, Error> }>((resolve) => {
          release = resolve;
        }),
    );
    let models = [cached];
    const session = { sessionId: "session-A", model: cached };
    const posted: any[] = [];
    const { host } = makeHost({
      postEvent: (_target: unknown, event: any) => posted.push(event),
      modelRuntime: { refresh },
      modelRegistry: { getAvailable: () => models },
      modelSelectionContext: () => ({ origin: "sidebar-A", sessionId: "session-A", session }),
    });
    const controller = new AuthModelController(host);
    await controller.sendModelList("sidebar-A");
    controller.closeModelPicker("sidebar-A", posted[0].requestId);
    models = [cached, discovered];
    release({ aborted: false, errors: new Map() });
    await controller.refreshRemoteCatalog();
    expect(posted).toHaveLength(1);
  });

  it("applies only to the session that opened the picker, not the later active tab", async () => {
    const session = { sessionId: "session-A", model: cached, setModel: vi.fn() };
    const activeSession = { sessionId: "session-B", model: discovered, setModel: vi.fn() };
    const posted: any[] = [];
    const saveSettingsForSession = vi.fn();
    const pushModelState = vi.fn();
    const { host } = makeHost({
      postEvent: (_target: unknown, event: any) => posted.push(event),
      activeSession,
      modelRegistry: { getAvailable: () => [cached], find: () => cached },
      modelSelectionContext: () => ({ origin: "editor-A", sessionId: "session-A", session }),
      saveSettingsForSession,
      pushModelState,
    });
    const controller = new AuthModelController(host);
    await controller.sendModelList("editor-A");
    await controller.applyModelSelection(
      cached.id,
      cached.provider,
      "editor-A",
      posted[0].requestId,
    );
    expect(session.setModel).toHaveBeenCalledWith(cached);
    expect(activeSession.setModel).not.toHaveBeenCalled();
    expect(saveSettingsForSession).toHaveBeenCalledWith(session);
    expect(pushModelState).toHaveBeenCalledWith("session-A");
  });

  it("rejects another face, a switched session, and a candidate no longer available", async () => {
    const active = { provider: "openai", id: "active", setModel: vi.fn(), sessionId: "session-B" };
    const first = { provider: "openai", id: "first", setModel: vi.fn(), sessionId: "session-A" };
    let displayed = first;
    let available = [cached];
    const posted: any[] = [];
    const saveSettingsForSession = vi.fn();
    const { host } = makeHost({
      postEvent: (_target: unknown, event: any) => posted.push(event),
      modelRegistry: { getAvailable: () => available, find: () => cached },
      modelSelectionContext: (origin?: string) =>
        origin === "sidebar-A"
          ? { origin, sessionId: displayed.sessionId, session: displayed }
          : undefined,
      activeSession: active,
      saveSettingsForSession,
      pushModelState: vi.fn(),
    });
    const controller = new AuthModelController(host);
    await controller.sendModelList("sidebar-A");
    const requestId = posted[0].requestId as string;

    await controller.applyModelSelection(cached.id, cached.provider, "editor-B", requestId);
    displayed = active;
    await controller.applyModelSelection(cached.id, cached.provider, "sidebar-A", requestId);
    expect(first.setModel).not.toHaveBeenCalled();
    expect(active.setModel).not.toHaveBeenCalled();

    displayed = first;
    available = [];
    await controller.applyModelSelection(cached.id, cached.provider, "sidebar-A", requestId);
    expect(first.setModel).not.toHaveBeenCalled();
    expect(saveSettingsForSession).not.toHaveBeenCalled();
  });

  it("fails closed if current availability cannot be read during apply", async () => {
    let unreadable = false;
    const session = { sessionId: "session-A", model: cached, setModel: vi.fn() };
    const posted: any[] = [];
    const { host } = makeHost({
      postEvent: (_target: unknown, event: any) => posted.push(event),
      modelRegistry: {
        getAvailable: () => {
          if (unreadable) {
            throw new Error("registry read failed");
          }
          return [cached];
        },
        find: () => cached,
      },
      modelSelectionContext: () => ({ origin: "sidebar-A", sessionId: "session-A", session }),
    });
    const controller = new AuthModelController(host);
    await controller.sendModelList("sidebar-A");
    unreadable = true;
    await expect(
      controller.applyModelSelection(cached.id, cached.provider, "sidebar-A", posted[0].requestId),
    ).resolves.toBeUndefined();
    expect(session.setModel).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("unavailable"),
    );
  });
});

describe("live settings model picker", () => {
  it("shows cached candidates immediately and keeps query and active row on an update", async () => {
    const picker = makeQuickPicker();
    vscode.window.createQuickPick.mockReturnValue(picker);
    let release!: (value: { aborted: boolean; errors: Map<string, Error> }) => void;
    const refresh = vi.fn(
      () =>
        new Promise<{ aborted: boolean; errors: Map<string, Error> }>((resolve) => {
          release = resolve;
        }),
    );
    const saved = { id: "cached", provider: "openai" };
    const fresh = { id: "new-model", provider: "openai" };
    let models = [saved];
    const writeDefaultModel = vi.fn(async () => undefined);
    const { host } = makeHost({
      writeDefaultModel,
      modelRuntime: { refresh },
      modelRegistry: {
        getAvailable: () => models,
        find: (_p: string, id: string) => models.find((m) => m.id === id),
      },
    });
    const operation = new AuthModelController(host).selectDefaultModel();
    await vi.waitFor(() => expect(picker.show).toHaveBeenCalledOnce());
    expect(picker.items.map((item) => item.modelId)).toEqual(["cached"]);
    expect(refresh).toHaveBeenCalled();

    picker.value = "cache";
    picker.activeItems = [picker.items[0]];
    models = [saved, fresh];
    release({ aborted: false, errors: new Map() });
    await vi.waitFor(() =>
      expect(picker.items.map((item) => item.modelId)).toEqual(["cached", "new-model"]),
    );
    expect(picker.value).toBe("cache");
    expect(picker.activeItems[0]?.modelId).toBe("cached");

    picker.selectedItems = [picker.items[1]];
    picker.accept();
    await operation;
    expect(writeDefaultModel).toHaveBeenCalledWith("openai", "new-model");
    expect(picker.dispose).toHaveBeenCalledOnce();
  });

  it("writes the picked default model through the host, never into a VS Code setting", async () => {
    const picker = makeQuickPicker();
    vscode.window.createQuickPick.mockReturnValue(picker);
    vscode.window.showInformationMessage.mockReset();
    const update = vi.fn();
    vscode.workspace.getConfiguration.mockReturnValue({ update });
    const cached = { provider: "openai", id: "cached" };
    const writeDefaultModel = vi.fn(async () => undefined);
    const { host } = makeHost({
      writeDefaultModel,
      modelRegistry: { getAvailable: () => [cached], find: () => cached },
    });
    const operation = new AuthModelController(host).selectDefaultModel();
    await vi.waitFor(() => expect(picker.show).toHaveBeenCalledOnce());
    picker.selectedItems = [picker.items[0]];
    picker.accept();
    await operation;
    expect(writeDefaultModel).toHaveBeenCalledWith("openai", "cached");
    expect(update).not.toHaveBeenCalled();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      "Default model set to: openai / cached",
    );
  });

  it("reports the reason and does not claim success when the default model could not be written", async () => {
    const picker = makeQuickPicker();
    vscode.window.createQuickPick.mockReturnValue(picker);
    vscode.window.showInformationMessage.mockReset();
    vscode.window.showErrorMessage.mockReset();
    const cached = { provider: "openai", id: "cached" };
    const writeDefaultModel = vi.fn(async () => "settings.json was not written: locked");
    const { host } = makeHost({
      writeDefaultModel,
      modelRegistry: { getAvailable: () => [cached], find: () => cached },
    });
    const operation = new AuthModelController(host).selectDefaultModel();
    await vi.waitFor(() => expect(picker.show).toHaveBeenCalledOnce());
    picker.selectedItems = [picker.items[0]];
    picker.accept();
    await operation;
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("settings.json was not written: locked"),
    );
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });

  it("closes a settings picker safely when availability fails during selection", async () => {
    const picker = makeQuickPicker();
    vscode.window.createQuickPick.mockReturnValue(picker);
    const cached = { provider: "openai", id: "cached" };
    let unreadable = false;
    const { host } = makeHost({
      modelRegistry: {
        getAvailable: () => {
          if (unreadable) {
            throw new Error("registry read failed");
          }
          return [cached];
        },
        find: () => cached,
      },
    });
    const operation = new AuthModelController(host).selectDefaultModel();
    await vi.waitFor(() => expect(picker.show).toHaveBeenCalledOnce());
    picker.selectedItems = [picker.items[0]];
    unreadable = true;
    expect(() => picker.accept()).not.toThrow();
    await expect(operation).resolves.toBeUndefined();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("unavailable"),
    );
  });

  it("marks settings rows unverified when a background update cannot read availability", async () => {
    const picker = makeQuickPicker();
    vscode.window.createQuickPick.mockReturnValue(picker);
    const cached = { provider: "openai", id: "cached" };
    let unreadable = false;
    let finish!: (value: { aborted: boolean; errors: Map<string, Error> }) => void;
    const refresh = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { host } = makeHost({
      modelRuntime: { refresh },
      modelRegistry: {
        getAvailable: () => {
          if (unreadable) {
            throw new Error("registry read failed");
          }
          return [cached];
        },
        find: () => cached,
      },
    });
    const operation = new AuthModelController(host).selectDefaultModel();
    await vi.waitFor(() => expect(picker.show).toHaveBeenCalledOnce());
    unreadable = true;
    finish({ aborted: false, errors: new Map() });
    await vi.waitFor(() => expect(picker.busy).toBe(false));
    expect(picker.title).toContain("update failed");
    expect(picker.items[0]?.unavailable).toBe(true);
    picker.hide();
    await operation;
  });

  it("marks a live settings picker row unavailable after credentials are removed", async () => {
    const oldOffline = process.env.PI_OFFLINE;
    process.env.PI_OFFLINE = "1";
    try {
      const picker = makeQuickPicker();
      vscode.window.createQuickPick.mockReturnValue(picker);
      const cached = { provider: "openai", id: "cached" };
      let models = [cached];
      const refresh = vi.fn().mockResolvedValue({ aborted: false, errors: new Map() });
      const { host } = makeHost({
        modelRuntime: {
          refresh,
          getProviders: () => [],
          getProviderAuthStatus: () => ({ configured: false }),
          isUsingOAuth: () => false,
          listCredentials: async () => [],
        },
        modelRegistry: { getAvailable: () => models, find: () => cached },
      });
      const controller = new AuthModelController(host);
      const operation = controller.selectDefaultModel();
      await vi.waitFor(() => expect(picker.show).toHaveBeenCalledOnce());
      models = [];
      controller.handleCredentialStoreChange();
      await vi.waitFor(() => expect(picker.items[0]?.unavailable).toBe(true));
      expect(picker.title).toContain("verify credentials");
      picker.hide();
      await operation;
    } finally {
      if (oldOffline === undefined) {
        delete process.env.PI_OFFLINE;
      } else {
        process.env.PI_OFFLINE = oldOffline;
      }
    }
  });

  it("never mutates a QuickPick after it has been hidden", async () => {
    const picker = makeQuickPicker();
    vscode.window.createQuickPick.mockReturnValue(picker);
    let release!: (value: { aborted: boolean; errors: Map<string, Error> }) => void;
    const refresh = vi.fn(
      () =>
        new Promise<{ aborted: boolean; errors: Map<string, Error> }>((resolve) => {
          release = resolve;
        }),
    );
    const cached = { provider: "openai", id: "cached" };
    let models = [cached];
    const { host } = makeHost({
      modelRuntime: { refresh },
      modelRegistry: { getAvailable: () => models, find: () => cached },
    });
    const operation = new AuthModelController(host).selectDefaultModel();
    await vi.waitFor(() => expect(picker.show).toHaveBeenCalledOnce());
    const oldItems = picker.items;
    picker.hide();
    models = [...models, { provider: "openai", id: "new-model" }];
    release({ aborted: false, errors: new Map() });
    await operation;
    await vi.waitFor(() => expect(picker.dispose).toHaveBeenCalledOnce());
    expect(picker.items).toBe(oldItems);
  });
});

describe("ensureAvailableModels / findAvailableModel", () => {
  const models = [
    { id: "m1", provider: "openai" },
    { id: "m2", provider: "anthropic" },
  ];

  it("re-reads the local registry when a tab restores after a catalog change", async () => {
    let available = models;
    const getAvailable = vi.fn(() => available);
    const { host } = makeHost({ modelRegistry: { getAvailable } });
    const c = new AuthModelController(host);

    expect(await c.ensureAvailableModels()).toEqual(models);
    available = [...models, { id: "new-model", provider: "openai" }];
    expect(await c.ensureAvailableModels()).toEqual(available);
    expect(getAvailable).toHaveBeenCalledTimes(2);
    expect(c.findAvailableModel("openai", "new-model")).toEqual(available[2]);
    expect(c.findAvailableModel("openai", "missing")).toBeUndefined();
  });

  it("swallows a getAvailable() failure and keeps the list empty", async () => {
    const getAvailable = vi.fn().mockRejectedValue(new Error("no network"));
    const { host } = makeHost({ modelRegistry: { getAvailable } });
    const c = new AuthModelController(host);

    await expect(c.ensureAvailableModels()).resolves.toEqual([]);
    expect(c.findAvailableModel("openai", "m1")).toBeUndefined();
  });
});

describe("credential availability changes", () => {
  const makeRuntime = (refresh: ReturnType<typeof vi.fn>) => ({
    getProviders: () => [],
    getProviderAuthStatus: () => ({ configured: false }),
    isUsingOAuth: () => false,
    listCredentials: async () => [],
    refresh,
  });

  it("refreshes availability WITHOUT network on a credential change", async () => {
    const refresh = vi.fn().mockResolvedValue({ aborted: false, errors: new Map() });
    const { host } = makeHost({ modelRuntime: makeRuntime(refresh) });
    const c = new AuthModelController(host);

    c.handleCredentialStoreChange();
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledWith({ allowNetwork: false });
  });

  it("coalesces overlapping watch ticks and replays one trailing refresh", async () => {
    const releases: Array<() => void> = [];
    const refresh = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const { host } = makeHost({ modelRuntime: makeRuntime(refresh) });
    const c = new AuthModelController(host);

    c.handleCredentialStoreChange();
    c.handleCredentialStoreChange();
    c.handleCredentialStoreChange();
    expect(refresh).toHaveBeenCalledTimes(1);

    releases.shift()?.();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    releases.shift()?.();
    await vi.waitFor(() => expect((c as any).offlineAvailabilityRefresh).toBeUndefined());
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("rechecks availability when a credential event arrives during an in-flight refresh", async () => {
    const oldOffline = process.env.PI_OFFLINE;
    process.env.PI_OFFLINE = "1";
    try {
      const cached = { provider: "openai", id: "cached" };
      const session = { sessionId: "session-A", model: cached };
      const posted: any[] = [];
      let available = [cached];
      let finish!: (value: { aborted: boolean; errors: Map<string, Error> }) => void;
      const refresh = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        )
        .mockImplementationOnce(async () => {
          available = [];
          return { aborted: false, errors: new Map() };
        });
      const { host } = makeHost({
        postEvent: (_target: unknown, event: any) => posted.push(event),
        modelRuntime: makeRuntime(refresh),
        modelRegistry: { getAvailable: () => available },
        modelSelectionContext: () => ({ origin: "sidebar-A", sessionId: "session-A", session }),
      });
      const controller = new AuthModelController(host);
      await controller.sendModelList("sidebar-A");
      controller.handleCredentialStoreChange();
      controller.handleCredentialStoreChange();
      expect(refresh).toHaveBeenCalledTimes(1);
      finish({ aborted: false, errors: new Map() });
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
      const lastCatalog = () => posted.filter((e) => e.kind === "model_catalog").at(-1);
      await vi.waitFor(() => expect(lastCatalog()?.models?.[0]?.unavailable).toBe(true));
    } finally {
      if (oldOffline === undefined) {
        delete process.env.PI_OFFLINE;
      } else {
        process.env.PI_OFFLINE = oldOffline;
      }
    }
  });

  it("an offline refresh failure allows the next credential change to retry", async () => {
    const refresh = vi.fn().mockRejectedValue(new Error("boom"));
    const { host } = makeHost({ modelRuntime: makeRuntime(refresh) });
    const c = new AuthModelController(host);

    c.handleCredentialStoreChange();
    await vi.waitFor(() => expect((c as any).offlineAvailabilityRefresh).toBeUndefined());
    c.handleCredentialStoreChange();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("updates an already-open picker when an offline credential refresh changes availability", async () => {
    const oldOffline = process.env.PI_OFFLINE;
    process.env.PI_OFFLINE = "1";
    try {
      const cached = { provider: "openai", id: "cached" };
      let available = [cached];
      const session = { sessionId: "session-A", model: cached };
      const posted: any[] = [];
      const refresh = vi.fn().mockResolvedValue({ aborted: false, errors: new Map() });
      const { host } = makeHost({
        postEvent: (_target: unknown, event: any) => posted.push(event),
        modelRuntime: makeRuntime(refresh),
        modelRegistry: { getAvailable: () => available },
        modelSelectionContext: () => ({ origin: "sidebar-A", sessionId: "session-A", session }),
      });
      const controller = new AuthModelController(host);
      await controller.sendModelList("sidebar-A");
      available = [];
      controller.handleCredentialStoreChange();
      await vi.waitFor(() =>
        expect(posted.filter((e) => e.kind === "model_catalog")).toHaveLength(2),
      );
      const update = posted.filter((e) => e.kind === "model_catalog")[1];
      expect(update).toMatchObject({
        open: false,
        status: "auth-unverified",
        models: [{ provider: "openai", id: "cached", unavailable: true }],
      });
    } finally {
      if (oldOffline === undefined) {
        delete process.env.PI_OFFLINE;
      } else {
        process.env.PI_OFFLINE = oldOffline;
      }
    }
  });

  it("keeps open rows when the registry read fails during an offline refresh", async () => {
    const oldOffline = process.env.PI_OFFLINE;
    process.env.PI_OFFLINE = "1";
    try {
      const cached = { provider: "openai", id: "cached" };
      let unreadable = false;
      const session = { sessionId: "session-A", model: cached };
      const posted: any[] = [];
      const refresh = vi.fn().mockResolvedValue({ aborted: false, errors: new Map() });
      const { host } = makeHost({
        postEvent: (_target: unknown, event: any) => posted.push(event),
        modelRuntime: makeRuntime(refresh),
        modelRegistry: {
          getAvailable: () => {
            if (unreadable) {
              throw new Error("registry read failed");
            }
            return [cached];
          },
        },
        modelSelectionContext: () => ({ origin: "sidebar-A", sessionId: "session-A", session }),
      });
      const controller = new AuthModelController(host);
      await controller.sendModelList("sidebar-A");
      unreadable = true;
      controller.handleCredentialStoreChange();
      await vi.waitFor(() =>
        expect(posted.filter((e) => e.kind === "model_catalog")).toHaveLength(2),
      );
      const update = posted.filter((e) => e.kind === "model_catalog")[1];
      expect(update).toMatchObject({ open: false, status: "error", models: [cached] });
    } finally {
      if (oldOffline === undefined) {
        delete process.env.PI_OFFLINE;
      } else {
        process.env.PI_OFFLINE = oldOffline;
      }
    }
  });

  it("does not push model_catalog when no picker is open", async () => {
    const refresh = vi.fn().mockResolvedValue({ aborted: false, errors: new Map() });
    const { host, posted } = makeHost({ modelRuntime: makeRuntime(refresh) });
    const c = new AuthModelController(host);

    c.handleCredentialStoreChange();
    await Promise.resolve();
    await Promise.resolve();
    expect(posted.filter((e) => e.kind === "model_catalog")).toHaveLength(0);
  });

  it("pushes the auth rows again once the offline refresh has settled", async () => {
    let status = { configured: true, source: "stored" };
    let settle!: () => void;
    const refresh = vi.fn(
      () =>
        new Promise<{ aborted: boolean; errors: Map<string, Error> }>((resolve) => {
          settle = () => {
            status = { configured: false, source: "stored" };
            resolve({ aborted: false, errors: new Map() });
          };
        }),
    );
    const { host, posted } = makeHost({
      modelRuntime: {
        getProviders: () => [{ id: "groq", auth: { apiKey: {} } }],
        getProviderAuthStatus: () => status,
        isUsingOAuth: () => false,
        listCredentials: async () => [{ providerId: "groq", type: "api_key" }],
        refresh,
      },
    });
    const pushed = () =>
      posted.filter((e) => e.kind === "auth_providers").map((e) => e.providers[0]);

    new AuthModelController(host).handleCredentialStoreChange();
    await vi.waitFor(() => expect(pushed()).toHaveLength(1));
    expect(
      pushed()[0].unresolved,
      "the first push reads the runtime's snapshot from before the refresh",
    ).toBe(false);

    settle();
    await vi.waitFor(() => expect(pushed()).toHaveLength(2));
    expect(pushed()[1]).toMatchObject({ authType: "api_key", removable: true, unresolved: true });
  });
});

describe("selectShellReviewModel", () => {
  beforeEach(() => {
    vscode.window.showQuickPick.mockReset();
    vscode.window.createQuickPick.mockReset();
    bridgeQuickPicker();
    vscode.window.showErrorMessage.mockReset();
    vscode.window.showInformationMessage.mockReset();
    vscode.workspace.getConfiguration.mockReset();
    vscode.workspace.getConfiguration.mockImplementation(() => ({ update: vi.fn() }));
  });

  it("saves shellReviewProvider + shellReviewModel and shows a provider-qualified success toast", async () => {
    const models = [{ id: "gpt-5.6-luna", provider: "openai-codex" }];
    const getAvailable = vi.fn().mockReturnValue(models);
    const find = vi.fn().mockReturnValue(models[0]);
    const { host } = makeHost({ modelRegistry: { getAvailable, find } });

    const configUpdate = vi.fn();
    vscode.workspace.getConfiguration.mockReturnValueOnce({ update: configUpdate });
    vscode.window.showQuickPick.mockResolvedValueOnce({
      label: "gpt-5.6-luna",
      description: "openai-codex",
      modelId: "gpt-5.6-luna",
      provider: "openai-codex",
    });

    await new AuthModelController(host).selectShellReviewModel();

    expect(find).toHaveBeenCalledWith("openai-codex", "gpt-5.6-luna");

    expect(configUpdate).toHaveBeenNthCalledWith(
      1,
      "workspaceSandbox.shellReviewProvider",
      "openai-codex",
      1,
    );
    expect(configUpdate).toHaveBeenNthCalledWith(
      2,
      "workspaceSandbox.shellReviewModel",
      "gpt-5.6-luna",
      1,
    );

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining("openai-codex"),
    );
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining("gpt-5.6-luna"),
    );
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it("does not save and shows an error when the pick cannot be re-resolved via modelRegistry.find", async () => {
    const models = [{ id: "gpt-5.6-luna", provider: "openai-codex" }];
    const getAvailable = vi.fn().mockReturnValue(models);
    const find = vi.fn().mockReturnValue(undefined);
    const { host } = makeHost({ modelRegistry: { getAvailable, find } });

    const configUpdate = vi.fn();
    vscode.workspace.getConfiguration.mockReturnValueOnce({ update: configUpdate });
    vscode.window.showQuickPick.mockResolvedValueOnce({
      label: "gpt-5.6-luna",
      description: "openai-codex",
      modelId: "gpt-5.6-luna",
      provider: "openai-codex",
    });

    await new AuthModelController(host).selectShellReviewModel();

    expect(configUpdate).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("openai-codex"),
    );
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });

  it("does not exclude the bridged provider (pi-claude-agent-sdk) from candidates", async () => {
    const models = [
      { id: "gpt-5.6-luna", provider: "openai-codex" },
      { id: "claude-bridged-x", provider: "pi-claude-agent-sdk" },
    ];
    const getAvailable = vi.fn().mockReturnValue(models);
    const find = vi.fn().mockReturnValue(models[0]);
    const { host } = makeHost({ modelRegistry: { getAvailable, find } });

    vscode.workspace.getConfiguration.mockReturnValueOnce({ update: vi.fn() });
    vscode.window.showQuickPick.mockResolvedValueOnce({
      label: "gpt-5.6-luna",
      description: "openai-codex",
      modelId: "gpt-5.6-luna",
      provider: "openai-codex",
    });

    await new AuthModelController(host).selectShellReviewModel();

    const items = vscode.window.showQuickPick.mock.calls[0]?.[0] as Array<{ provider: string }>;
    expect(items.some((i) => i.provider === "pi-claude-agent-sdk")).toBe(true);
  });
});

describe("selectChildSessionModel", () => {
  beforeEach(() => {
    vscode.window.showQuickPick.mockReset();
    vscode.window.createQuickPick.mockReset();
    bridgeQuickPicker();
    vscode.window.showErrorMessage.mockReset();
    vscode.window.showInformationMessage.mockReset();
    vscode.workspace.getConfiguration.mockReset();
    vscode.workspace.getConfiguration.mockImplementation(() => ({ update: vi.fn(), get: vi.fn() }));
  });

  it("saves provider + model + thinking for a selected level and shows success toast", async () => {
    const models = [
      { id: "claude-sonnet-5", provider: "anthropic", reasoning: true },
      { id: "gpt-4o", provider: "openai" },
    ];
    const getAvailable = vi.fn().mockReturnValue(models);
    const find = vi.fn().mockReturnValue(models[0]);
    const { host } = makeHost({ modelRegistry: { getAvailable, find } });

    const configGet = vi.fn();
    const configUpdate = vi.fn();
    vscode.workspace.getConfiguration.mockReturnValue({ get: configGet, update: configUpdate });

    configGet.mockImplementation((key: string) => {
      if (key === "childSession.model.ultraProvider") return "";
      if (key === "childSession.model.ultraModel") return "";
      if (key === "childSession.model.ultraThinking") return "inherit";
      return undefined;
    });

    vscode.window.showQuickPick
      .mockResolvedValueOnce({
        label: "claude-sonnet-5",
        description: "anthropic",
        modelId: "claude-sonnet-5",
        provider: "anthropic",
      })
      .mockResolvedValueOnce({
        label: "medium",
        description: "Thinking level: medium",
        level: "medium",
      });

    await new AuthModelController(host).selectChildSessionModel("ultra");

    expect(vscode.window.createQuickPick).toHaveBeenCalledOnce();
    expect(vscode.window.showQuickPick).toHaveBeenCalledTimes(2);
    expect(find).toHaveBeenCalledWith("anthropic", "claude-sonnet-5");

    expect(configUpdate).toHaveBeenNthCalledWith(
      1,
      "childSession.model.ultraProvider",
      "anthropic",
      1,
    );
    expect(configUpdate).toHaveBeenNthCalledWith(
      2,
      "childSession.model.ultraModel",
      "claude-sonnet-5",
      1,
    );
    expect(configUpdate).toHaveBeenNthCalledWith(
      3,
      "childSession.model.ultraThinking",
      "medium",
      1,
    );

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining("anthropic"),
    );
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining("claude-sonnet-5"),
    );
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it("does not save and shows an error when the picked model cannot be re-resolved", async () => {
    const models = [{ id: "claude-sonnet-5", provider: "anthropic" }];
    const getAvailable = vi.fn().mockReturnValue(models);
    const find = vi.fn().mockReturnValue(undefined);
    const { host } = makeHost({ modelRegistry: { getAvailable, find } });

    const configGet = vi.fn();
    const configUpdate = vi.fn();
    vscode.workspace.getConfiguration.mockReturnValue({ get: configGet, update: configUpdate });

    configGet.mockReturnValue("");

    vscode.window.showQuickPick.mockResolvedValueOnce({
      label: "claude-sonnet-5",
      description: "anthropic",
      modelId: "claude-sonnet-5",
      provider: "anthropic",
    });

    await new AuthModelController(host).selectChildSessionModel("ultra");

    expect(configUpdate).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("anthropic"),
    );
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });

  it("builds the session first, so a link click that starts the extension still sees models", async () => {
    const models = [{ id: "gpt-4o", provider: "openai" }];
    const getAvailable = vi.fn().mockReturnValue(models);
    const find = vi.fn().mockReturnValue(models[0]);

    let registry: unknown;
    const ensureSession = vi.fn(async () => {
      registry = { getAvailable, find };
    });
    const { host } = makeHost({ ensureSession });
    Object.defineProperty(host, "modelRegistry", { get: () => registry });

    const configUpdate = vi.fn();
    vscode.workspace.getConfiguration.mockReturnValue({ get: vi.fn(), update: configUpdate });

    vscode.window.showQuickPick
      .mockResolvedValueOnce({ label: "gpt-4o", modelId: "gpt-4o", provider: "openai" })
      .mockResolvedValueOnce({ label: "inherit", level: "inherit" });

    await new AuthModelController(host).selectChildSessionModel("basic");

    expect(ensureSession).toHaveBeenCalled();
    expect(
      vscode.window.showInformationMessage.mock.calls.map(String).join(" "),
      "the registry only exists after ensureSession, so reading models before it reports missing credentials that are actually present",
    ).not.toContain("No available models");
    expect(configUpdate).toHaveBeenCalledWith("childSession.model.basicProvider", "openai", 1);
  });

  it("rejects an unknown level argument without opening a picker or saving", async () => {
    const getAvailable = vi.fn().mockResolvedValue([{ id: "gpt-4o", provider: "openai" }]);
    const find = vi.fn();
    const { host } = makeHost({ modelRegistry: { getAvailable, find } });

    const configUpdate = vi.fn();
    vscode.workspace.getConfiguration.mockReturnValue({ get: vi.fn(), update: configUpdate });

    await new AuthModelController(host).selectChildSessionModel("middle");

    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(configUpdate).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("middle"));
  });
});

describe("model pickers build the session before reading models", () => {
  beforeEach(() => {
    vscode.window.showQuickPick.mockReset();
    vscode.window.showErrorMessage.mockReset();
    vscode.window.showInformationMessage.mockReset();
    vscode.workspace.getConfiguration.mockReset();
    vscode.workspace.getConfiguration.mockImplementation(() => ({ update: vi.fn(), get: vi.fn() }));
  });

  const pickers: Array<[string, unknown[]]> = [
    ["selectShellReviewModel", []],
    ["selectDefaultModel", []],
    ["selectRouterModel", []],
    ["selectChildSessionModel", ["basic"]],
  ];

  it.each(pickers)("%s awaits ensureSession", async (name, args) => {
    const ensureSession = vi.fn(async () => {});
    const { host } = makeHost({ ensureSession });

    await (
      new AuthModelController(host) as unknown as Record<string, (...a: unknown[]) => Promise<void>>
    )[name as string]!(...(args as unknown[]));

    expect(
      ensureSession,
      "a picker reached from a settings link can be what starts the extension; without this the model registry is still undefined and the user is told to configure credentials that are already configured",
    ).toHaveBeenCalled();
  });
});

describe("rows of virtual models that a services rebuild removed", () => {
  const physical = { provider: "faux", id: "model", contextWindow: 1000 };
  const router = { provider: "router", id: "auto", contextWindow: 1000 };
  const credentialLost = { provider: "openai", id: "lost", contextWindow: 1000 };
  const removedRouter = [{ provider: "router", id: "auto" }];

  function openPicker() {
    let available: unknown[] = [physical, router, credentialLost];
    const posted: any[] = [];
    const session = { sessionId: "session-A", model: physical };
    const { host } = makeHost({
      postEvent: (_target: unknown, event: any) => posted.push(event),
      modelRegistry: { getAvailable: () => available },
      modelSelectionContext: () => ({ origin: "sidebar-A", sessionId: "session-A", session }),
    });
    const controller = new AuthModelController(host);
    const rows = () =>
      posted
        .at(-1)
        .models.map((m: any) => `${m.provider}/${m.id}${m.unavailable ? " (unavailable)" : ""}`);
    return {
      controller,
      rows,
      posted,
      setAvailable: (next: unknown[]) => {
        available = next;
      },
    };
  }

  it("drops the row of a removed virtual model that is not registered again and keeps a credential-lost row", async () => {
    const { controller, rows, setAvailable } = openPicker();
    await controller.sendModelList("sidebar-A");
    expect(rows()).toEqual(["faux/model", "router/auto", "openai/lost"]);

    setAvailable([physical]);
    controller.forgetVirtualModels(removedRouter);
    await controller.sendModelList("sidebar-A");

    expect(
      rows(),
      "the extension is gone, so the model has not become unavailable; only the credential-lost model has",
    ).toEqual(["faux/model", "openai/lost (unavailable)"]);
  });

  it("keeps the row of a removed virtual model that is registered again", async () => {
    const { controller, rows, setAvailable } = openPicker();
    await controller.sendModelList("sidebar-A");

    setAvailable([physical, router]);
    controller.forgetVirtualModels(removedRouter);
    await controller.sendModelList("sidebar-A");

    expect(rows()).toEqual(["faux/model", "router/auto", "openai/lost (unavailable)"]);
  });

  it("keeps the row as unavailable when nothing reports the removal", async () => {
    const { controller, rows, setAvailable } = openPicker();
    await controller.sendModelList("sidebar-A");

    setAvailable([physical]);
    await controller.sendModelList("sidebar-A");

    expect(
      rows(),
      "a model that loses its credentials stays visible and cannot be selected",
    ).toEqual(["faux/model", "router/auto (unavailable)", "openai/lost (unavailable)"]);
  });

  it("drops the row from an open picker on the next update", async () => {
    const { controller, rows, posted, setAvailable } = openPicker();
    await controller.sendModelList("sidebar-A");

    setAvailable([physical]);
    controller.forgetVirtualModels(removedRouter);
    await controller.sendModelList(undefined, "update");

    expect(posted.at(-1)).toMatchObject({ kind: "model_catalog", open: false });
    expect(rows()).toEqual(["faux/model", "openai/lost (unavailable)"]);
  });

  it("applies a report to the first update only", async () => {
    const { controller, rows, setAvailable } = openPicker();
    await controller.sendModelList("sidebar-A");

    controller.forgetVirtualModels(removedRouter);
    setAvailable([physical, router]);
    await controller.sendModelList("sidebar-A");
    setAvailable([physical]);
    await controller.sendModelList("sidebar-A");

    expect(
      rows(),
      "a model registered again after the rebuild is an ordinary model: losing it later is unavailability, not removal",
    ).toEqual(["faux/model", "router/auto (unavailable)", "openai/lost (unavailable)"]);
  });

  it("drops the rows of several reported models at once", async () => {
    const second = { provider: "router", id: "fast", contextWindow: 1000 };
    const { controller, rows, setAvailable } = openPicker();
    setAvailable([physical, router, second]);
    await controller.sendModelList("sidebar-A");

    setAvailable([physical]);
    controller.forgetVirtualModels([...removedRouter, { provider: "router", id: "fast" }]);
    await controller.sendModelList("sidebar-A");

    expect(rows()).toEqual(["faux/model"]);
  });
});

describe("a stored credential that does not resolve, on a real ModelRuntime", () => {
  let agentDir: string;
  let savedAgentDir: string | undefined;
  let fetched: string[];

  beforeEach(() => {
    agentDir = mkdtempSync(join(tmpdir(), "auth-unresolved-"));
    savedAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    vi.stubEnv("GROQ_API_KEY", "");
    fetched = [];
    vi.stubGlobal("fetch", async (input: unknown) => {
      fetched.push(String(input));
      throw new Error("no network in this test");
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    rmSync(agentDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  function saveGroqKey(key: string): void {
    writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ groq: { type: "api_key", key } }));
  }

  async function setup() {
    const runtime = await ModelRuntime.create({
      authPath: join(agentDir, "auth.json"),
      modelsPath: null,
      allowModelNetwork: false,
    });
    const { host, posted } = makeHost({ modelRuntime: runtime });
    const groqRows = () =>
      posted
        .filter((e) => e.kind === "auth_providers")
        .map((e) => e.providers.find((p: any) => p.provider === "groq"));
    return { runtime, controller: new AuthModelController(host), groqRows };
  }

  it("marks a key whose command fails, and drops the mark once a key that resolves is saved", async () => {
    saveGroqKey("!exit 1");
    const { runtime, controller, groqRows } = await setup();
    expect(runtime.getProviderAuthStatus("groq")).toEqual({ configured: false, source: "stored" });

    await controller.pushAuthStatus();
    expect(groqRows().at(-1)).toMatchObject({
      authType: "api_key",
      removable: true,
      unresolved: true,
    });

    await runtime.login("groq", "api_key", {
      signal: new AbortController().signal,
      prompt: async () => "gsk-literal-test-key",
      notify: () => {},
    });
    expect(
      runtime.getProviderAuthStatus("groq"),
      "login returns after the runtime has re-checked the provider, so the push that follows it needs no refresh of its own",
    ).toEqual({ configured: true, source: "stored" });
    await controller.pushAuthStatus();
    expect(groqRows().at(-1)).toMatchObject({
      authType: "api_key",
      removable: true,
      unresolved: false,
    });

    await runtime.logout("groq");
    expect(runtime.getProviderAuthStatus("groq")).toEqual({ configured: false });
    await controller.pushAuthStatus();
    expect(groqRows().at(-1)).toMatchObject({
      authType: "none",
      removable: false,
      unresolved: false,
    });
    expect(fetched).toEqual([]);
  }, 20_000);

  it("does not mark a key whose command fails while the provider's env var supplies a key", async () => {
    vi.stubEnv("GROQ_API_KEY", "gsk-env-test-key");
    saveGroqKey("!exit 1");
    const { runtime, controller, groqRows } = await setup();
    expect(
      runtime.getProviderAuthStatus("groq"),
      "a stored key that fails to resolve falls back to the env var, so the runtime reports the provider as configured",
    ).toEqual({ configured: true, source: "stored" });

    await controller.pushAuthStatus();
    expect(groqRows().at(-1)).toMatchObject({
      authType: "api_key",
      removable: true,
      unresolved: false,
    });
    expect(fetched).toEqual([]);
  }, 20_000);

  it("marks the row after an outside change once the offline refresh has settled", async () => {
    saveGroqKey("gsk-literal-test-key");
    const { runtime, controller, groqRows } = await setup();
    expect(runtime.getProviderAuthStatus("groq")).toEqual({ configured: true, source: "stored" });

    saveGroqKey("!exit 1");
    controller.handleCredentialStoreChange();

    await vi.waitFor(
      () =>
        expect(
          groqRows().at(-1),
          "only the push after the refresh reads a snapshot that has re-checked the changed key",
        ).toMatchObject({ removable: true, unresolved: true }),
      { timeout: 10_000 },
    );
    expect(runtime.getProviderAuthStatus("groq")).toEqual({ configured: false, source: "stored" });
    expect(fetched).toEqual([]);
  }, 20_000);
});

describe("isModelAvailableForSetup", () => {
  const model = { provider: "google", id: "gemini-3.5-flash" };

  it("is true only for a model the registry lists as available and resolves", async () => {
    const ensureSession = vi.fn(async () => {});
    const { host } = makeHost({
      ensureSession,
      modelRegistry: { getAvailable: () => [model], find: () => model },
    });
    const controller = new AuthModelController(host);
    expect(await controller.isModelAvailableForSetup("google", "gemini-3.5-flash")).toBe(true);
    expect(await controller.isModelAvailableForSetup("google", "other")).toBe(false);
    expect(ensureSession).toHaveBeenCalled();
  });

  it("is false without a registry or when the session cannot start", async () => {
    expect(
      await new AuthModelController(makeHost().host).isModelAvailableForSetup("google", "x"),
    ).toBe(false);
    const { host } = makeHost({
      ensureSession: vi.fn(async () => {
        throw new Error("no session");
      }),
      modelRegistry: { getAvailable: () => [model], find: () => model },
    });
    expect(
      await new AuthModelController(host).isModelAvailableForSetup("google", "gemini-3.5-flash"),
    ).toBe(false);
  });
});

describe("pickModelForSetup with a catalog that has nothing selectable", () => {
  beforeEach(() => {
    vscode.window.showQuickPick.mockReset();
    vscode.window.createQuickPick.mockReset();
    vscode.window.showErrorMessage.mockReset();
    vscode.window.showInformationMessage.mockReset();
  });

  function hostWith(models: () => { id: string; provider: string }[]) {
    let release!: (value: { aborted: boolean; errors: Map<string, Error> }) => void;
    const refresh = vi.fn(
      () =>
        new Promise<{ aborted: boolean; errors: Map<string, Error> }>((resolve) => {
          release = resolve;
        }),
    );
    const { host } = makeHost({
      modelRuntime: { refresh },
      modelRegistry: {
        getAvailable: () => models(),
        find: (_provider: string, id: string) => models().find((m) => m.id === id),
      },
    });
    return { host, finishRefresh: () => release({ aborted: false, errors: new Map() }) };
  }

  it("closes the picker and answers none once the refreshed catalog is still empty", async () => {
    const picker = makeQuickPicker();
    vscode.window.createQuickPick.mockReturnValue(picker);
    const { host, finishRefresh } = hostWith(() => []);

    const operation = new AuthModelController(host).pickModelForSetup("Select");
    await vi.waitFor(() => expect(picker.show).toHaveBeenCalledOnce());
    expect(picker.hide).not.toHaveBeenCalled();
    finishRefresh();

    expect(await operation).toBe("none");
    expect(picker.hide).toHaveBeenCalledOnce();
    expect(picker.dispose).toHaveBeenCalledOnce();
  });

  it("stays open and returns the pick when the refresh brings a selectable model", async () => {
    const picker = makeQuickPicker();
    vscode.window.createQuickPick.mockReturnValue(picker);
    let models: { id: string; provider: string }[] = [];
    const { host, finishRefresh } = hostWith(() => models);

    const operation = new AuthModelController(host).pickModelForSetup("Select");
    await vi.waitFor(() => expect(picker.show).toHaveBeenCalledOnce());
    models = [{ id: "fresh", provider: "openai" }];
    finishRefresh();
    await vi.waitFor(() => expect(picker.items.map((item) => item.modelId)).toEqual(["fresh"]));
    expect(picker.hide).not.toHaveBeenCalled();

    picker.selectedItems = [picker.items[0]];
    picker.accept();
    expect(await operation).toMatchObject({ provider: "openai", modelId: "fresh" });
  });

  it("leaves a picker of another command open when its refreshed catalog is empty", async () => {
    const picker = makeQuickPicker();
    vscode.window.createQuickPick.mockReturnValue(picker);
    const { host, finishRefresh } = hostWith(() => []);

    const operation = new AuthModelController(host).selectDefaultModel();
    await vi.waitFor(() => expect(picker.show).toHaveBeenCalledOnce());
    finishRefresh();
    await vi.waitFor(() => expect(picker.busy).toBe(false));
    expect(picker.hide).not.toHaveBeenCalled();

    picker.hide();
    await operation;
  });
});
