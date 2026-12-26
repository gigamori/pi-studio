import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildIdsMatch,
  MAX_IPC_TEXT,
  parseChildMessage,
  parseParentMessage,
  readyMismatch,
  WEB_HOST_IPC_VERSION,
  type ReadyMessage,
} from "./web-host-ipc.ts";

const BUILD = "0123456789abcdef0123456789abcdef";
const OTHER_BUILD = "fedcba9876543210fedcba9876543210";
const WS_ID = "0123456789abcdefabcd";
const FOLDER = process.platform === "win32" ? "C:\\work\\repo" : "/work/repo";
const AGENT = process.platform === "win32" ? "C:\\Users\\a\\.pi\\agent" : "/home/a/.pi/agent";

function init(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "init",
    version: WEB_HOST_IPC_VERSION,
    buildId: BUILD,
    workspace: { folder: FOLDER, workspaceId: WS_ID, name: "repo" },
    settings: { "pi.mcp.enabled": { defaultValue: true, globalValue: false } },
    vscodeSessionDirs: [],
    ...over,
  };
}

describe("parseParentMessage", () => {
  it("takes an init of the contract and keeps only its fields", () => {
    const message = parseParentMessage({ ...init({ lastPort: 8202 }), extra: "dropped" });
    expect(message).toEqual({
      kind: "init",
      version: WEB_HOST_IPC_VERSION,
      buildId: BUILD,
      workspace: { folder: FOLDER, workspaceId: WS_ID, name: "repo" },
      settings: { "pi.mcp.enabled": { defaultValue: true, globalValue: false } },
      lastPort: 8202,
      vscodeSessionDirs: [],
    });
  });

  it("drops an init with a field missing or of another shape", () => {
    const bad: Record<string, unknown>[] = [
      init({ version: "1" }),
      init({ buildId: undefined }),
      init({ buildId: "not-a-build" }),
      init({ workspace: undefined }),
      init({ workspace: { folder: "relative", workspaceId: WS_ID, name: "" } }),
      init({ workspace: { folder: FOLDER, workspaceId: "UPPER0123456789ABCDE", name: "" } }),
      init({ workspace: { folder: FOLDER, workspaceId: WS_ID } }),
      init({ settings: undefined }),
      init({ settings: [] }),
      init({ settings: { "other.key": { globalValue: 1 } } }),
      init({ settings: { "pi.mcp.enabled": true } }),
      init({ lastPort: 0 }),
      init({ lastPort: 70000 }),
      init({ vscodeSessionDirs: undefined }),
      init({ vscodeSessionDirs: ["relative/dir"] }),
    ];
    for (const message of bad) {
      expect(parseParentMessage(message), JSON.stringify(message)).toBeUndefined();
    }
  });

  it("takes config and stop, and drops a stop of an unknown reason", () => {
    expect(parseParentMessage({ kind: "config", settings: {} })).toEqual({
      kind: "config",
      settings: {},
    });
    for (const reason of ["off", "restart", "exit"]) {
      expect(parseParentMessage({ kind: "stop", reason })).toEqual({ kind: "stop", reason });
    }
    expect(parseParentMessage({ kind: "stop" })).toBeUndefined();
    expect(parseParentMessage({ kind: "stop", reason: "now" })).toBeUndefined();
  });

  it("takes the SDK's version with or without its directory in an init", () => {
    const dir = path.join(AGENT, "claude-agent-sdk", "0.3.354");
    expect(parseParentMessage(init({ claudeAgentSdk: { version: "0.3.354" } }))).toMatchObject({
      claudeAgentSdk: { version: "0.3.354" },
    });
    const withDir = parseParentMessage(
      init({ claudeAgentSdk: { version: "0.3.354", dir, extra: "dropped" } }),
    );
    expect(withDir).toMatchObject({ kind: "init", claudeAgentSdk: { version: "0.3.354", dir } });
    expect((withDir as { claudeAgentSdk: object }).claudeAgentSdk).toEqual({
      version: "0.3.354",
      dir,
    });
    expect(parseParentMessage(init())).not.toHaveProperty("claudeAgentSdk");
  });

  it("drops an init whose SDK place is relative, too long, NUL-bearing or of another type", () => {
    const dir = path.join(AGENT, "claude-agent-sdk", "0.3.354");
    const tooLong = path.join(AGENT, "d".repeat(MAX_IPC_TEXT));
    const bad: unknown[] = [
      { version: "0.3.354", dir: "claude-agent-sdk/0.3.354" },
      { version: "0.3.354", dir: "." },
      { version: "0.3.354", dir: "" },
      { version: "0.3.354", dir: tooLong },
      { version: "0.3.354", dir: `${dir}\0x` },
      { version: "0.3.354", dir: 7 },
      { version: "0.3.354", dir: null },
      { version: "0.3.354", dir: [dir] },
      { dir },
      { version: "" },
      { version: 354, dir },
      { version: "v".repeat(MAX_IPC_TEXT + 1), dir },
      "0.3.354",
      null,
      [],
    ];
    for (const claudeAgentSdk of bad) {
      const message = init({ claudeAgentSdk });
      expect(parseParentMessage(message), JSON.stringify(claudeAgentSdk)).toBeUndefined();
    }
  });

  it("takes the later claudeAgentSdk message and keeps only its directory", () => {
    const dir = path.join(AGENT, "claude-agent-sdk", "0.3.354");
    expect(parseParentMessage({ kind: "claudeAgentSdk", dir, extra: 1 })).toEqual({
      kind: "claudeAgentSdk",
      dir,
    });
    expect(
      parseParentMessage({
        kind: "claudeAgentSdk",
        dir: path.join(AGENT, "d".repeat(MAX_IPC_TEXT - AGENT.length - 1)),
      }),
    ).toMatchObject({ kind: "claudeAgentSdk" });
  });

  it("drops a claudeAgentSdk message whose directory is missing, relative, too long or of another type", () => {
    const bad: unknown[] = [
      { kind: "claudeAgentSdk" },
      { kind: "claudeAgentSdk", dir: "" },
      { kind: "claudeAgentSdk", dir: "relative/dir" },
      { kind: "claudeAgentSdk", dir: path.join(AGENT, "d".repeat(MAX_IPC_TEXT)) },
      { kind: "claudeAgentSdk", dir: `${AGENT}\0` },
      { kind: "claudeAgentSdk", dir: 7 },
      { kind: "claudeAgentSdk", dir: [AGENT] },
      { kind: "claudeAgentSdk", dir: { path: AGENT } },
    ];
    for (const message of bad) {
      expect(parseParentMessage(message), JSON.stringify(message)).toBeUndefined();
    }
  });

  it("keeps the IPC version, so a build ID check is what pairs the two sides", () => {
    expect(WEB_HOST_IPC_VERSION).toBe(1);
  });

  it("drops what is not a message, and kinds that go the other way", () => {
    for (const raw of [null, "init", 1, [], { kind: "ready" }, { kind: "unknown" }]) {
      expect(parseParentMessage(raw), JSON.stringify(raw)).toBeUndefined();
    }
  });
});

