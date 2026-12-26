/**
 * Message / tool renderers and HTML-escaping helpers for Pi Studio's WebView.
 *
 * Phase 2 of the webview-entry.ts split (fix-design §6 Option A):
 * - Pre-rendered tool-output cache (toolPreRenderedCache / toolArgsKeyToCallId)
 *   plus its helpers (stableKey / cacheToolPreRendered / ensurePreRenderedFallback)
 *   and TOOL_META fallback metadata.
 * - The unified `esc` HTML-escaper (S4: former `esc` + `escTree` merged into one and
 *   extended to also escape quotes " and ', so it is correct in attribute contexts).
 * - `simpleMarkdown` and the three custom message renderers.
 *
 * Side-effecting renderer registration is wrapped in `registerRenderers()` so it runs
 * on an explicit call from the entry bootstrap instead of on module import.
 *
 * Dependency direction is one-way: overlays.ts imports `esc` from here; this module
 * must NOT import overlays.ts (no cycle).
 */

import { html, type TemplateResult } from "lit";
import { ifDefined } from "lit/directives/if-defined.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { FileText, PenLine, FilePlus, Search, FolderSearch, Code, Bot } from "lucide";
import {
  DefaultRenderer,
  registerMessageRenderer,
  registerToolRenderer,
  getToolRenderer,
  renderHeader,
  type ToolRenderResult,
} from "@gigamori/pi-web-ui";
import { stripAnsiControl } from "./ansi-strip.ts";
import { fileDownloadUrl } from "./file-link-click.ts";
import "./linked-console-block.ts";
import type { DetectPathsOptions } from "./path-detect.ts";
import type { FilesCardItem, FilesCardRow } from "./protocol.ts";
import { formatDuration } from "./tool-elapsed.ts";
import {
  clearNestedCalls,
  pruneNestedCalls,
  recordNestedDetails,
  recordNestedToolEvent,
  settleNestedCalls,
} from "./nested-calls.ts";

// ── Pre-rendered tool output cache (extension renderCall/renderResult) ─────
// Keyed by callId so each tool bubble shows its OWN output. The done state reads the
// callId from result.toolCallId; the pending state (no result yet) looks it up by a
// stable signature of the tool arguments, which the host sends in tool_begin. This
// replaces the former document-order cursor, which desynced because Lit does not
// re-render unchanged ToolMessage components — so the 2nd+ bubble of a same-named tool
// showed the 1st call's output, and stale callIds leaked across sessions (review H10).

/** callId → pre-rendered lines */
const toolPreRenderedCache = new Map<string, { call?: string[]; result?: string[] }>();

/** pendingKey(tool, args) → callId, for the pending (result-less) render lookup */
const toolArgsKeyToCallId = new Map<string, string>();

/**
 * callId → `Date.now()` of the `tool_begin` this webview saw, for the "Elapsed" line of a running
 * card. Dropped at `tool_done`. A tool that began before this webview loaded, or in a session it
 * was not displaying, has no entry, and its card shows no Elapsed line.
 */
const toolStartedAt = new Map<string, number>();

/** The tool name belongs to the key: two tools called with equal arguments must not share a pending lookup. */
function pendingKey(tool: string, args: unknown): string {
  return JSON.stringify([tool, stableKey(args)]);
}

// ── W3 owner tracking (08-design §5.4, 11-review M1/M2) ─────────────────────
// callId → owner sessionId. Recorded for EVERY tool_begin / tool_done (not just
// pre-rendered ones), so the large `toolArgsKeyToCallId` population of ordinary
// tools is reclaimable too (S3). Tool events reach the webview only for the active
// session, so the owner = the displayed sessionId at receive time.
const toolCallOwner = new Map<string, string>();

/** The sessionId of the conversation currently displayed (set from snapshot). */
let displayedSessionId: string | undefined;

/**
 * D-1 (§6.2, M-5): single-consumer change flag. Set only when `setDisplayedSession`
 * actually changes `displayedSessionId`. The ONE reader/resetter is
 * `consumeDisplayedSessionChanged` below — tabs.ts uses it to tell "my own
 * displayed session just changed" (should restore this face's cached view-state)
 * apart from "a `tabs` broadcast arrived because some OTHER face switched"
 * (must not restore, or this face's draft/scroll position gets clobbered).
 */
let displayedSessionChanged = false;

