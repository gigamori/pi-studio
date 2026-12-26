/**
 * Session Dashboard — WebviewPanel entry point.
 *
 * Renders a session list with inline tree expansion,
 * search/sort/scope controls, and resume/rename/export/delete actions.
 */

import type {
  SessionDashboardEntry,
  SessionDashboardViewMsg,
  SessionDashboardHostMsg,
  TreeNodeDTO,
} from "../webview/protocol.ts";
import { SESSION_STATUS_DOT, type SessionStatus } from "../webview/session-status.ts";
import { renderSessionTree } from "./tree-renderer.ts";

declare function acquireVsCodeApi(): {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(s: unknown): void;
};

const vscode = acquireVsCodeApi();

function post(msg: SessionDashboardHostMsg): void {
  vscode.postMessage(msg);
}

// ── State ──────────────────────────────────────────────────────────────────

let sessions: SessionDashboardEntry[] = [];
let scope: "workspace" | "all" = "workspace";
let currentCwd = "";
let sortKey: "modified" | "created" | "name" | "messages" = "modified";
let sortDir: "desc" | "asc" = "desc";
let searchQuery = "";
const expandedPaths = new Set<string>();
const treeCache = new Map<string, { nodes: TreeNodeDTO[]; leafId: string | null }>();
const foldedIds = new Set<string>();
const selectedPaths = new Set<string>();
/** Detaches the listeners of the open inline input (label or rename); undefined when none is open. */
let detachOpenInput: (() => void) | undefined;

function isImeKey(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229 || e.key === "Process";
}

// ── Helpers ────────────────────────────────────────────────────────────────

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

function compareSessionsBy(a: SessionDashboardEntry, b: SessionDashboardEntry): number {
  let cmp = 0;
  switch (sortKey) {
    case "modified":
      cmp = new Date(b.modified).getTime() - new Date(a.modified).getTime();
      break;
    case "created":
      cmp = new Date(b.created).getTime() - new Date(a.created).getTime();
      break;
    case "name":
      cmp = (a.name ?? a.firstMessage).localeCompare(b.name ?? b.firstMessage);
      break;
    case "messages":
      cmp = b.messageCount - a.messageCount;
      break;
  }
  return sortDir === "asc" ? -cmp : cmp;
}

function filterSessions(list: SessionDashboardEntry[]): SessionDashboardEntry[] {
  if (!searchQuery) return list;
  const q = searchQuery.toLowerCase();
  return list.filter(
    (s) =>
      (s.name ?? "").toLowerCase().includes(q) ||
      s.firstMessage.toLowerCase().includes(q) ||
      s.id.toLowerCase().includes(q),
  );
}

// ── Render ──────────────────────────────────────────────────────────────────

