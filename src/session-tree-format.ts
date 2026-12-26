/**
 * Pure session-tree / entry formatting helpers (Phase 1 of the ChatPanelProvider split).
 *
 * These functions were mechanically extracted from `ChatPanelProvider` with no
 * behavior change. They depend only on their arguments (no host / `this` state),
 * so they can be unit-tested in isolation with vitest.
 */

/** Derive the directory portion of a session file path (handles both `/` and `\`). */
export function extractSessionDir(path: string): string {
  const sep = path.includes("/") ? "/" : "\\";
  const lastSep = path.lastIndexOf(sep);
  return lastSep >= 0 ? path.slice(0, lastSep) : ".";
}

/** Recursively collect non-custom children (skipping custom nodes transparently). */
export function collectNonCustomChildren(nodes: any[]): any[] {
  const result: any[] = [];
  for (const node of nodes) {
    if (node.entry?.type === "custom") {
      result.push(...collectNonCustomChildren(node.children ?? []));
    } else {
      result.push(node);
    }
  }
  return result;
}

/** Extract human-readable text from a session entry (mirrors CLI getEntryDisplayText logic). */
export function extractEntryText(entry: any): string {
  switch (entry.type) {
    case "message": {
      const msg = entry.message;
      if (!msg) return "[message]";
      const role = msg.role;

      if (role === "bashExecution") {
        // Show as [bash: cmd] matching CLI style
        const rawCmd = (msg.command ?? "").replace(/[\n\t]/g, " ").trim();
        const cmd = rawCmd.slice(0, 60) + (rawCmd.length > 60 ? "..." : "");
        return `[bash: ${cmd}]`;
      }

      if (role === "toolResult") {
        // Show result text content
        const content = msg.content;
        const parts: string[] = [];
        if (Array.isArray(content)) {
          for (const c of content) {
            if (c.type === "toolResult") {
              const inner = Array.isArray(c.content) ? c.content : [];
              for (const ic of inner) {
                if (ic?.type === "text") parts.push(ic.text);
              }
            } else if (c.type === "text") {
              parts.push(c.text);
            }
          }
        } else if (typeof content === "string") {
          parts.push(content);
        }
        return parts.join(" ").trim() || `[${msg.toolName ?? "tool result"}]`;
      }

      const content = msg.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        // text blocks only (same as CLI extractContent), skip empty strings
        const textParts = content
          .filter(
            (c: any) => c.type === "text" && typeof c.text === "string" && c.text.trim().length > 0,
          )
          .map((c: any) => c.text as string);
        if (textParts.length > 0) return textParts.join(" ");
        // No text content: check for toolCall blocks
        const toolCalls = content.filter((c: any) => c.type === "toolCall");
        if (toolCalls.length > 0) {
          return toolCalls.map((c: any) => formatToolCall(c.name, c.arguments ?? {})).join(" ");
        }
        if (role === "assistant") {
          if (msg.stopReason === "aborted") return "(aborted)";
          if (msg.errorMessage) return msg.errorMessage.slice(0, 80);
          return "(no content)";
        }
        return "[content]";
      }
      return "[content]";
    }
    case "compaction":
      return `[compaction: ${entry.preservedTokens ?? "?"}tok]`;
    case "branch_summary":
      return `[branch summary: ${(entry.summary ?? "").slice(0, 60)}]`;
    case "model_change":
      return `[model: ${entry.modelId ?? "?"}]`;
    case "thinking_level_change":
      return `[thinking: ${entry.level ?? "?"}]`;
    case "label":
      return `[label: ${entry.label ?? "(cleared)"}]`;
    case "session_info":
      return `[session info]`;
    case "custom": {
      const ct = entry.customType ?? "custom";
      if (ct === "task-list" && entry.data?.tasks) {
        const tasks = entry.data.tasks as any[];
        const done = tasks.filter((t: any) => t.status === "completed").length;
        return `[tasks: ${done}/${tasks.length} done]`;
      }
      return `[${ct}]`;
    }
    case "custom_message": {
      const cmt = entry.customType ?? "custom";
      const cmContent = typeof entry.content === "string" ? entry.content : "";
      return cmContent ? `[${cmt}] ${cmContent}` : `[${cmt}]`;
    }
    default:
      return `[${entry.type}]`;
  }
}

/** Format a tool call as a compact single-line label (mirrors the tree display). */
export function formatToolCall(name: string, args: Record<string, unknown>): string {
  const s = (v: unknown) => String(v ?? "");
  const shortenPath = (p: string) => p.replace(/^.*[\\/]/, "").slice(0, 50) || p.slice(0, 50);
  switch (name) {
    case "bash": {
      const rawCmd = s(args.command ?? args.cmd)
        .replace(/[\n\t]/g, " ")
        .trim();
      return `[bash: ${rawCmd.slice(0, 60)}${rawCmd.length > 60 ? "..." : ""}]`;
    }
    case "read":
      return `[read: ${s(args.file_path ?? args.path)}]`;
    case "write":
      return `[write: ${shortenPath(s(args.file_path ?? args.path))}]`;
    case "edit":
      return `[edit: ${shortenPath(s(args.file_path ?? args.path))}]`;
    case "glob":
      return `[glob: ${s(args.pattern)}]`;
    case "grep":
      return `[grep: /${s(args.pattern)}/ in ${s(args.path || ".")}]`;
    case "find":
      return `[find: ${s(args.pattern)} in ${s(args.path || ".")}]`;
    case "ls":
      return `[ls: ${s(args.path || ".")}]`;
    case "web_fetch":
    case "webFetch":
      return `[fetch: ${s(args.url).slice(0, 50)}]`;
    case "web_search":
    case "webSearch":
      return `[search: ${s(args.query)}]`;
    default: {
      const argsStr = JSON.stringify(args);
      return argsStr.length > 2
        ? `[${name}: ${argsStr.slice(1, 41)}${argsStr.length > 42 ? "..." : ""}]`
        : `[${name}]`;
    }
  }
}
