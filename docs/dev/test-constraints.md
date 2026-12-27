# Test Constraints

Facts about the world outside this repository that the test suite depends on.

Test files here carry no prose comments. When a test's shape is driven by
something that cannot be read out of the source — a platform default, a
third-party tool's output format, a measured external limit, an observed vendor
behaviour — that fact is recorded here instead.

What belongs here, and what does not:

- Belongs: if this test were deleted and rewritten from scratch, the author
  would **not** rediscover this fact by reading the code.
- Does not belong: anything internal to a test (fixture design, case numbering,
  why a mock is shaped a certain way). That dies with the test.

Every entry states how it is known. "Pinned by X" means the test named there
fails if the fact stops holding, so the claim is re-checkable by running it. A
dated entry was measured once by hand and is only as fresh as that date.

This document is allowed to go stale. Nothing verifies it against the test
suite, on purpose. If you find an entry that no longer applies, delete it.

## Platform: Windows

### A reserved device name can only be created through the `\\?\` prefix

Opening `nul` (or any reserved DOS device name) by a plain path opens the
device, not a file. Creating a real file with that name requires the
extended-length `\\?\` prefix. Git cannot represent such a name in a tree, so a
working tree containing one produces a partial capture rather than a failure.

Pinned by `src/checkpoint-capture-guard.test.ts`.

### `os.tmpdir()` resolves under `os.homedir()`

A test that scans "the home directory" and writes fixtures to a temp dir is
scanning its own fixtures. Config-root assertions have to compare against the
exact resolved roots, never against a prefix.

Pinned by `src/kanban/kanban-data-provider.test.ts`.

### NTFS forbids a literal `"` in a filename

This is what makes the trailing-backslash quoting divergence in a reviewed bash
command non-exploitable: the filename bash would actually reach must contain a
quote character, which cannot exist on disk. The invariant is still enforced
outright rather than relied on.

Pinned by `src/extensions/shell-review.test.ts`.

### `path.resolve` keeps the trailing separator on a drive or filesystem root

