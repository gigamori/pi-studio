import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { BUILD_ID_FILE, BUILD_ID_PATTERN, parseBuildId, readBuildId } from "./build-id.ts";

const SCRIPT = path.join(__dirname, "..", "scripts", "write-build-id.cjs");
const made: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "build-id-"));
  made.push(dir);
  return dir;
}

function writeBuildId(dir: string): { status: number | null; stderr: string } {
  const run = spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8", windowsHide: true });
  return { status: run.status, stderr: run.stderr };
}

afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("build ID", () => {
  it("writes a new ID of the form at every build", () => {
    const dir = tempDir();
    expect(writeBuildId(dir).status).toBe(0);
    const first = readBuildId(dir);
    expect(first).toMatch(BUILD_ID_PATTERN);
    expect(writeBuildId(dir).status).toBe(0);
    const second = readBuildId(dir);
    expect(second).toMatch(BUILD_ID_PATTERN);
    expect(second, "a build run again must have another ID").not.toBe(first);
  });

  it("refuses to write into a directory that is not there", () => {
    const run = writeBuildId(path.join(tempDir(), "missing"));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("build first");
  });

  it("reads no ID from a missing, broken or wrong file", () => {
    const dir = tempDir();
    expect(readBuildId(dir)).toBeUndefined();
    fs.writeFileSync(path.join(dir, BUILD_ID_FILE), "{");
    expect(readBuildId(dir)).toBeUndefined();
    expect(parseBuildId(JSON.stringify({ buildId: "ABC" }))).toBeUndefined();
    expect(
      parseBuildId(JSON.stringify({ id: "0123456789abcdef0123456789abcdef" })),
    ).toBeUndefined();
    expect(parseBuildId(JSON.stringify({ buildId: "0123456789abcdef0123456789abcdef" }))).toBe(
      "0123456789abcdef0123456789abcdef",
    );
  });
});
