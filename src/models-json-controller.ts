/**
 * Providers panel controller (models.json GUI editor) — sibling of
 * `ToolsYamlController`.
 *
 * Owns `~/.pi/agent/models.json` provider CRUD (`baseUrl` / `api` / `apiKey` /
 * the `id` of chat entries in `models[]` — the panel's owned fields). Entries of
 * `models[]` with another `type` (`classifier`, `image`, …) are kept as written, in
 * their original relative order, and listed read-only as `typedModels`. Existence and edit values come
 * from reading the file directly ("derive from the config file, not the
 * extension snapshot");
 * `ModelRuntime` is used only as an overlay to classify rows already loaded
 * from models.json (api-key kind) and to enumerate built-in / extension
 * providers that have no models.json entry. This keeps the panel usable even
 * when the runtime failed to compose a provider.
 *
 * Reflection after a save is split in two (design doc D5): the file-derived
 * list is pushed immediately, then `ModelRuntime.refresh()` runs in the
 * background and a second push follows once the model picker / auth rows have
 * been refreshed. Neither push opens the panel on its own (`open` is only set
 * true in response to `providers_open`) — an unattended reload push must not
 * pop a closed panel back open (mirrors AuthModelController.pushAuthStatus's
 * `open` flag).
 */

import * as nodeFs from "node:fs";
import * as nodePath from "node:path";
import * as vscode from "vscode";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { isDecisionServerProvider, type DecisionServerConfig } from "@gigamori/pi-decision-models";
import { writeFileAtomic } from "./atomic-write.ts";
import { OLDER_PI_WARNING, planDecisionServerMove } from "./decision-models-json.ts";
import type { HostBridge } from "./host-bridge.ts";
import { CatalogSource } from "./models-dev-import/catalog.ts";
import {
  loadBuiltinProviderIds,
  normalizeExcludePatterns,
} from "./models-dev-import/codex-models.ts";
import { isManagedProviderId } from "./models-dev-import/convert.ts";
import { ModelsDevImporter, type ModelsFileState } from "./models-dev-import/importer.ts";
import { API_KEY_SENTINEL_CHAR } from "./webview/protocol.ts";
import type {
  ProviderChange,
  ProviderDraft,
  ProviderEntryInfo,
  ProviderTypedModelInfo,
  ViewBoundMsg,
} from "./webview/protocol.ts";

/** design §5.3: the panel's own placeholder for a server that needs no key (`docs/models.md:37`). */
const KEYLESS_PLACEHOLDER = "none";

/**
 * Host surface `ModelsJsonController` uses. A `HostBridge` superset, like
 * `ToolsYamlHost`, but reaches the model surface instead of session reload: this
 * controller reflects saves via `refresh()` + picker/auth refresh, never
 * `reloadSession()` (design D5 — a full session rebuild is not needed and
 * would reintroduce the network-await blocking `refresh()` already has).
 */
export interface ModelsJsonHost extends HostBridge {
  readonly modelRuntime: ModelRuntime | undefined;
  readonly activeSession: AgentSession | undefined;
  /** isStreaming, or a host-side prompt() that has not settled (pre-processing window). */
  isSessionBusy(session: AgentSession | undefined): boolean;
  /** `pi.experimental.modelsDevImport`, read from the configuration now (never cached). */
  isModelsDevImportEnabled(): boolean;
  /** `pi.experimental.modelsDevImportExclude`, read from the configuration now; any shape, normalized by the controller. */
  modelsDevImportExclude(): unknown;
  /** Re-push the model picker catalog (AuthModelController.sendModelList). */
  refreshModelList(): Promise<void>;
  /** Re-classify /auth rows (AuthModelController.pushAuthStatus). */
  refreshAuthStatus(): Promise<void>;
}

/**
 * The 4 fields this panel edits; everything else in a provider entry is preserved verbatim. Inside
 * `models` the panel edits the chat entries only (see `isChatModelEntry`).
 */
const OWNED_KEYS = ["baseUrl", "api", "apiKey", "models"] as const;

/** Literal prefix `ModelRuntime.getError()` uses for its availability entry. */
const AVAILABILITY_ERROR_PREFIX = "Availability refresh: ";

