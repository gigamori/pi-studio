/**
 * Messaging protocol between the WebView and Extension Host.
 *
 * The WebView sends `HostBoundMsg` to request actions.
 * The Extension Host sends `ViewBoundMsg` to push state and events.
 */

import type { AskUserAnswer, AskUserQuestion } from "./ask-user-shape.ts";
import type { SessionStatus } from "./session-status.ts";

// ── Inbound: WebView → Extension Host ───────────────────────────────────────

export interface ComposerContext {
  sessionId: string;
  bindingRevision: number;
  requestId: string;
}

export interface ProjectResolution {
  sessionId: string;
  resolvedProject: string | null;
  stateStatus: "known" | "missing" | "loading" | "error";
  revision: number;
}

export interface ComposerTransfer {
  fromSessionId: string;
  toSessionId: string;
  revision: number;
}

export interface ComposerSnapshot {
  bindingRevision: number;
  project: ProjectResolution;
  transferFrom?: string;
  transferRevision?: number;
}

/**
 * Restricted access: what a page sends about the write lock of the session it shows. The web host
 * reads these before the chat's routes; no other host takes them. `write_claim` is the first frame
 * a page sends on a new connection, with the token it was given for this session (none on the
 * first visit). `write_retry` asks for the lock again.
 */
export type WriteLockPageMsg = { kind: "write_claim"; token?: string } | { kind: "write_retry" };

/** Restricted access: the state of a session's write lock, as `write_lock` tells a page. */
export type WriteLockShownState = "free" | "held" | "grace" | "running" | "history";

export type HostBoundMsg =
  | {
      kind: "composer_dispatch";
      context: ComposerContext;
      action: Exclude<HostBoundMsg, { kind: "composer_dispatch" }>;
    }
  | { kind: "init" }
  | { kind: "set_system_prompt"; text: string }
  | HostBoundMsg.Prompt
  | HostBoundMsg.Control
  | HostBoundMsg.Session
  | HostBoundMsg.Tab
  | HostBoundMsg.Auth
  | HostBoundMsg.UI
  | HostBoundMsg.Checkpoint
  | HostBoundMsg.TreeAction
  | HostBoundMsg.Project
  | HostBoundMsg.Tools
  | HostBoundMsg.Providers
  | HostBoundMsg.Settings;

export namespace HostBoundMsg {
  export type Prompt =
    | { kind: "submit"; text: string }
    | { kind: "submit_rich"; text: string; attachments: unknown[] }
    | { kind: "edit_and_resend"; entryId: string; text: string }
    /** Move the leaf to the end of the sibling branch `entryId` names (the timeline's ‹ n/m ›). */
    | { kind: "branch_switch"; entryId: string; sessionId?: string }
    | { kind: "cancel" }
    | { kind: "steer"; text: string }
    | { kind: "follow_up"; text: string };

  export type Control =
    | { kind: "set_thinking"; level: string }
    | { kind: "choose_model" }
    | { kind: "apply_model"; modelId: string; provider: string; requestId: string }
    | { kind: "model_picker_closed"; requestId: string }
    | { kind: "exec_command"; label: string }
    | { kind: "reload" }
    | { kind: "debug" }
    | { kind: "trust_workspace" }
    | { kind: "switch_primary_root" }
    | { kind: "open_in_editor" }
    /** Open the session this face shows in a browser on this PC (the toolbar button). */
    | { kind: "open_in_browser" }
    /** Copy the browser list URL to the clipboard (the toolbar button). */
    | { kind: "copy_browser_list_url" }
    /** Close the VS Code chat tab shown by the sending browser face. */
    | { kind: "browser_close_tab" }
    /** Close the session shown by the sending editor face, once the host's modal confirms it. */
    | { kind: "close_session" }
    /**
     * Open on the line of a face with no tab strip that names a session waiting for an answer: a
     * browser page moves to `sessionId`, an editor face opens that session's editor tab.
     */
    | { kind: "open_waiting_session"; sessionId: string };

  export type Session =
    | { kind: "new_session" }
    | { kind: "compact"; instructions?: string }
    | { kind: "resume" }
    | { kind: "import_session" }
    | { kind: "export_html" }
    /** `/share`: upload the session after the user confirms (the extension only). */
    | { kind: "share_session" }
    /** `/changelog`: show pi's own CHANGELOG on the face that asked (the extension only). */
    | { kind: "show_changelog" }
    | { kind: "stats" }
    | { kind: "copy_last" }
    | { kind: "copy_messages"; scope: "all" | "last" | "turn" }
    | {
        kind: "fork";
        /** Fork from the latest user message without the selector (the palette command). */
        latest?: boolean;
      }
    | { kind: "rename" }
    | { kind: "run_cmd" }
    | { kind: "session_dashboard" };

  export type Tab =
    | { kind: "tab_switch"; sessionId: string; sessionPath: string }
    | { kind: "tab_close"; sessionId: string }
    | { kind: "tab_rename"; sessionId: string; name: string };

  export type Auth =
    | { kind: "auth_status" }
    /** Run the provider's own login flow; its prompts drive the UI. Replaces
     *  `set_key` (panel-collected key) and `oauth_start`. */
    | { kind: "auth_login"; providerId: string; type: "api_key" | "oauth" }
    | { kind: "remove_key"; provider: string }
    | { kind: "oauth_stop"; provider: string };

  export type UI =
    | { kind: "pick_file" }
    | { kind: "pick_item"; pickerId: string; itemId: string }
    | { kind: "file_query"; query: string }
    /** Ask the extension command `name` for the completions of the argument text typed so far. */
    | { kind: "cmd_arg_complete"; requestId: string; name: string; prefix: string }
    /** The chat input`s text, the answer to `compose_request`. */
    | { kind: "compose_draft"; requestId: string; text: string }
    | { kind: "overlay_focus"; active: boolean }
    /** This face just gained focus (window "focus" or a "pointerdown" capture).
     *  No payload — `origin` (stamped by the common host wrapper) names the face.
     *  The host uses this as the sole write path for `lastActiveSurfaceId` (P3
     *  fix: a face now announces its own focus instead of the host inferring it
     *  from arbitrary inbound traffic). */
    | { kind: "surface_focus" }
    | { kind: "confirm_result"; confirmId: string; choice: string | null }
    | { kind: "input_result"; inputId: string; value: string | null }
    /** The answers to the `ask_user` form `dialogId`, one per question; `null` when the user
     *  closed it without answering. The host takes them only if they fit the questions. */
    | { kind: "ask_user_result"; dialogId: string; answers: AskUserAnswer[] | null }
    | { kind: "ext_overlay_key"; overlayId: string; key: string; modifiers: KeyModifiers }
    | { kind: "ext_overlay_paste"; overlayId: string; text: string }
    /** Text an IME committed (`compositionend`) in a custom overlay; the host hands it over as typed text. */
    | { kind: "ext_overlay_text"; overlayId: string; text: string }
    /**
     * A click on line `line` (0-based) of the custom overlay's lines, as posted with revision
     * `rev`. The host chooses the item of a pi-tui `SelectList` drawn on that line.
     */
    | { kind: "ext_overlay_click"; overlayId: string; line: number; rev: number }
    | { kind: "ext_custom_dismiss"; overlayId: string }
    | { kind: "ext_viewport_width"; columns: number }
    /** Art cells the transcript column holds (the mermaid meter's count): the `availableWidth` of host-side markdown transformers. */
    | { kind: "markdown_columns"; columns: number }
    | { kind: "open_file"; path: string; line?: number; col?: number }
    /** Open an http / https link the user clicked in extension output; the host checks the URL again. */
    | { kind: "open_external"; url: string };

  export type Checkpoint =
    | { kind: "checkpoint_create"; label?: string }
    | { kind: "checkpoint_open_menu"; checkpointIds: string[]; sessionId?: string }
    | { kind: "checkpoint_show_diff"; id: string; path?: string };

