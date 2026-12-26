// model-picker.ts — the inline model picker and the model catalog snapshot.
//
// Moved out of auth-model-controller.ts so the web host can run it without vscode. The VS Code
// controller keeps the auth panel and the settings QuickPicks and delegates the picker here; it
// hears about a picker update through onUpdateShown so its own QuickPicks can follow.

import type { AgentSession, ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Api, ClassifierApi, Model } from "@earendil-works/pi-ai";
import type { PostTarget } from "../chat-host.ts";
import type {
  ModelCatalogStatus,
  ModelEntry,
  SurfaceId,
  ViewBoundMsg,
} from "../webview/protocol.ts";
import { platform } from "./platform.ts";

export interface ModelSelectionContext {
  origin: SurfaceId;
  sessionId: string;
  session: AgentSession;
}

/** Slot-release bound only; the fetch itself is never aborted (pi owns it). */
const MODEL_REFRESH_RELEASE_MS = 15_000;
export const OFFLINE_ENV = "PI_OFFLINE";

export type ModelCatalogIntent = "open" | "update";

/** What the picker needs from its host; `AuthModelHost` is a superset. */
export interface ModelPickerHost {
  postEvent(target: PostTarget, event: ViewBoundMsg): void;
  readonly modelRuntime: ModelRuntime | undefined;
  readonly modelRegistry: ModelRegistry | undefined;
  ensureSession(): Promise<void>;
  saveSettingsForSession(session: AgentSession): void;
  pushModelState(sessionId: string): void;
  modelSelectionContext(origin?: SurfaceId): ModelSelectionContext | undefined;
}

export class ModelPicker {
  private availableModels: any[] = [];
  private readonly modelPickers = new Map<
    SurfaceId,
    ModelSelectionContext & { requestId: string; models: ModelEntry[] }
  >();
  private lastKnownModels: ModelEntry[] = [];
  /**
   * Keys (`provider\0id`) of the virtual models the latest services rebuild removed. The next
   * `reconcileModelEntries` drops their rows from `lastKnownModels` unless the models are
   * available again, and then clears the set.
   */
  private droppedVirtualKeys = new Set<string>();
  private modelRequestSeq = 0;
  /** Bumped per remote-catalog attempt; only the current generation may publish. */
  private modelRefreshGen = 0;
  private remoteCatalogRefresh: Promise<ModelCatalogStatus> | undefined;
  private readonly updateListeners = new Set<(status: ModelCatalogStatus) => void>();

  constructor(private readonly host: ModelPickerHost) {}

  /** Called with the status an update (`sendModelList(origin, "update")`) showed. */
  onUpdateShown(listener: (status: ModelCatalogStatus) => void): void {
    this.updateListeners.add(listener);
  }

