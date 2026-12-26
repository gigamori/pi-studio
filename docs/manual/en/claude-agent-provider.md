# Claude Agent Provider (pi-claude-agent-sdk)

> 日本語版: [ja/claude-agent-provider.md](../ja/claude-agent-provider.md)

This provider lets you use your Claude subscription or an Anthropic API key as a model in Pi Studio. Under the hood it registers a custom **pi provider** that sends pi's model calls through the **Claude Agent SDK** (the `claude` program), driving Claude as a plain pi model: pi's own system prompt and tools are used, the SDK's Claude Code behavior is off, and pi runs the tools. The extension ships bundled with Pi Studio, so no separate `pi install` is required. Disabled by default; turn it on with the **`pi.claudeAgentSdk.enabled`** setting after the [prerequisites](#prerequisite). The SDK's JavaScript is not part of the extension: while the provider is on, Pi Studio downloads it from the npm registry the first time it is missing ([The Claude Agent SDK download](#the-claude-agent-sdk-download)).

## Prerequisite

Do these before you use the provider. The first two happen outside Pi Studio.

1. **Install the `claude` binary.** It is **not bundled** in the VSIX (license and size), so you install it yourself.
2. **Sign in, in one of two ways:** Claude Code login (a Pro or Max subscription; leave `ANTHROPIC_API_KEY` unset for this), or an `ANTHROPIC_API_KEY` in the environment.
3. **Turn the provider on.** Set `pi.claudeAgentSdk.enabled` to `true` and run `/reload` ([Settings](#settings)).
4. **Pick a model.** Open `/model` and choose a `pi-claude-agent-sdk/…` model ([Models](#models)).

This provider does not read, store or send your credentials. The `claude` program it starts signs in by itself, so if you are already logged in with `claude`, that login is used as it is and nothing more needs to be set up. The environment Pi Studio runs in is passed to `claude` unchanged, so when `ANTHROPIC_API_KEY` is set there, it reaches `claude` and the requests are billed as API-key usage instead of your subscription. Leave it unset to use a Pro or Max subscription. This sign-in is separate from `/auth`: signing in there does not sign `claude` in.

If the binary or the sign-in is missing, the models still appear but sending a message fails. The conversation then ends with an error that gives the reason (the picture below shows it for a missing binary), and Pi Studio also raises a warning that starts with `pi-claude-agent-sdk:` and gives the same reason: a VS Code notification, or a notice on the page when you sent the message from a browser page. A separate warning that starts with `pi-claude-agent-sdk: Failed to fetch Claude models` comes when Pi Studio cannot fetch the Claude model list in the background (the binary or the sign-in is missing, or the request times out). Fix the cause and send again.

![A message sent while no `claude` is on PATH: the timeline shows the error "Claude native binary not found for win32-x64. Install Claude Code (so 'claude' is on PATH) or the @anthropic-ai/claude-agent-sdk platform package, or set CLAUDE_CODE_EXECUTABLE."](../images/claude-agent-missing-binary.png)

## Models

![The model selector filtered with "claude": the PI-CLAUDE-AGENT-SDK group lists `default`, `opus`, `fable`, `sonnet` and `haiku` with their context size and a reasoning badge; the list shown is the one of the account used for the picture](../images/claude-agent-model-picker.png)

When enabled, `pi-claude-agent-sdk/*` models appear in the model selector (`/model`). The list is
fetched from the Claude Agent SDK itself, so it follows your account rather than a fixed set —
typically `default`, `sonnet`, `haiku`, and whichever additional models your plan exposes.

## Thinking level

![The thinking-level picker for the Claude Agent model `opus`: Minimal, Low, Medium, High, Extra High and Max, with no Off](../images/claude-agent-thinking-picker.png)

The thinking-level picker (see [chat.md](chat.md)) works for every model of this provider, but the
levels offered differ per model, because the provider asks the SDK what the selected model actually
supports:

- `xhigh` and `max` appear only for models that report support for those reasoning efforts. Models
  without them stop at `high`.
- `off` is hidden for models whose thinking cannot be turned off (currently Fable, Opus 5.5, Opus 5.6, Sonnet 5.5
  and Haiku 5.5, including the `default`, `opus`, `sonnet` and `haiku` entries while they resolve to them).
  Selecting "off" on such a model would do nothing, so the level is removed instead of silently
  having no effect; the lowest reachable setting there is `minimal`.
- Models with no reasoning-effort control (Haiku 4.5) still honor every level — the level is converted
  into a thinking token budget instead of an effort setting.

Internal one-shot calls that do not request a level (for example, background classification) run
with thinking disabled, which keeps them fast. On a model whose thinking cannot be turned off (see
above), the CLI replaces that setting with adaptive thinking at its own effort, so these calls do not
get the speed-up.

Claude Code's own thinking settings in `~/.claude/settings.json` (`alwaysThinkingEnabled`,
`effortLevel`) are not read: this provider isolates itself from Claude Code configuration by
default, so the pi-side level is the only input.

## Settings

`pi.claudeAgentSdk.enabled` (default `off`) turns the provider on: set it to `true` in VS Code Settings, then run `/reload`. With it on, the `pi-claude-agent-sdk/*` models appear in the model selector. The other settings below are read on every model call and need no `/reload`.

In VS Code Settings, search for `pi.claudeAgentSdk.entrypoint`. You can also edit it from `/settings`
→ **VS Code settings** → **claudeAgentSdk**. It sets `CLAUDE_CODE_ENTRYPOINT` for the `claude` process
and defaults to `my-ps10`. A blank or invalid value uses the default. Workspace settings cannot
override it. Pi Studio saves only to VS Code user settings. If you previously set the value in
Pi's `~/.pi/agent/settings.json`, copy it to the VS Code setting to keep using it in Pi Studio.
The Pi CLI reads `entrypoint` from `~/.pi/agent/extensions/claude-agent-sdk/config.json` (the user
file only; the same key in a workspace file is ignored), which Pi Studio leaves unchanged. The old
`claudeAgentSdkProvider` block in `settings.json` is no longer read by the Pi CLI. Changes apply
from the next model or Web tool call, replacing a resident process if necessary. The next model catalog fetch also uses the value; saving does not trigger a fetch.

The settings in the table are also VS Code settings. Each is read on every model call,
so a change applies without `/reload`.

| Setting                             | Default | Effect                                                                                                                      |
| ----------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------- |
| `pi.claudeAgentSdk.residentSession` | `on`    | `on`: one `claude` process per pi session, sent only what is new. `off`: a process per call, sent the whole history.        |
| `pi.claudeAgentSdk.promptCacheTtl`  | `auto`  | Prompt-cache TTL: `auto` (the CLI decides), `1h` or `5m`. Also sets how long an unused resident process is kept.            |
| `pi.claudeAgentSdk.settingSources`  | `[]`    | Claude Code configuration sources to load (`user` / `project` / `local`). Empty = full isolation. Machine scope.            |
| `pi.claudeAgentSdk.strictMcpConfig` | `true`  | Ignore MCP servers from `~/.claude.json` / `.mcp.json`; only pi's tools are offered. Machine scope.                         |
| `pi.claudeAgentSdk.webTools`        | `auto`  | Web tools `claude_web_search` / `claude_web_fetch`: `auto`, `confirm` or `off`. Machine scope. See [Web tools](#web-tools). |

- The VS Code values in the table replace their corresponding keys in `settings.json`
  (`<agentDir>/settings.json`, `<cwd>/.pi/settings.json`), which CLI `pi` uses. The VS Code defaults
  are passed too, so writing just those keys in `settings.json` does not change them in Pi Studio.
- If `settings.json` lists `@gigamori/pi-claude-agent-sdk` under `packages:`, Pi Studio still runs the
  bundled copy, which reads these settings, and ignores the provider registrations of the listed copy.
- `settingSources` and `strictMcpConfig` loosen the isolation from Claude Code configuration, so they are
  machine-scoped: a workspace's `.vscode/settings.json` cannot change them.
- They loosen it only in a trusted workspace (see [security.md](security.md), Project Trust). In a
  workspace pi does not trust, and for a call that is not tied to a pi session, the provider drops
  `project` and `local` from `settingSources` and turns `strictMcpConfig` on, so `claude` reads
  neither the project's `.claude/` settings and `.mcp.json` nor the MCP servers of `~/.claude.json`.
  `claude` runs in the session's working directory, the folder whose trust was checked.
- The environment variables `PI_CLAUDE_AGENT_SDK_RESIDENT=off` (forces the resident session off),
  `PI_CLAUDE_AGENT_SDK_RESIDENT_STATS` and `PI_CLAUDE_AGENT_SDK_FLAT_WAIT` still apply.
- What each value does in detail (cache TTL on the wire, when the resident session falls back) is in the
  [package README](https://github.com/gigamori/pi-extensions/blob/main/packages/claude-agent-sdk/README.md#configuration).

## Web tools

The `pi-claude-agent-sdk` package provides two pi tools, `claude_web_search` and `claude_web_fetch`, that run Claude Code's built-in WebSearch / WebFetch for the selected Claude model. Each call runs a separate `claude` query. What the tools return and how a query is limited are in the [package README](https://github.com/gigamori/pi-extensions/blob/main/packages/claude-agent-sdk/README.md#web-tools).

Pi Studio offers them while `pi.claudeAgentSdk.enabled` is on and a `pi-claude-agent-sdk/*` model is selected:

- **Chat sessions**: a tab opened while the provider is on gets both tools. A tab that was already loaded when you turned the provider on gets them once it is recreated: `/reload` recreates every open tab that was loaded before the change (a tab that is still busy once it finishes), and closing and reopening the tab or reloading the window does too. Selecting another provider's model hides them, and selecting a Claude model again shows them; the tool set is brought in line before each message is sent and at the start of each turn.
- **Subagent / skill-fork children**: the provider extension is loaded into every child by default, so a child on a Claude model gets the tools. A child with a `tools:` / `allowed-tools:` list gets them only when the list names `WebSearch` / `WebFetch` (or `claude_web_search` / `claude_web_fetch`). A child whose `extensions:` list leaves the package out does not get them, unless its tool list names `WebSearch` / `WebFetch`, which adds the package back.

`pi.claudeAgentSdk.webTools` decides whether they are offered:

| Value     | Effect                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------ |
| `auto`    | Offered, and run without asking (default).                                                                         |
| `confirm` | Offered; each fetch asks first in the chat panel. A child has no dialog, so its fetches are refused; searches run. |
| `off`     | Not offered, in chat sessions and children alike.                                                                  |

- The setting is read at each turn and each call, so a change applies without `/reload`.
- It is machine-scoped: a workspace's `.vscode/settings.json` cannot lift your `off` / `confirm`. It does not stop a workspace from turning the tools on, though: `pi.claudeAgentSdk.enabled` and the default model are window-scoped, so a workspace that turns the provider on and selects a Claude model gets the tools under the default `auto`. Set `off` or `confirm` in your user settings to rule that out.
- It replaces `webTools` in `settings.json`, which CLI `pi` uses; in Pi Studio a value written only there has no effect, also for deciding which children load the package.
- The tools reach the network from a separate `claude` process. Pi Studio's guards do not inspect them; see [security.md](security.md#claude-web-tools-reach-the-network).

## Codemode

[Codemode](codemode.md) is pi's `codemode` tool, not a feature of this provider, and it needs no setting here.

- **The tool reaches Claude like any other.** The provider offers Claude the tools that pi declares for the request as in-process MCP tools named `mcp__cc__<name>`, so `codemode` appears as `mcp__cc__codemode`. pi runs the call, as it does for every tool of this provider; the `claude` process does not run the script.
- **The calls a script makes happen inside pi.** They take pi's own tool path, like a call the model makes directly, so the guards apply ([security.md](security.md#codemode-picodemodeenabled-default-off)). The `claude` process sees only the one `codemode` call. The provider's [tool-result ledger](https://github.com/gigamori/pi-extensions/blob/main/packages/claude-agent-sdk/README.md#tool-result-ledger) does not record the nested calls.
- **`codemode.mode: only` and Claude's tool list.** pi leaves the declarations of the other `direct` tools out of every request, so Claude is offered `mcp__cc__codemode` and no other `direct` tool, `claude_web_search` and `claude_web_fetch` included. A script can still call a tool that is active, those two among them. With `on` the declarations stay.
- **A change of the tool set starts a new `claude` session.** With `pi.claudeAgentSdk.residentSession` `on`, the provider compares the tool set (the name, description and parameters of each tool) before it extends its `claude` process. Changing `codemode.mode` changes that set: `only` drops the other declarations and rewrites the `codemode` description, which lists the callable tools. The next call then starts a new process seeded with the whole history, recorded as `config:tools` in the event log ([package README](https://github.com/gigamori/pi-extensions/blob/main/packages/claude-agent-sdk/README.md#extending-and-falling-back)).

## The Claude Agent SDK download

The provider drives Claude through the Claude Agent SDK, Anthropic's npm package `@anthropic-ai/claude-agent-sdk`. Pi Studio's VSIX does not contain the SDK's JavaScript. While `pi.claudeAgentSdk.enabled` is on, Pi Studio downloads the one version it was built with, once, in the background, and keeps it in the extension's global storage. The `claude` binary is a separate matter and is never downloaded ([Prerequisite](#prerequisite)).

The SDK belongs to Anthropic and is not part of Pi Studio. Anthropic provides it under its own terms (the SDK's `LICENSE.md` points to [Anthropic's legal agreements](https://code.claude.com/docs/en/legal-and-compliance)), which are outside Pi Studio's MIT license. Downloading it with Pi Studio, or putting it in place by hand, does not change that.

| What               | Details                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where it connects  | `registry.npmjs.org` over HTTPS, or the registry you set in `pi.claudeAgentSdk.registry`. One request: `<registry>/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-<version>.tgz`. Nothing about you or your workspace is sent; the request has a `User-Agent` of `pi-studio-claude-agent-sdk`.                                                                         |
| What it fetches    | The package tarball of one fixed version of the SDK (the version is part of each Pi Studio build). About 2 MB; more than 32 MiB is refused.                                                                                                                                                                                                                               |
| How it is verified | The bytes are checked against a SHA-512 that Pi Studio's build fixes, before anything is written. A mismatch discards the download. Pi Studio then unpacks the archive itself, rejecting links, paths that leave the package, and archives beyond 1,000 entries, 16 MiB per file or 64 MiB in all, and moves the result into place only when it is complete.              |
| Where it is kept   | `claude-agent-sdk/<version>/` in the extension's global storage (`globalStorage/gigamori.pi-studio/`). When a newer Pi Studio needs another version, it is downloaded next to the old one, and the old one is removed at the next start. Several VS Code windows share one copy; one downloads and the others wait.                                                       |
| When it happens    | When VS Code starts with the provider on and the SDK is missing; after **Pi: Reload Extensions & Settings** if the last attempt failed or was switched off, or if one of the [download settings](#download-settings) has changed; when a model call finds it missing; and when you press **Retry** on a failure notification.                                             |
| What you see       | The first download shows an information notification (it does not ask). A later version shows a message in the status bar. A failure shows a warning with **Retry** and **Show Output**. Details go to the **Pi: Claude Agent SDK** channel of the Output panel. A model call made while the download runs fails at once and says so; send it again when it has finished. |

### Download settings

All three are machine-scoped, so a workspace's `.vscode/settings.json` cannot change them. A change applies after **Pi: Reload Extensions & Settings** (`/reload`) in the window where you run it: `/reload` looks for the SDK again when one of the three has changed, also while an SDK is in use. No chat tab is rebuilt. Other VS Code windows keep the SDK they use until you run `/reload` there.

- While the download is off and no SDK is on the machine, the next model call also looks again after you turn the download back on or set `pi.claudeAgentSdk.path`.
- After a failed attempt, a model call does not look again: run `/reload`, or press **Retry** on the failure notification.

| Setting                          | Default                      | Effect                                                                                                                                                                                                                                                                      |
| -------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pi.claudeAgentSdk.autoDownload` | `true`                       | `false`: nothing is downloaded. The provider then answers a model call with a message that says so. An SDK that is already on the machine is still used.                                                                                                                    |
| `pi.claudeAgentSdk.path`         | `""`                         | Absolute path of an unpacked SDK that you placed yourself ([below](#putting-the-sdk-in-place-by-hand)). When set, it is used instead of everything else and nothing is downloaded.                                                                                          |
| `pi.claudeAgentSdk.registry`     | `https://registry.npmjs.org` | The npm registry to download from, for a mirror or a proxy registry. `https` only (`http` is accepted for `127.0.0.1`, `localhost` and `[::1]`); no user name, password, query or fragment. The SHA-512 check still applies, so a registry cannot change what is installed. |

### Switching it off

- Set `pi.claudeAgentSdk.autoDownload` to `false`.
- Or set the environment variable `PI_OFFLINE` before VS Code starts. As for the model catalog, any value counts, `0` included. Pi Studio does not download while it is set.
- Or leave `pi.claudeAgentSdk.enabled` off: nothing is looked for or downloaded then.

With the download off and no SDK on the machine, the `pi-claude-agent-sdk/*` models still appear, and a model call fails with a message that names the setting.

### Putting the SDK in place by hand

Use this where the registry cannot be reached and no mirror exists. You need the same version as Pi Studio's build; the error message from a failed attempt, and the **Pi: Claude Agent SDK** channel, name it.

1. Get the package tarball of that version, for example `npm pack @anthropic-ai/claude-agent-sdk@<version>` on a machine that can reach npm.
2. Unpack it so that `package.json` and `sdk.mjs` are directly inside one folder. The tarball keeps everything under a `package/` folder, so strip that level, into a folder you created first: `tar -xzf anthropic-ai-claude-agent-sdk-<version>.tgz --strip-components=1 -C <folder>`.
3. Set `pi.claudeAgentSdk.path` to the absolute path of `<folder>` and run **Pi: Reload Extensions & Settings**.

Pi Studio checks only that the folder's `package.json` names the SDK and has the version it needs, and that `sdk.mjs` exists; it does not check the contents. A folder with another version fails with a message that names the version needed, and nothing is downloaded in its place.

### The `claude` version check

Once the SDK is ready, Pi Studio runs `claude --version` once in the background (no shell, 5 seconds at most; a `.cmd` shim is never run) and compares it with the Claude Code version the SDK was built for. If your `claude` is older, an information notification says so, once for each pair of versions, because an older CLI may not list the newest models. Nothing is downloaded or updated; update Claude Code the way you installed it. When the version cannot be read, nothing is shown.