interface RawModelsJson {
  providers: Record<string, Record<string, unknown>>;
}

/**
 * Strip `//` line comments and trailing commas, leaving string literals
 * untouched. Local copy of `pi/packages/coding-agent/src/utils/json.ts`
 * `stripJsonComments` — not exported from the package, and the panel commits
 * to NOT preserving either on write (design Q1), so duplicating this small
 * read-side helper is simpler than plumbing a private export.
 *
 * Note it drops BOTH comments and trailing commas, so "output differs from
 * input" means "this file uses JSON extras", not "this file has comments" —
 * the Apply warning is worded accordingly.
 */
function stripJsonComments(input: string): string {
  return input
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (m) => (m[0] === '"' ? m : ""))
    .replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (m, tail) => tail ?? (m[0] === '"' ? m : ""));
}

const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_VAR_NAME_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]*/;

/**
 * Does this models.json config value reference at least one environment
 * variable? Mirrors the `template` branch of `parseConfigValueTemplate` in
 * `pi/packages/coding-agent/src/core/resolve-config-value.ts` (`$$` and `$!`
 * escape a literal, `${NAME}` and `$NAME` are references), reduced to a
 * yes/no. Kept in sync by hand — the syntax is small and stable, and the
 * alternative (asking the runtime) reports the PREVIOUS config until the next
 * reload, which would show a stale badge on the panel's own immediate push.
 */
function referencesEnvVar(config: string): boolean {
  let index = 0;
  while (index < config.length) {
    const dollarIndex = config.indexOf("$", index);
    if (dollarIndex < 0) return false;
    const nextChar = config[dollarIndex + 1];
    if (nextChar === "$" || nextChar === "!") {
      index = dollarIndex + 2;
      continue;
    }
    if (nextChar === "{") {
      const endIndex = config.indexOf("}", dollarIndex + 2);
      if (endIndex < 0) {
        index = dollarIndex + 1;
        continue;
      }
      if (ENV_VAR_NAME_RE.test(config.slice(dollarIndex + 2, endIndex))) return true;
      index = endIndex + 1;
      continue;
    }
    if (ENV_VAR_NAME_PREFIX_RE.test(config.slice(dollarIndex + 1))) return true;
    index = dollarIndex + 1;
  }
  return false;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** The top-level fields of a models.json text other than `providers`, so a rewrite keeps them. */
function readRootExtras(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(stripJsonComments(text.replace(/^\uFEFF/u, "")));
    if (!isPlainRecord(parsed)) return {};
    const { providers: _providers, ...rest } = parsed;
    return rest;
  } catch {
    return {};
  }
}

/**
 * A `models[]` entry the panel owns: no `type`, or `type: "chat"`. pi 1.11 matches entries by type
 * and id, so a chat model and a decision model may share an id; every other `type` is kept as written.
 */
function isChatModelEntry(m: Record<string, unknown>): boolean {
  return m["type"] === undefined || m["type"] === "chat";
}

/** The first typed entry of a provider that has no `baseUrl` of its own, so it relies on the provider's. */
function typedEntryWithoutBaseUrl(
  provider: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const models = provider?.["models"];
  if (!Array.isArray(models)) return undefined;
  return models
    .filter(isPlainRecord)
    .filter((m) => !isChatModelEntry(m))
    .find((m) => typeof m["baseUrl"] !== "string" || m["baseUrl"].length === 0);
}

/** How the panel names a typed entry in messages (`classifier` is a decision model). */
function typedModelLabel(type: unknown): string {
  if (type === "classifier") return "decision model";
  if (type === "image") return "image model";
  return typeof type === "string" ? `${type} model` : "typed model";
}

/** What the controller takes beyond the host; tests replace the network and the temporary directory. */
export interface ModelsJsonControllerDeps {
  fetch?: typeof fetch;
  /** Where pi's validation of an import writes its temporary models.json. */
  tmpRoot?: string;
}

export class ModelsJsonController {
  /** First-Apply-only JSON-extras warning (design Q1); resets are not needed across a panel lifetime. */
  private warnedAboutJsonExtras = false;
  private readonly modelsDev: ModelsDevImporter;

