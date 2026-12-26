/**
 * Central routing policy for `ViewBoundMsg` events emitted through a per-session
 * extension bridge.
 *
 * A per-session bridge (see `buildSessionUiContext` in chat-panel-provider) must
 * decide, for every outbound message kind, three things at once:
 *   - should the message be written into that session's UI-state cache (so it can
 *     be replayed when a face showing that session initialises)?
 *   - should it be posted to every surface that shows the session (whether or not
 *     that session is the active one), or to a single surface that shows the
 *     session (and which one)?
 *   - if it is dropped because no surface shows the session, is that expected
 *     (cached state, replayed later) or an anomaly worth surfacing?
 *
 * Historically these three decisions were spread across an un-exhaustive `switch`
 * (cache) and an inline `sessionId === activeSessionId` gate (post), with no
 * signal on drop. A kind that nobody classified silently fell through to the
 * worst behavior: never cached, gated out, dropped without a trace.
 *
 * This module makes the classification a single exhaustive table. `UI_ROUTING`
 * is `satisfies Record<ViewBoundMsg["kind"], UiRoutingClass>`, so adding a new
 * kind to the protocol fails typecheck until its routing class is declared here.
 */

import type { ViewBoundMsg, WidgetPlacement } from "./webview/protocol.ts";

// ── Per-session extension UI state cache ─────────────────────────────────────

/** A widget as the cache keeps it: its lines and where it was asked to be drawn. */
export interface ExtWidgetState {
  lines: string[];
  placement?: WidgetPlacement;
}

/** Per-session extension UI state cache. */
export interface SessionExtUiCache {
  extStatus: Map<string, string>;
  extWorkingMessage: string | undefined;
  extWidgets: Map<string, ExtWidgetState>;
  extHeader: string[] | null;
  extFooter: string[] | null;
  extEditorComponent: string[] | null;
  gitBranch: string | undefined;
}

export function createSessionExtUiCache(): SessionExtUiCache {
  return {
    extStatus: new Map(),
    extWorkingMessage: undefined,
    extWidgets: new Map(),
    extHeader: null,
    extFooter: null,
    extEditorComponent: null,
    gitBranch: undefined,
  };
}

// ── Routing classification ───────────────────────────────────────────────────

/** How a per-session bridge routes a `ViewBoundMsg`. */
export type UiRoutingClass =
  // Per-session UI state: written to the session's cache and posted to every face
  // that shows the session, active or not. The cache is replayed when such a face
  // initialises, so a drop while no face shows the session is expected and not
  // warned.
  | "session-state"
  // Text for an input: posted to ONE surface that shows the posting session, never
  // cached. The surface the running command came from wins while it shows the
  // session (so `/handoff` fills the face it was typed on, now showing the new
  // session); otherwise the `active-only` choice. Dropped with a warn when no
  // surface shows the session: the text must not land in another session's input.
  | "origin-face"
  // Meaningful only on a surface that shows its own session: posted to one such
  // surface, whether or not the session is the active one; dropped WITH a warn
  // (never silently) when no surface shows it — a drop here is an anomaly, not
  // cached state waiting to be replayed.
  | "active-only";

/**
 * Exhaustive routing class for every `ViewBoundMsg` kind. The
 * `satisfies Record<ViewBoundMsg["kind"], UiRoutingClass>` constraint forces a
 * decision for each new kind at compile time.
 *
 * Note: most `active-only` kinds are posted through the provider's own
 * `postEvent` (which never gates) rather than a per-session bridge, so their
 * classification here is a safe default — if such a kind ever traverses a bridge,
 * it goes to a surface showing the session and a drop is surfaced.
 */
