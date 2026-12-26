import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getCurrentSystemPrompt } from "@earendil-works/pi-ai";

vi.mock("vscode", () => {
  const state: { folders: unknown; config: Record<string, unknown> } = {
    folders: undefined,
    config: {},
  };
  return {
    workspace: {
      get workspaceFolders() {
        return state.folders;
      },
      getConfiguration: () => ({
        get: (k: string, d?: unknown) => (k in state.config ? state.config[k] : d),
      }),
    },
    window: { showWarningMessage: vi.fn() },
    extensions: { getExtension: () => undefined },
    __setWorkspace: (folders: unknown, config: Record<string, unknown> = {}) => {
      state.folders = folders;
      state.config = config;
    },
  };
});

await import("../vscode-platform.ts");
const { reviewShellCommand, RESTRICTED_PATHS_HEADING } = await import("./shell-review.ts");
const { compileAccessRoot } = await import("./access-rules.ts");
const { runBashPrepass } = await import("./bash-prepass.ts");
const { isBashPathAllowed, isPowerShellPathAllowed } = await import("./workspace-sandbox.ts");
import type { AccessRuleFile, CompiledAccessRoot } from "./access-rules.ts";
const vscodeMock = (await import("vscode")) as unknown as {
  __setWorkspace: (folders: unknown, config?: Record<string, unknown>) => void;
};

const NODE_MODULES = path.join(process.cwd(), "node_modules");
const locate = (name: string) =>
  name === "tree-sitter-bash.wasm"
    ? path.join(NODE_MODULES, "tree-sitter-bash", name)
    : path.join(NODE_MODULES, "web-tree-sitter", name);

const DRIVE_ROOT = process.platform === "win32" ? "C:\\" : "/";
const BUNDLED_ROOT = path.join(DRIVE_ROOT, "install");
const EXEMPT_SHAPE = `uv run --script "${path.join(BUNDLED_ROOT, "bin", "llmwiki")}" ingest wiki/x.md`;

const READ_ROOT: AccessRuleFile = {
  version: 1,
  scratchDir: "tmp",
  rules: [
    { path: ".", access: "read" },
    { path: "secret", access: "none" },
  ],
};

const WRITE_ROOT: AccessRuleFile = {
  version: 1,
  rules: [{ path: "secret", access: "none" }],
};

type RulesCase = "read-root" | "write-root" | "no-rules-file" | "omitted";

let base: string;
let ws: string;
let W: string;

const posix = (p: string) => p.replace(/\\/g, "/");

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "shell-access-")));
  ws = path.join(base, "ws");
  for (const dir of ["tmp", "docs", "secret"]) mkdirSync(path.join(ws, dir), { recursive: true });
  W = posix(ws);
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

const resultMock = vi.fn();
const streamSimpleMock = vi.fn(() => ({ result: resultMock }));
const fakeProvider = { streamSimple: streamSimpleMock };

beforeEach(() => {
  resultMock.mockReset();
  streamSimpleMock.mockClear();
  vscodeMock.__setWorkspace(undefined);
});

function compiled(file: AccessRuleFile | undefined): CompiledAccessRoot {
  const result = compileAccessRoot(ws, file);
  if (!result.ok) throw new Error(result.reason);
  return result.root;
}

function rootsFor(rules: RulesCase): CompiledAccessRoot[] | undefined {
  switch (rules) {
    case "read-root":
      return [compiled(READ_ROOT)];
    case "write-root":
      return [compiled(WRITE_ROOT)];
    case "no-rules-file":
      return [compiled(undefined)];
    case "omitted":
      return undefined;
  }
}

interface ReviewOptions {
  rules?: RulesCase;
  dialect?: "bash" | "powershell";
  paths?: string[];
  reads?: string[];
  restricted?: string[];
  verdict?: string;
  reason?: string;
  prepass?: boolean;
  confirmResult?: boolean;
  workMount?: boolean;
}

