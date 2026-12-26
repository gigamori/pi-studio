/**
 * Session Dashboard tree renderer — OverlayTree-compatible.
 *
 * Uses the same stack-based DFS, indent rules (branch point / justBranched /
 * single-child-flat), gutter generation, and visual elements as the chat
 * panel's OverlayTree (webview-entry.ts).
 *
 * Read-only: no navigate, no label edit, no summary generation.
 * Adds: fork button on user rows, diff button on checkpoint markers.
 */

import type { TreeNodeDTO } from "../webview/protocol.ts";

// ── Shared constants ────────────────────────────────────────────────────────

const SETTINGS_TYPES = new Set([
  "label",
  "custom",
  "model_change",
  "thinking_level_change",
  "session_info",
]);

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function supDigit(n: number): string {
  const map: Record<string, string> = {
    "0": "\u2070",
    "1": "\u00B9",
    "2": "\u00B2",
    "3": "\u00B3",
    "4": "\u2074",
    "5": "\u2075",
    "6": "\u2076",
    "7": "\u2077",
    "8": "\u2078",
    "9": "\u2079",
  };
  return String(n)
    .split("")
    .map((d) => map[d] ?? d)
    .join("");
}

function typeInfo(node: TreeNodeDTO): { char: string; cls: string } {
  if (node.role === "user") return { char: "U", cls: "tree-type--user" };
  if (node.role === "assistant" || node.role === "bashExecution")
    return { char: "A", cls: "tree-type--assistant" };
  if (node.role === "toolResult") return { char: "T", cls: "tree-type--tool" };
  if (node.type === "compaction") return { char: "C", cls: "tree-type--compaction" };
  if (node.type === "branch_summary") return { char: "S", cls: "tree-type--summary" };
  return { char: ".", cls: "tree-type--other" };
}

// ── DFS types ───────────────────────────────────────────────────────────────

interface Gutter {
  pos: number;
  show: boolean;
}

interface FlatRow {
  node: TreeNodeDTO;
  prefix: string;
  isBranchPoint: boolean;
}

// ── Main render function ────────────────────────────────────────────────────

