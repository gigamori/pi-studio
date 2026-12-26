// Renders the pi-studio-env skill's SKILL.md and places it where `resources_discover` can point
// pi at it. The file is generated at runtime, not shipped, because it embeds the absolute path
// of the bundled script, which is only known once the extension is installed (taskflow does the
// same with its generated skills).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SKILL_NAME = "pi-studio-env";

/**
 * Shown in every session's system prompt. It must not contain the block's opening tag: the
 * harness reads a line-leading tag anywhere in the prompt as the user's block and would then
 * stop injecting the default body.
 */
export const SKILL_DESCRIPTION =
  "Generate, install or check the machine-environment facts block (shell path dialect, console code page, clock) that Pi Studio puts in every session's system prompt. Also handles AGENTS.md initial setup (shared-checkout, build-output, worktree, long-runs and line-endings rules). Use when the user wants to create, update or review that block in AGENTS.md, set up AGENTS.md for the first time, or asks whether it is out of date.";

/** What starts the bundled script. */
export interface SkillRuntime {
  /** Absolute path of the executable. */
  execPath: string;
  /**
   * The executable is Electron (the VS Code extension host), which acts as Node.js only when
   * ELECTRON_RUN_AS_NODE=1 is set in its environment.
   */
  electron: boolean;
}

/**
 * The runtime of this process. Users of the VS Code extension are not required to have Node.js
 * on PATH; the executable the extension host itself runs on is always there, and the web host
 * runs on node.
 */
export function currentSkillRuntime(): SkillRuntime {
  return { execPath: process.execPath, electron: Boolean(process.versions.electron) };
}

export interface SkillMdOptions {
  scriptPath: string;
  agentDir: string;
  shellPath?: string;
  /** Absent: the command starts with node, which must then be on PATH. */
  runtime?: SkillRuntime;
}

const forward = (p: string): string => p.replace(/\\/g, "/");

function shellQuote(value: string): string {
  return `"${forward(value).replace(/(["$`\\])/g, "\\$1")}"`;
}

function runnerCommand(runtime: SkillRuntime | undefined): string {
  if (!runtime) return "node";
  return `${runtime.electron ? "ELECTRON_RUN_AS_NODE=1 " : ""}${shellQuote(runtime.execPath)}`;
}