/** Record the currently-displayed session so subsequent tool events get an owner. */
export function setDisplayedSession(sessionId: string): void {
  if (sessionId !== displayedSessionId) displayedSessionChanged = true;
  displayedSessionId = sessionId;
}

/** The sessionId of the conversation currently displayed; undefined before the first snapshot. */
export function getDisplayedSession(): string | undefined {
  return displayedSessionId;
}

/**
 * Read-and-reset `displayedSessionChanged` (D-1, M-5 single-consumer semantics).
 * Call this at most once per `tabs` message; a second call before the next
 * `setDisplayedSession` always returns false. No other module may read the flag.
 */
export function consumeDisplayedSessionChanged(): boolean {
  const changed = displayedSessionChanged;
  displayedSessionChanged = false;
  return changed;
}

// ── File links ───────────────────────────────────────────────────────────────────

/** How this page links files. The entry sets it once, before anything is drawn. */
export interface FileLinkSettings {
  /**
   * Restricted access: the page's download path (`<prefix>/files/`, page.ts). A file card's names
   * are download links under it then; absent, they are file links the host opens.
   */
  readonly downloadPath?: string;
  /** What counts as a path in a tool card's output (path-detect.ts). */
  readonly detect?: DetectPathsOptions;
}

let fileLinks: FileLinkSettings = {};

export function setFileLinkSettings(settings: FileLinkSettings): void {
  fileLinks = settings;
}

const FILE_PLACE_LABELS: Readonly<Record<FilesCardRow["place"], string>> = {
  scratch: "Scratch folder of this chat",
  descendant: "Scratch folder of a subagent",
  writable: "Shared write location",
  workspace: "Workspace",
};

const FILE_PLACE_NOTES: Readonly<Partial<Record<FilesCardRow["place"], string>>> = {
  writable: "Shared write location. May include changes made by other sessions.",
  workspace:
    "Outside the allowed write locations. May include changes made by the administrator or other sessions.",
};

const FILE_CHANGE_LABELS: Readonly<Record<FilesCardRow["change"], string>> = {
  created: "New",
  modified: "Changed",
  written: "Written",
  uploaded: "Uploaded",
};

const FILE_STOP_TEXTS: Readonly<Record<"entries" | "depth" | "time", string>> = {
  entries: "too many files",
  depth: "folders too deep",
  time: "ran out of time",
};

/** A file size for a person: bytes, then KB, MB, GB with one decimal under ten. */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/**
 * The card of a `browser-access-files` item: the files a run made or changed, by place, each with
 * how it changed, its name in its place, its size and its link (a download through the session the
 * page shows on a Restricted access page, else a file link). A shared write location and the
 * workspace say that other people's changes may be among them. The rows a place left out ("N more")
 * and the places not checked to the end close the card.
 */
export function renderFilesCard(msg: FilesCardItem): TemplateResult {
  const rows: FilesCardItem["rows"] = Array.isArray(msg.rows) ? msg.rows : [];
  const cuts: FilesCardItem["cuts"] = Array.isArray(msg.cuts) ? msg.cuts : [];
  const sessionId = getDisplayedSession();
  const link = (row: FilesCardRow): TemplateResult =>
    fileLinks.downloadPath && sessionId
      ? html`<a href=${fileDownloadUrl(fileLinks.downloadPath, sessionId, row.path)} target="_blank" rel="noopener" download="">${row.name}</a>`
      : html`<span class="pi-file-link" data-path=${row.path}>${row.name}</span>`;
  const groups: { place: FilesCardRow["place"]; placeName?: string; rows: FilesCardRow[] }[] = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last && last.place === row.place && last.placeName === row.placeName) last.rows.push(row);
    else groups.push({ place: row.place, placeName: row.placeName, rows: [row] });
  }
  const cutLines: string[] = [];
  for (const cut of cuts) {
    const label = FILE_PLACE_LABELS[cut.place] ?? String(cut.place);
    if (cut.omittedRows > 0) cutLines.push(`${cut.omittedRows} more in ${label}`);
    if (cut.stopped) {
      cutLines.push(
        `${label}: not checked to the end (${FILE_STOP_TEXTS[cut.stopped] ?? cut.stopped})`,
      );
    }
  }
  return html`<div
    data-files-card
    style="margin:8px 16px;padding:6px 12px;border:1px solid var(--border, oklch(0.3 0 0));border-radius:6px;background:var(--muted, oklch(0.18 0 0));font-size:12px;"
  >
    <div style="font-weight:500;opacity:0.9;">Files from this run</div>
    ${groups.map(
      (group) => html`<div data-files-place=${group.place} style="margin-top:6px;">
        <div style="opacity:0.75;">${FILE_PLACE_LABELS[group.place] ?? group.place}${group.placeName ? ` (${group.placeName})` : ""}</div>
        ${
          FILE_PLACE_NOTES[group.place]
            ? html`<div data-files-note style="opacity:0.65;">${FILE_PLACE_NOTES[group.place]}</div>`
            : html``
        }
        <ul style="margin:2px 0 0;padding-left:16px;">
          ${group.rows.map(
            (row) =>
              html`<li><span style="opacity:0.7;">${FILE_CHANGE_LABELS[row.change] ?? row.change}</span> ${link(row)} <span style="opacity:0.6;">${formatFileSize(row.size)}</span></li>`,
          )}
        </ul>
      </div>`,
    )}
    ${cutLines.map((line) => html`<div data-files-cut style="margin-top:4px;opacity:0.7;">${line}</div>`)}
  </div>`;
}

