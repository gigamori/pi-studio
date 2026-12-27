import * as crypto from "node:crypto";
import { platform } from "./core/platform.ts";
import { Theme } from "@earendil-works/pi-coding-agent";
import type {
  ExtensionUIContext,
  ExtensionUIDialogOptions,
  ExtensionWidgetOptions,
  ReadonlyFooterDataProvider,
} from "@earendil-works/pi-coding-agent";
import {
  isFocusable,
  KeybindingsManager as TuiKeybindingsManager,
  TUI_KEYBINDINGS,
  type Component as TuiComponent,
  type EditorTheme,
  type KeybindingsConfig,
} from "@earendil-works/pi-tui";
import { clickOverlayLine } from "./overlay-click.ts";
import { drawsTextCursor, missingColumns } from "./overlay-cut-lines.ts";
import { adaptToCurrentTheme, onUiThemeChange, uiTheme } from "./tui-theme.ts";
import { stripAnsiControl } from "./webview/ansi-strip.ts";
import type { KeyModifiers, ListEntry, ViewBoundMsg, WidgetPlacement } from "./webview/protocol.ts";
import {
  BLOCKED_KINDS_BY_URGENCY,
  type BlockedKind,
  type BlockedKindCounts,
  toBlockedKind,
} from "./webview/session-status.ts";

export { createStubTheme } from "./tui-theme.ts";

// ── Bridge interface ─────────────────────────────────────────────────────────

interface Bridge {
  /** When supplied, extension-owned questions are refused before creating UI. */
  refuseDialog?: (
    kind: "confirm" | "select" | "input" | "editor" | "custom",
    title: string,
  ) => void;
  // `signal` lets the host close the dialog it minted for THIS call. Without it
  // a caller can only broadcast a dismissal, which closes whatever dialog is
  // open — including one another flow just opened.
  // `blockedKind` is what the session waits for in the dialog (pi's `blockedKind`); the host marks
  // the session's status dot with it. Absent means `question`.
  confirmViaWebView: (
    message: string,
    buttons: string[],
    signal?: AbortSignal,
    blockedKind?: BlockedKind,
  ) => Promise<string | null>;
  inputViaWebView: (
    message: string,
    placeholder?: string,
    allowEmpty?: boolean,
    secret?: boolean,
    signal?: AbortSignal,
    blockedKind?: BlockedKind,
    /** A URL the dialog offers to open or copy (`withDialogLink`). */
    link?: { url: string },
  ) => Promise<string | null>;
  editorViaWebView: (message: string, value: string) => Promise<string | null>;
  selectViaWebView: (
    pickerId: string,
    title: string,
    items: ListEntry[],
    signal?: AbortSignal,
    blockedKind?: BlockedKind,
  ) => Promise<string | null>;
  // Session-bound channel: the destination is supplied by the binder
  // (buildSessionUiContext), not by the caller. Stays 1-argument (P1 §1.3 R1).
  postEvent: (msg: ViewBoundMsg) => void;
  setWebViewTitle: (title: string) => void;
  // Whether any surface can show this session's overlay right now. Absent means
  // "yes" (hosts that always have a place to render).
  hasOverlaySurface?: () => boolean;
  // Ids of the overlays currently pinned to `surfaceId` (the surface their
  // `ext_custom_open` went to). A pure lookup: it must not release a pin, because
  // resolving an overlay posts `ext_custom_close`, which has to follow the pin.
  // Absent means "none". Used by `dismissOverlaysOn`.
  overlaysPinnedTo?: (surfaceId: string) => string[];
  // A surface that has just come to show this session asks whether to draw the overlay `overlayId`
  // there: the host pins it to that surface and answers true, or leaves it where it is visible and
  // answers false. Absent means no overlay is drawn again. Used by `reshowOverlaysOn`.
  claimOverlay?: (overlayId: string, surfaceId: string) => boolean;
  // Release the pin of every overlay pinned to `surfaceId` (the overlay stays open, held with no
  // surface); returns their ids. Absent means none. Used by `releaseOverlaysOn`.
  releaseOverlaysOn?: (surfaceId: string) => string[];
  // Whether the open overlay `overlayId` is held: not visible on any surface, because it has no
  // pin or its surface shows another session. Absent means no. Used by `heldOverlayCount` and
  // `dismissHeldOverlays`.
  isOverlayHeld?: (overlayId: string) => boolean;
  // Called after the set of open overlays or their pins changed (an overlay was drawn, closed,
  // drawn again on a surface, or released), so the host can look at the session again.
  overlaysChanged?: () => void;
  // How many open overlays `custom()` was given `blocked` for (the extension waits for an answer in
  // them), per `blocked.kind`. Called each time a number changes, and with every kind at 0 when the
  // context is disposed. Each call gets its own object. Absent means the host does not show it.
  setBlockedOverlays?: (counts: BlockedKindCounts) => void;
}

// ── Stubs for TUI dependencies ───────────────────────────────────────────────

interface ComponentLike {
  render(width: number): readonly string[];
  handleInput?(data: string): void;
  invalidate(): void;
  dispose?(): void;
  /** Optional clickable actions a GUI host renders as buttons (host-neutral; ignored by TUI). */
  actions?: { label: string; key: string }[];
  /**
   * Optional raw markdown a GUI host renders natively (chat-like) INSTEAD of the
   * ANSI `render()` lines — showing only the message (no box/border/legend).
   * Host-neutral; ignored by the terminal TUI. May be a getter for live updates.
   */
  readonly markdown?: string;
}

interface EditorComponentLike extends ComponentLike {
  getText(): string;
  setText(text: string): void;
  onSubmit?: (text: string) => void;
  onChange?: (text: string) => void;
}

