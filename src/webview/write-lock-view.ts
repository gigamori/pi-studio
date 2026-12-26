/**
 * Restricted access: the write lock as a member's page shows it (ui-guide.md, the page's part of
 * the write lock). Only a page of Restricted access builds this; the faces of VS Code and the other
 * browser pages never get `write_lock`.
 *
 * The page's writer sees nothing of it. A viewer sees a bar above the input box that says who uses
 * the chat and why the viewer cannot write (in use, the writer's connection dropped, a run goes on
 * with nobody at it, nobody holds it, a read-only VS Code chat), with "Try again" (enabled when
 * the host says a retry can take the lock) and "Fork". While the page is a viewer, the input box
 * and the controls that change the session are disabled (the `pi-write-viewer` class, webview.css)
 * and unreachable with the keyboard (`inert`), the input box says that it is read only, a question
 * the session asks is shown in the bar instead of a dialog it could not answer, and a message a
 * viewer may not send is not sent (`mayPost`): the host would refuse it.
 *
 * The same view also holds the page's connection (page.ts tells it with PAGE_CONNECTION_EVENT). A
 * page whose socket is closed, for good or until it reloads, cannot send: its input box is disabled
 * with a placeholder that says so, what was typed stays in it, and nothing is sent (`mayPost`).
 */

import { viewerMessageAllowed } from "../browser/policy.ts";
import type { ViewBoundMsg, WriteLockShownState } from "./protocol.ts";

export type WriteLockMsg = Extract<ViewBoundMsg, { kind: "write_lock" }>;
export type WriteRefusedMsg = Extract<ViewBoundMsg, { kind: "write_refused" }>;

/** The class the chat carries while the page is a viewer; webview.css disables the controls by it. */
export const VIEWER_CLASS = "pi-write-viewer";

/** The class the chat carries while the page's connection is closed; webview.css disables the controls by it. */
export const STOPPED_CLASS = "pi-page-stopped";

/** What the page's connection is (page.ts: PAGE_CONNECTION_GLOBAL). */
export type PageConnection = "open" | "reconnecting" | "stopped";

/** The name of the event and of the global page.ts tells the connection with (the same names as there). */
export const PAGE_CONNECTION_EVENT = "pi-page-connection";
export const PAGE_CONNECTION_GLOBAL = "__PI_PAGE_CONNECTION__";

export function isPageConnection(value: unknown): value is PageConnection {
  return value === "open" || value === "reconnecting" || value === "stopped";
}

/** What the input box says while the page cannot send. The page's banner says why and what to do. */
export function connectionPlaceholder(state: PageConnection): string {
  return state === "stopped"
    ? "This page has stopped. Follow the message at the top of the page."
    : "Reconnecting... You can type again when this page is ready.";
}

/** What a viewer's input box says. The bar above it says why, and what to do. */
export const VIEWER_PLACEHOLDER = "You can only read this chat. See the message above.";

/** What the page says of a send that reached it while it cannot send. */
export function connectionRefusalText(state: PageConnection): string {
  return state === "stopped"
    ? "This page has stopped, so nothing was sent. Follow the message at the top of the page."
    : "This page is reconnecting, so nothing was sent. Try again when it is ready.";
}

/** The controls of the input box a viewer, or a page whose connection is closed, cannot serve (webview.css disables them too). */
const LOCKED_CONTROLS =
  "button:not(#sdk-simple-mode-btn):not(#sdk-browser-sessions-btn):not(#sdk-copy-session-id-btn), select";

/** What a page whose connection is closed still does itself: a link opens in the browser. */
const LOCAL_KINDS: ReadonlySet<string> = new Set(["open_external"]);

/** Messages the page sends about the lock itself: a viewer sends them. */
const LOCK_KINDS: ReadonlySet<string> = new Set(["write_claim", "write_retry"]);

