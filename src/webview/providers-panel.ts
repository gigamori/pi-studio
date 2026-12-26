/**
 * Providers panel (`/providers` overlay) — sibling of `tools-panel.ts`.
 *
 * Lists provider entries built from `providers_list`: models.json-backed rows
 * are editable (`baseUrl` / `api` / `apiKey` / model ids), built-in / extension
 * rows and `oauth: "radius"` rows are read-only (design Q2/Q3). No rename
 * concept for model ids — editing an id is a delete+add on save (design D4 /
 * review F3), so the editor is a flat list of id strings.
 *
 * `providers_list.open` gates visibility (review F1): only an explicit open
 * request pops the panel open; a background refresh after a save updates
 * content only while already visible, mirroring AuthPanel's `open` handling.
 *
 * `render()` fully rebuilds the DOM on every change (same pattern as the
 * sibling panels) but wraps that rebuild with scroll/focus preservation
 * (design §6, review P2/V3) — every focusable control carries a stable
 * `data-field-key` (a per-row uid for model rows, not index or value, so
 * editing a model id or deleting a row does not strand the restore target).
 */

import { API_KEY_SENTINEL, API_KEY_SENTINEL_CHAR, MODELS_DEV_IMPORT_PREFIX } from "./protocol.ts";
import type {
  HostBoundMsg,
  ModelsDevKeyHint,
  ModelsDevModelRow,
  ModelsDevModelsPlanInfo,
  ModelsDevPlanInfo,
  ModelsDevUpstreamInfo,
  ProviderChange,
  ProviderDraft,
  ProviderEntryInfo,
  ProviderTypedModelInfo,
  ViewBoundMsg,
} from "./protocol.ts";
import type { KnownApi } from "@earendil-works/pi-ai";

/**
 * The api ids pi ships request builders for. Offered as a picker because
 * `api` is mandatory for a provider that declares models
 * (`core/provider-composer.ts` modelFromJson) and there is no way to guess the
 * right value from a base URL — leaving it as free text made the panel's main
 * use case (a local endpoint) fail with a composition error.
 *
 * `Api` is `KnownApi | (string & {})`, so an extension may register its own;
 * the picker keeps a custom-entry escape hatch for that. No runtime list of
 * KnownApi exists upstream (type-only union), so this is a hand-kept mirror —
 * the guard below fails the build if a member is renamed or added.
 */
const KNOWN_APIS = [
  "openai-completions",
  "openai-responses",
  "azure-openai-responses",
  "openai-codex-responses",
  "anthropic-messages",
  "google-generative-ai",
  "google-vertex",
  "google-interactions",
  "bedrock-converse-stream",
  "mistral-conversations",
  "pi-messages",
] as const satisfies readonly KnownApi[];

/** Fails to compile if `KnownApi` gains a member that KNOWN_APIS is missing. */
const _apiListIsComplete: Exclude<KnownApi, (typeof KNOWN_APIS)[number]> extends never
  ? true
  : never = true;
void _apiListIsComplete;

/** What a local/self-hosted endpoint (llama.cpp, Ollama, vLLM, LM Studio) needs. */
const DEFAULT_API: KnownApi = "openai-completions";

const CUSTOM_API_OPTION = "__custom__";

/** pi's documented workaround for a server that ignores auth entirely (`docs/models.md:37`). */
const KEYLESS_PLACEHOLDER = "none";

interface WorkingModelRow {
  /** Stable across renders — assigned once when the row is created. Never the array index or the id value (review V3). */
  uid: number;
  id: string;
}

interface WorkingProvider {
  baseUrl: string;
  api: string;
  /** True while the api picker is in free-text mode (an extension-registered api). */
  apiCustom: boolean;
  models: WorkingModelRow[];

  // API Key sentinel state machine (design §5.3, v2.1).
  apiKeyInput: string;
  apiKeyTouched: boolean;
  /** What `apiKeyInput === API_KEY_SENTINEL` (pristine, untouched) actually represents, for the caption. */
  apiKeyKind?: "literal" | "command" | "env" | "keyless";
  /** The (value, touched) this row started at — what ↺ restores to. New rows: ("", true) so ↺ cannot regress to "unchanged" and silently drop the default keyless placeholder (review X2). */
  apiKeyPristineValue: string;
  apiKeyPristineTouched: boolean;
}

/**
 * The models.dev import view (experimental). `closed` = nothing shown except, possibly, the last
 * result. `loading`/`preparing` wait for the host; `list` is the upstream list; `preview` is the
 * in-panel confirmation (a native modal could not be observed from CDP).
 */
interface ModelsDevState {
  phase: "closed" | "loading" | "list" | "models" | "preparing" | "preview";
  upstreams: ModelsDevUpstreamInfo[];
  skippedUpstreams: number;
  /** Why the list could not be loaded. */
  error?: string;
  filter: string;
  preview?: { token: string; plan: ModelsDevPlanInfo };
  /** The picker of a models addition (phase `models`). */
  models?: ModelsPickerState;
  result?: { ok: boolean; message: string; keyHint?: ModelsDevKeyHint };
  /** A message was sent that the host answers by holding something; `models_dev_release` frees it. */
  hostHolds: boolean;
}

/** The candidates of a models addition and what the user has chosen among them. */
interface ModelsPickerState {
  upstreamId: string;
  /** The models.json provider the models are added to. */
  providerId: string;
  rows: ModelsDevModelRow[];
  excluded: string[];
  chosen: Set<string>;
}

const MODELS_STATE_LABEL: Record<ModelsDevModelRow["state"], string> = {
  new: "new model",
  builtin: "built-in",
  existing: "has an entry in models.json",
  unchanged: "already up to date",
};

function closedModelsDev(): ModelsDevState {
  return { phase: "closed", upstreams: [], skippedUpstreams: 0, filter: "", hostHolds: false };
}

interface ProvidersPanelState {
  providers: ProviderEntryInfo[];
  modelsDevEnabled: boolean;
  modelsDev: ModelsDevState;
  configPath: string;
  error?: string;
  unparsable: boolean;
  working: Map<string, WorkingProvider>;
  /** Ids added locally this session, not yet confirmed present in `providers`. */
  added: Set<string>;
  /** Ids queued for deletion on Apply. */
  deleted: Set<string>;
  expanded: Set<string>;
  confirmingDelete: Set<string>;
  addingNew: boolean;
  newIdDraft: string;
  /** Inline validation message for the add form (review I3). */
  addError?: string;
}

export interface ProvidersPanelDeps {
  postMsg(msg: HostBoundMsg): void;
}

function originLabel(origin: ProviderEntryInfo["origin"]): string {
  if (origin === "builtin") return "Built-in";
  if (origin === "extension") return "Extension";
  return "Config";
}

function readOnlyReason(entry: ProviderEntryInfo): string | undefined {
  if (entry.origin !== "models_json") return "Defined outside models.json — not editable here.";
  if (!entry.editable)
    return "Uses Radius OAuth — edit models.json directly to change this provider.";
  return undefined;
}

/** Restore point for scroll/focus around a full DOM rebuild (design §6). */
interface PreservedUiState {
  scrollTop: number;
  fieldKey: string | undefined;
  selectionStart: number | null;
  selectionEnd: number | null;
}

const INVALID_API_KEY = Symbol("invalid-api-key");

/** The v2.1 §5.3 state machine, evaluated in priority order (review X1). */
function apiKeyDraft(w: WorkingProvider): string | undefined | typeof INVALID_API_KEY {
  // Priority 1: exact sentinel match is "unchanged" regardless of touched —
  // an undo (Ctrl+Z) can restore this value while leaving touched=true set.
  if (w.apiKeyInput === API_KEY_SENTINEL) return undefined;
  // Priority 2: any OTHER occurrence of the sentinel char is contamination
  // (selection was cleared mid-sentinel and something was typed after it).
  if (w.apiKeyInput.includes(API_KEY_SENTINEL_CHAR)) return INVALID_API_KEY;
  if (w.apiKeyInput === "") return w.apiKeyTouched ? KEYLESS_PLACEHOLDER : undefined;
  return w.apiKeyInput;
}

export class ProvidersPanel {
  readonly el: HTMLDivElement;
  private state: ProvidersPanelState | null = null;
  private nextModelUid = 1;
  /** `hasPendingEdits()` as of the last render; rows read it to disable their Update button. */
  private editsPending = false;
  /** Set by an action (Add confirm, open-with-focus) to steer focus after the next render, overriding generic restore. */
  private pendingFocusKey: string | undefined;

