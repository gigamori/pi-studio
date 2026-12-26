import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { registerPlatform, type Platform } from "./core/platform.ts";
import {
  askMissingSessionCwd,
  findMissingSessionCwd,
  forkSessionIntoCwd,
  formatMissingSessionCwdPrompt,
  getMissingSessionCwdIssue,
  getMissingSessionCwdOptions,
  pathsEqual,
} from "./missing-session-cwd.ts";

function withPlatform<T>(value: NodeJS.Platform, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value, configurable: true });
  try {
    return run();
  } finally {
    Object.defineProperty(process, "platform", original);
  }
}

describe("pathsEqual", () => {
  it("ignores case on Windows", () => {
    withPlatform("win32", () => {
      expect(
        pathsEqual("C:\\Users\\Me\\Sessions\\a.jsonl", "c:\\users\\me\\sessions\\A.JSONL"),
      ).toBe(true);
      expect(pathsEqual("C:\\Users\\Me\\a.jsonl", "C:\\Users\\Me\\b.jsonl")).toBe(false);
    });
  });

  it("treats a trailing separator and a dot segment as the same path on Windows", () => {
    withPlatform("win32", () => {
      expect(pathsEqual("C:\\Users\\Me\\.\\Sessions", "c:\\users\\me\\sessions\\")).toBe(true);
    });
  });

  it("tells paths that differ only in case apart elsewhere", () => {
    withPlatform("linux", () => {
      expect(pathsEqual("/home/me/Sessions/a.jsonl", "/home/me/sessions/a.jsonl")).toBe(false);
      expect(pathsEqual("/home/me/sessions/a.jsonl", "/home/me/sessions/./a.jsonl")).toBe(true);
    });
  });
});

describe("the question about a missing session cwd", () => {
  const issue = { sessionFile: "/s/a.jsonl", sessionCwd: "/gone", fallbackCwd: "/here" };

  it("names the missing cwd in the prompt", () => {
    expect(formatMissingSessionCwdPrompt(issue)).toBe("Session cwd does not exist: /gone");
  });

  it("offers continue, fork and cancel, naming the current cwd", () => {
    expect(getMissingSessionCwdOptions(issue)).toEqual([
      { label: "Continue in /here (asks again next time)", value: "continue" },
      { label: "Fork into /here (new session ID, original kept)", value: "fork" },
      { label: "Cancel", value: undefined },
    ]);
  });

  describe("asked through the platform", () => {
    let ask: ReturnType<typeof vi.fn<Platform["ui"]["ask"]>>;

    beforeEach(() => {
      ask = vi.fn<Platform["ui"]["ask"]>();
      registerPlatform({ ui: { ask } } as unknown as Platform);
    });

    it("asks a modal warning with the two choices and leaves Cancel to the host", async () => {
      ask.mockResolvedValue(undefined);

      await askMissingSessionCwd(issue);

      expect(ask).toHaveBeenCalledWith(
        "warning",
        "Session cwd does not exist: /gone",
        { modal: true },
        [
          "Continue in /here (asks again next time)",
          "Fork into /here (new session ID, original kept)",
        ],
      );
    });

    it("maps the chosen label to its choice", async () => {
      ask.mockResolvedValueOnce("Continue in /here (asks again next time)");
      expect(await askMissingSessionCwd(issue)).toBe("continue");
      ask.mockResolvedValueOnce("Fork into /here (new session ID, original kept)");
      expect(await askMissingSessionCwd(issue)).toBe("fork");
    });

    it("returns undefined when the question is dismissed or cancelled", async () => {
      ask.mockResolvedValueOnce(undefined);
      expect(await askMissingSessionCwd(issue)).toBeUndefined();
      ask.mockResolvedValueOnce("Cancel");
      expect(await askMissingSessionCwd(issue)).toBeUndefined();
    });
  });
});