function markFocus(component: unknown, focused: boolean): void {
  if (typeof component !== "object" || component === null) return;
  const target = component as TuiComponent;
  if (isFocusable(target)) target.focused = focused;
}

// The WebView reports no height, so the stub terminal reports a fixed one. pi-tui's Editor sizes its
// visible window as max(5, floor(rows * 0.3)), which is 7 lines for 24 rows. Without a finite value
// the Editor renders no body.
const STUB_TERMINAL_ROWS = 24;

class StubTUI {
  children: ComponentLike[] = [];
  private _onRenderRequest?: () => void;
  private _getColumns: () => number;
  private _focusedComponent: unknown = null;

  constructor(getColumns: () => number, onRenderRequest?: () => void) {
    this._getColumns = getColumns;
    this._onRenderRequest = onRenderRequest;
  }

  addChild(c: ComponentLike): void {
    this.children.push(c);
  }
  removeChild(c: ComponentLike): void {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
  }
  clear(): void {
    this.children = [];
  }
  render(_width: number): string[] {
    return [];
  }
  invalidate(): void {
    this._onRenderRequest?.();
  }

  get terminal(): unknown {
    // Overlays copy to the clipboard by writing an OSC 52 set-clipboard escape to
    // tui.terminal (e.g. /btw's `c` key). The WebView host is not a real terminal
    // and does not interpret OSC 52, so we parse it here and route the decoded text
    // to the clipboard through the platform (the card of the page that drove the overlay, or the
    // VS Code clipboard). Other raw terminal writes have no meaning here.
    // Components size themselves from rows and columns; columns follows the viewport width the
    // WebView reports, read at access time so a resize is seen.
    const getColumns = this._getColumns;
    return {
      rows: STUB_TERMINAL_ROWS,
      get columns(): number {
        return getColumns();
      },
      write: (data: string): void => {
        // oxlint-disable-next-line no-control-regex -- OSC 52 is defined by its control bytes
        const m = /\x1b\]52;[a-z]*;([A-Za-z0-9+/=]+)(?:\x07|\x1b\\)/.exec(data);
        const b64 = m?.[1];
        if (!b64) return;
        try {
          const text = Buffer.from(b64, "base64").toString("utf8");
          void platform().env.clipboardWrite(text);
        } catch {
          /* ignore malformed OSC 52 payloads */
        }
      },
    };
  }
  get fullRedraws(): number {
    return 0;
  }
  setFocus(component: unknown): void {
    markFocus(this._focusedComponent, false);
    this._focusedComponent = component ?? null;
    markFocus(this._focusedComponent, true);
  }
  showOverlay(_component: unknown, _options?: unknown): StubOverlayHandle {
    return new StubOverlayHandle();
  }
  hideOverlay(): void {}
  hasOverlay(): boolean {
    return false;
  }
  start(): void {}
  stop(): void {}
  requestRender(_force?: boolean): void {
    this._onRenderRequest?.();
  }
  addInputListener(_listener: unknown): () => void {
    return () => {};
  }
  removeInputListener(_listener: unknown): void {}
  getShowHardwareCursor(): boolean {
    return false;
  }
  setShowHardwareCursor(_enabled: boolean): void {}
  getClearOnShrink(): boolean {
    return false;
  }
  setClearOnShrink(_enabled: boolean): void {}
}

class StubOverlayHandle {
  private _hidden = false;
  private _focused = false;
  hide(): void {}
  setHidden(hidden: boolean): void {
    this._hidden = hidden;
  }
  isHidden(): boolean {
    return this._hidden;
  }
  focus(): void {
    this._focused = true;
  }
  unfocus(): void {
    this._focused = false;
  }
  isFocused(): boolean {
    return this._focused;
  }
}

function createStubEditorTheme(): EditorTheme {
  const id = (s: string) => s;
  return {
    borderColor: id,
    selectList: {
      selectedPrefix: id,
      selectedText: id,
      description: id,
      scrollInfo: id,
      noMatch: id,
    },
  };
}

class StudioKeybindingsManager extends TuiKeybindingsManager {
  constructor(userBindings: KeybindingsConfig = {}) {
    super(TUI_KEYBINDINGS, userBindings);
  }
  reload(): void {}
  getEffectiveConfig(): KeybindingsConfig {
    return this.getResolvedBindings();
  }
}

class StubFooterDataProvider implements ReadonlyFooterDataProvider {
  getGitBranch(): string | null {
    return null;
  }
  getExtensionStatuses(): ReadonlyMap<string, string> {
    return new Map();
  }
  getAvailableProviderCount(): number {
    return 0;
  }
  onBranchChange(_callback: () => void): () => void {
    return () => {};
  }
}

// ── Key conversion ───────────────────────────────────────────────────────────

/**
 * Terminal encodings of the keys `KeyboardEvent.key` names by word. `plain` is the sequence
 * for the key alone. With a modifier the key is sent as `ESC [ <code> ; <modifier> <final>`,
 * the form pi-tui's key parser reads: arrows and Home / End as `1;<modifier>` + A-D / H / F,
 * Delete / PageUp / PageDown as `3` / `5` / `6` + `~`, and Enter / Escape / Backspace / Tab
 * as CSI u. Sending `plain` regardless would make Ctrl+Home arrive as Home.
 */
