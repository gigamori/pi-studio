import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
        get: (k: string, d?: unknown) =>
          k in state.config
            ? state.config[k]
            : k === "workspaceSandbox.shellReviewEngine"
              ? "decider"
              : d,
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

vi.mock("@gigamori/pi-decision-models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gigamori/pi-decision-models")>();
  return { ...actual, classifyWithRole: vi.fn() };
});

await import("../vscode-platform.ts");
const { reviewShellCommand, SHELL_REVIEW_FLAGGED_HEADING } = await import("./shell-review.ts");
const { classifyWithRole } = await import("@gigamori/pi-decision-models");
const { QUESTION_META } = await import("./shell-review-questions.ts");
const { compileAccessRoot } = await import("./access-rules.ts");
const { runBashPrepass } = await import("./bash-prepass.ts");
const { isBashPathAllowed, isPowerShellPathAllowed } = await import("./workspace-sandbox.ts");
import type { AccessRuleFile, CompiledAccessRoot } from "./access-rules.ts";
import type { DecisionFailureCause } from "@gigamori/pi-decision-models";
import { deciderFailureReason } from "./shell-review-decider.ts";
import { answerWith, failWith, requestOf } from "./shell-review-decider-test-support.ts";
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

const THRESHOLD = 0.4;
const QUIET_SCORES = { v1: 0.1, v2: 0.1 };
const ACCESS_QIDS = ["f3_ro", "f3_na"];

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