export const UI_ROUTING = {
  // ── session-state: cached + posted to the shown faces (the 6 kinds cacheSessionState handles) ──
  ext_status: "session-state",
  ext_working_message: "session-state",
  ext_widget: "session-state",
  ext_header: "session-state",
  ext_footer: "session-state",
  ext_editor_component: "session-state",

  // ── origin-face: posted to the origin face, else one face, showing the posting session ──
  inject_text: "origin-face",

  // ── active-only: everything else ──
  // AgentLifecycle
  run_start: "active-only",
  run_end: "active-only",
  turn_begin: "active-only",
  turn_done: "active-only",
  chunk_start: "active-only",
  chunk_delta: "active-only",
  chunk_end: "active-only",
  tool_begin: "active-only",
  tool_delta: "active-only",
  tool_done: "active-only",
  // State
  snapshot: "active-only",
  history: "active-only",
  tool_checkpoint_map: "active-only",
  fault: "active-only",
  notice: "active-only",
  files_card: "active-only",
  session_up: "active-only",
  composer_transition: "active-only",
  composer_rejected: "active-only",
  write_lock: "active-only",
  write_refused: "active-only",
  // Tab
  tabs: "active-only",
  session_statuses: "active-only",
  session_bindings: "active-only",
  save_tab_view: "active-only",
  // Editor (minus inject_text)
  relay_key: "active-only",
  cmd_catalog: "active-only",
  open_cmd_menu: "active-only",
  file_results: "active-only",
  cmd_arg_results: "active-only",
  queue_state: "active-only",
  compose_request: "active-only",
  ui_config: "active-only",
  // Picker
  model_catalog: "active-only",
  item_list: "active-only",
  confirm: "active-only",
  ask_user: "active-only",
  dismiss_dialog: "active-only",
  input: "active-only",
  info: "active-only",
  markdown_doc: "active-only",
  file_preview: "active-only",
  diff_view: "active-only",
  // Auth
  auth_providers: "active-only",
  oauth_browser: "active-only",
  auth_done: "active-only",
  // Tree
  tree_data: "active-only",
  tree_refresh: "active-only",
  tree_navigate_result: "active-only",
  tree_summary_progress: "active-only",
  tree_summary_complete: "active-only",
  tree_summary_cancelled: "active-only",
  tree_summary_failed: "active-only",
  tree_label_updated: "active-only",
  show_branch_summary: "active-only",
  tree_close: "active-only",
  // Extension (minus the 7 session-state kinds)
  ext_custom_open: "active-only",
  ext_custom_update: "active-only",
  ext_custom_close: "active-only",
  system_prompt: "active-only",
  // Project
  project_list: "active-only",
  project_created: "active-only",
  // Tools
  tool_list: "active-only",
  // Providers
  providers_list: "active-only",
  models_dev_catalog: "active-only",
  models_dev_models: "active-only",
  models_dev_preview: "active-only",
  models_dev_result: "active-only",
  // Settings
  settings_state: "active-only",
  settings_write_result: "active-only",
  model_thinking_state: "active-only",
  model_thinking_result: "active-only",
  decision_server_check_result: "active-only",
} as const satisfies Record<ViewBoundMsg["kind"], UiRoutingClass>;

// ── Cache write (session-state kinds only) ───────────────────────────────────

/** Kinds classified `session-state` in `UI_ROUTING`. */
type SessionStateKind = {
  [K in keyof typeof UI_ROUTING]: (typeof UI_ROUTING)[K] extends "session-state" ? K : never;
}[keyof typeof UI_ROUTING];

type SessionStateMsg = Extract<ViewBoundMsg, { kind: SessionStateKind }>;

function assertNever(x: never): never {
  throw new Error(`Unhandled session-state kind: ${JSON.stringify(x)}`);
}

/**
 * Apply a session-state message to a cache. Exhaustive over `SessionStateMsg`:
 * classifying a new kind as `session-state` in `UI_ROUTING` without adding its
 * case here is a compile error (via `assertNever`).
 */
function cacheSessionState(event: SessionStateMsg, cache: SessionExtUiCache): void {
  switch (event.kind) {
    case "ext_status":
      if (event.text === undefined) cache.extStatus.delete(event.key);
      else cache.extStatus.set(event.key, event.text);
      return;
    case "ext_working_message":
      cache.extWorkingMessage = event.message;
      return;
    case "ext_widget":
      if (event.lines === undefined) cache.extWidgets.delete(event.key);
      else {
        cache.extWidgets.set(event.key, {
          lines: event.lines,
          ...(event.placement !== undefined ? { placement: event.placement } : {}),
        });
      }
      return;
    case "ext_header":
      cache.extHeader = event.lines;
      return;
    case "ext_footer":
      cache.extFooter = event.lines;
      return;
    case "ext_editor_component":
      cache.extEditorComponent = event.lines;
      return;
    default:
      return assertNever(event);
  }
}

