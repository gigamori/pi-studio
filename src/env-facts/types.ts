// Shared shapes for the env-facts module. This module is imported by the extension host
// and by the pi-studio-env skill scripts, so it must not import `vscode` or pi packages.

/** Who the facts are for: the harness (session cwd), or a generated global / project block. */
export type FactsTarget = "harness" | "global" | "project";

export type ShellKind = "wsl" | "cygwin" | "msys" | "unknown";

export interface ShellFact {
  kind: ShellKind;
  /** The resolved bash path, as the caller passed it. */
  path: string;
}

/** Facts that need a process or filesystem probe. A fact that could not be observed is absent. */
export interface MachineFacts {
  /** Whether paths differing only in case name different files; probed on the agent directory. */
  caseSensitive?: boolean;
  /** Console output code page (Windows only, never observed for the harness target). */
  codePage?: number;
}

export interface EnvFacts extends MachineFacts {
  platform: NodeJS.Platform;
  /** Present only on win32 with a resolved shell path. */
  shell?: ShellFact;
}
