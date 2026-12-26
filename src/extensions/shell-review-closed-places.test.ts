import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyWithRole } from "@gigamori/pi-decision-models";
import { answerWith } from "./shell-review-decider-test-support.ts";
import type { ShellReviewResult } from "./shell-review-core.ts";

const vscodeState = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));

vi.mock("vscode", () => ({
  workspace: {
    workspaceFolders: undefined,
    getConfiguration: () => ({
      get: (k: string, d?: unknown) => (k in vscodeState.config ? vscodeState.config[k] : d),
    }),
  },
  window: { showWarningMessage: vi.fn() },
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

vi.mock("./shell-review-core.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./shell-review-core.ts")>();
  return { ...actual, callJudge: vi.fn() };
});

vi.mock("@gigamori/pi-decision-models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@gigamori/pi-decision-models")>();
  return { ...actual, classifyWithRole: vi.fn(), checkDecisionServer: vi.fn() };
});

await import("../vscode-platform.ts");
const { callJudge } = await import("./shell-review-core.ts");
const { reviewShellCommand } = await import("./shell-review.ts");
const { runBashPrepass } = await import("./bash-prepass.ts");

const NODE_MODULES = path.join(process.cwd(), "node_modules");
const locate = (name: string) =>
  name === "tree-sitter-bash.wasm"
    ? path.join(NODE_MODULES, "tree-sitter-bash", name)
    : path.join(NODE_MODULES, "web-tree-sitter", name);
const slash = (p: string) => p.replace(/\\/g, "/");
const underRoots = (p: string, cwd: string, roots: string[]) => {
  const abs = path.resolve(cwd, p);
  return roots.some((r) => abs === r || abs.startsWith(r + path.sep));
};

let fixture = "";
let ws = "";
let scratch = "";
let agent = "";
let closed = "";

beforeAll(() => {
  fixture = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pi-closed-places-")));
  ws = path.join(fixture, "workspace");
  scratch = path.join(fixture, "scratch", "0123456789abcdef");
  agent = path.join(fixture, "agent");
  closed = path.join(agent, "web-host");
  for (const dir of [ws, scratch, closed]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(agent, "settings.json"), "{}");
  writeFileSync(path.join(ws, "a.txt"), "x");
});

afterAll(() => {
  rmSync(fixture, { recursive: true, force: true });
});

beforeEach(() => {
  vscodeState.config = {};
  vi.mocked(callJudge).mockReset();
  vi.mocked(classifyWithRole).mockReset();
  vi.mocked(classifyWithRole).mockImplementation(answerWith({ v1: 0.1, v2: 0.1 }));
});

function judgeAnswers(value: Partial<ShellReviewResult>) {
  vi.mocked(callJudge).mockResolvedValue({
    outcome: {
      ok: true,
      value: { paths: [], verdict: "ok", reason: "", ...value },
      diagnostics: { escapeRepairs: 0, recoveryAttempted: false },
    },
    rawText: "",
    thinkingBlockPresent: false,
  });
}

interface Review {
  shared?: boolean;
  engine?: "llm" | "decider";
  dialect?: "bash" | "powershell";
}

function review(command: string, options: Review = {}) {
  vscodeState.config = { "workspaceSandbox.shellReviewEngine": options.engine ?? "llm" };
  const dialect = options.dialect ?? "bash";
  const confirm = vi.fn().mockResolvedValue(true);
  const provider = { streamSimple: vi.fn() };
  const result = reviewShellCommand({
    command,
    rawCommand: command,
    toolName: dialect,
    toolCallId: "call-1",
    allowedRoots: [ws, scratch],
    bundledRoots: [],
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
        getProvider: vi.fn().mockReturnValue(provider),
      },
    } as never,
    isPathAllowed: underRoots,
    dialect,
    prepass:
      dialect === "bash"
        ? { input: command, run: (input: string) => runBashPrepass(input, locate) }
        : undefined,
    ...(options.shared === false
      ? {}
      : { sharedHost: { scratchDir: scratch, closedPlaces: [closed, agent] } }),
  });
  return { confirm, result };
}

