/**
 * WebView entry point for Pi Studio.
 *
 * Bootstraps pi-web-ui's AgentInterface backed by SessionBridge,
 * adds status bar, overlay pickers, file/command completion, and auth panel.
 */

import { SessionBridge } from "./agent-proxy.ts";
import type {
  ViewBoundMsg,
  ModelEntry,
  ListEntry,
  HostBoundMsg,
  WidgetPlacement,
  CacheWarmingSnapshot,
  CacheHitSnapshot,
  WorktreeDisplay,
} from "./protocol.ts";
import { MODEL_CATALOG_STATUS_TITLES } from "./protocol.ts";

import { AgentInterface, type MessageEditor } from "@gigamori/pi-web-ui";
import {
  setAppStorage,
  AppStorage,
  SettingsStore,
  ProviderKeysStore,
  SessionsStore,
  IndexedDBStorageBackend,
  setMarkdownTransformer,
} from "@gigamori/pi-web-ui";
import "@gigamori/pi-web-ui";
import { registerTodolistRenderer } from "./todolist-renderer.ts";
import {
  dismissAskUser,
  hideAskUserOfOtherSessions,
  initAskUserForms,
  receiveAskUser,
  registerAskUserRenderer,
} from "./ask-user-form.ts";
import { renderAnsi } from "./ansi-render.ts";
import { stripAnsiControl } from "./ansi-strip.ts";
import { isMutatingToolName } from "./mutating-tools.ts";
import {
  OverlayList,
  OverlayConfirm,
  OverlayInput,
  OverlayInfo,
  OverlayFilePreview,
  OverlayDiffView,
  OverlayMarkdownDoc,
  OverlayCustom,
  ExtRegion,
  OverlayTree,
} from "./overlays.ts";
import {
  esc,
  cacheToolPreRendered,
  ensurePreRenderedFallback,
  registerRenderers,
  setDisplayedSession,
  getDisplayedSession,
  consumeDisplayedSessionChanged,
  pruneToolCaches,
  setFileLinkSettings,
} from "./renderers.ts";
import { injectNestedCalls, onNestedCallsChanged } from "./nested-calls.ts";
import { TabsController, type ViewToggles } from "./tabs.ts";
import { WaitingNotice } from "./waiting-notice.ts";
import { JumpNav, jumpKeyAction } from "./jump-nav.ts";
import { AuthPanel } from "./auth-panel.ts";
import { ToolsPanel } from "./tools-panel.ts";
import { ProvidersPanel } from "./providers-panel.ts";
import { SettingsPanel } from "./settings-panel.ts";
import { getDistinctModelName } from "./model-distinct-name.ts";
import { modelMatchesQuery } from "./model-match.ts";
import { itemMatchesQuery } from "./item-match.ts";
import { SteerUi } from "./steer.ts";
import { QueueChips } from "./queue-chips.ts";
import {
  PAGE_CONNECTION_EVENT,
  PAGE_CONNECTION_GLOBAL,
  WriteLockView,
  type WriteLockMsg,
  type WriteRefusedMsg,
} from "./write-lock-view.ts";
import { Completions, setInputPreservingAttachments } from "./completion.ts";
import { installExternalLinkClick } from "./external-url.ts";
import { installIosClipboardWorkaround } from "./ios-clipboard.ts";
import {
  fileLinkAction,
  openFileDownload,
  resolveFileLinkClick,
  resolveMarkdownLinkClick,
  type FileLinkClick,
} from "./file-link-click.ts";
import { installLinkify } from "./linkify.ts";
import { installLinkTargets, readShowLinkUrls, setLinkTargetsShown } from "./link-targets.ts";
import type { DetectPathsOptions } from "./path-detect.ts";
import { installMessageSearch, type MessageSearchController } from "./message-search.ts";
import { applyThinkingVisibility, readHideThinking } from "./thinking-visibility.ts";
import {
  DEFAULT_MERMAID_SETTINGS,
  type MermaidSettings,
  createMermaidTransformer,
  readMermaidSettings,
} from "./mermaid-transform.ts";
import { createMermaidColumnMeter, rerenderTranscript } from "./mermaid-columns.ts";
import { installMermaidRowStyles } from "./mermaid-ansi.ts";
import { markdownOverrides, withMarkdownOverrides } from "./markdown-overrides.ts";
import { describeCacheWarming } from "./cache-warming-label.ts";
import { describeCacheHit } from "./cache-hit-label.ts";
import { buildPrefixString, joinPrefixBody, splitPrefixBody } from "./composer-prefix.ts";
import { ComposerState, type ComposerGates } from "./composer-state.ts";

export { buildPrefixString, setInputPreservingAttachments, splitPrefixBody };

/** What counts as a file path on a Restricted access page, in the text and in tool cards. */
const RESTRICTED_PATH_DETECTION: DetectPathsOptions = { broad: true };

declare function acquireVsCodeApi(): {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(s: unknown): void;
};

/**
 * Write this face's own tabId into the WebviewPanel serializer state (A3, §5.2).
 * Editor faces call this once at startup with their fixed tabId (`window.__PI_TAB_ID__`,
 * webview-html.ts); the sidebar face (tabId `""`, no tab of its own) does not call
 * `setState` at all — there is nothing for a serializer to restore it from.
 */
export function seedSurfaceState(api: { setState(s: unknown): void }, tabId: string): void {
  if (!tabId) return;
  api.setState({ v: 1, tabId });
}

// Events that should trigger an AgentInterface re-render (used by processMessage).
const RERENDER_KINDS = new Set([
  "snapshot",
  "history",
  "run_start",
  "run_end",
  "chunk_start",
  "chunk_delta",
  "chunk_end",
  "tool_begin",
  "tool_delta",
  "tool_done",
  "fault",
  "notice",
  "files_card",
  // Its handler clears the streaming state, which the input box reads only when the view draws: a
  // draw between the send and this answer (a notice that came first) would leave it sending.
  "composer_rejected",
]);

// ── Message dispatch (P4 §6): MsgBus + kind classification + pipeline ────────
// The former monolithic `window.addEventListener("message", …)` is split into a
// kind→handler MsgBus (registered in main()) plus this pure, testable pipeline.

export type MsgHandler = (msg: ViewBoundMsg) => void;

/** kind→handler registry; multiple handlers per kind run in registration order. */
export class MsgBus {
  private readonly handlers = new Map<string, MsgHandler[]>();
  register(kind: ViewBoundMsg["kind"], fn: MsgHandler): void {
    const arr = this.handlers.get(kind);
    if (arr) arr.push(fn);
    else this.handlers.set(kind, [fn]);
  }
  has(kind: string): boolean {
    return this.handlers.has(kind);
  }
  kinds(): string[] {
    return [...this.handlers.keys()];
  }
  dispatch(msg: ViewBoundMsg): void {
    const arr = this.handlers.get(msg.kind);
    if (!arr) return;
    for (const fn of arr) fn(msg);
  }
}

/** Which layer owns a ViewBoundMsg kind. */
export type KindOwner =
  | "entry"
  | "tabs"
  | "auth"
  | "tools"
  | "providers"
  | "settings"
  | "completion"
  | "bridge-only";

/**
 * Exhaustive owner for every ViewBoundMsg kind (mirrors src/ui-routing.ts). The
 * `satisfies Record<ViewBoundMsg["kind"], KindOwner>` forces a classification for
 * each new protocol kind at compile time. "entry" kinds are handled by main()'s
 * MsgBus registrations, except tool_begin/tool_done which the processMessage cache
 * pre-stage owns; "bridge-only" kinds are consumed solely by SessionBridge.dispatch.
 */
export const KIND_OWNER = {
  run_start: "entry",
  run_end: "entry",
  turn_done: "bridge-only",
  fault: "entry",
  snapshot: "entry",
  history: "entry",
  session_up: "entry",
  tool_begin: "entry",
  tool_done: "entry",
  confirm: "entry",
  input: "entry",
  ask_user: "entry",
  info: "entry",
  markdown_doc: "entry",
  file_preview: "entry",
  diff_view: "entry",
  dismiss_dialog: "entry",
  relay_key: "entry",
  model_catalog: "entry",
  item_list: "entry",
  project_list: "entry",
  project_created: "entry",
  composer_transition: "entry",
  composer_rejected: "entry",
  write_lock: "entry",
  write_refused: "entry",
  ui_config: "entry",
  inject_text: "entry",
  tree_data: "entry",
  tree_refresh: "entry",
  tree_navigate_result: "entry",
  show_branch_summary: "entry",
  tree_summary_progress: "entry",
  tree_summary_complete: "entry",
  tree_summary_cancelled: "entry",
  tree_summary_failed: "entry",
  tree_label_updated: "entry",
  tree_close: "entry",
  ext_status: "entry",
  ext_working_message: "entry",
  ext_widget: "entry",
  ext_custom_open: "entry",
  ext_custom_update: "entry",
  ext_custom_close: "entry",
  ext_header: "entry",
  ext_footer: "entry",
  ext_editor_component: "entry",
  system_prompt: "entry",
  tabs: "tabs",
  session_statuses: "tabs",
  session_bindings: "tabs",
  save_tab_view: "tabs",
  auth_providers: "auth",
  oauth_browser: "auth",
  auth_done: "auth",
  tool_list: "tools",
  providers_list: "providers",
  models_dev_catalog: "providers",
  models_dev_models: "providers",
  models_dev_preview: "providers",
  models_dev_result: "providers",
  settings_state: "settings",
  settings_write_result: "settings",
  model_thinking_state: "settings",
  model_thinking_result: "settings",
  decision_server_check_result: "settings",
  cmd_catalog: "completion",
  open_cmd_menu: "completion",
  file_results: "completion",
  cmd_arg_results: "completion",
  queue_state: "entry",
  compose_request: "entry",
  turn_begin: "bridge-only",
  chunk_start: "bridge-only",
  chunk_delta: "bridge-only",
  chunk_end: "bridge-only",
  tool_delta: "bridge-only",
  tool_checkpoint_map: "bridge-only",
  notice: "bridge-only",
  files_card: "bridge-only",
} as const satisfies Record<ViewBoundMsg["kind"], KindOwner>;

/** Kinds handled by the cache pre-stage in processMessage (not the MsgBus). */
export const PRESTAGE_KINDS: ReadonlySet<string> = new Set([
  "tool_begin",
  "tool_delta",
  "tool_done",
]);

/**
 * Kinds consumed by SessionBridge.dispatch (agent-proxy.ts switch cases, verified).
 * Suppresses the S4 "unhandled kind" warning for a kind a bridge already owns.
 */
export const BRIDGE_HANDLED_KINDS: ReadonlySet<string> = new Set([
  "run_start",
  "run_end",
  "turn_begin",
  "turn_done",
  "chunk_start",
  "chunk_delta",
  "chunk_end",
  "tool_begin",
  "tool_delta",
  "tool_done",
  "snapshot",
  "history",
  "tool_checkpoint_map",
  "cmd_catalog",
  "fault",
  "notice",
  "files_card",
  "session_up",
  "system_prompt",
]);

/** Kinds that MUST be registered on the MsgBus (owner ≠ bridge-only, minus pre-stage). */
export const EXPECTED_HANDLED_KINDS: ReadonlySet<string> = new Set(
  (Object.keys(KIND_OWNER) as (keyof typeof KIND_OWNER)[]).filter(
    (k) => KIND_OWNER[k] !== "bridge-only" && !PRESTAGE_KINDS.has(k),
  ),
);

export interface PipelineDeps {
  bus: MsgBus;
  bridgeDispatch: (msg: ViewBoundMsg) => void;
  requestUpdate: () => void;
  cacheToolPreRendered: (msg: ViewBoundMsg) => void;
  ensurePreRenderedFallback: (toolName: string) => void;
  onUnhandled: (kind: string) => void;
}

/**
 * The window "message" pipeline (P4 §6.1), pure for unit testing. Fixed order:
 * (1) kind guard, (2) renderers cache pre-stage for tool_begin/tool_delta/tool_done, (3)
 * bridge.dispatch for every kind, (4) MsgBus per-kind handlers, (5) requestUpdate
 * for RERENDER_KINDS (an async schedule, so its position after step 4 is equivalent
 * to the pre-split code), (6) S4 warn when neither the bus nor a bridge handles it.
 */
export function processMessage(msg: ViewBoundMsg | undefined, deps: PipelineDeps): void {
  if (!msg || typeof msg.kind !== "string") return;
  if (msg.kind === "tool_begin" || msg.kind === "tool_delta" || msg.kind === "tool_done") {
    deps.cacheToolPreRendered(msg);
    if ((msg as any).preRenderedCall || (msg as any).preRenderedResult) {
      deps.ensurePreRenderedFallback((msg as any).tool);
    }
  }
  deps.bridgeDispatch(msg);
  deps.bus.dispatch(msg);
  if (RERENDER_KINDS.has(msg.kind)) deps.requestUpdate();
  if (!deps.bus.has(msg.kind) && !BRIDGE_HANDLED_KINDS.has(msg.kind)) deps.onUnhandled(msg.kind);
}

/**
 * Startup invariant: every kind classified as a MsgBus owner is actually registered
 * and no bridge-only/pre-stage kind leaked in. Throws on drift, complementing the
 * compile-time `satisfies` so a new protocol kind cannot silently go unhandled.
 */
export function assertBusCoverage(bus: MsgBus): void {
  const registered = new Set(bus.kinds());
  const missing = [...EXPECTED_HANDLED_KINDS].filter((k) => !registered.has(k));
  const unexpected = [...registered].filter((k) => !EXPECTED_HANDLED_KINDS.has(k));
  if (missing.length || unexpected.length) {
    throw new Error(
      `[pi-studio] MsgBus coverage drift — missing: [${missing.join(", ")}], unexpected: [${unexpected.join(", ")}]`,
    );
  }
}

// ── Pure data constants (DOM attribute markers used by the builders/injectors) ──
const DIFF_BUTTON_ATTR = "data-pi-diff-for";
const COPY_ICON_ATTR = "data-pi-copy";
const EDIT_ACTIVE_ATTR = "data-pi-editing";
const BRANCH_ICON_ATTR = "data-pi-branch";
const BRANCH_NAV_ATTR = "data-pi-branch-nav";

// The branch switch (timeline ‹ n/m ›): a switch was sent and neither its history nor its failure
// has come back, and whether a compaction is running (the snapshot's `compacting`).
let branchSwitchPending = false;
let branchCompacting = false;

// ── Module-scope singletons (P4 §6.3: assigned in main() / the DOM builders; no
//    top-level side effects. Declaring them here lets the DOM builder functions be
//    top-level so tsgo can flag any init-order/TDZ contract break in main()). ──

// Host/bridge/shell singletons (assigned in main()).
let host: ReturnType<typeof acquireVsCodeApi>;
let bridge: SessionBridge;
let root: HTMLElement;
let ui: AgentInterface;
// The Ctrl+F search over `ui` (assigned in main()); the Simple mode button asks it to recount.
let messageSearch: MessageSearchController | undefined;

// Overlays (assigned in main() step 5).
let overlayConfirm: OverlayConfirm;
let overlayInput: OverlayInput;
let overlayInfo: OverlayInfo;
let overlayPreview: OverlayFilePreview;
let overlayDiff: OverlayDiffView;
let overlayMarkdownDoc: OverlayMarkdownDoc;
let overlayTree: OverlayTree;
let overlayCustom: OverlayCustom;
let extHeader: ExtRegion;
let extFooter: ExtRegion;
let extEditorRegion: ExtRegion;

// Feature modules (P3 split; assigned in main() step 8).
let completions: Completions;
let steer: SteerUi;
let queueChips: QueueChips;
let tabs: TabsController;
/** The line naming another session waiting for an answer: faces with no tab strip only. */
let waitingNotice: WaitingNotice | undefined;
/** Restricted access only (write-lock-view.ts): the write lock as this page shows it. */
let writeLockView: WriteLockView | undefined;
/** Whether this is a page of Restricted access (page.ts bakes `__PI_PAGE_HOST__`). Set in main(). */
let restrictedPage = false;
/** Restricted access: the path the page's downloads are under (page.ts bakes `__PI_FILES_PATH__`). */
let restrictedFilesPath: string | undefined;
let jumpNav: JumpNav;
let authPanel: AuthPanel;
let toolsPanel: ToolsPanel;
let providersPanel: ProvidersPanel;
let settingsPanel: SettingsPanel;

// Transcript mermaid settings, from `ui_config` (defaults until it arrives).
let mermaidSettings: MermaidSettings = readMermaidSettings(DEFAULT_MERMAID_SETTINGS);

// Status bar.
let bar: HTMLDivElement;
let barLeft: HTMLSpanElement;
let barPath: HTMLSpanElement;
let barBranch: HTMLSpanElement;
let barWorktree: HTMLSpanElement;
/** The session the status bar shows (from the last snapshot), to look its binding up in `session_bindings`. */
let statusBarSessionId: string | undefined;
let barRight: HTMLSpanElement;
let barRouted: HTMLSpanElement;
let barCache: HTMLSpanElement;
let barHit: HTMLSpanElement;
let cacheWarmingSnapshot: CacheWarmingSnapshot | undefined;
let cacheWarmingReceivedAt = 0;
let cacheWarmingTimer: ReturnType<typeof setInterval> | undefined;
let cacheHitSnapshot: CacheHitSnapshot | undefined;

// Git checkpoint bar.
let checkpointRow: HTMLDivElement;
let checkpointButton: HTMLButtonElement;
let checkpointCount: HTMLSpanElement;

// Todolist status bar.
let todolistRow: HTMLDivElement;
let todolistLabel: HTMLSpanElement;
let todolistStatus: HTMLSpanElement;
let todolistStepsContainer: HTMLDivElement;

// Extension status row / widget container.
let extStatusRow: HTMLDivElement;
let extWidgetContainer: HTMLDivElement;
let extWidgetAboveContainer: HTMLDivElement;
const extStatusEntries = new Map<string, string>();

// System prompt panel (collapsible).
let systemPromptPanel: HTMLDivElement;
let systemPromptToggle: HTMLButtonElement;
let spResizeHandle: HTMLDivElement;
let systemPromptTextarea: HTMLTextAreaElement;
let spWrapper: HTMLDivElement;

// Toolbar buttons.
let fileBtn: HTMLButtonElement;
let cmdBtnWrap: HTMLDivElement;
let cmdBtn: HTMLButtonElement;
let treeBtn: HTMLButtonElement;
let dashboardBtn: HTMLButtonElement;
let simpleModeBtn: HTMLButtonElement;
let moveLocationBtn: HTMLButtonElement | undefined;
let openBrowserBtn: HTMLButtonElement | undefined;
let copyPowerUrlBtn: HTMLButtonElement | undefined;
let copySessionIdBtn: HTMLButtonElement;
let browserSessionsBtn: HTMLButtonElement;
let browserCloseTabBtn: HTMLButtonElement;
let closeSessionBtn: HTMLButtonElement | undefined;

// Mode select + role button.
let modeSelect: HTMLSelectElement;
let roleBtn: HTMLButtonElement;

// Project selector / context row.
let contextRow: HTMLDivElement;
let projectSelect: HTMLSelectElement;
let projectExploreBtn: HTMLButtonElement;
let projectCreateBtn: HTMLButtonElement;

// Copy buttons bar.
let copyBar: HTMLDivElement;
let btnCopyLast: HTMLButtonElement;
let btnCopyAll: HTMLButtonElement;
let btnCopyTurn: HTMLButtonElement;
let activityLabel: HTMLSpanElement;

// Model picker + generic item picker.
let modelPicker: OverlayList<ModelEntry>;
let itemPicker: OverlayList<ListEntry>;

// Message-editor resize handle.
let resizeHandle: HTMLDivElement;

// Observers + dispatch bus (assigned in main() steps 9/11).
let diffObserver: MutationObserver;
let domWatch: MutationObserver;
let msgObserver: MutationObserver;
let bus: MsgBus;

// ── Module-scope mutable state (formerly main()-local singletons) ──
let diffInjectionScheduled = false;
let statusBarMultiRoot = false;
let rawActivityBase = "";
let extWorkingMessage: string | undefined;
let systemPromptExpanded = false;
let systemPromptDebounce: ReturnType<typeof setTimeout> | undefined;
let todolistStepsExpanded = false;
let simpleMode = false;
// What Simple Mode starts as, and what a tab with no saved view state gets: on for a browser
// page (page.ts bakes `__PI_DEFAULT_SIMPLE_MODE__`), off for the VS Code faces. Set in main().
let defaultSimpleMode = false;
const composer = new ComposerState();
let composingInput = false;
let pendingComposerWrite: string | undefined;
/** The reason of the last accepted `composer_transition`, until the snapshot that binds its target reads it. */
let transitionReason: "owner-change" | "regenerate" | undefined;
/** Whether a `history` has been handled since the last accepted transition or resync. */
let historySinceTransition = false;
/** An attachment action was dropped or refused at a session switch, and the chat has not said so yet. */
let discardNoticeOwed = false;
const transitionGuarded = new WeakSet<Element>();
const DISCARD_NOTICE =
  "Not attached: the chat changed sessions while a file was being attached. Attach it again.";
let projectCreation: { sessionId: string; requestId: string; revision: number } | undefined;
const rejectedComposers = new Map<string, { requestId: string; reason: string }>();
/** The shown session whose rejection the error banner tells, if it tells one. */
let bannerRejects: string | undefined;
/** Whether taskflow is on (ui_config). Off until told: project_list can arrive first. */
let taskflowEnabled = false;
/** Whether the mode selector is shown (ui_config's enableRoleMode). Hidden until told. */
let modeSelectShown = false;
let activeModelId: string | undefined;
let modelRequestId = "";
let gpickerId = "";
/**
 * The session that owns each open host dialog (the `sessionId` of its `confirm` / `input` /
 * `item_list`), `""` when none does. A dialog is shown only while this face shows its session.
 */
const dialogSessions = { confirm: "", input: "", list: "" };
let resizeTimer: ReturnType<typeof setTimeout> | undefined;

// ── Helpers ─────────────────────────────────────────────────────────────────
// esc() (unified with the former escTree, plus quote escaping) lives in
// renderers.ts and is imported at the top of this file. Pre-rendered tool-output
// cache, TOOL_META, stableKey, cacheToolPreRendered and ensurePreRenderedFallback
// also moved to renderers.ts (fix-design §6 Phase 2); the entry calls
// cacheToolPreRendered / ensurePreRenderedFallback from the message pipeline.

