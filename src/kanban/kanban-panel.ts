// kanban-panel.ts — Taskflow kanban board WebviewPanel
//
// Singleton panel that displays project tasks in a Trello-like board.
// HTML/CSS/JS adapted from generate_kanban.py (ai-agent-toolkit).

import * as vscode from "vscode";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, relative, resolve } from "node:path";
import { marked } from "marked";
import {
  findContainingProjectRoot,
  isInsideProjectRoots,
  loadKanbanData,
  resolveProjectRoots,
  type KanbanData,
  type KanbanTask,
  type KanbanSessionRef,
  type KanbanWarning,
  type PiSessionListing,
} from "./kanban-data-provider.js";
import { resolveWorkspaceCwd } from "../workspace-cwd.ts";
import { piLogoIconPath } from "../pi-logo-icon.ts";
import { listSessionsUnion } from "../session-list.ts";

// ── types ────────────────────────────────────────────────────────────────────

type KanbanHostMsg =
  | { kind: "openSession"; uuid: string; source: "pi" | "cc" | "unknown" }
  | { kind: "runProgress"; project: string; sub: string }
  | { kind: "startTask"; project: string; filePath: string; target: "pi" | "cc" }
  | { kind: "refresh" }
  | { kind: "viewMd"; filePath: string }
  | { kind: "navigateLink"; href: string; base: string }
  | { kind: "openInEditor"; filePath: string };

// ── singleton panel manager ──────────────────────────────────────────────────

let currentPanel: vscode.WebviewPanel | null = null;
let savedExtensionUri: vscode.Uri | null = null;

/**
 * The board's cwd basis, supplied by the chat provider so the board READS the same tree the
 * chat session WRITES to. `ChatPanelProvider.getCwd()` is `resolveWorkspaceCwd(sessionCwd)`;
 * calling `resolveWorkspaceCwd()` bare here instead pins the board to `workspaceFolders[0]`,
 * and the two diverge the moment `switchPrimaryRoot` moves the session off that folder.
 *
 * The default is unreachable in practice — every read below runs only after `openKanbanPanel`
 * has assigned the callback — and is kept so a stray call degrades to the previous behaviour
 * rather than throwing. It deliberately reuses `resolveWorkspaceCwd` instead of inventing a
 * third notion of cwd.
 */
let savedGetCwd: () => string = () => resolveWorkspaceCwd();

/**
 * The settings `sessionDir` of the live chat session (absolute, already trust-gated by the
 * provider), so the board finds sessions the pi CLI wrote there. Unreachable default for the
 * same reason as `savedGetCwd`: it only degrades to "no extra dir".
 */
let savedGetSessionDir: () => string | undefined = () => undefined;

/**
 * The one wording for "the env is set but names no root", shared by the board banner and all
 * three deny paths so the board and the denials cannot drift into describing it differently.
 */
export const ENV_NO_VALID_ROOTS_PHRASE =
  "TASKFLOW_PROJECT_ROOTS is set but contains no path entries";

/** The deny-path form of {@link ENV_NO_VALID_ROOTS_PHRASE}. Exported for the tests. */
export const ENV_NO_VALID_ROOTS_DENY_MESSAGE = `Access denied: ${ENV_NO_VALID_ROOTS_PHRASE} — every root is disabled`;

interface KanbanCallbacks {
  openSessionById: (id: string) => Promise<void>;
  /**
   * Open a new Pi session and put `buildText()` in its input. `buildText` is called once the new
   * session exists, so anything it derives from the session's cwd reflects the session it fills.
   */
  startSessionWithInput: (buildText: () => string) => Promise<void>;
  /**
   * The chat session's cwd basis. Required, not optional: an optional member would let a caller
   * silently reintroduce the very asymmetry this exists to remove.
   */
  getCwd: () => string;
  /** The settings `sessionDir` (absolute) or undefined. Required for the same reason as `getCwd`. */
  getSessionDir: () => string | undefined;
}

/**
 * Shown until the first render's Pi session listing settles. Rendering the board before it would
 * show links the listing has not checked yet, and a click on one could open the wrong harness.
 */
const LOADING_HTML =
  '<!DOCTYPE html><html><head><meta charset="UTF-8">' +
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">` +
  '</head><body style="padding:16px;font-family:var(--vscode-font-family);' +
  'color:var(--vscode-descriptionForeground)">Loading…</body></html>';

/**
 * Bumped by every render. A render whose listing settles after a newer render started, or after
 * its panel was disposed, writes nothing: it would put an older board over a newer one.
 */
let renderSeq = 0;

/**
 * The Pi sessions `openSessionById` can open: the same `listSessionsUnion(cwd, sessionDir)` it
 * calls, with the same cwd and settings `sessionDir` (both come from the chat provider), so a link
 * the board marks `pi` names a session the opener finds. A rejection becomes `ok: false`, never an
 * empty list.
 */
async function listOpenablePiSessions(
  cwd: string,
  sessionDir: string | undefined,
): Promise<PiSessionListing> {
  try {
    const sessions = await listSessionsUnion(cwd, sessionDir);
    return { ok: true, sessions: sessions.map((s) => ({ id: s.id, path: s.path })) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Read the board for the CURRENT cwd and put it in `panel`. The Pi session listing is awaited
 * first; the data read, `localResourceRoots` (when `respecifyRoots`) and the HTML then follow in
 * one synchronous step from the cwd captured before the await, so they cannot describe two trees.
 */
function renderBoard(
  panel: vscode.WebviewPanel,
  extensionUri: vscode.Uri,
  respecifyRoots: boolean,
): Promise<void> {
  const seq = ++renderSeq;
  return renderBoardContent(panel, extensionUri, respecifyRoots, seq).catch((error: unknown) => {
    if (seq !== renderSeq || currentPanel !== panel) return;
    panel.webview.html =
      '<!DOCTYPE html><html><head><meta charset="UTF-8">' +
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none';">` +
      "</head><body>Could not render the kanban board. Close and reopen it to retry.</body></html>";
    const message = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`Could not render the kanban board: ${message}`);
  });
}

async function renderBoardContent(
  panel: vscode.WebviewPanel,
  extensionUri: vscode.Uri,
  respecifyRoots: boolean,
  seq: number,
): Promise<void> {
  const cwd = savedGetCwd();
  const sessionDir = savedGetSessionDir();
  const piSessions = await listOpenablePiSessions(cwd, sessionDir);
  if (seq !== renderSeq || currentPanel !== panel) return;

  if (respecifyRoots) {
    // `localResourceRoots` is fixed at creation, but the cwd-derived root moves with
    // `switchPrimaryRoot` — without this the board would read the new tree while still blocking
    // its images, the D2 split again. The FULL WebviewOptions is re-specified on purpose:
    // assignment REPLACES the object, so a partial one would drop `enableScripts` and leave the
    // board's scripts dead. (`retainContextWhenHidden` is a WebviewPanelOptions field, not part
    // of `webview.options`, so it is unaffected here.)
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(extensionUri, "dist"),
        ...resolveProjectRoots(cwd).map((root) => vscode.Uri.file(root)),
      ],
    };
  }
  const hljsUri = panel.webview
    .asWebviewUri(
      vscode.Uri.joinPath(
        extensionUri,
        "dist",
        "core",
        "export-html",
        "vendor",
        "highlight.min.js",
      ),
    )
    .toString();
  const dompurifyUri = panel.webview
    .asWebviewUri(vscode.Uri.joinPath(extensionUri, "dist", "vendor", "purify.min.js"))
    .toString();
  panel.webview.html = buildKanbanHtml(
    loadKanbanData(cwd, sessionDir, piSessions),
    hljsUri,
    dompurifyUri,
    panel.webview.cspSource,
    allowRemoteImages(),
  );
}

