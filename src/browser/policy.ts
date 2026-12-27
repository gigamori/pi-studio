// policy.ts — what a browser page may do, and how its messages are read. Shared by the extension's
// chat and the web host's, so a page is held to the same rules in both.
//
// A page cannot reach what VS Code shows in its own window (a quick pick, a save dialog, a settings
// panel), and no part of the chat's host answers there for it. So a page is let do only what works
// on the session its face shows and answers on that face. Every check is a plain function: the
// state it needs (the built-in a line names, the rows a picker offered) comes in as an argument.
//
// Where the two hosts differ, the host is an argument. In the web host (a process of its own, with
// one tab) three more kinds are served:
//   reload        reloads the one session it has
//   open_external the page opens links itself; in the extension the host would open the browser of
//                 the PC through a VS Code confirmation, in the window the page is not in
//   compose_draft the web host ignores it; in the extension it answers a request that only the
//                 faces of VS Code are ever sent
// A Restricted access host (the web host serving members) serves the same kinds but reload, and
// runs the same built-ins but /reload: reloading the process's services is the administrator's (a
// restart of Restricted access in VS Code), and no member page may ask for it. It also serves the
// fork routes and runs /fork, which fork into a new session that only the asking page moves to.
//
// What the extension's page may send, by where each kind leads (every other kind is refused):
//   own session, answered on the page: init, exec_command and the built-ins and commands it
//     allows, submit, edit_and_resend, branch_switch, submit_rich, cancel, steer, follow_up, set_thinking,
//     choose_model, apply_model, model_picker_closed, compact, resume, run_cmd, stats, copy_last,
//     copy_messages, rename, cmd_arg_complete, ext_overlay_*, ext_custom_dismiss, reload, debug,
//     checkpoint_create, tree_open, tree_navigate, tree_navigate_with_summary, tree_abort_summary,
//     tree_label_edit, tree_show_summary, tree_detail (the text of the tree, sent as an info card
//     cut at 256 KiB, for the session its face shows), tree_summarize_branch (summarized with the
//     model of the session its face shows; the page cancels it by closing the tree),
//     set_system_prompt (kept for the session its face shows, which is also the one whose turns
//     it applies to)
//   a question the session asked (answered for every face of the session): confirm_result,
//     input_result, ask_user_result, pick_item (a resume answer opens that session in the page's
//     tab, or moves the page to the VS Code tab that already has it)
//   this face's own state: surface_focus, overlay_focus, ext_viewport_width, markdown_columns
//   close the VS Code tab its face shows: browser_close_tab (the extension only)
//   the tab of a session waiting for an answer, which the page then follows: open_waiting_session
//     (Open on the page's line that names that session; the extension only)
//   a new VS Code tab that the page then follows: new_session, fork, fork_from, and /new and /fork on
//     a typed line
//   the project of the session its face shows: project_create (the name is asked in the page)
//   a provider's login, answered on the page: auth_status (the auth panel), auth_login, oauth_stop,
//     remove_key, the typed /auth, /login and /logout, and /login <provider>. The controller is told
//     the page it came from: the panel, the result and the notices go to that page, the prompts to
//     the session the page showed, and an OAuth URL is opened by the page's own device, never by the
//     PC's browser. A page may so save, replace and remove the credentials of auth.json.
//     The panel's Configure… (providers_open) stays refused.
//   the workspace's files, answered on the page: file_query (the names), open_file (the text of a
//     file the page names, read-only, cut at 512 KiB: the file must lie in the cwd of the session
//     its face shows or in a folder of the workspace, also after its links are followed. A bare
//     name, or a relative path that is not there from a root, is looked for by name under those
//     roots: one match is read, several give the first with a notice that lists the others, and an
//     absolute path outside the roots is refused with a notice. The agent's protected paths guard
//     writes, not reads, and they do not guard this read either: known-issues.md records it)
//   a checkpoint's change to a file, answered on the page: checkpoint_show_diff (unified diff text
//     cut at 1 MiB, from the checkpoint to the next one of its session or to the working tree; git
//     runs in the primary root, as it does for the faces of VS Code. Against the working tree it
//     runs none of the user's git filters, and a file that has a filter attribute gets a notice
//     instead of a diff. The protected paths do not guard this read either. The checkpoint menu
//     stays refused, so a page sees one file at a time)
//   what the window shares, answered on the page: trust_workspace, settings_open, settings_write,
//     model_thinking_set, model_thinking_clear, tools_open, apply_tool_changes,
//     enable_user_defined_tools. A reload or a trust change can rebuild every tab's
//     services, as it does from VS Code. A page may so change trust and settings.json, and with
//     them load extensions past the guards the user turned on (security.md says so). Through
//     settings_write it also writes the user's VS Code settings (the pi.* keys of the settings
//     panel), but not the sixteen guard settings (GUARD_SETTING_KEYS in workspace-toggle-notice.ts)
//     and not the Browser Access settings (the pi.browserAccess.* keys): the controller refuses
//     those from a page. A page may change every other editable key, among
//     them pi.claudeAgentSdk.strictMcpConfig (security.md names it).
//     settings_open_vscode is not in the set below, so a page cannot open a VS Code setting.
// A copy a page asks for (copy_last, copy_messages, /copy, and the OSC 52 of an extension overlay
// the page drives) never writes the PC's clipboard: the page gets the text as an info card, and its
// Copy button writes the clipboard of the device the page runs on. The list URL button (faces of
// VS Code only), the command palette, and an extension that calls pi's copyToClipboard itself are
// not the page's copies; they write the PC's clipboard as before.