function makeRow(left: string, right: string, bold = false): HTMLElement {
  const el = document.createElement("div");
  el.style.cssText =
    "padding:6px 12px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:8px;";
  el.innerHTML =
    `<span style="color:var(--foreground, oklch(0.9 0 0));font-size:13px;font-weight:${bold ? "600" : "400"};white-space:nowrap">${esc(left)}</span>` +
    `<span style="color:var(--muted-foreground, oklch(0.55 0 0));font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(right)}</span>`;
  return el;
}

// ── Storage ─────────────────────────────────────────────────────────────────

function initStorage(): void {
  const stores = [new SettingsStore(), new ProviderKeysStore(), new SessionsStore()] as const;
  const backend = new IndexedDBStorageBackend({
    dbName: "pi-studio",
    version: 1,
    stores: [
      stores[0].getConfig(),
      stores[1].getConfig(),
      stores[2].getConfig(),
      SessionsStore.getMetadataConfig(),
    ],
  });
  for (const s of stores) s.setBackend(backend);
  setAppStorage(new AppStorage(stores[0], stores[1], stores[2], undefined as any, backend));
}

// ── ISSUE-005: diff button injection on mutating toolResult bubbles ────────

function parseToolArgs(raw: unknown): unknown {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  return raw;
}

function getMutatingArgPath(toolCall: any): string | undefined {
  if (!toolCall) return undefined;
  if (!isMutatingToolName(toolCall.name)) return undefined;
  const args = parseToolArgs(toolCall.arguments);
  if (args && typeof args === "object" && typeof (args as any).path === "string") {
    return (args as any).path as string;
  }
  return undefined;
}

function injectDiffButtonsAll(): void {
  const map = bridge.toolCheckpointMap;
  const toolMessages = document.querySelectorAll<HTMLElement>("tool-message");
  for (const tm of toolMessages) {
    const toolCall = (tm as any).toolCall;
    const toolCallId =
      toolCall && typeof toolCall.id === "string" ? (toolCall.id as string) : undefined;
    const argPath = getMutatingArgPath(toolCall);
    const checkpointId = toolCallId ? map[toolCallId] : undefined;

    let existing: HTMLElement | null = null;
    let n = tm.nextElementSibling;
    while (n) {
      if ((n as HTMLElement).getAttribute?.(DIFF_BUTTON_ATTR) === toolCallId) {
        existing = n as HTMLElement;
        break;
      }
      if ((n as HTMLElement).tagName?.toLowerCase() === "tool-message") break;
      n = n.nextElementSibling;
    }

    if (!checkpointId || !argPath || !toolCallId) {
      if (existing) existing.remove();
      continue;
    }

    if (existing && existing.dataset.piDiffPath === argPath) continue;
    if (existing) existing.remove();

    const btn = document.createElement("button");
    btn.setAttribute(DIFF_BUTTON_ATTR, toolCallId);
    btn.dataset.piDiffPath = argPath;
    btn.textContent = "\u{1F4C4} Show diff";
    btn.title = `Show diff for ${argPath}`;
    btn.style.cssText =
      "margin:4px 0 8px 16px;padding:2px 8px;font-size:11px;line-height:1.4;border:1px solid var(--border, oklch(0.3 0 0));border-radius:4px;background:transparent;color:var(--muted-foreground, oklch(0.55 0 0));cursor:pointer;display:inline-block;";
    btn.addEventListener("click", () => {
      host.postMessage({
        kind: "checkpoint_show_diff",
        id: checkpointId,
        path: argPath,
      });
    });
    tm.parentElement?.insertBefore(btn, tm.nextSibling);
  }
}

// Rows of the calls a tool made through ctx.executeTool(), under that tool's card.
function injectNestedCallsAll(): void {
  injectNestedCalls({
    owner: () => getDisplayedSession() ?? "",
    checkpointIdOf: (callId) => bridge.toolCheckpointMap[callId],
    showDiff: (checkpointId, path) =>
      host.postMessage({ kind: "checkpoint_show_diff", id: checkpointId, path }),
  });
}

function scheduleDiffInjection(): void {
  if (diffInjectionScheduled) return;
  diffInjectionScheduled = true;
  requestAnimationFrame(() => {
    diffInjectionScheduled = false;
    injectDiffButtonsAll();
    injectNestedCallsAll();
  });
}

// ── Branch summary injection ────────────────────────────────────────────────

function injectBranchSummary(parentId: string, summary: string, summaryId: string): void {
  // Called from a 200 ms timer: the same teardown case as injectCopyIcons.
  if (typeof document === "undefined") return;
  // Remove existing summary for the same entry (toggle off if already shown)
  const existing = document.querySelector(`[data-branch-summary-id="${summaryId}"]`);
  if (existing) {
    existing.remove();
    return;
  }

  // Find the last message element in the timeline and insert after it
  const msgEls = document.querySelectorAll("user-message, assistant-message");
  if (msgEls.length === 0) return;
  const anchorEl = msgEls[msgEls.length - 1] as HTMLElement;

  // Create collapsible summary element
  const wrapper = document.createElement("div");
  wrapper.dataset.branchSummaryId = summaryId;
  wrapper.style.cssText = "margin:4px 0;padding:0 16px;";

  const header = document.createElement("div");
  header.style.cssText =
    "display:flex;align-items:center;gap:6px;cursor:pointer;padding:6px 10px;border-radius:6px;background:oklch(0.2 0.02 250 / 0.5);border:1px solid oklch(0.3 0.02 250);user-select:none;";

  const arrow = document.createElement("span");
  arrow.textContent = "▶";
  arrow.style.cssText = "font-size:9px;color:oklch(0.6 0.08 250);transition:transform 0.15s;";

  const label = document.createElement("span");
  label.textContent = "Branch Summary";
  label.style.cssText = "font-size:12px;font-weight:500;color:oklch(0.7 0.06 250);";

  header.append(arrow, label);

  const body = document.createElement("div");
  body.style.cssText =
    "display:none;padding:8px 10px;margin-top:4px;border-radius:6px;background:oklch(0.15 0.01 250 / 0.5);color:var(--foreground, oklch(0.85 0 0));font-size:12px;line-height:1.6;white-space:pre-wrap;font-family:var(--vscode-editor-font-family, monospace);max-height:300px;overflow-y:auto;";
  body.textContent = summary;

  let expanded = true;
  const toggle = () => {
    expanded = !expanded;
    body.style.display = expanded ? "block" : "none";
    arrow.style.transform = expanded ? "rotate(90deg)" : "";
  };
  header.addEventListener("click", toggle);
  toggle(); // start expanded

  wrapper.append(header, body);

  // Insert after the anchor message
  anchorEl.after(wrapper);
  wrapper.scrollIntoView({ behavior: "smooth", block: "center" });
}

// ── Error banner ────────────────────────────────────────────────────────────

function showBanner(text: string): void {
  document.getElementById("sdk-restore-composer")?.remove();
  bannerRejects = undefined;
  if (!text) {
    hideBanner();
    return;
  }
  let el = document.getElementById("sdk-error-banner");
  let textEl: HTMLSpanElement;
  if (!el) {
    el = document.createElement("div");
    el.id = "sdk-error-banner";
    el.style.cssText =
      "display:flex;align-items:flex-start;gap:12px;padding:12px 16px;background:oklch(0.25 0.02 30);color:oklch(0.85 0.15 30);font-size:13px;line-height:1.5;border-bottom:1px solid oklch(0.35 0.05 30);flex-shrink:0;";
    textEl = document.createElement("span");
    textEl.id = "sdk-error-banner-text";
    textEl.style.cssText = "flex:1;white-space:pre-wrap;";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Dismiss error");
    closeBtn.textContent = "×";
    closeBtn.style.cssText =
      "flex-shrink:0;background:transparent;border:none;color:inherit;font-size:18px;line-height:1;cursor:pointer;padding:0 4px;";
    closeBtn.addEventListener("click", () => {
      if (bannerRejects) rejectedComposers.delete(bannerRejects);
      document.getElementById("sdk-restore-composer")?.remove();
      hideBanner();
    });
    el.append(textEl, closeBtn);
    root.prepend(el);
  } else {
    textEl = el.querySelector("#sdk-error-banner-text") as HTMLSpanElement;
  }
  textEl.textContent = text;
  el.style.display = "flex";
}

function hideBanner(): void {
  const el = document.getElementById("sdk-error-banner");
  if (el) el.style.display = "none";
}

// ── App shell helpers ────────────────────────────────────────────────────────

function focusMessageInput(): void {
  requestAnimationFrame(() => {
    const ta = ui.querySelector(
      "message-editor .rounded-xl textarea",
    ) as HTMLTextAreaElement | null;
    ta?.focus();
  });
}

// ── Shared editor/scroll getters (DI'd into feature modules) ─────────────────

function getScrollContainer(): HTMLElement | null {
  return ui.scrollContainer;
}

async function whenMessagesRendered(): Promise<void> {
  await ui.updateComplete;
  const list = ui.querySelector("message-list") as
    | (HTMLElement & { updateComplete?: Promise<unknown> })
    | null;
  if (list?.updateComplete) await list.updateComplete;
}

function getInputTextarea(): HTMLTextAreaElement | null {
  return ui.querySelector("message-editor .rounded-xl textarea") as HTMLTextAreaElement | null;
}

// ── View toggles (entry-owned; captured/applied for tabs.ts via DI) ─────────
// The three toggles stay entry-owned because their DOM (system prompt panel /
// todolist row / simpleModeBtn) is entry-owned; tabs.ts only saves/restores them
// through these callbacks (08-design §2.3(a) Option 2).

function captureViewToggles(): ViewToggles {
  return { systemPromptExpanded, todolistStepsExpanded, simpleMode };
}

function applyViewToggles(t: ViewToggles | undefined): void {
  // undefined = no cache → restore defaults (false × 2, defaultSimpleMode). This is the non-rAF part
  // of the former restoreTabState. The TL-4 display gate below is kept verbatim
  // (11-review M4): a bare `display = expanded ? "block" : "none"` would leak the
  // shared singleton todolist DOM across tabs. See docs/architecture.md TL-4.
  systemPromptExpanded = t ? t.systemPromptExpanded : false;
  todolistStepsExpanded = t ? t.todolistStepsExpanded : false;
  simpleMode = t ? t.simpleMode : defaultSimpleMode;
  // Refresh steer UI against the snapshot-driven activity state.
  syncSteer();
  spWrapper.style.display = systemPromptExpanded ? "block" : "none";
  systemPromptTextarea.style.display = systemPromptExpanded ? "block" : "none";
  systemPromptToggle.textContent = (systemPromptExpanded ? "▼" : "▶") + " System Prompt";
  todolistStepsContainer.style.display =
    todolistStepsExpanded &&
    todolistRow.style.display !== "none" &&
    todolistStepsContainer.hasChildNodes()
      ? "block"
      : "none";
  ui.classList.toggle("simple-mode", simpleMode);
  refreshSimpleModeBtn();
}

// ── System prompt panel (collapsible, above main messages) ─────────────────

function buildSystemPromptPanel(): void {
  systemPromptPanel = document.createElement("div");
  systemPromptPanel.className = "system-prompt-panel";
  systemPromptPanel.style.cssText =
    "display:none;border-bottom:1px solid var(--border, oklch(0.25 0 0));font-size:12px;";

  systemPromptToggle = document.createElement("button");
  systemPromptToggle.className = "system-prompt-toggle";
  systemPromptToggle.textContent = "▶ System Prompt";
  systemPromptToggle.style.cssText =
    "display:block;width:100%;text-align:left;background:none;border:none;color:var(--muted-foreground, oklch(0.55 0 0));padding:4px 12px;cursor:pointer;font-size:12px;font-family:inherit;";
  systemPromptPanel.appendChild(systemPromptToggle);

  spResizeHandle = document.createElement("div");
  spResizeHandle.className = "pi-resize-handle";

  systemPromptTextarea = document.createElement("textarea");
  systemPromptTextarea.className = "system-prompt-textarea";
  systemPromptTextarea.style.cssText =
    "display:none;width:100%;height:100px;max-height:300px;resize:none;overflow-y:auto;padding:8px 12px;margin:0;box-sizing:border-box;background:var(--input, oklch(0.15 0 0));color:var(--foreground, oklch(0.9 0 0));border:none;font-family:var(--vscode-editor-font-family, monospace);font-size:calc(var(--vscode-editor-font-size, 13px) * 0.8);line-height:1.4;outline:none;";
  systemPromptTextarea.placeholder = "System prompt (loaded on session start)";

  // Wrap resize handle + textarea in a container so handle sits at textarea top edge
  spWrapper = document.createElement("div");
  spWrapper.style.cssText = "display:none;";
  spWrapper.appendChild(spResizeHandle);
  spWrapper.appendChild(systemPromptTextarea);
  systemPromptPanel.appendChild(spWrapper);

  systemPromptToggle.addEventListener("click", () => {
    systemPromptExpanded = !systemPromptExpanded;
    spWrapper.style.display = systemPromptExpanded ? "block" : "none";
    systemPromptTextarea.style.display = systemPromptExpanded ? "block" : "none";
    systemPromptToggle.textContent = (systemPromptExpanded ? "▼" : "▶") + " System Prompt";
  });

  {
    let spStartY = 0;
    let spStartH = 0;

    const spOnMove = (e: MouseEvent) => {
      const delta = spStartY - e.clientY;
      const newH = Math.max(60, spStartH + delta);
      systemPromptTextarea.style.height = `${newH}px`;
    };

    const spOnUp = () => {
      spResizeHandle.classList.remove("active");
      document.removeEventListener("mousemove", spOnMove);
      document.removeEventListener("mouseup", spOnUp);
    };

    spResizeHandle.addEventListener("mousedown", (e) => {
      if (!systemPromptExpanded) return;
      e.preventDefault();
      spStartY = e.clientY;
      spStartH = systemPromptTextarea.getBoundingClientRect().height;
      spResizeHandle.classList.add("active");
      document.addEventListener("mousemove", spOnMove);
      document.addEventListener("mouseup", spOnUp);
    });
  }

  systemPromptTextarea.addEventListener("input", () => {
    clearTimeout(systemPromptDebounce);
    systemPromptDebounce = setTimeout(() => {
      host.postMessage({ kind: "set_system_prompt", text: systemPromptTextarea.value });
    }, 300);
  });

  // systemPromptPanel is injected inside message-editor via injectToolbar()
}

// ── Status bar ──────────────────────────────────────────────────────────────

/** The status bar text for the physical model a virtual model last routed to; empty when there is none. */
function formatRoutedModel(routed: { provider: string; id: string } | undefined): string {
  return routed ? `→ ${routed.provider}/${routed.id}` : "";
}

function stopCacheWarmingTimer(): void {
  if (cacheWarmingTimer === undefined) return;
  clearInterval(cacheWarmingTimer);
  cacheWarmingTimer = undefined;
}

/**
 * Draw the hit part of the `cache:` phrase. Its separator (`cache: ` or `, `) follows whether the
 * warming label is drawn, so this runs after every redraw of the warming label, including the one
 * its own timer makes when the label drops itself.
 */
function renderCacheHit(): void {
  const hit = describeCacheHit(cacheHitSnapshot, barCache.textContent !== "");
  if (barHit.textContent !== (hit?.text ?? "")) barHit.textContent = hit?.text ?? "";
  if (barHit.title !== (hit?.title ?? "")) barHit.title = hit?.title ?? "";
}

/** Draw the cache warming label from the last snapshot; tick once a second only while it counts down. */
function renderCacheWarming(): void {
  const label = describeCacheWarming(cacheWarmingSnapshot, cacheWarmingReceivedAt, Date.now());
  barCache.textContent = label?.text ?? "";
  barCache.title = label?.title ?? "";
  renderCacheHit();
  if (label?.liveUntil === undefined) {
    stopCacheWarmingTimer();
  } else if (cacheWarmingTimer === undefined) {
    cacheWarmingTimer = setInterval(renderCacheWarming, 1000);
  }
}

/** Hide the label until the next snapshot. A run replaces the schedule the label shows. */
export function clearCacheWarmingLabel(): void {
  setCacheWarming(undefined);
}

function setCacheWarming(snapshot: CacheWarmingSnapshot | undefined): void {
  cacheWarmingSnapshot = snapshot;
  cacheWarmingReceivedAt = Date.now();
  renderCacheWarming();
}

export function buildStatusBar(): HTMLDivElement {
  bar = document.createElement("div");
  bar.id = "sdk-status-bar";
  // Always two rows. Row 1: working folder and branch, the routed model at the right end.
  // Row 2: the `cache:` phrase, the context meter at the right end.
  bar.style.cssText =
    "display:flex;flex-direction:column;align-items:stretch;padding:2px 10px;font-size:11px;color:var(--muted-foreground, oklch(0.55 0 0));background:var(--card, oklch(0.13 0 0));border-top:1px solid var(--border, oklch(0.25 0 0));flex-shrink:0;min-height:36px;";
  const rowCss = "display:flex;align-items:center;gap:8px;min-width:0;min-height:16px;";
  const rowTop = document.createElement("div");
  rowTop.id = "sdk-status-row-top";
  rowTop.style.cssText = rowCss;
  const rowBottom = document.createElement("div");
  rowBottom.id = "sdk-status-row-bottom";
  rowBottom.style.cssText = rowCss;

  // The working folder shrinks first (ellipsis), before the routed model does.
  barLeft = document.createElement("span");
  barLeft.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;";
  // Split into path + branch spans so the path can carry a click affordance for
  // "Switch Primary Root" in multi-root workspaces (spec §4.7). The host owns the
  // logic; the path-span only posts the request.
  barPath = document.createElement("span");
  barBranch = document.createElement("span");
  barLeft.append(barPath, barBranch);
  barPath.addEventListener("click", () => {
    if (statusBarMultiRoot) host.postMessage({ kind: "switch_primary_root" });
  });
  // The model chip is rendered by pi-web-ui and nothing is injected into its row, so the routed
  // model sits at the right end of the first row. It keeps its width and ellipsizes only when its
  // own text does not fit the row (max-width leaves room for the gap); hidden while empty so the
  // gap takes nothing from the working folder.
  barRouted = document.createElement("span");
  barRouted.id = "sdk-routed-model";
  barRouted.style.cssText =
    "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex-shrink:0;max-width:calc(100% - 8px);margin-left:auto;display:none;";
  // The `cache:` phrase is two spans in one shrinkable block, so the phrase ellipsizes as a whole.
  const cachePhrase = document.createElement("span");
  cachePhrase.id = "sdk-cache-phrase";
  cachePhrase.style.cssText =
    "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:0 1 auto;";
  // The prompt cache warming label (cache: warm 4:12). The host sends the schedule; the countdown runs here.
  barCache = document.createElement("span");
  barCache.id = "sdk-cache-warming";
  cacheWarmingSnapshot = undefined;
  cacheHitSnapshot = undefined;
  stopCacheWarmingTimer();
  // The prompt cache hit rate of the latest response (`, hit 97%` after the warming label, else
  // `cache: hit 97%`). Not tied to the warming label's state, only to its separator.
  barHit = document.createElement("span");
  barHit.id = "sdk-cache-hit";
  cachePhrase.append(barCache, barHit);
  // The context meter never shrinks and stays at the right end.
  barRight = document.createElement("span");
  barRight.style.cssText = "white-space:nowrap;flex-shrink:0;margin-left:auto;";

  // The worktree this session is bound to, beside the working folder (which stays the window's
  // folder: pi runs in it). It keeps its width up to a cap, so the folder shrinks first.
  barWorktree = document.createElement("span");
  barWorktree.id = "sdk-worktree";
  barWorktree.style.cssText =
    "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex-shrink:0;max-width:50%;display:none;";
  statusBarSessionId = undefined;
  rowTop.append(barLeft, barWorktree, barRouted);
  rowBottom.append(cachePhrase, barRight);
  bar.append(rowTop, rowBottom);
  return bar;
}

function decorateActivityLabel(base: string): string {
  if (!base) return "";
  let text = base;
  if (extWorkingMessage) text += ` (${extWorkingMessage})`;
  return text;
}

/** Sets the activity text and the same text as its title (the label is clipped with an ellipsis). */
function setActivityText(text: string): void {
  activityLabel.textContent = text;
  if (text) activityLabel.title = text;
  else activityLabel.removeAttribute("title");
}

/**
 * The steer controls and the steer placeholder belong to a page that can write. A viewer's input
 * box is disabled (Restricted access), so a run that goes on under it gives it neither.
 */
function syncSteer(viewer: boolean = writeLockView?.viewer === true): void {
  steer.sync(rawActivityBase !== "" && !viewer);
}

function refreshActivity(kind: string): void {
  const label = activityLabel;
  if (kind === "run_start") {
    rawActivityBase = "● Processing...";
    setActivityText(decorateActivityLabel(rawActivityBase));
    label.style.color = "oklch(0.75 0.15 145)";
  } else if (kind === "run_end" || kind === "fault") {
    rawActivityBase = "";
    setActivityText("");
  }
  syncSteer();
}

/** Draw the worktree span from `display` (`undefined` hides it). */
function renderWorktreeSpan(display: WorktreeDisplay | undefined): void {
  if (!barWorktree) return;
  if (!display) {
    barWorktree.textContent = "";
    barWorktree.title = "";
    barWorktree.style.display = "none";
    return;
  }
  if (display.stopped) {
    barWorktree.textContent = `wt: ${display.name} (not found)`;
  } else {
    const branch = display.branch ? ` (${display.branch})` : "";
    barWorktree.textContent = `wt: ${display.name}${branch} · ${display.redirects} redirected`;
  }
  barWorktree.title = display.root;
  barWorktree.style.display = "";
}

/** A `tabs` or `session_bindings` message: redraw the worktree span for the session shown. */
export function applyWorktreeBindings(
  bindings: Readonly<Record<string, WorktreeDisplay>> | undefined,
): void {
  renderWorktreeSpan(statusBarSessionId ? bindings?.[statusBarSessionId] : undefined);
}

