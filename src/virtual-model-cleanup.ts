import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

export interface VirtualModelKey {
  provider: string;
  id: string;
}

export type VirtualModelRegistry = Pick<
  ModelRuntime,
  "getModels" | "getPhysicalModel" | "unregisterVirtualModel"
>;

export type VirtualModelRegistrar = Pick<ModelRuntime, "registerVirtualModel">;

type VirtualModelDefinition = Parameters<ModelRuntime["registerVirtualModel"]>[0];

/** The definition registered under each provider and id key (`virtualModelKey`). */
type Registered = Map<string, VirtualModelDefinition>;

export function virtualModelKey(provider: string, id: string): string {
  return `${provider}\0${id}`;
}

/** The provider and id of every virtual model the runtime has now. */
export function listVirtualModels(runtime: VirtualModelRegistry): VirtualModelKey[] {
  return runtime
    .getModels()
    .filter((model) => !runtime.getPhysicalModel(model.provider, model.id))
    .map((model) => ({ provider: model.provider, id: model.id }));
}

/**
 * Which main session's services (an owner, `SessionServicesOwner`) registered which virtual
 * models on the window's one ModelRuntime. Each owner loads its own extension instances, and the
 * runtime keeps no record of who registered a model: a registration under a provider and id that
 * is already registered replaces it without a trace, and `unregisterVirtualModel` removes it
 * whoever registered it. So one owner's reload or close must not remove by itself a model that
 * another live owner registered too.
 *
 * A registration is attributed to the owners whose scope is open while it is made: the owner's
 * build together with its session's creation (`begin`), and the session's reload (`reload`).
 * Scopes may overlap; a registration made in two is attributed to both, which only keeps a model
 * longer. A registration made outside every scope (an extension's command, tool or event handler)
 * is attributed to no owner and is never removed.
 *
 * Wraps `registerVirtualModel` on the runtime instance: every path that registers one (the
 * services build, an extension runner's bind, the `ModelRegistry` facade) calls the method on
 * this instance, so the instance's own property reaches all of them. A registration that throws
 * is not recorded.
 */
export interface VirtualModelLedger {
  /**
   * Opens a scope for an owner being built. Call the returned function once, with the owner to
   * record what was registered in the scope for it, or with nothing to drop the scope.
   */
  begin(): (owner?: object) => void;
  /**
   * Runs `run` (the owner's session reload) in a scope, then releases, as `release` does, the
   * models the owner had registered and did not register again; the ones registered again are
   * never removed, so they cannot be missing while the reload runs. Nothing is removed when `run`
   * throws. Returns the provider and id of each model removed.
   */
  reload(owner: object, run: () => Promise<void>): Promise<VirtualModelKey[]>;
  /**
   * Forgets the owner (its session is closed) and, for each model it registered that the runtime
   * still has: removes it when no other live owner registered it; otherwise, when the runtime holds
   * this owner's definition (it registered last), registers again the definition of another owner,
   * so the route that requests use is not one of the closed session's extensions. Returns the
   * provider and id of each model removed, so that the model picker can drop their rows.
   */
  release(owner: object): VirtualModelKey[];
}

export function createVirtualModelLedger(
  runtime: VirtualModelRegistry & VirtualModelRegistrar,
): VirtualModelLedger {
  const open = new Set<Registered>();
  const byOwner = new Map<object, Registered>();
  const current: Registered = new Map();
  const register = runtime.registerVirtualModel.bind(runtime);
  runtime.registerVirtualModel = (definition) => {
    register(definition);
    const key = virtualModelKey(definition.provider, definition.id);
    current.set(key, definition);
    for (const scope of open) scope.set(key, definition);
  };

  const openScope = (): Registered => {
    const scope: Registered = new Map();
    open.add(scope);
    return scope;
  };

  // Re-inserted so that the owner that recorded last comes last.
  const record = (owner: object, registered: Registered) => {
    const merged: Registered = byOwner.get(owner) ?? new Map();
    for (const [key, definition] of registered) merged.set(key, definition);
    byOwner.delete(owner);
    byOwner.set(owner, merged);
  };

  const drop = (owner: object, dropped: Registered, kept: Registered): VirtualModelKey[] => {
    const present = new Set(
      listVirtualModels(runtime).map((model) => virtualModelKey(model.provider, model.id)),
    );
    const removed: VirtualModelKey[] = [];
    for (const [key, definition] of dropped) {
      if (kept.has(key) || !present.has(key)) continue;
      const others: VirtualModelDefinition[] = [];
      for (const [other, registered] of byOwner) {
        const held = other === owner ? undefined : registered.get(key);
        if (held) others.push(held);
      }
      if (others.length === 0) {
        runtime.unregisterVirtualModel(definition.provider, definition.id);
        current.delete(key);
        removed.push({ provider: definition.provider, id: definition.id });
        continue;
      }
      if (current.get(key) !== definition) continue;
      const replacement = others.filter((held) => held !== definition).at(-1);
      if (!replacement) continue;
      register(replacement);
      current.set(key, replacement);
    }
    return removed;
  };

  return {
    begin() {
      const scope = openScope();
      return (owner) => {
        open.delete(scope);
        if (owner) record(owner, scope);
      };
    },
    async reload(owner, run) {
      const scope = openScope();
      try {
        await run();
      } catch (error) {
        open.delete(scope);
        record(owner, scope);
        throw error;
      }
      open.delete(scope);
      const previous: Registered = byOwner.get(owner) ?? new Map();
      byOwner.delete(owner);
      byOwner.set(owner, scope);
      return drop(owner, previous, scope);
    },
    release(owner) {
      const registered = byOwner.get(owner);
      if (!registered) return [];
      byOwner.delete(owner);
      return drop(owner, registered, new Map());
    },
  };
}
