# Troubleshooting

> 日本語版: [ja/troubleshooting.md](../ja/troubleshooting.md)

Find what you see in the table below. A problem with one feature is explained on that feature's page, under its **Troubleshooting** heading; [Troubleshooting on feature pages](#troubleshooting-on-feature-pages) lists them all. For the developer-level details behind an entry, see [../../dev/known-issues.md](../../dev/known-issues.md).

| What you see                                                                             | Where to look                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pi Studio does not install, or VS Code calls it "not compatible"                         | [The installation fails](#the-installation-fails-or-vs-code-says-pi-studio-is-not-compatible)                                                                                                                                                                            |
| The Pi icon is missing, or nothing happens in a new folder                               | [The Pi icon is missing](#the-pi-icon-is-missing-after-installing), [a folder VS Code has not trusted](#pi-studio-does-nothing-in-a-folder-that-vs-code-has-not-trusted)                                                                                                 |
| The model list is empty                                                                  | [The model list is empty](#the-model-list-is-empty)                                                                                                                                                                                                                      |
| A message fails with `No API key found for …`                                            | [A message fails with "No API key found"](#a-message-fails-with-no-api-key-found-for-)                                                                                                                                                                                   |
| On Windows, a shell command fails with `No bash shell found`                             | [No bash shell found](#on-windows-a-shell-command-fails-with-no-bash-shell-found)                                                                                                                                                                                        |
| A model call to a `pi-claude-agent-sdk/*` model fails and names the Claude Agent SDK     | [Claude Agent provider](#claude-agent-provider)                                                                                                                                                                                                                          |
| A sign-in in the browser never finishes, or calls keep failing after you fixed a key     | [OAuth login never completes](#oauth-login-never-completes-the-browser-returns-but-nothing-happens), [Model calls still fail](#model-calls-still-fail-after-fixing-credentials)                                                                                          |
| The agent stops after its tools with no answer, or a run ends by itself                  | [No response after tool use](#no-response-after-tool-use-gemini-flash-preview--high-thinking), [A run stopped by itself](#a-run-stopped-by-itself-and-the-developer-console-has-tool-loop-guard-aborting)                                                                |
| A tab waits and nothing seems to happen, or a command is refused while the agent answers | [A background tab stopped](#a-background-tab-stopped-and-waits-for-an-answer), [Operations blocked](#operations-blocked-while-the-agent-is-responding), [Not sent](#not-sent-a-response-this-chat-did-not-start-after-sending-while-an-extension-or-subagent-is-working) |
| A Browser Access page does not open, or a member is refused                              | [Browser Access troubleshooting](browser-access.md#troubleshooting)                                                                                                                                                                                                      |
| A shell command is blocked or asks for confirmation                                      | [Shell Review troubleshooting](security-shell-review.md#troubleshooting), [access rules and PowerShell](security.md#troubleshooting)                                                                                                                                     |
| A checkpoint is not taken, or a restore stops                                            | [Git Checkpoint troubleshooting](checkpoint.md#troubleshooting)                                                                                                                                                                                                          |
| The settings panel shows a notice, or a JSON file gets no checks                         | [Settings troubleshooting](settings.md#troubleshooting)                                                                                                                                                                                                                  |

## Where to find logs

Open **View → Output** and pick a channel in the drop-down. Pi Studio creates the last four channels of the table itself when it starts, and no setting turns them on or off:

| Channel                | What it holds                                                                                                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Extension Host`       | VS Code's own log of the extensions it runs, with the start-up errors of Pi Studio                                                                                                                                                                         |
| `Pi Errors`            | Errors of a session that has no open tab. A notification also appears, at most one at a time; **Show Log** jumps to the channel                                                                                                                            |
| `Pi Taskflow`          | What taskflow's hooks did: the script, how long it took, its exit code and what it printed. The channel is always listed; lines appear while taskflow is on and a hook runs ([The Pi Taskflow output channel](taskflow.md#the-pi-taskflow-output-channel)) |
| `Pi: Browser Access`   | The state of Browser Access and the output of the Restricted access process. **`Pi: Browser Access: Show Status`** writes the state into it and opens it ([Check that it works](browser-access.md#check-that-it-works))                                    |
| `Pi: Claude Agent SDK` | The Claude Agent SDK download and the `claude` version check ([The Claude Agent SDK download](claude-agent-provider.md#the-claude-agent-sdk-download))                                                                                                     |

More places:

- Lines that an extension prints, such as `[tool-loop-guard] …`, `[shell-review] …` and `[model-prompts] …`, go to the window's developer console (**Developer: Toggle Developer Tools**, Console tab), prefixed with `[Extension Host]`. They are not written to the Output panel's `Extension Host` channel.
- The chat panel's own log: run **Developer: Open Webview Developer Tools** to open the browser DevTools of the panel.
- **`Pi: Debug Info`** (Command Palette) or `/debug` (in the chat) opens a text that describes the session. In VS Code it opens in a read-only tab named `Debug info`; on a [Browser Access](browser-access.md) page it appears in the page. There is no setting. The text holds the model, the thinking level, the loaded extensions with their errors, the Node.js and platform versions. It also holds your working folder and the agent directory as paths, so read it before you share it.

When you report a problem, include the Pi Studio version (Extensions view), the VS Code version (**Help → About**), your operating system, the lines of the channel above that belong to the problem, and the text of **Pi: Debug Info**. Remove paths that name you.

## Install and first run

The problems between the installation and the first answer. [getting-started.md](getting-started.md) shows what each step should look like.

### The installation fails, or VS Code says Pi Studio is not compatible

Pi Studio declares that it works with VS Code 1.105 or later, and VS Code refuses an extension that needs a newer VS Code than yours. An editor built on an older VS Code (VSCodium and similar) is refused for the same reason. Check your version in **Help → About**, update the editor and install again. If `code --install-extension …` says that `code` is not found, the `code` command is not on your `PATH`: install from the Extensions view instead, by searching for `Pi Studio` or with **Install from VSIX…** for a `.vsix` file ([Install](getting-started.md#install)).

### The Pi icon is missing after installing

Run **Developer: Reload Window**. If the icon is still missing:

- Open the Extensions view and check that **Pi Studio** is listed and enabled.
- Check that VS Code trusts the folder ([next entry](#pi-studio-does-nothing-in-a-folder-that-vs-code-has-not-trusted)).
- Check the VS Code version ([The installation fails](#the-installation-fails-or-vs-code-says-pi-studio-is-not-compatible)).
- Open **View → Output**, choose `Extension Host`, and read the lines about Pi Studio ([Where to find logs](#where-to-find-logs)).

Meanwhile, `Ctrl+Alt+3` and the **Pi** button in the status bar open the chat too.

### Pi Studio does nothing in a folder that VS Code has not trusted

Pi Studio declares that it does not support Restricted Mode, because it runs an agent that can execute shell commands and load extensions. In a folder that you have not trusted in VS Code, VS Code keeps the extension off. Trust the folder (the Workspace Trust prompt, or **Workspaces: Manage Workspace Trust** in the Command Palette) and run **Developer: Reload Window**. This is VS Code's trust. It is separate from the [Project Trust](security.md#project-trust-piprojecttrustrequireexplicittrust-default-on) that Pi Studio asks about with `/trust`.

### The model list is empty

**Symptom**: the model selector (the model button in the input row, or `/model`) lists no model, and its heading reads `No selectable models · verify credentials`. The model rows of the settings panel say `No models are available. Log in to a provider first (/auth).`

**Cause**: a provider's models are listed only when the provider has a credential that works. An empty list means that no provider has one yet, or that something stops a list from being read.

**What to do**, in this order:

1. Run `/auth` and look at the rows. The provider you want must not show **Not set**: use **Login** or **Set Key** ([authentication.md](authentication.md)). The list follows the credential by itself. If it does not, run **Developer: Reload Window** ([Model calls still fail after fixing credentials](#model-calls-still-fail-after-fixing-credentials)).
2. A server on your own PC (Ollama, LM Studio, vLLM, llama.cpp) shows no model until it has some credential, even when it needs no key. Save its API key field empty in the `/providers` panel, which writes a placeholder ([Providers that need no key](providers.md#providers-that-need-no-key-local-servers)).
3. When `models.json` cannot be read, a warning that starts with `models.json error:` appears as a session starts, and the models of that file are missing. Fix the file ([Recovering from a broken models.json](providers.md#recovering-from-a-broken-modelsjson)).

### A message fails with "No API key found for …"

**Symptom**: sending shows `Prompt failed: No API key found for <provider>.`, or `… for the selected model.`

**Cause**: the provider of the selected model has no credential.

**What to do**: run `/auth` and sign in to that provider, or select a model of a provider that is signed in. If the session shows the model "unknown", see [A session shows the model "unknown"](#a-session-shows-the-model-unknown-and-sending-fails-with-no-api-key-found).

### On Windows, a shell command fails with "No bash shell found"

**Symptom**: on Windows, a `bash` call of the agent, or your own `/bash` command, fails with a message that starts `No bash shell found. Options:` and lists the places that were searched.

**Cause**: the `bash` tool needs a bash. Without a setting, Pi Studio looks for the `bash.exe` of Git for Windows (`%ProgramFiles%\Git\bin\bash.exe`, the same folder under `%ProgramFiles(x86)%`, and the Git for Windows that `git.exe` on `PATH` belongs to) and then for any `bash.exe` on `PATH`. None was found.

**What to do**: install [Git for Windows](https://git-scm.com/download/win), or set **`pi.shellPath`** to the `bash.exe` you want (Settings editor, group **Pi Coding Agent**), then run `/reload`. `Pi: Setup` checks for Git Bash ([Tool check](setup.md#1-tool-check)). When a bash is found but it is the WSL one, Shell Guard refuses it instead; see [If Shell Guard blocks your commands](security.md#if-shell-guard-blocks-your-commands).

## Authentication and installation

### Model calls still fail after fixing credentials

**Symptom**: A model call failed (e.g. `Error: Connection error.`) because credentials were broken; you fixed `auth.json` (or the API key), but calls keep failing.

**Cause**: The in-memory model registry and auth storage are not refreshed for an already-initialized session.

**What to do**: Run **Developer: Reload Window**.

### OAuth login never completes (the browser returns but nothing happens)

**Symptom**: You finish the provider's consent page, but the login keeps waiting; only the "paste the redirect URL" fallback works.

**Cause**: The callback server binds `127.0.0.1`, while the provider sends the browser to `localhost`. Where `localhost` resolves to `::1`, the callback never reaches the server.

**What to do**: Set `pi.oauth.callbackHost` to `::` to listen on both stacks, then retry the login. Set it in your user settings (with Remote, the remote user settings): the setting is machine-only, so a value in a workspace's `.vscode/settings.json` does not apply. Note that `::` (like `0.0.0.0`) also makes the callback port reachable from the LAN while a login is in progress.

### Extension behaves oddly after reinstalling the VSIX

After reinstalling the `.vsix`, a VS Code reload (**Developer: Reload Window**) is required.

## Model-specific issues

### No response after tool use (Gemini Flash preview + high thinking)

**Symptom**: With `google/gemini-3-flash-preview` and thinking level `high`, the agent runs tools and then stops with no visible answer. The UI is not streaming — the turn ended with an effectively empty text response (the analysis went into the hidden thinking block).

**What to do** (in order of effectiveness):

1. Lower the thinking level from `high` to `medium` or below
2. Switch to another model
3. As a stopgap, send a short input such as `?` — the pending thinking is carried into the next turn and the answer appears

### Claude Agent provider

The Claude Agent SDK is downloaded on first use; what is fetched, from where and how it is checked is in [claude-agent-provider.md](claude-agent-provider.md#the-claude-agent-sdk-download). The steps below read the **Pi: Claude Agent SDK** channel of the Output panel.

#### A model call fails with "Pi Studio is downloading the Claude Agent SDK"

**Symptom**: A message to a `pi-claude-agent-sdk/*` model fails at once and says Pi Studio is downloading the Claude Agent SDK.

**Cause**: The SDK is not on this machine yet. The download (about 2 MB) runs in the background and a model call does not wait for it. When another VS Code window is downloading, this window waits for it, for up to about 90 seconds.

**What to do**: Wait until the download ends, then send the message again. The **Pi: Claude Agent SDK** channel shows where it is.

#### A warning says the Claude Agent SDK could not be downloaded

**Symptom**: A warning names the Claude Agent SDK and says it could not be downloaded, does not match the SHA-512 Pi Studio pins, could not be unpacked safely, or is being installed by another window that did not finish in time. A model call fails with the same text and "Run "Pi: Reload Extensions & Settings" to try again."

**Cause**: The registry could not be reached or answered with an error; `pi.claudeAgentSdk.registry` cannot be used (it must be `https`, or `http` on `127.0.0.1`, `localhost` or `[::1]`); the bytes were damaged on the way or the registry sent something else, in which case Pi Studio throws them away and stores nothing; or another VS Code window held the install for longer than this one waits.

**What to do**: Press **Retry** on the warning, or run **Pi: Reload Extensions & Settings**. **Show Output** opens the channel with the reason. If your network blocks `registry.npmjs.org`, set `pi.claudeAgentSdk.registry` to a mirror that you can reach, or place the SDK by hand ([claude-agent-provider.md](claude-agent-provider.md#putting-the-sdk-in-place-by-hand)). If the SHA-512 mismatch repeats with the default registry, do not copy the package by hand from the same source; keep the Output lines when you report it.

#### A model call says the Claude Agent SDK is not installed and the download is off

**Symptom**: A message to a `pi-claude-agent-sdk/*` model fails and says that `pi.claudeAgentSdk.autoDownload` is off, or that `PI_OFFLINE` is set, so the SDK is not downloaded.

**Cause**: You stopped the download on purpose, and there is no SDK on the machine yet. `PI_OFFLINE` counts with any value, `0` included.

**What to do**: Turn `pi.claudeAgentSdk.autoDownload` on and run **Pi: Reload Extensions & Settings**, or remove `PI_OFFLINE` from the environment VS Code starts in and restart VS Code. To keep the download off, place the SDK by hand and set `pi.claudeAgentSdk.path` ([claude-agent-provider.md](claude-agent-provider.md#putting-the-sdk-in-place-by-hand)).

#### `pi.claudeAgentSdk.path` fails and names a version

**Symptom**: A warning, or the error of a model call, says that the folder in `pi.claudeAgentSdk.path` is another version, has no `package.json` or `sdk.mjs`, or is not an absolute path, and that this build of Pi Studio needs a given version.

**Cause**: The folder is not an unpacked copy of exactly the version Pi Studio pins. While the setting is set, nothing is downloaded in its place.

**What to do**: Unpack the version that the message names so that `package.json` and `sdk.mjs` are directly inside the folder, or clear the setting to let Pi Studio download it. Then run **Pi: Reload Extensions & Settings**.

#### A notification says Claude Code is older than the SDK expects

**Symptom**: An information notification says that Claude Code (your `claude`) is older than the version the Claude Agent SDK was built for, and that newer models may not appear.

**Cause**: Pi Studio ran `claude --version` and found an older version. The model list comes from the `claude` binary, so an older one may lack the newest models. The notification appears once for each pair of versions.

**What to do**: Update Claude Code the way you installed it. Pi Studio does not update it. When the version cannot be read (no `claude` found, a `.cmd` shim, no output within 5 seconds), nothing is shown and the Output channel says why.

## Chat panel

### A run stopped by itself, and the developer console has `[tool-loop-guard] aborting`

**Symptom**: a run ended although you did not press Stop, and the chat ends it with an error line such as `Error: This operation was aborted`. The window's developer console (**Developer: Toggle Developer Tools**, Console tab; see [Where to find logs](#where-to-find-logs)) has a line `[Extension Host] [tool-loop-guard] aborting: "<tool name>" was called 3 times in a row and does not exist in this session's tool set — retrying it further cannot succeed.` A subagent that was running returned with `[subagent] outcome=error` as its first line.

**Cause**: the model called a tool named `<tool name>` three times in a row, and the session has no tool of that name. [Tool Loop Guard](chat.md#tool-loop-guard) stopped the run. It is not a fault of Pi Studio, and there is no setting for it.

**What to do**: compare the name in the console line with the tools the session has, and correct whatever told the model to use it. For a subagent or skill-fork child, one cause is a `tools:` list that leaves out a tool the child's instructions tell it to use: add the tool to `tools:` or change the instructions ([subagent.md](subagent.md)). Then send the message again.

### A background tab stopped and waits for an answer

A tab you are not viewing asked a question (a confirmation of the Permission Gate or Shell Review, an input, or a choice list), and its run waits for it. The question appears only when you switch to that tab in the sidebar. The tab's name has an orange ● before it, and a notification named the tab once. The editor tab and the browser page have no tab strip, so only the notification shows it there; on the Power access session list, the list's ● shows it after you reload the list. Switch to the tab and answer. The same ● also shows for an extension screen, such as the `/btw` answer, that was hidden when its view switched to another session; switching to the tab shows it again (see "An extension overlay, such as the `/btw` answer, is gone after I switched tabs" below). Details: [chat.md](chat.md#a-question-from-a-tab-you-are-not-viewing).

### Operations blocked while the agent is responding

While the agent is streaming (including tool execution), branch creation and similar operations are blocked and a `Cancel the current response or wait for it to finish.` banner is shown. Cancel the response or wait, then retry.

**The same applies while the session is still processing the previous message.** Before a response starts, the session can be busy without streaming yet — for example while auto-compaction runs or an [auto-resume after a usage limit](usage-limit-resume.md) is being prepared. During that time, forking from a message, switching to or resuming another session, and opening a session from the **Pi: Session Tree** picker or from a checkpoint are refused with a warning such as `Cannot switch session while streaming is in progress.` or `Cannot fork while streaming is in progress.`. A trust change is saved and applied to the other open tabs at once; the busy tab picks it up by itself once it finishes (`Trust decision saved — a tab that is still busy applies it when its response finishes.`). Editing and resending a message in that state shows the `⚠ Not sent: …` notice instead of the banner above (see [chat.md](chat.md)). Wait for the processing to finish, then retry.

**`/reload` is blocked the same way.** `/reload` (**Pi: Reload Extensions & Settings**, or the reload button) refuses to run while a response is streaming or while compaction is in progress, and shows `Wait for the current response to finish before reloading.` / `Wait for compaction to finish before reloading.` as a notification. Reloading mid-turn would tear down the extension runtime under the tools that are still running, so pending tool calls would come back as errors. Wait for the turn to finish, then reload. This matches the pi CLI, where `/reload` has always been refused mid-response. The **Reload** of the modal shown after a package install, removal or update is refused in the same states, with its own warning: `The package change is not applied yet. When the response finishes, run /reload or "Pi: Reload Extensions & Settings".` ([packages.md](packages.md)).

**Extension commands such as `/btw` are blocked the same way.** While a response is being generated, a command that an extension registered (`/btw`, `/handoff`, `/kanban`, …) does not run. Pi Studio shows the inline notice `⚠ /btw cannot run while a response is being generated. Re-run it after the response finishes.` with a second line, `Input: <the text you typed>`, and does not send the command to the model. Wait for the response to finish, then type the command again. The pi CLI runs extension commands even while a response is being generated, so there `/btw` also works mid-response; Pi Studio does not. Built-in commands (`/model`, `/compact`, …) are blocked the same way. [chat.md](chat.md) lists what happens to each kind of input sent mid-response.

### "Not sent: a response this chat did not start" after sending while an extension or subagent is working

When an extension or a subagent starts a response in a session on its own (not from the chat input), the input box can stay in its normal state while that response is still preparing. A message you send in that moment is not sent: the chat shows `Not sent: a response this chat did not start …` with **Restore unsent message** and switches the input to Processing. The response itself is not affected and carries on. Wait for it to finish and send the message again, or click **Restore unsent message** and queue the text as a steer or follow-up with the Send button or Ctrl+Enter (see [chat.md](chat.md)). The chat shows the Processing state only after it has refused a message of yours, so that first message is always refused. The auto-resume after a usage limit is handled differently; see [Usage-limit auto-resume](usage-limit-resume.md#troubleshooting).

### Send Selection or Add File put nothing in the input box

In a window where the Pi chat has not been opened yet, `Pi: Send Selection` (`Ctrl+Alt+L`, also on the editor context menu), `Pi: Add File` and `Pi: Add Current File` (also on the editor and Explorer context menus) can put nothing in the input box. They send the reference to the chat that is open at that moment and open the chat only afterwards. Open the chat first (`Pi: Open`, `Ctrl+Alt+3`), then run the command again.

### Drag & drop from the VS Code Explorer does not work

VS Code provides no API for a sidebar WebView to receive drag & drop from the Explorer (security constraint). Drag & drop from the OS file manager does work.

Alternatives: `@` inline completion in the input box, right-click → **Pi: Add Current File**, Command Palette → **Pi: Add File**, or `Ctrl+Alt+L` to send the current selection. See [chat.md](chat.md).

### Edited resend carries over attached images

When you edit a message with the Edit & resend button (✏) and resend it, images attached to the original message are automatically carried over — only the text is replaced. There is no UI to add or remove individual images during the edit.

### A file attached in one tab shows up in another tab

The input box is shared by the tabs of the chat. If you switch to another tab while a file you dropped or pasted is still being read (a long PDF can take a moment), the file is added to the input box of the tab you switched to. Check the tiles above the text before you send, and press **Remove** on a tile that does not belong there. The red row that says why a file was refused does not move this way.

### Text after a `pj:`, `mode:` or `role:` prefix ran as a command

A prefix in front doesn't keep a line from being a command. When the text after it is one line that starts with a command, it runs as that command, the same as without the prefix: `pj:demo /bash ...` and `pj:demo /compact ...` run even if you meant the rest as a sentence. A line put back with `/fork` or `/tree` does the same when you press Enter. To send such text to the model, start it with another word or write the text after the prefix over more than one line. A line break right after the prefix doesn't count: `pj:demo` with `/compact notes` on the next line still runs `/compact`. [Unrecognized commands](chat.md#unrecognized-commands) says what a prefix changes.

### A skill after a `pj:` prefix reached the model as text

A skill, prompt or agent command behind a prefix is sent to the model as text when the prefix says something the selection doesn't already carry: a project that isn't yet the session's project, any `role:`, or a `mode:` that the mode list doesn't offer ([Unrecognized commands](chat.md#unrecognized-commands)). The exception is `pj:<project> /progress <sub>` and `pj:<project> /pj-rules`, the same commands with `pj:<project>` in their arguments (`/progress <sub> pj:<project>`, `/pj-rules <text> pj:<project>`), and their `/skill:` forms: taskflow rewrites them to the skill command when the line is sent, so they run (see [the board's picker](kanban.md#the-progress-picker) for the cases where it doesn't, including a `pj:` that taskflow doesn't read). Any other skill, prompt or agent command behind such a prefix is sent as text. First select the project and press Enter with only its prefix in the input, which sends it as a message, and then run the command. A command over more than one line behind a prefix is also sent as text, except that taskflow's rewrite of `/progress` and `/pj-rules` applies to it as well.

### The model and thinking level went back to the defaults after opening a tab or reloading

After you reload the window, open a session from the **`Pi: Session Tree`** list, or fork from the Session Dashboard, a tab can show the default model and thinking level instead of the ones you had chosen. It has two causes. First, the session has no message at its current position: you moved in the session tree to before the first message and something was recorded after that. The tab that is active at the reload, a session opened from the **`Pi: Session Tree`** list, and a fork from the Session Dashboard are affected. Second, the model recorded in the session cannot be used now, for example because its provider was removed or it has no credentials. Select the model and thinking level again. Switching to another tab and back does not restore the earlier choice.

### A session shows the model "unknown" and sending fails with "No API key found"

If your default model comes from a provider that an extension registers, a session can start on the model "unknown", and sending a message shows `Prompt failed: No API key found for the selected model.` A new session with no history starts on the default model. These cases can still start on "unknown": reopening a session that has history, having no default model set, and a new session or fork made from a session that already shows "unknown". Open the model selector in the input row or run `/model`, and select the model again.

### A file link does not open, or opens a different file

- A Windows path in the assistant's reply, such as `C:\Users\me\.claude\CLAUDE.md`, shows a notice instead of opening. Markdown rendering drops a `\` that comes before a punctuation character outside inline code, so the path is broken before it becomes a link. Ask the agent to put paths in inline code or to write them with `/`.
- A link opened a file other than the one meant. In a path that contains non-ASCII characters, spaces, `%VAR%` or `$VAR`, or that directly follows a character such as `=`, only the last part becomes the link, and that part is looked up by name. The status bar shows the file that was opened. Open the intended file yourself, for example from the Explorer.
- On Windows, a link such as `/a/b.ts` (a `/` and a one-letter folder name at the start) shows a notice that the file is outside the workspace, because `/a/` is read as the drive `a:`. The same path without the leading `/` (`a/b.ts`) opens.

See [chat.md](chat.md#file-path-links).

### The rows under a tool's card, or their "Show diff" button, are gone

When a tool runs other tools itself (for example a `codemode` script), each of those calls gets a row under the tool's card while the run is on screen (see [chat.md](chat.md)). The saved session keeps only a bounded record of these calls on the tool's result, not the rows themselves. After you reopen the session or reload the window, the rows of a tool that has finished come back from that record, including those of calls that ran while the chat was not displayed, but without the **Show diff** button, and a call whose arguments were large shows only the tool's name. Calls beyond 256 per tool are not in the record. The rows of a tool that was still running appear when it finishes. The tool's own card and its result are unaffected. To go back to the state before a nested edit, open the checkpoint from the `◉` marker in the session tree (see [checkpoint.md](checkpoint.md)).

### A session with many tool-result images is slow to run or reload

The image data of a tool result (see [chat.md](chat.md)) is sent to the chat several times during one run, and the whole saved history is sent again when you reopen the session or reload the window. By default pi shrinks an image before the session keeps it (`images.autoResize`, see [settings.md](settings.md); at most 2000 px wide and high and 4.5 MiB as base64), so a session that holds many images, or one run with `images.autoResize` off, can be slow to run and to reload. Turn `images.autoResize` on, or continue in a new session. For a page opened with [Browser Access](browser-access.md), the chat server closes the connection when more than 256 MiB of what it sent is still waiting to go out.

### Closing a generation overlay does not cancel the request

Closing an overlay while something is being generated in it (e.g. the `/handoff` loading overlay) does not abort the in-flight LLM request — it runs to completion in the background and the result is discarded. The only cost is the wasted tokens; no state is corrupted.

### An extension overlay, such as the `/btw` answer, closed by itself

An overlay that an extension opened (the `/btw` answer, the sign-in menu of an MCP server) closes, as if you had pressed Close, when the view that shows it goes away or is reloaded: reloading or closing a browser page, a dropped connection, **`Pi: Browser Access: Stop Power Access in This Window`**, the × of the editor tab it was open in, or **Developer: Reload Webviews**. What it showed does not come back, and it does not move to another page or tab that shows the same session. Run the command again (for example `/btw`) to open it anew. See [chat.md](chat.md) and [browser-access.md](browser-access.md).

### An extension overlay, such as the `/btw` answer, is gone after I switched tabs

An overlay that an extension opened belongs to its session. When the view that shows it switches to another session (you picked another tab in the sidebar, for example, or another view started a new session and the sidebar moved on), the overlay is hidden, not closed: the extension keeps waiting, and the session's tab gets an orange ● (a `/btw` that is still producing its answer shows orange, not green). Switch back to the session: select its tab in the sidebar, or press **Open** on the line that names the tab in an editor tab or a browser page. The overlay comes back with its latest content, and its buttons and keys work. Another view that shows the same session does not get the overlay by itself; select the session's tab in the view where the overlay was opened. See [chat.md](chat.md#extension-screens).

### The session tree opens in a different tab after summarizing from the Session Dashboard

Summarizing a branch of the active session from the Session Dashboard has no chat of its own to show the result in, so the session tree opens in the chat panel you used last. If that panel is an editor tab showing a different session, it shows the active session's tree there, not that tab's own. Close the tree without navigating, and open the tree (`/tree`) in the tab whose session you want to browse.

### Pressing another tab while a tab's name box is open does not switch to it

When you rename a tab in the tab strip, change the name, and then press a different tab, the new name is saved but the pressed tab does not become active. The strip is redrawn while the mouse button is down, so the press does not count as a click on that tab. Press the tab again.

### A button in the Session Dashboard does nothing right after typing a name or label

In the Session Dashboard, with the name box (Rename) or the label box (Edit label) of one row open, pressing Rename, Edit label or the name of another row can do nothing. The dashboard is redrawn while the mouse button is down, or right after the press, so the press does not count as a click on the button. The same happens when you leave a name box without changing the name. Press the button again.

## Troubleshooting on feature pages

These pages have a **Troubleshooting** heading of their own.

| Feature                                                          | What it covers                                                                                             |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [Git Checkpoint](checkpoint.md#troubleshooting)                  | A checkpoint is not taken or a restore stops; **Undo restore** is not in the menu                          |
| [Browser Access](browser-access.md#troubleshooting)              | The button, the one-time URL, Caddy, the sign-in of a browser, Restricted access and the members' pages    |
| [Settings](settings.md#troubleshooting)                          | A settings file that cannot be read, a model row that cannot be used, a JSON file with a `"$schema"` line  |
| [taskflow](taskflow.md#troubleshooting)                          | A workspace with several folders; a task edited in another folder                                          |
| [Kanban board](kanban.md#troubleshooting)                        | A project missing from the board; a session shown as Claude Code                                           |
| [Shell Review](security-shell-review.md#troubleshooting)         | The two engines, the decider, the command parser, `$VAR` paths and Git Checkpoint in a review              |
| [Security](security.md#troubleshooting)                          | PowerShell, access rules, git commands, trust that differs from the CLI, images from the web               |
| [Subagent](subagent.md#troubleshooting)                          | A subagent that runs PowerShell; an agent missing from the catalog                                         |
| [Environment facts](env-preamble.md#troubleshooting)             | A `<pi-studio-env>` block that has no effect                                                               |
| [Usage-limit auto-resume](usage-limit-resume.md#troubleshooting) | A limit that starts no wait; a wait that starts by mistake; a wait that does not run                       |
| [llm-wiki](llm-wiki.md#troubleshooting)                          | The write commands, the viewer and the look-up                                                             |
| [MCP](mcp.md#troubleshooting)                                    | A server that is `failed` or `needs sign-in`; tools the model never calls                                  |
| [Codemode](codemode.md#troubleshooting)                          | The `codemode` tool that the model never uses; the notifications about MCP tools                           |
| [User-defined tools](custom-tools.md#troubleshooting)            | Tools that are not offered to the model, a tool that fails to start, an argument the schema does not allow |