export function openKanbanPanel(
  extensionUri: vscode.Uri,
  callbacks: KanbanCallbacks,
): Promise<void> {
  savedExtensionUri = extensionUri;
  // Assigned BEFORE the reveal early-return: reopening the board must refresh against the
  // session's CURRENT cwd, not the one captured when the panel was first created.
  savedGetCwd = callbacks.getCwd;
  savedGetSessionDir = callbacks.getSessionDir;
  if (currentPanel) {
    currentPanel.reveal();
    return refreshKanbanPanel();
  }

  const cwd = savedGetCwd();
  // Same root set as the data read and the containment boundary. Pinning this to a
  // locally rebuilt cwd-derived path while the board renders cards from a
  // TASKFLOW_PROJECT_ROOTS root would block that root's images in the webview — the D2
  // split, reproduced in <img>.
  //
  // Enumerating the roots once here is sound only while they cannot move. With the env set they
  // cannot: it is fixed at process start. With the env UNSET the single root is derived from
  // cwd, and cwd moves when `switchPrimaryRoot` changes the session's primary folder — so
  // `localResourceRoots` is re-specified on every refresh (see `refreshKanbanPanel`).
  const projectRoots = resolveProjectRoots(cwd);

  currentPanel = vscode.window.createWebviewPanel(
    "pi-studio.kanbanBoard",
    "taskflow kanban",
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [
        vscode.Uri.joinPath(extensionUri, "dist"),
        ...projectRoots.map((root) => vscode.Uri.file(root)),
      ],
    },
  );
  currentPanel.iconPath = piLogoIconPath(extensionUri);

  currentPanel.webview.html = LOADING_HTML;
  currentPanel.webview.onDidReceiveMessage((msg: KanbanHostMsg) => handleMessage(msg, callbacks));
  currentPanel.onDidDispose(() => {
    currentPanel = null;
  });
  return renderBoard(currentPanel, extensionUri, false);
}

/**
 * Re-render the board against the CURRENT cwd. Exported so the activator can fire it when
 * the chat session's primary root changes: the board's data, its containment boundary and
 * its `localResourceRoots` all resolve from that cwd, and a board left open across a switch
 * would otherwise show the old tree's cards while denying every open on them. No-op when no
 * panel is open, so the listener is safe to fire unconditionally.
 */
export function refreshKanbanPanel(): Promise<void> {
  if (!currentPanel || !savedExtensionUri) return Promise.resolve();
  return renderBoard(currentPanel, savedExtensionUri, true);
}

/**
 * `pi.browserChat.allowRemoteImages`, read each time the board's HTML is built (open, and every
 * refresh). The board's `img-src` is part of that HTML, so a change reaches the board at its next
 * refresh.
 */
function allowRemoteImages(): boolean {
  return (
    vscode.workspace.getConfiguration("pi").get<boolean>("browserChat.allowRemoteImages") ?? true
  );
}

/**
 * Answers the webview when the env names no root at all, so the three boundary checks below do
 * not report an env misconfiguration as an ordinary containment denial. Returns true when the
 * caller has been answered and must stop.
 *
 * The denial itself is unchanged — zero roots still denies everything. Only the reason becomes
 * visible; widening the boundary to rescue this case would break the containment contract.
 */
function denyIfNoValidRoots(roots: string[]): boolean {
  if (roots.length > 0) return false;
  currentPanel?.webview.postMessage({
    kind: "mdError",
    message: ENV_NO_VALID_ROOTS_DENY_MESSAGE,
  });
  return true;
}

// ── message handler ──────────────────────────────────────────────────────────

async function handleMessage(msg: KanbanHostMsg, callbacks: KanbanCallbacks): Promise<void> {
  switch (msg.kind) {
    case "openSession": {
      if (msg.source === "cc") {
        const scheme = vscode.env.uriScheme;
        const uri = vscode.Uri.parse(`${scheme}://anthropic.claude-code/open?session=${msg.uuid}`);
        await vscode.env.openExternal(uri);
      } else if (msg.source === "pi") {
        await callbacks.openSessionById(msg.uuid);
      }
      return;
    }
    case "runProgress": {
      const prompt = `pj:${msg.project} /progress ${msg.sub}`;
      // Send the /progress command to a fresh session (tab), mirroring startTask.
      // pi-studio.runCommand ignores its argument (it only opens the command quick
      // pick), so it cannot carry the prompt text — startSessionWithInput opens the
      // session, waits for the chat to be ready, and fills its input.
      await callbacks.startSessionWithInput(() => prompt);
      return;
    }
    case "startTask": {
      // The basis differs by target, deliberately. A pi session is created by THIS extension, so
      // it inherits the chat session's cwd and the path must be relative to that. Claude Code is
      // a separate extension whose cwd this one does not control and which `switchPrimaryRoot`
      // does not move; handing it a path relative to a switched primary root would produce one
      // it cannot resolve, so it keeps the workspace-folder basis it has always had.
      if (msg.target === "cc") {
        const relPath = relative(resolveWorkspaceCwd(), msg.filePath).replace(/\\/g, "/");
        const taskPrompt = `pj:${msg.project} @${relPath}`;
        const scheme = vscode.env.uriScheme;
        const uri = vscode.Uri.parse(
          `${scheme}://anthropic.claude-code/open?prompt=${encodeURIComponent(taskPrompt)}`,
        );
        await vscode.env.openExternal(uri);
      } else {
        // Evaluated once the new session exists: before that, a window whose chat was never
        // opened has no session cwd yet and `savedGetCwd()` is only the first workspace folder.
        await callbacks.startSessionWithInput(() => {
          const relPath = relative(savedGetCwd(), msg.filePath).replace(/\\/g, "/");
          return `pj:${msg.project} @${relPath}`;
        });
      }
      return;
    }
    case "refresh": {
      await refreshKanbanPanel();
      return;
    }
    case "viewMd": {
      // One notion of the projects root, shared with the data read (`resolveProjectRoots`).
      // `findContainingProjectRoot` both decides containment and names the root this file
      // sits under, which is what the link/image rewriters below need as their base.
      // It canonicalizes the candidate, so a non-canonical `<root>/../x` is denied here now.
      const roots = resolveProjectRoots(savedGetCwd());
      if (denyIfNoValidRoots(roots)) return;
      const projectsRoot = findContainingProjectRoot(msg.filePath, roots);
      if (!projectsRoot) {
        currentPanel?.webview.postMessage({
          kind: "mdError",
          message: "Access denied: outside _projects/",
        });
        return;
      }
      try {
        const content = fenceFrontmatter(readFileSync(msg.filePath, "utf-8"));
        marked.use({ gfm: true, breaks: true });
        let html = marked.parse(content) as string;
        html = postProcessImages(html, msg.filePath, currentPanel!.webview, projectsRoot);
        html = postProcessPathLinks(html, msg.filePath, projectsRoot);
        const title = basename(msg.filePath);
        currentPanel?.webview.postMessage({
          kind: "mdContent",
          html,
          filePath: msg.filePath,
          title,
        });
      } catch {
        currentPanel?.webview.postMessage({ kind: "mdError", message: "File not found" });
      }
      return;
    }
    case "navigateLink": {
      const resolved = resolve(dirname(msg.base), msg.href).replace(/\\/g, "/");
      const roots2 = resolveProjectRoots(savedGetCwd());
      if (denyIfNoValidRoots(roots2)) return;
      if (!isInsideProjectRoots(resolved, roots2)) {
        currentPanel?.webview.postMessage({
          kind: "mdError",
          message: "Access denied: outside _projects/",
        });
        return;
      }
      if (resolved.endsWith(".md")) {
        await handleMessage({ kind: "viewMd", filePath: resolved }, callbacks);
      } else {
        await handleMessage({ kind: "openInEditor", filePath: resolved }, callbacks);
      }
      return;
    }
    case "openInEditor": {
      const roots3 = resolveProjectRoots(savedGetCwd());
      if (denyIfNoValidRoots(roots3)) return;
      if (!isInsideProjectRoots(msg.filePath, roots3)) {
        currentPanel?.webview.postMessage({
          kind: "mdError",
          message: "Access denied: outside _projects/",
        });
        return;
      }
      await vscode.window.showTextDocument(vscode.Uri.file(msg.filePath));
      return;
    }
  }
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;

/**
 * Frontmatter becomes a verbatim ```yaml block; no field is ever parsed. That is what makes
 * the preview insensitive to the taskflow note data contract — a `summary:` literal block
 * and an `anchors:` list render as the YAML they are, with nothing to keep in sync.
 *
 * Spliced rather than `String.replace`d: the captured body is DATA, and as a replacement
 * string its `$&` / `` $` `` / `$1` sequences would expand. Free prose in `summary:` makes
 * that reachable — one note in this workspace already carries `` $` `` inside its summary.
 */
export function fenceFrontmatter(content: string): string {
  const match = FRONTMATTER_RE.exec(content);
  if (!match) return content;

  return "```yaml\n" + match[1] + "\n```\n\n" + content.slice(match[0].length);
}

function deriveProjectRoot(mdFilePath: string, projectsRoot: string): string | null {
  const norm = mdFilePath.replace(/\\/g, "/");
  const root = projectsRoot.replace(/\\/g, "/");
  if (!norm.startsWith(root + "/")) return null;
  const afterRoot = norm.slice(root.length + 1); // e.g. "pi-studio-dev/tasks/0_todo/foo.md"
  const slash = afterRoot.indexOf("/");
  if (slash < 0) return null;
  return root + "/" + afterRoot.slice(0, slash); // e.g. ".../pi-studio-dev"
}

export function postProcessPathLinks(
  html: string,
  mdFilePath: string,
  projectsRoot: string,
): string {
  const projectRoot = deriveProjectRoot(mdFilePath, projectsRoot);
  if (!projectRoot) return html;
  const root = projectsRoot.replace(/\\/g, "/");
  const cwd = root.replace(/\/_projects$/, "");
  const PATH_RE =
    /(?:_projects\/[\w-]+\/)?(?:project-notes|handoff|tasks|plans)(?:\/[\w.@_-]+)+\.md/g;
  // Protect existing <a> tags from double-linking
  const anchors: string[] = [];
  let safed = html.replace(/<a\s[^>]*>[\s\S]*?<\/a>/g, (m) => {
    anchors.push(m);
    return `\x00A${anchors.length - 1}\x00`;
  });
  // Link paths in text between tags
  safed = safed.replace(/(>)([^<]+)(<)/g, (_match, open: string, text: string, close: string) => {
    const replaced = text.replace(PATH_RE, (pathStr) => {
      const absPath = pathStr.startsWith("_projects/")
        ? cwd + "/" + pathStr
        : projectRoot + "/" + pathStr;
      // PATH_RE's segment class accepts ".." and absPath is plain concatenation, so
      // normalize before deciding. F-R2: keep resolve() -> backslash replace -> compare;
      // dropping the replace makes every Windows path fail the root prefix test.
      const norm = resolve(absPath).replace(/\\/g, "/");
      // Outside _projects/: emit plain text, not a link that can never be opened.
      if (norm !== root && !norm.startsWith(root + "/")) return pathStr;
      return `<a href="#" class="auto-path-link" data-path="${esc(norm)}">${pathStr}</a>`;
    });
    return open + replaced + close;
  });
  // Restore protected anchors
  // oxlint-disable-next-line no-control-regex -- NUL is the placeholder sentinel written above
  return safed.replace(/\x00A(\d+)\x00/g, (_match, i) => anchors[Number(i)]!);
}

function postProcessImages(
  html: string,
  mdFilePath: string,
  webview: vscode.Webview,
  projectsRoot: string,
): string {
  return html.replace(/<img\s+src="([^"]+)"/g, (match, src: string) => {
    if (src.startsWith("http") || src.startsWith("data:")) return match;
    const resolved = resolve(dirname(mdFilePath), src).replace(/\\/g, "/");
    const normRoot = projectsRoot.replace(/\\/g, "/");
    if (resolved !== normRoot && !resolved.startsWith(normRoot + "/")) return match;
    const uri = webview.asWebviewUri(vscode.Uri.file(resolved));
    return `<img src="${uri}"`;
  });
}

