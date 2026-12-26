/**
 * The session-tab drop-down at the right end of the sidebar's tab strip: a trigger
 * (`div.tab-picker`, `role="combobox"`) that shows only `▾`, and a list
 * (`div.tab-picker-list`, `role="listbox"`) that opens straight below it.
 *
 * Not built on OverlayList: that one is fixed by inline style to open upwards over the
 * width of the input card with a search box, and its keys arrive through the search box
 * and the host's `relay_key`. This list opens downwards at its content's width and gets
 * its keys from the document capture `keydown` (`handleKey`, called by webview-entry).
 *
 * The DOM focus stays on the trigger the whole time; the highlighted row is announced
 * through `aria-activedescendant`. Rows are only built while the list is open.
 * Rows are `.tab-picker-option`, never `.tab-item`: the strip's in-place updates and
 * their tests look tabs up by `.tab-item` inside the whole strip.
 *
 * A row's `×` and, on the open list, the Delete key close the tab (`deps.onClose`). The
 * list stays open; the highlight goes to the row that takes the closed tab's place once the
 * host's `tabs` message no longer holds it.
 */

import type { TabInfo, WorktreeDisplay } from "./protocol.ts";
import type { SessionStatus } from "./session-status.ts";

export interface TabPickerState {
  tabs: readonly TabInfo[];
  activeTabId: string;
  statuses?: Readonly<Record<string, SessionStatus>>;
  bindings?: Readonly<Record<string, WorktreeDisplay>>;
}

export interface TabPickerDeps {
  /** The `#tab-strip`; the list's height is limited by the space below its bottom edge. */
  strip: HTMLElement;
  /** The same status dot the strip draws before a tab's name. */
  statusDot(status: SessionStatus): HTMLSpanElement;
  /** The same worktree suffix the strip draws after a tab's name. */
  worktreeSuffix(display: WorktreeDisplay): HTMLSpanElement;
  /** A row was chosen (Enter, Space or click). The list is already closed. */
  onPick(tabId: string): void;
  /** A row's `×`, or Delete on the highlighted row, asked to close that tab. The list stays open. */
  onClose(tabId: string): void;
}

/** Upper bound of the list's height, in px. */
const MAX_LIST_HEIGHT = 320;
/** Lower bound of the list's height (three 24 px rows), in px. */
const MIN_LIST_HEIGHT = 72;
/** Space kept between the list and the bottom of the webview, in px. */
const BOTTOM_MARGIN = 8;

let nextListId = 0;

export class TabPicker {
  readonly trigger: HTMLDivElement;
  readonly list: HTMLDivElement;
  private readonly listId: string;
  private state: TabPickerState = { tabs: [], activeTabId: "" };
  private opened = false;
  private highlightedTabId: string | undefined;
  /**
   * The tab last closed from the list and the tab whose row takes its place: the next one,
   * or the previous one when the closed tab was last. Used once the closed tab is gone
   * from `tabs`.
   */
  private pendingClose: { closedTabId: string; nextTabId: string | undefined } | undefined;

  constructor(private readonly deps: TabPickerDeps) {
    this.listId = `tab-picker-list-${++nextListId}`;

    this.trigger = document.createElement("div");
    this.trigger.className = "tab-picker";
    // A div, not a button: a button turns Enter and Space into a click of its own,
    // which would run on top of handleKey.
    this.trigger.tabIndex = 0;
    this.trigger.setAttribute("role", "combobox");
    this.trigger.setAttribute("aria-haspopup", "listbox");
    this.trigger.setAttribute("aria-expanded", "false");
    this.trigger.setAttribute("aria-controls", this.listId);
    this.trigger.setAttribute("aria-label", "Switch session tab");
    // No tab name: the sidebar is narrow, and the strip already marks the active tab.
    this.trigger.title = "Switch session tab";
    // An icon, not the ▾ character: a character sits below the box's middle by its
    // font's metrics, while the icon's shape is centred on its viewBox.
    this.trigger.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 8h14l-7 8z"/></svg>`;
    this.trigger.addEventListener("click", () => {
      if (this.opened) {
        this.close();
        return;
      }
      this.open();
      // A click does not always move the focus here; closing on focusout relies on it.
      this.trigger.focus();
    });
    this.trigger.addEventListener("focusout", () => this.close());

    this.list = document.createElement("div");
    this.list.className = "tab-picker-list";
    this.list.id = this.listId;
    this.list.setAttribute("role", "listbox");
    this.list.setAttribute("aria-label", "Session tabs");
    this.list.style.display = "none";
  }

