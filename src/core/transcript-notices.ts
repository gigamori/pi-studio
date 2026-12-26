// transcript-notices.ts — transcript notices (`notices.*` settings) derived from session entries.
//
// The pi CLI shows four kinds of one-line notices in its transcript: cache misses, cache warming
// cost, compaction / branch summary cost and dropped reasoning. Its helpers are not exported from
// `@earendil-works/pi-coding-agent` (the package exposes only `.` and `./rpc-entry`, and `index.ts`
// leaves these out; `getDroppedReasoning` lives inside `interactive-mode.ts`), so the judgement,
// thresholds and wording are copied here.
//
// Copied from pi coding-agent 1.7.0 (migration-baseline fb0fe8235):
//   - core/cache-stats.ts: detectMiss, asPreviousRequest, scan, collectCacheMisses, CACHE_TTL_MS,
//     NOISE_FLOOR_TOKENS (aligned with v1.10.0 d71e7d693 up to servedModelKey)
//   - core/cache-warmer.ts: formatCacheWarmingUsage
//   - modes/interactive/components/footer.ts: formatTokens
//   - modes/interactive/interactive-mode.ts: REASONING_DROP_DIAGNOSTICS, getDroppedReasoning,
//     the wording and thresholds of addCacheMissNotice, addCompactionCostNotice and
//     maybeShowThinkingDropNotice
// transcript-notices.test.ts compares the copies with the installed pi build. It must not import
// vscode: the web host bundles this file through ChatCore.

import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/** The `notices` settings of pi (`SettingsManager.getNotices()`). */
export interface NoticeFlags {
  cacheMisses: boolean;
  cacheWarming: boolean;
  compactionCosts: boolean;
  reasoningDrops: boolean;
}

const NO_NOTICES: NoticeFlags = {
  cacheMisses: false,
  cacheWarming: false,
  compactionCosts: false,
  reasoningDrops: false,
};

/** The session's `notices` settings; a session without a settings manager shows no notices. */
export function noticeFlagsOf(session: {
  settingsManager?: { getNotices?(): NoticeFlags };
}): NoticeFlags {
  return session.settingsManager?.getNotices?.() ?? NO_NOTICES;
}

export type TranscriptNoticeKind =
  | "cacheMiss"
  | "cacheWarming"
  | "compactionCost"
  | "reasoningDrop";

/** The `history` item a notice becomes. No `entryId`: the bubble gets no edit or fork button. */
export interface TranscriptNoticeItem {
  role: "custom";
  customType: "transcriptNotice";
  display: true;
  content: string;
  /** `warning` draws an orange rule, `dim` plain muted text. */
  tone: "warning" | "dim";
  noticeKind: TranscriptNoticeKind;
  timestamp: number;
}

/** Prompt-cache TTL: idle gaps longer than this are named as the likely cause of a miss. */
export const CACHE_TTL_MS = 5 * 60 * 1000;

/** Per-turn misses at or below this are cache breakpoint granularity noise. */
const NOISE_FLOOR_TOKENS = 1024;

/** A miss shows a notice only when it re-billed at least this many tokens or this many dollars. */
const NOTICE_MIN_TOKENS = 20_000;
const NOTICE_MIN_COST = 0.1;

export interface CacheMiss {
  missedTokens: number;
  missedCost: number;
  idleMs: number;
  modelChanged: boolean;
}

/** Minimal pricing lookup, satisfied by ModelRuntime. Cost is $/million tokens. */
export interface ModelPriceSource {
  getModel(provider: string, modelId: string): { cost: { cacheRead: number } } | undefined;
}

interface PreviousRequest {
  promptTokens: number;
  modelKey: string;
  timestamp: number;
  reportedCache: boolean;
}

function detectMiss(
  prev: PreviousRequest | undefined,
  message: AssistantMessage,
  models: ModelPriceSource,
): CacheMiss | undefined {
  const usage = message.usage;
  const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
  if (
    !prev ||
    promptTokens <= 0 ||
    (usage.cacheRead + usage.cacheWrite === 0 && !prev.reportedCache)
  ) {
    return undefined;
  }

  const missedTokens = Math.min(prev.promptTokens, promptTokens) - usage.cacheRead;
  if (missedTokens <= NOISE_FLOOR_TOKENS) return undefined;

  const paidTokens = usage.input + usage.cacheWrite;
  const paidPerToken = paidTokens > 0 ? (usage.cost.input + usage.cost.cacheWrite) / paidTokens : 0;
  const readPerToken =
    usage.cacheRead > 0
      ? usage.cost.cacheRead / usage.cacheRead
      : (models.getModel(message.provider, message.model)?.cost.cacheRead ?? 0) / 1_000_000;

  return {
    missedTokens,
    missedCost: missedTokens * Math.max(0, paidPerToken - readPerToken),
    idleMs: Math.max(0, message.timestamp - prev.timestamp),
    modelChanged: servedModelKey(message) !== prev.modelKey,
  };
}

