import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => {
  const state: { config: Record<string, unknown> } = { config: {} };
  return {
    workspace: {
      getConfiguration: () => ({
        get: (k: string, d?: unknown) => (k in state.config ? state.config[k] : d),
      }),
    },
    window: { showWarningMessage: vi.fn() },
    __setConfig: (config: Record<string, unknown>) => {
      state.config = config;
    },
  };
});

vi.mock("@earendil-works/pi-coding-agent", () => {
  const shellState: { throws: boolean } = { throws: false };
  return {
    getAgentDir: () => "C:\\agent",
    getShellConfig: (customShellPath?: string) => {
      if (shellState.throws) throw new Error("No bash shell found.");
      return { shell: customShellPath ?? "C:\\Program Files\\Git\\bin\\bash.exe", args: ["-c"] };
    },
    __shellState: shellState,
  };
});

await import("../vscode-platform.ts");
const { createEnvPreambleExtension } = await import("./env-preamble.ts");
const { FactsCache, shellLine } = await import("../env-facts/index.ts");
const vscodeMock = (await import("vscode")) as unknown as {
  __setConfig: (config: Record<string, unknown>) => void;
};
const piMock = (await import("@earendil-works/pi-coding-agent")) as unknown as {
  __shellState: { throws: boolean };
};

type Call = { file: string; args: string[]; cwd: string | undefined };

const GIT_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";
const WSL_BASH = "C:\\Windows\\System32\\bash.exe";
const MSYS_LINE = shellLine({ kind: "msys", path: GIT_BASH });
const WSL_LINE = shellLine({ kind: "wsl", path: WSL_BASH });
const EMPTY = "<pi-studio-env></pi-studio-env>";
const withBody = (body: string) => `<pi-studio-env>\n${body}\n</pi-studio-env>`;

function setup(
  opts: {
    platform?: NodeJS.Platform;
    shellPath?: string;
    omitEffectiveShellPath?: boolean;
    cache?: InstanceType<typeof FactsCache>;
    calls?: Call[];
    failProbeUpTo?: number;
  } = {},
) {
  const calls = opts.calls ?? [];
  const cache = opts.cache ?? new FactsCache();
  const deps = {
    run: async (file: string, args: string[], o: { cwd?: string }) => {
      calls.push({ file, args, cwd: o.cwd });
      return { kind: "failed" } as const;
    },
    stat: async (p: string) => {
      calls.push({ file: "stat", args: [p], cwd: undefined });
      if (opts.failProbeUpTo !== undefined && probeCalls(calls).length <= opts.failProbeUpTo) {
        throw new Error("EACCES");
      }
      return { dev: 1n, ino: 5n };
    },
  };
  const handlers: Record<string, any> = {};
  const factory = createEnvPreambleExtension({
    getEffectiveShellPath: opts.omitEffectiveShellPath
      ? undefined
      : () => opts.shellPath ?? GIT_BASH,
    deps,
    cache,
    now: () => new Date(2026, 0, 2, 3, 4, 5),
    agentDir: "C:\\agent",
    platform: opts.platform ?? "win32",
  });
  factory({
    on: (evt: string, h: any) => {
      handlers[evt] = h;
    },
  } as any);
  const run = (systemPrompt: string, cwd = "C:\\ws\\a") =>
    handlers.before_agent_start({ messageType: "user", systemPrompt, prompt: "" }, { cwd });
  const runCustom = (systemPrompt: string, cwd = "C:\\ws\\a") =>
    handlers.before_agent_start(
      {
        messageType: "custom",
        message: {
          role: "custom",
          customType: "next-step",
          content: "continue",
          display: true,
          timestamp: 1,
        },
        systemPrompt,
      },
      { cwd },
    );
  return { run, runCustom, calls, cache, handlers };
}

