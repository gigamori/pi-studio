# Git Checkpoint

> 日本語版: [ja/checkpoint.md](../ja/checkpoint.md)

Git Checkpoint lets you snapshot and restore the working tree state at any point during a session — a safety net for agent-driven file edits. A [checkpoint](glossary.md#checkpoint) is a copy of your files that Pi Studio stores in the git repository of the folder you work in, and a restore puts the files back as the checkpoint had them. Pi Studio takes one by itself before the agent first changes a file in a turn, and you can take one yourself at any time.

## Turn it on

Git Checkpoint is **off by default**: it writes git objects and `refs/pi-checkpoints/*` into your repository, which the plain `pi` CLI never does, so it is opt-in.

1. Turn on `pi.gitCheckpoint.enabled` (the VS Code setting, or the **VS Code settings** section of the settings panel, `/settings`).
2. In a chat that is already open, run `/reload`. The part that takes automatic checkpoints is registered when a session's extensions load, so a session that started earlier takes none until then. A session started after the change needs no `/reload`.
3. Look for the **Checkpoint bar** at the bottom of the chat ([below](#the-checkpoint-bar)). If it is there, the setting is on.

The setting also turns on the **📄 Show diff** button under tool cards ([Show diff](#show-diff)), and turning it off turns off both restore and diff preview. Git Checkpoint works in the main session only, and not on a [Restricted access](browser-access.md#restricted-access) page.

Several sections below mention a [worktree](glossary.md#worktree): a second working folder of the same repository. If you work in an ordinary folder, the folder you opened is the one that counts, and you can skip the worktree parts.

If the workspace is not a git repository, Pi Studio offers to initialize one with `git init` and an empty initial commit.

## Creating checkpoints

- **Manual**: click the `◉ Checkpoint` button of the [Checkpoint bar](#the-checkpoint-bar), or run `/checkpoint [label]` in the chat input with an optional label. Either asks for a label first, in a small dialog (`Checkpoint label (optional, leave empty for unlabeled):`); an empty label is fine.

![The optional checkpoint label dialog shown before a manual checkpoint is taken](../images/checkpoint-label.png)

- **Automatic**: Pi Studio creates one checkpoint per turn, just before the first file-modifying tool executes (edit, write, or a destructive `bash` / `powershell` command). The number of auto checkpoints kept is limited by `pi.gitCheckpoint.autoLimit` (default 50; older ones are pruned, counted per worktree; see [Limits](#limits)). With [Shell Review](security.md#shell-review-piworkspacesandboxshellreview-default-off) on, a `bash` command can take it a moment earlier, during the review ([below](#shell-review-and-checkpoints))
- Neither kind is taken in a repository that tracks no files and holds other repositories ([below](#a-repository-that-tracks-no-files-and-holds-other-repositories)), nor where the access rules do not let Git Checkpoint write ([below](#access-rules)).

## The Checkpoint bar

![The Checkpoint bar in two states: `no checkpoints` in a new session (top), and `3 (manual 1 / auto 2)` after one manual and two automatic checkpoints (bottom), each with the `◉ Checkpoint` button at the left](../images/checkpoint-bar-states.png)

The Checkpoint bar is a row under the chat's status bar. It is shown only while `pi.gitCheckpoint.enabled` is on, and not on a [Restricted access](browser-access.md#restricted-access) page. It has two parts:

- The button **◉ Checkpoint** (tooltip `Create a git checkpoint of the current working tree`) takes a manual checkpoint, after asking for an optional label ([Creating checkpoints](#creating-checkpoints)).
- At the right end, a count of the checkpoints of **this session** (not of the whole workspace). It reads `no checkpoints` when the session has none, and otherwise `N (manual M / auto A)`: N checkpoints in all, M that you made and A that Pi Studio took by itself, for example `3 (manual 1 / auto 2)`. The count shrinks with an ellipsis when the panel is narrow; the button keeps its width.

The bar is the quick way to take a checkpoint and to see that the feature is working. To restore one, use the `◉` markers of the [session tree](sessions.md#session-tree-tree) ([Restoring](#restoring)).

## Restoring

![A `◉` marker selected in the session tree opens the Checkpoint actions menu: Restore, Delete, Show diff](../images/checkpoint-restore-picker.png)

To go back to a checkpoint, open the session tree (`/tree`; see [Session tree](sessions.md#session-tree-tree)) and click a `◉` marker. These markers show the session's own checkpoints and those of other sessions made in the same worktree; a marker with a small number (`◉²`) stands for several checkpoints at that point. A menu titled **Checkpoint actions** opens. For a checkpoint of this session it has these items (a checkpoint is named by its label, or by its time when it has none):

- `Restore: <label or time>` — return the working tree to the checkpoint (details below).
- `Delete: <label or time>` — delete the checkpoint. This removes only the stored snapshot, not your files. A manual checkpoint asks `Delete checkpoint "<label>"?` first (**Delete** or **Cancel**); an automatic one is deleted at once.
- `Show diff: <label or time>` — show what changed ([Show diff](#show-diff)).
- After a restore, `Undo restore: snapshot at <time>` and `Delete: pre-restore snapshot (<time>)` for the checkpoint that was taken just before it (below).

The menu lists only the checkpoints of the worktree the session works in; if every checkpoint you clicked belongs to another worktree that still exists, it shows `These checkpoints belong to another worktree (<path>).` instead (`These checkpoints cannot be used: this session's worktree is not available.` for a session whose [worktree binding](#sessions-bound-to-a-git-worktree) is stopped).

- Restore returns the working tree to the checkpoint state, including file deletions. It returns the whole working tree of the session's folder, not only this chat's changes: what other tabs, windows, editors and tools changed in the same working tree is undone too. Files git ignores stay as they are, and the branch and its commits do not change. When the session's folder is below the top of the repository, tracked files are restored across the repository, but untracked files are removed only under that folder. A folder with its own `.git` (another repository inside the working tree) is not restored and not listed.
- Before it changes anything, the restore asks. The question starts with `Restore <root> to checkpoint "<label>"?` and gives:
  - `Deleted: N · Changed: M · Created: K` and the paths, deleted first, then changed, then created (the first 20; the rest as `… and N more`). Deleted paths are removed by the restore, changed ones are overwritten, created ones are written back from the checkpoint.
  - `Other chats in this window working here: n`. Chats in other windows, in the web host and in the pi CLI are not counted.
  - `You can undo it with "Undo restore" in this chat's checkpoint menu.`

  ![The restore question: `Restore <folder> to checkpoint "Before edit"?`, the line `Deleted: 2 · Changed: 1 · Created: 1` with the paths, the number of other chats working here, and the Restore and Cancel buttons](../images/checkpoint-restore-confirm.png)

- Choose **Restore** to go on. **Cancel**, Escape or closing the question changes nothing: no checkpoint is made and nothing is deleted. The notice `Checkpoint restore cancelled.` appears.
- The question is the chat's confirmation dialog, not a VS Code modal dialog. It appears in every view that shows the session, browser pages included; a session that no view shows waits until it is answered ([chat.md](chat.md#a-question-from-a-tab-you-are-not-viewing)).
- A restore that would change no path runs without asking. When Pi Studio cannot list the paths, the question says `pi-studio could not list the paths this restore changes.` and asks anyway.
- After you choose Restore, a pre-restore auto checkpoint is taken. It holds what was written while the question was open, and it lets you undo the restore. If it cannot be taken, a second question warns that untracked files will be deleted with no backup: **Restore without backup** goes on, **Cancel** stops with `Checkpoint restore cancelled (no safety snapshot).`
- The notice `Checkpoint restored: N file(s) changed` and the chat's `Files changed: N (added A, modified M, deleted D)` count the paths the restore changed, from the working tree as it was just before the restore: added = written back, modified = overwritten, deleted = removed. When they cannot be counted, the notice reads `Checkpoint restored (the changed paths could not be counted)` and the chat `Files changed: unknown`.
- **Undo restore**: the marker of the pre-restore checkpoint offers `Undo restore: snapshot at <time>`. It asks the same question, starting with `Undo the restore of <root>?` and ending with `This cannot be undone from the checkpoint menu.`: an undo takes no safety checkpoint, so what is written while its question is open is removed without a backup (it is counted in the notice). `Delete: pre-restore snapshot (<time>)` deletes that checkpoint without asking, and Undo restore goes with it.
- Restore is independent of fork — restoring does not create a new session branch
- Tabs that share a folder: see [sessions.md](sessions.md#tabs-that-work-in-the-same-folder).

### Show diff

**Show diff** shows what a checkpoint changed. It compares the checkpoint with the next checkpoint of the same session in the same worktree or, when there is none yet, with the working tree as it is now. The diff is titled `Checkpoint diff: <label> → next checkpoint` or `Checkpoint diff: <label> → working tree`. It works while `pi.gitCheckpoint.enabled` is on, for the checkpoints of other sessions too, and there are three ways to ask for it:

- **📄 Show diff**, a button under the card of a tool that wrote or edited a file (`edit`, `write`, and the multi-edit and notebook-edit tools), in a turn that took a checkpoint. It shows the changes to that one file (tooltip `Show diff for <path>`), and `No changes for <path>` when there are none.
- `Show diff: <label or time>` in the **Checkpoint actions** menu. It shows every file the checkpoint changed.
- The `◉` marker in the tree of an opened row of the [Session Dashboard](sessions.md#session-dashboard).

In VS Code, the diff of one file opens as a diff editor and the diff of several files as one tab that lists the files ([Where a diff opens](#where-a-diff-opens)). On a [Power access](browser-access.md) page it shows as text in a card. When there is nothing to show, a notice says `No changes in this checkpoint`; when the checkpoint's stored copy is gone, `Checkpoint no longer available in this workspace.`

## Limits

Automatic and manual checkpoints are kept up to a limit each, so that the repository does not fill up. Older ones are pruned.

| Setting                        | Default       | Description                                                        |
| ------------------------------ | ------------- | ------------------------------------------------------------------ |
| `pi.gitCheckpoint.enabled`     | `false`       | Enable the Git Checkpoint feature                                  |
| `pi.gitCheckpoint.autoLimit`   | `50`          | Maximum auto-origin checkpoints per worktree (older ones pruned)   |
| `pi.gitCheckpoint.manualLimit` | `"unlimited"` | Maximum manual-origin checkpoints per worktree (older ones pruned) |

The limits count the checkpoints of one worktree: a checkpoint taken in one worktree never prunes those of another.

A limit is a number or the string `"unlimited"`:

- A number keeps that many of that origin (the newest). A new checkpoint over the limit prunes the oldest ones at once.
- `"unlimited"` turns pruning off for that origin.
- `0` keeps none of that origin: a checkpoint of that origin is pruned as soon as it is taken, so none can be restored.
- A value that is neither a number of 0 or more nor `"unlimited"` is ignored, and the default applies (50 for `autoLimit`, `"unlimited"` for `manualLimit`).

The two limits are VS Code settings that the settings panel shows as read-only rows: change them in VS Code's Settings or `settings.json`. A new value is used the next time a checkpoint is taken; no `/reload` is needed. See [settings.md](settings.md) for the full settings reference.

## Which shell commands trigger an automatic checkpoint

A shell command is treated as file-modifying by matching its text against a pattern list. The bash-shaped patterns (`rm`, `mv`, `sudo`, `chmod`, `chown`, the mutating `git` subcommands — `reset`, `checkout`, `clean`, `stash`, `restore`, `rebase`, `revert`, `cherry-pick`, `merge`, `pull`, `fetch`, `am` —, `npm`/`pnpm`/`yarn`/`bun` install-or-remove, `pip`/`uv`/`poetry` install-or-remove, and a truncating `>` redirect) are matched for **both** the `bash` and the `powershell` tool, since those spellings work verbatim on a PowerShell command line. A `powershell` command is additionally matched against PowerShell-shaped ones: `Remove-Item` / `Move-Item` / `Rename-Item` / `Clear-Item`, `Set-Content` / `Clear-Content` / `Add-Content`, `Out-File`, `New-Item -Force`, the short aliases (`ri`, `del`, `erase`, `rd`, `rmdir`, `mi`, `move`, `ren`, `rni`, `cpi`, `copy`, `sc`, `ac`), `Set-ExecutionPolicy`, `Invoke-Expression` / `iex`, and `-EncodedCommand` / `-ec`.

This list is deliberately broader than the [Permission Gate](security.md#permission-gate-pipermissiongateenabled-default-off)'s — it does not require a `-Recurse`, for instance. The two answer different questions: this one decides whether to take a snapshot, so its failure mode is a superfluous checkpoint, not a command that slipped through.

## Shell Review and checkpoints

For a `bash` command in a main session, [Shell Review](security.md#shell-review-piworkspacesandboxshellreview-default-off) and the automatic checkpoint work together. When both are on, the review engine (the LLM reviewer or the decider) is told, for a command a snapshot can undo, that a snapshot of the working tree is taken just before it. A `git reset --hard`, `git clean -fd` or `rm -rf src` on a tree with uncommitted changes then need not ask for confirmation. The conditions, the sentence the engine gets and the dialog when it fails are in [Git Checkpoint and the review](security-shell-review.md#git-checkpoint-and-the-review) for the LLM judge and in [Git Checkpoint and the review](security-shell-review.md#git-checkpoint-and-the-review).

- **The snapshot is the turn's automatic checkpoint.** When the engine let a command through after being told about a snapshot (the reviewer judged it `ok`, or the decider flagged nothing), Pi Studio takes it during the review, just before the command is allowed, with no dialog. It is the turn's one automatic checkpoint: the same marker, counted in `pi.gitCheckpoint.autoLimit` as before. The automatic checkpoint that follows finds it and takes no second one, and a second file-modifying command in the same turn takes none either. A command that is blocked or declined takes no snapshot, so it uses none of the limit.
- **A command that touches git's own state is left out (`git_internals`).** A command that names a `.git` path, or runs `git stash`, gets no sentence about a snapshot: a checkpoint is stored in the git directory and does not hold it or a stash or anything else that exists only in git's object database, so it cannot undo them. The review is then the same as without Git Checkpoint. The automatic checkpoint is unchanged: if you allow the command, the checkpoint is still taken before it and holds the files of the working tree. The test reads the command's text and leans toward "touches git": a glob that could name `.git`, or `.git` in an option value, also counts.
- **The setting is read at each review.** The review reads `pi.gitCheckpoint.enabled` for every command: turning it on in the middle of a session applies from the next command, and turning it off applies at once. The automatic checkpoint itself, the part that runs after an allowed command, is registered when the session's extensions load, so it needs the setting on at session start or after `/reload`.
- **The review never initializes git.** In a folder that is not a repository, or has no commit, the review does not show `Initialize git here?` and does not tell the engine about a snapshot. If you allow the command, the automatic checkpoint asks as before. The same holds after you declined that question.
- **Not covered:** a `powershell` command, and any command in a subagent or skill-fork child session. They are reviewed as before. A command that is not on the list of [shell commands that take an automatic checkpoint](#which-shell-commands-trigger-an-automatic-checkpoint) has no snapshot to be judged against.

The snapshot holds the working tree of the session's repository only; what it leaves out is listed in [How checkpoints are stored](#how-checkpoints-are-stored) and in the sentence the engine gets. When a review does not ask, it is because the reviewer read that sentence as covering the command, or because the decider's scores stayed below the threshold, which the sentence is there to help with. Neither is a rule: where the reviewer still judges a command `irreversible`, or a question of the decider still reaches the threshold, the dialog is the same as without Git Checkpoint.

## Cross-session checkpoints

Checkpoints from other sessions made in the same worktree are visible in the picker, with an **Open session "<name>" → <label>** action (named after the session the checkpoint came from; `(unnamed)` when it has no name) and a **Show diff** action, but no Restore or Delete. When the menu was opened from an editor tab, **Open session** moves that tab to the source session (see [Opening the chat in an editor tab](chat.md#opening-the-chat-in-an-editor-tab)). Orphan checkpoints (from deleted sessions) of that worktree are listed as **Force delete: <label>**, with `orphan` in the description, and can be force-deleted.

Checkpoints of a worktree that no longer exists are listed in a separate **Worktree gone** group of the picker, whichever marker you clicked. Their only action is `Delete (worktree gone): <label or time>`, and they are never removed automatically: the checkpoint may hold the only copy of changes that were never committed in that worktree. When every checkpoint you clicked belongs to another worktree that still exists and a worktree-gone group is listed, the picker shows only that group and no `belongs to another worktree` notice.

## How checkpoints are stored

Each checkpoint stores the full working tree as a single git commit under `refs/pi-checkpoints/<id>`, using git plumbing commands (`git add -A` → `git write-tree` → `git commit-tree`). A restore runs `git clean -fd` in the session's folder, then `git checkout --no-overlay <ref> -- :/`, which sets the files of the whole repository to the checkpoint, including deleting files that did not exist at checkpoint time, then `git reset`. Checkpoints do not touch your branches or normal commit history. The snapshot is a commit stored in the repository's git directory: it holds files, not the git directory itself, nor stashes, reflog, branches or the contents of nested git repositories, and not gitignored files.

## Paths git cannot store (Windows)

If the working tree contains a path that git cannot represent — most commonly a Windows reserved device name such as `nul`, `con`, or `aux` — that single path no longer aborts the whole checkpoint. The checkpoint is still created from every other file, and a warning lists the skipped path(s):

> Checkpoint: skipped 1 path(s) git cannot store (`nul`). Checkpoint created without them.

The warning appears once per session for a given set of skipped paths. The skipped paths are simply absent from the checkpoint, so restoring it neither creates nor removes them.

As a safety measure, if a _normal_ (representable) file could not be captured for some other reason, no checkpoint is created for that turn rather than silently recording an incomplete one.

Opening the diff view for a checkpoint while such a path is present shows a matching, unobtrusive notice so the diff is not silently incomplete:

> Diff: 1 path(s) git cannot store were omitted (`nul`).

When you restore a checkpoint while an unrepresentable path such as `nul` is in the working tree, restore completes normally, but because `git clean` cannot remove that path you will see a fail-visible warning like `Checkpoint restored: 1 file(s) changed, but git clean -fd failed — untracked files may remain.` This is expected — it simply reports that the unremovable path was left in place; the restore itself succeeded.

## Sessions bound to a git worktree

In a session [bound to a git worktree](sessions.md#binding-a-session-to-a-git-worktree), checkpoints are taken and restored in the bound worktree. This covers manual and automatic checkpoints (an automatic one is taken in the worktree of the session whose tool is about to run), the safety checkpoint before a restore, and a restore, including its `git clean -fd`, which covers the whole bound worktree. A session that is not bound keeps using the folder you opened.

A checkpoint holds the bound worktree only. Changes made outside it, in the folder you opened or in another repository, are not in a checkpoint, and a restore does not undo them.

When the bound worktree can no longer be used (deleted, moved, or replaced by another repository), the session takes no checkpoint and restores none: a manual checkpoint shows the warning `Checkpoint not taken: this session's worktree <root> is not available.` (an automatic one is skipped without a notice), and a restore stops with `Checkpoint not restored: this session's worktree <root> is not available.`

Show diff runs in the worktree the checkpoint was taken in: in the asking session's worktree when that is the same one, otherwise in the checkpoint's own worktree while it still exists. A session whose binding is stopped can still read the diff of a checkpoint whose worktree exists. The next checkpoint a diff is compared with is the next one of the same session in the same worktree.

## Where a diff opens

Where Show diff opens the diff depends on where the chat is:

- When the chat is in an editor tab ([opening the chat in an editor tab](chat.md#opening-the-chat-in-an-editor-tab)) and that tab is the active editor, the diff of one file opens in the editor group to the right of the chat. The chat stays visible and keeps the keyboard focus.
- When the chat is only in the sidebar, or an ordinary editor is active, the diff of one file opens in the active editor group, and the keyboard focus stays where it was.
- The diff of several files is one tab that lists the files. VS Code cannot place it, so when the chat's editor tab is the active editor, Pi Studio first makes the group to the right of the chat (or uses the one already there) and opens the diff in it. The chat stays visible, and the keyboard focus moves to that diff. Elsewhere the tab opens in the active group, and the focus moves to it.
- A diff opened from the [Session Dashboard](sessions.md#session-dashboard) opens in the active editor group and takes the keyboard focus.

## A repository that tracks no files and holds other repositories

If the repository's only commit holds no files and its working tree holds another git repository — a folder with its own `.git`, untracked or added to the index — Pi Studio takes no checkpoint there and restores none: a restore would reset the files around the inner repositories but not the repositories themselves. A checkpoint that holds such a repository is refused for the same reason, even when the repository is gone from the working tree.

- A manual checkpoint (the `◉ Checkpoint` button or `/checkpoint`) asks for its label first, then warns `Checkpoint not taken: <root> tracks no files and holds other repositories, so a checkpoint of it could not be restored. Bind this chat to the worktree you work in (/worktree) and take it there.` An automatic one is skipped with the same warning, once per session.
- A restore stops before it asks or changes anything, with `Checkpoint not restored: <root> tracks no files and holds other repositories, so a restore would not return the repositories inside it. Bind this chat to the worktree you work in (/worktree) and restore there.`
- A folder that Pi Studio initialized for checkpoints (`git init` and an empty commit, above) has this shape when it holds other repositories.
- To use checkpoints there, [bind the session](sessions.md#binding-a-session-to-a-git-worktree) to the worktree of the repository you work in.

## Access rules

With the Workspace Sandbox on, a workspace folder's [access rules](security.md#access-rules) can make it read-only or not accessible. Git Checkpoint then writes nothing where the session works (the bound worktree, else the folder you opened) unless the rules let it write there:

- No checkpoint is taken there: no automatic one (without a notice), no manual one, and no safety checkpoint before a restore. Pi Studio does not set up git there either (no `Initialize git here?`).
- A manual checkpoint asks for its label first, then warns, for example `Checkpoint not taken: the access rules do not let Git Checkpoint write in C:/work/proj, which is read-only: the rule ".": "read" in C:/work/proj/.pi/access-rules.yaml. To take checkpoints, bind this chat to a git worktree under the scratch directory C:/work/proj/tmp (/worktree <path>).` When the rules name no scratch directory, the last sentence is `The access rules name no scratch directory.`
- A restore stops before it asks or changes anything, with `Checkpoint not restored: the access rules do not let Git Checkpoint write in <folder>, which is read-only: <the rule>. Its diff can still be shown from the checkpoint menu.` It checks again after you answer its question, so rules approved while the question was open stop it too, without offering to restore without a backup.
- **Show diff** still works.
- [Shell Review](#shell-review-and-checkpoints) does not tell the engine about a snapshot there; the developer console says `checkpoint outlook: none (not_writable)`.
- To use checkpoints, make a git worktree under the scratch directory (`git worktree add <scratch>/<name>`) and [bind the session](sessions.md#binding-a-session-to-a-git-worktree) to it with `/worktree <path>`: the checkpoints are then taken in that worktree.

Only the level of that folder counts, not the rules on paths inside it. Where the folder is writable, a checkpoint holds the whole work tree, also the content of no-access paths inside it (it can be read back from git, for example with `git show <ref>:<path>`), and a restore writes back read-only paths as well. When the folder is part of a larger repository, a restore sets the tracked files across that repository ([Restoring](#restoring)), also in another workspace folder in it that the rules make read-only. Deleting a checkpoint is not stopped: it removes a ref and leaves the work tree alone.

## Troubleshooting

### A checkpoint is not taken, or a restore stops, with "tracks no files and holds other repositories"

The repository the session works in has a single commit with no files, and its working tree holds other git repositories (folders with their own `.git`). A restore there would reset the files around those repositories but not the repositories, so Pi Studio takes no checkpoint in it and restores none. A folder that Pi Studio initialized for checkpoints has this shape when it holds other repositories. Bind the session to the worktree of the repository you work in with `/worktree` ([sessions.md](sessions.md#binding-a-session-to-a-git-worktree)); checkpoints are then taken and restored there. Details: [checkpoint.md](#a-repository-that-tracks-no-files-and-holds-other-repositories).

### "Checkpoint not taken" or "Checkpoint not restored": the access rules do not let Git Checkpoint write

Expected when the Workspace Sandbox is on and the [access rules](security.md#access-rules) make the folder the session works in read-only or not accessible. Git Checkpoint then takes no checkpoint there (automatic ones are skipped without a notice) and restores none; **Show diff** still works. To use checkpoints, make a git worktree under the scratch directory (`git worktree add <scratch>/<name>`) and bind the session to it with `/worktree <path>`. See [checkpoint.md](#access-rules).

### "Undo restore" is not in the menu after a restore

The pre-restore checkpoint is an automatic one and counts toward `pi.gitCheckpoint.autoLimit`. It is gone when you deleted it (`Delete: pre-restore snapshot`, which does not ask), when later automatic checkpoints of the same worktree pushed it past the limit, or at once when the limit is `0`. An undo makes no pre-restore checkpoint of its own, so an undo cannot be undone from the menu. Details: [checkpoint.md](#restoring).
