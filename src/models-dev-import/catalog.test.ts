import * as fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CatalogSource, checkCatalog, MAX_BODY_BYTES, summarizeCatalog } from "./catalog.ts";
import type { ModelsDevCatalog } from "./normalize.ts";

const excerpt: ModelsDevCatalog = JSON.parse(
  fs.readFileSync(new URL("./fixtures/catalog-excerpt.json", import.meta.url), "utf-8"),
);

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", etag: 'W/"v1"' },
    ...init,
  });

type FetchFn = typeof fetch;
const stub = (impl: (url: string, init: RequestInit) => Promise<Response>) =>
  vi.fn(impl as unknown as FetchFn);

describe("CatalogSource", () => {
  it("fetches, checks and holds the catalog with its ETag", async () => {
    const fetchFn = stub(async () => json(excerpt));
    const source = new CatalogSource({ fetch: fetchFn, url: "https://example.test/api.json" });
    const snapshot = await source.load();
    expect(Object.keys(snapshot.catalog)).toEqual(Object.keys(excerpt));
    expect(snapshot.etag).toBe('W/"v1"');
    expect(snapshot.skippedUpstreams).toBe(0);
    expect(source.held).toBe(snapshot);
    expect(fetchFn.mock.calls[0]![0]).toBe("https://example.test/api.json");
  });

  it("revalidates with If-None-Match and reuses the held body on 304", async () => {
    let call = 0;
    const fetchFn = stub(async (_url, init) => {
      call++;
      if (call === 1) return json(excerpt);
      expect((init.headers as Record<string, string>)["if-none-match"]).toBe('W/"v1"');
      return new Response(null, { status: 304 });
    });
    const source = new CatalogSource({ fetch: fetchFn });
    const first = await source.load();
    const second = await source.load();
    expect(second).toBe(first);
    expect(call).toBe(2);
  });

  it("does not send If-None-Match once the snapshot is released, and 304 then fails", async () => {
    const fetchFn = stub(async (_url, init) => {
      expect((init.headers as Record<string, string>)["if-none-match"]).toBeUndefined();
      return new Response(null, { status: 304 });
    });
    const source = new CatalogSource({ fetch: fetchFn });
    await expect(source.load()).rejects.toThrow(/nothing is held/);
    source.release();
    expect(source.held).toBeUndefined();
  });

  it("fails with a readable message on a timeout", async () => {
    const fetchFn = stub(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
        }),
    );
    const source = new CatalogSource({ fetch: fetchFn, timeoutMs: 20 });
    await expect(source.load()).rejects.toThrow(/did not answer within/);
    expect(source.held).toBeUndefined();
  });

  it("fails on a network error, an HTTP error, bad JSON and a body that is too large", async () => {
    const make = (impl: () => Promise<Response>) => new CatalogSource({ fetch: stub(impl) });
    await expect(
      make(async () => {
        throw new Error("ECONNREFUSED");
      }).load(),
    ).rejects.toThrow(/Could not reach models.dev: ECONNREFUSED/);
    await expect(make(async () => new Response("x", { status: 503 })).load()).rejects.toThrow(
      /HTTP 503/,
    );
    await expect(make(async () => new Response("{not json")).load()).rejects.toThrow(
      /not valid JSON/,
    );
    await expect(
      make(
        async () =>
          new Response("{}", { headers: { "content-length": String(MAX_BODY_BYTES + 1) } }),
      ).load(),
    ).rejects.toThrow(/larger than/);
  });

  it("keeps the previous snapshot when a later fetch fails", async () => {
    let call = 0;
    const fetchFn = stub(async () => {
      call++;
      return call === 1 ? json(excerpt) : new Response("x", { status: 500 });
    });
    const source = new CatalogSource({ fetch: fetchFn });
    const first = await source.load();
    await expect(source.load()).rejects.toThrow(/HTTP 500/);
    expect(source.held).toBe(first);
  });
});

describe("checkCatalog", () => {
  it("skips an upstream of the wrong shape and counts it (control: the count is not 0)", () => {
    const body = {
      ...structuredClone(excerpt),
      noname: { id: "noname", models: {} },
      "bad id": { id: "bad id", name: "Bad", models: {} },
      mismatch: { id: "other", name: "Mismatch", models: {} },
      notobject: 7,
    };
    const snapshot = checkCatalog(body, undefined);
    expect(snapshot.skippedUpstreams).toBe(4);
    expect(Object.keys(snapshot.catalog)).toEqual(Object.keys(excerpt));
  });

  it("rejects a body that is not an object, and a body with nothing readable", () => {
    expect(() => checkCatalog([], undefined)).toThrow(/not an object/);
    expect(() => checkCatalog(null, undefined)).toThrow(/not an object/);
    expect(() => checkCatalog({ a: 1 }, undefined)).toThrow(/no upstream provider/);
  });
});

describe("summarizeCatalog", () => {
  it("lists upstreams by name with what the conversion would keep", () => {
    const rows = summarizeCatalog(excerpt);
    expect(rows.map((r) => r.name)).toEqual([
      "Chutes",
      "Cloudflare AI Gateway",
      "Helicone",
      "Kenari",
      "LMStudio",
      "Powerspring",
      "StepFun (China)",
      "Umans AI",
      "Vertex",
      "Vivgrid",
    ]);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId["lmstudio"]).toMatchObject({
      modelCount: 3,
      origins: ["http://127.0.0.1:1234"],
    });
    expect(byId["vivgrid"]!.modelCount).toBe(2);
    expect(byId["google-vertex"]!.modelCount).toBe(0);
    expect(byId["umans-ai"]!.modelCount).toBe(0);
  });
});