export function refreshStatusBar(snap: any): void {
  statusBarSessionId = typeof snap.sessionId === "string" ? snap.sessionId : undefined;
  renderWorktreeSpan(snap.worktree);
  const cwd = snap.cwd ?? "";
  const branch = snap.branch;
  statusBarMultiRoot = snap.multiRoot === true;
  barPath.textContent = cwd;
  barBranch.textContent = branch ? ` (${branch})` : "";
  if (statusBarMultiRoot) {
    barPath.style.cursor = "pointer";
    barPath.style.textDecoration = "underline dotted";
    barPath.title = "Switch primary root";
  } else {
    barPath.style.cursor = "";
    barPath.style.textDecoration = "";
    barPath.title = "";
  }
  const ctx = snap.context;
  if (ctx) {
    const pct = ctx.percent != null ? ctx.percent.toFixed(1) : "?";
    const win =
      ctx.window >= 1_000_000
        ? (ctx.window / 1_000_000).toFixed(1) + "M"
        : Math.round(ctx.window / 1000) + "K";
    barRight.textContent = `${pct}%/${win}`;
  } else {
    barRight.textContent = "";
  }
  cacheHitSnapshot = snap.cacheHit;
  setCacheWarming(snap.cacheWarming);
  const routed = formatRoutedModel(snap.routedModel);
  barRouted.textContent = routed;
  barRouted.style.display = routed ? "" : "none";
  barRouted.title = routed
    ? `Latest response was routed to ${snap.routedModel.provider}/${snap.routedModel.id}`
    : "";
}

// ── Git Checkpoint bar ──────────────────────────────────────────────────────

export function buildCheckpointBar(): HTMLDivElement {
  checkpointRow = document.createElement("div");
  checkpointRow.id = "sdk-checkpoint-bar";
  checkpointRow.style.cssText =
    "display:none;align-items:center;padding:2px 10px;font-size:11px;color:var(--muted-foreground, oklch(0.55 0 0));background:var(--card, oklch(0.13 0 0));border-top:1px solid var(--border, oklch(0.25 0 0));gap:6px;min-height:20px;";

  checkpointButton = document.createElement("button");
  checkpointButton.id = "sdk-checkpoint-create";
  checkpointButton.type = "button";
  checkpointButton.textContent = "◉ Checkpoint";
  checkpointButton.title = "Create a git checkpoint of the current working tree";
  checkpointButton.style.cssText =
    "margin:0;padding:1px 6px;cursor:pointer;background:transparent;border:1px solid var(--border, oklch(0.25 0 0));color:inherit;border-radius:3px;font-size:11px;flex-shrink:0;white-space:nowrap;";

  // The count shrinks with an ellipsis; the button keeps its width.
  checkpointCount = document.createElement("span");
  checkpointCount.id = "sdk-checkpoint-count";
  checkpointCount.style.cssText =
    "margin-left:auto;white-space:nowrap;font-size:11px;min-width:0;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto;";

  checkpointRow.append(checkpointButton, checkpointCount);

  checkpointButton.addEventListener("click", () => {
    // Label is collected on the host side via inputViaWebView
    // (window.prompt is blocked in VS Code WebView).
    host.postMessage({ kind: "checkpoint_create" });
  });
  return checkpointRow;
}

function refreshCheckpointBar(snap: any): void {
  const list = snap.checkpoints as Array<{ origin: "manual" | "auto" }> | undefined;
  if (!list) {
    checkpointRow.style.display = "none";
    return;
  }
  checkpointRow.style.display = "flex";
  const total = list.length;
  if (total === 0) {
    checkpointCount.textContent = "no checkpoints";
  } else {
    const manual = list.filter((c) => c.origin === "manual").length;
    const auto = total - manual;
    checkpointCount.textContent = `${total} (manual ${manual} / auto ${auto})`;
  }
  hideUnservedControls();
}

/**
 * Restricted access serves none of these (policy.ts, `browserRouteAllowed("restricted", …)`): the
 * tree, the dashboard, the `@` file picker, the role picker, a new project, checkpoints. Its page
 * does not offer them. The editor's own attachment button stays: the host saves those files (main).
 */
function hideUnservedControls(): void {
  if (!restrictedPage) return;
  for (const el of [treeBtn, dashboardBtn, fileBtn, roleBtn, projectCreateBtn, checkpointRow]) {
    if (el) el.style.display = "none";
  }
}

// ── Todolist status bar ───────────────────────────────────────────────────

export function buildTodolist(): HTMLDivElement {
  todolistRow = document.createElement("div");
  todolistRow.id = "sdk-todolist";
  todolistRow.style.cssText =
    "display:none;align-items:center;padding:2px 10px;font-size:11px;color:var(--muted-foreground, oklch(0.55 0 0));background:var(--card, oklch(0.13 0 0));border-top:1px solid var(--border, oklch(0.25 0 0));gap:6px;min-height:20px;";

  todolistLabel = document.createElement("span");
  todolistLabel.textContent = "Todolist";
  todolistLabel.style.cssText = "user-select:none;white-space:nowrap;flex-shrink:0;";

  // The status shrinks with an ellipsis; the label keeps its width.
  todolistStatus = document.createElement("span");
  todolistStatus.id = "sdk-todolist-status";
  todolistStatus.style.cssText =
    "margin-left:auto;white-space:nowrap;font-size:11px;min-width:0;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto;";

  todolistStepsContainer = document.createElement("div");
  todolistStepsContainer.id = "sdk-todolist-steps";
  todolistStepsContainer.style.cssText =
    "display:none;padding:4px 10px 6px;font-size:11px;color:var(--muted-foreground, oklch(0.55 0 0));background:var(--card, oklch(0.13 0 0));border-top:1px solid var(--border, oklch(0.25 0 0));line-height:1.6;";

  todolistRow.append(todolistLabel, todolistStatus);

  todolistStatus.addEventListener("click", () => {
    if (!todolistStepsContainer.hasChildNodes()) return;
    todolistStepsExpanded = !todolistStepsExpanded;
    todolistStepsContainer.style.display = todolistStepsExpanded ? "block" : "none";
    liftItemPickerAboveStatus();
  });
  todolistStatus.style.cursor = "pointer";
  return todolistRow;
}

// ── Extension status row ────────────────────────────────────────────────────
// Multiple ext_status entries (key → text) are stacked as "k: v · k: v" on a
// single line. Hidden when empty.
function buildExtStatusRow(): void {
  extStatusRow = document.createElement("div");
  extStatusRow.id = "sdk-ext-status";
  extStatusRow.style.cssText =
    "display:none;align-items:center;padding:2px 10px;font-size:11px;color:var(--muted-foreground, oklch(0.55 0 0));background:var(--card, oklch(0.13 0 0));border-top:1px solid var(--border, oklch(0.25 0 0));gap:8px;min-height:20px;flex-wrap:wrap;";
}

function refreshExtStatusRow(): void {
  if (extStatusEntries.size === 0) {
    extStatusRow.style.display = "none";
    extStatusRow.textContent = "";
    return;
  }
  extStatusRow.style.display = "flex";
  const parts: string[] = [];
  for (const [key, text] of extStatusEntries) parts.push(`${key}: ${text}`);
  extStatusRow.textContent = parts.join(" · ");
}

// ── Extension widget containers ─────────────────────────────────────────────
// A widget (`ctx.ui.setWidget`) is a block of rows. `aboveEditor` (upstream's default) goes in a
// container injected above the editor card (`injectToolbar`); `belowEditor` in the one under the
// chat (appended to `root`).
const EXT_WIDGET_CONTAINER_CSS =
  "display:none;flex-direction:column;padding:4px 10px;font-size:11px;color:var(--muted-foreground, oklch(0.55 0 0));background:var(--card, oklch(0.13 0 0));border-top:1px solid var(--border, oklch(0.25 0 0));gap:2px;line-height:1.6;";
const EXT_WIDGET_ROW_CSS =
  "margin:0;font-family:var(--vscode-editor-font-family, monospace);font-size:inherit;line-height:1.4;white-space:pre;overflow-x:auto;";

/** The most rows of a widget that are drawn; a longer widget ends in an ellipsis row. */
export const EXT_WIDGET_MAX_ROWS = 8;

export function buildExtWidgetContainer(): HTMLDivElement {
  extWidgetContainer = document.createElement("div");
  extWidgetContainer.id = "sdk-ext-widgets";
  extWidgetContainer.style.cssText = EXT_WIDGET_CONTAINER_CSS;
  return extWidgetContainer;
}

export function buildExtWidgetAboveContainer(): HTMLDivElement {
  extWidgetAboveContainer = document.createElement("div");
  extWidgetAboveContainer.id = "sdk-ext-widgets-above";
  extWidgetAboveContainer.style.cssText = EXT_WIDGET_CONTAINER_CSS;
  return extWidgetAboveContainer;
}

/** The rows of a widget to draw: trailing blank lines are dropped (components pad their output). */
function widgetRows(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && stripAnsiControl(lines[end - 1] ?? "").trim() === "") end--;
  return lines.slice(0, end);
}

export function refreshExtWidget(
  key: string,
  lines: string[] | undefined,
  placement?: WidgetPlacement,
): void {
  const id = `sdk-ext-widget-${key}`;
  const existing = document.getElementById(id);
  const rows = lines === undefined ? [] : widgetRows(lines);
  if (rows.length === 0) {
    existing?.remove();
  } else {
    const node = existing ?? document.createElement("div");
    node.id = id;
    node.title = key;
    const pre = document.createElement("pre");
    pre.style.cssText = EXT_WIDGET_ROW_CSS;
    renderAnsi(pre, rows.slice(0, EXT_WIDGET_MAX_ROWS).join("\n"), { reverse: false });
    if (rows.length > EXT_WIDGET_MAX_ROWS) pre.append(document.createTextNode("\n…"));
    node.replaceChildren(pre);
    const container = placement === "belowEditor" ? extWidgetContainer : extWidgetAboveContainer;
    if (node.parentElement !== container) container.appendChild(node);
  }
  for (const container of [extWidgetContainer, extWidgetAboveContainer]) {
    if (container) container.style.display = container.hasChildNodes() ? "flex" : "none";
  }
}

function liftItemPickerAboveStatus(): void {
  if (!itemPicker.isOpen) return;
  requestAnimationFrame(() => {
    const rowH = todolistRow.style.display !== "none" ? todolistRow.offsetHeight : 0;
    const stepsH =
      todolistStepsContainer.style.display !== "none" ? todolistStepsContainer.offsetHeight : 0;
    itemPicker.el.style.bottom = `${rowH + stepsH}px`;
  });
}

function refreshTodolistStatus(snap: any): void {
  const tp = snap.todolistProgress;
  if (!tp || tp.mode === "off" || tp.total === 0) {
    todolistRow.style.display = "none";
    todolistStepsContainer.style.display = "none";
    todolistStepsContainer.innerHTML = "";
    todolistStepsExpanded = false;
    return;
  }

  todolistRow.style.display = "flex";
  todolistStatus.style.display = "inline";
  todolistStatus.textContent = `${tp.mode} ${tp.completed}/${tp.total} [${tp.origin ?? "none"}] ▸`;

  if (tp.steps?.length) {
    todolistStepsContainer.innerHTML = tp.steps
      .map((s: string, i: number) => {
        const checked = s.startsWith("[x]");
        const text = s.replace(/^\[[ xX]\]\s*/, "");
        const style = checked ? "text-decoration:line-through;opacity:0.6;" : "";
        const mark = checked ? "✓" : "○";
        return `<div style="${style}">${mark} ${i + 1}. ${esc(text)}</div>`;
      })
      .join("");
    if (todolistStepsExpanded) todolistStepsContainer.style.display = "block";
  } else {
    todolistStepsContainer.innerHTML = "";
    todolistStepsContainer.style.display = "none";
    todolistStepsExpanded = false;
  }
}

// ── Toolbar buttons ─────────────────────────────────────────────────────────

function refreshSimpleModeBtn(): void {
  if (simpleMode) {
    simpleModeBtn.style.color = "oklch(0.75 0.15 250)";
    simpleModeBtn.style.background = "oklch(0.75 0.15 250 / 0.12)";
  } else {
    simpleModeBtn.style.color = "var(--muted-foreground, oklch(0.65 0 0))";
    simpleModeBtn.style.background = "none";
  }
}

const DASHBOARD_ICON_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>`;

const HASH_ICON_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/></svg>`;

/**
 * The toolbar button that copies the id of the session this face shows to the clipboard of the
 * device in use. Nothing goes to the host. When the browser refuses the write or has no clipboard
 * (a page over plain http), `showCard` gets the id so that the user copies it by hand.
 */
export function makeCopySessionIdBtn(showCard: (id: string) => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.id = "sdk-copy-session-id-btn";
  btn.title = "Copy session ID";
  btn.setAttribute("aria-label", "Copy session ID");
  btn.style.cssText =
    "background:none;border:none;color:var(--muted-foreground, oklch(0.65 0 0));cursor:pointer;padding:4px;display:none;align-items:center;justify-content:center;border-radius:4px;";
  btn.innerHTML = HASH_ICON_SVG;
  btn.addEventListener("mouseenter", () => {
    btn.style.color = "var(--foreground, oklch(0.9 0 0))";
  });
  btn.addEventListener("mouseleave", () => {
    btn.style.color = "var(--muted-foreground, oklch(0.65 0 0))";
  });
  let restoreTimer: ReturnType<typeof setTimeout> | undefined;
  btn.addEventListener("click", () => {
    const id = getDisplayedSession();
    if (!id) return;
    const copied = () => {
      btn.textContent = "✓";
      clearTimeout(restoreTimer);
      restoreTimer = setTimeout(() => {
        btn.innerHTML = HASH_ICON_SVG;
      }, 1200);
    };
    try {
      navigator.clipboard.writeText(id).then(copied, () => showCard(id));
    } catch {
      showCard(id);
    }
  });
  return btn;
}

/** Shows the copy button while this face has a session's id to copy, hides it otherwise. */
export function syncCopySessionIdBtn(btn: HTMLButtonElement): void {
  btn.style.display = getDisplayedSession() ? "inline-flex" : "none";
}