export function renderSkillMd(options: SkillMdOptions): string {
  const prefix = [
    runnerCommand(options.runtime),
    shellQuote(options.scriptPath),
    "--agent-dir",
    shellQuote(options.agentDir),
    ...(options.shellPath ? ["--shell", shellQuote(options.shellPath)] : []),
  ].join(" ");
  return `---
name: ${SKILL_NAME}
description: ${SKILL_DESCRIPTION}
---

# pi-studio-env

Pi Studio gives every session facts about this machine (OS, bash path dialect,
case sensitivity, clock handling). The facts live in a \`<pi-studio-env>\` block. With no such block
in the system prompt the harness injects a default body; a block written in AGENTS.md replaces it.
This skill produces and audits that block. It also installs rule templates (blocks with another
\`id\`), which carry rules that follow from how Pi Studio works and general working rules for
agents, and walks the user through the AGENTS.md initial setup. Run it from the session's working
directory.

Command prefix (run every subcommand through it):

\`\`\`
${prefix}
\`\`\`

## Subcommands

- \`generate [global|project]\`: print a freshly observed block. Default \`global\`. Both
  targets state the same facts; they differ only in where \`install\` writes the block.
- \`install [global|project]\`: add the block to the target's context file (replace the existing block
  if there is one). Default \`global\` (the agent directory). It prints the diff and a plan digest,
  and writes nothing until it is run again with \`--yes <digest>\`.
- \`policy [<id>]\`: print the rule template \`<id>\` as a block, ready to install. Without an id it
  prints the usage, including every bundled template's id with a one-line description.
- \`install [global|project] --policy <id>\`: add that template to the target's context file (replace
  the block with the same \`id\` if there is one). Default \`global\`. One template per run. It prints
  the diff and a plan digest, and writes nothing until it is run again with \`--yes <digest>\`.
- \`check\`: list every context file pi reads (global, then each ancestor of the working directory),
  compare each \`<pi-studio-env>\` block with a freshly generated one for its location, and report
  shadowed files, a missing closing tag, and several blocks with a body. It also lists each policy
  block (\`id\` other than \`env\`) with its status against the bundled template.

## install

1. Run \`install <target>\` without \`--yes\`.
2. Show the user the whole output (the warnings and the diff) and ask whether to write it.
3. Only after the user agrees, run the same command with \`--yes <digest>\`, copying the digest from
   the output of step 1. It refuses to write, and exits 1, when the plan no longer matches that
   digest (the file or the observed facts changed); start again from step 1 then.

\`install project\` for the environment block puts facts about this machine into a project file that
is usually tracked. Say so before asking.

\`install\` prints the target path and, when the target is reached through a link (a symlink, or a
linked parent directory), the real path too, with a warning that other programs may read the same
file. Show both paths and the warning to the user.

## AGENTS.md initial setup

Use this when the user wants to set up AGENTS.md, or asks which rules Pi Studio can put there.

1. Run \`check\` to see the current state: which context files exist, and which environment and
   policy blocks they already hold.
2. Run \`policy\` for the list of templates. Present each template with its one-line description from
   that list. Present the environment block with this fixed description: facts about this machine
   (shell path dialect, code page, clock) that replace the harness's default body. Let
   the user choose what to install and where: \`global\` (the agent directory, every project) or
   \`project\` (this working directory, usually tracked). Do not choose for them.

3. Install the chosen ones one at a time, each in these steps:
   1. For a template, read the target context file and the template (\`policy <id>\`) first. If the
      template conflicts with the user's existing text (for example a rule that stages with
      \`git add -A\`, switches branches in the shared checkout, builds in it, or waits on a long
      command with no deadline), show that passage
      and the conflicting template line, and ask how to proceed. Do not resolve it silently.
   2. Run \`install <target>\` for the environment block, or \`install <target> --policy <id>\` for a
      template, without \`--yes\`. Show the whole output: both paths (\`install\` prints the target
      and its real path, and warns when the target is a link), the warnings and the diff. Ask.
   3. Only after the user agrees, run the same command with \`--yes <digest>\`, then go on to the
      next one.

A template's text is the user's to change once installed. Environment facts are never part of a
template.

## check

The script lists, per block, the lines only in the generated text and the lines only in the block.
It cannot tell an edit the user made on purpose from a line that became stale, so interpret the
differences yourself:

- A line only in the block that the user plausibly wrote (a house rule, a reworded sentence) is an
  edit to keep.
- A line only in the generated text that the block lacks is new or changed (a new fact, a different
  shell, a changed setting).

When the block is stale, propose a rewrite that takes the generated text and carries the user's edits
over. Show the user the resulting diff, and apply it with the edit tool only after they agree.
\`install\` replaces the block with the generated text and drops the user's edits, so use it only when
they want that. An empty block (\`<pi-studio-env id="env"></pi-studio-env>\`) is a deliberate stop
marker, not a stale block; the same tag without an \`id\` also stops.

A policy block is compared with its bundled template in the same way. Its edits are the user's: do
not reinstall over them unless they want that (\`install --policy\` replaces the block's text with the
template).

## Notes

- Blocks in the context files (AGENTS.md / CLAUDE.md), SYSTEM.md and APPEND_SYSTEM.md count. A block
  that another extension adds later, such as one from \`.pi/rules/*.md\`, is not seen.
  \`check\` reads only AGENTS.override.md / AGENTS.md / CLAUDE.md files.
- In a directory that has AGENTS.override.md, pi does not read that directory's AGENTS.md.
- The harness still injects the current time as a message, whatever the block says, unless the
  environment block is empty.
- A policy block never stops the default body; only an environment block does.
`;
}

export type EnsureSkillResult = { ok: true; dir: string } | { ok: false; reason: string };

export interface EnsureSkillOptions extends SkillMdOptions {
  /** Directory that will hold `<SKILL_NAME>/SKILL.md`. */
  rootDir: string;
}

/**
 * Writes SKILL.md under `rootDir` when its content changed, through a temporary file and a
 * rename so a session reading it at the same moment (a child starting) never sees half a file.
 * Skips the skill, rather than advertise a command that cannot run, when the script is missing.
 */
export function ensureSkill(options: EnsureSkillOptions): EnsureSkillResult {
  if (!existsSync(options.scriptPath)) {
    return { ok: false, reason: `the bundled script is missing: ${options.scriptPath}` };
  }
  const dir = join(options.rootDir, SKILL_NAME);
  const file = join(dir, "SKILL.md");
  const content = renderSkillMd(options);
  try {
    let current: string | undefined;
    try {
      current = readFileSync(file, "utf-8");
    } catch {
      current = undefined;
    }
    if (current !== content) {
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        writeFileSync(tmp, content, "utf-8");
        renameSync(tmp, file);
      } finally {
        rmSync(tmp, { force: true });
      }
    }
    return { ok: true, dir };
  } catch (err) {
    return { ok: false, reason: `cannot write ${file}: ${(err as Error).message}` };
  }
}
