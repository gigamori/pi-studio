import { describe, expect, it, vi } from "vitest";

const spawned = vi.hoisted(() => ({
  calls: [] as Array<{ file: string; args: string[]; options: Record<string, unknown> }>,
  outcome: {} as {
    error?: Error & { code?: unknown };
    stdout?: string;
  },
}));

vi.mock("node:child_process", () => ({
  execFile: (
    file: string,
    args: string[],
    options: Record<string, unknown>,
    callback: (error: Error | null, stdout: string) => void,
  ) => {
    spawned.calls.push({ file, args, options });
    if (spawned.outcome.error) callback(spawned.outcome.error, "");
    else callback(null, spawned.outcome.stdout ?? "");
  },
}));

const { probeCliVersion } = await import("./cli-version.ts");

describe("probeCliVersion process launch", () => {
  it("starts the executable directly: no shell, a 5 second timeout, no console window", async () => {
    spawned.calls.length = 0;
    spawned.outcome = { stdout: "2.1.326 (Claude Code)\n" };
    const result = await probeCliVersion("/sdk", { resolveExecutable: () => "/opt/claude/claude" });
    expect(result).toEqual({
      kind: "version",
      version: "2.1.326",
      executable: "/opt/claude/claude",
    });
    expect(spawned.calls).toHaveLength(1);
    expect(spawned.calls[0]!.file).toBe("/opt/claude/claude");
    expect(spawned.calls[0]!.args).toEqual(["--version"]);
    expect(spawned.calls[0]!.options).toMatchObject({
      shell: false,
      timeout: 5_000,
      windowsHide: true,
    });
  });

  it("reads a non-zero exit from the process as an exit code", async () => {
    spawned.outcome = { error: Object.assign(new Error("Command failed"), { code: 2 }) };
    const result = await probeCliVersion("/sdk", { resolveExecutable: () => "/opt/claude/claude" });
    expect(result).toMatchObject({ kind: "unknown" });
    expect((result as { reason: string }).reason).toMatch(/exited with 2/);
  });

  it("reads a launch failure or a timeout as an unknown version", async () => {
    spawned.outcome = { error: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }) };
    const missing = await probeCliVersion("/sdk", { resolveExecutable: () => "/nowhere/claude" });
    expect((missing as { reason: string }).reason).toMatch(/failed: spawn ENOENT/);
    spawned.outcome = {
      error: Object.assign(new Error("timed out"), { killed: true, code: null }),
    };
    const slow = await probeCliVersion("/sdk", { resolveExecutable: () => "/opt/claude/claude" });
    expect((slow as { reason: string }).reason).toMatch(/failed: timed out/);
  });
});
