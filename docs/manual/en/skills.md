# Skills and prompt templates

> 日本語版: [ja/skills.md](../ja/skills.md)

A skill is a written procedure that the agent can follow, and a prompt template is a piece of text you send with one command. Both are plain Markdown files. This page shows where to put them, how to run them, and how to make a skill run in a session of its own.

## What a skill is

A skill is a folder with a `SKILL.md` file. The file starts with a short header (the frontmatter) and then the steps:

```markdown
---
name: release-notes
description: Write release notes from the commits since the last tag
---

1. Run `git describe --tags --abbrev=0` to find the last tag.
2. List the commits since that tag with `git log <tag>..HEAD --oneline`.
3. Group them into Added, Changed and Fixed, and write the notes.
```

- `description` is required (up to 1024 characters). The agent sees every skill's name and description, and reads the whole `SKILL.md` only when a task matches. Write the description as "what it does and when to use it".
- `name` uses lowercase letters, digits and single hyphens (up to 64 characters). Without a `name`, the folder name is used.
- A skill with a missing or empty `description` is not loaded; a bad `name` loads with a warning.

## Where skills come from

| Place                                                               | Scope                                                                                                                                              |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `~/.pi/agent/skills/<skill>/SKILL.md`                               | You, in every workspace (the folder follows `PI_CODING_AGENT_DIR`)                                                                                 |
| `<workspace>/.pi/skills/<skill>/SKILL.md`                           | This workspace. Read only when the workspace is trusted ([Project Trust](security.md#project-trust-piprojecttrustrequireexplicittrust-default-on)) |
| A [pi package](packages.md) that carries skills                     | Wherever the package is installed                                                                                                                  |
| [Skills that come with Pi Studio](#skills-that-come-with-pi-studio) | Offered by Pi Studio itself                                                                                                                        |

Subfolders are searched, and a folder that holds a `SKILL.md` is one skill. When two skills have the same name, the first one found is used and the other one is reported as a collision. Reload with `/reload` after you add a skill.

## Run a skill

- **Type its name.** `/release-notes` runs it, and `/skill:release-notes` is the explicit form of the same thing. Anything you type after the name goes to the agent with the skill.
- **Pick it from the command menu.** Type `/` and choose it. Skills are listed in the menu while `pi.enableSkillCommands` is on (the default). Turning it off only hides them from the menu; typing `/<name>` still runs the skill.
- **Let the agent choose.** The agent reads a skill by itself when your task matches its description.

## Prompt templates

A prompt template is a Markdown file whose text is sent when you type `/<name>`. Put it in `~/.pi/agent/prompts/` (every workspace) or `<workspace>/.pi/prompts/` (this workspace, trusted only). The file name is the command: `review.md` gives `/review`.

```markdown
---
description: Review a file for bugs
argument-hint: <file>
---

Review $1 for bugs. List each problem with its line, then a fix.
```

`/review src/app.ts` sends "Review src/app.ts for bugs. …". Inside the text, `$1`, `$2` are the arguments (quote one that contains spaces), `$@` or `$ARGUMENTS` are all of them, and `${1:-default}` gives a default when an argument is missing. Without a `description`, the first line of the file is shown in the menu.

## Skills that run in their own session (context: fork)

A skill with `context: fork` in its header runs in a separate session, like a subagent, and sends only its result back. The long work stays out of your conversation. It is off by default.

**Turn it on.** Set `pi.skillFork.enabled` to `true` and run `/reload`. Skills in your own skills folder fork and may run shell commands; skills in a workspace's `.pi/skills/` fork only when the workspace is trusted.

**Write one.**

```markdown
---
name: summarize-changes
description: Summarize the uncommitted changes of this repository
context: fork
effort: basic
allowed-tools: read, grep, bash
---

Run `git status --short` and `git diff --stat`, then summarize what changed in five bullet points.
```

Run it with `/summarize-changes` (or `/skill:summarize-changes`). The skill runs in a new session and its output comes back as the answer. The same happens when the agent itself reads the `SKILL.md` of a fork skill: it receives the child’s result instead of the skill text.

The header keys that matter for a fork:

| Key                                 | What it does                                                                                                                                                                     |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context: fork`                     | Required. Makes the skill run in its own session                                                                                                                                 |
| `agent`                             | The name of an [agent definition](subagent.md#agent-definitions) that supplies the system prompt and defaults                                                                    |
| `model`                             | A model, or a list tried in order                                                                                                                                                |
| `effort`                            | `basic`, `pro` or `ultra`: the model and thinking level you set for that difficulty ([subagent.md](subagent.md#task-difficulty-model-configuration)). Used when `model` is empty |
| `allowed-tools`, `disallowed-tools` | The tools the child may (or may not) use. Leave `allowed-tools` out and the child gets every tool it can call. Claude Code's spelling is accepted                                |
| `extensions`                        | Which extension packages load into the child                                                                                                                                     |
| `arguments`                         | Names for the arguments you type after the command; each becomes `$name` in the text                                                                                             |
| `shell`                             | `bash` (the default) or `powershell`, for `` !`command` `` lines                                                                                                                 |

A line such as `` !`git status --short` `` in the text of a fork skill is run, and its output replaces the line before the child starts. A skill from an untrusted place gets `[shell injection skipped: untrusted source]` in its place instead. The child's work counts in the session's usage ([subagent.md](subagent.md#stop-confirmation-and-results)), and the limits of a delegation (`pi.childSession.timeoutSeconds`) apply to it.

## Skills that come with Pi Studio

| Skill                                                    | What it is for                                                                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `pi-studio-env`                                          | Writes and checks the environment block of `AGENTS.md`, and installs rule templates ([env-preamble.md](env-preamble.md)) |
| `pi-studio-caddy`                                        | Helps with the Caddy setup of Browser Access ([browser-access.md](browser-access.md#set-up-caddy))                       |
| `wiki-init`, `wiki-query`, `wiki-view`, `wiki-view-stop` | The knowledge base, with `pi.llmWiki.enabled` ([llm-wiki.md](llm-wiki.md))                                               |
| `progress`, `pj-rules`                                   | Project progress and project rules, with `pi.taskflow.enabled` ([taskflow.md](taskflow.md))                              |

## See also

- [subagent.md](subagent.md): the child sessions that a fork skill uses
- [packages.md](packages.md): installing skills and prompt templates as packages
- [chat.md](chat.md#slash-commands): all the slash commands
- [custom-tools.md](custom-tools.md): when you need a script the model can call, not a procedure it follows
