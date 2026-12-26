/**
 * Timeline jump navigation: four buttons (first message, previous / next message you
 * sent, latest message) and the keys that do the same. `el` is the toolbar itself; the
 * caller places it (the copy bar above the input), outside the scroll container, so it
 * covers nothing in the timeline. It moves nothing but the scroll container's scrollTop.
 * It is always shown; a button that cannot move is marked aria-disabled.
 *
 * DOM only. Like tabs.ts, this module has no pi-web-ui runtime import (types only); the
 * scroll container and the follow state come in through JumpNavDeps.
 *
 * What the structure relies on (see ui-guide's jump-navigation section):
 * - Neither the toolbar nor its children carry `.max-w-3xl`, `.mx-auto` or
 *   `.overflow-y-auto`: pi-web-ui finds the scroll container and its content box by those
 *   classes.
 * - The glyphs are SVG, so there is no text node for the search, linkify or a selection
 *   copy to pick up.
 * - What is available is re-measured on a scroll event, when the scroll container or
 *   <message-list> changes size (ResizeObserver), and after each jump. A panel or window
 *   that shrinks while scrollTop stays put fires no scroll event, so the scroll container
 *   itself is observed too.
 */

import type { AgentInterface } from "@gigamori/pi-web-ui";
import {
  ArrowDownToLine,
  ArrowUpToLine,
  ChevronDown,
  ChevronUp,
  createElement,
  type IconNode,
} from "lucide";
import { messageItems } from "./scroll-anchor.ts";

export type JumpAction = "first" | "prevUser" | "nextUser" | "latest";

export interface JumpNavDeps {
  ui: Pick<AgentInterface, "setAutoScroll" | "autoScroll">;
  getScrollContainer(): HTMLElement | null;
  /** Drops a tab scroll restore that has not been applied yet (TabsController). */
  cancelPendingScrollRestore(): void;
}

/** A user message whose top is within this many px of the top edge counts as reached. */
const EDGE_EPS = 4;
/** Within this many px of the end counts as at the end. */
const END_EPS = 1;

interface ButtonSpec {
  action: JumpAction;
  label: string;
  shown: string;
  shortcut: string;
  icon: IconNode;
}

const BUTTONS: readonly ButtonSpec[] = [
  {
    action: "first",
    label: "Jump to first message",
    shown: "Ctrl+Home",
    shortcut: "Control+Home",
    icon: ArrowUpToLine,
  },
  {
    action: "prevUser",
    label: "Jump to previous message you sent",
    shown: "Alt+\u2191",
    shortcut: "Alt+ArrowUp",
    icon: ChevronUp,
  },
  {
    action: "nextUser",
    label: "Jump to next message you sent",
    shown: "Alt+\u2193",
    shortcut: "Alt+ArrowDown",
    icon: ChevronDown,
  },
  {
    action: "latest",
    label: "Jump to latest message",
    shown: "Ctrl+End",
    shortcut: "Control+End",
    icon: ArrowDownToLine,
  },
];

/**
 * The user message to move to: the last one whose top is above the scroller's top edge
 * (`prev`), or the first one whose top is below it (`next`). Only <user-message> items
 * count. They are in document order, so their tops increase and a binary search finds
 * the boundary.
 */
export function findUserTarget(
  scroller: HTMLElement,
  direction: "prev" | "next",
): HTMLElement | undefined {
  const users = messageItems(scroller).filter((el) => el.tagName === "USER-MESSAGE");
  const refTop = scroller.getBoundingClientRect().top;
  const topOf = (el: HTMLElement) => el.getBoundingClientRect().top;
  let lo = 0;
  let hi = users.length;
  if (direction === "prev") {
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (topOf(users[mid]!) < refTop - EDGE_EPS) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 ? users[lo - 1] : undefined;
  }
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (topOf(users[mid]!) > refTop + EDGE_EPS) hi = mid;
    else lo = mid + 1;
  }
  return users[lo];
}

export interface JumpKeyEvent {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
}

const EDITABLE = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

function keyAction(e: JumpKeyEvent): JumpAction | undefined {
  if (e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
    if (e.key === "Home") return "first";
    if (e.key === "End") return "latest";
  }
  if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
    if (e.key === "ArrowUp") return "prevUser";
    if (e.key === "ArrowDown") return "nextUser";
  }
  return undefined;
}

function targetAllowed(target: EventTarget | null, regions: readonly Element[]): boolean {
  if (!target) return false;
  if (typeof Element !== "undefined" && target instanceof Element) {
    if (target.closest(EDITABLE)) return false;
    const doc = target.ownerDocument;
    if (target === doc.body || target === doc.documentElement) return true;
    return regions.some((region) => region.contains(target));
  }
  return (target as Partial<Node>).nodeType === 9;
}

/**
 * The jump a key press asks for, or undefined when it is not one of the four keys, an IME
 * is composing, an input element has the focus (the caret movement and a select's own
 * Alt+ArrowDown stay), or the focus is outside the page body and `regions`.
 */
