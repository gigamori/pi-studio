# Environment facts

> 日本語版: [ja/env-preamble.md](../ja/env-preamble.md)

Pi Studio tells the model about the machine it runs on, instead of leaving the model to guess from training-data defaults: which bash it has, how to write paths for it, how to read the clock. A model that guesses wrong runs a bash command, sees it fail, and tries again.

- **What it does.** A short text of facts about this machine is added to the system prompt of every session, child sessions included, and a one-line current-time message goes with every turn.
- **On or off.** Always on. There is no VS Code setting, and it does not depend on the [Workspace Sandbox](security.md#workspace-sandbox-piworkspacesandboxenabled-default-off). It exists only in Pi Studio, not in the pi CLI.
- **Change it.** Write a `<pi-studio-env id="env">` block in `AGENTS.md`: with text it replaces the default text, and empty it switches the facts off. The `pi-studio-env` skill writes and checks that block for you ([The `pi-studio-env` skill](#the-pi-studio-env-skill)).
- **See it work.** Ask the agent: "What do you know about this machine from your instructions: the OS, the shell, how to write paths?" It answers from the facts it was given.

Line endings are not one of these facts. Pi Studio keeps the line endings of the files the model touches by looking at those files; see [Line endings of files the model touches](defaults-and-tools.md#line-endings-of-files-the-model-touches). The skill also installs rule templates for `AGENTS.md` ([Rule templates for `AGENTS.md`](context-files.md#rule-templates-for-agentsmd)).

## What the model is told by default

With no environment block anywhere in the system prompt, Pi Studio appends a text built from what it observes on this machine:

- **OS** — Windows, macOS or Linux.
- **Bash paths** (Windows only) — which bash actually resolved for this session (Git Bash/MSYS, WSL or Cygwin) and how absolute paths must be written for it, so a WSL session is not steered by MSYS-shaped advice.
- **Time** — an instruction to copy the injected timestamp instead of computing today's date, and to write fresh timestamps as offset-aware ISO8601.
- **Machine facts** — whether the file system is case-sensitive (probed on the volume of the agent config directory, `~/.pi/agent/`); and, on Windows, that `chmod` has no effect.

For example, on a Windows machine with Git Bash the text reads (abridged):

```
## platform
OS: Windows.

## bash command paths
bash is Git Bash/MSYS: absolute paths in bash commands must lead with a drive letter (/c/...); ...

## current time
Copy the value of an injected "[env] current time: <ISO8601>" line verbatim whenever you need the current date or time; never compute it yourself. ...

## machine facts
- The filesystem is case-insensitive (probed on the volume of the agent config directory): paths that differ only in case name the same file.
- `chmod` has no effect; new files are mode 755 regardless of umask, so it cannot gate script execution.
```

A fact that could not be observed (the probe did not answer) is left out, line by line; nothing is guessed. The console code page is not in the default text, because reading it starts PowerShell. Only the skill writes it.

The current time itself is a short message added to the conversation on every turn, `[env] current time: <ISO8601>`. It is saved with the session and not shown in the chat. A turn that an extension starts with its own message while the session is idle (for example after **Execute now** in the todolist picker, or when a skill-fork result comes back) gets the facts in the system prompt but no time message.

The facts are read once per working directory and reused by later sessions and by child sessions in the same VS Code window. A read in which a probe did not answer is not kept, so the next session reads again.

## Replace it or stop it with a `<pi-studio-env>` block

Pi Studio looks in the assembled system prompt for an environment block, and what it adds depends on what it finds. An environment block is a `<pi-studio-env>` block with no `id`, or with exactly `id="env"`; `generate` and `install` write the second form. A block with any other `id` is a [rule template](context-files.md#rule-templates-for-agentsmd) and does not count here:

| The system prompt has                                                  | Default text | Current time | Other                                                                                                                                                 |
| ---------------------------------------------------------------------- | ------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| no environment block                                                   | added        | added        | —                                                                                                                                                     |
| an environment block with text                                         | not added    | added        | On Windows, one `[env] <bash line>` is added if your block does not contain, word for word, the bash line for the shell that resolved in this session |
| an empty environment block, `<pi-studio-env id="env"></pi-studio-env>` | not added    | not added    | Nothing at all is added                                                                                                                               |

- An empty environment block is the only way to switch it off. Whitespace between the tags still counts as empty. Write it as `<pi-studio-env id="env"></pi-studio-env>`. `<pi-studio-env></pi-studio-env>`, without an `id`, is read as the same block and stops it the same way. An empty block whose `id` is spelled any other way, such as `id='env'`, is a rule template and stops nothing.
- An environment block with text replaces the default text with yours. Edit it freely; deleting the time paragraph does not stop the time message. The extra bash line exists so that a block written for Git Bash does not mislead a session that resolved to WSL.
- An environment block that is never closed counts as a block with text. So does the self-closing `<pi-studio-env/>`: it stops the default text but not the time. To stop both, write the empty block.

### Where to put it

Put it in your global `~/.pi/agent/AGENTS.md`. Any text that is part of the system prompt pi assembles is seen: the context files (`AGENTS.md`, `CLAUDE.md`), `SYSTEM.md` and `APPEND_SYSTEM.md`. Text that another extension adds after that is not seen. A block in a `.pi/rules/*.md` or `.claude/rules/*.md` rule (Rules Directory), or in text added by taskflow or Role Mode, has no effect; see [Troubleshooting](#a-pi-studio-env-block-in-a-rules-directory-file-has-no-effect-and-the-default-text-still-arrives).

pi reads `AGENTS.md` from the agent directory and from every folder from the working directory up to the file system root, and adds them all. In one folder it reads one file only, the first that exists of `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md` and `CLAUDE.MD`. So in a folder that has an `AGENTS.override.md`, that folder's `AGENTS.md` is not read at all, and a block in it never takes effect.

### What counts as a block

- Only an opening tag at the very start of a line counts. A mention inside a sentence, in inline code or on an indented line does not. A tag at the start of a line inside a code fence does count, so an example of the block in a fenced code block in `AGENTS.md` is taken as your block.
- A block runs from the opening tag to the first `</pi-studio-env>` after it, whatever its kind. A block that is never closed runs to the end of the prompt and takes in every opening tag after it. An unclosed rule template therefore hides an environment block that comes after it: that block is not counted.
- Pi Studio reads one attribute of the opening tag, `id`; other attributes are ignored. A block with no `id`, or with exactly `id="env"` (double quotes, no spaces around `=`), is an environment block. A block with any other `id` is a rule template: `id='env'`, `id = "env"`, `id=env`, `id="ENV"`, `id=""` and `id="worktree"` all are.
- With several environment blocks (for example one in the global file and one in a project's file), one environment block with text is enough for the whole prompt to count as "a block with text". Only when every environment block is empty is it empty. A project's empty environment block therefore cannot switch off the text of your global block.
- Only environment blocks are counted. A prompt that holds rule templates but no environment block counts as having no block: the default text and the time are added. The text of a rule template is not looked at when Pi Studio decides whether to add the bash line.
- The old tag `<env-preamble>` is not recognised. If it is still in your `APPEND_SYSTEM.md`, its text is just text: the default text arrives as well, so the same facts reach the model twice. Delete the old block, or replace it with an environment block.

## The `pi-studio-env` skill

The skill generates the environment block from what it observes on this machine, writes it into `AGENTS.md` after you have seen the change, and checks whether a block you wrote has gone stale. Ask the agent in plain words, for example "generate the pi-studio-env block for my global AGENTS.md" or "check whether my pi-studio-env block is out of date". It is offered in the main session when the extension's bundled script is present, and not to child sessions.

- **`generate [global|project]`** prints an environment block (`global` is the default). The two print the same facts, including the console code page on Windows; they differ only in where `install` writes it.
- **`install [global|project]`** adds the block to the context file pi reads in that folder (the agent directory for `global`, the working folder for `project`), or replaces the environment block already in it. The first run writes nothing: it prints the change as a diff with a `Plan digest`, the agent shows you the diff and asks, and only after you agree does it run again with `--yes <digest>`, which writes. If the file or the facts changed in between, the command prints `REFUSED` and writes nothing, and you start again. Replacing drops your edits to the generated text; to keep them, use `check`. `install project` warns you first: the block holds facts about this machine and goes into a file that is usually tracked.
- **`check`** compares every environment block in the context files pi reads with one freshly generated for its place, and reports each as `up to date`, `differs from the freshly generated text`, an empty block (it stops the facts, as written), or a block with no closing tag. It lists the lines that exist only on one side. It cannot tell a line you changed on purpose from a line that went stale: the agent reads the differences and proposes a rewrite, and you see the diff before anything is written.

The skill also lists and installs rule templates ([Rule templates for `AGENTS.md`](context-files.md#rule-templates-for-agentsmd)). What `install` refuses to write, how `check` words each result, and its warnings are in [env-preamble-template.md](../../dev/env-preamble-template.md#pi-studio-env-スキル-install-と-check-の仕様). The generated text and how to rewrite it are in the same file.

## Not part of this

The list of allowed roots that the Workspace Sandbox shows the model belongs to the sandbox and is only present while it is on; see [security.md](security.md#allowed-roots-shown-to-the-model).

## Troubleshooting

### A `<pi-studio-env>` block in a Rules Directory file has no effect, and the default text still arrives

**Symptom**: you put a `<pi-studio-env>` block in a `.pi/rules/*.md` or `.claude/rules/*.md` file, or in other text that an extension adds to the system prompt, and the model still gets the default text. A block with text arrives in addition to the default text, so the same facts come twice. An empty block does not stop anything.

**Cause**: Pi Studio looks for the block in the system prompt as it stands when its own step runs. That is the text pi has assembled: the context files (`AGENTS.md`, `CLAUDE.md`), `SYSTEM.md` and `APPEND_SYSTEM.md`. What Rules Directory, taskflow or Role Mode append after that step is not looked at, and a block there is only text.

**What to do**: move the block to `~/.pi/agent/AGENTS.md` (or to an `AGENTS.md` that pi reads in the project). See [Where to put it](#where-to-put-it).
