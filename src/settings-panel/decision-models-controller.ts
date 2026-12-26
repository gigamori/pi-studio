/**
 * Settings panel host side of the decision models: the uses (`pi.decisionModels.roles`), the
 * servers (`pi.decisionModels.servers`) and the check of a server.
 *
 * `pi.decisionModels.roles` is an object, which the generic VS Code rows cannot edit
 * (`unsupported-type`), so the panel edits it here, one use at a time under the key
 * `decisionRole:<id>`. A set binds the use to a decision model the host's registry lists now and
 * whose API the use accepts; a clear removes the use. The other uses of the Global value are kept
 * as they are. The surface rules are the ones of a VS Code row without the type reason: a remote
 * window holds back a machine-scoped row, and a page may not edit a guard setting (both keys are
 * guards).
 *
 * The decision servers are the ones models.json declares (classifier entries on the System One API,
 * which pi registers itself) and the entries of `pi.decisionModels.servers`, a deprecated list of
 * objects the panel never edits. The panel shows both with their origin and checks one by name; the
 * check asks the URL the host holds for that name, never a URL the page sends. A setting entry whose
 * name models.json declares is left out (models.json wins). From a face of VS Code only, "Move to
 * models.json" adds a setting entry to models.json first and removes it from the setting after.
 */

import type { ClassifierApi } from "@earendil-works/pi-ai";
import {
  checkDecisionServer,
  type DecisionModelsConfig,
  type DecisionRole,
  type DecisionServerConfig,
  parseDecisionModelsConfig,
} from "@gigamori/pi-decision-models";
import {
  DECISION_MODELS_ROLES_SETTING,
  DECISION_MODELS_SERVERS_SETTING,
} from "../extensions/decision-models-settings.ts";
import { GUARD_SETTING_KEYS } from "../workspace-toggle-notice.ts";
import {
  type SettingsPanelController,
  type SettingsPanelHost,
  type SettingsSurface,
  type SettingsWriteContext,
  type SettingsWriteOutcome,
  type SettingsWriteRequest,
  type VscodeSurfaceReadOnlyReason,
  errorText,
  failure,
  vscodeReadOnlyMessage,
} from "./controller.ts";
import { isMachineScoped, type VscodeRow } from "./vscode-rows.ts";

/** The prefix of the key a use is written under (`decisionRole:shell-review`). */
export const DECISION_ROLE_KEY_PREFIX = "decisionRole:";

/** How long a server check may take. */
const SERVER_CHECK_TIMEOUT_MS = 15_000;

/** A decision model the host's registry lists with the current credentials. */
export interface DecisionClassifier {
  provider: string;
  id: string;
  api: ClassifierApi;
}

/** Why the model a use is bound to cannot be used now, as far as the list of models tells. */
export type DecisionRoleProblem = "unavailable" | "unsupported_api";

/** A use of a decision model as the panel shows it to one surface. */
export interface DecisionRoleView {
  id: string;
  /** The key the use is written under (`decisionRole:shell-review`). */
  key: string;
  label: string;
  description: string;
  /** The APIs the use accepts; absent when it accepts any. */
  apis?: readonly ClassifierApi[];
  /** The model the use was measured with, and what else the measurement depended on. */
  measuredModel?: string;
  measuredNote?: string;
  /** The bound model; absent when the use is not bound. */
  provider?: string;
  model?: string;
  /** Whether a loaded extension defines the use; a bound use nothing defines is shown to be cleared. */
  defined: boolean;
  /** `null` when the model is usable, the use is not bound, or the list of models is not known. */
  problem: DecisionRoleProblem | null;
  /** Whether the bound model is the measured one; `null` when nothing was measured or nothing is bound. */
  measuredMatch: boolean | null;
  editable: boolean;
  readOnlyReason: VscodeSurfaceReadOnlyReason | null;
  /** The surface shows an Open setting button, sent for `pi.decisionModels.roles`. */
  openInVscode: boolean;
}

/** A decision server as the panel shows it. */
export interface DecisionServerView extends DecisionServerConfig {
  origin: "models.json" | "setting";
  /** The surface offers "Move to models.json" for this entry. */
  movable: boolean;
}

export interface DecisionModelsView {
  roles: DecisionRoleView[];
  servers: DecisionServerView[];
  /** The surface shows an Open setting button for `pi.decisionModels.servers`. */
  serversOpenInVscode: boolean;
  /** The decision models available now; `null` when the host cannot list them. */
  classifiers: DecisionClassifier[] | null;
  classifiersError?: string;
  /** Entries of the two settings that were dropped, and why. */
  problems: string[];
}

