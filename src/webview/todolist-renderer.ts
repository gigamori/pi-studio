/**
 * Custom inline renderer for the `todo_write` tool.
 *
 * Replaces the default JSON-blob rendering with a checklist UI that surfaces
 * the 4-status linear model (draft → pending → in_progress → completed):
 *
 *   ◐ 1. Draft task           (italic, muted — awaiting confirmation)
 *   ☐ 2. Pending task
 *   ▶ 3. In-progress task
 *   ☑ 4. Completed task        (line-through, dimmed)
 *
 * Rendered inside the timeline at the position of the assistant message
 * that emitted the tool call. The status-bar dropdown still shows the
 * latest list separately.
 */

import { html } from "lit";
import { ListTodo } from "lucide";
import { registerToolRenderer, renderHeader } from "@gigamori/pi-web-ui";

type TodoStatus = "draft" | "pending" | "in_progress" | "completed";
type TodoOrigin = "user_directed" | "agent_internal";

interface TodoItem {
  id: string;
  text: string;
  status: TodoStatus;
}

interface TodoWriteParams {
  origin?: TodoOrigin;
  todos?: TodoItem[];
}

const STATUS_GLYPH: Record<TodoStatus, string> = {
  draft: "◐",
  pending: "☐",
  in_progress: "▶",
  completed: "☑",
};

function statusClass(status: TodoStatus): string {
  switch (status) {
    case "draft":
      return "italic opacity-70";
    case "pending":
      return "";
    case "in_progress":
      return "font-medium";
    case "completed":
      return "opacity-60 line-through";
  }
}

const todoWriteRenderer = {
  render(
    _toolName: string,
    params: TodoWriteParams | undefined,
    result: { isError?: boolean } | undefined,
    isStreaming?: boolean,
  ) {
    const todos = Array.isArray(params?.todos) ? params!.todos : [];
    const origin = params?.origin;
    const total = todos.length;
    const completed = todos.filter((t) => t?.status === "completed").length;
    const draftCount = todos.filter((t) => t?.status === "draft").length;

    const originTag =
      origin === "user_directed"
        ? " · user-directed"
        : origin === "agent_internal"
          ? " · agent-internal"
          : "";
    const draftTag = draftCount > 0 ? ` · ${draftCount} draft` : "";
    // Textual badge for tool-call lifecycle. pi-web-ui's renderHeader has a
    // per-state color/spinner, but the ListTodo icon shows no visible difference
    // in practice, so the status is spelled out explicitly in the header string
    // to preserve readability.
    const stateBadge = result?.isError
      ? " · [error]"
      : !result && isStreaming
        ? " · [streaming]"
        : "";
    const headerText =
      total === 0
        ? `Todolist (empty)${originTag}${stateBadge}`
        : `Todolist · ${completed}/${total}${draftTag}${originTag}${stateBadge}`;

    const items = todos.map(
      (t, i) => html`
        <div class="flex items-start gap-2 py-0.5 text-sm ${statusClass(t?.status ?? "pending")}">
          <span class="font-mono select-none mt-0.5">${STATUS_GLYPH[t?.status ?? "pending"]}</span>
          <span>${i + 1}. ${t?.text ?? ""}</span>
        </div>
      `,
    );

    return {
      content: html`
        <div>
          ${renderHeader("complete", ListTodo, headerText)}
          ${total > 0 ? html`<div class="mt-2 ml-1">${items}</div>` : ""}
        </div>
      `,
      isCustom: false,
    };
  },
};

export function registerTodolistRenderer(): void {
  registerToolRenderer("todo_write", todoWriteRenderer);
}
