# Usage-limit auto-resume

> 日本語版: [ja/usage-limit-resume.md](../ja/usage-limit-resume.md)

When a response ends because the provider's usage limit was reached, Pi Studio can leave the session idle until the limit resets and then send a short message that continues the task. Without it you have to notice the reset and type "continue" yourself. It covers three providers ([Which errors it covers](#which-errors-it-covers)), is off by default, and runs only in Pi Studio, not in the pi CLI. **A resume is a billable request that Pi Studio sends while nobody is watching**: read [Turn it on](#turn-it-on) before you enable it.

## Turn it on

Two VS Code settings ([settings.md](settings.md#extensions)) decide it. Both are `false` by default, because a resume sends a billable request while nobody is watching:

- `pi.usageLimitResume.fiveHour` — resume after 5-hour limits.
- `pi.usageLimitResume.weeklyOrLonger` — resume after weekly or longer limits. A wait can last days.

To turn one on, open the Settings editor (`Ctrl+,`), search for `pi.usageLimitResume` and tick it. **`Pi: Setup`** turns on `pi.usageLimitResume.fiveHour` together with the other convenience features of its step 4 ([setup.md](setup.md#4-convenience-features)); it never turns on `pi.usageLimitResume.weeklyOrLonger`. The two settings have no machine or application scope, so a folder's `.vscode/settings.json` can set them too: look at the settings of a folder you do not know before you use it.

Both are read at every check, so a change applies without a reload. Turning a toggle off while a wait for its window is pending cancels that wait at the next check, and a wait restored with the session while its toggle is off is cancelled at once. It applies to the main chat session only; child sessions (subagent, skill-fork, taskflow) never wait.

To check that it is on, run `/usage-resume`: with nothing waiting, it shows the two toggles. What you see when a limit is hit is in [How a wait goes](#how-a-wait-goes).

## How a wait goes

1. A response ends on a covered error, after pi's own automatic retries, and the toggle for its window is on. The session stays idle, and the [extension status line](chat-screen.md#the-rows-under-the-status-bar) shows, for example, `auto-resume 14:35 (claude 5h) · /usage-resume cancel`. The time is the planned resume time in this PC's local time, written `M/D HH:MM` when it is not today. The family is `zai`, `claude` or `codex`.
2. While it waits you can keep using the session. A check runs every 30 seconds, so a resume is sent up to 30 seconds after its time.
3. When the time comes the status reads `auto-resume sending (…)`, and Pi Studio sends a message such as `[usage-limit-resume 1a2b3c4d] The previous request failed because the provider usage limit was reached. The limit has reset. Continue the task from where it stopped.` The 8 hexadecimal digits change every time. It appears in the conversation as an ordinary user message, and the status reads `auto-resume running (…)` while the run goes.
4. If an extension forced the system prompt of the run that failed (for example the mode and role of [role-mode.md](role-mode.md)), the first such system prompt of the chain is applied again to every resumed run.

The resume passes through the same guards and the same extension input handling as a message you type. A resumed run that needs a confirmation can stop at the dialog until someone answers.

## `/usage-resume`

| Command                                 | What it does                                                                                                                                                                                                      |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/usage-resume`, `/usage-resume status` | Shows the state. When nothing is waiting it shows the two toggles instead.                                                                                                                                        |
| `/usage-resume cancel`                  | Stops the wait, also while the resume is being sent. With nothing waiting it answers `No auto-resume is waiting.`                                                                                                 |
| `/usage-resume now`                     | Sets the resume time to now; the resume is sent at the next check, within 30 seconds. It also sends an overdue wait. Once the resume is being sent or running it answers `The auto-resume is already being sent.` |

Any other argument shows the usage.

## What cancels a wait

A cancelled wait clears the status line and sends nothing.

- A message you send (a message that carries the resume's mark does not count).
- A shell command (`!`, `/bash`).
- Another run starting that is not the resume.
- `/usage-resume cancel`.
- Only while it is waiting, overdue included: selecting or cycling the model (switching tabs does not cancel), moving in the session tree, or with the `‹ n/m ›` control in the timeline ([chat.md](chat.md#switching-branches-in-the-timeline)), to a branch that does not contain the error, and turning the toggle off.
- During the resumed run: stopping the run, or cancelling its automatic retry. A shell command you run during the resumed run takes effect when that run ends.

If you cancel just as the message is going out, that one resume may still run. It keeps its system prompt, and no further wait is made after it.

## While the resume is being prepared

Between `auto-resume sending` and the start of the run, the session counts as processing:

- A regular message and an extension slash command, `/usage-resume cancel` included, are refused with `⚠ Not sent: this session is still processing the previous message …`.
- The panel shows the session as processing, and the operations that need an idle session (forking, switching or resuming a session, the tree) are refused as they are during a response. See [Operations blocked while the agent is responding](troubleshooting.md#operations-blocked-while-the-agent-is-responding).
- A shell command is not refused and cancels the wait. Once the run has started you can stop it as usual.

In the rare case where the preparation was postponed because the previous run was still finishing, the session does not count as processing: a message you send and `/usage-resume cancel` go through and cancel the wait. The `auto-resume sending` status then stays until you act or the send completes.

## When the limit is hit again

If a resumed run ends on a covered error again with no successful response in between, Pi Studio decides in this order:

1. The toggle for the new error's window is off: the wait is cancelled.
2. This is the 4th such hit in a row: it stops. A resume is sent at most 4 times per limit.
3. The error has the covered form but its reset time cannot be read: it stops.
4. The new reset time is within the 5 hour 10 minute / 32 day bound and more than 2 minutes ahead: it waits until 2 minutes after that time.
5. A Claude error read from the wording shows the same time of day and time zone as the previous one: it backs off instead of waiting for the next day. (Usage-limit information has no time of day, so this step does not apply to it.)
6. The reset time is beyond the bound: it stops.
7. Otherwise it backs off: 5, then 15, then 30 minutes.

So `/usage-resume now` used before the limit has reset counts as one hit and then waits again for the reset time the new error gives; on its own it does not stop the auto-resume.

When it stops, a warning reads `Auto-resume stopped: <reason>. Continue the task by sending a message.` The reason is that the usage limit was hit again after every automatic resume, that the usage-limit error after the resume could not be read, or that the resume message could not be sent. The status line then shows `auto-resume stopped (limit | unparseable | send-failed)` until your next action (a message, a shell command, the next run, or `/usage-resume`).

If a resumed run ends on any other error (for example zai `1302`), Pi Studio closes the wait quietly and sends nothing more; you see the error in the conversation. If a resumed run succeeds and a later run hits a limit, a new wait starts.

## When the time passed while it could not run

If the PC sleeps past the resume time with VS Code left open, the resume is sent at the first check after it wakes, however late that is. If the session was not running at the resume time (VS Code was closed, the window was reloaded, or a sidebar tab had not been loaded yet), nothing is sent automatically. The status reads `auto-resume overdue since <time> (…) · /usage-resume now | cancel` and a notification says the resume was not sent. Run `/usage-resume now` to send it at the next check, or send a message yourself, which cancels it.

## Tabs, reload and restore

- The wait is recorded in the session file as an entry named `usage-limit-resume`. A tab in the background keeps waiting and resumes when due.
- The entry's `source` says where the reset time came from: `structured` for the usage-limit information, `message` for the wording. Entries written before the field existed have none.
- When the session is loaded again (a window reload, a restart), a wait that is still before its time starts waiting again. A wait whose time has passed is not sent: the status and a notification show it as overdue, as above. A copy made by forking is ignored.
- Tabs VS Code restores as editor panels are loaded at startup, so their waits are restored then, resume on time, and the panel shows the status line of the wait. A sidebar tab that is not active is loaded when you switch to it, so its wait does not run until you do.
- `/reload` and changes that rebuild the session restore the wait in the new runtime.
- A wait whose toggle is off when it is restored is cancelled at once: no status, no notification, nothing sent.

## The dot of a waiting session

While a wait is pending and not overdue, the session shows a gray ● (tooltip "Waiting to resume automatically") on the sidebar's tab strip, on the session list of [Browser Access](browser-access.md#start-a-chat-from-the-browser) and on the Session Dashboard; [chat-screen.md](chat-screen.md#status-dots-of-sessions) lists where dots are shown and which one wins. From `auto-resume sending` on, the session counts as processing and the dot is green ("Running"). When a wait is cancelled or stops without a new run, the gray dot is gone, or it gives way to a red one if the session's last run ended on an error and the window has not been reloaded since.

A wait that is overdue has no gray dot, because nothing will resume it by itself. A sidebar tab that is not loaded yet has no dot either, since its wait is not running (see "Tabs, reload and restore" above).

## Which errors it covers

Only a usage-limit error of the forms below, from these providers, is covered. Any other error stops the session as before, except the case in the last bullet below.

| Provider                                                             | Covered error                                                  | Window                                            |
| -------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------- |
| `zai`                                                                | code `1308`                                                    | 5-hour                                            |
| `zai`                                                                | code `1310`                                                    | weekly or longer                                  |
| `pi-claude-agent-sdk` ([Claude Agent SDK](claude-agent-provider.md)) | `You've hit your session limit · resets …`                     | 5-hour                                            |
| `pi-claude-agent-sdk`                                                | `You've hit your weekly limit · resets …`                      | weekly or longer                                  |
| `openai-codex` (ChatGPT / Codex)                                     | `You have hit your ChatGPT usage limit … Try again in ~N min.` | N up to 300: 5-hour; N over 300: weekly or longer |

- For `pi-claude-agent-sdk`, Pi Studio first reads the usage-limit information the provider attaches to the failed message: a `claude_rate_limit` diagnostic with status `rejected`, a `rateLimitType` and a reset time `resetsAt` (the contract is the "Rate-limit diagnostics" section of the `@gigamori/pi-claude-agent-sdk` README). When it is present and usable, the error is covered whatever its wording says. `five_hour` is a 5-hour limit. `seven_day`, `seven_day_opus`, `seven_day_sonnet` and `seven_day_overage_included` are weekly or longer, so a per-model weekly limit such as the Opus limit is covered too. `overage` (extra usage) and types it does not know are not used. A rejection that carries an `errorCode` (for example `credits_required`) is a credit problem, not a usage window, so the information is not used for it and the wording decides.
- Otherwise, and when that information is absent, the wording rows above apply. `You've hit your 5-hour limit · resets …` counts as a 5-hour limit like `session limit`.
- The direct `anthropic` provider is not covered.
- Not covered, even from these providers: a Claude error without usable usage-limit information whose wording has another window name (for example `Opus limit`) or lacks the ` · resets` part, Codex's WebSocket-form error `Codex error: The usage limit has been reached` (it carries no reset time), and other zai codes such as `1302`.
- Reset time: for zai, the `reset at YYYY-MM-DD HH:MM:SS` in the message, read as UTC+08:00. For Claude, the `resetsAt` of the usage-limit information when it is used; otherwise the time of day and time zone in the message: the first moment after the error at which the clock in that zone shows that time, on the date the message gives if it has one. An error whose time zone cannot be resolved is not covered. For Codex, N minutes after the error.
- The resume is sent 2 minutes after the reset time. If the reset time has already passed when the error is noticed, it is sent 2 minutes after that moment.
- A reset time that is more than 5 minutes before the error, or too far away (over 5 hours 10 minutes for a 5-hour limit, over 32 days for a weekly one), is ignored: nothing waits.
- A Codex weekly limit whose reset is near (N of 300 or less) is classified as 5-hour, so it follows the 5-hour setting.
- Because the provider's information is read before the wording, a failure that is not a usage limit can start a wait if that information is attached to it, for example an HTTP 429 that is not a usage limit, or a `rejected` notice received just before an unrelated failure. Whether the provider's servers send such a case is not confirmed. It happens only while the toggle for that window is on; sending a message or `/usage-resume cancel` stops the wait, and nothing is lost. See [A wait started for an error that is not a usage limit](#a-wait-started-for-an-error-that-is-not-a-usage-limit).

## Where it runs

- Not in the pi CLI. See [cli-differences.md](cli-differences.md).
- Not in child sessions.
- In a chat shown through [Browser Access](browser-access.md) it is the same session. The page refuses `/bash`, so a shell command cannot cancel from the page.
- Not in [Restricted access](browser-access.md#restricted-access), whatever the settings say: a resume would send a message that no member sent. When a reply ends on a usage limit there, the page shows the error and the member sends the message again after the limit has reset. `/usage-resume` does not exist there either.
- The separate [web host](web-host.md) includes it through the same code. The wait lives only while the page is open (or during the grace period after it closes), is restored only for a session opened with `/resume`, and is lost from memory by `/new`; its record stays and is restored by `/resume`. The web host refuses `!`, `/bash`, `/tree` and `/export`.

## Limits

- Another extension that handles an input or a shell command first hides it from auto-resume, so it does not cancel the wait.
- Opening the same session in several windows or processes can resume it twice. They do not coordinate.
- The resumed run reuses the system prompt of the run that failed. A change made in the system-prompt editor while the wait is pending, and a rule that Rules Directory would add for the resume, do not apply to it.
- With the Claude Agent SDK provider, the failed answer is sent as an empty `ASSISTANT:` heading, and a resident Claude session falls back to resending the whole conversation, so its cache is not reused.
- The chat's `/export` (JSONL and HTML) contains the `usage-limit-resume` records as data, including the full system prompt that was forced for the first run of the chain. The conversation view does not show them. The export from the Session Dashboard does not contain them. See [sessions.md](sessions.md).
- How far each provider's form has been checked differs: only the glm (zai) form has been run end to end, and the Codex form and the Claude Agent SDK form rest mostly on tests ([known-issues.md](../../dev/known-issues.md#使用量制限の自動再開-確かめていない点最終確認-2026-11-07)). If your provider behaves differently from this page, the wait may not start, or may start on an error that is not a usage limit; `/usage-resume cancel` stops it.

## Troubleshooting

### A limit error did not start an auto-resume

Only the forms listed in [Which errors it covers](#which-errors-it-covers) are covered: zai codes `1308` and `1310`, the Claude Agent SDK provider's `session limit`, `5-hour limit` and `weekly limit` (or the `rejected` rate-limit information it attaches, which also covers a per-model weekly limit such as the Opus limit), and the ChatGPT (Codex) message with `Try again in ~N min`. Codex's WebSocket-form error `Codex error: The usage limit has been reached` carries no reset time and is not covered, and neither is a Claude error without that information whose wording names another window such as `Opus limit`. Also check that the toggle for the window is on (`pi.usageLimitResume.fiveHour` or `pi.usageLimitResume.weeklyOrLonger`). Send a message yourself once the limit has reset.

### A wait started for an error that is not a usage limit

For the Claude Agent SDK provider, Pi Studio reads the provider's `rejected` rate-limit information before the wording. If that information is attached to a failure that is not a usage limit, for example an HTTP 429 that is not a usage limit, or a `rejected` notice received just before an unrelated failure, the status line shows a wait for the reset time it carries. Whether the provider's servers send such a case is not confirmed. It happens only while the toggle for that window is on. Send a message or run `/usage-resume cancel` to stop the wait; nothing is lost. If you let it resume and the same error comes back, it stops after 3 repeated hits.

### The wait in a sidebar tab does not run until I switch to it

A wait belongs to the session of its tab. A sidebar tab that is not active is loaded only when you switch to it, so its wait does not resume until then. If the resume time has passed by then, the wait shows as overdue and is not sent on its own; run `/usage-resume now` or send a message. Tabs that VS Code restores as editor panels are loaded at startup.

### "Not sent: this session is still processing the previous message" when an auto-resume starts

While the status line reads `auto-resume sending (…)`, the session counts as processing, so a regular message and the slash commands of extensions are refused with this notice, `/usage-resume cancel` included. The window is short and ends when the resumed run starts; after that you can stop the run as usual. A shell command (`!`, `/bash`) is not refused and cancels the wait.