function render(): void {
  // Detach an open inline input first: removing a focused input fires a synchronous blur, which
  // would otherwise commit the half-typed value.
  detachOpenInput?.();
  const root = document.getElementById("dashboard")!;
  // Preserve scroll position across re-renders
  const list = root.querySelector(".db-list");
  const savedScroll = list?.scrollTop ?? 0;
  // Preserve search-box focus + caret across the full innerHTML rebuild: the
  // search input's `input` handler calls render(), which recreates the element,
  // so without this every keystroke loses focus (one char at a time).
  const prevSearch = root.querySelector("#db-search-input") as HTMLInputElement | null;
  const searchWasFocused = prevSearch != null && document.activeElement === prevSearch;
  const caretStart = prevSearch?.selectionStart ?? null;
  const caretEnd = prevSearch?.selectionEnd ?? null;

  const filtered = filterSessions([...sessions].sort(compareSessionsBy));

  let html = "";

  // Header bar
  const allSelected = filtered.length > 0 && filtered.every((s) => selectedPaths.has(s.path));
  html += `<div class="db-header">`;
  html += `<input type="checkbox" class="db-select-all" id="db-select-all" title="Select all"${allSelected ? " checked" : ""}>`;
  html += `<input class="db-search" type="text" placeholder="Search sessions..." value="${esc(searchQuery)}" id="db-search-input">`;
  html += `<select class="db-select" id="db-scope-select"><option value="workspace"${scope === "workspace" ? " selected" : ""}>Workspace</option><option value="all"${scope === "all" ? " selected" : ""}>All</option></select>`;
  html += `<select class="db-select" id="db-sort-select"><option value="modified"${sortKey === "modified" ? " selected" : ""}>Modified</option><option value="created"${sortKey === "created" ? " selected" : ""}>Created</option><option value="name"${sortKey === "name" ? " selected" : ""}>Name</option><option value="messages"${sortKey === "messages" ? " selected" : ""}>Messages</option></select>`;
  html += `<button class="db-btn-icon" id="db-sort-dir" title="Toggle sort direction">${sortDir === "desc" ? "\u2193" : "\u2191"}</button>`;
  html += `<button class="db-btn-icon" id="db-refresh" title="Refresh">\u21BB</button>`;
  html += `</div>`;

  // Bulk selection action bar (only when something is selected)
  if (selectedPaths.size > 0) {
    html += `<div class="db-bulk-bar">`;
    html += `<span class="db-bulk-count">${selectedPaths.size} selected</span>`;
    html += `<button class="db-btn-action danger" id="db-bulk-delete">Delete selected</button>`;
    html += `<button class="db-btn-action" id="db-bulk-clear">Clear selection</button>`;
    html += `</div>`;
  }

  // Session list
  html += `<div class="db-list">`;

  if (filtered.length === 0) {
    html += `<div class="db-empty">No sessions found</div>`;
  } else if (scope === "all") {
    // Group by cwd
    const groups = new Map<string, SessionDashboardEntry[]>();
    for (const s of filtered) {
      const key = s.cwd || "(unknown)";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(s);
    }
    for (const [cwd, group] of groups) {
      html += `<div class="db-group-header">${esc(cwd)}</div>`;
      for (const s of group) {
        html += renderRow(s);
        if (expandedPaths.has(s.path)) html += renderExpanded(s);
      }
    }
  } else {
    for (const s of filtered) {
      html += renderRow(s);
      if (expandedPaths.has(s.path)) html += renderExpanded(s);
    }
  }

  html += `</div>`;

  root.innerHTML = html;
  bindEvents();

  // Restore scroll position
  const newList = root.querySelector(".db-list");
  if (newList) newList.scrollTop = savedScroll;

  // Restore search-box focus + caret (see capture above).
  if (searchWasFocused) {
    const newSearch = root.querySelector("#db-search-input") as HTMLInputElement | null;
    if (newSearch) {
      newSearch.focus();
      const end = newSearch.value.length;
      newSearch.setSelectionRange(caretStart ?? end, caretEnd ?? end);
    }
  }
}

/** The dot of a loaded session's state, put at the start of its row's name; "" for none. */
function statusDotHtml(status: SessionStatus | undefined): string {
  if (!status) return "";
  const mark = SESSION_STATUS_DOT[status];
  return `<span class="db-row-status" data-status="${status}" role="img" style="color:${esc(mark.color)};margin-right:4px" title="${esc(mark.label)}" aria-label="${esc(mark.label)}">●</span>`;
}

/**
 * Replace the dot of the rows of `sessionId` in place. Not render(): it rebuilds the header too,
 * which would recreate the search box while the user types in it.
 */
function updateStatusDots(sessionId: string, status: SessionStatus | undefined): void {
  for (const row of Array.from(document.querySelectorAll<HTMLElement>(".db-row"))) {
    if (row.dataset.sessionId !== sessionId) continue;
    const name = row.querySelector(".db-row-name");
    if (!name) continue;
    name.querySelector(".db-row-status")?.remove();
    if (status) name.insertAdjacentHTML("afterbegin", statusDotHtml(status));
  }
}

function renderRow(s: SessionDashboardEntry): string {
  const expanded = expandedPaths.has(s.path);
  const toggle = expanded ? "\u25BC" : "\u25B6";
  const displayName = s.name ?? s.firstMessage.slice(0, 60);
  const nameClass = s.name ? "db-row-name has-name" : "db-row-name";
  const firstMsg = s.name ? s.firstMessage.slice(0, 80) : "";

  const checked = selectedPaths.has(s.path);

  return `<div class="db-row" data-path="${esc(s.path)}" data-session-id="${esc(s.id)}">
    <input type="checkbox" class="db-row-select" data-select="${esc(s.path)}"${checked ? " checked" : ""}>
    <span class="db-row-toggle">${toggle}</span>
    <span class="${nameClass}" title="${esc(s.name ?? s.firstMessage)}">${statusDotHtml(s.status)}${esc(displayName)}</span>
    <span class="db-row-first-msg" title="${esc(s.firstMessage)}">${esc(firstMsg)}</span>
    <span class="db-row-msgs">${s.messageCount} msgs</span>
    <span class="db-row-cps">${s.checkpointCount} cp</span>
    <span class="db-row-modified" title="${s.modified}">${formatRelativeTime(s.modified)}</span>
    <span class="db-row-actions">
      ${scope === "workspace" || s.cwd === currentCwd ? `<button class="db-btn-resume" data-resume="${esc(s.path)}">Resume</button>` : ""}
      <button class="db-btn-action" data-rename="${esc(s.path)}">Rename</button>
      <button class="db-btn-action" data-export="${esc(s.path)}">Export</button>
    </span>
  </div>`;
}