  /** Commands the session tree overlay sends. `sessionId` names the session whose tree the
   *  overlay shows (the owner); the host refuses an operation whose owner the origin face no
   *  longer displays (specs/tree-overlay-session-scoped.md T1/T4). `treeInstanceId` names the
   *  opened tree instance the host minted and `operationId` the overlay operation a result or
   *  an abort answers; both are optional and only sent together (a message naming one without
   *  the other is refused as malformed, never resolved as a legacy call). */
  export type TreeAction =
    | { kind: "tree_open" }
    | {
        kind: "tree_navigate";
        targetId: string;
        scrollToId?: string;
        sessionId?: string;
        treeInstanceId?: number;
        operationId?: number;
      }
    | {
        kind: "tree_navigate_with_summary";
        targetId: string;
        sessionId?: string;
        treeInstanceId?: number;
        operationId?: number;
      }
    | {
        kind: "tree_abort_summary";
        sessionId?: string;
        treeInstanceId?: number;
        operationId?: number;
      }
    | { kind: "tree_label_edit"; entryId: string; label: string | undefined; sessionId?: string }
    | { kind: "fork_from"; entryId: string }
    | { kind: "tree_detail"; maxChars: number; filter?: string }
    | {
        kind: "tree_summarize_branch";
        leafId: string;
        sessionId?: string;
        treeInstanceId?: number;
        operationId?: number;
      }
    | { kind: "tree_show_summary"; summaryId: string; sessionId?: string }
    /** The user closed the tree; the host drops its record for (origin, sessionId). A tagged
     *  close names the instance it closed and the operation that caused it, if any. */
    | { kind: "tree_closed"; sessionId?: string; treeInstanceId?: number; operationId?: number };

  export type Project = { kind: "project_create"; name: string; requestId: string };

  export type Tools =
    | { kind: "tools_open" }
    | { kind: "enable_user_defined_tools" }
    | { kind: "apply_tool_changes"; changes: { name: string; enabled: boolean }[] };

  export type Providers =
    | { kind: "providers_open"; focus?: string }
    | { kind: "apply_provider_changes"; changes: ProviderChange[] }
    /**
     * Open models.json in an editor tab (design §7/§8). NOT the same as
     * `open_file`: that handler resolves paths within the workspace root
     * (`file-resolve.ts`) and refuses a path outside it with a notice — which
     * `~/.pi/agent/models.json` always is. This is a dedicated command so the
     * "fix the broken file" recovery banner actually opens something.
     */
    | { kind: "providers_open_config" }
    /**
     * models.dev import (experimental, `pi.experimental.modelsDevImport`). The host fetches,
     * converts, diffs and writes; the page sends only an upstream id and the answer to a
     * confirmation, never an entry (so what is confirmed is what is written).
     * `models_dev_open`: fetch the catalog and answer with `models_dev_catalog`.
     */
    | { kind: "models_dev_open" }
    /** Prepare the import or update of one upstream; answered with `models_dev_preview` or `models_dev_result`. */
    | { kind: "models_dev_select"; upstreamId: string }
    /** The answer to a `models_dev_preview`: write what was shown (`accept`) or drop it. */
    | { kind: "models_dev_confirm"; token: string; accept: boolean }
    /**
     * Add models of an upstream to a models.json provider that carries no `models.dev/` prefix
     * (`openai` → `openai-codex`). `models_dev_models_open` asks for the candidates and is answered
     * with `models_dev_models`; the host looks the upstream id up in a fixed table.
     */
    | { kind: "models_dev_models_open"; upstreamId: string }
    /**
     * The ids the user chose among the candidates. Only ids: the host builds the entries, so what is
     * confirmed is what is written. Answered with `models_dev_preview` or `models_dev_result`.
     */
    | { kind: "models_dev_models_select"; upstreamId: string; modelIds: string[] }
    /** The import view closed: the host drops the catalog it holds and any confirmation waiting. */
    | { kind: "models_dev_release" };

  /**
   * Settings panel (settings.json rows and the per-model default thinking level).
   * Writes go to the global settings.json through the host; the WebView never writes the file.
   */
  export type Settings =
    | { kind: "settings_open" }
    | { kind: "settings_write"; key: string; request: SettingsWriteRequestInfo }
    /** Open the VS Code settings UI on a VS Code setting (full key) the panel shows read-only to a face of VS Code. */
    | { kind: "settings_open_vscode"; key: string }
    /** Dedicated verbs: a model pick (`apply_model`) switches the session's model and is not used here. */
    | { kind: "model_thinking_set"; provider: string; modelId: string; level: string }
    | { kind: "model_thinking_clear"; provider: string; modelId: string }
    /** Ask the decision server named `name` (declared in models.json, or in `pi.decisionModels.servers`) what it serves. The host reads the URL itself, never from the page. */
    | { kind: "decision_server_check"; name: string }
    /** Move the decision server of `pi.decisionModels.servers` named `name` to models.json. Only a face of VS Code may send it; every page host refuses it. */
    | { kind: "decision_server_move"; name: string };
}

/** 1 つの webview surface を一意に指す id。attachHost が採番する。 */
export type SurfaceId = string;

/** 発信元 surface を付けた inbound message。 */
export type AddressedHostBoundMsg = HostBoundMsg & { origin: SurfaceId };

// ── Outbound: Extension Host → WebView ──────────────────────────────────────

export type ViewBoundMsg =
  | ViewBoundMsg.AgentLifecycle
  | ViewBoundMsg.State
  | ViewBoundMsg.Tab
  | ViewBoundMsg.Editor
  | ViewBoundMsg.Picker
  | ViewBoundMsg.Auth
  | ViewBoundMsg.Tree
  | ViewBoundMsg.Extension
  | ViewBoundMsg.Project
  | ViewBoundMsg.Tools
  | ViewBoundMsg.Providers
  | ViewBoundMsg.ModelsDevCatalog
  | ViewBoundMsg.ModelsDevModels
  | ViewBoundMsg.ModelsDevPreview
  | ViewBoundMsg.ModelsDevResult
  | ViewBoundMsg.Settings;

/**
 * A text or thinking part of an assistant message that an extension's markdown transformer changed,
 * sent beside the message that holds it. The message keeps its own text; the webview's markdown
 * slot looks `display` up by `type` and `source` and falls back to the text as it is.
 */
export interface MarkdownOverride {
  type: "assistant" | "assistant-thinking";
  source: string;
  display: string;
}

/**
 * One file of a card of Restricted access file links: a row of a `browser-access-files` entry, as
 * the page draws it.
 */
export interface FilesCardRow {
  /** The file's absolute path: what its download link asks for. */
  readonly path: string;
  /** The path relative to its place's directory, with "/" between the parts. */
  readonly name: string;
  /** Where it was found: the session's scratch, a descendant's scratch, a writable place, a workspace folder. */
  readonly place: "scratch" | "descendant" | "writable" | "workspace";
  /** The name of the place's directory, for a writable place or a workspace folder (there may be several). */
  readonly placeName?: string;
  readonly change: "created" | "modified" | "written" | "uploaded";
  readonly size: number;
}

/**
 * The timeline item of a `browser-access-files` entry: the files a run made or changed, as a card of
 * download links. The history and the `files_card` event carry the same item for the same entry.
 */
export interface FilesCardItem {
  readonly role: "custom";
  readonly customType: "browser-access-files";
  readonly display: true;
  readonly content: "";
  readonly rows: readonly FilesCardRow[];
  /** The places that left files out: `omittedRows` not on the card, `stopped` when not all of it was seen. */
  readonly cuts: readonly {
    readonly place: FilesCardRow["place"];
    readonly omittedRows: number;
    readonly stopped?: "entries" | "depth" | "time";
  }[];
  /** When the entry was written (ms since the epoch). */
  readonly timestamp: number;
}