function buildToolbar(surfaceKind: "sidebar" | "editor"): void {
  fileBtn = document.createElement("button");
  fileBtn.id = "sdk-file-btn";
  fileBtn.title = "Add file as @reference";
  fileBtn.style.cssText =
    "background:none;border:none;color:var(--muted-foreground, oklch(0.65 0 0));cursor:pointer;padding:4px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;";
  fileBtn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`;
  fileBtn.addEventListener("mouseenter", () => {
    fileBtn.style.color = "var(--foreground, oklch(0.9 0 0))";
  });
  fileBtn.addEventListener("mouseleave", () => {
    fileBtn.style.color = "var(--muted-foreground, oklch(0.65 0 0))";
  });
  fileBtn.addEventListener("click", () => host.postMessage({ kind: "pick_file" }));

  cmdBtnWrap = document.createElement("div");
  cmdBtnWrap.id = "sdk-cmd-bar";
  cmdBtnWrap.style.cssText = "display:inline-flex;align-items:center;";

  cmdBtn = document.createElement("button");
  cmdBtn.textContent = "/";
  cmdBtn.title = "Run a command";
  cmdBtn.style.cssText =
    "background:var(--muted, oklch(0.2 0 0));color:var(--muted-foreground, oklch(0.65 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:4px;padding:2px 10px;font-size:13px;font-weight:bold;cursor:pointer;line-height:1.4;";
  cmdBtnWrap.appendChild(cmdBtn);

  cmdBtn.addEventListener("click", () => {
    if (completions.slash.active) {
      completions.slash.close();
      return;
    }
    completions.triggerSlashInsertion();
  });

  treeBtn = document.createElement("button");
  treeBtn.id = "sdk-tree-btn";
  treeBtn.title = "Session tree";
  treeBtn.style.cssText =
    "background:none;border:none;color:var(--muted-foreground, oklch(0.65 0 0));cursor:pointer;padding:4px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;";
  treeBtn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 5h13"/><path d="M13 12h8"/><path d="M13 19h8"/><path d="M3 10a2 2 0 0 0 2 2h3"/><path d="M3 5v12a2 2 0 0 0 2 2h3"/></svg>`;
  treeBtn.addEventListener("mouseenter", () => {
    treeBtn.style.color = "var(--foreground, oklch(0.9 0 0))";
  });
  treeBtn.addEventListener("mouseleave", () => {
    treeBtn.style.color = "var(--muted-foreground, oklch(0.65 0 0))";
  });
  treeBtn.addEventListener("click", () => host.postMessage({ kind: "tree_open" }));

  // ── Dashboard button (session list in editor tab) ─────────────────────────
  dashboardBtn = document.createElement("button");
  dashboardBtn.id = "sdk-dashboard-btn";
  dashboardBtn.title = "Session Dashboard";
  dashboardBtn.style.cssText =
    "background:none;border:none;color:var(--muted-foreground, oklch(0.65 0 0));cursor:pointer;padding:4px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;";
  dashboardBtn.innerHTML = DASHBOARD_ICON_SVG;
  dashboardBtn.addEventListener("mouseenter", () => {
    dashboardBtn.style.color = "var(--foreground, oklch(0.9 0 0))";
  });
  dashboardBtn.addEventListener("mouseleave", () => {
    dashboardBtn.style.color = "var(--muted-foreground, oklch(0.65 0 0))";
  });
  dashboardBtn.addEventListener("click", () => host.postMessage({ kind: "session_dashboard" }));

  // ── Simple mode toggle button (between tree and mode) ─────────────────────
  simpleModeBtn = document.createElement("button");
  simpleModeBtn.id = "sdk-simple-mode-btn";
  simpleModeBtn.title = "Simple mode – hide tool calls";
  simpleModeBtn.style.cssText =
    "background:none;border:none;color:var(--muted-foreground, oklch(0.65 0 0));cursor:pointer;padding:4px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;";
  simpleModeBtn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
  simpleModeBtn.addEventListener("mouseenter", () => {
    if (!simpleMode) simpleModeBtn.style.color = "var(--foreground, oklch(0.9 0 0))";
  });
  simpleModeBtn.addEventListener("mouseleave", () => {
    refreshSimpleModeBtn();
  });
  simpleModeBtn.addEventListener("click", () => {
    simpleMode = !simpleMode;
    ui.classList.toggle("simple-mode", simpleMode);
    refreshSimpleModeBtn();
    messageSearch?.refresh();
  });

  // ── Copy the id of the session this face shows ─────────────────────────────
  // Every face, shown once a snapshot names the session (syncCopySessionIdBtn).
  copySessionIdBtn = makeCopySessionIdBtn((id) => overlayInfo.open("Session ID", id, id));

  // ── Open this session in the editor area (ISSUE-014) ──────────────────────
  // Sidebar surface only: an editor surface is already that tab. Its editor tab hides
  // it, and the × in its toolbar closes its session (closeSessionBtn). Lives in the webview
  // rather than editor/title because VSCodium did not render editor/title
  // buttons for our webview panel.
  if (surfaceKind === "sidebar") {
    const btn = document.createElement("button");
    btn.id = "sdk-move-location-btn";
    btn.title = "Open this session in the editor area";
    btn.style.cssText =
      "background:none;border:none;color:var(--muted-foreground, oklch(0.65 0 0));cursor:pointer;padding:4px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;";
    btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></svg>`;
    btn.addEventListener("mouseenter", () => {
      btn.style.color = "var(--foreground, oklch(0.9 0 0))";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.color = "var(--muted-foreground, oklch(0.65 0 0))";
    });
    btn.addEventListener("click", () => host.postMessage({ kind: "open_in_editor" }));
    moveLocationBtn = btn;
  }

  // ── Open this session in a browser on this PC ─────────────────────────────
  // Sidebar and editor faces. Hidden until the host's ui_config says the feature is on and this
  // window can serve it (browserChatAvailable); the host sends false to a page in a browser, so
  // that page never shows it.
  {
    const btn = document.createElement("button");
    btn.id = "sdk-open-browser-btn";
    btn.title = "Browser Access: open this chat (Power access)";
    btn.style.cssText =
      "background:none;border:none;color:var(--muted-foreground, oklch(0.65 0 0));cursor:pointer;padding:4px;display:none;align-items:center;justify-content:center;border-radius:4px;";
    btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`;
    btn.addEventListener("mouseenter", () => {
      btn.style.color = "var(--foreground, oklch(0.9 0 0))";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.color = "var(--muted-foreground, oklch(0.65 0 0))";
    });
    btn.addEventListener("click", () => host.postMessage({ kind: "open_in_browser" }));
    openBrowserBtn = btn;
  }

  // ── Copy the browser list URL ──────────────────────────────────────────────
  // Next to Open in Browser. Hidden until the host offers it; browser pages are always told no.
  {
    const btn = document.createElement("button");
    btn.id = "sdk-copy-list-url-btn";
    btn.title = "Browser Access: copy the Power access URL";
    btn.style.cssText =
      "background:none;border:none;color:var(--muted-foreground, oklch(0.65 0 0));cursor:pointer;padding:4px;display:none;align-items:center;justify-content:center;border-radius:4px;";
    btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`;
    btn.addEventListener("mouseenter", () => {
      btn.style.color = "var(--foreground, oklch(0.9 0 0))";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.color = "var(--muted-foreground, oklch(0.65 0 0))";
    });
    btn.addEventListener("click", () => host.postMessage({ kind: "copy_browser_list_url" }));
    copyPowerUrlBtn = btn;
  }

  browserSessionsBtn = document.createElement("button");
  browserSessionsBtn.id = "sdk-browser-sessions-btn";
  browserSessionsBtn.title = "Back to Sessions";
  browserSessionsBtn.setAttribute("aria-label", "Back to Sessions");
  browserSessionsBtn.style.cssText =
    "background:none;border:none;color:var(--muted-foreground, oklch(0.65 0 0));cursor:pointer;padding:4px;display:none;align-items:center;justify-content:center;border-radius:4px;";
  browserSessionsBtn.innerHTML = DASHBOARD_ICON_SVG;
  browserSessionsBtn.addEventListener("mouseenter", () => {
    browserSessionsBtn.style.color = "var(--foreground, oklch(0.9 0 0))";
  });
  browserSessionsBtn.addEventListener("mouseleave", () => {
    browserSessionsBtn.style.color = "var(--muted-foreground, oklch(0.65 0 0))";
  });
  browserSessionsBtn.addEventListener("click", () => {
    const path = (window as any).__PI_START_LIST_PATH__;
    if (typeof path === "string") window.location.assign(path);
  });

  browserCloseTabBtn = document.createElement("button");
  browserCloseTabBtn.id = "sdk-browser-close-tab-btn";
  browserCloseTabBtn.title = "Close this chat in VS Code";
  browserCloseTabBtn.textContent = "×";
  browserCloseTabBtn.style.cssText =
    "background:none;border:none;color:var(--muted-foreground, oklch(0.65 0 0));cursor:pointer;padding:4px;display:none;align-items:center;justify-content:center;border-radius:4px;";
  browserCloseTabBtn.addEventListener("click", () => {
    if (
      window.confirm(
        "Close this chat in VS Code? A running turn stops. If VS Code shows this chat now, it switches to the next tab, or opens a new chat when this is the last one.",
      )
    ) {
      host.postMessage({ kind: "browser_close_tab" });
    }
  });

  // ── Close the session this editor face shows ─────────────────────────────────
  // Editor faces only: the sidebar's tab strip has a × on each tab. A page in a browser bakes the
  // editor kind too; the host sends it false, and it closes through browserCloseTabBtn. The host
  // asks for the confirm: window.confirm shows nothing in a VS Code webview (no allow-modals).
  if (surfaceKind === "editor") {
    const btn = document.createElement("button");
    btn.id = "sdk-close-session-btn";
    btn.title = "Close session";
    btn.textContent = "×";
    btn.style.cssText =
      "background:none;border:none;color:var(--muted-foreground, oklch(0.65 0 0));cursor:pointer;padding:4px;display:none;align-items:center;justify-content:center;border-radius:4px;";
    btn.addEventListener("click", () => host.postMessage({ kind: "close_session" }));
    closeSessionBtn = btn;
  }
}

// ── Mode select + Role button (in context row) ──────────────────────────────

export function createNoModeOption(): HTMLOptionElement {
  const option = document.createElement("option");
  option.value = "";
  option.textContent = "(none)";
  return option;
}

function buildModeRole(): void {
  modeSelect = document.createElement("select");
  modeSelect.id = "sdk-mode-select";
  modeSelect.className = "pi-project-select pi-mode-select";
  modeSelect.title = "Select mode for next turn";
  modeSelect.appendChild(createNoModeOption());
  modeSelect.addEventListener("change", () => {
    captureComposer();
    composer.chooseMode(modeSelect.value);
    paintComposer();
  });

  roleBtn = document.createElement("button");
  roleBtn.id = "sdk-role-btn";
  roleBtn.className = "pi-project-btn";
  roleBtn.title = "Pick role for next turn";
  roleBtn.innerHTML =
    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>` +
    `</svg>`;
  roleBtn.addEventListener("click", () =>
    host.postMessage({ kind: "exec_command", label: "role-pick" }),
  );
}

// ── Project selector ────────────────────────────────────────────────────────

function buildContextRow(): void {
  contextRow = document.createElement("div");
  contextRow.className = "pi-context-row";
  contextRow.style.display = "none"; // hidden until ui_config enables it

  projectSelect = document.createElement("select");
  projectSelect.className = "pi-project-select";
  projectSelect.title = "Project context";
  {
    const noneOpt = document.createElement("option");
    noneOpt.value = "(none)";
    noneOpt.textContent = "(none)";
    projectSelect.appendChild(noneOpt);
  }
  projectSelect.addEventListener("change", () => {
    captureComposer();
    composer.chooseProject(projectSelect.value);
    paintComposer();
  });

  projectExploreBtn = document.createElement("button");
  projectExploreBtn.className = "pi-project-btn";
  projectExploreBtn.textContent = "?";
  projectExploreBtn.title = "Explore projects (pj:?)";
  projectExploreBtn.addEventListener("click", () => {
    injectIntoInput("pj:?", false);
  });

  projectCreateBtn = document.createElement("button");
  projectCreateBtn.className = "pi-project-btn";
  projectCreateBtn.textContent = "+";
  projectCreateBtn.title = "Create new project";
  projectCreateBtn.addEventListener("click", () => {
    captureComposer();
    const requestId = crypto.randomUUID();
    projectCreation = {
      sessionId: composer.sessionId,
      requestId,
      revision: composer.current.revision,
    };
    host.postMessage({ kind: "project_create", name: "", requestId });
  });

  contextRow.appendChild(projectSelect);
  contextRow.appendChild(projectExploreBtn);
  contextRow.appendChild(projectCreateBtn);
  contextRow.appendChild(modeSelect);
  contextRow.appendChild(roleBtn);
}

// ── Copy buttons (bar above message editor) ────────────────────────────────

function buildCopyBar(): void {
  copyBar = document.createElement("div");
  copyBar.id = "sdk-copy-bar";
  copyBar.style.cssText =
    "display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:2px 8px;padding:2px 8px;";

  const copyBtnBase =
    "background:none;border:none;color:var(--muted-foreground, oklch(0.55 0 0));cursor:pointer;font-size:11px;padding:2px 6px;border-radius:3px;";

  btnCopyLast = document.createElement("button");
  btnCopyLast.textContent = "Copy last";
  btnCopyLast.title = "Copy last assistant message";
  btnCopyLast.style.cssText = copyBtnBase;
  btnCopyLast.addEventListener("mouseenter", () => {
    btnCopyLast.style.color = "var(--foreground, oklch(0.9 0 0))";
  });
  btnCopyLast.addEventListener("mouseleave", () => {
    btnCopyLast.style.color = "var(--muted-foreground, oklch(0.55 0 0))";
  });
  btnCopyLast.addEventListener("click", (e) => {
    e.stopPropagation();
    host.postMessage({ kind: "copy_messages", scope: "last" });
  });

  btnCopyAll = document.createElement("button");
  btnCopyAll.textContent = "Copy all";
  btnCopyAll.title = "Copy all messages as Markdown";
  btnCopyAll.style.cssText = copyBtnBase;
  btnCopyAll.addEventListener("mouseenter", () => {
    btnCopyAll.style.color = "var(--foreground, oklch(0.9 0 0))";
  });
  btnCopyAll.addEventListener("mouseleave", () => {
    btnCopyAll.style.color = "var(--muted-foreground, oklch(0.55 0 0))";
  });
  btnCopyAll.addEventListener("click", (e) => {
    e.stopPropagation();
    host.postMessage({ kind: "copy_messages", scope: "all" });
  });

  btnCopyTurn = document.createElement("button");
  btnCopyTurn.textContent = "Copy turn";
  btnCopyTurn.title = "Pick a turn to copy";
  btnCopyTurn.style.cssText = copyBtnBase;
  btnCopyTurn.addEventListener("mouseenter", () => {
    btnCopyTurn.style.color = "var(--foreground, oklch(0.9 0 0))";
  });
  btnCopyTurn.addEventListener("mouseleave", () => {
    btnCopyTurn.style.color = "var(--muted-foreground, oklch(0.55 0 0))";
  });
  btnCopyTurn.addEventListener("click", (e) => {
    e.stopPropagation();
    host.postMessage({ kind: "copy_messages", scope: "turn" as any });
  });

  activityLabel = document.createElement("span");
  activityLabel.id = "sdk-activity";
  activityLabel.style.cssText =
    "font-size:11px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";

  copyBar.append(activityLabel, btnCopyLast, btnCopyTurn, btnCopyAll, jumpNav.el);
}

// ── Model picker overlay ────────────────────────────────────────────────────

/**
 * The detail text of a model picker row. A virtual model that declares no context window reports 0
 * in the catalog, which would read as a zero-size window, so 0 and a missing value both print `unknown`.
 */
export function modelPickerDetail(m: ModelEntry): string {
  const size =
    m.contextWindow && m.contextWindow > 0 ? `${Math.round(m.contextWindow / 1000)}K` : "unknown";
  return `${size}${m.reasoning ? " · reasoning" : ""}${m.unavailable ? " · unavailable now" : ""}`;
}

/**
 * One row of the model picker: the model id on the left, `modelPickerDetail` on the right. A name
 * with words the id lacks (`getDistinctModelName`) follows the id in muted text, then the model's
 * label as ` · <label>`, in the order pi's `/model` prints them.
 */
export function modelPickerRow(
  m: ModelEntry,
  activeId: string | undefined,
  highlighted: boolean,
): HTMLElement {
  const detail = modelPickerDetail(m);
  const isActive = m.id === activeId && !m.unavailable;
  const el = makeRow((isActive ? "● " : "") + m.id, detail, isActive);
  const name = getDistinctModelName(m);
  const notes = [name ? ` (${name})` : "", m.label ? ` · ${m.label}` : ""].filter(Boolean);
  if (notes.length > 0) {
    const label = el.children[0] as HTMLElement;
    for (const note of notes) {
      const noteEl = document.createElement("span");
      noteEl.style.cssText = "color:var(--muted-foreground, oklch(0.55 0 0));font-size:11px;";
      noteEl.textContent = note;
      label.appendChild(noteEl);
    }
    label.style.minWidth = "0";
    label.style.overflow = "hidden";
    label.style.textOverflow = "ellipsis";
    (el.children[1] as HTMLElement).style.flexShrink = "0";
  }
  if (m.unavailable) {
    el.style.opacity = "0.5";
    el.style.cursor = "not-allowed";
  }
  if (highlighted) el.style.background = "var(--accent, oklch(0.25 0 0))";
  return el;
}

function buildModelPicker(): void {
  modelPicker = new OverlayList<ModelEntry>(
    {
      id: "sdk-model-picker",
      placeholder: "Search models...",
      matchText: modelMatchesQuery,
      groupBy: (m) => m.provider,
      renderItem: (m, hi) => modelPickerRow(m, activeModelId, hi),
      onSelect: (m) => {
        if (m.unavailable) {
          return;
        }
        host.postMessage({
          kind: "apply_model",
          modelId: m.id,
          provider: m.provider,
          requestId: modelRequestId,
        });
        modelPicker.close();
      },
    },
    true,
  );

  // Override open to also track activeId
  const origModelOpen = modelPicker.open.bind(modelPicker);
  (modelPicker as any).open = (models: ModelEntry[], aid?: string, query?: string) => {
    activeModelId = aid;
    origModelOpen(models, query);
    host.postMessage({ kind: "overlay_focus", active: true });
  };
  const origModelClose = modelPicker.close.bind(modelPicker);
  (modelPicker as any).close = () => {
    const closingId = modelRequestId;
    modelRequestId = "";
    origModelClose();
    if (closingId) {
      host.postMessage({ kind: "model_picker_closed", requestId: closingId });
    }
    host.postMessage({ kind: "overlay_focus", active: false });
    focusMessageInput();
  };
}

// ── Generic item picker (session tree, resume, fork) ────────────────────────

/**
 * Close handler for the item picker, symmetric with the `overlay_focus:true`
 * that `openItemPicker` posts. `OverlayList.close()` calls `onClose` on every
 * close path, so this is the single site that must post the matching
 * `active: false` — unconditionally, not only when a pick was pending.
 * Exported as an injectable unit (mirroring `createSurfaceFocusReporter`/
 * `wireSurfaceFocusReporting`) so it is unit-testable without booting `main()`.
 */
export interface ItemPickerCloseDeps {
  post: (msg: HostBoundMsg) => void;
  takePickerId: () => string;
  resetPosition: () => void;
  focusInput: () => void;
}

/**
 * Close the item picker because the HOST said the dialog is over, as opposed to
 * `createItemPickerClose`, which reports a close the user drove.
 *
 * The pending picker id is dropped BEFORE closing: `onClose` posts a `pick_item`
 * cancel only while one is set, and that cancel — echoed back from a dismissal the
 * host itself sent — would answer whatever flow opened the next picker. Exported as
 * an injectable unit for the same reason `createItemPickerClose` is.
 */
export function dismissItemPicker(deps: {
  pendingPickerId: () => string;
  clearPendingPickerId: () => void;
  close: () => void;
}): (dialogId: string | undefined) => void {
  return (dialogId) => {
    const pending = deps.pendingPickerId();
    if (!pending) return;
    // Scoped when the host names an id: a flow dismissing its own dialog must not
    // close a picker another flow opened in the meantime.
    if (dialogId !== undefined && dialogId !== pending) return;
    deps.clearPendingPickerId();
    deps.close();
  };
}

export function createItemPickerClose(deps: ItemPickerCloseDeps): () => void {
  return () => {
    deps.resetPosition();
    const pid = deps.takePickerId();
    if (pid) {
      deps.post({ kind: "pick_item", pickerId: pid, itemId: "__cancel__" });
    }
    deps.post({ kind: "overlay_focus", active: false });
    deps.focusInput();
  };
}

/** One row of the generic item picker: label (and description) on the first line, detail below. */
export function renderItemPickerRow(it: ListEntry, hi: boolean): HTMLDivElement {
  const el = document.createElement("div");
  el.style.cssText = "padding:6px 12px;cursor:pointer;display:flex;flex-direction:column;gap:2px;";
  const r1 = document.createElement("div");
  r1.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;";
  r1.innerHTML =
    `<span style="color:var(--foreground, oklch(0.9 0 0));font-size:13px;font-weight:${it.bold === false ? 200 : 700};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(it.label)}</span>` +
    (it.description
      ? `<span style="color:var(--muted-foreground, oklch(0.55 0 0));font-size:11px;white-space:nowrap;flex:0 1 auto;min-width:0;max-width:50%;overflow:hidden;text-overflow:ellipsis">${esc(it.description)}</span>`
      : "");
  el.appendChild(r1);
  if (it.detail) {
    const r2 = document.createElement("div");
    r2.style.cssText =
      "color:var(--muted-foreground, oklch(0.5 0 0));font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    r2.textContent = it.detail;
    el.appendChild(r2);
  }
  if (hi) el.style.background = "var(--accent, oklch(0.25 0 0))";
  return el;
}

function buildItemPicker(): void {
  itemPicker = new OverlayList<ListEntry>(
    {
      id: "sdk-item-picker",
      placeholder: "Filter...",
      dismissOnOutsideClick: false,
      keyboardEnabled: true,
      matchText: itemMatchesQuery,
      groupBy: (it) => it.group,
      renderItem: renderItemPickerRow,
      onSelect: (it) => {
        const pid = gpickerId;
        gpickerId = "";
        itemPicker.close();
        host.postMessage({ kind: "pick_item", pickerId: pid, itemId: it.id });
      },
    },
    true,
  );

  itemPicker.onClose = createItemPickerClose({
    post: (m) => host.postMessage(m),
    takePickerId: () => {
      const id = gpickerId;
      gpickerId = "";
      return id;
    },
    resetPosition: () => {
      itemPicker.el.style.bottom = "0";
    },
    focusInput: focusMessageInput,
  });
  // Item picker lives on the root app element (bottom sheet style)
  // z-index is above other backdrops (tree/confirm at 200) so clicks reach the
  // picker when it is opened from inside an open tree overlay.
  itemPicker.el.style.cssText =
    "display:none;position:absolute;bottom:0;left:0;right:0;z-index:250;";
  const ipPanel = itemPicker.el.querySelector("div")!;
  if (ipPanel)
    ipPanel.style.cssText =
      "max-height:50vh;overflow-y:auto;background:var(--card, oklch(0.15 0 0));border:1px solid var(--border, oklch(0.3 0 0));border-radius:6px;margin:4px 8px;box-shadow:0 -4px 12px oklch(0 0 0 / 0.4);";
}

/**
 * Whether a dialog the host sent for `sessionId` belongs to another session than the one this face
 * shows. A dialog with no session (`""` or none), or one that arrives before the first snapshot,
 * is shown wherever it is sent.
 */
function ofAnotherSession(sessionId: string | undefined): boolean {
  return !!sessionId && !!composer.sessionId && sessionId !== composer.sessionId;
}

/**
 * This face has come to show `sessionId`: hide the dialogs and the custom overlay of other
 * sessions, without answering them. They stay waiting in the host, which sends them again when a
 * face shows their session.
 */
function hideDialogsOfOtherSessions(sessionId: string): void {
  const other = (owner: string): boolean => owner !== "" && owner !== sessionId;
  hideAskUserOfOtherSessions(sessionId);
  // A custom overlay is hidden the same way. `close()` posts nothing, so the host's overlay stays
  // open (held) and is drawn again when a face shows its session.
  if (overlayCustom.isOpen && other(overlayCustom.sessionId)) overlayCustom.close();
  // The tree hides the same way (T3): held, not closed — `hide()` answers nothing, so the host
  // keeps its record and re-sends the tree when a face shows its session again.
  if (overlayTree.isOpen && other(overlayTree.owner ?? "")) overlayTree.hide();
  if (overlayConfirm.isOpen && other(dialogSessions.confirm)) overlayConfirm.close();
  if (overlayInput.isOpen && other(dialogSessions.input)) overlayInput.close();
  if (gpickerId && other(dialogSessions.list)) {
    // Drops the pending id before closing, so the close sends no cancel for it.
    dismissItemPicker({
      pendingPickerId: () => gpickerId,
      clearPendingPickerId: () => {
        gpickerId = "";
      },
      close: () => itemPicker.close(),
    })(undefined);
  }
}

function openItemPicker(data: {
  pickerId: string;
  title: string;
  items: ListEntry[];
  sessionId?: string;
}): void {
  if (ofAnotherSession(data.sessionId)) return;
  // The lists a viewer asked for itself (resume, fork) open; another select is the session's question.
  if (
    data.pickerId !== "resume" &&
    data.pickerId !== "fork" &&
    writeLockView?.holdQuestion({ dialogId: data.pickerId, text: data.title })
  )
    return;
  dialogSessions.list = data.sessionId ?? "";
  gpickerId = data.pickerId;
  // Surface the (session-tagged) title — OverlayList drops it otherwise, so the
  // item picker could never show its [session] prefix. See review finding L.
  itemPicker.setTitle(data.title);
  const items = [...data.items, { id: "__cancel__", label: "Cancel" }];
  // Auto-expand steps so user can verify todolist contents while picking.
  if (todolistStepsContainer.hasChildNodes()) {
    todolistStepsExpanded = true;
    todolistStepsContainer.style.display = "block";
  }
  itemPicker.open(items);
  liftItemPickerAboveStatus();
  host.postMessage({ kind: "overlay_focus", active: true });
}

function getTextarea(): HTMLTextAreaElement | null {
  return ui.querySelector("message-editor .rounded-xl textarea") as HTMLTextAreaElement | null;
}

function appendToInput(text: string): string {
  const ta = getTextarea();
  const cur = ta?.value ?? "";
  const pad = cur && !cur.endsWith(" ") ? " " : "";
  const next = cur + pad + text;
  writeComposer(next);
  return next;
}

/**
 * Whether an `inject_text` may go into an input that currently holds `current`. An injection
 * marked `ifEmpty` (the text of a user message picked in `/tree`) must not replace or extend a
 * draft, so it is taken only while the input holds nothing but the pj:/mode:/role: selector
 * prefixes; any other injection is always taken.
 */
export function inputAcceptsInjection(current: string, ifEmpty: boolean | undefined): boolean {
  return !ifEmpty || splitPrefixBody(current).body.trim() === "";
}

function composerGates(): ComposerGates {
  return {
    taskflow: taskflowEnabled,
    roleMode: modeSelectShown,
    projects: [...projectSelect.options].map((o) => o.value),
    modes: [...modeSelect.options].map((o) => o.value),
    classify: (body, hasAttachments) => bridge.classifyComposerBody(body, hasAttachments),
  };
}

function composerEditor(): MessageEditor | null {
  return ui.querySelector("message-editor") as MessageEditor | null;
}

/**
 * Refuses a drop, a paste and a file selection while the composer is between sessions, so that no
 * attachment action starts in a window where the editor still shows the session left. A capture
 * listener on the editor frame, installed once per frame: Lit replaces the frame, so each call
 * looks the current one up. Normally it runs before the write-lock guard on the same frame, so a
 * viewer page can see the notice for a drop that carried a file.
 */
function ensureTransitionGuard(): void {
  const frame = getTextarea()?.closest(".rounded-xl");
  if (!frame || transitionGuarded.has(frame)) return;
  transitionGuarded.add(frame);
  for (const type of ["dragover", "drop", "paste", "change"])
    frame.addEventListener(type, swallowWhileTransitioning, true);
}

function swallowWhileTransitioning(event: Event): void {
  if (!composer.transitioning) return;
  let carriesFile = false;
  if (event.type === "change") {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
    carriesFile = (input.files?.length ?? 0) > 0;
    input.value = "";
  } else if (event.type === "drop") {
    carriesFile = ((event as DragEvent).dataTransfer?.files.length ?? 0) > 0;
  } else if (event.type === "paste") {
    const items = (event as ClipboardEvent).clipboardData?.items;
    for (let i = 0; items && i < items.length; i++)
      if (items[i]?.type.startsWith("image/")) carriesFile = true;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  if (carriesFile) discardNoticeOwed = true;
}

/**
 * Says, once, that something was not attached. It waits until the snapshot that bound the new
 * session and a `history` have both been handled since the switch began: the `history` replaces the
 * message list, and tab paths send it before the snapshot, host paths after it.
 */
function postDiscardNoticeIfDue(): void {
  if (!discardNoticeOwed || composer.transitioning || !historySinceTransition) return;
  discardNoticeOwed = false;
  bridge.noticeOnce(DISCARD_NOTICE);
}

/**
 * Copy the editor into the displayed session's draft. Reads the editor's property, which every
 * `setInput` writes at once, because the textarea lags it until Lit renders. A user event is the
 * exception: its listener runs in the capture phase, before the editor copies the textarea.
 */
function captureComposer(userEvent = false): void {
  const editor = composerEditor();
  const value = userEvent ? getTextarea()?.value : editor?.value;
  if (!editor || value === undefined) return;
  if (!userEvent && pendingComposerWrite !== undefined && value !== pendingComposerWrite) return;
  pendingComposerWrite = undefined;
  composer.capture(value, editor.attachments, true, composerGates(), composingInput);
}

function writeComposer(raw: string): void {
  composer.capture(raw, composer.current.attachments, false, composerGates(), composingInput);
  // `setInput` waits for a frame while the editor is not mounted, and only then is there a stale
  // editor to ignore.
  pendingComposerWrite = composerEditor() ? undefined : raw;
  ui.setInput(raw, composer.current.attachments as any);
  // No `input` event follows this write, so the steer Send button learns the new text here.
  steer.refreshSendDisabled();
}

function paintComposerSelectors(): void {
  const project = composer.project() || "(none)";
  if (!offers(projectSelect, project)) {
    const option = document.createElement("option");
    option.value = project;
    option.textContent = project;
    projectSelect.appendChild(option);
  }
  projectSelect.value = project;
  modeSelect.value =
    modeSelectShown && offers(modeSelect, composer.current.mode) ? composer.current.mode : "";
}

function paintComposer(): void {
  paintComposerSelectors();
  writeComposer(composer.render(composerGates()));
}

function hideComposerRejection(): void {
  if (!bannerRejects) return;
  bannerRejects = undefined;
  document.getElementById("sdk-restore-composer")?.remove();
  hideBanner();
}

function showComposerRejection(sessionId: string, reason: string): void {
  showBanner(reason);
  if (sessionId !== composer.sessionId) return;
  bannerRejects = sessionId;
  syncComposerRestore();
}

/** The restore button is there only while a click can restore: the input has no body to keep. */
function syncComposerRestore(): void {
  const sessionId = bannerRejects;
  const banner = document.getElementById("sdk-error-banner");
  const requestId = sessionId && rejectedComposers.get(sessionId)?.requestId;
  const offered =
    sessionId === composer.sessionId &&
    !!requestId &&
    !!composer.retry(sessionId, requestId) &&
    !splitPrefixBody(composer.current.raw).body.trim();
  const existing = document.getElementById("sdk-restore-composer");
  if (!offered || !banner || banner.style.display === "none") {
    existing?.remove();
    return;
  }
  if (existing) return;
  const button = document.createElement("button");
  button.id = "sdk-restore-composer";
  button.textContent = "Restore unsent message";
  button.addEventListener("click", () => {
    captureComposer();
    const sent = composer.sessionId === sessionId && composer.retry(sessionId, requestId);
    if (!sent || splitPrefixBody(composer.current.raw).body.trim()) {
      syncComposerRestore();
      return;
    }
    rejectedComposers.delete(sessionId);
    const attachments = [...new Set([...composer.current.attachments, ...sent.attachments])];
    composer.capture(sent.text, attachments, true, composerGates());
    paintComposer();
    hideComposerRejection();
    // The click took the focus with it: the button is gone, and Ctrl+Enter reaches only the input.
    focusMessageInput();
  });
  banner.appendChild(button);
}

function rebuildPrefixes(): void {
  captureComposer();
  paintComposer();
}

function sendComposer(
  input: string,
  attachments: unknown[] = composerEditor()?.attachments ?? [],
  channel: "prompt" | "steer" | "follow_up" = "prompt",
): void {
  composer.capture(input, attachments, true, composerGates(), composingInput);
  const transaction = composer.begin(composerGates(), channel);
  if (!transaction) {
    if (composer.heldByOpenQuote) {
      bridge.noticeOnce(
        "Not sent: the quote in the pj:, mode: or role: at the start of the input is not closed. Close it or remove it.",
      );
    }
    return;
  }
  try {
    if (!composer.valid(transaction)) return;
    const consume = bridge.dispatchComposer(
      transaction.context,
      transaction.text,
      transaction.attachments,
      channel,
    );
    // Nothing was sent and the bridge said why: the draft and its attachments stay as they are.
    if (consume === "held") return;
    const next = composer.finish(transaction, consume, composerGates());
    if (next !== undefined) {
      // This send replaced the message a rejection could restore.
      if (rejectedComposers.delete(transaction.context.sessionId)) hideComposerRejection();
      paintComposer();
    }
  } finally {
    composer.cancel(transaction);
  }
}

function offers(select: HTMLSelectElement, value: string): boolean {
  return [...select.options].some((option) => option.value === value);
}

/** Merge into the displayed session's composer; a fork replaces its body, role and attachments. */
function injectIntoInput(text: string, replaceBody: boolean): string {
  captureComposer();
  const next = composer.inject(text, replaceBody, composerGates());
  projectSelect.value = composer.project() || "(none)";
  modeSelect.value = offers(modeSelect, composer.current.mode) ? composer.current.mode : "";
  writeComposer(next);
  return next;
}

function replaceRolePrefix(roleToken: string): void {
  const ta = getTextarea();
  if (!ta) return;

  captureComposer();
  composer.replaceHalfWritten(composerGates());
  const { prefixes, body, gap } = splitPrefixBody(composer.current.raw);

  const roleMatch = /^role:("([^"]*)"|(\S+))/.exec(roleToken);
  if (!roleMatch) {
    appendToInput(roleToken);
    return;
  }
  const roleValue = roleMatch[2] !== undefined ? roleMatch[2]! : roleMatch[3]!;

  prefixes.set("role", roleValue);

  const parts: string[] = [];
  const pj = prefixes.get("pj");
  if (pj) parts.push(`pj:${pj}`);
  const mode = prefixes.get("mode");
  if (mode) parts.push(`mode:${mode}`);
  const role = prefixes.get("role");
  if (role) parts.push(role.includes(" ") ? `role:"${role}"` : `role:${role}`);

  const prefix = parts.length ? parts.join(" ") + " " : "";
  writeComposer(joinPrefixBody(prefix, gap, body));
}

// ── Resize handle for the message-editor card ───────────────────────────────

function buildResizeHandle(): void {
  resizeHandle = document.createElement("div");
  resizeHandle.className = "pi-resize-handle";

  {
    let startY = 0;
    let startH = 0;
    let textarea: HTMLTextAreaElement | null = null;

    const onMove = (e: MouseEvent) => {
      if (!textarea) return;
      const delta = startY - e.clientY;
      const newH = Math.max(60, startH + delta);
      textarea.style.setProperty("field-sizing", "fixed");
      textarea.style.height = `${newH}px`;
    };

    const onUp = () => {
      resizeHandle.classList.remove("active");
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      textarea = null;
    };

    resizeHandle.addEventListener("mousedown", (e) => {
      const editor = ui.querySelector("message-editor");
      const card = editor?.querySelector(".rounded-xl");
      textarea = card?.querySelector("textarea") ?? null;
      if (!textarea) return;
      e.preventDefault();
      startY = e.clientY;
      startH = textarea.getBoundingClientRect().height;
      resizeHandle.classList.add("active");
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });
  }
}

// ── Injection into message-editor DOM ───────────────────────────────────────

function injectToolbar(): boolean {
  const editor = ui.querySelector("message-editor");
  if (!editor) return false;
  const card = editor.querySelector(".rounded-xl");
  if (!card) return false;
  const buttonRow = editor.querySelector(".px-2.pb-2");
  if (!buttonRow) return false;
  const leftGroup = buttonRow.querySelector(".flex.gap-2.items-center");
  if (!leftGroup) return false;
  if (!leftGroup.contains(fileBtn)) leftGroup.insertBefore(fileBtn, leftGroup.firstChild);
  if (!leftGroup.contains(cmdBtnWrap)) leftGroup.insertBefore(cmdBtnWrap, fileBtn.nextSibling);
  if (!leftGroup.contains(treeBtn)) leftGroup.insertBefore(treeBtn, cmdBtnWrap.nextSibling);
  if (!leftGroup.contains(dashboardBtn)) leftGroup.insertBefore(dashboardBtn, treeBtn.nextSibling);
  if (!leftGroup.contains(browserSessionsBtn))
    leftGroup.insertBefore(browserSessionsBtn, dashboardBtn.nextSibling);
  if (!leftGroup.contains(simpleModeBtn))
    leftGroup.insertBefore(simpleModeBtn, browserSessionsBtn.nextSibling);
  if (!leftGroup.contains(copySessionIdBtn))
    leftGroup.insertBefore(copySessionIdBtn, simpleModeBtn.nextSibling);
  if (moveLocationBtn && !leftGroup.contains(moveLocationBtn))
    leftGroup.insertBefore(moveLocationBtn, copySessionIdBtn.nextSibling);
  if (openBrowserBtn && !leftGroup.contains(openBrowserBtn))
    leftGroup.insertBefore(openBrowserBtn, (moveLocationBtn ?? copySessionIdBtn).nextSibling);
  if (copyPowerUrlBtn && !leftGroup.contains(copyPowerUrlBtn))
    leftGroup.insertBefore(
      copyPowerUrlBtn,
      (openBrowserBtn ?? moveLocationBtn ?? copySessionIdBtn).nextSibling,
    );
  if (!leftGroup.contains(browserCloseTabBtn))
    leftGroup.insertBefore(
      browserCloseTabBtn,
      (copyPowerUrlBtn ?? openBrowserBtn ?? moveLocationBtn ?? copySessionIdBtn).nextSibling,
    );
  if (closeSessionBtn && !leftGroup.contains(closeSessionBtn))
    leftGroup.insertBefore(closeSessionBtn, browserCloseTabBtn.nextSibling);
  // Resize handle at the top edge of the card
  if (!card.contains(resizeHandle)) card.insertBefore(resizeHandle, card.firstChild);
  // Copy buttons above the editor card
  if (!card.parentElement?.contains(copyBar)) {
    card.parentElement?.insertBefore(copyBar, card);
  }
  // Widgets placed above the editor sit above the copy bar, under the conversation
  const widgetAnchor = card.parentElement?.contains(copyBar) ? copyBar : card;
  if (extWidgetAboveContainer.parentElement !== widgetAnchor.parentElement) {
    widgetAnchor.parentElement?.insertBefore(extWidgetAboveContainer, widgetAnchor);
  }
  // System prompt panel between copy bar and editor card
  if (!card.parentElement?.contains(systemPromptPanel)) {
    card.parentElement?.insertBefore(systemPromptPanel, card);
  }
  // Context row between system prompt panel and editor card
  if (!card.parentElement?.contains(contextRow)) {
    card.parentElement?.insertBefore(contextRow, card);
  }
  // Queued steer / follow-up messages, directly above the editor card
  if (!card.parentElement?.contains(queueChips.el)) {
    card.parentElement?.insertBefore(queueChips.el, card);
  }
  // Restricted access: the write lock's bar, directly above the editor card
  if (writeLockView && !card.parentElement?.contains(writeLockView.el)) {
    card.parentElement?.insertBefore(writeLockView.el, card);
    writeLockView.paint();
  }
  return true;
}

function injectModelOverlay(): boolean {
  const editor = ui.querySelector("message-editor");
  if (!editor) return false;
  const card = editor.querySelector(".rounded-xl");
  if (!card) return false;
  const buttonRow = editor.querySelector(".px-2.pb-2");
  if (!buttonRow) return false;
  const groups = buttonRow.querySelectorAll(":scope > .flex.gap-2.items-center");
  const right = groups.length >= 2 ? groups[1] : null;
  if (!right) return false;
  if (!card.contains(modelPicker.el)) card.appendChild(modelPicker.el);
  return true;
}

function tryInjectAll(): void {
  const a = injectToolbar();
  const b = injectModelOverlay();
  completions.monitorTextarea();
  if (!a || !b) requestAnimationFrame(tryInjectAll);
}

// ── Overlay key relay from Extension Host keybindings ────────────────────────

/**
 * Nav target for a relayed key: the four actions every keyboard-driven overlay
 * exposes under different method names.
 */
export interface RelayKeyTarget {
  moveDown: () => void;
  moveUp: () => void;
  accept: () => void;
  close: () => void;
}

/**
 * Pick which overlay a relayed key belongs to, topmost first, and return null
 * when the key must be dropped. Exported as an injectable unit (mirroring
 * `createItemPickerClose`) so the routing order is testable without booting
 * `main()`.
 *
 * The item picker is tried BEFORE the modal drop: it renders above the tree
 * overlay and can be opened from inside one, so dropping the key on
 * `overlayTree.isOpen` would strand the picker that is actually on top.
 */
export function routeRelayKey(deps: {
  itemPickerOpen: boolean;
  itemPicker: RelayKeyTarget;
  modalOpen: boolean;
  slashActive: boolean;
  slash: RelayKeyTarget;
  fileActive: boolean;
  file: RelayKeyTarget;
  modelPickerOpen: boolean;
  modelPicker: RelayKeyTarget;
}): RelayKeyTarget | null {
  if (deps.itemPickerOpen) return deps.itemPicker;
  // Modal overlays handle their own keyboard — no relay needed
  if (deps.modalOpen) return null;
  if (deps.slashActive) return deps.slash;
  if (deps.fileActive) return deps.file;
  if (deps.modelPickerOpen) return deps.modelPicker;
  return null;
}

export function applyRelayKey(key: string, target: RelayKeyTarget | null): void {
  if (!target) return;
  if (key === "ArrowDown") target.moveDown();
  else if (key === "ArrowUp") target.moveUp();
  else if (key === "Accept") target.accept();
  else if (key === "Escape") target.close();
}

/**
 * Whether an overlay that holds the keyboard relay focus is still open on this renderer:
 * the tree, the item and model pickers, and the two completion lists. Every
 * `overlay_focus` post is re-stated through this (the `host.postMessage` wrapper in
 * `main()` step 2), so one picker closing never drops the face's relay focus while
 * another overlay is still open (U-C §4.2 item 3 aggregation).
 */
function relayFocusHeldByOverlay(): boolean {
  return (
    overlayTree?.isOpen === true ||
    itemPicker?.isOpen === true ||
    modelPicker?.isOpen === true ||
    completions?.slash.active === true ||
    completions?.file.active === true
  );
}

/**
 * Re-state this renderer's aggregate relay focus to the host. Called at every renderer
 * generation boundary — boot, and the composer-resync re-init that posts `init` from a
 * live webview — so the host's per-face relay state is rebuilt from what this renderer
 * actually shows instead of staying whatever the previous generation last said.
 */
function reportRelayFocus(): void {
  host.postMessage({ kind: "overlay_focus", active: relayFocusHeldByOverlay() });
}

function handleRelayKey(key: string): void {
  applyRelayKey(
    key,
    routeRelayKey({
      itemPickerOpen: itemPicker.isOpen,
      itemPicker,
      modalOpen:
        overlayConfirm.isOpen ||
        overlayInfo.isOpen ||
        overlayPreview.isOpen ||
        overlayDiff.isOpen ||
        overlayMarkdownDoc.isOpen ||
        overlayInput.isOpen ||
        overlayTree.isOpen ||
        overlayCustom.isOpen,
      slashActive: completions.slash.active,
      slash: completions.slash,
      fileActive: completions.file.active,
      file: completions.file,
      modelPickerOpen: modelPicker.isOpen,
      modelPicker,
    }),
  );
}

// ── Per-turn copy icons ────────────────────────────────────────────────────

function extractMessageMarkdown(el: HTMLElement): string {
  const tag = el.tagName.toLowerCase();

  // User messages: the text of the bubble container (pi-web-ui renders a <plain-text-block>)
  if (tag === "user-message") {
    const container = el.querySelector(".user-message-container");
    if (container) return (container as HTMLElement).innerText.trim();
    return el.innerText.trim();
  }

  // Assistant messages: walk ordered content parts
  if (tag === "assistant-message") {
    const parts: string[] = [];
    // A <markdown-block> shows the text after the markdown transformer (mermaid
    // art), so copy the message's own text parts: the nth block is the nth
    // non-blank text part, the same skip AssistantMessage.render applies.
    const textSources = (((el as any).message?.content ?? []) as any[])
      .filter((c) => c?.type === "text" && typeof c.text === "string" && c.text.trim() !== "")
      .map((c) => c.text as string);
    let markdownIndex = 0;
    // The rendered structure is: <div><div class="px-4 flex flex-col gap-3">...parts...</div> <div class="...usage...">...</div></div>
    // Content parts are direct children of the flex container
    const contentContainer = el.querySelector(".flex.flex-col.gap-3");
    if (contentContainer) {
      for (const child of Array.from(contentContainer.children) as HTMLElement[]) {
        const childTag = child.tagName.toLowerCase();
        if (childTag === "thinking-block") {
          const thinkingContent = (child as any).content as string | undefined;
          if (thinkingContent?.trim()) {
            parts.push(
              `<details><summary>Thinking...</summary>\n\n${thinkingContent.trim()}\n\n</details>`,
            );
          }
        } else if (childTag === "markdown-block") {
          const mdContent =
            textSources[markdownIndex++] ?? ((child as any).content as string | undefined);
          if (mdContent?.trim()) {
            parts.push(mdContent.trim());
          }
        } else if (childTag === "tool-message") {
          const toolCall = (child as any).toolCall;
          const result = (child as any).result;
          if (toolCall) {
            const toolName = toolCall.name || "Tool Call";
            let argsStr = "";
            try {
              argsStr =
                typeof toolCall.arguments === "string"
                  ? JSON.stringify(JSON.parse(toolCall.arguments), null, 2)
                  : JSON.stringify(toolCall.arguments, null, 2);
            } catch {
              argsStr = String(toolCall.arguments ?? "");
            }

            const lines: string[] = [`**${toolName}**`];
            if (argsStr) {
              lines.push("Input");
              lines.push("```json\n" + argsStr + "\n```");
            }
            if (result) {
              const output =
                result.content
                  ?.filter((c: any) => c.type === "text")
                  .map((c: any) => c.text)
                  .join("\n") || "";
              if (output) {
                lines.push("Output");
                lines.push("```\n" + output + "\n```");
              }
            }
            parts.push(lines.join("\n"));
          }
        }
      }
    }
    // Usage / cost line — find the usage div that's a direct child of the top-level div
    const topDiv = el.querySelector(":scope > div");
    if (topDiv) {
      for (const child of Array.from(topDiv.children) as HTMLElement[]) {
        if (child.classList.contains("text-muted-foreground") && child.textContent?.includes("↑")) {
          parts.push("`" + child.textContent.trim() + "`");
          break;
        }
      }
    }
    return parts.filter(Boolean).join("\n\n");
  }

  // Fallback
  return el.innerText.trim();
}

/** Group consecutive same-tag message elements into turns. */
function groupTurns(): HTMLElement[][] {
  const all = Array.from(
    document.querySelectorAll("user-message, assistant-message"),
  ) as HTMLElement[];
  const turns: HTMLElement[][] = [];
  let cur: HTMLElement[] = [];
  let prevTag = "";
  for (const el of all) {
    const tag = el.tagName;
    if (tag !== prevTag && cur.length) {
      turns.push(cur);
      cur = [];
    }
    cur.push(el);
    prevTag = tag;
  }
  if (cur.length) turns.push(cur);
  return turns;
}

function extractTurnMarkdown(elements: HTMLElement[]): string {
  return elements
    .map((el) => extractMessageMarkdown(el))
    .filter(Boolean)
    .join("\n\n");
}

export function makeTurnCopyBtn(head: HTMLElement): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.setAttribute(COPY_ICON_ATTR, "1");
  btn.title = "Copy turn";
  btn.textContent = "📋";
  btn.style.cssText =
    "position:absolute;top:4px;right:4px;background:var(--card, oklch(0.18 0 0));border:1px solid var(--border, oklch(0.3 0 0));color:var(--foreground, oklch(0.9 0 0));cursor:pointer;padding:3px 5px;border-radius:4px;opacity:0;transition:opacity 0.15s;font-size:13px;line-height:1;z-index:10;";
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    const turns = groupTurns();
    const turn = turns.find((t) => t.includes(head)) ?? [head];
    const text = extractTurnMarkdown(turn);
    if (text) {
      navigator.clipboard.writeText(text).then(() => {
        btn.textContent = "✓";
        setTimeout(() => {
          btn.textContent = "📋";
        }, 1200);
      });
    }
  });
  return btn;
}