export function jumpKeyAction(
  e: JumpKeyEvent,
  target: EventTarget | null,
  regions: readonly Element[],
): JumpAction | undefined {
  if (e.isComposing || e.key === "Process") return undefined;
  const action = keyAction(e);
  if (!action) return undefined;
  return targetAllowed(target, regions) ? action : undefined;
}

interface Metrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  distance: number;
}

function metrics(scroller: HTMLElement): Metrics {
  const { scrollTop, scrollHeight, clientHeight } = scroller;
  return {
    scrollTop,
    scrollHeight,
    clientHeight,
    distance: scrollHeight - scrollTop - clientHeight,
  };
}

interface Move {
  top: number;
  follow: boolean;
}

export class JumpNav {
  /** The toolbar element; the caller places it. */
  readonly el: HTMLDivElement;
  private readonly buttons = new Map<JumpAction, HTMLButtonElement>();
  private scroller: HTMLElement | null = null;
  private watchedScroller: HTMLElement | null = null;
  private watchedList: Element | null = null;
  private resizeObserver: ResizeObserver | undefined;
  private frame = 0;
  private readonly onScroll = () => this.schedule();

  constructor(private readonly deps: JumpNavDeps) {
    this.el = document.createElement("div");
    this.el.className = "pi-jump-nav";
    this.el.setAttribute("role", "toolbar");
    this.el.setAttribute("aria-label", "Timeline navigation");
    for (const spec of BUTTONS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "pi-jump-btn";
      button.setAttribute("data-jump", spec.action);
      button.setAttribute("aria-label", spec.label);
      button.setAttribute("aria-keyshortcuts", spec.shortcut);
      button.setAttribute("aria-disabled", "true");
      button.title = `${spec.label} (${spec.shown})`;
      button.append(createElement(spec.icon, { width: 16, height: 16, "aria-hidden": "true" }));
      this.buttons.set(spec.action, button);
      this.el.append(button);
    }
    this.el.addEventListener("click", (e) => {
      const button = (e.target as Element).closest("[data-jump]");
      const action = button?.getAttribute("data-jump") as JumpAction | null | undefined;
      if (action) this.run(action);
    });
  }

  /** Attaches to the current scroll container and recomputes which buttons can move. */
  refresh(): void {
    this.attach();
    this.update();
  }

  /** Runs one jump. Does nothing when the container is missing or the jump is unavailable. */
  run(action: JumpAction): void {
    const scroller = this.deps.getScrollContainer();
    if (!scroller) return;
    const move = this.plan(action, scroller);
    if (!move) return;
    this.deps.cancelPendingScrollRestore();
    // Before the assignment: a ResizeObserver that runs in between must see the new value.
    this.deps.ui.setAutoScroll(move.follow);
    scroller.scrollTop = move.top;
    this.refresh();
  }

  private plan(action: JumpAction, scroller: HTMLElement): Move | undefined {
    const m = metrics(scroller);
    switch (action) {
      case "first":
        return m.scrollTop > 0 ? { top: 0, follow: false } : undefined;
      case "latest":
        return m.distance <= END_EPS && this.deps.ui.autoScroll
          ? undefined
          : { top: m.scrollHeight, follow: true };
      case "prevUser":
      case "nextUser": {
        if (action === "nextUser" && m.distance <= END_EPS) return undefined;
        const target = findUserTarget(scroller, action === "prevUser" ? "prev" : "next");
        if (!target) return undefined;
        const offset = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        return { top: m.scrollTop + offset, follow: false };
      }
    }
  }

  private attach(): void {
    const scroller = this.deps.getScrollContainer();
    if (scroller !== this.scroller) {
      this.detach();
      this.scroller = scroller;
      if (scroller) scroller.addEventListener("scroll", this.onScroll);
    }
    this.watchList(scroller);
  }

  private detach(): void {
    this.scroller?.removeEventListener("scroll", this.onScroll);
    this.scroller = null;
    this.resizeObserver?.disconnect();
    this.watchedScroller = null;
    this.watchedList = null;
  }

  /**
   * Watches the scroll container and its <message-list>. disconnect() drops every target, so
   * when either changes both are observed again.
   */
  private watchList(scroller: HTMLElement | null): void {
    const list = scroller?.querySelector("message-list") ?? null;
    if (scroller === this.watchedScroller && list === this.watchedList) return;
    this.resizeObserver?.disconnect();
    this.watchedScroller = scroller;
    this.watchedList = list;
    if (!scroller || typeof ResizeObserver !== "function") return;
    this.resizeObserver ??= new ResizeObserver(() => this.schedule());
    this.resizeObserver.observe(scroller);
    if (list) this.resizeObserver.observe(list);
  }

  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.refresh();
    });
  }

  private update(): void {
    const scroller = this.scroller;
    for (const [action, button] of this.buttons) {
      const disabled = !scroller || this.plan(action, scroller) === undefined;
      if (disabled) button.setAttribute("aria-disabled", "true");
      else button.removeAttribute("aria-disabled");
    }
  }
}
