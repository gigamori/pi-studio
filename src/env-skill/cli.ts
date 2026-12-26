import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { ObserveDeps } from "../env-facts/index.ts";
import { formatCheck, runCheck } from "./check.ts";
import { createObserver, generateBlock } from "./generate.ts";
import type { FactsObserver, GenerateTarget } from "./generate.ts";
import { applyInstall, planDigest, planInstall, planPolicyInstall } from "./install.ts";
import type { InstallPlan } from "./install.ts";
import { findPolicy, policyUsage, renderPolicyBlock } from "./policies.ts";

export interface CliIo {
  cwd: string;
  env: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  deps?: ObserveDeps;
  /** Replaces the default observer (tests). */
  observe?: FactsObserver;
  out: (text: string) => void;
  err: (text: string) => void;
}

export const USAGE = `usage: pi-studio-env [--agent-dir <dir>] [--shell <bash path>] [--cwd <dir>] <command>
  generate [global|project]          print a freshly observed block (default: global)
  install  [global|project] [--yes <digest>]
                                     add or replace the block in the target's context file;
                                     without --yes only the diff and its digest are printed;
                                     --yes writes only if the plan still has that digest
                                     (default: global)
  install  [global|project] --policy <id> [--yes <digest>]
                                     the same for a policy template (see \`policy\`)
  policy   [<id>]                    print a policy template as a block; without an id,
                                     print the templates with a one-line description each
  check                              compare every block pi reads with a freshly generated one,
                                     and every policy block with its template`;

const OPTIONS = {
  "agent-dir": { type: "string" },
  shell: { type: "string" },
  cwd: { type: "string" },
  yes: { type: "string" },
  policy: { type: "string" },
  help: { type: "boolean" },
} as const;

function expandTilde(p: string, home: string): string {
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(home, p.slice(2));
  return p;
}

/** Same resolution as coding-agent's getAgentDir: the environment variable, else ~/.pi/agent. */
export function defaultAgentDir(env: CliIo["env"], home: string): string {
  const fromEnv = env.PI_CODING_AGENT_DIR;
  return fromEnv ? expandTilde(fromEnv, home) : join(home, ".pi", "agent");
}

function parseTarget(arg: string | undefined): GenerateTarget | null {
  if (arg === undefined) return "global";
  return arg === "global" || arg === "project" ? arg : null;
}

function parse(argv: string[]) {
  try {
    return {
      ok: true as const,
      ...parseArgs({ args: argv, options: OPTIONS, allowPositionals: true }),
    };
  } catch (err) {
    return { ok: false as const, message: (err as Error).message };
  }
}

function policyRefusal(id: string): string {
  const head =
    id === "env"
      ? "env is the environment block, not a policy template; generate and install handle it."
      : `unknown policy id: ${id}`;
  return `${head}\n${policyUsage()}`;
}

interface PlanTexts {
  /** Follows the target path in the "No change" line. */
  current: string;
  /** Why a digest can fail to match. */
  mismatch: string;
}

async function runPlan(
  io: CliIo,
  plan: InstallPlan,
  yes: string | undefined,
  texts: PlanTexts,
): Promise<number> {
  for (const w of plan.warnings) io.out(`WARNING: ${w}`);
  if (plan.action === "refused") {
    io.err(`REFUSED: ${plan.refusal}`);
    return 1;
  }
  if (plan.action === "none") {
    io.out(`No change: ${plan.targetPath} ${texts.current}`);
    return 0;
  }
  const verb = plan.created
    ? "Creating"
    : plan.action === "replace"
      ? "Replacing the block in"
      : "Appending to";
  io.out(`${verb} ${plan.targetPath}`);
  io.out(plan.diff);
  const digest = planDigest(plan);
  io.out(`Plan digest: ${digest}`);
  if (yes === undefined) {
    io.out(
      `NOT WRITTEN. Run the same command with --yes ${digest} once the user has agreed to this diff.`,
    );
    return 0;
  }
  if (yes !== digest) {
    io.err(
      `REFUSED: --yes ${yes} is not the digest of this plan (${digest}). ${texts.mismatch} Run the command without --yes, show the new diff, and use its digest.`,
    );
    return 1;
  }
  applyInstall(plan);
  io.out(`Written: ${plan.targetPath}`);
  return 0;
}

/** Returns the process exit code: 0 done, 1 refused or failed, 2 bad usage. */
export async function main(argv: string[], io: CliIo): Promise<number> {
  const parsed = parse(argv);
  if (!parsed.ok) {
    io.err(`${parsed.message}\n${USAGE}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.out(USAGE);
    return 0;
  }
  const [command, targetArg, ...rest] = positionals;
  if (rest.length > 0) {
    io.err(`unexpected argument: ${rest[0]}\n${USAGE}`);
    return 2;
  }
  if (values.policy !== undefined && command !== "install") {
    io.err(`--policy applies to install only\n${USAGE}`);
    return 2;
  }
  if (command === "policy") {
    if (values.yes !== undefined) {
      io.err(`policy takes no --yes\n${policyUsage()}`);
      return 2;
    }
    if (targetArg === undefined) {
      io.out(policyUsage());
      return 0;
    }
    const template = findPolicy(targetArg);
    if (!template) {
      io.err(policyRefusal(targetArg));
      return 2;
    }
    io.out(renderPolicyBlock(template));
    return 0;
  }
  const target = parseTarget(targetArg);
  if (target === null) {
    io.err(`unknown target: ${targetArg}\n${USAGE}`);
    return 2;
  }

  const agentDir = resolve(values["agent-dir"] ?? defaultAgentDir(io.env, homedir()));
  const cwd = resolve(values.cwd ?? io.cwd);
  const observe =
    io.observe ??
    createObserver({
      platform: io.platform,
      shellPath: values.shell,
      agentDir,
      deps: io.deps,
    });

  switch (command) {
    case "generate":
      io.out(await generateBlock(observe, target, cwd));
      return 0;
    case "install": {
      if (values.policy !== undefined) {
        const template = findPolicy(values.policy);
        if (!template) {
          io.err(policyRefusal(values.policy));
          return 2;
        }
        const plan = await planPolicyInstall({ template, target, agentDir, cwd });
        return runPlan(io, plan, values.yes, {
          current: `already holds the ${template.id} policy block.`,
          mismatch:
            "The file differs from the diff that was shown, or the digest was not copied from it.",
        });
      }
      const plan = await planInstall({ target, agentDir, cwd, observe });
      return runPlan(io, plan, values.yes, {
        current: "already holds the generated block.",
        mismatch:
          "The file or the observed facts differ from the diff that was shown, or the digest was not copied from it.",
      });
    }
    case "check":
      if (targetArg !== undefined) {
        io.err(`check takes no target\n${USAGE}`);
        return 2;
      }
      io.out(formatCheck(await runCheck({ agentDir, cwd, observe })));
      return 0;
    default:
      io.err(
        `${command === undefined ? "missing command" : `unknown command: ${command}`}\n${USAGE}`,
      );
      return 2;
  }
}
