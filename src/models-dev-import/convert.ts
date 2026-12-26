/**
 * Conversion of one models.dev upstream provider into one models.json provider entry: which
 * models are kept, which protocol and base URL each one uses, and where the entry sends the
 * user's requests. A pure function; the catalog goes in, an entry and counts come out.
 *
 * The rules follow the design in `project-notes/specs/models-dev-import.md` ("変換"): the
 * protocol is chosen in a fixed order (`recommended_api` is not used), a base URL that is not
 * https or loopback http is dropped, and the entry carries no `apiKey`.
 */

import { MODELS_DEV_IMPORT_PREFIX } from "../webview/protocol.ts";
import { googleCompat, type GoogleModelCompat } from "./google-compat.ts";
import { completionsSendsNativeEffort, getEffortThinkingLevelMap } from "./reasoning.ts";
import {
  hasModelsDevShape,
  modelsDevCost,
  normalizeModelsDevModel,
  PROTOCOLS,
  type ModelsDevApi,
  type ModelsDevModel,
  type ModelsDevV2Provider,
  type ModelsJsonCost,
  type Protocol,
} from "./normalize.ts";

export { MODELS_DEV_IMPORT_PREFIX };

/** The pi `api` values the conversion emits, by models.dev protocol. */
export const API_OF_PROTOCOL: Record<Protocol, string> = {
  "chat-completions": "openai-completions",
  messages: "anthropic-messages",
  responses: "openai-responses",
  "generate-content": "google-generative-ai",
};

/** The `api` values the conversion can emit. */
export const EMITTED_APIS: readonly string[] = Object.values(API_OF_PROTOCOL);

const DEFAULT_LIMIT = 4096;

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

const LOOPBACK_HOSTS: readonly string[] = ["127.0.0.1", "[::1]", "localhost"];

/** A model as models.json takes it. */
export interface ModelsJsonModelEntry {
  id: string;
  name: string;
  api?: string;
  baseUrl?: string;
  reasoning: boolean;
  input: string[];
  cost: ModelsJsonCost;
  contextWindow: number;
  maxTokens: number;
  thinkingLevelMap?: Record<string, string | null>;
  /**
   * `maxTokensField` on a chat-completions model, the Google flags on a generate-content model.
   * The two never apply to the same model: each depends on the protocol.
   */
  compat?: { maxTokensField: "max_tokens" | "max_completion_tokens" } | GoogleModelCompat;
}

/** A provider as the import writes it: no `apiKey`, no keys beyond these. */
export interface ModelsJsonProviderEntry {
  name: string;
  baseUrl: string;
  api: string;
  models: ModelsJsonModelEntry[];
}

/** How many catalog models were left out, by reason. */
export interface SkipCounts {
  /** An entry that failed the shape check. */
  malformed: number;
  /** Not a chat model, or no tool call. */
  unsuitable: number;
  deprecated: number;
  /** No protocol with a usable base URL. */
  noUsableApi: number;
  /** A second model with an id that an earlier one already took. */
  duplicate: number;
}

export type ConvertResult =
  | {
      kind: "converted";
      providerId: string;
      entry: ModelsJsonProviderEntry;
      /** The origins the entry's requests go to, sorted. */
      origins: string[];
      /** The environment variable names models.dev lists for the key; a hint only, never written. */
      keyEnv: string[];
      skipped: SkipCounts;
    }
  | { kind: "empty"; providerId: string; skipped: SkipCounts };

/** The provider id the import writes for an upstream id. */
export function managedProviderId(upstreamId: string): string {
  return `${MODELS_DEV_IMPORT_PREFIX}${upstreamId}`;
}

/** Whether a models.json provider id is one the import manages. */
export function isManagedProviderId(id: string): boolean {
  return id.startsWith(MODELS_DEV_IMPORT_PREFIX);
}

/** The origin of a URL, or undefined when it is not one. */
export function originOf(url: string): string | undefined {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

/** Whether an origin (`http://127.0.0.1:1234`) is on this machine. */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}

/** Whether a base URL may receive requests: https, or http on this machine. */
function isAcceptedBaseUrl(url: string): boolean {
  if (url.includes("${")) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") return true;
  return parsed.protocol === "http:" && LOOPBACK_HOSTS.includes(parsed.hostname);
}

interface ChosenApi {
  protocol: Protocol;
  baseUrl: string;
  api: ModelsDevApi;
}

/** The first protocol of the fixed order that has a usable base URL. */
function chooseApi(source: ModelsDevModel): ChosenApi | undefined {
  for (const protocol of PROTOCOLS) {
    const api = source.apis.find((entry) => entry.protocol === protocol);
    if (!api || !isAcceptedBaseUrl(api.baseUrl)) continue;
    if (protocol === "messages") {
      // pi's Anthropic API appends /v1/messages itself.
      const stripped = api.baseUrl.replace(/\/v1\/?$/u, "");
      if (stripped === api.baseUrl) continue;
      return { protocol, baseUrl: stripped, api };
    }
    return { protocol, baseUrl: api.baseUrl, api };
  }
  return undefined;
}