/** Write a `ViewBoundMsg` into a cache iff it is a `session-state` kind. */
export function cacheExtensionUiStateInto(event: ViewBoundMsg, cache: SessionExtUiCache): void {
  if (UI_ROUTING[event.kind] !== "session-state") return;
  cacheSessionState(event as SessionStateMsg, cache);
}

// ── Dispatch ─────────────────────────────────────────────────────────────────

export interface SessionEventSink {
  /** The posting session's UI-state cache. */
  cache: SessionExtUiCache;
  /**
   * The surface the running command came from, when it shows the posting session now
   * (`origin-face`). Undefined for work that did not start from a surface's command.
   */
  resolveOriginSurface(): string | undefined;
  /**
   * Post a `session-state` message to every face that shows the posting session:
   * the sidebar while that session is the active one, its editor faces, and its
   * browser pages. Zero such faces is normal — the cache replays when one attaches.
   */
  postToShown(msg: ViewBoundMsg): void;
  /** The surface an `active-only` message goes to: one showing the posting session, if any. */
  resolveShownSurface(): string | undefined;
  /**
   * Whether that surface shows the posting session now. False for a surface that is
   * gone. A custom overlay is visible only while the surface it is pinned to does.
   */
  displays(surfaceId: string): boolean;
  /** Post the message to one specific surface. */
  postTo(surfaceId: string, msg: ViewBoundMsg): void;
  /** Surface an anomalous drop (e.g. to the console). */
  warn(text: string): void;
}

function overlayIdOf(msg: ViewBoundMsg): string | undefined {
  return msg.kind === "ext_custom_open" ||
    msg.kind === "ext_custom_update" ||
    msg.kind === "ext_custom_close"
    ? msg.overlayId
    : undefined;
}

/** The overlay lookups and hand-overs the dispatcher carries next to the function itself. */
export interface SessionEventDispatcherOverlays {
  /**
   * Read-only: the overlay ids currently pinned to a surface (never an overlay whose
   * pin was released). It never releases a pin: the close that resolving an overlay
   * emits must still reach the pinned surface (or be dropped there if it is gone),
   * and that close is what removes the entry.
   */
  overlaysPinnedTo(surfaceId: string): string[];
  /**
   * A surface that has just come to show the session asks whether to draw the overlay.
   * It pins the overlay there and answers true, unless another surface the overlay is
   * pinned to shows the session now (it is drawn there; the pin stays and the answer
   * is false). Pinned to that same surface, released, or unknown: pins and answers true.
   */
  claimOverlay(overlayId: string, surfaceId: string): boolean;
  /**
   * Release every overlay pinned to the surface (the pin becomes null, the overlay stays
   * open and held). Returns their ids. Whether the surface shows the session is not looked at.
   */
  releaseOverlaysOn(surfaceId: string): string[];
  /** True for an overlay that is open but not visible: released, or its surface shows another session. */
  isHeld(overlayId: string): boolean;
}

/**
 * Build the per-session bridge dispatcher. One dispatcher per session entry; the
 * returned function is used as the bridge's `postEvent`.
 *
 * `active-only` messages go to a surface that shows the posting session, which
 * need not be the active session. `origin-face` messages go to the origin surface
 * when it shows the posting session, else to the same surface `active-only` would
 * pick; they are never pinned or cached. An overlay is pinned to the surface its
 * `ext_custom_open` went to, so its updates and its close follow it even when
 * focus moves to another surface showing the same session; the entry is removed
 * by the close. A pinned surface that shows another session hides the overlay: its
 * updates are held (nothing is sent, the component keeps the state) until the
 * overlay is claimed again; its close still goes to the pinned surface. A pin
 * released by `releaseOverlaysOn` is null: the overlay is held with no surface.
 *
 * Warn dedup: an `active-only` or `origin-face` drop (no surface shows the session) warns at most
 * once per kind for this dispatcher's lifetime (i.e. once per (session, kind)).
 * Without this, a session holding an animating custom overlay with no surface
 * would warn on every `ext_custom_update` render tick. No reset on
 * re-activation: one warn per session×kind is enough to surface the anomaly, and
 * resetting would couple this pure module to activation events.
 */
