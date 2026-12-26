import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { type CachedServices, isChildServicesHeld } from "@gigamori/pi-child-session-core";

/** What `closeAllSessions` waits for besides the runtimes of the bundles the cache holds. */
export interface RetiredServicesWaits {
  /** The runtimes of bundles taken out of the cache while a child still held them. */
  readonly runtimes: ModelRuntime[];
  /** The `dispose()` of each retired runtime that was disposed, until it settles. */
  readonly writes: Promise<void>[];
}

/**
 * The child-services cache the subagent tool gets (a `Map`, as it expects), which also keeps what
 * leaves it. A bundle leaves by `set` over its key (a request found the bundle held and built
 * another), by `delete` (a child that did not confirm its stop) and by `clear` (a rebuild of the
 * tool). The map then no longer reaches its `ModelRuntime`, which may still have a credential write
 * in progress (an OAuth refresh may already have spent the single-use refresh token), so the
 * window's shutdown must still be able to wait for it.
 *
 * A bundle that left while a child still held it (`isChildServicesHeld`) is kept: its runtime is in
 * use and is not disposed. Once its lease is released it can never be handed out again, so its
 * runtime is disposed (no new OAuth refresh starts on it) and the bundle is dropped; the promise of
 * `dispose()` stays until it settles. A child that did not confirm its stop never releases its
 * lease, so its bundle stays kept. The lease marks are re-read when the cache changes and in
 * `retiredWaits`.
 *
 * `set`, `delete` and `clear` do not throw whatever happens to a bundle: the subagent calls them
 * while it starts or ends a child.
 */
export class SubagentServicesCache extends Map<string, CachedServices> {
  /** Bundles that left the cache while held, until their lease is released. */
  private readonly heldRetired = new Set<CachedServices>();

  private readonly retiredWrites = new Set<Promise<void>>();

  override set(key: string, value: CachedServices): this {
    const replaced = this.get(key);
    super.set(key, value);
    this.sweep();
    if (replaced && replaced !== value) this.retire(replaced);
    return this;
  }

  override delete(key: string): boolean {
    const removed = this.get(key);
    const deleted = super.delete(key);
    this.sweep();
    if (removed) this.retire(removed);
    return deleted;
  }

  override clear(): void {
    const removed = [...this.values()];
    super.clear();
    this.sweep();
    for (const services of removed) this.retire(services);
  }

  /**
   * What `closeAllSessions` waits for on top of the cache's own bundles: the runtimes of retired
   * bundles that are still held, and the writes of the ones disposed. Moves a bundle whose lease
   * was released since it left to the disposed ones first.
   */
  retiredWaits(): RetiredServicesWaits {
    this.sweep();
    return {
      runtimes: [...this.heldRetired].map((services) => services.modelRuntime),
      writes: [...this.retiredWrites],
    };
  }

  private retire(services: CachedServices): void {
    if (isChildServicesHeld(services)) this.heldRetired.add(services);
    else this.disposeRuntime(services);
  }

  /** Disposes the runtime of each retired bundle whose lease was released. */
  private sweep(): void {
    for (const services of [...this.heldRetired]) {
      if (isChildServicesHeld(services)) continue;
      this.heldRetired.delete(services);
      this.disposeRuntime(services);
    }
  }

  private disposeRuntime(services: CachedServices): void {
    let disposed: Promise<void>;
    try {
      disposed = services.modelRuntime.dispose();
    } catch (error) {
      console.warn("[pi-studio] a retired child runtime could not be disposed:", error);
      return;
    }
    const tracked: Promise<void> = disposed
      .then(
        () => undefined,
        (error: unknown) => {
          console.warn("[pi-studio] a retired child runtime did not settle its writes:", error);
        },
      )
      .then(() => {
        this.retiredWrites.delete(tracked);
      });
    this.retiredWrites.add(tracked);
  }
}
