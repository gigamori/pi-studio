/**
 * Overlay / picker / region classes for Pi Studio's WebView.
 *
 * Phase 1 of the webview-entry.ts split: OverlayList / OverlayConfirm / OverlayInput /
 * OverlayInfo / OverlayCustom / ExtRegion depend only on the DOM and a
 * constructor-injected `postMsg` callback, with no module-scope state. Moved verbatim
 * from webview-entry.ts as a behavior-preserving mechanical extraction.
 *
 * Phase 2 completes the hold from Phase 1: OverlayTree is now here too. Its one
 * non-DOM dependency — the former module-scope `escTree()` — is satisfied by importing
 * the unified `esc` from renderers.ts. The dependency edge is one-way (overlays →
 * renderers); renderers.ts must not import this module, so there is no cycle.
 */

import { renderAnsi } from "./ansi-render.ts";
import { stripAnsiControl } from "./ansi-strip.ts";
import { openHereLink } from "./auth-panel.ts";
import { esc } from "./renderers.ts";
import type { TreeSummaryState, TreeNodeDTO } from "./protocol.ts";

// ── Reusable overlay list ───────────────────────────────────────────────────

export interface OverlayConfig<T> {
  id: string;
  matchText: (item: T, query: string) => boolean;
  renderItem: (item: T, active: boolean) => HTMLElement;
  onSelect: (item: T) => void;
  groupBy?: (item: T) => string | undefined;
  headerLabel?: (group: string) => string;
  placeholder?: string;
  maxHeight?: string;
  /** If false, only Escape or selection closes the overlay (default: true). */
  dismissOnOutsideClick?: boolean;
  /** If false, no keyboard handling on the filter input — click-only navigation (default: true). */
  keyboardEnabled?: boolean;
}

export class OverlayList<T> {
  readonly el: HTMLElement;
  private readonly filterEl: HTMLInputElement | null;
  private readonly listEl: HTMLElement;
  private items: T[] = [];
  private filtered: T[] = [];
  private cursor = 0;
  private active = false;
  private titleText?: string;
  onClose?: () => void;

  constructor(
    private readonly cfg: OverlayConfig<T>,
    hasFilter: boolean,
  ) {
    this.el = document.createElement("div");
    this.el.id = cfg.id;
    this.el.style.cssText = `display:none;position:absolute;bottom:100%;left:0;right:0;max-height:${cfg.maxHeight ?? "320px"};overflow-y:auto;background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:6px;margin-bottom:4px;z-index:100;box-shadow:0 -4px 12px oklch(0 0 0 / 0.4);`;

    if (hasFilter) {
      this.filterEl = document.createElement("input");
      this.filterEl.type = "text";
      this.filterEl.placeholder = cfg.placeholder ?? "Search...";
      this.filterEl.style.cssText =
        "width:100%;box-sizing:border-box;padding:8px 12px;background:var(--card, oklch(0.15 0 0));color:var(--foreground, oklch(0.9 0 0));border:none;border-bottom:1px solid var(--border, oklch(0.3 0 0));outline:none;font-size:13px;";
      this.filterEl.addEventListener("input", () => this.render(this.filterEl!.value));
      if (cfg.keyboardEnabled !== false) {
        this.filterEl.addEventListener("keydown", (e) => this.onFilterKey(e));
      }
      this.el.appendChild(this.filterEl);
    } else {
      this.filterEl = null;
    }

    this.listEl = document.createElement("div");
    this.listEl.style.cssText = "padding:4px 0;";
    this.el.appendChild(this.listEl);

    if (cfg.dismissOnOutsideClick !== false) {
      document.addEventListener("click", (e) => {
        if (this.active && !this.el.contains(e.target as Node)) this.close();
      });
    }
  }

  get isOpen() {
    return this.active;
  }
  get selected() {
    return this.filtered[this.cursor];
  }
  get count() {
    return this.filtered.length;
  }

  /**
   * Optional non-selectable header rendered above the list. Item pickers use it
   * to surface the session-tagged title (review finding L). Pass undefined/"" to
   * clear. Set before open(); it is re-rendered on every filter keystroke.
   */
  setTitle(text?: string): void {
    this.titleText = text || undefined;
  }

  open(items: T[], query = ""): void {
    this.items = items;
    this.el.style.display = "block";
    this.active = true;
    if (this.filterEl) {
      this.filterEl.value = query;
    }
    this.render(query);
    if (this.filterEl) requestAnimationFrame(() => this.filterEl!.focus());
  }

  /** Replace rows in place; never reopen a picker that the user dismissed. */
  update(items: T[], key: (item: T) => string): boolean {
    if (!this.active) {
      return false;
    }

    const selectedKey = this.selected === undefined ? undefined : key(this.selected);
    this.items = items;
    this.render(this.filterEl?.value ?? "");
    const selectedIndex = this.filtered.findIndex((item) => key(item) === selectedKey);
    if (selectedIndex >= 0) {
      this.highlight(selectedIndex);
    }
    return true;
  }

  close(): void {
    this.el.style.display = "none";
    this.active = false;
    this.items = [];
    this.filtered = [];
    this.onClose?.();
  }

  moveUp(): void {
    if (this.cursor > 0) this.highlight(this.cursor - 1);
  }
  moveDown(): void {
    if (this.cursor < this.filtered.length - 1) this.highlight(this.cursor + 1);
  }

  accept(): void {
    const item = this.filtered[this.cursor];
    if (item) this.cfg.onSelect(item);
  }

  private render(query: string): void {
    this.listEl.innerHTML = "";
    if (this.titleText) {
      const titleRow = document.createElement("div");
      titleRow.textContent = this.titleText;
      titleRow.style.cssText =
        "padding:6px 12px;font-size:11px;font-weight:700;color:var(--muted-foreground, oklch(0.6 0 0));border-bottom:1px solid var(--border, oklch(0.3 0 0));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
      this.listEl.appendChild(titleRow);
    }
    const q = query.toLowerCase();
    this.filtered = q ? this.items.filter((it) => this.cfg.matchText(it, q)) : [...this.items];
    this.cursor = 0;

    if (this.filtered.length === 0) {
      const empty = document.createElement("div");
      empty.textContent = "No matches";
      empty.style.cssText =
        "padding:12px;text-align:center;color:var(--muted-foreground, oklch(0.5 0 0));font-size:12px;";
      this.listEl.appendChild(empty);
      return;
    }

    let prevGroup = "";
    for (let i = 0; i < this.filtered.length; i++) {
      const it = this.filtered[i]!;
      if (this.cfg.groupBy) {
        const g = this.cfg.groupBy(it) ?? "";
        if (g && g !== prevGroup) {
          prevGroup = g;
          const hdr = document.createElement("div");
          hdr.textContent = this.cfg.headerLabel?.(g) ?? g;
          hdr.style.cssText =
            "padding:4px 12px 2px;font-size:10px;text-transform:uppercase;color:var(--muted-foreground, oklch(0.5 0 0));letter-spacing:0.05em;";
          this.listEl.appendChild(hdr);
        }
      }
      const row = this.cfg.renderItem(it, i === 0);
      row.dataset.idx = String(i);
      const idx = i;
      row.addEventListener("mouseenter", () => this.highlight(idx));
      row.addEventListener("click", () => this.cfg.onSelect(it));
      this.listEl.appendChild(row);
    }
  }

  private highlight(n: number): void {
    const nodes = this.listEl.querySelectorAll<HTMLElement>("[data-idx]");
    if (this.cursor < nodes.length) nodes[this.cursor]!.style.background = "transparent";
    this.cursor = n;
    if (this.cursor < nodes.length) {
      const el = nodes[this.cursor]!;
      el.style.background = "var(--accent, oklch(0.25 0 0))";
      el.scrollIntoView({ block: "nearest" });
    }
  }

  private onFilterKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      this.moveDown();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      this.moveUp();
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      this.accept();
    }
  }
}

// ── Overlay Confirm ────────────────────────────────────────────────────────

// Stacking of the modal overlays, from the bottom (z-index): tree 200, extension overlay 300,
// file preview and checkpoint diff 310, info card 320, input 325, confirmation 330. The document
// keydown and paste listeners in webview-entry.ts ask them from the top (confirmation first), so
// the overlay that is drawn on top is the one that takes the keys. Change a level and that order
// together. The preview and the diff share a level, so for them the document decides: the one
// appended later to the page is drawn on top (webview-entry.ts appends the diff after the
// preview), and the keydown chain asks it first.

export class OverlayConfirm {
  readonly el: HTMLElement;
  private cardEl: HTMLElement;
  private messageEl: HTMLElement;
  private buttonsEl: HTMLElement;
  private confirmId = "";
  onClose?: () => void;
  private _isOpen = false;
  private postMsg: (msg: unknown) => void;

  constructor(postMsg: (msg: unknown) => void) {
    this.postMsg = postMsg;

    this.el = document.createElement("div");
    this.el.className = "overlay-backdrop";
    this.el.style.cssText =
      "display:none;position:fixed;inset:0;background:oklch(0 0 0 / 0.5);z-index:330;align-items:flex-end;justify-content:center;padding-bottom:8px;";
    const card = document.createElement("div");
    this.cardEl = card;
    card.className = "overlay-confirm";
    // The card takes the focus on open (no button does), so it is focusable but not a Tab stop.
    card.tabIndex = -1;
    card.style.cssText =
      "background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:8px;padding:20px;max-width:400px;width:90%;box-shadow:0 8px 24px oklch(0 0 0 / 0.6);display:flex;flex-direction:column;max-height:50%;outline:none;";

    this.messageEl = document.createElement("div");
    this.messageEl.className = "overlay-confirm-message";
    this.messageEl.style.cssText =
      "color:var(--foreground, oklch(0.9 0 0));font-size:13px;line-height:1.6;margin-bottom:16px;white-space:pre-wrap;overflow-y:auto;min-height:0;";

    this.buttonsEl = document.createElement("div");
    this.buttonsEl.className = "overlay-confirm-buttons";
    this.buttonsEl.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";

    card.append(this.messageEl, this.buttonsEl);
    this.el.appendChild(card);
  }

  get isOpen() {
    return this._isOpen;
  }

  open(confirmId: string, message: string, buttons: string[]): void {
    this.confirmId = confirmId;
    this.messageEl.textContent = message;
    this.buttonsEl.innerHTML = "";

    for (let i = 0; i < buttons.length; i++) {
      const btn = document.createElement("button");
      btn.textContent = buttons[i]!;
      btn.style.cssText =
        i === 0
          ? "padding:6px 16px;border-radius:4px;border:none;cursor:pointer;font-size:13px;background:var(--accent, oklch(0.3 0.1 250));color:var(--foreground, oklch(0.9 0 0));"
          : "padding:6px 16px;border-radius:4px;border:1px solid var(--border, oklch(0.3 0 0));cursor:pointer;font-size:13px;background:transparent;color:var(--foreground, oklch(0.9 0 0));";
      const label = buttons[i]!;
      btn.addEventListener("click", () => this.choose(label));
      this.buttonsEl.appendChild(btn);
    }

    this.el.style.display = "flex";
    this._isOpen = true;
    // No button is focused: pi's confirm cannot say whether the question is destructive, so Enter
    // must not answer it. Tab then reaches the first button, Shift+Tab the last (handleKey).
    requestAnimationFrame(() => this.cardEl.focus());
  }

  close(): void {
    this.el.style.display = "none";
    this._isOpen = false;
    this.confirmId = "";
    this.onClose?.();
  }

  private choose(label: string): void {
    const id = this.confirmId;
    this.close();
    this.postMsg({ kind: "confirm_result", confirmId: id, choice: label });
  }

  /** `dialogId`: cancel only if it is the dialog currently open (id-scoped
   *  dismissal). Omitted = cancel whatever is open (view teardown). */
  cancel(dialogId?: string): void {
    if (!this._isOpen) return;
    if (dialogId !== undefined && dialogId !== this.confirmId) return;
    const id = this.confirmId;
    this.close();
    this.postMsg({ kind: "confirm_result", confirmId: id, choice: null });
  }

  handleKey(e: KeyboardEvent): void {
    if (!this._isOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.cancel();
    } else if (e.key === "Enter") {
      // Only a focused button takes Enter, by its own click. Anything else (the card, or the
      // composer while the focus has not moved to the card yet) must not act on it.
      const target = e.target;
      if (target instanceof HTMLButtonElement && this.buttonsEl.contains(target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    } else if (e.key === "Tab") {
      e.preventDefault();
      e.stopImmediatePropagation();
      const btns = Array.from(this.buttonsEl.querySelectorAll("button"));
      if (btns.length === 0) return;
      const cur = btns.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.shiftKey
        ? cur <= 0
          ? btns.length - 1
          : cur - 1
        : cur >= btns.length - 1
          ? 0
          : cur + 1;
      btns[next]!.focus();
    }
  }
}

// ── Overlay Input ──────────────────────────────────────────────────────────

export class OverlayInput {
  readonly el: HTMLElement;
  private cardEl: HTMLElement;
  private messageEl: HTMLElement;
  private linkEl: HTMLElement;
  private inputEl: HTMLInputElement;
  private textareaEl: HTMLTextAreaElement;
  onClose?: () => void;
  private submitBtn: HTMLButtonElement;
  private inputId = "";
  private _isOpen = false;
  private _allowEmpty = false;
  private _multiline = false;
  private postMsg: (msg: unknown) => void;

  constructor(postMsg: (msg: unknown) => void) {
    this.postMsg = postMsg;

    this.el = document.createElement("div");
    this.el.className = "overlay-backdrop";
    this.el.style.cssText =
      "display:none;position:fixed;inset:0;background:oklch(0 0 0 / 0.5);z-index:325;align-items:center;justify-content:center;";
    const card = document.createElement("div");
    this.cardEl = card;
    card.className = "overlay-input";
    card.style.cssText =
      "background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:8px;padding:20px;max-width:400px;width:90%;box-shadow:0 8px 24px oklch(0 0 0 / 0.6);";

    this.messageEl = document.createElement("div");
    this.messageEl.className = "overlay-input-message";
    this.messageEl.style.cssText =
      "color:var(--foreground, oklch(0.9 0 0));font-size:13px;line-height:1.6;margin-bottom:12px;";

    this.linkEl = document.createElement("div");
    this.linkEl.className = "overlay-input-link";
    this.linkEl.style.cssText = "display:none;margin-bottom:12px;";

    this.inputEl = document.createElement("input");
    this.inputEl.type = "text";
    this.inputEl.style.cssText =
      "width:100%;box-sizing:border-box;padding:8px 12px;background:var(--card, oklch(0.12 0 0));color:var(--foreground, oklch(0.9 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:4px;outline:none;font-size:13px;margin-bottom:16px;";
    this.inputEl.addEventListener("input", () => this.updateSubmitState());
    this.inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.submit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.cancel();
      }
    });