function servedModelKey(message: AssistantMessage): string {
  return `${message.provider}/${message.responseModel ?? message.model}`;
}

function asPreviousRequest(
  message: AssistantMessage,
  reportedCache: boolean,
): PreviousRequest | undefined {
  const usage = message.usage;
  const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
  if (promptTokens <= 0) return undefined;
  return {
    promptTokens,
    modelKey: servedModelKey(message),
    timestamp: message.timestamp,
    reportedCache: reportedCache || usage.cacheRead + usage.cacheWrite > 0,
  };
}

/**
 * All counted cache misses across a session, keyed by the assistant message (by reference) that
 * paid for them. `entries` is `SessionManager.getEntries()`, like the pi CLI.
 */
export function collectCacheMisses(
  entries: readonly SessionEntry[],
  models: ModelPriceSource,
): Map<AssistantMessage, CacheMiss> {
  let prev: PreviousRequest | undefined;
  const misses = new Map<AssistantMessage, CacheMiss>();
  for (const entry of entries) {
    if (entry.type === "compaction" || entry.type === "branch_summary") {
      prev = undefined;
      continue;
    }
    if (entry.type === "usage" && entry.kind === "cache_warm") {
      const promptTokens = entry.usage.input + entry.usage.cacheRead + entry.usage.cacheWrite;
      if (promptTokens > 0) {
        prev = {
          promptTokens,
          modelKey: `${entry.provider}/${entry.model}`,
          timestamp: Date.parse(entry.timestamp),
          reportedCache: true,
        };
      }
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      const miss = detectMiss(prev, entry.message, models);
      if (miss) misses.set(entry.message, miss);
      prev = asPreviousRequest(entry.message, prev?.reportedCache ?? false) ?? prev;
    }
  }
  return misses;
}

/** Compact token counts, as the pi CLI footer shows them. */
export function formatTokens(count: number): string {
  if (count < 1000) return count.toString();
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1000000) return `${Math.round(count / 1000)}k`;
  if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
  return `${Math.round(count / 1000000)}M`;
}

/** One-line text for the total cost of one or more consecutive cache warms. */
export function formatCacheWarmingUsage(totalCost: number, note?: string): string {
  const noteText = note ? ` (${note})` : "";
  const cost = totalCost.toFixed(6).replace(/(\.\d{3}\d*?)0+$/, "$1");
  return `Cache warmed${noteText}: $${cost}`;
}

/** The notice text of a miss, or undefined when it is below the notice threshold. */
export function cacheMissText(miss: CacheMiss): string | undefined {
  if (miss.missedTokens < NOTICE_MIN_TOKENS && miss.missedCost < NOTICE_MIN_COST) return undefined;
  const cost = miss.missedCost >= 0.01 ? ` (~$${miss.missedCost.toFixed(2)})` : "";
  const reBilled = `${formatTokens(miss.missedTokens)} tokens re-billed${cost}`;
  let label = "Cache miss";
  if (miss.modelChanged) {
    label = "Cache miss after model switch";
  } else if (miss.idleMs >= CACHE_TTL_MS) {
    label = `Cache miss after ${Math.round(miss.idleMs / 60_000)}m idle`;
  }
  return `${label}: ${reBilled}`;
}

/** The notice text for the usage a compaction or branch summary billed. */
export function compactionCostText(kind: "compaction" | "branch_summary", usage: Usage): string {
  const tokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  const cost = usage.cost.total >= 0.01 ? ` (~$${usage.cost.total.toFixed(2)})` : "";
  const label = kind === "compaction" ? "Compaction" : "Branch summary";
  return `${label}: ${formatTokens(tokens)} tokens billed${cost}`;
}

interface ReasoningDropDiagnostic {
  provider: string;
  /** Transformation `type` of a withheld block. */
  droppedType: string;
  /** Singular and plural name of a withheld block. */
  noun: [string, string];
}