const gitCalls = (calls: Call[]) => calls.filter((c) => c.file === "git");
const probeCalls = (calls: Call[]) =>
  calls.filter((c) => c.file === "stat" && c.args[0] === "C:\\agent");

beforeEach(() => {
  vi.stubEnv("SystemRoot", "C:\\Windows");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("env-preamble — no <pi-studio-env> block", () => {
  it("appends the default body with platform, shell line and current-time sections", async () => {
    const { run } = setup();
    const res = await run("base");
    expect(res.systemPrompt.startsWith("base\n\n")).toBe(true);
    expect(res.systemPrompt).toContain("## platform");
    expect(res.systemPrompt).toContain("OS: Windows.");
    expect(res.systemPrompt).toContain(MSYS_LINE);
    expect(res.systemPrompt).toContain("## current time");
    expect(res.systemPrompt).not.toContain("<pi-studio-env");
  });

  it("returns the time message under the persisted customType", async () => {
    const { run } = setup();
    const res = await run("base");
    expect(res.message.customType).toBe("workspace-sandbox-env-time");
    expect(res.message.display).toBe(false);
    expect(res.message.content).toMatch(
      /^\[env\] current time: 2026-01-02T03:04:05[+-]\d{2}:\d{2}$/,
    );
  });

  it("describes the configured shell, not the auto-detected one", async () => {
    const { run } = setup({ shellPath: WSL_BASH });
    const res = await run("base");
    expect(res.systemPrompt).toContain(WSL_LINE);
    expect(res.systemPrompt).not.toContain(MSYS_LINE);
  });

  it("states no core.autocrlf line and starts no git process, next to the other machine facts", async () => {
    const { run, calls } = setup();
    const res = await run("base", "C:\\ws\\a");
    expect(res.systemPrompt).toContain("case-insensitive");
    expect(res.systemPrompt).not.toContain("core.autocrlf");
    expect(res.systemPrompt).not.toContain("CRLF");
    expect(probeCalls(calls)).toHaveLength(1);
    expect(gitCalls(calls)).toEqual([]);
  });

  it("omits the shell section off win32 and keeps the rest", async () => {
    const { run } = setup({ platform: "linux" });
    const res = await run("base");
    expect(res.systemPrompt).toContain("OS: Linux.");
    expect(res.systemPrompt).not.toContain("## bash command paths");
    expect(res.systemPrompt).not.toContain("chmod");
    expect(res.message.customType).toBe("workspace-sandbox-env-time");
  });

  it("omits the shell section when no bash can be resolved, keeping the rest", async () => {
    piMock.__shellState.throws = true;
    try {
      const { run } = setup();
      const res = await run("base");
      expect(res.systemPrompt).not.toContain("## bash command paths");
      expect(res.systemPrompt).toContain("## platform");
    } finally {
      piMock.__shellState.throws = false;
    }
  });

  it.runIf(process.platform === "win32")(
    "classifies a shell-form pi.shellPath as the shell it names when no effective path is injected",
    async () => {
      vscodeMock.__setConfig({ shellPath: "/c/Windows/System32/bash.exe" });
      try {
        const { run } = setup({ omitEffectiveShellPath: true });
        const res = await run("base");
        expect(res.systemPrompt).toContain(WSL_LINE);
        expect(res.systemPrompt).not.toContain(MSYS_LINE);
      } finally {
        vscodeMock.__setConfig({});
      }
    },
  );

  it("never starts PowerShell for the harness", async () => {
    const { run, calls } = setup();
    await run("base");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.file === "stat")).toBe(true);
  });
});

