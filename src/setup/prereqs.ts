import { posix, win32 } from "node:path";

export type ToolId = "uv" | "node" | "git-bash";

export interface ToolCheck {
  readonly id: ToolId;
  readonly label: string;
  /** Where the tool was found; undefined when it was not. */
  readonly found: string | undefined;
}

export interface PrereqDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  /** True when the path is a file the user can run. Nothing is started. */
  isRunnable(path: string): boolean;
  /** The bash the bash tool would use on Windows; undefined when there is none. */
  resolveBash(): string | undefined;
}

export const UV_TASKFLOW_WARNING =
  "uv was not found, and taskflow is being turned on: taskflow runs its hooks through uv, so it will not work until uv is installed.";

const RESTART_NOTE =
  'A new install may not be visible to this VS Code until you restart it. After installing, restart VS Code, then run "Pi: Setup" again (or choose Check again if the tool is already on this VS Code\'s PATH).';

function envValue(deps: PrereqDeps, name: string): string | undefined {
  if (deps.platform !== "win32") return deps.env[name];
  const key = Object.keys(deps.env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : deps.env[key];
}

/** Looks a command up on PATH without running it. */
export function findOnPath(name: string, deps: PrereqDeps): string | undefined {
  const windows = deps.platform === "win32";
  const flavor = windows ? win32 : posix;
  const dirs = (envValue(deps, "PATH") ?? "").split(flavor.delimiter).filter((dir) => dir !== "");
  const extensions = windows
    ? (envValue(deps, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((e) => e !== "")
    : [""];
  for (const dir of dirs) {
    for (const extension of extensions) {
      const candidate = flavor.join(dir.replace(/^"|"$/g, ""), `${name}${extension}`);
      if (deps.isRunnable(candidate)) return candidate;
    }
  }
  return undefined;
}

export function checkTools(deps: PrereqDeps): ToolCheck[] {
  const checks: ToolCheck[] = [
    { id: "uv", label: "uv", found: findOnPath("uv", deps) },
    { id: "node", label: "Node.js (node)", found: findOnPath("node", deps) },
  ];
  if (deps.platform === "win32") {
    checks.push({ id: "git-bash", label: "Git Bash (bash)", found: deps.resolveBash() });
  }
  return checks;
}

export function installGuide(id: ToolId, platform: NodeJS.Platform): string {
  if (id === "uv") {
    const command =
      platform === "win32"
        ? 'powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"'
        : "curl -LsSf https://astral.sh/uv/install.sh | sh";
    return `Install uv as described at https://docs.astral.sh/uv/getting-started/installation/ (for this system: ${command}).`;
  }
  if (id === "node") return "Install Node.js from https://nodejs.org/.";
  return "Install Git for Windows (it includes Git Bash) from https://git-scm.com/download/win.";
}

export function describeChecks(checks: readonly ToolCheck[], platform: NodeJS.Platform): string {
  const lines = checks.map((check) =>
    check.found === undefined
      ? `Missing: ${check.label}. ${installGuide(check.id, platform)}`
      : `Found: ${check.label} (${check.found})`,
  );
  if (checks.some((check) => check.found === undefined)) lines.push("", RESTART_NOTE);
  lines.push("", "Nothing was installed or started by this check.");
  return lines.join("\n");
}

export interface PrereqUi {
  /** "again" checks once more, "continue" goes on without the missing tools, undefined cancels the setup. */
  pickAction(
    detail: string,
    missing: readonly ToolCheck[],
  ): Promise<"again" | "continue" | undefined>;
}

export type PrereqResult = { status: "cancelled" } | { status: "done"; missing: readonly ToolId[] };

export async function runPrereqs(
  ui: PrereqUi,
  check: () => ToolCheck[],
  platform: NodeJS.Platform,
): Promise<PrereqResult> {
  for (;;) {
    const checks = check();
    const missing = checks.filter((entry) => entry.found === undefined);
    if (missing.length === 0) return { status: "done", missing: [] };
    const action = await ui.pickAction(describeChecks(checks, platform), missing);
    if (action === undefined) return { status: "cancelled" };
    if (action === "continue") return { status: "done", missing: missing.map((m) => m.id) };
  }
}
