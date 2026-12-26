// member-env.ts — the environment the extension hands to a Restricted access process.
//
// The extension host's environment can hold the owner's credentials (an API token exported in the
// shell that started VS Code), and every process the members' agent starts inherits the child's
// environment. So the extension passes the allowlist only, and the child's launcher cuts its
// environment down to the same allowlist again before anything else runs (pi-studio-web-host
// `src/shared-env.ts`). The two lists are kept equal by a test of pi-studio-web-host, which reads
// this file.

/** The names kept, exactly (upper case; Windows names are matched upper-cased). */
export const MEMBER_ENV_NAMES: readonly string[] = [
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "USERNAME",
  "COMPUTERNAME",
  "OS",
  "NUMBER_OF_PROCESSORS",
  "LANG",
  "TERM",
  "MSYSTEM",
  "PI_CODING_AGENT_DIR",
  "PI_OFFLINE",
  "SYSTEMDRIVE",
  "PROGRAMW6432",
  "COMMONPROGRAMW6432",
];

/** The name families kept: `PROGRAMFILES` and `PROGRAMFILES(X86)`, `PROCESSOR_*`, `LC_*`. */
export const MEMBER_ENV_PREFIXES: readonly string[] = [
  "PROGRAMFILES",
  "COMMONPROGRAMFILES",
  "PROCESSOR_",
  "LC_",
];

/** Makes the extension host's executable (Electron) run as Node; the child's launcher removes it. */
export const RUN_AS_NODE_ENV = "ELECTRON_RUN_AS_NODE";

const NAMES = new Set(MEMBER_ENV_NAMES);

/** Whether the variable `name` is handed to a Restricted access process. */
export function memberEnvKeeps(
  name: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  // `=C:` and the like are the shell's per-drive directories on Windows, not settings.
  if (name.startsWith("=")) return true;
  const key = platform === "win32" ? name.toUpperCase() : name;
  return NAMES.has(key) || MEMBER_ENV_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * The environment of a Restricted access process: the variables of `env` on the allowlist, and
 * `ELECTRON_RUN_AS_NODE=1` so the extension host's executable runs the launcher as Node.
 */
export function memberEnvOf(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && memberEnvKeeps(name, platform)) out[name] = value;
  }
  out[RUN_AS_NODE_ENV] = "1";
  return out;
}
