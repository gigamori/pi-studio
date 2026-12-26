import type { EnvFacts, ShellFact } from "./types.ts";

export const ENV_TAG_OPEN = '<pi-studio-env id="env">';
export const ENV_TAG_CLOSE = "</pi-studio-env>";

const POSIX = (p: string): string => p.replace(/\\/g, "/");

function osName(platform: NodeJS.Platform): string {
  switch (platform) {
    case "win32":
      return "Windows";
    case "darwin":
      return "macOS";
    case "linux":
      return "Linux";
    default:
      return platform;
  }
}

/**
 * The single line stating the bash path dialect for the resolved shell. The harness checks
 * whether the user's block contains this exact line, so it stays on one line and `renderBody`
 * emits it unchanged.
 */
export function shellLine(shell: ShellFact): string {
  switch (shell.kind) {
    case "msys":
      return (
        "bash is Git Bash/MSYS: absolute paths in bash commands must lead with a drive letter " +
        "(/c/...); a leading slash without a drive letter (/foo) is silently rewritten against " +
        "the Git install directory. File-tool arguments (read, write, edit, grep, find, ls) " +
        "accept any form."
      );
    case "wsl":
      return (
        "bash is WSL, not Git Bash/MSYS: use /mnt/c/... for absolute paths in bash commands, " +
        "not /c/...."
      );
    case "cygwin":
      return (
        "bash is Cygwin, not Git Bash/MSYS: verify /cygdrive/c/... versus drive-letter " +
        "conventions before assuming /c/... works."
      );
    default:
      return (
        `bash resolved to ${POSIX(shell.path).replace(/[\r\n]+/g, " ")}: verify its path-dialect ` +
        "conventions before assuming Git Bash/MSYS defaults."
      );
  }
}

const CODE_PAGE_NAMES: Record<number, string> = {
  437: "OEM US",
  932: "Shift_JIS",
  936: "GBK",
  949: "EUC-KR",
  950: "Big5",
};

function codePageLine(codePage: number): string {
  if (codePage === 65001) return "The console code page is 65001 (UTF-8).";
  const name = CODE_PAGE_NAMES[codePage];
  const label = name ? `${codePage} (${name})` : String(codePage);
  return (
    `The console code page is ${label}, not UTF-8: non-ASCII output of a Windows-native ` +
    'executable can appear as mojibake. Corrupted-looking text is not "no output".'
  );
}

function machineLines(facts: EnvFacts): string[] {
  const lines: string[] = [];
  if (facts.caseSensitive !== undefined) {
    lines.push(
      facts.caseSensitive
        ? "The filesystem is case-sensitive (probed on the agent config directory's volume): " +
            "paths that differ only in case are different files."
        : "The filesystem is case-insensitive (probed on the agent config directory's volume): " +
            "paths that differ only in case name the same file.",
    );
  }
  if (facts.platform === "win32") {
    lines.push(
      "`chmod` has no effect; new files are mode 755 regardless of umask, so it cannot gate " +
        "script execution.",
    );
  }
  if (facts.codePage !== undefined) lines.push(codePageLine(facts.codePage));
  return lines;
}

/** The text between the tags, LF-terminated lines joined by `\n`, with no trailing newline. */
export function renderBody(facts: EnvFacts): string {
  const out: string[] = [
    "Read these facts instead of falling back on training-data defaults for this machine's " +
      "shell and clock.",
    "",
    "## platform",
    `OS: ${osName(facts.platform)}.`,
  ];
  if (facts.shell) {
    out.push("", "## bash command paths", shellLine(facts.shell));
  }
  out.push(
    "",
    "## current time",
    'Copy the value of an injected "[env] current time: <ISO8601>" line verbatim whenever you ' +
      "need the current date or time; never compute it yourself. In a taskflow `@log` entry, " +
      "the `iso_ts=` value from `[Progress Session]` takes priority.",
    "Writing a fresh timestamp: offset-aware ISO8601 at second precision " +
      "(2026-08-06T16:47:44+09:00), not the UTC `Z` form that `new Date().toISOString()` gives.",
  );
  const machine = machineLines(facts);
  if (machine.length > 0) {
    out.push("", "## machine facts", ...machine.map((l) => `- ${l}`));
  }
  return out.join("\n");
}

/** `<pi-studio-env id="env">` block: opening tag at the start of a line, no trailing newline. */
export function renderBlock(facts: EnvFacts): string {
  return `${ENV_TAG_OPEN}\n${renderBody(facts)}\n${ENV_TAG_CLOSE}`;
}
