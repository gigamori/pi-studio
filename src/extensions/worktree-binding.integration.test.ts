import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerPlatform, type Platform } from "../core/platform.ts";
import { defaultWorktreeFsIo, type WorktreeFsIo } from "./worktree-binding-core.ts";
import { createWorktreeBindingExtension } from "./worktree-binding.ts";
import {
  git,
  makeFixture,
  recorder,
  removeTree,
  startRig,
  writeText,
  type Fixture,
  type Rig,
} from "./worktree-binding-test-support.ts";

const WIN32 = process.platform === "win32";

let fx: Fixture;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
const rigs: Rig[] = [];
let seen: { toolName: string; input: Record<string, unknown> }[] = [];

beforeAll(() => {
  fx = makeFixture();
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = fx.agentDir;
  process.env.PI_OFFLINE = "1";
}, 60_000);

afterAll(async () => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
  await removeTree(fx.root);
});

beforeEach(() => {
  seen = [];
});

afterEach(() => {
  for (const rig of rigs.splice(0)) rig.dispose();
});

async function bound(io?: WorktreeFsIo): Promise<Rig> {
  const rig = await startRig({
    cwd: fx.root,
    agentDir: fx.agentDir,
    factories: [
      createWorktreeBindingExtension({ context: "main", ...(io ? { io } : {}) }),
      recorder(seen),
    ],
    binding: { root: fx.b, commonDir: fx.commonDir },
  });
  rigs.push(rig);
  return rig;
}

function slashForm(path: string): string {
  return path.replace(/\\/g, "/");
}

function msysForm(path: string, prefix = "/"): string {
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(path)!;
  return `${prefix}${match[1]!.toLowerCase()}/${match[2]!.replace(/\\/g, "/")}`;
}

