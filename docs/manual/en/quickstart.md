# Quick Start

> 日本語版: [ja/quickstart.md](../ja/quickstart.md)

Pi Studio is a VS Code extension built on [pi](https://github.com/earendil-works/pi) (Pi Coding Agent), an open-source AI agent harness. Instead of the CLI, you hand work to the agent in a chat panel.

The agent reads and writes the files of your workspace, runs commands, and calls MCP servers and your own tools. You can write down procedures you repeat as skills. Pi Studio adds project and task management, modes, safety features, and use from the browser of a phone or another device. Sign-ins, models and settings are shared with pi, so they also work in the pi CLI.

On this page:

1. **Get ready** — install, sign in, run the setup
2. **Talk with the model** — questions, fixing a file, skills
3. **Projects and modes** — for daily work
4. **Use it from a phone or another device**
5. **Handy features** — branching and handing over conversations

The steps in detail are in [getting-started.md](getting-started.md), and words are explained in the [glossary](glossary.md).

## Get ready (once)

You need:

- VS Code 1.105 or later (VSCodium and similar editors work too)
- An AI subscription (Anthropic, GitHub Copilot, ChatGPT, Google AI Ultra and others), an API key, or a local model ([providers.md](providers.md))
- A workspace (the folder you work in), opened in VS Code (**File** > **Open Folder…**)

### 1. Install

In the Extensions view (`Ctrl+Shift+X`), search for `Pi Studio` and click **Install**. A **Pi** icon appears in the bar at the left edge.

### 2. Open the chat

Click the **Pi** icon (`Ctrl+Alt+3` opens it too). The box that reads `Type a message...` is the input box.

![A new, empty chat with the input box at the bottom](../images/getting-started-first-open.png)

### 3. Sign in

1. Type `/auth` in the input box and press `Enter`.
2. In the row of your service, press **Login** (sign in with your browser) or **Set Key** (paste an API key).
3. You are signed in when the row changes from **Not set** to **OAuth** or **API Key**.

![The `/auth` list: one row per service, with its state and its buttons](../images/auth-panel.png)

### 4. Pick a model

Type `/model` and press `Enter`. Choose a model from the list and press `Enter`.

![The model list, grouped by service](../images/chat-model-picker.png)

If the list is empty, you are not signed in yet. Go back to [step 3](#3-sign-in).

### 5. Run the setup

**`Pi: Setup`** does the first settings in one pass, by asking you questions: security, the convenience features, and a check of the tools you need. Your settings do not change until you press **Apply**.

Run `Pi: Setup` from the Command Palette (`Ctrl+Shift+P`) and answer like this:

| Question                                                 | What it is                                                          | Answer                                                                                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| A list of missing tools (only when something is missing) | A check of the tools you need                                       | Install `uv` and, on Windows, Git Bash; restart VS Code and run the setup again. If only `node` is listed, **Continue without** |
| `Install or update the orchestrator skill?`              | Installing a skill that runs long work step by step                 | **Cancel** (not needed now)                                                                                                     |
| `Pi setup (1/2): guards`                                 | Security (what the AI can touch, a check before dangerous commands) | **Recommended**                                                                                                                 |
| `Pi setup (2/2): convenience features`                   | Convenience features (projects, modes, undoing changes and more)    | **Enable convenience features**                                                                                                 |
| Browser Access                                           | Use from a phone or another device                                  | **Leave as is** (set it up later)                                                                                               |
| `Apply these changes to your user settings?`             | A check of the settings that change                                 | Check the list, then **Apply**                                                                                                  |
| A list of rules for `AGENTS.md`                          | Additions to a rules file for the AI                                | `Esc`                                                                                                                           |
| An introduction of a web search package                  | An introduction of an extension (nothing is installed)              | Close it                                                                                                                        |

![The guards question: Same as pi, Recommended and Strict](../images/setup-guard-level.png)

![The confirmation: the list of settings that change, with Apply and Cancel](../images/setup-confirm.png)

After the reload, a row for projects and modes appears above the input box, and a **◉ Checkpoint** bar under the chat. You can run `Pi: Setup` again at any time.

**Note:** **Enable convenience features** also turns on auto-resume. When a 5-hour usage limit resets, Pi Studio sends a message by itself, and your AI service can bill it. [setup.md](setup.md#4-convenience-features) tells how to turn it off.

## Talk with the model

### Ask a question

Write in the input box and press `Enter` (`Shift+Enter` for a new line, `Esc` to stop).

```text
Explain what this folder is for, in simple words.
```

![The question you sent, a card for the file the AI read, and the answer under it](../images/getting-started-first-message.png)

A card appears for each file the AI reads, and then the answer.

### Have a file fixed

Type `@` and a part of the file name, and pick the file from the list (the 📎 button does the same). Then write what you want and send it.

![Typing `@app` brings up the candidate `src/app.ts`](../images/chat-at-completion.png)

```text
@notes.txt Fix the typos and make it easier to read. Tell me what you changed.
```

- The AI changes the file directly. Start with a file you would not mind seeing changed. You can undo the change ([Safety](#safety)).
- If you are asked `Initialize git here?` the first time, choose **Set up git checkpoint**. It prepares the place where the state before a change is saved.
- Click a file name in the answer to open that file.
- To keep the original, ask the AI to "save the result as `notes-revised.txt`".

### Continue or start a conversation

- Start a new conversation: **+** at the right end of the tabs
- Go back to an earlier one: `/resume`

### Use a skill

A skill is a file that holds the steps of a task you do often. With it, the AI does the task the same way every time.

1. Make a folder with the name of the skill, and put a `SKILL.md` in it. There are two places:
   - `~/.pi/agent/skills/<name>/SKILL.md` — usable in every workspace
   - `<workspace>/.pi/skills/<name>/SKILL.md` — usable in that workspace only. It is read only after you trust the workspace with `/trust`
2. At the top of `SKILL.md`, write the name (`name`) and what it does and when to use it (`description`). Write the steps under them.

   ```markdown
   ---
   name: minutes
   description: Turn meeting notes into minutes. Use when asked to make minutes.
   ---

   1. Read the notes and sort them into decisions, action items and the next meeting.
   2. Give each action item an owner and a due date.
   3. Write the minutes under the headings Decisions, Action items and Next meeting.
   ```

3. Run `/reload`.

To use it, type `/` and its name, as in `/minutes` (you can also pick it from the `/` menu). What you write after the name goes along with it (for example `/minutes @notes.txt`). When your request matches the `description`, the AI may use the skill by itself.

More in [skills.md](skills.md).

## Projects and modes

After the setup, a row sits above the input box. From the left: project, **?**, **+**, mode and role.

![The row above the input box, with a project (demo-app) and a mode (plan) chosen](../images/chat-context-row.png)

### Projects and tasks

This feature (taskflow) manages several tasks as a project. The AI answers knowing where the project stands.

1. Press **+** and name the project (letters, digits, `_` and `-`; for example `my-project`). `pj:my-project` appears at the start of the input box.
2. Write what you want after it, and send it.

   ```text
   pj:my-project I want to put the documents in this folder in order. Make tasks for what has to be done.
   ```

3. The first time, you are asked whether the project's files may be created. When you approve, the records are created in `_projects/` at the top of the workspace.

After that:

| To                           | Do this                                                  |
| ---------------------------- | -------------------------------------------------------- |
| Continue on another day      | In a new conversation, choose the project and then write |
| Check the state of the tasks | `/progress check`                                        |
| Start a task                 | `/progress start <task>`                                 |
| Mark a task as done          | `/progress approve <task>` (only you can do this)        |
| See everything on a board    | `/kanban`                                                |

![The kanban board: task cards in the columns TODO, In Progress and Done](../images/kanban-board.png)

More in [taskflow.md](taskflow.md) and [kanban.md](kanban.md).

### Modes

A mode says what you want the AI to do and what you want back. The AI can mistake a question for a request: asked "Can it …?", it may just go and change the file. With a mode, a question gets an answer, and a request for a plan gets a plan.

The same message sent without a mode and with `mode:ask`. Without a mode the AI changed the file; with `mode:ask` it only answered.

![Without a mode: asked "Can greet() end with a period instead of an exclamation mark?", the AI reads the file, edits it and answers "Updated greet() in src/greet.ts to end with a period."](../images/role-mode-no-mode.png)

![The same message with `mode:ask`: the AI only reads the file, says after `[Mode: ask]` how to make the change, and suggests execute mode to apply it](../images/role-mode-ask.png)

Choose a mode in the row and send. It applies to that one message, and returns to `(none)` after you send.

| Mode         | What you get back                                                           |
| ------------ | --------------------------------------------------------------------------- |
| `ask`        | A short answer to your question (no guessing)                               |
| `discuss`    | An opinion and a conclusion (it questions assumptions and compares options) |
| `explain`    | An explanation with examples                                                |
| `brainstorm` | A list of ideas                                                             |
| `plan`       | A plan (the files to be worked on are not changed)                          |
| `execute`    | The work, done as the agreed plan says, and a report                        |
| `review-doc` | Findings and a verdict on a document (nothing is fixed)                     |

A good way to work: use `plan` to see what would change and how, and when you agree, use `execute` to have it done.

All 15 modes, and roles, are in [role-mode.md](role-mode.md).

## Use it from a phone or another device

With Power access, the browser of a phone or another device opens the same chats as VS Code on your PC. It is for you only.

You need:

- A network path from the device to the PC (a VPN, for example)
- VS Code left open on the PC

1. **Run `Pi: Setup` again** — give the same answers as before, except **Turn on Power access (this profile)** at Browser Access.

   ![The Browser Access question, with its four choices](../images/setup-browser-access.png)
   - In `Pi setup: Power access origins`, tick the address the device will open (`https://<PC address>:8443`). With a VPN, pick the VPN address. Anyone on the same network can reach an address that is not on a VPN.
   - Confirm the next list (Restricted access) with nothing ticked.

2. **Set up Caddy** — after the reload, a new conversation has `/skill:pi-studio-caddy` in its input box. Press `Enter` to send it. The AI sets up Caddy, and asks before it downloads or starts anything.
3. **Put the certificate on the device** — run **`Pi: Browser Access: Reveal Caddy Root Certificate`** from the Command Palette, put the `root.crt` it shows on the device, and trust it there (on iOS, install it as a profile and turn on full trust for it in the certificate trust settings). Without it, the browser shows a certificate warning. Give `root.key` and `intermediate.key` from the same folder to no one.
4. **Sign in on the device** — in VS Code, press the link icon under the input box (**Copy Power Access URL**), and open the copied URL once in the browser of the device. Pick a window, and then **New chat** or an open conversation.

   ![The buttons under the input box. The two at the right end are Browser Access (a globe) and Copy Power Access URL (a link)](../images/browser-access-toolbar-button.png)

   ![The list of conversations in the browser, with New chat at the top](../images/browser-access-session-list.png)

**Do not give the Power access URL to anyone.** Whoever has it can use the AI on your PC. If it leaks, or you lose the device, run **`Pi: Browser Access: Reset Power Access`**.

More in [browser-access.md](browser-access.md) and [security-browser-access.md](security-browser-access.md).

## Safety

- **What the AI can touch** — with **Recommended**, the AI's file tools reach only the workspace and the places you allow. A dangerous command such as `rm -rf` asks you **Yes** or **No** before it runs. This is not a wall around the whole PC ([security.md](security.md)).
- **Undo** — type `/tree`, click a `◉` and choose `Restore`. The files of the workspace go back to that point ([checkpoint.md](checkpoint.md#restoring)).
- **Where your data goes** — your messages, your attachments and the contents of the files the AI reads go to the service of the model you picked. Nothing goes to the publisher of Pi Studio ([Data and network use](../../../README.md#data-and-network-use)).

## Handy features

Features for branching a conversation and handing it over.

![The pointer on a message of yours: the buttons ✏ (Edit & resend), ⎇ (Fork from here) and 📋 (Copy turn) appear at its right](../images/chat-message-actions.png)

- **Send again (branch)** — press ✏ on a message of yours, edit it and send it. The earlier exchange stays too, and `‹ 1/2 ›` beside the message switches between them.
- **Split the conversation (fork)** — press ⎇ on a message (or type `/fork`). A new conversation starts with what came before that message. The original conversation stays as it was.
- **Ask on the side (btw)** — `/btw <question>` answers with the current conversation in view, but the question and the answer are not added to it. It only reads; it does not change files.
- **Hand over to a new conversation (handoff)** — when a conversation gets long, type `/handoff <what to do next>`. The AI writes a handover text and puts it in the input box of a new conversation; check it and send it. `/resume` opens the old conversation.
- **Shorten the conversation (compact)** — `/compact` replaces the older part with a summary. You carry on in the same conversation.

More in [sessions.md](sessions.md) and [chat.md](chat.md#switching-branches-in-the-timeline).

## If something goes wrong

| Problem                                                    | Fix                                                                                                                                                             |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Pi icon does not appear                                | Run `Developer: Reload Window` from the Command Palette                                                                                                         |
| Pi Studio does nothing in a workspace you have just opened | Trust the workspace in VS Code, then `Developer: Reload Window` ([details](troubleshooting.md#pi-studio-does-nothing-in-a-folder-that-vs-code-has-not-trusted)) |
| The model list is empty                                    | You are not signed in. Go back to [step 3](#3-sign-in)                                                                                                          |
| `No API key found for …` appears                           | Sign in to that model's service with `/auth`                                                                                                                    |
| `No bash shell found` appears (Windows)                    | Install Git for Windows ([details](troubleshooting.md#on-windows-a-shell-command-fails-with-no-bash-shell-found))                                               |
| The row for projects and modes does not appear             | Choose **Enable convenience features** in `Pi: Setup`                                                                                                           |
| A project is chosen, but the AI does not know its state    | Install `uv` and restart VS Code. The log is under **Pi Taskflow** in **View → Output** ([details](taskflow.md#the-pi-taskflow-output-channel))                 |
| A skill you made does not appear                           | Run `/reload`. For a skill in the workspace's `.pi/skills/`, trust the workspace with `/trust`                                                                  |
| The browser of the device shows a certificate warning      | Put `root.crt` on the device and trust it (step 3 of [Use it from a phone or another device](#use-it-from-a-phone-or-another-device))                           |

For other problems, see [troubleshooting.md](troubleshooting.md).

## Where to go next

- [getting-started.md](getting-started.md) — the first steps in detail
- [setup.md](setup.md) — the questions of `Pi: Setup`, and what each answer changes
- [chat.md](chat.md) — how to use the chat. To have the AI read a PDF, Word, Excel or PowerPoint file, drop it on the input box from Windows Explorer or Finder ([File attachments](chat.md#file-attachments))
- [skills.md](skills.md) — how to write skills, and where to put them
- [sessions.md](sessions.md) — managing conversations
- [security.md](security.md) — the safety features
- [glossary.md](glossary.md) — the words this manual uses