// ── HTML generation ──────────────────────────────────────────────────────────

const PRIORITY_COLORS: Record<string, string> = {
  HIGH: "#c53030",
  MID: "#b7791f",
  LOW: "#276749",
};

const PROJECT_PALETTE = [
  "#6b46c1",
  "#2c7a7b",
  "#c05621",
  "#2d3748",
  "#97266d",
  "#1a365d",
  "#744210",
  "#702459",
  "#2a4365",
  "#285e61",
];

const STATUS_BG: Record<string, string> = {
  "0_todo": "color-mix(in srgb, var(--vscode-editor-background) 85%, #a0aec0)",
  "1_in_progress": "color-mix(in srgb, var(--vscode-editor-background) 85%, #3182ce)",
  "2_done": "color-mix(in srgb, var(--vscode-editor-background) 85%, #38a169)",
};

const STATUS_HEADER_COLOR: Record<string, string> = {
  "0_todo": "#4a5568",
  "1_in_progress": "#2b6cb0",
  "2_done": "#276749",
};

const STATUS_LABELS: Record<string, string> = {
  "0_todo": "TODO",
  "1_in_progress": "In Progress",
  "2_done": "Done",
};

const STATUS_BADGE_LABEL: Record<string, string> = {
  "0_todo": "TODO",
  "1_in_progress": "WIP",
  "2_done": "✓",
};

const TASK_STATUSES = ["0_todo", "1_in_progress", "2_done"] as const;

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * One `@log` entry's row: the anchor form when the UUID resolved, the bare cells otherwise. Built
 * in one place so a group's collapsed head row and the rows inside its `<details>` stay identical.
 */
function renderSessionRow(s: KanbanSessionRef): string {
  const summaryShort = s.summary.length > 72 ? s.summary.slice(0, 72) + "…" : s.summary;
  const cells =
    `<span class="s-date">${esc(s.date)}</span>` +
    `<span class="s-id">[${esc(s.shortId)}]</span>` +
    `<span class="s-summary">${esc(summaryShort)}</span>`;
  if (s.fullUuid) {
    return (
      `<a href="#" data-uuid="${esc(s.fullUuid)}" data-source="${esc(s.source)}" class="session-link">` +
      cells +
      `</a>`
    );
  }
  return cells;
}

function renderSessionListItem(s: KanbanSessionRef, inner: string): string {
  return s.fullUuid ? `<li>${inner}</li>` : `<li class="no-uuid">${inner}</li>`;
}

