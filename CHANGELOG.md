# Changelog

All notable changes to Pi Studio are listed here, newest first.

## [Unreleased]

- Browser Access: signing in to an MCP server from a Power access page no longer opens the browser of the PC. `/mcp login` shows the sign-in URL with **Open** and **Copy URL** in its input dialog. See [Signing in from a Power access page](docs/manual/en/mcp.md#signing-in-from-a-power-access-page).
- Browser Access: a Power access page can sign in to and out of providers, with OAuth or an API key, also from another device (paste the address or code from the sign-in, or use a device code). See [Signing in from a Power access page](docs/manual/en/authentication.md#signing-in-from-a-power-access-page).

## 0.1.0 (pre-release)

The first public release. It is published as a pre-release.

- Chat with the [pi coding agent](https://github.com/earendil-works/pi) in a VS Code sidebar or editor tab, with streaming, tool-execution display, file attachments, `/` command and `@` file completions, in-conversation search and timeline navigation.
- Session management (`/new`, `/resume`, `/fork`, `/tree`, `/compact`, import and export, the Session Dashboard) and Git Checkpoint snapshots of the working tree.
- Subagents, a todolist, role-mode, a kanban board over taskflow projects, MCP servers, codemode scripts, custom tools from `tools.yaml`, and pi packages.
- Providers and settings panels, including the Claude Agent provider. The provider needs the `claude` command (Claude Code) installed on your machine. Pi Studio downloads the Claude Agent SDK from the npm registry at run time instead of shipping it; the `pi.claudeAgentSdk.autoDownload` setting turns that off.
- Browser Access: show a chat in a browser on this PC or on another device (Power access), and let team members use a workspace's agent from their own browsers (Restricted access).
- Safety layers: Project Trust (on by default), and the opt-in Workspace Sandbox, Permission Gate and Protected Paths.

The [User Manual](docs/manual/en/index.md) describes each feature.