function startInlineEdit(msgEl: HTMLElement): void {
  if (msgEl.hasAttribute(EDIT_ACTIVE_ATTR)) return;
  msgEl.setAttribute(EDIT_ACTIVE_ATTR, "1");
  refreshBranchControls();

  // Extract current text
  const container = msgEl.querySelector(".user-message-container") as HTMLElement | null;
  // Prefer editText (a resubmittable form of the displayed command — e.g. skill bubbles
  // display `/progress [state:…] check` but edit `/progress check` so taskflow re-injects a
  // fresh state token instead of double-injecting; review M1). Falls back to the rendered
  // content for ordinary messages. Stamped onto the bubble by injectCopyIcons.
  const originalText =
    msgEl.dataset.piEditText ?? container?.innerText.trim() ?? msgEl.innerText.trim();

  // Detach the original children for restore on cancel instead of serializing
  // them. The bubble holds custom elements whose state lives in properties
  // (<plain-text-block>.content, <attachment-tile>.attachment), which an
  // innerHTML round-trip cannot bring back — moving the nodes keeps element
  // identity, Lit's markers, and those properties. Text/comment nodes come
  // along too, so the container looks exactly as empty as `innerHTML = ""`
  // made it (leftover whitespace text nodes would otherwise shift the editor).
  const contentTarget = container ?? msgEl;
  const savedNodes = document.createDocumentFragment();
  while (contentTarget.firstChild) savedNodes.appendChild(contentTarget.firstChild);

  // Hide hover buttons while editing
  const branchWrap = msgEl.querySelector(`[${BRANCH_ICON_ATTR}]`) as HTMLElement | null;
  const copyBtn = msgEl.querySelector(`[${COPY_ICON_ATTR}]`) as HTMLElement | null;
  if (branchWrap) branchWrap.style.display = "none";
  if (copyBtn) copyBtn.style.display = "none";

  // Build edit UI
  const editWrap = document.createElement("div");
  editWrap.style.cssText = "display:flex;flex-direction:column;gap:4px;width:100%;";

  const textarea = document.createElement("textarea");
  textarea.value = originalText;
  textarea.style.cssText =
    "width:100%;min-height:60px;max-height:300px;resize:vertical;background:var(--card, oklch(0.18 0 0));color:var(--foreground, oklch(0.9 0 0));border:1px solid oklch(0.5 0.15 145);border-radius:4px;padding:8px;font-family:inherit;font-size:inherit;line-height:1.5;box-sizing:border-box;";

  const btnRow = document.createElement("div");
  btnRow.style.cssText = "display:flex;gap:4px;justify-content:flex-end;";

  const cancelBtn = document.createElement("button");
  cancelBtn.textContent = "✕";
  cancelBtn.title = "Cancel";
  cancelBtn.style.cssText =
    "background:var(--card, oklch(0.18 0 0));border:1px solid var(--border, oklch(0.3 0 0));color:var(--foreground, oklch(0.9 0 0));cursor:pointer;padding:3px 8px;border-radius:4px;font-size:13px;";

  const sendBtn = document.createElement("button");
  sendBtn.textContent = "✓";
  sendBtn.title = "Send edited message";
  sendBtn.style.cssText =
    "background:oklch(0.35 0.15 145);border:1px solid oklch(0.5 0.15 145);color:oklch(0.95 0 0);cursor:pointer;padding:3px 8px;border-radius:4px;font-size:13px;";

  btnRow.appendChild(cancelBtn);
  btnRow.appendChild(sendBtn);
  editWrap.appendChild(textarea);
  editWrap.appendChild(btnRow);

  // Replace content with editor
  contentTarget.appendChild(editWrap);
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);

  // Auto-resize textarea to fit content
  const autoResize = () => {
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 300) + "px";
  };
  textarea.addEventListener("input", autoResize);
  autoResize();

  const restore = () => {
    msgEl.removeAttribute(EDIT_ACTIVE_ATTR);
    refreshBranchControls();
    editWrap.remove();
    contentTarget.appendChild(savedNodes);
    if (branchWrap) branchWrap.style.display = "";
    if (copyBtn) copyBtn.style.display = "";
  };

  cancelBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    restore();
  });

  // Resolve the entryId at send time from the data-attribute injectCopyIcons keeps
  // current (not a closure captured when the editor opened) — the bubble DOM is reused
  // across history replacements, so a captured id can go stale mid-edit after a
  // tab/branch switch (crosstab branch-fail bug). Missing id ⇒ cancel instead of
  // resending against a wrong entry.
  const submitEdit = (text: string): void => {
    const entryId = msgEl.dataset.piEntryId;
    if (!entryId) {
      restore();
      return;
    }
    host.postMessage({ kind: "edit_and_resend", entryId, text });
  };

  sendBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const text = textarea.value.trim();
    if (!text) {
      restore();
      return;
    }
    submitEdit(text);
  });

  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      restore();
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      const text = textarea.value.trim();
      if (!text) {
        restore();
        return;
      }
      submitEdit(text);
    }
  });
}

