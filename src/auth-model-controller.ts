/**
 * Auth & model controller (Phase 4 of the ChatPanelProvider split).
 *
 * Owns the auth panel flows (API-key set/remove, OAuth login/logout, provider
 * status push) and the model surface (inline model picker send/apply, plus the
 * command-palette QuickPick model selectors for default / shell-review / taskflow
 * router model and mode). All of this was previously inlined in
 * `ChatPanelProvider`.
 *
 * The controller reaches the host (auth storage, model registry, active session,
 * tab settings save, dialogs, WebView postEvent) exclusively through the injected
 * `AuthModelHost` (a superset of the Phase-0 `HostBridge`). The extraction is a
 * behavior-preserving mechanical move plus DI. The inline model picker and the
 * model catalog snapshot (`availableModels` and the picker rows) live in
 * `core/model-picker.ts`, which the web host shares; this controller delegates to it,
 * so the provider still reaches `ensureAvailableModels()` / `findAvailableModel()` here.
 *
 * Note: `selectShellReviewModel` / `selectDefaultModel` / `selectRouterModel`
 * use `vscode.window.showQuickPick` (global-settings commands),
 * an explicit exception to the "no QuickPick" chat-panel principle. They are moved
 * verbatim, including their own try/catch error path, so their behavior is
 * unchanged (they do not route through `ensureAvailableModels`).
 */

