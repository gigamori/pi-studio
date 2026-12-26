import { mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseSessionEntries,
  SessionManager,
  type SessionInfo,
} from "@earendil-works/pi-coding-agent";
import type { Usage } from "@earendil-works/pi-ai";
import { SessionListCache, sessionInfoFromEntries } from "./session-list-cache.ts";

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function appendTurn(sm: SessionManager, text: string): void {
  sm.appendMessage({
    role: "user",
    content: [{ type: "text", text: `prompt ${text}` }],
    timestamp: Date.now(),
  });
  sm.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: `reply ${text}` }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "test-model",
    usage: ZERO_USAGE,
    stopReason: "stop",
    timestamp: Date.now(),
  });
}

function writeSession(cwd: string, text: string, name?: string): SessionManager {
  const sm = SessionManager.create(cwd);
  sm.newSession();
  appendTurn(sm, text);
  if (name) sm.appendSessionInfo(name);
  return sm;
}

function age(sm: SessionManager): void {
  const old = (Date.now() - 60_000) / 1000;
  utimesSync(sm.getSessionFile()!, old, old);
}

function fields(sessions: readonly SessionInfo[]): unknown[] {
  return sessions.map((s) => ({
    id: s.id,
    path: s.path,
    cwd: s.cwd,
    name: s.name,
    parent: s.parentSessionPath,
    created: s.created.getTime(),
    modified: s.modified.getTime(),
    messageCount: s.messageCount,
    firstMessage: s.firstMessage,
  }));
}

