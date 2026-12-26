# Custom Tools — Register Any Script or Binary as an LLM Tool

> 日本語版: [ja/custom-tools.md](../ja/custom-tools.md)

Pi Studio can call **any user script or executable** as a tool from chat. Write a Python script (or Bash, Node, Go binary, etc.), list it in a `tools.yaml` (write the file by hand, or build it from YAML frontmatter in your scripts with the `register-pi-tools` skill from a separate repository), turn on the `pi.userDefinedTools.enabled` setting (the dispatcher that reads `tools.yaml` ships with Pi Studio, so there is nothing to install), and the LLM can invoke your script directly via `tool_use`.

This document is for users who want to extend Pi Studio with custom tools without modifying its TypeScript source. If you want to embed a tool deeply into the Pi Studio extension itself, see [`tool-template.md`](../../dev/tool-template.md) instead.

**The shortest route.** Write a `tools.yaml` by hand ([Step 3](#step-3--build-toolsyaml), Option C), set `pi.userDefinedTools.enabled` to `true` ([Step 4](#step-4--enable-the-feature)), run `/reload`, and ask the model to use the tool ([Step 5](#step-5--use-it)). Steps 1 and 2 and Options A and B are for scripts whose `tools.yaml` is built by the `register-pi-tools` skill.

## Why two paths?

| Path                                             | When to use                                                                                                                                 | Effort |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| **Custom Tools (this doc)**                      | You want to call a script / binary you already have. No TypeScript build, no VSIX rebuild.                                                  | Low    |
| [`tool-template.md`](../../dev/tool-template.md) | You need rich integration: streaming progress, custom UI rendering, full `ExtensionContext` access, deep coupling with Pi Studio internals. | High   |

Both paths produce the same `request.tools[]` shape from the model's point of view, whichever provider you use. The difference is who packages the tool: the dispatcher (Custom Tools) versus Pi Studio's TypeScript bundle (Template).

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  Your machine                                                   │
│                                                                 │
│  ┌──────────────┐   ┌─────────────────┐   ┌──────────────────┐  │
│  │ user script  │ → │ tools.yaml      │ → │ tools-yaml-      │  │
│  │ + frontmatter│   │ (built once)    │   │ dispatcher       │  │
│  └──────────────┘   └─────────────────┘   └────────┬─────────┘  │
│                                                    │            │
│                              registerTool()        │            │
│                                                    ▼            │
│                                       ┌────────────────────┐    │
│                                       │ pi-studio session  │    │
│                                       └────────┬───────────┘    │
└────────────────────────────────────────────────┼────────────────┘
                                                 │ tool_use
                                                 ▼
                                       ┌────────────────────┐
                                       │ model provider API │
                                       └────────────────────┘
```

Components:

- **User script** — anything you can spawn from a shell. Python is shown in examples; Bash, Node, Go binaries, etc. work the same.
- **Frontmatter** — a YAML block at the top of the script that declares `name`, `description`, and an `args` JSON Schema. Read by the build step; not parsed at runtime by your script.
- **`tools.yaml`** — the registry, [built by the `register-pi-tools` skill or written by hand](#step-3--build-toolsyaml). One entry per script, holding `name` / `description` / `input_schema` / `command`.
- **`tools-yaml-dispatcher`** — a tiny pi extension (in [`pi-extensions/tools-yaml-dispatcher/`](https://github.com/gigamori/pi-extensions/blob/main/packages/tools-yaml-dispatcher/README.md)) **bundled into Pi Studio** and gated by the `pi.userDefinedTools.enabled` setting (default: off). When enabled, on Pi Studio startup it reads `tools.yaml` and calls `pi.registerTool()` once per enabled entry. When the LLM emits `tool_use` for that name, the dispatcher spawns `entry.command`, pipes the LLM's JSON params to stdin, and returns stdout as the tool result.
- **Pi Studio session** — your normal chat panel. Once the feature is enabled and `tools.yaml` is loaded, the new tools appear in the LLM's tool list automatically.

## Prerequisites

- Pi Studio installed (this extension). The dispatcher itself ships bundled with Pi Studio, gated by the `pi.userDefinedTools.enabled` setting (default: off) — no `pi` CLI and no separate install step is needed.
- A runtime for whatever your scripts are written in (e.g. `uv` for Python via `uv run`, Node, `go run`, etc.).
- Only for building `tools.yaml` with the `register-pi-tools` skill: `uv`, and a clone of [gigamori/ai-agent-toolkit](https://github.com/gigamori/ai-agent-toolkit), the repository that holds the skill (see [Step 3](#step-3--build-toolsyaml)). Pi Studio does not include the skill or the `_tool` helper. A `tools.yaml` that you write by hand needs neither.

## End-to-end setup

### Step 1 — Write your script

Place your script anywhere. Example: `~/scripts/word_count.py`

```python
#!/usr/bin/env python3
import sys
from _tool import args  # provided by register-pi-tools

a = args()
text = a["text"]
print(len(text.split()))
```

The `_tool` helper is the file `skills/register-pi-tools/scripts/_tool.py` of the [ai-agent-toolkit](https://github.com/gigamori/ai-agent-toolkit) repository. Pi Studio does not include it: copy it next to your script, so that `from _tool import args` finds it. It reads the JSON arriving on stdin, validates it against your frontmatter schema, exposes it as a `dict`, and provides a `--help` mode derived from the same schema. You do not need to write argparse code.

You can do without `_tool` and without frontmatter: the dispatcher only starts your command and writes the arguments as JSON to its stdin, so any program that reads JSON from stdin and prints its answer to stdout works ([Option C](#step-3--build-toolsyaml) below writes the registry by hand).

### Step 2 — Add frontmatter

Right after the shebang, add a YAML frontmatter block. This is the **single source of truth** for your tool's name, description, and parameter schema.

```python
#!/usr/bin/env python3
# ---
# name: word_count
# description: Count whitespace-separated words in a string.
# args:
#   type: object
#   required: [text]
#   properties:
#     text:
#       type: string
#       description: The text to count words in.
# ---
import sys
from _tool import args

a = args()
text = a["text"]
print(len(text.split()))
```

Constraints:

- `name` must match `^[a-zA-Z0-9_-]{1,64}$` (the tool-name rule of the model APIs). Underscores and hyphens are fine; spaces, slashes, and dots are not.
- `description` should be one short line (~60 chars). Wrap it in double quotes if it contains `:` or `{}`.
- `args` is verbatim JSON Schema. Use `type: object` with `properties` and `required`. Empty schema is OK for no-args scripts: `args: { type: object, properties: {} }`.

For the full argparse → frontmatter mapping reference, see the [`register-pi-tools` skill](https://github.com/gigamori/ai-agent-toolkit/blob/main/skills/register-pi-tools/SKILL.md) and its [user guide](https://github.com/gigamori/ai-agent-toolkit/blob/main/docs/skills/register-pi-tools/USER_GUIDE.md) in the ai-agent-toolkit repository.

### Step 3 — Build `tools.yaml`

Three ways. The `register-pi-tools` skill of Options A and B is not part of Pi Studio. It lives in the separate repository [gigamori/ai-agent-toolkit](https://github.com/gigamori/ai-agent-toolkit), in the folder `skills/register-pi-tools`. Clone the repository once (`git clone https://github.com/gigamori/ai-agent-toolkit.git`); below, `<toolkit>` is that clone.

**Option A (recommended): use the `register-pi-tools` skill in a Pi Studio chat.**

Copy (or symlink) the folder `<toolkit>/skills/register-pi-tools` into pi's user skills folder, `<agent dir>/skills/`, which is `~/.pi/agent/skills/` unless `PI_CODING_AGENT_DIR` moves the agent dir. This is the copy-or-symlink step that the repository's README shows for other agents' skill folders. Then open a chat and prompt:

> Use the register-pi-tools skill to register the Python scripts under `~/scripts/` to `~/.pi/agent/tools.yaml`.

The skill walks the directory, validates each script's frontmatter, runs `--help` on each to verify it boots, auto-detects third-party imports via AST analysis, and writes the registry. It will halt on any constraint violation (e.g. invalid `name` regex) so you can fix the source.

**Option B: run the build script directly.**

```bash
uv run --with pyyaml python <toolkit>/skills/register-pi-tools/scripts/build_tools_yaml.py \
  --input-dir ~/scripts/ --output-path ~/.pi/agent/tools.yaml
```

Output looks like:

```
Wrote 5 tools to /home/user/.pi/agent/tools.yaml (skipped 0)
```

Inspect `~/.pi/agent/tools.yaml`. Each entry has:

```yaml
- name: word_count
  description: Count whitespace-separated words in a string.
  input_schema:
    type: object
    required: [text]
    properties:
      text:
        type: string
        description: The text to count words in.
  command: uv run python /home/user/scripts/word_count.py
```

The `command` field is auto-generated as `uv run [--with <pkg> ...] python <abs_path>`. Override it with a frontmatter `command:` field if you need a different runtime (Node, Go binary, custom Python with pinned deps, etc.).

**Option C: write `tools.yaml` by hand.** The dispatcher only needs a YAML list; it does not care how the file was made. Each entry needs `name` and `command`; `description`, `input_schema` (a JSON Schema; the default is an empty object) and `enabled` are optional. The dispatcher starts `command` in a shell and writes the arguments as JSON to its stdin, so the script needs no `_tool` helper and no frontmatter:

```yaml
- name: word_count
  description: Count whitespace-separated words in a string.
  input_schema:
    type: object
    required: [text]
    properties:
      text: { type: string, description: The text to count words in. }
  command: python /home/user/scripts/word_count_stdin.py
```

with `/home/user/scripts/word_count_stdin.py` reading the JSON itself (use an absolute path in `command`, as the build does):

```python
import json, sys

text = json.load(sys.stdin)["text"]
print(len(text.split()))
```

Save the registry as `~/.pi/agent/tools.yaml` (or `<workspace>/.pi/tools.yaml`, see [below](#toolsyaml-resolution-order)). The skill's build overwrites the file it writes to, so do not point the build at a file you keep by hand.

### Step 4 — Enable the feature

The `tools-yaml-dispatcher` is **bundled into Pi Studio** — no separate `pi install` is needed. It is gated by a single setting, **`pi.userDefinedTools.enabled`** (default: off — the plain `pi` CLI has no `tools.yaml` mechanism, so registering these tools would change the agent's tool set relative to it). While on, Pi Studio loads the dispatcher, which reads the resolved `tools.yaml` and registers each enabled entry.

If it is off (or you want to confirm it's on):

- Open **Settings** → search `pi.userDefinedTools.enabled`, or
- Run **`/tools`** in the chat panel — if the feature is disabled the panel shows a warning banner with an **Enable** button.

### Step 5 — Use it

Once `tools.yaml` exists and the feature is on, run **`/reload`** in the chat panel (or reload the window) so the dispatcher re-reads the file.

Open the Pi Studio chat panel and ask the LLM to use your tool:

> Use word_count to count words in "hello world from Pi Studio".

The LLM should emit `tool_use` for `word_count`, the dispatcher will spawn `uv run python ~/scripts/word_count.py` with `{"text":"hello world from pi-studio"}` piped to stdin, and the result (`4`) appears in the chat. The call shows as a tool card named `word_count`.

## Enabling and disabling tools

![The Tools panel (`/tools`): the tools.yaml path, the Enable warning while user-defined tools are off, one checkbox per tool, and Apply / Cancel](../images/custom-tools-panel.png)

You can enable or disable individual tools from `tools.yaml` without editing the file manually, by using the **Tools panel** in Pi Studio.

### Open the Tools panel

Two ways:

- **Slash command**: type `/tools` in the chat input and press Enter.
- **VS Code Command Palette**: run `Pi: Manage Tools`.

Both are always available, also while `pi.userDefinedTools.enabled` is off (the panel then shows the warning described in the note at the end of this section).

The panel shows a checkbox for every tool in your `tools.yaml`. The file path and scope (project / global) are shown at the top.

### Disable a tool

Uncheck its checkbox, then click **Apply**. Pi Studio writes `enabled: false` to the entry in `tools.yaml` and reloads the session. The tool is no longer visible to the LLM.

### Re-enable a tool

Check its checkbox, then click **Apply**. Pi Studio removes the `enabled: false` field (the default is "on"; absence means enabled) and reloads.

### Apply is batch

All checkbox changes are committed in a single click. Click **Cancel** to discard pending changes without writing.

### Manual editing

You can also set `enabled: false` directly in `tools.yaml`:

```yaml
- name: word_count
  description: Count whitespace-separated words in a string.
  input_schema: { type: object, properties: { text: { type: string } } }
  command: uv run python ~/scripts/word_count.py
  enabled: false
```

Absent `enabled` (or `enabled: true`) means the tool is active. Run `/reload` after manual edits.

> **Note**: The Tools panel requires the user-defined-tools feature (`pi.userDefinedTools.enabled`) to be on. If it is off, a warning banner with an **Enable** button appears at the top of the panel. The yaml is still readable and editable while off, but no entry takes effect until the feature is enabled.

## Iterating on tools

When you change a script's frontmatter or add a new script, regenerate `tools.yaml`:

```bash
uv run --with pyyaml python <toolkit>/skills/register-pi-tools/scripts/build_tools_yaml.py \
  --input-dir ~/scripts/ --output-path ~/.pi/agent/tools.yaml
```

Then **inside the Pi Studio chat panel**, run `/reload` to make the dispatcher re-read `tools.yaml`. No editor restart needed for tool list updates. (The dispatcher itself does not watch the file; it only reloads on `/reload` or session restart.)

For body changes inside a script (no frontmatter change), no rebuild is needed — the dispatcher spawns the script fresh on every call.

## tools.yaml resolution order

The dispatcher looks for `tools.yaml` in this order, taking only the first match:

1. `<workspace>/.pi/tools.yaml` — **project** scope (the primary workspace root)
2. `<agentDir>/tools.yaml` — **global** scope (user; `agentDir` defaults to `~/.pi/agent` and follows `PI_CODING_AGENT_DIR` when it is set)

In Pi Studio the project-local file resolves against the **session cwd (the primary workspace root)**, the same anchor used by file tools and the sandbox — not the Extension Host's `process.cwd()`. Use the project-local form for tools that should only exist while you're working in a specific repository.

### Project-scope tools.yaml

A project-local `<workspace>/.pi/tools.yaml` is gated by **Project Trust** (`pi.projectTrust.requireExplicitTrust`, default on). In an untrusted workspace it is **not** loaded — resolution falls through to the user-global file — and the `/tools` panel does not list its entries. Grant trust with the `/trust` command (or **Pi: Trust Workspace**), and every enabled entry is auto-registered without a window restart; the decision is stored in `~/.pi/agent/trust.json` and shared with the `pi` CLI. Set the gate off to load project tools.yaml everywhere.

The user-global `<agentDir>/tools.yaml` is always trusted and always loads regardless of workspace trust.

> Security note: user-defined tools run arbitrary shell commands and are **not** covered by the workspace sandbox (see [architecture.md](../../dev/architecture.md) → Security). A project-local `tools.yaml` loads only once you trust the workspace ([Project-scope tools.yaml](#project-scope-toolsyaml)); the global one always loads. Only open repositories you control.

## Output handling

- The dispatcher returns the script's stdout verbatim as `tool_result.content`.
- Stdout exceeding 50 KB or 2000 lines is tail-truncated. The full output is saved to `os.tmpdir()` and the path is included in the truncated result so the LLM can read it via the standard `read` tool.
- Non-zero exit codes, spawn errors, or aborts (LLM cancellation) become `isError: true` in the LLM's view. Stderr is included in the error payload.

## Limitations

- One tool per script. If you need multiple tools sharing helper code, factor the helpers into a `_module.py` and import it from each script.
- The script's environment variables are inherited from the Pi Studio extension host. If you need a different `PATH` or `PYTHONPATH`, set it via the frontmatter `command:` field (e.g. `command: env FOO=bar uv run python /abs/path/script.py`).
- The dispatcher reads `tools.yaml` only at activation (or `/reload`). It does not watch the file.
- Tool `name` must match `^[a-zA-Z0-9_-]{1,64}$` by the model APIs. The build halts if any frontmatter `name` violates this.

## Troubleshooting

| Symptom                                                                                                        | Likely cause                                                          | Fix                                                                                                  |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Your tools are not offered to the LLM, and the `/tools` panel shows a warning banner with an **Enable** button | The `pi.userDefinedTools.enabled` setting is off                      | Enable the setting (Settings UI, or the **Enable** button in the `/tools` panel), then run `/reload` |
| Tool spawn fails with `command not found`                                                                      | The `command:` field references a binary not on the dispatcher's PATH | Use absolute paths, or set PATH via `command: env PATH=/extra:$PATH ...`                             |
| Tool returns `unknown field 'foo'`                                                                             | The LLM sent an arg not in your `args` schema                         | Add it to the schema, or accept that the LLM is hallucinating an arg and tighten the description     |
| `Build halts with name 'X' violates ^[a-zA-Z0-9_-]{1,64}$`                                                     | Frontmatter `name` has invalid chars                                  | Replace dots/spaces with `_` or `-`                                                                  |

`Pi: Debug Info` cannot tell you whether the dispatcher is loaded: its `Loaded:` line is a count of extensions, followed by one line per extension with its source path and commands, not their names.

## See also

- [`tool-template.md`](../../dev/tool-template.md) — TypeScript path. Embed a tool directly into the Pi Studio extension with full `ExtensionContext`, custom rendering, and streaming progress.
- [`pi-extensions/tools-yaml-dispatcher/README.md`](https://github.com/gigamori/pi-extensions/blob/main/packages/tools-yaml-dispatcher/README.md) — Dispatcher implementation details, lifecycle, error handling.
- [`register-pi-tools` user guide](https://github.com/gigamori/ai-agent-toolkit/blob/main/docs/skills/register-pi-tools/USER_GUIDE.md) and [`SKILL.md`](https://github.com/gigamori/ai-agent-toolkit/blob/main/skills/register-pi-tools/SKILL.md) in the ai-agent-toolkit repository — per-script migration loop, argparse mapping, dependency auto-detection.
- [`architecture.md`](../../dev/architecture.md) — Pi Studio internal architecture, build system, SDK integration patterns.
