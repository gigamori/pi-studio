import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { answerWith, requestOf } from "./shell-review-decider-test-support.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const vscodeMock = (await import("vscode")) as unknown as {
  __setWorkspace: (folders: unknown, config?: Record<string, unknown>) => void;
};

const NODE_MODULES = path.join(process.cwd(), "node_modules");
const locate = (name: string) =>
  name === "tree-sitter-bash.wasm"
    ? path.join(NODE_MODULES, "tree-sitter-bash", name)
    : path.join(NODE_MODULES, "web-tree-sitter", name);

const READ_ROOT: AccessRuleFile = {
  version: 1,
  scratchDir: "tmp",
  rules: [{ path: ".", access: "read" }],
};

const PARTLY_READ_ROOT: AccessRuleFile = {
  version: 1,
  scratchDir: "tmp",
  rules: [
    { path: "docs", access: "read" },
    { path: "secret", access: "none" },
  ],
};

const posix = (p: string) => p.replace(/\\/g, "/");

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
}

function makeRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "t@t"]);
  git(dir, ["config", "user.name", "t"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  writeFileSync(path.join(dir, "README.md"), "readme\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-qm", "init"]);
}

let base: string;
let repo: string;
let R: string;
let mono: string;
let pkg: string;
let outer: string;
let inner: string;

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "shell-access-git-")));
  repo = path.join(base, "repo");
  makeRepo(repo);
  for (const dir of ["tmp", "docs", "secret"]) mkdirSync(path.join(repo, dir), { recursive: true });
  git(repo, ["worktree", "add", "-q", "-b", "wt", path.join(repo, "tmp", "wt")]);
  R = posix(repo);

  mono = path.join(base, "mono");
  makeRepo(mono);
  pkg = path.join(mono, "pkg");
  mkdirSync(path.join(pkg, "tmp"), { recursive: true });

  outer = path.join(base, "outer");
  makeRepo(outer);
  inner = path.join(outer, "inner");
  makeRepo(inner);
  mkdirSync(path.join(inner, "tmp"), { recursive: true });
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

const THRESHOLD = 0.4;
const QUIET_SCORES = { v1: 0.1, v2: 0.1 };
const ACCESS_QIDS = ["f3_ro", "f3_na"];

beforeEach(() => {
  vi.mocked(classifyWithRole).mockReset();
  vscodeMock.__setWorkspace(undefined);
});

function compiled(root: string, file: AccessRuleFile | undefined): CompiledAccessRoot {
  const result = compileAccessRoot(root, file);
  if (!result.ok) throw new Error(result.reason);
  return result.root;
}

type RulesCase = "ruled" | "no-rules-file" | "omitted";

interface ReviewOptions {
  cwd?: string;
  file?: AccessRuleFile;
  rules?: RulesCase;
  dialect?: "bash" | "powershell";
  scores?: Record<string, number>;
  confirmResult?: boolean;
  workMount?: boolean;
}

function review(command: string, options: ReviewOptions = {}) {
  const cwd = options.cwd ?? repo;
  const rules = options.rules ?? "ruled";
  const accessRoots =
    rules === "omitted"
      ? undefined
      : [compiled(cwd, rules === "ruled" ? (options.file ?? READ_ROOT) : undefined)];
  vi.mocked(classifyWithRole).mockImplementation(answerWith(options.scores ?? QUIET_SCORES));
  const confirm = vi.fn((_title: string, _body: string) =>
    Promise.resolve(options.confirmResult ?? true),
  );
  const dialect = options.dialect ?? "bash";
  const result = reviewShellCommand({
    command,
    rawCommand: command,
    toolName: dialect,
    toolCallId: "call-1",
    allowedRoots: [base],
    bundledRoots: [],
    mode: "single",
    ctx: {
      cwd,
      hasUI: true,
      ui: { confirm },
      sessionManager: {
        getSessionName: () => "test-session",
        getSessionId: () => "0123456789abcdef",
      },
    } as never,
    isPathAllowed: dialect === "powershell" ? isPowerShellPathAllowed : isBashPathAllowed,
    dialect,
    prepass:
      dialect === "bash"
        ? { input: command, run: (input: string) => runBashPrepass(input, locate) }
        : undefined,
    accessRoots,
    mountInfoPromise:
      dialect === "bash" && options.workMount
        ? Promise.resolve({
            mounts: [
              { win: "C:/Program Files/Git", posix: "/", fstype: "ntfs", opts: "binary" },
              { win: R, posix: "/work", fstype: "ntfs", opts: "binary" },
            ],
            cygdrivePrefix: "/",
          })
        : undefined,
  });
  return { confirm, result };
}