/** Deterministic JSON key with recursively sorted object keys (host/webview agree). */
export function stableKey(v: unknown): string {
  return JSON.stringify(v, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(
          Object.keys(val as Record<string, unknown>)
            .sort()
            .map((k) => [k, (val as Record<string, unknown>)[k]]),
        )
      : val,
  );
}

export function cacheToolPreRendered(msg: any): void {
  const callId = msg.callId as string;
  // A partial result carries nothing for a tool bubble. A codemode call's `details.calls` goes to
  // nested-calls.ts, which draws the rows codemode reports itself (a call still waiting to start).
  if (msg.kind === "tool_delta") {
    if (typeof msg.parentToolCallId !== "string") {
      recordNestedDetails(
        displayedSessionId ?? "",
        callId,
        msg.tool,
        msg.partial?.details?.calls,
        false,
      );
    }
    return;
  }
  // Record owner for every tool event (M1). While displayedSessionId is unset
  // (webview (re)load before the first snapshot) the owner is left undefined and
  // the entry is never pruned (M2 default).
  if (displayedSessionId !== undefined) toolCallOwner.set(callId, displayedSessionId);
  // A call another tool made has no tool bubble that could look up a pre-render,
  // and its arguments may equal those of a pending model-issued call, so it must
  // stay out of toolArgsKeyToCallId. nested-calls.ts keeps it under its own id.
  if (typeof msg.parentToolCallId === "string") {
    recordNestedToolEvent(displayedSessionId ?? "", msg);
    return;
  }
  if (msg.kind === "tool_begin") {
    if (msg.preRenderedCall) {
      const existing = toolPreRenderedCache.get(callId) ?? {};
      existing.call = msg.preRenderedCall;
      toolPreRenderedCache.set(callId, existing);
    }
    if (msg.args !== undefined) toolArgsKeyToCallId.set(pendingKey(msg.tool, msg.args), callId);
    if (!toolStartedAt.has(callId)) toolStartedAt.set(callId, Date.now());
  } else if (msg.kind === "tool_done") {
    toolStartedAt.delete(callId);
    const existing = toolPreRenderedCache.get(callId) ?? {};
    if (msg.preRenderedCall) existing.call = msg.preRenderedCall;
    if (msg.preRenderedResult) existing.result = msg.preRenderedResult;
    if (existing.call || existing.result) {
      toolPreRenderedCache.set(callId, existing);
    }
    recordNestedDetails(
      displayedSessionId ?? "",
      callId,
      msg.tool,
      msg.result?.details?.calls,
      true,
    );
    settleNestedCalls(displayedSessionId ?? "", callId);
  }
}

/**
 * Full-clear API for the two per-callId tool caches (plus the owner map). Kept for
 * tests and a possible future host replace-flag; the routine per-session reclaim now
 * runs through `pruneToolCaches` (W3), so this is no longer the only reclaim path.
 */
export function clearToolCaches(): void {
  toolPreRenderedCache.clear();
  toolArgsKeyToCallId.clear();
  toolCallOwner.clear();
  toolStartedAt.clear();
  clearNestedCalls();
}