  get isOpen(): boolean {
    return this.opened;
  }

  /** The tabs, the active tab, the dots and the bindings changed: redraw what is shown. */
  update(state: TabPickerState): void {
    this.state = state;
    if (state.tabs.length === 0) {
      this.trigger.style.display = "none";
      this.close();
      return;
    }
    this.trigger.style.display = "";
    if (this.opened) this.renderRows();
  }

  open(): void {
    if (this.opened || this.state.tabs.length === 0) return;
    this.opened = true;
    this.highlightedTabId = this.state.activeTabId;
    this.trigger.setAttribute("aria-expanded", "true");
    this.list.style.display = "block";
    this.list.scrollTop = 0;
    this.renderRows();
    this.scrollHighlightedIntoList();
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.highlightedTabId = undefined;
    this.pendingClose = undefined;
    this.trigger.setAttribute("aria-expanded", "false");
    this.trigger.removeAttribute("aria-activedescendant");
    this.list.style.display = "none";
    this.list.replaceChildren();
  }

  /**
   * A key from the document capture `keydown`. Returns true when the key was taken; the
   * caller then stops it. Only looks at keys while the list is open or the trigger is the
   * target, and never during an IME composition. Only unmodified keys are taken, so
   * Alt+ArrowUp and Alt+ArrowDown reach the timeline navigation, open list or closed.
   * Delete closes the highlighted tab and is only taken while the list is open, so it still
   * deletes text in the input.
   */
  handleKey(e: KeyboardEvent): boolean {
    if (e.isComposing || e.key === "Process") return false;
    if (!this.opened && e.target !== this.trigger) return false;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    if (!this.opened) {
      const opens =
        e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ";
      if (opens) this.open();
      return opens;
    }
    switch (e.key) {
      case "ArrowDown":
        this.moveHighlight(1);
        return true;
      case "ArrowUp":
        this.moveHighlight(-1);
        return true;
      case "Home":
        this.highlightAt(0);
        return true;
      case "End":
        this.highlightAt(this.state.tabs.length - 1);
        return true;
      case "Enter":
      case " ":
        this.pick(this.highlightedTabId);
        return true;
      case "Escape":
        this.close();
        return true;
      case "Delete":
        if (this.highlightedTabId !== undefined) this.requestClose(this.highlightedTabId);
        return true;
    }
    return false;
  }

  /** Asks the host to close a tab; the list stays open and the row goes when `tabs` drops it. */
  private requestClose(tabId: string): void {
    const { tabs } = this.state;
    const at = tabs.findIndex((t) => t.tabId === tabId);
    if (at < 0) return;
    const next = tabs[at + 1] ?? tabs[at - 1];
    this.pendingClose = { closedTabId: tabId, nextTabId: next?.tabId };
    this.deps.onClose(tabId);
  }

  private pick(tabId: string | undefined): void {
    this.close();
    if (tabId !== undefined) this.deps.onPick(tabId);
  }

  private moveHighlight(delta: number): void {
    const at = this.state.tabs.findIndex((t) => t.tabId === this.highlightedTabId);
    this.highlightAt(Math.max(0, Math.min(this.state.tabs.length - 1, at + delta)));
  }

  private highlightAt(index: number): void {
    const tab = this.state.tabs[index];
    if (!tab) return;
    this.setHighlight(tab.tabId);
    this.scrollHighlightedIntoList();
  }

  private setHighlight(tabId: string): void {
    this.highlightedTabId = tabId;
    let activeId: string | undefined;
    for (const row of Array.from(this.list.querySelectorAll<HTMLElement>(".tab-picker-option"))) {
      const on = row.dataset.tabId === tabId;
      row.classList.toggle("highlighted", on);
      if (on) activeId = row.id;
    }
    if (activeId) this.trigger.setAttribute("aria-activedescendant", activeId);
    else this.trigger.removeAttribute("aria-activedescendant");
  }