/** Assistant diagnostics that list reasoning a provider withheld from the model, by type. */
const REASONING_DROP_DIAGNOSTICS = new Map<string, ReasoningDropDiagnostic>([
  [
    "anthropic_input_transformations",
    {
      provider: "Anthropic",
      droppedType: "thinking_dropped",
      noun: ["thinking block", "thinking blocks"],
    },
  ],
  [
    "openai_input_transformations",
    { provider: "OpenAI", droppedType: "reasoning", noun: ["reasoning item", "reasoning items"] },
  ],
]);

export interface DroppedReasoning {
  diagnostic: ReasoningDropDiagnostic;
  count: number;
  reasons: string[];
}

/** Count the reasoning blocks a provider reported as withheld from the request behind `message`. */
export function getDroppedReasoning(message: AssistantMessage): DroppedReasoning | undefined {
  for (const diagnostic of message.diagnostics ?? []) {
    const kind = REASONING_DROP_DIAGNOSTICS.get(diagnostic.type);
    if (!kind) continue;
    // Session data: diagnostics details are untyped JSON.
    const transformations = diagnostic.details?.transformations;
    if (!Array.isArray(transformations)) continue;
    const dropped = transformations.filter(
      (transformation): transformation is Record<string, unknown> =>
        typeof transformation === "object" &&
        transformation !== null &&
        (transformation as Record<string, unknown>).type === kind.droppedType,
    );
    if (dropped.length === 0) continue;
    const reasons = new Set<string>();
    for (const transformation of dropped) {
      if (typeof transformation.reason === "string") reasons.add(transformation.reason);
    }
    return { diagnostic: kind, count: dropped.length, reasons: [...reasons] };
  }
  return undefined;
}

function reasoningDropText(dropped: DroppedReasoning): string {
  const { provider, noun: nouns } = dropped.diagnostic;
  const noun = nouns[dropped.count === 1 ? 0 : 1];
  const reasons = dropped.reasons.length > 0 ? `: ${dropped.reasons.join(", ")}` : "";
  return `${provider} dropped ${dropped.count} ${noun}${reasons} (details in session)`;
}

/**
 * The reasoning-drop notices of a branch, keyed by assistant message. A provider reports a
 * withheld block again on every later request that replays it, so a message gets a notice only
 * when its count is above the previous assistant message's of the same kind. Errored and aborted
 * messages get none but still count as the previous message.
 */
export function collectReasoningDropTexts(
  branch: readonly SessionEntry[],
): Map<AssistantMessage, string> {
  const texts = new Map<AssistantMessage, string>();
  let previous: DroppedReasoning | undefined;
  for (const entry of branch) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const message = entry.message;
    const dropped = getDroppedReasoning(message);
    const repeated =
      dropped !== undefined &&
      previous?.diagnostic === dropped.diagnostic &&
      dropped.count <= previous.count;
    if (
      dropped &&
      !repeated &&
      message.stopReason !== "aborted" &&
      message.stopReason !== "error"
    ) {
      texts.set(message, reasoningDropText(dropped));
    }
    previous = dropped;
  }
  return texts;
}

export function noticeItem(
  noticeKind: TranscriptNoticeKind,
  content: string,
  timestamp: number,
): TranscriptNoticeItem {
  return {
    role: "custom",
    customType: "transcriptNotice",
    display: true,
    content,
    tone: noticeKind === "cacheWarming" ? "dim" : "warning",
    noticeKind,
    timestamp,
  };
}

/** Cost and note behind a cache-warming item, so a following warm can fold into it. */
const warmTotals = new WeakMap<TranscriptNoticeItem, { cost: number; note: string | undefined }>();

/**
 * Append the notice of one cache-warm usage entry to `data`. Back-to-back warms with the same note
 * (nothing between them in `data`) become one line carrying the summed cost.
 */
export function appendCacheWarmNotice(
  data: unknown[],
  entry: { usage: Usage; note?: string; timestamp: string },
): void {
  const last = data[data.length - 1] as TranscriptNoticeItem | undefined;
  const totals = last ? warmTotals.get(last) : undefined;
  if (last && totals && totals.note === entry.note) {
    totals.cost += entry.usage.cost.total;
    last.content = formatCacheWarmingUsage(totals.cost, entry.note);
    return;
  }
  const cost = entry.usage.cost.total;
  const item = noticeItem(
    "cacheWarming",
    formatCacheWarmingUsage(cost, entry.note),
    new Date(entry.timestamp).getTime(),
  );
  warmTotals.set(item, { cost, note: entry.note });
  data.push(item);
}