/** What a check of one server found. */
export type DecisionServerCheckResult =
  | { kind: "decision"; models: string[] }
  | { kind: "no_decision_model"; models: string[] }
  | { kind: "unreachable"; detail: string }
  | { kind: "unknown_server" };

/** The configuration two setting values make, and the problems with it. */
function parseConfig(values: { servers: unknown; roles: unknown }): {
  config: DecisionModelsConfig;
  problems: string[];
} {
  const problems: string[] = [];
  const config = parseDecisionModelsConfig(
    { servers: values.servers ?? [], roles: values.roles ?? {} },
    "the VS Code settings pi.decisionModels",
    (message) => problems.push(message),
  );
  return { config, problems };
}

/**
 * Why `surface` may not edit the roles setting: the rules of a VS Code row, without the type reason
 * the generic row has (the panel edits this one by use).
 */
function rolesBlock(
  row: VscodeRow,
  surface: SettingsSurface,
  remoteWindow: boolean,
): VscodeSurfaceReadOnlyReason | null {
  if (remoteWindow && isMachineScoped(row)) return "remote-machine";
  if (surface === "page" && GUARD_SETTING_KEYS.includes(row.key)) return "page-guard";
  return null;
}

function problemOf(
  role: DecisionRole | undefined,
  binding: { provider: string; model: string },
  classifiers: readonly DecisionClassifier[],
): DecisionRoleProblem | null {
  const found = classifiers.find(
    (entry) => entry.provider === binding.provider && entry.id === binding.model,
  );
  if (!found) return "unavailable";
  if (role?.apis && !role.apis.includes(found.api)) return "unsupported_api";
  return null;
}

/**
 * The decision models section for one surface, or `undefined` when the controller has no row for
 * the roles setting (a controller built without the manifest). `values` are the two settings as the
 * snapshot's VS Code rows read them, so a setting is read once per snapshot.
 */
export async function viewDecisionModels(
  controller: SettingsPanelController,
  surface: SettingsSurface,
  remoteWindow: boolean,
  roles: readonly DecisionRole[],
  values: { servers: unknown; roles: unknown },
): Promise<DecisionModelsView | undefined> {
  const rolesRow = controller.findVscodeRow(DECISION_MODELS_ROLES_SETTING);
  if (!rolesRow) return undefined;
  const host = controller.host;
  const { config, problems } = parseConfig(values);

  let classifiers: DecisionClassifier[] | null = null;
  let classifiersError: string | undefined;
  if (host.decisionClassifiers) {
    try {
      classifiers = [...(await host.decisionClassifiers())];
    } catch (error) {
      classifiersError = errorText(error);
    }
  }

  const block = rolesBlock(rolesRow, surface, remoteWindow);
  const definitions = new Map(roles.map((role) => [role.id, role]));
  const ids = roles.map((role) => role.id);
  for (const id of Object.keys(config.roles).sort()) if (!definitions.has(id)) ids.push(id);

  const views = ids.map((id): DecisionRoleView => {
    const role = definitions.get(id);
    const binding = config.roles[id];
    return {
      id,
      key: `${DECISION_ROLE_KEY_PREFIX}${id}`,
      label: role?.label ?? id,
      description: role?.description ?? "",
      ...(role?.apis ? { apis: role.apis } : {}),
      ...(role?.measured
        ? {
            measuredModel: role.measured.model,
            ...(role.measured.note === undefined ? {} : { measuredNote: role.measured.note }),
          }
        : {}),
      ...(binding ? { provider: binding.provider, model: binding.model } : {}),
      defined: role !== undefined,
      problem: binding && classifiers ? problemOf(role, binding, classifiers) : null,
      measuredMatch: binding && role?.measured ? binding.model === role.measured.model : null,
      editable: block === null,
      readOnlyReason: block,
      openInVscode: block !== null && surface === "vscode",
    };
  });
  const declared = host.decisionServersInModelsJson?.() ?? [];
  const declaredNames = new Set(declared.map((server) => server.name));
  const canMove =
    surface === "vscode" &&
    !remoteWindow &&
    host.addDecisionServerToModelsJson !== undefined &&
    host.vscodeInspect !== undefined &&
    host.vscodeUpdate !== undefined;
  const servers: DecisionServerView[] = [
    ...declared.map(
      (server): DecisionServerView => ({ ...server, origin: "models.json", movable: false }),
    ),
    ...config.servers
      .filter((server) => !declaredNames.has(server.name))
      .map((server): DecisionServerView => ({ ...server, origin: "setting", movable: canMove })),
  ];
  return {
    roles: views,
    servers,
    serversOpenInVscode: controller.canOpenVscodeSetting(DECISION_MODELS_SERVERS_SETTING, surface),
    classifiers,
    ...(classifiersError === undefined ? {} : { classifiersError }),
    problems,
  };
}

