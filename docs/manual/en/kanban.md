# Kanban Board

> 日本語版: [ja/kanban.md](../ja/kanban.md)

The kanban board is a Trello-like board of the projects and tasks that [taskflow](taskflow.md) keeps in `_projects/`. It draws what is in those files: read [taskflow.md](taskflow.md) first for what a project and a task are and how to create them. The board opens as an editor tab (a WebviewPanel).

## Turn it on

The board is part of taskflow, so two settings must be on: `pi.taskflow.enabled` and `pi.taskflow.kanban.enabled` (both off by default). Run `/reload` in chats that are already open: `/kanban` follows a change of either setting after `/reload`.

- **Open it** with `/kanban` in the chat input, or `Pi: Open Kanban Board` in the Command Palette. Typing `/kan` in the chat input lists `/kanban` (Open the taskflow kanban board) in the command menu.
- While either setting is off, `Pi: Open Kanban Board` is not listed in the Command Palette, and calling it another way (a keybinding, for example) only shows a notice (`The kanban board needs pi.taskflow.enabled and pi.taskflow.kanban.enabled turned on.`).
- What you see: an editor tab titled **taskflow kanban**, with the projects' tasks as cards. With no `_projects/` in the folder, an empty board with a banner ([When the root does not exist](#when-the-root-does-not-exist)).

## Features

![The kanban board (“taskflow kanban”): By Status / By Project toggle, status and project filters, and task cards per column](../images/kanban-board.png)

