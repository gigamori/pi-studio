/**
 * Tab strip + per-tab view-state cache (P3 of the webview-entry.ts split,
 * fix-design §6 Option A / 08-design §4.1).
 *
 * Owns `tabCache` and `activeTabId`; renders the tab strip and posts tab lifecycle
 * messages. The three view toggles (systemPromptExpanded / todolistStepsExpanded /
 * simpleMode) stay entry-owned and are captured/applied via injected callbacks
 * (`captureViewToggles` / `applyViewToggles`) so this module never touches the
 * unrelated system-prompt / todolist / steer DOM (08-design §2.3(a) Option 2).
 *
 * S3 (08-design §5): on each `tabs` message the caches are GC'd —
 *   - tabCache: drop entries whose tabId is not in the incoming set (activeTabId kept).
 *   - tool caches (renderers.ts): pruned via the injected `onTabsReplaced` hook, keyed
 *     by the incoming sessionId set (W3). The hook keeps this module free of a
 *     renderers.ts (→ pi-web-ui) runtime import.
 *
 * The two former `[debug:pj]` console.log statements (tabs-received / tab_switch-sent)
 * are intentionally removed here (08-design §4.1, ruling finalized).
 */

import type { HostBoundMsg, TabInfo, WorktreeDisplay } from "./protocol.ts";
import { SESSION_STATUS_DOT, type SessionStatus } from "./session-status.ts";
import type { AgentInterface } from "@gigamori/pi-web-ui";
import { captureAnchor, resolveAnchor, type ScrollAnchor } from "./scroll-anchor.ts";
import { TabPicker } from "./tab-picker.ts";

export interface ViewToggles {
  systemPromptExpanded: boolean;
  todolistStepsExpanded: boolean;
  simpleMode: boolean;
}

interface TabScrollState {
  /** The tab was following new content (AgentInterface auto-scroll on) when saved. */
  atBottom: boolean;
  /** Pixel position; the fallback when the tab was not following and the anchor does not resolve. */
  scrollTop: number;
  /** Present only when atBottom is false and a message item was visible at the top. */
  anchor?: ScrollAnchor;
}

interface TabViewState extends ViewToggles {
  /** Undefined = nothing saved for this tab: restore follows new content. */
  scroll?: TabScrollState;
  inputDraft: string;
  /** Set by seedDraft: an injected draft is restored verbatim, never re-prefixed. */
  seeded?: boolean;
}

export interface TabsDeps {
  ownsDraft?: boolean;
  /** Called after a restore wrote the input via `ui.setInput` (no `input` event follows that write). */
  onInputWritten?: () => void;
  postMsg(msg: HostBoundMsg): void;
  ui: AgentInterface; // import type only — only setInput, setAutoScroll and the autoScroll getter are used
  getScrollContainer(): HTMLElement | null;
  getInputTextarea(): HTMLTextAreaElement | null;
  captureViewToggles(): ViewToggles;
  applyViewToggles(t: ViewToggles | undefined): void;
  /**
   * The default input draft for a tab with no cached draft (a freshly-created
   * tab). Computed at call time so a switch into a new tab restores the current
   * `pj:`/`mode:` prefix instead of clearing to "" (pj-prefix task, F1). Returns
   * "" when no prefix applies.
   */
  getDefaultDraft(): string;
  /**
   * `draft` with its `pj:`/`mode:` prefix re-derived from the current selectors
   * (its `role:` and body kept). Called at rAF time for a draft this face saved
   * on leaving the tab, so a `project_list` that was handled before the rAF is
   * not overwritten by the prefix the draft had when it was saved.
   */
  reprefixDraft(draft: string): string;
  /**
   * D-1 (§6.2, M-5): read-and-reset renderers.ts's single-consumer change flag.
   * true means MY OWN displayed session changed since the last `tabs` message
   * (this face should restore its cached view-state / own its tab id); false
   * means this `tabs` broadcast is only telling me the globally active tab
   * moved elsewhere (some other face switched — I must not restore, or I
   * clobber my own draft/scroll position). Injected (not a direct renderers.ts
   * import) to keep this module free of a pi-web-ui runtime import, same as
   * `onTabsReplaced`.
   */
  consumeDisplayedSessionChanged(): boolean;
  /**
   * This face's own tab id, read once from the HTML shell at construction time
   * (`window.__PI_TAB_ID__`, webview-html.ts). Set for an editor face (fixed for
   * that face's lifetime, I4 — only `retargetSurface` rewrites `sessionId`, never
   * the tab); omitted/"" for the sidebar face, which has no tab of its own and
   * instead tracks whichever tab is globally active (§5.3).
   */
  ownTabId?: string;
  /**
   * Which VS Code surface this face is (`window.__PI_SURFACE_KIND__`,
   * webview-html.ts). Only the sidebar draws the tab strip; an editor face gets
   * VS Code's own editor tabs instead, and its strip could never switch its own
   * content anyway (the face's session is fixed at creation).
   *
   * Deliberately NOT derived from `ownTabId`/`seeded`: an editor face opened on
   * a session that never was a tab carries ownTabId === "", so it would look
   * unseeded and draw the strip. Required (not optional) so a face that forgets
   * to pass it fails typecheck instead of silently keeping the strip.
   */
  surfaceKind: "sidebar" | "editor";
  /**
   * Resolves once the message list has rendered the history that arrived before
   * the `tabs` message. The scroll restore waits for it so the anchor is resolved
   * against the new tab's DOM. Required so a face that forgets to wire it fails
   * typecheck.
   */
  whenRendered(): Promise<void>;
}

