# Role-mode

> 日本語版: [ja/role-mode.md](../ja/role-mode.md)

Role-mode lets you tell the agent, for one turn, **how** to work (a **mode**, such as `plan` or `debug`) and **who** to be (a **role**, such as `senior backend engineer`). You write `mode:plan` or `role:"senior backend engineer"` at the start of a message, or choose them in the row above the input. Pi Studio then adds the matching instructions to the system prompt of that turn only. With no slug in the message, nothing is added and the agent behaves as it does without role-mode.

A slug wrapped in backticks (`` `mode:execute` ``) is treated as a mention and never invokes the mode — inline code spans are excluded from detection, so quoting a mode name in a question does not switch the turn into it.

When a turn ends on a provider usage limit and [usage-limit auto-resume](usage-limit-resume.md) resumes it, the system prompt role-mode built for that turn (its mode and role) is applied again to the resumed run, although the resume message carries no slug.

## Turn it on

Role-mode is **off by default** and ships bundled with Pi Studio: no separate install under `~/.pi/agent/extensions/` is needed.

1. Turn on `pi.roleMode.enabled` (VS Code settings, or the **VS Code settings** section of the settings panel, `/settings`).
2. Run `/reload` in chats that are already open.

What you see: a **mode** drop-down and a **role** button in the row above the input box, and, in a turn that carries a mode, an answer that begins with a line `[Mode: <name>]`. There are no `/mode` or `/role` slash commands. `/btw` ([sessions.md](sessions.md#side-questions-btw)) takes a `mode:` or `role:` too, and uses the same modes.

## Choose a mode and a role

The mode and the role are written as `mode:<name>` and `role:<value>` in the message. You can type them yourself, or use the two controls below, which put them in the input for you.

- `mode:<name>` is a mode name or alias from [The modes](#the-modes). The name is lowercased before the lookup, and an unknown name applies no mode.
- `role:<value>` is one word (`role:reviewer`) or, for several words, text in double quotes (`role:"senior backend engineer"`).
- A slug counts when it stands as a word of its own, anywhere in the message, and only the first `mode:` and the first `role:` count. Either alone is enough: a role alone gives the agent the role, a mode alone gives it the mode.
- The agent's answer to a turn with a mode begins with `[Mode: <name>]`.
- The Command Palette command **`Pi: Pick Role (role-mode)`** opens the same dialog as the role button. It is always listed, but a `role:` slug has an effect only while `pi.roleMode.enabled` is on.

Two controls insert colon slugs into the input. They sit in the context row above the input box, next to the project selector, not in the toolbar. They are shown only while `pi.roleMode.enabled` is on (the default is off); the project selector, `?` and `+` of the same row are shown while `pi.taskflow.enabled` is on (also off by default), and the row is hidden when both settings are off:

| Surface                  | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Context row — `mode`** | A dropdown select of every mode (built-in + user overrides). Choosing a mode writes `mode:<name> ` into the leading input prefix, except in a draft that is a slash command or a `!` shell command: there the selector moves and the input stays as it is, and the next normal message carries the mode. Choosing `(none)` clears that leading `mode:` prefix. Literal `mode:<name>` text in the message body is unchanged. Aliases are listed alongside their canonical mode. When text with a leading `mode:<name>` is put into the input for you (the message a fork or `/tree` puts back, queued messages put back), the select moves to that mode if it lists it; while the select is hidden, it is left empty. |
| **Context row — `role`** | A person-icon button. Click → a dialog in the chat panel (“Role for next turn”) asks for the role. Plain values insert `role:<value> `; values containing whitespace are wrapped: `role:"<value>" `. The dialog opens in the view whose button you clicked, and the role goes into that view's input, also in an editor tab that shows a different session from the sidebar.                                                                                                                                                                                                                                                                                                                                         |

![The context row above the input with the project drop-down, the ? and + buttons, the mode drop-down (plan) and the role button; the input holds the `pj:` and `mode:` prefixes they wrote](../images/chat-context-row.png)

![The “Role for next turn” dialog over the chat panel: a text field with the placeholder “e.g. senior backend engineer”, and Submit / Cancel buttons](../images/role-mode-role-input.png)

The context row is a row of its own above the input box, not part of the toolbar.

## What a mode changes

An agent can mistake a question for a request. Asked "Can greet() end with a period instead of an exclamation mark?", it may answer by editing the file. With `mode:ask`, the same message gets an answer, and the file stays as it is.

![Without a mode: the agent reads `src/greet.ts`, edits it, and answers "Updated greet() in src/greet.ts to end with a period."](../images/role-mode-no-mode.png)

![The same message with `mode:ask`: the agent only reads the file. The answer starts with `[Mode: ask]`, says to change the final "!" to ".", and suggests execute mode to make the change](../images/role-mode-ask.png)

`mode:discuss` returns an opinion: it takes a position, gives the reasons, and names the case where the answer differs.

![`mode:discuss`, asked whether a README should start with what the app does or with the install steps: the agent recommends starting with what the app does and putting the quick start right after it, and names the exception, a README for an internal team](../images/role-mode-discuss.png)

Each picture is one run with `openai-codex` / `gpt-6.1-terra` at thinking level `low`. What an agent does without a mode differs by model and by run: asked a plain "why" question about the same file, the same model answered without editing in all 8 tries.

## The modes

Pi Studio ships 15 modes. Each tells the agent how to handle the turn, and each one fences off something it must not do. They come from the file `default-modes.yaml` that is bundled with Pi Studio; the table gives the purpose of each.

| Mode (alias)            | Use it to                                                                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `ask`                   | Get a short, grounded answer to a direct question, with no guessing and no opinions you did not ask for.                                |
| `discuss`               | Talk a decision through with an expert who takes a position, challenges your assumptions, compares options and ends with a conclusion.  |
| `brainstorm`            | Collect many varied ideas, without early judgment and without limiting them to what is certain.                                         |
| `organize`              | Sort your scattered thoughts into a structure by being asked questions, ending with a summary. The agent adds no content of its own.    |
| `explain`               | Learn a concept at your level: the agent builds from what you know, with one concrete example per idea and a check question at the end. |
| `survey`                | Collect facts and list what is unknown, with sources, without proposing solutions; ends with what the survey does not cover.            |
| `plan`                  | Turn facts into steps with success criteria and risks, as plan documents; the agent does not make or change the project's real files.   |
| `execute` (`implement`) | Carry out an agreed plan exactly: complete work, no extra scope, a report at the end.                                                   |
| `debug` (`verify`)      | Check work against the requirements and find the root cause before any fix; it shows the proposed fix and does not apply it.            |
| `review-process`        | Look back over a whole piece of work against its goals and draw lessons for the next round.                                             |
| `review-dev`            | Review a development artifact (a design first, then the implementation) against quality dimensions, with a calibrated verdict.          |
| `review-doc`            | Review a written artifact (report, proposal, spec, guide, slide text) for its readers and purpose, with a calibrated verdict.           |
| `auto-survey`           | Like `survey`, but the agent chooses the sources, the order and the method itself, without asking at every fork.                        |
| `auto-plan`             | Like `plan`, but the agent chooses a design within your requirements and says why. It does not implement it.                            |
| `auto-execute`          | Like `execute`, but the agent also chooses open local details (not interfaces or effects outside the work).                             |

The `review-*` modes report findings and a verdict; they do not fix what they find. `ask`, `plan`, `debug` and the reviews suggest another mode when you ask them for something outside their job (for example, `plan` answers "implement it" with a plan and suggests `mode:execute`).

The auto modes make decisions within a limited scope rather than asking at every fork:

- `auto-plan` chooses a design within the requirements and explains why; it does not implement it.
- `auto-execute` follows an established plan and chooses open local details, not interfaces or external effects.
- `auto-survey` chooses sources, order and methods for collecting facts; it does not decide outcomes.

They still ask when an applicable rule requires approval or information only the user can provide. A mode choice is not itself approval.

You can write a mode with a suffix: `mode:survey/subagent` asks the agent to hand that turn's work to a child agent ([subagent.md](subagent.md)); a further segment that names a model sets the child's model. The suffix is read by the model, not by Pi Studio, and it needs `pi.subagent.enabled` to be on.

## Selection lifetime

A normal new session starts with project and mode both `(none)`, without inheriting another tab's selection. Unsent choices and drafts are kept per session within each chat surface: switching away and back restores that session, while another surface showing the same session keeps its own unsent choices. Reloading the WebView or window does not preserve these unsent choices; reopening a saved session restores its confirmed project, not its last mode.

Sending a normal message or an attachment message sends the selected mode with it, also when you deleted its `mode:` prefix from the input, and consumes it once: the selection resets to `(none)`. Steer and follow-up do not consume it. They don't start a turn, so the mode stays selected for your next normal message. A line that goes out without the `mode:` prefix doesn't consume it either: a local command, a `!` shell command, a skill, prompt or agent command whose prefix is dropped, or a `/progress` or `/pj-rules` line that has the selected project added (see [chat.md](chat.md#unrecognized-commands)). A line with no prefix that starts with `/` or `! ` is sent as typed, even when it is path-like text or runs over several lines: the project and mode aren't added, and the mode isn't consumed. The exception is a single-line `/progress` or `/pj-rules` (also as `/skill:progress` or `/skill:pj-rules`): when taskflow is on and the selected project differs from the confirmed one, or none is confirmed yet, `pj:<selected project>` is added (`pj:none` for `(none)`). The mode is still not added or consumed (conditions: [chat.md](chat.md#unrecognized-commands)). The mode is consumed when the message goes out, so a later rejection by the host doesn't put the selection back; Restore unsent message puts the text back with its `mode:` prefix; for a line that had `pj:` added it puts back the sent text (`pj:<selected project> <command>`, no `mode:`), so a mode selected meanwhile is carried, and consumed, by the resend. Later run-start notifications do not reset the mode chosen for the next message. The selected project stays after every send, including one that sends `pj:?`, and the next input starts with it. Choosing project `(none)` explicitly keeps `pj:none` in subsequent input, even after the project has been cleared, so another surface's delayed project change cannot undo that choice.

Complete leading prefixes typed by hand update the choices before a tab switch or project refresh, when the selector lists the value or, for the project, the value is `none`. Any other value goes out with that one message, and the next input returns to the choice. A selector changes only its choice, not the input, while the input is a slash command, a `!` shell command, or an unfinished prefix such as `pj:` or `role:"abc` (with a quote, the message uses the choice once the quote is closed, and the input shows it the next time it is redrawn). An edit that only shortens a value (`pj:alpha hello` to `pj:alph hello`) doesn't move the choice, since it may be on the way to deleting the prefix: until you send, the input and the selector can disagree, and the send selects the shortened value under the same rule. Deleting a prefix never changes the choice, in any draft. The key only disappears from the input, and a normal message still carries the selected value when you send it. To clear a choice, use the selector's `(none)`; for the project you can also type `pj:none`. A mode can be cleared only with its selector. Incomplete prefixes and IME input are not rewritten by a background refresh, and mentions in the body are not parsed as selector changes. Operating a selector does replace a prefix you have started but not finished (`pj:al` with no space after it), and so does inserting text behind it, such as a mention or a role pick. What you typed there is lost: `pj:al` followed by picking a mode becomes `pj:alpha mode:ask `. A value with an open quote is not replaced this way: a mention or a role pick goes in beside it, and the input still can't be sent until the quote is closed. A mention of a path with spaces is itself quoted, so its first quote closes the open one and the line can be sent, with the text up to that quote as the value.

Pressing Enter with only a prefix in the input sends only when the prefix says something new: a project, chosen in the selector or typed, that differs from the session's confirmed project (`pj:none` counts as no project, and while the session's project isn't known yet any chosen project counts as different), or a typed `mode:`. A selected mode alone, or the project the session already has, sends nothing and leaves the input as it is. Steer and follow-up never send a prefix alone. A prefix you have not finished (`pj:`, `mode:`, `role:`, `pj:a mode:`, `role:"abc`) sends nothing on any channel and stays in the input. A leading `pj:"`, `mode:"` or `role:"` with no closing quote holds back the whole input, including any text or command after it and any attachment, and a notice in the chat says that the quote is not closed.

With taskflow on, if the session's project can't be read, a notice appears and the project last read since the session was opened in this window stays. If the last read found no saved project, the project selector shows `(none)` and no `pj:` is added. If no read has given an answer yet, the project selector shows `(none)` and the next normal message carries `pj:none`, unless you choose a project first.

## Define or override modes (`modes.yaml`)

You can add your own modes, change a built-in one, or change the text that frames every mode, in a YAML file named `modes.yaml`.

### Where the files are

Pi Studio reads three layers, and a later layer overrides an earlier one:

1. **Built-in**: `default-modes.yaml`, bundled with Pi Studio (the 15 modes above).
2. **Yours, for every workspace**: `~/.pi/agent/extensions/role-mode/modes.yaml` (under `PI_CODING_AGENT_DIR` when that is set). Optional.
3. **This repository's**: `<workspace>/.pi/extensions/role-mode/modes.yaml`. Optional. It is read only when the workspace is trusted ([security.md](security.md)); in an untrusted workspace it is skipped, and a notice says so.

The model reads the files when a session starts, so an edit applies after `/reload` or `/new`. The mode drop-down lists every mode the files define, sorted by name, with aliases after the name.

Do not copy the bundled `dist/` of role-mode into `~/.pi/agent/extensions/role-mode/`: Pi Studio already loads it, the copy would be found a second time, and each turn would be injected twice. Only your `modes.yaml` belongs in that folder.

### The schema

```yaml
modes:
  review-sql:
    aliases: [sql]
    body: |
      - Basic Behavior: Review a SQL change for correctness and cost
      - NEVER: rewrite-queries-unasked, guess-table-contents
      - DO: cite-the-query, explain-the-risk, propose-an-index-only-with-evidence
```

| Key                    | What it is                                                                                                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modes`                | A map from mode name to an entry. The name matches `^[A-Za-z][A-Za-z0-9_-]*$` and is what you write after `mode:` (write it in lowercase: the slug you type is lowercased before the lookup). |
| `modes.<name>.body`    | Required text. It is inserted in the system prompt of a turn that names the mode. Write it as the built-in modes are written: bullet lines such as `- Basic Behavior:`, `- NEVER:`, `- DO:`.  |
| `modes.<name>.aliases` | Optional list of other names for the mode, with the same pattern. An alias must not be the name of another mode or an alias of another mode.                                                  |
| `meta`                 | Optional text placed first in a turn that has a mode and no role (the header). When you set only `meta`, it is used for turns with a role as well.                                            |
| `meta_role`            | Optional header for a turn that has a role.                                                                                                                                                   |
| `common`               | Optional text added after the mode body in every turn that has a mode. The built-in one asks for the `[Mode: <name>]` line at the top of the answer.                                          |
| `subagent`             | Optional text added when a mode has a suffix such as `/subagent`.                                                                                                                             |

You only need the keys you want to change: a file with just `modes:` and one mode is fine.

### An override replaces the whole entry

A mode in a later layer **replaces the entire entry** of the same name; the two are not merged. Overriding `debug` with only a `body` therefore drops the built-in `body` text and also the built-in alias `verify`, unless you write `aliases: [verify]` again:

```yaml
modes:
  debug:
    aliases: [verify]
    body: |
      - Basic Behavior: Find the root cause first, in at most ten lines
      - NEVER: fix-before-diagnosis
      - DO: cite-the-evidence
```

### If the file is wrong

A file that is not valid YAML is skipped with a warning (`[role-mode] failed to parse … YAML — skipping`). A merged result that fails the checks (a missing or empty `body`, a bad name, a duplicate alias, …) is reported as `[role-mode] schema validation failed: …`, and Pi Studio falls back to the built-in modes alone. The warnings appear as notifications when a session starts.
