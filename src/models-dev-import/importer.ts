/**
 * The host side of the models.dev import: the list, the preparation of one import or update, the
 * confirmation, and the write. It owns no I/O of its own beyond the catalog fetch and pi's
 * validation; models.json, the settings, the busy check and the messages go through `ports`, so
 * the controller that owns the file stays the one writer.
 *
 * What the page may do is small on purpose: it names an upstream id and answers a confirmation.
 * The entry, the diff and the key never come from the page, so what is confirmed is exactly what
 * is written, and the `apiKey` (which the page never sees) is carried over here (D2).
 *
 * Every step that could write checks, in this order: the setting is on (the import UI can stay
 * open after the setting is turned off), the session is not streaming, models.json reads, it is
 * unchanged since the preview, and pi accepts the entry that would be written.
 */

import { CatalogSource, summarizeCatalog } from "./catalog.ts";
import {
  checkCodexWrite,
  classifyCandidates,
  CODEX_TARGET,
  listCodexCandidates,
  loadBuiltinCodex,
  planCodexWrite,
  type BuiltinModel,
  type CodexCandidate,
  type CodexExpectation,
  type RuntimeSetup,
} from "./codex-models.ts";
import {
  convertUpstream,
  isLoopbackOrigin,
  managedProviderId,
  originOf,
  type ModelsJsonProviderEntry,
} from "./convert.ts";
import { diffEntries } from "./diff.ts";
import { validateEntry } from "./validate-entry.ts";
import type {
  ModelsDevKeyHint,
  ModelsDevProviderPlanInfo,
  ViewBoundMsg,
} from "../webview/protocol.ts";

type JsonRecord = Record<string, unknown>;

/** What reading models.json gave. `text` is the file as read, for the "unchanged" check. */
export type ModelsFileState =
  | { kind: "missing" }
  | { kind: "unparsable" }
  | { kind: "ok"; providers: Record<string, JsonRecord>; text: string; hadJsonExtras: boolean };

/** What the importer needs from the controller that owns models.json. */
export interface ImporterPorts {
  /** `pi.experimental.modelsDevImport`, read now. */
  isEnabled(): boolean;
  /** The active session is streaming or a prompt has not settled. */
  isBusy(): boolean;
  readModels(): ModelsFileState;
  /** Writes the whole models.json atomically. Throws on failure. */
  writeModels(providers: Record<string, JsonRecord>): void;
  /** Provider ids that something other than models.json registers (extensions, built-ins). */
  registeredProviderIds(): readonly string[];
  /** Tell the user once that a rewrite drops comments and trailing commas. */
  warnJsonExtras(): void;
  post(msg: ViewBoundMsg): void;
  /** The write succeeded: push the rebuilt list and start the background refresh. */
  afterWrite(providerId: string): void;
  /** `pi.experimental.modelsDevImportExclude`, read now: ids that the models addition does not offer. */
  excludePatterns(): readonly string[];
  /** The real `models-store.json` (pi.dev's distributed ids count as built-in), when there is one. */
  modelsStorePath(): string | undefined;
  /** Where the temporary models.json of the validation goes. Defaults to the OS temp directory. */
  tmpRoot?: string;
}

/** What both kinds of confirmation hold. */
interface PendingBase {
  token: string;
  providerId: string;
  /** models.json as the preview read it; a write needs it unchanged. */
  fileText: string | undefined;
  keyHint: ModelsDevKeyHint | undefined;
  /** The line that reports a successful write. */
  doneMessage: string;
}

/** An import or update of a `models.dev/<id>` provider: the whole entry is replaced. */
interface PendingProvider extends PendingBase {
  kind: "provider";
  entry: ModelsJsonProviderEntry & { apiKey?: string };
}

/** A models addition: the `openai-codex` entry as it would be written. */
interface PendingModels extends PendingBase {
  kind: "models";
  entry: JsonRecord;
  /** What each chosen id must resolve to, checked again before the write. */
  expected: CodexExpectation[];
  builtin: BuiltinModel[];
}

type Pending = PendingProvider | PendingModels;

