import { getLastAssistantUsage, type AgentSession } from "@earendil-works/pi-coding-agent";
import type { CacheHitSnapshot } from "./webview/protocol.ts";

/**
 * The prompt tokens of the latest response on the current branch for the status bar, or
 * undefined when there is nothing to show: no response, the latest response ended in an error,
 * was aborted or reported all-zero usage, or a compaction or context edit came after it.
 *
 * The upstream exclusion rule (`getLastAssistantUsage`) is applied to the latest assistant
 * message alone, so an earlier response's figures are never shown as the latest one's.
 *
 * The invalidation matches `estimateProjectedContextTokens` in pi: usage captured before the
 * latest `compaction` or `context_edit` entry is not trusted. Cache warming refreshes are
 * `usage` entries, not `message` entries, so `getLastAssistantUsage` never sees them.
 *
 * No vscode import. It never throws: `pushState` calls it on every snapshot and a failing read
 * must not stop the snapshot.
 */
export function getCacheHitSnapshot(
  session: { sessionManager: Pick<AgentSession["sessionManager"], "getBranch"> } | undefined,
): CacheHitSnapshot | undefined {
  try {
    const branch = session?.sessionManager?.getBranch();
    if (!branch) return undefined;
    const invalidatedAt = branch.findLastIndex(
      (entry) => entry.type === "compaction" || entry.type === "context_edit",
    );
    const entries = branch.slice(invalidatedAt + 1);
    const latest = entries.findLast(
      (entry) => entry.type === "message" && entry.message.role === "assistant",
    );
    const usage = latest ? getLastAssistantUsage([latest]) : undefined;
    if (!usage) return undefined;
    return { input: usage.input, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite };
  } catch {
    return undefined;
  }
}
