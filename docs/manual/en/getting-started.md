# Getting Started

> 日本語版: [ja/getting-started.md](../ja/getting-started.md)

This page takes you from installation to your first chat message. Each step says what you should see, so you can tell whether it worked. You need VS Code 1.105 or later (Pi Studio runs inside VS Code's [extension host](glossary.md#extension-host), which needs Node.js 22.19 or later; VS Code ships that from 1.105).

## Install

Pi Studio has the extension ID `gigamori.pi-studio`. Either of these routes works:

- **From the extension registry.** Open the Extensions view (`Ctrl+Shift+X`), search for `Pi Studio`, and click **Install**. VS Code gets it from the Visual Studio Marketplace; VSCodium and other builds that use Open VSX get it from there. From a terminal: `code --install-extension gigamori.pi-studio` (the `code` command must be on your `PATH`).
- **From a [VSIX](glossary.md#vsix) file.** In the Extensions view open the **⋯** menu and choose **Install from VSIX…**, then pick the file (or run `Extensions: Install from VSIX…` in the Command Palette). From a terminal: `code --install-extension pi-studio-<version>.vsix`.

To build the VSIX yourself from the source, follow the Development section of the [README](../../../README.md); build details are in [../../dev/architecture.md](../../dev/architecture.md).

What you should see: after the installation, the Extensions view lists **Pi Studio**, and a **Pi** icon appears in the Activity Bar. If you do not see it, reload VS Code (`Developer: Reload Window`).

## Open the chat panel

![A new chat in the sidebar: one empty `Session 1` tab, an empty timeline, the input box with the hint `Type a message...`, and `unknown` on the model button because no model is chosen yet](../images/getting-started-first-open.png)

- Press `Ctrl+Alt+3`, or
- Click the Pi icon in the Activity Bar, or
- Click **Pi** on the right side of VS Code's status bar.

What you should see: the **Chat** view opens in the sidebar. A new chat is empty. It has one [tab](glossary.md#tab), named `Session 1`, above an empty timeline, and an input box below it with the hint `Type a message...`. You can also open the chat in an editor tab; it stays visible in both places at once — see [chat.md](chat.md).

## Set up authentication

Before the [agent](glossary.md#agent) can answer, it needs a model, and a model needs a sign-in to its [provider](glossary.md#provider). Which one to start with:

- **You have a subscription that offers a sign-in** (for example Anthropic, GitHub Copilot, OpenAI Codex with a ChatGPT account, or Google AI Ultra): sign in with it. Use `Login` in the `/auth` panel; your browser opens and you approve. This is [OAuth](glossary.md#api-key-and-oauth), and no key is copied around.
- **You have an [API key](glossary.md#api-key-and-oauth)** from a provider: use `Set Key` and paste it.
- **You have neither, or you want to run a model on your own PC** (Ollama, LM Studio, vLLM, llama.cpp): see [providers.md](providers.md); a local server needs no account.

![The `/auth` panel: one row per provider with a credential badge (Not set, API Key, OAuth) and the actions that badge offers](../images/auth-panel.png)

Type `/auth` in the chat input and press `Enter` (`/login` and `/logout` open the same panel). The panel lists the providers you can sign in to. Find yours, then:

1. Click **Login** (browser sign-in) or **Set Key** (API key).
2. Follow the prompt in the panel, or in your browser for **Login**. A key you type is masked.

What you should see: the row of that provider changes its badge from **Not set** to **OAuth** or **API Key**. Pi Studio saves the credential in [`~/.pi/agent/auth.json`](glossary.md#pis-configuration-files), a file the pi command-line tool shares. The badges and their buttons are explained in [authentication.md](authentication.md).

## Pick a model

![The model picker: search box, catalog freshness heading, and models grouped by provider with context size and reasoning badges](../images/chat-model-picker.png)

Run `/model` in the chat input (or click the model button in the input row). The model picker opens **inside the chat panel**, as a list over the timeline: a search box, then the models grouped by provider, each with its context size and badges. Type to filter, move with `↑` and `↓`, and press `Enter` to choose.

What you should see: after you sign in to a provider, its models appear in the list. Choose one; its name then shows on the model button of the input row.

**If the list is empty.** With no credential the picker lists no model, and once its check for updates has finished, its heading reads `No selectable models · verify credentials`. This is not an error of the picker: no provider is signed in yet, or the sign-in did not work. Go back to **Set up authentication**, check that the row of your provider shows **OAuth** or **API Key**, and open `/model` again.

![The model picker when no credential is set: the heading reads "No selectable models · verify credentials" and the list below it says "No matches"](../images/getting-started-no-models.png)

For models that support reasoning, a [thinking level](glossary.md#thinking-level) selector appears in the input row. It offers the levels the selected model supports: `off`, `minimal`, `low`, `medium` and `high`, and `xhigh` and `max` on models that offer them (see [chat.md](chat.md#thinking-level)). It is hidden for models without reasoning support.

You can set defaults in the settings panel (`/settings`), with the **Default model** and **Default thinking level** rows — see [settings.md](settings.md).

## Send your first message

![A first message and its reply: your message, a tool card that shows the file the agent read with a line of usage figures under it, and the answer with its own usage line](../images/getting-started-first-message.png)

Type a message into the input box, for example `Explain what this project does`, and press `Enter` (`Shift+Enter` starts a new line). To stop an answer that is still running, press `Esc`.

What you should see: your message appears in the timeline, with `● Processing...` while the agent works. The answer streams in as the agent writes it. When the agent uses a tool, such as reading a file, a [tool card](glossary.md#tool-card) appears at that point of the timeline and shows the output when the tool finishes. When the answer is finished, a small line of usage figures (tokens and cost) appears under it. The panel follows VS Code's dark or light theme automatically.

## If something goes wrong

- **The Pi icon is missing** after installing: run `Developer: Reload Window`. If it is still missing, check that your VS Code is 1.105 or later (`Help` > `About`).
- **The model list is empty:** see [Pick a model](#pick-a-model) above.
- **A message fails with `No API key found for …`:** the provider of the selected model has no sign-in. Run `/auth` and sign in to it, or pick a model of a provider that is signed in.
- **The agent does not answer, or another error appears:** look at the logs — see [troubleshooting.md](troubleshooting.md#where-to-find-logs).
- **A sign-in in the browser never finishes:** see [troubleshooting.md](troubleshooting.md#oauth-login-never-completes-the-browser-returns-but-nothing-happens).
- **On Windows, a shell command fails because no bash is found:** the agent's shell tool needs a bash, and Git Bash is the one Pi Studio uses. `Pi: Setup` checks for it ([setup.md](setup.md#1-tool-check)).

## Where to go next

- [chat.md](chat.md) — everyday use of the chat panel: attachments, adding to a running answer, completions, copying
- [sessions.md](sessions.md) — resuming, forking and managing sessions
- [authentication.md](authentication.md) and [providers.md](providers.md) — more about signing in, and about models on your own PC
- [security.md](security.md) — what the agent is allowed to touch, and how to limit it
- [setup.md](setup.md) — when you are ready for the guards: `Pi: Setup` turns them on in one guided pass
- [settings.md](settings.md) — the full settings reference
- [glossary.md](glossary.md) — the words this manual uses