/**
 * W3 per-session reclaim (08-design §5.4, 11-review M1/M2). Given the live sessionId
 * set (the sessionIds of the currently-open tabs), drop every cached callId whose
 * owner session is no longer live. The currently-displayed session is always kept
 * live (M2 defence — independent of the caller's argument), and callIds with an
 * unknown owner (owner=undefined window) are never dropped. All three structures
 * (toolPreRenderedCache / toolArgsKeyToCallId / toolCallOwner) are pruned together so
 * the whole accumulation stays bounded by the number of open sessions (S3).
 */
export function pruneToolCaches(liveSessionIds: readonly string[]): void {
  const live = new Set(liveSessionIds);
  if (displayedSessionId !== undefined) live.add(displayedSessionId);
  pruneNestedCalls(live);

  const dead = new Set<string>();
  for (const [callId, owner] of toolCallOwner) {
    if (!live.has(owner)) dead.add(callId);
  }
  if (dead.size === 0) return;

  for (const callId of dead) {
    toolPreRenderedCache.delete(callId);
    toolCallOwner.delete(callId);
    toolStartedAt.delete(callId);
  }
  for (const [key, callId] of toolArgsKeyToCallId) {
    if (dead.has(callId)) toolArgsKeyToCallId.delete(key);
  }
}

// ── Tool metadata for pre-rendered fallback headers ─────────────────────────
const TOOL_META: Record<string, { icon: any; label: string }> = {
  read: { icon: FileText, label: "Reading file..." },
  edit: { icon: PenLine, label: "Editing file..." },
  multi_edit: { icon: PenLine, label: "Editing files..." },
  write: { icon: FilePlus, label: "Writing file..." },
  grep: { icon: Search, label: "Searching..." },
  glob: { icon: FolderSearch, label: "Finding files..." },
  agent: { icon: Bot, label: "Running agent..." },
};
const DEFAULT_TOOL_META = { icon: Code, label: "" };

/**
 * Dynamically register a fallback ToolRenderer for tools that have
 * pre-rendered Component output but no existing web-ui renderer.
 * Each bubble resolves its own callId directly — done state from the result's
 * toolCallId, pending state via the tool-arguments signature. No document-order
 * cursor (removed in H10).
 */
export function ensurePreRenderedFallback(toolName: string): void {
  if (getToolRenderer(toolName)) return;
  registerToolRenderer(toolName, { render: renderPreRenderedFallback });
}

/**
 * The pre-rendered lines of one tool bubble. Done state: the result carries the callId.
 * Pending state: look it up by the tool-arguments signature (host sends args in tool_begin).
 * No document-order cursor — each bubble resolves its own callId deterministically (H10).
 */
function preRenderedFor(
  name: string,
  params: unknown,
  result: any,
): { call?: string[]; result?: string[] } | undefined {
  const callId: string | undefined =
    (result?.toolCallId as string | undefined) ?? toolArgsKeyToCallId.get(pendingKey(name, params));
  return callId ? toolPreRenderedCache.get(callId) : undefined;
}

function renderPreRenderedFallback(
  name: string,
  _params: any,
  _result: any,
  _isStreaming?: boolean,
): ToolRenderResult {
  const cached = preRenderedFor(name, _params, _result);

  const state = _result
    ? _result.isError
      ? "error"
      : "complete"
    : _isStreaming
      ? "inprogress"
      : "complete";
  const meta = (Object.hasOwn(TOOL_META, name) ? TOOL_META[name] : undefined) ?? DEFAULT_TOOL_META;
  const headerText = meta.label || `${name}...`;

  if (!cached || (!cached.call && !cached.result)) {
    return {
      content: renderHeader(state, meta.icon, headerText),
      isCustom: false,
    };
  }
  const parts: string[] = [];
  if (cached.call) parts.push(...cached.call);
  if (cached.result) {
    if (parts.length > 0) parts.push("");
    parts.push(...cached.result);
  }
  return {
    content: html`
      <div class="space-y-3">
        ${renderHeader(state, meta.icon, headerText)}
        <linked-console-block .content=${parts.join("\n")} .detect=${fileLinks.detect}></linked-console-block>
      </div>
    `,
    isCustom: false,
  };
}

// ── Tool card time line (bash, codemode) ──────────────────────────────────────────────────────

/**
 * The line under a tool card about how long its tool ran, as the pi TUI writes it: "Elapsed …"
 * while the tool runs, "Took …" once it is done. "Took" comes from the result message's
 * `durationMs`, which the live stream and a reloaded history carry alike. "Elapsed" counts from
 * the `tool_begin` this webview saw (`toolStartedAt`) and is a `<tool-elapsed>` that redraws
 * itself every second. `skipTook` is set when the card already shows a "Took" line of its own.
 * Undefined when there is nothing to say: a running tool whose start was not seen, or a finished
 * one that recorded no duration.
 */
