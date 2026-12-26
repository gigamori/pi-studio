import * as vscode from "vscode";

/**
 * Tab icon for the extension's editor-area webview panels: the Pi logo the activity bar uses
 * (`assets/logo.svg`) plus its light-theme variant. `iconPath` is not bound by the panel's
 * `localResourceRoots`, so `assets/` need not be listed there.
 */
export function piLogoIconPath(extensionUri: vscode.Uri): { light: vscode.Uri; dark: vscode.Uri } {
  return {
    light: vscode.Uri.joinPath(extensionUri, "assets", "logo-light.svg"),
    dark: vscode.Uri.joinPath(extensionUri, "assets", "logo.svg"),
  };
}
