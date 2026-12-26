/**
 * File (@-mention) and slash-command completion (P3 of the webview-entry.ts split,
 * fix-design §6 Option A / 08-design §4.5).
 *
 * Encapsulates the two completion state machines (formerly module-scope IIFEs), the
 * slash-command catalog (`cmdCatalog`), and — per the 2026-07-08 review — the textarea
 * trigger monitor (`monitorTextarea`) and slash-insertion helper (`triggerSlashInsertion`).
 *
 * `postMsg`, `ui` (import type only), `makeRow` and `esc` are dependency-injected. `esc`
 * is injected rather than imported from renderers.ts so this module never pulls in the
 * pi-web-ui runtime import transitively (08-design 11-review M3): unit tests need only a
 * DOM stub for `ui`.
 */

import {
  FILE_SCAN_LIMIT,
  type ArgCompletionItem,
  type CmdEntry,
  type HostBoundMsg,
} from "./protocol.ts";
import type { AgentInterface, MessageEditor } from "@gigamori/pi-web-ui";
import { splitPrefixBody } from "./composer-prefix.ts";

/**
 * Replace input text without dropping the editor's current attachments. `afterWrite` runs once the
 * text has been written, for what has to follow an input that changed without an `input` event.
 */
export function setInputPreservingAttachments(
  textarea: HTMLTextAreaElement,
  rebuiltText: string,
  inputUi: Pick<AgentInterface, "setInput">,
  afterWrite?: () => void,
): boolean {
  const editor = textarea.closest("message-editor") as MessageEditor | null;
  if (!editor) return false;
  inputUi.setInput(rebuiltText, editor.attachments);
  afterWrite?.();
  return true;
}

// pi-tui's `autocompleteSeparatorRegex` (pi v1.11.0, commit 968e93846b, packages/tui/src/utils.ts): white
// space, or CJK punctuation. pi-tui does not export it. Only punctuation of the CJK scripts counts, so
// the letters of a Japanese or Chinese name do not need quotes.
const CJK_BREAK =
  /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u;
const CJK_PUNCTUATION = new RegExp(
  `(?:(?=\\p{Punctuation})${CJK_BREAK.source}|[，．：；！？（）［］｛｝“”‘’…—])`,
  "u",
);
const SEPARATOR = new RegExp(`(?:\\s|${CJK_PUNCTUATION.source})`, "u");

// A file directly under `/` (`/export`): the only absolute path a slash command could take for its name.
const SINGLE_SEGMENT_ABSOLUTE_PATH = /^\/[^/]+$/;

/**
 * The text that stands for `path` in a prompt. The `@` that opened the search is not part of it, so
 * the text says by itself that it is a path (pi v1.11.0 does the same, `buildCompletionValue`):
 * a name that starts with `!` is written `./!name` (it would run a shell command at the start of a
 * prompt), a file directly under `/` is quoted (`"/export"` is no slash command), and a name with a
 * separator is quoted. `quoted` keeps the quotes of a search that the user opened with `@"`.
 */
export function formatCompletionPath(path: string, options: { quoted: boolean }): string {
  const text = path.startsWith("!") ? `./${path}` : path;
  const wrap = options.quoted || SEPARATOR.test(text) || SINGLE_SEGMENT_ABSOLUTE_PATH.test(text);
  return wrap ? `"${text}"` : text;
}

/**
 * What the user has typed of a path since the search opened (`body`: the text from the token's start,
 * without the `@` that opened it), without an opening quote. Undefined once the path has ended: at
 * white space for an unquoted path, at a closing quote or a line break for a quoted one.
 */
