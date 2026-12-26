# Session Management

> 日本語版: [ja/sessions.md](../ja/sessions.md)

Pi Studio keeps each conversation as a [session](glossary.md#session): a file on disk that you can close and open again later. You start, resume, fork, name, export and compact sessions with commands typed in the chat input, and the Session Dashboard lists them all. This page covers the everyday commands, the rest of the session commands, the session tree, the Session Dashboard, [handing a task over](glossary.md#handoff) to a new session (`/handoff`), asking a [side question](glossary.md#side-question) (`/btw`), deleting a session (`/remove`), and where the session files are kept.

## Everyday commands

These seven cover most of what you do with sessions. Type one in the chat input (typing `/` opens the command menu), or run the `Pi: …` command in the second column from the Command Palette. They are always on: none of them has a setting.

| Command                   | Palette command                | What it does                                                                                                                                                                                         | What you see                                                                                                                                                                                                                                                               |
| ------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/new`                    | `Pi: New Session`              | Starts a new session. The tab you were in stays open, and the new session starts with the model and the thinking level of the current one.                                                           | A new tab with an empty conversation.                                                                                                                                                                                                                                      |
| `/resume`                 | `Pi: Resume Session`           | Opens an earlier session of this workspace.                                                                                                                                                          | A list titled **Resume Session**. A row shows the session's name (or the start of its first message), how long ago it changed, and its message count, with the number of checkpoints it holds.                                                                             |
| `/fork`                   | `Pi: Fork From Latest Message` | Starts a new session from the conversation before one of your messages. You reword that message and send it again, and the earlier conversation is left as it was.                                   | A list of your messages, newest first; Enter picks the latest. The new session opens with the chosen message's text in its input. The palette command skips the list and forks from the latest message.                                                                    |
| `/name [name]`            | `Pi: Name Session`             | Sets the name that the tab, `/resume` and the Session Dashboard show.                                                                                                                                | With a name after the command, the name is set at once. With none, a dialog in the chat panel asks for it.                                                                                                                                                                 |
| `/compact [instructions]` | `Pi: Compact Session`          | Replaces the older part of the conversation with a summary, so that it fits the model's [context window](glossary.md#context-window). Text after the command goes to the summarizer as instructions. | `Compacting session...` in the VS Code status bar, then a summary at the top of the timeline ([After `/compact`](#after-compact--what-the-timeline-shows)). `Already compacted: nothing new to compact since the last compaction.` when there is nothing new to summarize. |
| `/tree`                   | `Pi: Session Tree`             | Shows every branch of the session and moves to another point of it.                                                                                                                                  | The session tree overlay: [Session tree (`/tree`)](#session-tree-tree).                                                                                                                                                                                                    |
| `/sessions`               | `Pi: Session Dashboard`        | Lists the sessions and manages them.                                                                                                                                                                 | The Session Dashboard in an editor tab: [Session Dashboard](#session-dashboard).                                                                                                                                                                                           |

Compaction also runs by itself when the conversation nears the limit; see [After `/compact`](#after-compact--what-the-timeline-shows).

The commands that are off until you turn them on are `/btw` ([Side questions](#side-questions-btw)) and `/remove` ([Removing the current session](#removing-the-current-session)); `/handoff` is on by default ([Hand off to a new session](#hand-off-to-a-new-session-handoff)).

## Session commands

The full list of session commands, including the [everyday ones](#everyday-commands) in more detail. Type them in the chat input. The chat's other commands (`/model`, `/thinking`, `/help`, `/login`, `/hotkeys`, `/bash` and the rest) are in [chat.md](chat.md#slash-commands).

- `/new` — Start a new session with project and mode `(none)`; the model and the thinking level are carried over from the current session
- `/resume` — Resume a previous session (picker with the session list). Typing in the picker narrows the list by the session ID as well (a partial match, case-insensitive), even though the ID is not shown in the list
- `/fork` — Pick a user message from a list (newest first, so Enter forks from the latest) and fork from it. The inline Fork button on a message forks from that message directly, and **`Pi: Fork From Latest Message`** skips the list.
  - In a [Restricted access](browser-access.md#restricted-access) page a member forks with the Fork button on a message, with the typed `/fork`, or with the **Fork** button of a viewer's bar (which shows the same list); a viewer can fork too, from what was saved.
  - The text of the message you fork from is put back into the input of the new session, so you can reword it and send it again. If what is put back is a single-line command behind its `pj:`/`mode:` prefix (for example `pj:x /compact notes`), Enter runs it instead of sending it as text. The text is visible in the input before you send.
  - It replaces the draft that was in the input, with its `role:` and attachments. The input gets the message's own `pj:`, `mode:` and `role:`, and the destination session's project and mode where the message has none (not the source tab's unsent choices); the project and mode selectors move to the message's `pj:` and `mode:` when they list them
- `/import` — Import a session from a JSONL file (OS file dialog), or `/import <path.jsonl>` with the path typed — see [Importing a session](#importing-a-session)
- `/tree` — Navigate the session fork tree — see [Session tree (`/tree`)](#session-tree-tree). Selecting a user message on another branch moves back to the point just before it and puts its text into the input when the input is empty (a draft is never overwritten), so you can edit it and send it as a new branch. As with `/fork`, a put-back single-line command behind its prefix runs on Enter instead of being sent as text. The `‹ n/m ›` control beside a message in the timeline also switches between its versions ([Switching branches in the timeline](chat.md#switching-branches-in-the-timeline))
- `/sessions` — Open the [Session Dashboard](#session-dashboard)
- `/handoff <goal>` — Summarize the conversation into a prompt for a new session, which opens with it in its input — see [Hand off to a new session](#hand-off-to-a-new-session-handoff). Available while `pi.handoff.enabled` is on (default)
- `/btw <question>` — Ask a side question that is not recorded in the session — see [Side questions](#side-questions-btw). Available while `pi.btw.enabled` is on (default off)
- `/trust` — Trust or untrust this workspace's project `.pi/` resources — see [security.md](security.md)
- `/worktree [path|none]` — Bind this session's tools to a git worktree, or unbind them — see [Binding a session to a git worktree](#binding-a-session-to-a-git-worktree)
- `/compact [instructions]` — Compact conversation context. Optional free-text instructions are passed to the summarizer
- `/name` — Set the session display name
- `/export [path]` — Export the session. A name ending in `.jsonl` writes the session as JSONL, any other name writes HTML. JSONL holds the current branch only (not the whole tree), as in the pi CLI; the session file itself has every branch. With no path, an OS save dialog opens in the session's working directory, with an HTML and a JSONL filter. The chat's export also holds the records of [usage-limit auto-resume](usage-limit-resume.md#limits), including a forced system prompt in full; see that page. The palette command **`Pi: Export Session to HTML`** exports the same way. The Session Dashboard's **Export** button is a simpler export: see [Session Dashboard](#session-dashboard)
- `/share` — Upload the current branch of the session to share it: as a Radius artifact when you are logged in to Radius, otherwise as a secret GitHub gist (needs the GitHub CLI, `gh`, logged in). **Share destination** in the settings panel (`sessionShareDestination`) chooses `auto`, `gist` or `radius`. Every time, a dialog first names the destination and what is sent (every prompt and reply, the tool calls and their results, the system prompt and the tool definitions, and anything secret in them); nothing is sent unless you choose **Share**. The URL is shown with **Open** and **Copy** buttons. See [security.md](security.md#sharing-a-session-share). The pi CLI also has `/share`; see [cli-differences.md](cli-differences.md#common-commands-with-different-behavior)
- `/session` — Show session info (palette: **`Pi: Session Info`**), including the cost per model when the session used several models or a model other than the selected one (for example, the physical model behind a virtual model).
  - The list can also have a `Tools/summaries` row (usage of tool results, compaction and branch summaries) and an `other` row (the part of the total the rows do not explain); a session with either row shows the list even when it used a single model.
  - The total and the rows also count what children used, which is recorded in the session that started them: [subagent](subagent.md) children, skill-fork runs, taskflow `Agent` tool calls and `/btw` side questions (see [subagent.md](subagent.md) and [Side questions](#side-questions-btw)). Each such record shows as a `[usage]` row in `/tree`. After a `/btw` is dismissed, the ● that marks the current position in `/tree` sits on its `[usage]` row, because a record becomes the current leaf when it is written; the next message continues below that row.
  - A child that is still running when the session that started it is replaced (`/new`, `/reload`, closing the tab) is not recorded, so its usage is missing from that session's total.
  - The figure under the input box adds up only the assistant responses in the conversation, so it leaves out children (subagent, skill-fork, `Agent` and `/btw`), cache warming, compaction and branch summaries, and it can be lower than the `/session` total
- `/copy` — Copy the last assistant answer text to the clipboard ([details](chat.md#copying-conversation-content))
- `/remove` — Permanently delete the current session and its child and grandchild sessions, after a confirmation — see [Removing the current session](#removing-the-current-session). Available only while `pi.remove.enabled` is on (default off)
- `/reload` — Reload extensions, settings, skills and prompts in the current session (palette: **`Pi: Reload Extensions & Settings`**). A setting that is marked "takes effect after `/reload`" in [settings.md](settings.md) needs it
- `/debug` — Show debug info (session, model, environment). Under a virtual model, the `Routed:` line names the physical model that gave the latest successful response (`none` otherwise). In VS Code the text opens in a read-only tab named `Debug info`. It is a preview tab: the focus stays in the chat, the next preview tab replaces it, and closing it asks nothing; double-click the tab to keep it. When a chat editor tab is the active editor, it opens in the group beside it, otherwise in the active group. **Developer: Reload Window** does not restore it; run `/debug` again. On a [Power access](browser-access.md) page the text appears in the page
- `/changelog` — Show pi's own CHANGELOG (the one of the pi inside Pi Studio) in a card that scrolls, newest version first. It is also in a Power access page. It does not show the changelog of an extension package; a notification does that after an update, see [packages.md](packages.md#the-changelog-of-an-updated-package)
- `/auth` — Manage API keys & OAuth — see [authentication.md](authentication.md)

Commands that were run with `!` or `!!` in the pi CLI and are stored in a session show in the timeline as cards (the command, its output, and the exit code) when you open that session.

Some commands behave differently from the pi CLI command of the same name — see [cli-differences.md](cli-differences.md).

A resume or a same-tab session replacement restores the destination session's confirmed project and its surface-local draft when one is cached. It does not reuse the departing session's selection. Rebuilding services for the same logical session preserves its local selection and draft, including when an unsaved session receives a new ID. These unsent values are not restored after a WebView/window reload.

## Session tree (`/tree`)

Every time you edit a message and send it again, or fork, the conversation branches. The session tree shows all the branches of one session, so that you can see where you are, jump to another point and carry on from there. The session file keeps every branch; the timeline shows only the one you are on.

**Open it** with `/tree`, the **tree** button of the chat's toolbar, or `Pi: Session Tree` in the Command Palette. It is always on; there is no setting. It opens as an overlay over the chat. (A Restricted access page does not have it.)

**What a row shows** (left to right): a letter for what the entry is (`U` your message, `A` an assistant answer, `T` a tool result, `C` a compaction, `S` a branch summary, `.` other entries), a `●` on the entry you are at now, a `[label]` if you gave the entry a [label](glossary.md#label), a `◉` if a [checkpoint](checkpoint.md) was taken there (a small number after it counts several), and the start of the text. A `-` or `+` in front of the letter marks a point where the tree branches (open or folded).

![The session tree overlay: the filter, the box for the number of characters the ☰ text keeps per message, and the ☰ and close buttons at the top, the search box, rows of a session with a branch, a row with the label `[overview]`, `◉` checkpoint marks, and the L and S buttons on the row under the pointer](../images/sessions-tree-overlay.png)

**Choose a row.** Click it, or move with the arrow keys and press Enter:

- A row on the branch you are on only scrolls the chat to it.
- A message of yours on another branch moves you back to the point just before it, and puts its text in the input when the input is empty (a draft is never overwritten), so you can edit it and send it as a new branch.
- Any other row on another branch moves you to the end of that branch.
- `Shift+Enter` moves the same way and also asks the model to summarize the branch you leave (`Generating summary...`); the summary is saved as a branch summary (an `S` row). Plain Enter or a click does not ask. The **S** button that appears on a message row when you point at it saves a summary of the branch that ends there, without moving; VS Code shows a progress notification that can cancel it.
- A `◉` mark opens the checkpoint menu instead ([checkpoint.md](checkpoint.md#restoring)).

**Find and filter.**

| Control                                        | What it does                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The filter drop-down at the top                | `Default` (hides settings entries such as model and thinking-level changes), `No tools` (also hides tool results and assistant turns that only called tools), `User only`, `Labeled` (only entries with a label), `All`. Every time the tree opens it starts from the `treeFilterMode` of pi's `settings.json` (default `default`) |
| The search box, or `/` on the list             | Keeps the rows whose text or label contains what you type (case-insensitive) and marks the match; `No matches` when there is none. `Esc` clears the search; Enter or `↓` goes back to the list                                                                                                                                     |
| `Alt+←` / `Alt+→`, or a click on the `-` / `+` | Fold or unfold the branch at the highlighted row (only a row that is a branching point folds). The tree opens with everything unfolded                                                                                                                                                                                             |
| `Shift+L`, or the **L** button on a row        | Give the highlighted entry a label, or change it. Type in the box that appears: Enter saves, an empty box removes the label, `Esc` cancels. A label shows as `[label]`, and the `Labeled` filter and the search find it                                                                                                            |
| `↑` / `↓`, Enter, `Esc`                        | Move, choose, close. `Esc` also cancels a summary that is still being generated                                                                                                                                                                                                                                                    |

**The ☰ button** next to the filter opens the whole family of the session (the session, its parent and its forks) as plain text instead: a document in VS Code, a card on a Power access page. The small number box next to it (20 to 500, 60 at first) is how many characters of each message the text keeps. The text follows the filter you have set.

**Text that is put back.** When a move puts a message in the input, a single-line command behind its `pj:`/`mode:` prefix runs on Enter instead of being sent as text, as with `/fork`.

## Session Dashboard

![The Session Dashboard: scope toggle, search, sort, and per-session rows with Resume / Rename / Export](../images/sessions-dashboard.png)

The Session Dashboard lists your sessions and lets you search, open, rename, export and delete them, and look inside one without opening it. Open it with `/sessions`, the **Session Dashboard** button of the chat's toolbar, or `Pi: Session Dashboard` in the Command Palette. It is always on, and it opens as a VS Code editor tab. (A Restricted access page does not have it.)

**The header** (left to right): a checkbox that selects every row in the list, a search box, **Workspace / All**, the sort key (**Modified**, **Created**, **Name**, **Messages**), a button that flips the sort direction (↓ descending, ↑ ascending), and **↻** to read the sessions again.

- Search matches a session's name, its first message and its session ID (a partial match, case-insensitive).
- **Workspace** lists the sessions of this workspace. **All** lists the sessions of every folder, grouped under the folder each one worked in. When `PI_CODING_AGENT_SESSION_DIR` is set, or the `sessionDir` setting is in effect, **All** also includes the sessions in those directories for _every_ folder, not just the current one (they have no per-folder subdirectories to filter by). See [Where session files are stored](#where-session-files-are-stored) and [cli-differences.md](cli-differences.md#session-storage-location).

**A row** shows a checkbox, a ▶ (▼ when open), the session's name (or the start of its first message, with the first message after it when the session has a name), its message count (`N msgs`), the number of [checkpoints](checkpoint.md) taken in it (`N cp`), and how long ago it changed. A ● before the name shows the session's state when the session is loaded in this window: orange for waiting for you (for your permission, your answer or authentication), green for running, gray for waiting to resume automatically, red for stopped with an error (the tooltip names the state). It changes while the dashboard is open. A session that is only a file on disk, or that runs in another window or in the CLI, has none. See [chat-screen.md](chat-screen.md#status-dots-of-sessions).

**A row has three buttons** — only these three:

| Button     | What it does                                                                                                                                                                                                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Resume** | Opens the session in the chat (or switches to its tab when it is open). It is shown for a session of this workspace; under **All**, only for the rows of the folder you have open. It is refused while the active session is answering. A row whose file was deleted shows a notice and disappears. |
| **Rename** | Turns the name into a text box: Enter saves, `Esc` cancels. An open tab is renamed too.                                                                                                                                                                                                             |
| **Export** | Asks where to save, then writes the conversation of the session's current branch as a simple HTML page, and offers to open it. This is a plainer file than the chat's [`/export`](#session-commands), which has the full export.                                                                    |

**Delete** has no button on a row. Tick the checkboxes of the rows to delete (or use the checkbox in the header to tick every row of the list). A bar `N selected` appears with **Delete selected** and **Clear selection**. **Delete selected** asks `Delete this session? This cannot be undone.` (or `Delete N sessions?`) in a VS Code dialog and, after you press **Delete**, removes the session files and the checkpoint refs of those sessions. A session that is running is skipped, and says so. The child sessions of a deleted session are left; [`/remove`](#removing-the-current-session) is the command that deletes a session together with them.

**Open a row** (click it, or its ▶) to see the session's tree inside the dashboard, as the [session tree](#session-tree-tree) shows it. The tree has no filter or search here. Pointing at a row of it shows buttons: **F** (on a message of yours) forks a new session from that message, **L** gives the entry a label (type in the box that appears: Enter saves, an empty box removes the label, `Esc` cancels), and **S** (on a message) saves a summary of the branch that ends there. A `◉` mark in the tree opens the diff of that [checkpoint](checkpoint.md#where-a-diff-opens). The fold marks `-` and `+` fold a branch. **F** is refused while the active session is answering.

![The Session Dashboard with the first row opened: the session's tree with the S, L and F buttons on the row under the pointer, and two other rows checked, so that the bar above the list reads “2 selected” with **Delete selected** and **Clear selection**](../images/sessions-dashboard-expanded.png)

## Hand off to a new session (`/handoff`)

A long conversation fills the model's [context window](glossary.md#context-window) and carries much that the next task does not need. `/handoff <goal>` has the model write a prompt that holds what the next task needs, and starts a new session with that prompt ready to send. The old conversation is not copied; only the prompt is.

- **On by default.** `pi.handoff.enabled` (default on) switches it; after a change, run `/reload`.
- **The goal is required.** Say what the next session is for: `/handoff continue with the failing tests`. With nothing after the command, the chat answers `Usage: /handoff <goal for new thread>` and nothing else happens. It also needs a selected model (`No model selected` otherwise) and a conversation to hand off (`No conversation to hand off`).
- **What happens:**
  1. The model you have selected reads the conversation and writes the prompt. A loader `Generating handoff prompt...` shows meanwhile. In a compacted session the model reads the last compaction's summary and the messages that compaction kept or that came after it, not the older messages it dropped. The assistant's thinking is not passed to the model. A failure shows `Handoff generation failed: …` and changes nothing.
  2. A dialog titled `[<tab name>] Edit handoff prompt` shows the prompt, which has two parts: `<context>` (what the next task needs to know) and `<task>` (your goal). Edit it as you like. Cancelling the dialog stops the handoff (`Cancelled`).

     ![The handoff dialog: the title with the tab name, the generated prompt in a text box, and the Submit and Cancel buttons](../images/sessions-handoff-dialog.png)

  3. A new session opens with the prompt in its input (`Handoff ready. Submit when ready.`); press Enter to send it. The tab of the session you ran `/handoff` in closes, and its file is kept: `/resume` opens it again. If the new session cannot be opened, the prompt is put back in the input of the old session.

- **What carries over.** The new session starts with the [worktree binding](#binding-a-session-to-a-git-worktree) of the old one. Its file records which session it came from.
- **Compare.** `/fork` starts a new session with a copy of the conversation up to a message you choose; `/compact` shortens the conversation but stays in the same session; `/handoff` starts clean with a summary only. `/remove` does not delete the sessions that `/handoff` made.

## Side questions (`/btw`)

`/btw <question>` asks a quick aside while you keep working: the model answers it with the whole conversation so far in view, and the question and the answer are not added to the session unless you ask for that. It is for "what does this flag do?" or "why did that test start failing?" when you do not want the answer in the conversation.

- **Off by default.** Turn it on with `pi.btw.enabled` (VS Code settings, or the **VS Code settings** section of the settings panel), then run `/reload`; the command then appears in the command menu.
- **Type the question after the command**: `/btw why did that test start failing?`. Without a question the chat answers `/btw: enter a question, e.g. /btw why does X fail?`; it also needs a selected model. It works while the agent is still answering: the side question runs next to the main turn and does not interrupt it.
- **What it can do.** It reads with the tools `read`, `grep`, `find` and `ls` only, so it cannot change a file or run a command. Tools that extensions add are not available to it. It takes one question: there is no follow-up. It stops at 12 model calls or 300 seconds.
- **What you see.** An overlay shows the tool the model is using, one line at a time, and then the final answer as formatted text. The overlay has four buttons, each also a key:
  - **Copy** (`c`): copy the answer to the clipboard; the overlay stays open.
  - **Append** (`a`): write the question and the answer into the current session as a message of yours and an answer, and carry on from there. It needs a finished answer and a session that has already been saved with at least one message. Only the answer's text is kept, not the tool calls.
  - **Fork** (`f`): write the question, the tool calls and the answer into a new session that starts from the current conversation, and switch to it. The current session gets no message.
  - **Close** (`Enter` or `Esc`): dismiss it. Nothing is written to the session.
- **What it costs.** Each `/btw` sends the whole conversation to the model, so it is not cheap on a long conversation. What it used is recorded in the current session as a `[usage]` row, so the totals of [`/session`](#session-commands) include it, however you close the overlay.
- **Mode and role.** A side question applies no [mode or role](role-mode.md) unless you write one in it: `/btw mode:debug why does X crash` or `/btw role:"senior engineer" review this approach`. The slug is taken out of the question and applies to this question only.

## Importing a session

`/import` replaces the current session with the session in a JSONL file. It asks for confirmation first. With no argument it opens an OS file dialog; with `/import <path.jsonl>` it takes the path you typed (a relative path is taken from the session's cwd). The Command Palette command **`Pi: Import Session from JSONL`** does the same as `/import` with no path: it opens the file dialog.

- The file is copied into the folder that holds the current session file, even if that folder is not the working directory's default session store. If the session has an explicit storage folder, that folder is used instead. The copy is the session you work in. A file that is already in the destination folder is opened where it is. A name that is taken gets a `-1`, `-2`, … suffix, so an earlier import is never overwritten. On Windows, two paths that differ only in letter case are the same file.
- A session file records the folder its session worked in. If that folder no longer exists (it was renamed or deleted, or the file comes from another machine), a dialog says so and offers three choices:
  - **Continue in `<current folder>`**: work in the current folder. The file keeps the folder it recorded, so the question comes again whenever that file is opened this way.
  - **Fork into `<current folder>`**: make a new session with a new ID that records the current folder and holds the same entries. It is saved with that folder's own sessions, so `/resume` lists it. The file you picked is kept as it was, and the copy made for the import is removed.
  - **Cancel**, or dismissing the dialog: nothing is imported and the copy is removed.
- If the recorded folder exists, the session keeps it and no question is asked.

An extension that calls `ctx.switchSession()` on a session that is not open yet and whose recorded folder is gone gets the same question; Cancel makes the call return `{ cancelled: true }`. `/resume`, the Session Dashboard's **Resume** and the tabs restored when the window opens do not ask: they open the session in the current folder.

## Removing the current session

`/remove` deletes the session you are in, together with the child and grandchild sessions it started. It is off by default: turn on `pi.remove.enabled` (see [settings.md](settings.md#extensions)) and run `/reload` for the command to appear.

What it does:

1. Asks for confirmation. The dialog shows the session file and name, the child and grandchild sessions that will be deleted too (subagent and skill-fork sessions, found through the parent each of them records; the first 20 are listed), and a reminder that the deletion cannot be undone.

   ![The confirmation of `/remove`: the question “Delete this session permanently?”, the number of session files, the name, the child and grandchild sessions (none here), the path of the session file, and the Yes and No buttons](../images/sessions-remove-confirm.png)

2. After you confirm, closes the old session's tab the way the tab's close button does. If that tab was the active one, the active tab moves to the tab on its right, else the one on its left, and a new session opens only when it was the only session; if it was not the active one, the active tab does not change. An editor tab that showed the session is closed, and a browser page that showed it shows `This chat was closed in VS Code.`
3. Deletes the files once the old session has shut down, then shows what it deleted and what it kept as a VS Code notification, wherever you ran the command: the sidebar, an editor tab or a browser page.

Things to know:

- The files are removed, not moved to a trash. Nothing restores them.
- The command refuses, with a notice and nothing deleted, while a response is being generated or messages are queued, for a session that has not been saved yet, and when it cannot ask for confirmation.
- Sessions made by `/handoff` and `/fork` are not deleted; they are separate conversations.
- The session's git checkpoints are kept: the refs stay in the repository and show in the checkpoint picker as orphans of the worktree they were made in (or in its **Worktree gone** group when that worktree no longer exists), where they can be force-deleted ([checkpoint.md](checkpoint.md)). The Session Dashboard's **Delete selected** removes the checkpoint refs of the sessions it deletes; `/remove` does not.
- If a child session cannot be deleted (for example, its file is locked), that child, every session above it, and the session you ran the command in are kept. Open it with `/resume` and run the command again.
- A session that is open in another VS Code window or another pi process is not detected.
- A Session Dashboard that is already open keeps listing the deleted sessions until you press its **↻** button. **Resume** on such a row opens no tab: it shows a notice and removes the row from the list.
- The Session Dashboard's **Delete selected** is a different operation: it deletes the sessions whose checkboxes you ticked and leaves their child sessions.

## Tabs that work in the same folder

The tabs of a window work in the folder you opened, unless a session is [bound to a worktree](#binding-a-session-to-a-git-worktree). Tabs that work in the same checkout share its files, its index and its branch, and Pi Studio does not look for conflicts between them.

- No notice tells a tab that another tab is running. The status dots show which tabs are running or waiting ([chat-screen.md](chat-screen.md#status-dots-of-sessions)); an editor tab and a browser chat page have none.
- No confirmation based on other tabs appears before a command that acts on the whole checkout, such as `git stash`, `reset`, `clean`, `checkout`, `switch`, `rebase`, `merge` or `pull`. A tab that is not running can lose its uncommitted changes to such a command too.
- A [checkpoint restore](checkpoint.md#restoring) returns the whole working tree, the changes of other tabs included. It lists the paths it changes and asks first.

To keep tabs apart:

- Bind each session to its own worktree (below). Its file tools and shell commands then work there.
- Put the `shared-checkout` rule template into `AGENTS.md` ([context-files.md](context-files.md#rule-templates-for-agentsmd)). It asks the model to keep others' changes, stage by path and not switch branches without a go-ahead; it does not enforce this.
- Turn on the Workspace Sandbox with [Shell Review](security.md#shell-review-piworkspacesandboxshellreview-default-off). A review model, or a decider server that you start, judges whether a shell command is irreversible and can ask before it runs. The judgment is probabilistic, and it does not look at other tabs.

## Binding a session to a git worktree

A session normally works in the folder you opened. When you use a git worktree for a task, you can bind the session to it with `/worktree` or with the Command Palette command `Pi: Bind Chat to Worktree…`, and the agent can bind, unbind or switch the session itself with the `bind_worktree` tool ([When the agent changes the binding](#when-the-agent-changes-the-binding)): from then on the session's file tools and shell commands work in that worktree, and a path that points into another checkout of the same repository (the main checkout or another worktree) is redirected to the same place in it. This keeps an agent that was told to work in a worktree from editing the main checkout by mistake.

What does not change: the session's working directory, the project resources, settings and trust, and where the session is saved all stay with the folder you opened. `/worktree` and the `bind_worktree` tool are available in the main session only. A child session (a subagent, a skill-fork, a taskflow Agent or a `/btw` session) has neither: its binding is its parent's, it is fixed when the child starts, and it does not change while the child runs.

- **`/worktree <path>`** binds the session. `<path>` is resolved from the session's working directory (the primary root when several folders are open) and takes the same forms as a path given to a file tool (`~`, `/c/…`; a leading `@` is part of the name; one pair of quotes around it is dropped). It must be the root of a git worktree that lies inside the session's working directory. A linked worktree and a main checkout both qualify. A path that does not exist, is outside the working directory or is not a worktree root is refused with a notice.
- **`/worktree none`** unbinds the session.
- **`/worktree`** with no argument shows the current binding, with its branch, and the usage.
- **`Pi: Bind Chat to Worktree…`** (Command Palette) binds the session of the tab you are looking at. A list shows the git worktrees under the session's working directory. Each row gives the path relative to the working directory (the working directory itself shows its folder name), the branch (`branch unknown` when it cannot be read) with `main checkout` and `current` where they apply, and the full path below. The list holds the worktrees of the repository at the working directory and of the repositories directly inside it, as far as they lie inside the working directory, the main checkout included. A repository nested deeper and a worktree outside the working directory are not listed: choose **Browse…** to pick the folder. **Unbind (no worktree)** at the end of the list removes the binding. The worktree you choose from the list and a folder you pick with **Browse…** are checked as the argument of `/worktree <path>` is: a folder that is not the root of a git worktree is refused with `… is not the root of a git worktree`, and the binding stays as it was.

Things to know:

- **Create the worktree first.** `/worktree` binds an existing worktree; it does not create one.
- **When you bind, a confirmation appears for a worktree of the repository the session itself runs in.** If the target is a worktree of the same git repository as the session's working directory, a dialog asks first (from the Command Palette, a VS Code modal dialog titled `Bind this chat to a worktree of this repository?` with a **Bind** button; declining shows `[worktree] Binding cancelled.`). After you confirm, every path inside that repository's working tree is redirected to the same place in the target, including untracked and ignored files and project resources such as skills; a file that does not exist in the target cannot be read. The path of a different repository inside it is not redirected. Declining leaves the binding as it was. When the agent binds with `bind_worktree`, other cases ask ([below](#when-the-agent-changes-the-binding)).
- **It takes effect from the next prompt.** `/worktree` typed while the agent is responding is refused like any other extension command (see [Sending input while the agent is streaming](chat.md#sending-input-while-the-agent-is-streaming-steer--follow-up) and [Operations blocked while the agent is responding](troubleshooting.md#operations-blocked-while-the-agent-is-responding)). The Command Palette command is not refused while the agent is responding. When a change reaches a session that is responding or compacting, it is written after that finishes, and the notice says so. If the window is reloaded before it is written, the change is lost. This is about your changes. The agent's `bind_worktree` takes effect at once: the calls after it, in the same message too, run in the new place, while the `[worktree]` line of the system prompt changes from the next prompt. If a change of yours is waiting for the end of the turn and the agent then changes the binding with `bind_worktree`, your waiting change is dropped: the last request wins.
- **The binding is stored in the session file.** It stays when you resume the session or reload the window. A session made with `/fork` or `/handoff` starts with the binding of the session it came from. A session made any other way starts with no binding: `/new`, a new tab, the new session opened when the last tab is closed, and the new session `/remove` opens when it removes the only session. A session you `/import` uses the binding recorded in the imported file. Moving along `/tree` does not change the binding.
- **`wt:<path>` on the first line of a message binds the session.** An instruction that starts a new session can begin with a line `wt:<path>`: the session binds as `/worktree <path>` binds it. The `[worktree]` line that a bound session gets in its system prompt asks the model to write this line, with the root of its own worktree, at the start of an instruction that starts a new session to continue the work.
  - The line must be the first line of the message and start with `wt:` at its first character. Everything after `wt:` on that line, trimmed, is the path: it may contain spaces, and one pair of quotes around it is dropped. `wt:none` unbinds.
  - The checks, the confirmation for a worktree of the session's own repository and the notice are those of `/worktree <path>`, except that a binding written at once is noticed as `Takes effect from this message.`: the message the line came with already runs in the new place. While the agent is responding, the change is written after the turn, as for `/worktree`.
  - The line is removed from the message whenever it is acted on or refused. If the path fails the checks, you decline the confirmation or nobody can be asked, the binding stays as it was and the notice says that the line was not applied and to run `/worktree <path>`.
  - A message with nothing after the `wt:` line, or with nothing after `wt:` on that line, is sent as typed and is not interpreted. A message that an extension sends is not interpreted either. A child session does not interpret it: the line stays in the text.
  - The rest of the message is sent as a message: a skill, a prompt template or a `pj:` token at the start of its first line still works, but an extension command there is not run.
- **Child sessions follow their parent.** A subagent, a skill-fork, a taskflow Agent and a `/btw` session work in their parent's worktree and cannot change it.
- **Git checkpoints follow the binding.** They are taken and restored in the bound worktree ([checkpoint.md](checkpoint.md#sessions-bound-to-a-git-worktree)).
- **The model is told.** A line starting with `[worktree]` is added to the system prompt of a bound session. After you change the binding in a conversation that has already started, a hidden message tells the model once before its next prompt.
- **The chat shows the binding.** In a bound session, the first row of the status bar, between the working folder and the model that answered last, reads `wt: <name> (<branch>) · <n> redirected`, and the session's tab in the sidebar's tab strip ends with the worktree's name; hover either one to see the worktree's path. `<n>` is the number of the session's own calls that were rewritten to run in the worktree. It is kept in memory only, so it goes back to 0 when you reload the window; changing the binding does not reset it, and calls of child sessions are not counted. After a reload, tabs that are not open yet show the name too. If the worktree can no longer be found, the status bar reads `wt: <name> (not found)`. A session with no binding shows neither. The working folder and branch in the status bar stay those of the folder you opened. The title of an editor tab, the title of a browser chat page, the Session Dashboard and the `[name]` in dialogs do not show the binding.
- **Line endings come from the file the call touches.** The conversion of a `write` and the notice about a CRLF file ([defaults-and-tools.md](defaults-and-tools.md#line-endings-of-files-the-model-touches)) judge the file at the redirected path, in the bound worktree, not a value read in the session's working directory.
- **A rewritten call says so.** When a path is redirected, the tool result starts with a `[worktree]` line giving the path the model wrote and the path used.
- **A new worktree comes with a reminder.** The result of a successful `bash` or `powershell` call that runs `git … worktree add` gets one more `[worktree]` line, in every session, bound or not, a child session included. It tells the model never to have a session started in the new worktree, to run commands there as `cd <its path> && …`, and to bind the chat to it with `bind_worktree` to edit in it or have subagents work in it (a child session is told to run commands with `cd` or report it to its parent instead). When the same call was also redirected, this line comes after the redirect line, and it is not counted in `<n>`. A failed call gets no line. Only a command that spells out `git … worktree add` is noticed: a git run through a variable, an alias, `sh -c` or a script is not.

How paths and commands are redirected, which calls are stopped and what the redirection does not see are in [Sessions bound to a git worktree](security.md#sessions-bound-to-a-git-worktree) in the security guide.

Suggested flow: create the worktree, bind the session to it, work and commit there, then run `/worktree none` before you merge into the main checkout or remove the worktree. The agent follows the same flow with `bind_worktree`, passing the string `none` as the path to unbind; the tool's description tells it to create the worktree before binding to it, to merge and clean up after unbinding, and never to have a session started in a worktree (it binds the chat to it, or runs commands there with `cd`). The description also says that child sessions inherit the binding. While the session is bound, `cd <main checkout>` goes to the bound worktree, so a `cd <main checkout> && git merge …` typed in a bound session runs there.

Not yet following the binding:

- `/bash` and `!` run in the session's working directory.

### When the agent changes the binding

The agent changes the binding with the `bind_worktree` tool, in the main session only. It passes `path`, the root of a worktree (absolute, or relative to the session's working directory), or the string `none` to unbind (a JSON `null` and the string `null` unbind too), and `reason`, why the binding changes. Any other path is checked as the argument of `/worktree <path>` is, so `/worktree null` takes `null` as a path, not as an unbind. If the session is already in the state asked for, nothing changes and the call succeeds.

- **A confirmation appears in four cases only.**
  1. The worktree is of the repository the session's working directory is in.
  2. The worktree is a main checkout (a repository with a single working tree counts as one).
  3. Another session of this VS Code window is already bound to the same worktree, or a session of this window could not be read and may be. The confirmation names those sessions.
  4. The agent unbinds or switches, and the worktree it leaves has uncommitted changes or its changes could not be counted.
- **Otherwise the change is made without asking, and you are told.** A notice starting with `[worktree] The agent changed this chat's binding.` gives the change, `Reason:` with the agent's reason, and the places before and after. No notice is shown when a confirmation was.
- **The confirmation is the chat's confirmation dialog**, not a VS Code modal dialog. Its title is `Bind this chat to a worktree?`, `Switch this chat to another worktree?` or `Unbind this chat from its worktree?`. The text gives the change, `Reason: <the agent's reason>`, the `Before:` and `After:` lines, and the lines for each case that applies. For case 3 that is a heading, `Other sessions of this window are already bound to <root>:`, and one line for each session bound to it, then, if there are any, how many sessions could not be read. A chat is shown by its tab name (`chat "<name>"`); a subagent, a skill-fork child or another child session by its kind and its parent (`a subagent of chat "<name>"`), or `whose parent is not recorded` when its parent is not known (a `/btw` session, for example); a session with no tab by `session` and the first 8 characters of its id. The tool's result lists them the same way, so the agent can name them to you. The confirmation appears in every view that shows the session; a session that no view shows waits until it is answered ([chat.md](chat.md#a-question-from-a-tab-you-are-not-viewing)). If you decline or close it, the binding stays as it was. Where there is nobody to ask, the change fails, but only when a confirmation is needed.
- **Places and counts.** The confirmation, the notice and the tool's result give the place the session's calls run in before and after the change, each with its number of uncommitted changes. The result has them whether or not you were asked, so that the agent can commit before it leaves a worktree. Without a binding the place is the repository's main checkout; with one it is the bound worktree. Switching to a worktree of another repository gives two pairs, one for each repository (four places). Untracked files are counted one by one. A count that could not be made reads `uncommitted changes unknown`: git did not answer or took more than 1000 ms, the place does not exist, or the binding's worktree cannot be found. A repository with no main checkout reads `no main checkout`.
- **When it does not take effect.** If the user declines or closes the confirmation, nobody can be asked, the path is refused, the binding cannot be written or the arguments are invalid, the binding stays as it was and the agent's other calls after it in the same message are not run. Calls in a later message are not affected. [Sessions bound to a git worktree](security.md#sessions-bound-to-a-git-worktree) in the security guide describes the stop.
- **Only this window is checked.** Whether another session is bound to the same worktree is looked up among the sessions of this VS Code window. A session in another VS Code window, in a separate web host process or in the pi CLI that is bound to the same worktree does not cause a confirmation.

## After `/compact` — what the timeline shows

When a manual `/compact` or background auto-compact runs, the timeline is reorganized as:

```
[Compaction summary (XX.Xk tokens compacted)]   ← collapsible <details> widget at the top
[recent kept message 1]
...
[recent kept message N]
[↑ Compaction occurred — click to view summary]   ← marker at the compaction boundary
[active message after compaction]
[Input]
```

- The widget at the top contains the LLM-generated summary of the older conversation that was condensed.
- The recent kept messages remain intact for context continuity.
- The synthetic marker is placed at the compaction boundary, so it is not necessarily just above the input. Clicking it scrolls smoothly to, and auto-expands, its matching summary widget.
- Older raw messages that were summarized are removed from the visible timeline. The agent's LLM context now uses the summary instead.
- **The original raw entries are NOT deleted** — they remain in the session JSONL on disk and on the session entry tree. You can navigate back to them via `/tree` (Pi: Session Tree) or fork from a pre-compaction point with the inline Fork button on a message that pre-dates the compaction.
- A second `/compact` re-summarizes everything (including the previous summary) into a single new summary, so only ever one summary widget is visible.

Auto-compaction (on by default; the **Auto-compaction** row of the settings panel, `compaction.enabled`, switches it) is shown in the VS Code status bar as `Auto-compacting (overflow|threshold)...` so you can tell it happened.

## Where session files are stored

Each session is one `.jsonl` file ([JSONL](glossary.md#jsonl): one JSON record per line). Pi Studio writes a new session under the agent directory (by default `~/.pi/agent`; see [glossary.md](glossary.md#agent-directory)):

```
<agent directory>/sessions/--<working folder, with / \ and : turned into ->--/<session file>.jsonl
```

For example, the sessions of the folder `C:\work\proj` are in `~/.pi/agent/sessions/--C-work-proj--/`. The child sessions of [subagents](subagent.md) and skill-forks are in a `subagents/` folder next to the file of the session that started them; they are not listed by `/resume`.

- A session file holds every branch of the conversation, the name you gave, the checkpoints' markers and the records of what children used. Deleting a session (`/remove`, or **Delete selected** in the dashboard) deletes the file; nothing goes to a trash.
- `/resume`, the Session Dashboard and the kanban board also read the sessions that the pi CLI wrote to its own session folder (the `PI_CODING_AGENT_SESSION_DIR` environment variable, or the `sessionDir` setting). Pi Studio's own new sessions always go to the default layout above. The details, and how the pi CLI differs, are in [cli-differences.md](cli-differences.md#session-storage-location).
- A session file records the folder it worked in. [Importing a session](#importing-a-session) says what happens when that folder is gone.

## See also

- [chat.md](chat.md) — chat panel basics, and the full list of slash commands
- [checkpoint.md](checkpoint.md) — snapshot and restore the working tree during a session
- [cli-differences.md](cli-differences.md) — behavior differences from the pi CLI
- [role-mode.md](role-mode.md) — the `mode:` and `role:` that `/btw` accepts
