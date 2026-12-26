import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { CacheWarmingSnapshot } from "./webview/protocol.ts";

/**
 * The prompt cache warming state of `session` for the status bar, or undefined when there is
 * nothing to show: warming is `off`, the session has no warmer, or the state cannot be read.
 *
 * Reads only public API (`AgentSession.cacheWarmingStatus`, `SettingsManager.getCacheWarmingMode`).
 * No vscode import, so the `/session` text and the status bar can share it. It never throws:
 * `pushState` calls it on every snapshot and a failing read must not stop the snapshot.
 */
export function getCacheWarmingSnapshot(
  session: Pick<AgentSession, "cacheWarmingStatus" | "settingsManager"> | undefined,
  now: number = Date.now(),
): CacheWarmingSnapshot | undefined {
  try {
    const mode = session?.settingsManager?.getCacheWarmingMode?.();
    if (mode !== "streaming" && mode !== "idle") return undefined;
    const status = session?.cacheWarmingStatus;
    if (!status) return undefined;
    const decision = status.decision;
    return {
      observedAt: now,
      mode,
      state: status.state,
      ...(status.reason !== undefined ? { reason: status.reason } : {}),
      ...(status.nextWarmAt !== undefined ? { nextWarmAt: status.nextWarmAt } : {}),
      ...(status.extensionOverride ? { extensionOverride: true } : {}),
      ...(decision
        ? {
            decision: {
              action: decision.action,
              phase: decision.phase,
              expectedSavings: decision.expectedSavings,
              warmCost: decision.warmCost,
              missCost: decision.missCost,
              continuationProbability: decision.continuationProbability,
              economicsAvailable: decision.economicsAvailable,
            },
          }
        : {}),
    };
  } catch {
    return undefined;
  }
}