export function makeBranchForkBtns(msgEl: HTMLElement): HTMLElement {
  const wrap = document.createElement("span");
  wrap.setAttribute(BRANCH_ICON_ATTR, "1");
  wrap.style.cssText =
    "position:absolute;top:4px;right:36px;display:flex;gap:2px;opacity:0;transition:opacity 0.15s;z-index:10;";

  const makeMiniBtn = (label: string, title: string, onClick: () => void) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.title = title;
    b.style.cssText =
      "background:var(--card, oklch(0.18 0 0));border:1px solid var(--border, oklch(0.3 0 0));color:var(--foreground, oklch(0.9 0 0));cursor:pointer;padding:3px 5px;border-radius:4px;font-size:13px;line-height:1;";
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  };

  wrap.appendChild(makeMiniBtn("✏", "Edit & resend", () => startInlineEdit(msgEl)));
  wrap.appendChild(
    makeMiniBtn("⎇", "Fork from here", () => {
      // Read the entryId at click time from the data-attribute injectCopyIcons keeps
      // current, not from a closure captured at injection — the bubble DOM is reused
      // across history replacements (crosstab branch-fail bug), so a captured id goes
      // stale after a tab/branch switch.
      const entryId = msgEl.dataset.piEntryId;
      if (entryId) host.postMessage({ kind: "fork_from", entryId });
    }),
  );
  return wrap;
}

type BranchSiblings = { index: number; total: number; prevId?: string; nextId?: string };

function branchControlsBlocked(): boolean {
  return (
    branchSwitchPending ||
    branchCompacting ||
    !!bridge?.state.isStreaming ||
    document.querySelector(`[${EDIT_ACTIVE_ATTR}]`) !== null
  );
}

function makeBranchNav(): HTMLElement {
  const nav = document.createElement("div");
  nav.setAttribute(BRANCH_NAV_ATTR, "1");
  nav.style.cssText = "margin:2px 16px 0;font-size:11px;";
  const make = (dir: "prev" | "next", label: string, title: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.piBranchDir = dir;
    b.textContent = label;
    b.title = title;
    return b;
  };
  const count = document.createElement("span");
  count.dataset.piBranchCount = "1";
  nav.append(
    make("prev", "\u2039", "Previous version"),
    count,
    make("next", "\u203A", "Next version"),
  );
  return nav;
}

/** One retry at a time; a bubble still not rendered by then schedules the next one. */
let branchNavRetryPending = false;

function setDataValue(el: HTMLElement, key: string, value: string | undefined): void {
  if (value === undefined) delete el.dataset[key];
  else if (el.dataset[key] !== value) el.dataset[key] = value;
}

/**
 * Stamp the siblings of a user item onto its bubble and keep the ‹ n/m › control in step. Rendered
 * bubbles are reused across history replacements, so the ids are written on every pass and read
 * at click time, never captured by a listener.
 */
function paintBranchNav(
  el: HTMLElement,
  siblings: BranchSiblings | undefined,
  blocked: boolean,
): void {
  let nav = Array.from(el.children).find((c) => c.hasAttribute(BRANCH_NAV_ATTR)) as
    | HTMLElement
    | undefined;
  if (!siblings) {
    nav?.remove();
    for (const key of ["piBranchPrev", "piBranchNext", "piBranchIndex", "piBranchTotal"])
      delete el.dataset[key];
    return;
  }
  setDataValue(el, "piBranchPrev", siblings.prevId);
  setDataValue(el, "piBranchNext", siblings.nextId);
  setDataValue(el, "piBranchIndex", String(siblings.index));
  setDataValue(el, "piBranchTotal", String(siblings.total));
  if (!nav) {
    // <user-message> renders into its own light DOM, and lit's first commit appends at the end of
    // the element. The body MutationObserver runs before that commit, so a nav added then would
    // stay above the bubble. Wait for the first render so the nav always follows the bubble.
    const lit = el as HTMLElement & { hasUpdated?: boolean; updateComplete?: Promise<unknown> };
    if (lit.hasUpdated === false) {
      if (!branchNavRetryPending && lit.updateComplete) {
        branchNavRetryPending = true;
        void lit.updateComplete.then(
          () => {
            branchNavRetryPending = false;
            refreshBranchControls();
          },
          () => {
            branchNavRetryPending = false;
          },
        );
      }
      return;
    }
    nav = makeBranchNav();
    el.appendChild(nav);
  }
  const count = nav.querySelector("[data-pi-branch-count]") as HTMLElement;
  const label = `${siblings.index}/${siblings.total}`;
  if (count.textContent !== label) count.textContent = label;
  const prev = nav.querySelector('[data-pi-branch-dir="prev"]') as HTMLButtonElement;
  const next = nav.querySelector('[data-pi-branch-dir="next"]') as HTMLButtonElement;
  prev.disabled = blocked || siblings.prevId === undefined;
  next.disabled = blocked || siblings.nextId === undefined;
}

/** The branch row (renderers.ts): hidden once a user or assistant item follows it, and while a run streams. */
function paintBranchRows(msgs: any[], blocked: boolean): void {
  const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-pi-branch-row]"));
  let k = 0;
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m?.role !== "custom" || m.customType !== "branchPoint") continue;
    const row = rows[k++];
    if (!row) break;
    const followed = msgs
      .slice(i + 1)
      .some(
        (n) => n?.role === "user" || n?.role === "user-with-attachments" || n?.role === "assistant",
      );
    row.hidden = followed || !!bridge.state.isStreaming;
    for (const b of Array.from(row.querySelectorAll<HTMLButtonElement>("button")))
      b.disabled = blocked || !b.hasAttribute("data-pi-branch-go");
  }
}

function refreshBranchControls(): void {
  if (!bridge) return;
  const msgs = bridge.state.messages as any[];
  const blocked = branchControlsBlocked();
  const users = msgs.filter((m) => m?.role === "user" || m?.role === "user-with-attachments");
  const els = Array.from(document.querySelectorAll<HTMLElement>("user-message"));
  els.forEach((el, i) =>
    paintBranchNav(el, users[i]?.siblings as BranchSiblings | undefined, blocked),
  );
  paintBranchRows(msgs, blocked);
}

function onBranchClick(e: MouseEvent): void {
  const button = (e.target as Element | null)?.closest?.(
    "button[data-pi-branch-dir], button[data-pi-branch-go]",
  ) as HTMLButtonElement | null | undefined;
  if (!button) return;
  e.stopPropagation();
  if (button.disabled || branchControlsBlocked()) return;
  const dir = button.dataset.piBranchDir;
  const entryId = dir
    ? button.closest<HTMLElement>("user-message")?.dataset[
        dir === "prev" ? "piBranchPrev" : "piBranchNext"
      ]
    : button.dataset.piBranchGo;
  const sessionId = composer.sessionId;
  if (!entryId || !sessionId) return;
  branchSwitchPending = true;
  host.postMessage({ kind: "branch_switch", entryId, sessionId });
  refreshBranchControls();
}

function injectCopyIcons(): void {
  // A test file's environment teardown removes the DOM globals while a native timer that calls
  // this (the history handler's 200 ms pass) can still be pending. A real webview keeps its
  // document, so the early return changes nothing there.
  if (typeof document === "undefined") return;
  const turns = groupTurns();

  const allMsgEls = Array.from(
    document.querySelectorAll("user-message, assistant-message"),
  ) as HTMLElement[];

  for (const turn of turns) {
    const first = turn[0]!;

    // Refresh the branch/fork entryId for user-message turns on EVERY pass — BEFORE the
    // copy-icon early-continue below. Rendered bubbles are reused across history
    // replacements (lit `repeat` keys are `msg:${timestamp}:${index}`, or `msg:${index}` when
    // a message has no timestamp; a bubble is reused while its key matches), so a reused
    // bubble that keeps its copy button after a tab/branch switch would otherwise retain a
    // STALE entryId in its edit/fork handlers (crosstab branch-fail bug). We stamp the
    // current entryId onto a data-attribute those handlers read at click time. The id is
    // the one embedded on the message object (B2-1), not entryIds[] by index, which
    // desyncs when skill-invocation splits or custom markers interleave.
    if (first.tagName.toLowerCase() === "user-message") {
      const userEls = allMsgEls.filter((el) => el.tagName.toLowerCase() === "user-message");
      const userIdx = userEls.indexOf(first);
      const msgs = bridge.state.messages as any[];
      let userCount = 0;
      let entryId: string | undefined;
      let editText: string | undefined;
      for (const m of msgs) {
        if (m && (m.role === "user" || m.role === "user-with-attachments")) {
          if (userCount === userIdx) {
            entryId = m.entryId as string | undefined;
            editText = m.editText as string | undefined;
            break;
          }
          userCount++;
        }
      }
      if (entryId) {
        first.dataset.piEntryId = entryId;
        // Refresh the resubmittable edit text every pass (bubbles are reused across history
        // replacements). Clear a stale one when the reused bubble has none (review M1).
        if (typeof editText === "string") first.dataset.piEditText = editText;
        else delete first.dataset.piEditText;
        if (!first.querySelector(`[${BRANCH_ICON_ATTR}]`)) {
          if (getComputedStyle(first).position === "static") first.style.position = "relative";
          const bfBtns = makeBranchForkBtns(first);
          first.appendChild(bfBtns);
          for (const el of turn) {
            el.addEventListener("mouseenter", () => {
              bfBtns.style.opacity = "1";
            });
            el.addEventListener("mouseleave", () => {
              bfBtns.style.opacity = "0";
            });
          }
        }
      }
    }

    if (first.querySelector(`[${COPY_ICON_ATTR}]`)) continue;
    const pos = getComputedStyle(first).position;
    if (pos === "static") first.style.position = "relative";
    const btn = makeTurnCopyBtn(first);
    first.appendChild(btn);

    // Show on hover over any element in the turn
    for (const el of turn) {
      el.addEventListener("mouseenter", () => {
        btn.style.opacity = "1";
      });
      el.addEventListener("mouseleave", () => {
        btn.style.opacity = "0";
      });
    }
  }

  // Every user bubble, not only the first of a turn: two user items in a row are one turn.
  refreshBranchControls();
}

// ── Viewport width reporting ─────────────────────────────────────────────────

/** The mermaid column meter; the host uses its count as the `availableWidth` of extension transformers. */
let markdownColumns: (() => number) | undefined;
let reportedMarkdownColumns = 0;

function reportMarkdownColumns(): void {
  const columns = markdownColumns?.() ?? 0;
  if (columns > 0 && columns !== reportedMarkdownColumns) {
    reportedMarkdownColumns = columns;
    host.postMessage({ kind: "markdown_columns", columns });
  }
}

// Called from 150 ms and 200 ms timers: the same teardown case as injectCopyIcons.
function reportViewportWidth(): void {
  if (typeof document === "undefined") return;
  reportMarkdownColumns();
  const probe = document.createElement("span");
  probe.style.fontFamily = "var(--vscode-editor-font-family, monospace)";
  probe.style.fontSize = "var(--vscode-editor-font-size, 13px)";
  probe.style.visibility = "hidden";
  probe.style.position = "absolute";
  probe.textContent = "M";
  document.body.appendChild(probe);
  const charWidth = probe.getBoundingClientRect().width || 8;
  document.body.removeChild(probe);

  const container = root.querySelector("agent-interface") ?? root;
  const containerWidth = (container as HTMLElement).clientWidth || 600;
  const columns = Math.max(40, Math.floor(containerWidth / charWidth));
  host.postMessage({ kind: "ext_viewport_width", columns });
}

// ── Surface focus reporting ──────────────────────────────────────────────────
// This face tells the host when IT gains focus, so the host can resolve
// `{to:"activeSurface"}` from an explicit self-report instead of inferring it
// from arbitrary inbound traffic (the prior approach mistook housekeeping
// messages like `ext_viewport_width` for a focus signal). Exported as small,
// injectable units (not wired straight into `main()`) so the throttle and the
// dual-listener wiring are each unit-testable without booting the whole entry.

/** Leading-edge throttle window for `surface_focus`, in ms. */
export const SURFACE_FOCUS_THROTTLE_MS = 150;

/**
 * Build a throttled `surface_focus` sender. Fires on the leading edge and
 * drops calls inside the window; `now` is injectable for tests. No local
 * "do I have focus" flag is kept — `blur` is deliberately not observed, since
 * a platform where `blur` never fires inside a VS Code webview would leave
 * such a flag stuck and this face would stop reporting focus forever. The
 * throttle alone is enough to bound the volume.
 */
export function createSurfaceFocusReporter(
  post: (msg: { kind: "surface_focus" }) => void,
  now: () => number = Date.now,
): () => void {
  let lastReportAt = -Infinity;
  return () => {
    const t = now();
    if (t - lastReportAt < SURFACE_FOCUS_THROTTLE_MS) return;
    lastReportAt = t;
    post({ kind: "surface_focus" });
  };
}

/**
 * Hand the host's custom overlay messages to the overlay `overlay()` returns: open, update (the
 * lines, actions, markdown, and the revision a click on a line names) and close.
 */
export function registerCustomOverlay(
  bus: MsgBus,
  overlay: () => OverlayCustom,
  ofAnotherSession: (sessionId: string | undefined) => boolean = () => false,
): void {
  // An open or update of another session's overlay is not drawn: that session's overlay is held by
  // the host and comes again when a face shows its session. A message that names no session is
  // drawn wherever it comes.
  bus.register("ext_custom_open", (msg) => {
    if (ofAnotherSession((msg as any).sessionId)) return;
    overlay().open(
      (msg as any).overlayId,
      (msg as any).lines,
      (msg as any).actions,
      (msg as any).markdown,
      (msg as any).rev,
      (msg as any).sessionId,
    );
  });
  bus.register("ext_custom_update", (msg) => {
    if (ofAnotherSession((msg as any).sessionId)) return;
    if (overlay().overlayId === (msg as any).overlayId) {
      overlay().updateContent(
        (msg as any).lines,
        (msg as any).actions,
        (msg as any).markdown,
        (msg as any).rev,
      );
    }
  });
  bus.register("ext_custom_close", (msg) => {
    // Receiver-side validation (b:36): only close if the id matches the overlay
    // currently shown — symmetric with ext_custom_update's guard. Without this, a
    // delayed close for extension A (host abort/timeout) would tear down extension
    // B's overlay that opened in the interim.
    if (overlay().overlayId === (msg as any).overlayId) overlay().close();
  });
}

/**
 * Wire the reporter to both `window` "focus" and `document` "pointerdown"
 * (capture phase). Both are wired because this repo has not measured whether
 * `window` "focus" reliably fires inside a VS Code webview (iframe):
 * "pointerdown" reliably catches a click-driven focus change, "focus" catches
 * a keyboard-driven one (e.g. switching editor groups without a click) that a
 * pointer handler alone would miss.
 */
export function wireSurfaceFocusReporting(
  win: Pick<Window, "addEventListener">,
  doc: Pick<Document, "addEventListener">,
  post: (msg: { kind: "surface_focus" }) => void,
  now?: () => number,
): void {
  const report = createSurfaceFocusReporter(post, now);
  win.addEventListener("focus", report);
  doc.addEventListener("pointerdown", report, true);
}