    // Multi-line variant for ctx.ui.editor (e.g. /handoff prompt editing).
    // Enter inserts a newline; Ctrl/Cmd+Enter submits; Escape cancels.
    this.textareaEl = document.createElement("textarea");
    this.textareaEl.style.cssText =
      "display:none;width:100%;box-sizing:border-box;padding:8px 12px;background:var(--card, oklch(0.12 0 0));color:var(--foreground, oklch(0.9 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:4px;outline:none;font-size:13px;line-height:1.5;margin-bottom:16px;min-height:220px;resize:vertical;font-family:var(--font-mono, monospace);";
    this.textareaEl.addEventListener("input", () => this.updateSubmitState());
    this.textareaEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.submit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.cancel();
      }
    });

    const btnsEl = document.createElement("div");
    btnsEl.className = "overlay-input-buttons";
    btnsEl.style.cssText = "display:flex;gap:8px;justify-content:flex-end;";

    this.submitBtn = document.createElement("button");
    this.submitBtn.className = "primary";
    this.submitBtn.textContent = "Submit";
    this.submitBtn.style.cssText =
      "padding:6px 16px;border-radius:4px;border:none;cursor:pointer;font-size:13px;background:var(--accent, oklch(0.3 0.1 250));color:var(--foreground, oklch(0.9 0 0));";
    this.submitBtn.addEventListener("click", () => this.submit());

    const cancelBtn = document.createElement("button");
    cancelBtn.textContent = "Cancel";
    cancelBtn.style.cssText =
      "padding:6px 16px;border-radius:4px;border:1px solid var(--border, oklch(0.3 0 0));cursor:pointer;font-size:13px;background:transparent;color:var(--foreground, oklch(0.9 0 0));";
    cancelBtn.addEventListener("click", () => this.cancel());

    btnsEl.append(this.submitBtn, cancelBtn);
    card.append(this.messageEl, this.linkEl, this.inputEl, this.textareaEl, btnsEl);
    this.el.appendChild(card);
  }

  get isOpen() {
    return this._isOpen;
  }

  private activeEl(): HTMLInputElement | HTMLTextAreaElement {
    return this._multiline ? this.textareaEl : this.inputEl;
  }

  open(
    inputId: string,
    message: string,
    placeholder?: string,
    allowEmpty?: boolean,
    value?: string,
    multiline?: boolean,
    secret?: boolean,
    link?: { url: string },
  ): void {
    this.inputId = inputId;
    this._allowEmpty = allowEmpty ?? false;
    this._multiline = multiline ?? false;
    this.messageEl.textContent = message;
    this.showLink(link?.url);

    // Mask secrets (API keys from `secret` login prompts). Reset every open:
    // the overlay instance is reused across unrelated inputs.
    this.inputEl.type = secret ? "password" : "text";

    // Show the single-line input or the multi-line textarea, and pre-fill the
    // editable VALUE (placeholder stays hint-only). The single-line path keeps
    // its prior behavior (empty value) when no value is provided.
    this.inputEl.style.display = this._multiline ? "none" : "block";
    this.textareaEl.style.display = this._multiline ? "block" : "none";
    this.cardEl.style.maxWidth = this._multiline ? "720px" : "400px";

    const el = this.activeEl();
    el.placeholder = placeholder ?? "";
    el.value = value ?? "";
    this.updateSubmitState();

    this.el.style.display = "flex";
    this._isOpen = true;
    requestAnimationFrame(() => el.focus());
  }

  close(): void {
    this.el.style.display = "none";
    this._isOpen = false;
    this.inputId = "";
    this.onClose?.();
  }

  /** The URL under the message, with Open and Copy URL; nothing for an input without one. */
  private showLink(raw: string | undefined): void {
    const link =
      raw === undefined ? undefined : openHereLink(raw, (message) => this.postMsg(message));
    this.linkEl.replaceChildren();
    this.linkEl.style.display = link ? "block" : "none";
    if (!link) return;
    // An authorization URL runs to hundreds of characters: keep the input in view on a phone.
    link.text.style.cssText +=
      "max-height:6em;overflow:auto;font-size:12px;line-height:1.5;margin-bottom:8px;color:var(--foreground, oklch(0.9 0 0));";
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;";
    for (const button of [link.open, link.copy]) {
      button.style.cssText =
        "padding:4px 12px;border-radius:4px;border:1px solid var(--border, oklch(0.3 0 0));cursor:pointer;font-size:12px;background:transparent;color:var(--foreground, oklch(0.9 0 0));";
      row.appendChild(button);
    }
    this.linkEl.append(link.text, row);
  }

  private submit(): void {
    const el = this.activeEl();
    if (!this._allowEmpty && !el.value.trim()) return;
    const id = this.inputId;
    const val = el.value;
    this.close();
    this.postMsg({ kind: "input_result", inputId: id, value: val });
  }

  /** `dialogId`: cancel only if it is the dialog currently open (id-scoped
   *  dismissal). Omitted = cancel whatever is open (view teardown). */
  cancel(dialogId?: string): void {
    if (!this._isOpen) return;
    if (dialogId !== undefined && dialogId !== this.inputId) return;
    const id = this.inputId;
    this.close();
    this.postMsg({ kind: "input_result", inputId: id, value: null });
  }

  private updateSubmitState(): void {
    this.submitBtn.disabled = !this._allowEmpty && !this.activeEl().value.trim();
    this.submitBtn.style.opacity = this.submitBtn.disabled ? "0.5" : "1";
  }
}

// ── Overlay Info (read-only modal) ─────────────────────────────────────────

export class OverlayInfo {
  readonly el: HTMLElement;
  private titleEl: HTMLElement;
  private bodyEl: HTMLElement;
  private copyBtn: HTMLButtonElement;
  private copyText: string | undefined;
  private copyLabelTimer: ReturnType<typeof setTimeout> | undefined;
  onClose?: () => void;
  private _isOpen = false;

  constructor() {
    this.el = document.createElement("div");
    this.el.className = "overlay-backdrop";
    this.el.style.cssText =
      "display:none;position:fixed;inset:0;background:oklch(0 0 0 / 0.5);z-index:320;align-items:center;justify-content:center;";
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.close();
    });

    const card = document.createElement("div");
    card.className = "overlay-info";
    card.style.cssText =
      "background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:8px;padding:20px;max-width:480px;width:90%;max-height:80vh;overflow:auto;box-shadow:0 8px 24px oklch(0 0 0 / 0.6);";

    this.titleEl = document.createElement("div");
    this.titleEl.style.cssText =
      "color:var(--foreground, oklch(0.9 0 0));font-size:14px;font-weight:bold;margin-bottom:12px;";

    this.bodyEl = document.createElement("div");
    this.bodyEl.style.cssText =
      "color:var(--foreground, oklch(0.85 0 0));font-size:13px;line-height:1.7;white-space:pre-wrap;font-family:var(--vscode-editor-font-family, monospace);user-select:text;";

    const btnRow = document.createElement("div");
    btnRow.style.cssText = "margin-top:16px;display:flex;justify-content:flex-end;gap:8px;";

    this.copyBtn = document.createElement("button");
    this.copyBtn.textContent = "Copy";
    this.copyBtn.style.cssText =
      "padding:6px 16px;border-radius:4px;border:1px solid var(--border, oklch(0.3 0 0));cursor:pointer;font-size:13px;background:transparent;color:var(--foreground, oklch(0.9 0 0));";
    this.copyBtn.addEventListener("click", () => {
      const text = this.copyText;
      if (!text) return;
      try {
        navigator.clipboard.writeText(text).then(
          () => this.showCopied(),
          () => this.copyByHand(),
        );
      } catch {
        this.copyByHand();
      }
    });

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "Close";
    closeBtn.style.cssText =
      "padding:6px 16px;border-radius:4px;border:1px solid var(--border, oklch(0.3 0 0));cursor:pointer;font-size:13px;background:transparent;color:var(--foreground, oklch(0.9 0 0));";
    closeBtn.addEventListener("click", () => this.close());

    btnRow.append(this.copyBtn, closeBtn);
    card.append(this.titleEl, this.bodyEl, btnRow);
    this.el.appendChild(card);
  }

  get isOpen() {
    return this._isOpen;
  }

  open(title: string, body: string, copyText?: string): void {
    this.titleEl.textContent = title;
    this.bodyEl.textContent = body;
    this.copyText = copyText;
    this.copyBtn.style.display = copyText ? "" : "none";
    this.setCopyLabel("Copy");
    this.el.style.display = "flex";
    this._isOpen = true;
  }

  close(): void {
    this.el.style.display = "none";
    this._isOpen = false;
    this.onClose?.();
  }

  handleKey(e: KeyboardEvent): void {
    if (!this._isOpen) return;
    if (e.key === "Escape" || e.key === "Enter") {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.close();
    }
  }

  private setCopyLabel(label: string): void {
    clearTimeout(this.copyLabelTimer);
    this.copyLabelTimer = undefined;
    this.copyBtn.textContent = label;
  }

  private showCopied(): void {
    this.setCopyLabel("Copied!");
    this.copyLabelTimer = setTimeout(() => this.setCopyLabel("Copy"), 1200);
  }

  /**
   * The browser refused the write, or has no clipboard (a page that is not a secure context): leave
   * the body selected and say so on the button, so that the user copies it by hand.
   */
  private copyByHand(): void {
    this.setCopyLabel("Copy failed: copy by hand");
    window.getSelection()?.selectAllChildren(this.bodyEl);
  }
}

// ── Overlay File Preview (the text of a workspace file, read-only, on a browser page) ─────

const FILE_PREVIEW_LINE_PX = 20;
const FILE_PREVIEW_PAD_PX = 8;

/**
 * The text of a file the host sent to a page that clicked a file link. The text and the path go in
 * with `textContent` only: a file is not trusted to be anything but text. The lines are numbered
 * in a column of their own, which a selection of the text does not take along. Lines do not wrap,
 * so that a number stays level with its line; a fixed line height lets the line to mark be placed
 * by arithmetic, without a node for each line of a file of 512 KiB.
 */
export class OverlayFilePreview {
  readonly el: HTMLElement;
  private pathEl: HTMLElement;
  private noteEl: HTMLElement;
  private emptyEl: HTMLElement;
  private scrollEl: HTMLElement;
  private gutterEl: HTMLElement;
  private codeEl: HTMLElement;
  private markEl: HTMLElement;
  onClose?: () => void;
  private _isOpen = false;

