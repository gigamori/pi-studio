import type { Usage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export interface UsageBreakdownRow {
  key: string;
  cost: number;
  tokens: number;
}

export const UNATTRIBUTED_USAGE_KEY = "Tools/summaries";
export const REMAINDER_ROW_KEY = "other";
export const REMAINDER_COST_TOLERANCE = 5e-5;

function usageTokens(usage: Usage): number {
  return usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

/**
 * Cost and tokens per model that answered, over every entry of the session file
 * (all branches). Usage that no model produced (tool results, compaction and
 * branch summaries) is grouped under one key so the rows still add up to the
 * session total.
 */
export function aggregateUsageByModel(entries: readonly SessionEntry[]): UsageBreakdownRow[] {
  const totals = new Map<string, UsageBreakdownRow>();
  const add = (key: string, usage: Usage): void => {
    const row = totals.get(key) ?? { key, cost: 0, tokens: 0 };
    row.cost += usage.cost.total;
    row.tokens += usageTokens(usage);
    totals.set(key, row);
  };

  for (const entry of entries) {
    if (entry.type === "message") {
      const message = entry.message;
      if (message.role === "assistant") {
        add(`${message.provider}/${message.responseModel ?? message.model}`, message.usage);
      } else if (message.role === "toolResult" && message.usage) {
        add(UNATTRIBUTED_USAGE_KEY, message.usage);
      }
    } else if (entry.type === "usage") {
      add(`${entry.provider}/${entry.model}`, entry.usage);
    } else if ((entry.type === "compaction" || entry.type === "branch_summary") && entry.usage) {
      add(UNATTRIBUTED_USAGE_KEY, entry.usage);
    }
  }

  return [...totals.values()]
    .filter((row) => row.cost > 0 || row.tokens > 0)
    .sort((a, b) => b.cost - a.cost);
}

/**
 * Adds a row for whatever part of the session total the rows do not explain, so
 * that the lines shown under the total always reconcile with it.
 */
export function withRemainderRow(
  rows: readonly UsageBreakdownRow[],
  total: { cost: number; tokens: number },
): UsageBreakdownRow[] {
  const cost = total.cost - rows.reduce((sum, row) => sum + row.cost, 0);
  if (Math.abs(cost) <= REMAINDER_COST_TOLERANCE) return [...rows];
  const tokens = total.tokens - rows.reduce((sum, row) => sum + row.tokens, 0);
  return [...rows, { key: REMAINDER_ROW_KEY, cost, tokens }];
}

/**
 * The per-model lines shown under the cost total. A single row that merely
 * repeats the total is left out, unless it names a model other than the one
 * selected (for example the physical model a virtual model routed to).
 */
export function costBreakdownLines(
  entries: readonly SessionEntry[],
  total: { cost: number; tokens: number },
  selectedModelKey: string | undefined,
): string[] {
  const rows = withRemainderRow(aggregateUsageByModel(entries), total);
  if (rows.length === 0) return [];
  if (rows.length === 1 && rows[0]!.key === selectedModelKey) return [];
  return rows.map(
    (row) => `  ${row.key}: ${row.cost.toFixed(4)} (${row.tokens.toLocaleString("en-US")} tokens)`,
  );
}