describe("env-preamble — block with a body", () => {
  it("adds no static body and no probe when the body already holds the shell line", async () => {
    const { run, calls } = setup();
    const res = await run(`base\n${withBody(MSYS_LINE)}`);
    expect(res.systemPrompt).toBeUndefined();
    expect(res.message.customType).toBe("workspace-sandbox-env-time");
    expect(calls).toHaveLength(0);
  });

  it("adds only the shell correction when the body lacks the current shell's line", async () => {
    const { run, calls } = setup({ shellPath: WSL_BASH });
    const res = await run(`base\n${withBody(MSYS_LINE)}`);
    expect(res.systemPrompt).toBe(`base\n${withBody(MSYS_LINE)}\n\n[env] ${WSL_LINE}`);
    expect(res.systemPrompt).not.toContain("## platform");
    expect(res.message).toBeDefined();
    expect(calls).toHaveLength(0);
  });

  it("adds the correction when the body says nothing about the shell", async () => {
    const { run } = setup();
    const res = await run(withBody("my own facts"));
    expect(res.systemPrompt).toContain(`[env] ${MSYS_LINE}`);
  });

  it("looks for the shell line in every block", async () => {
    const { run } = setup();
    const both = `${withBody("other")}\nmiddle\n${withBody(MSYS_LINE)}`;
    const res = await run(both);
    expect(res.systemPrompt).toBeUndefined();
    const onlyFirst = await run(`${withBody("other")}\nmiddle\n${withBody("more")}`);
    expect(onlyFirst.systemPrompt).toContain(`[env] ${MSYS_LINE}`);
  });

  it("treats a shell line outside the block as absent", async () => {
    const { run } = setup();
    const res = await run(`${MSYS_LINE}\n${withBody("mine")}`);
    expect(res.systemPrompt).toContain(`[env] ${MSYS_LINE}`);
  });

  it("adds only the time message off win32", async () => {
    const { run, calls } = setup({ platform: "linux" });
    const res = await run(withBody("mine"));
    expect(res.systemPrompt).toBeUndefined();
    expect(res.message.content).toMatch(/^\[env\] current time: /);
    expect(calls).toHaveLength(0);
  });

  it("adds only the time message when no bash can be resolved", async () => {
    piMock.__shellState.throws = true;
    try {
      const { run } = setup();
      const res = await run(withBody("mine"));
      expect(res.systemPrompt).toBeUndefined();
      expect(res.message).toBeDefined();
    } finally {
      piMock.__shellState.throws = false;
    }
  });

  it("counts a block without a closing tag as a body", async () => {
    const { run } = setup();
    const res = await run(`<pi-studio-env>\nno close ${MSYS_LINE}`);
    expect(res).toBeDefined();
    expect(res.systemPrompt).toBeUndefined();
    expect(res.message).toBeDefined();
  });
});

