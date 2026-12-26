import { describe, expect, it, vi } from "vitest";
import {
  checkCliVersion,
  CLI_VERSION_TIMEOUT_MS,
  compareVersions,
  parseCliVersion,
  probeCliVersion,
  type CliRun,
  type CliVersionResult,
} from "./cli-version.ts";

describe("parseCliVersion", () => {
  it.each([
    ["2.1.326 (Claude Code)\n", "2.1.326"],
    ["  2.1.354\r\n", "2.1.354"],
    ["10.0.0", "10.0.0"],
  ])("reads %j", (output, version) => {
    expect(parseCliVersion(output)).toBe(version);
  });

  it.each(["", "claude", "v2.1.326", "2.1", "2.1.x", "2.1.3.4", "error: 2.1.326"])(
    "reads no version from %j",
    (output) => {
      expect(parseCliVersion(output)).toBeUndefined();
    },
  );
});

describe("compareVersions", () => {
  it.each([
    ["2.1.326", "2.1.354", -1],
    ["2.1.354", "2.1.354", 0],
    ["2.1.355", "2.1.354", 1],
    ["2.2.0", "2.1.354", 1],
    ["3.0.0", "2.99.999", 1],
    ["2.1.99", "2.1.100", -1],
    ["2.1.9", "2.1.10", -1],
  ])("%s against %s", (a, b, order) => {
    expect(Math.sign(compareVersions(a, b))).toBe(order);
  });

  it("refuses a text that is not x.y.z", () => {
    expect(() => compareVersions("latest", "2.1.354")).toThrow(/not x\.y\.z/);
  });
});

describe("checkCliVersion", () => {
  const found = (version: string): CliVersionResult => ({
    kind: "version",
    version,
    executable: "/bin/claude",
  });

  it("calls an older CLI older", () => {
    expect(checkCliVersion(found("2.1.326"), "2.1.354")).toEqual({
      kind: "older",
      cli: "2.1.326",
      required: "2.1.354",
    });
  });

  it("calls the same version the same", () => {
    expect(checkCliVersion(found("2.1.354"), "2.1.354").kind).toBe("same");
  });

  it("calls a newer CLI newer", () => {
    expect(checkCliVersion(found("2.2.0"), "2.1.354").kind).toBe("newer");
  });

  it("leaves a CLI whose version could not be read unknown, with the reason", () => {
    const unknown: CliVersionResult = { kind: "unknown", reason: "no claude on PATH" };
    expect(checkCliVersion(unknown, "2.1.354")).toEqual({
      kind: "unknown",
      reason: "no claude on PATH",
    });
  });

  it("leaves it unknown when the SDK names no CLI version", () => {
    expect(checkCliVersion(found("2.1.326"), undefined).kind).toBe("unknown");
    expect(checkCliVersion(found("2.1.326"), "next").kind).toBe("unknown");
  });
});

describe("probeCliVersion", () => {
  const exe = "/opt/claude/claude";
  const probe = (
    run: (file: string, args: readonly string[], timeoutMs: number) => Promise<CliRun>,
    resolveExecutable: (dir: string) => string = () => exe,
  ) => probeCliVersion("/sdk", { run, resolveExecutable });

  it("runs the resolved executable with --version and a 5 second timeout, and reads the version", async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: "2.1.326 (Claude Code)\n" }));
    const resolveExecutable = vi.fn(() => exe);
    const result = await probeCliVersion("/sdk/dir", { run, resolveExecutable });
    expect(result).toEqual({ kind: "version", version: "2.1.326", executable: exe });
    expect(resolveExecutable).toHaveBeenCalledWith("/sdk/dir");
    expect(run).toHaveBeenCalledWith(exe, ["--version"], 5_000);
    expect(CLI_VERSION_TIMEOUT_MS).toBe(5_000);
  });

  it("passes on a timeout that the caller sets", async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: "2.1.326" }));
    await probeCliVersion("/sdk", { run, resolveExecutable: () => exe, timeoutMs: 123 });
    expect(run).toHaveBeenCalledWith(exe, ["--version"], 123);
  });

  it.each([".cmd", ".CMD", ".bat", ".ps1"])("never runs a %s shim", async (extension) => {
    const run = vi.fn(async () => ({ code: 0, stdout: "2.1.326" }));
    const result = await probe(run, () => `C:\\npm\\claude${extension}`);
    expect(run).not.toHaveBeenCalled();
    expect(result).toMatchObject({ kind: "unknown" });
    expect((result as { reason: string }).reason).toMatch(/shell script/);
  });

  it("leaves the version unknown when the executable cannot be resolved", async () => {
    const result = await probe(
      async () => ({ code: 0, stdout: "2.1.326" }),
      () => {
        throw new Error("Claude native binary not found for win32-x64");
      },
    );
    expect(result).toEqual({
      kind: "unknown",
      reason: "Claude native binary not found for win32-x64",
    });
  });

  it("leaves the version unknown when the process cannot start or times out", async () => {
    const result = await probe(async () => {
      throw new Error("spawn ENOENT");
    });
    expect(result).toMatchObject({ kind: "unknown", executable: exe });
    expect((result as { reason: string }).reason).toMatch(/--version failed: spawn ENOENT/);
  });

  it("leaves the version unknown on a non-zero exit", async () => {
    const result = await probe(async () => ({ code: 1, stdout: "2.1.326" }));
    expect((result as { reason: string }).reason).toMatch(/exited with 1/);
  });

  it("leaves the version unknown when the output has no version", async () => {
    const result = await probe(async () => ({ code: 0, stdout: "not a version\n" }));
    expect((result as { reason: string }).reason).toMatch(/printed no x\.y\.z version/);
  });
});