`path.resolve("C:\\")` is `C:\`, with the separator. Appending another one
yields `C:\\` and rejects the entire subtree. POSIX has no equivalent — there
`C:\` is a relative name — so any test for this behaviour is win32-only.

Pinned by `src/extensions/workspace-sandbox.test.ts`.

### `path.win32.relative` compares without regard to case and keeps the second path's spelling

`path.win32.relative("C:/work/proj", "c:/WORK/proj/Pi-Extensions/packages/a.ts")`
is `Pi-Extensions\packages\a.ts`: the drive letter and the shared directories
match across case, and the rest keeps the case it was written in. A path on
another drive comes back absolute (`D:\x\a.ts`). A path a model writes with
the drive letter in the other case is therefore found inside the working
directory, and a case-sensitive glob matched against the rest does not treat
`Pi-Extensions` as `pi-extensions`. NTFS ignores the case, so both spellings
open the same file. Measured on Node v24.22.1, 2026-10-23.

The drive-letter part is pinned by the win32-only case "accepts a drive letter
written in the other case" in `src/extensions/rules-directory.test.ts`; other
platforms skip it.

### Git for Windows puts its preferred `bash.exe` shim above the MSYS runtime

The launcher lives at `<install>\bin\bash.exe` while `msys-2.0.dll` sits one
level up, in `<install>\usr\bin`. Runtime detection has to walk to the sibling
directory rather than look beside the executable.

Pinned by `src/extensions/shell-guard.test.ts`.

### A child spawned with an explicit environment still receives eleven variables

Observed: on Windows a child started with `child_process.spawn` has
`HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `PATH`, `SYSTEMDRIVE`, `SYSTEMROOT`,
`TEMP`, `USERDOMAIN`, `USERNAME`, `USERPROFILE` and `WINDIR` even when the
`env` given to it is `{}`; the values come from the parent. The mechanism was
not traced (libuv's Windows spawn is the likely source). A test that lists the
variables a spawned MCP server sees must therefore allow `LOGONSERVER`,
`USERDOMAIN` and `WINDIR`, which are not in the inherited list. Measured on
Node v24.18.0, 2026-10-11, by spawning `node -e` with `env` set to `{}`,
`{ PATH }` and `{ FOO }`.

Pinned in one direction by `src/extensions/mcp-transport.test.ts`: it fails if Windows adds
a variable beyond these, and does not fail if one of the three stops being added.

### Two writes in a row can leave the same `mtimeMs`

Measured on 2026-11-18 on the Windows 11 development machine, with 20 pairs of
writes per gap: a file written twice had the same `mtimeMs` after both writes in
18 pairs with no gap, 9 with a 0.5 ms gap, 0 with 1 ms, 4 with 2 ms, 2 with 5 ms,
2 with 10 ms, and 0 with 16 ms and with 20 ms. A check that compares only
`mtimeMs` misses a write that lands in the same timestamp tick as the one before
it: a simulation of a seed write, a synchronous baseline, an immediate write and
a 200 ms poll that compares `mtimeMs` missed the write in 10 of 10 runs.

Exercised by `src/auth-credential-watch-busy-pool.test.ts` (it waits 100 ms after
the seed write, so the same-`mtimeMs` case is not what it exercises) and
`src/auth-credential-watch.test.ts` (its logout case seeds the file and the fake
logout writes at once, so the controller has to tell the write apart by content).

## Third-party tools: git

### `git status` collapses an untracked directory into a single entry

Without `--untracked-files=all`, a newly added directory appears as one
`?? newdir/` line. That entry does not exist in a tree object (the tree holds
the files individually), so code that compares status output against a tree
must ask for the per-file listing or it will misreport the directory as an
unrepresentable path.

Pinned by `src/extensions/git-state.test.ts` and
`src/checkpoint-capture-guard.test.ts`.

### `git rev-parse --show-toplevel` reports forward slashes on win32

Comparisons against a raw `fs.mkdtempSync` path (backslashes) must normalize
slash direction first.

Pinned by `src/extensions/git-state.test.ts`.

### `git worktree move` rewrites `worktrees/<name>/gitdir` and leaves the `worktrees` directory's mtime alone

`git worktree add` and `git worktree remove` change the mtime of
`<common dir>/worktrees`; `git worktree move` does not, and rewrites
`<common dir>/worktrees/<name>/gitdir` instead. A cache of a repository's
worktree roots that is invalidated by the directory's mtime alone misses a
move. Measured on a fixture with Git for Windows on 2026-11-12.

Pinned by `src/extensions/worktree-binding-shell.integration.test.ts` and
`src/extensions/worktree-binding.test.ts`.

### `git status` rewrites the index after a stat-only change, unless optional locks are off

When a tracked file's timestamps change and its content does not, `git status`
refreshes that file's stat data and writes the index back.
`git --no-optional-locks status` gives the same report and leaves the index file
byte for byte as it was. Measured with Git for Windows 2.50.1 on 2026-12-04
(two runs of each form, with a new mtime before every run).

Pinned by `src/extensions/git-state.test.ts` (both halves: the probe leaves the
index alone, and a plain `git status` after the same kind of change rewrites it).

### A copy of a repository directory is stat-dirty in the index, and keeps absolute paths that point at the original

`fs.cpSync` with `preserveTimestamps: true` keeps each file's mtime only to
within a microsecond. The copy is also a new file, and Git for Windows stores
the file's creation time in the index entry's ctime field. In
the copy `git diff-files --name-only` lists every tracked file, and the first
command that refreshes the index (`git status`) rewrites `.git/index` while its
output stays empty. A reader that does not refresh the index (`diff-files`,
`diff-index` without `--cached`) therefore sees a copy's tracked
files as modified. The copy keeps refs, `packed-refs` and repository config byte
for byte. It also keeps every absolute path in `.git`: `worktrees/<name>/gitdir`,
a linked worktree's `.git` file and the URL of a local remote still name the
original, so a repository that has a linked worktree cannot be a template, and a
copy must have its remote URL set again. Measured with Git for Windows 2.50.1
and Node 24 on 2026-12-27 (two runs of each form).

Not pinned by a test. `src/git-template-test-support.ts` refuses a template that
holds a linked worktree.

### `git format-patch`, `git clone` and `git init` write into the current directory when no output is named

`git format-patch -1` without `-o` writes `0001-<subject>.patch` into the
current directory, `git clone <source>` without a directory creates `<name>/`
there, and `git init` in a directory of a checkout creates a nested repository
in it. A check that a subcommand leaves the work tree alone therefore has to
name an output outside the checkout. Measured with Git for Windows 2.50.1 on
2026-12-04.

Not pinned: the calls in
`src/extensions/git-checkout-preserving-subcommands.test.ts` name an output
outside the checkout, so they do not exercise the default.

## Third-party tools: tar

### GNU tar reads a drive-letter path as a remote host, so the extraction test names files relative to its working directory

`tar -xzf C:/dir/a.tgz` in Git Bash fails with `Cannot connect to C: resolve failed`;
the same archive extracts when it is named relative to the working directory
(`tar -xzf a.tgz -C out`). The test in `src/claude-agent-sdk/tar.test.ts` that
compares `readTar` with the system `tar` therefore runs `tar` with a relative
archive name and `-C` directory, and is skipped when `tar --version` does not
succeed. On the development machine `tar` found by Node is GNU tar 1.35 (Git
for Windows); `C:/Windows/system32/tar` is a second `tar` on `PATH`. Measured on
2026-12-23.

Not pinned: the skip hides the comparison on a machine without `tar`; the
other tests in that file do not depend on it.

## Third-party tools: ripgrep and fd

### pi's grep and find take ripgrep and fd from `<agent dir>/bin` first, then from `PATH`

pi looks for `rg` and `fd` (`.exe` on win32) in `<agent dir>/bin` and otherwise
runs the bare name from `PATH` (`getToolPath` in the installed SDK's
`dist/utils/tools-manager.js`). A test that points `PI_CODING_AGENT_DIR` at a
fixture copies a binary found in the real agent `bin` into the fixture's `bin`
and leaves a `PATH` binary to the `PATH` lookup: a Chocolatey `PATH` entry
(`C:\ProgramData\chocolatey\bin\rg.exe`) is a shim that exits with code
4294967295 once copied elsewhere (observed 2026-12-03). With either tool
missing, the tests that need both are skipped. A test that runs the real file
tools through the sandbox takes the tool's own answer "is not available and
could not be downloaded" as the tool's, not as a decision of the access rules:
that row is then judged only by whether the rules blocked it.

Pinned by `src/extensions/workspace-sandbox-access-rules.integration.test.ts`.

### ripgrep and fd do not walk into a junction or symlink

Neither pi tool passes `--follow`. Walking a directory, ripgrep searches
nothing inside a junction, a directory symlink or a file symlink below it; fd
lists a junction or a symlink as an entry, without a trailing `/`, and lists
nothing inside it. Given the junction itself as the search path, both search
inside it. Observed 2026-12-03 with rg 14.1.0 and fd 10.4.2 on Windows 11,
NTFS, links made by Node's `fs.symlinkSync`; both tools' `--help` say they do
not follow links by default.

Pinned in part by
`src/extensions/workspace-sandbox-access-rules.integration.test.ts` (fd lists
the junction; both tools search a junction given as the search path). That
ripgrep does not walk into a junction is not pinned.

### ripgrep and fd print their results in no fixed order

pi asks neither tool to sort. ripgrep's `--help` says the default
`--sort=none` "can be multi-threaded", and fd's says its `--list-details` is a
way "to achieve a deterministic sort order", so a test compares their lines as
a set. The order was not seen to change on the fixtures here.

Pinned by nothing; `src/extensions/workspace-sandbox-access-rules.integration.test.ts`
sorts the lines before comparing.

## Third-party tools: TypeBox

### `typebox/schema` checks a JSON schema `pattern` as a `u`-flag RegExp and skips keywords it does not know

`Check` from `typebox/schema` compiles a string `pattern` with
`new RegExp(pattern, "u")` (`build/schema/engine/_regexp.mjs` of typebox
1.3.27), resolves `$ref` to `#/definitions/...`, and accepts a schema that
carries VS Code's own `patternErrorMessage`. Read in the installed package and
observed with `assets/schemas/access-rules.schema.json` on 2026-12-04. Whether
a YAML extension that marks the errors in the editor (for example the Red Hat
YAML extension) reads every pattern the same way was not checked; the schema uses only syntax that is
valid with and without the `u` flag.

Pinned in part by `src/access-rules-schema.test.ts` (the `$ref` resolution and
the acceptance of `patternErrorMessage`); the `u` flag is not pinned.

## Third-party tools: yaml (npm)

### `parseDocument` with `prettyErrors: false` gives one-line errors with positions, and the rules file's YAML inputs behave as follows

Observed with `yaml@2.9.0` (the version in `pnpm-lock.yaml`) on 2026-12-10,
through `parseDocument` with `lineCounter` and `prettyErrors: false`:

- Every `message` was one line. Positions are 1-based (`LineCounter.linePos`).
- A key written twice (`DUPLICATE_KEY`), more than one document
  (`MULTIPLE_DOCS`) and a tab as indentation (`TAB_AS_INDENT`) are in `errors`.
- An empty file and a file with only comments have no `errors` and
  `contents === null` (`toJS()` is `null`).
- An unknown tag is in `warnings` (`TAG_RESOLVE_FAILED`), not in `errors`.
  The tag is dropped and the scalar after it reads as its own text as a
  string: `!x 2024` is `"2024"` and `!x null` is `"null"`. A tag with no text
  after it, such as `!x/secrets`, is the whole tag and the value is empty.
  The same holds for `!!x` and for a handle declared with `%TAG`.
- `<<` is a merge key when it is written `!!merge <<`, and also, under a
  `%YAML 1.1` directive, when it is written with no tag. An unquoted `<<` with
  no directive is an ordinary key.
- A block scalar (`|`, `>`) ends its text with a line break; `|-` and `>-` do
  not.
- `path: 2024` reads as a number and `path: ~` as `null`; `path: yes` reads as
  the string `"yes"` (YAML 1.2). A ` #` in an unquoted scalar starts a comment,
  so `path: notes #draft` reads as `notes`, while `notes#draft` stays whole.
- `toJS()` throws on a large number of aliases (`Excessive alias count
indicates a resource exhaustion attack`).
- The key `~` reads as `null` in the node and as `""` in `toJS()`.

The tag, merge-key and block-scalar lines were observed through
`parseAccessRules` and `parseDocument` on 2026-12-10 with `yaml@2.9.0`.

Pinned in part by `src/extensions/access-rules.test.ts` (the positions, the
rejected inputs, the alias case, and the tag, anchor, merge-key and
block-scalar inputs of the describe block "a rule path written with a tag, an
anchor, an alias or a merge key"). A different `yaml` version may need those
expectations changed. The comment cut of ` #` is not pinned.

### The YAML extension bundled with VSCodium has no schema contribution

Observed on 2026-12-10 in the VSCodium install on the development PC
(`resources/app/extensions/yaml`, extension `version` 10.0.0): its
`contributes` has only `languages`, `grammars` and `configurationDefaults`, no
`yamlValidation` and no language server. The bundled `json-language-features`
activates for `json`, `jsonc` and `snippets`, not for YAML. No directory with
`yaml` or `redhat` in its name was in `~/.vscode-oss/extensions`. Other builds
of VS Code, other forks and other versions were not checked.

Not pinned by a test.

### The Red Hat YAML extension 2.0.0 applies the `yamlValidation` schema to `.pi/access-rules.yaml` in a one-folder workspace

Observed on 2026-12-10 in VSCodium 1.140.06880 with `redhat.vscode-yaml`
2.0.0 (the Open VSX release build), in an isolated profile with
`yaml.schemaStore.enable: false` and Workspace Trust off, with a workspace of
one folder. The extension marked a wrong `access` value
(`access: maybe`) in the `.pi/access-rules.yaml` directly under the folder,
with `fileMatch` written as `.pi/access-rules.yaml`. It was read from the
editor's squiggle and the Problems panel through CDP: `Value is not accepted.
Valid values: "none", "read", "write".` at line 5 and character 13, generated
by `yaml-schema: pi-studio access rules`. A file bound by a modeline was marked
too, and a file with the same mistake and no schema was not. With the
extension not installed, nothing was marked.

The schema used in this observation had no `pattern` that refuses control
characters; the current schema was not opened with the extension. Not checked:
that a correct file is left unmarked (the nested correct file was unmarked, but
whether the schema was bound to it could not be seen), whether
`patternErrorMessage` is shown, other YAML extensions, other versions of this
extension (including the Open VSX pre-release), upstream VS Code, forks, a
workspace of two or more folders, and `yaml.schemaStore.enable` left on. Each
case was run once.

Not pinned by a test.

## Third-party tools: VS Code extension API

### `workspace.getConfiguration(section).get(key)` concatenates section and key with a literal dot

The call resolves the backing value at `${section}.${key}` — for example
`getConfiguration("pi").get("childSession.model.ultraModel")` reads the
setting `pi.childSession.model.ultraModel`. A key that already carries the
`pi.` prefix therefore resolves to `pi.pi.*` instead and reads back as unset.
A mock or reader that treats `section` as a no-op prefix hides this class of
bug rather than reproducing it.

Pinned by `src/chat-panel-provider-reload-guard.test.ts` and
`src/extensions/registration-table.test.ts`.

### A message the host posts to a webview reaches the page from a window the page cannot name

The extension host does not post into the page directly. VS Code's outer webview
frame (`pre/index.html`) receives it and forwards it to the inner frame, where
pi-studio's page runs, with
`contentWindow.postMessage(data.message, window.origin, data.transfer)`; the
queue it holds before the inner frame is ready is flushed the same way. So the
host's message has the outer frame's window as `ev.source`. The page cannot
compare against that window: the script the outer frame injects into the inner
frame binds `acquireVsCodeApi` to the real parent and then sets
`window.parent = window`, `window.top = window` and `window.frameElement = null`.
In the page, `window.parent` is the page itself, and the host's message has an
`ev.source` that is neither `window`, nor `window.parent`, nor null. A guard
that keeps only those three sources drops every message the host sends, and the
chat panel stays blank (the history is in [design-notes.md](design-notes.md),
「webview は window `message` の送り元を見ない — 送り元 guard の撤去」). The
browser page is not framed; its transport raises its frames as
`new MessageEvent("message", { data })`, which has no source.

Known by reading VSCodium 1.140.06880,
`resources/app/out/vs/workbench/contrib/webview/browser/pre/index.html`
(forwarding at line 1250, the queue flush at line 1144, `acquireVsCodeApi`
bound through `window.parent` at line 210, and the overwrite at lines 239-241),
and by observing a real VSCodium 1.140.06880 webview over the Chrome DevTools
Protocol on 2026-11-02: in the inner frame `window.parent === window` held, the
8 host messages a passive listener recorded all had the outer frame's window as
`ev.source`, not `window.parent`, and the drop log of a guard of that kind,
running in that webview, grew by the same 8.
Measured in headless Edge 156.0.4314.58 on 2026-11-01 (Chromium in general, not
a webview): a message from a `sandbox="allow-scripts"` iframe has `ev.source`
equal to that iframe's `contentWindow` and `ev.origin` `"null"`; a
`new MessageEvent("message", { data })` dispatched in the page's own window has
`ev.source === null`.

Pinned by `src/webview/webview-entry.browser-page.test.ts` (the page takes a
host message whose source is another window while its own `parent` is itself),
and, for the page side, by `src/browser/page.test.ts` (the page raises its
frames with a null source).

### `workspace.findFiles` matches its glob case-sensitively, on win32 too

`findFiles(new RelativePattern(base, "**/case/foo.ts"))` finds nothing when the
file on disk is `Case/Foo.ts`, although the file system treats the two names as
one file. The same holds for an all-upper-case glob, for a base outside the
workspace folders, and for a plain string glob without a base. So a name in a
chat link whose case differs from the file on disk is not found by name, and
`locateFile` does not widen the search to make up for it.

Observed by hand in the VSCodium 1.140.0 extension host on win32, against a
fixture file `Case/Foo.ts`: `**/Case/Foo.ts` returned it (and its copies behind
a junction and a directory symlink), while `**/case/foo.ts` and
`**/CASE/FOO.TS` with the workspace folder as base, `**/case/foo.ts` with a
base outside the workspace, and `"**/case/foo.ts"` without a base returned
nothing. A glob that matched in the same session returned results, so the empty
results were not a search that had stopped working.

Relied on by `src/file-locate.test.ts` ("does not widen the search for a name
whose case differs, as the search does not"). Not pinned: that test runs
against an injected fake search, so none fails if `findFiles` starts to ignore
case.

### A content provider is not asked again for a URI VS Code still holds

While VS Code still holds a document of a `TextDocumentContentProvider` scheme,
`openTextDocument` with the same URI hands back the held document and does not
call `provideTextDocumentContent` again. A tab that outlives an extension host
restart keeps its old text, and a new provider that hands out the URI an earlier
one used gets the old text shown instead of its own. `ReadonlyViews`
(`src/readonly-view.ts`) therefore never gives out a URI twice: a serial number
per provider and a token per activation in the query.

Observed by hand in VSCodium 1.140.06880 on win32 on 2026-11-21, in an isolated
profile driven over the Chrome DevTools Protocol: after **Developer: Restart
Extension Host** the old `Debug info` tab still showed its old text
(`Messages: 7`). With the per-activation token, the next `/debug` replaced it
with the new text (`Messages: 10`); with a build whose token was a constant, the
same `/debug` kept showing the old text. In a throwaway extension in the same
version, `provideTextDocumentContent` ran once per URI, when `openTextDocument`
was called (6 calls for 6 URIs).

Relied on by `src/readonly-view.test.ts` ("does not give the first document of
a new provider the URI the first document of an earlier provider had"). Not
pinned: that test runs against a mocked `vscode`, so none fails if VS Code
starts asking the provider again.

## Third-party tools: MSYS / Git Bash

### The `mount` table format

`mount` and `mount -p` output was captured verbatim from this machine's Git for
Windows install on 2026-08-07 and is used as the fixture ground truth. Rows are
`<device> on <mountpoint> type <fs> (<options>)`; `mount -p` rows and the
separator line do not carry the `type (...)` shape and are ignored.

Pinned by `src/extensions/msys-path.test.ts`.

### `cd -- '<dir>' && <body>` leaves the shell where it was when the body's first statement is backgrounded

With Git Bash 5.2.37, a first statement of the body that ends in `&` puts the
whole `cd ... && ...` list into a background job, so the shell that runs the
rest of the body stays in its old directory; an empty body is a syntax error
(exit 2). The worktree binding therefore puts its `cd` on a line of its own,
followed by `|| exit 1`. Measured by calling pi's bash tool definition
directly on 2026-11-12.

Pinned by `src/extensions/worktree-binding-shell.integration.test.ts`.

### A top-level `return` is an error that lets the script continue

With Git Bash 5.2.37, `bash -c 'cd /nonexistent || return; echo $PWD'` prints
an error ("can only return from a function or sourced script"), sets the status
to 2 and continues in the directory the shell started in, so the statements after
`cd X || return` run there and not in `X`. pi runs a command as
`bash -c <command>` (`-s` with the command on stdin only for the legacy WSL
launch); the `-s` form behaved the same. Measured on 2026-12-03.

Pinned by `src/extensions/bash-prepass-access.test.ts` (the `cd X || return`
case).

### Linux `mount` output is textually identical in shape

A WSL bash that gets past the shell guard produces a mount table that cannot be
told from a valid Windows one by shape alone. Recognition has to key on
something other than the row format.

Pinned by `src/extensions/msys-path.test.ts`.

## Third-party tools: Windows PowerShell 5.1

### Typographic single quotes close a single-quoted string

Windows PowerShell 5.1 reads U+2018, U+2019, U+201A and U+201B as single quotes,
as well as U+0027. A path quoted by doubling U+0027 alone fails to parse
(ParserError, nothing runs) when it contains one of the others, so each of the
five has to be doubled. Measured on 2026-11-12.

Pinned by `src/extensions/worktree-binding-shell.integration.test.ts` and
`src/extensions/worktree-binding.test.ts`.

### `Set-Location` neither moves .NET's current directory nor stops the script when it fails

After `Set-Location`, `[Environment]::CurrentDirectory` still names the old
directory, so a relative path given to `[System.IO.File]` resolves there; the
worktree binding's preamble assigns it as well. Without `-ErrorAction Stop`, a
failing `Set-Location` lets the following statements run in the old directory
(exit 0). Measured with `powershell.exe -Command` on 2026-11-12.

Pinned by `src/extensions/worktree-binding.test.ts`.

## Node.js

### A spawn whose `cwd` does not exist fails with a string `code`

`execFile` reports `ENOENT` as a string in `code` — not a numeric exit code,
and not `killed`/`signal`. Error-shape branching that only handles numbers and
signals falls through to its unexpected-error path.

Pinned by `src/extensions/git-state.test.ts`.

### `fs.watchFile` shares one watcher per path and takes its baseline stat on the thread pool

`fs.watchFile` keeps one StatWatcher per path and adds each new listener to it
(a second call returns the same object; 3 of 3 runs). The first stat, the
baseline the later stats are compared with, is issued asynchronously through
libuv: `uv_fs_poll_start` calls `uv_fs_stat(..., poll_cb)`, and `poll_cb` stores
the first result as the baseline without calling back. When the thread pool is
busy, that stat runs after a write made in the same tick, and the write is
absorbed into the baseline. A watcher that already runs has its baseline, so a
listener added to it sees the write.

Measured on Node v24.22.1 on 2026-11-18: with the pool blocked by 8
`crypto.pbkdf2` jobs and the file written in the tick the watch started, a new
StatWatcher detected the write in 0 of 3 runs and a listener added to a running
one in 3 of 3. libuv's `src/fs-poll.c` was read at tag v1.52.1, the version Node
v24.22.1 reports in `process.versions.uv`; the copy bundled in Node was not
read.

Exercised by `src/auth-credential-watch-busy-pool.test.ts`: it blocks the pool
with `crypto.pbkdf2` jobs as the watch starts and fails when the controller takes
its baseline asynchronously. The controller (`withCredentialWatch` in
`src/auth-model-controller.ts`) does not use `fs.watchFile`: it reads the file
synchronously for its baseline and polls every 200 ms, comparing a SHA-256 digest
of the bytes. The hazard above is what that design avoids, not behavior it
relies on.

### A child's `close` can be handled before a timer that has already run out

When the event loop waits for I/O with a timer due and a child process exits
while the main thread is not running, the poll phase hands over the child's
`close` before the next timers phase runs the expired timer. A race between a
short `setTimeout` and a real `git` is then decided by scheduling, not by which
happened first. A test of a timeout branch fakes `setTimeout` and `clearTimeout`
and advances the clock in the same tick as the call, before any I/O callback can
run.

Measured on 2026-12-24 with a 1 ms timer against `git diff` of a one-line
change, 300 runs each. Node v24.24.0 on Linux (`node:24-bookworm` container,
8 CPUs, git 2.39.5): `close` first in 7 runs idle and in 63 runs with 16 busy
threads. Node v24.22.1 on Windows (16 CPUs): `close` first in 0 runs idle and in
0 runs with 32 busy threads. The phase order is libuv's documented loop order
(timers, then poll); its source was not read.

Sidestepped by the timeout test of `readCheckpointTextDiff` in
`src/checkpoint-diff.test.ts`; not pinned.

## pi CLI and SDK (separate repository)

The pi packages are consumed through `file:` references to a sibling checkout.
Their behaviour is not readable from this repository.

### `pi.shellPath` writes through to the global, CLI-shared settings file

The setting is persisted to `~/.pi/agent/settings.json`, which the pi CLI reads
too. Measured 2026-08-07: the VS Code setting read empty while the global file
still held `cmd.exe`, and bash ran `cmd.exe`. A guard that reads only the
VS Code setting then sees Git Bash and allows everything through, so a guard must
use the effective value, and an unset VS Code value must be applied as
`undefined` so the stored value can actually be deleted.

Pinned by `src/extensions/shell-guard.test.ts` and
`src/chat-panel-provider-provider-gate.test.ts`.

### Loading the real SDK costs roughly 3 seconds per test file

It also registers signal handlers. Tests that need the real `SessionManager`
are kept in their own file so the rest of the suite does not pay for it.

Pinned by `src/session-list.integration.test.ts`.

### A call a tool makes through `ctx.executeTool` reaches the hooks with a derived id

pi gives such a nested call the `toolCallId` `<parent id>/<n>` and sets
`parentToolCallId` on its `tool_call`, `tool_result` and `tool_execution_*`
events. The parent's `tool_execution_end` comes after those of its nested
calls, and a nested call gets no tool result message in the transcript. Hook
tests that feed a nested event build it in this shape. A call that a nested call
makes is `<parent id>/<n>/<m>` and its `parentToolCallId` names the nested call,
not the model-issued one. The same events reach the listeners of the session's
`subscribe`.

Pinned by `src/extensions/nested-tool-calls.integration.test.ts` and
`src/chat-panel-provider-nested-tool-calls.integration.test.ts`.

### Tool calls of one assistant message run in parallel

With default settings, pi starts the second tool call of an assistant message
before the first call's `tool_result`: in the event order, the second call's
`tool_execution_start` comes first. A test that needs two sibling calls in
flight at once has to put both in one assistant message.

Pinned by `src/extensions/rules-directory.integration.test.ts`, whose
parallel-reads case asserts this order before anything else, and by
`src/extensions/nested-agents-md.integration.test.ts`, whose parallel case
asserts that the second call's `tool_call` comes before the first call's
`tool_result`.

### A batch runs one call at a time when `toolExecution` is `"sequential"` or a call's tool has `executionMode: "sequential"`

Setting `session.agent.toolExecution = "sequential"` before the prompt makes
every batch of the session sequential (the default is `"parallel"`). A batch
that contains a call to a tool whose definition has `executionMode:
"sequential"` is sequential whatever the agent's setting is; the worktree
binding's `bind_worktree` is such a tool. In a sequential batch each call's
`tool_execution_start`, `tool_call` hooks, execution and tool result message
(saved in the session) all happen before the next call starts.
A `tool_call` hook of a later call therefore finds the earlier calls' results in
the session; in a parallel batch it does not (previous entry). A test that needs
a sequential batch sets `toolExecution` on the live `session.agent` or registers
a tool with `executionMode: "sequential"` and includes a call to it.

Read from the pi source tree that this worktree resolves through its `pi`
junction (`packages/agent/src/agent-loop.ts`, `executeToolCalls` and
`executeToolCallsSequential`; `packages/agent/src/agent.ts`, the default of
`toolExecution`; pi commit `abe508e1b`, read 2026-11-15).

Pinned by the sequential cases of
`src/extensions/nested-agents-md.integration.test.ts`, which assert for both ways
of making a batch sequential that the read's `tool_result` event comes before
the edit's `tool_call`.

### A tool an extension registers under a built-in tool's name replaces the built-in

When `AgentSession` builds its tool registry it starts from the built-in
definitions and then sets every extension-registered definition under its own
name, so an extension tool called `bash` or `powershell` is the tool a model's
call reaches and the real shell is never started. A test that has to drive the
`bash` or `powershell` path of a hook without running a shell registers such a
stub. `powershell` is not in the default active tool set; the test activates it
with `setActiveToolsByName`.

Read from the same pi source tree (`packages/coding-agent/src/core/agent-session.ts`,
`_refreshToolRegistry`; pi commit `abe508e1b`, read 2026-11-15).

Pinned by `src/extensions/nested-agents-md.integration.test.ts`, which asserts
that the active `bash` and `powershell` do not have the `builtin` source and that
the stub received the command of each call that was let through.

### A nested call's `error` in `nestedCalls` is cut to 500 characters

When a call that a tool makes through `ctx.executeTool` (a codemode script does)
ends in an error, the record of it in the outer tool result's `nestedCalls`
carries the error text cut to its first 500 characters
(`NESTED_CALL_LIMITS.maxErrorChars`). A test or hook that reads
the text of an error a nested call returned sees at most that much; a reason
longer than 500 characters is cut mid-line.

Read from the same pi source tree (`packages/coding-agent/src/core/nested-tool-calls.ts`;
pi commit `abe508e1b`, read 2026-11-15). Nothing fails if pi changes the limit:
the test of the cut reason in `src/extensions/nested-agents-md.test.ts` writes
the 500 itself.

### A `triggerTurn: false` message sent during a run reaches the model after the tool results

Called from a `tool_result` handler while the agent is running,
`pi.sendMessage(message, { triggerTurn: false })` starts no turn. pi holds the
message until the tool results of that turn are in the history, because a
message appended between an assistant tool call and its result is rejected on
replay by providers that validate message order. It is then persisted as a
`custom_message` entry, and the next request carries it as a `user` message
after the `toolResult` messages of that turn, after all of them when the calls
ran in parallel.

Pinned by `src/extensions/rules-directory.integration.test.ts`.

### A message an `agent_end` handler sends continues the run with the same system prompt

A message sent with `pi.sendMessage` from an `agent_end` handler makes pi
continue the same run instead of ending it. The requests after the
continuation still carry the system prompt that the run's `before_agent_start`
produced, and `agent_settled` is emitted only after the last continuation, so
state that an extension keeps per run has to be cleared at `agent_settled`,
not at `agent_end`. That `before_agent_start` is not emitted again for the
continuation is read from pi's `AgentSession` and is not asserted.

Pinned, for the system prompt and for when `agent_settled` is emitted, by the
cases under "a run that continues because agent_end queued a message" in
`src/extensions/rules-directory.integration.test.ts`.

### The extension's `agent_settled` handler finishes before the session's other listeners run

`AgentSession._emitAgentSettled` awaits `extensionRunner.emit({ type: "agent_settled" })` and only then emits the event to the session's own listeners. A handler that reports a state synchronously, as `local:usage-limit-resume` does when it begins a wait, has therefore reported it already when a listener such as ChatCore's subscriber sees the same `agent_settled`. `_emitAgentSettled` also sets `_isAgentRunActive` to false before it emits.

Known by reading `core/agent-session.ts` in the pi source tree that this worktree resolves through its `pi` junction (read 2026-11-12; the commit was not recorded). Pinned by "reports true when a run ends on a usage limit, before the session's other listeners see agent_settled" in `src/extensions/usage-limit-resume/resume-flow.integration.test.ts`.

### A calling tool reads `structuredContent` when the called tool declares `outputSchema`

The codemode extension hands a script the called tool's `structuredContent`
instead of its text whenever the tool declares `outputSchema`, and every MCP
tool declares one, with the server's whole result as its structured content. A
`tool_result` hook that changes only `content` and passes `structuredContent`
through does not reach such a caller. Read from the coding-agent source
(`toScriptValue` in the codemode extension) and its `dist/pi/docs/extensions.md` on
2026-10-16. The one test that runs a codemode script (below) does not read the
structured content.

### A `tool_result` handler that returns only `content` drops `structuredContent`

When a handler's result carries `content` without `structuredContent`, the
extension runner clears the structured content of the tool result; returning
both keeps it. The worktree binding's note on a redirected call returns the
structured content it received for this reason. Read from the coding-agent
source (`emitToolResult` in `extensions/runner.ts`) on 2026-11-12.

Pinned by `src/extensions/worktree-binding.test.ts` and
`src/extensions/worktree-binding-shell.integration.test.ts`.

### `input` handlers run in extension load order, each seeing the text the previous one returned

The extension runner calls the `input` handlers one extension after another, in
the order the extensions were loaded, and hands each handler the text an earlier
handler returned with `action: "transform"`; `action: "handled"` ends the
chain. Inline extension factories are loaded in the order of the
`extensionFactories` array. The worktree binding removes a `wt:<path>` first
line in its `input` handler, and taskflow reads a leading `pj:` in its own, so
taskflow sees the line after `wt:` only when `local:worktree-binding` is
registered before `@gigamori/pi-taskflow`. Read from the pi source tree that
this worktree resolves through its `pi` junction (`emitInput` in
`packages/coding-agent/src/core/extensions/runner.ts`, `loadExtensionFactories`
in `packages/coding-agent/src/core/resource-loader.ts`; pi commit `abe508e1b`,
read 2026-11-17).

Not pinned. "local:worktree-binding comes before taskflow, so the wt: line is
stripped before a leading pj: is read" in
`src/extensions/registration-table.test.ts` checks only the registration order
that this fact makes matter.

### A child's `session-lineage` entry is written only into a session that has a file

child-session-core writes the `session-lineage` entry only when the parent has
a session file, and a btw child is an in-memory `SessionManager` holding a copy
of the parent's active branch, with no file. A lineage entry among a btw
child's entries is therefore the parent's own (for example the one `/handoff`
wrote). Read from pi-extensions (`child-session-core/src/lineage.ts`,
`btw/src/side-session.ts`) on 2026-11-12.

Pinned by `src/extensions/worktree-binding-child.test.ts` and
`src/extensions/worktree-binding-child.integration.test.ts`.

### pi hands an assistant `message_end` to the extensions before it runs the tools of that message

The agent loop emits `message_end` for the assistant message, awaited, before it
prepares the first tool call of that message, and `AgentSession` awaits the
extension runner's handlers for it before its own listeners. A handler therefore
sees the message's tool-call ids in order, and the `toolCallId` of a later
`tool_call` event is one of them. The worktree binding relies on this to find
which calls follow a failed `bind_worktree` in the same message.

Read from the pi source tree that this worktree resolves through its `pi`
junction (`packages/agent/src/agent-loop.ts` lines 454 and 467,
`packages/coding-agent/src/core/agent-session.ts` lines 1140 and 1318; pi
commit `abe508e1b`, read 2026-11-13).

Pinned by "when the user refuses to unbind" > "keeps the binding, answers the tool with the counts and stops the calls after it" in `src/chat-panel-provider-worktree-binding.integration.test.ts`, which expects the stop to be by the listed ids.

### A tool call that did not run ends with `tool_execution_end` and no `durationMs`

When the arguments of a call fail validation, a `tool_call` handler blocks it, or
the tool does not exist, `execute` is not entered and the `tool_execution_end`
event has `isError` true and no `durationMs`. pi leaves `durationMs` out when the
tool did not run, and the event type documents it as absent in that case. The
worktree binding uses this to stop the calls after a `bind_worktree` whose
`execute` never ran.

Read from the pi source tree (`packages/agent/src/agent-loop.ts` lines 841-852 and
904-926, `packages/coding-agent/src/core/extensions/types.ts` lines 1093-1094; pi
commit `abe508e1b`, read 2026-11-13).

Pinned by "stops the calls after a bind_worktree that failed before it ran (a missing reason)" in `src/chat-panel-provider-worktree-binding.integration.test.ts` and by "stops them when the call ended as an error with no durationMs, so execute never ran (invalid arguments, a block, tool not found)" in `src/extensions/worktree-binding-tool.test.ts`.

### A child session with a `tools:` allowlist is not given a tool the allowlist does not name

`AgentSession._isAllowedTool` removes a tool that the allowlist does not name
from the tools it registers and lists. A test that wants to see that a child has
no `bind_worktree` must therefore name `bind_worktree` in the child's allowlist;
without it, the tool's absence says nothing about whether the extension
registered it. Read from `packages/coding-agent/src/core/agent-session.ts` (line
1537; pi commit `abe508e1b`, read 2026-11-13).

Pinned by "the binding row is loaded for a child whose declaration is an empty extension list, and the child has no tool to change the binding" in `src/extensions/worktree-binding-child.integration.test.ts`.

### The resource loader loads an additional `builtin:<name>` path although settings.json excludes it

pi's `DefaultResourceLoader` decides which built-in extensions load from the
`extensions` list of the global and the project `settings.json` (`-builtin:<name>`,
a `!` pattern, `+builtin:<name>`), but loads a `builtin:<name>` given in
`additionalExtensionPaths` without consulting that list. `disabledBuiltinExtensions`
is applied last and wins over both. A forced path whose name has no built-in
entry is a loader error ("Unknown built-in extension"). pi-studio overrides
settings.json for `mcp` and `codemode` through these two options, so the tests
run the real loader against settings files in a temp directory. Documented in
the coding-agent `dist/pi/docs/sdk.md`; measured against v1.1.0 on 2026-10-16.

Pinned by `src/extensions/builtin-extensions.test.ts`.

### A codemode script runs in a worker thread and needs the QuickJS wasm

A script run by the `codemode` tool starts a worker thread from the installed
`@earendil-works/pi-codemode` and loads `quickjs-wasi/quickjs.wasm` from the
installed packages; nothing is fetched. The test that runs a script through a
real session therefore needs the packages as `pnpm install` leaves them, and
takes about 150 ms. In the bundle the same two files are `dist/worker.js` and
`dist/node_modules/quickjs-wasi/`.

Pinned by `src/extensions/tool-search.test.ts`.

### pi-tui's `Editor` renders no text unless `tui.terminal.rows` is a finite number

`Editor.render` sizes its visible window as `max(5, floor(tui.terminal.rows *
0.3))`. With `rows` undefined that is `NaN`, the scroll offset becomes `NaN` and
the visible slice is empty: the component still returns its top and bottom
border lines, but no text. A check for non-empty output passes on that failure,
so a test has to look for the text itself. `PageUp` / `PageDown` read the same
value and leave the cursor where it was. `setText` leaves the cursor on the last
line, which the page-up test uses as its starting point.

Measured 2026-10-12 against the `file:` copy of `@earendil-works/pi-tui` 1.1.0:
a terminal of `{ write }` gave 2 lines; adding `rows: 24` gave 3 lines with the
text. After `setText` of 40 lines, `PageUp` left the cursor on zero-based line 39
without `rows` and moved it to line 32 with `rows: 24`.

Exercised by `src/extension-ui-context.test.ts`: the two tests that render an
`Editor` and the page-up test fail when the stub terminal reports no rows. They
would not fail if pi-tui stopped reading `rows`.

### pi-tui's `SelectList` draws an item's description only from 47 columns, and a 17-column one whole from 53

`SelectList.renderItem` shows a description only when `width > 40` and, after a
primary column of 32 columns (the default layout, which pi's MCP manager uses)
plus the `→ ` prefix, more than 10 columns remain. `width` is the argument of
`render()`. Below 47 columns every item is its label alone; from 47 the
description is cut to fit. The MCP sign-in item's description `opens the
browser` is 17 columns, so it is whole from 53. `OVERLAY_MIN_COLUMNS` is that 53.

Measured 2026-10-17 against the `file:` copy of `@earendil-works/pi-tui` 1.1.0,
by rendering five MCP-manager items at widths 30 to 80: the first width with
any description text was 47, with `opens the browser` untruncated 53. A longer
description such as `saved to the project mcp.json` (29 columns) needs 65.

Exercised by `src/extension-ui-context.test.ts`: the test that renders a
`SelectList` through an overlay opened in a 40-column viewport fails when the
minimum overlay width falls below 53. It would not fail if pi-tui lowered its
threshold, in which case the minimum could shrink.

### pi-tui's `SelectList` cuts a description without a mark, at the width it is drawn at

`SelectList.renderItem` cuts the description with `truncateToWidth(description, remaining, "")`
where `remaining` is `width` minus the prefix, the 32-column primary column and its gap,
minus 2. There is no ellipsis, so a cut description reads as a shorter one. The
text comes back only by drawing the list at a larger width; the primary column
does not depend on the width.

Measured 2026-10-19 against the `file:` copy of `@earendil-works/pi-tui` 1.1.0
with pi's dark theme: at 53 columns a 17-column description is whole and an
18-column one loses a column; `connected · 1 tool · codemode · global` is whole
from 74 columns; a 75-column error text is whole from 111. Drawing at 200 columns
gives every description whole. A wrapped `Text` paragraph is 10 lines at 53
columns and 4 at 200.

Exercised by `src/extension-ui-context-overlay-width.test.ts`: the boundary test
(17 and 18 columns at the minimum overlay width) and the widening tests fail when
the host stops drawing a second time at a larger width. They would not fail if
pi-tui began to draw an ellipsis, which the host does not look for.

### pi-tui's `Editor` keeps its scroll position between draws, so a draw at another width changes the next one

`Editor.render(width)` stores `lastWidth` and moves `scrollOffset` just far enough
to keep the cursor line in the window it computes for that width. Drawing the same
editor at a second width in between can therefore move the window: a window that
had the cursor in the middle is moved to put the cursor at its bottom edge.

Measured 2026-10-19 against the `file:` copy of `@earendil-works/pi-tui` 1.1.0:
a 30-line text of wrapped lines, the cursor moved up 17 lines from the end, drawn
at 53 columns; a draw at 200 columns in between changed the top border from
`↑ 42 more` to `↑ 36 more` and the first text line from `line 21` to `line 18`.

Exercised by `src/extension-ui-context-overlay-width.test.ts`: the editor tests fail
when the host draws a component that has a text cursor at a second width. They
would not fail if pi-tui computed the window from the cursor and the width alone.

### A session file is withheld from disk until it holds an assistant message

`SessionManager`'s persist step drops the write for a session that contains only
a user message, so an abandoned prompt leaves no stub behind. A fixture built
through the SDK's own write API must append an assistant message or `list` finds
nothing.

Pinned by `src/session-list.integration.test.ts`.

### A services build keeps the virtual models an earlier build registered, and a session whose virtual model is gone restores the last physical model

`createAgentSessionServices` registers an extension's virtual models on the `ModelRuntime` it is given and never removes one. Building services again on the same runtime after an extension is gone leaves that extension's virtual models in `getModels()`; only `ModelRuntime.unregisterVirtualModel` removes one. A session whose last selected model is a virtual model that is no longer registered is restored on the physical model that answered last, and `session.routedModel` is undefined there because the selection is physical.

Known by reading pi's `core/agent-session-services.ts` (the pending virtual-model registrations are flushed into the runtime and nothing is removed) and `core/sdk.ts` with `getBranchSelection` in `core/virtual-models.ts` (the restore), then observed with a faux provider on pi v1.1.0 (2026-10-12). Pinned by `src/chat-panel-provider-virtual-models.test.ts` ("leaves only the virtual models that the loaded extensions register again" and "uses the physical model that answered last and reports no routed model").

### `ModelRuntime.login`/`logout` persist the credential, then stall on a refresh

The credential reaches disk first; the call then awaits a model refresh that
talks to every credentialed provider, and the catalog fetch has no timeout, so a
single unreachable provider holds the await open. Measured 2026-07-28:
credential on disk in under 3 seconds, `login()` still pending at 5 minutes.
`refresh` also swallows availability failures, so the snapshot it updates can
keep reporting a just-saved key as unset. Anything that reflects credential
state to the user has to follow the credential store, not the call.

Pinned by `src/auth-credential-watch.test.ts` and
`src/auth-model-controller-login.test.ts`.

### `getLastAssistantText()` has no look-back, no separator and no padding

pi's `AgentSession.getLastAssistantText()` takes the last assistant message that
is not an aborted message with empty content, joins its text blocks with no
separator, and trims the result. When that message has no text (a tool call
only, thinking only, or an error with no content) it returns `undefined`; it
does not look at an earlier assistant message. `/copy` copies exactly that
text, so one transcript gives `undefined` where a walk back would give an
earlier answer, `Before.After.` where a newline join would give
`Before.` + newline + `After.`, and `Done.` where an untrimmed copy would give
`Done.` + newline.

Known by reading `core/agent-session.ts` in the pi checkout this repo builds
against and by running each shape through a real `AgentSession` with the faux
provider. Pinned by `src/chat-panel-provider-copy-last.test.ts`.

### `ResolvedRequestAuth.headers` became nullable in pi v0.84.1

The type moved from `Record<string, string>` to `ProviderHeaders`
(`Record<string, string | null>`). A null value **suppresses** a provider or API
default header of the same name; the only producer nulls `Authorization` and
`x-api-key` so a gateway never receives the raw key. A pass-through layer must
hand the nulls onward — stripping them un-suppresses the defaults.

Pinned by `src/extensions/shell-review.test.ts`.

### pi's MCP manager fails with "Theme not initialized" unless the SDK's global theme is set

`McpManagerView` draws its server list with `getSelectListTheme()`, which reads the SDK's module-global `theme`. That proxy throws `Theme not initialized. Call initTheme() first.` until `globalThis[Symbol.for("@earendil-works/pi-coding-agent:theme")]` holds a theme. The manager's factory does not fail: the first frame (the title and "Loading…") is posted, then the error reaches `ctx.ui.notify` and the overlay closes. A check for the title or for the overlay opening passes on that failure, so a test has to wait for a server name on the screen. pi-studio sets the global to the stub theme in `activate()`; tests that open the manager set it the same way.

Measured 2026-10-12 against the `file:` copy of `@earendil-works/pi-coding-agent` 1.1.0 with a real `createExtensionUIContext`: without the global, the posted events were `ext_custom_open` with "Loading…" and then `ext_custom_close`, and one error notice carried that message.

Exercised by `src/extensions/mcp-host.integration.test.ts`: the tests that open the manager fail when the stub theme is not installed.

### pi's built-in dark and light themes map onto each other color by color, with no ambiguity

In truecolor, every token of pi's `dark` and `light` themes starts its `getFgAnsi()` / `getBgAnsi()` sequence with one `ESC[38;2;r;g;bm` / `ESC[48;2;r;g;bm` color, and no token is faint (SGR 2) in either theme. Each theme draws 56 tokens with 30 distinct colors; 8 colors are shared by two or more tokens, and in both directions every token sharing a color has one and the same color in the other theme (0 of 30 ambiguous). One color is in both themes: light's `scrollbarThumb` is dark's `thinkingText`. The host rewrites a color baked in the other theme into the current one only because of this (`adaptToCurrentTheme()` in `tui-theme.ts`): an ambiguous color would be left as it is, and a token faint in one theme only would keep the old faintness.

Measured 2026-10-19 against the `file:` copy of `@earendil-works/pi-coding-agent` 1.1.0, themes built with `initTheme("dark" | "light")` and truecolor forced, token names from the keys of `theme.colors` (the same 56 as the `colors` of `dark.json`).

Exercised by `src/tui-theme.test.ts` ("pi's built-in dark and light themes"): the tests fail when a token has no leading color, the token or distinct color counts change, a color becomes ambiguous in either direction, or a token's faintness differs between the themes.

### `getAgentDir()` expands `~`; Claude Code's config-dir variable does not

pi expands a leading `~` in `$PI_CODING_AGENT_DIR`. Claude Code takes
`$CLAUDE_CONFIG_DIR` literally, so a `~` there creates a directory named `~`
under the current working directory. A reader of both trees has to handle the
asymmetry.

Pinned by `src/kanban/kanban-data-provider.test.ts`.

### `getAgentDir()` normalizes an MSYS-form `$PI_CODING_AGENT_DIR` on win32

pi v1.1.0 passes the variable through its own path normalizer, so `/c/x`,
`C:/x` and `C:\x` all name the same directory, and it is the directory
`SettingsManager.create(cwd)` writes `settings.json` into. Code that joins
`settings.json` onto `getAgentDir()` therefore reaches the file the CLI locks.
Measured 2026-10-12 on Windows against the three forms.

Pinned by `src/settings-panel/settings-file-write.test.ts`.

### The settings lock refuses a second holder in the same process

pi locks `settings.json` with `proper-lockfile` (`lockSync(path, { realpath: false })`),
which creates `settings.json.lock` as a directory. A second `lockSync` on the
same path fails with code `ELOCKED` even from the process that holds the lock,
so a test can hold the lock and drive a writer in one process. pi's
`SettingsManager` retries 10 times 20 ms apart, so a held lock costs about
200 ms before the error; while it is held, `reload()` records a load error and
the next setter skips its save instead of throwing.

Pinned by `src/settings-panel/settings-file-write.test.ts` and
`src/settings-panel/controller.test.ts`.

### The bash tool puts `shellCommandPrefix` before the command, with the value it was built with

pi's bash tool builds the text it runs inside `execute()`: the prefix, a line
break and the command (`resolvedCommand` in `core/tools/bash.ts`). That happens
after the `tool_call` hooks, so a hook sees `event.input.command` without the
prefix. The prefix is read from the `SettingsManager` when the runtime is built
(`_buildRuntime` in `core/agent-session.ts`: at session creation and on
`/reload`) and handed to the tool as `commandPrefix`; the `powershell` tool is
given none. A `/bash` run goes through `AgentSession.executeBash`, which reads
the prefix at call time instead.

Known by reading pi at `abe508e1b` on 2026-10-24; not measured at run time.
Not pinned: the tests use mocks, so none fails if pi changes this.

### `pi.getSettings()` throws while an extension factory runs

The extension loader installs a default `getSettings` that throws "Extension
runtime not initialized"; the real one is bound in `_buildRuntime` (through
`_bindExtensionCore` and `ExtensionRunner.bindCore`), after the factories have
run. A factory that wants a settings value has to read it in an event handler.

Known by reading pi at `abe508e1b` on 2026-10-24; not measured at run time.
Not pinned: the tests use mocks, so none fails if pi changes this.

### `session_start` follows the runtime build, and a session nobody binds gets none

On `/reload` pi reloads the `SettingsManager`, then the resources (the
factories run here), then calls `_buildRuntime` (the prefix is read here), and
only then emits `session_start` with reason `reload`, and only if the session
has UI or command bindings. A new session gets `session_start` from
`bindExtensions`, after its constructor has run `_buildRuntime`. A child session
that pi-studio creates for a subagent or a skill-fork is never bound, so it gets
no `session_start` (see `docs/dev/child-sessions.md`). `/reload` runs the
factories again, so the `session_start` with reason `reload` reaches new
extension instances. Every later `bindExtensions` call sends the stored
`session_start` again, with its original reason (`startup` for a new session),
to the same instances, without a rebuild.

Known by reading pi at `abe508e1b` on 2026-10-24 (`reload` and `bindExtensions`
in `core/agent-session.ts`), and by a real `AgentSession` on 2026-11-01 that
called `bindExtensions` twice and `reload()` once. The real-session part is
pinned by `src/extensions/shell-command-prefix.integration.test.ts`; the
order against `_buildRuntime` is not pinned.

### The base system prompt reaches the provider in `sections`, with an empty `content`

Without a `before_agent_start` result that carries `systemPrompt`, the system
message pi sends holds the prompt in `sections` and its `content` is `""`. Such a
result makes the prompt opaque: it lives in `content` with no sections
(`buildSystemPromptState` in `core/system-prompt.ts` says so). A test that
compares the system text of a request has to expect the sections-rendered text
in the first case and `content` in the second.

Known by reading pi at `abe508e1b` and by a faux provider that printed the
system messages of a plain and a forced run (2026-11-01). Pinned by
`src/extensions/usage-limit-resume/resume-flow.integration.test.ts` (the
assertion that pi's own sectioned system prompt is sent).

### A faux provider registered under a built-in id is the one a request to that id reaches

`ModelRuntime.registerNativeProvider` replaces a provider of the same id and
recomposes it, so a faux provider registered as `zai` or `openai-codex` does not
collide with the built-in one. A test that needs the real id-to-family mapping
can register its faux provider under the real id.

Known by a first run on 2026-11-01 with `PI_OFFLINE=1`, an in-memory credential
store and `modelsPath: null`: every request reached the faux provider and the
stored error entry named provider `zai`; and by reading `core/model-runtime.ts`
at `abe508e1b`. Pinned by the call-count and provider assertions in
`src/extensions/usage-limit-resume/resume-flow.integration.test.ts`.

### A session entry's `timestamp` is the wall-clock time of the append

`SessionManager.appendMessage` stamps `new Date().toISOString()`, so a clock
injected into the code under test does not move the `timestamp` of an error
entry the code later reads. Faking `Date` (`vi.useFakeTimers({ toFake: ["Date"] })`
with `vi.setSystemTime`) moves it.

Known by reading `core/session-manager.ts` at `abe508e1b`. Pinned by the
rehit tests in `src/extensions/usage-limit-resume/resume-flow.integration.test.ts`
that fake `Date` and assert the entry's `timestamp`.

### Faking every timer stops pi's own retry wait

pi waits between automatic retries with a real `setTimeout`. Faking all timers
would freeze that wait, so a test that needs a later clock fakes only `Date` and
sets a retry delay of 1 ms.

Not measured by faking every timer: this was the reason given when the tests
were designed. The tests that fake only `Date` run with pi's retries intact
(2026-11-01).

### No pi path emits `model_select` with `source: "restore"`

`_emitModelSelect` accepts `"set" | "cycle" | "restore"`, but its callers in
`core/agent-session.ts` pass only `"set"` and `"cycle"`. A test of an extension's
handling of `"restore"` emits the event itself through
`session.extensionRunner.emit`.

Known by reading pi at `abe508e1b` on 2026-11-01; not measured at run time. Not
pinned: the test emits the event by hand, so none fails if pi starts to emit it.

### The faux provider reports cache reads only when it receives the session id

The faux provider splits a prompt into cache reads and writes only when the
request carries `options.sessionId` and `cacheRetention` is not `"none"`. The
first request under a session id reports the whole prompt as `cacheWrite` and
leaves `input` at the whole prompt too; a later one reports the prefix it shares
with the previous prompt as `cacheRead` and subtracts it from `input`. Without a
session id, `cacheRead` and `cacheWrite` stay 0. `createAgentSession` passes
`sessionId: sessionManager.getSessionId()` to the agent, and
`createAgentSessionFromServices` calls it, so a real session's second response
reads from the faux cache.

When its response queue is empty, the faux provider answers with an error
message (`stopReason: "error"`, "No more faux responses queued") whose usage is
the same prompt estimate, so it is not all zero. That text matches none of the
patterns of pi-ai's `isRetryableAssistantError`, so pi does not retry it
automatically, and one empty queue leaves exactly one error response.

Known by reading pi at `abe508e1b`: `providers/faux.ts` (`withUsageEstimate`
and the empty-queue branch of `stream`) and `utils/retry.ts` in pi-ai,
`core/sdk.ts` and `core/agent-session-services.ts` in the coding agent. Pinned
by the assertion messages "the session id reaches the faux cache", "one error
response, no retry" and "the error response has non-zero usage" in
`src/chat-panel-provider-cache-hit.test.ts`.

### The installed pi-coding-agent package exposes only `.` and `./rpc-entry` and ships `dist/` without `src/`

The `exports` of its `package.json` hold `.` (`import` → `dist/index.js`) and
`./rpc-entry`, nothing else. `require.resolve("@earendil-works/pi-coding-agent")`
throws `No "exports" main defined`, and an import of a file inside the package
(`.../core/cache-stats.js`) is refused. The cache-miss, cache-warming and footer
helpers that the terminal UI uses are not exported from `.`. The package
directory under `node_modules` holds `dist/` and no `src/`. A test that compares
a copy of such a helper with pi's own function therefore builds a file URL from
the test file to `node_modules/@earendil-works/pi-coding-agent/dist/` and
imports the compiled file from there; when `dist/` is absent the comparison is
skipped, and the test reports it as skipped.

Observed 2026-12-03 in the package `package.json` and by listing the directory.
Pinned by `src/core/transcript-notices.test.ts`.

## pi-extensions packages (separate repository)

The bundled packages are consumed as installed `dist` copies through `file:`
references. Their behaviour is not readable from this repository.

### taskflow launches its hooks through `uv`

taskflow runs its vendored Python hooks with `uv run --no-project python`, and
no option changes the launcher. Tests that exercise those hooks need `uv` on
`PATH`; without it they are skipped, not failed. Read from the package source
(`hook-runner.ts`) on 2026-10-16.

### The claude-agent-sdk factory starts a model refresh that launches `claude`

The first factory call in a process asks the Claude Agent SDK for its models,
which launches the binary that `$CLAUDE_CODE_EXECUTABLE` names. Tests point the
variable at a missing file so the refresh fails at once instead of starting a
real CLI. Read from the package source (`fetchSupportedModels`) on 2026-10-16.

### A skill-fork run stops at the missing credential of the provider in `ctx.model`

With `ctx.model` naming a provider that has no credential, a forked run ends
with outcome `error` and "No API key found for <provider>." before any request
is sent. Tests rely on this so a fork never reaches a real provider, whatever
credentials the machine holds.

Pinned by `src/extensions/nested-tool-calls.bundled.test.ts`.

### taskflow reads `TASKFLOW_SWEEP_MAX` with Python `int()` and slices with the result

The vendored hook (`packages/taskflow/vendor/taskflow/hooks/session_progress_capture.py`)
reads the cap as `int(os.environ.get('TASKFLOW_SWEEP_MAX', '50'))` and falls back
to 50 on `ValueError`, so a fractional string such as `"2.5"` becomes 50. It removes
`candidates[:_SWEEP_MAX]`, oldest first: `0` removes none, and a negative value is a
negative slice that removes all but the newest stale files.
`src/config-defaults.test.ts` pins the manifest constraint of `pi.taskflow.sweepMax`
(`integer`, `minimum: 0`); the reason for it rests on this behaviour.
Read from the package source and reproduced with `uv run --no-project python`
(3.12.11) on 2026-10-31. No test pins the hook itself, so a change there goes
unnoticed here.

## pi-web-ui (separate repository)

### `<thinking-block>` sets an inline `display: block` when it connects

`ThinkingBlock.connectedCallback` in `@gigamori/pi-web-ui` assigns `this.style.display = "block"`. A stylesheet rule that hides the element with a plain `display: none` therefore loses to the inline style; the rule needs `!important` (an author `!important` declaration beats a non-important inline one), or a script has to set the style after the element connects. Known by reading `dist/components/ThinkingBlock.js`.

Pinned by `src/webview/thinking-visibility.test.ts`: the inline style is checked on the real component, and the `!important` rule is checked in `webview.css`. Not pinned: how a real WebView resolves the cascade.

### `<tool-message>` renders into its own light DOM, and a node placed after it survives re-renders of the message

`ToolMessage` in `@gigamori/pi-web-ui` renders into itself (`createRenderRoot` returns `this`) and holds the assistant message's tool call as the `toolCall` property and the paired tool result message as `result`; an assistant message lists its tool calls as plain Lit template parts without keys. A node inserted right after a `<tool-message>` therefore stays beside that element through a later tool delta, the tool result landing, a replaced `history`, another assistant message and the end of the run, and is removed together with the element when the message list drops the element. A tool renderer registered with `registerToolRenderer` receives the tool name, the arguments, the result, the streaming flag and the tool call's id (the fifth argument, `toolCall.id`), is not called again when nothing of the `<tool-message>` changed, and so is not told about calls another tool made. Read from the `pi-web-ui` source and measured in happy-dom against the installed copy on 2026-10-16; the fifth argument read from the `pi-web-ui` source on 2026-11-12. `AssistantMessage` (`src/components/Messages.ts`) also renders into itself and draws each `<tool-message>` inside the `<div>` of its own template, so a node inserted right after a `<tool-message>` is inside the `<assistant-message>`; read from the `pi-web-ui` source on 2026-12-19.

Pinned by `src/webview/nested-calls.test.ts` and `src/webview/webview-entry.nested-calls.test.ts`.

## models.dev (third-party service)

### The v2 catalog is experimental, and the fixture is an excerpt of it

`https://models.dev/experimental/v2.0/api.json` is published as experimental,
so the shape the conversion reads can change without notice. `src/models-dev-import/fixtures/catalog-excerpt.json`
is cut from the real catalog, models unedited: 10 upstreams (lmstudio, vivgrid,
chutes, powerspring, stepfun, google-vertex, kenari, umans-ai, helicone,
cloudflare-ai-gateway) and 14 models chosen to cover a loopback address, `/` in
a model id, two usable protocols with `recommended_api` not first, cost tiers, a
`max_tokens_field`, a `${` placeholder in `base_url`, a deprecated model and a
model without tool calls. A test on it shows what the conversion does with those
shapes, not that an endpoint accepts the converted entry, and not what a later
catalog contains.

Observed 2026-12-14T12:10+09:00: HTTP 200, 13,349,568 bytes, `ETag`
`W/"89e1a923d88f25e27d4d6c67d8bafb00"`, 334 upstreams. Every upstream id matched
`^[A-Za-z0-9][A-Za-z0-9._-]*$` and equalled its key. Run through the conversion,
8,112 models were kept and 20 upstreams kept none. `JSON.parse` of the body took
about 65 ms on Node v24.22.1 (3 runs); the extension host's Node was not
measured.

The server answers with the encoding the request offers (`zstd` to a client that
accepts it), so a stand-in `fetch` in a test says nothing about which encodings
the extension host's `fetch` offers.

### A temporary `ModelRuntime` does not report a provider whose `api` name pi does not know

`ModelRuntime.create({ modelsPath, authPath, modelsStorePath, refreshOnCreate: false })`
on a models.json of one provider validates that entry's schema and composition
and reports both through `getError()`. A model whose `api` is a name pi does not
know raises no error there; pi reports it when a request is sent
(`getApiProvider` inside `lazyStream`, `provider-composer.ts`). The conversion
tests therefore pin the `api` values themselves.

Read in pi `867444aa6` (`model-runtime.ts`, `provider-composer.ts`). Pinned by `src/models-dev-import/convert.test.ts`: an entry with `contextWindow: 0` and an entry with models but no `api` and `baseUrl` both give a `getError()` text, and the create call leaves the agent directory and the temporary directory empty and starts no fetch.

### The stored layer of a temporary `ModelRuntime` is applied only by a refresh

A `ModelRuntime` created with `refreshOnCreate: false` over a copy of `models-store.json` returns the models bundled with pi, not the ids pi.dev distributes. The stored layer is applied by `refresh`, so the host-side check for `openai-codex` calls `refresh({ providers: ["openai-codex"], allowNetwork: false })` after creating the runtime when a store was copied. A store entry is `{ models: [...], lastModified, checkedAt }` with `lastModified` (milliseconds) newer than pi's bundled model data, and each model carries its `provider`.

Read in pi `867444aa6` (`model-runtime.ts`, `remote-catalog-provider.ts`, `models-store.ts`). Pinned by `src/models-dev-import/codex-models.test.ts` ("counts an id that only the stored layer has"), with a store written in that format; the same test shows the id is absent without the store. A store fetched from pi.dev itself was not used.

### The openai fixture holds an own `__proto__` model

`src/models-dev-import/fixtures/openai-excerpt.json` is cut from the `openai` upstream of the v2 catalog observed 2026-12-17, models unedited except for two added entries. One has the key and `id` `__proto__` (a JSON text can hold it as an own property, and `JSON.parse`, `Object.values` and spreads keep it as one). The other is `zz-codex-new`, a made-up id that pi's `openai-codex` catalog never has, which the tests use as the model that is always new. The models are `gpt-6.3-astra`, `gpt-6-sol`, `gpt-5.6-sol`, `gpt-5.4-mini`, `zz-codex-new`, `gpt-audio-1.5` (no `responses` protocol), a healthcare model, `gpt-4.1` (deprecated), `omni-moderation-latest` (no tool calls) and `gpt-image-2.6-flare` (not chat). A test on it shows what the selection does with those shapes, not what Codex accepts, and not what a later catalog contains. The tests that load pi's real `openai-codex` catalog take the built-in id from the fixture's candidates that the catalog has (and, in the controller test, with another context window than the fixture's and other than the id that test writes to `models.json` as the existing one), and fail with a message to update the fixture when there is none. `codex-models.test.ts` asserts the fixture still holds the `__proto__` key, so the id check is not vacuous.

### pi's request code reads a Google model's `compat` first and falls back to the model ID

`usesGoogleThinkingLevel`, `requiresToolCallId` and `supportsGoogleStrictToolSampling` in `packages/ai/src/api/google-shared.ts` read `model.compat.thinkingConfig`, `compat.requiresToolCallId` and `compat.supportsStrictMode`. When a flag is missing they decide from the model ID (`packages/ai/src/api/google-model-id.ts`: `usesThinkingLevelById`, `isGemini3OrLaterById`); `requiresToolCallId` is also true for an ID that starts with `claude-` or `gpt-oss-`. A model whose ID names no version, such as `gemini-helium`, therefore gets false from all three without `compat` and true from all three with the flags the conversion writes. A versioned model such as `gemini-3.1-pro-preview` gets true from all three either way.

Read in pi `968e938` (v1.11.0; `google-shared.ts:78-81`, `:210-215`, `:501-503`) on 2026-12-26. Pinned by `src/models-dev-import/convert.test.ts`: "gives pi's request code the catalog's answers for a Gemini model without a version" and "leaves pi's answers for a versioned Gemini model as the model id gives them". Both call pi's functions from `@earendil-works/pi-ai/api/google-shared`, not a stand-in.

### pi's model `compat` schema takes the Google keys

The `compat` of a model in models.json is checked against `ProviderCompatSchema`, which includes the Google properties: `thinkingConfig` is `"level"` or `"budget"`, `requiresToolCallId` and `supportsStrictMode` are booleans. An entry that carries the flags therefore passes `ModelRuntime.create`, and `thinkingConfig: "bogus"` fails with a message that names `thinkingConfig`.

Read in pi `968e938` (`packages/ai/src/providers/compat-schema.ts:572-592` and `:710-724`; `packages/coding-agent/src/core/model-config.ts:100,150,187`) on 2026-12-26. Pinned by `src/models-dev-import/convert.test.ts`: "passes a converted Google entry that carries the compat flags" and "rejects a Google entry whose thinkingConfig is not a value pi knows (control)".

## Anthropic transport

### The history cache breakpoint sits last

Content injected by a `context` handler is re-synthesized per call and always
lands after that breakpoint, so it moves on every request and re-bills the whole
conversation. Per-turn injections have to ride the persisted message from
`before_agent_start` instead, and anything constant across turns belongs in the
cached system block.

Pinned by `src/extensions/workspace-sandbox.test.ts`.

## LLM judge behaviour

### Some models fence a JSON response despite being told not to

Sampled against pi-claude-agent-sdk / haiku: 14 of 14 responses wrapped the JSON
in a ```json fence even though the system prompt forbids it. Fence stripping is
therefore mandatory before parsing, and it is deliberately conservative — it
only strips when the entire response is exactly one fenced block.

Pinned by `src/extensions/shell-review.test.ts`.

## Test environment: vitest

### Three environment variables relocate the config and session trees

`$PI_CODING_AGENT_DIR`, `$PI_CODING_AGENT_SESSION_DIR` and `$CLAUDE_CONFIG_DIR`
are read at call time, not at import time, and not only by the SDK — the
extension's own session-list code reads `process.env` directly, so mocking the
SDK does not neutralize them. A developer machine that exports any of the three
silently sends tests down a different code path, or points them at a real
`~/.pi/agent`. `src/test-setup.ts` deletes all three, so no test sees the
machine's values. In the eval config "unset" is then the baseline for all three;
in the default suite `$PI_CODING_AGENT_DIR` gets a value of its own (next
section). Tests that need another value, or none, set or delete the variable and
put back the value they found.

### The default suite gives each test file its own agent directory

With `$PI_CODING_AGENT_DIR` unset, `getAgentDir()` is `.pi/agent` under the real
home, and product code that a test runs without pointing it elsewhere writes
there: a `ChatPanelProvider` that builds its session settings rewrites
`settings.json`, dropping `shellPath` while the VS Code setting is empty, and the
auth, model, trust and Open in Browser code create files and lock directories.
`src/test-setup-agent-dir.ts` sets the variable to a new directory under
`os.tmpdir()` before each test file and removes the directory after it. It also
fails a test file that ends with another value in the variable, because whatever
runs after that point would use the real directory.

Only `vitest.config.ts` lists that file. `vitest.eval.config.ts` does not: its
harnesses read the real `auth.json` and `models-store.json`.

`HOME` and `USERPROFILE` keep their real values. pi's
`hasTrustRequiringProjectResources` (`trust-manager.ts`) walks up from the
working directory and counts every `.agents/skills` it meets as a project
resource, except the one of the current home. On Windows `os.tmpdir()` is below
the user's home, so with the home moved, every fixture there sits under a
`~/.agents/skills` that is no longer the exception, on a machine that has one.

### A fixture under `os.tmpdir()` can have an ancestor that holds `_projects/_state`

`findStateRoot` (`src/taskflow-state.ts`) walks up through every ancestor of the
directory it is given. When the temp directory sits inside a taskflow workspace
(a tree that holds `_projects/_state`), every fixture made under `os.tmpdir()`
finds that tree as its root, so a "no ancestor holds a state directory" case
cannot be built there. The cases that need no root start from a path that does
not exist, directly below the filesystem root of `os.tmpdir()`, and assert first
that the filesystem root holds no `_projects/_state`. A case that needs a root
makes its own `_projects/_state` inside the fixture; that one is nearer than any
other.

Observed on 2026-10-29 on a machine whose scratch directory for test runs was
such a tree. A temp directory under the user profile was not measured. The
orphan cases of `src/taskflow-state.test.ts` and of the `project` tests in
`src/chat-panel-provider-browser.test.ts` follow from it; they pin only that the
filesystem root holds no `_projects/_state`.

### `*.eval.ts` is outside the default test glob

vitest's default `include` is `**/*.{test,spec}.?(c|m)[jt]s?(x)`. A file named
`*.eval.ts` is therefore never collected by a plain `vitest run`, whatever
config is loaded. That naming is the first of the two independent guards
keeping the sampling harnesses out of the offline suite; the second is their
own dedicated config, `vitest.eval.config.ts`, the only one that includes
`*.eval.ts`.

### The sampling eval harness makes real, billed API calls

`src/extensions/shell-review.eval.ts` drives the live LLM judge (Shell Review's
engine `llm`) over the network against real credentials, once per model × pattern × trial. It must never run as
part of an offline suite, and its cost scales with the corpus. It is out of
scope for the test-comment policy for the same reason: it is an instrument for
one question, not a contract the change loop re-runs.

`src/extensions/nested-agents-md.eval.ts` does the same with whole pi sessions:
each trial runs a real agent loop against a real model for up to
`NESTED_AGENTS_MD_EVAL_MAX_RESPONSES` responses (default 8), once per model ×
scenario × trial. It has no default model and fails before any call when
`NESTED_AGENTS_MD_EVAL_MODELS` is unset.

The model in a nested-agents-md trial has pi's default tools, including the real
`bash`, and the extension under test is the only extension loaded: no workspace
sandbox, permission gate or other guard stands between the model's commands and
the machine. The session's cwd is a scratch directory under the system temp
directory that holds only the fixture; that makes a stray relative path land
there but does not stop a command from reaching outside it. Running this
harness carries that exposure in addition to the bill.

Read from `runTrial` in `src/extensions/nested-agents-md-eval-shared.ts`.

`src/extensions/shell-review-decider.eval.ts`, the harness of Shell Review's
engine `decider`, is the third behind the same two guards. It bills nothing and
reads no credentials: it sends one request per corpus pattern straight to the
decider server named by `SHELL_REVIEW_DECIDER_URL` (its suite is skipped when
the variable is unset) and writes the scores to a report. What it measures is
the score of that server and its model, which an offline suite cannot supply,
and a run lasts as long as the server needs for the whole corpus. It is out of
scope for the test-comment policy for the same reason.

### A test's default time limit covers a dynamic import in the test, and a timed-out test keeps running

vitest 4.1.7 defaults to `testTimeout` 5000 ms and `hookTimeout` 10000 ms, and
`vitest.config.ts` leaves both alone. A test's limit is fixed when the test is
registered (`options.timeout ?? runner.config.testTimeout`), so an
`await import(...)` inside an `it` is paid out of that budget. A test that times
out is not stopped: its function keeps running and the runner starts the next
test of the file against the same `document`. A file that builds a shared DOM in
its first `it` therefore fails the tests after it as a cascade (52 of 54 in one
run).

`vi.setConfig({ testTimeout })` at the top level of a file changes the limit of
the tests registered after it and is undone when the file ends. It does not
change a hook's limit, which is fixed when the hook is registered
(`beforeAll(fn, timeout = hookTimeout)`), so a hook that needs more time takes
its own argument. `describe(name, { timeout }, fn)` hands its timeout to the
tests and describes inside it. A test that passes a timeout as its last argument
ignores `vi.setConfig`.

Known by reading vitest 4.1.7's `@vitest/runner` (`chunk-artifact.js`) and
`vitest` (`vi.setConfig`, `vi.resetConfig`); observed on 2026-11-18 by running
the files below with `--testTimeout=300` and `--testTimeout=1000`.

Relied on by `src/webview/webview-entry.browser-page.test.ts` and
`src/webview/scroll-container.test.ts` (the page is built in a `beforeAll` with
an explicit 30 s), by the `vi.setConfig({ testTimeout: 30_000 })` in
`src/checkpoint-manager-restore-confirm.test.ts`,
`src/checkpoint-manager-workplace.test.ts`,
`src/checkpoint-manager-repo-scope.test.ts`, `src/checkpoint-diff.test.ts`,
`src/checkpoint-manager.test.ts` and
`src/chat-panel-provider-checkpoint-diff.test.ts`, and by the `{ timeout: 30_000 }`
on the git-backed describe of `src/chat-panel-provider-addressing.test.ts`.
`src/chat-panel-provider-worktree-binding.integration.test.ts` does not rely on
it: each of its tests passes its own 30 s.

### At the default worker count the real-git test files slow each other past their limits

vitest 4.1.7 gives `vitest run` one worker fewer than the logical CPUs when
`maxWorkers` is not set (`Math.max(numCpus - 1, 1)`, with `numCpus` from
`os.availableParallelism()`): 15 on a 16-CPU machine. `vitest.config.ts` sets
`maxWorkers: 8`.

The test files that drive a real `git` (the checkpoint, worktree-binding and
shell-review integration files) start a process for every git call. At 15
workers they run side by side and all of them slow down, until a test passes its
time limit. Which test that is differs from run to run, and a test with a 30 s
limit is not exempt.

Measured on 2026-12-27 at pi-studio `216b0be` (442 files, 14,061 tests) on
Windows 11 with a Ryzen 9 7940HS (8 cores, 16 logical CPUs) and Node v24.22.1,
one `vitest run` per width:

| Workers      | Wall time | Sum of test time | Tests over 5 s | Tests over 10 s | Slowest test |
| ------------ | --------- | ---------------- | -------------- | --------------- | ------------ |
| 15 (default) | 183 s     | 1637 s           | 83             | 26              | 18.3 s       |
| 8            | 201 s     | 941 s            | 36             | 1               | 19.3 s       |
| 4            | 354 s     | 753 s            | 11             | 0               | 6.9 s        |

No test ran out of time in these three runs. At 15 workers the 58 files with
`checkpoint`, `shell-review`, `worktree` or `git` in their name took 1276 s of
the 1540 s summed over all files. Three `pnpm test` runs at 15 workers earlier
that day ended with 6, 2 and 1 tests over their time limit, each time in other
files of that group; the last of them had a 30 s limit. Eight workers lower the
load and do not remove it, and each width was measured once.

The default was read in vitest 4.1.7 (`resolveMaxWorkers` in
`dist/chunks/cli-api.*.js`), which takes `maxWorkers` from the config before it
falls back to the CPU count. Not pinned.

## Test environment: happy-dom

### There is no `Highlight` / `CSS.highlights`

The absence is real, not mocked, so a code path guarded on it exercises its
fallback for free.

Pinned by `src/webview/message-search.test.ts`.

### A `<select>` that shows nothing is reset when it is connected

A select with no selected option (`selectedIndex = -1`, shown blank) built on a
detached element becomes `selectedIndex = 0` as soon as happy-dom attaches it to
a connected parent. Setting `selectedIndex` again once the tree is attached keeps
it. The settings panel does this in `settleSelects` (`src/webview/settings-format.ts`)
after each render. How a browser treats the same sequence was not measured here.

Pinned by `src/webview/settings-model-thinking.test.ts` (a model without a saved
level shows nothing selected).

### `CSSStyleDeclaration` silently drops some `var()` values

Several properties reject a `var(--x, <fn(...)>)` value and drop it without
error, which makes a broken style indistinguishable from a correct one when read
back through the DOM. Style builders have to be asserted as plain strings.

Pinned by `src/webview/overlays.test.ts`.

### `getComputedStyle` keeps an element's first answer when only an ancestor's class changes

Once `getComputedStyle(el).display` has been read, adding a class to an ancestor
does not change what happy-dom answers for `el` afterwards, although a stylesheet
rule such as `ancestor.on el { display: none !important }` now matches; an element
that is read for the first time after the class change gets the right answer. A
test that checks a rule keyed on an ancestor class therefore reads each element
once, after the class is set, and checks the "rule is off" case in a separate
test. A browser recomputes the style. Measured on 2026-10-16.

Pinned by `src/webview/nested-calls.test.ts` (simple mode) and
`src/webview/message-search.test.ts` (Simple Mode in the search and in the stylesheet).

### An element can be considered visible while the match inside it is not

`scrollIntoView({ block: "nearest" })` is not enough to bring a match deep
inside one long block into view — the same behaviour a real browser has.
Scrolling has to be computed from the match's own position.

Pinned by `src/webview/message-search.test.ts`.

### `window.parent` is `window` itself, and a `MessageEvent` has a null `source` unless the test gives one

In the vitest happy-dom environment `window` is the global object,
`window.parent === window`, and `new MessageEvent("message", { data })` has
`source === null`. A test that needs a parent window different from `window` cannot get one from
the environment: it defines `parent` on `window` (an own, configurable
accessor), passes a second window (an `iframe`'s `contentWindow` works) as the
event's `source`, and puts the descriptor back afterwards. Measured with a
probe test (happy-dom 20.10.6) on 2026-11-01.

Not pinned: the VS Code webview-frame case of `src/webview/webview-entry.browser-page.test.ts`
defines `parent` itself, so it stays green if the environment's `parent`
changes; it depends only on `parent` being redefinable on `window`.

### `style.color` drops an `oklch(...)` value

After `el.style.color = "oklch(0.75 0.15 145)"`, `style.color` is empty and the element has no `style` attribute, while `"red"` reads back. A test cannot read the color of a node whose style was set through `style`; it can pin the title, `aria-label`, role and glyph of such a node, and a color only where it is written into an HTML string. Measured with a probe (happy-dom 20.10.6) on 2026-11-12. The real color is checked in a real VSCodium window.

Pinned by `src/webview/tabs.test.ts` (the `handleStatuses` tests assert no color) and by the color assertions on the HTML strings in `src/browser/page.test.ts`.

### Inline style values read back as written, and nothing is laid out

`style.maxWidth` returns `calc(100% - 8px)` exactly as it was set, and a
`min-width:0` reads back as `0`, not `0px`. No layout is computed (`offsetWidth`
is `0`), so a test can pin the inline style values that decide how a flex row
shrinks, but not that the row actually shrinks that way; the rendered widths are
checked in a real VSCodium window. Measured with a probe (happy-dom 20.10.6) on
2026-11-11.

Pinned by the assertion message "max-width leaves room for the 8px gap" in
`src/webview/webview-entry.test.ts`.

### happy-dom has no `inert` behaviour

happy-dom stores the `inert` attribute and does nothing with it: a click, a
focus move or a key press still reaches a control inside an inert subtree. A
test can show that the attribute is set (and removed), not that input is
refused. The real behaviour of `inert` on a panel is checked by hand in a
browser engine.

Pinned by the `inert` assertions in `src/webview/providers-panel-models-dev.test.ts`, which read the attribute and drive no input through it.

### A timer the page code started can run after the environment has removed the DOM globals

The `setTimeout` that module code calls is Node's own timer, not one happy-dom
tracks, so the window's teardown at the end of a test file does not clear it.
The environment's teardown removes `document` and the other DOM globals from
`globalThis`; a pending callback that runs after that and reads `document`
throws `ReferenceError: document is not defined`, and vitest can report it as
an unhandled error against the file that was running. So a delayed callback in
the webview modules that reads the global `document` returns when
`typeof document === "undefined"`. Observed on 2026-12-27: a CI run failed with
that error raised from the `history` handler's 200 ms timer, and a diagnostic
run on Linux recorded app timers running after the teardown with `document`
undefined. Why only some such runs report the error was not established.

Pinned by `src/webview/webview-entry.teardown-timers.test.ts`, which fakes
`setTimeout`, deletes `document` from `globalThis` (an own, configurable
property) and advances the timers; it fails if `document` stops being an own
property of `globalThis`. Not pinned: that the teardown removes the globals
while such a timer is pending; the test removes `document` itself.

## Unicode

### Whole-string and per-character case folding disagree on final sigma

`"ΑΣ".toLowerCase()` is `"ας"` — the whole-string fold applies the final-sigma
rule — while folding the same text character by character yields `"ασ"`. Unless
both sides of a comparison use the same fold, a query can fail to match the very
text it was copied from.

Pinned by `src/webview/message-search.test.ts`.

## taskflow (Claude Code side, separate repository)

### `@log` entries carry an offset-aware timestamp and a 12-char session tag

The taskflow writers (Claude Code's Python one and pi-extensions') emit
`- <YYYY-MM-DDTHH:MM:SS><Z|+HH:MM|-HH:MM> [s:<12 lowercase hex>]: <summary>`.
The reader matches only that form (`generate_kanban.py` `LOG_ENTRY_RE` is the
lockstep original), and keeps the timestamp without its offset as `date`, so
display and ordering are unaffected by the offset. A line of any other form —
no offset, or a tag that is not exactly 12 chars — is not read.

Pinned by `src/kanban/kanban-data-provider.test.ts`.

### The `@log` region is cut at marker lines, not at marker text

A task md may quote `<!-- @log:begin -->` or `<!-- @log:end -->` in a sentence or
in a log entry. Only a line that holds nothing but the comment (whitespace inside
the comment allowed, trailing spaces and `\r` allowed, indentation and trailing
text not) is a marker. The reader takes every begin..end pair in file order and
joins the bodies; a begin opens a pair unless one is open, an end closes the open
pair and is ignored otherwise. Without a complete pair it falls back to the text
after the first begin line.

The patterns use lookarounds, not the `m` flag: with `m`, JavaScript's `^` and `$`
also break at `\r`, U+2028 and U+2029, where taskflow's `log_region.py` breaks
only at `\n`, so the two would cut the same text into different lines.

`src/kanban/fixtures/log-region-cases.json` holds the same cases and expected
bodies as taskflow's `tests/fixtures/log-region-cases.json` (a value copy, not a
byte copy: the formatter re-indents it). Change both together.

Pinned by `src/kanban/log-region.test.ts` and `src/kanban/kanban-data-provider.test.ts`.

### State-directory sidecar names carry a round identity

Alongside `<uuid>.json`, the state directory holds `<uuid>.bind`,
`<uuid>.touched` and a capture sidecar whose name gained a round number
upstream (`<uuid>.capture` became `<uuid>.r<N>.capture`). A scanner must
allowlist `.json` rather than denylist known sidecars, or a rename upstream
leaks phantom sessions.

Pinned by `src/kanban/kanban-data-provider.test.ts`.
