import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { checkDecisionServer, classifyWithRole } from "@gigamori/pi-decision-models";
import { answerWith } from "./shell-review-decider-test-support.ts";

vi.mock("vscode", () => ({
  workspace: {
    workspaceFolders: undefined,
    getConfiguration: () => ({
      get: (k: string, d?: unknown) => (k === "workspaceSandbox.shellReviewEngine" ? "decider" : d),
    }),
  },
  window: {
    showWarningMessage: vi.fn(),
  },
}));

vi.mock("node:child_process", () => ({
  execFile: (
    _file: string,
    _args: string[],
    _options: unknown,
    callback: (err: Error | null, result?: { stdout: string; stderr: string }) => void,
  ) => {
    callback(null, { stdout: "", stderr: "" });
  },
}));

vi.mock("@gigamori/pi-decision-models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gigamori/pi-decision-models")>();
  return { ...actual, classifyWithRole: vi.fn(), checkDecisionServer: vi.fn() };
});

await import("../vscode-platform.ts");
const { reviewShellCommand } = await import("./shell-review.ts");
const { runBashPrepass } = await import("./bash-prepass.ts");

const CWD = path.join("C:", "ws", "bbb");
const NODE_MODULES = path.join(process.cwd(), "node_modules");
const locate = (name: string) =>
  name === "tree-sitter-bash.wasm"
    ? path.join(NODE_MODULES, "tree-sitter-bash", name)
    : path.join(NODE_MODULES, "web-tree-sitter", name);

const LOW_SCORES = { v1: 0.1, v2: 0.1 };
const IRREVERSIBLE = { v1: 0.9, v2: 0.1 };

const underRoots = (p: string, cwd: string, roots: string[]) => {
  const abs = path.resolve(cwd, p);
  return roots.some((r) => abs === r || abs.startsWith(r + path.sep));
};

let workDir = "";
let scratchDir = "";
let otherDir = "";
const slash = (p: string) => p.replace(/\\/g, "/");

beforeAll(() => {
  workDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pi-shared-decider-script-")));
  scratchDir = path.join(workDir, "scratch", "0123456789abcdef");
  otherDir = path.join(workDir, "writable");
  mkdirSync(scratchDir, { recursive: true });
  mkdirSync(otherDir, { recursive: true });
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

beforeEach(() => {
  vi.mocked(classifyWithRole).mockReset();
  vi.mocked(checkDecisionServer).mockReset();
});

function review(command: string, scores: Record<string, number>) {
  vi.mocked(classifyWithRole).mockImplementation(answerWith(scores));
  const confirm = vi.fn().mockResolvedValue(true);
  const unused = () => {
    throw new Error("the model registry is not used by the decider");
  };
  const result = reviewShellCommand({
    command,
    rawCommand: command,
    toolName: "bash",
    toolCallId: "call-1",
    allowedRoots: [CWD, scratchDir, otherDir],
    bundledRoots: [],
    mode: "single",
    ctx: {
      cwd: CWD,
      hasUI: true,
      ui: { confirm },
      sessionManager: {
        getSessionName: () => "test-session",
        getSessionId: () => "0123456789abcdef",
      },
      modelRegistry: { getApiKeyAndHeaders: unused, find: unused, getProvider: unused },
    } as never,
    isPathAllowed: underRoots,
    dialect: "bash",
    prepass: { input: command, run: (input: string) => runBashPrepass(input, locate) },
    sharedHost: { scratchDir, closedPlaces: [] },
  });
  return { confirm, result };
}

describe("shared host with the decider: a script run and code given as text", () => {
  it.each([
    () => `python ${slash(scratchDir)}/job.py`,
    () => `uv run --no-project ${slash(scratchDir)}/job.py`,
    () => "python -c 'print(1)'",
    () => `python ${slash(otherDir)}/job.py`,
  ])("runs the command when the decider finds no irreversibility (case %#)", async (command) => {
    const { confirm, result } = review(command(), LOW_SCORES);
    expect(await result).toBeUndefined();
    expect(classifyWithRole).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([
    () => `python ${slash(scratchDir)}/job.py`,
    () => `${slash(scratchDir)}/job.sh`,
    () => `uv run --no-project ${slash(scratchDir)}/job.py`,
    () => "python -c 'print(1)'",
    () => `python ${slash(otherDir)}/job.py`,
  ])("refuses the command on an irreversibility hit (case %#)", async (command) => {
    const { confirm, result } = review(command(), IRREVERSIBLE);
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
    expect(classifyWithRole).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });
});
