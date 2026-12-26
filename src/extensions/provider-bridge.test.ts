import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { Api, Credential, CredentialStore, Model } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { getApiProvider, resetApiProviders } from "@earendil-works/pi-ai/compat";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

vi.mock("vscode", () => ({ window: { showWarningMessage: vi.fn() } }));

await import("../vscode-platform.ts");
const vscode = await import("vscode");
const { bridgeDynamicProviders, resetBridgeWarn } = await import("./provider-bridge.ts");

const GAP_MESSAGE =
  "host providers unavailable (modelRuntime.getRegisteredProviderIds/getRegisteredProviderConfig missing) — bridged models may fail with 'No API provider registered'";

function inMemoryCredentials(): CredentialStore {
  const store = new Map<string, Credential>();
  return {
    read: async (id) => store.get(id),
    list: async () => [...store.entries()].map(([providerId, c]) => ({ providerId, type: c.type })),
    modify: async (id, fn) => {
      const next = await fn(store.get(id));
      if (next !== undefined) store.set(id, next);
      return store.get(id);
    },
    delete: async (id) => {
      store.delete(id);
    },
  };
}

function inMemoryRuntime(): Promise<ModelRuntime> {
  return ModelRuntime.create({ modelsPath: null, credentials: inMemoryCredentials() });
}

describe("provider-bridge smoke — ModelRuntime registered-provider surface (theme 4)", () => {
  beforeEach(() => {
    resetBridgeWarn();
    resetApiProviders();
  });

  it("bridges a named-config registration (api/streamSimple) into the bundled pi-ai registry", async () => {
    const runtime = await inMemoryRuntime();
    const testApi = "t4-smoke-api" as Api;
    runtime.registerProvider("t4-smoke", {
      api: testApi,
      streamSimple: () => {
        throw new Error("t4-smoke stub — never invoked by this test");
      },
    });

    expect(runtime.getRegisteredProviderIds()).toContain("t4-smoke");
    const config = runtime.getRegisteredProviderConfig("t4-smoke");
    expect(config?.api).toBe(testApi);
    expect(typeof config?.streamSimple).toBe("function");

    expect(bridgeDynamicProviders(runtime)).toEqual([testApi]);
    expect(getApiProvider(testApi)).toBeTruthy();
  });
});

describe("bridgeDynamicProviders warn path (theme 4)", () => {
  let warnSpy: MockInstance;
  const fakeRuntime = {} as unknown as ModelRuntime;

  beforeEach(() => {
    resetBridgeWarn();
    vi.mocked(vscode.window.showWarningMessage).mockClear();
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it("warns once (console.warn + showWarningMessage) and returns [] when the surface is missing", () => {
    expect(bridgeDynamicProviders(fakeRuntime)).toEqual([]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(`[provider-bridge] ${GAP_MESSAGE}`);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(GAP_MESSAGE);

    expect(bridgeDynamicProviders(fakeRuntime)).toEqual([]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
  });

  it("fires again after resetBridgeWarn()", () => {
    bridgeDynamicProviders(fakeRuntime);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);

    resetBridgeWarn();
    bridgeDynamicProviders(fakeRuntime);
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(2);
  });
});

describe("bridgeDynamicProviders hands the host provider the caller's context unchanged", () => {
  beforeEach(() => {
    resetBridgeWarn();
    resetApiProviders();
  });

  it("passes the normalized transcript through to the host streamSimple by identity", async () => {
    const runtime = await inMemoryRuntime();
    const testApi = "t-passthrough-api" as Api;
    const received: unknown[] = [];
    runtime.registerProvider("t-passthrough", {
      api: testApi,
      streamSimple: (_model, context) => {
        received.push(context);
        throw new Error("t-passthrough stub — records the context, never streams");
      },
    });

    expect(bridgeDynamicProviders(runtime)).toEqual([testApi]);
    const bridged = getApiProvider(testApi);
    expect(bridged).toBeTruthy();

    const context = normalizeContext({
      systemPrompt: "passthrough prompt",
      messages: [{ role: "user", content: "passthrough message", timestamp: 0 }],
    });
    expect(() => bridged?.streamSimple({ api: testApi } as Model<Api>, context)).toThrow(
      /t-passthrough stub/,
    );

    expect(received).toHaveLength(1);
    expect(
      received[0],
      "the bridge must forward the same context object: re-wrapping or rebuilding it would drop the transcript the caller normalized",
    ).toBe(context);
  });
});

describe("bridgeDynamicProviders re-bridges after resetApiProviders (B1-2 — /reload)", () => {
  beforeEach(() => {
    resetBridgeWarn();
    resetApiProviders();
  });

  it("register -> resetApiProviders -> re-bridge re-registers (idempotent-skip does not block it)", async () => {
    const runtime = await inMemoryRuntime();
    const testApi = "t-b1-2-reload-api" as Api;
    runtime.registerProvider("t-b1-2-reload", {
      api: testApi,
      streamSimple: () => {
        throw new Error("t-b1-2-reload stub — never invoked by this test");
      },
    });

    expect(bridgeDynamicProviders(runtime)).toEqual([testApi]);
    expect(getApiProvider(testApi)).toBeTruthy();

    resetApiProviders();
    expect(getApiProvider(testApi)).toBeFalsy();

    expect(bridgeDynamicProviders(runtime)).toEqual([testApi]);
    expect(getApiProvider(testApi)).toBeTruthy();
  });
});
