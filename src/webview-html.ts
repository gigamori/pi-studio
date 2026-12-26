/**
 * WebView HTML shell generation (Phase 1 of the ChatPanelProvider split).
 *
 * These functions were mechanically extracted from `ChatPanelProvider` with no
 * behavior change. The only host state they used was `extensionUri`, now passed
 * as an explicit argument, so they depend solely on their parameters and can be
 * unit-tested in isolation.
 */

import * as vscode from "vscode";
import type { SurfaceId } from "./webview/protocol.ts";

/** Generate a random CSP nonce for inline/script tags. */
function getNonce(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = (require("crypto") as typeof import("crypto")).randomBytes(32);
  let nonce = "";
  for (let i = 0; i < 32; i++) {
    nonce += chars.charAt(bytes[i]! % chars.length);
  }
  return nonce;
}

/** Build the HTML shell for the Session Dashboard WebviewPanel. */
export function getDashboardHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = getNonce();
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "session-dashboard.js"),
  );
  const cssUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "session-dashboard.css"),
  );
  return /* html */ `<!DOCTYPE html>
<html lang="en" style="height:100vh;margin:0;padding:0">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <link rel="stylesheet" href="${cssUri}">
</head>
<body style="height:100vh;margin:0;padding:0;overflow:hidden">
  <div id="dashboard" style="height:100vh"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

/** Build the HTML shell for the main Pi Chat Panel WebviewView. */
export function getHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  surfaceId: SurfaceId,
  ownTabId: string,
  // Which VS Code surface this shell is being built for. Baked separately from
  // `ownTabId` on purpose: an editor face opened on a session that never was a
  // tab gets ownTabId === "", so "has a tab id" is NOT a usable stand-in for
  // "is the sidebar". Only the sidebar renders the tab strip.
  kind: "sidebar" | "editor",
  // `pi.browserChat.allowRemoteImages`, read when the shell is built: the policy is part of the
  // HTML, so a change reaches a view only when it builds its shell again. Only `false` takes
  // `https:` out of `img-src`.
  allowRemoteImages: boolean,
): string {
  const nonce = getNonce();
  const imgSrc = allowRemoteImages === false ? "data:" : "data: https:";

  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "webview.js"));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "webview.css"));
  const piWebUiStyleUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, "dist", "pi-web-ui.css"),
  );

  return /* html */ `<!DOCTYPE html>
<html lang="en" class="dark" style="height:100vh;margin:0;padding:0">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource}; img-src ${webview.cspSource} ${imgSrc};">
  <link rel="stylesheet" href="${piWebUiStyleUri}">
  <link rel="stylesheet" href="${styleUri}">
</head>
<body class="dark" style="height:100vh;margin:0;padding:0;overflow:hidden">
  <div id="app" style="height:100vh"></div>
  <script nonce="${nonce}">
    window.__PI_SURFACE_ID__ = "${surfaceId}";
    window.__PI_TAB_ID__ = "${ownTabId}";
    window.__PI_SURFACE_KIND__ = "${kind}";
    if (document.body.classList.contains("vscode-light")) {
      document.documentElement.classList.remove("dark");
      document.body.classList.remove("dark");
    }
    new MutationObserver(function() {
      var isLight = document.body.classList.contains("vscode-light");
      document.documentElement.classList.toggle("dark", !isLight);
      document.body.classList.toggle("dark", !isLight);
    }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  </script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}