export namespace ViewBoundMsg {
  export type AgentLifecycle =
    | { kind: "run_start" }
    | { kind: "run_end"; messages: unknown[]; markdownOverrides?: MarkdownOverride[] }
    | { kind: "turn_begin" }
    | { kind: "turn_done"; message: unknown; toolResults: unknown[] }
    | { kind: "chunk_start"; message: unknown; markdownOverrides?: MarkdownOverride[] }
    | {
        kind: "chunk_delta";
        message: unknown;
        delta: unknown;
        markdownOverrides?: MarkdownOverride[];
      }
    | { kind: "chunk_end"; message: unknown; markdownOverrides?: MarkdownOverride[] }
    | {
        kind: "tool_begin";
        callId: string;
        tool: string;
        args: unknown;
        /** Id of the tool call that made this call through `ctx.executeTool()`; absent for a model-issued call. */
        parentToolCallId?: string;
        preRenderedCall?: string[];
      }
    | {
        kind: "tool_delta";
        callId: string;
        tool: string;
        args: unknown;
        partial: unknown;
        parentToolCallId?: string;
      }
    | {
        kind: "tool_done";
        callId: string;
        tool: string;
        result: unknown;
        failed: boolean;
        parentToolCallId?: string;
        preRenderedCall?: string[];
        preRenderedResult?: string[];
      };

  export type State =
    | { kind: "snapshot"; data: SessionSnapshot; markdownOverrides?: MarkdownOverride[] }
    | {
        kind: "history";
        data: unknown[];
        entryIds?: string[];
        markdownOverrides?: MarkdownOverride[];
      }
    | { kind: "tool_checkpoint_map"; map: Record<string, string> }
    | { kind: "fault"; error: string }
    | { kind: "notice"; text: string }
    /**
     * A card of file links just recorded in the session the face shows: appended to the timeline as
     * a notice is, until the next `history` draws the same item from the entry.
     */
    | { kind: "files_card"; item: FilesCardItem }
    | { kind: "session_up" }
    | {
        kind: "composer_transition";
        fromSessionId: string;
        toSessionId: string;
        bindingRevision: number;
        reason: "owner-change" | "regenerate";
      }
    | { kind: "composer_rejected"; requestId: string; sessionId: string; reason: string }
    /**
     * Restricted access: whether this connection may change `sessionId`, the session it shows.
     * Sent when the connection comes to show the session and whenever the session's writer
     * changes. `writer` is the member id of the writer (or of the member whose run goes on with
     * no writer); absent when nobody holds the session. `token` goes to the writer only: the page
     * keeps it for this session and sends it back in `write_claim` when it reconnects. `state` says
     * why: a connection holds it (`held`), its writer's connection dropped and may come back
     * (`grace`), a run goes on with no writer (`running`), nobody holds it (`free`), or it is a
     * VS Code chat that no one may write in (`history`).
     */
    | {
        kind: "write_lock";
        sessionId: string;
        role: "writer" | "viewer";
        writer?: string;
        canRetry: boolean;
        canFork: boolean;
        token?: string;
        state?: WriteLockShownState;
      }
    /** Restricted access: `what` (a message kind or a command label) was refused to a viewer. */
    | { kind: "write_refused"; sessionId: string; what: string; writer?: string };

  export type Tab =
    | {
        kind: "tabs";
        tabs: TabInfo[];
        activeTabId: string;
        composerTransfers?: ComposerTransfer[];
        /** sessionId → state, for the sessions of `tabs` that have one (omitted when none has).
         *  Kept off `TabInfo`, which is saved to the workspace with the open tabs. */
        statuses?: Record<string, SessionStatus>;
        /** sessionId → worktree binding, for the sessions of `tabs` that are bound (omitted when
         *  none is). Kept off `TabInfo` for the same reason as `statuses`. */
        bindings?: Record<string, WorktreeDisplay>;
      }
    /** A binding changed: sessionId → display for every session that has one, so a session left
     *  out has none. Sent instead of `tabs`; the strip only replaces its tabs' suffixes and the
     *  status bar redraws its worktree span. */
    | { kind: "session_bindings"; bindings: Record<string, WorktreeDisplay> }
    /** A status changed: sessionId → state for every loaded session that has one, so a session
     *  left out has none. Sent instead of `tabs`; the strip only replaces its tabs' dots. */
    | { kind: "session_statuses"; statuses: Record<string, SessionStatus> }
    | { kind: "save_tab_view" };

  export type Editor =
    | {
        kind: "inject_text";
        text: string;
        sessionId?: string;
        raw?: boolean;
        /** `replace`: set the input to `text` instead of appending it. */
        replace?: boolean;
        /**
         * A fork's message: it replaces the draft (body, `role:` and attachments). Its prefix is
         * merged with the selectors' instead of the input's.
         */
        replaceBody?: boolean;
        /** Put the text in only while the input holds nothing but selector prefixes. */
        ifEmpty?: boolean;
      }
    | { kind: "relay_key"; key: string }
    | { kind: "cmd_catalog"; commands: CmdEntry[] }
    | { kind: "open_cmd_menu" }
    /** `files`: workspace paths; an entry that ends in `/` is a folder. `truncated` counts files only. */
    | { kind: "file_results"; files: string[]; truncated?: boolean }
    /** Answer to `cmd_arg_complete`; `requestId` echoes the request so a late answer can be dropped. */
    | { kind: "cmd_arg_results"; requestId: string; items: ArgCompletionItem[] }
    /** The messages waiting in the displayed session's steer / follow-up queue (empty arrays: none). */
    | { kind: "queue_state"; steering: string[]; followUp: string[] }
    /** Ask the face for the text in its input (`Pi: Compose in Editor`); it answers `compose_draft`. */
    | { kind: "compose_request"; requestId: string }
    | {
        kind: "ui_config";
        enableRoleMode: boolean;
        enableTaskflow?: boolean;
        hideThinkingBlock?: boolean;
        /** Whether the face shows the "Open in Browser" button. False for a page in a browser. */
        browserChatAvailable?: boolean;
        /** Whether the face shows the button that copies the list URL. False for a page in a browser. */
        browserListUrlAvailable?: boolean;
        /** Whether a browser page offers to close its VS Code chat tab. */
        browserCloseTabAvailable?: boolean;
        /** Whether an editor face offers to close its session. False for a page in a browser. */
        closeSessionAvailable?: boolean;
        /** Transcript mermaid settings; the face validates them (`readMermaidSettings`). */
        mermaid?: {
          mode?: "off" | "final" | "streaming";
          languages?: unknown;
          maxTextSize?: unknown;
        };
        /** pi's `markdown.showLinkUrls`: show link targets after Markdown links. Absent = off. */
        showLinkUrls?: boolean;
        modes?: ({ value: string; label: string } | string)[];
      };

  export type Picker =
    | {
        kind: "model_catalog";
        models: ModelEntry[];
        activeId?: string;
        requestId: string;
        open: boolean;
        status: ModelCatalogStatus;
        /** Search term the picker opens with (`/model <term>`). Only read when `open`. */
        query?: string;
      }
    /** `sessionId` on `item_list` / `confirm` / `input`: the session that asked. A face shows the
     *  dialog only while it shows that session. Omitted or `""`: no session owns it (asked before
     *  any session existed), and any face shows it. */
    | { kind: "item_list"; pickerId: string; title: string; items: ListEntry[]; sessionId?: string }
    | {
        kind: "confirm";
        confirmId: string;
        message: string;
        buttons: string[];
        sessionId?: string;
      }
    /** The form of the `ask_user` tool call `toolCallId`, shown at that tool call in the timeline.
     *  `sessionId`: the session that asked, as on `confirm`. */
    | {
        kind: "ask_user";
        dialogId: string;
        toolCallId: string;
        questions: AskUserQuestion[];
        sessionId?: string;
      }
    /** Close an open dialog. `dialogId` (the id the host minted for `confirm` /
     *  `input` / `item_list` / `ask_user`) closes only that one; omitting it closes whatever
     *  is open, which is for whole-view teardown — a flow cleaning up after
     *  itself must always scope by id or it will close another flow's dialog. */
    | { kind: "dismiss_dialog"; dialogId?: string }
    | {
        kind: "input";
        inputId: string;
        message: string;
        placeholder?: string;
        allowEmpty?: boolean;
        /** Pre-filled editable value (used by ctx.ui.editor; rendered as the
         *  input/textarea value, not a placeholder). */
        value?: string;
        /** Render a multi-line textarea instead of a single-line input. */
        multiline?: boolean;
        /** Mask the input (API keys and other `secret` login prompts). */
        secret?: boolean;
        /** A URL the dialog offers to open or copy: the sign-in page of a page's OAuth login. */
        link?: { url: string };
        sessionId?: string;
      }
    | { kind: "info"; title: string; body: string; copyText?: string }
    /** A markdown document in a wide read-only card: a changelog. `markdown` is rendered like a message. */
    | { kind: "markdown_doc"; title: string; markdown: string }
    /**
     * A file of the workspace, to be shown read-only: sent to a browser page that clicked a file
     * link (a face of VS Code opens an editor instead). `path` is the file's path from the root
     * that found it. `line` (1-based) is the line to scroll to and mark. `truncated`: the host
     * cut the text at 512 KiB.
     */
    | { kind: "file_preview"; path: string; text: string; line?: number; truncated: boolean }
    /**
     * A checkpoint's change as unified diff text, to be shown read-only: sent to a browser page that
     * asked for a diff (a face of VS Code opens its diff editor instead). `truncated`: the host cut
     * the text at 1 MiB.
     */
    | { kind: "diff_view"; title: string; text: string; truncated: boolean };

