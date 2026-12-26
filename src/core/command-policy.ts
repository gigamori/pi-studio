// command-policy.ts — how a command label is read before it runs (ChatCore.executeCommandByLabel).
//
// A label comes from the WebView's command menu or from a typed slash line. Keeping the reading
// in one pure function lets the executor and a host's allow-list (the web host refuses some
// commands) see the same command for the same label.

/** The built-ins that executeCommandByLabel's switch runs by their exact label. */
export const BUILTIN_COMMAND_LABELS = [
  "/new",
  "/compact",
  "/model",
  "/export",
  "/share",
  "/changelog",
  "/session",
  "/copy",
  "/fork",
  "/import",
  "/resume",
  "/reload",
  "/debug",
  "/tree",
  "/trust",
  "/auth",
  "/help",
  "/sessions",
  "/login",
  "/logout",
] as const;

export type BuiltinCommandLabel = (typeof BUILTIN_COMMAND_LABELS)[number];

export type ClassifiedCommandLabel =
  /** The toolbar role button: open the role picker. */
  | { kind: "rolePick" }
  /** `/checkpoint [<label>]` */
  | { kind: "checkpoint"; arg: string | undefined }
  /** `/bash <command>`, `/bash! <command>`; no command when only the name was picked. */
  | { kind: "bash"; name: "bash" | "bash!"; command: string | undefined }
  /** `/model <term>`, `/models <term>`, `/login <provider>`, `/export <path>`, `/import <path>` */
  | { kind: "arg"; name: "model" | "models" | "login" | "export" | "import"; rest: string }
  /** `/name [<name>]` */
  | { kind: "name"; arg: string | undefined }
  /** `/hotkeys`; an argument is ignored. */
  | { kind: "hotkeys" }
  /** `/thinking [<level>]` */
  | { kind: "thinking"; arg: string | undefined }
  /** `/browser [<words>]`: an operation of the chat host (Browser Access), read before any other name. */
  | { kind: "browser"; arg: string | undefined }
  /** `/subagent` and `/@<name>`: they need an argument, so the label goes back to the input. */
  | { kind: "insert"; label: string }
  | { kind: "builtin"; name: BuiltinCommandLabel }
  /** Anything else: a skill, prompt template, agent or extension command, or an unknown name. */
  | { kind: "default"; label: string };

const BASH_LABEL = /^\/(bash!?)(?:\s+([\s\S]+))?$/;
const ARG_LABEL = /^\/(models?|login|export|import)\s+(.+)$/s;

function optionalArg(label: string, name: string): string | undefined {
  const arg = label.slice(name.length).trim();
  return arg.length > 0 ? arg : undefined;
}

function isBuiltinLabel(label: string): label is BuiltinCommandLabel {
  return (BUILTIN_COMMAND_LABELS as readonly string[]).includes(label);
}

/** Read a command label the way executeCommandByLabel runs it. The label is trimmed first. */
export function classifyCommandLabel(rawLabel: string): ClassifiedCommandLabel {
  const label = rawLabel.trim();
  if (label === "role-pick") return { kind: "rolePick" };
  if (label === "/browser" || /^\/browser\s/.test(label)) {
    return { kind: "browser", arg: optionalArg(label, "/browser") };
  }
  if (label === "/checkpoint" || label.startsWith("/checkpoint ")) {
    return { kind: "checkpoint", arg: optionalArg(label, "/checkpoint") };
  }
  const bash = BASH_LABEL.exec(label);
  if (bash) {
    return { kind: "bash", name: bash[1] as "bash" | "bash!", command: bash[2] };
  }
  const arg = ARG_LABEL.exec(label);
  if (arg) {
    return {
      kind: "arg",
      name: arg[1] as "model" | "models" | "login" | "export" | "import",
      rest: arg[2]!,
    };
  }
  if (label === "/name" || label.startsWith("/name ")) {
    return { kind: "name", arg: optionalArg(label, "/name") };
  }
  if (label === "/hotkeys" || label.startsWith("/hotkeys ")) return { kind: "hotkeys" };
  if (label === "/thinking" || label.startsWith("/thinking ")) {
    return { kind: "thinking", arg: optionalArg(label, "/thinking") };
  }
  if (label === "/subagent" || label.startsWith("/@")) return { kind: "insert", label };
  if (isBuiltinLabel(label)) return { kind: "builtin", name: label };
  return { kind: "default", label };
}
