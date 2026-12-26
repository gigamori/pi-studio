<p align="center"><img src="assets/icon.png" width="128" alt="Pi Studio"></p>

# pi-studio

VS Code extension for [pi coding agent](https://github.com/earendil-works/pi) — embeds the agent directly into a sidebar chat panel using the pi SDK (`@earendil-works/pi-coding-agent`), with no child processes or RPC.

**Why pi-studio?** By running the pi coding agent in-process via the SDK, pi-studio eliminates the latency and complexity of separate process management. You get the full pi agent experience — streaming, tool execution, session management — natively inside VS Code with instant startup and seamless theme integration.

> 日本語版 README は [README_ja.md](README_ja.md) にあります。

## Features

Each feature is documented in detail in the [User Manual](docs/manual/en/index.md).

- **Chat panel** — sidebar or editor-tab chat with streaming, tool-execution display, file attachments, inline `/` command and `@` file completions, in-conversation search (`Ctrl+F`), timeline navigation buttons and keys (`Ctrl+Home` / `Ctrl+End` / `Alt+↑` / `Alt+↓`) that jump to the first or latest message or to the previous or next message you sent, clickable file-path links, and Markdown links that point at a file, that open in the editor, Mermaid diagrams drawn as text, link targets after Markdown links when pi's Show link URLs is on, status dots that show whether a session is running, waiting for an answer, waiting to auto-resume or stopped with an error (on its tab, in the Power access session list and in the Session Dashboard), theme sync ([docs/manual/en/chat.md](docs/manual/en/chat.md))
- **Model picker** — display saved available models immediately and update open pickers in the background when pi's catalog changes; show offline or unverified status without reopening closed pickers ([docs/manual/en/chat.md](docs/manual/en/chat.md))
- **Steer / follow-up** — queue input while the agent is streaming ([docs/manual/en/chat.md](docs/manual/en/chat.md))
- **Branch switching in the timeline** — a message with other versions shows `‹ n/m ›`; the buttons move the session to the neighbouring version's branch, and a row at the end of the timeline offers the same when the session ends at a branch point ([docs/manual/en/chat.md](docs/manual/en/chat.md#switching-branches-in-the-timeline))
- **Browser Access (Power access)** — show a chat session in a browser, on this PC or on another device through Caddy or a forwarded port, in step with its VS Code tab; served by the extension on `127.0.0.1` only through a one-time URL, no accounts; opt-in with `pi.browserAccess.power.enabled`; a browser signed in once with the Power access URL opens the chat tabs of VS Code, the workspace's other sessions, or a new chat, and reaches every window; Reset Power Access signs every browser out; pi-studio writes the Caddy configuration, and the bundled `pi-studio-caddy` skill has the agent fetch (with your approval), start and reload Caddy ([docs/manual/en/browser-access.md](docs/manual/en/browser-access.md))
- **Browser Access (Restricted access)** — let team members use the agent of a workspace from their own browsers, through your Caddy and a sign-in you control, without VS Code and without your Power access key; a process the extension starts for one single-folder window (`/browser restricted on`) serves them with their own shared history, a sandboxed agent that writes only in its scratch directory and a Shell Review judge, one writer and viewers for each session, forks, files of any kind that members upload and download links for the files each run made, an audit with a hash chain, and the VS Code history to read only when you share it. Not VS Code's Restricted Mode ([docs/manual/en/browser-access.md](docs/manual/en/browser-access.md#restricted-access))
- **Separate Web host** — run the chat on loopback without VS Code, for yourself only. This is separate from Browser Access ([docs/manual/en/web-host.md](docs/manual/en/web-host.md))
- **Session management** — `/new`, `/resume`, `/fork`, `/tree`, `/compact`, import/export, plus a full Session Dashboard ([docs/manual/en/sessions.md](docs/manual/en/sessions.md))
- **Git Checkpoint** — snapshot and restore the working tree at any point in a session ([docs/manual/en/checkpoint.md](docs/manual/en/checkpoint.md))
- **Subagents** — delegate tasks to agents with isolated context windows, defined as Markdown files ([docs/manual/en/subagent.md](docs/manual/en/subagent.md))
- **Todolist** — active-driven LLM task list with a draft/approval picker ([docs/manual/en/todolist.md](docs/manual/en/todolist.md))
- **Questions from the agent** — the agent asks with its `ask_user` tool in a form at the tool call: header, full question, options with descriptions, single or multiple choice, and an Other field; opt-in with `pi.askUser.enabled`, on with taskflow ([docs/manual/en/chat.md](docs/manual/en/chat.md#questions-from-the-agent))
- **xml-wf decisions** — answer a pending workflow question from the main chat without sending the question or answer back to the model ([docs/manual/en/chat.md](docs/manual/en/chat.md#xml-wf-decisions))
- **Role-mode** — per-turn framework + mode + role injection via `mode:` / `role:` slugs ([docs/manual/en/role-mode.md](docs/manual/en/role-mode.md))
- **Kanban board** — Trello-like board over taskflow projects ([docs/manual/en/kanban.md](docs/manual/en/kanban.md))
- **MCP servers** — connect stdio and HTTP MCP servers through pi's built-in MCP extension and give their tools to the model ([docs/manual/en/mcp.md](docs/manual/en/mcp.md))
- **Codemode** — let the model write a script that calls several tools in parallel and filters their output before it comes back; opt-in with `pi.codemode.enabled`, and every tool call the script makes passes the same guards ([docs/manual/en/codemode.md](docs/manual/en/codemode.md))
- **Usage-limit auto-resume** — when a 5-hour or weekly usage limit (zai, the Claude Agent SDK provider, ChatGPT/Codex) ends a response, wait idle until it resets and then send a short message that continues the task; opt-in with `pi.usageLimitResume.fiveHour` and `pi.usageLimitResume.weeklyOrLonger`, main sessions only, pi-studio only ([docs/manual/en/usage-limit-resume.md](docs/manual/en/usage-limit-resume.md))
- **Environment facts** — every session, child sessions included, is told about this machine (OS, bash path dialect, how to read the clock, case sensitivity); on by default, with no setting and independent of the Workspace Sandbox; replace the text or switch it off with a `<pi-studio-env>` block in `AGENTS.md`, which the `pi-studio-env` skill generates, installs and checks; the same skill installs rule templates for `AGENTS.md` (shared checkout, build output, git worktrees, long-running commands, line endings). A file the model touches that uses CRLF is announced, and a `write` over an existing file keeps its line endings ([docs/manual/en/env-preamble.md](docs/manual/en/env-preamble.md))
- **Model-specific system prompts** — Markdown files in `~/.pi/agent/model-prompts/` (or a trusted project's `.pi/model-prompts/`) whose text is added to the system prompt only while a provider / model matching their frontmatter globs is selected, child sessions included ([docs/manual/en/model-prompts.md](docs/manual/en/model-prompts.md))
- **llama.cpp provider** — pi's built-in llama.cpp extension: the models of a llama.cpp router server with their thinking levels and labels, and `/llama` to load, unload and download models; off with `-builtin:llama.cpp` in `settings.json` ([docs/manual/en/providers.md](docs/manual/en/providers.md))
- **Providers panel** — add, edit, and remove `models.json` provider definitions (local/self-hosted endpoints, custom providers) without hand-editing JSON ([docs/manual/en/providers.md](docs/manual/en/providers.md))
- **Settings panel** — edit pi's `settings.json` settings (shell command prefix, network, privacy, default tools, thinking level per model) and most `pi.*` VS Code settings from `/settings`, without hand-editing JSON ([docs/manual/en/settings.md](docs/manual/en/settings.md))
- **Claude Agent Provider** — drive Claude via the Claude Agent SDK as a plain pi model, with Web search / fetch tools in chat and child sessions. The SDK's JavaScript is not in the VSIX: while the provider is on, Pi Studio downloads the one version it pins (about 2 MB) once from the npm registry (`registry.npmjs.org`) into its global storage and checks it against a fixed SHA-512 first; turn that off with `pi.claudeAgentSdk.autoDownload` or the `PI_OFFLINE` environment variable, or place the SDK by hand ([docs/manual/en/claude-agent-provider.md](docs/manual/en/claude-agent-provider.md#the-claude-agent-sdk-download))
- **Custom tools** — register any script or binary as an LLM tool via `tools.yaml` ([docs/manual/en/custom-tools.md](docs/manual/en/custom-tools.md))
- **Packages** — install, list, remove and update pi packages from the Command Palette, with a confirmation that names the package and can install without running its scripts ([docs/manual/en/packages.md](docs/manual/en/packages.md))
- **Guided setup** — `Pi: Setup` walks through the guard level (Same as pi, Recommended, Strict), the convenience features, the Shell Review model, the models of child sessions, Browser Access, the rules for `AGENTS.md` and the orchestrator skill; it shows a diff and asks for a confirmation before it writes anything to your user settings, and can be run again ([docs/manual/en/setup.md](docs/manual/en/setup.md))
- **Safety layers** — Project Trust, Workspace Sandbox (with per-path access rules in `.pi/access-rules.yaml`: no access, read-only or writable, for the file tools and shell commands, every change approved by you), Permission Gate, Protected Paths, strict WebView CSP ([docs/manual/en/security.md](docs/manual/en/security.md))

pi-studio's own settings live under the `pi.*` namespace in the VS Code Settings UI, and pi's `settings.json` settings are edited in the settings panel (`/settings`) — see the [settings reference](docs/manual/en/settings.md). Some slash commands behave differently from the pi-mono CLI — see [docs/manual/en/cli-differences.md](docs/manual/en/cli-differences.md).

## Install

pi-studio needs VS Code 1.105 or later, or an editor built on it such as VSCodium.

- **VS Code**: open the Extensions view, search for "Pi Studio" (publisher `gigamori`) and install it, or run `code --install-extension gigamori.pi-studio`.
- **VSCodium and other editors that use Open VSX**: search for the same name in the Extensions view, or run `codium --install-extension gigamori.pi-studio`.

The first releases are published as pre-releases. To build the extension yourself, see [docs/dev/contributing.md](docs/dev/contributing.md).

Then open the chat with `Ctrl+Alt+3` (or the Pi icon in the Activity Bar) and set up authentication with `/auth`. See [docs/manual/en/getting-started.md](docs/manual/en/getting-started.md) for the full walkthrough.

## The Claude Agent SDK is a third-party component

The Claude Agent provider uses Anthropic's Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`). The SDK belongs to Anthropic and is not part of this extension. Pi Studio does not ship it: while the provider is on, Pi Studio downloads the SDK from the npm registry onto your machine at run time. The SDK is provided under Anthropic's terms, which are outside this extension's license. You can stop the download with the `pi.claudeAgentSdk.autoDownload` setting or the `PI_OFFLINE` environment variable. The provider also needs the `claude` command (Claude Code) installed on your machine; Pi Studio does not install it. Details: [docs/manual/en/claude-agent-provider.md](docs/manual/en/claude-agent-provider.md#the-claude-agent-sdk-download).

## Data and network use

Pi Studio sends nothing to its publisher: it has no telemetry or analytics, and the publisher receives no data from it. What leaves your machine goes to the services you choose:

- **Your model provider.** When you send a message, your prompt, attachments, the system prompt, the tool definitions and the tool results (which can hold file contents and command output) go to the provider of the model you picked, or to an endpoint you set up yourself. The provider's terms and privacy policy decide how they are handled. Signing in with ChatGPT also sends OpenAI a stable ID of this installation ([authentication.md](docs/manual/en/authentication.md)).
- **The model list.** pi refreshes its model catalog in the background over the network (from `pi.dev`, and for some providers from the provider). The environment variable `PI_OFFLINE` stops it.
- **The Claude Agent SDK download.** Only while `pi.claudeAgentSdk.enabled` is on: one request to the npm registry for the SDK version Pi Studio pins; nothing about you or your workspace is sent. `pi.claudeAgentSdk.autoDownload` or `PI_OFFLINE` stops it ([details](docs/manual/en/claude-agent-provider.md#the-claude-agent-sdk-download)).
- **Tools that reach the network.** The Claude Agent provider's `claude_web_search` and `claude_web_fetch`, and any tool the model or you run (shell commands, MCP servers, your own tools), go to the addresses they are given.
- **What you start yourself.** `/share` uploads a session to Radius or a secret GitHub gist after a confirmation; `Pi: Setup` can fetch the orchestrator skill from GitHub; the bundled `pi-studio-caddy` skill fetches Caddy only with your approval; the package commands install from npm or git; the models.dev import (off by default) fetches its catalog.
- **Images in replies.** `https:` images in the chat are loaded from their host when shown, while `pi.browserChat.allowRemoteImages` is on (the default).
- **Browser Access** (off by default) serves the chat to the browsers you let in.

Nothing is anonymized: data is sent as it is. Pi Studio keeps sessions, settings and the downloaded SDK on your machine only (pi's agent directory, `~/.pi/agent` by default, and VS Code's extension storage). Pi Studio has no privacy policy of its own, because its publisher receives no data; the privacy policies of the providers and services you use apply. More in [docs/manual/en/security.md](docs/manual/en/security.md).

## Documentation

| Area            | Audience                                    | Entry point                                                            |
| --------------- | ------------------------------------------- | ---------------------------------------------------------------------- |
| User Manual     | End users (English `en/` + Japanese `ja/`)  | [docs/manual/en/index.md](docs/manual/en/index.md)                     |
| Developer docs  | Developers, human and LLM (mostly Japanese) | [docs/dev/index.md](docs/dev/index.md)                                 |
| Troubleshooting | End users                                   | [docs/manual/en/troubleshooting.md](docs/manual/en/troubleshooting.md) |

## Security

pi-studio's defaults track the plain `pi` CLI, so its extra safety layers ship **off** and are opt-in: file-tool access restricted to the workspace (Workspace Sandbox), confirmation before dangerous shell commands, `bash` and `powershell` alike (Permission Gate), and blocked writes to `.env` / `.git/` / `node_modules/` and to pi's `settings.json` files (Protected Paths). Project Trust is the exception and is **on** by default — a workspace's project-scope `.pi/` resources load only after an explicit trust decision (`/trust`) — because the CLI gates them too. User-defined tools and MCP servers run outside the sandbox even when it is on — trust the repositories you open. Details: [docs/manual/en/security.md](docs/manual/en/security.md); design principles: [docs/dev/architecture.md](docs/dev/architecture.md#security-設計原則).

## Architecture

pi-studio embeds the pi SDK (`@earendil-works/pi-coding-agent`) directly in the VS Code Extension Host. The WebView renders the chat UI via `@gigamori/pi-web-ui` Lit components, communicating with the Extension Host through a typed `postMessage` protocol.

```
Extension Host (Node.js, CJS)          WebView (Browser, IIFE)
┌──────────────────────────┐           ┌──────────────────────────┐
│ extension.ts             │           │ webview-entry.ts         │
│   └─ ChatPanelProvider   │◄─────────►│   ├─ AgentProxy          │
│       ├─ AgentSession    │ postMsg   │   ├─ AgentInterface      │
│       ├─ SessionManager  │           │   │   ├─ MessageList     │
│       ├─ ModelRegistry   │           │   │   ├─ MessageEditor   │
│       ├─ SettingsManager │           │   │   └─ StreamingMsg    │
│       ├─ AuthStorage     │           │   ├─ Command overlay     │
│       └─ ResourceLoader  │           │   └─ Auth settings panel │
└──────────────────────────┘           └──────────────────────────┘
```

For detailed architecture documentation — project structure, build system, SDK integration patterns, and known gotchas — see [docs/dev/architecture.md](docs/dev/architecture.md).

## Development

The development setup (prerequisites, the checkouts that sit next to this repository, build and test commands) and the contribution rules (git workflow, doc-sync rules) are in [docs/dev/contributing.md](docs/dev/contributing.md). Developer documentation starts at [docs/dev/index.md](docs/dev/index.md).

## Dependencies

- `@earendil-works/pi-coding-agent` — SDK: AgentSession, SessionManager, ModelRegistry, etc.
- `@gigamori/pi-web-ui` — Lit web components: AgentInterface, MessageEditor, MessageList
- `@earendil-works/pi-agent-core` — Agent interface types
- `@earendil-works/pi-ai` — Model types, streaming
- `lit` — Web component framework
- `lovely-mermaid` — Mermaid diagrams as box-drawing text in the chat (same version as pi)
- `rolldown` — Bundler (CJS + IIFE outputs)

## License

MIT. See [LICENSE](LICENSE). The license texts of the third-party packages that the extension carries are in `dist/THIRD-PARTY-NOTICES.txt` inside the installed extension.