describe("shared host: literal paths in the closed places that the judge does not report", () => {
  it.each(["llm", "decider"] as const)(
    "blocks reading an agent directory file before the %s engine runs",
    async (engine) => {
      judgeAnswers({});
      const command = `cat "${slash(path.join(agent, "settings.json"))}"`;
      const { result } = review(command, { engine });
      expect((await result)?.reason).toContain("outside the allowed roots");
      expect(callJudge).not.toHaveBeenCalled();
      expect(classifyWithRole).not.toHaveBeenCalled();
    },
  );

  it.each(["llm", "decider"] as const)(
    "blocks a parent-relative closed directory file with the %s engine",
    async (engine) => {
      judgeAnswers({});
      const { result } = review("cat ../agent/web-host/hosts.json", { engine });
      expect((await result)?.block).toBe(true);
    },
  );

  it.each(["llm", "decider"] as const)(
    "runs a workspace file read with the %s engine",
    async (engine) => {
      judgeAnswers({});
      const { confirm, result } = review(`cat "${slash(path.join(ws, "a.txt"))}"`, { engine });
      expect(await result).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it("leaves the same literal path to the judge outside a shared host", async () => {
    judgeAnswers({});
    const command = `cat "${slash(path.join(agent, "settings.json"))}"`;
    const { result } = review(command, { shared: false });
    expect(await result).toBeUndefined();
    expect(callJudge).toHaveBeenCalledTimes(1);
  });
});

describe("shared host: `~` words and folders that hold a closed place", () => {
  beforeEach(() => {
    vi.stubEnv("HOME", fixture);
    vi.stubEnv("USERPROFILE", fixture);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["llm", "decider"] as const)(
    "blocks reading an agent directory file through `~` before the %s engine runs",
    async (engine) => {
      judgeAnswers({});
      const { result } = review("cat ~/agent/settings.json", { engine });
      expect((await result)?.reason).toContain("outside the allowed roots");
      expect(callJudge).not.toHaveBeenCalled();
      expect(classifyWithRole).not.toHaveBeenCalled();
    },
  );

  it.each(["llm", "decider"] as const)(
    "blocks searching the folder that holds the agent directory before the %s engine runs",
    async (engine) => {
      judgeAnswers({});
      const { result } = review(`grep -r token "${slash(fixture)}"`, { engine });
      expect((await result)?.reason).toContain("outside the allowed roots");
      expect(callJudge).not.toHaveBeenCalled();
      expect(classifyWithRole).not.toHaveBeenCalled();
    },
  );

  it.each(["llm", "decider"] as const)(
    "runs a workspace file read through `~` with the %s engine",
    async (engine) => {
      judgeAnswers({});
      const { confirm, result } = review("cat ~/workspace/a.txt", { engine });
      expect(await result).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it("leaves the same words to the judge outside a shared host", async () => {
    judgeAnswers({});
    for (const command of ["cat ~/agent/settings.json", `grep -r token "${slash(fixture)}"`]) {
      const { result } = review(command, { shared: false });
      expect(await result, command).toBeUndefined();
    }
    expect(callJudge).toHaveBeenCalledTimes(2);
  });
});

describe("a judge result whose reads name a path its paths leave out", () => {
  it.each(["bash", "powershell"] as const)(
    "blocks the %s command at the allowed roots outside a shared host",
    async (dialect) => {
      judgeAnswers({ reads: [path.join(agent, "settings.json")] });
      const { result } = review(dialect === "bash" ? 'cat "$F"' : "Get-Content $F", {
        shared: false,
        dialect,
      });
      expect((await result)?.reason).toContain("is outside allowed roots");
    },
  );

  it("blocks the command in a shared host", async () => {
    judgeAnswers({ reads: [path.join(agent, "settings.json")] });
    const { result } = review('cat "$F"');
    expect((await result)?.block).toBe(true);
    expect(callJudge).toHaveBeenCalledTimes(1);
  });

  it("runs the command when the read lies in the allowed roots", async () => {
    judgeAnswers({ reads: [path.join(ws, "a.txt")] });
    const { result } = review('cat "$F"', { shared: false });
    expect(await result).toBeUndefined();
  });
});
