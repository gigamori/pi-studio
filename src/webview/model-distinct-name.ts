// PARITY SOURCE: pi coding-agent modes/interactive/model-search.ts splitModelLabel and
// getDistinctModelName (v1.5.2; added in 606af8662). Neither is a root export.
// Drift check: compare the two functions below with that file, ignoring whitespace.

const splitModelLabel = (value: string): string[] =>
  value
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * Returns the model name when it has words the ID does not, e.g. a renamed override like
 * "MiniMax M3 [rasmus@openrouter, parasail]" for "minimax/minimax-m3". Names that only
 * restate the ID with different casing, separators, or a dropped namespace/version suffix
 * ("Claude Sonnet 4.5 (EU)" for "eu.anthropic.claude-sonnet-4-5-20250929-v1:0") return undefined.
 */
export function getDistinctModelName(item: { id: string; name?: string }): string | undefined {
  const name = item.name?.trim();
  if (!name) return undefined;
  const idWords = splitModelLabel(item.id);
  const idTokens = new Set(idWords);
  const compactId = idWords.join("");
  // Single-character words must match a whole ID token: "4" is not covered by "mistral-small-2603".
  const isCovered = (word: string) =>
    idTokens.has(word) || (word.length > 1 && compactId.includes(word));
  return splitModelLabel(name).every(isCovered) ? undefined : name;
}