/** Whether a viewer may send `msg`: what the host lets a viewer do (viewerMessageAllowed). */
export function viewerMayPost(msg: unknown): boolean {
  if (!msg || typeof msg !== "object") return false;
  const outer = msg as { kind?: unknown; action?: unknown };
  const action = (outer.kind === "composer_dispatch" ? outer.action : outer) as {
    kind?: unknown;
    label?: unknown;
    text?: unknown;
    pickerId?: unknown;
  } | null;
  if (!action || typeof action.kind !== "string") return false;
  if (LOCK_KINDS.has(action.kind)) return true;
  return viewerMessageAllowed(action.kind as never, {
    ...(typeof action.label === "string" ? { label: action.label } : {}),
    ...(typeof action.text === "string" ? { text: action.text } : {}),
    ...(typeof action.pickerId === "string" ? { pickerId: action.pickerId } : {}),
  });
}

/** Who a text names: the member id the host sent, or a stand-in when it sent none. */
function who(writer: string | undefined): string {
  return writer ?? "Another member";
}

/** What the bar says of the lock a viewer sees. */
export function viewerLockText(lock: Pick<WriteLockMsg, "writer" | "state">): string {
  const state: WriteLockShownState = lock.state ?? (lock.writer ? "held" : "free");
  switch (state) {
    case "history":
      return "This is a chat from VS Code, shown read only. Fork it to go on in a new chat of your own.";
    case "grace":
      return `${who(lock.writer)} lost the connection to this chat. It stays theirs for a short while in case they come back. You can read along.`;
    case "running":
      return `${who(lock.writer)} left this chat while a reply is still being written. Only ${who(lock.writer)} can write in it until the reply ends. You can read along.`;
    case "free":
      return "Nobody is using this chat now. Press Try again to write in it.";
    case "held":
      return `${who(lock.writer)} is using this chat. Only ${who(lock.writer)} can send messages, stop a reply or answer questions here. You can read along.`;
  }
}

/** Why "Try again" is disabled. */
export function retryUnavailableText(lock: Pick<WriteLockMsg, "writer" | "state">): string {
  return lock.state === "running"
    ? `You can try again when ${who(lock.writer)}'s reply ends.`
    : `You can try again when ${who(lock.writer)} leaves this chat.`;
}

/** What the bar says when a retry did not take the lock. */
export function retryLostText(writer: string | undefined): string {
  return writer
    ? `${writer} started using this chat first.`
    : "Could not start using this chat. Try again in a moment.";
}

/** What the bar says when the host refused something to this viewer. */
export function refusedText(writer: string | undefined): string {
  return `Read only: only ${who(writer)} can do that in this chat.`;
}

/** A question the session asks, as a viewer's bar shows it. */
export interface ViewedQuestion {
  readonly dialogId: string;
  readonly text: string;
}

export interface WriteLockViewDeps {
  /** Send a message to the host (the page's wrapped postMessage). */
  readonly post: (msg: unknown) => void;
  /** The chat element: it carries VIEWER_CLASS while the page is a viewer. */
  readonly chat: () => HTMLElement | undefined;
  /** The input box, when it is drawn. */
  readonly textarea: () => HTMLTextAreaElement | null;
  /** The page became a viewer, or stopped being one: called before the view is drawn for it. */
  readonly onViewerChange?: (viewer: boolean) => void;
}

export class WriteLockView {
  readonly el: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly noteEl: HTMLElement;
  private readonly questionsEl: HTMLElement;
  private readonly retryBtn: HTMLButtonElement;
  private readonly forkBtn: HTMLButtonElement;
  private lock: WriteLockMsg | undefined;
  private state: PageConnection = "open";
  private retrying = false;
  private readonly questions = new Map<string, string>();
  private card: Element | null = null;
  private watcher: MutationObserver | undefined;
  private readonly guarded = new WeakSet<Element>();