describe("env-preamble — empty block stops everything", () => {
  it("returns nothing for an empty block: no body, no time, no correction", async () => {
    const { run, calls } = setup();
    expect(await run(`base\n${EMPTY}`)).toBeUndefined();
    expect(await run(`base\n<pi-studio-env>\n \n</pi-studio-env>`)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("stops when every one of several blocks is empty", async () => {
    const { run } = setup();
    expect(await run(`${EMPTY}\nmid\n${EMPTY}`)).toBeUndefined();
  });

  it("does not stop once one block has a body (positive control)", async () => {
    const { run } = setup();
    const res = await run(`${EMPTY}\nmid\n${withBody("mine")}`);
    expect(res).toBeDefined();
    expect(res.message).toBeDefined();
  });

  it("is not stopped by a mention of the tag inside a sentence", async () => {
    const { run } = setup();
    const res = await run("Write <pi-studio-env></pi-studio-env> to stop it.");
    expect(res.systemPrompt).toContain("## platform");
  });
});

describe("env-preamble — policy blocks are not environment blocks", () => {
  const EMPTY_ENV_ID = '<pi-studio-env id="env"></pi-studio-env>';
  const envWithBody = (body: string) => `<pi-studio-env id="env">\n${body}\n</pi-studio-env>`;
  const policyWithBody = (body: string, id = "git-worktrees") =>
    `<pi-studio-env id="${id}">\n${body}\n</pi-studio-env>`;

  it("treats a prompt with only policy blocks as having no tag: default body and time", async () => {
    const { run, calls } = setup();
    const prompt = `base\n${policyWithBody("## Pi Studio: git worktrees\n- rule")}`;
    const res = await run(prompt);
    expect(res.systemPrompt.startsWith(`${prompt}\n\n`)).toBe(true);
    expect(res.systemPrompt).toContain("## platform");
    expect(res.systemPrompt).toContain(MSYS_LINE);
    expect(res.systemPrompt).toContain("## current time");
    expect(res.message.customType).toBe("workspace-sandbox-env-time");
    expect(probeCalls(calls)).toHaveLength(1);
  });

  it("treats several policy blocks, including an empty one, as no tag", async () => {
    const { run } = setup();
    const prompt = `${policyWithBody("one", "a")}\n${policyWithBody("two", "b")}\n<pi-studio-env id="c"></pi-studio-env>`;
    const res = await run(prompt);
    expect(res).toBeDefined();
    expect(res.systemPrompt).toContain("## platform");
  });

  it('stops everything for an empty <pi-studio-env id="env"> block', async () => {
    const { run, calls } = setup();
    expect(await run(`base\n${EMPTY_ENV_ID}`)).toBeUndefined();
    expect(await run('base\n<pi-studio-env id="env">\n \n</pi-studio-env>')).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("stops everything for an empty block without an id", async () => {
    const { run, calls } = setup();
    expect(await run(`base\n${EMPTY}`)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("stops when the empty environment block sits next to a filled policy block", async () => {
    const { run, calls } = setup();
    expect(await run(`${policyWithBody("rule")}\n${EMPTY_ENV_ID}`)).toBeUndefined();
    expect(await run(`${EMPTY}\n${policyWithBody("rule")}`)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("does not stop for an empty policy block (positive control for the empty-tag stop)", async () => {
    const { run } = setup();
    const res = await run('<pi-studio-env id="git-worktrees"></pi-studio-env>');
    expect(res.systemPrompt).toContain("## platform");
  });

  it("adds no default body and no probe when an environment block has a body next to a policy block", async () => {
    const { run, calls } = setup();
    const res = await run(`${policyWithBody("rule")}\n${envWithBody(MSYS_LINE)}`);
    expect(res.systemPrompt).toBeUndefined();
    expect(res.message).toBeDefined();
    expect(calls).toHaveLength(0);
  });

  it("adds the shell correction when only a policy body holds the shell line", async () => {
    const { run, calls } = setup();
    const prompt = `${envWithBody("my own facts")}\n${policyWithBody(MSYS_LINE)}`;
    const res = await run(prompt);
    expect(res.systemPrompt).toBe(`${prompt}\n\n[env] ${MSYS_LINE}`);
    expect(calls).toHaveLength(0);
  });

  it("adds no correction when the environment body holds the shell line and the policy body does not", async () => {
    const { run } = setup();
    const res = await run(`${policyWithBody("rule")}\n${envWithBody(MSYS_LINE)}`);
    expect(res.systemPrompt).toBeUndefined();
  });

  it("sees no tag when an unclosed policy block absorbs a later empty environment block", async () => {
    const { run } = setup();
    const res = await run(`<pi-studio-env id="rules">\nrule\n${EMPTY_ENV_ID}`);
    expect(res).toBeDefined();
    expect(res.systemPrompt).toContain("## platform");
  });
});

describe("env-preamble — observation is cached per cwd", () => {
  it("observes once for the same cwd across turns", async () => {
    const { run, calls } = setup();
    await run("base", "C:\\ws\\a");
    await run("base", "C:\\ws\\a");
    await run("base", "C:\\ws\\a");
    expect(probeCalls(calls)).toHaveLength(1);
  });

  it("observes again for a different cwd", async () => {
    const { run, calls } = setup();
    await run("base", "C:\\ws\\a");
    await run("base", "C:\\ws\\b");
    expect(probeCalls(calls)).toHaveLength(2);
  });

  it("shares the observation between sessions that share the cache (a child session)", async () => {
    const cache = new FactsCache();
    const calls: Call[] = [];
    const parent = setup({ cache, calls });
    const child = setup({ cache, calls });
    await parent.run("base", "C:\\ws\\a");
    await child.run("base", "C:\\ws\\a");
    expect(probeCalls(calls)).toHaveLength(1);
  });

  it("does not hand a timed-out observation to a later session (positive control: a complete one is shared)", async () => {
    const cache = new FactsCache();
    const calls: Call[] = [];
    const first = setup({ cache, calls, failProbeUpTo: 1 });
    const second = setup({ cache, calls, failProbeUpTo: 1 });
    const third = setup({ cache, calls, failProbeUpTo: 1 });
    const lost = await first.run("base", "C:\\ws\\a");
    const retried = await second.run("base", "C:\\ws\\a");
    await third.run("base", "C:\\ws\\a");
    expect(lost.systemPrompt).not.toContain("case-insensitive");
    expect(retried.systemPrompt).toContain("case-insensitive");
    expect(probeCalls(calls)).toHaveLength(2);
  });

  it("keeps one session's system prompt identical across turns even after a timed-out observation", async () => {
    const calls: Call[] = [];
    const { run } = setup({ calls, failProbeUpTo: 1 });
    const turn1 = await run("base", "C:\\ws\\a");
    const turn2 = await run("base", "C:\\ws\\a");
    expect(turn2.systemPrompt).toBe(turn1.systemPrompt);
    expect(turn2.systemPrompt).not.toContain("case-insensitive");
    expect(probeCalls(calls)).toHaveLength(1);
  });

  it("starts no probe at all when a body is present", async () => {
    const { run, calls } = setup();
    await run(withBody(MSYS_LINE), "C:\\ws\\a");
    await run(withBody("mine"), "C:\\ws\\b");
    expect(calls).toHaveLength(0);
  });
});

describe("env-preamble — runs started by a custom message", () => {
  it("adds the same env section as a user run but no time message", async () => {
    const { run, runCustom, calls } = setup();
    const custom = await runCustom("base");
    expect(custom).not.toHaveProperty("message");
    expect(custom.systemPrompt).toContain("## platform");
    expect(custom.systemPrompt).toContain(MSYS_LINE);
    const user = await run("base");
    expect(user.systemPrompt).toBe(custom.systemPrompt);
    expect(probeCalls(calls)).toHaveLength(1);
  });

  it("adds only the shell correction, without a time message, when the body lacks the shell line", async () => {
    const { runCustom, calls } = setup({ shellPath: WSL_BASH });
    const res = await runCustom(`base\n${withBody(MSYS_LINE)}`);
    expect(res).toEqual({ systemPrompt: `base\n${withBody(MSYS_LINE)}\n\n[env] ${WSL_LINE}` });
    expect(calls).toHaveLength(0);
  });

  it("returns nothing when the body already holds the shell line or the block is empty", async () => {
    const { runCustom, calls } = setup();
    expect(await runCustom(`base\n${withBody(MSYS_LINE)}`)).toBeUndefined();
    expect(await runCustom(`base\n${EMPTY}`)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("still returns the time message for a user run in the same session (positive control)", async () => {
    const { run, runCustom } = setup();
    await runCustom("base");
    const res = await run("base");
    expect(res.message.customType).toBe("workspace-sandbox-env-time");
    expect(res.message.display).toBe(false);
    expect(res.message.content).toMatch(/^\[env\] current time: /);
    expect(res.systemPrompt).toContain("## platform");
  });
});

describe("env-preamble — registration shape", () => {
  it("registers only a before_agent_start handler", () => {
    const { handlers } = setup();
    expect(Object.keys(handlers)).toEqual(["before_agent_start"]);
  });
});