function readQuery(body: string): { query: string; quoted: boolean } | undefined {
  const quoted = body.startsWith('"');
  const query = quoted ? body.slice(1) : body;
  if (quoted ? /["\n]/.test(query) : /\s/.test(query)) return undefined;
  return { query, quoted };
}

export interface CompletionDeps {
  postMsg(msg: HostBoundMsg): void;
  ui: AgentInterface; // import type only
  /** Called after an accepted completion wrote the input (no `input` event follows that write). */
  onInputWritten?: () => void;
  makeRow(left: string, right: string, bold?: boolean): HTMLElement;
  esc(s: string): string;
}

export interface CompletionApi {
  readonly active: boolean;
  readonly overlay: HTMLDivElement;
  close(): void;
  moveUp(): void;
  moveDown(): void;
  accept(): void;
}

interface FileCompletion extends CompletionApi {
  render(files: string[], truncated?: boolean): void;
  /** Opens the search for the `@` at `start`. */
  open(start: number): void;
  /** The input changed while the search is open: ask again for the path, or close. */
  onInput(text: string, pos: number): void;
  /** Opens the search again when the input is just the path of the file picked last (Backspace took back its space). */
  resume(text: string, pos: number): boolean;
  inject(): void;
  select(path: string): void;
}

interface SlashCompletion extends CompletionApi {
  /** `command`: the list of command names. `args`: completions for the argument of one command. */
  readonly mode: "command" | "args";
  render(query: string): void;
  renderArgs(items: ArgCompletionItem[], argStart: number): void;
  open(start: number): void;
  inject(): void;
  select(label: string): void;
}

function createFileCompletion(deps: CompletionDeps): FileCompletion {
  const { ui, esc } = deps;
  // The search runs on the token that starts at `mentionStart`. The `@` that opens it is only a
  // trigger: the path written for a pick has none, so after a folder is picked the search goes on in
  // the text of that path (`trigger` false, `inserted` its text).
  let mentionStart = -1;
  let trigger = true;
  // The text before the token when the search opened or the folder was written. A change in front of
  // the token moves it, and the search ends.
  let before = "";
  let inserted = "";
  // The file picked last, while the input is still as the pick left it (see `resume`).
  let picked: { start: number; before: string; value: string } | undefined;
  let isActive = false;
  let highlightIdx = 0;
  let fileList: string[] = [];

  const textarea = () =>
    ui.querySelector("message-editor .rounded-xl textarea") as HTMLTextAreaElement | null;

  const overlay = document.createElement("div");
  overlay.id = "sdk-file-completion";
  overlay.style.cssText =
    "display:none;position:absolute;bottom:100%;left:0;right:0;max-height:240px;overflow-y:auto;background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:6px;margin-bottom:4px;z-index:100;box-shadow:0 -4px 12px oklch(0 0 0 / 0.4);padding:4px 0;";

  function appendScanLimitNote() {
    const note = document.createElement("div");
    note.textContent = `Only the first ${FILE_SCAN_LIMIT} workspace files were scanned; some files may be missing.`;
    note.style.cssText =
      "padding:4px 12px;font-size:11px;color:var(--muted-foreground, oklch(0.5 0 0));border-top:1px solid var(--border, oklch(0.3 0 0));";
    overlay.appendChild(note);
  }

  function render(files: string[], truncated = false) {
    fileList = files;
    highlightIdx = 0;
    overlay.innerHTML = "";
    if (!files.length) {
      const e = document.createElement("div");
      e.textContent = "No matching files";
      e.style.cssText =
        "padding:8px 12px;text-align:center;color:var(--muted-foreground, oklch(0.5 0 0));font-size:12px;";
      overlay.appendChild(e);
      if (truncated) appendScanLimitNote();
      return;
    }
    for (let i = 0; i < files.length; i++) {
      const f = files[i]!;
      const row = document.createElement("div");
      row.dataset.fi = String(i);
      row.style.cssText =
        "padding:4px 12px;cursor:pointer;font-size:12px;color:var(--foreground, oklch(0.9 0 0));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
      // The name of a folder is its last segment with the trailing `/`.
      const slash = (f.endsWith("/") ? f.slice(0, -1) : f).lastIndexOf("/");
      row.innerHTML =
        slash >= 0
          ? `<span style="color:var(--muted-foreground, oklch(0.55 0 0))">${esc(f.slice(0, slash + 1))}</span>${esc(f.slice(slash + 1))}`
          : esc(f);
      if (i === 0) row.style.background = "var(--accent, oklch(0.25 0 0))";
      const idx = i;
      row.addEventListener("mouseenter", () => setHighlight(idx));
      row.addEventListener("click", () => select(f));
      overlay.appendChild(row);
    }
    if (truncated) appendScanLimitNote();
  }

  function setHighlight(n: number) {
    const ch = overlay.children;
    if (highlightIdx < ch.length)
      (ch[highlightIdx] as HTMLElement).style.background = "transparent";
    highlightIdx = n;
    if (highlightIdx < ch.length) {
      const el = ch[highlightIdx] as HTMLElement;
      el.style.background = "var(--accent, oklch(0.25 0 0))";
      el.scrollIntoView({ block: "nearest" });
    }
  }

  /**
   * Writes the picked path over the token, without the `@`. A file ends the search and leaves the
   * caret after the space that follows it. A folder keeps the search open inside the folder, with the
   * caret at its end (in front of the closing quote of a quoted one).
   */
  function select(path: string) {
    const ta = textarea();
    if (!ta || mentionStart < 0) {
      close();
      return;
    }
    const start = mentionStart;
    const head = ta.value.slice(0, start);
    const pos = ta.selectionStart;
    const quoted = ta.value.slice(trigger ? start + 1 : start, pos).startsWith('"');
    const value = formatCompletionPath(path, { quoted });
    // The closing quote of a quoted search is already in the text after the caret: it is not doubled.
    const tail =
      quoted && value.endsWith('"') && ta.value.startsWith('"', pos)
        ? ta.value.slice(pos + 1)
        : ta.value.slice(pos);

    if (path.endsWith("/")) {
      const inside = value.endsWith('"') ? value.slice(0, -1) : value;
      setInputPreservingAttachments(ta, head + value + tail, ui, deps.onInputWritten);
      trigger = false;
      before = head;
      inserted = inside;
      // The list on screen answers the text before the pick: nothing of it can be picked now.
      fileList = [];
      highlightIdx = 0;
      overlay.innerHTML = "";
      deps.postMsg({ kind: "file_query", query: readQuery(inside)?.query ?? "" });
      requestAnimationFrame(() => {
        const caret = start + inside.length;
        ta.setSelectionRange(caret, caret);
        ta.focus();
      });
      return;
    }

    setInputPreservingAttachments(ta, head + value + " " + tail, ui, deps.onInputWritten);
    close();
    // A quoted path is not searched again: a closing quote ends it (as in pi).
    if (!value.startsWith('"')) picked = { start, before: head, value };
    requestAnimationFrame(() => {
      const caret = start + value.length + 1;
      ta.setSelectionRange(caret, caret);
      ta.focus();
    });
  }

  function openAt(start: number, mode: { trigger: boolean; before: string; inserted: string }) {
    mentionStart = start;
    trigger = mode.trigger;
    before = mode.before;
    inserted = mode.inserted;
    isActive = true;
    overlay.style.display = "block";
    deps.postMsg({ kind: "overlay_focus", active: true });
  }

  function open(start: number) {
    openAt(start, {
      trigger: true,
      before: textarea()?.value.slice(0, start) ?? "",
      inserted: "",
    });
  }

  function onInput(text: string, pos: number) {
    const token = text.slice(mentionStart, pos);
    const intact =
      mentionStart >= 0 &&
      pos > mentionStart &&
      text.startsWith(before) &&
      (!trigger || text[mentionStart] === "@") &&
      token.startsWith(inserted);
    const read = intact ? readQuery(trigger ? token.slice(1) : token) : undefined;
    if (!read) {
      close();
      return;
    }
    deps.postMsg({ kind: "file_query", query: read.query });
  }

  // Only the input right after the pick can resume: any other input ends the chance.
  function resume(text: string, pos: number): boolean {
    const last = picked;
    picked = undefined;
    if (!last || isActive) return false;
    if (
      !text.startsWith(last.before) ||
      pos !== last.start + last.value.length ||
      text.slice(last.start, pos) !== last.value
    ) {
      return false;
    }
    openAt(last.start, { trigger: false, before: last.before, inserted: last.value });
    inject();
    deps.postMsg({ kind: "file_query", query: last.value });
    return true;
  }

  function close() {
    isActive = false;
    overlay.style.display = "none";
    mentionStart = -1;
    trigger = true;
    before = "";
    inserted = "";
    picked = undefined;
    fileList = [];
    deps.postMsg({ kind: "overlay_focus", active: false });
  }

  function inject() {
    const card = ui.querySelector("message-editor .rounded-xl");
    if (!card || card.contains(overlay)) return;
    card.appendChild(overlay);
  }

  return {
    get active() {
      return isActive;
    },
    render,
    open,
    onInput,
    resume,
    close,
    inject,
    overlay,
    select,
    moveUp: () => {
      if (highlightIdx > 0) setHighlight(highlightIdx - 1);
    },
    moveDown: () => {
      if (highlightIdx < fileList.length - 1) setHighlight(highlightIdx + 1);
    },
    accept: () => {
      if (fileList.length > 0) select(fileList[highlightIdx]!);
    },
  };
}

function createSlashCompletion(
  deps: CompletionDeps,
  getCatalog: () => CmdEntry[],
  onInserted: (entry: { argumentExpected: boolean }) => void,
): SlashCompletion {
  const { ui, makeRow } = deps;
  let mentionStart = -1;
  let isActive = false;
  let highlightIdx = 0;
  let filtered: CmdEntry[] = [];
  let mode: "command" | "args" = "command";
  let argItems: ArgCompletionItem[] = [];

  const overlay = document.createElement("div");
  overlay.id = "sdk-slash-completion";
  overlay.style.cssText =
    "display:none;position:absolute;bottom:100%;left:0;right:0;max-height:320px;overflow-y:auto;background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:6px;margin-bottom:4px;z-index:100;box-shadow:0 -4px 12px oklch(0 0 0 / 0.4);padding:4px 0;";

  function renderArgs(items: ArgCompletionItem[], argStart: number) {
    mode = "args";
    argItems = items;
    filtered = [];
    highlightIdx = 0;
    overlay.innerHTML = "";
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const row = makeRow(item.label, item.description ?? "", false);
      row.dataset.si = String(i);
      if (i === 0) row.style.background = "var(--accent, oklch(0.25 0 0))";
      const idx = i;
      row.addEventListener("mouseenter", () => setHighlight(idx));
      row.addEventListener("click", () => selectArg(item));
      overlay.appendChild(row);
    }
    if (!isActive) open(argStart);
    else mentionStart = argStart;
  }

  function render(query: string) {
    mode = "command";
    argItems = [];
    const q = query.toLowerCase();
    filtered = getCatalog().filter(
      (c) => c.label.toLowerCase().includes(q) || c.description.toLowerCase().includes(q),
    );
    highlightIdx = 0;
    overlay.innerHTML = "";

    if (!filtered.length) {
      const e = document.createElement("div");
      e.textContent = "No matching commands";
      e.style.cssText =
        "padding:8px 12px;text-align:center;color:var(--muted-foreground, oklch(0.5 0 0));font-size:12px;";
      overlay.appendChild(e);
      return;
    }

    let prevCat = "";
    for (let i = 0; i < filtered.length; i++) {
      const c = filtered[i]!;
      if (c.category !== prevCat) {
        prevCat = c.category;
        const hdr = document.createElement("div");
        hdr.textContent =
          prevCat === "built-in"
            ? "Commands"
            : prevCat === "skill"
              ? "Skills"
              : prevCat === "agent"
                ? "Agents"
                : "Prompts";
        hdr.style.cssText =
          "padding:4px 12px 2px;font-size:10px;text-transform:uppercase;color:var(--muted-foreground, oklch(0.5 0 0));letter-spacing:0.05em;";
        overlay.appendChild(hdr);
      }
      const row = makeRow(c.label, c.description, false);
      row.dataset.si = String(i);
      if (i === 0) row.style.background = "var(--accent, oklch(0.25 0 0))";
      const idx = i;
      row.addEventListener("mouseenter", () => setHighlight(idx));
      row.addEventListener("click", () => select(c.label));
      overlay.appendChild(row);
    }
  }

  function setHighlight(n: number) {
    const nodes = overlay.querySelectorAll<HTMLElement>("[data-si]");
    if (highlightIdx < nodes.length) nodes[highlightIdx]!.style.background = "transparent";
    highlightIdx = n;
    if (highlightIdx < nodes.length) {
      const el = nodes[highlightIdx]!;
      el.style.background = "var(--accent, oklch(0.25 0 0))";
      el.scrollIntoView({ block: "nearest" });
    }
  }

  function select(label: string) {
    const ta = ui.querySelector(
      "message-editor .rounded-xl textarea",
    ) as HTMLTextAreaElement | null;
    if (!ta || mentionStart < 0) {
      close();
      return;
    }
    const before = ta.value.slice(0, mentionStart);
    const after = ta.value.slice(ta.selectionStart);
    const start = mentionStart;
    setInputPreservingAttachments(ta, before + label + " " + after, ui, deps.onInputWritten);
    close();
    requestAnimationFrame(() => {
      const pos = start + label.length + 1;
      ta.setSelectionRange(pos, pos);
      ta.focus();
      onInserted({ argumentExpected: true });
    });
  }

  function selectArg(item: ArgCompletionItem) {
    const ta = ui.querySelector(
      "message-editor .rounded-xl textarea",
    ) as HTMLTextAreaElement | null;
    if (!ta || mentionStart < 0) {
      close();
      return;
    }
    const start = mentionStart;
    const before = ta.value.slice(0, start);
    const after = ta.value.slice(ta.selectionStart);
    setInputPreservingAttachments(ta, before + item.value + after, ui, deps.onInputWritten);
    close();
    requestAnimationFrame(() => {
      const pos = start + item.value.length;
      ta.setSelectionRange(pos, pos);
      ta.focus();
      onInserted({ argumentExpected: /\s$/.test(item.value) });
    });
  }

  function open(start: number) {
    mentionStart = start;
    isActive = true;
    overlay.style.display = "block";
    deps.postMsg({ kind: "overlay_focus", active: true });
  }

  function close() {
    isActive = false;
    overlay.style.display = "none";
    mentionStart = -1;
    filtered = [];
    argItems = [];
    mode = "command";
    deps.postMsg({ kind: "overlay_focus", active: false });
  }

  function inject() {
    const card = ui.querySelector("message-editor .rounded-xl");
    if (!card || card.contains(overlay)) return;
    card.appendChild(overlay);
  }

  const count = () => (mode === "args" ? argItems.length : filtered.length);

  return {
    get active() {
      return isActive;
    },
    get mode() {
      return mode;
    },
    render,
    renderArgs,
    open,
    close,
    inject,
    overlay,
    select,
    moveUp: () => {
      if (highlightIdx > 0) setHighlight(highlightIdx - 1);
    },
    moveDown: () => {
      if (highlightIdx < count() - 1) setHighlight(highlightIdx + 1);
    },
    accept: () => {
      if (mode === "args") {
        if (argItems.length > 0) selectArg(argItems[highlightIdx]!);
      } else if (filtered.length > 0) {
        select(filtered[highlightIdx]!.label);
      }
    },
  };
}

/** Quiet time after the last keystroke before the extension is asked for argument completions. */
const ARG_QUERY_DEBOUNCE_MS = 300;

interface ArgContext {
  name: string;
  argStart: number;
  argText: string;
}

export class Completions {
  readonly file: FileCompletion;
  readonly slash: SlashCompletion;
  private catalog: CmdEntry[] = [];
  private argTimer: ReturnType<typeof setTimeout> | undefined;
  private argSeq = 0;
  private argPending: { requestId: string; name: string; argText: string } | undefined;

  constructor(private readonly deps: CompletionDeps) {
    this.file = createFileCompletion(deps);
    this.slash = createSlashCompletion(
      deps,
      () => this.catalog,
      ({ argumentExpected }) => {
        if (argumentExpected) this.scheduleArgQuery();
      },
    );
  }

  setCatalog(commands: CmdEntry[]): void {
    this.catalog = commands;
  }

  private textarea(): HTMLTextAreaElement | null {
    return this.deps.ui.querySelector(
      "message-editor .rounded-xl textarea",
    ) as HTMLTextAreaElement | null;
  }

  /**
   * Where the caret sits in the argument of an extension command that offers completions: the
   * input has to start with `/<name> ` after any pj:/mode:/role: prefix, the caret has to be on that
   * first line, and the catalog has to flag the command. Anything else is not completed.
   */
  private argContext(ta: HTMLTextAreaElement): ArgContext | undefined {
    // The pj:/mode:/role: prefix may stand before the command; the offsets below count it.
    const offset = ta.value.length - splitPrefixBody(ta.value).body.length;
    const match = /^[ \t\u3000]*\/(\S+)[ \t]/.exec(ta.value.slice(offset));
    if (!match) return undefined;
    const argStart = offset + match[0].length;
    const pos = ta.selectionStart;
    if (pos < argStart || ta.value.slice(0, pos).includes("\n")) return undefined;
    const name = match[1]!;
    if (!this.catalog.some((c) => c.label === "/" + name && c.hasArgCompletions === true)) {
      return undefined;
    }
    return { name, argStart, argText: ta.value.slice(argStart, pos) };
  }

  private cancelArgQuery(): void {
    if (this.argTimer !== undefined) clearTimeout(this.argTimer);
    this.argTimer = undefined;
  }

  private scheduleArgQuery(): void {
    this.cancelArgQuery();
    const ta = this.textarea();
    if (!ta || !this.argContext(ta)) return;
    this.argTimer = setTimeout(() => {
      this.argTimer = undefined;
      const current = this.textarea();
      const ctx = current ? this.argContext(current) : undefined;
      if (!ctx) return;
      const requestId = String(++this.argSeq);
      this.argPending = { requestId, name: ctx.name, argText: ctx.argText };
      this.deps.postMsg({
        kind: "cmd_arg_complete",
        requestId,
        name: ctx.name,
        prefix: ctx.argText,
      });
    }, ARG_QUERY_DEBOUNCE_MS);
  }

  /** The text changed: drop an open argument list at once (it answers older text), then ask again. */
  private onArgInput(): void {
    if (this.slash.active && this.slash.mode === "args") this.slash.close();
    this.scheduleArgQuery();
  }

  /**
   * An extension's answer to `cmd_arg_complete`. It is shown only if it answers the latest
   * request and the input still holds the text it was asked about; values that equal what is
   * already typed offer nothing and are dropped, so Enter is never swallowed by a list whose
   * only entry is the text itself.
   */
  receiveArgResults(requestId: string, items: ArgCompletionItem[]): void {
    const pending = this.argPending;
    if (!pending || pending.requestId !== requestId) return;
    this.argPending = undefined;
    if (this.file.active || (this.slash.active && this.slash.mode === "command")) return;
    const ta = this.textarea();
    const ctx = ta ? this.argContext(ta) : undefined;
    if (!ctx || ctx.name !== pending.name || ctx.argText !== pending.argText) return;
    const usable = items.filter((item) => item.value !== ctx.argText);
    if (usable.length === 0) {
      if (this.slash.active) this.slash.close();
      return;
    }
    this.slash.inject();
    this.slash.renderArgs(usable, ctx.argStart);
  }

  /** Slash-insertion: inserts "/" at the cursor (padded) and opens the slash menu. */
  triggerSlashInsertion(): void {
    const ui = this.deps.ui;
    const ta = ui.querySelector(
      "message-editor .rounded-xl textarea",
    ) as HTMLTextAreaElement | null;
    if (!ta) return;
    const val = ta.value;
    const pos = ta.selectionStart;
    const before = val.slice(0, pos);
    const after = val.slice(pos);
    const pad = before.length > 0 && !/\s$/.test(before) ? " " : "";
    const ins = pad + "/";
    setInputPreservingAttachments(ta, before + ins + after, ui, this.deps.onInputWritten);
    requestAnimationFrame(() => {
      const np = pos + ins.length;
      ta.setSelectionRange(np, np);
      ta.focus();
      this.slash.open(np - 1);
      this.slash.inject();
      this.slash.render("");
    });
  }

  /**
   * Bind @/slash trigger detection to the message-editor textarea. Returns false when
   * the textarea is absent or already monitored. Called from the entry's tryInjectAll /
   * domWatch.
   */
  monitorTextarea(): boolean {
    const ui = this.deps.ui;
    const ta = ui.querySelector(
      "message-editor .rounded-xl textarea",
    ) as HTMLTextAreaElement | null;
    if (!ta || ta.dataset.monitored) return false;
    ta.dataset.monitored = "1";

    ta.addEventListener("input", () => {
      const pos = ta.selectionStart;
      const text = ta.value;

      // Active @ completion — update query
      if (this.file.active) {
        this.file.onInput(text, pos);
        return;
      }

      // The input right after a file was picked can open its search again
      if (this.file.resume(text, pos)) return;

      // Active argument completion — the list answers older text, so it goes and a new query is made
      if (this.slash.active && this.slash.mode === "args") {
        this.onArgInput();
        return;
      }

      // Active / completion — filter locally
      if (this.slash.active) {
        if (pos > 0) {
          const seg = text.slice(text.lastIndexOf("/", pos - 1), pos);
          if (seg.includes(" ") || seg.includes("\n")) {
            this.slash.close();
            this.onArgInput();
          } else this.slash.render(seg.slice(1));
        } else {
          this.slash.close();
        }
        return;
      }

      // Detect @ trigger
      if (pos > 0 && text[pos - 1] === "@" && (pos === 1 || /\s/.test(text[pos - 2] ?? ""))) {
        this.file.open(pos - 1);
        this.file.inject();
        this.deps.postMsg({ kind: "file_query", query: "" });
        return;
      }

      // Detect / trigger
      if (pos > 0 && text[pos - 1] === "/" && (pos === 1 || /\s/.test(text[pos - 2] ?? ""))) {
        this.slash.open(pos - 1);
        this.slash.inject();
        this.slash.render("");
        return;
      }

      // Otherwise the caret may be in the argument of an extension command
      this.onArgInput();
    });

    return true;
  }
}