  constructor(private readonly deps: WriteLockViewDeps) {
    this.el = document.createElement("div");
    this.el.id = "pi-write-lock";
    this.el.className = "pi-write-lock";
    this.el.setAttribute("role", "status");
    this.el.hidden = true;

    const row = document.createElement("div");
    row.className = "pi-write-lock-row";
    this.textEl = document.createElement("span");
    this.textEl.className = "pi-write-lock-text";
    const buttons = document.createElement("span");
    buttons.className = "pi-write-lock-buttons";
    this.retryBtn = document.createElement("button");
    this.retryBtn.id = "pi-write-lock-retry";
    this.retryBtn.type = "button";
    this.retryBtn.textContent = "Try again";
    this.retryBtn.addEventListener("click", () => this.retry());
    this.forkBtn = document.createElement("button");
    this.forkBtn.id = "pi-write-lock-fork";
    this.forkBtn.type = "button";
    this.forkBtn.textContent = "Fork";
    this.forkBtn.title = "Copy this chat up to a message you pick into a new chat of your own";
    this.forkBtn.addEventListener("click", () => this.deps.post({ kind: "fork" }));
    buttons.append(this.retryBtn, this.forkBtn);
    row.append(this.textEl, buttons);

    this.noteEl = document.createElement("div");
    this.noteEl.className = "pi-write-lock-note";
    this.noteEl.hidden = true;
    this.questionsEl = document.createElement("div");
    this.questionsEl.className = "pi-write-lock-questions";
    this.questionsEl.hidden = true;
    this.el.append(row, this.questionsEl, this.noteEl);
  }

  /** Whether the page shows its session as a viewer. */
  get viewer(): boolean {
    return this.lock?.role === "viewer";
  }

  /** What the page's connection is now. */
  get connection(): PageConnection {
    return this.state;
  }

  /** The page's connection changed (page.ts). The input box is disabled while it is not open. */
  setConnection(state: unknown): void {
    if (!isPageConnection(state) || state === this.state) return;
    this.state = state;
    this.paint();
  }

  /** The host told this page where the lock of its session stands. */
  update(lock: WriteLockMsg): void {
    const before = this.lock;
    this.lock = lock;
    if ((before?.role === "viewer") !== this.viewer) this.deps.onViewerChange?.(this.viewer);
    if (before && before.sessionId !== lock.sessionId) {
      this.questions.clear();
      this.setNote("");
    } else if (before && (before.state !== lock.state || before.writer !== lock.writer)) {
      // A note of the lock as it stood before (a refusal) no longer fits.
      this.setNote("");
    }
    if (this.retrying) {
      this.retrying = false;
      this.setNote(lock.role === "viewer" ? retryLostText(lock.writer) : "");
    } else if (lock.role === "writer") {
      this.setNote("");
    }
    if (lock.role === "writer") this.questions.clear();
    this.paint();
  }

  /** The host refused something this page sent as a viewer. */
  refused(msg: WriteRefusedMsg): void {
    this.setNote(refusedText(msg.writer ?? this.lock?.writer));
  }

  /**
   * Whether the page may send `msg` now. A viewer's message that the host would refuse is not sent;
   * the bar says why instead.
   */
  mayPost(msg: unknown): boolean {
    if (this.state !== "open") {
      const kind = (msg as { kind?: unknown } | null)?.kind;
      return typeof kind === "string" && LOCAL_KINDS.has(kind);
    }
    if (!this.viewer || viewerMayPost(msg)) return true;
    this.setNote(refusedText(this.lock?.writer));
    return false;
  }

  /**
   * A question of the session (`confirm`, `input`, `ask_user`, a select): a viewer shows its text in
   * the bar instead of a dialog it could not answer. True when the page took it that way.
   */
  holdQuestion(question: ViewedQuestion): boolean {
    if (!this.viewer) return false;
    this.questions.set(question.dialogId, question.text);
    this.paint();
    return true;
  }

  /** The host closed question `dialogId` (with none, every question): it was answered or withdrawn. */
  questionGone(dialogId: string | undefined): void {
    if (dialogId === undefined) {
      if (this.questions.size === 0) return;
      this.questions.clear();
    } else if (!this.questions.delete(dialogId)) {
      return;
    }
    if (this.viewer) this.setNote("The question was answered or withdrawn.");
    this.paint();
  }

  /** Why a send that reached the page was not sent. */
  refusalText(): string {
    return this.state === "open"
      ? "Read only: another member is using this chat."
      : connectionRefusalText(this.state);
  }