/**
 * Whether pi sends the thinking levels as models.dev lists them. The Responses API always sends
 * the level; `openai-completions` sends it unless the host is one pi treats differently. The
 * other APIs derive their levels elsewhere.
 */
function shouldMapEffort(protocol: Protocol, baseUrl: string): boolean {
  if (protocol === "responses") return true;
  return protocol === "chat-completions" && completionsSendsNativeEffort(baseUrl);
}

interface ConvertedModel {
  model: ModelsJsonModelEntry;
  api: string;
  baseUrl: string;
}

function buildModel(source: ModelsDevModel, chosen: ChosenApi): ConvertedModel {
  const api = API_OF_PROTOCOL[chosen.protocol];
  const thinkingLevelMap = shouldMapEffort(chosen.protocol, chosen.baseUrl)
    ? getEffortThinkingLevelMap(source.reasoningOptions ?? [])
    : undefined;
  const maxTokensField = chosen.api.compatibility?.["max_tokens_field"];
  const google =
    chosen.protocol === "generate-content"
      ? googleCompat(source.id, source.reasoningOptions)
      : undefined;
  const model: ModelsJsonModelEntry = {
    id: source.id,
    name: source.name || source.id,
    reasoning: source.reasoning,
    input: source.imageInput ? ["text", "image"] : ["text"],
    cost: modelsDevCost(source.cost),
    contextWindow: source.contextWindow || DEFAULT_LIMIT,
    maxTokens: source.maxTokens || DEFAULT_LIMIT,
    ...(thinkingLevelMap ? { thinkingLevelMap: { ...thinkingLevelMap } } : {}),
    ...(chosen.protocol === "chat-completions" &&
    (maxTokensField === "max_tokens" || maxTokensField === "max_completion_tokens")
      ? { compat: { maxTokensField } }
      : {}),
    ...(google ? { compat: google } : {}),
  };
  return { model, api, baseUrl: chosen.baseUrl };
}

/** The most frequent value; ties go to the one seen first. */
function mostCommon(values: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best = values[0]!;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

/** Converts the upstream provider `upstreamId` of the catalog into a models.json entry. */
export function convertUpstream(upstreamId: string, upstream: ModelsDevV2Provider): ConvertResult {
  const providerId = managedProviderId(upstreamId);
  const skipped: SkipCounts = {
    malformed: 0,
    unsuitable: 0,
    deprecated: 0,
    noUsableApi: 0,
    duplicate: 0,
  };
  const converted: ConvertedModel[] = [];
  const seen = new Set<string>();
  for (const raw of Object.values(upstream.models ?? {})) {
    if (!hasModelsDevShape(raw)) {
      skipped.malformed++;
      continue;
    }
    const source = normalizeModelsDevModel(raw);
    if (source.type !== "chat" || !source.toolCall) {
      skipped.unsuitable++;
      continue;
    }
    if (source.status === "deprecated") {
      skipped.deprecated++;
      continue;
    }
    const chosen = chooseApi(source);
    if (!chosen) {
      skipped.noUsableApi++;
      continue;
    }
    if (seen.has(source.id)) {
      skipped.duplicate++;
      continue;
    }
    seen.add(source.id);
    converted.push(buildModel(source, chosen));
  }
  if (converted.length === 0) return { kind: "empty", providerId, skipped };

  // The most common api and base URL go on the provider, so that a later edit in the panel
  // (whose validation wants both on a provider that declares models) still passes. A model that
  // differs carries its own.
  const providerApi = mostCommon(converted.map((c) => c.api));
  const providerBaseUrl = mostCommon(converted.map((c) => c.baseUrl));
  const models = converted.map(({ model, api, baseUrl }) => ({
    ...model,
    ...(api === providerApi ? {} : { api }),
    ...(baseUrl === providerBaseUrl ? {} : { baseUrl }),
  }));
  // Key order is the order the file reads in: id and name first, then the endpoint.
  const ordered = models.map((m) => orderModelKeys(m));

  const origins = new Set<string>();
  for (const { baseUrl } of converted) {
    const origin = originOf(baseUrl);
    if (origin !== undefined) origins.add(origin);
  }
  const keyEnv = (upstream.env ?? []).filter(
    (name): name is string => typeof name === "string" && ENV_NAME.test(name),
  );
  return {
    kind: "converted",
    providerId,
    entry: {
      name: upstream.name,
      baseUrl: providerBaseUrl,
      api: providerApi,
      models: ordered,
    },
    origins: [...origins].sort(),
    keyEnv,
    skipped,
  };
}

function orderModelKeys(model: ModelsJsonModelEntry): ModelsJsonModelEntry {
  const { id, name, api, baseUrl, ...rest } = model;
  return {
    id,
    name,
    ...(api === undefined ? {} : { api }),
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...rest,
  };
}
