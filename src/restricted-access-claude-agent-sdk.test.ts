import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ReadySdk } from "./claude-agent-sdk/source.ts";
import { RestrictedAccess, type ClaudeAgentSdkHandoff } from "./restricted-access.ts";

const BUILD = "0123456789abcdef0123456789abcdef";
const WORKSPACE_ID = "abcdefghij0123456789";

class FakeChild extends EventEmitter {
  pid = 4242;
  exitCode: number | null = null;
  signalCode: string | null = null;
  stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  stderr = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  sent: Record<string, unknown>[] = [];
  send(message: Record<string, unknown>): boolean {
    this.sent.push(message);
    return true;
  }
  end(code = 0): void {
    this.exitCode = code;
    this.emit("exit", code, null);
  }
}

class FakeHandoff implements ClaudeAgentSdkHandoff {
  current: ReadySdk | undefined;
  declaredVersion: string | undefined = "0.3.354";
  listeners = new Set<(sdk: ReadySdk) => void>();
  version = (): string | undefined => this.declaredVersion;
  ready = (): ReadySdk | undefined => this.current;
  onReady = (listener: (sdk: ReadySdk) => void): (() => void) => {
    this.listeners.add(listener);
    if (this.current) listener(this.current);
    return () => {
      this.listeners.delete(listener);
    };
  };
  becomeReady(sdk: ReadySdk): void {
    this.current = sdk;
    for (const listener of this.listeners) listener(sdk);
  }
}