const OFF_MESSAGE =
  "The models.dev import is off. Turn on pi.experimental.modelsDevImport in your VS Code settings.";

export class ModelsDevImporter {
  private pending: Pending | undefined;
  /** Counts select requests; an answer that finds a newer one started is dropped. */
  private selectSeq = 0;

  constructor(
    private readonly ports: ImporterPorts,
    private readonly source: CatalogSource,
  ) {}

  /** `models_dev_open`: load the catalog and answer with the import list. */
  async open(): Promise<void> {
    if (!this.guardEnabled()) {
      this.ports.post({ kind: "models_dev_catalog", error: OFF_MESSAGE });
      return;
    }
    this.pending = undefined;
    let snapshot;
    try {
      snapshot = await this.source.load();
    } catch (e) {
      this.ports.post({ kind: "models_dev_catalog", error: messageOf(e) });
      return;
    }
    if (!this.ports.isEnabled()) {
      this.ports.post({ kind: "models_dev_catalog", error: OFF_MESSAGE });
      return;
    }
    const file = this.ports.readModels();
    const existing = file.kind === "ok" ? file.providers : {};
    const registered = new Set(this.ports.registeredProviderIds());
    this.ports.post({
      kind: "models_dev_catalog",
      upstreams: summarizeCatalog(snapshot.catalog).map((row) => ({
        ...row,
        imported: managedProviderId(row.id) in existing,
        extensionRegistered: registered.has(`models-dev/${row.id}`),
        ...(row.id === CODEX_TARGET.upstreamId ? { addModelsTo: CODEX_TARGET.providerId } : {}),
      })),
      skippedUpstreams: snapshot.skippedUpstreams,
    });
  }

  /** `models_dev_select`: prepare the import or update of one upstream and ask for confirmation. */
  async select(upstreamId: string): Promise<void> {
    const seq = ++this.selectSeq;
    this.pending = undefined;
    if (!this.guardEnabled()) {
      this.fail(OFF_MESSAGE);
      return;
    }
    if (this.ports.isBusy()) {
      this.fail("Cannot change providers while streaming — wait for the response to finish.");
      return;
    }
    let snapshot;
    try {
      snapshot = await this.source.load();
    } catch (e) {
      this.fail(messageOf(e));
      return;
    }
    if (seq !== this.selectSeq) return;
    if (!this.ports.isEnabled()) {
      this.fail(OFF_MESSAGE);
      return;
    }
    const upstream = snapshot.catalog[upstreamId];
    if (!upstream) {
      this.fail(`"${upstreamId}" is no longer in the models.dev catalog. Nothing was changed.`);
      return;
    }
    const converted = convertUpstream(upstreamId, upstream);
    if (converted.kind === "empty") {
      this.fail(
        `models.dev lists no model of "${upstreamId}" that can be imported (${describeSkipped(converted.skipped)}). Nothing was changed.`,
      );
      return;
    }
    // Read the file after the fetch, so that what is previewed and what the write checks against
    // are the same read.
    const file = this.ports.readModels();
    if (file.kind === "unparsable") {
      this.fail("models.json is not valid JSON — fix it externally, then try again.");
      return;
    }
    const providers = file.kind === "ok" ? file.providers : {};
    const existing = providers[converted.providerId];
    const entry = withCarriedApiKey(converted.entry, existing);
    const diff = diffEntries(existing, entry as unknown as JsonRecord);
    if (diff.identical) {
      this.ports.post({
        kind: "models_dev_result",
        ok: true,
        providerId: converted.providerId,
        message: `${converted.providerId} is already up to date. Nothing was written.`,
      });
      return;
    }
    const invalid = await validateEntry(converted.providerId, entry, this.ports.tmpRoot);
    if (seq !== this.selectSeq) return;
    if (invalid) {
      this.fail(
        `pi would reject the converted ${converted.providerId}, so nothing was written:\n${invalid}`,
      );
      return;
    }

    const warnings: string[] = [];
    if (this.ports.registeredProviderIds().includes(`models-dev/${upstreamId}`)) {
      warnings.push(
        `An extension also registers models-dev/${upstreamId}, the same upstream. Its models would appear twice.`,
      );
    }
    if (converted.skipped.malformed > 0) {
      warnings.push(
        `${converted.skipped.malformed} model(s) with an unexpected shape were skipped.`,
      );
    }
    const plan: ModelsDevProviderPlanInfo = {
      mode: existing ? "update" : "import",
      providerId: converted.providerId,
      name: entry.name,
      modelCount: entry.models.length,
      origins: converted.origins,
      addedOrigins: diff.addedOrigins,
      removedOrigins: diff.removedOrigins,
      modelsAdded: diff.modelsAdded,
      modelsRemoved: diff.modelsRemoved,
      modelsChanged: diff.modelsChanged,
      fieldsChanged: diff.fieldsChanged,
      droppedKeys: diff.droppedKeys,
      keepsApiKey: entry.apiKey !== undefined,
      skipped: {
        unsuitable: converted.skipped.unsuitable,
        deprecated: converted.skipped.deprecated,
        noUsableApi: converted.skipped.noUsableApi,
        other: converted.skipped.malformed + converted.skipped.duplicate,
      },
      warnings,
    };
    const token = crypto.randomUUID();
    this.pending = {
      kind: "provider",
      token,
      providerId: converted.providerId,
      entry,
      doneMessage: `Wrote ${converted.providerId} (${entry.models.length} model(s)).`,
      fileText: file.kind === "ok" ? file.text : undefined,
      keyHint:
        entry.apiKey === undefined
          ? {
              providerId: converted.providerId,
              envNames: converted.keyEnv,
              loopbackOnly:
                converted.origins.length > 0 && converted.origins.every(isLoopbackOrigin),
            }
          : undefined,
    };
    this.ports.post({ kind: "models_dev_preview", token, plan });
  }

