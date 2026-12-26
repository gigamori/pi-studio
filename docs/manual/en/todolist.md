# Todolist

> 日本語版: [ja/todolist.md](../ja/todolist.md)

The Todolist is a task list that the agent keeps with its `todo_write` tool. You see it in two places: as a checklist in the timeline, and as a one-line **Todolist** row under the input box. It is useful for a plan you want to approve before the agent starts, and for a long job whose progress you want to follow.

## Turn it on

The Todolist is **off by default**. The extension ships bundled with Pi Studio, so there is nothing to install.

1. Set **`pi.todolist.enabled`** to on, in VS Code Settings (search for `todolist`) or in the VS Code settings section of the settings panel (`/settings`).
2. Run `/reload`. The setting takes effect after `/reload`; open tabs are rebuilt.

While it is off, the `todo_write` tool and its description are not loaded, and neither the checklist nor the Todolist row ever appears. The Todolist works in the main session only, not in subagent or skill-fork child sessions. Once it is on, you get a plan in two ways: ask the agent for one (a plan you approve, see [User-directed plans](#user-directed-plans-draft--picker)), or let the agent track its own multi-step work ([Agent-internal tracking](#agent-internal-tracking)).

## How it works

The LLM calls `todo_write` with the full updated item array. Each item has a 4-status linear lifecycle: **draft → pending → in_progress → completed**. The payload also carries an `origin` (`"user_directed"` / `"agent_internal"`) that decides the initial status of new items.

## User-directed plans (draft + picker)

![A user-directed plan saved as a draft: the Todolist checklist in the timeline, the action picker with its five rows — Execute now / Refine / Save to file / Discard / Cancel — and, under it, the Todolist row with the steps expanded](../images/todolist-plan-picker.png)

When `origin: "user_directed"` (the user explicitly asked for a plan), new items start in **draft**. While any item is in draft, every other tool call is blocked. Draft items can only be removed via the picker (Refine or Discard) — a `todo_write` payload that omits an existing draft is rejected with a corrective error message asking the LLM to resend the full list. When the agent finishes its run with a draft in the list, a picker appears with five rows: the four actions below and **Cancel**. **Cancel** closes the picker and changes nothing; the list stays in draft, and the picker comes again when the agent next finishes a run with a draft in the list.

- **Execute now** — bulk-promotes drafts to pending and resumes with "Execute the todolist. Start with: &lt;step1&gt;"
- **Refine** — opens a text input; sends "Refine the todolist based on this feedback: &lt;input&gt;"
- **Save to file** — opens an OS-native save dialog (defaults to workspace root) and writes the list as a markdown checklist
- **Discard** — confirms, then clears the list and notifies the LLM the approach was abandoned

## Agent-internal tracking

When `origin: "agent_internal"` (the LLM tracking its own multi-step work), new items start in **pending** and the LLM continues without the picker.

## Display and persistence

The list is shown in two places.

- **The checklist in the timeline.** At the assistant message that called `todo_write`, a card titled `Todolist · <done>/<total>` is drawn, followed by `· <n> draft` while drafts remain, `· user-directed` or `· agent-internal` for the `origin`, and `· [streaming]` or `· [error]` while the call runs or if it failed (an empty list reads `Todolist (empty)`). Each item is one line: `◐` draft (italic), `☐` pending, `▶` in progress, `☑` completed (struck through and dimmed), then its number and text. Every `todo_write` call draws its own checklist, so the timeline keeps the history of the list; the newest card is the current state.
- **The Todolist row under the input box.** A one-line row below the status bar and the Checkpoint bar ([The status bar of the chat](chat-screen.md#the-status-bar-of-the-chat)). It shows the progress as `<mode> <done>/<total> [<origin>] ▸`, for example `in_progress 2/5 [agent_internal] ▸`. The `<mode>` is the highest-priority status in the list (draft, then in_progress, then pending, then completed), and `<origin>` is `user_directed`, `agent_internal` or `none`. Click it to expand the steps, one line each (`✓ 1. text` done, `○ 2. text` open). The row is hidden while the list is empty. While the action picker is open the steps expand on their own, so you can check the list before you choose.

On session resume or fork, the latest todolist event in session history is restored automatically — the state of the newest `todo_write` call, or an empty list if a Discard happened after it.
