import { parseDecisionModelsConfig, type DecisionModelsConfig } from "@gigamori/pi-decision-models";
import { platform } from "../core/platform.ts";
import { readModelsJsonDecisionServers, withoutDeclaredServers } from "../decision-models-json.ts";

/** The VS Code settings the decision-models configuration is read from. */
export const DECISION_MODELS_SERVERS_SETTING = "pi.decisionModels.servers";
export const DECISION_MODELS_ROLES_SETTING = "pi.decisionModels.roles";

const warned = new Set<string>();

/** A warning is logged once per text: the roles are read for every shell command. */
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn("[decision-models] %s", message);
}

/**
 * The decision-models configuration held by `pi.decisionModels.servers` and
 * `pi.decisionModels.roles`, read now. Invalid entries are dropped with a warning. The settings are
 * machine-scoped, so a workspace cannot change them. No config.json is read: the pi CLI's config.json
 * files are the CLI's own form of the same configuration.
 *
 * `pi.decisionModels.servers` is deprecated: a decision server is declared in models.json as a
 * `"type": "classifier"` entry, which pi registers itself. A server of the setting whose name
 * models.json declares is left out here (models.json wins), so the two do not register one id twice.
 */
export function readDecisionModelsSettings(): DecisionModelsConfig {
  const config = platform().config.getConfiguration("pi");
  const parsed = parseDecisionModelsConfig(
    {
      servers: config.get<unknown>("decisionModels.servers") ?? [],
      roles: config.get<unknown>("decisionModels.roles") ?? {},
    },
    "the VS Code settings pi.decisionModels",
    warnOnce,
  );
  if (parsed.servers.length > 0) {
    warnOnce(
      "pi.decisionModels.servers is deprecated: declare decision servers in models.json (Settings panel, Decision servers, Move to models.json).",
    );
  }
  const declared = new Set(readModelsJsonDecisionServers().map((server) => server.name));
  return withoutDeclaredServers(parsed, declared, warnOnce);
}
