import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverContextFiles } from "./context-files.ts";
import { probeLinkSupport } from "./link-fixture.ts";

let root: string;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "env-skill-context-files-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const links = probeLinkSupport();
if (!links.directories) {
  console.warn(`env-skill context-files link test: skipped (${links.reason})`);
}

describe("discoverContextFiles", () => {
  it("lists the global file first and then the ancestors of cwd from the outermost down", () => {
    const agentDir = join(root, "agent");
    const projectDir = join(root, "proj");
    const cwd = join(projectDir, "sub");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(agentDir, "AGENTS.md"), "global", "utf-8");
    writeFileSync(join(projectDir, "AGENTS.md"), "project", "utf-8");
    writeFileSync(join(cwd, "CLAUDE.md"), "sub", "utf-8");

    const files = discoverContextFiles({ agentDir, cwd, ceiling: root });

    expect(files.map((f) => [f.scope, f.content])).toEqual([
      ["global", "global"],
      ["project", "project"],
      ["project", "sub"],
    ]);
  });

  it("lists the same file once when the agent directory is an ancestor of cwd", () => {
    const cwd = join(root, "agent", "work");
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(root, "agent", "AGENTS.md"), "shared", "utf-8");

    const files = discoverContextFiles({ agentDir: join(root, "agent"), cwd, ceiling: root });

    expect(files).toHaveLength(1);
    expect(files[0]?.scope).toBe("global");
  });

  it.skipIf(process.platform !== "win32")(
    "lists the same file once when only the letter case of the agent directory differs",
    () => {
      const cwd = join(root, "proj", "sub");
      mkdirSync(cwd, { recursive: true });
      writeFileSync(join(root, "proj", "AGENTS.md"), "shared", "utf-8");

      const files = discoverContextFiles({ agentDir: join(root, "PROJ"), cwd, ceiling: root });

      expect(files).toHaveLength(1);
      expect(files[0]?.scope).toBe("global");
      expect(files[0]?.path).toBe(join(root, "PROJ", "AGENTS.md"));
    },
  );

  it.skipIf(!links.directories)(
    "lists the same file once when the agent directory is a link to an ancestor of cwd",
    () => {
      const projectDir = join(root, "proj");
      const cwd = join(projectDir, "sub");
      const linked = join(root, "agent-link");
      mkdirSync(cwd, { recursive: true });
      writeFileSync(join(projectDir, "AGENTS.md"), "shared", "utf-8");
      symlinkSync(projectDir, linked, "junction");

      const files = discoverContextFiles({ agentDir: linked, cwd, ceiling: root });

      expect(files).toHaveLength(1);
      expect(files[0]?.scope).toBe("global");
      expect(files[0]?.path).toBe(join(linked, "AGENTS.md"));
    },
  );
});