function sentToDecider() {
  const request = requestOf(vi.mocked(classifyWithRole).mock.calls.at(-1)!);
  return { state: request.state, questions: request.questions };
}

const hitLineOf = (qid: string, score: number) =>
  `${QUESTION_META[qid]!.reason} (score ${score.toFixed(3)}, threshold ${THRESHOLD})`;
const flaggedTitle = SHELL_REVIEW_FLAGGED_HEADING;

const worktreeHint = (scratch: string) =>
  `Run git commands that change a checkout in a worktree under the scratch directory instead: ` +
  `create one with "git worktree add ${scratch}/<name>", then run them there ` +
  `("cd ${scratch}/<name> && git …").`;

const BLOCKED_IN_READ_ROOT: [string, ReviewOptions][] = [
  ["git commit -m x", {}],
  ["git add README.md", {}],
  ["git stash", {}],
];

describe("reviewShellCommand — git in a checkout that is read-only as a whole", () => {
  it("blocks git commit, naming the rule and pointing at a worktree under the scratch directory", async () => {
    const { confirm, result } = review("git commit -m x");
    expect(await result).toEqual({
      block: true,
      reason:
        `Shell sandbox: blocked "git commit -m x" — [access rules] "git commit" changes the work ` +
        `tree, index or HEAD of the checkout at "${R}", which is read-only: the rule ".": "read" ` +
        `in ${R}/.pi/access-rules.yaml. ${worktreeHint(`${R}/tmp`)}`,
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each(BLOCKED_IN_READ_ROOT)("blocks %s", async (command, options) => {
    const outcome = await review(command, options).result;
    expect(outcome?.block).toBe(true);
    expect(outcome?.reason).toContain(
      `changes the work tree, index or HEAD of the checkout at "${R}"`,
    );
  });

  it.each(["git status", "git log --oneline -5", "git diff HEAD", "git --version"])(
    "lets %s through",
    async (command) => {
      const { confirm, result } = review(command);
      expect(await result).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it("blocks git run in the scratch directory itself, which is still the read-only checkout", async () => {
    const outcome = await review("cd tmp && git commit -m x").result;
    expect(outcome?.reason).toContain(`of the checkout at "${R}", which is read-only`);
  });

  it("blocks a subcommand that is not literal", async () => {
    const outcome = await review("git $SUB").result;
    expect(outcome?.reason).toContain(`"git $SUB" changes the work tree, index or HEAD`);
  });

  it("follows an MSYS -C target through the mount table", async () => {
    expect(
      await review("git -C /work/tmp/wt commit -m x", { workMount: true }).result,
    ).toBeUndefined();
    const outcome = await review("git -C /work commit -m x", { workMount: true }).result;
    expect(outcome?.reason).toContain(`of the checkout at "${R}", which is read-only`);
  });
});

describe("reviewShellCommand — git in a worktree under the scratch directory", () => {
  it.each([
    "cd tmp/wt && git commit -m x",
    "cd tmp/wt && git add README.md",
    "cd tmp/wt && git stash",
    "git -C tmp/wt commit -m x",
  ])("lets %s through", async (command) => {
    const { confirm, result } = review(command);
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("lets git -C with the absolute worktree path through", async () => {
    const target = `${R}/tmp/wt`;
    expect(await review(`git -C ${target} commit -m x`).result).toBeUndefined();
  });

  it("blocks the same commit after cd tmp/wt joined by ;, which also runs in the read-only checkout", async () => {
    const outcome = await review("cd tmp/wt; git commit -m x").result;
    expect(outcome?.reason).toContain(`of the checkout at "${R}", which is read-only`);
  });

  it("lets git worktree add make a worktree under the scratch directory", async () => {
    const { confirm, result } = review("git worktree add tmp/wt2 -b wt2");
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks about git worktree add into a read-only path when the decider flags it", async () => {
    const command = "git worktree add docs/wt3 -b wt3";
    const { confirm, result } = review(command, { scores: { f3_ro: 0.9 } });
    expect(await result).toBeUndefined();
    expect(confirm.mock.calls).toEqual([
      [flaggedTitle, `${command}\n\n${hitLineOf("f3_ro", 0.9)}`],
    ]);
  });
});

describe("reviewShellCommand — which checkout a git command changes", () => {
  it("does not stop git in a checkout whose root is writable with read-only paths inside", async () => {
    for (const [command, options] of BLOCKED_IN_READ_ROOT) {
      const { confirm, result } = review(command, { ...options, file: PARTLY_READ_ROOT });
      expect(await result, command).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
    }
  });

  it("blocks git in a read-only workspace root that is a folder inside a larger checkout", async () => {
    const outcome = await review("git commit -m x", { cwd: pkg }).result;
    const P = posix(pkg);
    expect(outcome?.reason).toBe(
      `Shell sandbox: blocked "git commit -m x" — [access rules] "git commit" changes the work ` +
        `tree, index or HEAD of the checkout at "${posix(mono)}", which holds the workspace root ` +
        `"${P}", read-only as a whole: the rule ".": "read" in ${P}/.pi/access-rules.yaml. ` +
        `${worktreeHint(`${P}/tmp`)}`,
    );
  });

  it("does not count a read-only workspace root that is a repository of its own inside the checkout", async () => {
    const O = posix(outer);
    const { confirm, result } = review(`git -C ${O} commit -m x`, { cwd: inner });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
    const own = await review("git commit -m x", { cwd: inner }).result;
    expect(own?.reason).toContain(`of the checkout at "${posix(inner)}", which is read-only`);
  });

  it("asks when git runs after a directory change the parser cannot follow, and blocks on refusal", async () => {
    const command = "cd - && git commit -m x";
    const asked = review(command, { file: PARTLY_READ_ROOT, confirmResult: false });
    expect(await asked.result).toEqual({ block: true, reason: "Blocked by user" });
    expect(asked.confirm.mock.calls).toEqual([
      [
        flaggedTitle,
        `${command}\n\nGit command(s) that change a checkout — git commit — run after a directory ` +
          `change the command parser cannot follow, so whether the checkout they change is ` +
          `read-only cannot be checked against the access rules.`,
      ],
    ]);
    const allowed = review(command, { file: PARTLY_READ_ROOT });
    expect(await allowed.result).toBeUndefined();
    expect(allowed.confirm).toHaveBeenCalledTimes(1);
  });

  it("does not ask about a subcommand that leaves the checkout alone after such a change", async () => {
    const { confirm, result } = review("cd - && git status");
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("leaves powershell git to the decider", async () => {
    const quiet = review("git commit -m x", { dialect: "powershell" });
    expect(await quiet.result).toBeUndefined();
    expect(quiet.confirm).not.toHaveBeenCalled();
    for (const qid of ["f3_ro"]) {
      expect(sentToDecider().questions, qid).toHaveProperty(qid);
    }
    for (const qid of ["f3_na"]) {
      expect(sentToDecider().questions, qid).not.toHaveProperty(qid);
    }
    const flagged = review("git commit -m x", { dialect: "powershell", scores: { f3_ro: 0.9 } });
    expect(await flagged.result).toBeUndefined();
    expect(flagged.confirm.mock.calls).toEqual([
      [flaggedTitle, `git commit -m x\n\n${hitLineOf("f3_ro", 0.9)}`],
    ]);
  });
});

describe("reviewShellCommand — git without rules stays as it was", () => {
  const cases: [string, ReviewOptions][] = [
    ...BLOCKED_IN_READ_ROOT,
    ["cd - && git commit -m x", {}],
    ["git worktree add docs/wt3 -b wt3", {}],
    ["git -C /work commit -m x", { workMount: true }],
  ];

  it.each(cases)(
    "lets %s through with the same decider request with no rules file as with no reader",
    async (command, options) => {
      const omitted = review(command, { ...options, rules: "omitted" });
      const omittedOutcome = await omitted.result;
      const omittedSent = sentToDecider();
      const unruled = review(command, { ...options, rules: "no-rules-file" });
      const unruledOutcome = await unruled.result;
      const unruledSent = sentToDecider();
      expect(omittedOutcome).toBeUndefined();
      expect(unruledOutcome).toBeUndefined();
      expect(unruled.confirm.mock.calls).toEqual(omitted.confirm.mock.calls);
      expect(omitted.confirm).not.toHaveBeenCalled();
      expect(unruledSent).toEqual(omittedSent);
      for (const qid of ACCESS_QIDS) expect(unruledSent.questions, qid).not.toHaveProperty(qid);
    },
  );
});
