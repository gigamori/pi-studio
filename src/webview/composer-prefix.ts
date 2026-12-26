// composer-prefix.ts — the pj:/mode:/role: prefix at the head of the chat input, as pure functions.
// It imports nothing, so the host can read it as well as the webview.

/** The keys a composer prefix carries, in the order they are written. */
const PREFIX_KEYS = ["pj", "mode", "role"] as const;

export function buildPrefixString(project: string, mode: string, role?: string): string {
  const parts: string[] = [];
  if (project && project !== "(none)") parts.push(`pj:${project}`);
  if (mode) parts.push(`mode:${mode}`);
  if (role) parts.push(role.includes(" ") ? `role:"${role}"` : `role:${role}`);
  return parts.length ? parts.join(" ") + " " : "";
}

/**
 * Split the leading `pj:`/`mode:`/`role:` tokens off `text`; what follows them is the body, and
 * `gap` is the whitespace between the last token and the body (`""` without a token). A value whose
 * opening quote has no closing quote is not a token, so it stays in the body.
 */
export function splitPrefixBody(text: string): {
  prefixes: Map<string, string>;
  body: string;
  gap: string;
} {
  const prefixes = new Map<string, string>();
  const re = /^(pj|mode|role):("([^"]*)"|([^\s"]\S*))(\s*)/;
  let rest = text;
  let gap = "";
  while (true) {
    const m = re.exec(rest);
    if (!m) break;
    prefixes.set(m[1]!, m[3] !== undefined ? m[3]! : m[4]!);
    gap = m[5]!;
    rest = rest.slice(m[0].length);
  }
  return { prefixes, body: rest, gap };
}

/**
 * A prefix as `buildPrefixString` writes it, then `body`. A line break the user put in `gap`, the
 * whitespace that separated them, is kept; otherwise the prefix's own single space is.
 */
export function joinPrefixBody(prefix: string, gap: string, body: string): string {
  return (prefix && /[\r\n]/.test(gap) ? prefix.trimEnd() + gap : prefix) + body;
}

/**
 * Merge an injected text into `base`. Each prefix key takes the injected value over the base's,
 * in pj, mode, role order. With `replaceBody` (a fork) the base's body and role are dropped and the
 * injected body is the whole body; otherwise the two bodies are joined with one space. `gap` is the
 * whitespace in front of the merged body: the injected text's when its body leads, unless the base
 * already holds a line break there.
 */
export function mergeInjectedText(
  base: string,
  injected: string,
  replaceBody: boolean,
): { prefixes: Map<string, string>; body: string; gap: string } {
  const from = splitPrefixBody(base);
  const added = splitPrefixBody(injected);
  const prefixes = new Map<string, string>();
  for (const key of PREFIX_KEYS) {
    const kept = replaceBody && key === "role" ? undefined : from.prefixes.get(key);
    const value = added.prefixes.get(key) ?? kept;
    if (value !== undefined) prefixes.set(key, value);
  }
  const injectedLeads = replaceBody || (from.body === "" && !/[\r\n]/.test(from.gap));
  return {
    prefixes,
    body: replaceBody ? added.body : joinBodies(from.body, added.body),
    gap: injectedLeads ? added.gap : from.gap,
  };
}

function joinBodies(base: string, added: string): string {
  if (base === "") return added;
  if (added === "") return base;
  return /\s$/.test(base) ? base + added : `${base} ${added}`;
}
