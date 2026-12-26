import { afterEach, describe, expect, it, vi } from "vitest";
import { SubagentServicesCache } from "./subagent-services-cache.ts";

const LEASES_KEY = Symbol.for("@gigamori/pi-child-session-core:services-leases");

function leaseMarks(): WeakSet<object> {
  const host = globalThis as { [LEASES_KEY]?: WeakSet<object> };
  host[LEASES_KEY] ??= new WeakSet<object>();
  return host[LEASES_KEY];
}

function bundle(dispose: () => Promise<void> = async () => {}): any {
  return { modelRuntime: { dispose: vi.fn(dispose), settleCredentialWrites: vi.fn() } };
}

function held(services: object): void {
  leaseMarks().add(services);
}

function released(services: object): void {
  leaseMarks().delete(services);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SubagentServicesCache", () => {
  it("is a Map that holds what is set and takes nothing out by itself", () => {
    const cache = new SubagentServicesCache();
    const first = bundle();
    cache.set("a", first);

    expect(cache).toBeInstanceOf(Map);
    expect(cache.get("a")).toBe(first);
    expect(cache.size).toBe(1);
    expect(first.modelRuntime.dispose).not.toHaveBeenCalled();
    expect(cache.retiredWaits()).toEqual({ runtimes: [], writes: [] });
  });

  it("disposes the runtime of a bundle replaced under its key when no child holds it, and keeps its write", async () => {
    const cache = new SubagentServicesCache();
    const old = bundle();
    const fresh = bundle();
    cache.set("a", old);

    cache.set("a", fresh);

    expect(cache.get("a")).toBe(fresh);
    expect(old.modelRuntime.dispose).toHaveBeenCalledTimes(1);
    expect(fresh.modelRuntime.dispose).not.toHaveBeenCalled();
    expect(cache.retiredWaits().writes).toHaveLength(1);
    await Promise.all(cache.retiredWaits().writes);
    expect(cache.retiredWaits().writes).toHaveLength(0);
  });

  it("does not retire a bundle set again under its own key", () => {
    const cache = new SubagentServicesCache();
    const only = bundle();
    cache.set("a", only);

    cache.set("a", only);

    expect(only.modelRuntime.dispose).not.toHaveBeenCalled();
  });

  it("keeps a replaced bundle that a child still holds, and disposes nothing of it", () => {
    const cache = new SubagentServicesCache();
    const old = bundle();
    held(old);
    cache.set("a", old);

    cache.set("a", bundle());

    expect(old.modelRuntime.dispose).not.toHaveBeenCalled();
    expect(cache.retiredWaits()).toEqual({ runtimes: [old.modelRuntime], writes: [] });
    released(old);
  });

  it("retires a bundle taken out by delete the same way, held or not", () => {
    const cache = new SubagentServicesCache();
    const idle = bundle();
    const busy = bundle();
    held(busy);
    cache.set("idle", idle);
    cache.set("busy", busy);

    expect(cache.delete("idle")).toBe(true);
    expect(cache.delete("busy")).toBe(true);
    expect(cache.delete("missing")).toBe(false);

    expect(idle.modelRuntime.dispose).toHaveBeenCalledTimes(1);
    expect(busy.modelRuntime.dispose).not.toHaveBeenCalled();
    expect(cache.retiredWaits().runtimes).toEqual([busy.modelRuntime]);
    released(busy);
  });

  it("retires every bundle clear drops, held or not", () => {
    const cache = new SubagentServicesCache();
    const idle = bundle();
    const busy = bundle();
    held(busy);
    cache.set("idle", idle);
    cache.set("busy", busy);

    cache.clear();

    expect(cache.size).toBe(0);
    expect(idle.modelRuntime.dispose).toHaveBeenCalledTimes(1);
    expect(busy.modelRuntime.dispose).not.toHaveBeenCalled();
    expect(cache.retiredWaits().runtimes).toEqual([busy.modelRuntime]);
    released(busy);
  });

  it("disposes a held retired bundle the next time the cache changes after its lease was released", () => {
    const cache = new SubagentServicesCache();
    const busy = bundle();
    held(busy);
    cache.set("busy", busy);
    cache.clear();
    expect(busy.modelRuntime.dispose).not.toHaveBeenCalled();

    released(busy);
    cache.set("other", bundle());

    expect(busy.modelRuntime.dispose).toHaveBeenCalledTimes(1);
    expect(cache.retiredWaits().runtimes).toEqual([]);
    expect(cache.retiredWaits().writes).toHaveLength(1);
  });

  it("moves a held retired bundle to the disposed ones when the waits are read after its lease was released", () => {
    const cache = new SubagentServicesCache();
    const busy = bundle();
    held(busy);
    cache.set("busy", busy);
    cache.delete("busy");

    released(busy);
    const waits = cache.retiredWaits();

    expect(busy.modelRuntime.dispose).toHaveBeenCalledTimes(1);
    expect(waits.runtimes).toEqual([]);
    expect(waits.writes).toHaveLength(1);
  });

  it("keeps a bundle whose lease is never released, as a child that did not confirm its stop leaves it", () => {
    const cache = new SubagentServicesCache();
    const stuck = bundle();
    held(stuck);
    cache.set("stuck", stuck);
    cache.delete("stuck");
    cache.set("other", bundle());
    cache.clear();

    expect(stuck.modelRuntime.dispose).not.toHaveBeenCalled();
    expect(cache.retiredWaits().runtimes).toEqual([stuck.modelRuntime]);
    released(stuck);
  });

  it("keeps the write of a disposed runtime until it settles", async () => {
    const cache = new SubagentServicesCache();
    let finish!: () => void;
    const old = bundle(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    cache.set("a", old);
    cache.delete("a");

    const [write] = cache.retiredWaits().writes;
    let settled = false;
    void write!.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    finish();
    await write;

    expect(cache.retiredWaits().writes).toEqual([]);
  });

  it("does not throw when a runtime cannot be disposed, and does not keep a rejected write", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cache = new SubagentServicesCache();
    const throwing = bundle();
    throwing.modelRuntime.dispose.mockImplementation(() => {
      throw new Error("cannot dispose");
    });
    const rejecting = bundle(async () => {
      throw new Error("write failed");
    });
    cache.set("throwing", throwing);
    cache.set("rejecting", rejecting);

    expect(() => cache.clear()).not.toThrow();
    expect(() => cache.delete("throwing")).not.toThrow();
    await Promise.all(cache.retiredWaits().writes);

    expect(warn).toHaveBeenCalledTimes(2);
    expect(cache.retiredWaits().writes).toEqual([]);
  });
});