import { classifyCommandLabel, type ClassifiedCommandLabel } from "../core/command-policy.ts";
import type {
  AddressedHostBoundMsg,
  CmdEntry,
  HostBoundMsg,
  SurfaceId,
} from "../webview/protocol.ts";

/**
 * A page's message, stamped with its connection's own id. Whatever origin the page wrote is
 * discarded: the page is not trusted to say who it is. Anything that is not a message (not an
 * object, or no string `kind`) is dropped.
 */
export function stampInboundMessage(
  raw: unknown,
  surfaceId: SurfaceId,
): AddressedHostBoundMsg | undefined {
  if (!raw || typeof raw !== "object" || typeof (raw as { kind?: unknown }).kind !== "string") {
    return undefined;
  }
  return { ...(raw as HostBoundMsg), origin: surfaceId };
}

/** The notice a page gets for something it may not do. */
export function browserRefusalText(what: string): string {
  return `Browser Access では未対応: ${what}`;
}

/**
 * The host that serves the page: the extension's chat, the separate web host's, or the web host
 * serving members (Restricted access).
 */
export type BrowserHost = "extension" | "webHost" | "restricted";

/** The built-in a typed line starts with, when it is one only pi-studio runs; undefined otherwise. */
export type BuiltInOnlyToken = (text: string) => string | undefined;

/** Kinds a page may send in both hosts. */
const SHARED_ROUTE_KINDS: ReadonlySet<HostBoundMsg["kind"]> = new Set<HostBoundMsg["kind"]>([
  "init",
  "exec_command",
  "submit",
  "edit_and_resend",
  "branch_switch",
  "submit_rich",
  "cancel",
  "steer",
  "follow_up",
  "set_thinking",
  "choose_model",
  "apply_model",
  "model_picker_closed",
  "new_session",
  "compact",
  "resume",
  "run_cmd",
  "stats",
  "copy_last",
  "copy_messages",
  "rename",
  "pick_item",
  "cmd_arg_complete",
  "overlay_focus",
  "surface_focus",
  "confirm_result",
  "input_result",
  "ask_user_result",
  "ext_overlay_key",
  "ext_overlay_paste",
  "ext_overlay_text",
  "ext_overlay_click",
  "ext_custom_dismiss",
  "ext_viewport_width",
  "markdown_columns",
  "file_query",
]);

/** Kinds only the web host serves (see the top of this file). */
const WEB_HOST_ROUTE_KINDS: ReadonlySet<HostBoundMsg["kind"]> = new Set<HostBoundMsg["kind"]>([
  "reload",
  "open_external",
  "compose_draft",
]);

/** Kinds only the extension serves (see the top of this file). */
const EXTENSION_ROUTE_KINDS: ReadonlySet<HostBoundMsg["kind"]> = new Set<HostBoundMsg["kind"]>([
  "browser_close_tab",
  "open_waiting_session",
  "reload",
  "debug",
  "trust_workspace",
  "share_session",
  "show_changelog",
  "checkpoint_create",
  "settings_open",
  "settings_write",
  "model_thinking_set",
  "model_thinking_clear",
  "decision_server_check",
  "tools_open",
  "apply_tool_changes",
  "enable_user_defined_tools",
  "fork",
  "fork_from",
  "tree_open",
  "tree_navigate",
  "tree_navigate_with_summary",
  "tree_abort_summary",
  "tree_label_edit",
  "tree_show_summary",
  "tree_closed",
  "project_create",
  "set_system_prompt",
  "tree_summarize_branch",
  "tree_detail",
  "open_file",
  "checkpoint_show_diff",
  "auth_status",
  "auth_login",
  "remove_key",
  "oauth_stop",
]);

