import type { CacheWarmingSnapshot } from "./protocol.ts";

/**
 * How long past its scheduled time a snapshot may still be drawn. The host sends a snapshot on
 * turn and run boundaries and after each refresh, not at the time a refresh is decided, so a
 * refresh that was stopped or failed leaves the schedule behind with nothing to replace it.
 * Past this window the label is dropped instead of showing a refresh that no longer happens.
 */
export const CACHE_WARMING_STALE_GRACE_MS = 60_000;

export interface CacheWarmingLabel {
  text: string;
  title: string;
  /** Draw again every second until this local time; absent when the label never changes by itself. */
  liveUntil?: number;
}

/** `m:ss`, or `h:mm:ss` from one hour. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${ss}` : `${minutes}:${ss}`;
}

function usd(value: number): string {
  return `${value < 0 ? "-" : ""}$${Math.abs(value).toFixed(4)}`;
}

function decisionLine(snapshot: CacheWarmingSnapshot): string | undefined {
  const decision = snapshot.decision;
  if (!decision) return undefined;
  if (!decision.economicsAvailable) return "Cache economics are unavailable.";
  const probability = Math.round(decision.continuationProbability * 100);
  return (
    `Expected savings ${usd(decision.expectedSavings)}: a refresh costs ${usd(decision.warmCost)}, ` +
    `losing the cache would cost ${usd(decision.missCost)} more, ` +
    `${probability}% chance of a request before it expires. Decision: ${decision.action}.`
  );
}

function titleOf(snapshot: CacheWarmingSnapshot, stateLine: string): string {
  return [
    `Prompt cache warming (${snapshot.mode} mode)`,
    stateLine,
    decisionLine(snapshot),
    snapshot.extensionOverride ? "An extension changed the decision." : undefined,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

/**
 * The status bar label for `snapshot`, which reached the WebView at local time `receivedAt`.
 * Undefined when nothing should be shown: no snapshot (warming off or unknown), or one whose
 * schedule ran out more than `CACHE_WARMING_STALE_GRACE_MS` ago.
 *
 * Times are taken from the snapshot's own host clock readings (`nextWarmAt - observedAt`) and
 * counted from `receivedAt`, so a WebView whose clock differs from the extension host's
 * (remote development) still counts down correctly.
 */
export function describeCacheWarming(
  snapshot: CacheWarmingSnapshot | undefined,
  receivedAt: number,
  now: number,
): CacheWarmingLabel | undefined {
  if (!snapshot) return undefined;

  if (snapshot.state === "inactive") {
    return {
      text: "cache: not warming",
      title: titleOf(snapshot, `Not warming: ${snapshot.reason ?? "unknown reason"}.`),
    };
  }

  const dueAt =
    snapshot.state === "scheduled" && snapshot.nextWarmAt !== undefined
      ? receivedAt + (snapshot.nextWarmAt - snapshot.observedAt)
      : receivedAt;
  const liveUntil = dueAt + CACHE_WARMING_STALE_GRACE_MS;
  if (now > liveUntil) return undefined;

  if (snapshot.state === "scheduled" && snapshot.nextWarmAt !== undefined && now < dueAt) {
    const remaining = formatCountdown(dueAt - now);
    return {
      text: `cache: warm ${remaining}`,
      title: titleOf(snapshot, `Next refresh in ${remaining}.`),
      liveUntil,
    };
  }

  return {
    text: "cache: refreshing",
    title: titleOf(snapshot, "Refreshing the cache now."),
    liveUntil,
  };
}
