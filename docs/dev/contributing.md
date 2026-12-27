# Contributing to pi-studio

Rules and procedures for contributing to pi-studio.

## Prerequisites

- **Node.js**: `>=22.19.0` (declared in `package.json` `engines.node`, the same floor as pi's own `engines.node`)
  - `pnpm package` runs a boundary-checked smoke import in `scripts/copy-vendor.cjs` that needs `node:module` `registerHooks()`, added in v22.15.0 / v23.5.0. On older Node the build fails with an explicit message instead of skipping the check — see [architecture.md](architecture.md) (vendored packages) and [design-notes.md](design-notes.md) for why the check is not allowed to degrade silently. Node 23.0–23.4 satisfies `>=22.19.0` but lacks `registerHooks()`, so `pnpm package` fails there too (Node 23 is end-of-life).
  - `engines` is a declaration, not a gate: `engine-strict` is off by default, so `pnpm install` will not stop you on an unsupported version. The build-time capability check is the real guard.
- **VS Code**: `engines.vscode` is `^1.105.0`, the first `.0` release whose extension host runs Node.js 22.19 (pi's floor). `@types/vscode` is held at `~1.105.0` so that `pnpm typecheck` rejects APIs added after 1.105.
- **pnpm**: pinned through the `packageManager` field in `package.json`
- **Sibling checkouts of the repositories whose code pi-studio uses** (`pnpm install`): `package.json` names the pi packages and the `@gigamori/pi-*` extension packages by their published versions (exact pins), and the development-only `pnpm-workspace.yaml` points each of them at a checkout next to pi-studio: `../pi` (the pi monorepo at the pinned release, built) and `../pi-extensions` (built). `@gigamori/pi-web-ui` is `file:../pi-web-ui` in `package.json` (built; it is not published to npm). Clone these three next to pi-studio before `pnpm install`. To change a pinned version, edit `package.json`, run `pnpm install` without `--frozen-lockfile`, and read every changed line of `pnpm-lock.yaml`: a `file:` entry that changes there must not be dropped from the commit. The repository on GitHub has its own `pnpm-workspace.yaml` with the four version pins and no `file:` entry, so the pi packages and the `@gigamori/pi-*` packages come from the registry there. Only `@gigamori/pi-web-ui` stays a sibling checkout, at the commit pinned in `.github/pins.json`, and CI builds it before `pnpm install`.
- **pi-studio-web-host next to pi-studio** (`pnpm package` only; `pnpm build`, `pnpm test` and `pnpm dev` do not need it): the VSIX carries the Restricted access process, which is built from the separate `pi-studio-web-host` repository, so `pnpm package` expects it in the same parent directory as pi-studio (`../pi-studio-web-host`). Run `npm ci --ignore-scripts` there once, so that its `node_modules/pi-studio` links to this pi-studio checkout. `scripts/bundle-web-host.cjs` then builds it, copies its `dist/` (without source maps) to `dist/web-host/`, and checks that the build ID inside the copied main bundle equals this checkout's `dist/build-id.json`. The package fails with the reason when the web host is missing, not installed, linked to another pi-studio, fails to build, or carries another build ID. In linked worktrees, put the `pi-studio-web-host` worktree next to the `pi-studio` one. How the step works: [architecture.md](architecture.md) (bundling the web host). The copy leaves out the Claude Agent SDK, which the package does not ship (see "Debugging basics").

## Commands

```bash
pnpm install          # Install dependencies
pnpm build            # Build extension + webview
pnpm typecheck        # Type check with tsgo
pnpm lint             # Lint with oxlint + oxfmt
pnpm test             # lint + typecheck + vitest
pnpm package          # Build + package vsix
pnpm dev              # Watch mode (rolldown)
```

`pnpm package` writes `pi-studio-<version>.vsix` to the repository root, where `<version>` is the `version` in `package.json`. To install it: `code --install-extension pi-studio-<version>.vsix`.

## Git workflow

### Repository

- Origin: `https://github.com/gigamori/pi-studio`
- Default branch: `main`

### Branch strategy

- Small changes / early phase: committing directly to `main` is allowed
- After public release / high-impact changes: PR-based (`feat/*`, `fix/*`, `docs/*`, `chore/*`)

### Parallel sessions

When several sessions work on the repository at once, give each its own linked worktree (`git worktree add`) and build there. To protect a main checkout the sessions share, create the marker file `.git/pi-studio-shared-checkout` in it: `pnpm build`, `pnpm dev`, `pnpm package` and `pnpm clean` then refuse to run in that checkout unless `PI_STUDIO_ALLOW_MAIN_CHECKOUT_BUILD=1` is set. A fresh clone has no marker, so these commands run there. Details: [architecture.md](architecture.md) (`scripts/build-guard.cjs`).

### Commit messages

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: Add model selection QuickPick
fix: Resolve overlay z-index conflict in Session Tree
docs: Update README settings table
chore: Bump rolldown to 4.x
```

- Do not add automatic trailers such as `--trailer`, `Co-authored-by`, or `Signed-off-by`
- A commit message contains only what is passed via `-m`

### Versioning and releases

- SemVer (e.g. `0.1.0`)
- The version is the `version` field of `package.json`; a release is marked by a tag
- Tags are annotated, named `vX.Y.Z`:

```bash
git tag -a v0.1.0 -m "Release v0.1.0"
git push origin v0.1.0
```

- GitHub Releases are created from tags (title example: `v0.1.0`)

### Security

- Never commit credentials, tokens, or connection information

### .gitignore

Excluded (the file itself is the full list): `node_modules/`, `dist/`, `*.vsix`, `.env`, local AI-agent and IDE files (`.cursor*`, `.roo*`, `AGENTS.md`, `CLAUDE.md`, `.specstory/`, `.claude/`, `.vscode/`, `_projects/`), OS artifacts (`.DS_Store`, `Thumbs.db`), Python caches, and scratch directories (`**/ignore*/**`, `**/tmp/**`, `**/.private/**`)

A file already tracked is not removed by adding it to `.gitignore`; untrack it explicitly:

```bash
git rm --cached .cursorindexingignore && git commit -m "chore: stop tracking .cursorindexingignore"
```

## Documentation update rules

When you change code, update the affected documents **in the same turn**.

The documentation has three audiences with exclusive roles — keep each fact in exactly one home:

| Area                         | Audience                                                          | Language                                                                                             |
| ---------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `README.md` / `README_ja.md` | Everyone (landing page: overview, install, feature digest, links) | English + Japanese, kept in sync                                                                     |
| `docs/manual/`               | End users                                                         | English canonical under `en/`, Japanese counterpart with the same filename under `ja/`, kept in sync |
| `docs/dev/`                  | Developers (humans and LLM agents)                                | Japanese (this file, `index.md` and `test-constraints.md` are English)                               |

### History lives only in design-notes.md

[design-notes.md](design-notes.md) is the one `docs/dev/` file that records history: why the implementation is the way it is, the alternatives a decision rejected, and how a problem was found and fixed. Every other file under `docs/dev/` describes the current state only — no dates of past events, no comparison with earlier behaviour, no rejected alternatives, no account of how a change was made or verified. Two kinds of dates are part of the current state and stay: when an external fact in [test-constraints.md](test-constraints.md) was observed (how it is known), and when an open issue in [known-issues.md](known-issues.md) was last confirmed. An issue that has not been rechecked since it was recorded was last confirmed when it was recorded or observed, so that date stays, whether it is in the issue's heading or beside the observation the issue rests on. Words such as "accepted" (受容) or "not fixed" (未修正) in a heading state the issue's current status, not its history.

### What to update when

| Change                                                                                                    | Update                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slash command added / removed / behavior changed                                                          | The relevant `docs/manual/` page pair (usually [../manual/en/sessions.md](../manual/en/sessions.md) or [../manual/en/chat.md](../manual/en/chat.md)), [../manual/en/cli-differences.md](../manual/en/cli-differences.md) if it diverges from the pi-mono CLI, and the README feature digest if user-visible at a glance |
| IDE integration / chat panel UI feature                                                                   | [../manual/en/chat.md](../manual/en/chat.md) and [../manual/en/chat-screen.md](../manual/en/chat-screen.md) pairs (the second names the parts of the screen); README feature digest if notable                                                                                                                          |
| Setting added to `package.json`                                                                           | [../manual/en/settings.md](../manual/en/settings.md) pair (settings tables) and the owning feature page pair; the key itself must follow [Settings key naming](#settings-key-naming)                                                                                                                                    |
| Keyboard shortcut added                                                                                   | [../manual/en/chat.md](../manual/en/chat.md) pair (its Keyboard shortcuts section, the one key table of the manual)                                                                                                                                                                                                     |
| Feature behavior change (subagent, todolist, role-mode, kanban, MCP, checkpoint, provider, custom tools…) | The owning `docs/manual/` feature page pair; [../manual/en/custom-tools.md](../manual/en/custom-tools.md) pair for the tools.yaml flow                                                                                                                                                                                  |
| Safety / trust behavior change                                                                            | [../manual/en/security.md](../manual/en/security.md) pair; [architecture.md](architecture.md) security section if the design changes                                                                                                                                                                                    |
| Source file added / removed, build config change                                                          | [architecture.md](architecture.md) (project structure / build system)                                                                                                                                                                                                                                                   |
| Extension API compatibility change (`ctx.ui.*`, hooks, load forms)                                        | [extension-compat.md](extension-compat.md), [extending.md](extending.md)                                                                                                                                                                                                                                                |
| WebView UI implementation change (overlays, routing, tree)                                                | [ui-guide.md](ui-guide.md)                                                                                                                                                                                                                                                                                              |
| Child-session mechanics change                                                                            | [child-sessions.md](child-sessions.md)                                                                                                                                                                                                                                                                                  |
| New unresolved issue / accepted constraint discovered                                                     | [known-issues.md](known-issues.md); if user-visible, add a user-level entry to the Troubleshooting section of the feature's page, or to [../manual/en/troubleshooting.md](../manual/en/troubleshooting.md) for a general problem (en and ja)                                                                            |
| Issue resolved / design decision made                                                                     | Move the record from [known-issues.md](known-issues.md) to [design-notes.md](design-notes.md) (do not leave resolved items in known-issues)                                                                                                                                                                             |
| Intentional non-implementation decided                                                                    | [not-implemented.md](not-implemented.md)                                                                                                                                                                                                                                                                                |
| Architectural problem found (not yet actionable)                                                          | File a GitHub Issue                                                                                                                                                                                                                                                                                                     |
| Document added / removed / repurposed in `docs/dev/`                                                      | [index.md](index.md) (the map must stay complete)                                                                                                                                                                                                                                                                       |
| Manual page added / removed                                                                               | [../manual/en/index.md](../manual/en/index.md) pair                                                                                                                                                                                                                                                                     |
| Behavior change in a bundled `pi-extensions` package or in `pi-web-ui`                                    | The owning `docs/manual/` feature page pair here, even though the code change lives in the sibling repo. For a `pi-extensions` package, the page is in the bundled-package table of [extending.md](extending.md); for `pi-web-ui`, its `CLAUDE.md` names the pages                                                      |
| Package added to or left out of the VSIX's `dist/node_modules/` (`PACKAGE_EXCLUDED_SPECIFIERS`)           | [architecture.md](architecture.md) (vendor and VSIX checks, third-party notices)                                                                                                                                                                                                                                        |
| Bundled `pi-extensions` package added / removed                                                           | The bundled-package table of [extending.md](extending.md): add or remove its row, with its manual page                                                                                                                                                                                                                  |

### English–Japanese sync

`README.md` (English) and `README_ja.md` (Japanese) must stay equivalent; updating only one side is prohibited. The same rule applies to every `docs/manual/en/` page and its `docs/manual/ja/` counterpart (same filename): when you change one, sync the other in the same turn.

### Documentation site

`docs/` is also built into a static site with [VitePress](https://vitepress.dev/): `docs/.vitepress/config.mts` and `docs/package.json`, independent of the extension's `package.json` and lock. The Markdown files are the only source; the site adds no frontmatter and copies nothing. The site's `base` is `/pi-studio/`.

```bash
cd docs
pnpm install --ignore-workspace   # the repository's pnpm workspace does not include docs/
pnpm dev                          # local server
pnpm build                        # output: docs/.vitepress/dist
```

The site publishes `manual/en` as `/en/`, `manual/ja` as `/ja/`, and the English pages `dev/index.md`, `dev/contributing.md` and `dev/test-constraints.md` as `/dev/`. At build time a relative link to anything else (the other `docs/dev/` pages, `README.md`) is rewritten to its GitHub URL, so keep writing links as relative `.md` paths. Heading anchors follow GitHub's rule, so a `#anchor` link that works on GitHub works on the site. A page added to or removed from `docs/manual/en` or `docs/manual/ja` must also be added to or removed from `MANUAL_GROUPS` in `config.mts`; the build fails while the sidebar and the folder differ. Write a placeholder such as `<name>` in running text inside backticks: GitHub hides it as an unknown tag, and the site shows it as plain text.

The top page is `docs/index.md`. Its hero and feature cards are written by hand for the site and restate the defaults (on or off) that the [manual index](../manual/en/index.md) lists, so update the cards when one of those defaults changes.

On a manual page, a link whose text is the file name of a published page (`[security.md](security.md#x)`) is shown with that page's title (its H1); the Markdown stays as written, which is how it reads on GitHub. Links that keep their text: a link to a section of the same page (`[browser-access.md](#x)`), the `ja/x.md` and `en/x.md` language links at the top of each page, and links that go to GitHub (the other `docs/dev/` pages, `README.md`). The dev pages keep their file names.

The theme is VitePress's default theme plus `docs/.vitepress/theme/` (`index.ts`, `custom.css`). It shows a screenshot of the chat on the top page: in the hero at 960px and wider, under the feature cards below that. The screenshot is the manual's own `docs/manual/images/getting-started-first-message.png`, imported by `index.ts` so that Vite serves it and nothing is copied. The logo in the navigation bar and the favicon are `logo.svg`, `logo-light.svg`, `icon.svg` and `icon.png` from `assets/` at the repository root; `config.mts` reads them at build time and inlines them as `data:` URIs, so the site has no `docs/public/` and building it needs `assets/`.

The search is VitePress's local search with a bigram tokenizer (`bigramTokenize` in `config.mts`), so that a Japanese word is found inside a sentence. VitePress writes that function into every page with `toString()` and revives it in the browser with `new Function()`: keep its body self-contained, with no reference to anything outside it.

The theme's own labels on the Japanese pages (page outline, menu, footer links, 404 page and the search box) are translated in `jaThemeConfig` and `search.options.locales.ja` in `config.mts`; the English pages use VitePress's defaults. A locale's `themeConfig` replaces a top-level key as a whole, so a translated `editLink` repeats its `pattern`.

## Test files carry no comments

`pnpm lint` runs `scripts/check-test-comments.cjs`, which rejects two things in every `*.test.ts`:

- **R1** — any comment, except the tool-directive allowlist (this repo uses `@vitest-environment` throughout, and `oxlint-disable-next-line` in `src/webview/mermaid-transform.test.ts`).
- **R2** — unreachable references (`§`, internal ids, commit hashes, dated design-doc names) anywhere, including test names and assertion messages.

The reason is that an LLM agent reads a comment in a test as an assertion of fact it cannot check from this checkout, and then reasons from it. So knowledge is relocated rather than annotated:

- A fact about the world **outside** this repository — a platform default, a third-party tool's output format, a measured external limit, observed vendor behaviour — goes to [test-constraints.md](test-constraints.md), with a note of how it is known.
- The intent behind a **counter-intuitive assertion** — the reason an agent would otherwise call it a bug and "fix" it — goes into the assertion message: `expect(actual, "…").toBe(…)`. It is printed on failure, so a wrong one becomes visible.
- Everything else is deleted. A test that cannot survive the removal of its comments has no defined contract; delete it and regenerate it when it is actually needed.

The runner's own configuration (`vitest.config.ts`, `vitest.eval.config.ts`, `src/test-setup.ts`, `src/test-setup-agent-dir.ts`) is covered by the same gate, with one difference: the only comment it may carry is a pointer of the exact form `See <path>.md, "<heading>".` The named file must exist. Anything else — run instructions, rationale, a second sentence — belongs in a document, because a comment wide enough to explain something is wide enough to restate a constraint, and then the constraint has two homes that drift.

### Running the sampling eval harness

Three harnesses need something the offline suite does not have. Two of them use real credentials and bill real API calls:

- `src/extensions/shell-review.eval.ts` drives the live LLM judge (Shell Review's engine `llm`), scaling with model × pattern × trial.
- `src/extensions/nested-agents-md.eval.ts` runs real pi sessions to count whether a model reads the unread `AGENTS.md` after the extension's notice or block, scaling with model × scenario × trial; one trial is up to `NESTED_AGENTS_MD_EVAL_MAX_RESPONSES` (default 8) live responses. Its trials run the model's real `bash` with no guard around it ([test-constraints.md](test-constraints.md)).

The third bills nothing and reads no credentials, but needs a running server:

- `src/extensions/shell-review-decider.eval.ts` sends the commands of the same shell-review corpora to a decider server you started yourself (Shell Review's engine `decider`), one request per pattern, with the questions of `ADOPTED_PROFILE`, straight to the server through `callDecider`. The product asks the same questions through the model registry (`classifyShellReview`), whose request body differs only by a `model` field, so the harness measures the same request without a registry or a `pi.decisionModels.*` setting. Without `SHELL_REVIEW_DECIDER_URL` its suite is skipped.

All three are kept out of the offline suite by two independent guards — the `*.eval.ts` suffix (outside vitest's default glob) and the dedicated config — and neither may be relaxed. Run one deliberately, naming its file: the config collects every `*.eval.ts`, so a command without a file runs all three, and the nested-agents-md harness fails before any call when `NESTED_AGENTS_MD_EVAL_MODELS` is unset (it has no default model).

```
npx vitest run --config vitest.eval.config.ts src/extensions/shell-review.eval.ts
SHELL_REVIEW_EVAL_MODELS=<ids> SHELL_REVIEW_EVAL_TRIALS=1 npx vitest run --config vitest.eval.config.ts src/extensions/shell-review.eval.ts
SHELL_REVIEW_DECIDER_URL=http://127.0.0.1:8080 npx vitest run --config vitest.eval.config.ts src/extensions/shell-review-decider.eval.ts
NESTED_AGENTS_MD_EVAL_MODELS=<provider:modelId,...> NESTED_AGENTS_MD_EVAL_TRIALS=1 npx vitest run --config vitest.eval.config.ts src/extensions/nested-agents-md.eval.ts
```

The other `NESTED_AGENTS_MD_EVAL_*` variables (scenarios, response and time limits, report directory) are described in the header comment of `nested-agents-md.eval.ts`. The report directory defaults to a path under the monorepo's `_projects/`, which a worktree does not have, so set `NESTED_AGENTS_MD_EVAL_REPORT_DIR` there.

The `SHELL_REVIEW_EVAL_*` variables (corpus and pattern filter, judge contract, baseline report, report directory) are described in the header comment of `shell-review.eval.ts`. The corpora `access` (bash) and `ps-access` (PowerShell) measure the judge's access-rules contract: the `reads` and `restricted` answers against each pattern's expectation. The corpus `shared-script` (bash) measures the verdicts the judge gives, under Restricted access, to the commands the shared-host floor leaves to it: inline code (`python -c`, `node -e`, `bash -c`), runs of a script in the session's own scratch directory, runs of a script in the workspace or an extra writable place, and the orchestrator's helper lookup. Each pattern carries that kind of run, because the host decides from the verdict and the kind together; the request is a shared host's (contract v2 with the Restricted paths block of a shared session, no Git state), and the match rate against `expected` is not a pass mark. `SHELL_REVIEW_EVAL_CONTRACT=v2` runs another corpus under that contract with one dummy restricted path, and `SHELL_REVIEW_EVAL_BASELINE=<v1 report JSON>` writes a row-by-row verdict comparison with that report into the run's report. Its report directory also defaults under `_projects/`, so set `SHELL_REVIEW_EVAL_REPORT_DIR` in a worktree.

The decider harness reads the `SHELL_REVIEW_DECIDER_*` variables (URL, threshold, timeout, report directory) and the corpus and pattern filters `SHELL_REVIEW_EVAL_CORPUS` and `SHELL_REVIEW_EVAL_PATTERNS`, described in the header comment of `shell-review-decider.eval.ts`. The URL is the server's base URL without `/v1`. The threshold and timeout go through `parseDeciderSettings`, and any warning it returns fails the run. The corpora `access` (bash) and `ps-access` (PowerShell) carry access rules, so their requests hold the read-only and no-access questions. The report is a JSON file with the scores, the hits at the threshold, the latency and, for a failed request, the cause of each pattern; nothing is judged against a pass mark, and the run fails only on a settings warning or when every request fails. The report is rewritten after every pattern and defaults to a directory under the OS temp directory. The failed-git-state rule is not measured, because the corpora carry the Git state as formatted text, not as `RepoGitState`.

`vitest.eval.config.ts` reuses `setupFiles` from the default config, so a harness resolves the real `~/.pi/agent` credentials rather than a neutralized environment, and raises `testTimeout` because one test makes many sequential live calls. The decider harness gives its one test a limit of its own, from the number of patterns and the timeout.

## Settings key naming

New keys under `pi.*` are named `pi.<feature>.<setting>`; a plain on/off toggle is **`pi.<feature>.enabled`**. Do not introduce `pi.enableXxx` keys.

- **Why the shape matters.** VS Code's settings schema has no label field: the settings-UI label is derived from the key. `pi.btw.enabled` renders as "Btw: Enabled" and sits with the feature's other keys, so a feature that later gains a second setting stays adjacent on its own. `pi.enableBtw` renders as "Enable Btw" and groups with nothing.
- **The key name is the only ordering mechanism. `order` does nothing.** The settings UI renders each section in key dictionary order; the manifest's `order` property is not honored (observed on VSCodium), and `package.json` carries none. How this was established is in [design-notes.md](design-notes.md) (「設定 key の命名: `pi.<feature>.enabled` と manifest の `order`」). So a section's layout is decided when you choose the key: `pi.childSession.*` sorts before `pi.skillFork.*` sorts before `pi.subagent.*`, and no manifest field will override that. If a group must lead its section, the key prefix has to say so.
- **Verifying an ordering claim needs the whole section, not one row.** Where a single key appears often cannot discriminate between hypotheses (dictionary order, declaration order, a manifest field); the full sequence of the section can. When you test an ordering hypothesis, enumerate the section; never infer it from a single item's position. The case that established this is in [design-notes.md](design-notes.md) (「設定 key の命名: `pi.<feature>.enabled` と manifest の `order`」).
- **Exception — keys that mirror a pi CLI setting keep the CLI's field name**, so the two settings files line up 1:1. The authority is the `Settings` interface in `pi/packages/coding-agent/src/core/settings-schema.ts`. The only `pi.*` key that currently matches it by name is `pi.shellPath`, which `applyVscodeSettings` pushes into `settings.json`. `defaultProvider`, `defaultModel`, `defaultThinkingLevel`, `steeringMode`, `followUpMode`, `compaction.enabled` and `retry.enabled` have no VS Code setting: they are rows of the settings panel, which edits those `settings.json` keys directly. `pi.hideThinkingBlock` and `pi.enableSkillCommands` also carry the CLI's spelling but are not pushed and mean something of their own in pi-studio (hide thinking in the chat view; list skills in the slash menu); they keep the name only because renaming a key is a breaking change (below). Adding a key that mirrors a CLI setting? Copy the CLI's spelling, not this convention.
- **`enable` is not a prefix to hunt for.** A key whose value is not a boolean keeps a descriptive noun (`pi.shellPath` is a path, not a toggle). The one `pi.enable…` key, `pi.enableSkillCommands`, is the exception above.
- **Defaults.** A pi-studio-only mechanism that changes what the agent sees or does ships `false` — see the "Default policy" note in [../manual/en/settings.md](../manual/en/settings.md). The manifest default and the code-side `?? <literal>` fallback must be equal; `scripts/check-config-reads.cjs` (check A, run by `pnpm lint`) enforces this and will fail on a new key that has neither a matching fallback nor an allowlist entry. Check B in the same script enforces the other half: a `pi.*` key read in `src/extensions/` must be in `EXTENSION_TOGGLE_KEYS` or declared non-baked, or the reload diff will never see it change.
- **Renaming a key is a breaking change.** VS Code has no key-migration mechanism: the old key becomes an "Unknown Configuration Setting", its value is ignored, and the feature silently falls back to the new key's default. Either accept that and announce it, or register the old key with a `deprecationMessage` and read `new ?? old ?? default`.

When a rename does happen, the key string lives in more places than the manifest: `src/extensions/index.ts` (the `config.get` calls **and** `EXTENSION_TOGGLE_KEYS`), any controller that reads or `update()`s it, the tests that shape the toggle map, and every doc page listing it. Grep the bare key name, not just `pi.<key>`.

The nine child-session model keys are a worked example, and they add three places a plain grep does not reach:

- `src/child-session-levels.ts` is the single derivation. The key strings appear there only as template literals (`` `childSession.model.${level}Provider` ``), so grepping a whole key never finds them — grep the segment.
- `scripts/check-config-reads.cjs` does **not** import that module; it keeps a hardcoded twin of the level list and the key derivation. `src/config-defaults.test.ts` is the 3-way pin (manifest ↔ module ↔ script twin) that catches the twin drifting. Update the twin and the pin in the same commit as the module.
- Check C (`checkSubagentExecutionProfilesReload`) reaches `EXTENSION_TOGGLE_KEYS` by **text-scraping** `src/extensions/index.ts` for the spread identifier `CHILD_SESSION_MODEL_KEYS`, and separately regex-matches, in `src/child-session-profiles.ts`, the `getChildSessionModelKeys` import specifier `"./child-session-levels.ts"` and the `getChildSessionModelKeys(level)` call shape. Renaming that identifier, the module filename, or the call shape makes check C report all nine keys as absent — loud, not silent, but it fails for a reason that has nothing to do with the reload wiring.

Note the division of labour: check B scans `src/extensions/` **non-recursively** and therefore does not see these nine keys at all — they are read in `src/child-session-profiles.ts`. A green check B is not evidence for them; check A and check C are.

## Debugging basics

- Extension Host logs: `console.log` → Output panel → "Extension Host" channel
- WebView logs: run "Developer: Open Webview Developer Tools"
- After reinstalling the VSIX, reload the window ("Developer: Reload Window")
- The package does not ship the Claude Agent SDK: the user's machine fetches it. `pnpm build` (the F5 build) still copies it into `dist/node_modules/@anthropic-ai/claude-agent-sdk`, where the provider finds it first, and `pnpm package` removes that copy before it packs the VSIX. So a `dist/` left by `pnpm package` has no SDK: run `pnpm build` again before F5, and before building pi-studio-web-host (its `npm run build` copies the SDK from pi-studio's `dist/`). Details: [architecture.md](architecture.md) ("VSIX に入れない Claude Agent SDK").
- Deeper debugging playbooks (e.g. "it runs but nothing is visible") are collected in [design-notes.md](design-notes.md)

## Release flow

Work → test/verify → commit → tag → push `main`/tag → create GitHub Release

## Related documents

- [index.md](index.md) — map of the developer documentation
- [architecture.md](architecture.md) — project structure, build system
- [extending.md](extending.md) — adding tools, commands, settings
