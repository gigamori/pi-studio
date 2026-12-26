import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultRun,
  FactsCache,
  flipCase,
  observeFacts,
  type RunFn,
  type RunResult,
  type StatFn,
} from "./observe.ts";

interface Call {
  file: string;
  args: string[];
  cwd: string | undefined;
}

function recorder(answer: (call: Call) => RunResult): { run: RunFn; calls: Call[] } {
  const calls: Call[] = [];
  const run: RunFn = async (file, args, opts) => {
    const call = { file, args, cwd: opts.cwd };
    calls.push(call);
    return answer(call);
  };
  return { run, calls };
}

const codePage932 = (): RunResult => ({ kind: "exit", code: 0, stdout: "932\r\n" });

describe("flipCase", () => {
  it.each([
    ["/home/user/.pi/agent", "/home/user/.pi/AGENT"],
    ["C:\\Users\\me\\.pi\\agent", "C:\\Users\\me\\.pi\\AGENT"],
    ["C:\\Users\\me\\.1", "C:\\Users\\ME\\.1"],
    ["/data/Mixed", "/data/mIXED"],
  ])("%s becomes %s", (input, expected) => {
    expect(flipCase(input)).toBe(expected);
  });

  it("returns null when no segment has a letter", () => {
    expect(flipCase("/1/2/3")).toBeNull();
    expect(flipCase("C:\\")).toBeNull();
  });

  it("leaves the drive segment alone", () => {
    expect(flipCase("C:\\")).toBeNull();
    expect(flipCase("c:\\x")).toBe("c:\\X");
  });
});

describe("observeFacts git", () => {
  it("starts no git process and states no core.autocrlf, for every target", async () => {
    for (const target of ["harness", "global", "project"] as const) {
      const { run, calls } = recorder(codePage932);
      const facts = await observeFacts({
        target,
        platform: "win32",
        cwd: "C:\\work",
        deps: { run },
      });
      expect(calls.filter((c) => c.file === "git")).toEqual([]);
      expect(calls.map((c) => c.file)).toEqual(target === "harness" ? [] : ["powershell"]);
      expect(Object.keys(facts)).not.toContain("autocrlf");
    }
  });
});

describe("observeFacts code page", () => {
  it("reads it for global and project on win32 with a direct powershell call", async () => {
    for (const target of ["global", "project"] as const) {
      const { run, calls } = recorder(codePage932);
      const facts = await observeFacts({
        target,
        platform: "win32",
        cwd: "C:\\work",
        deps: { run },
      });
      expect(facts.codePage).toBe(932);
      const ps = calls.find((c) => c.file === "powershell");
      expect(ps?.args).toEqual(["-NoProfile", "-Command", "[Console]::OutputEncoding.CodePage"]);
    }
  });

  it("never reads it for the harness", async () => {
    const { run, calls } = recorder(codePage932);
    const facts = await observeFacts({
      target: "harness",
      platform: "win32",
      cwd: "C:\\work",
      deps: { run },
    });
    expect(facts.codePage).toBeUndefined();
    expect(calls.some((c) => c.file === "powershell")).toBe(false);
  });

  it("never reads it off win32", async () => {
    const { run, calls } = recorder(codePage932);
    const facts = await observeFacts({
      target: "global",
      platform: "linux",
      deps: { run },
    });
    expect(facts.codePage).toBeUndefined();
    expect(calls.some((c) => c.file === "powershell")).toBe(false);
  });

  it("omits it when the output is not a positive integer or the call fails", async () => {
    const answers: RunResult[] = [
      { kind: "exit", code: 0, stdout: "not a number" },
      { kind: "exit", code: 0, stdout: "0" },
      { kind: "exit", code: 0, stdout: "" },
      { kind: "exit", code: 1, stdout: "932" },
      { kind: "failed" },
    ];
    for (const answer of answers) {
      const { run } = recorder(() => answer);
      const facts = await observeFacts({
        target: "global",
        platform: "win32",
        deps: { run },
      });
      expect(facts.codePage).toBeUndefined();
    }
  });
});