  export type Auth =
    /** `open` = show the panel (an explicit /auth-style request); otherwise the
     *  webview only refreshes an already-visible panel — a status push after a
     *  login/remove finishes must not pop the panel back open. */
    | { kind: "auth_providers"; providers: ProviderInfo[]; open?: boolean }
    /** `notOpened`: the host did not open `url` (not an http or https URL, or not safe to open), so
     *  the webview shows it as plain text, marked as not opened, and does not say a browser opened.
     *  A device code's login adds `userCode` and the actions the user may choose: `offerOpen` for
     *  opening `url`, `offerCopy` for copying `userCode`. Nothing is opened or copied unasked.
     *  `openHere`: a browser page's login. The host opened nothing, so the webview brings up the
     *  panel and shows `url` for the device to open. */
    | {
        kind: "oauth_browser";
        url: string;
        instructions?: string;
        notOpened?: boolean;
        userCode?: string;
        offerOpen?: boolean;
        offerCopy?: boolean;
        openHere?: boolean;
      }
    /** A login finished. `ok:false` without `error` means the user cancelled. */
    | { kind: "auth_done"; ok: boolean; error?: string };

  /** Tree messages the host sends. `sessionId` names the session whose tree the message carries;
   *  the webview drops a message naming another session than the one shown (T1/T3). `reshow`
   *  marks the re-show of a held tree: the webview restores its stashed view state.
   *  `treeInstanceId` names the opened tree instance (minted once per record, never reused) the
   *  message belongs to; `operationId` names the overlay operation a result or a summary event
   *  answers. Both are optional and only sent together. */
  export type Tree =
    | {
        kind: "tree_data";
        nodes: TreeNodeDTO[];
        leafId: string | null;
        filterMode?: string;
        sessionId?: string;
        treeInstanceId?: number;
        reshow?: boolean;
        summary?: TreeSummaryState;
      }
    | { kind: "tree_refresh"; nodes: TreeNodeDTO[]; leafId: string | null; sessionId?: string }
    | {
        kind: "tree_navigate_result";
        success: boolean;
        error?: string;
        scrollToId?: string;
        sessionId?: string;
        treeInstanceId?: number;
        operationId?: number;
      }
    | {
        kind: "tree_summary_progress";
        text: string;
        sessionId?: string;
        treeInstanceId?: number;
        operationId?: number;
      }
    | {
        kind: "tree_summary_complete";
        sessionId?: string;
        treeInstanceId?: number;
        operationId?: number;
      }
    | {
        kind: "tree_summary_cancelled";
        sessionId?: string;
        treeInstanceId?: number;
        operationId?: number;
      }
    | {
        kind: "tree_summary_failed";
        sessionId?: string;
        treeInstanceId?: number;
        operationId?: number;
      }
    | { kind: "tree_label_updated"; entryId: string; label: string | undefined; sessionId?: string }
    | {
        kind: "show_branch_summary";
        parentId: string;
        summary: string;
        summaryId: string;
        sessionId?: string;
      }
    /** Re-initialisation of the face: close the tree and drop every held state (T3b). With
     *  `treeInstanceId` the reset only discards state of instances up to it. */
    | { kind: "tree_close"; treeInstanceId?: number };

  export type Extension =
    | { kind: "ext_status"; key: string; text: string | undefined }
    | { kind: "ext_working_message"; message?: string }
    | { kind: "ext_widget"; key: string; lines: string[] | undefined; placement?: WidgetPlacement }
    | {
        kind: "ext_custom_open";
        overlayId: string;
        lines: string[];
        actions?: OverlayAction[];
        markdown?: string;
        /** Revision of these lines; a click (`ext_overlay_click`) names the one it saw. */
        rev?: number;
        /** The session that owns the overlay; the host adds it when the message leaves that session's bridge. */
        sessionId?: string;
      }
    | {
        kind: "ext_custom_update";
        overlayId: string;
        lines: string[];
        actions?: OverlayAction[];
        markdown?: string;
        /** Revision of these lines; a click (`ext_overlay_click`) names the one it saw. */
        rev?: number;
        /** The session that owns the overlay; the host adds it when the message leaves that session's bridge. */
        sessionId?: string;
      }
    | { kind: "ext_custom_close"; overlayId: string; sessionId?: string }
    | { kind: "ext_header"; lines: string[] | null }
    | { kind: "ext_footer"; lines: string[] | null }
    | { kind: "ext_editor_component"; lines: string[] | null }
    | { kind: "system_prompt"; text: string; hidden?: boolean };

  export type Project =
    | ({ kind: "project_list"; projects: string[] } & ProjectResolution)
    | { kind: "project_created"; sessionId: string; requestId: string; project: string | null };

  export type Tools = {
    kind: "tool_list";
    tools: ToolEntryInfo[];
    yamlPath: string | null;
    scope: "project" | "global" | "none";
    /** Whether the user-defined-tools feature (pi.userDefinedTools.enabled) is on.
     *  When false, the bundled dispatcher is not loaded and no yaml entry takes
     *  effect; the panel shows a warning and offers to enable the feature. */
    featureEnabled: boolean;
  };

  export type Providers = {
    kind: "providers_list";
    providers: ProviderEntryInfo[];
    configPath: string;
    /** models.json load/schema/composition errors only (availability excluded — see ModelsJsonController). */
    error?: string;
    /** provider id to expand/scroll to on open (the /auth "Configure…" entry point). */
    focus?: string;
    /**
     * true = an explicit open request (providers_open) — the panel shows itself.
     * Omitted/false = a refresh push after a save; the panel updates its content
     * only if already visible, and does NOT pop itself open (mirrors
     * auth_providers.open — see AuthModelController.pushAuthStatus).
     */
    open?: boolean;
    /**
     * true = models.json could not be read/parsed at all — `providers` is
     * empty and there is nothing to edit. Drives the recovery banner
     * (design §7); kept as its own flag rather than sniffing `error`'s text,
     * which is brittle.
     */
    unparsable?: boolean;
    /** `pi.experimental.modelsDevImport` as the host reads it now; the import UI shows only when true. */
    modelsDevEnabled?: boolean;
    /**
     * true = the host just wrote an import or update. The panel rebuilds every row's working
     * state (edits, adds, deletes) from this list instead of keeping it. Only the first push
     * after a write carries it; the background push that follows does not, so a Refresh or a
     * background push keeps unsaved edits as before.
     */
    rebuild?: boolean;
  };

  /** The import list (answer to `models_dev_open`). */
  export type ModelsDevCatalog = {
    kind: "models_dev_catalog";
    upstreams?: ModelsDevUpstreamInfo[];
    /** Upstreams of the response that failed the host's shape check. */
    skippedUpstreams?: number;
    /** Set instead of `upstreams` when the catalog could not be loaded or the import is off. */
    error?: string;
  };

  /** The candidates of a models addition (answer to `models_dev_models_open`). */
  export type ModelsDevModels = {
    kind: "models_dev_models";
    upstreamId: string;
    /** The models.json provider the models are added to. */
    providerId: string;
    rows?: ModelsDevModelRow[];
    /** Ids left out by the exclusion setting. */
    excluded?: string[];
    /** Set instead of `rows` when the candidates could not be built or the import is off. */
    error?: string;
  };

