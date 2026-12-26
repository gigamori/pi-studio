import { platform as hostPlatform } from "../core/platform.ts";
import {
  getAgentDir,
  getShellConfig,
  type ExtensionAPI,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import {
  bodiesContain,
  detectEnvBlocks,
  nowIsoOffset,
  observeFacts,
  renderBody,
  shellFactFor,
  shellLine,
  sharedFactsCache,
  type EnvFacts,
  type FactsCache,
  type ObserveDeps,
} from "../env-facts/index.ts";
import { currentSkillRuntime, ensureSkill, type SkillRuntime } from "../env-skill/skill-md.ts";
import { resolveConfiguredShellPath } from "./workspace-sandbox.ts";

// Persisted in existing sessions under this name (it dates from when workspace-sandbox owned
// the message), so it stays as it was.
const ENV_TIME_CUSTOM_TYPE = "workspace-sandbox-env-time";

export interface EnvPreambleSkillOptions {
  /** Absolute path of the bundled pi-studio-env script (dist/skills/pi-studio-env/...). */
  scriptPath: string;
  /** Directory the generated SKILL.md is written under (the extension's global storage). */
  rootDir: string;
  /** What runs the script; defaults to the runtime of this process (see currentSkillRuntime). */
  runtime?: SkillRuntime;
  log?: (message: string) => void;
}

export interface EnvPreambleOptions {
  /** Offers the pi-studio-env skill through resources_discover; omitted, no skill is offered. */
  skill?: EnvPreambleSkillOptions;
  /** The shellPath the bash tool actually resolves with; see ShellGuardOptions. */
  getEffectiveShellPath?: () => string | undefined;
  /** Replaces the git / stat probes. */
  deps?: ObserveDeps;
  cache?: FactsCache;
  now?: () => Date;
  agentDir?: string;
  platform?: NodeJS.Platform;
}

export function createEnvPreambleExtension(options: EnvPreambleOptions = {}): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    envPreambleBody(pi, options);
  };
}

/** Back-compat bare factory shape, like the other always-on extensions. */
export const envPreambleExtension: ExtensionFactory = createEnvPreambleExtension();

function resolveShellPath(options: EnvPreambleOptions, platform: NodeJS.Platform) {
  if (platform !== "win32") return undefined;
  try {
    const configured = options.getEffectiveShellPath
      ? options.getEffectiveShellPath()
      : resolveConfiguredShellPath(hostPlatform().config.getConfiguration("pi"));
    return getShellConfig(configured).shell;
  } catch {
    return undefined;
  }
}

function envPreambleBody(pi: ExtensionAPI, options: EnvPreambleOptions): void {
  const platform = options.platform ?? process.platform;
  // Resolved once per session: getShellConfig can fall back to a synchronous `where` lookup.
  const shellPath = resolveShellPath(options, platform);
  const now = options.now ?? (() => new Date());
  const cache = options.cache ?? sharedFactsCache;
  const agentDir = options.agentDir ?? getAgentDir();
  // The first observation per cwd stays for the life of this session. The shared cache keeps
  // only observations in which every probe answered, so a session that lost a fact to a
  // timeout does not hand the gap to later sessions; this map keeps the system prompt of THIS
  // session identical from turn to turn (a changed prefix would drop the provider prompt cache).
  const observed = new Map<string, Promise<EnvFacts>>();
  const observeOnce = (cwd: string): Promise<EnvFacts> => {
    let hit = observed.get(cwd);
    if (!hit) {
      hit = observeFacts({
        target: "harness",
        platform,
        cwd,
        shellPath,
        agentDir,
        deps: options.deps,
        cache,
      });
      observed.set(cwd, hit);
    }
    return hit;
  };

  const skill = options.skill;
  if (skill) {
    pi.on("resources_discover", () => {
      const placed = ensureSkill({
        scriptPath: skill.scriptPath,
        rootDir: skill.rootDir,
        agentDir,
        shellPath,
        runtime: skill.runtime ?? currentSkillRuntime(),
      });
      if (placed.ok) return { skillPaths: [placed.dir] };
      (skill.log ?? console.warn)(`[pi-studio-env] skill not offered: ${placed.reason}`);
      return {};
    });
  }

  pi.on("before_agent_start", async (event, ctx) => {
    const detection = detectEnvBlocks(event.systemPrompt);
    if (detection.present && !detection.hasBody) return undefined;

    // A persisted message keeps its place in history; see the cache notes that used to live in
    // workspace-sandbox.ts: a `context` injection would move the cache breakpoint every call.
    // A run started by an idle `pi.sendMessage(..., { triggerTurn: true })` (fired since pi 1.2)
    // gets the env section but not the time message: the section keeps its system prompt the same
    // as a user run's, and a time message per such run would pile up hidden entries in history.
    const message =
      event.messageType === "custom"
        ? undefined
        : {
            customType: ENV_TIME_CUSTOM_TYPE,
            content: `[env] current time: ${nowIsoOffset(now())}`,
            display: false,
          };

    if (!detection.present) {
      const facts = await observeOnce(ctx.cwd);
      return {
        systemPrompt: `${event.systemPrompt}\n\n${renderBody(facts)}`,
        ...(message ? { message } : {}),
      };
    }

    const shell = shellFactFor(platform, shellPath);
    if (shell) {
      const line = shellLine(shell);
      if (!bodiesContain(detection, line)) {
        return {
          systemPrompt: `${event.systemPrompt}\n\n[env] ${line}`,
          ...(message ? { message } : {}),
        };
      }
    }
    return message ? { message } : undefined;
  });
}