  /**
   * The background reflection started by the last `applyChanges` (design D5).
   * Production code deliberately does NOT await this — the whole point is that
   * the save completes without waiting on `refresh()`'s network pass.
   * Exposed only so tests can settle it deterministically instead of counting
   * microtask ticks.
   */
  private reflection: Promise<void> = Promise.resolve();
  get pendingReflection(): Promise<void> {
    return this.reflection;
  }

  constructor(
    private readonly host: ModelsJsonHost,
    private readonly modelsPathOverride?: string,
    deps: ModelsJsonControllerDeps = {},
  ) {
    this.modelsDev = new ModelsDevImporter(
      {
        isEnabled: () => this.host.isModelsDevImportEnabled(),
        isBusy: () => this.host.isSessionBusy(this.host.activeSession),
        readModels: () => this.readModelsFile(),
        writeModels: (providers) => this.writeProviders(providers),
        registeredProviderIds: () => this.host.modelRuntime?.getRegisteredProviderIds() ?? [],
        excludePatterns: () => normalizeExcludePatterns(this.host.modelsDevImportExclude()),
        modelsStorePath: () =>
          nodePath.join(nodePath.dirname(this.resolveModelsPath()), "models-store.json"),
        warnJsonExtras: () => this.warnJsonExtrasOnce(),
        post: (msg) => this.postModelsDev(msg),
        afterWrite: (providerId) => this.afterModelsDevWrite(providerId),
        tmpRoot: deps.tmpRoot,
      },
      new CatalogSource({ fetch: deps.fetch ?? ((input, init) => fetch(input, init)) }),
    );
  }

  private resolveModelsPath(): string {
    return this.modelsPathOverride ?? nodePath.join(getAgentDir(), "models.json");
  }