describe("observeFacts case sensitivity", () => {
  const same = { dev: 1n, ino: 5n };

  function statOf(map: Record<string, { dev: bigint; ino: bigint } | null>): {
    stat: StatFn;
    seen: string[];
  } {
    const seen: string[] = [];
    const stat: StatFn = async (p) => {
      seen.push(p);
      if (!(p in map)) throw new Error(`unexpected stat ${p}`);
      return map[p] ?? null;
    };
    return { stat, seen };
  }

  const base = { target: "harness", platform: "linux" } as const;

  it("same inode for both spellings means case-insensitive", async () => {
    const { stat, seen } = statOf({ "/a/agent": same, "/a/AGENT": same });
    const facts = await observeFacts({ ...base, agentDir: "/a/agent", deps: { stat } });
    expect(facts.caseSensitive).toBe(false);
    expect(seen).toEqual(["/a/agent", "/a/AGENT"]);
  });

  it("a missing flipped path means case-sensitive", async () => {
    const { stat } = statOf({ "/a/agent": same, "/a/AGENT": null });
    const facts = await observeFacts({ ...base, agentDir: "/a/agent", deps: { stat } });
    expect(facts.caseSensitive).toBe(true);
  });

  it("different inodes mean case-sensitive", async () => {
    const { stat } = statOf({ "/a/agent": same, "/a/AGENT": { dev: 1n, ino: 6n } });
    const facts = await observeFacts({ ...base, agentDir: "/a/agent", deps: { stat } });
    expect(facts.caseSensitive).toBe(true);
  });

  it("omits the fact when the original path is missing", async () => {
    const { stat } = statOf({ "/a/agent": null });
    const facts = await observeFacts({ ...base, agentDir: "/a/agent", deps: { stat } });
    expect(facts.caseSensitive).toBeUndefined();
  });

  it("omits the fact when the inode is zero", async () => {
    const { stat } = statOf({ "/a/agent": { dev: 1n, ino: 0n }, "/a/AGENT": { dev: 1n, ino: 0n } });
    const facts = await observeFacts({ ...base, agentDir: "/a/agent", deps: { stat } });
    expect(facts.caseSensitive).toBeUndefined();
  });

  it("omits the fact when stat throws", async () => {
    const stat: StatFn = async () => {
      throw new Error("denied");
    };
    const facts = await observeFacts({ ...base, agentDir: "/a/agent", deps: { stat } });
    expect(facts.caseSensitive).toBeUndefined();
  });

  it("omits the fact without an agent directory or letters to flip", async () => {
    const { stat, seen } = statOf({});
    expect((await observeFacts({ ...base, deps: { stat } })).caseSensitive).toBeUndefined();
    expect(
      (await observeFacts({ ...base, agentDir: "/1/2", deps: { stat } })).caseSensitive,
    ).toBeUndefined();
    expect(seen).toEqual([]);
  });
});

