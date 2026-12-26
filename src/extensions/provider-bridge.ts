import { platform } from "../core/platform.ts";
import type { Api, Model, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import { getApiProvider, registerApiProvider } from "@earendil-works/pi-ai/compat";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

// Fail-visible seam: the runtime's dynamic-provider enumeration surface
// (`getRegisteredProviderIds` / `getRegisteredProviderConfig`) is a pi-mono
// public API. If a rename makes it unavailable, warn once per session (re)build
// instead of silently degrading to an empty bridge result.
let bridgeWarned = false;

function warnBridgeGapOnce(message: string): void {
  if (bridgeWarned) return;
  bridgeWarned = true;
  console.warn(`[provider-bridge] ${message}`);
  // Fire-and-forget: do not await the toast thenable.
  platform().ui.notify("warning", message);
}

/** Reset the warn-once guard. Called per chat-session (re)build. */
export function resetBridgeWarn(): void {
  bridgeWarned = false;
}

/**
 * Bridge dynamically-registered API providers from the agent's ModelRuntime
 * into THIS bundle's pi-ai api registry.
 *
 * Why: providers registered via `pi.registerProvider()` (e.g. the
 * `claude-agent-sdk` model provider from a runtime extension) land in the
 * ModelRuntime's pi-ai module instance, which is NOT the statically-bundled
 * pi-ai instance that bundled code uses. Without this bridge, a bundled
 * `complete()` / `stream()` call on such a provider's model throws
 * "No API provider registered for api: <api>". The bridge is for bundled code
 * that calls those global functions; code that goes through the ModelRuntime
 * (`session.agent.streamFunction`, `ctx.modelRegistry`) does not need it.
 * Each named-config registration retains its `api` and `streamSimple` in the
 * runtime's extension-provider config (`getRegisteredProviderConfig`); we copy
 * it into the bundled registry so `complete()` can resolve it.
 *
 * Idempotent: skips any api already resolvable in the bundled registry.
 * Returns the list of api ids that were newly bridged.
 */
export function bridgeDynamicProviders(modelRuntime: ModelRuntime): string[] {
  if (
    typeof modelRuntime?.getRegisteredProviderIds !== "function" ||
    typeof modelRuntime?.getRegisteredProviderConfig !== "function"
  ) {
    warnBridgeGapOnce(
      "host providers unavailable (modelRuntime.getRegisteredProviderIds/getRegisteredProviderConfig missing) — bridged models may fail with 'No API provider registered'",
    );
    return [];
  }

  const bridged: string[] = [];
  for (const providerId of modelRuntime.getRegisteredProviderIds()) {
    const config = modelRuntime.getRegisteredProviderConfig(providerId);
    const api = config?.api;
    const streamSimple = config?.streamSimple;
    if (!api || typeof streamSimple !== "function") continue;
    if (getApiProvider(api)) continue; // already resolvable in this registry
    registerApiProvider(
      {
        api,
        stream: (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) =>
          streamSimple(model, context, options),
        streamSimple: (
          model: Model<Api>,
          context: TranscriptContext,
          options?: SimpleStreamOptions,
        ) => streamSimple(model, context, options),
      } as never,
      `pi-studio:bridge:${providerId}`,
    );
    bridged.push(api);
  }
  return bridged;
}
