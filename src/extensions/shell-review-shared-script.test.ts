import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  workspace: {
    workspaceFolders: undefined,
    getConfiguration: () => ({
      get: (_k: string, d?: unknown) => d,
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

await import("../vscode-platform.ts");
const { reviewShellCommand } = await import("./shell-review.ts");
const { runBashPrepass } = await import("./bash-prepass.ts");
const { sharedAccessRoots } = await import("./access-rules-service.ts");

const CWD = path.join("C:", "ws", "bbb");
const BUNDLED_ROOT = "C:\\install";
const NODE_MODULES = path.join(process.cwd(), "node_modules");
const locate = (name: string) =>
  name === "tree-sitter-bash.wasm"
    ? path.join(NODE_MODULES, "tree-sitter-bash", name)
    : path.join(NODE_MODULES, "web-tree-sitter", name);

const resultMock = vi.fn();
const streamSimpleMock = vi.fn(() => ({ result: resultMock }));
const fakeProvider = { streamSimple: streamSimpleMock };
const mockResponse = (text: string) => ({ content: [{ type: "text", text }] });

const underRoots = (p: string, cwd: string, roots: string[]) => {
  const abs = path.resolve(cwd, p);
  return roots.some((r) => abs === r || abs.startsWith(r + path.sep));
};

let scratchDir = "";
let otherDir = "";
let workDir = "";
let agentDir = "";
let dataDir = "";
let scratchRoot = "";
let ruleScratch = "";
let skillDir = "";
const slash = (p: string) => p.replace(/\\/g, "/");

beforeAll(() => {
  workDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pi-shared-script-")));
  scratchDir = path.join(workDir, "scratch", "0123456789abcdef");
  otherDir = path.join(workDir, "writable");
  mkdirSync(scratchDir, { recursive: true });
  mkdirSync(otherDir, { recursive: true });
  agentDir = path.join(workDir, "agent");
  dataDir = path.join(agentDir, "shared");
  scratchRoot = path.join(dataDir, "scratch");
  ruleScratch = path.join(scratchRoot, "0123456789abcdef");
  skillDir = path.join(agentDir, "skills", "orchestrator");
  mkdirSync(ruleScratch, { recursive: true });
  mkdirSync(skillDir, { recursive: true });
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

beforeEach(() => {
  resultMock.mockReset();
  streamSimpleMock.mockClear();
});

function makeCtx(confirm: ReturnType<typeof vi.fn>) {
  return {
    cwd: CWD,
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
  };
}

function review(
  command: string,
  verdict: string,
  shared = true,
  response?: Record<string, unknown>,
) {
  resultMock.mockResolvedValueOnce(
    mockResponse(
      JSON.stringify({
        paths: [],
        verdict,
        reason: verdict === "ok" ? "" : "judge reason",
        ...response,
      }),
    ),
  );
  const confirm = vi.fn().mockResolvedValue(true);
  const result = reviewShellCommand({
    command,
    rawCommand: command,
    toolName: "bash",
    toolCallId: "call-1",
    allowedRoots: [CWD, scratchDir, ruleScratch, otherDir],
    bundledRoots: [BUNDLED_ROOT],
    mode: "single",
    ctx: makeCtx(confirm) as never,
    isPathAllowed: underRoots,
    dialect: "bash",
    prepass: { input: command, run: (input: string) => runBashPrepass(input, locate) },
    ...(response
      ? {
          accessRoots: sharedAccessRoots([], {
            agentDir,
            dataDir,
            scratchDir: ruleScratch,
            skillDirs: [skillDir],
          }),
        }
      : {}),
    ...(shared
      ? { sharedHost: { scratchDir: response ? ruleScratch : scratchDir, closedPlaces: [] } }
      : {}),
  });
  return { confirm, result };
}

describe("shared host: verdicts on a script run and on code given as text", () => {
  it("runs the session's own scratch script when the judge cannot determine its effect", async () => {
    const { confirm, result } = review(`python ${slash(scratchDir)}/job.py --n 3`, "undetermined");
    expect(await result).toBeUndefined();
    expect(resultMock).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("runs the session's own scratch script executed directly when the judge cannot determine its effect", async () => {
    const { confirm, result } = review(`${slash(scratchDir)}/job.sh`, "undetermined");
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("refuses the session's own scratch script when the judge finds it irreversible", async () => {
    const { confirm, result } = review(`python ${slash(scratchDir)}/job.py`, "irreversible");
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
    expect(resultMock).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("refuses a script in another writable place when the judge cannot determine its effect", async () => {
    const { confirm, result } = review(`python ${slash(otherDir)}/job.py`, "undetermined");
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
    expect(resultMock).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("refuses a script in the workspace when the judge cannot determine its effect", async () => {
    const { result } = review("python tools/job.py", "undetermined");
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
  });

  it("refuses a scratch script run inside a list when the judge cannot determine its effect", async () => {
    const { result } = review(`python ${slash(scratchDir)}/job.py && echo done`, "undetermined");
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
  });

  it.each(["python -c 'print(1)'", "bash -c 'echo hi'", "eval 'echo hi'"])(
    "refuses the code given as text in %s when the judge cannot determine its effect",
    async (command) => {
      const { confirm, result } = review(command, "undetermined");
      expect(await result).toEqual({ block: true, reason: "Blocked by user" });
      expect(resultMock).toHaveBeenCalledTimes(1);
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it("refuses the code given as text when the judge finds it irreversible", async () => {
    const { result } = review('node -e \'require("fs").rmSync("x")\'', "irreversible");
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
  });

  it.each(["python -c 'print(1)'", `python ${slash(scratchDir)}/job.py`])(
    "runs %s when the judge finds it safe",
    async (command) => {
      const { confirm, result } = review(command, "ok");
      expect(await result).toBeUndefined();
      expect(resultMock).toHaveBeenCalledTimes(1);
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it("asks the owner, outside a shared host, about the same undetermined scratch script", async () => {
    const { confirm, result } = review(`python ${slash(scratchDir)}/job.py`, "undetermined", false);
    expect(await result).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it.each([
    () => `uv run --no-project ${slash(scratchDir)}/job.py`,
    () => `uv run --no-project ${slash(scratchDir)}/job.py --n 3 --out result.json`,
  ])(
    "runs %# of uv run --no-project on the session's own scratch script when the judge cannot determine its effect",
    async (command) => {
      const { confirm, result } = review(command(), "undetermined");
      expect(await result).toBeUndefined();
      expect(resultMock).toHaveBeenCalledTimes(1);
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it("refuses uv run --no-project on the session's own scratch script when the judge finds it irreversible", async () => {
    const { confirm, result } = review(
      `uv run --no-project ${slash(scratchDir)}/job.py`,
      "irreversible",
    );
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
    expect(resultMock).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks the owner, outside a shared host, about the same undetermined uv run --no-project", async () => {
    const { confirm, result } = review(
      `uv run --no-project ${slash(scratchDir)}/job.py`,
      "undetermined",
      false,
    );
    expect(await result).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe("shared host with access rules: uv run --no-project on the session's own scratch script", () => {
  const script = () => `${slash(ruleScratch)}/job.py`;
  const command = () => `uv run --no-project ${script()} --n 3`;

  function reviewRuled(
    text: string,
    response: Record<string, unknown>,
    options: { shared?: boolean } = {},
  ) {
    return review(text, "ok", options.shared !== false, { reads: [], restricted: [], ...response });
  }

  it("runs the script when the judge cannot determine its effect", async () => {
    const { confirm, result } = reviewRuled(command(), {
      verdict: "undetermined",
      paths: [script()],
      reads: [script()],
    });
    expect(await result).toBeUndefined();
    expect(resultMock).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("runs the script when the judge names the session's own scratch as restricted, which the rules let it write", async () => {
    const { confirm, result } = reviewRuled(command(), {
      verdict: "undetermined",
      paths: [script()],
      reads: [script()],
      restricted: [slash(ruleScratch)],
    });
    expect(await result).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps refusing an irreversible verdict", async () => {
    const { confirm, result } = reviewRuled(command(), {
      verdict: "irreversible",
      paths: [script()],
      reads: [script()],
    });
    expect(await result).toEqual({ block: true, reason: "Blocked by user" });
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([
    ["a read-only path", () => slash(skillDir)],
    ["a no-access path", () => slash(scratchRoot)],
  ])(
    "keeps refusing when the judge says the command reaches %s, whatever the verdict",
    async (_label, restricted) => {
      for (const verdict of ["undetermined", "ok"]) {
        resultMock.mockReset();
        const { confirm, result } = reviewRuled(command(), {
          verdict,
          paths: [script()],
          reads: [script()],
          restricted: [restricted()],
        });
        expect(await result, verdict).toEqual({
          block: true,
          reason: `Blocked by user — the command reaches paths the access rules restrict: ${restricted()}`,
        });
        expect(confirm).not.toHaveBeenCalled();
      }
    },
  );

  it("keeps refusing a path outside the places the session may use", async () => {
    const outside = "C:/outside/data.txt";
    const { confirm, result } = reviewRuled(command(), {
      verdict: "undetermined",
      paths: [script(), outside],
      reads: [script(), outside],
    });
    const outcome = await result;
    expect(outcome).toMatchObject({ block: true });
    expect(outcome?.reason).toContain(outside);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps blocking when the judge's response cannot be used", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    resultMock.mockResolvedValueOnce(mockResponse("not json"));
    const confirm = vi.fn().mockResolvedValue(true);
    const text = command();
    const outcome = await reviewShellCommand({
      command: text,
      rawCommand: text,
      toolName: "bash",
      toolCallId: "call-1",
      allowedRoots: [CWD, ruleScratch, otherDir],
      bundledRoots: [BUNDLED_ROOT],
      mode: "single",
      ctx: makeCtx(confirm) as never,
      isPathAllowed: underRoots,
      dialect: "bash",
      prepass: { input: text, run: (input: string) => runBashPrepass(input, locate) },
      sharedHost: { scratchDir: ruleScratch, closedPlaces: [] },
    });
    errorSpy.mockRestore();
    warnSpy.mockRestore();
    expect(outcome).toMatchObject({ block: true });
    expect(outcome?.reason).toContain("failed to analyze");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks the owner, outside a shared host, about the same undetermined run", async () => {
    const { confirm, result } = reviewRuled(
      command(),
      { verdict: "undetermined", paths: [script()], reads: [script()] },
      { shared: false },
    );
    expect(await result).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