const workMountInfo = () => ({
  mounts: [
    { win: "C:/Program Files/Git", posix: "/", fstype: "ntfs", opts: "binary" },
    { win: W, posix: "/work", fstype: "ntfs", opts: "binary" },
  ],
  cygdrivePrefix: "/",
});

function review(command: string, options: ReviewOptions = {}) {
  const rules = options.rules ?? "read-root";
  const accessRoots = rootsFor(rules);
  const v2 = rules === "read-root" || rules === "write-root";
  const response: Record<string, unknown> = {
    paths: options.paths ?? [],
    verdict: options.verdict ?? "ok",
    reason: options.reason ?? "",
  };
  if (v2) {
    response.reads = options.reads ?? [];
    response.restricted = options.restricted ?? [];
  }
  resultMock.mockResolvedValueOnce({ content: [{ type: "text", text: JSON.stringify(response) }] });
  const confirm = vi.fn((_title: string, _body: string) =>
    Promise.resolve(options.confirmResult ?? true),
  );
  const dialect = options.dialect ?? "bash";
  const withPrepass = dialect === "bash" && options.prepass !== false;
  const result = reviewShellCommand({
    command,
    rawCommand: command,
    toolName: dialect,
    toolCallId: "call-1",
    allowedRoots: [ws, BUNDLED_ROOT],
    bundledRoots: [BUNDLED_ROOT],
    mode: "single",
    ctx: {
      cwd: ws,
      model: { id: "fake-review-model" },
      hasUI: true,
      ui: { confirm },
      sessionManager: {
        getSessionName: () => "test-session",
        getSessionId: () => "0123456789abcdef",
      },
      modelRegistry: {
        getApiKeyAndHeaders: vi.fn().mockResolvedValue({ ok: true, apiKey: "test-key" }),
        find: vi.fn(),
        getProvider: vi.fn().mockReturnValue(fakeProvider),
      },
    } as never,
    isPathAllowed: dialect === "powershell" ? isPowerShellPathAllowed : isBashPathAllowed,
    dialect,
    prepass: withPrepass
      ? { input: command, run: (input: string) => runBashPrepass(input, locate) }
      : undefined,
    accessRoots,
    mountInfoPromise:
      dialect === "bash" && options.workMount ? Promise.resolve(workMountInfo()) : undefined,
  });
  return { confirm, result };
}

function sentToJudge() {
  const context = (streamSimpleMock.mock.calls.at(-1) as unknown[])[1] as {
    messages: { role: string; content: { text: string }[] }[];
  };
  return {
    systemPrompt: getCurrentSystemPrompt(context.messages as never) ?? "",
    userText: context.messages.find((m) => m.role === "user")?.content[0]?.text ?? "",
  };
}

const scratchLine = () =>
  `Write work files and temporary files under the scratch directory: ${W}/tmp.`;
const readRootRule = () => `the rule ".": "read" in ${W}/.pi/access-rules.yaml`;