  /** What an import, an update or a models addition would write, waiting for the user's answer (`models_dev_confirm`). */
  export type ModelsDevPreview = {
    kind: "models_dev_preview";
    token: string;
    plan: ModelsDevPlanInfo;
  };

  /** The end of a select or confirm: nothing to do, refused, failed, or written. */
  export type ModelsDevResult = {
    kind: "models_dev_result";
    ok: boolean;
    message: string;
    providerId?: string;
    /** After a write of an entry without an apiKey: how the user gives it a key. */
    keyHint?: ModelsDevKeyHint;
  };

  export type Settings =
    /**
     * Current rows of the settings panel. `open` = an explicit open request (`/settings`, the
     * palette command): the panel shows itself. Omitted = a refresh after a write, which only
     * updates a panel that is already visible. `snapshot: null` = settings are not loaded yet.
     * It is built for the kind of surface it is sent to: the `vscodeRows` say what that surface
     * may edit and open.
     */
    | {
        kind: "settings_state";
        open?: boolean;
        snapshot: SettingsSnapshotInfo | null;
        /** Why the snapshot could not be read (when `snapshot` is null and settings are loaded). */
        error?: string;
      }
    | { kind: "settings_write_result"; key: string; outcome: SettingsWriteOutcomeInfo }
    /** `list: null` = the model list could not be read; `error` says why. */
    | { kind: "model_thinking_state"; list: ModelThinkingListInfo | null; error?: string }
    | { kind: "decision_server_check_result"; name: string; result: DecisionServerCheckInfo }
    | {
        kind: "model_thinking_result";
        verb: "set" | "clear";
        provider: string;
        modelId: string;
        outcome: SettingsWriteOutcomeInfo;
      };
}

/**
 * Upper bound of the host's workspace file scan for `@` mentions. A scan that returns this many
 * paths may have stopped early, which the host reports as `file_results.truncated`.
 */
export const FILE_SCAN_LIMIT = 5000;

/**
 * The API-key input's masked placeholder (design §5.3) — a string of 8
 * bullets, a value no real API key can contain. Shared by webview (renders it
 * / detects "unchanged" via exact match / detects sentinel-contamination via
 * substring) and host (defensive re-check in ModelsJsonController.validate).
 */
export const API_KEY_SENTINEL_CHAR = "•";
export const API_KEY_SENTINEL = API_KEY_SENTINEL_CHAR.repeat(8);

// ── Tab data shapes ────────────────────────────────────────────────────────

/**
 * What a bound session shows: the tab's suffix and the status bar's worktree span. `stopped`: the
 * binding's worktree cannot be used (`root` may be empty when it is not known).
 */
export interface WorktreeDisplay {
  root: string;
  name: string;
  branch?: string;
  /** Calls of this session that were run in the bound worktree instead (memory only). */
  redirects: number;
  stopped: boolean;
}

export interface TabInfo {
  tabId: string;
  sessionId: string;
  sessionPath: string;
  name: string;
  /** True when the user explicitly renamed this tab; suppresses name auto-derive (B1 #C-b). */
  userNamed?: boolean;
}

// ── Checkpoint data shapes ──────────────────────────────────────────────────

export interface CheckpointDTO {
  id: string;
  label?: string;
  origin: "manual" | "auto";
  entryId: string;
  createdAt: number;
}

export interface TreeCheckpointDTO {
  id: string;
  label?: string;
  origin: "manual" | "auto";
  createdAt: number;
  sessionId: string;
  sessionName?: string;
  /** True if the checkpoint belongs to the session whose tree this is. */
  isCurrentSession: boolean;
}

// ── Tree data shapes ────────────────────────────────────────────────────────

/** Summary state the host keeps per (face, session) tree record and hands back on a re-show
 *  (specs/tree-overlay-session-scoped.md T5). `operationId` is the overlay operation the run
 *  was admitted as, so a re-show re-arms the same operation the terminal will answer. */
export type TreeSummaryState = {
  kind: "branch" | "navigate";
  targetId: string;
  state: "running" | "complete" | "failed" | "cancelled";
  operationId?: number;
};

export interface TreeNodeDTO {
  id: string;
  parentId: string | null;
  type: string;
  role?: string;
  text: string;
  fullText?: string;
  label?: string;
  isLeaf: boolean;
  childCount: number;
  isEndpoint?: boolean;
  hasText?: boolean;
  checkpoints?: TreeCheckpointDTO[];
}

// ── Shared data shapes ──────────────────────────────────────────────────────

/**
 * Prompt cache warming state of the displayed session (`AgentSession.cacheWarmingStatus`),
 * reduced to what the status bar shows. Absent while the mode is `off`. `nextWarmAt` and
 * `observedAt` are epoch times in milliseconds on the host clock; the WebView counts down to
 * `nextWarmAt - observedAt` on its own clock.
 */
export interface CacheWarmingSnapshot {
  /** Host clock (epoch ms) when the snapshot was taken, so the WebView can count down without trusting its own clock to match the host's. */
  observedAt: number;
  mode: "streaming" | "idle";
  state: "inactive" | "scheduled" | "refreshing";
  /** Why nothing is scheduled (`state` is `inactive`); the SDK's own text. */
  reason?: string;
  nextWarmAt?: number;
  /** True when an extension changed the SDK's decision. */
  extensionOverride?: boolean;
  /** The pending decision, or the decision that stopped warming. */
  decision?: {
    action: "warm" | "stop";
    phase: "streaming" | "idle";
    expectedSavings: number;
    warmCost: number;
    missCost: number;
    continuationProbability: number;
    economicsAvailable: boolean;
  };
}