  /** Draw the bar and the chat's state again (the input box may have been drawn anew). */
  paint(): void {
    const lock = this.lock;
    const viewer = lock?.role === "viewer";
    const closed = this.state !== "open";
    const locked = viewer || closed;
    this.deps.chat()?.classList.toggle(VIEWER_CLASS, viewer);
    document.body.classList.toggle(VIEWER_CLASS, viewer);
    this.deps.chat()?.classList.toggle(STOPPED_CLASS, closed);
    document.body.classList.toggle(STOPPED_CLASS, closed);
    const textarea = this.deps.textarea();
    if (textarea) {
      if (locked) {
        textarea.disabled = true;
        textarea.dataset.piWriteViewer = "1";
      } else if (textarea.dataset.piWriteViewer) {
        delete textarea.dataset.piWriteViewer;
        textarea.disabled = false;
      }
      const placeholder = closed
        ? connectionPlaceholder(this.state)
        : viewer
          ? VIEWER_PLACEHOLDER
          : undefined;
      if (placeholder !== undefined) {
        textarea.dataset.piPlaceholder ??= textarea.placeholder;
        textarea.placeholder = placeholder;
      } else if (textarea.dataset.piPlaceholder !== undefined) {
        textarea.placeholder = textarea.dataset.piPlaceholder;
        delete textarea.dataset.piPlaceholder;
      }
      // A control the pointer cannot reach (webview.css) is still reached with the keyboard: the
      // send button focused and pressed. Inert, it takes neither.
      const card = textarea.closest(".rounded-xl");
      if (card) this.guardAttach(card);
      this.watch(locked ? card : null);
      for (const el of card?.querySelectorAll<HTMLElement>(
        locked ? LOCKED_CONTROLS : "[data-pi-page-inert]",
      ) ?? []) {
        el.toggleAttribute("inert", locked);
        if (locked) el.dataset.piPageInert = "1";
        else delete el.dataset.piPageInert;
      }
    } else {
      this.watch(null);
    }
    this.el.hidden = !viewer;
    if (!lock || !viewer) return;
    this.textEl.textContent = viewerLockText(lock);
    const history = lock.state === "history";
    this.retryBtn.hidden = history;
    this.retryBtn.disabled = !lock.canRetry;
    this.retryBtn.title = lock.canRetry
      ? "Start using this chat, if nobody else does first"
      : retryUnavailableText(lock);
    this.forkBtn.hidden = !lock.canFork;
    this.questionsEl.textContent = "";
    for (const text of this.questions.values()) {
      const line = document.createElement("div");
      line.className = "pi-write-lock-question";
      line.textContent = `${who(lock.writer)} is asked: ${text}`;
      this.questionsEl.appendChild(line);
    }
    this.questionsEl.hidden = this.questions.size === 0;
  }

  /**
   * While the box is locked, the editor still draws controls later (the stop button when a run
   * starts, the send button when it ends): draw again when the card's children change, so those
   * are unreachable too.
   */
  private watch(card: Element | null): void {
    if (card === this.card) return;
    this.watcher?.disconnect();
    this.card = card;
    if (!card) return;
    this.watcher ??= new MutationObserver(() => this.paint());
    this.watcher.observe(card, { childList: true, subtree: true });
  }

  /**
   * The editor takes a dropped or pasted file whatever its controls say (pi-web-ui MessageEditor).
   * While the box is locked the card swallows both, so a viewer or a stopped page gets no
   * attachment tile that it could not send.
   */
  private guardAttach(card: Element): void {
    if (this.guarded.has(card)) return;
    this.guarded.add(card);
    const swallow = (event: Event) => {
      if (this.viewer || this.state !== "open") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    for (const type of ["dragover", "drop", "paste"]) card.addEventListener(type, swallow, true);
  }

  private retry(): void {
    if (!this.lock?.canRetry) return;
    this.retrying = true;
    this.setNote("");
    this.deps.post({ kind: "write_retry" });
  }

  private setNote(text: string): void {
    this.noteEl.textContent = text;
    this.noteEl.hidden = !text;
  }
}