  constructor(private readonly deps: ProvidersPanelDeps) {
    this.el = document.createElement("div");
    this.el.id = "sdk-providers-overlay";
    this.el.className = "pi-auth-overlay";
    this.el.style.display = "none";
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.close();
    });
  }

  private get visible(): boolean {
    return this.el.style.display !== "none";
  }

  /** Handle `providers_list`. Never pops itself open unless `open` is true (review F1). */
  receive(
    providers: ProviderEntryInfo[],
    configPath: string,
    error: string | undefined,
    focus: string | undefined,
    open: boolean,
    unparsable = false,
    modelsDevEnabled = false,
    rebuild = false,
  ): void {
    if (!open && !this.visible) return;

    if (!this.state) {
      this.state = {
        providers,
        modelsDevEnabled,
        modelsDev: closedModelsDev(),
        configPath,
        error,
        unparsable,
        working: new Map(),
        added: new Set(),
        deleted: new Set(),
        expanded: new Set(),
        confirmingDelete: new Set(),
        addingNew: false,
        newIdDraft: "",
      };
    } else {
      this.state.providers = providers;
      this.state.configPath = configPath;
      this.state.error = error;
      this.state.unparsable = unparsable;
      this.state.modelsDevEnabled = modelsDevEnabled;
      // The setting was turned off while the import view was open: the host has dropped what it
      // held, so the view goes away with it.
      if (!modelsDevEnabled) this.state.modelsDev = closedModelsDev();
      // After an import or update the host wrote the file: every row's working state (edits, adds,
      // deletes) is rebuilt from the list, so nothing stale is left to look like an unsaved change
      // (D8). Only that one push carries `rebuild`; Refresh and the background push do not.
      if (rebuild) {
        this.state.working.clear();
        this.state.added.clear();
        this.state.deleted.clear();
        this.state.confirmingDelete.clear();
        this.state.addingNew = false;
        this.state.newIdDraft = "";
        this.state.addError = undefined;
      }
      // An added id that the host now reports has landed — drop the local
      // marker. A re-added id still queued behind a pending delete has NOT
      // landed (the server entry is the old one), so keep it (review I1).
      for (const id of this.state.added) {
        if (providers.some((p) => p.id === id) && !this.state.deleted.has(id))
          this.state.added.delete(id);
      }
      for (const id of this.state.deleted)
        if (!providers.some((p) => p.id === id)) this.state.deleted.delete(id);
    }
    this.syncWorking();
    if (open && focus) {
      this.state.expanded.add(focus);
      this.pendingFocusKey = `${focus}:baseUrl`;
    }
    this.render();
    if (open) this.el.style.display = "flex";
  }

  close(): void {
    this.el.style.display = "none";
    this.releaseModelsDev();
    if (this.state) {
      this.state.working.clear();
      this.state.added.clear();
      this.state.deleted.clear();
      this.state.expanded.clear();
      this.state.confirmingDelete.clear();
      this.state.addingNew = false;
      this.state.newIdDraft = "";
      this.state.addError = undefined;
    }
  }

  // ── models.dev import (experimental) ──────────────────────────────────────────────────────────

  /**
   * Unsaved work an import or update must not run over: row edits, an API Key field that is
   * wrong, an Add in progress (D8). Any of them keeps the import from starting; Apply or Cancel
   * first.
   */
  private hasPendingEdits(): boolean {
    if (!this.state) return false;
    const { changes, hasApiKeyError } = this.pendingChanges();
    return changes.length > 0 || hasApiKeyError || this.state.addingNew;
  }

  /** The host is working or a confirmation is open: rows and Apply take no input meanwhile. */
  private modelsDevBlocksEditing(): boolean {
    const phase = this.state?.modelsDev.phase;
    return phase === "loading" || phase === "preparing" || phase === "preview";
  }

  /** A row the import owns, shown as such only while the import is on (off = an ordinary row). */
  private isManagedRow(entry: ProviderEntryInfo): boolean {
    return (
      entry.managed === true && entry.origin === "models_json" && !!this.state?.modelsDevEnabled
    );
  }

  /**
   * Marks a button as one that an unsaved change turns off (D8): it is disabled by `refreshPending`
   * as well as at render. `alwaysOff` is a reason of its own (nothing to import, the view is busy).
   */
  private gateOnPending(button: HTMLButtonElement, alwaysOff: boolean): void {
    button.dataset["pendingGated"] = "1";
    if (alwaysOff) button.dataset["alwaysOff"] = "1";
    button.disabled = alwaysOff || this.editsPending;
    button.title = this.editsPending ? PENDING_GATE_TITLE : "";
  }

  /**
   * Brings the pending label and the gated buttons in line with the working state without a
   * rebuild. The field inputs do not re-render the panel (a rebuild per keystroke would cost
   * the caret), so without this the import buttons would stay enabled after an edit.
   */
  private refreshPending(): void {
    if (!this.state) return;
    this.editsPending = this.hasPendingEdits();
    const { changes, hasApiKeyError } = this.pendingChanges();
    const label = this.el.querySelector(".pi-providers-pending");
    if (label) label.textContent = pendingLabelText(changes.length, hasApiKeyError);
    for (const b of this.el.querySelectorAll<HTMLButtonElement>("button[data-pending-gated]")) {
      b.disabled = b.dataset["alwaysOff"] === "1" || this.editsPending;
      b.title = this.editsPending ? PENDING_GATE_TITLE : "";
    }
  }

  private startModelsDevList(): void {
    const s = this.state;
    if (!s || !s.modelsDevEnabled || s.unparsable || this.hasPendingEdits()) return;
    s.modelsDev = { ...closedModelsDev(), phase: "loading", hostHolds: true };
    this.deps.postMsg({ kind: "models_dev_open" });
    this.render();
  }

  private selectModelsDevUpstream(upstreamId: string): void {
    const s = this.state;
    if (!s || !s.modelsDevEnabled || s.unparsable || this.hasPendingEdits()) return;
    s.modelsDev.phase = "preparing";
    s.modelsDev.result = undefined;
    s.modelsDev.hostHolds = true;
    this.deps.postMsg({ kind: "models_dev_select", upstreamId });
    this.render();
  }

  /** Asks the host for the candidates of a models addition (the `openai` row's second button). */
  private startModelsDevModels(upstreamId: string): void {
    const s = this.state;
    if (!s || !s.modelsDevEnabled || s.unparsable || this.hasPendingEdits()) return;
    s.modelsDev.phase = "preparing";
    s.modelsDev.result = undefined;
    s.modelsDev.hostHolds = true;
    this.deps.postMsg({ kind: "models_dev_models_open", upstreamId });
    this.render();
  }

  /** Sends the chosen ids (only ids) and waits for the confirmation. */
  private submitModelsDevModels(): void {
    const s = this.state;
    const picker = s?.modelsDev.models;
    if (!s || !picker || picker.chosen.size === 0 || this.hasPendingEdits()) return;
    s.modelsDev.phase = "preparing";
    this.deps.postMsg({
      kind: "models_dev_models_select",
      upstreamId: picker.upstreamId,
      modelIds: picker.rows.filter((r) => picker.chosen.has(r.id)).map((r) => r.id),
    });
    this.render();
  }

  private answerModelsDevPreview(accept: boolean): void {
    const md = this.state?.modelsDev;
    if (!md?.preview) return;
    const { token } = md.preview;
    md.preview = undefined;
    md.phase = accept ? "preparing" : this.modelsDevListPhase(md);
    this.deps.postMsg({ kind: "models_dev_confirm", token, accept });
    this.render();
  }

  /** Where the view goes after a step: back to the list when there is one to show. */
  private modelsDevListPhase(md: ModelsDevState): ModelsDevState["phase"] {
    return md.upstreams.length > 0 || md.error ? "list" : "closed";
  }

  /** Handle `models_dev_models`: the candidates of a models addition, or why there are none. */
  receiveModelsDevModels(msg: Extract<ViewBoundMsg, { kind: "models_dev_models" }>): void {
    const md = this.state?.modelsDev;
    if (!md || md.phase !== "preparing") return;
    if (msg.error !== undefined || msg.rows === undefined) {
      md.result = { ok: false, message: msg.error ?? "The host sent no candidates." };
      md.phase = this.modelsDevListPhase(md);
    } else {
      md.models = {
        upstreamId: msg.upstreamId,
        providerId: msg.providerId,
        rows: msg.rows,
        excluded: msg.excluded ?? [],
        chosen: new Set(
          msg.rows.filter((r) => r.checked && r.state !== "unchanged").map((r) => r.id),
        ),
      };
      md.phase = "models";
    }
    this.render();
  }

  private closeModelsDevView(): void {
    this.releaseModelsDev();
    this.render();
  }

  /** Frees what the host holds (the catalog, a waiting confirmation) and drops the view. */
  private releaseModelsDev(): void {
    const s = this.state;
    if (!s) return;
    if (s.modelsDev.hostHolds) this.deps.postMsg({ kind: "models_dev_release" });
    s.modelsDev = closedModelsDev();
  }

  /** Handle `models_dev_catalog`. */
  receiveModelsDevCatalog(msg: Extract<ViewBoundMsg, { kind: "models_dev_catalog" }>): void {
    const md = this.state?.modelsDev;
    if (!md || md.phase !== "loading") return;
    md.phase = "list";
    md.error = msg.error;
    md.upstreams = msg.upstreams ?? [];
    md.skippedUpstreams = msg.skippedUpstreams ?? 0;
    this.render();
  }

  /** Handle `models_dev_preview`. */
  receiveModelsDevPreview(msg: Extract<ViewBoundMsg, { kind: "models_dev_preview" }>): void {
    const md = this.state?.modelsDev;
    if (!md || md.phase !== "preparing") return;
    md.preview = { token: msg.token, plan: msg.plan };
    md.phase = "preview";
    this.render();
  }

  /** Handle `models_dev_result`: the end of a select or a confirm. */
  receiveModelsDevResult(msg: Extract<ViewBoundMsg, { kind: "models_dev_result" }>): void {
    const md = this.state?.modelsDev;
    if (!md || !this.visible) return;
    md.result = { ok: msg.ok, message: msg.message, keyHint: msg.keyHint };
    md.preview = undefined;
    if (md.phase === "preparing" || md.phase === "preview") md.phase = this.modelsDevListPhase(md);
    if (msg.ok && msg.providerId?.startsWith(MODELS_DEV_IMPORT_PREFIX)) {
      const id = msg.providerId.slice(MODELS_DEV_IMPORT_PREFIX.length);
      for (const u of md.upstreams) if (u.id === id) u.imported = true;
    }
    this.render();
  }

  private syncWorking(): void {
    if (!this.state) return;
    for (const p of this.state.providers) {
      if (this.state.deleted.has(p.id) || this.state.working.has(p.id)) continue;
      const api = p.api ?? "";
      const apiKeyInitial = p.hasApiKey ? API_KEY_SENTINEL : "";
      this.state.working.set(p.id, {
        baseUrl: p.baseUrl ?? "",
        api,
        // An existing value outside the known set is an extension-registered
        // api — keep the free-text box open so editing cannot silently
        // rewrite it to a picker value.
        apiCustom: api !== "" && !(KNOWN_APIS as readonly string[]).includes(api),
        models: p.modelIds.map((id) => ({ uid: this.nextModelUid++, id })),
        apiKeyInput: apiKeyInitial,
        apiKeyTouched: false,
        apiKeyKind: p.apiKeyKind,
        apiKeyPristineValue: apiKeyInitial,
        apiKeyPristineTouched: false,
      });
    }
  }

  /** A locally-added provider that has no (surviving) server entry to describe it. */
  private freshEntry(id: string): ProviderEntryInfo {
    return {
      id,
      origin: "models_json",
      editable: true,
      hasApiKey: false,
      modelIds: this.state!.working.get(id)?.models.map((m) => m.id) ?? [],
      preservedFields: [],
    };
  }

  private displayEntries(): ProviderEntryInfo[] {
    if (!this.state) return [];
    const out: ProviderEntryInfo[] = [];
    for (const p of this.state.providers) {
      // Deleted and then re-added under the same id: show the FRESH entry, not
      // the server one. Apply sends delete+upsert, so the old entry (and its
      // preserved fields) is going away — presenting the old values here would
      // promise a merge that does not happen (review I1).
      if (this.state.added.has(p.id)) out.push(this.freshEntry(p.id));
      else if (!this.state.deleted.has(p.id)) out.push(p);
    }
    for (const id of this.state.added) {
      if (!this.state.providers.some((p) => p.id === id)) out.push(this.freshEntry(id));
    }
    return out;
  }

  private pendingChanges(): { changes: ProviderChange[]; hasApiKeyError: boolean } {
    if (!this.state) return { changes: [], hasApiKeyError: false };
    const out: ProviderChange[] = [];
    let hasApiKeyError = false;
    for (const id of this.state.deleted) out.push({ op: "delete", id });
    for (const entry of this.displayEntries()) {
      if (entry.origin !== "models_json" || !entry.editable) continue;
      const w = this.state.working.get(entry.id);
      if (!w) continue;
      const apiKey = apiKeyDraft(w);
      if (apiKey === INVALID_API_KEY) {
        hasApiKeyError = true;
        continue;
      }
      // A locally-added id always emits an upsert, including the re-add case
      // where a delete for the same id precedes it in the batch (review I1).
      const isNew = this.state.added.has(entry.id);
      const modelIds = w.models.map((m) => m.id).filter((x) => x.length > 0);
      const draft: ProviderDraft = {
        baseUrl: w.baseUrl || undefined,
        api: w.api || undefined,
        apiKey,
        modelIds,
      };
      const changed =
        isNew ||
        draft.baseUrl !== (entry.baseUrl ?? undefined) ||
        draft.api !== (entry.api ?? undefined) ||
        draft.apiKey !== undefined ||
        !arraysEqual(modelIds, entry.modelIds);
      if (changed) out.push({ op: "upsert", id: entry.id, draft });
    }
    return { changes: out, hasApiKeyError };
  }

  // ── scroll/focus preservation around a full rebuild (design §6) ──────────

  private capturePreservedState(): PreservedUiState {
    const scroller = this.el.querySelector<HTMLElement>(".pi-providers-list");
    const active = document.activeElement;
    const withinPanel = active instanceof HTMLElement && this.el.contains(active);
    const input = withinPanel && active instanceof HTMLInputElement ? active : null;
    return {
      scrollTop: scroller?.scrollTop ?? 0,
      fieldKey: withinPanel ? (active as HTMLElement).dataset.fieldKey : undefined,
      selectionStart: input?.selectionStart ?? null,
      selectionEnd: input?.selectionEnd ?? null,
    };
  }

  private restorePreservedState(preserved: PreservedUiState): void {
    const scroller = this.el.querySelector<HTMLElement>(".pi-providers-list");
    if (scroller) scroller.scrollTop = preserved.scrollTop;
    if (preserved.fieldKey)
      this.focusFieldKey(preserved.fieldKey, preserved.selectionStart, preserved.selectionEnd);
  }

  private focusFieldKey(
    key: string,
    selStart: number | null = null,
    selEnd: number | null = null,
  ): void {
    const el = this.el.querySelector<HTMLElement>(`[data-field-key="${cssEscape(key)}"]`);
    if (!el) return;
    el.focus();
    if (el instanceof HTMLInputElement && selStart !== null) {
      el.setSelectionRange(selStart, selEnd ?? selStart);
    }
  }

  private render(): void {
    if (!this.state) return;
    const preserved = this.capturePreservedState();
    this.renderInner();
    if (this.pendingFocusKey) {
      this.focusFieldKey(this.pendingFocusKey);
      this.pendingFocusKey = undefined;
    } else {
      this.restorePreservedState(preserved);
    }
  }

  private renderInner(): void {
    if (!this.state) return;
    const { configPath, error, unparsable } = this.state;

    this.editsPending = this.hasPendingEdits();
    const blocked = this.modelsDevBlocksEditing();
    this.el.innerHTML = "";
    const panel = document.createElement("div");
    panel.className = "pi-auth-panel";
    panel.style.cssText = "max-height:80vh;display:flex;flex-direction:column;";

    const header = document.createElement("div");
    header.className = "pi-auth-header";
    header.innerHTML =
      `<span class="pi-auth-title">Providers</span>` +
      `<button class="pi-providers-add pi-auth-btn" style="margin-left:auto;padding:2px 8px;">+ Add</button>` +
      `<button class="pi-providers-refresh pi-auth-btn" style="margin:0 8px;padding:2px 8px;">Refresh</button>` +
      `<button class="pi-auth-close">×</button>`;
    header.querySelector(".pi-auth-close")!.addEventListener("click", () => this.close());
    header.querySelector(".pi-providers-refresh")!.addEventListener("click", () => {
      this.deps.postMsg({ kind: "providers_open" });
    });
    header.querySelector(".pi-providers-add")!.addEventListener("click", () => {
      this.state!.addingNew = true;
      this.state!.newIdDraft = "";
      this.state!.addError = undefined;
      this.render();
    });
    panel.appendChild(header);

    if (this.state.modelsDevEnabled) {
      // Its own row, not the header: at the sidebar's default width the header has room for
      // Refresh and the close button but not for a button this wide.
      const toolbar = document.createElement("div");
      toolbar.className = "pi-providers-toolbar";
      toolbar.style.cssText =
        "display:flex;padding:6px 12px;border-bottom:1px solid var(--border,oklch(0.3 0 0));";
      const importBtn = document.createElement("button");
      importBtn.className = "pi-providers-import pi-auth-btn";
      importBtn.style.cssText = "padding:2px 8px;";
      importBtn.textContent = "Import from models.dev";
      this.gateOnPending(importBtn, unparsable || blocked);
      importBtn.addEventListener("click", () => this.startModelsDevList());
      toolbar.appendChild(importBtn);
      panel.appendChild(toolbar);
    }

    if (unparsable) {
      panel.appendChild(this.renderUnparsableBanner(error));
    } else if (error) {
      const warn = document.createElement("div");
      warn.style.cssText =
        "padding:8px 12px;background:var(--vscode-inputValidation-errorBackground,#5c1a1a);color:var(--vscode-inputValidation-errorForeground,#fff);font-size:12px;white-space:pre-wrap;border-bottom:1px solid var(--border,oklch(0.3 0 0));";
      warn.textContent = error;
      panel.appendChild(warn);
    }

    const pathInfo = document.createElement("div");
    pathInfo.style.cssText =
      "padding:6px 12px;font-size:11px;opacity:0.6;border-bottom:1px solid var(--border,oklch(0.3 0 0));";
    pathInfo.textContent = configPath || "~/.pi/agent/models.json";
    panel.appendChild(pathInfo);

    const modelsDevSection = this.renderModelsDevSection();
    if (modelsDevSection) panel.appendChild(modelsDevSection);

    if (this.state.addingNew) panel.appendChild(this.renderAddForm());

    const list = document.createElement("div");
    list.className = "pi-providers-list";
    list.style.cssText = "overflow-y:auto;flex:1;padding:4px 0;";
    // While the host works or a confirmation is open, rows and Apply take no input.
    if (blocked) list.setAttribute("inert", "");
    const entries = this.displayEntries();
    if (entries.length === 0 && !this.state.addingNew) {
      const empty = document.createElement("div");
      empty.style.cssText = "padding:16px 12px;opacity:0.5;font-size:13px;";
      empty.textContent = unparsable
        ? "Fix models.json to see its providers here."
        : "No providers found in models.json.";
      list.appendChild(empty);
    }
    for (const entry of entries) list.appendChild(this.renderRow(entry));
    panel.appendChild(list);

    const { changes, hasApiKeyError } = this.pendingChanges();
    const footer = document.createElement("div");
    footer.style.cssText =
      "display:flex;gap:8px;align-items:center;justify-content:flex-end;padding:10px 12px;border-top:1px solid var(--border,oklch(0.3 0 0));";
    const pendingLabel = document.createElement("span");
    pendingLabel.className = "pi-providers-pending";
    pendingLabel.style.cssText = "margin-right:auto;font-size:11px;opacity:0.7;";
    pendingLabel.textContent = pendingLabelText(changes.length, hasApiKeyError);
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "pi-auth-btn";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => this.close());
    const applyBtn = document.createElement("button");
    applyBtn.className = "pi-auth-btn pi-auth-btn--primary";
    applyBtn.textContent = "Apply";
    applyBtn.disabled = hasApiKeyError || blocked;
    applyBtn.addEventListener("click", () => {
      if (this.modelsDevBlocksEditing()) return;
      const { changes: toApply, hasApiKeyError: keyError } = this.pendingChanges();
      if (keyError) return;
      if (toApply.length === 0) {
        this.close();
        return;
      }
      this.deps.postMsg({ kind: "apply_provider_changes", changes: toApply });
      this.close();
    });
    footer.append(pendingLabel, cancelBtn, applyBtn);
    if (blocked) footer.setAttribute("inert", "");
    panel.appendChild(footer);

    this.el.appendChild(panel);
  }

  /** design §7: a parse-unable models.json gets a dedicated recovery banner instead of the generic error strip. */
  private renderUnparsableBanner(error: string | undefined): HTMLDivElement {
    const warn = document.createElement("div");
    warn.style.cssText =
      "display:flex;align-items:center;gap:10px;padding:8px 12px;background:var(--vscode-inputValidation-errorBackground,#5c1a1a);color:var(--vscode-inputValidation-errorForeground,#fff);font-size:12px;border-bottom:1px solid var(--border,oklch(0.3 0 0));";
    const msg = document.createElement("span");
    msg.style.flex = "1";
    msg.textContent =
      "Could not parse models.json — this panel can't edit it. Fix the file directly, then Refresh.";
    if (error) msg.title = error;
    const openBtn = document.createElement("button");
    openBtn.className = "pi-auth-btn pi-auth-btn--primary";
    openBtn.style.flexShrink = "0";
    openBtn.textContent = "Open models.json";
    openBtn.addEventListener("click", () => {
      this.deps.postMsg({ kind: "providers_open_config" });
    });
    warn.append(msg, openBtn);
    return warn;
  }

  /**
   * The import view: the upstream list, the confirmation, or only the last result. Null when
   * the setting is off or there is nothing to show. All text from the host is set with
   * `textContent`.
   */
  private renderModelsDevSection(): HTMLDivElement | null {
    const s = this.state;
    if (!s || !s.modelsDevEnabled) return null;
    const md = s.modelsDev;
    if (md.phase === "closed" && !md.result) return null;

    const box = document.createElement("div");
    box.className = "pi-providers-models-dev";
    box.style.cssText =
      "display:flex;flex-direction:column;gap:6px;padding:8px 12px;border-bottom:1px solid var(--border,oklch(0.3 0 0));";

    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;gap:8px;";
    const title = document.createElement("span");
    title.style.cssText = "font-weight:600;font-size:12px;flex:1;";
    title.textContent = "models.dev";
    const closeBtn = document.createElement("button");
    closeBtn.className = "pi-auth-btn pi-providers-models-dev-close";
    closeBtn.style.cssText = "padding:0 8px;";
    closeBtn.textContent = "×";
    closeBtn.title = md.phase === "closed" ? "Dismiss" : "Close the import";
    closeBtn.addEventListener("click", () => {
      if (md.phase === "closed") {
        md.result = undefined;
        this.render();
      } else {
        this.closeModelsDevView();
      }
    });
    head.append(title, closeBtn);
    box.appendChild(head);

    if (md.result) box.appendChild(this.renderModelsDevResult(md.result));

    if (md.phase === "loading" || md.phase === "preparing") {
      const wait = document.createElement("div");
      wait.style.cssText = "font-size:12px;opacity:0.7;";
      wait.textContent = md.phase === "loading" ? "Loading the models.dev catalog…" : "Working…";
      box.appendChild(wait);
    } else if (md.phase === "list") {
      box.appendChild(this.renderModelsDevList(md));
    } else if (md.phase === "models" && md.models) {
      box.appendChild(this.renderModelsPicker(md.models));
    } else if (md.phase === "preview" && md.preview) {
      box.appendChild(this.renderModelsDevPreview(md.preview.plan));
    }
    return box;
  }

  private renderModelsDevResult(result: NonNullable<ModelsDevState["result"]>): HTMLDivElement {
    const wrap = document.createElement("div");
    wrap.className = "pi-providers-models-dev-result";
    wrap.style.cssText = "display:flex;flex-direction:column;gap:4px;";
    const line = document.createElement("div");
    line.style.cssText = result.ok
      ? "font-size:12px;padding:4px 8px;background:var(--vscode-inputValidation-infoBackground,#1e3a5f);white-space:pre-wrap;"
      : "font-size:12px;padding:4px 8px;background:var(--vscode-inputValidation-errorBackground,#5c1a1a);color:var(--vscode-inputValidation-errorForeground,#fff);white-space:pre-wrap;";
    line.textContent = result.message;
    wrap.appendChild(line);
    if (result.keyHint) wrap.appendChild(this.renderKeyGuidance(result.keyHint));
    return wrap;
  }

  /**
   * How an imported provider that has no apiKey gets one. The environment variable names are
   * hints from the catalog and are never written; an environment variable is not used unless
   * the API Key field says `$NAME`.
   */
  private renderKeyGuidance(hint?: ModelsDevKeyHint, onKeyless?: () => void): HTMLDivElement {
    const box = document.createElement("div");
    box.className = "pi-providers-key-guidance";
    box.style.cssText = "font-size:11px;opacity:0.85;display:flex;flex-direction:column;gap:2px;";
    const lead = document.createElement("div");
    lead.textContent =
      "No API key is stored for this provider, so it does not appear in the model picker yet:";
    const items: string[] = [
      "Save a key with /auth. It is kept outside models.json, so an update never touches it.",
      hint && hint.envNames.length > 0
        ? `Or write $NAME in the API Key field of its row to read an environment variable (models.dev lists ${hint.envNames.join(", ")}). Environment variables are not used automatically.`
        : "Or write $NAME in the API Key field of its row to read an environment variable. Environment variables are not used automatically.",
    ];
    if (hint?.loopbackOnly) {
      items.push(
        'For a server on this machine, expand its row, click Use keyless and Apply to save the keyless placeholder ("none").',
      );
    }
    items.push("A key or $NAME set in the panel is kept when you update from models.dev.");
    box.appendChild(lead);
    for (const text of items) {
      const li = document.createElement("div");
      li.style.paddingLeft = "12px";
      li.textContent = `• ${text}`;
      box.appendChild(li);
    }
    if (onKeyless) {
      const keyless = document.createElement("button");
      keyless.className = "pi-auth-btn pi-providers-use-keyless";
      keyless.style.cssText = "align-self:flex-start;margin:4px 0 0 12px;padding:1px 8px;";
      keyless.textContent = "Use keyless";
      keyless.title =
        'For a server on this machine that needs no key: save pi\'s keyless placeholder ("none") on Apply.';
      keyless.addEventListener("click", onKeyless);
      box.appendChild(keyless);
    }
    return box;
  }

  private renderModelsDevList(md: ModelsDevState): HTMLDivElement {
    const box = document.createElement("div");
    box.style.cssText = "display:flex;flex-direction:column;gap:6px;";
    if (md.error) {
      const err = document.createElement("div");
      err.style.cssText =
        "font-size:12px;padding:4px 8px;background:var(--vscode-inputValidation-errorBackground,#5c1a1a);color:var(--vscode-inputValidation-errorForeground,#fff);white-space:pre-wrap;";
      err.textContent = md.error;
      const retry = document.createElement("button");
      retry.className = "pi-auth-btn";
      retry.style.alignSelf = "flex-start";
      retry.textContent = "Retry";
      this.gateOnPending(retry, false);
      retry.addEventListener("click", () => this.startModelsDevList());
      box.append(err, retry);
      return box;
    }

    const filter = document.createElement("input");
    filter.type = "text";
    filter.className = "pi-auth-input";
    filter.dataset.fieldKey = "models-dev:filter";
    filter.placeholder = "Filter by name or id";
    filter.value = md.filter;
    filter.addEventListener("input", () => {
      md.filter = filter.value;
      this.render();
    });
    box.appendChild(filter);

    const needle = md.filter.trim().toLowerCase();
    const shown = md.upstreams.filter(
      (u) =>
        needle === "" ||
        u.name.toLowerCase().includes(needle) ||
        u.id.toLowerCase().includes(needle),
    );
    const count = document.createElement("div");
    count.style.cssText = "font-size:11px;opacity:0.6;";
    count.textContent =
      `${shown.length} of ${md.upstreams.length} upstream(s)` +
      (md.skippedUpstreams > 0 ? ` · ${md.skippedUpstreams} unreadable entr(ies) skipped` : "");
    box.appendChild(count);

    const scroller = document.createElement("div");
    scroller.className = "pi-providers-models-dev-list";
    scroller.style.cssText = "max-height:240px;overflow-y:auto;display:flex;flex-direction:column;";
    for (const u of shown) scroller.appendChild(this.renderModelsDevUpstream(u));
    box.appendChild(scroller);
    return box;
  }

  private renderModelsDevUpstream(u: ModelsDevUpstreamInfo): HTMLDivElement {
    const row = document.createElement("div");
    row.className = "pi-providers-models-dev-row";
    row.dataset.upstreamId = u.id;
    row.style.cssText =
      "display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px solid var(--border,oklch(0.25 0 0));";
    const text = document.createElement("div");
    text.style.cssText = "flex:1;min-width:0;display:flex;flex-direction:column;";
    const name = document.createElement("span");
    name.style.cssText = "font-size:12px;font-weight:600;";
    name.textContent = `${u.name} (${u.id})`;
    const detail = document.createElement("span");
    detail.style.cssText = "font-size:10px;opacity:0.6;overflow-wrap:anywhere;";
    detail.textContent =
      u.modelCount === 0
        ? "No model can be imported (not chat with tool calls, deprecated, or no https or local endpoint)."
        : `${u.modelCount} model(s) · ${u.origins.join(", ")}`;
    text.append(name, detail);
    if (u.extensionRegistered) {
      const warn = document.createElement("span");
      warn.style.cssText = "font-size:10px;color:var(--vscode-editorWarning-foreground,#d9a441);";
      warn.textContent = `An extension also registers models-dev/${u.id}; the models would appear twice.`;
      text.appendChild(warn);
    }
    const btn = document.createElement("button");
    btn.className = "pi-auth-btn";
    btn.style.flexShrink = "0";
    btn.textContent = u.imported ? "Update" : "Import";
    this.gateOnPending(btn, u.modelCount === 0);
    btn.addEventListener("click", () => this.selectModelsDevUpstream(u.id));
    row.append(text);
    if (u.addModelsTo !== undefined) {
      const addModels = document.createElement("button");
      addModels.className = "pi-auth-btn pi-providers-models-dev-add-models";
      addModels.style.flexShrink = "0";
      addModels.textContent = `Add models to ${u.addModelsTo}…`;
      addModels.title = `Add models of this upstream to ${u.addModelsTo} (context windows of the models pi already has, and models it lacks). Nothing is written until you confirm.`;
      this.gateOnPending(addModels, false);
      addModels.addEventListener("click", () => this.startModelsDevModels(u.id));
      row.append(addModels);
    }
    row.append(btn);
    return row;
  }

  /**
   * The picker of a models addition: every candidate with the context window now and the one
   * models.dev lists, the default check marks the host chose, and the ids the exclusion setting
   * left out. The page sends only the chosen ids.
   */
  private renderModelsPicker(picker: ModelsPickerState): HTMLDivElement {
    const box = document.createElement("div");
    box.className = "pi-providers-models-dev-models";
    box.style.cssText = "display:flex;flex-direction:column;gap:6px;font-size:12px;";
    const head = document.createElement("div");
    head.style.cssText = "font-weight:600;";
    head.textContent = `Add models to ${picker.providerId}`;
    const note = document.createElement("div");
    note.style.cssText = "font-size:11px;opacity:0.7;";
    note.textContent = `A model pi already has gets models.dev's context window; any other model is added with models.dev's entry. No API or address is written: requests go where pi sends ${picker.providerId} now.`;
    box.append(head, note);

    const review = document.createElement("button");
    review.className = "pi-auth-btn pi-auth-btn--primary pi-providers-models-dev-review";
    review.textContent = "Review changes";
    const syncReview = () => {
      const off = picker.chosen.size === 0;
      review.dataset["alwaysOff"] = off ? "1" : "";
      review.disabled = off || this.editsPending;
    };
    review.dataset["pendingGated"] = "1";
    review.addEventListener("click", () => this.submitModelsDevModels());

    const scroller = document.createElement("div");
    scroller.className = "pi-providers-models-dev-list";
    scroller.style.cssText = "max-height:280px;overflow-y:auto;display:flex;flex-direction:column;";
    if (picker.rows.length === 0) {
      const none = document.createElement("div");
      none.style.cssText = "opacity:0.7;padding:4px 0;";
      none.textContent = "models.dev lists no model that can be added.";
      scroller.appendChild(none);
    }
    for (const row of picker.rows) {
      const line = document.createElement("label");
      line.className = "pi-providers-models-dev-model";
      line.dataset.modelId = row.id;
      line.style.cssText =
        "display:flex;align-items:flex-start;gap:8px;padding:3px 0;border-bottom:1px solid var(--border,oklch(0.25 0 0));";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = picker.chosen.has(row.id);
      check.disabled = row.state === "unchanged";
      check.addEventListener("change", () => {
        if (check.checked) picker.chosen.add(row.id);
        else picker.chosen.delete(row.id);
        syncReview();
      });
      const text = document.createElement("span");
      text.style.cssText = "flex:1;min-width:0;display:flex;flex-direction:column;";
      const id = document.createElement("span");
      id.style.cssText = "font-weight:600;overflow-wrap:anywhere;";
      id.textContent = row.id === row.name ? row.id : `${row.id} (${row.name})`;
      const detail = document.createElement("span");
      detail.style.cssText = "font-size:10px;opacity:0.7;";
      const before =
        row.currentContextWindow === undefined ? "none" : String(row.currentContextWindow);
      detail.textContent = `${MODELS_STATE_LABEL[row.state]} · context window ${before} → ${row.contextWindow}`;
      text.append(id, detail);
      line.append(check, text);
      scroller.appendChild(line);
    }
    box.appendChild(scroller);

    if (picker.excluded.length > 0) {
      const det = document.createElement("details");
      const sum = document.createElement("summary");
      sum.style.cssText = "cursor:pointer;font-size:11px;opacity:0.8;";
      sum.textContent = `${picker.excluded.length} model(s) left out by pi.experimental.modelsDevImportExclude`;
      const body = document.createElement("div");
      body.style.cssText = "font-size:11px;opacity:0.8;padding-left:12px;overflow-wrap:anywhere;";
      body.textContent = picker.excluded.join(", ");
      det.append(sum, body);
      box.appendChild(det);
    }

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
    const cancel = document.createElement("button");
    cancel.className = "pi-auth-btn pi-providers-models-dev-cancel";
    cancel.textContent = "Back";
    cancel.addEventListener("click", () => {
      const md = this.state?.modelsDev;
      if (!md) return;
      md.models = undefined;
      md.phase = this.modelsDevListPhase(md);
      this.render();
    });
    actions.append(cancel, review);
    box.appendChild(actions);
    syncReview();
    review.title = this.editsPending ? PENDING_GATE_TITLE : "";
    return box;
  }

  /** The confirmation of a models addition: what is written for each chosen id, and where requests go. */
  private renderModelsPlan(plan: ModelsDevModelsPlanInfo): HTMLDivElement {
    const box = document.createElement("div");
    box.className = "pi-providers-models-dev-preview";
    box.style.cssText = "display:flex;flex-direction:column;gap:6px;font-size:12px;";
    const line = (text: string, style = ""): HTMLDivElement => {
      const d = document.createElement("div");
      d.style.cssText = style;
      d.textContent = text;
      return d;
    };
    box.appendChild(
      line(`Add ${plan.rows.length} model(s) to ${plan.providerId}`, "font-weight:600;"),
    );
    box.appendChild(
      line(
        `No API or address is written. Requests go where pi sends ${plan.providerId} now: ${plan.origins.join(", ")}.`,
      ),
    );
    const rows = document.createElement("div");
    rows.className = "pi-providers-models-dev-plan-rows";
    rows.style.cssText =
      "display:flex;flex-direction:column;gap:4px;max-height:280px;overflow-y:auto;";
    for (const r of plan.rows) {
      const item = document.createElement("div");
      item.dataset.modelId = r.id;
      item.style.cssText = "display:flex;flex-direction:column;";
      const before = r.contextBefore === undefined ? "none" : String(r.contextBefore);
      item.appendChild(
        line(
          r.target === "modelOverrides"
            ? `${r.id} — modelOverrides: context window ${before} → ${r.contextAfter}`
            : `${r.id} — ${r.action === "add" ? "new" : "replaced"} entry in models (context window ${r.contextAfter})`,
          "font-weight:600;overflow-wrap:anywhere;",
        ),
      );
      if (r.removesModelEntry) {
        item.appendChild(
          line(
            "Its entry in models is removed; the built-in model is overridden instead.",
            "padding-left:12px;opacity:0.85;",
          ),
        );
      }
      if (r.droppedKeys.length > 0) {
        item.appendChild(
          line(
            `Removed from the existing entries: ${r.droppedKeys.join(", ")}`,
            "padding-left:12px;color:var(--vscode-editorWarning-foreground,#d9a441);overflow-wrap:anywhere;",
          ),
        );
      }
      rows.appendChild(item);
    }
    box.appendChild(rows);
    for (const w of plan.warnings) {
      box.appendChild(line(w, "color:var(--vscode-editorWarning-foreground,#d9a441);"));
    }
    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
    const cancel = document.createElement("button");
    cancel.className = "pi-auth-btn pi-providers-models-dev-cancel";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => this.answerModelsDevPreview(false));
    const write = document.createElement("button");
    write.className = "pi-auth-btn pi-auth-btn--primary pi-providers-models-dev-write";
    write.textContent = "Write to models.json";
    write.addEventListener("click", () => this.answerModelsDevPreview(true));
    actions.append(cancel, write);
    box.appendChild(actions);
    return box;
  }

  /**
   * The confirmation: where requests would go (new origins first), what changes, and what the
   * replacement removes. Nothing is written until the user answers.
   */
  private renderModelsDevPreview(plan: ModelsDevPlanInfo): HTMLDivElement {
    if (plan.mode === "models") return this.renderModelsPlan(plan);
    const box = document.createElement("div");
    box.className = "pi-providers-models-dev-preview";
    box.style.cssText = "display:flex;flex-direction:column;gap:6px;font-size:12px;";
    const line = (text: string, style = ""): HTMLDivElement => {
      const d = document.createElement("div");
      d.style.cssText = style;
      d.textContent = text;
      return d;
    };
    const list = (label: string, ids: readonly string[], style = ""): HTMLElement => {
      const det = document.createElement("details");
      const sum = document.createElement("summary");
      sum.style.cssText = `cursor:pointer;${style}`;
      sum.textContent = `${label} (${ids.length})`;
      det.appendChild(sum);
      const body = document.createElement("div");
      body.style.cssText =
        "font-size:11px;opacity:0.8;padding-left:12px;overflow-wrap:anywhere;max-height:120px;overflow-y:auto;";
      body.textContent = ids.join(", ");
      det.appendChild(body);
      return det;
    };

    box.appendChild(
      line(
        `${plan.mode === "update" ? "Update" : "Import"} ${plan.providerId} — ${plan.name} (${plan.modelCount} model(s))`,
        "font-weight:600;",
      ),
    );
    if (plan.mode === "update") {
      box.appendChild(
        line("Writing replaces the whole entry in models.json with what models.dev lists now."),
      );
    }

    box.appendChild(line("Requests to this provider would be sent to:", "margin-top:2px;"));
    const known = new Set(plan.addedOrigins);
    for (const origin of plan.addedOrigins) {
      box.appendChild(
        line(
          `NEW  ${origin}`,
          "padding-left:12px;font-weight:600;color:var(--vscode-editorWarning-foreground,#d9a441);",
        ),
      );
    }
    for (const origin of plan.origins) {
      if (!known.has(origin)) box.appendChild(line(origin, "padding-left:12px;"));
    }
    if (plan.removedOrigins.length > 0) {
      box.appendChild(line(`No longer used: ${plan.removedOrigins.join(", ")}`, "opacity:0.7;"));
    }
    box.appendChild(
      line(
        plan.keepsApiKey
          ? "Your existing apiKey is kept; it will be sent to the addresses above."
          : "No API key is written. A key you add later (with /auth) is sent to the addresses above.",
        "opacity:0.85;",
      ),
    );

    if (plan.mode === "update") {
      if (plan.fieldsChanged.length > 0) {
        box.appendChild(line(`Changed fields: ${plan.fieldsChanged.join(", ")}`));
      }
      if (plan.modelsAdded.length > 0) box.appendChild(list("Models added", plan.modelsAdded));
      if (plan.modelsChanged.length > 0)
        box.appendChild(list("Models changed", plan.modelsChanged));
      if (plan.modelsRemoved.length > 0) {
        box.appendChild(
          list("Models removed (including any you added by hand)", plan.modelsRemoved),
        );
      }
      if (plan.droppedKeys.length > 0) {
        box.appendChild(
          line(
            `Removed from the existing entry, because models.dev has no such field: ${plan.droppedKeys.join(", ")}`,
            "color:var(--vscode-editorWarning-foreground,#d9a441);",
          ),
        );
      }
    }

    const { unsuitable, deprecated, noUsableApi, other } = plan.skipped;
    const left: string[] = [];
    if (unsuitable > 0) left.push(`${unsuitable} not chat or without tool calls`);
    if (deprecated > 0) left.push(`${deprecated} deprecated`);
    if (noUsableApi > 0) left.push(`${noUsableApi} without an https or local endpoint`);
    if (other > 0) left.push(`${other} unreadable`);
    if (left.length > 0) box.appendChild(line(`Left out: ${left.join(", ")}.`, "opacity:0.6;"));
    for (const w of plan.warnings) {
      box.appendChild(line(w, "color:var(--vscode-editorWarning-foreground,#d9a441);"));
    }

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";
    const cancel = document.createElement("button");
    cancel.className = "pi-auth-btn pi-providers-models-dev-cancel";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => this.answerModelsDevPreview(false));
    const write = document.createElement("button");
    write.className = "pi-auth-btn pi-auth-btn--primary pi-providers-models-dev-write";
    write.textContent = plan.mode === "update" ? "Replace in models.json" : "Write to models.json";
    write.addEventListener("click", () => this.answerModelsDevPreview(true));
    actions.append(cancel, write);
    box.appendChild(actions);
    return box;
  }

  private renderAddForm(): HTMLDivElement {
    const box = document.createElement("div");
    box.style.cssText =
      "display:flex;flex-direction:column;gap:4px;padding:8px 12px;border-bottom:1px solid var(--border,oklch(0.3 0 0));";
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;align-items:center;";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "pi-auth-input";
    input.dataset.fieldKey = "add:id";
    input.placeholder = "provider id";
    input.value = this.state!.newIdDraft;
    input.style.flex = "1";
    input.style.minWidth = "0";
    input.addEventListener("input", () => {
      this.state!.newIdDraft = input.value;
    });
    const confirmBtn = document.createElement("button");
    confirmBtn.className = "pi-auth-btn pi-auth-btn--primary";
    confirmBtn.textContent = "Add";
    confirmBtn.addEventListener("click", () => {
      const id = this.state!.newIdDraft.trim();
      // Explain the rejection instead of silently doing nothing (review I3).
      // Re-adding an id queued for deletion IS allowed — it recreates the
      // provider from scratch (review I1) — so only visible rows collide.
      if (!id) {
        this.state!.addError = "Enter a provider id.";
        this.render();
        return;
      }
      if (this.displayEntries().some((e) => e.id === id)) {
        this.state!.addError = `"${id}" already exists — edit that row instead.`;
        this.render();
        return;
      }
      this.state!.added.add(id);
      // Default the api: every local/self-hosted endpoint this panel exists
      // for speaks openai-completions, and a blank api cannot compose at all.
      // apiKey starts empty+touched=true: the row's pristine IS keyless, so a
      // later ↺ cannot regress it to "unchanged" and drop the placeholder
      // (review X2).
      this.state!.working.set(id, {
        baseUrl: "",
        api: DEFAULT_API,
        apiCustom: false,
        models: [],
        apiKeyInput: "",
        apiKeyTouched: true,
        apiKeyPristineValue: "",
        apiKeyPristineTouched: true,
      });
      this.state!.expanded.add(id);
      this.state!.addingNew = false;
      this.state!.addError = undefined;
      this.pendingFocusKey = `${id}:baseUrl`;
      this.render();
    });
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "pi-auth-btn";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => {
      this.state!.addingNew = false;
      this.state!.addError = undefined;
      this.render();
    });
    row.append(input, confirmBtn, cancelBtn);
    box.appendChild(row);
    if (this.state!.addError) {
      const err = document.createElement("div");
      err.style.cssText =
        "font-size:11px;color:var(--vscode-inputValidation-errorForeground,#ff9a9a);";
      err.textContent = this.state!.addError;
      box.appendChild(err);
    }
    return box;
  }

  private renderRow(entry: ProviderEntryInfo): HTMLDivElement {
    const wrap = document.createElement("div");
    wrap.style.cssText = "border-bottom:1px solid var(--border,oklch(0.25 0 0));";
    const editable = entry.origin === "models_json" && entry.editable;
    const reason = readOnlyReason(entry);

    const row = document.createElement("div");
    row.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 12px;";

    const chevron = document.createElement("button");
    chevron.className = "pi-auth-btn";
    chevron.style.cssText =
      "flex-shrink:0;width:22px;padding:0;background:none;border:none;cursor:pointer;";
    const isExpanded = this.state!.expanded.has(entry.id);
    chevron.textContent = isExpanded ? "▾" : "▸";
    chevron.addEventListener("click", () => {
      if (isExpanded) this.state!.expanded.delete(entry.id);
      else this.state!.expanded.add(entry.id);
      this.render();
    });

    const nameSpan = document.createElement("span");
    nameSpan.className = "pi-providers-row-name";
    nameSpan.style.cssText =
      "font-weight:600;font-size:13px;flex:1 1 140px;min-width:0;overflow-wrap:anywhere;";
    nameSpan.textContent = entry.displayName ? `${entry.id} (${entry.displayName})` : entry.id;

    const badge = document.createElement("span");
    badge.style.cssText =
      "font-size:10px;padding:1px 7px;border-radius:9px;flex-shrink:0;background:#333;color:#aaa;";
    badge.textContent = originLabel(entry.origin);
    if (reason) badge.title = reason;

    const modelCount = document.createElement("span");
    modelCount.style.cssText =
      "font-size:11px;opacity:0.6;flex-shrink:0;min-width:64px;text-align:right;";
    const typedCount = entry.typedModels?.length ?? 0;
    modelCount.textContent =
      typedCount > 0
        ? `${entry.modelIds.length} model(s) + ${typedCount} typed`
        : `${entry.modelIds.length} model(s)`;

    row.append(chevron, nameSpan, badge);
    if (this.isManagedRow(entry)) {
      const managedBadge = document.createElement("span");
      managedBadge.className = "pi-providers-managed-badge";
      managedBadge.style.cssText =
        "font-size:10px;padding:1px 7px;border-radius:9px;flex-shrink:0;background:#2b3f5c;color:#9cc4ee;";
      managedBadge.textContent = "models.dev";
      managedBadge.title = "Managed by the models.dev import: an update replaces this entry.";
      row.appendChild(managedBadge);
    }
    row.appendChild(modelCount);

    if (editable && this.isManagedRow(entry)) {
      const updateBtn = document.createElement("button");
      updateBtn.className = "pi-auth-btn pi-providers-update";
      updateBtn.style.flexShrink = "0";
      updateBtn.textContent = "Update";
      this.gateOnPending(updateBtn, this.modelsDevBlocksEditing());
      updateBtn.addEventListener("click", () =>
        this.selectModelsDevUpstream(entry.id.slice(MODELS_DEV_IMPORT_PREFIX.length)),
      );
      row.appendChild(updateBtn);
    }

    if (editable) {
      const confirming = this.state!.confirmingDelete.has(entry.id);
      const delBtn = document.createElement("button");
      delBtn.className = "pi-auth-btn pi-auth-btn--danger";
      delBtn.style.flexShrink = "0";
      delBtn.textContent = confirming ? `Confirm delete${typedDeleteNote(entry)}?` : "Delete";
      delBtn.addEventListener("click", () => {
        if (confirming) {
          this.state!.deleted.add(entry.id);
          this.state!.working.delete(entry.id);
          this.state!.added.delete(entry.id);
          this.state!.confirmingDelete.delete(entry.id);
        } else {
          this.state!.confirmingDelete.add(entry.id);
        }
        this.render();
      });
      row.appendChild(delBtn);
    }

    wrap.appendChild(row);

    if (isExpanded) wrap.appendChild(this.renderEditor(entry, editable, reason));

    return wrap;
  }

  /**
   * Same field set for every row; `disabled` (design Q2/Q3) turns every
   * control read-only rather than swapping in a separate summary view, so a
   * built-in/extension/radius row still shows its current values.
   */
  private renderEditor(
    entry: ProviderEntryInfo,
    editable: boolean,
    reason: string | undefined,
  ): HTMLDivElement {
    const w = this.state!.working.get(entry.id)!;
    const isNew = this.state!.added.has(entry.id);
    const box = document.createElement("div");
    box.style.cssText = "padding:4px 12px 12px 42px;display:flex;flex-direction:column;gap:8px;";

    if (reason) {
      const r = document.createElement("div");
      r.style.cssText = "font-size:11px;opacity:0.7;";
      r.textContent = reason;
      box.appendChild(r);
    }
    if (this.isManagedRow(entry) && editable) {
      const m = document.createElement("div");
      m.style.cssText = "font-size:11px;opacity:0.7;";
      m.textContent =
        "Managed by the models.dev import. Updating replaces this whole entry (your API Key is kept); edits made here to anything models.dev provides are overwritten.";
      box.appendChild(m);
    }

    box.appendChild(
      this.renderField(
        entry.id,
        "baseUrl",
        "Base URL",
        w.baseUrl,
        (v) => (w.baseUrl = v),
        !editable,
      ),
    );
    box.appendChild(this.renderApiField(entry.id, w, !editable));
    box.appendChild(
      this.renderApiKeyField(entry.id, w, isNew, !editable, entry.typedModels?.length ?? 0),
    );
    if (this.isManagedRow(entry) && !entry.hasApiKey && entry.apiKeyKind !== "keyless") {
      box.appendChild(
        this.renderKeyGuidance(
          undefined,
          isLoopbackBaseUrl(entry.baseUrl)
            ? () => {
                w.apiKeyInput = "";
                w.apiKeyTouched = true;
                this.render();
              }
            : undefined,
        ),
      );
    }
    box.appendChild(this.renderModelsField(entry.id, w, !editable, entry.typedModels ?? []));

    return box;
  }

  /**
   * `api` picker. Mandatory whenever the provider declares models, so it is
   * a closed list rather than free text, with a custom entry for
   * extension-registered apis.
   */
  private renderApiField(entryId: string, w: WorkingProvider, disabled: boolean): HTMLDivElement {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;align-items:center;gap:8px;";
    const label = document.createElement("label");
    label.style.cssText = "font-size:11px;opacity:0.7;min-width:80px;flex-shrink:0;";
    label.textContent = "API";

    const select = document.createElement("select");
    select.className = "pi-auth-input";
    select.dataset.fieldKey = `${entryId}:api`;
    select.style.flex = "1";
    select.style.minWidth = "0";
    select.disabled = disabled;
    // A pre-existing entry may have no api at all (hand-written models.json).
    // Show that honestly instead of letting the first option masquerade as the
    // current value; Apply rejects it while the provider declares models.
    if (!w.apiCustom && w.api === "") {
      const unset = document.createElement("option");
      unset.value = "";
      unset.textContent = "(not set)";
      select.appendChild(unset);
    }
    for (const api of KNOWN_APIS) {
      const opt = document.createElement("option");
      opt.value = api;
      opt.textContent = api;
      select.appendChild(opt);
    }
    const customOpt = document.createElement("option");
    customOpt.value = CUSTOM_API_OPTION;
    customOpt.textContent = "custom…";
    select.appendChild(customOpt);
    select.value = w.apiCustom ? CUSTOM_API_OPTION : w.api;
    select.addEventListener("change", () => {
      if (select.value === CUSTOM_API_OPTION) {
        w.apiCustom = true;
        w.api = "";
      } else {
        w.apiCustom = false;
        w.api = select.value;
      }
      this.render();
    });

    row.append(label, select);

    if (w.apiCustom) {
      const custom = document.createElement("input");
      custom.type = "text";
      custom.className = "pi-auth-input";
      custom.dataset.fieldKey = `${entryId}:api:custom`;
      custom.placeholder = "api id registered by an extension";
      custom.value = w.api;
      custom.disabled = disabled;
      custom.style.flex = "1";
      custom.style.minWidth = "0";
      custom.addEventListener("input", () => {
        w.api = custom.value;
        this.refreshPending();
      });
      row.appendChild(custom);
    }

    return row;
  }

  private renderField(
    entryId: string,
    fieldName: string,
    label: string,
    value: string,
    onChange: (v: string) => void,
    disabled: boolean,
  ): HTMLDivElement {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;align-items:center;gap:8px;";
    const l = document.createElement("label");
    l.style.cssText = "font-size:11px;opacity:0.7;min-width:80px;flex-shrink:0;";
    l.textContent = label;
    const input = document.createElement("input");
    input.type = "text";
    input.className = "pi-auth-input";
    input.dataset.fieldKey = `${entryId}:${fieldName}`;
    input.value = value;
    input.disabled = disabled;
    input.style.flex = "1";
    input.style.minWidth = "0";
    input.addEventListener("input", () => {
      onChange(input.value);
      this.refreshPending();
    });
    row.append(l, input);
    return row;
  }

  /** design §5.3 v2.1: single masked input, sentinel value, live caption. No checkbox, no Remove/Undo mode switch. */
  private renderApiKeyField(
    entryId: string,
    w: WorkingProvider,
    isNew: boolean,
    disabled: boolean,
    typedCount: number,
  ): HTMLDivElement {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;flex-direction:column;gap:2px;";

    const inputRow = document.createElement("div");
    inputRow.style.cssText = "display:flex;align-items:center;gap:8px;";
    const l = document.createElement("label");
    l.style.cssText = "font-size:11px;opacity:0.7;min-width:80px;flex-shrink:0;";
    l.textContent = "API Key";

    const input = document.createElement("input");
    input.type = "password";
    input.className = "pi-auth-input";
    input.dataset.fieldKey = `${entryId}:apiKey`;
    input.value = w.apiKeyInput;
    input.disabled = disabled;
    input.style.flex = "1";
    input.style.minWidth = "0";
    input.addEventListener("focus", () => {
      // Full-select only from the pristine sentinel — typing over it replaces
      // wholesale. Once edited, normal cursor behavior applies so the user can
      // freely append/edit (review discussion 2026-07-29).
      if (input.value === API_KEY_SENTINEL) input.select();
    });
    input.addEventListener("input", () => {
      w.apiKeyInput = input.value;
      w.apiKeyTouched = true;
      this.render();
    });
    inputRow.append(l, input);

    const isPristine =
      w.apiKeyInput === w.apiKeyPristineValue && w.apiKeyTouched === w.apiKeyPristineTouched;
    if (!disabled && !isPristine) {
      const undoBtn = document.createElement("button");
      undoBtn.className = "pi-auth-btn";
      undoBtn.textContent = "↺";
      undoBtn.title = "Reset this field";
      undoBtn.addEventListener("click", () => {
        w.apiKeyInput = w.apiKeyPristineValue;
        w.apiKeyTouched = w.apiKeyPristineTouched;
        this.render();
      });
      inputRow.appendChild(undoBtn);
    }
    row.appendChild(inputRow);

    const caption = document.createElement("div");
    caption.style.cssText = "font-size:10px;opacity:0.6;padding-left:88px;";
    const draft = apiKeyDraft(w);
    if (draft === INVALID_API_KEY) {
      caption.textContent = "Sentinel characters (•) remain — clear the field and retype the key.";
      caption.style.opacity = "1";
      caption.style.color = "var(--vscode-inputValidation-errorForeground,#ff9a9a)";
    } else if (draft === undefined) {
      caption.textContent =
        w.apiKeyInput === API_KEY_SENTINEL
          ? `set (${w.apiKeyKind ?? "literal"})`
          : w.apiKeyKind === "keyless"
            ? "keyless (placeholder)"
            : "not set — this provider will not appear in the model picker";
    } else if (draft === KEYLESS_PLACEHOLDER) {
      caption.textContent =
        'saving will write a keyless placeholder ("none") — pi hides providers with no key from the model picker otherwise';
    } else {
      caption.textContent = "will save a new key";
    }
    row.appendChild(caption);

    // A decision or image model of this provider uses the same key: without one it is not available
    // (unless a key is stored with Set Key). A warning, not a block.
    if (typedCount > 0 && draft === KEYLESS_PLACEHOLDER) {
      const warn = document.createElement("div");
      warn.className = "pi-providers-typed-key-warning";
      warn.style.cssText =
        "font-size:10px;padding-left:88px;color:var(--vscode-editorWarning-foreground,#cca700);";
      warn.textContent = `This provider also holds ${typedCount} typed model(s) (decision/image). Without an API key they are not available unless a key is stored with Set Key.`;
      row.appendChild(warn);
    }

    if (!isNew) {
      const help = document.createElement("div");
      help.style.cssText = "font-size:10px;opacity:0.4;padding-left:88px;";
      help.textContent = "Leave empty to save as keyless.";
      row.appendChild(help);
    }

    return row;
  }

  private renderModelsField(
    entryId: string,
    w: WorkingProvider,
    disabled: boolean,
    typedModels: readonly ProviderTypedModelInfo[],
  ): HTMLDivElement {
    const box = document.createElement("div");
    box.style.cssText = "display:flex;flex-direction:column;gap:4px;";

    const label = document.createElement("div");
    label.style.cssText = "font-size:11px;opacity:0.7;";
    label.textContent = "Models";
    box.appendChild(label);

    if (!disabled) {
      // review F3: changing an id here is a delete+add on save, so this
      // caption is shown whenever the editor is open rather than only when a
      // rename is detected — cheaper than diffing and still true for every
      // edit made here.
      const note = document.createElement("div");
      note.style.cssText = "font-size:10px;opacity:0.5;";
      note.textContent =
        "Changing a model id here re-creates it — fields like cost/compat are not preserved.";
      box.appendChild(note);
    }

    w.models.forEach((row, i) => {
      const rowEl = document.createElement("div");
      rowEl.style.cssText = "display:flex;align-items:center;gap:6px;";
      const input = document.createElement("input");
      input.type = "text";
      input.className = "pi-auth-input";
      input.dataset.fieldKey = `${entryId}:model:${row.uid}`;
      input.value = row.id;
      input.disabled = disabled;
      input.style.flex = "1";
      input.style.minWidth = "0";
      input.style.fontFamily = "var(--vscode-editor-font-family,monospace)";
      input.addEventListener("input", () => {
        row.id = input.value;
        this.refreshPending();
      });
      rowEl.appendChild(input);
      if (!disabled) {
        const rmBtn = document.createElement("button");
        rmBtn.className = "pi-auth-btn";
        rmBtn.style.cssText = "flex-shrink:0;padding:1px 8px;";
        rmBtn.textContent = "×";
        rmBtn.addEventListener("click", () => {
          w.models.splice(i, 1);
          this.render();
        });
        rowEl.appendChild(rmBtn);
      }
      box.appendChild(rowEl);
    });

    if (!disabled) {
      const addBtn = document.createElement("button");
      addBtn.className = "pi-auth-btn";
      addBtn.style.cssText = "align-self:flex-start;padding:1px 8px;";
      addBtn.textContent = "+ Add model";
      addBtn.addEventListener("click", () => {
        const uid = this.nextModelUid++;
        w.models.push({ uid, id: "" });
        this.pendingFocusKey = `${entryId}:model:${uid}`;
        this.render();
      });
      box.appendChild(addBtn);
    }

    if (typedModels.length > 0) {
      const typedLabel = document.createElement("div");
      typedLabel.style.cssText = "font-size:11px;opacity:0.7;margin-top:6px;";
      typedLabel.textContent = "Other model types (kept as written)";
      box.appendChild(typedLabel);
      const help = document.createElement("div");
      help.style.cssText = "font-size:10px;opacity:0.5;";
      help.textContent =
        "Decision and image models are kept as written when you save, and are edited in models.json.";
      box.appendChild(help);
      for (const t of typedModels) {
        const line = document.createElement("div");
        line.className = "pi-providers-typed-model";
        line.style.cssText =
          "font-size:12px;opacity:0.85;font-family:var(--vscode-editor-font-family,monospace);";
        line.textContent = `${typedKindLabel(t.type)}: ${t.id}${t.api ? ` (${t.api})` : ""}`;
        box.appendChild(line);
      }
    }

    return box;
  }
}

