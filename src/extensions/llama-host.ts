// llama-host.ts — pi-studio's wrap of pi's llama.cpp extension (the built-in `llama.cpp`).
//
// pi-studio binds sessions as `"rpc"`, and upstream's `llama` command shows its manager (a
// `ctx.ui.custom` screen) only when `ctx.mode` is `"tui"`; otherwise it posts "/llama is available
// in interactive mode". The wrap registers the command with a handler that hands the inner handler
// a context whose `mode` reads `"tui"`, as mcp-host.ts does for `/mcp`. Every other call, the
// provider registration included, reaches pi unchanged.
//
// Source: pi coding-agent `extensions/llama/index.ts`, the `ctx.mode !== "tui"` check in the
// `llama` command handler (v1.10.0 lines 183-186). Remove it when upstream shows the manager in
// `"rpc"` mode.
//
// The wrap also records each provider object the extension registers (`registeredByBuiltinLlama`),
// so `dropProviderOfExcludedLlama` can tell the extension's provider from another one with the same
// id. It still hands the registration to pi unchanged.

import type { Provider } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionFactory,
  ModelRegistry,
  ProviderConfig,
} from "@earendil-works/pi-coding-agent";
import { withTuiMode } from "./mcp-host.ts";

type CommandOptions = Parameters<ExtensionAPI["registerCommand"]>[1];

// PARITY SOURCE: pi coding-agent extensions/llama/index.ts (registerCommand("llama")). Not exported, so the name is duplicated here.
const LLAMA_COMMAND = "llama";

// PARITY SOURCE: pi coding-agent extensions/llama/provider.ts (LLAMA_PROVIDER_ID). Not exported, so the id is duplicated here.
const LLAMA_PROVIDER_ID = "llama.cpp";

/** The path the resource loader gives the built-in `llama.cpp` extension. */
const LLAMA_BUILTIN_PATH = "builtin:llama.cpp";

/** The two forms of `pi.registerProvider`: a native provider object, or a name with a config. */
type RegisterProviderArgs = [provider: Provider] | [name: string, config: ProviderConfig];

/**
 * The provider objects the wrapped extension registered, as native providers. Module-wide, like the
 * factory it belongs to: each load of a session registers a new object, and an entry goes away with
 * its object. A provider another extension registers under the same id is not in it.
 */
const registeredByBuiltinLlama = new WeakSet<Provider>();

/** The `llama` command's options, with a handler that runs as if the session were interactive. */
function showManagerInRpc(options: CommandOptions): CommandOptions {
  return {
    ...options,
    handler: (args, ctx) => options.handler(args, withTuiMode(ctx)),
  };
}

/**
 * After a reload: remove the `llama.cpp` provider from the shared registry when the session's
 * extensions no longer include the built-in `llama.cpp` (`-builtin:llama.cpp` or `!builtin:*` in
 * settings.json `extensions`). pi's extension registers the provider and never removes it, and
 * `session.reload()` leaves the shared ModelRuntime's registrations in place, so without this the
 * provider stays selectable and keeps polling its server after the extension is gone. Reloading
 * with the exclusion removed registers the provider again. Only the provider object the built-in
 * extension registered is removed: another extension's provider with the id `llama.cpp` (a
 * decision server named so, for one) stays. Returns the models the provider had (empty when nothing
 * was removed), so the caller can drop their rows from an open model picker.
 */
export function dropProviderOfExcludedLlama(
  registry: Pick<ModelRegistry, "getAll" | "getRegisteredNativeProvider" | "unregisterProvider">,
  loadedExtensionPaths: readonly string[],
): Array<{ provider: string; id: string }> {
  if (loadedExtensionPaths.includes(LLAMA_BUILTIN_PATH)) return [];
  const registered = registry.getRegisteredNativeProvider(LLAMA_PROVIDER_ID);
  if (!registered || !registeredByBuiltinLlama.has(registered)) return [];
  const models = registry
    .getAll()
    .filter((model) => model.provider === LLAMA_PROVIDER_ID)
    .map(({ provider, id }) => ({ provider, id }));
  registry.unregisterProvider(LLAMA_PROVIDER_ID);
  return models;
}

/**
 * Wrap pi's llama.cpp extension factory so `/llama` shows its manager in pi-studio, and so the
 * provider objects it registers are recorded for `dropProviderOfExcludedLlama`.
 */
export function wrapLlamaExtension(inner: ExtensionFactory): ExtensionFactory {
  return async (pi: ExtensionAPI) => {
    const innerApi = new Proxy(pi, {
      get(target, prop) {
        if (prop === "registerCommand") {
          return (name: string, options: CommandOptions) =>
            target.registerCommand(
              name,
              name === LLAMA_COMMAND ? showManagerInRpc(options) : options,
            );
        }
        if (prop === "registerProvider") {
          return (...args: RegisterProviderArgs) => {
            if (args.length === 1) {
              registeredByBuiltinLlama.add(args[0]);
              target.registerProvider(args[0]);
            } else {
              target.registerProvider(args[0], args[1]);
            }
          };
        }
        return Reflect.get(target, prop, target);
      },
    });
    await inner(innerApi);
  };
}