describe("reviewShellCommand — the access rules decide by where a command runs", () => {
  it("lets cd tmp && echo x > out write in the scratch directory of a read-only root", async () => {
    const { confirm, result } = review("cd tmp && echo x > out", {
      paths: ["tmp", "out"],
      reads: ["tmp"],
    });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("blocks cd tmp; echo x > out, which also writes out in the read-only root, and hints at &&", async () => {
    const command = "cd tmp; echo x > out";
    const { confirm, result } = review(command, { paths: ["tmp", "out"], reads: ["tmp"] });
    expect(await result).toEqual({
      block: true,
      reason:
        `Shell sandbox: blocked "${command}" — [access rules] the command needs write access to ` +
        `"${W}/out" (written "out"), which is read-only: ${readRootRule()}. ${scratchLine()} ` +
        `A command after "cd tmp" joined by ";", a newline or "|| return" also runs in ${W} when ` +
        `that cd fails, so the path was checked from there too. Join them with && ` +
        `("cd tmp && …") to run the command only after the cd succeeds.`,
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("blocks the same write after a newline", async () => {
    const outcome = await review("cd tmp\necho x > out", { paths: ["tmp", "out"], reads: ["tmp"] })
      .result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).toContain(`"${W}/out"`);
    expect(outcome?.reason).toContain('("cd tmp && …")');
  });

  it("finds the redirect target from the parse even when the judge reports no path", async () => {
    const outcome = await review("cd tmp; echo x > out").result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).toContain(`needs write access to "${W}/out"`);
    expect(await review("cd tmp && echo x > out").result).toBeUndefined();
  });

  it.each(["omitted", "no-rules-file"] as const)(
    "lets cd tmp; echo x > out through when the rules are %s",
    async (rules) => {
      const { confirm, result } = review("cd tmp; echo x > out", {
        rules,
        paths: ["tmp", "out"],
      });
      expect(await result).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it("translates an MSYS cd target through the mount table before following it", async () => {
    const allowed = review("cd /work/tmp && echo x > out", {
      paths: ["/work/tmp", "out"],
      reads: ["/work/tmp"],
      workMount: true,
    });
    expect(await allowed.result).toBeUndefined();
    const outcome = await review("cd /work/tmp; echo x > out", {
      paths: ["/work/tmp", "out"],
      reads: ["/work/tmp"],
      workMount: true,
    }).result;
    expect(outcome?.reason).toContain(`needs write access to "${W}/out"`);
    expect(outcome?.reason).toContain('("cd /work/tmp && …")');
    const intoReadOnly = await review("cd /work/docs && echo x > out", {
      paths: ["/work/docs", "out"],
      reads: ["/work/docs"],
      workMount: true,
    }).result;
    expect(intoReadOnly?.reason).toContain(`needs write access to "${W}/docs/out"`);
    const absolute = await review("echo x > /work/docs/x.txt", {
      paths: ["/work/docs/x.txt"],
      workMount: true,
    }).result;
    expect(absolute?.reason).toContain(
      `needs write access to "${W}/docs/x.txt" (written "/work/docs/x.txt")`,
    );
  });

  it("adds no && hint when the command runs in the read-only directory on every path", async () => {
    const outcome = await review("echo x > out", { paths: ["out"] }).result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).not.toContain("&&");
  });
});

describe("reviewShellCommand — the access each path needs", () => {
  it("blocks a write only the judge reports, resolving it from every command's start", async () => {
    const command = "python gen.py";
    const { confirm, result } = review(command, {
      paths: ["gen.py", "docs/out.txt"],
      reads: ["gen.py"],
    });
    expect(await result).toEqual({
      block: true,
      reason:
        `Shell sandbox: blocked "${command}" — [access rules] the command needs write access to ` +
        `"${W}/docs/out.txt" (written "docs/out.txt"), which is read-only: ${readRootRule()}. ` +
        `${scratchLine()}`,
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("blocks the same write when the command could not be parsed", async () => {
    const outcome = await review("python gen.py", {
      paths: ["gen.py", "docs/out.txt"],
      reads: ["gen.py"],
      prepass: false,
    }).result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).toContain(`"${W}/docs/out.txt"`);
  });

  it("lets the same command through without rules", async () => {
    const outcome = await review("python gen.py", {
      rules: "omitted",
      paths: ["gen.py", "docs/out.txt"],
    }).result;
    expect(outcome).toBeUndefined();
  });

  it("reads a path the judge lists in reads and writes one it leaves out", async () => {
    const read = review("cat docs/readme.md", {
      paths: ["docs/readme.md"],
      reads: ["docs/readme.md"],
    });
    expect(await read.result).toBeUndefined();
    const written = await review("cat docs/readme.md", { paths: ["docs/readme.md"] }).result;
    expect(
      written?.reason,
      "a path missing from reads counts as written, the safe side for a forgotten entry",
    ).toContain(`needs write access to "${W}/docs/readme.md"`);
  });

  it("reads the target of < from the parse", async () => {
    expect(await review("wc -l < docs/readme.md").result).toBeUndefined();
  });

  it("takes the parse's write over the judge's read for the same path", async () => {
    const outcome = await review("echo x > docs/readme.md", {
      paths: ["docs/readme.md"],
      reads: ["docs/readme.md"],
    }).result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).toContain(`needs write access to "${W}/docs/readme.md"`);
  });

  it("takes the judge's write over the parse's read for the same path", async () => {
    const outcome = await review("cd docs && ls", { paths: ["docs"] }).result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).toContain(`needs write access to "${W}/docs"`);
    expect(
      await review("cd docs && ls", { paths: ["docs"], reads: ["docs"] }).result,
    ).toBeUndefined();
  });

  it("blocks a read under a no-access path", async () => {
    const outcome = await review("cat secret/key.txt", {
      paths: ["secret/key.txt"],
      reads: ["secret/key.txt"],
    }).result;
    expect(outcome?.reason).toBe(
      `Shell sandbox: blocked "cat secret/key.txt" — [access rules] the command needs read ` +
        `access to "${W}/secret/key.txt" (written "secret/key.txt"), which is no-access: the rule ` +
        `"secret": "none" in ${W}/.pi/access-rules.yaml. ${scratchLine()}`,
    );
  });

  it("lets an absolute write into the scratch directory through", async () => {
    const target = `${W}/tmp/out.txt`;
    expect(await review(`echo x > ${target}`, { paths: [target] }).result).toBeUndefined();
  });

  it("still applies the rules to a command the bundled-tooling exemption covers", async () => {
    const options = {
      paths: [path.join(BUNDLED_ROOT, "bin", "llmwiki"), "wiki/x.md"],
      reads: [path.join(BUNDLED_ROOT, "bin", "llmwiki")],
      verdict: "irreversible",
      reason: "writes to a store git does not track",
    };
    const ruled = review(EXEMPT_SHAPE, options);
    const outcome = await ruled.result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).toContain(`needs write access to "${W}/wiki/x.md"`);
    expect(ruled.confirm).not.toHaveBeenCalled();

    const unruled = review(EXEMPT_SHAPE, { ...options, rules: "omitted" });
    expect(await unruled.result).toBeUndefined();
    expect(unruled.confirm).not.toHaveBeenCalled();
  });
});

describe("reviewShellCommand — a start directory the parser cannot follow", () => {
  it("asks about a relative path after cd - and blocks when the user refuses", async () => {
    const asked = review("cd -; cat notes.txt", {
      rules: "write-root",
      paths: ["notes.txt"],
      reads: ["notes.txt"],
      confirmResult: false,
    });
    expect(await asked.result).toEqual({ block: true, reason: "Blocked by user" });
    expect(asked.confirm).toHaveBeenCalledTimes(1);
    const [title, body] = asked.confirm.mock.calls[0]!;
    expect(title).toBe("Command effect could not be determined");
    expect(body).toBe(
      "cd -; cat notes.txt\n\nRelative path(s) — notes.txt — cannot be checked against the " +
        "access rules: they follow a directory change the command parser cannot follow, so " +
        "where they land is known only when the command runs.",
    );
  });

  it("lets the command through when the user allows it", async () => {
    const allowed = review("cd -; cat notes.txt", {
      rules: "write-root",
      paths: ["notes.txt"],
      reads: ["notes.txt"],
    });
    expect(await allowed.result).toBeUndefined();
    expect(allowed.confirm).toHaveBeenCalledTimes(1);
  });

  it("does not ask about an absolute path after cd -", async () => {
    const target = `${W}/notes.txt`;
    const { confirm, result } = review(`cd -; cat ${target}`, {
      rules: "write-root",
      paths: [target],
      reads: [target],
    });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("blocks without asking when a start it can follow is short", async () => {
    const { confirm, result } = review("cd -; echo x > out", { paths: ["out"] });
    expect((await result)?.reason).toContain(`needs write access to "${W}/out"`);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does not ask without rules", async () => {
    const { confirm, result } = review("cd -; cat notes.txt", {
      rules: "omitted",
      paths: ["notes.txt"],
    });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("reviewShellCommand — restricted paths the judge says a command reaches", () => {
  it("asks in its own dialog, listing the paths and the judge's reason", async () => {
    const { confirm, result } = review("grep -rn token .", {
      paths: ["."],
      reads: ["."],
      restricted: [`${W}/secret`],
      reason: "grep -r searches every file under the current directory, secret included.",
    });
    expect(await result).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]).toEqual([
      RESTRICTED_PATHS_HEADING,
      `grep -rn token .\n\nThe reviewer says this command reaches these paths against the access ` +
        `rules:\n  ${W}/secret (no access)\n\ngrep -r searches every file under the current ` +
        `directory, secret included.`,
    ]);
  });

  it("blocks when the user refuses", async () => {
    const { result } = review("grep -rn token .", {
      paths: ["."],
      reads: ["."],
      restricted: [`${W}/secret`],
      confirmResult: false,
    });
    expect(await result).toEqual({
      block: true,
      reason: `Blocked by user — the command reaches paths the access rules restrict: ${W}/secret`,
    });
  });

  it("labels a read-only path", async () => {
    const { confirm, result } = review("git checkout main", { restricted: [W] });
    expect(await result).toBeUndefined();
    expect(confirm.mock.calls[0]![1]).toContain(`\n  ${W} (read-only)`);
  });

  it("does not ask about a writable path inside a restricted one", async () => {
    const { confirm, result } = review("make", { restricted: [`${W}/tmp`] });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("lists only the restricted paths that the rules restrict", async () => {
    const { confirm, result } = review("grep -rn token .", {
      paths: ["."],
      reads: ["."],
      restricted: [`${W}/tmp`, `${W}/secret`],
    });
    expect(await result).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
    const body = confirm.mock.calls[0]![1];
    expect(body).toContain(`\n  ${W}/secret (no access)`);
    expect(body).not.toContain(`${W}/tmp`);
  });

  it("asks before the verdict confirmation and then asks that one too", async () => {
    const { confirm, result } = review("rm -rf build", {
      rules: "write-root",
      paths: ["build"],
      restricted: [`${W}/secret`],
      verdict: "irreversible",
      reason: "removes build",
    });
    expect(await result).toBeUndefined();
    expect(confirm.mock.calls.map(([title]) => title)).toEqual([
      RESTRICTED_PATHS_HEADING,
      "Irreversible command detected",
    ]);
  });
});

describe("reviewShellCommand — powershell commands and the access rules", () => {
  it("blocks a write into the read-only root", async () => {
    const command = "Set-Content -Path docs\\x.txt -Value hi";
    const outcome = await review(command, { dialect: "powershell", paths: ["docs\\x.txt"] }).result;
    expect(outcome).toEqual({
      block: true,
      reason:
        `Shell sandbox: blocked "${command}" — [access rules] the command needs write access to ` +
        `"${W}/docs/x.txt" (written "docs\\x.txt"), which is read-only: ${readRootRule()}. ` +
        `${scratchLine()}`,
    });
  });

  it("lets a read through", async () => {
    const outcome = await review("Get-Content docs\\readme.md", {
      dialect: "powershell",
      paths: ["docs\\readme.md"],
      reads: ["docs\\readme.md"],
    }).result;
    expect(outcome).toBeUndefined();
  });

  it("resolves a relative path from the working place, even after Set-Location", async () => {
    const outcome = await review("Set-Location tmp; Set-Content out hi", {
      dialect: "powershell",
      paths: ["tmp", "out"],
      reads: ["tmp"],
    }).result;
    expect(
      outcome?.reason,
      "powershell has no parse, so the judge's restricted list is what follows Set-Location",
    ).toContain(`needs write access to "${W}/out"`);
    expect(outcome?.reason).not.toContain("&&");
  });

  it("lets an absolute write into the scratch directory through", async () => {
    const target = `${W}/tmp/out.txt`;
    const outcome = await review(`Set-Content ${target} hi`, {
      dialect: "powershell",
      paths: [target],
    }).result;
    expect(outcome).toBeUndefined();
  });

  it("asks about restricted paths and drops the writable ones", async () => {
    const { confirm, result } = review("Get-ChildItem -Recurse | Select-String token", {
      dialect: "powershell",
      restricted: [`${W}/tmp`, `${W}/secret`],
      confirmResult: false,
    });
    expect((await result)?.reason).toBe(
      `Blocked by user — the command reaches paths the access rules restrict: ${W}/secret`,
    );
    expect(confirm.mock.calls[0]![0]).toBe(RESTRICTED_PATHS_HEADING);
  });

  it("lets the blocked write through without rules", async () => {
    const outcome = await review("Set-Content -Path docs\\x.txt -Value hi", {
      dialect: "powershell",
      rules: "omitted",
      paths: ["docs\\x.txt"],
    }).result;
    expect(outcome).toBeUndefined();
  });
});

describe("reviewShellCommand — the judge is told the rules in effect", () => {
  it("sends contract v2 with the rules of the roots", async () => {
    await review("ls", { reads: [] }).result;
    const { userText } = sentToJudge();
    expect(userText).toContain(
      `Restricted paths (absolute, as the access rules give them):\nNo access:\n  ${W}/secret\n` +
        `Read-only:\n  ${W}\nWritable inside those (not restricted):\n  ${W}/tmp\n`,
    );
  });

  it("blocks a response without reads when rules are in effect", async () => {
    resultMock.mockResolvedValueOnce({
      content: [{ type: "text", text: JSON.stringify({ paths: [], verdict: "ok", reason: "" }) }],
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const outcome = await reviewShellCommand({
        command: "ls",
        rawCommand: "ls",
        toolName: "bash",
        toolCallId: "call-1",
        allowedRoots: [ws],
        bundledRoots: [],
        mode: "single",
        ctx: {
          cwd: ws,
          model: { id: "fake-review-model" },
          hasUI: true,
          ui: { confirm: vi.fn() },
          sessionManager: { getSessionName: () => "s", getSessionId: () => "0123456789abcdef" },
          modelRegistry: {
            getApiKeyAndHeaders: vi.fn().mockResolvedValue({ ok: true, apiKey: "test-key" }),
            find: vi.fn(),
            getProvider: vi.fn().mockReturnValue(fakeProvider),
          },
        } as never,
        isPathAllowed: isBashPathAllowed,
        dialect: "bash",
        accessRoots: [compiled(READ_ROOT)],
      });
      expect(outcome).toEqual({
        block: true,
        reason:
          "Shell sandbox: review model failed to analyze command — the review response's reads were not a string array",
      });
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("reviewShellCommand — without rules every decision stays as it was", () => {
  const cases: [string, ReviewOptions][] = [
    ["cd tmp; echo x > out", { paths: ["tmp", "out"] }],
    ["python gen.py", { paths: ["gen.py", "docs/out.txt"] }],
    ["cat secret/key.txt", { paths: ["secret/key.txt"] }],
    ["cd -; cat notes.txt", { paths: ["notes.txt"] }],
    ["rm -rf build", { paths: ["build"], verdict: "irreversible", reason: "removes build" }],
    ['echo x > "$OUT"', {}],
    ["Set-Content -Path docs\\x.txt -Value hi", { dialect: "powershell", paths: ["docs\\x.txt"] }],
    [
      "Remove-Item -Recurse build",
      { dialect: "powershell", paths: ["build"], verdict: "undetermined", reason: "r" },
    ],
  ];

  it.each(cases)(
    "gives %s the same outcome, dialogs and judge request with no rules file as with no reader",
    async (command, options) => {
      const omitted = review(command, { ...options, rules: "omitted" });
      const omittedOutcome = await omitted.result;
      const omittedSent = sentToJudge();
      const unruled = review(command, { ...options, rules: "no-rules-file" });
      const unruledOutcome = await unruled.result;
      const unruledSent = sentToJudge();
      expect(unruledOutcome).toEqual(omittedOutcome);
      expect(unruled.confirm.mock.calls).toEqual(omitted.confirm.mock.calls);
      expect(unruledSent).toEqual(omittedSent);
      expect(unruledSent.userText).not.toContain("Restricted paths");
    },
  );
});