function renderExpanded(s: SessionDashboardEntry): string {
  const cached = treeCache.get(s.path);
  const treeHtml = cached
    ? renderSessionTree(cached.nodes, cached.leafId, foldedIds)
    : `<div class="tree-empty">Loading tree...</div>`;

  return `<div class="db-expanded" data-session-path="${esc(s.path)}">
    ${treeHtml}
  </div>`;
}

// ── Event binding ──────────────────────────────────────────────────────────

function bindEvents(): void {
  // Search input
  const searchInput = document.getElementById("db-search-input") as HTMLInputElement | null;
  searchInput?.addEventListener("input", () => {
    searchQuery = searchInput.value;
    render();
  });

  // Scope select
  const scopeSelect = document.getElementById("db-scope-select") as HTMLSelectElement | null;
  scopeSelect?.addEventListener("change", () => {
    scope = scopeSelect.value as "workspace" | "all";
    expandedPaths.clear();
    treeCache.clear();
    selectedPaths.clear();
    post({ action: "set_scope", scope });
  });

  // Sort select
  const sortSelect = document.getElementById("db-sort-select") as HTMLSelectElement | null;
  sortSelect?.addEventListener("change", () => {
    sortKey = sortSelect.value as typeof sortKey;
    render();
  });

  // Sort direction
  document.getElementById("db-sort-dir")?.addEventListener("click", () => {
    sortDir = sortDir === "desc" ? "asc" : "desc";
    render();
  });

  // Refresh
  document.getElementById("db-refresh")?.addEventListener("click", () => {
    expandedPaths.clear();
    treeCache.clear();
    selectedPaths.clear();
    post({ action: "refresh" });
  });

  // Select-all checkbox (applies to the currently filtered/sorted list)
  const selectAll = document.getElementById("db-select-all") as HTMLInputElement | null;
  selectAll?.addEventListener("change", () => {
    const filtered = filterSessions([...sessions].sort(compareSessionsBy));
    if (selectAll.checked) {
      for (const s of filtered) selectedPaths.add(s.path);
    } else {
      for (const s of filtered) selectedPaths.delete(s.path);
    }
    render();
  });

  // Bulk delete button
  document.getElementById("db-bulk-delete")?.addEventListener("click", () => {
    post({ action: "delete", sessionPaths: [...selectedPaths] });
  });

  // Bulk clear-selection button
  document.getElementById("db-bulk-clear")?.addEventListener("click", () => {
    selectedPaths.clear();
    render();
  });

  // Row checkboxes
  document.querySelectorAll("[data-select]").forEach((el) => {
    el.addEventListener("change", (e) => {
      e.stopPropagation();
      const path = (el as HTMLElement).dataset.select!;
      if ((el as HTMLInputElement).checked) selectedPaths.add(path);
      else selectedPaths.delete(path);
      render();
    });
    el.addEventListener("click", (e) => e.stopPropagation());
  });

  // Row click (toggle expand)
  document.querySelectorAll(".db-row").forEach((row) => {
    const path = (row as HTMLElement).dataset.path;
    if (!path) return;

    row.addEventListener("click", (e) => {
      // Ignore if clicking Resume button or the row checkbox
      if ((e.target as HTMLElement).closest("[data-resume]")) return;
      if ((e.target as HTMLElement).closest("[data-select]")) return;
      toggleExpand(path);
    });
  });

  // Resume buttons
  document.querySelectorAll("[data-resume]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const path = (btn as HTMLElement).dataset.resume!;
      post({ action: "resume", sessionPath: path });
    });
  });

  // Rename buttons
  document.querySelectorAll("[data-rename]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const path = (btn as HTMLElement).dataset.rename!;
      startRename(path, btn as HTMLElement);
    });
  });

  // Export buttons
  document.querySelectorAll("[data-export]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const path = (btn as HTMLElement).dataset.export!;
      post({ action: "export", sessionPath: path });
    });
  });

  // Fold toggle buttons (inside tree)
  document.querySelectorAll("[data-fold]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const nodeId = (el as HTMLElement).dataset.fold!;
      if (foldedIds.has(nodeId)) foldedIds.delete(nodeId);
      else foldedIds.add(nodeId);
      render();
    });
  });

  // Fork buttons (inside tree, on user messages)
  document.querySelectorAll("[data-fork-entry]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const entryId = (el as HTMLElement).dataset.forkEntry!;
      const expanded = (el as HTMLElement).closest("[data-session-path]") as HTMLElement | null;
      const sessionPath = expanded?.dataset.sessionPath;
      if (sessionPath) {
        post({ action: "fork", sessionPath, entryId });
      }
    });
  });

  // Diff buttons (checkpoint markers inside tree)
  document.querySelectorAll("[data-diff]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const cpIds = (el as HTMLElement).dataset.diff!.split(",");
      const expanded = (el as HTMLElement).closest("[data-session-path]") as HTMLElement | null;
      const sessionPath = expanded?.dataset.sessionPath;
      if (sessionPath && cpIds.length > 0) {
        post({ action: "diff", sessionPath, checkpointIds: cpIds });
      }
    });
  });

  // Label edit buttons (inside tree, on actionable nodes)
  document.querySelectorAll("[data-label-entry]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const entryId = (el as HTMLElement).dataset.labelEntry!;
      const expanded = (el as HTMLElement).closest("[data-session-path]") as HTMLElement | null;
      const sessionPath = expanded?.dataset.sessionPath;
      if (!sessionPath) return;

      // Find the tree-row and replace text span with inline input
      const row = (el as HTMLElement).closest(".tree-row");
      if (!row) return;
      const textSpan = row.querySelector(".tree-text") as HTMLElement | null;
      if (!textSpan) return;

      // Get current label from the label span if present
      const labelSpan = row.querySelector(".tree-label") as HTMLElement | null;
      const currentLabel = labelSpan?.textContent?.replace(/^\[|\]$/g, "").trim() ?? "";

      const input = document.createElement("input");
      input.type = "text";
      input.className = "db-rename-input";
      input.value = currentLabel;
      input.placeholder = "Label (empty to remove)";
      input.style.cssText = "width:140px;font-size:11px;";
      textSpan.replaceWith(input);

      let detached = false;
      const detach = () => {
        if (detached) return;
        detached = true;
        input.removeEventListener("keydown", onKeydown);
        input.removeEventListener("blur", onBlur);
        if (detachOpenInput === detach) detachOpenInput = undefined;
      };
      const commit = () => {
        detach();
        const newLabel = input.value.trim();
        post({
          action: "label",
          sessionPath,
          entryId,
          label: newLabel || undefined,
        });
        // Re-expand to refresh tree
        treeCache.delete(sessionPath);
        post({ action: "expand", sessionPath });
      };
      // A blur commit always sends, so it does not render() here: the session_tree reply's render()
      // removes the input. Rendering inside the blur would rebuild the element the user just
      // pressed (a button or the search box) between its mousedown and mouseup. Until the reply
      // arrives (or the next render, if the host never replies) the input stays, read-only.
      const onBlur = () => {
        commit();
        input.readOnly = true;
      };
      const onKeydown = (ke: KeyboardEvent) => {
        if (isImeKey(ke)) return;
        if (ke.key === "Enter") {
          commit();
          render();
        }
        if (ke.key === "Escape") {
          detach();
          render();
        }
      };
      input.addEventListener("keydown", onKeydown);
      input.addEventListener("blur", onBlur);
      detachOpenInput = detach;
      input.focus();
      input.select();
    });
  });

  // Summarize buttons (inside tree, on message nodes)
  document.querySelectorAll("[data-summarize]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const leafId = (el as HTMLElement).dataset.summarize!;
      const expanded = (el as HTMLElement).closest("[data-session-path]") as HTMLElement | null;
      const sessionPath = expanded?.dataset.sessionPath;
      if (sessionPath) {
        (el as HTMLElement).textContent = "...";
        (el as HTMLElement).style.opacity = "1";
        post({ action: "summarize", sessionPath, leafId });
      }
    });
  });
}