/** Whether a base URL points at this machine (the only place a keyless provider makes sense). */
function isLoopbackBaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}

const PENDING_GATE_TITLE = "Apply or cancel your changes first.";

function pendingLabelText(changeCount: number, hasApiKeyError: boolean): string {
  if (hasApiKeyError) return "Fix the API Key field marked above before saving.";
  return changeCount === 0 ? "" : `${changeCount} change(s) pending`;
}

/** How the panel names a typed entry (`classifier` is a decision model). */
function typedKindLabel(type: string): string {
  if (type === "classifier") return "decision model";
  if (type === "image") return "image model";
  return `${type} model`;
}

/** The delete confirmation's note on the typed entries the delete also removes, e.g. ` (and 1 decision model)`. */
function typedDeleteNote(entry: ProviderEntryInfo): string {
  const typed = entry.typedModels ?? [];
  if (typed.length === 0) return "";
  const counts = new Map<string, number>();
  for (const t of typed) counts.set(t.type, (counts.get(t.type) ?? 0) + 1);
  const parts = [...counts].map(([type, n]) => `${n} ${typedKindLabel(type)}${n > 1 ? "s" : ""}`);
  return ` (and ${parts.join(", ")})`;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Minimal CSS.escape fallback (attribute-selector safe) — avoids depending on a DOM lib version that has it. */
function cssEscape(value: string): string {
  return value.replace(/["\\]/g, (c) => `\\${c}`);
}
