import { describe, expect, it, vi } from "vitest";
import { pbkdf2 } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agentDir = mkdtempSync(join(tmpdir(), "pi-auth-watch-busy-pool-"));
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

const PBKDF2_ITERATIONS = 200_000;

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
  };
}

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const waitFor = async (predicate: () => boolean, ms = 3000): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await settle(50);
  }
  return predicate();
};

function blockThreadPool(): Promise<void[]> {
  const jobs = 2 * (Number(process.env.UV_THREADPOOL_SIZE) || 4);
  return Promise.all(
    Array.from(
      { length: jobs },
      () =>
        new Promise<void>((resolve, reject) =>
          pbkdf2("password", "salt", PBKDF2_ITERATIONS, 64, "sha512", (err) =>
            err ? reject(err) : resolve(),
          ),
        ),
    ),
  );
}

describe("credential-store watch with a busy thread pool", () => {
  it("pushes the new row while login is still pending, when the thread pool is busy as the watch starts", async () => {
    const stored: string[] = [];
    const { host, posted } = makeHost({ modelRuntime: makeStuckRuntime(stored) });
    await settle(100);

    const busy = blockThreadPool();
    void new AuthModelController(host).handleLogin("anthropic", "api_key");

    const sawStored = await waitFor(() =>
      posted.some(
        (e) =>
          e.kind === "auth_providers" &&
          e.providers.some((p: any) => p.provider === "anthropic" && p.removable === true),
      ),
    );
    await busy;
    expect(sawStored).toBe(true);
  });
});
