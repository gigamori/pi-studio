# MCP Servers

> 日本語版: [ja/mcp.md](../ja/mcp.md)

An MCP server is a program that offers tools to an AI agent, such as "look up the documentation of a library" or "query a database". MCP (Model Context Protocol) is the standard that lets one agent talk to many such servers. Pi Studio connects MCP servers over stdio or streamable HTTP and gives their tools to the model as tools named `mcp__<server>__<tool>` (for example `mcp__context7__query-docs`). It uses pi's built-in MCP extension, so it reads the same `mcp.json` files as the pi CLI. Disabled by default; enable with `pi.mcp.enabled`. Each chat tab has its own connections to the servers. Apply configuration changes with `/reload` in the tab that should use them; the other open tabs keep their connections until you run `/reload` in them.

## Get started

From nothing to a working server in five steps. The example server is context7 (documentation lookup); it is started with `npx`, so Node must be installed on this machine.

1. **Turn it on.** Set `pi.mcp.enabled` to `true` in VS Code Settings (it is also a row in **VS Code settings** of `/settings`). It is off by default.
2. **Write the server into `mcp.json`.** Create `~/.pi/agent/mcp.json` (the file follows `PI_CODING_AGENT_DIR` when that is set) with:

   ```json
   {
     "mcpServers": {
       "context7": {
         "command": "npx",
         "args": ["-y", "@upstash/context7-mcp@latest"]
       }
     }
   }
   ```