function toggleExpand(path: string): void {
  if (expandedPaths.has(path)) {
    expandedPaths.delete(path);
    render();
  } else {
    expandedPaths.add(path);
    render();
    // Request tree data if not cached
    if (!treeCache.has(path)) {
      post({ action: "expand", sessionPath: path });
    }
  }
}

function startRename(path: string, btn: HTMLElement): void {
  const session = sessions.find((s) => s.path === path);
  if (!session) return;

  const currentName = session.name ?? "";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "db-rename-input";
  input.value = currentName;
  input.placeholder = "Session name";
  input.addEventListener("click", (ev) => ev.stopPropagation());

  const parent = btn.parentElement!;
  parent.replaceChild(input, btn);

  let detached = false;
  const detach = () => {
    if (detached) return;
    detached = true;
    input.removeEventListener("keydown", onKeydown);
    input.removeEventListener("blur", onBlur);
    if (detachOpenInput === detach) detachOpenInput = undefined;
  };
  // Returns whether a rename was sent.
  const commit = (): boolean => {
    detach();
    const newName = input.value.trim();
    if (!newName || newName === currentName) return false;
    post({ action: "rename", sessionPath: path, newName });
    return true;
  };
  // The old name stays until session_renamed arrives; a failed rename sends no notice. A blur
  // commit that sends does not render() here, so the input stays (read-only) until that reply's
  // render() removes it: rendering inside the blur would rebuild the element the user just
  // pressed (a button or the search box) between its mousedown and mouseup. A blur commit that
  // sends nothing renders at once, as there is no reply to wait for.
  const onBlur = () => {
    if (commit()) input.readOnly = true;
    else render();
  };
  const onKeydown = (e: KeyboardEvent) => {
    if (isImeKey(e)) return;
    if (e.key === "Enter") {
      commit();
      render();
    }
    if (e.key === "Escape") {
      detach();
      render();
    }
  };
  input.addEventListener("keydown", onKeydown);
  input.addEventListener("blur", onBlur);
  detachOpenInput = detach;
  input.focus();
  input.select();
}