describe("file tools of a session bound to a linked worktree", () => {
  it("puts a relative write in the bound worktree and leaves the session's own directory alone", async () => {
    const rig = await bound();
    const outcome = await rig.call("write", { path: "rel-out.txt", content: "x\n" });
    expect(outcome.isError).toBe(false);
    expect(readFileSync(join(fx.b, "rel-out.txt"), "utf8")).toBe("x\n");
    expect(existsSync(join(fx.root, "rel-out.txt"))).toBe(false);
    expect(outcome.text).not.toContain("[worktree]");
    expect(seen.at(-1)!.input.path).toBe(join(fx.b, "rel-out.txt"));
  });

  it("redirects an absolute write into the main checkout to the same place in the bound worktree and says so", async () => {
    const rig = await bound();
    const outcome = await rig.call("write", {
      path: join(fx.main, "new-main.txt"),
      content: "y\n",
    });
    expect(outcome.isError).toBe(false);
    expect(readFileSync(join(fx.b, "new-main.txt"), "utf8")).toBe("y\n");
    expect(existsSync(join(fx.main, "new-main.txt"))).toBe(false);
    expect(outcome.text).toContain(
      `[worktree] Ran in the bound worktree: ${join(fx.main, "new-main.txt")} → ${join(fx.b, "new-main.txt")}`,
    );
    expect(seen.at(-1)!.input.path).toBe(join(fx.b, "new-main.txt"));
    expect(rig.errors).toEqual([]);
  });

  it("edits the bound worktree's copy when the call names the main checkout's file", async () => {
    const rig = await bound();
    const outcome = await rig.call("edit", {
      path: join(fx.main, "a.txt"),
      edits: [{ oldText: "one", newText: "ONE" }],
    });
    expect(outcome.isError).toBe(false);
    expect(readFileSync(join(fx.b, "a.txt"), "utf8")).toBe("ONE\n");
    expect(readFileSync(join(fx.main, "a.txt"), "utf8")).toBe("one\n");
  });

  it("reads the bound worktree's copy when the call names the main checkout's file", async () => {
    writeText(join(fx.b, "differs.txt"), "bound-copy\n");
    writeText(join(fx.main, "differs.txt"), "main-copy\n");
    const rig = await bound();
    const outcome = await rig.call("read", { path: join(fx.main, "differs.txt") });
    expect(outcome.text).toContain("bound-copy");
    expect(outcome.text).not.toContain("main-copy");
  });

  it("sends a path into another linked worktree to the same place in the bound one", async () => {
    const rig = await bound();
    await rig.call("write", { path: join(fx.t2, "from-t2.txt"), content: "z\n" });
    expect(readFileSync(join(fx.b, "from-t2.txt"), "utf8")).toBe("z\n");
    expect(existsSync(join(fx.t2, "from-t2.txt"))).toBe(false);
  });

  it("leaves a path in a plain directory and a path in a different repository as written", async () => {
    const rig = await bound();
    await rig.call("write", { path: join(fx.projects, "kept.txt"), content: "p\n" });
    await rig.call("write", { path: join(fx.other, "kept.txt"), content: "o\n" });
    expect(readFileSync(join(fx.projects, "kept.txt"), "utf8")).toBe("p\n");
    expect(readFileSync(join(fx.other, "kept.txt"), "utf8")).toBe("o\n");
    expect(existsSync(join(fx.b, "kept.txt"))).toBe(false);
  });

  it("gives grep, find and ls the bound worktree when they name no path", async () => {
    const rig = await bound();
    await rig.calls([
      { name: "ls", args: {} },
      { name: "find", args: { pattern: "*.txt" } },
      { name: "grep", args: { pattern: "one" } },
    ]);
    const paths = seen.filter((entry) => ["ls", "find", "grep"].includes(entry.toolName));
    expect(paths.map((entry) => entry.input.path)).toEqual([fx.b, fx.b, fx.b]);
  });

  it("moves grep, find and ls paths into the bound worktree like read and write", async () => {
    const rig = await bound();
    await rig.calls([
      { name: "ls", args: { path: join(fx.main, "src") } },
      { name: "find", args: { pattern: "*.ts", path: join(fx.t2, "src") } },
      { name: "grep", args: { pattern: "a", path: join(fx.main, "src") } },
    ]);
    const paths = seen.filter((entry) => ["ls", "find", "grep"].includes(entry.toolName));
    expect(paths.map((entry) => entry.input.path)).toEqual([
      join(fx.b, "src"),
      join(fx.b, "src"),
      join(fx.b, "src"),
    ]);
  });

  it("writes a path whose directories do not exist yet in the same place of the bound worktree", async () => {
    const rig = await bound();
    await rig.call("write", { path: join(fx.main, "new-dir", "deep", "x.txt"), content: "n\n" });
    expect(readFileSync(join(fx.b, "new-dir", "deep", "x.txt"), "utf8")).toBe("n\n");
    expect(existsSync(join(fx.main, "new-dir"))).toBe(false);
  });

  it.runIf(WIN32)(
    "reads the drive-letter spellings and a changed letter case as the main checkout",
    async () => {
      const rig = await bound();
      const spellings = [
        slashForm(join(fx.main, "f-slash.txt")),
        msysForm(join(fx.main, "f-msys.txt")),
        join(fx.main, "f-lower.txt").toLowerCase(),
        join(fx.main, "f-upper.txt").toUpperCase(),
        msysForm(join(fx.main, "f-mnt.txt"), "/mnt/"),
        msysForm(join(fx.main, "f-cyg.txt"), "/cygdrive/"),
        `file:///${slashForm(join(fx.main, "f-url.txt"))}`,
      ];
      for (const spelling of spellings) {
        const outcome = await rig.call("write", { path: spelling, content: "s\n" });
        expect(outcome.isError, spelling).toBe(false);
      }
      const names = ["f-slash", "f-msys", "f-lower", "f-upper", "f-mnt", "f-cyg", "f-url"];
      for (const name of names) {
        const bFile = readdirNamed(fx.b, name);
        expect(bFile, name).toBeDefined();
        expect(readdirNamed(fx.main, name), name).toBeUndefined();
      }
    },
  );

  it("creates a relative name that starts with @ as written under the bound worktree", async () => {
    const rig = await bound();
    const outcome = await rig.call("write", { path: "@f-at.txt", content: "s\n" });
    expect(outcome.isError).toBe(false);
    expect(readFileSync(join(fx.b, "@f-at.txt"), "utf8")).toBe("s\n");
    expect(existsSync(join(fx.main, "@f-at.txt"))).toBe(false);
    expect(existsSync(join(fx.b, "f-at.txt"))).toBe(false);
  });

  it("does not move a path into a repository created inside the main checkout after an earlier check", async () => {
    mkdirSync(join(fx.main, "sub", "dir"), { recursive: true });
    const rig = await bound();
    await rig.call("write", { path: join(fx.main, "sub", "dir", "first.txt"), content: "1\n" });
    expect(readFileSync(join(fx.b, "sub", "dir", "first.txt"), "utf8")).toBe("1\n");
    git(join(fx.main, "sub", "dir"), "init", "-q");
    await rig.call("write", { path: join(fx.main, "sub", "dir", "second.txt"), content: "2\n" });
    expect(readFileSync(join(fx.main, "sub", "dir", "second.txt"), "utf8")).toBe("2\n");
    expect(existsSync(join(fx.b, "sub", "dir", "second.txt"))).toBe(false);
  });

  it("reads and edits a file under the main checkout's git directory where it is", async () => {
    const exclude = join(fx.main, ".git", "info", "exclude");
    appendFileSync(exclude, "marker-line\n");
    const rig = await bound();
    const read = await rig.call("read", { path: exclude });
    expect(read.text).toContain("marker-line");
    const edit = await rig.call("edit", {
      path: exclude,
      edits: [{ oldText: "marker-line", newText: "edited-line" }],
    });
    expect(edit.isError).toBe(false);
    expect(readFileSync(exclude, "utf8")).toContain("edited-line");
    expect(edit.text).not.toContain("[worktree]");
  });
});

function readdirNamed(dir: string, stem: string): string | undefined {
  const entries = readdirSync(dir);
  return entries.find((name) => name.toLowerCase().startsWith(stem));
}