  constructor() {
    this.el = document.createElement("div");
    this.el.className = "overlay-backdrop";
    this.el.style.cssText =
      "display:none;position:fixed;inset:0;background:oklch(0 0 0 / 0.5);z-index:310;align-items:center;justify-content:center;";
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.close();
    });

    const card = document.createElement("div");
    card.className = "overlay-file-preview";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.style.cssText =
      "display:flex;flex-direction:column;background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:8px;width:min(96vw, 960px);max-height:88vh;overflow:hidden;box-shadow:0 8px 24px oklch(0 0 0 / 0.6);";

    const header = document.createElement("div");
    header.style.cssText =
      "display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--border, oklch(0.3 0 0));";

    this.pathEl = document.createElement("div");
    this.pathEl.className = "file-preview-path";
    this.pathEl.style.cssText =
      "flex:1;min-width:0;color:var(--foreground, oklch(0.9 0 0));font-size:13px;font-weight:bold;word-break:break-all;font-family:var(--vscode-editor-font-family, monospace);";

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "Close";
    closeBtn.style.cssText =
      "flex:none;padding:6px 16px;border-radius:4px;border:1px solid var(--border, oklch(0.3 0 0));cursor:pointer;font-size:13px;background:transparent;color:var(--foreground, oklch(0.9 0 0));";
    closeBtn.addEventListener("click", () => this.close());

    header.append(this.pathEl, closeBtn);

    this.noteEl = document.createElement("div");
    this.noteEl.className = "file-preview-note";
    this.noteEl.textContent = "Showing the first 512 KiB of the file.";
    this.noteEl.style.cssText =
      "display:none;padding:6px 14px;font-size:12px;color:var(--muted-foreground, oklch(0.75 0 0));border-bottom:1px solid var(--border, oklch(0.3 0 0));";

    this.emptyEl = document.createElement("div");
    this.emptyEl.className = "file-preview-empty";
    this.emptyEl.textContent = "(empty file)";
    this.emptyEl.style.cssText =
      "display:none;padding:12px 14px;font-size:12px;color:var(--muted-foreground, oklch(0.75 0 0));";

    this.scrollEl = document.createElement("div");
    this.scrollEl.className = "file-preview-scroll";
    this.scrollEl.tabIndex = 0;
    this.scrollEl.style.cssText =
      "flex:1 1 auto;min-height:0;overflow:auto;position:relative;outline:none;";

    const body = document.createElement("div");
    body.style.cssText = `display:flex;position:relative;min-width:max-content;padding:${FILE_PREVIEW_PAD_PX}px 0;font-family:var(--vscode-editor-font-family, monospace);font-size:12px;line-height:${FILE_PREVIEW_LINE_PX}px;`;

    this.markEl = document.createElement("div");
    this.markEl.className = "file-preview-mark";
    this.markEl.style.cssText = `display:none;position:absolute;left:0;right:0;height:${FILE_PREVIEW_LINE_PX}px;background:oklch(0.8 0.15 90 / 0.22);pointer-events:none;`;

    this.gutterEl = document.createElement("pre");
    this.gutterEl.className = "file-preview-gutter";
    this.gutterEl.style.cssText =
      "flex:none;position:relative;margin:0;padding:0 10px;text-align:right;user-select:none;color:var(--muted-foreground, oklch(0.6 0 0));font:inherit;";

    this.codeEl = document.createElement("pre");
    this.codeEl.className = "file-preview-code";
    this.codeEl.style.cssText =
      "flex:1;position:relative;margin:0;padding:0 14px 0 6px;white-space:pre;user-select:text;color:var(--foreground, oklch(0.85 0 0));font:inherit;";

    body.append(this.markEl, this.gutterEl, this.codeEl);
    this.scrollEl.append(body);
    card.append(header, this.noteEl, this.emptyEl, this.scrollEl);
    this.el.appendChild(card);
  }

  get isOpen() {
    return this._isOpen;
  }

  /**
   * Show `text`, scrolled so that `line` (1-based) is in view and marked. A line that is not one
   * of the text's lines marks nothing. `truncated`: the host cut the file at 512 KiB.
   */
  open(path: string, text: string, line: number | undefined, truncated: boolean): void {
    const lines = text === "" ? [] : text.replace(/\r\n?/g, "\n").split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

    this.pathEl.textContent = path;
    this.noteEl.style.display = truncated ? "block" : "none";
    this.emptyEl.style.display = lines.length === 0 ? "block" : "none";
    this.gutterEl.textContent = lines.map((_, i) => String(i + 1)).join("\n");
    this.codeEl.textContent = lines.join("\n");

    this.el.style.display = "flex";
    this._isOpen = true;

    this.scrollEl.scrollTop = 0;
    if (line !== undefined && Number.isInteger(line) && line >= 1 && line <= lines.length) {
      const top = FILE_PREVIEW_PAD_PX + (line - 1) * FILE_PREVIEW_LINE_PX;
      this.markEl.style.top = `${top}px`;
      this.markEl.style.display = "block";
      this.markEl.setAttribute("data-line", String(line));
      this.scrollEl.scrollTop = Math.max(
        0,
        top - (this.scrollEl.clientHeight - FILE_PREVIEW_LINE_PX) / 2,
      );
    } else {
      this.markEl.style.display = "none";
      this.markEl.removeAttribute("data-line");
    }
    this.scrollEl.focus({ preventScroll: true });
  }

  close(): void {
    if (!this._isOpen) return;
    this.el.style.display = "none";
    this._isOpen = false;
    this.onClose?.();
  }

  handleKey(e: KeyboardEvent): void {
    if (!this._isOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.close();
    }
  }
}

// ── Overlay Markdown Doc (a changelog, read-only) ──

/**
 * A markdown document in a wide card, rendered by the same <markdown-block> element the timeline
 * uses, so it is escaped and styled like a message. The title goes in with `textContent` only.
 * The card scrolls inside; a long document (pi's CHANGELOG) is laid out by the element once, on
 * open.
 */
export class OverlayMarkdownDoc {
  readonly el: HTMLElement;
  private titleEl: HTMLElement;
  private scrollEl: HTMLElement;
  private markdownEl: HTMLElement & { content?: string };
  onClose?: () => void;
  private _isOpen = false;

  constructor() {
    this.el = document.createElement("div");
    this.el.className = "overlay-backdrop";
    this.el.style.cssText =
      "display:none;position:fixed;inset:0;background:oklch(0 0 0 / 0.5);z-index:315;align-items:center;justify-content:center;";
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.close();
    });

    const card = document.createElement("div");
    card.className = "overlay-markdown-doc";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.style.cssText =
      "display:flex;flex-direction:column;background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:8px;width:min(96vw, 960px);max-height:88vh;overflow:hidden;box-shadow:0 8px 24px oklch(0 0 0 / 0.6);";

    const header = document.createElement("div");
    header.style.cssText =
      "display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--border, oklch(0.3 0 0));";

    this.titleEl = document.createElement("div");
    this.titleEl.className = "markdown-doc-title";
    this.titleEl.style.cssText =
      "flex:1;min-width:0;color:var(--foreground, oklch(0.9 0 0));font-size:14px;font-weight:bold;word-break:break-all;";

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "Close";
    closeBtn.style.cssText =
      "flex:none;padding:6px 16px;border-radius:4px;border:1px solid var(--border, oklch(0.3 0 0));cursor:pointer;font-size:13px;background:transparent;color:var(--foreground, oklch(0.9 0 0));";
    closeBtn.addEventListener("click", () => this.close());
    header.append(this.titleEl, closeBtn);

    this.scrollEl = document.createElement("div");
    this.scrollEl.className = "markdown-doc-scroll";
    this.scrollEl.tabIndex = 0;
    this.scrollEl.style.cssText =
      "flex:1 1 auto;min-height:0;overflow:auto;padding:12px 18px;outline:none;user-select:text;";

    this.markdownEl = document.createElement("markdown-block") as HTMLElement & {
      content?: string;
    };
    this.scrollEl.append(this.markdownEl);
    card.append(header, this.scrollEl);
    this.el.appendChild(card);
  }

  get isOpen() {
    return this._isOpen;
  }

  open(title: string, markdown: string): void {
    this.titleEl.textContent = title;
    this.markdownEl.content = markdown;
    this.el.style.display = "flex";
    this._isOpen = true;
    this.scrollEl.scrollTop = 0;
    this.scrollEl.focus({ preventScroll: true });
  }

  close(): void {
    if (!this._isOpen) return;
    this.el.style.display = "none";
    this._isOpen = false;
    this.markdownEl.content = "";
    this.onClose?.();
  }

  handleKey(e: KeyboardEvent): void {
    if (!this._isOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.close();
    }
  }
}

// ── Overlay Diff View (a checkpoint's change as unified diff text, read-only, on a browser page) ──

type DiffLineKind = "meta" | "hunk" | "add" | "del" | "ctx";

const DIFF_RUN_STYLE: Record<DiffLineKind, string> = {
  meta: "color:var(--muted-foreground, oklch(0.7 0 0));",
  hunk: "color:oklch(0.78 0.1 230);background:oklch(0.7 0.1 230 / 0.12);",
  add: "background:oklch(0.7 0.15 150 / 0.18);",
  del: "background:oklch(0.65 0.18 25 / 0.18);",
  ctx: "",
};

/**
 * The kind of each line of a unified diff, by what the line starts with. A line of a file header
 * (`diff --git`, `index`, `---`, `+++`, `new file mode`) is told from a removed or added line by
 * where it stands: lines belong to a hunk from its `@@` heading until the next `diff --git`, which
 * a line of a hunk can never start with (those start with a space, `+`, `-` or `\`).
 */
function diffLineKinds(lines: string[]): DiffLineKind[] {
  let inHunk = false;
  return lines.map((line): DiffLineKind => {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      return "meta";
    }
    if (line.startsWith("@@")) {
      inHunk = true;
      return "hunk";
    }
    if (!inHunk) return "meta";
    switch (line[0]) {
      case "+":
        return "add";
      case "-":
        return "del";
      case "\\":
        return "meta";
      default:
        return "ctx";
    }
  });
}

/**
 * The text of a checkpoint's change that the host sent to a page that asked for a diff. Title and
 * text go in with `textContent` only: a diff is the text of files, which are not trusted to be
 * anything but text. Consecutive lines of one kind share a node, so that a diff of 1 MiB makes a
 * node for each run of lines, not one for each line. Lines do not wrap, so that a long line is
 * read by scrolling sideways and the colour of a line reaches the end of the longest one.
 */
export class OverlayDiffView {
  readonly el: HTMLElement;
  private titleEl: HTMLElement;
  private noteEl: HTMLElement;
  private emptyEl: HTMLElement;
  private scrollEl: HTMLElement;
  private bodyEl: HTMLElement;
  onClose?: () => void;
  private _isOpen = false;

  constructor() {
    this.el = document.createElement("div");
    this.el.className = "overlay-backdrop";
    this.el.style.cssText =
      "display:none;position:fixed;inset:0;background:oklch(0 0 0 / 0.5);z-index:310;align-items:center;justify-content:center;";
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.close();
    });

    const card = document.createElement("div");
    card.className = "overlay-diff-view";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.style.cssText =
      "display:flex;flex-direction:column;background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:8px;width:min(96vw, 1100px);max-height:88vh;overflow:hidden;box-shadow:0 8px 24px oklch(0 0 0 / 0.6);";

    const header = document.createElement("div");
    header.style.cssText =
      "display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--border, oklch(0.3 0 0));";

    this.titleEl = document.createElement("div");
    this.titleEl.className = "diff-view-title";
    this.titleEl.style.cssText =
      "flex:1;min-width:0;color:var(--foreground, oklch(0.9 0 0));font-size:13px;font-weight:bold;word-break:break-all;font-family:var(--vscode-editor-font-family, monospace);";

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "Close";
    closeBtn.style.cssText =
      "flex:none;padding:6px 16px;border-radius:4px;border:1px solid var(--border, oklch(0.3 0 0));cursor:pointer;font-size:13px;background:transparent;color:var(--foreground, oklch(0.9 0 0));";
    closeBtn.addEventListener("click", () => this.close());

    header.append(this.titleEl, closeBtn);

    this.noteEl = document.createElement("div");
    this.noteEl.className = "diff-view-note";
    this.noteEl.textContent = "Showing the first 1 MiB of the diff.";
    this.noteEl.style.cssText =
      "display:none;padding:6px 14px;font-size:12px;color:var(--muted-foreground, oklch(0.75 0 0));border-bottom:1px solid var(--border, oklch(0.3 0 0));";

    this.emptyEl = document.createElement("div");
    this.emptyEl.className = "diff-view-empty";
    this.emptyEl.textContent = "(no changes)";
    this.emptyEl.style.cssText =
      "display:none;padding:12px 14px;font-size:12px;color:var(--muted-foreground, oklch(0.75 0 0));";

    this.scrollEl = document.createElement("div");
    this.scrollEl.className = "diff-view-scroll";
    this.scrollEl.tabIndex = 0;
    this.scrollEl.style.cssText =
      "flex:1 1 auto;min-height:0;overflow:auto;position:relative;outline:none;";

    this.bodyEl = document.createElement("pre");
    this.bodyEl.className = "diff-view-body";
    this.bodyEl.style.cssText =
      "margin:0;padding:8px 0;min-width:max-content;white-space:pre;user-select:text;color:var(--foreground, oklch(0.85 0 0));font-family:var(--vscode-editor-font-family, monospace);font-size:12px;line-height:20px;";

    this.scrollEl.append(this.bodyEl);
    card.append(header, this.noteEl, this.emptyEl, this.scrollEl);
    this.el.appendChild(card);
  }

  get isOpen() {
    return this._isOpen;
  }

  /** Show `text`, a unified diff, under `title`. `truncated`: the host cut the diff at 1 MiB. */
  open(title: string, text: string, truncated: boolean): void {
    const lines = text === "" ? [] : text.replace(/\r\n?/g, "\n").split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    const kinds = diffLineKinds(lines);

    const runs = document.createDocumentFragment();
    for (let start = 0; start < lines.length; ) {
      let end = start + 1;
      while (end < lines.length && kinds[end] === kinds[start]) end++;
      const kind = kinds[start]!;
      const run = document.createElement("div");
      run.className = `diff-view-run diff-view-${kind}`;
      run.style.cssText = `display:block;padding:0 14px;${DIFF_RUN_STYLE[kind]}`;
      run.textContent = lines.slice(start, end).join("\n") + (end < lines.length ? "\n" : "");
      runs.appendChild(run);
      start = end;
    }

    this.titleEl.textContent = title;
    this.noteEl.style.display = truncated ? "block" : "none";
    this.emptyEl.style.display = lines.length === 0 ? "block" : "none";
    this.bodyEl.textContent = "";
    this.bodyEl.appendChild(runs);

    this.el.style.display = "flex";
    this._isOpen = true;

    this.scrollEl.scrollTop = 0;
    this.scrollEl.scrollLeft = 0;
    this.scrollEl.focus({ preventScroll: true });
  }

  close(): void {
    if (!this._isOpen) return;
    this.el.style.display = "none";
    this._isOpen = false;
    this.onClose?.();
  }

  handleKey(e: KeyboardEvent): void {
    if (!this._isOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.close();
    }
  }
}

// ── Overlay Custom (extension Component overlay) ──────────────────────────

/** The smallest font size, in px, an overlay's text shrinks to so its widest line fits the card. */
export const FIT_MIN_FONT_PX = 9;

/**
 * The font size at which text that is `needed` px wide at `base` px fits in `available` px, never
 * below `min`. Text that already fits keeps `base`.
 */
export function fitFontSize(base: number, available: number, needed: number, min: number): number {
  if (needed <= 0 || needed <= available) return base;
  return Math.max(min, Math.min(base, Math.floor((base * available * 10) / needed) / 10));
}

const FIT_FONT_PROPERTY = "--ansi-fit-font";
const CONTENT_FONT_SIZE = `var(${FIT_FONT_PROPERTY}, var(--vscode-editor-font-size, 13px))`;
const CARD_PADDING = "16px 18px";
const CARD_MAX_WIDTH = "min(92vw, 900px)";
const TIGHT_CARD_PADDING = "10px 8px";
const TIGHT_CARD_MAX_WIDTH = "min(calc(100vw - 8px), 900px)";