  /** `models_dev_models_open`: build the candidates of a models addition and answer with the picker's rows. */
  async openModels(upstreamId: string): Promise<void> {
    const seq = ++this.selectSeq;
    this.pending = undefined;
    const refuse = (error: string) =>
      this.ports.post({
        kind: "models_dev_models",
        upstreamId,
        providerId: CODEX_TARGET.providerId,
        error,
      });
    if (!this.guardEnabled()) return refuse(OFF_MESSAGE);
    if (upstreamId !== CODEX_TARGET.upstreamId) {
      return refuse(`Models of "${upstreamId}" cannot be added to a provider.`);
    }
    let snapshot;
    try {
      snapshot = await this.source.load();
    } catch (e) {
      return refuse(messageOf(e));
    }
    const upstream = snapshot.catalog[upstreamId];
    if (!upstream) return refuse(`"${upstreamId}" is no longer in the models.dev catalog.`);
    const file = this.ports.readModels();
    if (file.kind === "unparsable") {
      return refuse("models.json is not valid JSON — fix it externally, then try again.");
    }
    let builtin: BuiltinModel[];
    try {
      builtin = await loadBuiltinCodex(this.runtimeSetup());
    } catch (e) {
      return refuse(`Could not read pi's built-in models: ${messageOf(e)}`);
    }
    if (seq !== this.selectSeq) return;
    if (!this.ports.isEnabled()) return refuse(OFF_MESSAGE);
    const { candidates, excluded } = listCodexCandidates(upstream, this.ports.excludePatterns());
    const provider = file.kind === "ok" ? file.providers[CODEX_TARGET.providerId] : undefined;
    this.ports.post({
      kind: "models_dev_models",
      upstreamId,
      providerId: CODEX_TARGET.providerId,
      rows: classifyCandidates(candidates, provider, builtin).map((row) => ({
        id: row.candidate.id,
        name: row.candidate.name,
        contextWindow: row.candidate.contextWindow,
        ...(row.currentContextWindow === undefined
          ? {}
          : { currentContextWindow: row.currentContextWindow }),
        state: row.state,
        checked: row.checked,
      })),
      excluded,
    });
  }

