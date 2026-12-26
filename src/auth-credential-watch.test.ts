import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentDir = mkdtempSync(join(tmpdir(), "pi-auth-watch-"));
const authPath = join(agentDir, "auth.json");
writeFileSync(authPath, "{}");

vi.mock("vscode", () => ({
  window: { showErrorMessage: vi.fn(), showInformationMessage: vi.fn(), showQuickPick: vi.fn() },
  workspace: { getConfiguration: () => ({ get: () => "", update: vi.fn() }) },
  env: { openExternal: vi.fn() },
  Uri: { parse: vi.fn() },
  ConfigurationTarget: { Global: 1 },
  CancellationTokenSource: class {
    token = {};
    cancel(): void {}
    dispose(): void {}
  },
}));

vi.mock("@earendil-works/pi-coding-agent", () => ({ getAgentDir: () => agentDir }));

const { AuthModelController } = await import("./auth-model-controller.ts");
import type { AuthModelHost } from "./auth-model-controller.ts";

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
    saveSettingsToCurrentTab: vi.fn(),
    inputViaWebView: vi.fn(),
    ...overrides,
  } as unknown as AuthModelHost;
  return { host, posted };
}

function makeStuckRuntime(stored: string[]) {
  return {
    getProviders: () => [{ id: "anthropic", auth: { apiKey: {} } }],
    getProviderAuthStatus: () => ({ configured: false }),
    isUsingOAuth: () => false,
    listCredentials: async () => stored.map((providerId) => ({ providerId, type: "api_key" })),
    refresh: vi.fn().mockResolvedValue({ aborted: false, errors: new Map() }),
    login: () =>
      new Promise<never>(() => {
        stored.push("anthropic");
        writeFileSync(authPath, JSON.stringify({ anthropic: { type: "api_key", key: "sk" } }));
      }),
    logout: () =>
      new Promise<never>(() => {
        stored.length = 0;
        writeFileSync(authPath, "{}");
      }),
  };
}

const waitFor = async (predicate: () => boolean, ms = 3000): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return predicate();
};

describe("credential-store watch during login/logout", () => {
  it("pushes the new row while login is still pending", async () => {
    const stored: string[] = [];
    const { host, posted } = makeHost({ modelRuntime: makeStuckRuntime(stored) });
    void new AuthModelController(host).handleLogin("anthropic", "api_key");

    const sawStored = await waitFor(() =>
      posted.some(
        (e) =>
          e.kind === "auth_providers" &&
          e.providers.some((p: any) => p.provider === "anthropic" && p.removable === true),
      ),
    );
    expect(posted.some((e) => e.kind === "auth_done")).toBe(false);
    expect(sawStored).toBe(true);
  });

  it("pushes the cleared row while logout is still pending", async () => {
    const stored: string[] = ["anthropic"];
    writeFileSync(authPath, JSON.stringify({ anthropic: { type: "api_key", key: "sk" } }));
    const { host, posted } = makeHost({ modelRuntime: makeStuckRuntime(stored) });
    void new AuthModelController(host).handleRemoveApiKey("anthropic");

    const sawUnset = await waitFor(() =>
      posted.some(
        (e) =>
          e.kind === "auth_providers" &&
          e.providers.some((p: any) => p.provider === "anthropic" && p.removable === false),
      ),
    );
    expect(sawUnset).toBe(true);
  });
});
