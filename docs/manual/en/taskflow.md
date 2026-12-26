# Projects and tasks (taskflow)

> 日本語版: [ja/taskflow.md](../ja/taskflow.md)

taskflow keeps your work as **projects** and **[tasks](glossary.md#task)** in plain files under `_projects/` in your folder, and gives the agent the context of the project you are working on. This page explains what a project is, how to start one, and what you can do with it: tell the agent which project a message belongs to (`pj:`), record progress (`/progress`), and keep rules for the project (`/pj-rules`). [kanban.md](kanban.md) shows the same projects as a board.

## What taskflow does

- **A project** is one body of work, such as a feature, a repository or a long investigation. It is a folder under `_projects/`, listed in `_projects/index.md`.
- **A task** is one piece of work inside a project. It is one Markdown file, and its **status is the folder it is in**: `tasks/0_todo/` (not started), `tasks/1_in_progress/` (under way) or `tasks/2_done/` (finished and approved by you). Each task file keeps a log: one line per session that worked on it.
- **The session's project** is the project the chat is working on now. You choose it by writing `pj:<project>` at the start of a message (or with the project drop-down above the input). From then on the agent gets that project's context on every turn: the project overview, a digest of the tasks in progress, and the project's rules. After a turn, it records what it did in the task's log.
- Everything is files in your folder. You can read, edit and commit them like any other file, and the files are what the [kanban board](kanban.md) draws.

taskflow is off by default. It is also a separate pi package ([`@gigamori/pi-taskflow`](https://github.com/gigamori/pi-extensions/blob/main/packages/taskflow/README.md)) that Pi Studio bundles.

## Turn it on

1. Turn on `pi.taskflow.enabled` (VS Code settings, or the **VS Code settings** section of the settings panel, `/settings`; **Pi: Setup** can also turn it on).
2. Run `/reload` in chats that are already open.
3. Install [`uv`](https://docs.astral.sh/uv/) and make sure it is on the `PATH` of VS Code. taskflow runs its scripts through `uv run`; if it cannot start them (for example `uv` is missing), it switches its hooks off for the rest of that session and writes one warning to the [Pi Taskflow output channel](#the-pi-taskflow-output-channel).

What you see: a **context row** above the input box, with the project drop-down, **?** and **+** ([chat-screen.md](chat-screen.md#rows-above-the-input)). With taskflow on, the agent's `ask_user` tool (questions in a form in the chat) is on too, whatever `pi.askUser.enabled` says: the `/progress` and `/pj-rules` skills use it to ask you to approve a change.

These settings belong to taskflow ([settings.md](settings.md) has the full list):

| Setting                                                 | Default | What it does                                                                                                                                                                                                                         |
| ------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pi.taskflow.enabled`                                   | `false` | Turns taskflow on. `/reload` applies it. Works in the main session only; a [Restricted access](browser-access.md#restricted-access) page can read projects but changes none.                                                         |
| `pi.taskflow.kanban.enabled`                            | `false` | Adds the [kanban board](kanban.md). Needs `pi.taskflow.enabled` too.                                                                                                                                                                 |
| `pi.taskflow.routerProvider`, `pi.taskflow.routerModel` | empty   | The model of the two router helpers ([below](#how-a-project-is-picked-automatically)). Choose it in the settings panel row **Taskflow router model** or with `Pi: Select Router Model`. Empty means the helpers use their own model. |
| `pi.taskflow.reminderMode`                              | `full`  | `full` or `manifest`: how much of taskflow's guidelines are repeated on each turn. `manifest` is shorter and cheaper. `/reload` applies it.                                                                                          |
| `pi.taskflow.sweepMax`                                  | `50`    | At most this many stale state files are removed at the end of each turn (session state with no project, older than 7 days; oldest first). `0` removes none. `/reload` applies it.                                                    |

## Set up your first project

A minimal layout is this (the folder is the folder you open in VS Code):

```
_projects/
  index.md                      the list of projects
  my-project/
    index.md                    what the project is for
    tasks/
      0_todo/
        2026-12-22_first-task.md   one task
```

`_projects/index.md` is a table whose first column is the project's folder name:

```markdown
| Project    | Description              | Target        |
| ---------- | ------------------------ | ------------- |
| my-project | What this project is for | the repo/path |
```

`_projects/my-project/index.md` is a short overview:

```markdown
# my-project

One line: what this project is for.

## Target

- the repository, package or path the work lands in

## Scope

- what the project covers
```

A task is a Markdown file `<date>_<short-name>.md` in the folder of its status. `priority` (`HIGH`, `MID` or `LOW`), `created` and `updated` are required; the title is the first heading; the log is the last part:

```markdown
---
priority: MID
created: 2026-12-22
updated: 2026-12-22
---

# Add the export button

## Goal

The report page has an Export button that downloads a CSV.

## Next Steps

- Write the endpoint.

<!-- @log:begin -->
<!-- @log:end -->
```

The log between the two markers is written by the agent, one line per session that worked on the task (`- 2026-12-22T09:15:00+09:00 [s:1a2b3c4d5e6f]: started`). You do not write it by hand, and nothing in it is ever rewritten.

You do not have to create these files yourself:

1. Click **+** next to the project drop-down in the context row and type a name (or write `pj:my-project` at the start of a message). **+** only adds the name to the drop-down and selects it; it creates no file.
2. Send a message. If the folder has no `_projects/` yet, taskflow creates `_projects/index.md` with the header row, and a `_projects/_state/` folder that holds the state of each session (which project it is on).
3. If the project has no `progress.md` yet, the agent asks you to approve creating the project's files and writes nothing until you do. After you approve, it creates `_projects/my-project/index.md`, adds the row to `_projects/index.md` and generates `progress.md` (the table of tasks, rebuilt from the task files by `/progress rebuild`; you do not write it by hand).
4. Ask the agent for a task ("create a task for …"). It writes the task file in `tasks/0_todo/`.

Other files are optional: `rules.md` ([Project rules](#project-rules-pj-rules)) and a `project-notes/` folder for knowledge you want to keep with the project. A project name is a folder name: letters, digits, `_` and `-`. The Project cell of `_projects/index.md` must be exactly that name (a Markdown link is accepted if its label is the name), and no cell may contain a `|`; see [kanban.md](kanban.md#project-names-must-resolve-to-a-directory). With several folders open, taskflow uses the chat's primary root ([kanban.md](kanban.md#where-the-board-reads-from-the-projects-root)).

## Choose a project for a message (`pj:`)

`pj:<project>` at the start of a message makes `<project>` the session's project: the agent gets the project's overview, task digest and rules on this and the following turns, and it keeps working in it until you change it.

| You write or click        | What happens                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pj:my-project`           | Selects the project.                                                                                                                                   |
| `pj:none`                 | Clears the project. Without a project taskflow adds nothing to the agent's context.                                                                    |
| `pj:?` (the **?** button) | Asks taskflow to list the projects that fit what you are doing: the agent shows candidate lines `- <project> — <label>: <reason>`. It changes nothing. |
| the drop-down             | Lists the projects of `_projects/index.md` and the session's project. Choosing one writes its `pj:` at the start of the input; **(none)** clears it.   |
| **+**                     | Asks for a new project name, adds it to the drop-down and selects it. No file is created.                                                              |

![The context row above the input with the project drop-down (demo-app), the ? and + buttons, the mode drop-down and the role button; the input holds the `pj:demo-app` prefix the drop-down wrote](../images/chat-context-row.png)

A `pj:` counts only when it is a whole word (`pj:` and letters, digits, `_` or `-`) in the first 500 characters of the message. A normal new chat starts with project `(none)`; resuming a session restores the project it had. The details of the drop-down (what is kept when you switch tabs, what a deleted prefix does) are in [role-mode.md](role-mode.md#selection-lifetime) and [chat.md](chat.md#session-local-input).

What you see: the agent starts its replies with `[pj:<project>]` while a project is set. While a project is set, the agent normally begins a turn with a short helper (`taskflow:project-router`, shown as an `Agent` tool card) before it answers ([How a project is picked automatically](#how-a-project-is-picked-automatically)).

`norouter` in the first 500 characters of a message makes taskflow add nothing to that turn's context.

## Record progress (`/progress`)

`/progress <what you want>` is how you check, start and finish tasks in words. It runs in the main session, and needs a project (`pj:<project>` first, or the drop-down; otherwise it answers `no project; set with pj:<project> first`).

| You type                                          | What it does                                                                                                                |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `/progress check`                                 | Looks for drift between the task files and `progress.md`, stale tasks and tasks waiting for approval. Changes nothing.      |
| `/progress audit`                                 | Prints a read-only audit of the project's tasks.                                                                            |
| `/progress rebuild` (or `sync`)                   | Rebuilds the table in `progress.md` from the task files.                                                                    |
| `/progress start <task>`, "start the export task" | Moves a task from `0_todo/` to `1_in_progress/` (or reopens one from `2_done/`).                                            |
| `/progress approve <task>`                        | Moves a task from `1_in_progress/` to `2_done/`. **Only you approve:** the agent never moves a task to `2_done/` by itself. |
| `/progress unstart <task>`                        | Moves a task back to `0_todo/`.                                                                                             |

How it works: a small helper (`taskflow:progress-router`) reads your words and says which action and which tasks you mean. For `start`, `approve` and `unstart` the agent then shows a plan (`action`, `targets`) and asks `Execute <action> on N target(s)?`; add `-y` to skip that question. `check`, `audit` and `rebuild` never ask. If your words are not understood it says `cannot parse`, if several tasks fit it says `ambiguous` and lists them, and if none fits it says `no match`; none of these changes anything.

You can write the `pj:` before the command (`pj:my-project /progress check`) or inside it (`/progress check pj:my-project`), where it is taken out of the words. taskflow turns the line into the `progress` skill, so that the skill's steps run on that turn. Two limits: a bare `pj:name` that you write as plain words inside a `/progress` task name or a `/pj-rules` rule text is read as a project and taken out of the text (put backticks right against it, `` `pj:demo` ``, to keep it); and a line that names two different projects is not rewritten. A message queued while the agent is still answering is not rewritten either. If a line reached the model as text, see [the troubleshooting entry](troubleshooting.md#a-skill-after-a-pj-prefix-reached-the-model-as-text).

Where each task's progress lands: the agent keeps the task's `## Next Steps` current and adds a line to its log at the end of a turn that worked on it. At the end of a turn, taskflow may ask the agent for one more step to record the work (a `taskflow:progress-capture` helper); you see that as an `Agent` card. These need no setting.

## Project rules (`/pj-rules`)

A project can have `_projects/<project>/rules.md`: rules for that project that the agent must follow ("edit `src/`, never `dist/` directly"). They are not global; they apply when the project is the session's project.

- **What the agent sees:** the whole file when you switch to the project, and then, on each turn, a short list of the rule headings as a reminder. Set `inject_every_turn: true` in the file's frontmatter to send the whole file on every turn. `max_lines` (default 100) is the size you want to stay under; a longer file only gets a warning.
- **Format:** a short frontmatter, then one `## ` heading per rule, with the rule as text under it. A rule without a heading is not seen by the reminder.
- **`/pj-rules show`** lists the rules, the number of headings and lines. It changes nothing.
- **`/pj-rules <your wording>`** adds or edits a rule: "add a rule: never edit `dist/` directly". The agent shows the change as a diff and asks `Apply this change to <project>'s rules.md?`; it writes only after you say yes. There is no `-y`: a rule is sent on every turn of the project, so it is always confirmed. You can also edit `rules.md` by hand at any time.
- **Precedence:** the active [mode](role-mode.md) wins over a rule where the two prescribe the same action; what you say on the turn ("just this once") overrides a standing rule; safety checks are not rules, and a rule cannot weaken them.

## How a project is picked automatically

taskflow never picks a project for you: the project is the one you set with `pj:` (or the drop-down). What is automatic is the help the agent gets once a project is set. Two short helper agents, called **[routers](glossary.md#router)**, do this work in a child session, one call each:

- `taskflow:project-router` is called at the start of a turn while a project is set, and for `pj:?`. It reads the project's files and tells the main agent which tasks this turn is about and whether anything is stale; for `pj:?` it ranks the projects of `_projects/index.md` by meaning. It only reads.
- `taskflow:progress-router` turns the words of a `/progress` line into an action and its target tasks ([Record progress](#record-progress-progress)). It only reads.

You see a router as an `Agent` tool card in the timeline, and it costs one short model call. To choose its model, use the **Taskflow router model** row of the settings panel or the Command Palette command **`Pi: Select Router Model`**; both write `pi.taskflow.routerProvider` and `pi.taskflow.routerModel`. The routers try, in order: that pair, their own model (`sonnet`), then the session's model. A model that cannot be resolved is skipped (and, when none of them resolves, a warning goes to the [Pi Taskflow output channel](#the-pi-taskflow-output-channel)). A model that fails before the router makes a tool call, for example with a usage limit or missing credentials, is skipped too, and its provider is not tried again for 10 minutes (until the next session start). If every model fails, the call reports an error that lists each one.

## Project context in subagent children

With taskflow on, a [subagent](subagent.md) child whose prompt names a project with `pj:<project>` within its first 500 characters gets that project's `index.md` and the body of its `rules.md` as hidden context (`_projects/<project>/`, found from the child's working directory the same way as for the main session). The child is told to follow those rules where its task conflicts with them and to report the conflict in its result; a mode contract in its prompt still governs the actions it covers. It gets nothing else of taskflow's project context (no routing, no progress digest, no session state), and it doesn't change the main session's project. The project's tasks, progress and notes stay with the main session.

- Nothing adds the token by itself. taskflow's guidelines ask the main session's model to put `pj:<current project>` near the start of a child's prompt; whether it does is up to the model.
- A subagent child's prompt is `Task: <task>`, or with handoff context the handoff followed by `Task: <task>`, so in handoff mode the token belongs at the top of the handoff.
- `pj:none`, `pj:?`, a `norouter` within those 500 characters, or a token after them adds nothing. A `pj:` that names no directory under `_projects/` adds a one-line notice instead, so the child can report the typo.
- Not covered: a child started by taskflow's `Agent` tool (`taskflow:<agent>`), a child whose agent definition lists `extensions:` without `@gigamori/pi-taskflow`, and, in Claude Code, a subagent started by its Agent tool, where no hook reads the prompt. A forked skill's child gets it only when the token lands in the first 500 characters of the expanded skill text.
- Pi Studio has not confirmed that a subagent child receives the project context or follows its rules.

## Time limit of the `Agent` tool

A call of taskflow's `Agent` tool has one time limit of 600 seconds for the whole call, every model candidate it tries in turn included. When the limit passes, the running child is stopped, no further candidate is tried, and the call fails with `failed on all candidates …`: the stopped candidate reads `stopped at the call deadline`, the candidates not reached read `skipped: not tried`, and the message ends with the deadline. The limit is the same in Studio.

## The Pi Taskflow output channel

Pi Studio keeps a log of what taskflow's hooks do. Open it with **View → Output** and choose **Pi Taskflow** in the drop-down. The channel is always there; lines appear only while taskflow is on and a hook runs. Each line is a time, a level (`info`, `warn` or `error`) and a message: which script ran, how long it took, its exit code and what it printed, and a hook that timed out or could not start (for example when `uv` is missing), or a router model that could not be resolved. When taskflow does not seem to do anything, look here first ([troubleshooting.md](troubleshooting.md#where-to-find-logs)).

## Troubleshooting

### Several workspace folders (multi-root)

- **bash needs absolute paths** — root-name addressing like `bbb/foo.ts` works only in file tools; the shell resolves paths against the primary root
- **Identically-named roots** resolve to the first match — a file may resolve to an unintended root
- **The workspace mode** (single / multi-root / no-folder) is snapshotted at session creation; opening/closing folders is picked up only in a new session
- **The primary root can be switched mid-session** — click the path in the status bar or run **Pi: Switch Primary Root**. A tab that is still busy moves to the new root once it finishes. Switching into a different git repository prompts for confirmation; the current repo's checkpoints are not discarded, but cannot be restored while switched

### A task I edited in another workspace folder was not recorded in its progress

Expected. taskflow tracks one projects root per session — `_projects/` under the chat session's primary workspace folder. Edits under a secondary folder's own `_projects/` tree are deliberately not attributed to a task, so a same-named project in the primary tree cannot be written by mistake; `@log` is append-only and a wrong entry cannot be removed. A refused task-file edit leaves no record on disk — the skip appears in the extension log only (`bind-skip(foreign-root)`). A note or source file written under a secondary folder's `_projects/` tree does still show up, as an absolute path, in the session state's `touched_unbound` list. A plain source file under a secondary folder but outside any `_projects/` tree is **not** covered by that boundary: as today it stays eligible for attribution, so besides being listed in `touched_unbound` it can appear in the summary of the session's currently active task. To have that repository tracked, make it the session's primary root (`Pi: Switch Primary Root`) or start a session there.

## See also

- [kanban.md](kanban.md) — the board that shows the projects and tasks
- [role-mode.md](role-mode.md) — `mode:` and `role:`, chosen next to the project drop-down
- [chat-screen.md](chat-screen.md#rows-above-the-input) — the context row
- [subagent.md](subagent.md) — child sessions, which can be given a project with `pj:`
- [settings.md](settings.md) — all settings
