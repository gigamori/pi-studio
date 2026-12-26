import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  ensureAccessKey,
  liveWindows,
  makeAccessKeyAgain,
  readAccessKey,
  removeWindowRecord,
  writeWindowRecord,
} from "./browser-directory.ts";

describe("the access key and the window records under the agent dir", () => {
  let agentDir: string;
  const folder = (): string => path.join(agentDir, "open-in-browser");
  const keyFile = (): string => path.join(folder(), "access-key");
  const recordFile = (pid: number): string => path.join(folder(), "windows", `${pid}.json`);

  beforeEach(() => {
    agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "browser-directory-"));
  });

  afterEach(() => {
    fs.rmSync(agentDir, { recursive: true, force: true });
  });

  it("makes the access key once and gives the same one afterwards", () => {
    const first = ensureAccessKey(agentDir);

    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(fs.readFileSync(keyFile(), "utf8")).toBe(first);
    expect(ensureAccessKey(agentDir)).toBe(first);
    expect(readAccessKey(agentDir)).toBe(first);
  });

  it("takes the key another window wrote first instead of its own", () => {
    const make = (): string => {
      fs.mkdirSync(path.dirname(keyFile()), { recursive: true });
      fs.writeFileSync(keyFile(), "key-of-the-other-window");
      return "key-of-this-window";
    };

    expect(ensureAccessKey(agentDir, make)).toBe("key-of-the-other-window");
    expect(fs.readFileSync(keyFile(), "utf8")).toBe("key-of-the-other-window");
  });

  it.runIf(process.platform !== "win32")("writes the key readable by its owner only", () => {
    ensureAccessKey(agentDir);
    expect(fs.statSync(keyFile()).mode & 0o777).toBe(0o600);
  });

  it("reads no key while there is no file, or an empty one", () => {
    expect(readAccessKey(agentDir)).toBeUndefined();
    fs.mkdirSync(path.dirname(keyFile()), { recursive: true });
    fs.writeFileSync(keyFile(), "");
    expect(readAccessKey(agentDir)).toBeUndefined();
  });

  it("makes the key again over the old one", () => {
    const old = ensureAccessKey(agentDir);

    const made = makeAccessKeyAgain(agentDir);

    expect(made).not.toBe(old);
    expect(made).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(readAccessKey(agentDir)).toBe(made);
  });

  it("makes the key again when there was no key", () => {
    const made = makeAccessKeyAgain(agentDir);

    expect(readAccessKey(agentDir)).toBe(made);
  });

  it("lists the windows whose process lives, and removes the records of the others", () => {
    writeWindowRecord(agentDir, {
      pid: 11,
      port: 8102,
      runId: "run-b",
      workspace: "beta",
      editor: "VSCodium",
    });
    writeWindowRecord(agentDir, { pid: 10, port: 8101, runId: "run-a", workspace: "alpha" });
    writeWindowRecord(agentDir, { pid: 12, port: 8103, runId: "run-c" });

    const windows = liveWindows(agentDir, (pid) => pid !== 12);

    expect(windows).toEqual([
      { pid: 10, port: 8101, runId: "run-a", workspace: "alpha" },
      { pid: 11, port: 8102, runId: "run-b", workspace: "beta", editor: "VSCodium" },
    ]);
    expect(fs.existsSync(recordFile(12))).toBe(false);
    expect(fs.existsSync(recordFile(10))).toBe(true);
  });

  it("holds no key in a record", () => {
    writeWindowRecord(agentDir, { pid: 13, port: 8101, runId: "run-a" });

    const text = fs.readFileSync(recordFile(13), "utf8");

    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["pid", "port", "runId"]);
  });

  it("skips a record it cannot read, and keeps it", () => {
    fs.mkdirSync(path.dirname(recordFile(1)), { recursive: true });
    fs.writeFileSync(recordFile(20), "{ not json");
    fs.writeFileSync(recordFile(21), JSON.stringify({ pid: 21, port: 99999, runId: "x" }));

    expect(liveWindows(agentDir, () => true)).toEqual([]);
    expect(fs.existsSync(recordFile(20))).toBe(true);
  });

  it("skips a record without a run id, such as one that holds a start key, and keeps it", () => {
    fs.mkdirSync(path.dirname(recordFile(1)), { recursive: true });
    fs.writeFileSync(recordFile(22), JSON.stringify({ pid: 22, port: 8101, startKey: "sk-old" }));
    writeWindowRecord(agentDir, { pid: 23, port: 8102, runId: "run-new" });

    expect(liveWindows(agentDir, () => true)).toEqual([{ pid: 23, port: 8102, runId: "run-new" }]);
    expect(fs.existsSync(recordFile(22))).toBe(true);
  });

  it("removes this window's record when it stops", () => {
    writeWindowRecord(agentDir, { pid: 30, port: 8101, runId: "run" });

    removeWindowRecord(agentDir, 30);
    removeWindowRecord(agentDir, 30);

    expect(fs.existsSync(recordFile(30))).toBe(false);
  });

  it("counts this process as alive and a pid no process has as gone", () => {
    writeWindowRecord(agentDir, { pid: process.pid, port: 8101, runId: "run" });

    expect(liveWindows(agentDir).map((w) => w.pid)).toEqual([process.pid]);
  });
});
