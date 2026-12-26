/**
 * The model list the settings panel draws in two places: the per-model thinking section
 * (`ModelThinkingSection`) and the picker under a model pair row (`SettingsPanel`). Both draw the
 * same `model_thinking_state` rows, so the parts they share live here and cannot drift apart: what
 * is shown before the list arrives, when it could not be read and when it is empty, the search
 * field, the provider groups, the filter, and the head of a model (name, reasoning badge, context
 * window).
 *
 * What a row does (a level select and a clear button, or a pick) is the caller's: it passes a
 * function that draws one row. The caller also keeps the search text and the focus.
 */

import type { ModelThinkingListInfo, ModelThinkingRowInfo } from "./protocol.ts";
import { modelMatchesQuery } from "./model-match.ts";

export const MODELS_LOADING = "Loading models...";
export const MODELS_NOT_LISTED = "Models could not be listed.";
export const MODELS_NONE = "No models are available. Log in to a provider first (/auth).";
export const MODELS_NO_MATCH = "No matches";

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The `provider/id` text a model is named by (`data-model`). */
export function modelRowKey(provider: string, id: string): string {
  return `${provider}/${id}`;
}

/**
 * The note that stands in for the list while there is none: before the first answer, or when the
 * host answered with an error. `undefined` once there is a list to draw.
 */
export function modelListUnavailableNote(
  loaded: boolean,
  list: ModelThinkingListInfo | null,
  error: string | undefined,
): HTMLElement | undefined {
  if (!loaded) return make("p", "pi-settings-note", MODELS_LOADING);
  if (list) return undefined;
  return make("p", "pi-settings-note pi-settings-note--error", error ?? MODELS_NOT_LISTED);
}

/** The search field. `fieldKey` is what the panel restores the focus by. */
export function modelSearchInput(
  query: string,
  fieldKey: string,
  onInput: (value: string) => void,
): HTMLInputElement {
  const search = make("input", "pi-auth-input pi-settings-search");
  search.type = "text";
  search.placeholder = "Search models...";
  search.value = query;
  search.dataset.fieldKey = fieldKey;
  search.addEventListener("input", () => onInput(search.value));
  return search;
}

/** The rows of `list` the lower-cased `query` matches (all of them for an empty query). */
export function filterModelRows(
  list: ModelThinkingListInfo,
  query: string,
): ModelThinkingRowInfo[] {
  const lower = query.toLowerCase();
  return lower ? list.rows.filter((row) => modelMatchesQuery(row, lower)) : list.rows;
}

/**
 * The rows that match `query`, one provider heading ahead of each run of the same provider, or a
 * note when the list is empty or nothing matches.
 */
export function modelGroupList(
  list: ModelThinkingListInfo,
  query: string,
  renderRow: (row: ModelThinkingRowInfo) => HTMLElement,
): HTMLElement {
  const rows = filterModelRows(list, query);
  const body = make("div", "pi-settings-model-list");
  if (list.rows.length === 0) {
    body.appendChild(make("p", "pi-settings-note", MODELS_NONE));
  } else if (rows.length === 0) {
    body.appendChild(make("p", "pi-settings-note", MODELS_NO_MATCH));
  }
  let group = "";
  for (const row of rows) {
    if (row.provider !== group) {
      group = row.provider;
      body.appendChild(make("div", "pi-settings-group", group));
    }
    body.appendChild(renderRow(row));
  }
  return body;
}

/** The first line of a model: its id (marked when it is the session's model), badge and size. */
export function modelHead(row: ModelThinkingRowInfo): HTMLElement {
  const head = make("div", "pi-settings-model-head");
  head.appendChild(make("span", "pi-settings-model-name", `${row.isCurrent ? "● " : ""}${row.id}`));
  if (row.reasoning) {
    head.appendChild(make("span", "pi-auth-badge pi-auth-badge--config", "reasoning"));
  }
  if (row.contextWindow) {
    head.appendChild(make("span", "pi-settings-muted", `${Math.round(row.contextWindow / 1000)}K`));
  }
  return head;
}