function toolTimeLine(options: {
  result: any;
  isStreaming?: boolean;
  toolCallId?: string;
  skipTook?: boolean;
}): TemplateResult | undefined {
  const { result, isStreaming, toolCallId, skipTook } = options;
  const durationMs: unknown = result?.durationMs;
  if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0) {
    if (skipTook) return undefined;
    return html`
      <div class="text-xs text-muted-foreground" data-tool-duration>
        Took ${formatDuration(durationMs)}
      </div>
    `;
  }
  if (result !== undefined || !isStreaming || toolCallId === undefined) return undefined;
  const startedAt = toolStartedAt.get(toolCallId);
  if (startedAt === undefined) return undefined;
  return html`
    <div class="text-xs text-muted-foreground" data-tool-elapsed>
      <tool-elapsed .startedAt=${startedAt}></tool-elapsed>
    </div>
  `;
}

/** The card with its time line under it, or the card itself when it has none or draws its own frame. */
function withToolTimeLine(
  card: ToolRenderResult,
  line: TemplateResult | undefined,
): ToolRenderResult {
  if (card.isCustom || !line) return card;
  return {
    ...card,
    content: html`
      <div class="space-y-3">
        ${card.content} ${line}
      </div>
    `,
  };
}

/** The renderers `registerBashDurationRenderer` has installed, so a second registration wraps nothing. */
const durationRenderers = new WeakSet<object>();

/**
 * pi-web-ui's bash renderer draws the command and its output, but not the duration the tool
 * result records (`durationMs`), which the pi TUI shows as "Took …" once the command is done.
 * Wrap the renderer to add that line under a finished card, and an "Elapsed …" line while the
 * command runs. The duration is read from the result message, which carries it in the live
 * stream and in a reloaded history alike; the host's pre-render is not used because a reload
 * drops it. Nothing is added for a result that recorded no duration.
 */
function registerBashDurationRenderer(): void {
  const stock = getToolRenderer("bash");
  if (!stock || durationRenderers.has(stock)) return;
  const wrapped = {
    render(toolName: string, params: any, result: any, isStreaming?: boolean, toolCallId?: string) {
      const card = stock.render(toolName, params, result, isStreaming);
      return withToolTimeLine(card, toolTimeLine({ result, isStreaming, toolCallId }));
    },
  };
  durationRenderers.add(wrapped);
  registerToolRenderer("bash", wrapped);
}

/** The TUI's "Took …" line: the duration is written as `formatDuration` writes it. */
const TOOK_LINE = /^Took (?:\d+(?:\.\d+)?s|\d+m \d+s|\d+h \d+m \d+s)$/;

/** True when the last line of a pre-rendered result is the TUI's own "Took …" line. */
function endsWithTook(lines: readonly string[] | undefined): boolean {
  if (!lines) return false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = (lines[i] ?? "").trim();
    if (line !== "") return TOOK_LINE.test(line);
  }
  return false;
}

const defaultToolRenderer = new DefaultRenderer();

/**
 * The `codemode` card. pi-web-ui has no renderer for the tool, so its card is the host's
 * pre-render of the call and the result (`renderPreRenderedFallback`) while the webview has one,
 * and pi-web-ui's default card (the arguments and the result as data) when it has none, as after
 * a reload. The time line is read from the result message, not from the pre-render, so it
 * shows in both; a pre-render that already ends in the TUI's "Took …" line gets no second one.
 * The renderer is registered up front, so `ensurePreRenderedFallback` leaves the name alone;
 * one registered before it is replaced, since this one draws the same pre-render.
 */
const codemodeRenderer = {
  render(toolName: string, params: any, result: any, isStreaming?: boolean, toolCallId?: string) {
    const cached = preRenderedFor(toolName, params, result);
    const card =
      cached && (cached.call || cached.result)
        ? renderPreRenderedFallback(toolName, params, result, isStreaming)
        : defaultToolRenderer.render(toolName, params, result, isStreaming);
    return withToolTimeLine(
      card,
      toolTimeLine({ result, isStreaming, toolCallId, skipTook: endsWithTook(cached?.result) }),
    );
  },
};