  /**
   * `models_dev_models_select`: prepare the write of the chosen ids and ask for confirmation. The
   * candidates are built again here, so an id that the page names must be one of them.
   */
  async selectModels(upstreamId: string, modelIds: readonly string[]): Promise<void> {
    const seq = ++this.selectSeq;
    this.pending = undefined;
    if (!this.guardEnabled()) {
      this.fail(OFF_MESSAGE);
      return;
    }
    if (upstreamId !== CODEX_TARGET.upstreamId) {
      this.fail(`Models of "${upstreamId}" cannot be added to a provider. Nothing was changed.`);
      return;
    }
    if (this.ports.isBusy()) {
      this.fail("Cannot change providers while streaming — wait for the response to finish.");
      return;
    }
    let snapshot;
    try {
      snapshot = await this.source.load();
    } catch (e) {
      this.fail(messageOf(e));
      return;
    }
    if (seq !== this.selectSeq) return;
    if (!this.ports.isEnabled()) {
      this.fail(OFF_MESSAGE);
      return;
    }
    const upstream = snapshot.catalog[upstreamId];
    if (!upstream) {
      this.fail(`"${upstreamId}" is no longer in the models.dev catalog. Nothing was changed.`);
      return;
    }
    const { candidates } = listCodexCandidates(upstream, this.ports.excludePatterns());
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const wanted = [...new Set(modelIds)];
    const unknown = wanted.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      this.fail(
        `${unknown.length} chosen model(s) are not among the candidates (${unknown.join(", ")}). Nothing was changed.`,
      );
      return;
    }
    if (wanted.length === 0) {
      this.fail("No model was chosen. Nothing was changed.");
      return;
    }
    const chosen: CodexCandidate[] = wanted.map((id) => byId.get(id)!);

    const file = this.ports.readModels();
    if (file.kind === "unparsable") {
      this.fail("models.json is not valid JSON — fix it externally, then try again.");
      return;
    }
    let builtin: BuiltinModel[];
    try {
      builtin = await loadBuiltinCodex(this.runtimeSetup());
    } catch (e) {
      this.fail(`Could not read pi's built-in models: ${messageOf(e)}`);
      return;
    }
    const providers = file.kind === "ok" ? file.providers : {};
    const written = planCodexWrite(providers[CODEX_TARGET.providerId], chosen, builtin);
    if (written.identical) {
      this.ports.post({
        kind: "models_dev_result",
        ok: true,
        providerId: CODEX_TARGET.providerId,
        message: `${CODEX_TARGET.providerId} already has these models. Nothing was written.`,
      });
      return;
    }
    const expected = written.rows.map((r) => ({ id: r.id, contextWindow: r.contextAfter }));
    const invalid = await checkCodexWrite(written.next, expected, builtin, this.runtimeSetup());
    if (seq !== this.selectSeq) return;
    if (invalid) {
      this.fail(
        `pi would not resolve ${CODEX_TARGET.providerId} as the built-in Codex, so nothing was written:\n${invalid}`,
      );
      return;
    }