function renderCard(task: KanbanTask, projColor: string, showStatusBadge: boolean): string {
  const priColor = PRIORITY_COLORS[task.priority] || "#718096";
  const priLabel = task.priority || "—";
  const groups = task.sessions;
  // Counts SESSIONS, never entries: one group is one session, however many `@log` lines it holds.
  // The provider hands over grouped sessions, so `.length` is already the distinct-session count.
  const n = groups.length;

  let body: string;
  if (groups.length > 0) {
    const items = groups
      .map((group) => {
        const head = group[0]!;
        // A single-entry group renders exactly as it did before grouping existed.
        if (group.length === 1) return renderSessionListItem(head, renderSessionRow(head));
        const rest = group
          .slice(1)
          .map((s) => renderSessionListItem(s, renderSessionRow(s)))
          .join("\n");
        return renderSessionListItem(
          head,
          `<details class="sgroup">` +
            `<summary>${renderSessionRow(head)}<span class="more-badge">+${group.length - 1}</span></summary>` +
            `<ul class="sessions sub">${rest}</ul>` +
            `</details>`,
        );
      })
      .join("\n");
    body = `<ul class="sessions">${items}</ul>`;
  } else {
    body = '<p class="no-sessions">No sessions</p>';
  }

  const startBtns =
    `<div class="start-btns">` +
    `<button class="start-btn start-pi" data-target="pi" data-project="${esc(task.project)}" data-filepath="${esc(task.filePath)}">▶ Pi</button>` +
    `<button class="start-btn start-cc" data-target="cc" data-project="${esc(task.project)}" data-filepath="${esc(task.filePath)}">▶ CC</button>` +
    `<button class="view-md-btn" data-filepath="${esc(task.filePath)}">📄</button>` +
    `</div>`;
  body += startBtns;

  let dates = "";
  if (task.created) dates += `<span class="t-date">created ${esc(task.created)}</span>`;
  if (task.updated && task.updated !== task.created)
    dates += `<span class="t-date">updated ${esc(task.updated)}</span>`;
  if (dates) body = `<div class="task-dates">${dates}</div>` + body;

  const statusBadge = showStatusBadge
    ? `<span class="badge st" style="background:${STATUS_HEADER_COLOR[task.status]}">${STATUS_BADGE_LABEL[task.status]}</span>`
    : `<span class="badge proj" style="background:${projColor}">${esc(task.project)}</span>`;

  return `<details class="card" data-status="${task.status}" data-project="${esc(task.project)}">
  <summary>
    <div class="card-tags">
      <span class="badge pri" style="background:${priColor}">${esc(priLabel)}</span>
      ${statusBadge}
    </div>
    <div class="card-title">${esc(task.h1)}</div>
    <span class="expand-hint">▸ ${n} session${n !== 1 ? "s" : ""}</span>
  </summary>
  <div class="card-body">${body}</div>
</details>`;
}

function renderProgressPicker(project: string): string {
  const subs = ["check", "audit", "rebuild"];
  const items = subs
    .map(
      (sub) =>
        `<a class="pm-item" href="#" data-action="progress" data-project="${esc(project)}" data-sub="${sub}">${sub}</a>`,
    )
    .join("");
  return `<details class="progress-picker">
  <summary class="progress-link">/progress ▾</summary>
  <div class="picker-menu">${items}</div>
</details>`;
}

const SOURCE_BADGE: Record<string, string> = {
  pi: '<span class="src-badge src-pi">Pi</span>',
  cc: '<span class="src-badge src-cc">CC</span>',
  unknown: '<span class="src-badge src-unk">?</span>',
};

function renderSessionListItems(
  sessions: { session: KanbanSessionRef; project: string }[],
  itemClass?: string,
): string {
  return sessions
    .map(({ session: s, project }) => {
      const badge = SOURCE_BADGE[s.source] ?? SOURCE_BADGE.unknown!;
      const parts: string[] = [];
      parts.push(badge);
      parts.push(`<span class="s-date">${esc(s.date)}</span>`);
      parts.push(`<span class="s-id">[${esc(s.shortId)}]</span>`);
      if (s.summary) parts.push(`<span class="s-summary">${esc(s.summary)}</span>`);
      const label = parts.join("");
      const cls = itemClass ? ` class="${itemClass}"` : "";
      const noCls = itemClass ? ` class="${itemClass} no-uuid"` : ' class="no-uuid"';
      const projAttr = ` data-project="${esc(project)}"`;
      if (s.fullUuid) {
        return `<li${cls}${projAttr}><a href="#" data-uuid="${esc(s.fullUuid)}" data-source="${esc(s.source)}" class="session-link">${label}</a></li>`;
      }
      return `<li${noCls}${projAttr}>${label}</li>`;
    })
    .join("");
}

function renderUnassignedSection(
  sessions: { session: KanbanSessionRef; project: string }[],
): string {
  if (sessions.length === 0) return "";
  const items = renderSessionListItems(sessions);
  return (
    `<div class="unassigned-section">` +
    `<div class="unassigned-header">Sessions (no task) <span class="ua-count">${sessions.length}</span></div>` +
    `<ul class="sessions">${items}</ul>` +
    `</div>`
  );
}