const SPECIAL_KEY_MAP: Record<string, { plain: string; code: number; final: string }> = {
  Enter: { plain: "\r", code: 13, final: "u" },
  Escape: { plain: "\x1b", code: 27, final: "u" },
  Backspace: { plain: "\x7f", code: 127, final: "u" },
  Tab: { plain: "\t", code: 9, final: "u" },
  ArrowUp: { plain: "\x1b[A", code: 1, final: "A" },
  ArrowDown: { plain: "\x1b[B", code: 1, final: "B" },
  ArrowRight: { plain: "\x1b[C", code: 1, final: "C" },
  ArrowLeft: { plain: "\x1b[D", code: 1, final: "D" },
  Home: { plain: "\x1b[H", code: 1, final: "H" },
  End: { plain: "\x1b[F", code: 1, final: "F" },
  Delete: { plain: "\x1b[3~", code: 3, final: "~" },
  PageUp: { plain: "\x1b[5~", code: 5, final: "~" },
  PageDown: { plain: "\x1b[6~", code: 6, final: "~" },
};

/**
 * Terminal encodings of F1 to F12: the sequence pi-tui's key tables list first for each key.
 * pi-tui reads a function key only when no modifier is held, so one pressed with a modifier is
 * dropped rather than arriving as the bare key.
 */
const FUNCTION_KEY_SEQUENCES: Record<string, string> = {
  F1: "\x1bOP",
  F2: "\x1bOQ",
  F3: "\x1bOR",
  F4: "\x1bOS",
  F5: "\x1b[15~",
  F6: "\x1b[17~",
  F7: "\x1b[18~",
  F8: "\x1b[19~",
  F9: "\x1b[20~",
  F10: "\x1b[21~",
  F11: "\x1b[23~",
  F12: "\x1b[24~",
};

/** xterm modifier parameter: 1, plus Shift 1, Alt 2, Ctrl 4 and Meta (Cmd / Windows key) 8. */
function modifierParameter(modifiers: KeyModifiers): number {
  return (
    1 +
    (modifiers.shift ? 1 : 0) +
    (modifiers.alt ? 2 : 0) +
    (modifiers.ctrl ? 4 : 0) +
    (modifiers.meta ? 8 : 0)
  );
}

function convertKeyToTerminalInput(key: string, modifiers: KeyModifiers): string {
  const functionKey = FUNCTION_KEY_SEQUENCES[key];
  if (functionKey) return modifierParameter(modifiers) === 1 ? functionKey : "";

  const special = SPECIAL_KEY_MAP[key];
  if (special) {
    const modifier = modifierParameter(modifiers);
    if (modifier === 1) return special.plain;
    if (key === "Tab" && modifier === 2) return "\x1b[Z";
    return `\x1b[${special.code};${modifier}${special.final}`;
  }

  if (key.length === 1) {
    if (modifiers.ctrl) {
      // Ctrl + a control-range letter → its C0 control char; Ctrl + any other
      // single char (digit/punctuation) has no terminal encoding, so swallow it
      // instead of falling through and forwarding the raw key (D-r): e.g.
      // Ctrl+'1' must not reach the overlay as a literal "1".
      const code = key.toUpperCase().charCodeAt(0) - 64;
      return code >= 1 && code <= 26 ? String.fromCharCode(code) : "";
    }
    if (modifiers.alt) return "\x1b" + key;
    return key;
  }

  return "";
}

const BRACKETED_PASTE_BEGIN = "\x1b[200~";
const BRACKETED_PASTE_END = "\x1b[201~";

/**
 * Wrap clipboard text as a terminal bracketed paste. Control characters other
 * than TAB / LF / CR are dropped first: an ESC inside the text could otherwise
 * carry its own end marker, ending the paste early so that the rest of the text
 * reaches the component as separate input. Returns null when nothing pasteable
 * is left.
 */
function toBracketedPaste(text: string): string | null {
  // oxlint-disable-next-line no-control-regex -- the control characters are what is removed
  const clean = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
  return clean ? BRACKETED_PASTE_BEGIN + clean + BRACKETED_PASTE_END : null;
}

/**
 * Text an IME committed, as the component takes it from the keyboard: every control character is
 * removed (a line feed or carriage return would submit the field, an ESC would start a sequence),
 * and a string left empty is dropped. pi-tui's `Input` inserts a string without control
 * characters whole, however many characters it has. Returns null when nothing is left.
 */
function toTypedText(text: string): string | null {
  // oxlint-disable-next-line no-control-regex -- the control characters are what is removed
  const clean = text.replace(/[\x00-\x1f\x7f-\x9f]/g, "");
  return clean || null;
}

// ── Dialog link ──────────────────────────────────────────────────────────────

// pi's ExtensionUIDialogOptions has no link. The key is not exported, so no extension sets one:
// only the host's own code does, through withDialogLink.
const DIALOG_LINK = Symbol("pi-studio.dialogLink");

type LinkedDialogOptions = ExtensionUIDialogOptions & { [DIALOG_LINK]?: { url: string } };

/** `opts` for a `ui.input` whose dialog also offers to open or copy `url`. */
export function withDialogLink(
  opts: ExtensionUIDialogOptions | undefined,
  url: string,
): ExtensionUIDialogOptions {
  const linked: LinkedDialogOptions = { ...opts, [DIALOG_LINK]: { url } };
  return linked;
}

// ── Signal / timeout helper ──────────────────────────────────────────────────

/**
 * Text a dialog, a notification, a status row or the window title shows as it is. With a real
 * `ctx.ui.theme` an extension colors such text with ANSI, which these places would show as
 * escape characters, so the sequences are removed.
 */
const plain = stripAnsiControl;

function withSignalAndTimeout<T>(
  invoke: () => Promise<T | null>,
  defaultValue: T,
  cancel: () => void,
  opts?: ExtensionUIDialogOptions,
): Promise<T> {
  if (opts?.signal?.aborted) return Promise.resolve(defaultValue);

  return new Promise<T>((resolve) => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timeoutId) clearTimeout(timeoutId);
      opts?.signal?.removeEventListener("abort", onAbort);
    };

    const finish = (value: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const onAbort = () => {
      cancel();
      finish(defaultValue);
    };

    if (opts?.signal) {
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (opts?.timeout) {
      timeoutId = setTimeout(() => {
        cancel();
        finish(defaultValue);
      }, opts.timeout);
    }

    invoke()
      .then((result) => finish((result ?? defaultValue) as T))
      .catch(() => finish(defaultValue));
  });
}