describe("a session file whose recorded cwd is gone", () => {
  let root: string;
  let agentDir: string;
  let cwd: string;
  let savedAgentDir: string | undefined;
  let savedSessionDir: string | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "missing-session-cwd-"));
    agentDir = join(root, "agent");
    cwd = join(root, "project");
    mkdirSync(cwd, { recursive: true });
    savedAgentDir = process.env.PI_CODING_AGENT_DIR;
    savedSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
  });

  afterEach(() => {
    if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    if (savedSessionDir !== undefined) process.env.PI_CODING_AGENT_SESSION_DIR = savedSessionDir;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  function sessionFile(recordedCwd: string): string {
    const dir = join(root, "stored");
    const sm = SessionManager.create(cwd, dir);
    sm.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
    sm.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "hi" }],
      api: "anthropic-messages",
      provider: "anthropic",
      model: "test-model",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    });
    const path = sm.getSessionFile()!;
    const lines = readFileSync(path, "utf8").split("\n");
    lines[0] = JSON.stringify({ ...JSON.parse(lines[0]!), cwd: recordedCwd });
    writeFileSync(path, lines.join("\n"));
    return path;
  }

  it("finds no issue for an in-memory session, an empty cwd or a cwd that exists", () => {
    expect(getMissingSessionCwdIssue(SessionManager.inMemory(join(root, "gone")), cwd)).toBe(
      undefined,
    );
    expect(getMissingSessionCwdIssue({ getCwd: () => "", getSessionFile: () => "/s" }, cwd)).toBe(
      undefined,
    );
    expect(findMissingSessionCwd(sessionFile(cwd), cwd)).toBeUndefined();
  });

  it("reports the recorded cwd and the cwd to continue in", () => {
    const gone = join(root, "gone");
    const path = sessionFile(gone);

    expect(findMissingSessionCwd(path, cwd)).toEqual({
      sessionFile: path,
      sessionCwd: gone,
      fallbackCwd: cwd,
    });
  });

  it("finds no issue in a file that does not exist or cannot be parsed", () => {
    expect(findMissingSessionCwd(join(root, "absent.jsonl"), cwd)).toBeUndefined();
    const broken = join(root, "broken.jsonl");
    writeFileSync(broken, "not json\n");
    expect(findMissingSessionCwd(broken, cwd)).toBeUndefined();
  });

  it("only reads the file: an empty one is not initialised and an old one is not migrated", () => {
    const empty = join(root, "empty.jsonl");
    writeFileSync(empty, "");
    expect(findMissingSessionCwd(empty, cwd)).toBeUndefined();
    expect(readFileSync(empty, "utf8")).toBe("");

    const gone = join(root, "gone");
    const old = join(root, "old.jsonl");
    const text =
      [
        { type: "session", id: "old-id", timestamp: "2025-01-01T00:00:00.000Z", cwd: gone },
        {
          type: "message",
          timestamp: "2025-01-01T00:00:01.000Z",
          message: { role: "user", content: "hi" },
        },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n") + "\n";
    writeFileSync(old, text);

    expect(findMissingSessionCwd(old, cwd)?.sessionCwd).toBe(gone);
    expect(readFileSync(old, "utf8")).toBe(text);
  });

  it("forks into the cwd as a new session in that cwd's own session dir and leaves the source as it is", async () => {
    const path = sessionFile(join(root, "gone"));
    const before = readFileSync(path, "utf8");
    const sourceId = SessionManager.open(path).getSessionId();

    const fork = forkSessionIntoCwd(path, cwd);

    expect(readFileSync(path, "utf8")).toBe(before);
    expect(fork.getSessionId()).not.toBe(sourceId);
    expect(fork.getCwd()).toBe(cwd);
    expect(fork.getHeader()?.parentSession).toBe(path);
    expect(fork.getEntries().map((entry) => entry.type)).toEqual(
      SessionManager.open(path)
        .getEntries()
        .map((entry) => entry.type),
    );
    const forkFile = fork.getSessionFile()!;
    expect(basename(dirname(forkFile))).toMatch(/^--.*project--$/);
    expect(dirname(dirname(forkFile))).toBe(join(agentDir, "sessions"));
    const listed = await SessionManager.list(cwd);
    expect(listed.map((info) => info.id)).toContain(fork.getSessionId());
  });
});
