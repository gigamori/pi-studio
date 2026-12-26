# Setup

> 日本語版: [ja/setup.md](../ja/setup.md)

**`Pi: Setup`** in the Command Palette is a guided setup for the things Pi Studio leaves off until you choose them. It asks one question at a time, shows what it would change, and writes only after you confirm. Run it again whenever you want to change a choice.

What it asks about, and the words this page uses for it:

- **Guards**: the safety layers [Workspace Sandbox](glossary.md#workspace-sandbox-and-allowed-paths), [Shell Review](glossary.md#shell-review) (a model judges each shell command before it runs), [Protected Paths](glossary.md#protected-paths), [Permission Gate](glossary.md#permission-gate) and [Shell Timeout](glossary.md#shell-timeout). Step 3 sets them with one choice, the **guard level**. [security.md](security.md) tells what each one does.
- **Convenience features**: 14 settings that turn on [subagents](glossary.md#subagent-and-child-session), [taskflow](taskflow.md), [role mode](role-mode.md) and similar features (step 4).
- **Child sessions** are the sessions a subagent works in. The **orchestrator skill** is a [skill](glossary.md#skill) that reads a document holding a to-do list and runs each step as a child session of its own. Step 6 chooses the models of child sessions.
- **Browser Access** shows the chat in a browser ([Power access](glossary.md#power-access) for you, [Restricted access](glossary.md#restricted-access) for team members). An **origin** is the address a device opens, such as `https://10.8.0.4:8443`; [Caddy](glossary.md#caddy) is the web server that answers it. Step 7 sets the origins.
- **`AGENTS.md` rules**: text that goes into [`AGENTS.md`](glossary.md#agentsmd-and-context-files) so that the agent knows facts about this machine (step 9).

What it can write:

- **Your user settings** (VS Code's User scope), never a folder's `.vscode/settings.json`. The values show up in the Settings editor and in your user `settings.json`.
- **`AGENTS.md`**, the global one in the agent directory or the one of the first workspace folder, and the **orchestrator skill** in `<agent directory>/skills/orchestrator`. Each is written only after its own confirmation. The agent directory is `~/.pi/agent/` unless `PI_CODING_AGENT_DIR` points elsewhere.

It installs and starts no program. Closing a question with Esc never writes anything by itself; see [Cancelling](#cancelling).

## Do you need this?

Not to start. Pi Studio works without it. The features that `Pi: Setup` turns on are off by default, and each of them can also be turned on by itself in the Settings editor ([settings.md](settings.md)). Run `Pi: Setup` when you want to make several of these choices at once and see what they change before anything is written.

| You want to                                          | Do this                                                                                                                                                                                                |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Try Pi Studio first                                  | Skip it. Come back when you want one of the rows below.                                                                                                                                                |
| Turn on the safety layers                            | Run it and choose a level in [step 3](#3-guard-level). Read [security.md](security.md) first.                                                                                                          |
| Use subagents, taskflow and the other agent features | Run it and answer yes to the convenience features in [step 4](#4-convenience-features), or turn on the one you want in [settings.md](settings.md).                                                     |
| Only use Browser Access                              | Skip it and follow [browser-access.md](browser-access.md#turn-it-on). The setup always asks for a guard level first, and a level overwrites guard settings you set by hand ([step 3](#3-guard-level)). |

You cannot jump to a step, but most questions can be declined. Declining step 2 skips the orchestrator skill, **Leave as is** in step 7 changes nothing, and Esc in the `AGENTS.md` list of step 9 skips it. Steps 3 and 4 always decide something: a guard level is absolute, and step 4 either turns on its 14 settings or removes them.

## The steps

| Step                                                         | Asked when                                                                                           | What it can change                           |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| [1. Tool check](#1-tool-check)                               | always                                                                                               | nothing                                      |
| [2. Orchestrator skill](#2-orchestrator-skill)               | always                                                                                               | `skills/orchestrator` in the agent directory |
| [3. Guard level](#3-guard-level)                             | always                                                                                               | the guard settings                           |
| [4. Convenience features](#4-convenience-features)           | unless the guard level is **Same as pi**                                                             | 14 settings                                  |
| [5. Shell Review model](#5-shell-review-model)               | at **Strict** only                                                                                   | 2 settings                                   |
| [6. Models for child sessions](#6-models-for-child-sessions) | the orchestrator skill is in place, the level is not **Same as pi**, and convenience features are on | 9 settings                                   |
| [7. Browser Access](#7-browser-access)                       | always                                                                                               | 1 to 3 settings                              |
| [8. Confirmation](#8-confirmation-and-writing-the-settings)  | when a setting would change                                                                          | writes the settings chosen in steps 3 to 7   |
| [9. AGENTS.md rules](#9-agentsmd-rules)                      | always                                                                                               | `AGENTS.md`                                  |
| [10. Reload](#10-reload)                                     | when anything was written                                                                            | nothing                                      |
| [11. Web search introduction](#11-web-search-introduction)   | unless you cancelled                                                                                 | nothing                                      |

Steps 3 to 7 only collect your choices. Nothing in your settings changes until you press **Apply** in step 8.

## 1. Tool check

The setup looks for `uv`, `node` and, on Windows, Git Bash (the bash Pi Studio uses, as the **Shell** setting resolves it) on `PATH`. It only looks: nothing is started or installed. If something is missing, a dialog lists it with where to get it, and offers **Check again**, **Continue without** and Cancel. When nothing is missing, there is no dialog.

- `uv` runs the Python parts: taskflow runs its hooks through it, and [llm-wiki](llm-wiki.md) needs it. If `uv` is missing and you turn taskflow on in step 4, the confirmation warns that taskflow will not work until it is installed.
- `node`: Pi Studio itself does not need `node` on your `PATH`. It runs on the Node.js that VS Code ships ([getting-started.md](getting-started.md)), so a missing `node` here does not stop Pi Studio. It matters when you install a package whose source starts with `npm:` ([packages.md](packages.md)), because that runs `npm`, which needs Node.js on `PATH`.
- Git Bash (Windows only) is the bash that the `bash` tool uses.

A tool you just installed may not be visible to this VS Code until you restart it. Cancel (or Esc) ends the setup.

## 2. Orchestrator skill

The orchestrator skill reads a document that holds a todo list and runs each step as its own isolated subagent turn. The setup can download it from the `skills/orchestrator` directory of the [`gigamori/ai-agent-toolkit`](https://github.com/gigamori/ai-agent-toolkit) repository (branch `main`).

1. A dialog says whether the skill is installed and asks to **Check GitHub**. That contacts GitHub, without signing in, to find the latest commit and the list of files. Cancel skips this step.
2. A second dialog shows what would happen. A first install shows the number and size of the files, the commit and the destination. An update shows the new, changed and removed files, **the files you changed by hand (the changes are lost)** and the files you added (they are removed). **Continue** downloads and places them.

The files are first written to a temporary directory and replace the old directory only when every file arrived with the size GitHub reported. A record, `.pi-studio-orchestrator.json`, in the placed directory holds the commit and a hash of each file. On the next run it lets the setup tell what you changed by hand, and say that the skill already matches the latest commit when it does.

The setup leaves `skills/orchestrator` as it is, with a message, when it is a link (a symbolic link or a junction), a git checkout (it holds `.git`), or a file. A directory without that record is replaced only after the dialog says it was not placed by the setup. When `skills` itself is a link, the files are written to its target and the dialog says so. If GitHub cannot be reached, this step reports the failure and the others go on. The skill is loaded by the [reload](#10-reload) at the end.

## 3. Guard level

The first question ("Pi setup (1/2): guards") sets the [safety layers](security.md) in one choice:

| Level           | What it does to your user settings                                                                                                                                                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Same as pi**  | Removes every setting this setup writes, guards and convenience features included, so each returns to its default (off). The convenience question is skipped. The review model settings and the child session model settings are left as they are. |
| **Recommended** | Turns on `pi.workspaceSandbox.enabled`, `pi.protectedPaths.enabled`, `pi.permissionGate.enabled` and `pi.shellTimeout.enabled`, and removes `pi.workspaceSandbox.shellReview` (Shell Review off).                                                  |
| **Strict**      | The four settings of **Recommended** plus `pi.workspaceSandbox.shellReview`. Step 5 then asks which model reviews the shell commands.                                                                                                              |

![The first question of the setup, "Pi setup (1/2): guards": Same as pi, Recommended and Strict, each with a one-line description](../images/setup-guard-level.png)

See [Workspace Sandbox](security.md#workspace-sandbox-piworkspacesandboxenabled-default-off), [Shell Review](security.md#shell-review-piworkspacesandboxshellreview-default-off), [Permission Gate](security.md#permission-gate-pipermissiongateenabled-default-off) and [Protected Paths](security.md#protected-paths-piprotectedpathsenabled-default-off) for what each layer does.

**Shell Timeout (`pi.shellTimeout.enabled`)** is the fourth setting of **Recommended**. It gives every `bash` and PowerShell call of the chat a time limit of `pi.shellTimeout.seconds` (600 seconds by default): a call that sets none gets it, a call that asks for more is cut back to it, and the tool stops a command that runs past it. A command that needs longer has to run in the background and be checked later. Child sessions have a limit of their own, 600 seconds, whatever this setting says. It applies after `/reload` ([settings.md](settings.md#extensions)). What it covers and what you see are in [Shell Timeout](security.md#shell-timeout-pishelltimeoutenabled-default-off).

**A level is absolute.** A setting the level sets is overwritten, and a setting it does not set is removed from your user settings, so it returns to its default. This includes values you set by hand, and a value that equals the default is removed too. The confirmation lists every such change.

A workspace setting can still override a user value. The confirmation marks those lines with `a workspace setting overrides this value; in effect now: …`, and the settings whose scope is machine or application ignore workspace values altogether.

## 4. Convenience features

The second question ("Pi setup (2/2): convenience features") offers to turn on these 14 settings together, or to remove them from your user settings:

| Settings                                                                  | What they turn on                                                               |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `pi.subagent.enabled`, `pi.subagent.nested`, `pi.subagent.depthLimit` (2) | [Subagents](subagent.md), nested subagents, and a nesting depth of 2            |
| `pi.skillFork.enabled`                                                    | Skills marked `context: fork`, which run in an isolated session                 |
| `pi.subagent.explicitModels` (`"registry"`)                               | The explicit per-call [model channel](subagent.md#explicit-model-per-call)      |
| `pi.taskflow.enabled`, `pi.taskflow.kanban.enabled`                       | [taskflow](taskflow.md) and its [kanban board](kanban.md)                       |
| `pi.roleMode.enabled`                                                     | [Role mode](role-mode.md)                                                       |
| `pi.btw.enabled`, `pi.remove.enabled`                                     | The `/btw` and `/remove` commands                                               |
| `pi.usageLimitResume.fiveHour`                                            | [Auto-resume](usage-limit-resume.md) after a 5-hour usage limit                 |
| `pi.gitCheckpoint.enabled`                                                | [Git Checkpoint](checkpoint.md)                                                 |
| `pi.askUser.enabled`                                                      | The agent's `ask_user` tool                                                     |
| `pi.nestedAgentsMd.enabled`                                               | Telling the agent about `AGENTS.md` files below the session's working directory |

The depth limit 2 is the default, so the setup writes it only when yours differs. If you do not enable the features, these settings are removed from your user settings, and any you turned on yourself return to their defaults.

**Auto-resume can spend money while nobody is watching.** `pi.usageLimitResume.fiveHour` makes Pi Studio send a message by itself after a 5-hour usage limit resets, so that the task goes on. That message is a billable request to your provider, sent without you. The confirmation does not warn about it. The setup does not turn on `pi.usageLimitResume.weeklyOrLonger`. To keep auto-resume off, turn the other convenience features on one by one in [settings.md](settings.md), or untick `pi.usageLimitResume.fiveHour` after the setup. [usage-limit-resume.md](usage-limit-resume.md) tells which providers and errors it covers.

The confirmation adds two cautions when you enable them: a skill run with `pi.skillFork.enabled` can run a shell command in a child session without a trust prompt, and with `"registry"` a model can name any available model for a child, so an expensive one can be chosen without notice.

## 5. Shell Review model

At **Strict**, Shell Review asks a model about every shell command before it runs. The list offers:

- **Keep the current review model**, when `pi.workspaceSandbox.shellReviewProvider` and `shellReviewModel` are both set.
- **`google / gemini-3.5-flash` (Recommended)**, when your credentials can use it. It is the model measured for Shell Review ([Recommended model](security-shell-review.md#recommended-model)).
- **Choose a model**: any model your credentials can use.
- **Use the session's model**: removes the two settings. Review on the session's model has not been measured.

The confirmation says which model you picked, and for any choice other than the recommended one, that only the recommended pair has been measured. If no model is available at all, the setup tells you to sign in with `/auth` and ends without changing anything.

This step is asked at **Strict** only. [Restricted access](browser-access.md#restricted-access) needs the two settings too, whatever the level: at **Recommended**, set `pi.workspaceSandbox.shellReviewProvider` and `pi.workspaceSandbox.shellReviewModel` yourself before you start it.

## 6. Models for child sessions

The orchestrator skill hands each step to a child session at one of three levels (`basic`, `pro` or `ultra`), and each level needs a model. This question therefore appears only when the orchestrator skill is in place, the guard level is not **Same as pi** and you enabled the convenience features. It sets the nine `pi.childSession.model.*` settings ([Task difficulty model configuration](subagent.md#task-difficulty-model-configuration)):

- **Keep the current models**: shown when all three levels already have a provider and a model. A thinking level you never set counts as `inherit`, the default.
- **One model for all three levels**: you pick one model, and the thinking level is `low` for basic, `medium` for pro and `high` for ultra. When the model does not offer that level, the nearest one it offers is used (the lower one when two are equally near), and `inherit` when it lists none.
- **Choose each level**: you pick a model and a thinking level for basic, pro and ultra in turn.

If no model is available, the setup tells you to sign in with `/auth` and ends without changing anything.

## 7. Browser Access

This step sets up [Browser Access](browser-access.md#turn-it-on). Its settings differ in reach, so the questions are separate. The Power access switch, `pi.browserAccess.power.enabled`, belongs to the profile you run the setup in. The two origin lists are shared by every VS Code profile: `pi.browserAccess.power.origins` is the entry of Power access, the admin's entry, and `pi.browserAccess.restricted.origins` is the entry of Restricted access, the members' entry.

The step writes only these three settings, and shows what is in effect.

The first question shows what is set now and offers four choices:

- **Leave as is**: the step changes nothing and asks nothing more.
- **Turn on Power access (this profile)**: sets `pi.browserAccess.power.enabled` to `true`, then asks for the origins.
- **Turn off Power access (this profile)**: sets it to `false`. The origins are not asked about and stay as they are.
- **Change the origins only**: leaves the switch as it is and asks for the origins.

![The Browser Access question of the setup: Leave as is (with what is set now), Turn on Power access (this profile), Turn off Power access (this profile) and Change the origins only](../images/setup-browser-access.png)

The origins are asked in two lists, first Power access and then Restricted access. Each list is a pick list with check boxes:

- The origins listed now are checked. Leave one checked to keep it; uncheck it to remove it.
- Suggested origins are unchecked. Check one to add it. The suggestions are `https://<address>:<port>` for each IPv4 address of this PC's network interfaces (loopback excluded) and `https://localhost:<port>`. The port is 8443 for Power access and 8444 for Restricted access, because the two entries need different ports.
- **Type another origin** opens an input box that checks the form of the origin (scheme, host, a port only when it is not the default).

![The Power access origins list of the setup, with `localhost` typed in the filter box: the suggestion `https://localhost:8443` and the origin `https://localhost:9443` that is already listed (marked `listed now`) are both checked. Without the filter, the list also offers the addresses of this PC](../images/setup-browser-origins.png)

Origins are added and removed one by one; the others stay. A list can hold a VPN address such as `https://10.8.0.4:8443`, for devices on the VPN, and `https://localhost:8443`, for a browser that reaches this PC through an SSH port forward, at the same time. Confirming a list with no change keeps it as it is, and Esc in any question cancels the setup ([Cancelling](#cancelling)).

Before an origin list is written, the new lists are checked together with the port ranges (`pi.browserAccess.power.portRange` and `pi.browserAccess.restricted.portRange`). The two entries must not share a port, the two ranges must not overlap, and no origin's port may fall inside a range. On a conflict, neither origin list is written (the Power access switch still is, when you chose to turn it on or off), and the confirmation says why.

The confirmation also carries these notes, when they apply:

- Whoever can reach a Power access origin and has the Power access URL can use the agent on this PC. Keep the URL to yourself ([browser-access.md](browser-access.md#power-access-and-restricted-access)).
- Members sign in at the members' entry through the authentication file `restricted-auth.caddy` in the Caddy directory, which you write. Until it lets someone in, the members' entry refuses everyone. The setup writes only the origins of Restricted access. You start it afterwards in the window of the workspace with `/browser restricted on`, once the sign-in file is written and, with the default engine, the model that judges shell commands is set (`pi.workspaceSandbox.shellReviewProvider` and `pi.workspaceSandbox.shellReviewModel` in your user settings): [browser-access.md](browser-access.md#restricted-access).
- The two origin lists apply to every profile. A profile whose own `settings.json` holds a value for one of them keeps that value in that profile, and the setup cannot remove it from there. To share the new value with that profile, remove its own value by hand.
- An address of an interface that does not look like a VPN can be reached by anyone on that network.
- The Caddy directory is not an absolute path, so the Caddyfile is not written until it is fixed.

The setup does not fetch or run Caddy. After the reload, when either list has an origin, it opens a new chat with `/skill:pi-studio-caddy` in the input, not sent. You send it, and the skill asks for your approval before it fetches or starts Caddy ([Set up Caddy](browser-access.md#set-up-caddy)). Caddy must be restarted after the generated Caddyfile changes; the skill does that. If this window makes no Caddyfile yet, a message says that the Caddy skill is not offered, and to run `/skill:pi-studio-caddy` in a chat once it is.

## 8. Confirmation and writing the settings

Before the confirmation, a diff editor titled "Pi setup: user settings (now ↔ after)" opens. It shows only the keys that change, as your user settings hold them now and after the writes; a key you have not set is absent on its side. Then a dialog, "Apply these changes to your user settings?", lists one line per setting:

- `pi.<key>: <now> -> <after>`, with `(user setting removed; the default applies)` where the setting is removed.
- `Already set: N setting(s)` for settings that already match.
- The cautions that apply to your choices (see above).

![The confirmation of the setup: the diff editor "Pi setup: user settings (now ↔ after)" with the changed keys on the right, and the dialog "Apply these changes to your user settings?" with one line per setting, Apply and Cancel](../images/setup-confirm.png)

**Apply** writes the settings one at a time to your user settings. If a write fails, the setup stops, says how many were written, and a second run finishes the rest. When nothing would change, it only says "Your user settings already match this choice."

## 9. AGENTS.md rules

A multi-select list offers the **environment block** (`env`) and the five rule templates `shared-checkout`, `build-output`, `worktree`, `long-runs` and `line-endings` of the `pi-studio-env` skill; see [Environment facts](env-preamble.md). Select none to skip this step; anything you leave unselected is not touched. Next you choose where to write: **Global** (the `AGENTS.md` of the agent directory, which other VS Code profiles and other tools that read it see too) or **Project** (the `AGENTS.md` of the first workspace folder, offered only when a folder is open).

The items are written one at a time. For each, a diff editor shows the file now and after the write, and a dialog asks **Add**. The environment block is built from what Pi Studio observes on this machine now. For a Project target, the dialog warns that the block holds facts about this machine and goes into a file that is usually tracked.

- A block already there and identical is left alone ("already there").
- A block that differs from the template or from the facts observed now asks "Keep it?" with **Keep**, **Replace** and Cancel. **Keep** is the first button, and Esc or Cancel also keep it. **Replace** removes any change you made by hand.
- A file the setup cannot write safely, for example one with a `<pi-studio-env>` block that is never closed, is refused with the reason, and the next item goes on.
- Just before it writes, the setup plans again and writes only if the result is the one you saw; otherwise it stops and asks you to run the setup again.

Esc on the list skips this step, and the settings you already applied stay.

## 10. Reload

When anything was written (settings, `AGENTS.md` or the orchestrator skill), the setup reloads once, as **`Pi: Reload Extensions & Settings`** does, and says "Applied … and reloaded." If the reload fails, it says so and asks you to run that command yourself.

## 11. Web search introduction

Last, a dialog introduces the third-party `pi-web-search` package listed on pi.dev, with a button to open its page. It is an introduction, not a recommendation, and the setup installs nothing. The dialog lists the cautions: Pi Studio does not manage or check the package; an extension runs with the permissions of Pi Studio and the guards do not restrict its own code; search terms and the pages it reads go to outside services; instructions planted in a web page can reach the model, so set the guards to **Recommended** or stricter; and if you install it, pin a version and choose "Install without running scripts".

## Cancelling

- Esc or Cancel in the tool check ends the setup.
- Esc in steps 3 to 7, or **Cancel** in the confirmation, ends the setup before any setting is written. An orchestrator skill you already confirmed in step 2 stays; run **Pi: Reload Extensions & Settings** to load it.
- Declining step 2 only skips the orchestrator skill.
- Esc on the `AGENTS.md` list skips that step. A dialog you decline skips that one item.

## Running it again

Running the setup with the same choices changes nothing: the confirmation is skipped with "Your user settings already match this choice.", the orchestrator skill reports that it already matches the latest commit, and the `AGENTS.md` items report "already there".

## Related pages

- [security.md](security.md): what each guard does and what it does not cover.
- [settings.md](settings.md): every `pi.*` setting.
- [browser-access.md](browser-access.md): the browser chat and Caddy.
- [env-preamble.md](env-preamble.md): the environment block and the rule templates.
- [subagent.md](subagent.md): subagents and the levels of the child session models.