// ── Message handling ───────────────────────────────────────────────────────

window.addEventListener("message", (event) => {
  const msg = event.data as SessionDashboardViewMsg;
  switch (msg.kind) {
    case "sessions_data":
      sessions = msg.sessions;
      scope = msg.scope;
      currentCwd = msg.currentCwd;
      render();
      break;

    case "sessions_error": {
      // D-l-2: replace only the list region so the header (search / scope /
      // sort / refresh controls) survives an error, instead of wiping the
      // whole #dashboard (which used to also discard the Refresh button).
      // `.db-list` is built by the same render() call that builds the header
      // (see render() above), and render() always runs once synchronously at
      // module load (bottom of this file) before any postMessage from the
      // host can be delivered (message events are dispatched asynchronously
      // relative to the currently-running script), so `.db-list` is present
      // by the time this case can fire even on a first-error-before-data
      // load. Fall back to a full #dashboard replace only in the defensive
      // case where `.db-list` is somehow still absent.
      const errorHtml = `<div class="db-error">${esc(msg.message)}</div>`;
      const list = document.querySelector(".db-list");
      if (list) {
        list.innerHTML = errorHtml;
      } else {
        document.getElementById("dashboard")!.innerHTML = errorHtml;
      }
      break;
    }

    case "session_tree": {
      treeCache.set(msg.sessionPath, { nodes: msg.nodes, leafId: msg.leafId });
      if (expandedPaths.has(msg.sessionPath)) render();
      break;
    }

    case "session_deleted":
      sessions = sessions.filter((s) => s.path !== msg.sessionPath);
      expandedPaths.delete(msg.sessionPath);
      treeCache.delete(msg.sessionPath);
      selectedPaths.delete(msg.sessionPath);
      render();
      break;

    case "session_renamed": {
      // Normalize before matching: a tab / `/rename` notify carries the host-fs path
      // form, which may differ from the listed `s.path` by separator or case. Unify
      // separators and lower-case unconditionally — the webview has no
      // `process.platform` (so a win32-only guard like findOpenTabByPath's is not
      // available here), and session files are generated with lower-case
      // timestamp+uuid names, so distinct files never collide on case alone.
      const norm = (p: string): string => p.replace(/\\/g, "/").toLowerCase();
      const target = norm(msg.sessionPath);
      const s = sessions.find((s) => norm(s.path) === target);
      if (s) s.name = msg.newName;
      render();
      break;
    }

    case "session_status": {
      // Kept on the row's entry too, so the next render() draws the same dot.
      for (const s of sessions) {
        if (s.id !== msg.sessionId) continue;
        if (msg.status) s.status = msg.status;
        else delete s.status;
      }
      updateStatusDots(msg.sessionId, msg.status);
      break;
    }
  }
});

// ── Initial render ─────────────────────────────────────────────────────────

render();