export function buildKanbanHtml(
  data: KanbanData,
  hljsUri: string,
  dompurifyUri: string,
  cspSource: string,
  allowRemoteImages: boolean,
): string {
  const imgSrc = allowRemoteImages === false ? "data:" : "data: https:";
  const projColors: Record<string, string> = {};
  data.projects.forEach((p, i) => {
    projColors[p.name] = PROJECT_PALETTE[i % PROJECT_PALETTE.length]!;
  });

  // Status view columns
  const byStatus: Record<string, KanbanTask[]> = {
    "0_todo": [],
    "1_in_progress": [],
    "2_done": [],
  };
  for (const proj of data.projects) {
    for (const task of proj.tasks) {
      byStatus[task.status]!.push(task);
    }
  }

  let statusCols = "";
  for (const status of TASK_STATUSES) {
    const tasks = byStatus[status]!;
    const hdrColor = STATUS_HEADER_COLOR[status]!;
    const bg = STATUS_BG[status]!;
    const cards =
      tasks.length > 0
        ? tasks.map((t) => renderCard(t, projColors[t.project]!, false)).join("")
        : '<p class="empty-col">No tasks</p>';
    statusCols += `<div class="column" data-status="${status}" style="background:${bg}">
  <div class="col-header" style="border-bottom:3px solid ${hdrColor}">
    <span class="col-title" style="color:${hdrColor}">${STATUS_LABELS[status]!}</span>
    <span class="col-count" style="background:${hdrColor}">${tasks.length}</span>
  </div>
  <div class="cards">${cards}</div>
</div>`;
  }

  // Status view: unassigned sessions column (4th column)
  const allUnassigned: { session: KanbanSessionRef; project: string }[] = [];
  for (const proj of data.projects) {
    for (const s of proj.unassignedSessions) {
      allUnassigned.push({ session: s, project: proj.name });
    }
  }
  allUnassigned.sort((a, b) =>
    b.session.date > a.session.date ? 1 : b.session.date < a.session.date ? -1 : 0,
  );
  if (allUnassigned.length > 0) {
    const uaItems = renderSessionListItems(allUnassigned, "ua-item");
    statusCols += `<div class="column" data-status="unassigned" style="background:color-mix(in srgb, var(--vscode-editor-background) 85%, #718096)">
  <div class="col-header" style="border-bottom:3px solid #718096">
    <span class="col-title" style="color:#718096">No Task</span>
    <span class="col-count" style="background:#718096">${allUnassigned.length}</span>
  </div>
  <ul class="sessions ua-list">${uaItems}</ul>
</div>`;
  }

  // Project view columns
  let projCols = "";
  for (const proj of data.projects) {
    const color = projColors[proj.name]!;
    const counts: Record<string, number> = {};
    for (const s of TASK_STATUSES) counts[s] = proj.tasks.filter((t) => t.status === s).length;

    const countBadges = TASK_STATUSES.filter((s) => counts[s]! > 0)
      .map(
        (s) =>
          `<span class="pc-count" data-status="${s}" style="background:${STATUS_HEADER_COLOR[s]!}">${STATUS_BADGE_LABEL[s]!} ${counts[s]!}</span>`,
      )
      .join("");

    const sortedTasks = [...proj.tasks].sort(
      (a, b) => TASK_STATUSES.indexOf(a.status) - TASK_STATUSES.indexOf(b.status),
    );
    const cards =
      sortedTasks.length > 0
        ? sortedTasks.map((t) => renderCard(t, color, true)).join("")
        : '<p class="empty-col">No tasks</p>';
    const picker = renderProgressPicker(proj.name);
    const uaSessions = proj.unassignedSessions.map((s) => ({ session: s, project: proj.name }));
    const uaHtml = renderUnassignedSection(uaSessions);
    projCols += `<div class="column" style="background:var(--vscode-sideBar-background)">
  <div class="col-header" style="border-bottom:3px solid ${color}">
    <span class="col-title" style="color:${color}">${esc(proj.name)}</span>
    ${picker}
  </div>
  <div class="pc-counts">${countBadges}</div>
  <div class="cards">${cards}</div>
  ${uaHtml}
</div>`;
  }

  // Legend
  let legendHtml =
    '<button class="leg active" id="leg-all" data-action="projFilter" data-proj="all">All</button>';
  for (const p of data.projects) {
    const c = projColors[p.name];
    legendHtml +=
      `<button class="leg" id="leg-${esc(p.name)}" data-action="projFilter" data-proj="${esc(p.name)}" style="--lc:${c}">` +
      `<span class="leg-dot" style="background:${c}"></span>${esc(p.name)}</button>`;
  }

  // Filter bar
  const filterBarHtml =
    '<div class="filter-bar">' +
    "<span>Filter:</span>" +
    '<button class="fb active" id="fb-all" data-action="filter" data-filter="all">All</button>' +
    TASK_STATUSES.map(
      (s) =>
        `<button class="fb" id="fb-${s}" data-action="filter" data-filter="${s}" style="--fc:${STATUS_HEADER_COLOR[s]}">${STATUS_BADGE_LABEL[s]}</button>`,
    ).join("") +
    "</div>";

  // Directory-resolution warnings. Rendered as a persistent banner above the
  // columns (it sits outside both boards, so it survives a view switch and a
  // re-render) — the projects are absent from this very screen, so the reason
  // belongs on it. Canonical generate_kanban.py reports the same condition on
  // stderr as: [kanban] warn: directory not found for project '<name>'.
  // Split by `kind` rather than rendering every warning under one wording: each copy
  // below is specific to its condition ("the row exists but the directory does not" vs
  // "the root itself is absent"), so a future KanbanWarning kind must not inherit either
  // silently. The switch's `never` branch makes the compiler demand a decision when a
  // kind is added.
  const dirNotFound: Extract<KanbanWarning, { kind: "project-dir-not-found" }>[] = [];
  const rootNotFound: Extract<KanbanWarning, { kind: "projects-root-not-found" }>[] = [];
  const envNoValidRoots: Extract<KanbanWarning, { kind: "env-no-valid-roots" }>[] = [];
  const piListFailed: Extract<KanbanWarning, { kind: "pi-session-list-failed" }>[] = [];
  for (const w of data.warnings) {
    switch (w.kind) {
      case "project-dir-not-found":
        dirNotFound.push(w);
        break;
      case "projects-root-not-found":
        rootNotFound.push(w);
        break;
      case "env-no-valid-roots":
        envNoValidRoots.push(w);
        break;
      case "pi-session-list-failed":
        piListFailed.push(w);
        break;
      default: {
        const exhaustive: never = w;
        void exhaustive;
        break;
      }
    }
  }

  let warningBannerHtml = "";
  // The env names no root at all. FIRST of the three: every other diagnostic — and the empty
  // board, and every `Access denied` the user is about to hit — is downstream of this one, so
  // it is the reason to state before its consequences. The raw value is echoed because ";" and
  // ";;" are invisible in a settings UI; it is a value, so it goes through `esc()` like the
  // paths below (this banner is host-generated HTML, outside DOMPurify).
  const envWarning = envNoValidRoots[0];
  if (envWarning) {
    warningBannerHtml +=
      '<div class="warn-banner" role="alert">' +
      '<span class="warn-icon" aria-hidden="true">⚠</span>' +
      '<div class="warn-text">' +
      `<strong>${esc(ENV_NO_VALID_ROOTS_PHRASE)}.</strong> ` +
      `The value <code class="warn-proj">${esc(envWarning.raw)}</code> splits into no paths, ` +
      "so no root is configured: the board is empty and every open is denied. " +
      "Unset <code>TASKFLOW_PROJECT_ROOTS</code>, or list absolute paths separated by " +
      "<code>;</code>." +
      "</div></div>";
  }
  // A projects root that does not exist at all. Rendered ABOVE the per-project banner:
  // when the root is gone every index row is unreadable too, so the root is the reason.
  // Silence here was the whole content of the sibling defect this answers — an empty
  // board with no diagnostic. The paths are values, so they go through `esc()` like
  // `esc(w.project)` below (this banner is host-generated HTML, outside DOMPurify).
  if (rootNotFound.length > 0) {
    const n = rootNotFound.length;
    const paths = rootNotFound
      .map((w) => `<code class="warn-proj">${esc(w.root)}</code>`)
      .join(", ");
    warningBannerHtml +=
      '<div class="warn-banner" role="alert">' +
      '<span class="warn-icon" aria-hidden="true">⚠</span>' +
      '<div class="warn-text">' +
      `<strong>${n} projects root${n === 1 ? "" : "s"} not found.</strong> ` +
      `No tasks could be read from ${n === 1 ? "it" : "them"}: ${paths}. ` +
      "Run <code>mkdir _projects</code> there (or open the repository root) to opt in. " +
      "When <code>TASKFLOW_PROJECT_ROOTS</code> is set it names every root, and each " +
      "path it lists must exist." +
      "</div></div>";
  }
  if (dirNotFound.length > 0) {
    const n = dirNotFound.length;
    const names = dirNotFound
      .map((w) => `<code class="warn-proj">${esc(w.project)}</code>`)
      .join(", ");
    warningBannerHtml +=
      '<div class="warn-banner" role="alert">' +
      '<span class="warn-icon" aria-hidden="true">⚠</span>' +
      '<div class="warn-text">' +
      `<strong>${n} project${n === 1 ? "" : "s"} excluded from this board.</strong> ` +
      "Listed in <code>_projects/index.md</code> but no directory of that name exists " +
      `under <code>_projects/</code>, so no tasks could be read: ${names}` +
      "</div></div>";
  }
  // The listing failed, which is not the same as listing no session. The error text is a value,
  // so it goes through `esc()` like the paths above.
  const listFailure = piListFailed[0];
  if (listFailure) {
    warningBannerHtml +=
      '<div class="warn-banner" role="alert">' +
      '<span class="warn-icon" aria-hidden="true">⚠</span>' +
      '<div class="warn-text">' +
      "<strong>Pi sessions could not be listed.</strong> " +
      "Pi sessions could not be checked; links may show the wrong harness. " +
      `Refresh to try again. Error: <code class="warn-proj">${esc(listFailure.error)}</code>` +
      "</div></div>";
  }

  const nonce = generateNonce();

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${cspSource}; img-src ${cspSource} ${imgSrc};">
<style>${CSS}</style>
</head>
<body>
<header>
  <h1>taskflow kanban</h1>
  <span class="meta" id="kanban-meta" data-total="${data.totalTasks}">${data.totalTasks} tasks &middot; ${esc(data.generatedAt)}</span>
  <button class="refresh-btn" data-action="refresh" title="Refresh">⟳</button>
  <div class="toggle">
    <button id="btn-status" data-action="view" data-view="status">By Status</button>
    <button id="btn-project" data-action="view" data-view="project">By Project</button>
  </div>
</header>
${filterBarHtml}
<div class="legend">${legendHtml}</div>
${warningBannerHtml}
<div id="board-status" class="board">
${statusCols}
</div>
<div id="board-project" class="board">
${projCols}
</div>
<div id="md-modal" class="md-modal hidden">
  <div class="md-modal-backdrop"></div>
  <div class="md-modal-container">
    <div class="md-modal-header">
      <button id="md-back" class="md-btn md-back hidden">←</button>
      <span id="md-title" class="md-title"></span>
      <button id="md-edit" class="md-btn md-edit">Edit</button>
      <button id="md-close" class="md-btn md-close">×</button>
    </div>
    <div id="md-body" class="md-body"></div>
  </div>
</div>
<script nonce="${nonce}" src="${hljsUri}"></script>
<script nonce="${nonce}" src="${dompurifyUri}"></script>
<script nonce="${nonce}">${JS}</script>
</body>
</html>`;
}

function generateNonce(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(32);
  let nonce = "";
  for (let i = 0; i < 32; i++) {
    nonce += chars.charAt(bytes[i]! % chars.length);
  }
  return nonce;
}

// ── CSS (from generate_kanban.py) ────────────────────────────────────────────

const CSS = `\
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:var(--vscode-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);
  background:var(--vscode-editor-background);color:var(--vscode-editor-foreground);min-height:100vh}