3. **Reload.** Run **Pi: Reload Extensions & Settings** (`/reload`) in the tab you will use. The servers start in the background.
4. **Check it in the manager.** Type `/mcp`. The manager lists each server with its state: `starting`, `connecting…`, `connected · <N> tools`, `needs sign-in`, `failed: <reason>` or `disabled`. Wait for `connected`. If it says `failed`, see [Troubleshooting](#troubleshooting).
5. **Use it.** Ask the model something the server can answer, for example "Use context7 to find how to set up routing in Next.js". The model calls a tool named `mcp__context7__…`, which appears as a tool card in the conversation.

The command of a stdio server runs on your machine as soon as the server starts, **without a confirmation**; only list servers you trust (see [security.md](security.md)).

### Terms on this page

- **stdio server and HTTP server**: a stdio server is a program that Pi Studio starts (`command`, `args`); an HTTP server is one that is already running somewhere and is reached by `url`.
- **User-level and project-level**: servers come from `<agentDir>/mcp.json` (every workspace) and, in a trusted workspace, from `<workspace>/.pi/mcp.json` (this project only). `agentDir` is the folder of pi's settings, `~/.pi/agent` by default.
- **Exposure**: how a server's tools are shown to the model. `direct`: declared to the model, which can call them at once. `deferred`: kept back until the model finds them with `tool_search`. `codemode`: not declared; a script of the [codemode](codemode.md) tool calls them. `hidden`: registered but unreachable. Pi Studio reads a server with no `exposure` as `direct`.
- **Manager**: the `/mcp` screen that lists the servers and changes their state ([Manager](#manager)).
- **`tool_search`**: pi's tool for finding the tools the model has not been given ([tool_search](#tool_search)).

## Configuration

Servers come from `<agentDir>/mcp.json` (user level) and, in a trusted workspace, from `<workspace>/.pi/mcp.json` (project level). `agentDir` defaults to `~/.pi/agent` and follows `PI_CODING_AGENT_DIR` when it is set. Both files are read and merged: a project entry with `command`, `url`, or `type` replaces the user-level entry of the same name; a project entry without them only overrides `enabled`, `exposure`, and `toolExposure` of that user-level entry. In an untrusted workspace the project file is not read (see [security.md](security.md)).

```json
{
  "mcpServers": {
    "context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp@latest"]
    },
    "docs": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" }
    }
  }
}
```

- stdio servers: `command`, `args`, `env`, `cwd`. HTTP servers: `url`, `headers`, `oauth`. Both: `enabled` (`false` keeps the entry without connecting), `timeout` (seconds per request), `exposure`, `toolExposure`, `description`.
- `exposure`: `direct` declares the server's tools to the model. `deferred` keeps them out of the model's tool list until the model finds and loads them with `tool_search`, which Pi Studio loads and turns on in the main session when a server uses `deferred` (see [tool_search](#tool_search)). `codemode` does not declare the tools to the model; they are called from the scripts of pi's `codemode` tool, which Pi Studio loads when `pi.codemode.enabled` is on (see [codemode.md](codemode.md)). While that setting is off they cannot be called unless `tool_search` is on and loads them. `hidden` registers them unreachable. **Pi Studio treats a server without `exposure` as `direct`; the pi CLI treats it as `codemode`.** The same `mcp.json` therefore exposes tools differently in the two hosts.
- A `direct` tool whose parameter names providers reject (anything outside letters, digits, `_`, `.` and `-`, such as `$vectorSearch`) is not declared, because declaring it would fail every request. pi moves it to `codemode`, so it can be called only from the scripts of the `codemode` tool. With `pi.codemode.enabled` off, and in child sessions, it cannot be called. Pi Studio reads a server without `exposure` as `direct`, so this reaches those servers too. The notification "MCP servers need attention" names the tool. While `pi.codemode.enabled` is off, a second notification from Pi Studio follows it and says to turn that setting on and run `/reload` to call the tool from codemode; it is not shown in a Restricted access host (which keeps `pi.codemode.enabled` off whatever the owner set) or when `pi.codemode.enabled` is on. A child session gets a different message, which is written to the developer console (see [Child sessions](#child-sessions)). Pi Studio never turns codemode on by itself.
- `toolExposure` sets the exposure of single tools (exact names or `*` patterns), e.g. `"exposure": "hidden", "toolExposure": { "search": "direct" }` to give the model one tool of a server.
- The keys of the old `@gigamori/pi-mcp` extension (`disabled`, `directTools`, `requestTimeoutMs`) are ignored. A server that only had `"disabled": true` connects once MCP is enabled; use `"enabled": false` instead.
- `env` and `headers` values expand `${VAR}`. A value that starts with `!` is run as a command and replaced by its output (`!cmd`); it runs every time the server connects. On Windows, when the configured shell cannot be started, the command falls back to the default shell (cmd.exe).
- When you open `mcp.json`, the editor underlines an unknown key or a wrong value and offers completion (see [Editor checks for pi's JSON files](settings.md#editor-checks-for-pis-json-files)). For an `exposure` that a server does not set, the editor shows `direct`, Pi Studio's default. A `"$schema"` line, which pi's docs suggest, can make the editor use the schema it points to instead of the one Pi Studio ships, depending on the order in which you open files, so leave it out to keep these checks.

## Behavior

- Servers connect in the background when a session starts. The first prompt waits up to 10 seconds for servers with `direct` tools; their tools appear once connected.
- Each chat tab connects the servers itself, when its session is loaded (a new tab, or a restored tab once you switch to it), and disconnects them when the tab is closed or the last chat view of the window closes. With several tabs loaded, each stdio server runs once per tab.
- `/mcp` without arguments opens the manager (see [Manager](#manager)). `/mcp login <server>`, `/mcp logout <server>`, and `/mcp reconnect <server>` act on one server without the manager; an OAuth sign-in opens the browser (only for an `http` or `https` authorization URL; any other scheme is not opened and a warning is shown), shows the authorization URL in a notification, and asks in an input dialog for the URL the browser was redirected to (paste it when the browser runs on another machine). A sign-in started from a Power access page does not open the browser of this PC ([Signing in from a Power access page](#signing-in-from-a-power-access-page)). OAuth credentials are stored in `<agentDir>/mcp-auth.json`, the same file the pi CLI uses. Server log messages go to `<agentDir>/mcp.log`.
- Servers that offer resources add the tools `list_mcp_resources`, `list_mcp_resource_templates`, and `read_mcp_resource`.
- The text a tool returns to the model is stripped of ANSI escape sequences and control characters (TAB, LF, CR kept), and so are the strings and object keys in its `structuredContent`, which another tool that calls an MCP tool receives instead of the text. Text over 20 KB reaches the model with its middle cut out, and the full text is saved to a temp file; the saved file is not stripped. This is a mitigation, not a security boundary.
- A stdio server receives only a short list of environment variables plus its configured `env`: on Windows `APPDATA`, `HOMEDRIVE`, `HOMEPATH`, `LOCALAPPDATA`, `PATH`, `PROCESSOR_ARCHITECTURE`, `SYSTEMDRIVE`, `SYSTEMROOT`, `TEMP`, `USERNAME`, `USERPROFILE`, `PROGRAMFILES`, elsewhere `HOME`, `LOGNAME`, `PATH`, `SHELL`, `TERM`, `USER`. On Windows the operating system also passes `LOGONSERVER`, `USERDOMAIN`, and `WINDIR` to the child process. The pi CLI passes its whole environment, so a server that works in the CLI can fail in Pi Studio for a missing variable; add it to the server's `env`.
- Commands in mcp.json spawn **without confirmation**. See [security.md](security.md).
- Inside Pi Studio, `pi.mcp.enabled` alone decides whether the main session loads MCP, and it overrides settings.json in both directions: on loads MCP even when the `extensions` list of settings.json holds `-builtin:mcp` (or a pattern such as `!builtin:*` that removes it), and off keeps MCP out whatever settings.json says. **A `-builtin:mcp` entry in settings.json no longer keeps MCP off in Pi Studio**; turn `pi.mcp.enabled` off instead. The pi CLI reads only settings.json, so there the entry still turns MCP off, and Pi Studio writes nothing to settings.json for this. Child sessions follow `pi.mcp.enabled` and `pi.mcp.enableInChildSessions`, not the `extensions` list. The settings panel shows the value in its **VS Code settings** section, where you can edit it; on a browser page the row is read-only (see [settings.md](settings.md#vs-code-settings)).
- There is no MCP panel in the chat view and no per-tool token estimate. Per-tool exposure is set in `mcp.json` (`toolExposure`); the manager's tool list is read-only.

## Manager

![The `/mcp` overlay managing a server: its command and config path, its state, and the action list — Tools, Reconnect, Exposure, Disable, Disable in this project](../images/mcp-manager.png)

`/mcp` without arguments opens pi's server manager in an overlay. It lists every server with its state, exposure, and where it is defined; servers that need a sign-in or have failed come first. Move with the arrow keys and press Enter to select, or click an item to select it in one step. Esc (or Ctrl+C when no text is selected) goes back and, on the server list, closes the manager. Depending on its state, a server offers:

- **Tools**: the tools the server offers (read-only). A tool whose exposure differs from the server's shows its own in brackets.
- **Reconnect**, **Sign in** (a server that needs an OAuth sign-in), and **Sign out** (deletes the stored credentials).
- **Exposure**: `codemode`, `deferred`, or `direct`. `hidden` can only be set in `mcp.json`.
- **Disable** and **Enable**; for a user-level server in a trusted workspace also **Disable in this project** and **Enable in this project**.

In a narrow chat view, such as the default sidebar, the manager is drawn at a smaller font (down to 9 px) so that the description of each item and the box lines fit without wrapping. Widen the view for the normal size. When a description is longer than the manager's width, the manager is drawn wider so that nothing is cut off; if it is then wider than the view, scroll the card sideways to read the rest.

A change of exposure or of enabled takes effect at once, with no `/reload`, in the tab where you make it, and is saved to the `mcp.json` that defines the server (the project `mcp.json` for the "in this project" choices). The other open tabs keep their connections as they were and pick up the saved change on their own `/reload`. **Enable** connects the server right away; the command of a stdio server runs without confirmation (see [security.md](security.md)).

**Exposure `codemode`.** Choosing `codemode` for a server writes `"exposure": "codemode"` to the `mcp.json` that defines it, so the choice is still there after `/reload` and after a restart. (pi's own manager deletes the key instead, because `codemode` is pi's default; Pi Studio reads a missing `exposure` as `direct`, so it writes the value.) The server's tools are then not declared to the model, and the scripts of the `codemode` tool call them (see [codemode.md](codemode.md)). That works while `pi.codemode.enabled` is on; while it is off the tools are registered, and only `tool_search`, when it is on, can load them for the model.

If the sign-in screen gives you no way to copy the URL, see [Troubleshooting](#troubleshooting).

## Signing in from a Power access page

When you start a sign-in from a [Power access](browser-access.md) page, the browser of this PC is not opened. You open the sign-in page on the device you are on, from the page:

- **`/mcp login <server>`** shows a dialog that waits for the redirect URL. The dialog also shows the sign-in URL, with **Open** and **Copy URL**. Use this from another device: the dialog has an ordinary input box to paste into. The dialog appears in every view of the session; pressing **Open** in VS Code opens the browser of this PC.
- **The manager** (`/mcp`, then **Sign in**) shows the sign-in URL as a link on its screen.

After you approve, the browser goes to an address of this PC (`http://127.0.0.1:…/callback?…`). In a browser on this PC the sign-in completes by itself. On another device that address does not load: copy it from the browser's address bar, paste it into the input of the sign-in, and press Enter. The pasted address carries the authorization code over the page's connection, so from another device use an `https` origin ([security-browser-access.md](security-browser-access.md#caddy-certificates-and-the-network)).

The sign-in waits 5 minutes, and then fails, also while the dialog or the sign-in screen is open. `/mcp login` says so in a notice. The manager gives no notice and shows the error in the server's menu. Run it again.

**Reloading or losing the connection.** While `/mcp login` waits, a reload or a lost connection of the page cancels the sign-in when no other chat view is open (no chat panel of VS Code and no other page). The notice "Sign-in cancelled." then appears in VS Code, not in the page; run the command again. While another view is open, the sign-in keeps waiting, and the dialog comes back on a view that shows the session. A reloaded page does not get the result notice: `/mcp` shows whether the server is connected. The sign-in screen of the manager closes when the page is reloaded; open `/mcp` and choose **Sign in** again.

A sign-in URL longer than 8192 characters gets no link and is not opened on the PC either; a warning says so.

## tool_search

`tool_search` is pi's tool for tools the model has not been given. It searches the tools of `deferred` and `codemode` exposure by name, description, and server, and declares the matches to the model from its next call on. Pi Studio registers it in the main session but leaves it off:

- It turns on by itself when an enabled server uses `deferred`, either as its `exposure` or in `toolExposure`. The model then calls `tool_search`, and calls the tools it loaded.
- To make it a default for main sessions, add `+tool_search` to [**Default tools**](settings.md#default-tools) in the settings panel (`/settings`), or add it by hand to `defaultTools` in the global `~/.pi/agent/settings.json`. The pi CLI reads that file too, but it [restores recorded tools differently](cli-differences.md#tools-in-reopened-sessions). When active, `tool_search` can also load tools from `codemode` servers, so the model can call them while `pi.codemode.enabled` is off.
- The **tool_search (built-in)** toggle in the settings panel (`/settings`) writes `-builtin:tool-search` (off) or `+builtin:tool-search` (on) to the `extensions` list of settings.json, the same entries `pi config` writes (you can also write them by hand). Off removes `tool_search`, and the tools of `deferred` and `codemode` servers can no longer be reached. Written in the global `~/.pi/agent/settings.json`, it applies to the pi CLI as well. A `!builtin:tool-search` entry in that list also removes it. When a `!` entry in the global list decides or may decide, the panel marks the row; switching the toggle then removes the exact `!builtin:tool-search` entry and writes a `+` or `-` entry, which takes precedence over `!` patterns. There is no VS Code setting for it.

## Child sessions

`pi.mcp.enableInChildSessions` (default: off) also gives MCP to child sessions (subagent, skill-fork, taskflow). A child starts the servers at its first prompt (waiting up to 10 seconds for `direct` servers). Children that share a services bundle share one set of server processes. They are closed 60 seconds after the last of those children has finished (an aborted child counts as finished). A child that starts within that time reuses them; a later one starts them again, waiting up to 10 seconds for `direct` servers. If a child fails before its run starts, the servers can stay running.

By default, children whose agent definition or skill declares tools (`tools:` / `allowed-tools:`, or a non-empty `disallowedTools:`) get no MCP: no server is started for them and their MCP tool calls are blocked. Children that declare no tools get MCP. Set `pi.childSession.mcp.declaredChildren` to `include` to lift this: tool-declaring children then also start MCP, and their declared list does not limit MCP direct tools (what a child receives depends on the order inside one services bundle; do not rely on it). Naming an MCP tool in `tools:` is not supported with either value. Both settings apply on `/reload` to children created afterwards.

Child sessions have no `tool_search` (and no `codemode`), so the tools of a `deferred` or `codemode` server are registered in a child but not declared, and the child cannot call them. Give the tools a child needs `direct` exposure. A `direct` tool that pi moved to `codemode` (parameter names providers reject, see `exposure` above) cannot be called by a child either. When a child uses a server that has such a tool, Pi Studio writes this line once for that child to the window's developer console (**Developer: Toggle Developer Tools**, Console tab, prefixed with `[Extension Host]`; see [Where to find logs](troubleshooting.md#where-to-find-logs)): `[pi-studio] MCP tools whose parameter names providers reject are only reachable from codemode. Child sessions have no codemode, so this child cannot call them.` A child that joins servers another child started gets the line too, and a child that gets no MCP (see above) gets none. The line is not shown to the child's model and does not appear among the child's notifications, and turning `pi.codemode.enabled` on does not help a child. The children of a Restricted access member run in the Restricted access process, which writes the line to its standard error; Pi Studio copies that process's output into the **Pi: Browser Access** output channel.

## Troubleshooting

- **A server shows `failed: …` in `/mcp`.** Read the reason after the colon. The log messages of the server are in `<agentDir>/mcp.log`. A stdio server receives only a short list of environment variables plus its configured `env`, so a server that works in the pi CLI can fail here for a missing variable: add it to the server's `env` ([Behavior](#behavior)).
- **A server shows `needs sign-in`.** Open `/mcp`, pick the server and choose **Sign in**, or run `/mcp login <server>`.
- **A change in `mcp.json` has no effect.** Run `/reload` in the tab that should use it; each tab keeps its own connections until it reloads.
- **A server is `connected` but the model never calls its tools.** Check its exposure in `/mcp`. Tools of a `codemode` server are called only from the `codemode` tool, which needs `pi.codemode.enabled` ([codemode.md](codemode.md#troubleshooting)); tools of a `deferred` server are loaded by the model through `tool_search`.
- **A `-builtin:mcp` entry in `settings.json` does not keep MCP off.** In Pi Studio only `pi.mcp.enabled` decides ([Behavior](#behavior)); turn that setting off.
- **A subagent cannot call a server's tools.** Children get MCP only with `pi.mcp.enableInChildSessions`, and not when they declare `tools:` ([Child sessions](#child-sessions)).
- **The sign-in screen has no way to copy the URL.** Known limitation: the screen has no copy key. Its hint reads "to copy" without naming a key, and Ctrl+X does nothing. With no text selected, Ctrl+C cancels the sign-in, like Esc, instead of copying; with text selected in the overlay, Ctrl+C copies the selection. The URL is wrapped hard across lines at the overlay width, so selecting it with the mouse and copying does not give a clean URL. This matters only when the URL has to be copied, for example when no browser opened it. `/mcp login <server>` shows the URL in a notification; from a Power access page its dialog shows it too, with **Copy URL**.
