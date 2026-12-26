import type { ObserveDeps } from "../env-facts/index.ts";

export interface FakeCall {
  file: string;
  args: string[];
  cwd?: string;
}

export interface FakeDepsOptions {
  codePage?: number;
  calls?: FakeCall[];
}

/** Stand-ins for the git, PowerShell and stat probes, for tests that must not start processes. */
export function fakeDeps(options: FakeDepsOptions = {}): ObserveDeps {
  return {
    run: async (file, args, opts) => {
      options.calls?.push({ file, args, cwd: opts.cwd });
      if (file === "powershell" && options.codePage !== undefined) {
        return { kind: "exit", code: 0, stdout: `${options.codePage}\r\n` };
      }
      return { kind: "failed" };
    },
    stat: async () => ({ dev: 1n, ino: 5n }),
  };
}