export class OverlayCustom {
  readonly el: HTMLElement;
  private card!: HTMLElement;
  private contentEl: HTMLElement;
  private markdownEl!: HTMLElement & { content?: string };
  private actionsEl!: HTMLElement;
  private imeInput!: HTMLTextAreaElement;
  private composing = false;
  private _isOpen = false;
  private _overlayId = "";
  /** The session that owns the overlay shown (`""` when the host named none). */
  private _sessionId = "";
  /** The host's revision of the lines shown (`rev` of the last open / update). */
  private rev: number | undefined;
  private postMsg: (msg: unknown) => void;
  onClose?: () => void;

  constructor(postMsg: (msg: unknown) => void) {
    this.postMsg = postMsg;
    this.el = document.createElement("div");
    this.el.className = "overlay-backdrop ext-custom-overlay";
    this.el.tabIndex = -1;
    this.el.style.cssText =
      "display:none;position:fixed;inset:0;background:oklch(0 0 0 / 0.5);z-index:300;align-items:center;justify-content:center;outline:none;";

    const card = document.createElement("div");
    this.card = card;
    // width:max-content so the ANSI card hugs the (width-capped) content — no dead
    // space and no horizontal scroll — while max-width keeps it modal-sized. In
    // markdown mode we switch to a fixed reading width (see applyLayout).
    card.style.cssText =
      "background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:8px;padding:16px 18px;width:max-content;max-width:min(92vw, 900px);max-height:80%;overflow:auto;box-shadow:0 8px 24px oklch(0 0 0 / 0.6);";

    this.contentEl = document.createElement("pre");
    // pre-wrap + overflow-wrap so any residual over-long line wraps instead of
    // forcing a horizontal scrollbar; the host caps the render width so box
    // borders normally fit as-is.
    this.contentEl.style.cssText = `margin:0;font-family:var(--vscode-editor-font-family, monospace);font-size:${CONTENT_FONT_SIZE};line-height:1.5;color:var(--foreground, oklch(0.9 0 0));white-space:pre-wrap;overflow-wrap:anywhere;overflow-x:hidden;`;

    // Native markdown renderer (chat-identical): the same <markdown-block> element
    // pi-web-ui uses in the timeline. Shown INSTEAD of the ANSI <pre> when the
    // overlay provides `markdown` (e.g. /btw) — message only, no box/border/legend.
    this.markdownEl = document.createElement("markdown-block") as HTMLElement & {
      content?: string;
    };
    this.markdownEl.style.display = "none";

    const btnRow = document.createElement("div");
    btnRow.style.cssText =
      "margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;";

    // Left: extension-declared action buttons (e.g. /btw Copy / Fork). Populated
    // per open/update from the overlay's `actions`. Clicking dispatches the key.
    this.actionsEl = document.createElement("div");
    this.actionsEl.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;";

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "Close";
    closeBtn.style.cssText =
      "padding:6px 16px;border-radius:4px;border:1px solid var(--border, oklch(0.3 0 0));cursor:pointer;font-size:13px;background:transparent;color:var(--foreground, oklch(0.9 0 0));";
    closeBtn.addEventListener("click", () => {
      this.postMsg({ kind: "ext_custom_dismiss", overlayId: this._overlayId });
    });
    btnRow.append(this.actionsEl, closeBtn);

    card.append(this.markdownEl, this.contentEl, btnRow);
    this.el.appendChild(card);

    // An IME composes only into an editable element, and the overlay's own element is not one.
    // This invisible textarea holds the focus instead; keys still go through the document's keydown
    // capture, and the text an IME commits is sent to the component as text (`compositionend`).
    this.imeInput = document.createElement("textarea");
    this.imeInput.tabIndex = -1;
    this.imeInput.setAttribute("aria-hidden", "true");
    this.imeInput.setAttribute("autocomplete", "off");
    this.imeInput.setAttribute("autocapitalize", "off");
    this.imeInput.spellcheck = false;
    this.imeInput.style.cssText =
      "position:fixed;left:0;top:0;width:1px;height:1px;margin:0;padding:0;border:0;opacity:0;resize:none;overflow:hidden;outline:none;pointer-events:none;caret-color:transparent;";
    this.imeInput.addEventListener("compositionstart", () => {
      this.composing = true;
    });
    this.imeInput.addEventListener("compositionend", (e) => {
      this.composing = false;
      this.imeInput.value = "";
      if (this._isOpen && e.data) {
        this.postMsg({ kind: "ext_overlay_text", overlayId: this._overlayId, text: e.data });
      }
    });
    this.el.appendChild(this.imeInput);

    // A click on the card (not a button, not the end of a text selection) puts the focus back, so a
    // later composition has an element to go into. A link of the extension's text is such a click:
    // it has no href, so the click moves the focus to the overlay's own element.
    this.el.addEventListener("click", (e) => {
      if (!this._isOpen) return;
      if ((e.target as Element | null)?.closest("button")) return;
      if (!document.getSelection()?.isCollapsed) return;
      this.focusInput();
      this.postLineClick(e);
    });

    // When the focus comes back to this webview while the overlay is open (Pi: Open, the view's
    // key binding), nothing in the page holds it, and an IME has no element to compose into: put
    // it on the textarea. A click that brings the focus back lands it on the backdrop or a button
    // first, which keep it (the click handler above decides for the card), so the check waits
    // for the click's own focus change and only acts when the page still has no focused element.
    window.addEventListener("focus", () => {
      if (!this._isOpen) return;
      setTimeout(() => {
        // A test environment's teardown can remove the DOM globals before this timer runs.
        if (typeof document === "undefined") return;
        const active = document.activeElement;
        if (this._isOpen && (!active || active === document.body)) this.focusInput();
      }, 0);
    });

    // Direct keydown handler on overlay element (backup for capture handler)
    this.el.addEventListener("keydown", (e) => {
      if (this._isOpen) this.handleKey(e);
    });
  }

  get isOpen(): boolean {
    return this._isOpen;
  }
  get overlayId(): string {
    return this._overlayId;
  }
  get sessionId(): string {
    return this._sessionId;
  }

  open(
    overlayId: string,
    lines: string[],
    actions?: { label: string; key: string }[],
    markdown?: string,
    rev?: number,
    sessionId?: string,
  ): void {
    // Implicit replacement (b:36): opening a new overlay while another is still
    // shown silently overwrites the old one. Notify the host to reap the previous
    // Component so its host-side liveness matches the webview (otherwise the old
    // Component leaks and a late ext_custom_close for it could hit the wrong
    // overlay). The host's dismiss reply posts ext_custom_close for the OLD id,
    // which our receiver-side guard ignores once _overlayId is the new id.
    // Only when both belong to the same session (or either names none): an overlay of another
    // session is held by the host, not abandoned, and is drawn again when its session is shown.
    const incoming = sessionId ?? "";
    const sameSession = this._sessionId === "" || incoming === "" || this._sessionId === incoming;
    if (this._isOpen && this._overlayId && this._overlayId !== overlayId && sameSession) {
      this.postMsg({ kind: "ext_custom_dismiss", overlayId: this._overlayId });
    }
    this._overlayId = overlayId;
    this._sessionId = incoming;
    this.composing = false;
    this.updateContent(lines, actions, markdown, rev);
    this.el.style.display = "flex";
    this._isOpen = true;
    this.fitContent();
    this.placeImeInput();
    // Focus the overlay's input to capture keyboard events and IME text
    requestAnimationFrame(() => this.focusInput());
  }

  /**
   * Put the focus on the hidden textarea. Not while a composition runs: moving the focus ends it,
   * and the content is redrawn on every key the component handles.
   */
  private focusInput(): void {
    if (this.composing) return;
    if (document.activeElement !== this.imeInput) this.imeInput.focus({ preventScroll: true });
  }

  /**
   * Put the hidden textarea where the cursor is (the reversed cell of a pi-tui Input), so the IME's
   * candidate window opens next to it. Without a cursor, at the card.
   */
  private placeImeInput(): void {
    const cells = this.contentEl.querySelectorAll(".ansi-reverse");
    const cursor = cells[cells.length - 1] ?? this.card;
    const rect = cursor.getBoundingClientRect();
    this.imeInput.style.left = `${Math.round(rect.left)}px`;
    this.imeInput.style.top = `${Math.round(rect.top)}px`;
    this.imeInput.style.height = `${Math.max(1, Math.round(rect.height))}px`;
  }

  updateContent(
    lines: string[],
    actions?: { label: string; key: string }[],
    markdown?: string,
    rev?: number,
  ): void {
    this.rev = typeof rev === "number" ? rev : undefined;
    if (typeof markdown === "string") {
      // Native markdown mode (chat-identical): render only the message via
      // <markdown-block>. No ANSI box/border/legend. Fixed reading width so the
      // HTML wraps instead of the card hugging a long unwrapped line.
      this.markdownEl.content = markdown;
      this.markdownEl.style.display = "";
      this.contentEl.style.display = "none";
      this.card.style.width = "min(680px, 92vw)";
      this.resetFit();
    } else {
      // ANSI pre mode (other overlays). SGR colors and attributes become inline styles
      // (reverse video shows a pi-tui Input's cursor); every other control sequence is
      // stripped; Unicode box-drawing chars survive.
      renderAnsi(this.contentEl, lines.join("\n"));
      this.markdownEl.style.display = "none";
      this.contentEl.style.display = "";
      this.card.style.width = "max-content";
      if (this._isOpen) this.fitContent();
    }
    this.renderActions(actions);
    if (this._isOpen) {
      this.placeImeInput();
      // Keep the focus on the overlay's input after a content update, but only while this webview
      // holds the focus. The host also redraws while the focus is elsewhere in VS Code (a color
      // theme previewed from a quick pick repaints the overlay); focusing the textarea then moves
      // the focus into the webview and the quick pick closes. Opening and clicks still focus it.
      if (document.hasFocus()) this.focusInput();
    }
  }

  private resetFit(): void {
    this.card.style.padding = CARD_PADDING;
    this.card.style.maxWidth = CARD_MAX_WIDTH;
    this.contentEl.style.removeProperty(FIT_FONT_PROPERTY);
    this.contentEl.style.whiteSpace = "pre-wrap";
    this.contentEl.style.overflowX = "hidden";
  }

  /**
   * Make the widest line of the ANSI text fit the card, so no line wraps (a wrapped box border
   * and a wrapped input row are what the host's render width is meant to avoid). The host renders
   * at least `OVERLAY_MIN_COLUMNS` columns, which a narrow Chat cannot hold at the editor's font
   * size: the card first takes the whole width with tighter padding, then the font shrinks down
   * to `FIT_MIN_FONT_PX`. A line still too wide then scrolls the card sideways, unwrapped.
   * Layout is read here, so it only runs once the overlay is shown.
   */
  private fitContent(): void {
    const pre = this.contentEl;
    this.resetFit();
    if (pre.style.display === "none") return;
    pre.style.whiteSpace = "pre";
    if (pre.scrollWidth > pre.clientWidth) {
      this.card.style.padding = TIGHT_CARD_PADDING;
      this.card.style.maxWidth = TIGHT_CARD_MAX_WIDTH;
    }
    if (pre.scrollWidth > pre.clientWidth) {
      const base = Number.parseFloat(getComputedStyle(pre).fontSize) || 13;
      let size = fitFontSize(base, pre.clientWidth, pre.scrollWidth, FIT_MIN_FONT_PX);
      pre.style.setProperty(FIT_FONT_PROPERTY, `${size}px`);
      // A fractional size need not scale the text exactly linearly.
      for (let step = 0; step < 4 && pre.scrollWidth > pre.clientWidth; step++) {
        if (size <= FIT_MIN_FONT_PX) break;
        size = Math.max(FIT_MIN_FONT_PX, size - 0.5);
        pre.style.setProperty(FIT_FONT_PROPERTY, `${size}px`);
      }
    }
    if (pre.scrollWidth <= pre.clientWidth) pre.style.whiteSpace = "pre-wrap";
    else pre.style.overflowX = "visible";
  }

  /**
   * Tell the host which line of the ANSI text a plain click landed on, so it can choose the item
   * of a menu drawn there (the host decides whether the line is one). Only a single click on the
   * text: the second click of a double click would land on the screen the first one opened. Not
   * a link of the text (it opens its address), not the card's scroll bar or padding, and not in
   * markdown mode.
   */
  private postLineClick(e: MouseEvent): void {
    if (e.detail !== 1 || this.rev === undefined) return;
    if (this.contentEl.style.display === "none") return;
    const target = e.target as Node | null;
    if (!target || !this.contentEl.contains(target)) return;
    if (target instanceof Element && target.closest(".ansi-link")) return;
    const line = this.lineAt(e.clientX, e.clientY);
    if (line === undefined) return;
    this.postMsg({ kind: "ext_overlay_click", overlayId: this._overlayId, line, rev: this.rev });
  }