describe("Restricted access hands the child the Claude Agent SDK's place", () => {
  let root: string;
  let ext: string;
  let agentDir: string;
  let folder: string;
  let sdkDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "restricted-access-sdk-"));
    ext = path.join(root, "ext");
    agentDir = path.join(root, "agent");
    folder = path.join(root, "ws");
    sdkDir = path.join(root, "storage", "claude-agent-sdk", "0.3.354");
    fs.mkdirSync(path.join(ext, "dist", "web-host"), { recursive: true });
    fs.writeFileSync(path.join(ext, "dist", "web-host", "web-host.cjs"), "");
    fs.mkdirSync(folder, { recursive: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const make = (
    child: FakeChild,
    handoff: ClaudeAgentSdkHandoff | undefined,
    killTree: () => Promise<void> = async () => {
      child.end(1);
    },
  ) => {
    const access = new RestrictedAccess({
      execPath: "/x/Code.exe",
      env: { PATH: "/bin" },
      extensionPath: ext,
      agentDir,
      platform: "linux",
      buildId: () => BUILD,
      frontSecret: () => undefined,
      output: () => {},
      notify: () => {},
      spawn: (() => child) as never,
      killTree: vi.fn(killTree),
      workspaceIdOf: () => WORKSPACE_ID,
      readyTimeoutMs: 50,
      stopTimeoutMs: 50,
      ...(handoff ? { claudeAgentSdk: handoff } : {}),
    });
    return access;
  };

  const input = () => ({
    folder,
    name: "ws",
    settings: {},
    vscodeSessionDirs: [],
    cause: "on" as const,
  });

  const run = async (access: RestrictedAccess, child: FakeChild): Promise<void> => {
    const started = access.start(input());
    await vi.waitFor(() => expect(child.sent.length).toBe(1));
    child.emit("message", {
      kind: "ready",
      pid: 4242,
      port: 8201,
      buildId: BUILD,
      workspaceId: WORKSPACE_ID,
      agentDir,
    });
    expect(await started).toBeUndefined();
  };

  it("puts the version and the directory in the init when the SDK is ready", async () => {
    const child = new FakeChild();
    const handoff = new FakeHandoff();
    handoff.current = { dir: sdkDir, version: "0.3.354" };
    const access = make(child, handoff);
    await run(access, child);
    expect(child.sent[0]).toMatchObject({
      kind: "init",
      version: 1,
      claudeAgentSdk: { version: "0.3.354", dir: sdkDir },
    });
    expect(handoff.listeners.size).toBe(0);
    handoff.becomeReady({ dir: path.join(root, "other"), version: "0.3.354" });
    expect(child.sent).toHaveLength(1);
  });

  it("puts only the version in the init when it is not ready, and sends the directory once it is", async () => {
    const child = new FakeChild();
    const handoff = new FakeHandoff();
    const access = make(child, handoff);
    await run(access, child);
    expect(child.sent[0]).toMatchObject({ kind: "init", claudeAgentSdk: { version: "0.3.354" } });
    expect(child.sent[0]!.claudeAgentSdk).toEqual({ version: "0.3.354" });
    expect(child.sent).toHaveLength(1);
    expect(handoff.listeners.size).toBe(1);
    handoff.becomeReady({ dir: sdkDir, version: "0.3.354" });
    expect(child.sent).toHaveLength(2);
    expect(child.sent[1]).toEqual({ kind: "claudeAgentSdk", dir: sdkDir });
    expect(handoff.listeners.size).toBe(0);
    handoff.becomeReady({ dir: path.join(root, "other"), version: "0.3.354" });
    expect(child.sent).toHaveLength(2);
  });

  it("sends the directory while the child is still starting", async () => {
    const child = new FakeChild();
    const handoff = new FakeHandoff();
    const access = make(child, handoff);
    const started = access.start(input());
    await vi.waitFor(() => expect(child.sent.length).toBe(1));
    handoff.becomeReady({ dir: sdkDir, version: "0.3.354" });
    expect(child.sent[1]).toEqual({ kind: "claudeAgentSdk", dir: sdkDir });
    child.emit("message", {
      kind: "ready",
      pid: 4242,
      port: 8201,
      buildId: BUILD,
      workspaceId: WORKSPACE_ID,
      agentDir,
    });
    expect(await started).toBeUndefined();
  });

  it("names no SDK in the init when the extension has no source for it", async () => {
    const child = new FakeChild();
    const handoff = new FakeHandoff();
    handoff.declaredVersion = undefined;
    handoff.current = { dir: sdkDir, version: "0.3.354" };
    const access = make(child, handoff);
    await run(access, child);
    expect(child.sent[0]).not.toHaveProperty("claudeAgentSdk");
    expect(handoff.listeners.size).toBe(0);
  });

  it("names no SDK in the init when there is no handoff at all", async () => {
    const child = new FakeChild();
    const access = make(child, undefined);
    await run(access, child);
    expect(child.sent[0]).not.toHaveProperty("claudeAgentSdk");
  });

  it("stops waiting when the child ends, and sends nothing to a child that was stopped", async () => {
    const child = new FakeChild();
    const handoff = new FakeHandoff();
    const access = make(child, handoff);
    await run(access, child);
    expect(handoff.listeners.size).toBe(1);
    const stopping = access.stop("off");
    await vi.waitFor(() => expect(child.sent.at(-1)).toEqual({ kind: "stop", reason: "off" }));
    expect(handoff.listeners.size).toBe(0);
    child.end(0);
    await stopping;
    handoff.becomeReady({ dir: sdkDir, version: "0.3.354" });
    expect(child.sent.map((m) => m.kind)).toEqual(["init", "stop"]);

    const later = new FakeChild();
    const second = make(later, handoff);
    await run(second, later);
    expect(later.sent[0]).toMatchObject({ claudeAgentSdk: { version: "0.3.354", dir: sdkDir } });
  });

  it("stops waiting when the start fails, also when the child does not end", async () => {
    const child = new FakeChild();
    const handoff = new FakeHandoff();
    const access = make(child, handoff, async () => {});
    const started = access.start(input());
    await vi.waitFor(() => expect(child.sent.length).toBe(1));
    expect(handoff.listeners.size).toBe(1);
    expect(await started).toMatch(/did not answer within/);
    expect(handoff.listeners.size).toBe(0);
    handoff.becomeReady({ dir: sdkDir, version: "0.3.354" });
    expect(child.sent.map((m) => m.kind)).toEqual(["init"]);
  });

  it("stops waiting when the child ends by itself", async () => {
    const child = new FakeChild();
    const handoff = new FakeHandoff();
    const access = make(child, handoff);
    await run(access, child);
    expect(handoff.listeners.size).toBe(1);
    child.end(1);
    expect(handoff.listeners.size).toBe(0);
    handoff.becomeReady({ dir: sdkDir, version: "0.3.354" });
    expect(child.sent.map((m) => m.kind)).toEqual(["init"]);
  });
});