  /** Show the cached snapshot first. An update only touches an already-open picker. */
  async sendModelList(
    origin?: SurfaceId,
    intent: ModelCatalogIntent = "open",
    query?: string,
  ): Promise<void> {
    if (intent === "update") {
      const status = await this.publishOpenModelPickers("unverified", true);
      for (const listener of this.updateListeners) listener(status);
      return;
    }

    const context = this.host.modelSelectionContext(origin);
    if (!context || !this.host.modelRegistry) {
      return;
    }

    try {
      const models = await this.host.modelRegistry.getAvailable();
      if (!this.isCurrentModelContext(context)) {
        return;
      }

      const entries = this.reconcileModelEntries(models);
      const requestId = String(++this.modelRequestSeq);
      this.modelPickers.set(context.origin, { ...context, requestId, models: entries });
      const status: ModelCatalogStatus =
        process.env[OFFLINE_ENV] !== undefined
          ? "offline"
          : this.host.modelRuntime
            ? "checking"
            : "unverified";
      this.host.postEvent(
        { to: "surface", surfaceId: context.origin },
        {
          kind: "model_catalog",
          models: entries,
          activeId: context.session.model?.id,
          requestId,
          open: true,
          status,
          ...(query ? { query } : {}),
        },
      );
      void this.refreshRemoteCatalog();
    } catch (e) {
      platform().ui.notify(
        "error",
        `Failed to list models: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /** A detached face can no longer receive an update or answer its picker. */
  dropModelSurface(origin: SurfaceId): void {
    this.modelPickers.delete(origin);
  }

  /** Closing/selection must invalidate only the matching request from its own face. */
  closeModelPicker(origin: SurfaceId, requestId: string): void {
    if (this.modelPickers.get(origin)?.requestId === requestId) {
      this.modelPickers.delete(origin);
    }
  }

  async applyModelSelection(
    modelId: string,
    provider: string,
    origin: SurfaceId,
    requestId: string,
  ): Promise<void> {
    const pending = this.modelPickers.get(origin);
    if (!pending || pending.requestId !== requestId || !this.isCurrentModelContext(pending)) {
      return;
    }

    const model = this.selectableModel(provider, modelId);
    if (!model) {
      platform().ui.notify(
        "error",
        `Failed to select model: "${provider} / ${modelId}" is unavailable (not saved).`,
      );
      return;
    }

    this.modelPickers.delete(origin);
    await pending.session.setModel(model);
    this.host.saveSettingsForSession(pending.session);
    this.host.pushModelState(pending.sessionId);
  }

  private isCurrentModelContext(context: ModelSelectionContext): boolean {
    const current = this.host.modelSelectionContext(context.origin);
    return current?.sessionId === context.sessionId && current.session === context.session;
  }

  private toModelEntries(models: readonly any[]): ModelEntry[] {
    return models.map((m) => ({
      id: m.id,
      provider: m.provider,
      name: m.name,
      label: m.label,
      contextWindow: m.contextWindow,
      reasoning: m.reasoning,
    }));
  }

  /**
   * A services rebuild removes every virtual model and the extensions still loaded register
   * theirs again. Call this with the removed models: the next picker update drops the rows of
   * the ones that are not registered again (an extension that was turned off) instead of
   * keeping them as "unavailable now" until the window reloads. Rows of models that lost their
   * credentials are not affected. The models of a provider removed with `unregisterProvider` (the
   * built-in `llama.cpp` excluded by a reload) are passed the same way.
   */
  forgetVirtualModels(removed: readonly { provider: string; id: string }[]): void {
    for (const m of removed) this.droppedVirtualKeys.add(`${m.provider}\0${m.id}`);
  }

  /** Keep old rows visible but non-selectable when current credentials drop them. */
  reconcileModelEntries(available: readonly any[]): ModelEntry[] {
    const fresh = this.toModelEntries(available);
    const freshKeys = new Set(fresh.map((m) => `${m.provider}\0${m.id}`));
    const dropped = this.droppedVirtualKeys;
    this.droppedVirtualKeys = new Set();
    const missing = this.lastKnownModels
      .filter(
        (m) => !freshKeys.has(`${m.provider}\0${m.id}`) && !dropped.has(`${m.provider}\0${m.id}`),
      )
      .map((m) => ({ ...m, unavailable: true }));
    this.lastKnownModels = [...fresh, ...missing];
    return this.lastKnownModels;
  }

  async publishOpenModelPickers(
    status: ModelCatalogStatus,
    updateRows: boolean,
  ): Promise<ModelCatalogStatus> {
    if (this.modelPickers.size === 0 || !this.host.modelRegistry) {
      return status;
    }
    let entries: ModelEntry[] | undefined;
    let shownStatus = status;
    if (updateRows) {
      try {
        entries = this.reconcileModelEntries(await this.host.modelRegistry.getAvailable());
      } catch {
        console.warn("[model-catalog] snapshot read failed; retaining displayed rows");
        shownStatus = "error";
      }
    }
    for (const [origin, pending] of this.modelPickers) {
      if (!this.isCurrentModelContext(pending)) {
        this.modelPickers.delete(origin);
        continue;
      }
      if (entries) {
        pending.models = entries;
      }
      this.host.postEvent(
        { to: "surface", surfaceId: origin },
        {
          kind: "model_catalog",
          models: pending.models,
          activeId: pending.session.model?.id,
          requestId: pending.requestId,
          open: false,
          status: shownStatus,
        },
      );
    }
    return shownStatus;
  }

  /** Pi's provider cache enforces its own freshness interval; no forced fetch. */
  refreshRemoteCatalog(): Promise<ModelCatalogStatus> {
    if (this.remoteCatalogRefresh) {
      return this.remoteCatalogRefresh;
    }
    const runtime = this.host.modelRuntime;
    if (!runtime || process.env[OFFLINE_ENV] !== undefined) {
      return Promise.resolve(process.env[OFFLINE_ENV] !== undefined ? "offline" : "unverified");
    }

    const gen = ++this.modelRefreshGen;
    const refresh = this.runRemoteCatalogRefresh(runtime, gen);
    this.remoteCatalogRefresh = refresh;
    // Release the slot on settle or after MODEL_REFRESH_RELEASE_MS, whichever is
    // first. A hung fetch keeps running and may still publish if its generation
    // is still current; releasing unblocks future refresh attempts.
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    const releaseSlot = () => {
      clearTimeout(releaseTimer);
      if (this.remoteCatalogRefresh === refresh) {
        this.remoteCatalogRefresh = undefined;
      }
    };
    releaseTimer = setTimeout(releaseSlot, MODEL_REFRESH_RELEASE_MS);
    void refresh.then(releaseSlot, releaseSlot);
    return refresh;
  }

  private async runRemoteCatalogRefresh(
    runtime: ModelRuntime,
    gen: number,
  ): Promise<ModelCatalogStatus> {
    try {
      const before = JSON.stringify(
        this.toModelEntries(this.host.modelRegistry?.getAvailable() ?? []),
      );
      const result = await runtime.refresh({ allowNetwork: true });
      if (this.modelRefreshGen !== gen || this.host.modelRuntime !== runtime) {
        // Superseded by a newer attempt (or a runtime swap): never publish.
        return "cancelled";
      }
      if (result.aborted || result.errors.size > 0) {
        console.warn("[model-catalog] remote refresh incomplete; keeping displayed models");
        const status = result.aborted ? "cancelled" : "error";
        await this.publishOpenModelPickers(status, false);
        return status;
      }
      const after = JSON.stringify(
        this.toModelEntries(this.host.modelRegistry?.getAvailable() ?? []),
      );
      const status: ModelCatalogStatus =
        before !== after
          ? "snapshot-changed"
          : this.host.modelRegistry?.getAvailable().length === 0
            ? "auth-unverified"
            : "unverified";
      return this.publishOpenModelPickers(status, before !== after);
    } catch (error) {
      console.warn("[model-catalog] remote refresh failed; keeping displayed models:", error);
      if (this.modelRefreshGen === gen) {
        await this.publishOpenModelPickers("error", false);
      }
      return "error";
    }
  }

  /** Read the local availability snapshot on every tab restore; no network wait. */
  async ensureAvailableModels(): Promise<any[]> {
    try {
      this.availableModels = (await this.host.modelRegistry?.getAvailable()) ?? [];
    } catch {
      this.availableModels = [];
    }
    return this.availableModels;
  }

  /** Find a model in `availableModels` by provider + id (no lazy fetch). */
  findAvailableModel(provider: string, id: string): any | undefined {
    return this.availableModels.find((m: any) => m.id === id && m.provider === provider);
  }

  /**
   * Settings panel model list (default thinking level per model): the models available with the
   * current credentials, as `Model` objects. Unlike the picker it does not reconcile into
   * `lastKnownModels`, so it neither adds nor drops the picker's credential-lost rows.
   */
  async getSettingsModels(): Promise<readonly Model<Api>[]> {
    await this.host.ensureSession();
    return this.host.modelRegistry?.getAvailable() ?? [];
  }

  /** Settings panel list of the decision models (classifiers) available with the current credentials. */
  async getSettingsClassifiers(): Promise<
    readonly { provider: string; id: string; api: ClassifierApi }[]
  > {
    await this.host.ensureSession();
    return (await this.host.modelRegistry?.getAvailableOfType("classifier")) ?? [];
  }

  /** Settings panel re-check of a model before a write: the picker's availability rule. */
  findSettingsModel(provider: string, id: string): Model<Api> | undefined {
    return this.selectableModel(provider, id);
  }

  /** A cached row is not authority to select a model after credentials change. */
  selectableModel(provider: string, id: string): any | undefined {
    try {
      const registry = this.host.modelRegistry;
      if (!registry?.getAvailable().some((m) => m.provider === provider && m.id === id)) {
        return undefined;
      }
      return registry.find(provider, id);
    } catch {
      return undefined;
    }
  }
}