  /**
   * The line of the ANSI text at a point: the line breaks before the caret position the point
   * gives. A line the card wraps still counts as one line.
   */
  private lineAt(x: number, y: number): number | undefined {
    const doc = document as Document & {
      caretPositionFromPoint?: (
        x: number,
        y: number,
      ) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    let node: Node | undefined;
    let offset = 0;
    const position = doc.caretPositionFromPoint?.(x, y);
    if (position) {
      node = position.offsetNode;
      offset = position.offset;
    } else {
      const range = doc.caretRangeFromPoint?.(x, y);
      if (range) {
        node = range.startContainer;
        offset = range.startOffset;
      }
    }
    if (!node || !this.contentEl.contains(node)) return undefined;
    const before = document.createRange();
    before.setStart(this.contentEl, 0);
    before.setEnd(node, offset);
    return before.toString().split("\n").length - 1;
  }

  /** (Re)build the overlay action buttons. Clicking dispatches the key into the
   *  overlay Component's handleInput via ext_overlay_key (same path as typing). */
  private renderActions(actions?: { label: string; key: string }[]): void {
    this.actionsEl.replaceChildren();
    for (const action of actions ?? []) {
      if (!action || typeof action.key !== "string" || typeof action.label !== "string") continue;
      const btn = document.createElement("button");
      btn.textContent = action.label;
      btn.title = `${action.label} (${action.key})`;
      btn.style.cssText =
        "padding:6px 14px;border-radius:4px;border:1px solid var(--border, oklch(0.3 0 0));cursor:pointer;font-size:13px;background:var(--button-secondary-background, transparent);color:var(--foreground, oklch(0.9 0 0));";
      btn.addEventListener("click", () => {
        if (!this._isOpen) return;
        this.postMsg({
          kind: "ext_overlay_key",
          overlayId: this._overlayId,
          key: action.key,
          modifiers: { ctrl: false, alt: false, shift: false, meta: false },
        });
        // Keep keyboard focus on the overlay after a button click.
        this.focusInput();
      });
      this.actionsEl.appendChild(btn);
    }
  }

  close(): void {
    this.el.style.display = "none";
    this._isOpen = false;
    this._overlayId = "";
    this._sessionId = "";
    this.rev = undefined;
    this.composing = false;
    this.imeInput.value = "";
    this.contentEl.textContent = "";
    this.markdownEl.content = "";
    this.markdownEl.style.display = "none";
    this.contentEl.style.display = "";
    this.actionsEl.replaceChildren();
    this.onClose?.();
  }

  handleKey(e: KeyboardEvent): void {
    if (!this._isOpen) return;
    // A key an IME or a dead key is working on is left alone: stopping it would end the
    // composition, and its text arrives as `compositionend`, not as keys.
    if (e.isComposing || e.keyCode === 229 || e.key === "Process" || e.key === "Dead") return;
    // A paste chord is left untouched (not prevented, not stopped, not forwarded as a
    // key): the browser/VS Code turns it into a `paste` event, which handlePaste relays.
    if (isPasteChord(e)) return;
    // A copy chord with text of the overlay selected is the browser's / VS Code's action on that
    // selection, like a paste chord: leave it alone. With nothing selected it is still the
    // component's key (Ctrl+C cancels a pi-tui screen).
    if (isCopyChord(e) && this.hasSelectionInOverlay()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.postMsg({
      kind: "ext_overlay_key",
      overlayId: this._overlayId,
      key: e.key,
      modifiers: { ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, meta: e.metaKey },
    });
  }

  private hasSelectionInOverlay(): boolean {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed) return false;
    return this.el.contains(sel.anchorNode) && this.el.contains(sel.focusNode);
  }

  /** Relay the clipboard text of a paste into the overlay Component (bracketed on the host). */
  handlePaste(e: ClipboardEvent): void {
    if (!this._isOpen) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (!text) return;
    this.postMsg({ kind: "ext_overlay_paste", overlayId: this._overlayId, text });
  }
}

/** Ctrl/Cmd+V, Ctrl+Shift+V and Shift+Insert. AltGr (Ctrl+Alt) is not a paste chord. */
function isPasteChord(e: KeyboardEvent): boolean {
  if (e.altKey) return false;
  if (e.key === "Insert") return e.shiftKey && !e.ctrlKey && !e.metaKey;
  return (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v";
}

/** Ctrl/Cmd+C and Ctrl+Insert. Not AltGr (Ctrl+Alt), and not Ctrl+Shift+C (VS Code opens an
 *  external terminal on it). */
function isCopyChord(e: KeyboardEvent): boolean {
  if (e.altKey || e.shiftKey) return false;
  if (e.key === "Insert") return e.ctrlKey && !e.metaKey;
  return (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c";
}

// ── ExtRegion (header / footer / editor component display area) ───────────
//
// header/footer share the muted status-bar look used by the checkpoint/todolist
// bars (§ui-guide.md "bottom bar group"); editor keeps the brighter input-surface look
// since ext_editor_component is an interactive editing area, not a status readout.

export type ExtRegionVariant = "header" | "footer" | "editor";

// Pure string builder (no DOM) so the variant → style mapping is unit-testable
// directly: happy-dom's CSSStyleDeclaration rejects `var(--x, <fn(...)>)` values
// (e.g. `color:var(--foreground, oklch(...))`) for several properties, silently
// dropping those declarations from `element.style.*` getters — so asserting on
// the live DOM style object in tests can't tell a correct variant apart from a
// broken one. Real WebView (Chromium) parses these fine.
export function buildExtRegionStyle(variant: ExtRegionVariant): string {
  const borderSide = variant === "header" ? "border-bottom" : "border-top";
  // editor keeps the input-surface font-size var (matches reportViewportWidth()'s
  // probe font, so render width and reported columns stay consistent); header/footer
  // deliberately fix 11px to match the checkpoint/todolist bars (accepted underfill).
  const face =
    variant === "editor"
      ? "font-size:var(--vscode-editor-font-size, 13px);color:var(--foreground, oklch(0.9 0 0));"
      : "font-size:11px;color:var(--muted-foreground, oklch(0.55 0 0));";
  return (
    `display:none;margin:0;padding:2px 10px;min-height:20px;` +
    `font-family:var(--vscode-editor-font-family, monospace);${face}line-height:1.4;` +
    `white-space:pre;overflow-x:auto;background:var(--card, oklch(0.13 0 0));` +
    `${borderSide}:1px solid var(--border, oklch(0.25 0 0));`
  );
}

export class ExtRegion {
  readonly el: HTMLElement;

  constructor(className: string, variant: ExtRegionVariant) {
    this.el = document.createElement("pre");
    this.el.className = className;
    this.el.style.cssText = buildExtRegionStyle(variant);
  }

  update(lines: string[] | null): void {
    const source = lines === null ? "" : lines.join("\n");
    if (stripAnsiControl(source).length === 0) {
      this.el.style.display = "none";
      this.el.textContent = "";
      return;
    }
    renderAnsi(this.el, source, { reverse: false });
    this.el.style.display = "block";
  }
}

// ── Overlay Tree (session tree navigation) ────────────────────────────────

type TreeFilter = "default" | "no-tools" | "user-only" | "labeled-only" | "all";

const TREE_FILTERS: readonly TreeFilter[] = [
  "default",
  "no-tools",
  "user-only",
  "labeled-only",
  "all",
];

interface FlatRow {
  node: TreeNodeDTO;
  depth: number;
  prefix: string;
  visible: boolean;
  matchesSearch: boolean;
  isBranchPoint: boolean;
  isOnActivePath: boolean;
  isVisibleLeaf: boolean;
}

/** A summary wait (S or Shift+Enter) the overlay started; the host's answer must name its
 *  `operationId` to end it (ID 照合). */
interface TreePendingOperation {
  id: number;
  kind: "branch" | "navigate";
  targetId: string;
}

/** The view state of a hidden tree, kept until its face shows the owner again (T3). Held per
 *  owner AND tree instance: a re-show only restores the instance it names. */
interface HeldTreeView {
  filter: TreeFilter;
  cursor: number;
  foldedIds: string[];
  searchQuery: string;
  pending: TreePendingOperation | null;
}

export class OverlayTree {
  readonly el: HTMLElement;
  private readonly postMsg: (msg: unknown) => void;

  private nodes: TreeNodeDTO[] = [];
  private leafId: string | null = null;
  private effectiveLeafId: string | null = null;
  private rows: FlatRow[] = [];
  private cursor = 0;
  private _isOpen = false;
  /** The session whose tree this shows (specs/tree-overlay-session-scoped.md T1); undefined
   *  when the host named none — such a tree behaves as today, owned by no session. */
  private sessionId: string | undefined;
  /** The tree instance the host minted for the open record (ID 照合); undefined on the
   *  session-less compat form. */
  private treeInstanceId: number | undefined;
  /** View state of trees hidden because their face shows another session (T3), per owner and
   *  instance: the host re-sends the nodes on a re-show, but the view state lives only here. */
  private readonly heldViews = new Map<string, HeldTreeView>();

  // Phase 3: filter
  private filter: TreeFilter = "default";
  // Phase 4: fold
  private foldedIds = new Set<string>();
  // Phase 5: search
  private searchQuery = "";
  // Phase 6: label editing
  private editingRowIdx = -1;
  // Phase 7: summary
  private pending: TreePendingOperation | null = null;
  /** Source of operationIds. A re-show re-arming a run from the host's record advances past the
   *  id that run was admitted under, so fresh mints never collide with it. */
  private operationSeq = 0;
  /** The plain move (host waits for it, tree closed first) whose result is still owed, bounded
   *  to the latest navigation and cleared on reinit. A plain result never ends a summary or
   *  closes the tree; it only scrolls. */
  private plainOp: { id: number; instance: number | undefined } | null = null;
  /** (owner, instance) pairs a successful summarizing move closed for good: an old re-show must
   *  not bring them back. Cleared when the same pair is opened again. */
  private readonly retiredInstances = new Set<string>();
  private summaryStatusTimer: ReturnType<typeof setTimeout> | undefined;

  // DOM refs
  private headerEl: HTMLElement;
  private filterEl: HTMLSelectElement;
  private searchEl: HTMLInputElement;
  private listEl: HTMLElement;
  private statusEl: HTMLElement;

  onClose?: () => void;

  constructor(postMsg: (msg: unknown) => void) {
    this.postMsg = postMsg;

    this.el = document.createElement("div");
    this.el.className = "overlay-backdrop";
    this.el.style.cssText =
      "display:none;position:fixed;inset:0;background:oklch(0 0 0 / 0.5);z-index:200;align-items:center;justify-content:center;";
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) this.close();
    });

    const card = document.createElement("div");
    card.style.cssText =
      "background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:8px;max-width:640px;width:95%;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 8px 24px oklch(0 0 0 / 0.6);";

    // Header
    this.headerEl = document.createElement("div");
    this.headerEl.style.cssText =
      "display:flex;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--border, oklch(0.3 0 0));flex-shrink:0;";
    const title = document.createElement("span");
    title.textContent = "Session Tree";
    title.style.cssText =
      "color:var(--foreground, oklch(0.9 0 0));font-size:14px;font-weight:600;flex:1;";

    // Phase 3: filter select
    this.filterEl = document.createElement("select");
    this.filterEl.style.cssText =
      "background:var(--card, oklch(0.12 0 0));color:var(--foreground, oklch(0.9 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:4px;font-size:11px;padding:2px 4px;outline:none;cursor:pointer;";
    for (const [val, label] of [
      ["default", "Default"],
      ["no-tools", "No tools"],
      ["user-only", "User only"],
      ["labeled-only", "Labeled"],
      ["all", "All"],
    ] as const) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      this.filterEl.appendChild(opt);
    }
    this.filterEl.addEventListener("change", () => {
      this.filter = this.filterEl.value as TreeFilter;
      this.rebuild();
    });

    const charsInput = document.createElement("input");
    charsInput.type = "number";
    charsInput.value = "60";
    charsInput.min = "20";
    charsInput.max = "500";
    charsInput.title = "Max chars per message in text export";
    charsInput.style.cssText =
      "width:40px;background:var(--card, oklch(0.12 0 0));color:var(--foreground, oklch(0.9 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:3px;font-size:10px;padding:1px 3px;text-align:center;outline:none;";

    const detailBtn = document.createElement("button");
    detailBtn.textContent = "☰";
    detailBtn.title = "Open session tree as text";
    detailBtn.style.cssText =
      "background:none;border:none;color:var(--muted-foreground, oklch(0.6 0 0));cursor:pointer;font-size:14px;line-height:1;padding:0 4px;";
    detailBtn.addEventListener("mouseenter", () => {
      detailBtn.style.color = "var(--foreground, oklch(0.9 0 0))";
    });
    detailBtn.addEventListener("mouseleave", () => {
      detailBtn.style.color = "var(--muted-foreground, oklch(0.6 0 0))";
    });
    detailBtn.addEventListener("click", () => {
      const maxChars = Math.max(20, Math.min(500, parseInt(charsInput.value, 10) || 60));
      this.postMsg({ kind: "tree_detail", maxChars, filter: this.filter });
    });

    const closeBtn = document.createElement("button");
    closeBtn.textContent = "×";
    closeBtn.style.cssText =
      "background:none;border:none;color:var(--muted-foreground, oklch(0.6 0 0));cursor:pointer;font-size:18px;line-height:1;padding:0 4px;";
    closeBtn.addEventListener("click", () => this.close());

    this.headerEl.append(title, this.filterEl, charsInput, detailBtn, closeBtn);

    // Phase 5: search input
    this.searchEl = document.createElement("input");
    this.searchEl.type = "text";
    this.searchEl.placeholder = "Search tree...";
    this.searchEl.style.cssText =
      "width:100%;box-sizing:border-box;padding:6px 12px;background:var(--card, oklch(0.12 0 0));color:var(--foreground, oklch(0.9 0 0));border:none;border-bottom:1px solid var(--border, oklch(0.3 0 0));outline:none;font-size:12px;flex-shrink:0;";
    this.searchEl.addEventListener("input", () => {
      this.searchQuery = this.searchEl.value;
      this.rebuild();
    });
    this.searchEl.addEventListener("keydown", (e) => this.onSearchKey(e));

    // List container
    this.listEl = document.createElement("div");
    this.listEl.style.cssText =
      "flex:1;overflow-y:auto;padding:4px 0;font-family:var(--vscode-editor-font-family, monospace);font-size:12px;";

    // Status bar (Phase 7: summary progress)
    this.statusEl = document.createElement("div");
    this.statusEl.style.cssText =
      "display:none;padding:8px 16px;border-top:1px solid var(--border, oklch(0.3 0 0));font-size:11px;color:var(--muted-foreground, oklch(0.55 0 0));flex-shrink:0;";