  /**
   * Read and parse models.json. Returns `null` for ENOENT (a fresh file will
   * be created on first write) and for a malformed file — callers must not
   * write through a malformed file (they would clobber whatever the human
   * intended when they leave the models.json in that state; see U9).
   */
  private readRaw():
    | {
        raw: RawModelsJson;
        hadJsonExtras: boolean;
        text: string;
      }
    | null
    | "missing" {
    const path = this.resolveModelsPath();
    let content: string;
    try {
      content = nodeFs.readFileSync(path, "utf-8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return "missing";
      return null;
    }
    const stripped = stripJsonComments(content);
    // Comments AND trailing commas both vanish here, so this flag means "uses
    // JSON extras a full rewrite will drop", not "has comments".
    const hadJsonExtras = stripped !== content;
    try {
      const parsed: unknown = JSON.parse(stripped);
      if (!isPlainRecord(parsed)) return null;
      const providers = isPlainRecord(parsed["providers"])
        ? (parsed["providers"] as Record<string, unknown>)
        : {};
      const out: Record<string, Record<string, unknown>> = {};
      for (const [id, entry] of Object.entries(providers)) {
        if (isPlainRecord(entry)) out[id] = entry;
      }
      return { raw: { providers: out }, hadJsonExtras, text: content };
    } catch {
      return null;
    }
  }

  /**
   * Classify an apiKey purely from the value we just read out of models.json,
   * matching `configuredRequestAuthStatus` in
   * `pi/packages/coding-agent/src/core/provider-composer.ts` (command → env →
   * literal). Deliberately NOT read off `getProviderAuthStatus`: that reflects
   * the config loaded at the last `refresh()`, so on the panel's own
   * immediate post-write push it would still describe the previous value.
   */
  private classifyApiKey(value: unknown): {
    hasApiKey: boolean;
    apiKeyKind?: "literal" | "command" | "env" | "keyless";
  } {
    if (typeof value !== "string" || value.length === 0) return { hasApiKey: false };
    // The panel's own placeholder — surfaced as "no key set" (hasApiKey:false)
    // so the field renders empty, but tagged "keyless" so the caption reads
    // "keyless (placeholder)" instead of the generic "not set" (design §5.3).
    if (value === KEYLESS_PLACEHOLDER) return { hasApiKey: false, apiKeyKind: "keyless" };
    if (value.startsWith("!")) return { hasApiKey: true, apiKeyKind: "command" };
    if (referencesEnvVar(value)) return { hasApiKey: true, apiKeyKind: "env" };
    return { hasApiKey: true, apiKeyKind: "literal" };
  }

  private buildEntries(raw: RawModelsJson): ProviderEntryInfo[] {
    const rt = this.host.modelRuntime;
    const registeredIds = new Set(rt?.getRegisteredProviderIds() ?? []);
    const entries: ProviderEntryInfo[] = [];

    for (const [id, entry] of Object.entries(raw.providers)) {
      const modelsField = Array.isArray(entry["models"]) ? (entry["models"] as unknown[]) : [];
      const records = modelsField.filter(isPlainRecord);
      const modelIds = records
        .filter(isChatModelEntry)
        .map((m) => m["id"])
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const typedModels: ProviderTypedModelInfo[] = records
        .filter((m) => !isChatModelEntry(m))
        .flatMap((m) =>
          typeof m["id"] === "string" && m["id"].length > 0
            ? [
                {
                  type: typeof m["type"] === "string" ? m["type"] : "unknown",
                  id: m["id"],
                  ...(typeof m["api"] === "string" ? { api: m["api"] } : {}),
                },
              ]
            : [],
        );
      const preservedFields = Object.keys(entry).filter(
        (k) => !(OWNED_KEYS as readonly string[]).includes(k),
      );
      const { hasApiKey, apiKeyKind } = this.classifyApiKey(entry["apiKey"]);
      entries.push({
        id,
        displayName: typeof entry["name"] === "string" ? entry["name"] : undefined,
        origin: "models_json",
        baseUrl: typeof entry["baseUrl"] === "string" ? entry["baseUrl"] : undefined,
        api: typeof entry["api"] === "string" ? entry["api"] : undefined,
        hasApiKey,
        apiKeyKind,
        modelIds,
        ...(typedModels.length > 0 ? { typedModels } : {}),
        preservedFields,
        // Q2: an oauth:"radius" provider is shown but not editable — this
        // panel never touches `oauth`, but half-editing baseUrl/apiKey on a
        // radius-gated provider is confusing, so keep the whole row read-only.
        editable: entry["oauth"] !== "radius",
        managed: isManagedProviderId(id),
      });
    }

    if (rt) {
      for (const provider of rt.getProviders()) {
        if (raw.providers[provider.id]) continue; // already listed as a models.json row
        entries.push({
          id: provider.id,
          displayName: provider.name,
          origin: registeredIds.has(provider.id) ? "extension" : "builtin",
          modelIds: rt.getModels(provider.id).map((m) => m.id),
          hasApiKey: false,
          preservedFields: [],
          // Q3: no models.json entry to edit — read-only.
          editable: false,
        });
      }
    }

    return entries;
  }

  /**
   * `getError()` joins config errors, composition errors and finally an
   * `Availability refresh: …` entry with `\n\n` (`core/model-runtime.ts`
   * getError). Only the first two describe what this panel writes; the
   * availability one fires whenever a configured endpoint is unreachable,
   * which for local endpoints is the normal state (design D7 / review F4).
   *
   * The availability entry is always LAST, so everything from that block on is
   * dropped — truncating rather than filtering block-by-block, so an
   * availability message that itself contains a blank line cannot leak its
   * tail through (review I5).
   */
  private filterError(raw: string | undefined): string | undefined {
    if (!raw) return undefined;
    const blocks = raw.split("\n\n");
    const availabilityAt = blocks.findIndex((b) => b.startsWith(AVAILABILITY_ERROR_PREFIX));
    const kept = availabilityAt === -1 ? blocks : blocks.slice(0, availabilityAt);
    const joined = kept.join("\n\n").trim();
    return joined.length > 0 ? joined : undefined;
  }

  private pushList(opts: { open?: boolean; focus?: string; rebuild?: boolean } = {}): void {
    const configPath = this.resolveModelsPath();
    const read = this.readRaw();
    const raw: RawModelsJson = read === "missing" || read === null ? { providers: {} } : read.raw;
    const providers = this.buildEntries(raw);
    const runtimeError = this.filterError(this.host.modelRuntime?.getError());
    const unparsable = read === null;
    const error = unparsable
      ? `Could not read or parse models.json.${runtimeError ? `\n\n${runtimeError}` : ""}`
      : runtimeError;
    this.host.postEvent(
      { to: "activeSurface" },
      {
        kind: "providers_list",
        providers,
        configPath,
        error,
        focus: opts.focus,
        open: opts.open,
        unparsable,
        modelsDevEnabled: this.host.isModelsDevImportEnabled(),
        rebuild: opts.rebuild,
      },
    );
  }

  /** Handle `providers_open`. */
  openPanel(focus?: string): void {
    this.pushList({ open: true, focus });
  }

  /**
   * Handle `providers_open_config` (design §4/§7/§8). `open_file`'s resolver
   * confines paths to the workspace root (`webview/file-resolve.ts`) and
   * refuses `~/.pi/agent/models.json` with an `outside` notice, since it is
   * always outside it — reviewed and confirmed (V1) — so the recovery banner
   * needs its own direct route to the editor instead of reusing that message.
   */
  async openConfigFile(): Promise<void> {
    try {
      await vscode.window.showTextDocument(vscode.Uri.file(this.resolveModelsPath()));
    } catch (e) {
      vscode.window.showErrorMessage(
        `Could not open models.json: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Handle `apply_provider_changes`. Order: streaming guard → validate →
   * write → immediate push (file-derived, no runtime wait) → background
   * `refresh()` + picker/auth refresh → second push (design D5).
   */
  async applyChanges(changes: ProviderChange[]): Promise<void> {
    if (this.host.isSessionBusy(this.host.activeSession)) {
      vscode.window.showWarningMessage(
        "Cannot change providers while streaming — wait for the response to finish.",
      );
      return;
    }

    const read = this.readRaw();
    if (read === null) {
      vscode.window.showErrorMessage(
        "models.json is not valid JSON — fix it externally, then try again.",
      );
      this.pushList();
      return;
    }
    const raw: RawModelsJson = read === "missing" ? { providers: {} } : read.raw;
    if (read !== "missing" && read.hadJsonExtras) this.warnJsonExtrasOnce();

    const validationError = this.validate(
      changes,
      raw,
      await this.builtinIdsForValidation(changes, raw),
    );
    if (validationError) {
      vscode.window.showErrorMessage(`Could not save providers: ${validationError}`);
      this.pushList();
      return;
    }

    this.applyMutations(raw, changes);

    try {
      writeFileAtomic(this.resolveModelsPath(), `${JSON.stringify(raw, null, 2)}\n`);
    } catch (e) {
      vscode.window.showErrorMessage(
        `Failed to write models.json: ${e instanceof Error ? e.message : String(e)}`,
      );
      this.pushList();
      return;
    }

    this.pushList();
    this.reflection = this.reflectAfterWrite(changes.map((c) => c.id));
  }

  /**
   * Add a decision server of the older `pi.decisionModels.servers` setting to models.json as a
   * provider with classifier entries (`planDecisionServerMove` holds the rules). Same guards as a
   * Providers panel save: a busy session, an unreadable file and a file whose comments a rewrite
   * would drop all refuse (nothing asks here to rewrite the file). After the user confirms, the file
   * is written atomically with every other provider kept, and the list and the model catalog are
   * refreshed. The caller removes the old setting entry only after `ok: true`.
   */
  async addDecisionServer(
    server: DecisionServerConfig,
  ): Promise<{ ok: true; created: boolean; addedKey: boolean } | { ok: false; message: string }> {
    const refuse = (message: string) => ({ ok: false as const, message });
    if (this.host.isSessionBusy(this.host.activeSession)) {
      return refuse("Cannot change providers while streaming — wait for the response to finish.");
    }
    const read = this.readRaw();
    if (read === null) {
      return refuse("models.json is not valid JSON — fix it externally, then try again.");
    }
    if (read !== "missing" && read.hadJsonExtras) {
      return refuse(
        "models.json uses comments or trailing commas, which a rewrite removes. Remove them first, or add the provider by hand.",
      );
    }
    const providers = read === "missing" ? {} : read.raw.providers;
    let builtin: ReadonlySet<string> = new Set();
    try {
      builtin = await loadBuiltinProviderIds({
        storePath: nodePath.join(nodePath.dirname(this.resolveModelsPath()), "models-store.json"),
      });
    } catch {
      // No built-in list: only the registered providers below can be told apart.
    }
    const rt = this.host.modelRuntime;
    const registered = new Set(rt?.getRegisteredProviderIds() ?? []);
    const reserved = (name: string) =>
      builtin.has(name) ||
      (registered.has(name) && !isDecisionServerProvider(rt?.getRegisteredNativeProvider(name)));
    const plan = planDecisionServerMove(providers, server, reserved);
    if (!plan.ok) return refuse(plan.message);

    const path = this.resolveModelsPath();
    const choice = await vscode.window.showWarningMessage(
      `Move the decision server "${server.name}" to ${path}? ${OLDER_PI_WARNING}`,
      { modal: true },
      "Move",
    );
    if (choice !== "Move") return refuse("Cancelled.");
    try {
      writeFileAtomic(
        path,
        `${JSON.stringify({ ...(read === "missing" ? {} : readRootExtras(read.text)), providers: plan.providers }, null, 2)}\n`,
      );
    } catch (e) {
      return refuse(`Failed to write models.json: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.pushList();
    this.reflection = this.reflectAfterWrite([server.name]);
    return { ok: true, created: plan.created, addedKey: plan.addedKey };
  }

  // ── models.dev import (experimental; design: project-notes/specs/models-dev-import.md) ──

  /** The import's answers go to the face the user is on, like the provider list. */
  private postModelsDev(msg: ViewBoundMsg): void {
    this.host.postEvent({ to: "activeSurface" }, msg);
  }

  /** Handle `models_dev_open`. */
  openModelsDev(): Promise<void> {
    return this.modelsDev.open();
  }

  /** Handle `models_dev_select`. */
  selectModelsDevUpstream(upstreamId: string): Promise<void> {
    return this.modelsDev.select(upstreamId);
  }

  /** Handle `models_dev_models_open`. */
  openModelsDevModels(upstreamId: string): Promise<void> {
    return this.modelsDev.openModels(upstreamId);
  }

  /** Handle `models_dev_models_select`. */
  selectModelsDevModels(upstreamId: string, modelIds: string[]): Promise<void> {
    return this.modelsDev.selectModels(upstreamId, modelIds);
  }

  /** Handle `models_dev_confirm`. */
  confirmModelsDev(token: string, accept: boolean): Promise<void> {
    return this.modelsDev.confirm(token, accept);
  }

  /** Handle `models_dev_release`. */
  releaseModelsDev(): void {
    this.modelsDev.release();
  }

  /** `readRaw` in the importer's terms. */
  private readModelsFile(): ModelsFileState {
    const read = this.readRaw();
    if (read === "missing") return { kind: "missing" };
    if (read === null) return { kind: "unparsable" };
    return {
      kind: "ok",
      providers: read.raw.providers,
      text: read.text,
      hadJsonExtras: read.hadJsonExtras,
    };
  }

  private writeProviders(providers: Record<string, Record<string, unknown>>): void {
    writeFileAtomic(this.resolveModelsPath(), `${JSON.stringify({ providers }, null, 2)}\n`);
  }

  private warnJsonExtrasOnce(): void {
    if (this.warnedAboutJsonExtras) return;
    this.warnedAboutJsonExtras = true;
    vscode.window.showWarningMessage(
      "models.json uses comments or trailing commas — saving from the Providers panel rewrites the whole file and removes them.",
    );
  }

  /**
   * After an import or update was written: the first push carries `rebuild`, so the panel
   * rebuilds its working state from the file; the background push in `reflectAfterWrite` does
   * not, so it keeps whatever the user edits meanwhile (D8).
   */
  private afterModelsDevWrite(providerId: string): void {
    this.pushList({ rebuild: true });
    this.reflection = this.reflectAfterWrite([providerId]);
  }

  /**
   * D7: reject the whole batch (no partial write) if any change is malformed.
   *
   * `delete` followed by `upsert` of the SAME id is legal and meaningful — it
   * is the "recreate under this id" flow (the panel emits it when a provider
   * is deleted and then re-added in one session). `applyMutations` walks the
   * array in order, so the delete drops the old entry and its preserved
   * fields, then the upsert writes a fresh one. Every other repeat of an id
   * (two upserts, two deletes, or upsert-then-delete) is ambiguous and
   * rejected (review I1).
   *
   * A provider that declares models must also carry `api` and `baseUrl`:
   * `modelFromJson` (`core/provider-composer.ts`) resolves them as
   * `model ?? provider ?? builtin-default` and throws without them, which
   * silently produced a provider with zero models and a composition error in
   * the panel. Only a provider inheriting from a builtin/extension base is
   * exempt (review B1).
   */
  private validate(
    changes: ProviderChange[],
    raw: RawModelsJson,
    builtinIds: ReadonlySet<string>,
  ): string | undefined {
    const deleted = new Set<string>();
    const upserted = new Set<string>();
    for (const change of changes) {
      if (!change.id.trim()) return "a provider id is empty";
      if (change.op === "delete") {
        if (deleted.has(change.id)) return `provider "${change.id}" is deleted twice in this batch`;
        if (upserted.has(change.id))
          return `provider "${change.id}" is deleted after being written in this batch`;
        deleted.add(change.id);
        continue;
      }
      if (upserted.has(change.id)) return `duplicate provider id "${change.id}" in this batch`;
      upserted.add(change.id);
      // Defense-in-depth (design §5.3/D7): the panel's own sentinel-mismatch
      // detector should already block Apply before this is ever sent, but
      // never write a value carrying the mask character regardless.
      if (change.draft.apiKey?.includes(API_KEY_SENTINEL_CHAR)) {
        return `provider "${change.id}" has a masked API key value — this should not happen from the panel`;
      }
      const modelSeen = new Set<string>();
      for (const modelId of change.draft.modelIds) {
        if (!modelId.trim()) return `provider "${change.id}" has an empty model id`;
        if (modelSeen.has(modelId))
          return `provider "${change.id}" has duplicate model id "${modelId}"`;
        modelSeen.add(modelId);
      }
      if (change.draft.modelIds.length > 0 && !this.inheritsFromBase(change.id, raw, builtinIds)) {
        if (!change.draft.api?.trim()) {
          return `provider "${change.id}" declares models, so it needs an API (local endpoints use "openai-completions")`;
        }
        if (!change.draft.baseUrl?.trim()) {
          return `provider "${change.id}" declares models, so it needs a base URL`;
        }
      }
      // A delete earlier in this batch drops the old entry, typed entries included, so only an
      // upsert onto the entry as it is in the file keeps them. pi throws `no "baseUrl" specified`
      // for a typed entry that has neither its own base URL nor the provider's, at load time.
      // Refuse only the transition: the file's provider has a base URL and this save empties it.
      // A provider that never had one is not made worse by a save, so it is not blocked.
      const fileBaseUrl = raw.providers[change.id]?.["baseUrl"];
      if (
        !deleted.has(change.id) &&
        !change.draft.baseUrl?.trim() &&
        typeof fileBaseUrl === "string" &&
        fileBaseUrl.trim().length > 0
      ) {
        const reliant = typedEntryWithoutBaseUrl(raw.providers[change.id]);
        if (reliant) {
          return `provider "${change.id}" keeps ${typedModelLabel(reliant["type"])} "${String(reliant["id"])}", which has no base URL of its own, so the provider needs a base URL`;
        }
      }
    }
    return undefined;
  }

  /**
   * Would this provider inherit `api` / `baseUrl` from a builtin or an
   * extension registration? True only when the runtime already knows the id
   * from OUTSIDE models.json — an id that exists solely because of the current
   * models.json entry has nothing to inherit from. A row of models.json that
   * overlays a builtin provider (`openai-codex` with `modelOverrides`) also
   * inherits: the runtime lists it either way, so `builtinIds` (what pi ships,
   * from a runtime without models.json) tells the two apart.
   */
  private inheritsFromBase(
    providerId: string,
    raw: RawModelsJson,
    builtinIds: ReadonlySet<string>,
  ): boolean {
    if (builtinIds.has(providerId)) return true;
    const rt = this.host.modelRuntime;
    if (!rt) return false;
    if (rt.getRegisteredProviderIds().includes(providerId)) return true;
    return rt.getProvider(providerId) !== undefined && raw.providers[providerId] === undefined;
  }

  /**
   * The ids pi ships, for the one case `inheritsFromBase` cannot decide from the live runtime: a
   * change that keeps models on a provider that already has a row in models.json. Computed only
   * then, because it starts a temporary runtime; a failure means "none", which keeps the old rule.
   */
  private async builtinIdsForValidation(
    changes: ProviderChange[],
    raw: RawModelsJson,
  ): Promise<ReadonlySet<string>> {
    const needed = changes.some(
      (c) => c.op === "upsert" && c.draft.modelIds.length > 0 && raw.providers[c.id] !== undefined,
    );
    if (!needed) return new Set();
    try {
      return await loadBuiltinProviderIds({
        storePath: nodePath.join(nodePath.dirname(this.resolveModelsPath()), "models-store.json"),
      });
    } catch {
      return new Set();
    }
  }

  private applyMutations(raw: RawModelsJson, changes: ProviderChange[]): void {
    for (const change of changes) {
      if (change.op === "delete") {
        delete raw.providers[change.id];
        continue;
      }
      const existing = { ...raw.providers[change.id] };
      this.applyDraft(existing, change.draft);
      raw.providers[change.id] = existing;
    }
  }

  /** Mutate `entry` in place per the field-specific semantics in ProviderDraft's doc comment. */
  private applyDraft(entry: Record<string, unknown>, draft: ProviderDraft): void {
    // baseUrl / api: full-replace. Empty string behaves like "not provided" (F5 minLength 1).
    if (draft.baseUrl) entry["baseUrl"] = draft.baseUrl;
    else delete entry["baseUrl"];

    if (draft.api) entry["api"] = draft.api;
    else delete entry["api"];

    // apiKey: delta (D6 — the current value never reaches the webview). A stray
    // "" (the webview should send null for Clear) is treated the same as null,
    // defense-in-depth per D7 — never write an empty string (F5 minLength 1).
    if (draft.apiKey === null || draft.apiKey === "") delete entry["apiKey"];
    else if (typeof draft.apiKey === "string") entry["apiKey"] = draft.apiKey;
    // undefined: leave entry["apiKey"] untouched.

    const existingModels = Array.isArray(entry["models"])
      ? (entry["models"] as unknown[]).filter(isPlainRecord)
      : [];
    // The draft describes chat entries only: the id map ignores typed entries, so a chat model and a
    // decision model sharing an id stay apart, and the typed entries are written back untouched.
    const typedEntries = existingModels.filter((m) => !isChatModelEntry(m));
    const byId = new Map(
      existingModels
        .filter(isChatModelEntry)
        .filter((m) => typeof m["id"] === "string")
        .map((m) => [m["id"] as string, m]),
    );
    // No rename concept (design D4 / review F3): an id in draft.modelIds that
    // matches an existing model keeps its other fields; an id with no match
    // is a brand-new `{ id }` entry (this covers both genuine additions and
    // what a user experiences as "renaming" — the old detailed entry is gone).
    // Chat entries first, then the typed entries in their original relative order.
    entry["models"] = [...draft.modelIds.map((id) => byId.get(id) ?? { id }), ...typedEntries];
  }

  private async reflectAfterWrite(changedIds: readonly string[]): Promise<void> {
    const rt = this.host.modelRuntime;
    try {
      if (rt) await rt.refresh();
      await this.host.refreshModelList();
      await this.host.refreshAuthStatus();
    } catch (e) {
      vscode.window.showErrorMessage(
        `Providers saved, but refreshing models failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    this.notifyStaleSelection(changedIds);
    this.pushList();
  }

  /** Review F6/Q6: notify (never auto-`setModel`) when the active model's provider was edited or deleted. */
  private notifyStaleSelection(changedIds: readonly string[]): void {
    const activeProvider = this.host.activeSession?.model?.provider;
    if (!activeProvider) return;
    if (changedIds.includes(activeProvider)) {
      vscode.window.showInformationMessage(
        `Provider "${activeProvider}" was changed in the Providers panel — reselect the model to pick up the update.`,
      );
    }
  }
}