describe("SessionListCache", () => {
  let savedAgentDir: string | undefined;
  let savedSessionDir: string | undefined;
  let agentDir: string;
  let flatDir: string;
  let cwd: string;
  let read: ReturnType<typeof vi.fn<(path: string) => Promise<string>>>;
  let cache: SessionListCache;

  beforeEach(() => {
    savedAgentDir = process.env.PI_CODING_AGENT_DIR;
    savedSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
    delete process.env.PI_CODING_AGENT_SESSION_DIR;
    agentDir = mkdtempSync(join(tmpdir(), "pi-studio-slc-agentdir-"));
    flatDir = mkdtempSync(join(tmpdir(), "pi-studio-slc-flat-"));
    process.env.PI_CODING_AGENT_DIR = agentDir;
    cwd = join(tmpdir(), "pi-studio-slc-fixture-cwd");
    read = vi.fn((path: string) => readFile(path, "utf8"));
    cache = new SessionListCache(read);
  });

  afterEach(() => {
    if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
    if (savedSessionDir === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = savedSessionDir;
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(flatDir, { recursive: true, force: true });
  });

  it("lists what SessionManager.list lists, for the files it read itself too", async () => {
    const a = writeSession(cwd, "a", "Named one");
    const b = writeSession(cwd, "b");
    const c = writeSession(cwd, "c");
    for (const sm of [a, b, c]) age(sm);
    expect(fields(await cache.list(cwd, undefined))).toEqual(
      fields(await SessionManager.list(cwd)),
    );
    expect(read).not.toHaveBeenCalled();

    appendTurn(b, "b again");
    a.appendSessionInfo("Renamed");
    const listed = await cache.list(cwd, undefined);

    expect(read).toHaveBeenCalledTimes(2);
    expect(fields(listed)).toEqual(fields(await SessionManager.list(cwd)));
    expect(listed.find((s) => s.id === a.getSessionId())?.name).toBe("Renamed");
    expect(listed.find((s) => s.id === b.getSessionId())?.messageCount).toBe(4);
  });

  it("reads only the files that changed", async () => {
    const a = writeSession(cwd, "a");
    const b = writeSession(cwd, "b");
    age(a);
    age(b);
    await cache.list(cwd, undefined);
    await cache.list(cwd, undefined);
    expect(read).not.toHaveBeenCalled();

    appendTurn(a, "a again");
    await cache.list(cwd, undefined);
    expect(read.mock.calls.map((call) => call[0])).toEqual([a.getSessionFile()]);

    await cache.list(cwd, undefined);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("sees a session that came and a session that went", async () => {
    const a = writeSession(cwd, "a");
    const b = writeSession(cwd, "b");
    age(a);
    age(b);
    await cache.list(cwd, undefined);

    const c = writeSession(cwd, "c");
    unlinkSync(a.getSessionFile()!);
    const listed = await cache.list(cwd, undefined);

    expect(listed.map((s) => s.id).sort()).toEqual([b.getSessionId(), c.getSessionId()].sort());
    expect(fields(listed)).toEqual(fields(await SessionManager.list(cwd)));
  });

  it("reads again a file that was written just before the first list", async () => {
    const a = writeSession(cwd, "a");
    const b = writeSession(cwd, "b");
    age(a);
    await cache.list(cwd, undefined);
    expect(read).not.toHaveBeenCalled();

    await cache.list(cwd, undefined);
    expect(read.mock.calls.map((call) => call[0])).toEqual([b.getSessionFile()]);

    await cache.list(cwd, undefined);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("leaves a file that is not a session out of the list, as SessionManager.list does", async () => {
    const a = writeSession(cwd, "a");
    age(a);
    await cache.list(cwd, undefined);
    writeFileSync(join(dirname(a.getSessionFile()!), "not-a-session.jsonl"), '{"type":"x"}\n');

    const listed = await cache.list(cwd, undefined);

    expect(listed.map((s) => s.id)).toEqual([a.getSessionId()]);
    expect(fields(listed)).toEqual(fields(await SessionManager.list(cwd)));
  });

  it("makes one list for lists asked for together", async () => {
    const a = writeSession(cwd, "a");
    age(a);
    await cache.list(cwd, undefined);
    appendTurn(a, "a again");

    const [first, second] = await Promise.all([
      cache.list(cwd, undefined),
      cache.list(cwd, undefined),
    ]);

    expect(read).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it("is listSessionsUnion when an extra session directory is set", async () => {
    const a = writeSession(cwd, "a");
    age(a);

    const listed = await cache.list(cwd, flatDir);

    expect(fields(listed)).toEqual(fields(await SessionManager.list(cwd)));
    expect(read).not.toHaveBeenCalled();
  });

  it("lists a workspace without sessions as empty, then the session made after", async () => {
    expect(await cache.list(cwd, undefined)).toEqual([]);

    const a = writeSession(cwd, "a");

    expect((await cache.list(cwd, undefined)).map((s) => s.id)).toEqual([a.getSessionId()]);
  });
});

describe("sessionInfoFromEntries", () => {
  const MTIME = new Date("2026-03-03T00:00:00Z");
  const lines = (...entries: unknown[]): ReturnType<typeof parseSessionEntries> =>
    parseSessionEntries(entries.map((entry) => JSON.stringify(entry)).join("\n"));
  const header = (timestamp: string): unknown => ({
    type: "session",
    id: "s-1",
    timestamp,
    cwd: "/work",
  });

  it("is null when the first entry is not a session header", () => {
    const entries = lines({ type: "message", timestamp: "2026-01-01T00:00:00Z", message: {} });

    expect(sessionInfoFromEntries("/s.jsonl", entries, MTIME)).toBeNull();
    expect(sessionInfoFromEntries("/s.jsonl", [], MTIME)).toBeNull();
  });

  it("takes the time of the header, then the file's, when no message has one", () => {
    expect(
      sessionInfoFromEntries("/s.jsonl", lines(header("2026-01-01T00:00:00Z")), MTIME)?.modified,
    ).toEqual(new Date("2026-01-01T00:00:00Z"));
    expect(
      sessionInfoFromEntries("/s.jsonl", lines(header("not a time")), MTIME)?.modified,
    ).toEqual(MTIME);
  });

  it("counts every message, and takes the first user text and the last activity from the user and assistant ones", () => {
    const entries = lines(
      header("2026-01-01T00:00:00Z"),
      {
        type: "message",
        timestamp: "2026-01-02T00:00:00Z",
        message: { role: "toolResult", content: [{ type: "text", text: "tool" }], timestamp: 9e12 },
      },
      {
        type: "message",
        timestamp: "2026-01-02T00:00:00Z",
        message: { role: "user", content: "hello", timestamp: 1_767_398_400_000 },
      },
      {
        type: "message",
        timestamp: "2026-01-05T00:00:00Z",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "a" },
            { type: "text", text: "b" },
          ],
        },
      },
    );

    const info = sessionInfoFromEntries("/s.jsonl", entries, MTIME)!;

    expect(info.messageCount).toBe(3);
    expect(info.firstMessage).toBe("hello");
    expect(info.modified).toEqual(new Date("2026-01-05T00:00:00Z"));
    expect(info.allMessagesText).toBe("");
  });

  it("says there is no message when no user message has text", () => {
    const entries = lines(header("2026-01-01T00:00:00Z"));

    expect(sessionInfoFromEntries("/s.jsonl", entries, MTIME)?.firstMessage).toBe("(no messages)");
  });
});