/**
 * Write or clear one use. The refusal for a surface that may not edit comes first; then the
 * request, then the model against the host's list; then the whole Global value is stored with the
 * other uses as they were.
 */
export async function writeDecisionRole(
  controller: SettingsPanelController,
  roles: readonly DecisionRole[],
  key: string,
  request: SettingsWriteRequest,
  context: SettingsWriteContext,
): Promise<SettingsWriteOutcome> {
  const id = key.slice(DECISION_ROLE_KEY_PREFIX.length);
  const rolesRow = controller.findVscodeRow(DECISION_MODELS_ROLES_SETTING);
  if (!rolesRow) return failure(key, "unknown-key", `${key} is not a settings panel row`);
  const block = rolesBlock(rolesRow, context.surface ?? "page", controller.inRemoteWindow());
  if (block !== null) {
    return {
      ok: false,
      key,
      reason: "readonly",
      message: vscodeReadOnlyMessage(rolesRow, block),
      errors: [],
      vscodeKey: rolesRow.key,
    };
  }
  if (request.kind !== "decision-role") {
    return failure(key, "invalid", `${key} takes a decision-role request`);
  }
  const host = controller.host;
  if (!host.vscodeInspect || !host.vscodeUpdate) {
    return failure(key, "unavailable", `${key} cannot be changed: this host has no VS Code.`);
  }

  let binding: { provider: string; model: string } | undefined;
  if (request.verb === "set") {
    const role = roles.find((entry) => entry.id === id);
    if (!role) return failure(key, "invalid", `"${id}" is not a use that this build defines.`);
    if (request.provider === "" || request.modelId === "") {
      return failure(key, "invalid", "A provider and a model id are required.");
    }
    if (!host.decisionClassifiers) {
      return failure(key, "unavailable", "This host cannot list decision models.");
    }
    let classifiers: readonly DecisionClassifier[];
    try {
      classifiers = await host.decisionClassifiers();
    } catch (error) {
      return failure(
        key,
        "unavailable",
        `The decision models could not be listed: ${errorText(error)}`,
      );
    }
    const found = classifiers.find(
      (entry) => entry.provider === request.provider && entry.id === request.modelId,
    );
    if (!found) {
      return failure(
        key,
        "unavailable",
        `${request.provider}/${request.modelId} is not a decision model the current credentials give.`,
      );
    }
    if (role.apis && !role.apis.includes(found.api)) {
      return failure(
        key,
        "invalid",
        `${request.provider}/${request.modelId} uses the ${found.api} API; "${id}" accepts only ${role.apis.join(", ")}.`,
      );
    }
    binding = { provider: request.provider, model: request.modelId };
  }

  let current: Record<string, unknown>;
  try {
    const global = host.vscodeInspect(DECISION_MODELS_ROLES_SETTING)?.globalValue;
    current =
      typeof global === "object" && global !== null && !Array.isArray(global)
        ? { ...(global as Record<string, unknown>) }
        : {};
  } catch (error) {
    return failure(key, "write-failed", `Could not read ${rolesRow.key}: ${errorText(error)}`);
  }
  if (binding) current[id] = binding;
  else delete current[id];
  const next = Object.keys(current).length > 0 ? current : undefined;

  try {
    await host.vscodeUpdate(DECISION_MODELS_ROLES_SETTING, next);
  } catch (error) {
    return failure(
      key,
      "write-failed",
      `VS Code did not save ${rolesRow.key}: ${errorText(error)}`,
    );
  }
  const warnings: string[] = [];
  try {
    await host.afterVscodeWrite?.(rolesRow.key);
  } catch (error) {
    warnings.push(`Saved, but applying it failed: ${errorText(error)}`);
  }
  return { ok: true, key, priorErrors: [], warnings };
}

/**
 * Asks the decision server named `name`, declared in models.json or listed in
 * `pi.decisionModels.servers` (models.json first); never rejects.
 */