    const token = crypto.randomUUID();
    this.pending = {
      kind: "models",
      token,
      providerId: CODEX_TARGET.providerId,
      entry: written.next,
      expected,
      builtin,
      doneMessage: `Wrote ${written.rows.length} model(s) to ${CODEX_TARGET.providerId}.`,
      fileText: file.kind === "ok" ? file.text : undefined,
      keyHint: undefined,
    };
    this.ports.post({
      kind: "models_dev_preview",
      token,
      plan: {
        mode: "models",
        providerId: CODEX_TARGET.providerId,
        origins: [...new Set(builtin.map((m) => originOf(m.baseUrl)))]
          .filter((o): o is string => o !== undefined)
          .sort(),
        rows: written.rows,
        warnings: [],
      },
    });
  }

  /** `models_dev_confirm`: write what the preview showed, or drop it. */
  async confirm(token: string, accept: boolean): Promise<void> {
    const pending = this.pending;
    if (pending?.token !== token) {
      if (accept) this.fail("That confirmation is no longer current. Start the import again.");
      return;
    }
    this.pending = undefined;
    if (!accept) return;
    if (!this.guardEnabled()) {
      this.fail(OFF_MESSAGE);
      return;
    }
    if (this.ports.isBusy()) {
      this.fail(
        "Cannot change providers while streaming — wait for the response to finish. Nothing was written.",
      );
      return;
    }
    const file = this.ports.readModels();
    if (file.kind === "unparsable") {
      this.fail(
        "models.json is not valid JSON — fix it externally, then try again. Nothing was written.",
      );
      return;
    }
    const text = file.kind === "ok" ? file.text : undefined;
    if (text !== pending.fileText) {
      this.fail(
        "models.json changed after the preview. Nothing was written; start the import again.",
      );
      return;
    }
    const invalid =
      pending.kind === "models"
        ? await checkCodexWrite(
            pending.entry,
            pending.expected,
            pending.builtin,
            this.runtimeSetup(),
          )
        : await validateEntry(pending.providerId, pending.entry, this.ports.tmpRoot);
    if (invalid) {
      this.fail(`pi would reject ${pending.providerId}, so nothing was written:\n${invalid}`);
      return;
    }
    // The await above let anything else run; the write must still see the file the preview saw.
    const again = this.ports.readModels();
    if (
      (again.kind === "ok" ? again.text : undefined) !== pending.fileText ||
      again.kind === "unparsable"
    ) {
      this.fail(
        "models.json changed while it was being checked. Nothing was written; start the import again.",
      );
      return;
    }
    if (again.kind === "ok" && again.hadJsonExtras) this.ports.warnJsonExtras();
    const providers = again.kind === "ok" ? again.providers : {};
    providers[pending.providerId] = pending.entry as unknown as JsonRecord;
    try {
      this.ports.writeModels(providers);
    } catch (e) {
      this.fail(`Failed to write models.json: ${messageOf(e)}`);
      return;
    }
    this.ports.afterWrite(pending.providerId);
    this.ports.post({
      kind: "models_dev_result",
      ok: true,
      providerId: pending.providerId,
      message: pending.doneMessage,
      keyHint: pending.keyHint,
    });
  }

  /** `models_dev_release`: the import view closed. */
  release(): void {
    this.selectSeq++;
    this.pending = undefined;
    this.source.release();
  }

  private runtimeSetup(): RuntimeSetup {
    return { storePath: this.ports.modelsStorePath(), tmpRoot: this.ports.tmpRoot };
  }

  /** The setting, checked when a message arrives; off drops a waiting confirmation. */
  private guardEnabled(): boolean {
    if (this.ports.isEnabled()) return true;
    this.pending = undefined;
    this.selectSeq++;
    this.source.release();
    return false;
  }

  private fail(message: string): void {
    this.ports.post({ kind: "models_dev_result", ok: false, message });
  }
}

/** The entry to write: the converted one plus the existing `apiKey`, if there is one (D2). */
function withCarriedApiKey(
  entry: ModelsJsonProviderEntry,
  existing: JsonRecord | undefined,
): ModelsJsonProviderEntry & { apiKey?: string } {
  const apiKey = existing?.["apiKey"];
  if (typeof apiKey !== "string" || apiKey.length === 0) return entry;
  return { name: entry.name, baseUrl: entry.baseUrl, api: entry.api, apiKey, models: entry.models };
}

function describeSkipped(skipped: {
  unsuitable: number;
  deprecated: number;
  noUsableApi: number;
  malformed: number;
  duplicate: number;
}): string {
  const parts: string[] = [];
  if (skipped.unsuitable > 0) parts.push(`${skipped.unsuitable} not chat or without tool calls`);
  if (skipped.deprecated > 0) parts.push(`${skipped.deprecated} deprecated`);
  if (skipped.noUsableApi > 0) parts.push(`${skipped.noUsableApi} without a usable endpoint`);
  if (skipped.malformed + skipped.duplicate > 0) {
    parts.push(`${skipped.malformed + skipped.duplicate} unreadable`);
  }
  return parts.length > 0 ? parts.join(", ") : "no models";
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