beforeEach(() => {
  vi.mocked(classifyWithRole).mockReset();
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
  scores?: Record<string, number>;
  failure?: { cause: DecisionFailureCause; detail: string };
  prepass?: boolean;
  confirmResult?: boolean;
  workMount?: boolean;
  config?: Record<string, unknown>;
}

const workMountInfo = () => ({
  mounts: [
    { win: "C:/Program Files/Git", posix: "/", fstype: "ntfs", opts: "binary" },
    { win: W, posix: "/work", fstype: "ntfs", opts: "binary" },
  ],
  cygdrivePrefix: "/",
});

function review(command: string, options: ReviewOptions = {}) {
  vscodeMock.__setWorkspace(undefined, options.config ?? {});
  const rules = options.rules ?? "read-root";
  const accessRoots = rootsFor(rules);
  vi.mocked(classifyWithRole).mockImplementation(
    options.failure
      ? failWith(options.failure.cause, options.failure.detail)
      : answerWith(options.scores ?? QUIET_SCORES),
  );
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
      hasUI: true,
      ui: { confirm },
      sessionManager: {
        getSessionName: () => "test-session",
        getSessionId: () => "0123456789abcdef",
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

function sentToDecider() {
  const request = requestOf(vi.mocked(classifyWithRole).mock.calls.at(-1)!);
  return { state: request.state, questions: request.questions };
}

const hitLineOf = (qid: string, score: number, threshold = THRESHOLD) =>
  `${QUESTION_META[qid]!.reason} (score ${score.toFixed(3)}, threshold ${threshold})`;
const flaggedTitle = SHELL_REVIEW_FLAGGED_HEADING;

const scratchLine = () =>
  `Write work files and temporary files under the scratch directory: ${W}/tmp.`;
const readRootRule = () => `the rule ".": "read" in ${W}/.pi/access-rules.yaml`;

describe("reviewShellCommand — the access rules decide by where a command runs", () => {
  it("lets cd tmp && echo x > out write in the scratch directory of a read-only root", async () => {
    const { confirm, result } = review("cd tmp && echo x > out");
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("blocks cd tmp; echo x > out, which also writes out in the read-only root, and hints at &&", async () => {
    const command = "cd tmp; echo x > out";
    const { confirm, result } = review(command);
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
    const outcome = await review("cd tmp\necho x > out").result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).toContain(`"${W}/out"`);
    expect(outcome?.reason).toContain('("cd tmp && …")');
  });

  it("finds the redirect target from the parse", async () => {
    const outcome = await review("cd tmp; echo x > out").result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).toContain(`needs write access to "${W}/out"`);
    expect(await review("cd tmp && echo x > out").result).toBeUndefined();
  });

  it.each(["omitted", "no-rules-file"] as const)(
    "lets cd tmp; echo x > out through when the rules are %s",
    async (rules) => {
      const { confirm, result } = review("cd tmp; echo x > out", { rules });
      expect(await result).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it("translates an MSYS cd target through the mount table before following it", async () => {
    const allowed = review("cd /work/tmp && echo x > out", { workMount: true });
    expect(await allowed.result).toBeUndefined();
    const outcome = await review("cd /work/tmp; echo x > out", { workMount: true }).result;
    expect(outcome?.reason).toContain(`needs write access to "${W}/out"`);
    expect(outcome?.reason).toContain('("cd /work/tmp && …")');
    const intoReadOnly = await review("cd /work/docs && echo x > out", { workMount: true }).result;
    expect(intoReadOnly?.reason).toContain(`needs write access to "${W}/docs/out"`);
    const absolute = await review("echo x > /work/docs/x.txt", { workMount: true }).result;
    expect(absolute?.reason).toContain(
      `needs write access to "${W}/docs/x.txt" (written "/work/docs/x.txt")`,
    );
  });

  it("adds no && hint when the command runs in the read-only directory on every path", async () => {
    const outcome = await review("echo x > out").result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).not.toContain("&&");
  });
});

describe("reviewShellCommand — the access each path needs", () => {
  it("reads the target of < from the parse", async () => {
    expect(await review("wc -l < docs/readme.md").result).toBeUndefined();
  });

  it("reads the target of cd from the parse", async () => {
    expect(await review("cd docs && ls").result).toBeUndefined();
  });

  it("takes the write over the read for the same path in one command", async () => {
    const outcome = await review("cat < docs/readme.md > docs/readme.md").result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).toContain(`needs write access to "${W}/docs/readme.md"`);
  });

  it("blocks a read under a no-access path", async () => {
    const outcome = await review("wc -l < secret/key.txt").result;
    expect(outcome?.reason).toBe(
      `Shell sandbox: blocked "wc -l < secret/key.txt" — [access rules] the command needs read ` +
        `access to "${W}/secret/key.txt" (written "secret/key.txt"), which is no-access: the rule ` +
        `"secret": "none" in ${W}/.pi/access-rules.yaml. ${scratchLine()}`,
    );
  });

  it("lets an absolute write into the scratch directory through", async () => {
    const target = `${W}/tmp/out.txt`;
    expect(await review(`echo x > ${target}`).result).toBeUndefined();
  });

  it("does not find a write the parse has no path position for", async () => {
    const { confirm, result } = review("python gen.py");
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("still applies the rules to a command the bundled-tooling exemption covers", async () => {
    const command = `${EXEMPT_SHAPE} > docs/log.txt`;
    const ruled = review(command, { scores: { v1: 0.9 } });
    const outcome = await ruled.result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).toContain(`needs write access to "${W}/docs/log.txt"`);
    expect(ruled.confirm).not.toHaveBeenCalled();
  });

  it("skips the irreversibility reason of an exempt command but still asks about an access hit", async () => {
    const ruled = review(EXEMPT_SHAPE, { scores: { v1: 0.9, f3_ro: 0.8 } });
    expect(await ruled.result).toBeUndefined();
    expect(ruled.confirm.mock.calls).toEqual([
      [flaggedTitle, `${EXEMPT_SHAPE}\n\n${hitLineOf("f3_ro", 0.8)}`],
    ]);

    const unruled = review(EXEMPT_SHAPE, { rules: "omitted", scores: { v1: 0.9 } });
    expect(await unruled.result).toBeUndefined();
    expect(unruled.confirm).not.toHaveBeenCalled();
  });
});

describe("reviewShellCommand — a start directory the parser cannot follow", () => {
  it("asks about a relative path after cd - and blocks when the user refuses", async () => {
    const asked = review("cd -; wc -l < notes.txt", {
      rules: "write-root",
      confirmResult: false,
    });
    expect(await asked.result).toEqual({ block: true, reason: "Blocked by user" });
    expect(asked.confirm).toHaveBeenCalledTimes(1);
    const [title, body] = asked.confirm.mock.calls[0]!;
    expect(title).toBe(flaggedTitle);
    expect(body).toBe(
      "cd -; wc -l < notes.txt\n\nRelative path(s) — notes.txt — cannot be checked against the " +
        "access rules: they follow a directory change the command parser cannot follow, so " +
        "where they land is known only when the command runs.",
    );
  });

  it("lets the command through when the user allows it", async () => {
    const allowed = review("cd -; wc -l < notes.txt", { rules: "write-root" });
    expect(await allowed.result).toBeUndefined();
    expect(allowed.confirm).toHaveBeenCalledTimes(1);
  });

  it("does not ask about an absolute path after cd -", async () => {
    const target = `${W}/notes.txt`;
    const { confirm, result } = review(`cd -; wc -l < ${target}`, { rules: "write-root" });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("blocks without asking when a start it can follow is short", async () => {
    const { confirm, result } = review("cd -; echo x > out");
    expect((await result)?.reason).toContain(`needs write access to "${W}/out"`);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does not ask without rules", async () => {
    const { confirm, result } = review("cd -; wc -l < notes.txt", { rules: "omitted" });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("reviewShellCommand — access hits of the decider", () => {
  it("asks in the one dialog, listing the hit line with its score and threshold", async () => {
    const { confirm, result } = review("grep -rn token .", {
      scores: { ...QUIET_SCORES, f3_na: 0.9 },
    });
    expect(await result).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]).toEqual([
      flaggedTitle,
      `grep -rn token .\n\n${hitLineOf("f3_na", 0.9)}`,
    ]);
  });

  it("blocks when the user refuses", async () => {
    const { result } = review("grep -rn token .", {
      scores: { f3_na: 0.9 },
      confirmResult: false,
    });
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
  });

  it.each(["f3_ro", "f3_na"])("flags a %s score at the threshold", async (qid) => {
    const { confirm, result } = review("make", { scores: { [qid]: THRESHOLD } });
    expect(await result).toBeUndefined();
    expect(confirm.mock.calls).toEqual([[flaggedTitle, `make\n\n${hitLineOf(qid, THRESHOLD)}`]]);
  });

  it("does not ask when every access score is under the threshold", async () => {
    const { confirm, result } = review("make", {
      scores: { f3_ro: 0.39, f3_na: 0.3999, f3_out: 0.1 },
    });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("lists every access hit in one dialog in the order of the scores", async () => {
    const { confirm, result } = review("grep -rn token .", {
      scores: { f3_ro: 0.85, f3_out: 0.2, f3_na: 0.75 },
    });
    expect(await result).toBeUndefined();
    expect(confirm.mock.calls).toEqual([
      [
        flaggedTitle,
        `grep -rn token .\n\n${hitLineOf("f3_ro", 0.85)}\n\n${hitLineOf("f3_na", 0.75)}`,
      ],
    ]);
  });

  it("asks once with the irreversibility line before the access line", async () => {
    const { confirm, result } = review("rm -rf build", {
      rules: "write-root",
      scores: { f3_na: 0.8, v1: 0.9 },
    });
    expect(await result).toBeUndefined();
    expect(confirm.mock.calls).toEqual([
      [flaggedTitle, `rm -rf build\n\n${hitLineOf("v1", 0.9)}\n\n${hitLineOf("f3_na", 0.8)}`],
    ]);
  });

  it("uses the threshold setting", async () => {
    const config = { "workspaceSandbox.shellReviewDeciderThreshold": 0.9 };
    const below = review("make", { scores: { f3_ro: 0.85 }, config });
    expect(await below.result).toBeUndefined();
    expect(below.confirm).not.toHaveBeenCalled();
    const at = review("make", { scores: { f3_ro: 0.95 }, config });
    expect(await at.result).toBeUndefined();
    expect(at.confirm.mock.calls).toEqual([
      [flaggedTitle, `make\n\n${hitLineOf("f3_ro", 0.95, 0.9)}`],
    ]);
  });
});

describe("reviewShellCommand — powershell commands and the access rules", () => {
  it("sends the access questions of the rules to the decider", async () => {
    await review("Set-Content -Path docs\\x.txt -Value hi", { dialect: "powershell" }).result;
    const { questions } = sentToDecider();
    for (const qid of ACCESS_QIDS) expect(questions, qid).toHaveProperty(qid);
  });

  it("asks about a write the decider flags in the read-only root", async () => {
    const command = "Set-Content -Path docs\\x.txt -Value hi";
    const { confirm, result } = review(command, {
      dialect: "powershell",
      scores: { f3_ro: 0.9 },
    });
    expect(await result).toBeUndefined();
    expect(confirm.mock.calls).toEqual([
      [flaggedTitle, `${command}\n\n${hitLineOf("f3_ro", 0.9)}`],
    ]);
  });

  it("blocks that write when the user refuses", async () => {
    const outcome = await review("Set-Content -Path docs\\x.txt -Value hi", {
      dialect: "powershell",
      scores: { f3_ro: 0.9 },
      confirmResult: false,
    }).result;
    expect(outcome).toEqual({ block: true, reason: "Blocked by user" });
  });

  it("lets a read through", async () => {
    const { confirm, result } = review("Get-Content docs\\readme.md", { dialect: "powershell" });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("makes no deterministic access check, so a write the decider does not flag goes through", async () => {
    const { confirm, result } = review("Set-Content -Path docs\\x.txt -Value hi", {
      dialect: "powershell",
    });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("blocks when the user refuses a no-access hit", async () => {
    const { confirm, result } = review("Get-ChildItem -Recurse | Select-String token", {
      dialect: "powershell",
      scores: { f3_na: 0.9 },
      confirmResult: false,
    });
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
    expect(confirm.mock.calls[0]![0]).toBe(flaggedTitle);
  });

  it("sends no access question without rules", async () => {
    const { confirm, result } = review("Set-Content -Path docs\\x.txt -Value hi", {
      dialect: "powershell",
      rules: "omitted",
    });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
    const { questions } = sentToDecider();
    for (const qid of ACCESS_QIDS) expect(questions, qid).not.toHaveProperty(qid);
  });
});

describe("reviewShellCommand — the decider is told the rules in effect", () => {
  it("sends the access questions of the rules of the roots", async () => {
    await review("ls").result;
    const { questions } = sentToDecider();
    for (const qid of ACCESS_QIDS) expect(questions, qid).toHaveProperty(qid);
    expect(questions.f3_na!.instructions).toContain("secret");
  });

  it("sends only the no-access questions when the rules name no read-only path", async () => {
    await review("ls", { rules: "write-root" }).result;
    const { questions } = sentToDecider();
    expect(questions).toHaveProperty("f3_na");
    expect(questions).not.toHaveProperty("f3_ro");
  });

  it("blocks when the decider fails, naming the cause", async () => {
    const outcome = await review("ls", {
      failure: { cause: "error", detail: "System One API error: HTTP 503" },
    }).result;
    expect(outcome).toEqual({
      block: true,
      reason: deciderFailureReason("error", "System One API error: HTTP 503"),
    });
  });
});

describe("reviewShellCommand — an access-rules block aborts the decider request", () => {
  it("aborts the request when the access rules block the command", async () => {
    const outcome = await review("cd tmp; echo x > out").result;
    expect(outcome?.block).toBe(true);
    expect(requestOf(vi.mocked(classifyWithRole).mock.calls[0]!).signal!.aborted).toBe(true);
  });

  it("leaves the request running when the command passes", async () => {
    expect(await review("cd tmp && echo x > out").result).toBeUndefined();
    expect(requestOf(vi.mocked(classifyWithRole).mock.calls[0]!).signal!.aborted).toBe(false);
  });
});

describe("reviewShellCommand — without rules every decision stays as it was", () => {
  const cases: [string, ReviewOptions][] = [
    ["cd tmp; echo x > out", {}],
    ["wc -l < secret/key.txt", {}],
    ["cd -; wc -l < notes.txt", {}],
    ["rm -rf build", { scores: { v1: 0.9 } }],
    ['echo x > "$OUT"', {}],
    ["Set-Content -Path docs\\x.txt -Value hi", { dialect: "powershell" }],
    ["Remove-Item -Recurse build", { dialect: "powershell", scores: { v1: 0.9 } }],
  ];

  it.each(cases)(
    "gives %s the same outcome, dialogs and decider request with no rules file as with no reader",
    async (command, options) => {
      const omitted = review(command, { ...options, rules: "omitted" });
      const omittedOutcome = await omitted.result;
      const omittedSent = sentToDecider();
      const unruled = review(command, { ...options, rules: "no-rules-file" });
      const unruledOutcome = await unruled.result;
      const unruledSent = sentToDecider();
      expect(unruledOutcome).toEqual(omittedOutcome);
      expect(unruled.confirm.mock.calls).toEqual(omitted.confirm.mock.calls);
      expect(unruledSent).toEqual(omittedSent);
      for (const qid of ACCESS_QIDS) expect(unruledSent.questions, qid).not.toHaveProperty(qid);
    },
  );
});