export function createSessionEventDispatcher(
  sink: SessionEventSink,
): ((msg: ViewBoundMsg) => void) & SessionEventDispatcherOverlays {
  const warnedKinds = new Set<ViewBoundMsg["kind"]>();
  const overlaySurfaces = new Map<string, string | null>();
  const heldSaid = new Set<string>();
  const warnDrop = (kind: ViewBoundMsg["kind"]): void => {
    if (warnedKinds.has(kind)) return;
    warnedKinds.add(kind);
    sink.warn(`[ui-routing] dropped '${kind}': no surface shows its session`);
  };
  const dispatch = (msg: ViewBoundMsg): void => {
    cacheExtensionUiStateInto(msg, sink.cache);
    switch (UI_ROUTING[msg.kind]) {
      case "origin-face": {
        const surfaceId = sink.resolveOriginSurface() ?? sink.resolveShownSurface();
        if (surfaceId === undefined) {
          warnDrop(msg.kind);
          return;
        }
        sink.postTo(surfaceId, msg);
        return;
      }
      case "session-state":
        sink.postToShown(msg);
        return;
      case "active-only": {
        const overlayId = overlayIdOf(msg);
        const known = overlayId !== undefined && overlaySurfaces.has(overlayId);
        if (overlayId === undefined || !known) {
          const surfaceId = sink.resolveShownSurface();
          if (surfaceId === undefined) {
            warnDrop(msg.kind);
            return;
          }
          sink.postTo(surfaceId, msg);
          if (msg.kind === "ext_custom_open") overlaySurfaces.set(msg.overlayId, surfaceId);
          return;
        }
        const pinned = overlaySurfaces.get(overlayId) ?? null;
        if (msg.kind === "ext_custom_close") {
          overlaySurfaces.delete(overlayId);
          heldSaid.delete(overlayId);
          if (pinned !== null) sink.postTo(pinned, msg);
          return;
        }
        if (msg.kind === "ext_custom_update" && (pinned === null || !sink.displays(pinned))) {
          if (!heldSaid.has(overlayId)) {
            heldSaid.add(overlayId);
            console.log(
              `[ui-routing] holding overlay ${overlayId}: its surface shows another session`,
            );
          }
          return;
        }
        if (pinned === null) return;
        heldSaid.delete(overlayId);
        sink.postTo(pinned, msg);
        return;
      }
    }
  };
  const overlays: SessionEventDispatcherOverlays = {
    overlaysPinnedTo(surfaceId: string): string[] {
      const ids: string[] = [];
      for (const [overlayId, pinnedSurface] of overlaySurfaces) {
        if (pinnedSurface === surfaceId) ids.push(overlayId);
      }
      return ids;
    },
    claimOverlay(overlayId: string, surfaceId: string): boolean {
      const pinned = overlaySurfaces.get(overlayId);
      if (
        pinned !== undefined &&
        pinned !== null &&
        pinned !== surfaceId &&
        sink.displays(pinned)
      ) {
        return false;
      }
      overlaySurfaces.set(overlayId, surfaceId);
      heldSaid.delete(overlayId);
      return true;
    },
    releaseOverlaysOn(surfaceId: string): string[] {
      const released: string[] = [];
      for (const [overlayId, pinnedSurface] of overlaySurfaces) {
        if (pinnedSurface !== surfaceId) continue;
        overlaySurfaces.set(overlayId, null);
        released.push(overlayId);
      }
      return released;
    },
    isHeld(overlayId: string): boolean {
      if (!overlaySurfaces.has(overlayId)) return false;
      const pinned = overlaySurfaces.get(overlayId) ?? null;
      return pinned === null || !sink.displays(pinned);
    },
  };
  return Object.assign(dispatch, overlays);
}
