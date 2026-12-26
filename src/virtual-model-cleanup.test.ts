import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryCredentialStore, fauxProvider } from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  createAgentSessionServices,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { createVirtualModelLedger } from "./virtual-model-cleanup.ts";

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "virtual-model-cleanup-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function createRuntime() {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  return runtime;
}

function virtualKeys(runtime: ModelRuntime): string[] {
  return runtime
    .getModels()
    .filter((model) => !runtime.getPhysicalModel(model.provider, model.id))
    .map((model) => `${model.provider}/${model.id}`)
    .sort();
}

function register(api: Parameters<ExtensionFactory>[0], id: string): void {
  api.registerVirtualModel({
    provider: "router",
    id,
    name: id,
    route: () => ({ model: faux.getModel(), thinkingLevel: "off" }),
  });
}

const extensionWith =
  (...ids: string[]): ExtensionFactory =>
  (api) => {
    for (const id of ids) register(api, id);
  };

function buildServices(runtime: ModelRuntime, ...factories: ExtensionFactory[]) {
  return createAgentSessionServices({
    cwd,
    agentDir,
    modelRuntime: runtime,
    resourceLoaderOptions: {
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: factories,
    },
  });
}

describe("the virtual model ledger", () => {
  function routed(label: string, calls: string[]) {
    return {
      provider: "router",
      id: "shared",
      name: "shared",
      route: () => {
        calls.push(label);
        return { model: faux.getModel(), thinkingLevel: "off" as const };
      },
    };
  }

  async function routeOnce(runtime: ModelRuntime, id: string): Promise<void> {
    const model = runtime.getModel("router", id);
    expect(model).toBeDefined();
    await runtime
      .resolveModel(model!, [], { reason: "direct", thinkingLevel: "off" } as any)
      .catch(() => undefined);
  }

  it("records what a services build registers for the owner it is built for, and removes it when that owner is released", async () => {
    const runtime = await createRuntime();
    const ledger = createVirtualModelLedger(runtime);
    const owner = {};
    const recorded = ledger.begin();
    await buildServices(runtime, extensionWith("a", "b"));
    recorded(owner);
    expect(virtualKeys(runtime)).toEqual(["router/a", "router/b"]);

    const removed = ledger.release(owner);

    expect(removed).toEqual([
      { provider: "router", id: "a" },
      { provider: "router", id: "b" },
    ]);
    expect(virtualKeys(runtime)).toEqual([]);
  });

  it("keeps a model another live owner registered too when one owner is released, and removes it with the last", async () => {
    const runtime = await createRuntime();
    const ledger = createVirtualModelLedger(runtime);
    const first = {};
    const second = {};
    let recorded = ledger.begin();
    await buildServices(runtime, extensionWith("shared", "own"));
    recorded(first);
    recorded = ledger.begin();
    await buildServices(runtime, extensionWith("shared"));
    recorded(second);

    expect(ledger.release(first)).toEqual([{ provider: "router", id: "own" }]);
    expect(virtualKeys(runtime)).toEqual(["router/shared"]);

    expect(ledger.release(second)).toEqual([{ provider: "router", id: "shared" }]);
    expect(virtualKeys(runtime)).toEqual([]);
  });

  it("registers again the definition of a live owner when the released owner registered last, so requests no longer reach the released one's route", async () => {
    const runtime = await createRuntime();
    const ledger = createVirtualModelLedger(runtime);
    const calls: string[] = [];
    const kept = {};
    const closed = {};
    let recorded = ledger.begin();
    runtime.registerVirtualModel(routed("kept", calls));
    recorded(kept);
    recorded = ledger.begin();
    runtime.registerVirtualModel(routed("closed", calls));
    recorded(closed);
    await routeOnce(runtime, "shared");
    expect(calls).toEqual(["closed"]);

    expect(ledger.release(closed)).toEqual([]);
    await routeOnce(runtime, "shared");

    expect(calls).toEqual(["closed", "kept"]);
  });

  it("leaves the live owner's definition in place when the released owner did not register last", async () => {
    const runtime = await createRuntime();
    const ledger = createVirtualModelLedger(runtime);
    const calls: string[] = [];
    const closed = {};
    const kept = {};
    let recorded = ledger.begin();
    runtime.registerVirtualModel(routed("closed", calls));
    recorded(closed);
    recorded = ledger.begin();
    runtime.registerVirtualModel(routed("kept", calls));
    recorded(kept);
    const register = vi.spyOn(runtime, "registerVirtualModel");

    ledger.release(closed);
    await routeOnce(runtime, "shared");

    expect(register).not.toHaveBeenCalled();
    expect(calls).toEqual(["kept"]);
  });

  it("on a reload removes only what the owner registered before, did not register again and no other live owner registered", async () => {
    const runtime = await createRuntime();
    const ledger = createVirtualModelLedger(runtime);
    const reloaded = {};
    const other = {};
    let recorded = ledger.begin();
    await buildServices(runtime, extensionWith("again", "dropped", "elsewhere"));
    recorded(reloaded);
    recorded = ledger.begin();
    await buildServices(runtime, extensionWith("elsewhere", "theirs"));
    recorded(other);
    const unregister = vi.spyOn(runtime, "unregisterVirtualModel");

    const removed = await ledger.reload(reloaded, async () => {
      await buildServices(runtime, extensionWith("again"));
    });

    expect(removed).toEqual([{ provider: "router", id: "dropped" }]);
    expect(unregister.mock.calls).toEqual([["router", "dropped"]]);
    expect(virtualKeys(runtime)).toEqual(["router/again", "router/elsewhere", "router/theirs"]);
    expect(ledger.release(reloaded)).toEqual([{ provider: "router", id: "again" }]);
  });

  it("removes nothing when the reload throws", async () => {
    const runtime = await createRuntime();
    const ledger = createVirtualModelLedger(runtime);
    const owner = {};
    const recorded = ledger.begin();
    await buildServices(runtime, extensionWith("a", "b"));
    recorded(owner);

    await expect(
      ledger.reload(owner, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    expect(virtualKeys(runtime)).toEqual(["router/a", "router/b"]);
    expect(ledger.release(owner)).toHaveLength(2);
  });

  it("never removes a model registered outside every scope, and drops a scope closed without an owner", async () => {
    const runtime = await createRuntime();
    const ledger = createVirtualModelLedger(runtime);
    const owner = {};
    runtime.registerVirtualModel(routed("loose", []));
    const dropped = ledger.begin();
    await buildServices(runtime, extensionWith("unowned"));
    dropped();

    expect(ledger.release(owner)).toEqual([]);
    expect(virtualKeys(runtime)).toEqual(["router/shared", "router/unowned"]);
  });
});