  /** Keeps the highlighted row inside the list's visible area by moving the list's own scrollTop. */
  private scrollHighlightedIntoList(): void {
    const row = this.list.querySelector<HTMLElement>(".tab-picker-option.highlighted");
    if (!row) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < this.list.scrollTop) this.list.scrollTop = top;
    else if (bottom > this.list.scrollTop + this.list.clientHeight) {
      this.list.scrollTop = bottom - this.list.clientHeight;
    }
  }

  /**
   * Rebuilds the rows of the open list. The highlight stays on the same tab. When that tab
   * is gone it moves to the row that took the place of a tab closed from the list, or else
   * to the active tab; the list's scroll position is kept.
   */
  private renderRows(): void {
    const { tabs, activeTabId, statuses, bindings } = this.state;
    const has = (tabId: string | undefined) => tabs.some((t) => t.tabId === tabId);
    if (!has(this.highlightedTabId)) {
      const pending = this.pendingClose;
      if (
        pending &&
        pending.closedTabId === this.highlightedTabId &&
        pending.nextTabId !== undefined &&
        has(pending.nextTabId)
      ) {
        this.highlightedTabId = pending.nextTabId;
      } else {
        this.highlightedTabId = has(activeTabId) ? activeTabId : tabs[0]?.tabId;
      }
    }
    if (this.pendingClose && !has(this.pendingClose.closedTabId)) this.pendingClose = undefined;
    const scrollTop = this.list.scrollTop;
    this.list.replaceChildren(
      ...tabs.map((tab, i) => this.row(tab, i, tab.tabId === activeTabId, statuses, bindings)),
    );
    this.fitHeight();
    this.list.scrollTop = scrollTop;
    if (this.highlightedTabId !== undefined) this.setHighlight(this.highlightedTabId);
  }

  private row(
    tab: TabInfo,
    index: number,
    isActive: boolean,
    statuses: TabPickerState["statuses"],
    bindings: TabPickerState["bindings"],
  ): HTMLDivElement {
    const row = document.createElement("div");
    row.className = "tab-picker-option";
    row.id = `${this.listId}-option-${index}`;
    row.dataset.tabId = tab.tabId;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", isActive ? "true" : "false");

    const check = document.createElement("span");
    check.className = "tab-picker-check";
    check.textContent = isActive ? "✓" : "";
    check.setAttribute("aria-hidden", "true");
    row.appendChild(check);

    const status = statuses?.[tab.sessionId];
    if (status) row.appendChild(this.deps.statusDot(status));

    const name = document.createElement("span");
    name.className = "tab-picker-name";
    name.textContent = tab.name;
    name.title = tab.name;
    row.appendChild(name);

    const display = bindings?.[tab.sessionId];
    if (display) row.appendChild(this.deps.worktreeSuffix(display));

    // The same message the strip's own × sends. It is not focusable, so the focus stays on
    // the trigger, and its click does not reach the row (which would switch to the tab).
    const close = document.createElement("span");
    close.className = "tab-picker-close";
    close.textContent = "×";
    close.title = "Close tab";
    close.setAttribute("aria-hidden", "true");
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      this.requestClose(tab.tabId);
    });
    row.appendChild(close);

    // Keeps the focus on the trigger, so a click on a row does not close the list through focusout.
    row.addEventListener("mousedown", (e) => e.preventDefault());
    row.addEventListener("click", () => this.pick(tab.tabId));
    row.addEventListener("mouseenter", () => this.setHighlight(tab.tabId));
    return row;
  }

  /**
   * Limits the list's height to the space below the strip, measured each time because the
   * strip moves down when the error banner is shown above it.
   */
  private fitHeight(): void {
    const below =
      window.innerHeight - this.deps.strip.getBoundingClientRect().bottom - BOTTOM_MARGIN;
    const height = Math.max(MIN_LIST_HEIGHT, Math.min(MAX_LIST_HEIGHT, below));
    this.list.style.maxHeight = `${height}px`;
  }
}