export class TabsController {
  readonly el: HTMLDivElement;
  /**
   * The drop-down at the right end of the strip. Sidebar face only (undefined on an editor
   * face); webview-entry hands it the document capture `keydown`.
   */
  readonly picker: TabPicker | undefined;
  /** The horizontally scrolling part of the strip, holding only the tabs. Sidebar face only. */
  private readonly scroller: HTMLDivElement | undefined;
  /** W3 prune hook (08-design §5.4): receives the live sessionId set on each `tabs`. */
  onTabsReplaced?: (liveSessionIds: string[]) => void;

  /** Per-tab state cache (scroll position + input draft + UI toggles). */
  // Per-tab cache holds only pure view-preferences that are NOT carried by the
  // host snapshot / extension-UI replay. model, thinkingLevel, activity, and the
  // ext working message are owned by the snapshot/replay (single authority) and
  // must NOT be cached here — caching them caused stale overwrites on switch
  // because saveTabState runs after the snapshot already mutated shared state.
  // See review findings K+O / P.
  private readonly tabCache = new Map<string, TabViewState>();
  private _activeTabId: string;
  /**
   * True for a seeded (editor) face — one whose own tab id is fixed for its
   * whole lifetime (§5.3). Gates the two D-1 behaviors below (`tabs.ts:99-130`)
   * that only make sense for the sidebar's single, tab-switching face.
   */
  private readonly seeded: boolean;
  /**
   * True only for the sidebar face, which is the one that draws the tab strip.
   * Kept as its own field rather than derived from `seeded`: the two answer
   * different questions (see TabsDeps.surfaceKind).
   */
  private readonly drawsStrip: boolean;
  /** Bumped by every scroll restore; a restore whose generation is stale is dropped. */
  private restoreGen = 0;
  /** The tab whose scroll restore has not been applied yet; its saved scroll is kept on save. */
  private pendingRestoreTabId: string | undefined;
  /** Closes the open tab-rename input without sending anything; undefined when none is open. */
  private closeRenameInput: (() => void) | undefined;
  /** The last drawn `tabs` message, read by the drop-down and by a pick from it. */
  private lastTabs: TabInfo[] = [];
  private lastActiveTabId = "";
  private lastStatuses: Readonly<Record<string, SessionStatus>> | undefined;
  private lastBindings: Readonly<Record<string, WorktreeDisplay>> | undefined;
  /** The active tab last scrolled into view in the strip; undefined before the first one. */
  private lastRevealedTabId: string | undefined;
  /** The active tab of the last drawing; the next frame scrolls it into view. */
  private revealTargetTabId = "";
  /** The id of the reveal frame that is booked, 0 when none is. */
  private revealFrame = 0;

