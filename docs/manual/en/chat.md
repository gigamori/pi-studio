# Chat Panel

> 日本語版: [ja/chat.md](../ja/chat.md)

Everyday use of the Pi Studio chat: open it, send a message, pick a model, attach files, run commands, copy and search. What each part of the screen is called, and when it is shown, is in [chat-screen.md](chat-screen.md).

## Open the chat

Click the **Pi** icon in the Activity Bar, click `Pi` at the right end of the status bar, or press `Ctrl+Alt+3`. The chat opens in the sidebar. Start another session with the **+** at the right end of the tab strip. The other entry points are in [Entry points in VS Code](chat-screen.md#entry-points-in-vs-code).

![Three of the ways to open the chat: (1) the Pi icon in the Activity Bar, (2) the Pi button in the title bar of an editor, (3) the Pi item at the right end of the status bar](../images/chat-open-entrypoints.png)

### Opening the chat in an editor tab

![The same session open at the same time in the sidebar and in an editor-area tab](../images/chat-editor-tab.png)

A button in the sidebar chat toolbar (the button row below the input) opens an editor-area tab for the active session, or reveals it if one is already open. Editor tabs have no such button. Instead, the **×** in an editor tab's toolbar (title **Close session**) closes the session the tab shows, once you confirm it, as the × on that session's tab in the sidebar's session tab strip does: a running turn stops, and the editor tab and the [browser pages](browser-access.md) of the session close. If the sidebar shows that session, it switches to the next tab, or opens a new chat when it was the last one. The editor tab's own × only hides the tab (see the notes below). Notes:

- The chat can be open in the sidebar and in an editor tab for the same session at the same time — the sidebar and editor tabs coexist rather than replacing one another.
- Closing the editor tab (×) does not end the session or move it anywhere; the sidebar keeps showing whatever session it was already showing. An extension overlay open in the tab (the `/btw` answer, for example) closes as the Close button does; it does not move to the sidebar.
- When a chat view is reloaded (**Developer: Reload Webviews**, for example), the extension overlay open in that view closes the same way, and its content does not come back.
- A session tree opened with `/tree` belongs to the session and the chat surface where it was opened. When that surface shows another session, the tree is hidden; returning to its session on the same surface shows it again. Reloading the surface closes the tree. A branch summary the tree is waiting for (the S button or Shift+Enter) is not stopped by hiding or reloading the tree; a hidden tree that comes back shows the summary's state again, and a summary that finishes while hidden leaves its result in the session's tree.
- Scroll position and an unsent draft belong to each surface independently — they are not shared between the sidebar and an editor tab for the same session.
- An editor tab acts on the session it shows, even when the sidebar shows a different one. `/tree`, `/fork`, `/btw`, `/copy`, `/thinking`, `/compact`, `/export`, `/name`, `/session`, `/debug` and `/checkpoint` typed in the tab use the tab's session: the tree and the `/btw` answer open in that tab, `/copy` copies the last answer of the tab's session, `/thinking` sets the thinking level of the tab's session, `/compact` compacts it and repaints it, `/export` exports it, `/name` names it, `/session` shows its statistics in that tab, `/debug` describes it, and `/fork` branches the tab's session into a new session. `/new` typed in the tab starts the new session with the model and thinking level of the tab's session. The Command Palette commands that do the same (**`Pi: Compact Session`**, **`Pi: Export Session to HTML`**, **`Pi: Name Session`**, **`Pi: Session Info`**, **`Pi: Debug Info`**, **`Pi: New Session`**, **`Pi: Fork From Latest Message`**, **`Pi: Copy Last Message`**) act on the session of the surface you used last. `/reload` is the exception: it is a window-wide operation and always reloads the active tab of the sidebar's session tab strip, whichever surface it is typed in.
- Switching to another session from an editor tab moves that tab to the new session: picking a row in **`Pi: Session Tree`** inside the tab, `/import`, `/new` and `/fork` typed in the tab (and the inline Fork button on a message in the tab), and **Open session "<name>" → <label>** in a checkpoint menu opened from the tab. The tab's title changes to the new session, no second editor tab is opened, the sidebar switches to the same session, and the previous session keeps its tab in the sidebar's session tab strip. The same commands typed in the sidebar leave open editor tabs where they are. `/handoff` typed in an editor tab also moves the tab to the new session and puts the handoff prompt in that tab's input, but unlike `/new` and `/fork` it closes the tab of the session it was typed in (the session file is kept, and `/resume` opens it). Other editor tabs and browser pages that showed that session move to the new session too, and a draft typed in them is not carried over.

Run **`Pi: New Session in Editor Area`** from the Command Palette to start a fresh, empty session directly as an editor tab (the sidebar switches to the same new session). If you close the window without sending a message in that tab, the empty session is not restored on restart — this is expected. To move the session you are looking at into an editor tab, run **`Pi: Open Chat in Editor Area`**; it does what the toolbar button does.

### Opening the chat in a browser

With `pi.browserAccess.power.enabled` on, the **Browser Access** button in the same toolbar (in the sidebar and in an editor tab) and the command **`Pi: Browser Access: Open This Chat in Browser`** show a chat session in a browser, on this PC or on another device. The page shows the same session as its VS Code tab. The link-icon button next to it (tooltip "Browser Access: copy the Power access URL") copies the Power access URL, which signs a browser in once so that it can open the list of windows and the chats of VS Code by itself. It copies the first valid proxy form, or the direct form when there is none, without asking; **`Pi: Browser Access: Copy Power Access URL`** in the Command Palette does the same and asks which form when there is more than one. **`Pi: Browser Access: Reset Power Access`** (Command Palette only) signs every browser out. See [browser-access.md](browser-access.md#sign-a-browser-in-to-power-access).

The chat command `/browser` opens a menu of the state of both modes of Browser Access and its operations: `/browser open` (open this chat in the browser), `/browser power url`, `/browser power reset`, `/browser power stop`, and for [Restricted access](browser-access.md#restricted-access) `/browser restricted on`, `off`, `restart` and `url`. It is read before extension, skill and prompt commands of the same name. It works in the chat of VS Code and in a Power access page (where the menu is shown as a text, not as a pick list); Restricted access pages refuse it.

## Send a message

Click the input box at the bottom, type, and press `Enter`. `Shift+Enter` starts a new line. The reply streams into the timeline, with a card for each tool the agent uses, and `● Processing...` shows above the input until the run ends. `Esc` in the input stops the run. The text you sent stays as you typed it, in plain text.

What you can type in the input:

- **A message.** Ordinary text.
- **`@` and a name** inserts the path of a file or folder in the workspace ([Inline completions](#inline-completions)).
- **`/` and a name** runs a command ([Command menu](#command-menu), [Slash commands](#slash-commands)).
- **`!` or `!!` and a command** runs a shell command of your own ([Running a shell command](#running-a-shell-command)).
- **Files and images**: drop them on the input or paste an image ([File attachments](#file-attachments)).

While the agent is still working you can send another message as a steer or a follow-up ([Sending input while the agent is streaming](#sending-input-while-the-agent-is-streaming-steer--follow-up)). Each tab keeps its own unsent text ([Session-local input](#session-local-input)).

## Choosing a model

![The model selector: search box, catalog freshness heading, and models grouped by provider with context size and reasoning badges](../images/chat-model-picker.png)

Open the model selector in the input row, run `/model`, or run **`Pi: Select Model`** from the Command Palette. It shows the available models from pi's saved catalog first, then checks for updates in the background. Reopening it does not force a download: pi's existing catalog freshness interval applies. A new candidate can appear while the selector stays open without erasing your search or moving focus. Closing the selector prevents a late update from reopening it.

Each row shows the model id, with its context size and badges on the right. When a model's name has words its id does not, the name follows the id in muted text. For example, a renamed entry in `~/.pi/agent/models.json` shows as `minimax/minimax-m3 (MiniMax M3 [rasmus@openrouter, parasail])`. A name that only restates the id with different capitalization, separators, or a dropped namespace or version suffix, such as `Claude Sonnet 4.5` for `claude-sonnet-4-5`, is not shown. When the provider gives the model a label, a short note such as `preset` or `hf cache` from llama.cpp, it follows the id and the name as ` · <label>`, as in pi's `/model`. The search box (`Search models...`) matches a part of the id, the provider name, the model's name (also when the name is not shown) and the label. In a narrow panel the id, name and label are cut short with an ellipsis before the context size and badges are. The picker keeps the order the provider lists its models in; it does not sort them by pi's model `rank`.

The heading distinguishes checking, offline mode, an update error or cancellation, no currently selectable models (check credentials), and a changed or unverified model list. A changed list does not prove that pi.dev was contacted or that a particular provider published new data; a fresh cache, missing credentials, or a concurrent refresh can leave the source unconfirmed. Previously displayed models that are absent from the current availability snapshot remain visible as unavailable but cannot be selected. An update failure keeps the displayed rows; check `/auth` if a provider cannot be selected.

Model pickers for global settings likewise start with the saved list and update while open, preserving the filter and active row. They do not reopen after dismissal. Selecting a model is checked against current availability before its setting is saved.

Models that an extension registers as virtual models (for example, a router that picks a physical model for each request) are listed in the selector like any other model; Pi Studio has no setting for defining them. A virtual model that does not declare a context window shows `unknown` where other models show their size (for example `200K`). While a virtual model is selected, the status bar at the bottom of the chat panel shows `→ <provider>/<id>`, the model that gave the latest response in the session. It is not shown until the session has a response, and it follows the router at the end of each turn. It is not shown for other models, and unlike the pi CLI footer it does not show the routed model's thinking level. When you remove an extension, `/reload` removes the virtual models it registered (the pi CLI keeps them). The models that the extensions still loaded register again stay selectable throughout the reload. Pi Studio also removes them when it rebuilds its extension set: on a `/reload` after an extension on/off setting or the workspace trust decision has changed, when you change trust with `/trust`, and when you switch the primary root (`Pi: Switch Primary Root`) or remove the primary workspace folder. The selector drops their rows as well, apart from the models that the extensions still loaded register again; a model that lost its credentials keeps its unavailable row. Each tab loads its own extensions, so a virtual model stays while an extension in any open tab still registers it: a `/reload`, a rebuild, or closing a tab removes only the virtual models that no other open tab registered too. Such a rebuild applies to every open tab that was loaded with the old settings; a tab that is still busy at the time (responding, compacting, or processing a message) is rebuilt once it finishes. A virtual model that an extension registers later (from a command, a tool, or an event) is not removed until the window is reloaded.

## Thinking level

![The thinking-level picker open, showing the levels the current model supports with the active one marked](../images/chat-thinking-picker.png)

The input row has a thinking-level picker next to the model selector, controlling how much reasoning the model does before it replies.

- The picker appears only for models that support reasoning. For other models the input row shows no thinking control at all.
- The levels offered are the ones the selected model actually supports, so the list changes when you switch models. Reasoning models generally offer `off`, `minimal`, `low`, `medium`, and `high`; models that expose a higher reasoning effort also offer `xhigh` and `max`.
- Your choice applies to the current session and is saved with it, so reopening the session restores it. A new session started with `/new` begins at the level the current session uses. The picker does not change a default for other sessions.
- `/thinking <level>` sets the level from the input box, for example `/thinking high`. The level is matched without regard to case against the levels the model offers; any other value shows an error banner that lists them. `/thinking` on its own opens a list of those levels, with the current one labelled `current`. Like the picker, both change only the current session; in an editor tab, that is the session the tab shows. A model without reasoning support offers only `off`.
- To choose the level Pi Studio uses for one particular model, set **Default thinking level per model** in the settings panel (`/settings`); switching a session to that model applies it. See [settings.md](settings.md#default-thinking-level-per-model).
- The **Default thinking level** row of the settings panel (`defaultThinkingLevel`, see [settings.md](settings.md)) sets the starting level. The row always lists all seven levels regardless of the model — if you pick a level the current model does not support, pi falls back to the nearest level it does support.

## Sending input while the agent is streaming (Steer / Follow-up)

![Input queued while the agent streams. Top: a `steer: …` chip sits directly above the message editor, whose placeholder reads “Steer the assistant…” and whose toggle reads `steer▾`. Bottom: after the toggle is switched to `follow-up▾` and a second message is sent, a `follow-up: …` chip is listed below the steer chip and the placeholder reads “Queue follow-up…”](../images/chat-steer-chips.png)

While the agent is streaming, a Send button (tooltip `Send (Ctrl+Enter)`) and a steer/follow-up toggle (`steer▾` or `follow-up▾`) appear in the message editor, so you can queue input mid-run. The **Steering mode** and **Follow-up mode** rows of the settings panel (`steeringMode` / `followUpMode`) do not turn this on or off; they are queue modes that set how many queued messages are taken in each time the agent reaches a point where it takes queued messages in: `one-at-a-time` (the default) takes only the oldest, `all` takes every queued message. What happens to input sent mid-stream:

- Skill (`/skillname`, `/skill:name`), subagent (`/@agent`, `/subagent`), and prompt-template slash commands are expanded the same way as a normal submit, then queued to run after the current turn. With a `pj:`, `mode:` or `role:` prefix in front, that holds only when the prefix says nothing the selection doesn't already carry (see [Unrecognized commands](#unrecognized-commands)); otherwise the line is queued as literal text, prefix included.
- Built-in commands (`/model`, `/compact`, `/new`, etc.) and extension-registered commands (`/handoff`, `/kanban`, etc.) cannot run mid-stream — they are rejected with an inline notice instead of being queued or sent to the model.
- A single-line `/token` that isn't a known command, skill, prompt, or `/skill:`-prefixed form is also rejected with an inline notice, instead of being sent to the model. With a prefix in front it is sent as literal text instead.
- Everything else is still sent to the model as literal text, same as the pi CLI: multi-line input that starts with a slash line, and path-like text (for example `/usr/bin/env is missing`).
- Steer and follow-up are not completed from the project and mode selection: a `pj:` or `mode:` you deleted from the input isn't added to that steer or follow-up, and a selected mode stays selected for your next normal message. The input after the send starts from the selection again (see [role-mode.md](role-mode.md#selection-lifetime)).
- Attachments are not sent with a steer or follow-up. They stay in the message editor for your next normal message.

While messages wait in the queue, they are listed as chips directly above the message editor: `steer: …` for steer messages (listed first) and `follow-up: …` for follow-ups. A chip shows the first line, cut at 60 characters, and the whole text as its tooltip; with more than five messages the chips end in `+N more`. A message leaves the list when the agent starts to process it. A queued skill or subagent command is listed as the command you typed. The chips only show the queue: they cannot be clicked, reordered or removed, and the only way to take the queued text back is to cancel the run (next paragraph). The chips follow the session the chat shows, so they change when you switch tabs.

Cancelling the run (the stop button, or `Escape` while streaming) discards any steer/follow-up still waiting in the queue and puts its text back into the message editor of the chat you cancelled from, so it is not sent along with your next message. The text comes back after the run has stopped, with skill and prompt-template commands already expanded; a steer that was delivered before the run stopped stays in the conversation and is not put back.

A regular message sent while the session is still processing the previous one is not sent. This can happen before a response starts — for example while auto-compaction runs or an [auto-resume after a usage limit](usage-limit-resume.md) is being prepared — or while an extension command is running. The chat shows a notice instead: `⚠ Not sent: this session is still processing the previous message (for example, auto-compacting before the response starts). Send it again once that finishes.` The notice repeats the text you typed on an `Input:` line. Send it again after the processing has finished. If the chat already shows Processing in that state (for example because the page or the webview was reloaded while the session was busy), Enter does nothing and no notice appears; the Send button and Ctrl+Enter queue the text as a steer or follow-up instead, listed as a chip as described above.

A regular message sent while a response that this chat did not start is starting or running is not sent either — for example a response that an extension or a subagent began on its own. The chat does not know about such a response until it refuses your message, so the input box looks normal until then. The chat then shows the banner `Not sent: a response this chat did not start (for example, from an extension or a subagent) is starting or running in this session. Send it again after it finishes, or queue it as a steer or follow-up with the Send button or Ctrl+Enter.` with **Restore unsent message**, and the input switches to Processing. The banner stays when the response starts. **Restore unsent message** puts the text back in the input and returns the cursor to it; the Send button or Ctrl+Enter then queues it as a steer or follow-up, listed as a chip as described above.

## File attachments

- Attach files by drag-and-drop onto the input, or by pasting from the clipboard (images).

  ![Two files attached to the message as tiles above the text, an image and a Markdown file, with the “Drop files here” overlay that shows while a file is dragged over the input](../images/chat-attachments.png)

- Supported formats: PDF, DOCX, PPTX, Excel (`.xlsx`, `.xls`), images, and text files (`.txt`, `.md`, `.json`, `.xml`, `.html`, `.css`, `.js`, `.ts`, `.jsx`, `.tsx`, `.yml`, `.yaml`, and any file the system types as text). A document is read in the chat and its text goes to the agent with your message as context; an image goes as an image. A file of another kind is refused. A PDF is read on the chat page itself, one page at a time, so the chat keeps responding while a long PDF is read; opening a large PDF or reading a page with heavy content can still hold it for a moment.
- **Limits: 10 files on one message, and 20 MB for each file** (the editor counts 1 MB as 1,048,576 bytes). The count includes the files already attached: when a drop or a paste would take the message past 10 files, none of that batch is added. A file over 20 MB is skipped, and the other files of the batch are added. The editor reports a refusal with a message such as `Maximum 10 files allowed`, `<file name> exceeds maximum size of 20MB` (`Image exceeds maximum size of 20MB` for a pasted image) or `Failed to process <file name>: …`. These messages appear in a red row inside the input card, between the attachment tiles and the text box; each refusal has its own line (a batch that would go past 10 files gives the one line `Maximum 10 files allowed`), and the row scrolls when it gets long. The row stays until you drop or pick a file again, paste an image, or press its × button (tooltip **Dismiss**). Sending a message does not clear it; showing another session in the chat does. The **Remove** button of a tile takes the file off again. [Restricted access](browser-access.md#restricted-access) has its own limits, below.
- A file that is still being read when the chat shows another session (a long PDF can take a moment) is attached to neither session. The conversation then shows one line, `Not attached: the chat changed sessions while a file was being attached. Attach it again.`, which names no file and goes away when the conversation is next redrawn. A drop, a paste or a file selection made while the chat is switching sessions is not taken either, and the same line appears when it carried a file. After `/reload` or a change that rebuilds the session, a file still being read normally stays with the conversation; if its reading ends during the rebuild itself, the file can be missing, so attach it again.
- The 📎 (paperclip) button in the chat toolbar is not an attachment control — it opens a file picker and inserts an `@path` reference into the input, same as `Pi: Add File`.
- A built-in command (like `/new` or `/model`) sent together with an attachment shows an error asking you to remove the attachment before running it — built-in commands can't be dispatched on an attachment submit. Extension-registered commands and skills are not affected. This is for a line that starts with the slash: with a `pj:`, `mode:` or `role:` prefix in front, a built-in command sent with an attachment goes to the model as text, and no error appears.
- In [Restricted access](browser-access.md#restricted-access), a file of any kind can be attached (the page shows the attachment button; drag-and-drop and paste work as well), and the host saves every file as it was sent, under `uploads/` in the scratch directory of the session, and adds a paragraph with the saved paths after the text of your message. Images and documents whose text can be read still reach the model as before; the paragraph is added to them as well. One message can carry up to 10 files, and the files together can be at most 20 MiB (the editor's limit of 20 MiB for one file applies as before); a message whose data (the text of the documents included) is more than 30 MiB is not sent, the page says why, and the draft and the attachments stay. [Files in Restricted access](browser-access.md#files-uploads-and-downloads) tells the rest.

Note: drag-and-drop from the VS Code Explorer into the chat is not possible (a VS Code limitation); drag-and-drop from your OS file manager works. See [Troubleshooting](troubleshooting.md#drag--drop-from-the-vs-code-explorer-does-not-work) for alternatives.

## Running a shell command

![A `/bash` card and a `/bash!` card in the timeline: each shows the command, its output and the exit code; the `/bash!` card is marked “not sent to the model”](../images/chat-bash-card.png)

`/bash <command>` and `/bash! <command>` run a shell command of your own in the session's working directory, like `!` and `!!` in the pi CLI. The input also takes that CLI notation directly: `! <command>` and `!! <command>`. The bang must be followed by a space, so pasted text or a markdown image (`![alt](url)`) still cannot start a command by accident. Both slash names are listed in the command menu; picking one puts its name in the input for you to finish.

- **`/bash <command>`** adds the command and its output to the conversation, so the model sees it on the next request.
- **`/bash! <command>`** shows the same card but keeps the output out of the model's context (the card says so).
- **`! <command>`** and **`!! <command>`** are the same two commands typed without the slash (`!` for `/bash`, `!!` for `/bash!`).
- A `pj:`, `mode:` or `role:` prefix in front doesn't change this: `pj:demo ! ls` and `pj:demo /bash ls` run the command. When the text after the prefix runs over more than one line, or is sent with an attachment, it goes to the model instead. A line break right after the prefix doesn't count.
- Neither name is the default for the other, and there is no setting that makes one the default. Typing the name alone shows its usage and runs nothing.
- The command shows in a notification with a **Cancel** button while it runs. When it ends, a card with the command, its output and the exit code is added to the timeline, and it is stored in the session like any message (the pi CLI shows it too). A command typed while the agent is answering is refused (the notice says to run it after the response ends); one that was already running when a response starts adds its card when that response ends.
- It runs in the same shell as the `bash` tool, with `shellCommandPrefix` put in front. One command runs at a time per session.

This is not a tool call, so the guards that watch the agent's tools do not apply. Two checks do; see [security.md](security.md#commands-you-run-with-bash).

## Command menu

![The command menu overlay opened from the `/` button, with the filterable list and the Commands category](../images/chat-command-menu.png)

The `/` button at the bottom of the chat panel opens a filterable command list overlay with categories: Commands (built-in), Skills, Prompts, and — when `pi.subagent.enabled` is on — Agents (`/subagent`, `/@agent-name`). The list updates on session init and `/reload`, and when you save `pi.enableSkillCommands` from the [settings panel](settings.md#vs-code-settings). With `pi.enableSkillCommands` off, Skills are left out of the list (and out of the inline completions below); typing `/<name>` or `/skill:<name>` with no prefix still runs a skill. With a prefix in front, only `/skill:<name>` can run, under the conditions in [Unrecognized commands](#unrecognized-commands); `/<name>` is sent as text, except `/progress` and `/pj-rules`, which taskflow rewrites when the line is sent (see [the board's picker](kanban.md#the-progress-picker)). `/help` and **`Pi: Run Command`** in the Command Palette open the same menu.

### Inline completions

![Typing `@` in the input opens file-path candidates, here `src/app.ts`](../images/chat-at-completion.png)

- Typing `/` in the input box shows command candidates inline with category headers (Commands / Skills / Prompts / Agents). Keyboard navigation is supported; selecting inserts the command into the input.
- Typing a space after an extension command that offers argument completions (for example `/mcp ` followed by `login `) shows its suggestions in the same list as the command names. They appear about 300 ms after you stop typing, and arrow keys, `Tab` or `Enter` insert the highlighted one in place of the argument typed so far. The command's own code runs for each request, so a slow command may show nothing: an answer that takes longer than 1.5 seconds is dropped. Built-in commands such as `/model` and `/login` have no argument completion. The suggestions are checked against the text when they arrive, so typing on while one is pending never inserts an outdated one, and pressing `Enter` before the list appears sends the message as usual.
- Typing `@` shows the paths of workspace files and folders. Selecting one inserts the relative path into the input without the `@` you typed (an `@` that is part of the name stays, as in `@scope/pkg.json`). A path that contains whitespace or CJK punctuation is inserted in quotes, as `"relative path"`; if you start with `@"`, every path is quoted. A path that starts with `!` is inserted as `./!name`, and a file directly under `/` as `"/name"`, so that neither reads as a command at the start of a prompt. After a file the input gets a space and the list closes; Backspace right after it removes the space and brings the search back (not for a quoted path). Selecting a folder (its path ends with `/`) keeps the list open and searches inside that folder. Inside quotes a space does not close the list; a closing `"` or a line break does.
  - What you type is matched fuzzily against the whole path: its characters only have to appear in that order. A file whose name starts with your text comes first, then a name that contains it, then a folder name that contains it, and last the scattered matches; at equal rank a folder comes before a file. When the text up to its last `/` names a listed folder, only that folder is searched; when it names none, the whole text is matched against the whole path. Right after `@` or a folder, the shallowest entries come first. At most 100 candidates are shown.
  - Paths excluded by the VS Code settings `files.exclude` and `search.exclude` (entries set to `true`; an entry with a `when` condition is ignored) and everything under `node_modules` are left out. `.gitignore` is not read. The settings are read for the whole window, not per folder of a multi-root workspace. A folder is listed only when a listed file lies inside it, so an empty folder, a folder whose files are all excluded, and a folder beyond the first 5000 files do not appear.
  - The list is built from the first 5000 workspace files. When a workspace has more, a note at the end of the list says that some files may be missing; add the folders you do not need to `files.exclude` or `search.exclude` to bring the rest in.

## Slash commands

Type `/` in the input, or press the **/** button, and pick a command from the [command menu](#command-menu). Commands that need a value (a name, a path) take it after the command. Here are the commands by where they come from. The first table is the commands Pi Studio has built in; they are always listed. The second is the commands that extensions, skills and prompt templates add. For a line that starts with a project or mode prefix, and for the error shown for an unknown name, see [Unrecognized commands](#unrecognized-commands).

### Built-in commands

| Command             | What it does                                                                                                                         | Details                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `/new`              | Start a new session in a new tab. The model and the thinking level carry over                                                        | [sessions.md](sessions.md#session-commands)                                            |
| `/compact`          | Compact the conversation context. Text after the command goes to the summarizer as instructions                                      | [sessions.md](sessions.md#session-commands)                                            |
| `/model`            | Open the model selector. A word after it is typed into the search box                                                                | [Choosing a model](#choosing-a-model)                                                  |
| `/thinking`         | Set the thinking level, `/thinking high`; on its own, open the list of levels                                                        | [Thinking level](#thinking-level)                                                      |
| `/export`           | Export the session as HTML, or as JSONL when the file name ends in `.jsonl`                                                          | [sessions.md](sessions.md#session-commands)                                            |
| `/share`            | After asking, upload the current branch as a Radius artifact or a secret GitHub gist                                                 | [security.md](security.md#sharing-a-session-share)                                     |
| `/changelog`        | Show pi's changelog in a card                                                                                                        | [sessions.md](sessions.md#session-commands)                                            |
| `/session`          | Show information and statistics of the session                                                                                       | [sessions.md](sessions.md#session-commands)                                            |
| `/copy`             | Copy the last answer of the assistant                                                                                                | [Copying conversation content](#copying-conversation-content)                          |
| `/fork`             | Pick one of your messages from a list and fork the session from it                                                                   | [sessions.md](sessions.md#session-commands)                                            |
| `/import`           | Import a session from a JSONL file                                                                                                   | [sessions.md](sessions.md#importing-a-session)                                         |
| `/bash`             | Run a shell command; the output is added to the conversation, so the model sees it                                                   | [Running a shell command](#running-a-shell-command)                                    |
| `/bash!`            | Run a shell command; the output is kept out of the model's context                                                                   | [Running a shell command](#running-a-shell-command)                                    |
| `/resume`           | Pick an earlier session and resume it                                                                                                | [sessions.md](sessions.md#session-commands)                                            |
| `/name`             | Set the name of the session; on its own, ask for it in a dialog                                                                      | [sessions.md](sessions.md#session-commands)                                            |
| `/reload`           | Reload extensions and settings                                                                                                       | [settings.md](settings.md)                                                             |
| `/debug`            | Show debug information (session, model, environment)                                                                                 | [sessions.md](sessions.md#session-commands)                                            |
| `/tree`             | Open the session tree                                                                                                                | [sessions.md](sessions.md#session-commands)                                            |
| `/trust`            | Trust or stop trusting the project resources in this workspace's `.pi/` folder                                                       | [security.md](security.md#project-trust-piprojecttrustrequireexplicittrust-default-on) |
| `/auth`             | Open the Auth panel: keys and sign-in                                                                                                | [authentication.md](authentication.md#sign-in-the-basic-flow)                          |
| `/login`, `/logout` | Open the same Auth panel. `/login <provider>` starts the sign-in of that provider                                                    | [authentication.md](authentication.md#sign-in-the-basic-flow)                          |
| `/tools`            | Open the Tools panel: switch the tools of `tools.yaml` on and off                                                                    | [custom-tools.md](custom-tools.md#enabling-and-disabling-tools)                        |
| `/providers`        | Open the Providers panel: the providers and models of `models.json`                                                                  | [providers.md](providers.md#what-you-can-edit)                                         |
| `/settings`         | Open the settings panel                                                                                                              | [settings.md](settings.md#settings-panel-settings)                                     |
| `/help`             | Open the command menu                                                                                                                | [Command menu](#command-menu)                                                          |
| `/hotkeys`          | Show the keys Pi Studio has                                                                                                          | [Keyboard shortcuts of the chat](#keyboard-shortcuts-of-the-chat-hotkeys)              |
| `/sessions`         | Open the Session Dashboard                                                                                                           | [sessions.md](sessions.md#session-dashboard)                                           |
| `/browser`          | Browser Access: show its state and run its operations (`open`, `power url`, `restricted on`, and so on)                              | [Opening the chat in a browser](#opening-the-chat-in-a-browser)                        |
| `/checkpoint`       | Take a manual git checkpoint (a feature of [Git Checkpoint](checkpoint.md), off by default); `/checkpoint my-label` gives it a label | [checkpoint.md](checkpoint.md#creating-checkpoints)                                    |

### Commands from extensions, skills and prompts

An extension's command is listed only while its extension is on, and most extensions are off by default (the **On by** column names the setting). After switching one on, run `/reload`.

| Command                                                                                                                                                                  | What it does                                                                                                  | On by                                                                                                         | Details                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `/handoff <goal>`                                                                                                                                                        | Summarize the conversation into a prompt for a new session; you edit it in a dialog                           | `pi.handoff.enabled` (on)                                                                                     | [sessions.md](sessions.md#hand-off-to-a-new-session-handoff)                            |
| `/btw <question>`                                                                                                                                                        | Ask a side question that is not recorded in the conversation                                                  | `pi.btw.enabled`                                                                                              | [sessions.md](sessions.md#side-questions-btw)                                           |
| `/remove`                                                                                                                                                                | Delete the current session and its child sessions, after asking                                               | `pi.remove.enabled`                                                                                           | [sessions.md](sessions.md#removing-the-current-session)                                 |
| `/worktree [path\|none]`                                                                                                                                                 | Bind the session's tools to a git worktree, or unbind them                                                    | Always (not on a Restricted access page)                                                                      | [sessions.md](sessions.md#binding-a-session-to-a-git-worktree)                          |
| `/usage-resume [cancel\|now\|status]`                                                                                                                                    | Show the automatic resume after a usage limit (`status`), cancel it (`cancel`) or send it now (`now`)         | Always listed; a wait starts only with `pi.usageLimitResume.fiveHour` or `pi.usageLimitResume.weeklyOrLonger` | [usage-limit-resume.md](usage-limit-resume.md#usage-resume)                             |
| `/kanban`                                                                                                                                                                | Open the task board of the taskflow projects                                                                  | `pi.taskflow.enabled` and `pi.taskflow.kanban.enabled`                                                        | [kanban.md](kanban.md)                                                                  |
| `/progress`, `/pj-rules`                                                                                                                                                 | taskflow: manage a project's task progress in plain words (`/progress`); view or edit its rules (`/pj-rules`) | `pi.taskflow.enabled`                                                                                         | [taskflow.md](taskflow.md#record-progress-progress)                                     |
| `/subagent [agent] [task]`, `/@<agent name>`                                                                                                                             | Hand a task to a subagent                                                                                     | `pi.subagent.enabled`                                                                                         | [subagent.md](subagent.md#usage)                                                        |
| `/mcp`                                                                                                                                                                   | Open the MCP manager                                                                                          | `pi.mcp.enabled`                                                                                              | [mcp.md](mcp.md#manager)                                                                |
| `/llama`                                                                                                                                                                 | Manage the models of a llama.cpp router server                                                                | Always                                                                                                        | [providers.md](providers.md#the-built-in-llamacpp-provider)                             |
| `/wiki-init`, `/wiki-query`, `/wiki-view`, `/wiki-view-stop`, `/wiki-file`, `/wiki-ingest-docs`, `/wiki-ingest-sessions`, `/wiki-lint`, `/wiki-promote`, `/wiki-reindex` | llm-wiki: create, query, browse and maintain a knowledge-base wiki                                            | `pi.llmWiki.enabled`                                                                                          | [llm-wiki.md](llm-wiki.md)                                                              |
| `/skill:<name>`, `/<skill name>`                                                                                                                                         | Run a skill. Skills are listed in the menu while `pi.enableSkillCommands` is on (the default)                 | A skill file                                                                                                  | [skills.md](skills.md#run-a-skill)                                                      |
| `/<prompt name>`                                                                                                                                                         | Send a prompt template with its text filled in                                                                | A prompt template file                                                                                        | [skills.md](skills.md#prompt-templates)                                                 |
| `/pi-studio-env`, `/pi-studio-caddy`                                                                                                                                     | Skills of Pi Studio itself: the environment-facts block, and the Caddy setup for Browser Access               | Offered by Pi Studio when they apply                                                                          | [env-preamble.md](env-preamble.md), [browser-access.md](browser-access.md#set-up-caddy) |

## Your messages: edit, fork and copy

Hover a turn of the conversation (a message of yours and the reply to it). Buttons appear at the top right of its first message.

![The pointer on a message of yours: the buttons ✏ (Edit & resend), ⎇ (Fork from here) and 📋 (Copy turn) appear at its right](../images/chat-message-actions.png)

| Button | Tooltip        | What it does                                                                                                                                                                                                                                                                                      |
| ------ | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ✏      | Edit & resend  | Turns your message into a text box with **✕** (Cancel) and **✓** (Send edited message). `Enter` or **✓** sends, `Shift+Enter` starts a new line, `Esc` or **✕** gives up. Sending starts a new branch from that point ([Switching branches in the timeline](#switching-branches-in-the-timeline)) |
| ⎇      | Fork from here | Makes a new session from the conversation before this message and puts the message's text in its input, so you can reword it ([sessions.md](sessions.md#session-commands))                                                                                                                        |
| 📋     | Copy turn      | Copies the whole turn at once ([Copying conversation content](#copying-conversation-content))                                                                                                                                                                                                     |

![A message in edit mode: a text box with the text of the message, and ✕ (Cancel) and ✓ (Send edited message) under it](../images/chat-message-edit.png)

**✏** and **⎇** are only on a turn that starts with a message of yours. **✏** and the branch buttons wait while the agent is responding: an edit sent during a run is refused with `Cannot create branch while agent is streaming`. A command that only Pi Studio runs, such as `/new`, cannot be sent from an edited message ([Unrecognized commands](#unrecognized-commands)). Images attached to the original message are sent again with the edit ([troubleshooting.md](troubleshooting.md#edited-resend-carries-over-attached-images)). The full list of the parts of a message is in [The timeline](chat-screen.md#the-timeline).

## Switching branches in the timeline

When a message has more than one version at the same point in the session (for example after you edit one and resend it, or send from an earlier point chosen in `/tree`), each version starts its own branch. A user message that has other versions shows `‹ n/m ›` beside it: this is version n of m, counted in the order the versions were written to the session file. The control is always visible.

- `‹` and `›` (tooltips **Previous version** and **Next version**) move to the neighbouring version. The session moves to the last message written in that version's branch, so the timeline shows the branch to its end. The buttons stop at the ends; they do not wrap around.
- Every chat surface that shows the session repaints, as after a move in the [session tree](sessions.md). The surface where you pressed scrolls to the message and highlights it for two seconds.
- If the branch you moved to ends with your message and no reply, that message's text is put into the input when the input is empty (a draft is never overwritten), as when you pick that message in `/tree`.
- The buttons are disabled while the agent is responding, while the session is compacting, while a message is open for editing in the timeline, and until a switch you just made has finished. The switch runs the same session-tree handlers of the extensions as a move in `/tree`; see [usage-limit-resume.md](usage-limit-resume.md) for the one that can cancel a wait.
- Messages count as versions, and so do custom messages that an extension marks as shown, even when the timeline does not draw them. Entries that never show in the timeline (a model change, a label, a branch summary, the system prompt that pi records before a message) neither add a version nor separate two.
- A branch point is offered only when the message after it on the current path is your own message. When it is another kind of message (a custom message, a tool result), or the message is older than a compaction and no longer in the timeline, switch in the session tree instead.
- Where you switched to is not saved. Reopening the session shows the branch that was written last.

### The branch row

When the end of the session is itself a branch point, a row appears at the end of the timeline with `‹ n/m ›`, the first line of the version you are on and the note `A message sent now starts a new branch here.` This happens, for example, after you switch to a branch that ends with your message and no reply, or after you pick a user message in `/tree`.

- Sending a message starts a new branch from that point. The row is hidden while the agent is responding and once a message follows it. The row's buttons are disabled in the same cases as the buttons of a message.
- When the version you are on has messages after it, its number is a button: pressing it goes back to that branch's continuation.
- When Pi Studio does not know which version you are on (after reopening the session, for example), the number shows `–`, `‹` is disabled and `›` moves to the first version.

The controls work the same in [Browser Access](browser-access.md) and in the separate web host.

## Copying conversation content

- **Copy buttons** (the row above the input, see [Rows above the input](chat-screen.md#rows-above-the-input)): **Copy last** copies the last assistant message, **Copy all** the entire conversation, and **Copy turn** opens a **Copy Turn** list of the turns of the conversation (the role, a short preview and, for a turn of several blocks, the number of blocks), where the turn you pick is copied. They read the session of the surface whose button you press: the active tab of the session tab strip in the sidebar, the tab's own session in an editor tab (`/copy` does the same).
- **Copy session ID** (a # icon in the toolbar, right after the Simple mode button): copies the id of the session the surface shows to the clipboard. It is in the sidebar, in an editor tab and in the [browser page](browser-access.md), and appears once the surface shows a session. A ✓ shows for a moment after it copies. When the clipboard refuses the write or is not available, a card titled "Session ID" shows the id instead. Its **Copy** button tries the write again; if that fails too, the button shows "Copy failed: copy by hand" and the id is selected, so that you can copy it by hand.
- **Per-turn clipboard icon** (📋, tooltip `Copy turn`): appears when you hover the first message of a turn in the timeline; one click copies that turn at once, with no list, in markdown format (text + thinking + tool calls, with token usage). A ✓ shows for a moment after it copies.
- Thinking is copied even when `pi.hideThinkingBlock` hides it: the copy buttons and the per-turn icon copy what the session holds, not only what is shown.
- A [Mermaid diagram](#mermaid-diagrams) is copied as its ` ```mermaid ` code block, not as the drawing.
- A tool call is copied with its input and the text of its result. The images in the result are not copied.
- `/copy` copies the last assistant answer text in the same session. It skips a message only if it did not end normally and has no non-blank text block; a partial reply with text is copied. A normally ended message with no non-blank text stops the search: nothing is copied and a notification says so.

## Search within the conversation

![The chat search bar (`Ctrl+F`) with its match counter, navigation arrows and the `all` checkbox](../images/chat-search.png)

Press `Ctrl+F` while the chat panel is focused to open a search box in the top-right of the panel (this is separate from VS Code's editor find). In the sidebar the box opens just below the session tab strip, so it does not cover the tab list button at the right end of the strip.

- Type to highlight every match in the currently displayed session; a counter (e.g. `2/6`) shows the current position.
- `Enter` / `Shift+Enter` move to the next / previous match, wrapping around. The view scrolls to the current match, opening any collapsed section (including inside a scrollable tool-output box) so the match is visible.
- The `all` checkbox widens the scope: off (default) searches user, assistant, and tool-output text; on also includes thinking blocks and system notices. While `pi.hideThinkingBlock` hides the thinking blocks, `all` does not count their text, since a match there could not be shown.
- While [Simple Mode](#simple-mode) hides the tool rows, their text is not counted, whether `all` is on or off, for the same reason. A form of the `ask_user` tool that waits for your answer stays visible, so its row is still searched. Toggling Simple Mode while the box is open counts the matches again and moves to the first one.
- The text of the `‹ n/m ›` controls and of the [branch row](#the-branch-row) is not searched.
- `Esc` clears the query on the first press and closes the box on the second.
- While the box is open the match set is frozen — messages that stream in afterward are not counted until you edit the query.

Matches are found within each block of message text, so a query spanning an inline style boundary (for example across a file-path link, bold text, or inline code) still matches. A query spanning separate paragraphs or messages will not.

## When the agent asks you something

A session can stop and wait for your answer: a confirmation from a guard, a question from the agent, or a decision of a workflow. The question appears where the session is shown. A session that is not shown waits, and its tab gets an orange dot ([Status dots of sessions](chat-screen.md#status-dots-of-sessions)).

### A question from a tab you are not viewing

A question that a session asks — a confirmation (the [Permission Gate](security.md#permission-gate-pipermissiongateenabled-default-off) or [Shell Review](security.md#shell-review-piworkspacesandboxshellreview-default-off) asking about a command, for example), a text input, a choice list that the agent or an extension opens, or a form of the agent's `ask_user` tool ([below](#questions-from-the-agent)) — appears only where that session is shown. It never appears on a view that shows another session, and you cannot answer it from there.

When the sidebar shows tab A and a background tab B asks a question, B's run waits and the question is held:

- B's tab in the sidebar's tab strip gets an orange ● before its name (tooltip "Waiting for your answer"; for a confirmation it is "Waiting for your permission", and for what an extension marked as an authentication step, "Waiting for authentication"). The ● stays until the question is answered or cancelled, also while a view shows it.
- A notification appears once for that question: `"<tab name>" is waiting for your answer. Open its tab to answer.` (`is waiting for your permission` for a confirmation, `is waiting for authentication` for an authentication step). It follows the rule of other notices from a run ([browser-access.md](browser-access.md#notifications-and-confirmations)); it may not reach a browser page. An editor tab or a browser page that shows another session has the line described below.
- On the start page of [Browser Access](browser-access.md), B's row under "Open in VS Code" gets the same orange ●.
- Switching to B in the sidebar shows the question. Answer it and B's run continues. A choice list does not cover the tab strip, so you can switch away before answering: the list is hidden without being answered, and it appears again when you switch back to B. A confirmation and a text input cover the whole view until you answer, which blocks clicks on the tab strip; answer or cancel it first. If a view is switched to another session some other way before you answer (for example by choosing an open tab with `/resume`), the question is hidden the same way and appears again when that view shows B. Switching tabs does not repeat the notification.
- Closing B's tab while it waits cancels the question, as declining it does (a command waiting on the Permission Gate is blocked).
- An editor tab and a browser page have no tab strip. While one of them shows another session, a line appears over the top right of its chat: an orange ●, `"<tab name>" is waiting for your answer` (or `for your permission`, `for authentication`, by what that tab waits for), `(+N)` when N more tabs wait of any of the three kinds, an **Open** button and a **×** button. It names the first waiting tab in the order of the tab strip.
  - The line lies over the top of the chat and covers the top right of the timeline while it is shown. Showing or hiding it moves neither the timeline nor the input, and the input keeps the keyboard focus, so it does not interrupt what you read or type. Pressing its buttons with the mouse leaves the cursor in the input.
  - **Open** takes you to B. A browser page moves to B's tab (that page only; other pages that show its session stay where they are), and the question appears there. An editor tab opens B in an editor tab of its own, or brings that editor tab forward; the editor tab you were in keeps its session.
  - **×** hides the line until another tab starts waiting. Reloading the view shows the line again while a tab still waits.
  - The line goes when the question is answered or cancelled, and when the view comes to show B. It names only sessions that have a tab; the separate [web host](web-host.md) has one tab, so there is no other tab for it to name.
  - The start page of Browser Access also shows the question with the ● in B's row; the list does not refresh itself, so reload the list to see it.

Other changes that come with it:

- A new question of tab A no longer cancels a question that B holds. A new question replaces only an earlier question of the same kind in the same session. Forms of the `ask_user` tool never replace each other.
- Reloading a VS Code view (**Developer: Reload Webviews**) cancels only the questions of the session that view showed. Another session's questions stay waiting.
- Closing or reloading the last browser page that shows a session that has a tab in VS Code no longer cancels the session's questions: they are held as above, and a page that shows the session again shows them. If the session has no tab, they are cancelled as before.
- A session that no view shows and that has no tab cannot show a question, so a question it asks is cancelled at once and its operation does not run.

### Questions from the agent

With `pi.askUser.enabled` or `pi.taskflow.enabled` on, the agent can ask you questions with its `ask_user` tool, to get your approval before an action, to let you choose between alternatives, or to get information only you have. The questions appear as a form at the tool call in the chat:

- Each question shows its short heading, its full text, and its options with their descriptions. A question that takes several answers has checkboxes; the others have radio buttons.
- Every question also has an **Other** field. For a single-choice question, picking **Other** or typing in the field answers with that text instead of an option. For a multiple-choice question, the text is sent together with the options you checked.
- **Send** becomes available once every single-choice question has an option or an Other text. A multiple-choice question can be sent with nothing checked. All questions of the form are sent together.
- **Close without answering** ends the tool call without answers. The agent is told that you did not approve.
- After you answer, the tool call shows the answers.
- The form waits in its own session like the questions above: in a background tab it is held, the tab gets the orange ● (an editor tab or a browser page that shows another session gets the line described above), a notification appears once, and the form appears when you switch to that tab. A session can have several forms waiting, each at its own tool call.
- Text typed into the chat input while a form waits is sent to the agent as a steering message, not as an answer. Answer in the form.
- Reloading the view that shows the session (**Developer: Reload Webviews**) cancels its waiting forms, as it cancels its other questions. The agent is told that you did not answer.
- With [Simple Mode](#simple-mode) on, a form that waits for your answer is still shown. Once you answer it, it is hidden like the other tool rows.
- Child sessions (subagent, skill-fork) never get the tool.

taskflow's `/progress` and `/pj-rules` ask for approval with the question tool the host provides; in Pi Studio that is `ask_user`. The bare pi CLI has no question tool, so there they ask in the chat and act only when your next message approves. They go ahead only on a clear approval: an answer that adds conditions, such as text typed in **Other**, cancels, so run the command again with your conditions. llm-wiki's `/wiki-promote`, `/wiki-file`, `/wiki-ingest-docs` and `/wiki-ingest-sessions` ask for approval the same way ([Troubleshooting](llm-wiki.md#troubleshooting)).

### xml-wf decisions

When an xml-wf workflow needs your decision, the main session can show it with the built-in `xmlwf_present_decision` tool. Choose an option in the dialog, or enter text in the multiline editor when the workflow asks for it. If **Enter an alternative** is offered, choose it to open the editor. Dismiss the dialog to leave the request pending.

The tool writes the answer through xml-wf and returns only a status (with the answer file path on success). It does not return the question, choices or answer to the conversation. The tool needs `uv` on the extension host's PATH and a compatible xml-wf skill under the Pi agent directory (`skills/xml-wf`). If the tool cannot present or save the decision, follow the request and answer paths the workflow shows instead.

## Session-local input

A new chat starts with project and mode `(none)`. Switching sessions restores each session's unsent selection and draft on that surface, including an explicit project `(none)`; it does not copy the other tab's values. Saved projects are restored on resume. See [role-mode.md](role-mode.md#selection-lifetime) for prefix editing and when a mode is consumed.

A message is tied to the chat where sending began. If that chat changes before dispatch, the send is cancelled or refused rather than redirected. A binding refusal can offer **Restore unsent message** in the original chat; it restores the last captured message and attachments only while that chat has no newer body text. It never overwrites the draft of another chat. The offer ends when you dismiss the banner or send another message from that chat. Restoring also puts the cursor back in the input. A message refused because a response that this chat did not start is running offers the same restore (see [Sending input while the agent is streaming](#sending-input-while-the-agent-is-streaming-steer--follow-up)). Unsent choices are not persisted across a WebView/window reload.

## Simple Mode

A toolbar toggle hides tool-call messages from the timeline so only user and assistant text messages are shown. Nothing is deleted — the messages are only visually hidden. A form of the agent's `ask_user` tool that waits for your answer is the exception: it stays visible until you answer it ([Questions from the agent](#questions-from-the-agent)).

The sidebar and editor tabs open with Simple Mode off. A browser page ([Browser Access](browser-access.md), and the separate web host) opens with it on. The toggle changes it for that page only, and reloading the page turns it on again.

## Transcript notices

The pi CLI can print short lines about what a session cost or lost: a prompt-cache miss, the refreshes of cache warming, the cost of a compaction, and reasoning a provider left out. Pi Studio shows the same four kinds as one-line items in the timeline. They are **off by default**; each has its own switch in the **Notices** section of [the settings panel](settings.md#transcript-notices) (`/settings`), and the switches are the `notices.*` keys of the global `settings.json` that the pi CLI reads too. A change shows in open sessions right away.

| Setting (`notices.…`) | Line, in the words of the pi CLI                                                                                                                                         | Where it is                                                                                                | Shown when                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cacheMisses`         | `Cache miss: 45k tokens re-billed (~$0.12)`. After a model switch: `Cache miss after model switch: …`. After a pause of 5 minutes or more: `Cache miss after 7m idle: …` | Right after the response that paid for the miss                                                            | At least 20k tokens or $0.10 were re-billed. The cost part appears from $0.01. Not for a response that ended with an error or was stopped                                                         |
| `cacheWarming`        | `Cache warmed (note): $0.0012`, in dim text without the orange bar of the others                                                                                         | Where the refresh was recorded. Refreshes in a row with the same note become one line with the costs added | A refresh of [cache warming](settings.md#cache-warming) was billed. It also appears when the refresh happens between your messages (`idle`)                                                       |
| `compactionCosts`     | `Compaction: 120k tokens billed (~$0.30)`, or `Branch summary: …`                                                                                                        | After the compaction summary in the timeline; a branch summary at its own place                            | The compaction or branch summary recorded what it billed. Only the latest compaction is in the timeline, so the cost of an earlier one is not shown                                               |
| `reasoningDrops`      | `Anthropic dropped 2 thinking blocks: <reason> (details in session)`; for OpenAI, `OpenAI dropped 1 reasoning item: …`                                                   | Right after the response whose request had the blocks left out                                             | The provider reported blocks it left out of the request. A later response that reports the same or a smaller count is not shown again. Not for a response that ended with an error or was stopped |

How they behave:

- **They are worked out from the session each time the timeline is drawn, and are not saved.** Switching a setting off removes the lines at once, and switching it on adds the lines of the part of the session that the timeline shows, including a session you reopened: a line does not need to have been on the screen when the response arrived.
- **They are not messages.** A line has no edit or fork button and is not sent to the model.
- **They appear wherever the timeline appears**: the sidebar, an editor tab and a [Browser Access](browser-access.md) page. The separate [web host](web-host.md) has no settings panel, so set the keys in `settings.json` by hand there.
- **The old `showCacheMissNotices` setting** is read by pi as the four new switches, so Pi Studio has nothing to move.
- **Project settings win.** A trusted workspace's `.pi/settings.json` can set `notices` too, and then it decides what the session shows; the panel edits only the global file.
- **The pi CLI differs a little**, see [cli-differences.md](cli-differences.md#transcript-notices).

## Mermaid diagrams

A ` ```mermaid ` code block in an assistant reply, or in a thinking block you have expanded, is drawn as a diagram made of box-drawing characters, as the pi CLI does (Pi Studio uses the same renderer, `lovely-mermaid`). Flowcharts (`graph` / `flowchart`), state, class, ER and sequence diagrams, pie charts, mindmaps, timelines and git graphs are drawn. Pi Studio does not draw a graphical (SVG) diagram.

- The code block is shown as written when the diagram type is not one of those, when the source cannot be read, when the drawing is wider than the chat column, and when the source is longer than `markdown-mermaid.maxTextSize`. When you change the width of the panel, diagrams are drawn again at the new width, so one that did not fit can appear when you widen the panel.
- When a finished flowchart has lines that the renderer could not read, the code block is shown as written, with a `Mermaid diagram not rendered: …` line under it.
- Only code blocks at the top level of a reply are drawn. A code block inside a list item or a quote stays as written.
- The diagram uses the inline-code style of the chat, so it follows the light/dark theme. Frames are dim and connectors use the theme's terminal cyan; colors a diagram sets with `classDef` are drawn as written. In a high contrast theme the diagram has no colors. How well its lines join up depends on the font. Rows with wide (CJK) characters can drift out of line.
- The label of a node with `click <node> "https://…"` is a link: clicking it opens the address in your browser. Only http and https addresses become links; any other target is shown as plain text.
- pi's `markdown.mermaid` in `settings.json` controls when diagrams are drawn. Pi Studio reads the same key as the pi CLI:
  - `streaming` (default): drawn while the reply streams
  - `final`: drawn once the reply is complete
  - `off`: never drawn
- Two of VS Code's `markdown-mermaid.*` settings also apply here:
  - `markdown-mermaid.languages` (default `["mermaid"]`): which code-block languages count as Mermaid
  - `markdown-mermaid.maxTextSize` (default `50000`): longer sources are not drawn
- The other `markdown-mermaid.*` settings (themes, zoom controls, height) are for the graphical diagrams of VS Code's Markdown preview, and have no effect here.
- A chat view reads these settings when it starts. After a change, reload the window (or run **Developer: Reload Webviews**).
- Differences from the pi CLI: Pi Studio also draws diagrams in thinking blocks (the CLI leaves those as code blocks). The `/btw` answer is not drawn.

## Link targets

pi's `markdown.showLinkUrls` (default off) shows where a Markdown link in an assistant reply points: the target follows the link text in parentheses, as in `guide (docs/guide.md)`. Pi Studio reads the same key as the pi CLI. In the settings panel it is the **Show link URLs** row of **General**.

- No target is shown when the link text already is the address, such as `<https://example.com>` or a bare URL, nor for an email address written as `<me@example.com>`.
- The target is plain text in a dim color, not a link: clicking it does nothing. What a click on the link itself does is described in [Markdown links](#markdown-links).
- Targets appear once the reply has finished, not while it streams. They are shown in thinking blocks you have expanded too.
- The copy buttons copy the Markdown as written, without the targets. Selecting text and copying it copies what is on screen, targets included.
- The value is read from the global `settings.json` and, in a trusted project, from the project's `.pi/settings.json`, whose value wins. The panel saves it to the global file.
- When a change applies: from the settings panel, the open chats change at once. After you edit `settings.json` by hand or change the setting in the pi CLI, run `/reload` in the chat (or reload the window; **Developer: Reload Webviews** does not read the file again). In [Restricted access](browser-access.md#restricted-access) a change reaches the members' pages after you restart it (`/browser restricted restart`); the pages connect again by themselves, and members cannot run `/reload`.
- Differences from the pi CLI:
  - With the setting off, the CLI still shows the target of a link it cannot open (a missing file, `#section`); Pi Studio shows none.
  - The CLI shows targets while the reply streams.
  - Pi Studio shows a percent-escaped target decoded (`%20` as a space).
  - A link whose text is its address in code style (``[`src/a.ts`](src/a.ts)``) shows no target.
  - Links in your own messages and in the changelog card show no target.
  - The `/btw` answer shows no target, as in the CLI.
- What a click on a file path does is described in [File-path links](#file-path-links). A Markdown link to a file works the same way ([Markdown links](#markdown-links)).

## File-path links

File paths that appear in your messages, in the assistant's replies, and in tool-execution output are turned into clickable links. Clicking one opens the file in an editor, jumping to the line (and column) when the path is written as `path:line` or `path:line:col`.

- A path is recognized by shape — a known file extension, optionally with `/`-separated directories. Recognition does not check that the file exists. A leading `~/`, drive letter (`C:\`, `C:/`) or `/`, and a first segment that starts with a dot (`.claude/…`, also right after `./` or `../`), are part of the link.
- Resolution is against the folders you have open (for a session bound to a git worktree, the worktree first, unless its binding has stopped; then the session's folder, then the workspace folders). A path found there as written opens directly. A bare file name, or a relative path not found as written, is looked up by name under those folders: if one file has that name, it opens and the status bar shows which file it was; if several do, a picker lists them (only the first 50 when more files have that name). A path that cannot be opened shows a notice saying why, instead of doing nothing.
- An absolute path outside the open folders (including one starting with `~/`) is not looked up by name; clicking it shows a notice. If the agent references files in a repository that is not in your workspace, add that folder.
- Because recognition is by shape, an occasional non-file token shaped like a filename (e.g. `Node.js`) may render as a link. Clicking it shows a "no such file" notice — unless a file of that name is under the open folders, in which case that file opens (or is listed in the picker).
- In the assistant's replies, Markdown rendering drops a `\` that comes before a punctuation character outside inline code, so a Windows path such as `C:\Users\me\.claude\CLAUDE.md` is already broken before it becomes a link. Clicking it shows a notice and does not open another file. A path inside inline code, a path written with `/`, your own messages, and tool output are not affected.
- In a path that contains non-ASCII characters, spaces, `%VAR%` or `$VAR`, or that directly follows a character such as `=`, only the last part becomes the link. That part is looked up by name and can open a different file of the same name; the status bar then shows the file that was opened.

### Markdown links

A Markdown link in an assistant reply whose destination is a file (`[guide](docs/guide.md)`) does what a click on that path in the text does: it opens the file in an editor (in [Power access](browser-access.md#power-access) it shows the file in a card; in [Restricted access](browser-access.md#restricted-access) it downloads the file). The same lookup, the same notices and the same limits apply. This covers the replies and the thinking blocks you have expanded; the `/btw` answer and the changelog card are left as they were. A link can be clicked as soon as it is drawn, also while the reply streams.

- The destination is read as a file when it is a path as written (`src/a.ts`, `./a.ts`, `../a.ts`, `a.ts`, `/abs/a.ts`, `~/a.ts`, `C:/a.ts`, `C:\a.ts`) or a `file:` URL (`file:///C:/a.ts`; one that names a host other than `localhost` is not a file of yours). Any extension works, and the file does not need to exist: a missing one gives the notice a path gives.
- A line (and column) follows the path as `:12`, `:12:3` or `:12-15`, or as `#L12`, `#L12C3` or `#L12-L15` (the first position is used). Other text after `#` (such as a heading's name) is dropped and the file opens at its top. A `?query` is dropped.
- Percent-escapes (`%20` for a space, escaped Japanese letters) are decoded. A path with a space can be written with `%20` or wrapped in `<…>` (`[x](<docs/my file.md>)`).
- A destination that is only `#…` (or empty) points inside the page and does nothing, as the page has no place to go to.
- `http`, `https`, `mailto` and other kinds of address are left as they were; in a browser page they open in a new tab. Right-click and drag are left as they were too.
- A middle click on a link to a file or inside the page does nothing.
- A bare name (`[README](README.md)`) is looked up by name like a bare file name in the text, so it can open a file of that name from another folder of the workspace; the status bar shows which one.

## IDE integration commands

| Command                      | What it does                                                                                                                                                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Pi: Add Current File`       | Insert `@relativePath` into the chat input. Available from the editor context menu, the Explorer context menu (uses the clicked file), and the Command Palette.                                                  |
| `Pi: Add File`               | Open a file picker and insert `@path` references.                                                                                                                                                                |
| `Pi: Send Selection`         | Insert `@path:L1-L2` for the current editor selection.                                                                                                                                                           |
| `Pi: Open Settings`          | Open the settings panel (same as `/settings`): pi's `settings.json` settings such as network, privacy, default tools and the thinking level per model. See [settings.md](settings.md#settings-panel-settings).   |
| `Pi: Bind Chat to Worktree…` | Bind the session of the tab you are looking at to a git worktree under its working directory, or remove the binding. See [Binding a session to a git worktree](sessions.md#binding-a-session-to-a-git-worktree). |
| `Pi: Fix Diagnostics`        | Collect workspace errors/warnings and send them as a prompt.                                                                                                                                                     |

## Writing a prompt in an editor

For a long or carefully edited prompt, write it in a VS Code editor instead of the input box. This replaces the pi CLI's external editor (`Ctrl+G`), which needs a terminal.

1. Run **`Pi: Compose in Editor`** from the Command Palette. The text in the input of the chat you are looking at opens as an untitled Markdown document beside it. The input keeps its text.
2. Edit the document.
3. Run **`Pi: Use Editor Content as Prompt`**. The document's text replaces everything in the input of the chat it came from, and the chat gets focus. Send it from there as usual. You can run the command again after more edits.

Closing the document without running the second command changes nothing: the input keeps whatever it had. If the chat now shows another session, the text is not inserted and a warning says so; switch back to the session you started from and run the command again. Neither command has a default key, because the keys that suit them (such as `Ctrl+G`, VS Code's Go to Line) are taken in the editor. Assign your own in **Keyboard Shortcuts** if you want one; the commands are listed there by their titles.

## Keyboard shortcuts

| Shortcut        | Action                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------ |
| `Ctrl+Alt+3`    | Open Pi chat panel                                                                               |
| `Ctrl+Alt+L`    | Send selection to chat (when the editor has a selection)                                         |
| `Enter`         | Send the message (in the input). While the agent runs it does nothing: use `Ctrl+Enter`          |
| `Shift+Enter`   | New line (in the input)                                                                          |
| `Ctrl+Enter`    | While the agent runs: queue the text as a steer or follow-up, as the toggle shows (in the input) |
| `Esc`           | Stop the run (in the input, while the agent runs)                                                |
| `Ctrl+F`        | Search within the conversation (while the chat panel is focused)                                 |
| `Ctrl+Home`     | Jump to the first message (while the chat panel is focused)                                      |
| `Alt+↑`         | Jump to your previous message (while the chat panel is focused)                                  |
| `Alt+↓`         | Jump to your next message (while the chat panel is focused)                                      |
| `Ctrl+End`      | Jump to the latest message (while the chat panel is focused)                                     |
| `↑` / `↓`       | Navigate items in a chat-panel overlay (while an overlay is open)                                |
| `Enter` / `Tab` | Accept the highlighted overlay item (while an overlay is open)                                   |
| `Esc`           | Dismiss the overlay (while an overlay is open)                                                   |

The keys of the input box, `Ctrl+F` and the four jump keys are handled by the chat panel itself, not by VS Code, so they cannot be changed in Keyboard Shortcuts. The jump keys work while the focus is in the timeline, on a timeline navigation button, on the session tab strip, or on nothing in particular. This includes the tab list button at the right end of the tab strip, whether its list is open or closed: the jump keys do not open or close the list or move its chosen row, and an open list stays open. They do nothing while the focus is in a text field, a drop-down or another editable area (there the key keeps its usual meaning, such as moving the caret), while an overlay or a completion list is open, or when the jump is not available ([Timeline navigation](chat-screen.md#rows-above-the-input)).

The other keys are VS Code keybindings. To change them, or to put another Pi Studio command on a key, use VS Code's Keyboard Shortcuts and search for `pi-studio`. pi's own `~/.pi/agent/keybindings.json` is not read ([cli-differences.md](cli-differences.md)).

`/hotkeys` shows the complete list, including the shortcuts that extensions registered.

## Keyboard shortcuts of the chat: /hotkeys

![The `/hotkeys` overlay: keys bound by Pi Studio, chat-panel keys, extension shortcuts, and how to change a key](../images/chat-hotkeys.png)

`/hotkeys` (or **`Pi: Show Hotkeys`** in the Command Palette) opens a list of the keys Pi Studio really has: the keys it binds in VS Code, the keys the chat panel handles itself, and the shortcuts that extensions registered (see above). It does not reproduce the pi CLI's table, because most of the CLI's `app.*` keys do nothing in Pi Studio. The list ends with how to change a key: run **Preferences: Open Keyboard Shortcuts** and search for `@command:pi-studio`. The **Copy** button copies the list.

## Extension shortcuts

Extensions can register keyboard shortcuts with `pi.registerShortcut()`, for example to toggle a mode. Pi Studio does not bind those keys: a VS Code key binding is declared in the extension manifest, so a key an extension asks for while it runs cannot be added, and listening for it only while the chat has focus would take over keys that VS Code uses itself. Run **`Pi: Extension Shortcuts`** from the Command Palette instead. It lists the shortcuts that the extensions of the session you are looking at registered, each with the key as the extension wrote it, its description and the extension's path, and runs the one you pick. A shortcut's handler runs with the same context as that extension's commands, not the terminal context the pi CLI gives it.

The command has no default key. To use a key for it, assign one to `Pi: Extension Shortcuts` in **Keyboard Shortcuts**; you then pick the action from the list.

## Tool Loop Guard

Tool Loop Guard stops a run that keeps calling a tool the session does not have. When the model calls the same tool name three times in a row and the session has no tool of that name, the run stops. A call to a missing tool always fails with the same `Tool <name> not found` result, so repeating it cannot succeed. The same holds while codemode is on and the model calls, as a direct tool call, a tool that only codemode scripts can reach: the call always fails with a `Tool <name> is not available as a direct tool call: …` result, and without the stop the model can go on retrying. The check is always on and has no setting. It runs in the chat's own session and in subagent and skill-fork child sessions, except a child whose definition declares `extensions:` without it ([subagent.md](subagent.md#stop-confirmation-and-results)).

What it counts:

- Only the `Tool <name> not found` result and the `Tool <name> is not available as a direct tool call: …` result (the direct call of a codemode-only tool, while codemode is on), and only when the name is the same each time. A tool that exists and fails (a `bash` command that exits with an error, a call with invalid arguments) is never counted.
- A run of failures ends when any other tool call ends: a success, a failure of a tool that exists, or a call to a different missing name (which starts a run of its own at 1). Sending a new message does not end it. The count is also dropped when the session closes and when the check stops a run.

What happens when it stops a run:

- The run ends. You can send a new message afterwards.
- The chat ends the run with an error line such as `Error: This operation was aborted`. The line does not name Tool Loop Guard, and the check shows no notification and no message of its own in the chat.
- The window's developer console (**Developer: Toggle Developer Tools**, not the Webview one; Console tab; see [Where to find logs](troubleshooting.md#where-to-find-logs)) gets a warning line that starts with `[Extension Host] [tool-loop-guard] aborting:` and names the tool. The line is not in the Output panel's `Extension Host` channel.
- The same text is saved in the session as a `tool-loop-guard-abort` entry. The session tree (`/tree`) lists it as `[tool-loop-guard-abort] <text>` unless its filter is `user-only` or `labeled-only`.

If a run stopped and you did not expect it, see "A run stopped by itself, and the developer console has `[tool-loop-guard] aborting`" in [troubleshooting.md](troubleshooting.md).

## What a command leaves in the chat

Running a command adds nothing to the conversation. A command that finishes on its own — `/kanban` opening its tab, an extension-registered command showing a notification — leaves the message list untouched, so the command's own effect is what tells you it ran. Commands that send something to the model, such as skills and prompt templates, are the exception: their turn appears in the conversation as usual.

## Unrecognized commands

Submitting a slash command that isn't a known command, skill, or prompt — from the input box, "Edit & resend," or a file-attachment submit — shows an error banner naming the command instead of running it or sending it to the model. Editing a message into a command that only Pi Studio runs (for example `/new`) and resending it also shows an error banner, because the resend would otherwise send that text to the model. This is different from mid-stream input (see above), which shows an inline notice instead of an error banner. A loaded skill counts as known even when `pi.enableSkillCommands` leaves it out of the list. All of this is for a line that starts with the slash. A line with a `pj:`, `mode:` or `role:` prefix in front is handled as described below.

A built-in command that takes no arguments is not run when you type one after it (for example `/reload now`); the chat shows a notice instead of dropping the argument and running it. With a prefix in front, such a line is sent to the model as text instead, with no notice. The same goes for `/quit` and `/hotkeys` typed with an argument. `/model`, `/login`, `/export`, `/import`, `/compact`, `/name` and `/thinking` do take arguments (see [cli-differences.md](cli-differences.md)).

A leading space, tab, or full-width (ideographic) space before a slash command (for example ` /new` or `　/new`) doesn't change the outcome — it's still treated as `/new`.

A `pj:`, `mode:` or `role:` prefix in front of a command doesn't stop it from running. The project and mode selectors normally put one at the start of the input, so a single-line command is often typed behind one. A built-in command, an extension-registered command, and a `!` or `/bash` shell command run as if you had typed them alone: `pj:demo /help` runs `/help`, and `pj:demo ! ls` runs `ls`. A skill, prompt or agent command (`/<name>`, `/skill:<name>`) runs the same way only when the prefix says nothing the selection doesn't already carry: no `role:`, a `pj:` that names the project the session already has, and a `mode:` that the mode list offers. Anything else is sent to the model as literal text, prefix included, with no banner and no notice: a mistyped command (`pj:demo /hlep`), a no-argument command typed with an argument (`pj:demo /reload now`), path-like text (`pj:demo /usr/bin/env is missing`), multi-line input (a line break right after the prefix doesn't count, so `pj:demo` with `/compact notes` on the next line still runs `/compact`), a built-in, extension or `!` line sent with an attachment, a skill command with a project the session has not confirmed yet, and a `/<name>` skill while `pi.enableSkillCommands` is off. The exception is `pj:<project> /progress <sub>` and `pj:<project> /pj-rules`, and the same commands with `pj:<project>` in their arguments instead (`/progress <sub> pj:<project>`, `/pj-rules <text> pj:<project>`), each with its `/skill:` form: taskflow rewrites them to the skill command when the line is sent, even when the project isn't the session's yet (see [the board's picker](kanban.md#the-progress-picker) for what counts as the `pj:` and when nothing is rewritten). A line with no prefix, or with only a `mode:` prefix, can get one added when it's sent: a single-line `/progress …`, `/pj-rules …`, `/skill:progress …` or `/skill:pj-rules …` goes out as `pj:<selected project> <line>` when taskflow is on, a project is selected, it differs from the session's confirmed project (or none is confirmed yet), and the line has no attachment and no `pj:` after whitespace in its text, inside backticks or not. Choosing `(none)` sends `pj:none`, which clears the confirmed project. Only the sent text changes, not the input box. The mode isn't added or consumed, so it stays selected. This applies to these two skills only, also when `pi.enableSkillCommands` is off. It isn't added for steer and follow-up, for "Edit & resend," or for a line with a `role:` prefix or a `mode:` the list doesn't offer (those go the prefix route above). A `pj:` that taskflow would ignore (after the 500th character, or not a whole token, such as `pj:demo.`) still stops it, so that line is sent as typed and the project isn't set. Restore unsent message after a rejection puts back the text that was sent, `pj:<selected project>` included; if a mode is selected by then, the resend carries it and consumes it. A sentence that starts with a command that takes arguments, such as `/compact` or `/bash`, runs as that command with or without a prefix.

## Extension screens

Extensions can draw their own screens: a dialog that takes keys (for example the `/mcp` manager and its sign-in screen), widgets next to the input, and a header or footer. Pi Studio shows the text of these screens as the extension drew it.

- Colors and text styles (bold, italic, underline, strikethrough, dim) that an extension sets are shown. The 16 standard colors follow your VS Code terminal colors (`terminal.ansi*`); other colors are shown as the extension asked for them.
- Pi's own colors (the selected item in a menu, error lines) appear too, following the VS Code color theme: pi's light theme in a light VS Code theme, its dark theme in a dark one. They are pi's colors, so they do not match your VS Code colors exactly. In a high contrast theme no colors are drawn at all.
- A widget (for example a plan checklist) is drawn one row under the other, up to 8 rows; a longer one ends in an ellipsis. A widget goes above the input unless the extension asks for below it.
- A link an extension draws (for example the URL on the `/mcp` sign-in screen) opens in your browser when you click it, even where the URL wraps across lines. Only `http` and `https` links are opened; hover a link to see where it really goes. VS Code may ask you to confirm before it opens an unfamiliar site.
- Text you compose with an IME (for example Japanese) is typed into a dialog's text field when you confirm the conversion. The text being composed is not shown in the field until then.
- The cursor of a text field in a dialog is a reversed cell. Widgets, headers and footers only display text, so they do not draw reversed cells.
- An extension can mark a screen as one that waits for your answer (the `blocked` option of `ctx.ui.custom()`, for an approval screen, say). The option names what the screen waits for in its `kind`: `permission`, `question` or `auth`. While the screen is open, the session's tab shows the orange dot of that kind ("Waiting for your permission", "Waiting for your answer" or "Waiting for authentication"); a `kind` that is none of the three counts as `question`. Several open screens of different kinds show the most urgent one (permission, then authentication, then answer). Unlike a confirmation, such a screen opens only when a view shows the session at that moment: it is not opened for a tab you are not viewing, and no notification is shown. Once it is open, it stays with its session (next items). The extension's own text for the screen is not used.
- An extension screen belongs to the session that opened it, not to the view it appeared on. While the view that has the screen shows another session (you picked another tab in the sidebar, for example, or another view started a new session and the sidebar moved on), the screen is hidden, not closed: the extension keeps waiting and the screen keeps its content. The session's tab gets the orange ● ("Waiting for your answer", or the kind the screen marked), also when the screen did not mark itself as waiting for an answer (the `/btw` answer, for example), so that you can tell the screen is still there. No notification comes with this ●. A session that stays busy because of its screen (a `/btw` that is still producing its answer, say) shows orange, not green, while the screen is hidden.
- Show the session again and the screen comes back with its latest content: select its tab in the sidebar, or press **Open** on the line that names the tab ([above](#a-question-from-a-tab-you-are-not-viewing)) in an editor tab or a browser page. It comes back on a view that shows the session, unless another view that shows the session already has it. The buttons and keys of a screen reach the session that owns it, also right after the view switched.
- A screen does not move by itself to another view that already shows its session. If the sidebar and an editor tab show the same session, and you open `/btw` in the sidebar and then switch the sidebar to another tab, the editor tab does not get the screen, and its line that names waiting tabs does not name that session. Select the session's tab in the sidebar to bring the screen back.
- When the session of a hidden screen has neither a tab nor a view that shows it any more, the screen is closed as the Close button does, because there is nowhere left to show it.
- A keyboard hint that an extension's tool display draws (for example "`<key>` to expand") appears only for a key that Pi Studio has. A hint for a pi CLI key that Pi Studio does not bind to anything is left out, instead of being shown without its key.

## Extension markdown transformers

An extension can rewrite the markdown of replies before they are drawn with `pi.registerMarkdownTransformer()` (for example, to turn ticket ids into links). Pi Studio applies these transformers to the text of assistant replies and to thinking blocks you have expanded, and draws the rewritten text. Tool output and the `/btw` answer are not rewritten.

- The rewriting changes only what is drawn. The session, the copy buttons, `/copy` and exported sessions keep the original text. [Search](#search-within-the-conversation) reads what is drawn, so it finds the rewritten text.
- With several extensions, each transformer gets the output of the one before, in the order the extensions were loaded. A transformer that throws, or returns something that is not a string, is skipped and the others still run. Mermaid diagrams are drawn after the transformers, so a transformer sees the code block as written.
- The rewritten text is shown like any reply: raw HTML in it, such as `<script>` or `<img onerror=...>`, appears as text and does not run.
- The `/changelog` card and the card that **Show** opens from an extension update notice go through the transformers that ask for the `changelog` message type (`pi.registerMarkdownTransformer(fn, { messageTypes: ["changelog"] })`); a transformer with the default message types is not called for them. The text is rewritten before the card opens, and `availableWidth` is the width the chat reported (80 until measured). The update card uses the transformers of the session the notice was shown for.
- A transformer is told the width of the chat in columns (`availableWidth`). It is 80 until the chat has measured its width, and text that was already sent is not rewritten again when you resize the panel.
- Differences from the pi CLI: your own messages, compaction and branch summaries and custom messages are not rewritten, so an extension that asks for those message types is not called for them. The CLI runs its Mermaid drawing before the transformers; Pi Studio runs it after them. All sessions share one set of rewritten texts, so when two sessions show the same text and their extensions rewrite it differently, the text is drawn the way the session that sent it last rewrote it.

## See also

- [chat-screen.md](chat-screen.md): the parts of the chat screen
- [sessions.md](sessions.md): session commands (`/new`, `/resume`, `/fork`, `/compact`, ...)
- [cli-differences.md](cli-differences.md): how these commands differ from the pi CLI
