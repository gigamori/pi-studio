/**
 * Decision servers declared in pi's `models.json`: a provider with at least one
 * `{ "type": "classifier", "api": "typesafe-system-one" }` entry. pi registers such a server
 * itself; the older `pi.decisionModels.servers` setting is registered by decision-models.
 *
 * This is pi-studio's own reader and move planner. `@gigamori/pi-decision-models` 0.1.1 has no
 * models.json reader, so what a later release exports is copied here (the API name, the context
 * window the old native provider reported, the stripping of comments). The keyless key and the
 * `/v1` URL rule come from the package's 0.1.1 exports. pi reads models.json from the agent
 * directory only, so a server declared there is user-wide.
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
  decisionServerInferenceUrl,
  type DecisionModelsConfig,
  type DecisionServerConfig,
  KEYLESS_API_KEY,
} from "@gigamori/pi-decision-models";

/** The API of a decision server's classifier entries. */
export const DECISION_SERVER_API = "typesafe-system-one";

/** The context window the old native provider reported for a decision model. */
export const DECISION_SERVER_CONTEXT_WINDOW = 8192;

/** What a move tells the user: a pi older than 1.11 that reads the same models.json treats a classifier entry as a chat model. */
export const OLDER_PI_WARNING =
  "A pi CLI older than 1.11 that reads the same models.json does not know classifier entries and treats them as chat models.";

/** `<agent dir>/models.json`, the only models.json pi reads. */
export function userModelsJsonPath(): string {
  return nodePath.join(getAgentDir(), "models.json");
}

/** Comments (`//`) and trailing commas removed outside strings, as pi does before it parses the file. */
function stripJsonComments(input: string): string {
  return input
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (m) => (m[0] === '"' ? m : ""))
    .replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (m, tail) => tail ?? (m[0] === '"' ? m : ""));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The server's root URL for a base URL: trailing slashes and a trailing `/v1` removed. */
export function decisionServerRootUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/u, "").replace(/\/v1$/u, "");
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Whether a `models[]` entry is a decision server's classifier entry. */
export function isDecisionClassifierEntry(entry: unknown): entry is Record<string, unknown> {
  return isRecord(entry) && entry["type"] === "classifier" && entry["api"] === DECISION_SERVER_API;
}

/**
 * The decision servers among the `providers` of a parsed models.json. The URL is the base URL in
 * effect (the first classifier entry's `baseUrl`, else the provider's) without `/v1`; a provider
 * with no http(s) base URL is left out.
 */
export function decisionServersOfProviders(
  providers: Record<string, unknown>,
): DecisionServerConfig[] {
  const servers: DecisionServerConfig[] = [];
  for (const [name, provider] of Object.entries(providers)) {
    if (!isRecord(provider) || !Array.isArray(provider["models"])) continue;
    const entries = provider["models"].filter(isDecisionClassifierEntry);
    if (entries.length === 0) continue;
    const own = entries.find((e) => typeof e["baseUrl"] === "string" && e["baseUrl"].trim() !== "");
    const base = own?.["baseUrl"] ?? provider["baseUrl"];
    if (typeof base !== "string" || !isHttpUrl(base.trim())) continue;
    const models = [
      ...new Set(
        entries
          .map((e) => e["id"])
          .filter((id): id is string => typeof id === "string" && id !== ""),
      ),
    ];
    servers.push({ name, url: decisionServerRootUrl(base), models });
  }
  return servers;
}

/** The decision servers the user's models.json declares now; a missing or unreadable file lists none. */
export function readModelsJsonDecisionServers(
  file: string = userModelsJsonPath(),
): DecisionServerConfig[] {
  let text: string;
  try {
    text = nodeFs.readFileSync(file, "utf-8");
  } catch {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(stripJsonComments(text.replace(/^\uFEFF/u, "")));
    if (!isRecord(parsed) || !isRecord(parsed["providers"])) return [];
    return decisionServersOfProviders(parsed["providers"]);
  } catch {
    return [];
  }
}

