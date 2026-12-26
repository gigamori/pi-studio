---
layout: home
title: Pi Studio
hero:
  name: Pi Studio
  text: Create your own AI cockpit
  tagline: A GUI for AI agents that you can customize freely.
  actions:
    - theme: brand
      text: Get started
      link: /en/getting-started
    - theme: alt
      text: User manual
      link: /en/
    - theme: alt
      text: 日本語
      link: /ja/about
---

Pi Studio is a VS Code extension that runs AI agents in a GUI. Agents read and edit your files, run commands, and work in parallel across sessions. Engineers can customize the system prompt, subagents, tools, and extensions. Non-engineers can do the same advanced work without a command line. Both share the same context.

## For engineers: Customize freely

- **Transparency**: see the system prompt generated behind the scenes, and edit it.
- **Fine-grained subagent control**: set the model, thinking level, and tools for each subagent, run subagents in parallel, and check on, steer, or stop them while they run.
- **Extensions**: add commands, tools, and providers with TypeScript extensions.
- **Custom tools**: register your own scripts and programs as tools for the agent.
- **Parallel processing**: run several sessions side by side, each with its own model and settings.
- **Consistency across models**: models from any provider run with the same system prompt, context, and tools, and you can switch to another provider's model in the middle of a session.
- **Safety you can undo**: checkpoints capture the whole working folder, including changes made by shell commands. Commands a checkpoint can undo run without a prompt; the rest are confirmed before they run.
- **Uniform guardrails**: per-path access rules (no access, read-only, writable) and safety guards apply the same way to every model and every subagent.
- **Worktree binding**: bind a session to a git worktree, and paths that point to the main checkout are redirected into it.

## For non-engineers: Advanced work, in a GUI

- **No command line**: do everything from a chat panel.
- **Work on your files**: the agent reads and edits the files in your folder and runs commands. It can read PDF, Word, Excel, and PowerPoint files too.
- **Edit past messages**: change an earlier message and resend it, then move between the branches.
- **Checkpoints**: roll back the agent's changes.
- **Safety guards**: limit where the agent can read and write, and confirm risky commands before they run.

## For teams: Shared context

- **Projects and tasks**: anyone can pick up a project where it was left.
- **Context and skills**: context files and skills one person writes apply to everyone's agent.
- **Join from a browser**: teammates who do not use VS Code can use the agent from their own browser.

<img src="./about/images/phone.en.png" alt="The same chat on a phone browser" class="phone-shot">

## In detail

### Change the harness itself, not just add to it

Pi Studio lets you change the agent's internals, not only add features around it. The system prompt it builds behind the scenes is visible, and you can edit it as it is. TypeScript extensions register commands, tools, and providers, and they can also replace a built-in tool under the same name, step into tool calls, and rewrite the system prompt section by section.

Pi Studio's own safety features are built on this same extension mechanism. You can use it to build your own guards and tools.

![The system prompt editor, with the first sentence of the generated system prompt rewritten by the user](./about/images/system-prompt-editor.en.png)

### The same system prompt for any provider's model

Pi Studio runs models from every provider in one harness. When you change the model, the system prompt, context, tools, and guards stay the same, so instructions and permissions do not split apart per model, as they do when you line up separate agents from different vendors. Instructions meant for one model only can be added as a model-specific system prompt.

You can switch to another provider's model in the middle of a session, and the conversation carries on with its text, tool calls, and results. Research with a fast model, then finish with a stronger one, all in one conversation.

### Undo instead of block, without constant prompts

Pi Studio's approach to safety is to make work undoable rather than to stop the agent. Just before the agent starts changing files, it saves the whole working folder as a git checkpoint. Not only edits made with file tools but also files deleted by shell commands come back. Before a restore, you see what will be deleted and what will change.

Shell Review, which checks each shell command before it runs, builds on these checkpoints. Commands a checkpoint can undo run without a prompt, and only commands that may not be undoable are confirmed first, so confirmations do not keep interrupting your work.

### Branch a conversation and move between branches

Edit an earlier message and resend it, and a new branch starts from there without deleting the original conversation. A message with other versions shows a marker such as ‹ 2/3 ›, and its buttons take you to another branch. The whole session can be shown as a tree, and from the tree you can pick an earlier message and start again from there.

Rather than copying the conversation into a separate session to branch it, every attempt stays in one session. Go back to an approach that did not work and compare, or take a new direction from the middle, without scattering your work across sessions.

![An edited message showing the version marker ‹ 2/3 ›, with the answer to that version below](./about/images/branch.en.png)

### Remote access with no third-party relay server

Open the same chat as in your editor from the browser of a phone or another computer, and work with it there. Your own PC serves the chat, so there is no relay server and no account for remote access. It works with any provider's model.

You can give team members an entry they use from their own browser, without the editor. Their agent can write only to its assigned work area, every shell command is checked before it runs, each session has one writer while others can watch, and each workspace keeps an audit log whose lines are chained by hashes.

### Control subagents closely, under the same rules

When you hand work to subagents, you can set the model and thinking level for each call and limit the tools each agent can use in its definition. Run several in parallel; while they run, check elapsed time, model calls, tokens, and running tools, add instructions, or stop them. The model each subagent actually used is recorded, so you can check afterwards that none ran on a model you did not intend.

Access rules and guards apply to subagents just as they do to the parent session, and a subagent cannot turn them off. Whichever model you delegate to, what it may touch stays the same.

<style>
.vp-doc img.phone-shot {
  max-width: 300px;
  margin: 16px auto;
  border: 1px solid var(--vp-c-divider);
  border-radius: 16px;
}
</style>