- Two views: **By Status** (TODO / In Progress / Done columns) and **By Project**
- Status and project filters
- Task cards with priority badges, dates, and expandable session history. The card counts **sessions**, not log entries: a session that logged the task several times shows its newest entry with a `+N` toggle holding the older ones, so no `@log` line the board reads is hidden from it
- Each card has **▶ Pi**, **▶ CC** and **📄**. **▶ Pi** opens a new chat tab with `pj:<project> @<path of the task file>` in its input (nothing is sent until you press Enter). **▶ CC** does the same in Claude Code, if you use its VS Code extension. **📄** shows the task file in the board's Markdown viewer.
- The board reads only the current `@log` entry form: a timestamp with an offset (`Z`, `+HH:MM` or `-HH:MM`) followed by a session tag of exactly 12 lowercase hex characters, as in `- 2026-12-11T18:48:18+09:00 [s:90f1fae20af1]: …`. A line whose timestamp has no offset, or whose session tag has 8 characters, does not show on the board. The log region starts and ends at marker lines: `<!-- @log:begin -->` and `<!-- @log:end -->` count only when they are the whole line, so the same text quoted in a sentence or in a log entry does not cut the log short
- Clickable session links: a Pi session resumes in the chat, and a Claude Code session opens in Claude Code. The board checks links against the sessions the chat can resume, even when taskflow recorded a Pi session as Claude Code. If both programs have the same ID, or taskflow recorded Pi while only Claude Code has the ID, the link opens nothing; unassigned session rows show `?`. If neither is found, the taskflow record is kept, so a Pi session the chat cannot find (deleted or started in another folder) can still open Claude Code. The board lists Pi sessions on open and refresh, showing `Loading…` until the first list finishes. A detected listing failure shows a banner; some read failures are not reported by the session list and can leave a Pi link pointing to Claude Code
- A per-project **`/progress ▾`** menu ([below](#the-progress-picker))
- A link to a session from outside, `vscode://gigamori.pi-studio/open?session=UUID`, opens a Pi session after a dialog that names the session and asks `Open`. Nothing opens until you choose it, whatever program or page sent the link. The board's own session links do not ask ([security.md](security.md#opening-a-session-from-a-vscode-link))
- Markdown viewer: a link that resolves outside `_projects/` cannot be opened — an auto-detected path is left as plain text, and a hand-written link shows `Access denied: outside _projects/` in the viewer

Starting a Pi task or a `/progress` action from the board still inserts an explicit `pj:<project>` into the new chat. A normal new chat otherwise starts with project and mode `(none)`: there is no project inheritance from the tab that was previously active.

## The `/progress` picker

The **`/progress ▾`** menu under each project offers `check`, `audit` and `rebuild` ([what they do](taskflow.md#record-progress-progress)). Choosing one opens a new chat tab and puts `pj:<project> /progress <sub>` in its input; nothing is sent until you press Enter. When it is sent, taskflow runs it as the `progress` skill with that project, as if you had typed the line yourself.

- If the chat sidebar is not open in the window (or is still loading), the board opens it first and waits until it is ready; **▶ Pi** on a task card does the same. The line always goes to the input of a new tab in the sidebar, even when a chat editor tab has focus. In a window with no saved tabs the sidebar then shows two tabs: the empty session that opened first, and the new one holding the line.
- In a multi-root workspace a folder picker appears first, and the `@` path that **▶ Pi** inserts is relative to the folder you pick.
- Nothing is inserted, and a warning appears, when the sidebar is not ready after 60 seconds (choose the item again once the chat has opened), when the chat has no session (the error is shown in the chat panel), or when the sidebar was closed before the line was inserted. If you cancel the new session, nothing is inserted. Choosing again while the first choice is still waiting only replaces its text: one session opens and the last text is inserted.
- If the line reaches the model as plain text instead of running the skill (for example `pj:?`, or two different projects in one line), see [the troubleshooting entry](troubleshooting.md#a-skill-after-a-pj-prefix-reached-the-model-as-text).

## Where the board reads from: the projects root

The board reads `_projects/` under the chat session's primary workspace folder. That same root is the Markdown viewer's boundary: what the board can read is what the viewer can open, and nothing outside it is either readable or openable.

In a multi-root workspace the board follows the chat session's primary root, so switching it with `Pi: Switch Primary Root` moves the board to the new root as well — the board reads the same tree the session writes to. An open board re-renders itself on the switch, so its cards, the viewer boundary and image loading all move together; no reopen is needed.

The chat session's own tracking follows the same single root. taskflow records task progress only for `_projects/` under the session's primary root: a task file edited under a _secondary_ workspace folder gets no `@log` entry — including when that folder has its own `_projects/` tree with a same-named project — and the skip is reported to the extension log only, leaving no record on disk. A note or source file written under a secondary root's own `_projects/` tree is likewise never linked into a task; that kind of write is still listed, as an absolute path, in the session state's `touched_unbound`. A plain source file under a secondary root but outside any `_projects/` tree is **not** covered by that boundary: as today it stays eligible for attribution, so besides being listed in `touched_unbound` it can appear in the summary of the session's currently active task. Switch the primary root (`Pi: Switch Primary Root`) to move tracking to the other repository.

One thing does not follow the switch: the **`▶ CC` button**. It hands Claude Code a path relative to the first workspace folder, because Claude Code runs as a separate extension whose working directory the primary-root switch does not move. `▶ Pi` uses the session's own root.

### When the root does not exist

Opening the board on a folder that holds no `_projects/` shows an empty board — and says why. A banner above the columns names the missing path. Create it (`mkdir _projects`) or open the repository root instead. A folder without `_projects/` has not opted in to taskflow, and the board reports that rather than hunting for a root elsewhere.

### `TASKFLOW_PROJECT_ROOTS`

Set this environment variable on the extension host to point the board at roots other than `<workspace>/_projects`.

- The value is a `;`-separated list of directory paths. Use absolute paths.
- When it is set, the workspace folder is ignored entirely: `<workspace>/_projects` is not added, and — unless it is itself listed — the viewer cannot open anything under it either.
- Every listed path is a root of its own. Each one that does not exist gets its own entry in the banner above, so a partial miss (two of three roots present) is reported rather than swallowed.
- The viewer's boundary follows the same set. A link resolving into any listed root opens; a link resolving outside every one of them shows `Access denied: outside _projects/`.
- A root path is not required to end in `_projects`. Inside such a root, a `_projects/…`-prefixed path written in a note resolves under that root (`<root>/_projects/…`) — it never points above it.
- Like `CLAUDE_CONFIG_DIR` ([below](#relocated-config-dirs-claude_config_dir--pi_coding_agent_dir)), this is process environment and cannot be set per workspace.

#### When the value lists no path at all

A value made only of separators (`;`, `;;`) parses to **zero roots**. The board does not fall back to `<workspace>/_projects` — the variable was set, so the workspace root stays excluded exactly as the rule above says.

With no root configured, nothing is readable and nothing is openable: the board is empty and every open is denied. A banner above the columns says so and echoes the value that was set, since `;` is invisible at a glance in a settings UI. Unset `TASKFLOW_PROJECT_ROOTS`, or give it absolute paths separated by `;`.

Note that empty entries **between** paths are dropped silently: `a;;b` is the two roots `a` and `b`, not an error.

## Relocated config dirs (`CLAUDE_CONFIG_DIR` / `PI_CODING_AGENT_DIR`)

The date and summary shown on a session link come from that session's transcript, so the board has to look where each harness actually writes it. It scans the **union** of the relocated dir and the home default, environment value first — a UUID present in both resolves to the environment one.

- `CLAUDE_CONFIG_DIR` is read **literally**: `~` is NOT expanded (Claude Code itself treats `~/x` as a cwd-relative directory named `~`), and a relative value resolves against the process cwd. Use an absolute path.
- `PI_CODING_AGENT_DIR` follows pi's own `getAgentDir()`, so `~` **is** expanded there.
- `PI_CODING_AGENT_SESSION_DIR` — the pi CLI's flat, cwd-independent session store — is scanned too, ahead of the per-cwd directories above. Sessions written there now get their summary/date resolved on the board the same as any other session, and they also show up in the resume pickers and the Session Dashboard (see below).
- Set one value machine-wide and keep it identical across the VS Code extension host, the terminal, and any CLI session. The extension host's environment cannot be controlled from the workspace (`terminal.integrated.env` typically only affects the integrated terminal), so a per-workspace override is unsupported.
- The `sessionDir` setting of pi is scanned as well, right after `PI_CODING_AGENT_SESSION_DIR`. The value comes from the running session's own settings, so pi's settings lookup and its trust rule (a project's `.pi/settings.json` counts only in a trusted workspace) are not duplicated here.
- Not covered: `pi --session-dir`, because its value is chosen per invocation and cannot be observed from outside that CLI process.
- Multi-root caveat: a flat-store or `sessionDir` session recorded under a secondary root's cwd can appear on the board with a summary (the board's index isn't cwd-scoped), but resuming it may report "Session not found" — resume filters by the _primary_ root's cwd.

## Project names must resolve to a directory

The Project column of `_projects/index.md` is read as the name of a directory under `_projects/`. A bare name is the norm (`| my-project | … |`); a markdown link is accepted too, as long as its label is exactly the directory name (`| [my-project](my-project/index.md) | … |`). Do not put a literal `|` in any cell — index rows are written by hand and nothing escapes them, so a `|` is read as a column separator.

When a row names a directory that does not exist, the board cannot read any tasks for it and leaves it out. It says so: a banner above the columns lists every excluded project. Fix the row, or create the directory, and reopen the board.

## Troubleshooting

### A project is missing from the board

If the Project column in `_projects/index.md` is written as a markdown link (`[name](name/index.md)`), the kanban board silently drops that project (the chat-panel project selector still shows it). Use plain project names in the Project column.

### A Pi session on the board shows as Claude Code

The board shows a session as Pi when the chat can resume it. A Pi session the chat cannot find keeps what taskflow recorded, which can be Claude Code: for example a session whose file was deleted, or one started in another folder (the chat resumes sessions of the primary root's folder only). Clicking such a link opens Claude Code, which has no such session. Resume the session from the folder it was started in. If a banner says `Pi sessions could not be listed`, Pi sessions could not be checked: press refresh (⟳) to try again. Some read failures do not produce a banner.