    card.append(this.headerEl, this.searchEl, this.listEl, this.statusEl);
    this.el.appendChild(card);
  }

  get isOpen() {
    return this._isOpen;
  }

  /** The session whose tree this shows; undefined when the host named none. */
  get owner(): string | undefined {
    return this.sessionId;
  }

  /** A summary was asked for (S or Shift+Enter) and the host has not ended it yet. */
  get isSummaryPending() {
    return this.pending !== null;
  }

  /** The tree instance the host named for the open record; undefined on the compat form. */
  get instanceId(): number | undefined {
    return this.treeInstanceId;
  }

  /** What the close announcement should name: the instance it closed, and the plain move still
   *  owed a result (the operation that caused the close), if any. */
  get closeContext(): { treeInstanceId?: number; operationId?: number } {
    const context: { treeInstanceId?: number; operationId?: number } = {};
    if (this.isTagged) {
      if (this.treeInstanceId !== undefined) context.treeInstanceId = this.treeInstanceId;
      if (this.plainOp !== null) context.operationId = this.plainOp.id;
    }
    return context;
  }

  private get isTagged(): boolean {
    return this.sessionId !== undefined;
  }

  private heldKeyOf(owner: string | undefined, instance: number | undefined): string {
    return `${owner ?? ""}\u0000${instance ?? ""}`;
  }

  private instanceInKey(key: string): number | undefined {
    const raw = key.slice(key.indexOf("\u0000") + 1);
    return raw === "" ? undefined : Number(raw);
  }

  private isRetired(owner: string | undefined, instance: number | undefined): boolean {
    if (owner === undefined) return false;
    return this.retiredInstances.has(this.heldKeyOf(owner, instance));
  }

  /** Mint the operation a new summary wait waits under and make it the pending one. */
  private mintOperation(kind: "branch" | "navigate", targetId: string): TreePendingOperation {
    const op = { id: this.operationSeq++, kind, targetId };
    this.pending = op;
    return op;
  }

  /** Stop the pending summary once: one abort per operation, naming the operation it stops. */
  private abortPending(): void {
    if (!this.pending) return;
    const message: Record<string, unknown> = {
      kind: "tree_abort_summary",
      sessionId: this.sessionId,
    };
    if (this.isTagged) {
      if (this.treeInstanceId !== undefined) message.treeInstanceId = this.treeInstanceId;
      message.operationId = this.pending.id;
    }
    this.postMsg(message);
    this.pending = null;
  }

  /**
   * `filterMode` is the initial filter of the pi `treeFilterMode` setting; every open starts from
   * it, as in the pi CLI. Without one (or an unknown one) the filter is "default". `sessionId`
   * names the session whose tree this is (T1) and `treeInstanceId` the host-minted instance (ID
   * 照合); omitting both keeps the old, session-less behavior.
   */
  open(
    nodes: TreeNodeDTO[],
    leafId: string | null,
    filterMode?: string,
    sessionId?: string,
    treeInstanceId?: number,
  ): void {
    this.filter = TREE_FILTERS.find((f) => f === filterMode) ?? "default";
    this.filterEl.value = this.filter;
    this.nodes = nodes;
    this.leafId = leafId;
    this.sessionId = sessionId;
    this.treeInstanceId = treeInstanceId;
    this.cursor = 0;
    this.foldedIds.clear();
    this.searchQuery = "";
    this.searchEl.value = "";
    this.editingRowIdx = -1;
    this.pending = null;
    if (sessionId !== undefined) {
      // A fresh open of (owner, instance) revives the pair; held views of the same owner naming
      // another instance are stale — their record went away with that instance.
      this.retiredInstances.delete(this.heldKeyOf(sessionId, treeInstanceId));
      const keep = this.heldKeyOf(sessionId, treeInstanceId);
      for (const key of [...this.heldViews.keys()]) {
        if (key.slice(0, key.indexOf("\u0000")) === sessionId && key !== keep)
          this.heldViews.delete(key);
      }
    }
    clearTimeout(this.summaryStatusTimer);
    this.statusEl.style.display = "none";
    this.el.style.display = "flex";
    this._isOpen = true;
    this.rebuild();
    // Set cursor to leaf position (like CLI)
    if (this.effectiveLeafId) {
      const visible = this.rows.filter((r) => r.visible);
      const leafIdx = visible.findIndex((r) => r.node.id === this.effectiveLeafId);
      if (leafIdx >= 0) this.cursor = leafIdx;
    }
    this.renderList();
    // Focus the list and scroll to cursor
    requestAnimationFrame(() => {
      this.listEl.focus();
      this.highlightCursor();
      const activeEl = this.listEl.querySelector<HTMLElement>(`[data-vi="${this.cursor}"]`);
      activeEl?.scrollIntoView({ block: "center" });
    });
  }

  close(): void {
    this.el.style.display = "none";
    this._isOpen = false;
    this.editingRowIdx = -1;
    this.searchQuery = "";
    this.searchEl.value = "";
    this.filter = "default";
    this.filterEl.value = "default";
    this.foldedIds.clear();
    this.abortPending();
    this.onClose?.();
  }

  /**
   * T3: the face shows another session — hide this tree without answering it. The pending
   * summary keeps running (Q2) and the close is not announced: the host keeps its record and
   * re-sends the tree ({@link reshow}) when the face comes back. The view state waits in
   * {@link heldViews} for that re-show.
   */
  hide(): void {
    if (!this._isOpen) return;
    if (this.sessionId !== undefined) {
      this.heldViews.set(this.heldKeyOf(this.sessionId, this.treeInstanceId), {
        filter: this.filter,
        cursor: this.cursor,
        foldedIds: [...this.foldedIds],
        searchQuery: this.searchQuery,
        pending: this.pending,
      });
      this.pending = null;
    }
    this.el.style.display = "none";
    this._isOpen = false;
    this.postMsg({ kind: "overlay_focus", active: false });
  }

  /**
   * T3: the face shows the owner again — open the fresh nodes with the view state hidden away,
   * and the summary state the host kept: `running` restores the waiting UI under the operation
   * it was admitted as (the held view's original operationId when there is one, else the id the
   * host handed back), an ended one is told here and never re-arms. Without a held view, this is
   * a plain open at the leaf, as today. Returns false — answering nothing — when the instance
   * this re-show names was retired by its own successful summary move: its record could not
   * outlive the close the tree announced, so nothing may bring it back.
   */
  reshow(
    nodes: TreeNodeDTO[],
    leafId: string | null,
    filterMode?: string,
    summary?: TreeSummaryState,
    sessionId = this.sessionId,
    treeInstanceId?: number,
  ): boolean {
    if (this.isRetired(sessionId, treeInstanceId)) return false;
    if (this._isOpen) this.hide(); // a tree of another session is still shown: hold it too
    const held =
      sessionId !== undefined
        ? this.heldViews.get(this.heldKeyOf(sessionId, treeInstanceId))
        : undefined;
    if (sessionId !== undefined) this.heldViews.delete(this.heldKeyOf(sessionId, treeInstanceId));
    this.foldedIds.clear();
    this.searchQuery = "";
    this.searchEl.value = "";
    this.open(nodes, leafId, filterMode, sessionId, treeInstanceId);
    if (held) {
      this.filter = TREE_FILTERS.find((f) => f === held.filter) ?? "default";
      this.filterEl.value = this.filter;
      this.foldedIds = new Set(held.foldedIds);
      this.searchQuery = held.searchQuery;
      this.searchEl.value = held.searchQuery;
      this.rebuild();
      this.cursor = held.cursor;
      const visible = this.rows.filter((r) => r.visible);
      if (this.cursor >= visible.length) this.cursor = Math.max(0, visible.length - 1);
      this.highlightCursor();
      if (summary?.state === "running") this.pending = held.pending;
    }
    // The host's record is authoritative on how the summary ended while the face was away.
    if (summary?.state === "running") {
      if (!this.pending) {
        this.pending = {
          id: summary.operationId ?? this.operationSeq++,
          kind: summary.kind,
          targetId: summary.targetId,
        };
        if (summary.operationId !== undefined) {
          this.operationSeq = Math.max(this.operationSeq, summary.operationId + 1);
        }
      }
      if (summary.kind === "navigate") {
        this.statusEl.textContent = "Generating summary...";
        this.statusEl.style.display = "block";
      } else {
        this.rebuild(); // the row's S button reads the pending operation
      }
    } else if (summary?.state === "complete") {
      this.showSummaryComplete();
    } else if (summary?.state === "cancelled") {
      this.showSummaryCancelled();
    } else if (summary?.state === "failed") {
      this.showSummaryFailed();
    }
    return true;
  }

  /**
   * T3b: the face re-initialises — the host has dropped every record, so the visible tree and
   * every held view go without a word (no abort, no close announcement). With an instance
   * cutoff only state of instances up to it goes: an older reset must not discard a tree
   * opened after it.
   */
  discardAll(cutoff?: number): void {
    const covers = (instance: number | undefined): boolean =>
      cutoff === undefined || instance === undefined || instance <= cutoff;
    for (const key of [...this.heldViews.keys()]) {
      if (covers(this.instanceInKey(key))) this.heldViews.delete(key);
    }
    for (const key of [...this.retiredInstances]) {
      if (covers(this.instanceInKey(key))) this.retiredInstances.delete(key);
    }
    if (!covers(this.treeInstanceId)) return;
    // The flag drops before the focus post so the receiver-side aggregation (the
    // `host.postMessage` wrapper in webview-entry's main()) does not count this very tree
    // as still holding the relay focus when it re-states the aggregate.
    const wasOpen = this._isOpen;
    this._isOpen = false;
    if (wasOpen) this.postMsg({ kind: "overlay_focus", active: false });
    this.pending = null;
    this.plainOp = null;
    this.foldedIds.clear();
    this.searchQuery = "";
    this.searchEl.value = "";
    this.summaryStatusTimer && clearTimeout(this.summaryStatusTimer);
    this.statusEl.style.display = "none";
    this.editingRowIdx = -1;
    this.el.style.display = "none";
  }

  updateNodes(nodes: TreeNodeDTO[], leafId: string | null): void {
    this.nodes = nodes;
    this.leafId = leafId;
    this.rebuild();
  }

  updateLabel(entryId: string, label: string | undefined): void {
    const node = this.nodes.find((n) => n.id === entryId);
    if (node) {
      if (label) node.label = label;
      else delete node.label;
      this.rebuild();
    }
  }

  showSummaryProgress(text: string): void {
    clearTimeout(this.summaryStatusTimer);
    this.statusEl.textContent = "Generating summary... " + text.slice(0, 80);
    this.statusEl.style.display = "block";
  }

  private showSummaryNotice(text: string): void {
    clearTimeout(this.summaryStatusTimer);
    this.pending = null;
    this.statusEl.textContent = text;
    this.statusEl.style.display = "block";
    this.summaryStatusTimer = setTimeout(() => {
      this.statusEl.style.display = "none";
    }, 2000);
  }

  showSummaryComplete(): void {
    this.showSummaryNotice("Summary complete.");
  }

  showSummaryCancelled(): void {
    this.showSummaryNotice("Summary cancelled.");
    // The S button of the row shows "..." while a summary runs; only a redraw gives it back.
    this.rebuild();
  }

  /**
   * The host could not make the summary. The cause is shown by the `fault` banner. Unlike
   * progress, this can arrive before any progress (busy, no model), so the line is shown here.
   */
  showSummaryFailed(): void {
    this.showSummaryNotice("Summary failed.");
    this.rebuild();
  }

  /**
   * A move with a summary (Shift+Enter) succeeded. The summary is no longer pending, so closing
   * sends no `tree_abort_summary`. The instance is retired: its record could not outlive the
   * close announced here, so a re-show that still names it answers nothing and opens nothing.
   */
  closeAfterSummaryMove(): void {
    this.pending = null;
    this.statusEl.style.display = "none";
    if (this.isTagged)
      this.retiredInstances.add(this.heldKeyOf(this.sessionId, this.treeInstanceId));
    this.close();
  }

  /**
   * Classify a `tree_navigate_result` against this tree's waits and consume what it answers:
   * "summary" ends the pending S / Shift+Enter wait (the caller closes the tree or tells the
   * ending), "plain" consumes the owed plain-move result (scroll only — a plain result never
   * ends a summary or closes a tree), null answers nothing of this tree's. A tagged wait ends
   * only on its operationId; a result naming no operation is the older plain move's answer while
   * one is owed (a stale plain result must not close a later wait), else it pairs with the
   * pending wait as the legacy form. A session-less tree behaves as today.
   */
  takeNavigateResult(operationId: number | undefined): "summary" | "plain" | null {
    if (this.pending && !this.isTagged) {
      this.pending = null;
      return "summary";
    }
    if (this.pending && this.isTagged) {
      if (operationId !== undefined) {
        if (operationId === this.pending.id) {
          this.pending = null;
          return "summary";
        }
      } else if (this.plainOp === null) {
        this.pending = null;
        return "summary";
      }
    }
    if (this.plainOp !== null && this.isTagged) {
      if (operationId === undefined || operationId === this.plainOp.id) {
        this.plainOp = null;
        return "plain";
      }
    }
    return null;
  }

  /**
   * Apply a `tree_summary_*` event to its operation: the visible tree's pending wait, or a held
   * view's — an operation that ended while its tree waited hidden is completed there, drawing
   * nothing for another session's view. Returns whether this tree owned the operation.
   */
  applySummaryEvent(
    kind: "progress" | "complete" | "cancelled" | "failed",
    operationId: number | undefined,
    text?: string,
  ): boolean {
    if (this.pending) {
      const match = this.isTagged ? operationId === this.pending.id : operationId === undefined;
      if (match) {
        if (kind === "progress") this.showSummaryProgress(text ?? "");
        else if (kind === "complete") this.showSummaryComplete();
        else if (kind === "cancelled") this.showSummaryCancelled();
        else this.showSummaryFailed();
        return true;
      }
    }
    if (operationId !== undefined) {
      for (const held of this.heldViews.values()) {
        if (held.pending && held.pending.id === operationId) {
          held.pending = null;
          return true;
        }
      }
    }
    return false;
  }

  // ── Build flat row list ──────────────────────────────────────────────

  private rebuild(): void {
    // ── Phase 1: build nodeMap and visibleChildren (CUI-compatible approach) ──
    // Like CLI tree-selector.ts recalculateVisualStructure():
    // - nodeMap: id → TreeNodeDTO (all nodes)
    // - visibleNodes: nodes that pass the current filter
    // - visibleChildren: for each visible node (and null for roots),
    //   list the visible nodes whose nearest visible ancestor is that node.
    //   This makes filtered-out intermediate nodes (model_change, custom, etc.) transparent.

    const nodeMap = new Map<string, TreeNodeDTO>();
    for (const n of this.nodes) nodeMap.set(n.id, n);

    // Build active path (root → leaf) for highlighting
    const activePathIds = new Set<string>();
    if (this.leafId) {
      let cur: string | null = this.leafId;
      while (cur) {
        activePathIds.add(cur);
        cur = nodeMap.get(cur)?.parentId ?? null;
      }
    }

    const visibleNodes = this.nodes.filter((n) => this.passesFilter(n));

    // Find nearest visible ancestor for a node (walking up via parentId)
    const findVisibleAncestor = (id: string): string | null => {
      let cur = nodeMap.get(id)?.parentId ?? null;
      while (cur !== null) {
        if (nodeMap.get(cur) && this.passesFilter(nodeMap.get(cur)!)) return cur;
        cur = nodeMap.get(cur)?.parentId ?? null;
      }
      return null;
    };

    // visibleChildren: visibleAncestorId (or null) → visibleChildren[]
    const visibleChildren = new Map<string | null, TreeNodeDTO[]>();
    visibleChildren.set(null, []);
    for (const n of visibleNodes) {
      const ancestorId = findVisibleAncestor(n.id);
      const list = visibleChildren.get(ancestorId) ?? [];
      list.push(n);
      visibleChildren.set(ancestorId, list);
    }

    // ── Phase 2: DFS over visible tree (CUI indent rules) ──
    // Matches CLI tree-selector.ts flattenTree() indentation semantics:
    // - branch points: children get +1 indent (multipleChildren)
    // - first generation after a branch: also +1 (justBranched)
    // - single-child chains: stay flat
    // gutters track which vertical lines (│) to draw at each indent level.
    const flat: FlatRow[] = [];
    const visibleRoots = visibleChildren.get(null) ?? [];
    const multipleRoots = visibleRoots.length > 1;

    // Each gutter: { pos: indent level, show: bool (show │ or blank) }
    type Gutter = { pos: number; show: boolean };

    // Stack-based DFS (reverse push order to process forward)
    type StackItem = {
      node: TreeNodeDTO;
      indent: number;
      justBranched: boolean;
      showConnector: boolean;
      isLast: boolean;
      gutters: Gutter[];
      isVirtualRootChild: boolean;
    };
    const stack: StackItem[] = [];

    for (let i = visibleRoots.length - 1; i >= 0; i--) {
      stack.push({
        node: visibleRoots[i]!,
        indent: multipleRoots ? 1 : 0,
        justBranched: multipleRoots,
        showConnector: multipleRoots,
        isLast: i === visibleRoots.length - 1,
        gutters: [],
        isVirtualRootChild: multipleRoots,
      });
    }

    while (stack.length > 0) {
      const { node, indent, justBranched, showConnector, isLast, gutters, isVirtualRootChild } =
        stack.pop()!;

      const children = visibleChildren.get(node.id) ?? [];
      // branch_summary nodes don't count toward branching — they're flat annotations
      const regularCount = children.filter((c) => c.type !== "branch_summary").length;
      const isBranchPoint = regularCount >= 2;
      const matchesSearch = this.matchesSearch(node);

      // Build prefix string from gutters + connector
      // displayIndent: shift by -1 if multipleRoots (roots show at 0)
      const displayIndent = multipleRoots ? Math.max(0, indent - 1) : indent;
      const connectorDisplayed = showConnector && !isVirtualRootChild;
      const connectorPosition = Math.max(0, displayIndent - 1);

      const totalChars = displayIndent * 3;
      let prefixStr = "";
      for (let ci = 0; ci < totalChars; ci++) {
        const level = Math.floor(ci / 3);
        const posInLevel = ci % 3;
        const gutter = gutters.find((g) => g.pos === level);
        if (gutter) {
          prefixStr += posInLevel === 0 ? (gutter.show ? "|" : " ") : " ";
        } else if (connectorDisplayed && level === connectorPosition) {
          if (posInLevel === 0) prefixStr += isLast ? "`" : "+";
          else if (posInLevel === 1) prefixStr += "-";
          else prefixStr += " ";
        } else {
          prefixStr += " ";
        }
      }

      const isVisibleLeaf = children.length === 0;
      flat.push({
        node,
        depth: displayIndent,
        prefix: prefixStr,
        visible: true,
        matchesSearch,
        isBranchPoint,
        isOnActivePath: activePathIds.has(node.id),
        isVisibleLeaf,
      });

      if (this.foldedIds.has(node.id) && isBranchPoint) continue;

      // Child indent rules (same as CLI)
      let childIndent: number;
      if (isBranchPoint) childIndent = indent + 1;
      else if (justBranched && indent > 0) childIndent = indent + 1;
      else childIndent = indent;

      const childGutters: Gutter[] = connectorDisplayed
        ? [...gutters, { pos: connectorPosition, show: !isLast }]
        : gutters;

      // Push children: regular children with normal branching, branch_summary as flat annotations
      // Regular children first (deeper in stack), then summaries (rendered right after parent)
      const regularChildren: TreeNodeDTO[] = [];
      const summaryChildren: TreeNodeDTO[] = [];
      for (const c of children) {
        if (c.type === "branch_summary") summaryChildren.push(c);
        else regularChildren.push(c);
      }

      for (let i = regularChildren.length - 1; i >= 0; i--) {
        stack.push({
          node: regularChildren[i]!,
          indent: childIndent,
          justBranched: isBranchPoint,
          showConnector: isBranchPoint,
          isLast: i === regularChildren.length - 1,
          gutters: childGutters,
          isVirtualRootChild: false,
        });
      }
      for (let i = summaryChildren.length - 1; i >= 0; i--) {
        stack.push({
          node: summaryChildren[i]!,
          indent: childIndent,
          justBranched: false,
          showConnector: false,
          isLast: false,
          gutters: childGutters,
          isVirtualRootChild: false,
        });
      }
    }

    // Phase 5: search visibility — show only matching nodes
    if (this.searchQuery) {
      for (const r of flat) r.visible = r.matchesSearch;
    }

    this.rows = flat;

    // Compute effective leaf: if real leafId is filtered out, walk up to find nearest visible ancestor
    this.effectiveLeafId = this.leafId;
    if (this.leafId) {
      const visibleIds = new Set(this.rows.filter((r) => r.visible).map((r) => r.node.id));
      if (!visibleIds.has(this.leafId)) {
        const nodeMap = new Map(this.nodes.map((n) => [n.id, n]));
        let cur: string | null = this.leafId;
        while (cur) {
          if (visibleIds.has(cur)) {
            this.effectiveLeafId = cur;
            break;
          }
          const node = nodeMap.get(cur);
          cur = node?.parentId ?? null;
        }
      }
    }

    // Clamp cursor
    const visibleCount = this.rows.filter((r) => r.visible).length;
    if (this.cursor >= visibleCount) this.cursor = Math.max(0, visibleCount - 1);

    this.renderList();
  }

  // Settings/bookkeeping types hidden in default view (matches CLI tree-selector)
  private static readonly SETTINGS_TYPES = new Set([
    "label",
    "custom",
    "model_change",
    "thinking_level_change",
    "session_info",
  ]);

  private passesFilter(node: TreeNodeDTO): boolean {
    // Pre-filter: hide assistant messages with no text (tool-call-only), matching CLI behavior
    // (We don't have stopReason/hasText info in DTO, so skip this for now — only filter by type/role)
    const isSettings = OverlayTree.SETTINGS_TYPES.has(node.type);
    const isToolResult = node.type === "message" && node.role === "toolResult";
    // tool-call-only assistant: hasText explicitly false (not just undefined)
    const isToolCallOnly =
      node.type === "message" && node.role === "assistant" && node.hasText === false;
    switch (this.filter) {
      case "all":
        return true;
      case "default":
        return !isSettings;
      case "no-tools":
        return !isSettings && !isToolResult && !isToolCallOnly;
      case "user-only":
        return node.type === "message" && node.role === "user";
      case "labeled-only":
        return !!node.label;
    }
  }

  private matchesSearch(node: TreeNodeDTO): boolean {
    if (!this.searchQuery) return true;
    const q = this.searchQuery.toLowerCase();
    return (
      node.text.toLowerCase().includes(q) ||
      (node.fullText?.toLowerCase().includes(q) ?? false) ||
      (node.label?.toLowerCase().includes(q) ?? false)
    );
  }

  private renderList(): void {
    this.listEl.innerHTML = "";
    this.listEl.tabIndex = 0;
    this.listEl.style.outline = "none";

    const visible = this.rows.filter((r) => r.visible);
    if (visible.length === 0) {
      const empty = document.createElement("div");
      empty.textContent = this.searchQuery ? "No matches" : "Empty tree";
      empty.style.cssText =
        "padding:16px;text-align:center;color:var(--muted-foreground, oklch(0.5 0 0));";
      this.listEl.appendChild(empty);
      return;
    }

    for (let vi = 0; vi < visible.length; vi++) {
      const row = visible[vi]!;
      const el = this.renderRow(row, vi);
      this.listEl.appendChild(el);
    }
  }

  private renderRow(row: FlatRow, visibleIdx: number): HTMLElement {
    const { node, prefix } = row;
    const isActive = visibleIdx === this.cursor;
    const isLeaf = node.id === this.effectiveLeafId;
    const isFolded = this.foldedIds.has(node.id) && row.isBranchPoint;

    const el = document.createElement("div");
    el.dataset.vi = String(visibleIdx);
    el.style.cssText = `position:relative;padding:2px 28px 2px 0;cursor:pointer;display:flex;align-items:baseline;white-space:nowrap;${isActive ? "background:var(--accent, oklch(0.25 0 0));" : ""}`;

    // ── Left border for current leaf ──
    if (isLeaf) {
      el.style.borderLeft = "2px solid oklch(0.65 0.15 145)";
      el.style.paddingLeft = "0";
    }

    // ── Monospace gutter: prefix + fold + type (all in one fixed-font span) ──
    const foldChar = row.isBranchPoint ? (isFolded ? "+" : "-") : " ";
    let typeChar: string;
    let typeColor: string;
    if (node.role === "user") {
      typeChar = "U";
      typeColor = "oklch(0.75 0.12 200)";
    } else if (node.role === "assistant" || node.role === "bashExecution") {
      typeChar = "A";
      typeColor = "oklch(0.75 0.12 145)";
    } else if (node.role === "toolResult") {
      typeChar = "T";
      typeColor = "oklch(0.65 0.1 60)";
    } else if (node.type === "compaction") {
      typeChar = "C";
      typeColor = "oklch(0.65 0.1 50)";
    } else if (node.type === "branch_summary") {
      typeChar = "S";
      typeColor = "oklch(0.65 0.1 300)";
    } else {
      typeChar = ".";
      typeColor = "var(--muted-foreground, oklch(0.4 0 0))";
    }

    // prefix rendered as plain text in monospace, then fold and type as colored inline spans
    const gutterEl = document.createElement("span");
    gutterEl.style.cssText =
      "flex-shrink:0;font-family:'Courier New',Courier,monospace;font-size:12px;white-space:pre;color:var(--muted-foreground, oklch(0.4 0 0));";
    gutterEl.textContent = prefix;

    const foldEl = document.createElement("span");
    const foldColor = row.isBranchPoint
      ? "oklch(0.75 0.15 55)"
      : "var(--muted-foreground, oklch(0.5 0 0))";
    foldEl.style.cssText = `flex-shrink:0;font-family:'Courier New',Courier,monospace;font-size:12px;white-space:pre;color:${foldColor};cursor:pointer;`;
    foldEl.textContent = foldChar + " ";
    if (row.isBranchPoint) {
      foldEl.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleFold(node.id);
      });
    }

    const typeEl = document.createElement("span");
    typeEl.style.cssText = `flex-shrink:0;font-family:'Courier New',Courier,monospace;font-size:12px;white-space:pre;color:${typeColor};`;
    typeEl.textContent = typeChar + " ";

    // ── Leaf marker (red dot) ──
    const leafSpan = document.createElement("span");
    leafSpan.style.cssText =
      "flex-shrink:0;font-size:11px;color:oklch(0.65 0.2 25);margin-right:2px;";
    leafSpan.textContent = isLeaf ? "● " : "";

    // ── Label badge ──
    const labelSpan = document.createElement("span");
    if (node.label) {
      labelSpan.textContent = `[${node.label}]`;
      labelSpan.style.cssText =
        "flex-shrink:0;font-size:10px;color:oklch(0.75 0.12 60);margin-right:4px;";
    }

    // ── Checkpoint marker ──
    const checkpointSpan = document.createElement("span");
    if (node.checkpoints && node.checkpoints.length > 0) {
      const cps = node.checkpoints;
      const count = cps.length;
      const supDigit = (n: number): string => {
        const map: Record<string, string> = {
          "0": "⁰",
          "1": "¹",
          "2": "²",
          "3": "³",
          "4": "⁴",
          "5": "⁵",
          "6": "⁶",
          "7": "⁷",
          "8": "⁸",
          "9": "⁹",
        };
        return String(n)
          .split("")
          .map((d) => map[d] ?? d)
          .join("");
      };
      checkpointSpan.textContent = count > 1 ? `◉${supDigit(count)} ` : "◉ ";
      const lines = cps.map((c) => {
        const lbl = c.label ?? new Date(c.createdAt).toISOString();
        const sessionLabel = c.isCurrentSession
          ? "this session"
          : c.sessionName
            ? `session: ${c.sessionName}`
            : "session: (unnamed)";
        return `[${c.origin}] ${lbl} (${new Date(c.createdAt).toLocaleString()}) — ${sessionLabel}`;
      });
      checkpointSpan.title = lines.join("\n");
      checkpointSpan.style.cssText =
        "flex-shrink:0;font-size:11px;color:oklch(0.75 0.18 145);margin-right:4px;cursor:pointer;";
      checkpointSpan.addEventListener("click", (e) => {
        e.stopPropagation();
        this.postMsg({
          kind: "checkpoint_open_menu",
          checkpointIds: cps.map((c) => c.id),
          sessionId: this.sessionId,
        });
      });
    }

    // ── Text content ──
    const textSpan = document.createElement("span");
    textSpan.style.cssText =
      "overflow:hidden;text-overflow:ellipsis;color:var(--foreground, oklch(0.85 0 0));font-size:12px;";

    if (this.searchQuery && node.text.toLowerCase().includes(this.searchQuery.toLowerCase())) {
      const idx = node.text.toLowerCase().indexOf(this.searchQuery.toLowerCase());
      const before = node.text.slice(0, idx);
      const match = node.text.slice(idx, idx + this.searchQuery.length);
      const after = node.text.slice(idx + this.searchQuery.length);
      textSpan.innerHTML =
        esc(before) +
        `<mark style="background:oklch(0.5 0.15 80 / 0.4);color:inherit;padding:0 1px;border-radius:2px;">${esc(match)}</mark>` +
        esc(after);
    } else {
      textSpan.textContent = node.text;
    }

    // ── Hover action buttons (not for custom/settings entries) ──
    const hoverBtns: HTMLButtonElement[] = [];
    const isActionable =
      node.type === "message" || node.type === "branch_summary" || node.type === "compaction";

    // Summarize button
    if (node.type === "message") {
      const pending =
        this.pending !== null &&
        this.pending.kind === "branch" &&
        this.pending.targetId === node.id;
      const sumBtn = document.createElement("button");
      sumBtn.textContent = pending ? "..." : "S";
      sumBtn.title = "Summarize this branch";
      sumBtn.style.cssText = `position:absolute;right:2px;top:50%;transform:translateY(-50%);background:var(--card, oklch(0.18 0 0));border:1px solid var(--border, oklch(0.3 0 0));color:oklch(0.65 0.1 300);cursor:pointer;padding:1px 5px;border-radius:3px;font-size:10px;line-height:1;opacity:${pending ? "1" : "0"};transition:opacity 0.15s;`;
      sumBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.isTagged && this.pending) return; // one wait per tagged tree: no duplicate start
        sumBtn.textContent = "...";
        sumBtn.style.opacity = "1";
        const op = this.mintOperation("branch", node.id);
        const message: Record<string, unknown> = {
          kind: "tree_summarize_branch",
          leafId: node.id,
          sessionId: this.sessionId,
        };
        if (this.isTagged) {
          if (this.treeInstanceId !== undefined) message.treeInstanceId = this.treeInstanceId;
          message.operationId = op.id;
        }
        this.postMsg(message);
      });
      el.appendChild(sumBtn);
      hoverBtns.push(sumBtn);
    }

    // ── Label edit button (hover, actionable entries only) ──
    if (isActionable) {
      const labelBtn = document.createElement("button");
      labelBtn.textContent = "L";
      labelBtn.title = "Edit label (Shift+L)";
      labelBtn.style.cssText = `position:absolute;right:${node.type === "message" ? 20 : 2}px;top:50%;transform:translateY(-50%);background:var(--card, oklch(0.18 0 0));border:1px solid var(--border, oklch(0.3 0 0));color:oklch(0.75 0.12 60);cursor:pointer;padding:1px 5px;border-radius:3px;font-size:10px;line-height:1;opacity:0;transition:opacity 0.15s;`;
      labelBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.cursor = visibleIdx;
        this.startLabelEdit();
      });
      el.appendChild(labelBtn);
      hoverBtns.push(labelBtn);
    }

    el.append(gutterEl, foldEl, typeEl, leafSpan, labelSpan, checkpointSpan, textSpan);

    // Hover = highlight + show action buttons, Click = navigate
    el.addEventListener("mouseenter", () => {
      this.cursor = visibleIdx;
      this.highlightCursor();
      for (const b of hoverBtns) b.style.opacity = "1";
    });
    el.addEventListener("mouseleave", () => {
      for (const b of hoverBtns) if (b.textContent !== "...") b.style.opacity = "0";
    });
    if (isActionable) {
      el.addEventListener("click", () => {
        this.navigateTo(node.id);
      });
    }

    return el;
  }

  private highlightCursor(): void {
    const children = this.listEl.querySelectorAll<HTMLElement>("[data-vi]");
    for (const ch of children) {
      ch.style.background =
        ch.dataset.vi === String(this.cursor) ? "var(--accent, oklch(0.25 0 0))" : "transparent";
    }
  }

  // ── Actions ────────────────────────────────────────────────────────────

  private navigateTo(targetId: string): void {
    const node = this.nodes.find((n) => n.id === targetId);
    if (node?.type === "branch_summary") {
      // Branch summary: navigate to the branch point and show summary
      this.postMsg({ kind: "tree_show_summary", summaryId: targetId, sessionId: this.sessionId });
      this.close();
      return;
    }
    if (this.isOnCurrentBranch(targetId)) {
      // Same branch — just scroll, no branch change
      this.close();
      this.scrollToNode(targetId);
    } else if (node?.type === "message" && node.role === "user") {
      // User message on another branch — pass its own id, as the pi CLI does: the session
      // lands on its parent and the text goes back into an empty input. Scroll to the parent,
      // the new leaf; the clicked message is no longer on the active path.
      this.postNavigate(targetId, node.parentId ?? undefined);
      this.close();
    } else {
      // Different branch — navigate to the leaf (end) of that branch, then scroll to clicked node
      const leafOfBranch = this.findBranchLeaf(targetId);
      this.postNavigate(leafOfBranch, targetId);
      this.close();
    }
  }

  /** Post a plain move the host waits for: a fresh operationId per start, kept in the bounded
   *  plain slot the result is matched against (a plain answer never ends a summary). */
  private postNavigate(targetId: string, scrollToId: string | undefined): void {
    const op = { id: this.operationSeq++ };
    const message: Record<string, unknown> = {
      kind: "tree_navigate",
      targetId,
      scrollToId,
      sessionId: this.sessionId,
    };
    if (this.isTagged) {
      this.plainOp = { id: op.id, instance: this.treeInstanceId };
      if (this.treeInstanceId !== undefined) message.treeInstanceId = this.treeInstanceId;
      message.operationId = op.id;
    }
    this.postMsg(message);
  }

  /** Walk down from a node to find the deepest message descendant (branch leaf). */
  private findBranchLeaf(nodeId: string): string {
    const nodeMap = new Map(this.nodes.map((n) => [n.id, n]));
    const childMap = new Map<string, string[]>();
    for (const n of this.nodes) {
      if (n.parentId) {
        const list = childMap.get(n.parentId) ?? [];
        list.push(n.id);
        childMap.set(n.parentId, list);
      }
    }
    let cur = nodeId;
    let lastMessage = nodeId;
    while (true) {
      const children = childMap.get(cur);
      if (!children || children.length === 0) break;
      // Prefer message children; fall back to first child
      const msgChild = children.find((id) => nodeMap.get(id)?.type === "message");
      cur = msgChild ?? children[0]!;
      if (nodeMap.get(cur)?.type === "message") lastMessage = cur;
    }
    return lastMessage;
  }

  private isOnCurrentBranch(targetId: string): boolean {
    if (!this.leafId) return false;
    // Build set of IDs on the path from leaf to root
    const nodeMap = new Map(this.nodes.map((n) => [n.id, n]));
    const branchIds = new Set<string>();
    let cur: string | null = this.leafId;
    while (cur) {
      branchIds.add(cur);
      const node = nodeMap.get(cur);
      cur = node?.parentId ?? null;
    }
    return branchIds.has(targetId);
  }

  private scrollToNode(targetId: string): void {
    // Count user/assistant messages on the current branch up to targetId
    const nodeMap = new Map(this.nodes.map((n) => [n.id, n]));
    // Build current branch path (root to leaf)
    const branchPath: string[] = [];
    let cur: string | null = this.leafId;
    while (cur) {
      branchPath.unshift(cur);
      const node = nodeMap.get(cur);
      cur = node?.parentId ?? null;
    }
    // Count user/assistant messages before targetId on the branch
    let msgIdx = -1;
    let count = 0;
    for (const id of branchPath) {
      const node = nodeMap.get(id);
      if (node && node.type === "message" && (node.role === "user" || node.role === "assistant")) {
        if (id === targetId) {
          msgIdx = count;
          break;
        }
        count++;
      }
    }
    if (msgIdx < 0) return;
    const msgEls = document.querySelectorAll("user-message, assistant-message");
    if (msgIdx < msgEls.length) {
      const el = msgEls[msgIdx] as HTMLElement;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.style.outline = "2px solid oklch(0.65 0.15 145)";
      setTimeout(() => {
        el.style.outline = "";
      }, 2000);
    }
  }

  private navigateWithSummary(targetId: string): void {
    if (this.isTagged && this.pending) return; // one wait per tagged tree: no duplicate start
    const op = this.mintOperation("navigate", targetId);
    this.statusEl.textContent = "Generating summary...";
    this.statusEl.style.display = "block";
    const message: Record<string, unknown> = {
      kind: "tree_navigate_with_summary",
      targetId,
      sessionId: this.sessionId,
    };
    if (this.isTagged) {
      if (this.treeInstanceId !== undefined) message.treeInstanceId = this.treeInstanceId;
      message.operationId = op.id;
    }
    this.postMsg(message);
  }

  private toggleFold(nodeId: string): void {
    if (this.foldedIds.has(nodeId)) this.foldedIds.delete(nodeId);
    else this.foldedIds.add(nodeId);
    this.rebuild();
  }

  private startLabelEdit(): void {
    const visible = this.rows.filter((r) => r.visible);
    const row = visible[this.cursor];
    if (!row) return;
    this.editingRowIdx = this.cursor;

    const rowEl = this.listEl.querySelector(`[data-vi="${this.cursor}"]`) as HTMLElement | null;
    if (!rowEl) return;

    const inp = document.createElement("input");
    inp.type = "text";
    inp.value = row.node.label ?? "";
    inp.placeholder = "Label...";
    inp.style.cssText =
      "background:var(--card, oklch(0.12 0 0));color:var(--foreground, oklch(0.9 0 0));border:1px solid oklch(0.5 0.1 250);border-radius:3px;font-size:11px;padding:2px 6px;outline:none;margin-left:8px;width:120px;";

    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const val = inp.value.trim() || undefined;
        this.postMsg({
          kind: "tree_label_edit",
          entryId: row.node.id,
          label: val,
          sessionId: this.sessionId,
        });
        this.editingRowIdx = -1;
        inp.remove();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.editingRowIdx = -1;
        inp.remove();
      }
    });

    rowEl.appendChild(inp);
    requestAnimationFrame(() => inp.focus());
  }

  // ── Keyboard ───────────────────────────────────────────────────────────

  handleKey(e: KeyboardEvent): void {
    if (!this._isOpen) return;
    // If editing label, let input handle keys
    if (this.editingRowIdx >= 0) return;
    // If search is focused, let onSearchKey handle
    if (document.activeElement === this.searchEl) return;

    const visible = this.rows.filter((r) => r.visible);

    switch (e.key) {
      case "ArrowUp":
        e.preventDefault();
        e.stopImmediatePropagation();
        if (this.cursor > 0) {
          this.cursor--;
          this.highlightCursor();
          this.scrollToCursor();
        }
        break;
      case "ArrowDown":
        e.preventDefault();
        e.stopImmediatePropagation();
        if (this.cursor < visible.length - 1) {
          this.cursor++;
          this.highlightCursor();
          this.scrollToCursor();
        }
        break;
      case "ArrowLeft":
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.altKey) {
          // Phase 4: fold
          const row = visible[this.cursor];
          if (row?.isBranchPoint) this.toggleFold(row.node.id);
        }
        break;
      case "ArrowRight":
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.altKey) {
          // Phase 4: unfold
          const row = visible[this.cursor];
          if (row && this.foldedIds.has(row.node.id)) this.toggleFold(row.node.id);
        }
        break;
      case "Enter":
        e.preventDefault();
        e.stopImmediatePropagation();
        {
          const row = visible[this.cursor];
          if (row) {
            if (e.shiftKey) {
              // Phase 7: navigate with summary
              this.navigateWithSummary(row.node.id);
            } else {
              this.navigateTo(row.node.id);
            }
          }
        }
        break;
      case "Escape":
        e.preventDefault();
        e.stopImmediatePropagation();
        this.abortPending();
        this.close();
        break;
      case "L":
        if (e.shiftKey && !e.ctrlKey && !e.altKey) {
          // Phase 6: label edit
          e.preventDefault();
          e.stopImmediatePropagation();
          this.startLabelEdit();
        }
        break;
      case "/":
        // Focus search
        e.preventDefault();
        e.stopImmediatePropagation();
        this.searchEl.focus();
        break;
    }
  }

  private onSearchKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (this.searchQuery) {
        this.searchQuery = "";
        this.searchEl.value = "";
        this.rebuild();
      }
      this.listEl.focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      this.listEl.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      this.listEl.focus();
    }
  }

  private scrollToCursor(): void {
    const el = this.listEl.querySelector(`[data-vi="${this.cursor}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: "nearest" });
  }
}
