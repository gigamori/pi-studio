/**
 * Fetching the models.dev catalog: an injectable `fetch`, a timeout, a size limit, a shape check
 * of the response, and revalidation by `ETag` while the panel is open. The response is
 * third-party data and is not trusted: an upstream that fails the shape check is skipped and
 * counted, never repaired.
 *
 * The catalog is about 13 MB (about 0.8 MB gzipped on the wire, 2026-12-14), so it is held in
 * memory only while the panel is open (`release`) and never written to a file.
 */

import { convertUpstream } from "./convert.ts";
import { hasUpstreamShape, MODELS_DEV_URL, type ModelsDevCatalog } from "./normalize.ts";

/** How long a fetch may take before it is cut. */
export const FETCH_TIMEOUT_MS = 30_000;

/** The largest body the import accepts (the catalog is about 13 MB). */
export const MAX_BODY_BYTES = 64 * 1024 * 1024;

/** An upstream id becomes part of a provider id and a glob, so it is restricted to this shape. */
const UPSTREAM_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

export interface CatalogSourceDeps {
  fetch: typeof fetch;
  /** The catalog URL; tests point it elsewhere. */
  url?: string;
  timeoutMs?: number;
}

/** The catalog as last fetched. */
export interface CatalogSnapshot {
  catalog: ModelsDevCatalog;
  etag: string | undefined;
  /** Upstreams of the response that failed the shape check. */
  skippedUpstreams: number;
}

/** One row of the import list. */
export interface UpstreamSummary {
  /** The upstream id (`models.dev/` is put in front of it to make the provider id). */
  id: string;
  name: string;
  /** How many models the conversion keeps. 0 means the upstream cannot be imported. */
  modelCount: number;
  /** The origins the converted models send requests to. */
  origins: string[];
}

/** Holds the last snapshot and revalidates it with `If-None-Match`. */
export class CatalogSource {
  private snapshot: CatalogSnapshot | undefined;

  constructor(private readonly deps: CatalogSourceDeps) {}

  /** The snapshot held, if any. */
  get held(): CatalogSnapshot | undefined {
    return this.snapshot;
  }

  /** Drops the snapshot (the panel closed). */
  release(): void {
    this.snapshot = undefined;
  }

  /**
   * Fetches the catalog, or reuses the held one when the server answers 304. Rejects with an
   * `Error` whose message can be shown to the user.
   */
  async load(): Promise<CatalogSnapshot> {
    const held = this.snapshot;
    const headers: Record<string, string> = { accept: "application/json" };
    if (held?.etag) headers["if-none-match"] = held.etag;
    const timeoutMs = this.deps.timeoutMs ?? FETCH_TIMEOUT_MS;
    let response: Response;
    try {
      response = await this.deps.fetch(this.deps.url ?? MODELS_DEV_URL, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
        throw new Error(
          `models.dev did not answer within ${Math.round(timeoutMs / 1000)} seconds.`,
        );
      }
      throw new Error(`Could not reach models.dev: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (response.status === 304) {
      if (!held) throw new Error("models.dev answered 304 but nothing is held to reuse.");
      return held;
    }
    if (!response.ok) throw new Error(`models.dev answered HTTP ${response.status}.`);
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
      throw new Error("The models.dev response is larger than the import accepts.");
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new Error("The models.dev response is not valid JSON.");
    }
    const next = checkCatalog(body, response.headers.get("etag") ?? undefined);
    this.snapshot = next;
    return next;
  }
}

/** The shape check of a response body: the whole catalog, then each upstream. */
export function checkCatalog(body: unknown, etag: string | undefined): CatalogSnapshot {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("The models.dev response has an unexpected shape (not an object).");
  }
  const catalog: ModelsDevCatalog = {};
  let skippedUpstreams = 0;
  for (const [id, upstream] of Object.entries(body)) {
    if (!UPSTREAM_ID.test(id) || !hasUpstreamShape(upstream) || upstream.id !== id) {
      skippedUpstreams++;
      continue;
    }
    catalog[id] = upstream;
  }
  if (Object.keys(catalog).length === 0) {
    throw new Error("The models.dev response has no upstream provider this import can read.");
  }
  return { catalog, etag, skippedUpstreams };
}

/** The import list: every upstream with what the conversion would keep, sorted by name. */
export function summarizeCatalog(catalog: ModelsDevCatalog): UpstreamSummary[] {
  const rows: UpstreamSummary[] = [];
  for (const [id, upstream] of Object.entries(catalog)) {
    const converted = convertUpstream(id, upstream);
    rows.push(
      converted.kind === "converted"
        ? {
            id,
            name: upstream.name,
            modelCount: converted.entry.models.length,
            origins: converted.origins,
          }
        : { id, name: upstream.name, modelCount: 0, origins: [] },
    );
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
