import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { functionLeaves } from "@gigamori/pi-child-session-core";

/**
 * Provider registrations made by the bundled extension factories, by provider id: the function
 * values of each config (the same depth-3 walk child-session-core's provider sync and registration
 * comparison use) and each native provider object. Module-wide, because the bundled factories and
 * the functions they register are module-wide; an entry is never removed, so an id stays bundled
 * across services builds and reloads.
 */
const bundledRegistrations = new Map<string, WeakSet<object>>();
const warnedIds = new Set<string>();

const FUNCTION_DEPTH = 3;

type ProviderObject = { id: string };

function registrationParts(
  providerOrName: unknown,
  config: unknown,
): { id: string; values: object[] } | undefined {
  if (typeof providerOrName === "string") {
    return {
      id: providerOrName,
      values: functionLeaves(config, FUNCTION_DEPTH).map((l) => l.value),
    };
  }
  if (typeof providerOrName === "object" && providerOrName !== null) {
    const id = (providerOrName as Partial<ProviderObject>).id;
    if (typeof id === "string") return { id, values: [providerOrName] };
  }
  return undefined;
}

function record(providerOrName: unknown, config: unknown): void {
  const parts = registrationParts(providerOrName, config);
  if (!parts) return;
  let values = bundledRegistrations.get(parts.id);
  if (!values) {
    values = new WeakSet();
    bundledRegistrations.set(parts.id, values);
  }
  for (const value of parts.values) values.add(value);
}

/**
 * Wrap a bundled extension factory so every provider it registers through `pi.registerProvider`
 * (at load time or later through a captured `pi`) is recorded in the bundled registration ledger
 * before it is passed on unchanged.
 */
export function recordBundledProviders(factory: ExtensionFactory): ExtensionFactory {
  return (pi) => {
    const registerProvider = (providerOrName: unknown, config?: unknown): void => {
      record(providerOrName, config);
      (pi.registerProvider as (providerOrName: unknown, config?: unknown) => void)(
        providerOrName,
        config,
      );
    };
    const recorded = new Proxy(pi, {
      get: (target, key) =>
        key === "registerProvider" ? registerProvider : Reflect.get(target, key, target),
    }) as ExtensionAPI;
    return factory(recorded);
  };
}

/**
 * Whether a registration may reach the host runtime: an id no bundled factory registered always
 * may pass; a bundled id may pass only when every function (or the native provider object) it carries was
 * registered by a bundled factory. This keeps the autoloaded `packages:` copy of a bundled package
 * — whose extension dedupeAutoloadedExtensions drops but whose setup and async re-registrations
 * still run — from replacing the bundled copy's provider functions.
 */
function admits(providerOrName: unknown, config: unknown): boolean {
  const parts = registrationParts(providerOrName, config);
  if (!parts) return true;
  const values = bundledRegistrations.get(parts.id);
  if (!values || parts.values.every((value) => values.has(value))) return true;
  if (!warnedIds.has(parts.id)) {
    warnedIds.add(parts.id);
    console.warn(
      `[pi-studio] Ignored a registration of the bundled provider "${parts.id}" that does not come from the bundled extension (an autoloaded copy of a bundled package).`,
    );
  }
  return false;
}

/** The two host runtime registration entry points the ledger gate wraps. */
export interface BundledProviderGateTarget {
  registerProvider(name: string, config: never): void;
  registerNativeProvider(provider: never): void;
}

/**
 * Gate the runtime's two provider registration entry points with the bundled registration ledger.
 * Every registration into the host runtime (services flush, runner rebind, provider actions, the
 * ModelRegistry facade) passes through them.
 */
export function gateBundledProviderRegistrations(runtime: BundledProviderGateTarget): void {
  const registerProvider = runtime.registerProvider.bind(runtime) as (
    name: string,
    config: unknown,
  ) => void;
  const registerNativeProvider = runtime.registerNativeProvider.bind(runtime) as (
    provider: unknown,
  ) => void;
  runtime.registerProvider = ((name: string, config: unknown) => {
    if (admits(name, config)) registerProvider(name, config);
  }) as BundledProviderGateTarget["registerProvider"];
  runtime.registerNativeProvider = ((provider: unknown) => {
    if (admits(provider, undefined)) registerNativeProvider(provider);
  }) as BundledProviderGateTarget["registerNativeProvider"];
}
