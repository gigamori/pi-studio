# Pi Studio User Manual

> 日本語版: [ja/index.md](../ja/index.md)

Pi Studio is a VS Code extension that puts an AI coding [agent](glossary.md#agent) in a chat panel in the sidebar. You describe what you want in plain language. The agent reads and searches the files of your project, edits them and runs commands, and shows each step in the chat. It is built on [pi](https://github.com/earendil-works/pi), an open-source coding agent, and it uses pi's own files for sign-ins, models and settings, so what you set up here also works in the pi command-line tool.

The agent can change files and run commands in your project. Most of the safety features are off until you turn them on; [security.md](security.md) explains them.

This manual is for people who use Pi Studio. Developer documentation lives in [../../dev/](../../dev/index.md), and the project overview is in [../../../README.md](../../../README.md). A word you do not know may be in the [glossary](glossary.md).

## Start here

1. [quickstart.md](quickstart.md) — the short path for people who are not engineers: setup, talking with the model, skills, projects and modes, use from a phone, and handy features.
2. [getting-started.md](getting-started.md) — install the extension, open the chat, sign in, pick a model and send a first message.
3. [authentication.md](authentication.md) — sign in to a [provider](glossary.md#provider) or enter an [API key](glossary.md#api-key-and-oauth). To use a model on your own PC, see [providers.md](providers.md).
4. [chat.md](chat.md) — everyday use of the chat panel.
5. [chat-screen.md](chat-screen.md) — the name of each part of the chat screen, when it is shown and what it does.
6. [glossary.md](glossary.md) — short definitions of the words this manual uses.

## What Pi Studio can do

"Default" tells you whether the feature works as soon as you install Pi Studio. A feature that is off has a setting that turns it on; its page says which.

| What you can do                                                                                                                                                                                             | Default                       | Page                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Talk to the agent in the sidebar or in an editor tab ([what is on the screen](chat-screen.md)): attach files, `@` for a file, `/` for a [slash command](glossary.md#slash-command), `!` for a shell command | On                            | [chat.md](chat.md)                                                                                                           |
| Save conversations; resume, [fork and branch](glossary.md#fork) them; hand a task over to a new session                                                                                                     | On                            | [sessions.md](sessions.md)                                                                                                   |
| Go back to an earlier state of your files with git [checkpoints](glossary.md#checkpoint)                                                                                                                    | Off                           | [checkpoint.md](checkpoint.md)                                                                                               |
| Sign in to a provider, or use a model server on your own PC                                                                                                                                                 | On                            | [authentication.md](authentication.md), [providers.md](providers.md)                                                         |
| Use Claude through the Claude Agent SDK                                                                                                                                                                     | Off                           | [claude-agent-provider.md](claude-agent-provider.md)                                                                         |
| Have the agent write a plan as a checklist that you can look at before it starts                                                                                                                            | Off                           | [todolist.md](todolist.md)                                                                                                   |
| Hand work to [other agents](glossary.md#subagent-and-child-session)                                                                                                                                         | Off                           | [subagent.md](subagent.md)                                                                                                   |
| Run a written procedure as a [skill](glossary.md#skill), or send a saved prompt with one command                                                                                                            | On                            | [skills.md](skills.md)                                                                                                       |
| Connect outside tool servers ([MCP](glossary.md#mcp)), and let the model script several tools at once ([codemode](glossary.md#codemode))                                                                    | Off                           | [mcp.md](mcp.md), [codemode.md](codemode.md)                                                                                 |
| Add your own scripts as [tools](glossary.md#tool)                                                                                                                                                           | Off                           | [custom-tools.md](custom-tools.md)                                                                                           |
| Install [pi packages](glossary.md#pi-package) ([extensions](glossary.md#extension), [skills](glossary.md#skill), [prompt templates](glossary.md#prompt-template))                                           | On                            | [packages.md](packages.md)                                                                                                   |
| Keep [projects](glossary.md#taskflow-and-project) and tasks, see them on a kanban board, and choose a [mode and a role](glossary.md#mode-and-role) for a [turn](glossary.md#turn)                           | Off                           | [taskflow.md](taskflow.md), [kanban.md](kanban.md), [role-mode.md](role-mode.md)                                             |
| Tell the agent [facts about this machine](glossary.md#environment-facts), and give one model its own instructions                                                                                           | On / needs files you write    | [env-preamble.md](env-preamble.md), [model-prompts.md](model-prompts.md)                                                     |
| Give the agent standing instructions in files: [`AGENTS.md`](glossary.md#agentsmd-and-context-files), `AGENTS.md` per folder, and rules for some files                                                      | `AGENTS.md` on / the rest off | [context-files.md](context-files.md)                                                                                         |
| Carry on by itself after a usage limit resets                                                                                                                                                               | Off                           | [usage-limit-resume.md](usage-limit-resume.md)                                                                               |
| Keep a [knowledge base](glossary.md#knowledge-base-wiki) of pages that the agent searches before it answers                                                                                                 | Off                           | [llm-wiki.md](llm-wiki.md)                                                                                                   |
| Limit what the agent can touch, and check risky commands first                                                                                                                                              | Mostly off                    | [security.md](security.md), [security-shell-review.md](security-shell-review.md), [setup.md](setup.md)                       |
| Use the chat in a web browser, or let team members use it                                                                                                                                                   | Off                           | [browser-access.md](browser-access.md), [security-browser-access.md](security-browser-access.md), [web-host.md](web-host.md) |

## I want to…

| I want to                                                                                      | Read                                                                   |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Install Pi Studio and send my first message                                                    | [getting-started.md](getting-started.md)                               |
| Sign in to a provider such as Anthropic, OpenAI, GitHub Copilot or Google, or enter an API key | [authentication.md](authentication.md)                                 |
| Use a model on my own PC (Ollama, LM Studio, vLLM, llama.cpp)                                  | [providers.md](providers.md)                                           |
| Change the model, or how much it thinks                                                        | [chat.md](chat.md#choosing-a-model), [chat.md](chat.md#thinking-level) |
| Attach files, add to an answer that is still running, or copy results                          | [chat.md](chat.md)                                                     |
| Find out what a button, a row or a number on the chat screen means                             | [chat-screen.md](chat-screen.md)                                       |
| Continue, fork or clean up past conversations                                                  | [sessions.md](sessions.md)                                             |
| Undo what the agent changed                                                                    | [checkpoint.md](checkpoint.md)                                         |
| Have the agent plan first, and run the plan only when I agree                                  | [todolist.md](todolist.md)                                             |
| Hand work to another agent                                                                     | [subagent.md](subagent.md)                                             |
| Write instructions that the agent must follow (`AGENTS.md`, rules)                             | [context-files.md](context-files.md)                                   |
| Turn my own procedure into a skill, or save a prompt I use often                               | [skills.md](skills.md)                                                 |
| Limit what the agent can touch, or stop dangerous commands                                     | [security.md](security.md), [setup.md](setup.md)                       |
| Choose how shell commands are judged, and which model judges them                              | [security-shell-review.md](security-shell-review.md)                   |
| Connect outside tools (MCP servers)                                                            | [mcp.md](mcp.md)                                                       |
| Keep a knowledge base that the agent can search                                                | [llm-wiki.md](llm-wiki.md)                                             |
| Manage projects and tasks                                                                      | [taskflow.md](taskflow.md), [kanban.md](kanban.md)                     |
| Use the chat in a browser, or let team members use it                                          | [browser-access.md](browser-access.md)                                 |
| Know what a browser I let in can do, and what a team member's session may read, write and run  | [security-browser-access.md](security-browser-access.md)               |
| Look up a word I do not know                                                                   | [glossary.md](glossary.md)                                             |
| Find out what is on by default and which tools the model can call                              | [defaults-and-tools.md](defaults-and-tools.md)                         |
| Change a setting                                                                               | [settings.md](settings.md)                                             |
| Fix something that does not work                                                               | [troubleshooting.md](troubleshooting.md)                               |

## Guides

### Use the chat

- [chat.md](chat.md) — send messages, add to a running answer, attach files, use commands, copy and search, keyboard shortcuts.
- [chat-screen.md](chat-screen.md) — the parts of the chat screen: tabs, timeline, toolbar, status bar, overlays; what each shows and when.
- [sessions.md](sessions.md) — start, resume, fork, import, export and [compact](glossary.md#compaction) [sessions](glossary.md#session); the Session Dashboard.
- [checkpoint.md](checkpoint.md) — save the state of your working tree and restore it.
- [todolist.md](todolist.md) — the agent's checklist, and approving a plan before it runs.

### Connect models

- [authentication.md](authentication.md) — the `/auth` panel: what each badge means, API keys, OAuth sign-in, where credentials are stored.
- [providers.md](providers.md) — the `/providers` panel: add a model server, edit [`models.json`](glossary.md#pis-configuration-files) without hand-editing JSON; the built-in llama.cpp provider.
- [claude-agent-provider.md](claude-agent-provider.md) — use Claude through the Claude Agent SDK.
- [model-prompts.md](model-prompts.md) — instructions that are added only while a given provider or model is selected.

### Let the agent do more

- [subagent.md](subagent.md) — hand tasks to subagents that work in separate sessions.
- [mcp.md](mcp.md) — connect MCP servers and give their tools to the model.
- [codemode.md](codemode.md) — let the model write a script that calls tools.
- [skills.md](skills.md) — skills and prompt templates: where to put them, how to run them, and skills that run in their own session.
- [custom-tools.md](custom-tools.md) — register scripts and programs you already have as tools.
- [packages.md](packages.md) — install, list, remove and update pi packages.
- [context-files.md](context-files.md) — `AGENTS.md`, `AGENTS.md` in subfolders, and the rules directory.
- [env-preamble.md](env-preamble.md) — the facts about your machine that Pi Studio tells the model, and how to change or stop them.
- [llm-wiki.md](llm-wiki.md) — a knowledge base of Markdown pages that the agent searches: create it, ask it, browse it.
- [taskflow.md](taskflow.md) — keep projects and tasks in files and give the agent the context of the one you work on.
- [kanban.md](kanban.md) — the task board for [taskflow](glossary.md#taskflow-and-project) projects.
- [role-mode.md](role-mode.md) — choose a mode and a role for a turn.
- [usage-limit-resume.md](usage-limit-resume.md) — resume by itself after a usage limit resets.

### Keep it safe

- [setup.md](setup.md) — `Pi: Setup`, a guided pass over the guards and the other choices, with a diff and a confirmation before anything is written.
- [security.md](security.md) — [Project Trust](glossary.md#project-trust), [Workspace Sandbox](glossary.md#workspace-sandbox-and-allowed-paths), [Permission Gate](glossary.md#permission-gate), [Protected Paths](glossary.md#protected-paths) and the other safety features.
- [security-shell-review.md](security-shell-review.md) — the detail of [Shell Review](glossary.md#shell-review): how its two engines differ, what they share, which model to use and the limits.

### Use it in a browser

- [browser-access.md](browser-access.md) — [Power access](glossary.md#power-access) (you, in a browser) and [Restricted access](glossary.md#restricted-access) (team members, through your [Caddy](glossary.md#caddy) and sign-in).
- [security-browser-access.md](security-browser-access.md) — the safety of Browser Access: how the keys work, what a signed-in browser can do, what [Restricted access](glossary.md#restricted-access) limits, and what its audit records.
- [web-host.md](web-host.md) — the separate web host, which shows the chat in a browser without VS Code.

## Reference

- [settings.md](settings.md) — all `pi.*` settings and the settings panel.
- [defaults-and-tools.md](defaults-and-tools.md) — what is on by default, and the tools the model can call.
- [cli-differences.md](cli-differences.md) — how Pi Studio's commands differ from the pi CLI.
- [glossary.md](glossary.md) — the words this manual uses.

## Help

- [troubleshooting.md](troubleshooting.md) — where to find the logs, and what to do when something does not work.
