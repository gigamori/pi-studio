# AGENTS.md, rules and other context files

> 日本語版: [ja/context-files.md](../ja/context-files.md)

A context file is a text file that the agent receives at the start of a conversation, so that you do not have to repeat the same instructions. Pi Studio knows three kinds:

| Kind                                                                 | Where it lives                                                  | When the agent gets it                             | On by default                   |
| -------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------- | ------------------------------- |
| [`AGENTS.md` or `CLAUDE.md`](#agentsmd-and-claudemd)                 | The agent directory and every folder from the working folder up | Always, in the system prompt                       | Yes                             |
| [`AGENTS.md` in subfolders](#agentsmd-in-subfolders-nested-agentsmd) | Folders below the working folder                                | When the agent's work reaches that folder          | No, `pi.nestedAgentsMd.enabled` |
| [Rules directory](#rules-directory-pirules-and-clauderules)          | `.pi/rules/` and `.claude/rules/`                               | Always, on demand, or when a matching file is used | No, `pi.rulesDirectory.enabled` |

## AGENTS.md and CLAUDE.md

pi reads `AGENTS.md` from the agent directory (`~/.pi/agent/AGENTS.md`, for every project) and from every folder from the working folder up to the file system root, and adds all of them to the system prompt. In one folder it reads one file only: the first that exists of `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md` and `CLAUDE.MD`. So a folder with an `AGENTS.override.md` never has its `AGENTS.md` read, and a folder with both `AGENTS.md` and `CLAUDE.md` uses `AGENTS.md` only. This is always on and has no setting. It is the same behaviour as in the pi CLI.

To try it:

1. Create `AGENTS.md` in your workspace folder:

   ```markdown
   # Project rules

   - Run `pnpm test` before you say a change is done.
   - Never edit files under `generated/`.
   ```

2. Run `/reload` in the tab, or reload the window. `/reload` re-reads the context files.
3. Ask "Which rules apply in this project?". The agent repeats the two rules.

Keep these files short and specific: every line is sent with every request. Rules that only matter for some files belong in a [rules directory](#rules-directory-pirules-and-clauderules); rules about one subfolder belong in an [`AGENTS.md` in that subfolder](#agentsmd-in-subfolders-nested-agentsmd).

## AGENTS.md in subfolders (nested AGENTS.md)

pi loads the `AGENTS.md` of the working folder and of its parents, but not the ones in subfolders. With `pi.nestedAgentsMd.enabled` on, Pi Studio also tells the agent about the `AGENTS.md` (or `CLAUDE.md`, by the same order as above) of a subfolder as soon as its work reaches that folder.

**Turn it on.** Set `pi.nestedAgentsMd.enabled` to `true` and run `/reload`. It is off by default and independent of the rules directory.

**An example.**

```
repo/
  AGENTS.md                  (always read: it is in the working folder)
  packages/
    api/
      AGENTS.md              ("Use the http helper; never call fetch directly.")
      src/handler.ts
```

Ask "In `packages/api/src/handler.ts`, add a retry to the request." The agent reads `handler.ts`. Pi Studio then adds a hidden message to the conversation that names `packages/api/AGENTS.md` as an unread instruction file for that folder. The agent reads it and follows it.

**What you see.** If the agent tries to edit, write or run a command in a folder whose file it has not read, the call does not run. Its tool card shows `nested-agents-md: not run. Instructions that apply to this call have not been read:` followed by the paths and `Read each with the read tool. Make this call again only in a later response, after you have seen their contents.` The agent reads the files, then repeats the call. For a command, the folders it moves into with `cd` and `git -C` count.

**Children.** Subagent and skill-fork children get it too, unless their `extensions:` declaration leaves it out. A taskflow `Agent`-tool child always gets it; a `/btw` side session does not.

## Rules directory (.pi/rules and .claude/rules)

A rules directory holds many small rule files. Each rule says when it should reach the agent, so a rule about test files costs nothing in a session that never touches a test.

**Turn it on.** Set `pi.rulesDirectory.enabled` to `true` (off by default) and run `/reload`. Where the rules live:

- `<workspace>/.pi/rules/`, read only while the workspace is trusted ([Project Trust](security.md#project-trust-piprojecttrustrequireexplicittrust-default-on); `/trust`).
- `<workspace>/.claude/rules/`, read only with `pi.rulesDirectory.supportClaudeRules` on (off by default; `/reload` applies it). These files are read whatever the project's trust, as `CLAUDE.md` is: a cloned repository's `.claude/rules/` reaches the system prompt without `/trust`. A file with the same relative path in both folders counts as two rules.

Every `.md` file in the folder is a rule, subfolders included. Run `/reload` after you add, change or remove one.

**The format.** A rule is Markdown with an optional YAML header between two `---` lines. The text after the header is the rule itself.

| Key           | Meaning                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------- |
| `globs`       | One pattern or a list of patterns. The rule applies to paths that match                      |
| `paths`       | The same as `globs` (the Claude Code spelling). If both are given, their patterns are joined |
| `description` | One line that says what the rule is about                                                    |

What reaches the agent depends on which keys the rule has:

| The rule has                              | It reaches the agent                                                                                                                                                                                                             |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Neither `globs`/`paths` nor `description` | Always: its text is added to the system prompt                                                                                                                                                                                   |
| Only `description`                        | As a one-line entry in the system prompt: the description and the path of the file. The agent reads the file when the task matches the description                                                                               |
| `globs` or `paths`                        | In the system prompt, when your message mentions a path that matches (`@src/app.ts` or `src/app.ts`). Also as hidden context after the agent reads, edits or writes a matching file (not again while it is still in the context) |

A rule with `globs` ignores its `description` (the globs decide). Patterns are matched against paths relative to the workspace folder: `*` is any characters except `/`, `**` any folders, `?` one character, `{a,b}` either, `[abc]` one of the characters. A pattern with no `/` matches the file name only, so `*.ts` matches every `.ts` file. On Windows, the match made after the agent uses a file ignores case. A malformed pattern makes only that rule not match.

**Three example files.**

`.pi/rules/style.md`, no header, always sent:

```markdown
Write comments in English. Keep functions under 40 lines.
```

`.pi/rules/tests.md`, sent when a test file is involved:

```markdown
---
globs:
  - "**/*.test.ts"
  - "tests/**"
---

Use the project's `fixture()` helper. Do not mock the database.
```

`.pi/rules/release.md`, offered on demand:

```markdown
---
description: Steps for cutting a release (version bump, changelog, tag)
---

1. Update `CHANGELOG.md`. 2. Bump the version. 3. Tag with `v<version>`.
```

**Check it.** Put `style.md` in `.pi/rules/`, turn the setting on, run `/reload` and ask "Which rules do you see?". For `tests.md`, send a message that mentions `src/a.test.ts` and ask the same question.

**Children.** The rules apply in the main session and in a subagent, skill-fork or taskflow `Agent`-tool child. A `<pi-studio-env>` block in a rule file is not seen by the environment facts ([Troubleshooting](env-preamble.md#a-pi-studio-env-block-in-a-rules-directory-file-has-no-effect-and-the-default-text-still-arrives)).

## Rule templates for `AGENTS.md`

Some rules for an agent follow from how Pi Studio works: that the chat tabs of one window share a single checkout, or where a git worktree should go. Others are general working rules for any agent, such as how to run long commands. The `pi-studio-env` skill carries rule templates for both. A template is an example, not a default. Nothing is installed unless you choose it, and you choose the file it goes into.

`Pi: Setup` offers the same templates, and the environment block, in one list. It writes the ones you pick into the global or the project `AGENTS.md` after showing a diff ([setup.md](setup.md#9-agentsmd-rules)).

The templates go into `AGENTS.md`, which pi reads whether or not taskflow is on. `rules.md` of a taskflow project is injected only while taskflow is on, and `pi.taskflow.enabled` is off by default. So put a rule that should apply in every setup in `AGENTS.md`, and a rule about managing a taskflow project in `rules.md`. The templates are for `AGENTS.md` only.

The bundled templates, with the one-line description that `policy` prints for each:

| id                | Description                                                                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared-checkout` | Chat tabs and sessions share one checkout: keep others' changes, stage by path, no branch switching without a go-ahead                                   |
| `build-output`    | Do not write build output in the shared checkout: build in a git worktree under the workspace folder                                                     |
| `worktree`        | Create git worktrees in a git-ignored directory under the workspace folder                                                                               |
| `long-runs`       | Long-running commands: a deadline from the work (600 seconds foreground), background runs with a log and polling, delegation, short single-purpose tests |
| `line-endings`    | Keep each file's line endings; in Git Bash use sed -b -i                                                                                                 |

An installed template is a `<pi-studio-env>` block whose `id` is the template id, with a heading and `- ` bullets as its text. The heading is `## Pi Studio: …`, except for `line-endings`, which does not depend on Pi Studio and has the heading `## Line endings`:

```
<pi-studio-env id="worktree">
## Pi Studio: git worktrees
- Create git worktrees under the workspace folder in a directory that `git check-ignore` reports as ignored (e.g. `.worktrees/`); if there is none, ask before adding one to `.git/info/exclude`.
</pi-studio-env>
```

- `policy` prints the usage and the list of templates, and exits 0. `policy <id>` prints that template as a block, and exits 0. An id with no bundled template, and `env`, print the usage and the list to the error output and exit 2; for `env` the message adds that `env` is the environment block, not a template, and that `generate` and `install` handle it.
- `install [global|project] --policy <id>` adds the template to the file pi reads in that folder, or replaces the first block that spells its id exactly as `id="<id>"`. It works like `install` for the environment block: the first run writes nothing and prints the diff and a `Plan digest`; the same command with `--yes <digest>` writes. The file choice, the line endings and BOM, the refusals, the replacement warnings and the link warning are the same. One run installs one template. `--policy` works with `install` only.
- `install project --policy <id>` does not show the warning about facts of this machine, because a template holds none.
- The text of an installed template is yours to change. `check` shows each changed line as a difference every time, because a template has no version number.
- A rule template never switches off or replaces the environment facts. The default text, the time and the bash line follow the environment block only.

To set up `AGENTS.md`, ask the agent in plain words, for example "set up my AGENTS.md with the Pi Studio rules". The agent runs `check`, shows the list from `policy` and a one-line description of the environment block, and asks which of them to install and where (`global` or `project`). It then installs the chosen ones one at a time, showing the diff each time and writing only after you agree. If a template conflicts with text already in the file, it shows you that passage first.

A git worktree placed inside the repository is still under the repository folder. Tests, lint, build and file watchers may pick up its files even when git ignores it. Each tool has its own way to exclude folders, so the templates do not try to cover this: check the exclusions of the tools you use.

## See also

- [env-preamble.md](env-preamble.md): the environment facts that every session gets
- [model-prompts.md](model-prompts.md): text for one model only
- [security.md](security.md#project-trust-piprojecttrustrequireexplicittrust-default-on): why project rules need trust
- [settings.md](settings.md#context-extensions): the `pi.rulesDirectory.*` and `pi.nestedAgentsMd.enabled` rows
