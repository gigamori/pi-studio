/**
 * Tool names that mutate the working tree.
 *
 * Shared between Extension Host (chat-panel-provider.ts uses this to decide
 * whether to take an auto-checkpoint) and WebView (webview-entry.ts uses
 * this to decide whether to inject the diff button on a toolResult bubble).
 *
 * Keep in sync with the actual built-in tools shipped by pi-coding-agent.
 */
// All entries MUST be lowercase: isMutatingToolName() looks up by name.toLowerCase(),
// so a mixed-case entry (e.g. "multiEdit") would never match. The lowercase forms
// cover both snake_case and camelCase tool names (multi_edit / multiEdit, etc).
export const MUTATING_TOOL_NAMES: ReadonlySet<string> = new Set([
  "edit",
  "write",
  "multi_edit",
  "multiedit",
  "notebook_edit",
  "notebookedit",
]);

export function isMutatingToolName(name: unknown): boolean {
  return typeof name === "string" && MUTATING_TOOL_NAMES.has(name.toLowerCase());
}