/**
 * `config` without the servers whose name models.json declares: models.json wins, so the older
 * native provider does not register under the same id. `warn` gets one message per skipped name.
 */
export function withoutDeclaredServers(
  config: DecisionModelsConfig,
  declared: ReadonlySet<string>,
  warn: (message: string) => void,
): DecisionModelsConfig {
  if (declared.size === 0) return config;
  const servers = config.servers.filter((server) => {
    if (!declared.has(server.name)) return true;
    warn(`server "${server.name}" is also declared in models.json; the models.json entry is used.`);
    return false;
  });
  return { ...config, servers };
}

export type MoveDecisionServerPlan =
  | {
      ok: true;
      providers: Record<string, Record<string, unknown>>;
      created: boolean;
      addedKey: boolean;
    }
  | { ok: false; message: string };

/**
 * `providers` with `server` added as a provider named after it, with classifier entries. Every other
 * provider, unknown field and non-decision entry is kept.
 *
 * - No provider of that id: it is created, with `"apiKey": "local"` (the keyless key).
 * - A provider of that id with the same base URL: its classifier entries gain the server's models
 *   (same ids keep their fields) and its `apiKey` is kept. A provider without a key that also serves
 *   other models is refused, since `"local"` would apply to them too.
 * - A provider with another base URL, or an id of a built-in or extension provider: refused.
 */
export function planDecisionServerMove(
  providers: Record<string, Record<string, unknown>>,
  server: DecisionServerConfig,
  reserved: (name: string) => boolean,
): MoveDecisionServerPlan {
  if (server.models.length === 0) {
    return { ok: false, message: `"${server.name}" lists no models; check the server first.` };
  }
  const wanted = [...new Set(server.models)];
  const entryFor = (id: string): Record<string, unknown> => ({
    type: "classifier",
    id,
    api: DECISION_SERVER_API,
    contextWindow: DECISION_SERVER_CONTEXT_WINDOW,
  });
  const existing = providers[server.name];
  if (existing === undefined) {
    if (reserved(server.name)) {
      return {
        ok: false,
        message: `"${server.name}" is the id of another provider; rename the server in the settings first.`,
      };
    }
    return {
      ok: true,
      created: true,
      addedKey: true,
      providers: {
        ...providers,
        [server.name]: {
          baseUrl: decisionServerInferenceUrl(server.url),
          apiKey: KEYLESS_API_KEY,
          models: wanted.map(entryFor),
        },
      },
    };
  }
  const base = existing["baseUrl"];
  if (
    typeof base !== "string" ||
    decisionServerRootUrl(base) !== decisionServerRootUrl(server.url)
  ) {
    return {
      ok: false,
      message: `models.json already has a provider "${server.name}" with another base URL; rename the server in the settings first.`,
    };
  }
  const models = Array.isArray(existing["models"]) ? (existing["models"] as unknown[]) : [];
  const others = models.filter((m) => !isDecisionClassifierEntry(m));
  const old = models.filter(isDecisionClassifierEntry);
  const merged = [
    ...wanted.map((id) => old.find((m) => m["id"] === id) ?? entryFor(id)),
    ...old.filter((m) => !wanted.includes(m["id"] as string)),
  ];
  const next: Record<string, unknown> = { ...existing, models: [...others, ...merged] };
  const hasKey = typeof existing["apiKey"] === "string" && existing["apiKey"].trim() !== "";
  let addedKey = false;
  if (!hasKey) {
    if (others.length > 0) {
      return {
        ok: false,
        message: `models.json already has a provider "${server.name}" without an API key that also serves other models; "apiKey": "${KEYLESS_API_KEY}" would apply to them too. Set its key in the Providers panel first.`,
      };
    }
    next["apiKey"] = KEYLESS_API_KEY;
    addedKey = true;
  }
  return { ok: true, created: false, addedKey, providers: { ...providers, [server.name]: next } };
}