import * as vscode from "vscode";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { AgentSession, ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import type {
  Api,
  AuthEvent,
  AuthInfoLink,
  AuthInteraction,
  AuthPrompt,
  Model,
} from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { isDecisionServerProvider } from "@gigamori/pi-decision-models";
import {
  type ChildSessionLevel,
  CHILD_SESSION_LEVELS,
  getChildSessionModelKeys,
  childSessionLevelLabel,
} from "./child-session-levels.ts";
import type {
  ProviderInfo,
  ListEntry,
  ModelEntry,
  ModelCatalogStatus,
  SurfaceId,
  ViewBoundMsg,
} from "./webview/protocol.ts";
import type { BlockedKind } from "./webview/session-status.ts";
import { MODEL_CATALOG_STATUS_TITLES } from "./webview/protocol.ts";
import { openableExternalUrl } from "./webview/external-url.ts";
import type { HostBridge } from "./host-bridge.ts";
import {
  ModelPicker,
  OFFLINE_ENV,
  type ModelCatalogIntent,
  type ModelSelectionContext,
} from "./core/model-picker.ts";

export type { ModelSelectionContext };
type SettingsModelItem = vscode.QuickPickItem & {
  modelId: string;
  provider: string;
  unavailable?: boolean;
};

/** What the setup's model picker resolves to when the refreshed catalog holds nothing selectable. */
const NO_SELECTABLE_MODEL = "no-selectable-model" as const;
type SettingsPick = SettingsModelItem | typeof NO_SELECTABLE_MODEL | undefined;

/**
 * The browser page a login, a logout or a panel request came from, fixed when the request arrived:
 * the page's face and the session it showed then. Replies and notices go to the face; prompts belong
 * to the session. Absent for a face of VS Code and for a command of the palette.
 */
export interface PageOrigin {
  readonly surfaceId: SurfaceId;
  readonly sessionId: string;
}

/** What one login keeps between its events and its prompts. */
interface LoginRun {
  readonly page: PageOrigin | undefined;
  /** A page's login only: its last `auth_url`, if the page may open it. */
  authUrl?: string;
}

/**
 * Host surface the `AuthModelController` uses. Extends the Phase-0 `HostBridge`
 * (postEvent / activeEntry / sessionRegistry / workspaceState / pushState
 * / pushMessages / pushTabs) with the additional host access the auth/model logic
 * needs. The provider supplies this as the composition root.
 */
export interface AuthModelHost extends HostBridge {
  readonly modelRuntime: ModelRuntime | undefined;
  readonly modelRegistry: ModelRegistry | undefined;
  readonly activeSession: AgentSession | undefined;
  /**
   * Build the session if it does not exist yet, and resolve once modelRegistry
   * is populated. A command invoked from a settings link can be what activates
   * the extension, so it must not assume the chat panel has run this already —
   * without it modelRegistry is undefined and every model picker reports
   * "No available models" no matter how the credentials are configured.
   */
  ensureSession(): Promise<void>;
  saveSettingsToCurrentTab(): void;
  saveSettingsForSession(session: AgentSession): void;
  pushModelState(sessionId: string): void;
  modelSelectionContext(origin?: SurfaceId): ModelSelectionContext | undefined;
  inputViaWebView(
    message: string,
    placeholder?: string,
    allowEmpty?: boolean,
    secret?: boolean,
    /** Aborting closes this dialog (the host dismisses by the id it minted). */
    signal?: AbortSignal,
    /** The session the dialog belongs to; absent = the active one. */
    owner?: string,
    blockedKind?: BlockedKind,
    /** A URL the dialog offers to open or copy. */
    link?: { url: string },
  ): Promise<string | null>;
  /** The chat view's own picker, for the session `owner`; resolves to null when dismissed. */
  selectViaWebView(
    pickerId: string,
    title: string,
    items: ListEntry[],
    signal?: AbortSignal,
    owner?: string,
  ): Promise<string | null>;
  /**
   * Write the default provider and model into the global settings.json (the settings panel's
   * `defaultProvider` and `defaultModel` rows) and reload the other live SettingsManagers.
   * Resolves to the reason when nothing was written.
   */
  writeDefaultModel(provider: string, modelId: string): Promise<string | undefined>;
  /**
   * Stable ID of this installation for login flows that need one (Sign in with ChatGPT sends it
   * to OpenAI as the agent host ID). Called only when a flow asks for it.
   */
  getDeviceId(): string;
}

/**
 * A login prompt the user dismissed (or that was superseded / aborted).
 *
 * pi-ai's `AuthInteraction` contract states `prompt()` "Rejects on cancel/abort"
 * (pi/packages/ai/src/auth/types.ts). Returning "" instead let a cancelled step
 * flow on into the rest of the login — persisting empty credentials and, for
 * multi-step providers, wedging every later auth interaction.
 */
class AuthPromptCancelled extends Error {
  constructor() {
    super("Login cancelled");
    this.name = "AuthPromptCancelled";
  }
}

/** Last value this module wrote to PI_OAUTH_CALLBACK_HOST (see applyCallbackHost). */
let appliedCallbackHost: string | undefined;

/**
 * Mirror `pi.oauth.callbackHost` into the env var pi's OAuth loopback servers
 * read. Applied per login so a settings change takes effect without a reload.
 *
 * pi binds the callback server to `PI_OAUTH_CALLBACK_HOST || 127.0.0.1` but tells
 * the browser to come back on `localhost`; where that resolves to `::1` the
 * callback never lands. Setting `::` makes the server answer on both stacks.
 *
 * Only ever clears a value it set itself — an env var exported by the user (or
 * whatever launched the editor) stays untouched.
 */
function applyCallbackHost(): void {
  const configured =
    vscode.workspace.getConfiguration("pi").get<string>("oauth.callbackHost") ?? "";
  if (configured) {
    process.env.PI_OAUTH_CALLBACK_HOST = configured;
    appliedCallbackHost = configured;
    return;
  }
  if (appliedCallbackHost !== undefined) {
    if (process.env.PI_OAUTH_CALLBACK_HOST === appliedCallbackHost) {
      delete process.env.PI_OAUTH_CALLBACK_HOST;
    }
    appliedCallbackHost = undefined;
  }
}

/**
 * Digest of the credential file's bytes, for change detection that does not
 * keep the keys in memory. A missing file reads as a fixed `"absent"`; any other
 * read error yields `undefined` (this poll could not read it).
 */
function readAuthDigest(authPath: string): string | undefined {
  try {
    return createHash("sha256").update(readFileSync(authPath)).digest("hex");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : undefined;
  }
}

const OPEN_BROWSER_LABEL = "Open browser";
const COPY_CODE_LABEL = "Copy code";

const REFUSED_URL_TEXT =
  "Login: not opening the URL the provider gave (not an http or https URL, or not safe to open). It is shown in the chat panel.";
const REFUSED_LINK_TEXT =
  "Login: not showing a link the provider gave (not an http or https URL, or not safe to open).";

/**
 * `text` (a provider's user code, URL or message) made safe for a VS Code notification. VS Code
 * parses an extension's non-modal message for links of the form `[label](target)` with an http,
 * https, `command:` or `file:` target, and clicking a `command:` one runs that command. Every such
 * link needs `](`; writing its `]` as `%5D` leaves no link. In a URL that is the `]` percent-encoded
 * (a raw `]` may stand only after an IPv6 host, which `(` never follows).
 */
function notificationText(text: string): string {
  return text.replaceAll("](", "%5D(");
}

/**
 * Combine abort signals (the login's own, plus the per-prompt one pi-ai supplies
 * when a step is resolved out of band). `AbortSignal.any` is Node 20+; fall back
 * to manual composition rather than assume the extension host's runtime.
 */
function anySignal(...signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const present = signals.filter((s): s is AbortSignal => s !== undefined);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  const any = (AbortSignal as { any?: (s: AbortSignal[]) => AbortSignal }).any;
  if (typeof any === "function") return any(present);
  const controller = new AbortController();
  for (const signal of present) {
    if (signal.aborted) {
      controller.abort();
      break;
    }
    signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  return controller.signal;
}

/**
 * pi's built-in llama.cpp provider id (`LLAMA_PROVIDER_ID` in coding-agent's `extensions/llama/provider.ts`;
 * not exported, so duplicated here).
 */
const LLAMA_PROVIDER_ID = "llama.cpp";

/**
 * Whether a text or secret login prompt of `providerId` may be submitted empty. Only the two
 * providers whose login reads an empty value as an answer: llama.cpp (an empty URL means the
 * default or `LLAMA_BASE_URL`, an empty key means no key) and a decision server (an empty key means
 * no key). Any other provider's login stores what it is given, so an empty submit would replace a
 * saved key with an empty one; those prompts stay non-empty, as before.
 */
function emptyInputAllowed(rt: ModelRuntime, providerId: string): boolean {
  return providerId === LLAMA_PROVIDER_ID || isDecisionServerProvider(rt.getProvider(providerId));
}

export class AuthModelController {
  private readonly settingsPickerUpdates = new Set<(status: ModelCatalogStatus) => void>();
  /** The inline model picker and the catalog snapshot (core/model-picker.ts). */
  readonly modelPicker: ModelPicker;

  /**
   * In-flight login, if any. A new login aborts the previous one (takeover),
   * matching the WebView's supersede semantics for pending inputs: the newest
   * user action wins, and a stuck flow (e.g. an OAuth callback that never
   * arrives) can always be displaced by the next one.
   */
  private loginAbort: AbortController | undefined;

  constructor(private readonly host: AuthModelHost) {
    this.modelPicker = new ModelPicker(host);
    this.modelPicker.onUpdateShown((status) => this.updateSettingsPickers(status));
  }

  // --------------------------------------------------------------------------
  // Auth handlers
  // --------------------------------------------------------------------------

  /**
   * Await a credential mutation while watching the credential store, pushing a
   * status refresh the moment the store changes rather than when the call
   * returns.
   *
   * `ModelRuntime.login` / `logout` persist the credential first and only THEN
   * await a model refresh that reaches every credentialed provider over the
   * network. One unreachable provider (a stopped local endpoint, a slow
   * upstream) stalls that await indefinitely, so pushing only afterwards left
   * the row showing its pre-login state — the key was already on disk, but the
   * panel did not say so until the user closed and reopened it. Measured
   * 2026-07-28: credential written within 3s, `login()` still pending at 5 min.
   *
   * The watch is scoped to the operation, so nothing is left running once it
   * settles (the final push still happens on the caller's side).
   */
  private async withCredentialWatch<T>(operation: () => Promise<T>, page?: PageOrigin): Promise<T> {
    // Same path ModelRuntime's default credential store uses (agentDir/auth.json).
    const authPath = path.join(getAgentDir(), "auth.json");
    // The baseline is read synchronously before the operation starts, so a
    // write in the same tick is not absorbed into it. Contents are compared, not
    // mtime, so a write landing in the same mtime tick as the previous one is
    // still told apart. Reading by path means it does not depend on how the
    // store writes.
    let last = readAuthDigest(authPath);
    const timer = setInterval(() => {
      const now = readAuthDigest(authPath);
      if (now === undefined || now === last) return;
      last = now;
      this.handleCredentialStoreChange(page);
    }, 200);
    try {
      return await operation();
    } finally {
      clearInterval(timer);
    }
  }

  /** In-flight offline availability refresh; coalesce ticks and replay one trailing update. */
  private offlineAvailabilityRefresh: Promise<unknown> | undefined;
  private pendingOfflineAvailabilityRefresh = false;
  /** The page of the latest change the trailing pass stands for. */
  private pendingRefreshPage: PageOrigin | undefined;

  /**
   * The credential store changed on disk: re-classify the /auth rows AND
   * recompute the picker's availability snapshot WITHOUT network.
   *
   * Pi currently synchronizes login/logout with a provider-scoped offline
   * refresh. A store watch can still race that operation or a later provider
   * update; refresh locally, then push only to pickers still open. A second
   * event during refresh needs one trailing pass to avoid retaining its
   * preceding availability snapshot.
   *
   * The /auth rows are pushed twice: at once (the store read shows where the
   * credential now lives) and again when the refresh has settled, because
   * `configured` of a stored credential comes from the runtime's snapshot,
   * which only that refresh brings up to date. Without the second push a row
   * keeps (or misses) its unresolved mark from before the change.
   *
   * Non-private as a test seam (like ModelsJsonController.pendingReflection):
   * driving the real store poll from unit tests needs real time.
   */
  handleCredentialStoreChange(page?: PageOrigin): void {
    void this.pushAuthStatus({ page });
    const rt = this.host.modelRuntime;
    if (!rt) {
      return;
    }
    if (this.offlineAvailabilityRefresh) {
      this.pendingOfflineAvailabilityRefresh = true;
      this.pendingRefreshPage = page;
      return;
    }
    this.offlineAvailabilityRefresh = rt
      .refresh({ allowNetwork: false })
      .then(async (result) => {
        if (this.host.modelRuntime !== rt) {
          return;
        }
        const available = this.host.modelRegistry?.getAvailable() ?? [];
        const status: ModelCatalogStatus = result?.aborted
          ? "cancelled"
          : result?.errors?.size
            ? "error"
            : available.length === 0
              ? "auth-unverified"
              : process.env[OFFLINE_ENV] !== undefined
                ? "offline"
                : "unverified";
        const shownStatus = await this.modelPicker.publishOpenModelPickers(status, true);
        this.updateSettingsPickers(shownStatus);
      })
      .catch(async (e) => {
        console.warn("[auth] offline availability refresh after credential change failed:", e);
        const shownStatus = await this.modelPicker.publishOpenModelPickers("error", true);
        this.updateSettingsPickers(shownStatus);
      })
      .finally(() => {
        this.offlineAvailabilityRefresh = undefined;
        if (this.pendingOfflineAvailabilityRefresh) {
          this.pendingOfflineAvailabilityRefresh = false;
          const latestPage = this.pendingRefreshPage;
          this.pendingRefreshPage = undefined;
          // The trailing pass pushes the rows itself, before and after its refresh.
          this.handleCredentialStoreChange(latestPage);
        } else {
          void this.pushAuthStatus({ page });
        }
      });
  }

  /**
   * Push the per-provider auth classification to the webview. `open: true` is
   * the explicit "show the auth panel" request (/auth, /login, /logout);
   * without it the webview only refreshes an already-visible panel, so status
   * pushes after a login/remove finishes cannot pop the panel back open.
   *
   * With `page`, an `open` request goes to that page alone, and a refresh to the page and to
   * `activeSurface`, whose open panel would otherwise keep the old rows. `activeSurface` is never
   * a browser page, so no page gets a refresh twice.
   */
  async pushAuthStatus(options: { open?: boolean; page?: PageOrigin } = {}): Promise<void> {
    const rt = this.host.modelRuntime;
    if (!rt) return;

    // Read the credential store itself rather than trusting the runtime's
    // snapshot. `getProviderAuthStatus`'s `stored` comes from a snapshot that is
    // only refreshed by the availability pass, and that pass checks every
    // provider with a single Promise.all — one unreachable provider leaves the
    // whole snapshot stale, so a key that WAS just saved kept rendering as
    // "Not set", silently.
    let storedProviders: ReadonlySet<string>;
    try {
      storedProviders = new Set((await rt.listCredentials()).map((c) => c.providerId));
    } catch (e) {
      // Unreadable store → treat every provider as unstored (rows show as unset,
      // no Remove). Deliberately NOT falling back to the snapshot: it lags
      // removals, so it would offer Remove for a credential that is already
      // gone. Warn rather than fail silently — otherwise a broken or
      // unreadable auth.json looks like "all my keys vanished" with no clue.
      console.warn("[auth] could not read the credential store; rows shown as unset:", e);
      storedProviders = new Set();
    }

    const statuses: ProviderInfo[] = [];
    for (const provider of rt.getProviders()) {
      const oauthAvailable = provider.auth.oauth !== undefined;
      const apiKeyAvailable = provider.auth.apiKey !== undefined;
      const status = rt.getProviderAuthStatus(provider.id);
      const inStore = storedProviders.has(provider.id);
      // A stored credential owns the provider and counts as configured only when
      // it resolves: a `!command` key whose command fails is `source: "stored"`
      // with `configured: false`. Requests then fail unless something else, such
      // as the provider's env var, supplies a key; then the runtime reports
      // `configured: true` and the row is not marked. The row keeps the stored
      // classification below (badge, Update Key, Remove) either way.
      const unresolved = inStore && status.source === "stored" && status.configured === false;
      let authType: ProviderInfo["authType"] = "none";
      let removable = false;
      let sourceLabel: string | undefined;
      // Q5: only a models.json-backed key (literal or command) can be edited
      // via the Providers panel — `fallback` (extension default) has no
      // models.json entry to open, so it gets no Configure… button.
      let configurable = false;
      // Classify by credential location, not just "configured or not". Only a
      // credential in the auth store can be removed by `logout` (rt.logout →
      // models.logout()), so only `stored` is `removable`. models.json / extension
      // defaults become `config`: writing to the auth store from here would
      // silently shadow them (getProviderAuthStatus prefers runtime → stored →
      // models.json), so those rows offer neither Set Key nor Remove — editing
      // them belongs to the models.json surface.
      //
      // Order follows getProviderAuthStatus (runtime → stored → config → env),
      // except `stored` is decided by the store read above.
      if (status.source === "runtime") {
        authType = "api_key";
        sourceLabel = "runtime";
      } else if (inStore) {
        authType = rt.isUsingOAuth(provider.id) ? "oauth" : "api_key";
        removable = true;
      } else if (status.configured && status.source !== "stored") {
        // `source === "stored"` while the store says otherwise is a snapshot
        // lagging a removal — the store wins, so the row stays unset.
        switch (status.source) {
          case "environment":
            authType = "env";
            sourceLabel = status.label;
            break;
          case "models_json_key":
            authType = "config";
            sourceLabel = "models.json";
            configurable = true;
            break;
          case "models_json_command":
            authType = "config";
            sourceLabel = "models.json (command)";
            configurable = true;
            break;
          case "fallback":
            authType = "config";
            sourceLabel = "extension default";
            break;
          default:
            // Every `configured: true` branch of getProviderAuthStatus sets a
            // source; keep the pre-classification shape if that ever changes.
            authType = rt.isUsingOAuth(provider.id) ? "oauth" : "api_key";
            break;
        }
      }
      // Enumeration set (matches pi's canonical auth UI, interactive-mode.ts
      // getLoginProviderOptions): list any provider offering an auth method —
      // oauth- OR api-key-capable — plus anything already configured, so
      // unconfigured api_key providers (e.g. google/gemini, api_key-only) still
      // appear and can have a key set. Regression fix: the earlier
      // "configured || oauthAvailable" filter dropped unconfigured api_key providers.
      if (inStore || status.configured || oauthAvailable || apiKeyAvailable) {
        statuses.push({
          provider: provider.id,
          authType,
          oauthAvailable,
          apiKeyAvailable,
          removable,
          sourceLabel,
          configurable,
          unresolved,
        });
      }
    }

    const event: ViewBoundMsg = {
      kind: "auth_providers",
      providers: statuses,
      open: options.open === true,
    };
    if (options.page) {
      this.host.postEvent({ to: "surface", surfaceId: options.page.surfaceId }, event);
      if (options.open === true) return;
    }
    this.host.postEvent({ to: "activeSurface" }, event);
  }

  private noticeToPage(page: PageOrigin, text: string): void {
    this.host.postEvent({ to: "surface", surfaceId: page.surfaceId }, { kind: "notice", text });
  }

  /**
   * Single entry point for both auth types: drive the provider's own login and
   * surface whatever prompts it emits. A single-key provider yields one prompt;
   * a multi-credential one (e.g. google-vertex: select method → key → project →
   * location) naturally yields several. Nothing here classifies providers — the
   * flow's own prompts decide the shape.
   *
   * Replaces the former `handleSetApiKey` (which pre-collected a key in the
   * panel and answered the first text/secret prompt with it — misfiling the key
   * as a provider-env value on flows that ask for one) and `handleOAuthLogin`.
   *
   * With `page`, everything the login shows or asks is on that page and in its session: nothing
   * opens in the PC's browser or in VS Code's own UI, also after the page has gone.
   */
  async handleLogin(
    providerId: string,
    type: "api_key" | "oauth",
    page?: PageOrigin,
  ): Promise<void> {
    const rt = this.host.modelRuntime;
    if (!rt) return;
    applyCallbackHost();
    // Takeover: abort any login still running so a stuck flow never blocks the
    // next one. `AuthInteraction.signal` is pi-ai's own cancellation seam, so
    // this also interrupts internal waits (device-code polling, callback server).
    //
    // It does NOT interrupt the model refresh `login` awaits after persisting,
    // so a displaced login can stay pending for minutes. That is accepted: the
    // `loginAbort === ac` guard below keeps it from clearing a newer login's
    // slot, its late `auth_done` only tidies transient UI, and every status push
    // reads the credential store directly, so a stale in-flight call cannot
    // publish a stale row.
    this.loginAbort?.abort();
    const ac = (this.loginAbort = new AbortController());
    const run: LoginRun = { page };
    const reply = (event: ViewBoundMsg): void => {
      if (page) this.host.postEvent({ to: "surface", surfaceId: page.surfaceId }, event);
      else this.host.postEvent({ to: "activeSurface" }, event);
    };
    try {
      const interaction: AuthInteraction = {
        signal: ac.signal,
        prompt: (prompt: AuthPrompt): Promise<string> =>
          this.handleAuthPrompt(prompt, run, ac.signal, emptyInputAllowed(rt, providerId)),
        notify: (event: AuthEvent): void => this.handleAuthEvent(event, run),
      };
      await this.withCredentialWatch(
        () =>
          rt.login(providerId, type, interaction, {
            agentName: "pi-studio",
            getDeviceId: () => this.host.getDeviceId(),
          }),
        page,
      );
      reply({ kind: "auth_done", ok: true });
      // A page may see neither the callback's page nor the panel's rows change.
      if (page) this.noticeToPage(page, `Login succeeded for ${providerId}`);
    } catch (e) {
      // Providers word their abort rejections differently (e.g. github-copilot
      // throws a plain "Login cancelled"), so classify on our own state rather
      // than on the error type.
      const cancelled = e instanceof AuthPromptCancelled || ac.signal.aborted;
      if (cancelled) {
        reply({ kind: "auth_done", ok: false });
      } else {
        const message = e instanceof Error ? e.message : String(e);
        // Surface outside the panel too: it may be closed by now.
        const failure = `Login failed for ${providerId}: ${message}`;
        if (page) this.noticeToPage(page, failure);
        else vscode.window.showErrorMessage(failure);
        reply({ kind: "auth_done", ok: false, error: message });
      }
    } finally {
      if (this.loginAbort === ac) this.loginAbort = undefined;
      // Close anything this login still has open — and only this login's. Abort
      // is scoped to `ac`, so the host dismisses the dialogs it minted for this
      // flow and leaves any other flow's dialog alone. (The predecessor
      // broadcast a bare `dismiss_dialog`, which closed whichever dialog was
      // open — silently cancelling the *next* login's key prompt.)
      ac.abort();
      // Re-classify the rows: a finished login changes where the credential
      // lives (badge, Update Key / Remove), and `auth_done` alone carries no
      // status. A cancelled login refreshes too — it may have been a takeover of
      // a login that did complete.
      void this.pushAuthStatus({ page });
    }
  }

  /**
   * `/login <provider>`. A provider named by its id or its display name (case-insensitive) that
   * offers exactly one way to sign in is logged in directly, as the auth panel's button would.
   * Anything else — two methods, no match, several providers with that name — opens the auth panel.
   */
  async loginByReference(reference: string, page?: PageOrigin): Promise<void> {
    const wanted = reference.trim().toLowerCase();
    const rt = this.host.modelRuntime;
    if (rt && wanted) {
      const options = rt
        .getProviders()
        .filter((p) => p.id.toLowerCase() === wanted || p.name.toLowerCase() === wanted)
        .flatMap((p) => [
          ...(p.auth.oauth !== undefined ? [{ id: p.id, type: "oauth" as const }] : []),
          ...(p.auth.apiKey !== undefined ? [{ id: p.id, type: "api_key" as const }] : []),
        ]);
      if (options.length === 1) {
        // The login runs its own prompt loop and reports through auth_done / auth_providers.
        void this.handleLogin(options[0]!.id, options[0]!.type, page);
        return;
      }
    }
    await this.pushAuthStatus({ open: true, page });
  }

  async handleRemoveApiKey(provider: string, page?: PageOrigin): Promise<void> {
    const rt = this.host.modelRuntime;
    if (!rt) return;
    // Don't let a login still in flight race the credential change.
    this.loginAbort?.abort();
    await this.withCredentialWatch(() => rt.logout(provider), page);
    void this.pushAuthStatus({ page });
  }

  /**
   * Map an `AuthPrompt` (pi-ai's unified login prompt) to a WebView/QuickPick
   * interaction and return the entered/selected string. Replaces the former
   * `onPrompt` / `onSelect` / `onManualCodeInput` callbacks.
   *
   * A dismissed prompt rejects with `AuthPromptCancelled` rather than returning
   * "": pi-ai's `AuthInteraction` contract is "Rejects on cancel/abort", and an
   * empty string would otherwise be persisted as the answer and let the rest of
   * a multi-step flow run on. `prompt.signal` fires when the flow resolves the
   * step out of band (a callback beating a manual-code paste), in which case the
   * overlay is dismissed and its pending input resolves null → same reject path.
   *
   * `allowEmpty` lets a text or secret prompt be submitted empty; the provider's login decides
   * what an empty value means (see `emptyInputAllowed`). Cancelling still rejects.
   *
   * A page's login asks in the session the page showed: a text or secret through the input dialog,
   * a select through the chat view's picker, since a page cannot reach a QuickPick.
   */
  private async handleAuthPrompt(
    prompt: AuthPrompt,
    run: LoginRun,
    loginSignal?: AbortSignal,
    allowEmpty = false,
  ): Promise<string> {
    // This prompt dies when either the flow resolves the step out of band
    // (`prompt.signal`, e.g. a callback beating a manual-code paste) or the whole
    // login is displaced (`loginSignal`). The host closes the dialog it minted
    // for us; nothing here dismisses by broadcast.
    const signal = anySignal(prompt.signal, loginSignal);
    if (signal?.aborted) throw new AuthPromptCancelled();

    if (prompt.type === "select") {
      if (run.page) {
        const picked = await this.host.selectViaWebView(
          "auth-method",
          prompt.message,
          prompt.options.map((o) => ({ id: o.id, label: o.label })),
          signal,
          run.page.sessionId,
        );
        if (picked == null) throw new AuthPromptCancelled();
        return picked;
      }
      // QuickPick is native UI, not a WebView overlay, so it is outside the
      // dismiss_dialog path — close it through its own handle instead, keeping
      // the same "only my flow's UI" discipline (a takeover no longer strands
      // the method picker of a multi-step provider). `createQuickPick` rather
      // than `showQuickPick` so the provider's `default` option can be the
      // active row while the options keep the provider's order.
      const picker = vscode.window.createQuickPick<vscode.QuickPickItem & { id: string }>();
      const items = prompt.options.map((o) => ({ label: o.label, id: o.id }));
      picker.items = items;
      picker.title = prompt.message;
      picker.placeholder = prompt.message;
      const preselected = items.find((item) => item.id === prompt.default);
      if (preselected) picker.activeItems = [preselected];
      let abort: (() => void) | undefined;
      try {
        // A promise settles once: the hide that follows an accept rejects an
        // already resolved promise, which is a no-op.
        return await new Promise<string>((resolve, reject) => {
          abort = () => reject(new AuthPromptCancelled());
          signal?.addEventListener("abort", abort, { once: true });
          picker.onDidAccept(() => {
            const picked = picker.selectedItems[0] ?? picker.activeItems[0];
            if (!picked) return;
            resolve(picked.id);
            picker.hide();
          });
          picker.onDidHide(abort);
          picker.show();
        });
      } finally {
        if (abort) signal?.removeEventListener("abort", abort);
        picker.dispose();
      }
    }
    if (prompt.type === "manual_code") {
      // Message and placeholder come from the provider (pi-ai fills in its own
      // port and callback path); hardcoding them here misdescribed every
      // provider whose loopback differs from the one that was hardcoded.
      const result = await this.host.inputViaWebView(
        prompt.message,
        prompt.placeholder,
        false,
        false,
        signal,
        run.page?.sessionId,
        undefined,
        run.authUrl === undefined ? undefined : { url: run.authUrl },
      );
      if (result == null) throw new AuthPromptCancelled();
      return result;
    }
    // text | secret — mask the input for secrets (API keys), which the panel's
    // former inline password box used to handle.
    const result = await this.host.inputViaWebView(
      prompt.message,
      prompt.placeholder,
      allowEmpty ? true : undefined,
      prompt.type === "secret",
      signal,
      run.page?.sessionId,
    );
    if (result == null) throw new AuthPromptCancelled();
    return result;
  }

  /**
   * Map an `AuthEvent` (pi-ai's unified login notification) to WebView events /
   * VS Code notifications. Replaces the former `onAuth` / `onDeviceCode` /
   * `onProgress` callbacks.
   *
   * For a page's login the URL is not opened here: `openHere` has the page offer it to the device
   * it runs on, and what VS Code would notify is a notice on the page.
   */
  private handleAuthEvent(event: AuthEvent, run: LoginRun): void {
    const page = run.page;
    const reply = (message: ViewBoundMsg): void => {
      if (page) this.host.postEvent({ to: "surface", surfaceId: page.surfaceId }, message);
      else this.host.postEvent({ to: "activeSurface" }, message);
    };
    switch (event.type) {
      case "auth_url": {
        const url = openableExternalUrl(event.url);
        reply({
          kind: "oauth_browser",
          url: event.url,
          instructions: event.instructions,
          ...(url === undefined ? { notOpened: true } : page ? { openHere: true } : {}),
        });
        if (page) {
          run.authUrl = url;
          if (url === undefined) this.noticeToPage(page, REFUSED_URL_TEXT);
        } else {
          // Also open the URL in the system browser.
          this.openLoginUrl(url);
        }
        break;
      }
      case "device_code": {
        const url = openableExternalUrl(event.verificationUri);
        // The browser opens and the code is copied only when the user chooses it, and only where the
        // provider has not turned that off (`openBrowserOnConfirm`, `copyCodeOnConfirm`: on unless false).
        // PARITY SOURCE: pi coding-agent `login-dialog.ts` `showDeviceCode` (v1.5.2, `:149-187`): the
        // flags default to true there too, and the action runs after the user confirms.
        const offerOpen = url !== undefined && event.openBrowserOnConfirm !== false;
        const offerCopy = event.copyCodeOnConfirm !== false;
        reply({
          kind: "oauth_browser",
          url: event.verificationUri,
          instructions: `Enter code: ${event.userCode}`,
          userCode: event.userCode,
          offerOpen,
          offerCopy,
          ...(url === undefined ? { notOpened: true } : page ? { openHere: true } : {}),
        });
        // A refused URL stays out of the notification; the chat panel shows it with the code.
        if (page) {
          if (url === undefined) this.noticeToPage(page, REFUSED_URL_TEXT);
        } else if (url !== undefined) {
          this.notifyDeviceCode(event.userCode, url, { open: offerOpen, copy: offerCopy });
        } else {
          this.openLoginUrl(undefined);
        }
        break;
      }
      case "progress":
        if (page) this.noticeToPage(page, event.message);
        else vscode.window.showInformationMessage(notificationText(event.message));
        break;
      case "info":
        this.notifyInfo(event.message, event.links, page);
        break;
    }
  }

  /**
   * The notification of a provider's `info` event: its message, then each link as `<label>: <url>`
   * (the form pi's own login dialog and `pi auth login` use). A link's URL is shown only once
   * `openableExternalUrl` accepted it. A refused link is reported without itself, as for a login URL
   * (`openLoginUrl`): one warning says a link was not shown, and the notification carries neither
   * its URL nor its label. The message and the labels pass through `notificationText` for a VS Code
   * notification; a page's notice is drawn as plain text.
   */
  private notifyInfo(
    message: string,
    links: readonly AuthInfoLink[] | undefined,
    page?: PageOrigin,
  ): void {
    const parts = [message];
    let refused = 0;
    for (const link of links ?? []) {
      const url = openableExternalUrl(link.url);
      if (url === undefined) {
        refused++;
        continue;
      }
      parts.push(
        typeof link.label === "string" && link.label !== "" ? `${link.label}: ${url}` : url,
      );
    }
    if (page) this.noticeToPage(page, parts.join(" "));
    else vscode.window.showInformationMessage(notificationText(parts.join(" ")));
    if (refused > 0) {
      if (page) this.noticeToPage(page, REFUSED_LINK_TEXT);
      else vscode.window.showWarningMessage(REFUSED_LINK_TEXT);
    }
  }

  /**
   * The notification of a device login: the code and the URL, with a button for each action the
   * provider allows. A button runs its action when pressed; the notification itself does neither.
   */
  private notifyDeviceCode(
    userCode: string,
    url: string,
    offer: { open: boolean; copy: boolean },
  ): void {
    const text = notificationText(`Device login — enter code ${userCode} at ${url}`);
    const buttons = [
      ...(offer.open ? [OPEN_BROWSER_LABEL] : []),
      ...(offer.copy ? [COPY_CODE_LABEL] : []),
    ];
    if (buttons.length === 0) {
      vscode.window.showInformationMessage(text);
      return;
    }
    void Promise.resolve(vscode.window.showInformationMessage(text, ...buttons)).then(
      (choice) => {
        if (choice === OPEN_BROWSER_LABEL) this.openLoginUrl(url);
        else if (choice === COPY_CODE_LABEL) void this.copyLoginCode(userCode);
      },
      () => {},
    );
  }

  private async copyLoginCode(userCode: string): Promise<void> {
    try {
      await vscode.env.clipboard.writeText(userCode);
      vscode.window.setStatusBarMessage("Login code copied to clipboard", 3000);
    } catch {
      vscode.window.showWarningMessage("Login: could not copy the code to the clipboard.");
    }
  }

  /**
   * Open a login flow's URL in the system browser: `url` is the provider's URL once
   * `openableExternalUrl` accepted it, else undefined. The URL comes from the provider (a server's
   * reply, or the OAuth flow of a provider an extension registered), so only http and https are
   * opened, as for a link in extension output and the MCP sign-in. A refused URL is reported without
   * itself: the chat panel shows it as plain text, marked as not opened.
   */
  private openLoginUrl(url: string | undefined): void {
    if (url === undefined) {
      vscode.window.showWarningMessage(REFUSED_URL_TEXT);
      return;
    }
    vscode.env.openExternal(vscode.Uri.parse(url));
  }

  async handleOAuthLogout(provider: string, page?: PageOrigin): Promise<void> {
    const rt = this.host.modelRuntime;
    if (!rt) return;
    // Don't let a login still in flight race the credential change.
    this.loginAbort?.abort();
    await this.withCredentialWatch(() => rt.logout(provider), page);
    void this.pushAuthStatus({ page });
  }

  // --------------------------------------------------------------------------
  // Inline model picker (sends model list to WebView)
  // --------------------------------------------------------------------------

  /** Inline model picker: core/model-picker.ts. These delegate so callers keep one entry point. */
  sendModelList(
    origin?: SurfaceId,
    intent: ModelCatalogIntent = "open",
    query?: string,
  ): Promise<void> {
    return this.modelPicker.sendModelList(origin, intent, query);
  }

  dropModelSurface(origin: SurfaceId): void {
    this.modelPicker.dropModelSurface(origin);
  }

  closeModelPicker(origin: SurfaceId, requestId: string): void {
    this.modelPicker.closeModelPicker(origin, requestId);
  }

  applyModelSelection(
    modelId: string,
    provider: string,
    origin: SurfaceId,
    requestId: string,
  ): Promise<void> {
    return this.modelPicker.applyModelSelection(modelId, provider, origin, requestId);
  }

  forgetVirtualModels(removed: readonly { provider: string; id: string }[]): void {
    this.modelPicker.forgetVirtualModels(removed);
  }

  refreshRemoteCatalog(): Promise<ModelCatalogStatus> {
    return this.modelPicker.refreshRemoteCatalog();
  }

  ensureAvailableModels(): Promise<any[]> {
    return this.modelPicker.ensureAvailableModels();
  }

  findAvailableModel(provider: string, id: string): any | undefined {
    return this.modelPicker.findAvailableModel(provider, id);
  }

  // --------------------------------------------------------------------------
  // Model selection commands (command palette; use QuickPick — global settings)
  // --------------------------------------------------------------------------

  async selectModel(): Promise<void> {
    await this.sendModelList();
  }

  getSettingsModels(): Promise<readonly Model<Api>[]> {
    return this.modelPicker.getSettingsModels();
  }

  findSettingsModel(provider: string, id: string): Model<Api> | undefined {
    return this.modelPicker.findSettingsModel(provider, id);
  }

  getSettingsClassifiers() {
    return this.modelPicker.getSettingsClassifiers();
  }

  private checkedSettingsModel(item: SettingsModelItem): any | undefined {
    const model = this.modelPicker.selectableModel(item.provider, item.modelId);
    if (!model) {
      vscode.window.showErrorMessage(
        `Failed to select model: "${item.provider} / ${item.modelId}" could not be resolved or is unavailable (not saved).`,
      );
    }
    return model;
  }

  private settingsItems(entries: ModelEntry[]): SettingsModelItem[] {
    return entries.map((model) => ({
      label: model.id,
      description: model.provider,
      detail: model.unavailable ? "Unavailable in current credentials" : undefined,
      modelId: model.id,
      provider: model.provider,
      unavailable: model.unavailable,
    }));
  }

  private updateSettingsPickers(status: ModelCatalogStatus): void {
    for (const update of this.settingsPickerUpdates) {
      update(status);
    }
  }

  /**
   * Unlike showQuickPick, this instance can update items without resetting search. With
   * `closeWhenEmpty`, a picker whose refreshed list holds no selectable row closes and resolves to
   * NO_SELECTABLE_MODEL instead of staying open and empty.
   */
  private async pickSettingsModel(placeholder: string): Promise<SettingsModelItem | undefined>;
  private async pickSettingsModel(
    placeholder: string,
    options: { closeWhenEmpty: true },
  ): Promise<SettingsPick>;
  private async pickSettingsModel(
    placeholder: string,
    options?: { closeWhenEmpty: true },
  ): Promise<SettingsPick> {
    const registry = this.host.modelRegistry;
    if (!registry) {
      vscode.window.showInformationMessage("No available models. Configure API keys first.");
      return undefined;
    }

    const saved = registry.getAvailable();
    if (saved.length === 0 && !this.host.modelRuntime) {
      vscode.window.showInformationMessage("No available models. Configure API keys first.");
      return undefined;
    }

    const picker = vscode.window.createQuickPick<SettingsModelItem>();
    picker.items = this.settingsItems(this.modelPicker.reconcileModelEntries(saved));
    picker.placeholder = placeholder;
    picker.title =
      MODEL_CATALOG_STATUS_TITLES[process.env[OFFLINE_ENV] !== undefined ? "offline" : "checking"];
    picker.matchOnDescription = true;
    picker.keepScrollPosition = true;
    picker.busy = process.env[OFFLINE_ENV] === undefined && !!this.host.modelRuntime;

    let settled = false;
    let updatePicker: (status: ModelCatalogStatus) => void;
    let finish!: (value: SettingsPick) => void;
    const result = new Promise<SettingsPick>((resolve) => {
      finish = resolve;
      picker.onDidAccept(() => {
        const picked = picker.selectedItems[0] ?? picker.activeItems[0];
        if (!picked || picked.unavailable) {
          return;
        }
        if (!this.modelPicker.selectableModel(picked.provider, picked.modelId)) {
          vscode.window.showErrorMessage(
            `Failed to select model: "${picked.provider} / ${picked.modelId}" is unavailable (not saved).`,
          );
          picker.hide();
          return;
        }
        settled = true;
        resolve(picked);
        picker.hide();
      });
      picker.onDidHide(() => {
        if (!settled) {
          settled = true;
          resolve(undefined);
        }
        this.settingsPickerUpdates.delete(updatePicker);
        picker.dispose();
      });
    });

    updatePicker = (status) => {
      if (settled) {
        return;
      }
      const active = picker.activeItems[0];
      const filter = picker.value;
      let entries: SettingsModelItem[];
      let shownStatus = status;
      let verified = true;
      try {
        // Local availability is readable regardless of the refresh outcome, so
        // every status reconciles rows (merging rows dropped from the current
        // snapshot as unavailable) — including error and cancelled.
        entries = this.settingsItems(
          this.modelPicker.reconcileModelEntries(registry.getAvailable()),
        );
      } catch {
        verified = false;
        shownStatus = "error";
        entries = picker.items.map((item) => ({
          ...item,
          unavailable: true,
          detail: "Availability not verified",
        }));
      }
      if (options?.closeWhenEmpty && verified && !entries.some((item) => !item.unavailable)) {
        settled = true;
        finish(NO_SELECTABLE_MODEL);
        picker.hide();
        return;
      }
      picker.items = entries;
      picker.value = filter;
      const match = entries.find(
        (item) => item.modelId === active?.modelId && item.provider === active?.provider,
      );
      picker.activeItems = match ? [match] : [];
      picker.title = MODEL_CATALOG_STATUS_TITLES[shownStatus];
      picker.busy = false;
    };
    this.settingsPickerUpdates.add(updatePicker);
    picker.show();
    void this.refreshRemoteCatalog().then(updatePicker);
    return result;
  }

  async selectShellReviewModel(): Promise<void> {
    try {
      await this.host.ensureSession();

      const picked = await this.pickSettingsModel("Select model for bash command review");
      if (!picked || !this.checkedSettingsModel(picked)) {
        return;
      }

      const config = vscode.workspace.getConfiguration("pi");
      await config.update(
        "workspaceSandbox.shellReviewProvider",
        picked.provider,
        vscode.ConfigurationTarget.Global,
      );
      await config.update(
        "workspaceSandbox.shellReviewModel",
        picked.modelId,
        vscode.ConfigurationTarget.Global,
      );

      vscode.window.showInformationMessage(
        `Shell review model set to: ${picked.provider} / ${picked.modelId}`,
      );
    } catch (e) {
      vscode.window.showErrorMessage(
        `Failed to select model: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  async selectDefaultModel(): Promise<void> {
    try {
      await this.host.ensureSession();

      const picked = await this.pickSettingsModel("Select default model");
      if (!picked || !this.checkedSettingsModel(picked)) {
        return;
      }

      const failure = await this.host.writeDefaultModel(picked.provider, picked.modelId);
      if (failure !== undefined) {
        vscode.window.showErrorMessage(`Failed to set the default model: ${failure}`);
        return;
      }

      vscode.window.showInformationMessage(
        `Default model set to: ${picked.provider} / ${picked.modelId}`,
      );
    } catch (e) {
      vscode.window.showErrorMessage(
        `Failed to select model: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  async selectRouterModel(): Promise<void> {
    try {
      await this.host.ensureSession();

      const picked = await this.pickSettingsModel("Select taskflow router model");
      if (!picked || !this.checkedSettingsModel(picked)) {
        return;
      }

      const config = vscode.workspace.getConfiguration("pi");
      await config.update(
        "taskflow.routerProvider",
        picked.provider,
        vscode.ConfigurationTarget.Global,
      );
      await config.update(
        "taskflow.routerModel",
        picked.modelId,
        vscode.ConfigurationTarget.Global,
      );

      vscode.window.showInformationMessage(
        `Taskflow router model set to: ${picked.provider} / ${picked.modelId}`,
      );
    } catch (e) {
      vscode.window.showErrorMessage(
        `Failed to select model: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  async selectChildSessionModel(levelArg: unknown): Promise<void> {
    try {
      // The level comes from the command URI on one specific settings row, so
      // it is untyped here and the picker never asks for it again.
      if (
        typeof levelArg !== "string" ||
        !(CHILD_SESSION_LEVELS as readonly string[]).includes(levelArg)
      ) {
        vscode.window.showErrorMessage(
          `Unknown child session level: ${String(levelArg)}. Expected one of ${CHILD_SESSION_LEVELS.join(", ")}.`,
        );
        return;
      }
      const level = levelArg as ChildSessionLevel;

      await this.host.ensureSession();

      const config = vscode.workspace.getConfiguration("pi");

      const modelPicked = await this.pickSettingsModel(
        `Select model for ${childSessionLevelLabel(level)}-level subagent`,
      );
      if (!modelPicked) {
        return;
      }
      const model = this.checkedSettingsModel(modelPicked);
      if (!model) {
        return;
      }

      // Thinking selection
      const supportedLevels = getSupportedThinkingLevels(model);
      const thinkingItems = [
        { label: "inherit", description: "Inherit from parent session", level: "inherit" },
        ...supportedLevels.map((l) => ({
          label: l,
          description: `Thinking level: ${l}`,
          level: l,
        })),
      ];

      const thinkingPicked = await vscode.window.showQuickPick(thinkingItems, {
        placeHolder: `Select thinking level for ${childSessionLevelLabel(level)}-level subagent`,
      });

      if (!thinkingPicked) return;

      // Save all three settings
      const [saveProviderKey, saveModelKey, saveThinkingKey] = getChildSessionModelKeys(level);
      await config.update(saveProviderKey, modelPicked.provider, vscode.ConfigurationTarget.Global);
      await config.update(saveModelKey, modelPicked.modelId, vscode.ConfigurationTarget.Global);
      await config.update(saveThinkingKey, thinkingPicked.level, vscode.ConfigurationTarget.Global);

      vscode.window.showInformationMessage(
        `${childSessionLevelLabel(level)}-level subagent model set to: ${modelPicked.provider} / ${modelPicked.modelId} (${thinkingPicked.level})`,
      );
    } catch (e) {
      vscode.window.showErrorMessage(
        `Failed to select model: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * One model pick for the setup command, with the thinking levels that model supports. Resolves to
   * "none" when no model is available (none registered, or none selectable once the catalog has
   * refreshed), so the caller can send the user to sign in, and to undefined when the pick was
   * dismissed. Nothing is saved here.
   */
  async pickModelForSetup(
    placeholder: string,
  ): Promise<{ provider: string; modelId: string; thinkingLevels: string[] } | "none" | undefined> {
    try {
      await this.host.ensureSession();
      const registry = this.host.modelRegistry;
      if (!registry || (registry.getAvailable().length === 0 && !this.host.modelRuntime)) {
        return "none";
      }
      const picked = await this.pickSettingsModel(placeholder, { closeWhenEmpty: true });
      if (picked === NO_SELECTABLE_MODEL) {
        return "none";
      }
      if (!picked) {
        return undefined;
      }
      const model = this.checkedSettingsModel(picked);
      if (!model) {
        return undefined;
      }
      return {
        provider: picked.provider,
        modelId: picked.modelId,
        thinkingLevels: [...getSupportedThinkingLevels(model)],
      };
    } catch (e) {
      vscode.window.showErrorMessage(
        `Failed to select model: ${e instanceof Error ? e.message : String(e)}`,
      );
      return undefined;
    }
  }

  /** Whether the setup command can offer this model: listed as available and resolvable. */
  async isModelAvailableForSetup(provider: string, modelId: string): Promise<boolean> {
    try {
      await this.host.ensureSession();
      return this.modelPicker.selectableModel(provider, modelId) !== undefined;
    } catch {
      return false;
    }
  }
}
