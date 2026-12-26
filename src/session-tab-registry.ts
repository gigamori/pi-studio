/**
 * SessionTabRegistry — single authority for parallel sessions and their tabs.
 *
 * Extracted from ChatPanelProvider (fix-design §5 Phase 5). Owns the session
 * registry (sessionId → SessionEntry), the active session id, the open-tab list,
 * and their persistence (workspaceState). Reaches the provider only through the
 * injected `SessionTabRegistryHost`; the provider supplies WebView push callbacks,
 * per-session UI context/subscriber/activation builders, and session-creation
 * material (session creation and close, cwd).
 *
 * Behavior note (Phase 5b, intentional): every entry-creation path now flows
 * through `createEntry`, which ALWAYS builds a `uiContext` via
 * `host.buildSessionUiContext`. Previously cold-loaded (handleTabSwitch) and
 * primary-switch-regenerated (reloadAllSessionsWithNewServices) entries carried
 * no uiContext and so skipped `bindExtensions` — the sole path that emits
 * session_start to extensions. Unifying it means those tabs now bind extensions
 * too, and the reload/dispose-all paths dispose the (now always present)
 * uiContext to avoid leaking pending overlay promises / components.
 */

import { platform } from "./core/platform.ts";
import {
  type AgentSession,
  type ExtensionCommandContextActions,
  type SessionStartEvent,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { TabInfo, ViewBoundMsg, WorktreeDisplay } from "./webview/protocol.ts";
import type { SessionStatus } from "./webview/session-status.ts";
import type { PostTarget } from "./chat-host.ts";
import type { PiStudioExtensionUIContext } from "./extension-ui-context.ts";
import { createSessionExtUiCache, type SessionExtUiCache } from "./ui-routing.ts";
import type { SessionEntry } from "./core/session-entry.ts";
import type { MementoLike } from "./core/transport.ts";
import * as nodeFs from "node:fs";
import { listSessionsUnion } from "./session-list.ts";
import type { SharedHostPolicy } from "./core/shared-host-policy.ts";
import type { OwnerCloseReason } from "./main-session-services.ts";

const TAB_STATE_KEY = "pi.openTabs.v1";
const TAB_ACTIVE_KEY = "pi.activeTabId.v1";

/**
 * Narrow host surface the registry needs from its composition root (the provider).
 * The registry does NOT extend HostBridge: it is itself the supplier of HostBridge's
 * `activeEntry` / `sessionRegistry` / `pushTabs`, so consuming HostBridge would be a
 * circular definition (design §3.2).
 */
export interface SessionTabRegistryHost {
  // WebView push (provider's postEvent / push* helpers). `target` is optional on
  // each (default {to:"activeSurface"}) so `init`'s repaint (U5, §4.2) can address
  // one surface without every existing caller having to name a target.
  postEvent(target: PostTarget, event: ViewBoundMsg): void;
  pushState(target?: PostTarget): void;
  pushMessages(target?: PostTarget): void;
  pushSystemPrompt(target?: PostTarget, sessionId?: string): void;
  pushCommandList(target?: PostTarget, sessionId?: string): void;
  restoreProjectFromState(sessionId: string, target: PostTarget): void;
  clearExtensionUiState(outgoing?: SessionExtUiCache, target?: PostTarget): void;
  replayExtensionUiState(target?: PostTarget): void;
  // Session-creation material. False until the first services build has succeeded.
  readonly servicesReady: boolean;
  readonly sessionCwd: string;
  readonly workspaceState: MementoLike;
  // The settings sessionDir (absolute), or undefined: read-only extra dir for session lookups.
  getConfiguredSessionDir(): string | undefined;
  readonly sharedHost?: SharedHostPolicy;
  // A file outside the shared host's session store that may still be opened: a copy the host made
  // to show read-only. Unset: none.
  viewOnlySessionFile?(file: string): boolean;
  // Every session the registry opens is created through the host, on services of its own,
  // which prepares the claude-agent-sdk Web tools before the session exists
  // (web-tools-host.ts). Called only while servicesReady.
  createSession(
    sessionManager: SessionManager,
    sessionStartEvent?: SessionStartEvent,
  ): Promise<AgentSession>;
  // End a session the registry drops: session_shutdown to its extensions (with `reason`, and
  // for a resume or a replacement by a new session the file it moves to), dispose, and the
  // release of its Web tools. Idempotent.
  closeSession(
    session: AgentSession,
    reason: OwnerCloseReason,
    targetSessionFile?: string,
  ): Promise<void>;
  // Per-session provider concepts injected into activateEntry (design §3.3)
  buildSessionUiContext(sessionId: string, uiCache: SessionExtUiCache): PiStudioExtensionUIContext;
  buildCommandContextActions(entry: SessionEntry): ExtensionCommandContextActions;
  createSessionSubscriber(entry: SessionEntry): (event: unknown) => void;
  onEntryActivated(entry: SessionEntry): void;
  registerProjectState?(sessionId: string): void;
  // Model resolution for restoreSettingsFromTab, used only for a session with no history
  // (avoids a controller→controller ref)
  resolveModel(provider: string, id: string): Promise<unknown | undefined>;
  // Last-tab-close respawn (D4)
  newSession(): Promise<void>;
  // Per-session provider-state GC aggregation point (10-review M2)
  dropSessionState(sessionId: string): void;
  // Send the sidebar the dialogs of `sessionId` still waiting for an answer, after the sidebar has
  // come to show that session (setActiveTab, after its snapshot).
  replayPendingDialogs?(sessionId: string): void;
  // Settle every dialog of `sessionId` as cancelled: its tab is closing or its entry retiring, so no
  // face will show the session again.
  settlePendingDialogs?(sessionId: string): void;
  // The state a tab of `sessionId` is marked with, sent with the tabs as `statuses`.
  sessionStatus?(sessionId: string): SessionStatus | undefined;
  // The worktree binding a tab of `sessionId` shows, sent with the tabs as `bindings`.
  worktreeDisplay?(sessionId: string): WorktreeDisplay | undefined;
  // Push a `session_renamed` update to an open Session Dashboard (delegates to
  // SessionDashboardController.notifySessionRenamed; no-op when the panel is closed).
  notifySessionRenamed(sessionPath: string, newName: string): void;
  // §3.3 呼び出し点 (c): retitle every live surface after the active tab changes (title
  // sync only — must not become a repaint path; the 6 repaint targets above are U6).
  syncSurfaceTitles(): void;
}

/** `teardownTab` throws an error raised after the close started; `closeTabAndWait` reports it. */
type DetachMode = "teardown" | "wait";

/**
 * What `detachTab` started: the session's close (wrapped, so awaiting `detachTab` does not wait for
 * it) and, in `wait` mode, the error raised after the close started.
 */
type Detached = { closing: Promise<void>; switchError?: unknown };

/** What `detachTabSteps` hands back to `detachTab`: how to end the active-swap mark it set, if any. */
type ActiveSwap = { end?: () => void };

/** The tab a window restores at startup and the saved tabs it keeps (`pickRestoreTarget`). */
export interface RestoreTarget {
  /** The tab whose session file the window's first session is opened from. */
  readonly tab: TabInfo;
  /** The file-backed saved tabs, `tab` among them. */
  readonly fileBacked: TabInfo[];
}

/**
 * Choose the tab a window restores at startup. Only file-backed tabs are restored: empty
 * (never-persisted) `/new` tabs are ephemeral and dropped, instead of wiping the whole window
 * when the active one happens to be empty or its file is missing (B1 #1b / spec
 * b1-empty-tab-discard). The target is the saved active tab if it is file-backed, else the first
 * file-backed tab; undefined when there is none.
 */
export function pickRestoreTarget(
  tabs: readonly TabInfo[],
  savedActiveTabId: string,
  fileExists: (path: string) => boolean,
): RestoreTarget | undefined {
  const fileBacked = tabs.filter((t) => t.sessionPath && fileExists(t.sessionPath));
  const tab = fileBacked.find((t) => t.tabId === savedActiveTabId) ?? fileBacked[0];
  return tab ? { tab, fileBacked } : undefined;
}

export class SessionTabRegistry {
  /** Registry of parallel sessions (sessionId → SessionEntry). */
  private readonly registry = new Map<string, SessionEntry>();
  /** Closes of the active tab in progress (`beginActiveSwap`), each until it has placed the next one. */
  private readonly activeSwaps = new Set<Promise<void>>();
  /** Active session ID (determines WebView display target). Written only via setActiveSessionIdInternal. */
  private _activeSessionId: string | undefined;
  /** Open tabs (persisted via workspaceState). */
  private openTabs: TabInfo[] = [];
  /** The tab `addCurrentSessionToTabs` is adding (see `whenTabsAdded`). */
  private pendingTabAdd: Promise<void> = Promise.resolve();
  /** Saved active tab id from previous window session (used for restore). */
  private savedActiveTabId = "";
  /**
   * Tab ids whose load-and-switch is in flight, to block re-entrant switches
   * (rev 3 / H-3, `04a-decision.md` option 1: keyed by `TabInfo.tabId`, the one
   * identity stable across a cold-load's sessionId rewrite — shared by
   * `handleTabSwitch` and `hydrateTab` so the two never double-load the same tab).
   */
  private readonly _switchInFlight = new Map<string, Promise<void>>();

  constructor(private readonly host: SessionTabRegistryHost) {
    this.openTabs = host.workspaceState.get<TabInfo[]>(TAB_STATE_KEY, []).map((t) => ({
      ...t,
      tabId: t.tabId || (require("crypto") as typeof import("crypto")).randomUUID(),
    }));
    this.savedActiveTabId = host.workspaceState.get<string>(TAB_ACTIVE_KEY, "");
  }

  // --------------------------------------------------------------------------
  // Public accessors (HostBridge supply source + read views)
  // --------------------------------------------------------------------------

  /** The live registry map (supplies HostBridge.sessionRegistry). */
  get sessionRegistry(): Map<string, SessionEntry> {
    return this.registry;
  }

  /** The active session entry (supplies HostBridge.activeEntry). */
  get activeEntry(): SessionEntry | undefined {
    return this._activeSessionId ? this.registry.get(this._activeSessionId) : undefined;
  }

  get activeSessionId(): string | undefined {
    return this._activeSessionId;
  }

  /** The active session (registry-local; equivalent to the provider's session getter). */
  private get activeSession(): AgentSession | undefined {
    return this.activeEntry?.session;
  }

  /** Read-only view of the open tabs. */
  get tabs(): readonly TabInfo[] {
    return this.openTabs;
  }

  /** Single write point for the active session id (design §3.4). */
  private setActiveSessionIdInternal(id: string | undefined): void {
    this._activeSessionId = id;
  }

  // --------------------------------------------------------------------------
  // Entry factory + activation (design §3.3 / §3.5)
  // --------------------------------------------------------------------------

  /**
   * Single factory for SessionEntry. ALWAYS builds a uiContext (Phase 5b uiContext
   * unification) so every entry's session receives session_start on bind.
   */
  createEntry(
    session: AgentSession,
    opts?: { tabId?: string; sessionPath?: string },
  ): SessionEntry {
    const entryUiCache = createSessionExtUiCache();
    this.host.registerProjectState?.(session.sessionId);
    return {
      session,
      tabId: opts?.tabId ?? (require("crypto") as typeof import("crypto")).randomUUID(),
      sessionId: session.sessionId,
      sessionPath: opts?.sessionPath ?? (session as any).sessionFile ?? "",
      unsubscribe: () => {},
      uiCache: entryUiCache,
      uiContext: this.host.buildSessionUiContext(session.sessionId, entryUiCache),
      turnFirstMutatingSeen: false,
      pendingTurnCheckpoint: undefined,
      currentTurnCheckpointId: undefined,
      streamingMessage: undefined,
      pendingToolCallIds: new Set<string>(),
      promptsInFlight: 0,
    };
  }

  /**
   * Behavior-preserving mechanical decomposition of the former activateSessionEntry:
   * unsubscribe → bind extensions → subscribe → per-session setup. Provider concepts
   * are injected as host callbacks. The `void ...bindExtensions(...)` is verbatim
   * fire-and-forget: this method is intentionally synchronous (do NOT await/async it,
   * or bind would complete before subscribe and change ordering — 10-review L2).
   */
  activateEntry(entry: SessionEntry): void {
    // Clean up previous subscription for this entry
    entry.unsubscribe?.();

    // Extension UI binding + command-context actions (session control).
    // Without commandContextActions the SDK leaves newSession/fork/navigateTree/
    // switchSession/reload/waitForIdle as no-ops, so extension commands such as
    // /handoff (ctx.newSession) silently fail to create a session.
    if (entry.uiContext) {
      void entry.session
        .bindExtensions({
          uiContext: entry.uiContext,
          // D4: pi-studio's WebView host is dialog-capable (like RPC mode), so bind
          // as "rpc" — otherwise mode defaults to "print" and ctx.hasUI is false,
          // disabling dialog-gated extension UI. Confirmed at Phase 4 E2E.
          mode: "rpc",
          commandContextActions: this.host.buildCommandContextActions(entry),
        })
        .then(() => {
          // bindExtensions is the only site that awaits resources_discover
          // (core agent-session.ts extendResourcesFromExtensions), which is what
          // populates resourceLoader with extension-provided skills (llm-wiki,
          // taskflow). Since this call is deliberately not awaited above (would
          // break subscribe ordering — 10-review L2), any pushCommandList() that
          // runs synchronously after activateEntry always snapshots the catalog
          // BEFORE those skills are registered. Re-push once bind actually
          // finishes so the command palette picks them up. Addressed to the
          // bound entry's own session (sessionIfShown — no open face is normal
          // for a background bind), not the entry that happens to be active
          // when this microtask runs.
          if (this.registry.get(entry.sessionId) !== entry) return;
          this.host.pushCommandList(
            { to: "sessionIfShown", sessionId: entry.sessionId },
            entry.sessionId,
          );
        })
        .catch((err: unknown) => {
          console.error("[session-tab-registry] bindExtensions failed:", err);
        });
    }

    // Subscribe to events
    entry.unsubscribe = entry.session.subscribe(this.host.createSessionSubscriber(entry));

    // Per-session setup (todolist restore, checkpoint refresh)
    this.host.onEntryActivated(entry);
  }

  /**
   * Register `session` (or the current active session, for in-place tree navigation)
   * into the registry and make it the active session.
   */
  activateSession(session?: AgentSession): void {
    const s = session ?? this.activeSession;
    if (!s) return;
    const sessionId = s.sessionId;

    if (!this.registry.has(sessionId)) {
      this.registry.set(sessionId, this.createEntry(s));
    }

    this.setActiveSessionIdInternal(sessionId);
    this.activateEntry(this.registry.get(sessionId)!);
    this.host.restoreProjectFromState(sessionId, { to: "session", sessionId });
  }

  /**
   * Register a session as a new tab + registry entry, then activate it. Used for
   * freshly-created sessions (/new, fork) and file-loaded sessions whose path has
   * no open tab yet (extension switchSession, openSourceSession, the tree picker,
   * import; see activateLoadedSession). Unlike activateSession this
   * unconditionally `registry.set`s a new entry — the caller must ensure the
   * session is not already registered.
   */
  registerNewTab(session: AgentSession, opts?: { sessionPath?: string }): void {
    const sessionPath = opts?.sessionPath ?? (session as any).sessionFile ?? "";
    const entry = this.createEntry(session, { sessionPath });
    this.openTabs.push({
      tabId: entry.tabId,
      sessionId: session.sessionId,
      sessionPath,
      name: `Session ${this.openTabs.length + 1}`,
    });
    void this.saveTabs();
    this.registry.set(session.sessionId, entry);
    this.setActiveTab(session.sessionId); // active id を先に設定（+ view swap）
    this.activateEntry(entry); // onEntryActivated が新 active を見る
  }

  // --------------------------------------------------------------------------
  // Reload-path API (provider-retained reload methods operate via these)
  // --------------------------------------------------------------------------

  /** Unsubscribe + dispose uiContext + drop the entry, returning it. Caller disposes the session. */
  takeEntry(sessionId: string): SessionEntry | undefined {
    const entry = this.registry.get(sessionId);
    if (!entry) return undefined;
    entry.unsubscribe?.();
    entry.uiContext?.dispose();
    this.registry.delete(sessionId);
    return entry;
  }

  /**
   * Retire the registry entry for `sessionId` WITHOUT touching the tab list: abort an
   * in-flight run, unsubscribe, dispose the uiContext, drop the registry entry, and GC
   * per-session provider state. Used when a tab is repurposed onto a new session
   * (/resume replaceTabSession) so the replaced session's entry does not leak. Same
   * cleanup as teardownTab minus tab removal / active-switch. The retired session is closed
   * through the host with reason `resume` (`targetSessionFile`: the file the tab moved to);
   * its services are its own, so the other tabs are not affected. Not awaited. No-op when
   * the entry is absent or is the currently-active session (never retire the live entry),
   * including when it became active again or was already retired while the abort was pending.
   */
  async retireEntry(sessionId: string, targetSessionFile?: string): Promise<void> {
    if (sessionId === this._activeSessionId) return;
    const entry = this.registry.get(sessionId);
    if (!entry) return;
    // Before the abort: a dialog with no signal (the auto-checkpoint confirm) would otherwise
    // wait for an answer no face can give while the abort waits for the run.
    this.host.settlePendingDialogs?.(sessionId);
    if (entry.session.isStreaming) {
      try {
        await entry.session.abort();
      } catch {
        /* best-effort */
      }
    }
    // Re-check after the await: messages are handled concurrently, so the entry may
    // have been re-activated (or retired by another call) while the abort was pending.
    if (sessionId === this._activeSessionId || this.registry.get(sessionId) !== entry) return;
    entry.unsubscribe();
    entry.uiContext?.dispose();
    this.registry.delete(sessionId);
    void this.host.closeSession(entry.session, "resume", targetSessionFile);
    this.host.dropSessionState(sessionId);
  }

  /**
   * Retire the background tab of a session that `ctx.newSession({ withSession })` replaced, and
   * close the session with reason `new` (`targetSessionFile`: the new session's file). The same
   * cleanup as `teardownTab` minus the switch to the next tab: the new session is already active.
   * Unlike `teardownTab` and `retireEntry`, the returned promise settles only when the close has
   * finished (`session_shutdown`, dispose, Web tools release), so the caller knows the old session
   * has shut down. Aborts an in-flight run first. Settles at once, closing nothing, when the tab is
   * the active one (the live entry is never retired) or is gone already (a concurrent teardown
   * took it). Callers move the faces that show the session before this, because dropping the
   * session's state closes the faces still pointing at it.
   */
  async closeReplacedTab(sessionId: string, targetSessionFile?: string): Promise<void> {
    if (sessionId === this._activeSessionId) return;
    const tab = this.openTabs.find((t) => t.sessionId === sessionId);
    const entry = this.registry.get(sessionId);
    if (!tab || !entry) return;
    // Before the abort, as in teardownTab: nothing shows the replaced session any more.
    this.host.settlePendingDialogs?.(sessionId);
    if (entry.session.isStreaming) {
      try {
        await entry.session.abort();
      } catch {
        /* best-effort */
      }
    }
    // Messages are handled concurrently: re-check what the abort await may have changed.
    if (
      sessionId === this._activeSessionId ||
      !this.openTabs.includes(tab) ||
      this.registry.get(sessionId) !== entry
    ) {
      return;
    }
    entry.unsubscribe();
    entry.uiContext?.dispose();
    this.registry.delete(sessionId);
    const closing = this.host.closeSession(entry.session, "new", targetSessionFile);
    this.host.dropSessionState(sessionId);
    this.openTabs.splice(this.openTabs.indexOf(tab), 1);
    this.pushTabs();
    await Promise.all([closing, this.saveTabs()]);
  }

  /**
   * Close the session that `ctx.newSession({ withSession })` replaced when the host kept its
   * registry entry but no tab shows it any more (the web host puts the new session on the same tab
   * and retires the caller once idle), with reason `new` (`targetSessionFile`: the new session's
   * file). The same cleanup as `retireEntry` (abort an in-flight run, re-check after the await,
   * unsubscribe, dispose the uiContext, drop the entry, GC the per-session state), but the returned
   * promise settles only when the close has finished (`session_shutdown`, dispose, Web tools
   * release), as in `closeReplacedTab`. The tab list is not touched. Settles at once, closing
   * nothing, when the session is the active one (the live entry is never retired) or has no entry
   * (already retired). Callers move the faces that show the session before this, because dropping
   * the session's state closes the faces still pointing at it.
   */
  async closeReplacedEntry(sessionId: string, targetSessionFile?: string): Promise<void> {
    if (sessionId === this._activeSessionId) return;
    const entry = this.registry.get(sessionId);
    if (!entry) return;
    // Before the abort, as in retireEntry: nothing shows the replaced session any more.
    this.host.settlePendingDialogs?.(sessionId);
    if (entry.session.isStreaming) {
      try {
        await entry.session.abort();
      } catch {
        /* best-effort */
      }
    }
    // Messages are handled concurrently: re-check what the abort await may have changed.
    if (sessionId === this._activeSessionId || this.registry.get(sessionId) !== entry) return;
    entry.unsubscribe();
    entry.uiContext?.dispose();
    this.registry.delete(sessionId);
    const closing = this.host.closeSession(entry.session, "new", targetSessionFile);
    this.host.dropSessionState(sessionId);
    await closing;
  }

  /** Insert a factory-made entry and activate it. */
  adoptEntry(entry: SessionEntry): void {
    this.registry.set(entry.sessionId, entry);
    this.activateEntry(entry);
  }

  /** Re-point every tab that referenced `oldSessionId` to `newSessionId`. */
  retargetTabs(oldSessionId: string, newSessionId: string): void {
    if (oldSessionId === newSessionId) return;
    let changed = false;
    for (const tab of this.openTabs) {
      if (tab.sessionId === oldSessionId) {
        tab.sessionId = newSessionId;
        changed = true;
      }
    }
    if (changed) void this.saveTabs();
  }

  /**
   * Set the active session id and re-activate its entry, after entries were replaced
   * through `takeEntry` / `adoptEntry`. The provider no longer calls it: a primary-root
   * switch regenerates each tab through `regenerateSessionWithNewServices`, which
   * activates the active tab itself. A window reload does not come here either: startup
   * activates its first session through activateSession.
   */
  reactivate(sessionId: string | undefined): void {
    this.setActiveSessionIdInternal(sessionId);
    if (sessionId && this.registry.has(sessionId)) {
      this.activateEntry(this.registry.get(sessionId)!);
    }
    if (sessionId) {
      this.host.restoreProjectFromState(sessionId, { to: "session", sessionId });
    }
  }

  // --------------------------------------------------------------------------
  // Session open / switch
  // --------------------------------------------------------------------------

  /**
   * Open a session from a JSONL path services-direct (no tab/registry side effects).
   * Callers handle tab placement and call `activateSession(session)` with the result.
   * `sessionStartEvent` is the `session_start` event the session is created with (a resume names its
   * reason and the file it replaces); without one the session starts as a plain startup.
   */
  private openSessionManager(file: string): SessionManager {
    const shared = this.host.sharedHost;
    if (shared && !shared.ownsSessionPath(file) && !this.host.viewOnlySessionFile?.(file)) {
      throw new Error("Session is not in the shared host's session store.");
    }
    return SessionManager.open(file, shared?.sessionsDir, this.host.sessionCwd);
  }

  async openSessionFromPath(
    path: string,
    sessionStartEvent?: SessionStartEvent,
  ): Promise<AgentSession | undefined> {
    if (!this.host.servicesReady) return undefined;
    try {
      const sm = this.openSessionManager(path);
      return await this.host.createSession(sm, sessionStartEvent);
    } catch (e) {
      platform().ui.notify(
        "warning",
        `Failed to open session: ${e instanceof Error ? e.message : String(e)}`,
      );
      return undefined;
    }
  }

  async handleTabSwitch(sessionId: string, sessionPath: string): Promise<void> {
    if (!this.host.servicesReady) return;

    // Case 1: Already the active tab
    if (this._activeSessionId === sessionId) return;

    // Save outgoing tab settings
    this.saveSettingsToCurrentTab();

    // If session already in registry, just display-switch. The tab's saved model and thinking
    // level are not applied: the session has its own, and setModel on a session with a wait for
    // a usage limit would cancel that wait (usage-limit-resume `model_select`, source `set`).
    if (this.registry.has(sessionId)) {
      this.setActiveTab(sessionId);
      return;
    }

    // Re-entrancy guard, keyed by TabInfo.tabId (rev 3 / H-3, 04a-decision.md
    // option 1). A concurrent switch to the same not-yet-loaded tab would
    // otherwise create a second instance and double-subscribe (B1 #4); sharing
    // the guard with hydrateTab closes the same race against restore hydration.
    // A sessionId with no owning tab (tab closed elsewhere, or mid-rewrite —
    // design §3.2) never creates a session: warn and drop instead of falling
    // back to sessionId as a second guard namespace.
    const tabId = this.openTabs.find((t) => t.sessionId === sessionId)?.tabId;
    if (!tabId) {
      console.warn(
        `[session-tab-registry] handleTabSwitch: no tab owns session ${sessionId}; dropping`,
      );
      return;
    }

    const inFlight = this._switchInFlight.get(tabId);
    if (inFlight) {
      // Swallow a rejection from the in-flight load — success/failure is judged
      // by re-entering at the top, not by this wait.
      await inFlight.catch(() => {});
      // Re-read the tab: the in-flight load may have rewritten its sessionId
      // (the SessionManager.create branch, below). Re-enter with the CURRENT
      // sessionId, not the caller's now-stale one, so the registry.has() guard
      // above catches it.
      const tab = this.openTabs.find((t) => t.tabId === tabId);
      if (!tab) return;
      return this.handleTabSwitch(tab.sessionId, tab.sessionPath);
    }

    const promise = this.loadSessionForTabSwitch(tabId, sessionId, sessionPath);
    this._switchInFlight.set(tabId, promise);
    try {
      await promise;
    } finally {
      this._switchInFlight.delete(tabId);
    }
  }

  /**
   * Cold-load body of handleTabSwitch (rev 3 / H-3 extraction, behavior-preserving):
   * resolve the session path, guard against a missing file, load the session, and
   * activate it. Returned as its own promise so `_switchInFlight` can hold it — the
   * promise must not settle before `setActiveTab` below runs, or a caller awaiting
   * the in-flight load would re-read the tab before its sessionId is rewritten.
   * If the tab is closed while the session is loading, the loaded session is
   * discarded: it is never registered, bound or made active, and is closed.
   */
  private async loadSessionForTabSwitch(
    tabId: string,
    sessionId: string,
    sessionPath: string,
  ): Promise<void> {
    // Resolve session path if missing
    let path = sessionPath;
    if (!path) {
      const resolved = await this.getSessionPathById(sessionId);
      if (resolved) {
        path = resolved;
        const tab = this.openTabs.find((t) => t.sessionId === sessionId);
        if (tab) {
          tab.sessionPath = path;
          void this.saveTabs();
        }
      }
    }

    if (!this.host.servicesReady) return;

    // Switch-time guard: the tab's session file may have been removed externally.
    // SessionManager.open does NOT throw on a missing file (it returns an empty
    // session), which would silently open a blank tab. Surface it and drop the
    // dead tab instead (B1 #4-4).
    if (path && !nodeFs.existsSync(path)) {
      platform().ui.notify("warning", `Session file not found; closing tab.\n${path}`);
      this.openTabs = this.openTabs.filter((t) => t.sessionId !== sessionId);
      void this.saveTabs();
      this.pushTabs();
      return;
    }

    // Load unregistered session into registry
    const sm = path
      ? this.openSessionManager(path)
      : SessionManager.create(this.host.sessionCwd, this.host.sharedHost?.sessionsDir);
    const session = await this.host.createSession(sm);

    // Looked up by tabId: the sessionId may have been rewritten while loading. A
    // missing tab means it was closed during the load.
    const targetTab = this.openTabs.find((t) => t.tabId === tabId);
    if (!targetTab) {
      void this.host.closeSession(session, "quit");
      return;
    }
    const entry = this.createEntry(session, { tabId: targetTab.tabId, sessionPath: path });
    this.registry.set(session.sessionId, entry);
    this.activateEntry(entry);

    targetTab.sessionId = session.sessionId;
    void this.saveTabs();
    // A session with history restores its model and thinking level from its file (createSession),
    // which the tab's saved values must not override; only a session with none takes them.
    if (session.messages.length === 0) await this.restoreSettingsFromTab(targetTab, session);
    // The tab may have been closed while its saved model was being restored.
    if (this.registry.get(session.sessionId) !== entry) return;

    this.setActiveTab(session.sessionId);
  }

  /**
   * Hydrate a restored tab's session into the registry WITHOUT changing which
   * session is active (P4 §3.2 / §8.3 U-P3). Built on `adoptEntry`, which
   * registers + activates an entry but calls neither `setActiveTab` nor
   * `setActiveSessionIdInternal` — the existing primitive for "activation that
   * doesn't move the active session" (design §0.3-3). Shares `_switchInFlight`
   * with `handleTabSwitch` (keyed by tabId) so a restore-time hydrate and a
   * user's tab click racing the same tab cannot both load it.
   *
   * Returns the (possibly rewritten) sessionId on success, `undefined` when the
   * tab does not exist, has no session file, or the file is missing.
   */
  async hydrateTab(tabId: string): Promise<string | undefined> {
    const tab = this.openTabs.find((t) => t.tabId === tabId);
    if (!tab) return undefined;
    if (this.registry.has(tab.sessionId)) return tab.sessionId;
    if (!tab.sessionPath || !nodeFs.existsSync(tab.sessionPath)) return undefined;

    const inFlight = this._switchInFlight.get(tabId);
    if (inFlight) {
      await inFlight.catch(() => {});
      // Re-read: a concurrent handleTabSwitch may have hydrated this same tab
      // and rewritten its sessionId while we waited.
      return this.registry.has(tab.sessionId) ? tab.sessionId : undefined;
    }

    const promise = this.loadSessionForHydrate(tab);
    this._switchInFlight.set(tabId, promise);
    try {
      await promise;
    } finally {
      this._switchInFlight.delete(tabId);
    }
    return this.registry.has(tab.sessionId) ? tab.sessionId : undefined;
  }

  /**
   * Open session file `info` in a tab of its own without changing which session is active (the
   * browser's start URL): a new tab at the end of the strip, loaded like a restored tab through
   * `hydrateTab`. A session that already has a tab (by id or by path) gets that tab instead. A
   * session that is registered but has no tab yet (a resume adds the tab once its path is resolved)
   * gets the tab the resume adds, never a second load. Returns the tab's id, or `undefined` when the
   * session could not be loaded; the tab added for it is then closed again through `teardownTab`,
   * which also handles the user having switched to it while it loaded.
   */
  async openTabInBackground(info: {
    id: string;
    path: string;
    name?: string;
    firstMessage: string;
  }): Promise<string | undefined> {
    const loadedTab = async (tab: TabInfo): Promise<string | undefined> =>
      (await this.hydrateTab(tab.tabId)) === undefined ? undefined : tab.tabId;

    const existing =
      this.openTabs.find((t) => t.sessionId === info.id) ?? this.findOpenTabByPath(info.path);
    if (existing) return loadedTab(existing);
    if (this.registry.has(info.id)) {
      await this.whenTabsAdded();
      const added = this.openTabs.find((t) => t.sessionId === info.id);
      return added ? loadedTab(added) : undefined;
    }

    const maxLen = platform().config.getConfiguration("pi").get<number>("tabNameMaxLength") ?? 10;
    const tab: TabInfo = {
      tabId: (require("crypto") as typeof import("crypto")).randomUUID(),
      sessionId: info.id,
      sessionPath: info.path,
      name:
        info.name ??
        (info.firstMessage
          ? info.firstMessage.slice(0, maxLen)
          : `Session ${this.openTabs.length + 1}`),
    };
    this.openTabs.push(tab);
    void this.saveTabs();
    this.pushTabs();
    if ((await this.hydrateTab(tab.tabId)) !== undefined) return tab.tabId;
    if (this.openTabs.includes(tab)) await this.teardownTab(tab.sessionId);
    return undefined;
  }

  /**
   * Cold-load body of hydrateTab, mirroring handleTabSwitch's create-side effects.
   * A session with no history takes the tab's saved model and thinking level before it is
   * registered, so a tab closed while the saved model is resolved never has them set on a session
   * that was already torn down. A tab closed while its session was loading or its saved model was
   * being applied registers nothing and closes the session.
   */
  private async loadSessionForHydrate(tab: TabInfo): Promise<void> {
    const session = await this.openSessionFromPath(tab.sessionPath);
    if (!session) return;
    if (!this.openTabs.some((t) => t.tabId === tab.tabId)) {
      void this.host.closeSession(session, "quit");
      return;
    }
    if (session.messages.length === 0) {
      try {
        await this.restoreSettingsFromTab(tab, session);
      } catch (err) {
        console.warn("[session-tab-registry] hydrateTab: could not apply the saved model:", err);
      }
      if (!this.openTabs.some((t) => t.tabId === tab.tabId)) {
        void this.host.closeSession(session, "quit");
        return;
      }
    }
    const entry = this.createEntry(session, { tabId: tab.tabId, sessionPath: tab.sessionPath });
    this.adoptEntry(entry);
    tab.sessionId = session.sessionId;
    void this.saveTabs();
  }

  /**
   * Close a tab (tab "×" / tab_close, the sending browser face's browser_close_tab, or the
   * sending editor face's close_session).
   */
  async handleTabClose(sessionId: string): Promise<void> {
    await this.teardownTab(sessionId);
  }

  /**
   * Tab teardown shared by handleTabClose (tab "×" / tab_close, or browser_close_tab /
   * close_session for the sending face's session) and dashboardDelete (deleting an open session).
   * Runs `detachTab` and settles without waiting for the session's close (session_shutdown,
   * dispose, Web tools release). Rejects when a step of the teardown throws.
   */
  async teardownTab(sessionId: string): Promise<void> {
    await this.detachTab(sessionId, "teardown");
  }

  /**
   * Tab teardown for a caller that must know the session has shut down before it goes on
   * (`/remove` deletes the session's files afterwards). The same `detachTab` as
   * `teardownTab`, so the next tab is chosen the same way, but it closes nothing and changes
   * nothing when the session has no registry entry (a rebuild took it) or the entry changed during
   * the abort: `{ closed: false }`. Otherwise it settles `{ closed: true }` once the close has
   * finished, which is after the switch to the next tab. An error thrown after the close started
   * (dropping the session's state, saving the tabs, the switch) does not stop the wait; it is
   * returned as `switchError`, and the tab is removed even when dropping the state failed. Rejects
   * only when a step before the close started throws, with the session not closed.
   */
  async closeTabAndWait(
    sessionId: string,
  ): Promise<{ closed: false } | { closed: true; switchError?: unknown }> {
    const detached = await this.detachTab(sessionId, "wait");
    if (detached === false) return { closed: false };
    await detached.closing;
    return "switchError" in detached
      ? { closed: true, switchError: detached.switchError }
      : { closed: true };
  }

  /**
   * Body of `teardownTab` and `closeTabAndWait`. Aborts an in-flight run, unsubscribes, drops the
   * registry entry + per-session state, removes the tab, then either switches to the next tab,
   * spawns a fresh session when none remain (D4), or just re-pushes when a background tab was
   * removed. When the switch does not land because the next tab was removed in the meantime
   * (closed while loading, or its session file vanished), it moves on to the tab that took its
   * place.
   * The closed session is closed through the host with reason `quit` (session_shutdown, dispose,
   * Web tools release). Its services are its own, so the other tabs are not affected. The close's
   * promise is returned wrapped in an object (`closing`), so awaiting this method does not wait
   * for the close; `closeTabAndWait` awaits it, `teardownTab` does not.
   * The tab is tracked by identity across the abort await: a concurrent teardown that removed it
   * meanwhile turns this call into a no-op (`false`), and shifted indices are re-found.
   * In `wait` mode it returns `false` before changing anything when the session has no entry, or
   * when the entry was replaced during the abort; an error thrown after the close started is
   * returned as `switchError`. A `dropSessionState` error leaves the remaining steps running;
   * any later error skips the steps after it. In `teardown` mode such an error is thrown.
   */
  private async detachTab(sessionId: string, mode: DetachMode): Promise<Detached | false> {
    const swap: ActiveSwap = {};
    try {
      return await this.detachTabSteps(sessionId, mode, swap);
    } finally {
      swap.end?.();
    }
  }

  /**
   * The steps of `detachTab`. When the entry removed is the active one, `swap.end` is set from that
   * point (`beginActiveSwap`), and `detachTab` calls it however these steps end.
   */
  private async detachTabSteps(
    sessionId: string,
    mode: DetachMode,
    swap: ActiveSwap,
  ): Promise<Detached | false> {
    const idx = this.openTabs.findIndex((t) => t.sessionId === sessionId);
    if (idx < 0) return false;
    const tab = this.openTabs[idx]!;
    const entry = this.registry.get(sessionId);
    // The caller deletes the session's files once the close has finished: a session it cannot
    // close (no entry) must not be torn down halfway.
    if (mode === "wait" && !entry) return false;
    // The session's questions settle as cancelled before the abort: one with no signal (the
    // auto-checkpoint confirm) would otherwise keep waiting, and the abort could wait on it.
    this.host.settlePendingDialogs?.(sessionId);

    let closing: Promise<void> = Promise.resolve();
    if (entry) {
      // Abort any in-flight agent run before discarding the session. Closing a
      // streaming tab without aborting would orphan a running agent loop that
      // keeps consuming tokens / mutating files and could raise dialogs on an
      // unrelated tab (and mis-attribute checkpoints). See review finding Q.
      if (entry.session.isStreaming) {
        try {
          await entry.session.abort();
        } catch {
          /* best-effort */
        }
      }
      // Messages are handled concurrently: while the abort was pending, another
      // teardown may have removed this tab (and its entry) or shifted its index.
      if (!this.openTabs.includes(tab)) return false;
      // A rebuild may have taken the entry during the abort (takeEntry).
      if (mode === "wait" && this.registry.get(sessionId) !== entry) return false;
      entry.unsubscribe();
      entry.uiContext?.dispose();
      if (this._activeSessionId === sessionId) swap.end = this.beginActiveSwap();
      this.registry.delete(sessionId);
      closing = this.host.closeSession(entry.session, "quit");
    }

    // The close has started: from here on, `wait` mode reports an error instead of throwing.
    // A failed `dropSessionState` does not stop `wait` mode: its caller deletes the session's
    // files, so the tab must still leave the tab list. The first error is the one returned.
    let dropFailure: { error: unknown } | undefined;
    try {
      // Drop per-session provider state (e.g. custom system prompt) so it cannot leak
      // into a later session that happens to reuse the id (D3 state GC — 10-review M2).
      try {
        this.host.dropSessionState(sessionId);
      } catch (err) {
        if (mode === "teardown") throw err;
        dropFailure = { error: err };
      }

      const at = this.openTabs.indexOf(tab);
      this.openTabs.splice(at, 1);
      await this.saveTabs();

      if (this._activeSessionId === sessionId) {
        for (;;) {
          const nextTab = this.openTabs[Math.min(at, this.openTabs.length - 1)];
          if (!nextTab) {
            this.setActiveSessionIdInternal(undefined);
            await this.host.newSession();
            break;
          }
          await this.handleTabSwitch(nextTab.sessionId, nextTab.sessionPath);
          // Retry only when the switch did not land AND that tab is gone. A tab that
          // is still open yet could not be switched to (e.g. no session services)
          // would fail the same way again.
          if (this._activeSessionId !== sessionId || this.openTabs.includes(nextTab)) break;
        }
      } else {
        this.pushTabs();
      }
    } catch (err) {
      if (mode === "teardown") throw err;
      return { closing, switchError: dropFailure ? dropFailure.error : err };
    }
    return dropFailure ? { closing, switchError: dropFailure.error } : { closing };
  }

  /**
   * Registers that the active tab's entry has been removed and the next active session is not in
   * place yet; the returned function ends it. Until then `activeEntry` is undefined without the
   * window being without a session.
   */
  private beginActiveSwap(): () => void {
    let settle!: () => void;
    const swap = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.activeSwaps.add(swap);
    return () => {
      this.activeSwaps.delete(swap);
      settle();
    };
  }

  /** Whether a close of the active tab is between removing its entry and placing the next one. */
  get activeSwapInProgress(): boolean {
    return this.activeSwaps.size > 0;
  }

  /**
   * Settles once no close of the active tab is between removing its entry and placing the next
   * active session (a switch to the next tab, or a new session when it was the last one). Right
   * away when none is. It ends on a failure too: the active session may still be missing then.
   */
  async whenActiveSwapSettled(): Promise<void> {
    while (this.activeSwaps.size > 0) await Promise.all([...this.activeSwaps]);
  }

  /**
   * Close every registered entry (panel close) with reason `quit`: the registry is emptied at
   * once, and the returned promise settles when every session has been aborted and closed.
   * Callers MUST disable the WebView first (M1).
   */
  disposeAll(): Promise<void> {
    const entries = [...this.registry.values()];
    this.registry.clear();
    return Promise.all(
      entries.map(async (entry) => {
        this.host.dropSessionState(entry.sessionId);
        entry.unsubscribe();
        entry.uiContext?.dispose();
        if (entry.session.isStreaming) await entry.session.abort().catch(() => {});
        await this.host.closeSession(entry.session, "quit");
      }),
    ).then(() => {});
  }

  // --------------------------------------------------------------------------
  // Tab management
  // --------------------------------------------------------------------------

  /** Find an open tab whose session file matches `sessionPath` (normalized; case-insensitive on Windows). */
  findOpenTabByPath(sessionPath: string): TabInfo | undefined {
    if (!sessionPath) return undefined;
    const np = require("node:path") as typeof import("node:path");
    const norm = (p: string): string => {
      const r = np.resolve(p);
      return process.platform === "win32" ? r.toLowerCase() : r;
    };
    const target = norm(sessionPath);
    return this.openTabs.find((t) => t.sessionPath !== "" && norm(t.sessionPath) === target);
  }

  /** Switch the active tab and update the WebView. */
  private setActiveTab(sessionId: string): void {
    if (this._activeSessionId === sessionId) return;
    const outgoing = this.activeEntry?.uiCache;
    this.setActiveSessionIdInternal(sessionId);
    void this.saveTabs();
    // Repaint targets the switched-to session (U6, §4.4), not the surface that
    // triggered the switch — the tab click that changed the global active session
    // must not overwrite the clicked surface's own (different) session content.
    // `pushTabs` now defaults to {to:"allSurfaces"} (D-1, §6): every face's tab
    // strip must show the new active tab. A background surface no longer risks
    // its own session content being clobbered, because the webview side
    // (tabs.ts's handleTabs) only runs restoreTabState when ITS OWN displayed
    // session changed, not merely because a `tabs` message arrived.
    const target: PostTarget = { to: "session", sessionId };
    this.host.clearExtensionUiState(outgoing, target);
    this.host.replayExtensionUiState(target);
    // Tell the WebView to snapshot the OUTGOING tab's view-state (scroll/draft)
    // before the incoming history/snapshot mutate the DOM — otherwise the save
    // captured the new session's values and polluted the previous tab (B1 #7).
    this.host.postEvent(target, { kind: "save_tab_view" });
    this.host.pushMessages(target);
    this.host.pushState(target);
    // After the snapshot: the webview shows a dialog only while it shows the dialog's session.
    this.host.replayPendingDialogs?.(sessionId);
    this.pushTabs();
    this.host.pushSystemPrompt(target, sessionId);
    this.host.restoreProjectFromState(sessionId, target);
    this.host.syncSurfaceTitles();
  }

  /** Look up a session file path by session id (for "Open session" routing). */
  async getSessionPathById(sessionId: string): Promise<string | null> {
    const cwd = this.host.sessionCwd;
    if (!cwd || !sessionId) return null;
    try {
      const shared = this.host.sharedHost;
      const list = shared
        ? (await SessionManager.list(cwd, shared.sessionsDir)).filter((item) =>
            shared.ownsSessionPath(item.path),
          )
        : await listSessionsUnion(cwd, this.host.getConfiguredSessionDir());
      const found = list.find((s) => s.id === sessionId);
      return found?.path ?? null;
    } catch {
      return null;
    }
  }

  /** Ensure the current session appears in the open-tabs list. */
  addCurrentSessionToTabs(): void {
    const session = this.activeSession;
    if (!session) return;
    const id = session.sessionId;
    if (this.openTabs.some((t) => t.sessionId === id)) return;
    // sessionFile is private on SessionManager — resolve via list() instead.
    const name = session.sessionName ?? `Session ${this.openTabs.length + 1}`;
    const added = this.getSessionPathById(id).then((resolvedPath) => {
      // Re-check after async — another call may have already added this session.
      if (this.openTabs.some((t) => t.sessionId === id)) return;
      this.openTabs.push({
        tabId: (require("crypto") as typeof import("crypto")).randomUUID(),
        sessionId: id,
        sessionPath: resolvedPath ?? "",
        name,
      });
      void this.saveTabs();
      this.pushTabs();
    });
    this.pendingTabAdd = added.catch(() => {});
  }

  /**
   * Settles once the tab `addCurrentSessionToTabs` adds last is in the list (it is added after
   * the session's path is resolved, so it is not there when that call returns).
   */
  whenTabsAdded(): Promise<void> {
    return this.pendingTabAdd;
  }

  /** Update the display name of the tab that holds `session`, whether or not it is the active one. */
  syncTabName(session: AgentSession): void {
    const tab = this.openTabs.find((t) => t.sessionId === session.sessionId);
    if (tab) {
      const newName =
        session.sessionName ??
        (tab.userNamed ? tab.name : this.deriveTabName(session, this.openTabs.indexOf(tab)));
      if (tab.name !== newName) {
        tab.name = newName;
        void this.saveTabs();
        this.pushTabs();
        this.host.syncSurfaceTitles();
      }
    }
  }

  /** Replace the tab that held `prevSessionId` with the current session (in-place). */
  replaceTabSession(prevSessionId: string | undefined): void {
    const session = this.activeSession;
    if (!session) return;
    const tab = prevSessionId
      ? this.openTabs.find((t) => t.sessionId === prevSessionId)
      : undefined;
    if (tab) {
      tab.sessionId = session.sessionId;
      tab.sessionPath = "";
      tab.name =
        session.sessionName ??
        (tab.userNamed ? tab.name : this.deriveTabName(session, this.openTabs.indexOf(tab)));
      // Resolve the path asynchronously and back-fill.
      this.getSessionPathById(session.sessionId).then((p) => {
        if (p) {
          tab.sessionPath = p;
          void this.saveTabs();
        }
      });
      void this.saveTabs();
    } else {
      this.addCurrentSessionToTabs();
    }
  }

  /** Derive a display name for a tab whose session has no explicit name. */
  private deriveTabName(session: { messages: unknown[] }, tabIndex: number): string {
    const maxLen = platform().config.getConfiguration("pi").get<number>("tabNameMaxLength") ?? 10;
    const userMsg = (session.messages as any[]).find((m: any) => m.role === "user");
    if (userMsg) {
      const c = userMsg.content;
      const text =
        typeof c === "string"
          ? c
          : Array.isArray(c)
            ? c
                .filter((b: any) => b.type === "text")
                .map((b: any) => b.text)
                .join(" ")
            : "";
      if (text) return text.slice(0, maxLen);
    }
    return `Session ${tabIndex + 1}`;
  }

  /**
   * Update the display name of a tab from an explicit user rename (tab_rename).
   * Marks it user-named so name-derivation never re-derives over it (B1 #C-b), and
   * persists the name so the Session Dashboard reflects it:
   *  - Hydrated session (active or previously switched → live in the registry):
   *    `setSessionName` unconditionally (B1 #C-a revised). For an empty, never-
   *    persisted tab the SDK's no-assistant guard drops the disk write, so no
   *    orphan file is created — the session_info flushes with the first message.
   *  - Un-hydrated tab (restored but not switched this window → no live session):
   *    persist directly to the existing file, mirroring dashboardRename.
   * After a persist that lands on an existing file, notify an open dashboard so its
   * list updates in place (the tab rename path previously sent no such notice).
   */
  renameTabFromUser(sessionId: string, name: string): void {
    const newName = name?.trim();
    if (!newName) return;
    const tab = this.openTabs.find((t) => t.sessionId === sessionId);
    if (tab) {
      tab.name = newName;
      tab.userNamed = true;
      this.host.syncSurfaceTitles();
    }
    const target =
      this.activeSession?.sessionId === sessionId
        ? this.activeSession
        : this.registry.get(sessionId)?.session;
    // Path of the on-disk file the rename persisted to, if any; drives the notify.
    let persistedPath: string | undefined;
    if (target) {
      target.setSessionName(newName);
      const targetFile = (target as any)?.sessionFile as string | undefined;
      if (targetFile && nodeFs.existsSync(targetFile)) persistedPath = targetFile;
    } else if (tab?.sessionPath && nodeFs.existsSync(tab.sessionPath)) {
      // No live session in the registry: open the file just to append the name.
      // Fail-visible on error (parity with dashboardRename) and skip the notify.
      try {
        const sm = this.openSessionManager(tab.sessionPath);
        sm.appendSessionInfo(newName);
        persistedPath = tab.sessionPath;
      } catch (e) {
        platform().ui.notify(
          "warning",
          `Rename failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    void this.saveTabs();
    this.pushTabs();
    this.host.pushState();
    if (persistedPath) this.host.notifySessionRenamed(persistedPath, newName);
  }

  /** The tab this window restores at startup, from the tabs saved by the previous one. */
  restoreTarget(): RestoreTarget | undefined {
    return pickRestoreTarget(this.openTabs, this.savedActiveTabId, nodeFs.existsSync);
  }

  /**
   * Settle the tab list on the window's first session, which the provider has created and
   * activated: opened from `target`'s session file (`restoreTarget`), or, when there was no
   * target or it could not be opened, a fresh session (`target` undefined). Restored: the target
   * tab points at the session and only the file-backed tabs are kept; the non-active survivors
   * lazily restore from their sessionPath on switch (handleTabSwitch). Fresh: the window starts
   * over with the session's one tab.
   */
  restoreTabsOrInit(session: AgentSession, target: RestoreTarget | undefined): void {
    if (target) {
      const { tab } = target;
      tab.sessionId = session.sessionId;
      tab.name =
        session.sessionName ??
        (tab.userNamed ? tab.name : this.deriveTabName(session, this.openTabs.indexOf(tab)));
      this.openTabs = target.fileBacked;
      void this.saveTabs();
      return;
    }
    this.openTabs = [];
    this.addCurrentSessionToTabs();
  }

  async saveTabs(): Promise<void> {
    // Backfill sessionPath for tabs whose session has since acquired a file
    // (a fresh startup tab and `/new` tabs start with sessionPath ""). Without this,
    // pickRestoreTarget's file-backed filter discards every tab on restart,
    // dropping the whole window.
    for (const tab of this.openTabs) {
      if (!tab.sessionPath) {
        const file = (this.registry.get(tab.sessionId)?.session as any)?.sessionFile;
        if (file) tab.sessionPath = file;
      }
    }
    const activeTab = this.openTabs.find((t) => t.sessionId === this.activeSession?.sessionId);
    await this.host.workspaceState.update(TAB_STATE_KEY, this.openTabs);
    await this.host.workspaceState.update(TAB_ACTIVE_KEY, activeTab?.tabId ?? "");
  }

  pushTabs(target: PostTarget = { to: "allSurfaces" }): void {
    const activeSessionId = this._activeSessionId;
    const activeTab = this.openTabs.find((t) => t.sessionId === activeSessionId);
    // The states go in their own field, never on `openTabs`, which is saved to the workspace.
    const statuses: Record<string, SessionStatus> = {};
    for (const tab of this.openTabs) {
      const status = this.host.sessionStatus?.(tab.sessionId);
      if (status) statuses[tab.sessionId] = status;
    }
    const bindings: Record<string, WorktreeDisplay> = {};
    for (const tab of this.openTabs) {
      const display = this.host.worktreeDisplay?.(tab.sessionId);
      if (display) bindings[tab.sessionId] = display;
    }
    this.host.postEvent(target, {
      kind: "tabs",
      tabs: this.openTabs,
      activeTabId: activeTab?.tabId ?? "",
      ...(Object.keys(statuses).length > 0 ? { statuses } : {}),
      ...(Object.keys(bindings).length > 0 ? { bindings } : {}),
    });
  }

  /** Save current session's model and thinking level to its tab entry. */
  saveSettingsToCurrentTab(): void {
    const session = this.activeSession;
    if (session) {
      this.saveSettingsForSession(session);
    }
  }

  /** Persist a model change to its owning tab even if another tab became active. */
  saveSettingsForSession(session: AgentSession): void {
    const tab = this.openTabs.find((t) => t.sessionId === session.sessionId);
    if (!tab) return;
    const m = session.model as any;
    (tab as any).model = m ? { provider: m.provider, id: m.id } : undefined;
    (tab as any).thinkingLevel = session.thinkingLevel;
  }

  /**
   * Restore model and thinking level from a tab entry to the *target* session. Called only for a
   * session with no history (`loadSessionForTabSwitch`, `loadSessionForHydrate`): a session with
   * history keeps its own.
   *
   * The session must be passed explicitly: during a tab switch this runs BEFORE
   * setActiveTab(), so the active session still points at the OUTGOING tab. Reading
   * the active session here would clobber the outgoing session's model/thinking with
   * the incoming tab's values — the cross-session swap in review finding S3/K+O.
   */
  private async restoreSettingsFromTab(tab: TabInfo, session: AgentSession): Promise<void> {
    if (!session) return;
    const savedModel = (tab as any).model as { provider: string; id: string } | undefined;
    if (savedModel) {
      const model = await this.host.resolveModel(savedModel.provider, savedModel.id);
      if (model) await session.setModel(model as any);
    }
    const savedThinking = (tab as any).thinkingLevel as string | undefined;
    if (savedThinking) {
      session.setThinkingLevel(savedThinking as any);
    }
  }
}
