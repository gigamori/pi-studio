# Packages

> 日本語版: [ja/packages.md](../ja/packages.md)

A pi package bundles extensions, skills, prompt templates or themes, and pi loads the ones listed in the `packages` array of `settings.json`. Pi Studio has four Command Palette commands that do what the pi CLI's `pi list`, `pi install`, `pi remove` and `pi update` do. They read and write the same `~/.pi/agent/settings.json` as the CLI, so a package installed here is installed for the CLI too, and the other way round.

## Commands

![`Pi: List Packages` shows the configured packages and where each one is installed](../images/packages-list.png)

Each row of **`Pi: List Packages`** is a source; its description is `user` or `project` (with `, filtered` when the entry limits what is loaded) and its second line is the folder the package is installed in, or `Not installed`.

| Command                   | What it does                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`Pi: List Packages`**   | Lists the configured packages with their scope and the folder they are installed in                                                              |
| **`Pi: Install Package`** | Asks for a source, asks where to install it (in a trusted workspace), asks for confirmation, installs the package and adds it to `settings.json` |
| **`Pi: Remove Package`**  | Asks which package, asks for confirmation, removes it and takes it out of `settings.json`                                                        |
| **`Pi: Update Packages`** | Asks for one package or all of them, asks for confirmation, then fetches newer versions                                                          |

To install a package:

