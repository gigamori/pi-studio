/**
 * Narrow host abstraction (Phase 0 of the ChatPanelProvider split).
 *
 * `HostBridge` is the minimal surface that future extracted controllers
 * (checkpoint / dashboard / auth-model / tabs, etc.) use to reach the WebView
 * host, instead of holding a reference to the whole `ChatPanelProvider`.
 *
 * `ChatPanelProvider` stays the composition root: it implements this surface
 * against itself and injects the bridge into the controllers it creates.
 *
 * The shape is intentionally cut along the ISSUE-014 "WebView host abstraction"
 * line (a host adapter that can back either a WebviewView or a WebviewPanel),
 * so that later work can swap the concrete host without touching controllers.
 *
 * Phase 0 introduces the interface and the wiring only — no behavior changes and
 * no methods are moved out of `ChatPanelProvider` yet.
 */

import type { ViewBoundMsg } from "./webview/protocol.ts";
import type { PostTarget } from "./chat-host.ts";
import type { SessionEntry } from "./core/session-entry.ts";
import type { MementoLike } from "./core/transport.ts";

export interface HostBridge {
  /** Post a message to the WebView (also caches extension-UI state). */
  postEvent(target: PostTarget, event: ViewBoundMsg): void;

  /** The currently active session entry, or undefined when none is active. */
  readonly activeEntry: SessionEntry | undefined;

  /** Read-only access to the parallel-session registry (sessionId -> entry). */
  readonly sessionRegistry: ReadonlyMap<string, SessionEntry>;

  /** Workspace-scoped persistent state (tabs, checkpoints, etc.). */
  readonly workspaceState: MementoLike;

  /** Push the full session state snapshot to the WebView. */
  pushState(): void;

  /** Push the current session's message list to the WebView. */
  pushMessages(): void;

  /** Push the open-tabs list to the WebView. */
  pushTabs(): void;
}
