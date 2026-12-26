/**
 * `pi.hideThinkingBlock` in the chat view. The host sends the value in `ui_config`; the
 * WebView keeps it as a class on <body>, so one CSS rule hides every <thinking-block>
 * (including blocks created after the value arrives) and the message search can ask whether
 * thinking is hidden without a second source of truth.
 */

export const HIDE_THINKING_CLASS = "pi-hide-thinking";

/** Only an explicit `true` hides thinking: a missing or non-boolean field leaves it visible. */
export function readHideThinking(config: { hideThinkingBlock?: unknown }): boolean {
  return config.hideThinkingBlock === true;
}

export function applyThinkingVisibility(root: Element, hide: boolean): void {
  root.classList.toggle(HIDE_THINKING_CLASS, hide);
}

export function isThinkingHidden(root: Element | null | undefined): boolean {
  return root?.classList.contains(HIDE_THINKING_CLASS) ?? false;
}