export async function checkDecisionServerByName(
  host: SettingsPanelHost,
  name: string,
): Promise<DecisionServerCheckResult> {
  const { config } = parseConfig({
    servers: host.vscodeSetting?.(DECISION_MODELS_SERVERS_SETTING),
    roles: undefined,
  });
  const server =
    host.decisionServersInModelsJson?.().find((entry) => entry.name === name) ??
    config.servers.find((entry) => entry.name === name);
  if (!server) return { kind: "unknown_server" };
  return checkDecisionServer(server.url, { signal: AbortSignal.timeout(SERVER_CHECK_TIMEOUT_MS) });
}

/** What a move of a decision server to models.json came to. */
export type DecisionServerMoveResult =
  | { ok: true; message: string; warnings: string[] }
  | { ok: false; message: string };

function isNamed(entry: unknown, name: string): boolean {
  return (
    typeof entry === "object" &&
    entry !== null &&
    typeof (entry as { name?: unknown }).name === "string" &&
    (entry as { name: string }).name.trim() === name
  );
}

function listsServer(value: unknown, name: string): boolean {
  return Array.isArray(value) && value.some((entry) => isNamed(entry, name));
}

/**
 * Moves the server of `pi.decisionModels.servers` named `name` to models.json: the host adds it
 * there first (it asks the user and writes the file), and only after that does the entry leave the
 * setting. If the file is not written, the setting is not touched. If the entry cannot be removed,
 * both stay and models.json is used (the setting entry is skipped when its name is declared there).
 * Only a face of VS Code in a local window may move: models.json is user-wide, and a page cannot
 * reach this route at all.
 */
export async function moveDecisionServerToModelsJson(
  controller: SettingsPanelController,
  surface: SettingsSurface,
  name: string,
): Promise<DecisionServerMoveResult> {
  const fail = (message: string): DecisionServerMoveResult => ({ ok: false, message });
  const host = controller.host;
  if (surface !== "vscode")
    return fail("A decision server can be moved to models.json from VS Code only.");
  if (controller.inRemoteWindow()) {
    return fail(
      "A decision server cannot be moved from a remote window: its setting is machine-scoped.",
    );
  }
  if (!host.addDecisionServerToModelsJson || !host.vscodeInspect || !host.vscodeUpdate) {
    return fail("This host cannot write models.json.");
  }
  if (host.decisionServersInModelsJson?.().some((server) => server.name === name)) {
    return fail(
      `models.json already declares "${name}"; remove the entry from pi.decisionModels.servers in the VS Code settings.`,
    );
  }
  const { config } = parseConfig({
    servers: host.vscodeSetting?.(DECISION_MODELS_SERVERS_SETTING),
    roles: undefined,
  });
  const server = config.servers.find((entry) => entry.name === name);
  if (!server) return fail(`"${name}" is not listed in pi.decisionModels.servers.`);

  const added = await host.addDecisionServerToModelsJson(server);
  if (!added.ok) return fail(added.message);

  const warnings: string[] = [];
  let inspected: ReturnType<NonNullable<SettingsPanelHost["vscodeInspect"]>>;
  try {
    inspected = host.vscodeInspect(DECISION_MODELS_SERVERS_SETTING);
  } catch (error) {
    inspected = undefined;
    warnings.push(`Could not read ${DECISION_MODELS_SERVERS_SETTING}: ${errorText(error)}`);
  }
  const global = inspected?.globalValue;
  if (listsServer(global, name)) {
    const rest = (global as unknown[]).filter((entry) => !isNamed(entry, name));
    try {
      await host.vscodeUpdate(DECISION_MODELS_SERVERS_SETTING, rest.length > 0 ? rest : undefined);
      await host.afterVscodeWrite?.(DECISION_MODELS_SERVERS_SETTING);
    } catch (error) {
      warnings.push(
        `"${name}" is in models.json, but VS Code did not remove it from ${DECISION_MODELS_SERVERS_SETTING} (${errorText(error)}). Remove it there; models.json is used meanwhile.`,
      );
    }
  } else {
    warnings.push(
      `"${name}" is in models.json, but the Global value of ${DECISION_MODELS_SERVERS_SETTING} does not list it. Remove it from the scope that does; models.json is used meanwhile.`,
    );
  }
  if (
    listsServer(inspected?.workspaceValue, name) ||
    listsServer(inspected?.workspaceFolderValue, name)
  ) {
    warnings.push(
      `A workspace value of ${DECISION_MODELS_SERVERS_SETTING} also lists "${name}"; remove it there.`,
    );
  }
  return {
    ok: true,
    message: `Moved "${name}" to models.json${added.addedKey ? ' with "apiKey": "local"' : ""}. Run /reload to use it.`,
    warnings,
  };
}