// ── Active overlay / component state ─────────────────────────────────────────

interface ActiveOverlay {
  component: ComponentLike;
  done: (result: unknown) => void;
}

// ── Extended context with host-side methods ──────────────────────────────────

export interface PiStudioExtensionUIContext extends ExtensionUIContext {
  handleOverlayKey(overlayId: string, key: string, modifiers: KeyModifiers): void;
  handleOverlayPaste(overlayId: string, text: string): void;
  handleOverlayText(overlayId: string, text: string): void;
  /**
   * A click on line `line` of the lines posted with revision `rev`. Chooses the item of a
   * pi-tui `SelectList` drawn on that line; anything else is left alone.
   */
  handleOverlayClick(overlayId: string, line: number, rev: number): void;
  dismissOverlay(overlayId: string): void;
  /**
   * Resolve every overlay pinned to `surfaceId` with `undefined`, as `dismissOverlay` does (the
   * same result as the Close button). The host calls it when that surface went away or
   * re-initialised, since nothing can answer the overlay any more.
   */
  dismissOverlaysOn(surfaceId: string): void;
  /**
   * A surface came to show this session: draw again, with the latest lines and a new revision,
   * each open overlay the host lets that surface claim (`Bridge.claimOverlay`).
   */
  reshowOverlaysOn(surfaceId: string): void;
  /**
   * Release the pin of every overlay pinned to `surfaceId` without resolving it: it stays open and
   * held until a surface claims it. For a surface that went away or re-initialised while it showed
   * another session.
   */
  releaseOverlaysOn(surfaceId: string): void;
  /** Whether this session has an open overlay `overlayId` that is pinned to `surfaceId`. */
  ownsOverlayOn(overlayId: string, surfaceId: string): boolean;
  /** How many open overlays are held (see `Bridge.isOverlayHeld`), counted each time it is read. */
  heldOverlayCount(): number;
  /** Resolve every held overlay with `undefined`, as `dismissOverlay` does (the Close button). */
  dismissHeldOverlays(): void;
  setViewportWidth(columns: number): void;
  dispose(): void;
}

/**
 * Columns an extension overlay never renders below, however narrow the viewport is. pi-tui's
 * `SelectList` draws an item's description only from 47 columns, and the 17-column description
 * of the MCP sign-in item whole from 53 (measured with the shipped pi-tui, default layout). Below
 * that an overlay's menu loses its descriptions. The WebView fits the lines to the card by
 * shrinking the font (`OverlayCustom`), so a narrow Chat still shows all of them.
 */
export const OVERLAY_MIN_COLUMNS = 53;

/** The cap on the columns an overlay is rendered at by default, so its lines fit the modal card. */
const OVERLAY_MAX_COLUMNS = 96;

/**
 * The most columns an overlay is widened to so text the component cut off at its render width
 * (an item's description in a pi-tui `SelectList`) can be read. The WebView shrinks the font to
 * fit the card and scrolls the card sideways when that is not enough.
 */
export const OVERLAY_SCROLL_MAX_COLUMNS = 200;

/** Columns an overlay's lines are rendered at for a viewport `viewportWidth` columns wide. */
export function overlayRenderWidth(viewportWidth: number): number {
  return Math.max(OVERLAY_MIN_COLUMNS, Math.min(viewportWidth - 8, OVERLAY_MAX_COLUMNS));
}

/** How many times an overlay is drawn again, wider, to show what the last draw cut off. */
const OVERLAY_WIDEN_ATTEMPTS = 3;

/**
 * The lines of an overlay at `width` columns, drawn wider only when the component cut text off at
 * `width`, with the width they were drawn at. Lines that fit are exactly what one draw at `width`
 * gives, and the last draw is always the one returned (a component may keep state from its last
 * draw).
 *
 * The component is drawn at `width`, and then at `OVERLAY_SCROLL_MAX_COLUMNS` to see what it cut
 * off. A component that draws a text cursor is left at `width`: drawing it at another width can
 * move the window of its text. So is a component whose `markdown` the WebView shows instead of
 * the lines.
 */
function renderOverlayLines(
  component: ComponentLike,
  width: number,
): { lines: readonly string[]; width: number } {
  const atWidth = () => ({ lines: component.render(width), width });
  const lines = component.render(width);
  if (typeof component.markdown === "string" || drawsTextCursor(lines)) return { lines, width };
  let wide: readonly string[];
  try {
    wide = component.render(OVERLAY_SCROLL_MAX_COLUMNS);
  } catch (error) {
    console.warn("[ext-ui] wide render failed:", error);
    return atWidth();
  }
  let missing = missingColumns(lines, wide);
  if (missing === 0) return atWidth();
  let target = width;
  for (let attempt = 0; attempt < OVERLAY_WIDEN_ATTEMPTS; attempt++) {
    target = Math.min(OVERLAY_SCROLL_MAX_COLUMNS, target + missing);
    const widened = component.render(target);
    missing = missingColumns(widened, wide);
    if (missing === 0 || target >= OVERLAY_SCROLL_MAX_COLUMNS)
      return { lines: widened, width: target };
  }
  return atWidth();
}

// ── Factory ──────────────────────────────────────────────────────────────────

/**
 * The kind of pi's `blocked` (`{ kind, message }`) in the options of `custom()`, or undefined when
 * the options carry none. A `blocked` whose `kind` is not one of the three is `question`, the
 * default of pi's select and input.
 */
