// transport.ts — host-neutral types the chat code shares with each host.
//
// Kept free of `vscode` (not even `import type`) so core modules can use them in the web host.

import type { SurfaceId, ViewBoundMsg } from "../webview/protocol.ts";

/**
 * The part of `vscode.Memento` the chat code uses. VS Code passes `workspaceState`;
 * the web host passes its own store.
 */
export interface MementoLike {
  get<T>(key: string): T | undefined;
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): PromiseLike<void>;
}

/** What a face's subscriptions need for teardown; `vscode.Disposable` fits. */
export interface DisposableLike {
  dispose(): unknown;
}

/** The host-neutral part of a face's backing view (`ChatHost` in the extension). */
export interface ChatHostBase {
  readonly kind: "sidebar" | "editor" | "browser";
  setTitle(title: string): void;
  reveal(): void;
  onDidDispose(listener: () => void): DisposableLike;
}

/** A face backed by a browser connection (the extension's "Open in Browser"). */
export interface BrowserHostBase extends ChatHostBase {
  readonly kind: "browser";
  /** One chat event to the page. */
  post(event: ViewBoundMsg): void;
  /** Close the connection; the page shows the banner that belongs to `code`. */
  close(code: number, reason: string): void;
  /** Tell the page which VS Code tab it shows now, so a reload opens that tab. */
  showTab(tabId: string): void;
}

/** One attached chat face as the shared chat code sees it. A host's own records may carry more. */
export type CoreSurface = {
  readonly id: SurfaceId;
  readonly host: ChatHostBase;
  readonly subscriptions: DisposableLike[];
  /** Whether the face has sent init once (webview reload detection). */
  initSeen: boolean;
} & (
  | { readonly kind: "sidebar" }
  | {
      readonly kind: "editor";
      /** The session the face shows. */
      sessionId: string;
      /** The panel's latest active state; only resolves `{ to: "activeSurface" }`. */
      panelActive: boolean;
    }
  | {
      /**
       * A browser page on this PC. It shows its own session, like an editor face, but several
       * pages may show the same one, and it never resolves `{ to: "activeSurface" }`.
       */
      readonly kind: "browser";
      readonly host: BrowserHostBase;
      /** The session the face shows. */
      sessionId: string;
    }
);
