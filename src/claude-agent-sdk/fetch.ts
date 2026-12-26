// fetch.ts — downloads the pinned Claude Agent SDK tarball from an npm registry and checks it
// against the pin's sha512 integrity before anything is written to disk. The registry's answer is
// not trusted: the pinned digest decides, so a mirror cannot change the content.
import * as crypto from "node:crypto";
import { type SdkPin } from "./pin.ts";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export const DEFAULT_SDK_REGISTRY = "https://registry.npmjs.org";
export const SDK_FETCH_TIMEOUT_MS = 60_000;
export const SDK_FETCH_MAX_BYTES = 32 * 1024 * 1024;

export type SdkFetchErrorKind =
  | "registry"
  | "timeout"
  | "network"
  | "redirect"
  | "http"
  | "size"
  | "integrity";

export class SdkFetchError extends Error {
  readonly kind: SdkFetchErrorKind;
  constructor(kind: SdkFetchErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SdkFetchError";
    this.kind = kind;
  }
}

export interface SdkFetchOptions {
  /** Registry base URL. https, or http on a loopback host (127.0.0.1, localhost, [::1]). */
  readonly registry?: string;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly signal?: AbortSignal;
}

export interface SdkTarball {
  /** The gzip bytes, whose sha512 equals the pin's integrity. */
  readonly bytes: Uint8Array;
  readonly url: string;
  /** The URL the bytes came from, after redirects. */
  readonly finalUrl: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/** The registry base without a trailing slash. Throws SdkFetchError("registry") unless it is usable. */
export function checkRegistry(registry: string): { base: string; loopback: boolean } {
  let url: URL;
  try {
    url = new URL(registry);
  } catch {
    throw new SdkFetchError("registry", `the registry is not a URL: ${JSON.stringify(registry)}`);
  }
  const loopback = isLoopbackHost(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new SdkFetchError(
      "registry",
      `the registry must be https (http only on a loopback host): ${JSON.stringify(registry)}`,
    );
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new SdkFetchError(
      "registry",
      "the registry URL must not have credentials, a query or a fragment",
    );
  }
  return { base: url.href.replace(/\/+$/, ""), loopback };
}

/** `<registry>/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-<version>.tgz`. */
export function sdkTarballUrl(registry: string, pin: SdkPin): string {
  const { base } = checkRegistry(registry);
  const unscoped = pin.name.slice(pin.name.indexOf("/") + 1);
  return `${base}/${pin.name}/-/${unscoped}-${pin.version}.tgz`;
}

/** The sha512 integrity string (`sha512-<base64>`) of `bytes`. */
export function sha512Integrity(bytes: Uint8Array): string {
  return `sha512-${crypto.createHash("sha512").update(bytes).digest("base64")}`;
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as { cause?: unknown }).cause;
  const detail =
    cause instanceof Error ? ((cause as { code?: unknown }).code ?? cause.message) : undefined;
  return detail === undefined ? error.message : `${error.message} (${String(detail)})`;
}

function failure(
  error: unknown,
  signal: AbortSignal,
  external: AbortSignal | undefined,
): SdkFetchError {
  if (error instanceof SdkFetchError) return error;
  if (external?.aborted)
    return new SdkFetchError("network", "the download was cancelled", { cause: error });
  if (signal.aborted)
    return new SdkFetchError("timeout", "the download timed out", { cause: error });
  return new SdkFetchError("network", `the download failed: ${describe(error)}`, { cause: error });
}

async function readLimited(response: Response, maxBytes: number): Promise<Uint8Array> {
  const body = response.body;
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes)
        throw new SdkFetchError("size", `the download is larger than ${maxBytes} bytes`);
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Downloads the pinned tarball. Resolves with bytes whose sha512 equals `pin.integrity`; rejects
 * with SdkFetchError (a kind for each way it can fail) otherwise.
 */
export async function fetchSdkTarball(
  pin: SdkPin,
  options: SdkFetchOptions = {},
): Promise<SdkTarball> {
  const { base, loopback } = checkRegistry(options.registry ?? DEFAULT_SDK_REGISTRY);
  const url = sdkTarballUrl(base, pin);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const maxBytes = options.maxBytes ?? SDK_FETCH_MAX_BYTES;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? SDK_FETCH_TIMEOUT_MS);
  const signal =
    options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]);
  try {
    const response = await fetchImpl(url, {
      signal,
      headers: { "User-Agent": "pi-studio-claude-agent-sdk" },
    });
    const finalUrl = response.url === "" ? url : response.url;
    let parsed: URL;
    try {
      parsed = new URL(finalUrl);
    } catch {
      throw new SdkFetchError(
        "redirect",
        `the download ended at a URL that cannot be read: ${JSON.stringify(finalUrl)}`,
      );
    }
    if (
      parsed.protocol !== "https:" &&
      !(parsed.protocol === "http:" && loopback && isLoopbackHost(parsed.hostname))
    ) {
      throw new SdkFetchError(
        "redirect",
        `the download ended at a URL that is not https: ${parsed.origin}`,
      );
    }
    if (response.status !== 200) {
      throw new SdkFetchError(
        "http",
        `the registry answered ${response.status} for ${new URL(url).pathname}`,
      );
    }
    const declaredText = response.headers.get("content-length");
    const encoded =
      (response.headers.get("content-encoding") ?? "identity").toLowerCase() !== "identity";
    const declared =
      declaredText !== null && /^[0-9]+$/.test(declaredText) ? Number(declaredText) : undefined;
    if (declared !== undefined && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new SdkFetchError(
        "size",
        `the download is ${declared} bytes, over the limit of ${maxBytes}`,
      );
    }
    const bytes = await readLimited(response, maxBytes);
    if (declared !== undefined && !encoded && bytes.byteLength !== declared) {
      throw new SdkFetchError(
        "size",
        `the download is ${bytes.byteLength} bytes, but the registry declared ${declared}`,
      );
    }
    const actual = sha512Integrity(bytes);
    if (actual !== pin.integrity) {
      throw new SdkFetchError(
        "integrity",
        `the download's sha512 does not match the pin (got ${actual.slice(0, 20)}…, pinned ${pin.integrity.slice(0, 20)}…)`,
      );
    }
    return { bytes, url, finalUrl };
  } catch (error) {
    throw failure(error, timeout, options.signal);
  }
}
