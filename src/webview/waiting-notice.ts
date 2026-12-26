/**
 * The line that tells a face with no tab strip (an editor face, a browser page) that another
 * session waits for the user. The sidebar marks the waiting tab on its strip and has no line.
 *
 * The line is drawn when a session other than the one this face shows has one of the states
 * `permission`, `question` and `auth` ({@link isBlockedStatus}) and a tab (the name and the place
 * to go come from the tab). It names the first such tab in the order of the tabs, with what that
 * session waits for (its permission, its answer, authentication), and counts the others of any of
 * the three. Open asks the host to take the user there; × hides the
 * line until a session that was not waiting when it was pressed starts waiting. Nothing is kept
 * past the webview's life: a reload shows the line again while a session waits.
 *
 * The line sits over the top of the chat area, out of the flow: a holder of no height is mounted
 * before the chat area, and the line is positioned inside it. Showing or hiding it moves neither
 * the timeline nor the input, and it takes no focus; while shown it covers the top right of the
 * timeline.
 *
 * The states come from the `tabs` message (`statuses`, absent when no session has one) and from
 * `session_statuses`; the session this face shows is read when the line is worked out, and the
 * entry calls {@link WaitingNotice.refresh} when a snapshot changes it.
 */
import type { TabInfo } from "./protocol.ts";
import {
  BLOCKED_WAIT_PHRASE,
  isBlockedStatus,
  SESSION_STATUS_DOT,
  type SessionStatus,
} from "./session-status.ts";

export interface WaitingNoticeDeps {
  /** The session this face shows; undefined before its first snapshot. */
  displayedSession(): string | undefined;
  /** Ask the host to take the user to `sessionId`. */
  open(sessionId: string): void;
}

export class WaitingNotice {
  /** The holder of no height, mounted right before the chat area. */
  readonly el: HTMLDivElement;
  private readonly line: HTMLDivElement;
  private readonly label: HTMLSpanElement;
  private readonly more: HTMLSpanElement;
  private tabs: readonly TabInfo[] = [];
  private statuses: Readonly<Record<string, SessionStatus>> = {};
  /** The sessions that were waiting when × was pressed. */
  private readonly dismissed = new Set<string>();
  /** The session Open goes to; undefined while the line is hidden. */
  private target: string | undefined;

  constructor(private readonly deps: WaitingNoticeDeps) {
    this.el = document.createElement("div");
    this.el.id = "waiting-notice";
    this.el.style.cssText = "position:relative;height:0;flex-shrink:0;";

    this.line = document.createElement("div");
    this.line.id = "waiting-notice-line";
    this.line.setAttribute("role", "status");
    this.line.style.cssText =
      "display:none;position:absolute;top:0;right:0;max-width:100%;box-sizing:border-box;z-index:40;height:26px;align-items:center;gap:6px;padding:0 4px 0 10px;white-space:nowrap;font-size:12px;line-height:26px;background:var(--card, oklch(0.18 0 0));color:var(--foreground, oklch(0.9 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-top:none;border-right:none;border-bottom-left-radius:6px;box-shadow:0 2px 6px oklch(0 0 0 / 0.3);";

    const dot = document.createElement("span");
    dot.textContent = "●";
    dot.setAttribute("aria-hidden", "true");
    dot.style.cssText = `flex:none;color:${SESSION_STATUS_DOT.question.color};`;

    this.label = document.createElement("span");
    this.label.style.cssText = "min-width:0;overflow:hidden;text-overflow:ellipsis;";

    this.more = document.createElement("span");
    this.more.style.cssText = "flex:none;opacity:0.8;";

    const open = this.button("waiting-notice-open", "Open", "Open the session that is waiting");
    open.addEventListener("click", () => {
      if (this.target !== undefined) this.deps.open(this.target);
    });
    const dismiss = this.button("waiting-notice-dismiss", "×", "Hide until another tab waits");
    dismiss.style.fontSize = "15px";
    dismiss.addEventListener("click", () => {
      for (const t of this.waitingTabs()) this.dismissed.add(t.sessionId);
      this.refresh();
    });

    this.line.append(dot, this.label, this.more, open, dismiss);
    this.el.append(this.line);
  }

  /** A `tabs` message: the open tabs, and their states (absent when no session has one). */
  handleTabs(
    tabs: readonly TabInfo[],
    statuses: Readonly<Record<string, SessionStatus>> | undefined,
  ): void {
    this.tabs = tabs;
    this.statuses = statuses ?? {};
    this.refresh();
  }

  /** A `session_statuses` message: the states of the loaded sessions. */
  handleStatuses(statuses: Readonly<Record<string, SessionStatus>>): void {
    this.statuses = statuses;
    this.refresh();
  }

  /** Work the line out again: call it when the session this face shows has changed. */
  refresh(): void {
    const waiting = this.waitingTabs();
    const ids = new Set(waiting.map((t) => t.sessionId));
    for (const id of this.dismissed) if (!ids.has(id)) this.dismissed.delete(id);
    const first = waiting[0];
    if (!first || waiting.every((t) => this.dismissed.has(t.sessionId))) {
      this.target = undefined;
      this.line.style.display = "none";
      return;
    }
    this.target = first.sessionId;
    const firstStatus = this.statuses[first.sessionId];
    const phrase = isBlockedStatus(firstStatus)
      ? BLOCKED_WAIT_PHRASE[firstStatus]
      : BLOCKED_WAIT_PHRASE.question;
    this.label.textContent = `"${first.name}" is waiting ${phrase}`;
    this.more.textContent = waiting.length > 1 ? `(+${waiting.length - 1})` : "";
    this.more.style.display = waiting.length > 1 ? "" : "none";
    this.line.style.display = "flex";
  }

  /** The tabs, in their order, whose session waits for the user and is not the one shown. */
  private waitingTabs(): TabInfo[] {
    const shown = this.deps.displayedSession();
    if (shown === undefined) return [];
    return this.tabs.filter(
      (t) => t.sessionId !== shown && isBlockedStatus(this.statuses[t.sessionId]),
    );
  }

  /** A button of the line. A press with a pointer leaves the focus where it was (the input). */
  private button(id: string, text: string, label: string): HTMLButtonElement {
    const b = document.createElement("button");
    b.id = id;
    b.type = "button";
    b.textContent = text;
    b.title = label;
    b.setAttribute("aria-label", label);
    b.style.cssText =
      "flex:none;background:transparent;border:none;color:inherit;cursor:pointer;padding:0 6px;font:inherit;line-height:24px;";
    b.addEventListener("mousedown", (e) => e.preventDefault());
    return b;
  }
}
