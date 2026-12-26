import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectBlocks, detectEnvBlocks } from "../env-facts/index.ts";
import { fakeDeps, type FakeCall } from "./fake-deps.ts";
import { createObserver, generateBlock } from "./generate.ts";

const SHELL = "C:/Tools/git/bin/bash.exe";

let root: string;
let agentDir: string;
let repo: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "env-skill-gen-"));
  agentDir = join(root, "agent");
  repo = join(root, "repo");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function observer(options: Parameters<typeof fakeDeps>[0], platform: NodeJS.Platform = "win32") {
  return createObserver({ platform, shellPath: SHELL, agentDir, deps: fakeDeps(options) });
}

describe("generate: the block for each target", () => {
  it("is one tagged block with a body that the harness detector reads back", async () => {
    const block = await generateBlock(observer({}), "global", repo);

    const detection = detectEnvBlocks(block);
    expect(detection.blocks).toHaveLength(1);
    expect(detection.blocks[0]?.closed).toBe(true);
    expect(detection.hasBody).toBe(true);
    expect(block.startsWith('<pi-studio-env id="env">\n')).toBe(true);
  });

  it("is classified as the environment block with id env, for both targets", async () => {
    for (const target of ["global", "project"] as const) {
      const block = await generateBlock(observer({}), target, repo);

      const classified = detectBlocks(block);
      expect(classified.map((b) => [b.kind, b.id])).toEqual([["env", "env"]]);
    }
  });

  it("states no core.autocrlf line and starts no git process, for either target", async () => {
    const calls: FakeCall[] = [];
    const o = observer({ codePage: 932, calls });

    for (const target of ["global", "project"] as const) {
      expect(await generateBlock(o, target, repo)).not.toContain("core.autocrlf");
    }

    expect(calls.map((c) => c.file)).toContain("powershell");
    expect(calls.filter((c) => c.file === "git")).toEqual([]);
  });

  it("states the same facts for global and project", async () => {
    const o = observer({ codePage: 932 });

    expect(await generateBlock(o, "global", repo)).toBe(await generateBlock(o, "project", repo));
  });

  it("includes the console code page for both targets on Windows", async () => {
    const o = observer({ codePage: 932 });

    expect(await generateBlock(o, "global", repo)).toContain("932 (Shift_JIS)");
    expect(await generateBlock(o, "project", repo)).toContain("932 (Shift_JIS)");
  });

  it("leaves out a fact that could not be observed instead of guessing", async () => {
    const o = createObserver({
      platform: "win32",
      shellPath: SHELL,
      agentDir,
      deps: {
        run: async () => ({ kind: "failed" }),
        stat: async () => ({ dev: 1n, ino: 5n }),
      },
    });

    const block = await generateBlock(o, "project", repo);

    expect(block).not.toContain("core.autocrlf");
    expect(block).not.toContain("code page");
    expect(block).toContain("OS: Windows.");
  });

  it("carries the shell line for the shell it is given", async () => {
    const block = await generateBlock(observer({}), "global", repo);

    expect(block).toContain("bash is Git Bash/MSYS");
  });
});
