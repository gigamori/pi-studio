import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { browserExecCommandAllowed, browserSubmitAllowed } from "./browser/policy.ts";
import { parseBrowserOperation } from "./browser-operation.ts";
import { classifyCommandLabel } from "./core/command-policy.ts";
import { memberEnvOf } from "./member-env.ts";
import {
  ADMIN_AUDIT_GENESIS,
  AdminAudit,
  LineRedactor,
  RELOAD_RECORD_FILE,
  RELOAD_WINDOW_MS,
  RestrictedAccess,
  clearReloadRecord,
  manifestSettingKeys,
  reloadDecision,
  restrictedLauncherOf,
  restrictedWindowProblem,
  settingsSnapshotOf,
  takeReloadRecord,
  writeReloadRecord,
} from "./restricted-access.ts";

const BUILD = "0123456789abcdef0123456789abcdef";

class FakeChild extends EventEmitter {
  pid = 4242;
  exitCode: number | null = null;
  signalCode: string | null = null;
  stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  stderr = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  sent: unknown[] = [];
  send(message: unknown): boolean {
    this.sent.push(message);
    return true;
  }
  end(code = 0): void {
    this.exitCode = code;
    this.emit("exit", code, null);
  }
}

describe("Restricted access in the extension", () => {
  let root: string;
  let ext: string;
  let agentDir: string;
  let folder: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "restricted-access-"));
    ext = path.join(root, "ext");
    agentDir = path.join(root, "agent");
    folder = path.join(root, "ws");
    fs.mkdirSync(path.join(ext, "dist", "web-host"), { recursive: true });
    fs.writeFileSync(path.join(ext, "dist", "web-host", "web-host.cjs"), "");
    fs.mkdirSync(folder, { recursive: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const make = (child: FakeChild, extra: Record<string, unknown> = {}) => {
    const spawn = vi.fn(() => child);
    const killTree = vi.fn(async () => {
      child.end(1);
    });
    const lines: string[] = [];
    const notes: string[] = [];
    const access = new RestrictedAccess({
      execPath: "/x/Code.exe",
      env: { PATH: "/bin", ANTHROPIC_API_KEY: "sk-secret", ELECTRON_RUN_AS_NODE: "1" },
      extensionPath: ext,
      agentDir,
      platform: "linux",
      buildId: () => BUILD,
      frontSecret: () => "FRONTSECRETVALUE",
      output: (line) => lines.push(line),
      notify: (_level, message) => notes.push(message),
      spawn: spawn as never,
      killTree,
      workspaceIdOf: () => "abcdefghij0123456789",
      readyTimeoutMs: 50,
      stopTimeoutMs: 50,
      ...extra,
    });
    return { access, spawn, killTree, lines, notes };
  };

  const input = {
    folder: "",
    name: "ws",
    settings: { "pi.browserAccess.restricted.shareVsCodeHistory": { workspaceValue: true } },
    vscodeSessionDirs: ["/s"],
    cause: "on" as const,
  };

  it("starts the launcher with --member, the allowlisted environment and the init the child reads", async () => {
    const child = new FakeChild();
    const { access, spawn } = make(child);
    const started = access.start({ ...input, folder });
    await vi.waitFor(() => expect(child.sent.length).toBe(1));
    const [execPath, args, options] = spawn.mock.calls[0] as unknown as [
      string,
      string[],
      Record<string, unknown>,
    ];
    expect(execPath).toBe("/x/Code.exe");
    expect(args).toEqual([
      path.join(ext, "dist", "web-host", "web-host.cjs"),
      "--member",
      "--pi-studio-root",
      ext,
    ]);
    expect(options).toMatchObject({
      cwd: folder,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
      shell: false,
    });
    expect(options.env).toEqual({ PATH: "/bin", ELECTRON_RUN_AS_NODE: "1" });
    expect(child.sent[0]).toMatchObject({
      kind: "init",
      version: 1,
      buildId: BUILD,
      workspace: { folder, workspaceId: "abcdefghij0123456789", name: "ws" },
      vscodeSessionDirs: ["/s"],
    });
    child.emit("message", {
      kind: "ready",
      pid: 4242,
      port: 8201,
      buildId: BUILD,
      workspaceId: "abcdefghij0123456789",
      agentDir,
    });
    expect(await started).toBeUndefined();
    expect(access.current.state).toBe("running");
    expect(access.current.ready?.port).toBe(8201);
  });

  it("stops a child whose ready names another build, and does not take it", async () => {
    const child = new FakeChild();
    const { access, killTree } = make(child);
    const started = access.start({ ...input, folder });
    await vi.waitFor(() => expect(child.sent.length).toBe(1));
    child.emit("message", {
      kind: "ready",
      pid: 4242,
      port: 8201,
      buildId: "f".repeat(32),
      workspaceId: "abcdefghij0123456789",
      agentDir,
    });
    expect(await started).toMatch(/another build/);
    expect(killTree).toHaveBeenCalledWith(4242);
    expect(access.current.state).toBe("failed");
  });

  it("ends the process tree when no ready comes in time", async () => {
    const child = new FakeChild();
    const { access, killTree } = make(child);
    expect(await access.start({ ...input, folder })).toMatch(/did not answer/);
    expect(killTree).toHaveBeenCalledWith(4242);
  });

  it("sends stop, then ends the tree when the child stays", async () => {
    const child = new FakeChild();
    const { access, killTree } = make(child);
    const started = access.start({ ...input, folder });
    await vi.waitFor(() => expect(child.sent.length).toBe(1));
    child.emit("message", {
      kind: "ready",
      pid: 4242,
      port: 8201,
      buildId: BUILD,
      workspaceId: "abcdefghij0123456789",
      agentDir,
    });
    await started;
    await access.stop("off");
    expect(child.sent[1]).toEqual({ kind: "stop", reason: "off" });
    expect(killTree).toHaveBeenCalledWith(4242);
    expect(access.current.state).toBe("stopped");
  });

  it("does not end the tree when the child ends after stop", async () => {
    const child = new FakeChild();
    child.send = (message: unknown) => {
      child.sent.push(message);
      if ((message as { kind: string }).kind === "stop") setTimeout(() => child.end(0), 5);
      return true;
    };
    const { access, killTree } = make(child);
    const started = access.start({ ...input, folder });
    await vi.waitFor(() => expect(child.sent.length).toBe(1));
    child.emit("message", {
      kind: "ready",
      pid: 4242,
      port: 8201,
      buildId: BUILD,
      workspaceId: "abcdefghij0123456789",
      agentDir,
    });
    await started;
    await access.stop("restart");
    expect(killTree).not.toHaveBeenCalled();
  });

  it("takes a fatal as the reason, shows notices, and hides the front secret in the output", async () => {
    const child = new FakeChild();
    const { access, lines, notes } = make(child);
    const started = access.start({ ...input, folder });
    await vi.waitFor(() => expect(child.sent.length).toBe(1));
    child.stdout.emit("data", "line with FRONTSECRETVALUE in it\npartial ");
    child.stdout.emit("data", "FRONTSECRETVALUE end\n");
    child.emit("message", { kind: "notice", message: "x is not readable by members" });
    child.emit("message", { kind: "fatal", message: "the judge model is not set" });
    expect(await started).toBe("the judge model is not set");
    expect(lines.join("\n")).not.toContain("FRONTSECRETVALUE");
    expect(lines).toContain("line with (hidden) in it");
    expect(lines).toContain("partial (hidden) end");
    expect(notes).toEqual(["Restricted access: x is not readable by members"]);
    expect(access.current.notices).toEqual(["x is not readable by members"]);
  });

  it("drops a message that is not of the contract and runs nothing for it", async () => {
    const child = new FakeChild();
    const { access, lines } = make(child);
    void access.start({ ...input, folder });
    await vi.waitFor(() => expect(child.sent.length).toBe(1));
    child.emit("message", { kind: "open_file", path: "/etc/passwd" });
    expect(lines.some((l) => l.includes("not of the contract"))).toBe(true);
    expect(access.current.state).toBe("starting");
  });

  it("writes the administrator's audit with a hash chain, and refuses to start when it cannot", async () => {
    const child = new FakeChild();
    const { access } = make(child);
    const started = access.start({ ...input, folder });
    await vi.waitFor(() => expect(child.sent.length).toBe(1));
    child.emit("message", {
      kind: "ready",
      pid: 4242,
      port: 8201,
      buildId: BUILD,
      workspaceId: "abcdefghij0123456789",
      agentDir,
    });
    await started;
    access.recordSharing(false);
    await access.stop("off");
    const dir = path.join(agentDir, "web-host", "audit", "abcdefghij0123456789");
    const files = fs.readdirSync(dir);
    expect(files.every((f) => /^admin-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))).toBe(true);
    const rows = fs.readFileSync(path.join(dir, files[0]!), "utf8").trimEnd().split("\n");
    const parsed = rows.map((r) => JSON.parse(r) as Record<string, unknown>);
    expect(parsed.map((r) => r.op)).toEqual([
      "restricted_start",
      "share_vscode_history",
      "restricted_stop",
    ]);
    expect(parsed[0]!.prev).toBe(ADMIN_AUDIT_GENESIS);
    expect(parsed[1]!.prev).toBe(createHash("sha256").update(rows[0]!).digest("hex"));
    expect(parsed.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(Object.keys(parsed[0]!)).toEqual([
      "time",
      "seq",
      "workspace",
      "run",
      "connection",
      "user",
      "origin",
      "session",
      "op",
      "result",
      "reason",
      "detail",
      "prev",
    ]);
    fs.appendFileSync(path.join(dir, files[0]!), "{broken");
    const again = make(new FakeChild());
    expect(await again.access.start({ ...input, folder })).toMatch(/audit cannot be written/);
    expect(again.spawn).not.toHaveBeenCalled();
  });

  it("notes a run that ended without its stop at the next start", () => {
    const dir = path.join(root, "audit");
    const audit = new AdminAudit();
    audit.record(dir, "w", "restricted_start");
    expect(audit.last(dir).op).toBe("restricted_start");
  });

  it("starts nothing when the launcher is not bundled", async () => {
    fs.rmSync(path.join(ext, "dist"), { recursive: true });
    const child = new FakeChild();
    const { access, spawn } = make(child);
    expect(await access.start({ ...input, folder })).toMatch(/not bundled/);
    expect(spawn).not.toHaveBeenCalled();
    expect(restrictedLauncherOf(ext)).toHaveProperty("error");
  });

  it("refuses a window that is not one local folder with an origin and free ports", () => {
    const ok = {
      folders: 1,
      workspaceFile: false,
      remote: false,
      origins: ["https://h:8444"],
      portConflict: undefined,
    };
    expect(restrictedWindowProblem(ok)).toBeUndefined();
    expect(restrictedWindowProblem({ ...ok, remote: true })).toMatch(/remote/);
    expect(restrictedWindowProblem({ ...ok, folders: 2 })).toMatch(/one folder/);
    expect(restrictedWindowProblem({ ...ok, folders: 0 })).toMatch(/one folder/);
    expect(restrictedWindowProblem({ ...ok, workspaceFile: true })).toMatch(/one folder/);
    expect(restrictedWindowProblem({ ...ok, origins: [] })).toMatch(/origin/);
    expect(restrictedWindowProblem({ ...ok, portConflict: "overlap" })).toBe("overlap");
  });

  it("tells a reload from a new window by the stop time alone", () => {
    const now = 1_000_000;
    const at = (stoppedAt: unknown) => JSON.stringify({ stoppedAt });
    expect(RELOAD_WINDOW_MS).toBe(20_000);
    expect(reloadDecision(undefined, now)).toBe("none");
    expect(reloadDecision(at(now - 19_000), now)).toBe("restart");
    expect(reloadDecision(at(now - RELOAD_WINDOW_MS), now)).toBe("restart");
    expect(reloadDecision(at(now - 21_000), now)).toBe("none");
    expect(reloadDecision(at(now - RELOAD_WINDOW_MS - 1), now)).toBe("none");
    expect(reloadDecision(at(now + 1000), now), "a stop time after now").toBe("none");
    expect(reloadDecision("", now)).toBe("none");
    expect(reloadDecision('{"stoppedAt":', now)).toBe("none");
    expect(reloadDecision("null", now)).toBe("none");
    expect(reloadDecision(`[${now}]`, now)).toBe("none");
    expect(reloadDecision(at(String(now - 1000)), now)).toBe("none");
    expect(reloadDecision(at(now - 1000.5), now)).toBe("none");
    expect(
      reloadDecision(JSON.stringify({ stoppedAt: now - 1000, sessionId: "s" }), now),
      "a record with another field",
    ).toBe("none");
  });

  it("writes the reload record, and takes it only once", () => {
    const dir = path.join(root, "storage", "ext");
    expect(takeReloadRecord(dir)).toBeUndefined();
    writeReloadRecord(dir, 1234);
    expect(JSON.parse(fs.readFileSync(path.join(dir, RELOAD_RECORD_FILE), "utf8"))).toEqual({
      stoppedAt: 1234,
    });
    expect(takeReloadRecord(dir)).toBe(JSON.stringify({ stoppedAt: 1234 }));
    expect(fs.existsSync(path.join(dir, RELOAD_RECORD_FILE))).toBe(false);
    expect(takeReloadRecord(dir)).toBeUndefined();
    writeReloadRecord(dir, 5678);
    clearReloadRecord(dir);
    expect(fs.existsSync(path.join(dir, RELOAD_RECORD_FILE))).toBe(false);
  });

  it("refuses to start for the agent directory or a folder inside it, and starts nothing", async () => {
    fs.mkdirSync(path.join(agentDir, "skills", "x"), { recursive: true });
    for (const inside of [agentDir, path.join(agentDir, "skills", "x")]) {
      const child = new FakeChild();
      const { access, spawn } = make(child);
      const reason = await access.start({ ...input, folder: inside });
      expect(reason).toMatch(/agent directory/);
      expect(reason).toMatch(/open a folder outside the agent directory/);
      expect(spawn).not.toHaveBeenCalled();
      expect(access.current.state).toBe("failed");
      expect(access.current.lastError).toBe(reason);
      expect(fs.existsSync(path.join(agentDir, "web-host", "audit")), "no audit line").toBe(false);
    }
  });

  it("leaves the agent directory check to the child's layout check for a folder that holds it", async () => {
    const child = new FakeChild();
    const { access, spawn } = make(child);
    void access.start({ ...input, folder: root });
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
    child.end(1);
  });

  it("puts every declared pi.* key in the settings snapshot, the ones the child reads among them", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"),
    );
    const keys = manifestSettingKeys(manifest);
    const snapshot = settingsSnapshotOf(keys, (key) => ({ defaultValue: key }));
    for (const key of [
      "pi.browserAccess.restricted.auditDir",
      "pi.browserAccess.restricted.graceSeconds",
      "pi.browserAccess.restricted.origins",
      "pi.browserAccess.restricted.portRange",
      "pi.browserAccess.restricted.reauthSeconds",
      "pi.browserAccess.restricted.scratchDir",
      "pi.browserAccess.restricted.shareVsCodeHistory",
      "pi.browserAccess.restricted.writablePaths",
      "pi.workspaceSandbox.allowedPaths",
      "pi.workspaceSandbox.shellReviewEngine",
      "pi.workspaceSandbox.shellReviewProvider",
      "pi.workspaceSandbox.shellReviewModel",
      "pi.taskflow.enabled",
    ]) {
      expect(snapshot[key], key).toEqual({ defaultValue: key });
    }
    expect(Object.keys(snapshot).length).toBe(keys.length);
  });

  it("hands the child the allowlisted environment only", () => {
    expect(
      memberEnvOf({ Path: "p", AWS_SECRET_ACCESS_KEY: "x", LC_ALL: "C", "=C:": "c" }, "win32"),
    ).toEqual({ Path: "p", LC_ALL: "C", "=C:": "c", ELECTRON_RUN_AS_NODE: "1" });
  });

  it("splits lines across chunks before hiding the secret", () => {
    const out: string[] = [];
    const r = new LineRedactor(
      () => "ABCDEF",
      (l) => out.push(l),
    );
    r.push("x ABC");
    r.push("DEF y\r\nz");
    r.flush();
    expect(out).toEqual(["x (hidden) y", "z"]);
  });

  it("reads /browser as the chat host's operation, which only the extension's pages may run", () => {
    expect(classifyCommandLabel("/browser")).toEqual({ kind: "browser", arg: undefined });
    expect(classifyCommandLabel("/browser restricted on")).toEqual({
      kind: "browser",
      arg: "restricted on",
    });
    expect(classifyCommandLabel("/browserx").kind).toBe("default");
    expect(parseBrowserOperation("restricted  ON")).toBe("restricted on");
    expect(parseBrowserOperation("power url")).toBe("power url");
    expect(parseBrowserOperation("rm -rf")).toBeUndefined();
    const builtInOnly = () => undefined;
    const command = classifyCommandLabel("/browser restricted off");
    expect(browserExecCommandAllowed("extension", command, builtInOnly)).toBe(true);
    expect(browserExecCommandAllowed("restricted", command, builtInOnly)).toBe(false);
    expect(browserExecCommandAllowed("webHost", command, builtInOnly)).toBe(false);
    expect(browserSubmitAllowed("restricted", "/browser restricted off", builtInOnly)).toBe(false);
    expect(browserSubmitAllowed("webHost", "/browser", builtInOnly)).toBe(false);
    expect(browserSubmitAllowed("extension", "/browser", builtInOnly)).toBe(true);
  });
});
