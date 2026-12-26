# Subagent

> 日本語版: [ja/subagent.md](../ja/subagent.md)

A subagent is a separate session that the main session starts to do one task. It has its own context window, works on the task alone and hands the result back to the session that started it, so a long search or a side job does not fill the main conversation. You can start one yourself with `/@agent-name task`, or let the model decide to delegate. Disabled by default.

## Turn it on

1. Set `pi.subagent.enabled` to `true` in VS Code Settings (it is also a row in **VS Code settings** of `/settings`).
2. Run **Pi: Reload Extensions & Settings** (`/reload`) in the tab that should use it. The setting is read each time the `subagent` tool is rebuilt, which `/reload` does.
3. Type `/@` in the input. The command menu lists the agents you can start; with no agent files of your own it lists only [`general-purpose`](#the-built-in-general-purpose-agent).

While it is on:

- The `subagent` tool is registered on every session, so the model can delegate by itself.
- Each agent definition appears as a `/@agent-name` command in the command menu. `/subagent <agent> <task>` works too.
- With it off, there is no `subagent` tool and no `/@` command; the model cannot delegate. (The read-only `delegation_contract` tool is registered either way; see [Delegation contract observation](#delegation-contract-observation).)

What you see: the main conversation shows the `subagent` call and the result the child returns. The child's own steps are not in it; they are saved in a separate session file (see [Invocation modes](#invocation-modes)). A background run that ends later arrives as a "Subagent result" card (see [Stop confirmation and results](#stop-confirmation-and-results)).

## Agent definitions

An agent definition is a Markdown file: the frontmatter says what the agent is, and the text below it is the agent's system prompt. Write one before you use the command, so that `/@` has something to offer besides the built-in agent. The steps below make one.

### Make your first agent

1. Create the folder `.pi/agents/` in your workspace (project agents) or `~/.pi/agent/agents/` (user agents, for every workspace). `~/.pi/agent` follows `PI_CODING_AGENT_DIR` when it is set.
2. Create `scout.md` in it. Only `.md` files directly in the folder are read.

   ```markdown
   ---
   name: scout
   description: Fast codebase reconnaissance
   tools: read, grep, find, ls
   model: claude-haiku-4-5
   ---

   You are a fast reconnaissance agent. Read files and report structure.
   ```

   `tools:` is the list of tools the agent may use, and `model:` the model it runs on. Both are optional; leave `tools:` out and the agent gets every tool it can call (see [Frontmatter tool/extension control](#frontmatter-toolextension-control)).

3. `name` and `description` are required. A file without one of them is skipped without a warning, and the agent never appears.
4. Open a new tab (or switch away from the tab and back). The `/@agent-name` menu lists the file at once, but a tab that was already open keeps the `subagent` tool it was created with, so the model sees the new agent only in a new tab.
5. Type `/@scout find all API endpoints` and send it. The model is told to call the `subagent` tool with your agent and task.

A project agent is read from the nearest `.pi/agents/` folder found from the working folder upward. When both places hold an agent with the same name and both scopes are read, the project one wins. Project agents are used only in a trusted workspace (see [Scope defaults and Project Trust](#scope-defaults-and-project-trust)).

The two places agents are read from:

- `~/.pi/agent/agents/*.md` — user-level agents (loaded for `agentScope: "user"` (the default) and `"both"`; skipped when `agentScope: "project"`)
- `.pi/agents/*.md` — project-level agents (requires `agentScope: "both"` or `"project"`)

### Scope defaults and Project Trust

`agentScope` says which of the two agent folders are read: `user`, `project` or `both`. Resolution order is `params.agentScope ?? <host default> ?? "user"`. Pi Studio has no separate `/subagent` command handler (unlike the CLI) to distinguish an LLM-initiated tool call from a human-invoked `/subagent` command or `/@agent-name` menu selection, so it injects the same host default — `agentScope: "both"` — for every invocation, regardless of who triggered it. The LLM can still pass `agentScope: "user"` explicitly to narrow it.

Project-level agents are further gated by [Project Trust](security.md#project-trust-piprojecttrustrequireexplicittrust-default-on): in an untrusted workspace, an effective scope of `project` or `both` — from any of the above — is downgraded to `user`, and a warning is prepended to the result:

```
[subagent] warning: agentScope '<scope>' requested but the project is not trusted — downgraded to 'user' (project-local .pi/agents/ excluded)
```

The command menu itself only lists `/@agent-name` entries for project-level agents when the workspace is trusted, so an untrusted workspace never offers an agent it would immediately downgrade.

### Frontmatter tool/extension control

- `tools:` — allowlist over the child's whole tool registry (extension tools included). Absent = the child inherits every tool it can call (a tool whose exposure is `codemode`, `deferred`, or `hidden` is not inherited); `tools: []` = no tools. Claude Code spelling is accepted: entries split on commas and on whitespace outside parentheses, built-in names and their aliases match case-insensitively (`Read` → `read`, `glob` → `find`) while extension tool names are matched as written, and an argument specifier resolves to its leading name — `Bash(git:*)` grants `bash`. pi has no argument-level tool restriction, so that grant is wider than written and a `permission WIDENED: …` warning appears in the subagent result. `NotebookEdit` has no pi equivalent and is dropped with a warning instead of being mapped onto another tool. `WebFetch` / `WebSearch` are mapped to the tool names of the Claude Agent SDK extension (`claude_web_fetch` / `claude_web_search`). With `pi.claudeAgentSdk.enabled` on, that extension loads into every child by default, and a child whose `extensions:` leaves it out gets it back when its `tools:` name `WebFetch` / `WebSearch` (unless `pi.claudeAgentSdk.webTools` is `off`); the tools work while the child runs on a `pi-claude-agent-sdk` model (see [claude-agent-provider.md](claude-agent-provider.md#web-tools)). With the provider off they are dropped with an `unresolved tool names: claude_web_… — ignored` warning. How this behaves in CLI `pi` is in the [subagent README](https://github.com/gigamori/pi-extensions/blob/main/packages/subagent/README.md). The built-in names are `read`, `bash`, `powershell`, `edit`, `write`, `grep`, `find`, `ls` (the Claude Code spelling `PowerShell` resolves to `powershell`). MCP direct tools follow `pi.childSession.mcp.declaredChildren` first: under `exclude` (default) a child that declares `tools:` gets no MCP at all; under `include` the list does not limit MCP direct tools ([mcp.md](mcp.md#child-sessions)).
- `disallowedTools:` — denylist subtracted after the allowlist. Case and built-in aliases normalize the same way `tools:` does, so `disallowedTools: Read` denies `read`. A Claude Code argument specifier is not resolved on the deny side, though: narrowing `Bash(git:*)` to a denial would deny all of `bash`. Such an entry is dropped from the denylist and reported as `denial NOT applied: …` instead of silently doing nothing.
- `extensions:` — which extension packages load into the child, by npm package name (quote scoped ids: `extensions: "@scope/pkg"`). Absent = the child gets the same extensions the host session has enabled (the child-safe subset — UI-bound extensions like todolist/kanban are always excluded) plus the third-party extensions your session itself loads: packages from your settings `packages` and local extensions, named by package name or `local:<file or folder name>`; packages from a project's `.pi/settings.json` are not inherited in an untrusted workspace. An explicit list narrows that set; `extensions: []` = a child with only the extensions the host adds to every child (see [security.md](security.md)). Unknown names are reported as warnings in the subagent result, never silently dropped.

**Omitting `tools:` is not the same as giving the child your own session's tool set.** It inherits every tool it can call (a tool whose exposure is `codemode`, `deferred`, or `hidden` is not inherited) — including `powershell`, which is not in a normal session's default set. The shell guards cover it either way (see [security.md](security.md)), but if a child has no business running a shell at all, say so with an explicit `tools:` list.

**A child that declares `extensions:` is not covered by Tool Loop Guard unless the list names it.** The guards described in "These guards are always on in subagent / skill-fork children" in [security.md](security.md) stay in every child whatever `extensions:` lists; [Tool Loop Guard](chat.md#tool-loop-guard) is not one of them. A child whose definition declares `extensions:` (including `extensions: []`) has it only when the list names its id, `@gigamori/pi-tool-loop-guard` (quoted, like any scoped id).

## The built-in general-purpose agent

One agent needs no file: **`general-purpose`** is built in. It has no system prompt of its own and gets every tool the child can call, and it is listed with the source `built-in`. It is added whatever the `agentScope`, unless a definition file of that name exists, which then replaces it. A call that names no agent but gives a task uses it, and so does `/subagent <task>` without `--`; a call that names it as `GeneralPurpose` or `generalpurpose`, or with one of the Claude Code names `worker`, `general` and `default`, is mapped to it.

Use it when you want a fresh context for a job and have no agent definition that fits: `/@general-purpose list the files in src/ and say what each one does`.

## Usage

![Typing `/@` in the input lists the agent catalog as inline candidates; with no agent files the only entry is the built-in `/@general-purpose`](../images/subagent-at-completion.png)

- Slash command: type `/@scout find all API endpoints` in the chat input, or `/subagent scout find all API endpoints`
- Command menu: selecting `/subagent` or `/@agent-name` from the command menu (`/` in the chat input) inserts the label into the input box rather than sending it — add the task text, then submit
- LLM-initiated: the LLM calls the `subagent` tool automatically when it determines delegation is appropriate

![The `subagent` card after `/@general-purpose list the files here`: the call's input (`agent`, `task` and `operation` `run`, which waits for the child), the child's output, and the assistant's reply below it](../images/subagent-result-card.png)

## Invocation modes

The LLM calls the `subagent` tool with one of these:

| Mode     | Parameters                                             | Behavior                                                            |
| -------- | ------------------------------------------------------ | ------------------------------------------------------------------- |
| Single   | `{ agent, task, effort?, timeout? }`                   | One agent, one task                                                 |
| Parallel | `{ tasks: [{ agent, task, effort? }, ...], timeout? }` | Up to 8 agents run concurrently (max 4 concurrent)                  |
| Chain    | `{ chain: [{ agent, task, effort? }, ...], timeout? }` | Sequential execution; `{previous}` placeholder carries prior output |

`effort` is the task difficulty level, `basic`, `pro` or `ultra` ([Task difficulty model configuration](#task-difficulty-model-configuration)); the level decides which model the child runs on. When `pi.subagent.explicitModels` is set, a call can also carry a `model` (see [Explicit model per call](#explicit-model-per-call)); otherwise the tool has no `model` argument.

Each subagent runs as an independent `AgentSession` with its own LLM context, tool set, and optional execution-effort profile. Child sessions are persisted under a `subagents/` subdirectory next to the host session file (invisible to `/resume`; lineage is recorded for log analysis); a child that never produced output leaves no file. With taskflow on, a `pj:<project>` near the start of the child's prompt gives it that project's index and rules (see [Project context in subagent children](taskflow.md#project-context-in-subagent-children)).

`timeout` is an optional positive finite number of seconds (at most the delegation limit, `pi.childSession.timeoutSeconds`, 3300 by default), measured from the start of the tool call. For parallel and chain, the top-level value covers the entire invocation, including setup, waiting and all steps; `tasks[].timeout` and `chain[].timeout` are rejected. Omitting it runs the call under the delegation limit; a longer value is refused with `outcome=error` and no child starts. Pi Studio rewrites `/subagent` and `/@agent-name` input into an instruction to the LLM to call the tool (unlike the CLI's direct `/subagent` handler); the Studio slash syntax does not provide a `timeout` flag. An LLM tool call can supply the top-level argument.

## Stop confirmation and results

`pi.childSession.stopGraceSeconds` (machine-only, default 30) limits the wait for confirmation after a stop request, including cancellation without `timeout`. An unset value uses 30; an invalid value warns once per value and falls back to 30. Run `/reload` to apply changes to subsequent children; already-running children keep their prior value.

`pi.childSession.timeoutSeconds` (machine-only, default 3300) is the deadline of one delegation and the upper bound of `timeout`; a skill-fork run has the same deadline. An unset value uses 3300; an invalid value (not above 0, above 2147483, or not a number) warns once per value and falls back to 3300. The delegation contract reports it as `defaultTimeoutSeconds` and `maxTimeoutSeconds`. Run `/reload` to apply changes to subsequent children.

A `subagent` call without `operation` starts the child in the background and returns a `runId` at once; the model then follows it with `operation: "wait"`, `status`, `steer` and `stop`, and `operation: "run"` blocks until the child ends (see [Background runs](https://github.com/gigamori/pi-extensions/blob/main/packages/subagent/README.md#background-runs) in the subagent README). When a background run ends while no `wait` is in progress, its result arrives in the chat as a follow-up message, shown as a "Subagent result" card, and starts a turn. Closing the tab, `/new`, `/reload` and quitting stop the background runs of the session they end, and nothing is delivered for them.

What a child uses is added to the session that started it, so `/session` ([sessions.md](sessions.md)) counts it in the total and in the per-model rows. It is recorded when the child's run ends, one entry per model, whether the run succeeded, failed, was stopped or timed out. A parallel or chain call records each child separately, and a child that starts subagents of its own includes theirs. Usage that has no model of its own (compaction, branch summaries and tool results in the child) is counted under the model of the child's last response. A background run is recorded only when its result is delivered to the chat. A run that ends after its session is gone (the cases above where nothing is delivered) is not recorded, so its usage is missing from that session's total. The figure under the input box does not include children (see [sessions.md](sessions.md)).

The other children are recorded the same way, one entry per model in the session that started them. A skill-fork run (`/skill:<name>`, or a `SKILL.md` read that a fork answers) is recorded when it ends, whether it completed, failed or was stopped, and before its result reaches the chat. A taskflow `Agent` call records every attempt that ran, so a call that went on to another candidate after a failure has an entry for each attempt. A `/btw` side question is recorded in the session that asked it, however it ends; see `pi.btw.enabled` in [settings.md](settings.md). For all of these, a child that is still running when the session that started it is replaced (`/new`, `/reload`, closing the tab) is not recorded, so its usage is missing from that session's total.

Child sessions started by subagent, skill-fork and the taskflow `Agent` tool also bound the commands they run: a `bash` or PowerShell call in the child that has no timeout gets 600 seconds, and a longer one is cut back to 600, whatever `pi.shellTimeout.enabled` says (see [settings.md](settings.md)). A command that takes longer should be run in the background and polled.

For unpinned calls, when a valid deadline was supplied, a stop was requested, an error occurred inside the tool after argument validation, or a registered descendant is unconfirmed, the first result line is `[subagent] outcome=…` (with available `cause`, `run`, timestamps and error). A top-level `timeout` outside the accepted range (for example `0`) does not reach the tool: pi's argument validation rejects the call with its generic `Validation failed for tool "subagent"` error, without an `outcome=` line, and no child starts. Details are in the [subagent README](https://github.com/gigamori/pi-extensions/blob/main/packages/subagent/README.md#deadline-stop-confirmation-and-outcome). Parallel/chain results then give per-task outcome lines. A successful call that was given no `timeout` retains the previous content without the prefix. A `stopped` result means the initial child prompt and registered descendants settled within grace; `stop_unconfirmed` means settlement could not be confirmed and work may still be running. Neither result undoes existing writes or external effects, terminates detached OS children or background extension work, or imposes a strict wall-clock limit on the whole invocation.

Skill-fork uses the same grace on cancellation of the `SKILL.md` read path. Non-completed read replacements carry `outcome`, `cause` and `run` where available; non-completed `/skill:` results start with `[skill-fork] outcome=…`. The `/skill:` input path itself is not cancellable.

A child that calls the same missing tool name three times in a row is stopped by [Tool Loop Guard](chat.md#tool-loop-guard). The `subagent` call then returns with `[subagent] outcome=error` as its first line, which also carries `error=This operation was aborted` (or a similar generic abort message), and the result text is that same message. The result does not name Tool Loop Guard as the cause; the `[tool-loop-guard] aborting:` line is in the window's developer console (details in Tool Loop Guard). A child whose definition declares `extensions:` is not covered unless the list names Tool Loop Guard (see Frontmatter tool/extension control below).

## Task difficulty model configuration

Configure the nine `pi.childSession.model.*` settings to make selected task-difficulty values available to the LLM. The difficulty levels are `basic` (mechanical work) / `pro` (normal analysis or implementation) / `ultra` (design, diagnosis, or critical review) — the same values in the settings and on the wire to the LLM; the names sort dictionary-ascending so the settings UI lists them in ascending difficulty. For each level, set both the provider and model ID together (e.g., `pi.childSession.model.ultraProvider` = `anthropic`, `pi.childSession.model.ultraModel` = `claude-sonnet-5`). The thinking level can be set to `inherit` (use the parent session's thinking) or a specific level (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`).

The nine settings:

- basic: `pi.childSession.model.basicProvider`, `pi.childSession.model.basicModel`, `pi.childSession.model.basicThinking`
- pro: `pi.childSession.model.proProvider`, `pi.childSession.model.proModel`, `pi.childSession.model.proThinking`
- ultra: `pi.childSession.model.ultraProvider`, `pi.childSession.model.ultraModel`, `pi.childSession.model.ultraThinking`

In the settings panel (`/settings`), each level is one row (**Subagent model (basic)**, **(pro)**, **(ultra)**) that picks a model and a thinking level from the models you can use now and saves them together, so a level cannot be left half set from there. See [settings.md](settings.md#model-rows).

The LLM selects only the task difficulty level, while the settings determine the concrete model and thinking depth. If a level has no provider or model configured, that level is unavailable to the LLM. If only one of provider/model is set for a level, the entire subagent configuration is treated as invalid and all levels become unavailable until the pair is completed or the level is cleared.

To clear a level, empty **both** its provider and model settings (or reset them from the settings UI). **Clear** on the level's row in the settings panel does this in one step. Emptying only one leaves the half-set state described above. The thinking setting needs no change — it is never read for a level that has no provider and model.

These settings are machine-scoped (workspace settings cannot override them) and apply to every open tab after running **Pi: Reload Extensions & Settings** (`/reload`); a tab that is still busy picks them up once it finishes.

They are not subagent-only. A forked skill (`pi.skillFork.enabled`) that declares an `effort:` in its frontmatter resolves it against the same nine settings, so one level configured here serves both. Resolution does not depend on `pi.subagent.enabled` — with only skill fork turned on the levels still apply, and a misconfigured pair is still reported. The report appears once per distinct mistake rather than once per feature that reads it.

## Explicit model per call

By default the LLM cannot pick a concrete model for a subagent: it picks an `effort` level, or an agent definition's `model:` decides. `pi.subagent.explicitModels` (machine-only, default empty) opens a separate channel in which the LLM may name a model in the `subagent` tool's `model` argument.

- `"registry"`: any model the child session can run. Suited to a single-machine setup.
- An array of `{ "model": "<id>", "provider": "<provider>" }` objects (`provider` is optional): host-configured model entries. Unpinned calls retain historical model-spec expansion of these entries; use v2 when exact-identity authorization is required.
- Empty (the default): the channel is off. The tool has no `model` argument, and a `model` that still arrives is refused with "Explicit model channel is not configured." instead of falling back to the agent's or the parent's model.

How it behaves:

- The execution tool reads the setting while `pi.subagent.enabled` is on; the read-only delegation contract also observes it while execution is off. Skill-fork has no such channel. Run **Pi: Reload Extensions & Settings** (`/reload`) after changing it.
- An invalid value (neither `"registry"` nor an array of objects) shows an error message naming the problem, once per distinct error, and leaves the channel off. Nothing from it is applied.
- The LLM should pass `model` only when you named a model, and pass it as you wrote it: the exact id (ids may contain slashes) or `provider/id`. Matching is case-sensitive, and aliases such as `sonnet` or `opus` are not applied. An unknown or ambiguous name returns an error that lists candidates instead of choosing one.
- `model` and `effort` exclude each other, in single mode and on each `tasks[]` / `chain[]` item.
- The same channel is what lets the delegation contract's resolve carry `request.thinking`, a thinking level you named, or one the instructions it follows pair with the model (see [Delegation contract observation](#delegation-contract-observation)). There is no separate setting for it, and the `subagent` tool still has no `thinking` argument. With the channel open, such a request can replace the `pi.childSession.model.<level>Thinking` value.

The resolution rules, the result fields and the CLI route are in the [subagent README](https://github.com/gigamori/pi-extensions/blob/main/packages/subagent/README.md#explicit-per-call-model-channel).

## Delegation contract observation

The `delegation_contract` tool is for orchestrators, a skill or an agent that hands steps to children. You do not need it to use subagents.

- It is read-only, starts no child, and is registered in every main session, also while `pi.subagent.enabled` is off.
- `observe` says whether the subagent route is `available` or `unavailable` (with the reason: the setting is off, the child-model settings are invalid, or the session has no callable `subagent` tool), which child-model settings are in effect, and the limits a child runs under.
- `resolve` checks one model or effort level and returns a reference that the `subagent` call passes as `expectedResolution`, so that the child runs on exactly that model. The reference survives `/reload` and restarts, and turns `stale` when the model is no longer available or allowed.
- A thinking level can be fixed in `resolve` only while `pi.subagent.explicitModels` is set (see [Explicit model per call](#explicit-model-per-call)).
- It publishes no permission state: a refusal is decided per call.
- The rules in full (when a reference turns `stale`, pinned calls, the request fields) are in [child-sessions.md](../../dev/child-sessions.md#delegation_contract観測用の-tool) and the [subagent README](https://github.com/gigamori/pi-extensions/blob/main/packages/subagent/README.md#published-delegation-v2-contract).

## Troubleshooting

### A subagent runs PowerShell even though I never enabled that tool

Expected. Your own session's default tool set does not include `powershell`, but a subagent or skill-fork child whose definition omits `tools:` inherits **every tool it can call** rather than the default set, so the tool is active there. The guards listed in [security.md](security.md) apply to it, and cannot be turned off per agent. To keep it out of one child, name the tools it may use in that agent's `tools:` declaration — see [Agent definitions](#agent-definitions).

### A newly added agent doesn't appear in the subagent catalog

Trust changes (`/trust`), primary-root switches, and extension-toggle changes all rebuild the `subagent` tool **and** regenerate the open tabs (a tab that is still busy is regenerated once it finishes), so the agent catalog the model sees is up to date right away — no window reload.

Adding or removing an agent definition file (`.pi/agents/*.md`, `~/.pi/agent/agents/*.md`) is the one case that does not regenerate the session: `/reload` rebuilds the catalog, but the tab you are in keeps the tool instance it was created with. Open a new tab (or switch away and back) to pick up the new agent. The `/@agent-name` command menu updates immediately either way.

## Related settings

Every setting below is read when the `subagent` tool is rebuilt: run `/reload` after changing one. The settings panel (`/settings`) shows them in **VS Code settings** (**Child sessions**), and the model settings also as the three **Subagent model** rows ([settings.md](settings.md#model-rows)).

| Setting                                                                | Default           | What it does                                                                                                        |
| ---------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| `pi.subagent.enabled`                                                  | off               | Turns the `subagent` tool and the `/@agent-name` commands on                                                        |
| `pi.subagent.contextMode`                                              | `none`            | What a child starts with: `none` a fresh context, `inherit` the parent's history, `handoff` a handoff text          |
| `pi.subagent.nested`                                                   | off               | Lets a subagent start subagents of its own                                                                          |
| `pi.subagent.depthLimit`                                               | 2                 | How deep nested subagents may go                                                                                    |
| `pi.subagent.explicitModels`                                           | empty             | The explicit per-call model channel ([above](#explicit-model-per-call)). Machine scope                              |
| `pi.childSession.model.{basic\|pro\|ultra}{Provider\|Model\|Thinking}` | empty / `inherit` | The nine settings behind the three difficulty levels ([above](#task-difficulty-model-configuration)). Machine scope |
| `pi.childSession.stopGraceSeconds`                                     | 30                | Wait for the confirmation after a stop request ([above](#stop-confirmation-and-results)). Machine scope             |
| `pi.childSession.timeoutSeconds`                                       | 3300              | Deadline of one delegation. Machine scope                                                                           |
| `pi.childSession.mcp.declaredChildren`                                 | `exclude`         | Whether children that declare `tools:` get MCP ([mcp.md](mcp.md#child-sessions)). Machine scope                     |

`pi.skillFork.enabled` is a different feature ([skills.md](skills.md#skills-that-run-in-their-own-session-context-fork)) that uses the same child sessions and the same difficulty levels.
