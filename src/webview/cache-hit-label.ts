import type { CacheHitSnapshot } from "./protocol.ts";

export interface CacheHitLabel {
  text: string;
  title: string;
}

const fmt = (n: number): string => n.toLocaleString("en-US");

const HEADLINE = "Prompt cache hit rate of the latest response, whichever model answered it";
const WARMING_NOTE = "Cache warming refreshes are not counted.";

/**
 * The status bar label for the prompt cache hit rate of one response, or undefined when there is
 * nothing to show: no snapshot, or no prompt tokens at all.
 *
 * `hit 97%` is cache reads over all prompt tokens, rounded down so that 100% means no token
 * missed the cache. A response that reported neither cache reads nor cache writes gets
 * `hit –`: the provider may not report cache use, so 0% would be a claim the data cannot
 * support. The host drops the snapshot after an error, an abort, an all-zero usage response, a
 * compaction or a context edit.
 *
 * The text is one part of the `cache:` phrase of the status bar. `warmingShown` says whether the
 * warming label (`cache: not warming`) is drawn in front of it: the part then starts with `, `
 * (`cache: not warming, hit 97%`), otherwise with `cache: ` (`cache: hit 97%`).
 */
export function describeCacheHit(
  snapshot: CacheHitSnapshot | undefined,
  warmingShown: boolean,
): CacheHitLabel | undefined {
  if (!snapshot) return undefined;
  const { input, cacheRead, cacheWrite } = snapshot;
  const total = input + cacheRead + cacheWrite;
  if (!(total > 0)) return undefined;
  const lead = warmingShown ? ", " : "cache: ";

  if (cacheRead + cacheWrite === 0) {
    return {
      text: `${lead}hit –`,
      title: [
        HEADLINE,
        "Not reported: the response reported neither cache reads nor cache writes.",
        "The provider may not report cache use, or every token missed the cache.",
        `Prompt tokens: ${fmt(input)}`,
        WARMING_NOTE,
      ].join("\n"),
    };
  }

  const percent = Math.floor((cacheRead * 100) / total);
  return {
    text: `${lead}hit ${percent}%`,
    title: [
      HEADLINE,
      `Read from cache: ${fmt(cacheRead)} tokens`,
      `Written to cache: ${fmt(cacheWrite)} tokens`,
      `Not cached: ${fmt(input)} tokens`,
      `Rate = read / (read + written + not cached). ${WARMING_NOTE}`,
    ].join("\n"),
  };
}
