/**
 * Pure click-target resolution for the chat panel's linkified file-path
 * elements (`data-path`/`data-line`/`data-col`, written by the linkify pass —
 * specs/chat-search-filelink-design.md §4.2/§4.3). Kept DOM-only (no vscode
 * API import) so the click-delegation wiring in webview-entry.ts stays a thin
 * shell around this and is unit-testable without a real WebView host.
 *
 * It also classifies the `href` of a Markdown link of the transcript, so a link whose destination is
 * a file acts like the path written in the text (F-006a).
 */

export interface FileLinkClick {
  path: string;
  line?: number;
  col?: number;
}

/** `closest("[data-path]")` boundary walk from the click target, so a click
 *  anywhere inside a (possibly multi-node) linkified span still resolves. */
export function resolveFileLinkClick(target: EventTarget | null): FileLinkClick | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest("[data-path]");
  if (!el) return null;
  const path = el.getAttribute("data-path");
  if (!path) return null;

  const line = parsePositiveInt(el.getAttribute("data-line"));
  const col = parsePositiveInt(el.getAttribute("data-col"));
  return { path, line, col };
}

/**
 * Restricted access: the URL that downloads `path` through session `sessionId`, under the page's
 * download path (`<prefix>/files/`, which the page gives in `__PI_FILES_PATH__`). The server
 * resolves a relative path from the session's working directory, then its scratch directory.
 */
export function fileDownloadUrl(filesPath: string, sessionId: string, path: string): string {
  return `${filesPath}${encodeURIComponent(sessionId)}?path=${encodeURIComponent(path)}`;
}

/** What a click on a file link does: open the file in VS Code, or download it (Restricted access). */
export type FileLinkAction =
  | {
      readonly kind: "open_file";
      readonly path: string;
      readonly line?: number;
      readonly col?: number;
    }
  | { readonly kind: "download"; readonly url: string };

/**
 * What a click on `link` does. Without `downloads` (VS Code, Power access) it asks the host to open
 * the file. A page of Restricted access passes `downloads`: the host opens no file there, so the
 * link downloads the file through the session the page shows; nothing, before the page knows it.
 */
export function fileLinkAction(
  link: FileLinkClick,
  downloads?: { readonly filesPath: string; readonly sessionId: string | undefined },
): FileLinkAction | undefined {
  if (!downloads) return { kind: "open_file", path: link.path, line: link.line, col: link.col };
  if (!downloads.sessionId) return undefined;
  return {
    kind: "download",
    url: fileDownloadUrl(downloads.filesPath, downloads.sessionId, link.path),
  };
}

/**
 * Open `url` as a download in a browser tab of its own (`target="_blank"` and `download`), so a
 * refused download leaves the chat's page as it is. Call it from a click: the browser lets a page
 * open a tab only then.
 */
export function openFileDownload(doc: Document, url: string): void {
  const anchor = doc.createElement("a");
  anchor.href = url;
  anchor.target = "_blank";
  anchor.rel = "noopener";
  anchor.download = "";
  anchor.style.display = "none";
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function parsePositiveInt(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** What a Markdown link's `href` points at (F-006a): a file of this workspace, a place inside the
 *  page (`#…`, empty), or anywhere else. */
export type MarkdownLinkTarget =
  | { readonly kind: "file"; readonly path: string; readonly line?: number; readonly col?: number }
  | { readonly kind: "in-page" }
  | { readonly kind: "other" };

const OTHER: MarkdownLinkTarget = { kind: "other" };

/** `L<line>[C<col>]`, then a range's end `-[L]<line>[C<col>]`: a fragment that names a line. */
const LINE_FRAGMENT = /^L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i;
/** A trailing `:<line>`, `:<line>:<col>` or `:<line>-<line>` of a path. */
const LINE_SUFFIX = /^(.+?):(\d+)(?::(\d+)|-\d+)?$/;

/**
 * Classify the `href` of a Markdown link, as `getAttribute("href")` gives it (marked has
 * percent-encoded it). A file link's path is decoded, its query dropped, and its line (and column)
 * read from a `#L12`-style fragment or a `:12` suffix. Nothing here checks that the file exists or
 * is allowed: the host does, as for a path written in the text.
 */
export function markdownLinkTarget(href: string): MarkdownLinkTarget {
  const raw = href.trim();
  if (raw === "" || raw.startsWith("#")) return { kind: "in-page" };
  if (raw.startsWith("//")) return OTHER;

  let rest = raw;
  if (/^[A-Za-z]:(?:[/\\]|%5C)/i.test(raw)) {
    // A Windows absolute path: `C:` is a drive, not a scheme.
  } else if (/^file:/i.test(raw)) {
    rest = raw.slice("file:".length);
    if (rest.startsWith("//")) {
      const end = rest.slice(2).search(/[/?#]/);
      const authority = end < 0 ? rest.slice(2) : rest.slice(2, 2 + end);
      if (authority !== "" && authority.toLowerCase() !== "localhost") return OTHER;
      rest = end < 0 ? "" : rest.slice(2 + end);
    }
    if (/^\/[A-Za-z]:/.test(rest)) rest = rest.slice(1);
  } else if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw)) {
    return OTHER;
  }

  let fragment = "";
  const hash = rest.indexOf("#");
  if (hash >= 0) {
    fragment = rest.slice(hash + 1);
    rest = rest.slice(0, hash);
  }
  const query = rest.indexOf("?");
  if (query >= 0) rest = rest.slice(0, query);

  let path = rest;
  try {
    path = decodeURIComponent(rest);
  } catch {
    // A broken percent-escape: keep the path as written.
  }

  let line: number | undefined;
  let col: number | undefined;
  const byFragment = LINE_FRAGMENT.exec(fragment);
  line = byFragment ? parsePositiveInt(byFragment[1] ?? null) : undefined;
  if (line !== undefined) {
    col = parsePositiveInt(byFragment![2] ?? null);
  } else {
    const bySuffix = LINE_SUFFIX.exec(path);
    const suffixLine = bySuffix ? parsePositiveInt(bySuffix[2] ?? null) : undefined;
    if (bySuffix && suffixLine !== undefined) {
      path = bySuffix[1]!;
      line = suffixLine;
      col = parsePositiveInt(bySuffix[3] ?? null);
    }
  }

  if (path === "") return OTHER;
  return { kind: "file", path, line, col };
}

/** What a click on a Markdown link of the transcript asks for: open a file, or nothing (a link
 *  inside the page). A link to anywhere else resolves to null and is left to the host. */
export type MarkdownLinkClick =
  | { readonly kind: "file"; readonly link: FileLinkClick }
  | { readonly kind: "in-page" };

/**
 * Resolve a click against the `<a href>` of a `<markdown-block>` inside `root` (the transcript).
 * Anchors that are not Markdown links stay out: a download link (`download`), an ANSI link
 * (`data-href`), and any anchor outside a block, such as an overlay's card.
 */
export function resolveMarkdownLinkClick(
  target: EventTarget | null,
  root: Element | null | undefined,
): MarkdownLinkClick | null {
  if (!(target instanceof Element) || !root) return null;
  const anchor = target.closest("a[href]");
  if (!anchor || anchor.hasAttribute("download") || anchor.hasAttribute("data-href")) return null;
  const block = anchor.closest("markdown-block");
  if (!block || !root.contains(block)) return null;

  const resolved = markdownLinkTarget(anchor.getAttribute("href") ?? "");
  if (resolved.kind === "in-page") return { kind: "in-page" };
  if (resolved.kind === "other") return null;
  return { kind: "file", link: { path: resolved.path, line: resolved.line, col: resolved.col } };
}