/**
 * Kinds a Restricted access host serves besides the web host's: a fork into a new session of the
 * shared history, which the connection that asked moves to.
 */
const RESTRICTED_ROUTE_KINDS: ReadonlySet<HostBoundMsg["kind"]> = new Set<HostBoundMsg["kind"]>([
  "fork",
  "fork_from",
]);

/**
 * Kinds that act for the administrator, on the whole process: a Restricted access host refuses them
 * although the web host serves them.
 */
const ADMIN_ROUTE_KINDS: ReadonlySet<HostBoundMsg["kind"]> = new Set<HostBoundMsg["kind"]>([
  "reload",
]);

/** Built-ins that act for the administrator, by their exact label (see ADMIN_ROUTE_KINDS). */
const ADMIN_BUILTINS: ReadonlySet<string> = new Set(["/reload"]);

/** Whether a message of `kind` from a page may run. */
export function browserRouteAllowed(host: BrowserHost, kind: HostBoundMsg["kind"]): boolean {
  if (SHARED_ROUTE_KINDS.has(kind)) return true;
  if (host === "restricted") {
    return (
      RESTRICTED_ROUTE_KINDS.has(kind) ||
      (WEB_HOST_ROUTE_KINDS.has(kind) && !ADMIN_ROUTE_KINDS.has(kind))
    );
  }
  return host === "webHost" ? WEB_HOST_ROUTE_KINDS.has(kind) : EXTENSION_ROUTE_KINDS.has(kind);
}

/** Built-ins run by their exact label (classifyCommandLabel's `builtin`) in both hosts. */
const SHARED_BUILTINS: ReadonlySet<string> = new Set([
  "/new",
  "/compact",
  "/model",
  "/session",
  "/copy",
  "/resume",
  "/help",
]);

/** Built-ins only the extension runs for a page, by their exact label or as the menu lists them. */
const EXTENSION_BUILTINS: ReadonlySet<string> = new Set([
  ...SHARED_BUILTINS,
  "/reload",
  "/debug",
  "/trust",
  "/fork",
  "/tree",
  "/settings",
  "/tools",
  "/checkpoint",
  "/share",
  "/changelog",
  "/browser",
  "/auth",
  "/login",
  "/logout",
]);

/**
 * Built-ins a Restricted access host runs besides the shared ones: /fork offers the fork list to the
 * page that typed it (the same list as the fork route), and the fork moves only that page.
 */
const RESTRICTED_BUILTINS: ReadonlySet<string> = new Set(["/fork"]);

function allowedBuiltins(host: BrowserHost): ReadonlySet<string> {
  if (host === "restricted") {
    return new Set(
      [...SHARED_BUILTINS, ...RESTRICTED_BUILTINS].filter((name) => !ADMIN_BUILTINS.has(name)),
    );
  }
  return host === "webHost" ? new Set([...SHARED_BUILTINS, "/reload"]) : EXTENSION_BUILTINS;
}

/** `! cmd` / `!! cmd`, the same test as the submit path's bang branch (which reads the line trimmed). */
const BANG = /^(!!?)[ \t\u3000]/;

/**
 * A one-line slash command whose token is a built-in only (not an extension, skill or prompt) and
 * not one a page may run: /providers and the like.
 */
function isRefusedBuiltinToken(
  host: BrowserHost,
  text: string,
  builtInOnlyToken: BuiltInOnlyToken,
): boolean {
  const token = builtInOnlyToken(text);
  if (token === undefined) return false;
  const name = `/${token}`;
  return (
    !allowedBuiltins(host).has(name) &&
    name !== "/name" &&
    name !== "/thinking" &&
    name !== "/models"
  );
}

/** Whether a command label, as classifyCommandLabel reads it, may run for a page. */
export function browserExecCommandAllowed(
  host: BrowserHost,
  command: ClassifiedCommandLabel,
  builtInOnlyToken: BuiltInOnlyToken,
): boolean {
  switch (command.kind) {
    case "name":
    case "thinking":
    case "insert":
      return true;
    case "arg":
      if (command.name === "login") return host === "extension";
      return command.name === "model" || command.name === "models";
    case "checkpoint":
      return host === "extension";
    case "browser":
      return host === "extension";
    case "builtin":
      return allowedBuiltins(host).has(command.name);
    case "default":
      return !isRefusedBuiltinToken(host, command.label, builtInOnlyToken);
    default:
      return false;
  }
}

/**
 * Restricted access: what a viewer (a connection that shows a session without holding its write
 * lock) may send. Each of these acts on that connection alone: it shows something on that page,
 * reports that page's own state, or moves that page to another session (a fork leaves the session
 * it forks from as it was). Every other kind changes
 * the session, or answers it, and is the writer's.
 */
