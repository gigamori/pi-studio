// AGENTS.md rule templates ("policies"): rules that follow from how pi-studio works, and general
// working rules for agents. Each is delivered as
// a `<pi-studio-env id="<id>">` block; the block text is the approved wording and is not to be
// reworded here (specs/pi-studio-env-policy.md, "雛形の文面").
import { ENV_TAG_CLOSE } from "../env-facts/index.ts";

export interface PolicyTemplate {
  id: string;
  /** One line for the list printed by `policy`. */
  description: string;
  /** Body lines: a `## ` heading, a `- ` bullet or an empty line each. */
  lines: string[];
}

export const POLICY_ID_RE = /^[a-z0-9-]+$/;

export const POLICY_TEMPLATES: readonly PolicyTemplate[] = [
  {
    id: "shared-checkout",
    description:
      "Chat tabs and sessions share one checkout: keep others' changes, stage by path, no branch switching without a go-ahead",
    lines: [
      "## Pi Studio: shared checkout",
      "- Other chat tabs and sessions may be editing this checkout now: do not revert changes you did not make, and stage only your own files by explicit path (not `git add -A`, `git add .` or `git commit -a`).",
      "- Unless the user asked for it, do not switch branches, stash, reset, clean, rebase, merge or pull in this checkout; propose it with the `git status --short` output and wait for the user's go-ahead (a subagent reports back instead).",
    ],
  },
  {
    id: "build-output",
    description:
      "Do not write build output in the shared checkout: build in a git worktree under the workspace folder",
    lines: [
      "## Pi Studio: build output",
      "- Unless the user asks to build in this checkout, run commands that write build output (dist/, .vsix or .tgz packages, installers) in a git worktree placed in a git-ignored directory under the workspace folder.",
      "- A new worktree has only committed files: if `git status --short` here is not empty, ask the user whether to build without those changes or copy them with `git diff HEAD | git -C <worktree> apply` (untracked files are not copied).",
      "- Your cwd stays in this checkout: run each such command as `cd <absolute worktree path> && <command>` and give file tools absolute paths.",
    ],
  },
  {
    id: "worktree",
    description: "Create git worktrees in a git-ignored directory under the workspace folder",
    lines: [
      "## Pi Studio: git worktrees",
      "- Create git worktrees under the workspace folder in a directory that `git check-ignore` reports as ignored (e.g. `.worktrees/`); if there is none, ask before adding one to `.git/info/exclude`.",
    ],
  },
  {
    id: "long-runs",
    description:
      "Long-running commands: a deadline from the work (600 seconds foreground), background runs with a log and polling, delegation, short single-purpose tests",
    lines: [
      "## Pi Studio: long-running commands",
      "- Never wait with no deadline on a command that may run for minutes or block (scripts, builds, installs, tests, servers); short non-interactive commands (git status, grep, file reads) run normally.",
      "- Set every deadline from what the command does (its steps and the work they must finish), never from how long earlier runs took.",
      '- A foreground command carries a deadline of at most 600 seconds. A command that may run longer than 600 seconds runs in the background with stdin closed, output to a log, and a completion line, and its PID recorded: `( <cmd>; echo "rc=$?" ) </dev/null > <log> 2>&1 &` (`$!`), or the harness\'s background-run option with the same log and `rc=` line.',
      "- Poll a background command every 10 minutes, whatever its output cadence: read the log tail and check the process. Done = the `rc=` line is present; read the rc before using any result.",
      "- Stuck = no new output across two polls beyond its normal silence, or the process is waiting on input. Inspect what it waits on (process tree, last output), stop it by PID (never by name), and report the command, the last output, and why it was judged stuck.",
      "- Where the harness can start a child session in the background, never block the parent on a child that exchanges messages with the model over several turns: start it in the background and poll it every 10 minutes. Stop it when a poll shows no new events and no running tool, or output growing without tool calls.",
      "- A child session whose deadline is 600 seconds or less need not be polled; its deadline does the poll's job.",
      "- One delegation's deadline is set from the child's work and never exceeds the harness's delegation limit (pi: `pi.childSession.timeoutSeconds`). Pass the deadline, and state in the task that commands over 600 seconds are backgrounded and polled.",
      "- Each test, E2E run, or probe is short and has one purpose. One that takes long is a defect in its specification: split it by purpose instead of raising its deadline.",
    ],
  },
  {
    id: "line-endings",
    description: "Keep each file's line endings; in Git Bash use sed -b -i",
    lines: [
      "## Line endings",
      "- Keep each file's current line endings: CRLF stays CRLF and LF stays LF. Do not convert a file's line endings unless the user asks for it.",
      "- In Git Bash, `sed -i` without `-b` rewrites CRLF line endings to LF: use `sed -b -i`.",
    ],
  },
];

/**
 * Whether an opening tag spells its id as `id="<value>"` with a value the id rule allows. Other
 * spellings (single quotes, no quotes, spaces around `=`, uppercase, empty) are read as policy
 * blocks by the harness but are not an id this script acts on.
 */
export function hasCanonicalId(openTag: string): boolean {
  const attrs = openTag.slice("<pi-studio-env".length, -1);
  const m = /(?:^|\s)id\s*=/.exec(attrs);
  if (!m || m[0].trim() !== "id=") return false;
  return /^"[a-z0-9-]+"(?=\s|\/|$)/.test(attrs.slice(m.index + m[0].length));
}

export function findPolicy(id: string): PolicyTemplate | undefined {
  return POLICY_TEMPLATES.find((t) => t.id === id);
}

/** The text between the tags: lines joined by `\n`, no trailing newline (as `renderBody`). */
export function policyBody(template: PolicyTemplate): string {
  return template.lines.join("\n");
}

/** The block with its opening tag at the start of a line and no trailing newline. */
export function renderPolicyBlock(template: PolicyTemplate): string {
  return `<pi-studio-env id="${template.id}">\n${policyBody(template)}\n${ENV_TAG_CLOSE}`;
}

export function policyList(): string {
  const width = Math.max(...POLICY_TEMPLATES.map((t) => t.id.length));
  return POLICY_TEMPLATES.map((t) => `  ${t.id.padEnd(width)}  ${t.description}`).join("\n");
}

export function policyUsage(): string {
  return `usage: pi-studio-env policy [<id>]
  policy <id>   print that template as a <pi-studio-env id="<id>"> block
  policy        print this list
  install [global|project] --policy <id> [--yes <digest>]
                add or replace that template's block in the target's context file

templates:
${policyList()}`;
}
