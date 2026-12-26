import type { HostBoundMsg } from "./protocol.ts";

export const SLASH_ROUTES: Record<string, HostBoundMsg["kind"]> = {
  new: "new_session",
  compact: "compact",
  model: "choose_model",
  models: "choose_model",
  export: "export_html",
  changelog: "show_changelog",
  import: "import_session",
  share: "share_session",
  session: "stats",
  copy: "copy_last",
  fork: "fork",
  resume: "resume",
  name: "rename",
  reload: "reload",
  debug: "debug",
  trust: "trust_workspace",
  tree: "tree_open",
  sessions: "session_dashboard",
  auth: "auth_status",
  login: "auth_status",
  logout: "auth_status",
  tools: "tools_open",
  providers: "providers_open",
  settings: "settings_open",
  help: "run_cmd",
};

const kinds = new Set([
  ...Object.values(SLASH_ROUTES),
  "exec_command",
  "submit",
  "submit_rich",
  "steer",
  "follow_up",
]);

export function isComposerAction(
  value: unknown,
): value is Exclude<HostBoundMsg, { kind: "composer_dispatch" }> {
  if (!value || typeof value !== "object") return false;
  const action = value as Record<string, unknown>;
  if (typeof action.kind !== "string" || !kinds.has(action.kind as HostBoundMsg["kind"]))
    return false;
  if (
    ["submit", "submit_rich", "steer", "follow_up"].includes(action.kind) &&
    typeof action.text !== "string"
  )
    return false;
  if (action.kind === "submit_rich" && !Array.isArray(action.attachments)) return false;
  if (action.kind === "exec_command" && typeof action.label !== "string") return false;
  return true;
}
