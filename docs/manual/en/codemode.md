# Codemode

> 日本語版: [ja/codemode.md](../ja/codemode.md)

Codemode is pi's `codemode` tool. Instead of calling tools one at a time, the model writes a short JavaScript script that calls several tools, runs them in parallel, filters large results, and returns only the output it needs. Pi Studio loads the tool from pi's built-in extensions, so it behaves as in the pi CLI. It is off by default. This page covers turning it on and what changes; the safety notes are in [security.md](security.md#codemode-picodemodeenabled-default-off).

## Turn it on

Two things are needed: Pi Studio has to load the tool, and the session has to have it active.

1. Set the VS Code setting `pi.codemode.enabled` to `true` (default `false`) and run **Pi: Reload Extensions & Settings** (`/reload`). Inside Pi Studio this setting alone decides whether the main session loads codemode, and it overrides `settings.json`: on loads it even when the `extensions` list holds `-builtin:codemode` (or a pattern such as `!builtin:*` that removes it), and off keeps it out whatever `settings.json` says. The pi CLI reads only `settings.json`, so it is not affected, and Pi Studio writes nothing to `settings.json` for this. The settings panel shows the value in its **VS Code settings** section, where you can edit it; on a browser page the row is read-only (see [settings.md](settings.md#vs-code-settings)).
2. Make the tool active. It is registered inactive, so the model does not see it until one of these is true:
   - Add `+codemode` in [**Default tools**](settings.md#default-tools) (`/settings`) to activate it in open main sessions where it is loaded, without another `/reload`. If you add it to `defaultTools` in `settings.json` by hand instead, run `/reload` in the session. A `+codemode` entry already in the file shared with the pi CLI can take effect in Pi Studio once `pi.codemode.enabled` is on and the extension is loaded.
   - With `pi.mcp.enabled` on, an enabled MCP server has `"exposure": "codemode"` ([mcp.md](mcp.md)), or a connected server has a `direct` tool whose parameter names providers reject, which pi moves to `codemode` ([mcp.md](mcp.md)). Pi Studio reads a server without `exposure` as `direct`, so such a tool can come from a server you never gave an exposure. pi then activates codemode by itself, unless `mcp.json` sets the top-level `"autoEnableCodemode": false`. Pi Studio reads a server without `exposure` as `direct`, so write the value in `mcp.json` or choose it in the `/mcp` manager, which saves it.

Child sessions (subagent, skill-fork, taskflow) never get codemode, whatever these settings say.

## How to tell it is on

Two things have to be true: Pi Studio loads the tool, and the session has it active. These checks tell you which of the two is missing.

1. **The setting.** In `/settings`, under **VS Code settings**, the row `pi.codemode.enabled` is on, and you ran `/reload` after switching it. If it is off, the tool is never loaded.
2. **Loaded.** In `/settings`, under **Default tools**, add `+codemode`. If the row shows no warning, the tool is loaded. The warning `No loaded tool is named "codemode"; it is kept as written.` means it is not: go back to step 1.
3. **Active.** The tool is active once `+codemode` is in **Default tools** (it is the same entry as in step 2), or when an MCP server gives it a reason to be (see [Turn it on](#turn-it-on)). Open sessions where the tool is loaded pick up a **Default tools** change without another `/reload`.
4. **See it work.** Name the tool and give it a job that takes several small tool calls:

   > Use the codemode tool: read `package.json` and `README.md` in one script, and tell me how many lines each one has.

   With codemode on, the conversation shows a card named `codemode` with the script the model wrote. Each tool the script called gets a row under the card (here two `read` rows), and the answer follows. With the tool not active, there is no `codemode` card, because the model has no such tool to call; it reads the files with its other tools, one call each.

   ![A `codemode` card in the conversation: the script the model wrote, its output (`package.json: 6 lines`, `README.md: 3 lines`), one row for each tool the script called (two `read` rows) and the answer below it](../images/codemode-card.png)

## What changes

- The model gets a `codemode` tool whose input is JavaScript source. The script runs in a QuickJS sandbox that has no file system, network, Node APIs or timers, and it reaches the outside only through `tools.<name>(args)` and `models`. Only the script's output goes back to the model.
- A script can call every tool the session can call, including MCP tools of `codemode` or `deferred` exposure that are not declared to the model. Each of those calls goes through the guards like a direct call ([security.md](security.md#codemode-picodemodeenabled-default-off)).
- With the `models` global, a script can also run the classifier and image models of any provider you have credentials for, not only the provider of the chat model; their cost is added to the session. Pi Studio leaves this on.
- `tools.decision_model({ role })` tells a script which decision model a use is bound to ([settings.md](settings.md#decision-models)): `{ kind: "bound", provider, id, measuredMatch }`, or `{ kind: "unavailable", cause, detail }` when no usable model is bound. The script can then run that model with `models.classify({ provider, id }, { state, questions })`. The tool is only reachable from a script, and it reads the same `pi.decisionModels.*` settings as Shell Review's decider.
- An image a script outputs with `image()` appears in the `codemode` card as a picture, under the card's text ([chat.md](chat.md)); the card's text gives the path of the file the image was saved to. The picture is drawn from the result the session keeps, so it is there after you reopen the session or reload the window.
- The cost of the `models` calls is recorded on the tool's result, not on the assistant's reply. `/session` counts it in **Total** and in the `Tools/summaries` row of the cost list ([sessions.md](sessions.md)); the usage line under an assistant reply shows only that reply's own usage, so it does not include it.
- While a script runs, each tool it calls gets a row under the `codemode` card, and the card itself does not list the calls. The rows also show a call that waits for an MCP server that is still starting, a call that failed before it started, and each `models` call with its cost; a failed call shows its reason under the row; the total cost of the `models` calls is not repeated on the card (see `/session` above). The rows come back from the saved session when you reopen it or reload the window, without the **Show diff** button ([chat.md](chat.md)). Limit: a view that starts showing the session while the script runs (you switch to its tab, or open or reload the window) shows none of the rows of the calls made so far, including one that waits for an MCP server, until the script next starts or finishes a call, or ends.
- llm-wiki and `only`: with `codemode.mode` set to `only`, the declarations of the other tools, `bash` among them, are left out of the model's tool list. llm-wiki injects `[wiki-active]` only into a session that can call `bash`, so with `pi.llmWiki.enabled` on it injects nothing into the main session, and the llm-wiki commands that need an active wiki, such as `/wiki-file`, stop with "no `[wiki-active]`" (see [Troubleshooting](llm-wiki.md#troubleshooting)). With `codemode.mode` set to `on`, `bash` stays declared and llm-wiki is not affected.

## Settings

- `pi.codemode.enabled` (VS Code setting): described above.
- `codemode.mode` (`on` or `only`) and `codemode.inlineBudget` (estimated tokens for tool declarations in the `codemode` section of the system prompt) are `settings.json` keys that pi's `codemode` tool reads; the settings panel edits them ([settings.md](settings.md#codemode)). A change applies from the next request, also in sessions that are already open; with `only`, the declarations of the other tools are left out from then on.

## Troubleshooting

- The model never uses `codemode`: check that the extension is loaded and the tool is active (see **Turn it on**). Run `/reload` if you changed `pi.codemode.enabled` or added `+codemode` by hand.
- The notification "MCP tools are only reachable from the codemode or tool_search tool, but neither is active; they cannot be called." means that an enabled MCP server has `exposure` `codemode` (or a connected server has a `direct` tool that pi moved to `codemode` because its parameter names are rejected by providers) while neither `codemode` nor `tool_search` is active, usually because `pi.codemode.enabled` is off or because `mcp.json` sets `"autoEnableCodemode": false`. When it is the latter and codemode is loaded, the message reads "…but neither is active (autoEnableCodemode is false); they cannot be called."
- With `pi.codemode.enabled` off, a tool that pi moved to `codemode` for its parameter names also draws a notification from Pi Studio ("pi.codemode.enabled is off, so the MCP tools that only codemode can reach…") after the "MCP servers need attention" one. It is the same fix: turn `pi.codemode.enabled` on and run `/reload`. It is not shown when `pi.codemode.enabled` is already on, and not in a Restricted access host, which keeps `pi.codemode.enabled` off whatever the owner set. A child session has no `codemode`, so turning the setting on does not help it; it gets one line in the developer console instead (see [MCP](mcp.md#child-sessions)).
- With `pi.codemode.enabled` off, `+codemode` in **Default tools** is kept as written and the panel warns that no loaded tool has that name.
