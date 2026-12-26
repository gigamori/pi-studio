// face-host.ts — a chat face backed by one browser connection. The chat code sees a
// BrowserHostBase; this adapts it to a FaceChannel.

import type { BrowserHostBase, DisposableLike } from "../core/transport.ts";
import type { ViewBoundMsg } from "../webview/protocol.ts";
import { PAGE_TAB_KIND, PAGE_TITLE_KIND } from "./page.ts";
import type { FaceChannel } from "./server.ts";

export class BrowserFaceHost implements BrowserHostBase {
  readonly kind = "browser" as const;
  private readonly disposeListeners = new Set<() => void>();
  private titleSent: string | undefined;

  constructor(
    private readonly channel: FaceChannel,
    private shownTabId: string,
  ) {
    channel.onClose(() => {
      for (const listener of Array.from(this.disposeListeners)) listener();
    });
  }

  /** One chat event to the page. */
  post(event: ViewBoundMsg): void {
    this.channel.send(JSON.stringify(event));
  }

  close(code: number, reason: string): void {
    this.channel.close(code, reason);
  }

  /** Sent only when the tab differs from the one the page already shows. */
  showTab(tabId: string): void {
    if (tabId === this.shownTabId) return;
    this.shownTabId = tabId;
    this.channel.send(JSON.stringify({ kind: PAGE_TAB_KIND, tabId }));
  }

  /** The browser tab's title: sent only when it differs from the one sent last. */
  setTitle(title: string): void {
    if (title === this.titleSent) return;
    this.titleSent = title;
    this.channel.send(JSON.stringify({ kind: PAGE_TITLE_KIND, title }));
  }

  reveal(): void {}

  onDidDispose(listener: () => void): DisposableLike {
    this.disposeListeners.add(listener);
    return { dispose: () => this.disposeListeners.delete(listener) };
  }
}