function registerCodemodeRenderer(): void {
  if (getToolRenderer("codemode") === codemodeRenderer) return;
  registerToolRenderer("codemode", codemodeRenderer);
}

// ── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Unified HTML escaper (S4: former `esc` and `escTree` merged). In addition to
 * `&`, `<`, `>` it also escapes the quote characters `"` and `'`, so the same helper
 * is correct when interpolated into an HTML attribute value, not only element text.
 * This is the one intentional output change of Phase 2 (rendered bytes differ).
 */
export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ── Custom message renderer ────────────────────────────────────────────────

function simpleMarkdown(md: string): string {
  return md
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/~~(.+?)~~/g, "<del>$1</del>")
    .replace(/\n/g, "<br>");
}

function scrollToCompactionSummary(compactionEntryId: string): void {
  const el = [...document.querySelectorAll<HTMLElement>("[data-compaction-summary-id]")].find(
    (candidate) => candidate.dataset.compactionSummaryId === compactionEntryId,
  );
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.setAttribute("open", "");
  }
}

/**
 * Register the custom / compactionSummary / branchSummary message renderers.
 * Called explicitly from the entry bootstrap (was a bare module-load side effect).
 */
export function registerRenderers(): void {
  registerBashDurationRenderer();
  registerCodemodeRenderer();
  registerMessageRenderer("custom" as any, {
    render(msg: any) {
      // Pre-rendered extension Component output (best-effort TUI rendering)
      if (msg.preRendered && Array.isArray(msg.preRendered) && msg.preRendered.length > 0) {
        return html`<pre style="margin:0 16px;padding:8px;font-family:var(--vscode-editor-font-family,monospace);font-size:var(--vscode-editor-font-size,13px);line-height:1.4;white-space:pre;overflow-x:auto;">${msg.preRendered.join("\n")}</pre>`;
      }
      if (
        !msg.display ||
        (!msg.content &&
          msg.customType !== "compactionMarker" &&
          msg.customType !== "branchPoint" &&
          msg.customType !== "skill-invocation" &&
          msg.customType !== "skill-fork-result" &&
          msg.customType !== "browser-access-files")
      )
        return html``;
      if (msg.customType === "browser-access-files") return renderFilesCard(msg as FilesCardItem);
      if (msg.customType === "notice") {
        return html`<div
          style="margin:8px 16px;padding:6px 12px;border-left:3px solid oklch(0.75 0.18 65);border-radius:4px;background:var(--muted, oklch(0.18 0 0));font-size:12px;opacity:0.9;white-space:pre-wrap;"
        >${String(msg.content)}</div>`;
      }
      if (msg.customType === "transcriptNotice") {
        // One line derived from session entries (the `notices.*` settings): `warning` has the
        // orange rule of `notice`, `dim` is plain muted text.
        const rule =
          msg.tone === "dim"
            ? ""
            : "padding:6px 12px;border-left:3px solid oklch(0.75 0.18 65);background:var(--muted, oklch(0.18 0 0));";
        const tone = msg.tone === "dim" ? "opacity:0.6;" : "opacity:0.9;";
        return html`<div
          data-transcript-notice=${String(msg.noticeKind ?? "")}
          style="margin:8px 16px;${rule}border-radius:4px;font-size:12px;${tone}white-space:pre-wrap;"
        >${String(msg.content)}</div>`;
      }
      if (msg.customType === "compactionMarker") {
        const tokensBefore = (msg as any).tokensBefore;
        const compactionEntryId =
          typeof msg.compactionEntryId === "string" && msg.compactionEntryId.length > 0
            ? msg.compactionEntryId
            : undefined;
        const beforeStr = tokensBefore
          ? ` (${Math.round(tokensBefore / 100) / 10}k tokens compacted)`
          : "";
        return html`<div
          @click=${
            compactionEntryId ? () => scrollToCompactionSummary(compactionEntryId) : undefined
          }
          style="margin:8px 16px;padding:6px 12px;border:1px dashed var(--border, oklch(0.3 0 0));border-radius:6px;background:var(--muted, oklch(0.18 0 0));font-size:12px;cursor:${compactionEntryId ? "pointer" : "default"};opacity:0.75;"
        >
          ↑ Compaction occurred${beforeStr}${compactionEntryId ? " — click to view summary" : ""}
        </div>`;
      }
      if (msg.customType === "branchPoint") {
        const shown = typeof msg.index === "number" ? String(msg.index) : "\u2013";
        const count = `${shown}/${msg.total}`;
        const button = (target: unknown, label: string, title: string) =>
          html`<button type="button" title=${title} data-pi-branch-go=${ifDefined(typeof target === "string" ? target : undefined)}>${label}</button>`;
        return html`<div data-pi-branch-row style="margin:8px 16px;padding:6px 12px;border:1px dashed var(--border, oklch(0.3 0 0));border-radius:6px;background:var(--muted, oklch(0.18 0 0));font-size:12px;">
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;">
            <span data-pi-branch-nav>
              ${button(msg.prevId, "\u2039", "Previous branch")}
              ${
                typeof msg.currentId === "string"
                  ? button(msg.currentId, count, "Back to this branch")
                  : html`<span>${count}</span>`
              }
              ${button(msg.nextId, "\u203A", "Next branch")}
            </span>
            ${
              typeof msg.preview === "string" && msg.preview
                ? html`<span style="opacity:0.85;">${msg.preview}</span>`
                : html``
            }
            <span style="opacity:0.7;">A message sent now starts a new branch here.</span>
          </div>
        </div>`;
      }
      if (msg.customType === "checkpoint_restored") {
        const body = String(msg.content ?? "");
        return html`<div
          style="margin:8px 16px;padding:6px 12px;border-left:3px solid oklch(0.65 0.18 145);border-radius:4px;background:var(--muted, oklch(0.18 0 0));font-size:12px;opacity:0.9;white-space:pre-wrap;font-family:ui-monospace,Menlo,Consolas,monospace;"
        >${body}</div>`;
      }
      if (msg.customType === "skill-invocation") {
        const hasPrompt = msg.prompt && msg.prompt.trim();
        return html`
          <details style="margin:8px 16px;padding:6px 12px;border-radius:6px;background:var(--muted, oklch(0.18 0 0));border:1px solid var(--border, oklch(0.3 0 0));font-size:13px;">
            <summary style="cursor:pointer;font-weight:500;opacity:0.9;">
              ◆ Skill: ${msg.skillName}
            </summary>
            ${
              hasPrompt
                ? html`<div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--border, oklch(0.3 0 0));font-size:12px;opacity:0.75;white-space:pre-wrap;">${msg.prompt}</div>`
                : html``
            }
          </details>
        `;
      }
      if (msg.customType === "skill-fork-result") {
        const hasContent = msg.content && msg.content.trim();
        return html`
          <details style="margin:8px 16px;padding:6px 12px;border-radius:6px;background:var(--muted, oklch(0.18 0 0));border:1px solid var(--border, oklch(0.3 0 0));font-size:13px;">
            <summary style="cursor:pointer;font-weight:500;opacity:0.9;">
              ◆ Skill (fork): ${msg.skillName}${msg.args ? html` <span style="opacity:0.5;font-weight:normal;">${msg.args}</span>` : html``}
            </summary>
            ${
              hasContent
                ? html`<div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--border, oklch(0.3 0 0));font-size:12px;opacity:0.75;white-space:pre-wrap;">${msg.content}</div>`
                : html``
            }
          </details>
        `;
      }
      if (msg.customType === "subagent-result") {
        const hasContent = msg.content && msg.content.trim();
        return html`
          <details style="margin:8px 16px;padding:6px 12px;border-radius:6px;background:var(--muted, oklch(0.18 0 0));border:1px solid var(--border, oklch(0.3 0 0));font-size:13px;">
            <summary style="cursor:pointer;font-weight:500;opacity:0.9;">
              ◆ Subagent result${msg.label ? html` <span style="opacity:0.5;font-weight:normal;">${msg.label}</span>` : html``}
            </summary>
            ${
              hasContent
                ? html`<div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--border, oklch(0.3 0 0));font-size:12px;opacity:0.75;white-space:pre-wrap;">${msg.content}</div>`
                : html``
            }
          </details>
        `;
      }
      if (typeof msg.customType === "string" && msg.customType.startsWith("todolist-")) {
        // Unified rendering for todolist action markers (todolist-refine /
        // -execute / -discard). All three reach the webview as display:true
        // custom_message entries and previously rendered inconsistently: only
        // discard had a dedicated card, refine/execute fell through to the faint
        // generic fallback. One prefix branch renders all three identically.
        // ${String(msg.content)} is auto-escaped by lit (content may embed user
        // refinement text), so no unsafeHTML here.
        return html`<div
          style="margin:8px 16px;padding:6px 12px;border-left:3px solid var(--border, oklch(0.4 0 0));border-radius:4px;background:var(--muted, oklch(0.18 0 0));font-size:12px;opacity:0.85;"
        >
          ${String(msg.content)}
        </div>`;
      }
      return html`<div class="px-4 py-2 text-sm opacity-80">${unsafeHTML(simpleMarkdown(String(msg.content)))}</div>`;
    },
  });

  // A command run by the user (pi's `!` / `!!`, pi-studio's /bash and /bash!), kept in the session as
  // a `bashExecution` message. Without a renderer the list skips the role, so a session made in the
  // CLI showed none of them.
  registerMessageRenderer("bashExecution" as any, {
    render(msg: any) {
      const command = String(msg.command ?? "");
      if (!command) return html``;
      const output = stripAnsiControl(String(msg.output ?? ""));
      const status = msg.cancelled
        ? "cancelled"
        : msg.exitCode === undefined || msg.exitCode === null
          ? ""
          : `exit ${msg.exitCode}`;
      const failed = msg.cancelled || (typeof msg.exitCode === "number" && msg.exitCode !== 0);
      return html`<div
        style="margin:8px 16px;padding:6px 12px;border:1px solid var(--border, oklch(0.3 0 0));border-left:3px solid ${failed ? "oklch(0.65 0.2 25)" : "var(--border, oklch(0.4 0 0))"};border-radius:4px;background:var(--muted, oklch(0.18 0 0));font-size:12px;"
      >
        <div style="font-family:var(--vscode-editor-font-family,monospace);font-weight:600;white-space:pre-wrap;word-break:break-all;">$ ${command}</div>
        ${
          msg.excludeFromContext
            ? html`
                <div style="opacity: 0.6; margin-top: 2px">not sent to the model</div>
              `
            : html``
        }
        ${
          output
            ? html`<pre style="margin:6px 0 0;max-height:320px;overflow:auto;font-family:var(--vscode-editor-font-family,monospace);font-size:var(--vscode-editor-font-size,12px);white-space:pre-wrap;word-break:break-all;">${output}</pre>`
            : html``
        }
        ${
          status || msg.truncated
            ? html`<div style="opacity:0.7;margin-top:6px;">${status}${
                msg.truncated
                  ? html`${status ? " · " : ""}truncated${
                      msg.fullOutputPath
                        ? html` (full output: ${msg.fullOutputPath})`
                        : msg.fullOutputError
                          ? html` (could not save the full output: ${msg.fullOutputError})`
                          : html``
                    }`
                  : html``
              }</div>`
            : html``
        }
      </div>`;
    },
  });

  registerMessageRenderer("compactionSummary" as any, {
    render(msg: any) {
      const tokensBefore = msg.tokensBefore;
      const compactionEntryId =
        typeof msg.compactionEntryId === "string" && msg.compactionEntryId.length > 0
          ? msg.compactionEntryId
          : "";
      const beforeStr = tokensBefore
        ? ` (${Math.round(tokensBefore / 100) / 10}k tokens compacted)`
        : "";
      return html`
        <details
          data-compaction-summary-id=${compactionEntryId}
          style="margin:8px 16px;padding:8px 12px;border:1px solid var(--border, oklch(0.3 0 0));border-radius:6px;background:var(--muted, oklch(0.18 0 0));font-size:13px;"
        >
          <summary style="cursor:pointer;font-weight:500;opacity:0.85;">
            Compaction summary${beforeStr}
          </summary>
          <div style="margin-top:8px;opacity:0.85;">
            ${unsafeHTML(simpleMarkdown(String(msg.summary ?? "")))}
          </div>
        </details>
      `;
    },
  });

  registerMessageRenderer("branchSummary" as any, {
    render(msg: any) {
      return html`
        <details
          style="margin:8px 16px;padding:8px 12px;border:1px solid var(--border, oklch(0.3 0 0));border-radius:6px;background:var(--muted, oklch(0.18 0 0));font-size:13px;"
        >
          <summary style="cursor:pointer;font-weight:500;opacity:0.85;">Branch summary</summary>
          <div style="margin-top:8px;opacity:0.85;">
            ${unsafeHTML(simpleMarkdown(String(msg.summary ?? "")))}
          </div>
        </details>
      `;
    },
  });
}
