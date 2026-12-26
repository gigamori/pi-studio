/**
 * Links an extension's TUI output (OSC 8) points at, and the click that opens one.
 *
 * Kept free of the vscode API so both sides use it: the WebView only makes a link of a target the
 * host would open, and the host checks the target again before it opens anything. The target is
 * whatever the extension wrote, which need not match the text shown, so it is limited to http and
 * https and is shown to the user in the link's `title`.
 */

/** The longest target a link may have: OAuth authorization URLs run to a few thousand characters. */
export const MAX_EXTERNAL_URL_LENGTH = 8192;

/**
 * `raw` when it is an http or https URL the host may open, else undefined. A target with a control
 * character is refused, since a terminal would not take one in an OSC 8 target either.
 */
export function openableExternalUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw === "" || raw.length > MAX_EXTERNAL_URL_LENGTH) {
    return undefined;
  }
  // oxlint-disable-next-line no-control-regex -- control characters are what is refused
  if (/[\x00-\x1f\x7f-\x9f]/.test(raw)) return undefined;
  let protocol: string;
  try {
    protocol = new URL(raw).protocol;
  } catch {
    return undefined;
  }
  return protocol === "http:" || protocol === "https:" ? raw : undefined;
}

/** `closest("a[data-href]")` from the click target, and the target the host may open. */
export function resolveExternalLinkClick(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  const link = target.closest("a[data-href]");
  return openableExternalUrl(link?.getAttribute("data-href")) ?? null;
}

/**
 * Ask the host to open a link of extension output when it is clicked. One listener on `doc`
 * covers every place such a link is drawn (a dialog, a widget, a header or footer).
 */
export function installExternalLinkClick(
  doc: Document,
  post: (message: { kind: "open_external"; url: string }) => void,
): void {
  doc.addEventListener("click", (e) => {
    const url = resolveExternalLinkClick(e.target);
    if (url === null) return;
    e.preventDefault();
    post({ kind: "open_external", url });
  });
}