function blockedKindOfCustom(options: unknown): BlockedKind | undefined {
  const blocked = (options as { blocked?: unknown } | null | undefined)?.blocked;
  if (typeof blocked !== "object" || blocked === null) return undefined;
  return toBlockedKind((blocked as { kind?: unknown }).kind) ?? "question";
}

export function createExtensionUIContext(bridge: Bridge): PiStudioExtensionUIContext {
  // Category C state
  const activeOverlays = new Map<string, ActiveOverlay>();
  const widgetComponents = new Map<string, ComponentLike>();
  const widgetPlacements = new Map<string, WidgetPlacement>();
  const widgetExtra = (key: string): Record<string, unknown> => {
    const placement = widgetPlacements.get(key);
    return placement === undefined ? { key } : { key, placement };
  };
  let footerComponent: ComponentLike | undefined;
  let headerComponent: ComponentLike | undefined;
  let editorComponent: EditorComponentLike | undefined;
  let viewportWidth = 80;
  const getViewportWidth = (): number => viewportWidth;

  // Custom overlay queue: only one overlay active at a time
  const overlayQueue: Array<{
    overlayId: string;
    factory: Function;
    blocked: BlockedKind | undefined;
    resolve: (result: unknown) => void;
  }> = [];
  let overlayActive = false;
  // Open overlays that were given `blocked`, per kind, counted from the moment they are drawn until
  // `done`.
  const blockedOverlays: Record<BlockedKind, number> = { permission: 0, question: 0, auth: 0 };
  let disposed = false;
  const reportBlockedOverlays = (): void => bridge.setBlockedOverlays?.({ ...blockedOverlays });
  /**
   * What each open overlay posted last: the lines as drawn (before the theme recoloring), the width
   * they were drawn at, and the revision sent with them. A click names the revision it saw, so a
   * click on lines the overlay has since replaced is dropped.
   */
  const overlayPosts = new Map<string, { rev: number; lines: readonly string[]; width: number }>();
  let overlayRev = 0;

  function renderAndPost(
    component: ComponentLike,
    kind: string,
    extra: Record<string, unknown> = {},
  ): void {
    // Custom overlays render inside a centered modal card, not the full panel.
    // Rendering at the full viewport width makes borders/answers wider than the
    // card → horizontal scroll. Cap overlay renders to a readable column count so
    // the content (incl. box borders) fits the card without horizontal scroll.
    const isOverlay = kind === "ext_custom_open" || kind === "ext_custom_update";
    let rendered: readonly string[];
    let revision: Record<string, unknown> = {};
    if (isOverlay) {
      const drawn = renderOverlayLines(component, overlayRenderWidth(viewportWidth));
      rendered = drawn.lines;
      const rev = ++overlayRev;
      revision = { rev };
      const overlayId = extra.overlayId;
      if (typeof overlayId === "string") overlayPosts.set(overlayId, { rev, ...drawn });
    } else {
      rendered = component.render(viewportWidth);
    }
    // Colors a component put into text when it built it stay in the theme of that moment; bring
    // them into the current theme. The width was decided above on the lines as drawn.
    const lines = rendered.map(adaptToCurrentTheme);
    // Forward optional overlay action buttons (e.g. /btw's Copy/Fork) and native
    // markdown. Read markdown here so getter-based live updates flow through. Only
    // ext_custom_open / ext_custom_update carry them; harmless on other kinds.
    const actions = Array.isArray(component.actions) ? component.actions : undefined;
    const markdown = typeof component.markdown === "string" ? component.markdown : undefined;
    bridge.postEvent({
      kind,
      lines,
      ...(actions ? { actions } : {}),
      ...(markdown !== undefined ? { markdown } : {}),
      ...revision,
      ...extra,
    } as ViewBoundMsg);
  }

  /** Render every active component again, after the width or the theme changed. */
  function rerenderAll(): void {
    for (const [overlayId, entry] of activeOverlays) {
      renderAndPost(entry.component, "ext_custom_update", { overlayId });
    }
    if (footerComponent) renderAndPost(footerComponent, "ext_footer");
    if (headerComponent) renderAndPost(headerComponent, "ext_header");
    if (editorComponent) renderAndPost(editorComponent, "ext_editor_component");
    for (const [key, c] of widgetComponents) {
      renderAndPost(c, "ext_widget", widgetExtra(key));
    }
  }
  /**
   * Make every active component drop what it cached, as pi's interactive mode does when the theme
   * changes (`ui.invalidate()`). A component that cached text it colored when it drew (a `Text`
   * with a background function, a `Markdown`) would otherwise draw its old colors again. Text a
   * component colored when it built it is not rebuilt by this.
   */
  function invalidateAll(): void {
    const components: Array<ComponentLike | undefined> = [
      ...[...activeOverlays.values()].map((entry) => entry.component),
      footerComponent,
      headerComponent,
      editorComponent,
      ...widgetComponents.values(),
    ];
    for (const component of components) {
      if (typeof component?.invalidate !== "function") continue;
      try {
        component.invalidate();
      } catch (error) {
        console.warn("[ext-ui] invalidate failed:", error);
      }
    }
  }
  const unsubscribeTheme = onUiThemeChange(() => {
    invalidateAll();
    rerenderAll();
  });

  // A custom() promise resolves when: the component calls `done`; no surface shows the session
  // when its turn comes, or the surface goes away while the factory runs (both below); the host
  // calls `dismissOverlay` / `dismissOverlaysOn` (the overlay's pinned surface detached or
  // re-initialised); or the context is disposed. The last two go through `done` as well.
  function processOverlayQueue(): void {
    if (overlayActive || overlayQueue.length === 0) return;
    if (bridge.hasOverlaySurface?.() === false) {
      // No surface shows this session, so the overlay could never be seen or
      // answered. Resolve undefined WITHOUT calling the factory (it may start
      // work, e.g. an LLM request) and move on, rather than stalling the queue.
      const { resolve } = overlayQueue.shift()!;
      console.warn("[ext-ui] custom: no surface shows this session; resolved undefined");
      resolve(undefined);
      processOverlayQueue();
      return;
    }
    overlayActive = true;
    const { overlayId, factory, blocked, resolve } = overlayQueue.shift()!;
    let counted: BlockedKind | undefined;

    const stubTui = new StubTUI(getViewportWidth, () => {
      const entry = activeOverlays.get(overlayId);
      if (entry) {
        renderAndPost(entry.component, "ext_custom_update", { overlayId });
      }
    });

    let settled = false;
    const done = (result: unknown) => {
      if (settled) return;
      settled = true;
      if (counted) {
        blockedOverlays[counted] -= 1;
        counted = undefined;
        reportBlockedOverlays();
      }
      const entry = activeOverlays.get(overlayId);
      stubTui.setFocus(null);
      entry?.component.dispose?.();
      activeOverlays.delete(overlayId);
      overlayPosts.delete(overlayId);
      bridge.postEvent({ kind: "ext_custom_close", overlayId } as ViewBoundMsg);
      bridge.overlaysChanged?.();
      overlayActive = false;
      // Defer resolve to avoid blocking the key event handler call stack
      queueMicrotask(() => {
        resolve(result);
        processOverlayQueue();
      });
    };

    const init = async () => {
      try {
        console.log("[ext-ui] custom: calling factory, overlayId=", overlayId);
        const c = (factory as Function)(stubTui, uiTheme, new StudioKeybindingsManager(), done);
        const component: ComponentLike = c instanceof Promise ? await c : c;
        console.log("[ext-ui] custom: component created, rendering...");
        activeOverlays.set(overlayId, { component, done });
        if (bridge.hasOverlaySurface?.() === false) {
          // The surface went away while the factory ran. `done` disposes the
          // component and settles, so a later `done` from the extension is inert.
          done(undefined);
          return;
        }
        stubTui.setFocus(component);
        renderAndPost(component, "ext_custom_open", { overlayId });
        if (blocked && !settled && !disposed) {
          counted = blocked;
          blockedOverlays[blocked] += 1;
          reportBlockedOverlays();
        }
        bridge.overlaysChanged?.();
        console.log("[ext-ui] custom: ext_custom_open posted");
      } catch (err) {
        console.error("[ext-ui] custom overlay factory error:", err);
        overlayActive = false;
        resolve(undefined);
        processOverlayQueue();
      }
    };
    void init();
  }

  function deliverOverlayInput(overlayId: string, data: string): void {
    const entry = activeOverlays.get(overlayId);
    if (!entry?.component.handleInput) return;
    entry.component.handleInput(data);
    // handleInput may have called done() which removes the overlay — guard re-render
    if (activeOverlays.has(overlayId)) {
      renderAndPost(entry.component, "ext_custom_update", { overlayId });
    }
  }

  return {
    // ── Category A: dialog methods ─────────────────────────────────────────

    select: async (title, options, opts) => {
      if (bridge.refuseDialog) {
        bridge.refuseDialog("select", plain(title));
        return undefined;
      }
      const items: ListEntry[] = options.map((label) => ({ id: label, label: plain(label) }));
      // Abort/timeout closes THIS dialog via the host (which knows its id),
      // instead of broadcasting a dismissal that would close any dialog open.
      const dismiss = new AbortController();
      return withSignalAndTimeout<string | undefined>(
        () =>
          bridge.selectViaWebView(
            `ext-select-${crypto.randomUUID()}`,
            plain(title),
            items,
            dismiss.signal,
            toBlockedKind(opts?.blockedKind) ?? "question",
          ),
        undefined,
        () => dismiss.abort(),
        opts,
      );
    },

    confirm: async (title, message, opts) => {
      if (bridge.refuseDialog) {
        bridge.refuseDialog("confirm", plain(title));
        return false;
      }
      const composedRaw = message ? `${title}\n\n${message}` : title;
      const dismiss = new AbortController();
      const choice = await withSignalAndTimeout<string | undefined>(
        () =>
          bridge.confirmViaWebView(
            plain(composedRaw),
            ["Yes", "No"],
            dismiss.signal,
            toBlockedKind(opts?.blockedKind) ?? "permission",
          ),
        undefined,
        () => dismiss.abort(),
        opts,
      );
      return choice === "Yes";
    },

    input: async (title, placeholder, opts) => {
      if (bridge.refuseDialog) {
        bridge.refuseDialog("input", plain(title));
        return undefined;
      }
      const dismiss = new AbortController();
      return withSignalAndTimeout<string | undefined>(
        () =>
          bridge.inputViaWebView(
            plain(title),
            placeholder === undefined ? undefined : plain(placeholder),
            undefined,
            undefined,
            dismiss.signal,
            toBlockedKind(opts?.blockedKind) ?? "question",
            (opts as LinkedDialogOptions | undefined)?.[DIALOG_LINK],
          ),
        undefined,
        () => dismiss.abort(),
        opts,
      );
    },

    notify(message: string, type?: "info" | "warning" | "error"): void {
      const text = plain(message);
      platform().ui.notify(type === "warning" || type === "error" ? type : "info", text);
    },

    onTerminalInput(): () => void {
      return () => {};
    },

    // ── Category B: state methods (unchanged) ──────────────────────────────

    setStatus(key: string, text: string | undefined): void {
      bridge.postEvent({
        kind: "ext_status",
        key,
        text: text === undefined ? undefined : plain(text),
      } as ViewBoundMsg);
    },

    setWorkingMessage(message?: string): void {
      bridge.postEvent({
        kind: "ext_working_message",
        message: message === undefined ? undefined : plain(message),
      } as ViewBoundMsg);
    },

    // D3 (upstream 0.80.6 ExtensionUIContext additions). setWorkingVisible /
    // setWorkingIndicator connect to the existing ext_working_message display;
    // addAutocompleteProvider / getEditorComponent are no-op stubs (TUI-only
    // concepts with no WebView surface). See docs/extension-compat.md.
    setWorkingVisible(visible) {
      bridge.postEvent({
        kind: "ext_working_message",
        message: visible ? "" : undefined,
      } as ViewBoundMsg);
    },

    setWorkingIndicator(options) {
      const hidden = options?.frames?.length === 0;
      bridge.postEvent({
        kind: "ext_working_message",
        message: hidden ? undefined : "",
      } as ViewBoundMsg);
    },

    addAutocompleteProvider() {
      // no-op stub: the WebView editor has no TUI autocomplete-provider surface.
    },

    getEditorComponent() {
      // no-op stub: no TUI editor component in the WebView host.
      return undefined;
    },

    setHiddenThinkingLabel(_label?: string): void {
      // no-op stub: the WebView host has no hidden-thinking label surface (parity with the getEditorComponent stub).
    },

    setTitle(title: string): void {
      bridge.setWebViewTitle(plain(title));
    },

    // ── Category B/C: setWidget (string[] + factory overload) ──────────────

    setWidget(key: string, content: unknown, options?: ExtensionWidgetOptions): void {
      if (content === undefined) {
        widgetComponents.get(key)?.dispose?.();
        widgetComponents.delete(key);
        widgetPlacements.delete(key);
        bridge.postEvent({ kind: "ext_widget", key, lines: undefined } as ViewBoundMsg);
        return;
      }
      const placement = options?.placement;
      if (placement === "aboveEditor" || placement === "belowEditor") {
        widgetPlacements.set(key, placement);
      } else {
        widgetPlacements.delete(key);
      }
      if (typeof content === "function") {
        widgetComponents.get(key)?.dispose?.();
        const stubTui = new StubTUI(getViewportWidth, () => {
          const c = widgetComponents.get(key);
          if (c) renderAndPost(c, "ext_widget", widgetExtra(key));
        });
        const component: ComponentLike = (content as Function)(stubTui, uiTheme);
        widgetComponents.set(key, component);
        renderAndPost(component, "ext_widget", widgetExtra(key));
        return;
      }
      if (Array.isArray(content) && content.every((c) => typeof c === "string")) {
        bridge.postEvent({
          kind: "ext_widget",
          lines: content as string[],
          ...widgetExtra(key),
        } as ViewBoundMsg);
      }
    },

    // ── Category C: Component-based methods ────────────────────────────────

    setFooter(factory: unknown): void {
      footerComponent?.dispose?.();
      footerComponent = undefined;

      if (!factory || typeof factory !== "function") {
        bridge.postEvent({ kind: "ext_footer", lines: null } as ViewBoundMsg);
        return;
      }

      const stubTui = new StubTUI(getViewportWidth, () => {
        if (footerComponent) renderAndPost(footerComponent, "ext_footer");
      });
      const component: ComponentLike = (factory as Function)(
        stubTui,
        uiTheme,
        new StubFooterDataProvider(),
      );
      footerComponent = component;
      renderAndPost(component, "ext_footer");
    },

    setHeader(factory: unknown): void {
      headerComponent?.dispose?.();
      headerComponent = undefined;

      if (!factory || typeof factory !== "function") {
        bridge.postEvent({ kind: "ext_header", lines: null } as ViewBoundMsg);
        return;
      }

      const stubTui = new StubTUI(getViewportWidth, () => {
        if (headerComponent) renderAndPost(headerComponent, "ext_header");
      });
      const component: ComponentLike = (factory as Function)(stubTui, uiTheme);
      headerComponent = component;
      renderAndPost(component, "ext_header");
    },

    async custom<T>(factory: unknown, options?: unknown): Promise<T> {
      if (!factory || typeof factory !== "function") return undefined as T;

      const blocked = blockedKindOfCustom(options);
      if (blocked && bridge.refuseDialog) {
        const message = (options as { blocked?: { message?: unknown } }).blocked?.message;
        bridge.refuseDialog("custom", typeof message === "string" ? plain(message) : blocked);
        return undefined as T;
      }
      const overlayId = crypto.randomUUID();
      return new Promise<T>((resolve) => {
        overlayQueue.push({
          overlayId,
          factory: factory as Function,
          blocked,
          resolve: resolve as (result: unknown) => void,
        });
        processOverlayQueue();
      });
    },

    setEditorComponent(factory: unknown): void {
      editorComponent?.dispose?.();
      editorComponent = undefined;

      if (!factory || typeof factory !== "function") {
        bridge.postEvent({ kind: "ext_editor_component", lines: null } as ViewBoundMsg);
        return;
      }

      const stubTui = new StubTUI(getViewportWidth, () => {
        if (editorComponent) renderAndPost(editorComponent, "ext_editor_component");
      });
      const component = (factory as Function)(
        stubTui,
        createStubEditorTheme(),
        new StudioKeybindingsManager(),
      ) as EditorComponentLike;
      editorComponent = component;
      renderAndPost(component, "ext_editor_component");
    },

    // ── Other methods (unchanged) ──────────────────────────────────────────

    pasteToEditor(text: string): void {
      bridge.postEvent({ kind: "inject_text", text } as ViewBoundMsg);
    },

    setEditorText(text: string): void {
      bridge.postEvent({ kind: "inject_text", text } as ViewBoundMsg);
    },

    getEditorText(): string {
      return "";
    },

    async editor(title: string, prefill?: string): Promise<string | undefined> {
      if (bridge.refuseDialog) {
        bridge.refuseDialog("editor", plain(title));
        return undefined;
      }
      // Pre-fill `prefill` as the editable VALUE (via the multi-line editor
      // overlay), not as a placeholder, so the content is submittable and
      // carried back. See Bridge.editorViaWebView / OverlayInput multiline mode.
      const result = await bridge.editorViaWebView(plain(title), prefill ?? "");
      return result ?? undefined;
    },

    get theme(): Theme {
      return uiTheme;
    },

    getAllThemes() {
      return [];
    },

    getTheme(_name: string) {
      return undefined;
    },

    setTheme(_theme: string | Theme) {
      return { success: false, error: "Theme switching not supported in pi-studio" };
    },

    getToolsExpanded(): boolean {
      return false;
    },

    setToolsExpanded(_expanded: boolean): void {},

    // ── Host-side methods (PiStudioExtensionUIContext) ──────────────────────

    handleOverlayKey(overlayId: string, key: string, modifiers: KeyModifiers): void {
      const termKey = convertKeyToTerminalInput(key, modifiers);
      if (termKey) deliverOverlayInput(overlayId, termKey);
    },

    handleOverlayPaste(overlayId: string, text: string): void {
      const paste = toBracketedPaste(text);
      if (paste) deliverOverlayInput(overlayId, paste);
    },

    handleOverlayText(overlayId: string, text: string): void {
      const typed = toTypedText(text);
      if (typed) deliverOverlayInput(overlayId, typed);
    },

    handleOverlayClick(overlayId: string, line: number, rev: number): void {
      const entry = activeOverlays.get(overlayId);
      const posted = overlayPosts.get(overlayId);
      if (!entry || !posted || posted.rev !== rev) return;
      if (!Number.isInteger(line) || line < 0 || line >= posted.lines.length) return;
      if (!clickOverlayLine(entry.component, posted.lines, posted.width, line)) return;
      // The list moved its cursor, and may have chosen an item that closed the overlay.
      if (activeOverlays.has(overlayId)) {
        renderAndPost(entry.component, "ext_custom_update", { overlayId });
      }
    },

    dismissOverlay(overlayId: string): void {
      const entry = activeOverlays.get(overlayId);
      if (entry) entry.done(undefined);
    },

    dismissOverlaysOn(surfaceId: string): void {
      // `done` removes the overlay from `activeOverlays` and posts `ext_custom_close`, so the
      // ids come from the bridge as an array and each one is looked up again.
      for (const overlayId of bridge.overlaysPinnedTo?.(surfaceId) ?? []) {
        const entry = activeOverlays.get(overlayId);
        if (entry) entry.done(undefined);
      }
    },

    reshowOverlaysOn(surfaceId: string): void {
      let reshown = 0;
      for (const [overlayId, entry] of activeOverlays) {
        if (bridge.claimOverlay?.(overlayId, surfaceId) !== true) continue;
        renderAndPost(entry.component, "ext_custom_open", { overlayId });
        reshown += 1;
      }
      if (reshown > 0) bridge.overlaysChanged?.();
    },

    releaseOverlaysOn(surfaceId: string): void {
      const released = bridge.releaseOverlaysOn?.(surfaceId) ?? [];
      if (released.length > 0) bridge.overlaysChanged?.();
    },

    ownsOverlayOn(overlayId: string, surfaceId: string): boolean {
      return (
        activeOverlays.has(overlayId) &&
        (bridge.overlaysPinnedTo?.(surfaceId) ?? []).includes(overlayId)
      );
    },

    heldOverlayCount(): number {
      let held = 0;
      for (const overlayId of activeOverlays.keys()) {
        if (bridge.isOverlayHeld?.(overlayId) === true) held += 1;
      }
      return held;
    },

    dismissHeldOverlays(): void {
      // `done` removes the overlay from `activeOverlays`, so the held ones are listed first.
      const held = [...activeOverlays.keys()].filter(
        (overlayId) => bridge.isOverlayHeld?.(overlayId) === true,
      );
      for (const overlayId of held) activeOverlays.get(overlayId)?.done(undefined);
    },

    setViewportWidth(columns: number): void {
      viewportWidth = columns;
      rerenderAll();
    },

    dispose(): void {
      disposed = true;
      unsubscribeTheme();
      for (const [, entry] of activeOverlays) {
        entry.component.dispose?.();
        entry.done(undefined);
      }
      if (BLOCKED_KINDS_BY_URGENCY.some((kind) => blockedOverlays[kind] !== 0)) {
        for (const kind of BLOCKED_KINDS_BY_URGENCY) blockedOverlays[kind] = 0;
        reportBlockedOverlays();
      }
      activeOverlays.clear();
      overlayPosts.clear();
      // Resolve queued (not-yet-active) overlays so their pending custom()
      // promises don't leak (awaiters would otherwise hang forever).
      for (const queued of overlayQueue) {
        try {
          queued.resolve(undefined);
        } catch {
          // ignore: a resolve throwing must not abort cleanup of the rest
        }
      }
      overlayQueue.length = 0;
      overlayActive = false;
      footerComponent?.dispose?.();
      footerComponent = undefined;
      headerComponent?.dispose?.();
      headerComponent = undefined;
      editorComponent?.dispose?.();
      editorComponent = undefined;
      for (const [, c] of widgetComponents) c.dispose?.();
      widgetComponents.clear();
      widgetPlacements.clear();
    },
  };
}