/** Prompt tokens of one response, split by how the provider served them. */
export interface CacheHitSnapshot {
  input: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface SessionSnapshot {
  composer?: ComposerSnapshot;
  model?: { provider: string; id: string; reasoning?: boolean };
  /**
   * While a virtual model is selected: the physical model that answered last
   * (`AgentSession.routedModel`). Absent for any other selection, and for a
   * virtual model that has not answered yet.
   */
  routedModel?: { provider: string; id: string };
  /** Absent while prompt cache warming is `off`. */
  cacheWarming?: CacheWarmingSnapshot;
  /**
   * Prompt tokens of the latest response on the current branch. Absent when that response
   * ended in an error, was aborted or reported all-zero usage, when a compaction or context edit
   * came after it, or when there is no response yet.
   */
  cacheHit?: CacheHitSnapshot;
  thinkingLevel: string;
  availableThinkingLevels: string[];
  streaming: boolean;
  /** A compaction or a branch summary is running (`AgentSession.isCompacting`). */
  compacting: boolean;
  /**
   * In-flight partial assistant message (message_start/update), carried on a
   * tab-switch snapshot so the streaming view restores instead of blanking until
   * the next chunk (a:52). Only present when `streaming` is true.
   */
  streamingMessage?: unknown;
  /**
   * callIds of tool executions begun but not yet ended, so the restored view can
   * re-show in-flight tool activity (a:52). Only present when `streaming` is true.
   */
  pendingToolCallIds?: string[];
  sessionId: string;
  sessionName?: string;
  messageCount: number;
  context?: { tokens: number | null; window: number; percent: number | null };
  cwd?: string;
  branch?: string;
  /** The worktree this session is bound to; absent when it is not bound. */
  worktree?: WorktreeDisplay;
  /** True when the workspace has 2+ folders (enables the status-bar Switch Primary Root affordance). */
  multiRoot?: boolean;
  checkpoints?: CheckpointDTO[];
  /** Messages queued behind the running turn; absent when nothing is queued. */
  queue?: { steering: string[]; followUp: string[] };
  todolistProgress?: {
    mode: "off" | "draft" | "pending" | "in_progress" | "completed";
    origin: "user_directed" | "agent_internal" | null;
    completed: number;
    total: number;
    steps: string[];
  };
}

export interface CmdEntry {
  label: string;
  description: string;
  category: "built-in" | "skill" | "prompt" | "agent";
  /**
   * True for commands registered via `pi.registerCommand` (extension commands).
   * The webview routes these through the exec_command path (like EXEC_COMMANDS)
   * so they do not optimistically set the streaming state — short-circuit
   * commands that never start an agent run would otherwise leave the tab stuck
   * busy. Busy state for extension commands is driven by run_start/run_end.
   */
  isExtension?: boolean;
  /** Present (true) when the extension command defines `getArgumentCompletions`. */
  hasArgCompletions?: boolean;
}

/** One completion offered for the argument of an extension command. `value` replaces the typed argument. */
export interface ArgCompletionItem {
  value: string;
  label: string;
  description?: string;
}

export interface ProviderInfo {
  provider: string;
  /** `config` = key lives in models.json / an extension default, not the auth store. */
  authType: "api_key" | "oauth" | "env" | "config" | "none";
  oauthAvailable: boolean;
  /** The provider offers an api-key login (drives the Set/Update Key button). */
  apiKeyAvailable: boolean;
  /** A credential exists in the auth store, so `logout` can remove it. */
  removable: boolean;
  /** Badge detail for env / config rows (env var names, "models.json", …). */
  sourceLabel?: string;
  /** models.json-backed row (`models_json_key` / `models_json_command` source) — drives the Configure… button. */
  configurable: boolean;
  /**
   * The auth store holds a credential that does not resolve (e.g. a `!command` key whose command
   * fails) and nothing else (such as the provider's env var) supplies a key, so the provider has no
   * working credential. Drives the Unresolved badge.
   */
  unresolved: boolean;
}

export interface ListEntry {
  id: string;
  label: string;
  description?: string;
  detail?: string;
  /** Extra text the picker filter matches against. Never rendered. */
  searchText?: string;
  group?: string;
  bold?: boolean;
}

export type ModelCatalogStatus =
  | "checking"
  | "snapshot-changed"
  | "unverified"
  | "auth-unverified"
  | "offline"
  | "error"
  | "cancelled";

/** Single source for picker titles keyed by catalog status (host QuickPick + webview). */
export const MODEL_CATALOG_STATUS_TITLES = {
  checking: "Saved models · checking for updates",
  "snapshot-changed": "Model list changed · source not verified",
  unverified: "Cached models · remote check unverified",
  "auth-unverified": "No selectable models · verify credentials",
  offline: "Saved models · offline",
  error: "Saved models · update failed",
  cancelled: "Saved models · update cancelled",
} as const satisfies Record<ModelCatalogStatus, string>;

export interface ModelEntry {
  id: string;
  provider: string;
  /** The model's display name as the catalog or models.json gives it; the picker shows it when it adds words the id lacks. */
  name?: string;
  /**
   * The model's short note from its provider (pi's `Model.label`, such as llama.cpp's "preset" or
   * "hf cache"); the picker shows it after the id and searches it.
   */
  label?: string;
  contextWindow?: number;
  reasoning?: boolean;
  /** Kept visible for context, but absent from the current availability snapshot. */
  unavailable?: boolean;
}

export interface KeyModifiers {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

/**
 * A clickable action a custom overlay (`ctx.ui.custom`) exposes. The host reads
 * the optional `actions` array off the overlay Component (host-neutral convention;
 * ignored by the terminal TUI) and forwards it; clicking a button dispatches
 * `key` into the Component's `handleInput`. Example: /btw's Copy (`c`) / Fork (`f`).
 */
export interface ToolEntryInfo {
  name: string;
  description: string;
  enabled: boolean;
}

// ── Providers panel protocol (models.json GUI editor) ──────────────────────

/** A non-chat `models[]` entry (`type` is `classifier`, `image` or another value): kept as written and shown read-only. */
export interface ProviderTypedModelInfo {
  type: string;
  id: string;
  api?: string;
}

export interface ProviderEntryInfo {
  id: string;
  /** models.json `name` field, read-only display. */
  displayName?: string;
  /** Only `models_json` rows are editable. */
  origin: "models_json" | "builtin" | "extension";
  baseUrl?: string;
  api?: string;
  /** False for the keyless placeholder too (`apiKey === "none"`) — see `apiKeyKind`. */
  hasApiKey: boolean;
  /** `"keyless"` = the value is exactly `"none"`, the panel's own placeholder (design §5.3) — shown as an empty field, not a set key. */
  apiKeyKind?: "literal" | "command" | "env" | "keyless";
  /** Ids of the chat entries only (no `type`, or `type: "chat"`); a decision or image model sharing an id with one is not listed here. */
  modelIds: string[];
  /** Non-chat entries of `models[]`, in file order. Absent when there are none. */
  typedModels?: ProviderTypedModelInfo[];
  /** Field names present in models.json that this panel does not edit (preserved on write). */
  preservedFields: string[];
  /** The id starts with the models.dev import prefix: the import owns the entry and an update replaces it. */
  managed?: boolean;
  /** False for `origin !== "models_json"` and for providers with `oauth: "radius"`. */
  editable: boolean;
}

/**
 * panel-owned fields only. `undefined` means something different per field
 * (see ModelsJsonController.applyChanges validation):
 * - baseUrl / api: full-replace (the webview always knows the current value) —
 *   undefined = delete the key.
 * - apiKey: delta, since the current value is never sent to the webview (D6) —
 *   undefined = unchanged, null = delete the key, string = new value.
 */
export interface ProviderDraft {
  baseUrl?: string;
  api?: string;
  apiKey?: string | null;
  /**
   * Chat models only; typed entries (`classifier`, `image`, …) are not part of the draft and are
   * preserved as written. No rename: an id absent from the previous draft is a delete, a new id an add.
   */
  modelIds: string[];
}

export type ProviderChange =
  | { op: "upsert"; id: string; draft: ProviderDraft }
  | { op: "delete"; id: string };

/**
 * The provider-id prefix of every entry the models.dev import manages (D1). Not the extension's
 * `models-dev/`: one character differs, and the two features are independent.
 */
export const MODELS_DEV_IMPORT_PREFIX = "models.dev/";

/** One row of the models.dev import list. */
export interface ModelsDevUpstreamInfo {
  /** The upstream id; the provider id written is `models.dev/<id>`. */
  id: string;
  name: string;
  /** How many models the conversion keeps; 0 = cannot be imported. */
  modelCount: number;
  /** The origins the models would send requests to. */
  origins: string[];
  /** models.json already has the entry `models.dev/<id>`: choosing it updates. */
  imported: boolean;
  /** An extension already registers `models-dev/<id>` (the same upstream; models would appear twice). */
  extensionRegistered: boolean;
  /** The models.json provider this upstream's models can also be added to (`openai` → `openai-codex`). */
  addModelsTo?: string;
}

/** How a candidate of a models addition stands against models.json and pi's built-in models. */
export type ModelsDevModelState = "new" | "builtin" | "existing" | "unchanged";

/** One candidate of a models addition, as the picker lists it. */
export interface ModelsDevModelRow {
  id: string;
  name: string;
  /** models.dev's `limit.context`: what would be written. */
  contextWindow: number;
  /** The context window in effect now, when there is one. */
  currentContextWindow?: number;
  state: ModelsDevModelState;
  /** The default check mark. A row that is `unchanged` cannot be chosen. */
  checked: boolean;
}

/** What a models addition writes for one chosen id. */
export interface ModelsDevModelsPlanRow {
  id: string;
  name: string;
  /** `modelOverrides`: a built-in model, only its context window. `models`: a model pi lacks. */
  target: "modelOverrides" | "models";
  action: "add" | "replace";
  contextBefore?: number;
  contextAfter: number;
  /** The `models` entry of a built-in id is removed. */
  removesModelEntry: boolean;
  /** Keys of the existing entries the write removes (`models.compat`, `modelOverrides.cost`, ...). */
  droppedKeys: string[];
}

/** What a models addition would write; the destination is the one pi resolves, never written. */
export interface ModelsDevModelsPlanInfo {
  mode: "models";
  providerId: string;
  /** The origins pi sends this provider's requests to, as the built-in provider resolves them. */
  origins: string[];
  rows: ModelsDevModelsPlanRow[];
  warnings: string[];
}

/** The confirmation of an import or update, or of a models addition. */
export type ModelsDevPlanInfo = ModelsDevProviderPlanInfo | ModelsDevModelsPlanInfo;

/** The difference between what models.json has for a provider and what the import would write. */
export interface ModelsDevProviderPlanInfo {
  mode: "import" | "update";
  /** `models.dev/<upstream id>`. */
  providerId: string;
  name: string;
  modelCount: number;
  /** Every origin the written entry sends requests to. */
  origins: string[];
  /** Origins the existing entry did not send to (all of them for a new import). Shown first. */
  addedOrigins: string[];
  removedOrigins: string[];
  modelsAdded: string[];
  modelsRemoved: string[];
  modelsChanged: string[];
  /** Provider fields (`name`, `baseUrl`, `api`) whose value changes. */
  fieldsChanged: string[];
  /** Keys of the existing entry the replacement removes (`headers`, `models[].compat`, ...). */
  droppedKeys: string[];
  /** The existing `apiKey` is carried over (D2). */
  keepsApiKey: boolean;
  /** Models the conversion left out, by reason, for the one line that says so. */
  skipped: { unsuitable: number; deprecated: number; noUsableApi: number; other: number };
  warnings: string[];
}

/** How an imported provider without an `apiKey` gets one. The names are hints and are never written. */
export interface ModelsDevKeyHint {
  providerId: string;
  /** Variable names models.dev lists for the upstream's key. */
  envNames: string[];
  /** Every origin of the entry is on this machine: an empty API Key field (keyless) is enough. */
  loopbackOnly: boolean;
}

export interface OverlayAction {
  label: string;
  key: string;
}

/** Where an extension widget is drawn: the same two values as upstream's `ExtensionWidgetOptions`. */
export type WidgetPlacement = "aboveEditor" | "belowEditor";

// ── Settings panel protocol (settings.json GUI editor) ─────────────────────

export type SettingsRowKindInfo =
  | "enum"
  | "number"
  | "boolean"
  | "string"
  | "argv"
  | "builtin-toggle"
  | "tool-list"
  | "model-map";

export type SettingsSectionInfo =
  | "General"
  | "Notices"
  | "Network"
  | "Images"
  | "Privacy"
  | "Tools & Extensions"
  | "Compaction"
  | "Retry"
  | "Thinking budgets"
  | "Models";

export type SettingsReflectInfo =
  | "next-request"
  | "session-setter"
  | "rebuild"
  | "next-session"
  | "open-session-add";

export interface SettingsErrorInfo {
  scope: string;
  path?: string;
  message: string;
}

export interface SettingsRowInfo {
  key: string;
  section: SettingsSectionInfo;
  label: string;
  kind: SettingsRowKindInfo;
  write: "setter" | "file-write";
  reflect: SettingsReflectInfo;
  /** Effective value (merged across layers). */
  value: unknown;
  globalValue: unknown;
  projectValue: unknown;
  origin: "global" | "project" | "default";
  /** A trusted project setting decides this row; a global edit does not take effect here. */
  projectOverride: boolean;
  options?: readonly string[];
  builtinName?: string;
  toolName?: string;
  /** For `builtin-toggle` rows: whether the global layer leaves the built-in enabled. */
  enabled?: boolean;
  /**
   * For `builtin-toggle` rows: a `!` entry in the global `extensions` list decides, or may decide,
   * so `enabled` need not match what the pi CLI resolves.
   */
  globalPatternOverride?: boolean;
}

export type VscodeRowKindInfo = "boolean" | "enum" | "string" | "number" | "unsupported";

/** When a change of a `pi.*` VS Code setting takes effect; not the four values of a settings.json row. */
export type VscodeReflectInfo =
  | "workspace-override"
  | "services-rebuild"
  | "subagent-rebuild"
  | "ui-config"
  | "session-reload"
  | "reload-only"
  | "next-use";

/** The workspace value that wins over the user's value of a VS Code setting. */
export interface VscodeWorkspaceOverrideInfo {
  layer: "workspace" | "workspaceFolder";
  value: unknown;
}

/** A `pi.*` VS Code setting row, built from the extension manifest, with what VS Code holds for it now. */
export interface VscodeRowInfo {
  /** The full VS Code key, `pi.`-prefixed. */
  key: string;
  kind: VscodeRowKindInfo;
  /**
   * Why the surface this state is sent to cannot edit the row; `null` when it can. `remote-machine`:
   * a `machine`-scoped setting in a remote window, which the panel does not change there.
   * `page-guard`: a guard setting, which a browser page may not change and a face of VS Code may.
   * `page-browser-access`: a Browser Access setting, which a browser page may not change and a face
   * of VS Code may. `workspace-only`: a setting the extension reads only from the workspace's
   * settings, which no face of the panel edits.
   */
  readOnlyReason:
    | "experimental"
    | "workspace-only"
    | "unsupported-type"
    | "remote-machine"
    | "page-guard"
    | "page-browser-access"
    | null;
  /** The surface this state is sent to may write and reset the row (`readOnlyReason` is `null`). */
  editable: boolean;
  /**
   * The surface shows an "Open setting" button for the row, which sends `settings_open_vscode`:
   * only a face of VS Code does, and only for a row it cannot edit. A page has none.
   */
  openInVscode: boolean;
  /** The manifest description as plain text (a `markdownDescription` is not rendered). */
  description: string;
  /** The manifest default. */
  default: unknown;
  /** The manifest scope (`machine`), or `undefined`. */
  scope: string | undefined;
  /** For `enum` rows. */
  options?: readonly string[];
  /** For `number` rows: only whole numbers are valid. */
  integer?: boolean;
  minimum?: number;
  exclusiveMinimum?: number;
  /** The value in effect (`getConfiguration("pi").get`). */
  value: unknown;
  /** The workspace value that overrides the user's; never set for a machine-scoped row. */
  workspaceOverride?: VscodeWorkspaceOverrideInfo;
  reflect: VscodeReflectInfo;
  /** Why `value` or `workspaceOverride` could not be read. */
  readError?: string;
}

/** A workspace value that overrides one key of a model pair; `key` is the full key. */
export interface ModelPairOverrideInfo extends VscodeWorkspaceOverrideInfo {
  key: string;
}

/**
 * A key of the trusted project `.pi/settings.json` that decides a key of the default pair, with
 * the project's value; `key` is the settings.json path.
 */
export interface ModelPairProjectOverrideInfo {
  key: string;
  value: unknown;
}

/**
 * A model pair: settings that name a model by provider and model id (and a thinking level for a
 * child session level), shown as one row and written as a whole (`model-pair` request under the
 * key `key`). Its keys are left out of `rows` and `vscodeRows`.
 */
export interface ModelPairViewInfo {
  id: string;
  /** The key the pair is written under (`modelPair:shellReview`). */
  key: string;
  label: string;
  store: "settings-json" | "vscode";
  /** The full keys of the pair; `provider` is the key an Open setting button is sent for. */
  keys: { provider: string; model: string; thinking?: string };
  /** The values in effect; absent when empty. */
  provider?: string;
  model?: string;
  /** Only a pair with a thinking key has it; absent when it could not be read. */
  thinking?: string;
  /** Only one of provider and model is set. */
  partial: boolean;
  /** Whether the saved pair is in the current list of models; `null` when that is not known or there is nothing to look up. */
  usable: boolean | null;
  editable: boolean;
  /** The first reason a key of the pair is not editable on this surface; `null` when it is. */
  readOnlyReason:
    | "experimental"
    | "workspace-only"
    | "unsupported-type"
    | "remote-machine"
    | "page-guard"
    | "page-browser-access"
    | null;
  /** The surface shows an Open setting button, which sends `settings_open_vscode` for `keys.provider`. */
  openInVscode: boolean;
  /**
   * Where a VS Code pair is drawn in its group: before the row with this key, the first row that is
   * no key of a pair and follows the pair's first key in the same group. `null` means after the last
   * row of the group (and is what a settings.json pair has: the default pair leads General).
   */
  beforeKey: string | null;
  workspaceOverrides: ModelPairOverrideInfo[];
  /**
   * The keys of the pair a trusted project `.pi/settings.json` decides (the default pair only; a VS
   * Code pair has none). The row shows the value in effect, which these keys decide; an edit is
   * saved to the global file.
   */
  projectOverrides: ModelPairProjectOverrideInfo[];
  /** When a change takes effect; `workspace-override` when any key is overridden. */
  reflect: VscodeReflectInfo | "next-session";
  /** What it means that provider and model are both empty. */
  emptyMeaning: string;
  /** What a reader does when only one of provider and model is set. */
  partialEffect: string;
  /** Why a value or an override could not be read. */
  readError?: string;
}

/** A decision model the host's registry lists with the current credentials. */
export interface DecisionClassifierInfo {
  provider: string;
  id: string;
  api: string;
}

/** A use of a decision model (Shell Review's decider is one), shown as one row. */
export interface DecisionRoleViewInfo {
  id: string;
  /** The key the use is written under (`decisionRole:shell-review`). */
  key: string;
  label: string;
  description: string;
  /** The APIs the use accepts; absent when it accepts any. */
  apis?: readonly string[];
  /** The model the use was measured with, and what else the measurement depended on. */
  measuredModel?: string;
  measuredNote?: string;
  /** The bound model; absent when the use is not bound. */
  provider?: string;
  model?: string;
  /** Whether this build defines the use; a bound use that nothing defines can only be cleared. */
  defined: boolean;
  /** Why the bound model cannot be used now, as far as the list of models tells; `null` when nothing is wrong or known. */
  problem: "unavailable" | "unsupported_api" | null;
  /** Whether the bound model is the measured one; `null` when nothing was measured or nothing is bound. */
  measuredMatch: boolean | null;
  editable: boolean;
  readOnlyReason:
    | "experimental"
    | "workspace-only"
    | "unsupported-type"
    | "remote-machine"
    | "page-guard"
    | "page-browser-access"
    | null;
  /** The surface shows an Open setting button, which sends `settings_open_vscode` for `pi.decisionModels.roles`. */
  openInVscode: boolean;
}

/** One decision server: declared in models.json, or an entry of the deprecated `pi.decisionModels.servers`. */
export interface DecisionServerInfo {
  name: string;
  url: string;
  models: string[];
  /** Where it is declared; absent counts as `setting`. */
  origin?: "models.json" | "setting";
  /** The surface offers "Move to models.json" for this setting entry. */
  movable?: boolean;
}

/** The decision models section of the panel: the uses, the servers and the models to choose from. */
export interface DecisionModelsViewInfo {
  roles: DecisionRoleViewInfo[];
  servers: DecisionServerInfo[];
  /** The surface shows an Open setting button for `pi.decisionModels.servers`. */
  serversOpenInVscode: boolean;
  /** The decision models available now; `null` when the host cannot list them. */
  classifiers: DecisionClassifierInfo[] | null;
  classifiersError?: string;
  /** Entries of the two settings that were dropped, and why. */
  problems: string[];
}

/** What a check of one decision server found. */
export type DecisionServerCheckInfo =
  | { kind: "decision"; models: string[] }
  | { kind: "no_decision_model"; models: string[] }
  | { kind: "unreachable"; detail: string }
  | { kind: "unknown_server" };

export interface SettingsSnapshotInfo {
  /** The settings.json rows. */
  rows: SettingsRowInfo[];
  /** The `pi.*` VS Code setting rows, in manifest order; the panel draws them in its own section. */
  vscodeRows: VscodeRowInfo[];
  /** The model pairs, in table order. */
  modelPairs: ModelPairViewInfo[];
  /** The decision models section; absent when the host has no row for `pi.decisionModels.roles`. */
  decisionModels?: DecisionModelsViewInfo;
  projectTrusted: boolean;
  /** Errors recorded while re-reading the files (corrupt JSON, lock timeout). */
  loadErrors: SettingsErrorInfo[];
}

export type ToolListEditInfo =
  | { op: "add"; entry: string }
  | { op: "remove"; entry: string }
  | { op: "reset" }
  | { op: "replace"; entries: string[] };

export type SettingsWriteRequestInfo =
  | { kind: "value"; value: unknown }
  | { kind: "reset" }
  | { kind: "toggle"; enabled: boolean }
  | { kind: "tool-list"; edit: ToolListEditInfo }
  | { kind: "model-pair"; verb: "set"; provider: string; modelId: string; thinking?: string }
  | { kind: "model-pair"; verb: "clear" }
  | { kind: "decision-role"; verb: "set"; provider: string; modelId: string }
  | { kind: "decision-role"; verb: "clear" };

export type SettingsFailureReasonInfo =
  | "no-session"
  | "unknown-key"
  | "readonly"
  | "stage"
  | "invalid"
  | "write-failed"
  | "locked"
  | "corrupt"
  | "not-object"
  | "verify-failed"
  | "unavailable"
  | "unsupported-level";

export type SettingsWriteOutcomeInfo =
  | {
      ok: true;
      key: string;
      /** Absent for a VS Code row, whose timing is none of the four values of a settings.json row. */
      reflect?: SettingsReflectInfo;
      /** Errors queued by other writers before this write. Not failures of this one. */
      priorErrors: SettingsErrorInfo[];
      warnings: string[];
      /**
       * Read errors of the project settings file found during this write. The write itself went
       * through; the unreadable file may still decide the row. Absent when there were none.
       */
      layerWarnings?: SettingsErrorInfo[];
      /**
       * The `defaultTools` row only: the tool names the write made active in open sessions. Absent
       * when nothing reported it; may be empty.
       */
      activated?: string[];
    }
  | {
      ok: false;
      key: string;
      reason: SettingsFailureReasonInfo;
      message: string;
      errors: SettingsErrorInfo[];
      vscodeKey?: string;
    };

export interface ModelThinkingRowInfo {
  provider: string;
  id: string;
  reasoning: boolean;
  contextWindow?: number;
  /** The levels this model supports; the only choices the panel offers. */
  levels: string[];
  globalLevel?: string;
  projectLevel?: string;
  /** The merged value: a trusted project value wins over the global one. */
  effectiveLevel?: string;
  isCurrent: boolean;
}

export interface ModelThinkingListInfo {
  rows: ModelThinkingRowInfo[];
  /** The global default level, used when a model has no entry of its own. */
  defaultLevel?: string;
  projectTrusted: boolean;
  /** Overrides whose model is not in the list (credentials gone, model removed). */
  unlistedOverrideCount: number;
  /** Errors recorded while re-reading the files; a `project` scope is a file that may still decide a level. */
  loadErrors: SettingsErrorInfo[];
}

// ── Session Dashboard protocol ─────────────────────────────────────────────

export interface SessionDashboardEntry {
  id: string;
  path: string;
  name?: string;
  cwd: string;
  created: string;
  modified: string;
  messageCount: number;
  checkpointCount: number;
  firstMessage: string;
  parentSessionPath?: string;
  /** The state of a session loaded in this window, when it has one. */
  status?: SessionStatus;
}

export type SessionDashboardViewMsg =
  | {
      kind: "sessions_data";
      sessions: SessionDashboardEntry[];
      scope: "workspace" | "all";
      currentCwd: string;
    }
  | { kind: "sessions_error"; message: string }
  | { kind: "session_tree"; sessionPath: string; nodes: TreeNodeDTO[]; leafId: string | null }
  | { kind: "session_deleted"; sessionPath: string }
  | { kind: "session_renamed"; sessionPath: string; newName: string }
  /** The state of a loaded session changed (`status` absent = none any more). */
  | { kind: "session_status"; sessionId: string; status?: SessionStatus };

export type SessionDashboardHostMsg =
  | { action: "resume"; sessionPath: string }
  | { action: "expand"; sessionPath: string }
  | { action: "refresh" }
  | { action: "set_scope"; scope: "workspace" | "all" }
  | { action: "rename"; sessionPath: string; newName: string }
  | { action: "export"; sessionPath: string }
  | { action: "delete"; sessionPaths: string[] }
  | { action: "fork"; sessionPath: string; entryId: string }
  | { action: "diff"; sessionPath: string; checkpointIds: string[] }
  | { action: "label"; sessionPath: string; entryId: string; label: string | undefined }
  | { action: "summarize"; sessionPath: string; leafId: string };
