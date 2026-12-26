# Model-specific system prompts

> 日本語版: [ja/model-prompts.md](../ja/model-prompts.md)

Pi Studio can add text to the system prompt only while a particular provider or model is selected: instructions that one model needs and another does not. You write each text in a Markdown file and say in its frontmatter which provider and model it is for. There is no VS Code setting; with no files, nothing is added. The pi CLI can load the same feature as the standalone `@gigamori/pi-model-prompts` extension, which reads only the global directory below; the project directory and the trust notice are Pi Studio only.

## Where to put the files

- `~/.pi/agent/model-prompts/*.md` — for every workspace. The directory is under pi's agent config directory, so it follows `PI_CODING_AGENT_DIR` when that is set.
- `<workspace>/.pi/model-prompts/*.md` — for one project. These files are read only when the workspace is trusted ([Project Trust](security.md#project-trust-piprojecttrustrequireexplicittrust-default-on)). In an untrusted workspace that has this directory, Pi Studio shows the notice that project `.pi/` resources were skipped. The pi CLI's standalone extension never reads this directory.

Only `.md` files directly in the directory are read; subdirectories are not. A project file replaces a global file with the same name, and upper and lower case are not told apart (`opus.md` replaces `Opus.md`), so the rule is the same on every OS. Files with different names all apply. Files in the same directory are never merged, even when their names differ only in case.

## Find the provider and model ids

`provider` and `model` are matched against ids, not against the names shown in menus. Two ways to read them:

- **`/debug`** (or **`Pi: Debug Info`**) with the model selected: the line `Model: <provider>/<id>` gives both, for example `Model: anthropic/claude-opus-4-5`. Everything before the first `/` is the provider.
- **The model selector** (`/model`): each row shows a model id, under the name of its provider ([chat.md](chat.md#choosing-a-model)). For a provider that you declared yourself, the provider id is its key in `~/.pi/agent/models.json` ([providers.md](providers.md)).

Then write them into the file: `provider: anthropic` and `model: claude-opus-*` match every Claude Opus model of that provider.

## Writing a file

```markdown
---
provider: anthropic
model: [claude-opus-*, claude-sonnet-*]
---

Text added to the end of the system prompt while one of these models is selected.
```

- `provider` is matched against the provider id of the selected model, and `model` against its model id.
- Each key takes one glob or a list of globs. `*` matches any run of characters, `/` included, and `?` matches one character; every other character is literal. A glob must match the whole id, and case matters.
- A list matches when any of its globs matches. When a file has both keys, both must match. A key you leave out entirely matches every value.
- A key you write with no value is an error: `model:`, `model: ~`, `model: ""` and `model: []` all skip the file with a warning, so a half-written condition never matches every model. To match every value, leave the key out.
- The values are read as YAML. Put quotes around a glob that starts with anything but a letter or a digit, for example `model: "*-mini"` or `model: ["*opus*", "gpt-*"]`. Without quotes, a value that starts with `*`, `@`, `%`, `|`, `>`, `{`, a backtick or an unclosed `[`, and a value that contains `: `, make the frontmatter invalid: the file is skipped with a warning that says so. Quoting every glob is always safe. The text below the frontmatter is not read as YAML.
- A file with neither key is skipped with a warning. For text that every model should get, use pi's `APPEND_SYSTEM.md`.
- A file whose body is empty adds nothing.

### Check that it took effect

Put a harmless instruction you can see in the answer into a file, for example `Start every answer with the word "Checked:".`, with the `provider` and `model` of the model you are using. Send a message: the answer follows the instruction. Switch to a model the file does not match and send another message: it does not. If nothing happens, check the ids ([above](#find-the-provider-and-model-ids)), that the file is directly in a `model-prompts` folder with an `.md` ending, and the console for a `[model-prompts]` warning ([What is added, and when](#what-is-added-and-when)).

## What is added, and when

- The bodies of all matching files are added to the end of the system prompt, in file-name order (by character code, so `B.md` comes before `a.md`), separated by blank lines. To choose the order, start the names with numbers such as `10-` and `20-`. The text is not wrapped in a tag.
- The text comes after the [environment facts](env-preamble.md) and before the text that the Workspace Sandbox, Rules Directory (`.pi/rules`), taskflow and role-mode add.
- A custom prompt saved in the system prompt editor (`pi.experimental.systemPromptEditor`) does not remove it: the custom prompt replaces the base prompt, and the matching files are added on top of it.
- The `<model>` section of a saved custom prompt (the one that names the model) is replaced by the one of the model in use each time a message is sent, so it follows a model switch. Delete the section from the saved prompt to keep it out.
- The files are read again for every message you send, so an edited, added or removed file applies from the next message. No `/reload` is needed.
- After you switch models, the next message gets the files for the new model. A response that is already running keeps the text it started with.
- Child sessions (subagents, skill-fork, `/btw`) get the files that match their own model. An agent's or skill's `extensions:` list cannot leave them out.
- A file that cannot be read, whose frontmatter is broken, that has a key with no value, or that has neither key is skipped and the other files still apply. The warning, prefixed `[model-prompts]`, goes to the window's developer console (**Developer: Toggle Developer Tools**, Console tab; see [Where to find logs](troubleshooting.md#where-to-find-logs)). In the session of a chat tab it is also shown as a warning notification. A warning appears once for each version of the file for as long as the window stays open; a new tab or session does not repeat it, and reloading the window shows it again. Child sessions write to the console only.

## The system prompt editor (experimental)

The system prompt editor shows the system prompt of the session you are in and lets you replace it. It is off by default, and replacing a base prompt can make the agent behave badly, so use it with care.

- **Turn it on.** Set `pi.experimental.systemPromptEditor` to `true` and run `/reload`.
- **Where it is.** A collapsed bar `▶ System Prompt` above the message area of the main session. Click it to open a text box that holds the system prompt the session started with. Drag the handle at the top edge of the text box to make it taller. A Power access page shows the same panel for the session it shows ([browser-access.md](browser-access.md)). Child sessions have no editor.
- **What an edit does.** A moment after you stop typing, the text is saved as the replacement for the base system prompt of this session, and it is used for every message you send from then on. The files of this page and the other additions (rules, taskflow, role mode) are still added on top of it. Clearing the text box removes the replacement.
- **How long it lasts.** The replacement is kept in memory for that session only. It is not written to the session file, and it is gone when the session or the window closes.
- **The `/systemprompt` command.** The standalone `@gigamori/pi-system-prompt-editor` extension adds a `/systemprompt` command to the pi CLI. Pi Studio does not register that command; the panel takes its place.

The other limits of the editor are under [Limits](#limits).

## Limits

- A model id that is an alias, such as the Claude Agent provider's `default`, is matched as written. A glob cannot see which model the alias stands for.
- If you open the system prompt editor while a response is running and then save, the text added for the current model can end up in your custom prompt. Open the editor while the session is idle.
- A `<pi-studio-env>` block written in one of these files is not seen by the environment facts, because the files are added after them.