header{background:var(--vscode-titleBar-activeBackground);color:var(--vscode-titleBar-activeForeground);
  padding:10px 20px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header h1{font-size:17px;font-weight:700;letter-spacing:.02em}
.meta{font-size:12px;color:var(--vscode-descriptionForeground);flex:1}
.refresh-btn{font-size:16px;background:transparent;border:1px solid var(--vscode-panel-border);
  color:var(--vscode-descriptionForeground);border-radius:4px;padding:2px 8px;cursor:pointer}
.refresh-btn:hover{color:var(--vscode-titleBar-activeForeground);border-color:var(--vscode-focusBorder)}
.toggle{display:flex;gap:4px}
.toggle button{font-size:11px;font-weight:600;padding:4px 10px;border:1px solid var(--vscode-panel-border);border-radius:4px;
  background:transparent;color:var(--vscode-descriptionForeground);cursor:pointer;letter-spacing:.03em}
.toggle button.active{background:var(--vscode-button-background);color:var(--vscode-button-foreground);
  border-color:var(--vscode-button-background)}
.filter-bar{background:var(--vscode-sideBar-background);padding:5px 20px;display:flex;align-items:center;gap:6px}
.filter-bar span{font-size:11px;color:var(--vscode-descriptionForeground);margin-right:4px}
.fb{font-size:11px;font-weight:600;padding:3px 10px;border:1px solid var(--vscode-panel-border);border-radius:12px;
  background:transparent;color:var(--vscode-descriptionForeground);cursor:pointer}
.fb.active{color:#fff}
.legend{background:var(--vscode-sideBar-background);padding:5px 20px 7px;display:flex;flex-wrap:wrap;gap:6px;
  border-top:1px solid var(--vscode-panel-border);align-items:center}
.leg{display:flex;align-items:center;gap:4px;font-size:11px;color:var(--vscode-descriptionForeground);background:transparent;
  border:1px solid var(--vscode-panel-border);border-radius:12px;padding:2px 8px;cursor:pointer}
.leg.active{background:var(--lc,var(--vscode-button-background));border-color:var(--lc,var(--vscode-button-background));color:#fff}
.leg:hover{border-color:var(--vscode-focusBorder);color:var(--vscode-editor-foreground)}
.leg-dot{width:8px;height:8px;border-radius:50%;display:inline-block;flex-shrink:0}
.warn-banner{display:flex;align-items:flex-start;gap:8px;margin:10px 14px 0;padding:8px 12px;border-radius:6px;
  font-size:12px;line-height:1.5;
  background:var(--vscode-inputValidation-warningBackground,var(--vscode-editorWidget-background));
  border:1px solid var(--vscode-inputValidation-warningBorder,var(--vscode-editorWarning-foreground,#cca700));
  color:var(--vscode-inputValidation-warningForeground,var(--vscode-editor-foreground))}
.warn-icon{flex-shrink:0;font-size:14px;line-height:1.4;color:var(--vscode-editorWarning-foreground,#cca700)}
.warn-text{min-width:0}
.warn-text code{font-family:monospace;font-size:11px;padding:0 4px;border-radius:3px;
  background:var(--vscode-textCodeBlock-background,rgba(127,127,127,.2))}
.board{display:flex;gap:12px;padding:14px;overflow-x:auto;align-items:flex-start;min-height:calc(100vh - 120px)}
.column{flex:0 0 310px;border-radius:8px;padding:10px;max-height:calc(100vh - 148px);overflow-y:auto}
.column.hidden{display:none}
.col-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;padding-bottom:8px;position:relative}
.col-title{font-size:13px;font-weight:700;text-transform:uppercase;letter-spacing:.06em}
.col-count{font-size:11px;font-weight:700;color:#fff;border-radius:10px;padding:1px 7px}
.pc-counts{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px}
.pc-count{font-size:10px;font-weight:700;color:#fff;border-radius:3px;padding:2px 6px}
.progress-picker{position:relative}
.progress-picker summary.progress-link{font-size:11px;font-weight:600;color:#fff;background:#553c9a;
  border-radius:3px;padding:2px 8px;cursor:pointer;list-style:none;user-select:none;white-space:nowrap}
.progress-picker summary.progress-link::-webkit-details-marker{display:none}
.progress-picker summary.progress-link:hover{background:#44337a}
.picker-menu{position:absolute;right:0;top:calc(100% + 4px);background:var(--vscode-editorWidget-background);
  border:1px solid var(--vscode-panel-border);border-radius:6px;box-shadow:0 4px 12px var(--vscode-widget-shadow,rgba(0,0,0,.15));
  z-index:100;min-width:110px;overflow:hidden}
.pm-item{display:block;padding:7px 14px;font-size:12px;color:var(--vscode-editor-foreground);text-decoration:none;white-space:nowrap;cursor:pointer}
.pm-item:hover{background:var(--vscode-list-hoverBackground);color:var(--vscode-list-hoverForeground)}
.card{background:var(--vscode-editorWidget-background);border-radius:6px;margin-bottom:8px;
  box-shadow:0 1px 3px var(--vscode-widget-shadow,rgba(0,0,0,.12));overflow:hidden}
.card.hidden{display:none}
.card summary{padding:10px 12px;cursor:pointer;list-style:none;user-select:none}
.card summary::-webkit-details-marker{display:none}
.card[open] summary{background:var(--vscode-list-hoverBackground);border-bottom:1px solid var(--vscode-panel-border)}
.card summary:hover{background:var(--vscode-list-hoverBackground)}
.card-tags{display:flex;gap:5px;flex-wrap:wrap;margin-bottom:6px}
.badge{font-size:10px;font-weight:700;color:#fff;padding:2px 6px;border-radius:3px;text-transform:uppercase;letter-spacing:.04em}
.card-title{font-size:13px;color:var(--vscode-editor-foreground);line-height:1.4;margin-bottom:4px}
.expand-hint{font-size:10px;color:var(--vscode-descriptionForeground)}
.card-body{padding:8px 12px 10px;background:var(--vscode-sideBar-background)}
ul.sessions{list-style:none;padding:0}
ul.sessions li{padding:4px 0;border-bottom:1px solid var(--vscode-panel-border);font-size:11px;line-height:1.4}
ul.sessions li:last-child{border-bottom:none}
ul.sessions a{color:var(--vscode-textLink-foreground);text-decoration:none;display:flex;flex-wrap:wrap;gap:4px;cursor:pointer}
ul.sessions a:hover{text-decoration:underline}
li.no-uuid{display:flex;flex-wrap:wrap;gap:4px;color:var(--vscode-descriptionForeground)}
.s-date{color:var(--vscode-descriptionForeground);flex-shrink:0}
.s-id{color:var(--vscode-descriptionForeground);flex-shrink:0;font-family:monospace}
.s-summary{color:inherit}
.sgroup>summary{display:flex;flex-wrap:wrap;gap:4px;align-items:center;cursor:pointer;list-style:none}
.sgroup>summary::-webkit-details-marker{display:none}
.more-badge{font-size:10px;color:var(--vscode-descriptionForeground);border:1px solid var(--vscode-panel-border);
  border-radius:3px;padding:0 4px;flex-shrink:0}
ul.sessions.sub{margin-top:4px;padding-left:10px;border-left:1px solid var(--vscode-panel-border)}
.task-dates{display:flex;gap:10px;margin-bottom:6px}
.t-date{font-size:10px;color:var(--vscode-descriptionForeground)}
.no-sessions{font-size:11px;color:var(--vscode-descriptionForeground);font-style:italic}
.empty-col{font-size:12px;color:var(--vscode-descriptionForeground);text-align:center;padding:24px 0;font-style:italic}
.start-btns{display:flex;gap:6px;margin-top:6px}
.start-btn{font-size:11px;font-weight:600;padding:3px 10px;border-radius:4px;border:1px solid var(--vscode-panel-border);
  cursor:pointer;letter-spacing:.02em}
.start-pi{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border-color:var(--vscode-button-background)}
.start-pi:hover{background:var(--vscode-button-hoverBackground)}
.start-cc{background:transparent;color:var(--vscode-descriptionForeground);border-color:var(--vscode-panel-border)}
.start-cc:hover{color:var(--vscode-editor-foreground);border-color:var(--vscode-focusBorder)}
.unassigned-section{margin-top:10px;border-top:1px solid var(--vscode-panel-border);padding-top:8px}
.unassigned-header{font-size:11px;font-weight:700;color:var(--vscode-descriptionForeground);
  text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px;display:flex;align-items:center;gap:6px}
.ua-count{font-size:10px;font-weight:700;color:#fff;background:#718096;border-radius:10px;padding:1px 7px}
.ua-list{list-style:none;padding:0}
.ua-item{padding:4px 8px;border-bottom:1px solid var(--vscode-panel-border);font-size:11px;line-height:1.4}
.ua-item:last-child{border-bottom:none}
.ua-item.hidden{display:none}
.ua-item a,.unassigned-section a{color:var(--vscode-textLink-foreground)}
.ua-item a:hover,.unassigned-section a:hover{color:var(--vscode-textLink-activeForeground)}
.src-badge{font-size:9px;font-weight:700;color:#fff;padding:1px 4px;border-radius:3px;
  text-transform:uppercase;letter-spacing:.03em;margin-right:4px;flex-shrink:0;display:inline-block;vertical-align:middle}
.src-pi{background:#6b46c1}
.src-cc{background:#2b6cb0}
.src-unk{background:#718096}
.view-md-btn{font-size:11px;font-weight:600;padding:3px 10px;border-radius:4px;border:1px solid var(--vscode-panel-border);
  cursor:pointer;letter-spacing:.02em;background:transparent;color:var(--vscode-descriptionForeground)}
.view-md-btn:hover{color:var(--vscode-editor-foreground);border-color:var(--vscode-focusBorder)}
.md-modal{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center}
.md-modal.hidden{display:none}
.md-modal-backdrop{position:absolute;inset:0;background:rgba(0,0,0,0.6)}
.md-modal-container{position:relative;width:80vw;max-width:900px;max-height:85vh;background:var(--vscode-editor-background);border:1px solid var(--vscode-panel-border);border-radius:8px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 8px 32px rgba(0,0,0,0.4)}
.md-modal-header{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--vscode-panel-border);background:var(--vscode-titleBar-activeBackground);flex-shrink:0}
.md-title{flex:1;font-size:13px;font-weight:600;color:var(--vscode-titleBar-activeForeground);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.md-btn{background:transparent;border:1px solid var(--vscode-panel-border);color:var(--vscode-descriptionForeground);border-radius:4px;padding:2px 8px;cursor:pointer;font-size:13px}
.md-btn:hover{color:var(--vscode-editor-foreground);border-color:var(--vscode-focusBorder)}
.md-close{font-size:16px;font-weight:700}
.md-back.hidden{display:none}
.md-body{overflow-y:auto;padding:16px 24px;flex:1;font-size:14px;line-height:1.6}
.md-body h1{font-size:1.6em;margin:0.8em 0 0.4em;border-bottom:1px solid var(--vscode-panel-border);padding-bottom:0.3em}
.md-body h2{font-size:1.3em;margin:0.7em 0 0.3em}
.md-body h3{font-size:1.1em;margin:0.6em 0 0.2em}
.md-body p{margin:0.5em 0}
.md-body ul,.md-body ol{margin:0.5em 0;padding-left:1.5em}
.md-body li{margin:0.2em 0}
.md-body a{color:var(--vscode-textLink-foreground);cursor:pointer}
.md-body a:hover{color:var(--vscode-textLink-activeForeground);text-decoration:underline}
.md-body code{font-family:var(--vscode-editor-font-family,monospace);background:var(--vscode-textCodeBlock-background);padding:1px 4px;border-radius:3px;font-size:0.9em}
.md-body pre{background:var(--vscode-textCodeBlock-background);padding:12px;border-radius:6px;overflow-x:auto;margin:0.5em 0}
.md-body pre code{background:none;padding:0}
.md-body blockquote{border-left:3px solid var(--vscode-panel-border);margin:0.5em 0;padding:0.3em 1em;color:var(--vscode-descriptionForeground)}
.md-body table{border-collapse:collapse;margin:0.5em 0;width:100%}
.md-body th,.md-body td{border:1px solid var(--vscode-panel-border);padding:6px 10px;text-align:left;font-size:13px}
.md-body th{background:var(--vscode-sideBar-background);font-weight:600}
.md-body img{max-width:100%;border-radius:4px}
.md-body hr{border:none;border-top:1px solid var(--vscode-panel-border);margin:1em 0}
.hljs{background:var(--vscode-textCodeBlock-background);color:var(--vscode-editor-foreground)}
.hljs-keyword,.hljs-selector-tag,.hljs-built_in{color:#569cd6}
.hljs-string,.hljs-attr{color:#ce9178}
.hljs-comment,.hljs-quote{color:#6a9955;font-style:italic}
.hljs-number,.hljs-literal{color:#b5cea8}
.hljs-type,.hljs-class .hljs-title{color:#4ec9b0}
.hljs-function .hljs-title,.hljs-title.function_{color:#dcdcaa}
.hljs-variable,.hljs-template-variable{color:#9cdcfe}
.hljs-meta{color:#c586c0}
.hljs-punctuation{color:#d4d4d4}
`;

// ── JS (from generate_kanban.py, adapted for Webview postMessage) ────────────

const JS = `\
var vscode = acquireVsCodeApi();
var curView='status', curFilter='all', curProj='all';

// D2: allow data: raster images but strip data:image/svg (script-inert via <img> but excluded as defense-in-depth)
if (typeof DOMPurify !== 'undefined') {
  DOMPurify.addHook('uponSanitizeAttribute', function(node, data) {
    if ((data.attrName === 'src' || data.attrName === 'xlink:href') &&
        /^data:image\\/svg/i.test(data.attrValue || '')) {
      data.keepAttr = false;
    }
  });
}

function postRefresh() { vscode.postMessage({ kind: 'refresh' }); }
function postProgress(project, sub) { vscode.postMessage({ kind: 'runProgress', project: project, sub: sub }); }

document.addEventListener('click', function(e) {
  var actionEl = e.target.closest('[data-action]');
  if (actionEl) {
    var act = actionEl.dataset.action;
    if (act === 'view') { setView(actionEl.dataset.view); return; }
    if (act === 'filter') { setFilter(actionEl.dataset.filter); return; }
    if (act === 'projFilter') { setProjFilter(actionEl.dataset.proj); return; }
    if (act === 'refresh') { postRefresh(); return; }
    if (act === 'progress') {
      e.preventDefault();
      var dd = actionEl.closest('details');
      if (dd) dd.removeAttribute('open');
      postProgress(actionEl.dataset.project, actionEl.dataset.sub);
      return;
    }
  }
  var link = e.target.closest('.session-link');
  if (link) {
    e.preventDefault();
    vscode.postMessage({ kind: 'openSession', uuid: link.dataset.uuid, source: link.dataset.source });
    return;
  }
  var btn = e.target.closest('.start-btn');
  if (btn) {
    vscode.postMessage({ kind: 'startTask', project: btn.dataset.project, filePath: btn.dataset.filepath, target: btn.dataset.target });
  }
});

function setView(v) {
  curView = v;
  document.getElementById('board-status').style.display = v === 'status' ? 'flex' : 'none';
  document.getElementById('board-project').style.display = v === 'project' ? 'flex' : 'none';
  document.getElementById('btn-status').className = v === 'status' ? 'active' : '';
  document.getElementById('btn-project').className = v === 'project' ? 'active' : '';
  var st = vscode.getState() || {};
  st.view = v;
  vscode.setState(st);
  applyFilter();
}

function setFilter(f) {
  curFilter = f;
  ['all','0_todo','1_in_progress','2_done'].forEach(function(s) {
    var b = document.getElementById('fb-' + s);
    if (!b) return;
    b.className = 'fb' + (s === f ? ' active' : '');
    b.style.background = s !== 'all' && s === f ? 'var(--fc)' : '';
    b.style.borderColor = s !== 'all' && s === f ? 'var(--fc)' : '';
    b.style.color = s !== 'all' && s === f ? '#fff' : '';
  });
  applyFilter();
}

function setProjFilter(p) {
  curProj = p;
  var all = document.getElementById('leg-all');
  if (all) all.className = 'leg' + (p === 'all' ? ' active' : '');
  document.querySelectorAll('.leg[id^="leg-"]').forEach(function(b) {
    if (b.id === 'leg-all') return;
    var name = b.id.slice(4);
    b.className = 'leg' + (name === p ? ' active' : '');
    b.style.background = name === p ? 'var(--lc)' : '';
    b.style.borderColor = name === p ? 'var(--lc)' : '';
    b.style.color = name === p ? '#fff' : '';
  });
  applyFilter();
}

function applyFilter() {
  if (curView === 'status') {
    document.querySelectorAll('#board-status .column').forEach(function(col) {
      var st = col.dataset.status;
      if (st === 'unassigned') {
        col.classList.toggle('hidden', curFilter !== 'all');
        col.querySelectorAll('.ua-item').forEach(function(item) {
          item.classList.toggle('hidden', curProj !== 'all' && item.dataset.project !== curProj);
        });
      } else {
        var statusOk = curFilter === 'all' || st === curFilter;
        col.classList.toggle('hidden', !statusOk);
        if (statusOk) {
          col.querySelectorAll('.card').forEach(function(card) {
            card.classList.toggle('hidden', curProj !== 'all' && card.dataset.project !== curProj);
          });
        }
      }
    });
  } else {
    document.querySelectorAll('#board-project .column').forEach(function(col) {
      var colProj = col.querySelector('.col-title') ? col.querySelector('.col-title').textContent.trim() : '';
      var projOk = curProj === 'all' || colProj === curProj;
      col.classList.toggle('hidden', !projOk);
      if (projOk) {
        col.querySelectorAll('.card').forEach(function(card) {
          card.classList.toggle('hidden', curFilter !== 'all' && card.dataset.status !== curFilter);
        });
      }
    });
  }
  updateCounts();
}

function updateCounts() {
  var total = 0;
  var board = curView === 'status' ? document.getElementById('board-status') : document.getElementById('board-project');
  board.querySelectorAll('.column:not(.hidden)').forEach(function(col) {
    var visible;
    if (col.dataset.status === 'unassigned') {
      visible = col.querySelectorAll('.ua-item:not(.hidden)').length;
    } else {
      visible = col.querySelectorAll('.card:not(.hidden)').length;
      total += visible;
    }
    var badge = col.querySelector('.col-count');
    if (badge) badge.textContent = String(visible);
  });
  var meta = document.getElementById('kanban-meta');
  if (meta) {
    var totalAll = parseInt(meta.dataset.total, 10) || 0;
    var suffix = meta.textContent.split('\\u00b7')[1] || '';
    if (curFilter === 'all' && curProj === 'all') {
      meta.textContent = totalAll + ' tasks \\u00b7' + suffix;
    } else {
      meta.textContent = total + ' / ' + totalAll + ' tasks \\u00b7' + suffix;
    }
  }
}

(function() {
  var st = vscode.getState() || {};
  var v = st.view || 'status';
  setView(v);
})();

// ── MD Modal ────────────────────────────────────────────────────
var mdStack = [];
var mdCurrentFile = null;
// Deferred history entry: set on click, pushed only once the host answers.
var mdPendingFrom = null;

function openMdModal(filePath) {
  vscode.postMessage({ kind: 'viewMd', filePath: filePath });
}

function closeMdModal() {
  document.getElementById('md-modal').classList.add('hidden');
  mdStack = [];
  mdCurrentFile = null;
  mdPendingFrom = null;
}

window.addEventListener('message', function(e) {
  var msg = e.data;
  if (msg.kind === 'mdContent') {
    var modal = document.getElementById('md-modal');
    modal.classList.remove('hidden');
    document.getElementById('md-title').textContent = msg.title;
    var mb = document.getElementById('md-body');
    if (typeof DOMPurify === 'undefined') {
      // fail-closed: never render unsanitized HTML if the sanitizer failed to load
      mb.textContent = 'Error: content sanitizer (DOMPurify) failed to load; cannot render.';
      console.error('DOMPurify not loaded; refusing to render unsanitized markdown HTML');
    } else {
      mb.innerHTML = DOMPurify.sanitize(msg.html);
    }
    mb.scrollTop = 0;
    mdCurrentFile = msg.filePath;
    if (mdPendingFrom != null) { mdStack.push({ filePath: mdPendingFrom }); mdPendingFrom = null; }
    document.getElementById('md-back').classList.toggle('hidden', mdStack.length === 0);
    if (typeof hljs !== 'undefined') {
      document.querySelectorAll('#md-body pre code').forEach(function(el) { hljs.highlightElement(el); });
    }
  } else if (msg.kind === 'mdError') {
    // Surface host-side read/access failures instead of failing silently.
    var emodal = document.getElementById('md-modal');
    emodal.classList.remove('hidden');
    var emb = document.getElementById('md-body');
    emb.textContent = 'Error: ' + (msg.message || 'could not open the linked file');
    emb.scrollTop = 0;
    // F-R1: push, do not discard. The error text overwrites md-body, so back is the
    // only remaining way to the previous document.
    if (mdPendingFrom != null) { mdStack.push({ filePath: mdPendingFrom }); mdPendingFrom = null; }
    else if (mdCurrentFile != null) { mdStack.push({ filePath: mdCurrentFile }); }
    document.getElementById('md-back').classList.toggle('hidden', mdStack.length === 0);
  }
});

document.addEventListener('click', function(e) {
  var mdBtn = e.target.closest('.view-md-btn');
  if (mdBtn) {
    openMdModal(mdBtn.dataset.filepath);
    return;
  }
  if (e.target.classList.contains('md-modal-backdrop')) {
    closeMdModal();
    return;
  }
  if (e.target.closest('#md-close')) {
    closeMdModal();
    return;
  }
  if (e.target.closest('#md-back')) {
    if (mdStack.length > 0) {
      var prev = mdStack.pop();
      mdCurrentFile = null;
      openMdModal(prev.filePath);
    }
    return;
  }
  if (e.target.closest('#md-edit')) {
    if (mdCurrentFile) {
      vscode.postMessage({ kind: 'openInEditor', filePath: mdCurrentFile });
    }
    return;
  }
  // D1: auto-path-links carry their absolute target in data-path (href is "#" to
  // survive DOMPurify URI validation). Must precede the generic a[href] branch,
  // else the href="#" early-return below would swallow it.
  var pathLink = e.target.closest('#md-body a[data-path]');
  if (pathLink) {
    e.preventDefault();
    var dataPath = pathLink.getAttribute('data-path');
    if (dataPath) {
      // Defer the push until the host answers. Non-md targets go to openInEditor and
      // never answer, so they must not leave a ghost entry behind.
      if (dataPath.endsWith('.md')) mdPendingFrom = mdCurrentFile;
      vscode.postMessage({ kind: 'navigateLink', href: dataPath, base: mdCurrentFile });
    }
    return;
  }
  var link = e.target.closest('#md-body a[href]');
  if (link) {
    e.preventDefault();
    var href = link.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('http')) return;
    if (href.endsWith('.md')) mdPendingFrom = mdCurrentFile;
    vscode.postMessage({ kind: 'navigateLink', href: href, base: mdCurrentFile });
    return;
  }
});

document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape' && !document.getElementById('md-modal').classList.contains('hidden')) {
    closeMdModal();
  }
});
`;