1. Open the Command Palette and run **`Pi: Install Package`**.
2. Enter a source, for example `npm:@scope/pkg@1.2.3` ([Package sources](#package-sources)).
3. In a trusted workspace, pick **User** or **Project** ([Scope](#scope)).
4. Read the modal and choose **Install** ([The confirmation](#the-confirmation)).
5. When the result modal appears, choose **Reload**: the package is loaded by that reload.

Installing, removing and updating show progress in a notification. When an install or a removal finishes, or an update that changed at least one package, a modal stops with the result and offers **Reload**, which runs **`Pi: Reload Extensions & Settings`**; the package is loaded by that reload. **Cancel**, or dismissing the modal, reloads nothing, and you can run **`Pi: Reload Extensions & Settings`** yourself later. Nothing reloads by itself. Only one package operation runs at a time. A notification without **Reload** does not count as a running operation, so you can start the next package command while it is still open.

If the active session is responding or compacting when you press **Reload**, nothing reloads. A warning says `The package change is not applied yet. When the response finishes, run /reload or "Pi: Reload Extensions & Settings".` (`compaction` instead of `response` while the session compacts); run the reload once it has finished.

### What an update reports

**`Pi: Update Packages`** says what the update changed, as the pi CLI's `pi update` does:

| Result                                 | Shown as                                                                               | Buttons                |
| -------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------- |
| One or more packages changed           | A modal: `Updated N packages.` and the offer to reload, with the changes as its detail | **Reload**, **Cancel** |
| Nothing changed, and a warning came up | A notification: `No packages were updated, see the warnings.`                          | **Details**            |
| Nothing changed                        | A notification: `Packages are already up to date.`; no reload is offered               | none                   |

When you update one package, the message names it instead (`"name" is already up to date.`). The detail of the modal lists the changed packages (`npm:foo 1.2.0 -> 1.3.0`) and the warnings, for example an npm registry that still reports the old version, so you can read them before you decide to reload. When nothing changed and a warning came up, **Details** opens the warnings in a read-only document named `Package update details`; nothing changed, so no reload is offered. The document opens as a preview tab: the focus stays where it was, the next preview tab replaces it, and closing it asks nothing. Double-click the tab to keep it. A package that failed to install at start-up is not reported here.

## Package sources

**`Pi: Install Package`** takes one of four forms:

| Form                              | Example                                      | Notes                                                                                           |
| --------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `npm:<name>[@version]`            | `npm:@scope/pkg@1.2.3`                       | Use an exact version or a tag; a range such as `^1.0.0` is refused                              |
| `git:<host>/<owner>/<repo>[@ref]` | `git:github.com/user/repo@v1`                | Cloned into pi's package folder                                                                 |
| `https://<host>/<path>`           | `https://github.com/user/repo`               | Cloned like a git source; credentials in the URL are refused                                    |
| A local folder                    | `./my-package`, `~/pkgs/mine`, `C:/work/pkg` | Starts with `./`, `/`, `~/` or a drive letter; the path may contain spaces; not copied or built |

A network share path (`\\server\share`) is refused too. A source cannot contain control characters, `&`, `|`, `<`, `>`, `^`, `"`, `%` or a `..` segment, and cannot start with `-`. It cannot contain spaces either, except in the path of a local folder, which may contain plain spaces such as `C:/Program Files/my-package`; a no-break space or any other kind of space is still refused. The text is handed to npm, git or the file system, and on Windows npm runs through `cmd.exe`, so anything outside these forms is refused instead of passed along. A local folder is only checked for existence and listed in `settings.json`; its path is never passed to npm or git, which is why spaces in it are safe.

A local folder is not copied or built, and **`Pi: Remove Package`** takes it out of `settings.json` and leaves the folder where it is. **`Pi: Update Packages`** fetches nothing for a local folder and starts no npm or git process for it. `settings.json` holds the path relative to the folder of the settings file that lists it (the pi CLI saves it the same way), for example `../../work/my-package`; the commands list it as saved.

## Scope

After the source, a picker asks for the scope: **User** (all projects) or **Project** (this workspace only). A package is either a **user** package (in `~/.pi/agent/settings.json`, for every project) or a **project** package (in the workspace's `.pi/settings.json`, for this workspace). The commands offer the project scope only when the workspace is trusted ([security.md](security.md#project-trust-piprojecttrustrequireexplicittrust-default-on)): pi refuses to touch project package storage otherwise. In an untrusted workspace **`Pi: Install Package`** installs for the user without asking where, and **`Pi: Remove Package`** and **`Pi: Update Packages`** list only user packages. This matches the CLI, where `--local` needs a trusted project.

In a trusted workspace **`Pi: Install Package`** asks **User** or **Project** after the source. A project package is recorded in `.pi/settings.json`, which a workspace often keeps in version control, and pi installs and loads it for anyone who trusts the workspace. The confirmation says so.

## The confirmation

![The install confirmation modal for `npm:pi-web-search`: package, source and scope, with Install / Install without running scripts (--ignore-scripts) / Cancel](../images/packages-confirm.png)

Installing downloads a package and runs third-party code: an extension in a package runs with full access to your machine, and an npm or git install also runs the package's install scripts. Because of that, every install, removal and update asks first, in VS Code's standard modal. The modal names the package and shows its source and scope.

The install modal has two buttons:

- **Install** installs the package the way the pi CLI does.
- **Install without running scripts (--ignore-scripts)** installs it with npm's `--ignore-scripts` for this one install, so the package's and its dependencies' install scripts do not run. Nothing is written to your settings for this; the next install asks again. This is not a sandbox: the package's extensions still run in Pi Studio once they are loaded.

The update modal offers **Update** and **Update without running scripts (--ignore-scripts)**. A local folder is not downloaded or built, so its install modal has only **Install**. Dismissing a modal does nothing.

**Install without running scripts** is offered only while the `npmCommand` setting is plain npm (unset, `npm`, or `node` running npm's `npm-cli.js`). With pnpm, bun or any other launcher the flag's placement is not verified, so the choice is not offered and the modal says why.

## Packages that are declared but missing

If `settings.json` lists an npm or git package that is not installed (or an npm package whose installed version no longer matches the one listed), pi installs it by itself when Pi Studio loads it, at start-up and on reload, unless the environment variable `PI_OFFLINE` is set. That path is pi's own and has no dialog; the commands above do not change it. Only put packages you trust into `settings.json`, whether you edit the file or use these commands.

## Private registries and credentials

The commands use whatever npm configuration you have (`.npmrc`, environment). Pi Studio asks for no credentials and stores none. To run npm through a wrapper, set `npmCommand` in the [settings panel](settings.md). On Windows, `npmCommand` of `["node", "<path to npm's bin/npm-cli.js>"]` runs npm without going through `cmd.exe`.

## The changelog of an updated package

When a package that loads an extension is updated, Pi Studio tells you what is new in it, as the pi CLI does at its next launch. A package that has only skills, prompt templates or themes shows no changelog.

- **When it is checked.** Once, when the first session of a window starts with no messages. A window that opens a saved session with messages shows nothing and records nothing; the notice waits for the next start with an empty session.
- **What is compared.** The `version` in the package's `package.json` against the version last shown for that package (the `extensionChangelogVersions` entry of `~/.pi/agent/settings.json`). A package seen for the first time is only recorded, and nothing is shown. A git package shows a changelog only when its `version` goes up.
- **Which file.** `CHANGELOG.md` in the package folder, or the file `pi.changelogPath` in its `package.json` names (an empty string turns it off). The file must be a regular file inside the package folder; a path that leaves it, for example through a symbolic link, is ignored. Entries are the `## [x.y.z]` sections of the file.
- **What you see.** A VS Code notification, `Extension updates: <name> v<version>`, with a **Show** button. **Show** opens the new entries, newest first, in a card on the chat view you are using; Esc, **Close** or a click outside closes it. The notification is VS Code's only: a Power access page and the [web host](web-host.md) do not show it.
- **One line instead.** With **Collapse extension update notices** on in the [settings panel](settings.md) (`collapseChangelog`), the notification is one line for each package, `Updated <name> to v<version>.`, with no button.
- **Shared with the pi CLI.** The last shown versions live in the global `settings.json` the CLI reads too, so what one of them has shown, the other does not show again. Pi Studio does not show pi's own "What's New"; `/changelog` shows pi's CHANGELOG on request ([sessions.md](sessions.md)).

## See also

- [security.md](security.md) — what a package can do, and what the confirmation does and does not protect
- [settings.md](settings.md) — the `npmCommand` row
- [cli-differences.md](cli-differences.md) — pi-mono commands that Pi Studio replaces