// ── Message dispatch wiring (P4 §6): build the MsgBus and register per-kind
//    handlers. Extracted from main() so registration reads as one unit; all the
//    handlers close over the module-scope singletons built in main() steps 5–8. ──
function registerViewHandlers(): void {
  // `turn_done` is no longer handled here. It used to scan the assistant's reply
  // for a `[pj:xxx]` tag and push a project_select, a third writer of the project
  // selector alongside the state-file read and taskflow's own post-turn callback.
  // Reading the model's own prose back as control input was never designed —
  // the state file is the authority — so the block is gone and the kind is
  // classified bridge-only (agent-proxy consumes it).
  // Re-inject copy/fork/branch buttons after messages update (entryIds refreshed on turn_end)
  // The wait of a branch switch ends here, after the pass that stamps the new ids: until then a
  // reused bubble still carries the old ones.
  bus.register("history", () =>
    setTimeout(() => {
      branchSwitchPending = false;
      injectCopyIcons();
    }, 200),
  );
  bus.register("history", () => {
    historySinceTransition = true;
    postDiscardNoticeIfDue();
  });
  bus.register("snapshot", (msg) => {
    ensureTransitionGuard();
    const snap = (msg as any).data;
    // W3: record the displayed session so tool caches can be attributed and pruned
    // by owner (08-design §5.4). The order differs by trigger: a tab switch sends history, then the
    // snapshot, then the dialogs of the session, then tabs; an init sends the snapshot, then
    // history, then the dialogs.
    const ownerChanges = snap.sessionId !== composer.sessionId || composer.transitioning;
    const wasBound = composer.sessionId !== "";
    if (!composer.transitioning) captureComposer();
    const resolved = composer.current.resolution.revision;
    if (!composer.bind(snap.sessionId, snap.composer)) return;
    hideDialogsOfOtherSessions(snap.sessionId);
    if (ownerChanges) {
      composingInput = false;
      paintComposer();
      // One editor serves every tab, so the reasons it refused attachments belong to the session
      // they came from. A send does not come through here and leaves them.
      const editor = composerEditor();
      if (editor) editor.attachmentErrors = [];
      // A file still being read for the session left is dropped, unless the switch is the regeneration
      // that hands its draft to this session, or this is the first session the editor shows.
      const regenerating = transitionReason === "regenerate";
      transitionReason = undefined;
      if (wasBound && !regenerating && editor?.discardRunningAttachmentActions())
        discardNoticeOwed = true;
      const rejected = rejectedComposers.get(snap.sessionId);
      if (rejected) showComposerRejection(snap.sessionId, rejected.reason);
      else hideComposerRejection();
    } else if (composer.current.resolution.revision !== resolved) {
      paintComposer();
    } else {
      // Snapshots of the shown session arrive throughout a run: they must not touch what is typed.
      paintComposerSelectors();
    }
    postDiscardNoticeIfDue();
    const textarea = getTextarea();
    if (textarea) textarea.disabled = false;
    writeLockView?.paint();
    setDisplayedSession(snap.sessionId);
    waitingNotice?.refresh();
    refreshStatusBar(snap);
    syncCopySessionIdBtn(copySessionIdBtn);
    refreshCheckpointBar(snap);
    refreshTodolistStatus(snap);
    queueChips.setState(snap.queue);
    // Reconcile the activity indicator from the authoritative snapshot. run_start
    // / run_end events are dropped for background sessions, so on switching into
    // a tab whose streaming state changed while inactive the indicator would be
    // stale; the snapshot corrects it. Idempotent with the run_* handlers. (P)
    refreshActivity(snap.streaming ? "run_start" : "run_end");
    branchCompacting = snap.compacting === true;
    refreshBranchControls();
  });
  bus.register("queue_state", (msg) => queueChips.setState(msg as any));
  bus.register("compose_request", (msg) =>
    host.postMessage({
      kind: "compose_draft",
      requestId: (msg as any).requestId,
      text: getTextarea()?.value ?? "",
    }),
  );
  bus.register("run_start", () => {
    refreshActivity("run_start");
    refreshBranchControls();
    clearCacheWarmingLabel();
    // A refused send's banner stays: a run starting is what the refusal was about, and the
    // restore button ends with the banner (dismissed, replaced, or the next send).
    if (!bannerRejects) hideBanner();
  });
  bus.register("run_end", () => {
    refreshActivity("run_end");
    refreshBranchControls();
  });
  bus.register("fault", (msg) => {
    refreshActivity("fault");
    // A fault can be the only answer to a switch (no history follows), so it ends the wait too.
    branchSwitchPending = false;
    refreshBranchControls();
    showBanner((msg as any).error ?? "Unknown error");
  });
  bus.register("session_up", () => {
    hideBanner();
    focusMessageInput();
  });

  // Overlay / dialog / picker / editor (entry)
  bus.register("relay_key", (msg) => handleRelayKey((msg as any).key));
  bus.register("confirm", (msg) => {
    if (ofAnotherSession((msg as any).sessionId)) return;
    if (
      writeLockView?.holdQuestion({ dialogId: (msg as any).confirmId, text: (msg as any).message })
    )
      return;
    dialogSessions.confirm = (msg as any).sessionId ?? "";
    overlayConfirm.open((msg as any).confirmId, (msg as any).message, (msg as any).buttons);
  });
  bus.register("ask_user", (msg) => {
    const questions = ((msg as any).questions ?? []) as { question?: unknown }[];
    if (
      !ofAnotherSession((msg as any).sessionId) &&
      writeLockView?.holdQuestion({
        dialogId: (msg as any).dialogId,
        text: questions
          .map((q) => (typeof q.question === "string" ? q.question : ""))
          .filter((q) => q)
          .join(" / "),
      })
    )
      return;
    receiveAskUser(msg as any);
  });
  bus.register("input", (msg) => {
    if (ofAnotherSession((msg as any).sessionId)) return;
    if (writeLockView?.holdQuestion({ dialogId: (msg as any).inputId, text: (msg as any).message }))
      return;
    dialogSessions.input = (msg as any).sessionId ?? "";
    overlayInput.open(
      (msg as any).inputId,
      (msg as any).message,
      (msg as any).placeholder,
      (msg as any).allowEmpty,
      (msg as any).value,
      (msg as any).multiline,
      (msg as any).secret,
      (msg as any).link,
    );
  });
  bus.register("info", (msg) => {
    overlayInfo.open((msg as any).title, (msg as any).body, (msg as any).copyText);
  });
  bus.register("markdown_doc", (msg) => {
    const m = msg as Extract<ViewBoundMsg, { kind: "markdown_doc" }>;
    if (typeof m.title !== "string" || typeof m.markdown !== "string") return;
    overlayMarkdownDoc.open(m.title, m.markdown);
  });
  bus.register("file_preview", (msg) => {
    const m = msg as Extract<ViewBoundMsg, { kind: "file_preview" }>;
    if (typeof m.path !== "string" || typeof m.text !== "string") return;
    overlayPreview.open(m.path, m.text, m.line, m.truncated === true);
  });
  bus.register("diff_view", (msg) => {
    const m = msg as Extract<ViewBoundMsg, { kind: "diff_view" }>;
    if (typeof m.title !== "string" || typeof m.text !== "string") return;
    overlayDiff.open(m.title, m.text, m.truncated === true);
  });
  // Host-driven dismiss of an open Category-A dialog (ext UI abort/timeout). Each
  // overlay's cancel/close posts its null result so the host's pending promise
  // resolves; all are guarded to no-op when nothing is open.
  bus.register("dismiss_dialog", (msg) => {
    // Scoped by `dialogId` when the host names one: a flow aborting its own
    // dialog must not close a dialog another flow opened in the meantime.
    const dialogId: string | undefined = (msg as any).dialogId;
    writeLockView?.questionGone(dialogId);
    dismissAskUser(dialogId);
    overlayConfirm.cancel(dialogId);
    overlayInput.cancel(dialogId);
    dismissItemPicker({
      pendingPickerId: () => gpickerId,
      clearPendingPickerId: () => {
        gpickerId = "";
      },
      close: () => itemPicker.close(),
    })(dialogId);
  });
  bus.register("ui_config", (msg) => {
    const modeBefore = modeSelect.value;
    const taskflowBefore = taskflowEnabled;
    const showRoleMode = (msg as any).enableRoleMode !== false;
    modeSelectShown = showRoleMode;
    modeSelect.style.display = showRoleMode ? "" : "none";
    roleBtn.style.display = showRoleMode ? "" : "none";

    const showTaskflow = (msg as any).enableTaskflow === true;
    taskflowEnabled = showTaskflow;
    projectSelect.style.display = showTaskflow ? "" : "none";
    projectExploreBtn.style.display = showTaskflow ? "" : "none";
    projectCreateBtn.style.display = showTaskflow ? "" : "none";

    contextRow.style.display = showRoleMode || showTaskflow ? "flex" : "none";

    if (openBrowserBtn) {
      openBrowserBtn.style.display =
        (msg as any).browserChatAvailable === true ? "inline-flex" : "none";
    }
    if (copyPowerUrlBtn) {
      copyPowerUrlBtn.style.display =
        (msg as any).browserListUrlAvailable === true ? "inline-flex" : "none";
    }
    browserSessionsBtn.style.display =
      typeof (window as any).__PI_START_LIST_PATH__ === "string" ? "inline-flex" : "none";
    browserCloseTabBtn.style.display =
      (msg as any).browserCloseTabAvailable === true ? "inline-flex" : "none";
    if (closeSessionBtn) {
      closeSessionBtn.style.display =
        (msg as any).closeSessionAvailable === true ? "inline-flex" : "none";
    }
    writeLockView?.paint();
    hideUnservedControls();

    applyThinkingVisibility(document.body, readHideThinking(msg as any));

    const nextMermaid = readMermaidSettings((msg as any).mermaid);
    if (JSON.stringify(nextMermaid) !== JSON.stringify(mermaidSettings)) {
      mermaidSettings = nextMermaid;
      rerenderTranscript(document);
    }

    // pi's markdown.showLinkUrls: the transcript's link targets come and go in place.
    setLinkTargetsShown(ui, readShowLinkUrls(msg as any));

    const modes = (msg as any).modes as ({ value: string; label: string } | string)[] | undefined;
    if (modes && modes.length > 0) {
      while (modeSelect.options.length > 1) modeSelect.remove(1);
      for (const m of modes) {
        const opt = document.createElement("option");
        if (typeof m === "string") {
          opt.value = m;
          opt.textContent = m;
        } else {
          opt.value = m.value;
          opt.textContent = m.label;
        }
        modeSelect.appendChild(opt);
      }
      // Removing the picked option reset the select; pick it again if it is still offered.
      if ([...modeSelect.options].some((o) => o.value === modeBefore)) {
        modeSelect.value = modeBefore;
      }
    }
    // A hidden select must not keep putting its mode into the input.
    if (!showRoleMode) modeSelect.value = "";

    if (!showRoleMode) composer.chooseMode("");
    if (taskflowBefore !== showTaskflow || modeSelect.value !== modeBefore) rebuildPrefixes();
  });
  bus.register("model_catalog", (msg) => {
    if (msg.kind !== "model_catalog") {
      return;
    }
    if (msg.open) {
      modelRequestId = msg.requestId;
      modelPicker.setTitle(MODEL_CATALOG_STATUS_TITLES[msg.status]);
      // open() is overridden below to accept the active model id.
      (modelPicker as any).open(msg.models, msg.activeId, msg.query);
    } else if (modelPicker.isOpen && modelRequestId === msg.requestId) {
      activeModelId = msg.activeId;
      modelPicker.setTitle(MODEL_CATALOG_STATUS_TITLES[msg.status]);
      modelPicker.update(msg.models, (model) => `${model.provider}\0${model.id}`);
    }
  });
  bus.register("item_list", (msg) => openItemPicker(msg as any));
  bus.register("project_list", (msg) => {
    captureComposer();
    const { projects } = msg as Extract<ViewBoundMsg, { kind: "project_list" }>;
    projectSelect.innerHTML = "";
    const noneOpt = document.createElement("option");
    noneOpt.value = "(none)";
    noneOpt.textContent = "(none)";
    projectSelect.appendChild(noneOpt);
    for (const p of (projects as string[]) ?? []) {
      const opt = document.createElement("option");
      opt.value = p;
      opt.textContent = p;
      projectSelect.appendChild(opt);
    }
    // The rebuild above reset the select, so repaint it from the composer even when the list was for
    // another session.
    if (composer.resolve(msg as Extract<ViewBoundMsg, { kind: "project_list" }>)) paintComposer();
    else paintComposerSelectors();
  });
  bus.register("project_created", (msg) => {
    if (msg.kind !== "project_created" || !projectCreation) return;
    const pending = projectCreation;
    projectCreation = undefined;
    if (
      msg.project &&
      msg.requestId === pending.requestId &&
      msg.sessionId === composer.sessionId &&
      pending.revision === composer.current.revision
    ) {
      composer.chooseProject(msg.project);
      paintComposer();
    }
  });
  bus.register("composer_transition", (msg) => {
    if (msg.kind !== "composer_transition") return;
    ensureTransitionGuard();
    if (!composer.transitioning) captureComposer();
    if (composer.transition(msg.fromSessionId, msg.toSessionId, msg.bindingRevision)) {
      const textarea = getTextarea();
      if (textarea) textarea.disabled = true;
      transitionReason = msg.reason;
      historySinceTransition = false;
      if (msg.reason !== "regenerate" && composerEditor()?.discardRunningAttachmentActions())
        discardNoticeOwed = true;
    } else if (composer.needsResync) {
      // The transition missed is unknown, so no regeneration exempts what is running.
      transitionReason = undefined;
      historySinceTransition = false;
      if (composerEditor()?.discardRunningAttachmentActions()) discardNoticeOwed = true;
      host.postMessage({ kind: "init" });
      // A resync re-init starts a new renderer generation for the host's relay state, and
      // this renderer's overlays survive it: re-state the aggregate right away.
      reportRelayFocus();
    }
  });
  bus.register("composer_rejected", (msg) => {
    if (msg.kind !== "composer_rejected") return;
    rejectedComposers.set(msg.sessionId, { requestId: msg.requestId, reason: msg.reason });
    if (!composer.transitioning) captureComposer();
    showComposerRejection(msg.sessionId, msg.reason);
    if (msg.sessionId === composer.sessionId) bridge.state.setStreaming(false);
  });
  // Only Restricted access sends these (ui-guide.md, the page's part of the write lock); a page of
  // Restricted access draws them (write-lock-view.ts), any other page has no view and ignores them.
  bus.register("write_lock", (msg) => writeLockView?.update(msg as WriteLockMsg));
  bus.register("write_refused", (msg) => writeLockView?.refused(msg as WriteRefusedMsg));
  bus.register("inject_text", (msg) => {
    if (msg.kind !== "inject_text" || ofAnotherSession(msg.sessionId)) return;
    const text = (msg as any).text as string;
    if (!inputAcceptsInjection(getTextarea()?.value ?? "", (msg as any).ifEmpty)) return;
    let injected: string | null = null;
    if ((msg as any).replace) {
      composer.capture(text, [], true, composerGates());
      writeComposer(text);
      injected = text;
      focusMessageInput();
    } else if (!(msg as any).raw && text.startsWith("role:")) {
      replaceRolePrefix(text.trim());
    } else {
      injected = injectIntoInput(text, (msg as any).replaceBody === true);
    }
    // Persist the injected draft into the active tab's cache using the value we
    // just set — NOT a DOM read: ui.setInput is async (Lit property + rAF when
    // unmounted), so the textarea may not reflect it yet and a DOM read would
    // intermittently capture the stale/empty value. A /handoff creates+switches
    // to a new tab (pushing a `tabs` message) then injects; restoreTabState's
    // deferred rAF re-reads the cache, so seeding the correct value here keeps
    // the draft instead of clearing a no-cache new tab. (handoff editor carry-over)
    if (injected !== null) tabs.seedDraft(injected);
  });

  // Tree (entry)
  bus.register("tree_data", (msg) => {
    const td = msg as any;
    // T1/T3: a tree naming the session shown (or none — the session-less compat form) is shown;
    // another session's tree is dropped, open or held.
    if (ofAnotherSession(td.sessionId)) return;
    if (td.reshow) {
      // T3: the face shows the owner again; the held view and the summary state come back. A
      // re-show naming an instance the tree itself closed stays closed: its record could not
      // outlive the close that instance announced, so it answers and opens nothing.
      if (
        !overlayTree.reshow(
          td.nodes,
          td.leafId,
          td.filterMode,
          td.summary,
          td.sessionId,
          td.treeInstanceId,
        )
      )
        return;
      host.postMessage({ kind: "overlay_focus", active: true });
    } else if (overlayTree.isOpen) overlayTree.updateNodes(td.nodes, td.leafId);
    else {
      overlayTree.open(td.nodes, td.leafId, td.filterMode, td.sessionId, td.treeInstanceId);
      host.postMessage({ kind: "overlay_focus", active: true });
    }
  });
  bus.register("tree_refresh", (msg) => {
    const td = msg as any;
    // Refresh-only: do nothing if tree is closed (don't open it). A held tree (another
    // session's) is not refreshed either: the host re-sends it fresh on the re-show.
    if (ofAnotherSession(td.sessionId)) return;
    if (overlayTree.isOpen) overlayTree.updateNodes(td.nodes, td.leafId);
  });
  bus.register("tree_navigate_result", (msg) => {
    const m = msg as any;
    // T5: a move that ended while its face showed another session was not delivered; one that
    // names another session than the one shown (a refusal after a switch) is dropped here.
    if (ofAnotherSession(m.sessionId)) return;
    if (!m.success) {
      branchSwitchPending = false;
      refreshBranchControls();
    }
    if (!m.success && m.error) showBanner(m.error);
    // A move that asked for a summary (Shift+Enter) shows "Generating summary..." until it ends;
    // the host reports how it ended only here. `error: "cancelled"` means cancelled or aborted.
    // A success closes the tree, as a move without a summary does. ID 照合: only the operation
    // the result names ends a tagged wait — a stale result (e.g. an older plain move's) is
    // consumed by the plain slot alone and answers nothing.
    const answered = overlayTree.takeNavigateResult(m.operationId);
    if (answered === "summary") {
      if (!m.success) {
        if (m.error === "cancelled") overlayTree.showSummaryCancelled();
        else overlayTree.showSummaryFailed();
      } else {
        overlayTree.closeAfterSummaryMove();
      }
    }
    if (m.success && m.scrollToId) {
      // Scroll to the clicked entry after messages re-render
      const scrollId = m.scrollToId as string;
      const binding = composer.bindingGeneration;
      setTimeout(() => {
        // Locate the message carrying this entryId (B2-1), then map to its rendered
        // element by counting the user/assistant bubbles before it (custom markers
        // render as their own elements and are not in the user/assistant DOM set).
        // A re-init re-rendered the transcript meanwhile: the captured index is stale then.
        if (composer.bindingGeneration !== binding) return;
        // The same teardown case as injectCopyIcons.
        if (typeof document === "undefined") return;
        const msgs = bridge.state.messages as any[] | undefined;
        if (!msgs) return;
        const dataIdx = msgs.findIndex((m) => m && m.entryId === scrollId);
        if (dataIdx < 0) return;
        let domIdx = 0;
        for (let i = 0; i < dataIdx; i++) {
          const r = msgs[i]?.role;
          if (r === "user" || r === "user-with-attachments" || r === "assistant") domIdx++;
        }
        const msgEls = document.querySelectorAll("user-message, assistant-message");
        if (domIdx < msgEls.length) {
          const el = msgEls[domIdx] as HTMLElement;
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          el.style.outline = "2px solid oklch(0.65 0.15 145)";
          setTimeout(() => {
            el.style.outline = "";
          }, 2000);
        }
      }, 200);
    }
  });
  bus.register("show_branch_summary", (msg) => {
    if (ofAnotherSession((msg as any).sessionId)) return;
    const { parentId, summary, summaryId } = msg as any;
    const binding = composer.bindingGeneration;
    setTimeout(() => {
      if (composer.transitioning || composer.bindingGeneration !== binding) return;
      injectBranchSummary(parentId, summary, summaryId);
    }, 200);
  });
  bus.register("tree_summary_progress", (msg) => {
    if (ofAnotherSession((msg as any).sessionId)) return;
    // ID 照合: the event acts on the operation it names — the visible wait, or a held view's
    // (completed there, drawing nothing for another session's view).
    overlayTree.applySummaryEvent("progress", (msg as any).operationId, (msg as any).text);
  });
  bus.register("tree_summary_complete", (msg) => {
    if (ofAnotherSession((msg as any).sessionId)) return;
    overlayTree.applySummaryEvent("complete", (msg as any).operationId);
  });
  bus.register("tree_summary_cancelled", (msg) => {
    if (ofAnotherSession((msg as any).sessionId)) return;
    overlayTree.applySummaryEvent("cancelled", (msg as any).operationId);
  });
  bus.register("tree_summary_failed", (msg) => {
    if (ofAnotherSession((msg as any).sessionId)) return;
    overlayTree.applySummaryEvent("failed", (msg as any).operationId);
  });
  bus.register("tree_label_updated", (msg) => {
    if (ofAnotherSession((msg as any).sessionId)) return;
    overlayTree.updateLabel((msg as any).entryId, (msg as any).label);
  });
  // T3b: the face re-initialises; the host has dropped its records. Close what is shown and
  // discard every held view, answering nothing. The instance cutoff the host names limits the
  // discard to state opened up to it.
  bus.register("tree_close", (msg) => overlayTree.discardAll((msg as any).treeInstanceId));

  // Extension UI category B/C (entry)
  bus.register("ext_status", (msg) => {
    const m = msg as any;
    if (m.text === undefined) extStatusEntries.delete(m.key);
    else extStatusEntries.set(m.key, m.text);
    refreshExtStatusRow();
  });
  bus.register("ext_working_message", (msg) => {
    extWorkingMessage = (msg as any).message;
    // Re-decorate from the raw base label to avoid double-appending (thinking: ...)
    setActivityText(decorateActivityLabel(rawActivityBase));
  });
  bus.register("ext_widget", (msg) => {
    const m = msg as Extract<ViewBoundMsg, { kind: "ext_widget" }>;
    refreshExtWidget(m.key, m.lines, m.placement);
  });
  registerCustomOverlay(bus, () => overlayCustom, ofAnotherSession);
  bus.register("ext_header", (msg) => extHeader.update((msg as any).lines));
  bus.register("ext_footer", (msg) => extFooter.update((msg as any).lines));
  bus.register("ext_editor_component", (msg) => extEditorRegion.update((msg as any).lines));
  bus.register("system_prompt", (msg) => {
    if ((msg as any).hidden) {
      systemPromptPanel.style.display = "none";
    } else {
      systemPromptPanel.style.display = "block";
      systemPromptTextarea.value = (msg as any).text ?? "";
    }
  });

  // Feature modules (tabs / auth / tools / completion)
  bus.register("save_tab_view", () => {
    // Snapshot the current (outgoing) tab's view-state before incoming history/
    // snapshot mutate the DOM, so the previous tab keeps its own scroll/draft (B1 #7).
    if (tabs.activeTabId) tabs.saveTabState(tabs.activeTabId);
  });
  bus.register("tabs", (msg) => {
    if (msg.kind === "tabs") {
      for (const transfer of msg.composerTransfers ?? [])
        composer.transfer(transfer.fromSessionId, transfer.toSessionId, transfer.revision);
    }
    const tabMsg = msg as any;
    tabs.handleTabs(tabMsg.tabs, tabMsg.activeTabId, tabMsg.statuses, tabMsg.bindings);
    applyWorktreeBindings(tabMsg.bindings);
    waitingNotice?.handleTabs(tabMsg.tabs, tabMsg.statuses);
  });
  bus.register("session_bindings", (msg) => {
    if (msg.kind !== "session_bindings") return;
    tabs.handleBindings(msg.bindings);
    applyWorktreeBindings(msg.bindings);
  });
  bus.register("session_statuses", (msg) => {
    if (msg.kind !== "session_statuses") return;
    tabs.handleStatuses(msg.statuses);
    waitingNotice?.handleStatuses(msg.statuses);
  });
  bus.register("auth_providers", (msg) => {
    const m = msg as any;
    // `open` marks an explicit /auth-style request; plain status pushes only
    // refresh the rows so a finished login can't pop a closed panel back open.
    if (m.open) authPanel.open(m.providers ?? []);
    else authPanel.refresh(m.providers ?? []);
  });
  bus.register("oauth_browser", (msg) => {
    if (msg.kind !== "oauth_browser") return;
    authPanel.appendOAuthInfo(
      msg.instructions,
      msg.notOpened ? msg.url : undefined,
      msg.userCode === undefined
        ? undefined
        : {
            url: msg.url,
            userCode: msg.userCode,
            offerOpen: msg.offerOpen === true,
            offerCopy: msg.offerCopy === true,
          },
      msg.openHere ? msg.url : undefined,
    );
  });
  bus.register("auth_done", (msg) => authPanel.finalizeLogin(msg as any));
  bus.register("tool_list", (msg) => {
    const m = msg as any;
    toolsPanel.open(m.tools ?? [], m.yamlPath ?? null, m.scope ?? "none", m.featureEnabled ?? true);
  });
  bus.register("providers_list", (msg) => {
    const m = msg as any;
    providersPanel.receive(
      m.providers ?? [],
      m.configPath ?? "",
      m.error,
      m.focus,
      m.open === true,
      m.unparsable === true,
      m.modelsDevEnabled === true,
      m.rebuild === true,
    );
  });
  bus.register("models_dev_catalog", (msg) => providersPanel.receiveModelsDevCatalog(msg as any));
  bus.register("models_dev_models", (msg) => providersPanel.receiveModelsDevModels(msg as any));
  bus.register("models_dev_preview", (msg) => providersPanel.receiveModelsDevPreview(msg as any));
  bus.register("models_dev_result", (msg) => providersPanel.receiveModelsDevResult(msg as any));
  bus.register("settings_state", (msg) => {
    const m = msg as any;
    settingsPanel.receiveState(m.snapshot ?? null, m.open === true, m.error);
  });
  bus.register("settings_write_result", (msg) => {
    const m = msg as any;
    settingsPanel.receiveWriteResult(m.key, m.outcome);
  });
  bus.register("model_thinking_state", (msg) => {
    const m = msg as any;
    settingsPanel.receiveModels(m.list ?? null, m.error);
  });
  bus.register("model_thinking_result", (msg) => {
    const m = msg as any;
    settingsPanel.receiveModelResult(m.provider, m.modelId, m.outcome);
  });
  bus.register("decision_server_check_result", (msg) => {
    const m = msg as any;
    settingsPanel.receiveServerCheck(m.name, m.result);
  });
  bus.register("cmd_catalog", (msg) => completions.setCatalog((msg as any).commands ?? []));
  bus.register("open_cmd_menu", () => completions.triggerSlashInsertion());
  bus.register("cmd_arg_results", (msg) => {
    const m = msg as any;
    completions.receiveArgResults(m.requestId, m.items ?? []);
  });
  bus.register("file_results", (msg) => {
    // Drop file_results that arrive after the @-completion was closed: a late
    // reply must not repopulate a dismissed overlay with stale entries (D-e).
    if (!completions.file.active) return;
    completions.file.render((msg as any).files ?? [], (msg as any).truncated === true);
  });
}

// ── Global keyboard / outside-click listeners (entry main() step 11) ─────────