const VIEWER_ROUTE_KINDS: ReadonlySet<HostBoundMsg["kind"]> = new Set<HostBoundMsg["kind"]>([
  "init",
  "stats",
  "copy_last",
  "copy_messages",
  "cmd_arg_complete",
  "run_cmd",
  "choose_model",
  "model_picker_closed",
  "surface_focus",
  "overlay_focus",
  "ext_viewport_width",
  "markdown_columns",
  "file_query",
  "compose_draft",
  "open_external",
  "resume",
  "new_session",
  "fork",
  "fork_from",
]);

/** Built-ins a viewer may run: they show something on its page, or move it to another session. */
const VIEWER_BUILTINS: ReadonlySet<string> = new Set([
  "/new",
  "/resume",
  "/fork",
  "/model",
  "/session",
  "/copy",
  "/help",
]);

/**
 * Whether a viewer may send `msg`. `exec_command` is the viewer's when the command only shows
 * something or moves the page (see VIEWER_BUILTINS); `submit` when the line is `/new`, `/resume`
 * or `/fork`; `pick_item` when it answers the `/resume` list or the fork list, which go to the page
 * that asked.
 */
export function viewerMessageAllowed(
  kind: HostBoundMsg["kind"],
  detail: { label?: string; text?: string; pickerId?: string },
): boolean {
  if (VIEWER_ROUTE_KINDS.has(kind)) return true;
  switch (kind) {
    case "exec_command":
      return detail.label !== undefined && viewerExecCommandAllowed(detail.label);
    case "submit": {
      const line = detail.text?.trim();
      return line === "/new" || line === "/resume" || line === "/fork";
    }
    case "pick_item":
      return detail.pickerId === "resume" || detail.pickerId === "fork";
    default:
      return false;
  }
}

/** Whether a viewer may run the command `label`, read as classifyCommandLabel reads it. */
function viewerExecCommandAllowed(label: string): boolean {
  const command = classifyCommandLabel(label);
  switch (command.kind) {
    case "rolePick":
    case "hotkeys":
    case "insert":
      return true;
    case "builtin":
      return VIEWER_BUILTINS.has(command.name);
    default:
      return false;
  }
}

/** Whether a typed line may run for a page; checked before the built-ins `submit` handles itself. */
export function browserSubmitAllowed(
  host: BrowserHost,
  text: string,
  builtInOnlyToken: BuiltInOnlyToken,
): boolean {
  if (BANG.test(text.trimStart())) return false;
  const line = text.trimEnd();
  if (line === "/new" || line === "/resume") return true;
  if (line === "/fork") return host === "extension" || host === "restricted";
  if (classifyCommandLabel(line).kind === "browser") return host === "extension";
  return !isRefusedBuiltinToken(host, text, builtInOnlyToken);
}

/**
 * Whether a shell command typed by the user (`!`, `/bash`) may run for a page. Never: its running
 * state and its cancel button are VS Code's (a progress notification), which a page cannot reach.
 */
export function browserUserBashAllowed(): boolean {
  return false;
}

/** What the inline picker's Cancel row sends. It opens nothing. */
const PICKER_CANCEL = "__cancel__";

/**
 * Whether a page's answer `itemId` to the inline picker `pickerId` may be used. The tree picker is
 * not offered to a page, and a resume answer must be one of the rows the picker was opened with
 * (`offeredRows`, of the session the page shows): its value is opened as a session path otherwise.
 */
export function browserPickerAllowed(
  pickerId: string,
  itemId: string,
  offeredRows: { has(itemId: string): boolean } | undefined,
): boolean {
  if (pickerId === "tree") return false;
  if (pickerId !== "resume") return true;
  return itemId === PICKER_CANCEL || offeredRows?.has(itemId) === true;
}

/** Built-ins the menu lists although a page does not run them by their exact label (see execCommandAllowed). */
const MENU_ONLY_BUILTINS = ["/name", "/thinking"] as const;

/**
 * The command menu for a page: only the built-ins it runs, and every extension, skill and prompt
 * command (the other built-ins are refused anyway). Display only.
 */
export function browserMenuEntries(host: BrowserHost, entries: CmdEntry[]): CmdEntry[] {
  const builtins = allowedBuiltins(host);
  return entries.filter(
    (e) =>
      e.category !== "built-in" ||
      e.isExtension ||
      builtins.has(e.label) ||
      (MENU_ONLY_BUILTINS as readonly string[]).includes(e.label),
  );
}
