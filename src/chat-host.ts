/**
 * WebView host abstraction for the Pi Chat Panel (ISSUE-014, "move" approach;
 * superseded by the P2 multi-panel co-residence model below).
 *
 * `ChatPanelProvider` originally held a `vscode.WebviewView` directly, which ties
 * the chat to the Activity Bar sidebar. `ChatHost` is the narrow surface the
 * provider actually uses to reach its backing WebView, so the same provider can be
 * driven by either a sidebar `WebviewView` or an editor-area `WebviewPanel`.
 *
 * P2: the provider now attaches/detaches hosts via `attachSurface` /
 * `detachSurface` (renamed from `attachHost` / `detachHost`), and keeps a
 * record — `ChatSurface` — per live host in `this.surfaces`. Sidebar stays
 * singular (at most one live sidebar surface), but editor is now N: multiple
 * editor `ChatHost`s can be attached at once, one per session opened into the
 * editor area. Sidebar and editor surfaces coexist and can display the same
 * session simultaneously — this is no longer the "move" model's "sidebar OR
 * editor, never both."
 *
 * The factories are pure: they wrap a concrete host object and never touch provider
 * state, so they are unit-testable with fake webview objects.
 */

import type * as vscode from "vscode";
import type { SurfaceId } from "./webview/protocol.ts";

export interface ChatHost {
  /** Which VS Code surface backs this host. */
  readonly kind: "sidebar" | "editor";
  /** The backing WebView (message channel + HTML sink). */
  readonly webview: vscode.Webview;
  /** Set the surface's title (sidebar view title / editor tab title). */
  setTitle(title: string): void;
  /** Bring the surface into view (reveal the sidebar view / focus the editor panel). */
  reveal(): void;
  /** Subscribe to the surface being disposed (view hidden-destroyed / panel closed). */
  onDidDispose(listener: () => void): vscode.Disposable;
}

/**
 * ViewBoundMsg の宛先。
 * P1 では面は常に 1 つなので 3 変種はすべて同じ surface へ解決するが、
 * 「どういう意図で送っているか」をサイトごとに記録するのが P1 の成果物。
 * `allSurfaces` は U6（P2）で追加。switch の網羅性検査が追加漏れを構造的に防ぐ仕掛けとしてのみ
 * 存在し、P2 での利用者はゼロ（`pushTabs` は H2 により `activeSurface` 据え置き）。
 */
export type PostTarget =
  | { to: "session"; sessionId: string } // このセッションを表示している面
  | { to: "sessionIfShown"; sessionId: string } // 同上。ただし空宛先が正常（U-R1）
  | { to: "surface"; surfaceId: SurfaceId } // 特定の面（要求元への返信）
  | { to: "activeSurface" } // 「ユーザが今見ている面」。id を持たない
  | { to: "allSurfaces" }; // 生存する全面

/** Wrap a sidebar `WebviewView` as a `ChatHost`. */
export function createSidebarHost(view: vscode.WebviewView): ChatHost {
  return {
    kind: "sidebar",
    webview: view.webview,
    setTitle: (title) => {
      view.title = title;
    },
    reveal: () => view.show(),
    onDidDispose: (listener) => view.onDidDispose(listener),
  };
}

/** Wrap an editor-area `WebviewPanel` as a `ChatHost`. */
export function createEditorHost(panel: vscode.WebviewPanel): ChatHost {
  return {
    kind: "editor",
    webview: panel.webview,
    setTitle: (title) => {
      panel.title = title;
    },
    reveal: () => panel.reveal(),
    onDidDispose: (listener) => panel.onDidDispose(listener),
  };
}
