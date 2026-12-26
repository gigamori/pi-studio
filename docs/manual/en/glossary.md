# Glossary

> 日本語版: [ja/glossary.md](../ja/glossary.md)

Short definitions of the words this manual uses, grouped by topic. The first time a page uses one of them it links here, and each entry points to the page that explains it in full.

## Chat and sessions

### Session

One conversation with the agent. Pi Studio saves it as a file ([JSONL](#jsonl)), so you can close it and carry on later. More: [sessions.md](sessions.md).

### Tab

An open session in the chat panel. The tabs sit in a row above the timeline; a tab you have not named is called `Session 1`, `Session 2` and so on. More: [chat-screen.md](chat-screen.md#tabs).

### Turn

One message of yours together with the agent's whole reply to it, including the tools it used while it worked. **Copy turn** copies one, and a mode or role applies to one. More: [chat.md](chat.md#copying-conversation-content).

### Session tree and branch

Editing a message and sending it again, or forking, does not overwrite the earlier conversation: it starts a new branch from that point. The session tree shows every branch of a session, and `/tree` opens it. More: [sessions.md](sessions.md#session-commands).

### Fork

Starting a new session that begins with a copy of the conversation up to a message you pick, with `/fork` or the Fork button on a message. More: [sessions.md](sessions.md#session-commands).

### Compaction

When a conversation gets close to the model's [context window](#context-window), older messages are replaced by a summary so the conversation can go on. It runs by itself when needed, and `/compact` runs it on demand. More: [sessions.md](sessions.md#after-compact--what-the-timeline-shows).

### Handoff

Starting a new session from a summary prompt that the model writes from the old conversation (`/handoff <goal>`), instead of from a copy of it. More: [sessions.md](sessions.md#hand-off-to-a-new-session-handoff).

### Side question

A quick question asked with `/btw` that sees the whole conversation but is not added to it unless you choose to keep it. More: [sessions.md](sessions.md#side-questions-btw).

### Label

A short name you give to an entry of the session tree (`Shift+L` in `/tree`). It shows as `[label]`, and the **Labeled** filter and the search find it. More: [sessions.md](sessions.md#session-tree-tree).

### Steer and follow-up

Two ways to send a message while the agent is still working. A steer reaches the agent after its current step; a follow-up waits until the agent has finished everything it was doing. More: [chat.md](chat.md#sending-input-while-the-agent-is-streaming-steer--follow-up).

### Tool card

The box in the timeline for each [tool](#tool) the agent uses. It shows a spinner while the tool runs and the tool's output when it finishes. More: [chat-screen.md](chat-screen.md#the-timeline).

### Thinking block

The line `Thinking...` at the start of a reply, which opens to the text of the model's reasoning when you click it. `pi.hideThinkingBlock` hides these blocks. More: [chat-screen.md](chat-screen.md#the-timeline).

### Status dot

The colored ● before a tab's name that shows what the session is doing: orange when it waits for you, green when it runs, gray when it waits to resume by itself, red when it stopped with an error. More: [chat-screen.md](chat-screen.md#status-dots-of-sessions).

### Overlay

A list or a dialog that Pi Studio opens on top of the chat, such as the model selector, a confirmation or a text input. More: [chat-screen.md](chat-screen.md#overlays).

### Slash command

An input that starts with `/`, such as `/new` or `/model`. Type `/` to see the menu. Some commands are built in; extensions, skills and prompt templates add others. More: [chat.md](chat.md#command-menu).

### JSONL

A file format with one JSON record on each line. A session is saved as a JSONL file, and `/import` reads one. More: [sessions.md](sessions.md#importing-a-session).

## Models and providers

### Provider

A service or server that supplies models: Anthropic, OpenAI, or a model server on your own PC, for example. The model picker groups models by provider. More: [authentication.md](authentication.md), [providers.md](providers.md).

### API key and OAuth

Two ways to sign in to a [provider](#provider). An API key is a secret string that you paste in. OAuth is a sign-in in your browser, which lets you use a subscription you already have with the providers that offer it. More: [authentication.md](authentication.md).

### Thinking level

How much the model reasons before it replies: `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Each model offers only the levels it supports. More: [chat.md](chat.md#thinking-level).

### Context window

The amount of text a model can take in at once: the conversation, files and tool results together, counted in tokens (small pieces of text, about a short word each). The meter in the status bar of the chat shows how much of it is in use. More: [chat-screen.md](chat-screen.md#the-status-bar-of-the-chat).

### Prompt cache and cache warming

Many providers keep the unchanged beginning of a conversation in a cache for a short time, so that sending it again is cheaper. Cache warming refreshes that cache on a schedule; each refresh is a billed request. More: [settings.md](settings.md#cache-warming).

### Pi's configuration files

`auth.json` holds your credentials, `models.json` holds provider and model definitions, and `settings.json` holds pi's settings. They live in the [agent directory](#agent-directory) and are shared with the pi command-line tool. More: [authentication.md](authentication.md#where-credentials-are-stored), [providers.md](providers.md), [settings.md](settings.md).

## Agent features

### Agent

The AI that works on your request. It reads your message, decides which [tools](#tool) to call, and answers. More: [chat.md](chat.md).

### Tool

A function the agent can call: reading a file, editing a file, running a shell command, searching. Extensions, MCP servers and your own scripts add more. More: [defaults-and-tools.md](defaults-and-tools.md#tools-the-model-can-call), [custom-tools.md](custom-tools.md), [mcp.md](mcp.md).

### Subagent and child session

A subagent is a helper that the agent hands part of the work to. It works in a separate session of its own, a child session, and returns a result. Off by default. More: [subagent.md](subagent.md).

### Skill

A folder with a `SKILL.md` file that describes a procedure. You run it with `/<name>` or `/skill:<name>`, and the agent can load it when the task calls for it. More: [skills.md](skills.md).

### Prompt template

A Markdown file that holds a piece of prompt text. Typing `/<name>` with any arguments sends that text, filled in, as your message. More: [skills.md](skills.md#prompt-templates).

### Frontmatter

The block between two `---` lines at the top of a Markdown file. Skills, agent definitions, rules and prompt templates use it to say what the file is and when it applies. More: [skills.md](skills.md#what-a-skill-is).

### Extension

Code that adds features to pi: tools, commands, screens. Pi Studio provides many of its features as extensions, and a `pi.*` setting turns each on or off. More: [defaults-and-tools.md](defaults-and-tools.md), [settings.md](settings.md#extensions).

### Pi package

A bundle of extensions, skills, prompt templates and themes that you install from npm or git. More: [packages.md](packages.md).

### MCP

Model Context Protocol, a standard way to connect outside tool servers to an AI agent. Off by default. More: [mcp.md](mcp.md).

### Exposure

How the tools of an MCP server are shown to the model: `direct`, `deferred`, `codemode` or `hidden`. More: [mcp.md](mcp.md#terms-on-this-page).

### Codemode

The model writes a short JavaScript program that calls several tools, instead of calling them one at a time. Off by default. More: [codemode.md](codemode.md).

### Mode and role

A mode tells the agent how to work during your next turn, and a role says which part it plays. You write them as `mode:<name>` and `role:<value>` at the start of a message, or choose them in the row above the input. Off by default. More: [role-mode.md](role-mode.md).

### AGENTS.md and context files

`AGENTS.md` (or `CLAUDE.md`) is a file in a folder that holds instructions for the agent. The files of the working directory and its parent folders are read into the agent's instructions. A folder below the working directory can have its own `AGENTS.md` (nested `AGENTS.md`, off by default). More: [context-files.md](context-files.md).

### Rules directory

Markdown rule files in `.pi/rules/` of a project. A rule with no `globs`, `paths` or `description` in its frontmatter is always added to the agent's instructions; the others are added when they apply. Off by default. More: [context-files.md](context-files.md#rules-directory-pirules-and-clauderules).

### Environment facts

A short note that Pi Studio adds to the instructions of every session about the machine it runs on: which bash it has, how to write paths, how to read the clock. More: [env-preamble.md](env-preamble.md).

### System prompt

The standing instructions the model receives before your messages: pi's own text, your `AGENTS.md`, rules, the environment facts and more. More: [context-files.md](context-files.md), [model-prompts.md](model-prompts.md).

### Todolist

A checklist that the agent writes with the `todo_write` tool. It shows progress, and lets you look at a plan before the agent carries it out. Off by default. More: [todolist.md](todolist.md).

### Knowledge base (wiki)

A set of linked Markdown pages that the llm-wiki extension builds and the agent searches to answer questions. Off by default. More: [llm-wiki.md](llm-wiki.md).

## Projects and files

### Workspace

The folder, or folders, you have open in VS Code. The agent works in it.

### Primary root

In a window with several folders open, the folder that is the agent's working directory for a session. You pick it when the session starts. More: [security.md](security.md#workspace-modes-single--multi-root--no-folder).

### Agent directory

The folder where pi keeps its settings, credentials and sessions: `~/.pi/agent` unless the environment variable `PI_CODING_AGENT_DIR` points elsewhere. More: [setup.md](setup.md).

### Taskflow and project

Taskflow keeps your work as projects and tasks in files under `_projects/` in your folder. A project is one such unit of work; writing `pj:<name>` at the start of a message gives the agent that project's context. Off by default. More: [taskflow.md](taskflow.md), [kanban.md](kanban.md).

### Task

One piece of work in a taskflow project: a Markdown file under `_projects/<project>/tasks/` whose folder (`0_todo`, `1_in_progress` or `2_done`) is its status. Each task keeps a log of the sessions that worked on it. More: [taskflow.md](taskflow.md#set-up-your-first-project).

### Router

A short helper agent that taskflow runs in a child session: one works out what a turn is about (`project-router`), the other reads the words of a `/progress` line (`progress-router`). More: [taskflow.md](taskflow.md#how-a-project-is-picked-automatically).

### Worktree

A git worktree is a second working folder of the same repository, on its own branch. A session can be bound to one. More: [sessions.md](sessions.md#binding-a-session-to-a-git-worktree).

### Checkpoint

A snapshot of your working tree, saved in git, that you can go back to later. Off by default. More: [checkpoint.md](checkpoint.md).

### VSIX

The file format of a packaged VS Code extension (`.vsix`). More: [getting-started.md](getting-started.md#install).

### Extension host

The process in which VS Code runs its extensions. Pi Studio and pi run in it, and its log is the `Extension Host` output channel. More: [troubleshooting.md](troubleshooting.md#where-to-find-logs).

## Safety

Most of these guards are off until you turn them on; the exceptions are named below. More: [security.md](security.md).

### Guard

One safety layer, such as Project Trust or the Workspace Sandbox. Each guard limits or checks a different thing, so they add up; none replaces another. More: [security.md](security.md#overview-the-guards-and-their-defaults).

### Project Trust

The decision whether the `.pi/` folder of a workspace (settings, extensions, skills, prompts and more) may be loaded. Until you trust the workspace with `/trust`, none of it is. On by default. More: [security.md](security.md#project-trust-piprojecttrustrequireexplicittrust-default-on).

### Shell Guard

On Windows, it blocks a `bash.exe` that is not Git Bash, because the other guards are built for Git Bash. On by default. More: [security.md](security.md#shell-guard-pishellguardnongitbash-default-block-windows-only).

### MSYS

The runtime that Git Bash is built on. It writes Windows paths its own way, for example `/c/work` for `C:\work`. Shell Guard accepts only a `bash` built on it. More: [security.md](security.md#shell-guard-pishellguardnongitbash-default-block-windows-only).

### Workspace Sandbox and allowed paths

The Workspace Sandbox limits the agent's file tools to the workspace folders plus the paths you allow, which are the allowed paths. Off by default. More: [security.md](security.md#workspace-sandbox-piworkspacesandboxenabled-default-off).

### Access rules

A `.pi/access-rules.yaml` file with a rule for each path: no access, read-only or writable. A change to the rules takes effect only after you approve it. More: [security.md](security.md#access-rules).

### Shell Review

A check of every shell command before it runs. An engine (`llm` or `decider`) judges the command and returns a verdict: ok, irreversible or undetermined. A risky command asks you first. Off by default. More: [security.md](security.md#shell-review-piworkspacesandboxshellreview-default-off); the detail is in [security-shell-review.md](security-shell-review.md).

### Engine and verdict

The engine is what judges a shell command in Shell Review: `llm` (a chat model) or `decider` (a decision model). The verdict is the answer of the `llm` engine: `ok`, `irreversible` (you could not get back to the state you were in before) or `undetermined` (what the command does is not known from its text). More: [security-shell-review.md](security-shell-review.md#how-the-two-engines-compare).

### Decider and decision model

A decision model is a classifier on a server that you start; it answers a fixed set of yes/no questions. The decider is the Shell Review engine that uses one. More: [security-shell-review.md](security-shell-review.md#engine-decider-a-decision-model).

### Effect question and path question

The decider asks eight fixed yes/no questions about a command. Five ask what the command does (an effect question), three ask where it reaches (a path question). More: [security-shell-review.md](security-shell-review.md#how-the-decider-judges).

### Command parser

Pi Studio reads the text of a `bash` command with a parser next to the engine. It checks the paths in fixed positions and can only make the outcome stricter. More: [security-shell-review.md](security-shell-review.md#the-command-parser-reads-bash-commands-too).

### Permission Gate

A confirmation before the agent runs a dangerous command such as `rm -rf` or `sudo`. Off by default. More: [security.md](security.md#permission-gate-pipermissiongateenabled-default-off).

### Protected Paths

A block on writes to `.env`, `.git/` and `node_modules/`. Off by default. More: [security.md](security.md#protected-paths-piprotectedpathsenabled-default-off).

### Shell Timeout

A limit on how long a bash or PowerShell call may run. Off by default; `pi.shellTimeout.seconds` sets the limit. More: [security.md](security.md#shell-timeout-pishelltimeoutenabled-default-off).

### Fail closed

When a check cannot reach a decision, for example because the judge fails to answer, the action is blocked instead of allowed.

## Browser Access

### Browser Access

Using the chat in a web browser instead of the VS Code panel. It has two modes, Power access and Restricted access. More: [browser-access.md](browser-access.md).

### Power access

You, the owner of this PC, use the chat of a VS Code window from a browser, on this PC or on another device. It can do what the chat in VS Code can do. Off by default. More: [browser-access.md](browser-access.md#power-access-and-restricted-access).

### Restricted access

Team members use the agent of a workspace with limited rights, through your Caddy and sign-in. More: [browser-access.md](browser-access.md#restricted-access).

### Caddy

A web server that provides HTTPS and sign-in in front of Browser Access. You need it to use Browser Access from another device. More: [browser-access.md](browser-access.md#set-up-caddy).

### Origin

The address a browser uses to reach a server: scheme, host and port, for example `https://host:port`. More: [browser-access.md](browser-access.md#use-it-from-another-device).

### One-time URL and access key

A one-time URL signs a browser in; it works once, and only within 60 seconds. The access key is the secret part of a Power access URL, after `#k=`. Do not hand either to anyone you would not give full access to your chat. More: [browser-access.md](browser-access.md#sign-a-browser-in-to-power-access).

### Members' entry, front and front secret

The members' entry is the address team members use. The front is the Caddy in front of the chat server; it signs a member in. The front secret is a value that Caddy adds to its requests, so that the chat server accepts only requests that come through it. More: [browser-access.md](browser-access.md#the-members-entry).

### Read roots, scratch directory, writable paths and closed directories

In Restricted access, the read roots are the places a session may read. The scratch directory is the session's own working folder, and the writable paths are the other places you let it write. A closed directory is one that a session may neither read nor write. More: [security-browser-access.md](security-browser-access.md#what-a-session-can-read).

### Request header

A labelled line that a browser or Caddy adds to a request, for example `X-Pi-User`. Restricted access reads the headers that your Caddy adds to know who a member is. More: [security-browser-access.md](security-browser-access.md#who-may-come-in).

### Links and hard links

A link (a symlink or a junction) is a name that points to another place. A hard link is a second name for the same file. Restricted access checks a path where it really lies, because a link can lead out of a place that is allowed. More: [security-browser-access.md](security-browser-access.md#what-a-session-can-read).

### Writer and viewer

In Restricted access, one member at a time may write in a session: the writer. Anyone else who opens the session is a viewer and can only read it. More: [security-browser-access.md](security-browser-access.md#shared-history-writers-viewers-and-forks).

### Audit and hash chain

Restricted access records what members do in files with one line per operation, called the audit. Each line holds a fingerprint (a hash) of the line before it, so a line that is changed afterwards breaks the chain. More: [security-browser-access.md](security-browser-access.md#browser-access-the-audit-of-restricted-access).
