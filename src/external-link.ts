import { platform } from "./core/platform.ts";
import { openableExternalUrl } from "./webview/external-url.ts";

/**
 * Open a link the user clicked in extension output (an OSC 8 hyperlink in a dialog, widget, header
 * or footer). The target is whatever the extension wrote, so only http and https are opened, here
 * as well as where the WebView makes the link: a message from the WebView is not trusted to have
 * been checked. VS Code asks the user before it opens a domain it does not trust.
 */
export function openLinkFromWebview(raw: unknown): void {
  const url = openableExternalUrl(raw);
  if (url === undefined) {
    platform().ui.notify("warning", "Not opening a link that is not an http or https URL.");
    return;
  }
  void platform().env.openExternal(url);
}