describe("file tools when realpath fails on a parent directory", () => {
  const failing = (): WorktreeFsIo => ({
    ...defaultWorktreeFsIo,
    realpath: (path) => {
      if (/(^|[\\/])locked([\\/]|$)/.test(path)) {
        throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
      }
      return defaultWorktreeFsIo.realpath(path);
    },
  });

  it("still sends a write under the main checkout to the bound worktree and passes a path under no worktree", async () => {
    const rig = await bound(failing());
    await rig.call("write", { path: join(fx.main, "locked", "x.txt"), content: "l\n" });
    expect(readFileSync(join(fx.b, "locked", "x.txt"), "utf8")).toBe("l\n");
    expect(existsSync(join(fx.main, "locked"))).toBe(false);
    await rig.call("write", { path: join(fx.projects, "locked", "y.txt"), content: "k\n" });
    expect(readFileSync(join(fx.projects, "locked", "y.txt"), "utf8")).toBe("k\n");
    expect(existsSync(join(fx.b, "locked", "y.txt"))).toBe(false);
  });
});

describe("a session whose binding has stopped", () => {
  let local: Fixture;
  let notices: string[];

  beforeEach(() => {
    local = makeFixture("worktree-binding-stopped-");
    notices = [];
    registerPlatform({
      ui: {
        notify: (_level: string, message: string) => {
          notices.push(message);
        },
      },
    } as unknown as Platform);
  });

  afterEach(async () => {
    await removeTree(local.root);
  });

  async function stoppedRig(): Promise<Rig> {
    const rig = await startRig({
      cwd: local.root,
      agentDir: local.agentDir,
      factories: [createWorktreeBindingExtension({ context: "main" }), recorder(seen)],
      binding: { root: local.b, commonDir: local.commonDir },
    });
    rigs.push(rig);
    return rig;
  }

  it("blocks shell calls and file calls into the repository with the way to fix or drop the binding, and passes other paths", async () => {
    const rig = await stoppedRig();
    git(local.main, "worktree", "remove", "--force", local.b);
    const shell = await rig.call("bash", { command: "echo hi" });
    expect(shell.isError).toBe(true);
    expect(shell.text).toContain("/worktree <path>");
    expect(shell.text).toContain("bind_worktree");
    expect(shell.text).toContain(local.b);
    const file = await rig.call("write", { path: join(local.main, "blocked.txt"), content: "b\n" });
    expect(file.isError).toBe(true);
    expect(file.text).toContain("/worktree none");
    expect(file.text).toContain('`bind_worktree` with path `"none"`');
    expect(existsSync(join(local.main, "blocked.txt"))).toBe(false);
    const free = await rig.call("write", {
      path: join(local.projects, "free.txt"),
      content: "f\n",
    });
    expect(free.isError).toBe(false);
    expect(readFileSync(join(local.projects, "free.txt"), "utf8")).toBe("f\n");
    expect(existsSync(join(local.root, "free.txt"))).toBe(false);
  });

  it("tells the user once per session however many calls it stops", async () => {
    const rig = await stoppedRig();
    rmSync(local.b, { recursive: true, force: true });
    await rig.call("bash", { command: "echo 1" });
    await rig.call("bash", { command: "echo 2" });
    await rig.call("write", { path: join(local.main, "z.txt"), content: "z\n" });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("/worktree");
  });

  it("also stops when the directory was recreated as a different repository", async () => {
    const rig = await stoppedRig();
    git(local.main, "worktree", "remove", "--force", local.b);
    mkdirSync(local.b, { recursive: true });
    git(local.b, "init", "-q");
    const shell = await rig.call("bash", { command: "echo hi" });
    expect(shell.isError).toBe(true);
    const file = await rig.call("write", {
      path: join(local.main, "blocked2.txt"),
      content: "b\n",
    });
    expect(file.isError).toBe(true);
  });

  it("keeps working when the same repository's worktree is recreated at the same path", async () => {
    const rig = await stoppedRig();
    git(local.main, "worktree", "remove", "--force", local.b);
    git(local.main, "worktree", "add", "-q", "-b", "b-again", local.b);
    const outcome = await rig.call("write", { path: "again.txt", content: "a\n" });
    expect(outcome.isError).toBe(false);
    expect(readFileSync(join(local.b, "again.txt"), "utf8")).toBe("a\n");
    expect(notices).toEqual([]);
  });
});

describe("a session with no binding", () => {
  it("leaves every path and command as the model wrote them", async () => {
    const rig = await startRig({
      cwd: fx.root,
      agentDir: fx.agentDir,
      factories: [createWorktreeBindingExtension({ context: "main" }), recorder(seen)],
    });
    rigs.push(rig);
    const outcome = await rig.call("write", { path: join(fx.main, "unbound.txt"), content: "u\n" });
    expect(outcome.isError).toBe(false);
    expect(readFileSync(join(fx.main, "unbound.txt"), "utf8")).toBe("u\n");
    expect(seen.at(-1)!.input.path).toBe(join(fx.main, "unbound.txt"));
    expect(outcome.text).not.toContain("[worktree]");
  });
});