  constructor(private readonly deps: TabsDeps) {
    // `el` is created on every face, mounted only by the sidebar (webview-entry).
    // Keeping it non-optional avoids widening the type to `| undefined` and
    // touching every reference for an unmounted, never-rendered div.
    this.el = document.createElement("div");
    this.el.id = "tab-strip";
    this._activeTabId = deps.ownTabId ?? "";
    this.seeded = !!deps.ownTabId;
    this.drawsStrip = deps.surfaceKind === "sidebar";
    if (this.drawsStrip) {
      this.scroller = document.createElement("div");
      this.scroller.className = "tab-scroller";
      this.picker = new TabPicker({
        strip: this.el,
        statusDot: (status) => this.statusDot(status),
        worktreeSuffix: (display) => this.worktreeSuffix(display),
        onPick: (tabId) => {
          const tab = this.lastTabs.find((t) => t.tabId === tabId);
          if (tab) this.switchTo(tab, this.lastActiveTabId);
        },
        // Same message as the tab's own ×: no view state to save, since the tab is going away.
        onClose: (tabId) => {
          const tab = this.lastTabs.find((t) => t.tabId === tabId);
          if (tab) this.deps.postMsg({ kind: "tab_close", sessionId: tab.sessionId });
        },
      });
      // D5/F9: the new-session button is made once and never removed, so it can never
      // disappear, even with zero tabs (defensive — the host also guarantees ≥1 tab via
      // teardownTab's empty→newSession). It sits outside the scroller, so it stays in view
      // and in the Tab order however many tabs there are.
      const plus = document.createElement("button");
      plus.type = "button";
      plus.className = "tab-new";
      // An icon, not the + character, for the same reason as the trigger's caret (tab-picker.ts).
      plus.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg>`;
      plus.title = "New session";
      plus.setAttribute("aria-label", "New session");
      plus.addEventListener("click", () => {
        this.deps.postMsg({ kind: "new_session" });
      });
      this.el.append(this.scroller, plus, this.picker.trigger, this.picker.list);
    } else {
      this.scroller = undefined;
      this.picker = undefined;
    }
  }

  get activeTabId(): string {
    return this._activeTabId;
  }

  /**
   * Handle a `tabs` message: update activeTabId, render, GC caches (S3 tabCache +
   * W3 tool caches via onTabsReplaced), and restore the incoming tab's view-state
   * when MY OWN displayed session changed. The outgoing tab's view-state was
   * already saved on the preceding `save_tab_view` signal (B1 #7).
   *
   * D-1 (§6.2): `tabs` is now broadcast to every face (allSurfaces), not just
   * the surface that triggered the switch, so "activeTabId changed" no longer
   * means "my own session changed" — a face showing an unrelated, unchanged
   * session receives this same broadcast. The restore (and, M-8/L-1, the
   * `_activeTabId` tracking used by saveTabState) must key off
   * `consumeDisplayedSessionChanged()`, not off comparing tab ids.
   */
  handleTabs(
    tabs: TabInfo[],
    activeTabId: string,
    statuses?: Readonly<Record<string, SessionStatus>>,
    bindings?: Readonly<Record<string, WorktreeDisplay>>,
  ): void {
    const prevTabId = this._activeTabId;
    // Always consumed, even when seeded and about to be ignored below: this is a
    // single-consumer flag (renderers.ts:75-79) and skipping the read would leave
    // it set for a later, unrelated `tabs` message (§5.3).
    const ownSessionChanged = this.deps.consumeDisplayedSessionChanged();
    // Track activeTabId as MY OWN tab only when it actually is mine: either my
    // displayed session just changed to become the (new) active one, or this is
    // the very first `tabs` I have ever received (webview init — always a
    // self-targeted send, never a broadcast about another face's switch; see
    // M-6). Otherwise keep my previous tab id so a later `save_tab_view` still
    // saves under MY tab, not the globally active one (L-1).
    // A seeded (editor) face never adopts: its own tab is fixed for its whole
    // lifetime (I4), so the global active tab id is never "mine" (§5.3).
    if (!this.seeded && (!prevTabId || ownSessionChanged)) {
      this._activeTabId = activeTabId;
    }
    // Only the strip drawing is gated. Everything below this line must keep
    // running on an editor face: onTabsReplaced is the sole driver of the tool
    // cache GC, and consumeDisplayedSessionChanged above is a single-consumer
    // flag. An early return at the top of handleTabs would kill both.
    if (this.drawsStrip) {
      this.renderTabs(tabs, activeTabId, statuses, bindings);
    }

    // S3: drop tabCache entries for tabs that no longer exist. The incoming
    // activeTabId is always kept live (defensive; the host guarantees ≥1 tab).
    const liveTabIds = new Set(tabs.map((t) => t.tabId));
    liveTabIds.add(activeTabId);
    for (const id of this.tabCache.keys()) {
      if (!liveTabIds.has(id)) this.tabCache.delete(id);
    }

    // W3: prune tool caches keyed by the live sessionId set.
    this.onTabsReplaced?.(tabs.map((t) => t.sessionId));

    // `prevTabId &&` keeps suppressing restore on the very first `tabs` (webview
    // reload) — unchanged from before D-1 (M-6). `ownSessionChanged` replaces
    // the old `prevTabId !== activeTabId` comparison as the D-1 gate. A seeded
    // (editor) face never restores: its own tab never changes, so there is no
    // "switch back to my tab" event this cache exists to serve (§5.3).
    if (!this.seeded && prevTabId && ownSessionChanged) {
      this.restoreTabState(activeTabId);
    }
  }

  /**
   * Handle a `session_statuses` message: replace the dot of each drawn tab in place, leaving the
   * rest of the strip alone. A full redraw would close a rename input that is open (without
   * sending it), and the `tabs` path reads the single-consumer `consumeDisplayedSessionChanged`
   * flag. A tab whose session is not in `statuses` loses its dot. No-op on a face that does not
   * draw the strip.
   */
  handleStatuses(statuses: Readonly<Record<string, SessionStatus>>): void {
    if (!this.drawsStrip) return;
    this.lastStatuses = statuses;
    this.updatePicker();
    for (const el of Array.from(this.el.querySelectorAll<HTMLElement>(".tab-item"))) {
      const sessionId = el.dataset.sessionId;
      const status = sessionId === undefined ? undefined : statuses[sessionId];
      const old = el.querySelector(".tab-status");
      if (old?.getAttribute("data-status") === status) continue;
      old?.remove();
      if (status) el.insertBefore(this.statusDot(status), el.firstChild);
    }
  }

  /**
   * Handle a `session_bindings` message: replace the worktree suffix of each drawn tab in place,
   * leaving the rest of the strip alone (a full redraw would close an open rename input). A tab
   * whose session is not in `bindings` loses its suffix. No-op on a face that does not draw the
   * strip.
   */
  handleBindings(bindings: Readonly<Record<string, WorktreeDisplay>>): void {
    if (!this.drawsStrip) return;
    this.lastBindings = bindings;
    this.updatePicker();
    for (const el of Array.from(this.el.querySelectorAll<HTMLElement>(".tab-item"))) {
      const sessionId = el.dataset.sessionId;
      const display = sessionId === undefined ? undefined : bindings[sessionId];
      const old = el.querySelector<HTMLElement>(".tab-worktree");
      if (!display) {
        old?.remove();
        continue;
      }
      const next = this.worktreeSuffix(display);
      if (old && old.textContent === next.textContent && old.title === next.title) continue;
      if (old) old.replaceWith(next);
      else el.insertBefore(next, el.querySelector(".tab-close"));
    }
  }

  /** Hands the drop-down the last drawn tabs; it rebuilds its rows only while it is open. */
  private updatePicker(): void {
    this.picker?.update({
      tabs: this.lastTabs,
      activeTabId: this.lastActiveTabId,
      statuses: this.lastStatuses,
      bindings: this.lastBindings,
    });
  }

  /**
   * Switches to `tab` from the strip or the drop-down. Nothing is sent for the tab already
   * active in the drawing (`currentActiveTabId`).
   */
  private switchTo(tab: TabInfo, currentActiveTabId: string): void {
    if (tab.tabId === currentActiveTabId) return;
    // D-1/L-1: save under MY OWN tab (`_activeTabId`), not `currentActiveTabId` (the
    // render-time param = the globally active tab). Since `tabs` now broadcasts to
    // every face, a background face's strip can render with a `currentActiveTabId`
    // that isn't its own tab; saving under it would clobber that OTHER tab's cache.
    this.saveTabState(this._activeTabId);
    this.deps.postMsg({
      kind: "tab_switch",
      sessionId: tab.sessionId,
      sessionPath: tab.sessionPath,
    });
  }

  /**
   * Books one frame that scrolls the active tab into view, when the active tab differs from
   * the one last scrolled to. A frame rather than now: a hidden sidebar webview handles
   * `tabs` with a layout width that is not the sidebar's, and its frames do not run until
   * it is shown again, so the scroll is measured at the width it is shown with.
   */
  private scheduleReveal(currentActiveTabId: string): void {
    this.revealTargetTabId = currentActiveTabId;
    if (this.revealTargetTabId === this.lastRevealedTabId || this.revealFrame !== 0) return;
    this.revealFrame = requestAnimationFrame(() => {
      this.revealFrame = 0;
      if (this.revealTargetTabId === this.lastRevealedTabId) return;
      const item = this.scroller?.querySelector<HTMLElement>(".tab-item.active");
      if (!item) return;
      item.scrollIntoView({ block: "nearest", inline: "nearest" });
      this.lastRevealedTabId = this.revealTargetTabId;
    });
  }

  /** The tail of a bound tab: ` <worktree name>`, with the full binding as `title`. */
  private worktreeSuffix(display: WorktreeDisplay): HTMLSpanElement {
    const span = document.createElement("span");
    span.className = "tab-worktree";
    span.textContent = ` ${display.name}`;
    if (display.stopped) {
      span.dataset.stopped = "true";
      span.title = `Binding stopped: ${display.root || display.name} not found`;
    } else {
      span.title = `Bound to ${display.root}${display.branch ? ` (branch ${display.branch})` : ""}`;
    }
    return span;
  }

  /** The dot of a tab: a `●` in the state's color, its label as `title` and `aria-label`. */
  private statusDot(status: SessionStatus): HTMLSpanElement {
    const mark = SESSION_STATUS_DOT[status];
    const dot = document.createElement("span");
    dot.className = "tab-status";
    dot.dataset.status = status;
    dot.textContent = "●";
    dot.style.color = mark.color;
    dot.style.flex = "none";
    dot.title = mark.label;
    dot.setAttribute("role", "img");
    dot.setAttribute("aria-label", mark.label);
    return dot;
  }

  /**
   * Seed the active tab's cached input draft with a freshly injected value (inject_text
   * / handoff). Uses the entry-provided view toggles for a new cache entry. No-op when
   * there is no active tab. See restoreTabState's deferred rAF re-read (handoff).
   */
  seedDraft(injected: string): void {
    if (!this._activeTabId) return;
    const existing = this.tabCache.get(this._activeTabId);
    if (existing) {
      existing.inputDraft = injected;
      existing.seeded = true;
    } else {
      this.tabCache.set(this._activeTabId, {
        inputDraft: injected,
        seeded: true,
        ...this.deps.captureViewToggles(),
      });
    }
  }

  saveTabState(tabId: string): void {
    if (!tabId) return;
    const scrollEl = this.deps.getScrollContainer();
    const textarea = this.deps.getInputTextarea();
    // While this tab's restore is still pending, the DOM does not show its saved
    // position yet; measuring now would overwrite that position with a wrong one.
    const pending =
      this.pendingRestoreTabId === tabId ? this.tabCache.get(tabId)?.scroll : undefined;
    this.tabCache.set(tabId, {
      scroll: pending ?? (scrollEl ? this.measureScroll(scrollEl) : undefined),
      inputDraft: textarea?.value ?? "",
      ...this.deps.captureViewToggles(),
    });
  }

  /**
   * Drops a scroll restore that is still waiting for the render. For a jump the user
   * made meanwhile: the restore would otherwise overwrite it. A save after this
   * measures the DOM instead of keeping the stored position.
   */
  cancelPendingScrollRestore(): void {
    this.restoreGen++;
    this.pendingRestoreTabId = undefined;
  }

  private measureScroll(scrollEl: HTMLElement): TabScrollState {
    const atBottom = this.deps.ui.autoScroll;
    const anchor = atBottom ? undefined : captureAnchor(scrollEl);
    return anchor
      ? { atBottom, scrollTop: scrollEl.scrollTop, anchor }
      : { atBottom, scrollTop: scrollEl.scrollTop };
  }

  private restoreTabState(tabId: string): void {
    const cached = this.tabCache.get(tabId);
    // Restore pure view toggles only. Activity, model, thinkingLevel, and the ext
    // working message are owned by the host snapshot / extension-UI replay, which
    // are pushed BEFORE this `tabs` message on switch — restoring them from cache
    // here would clobber the authoritative values with stale ones. (K+O / P)
    // applyViewToggles (entry-owned) also runs the TL-4 display gate + steer sync.
    this.deps.applyViewToggles(
      cached
        ? {
            systemPromptExpanded: cached.systemPromptExpanded,
            todolistStepsExpanded: cached.todolistStepsExpanded,
            simpleMode: cached.simpleMode,
          }
        : undefined,
    );
    // Synchronous, so a ResizeObserver callback that fires before the rAF below
    // acts on this tab's follow state, not the previous tab's.
    this.deps.ui.setAutoScroll(cached?.scroll ? cached.scroll.atBottom : true);
    requestAnimationFrame(() => {
      // Re-read the cache at rAF time rather than using the value captured when
      // restoreTabState was called: an inject_text (e.g. /handoff seeding the new
      // tab's editor draft) may have populated this tab's cache synchronously
      // after the `tabs` message but before this deferred restore runs. Using the
      // stale captured value would clobber that freshly-injected draft. (handoff)
      const fresh = this.tabCache.get(tabId);
      // Restore the editor via ui.setInput (the canonical Lit-aware setter) instead
      // of a raw textarea.value= on a Lit-controlled element — the latter races
      // with Lit's async render and the inject_text path, producing intermittent
      // loss of the injected draft. (handoff)
      if (fresh) {
        if (this.deps.ownsDraft) return;
        this.deps.ui.setInput(
          fresh.seeded ? fresh.inputDraft : this.deps.reprefixDraft(fresh.inputDraft),
        );
        this.deps.onInputWritten?.();
      } else {
        // No cache (freshly-created tab): restore the current pj:/mode: prefix as
        // the default draft rather than clearing to "". Computed here at rAF time
        // so it is correct regardless of whether the `project_list` message
        // (which updates the selector) arrived before or after this rAF fires —
        // removing the seed-vs-rAF ordering dependency. (pj-prefix task, F1)
        if (!this.deps.ownsDraft) {
          this.deps.ui.setInput(this.deps.getDefaultDraft());
          this.deps.onInputWritten?.();
        }
      }
    });
    // The scroll is restored separately from the draft (whose rAF timing above is
    // kept): it waits for the new history to render, then one more frame for layout.
    void this.restoreScroll(tabId);
  }

  private async restoreScroll(tabId: string): Promise<void> {
    const gen = ++this.restoreGen;
    this.pendingRestoreTabId = tabId;
    try {
      await this.deps.whenRendered().catch(() => {});
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (gen !== this.restoreGen || this._activeTabId !== tabId) return;
      const scrollEl = this.deps.getScrollContainer();
      if (!scrollEl) return;
      const saved = this.tabCache.get(tabId)?.scroll;
      // Again just before the assignment: a scroll event since the `tabs` message (the
      // old scrollTop clamped by a shorter history) can have turned auto-scroll back on,
      // and the ResizeObserver after this frame's layout would then pull the view to the end.
      this.deps.ui.setAutoScroll(!saved || saved.atBottom);
      if (!saved || saved.atBottom) {
        scrollEl.scrollTop = scrollEl.scrollHeight;
        return;
      }
      const anchored = saved.anchor ? resolveAnchor(scrollEl, saved.anchor) : undefined;
      scrollEl.scrollTop = anchored ?? saved.scrollTop;
    } finally {
      if (gen === this.restoreGen) this.pendingRestoreTabId = undefined;
    }
  }

  private renderTabs(
    tabs: TabInfo[],
    currentActiveTabId: string,
    statuses?: Readonly<Record<string, SessionStatus>>,
    bindings?: Readonly<Record<string, WorktreeDisplay>>,
  ): void {
    // Only the scroller's content is rebuilt: the new-session button and the drop-down's
    // trigger and list stay, keeping the focus, an open list and the horizontal scroll position.
    const tabStrip = this.scroller!;
    // Close an open rename input first, sending nothing: removing a focused input fires a
    // synchronous blur, which would otherwise commit the half-typed name.
    this.closeRenameInput?.();
    tabStrip.innerHTML = "";
    // D5/F9: always show the strip, even with zero tabs, so the new-session button can
    // never disappear.
    this.el.style.display = "flex";

    for (const tab of tabs) {
      const isActive = tab.tabId === currentActiveTabId;
      const el = document.createElement("div");
      el.className = "tab-item" + (isActive ? " active" : "");
      el.dataset.sessionId = tab.sessionId;

      const status = statuses?.[tab.sessionId];
      if (status) el.appendChild(this.statusDot(status));

      const label = document.createElement("span");
      label.className = "tab-label";
      label.textContent = tab.name;
      label.title = tab.name;
      label.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        const input = document.createElement("input");
        input.className = "tab-rename-input";
        input.value = tab.name;
        input.addEventListener("click", (ev) => ev.stopPropagation());
        let closed = false;
        const closeInput = (shownName: string) => {
          if (closed) return;
          closed = true;
          input.removeEventListener("keydown", onKeydown);
          input.removeEventListener("blur", commit);
          label.textContent = shownName;
          label.title = shownName;
          label.style.display = "";
          input.remove();
          if (this.closeRenameInput === discard) this.closeRenameInput = undefined;
        };
        const discard = () => closeInput(tab.name);
        const commit = () => {
          const val = input.value.trim();
          if (val && val !== tab.name) {
            closeInput(val);
            this.deps.postMsg({ kind: "tab_rename", sessionId: tab.sessionId, name: val });
          } else {
            discard();
          }
        };
        const onKeydown = (ev: KeyboardEvent) => {
          if (ev.isComposing || ev.keyCode === 229 || ev.key === "Process") return;
          if (ev.key === "Enter") {
            ev.preventDefault();
            commit();
          }
          if (ev.key === "Escape") discard();
        };
        input.addEventListener("keydown", onKeydown);
        input.addEventListener("blur", commit);
        this.closeRenameInput = discard;
        label.style.display = "none";
        el.insertBefore(input, label.nextSibling);
        input.focus();
        input.select();
      });
      el.appendChild(label);

      // The binding goes in its own span, not in the label: the rename input starts from
      // `tab.name` and the label's text is that name.
      const display = bindings?.[tab.sessionId];
      if (display) el.appendChild(this.worktreeSuffix(display));

      const close = document.createElement("span");
      close.className = "tab-close";
      close.textContent = "×";
      close.title = "Close tab";
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        this.deps.postMsg({ kind: "tab_close", sessionId: tab.sessionId });
      });
      el.appendChild(close);

      el.addEventListener("click", () => this.switchTo(tab, currentActiveTabId));

      tabStrip.appendChild(el);
    }

    this.lastTabs = tabs;
    this.lastActiveTabId = currentActiveTabId;
    this.lastStatuses = statuses;
    this.lastBindings = bindings;
    this.updatePicker();
    this.scheduleReveal(currentActiveTabId);
  }
}