describe("parseChildMessage", () => {
  const ready = {
    kind: "ready",
    pid: 4321,
    port: 8201,
    buildId: BUILD,
    workspaceId: WS_ID,
    agentDir: AGENT,
  };

  it("takes ready, status, notice and fatal of the contract", () => {
    expect(parseChildMessage({ ...ready, extra: 1 })).toEqual(ready);
    const status = {
      kind: "status",
      connections: 2,
      users: 1,
      sessions: 1,
      running: 0,
      audit: "none",
    };
    expect(parseChildMessage(status)).toEqual(status);
    const withDir = { ...status, audit: "failing", auditDir: AGENT };
    expect(parseChildMessage(withDir)).toEqual(withDir);
    expect(parseChildMessage({ kind: "notice", message: "careful" })).toEqual({
      kind: "notice",
      message: "careful",
    });
    expect(parseChildMessage({ kind: "fatal", message: "cannot" })).toEqual({
      kind: "fatal",
      message: "cannot",
    });
  });

  it("drops a ready, status, notice or fatal of another shape", () => {
    const bad: unknown[] = [
      { ...ready, pid: 0 },
      { ...ready, port: 0 },
      { ...ready, buildId: "x" },
      { ...ready, workspaceId: "x" },
      { ...ready, agentDir: "relative" },
      { kind: "status", connections: -1, users: 0, sessions: 0, running: 0, audit: "ok" },
      { kind: "status", connections: 0, users: 0, sessions: 0, running: 0, audit: "maybe" },
      {
        kind: "status",
        connections: 0,
        users: 0,
        sessions: 0,
        running: 0,
        audit: "ok",
        auditDir: "relative",
      },
      { kind: "notice", message: "" },
      { kind: "notice", message: "x".repeat(MAX_IPC_TEXT + 1) },
      { kind: "fatal" },
      { kind: "init" },
      { kind: "open-file", path: "/etc/passwd" },
    ];
    for (const raw of bad) expect(parseChildMessage(raw), JSON.stringify(raw)).toBeUndefined();
  });
});

describe("readyMismatch", () => {
  const ready: ReadyMessage = {
    kind: "ready",
    pid: 4321,
    port: 8201,
    buildId: BUILD,
    workspaceId: WS_ID,
    agentDir: AGENT,
  };
  const expected = { pid: 4321, buildId: BUILD, workspaceId: WS_ID, agentDir: AGENT };

  it("accepts the child that was started", () => {
    expect(readyMismatch(ready, expected)).toBeUndefined();
  });

  it("names each thing that does not match", () => {
    expect(readyMismatch({ ...ready, pid: 1 }, expected)).toMatch(/process/);
    expect(readyMismatch({ ...ready, buildId: OTHER_BUILD }, expected)).toMatch(/build/);
    expect(readyMismatch({ ...ready, workspaceId: "abcdefabcd0123456789" }, expected)).toMatch(
      /workspace/,
    );
    expect(readyMismatch({ ...ready, agentDir: `${AGENT}2` }, expected)).toMatch(/agent/);
  });

  it("compares agent directories without case on Windows only", () => {
    const win = { ...expected, agentDir: "C:\\Users\\A\\.pi\\agent" };
    expect(
      readyMismatch({ ...ready, agentDir: "c:\\users\\a\\.pi\\agent\\" }, win, "win32"),
    ).toBeUndefined();
    const posix = { ...expected, agentDir: "/home/A/.pi/agent" };
    expect(readyMismatch({ ...ready, agentDir: "/home/a/.pi/agent" }, posix, "linux")).toMatch(
      /agent/,
    );
  });
});

describe("buildIdsMatch", () => {
  it("matches the same ID of the form only", () => {
    expect(buildIdsMatch(BUILD, BUILD)).toBe(true);
    expect(buildIdsMatch(BUILD, OTHER_BUILD)).toBe(false);
    expect(buildIdsMatch("", "")).toBe(false);
    expect(buildIdsMatch("__PLACEHOLDER__", "__PLACEHOLDER__")).toBe(false);
  });
});
