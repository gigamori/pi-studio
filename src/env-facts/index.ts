export {
  bodiesContain,
  detectBlocks,
  detectEnvBlocks,
  locateBlocks,
  locateEnvBlocks,
  type BlockKind,
  type ClassifiedBlock,
  type ClassifiedBlockSpan,
  type EnvBlock,
  type EnvBlockSpan,
  type EnvDetection,
} from "./detect.ts";
export { classifyShell, shellFactFor } from "./shell.ts";
export { nowIsoOffset } from "./time.ts";
export {
  defaultRun,
  defaultStat,
  FactsCache,
  flipCase,
  observeFacts,
  sharedFactsCache,
  type ObserveDeps,
  type ObserveOptions,
  type RunFn,
  type RunResult,
  type StatFn,
} from "./observe.ts";
export { ENV_TAG_CLOSE, ENV_TAG_OPEN, renderBlock, renderBody, shellLine } from "./render.ts";
export type { EnvFacts, FactsTarget, MachineFacts, ShellFact, ShellKind } from "./types.ts";
