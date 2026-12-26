import { observeFacts, renderBlock, renderBody } from "../env-facts/index.ts";
import type { EnvFacts, ObserveDeps } from "../env-facts/index.ts";

export type GenerateTarget = "global" | "project";

/** Observes the facts for one target; `cwd` is read only for the project target. */
export type FactsObserver = (target: GenerateTarget, cwd: string) => Promise<EnvFacts>;

export interface ObserverOptions {
  platform?: NodeJS.Platform;
  shellPath?: string;
  agentDir: string;
  deps?: ObserveDeps;
}

export function createObserver(options: ObserverOptions): FactsObserver {
  return (target, cwd) =>
    observeFacts({
      target,
      platform: options.platform,
      cwd: target === "project" ? cwd : undefined,
      shellPath: options.shellPath,
      agentDir: options.agentDir,
      deps: options.deps,
    });
}

/** The `<pi-studio-env id="env">` block for a target. A global block holds machine-wide facts only. */
export async function generateBlock(
  observe: FactsObserver,
  target: GenerateTarget,
  cwd: string,
): Promise<string> {
  return renderBlock(await observe(target, cwd));
}

export async function generateBody(
  observe: FactsObserver,
  target: GenerateTarget,
  cwd: string,
): Promise<string> {
  return renderBody(await observe(target, cwd));
}