describe("observeFacts shell", () => {
  beforeEach(() => {
    vi.stubEnv("SystemRoot", "C:\\Windows");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("classifies the supplied path on win32", async () => {
    const facts = await observeFacts({
      target: "harness",
      platform: "win32",
      shellPath: "C:\\Windows\\System32\\bash.exe",
    });
    expect(facts.shell).toEqual({ kind: "wsl", path: "C:\\Windows\\System32\\bash.exe" });
  });

  it("omits the shell without a path and off win32", async () => {
    expect((await observeFacts({ target: "harness", platform: "win32" })).shell).toBeUndefined();
    expect(
      (await observeFacts({ target: "harness", platform: "linux", shellPath: "/bin/bash" })).shell,
    ).toBeUndefined();
  });
});

describe("FactsCache", () => {
  beforeEach(() => {
    vi.stubEnv("SystemRoot", "C:\\Windows");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("observes once per working directory and again for a new one", async () => {
    const cache = new FactsCache();
    const { run, calls } = recorder(codePage932);
    const opts = { target: "project", platform: "win32", deps: { run }, cache } as const;
    await observeFacts({ ...opts, cwd: "C:\\work\\one" });
    await observeFacts({ ...opts, cwd: "C:\\work\\one" });
    await observeFacts({ ...opts, cwd: "C:\\work\\one" });
    expect(calls).toHaveLength(1);
    await observeFacts({ ...opts, cwd: "C:\\work\\two" });
    expect(calls).toHaveLength(2);
  });

  it("shares one in-flight observation between concurrent callers", async () => {
    const cache = new FactsCache();
    const { run, calls } = recorder(codePage932);
    const opts = {
      target: "project",
      platform: "win32",
      deps: { run },
      cache,
      cwd: "C:\\w",
    } as const;
    await Promise.all([observeFacts(opts), observeFacts(opts), observeFacts(opts)]);
    expect(calls).toHaveLength(1);
  });

  it("keys by target and agent directory too", async () => {
    const cache = new FactsCache();
    const { run, calls } = recorder(codePage932);
    const opts = { platform: "win32", deps: { run }, cache, cwd: "C:\\w" } as const;
    await observeFacts({ ...opts, target: "global" });
    await observeFacts({ ...opts, target: "project" });
    expect(calls).toHaveLength(2);
  });

  it("recomputes the shell fact on every call while the probes stay cached", async () => {
    const cache = new FactsCache();
    const { run, calls } = recorder(codePage932);
    const opts = {
      target: "project",
      platform: "win32",
      deps: { run },
      cache,
      cwd: "C:\\w",
    } as const;
    const a = await observeFacts({ ...opts, shellPath: "C:\\Program Files\\Git\\bin\\bash.exe" });
    const b = await observeFacts({ ...opts, shellPath: "C:\\Windows\\System32\\bash.exe" });
    expect(a.shell?.kind).toBe("msys");
    expect(b.shell?.kind).toBe("wsl");
    expect(calls).toHaveLength(1);
  });

  it("clear drops the entries", async () => {
    const cache = new FactsCache();
    const { run, calls } = recorder(codePage932);
    const opts = {
      target: "project",
      platform: "win32",
      deps: { run },
      cache,
      cwd: "C:\\w",
    } as const;
    await observeFacts(opts);
    cache.clear();
    await observeFacts(opts);
    expect(calls).toHaveLength(2);
  });

  it("does not keep an observation in which a probe failed, so the next caller observes again", async () => {
    const cache = new FactsCache();
    let failing = true;
    const { run, calls } = recorder(() =>
      failing ? { kind: "failed" } : { kind: "exit", code: 0, stdout: "932\r\n" },
    );
    const opts = {
      target: "project",
      platform: "win32",
      deps: { run },
      cache,
      cwd: "C:\\w",
    } as const;
    const lost = await observeFacts(opts);
    expect(lost.codePage).toBeUndefined();
    failing = false;
    const retried = await observeFacts(opts);
    expect(retried.codePage).toBe(932);
    expect(calls).toHaveLength(2);
    await observeFacts(opts);
    expect(calls).toHaveLength(2);
  });

  it("hands a failed observation to the callers already waiting for it, then drops it", async () => {
    const cache = new FactsCache();
    const { run, calls } = recorder(() => ({ kind: "failed" }));
    const opts = {
      target: "project",
      platform: "win32",
      deps: { run },
      cache,
      cwd: "C:\\w",
    } as const;
    await Promise.all([observeFacts(opts), observeFacts(opts), observeFacts(opts)]);
    expect(calls).toHaveLength(1);
    await observeFacts(opts);
    expect(calls).toHaveLength(2);
  });

  it("keeps an observation in which a probe answered that the fact cannot be told", async () => {
    const cache = new FactsCache();
    const seen: string[] = [];
    const stat: StatFn = async (p) => {
      seen.push(p);
      return { dev: 1n, ino: 0n };
    };
    const opts = {
      target: "harness",
      platform: "linux",
      deps: { stat },
      cache,
      cwd: "/w",
      agentDir: "/home/u/Agent",
    } as const;
    const facts = await observeFacts(opts);
    await observeFacts(opts);
    expect(facts.caseSensitive).toBeUndefined();
    expect(seen).toHaveLength(2);
  });

  it("does not keep an observation in which the code page probe exited with a code that is no answer", async () => {
    const cache = new FactsCache();
    const { run, calls } = recorder(() => ({ kind: "exit", code: 128, stdout: "" }));
    const opts = {
      target: "project",
      platform: "win32",
      deps: { run },
      cache,
      cwd: "C:\\w",
    } as const;
    await observeFacts(opts);
    await observeFacts(opts);
    expect(calls).toHaveLength(2);
  });

  it("does not keep an observation in which the case-sensitivity probe threw", async () => {
    const cache = new FactsCache();
    const { run, calls } = recorder(codePage932);
    const stat: StatFn = async () => {
      throw new Error("EACCES");
    };
    const opts = {
      target: "project",
      platform: "win32",
      deps: { run, stat },
      cache,
      cwd: "C:\\w",
      agentDir: "C:\\Users\\u\\Agent",
    } as const;
    const facts = await observeFacts(opts);
    expect(facts.caseSensitive).toBeUndefined();
    expect(facts.codePage).toBe(932);
    await observeFacts(opts);
    expect(calls).toHaveLength(2);
  });

  it("without a cache every call observes again", async () => {
    const { run, calls } = recorder(codePage932);
    const opts = { target: "project", platform: "win32", deps: { run }, cwd: "C:\\w" } as const;
    await observeFacts(opts);
    await observeFacts(opts);
    expect(calls).toHaveLength(2);
  });
});

describe("defaultRun", () => {
  it("returns exit 0 with stdout", async () => {
    const r = await defaultRun(process.execPath, ["-e", "process.stdout.write('ok')"], {
      timeoutMs: 10000,
    });
    expect(r).toEqual({ kind: "exit", code: 0, stdout: "ok" });
  });

  it("keeps a non-zero exit code", async () => {
    const r = await defaultRun(process.execPath, ["-e", "process.exit(3)"], { timeoutMs: 10000 });
    expect(r).toMatchObject({ kind: "exit", code: 3 });
  });

  it("reports a missing binary as failed", async () => {
    const r = await defaultRun("pi-studio-env-no-such-binary", [], { timeoutMs: 10000 });
    expect(r).toEqual({ kind: "failed" });
  });

  it("reports a missing cwd as failed", async () => {
    const r = await defaultRun(process.execPath, ["-e", "0"], {
      cwd: path.join(os.tmpdir(), "pi-studio-env-no-such-dir", "x"),
      timeoutMs: 10000,
    });
    expect(r).toEqual({ kind: "failed" });
  });

  it("reports a timeout as failed", async () => {
    const r = await defaultRun(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], {
      timeoutMs: 300,
    });
    expect(r).toEqual({ kind: "failed" });
  });
});

describe("observeFacts with the real filesystem", () => {
  let dir = "";

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "envfacts-"));
  });

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it.runIf(process.platform === "win32")("finds the Windows volume case-insensitive", async () => {
    const facts = await observeFacts({ target: "harness", agentDir: dir });
    expect(facts.caseSensitive).toBe(false);
  });
});