export function renderSessionTree(
  nodes: TreeNodeDTO[],
  leafId: string | null,
  foldedIds: Set<string>,
): string {
  // ── Phase 1: nodeMap + visibleChildren (OverlayTree-compatible) ──

  const nodeMap = new Map<string, TreeNodeDTO>();
  for (const n of nodes) nodeMap.set(n.id, n);

  const visibleNodes = nodes.filter((n) => !SETTINGS_TYPES.has(n.type));

  const findVisibleAncestor = (id: string): string | null => {
    let cur = nodeMap.get(id)?.parentId ?? null;
    while (cur !== null) {
      const n = nodeMap.get(cur);
      if (n && !SETTINGS_TYPES.has(n.type)) return cur;
      cur = n?.parentId ?? null;
    }
    return null;
  };

  const visibleChildren = new Map<string | null, TreeNodeDTO[]>();
  visibleChildren.set(null, []);
  for (const n of visibleNodes) {
    const ancestorId = findVisibleAncestor(n.id);
    const list = visibleChildren.get(ancestorId) ?? [];
    list.push(n);
    visibleChildren.set(ancestorId, list);
  }

  // ── Phase 2: Stack-based DFS (OverlayTree indent rules) ──

  const flat: FlatRow[] = [];
  const visibleRoots = visibleChildren.get(null) ?? [];
  const multipleRoots = visibleRoots.length > 1;

  interface StackItem {
    node: TreeNodeDTO;
    indent: number;
    justBranched: boolean;
    showConnector: boolean;
    isLast: boolean;
    gutters: Gutter[];
    isVirtualRootChild: boolean;
  }

  const stack: StackItem[] = [];
  for (let i = visibleRoots.length - 1; i >= 0; i--) {
    stack.push({
      node: visibleRoots[i]!,
      indent: multipleRoots ? 1 : 0,
      justBranched: multipleRoots,
      showConnector: multipleRoots,
      isLast: i === visibleRoots.length - 1,
      gutters: [],
      isVirtualRootChild: multipleRoots,
    });
  }

  while (stack.length > 0) {
    const { node, indent, justBranched, showConnector, isLast, gutters, isVirtualRootChild } =
      stack.pop()!;

    const children = visibleChildren.get(node.id) ?? [];
    const regularCount = children.filter((c) => c.type !== "branch_summary").length;
    const isBranchPoint = regularCount >= 2;

    // Build gutter/prefix string (OverlayTree-compatible)
    const displayIndent = multipleRoots ? Math.max(0, indent - 1) : indent;
    const connectorDisplayed = showConnector && !isVirtualRootChild;
    const connectorPosition = Math.max(0, displayIndent - 1);
    const totalChars = displayIndent * 3;

    let prefixStr = "";
    for (let ci = 0; ci < totalChars; ci++) {
      const level = Math.floor(ci / 3);
      const posInLevel = ci % 3;
      const gutter = gutters.find((g) => g.pos === level);
      if (gutter) {
        prefixStr += posInLevel === 0 ? (gutter.show ? "|" : " ") : " ";
      } else if (connectorDisplayed && level === connectorPosition) {
        if (posInLevel === 0) prefixStr += isLast ? "`" : "+";
        else if (posInLevel === 1) prefixStr += "-";
        else prefixStr += " ";
      } else {
        prefixStr += " ";
      }
    }

    flat.push({ node, prefix: prefixStr, isBranchPoint });

    // Skip children if folded
    if (foldedIds.has(node.id) && isBranchPoint) continue;

    // Child indent rules (same as OverlayTree / CLI)
    let childIndent: number;
    if (isBranchPoint) childIndent = indent + 1;
    else if (justBranched && indent > 0) childIndent = indent + 1;
    else childIndent = indent;

    const childGutters: Gutter[] = connectorDisplayed
      ? [...gutters, { pos: connectorPosition, show: !isLast }]
      : gutters;

    // Separate regular children and branch_summary
    const regularChildren: TreeNodeDTO[] = [];
    const summaryChildren: TreeNodeDTO[] = [];
    for (const c of children) {
      if (c.type === "branch_summary") summaryChildren.push(c);
      else regularChildren.push(c);
    }

    for (let i = regularChildren.length - 1; i >= 0; i--) {
      stack.push({
        node: regularChildren[i]!,
        indent: childIndent,
        justBranched: isBranchPoint,
        showConnector: isBranchPoint,
        isLast: i === regularChildren.length - 1,
        gutters: childGutters,
        isVirtualRootChild: false,
      });
    }
    for (let i = summaryChildren.length - 1; i >= 0; i--) {
      stack.push({
        node: summaryChildren[i]!,
        indent: childIndent,
        justBranched: false,
        showConnector: false,
        isLast: false,
        gutters: childGutters,
        isVirtualRootChild: false,
      });
    }
  }

  if (flat.length === 0) {
    return `<div class="tree-container"><div class="tree-empty">No messages</div></div>`;
  }

  // ── Phase 3: Render HTML rows ──

  const lines = flat.map(({ node, prefix, isBranchPoint }) => {
    const isLeaf = node.id === leafId;
    const isFolded = foldedIds.has(node.id) && isBranchPoint;
    const rowClass = isLeaf ? "tree-row tree-row--leaf" : "tree-row";

    // Gutter
    const gutterHtml = `<span class="tree-gutter">${esc(prefix)}</span>`;

    // Fold toggle
    let foldHtml: string;
    if (isBranchPoint) {
      const foldChar = isFolded ? "+" : "-";
      foldHtml = `<span class="tree-fold tree-fold--branch" data-fold="${esc(node.id)}">${foldChar} </span>`;
    } else {
      foldHtml = `<span class="tree-fold">  </span>`;
    }

    // Type icon
    const ti = typeInfo(node);
    const typeHtml = `<span class="tree-type ${ti.cls}">${ti.char} </span>`;

    // Leaf dot
    const leafHtml = isLeaf
      ? `<span class="tree-leaf-dot">\u25CF </span>`
      : `<span class="tree-leaf-dot"></span>`;

    // Label badge
    const labelHtml = node.label ? `<span class="tree-label">[${esc(node.label)}] </span>` : "";

    // Checkpoint marker (with diff data attribute)
    let cpHtml = "";
    if (node.checkpoints && node.checkpoints.length > 0) {
      const count = node.checkpoints.length;
      const marker = count > 1 ? `\u25C9${supDigit(count)} ` : "\u25C9 ";
      const tooltipLines = node.checkpoints.map((c) => {
        const lbl = c.label ?? new Date(c.createdAt).toISOString();
        const sessionLabel = c.isCurrentSession
          ? "this session"
          : c.sessionName
            ? `session: ${c.sessionName}`
            : "session: (unnamed)";
        return `[${c.origin}] ${lbl} (${new Date(c.createdAt).toLocaleString()}) \u2014 ${sessionLabel}`;
      });
      const cpIds = node.checkpoints.map((c) => c.id).join(",");
      cpHtml = `<span class="tree-checkpoint" title="${esc(tooltipLines.join("\n"))}" data-diff="${esc(cpIds)}">${marker}</span>`;
    }

    // Text
    const text = node.text.length > 100 ? node.text.slice(0, 100) + "\u2026" : node.text;
    const textHtml = `<span class="tree-text">${esc(text)}</span>`;

    // Hover action buttons (matching OverlayTree: F=Fork on user, L=Label on actionable)
    const isActionable =
      node.type === "message" || node.type === "branch_summary" || node.type === "compaction";
    let actionsHtml = "";
    let btnRight = 4;
    if (node.role === "user") {
      actionsHtml += `<button class="tree-hover-btn" style="right:${btnRight}px" data-fork-entry="${esc(node.id)}" title="Fork from this message">F</button>`;
      btnRight += 22;
    }
    if (isActionable) {
      actionsHtml += `<button class="tree-hover-btn tree-hover-btn--label" style="right:${btnRight}px" data-label-entry="${esc(node.id)}" title="Edit label">L</button>`;
      btnRight += 22;
    }
    if (node.type === "message") {
      actionsHtml += `<button class="tree-hover-btn tree-hover-btn--summary" style="right:${btnRight}px" data-summarize="${esc(node.id)}" title="Summarize this branch">S</button>`;
    }

    const tooltip = esc(node.fullText ?? node.text);
    return `<div class="${rowClass}" title="${tooltip}">${gutterHtml}${foldHtml}${typeHtml}${leafHtml}${labelHtml}${cpHtml}${textHtml}${actionsHtml}</div>`;
  });

  return `<div class="tree-container">${lines.join("")}</div>`;
}