function installGlobalKeyListeners(): void {
  // Global keydown (capture) for overlay keyboard navigation. The overlays are asked from the one
  // drawn on top down (the z-index ladder above OverlayConfirm in overlays.ts): confirmation,
  // input, info card, checkpoint diff, file preview, extension overlay, tree, then the
  // completions. The diff and the preview share a level and the diff is appended to the page
  // after the preview (main()), so the diff is drawn on top and is asked first.
  // The sidebar's tab drop-down is asked after the modal overlays and before the completions:
  // a completion list stays open when the focus leaves the input (no blur handling), and
  // would otherwise take the arrows, Enter and Escape meant for the drop-down.
  document.addEventListener(
    "keydown",
    (e) => {
      if (overlayConfirm.isOpen) {
        overlayConfirm.handleKey(e);
        return;
      }
      if (overlayInput.isOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopImmediatePropagation();
          overlayInput.cancel();
        }
        return;
      }
      if (overlayInfo.isOpen) {
        overlayInfo.handleKey(e);
        return;
      }
      if (overlayMarkdownDoc.isOpen) {
        overlayMarkdownDoc.handleKey(e);
        return;
      }
      if (overlayDiff.isOpen) {
        overlayDiff.handleKey(e);
        return;
      }
      if (overlayPreview.isOpen) {
        overlayPreview.handleKey(e);
        return;
      }
      if (overlayCustom.isOpen) {
        overlayCustom.handleKey(e);
        return;
      }
      if (overlayTree.isOpen) {
        overlayTree.handleKey(e);
        return;
      }
      if (tabs.picker?.handleKey(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (completions.file.active) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          e.stopImmediatePropagation();
          completions.file.moveDown();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          e.stopImmediatePropagation();
          completions.file.moveUp();
        } else if (e.key === "Enter" || e.key === "Tab") {
          if (completions.file.active) {
            e.preventDefault();
            e.stopImmediatePropagation();
            completions.file.accept();
          }
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopImmediatePropagation();
          completions.file.close();
        }
        return;
      }
      if (completions.slash.active) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          e.stopImmediatePropagation();
          completions.slash.moveDown();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          e.stopImmediatePropagation();
          completions.slash.moveUp();
        } else if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          e.stopImmediatePropagation();
          completions.slash.accept();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopImmediatePropagation();
          completions.slash.close();
        }
      }
      if (completions.slash.active) return;
      const jump = jumpKeyAction(e, e.target, [ui, tabs.el]);
      if (jump) {
        e.preventDefault();
        jumpNav.run(jump);
      }
    },
    true,
  );

  // Paste into the shown extension overlay. Same precedence as the keydown chain above:
  // the overlays asked before overlayCustom there keep their own paste.
  document.addEventListener(
    "paste",
    (e) => {
      if (
        overlayConfirm.isOpen ||
        overlayInput.isOpen ||
        overlayInfo.isOpen ||
        overlayDiff.isOpen ||
        overlayMarkdownDoc.isOpen ||
        overlayPreview.isOpen
      ) {
        return;
      }
      if (overlayCustom.isOpen) overlayCustom.handlePaste(e);
    },
    true,
  );

  // Close overlays on outside click
  document.addEventListener("click", (e) => {
    if (completions.file.active && !completions.file.overlay.contains(e.target as Node)) {
      const ta = ui.querySelector("message-editor .rounded-xl textarea");
      if (e.target !== ta) completions.file.close();
    }
    if (completions.slash.active && !completions.slash.overlay.contains(e.target as Node)) {
      const ta = ui.querySelector("message-editor .rounded-xl textarea");
      if (e.target !== ta) completions.slash.close();
    }
  });
}

// File-link click delegation (specs/chat-search-filelink-design.md §4.2/§4.4):
// a single document-level listener resolves any click against the nearest
// `data-path` ancestor (written by the linkify pass) and asks the host to open
// it. Delegation (rather than a per-span listener) keeps this working across
// Lit re-renders that replace the underlying elements.
//
// F-006a: a click on a Markdown link (`<a href>` of a transcript `<markdown-block>`) that points at
// a file does the same. The click is stopped here so the webview host's own link handler (which
// would open an http(s) link and drop a relative one) never sees it; a link inside the page (`#…`)
// does nothing; any other link is left to the host. A middle click is held back the same way,
// because a page of Browser Access would otherwise open the link in a tab.
function installFileLinkClickHandler(): void {
  const openLink = (link: FileLinkClick): void => {
    // Restricted access opens no file in an editor: the link downloads it through the session the
    // page shows, in a browser tab of its own.
    const action = fileLinkAction(
      link,
      restrictedPage
        ? { filesPath: restrictedFilesPath ?? "", sessionId: getDisplayedSession() }
        : undefined,
    );
    if (action?.kind === "open_file") host.postMessage(action);
    else if (action?.kind === "download" && restrictedFilesPath) {
      openFileDownload(document, action.url);
    }
  };
  document.addEventListener("click", (e) => {
    const link = resolveFileLinkClick(e.target);
    if (link) {
      e.preventDefault();
      openLink(link);
      return;
    }
    const markdown = resolveMarkdownLinkClick(e.target, ui);
    if (!markdown) return;
    e.preventDefault();
    if (markdown.kind === "file") {
      e.stopPropagation();
      openLink(markdown.link);
    }
  });
  document.addEventListener("auxclick", (e) => {
    if (e.button === 1 && resolveMarkdownLinkClick(e.target, ui)) e.preventDefault();
  });
}

// ── Entry bootstrap (P4: single guarded main(); no top-level side effects) ──
// The 12-step init order below is fixed (08-design §6.3). It preserves the
// former implicit ordering: DOM/observer/listener/instantiation all run inside
// main(); nothing executes at module load. Message listener registration precedes
// bridge.initialize() so no inbound event is missed (the host sends snapshot/
// history/tabs only after receiving `init`).
function main(): void {
  // Copy buttons on iOS: a copy by selection, which does not add a URL representation that a
  // paste into a text field would take (ios-clipboard.ts).
  installIosClipboardWorkaround(window);

  // Step 1: storage backend.
  try {
    initStorage();
  } catch (e) {
    console.error("[pi-sdk] storage init failed:", e);
  }

  // Step 2: acquire the VS Code API (throws if called twice — main() runs once), then
  // wrap it so every existing host.postMessage call site stamps this surface's origin
  // without being edited individually (extension side resolves it back to a session).
  const api = acquireVsCodeApi();
  const surfaceId = (window as any).__PI_SURFACE_ID__ ?? "";
  const ownTabId = (window as any).__PI_TAB_ID__ ?? "";
  // Narrowed explicitly instead of `?? "sidebar"`: anything other than the baked
  // "editor" means sidebar, so an old shell without the bake keeps today's
  // behavior (strip visible) rather than silently hiding it.
  const surfaceKind: "sidebar" | "editor" =
    (window as any).__PI_SURFACE_KIND__ === "editor" ? "editor" : "sidebar";
  defaultSimpleMode = (window as any).__PI_DEFAULT_SIMPLE_MODE__ === true;
  simpleMode = defaultSimpleMode;
  seedSurfaceState(api, ownTabId);
  restrictedPage = (window as any).__PI_PAGE_HOST__ === "restricted";
  const filesPath = (window as any).__PI_FILES_PATH__;
  restrictedFilesPath =
    restrictedPage && typeof filesPath === "string" && filesPath ? filesPath : undefined;
  // A Restricted access page links more kinds of files, and its file links download them.
  setFileLinkSettings(
    restrictedPage ? { downloadPath: restrictedFilesPath, detect: RESTRICTED_PATH_DETECTION } : {},
  );
  host = {
    postMessage: (msg) => {
      // Restricted access: a viewer does not send what the host refuses to a viewer, and a page
      // whose connection is closed sends nothing. A message of the input box is answered here as
      // the host would answer it, so the box comes back.
      if (writeLockView && !writeLockView.mayPost(msg)) {
        const context = (msg as { kind?: string; context?: { requestId?: unknown } }).context;
        if ((msg as { kind?: string }).kind === "composer_dispatch" && context) {
          const answer = new MessageEvent("message", {
            data: {
              kind: "composer_rejected",
              requestId: typeof context.requestId === "string" ? context.requestId : "",
              sessionId: composer.sessionId ?? "",
              reason: writeLockView.refusalText(),
            },
          });
          // The composer records a send after it posted it: a closed page answers after that, as
          // the host would, so the answer can restore the text.
          if (writeLockView.connection === "open") window.dispatchEvent(answer);
          else queueMicrotask(() => window.dispatchEvent(answer));
        }
        return;
      }
      // U-C §4.2 item 3, aggregation: a component's `overlay_focus` post is re-stated as
      // the aggregate over the overlays this renderer still shows (`relayFocusHeldByOverlay`),
      // so one picker closing never un-focuses a face whose tree, item/model picker or
      // completion list is still open. An explicit `active: true` (an open site) is kept
      // as-is; every close site posts after its own flag is down, so the aggregate alone
      // decides what a close reports.
      if ((msg as { kind?: string }).kind === "overlay_focus") {
        api.postMessage({
          kind: "overlay_focus",
          active: (msg as { active?: boolean }).active === true || relayFocusHeldByOverlay(),
          origin: surfaceId,
        });
        return;
      }
      api.postMessage({ ...(msg as object), origin: surfaceId });
    },
    getState: () => api.getState(),
    setState: (s) => api.setState(s),
  };

  // Step 3: register the todolist + tool renderers before <agent-interface> exists.
  registerTodolistRenderer();
  registerAskUserRenderer();
  initAskUserForms({
    post: (message) => host.postMessage(message),
    ofAnotherSession,
  });
  registerRenderers();
  // Transcript markdown: set before <agent-interface> renders any message. The extensions'
  // transformers ran in the host (their results arrive as overrides); mermaid runs on them here.
  markdownColumns = createMermaidColumnMeter(document, () => {
    rerenderTranscript(document);
    reportMarkdownColumns();
  });
  setMarkdownTransformer(
    withMarkdownOverrides(
      markdownOverrides,
      createMermaidTransformer({
        getSettings: () => mermaidSettings,
        getColumns: markdownColumns,
      }),
    ),
  );

  // Step 4: bridge + stubs.
  bridge = new SessionBridge(host, () => ui.requestUpdate());
  bridge.restrictedUploads = restrictedPage;
  bridge.streamFn = () => {};
  bridge.getApiKey = () => undefined;

  // Step 5: overlays + extension regions.
  overlayConfirm = new OverlayConfirm((msg) => host.postMessage(msg));
  overlayInput = new OverlayInput((msg) => host.postMessage(msg));
  overlayInfo = new OverlayInfo();
  overlayPreview = new OverlayFilePreview();
  overlayDiff = new OverlayDiffView();
  overlayMarkdownDoc = new OverlayMarkdownDoc();
  overlayTree = new OverlayTree((msg) => host.postMessage(msg));
  overlayCustom = new OverlayCustom((msg) => host.postMessage(msg));
  extHeader = new ExtRegion("ext-header-area", "header");
  extFooter = new ExtRegion("ext-footer-area", "footer");
  extEditorRegion = new ExtRegion("ext-editor-component-area", "editor");

  // Step 6: app root + <agent-interface>, overlay onClose wiring, ui props.
  root = document.getElementById("app")!;
  ui = document.createElement("agent-interface") as AgentInterface;
  overlayConfirm.onClose = focusMessageInput;
  overlayInput.onClose = focusMessageInput;
  overlayInfo.onClose = focusMessageInput;
  overlayPreview.onClose = focusMessageInput;
  overlayDiff.onClose = focusMessageInput;
  overlayMarkdownDoc.onClose = focusMessageInput;
  overlayCustom.onClose = focusMessageInput;
  overlayTree.onClose = () => {
    host.postMessage({ kind: "overlay_focus", active: false });
    // T2/ID 照合: the tree closed for good (user close, a move, or a finished summarizing move);
    // the host drops its record. A tagged close names the instance it closed and the plain move
    // still owed a result, so an older close cannot drop a newer record. A hidden tree never
    // closes (T3), so this names the shown one.
    const context = overlayTree.closeContext;
    const closed: Record<string, unknown> = { kind: "tree_closed", sessionId: overlayTree.owner };
    if (context.treeInstanceId !== undefined) closed.treeInstanceId = context.treeInstanceId;
    if (context.operationId !== undefined) closed.operationId = context.operationId;
    host.postMessage(closed);
    focusMessageInput();
  };
  ui.session = bridge as any;
  // Restricted access takes files of every kind: the host saves them in the session's scratch
  // folder. The VS Code chat and Power access show no attachment button.
  ui.enableAttachments = restrictedPage;
  if (restrictedPage) {
    ui.acceptUnsupportedFiles = true;
    ui.acceptedTypes = "*/*";
  }
  ui.enableModelSelector = true;
  ui.enableThinkingSelector = true;
  ui.showThemeToggle = false;
  ui.onApiKeyRequired = async () => true;
  ui.onModelSelect = () => bridge.selectModel();
  ui.onSendMessage = (input, attachments) => sendComposer(input, attachments);

  // Step 8 (before the step-7 appends, which consume tabs.el / authPanel.el /
  // toolsPanel.el): feature modules. Order matters — deps.applyViewToggles closes
  // over steer.sync, so steer must exist before tabs.
  completions = new Completions({
    postMsg: (m) => host.postMessage(m),
    ui,
    onInputWritten: () => steer.refreshSendDisabled(),
    makeRow,
    esc,
  });
  steer = new SteerUi({
    ui,
    bridge,
    getInputTextarea,
    send: (text, channel) => sendComposer(text, undefined, channel),
  });
  queueChips = new QueueChips();
  tabs = new TabsController({
    postMsg: (m) => host.postMessage(m),
    ui,
    onInputWritten: () => steer.refreshSendDisabled(),
    getScrollContainer,
    whenRendered: whenMessagesRendered,
    getInputTextarea,
    captureViewToggles,
    applyViewToggles,
    ownsDraft: true,
    getDefaultDraft: () => composer.render(composerGates()),
    reprefixDraft: () => composer.render(composerGates()),
    // D-1 (§6.2): lets tabs.ts distinguish "my own displayed session changed"
    // from "a `tabs` broadcast arrived because another face switched", without
    // tabs.ts importing renderers.ts directly (same DI pattern as onTabsReplaced).
    consumeDisplayedSessionChanged,
    // §5.3: seeds the seeded/unseeded split in tabs.ts (editor face vs sidebar).
    ownTabId,
    // Gates the strip drawing only. Distinct from ownTabId: an editor face can
    // legitimately have no tab id of its own (tabs.ts, TabsDeps.surfaceKind).
    surfaceKind,
  });
  if (restrictedPage) {
    writeLockView = new WriteLockView({
      post: (msg) => host.postMessage(msg),
      chat: () => ui,
      textarea: getTextarea,
      onViewerChange: (viewer) => syncSteer(viewer),
    });
    // The lock may have come before this script listened (page.ts keeps the last one).
    const early = (window as any).__PI_WRITE_LOCK__;
    if (early && typeof early === "object" && early.kind === "write_lock") {
      writeLockView.update(early as WriteLockMsg);
    }
    // The page tells what its connection is (page.ts); it may have closed before this script ran.
    window.addEventListener(PAGE_CONNECTION_EVENT, (event) =>
      writeLockView?.setConnection((event as CustomEvent).detail?.state),
    );
    writeLockView.setConnection((window as any)[PAGE_CONNECTION_GLOBAL]);
  }
  if (surfaceKind !== "sidebar") {
    waitingNotice = new WaitingNotice({
      displayedSession: getDisplayedSession,
      open: (sessionId) => host.postMessage({ kind: "open_waiting_session", sessionId }),
    });
  }
  jumpNav = new JumpNav({
    ui,
    getScrollContainer,
    cancelPendingScrollRestore: () => tabs.cancelPendingScrollRestore(),
  });
  // W3: prune the tool caches (renderers.ts) against the live sessionId set on each
  // `tabs` message. The hook keeps tabs.ts free of a renderers.ts runtime import.
  tabs.onTabsReplaced = (liveSessionIds) => {
    pruneToolCaches(liveSessionIds);
    composer.prune(liveSessionIds);
    for (const id of rejectedComposers.keys()) {
      if (id !== composer.sessionId && !liveSessionIds.includes(id)) rejectedComposers.delete(id);
    }
  };
  authPanel = new AuthPanel({
    postMsg: (m) => host.postMessage(m),
    onError: (text) => showBanner(text),
  });
  toolsPanel = new ToolsPanel({ postMsg: (m) => host.postMessage(m) });
  providersPanel = new ProvidersPanel({ postMsg: (m) => host.postMessage(m) });
  settingsPanel = new SettingsPanel({ postMsg: (m) => host.postMessage(m) });

  // Step 7a: construct the entry-owned DOM sections via the builders.
  buildSystemPromptPanel();
  // The system prompt is the administrator's: a page of Restricted access may not change it.
  if (restrictedPage) systemPromptTextarea.readOnly = true;
  buildStatusBar();
  buildCheckpointBar();
  buildTodolist();
  buildExtStatusRow();
  buildExtWidgetContainer();
  buildExtWidgetAboveContainer();
  buildToolbar(surfaceKind);
  // A seeded face never runs applyViewToggles, and an unseeded one not on its first `tabs`
  // (tabs.ts handleTabs): the starting value is applied here.
  ui.classList.toggle("simple-mode", simpleMode);
  refreshSimpleModeBtn();
  buildModeRole();
  buildContextRow();
  buildCopyBar();
  buildModelPicker();
  buildItemPicker();
  buildResizeHandle();
  hideUnservedControls();

  // Step 7b: append to root in the fixed order (08-design §6.3). Toolbar / copy /
  // system-prompt / context-row / model-wrap live inside message-editor and are
  // injected via injectToolbar / injectModelOverlay (step 11), not appended here.
  // Editor faces show VS Code's own editor tabs, so the in-webview strip is not
  // mounted there. tabs itself stays fully wired (tool-cache GC, per-tab view
  // state) — only the DOM node is left out of the tree.
  if (surfaceKind === "sidebar") {
    root.appendChild(tabs.el);
  }
  root.appendChild(ui);
  root.insertBefore(extHeader.el, ui);
  // Over the top of the chat area, out of the flow (waiting-notice.ts): after the extension header,
  // so it covers neither that header nor the error banner, which is prepended to the root.
  if (waitingNotice) root.insertBefore(waitingNotice.el, ui);
  root.insertBefore(extFooter.el, ui.nextSibling);
  root.appendChild(extEditorRegion.el);
  root.appendChild(bar);
  root.appendChild(checkpointRow);
  root.appendChild(todolistRow);
  root.appendChild(todolistStepsContainer);
  root.appendChild(extStatusRow);
  root.appendChild(extWidgetContainer);
  root.appendChild(itemPicker.el);
  root.appendChild(authPanel.el);
  root.appendChild(overlayConfirm.el);
  root.appendChild(overlayInput.el);
  root.appendChild(overlayInfo.el);
  root.appendChild(overlayTree.el);
  root.appendChild(overlayCustom.el);
  root.appendChild(overlayPreview.el);
  root.appendChild(overlayDiff.el);
  root.appendChild(overlayMarkdownDoc.el);
  root.appendChild(toolsPanel.el);
  root.appendChild(providersPanel.el);
  root.appendChild(settingsPanel.el);

  // Step 9: dispatch map — build the MsgBus, register per-kind handlers, verify.
  bus = new MsgBus();
  registerViewHandlers();
  assertBusCoverage(bus);

  // Step 10: window "message" pipeline (before observers + bridge.initialize).
  window.addEventListener("message", (ev: MessageEvent) => {
    const message = ev.data as ViewBoundMsg;
    if (
      message?.kind === "snapshot" &&
      !composer.acceptsSnapshot(message.data.sessionId, message.data.composer)
    )
      return;
    processMessage(message, {
      bus,
      bridgeDispatch: (m) => bridge.dispatch(m),
      requestUpdate: () => ui.requestUpdate(),
      cacheToolPreRendered,
      ensurePreRenderedFallback,
      onUnhandled: (kind) => console.warn("[pi-studio] unhandled message kind:", kind),
    });
  });
  ui.addEventListener(
    "input",
    (event) => {
      if (event.target === getTextarea()) {
        captureComposer(true);
        syncComposerRestore();
        projectSelect.value = composer.project() || "(none)";
        modeSelect.value = offers(modeSelect, composer.current.mode) ? composer.current.mode : "";
      }
    },
    true,
  );
  ui.addEventListener("compositionstart", () => {
    composingInput = true;
  });
  ui.addEventListener("compositionend", () => {
    composingInput = false;
    captureComposer(true);
    paintComposer();
  });

  // Step 11: observers, global listeners, message-editor injection, viewport probe.
  diffObserver = new MutationObserver(() => scheduleDiffInjection());
  diffObserver.observe(document.body, { childList: true, subtree: true });
  bridge.subscribe((b) => {
    if (b.ev === "tool_checkpoint_map" || b.ev === "tool_done") {
      scheduleDiffInjection();
    }
  });
  onNestedCallsChanged(scheduleDiffInjection);

  // Re-inject after Lit re-renders
  domWatch = new MutationObserver(() => {
    if (
      !document.body.contains(fileBtn) ||
      !document.body.contains(cmdBtnWrap) ||
      !document.body.contains(treeBtn) ||
      !document.body.contains(dashboardBtn) ||
      !document.body.contains(copySessionIdBtn) ||
      (openBrowserBtn && !document.body.contains(openBrowserBtn)) ||
      (copyPowerUrlBtn && !document.body.contains(copyPowerUrlBtn)) ||
      !document.body.contains(browserSessionsBtn) ||
      !document.body.contains(browserCloseTabBtn) ||
      (closeSessionBtn && !document.body.contains(closeSessionBtn)) ||
      !document.body.contains(modeSelect) ||
      !document.body.contains(roleBtn) ||
      !document.body.contains(copyBar) ||
      !document.body.contains(extWidgetAboveContainer) ||
      (systemPromptPanel.style.display !== "none" && !document.body.contains(systemPromptPanel)) ||
      (contextRow.style.display !== "none" && !document.body.contains(contextRow)) ||
      (queueChips.hasChips && !document.body.contains(queueChips.el))
    )
      injectToolbar();
    if (!document.body.contains(modelPicker.el)) injectModelOverlay();
    completions.monitorTextarea();
  });
  domWatch.observe(root, { childList: true, subtree: true });

  installGlobalKeyListeners();
  installFileLinkClickHandler();
  document.addEventListener("click", onBranchClick);
  installExternalLinkClick(document, (message) => host.postMessage(message));
  // Before linkify: its observer then sees the restyled diagram rows, not the escape sequences.
  installMermaidRowStyles(ui);
  // On the transcript only, not `root`: the overlay cards (/btw, the changelog) show no targets.
  // Before linkify, which leaves the targets as plain text.
  installLinkTargets(ui);
  installLinkify(ui, restrictedPage ? RESTRICTED_PATH_DETECTION : {});
  messageSearch = installMessageSearch(ui, root, surfaceKind === "sidebar" ? tabs.el : undefined);
  void whenMessagesRendered().then(() => jumpNav.refresh());

  // Observe DOM for new message elements
  msgObserver = new MutationObserver(() => injectCopyIcons());
  msgObserver.observe(document.body, { childList: true, subtree: true });

  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(reportViewportWidth, 150);
  });
  // Report once after layout settles
  setTimeout(reportViewportWidth, 200);

  wireSurfaceFocusReporting(window, document, (msg) => host.postMessage(msg));

  tryInjectAll();

  // Step 12: start (must be last — see the header note about listener ordering).
  bridge.initialize();
  // The renderer's first relay report: nothing is open on a fresh renderer, so a reload
  // replaces whatever focus the previous generation last reported instead of leaving the
  // face's relay keys swallowed with no overlay left to receive them.
  reportRelayFocus();
}

if (typeof acquireVsCodeApi === "function") main();
