/**
 * Settings panel, "Default thinking level per model" section.
 *
 * Lists the models available with the current credentials, each with a select of the levels
 * that model supports and a clear button. Choosing a level sends `model_thinking_set`, the clear
 * button sends `model_thinking_clear`. Neither is a model pick: `apply_model` is never sent from
 * here, so editing a default never switches the session's model.
 *
 * The list is a plain panel-internal list (a search input and rows). The picker's OverlayList is
 * not used: it is positioned absolutely above the composer, closes on a pick, and registers a
 * document click listener per instance, none of which fits rows that each carry a select and a
 * button.
 *
 * The select offers exactly the row's `levels`. A saved level the model does not support is
 * explained next to the row, not added as an option.
 */

import type {
  HostBoundMsg,
  ModelThinkingListInfo,
  ModelThinkingRowInfo,
  SettingsWriteOutcomeInfo,
} from "./protocol.ts";
import {
  modelGroupList,
  modelHead,
  modelListUnavailableNote,
  modelRowKey,
  modelSearchInput,
} from "./settings-model-list.ts";
import {
  describeError,
  NOTE_CLASS,
  PROJECT_NOT_READ,
  PROJECT_PRECEDENCE,
  settleSelects,
  writeResultNotes,
} from "./settings-format.ts";

export interface ModelThinkingSectionDeps {
  postMsg(msg: HostBoundMsg): void;
  /** Show the "project layer not read" note here. The panel shows it once for itself. */
  showUntrustedNote?: boolean;
}

interface SavedFocus {
  key: string;
  start: number | null;
  end: number | null;
}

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

export class ModelThinkingSection {
  readonly el: HTMLElement;
  private list: ModelThinkingListInfo | null = null;
  private error: string | undefined;
  private query = "";
  private loaded = false;
  private readonly pending = new Set<string>();
  /** The level shown while a set is in flight, so the select does not jump back. */
  private readonly pendingLevel = new Map<string, string | undefined>();
  private readonly results = new Map<string, SettingsWriteOutcomeInfo>();

  constructor(private readonly deps: ModelThinkingSectionDeps) {
    this.el = make("section", "pi-settings-section");
    this.el.dataset.section = "Models";
    this.render();
  }

  /** Handle `model_thinking_state`. */
  receive(list: ModelThinkingListInfo | null, error?: string): void {
    this.loaded = true;
    this.list = list;
    this.error = error;
    this.render();
  }

  /** Handle `model_thinking_result`. */
  receiveResult(provider: string, modelId: string, outcome: SettingsWriteOutcomeInfo): void {
    const key = modelRowKey(provider, modelId);
    this.pending.delete(key);
    this.pendingLevel.delete(key);
    this.results.set(key, outcome);
    this.render();
  }

  /** Forget what earlier writes reported (the panel is reading the files again). */
  clearResults(): void {
    this.results.clear();
    this.render();
  }

  /** Forget results, in-flight markers and the search text (the panel was closed). */
  reset(): void {
    this.pending.clear();
    this.pendingLevel.clear();
    this.results.clear();
    this.query = "";
    this.render();
  }

  private send(msg: HostBoundMsg, key: string, shownLevel: string | undefined): void {
    this.pending.add(key);
    this.pendingLevel.set(key, shownLevel);
    this.results.delete(key);
    this.render();
    this.deps.postMsg(msg);
  }

