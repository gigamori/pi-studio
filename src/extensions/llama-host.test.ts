import { describe, expect, expectTypeOf, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type upstreamLlama from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/llama/index.js";
import llamaExtension from "virtual:pi-coding-agent/llama-extension";
import { dropProviderOfExcludedLlama, wrapLlamaExtension } from "./llama-host.ts";

type CommandOptions = Parameters<ExtensionAPI["registerCommand"]>[1];

describe("the type of the llama.cpp extension import", () => {
  it("is what coding-agent's own declaration says, an ExtensionFactory over the same ExtensionAPI", () => {
    expectTypeOf<Parameters<typeof upstreamLlama>[0]>().toEqualTypeOf<ExtensionAPI>();
    expectTypeOf<typeof upstreamLlama>().toExtend<ExtensionFactory>();
    expectTypeOf<typeof llamaExtension>().toEqualTypeOf<ExtensionFactory>();
    expect(typeof llamaExtension).toBe("function");
  });
});

describe("wrapLlamaExtension", () => {
  function makePi() {
    const commands = new Map<string, CommandOptions>();
    const registerProvider = vi.fn();
    const pi = {
      registerCommand: vi.fn((name: string, options: CommandOptions) => {
        commands.set(name, options);
      }),
      registerProvider,
      marker: "from-pi",
    } as unknown as ExtensionAPI;
    return { pi, commands, registerProvider };
  }

  const rpcContext = () => {
    let reads = 0;
    return {
      ctx: {
        mode: "rpc",
        get live() {
          reads += 1;
          return `read-${reads}`;
        },
        ui: { notify: vi.fn() },
      } as never,
      reads: () => reads,
    };
  };

  it("hands the llama command a context whose mode reads tui, and leaves its other properties live", async () => {
    const seen: Array<{ mode: unknown; live: unknown }> = [];
    const inner: ExtensionFactory = (pi) => {
      pi.registerCommand("llama", {
        description: "Manage llama.cpp router models",
        handler: async (_args, ctx) => {
          seen.push({ mode: ctx.mode, live: (ctx as unknown as { live: string }).live });
        },
      });
    };
    const { pi, commands } = makePi();
    await wrapLlamaExtension(inner)(pi);

    const { ctx, reads } = rpcContext();
    await commands.get("llama")!.handler("", ctx);
    await commands.get("llama")!.handler("", ctx);

    expect(seen.map((s) => s.mode)).toEqual(["tui", "tui"]);
    expect(seen.map((s) => s.live)).toEqual(["read-1", "read-2"]);
    expect(reads()).toBe(2);
    expect(commands.get("llama")!.description).toBe("Manage llama.cpp router models");
  });

  it("leaves every other command with the real context, and registers it unchanged", async () => {
    const other: CommandOptions = {
      description: "other",
      handler: vi.fn(async () => {}),
    };
    const inner: ExtensionFactory = (pi) => {
      pi.registerCommand("not-llama", other);
    };
    const { pi, commands } = makePi();
    await wrapLlamaExtension(inner)(pi);

    expect(commands.get("not-llama")).toBe(other);
    const { ctx } = rpcContext();
    await commands.get("not-llama")!.handler("", ctx);
    expect((other.handler as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toBe(ctx);
  });

  it("passes the provider registration and every other member through to pi", async () => {
    const provider = { id: "llama.cpp" };
    let marker: unknown;
    const inner: ExtensionFactory = (pi) => {
      pi.registerProvider(provider as never);
      marker = (pi as unknown as { marker: unknown }).marker;
    };
    const { pi, registerProvider } = makePi();
    await wrapLlamaExtension(inner)(pi);

    expect(registerProvider).toHaveBeenCalledTimes(1);
    expect(registerProvider).toHaveBeenCalledWith(provider);
    expect(marker).toBe("from-pi");
  });

  it("passes a registration by name and config through to pi with both arguments", async () => {
    const config = { baseUrl: "http://127.0.0.1:1" };
    const inner: ExtensionFactory = (pi) => {
      pi.registerProvider("llama.cpp", config as never);
    };
    const { pi, registerProvider } = makePi();
    await wrapLlamaExtension(inner)(pi);

    expect(registerProvider).toHaveBeenCalledTimes(1);
    expect(registerProvider).toHaveBeenCalledWith("llama.cpp", config);
  });

  it("awaits an inner factory that is asynchronous", async () => {
    let finished = false;
    const inner: ExtensionFactory = async () => {
      await Promise.resolve();
      finished = true;
    };
    await wrapLlamaExtension(inner)(makePi().pi);
    expect(finished).toBe(true);
  });

  it("makes pi's own llama command reach its manager path instead of the interactive-mode notice", async () => {
    const { pi, commands, registerProvider } = makePi();
    await wrapLlamaExtension(llamaExtension)(pi);
    expect(registerProvider).toHaveBeenCalledTimes(1);
    expect((registerProvider.mock.calls[0]![0] as { id: string }).id).toBe("llama.cpp");

    const notify = vi.fn();
    const getProviderAuth = vi.fn(async () => undefined);
    await commands.get("llama")!.handler("", {
      mode: "rpc",
      ui: { notify },
      modelRegistry: { getProviderAuth },
    } as never);

    expect(getProviderAuth).toHaveBeenCalledWith("llama.cpp");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toContain("/login llama.cpp");
    expect(notify.mock.calls[0]![0]).not.toContain("interactive mode");

    const bare = makePi();
    await llamaExtension(bare.pi);
    const bareNotify = vi.fn();
    await bare.commands.get("llama")!.handler("", {
      mode: "rpc",
      ui: { notify: bareNotify },
      modelRegistry: { getProviderAuth },
    } as never);
    expect(bareNotify.mock.calls[0]![0]).toContain("interactive mode");
  });
});

describe("dropProviderOfExcludedLlama", () => {
  const models = [
    { provider: "llama.cpp", id: "preset-a" },
    { provider: "zai", id: "faux-a" },
  ];

  function makeRegistry(registered: object | undefined) {
    const unregisterProvider = vi.fn();
    const registry = {
      getAll: () => models,
      getRegisteredNativeProvider: () => registered,
      unregisterProvider,
    } as never;
    return { registry, unregisterProvider };
  }

  async function registerThroughWrap(provider: { id: string }): Promise<void> {
    const inner: ExtensionFactory = (pi) => {
      pi.registerProvider(provider as never);
    };
    await wrapLlamaExtension(inner)({ registerProvider: vi.fn() } as unknown as ExtensionAPI);
  }

  it("removes the provider the wrapped extension registered, and returns its models", async () => {
    const provider = { id: "llama.cpp" };
    await registerThroughWrap(provider);
    const { registry, unregisterProvider } = makeRegistry(provider);

    expect(dropProviderOfExcludedLlama(registry, ["builtin:tool-search"])).toEqual([
      { provider: "llama.cpp", id: "preset-a" },
    ]);
    expect(unregisterProvider).toHaveBeenCalledTimes(1);
    expect(unregisterProvider).toHaveBeenCalledWith("llama.cpp");
  });

  it("leaves a provider with the same id that another extension registered", async () => {
    await registerThroughWrap({ id: "llama.cpp" });
    const { registry, unregisterProvider } = makeRegistry({ id: "llama.cpp" });

    expect(dropProviderOfExcludedLlama(registry, [])).toEqual([]);
    expect(unregisterProvider).not.toHaveBeenCalled();
  });

  it("leaves the provider while the built-in extension is loaded", async () => {
    const provider = { id: "llama.cpp" };
    await registerThroughWrap(provider);
    const { registry, unregisterProvider } = makeRegistry(provider);

    expect(dropProviderOfExcludedLlama(registry, ["builtin:llama.cpp"])).toEqual([]);
    expect(unregisterProvider).not.toHaveBeenCalled();
  });

  it("does nothing when no native provider is registered under the id", () => {
    const { registry, unregisterProvider } = makeRegistry(undefined);

    expect(dropProviderOfExcludedLlama(registry, [])).toEqual([]);
    expect(unregisterProvider).not.toHaveBeenCalled();
  });
});