  private render(): void {
    const focus = this.captureFocus();
    this.el.textContent = "";
    this.el.appendChild(
      make("h3", "pi-settings-section-title", "Default thinking level per model"),
    );
    this.el.appendChild(
      make(
        "p",
        "pi-settings-help",
        "Used when you switch to a model. Saved in the global settings.json.",
      ),
    );

    const list = this.list;
    const unavailable = modelListUnavailableNote(this.loaded, list, this.error);
    if (unavailable || !list) {
      if (unavailable) this.el.appendChild(unavailable);
      return;
    }

    for (const error of list.loadErrors) {
      this.el.appendChild(
        make(
          "p",
          error.scope === "project" ? NOTE_CLASS.warn : NOTE_CLASS.error,
          describeError(error),
        ),
      );
    }
    this.el.appendChild(
      make(
        "p",
        "pi-settings-note",
        list.defaultLevel !== undefined
          ? `A model without a level of its own uses the default thinking level: ${list.defaultLevel}.`
          : "A model without a level of its own keeps the session's current level.",
      ),
    );
    if (!list.projectTrusted && this.deps.showUntrustedNote !== false) {
      this.el.appendChild(make("p", "pi-settings-note", PROJECT_NOT_READ));
    }
    if (list.unlistedOverrideCount > 0) {
      this.el.appendChild(
        make(
          "p",
          "pi-settings-note",
          `Overrides for models that are not available now: ${list.unlistedOverrideCount}. Edit settings.json to change them.`,
        ),
      );
    }

    this.el.appendChild(
      modelSearchInput(this.query, "model-search", (value) => {
        this.query = value;
        this.render();
      }),
    );
    this.el.appendChild(modelGroupList(list, this.query, (row) => this.renderRow(row)));
    settleSelects(this.el);
    this.restoreFocus(focus);
  }

  private renderRow(row: ModelThinkingRowInfo): HTMLElement {
    const key = modelRowKey(row.provider, row.id);
    const busy = this.pending.has(key);
    const wrap = make("div", "pi-settings-model");
    wrap.dataset.model = key;

    wrap.appendChild(modelHead(row));

    const controls = make("div", "pi-settings-model-controls");
    const select = make("select", "pi-auth-input pi-settings-select");
    select.dataset.fieldKey = `model-level:${key}`;
    for (const level of row.levels) {
      const option = make("option", undefined, level);
      option.value = level;
      select.appendChild(option);
    }
    const shown = busy ? this.pendingLevel.get(key) : row.globalLevel;
    const shownIndex = shown !== undefined ? row.levels.indexOf(shown) : -1;
    select.selectedIndex = shownIndex;
    select.dataset.selectedIndex = String(shownIndex);
    select.disabled = busy;
    select.addEventListener("change", () => {
      this.send(
        {
          kind: "model_thinking_set",
          provider: row.provider,
          modelId: row.id,
          level: select.value,
        },
        key,
        select.value,
      );
    });
    controls.appendChild(select);

    if (row.globalLevel !== undefined) {
      const clear = make("button", "pi-auth-btn", "Clear");
      clear.type = "button";
      clear.disabled = busy;
      clear.addEventListener("click", () => {
        this.send(
          { kind: "model_thinking_clear", provider: row.provider, modelId: row.id },
          key,
          undefined,
        );
      });
      controls.appendChild(clear);
    }
    wrap.appendChild(controls);

    if (row.globalLevel !== undefined && !row.levels.includes(row.globalLevel)) {
      wrap.appendChild(
        make(
          "p",
          "pi-settings-note pi-settings-note--warn",
          `The saved level "${row.globalLevel}" is not supported by this model. Pick another level or clear it.`,
        ),
      );
    }
    if (row.projectLevel !== undefined) {
      wrap.appendChild(
        make(
          "p",
          "pi-settings-note pi-settings-note--warn",
          `${PROJECT_PRECEDENCE} (${row.projectLevel}).`,
        ),
      );
    }
    const result = this.results.get(key);
    if (result) {
      for (const note of writeResultNotes(result)) {
        wrap.appendChild(make("p", NOTE_CLASS[note.tone], note.text));
      }
    }
    return wrap;
  }

  private captureFocus(): SavedFocus | undefined {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !this.el.contains(active)) return undefined;
    const key = active.dataset.fieldKey;
    if (!key) return undefined;
    const input = active instanceof HTMLInputElement ? active : undefined;
    return { key, start: input?.selectionStart ?? null, end: input?.selectionEnd ?? null };
  }

  private restoreFocus(saved: SavedFocus | undefined): void {
    if (!saved) return;
    const target = Array.from(this.el.querySelectorAll<HTMLElement>("[data-field-key]")).find(
      (node) => node.dataset.fieldKey === saved.key,
    );
    if (!target) return;
    target.focus();
    if (target instanceof HTMLInputElement && saved.start !== null && saved.end !== null) {
      target.setSelectionRange(saved.start, saved.end);
    }
  }
}
