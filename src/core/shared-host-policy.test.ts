import { CONFIG_DIR_NAME } from "@earendil-works/pi-coding-agent";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BROWSER_ACCESS_FORK_TYPE,
  browserAccessForkRecord,
  createSharedHostPolicy,
  FORK_ANCESTRY_DEPTH,
  resolveSharedWritablePaths,
  sharedAgentDirFolderProblem,
  sharedClosedDirectories,
  sharedForkParents,
  sharedScratchPath,
  sharedSessionLineage,
  sharedWriteAllowed,
  sharedWritePlaces,
  subtractClosedDirectories,
} from "./shared-host-policy.ts";
import { sharedAccessRoots } from "../extensions/access-rules-service.ts";
import {
  ACCESS_RULES_VERSION,
  compileAccessRoot,
  resolveAccess,
} from "../extensions/access-rules.ts";

let fixture: string | undefined;

function setup() {
  fixture = mkdtempSync(join(tmpdir(), "pi-shared-policy-"));
  const cwd = join(fixture, "workspace");
  const agentDir = join(fixture, "agent");
  const policy = createSharedHostPolicy(join(fixture, "shared"));
  mkdirSync(join(cwd, CONFIG_DIR_NAME), { recursive: true });
  mkdirSync(agentDir);
  return { cwd, agentDir, policy };
}

afterEach(() => {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
  fixture = undefined;
});

describe("shared web-host storage", () => {
  it("keeps model and thinking changes in memory without changing owner settings", async () => {
    const { cwd, agentDir, policy } = setup();
    const global = join(agentDir, "settings.json");
    const project = join(cwd, CONFIG_DIR_NAME, "settings.json");
    const globalBefore = '{"defaultProvider":"owner","defaultModel":"base"}';
    const projectBefore = '{"shellCommandPrefix":"true"}';
    writeFileSync(global, globalBefore);
    writeFileSync(project, projectBefore);

    const settings = policy.createSettings(cwd, agentDir, true);
    expect(settings.getDefaultModel()).toBe("base");
    expect(settings.getShellCommandPrefix()).toBe("true");
    expect(policy.createSettings(cwd, agentDir, false).getShellCommandPrefix()).toBeUndefined();
    settings.setDefaultModelAndProvider("shared", "different");
    settings.setDefaultThinkingLevel("low");
    await settings.flush();

    const reopened = policy.createSettings(cwd, agentDir, true);
    expect(reopened.getDefaultModel()).toBe("different");
    expect(reopened.getDefaultThinkingLevel()).toBe("low");
    expect(readFileSync(global, "utf8")).toBe(globalBefore);
    expect(readFileSync(project, "utf8")).toBe(projectBefore);
  });

  it("drops settings writes when asked, so no other settings of the process see them", async () => {
    const { cwd, agentDir } = setup();
    const policy = createSharedHostPolicy(join(fixture!, "discarding"), {
      workspaceFolders: [cwd],
      discardSettingsWrites: true,
    });
    const global = join(agentDir, "settings.json");
    const globalBefore = '{"defaultProvider":"owner","defaultModel":"base"}';
    writeFileSync(global, globalBefore);

    const settings = policy.createSettings(cwd, agentDir, true);
    settings.setDefaultModelAndProvider("shared", "different");
    settings.setDefaultThinkingLevel("low");
    await settings.flush();

    const other = policy.createSettings(cwd, agentDir, true);
    expect(other.getDefaultModel()).toBe("base");
    expect(other.getDefaultThinkingLevel()).not.toBe("low");
    expect(readFileSync(global, "utf8")).toBe(globalBefore);
  });

  it("protects credentials, host data and other scratch directories without changing owner rules", () => {
    const { cwd, agentDir, policy } = setup();
    const scratch = policy.scratchDir("first");
    const roots = sharedAccessRoots([], {
      agentDir,
      dataDir: policy.dataDir,
      scratchRoot: policy.scratchRoot,
      scratchDir: scratch,
    });
    for (const target of [
      join(agentDir, "auth.json"),
      join(agentDir, "mcp-auth.json"),
      join(policy.sessionsDir, "session.jsonl"),
      join(policy.taskflowStateDir, "state.json"),
      join(policy.scratchDir("second"), "note.txt"),
    ]) {
      expect(resolveAccess(target, roots).access).toBe("none");
      expect(resolveAccess(target, []).access).toBe("write");
    }
    expect(resolveAccess(join(cwd, "notes.txt"), roots).access).not.toBe("none");
    expect(resolveAccess(join(scratch, "notes.txt"), roots).access).toBe("write");
  });

  it("bounds writes by the nearest existing ancestor without opening files", () => {
    const { policy, cwd } = setup();
    const scratch = policy.scratchDir("first");
    const inside = join(scratch, "subdirectory", "note.txt");
    const outside = join(cwd, "note.txt");
    const linked = join(scratch, "linked-directory");
    symlinkSync(cwd, linked, process.platform === "win32" ? "junction" : "dir");
    try {
      expect(sharedWriteAllowed([scratch], inside)).toBe(true);
      expect(sharedWriteAllowed([scratch], outside)).toBe(false);
      expect(sharedWriteAllowed([scratch], join(linked, "note.txt"))).toBe(false);
    } finally {
      rmSync(linked);
    }
  });

  it("refuses a write to a scratch file that has another hard link", () => {
    const { policy, cwd } = setup();
    const scratch = policy.scratchDir("first");
    const outside = join(cwd, "README.md");
    const own = join(scratch, "own.md");
    const hard = join(scratch, "readme-hard.md");
    writeFileSync(outside, "owner\n");
    writeFileSync(own, "mine\n");
    linkSync(outside, hard);

    expect(sharedWriteAllowed([scratch], own)).toBe(true);
    expect(sharedWriteAllowed([scratch], hard)).toBe(false);
    rmSync(outside);
    expect(sharedWriteAllowed([scratch], hard)).toBe(true);
  });

  it("accepts only shared session files and derives separate scratch directories", () => {
    const { agentDir, policy } = setup();
    const owner = join(agentDir, "older.jsonl");
    const shared = join(policy.sessionsDir, "current.jsonl");
    writeFileSync(owner, "{}\n");
    writeFileSync(shared, "{}\n");

    expect(policy.ownsSessionPath(shared)).toBe(true);
    expect(policy.ownsSessionPath(owner)).toBe(false);
    expect(policy.ownsSessionPath(join(policy.sessionsDir, "missing.jsonl"))).toBe(false);
    const first = policy.scratchDir("first");
    expect(dirname(first)).toBe(join(policy.dataDir, "scratch"));
    expect(first).not.toBe(policy.scratchDir("second"));
  });
});

function layout() {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), "pi-shared-layout-")));
  const ws = join(fixture, "workspace");
  const agentDir = join(fixture, "agent");
  const shared = join(agentDir, "pi-studio-web", "shared");
  for (const dir of [".git", CONFIG_DIR_NAME, ".vscode", "out"]) {
    mkdirSync(join(ws, dir), { recursive: true });
  }
  mkdirSync(join(agentDir, "sessions"), { recursive: true });
  const caddyDir = join(fixture, "caddy");
  const closed = sharedClosedDirectories({
    agentDir,
    caddyDir,
    sharedDataDir: shared,
    sessionDirs: [join(agentDir, "sessions")],
  });
  return { ws, agentDir, shared, caddyDir, closed };
}

describe("shared host write places", () => {
  it("lists the closed directories with the extra ones", () => {
    const extra = join(tmpdir(), "audit");
    expect(
      sharedClosedDirectories({
        agentDir: join(tmpdir(), "agent"),
        caddyDir: join(tmpdir(), "caddy"),
        sharedDataDir: join(tmpdir(), "agent", "shared"),
        sessionDirs: [join(tmpdir(), "history")],
        extra: [extra],
      }),
    ).toEqual([
      join(tmpdir(), "agent", "open-in-browser"),
      join(tmpdir(), "agent", "web-host"),
      join(tmpdir(), "caddy"),
      join(tmpdir(), "agent", "shared", "sessions"),
      join(tmpdir(), "agent", "shared", "taskflow-state"),
      join(tmpdir(), "history"),
      extra,
    ]);
  });

  it("resolves relative writable paths from each workspace folder and keeps absolute ones", () => {
    const a = join(tmpdir(), "a");
    const b = join(tmpdir(), "b");
    const absolute = join(tmpdir(), "abs");
    expect(resolveSharedWritablePaths(["tmp/runs", absolute, " "], [a, b])).toEqual([
      join(a, "tmp", "runs"),
      join(b, "tmp", "runs"),
      absolute,
    ]);
  });

  it("puts the scratch root where it is configured and writes there and in the writable places", () => {
    const { ws, shared, closed } = layout();
    const scratchRoot = join(fixture!, "scratch-root");
    const policy = createSharedHostPolicy(shared, {
      workspaceFolders: [ws],
      scratchRoot,
      writablePaths: ["out"],
      closedDirectories: closed,
    });
    expect(policy.scratchRoot).toBe(scratchRoot);
    expect(dirname(policy.scratchDir("first"))).toBe(scratchRoot);
    expect(policy.writablePlaces).toEqual([join(ws, "out")]);
    const places = sharedWritePlaces(policy, "first");
    expect(places).toEqual([join(scratchRoot, "first"), join(ws, "out")]);
    expect(sharedWriteAllowed(places, join(scratchRoot, "first", "a.txt"))).toBe(true);
    expect(sharedWriteAllowed(places, join(ws, "out", "a.txt"))).toBe(true);
    expect(sharedWriteAllowed(places, join(ws, "a.txt"))).toBe(false);
    expect(sharedWriteAllowed(places, join(scratchRoot, "second", "a.txt"))).toBe(false);
  });

  it("applies the real-path and hard-link checks to a writable place too", () => {
    const { ws, shared } = layout();
    const policy = createSharedHostPolicy(shared, {
      workspaceFolders: [ws],
      writablePaths: ["out"],
    });
    const places = sharedWritePlaces(policy, "first");
    const outside = join(ws, "README.md");
    writeFileSync(outside, "owner\n");
    linkSync(outside, join(ws, "out", "hard.md"));
    const linked = join(ws, "out", "linked");
    symlinkSync(
      join(ws, CONFIG_DIR_NAME),
      linked,
      process.platform === "win32" ? "junction" : "dir",
    );
    try {
      expect(sharedWriteAllowed(places, join(ws, "out", "hard.md"))).toBe(false);
      expect(sharedWriteAllowed(places, join(linked, "settings.json"))).toBe(false);
    } finally {
      rmSync(linked);
    }
  });

  it.each([
    ["a closed directory", (d: ReturnType<typeof layout>) => join(d.agentDir, "open-in-browser")],
    ["a parent of a closed directory", (d: ReturnType<typeof layout>) => d.shared],
    ["the workspace .git", (d: ReturnType<typeof layout>) => join(d.ws, ".git", "hooks")],
    ["the workspace .pi", (d: ReturnType<typeof layout>) => join(d.ws, CONFIG_DIR_NAME)],
    ["the workspace .vscode", (d: ReturnType<typeof layout>) => join(d.ws, ".vscode")],
    ["the whole workspace", (d: ReturnType<typeof layout>) => d.ws],
    ["the scratch root", (d: ReturnType<typeof layout>) => join(d.shared, "scratch", "x")],
    ["the caddy directory", (d: ReturnType<typeof layout>) => d.caddyDir],
  ])("refuses to start when a writable path overlaps %s", (_name, target) => {
    const d = layout();
    expect(() =>
      createSharedHostPolicy(d.shared, {
        workspaceFolders: [d.ws],
        writablePaths: [target(d)],
        closedDirectories: d.closed,
      }),
    ).toThrow(/overlaps/);
  });

  it("refuses to start when the scratch root lies in a closed directory", () => {
    const d = layout();
    expect(() =>
      createSharedHostPolicy(d.shared, {
        workspaceFolders: [d.ws],
        scratchRoot: join(d.shared, "sessions", "scratch"),
        closedDirectories: d.closed,
      }),
    ).toThrow(/overlaps/);
  });

  it("refuses a relative scratch root", () => {
    const d = layout();
    expect(() =>
      createSharedHostPolicy(d.shared, { workspaceFolders: [d.ws], scratchRoot: "scratch" }),
    ).toThrow(/absolute/);
  });

  it("starts with writable paths that overlap nothing the host reads as policy", () => {
    const d = layout();
    expect(() =>
      createSharedHostPolicy(d.shared, {
        workspaceFolders: [d.ws],
        writablePaths: ["out", join(fixture!, "elsewhere")],
        closedDirectories: d.closed,
      }),
    ).not.toThrow();
  });
});

describe("shared host read limits", () => {
  it("subtracts the closed directories from the owner's allowed paths and lists what it withheld", () => {
    const d = layout();
    const extra = join(fixture!, "extra");
    const { kept, withheld } = subtractClosedDirectories(
      [extra, d.agentDir, join(d.agentDir, "open-in-browser", "keys")],
      [...d.closed, join(extra, "caddy")],
    );
    expect(kept).toEqual([extra, d.agentDir]);
    expect(withheld).toContainEqual({ allowedPath: extra, closedDirectory: join(extra, "caddy") });
    expect(withheld).toContainEqual({
      allowedPath: d.agentDir,
      closedDirectory: join(d.agentDir, "open-in-browser"),
    });
    expect(withheld).toContainEqual({
      allowedPath: join(d.agentDir, "open-in-browser", "keys"),
      closedDirectory: join(d.agentDir, "open-in-browser"),
    });
  });

  it("follows the lineage up to the ancestors and down to children and grandchildren", () => {
    const d = layout();
    const policy = createSharedHostPolicy(d.shared, { workspaceFolders: [d.ws] });
    const subagents = join(policy.sessionsDir, "subagents");
    mkdirSync(subagents);
    const grandparent = join(policy.sessionsDir, "grandparent.jsonl");
    const parent = join(subagents, "parent.jsonl");
    const child = join(subagents, "child.jsonl");
    const grandchild = join(subagents, "grandchild.jsonl");
    const lineage = (id: string, path: string) =>
      JSON.stringify({
        type: "custom",
        customType: "session-lineage",
        data: { parentSessionId: id, parentSessionPath: path },
      });
    const result = (id: string, path: string) =>
      JSON.stringify({
        type: "message",
        message: { details: { lineage: { childSessionId: id, childSessionPath: path } } },
      });
    writeFileSync(grandparent, "{}\n");
    writeFileSync(parent, `${lineage("gp", grandparent)}\n`);
    writeFileSync(child, `${result("gc", grandchild)}\n`);
    writeFileSync(grandchild, "{}\n");
    const entries = [
      JSON.parse(lineage("p", parent)),
      JSON.parse(result("c", child)),
      JSON.parse(result("x", join(d.agentDir, "sessions", "owner.jsonl"))),
    ];

    const found = sharedSessionLineage(policy, entries, ["fork-source"]);
    expect(found.ancestors).toEqual(["fork-source", "p", "gp"]);
    expect(found.descendants).toEqual(["c", "gc"]);
    expect(found.childSessionFiles).toEqual([child, grandchild]);
    expect(sharedScratchPath(policy, "p")).toBe(join(policy.scratchRoot!, "p"));
    expect(sharedScratchPath(policy, "../p")).toBeUndefined();
  });

  it("closes other scratch, the closed directories and .pi/mcp.json while ancestors stay readable", () => {
    const d = layout();
    const policy = createSharedHostPolicy(d.shared, {
      workspaceFolders: [d.ws],
      closedDirectories: d.closed,
    });
    const own = policy.scratchDir("own");
    const childFile = join(policy.sessionsDir, "subagents", "child.jsonl");
    const roots = sharedAccessRoots([], {
      agentDir: d.agentDir,
      dataDir: policy.dataDir,
      scratchRoot: policy.scratchRoot,
      scratchDir: own,
      readableScratch: [join(policy.scratchRoot!, "parent")],
      closedDirectories: policy.closedDirectories,
      workspaceFolders: [d.ws],
      readableFiles: [childFile],
    });
    const table: [string, "none" | "read" | "write"][] = [
      [join(own, "a.txt"), "write"],
      [join(policy.scratchRoot!, "parent", "a.txt"), "read"],
      [join(policy.scratchRoot!, "other", "a.txt"), "none"],
      [join(policy.sessionsDir, "other.jsonl"), "none"],
      [join(policy.sessionsDir, "subagents", "other.jsonl"), "none"],
      [childFile, "read"],
      [join(policy.taskflowStateDir, "state.json"), "none"],
      [join(d.agentDir, "open-in-browser", "keys.json"), "none"],
      [join(d.caddyDir, "Caddyfile"), "none"],
      [join(d.agentDir, "sessions", "owner.jsonl"), "none"],
      [join(d.agentDir, "auth.json"), "none"],
      [join(d.ws, CONFIG_DIR_NAME, "mcp.json"), "none"],
      [join(d.ws, CONFIG_DIR_NAME, "settings.json"), "write"],
      [join(d.ws, "notes.txt"), "write"],
    ];
    for (const [target, access] of table) {
      expect(resolveAccess(target, roots).access, target).toBe(access);
      expect(resolveAccess(target, []).access, target).toBe("write");
    }
  });
});

const forkEntry = (sourceSessionId: string, sourceKind: "shared" | "vscode" = "shared") => ({
  type: "custom",
  customType: BROWSER_ACCESS_FORK_TYPE,
  data: { sourceSessionId, sourceEntryId: "e1", sourceKind },
});

function writeShared(
  policy: ReturnType<typeof createSharedHostPolicy>,
  id: string,
  entries: unknown[],
): void {
  const lines = [{ type: "session", id, cwd: "/w" }, ...entries].map((e) => JSON.stringify(e));
  writeFileSync(
    join(policy.sessionsDir, `2026-01-01T00-00-00-000Z_${id}.jsonl`),
    `${lines.join("\n")}\n`,
  );
}

describe("fork ancestry of Restricted access", () => {
  it("reads a session's own fork record as the last one of its entries", () => {
    expect(
      browserAccessForkRecord([forkEntry("older"), { type: "message" }, forkEntry("own")]),
    ).toEqual({
      sourceSessionId: "own",
      sourceEntryId: "e1",
      sourceKind: "shared",
    });
    expect(browserAccessForkRecord([{ type: "message" }])).toBeUndefined();
    expect(
      browserAccessForkRecord([
        { type: "custom", customType: BROWSER_ACCESS_FORK_TYPE, data: { sourceKind: "shared" } },
      ]),
    ).toBeUndefined();
  });

  it("follows the fork records through the shared history, nearest first", () => {
    const d = layout();
    const policy = createSharedHostPolicy(d.shared, { workspaceFolders: [d.ws] });
    writeShared(policy, "grand", []);
    writeShared(policy, "parent", [forkEntry("grand")]);
    expect(sharedForkParents(policy, [forkEntry("parent")])).toEqual(["parent", "grand"]);
    expect(sharedForkParents(policy, [])).toEqual([]);
  });

  it("ends the chain at a fork of the VS Code history, a loop, and a source with no file", () => {
    const d = layout();
    const policy = createSharedHostPolicy(d.shared, { workspaceFolders: [d.ws] });
    writeShared(policy, "from-vscode", [forkEntry("vscode-id", "vscode")]);
    writeShared(policy, "a", [forkEntry("b")]);
    writeShared(policy, "b", [forkEntry("a")]);
    expect(sharedForkParents(policy, [forkEntry("vscode-id", "vscode")])).toEqual([]);
    expect(sharedForkParents(policy, [forkEntry("from-vscode")])).toEqual(["from-vscode"]);
    expect(sharedForkParents(policy, [forkEntry("a")])).toEqual(["a", "b"]);
    expect(sharedForkParents(policy, [forkEntry("gone")])).toEqual(["gone"]);
    expect(sharedForkParents(policy, [forkEntry("../escape")])).toEqual([]);
  });

  it("follows at most the depth limit", () => {
    const d = layout();
    const policy = createSharedHostPolicy(d.shared, { workspaceFolders: [d.ws] });
    for (let i = 0; i < FORK_ANCESTRY_DEPTH + 4; i++) {
      writeShared(policy, `s${i}`, [forkEntry(`s${i + 1}`)]);
    }
    const parents = sharedForkParents(policy, [forkEntry("s0")]);
    expect(parents).toHaveLength(FORK_ANCESTRY_DEPTH);
    expect(parents[FORK_ANCESTRY_DEPTH - 1]).toBe(`s${FORK_ANCESTRY_DEPTH - 1}`);
  });

  it("gives the lineage the fork ancestors, so their scratch is readable and only the own one writable", () => {
    const d = layout();
    const policy = createSharedHostPolicy(d.shared, {
      workspaceFolders: [d.ws],
      closedDirectories: d.closed,
    });
    writeShared(policy, "source", []);
    const entries = [forkEntry("source")];
    const lineage = sharedSessionLineage(policy, entries, sharedForkParents(policy, entries));
    expect(lineage.ancestors).toEqual(["source"]);
    const own = policy.scratchDir("forked");
    const roots = sharedAccessRoots([], {
      agentDir: d.agentDir,
      dataDir: policy.dataDir,
      scratchRoot: policy.scratchRoot,
      scratchDir: own,
      readableScratch: lineage.ancestors.map((id) => sharedScratchPath(policy, id)!),
      closedDirectories: policy.closedDirectories,
      workspaceFolders: [d.ws],
    });
    expect(resolveAccess(join(own, "a.txt"), roots).access).toBe("write");
    expect(resolveAccess(join(policy.scratchRoot!, "source", "a.txt"), roots).access).toBe("read");
    expect(resolveAccess(join(policy.scratchRoot!, "other", "a.txt"), roots).access).toBe("none");
    expect(
      sharedWriteAllowed(
        sharedWritePlaces(policy, "forked"),
        join(policy.scratchRoot!, "source", "a.txt"),
      ),
    ).toBe(false);
  });
});

describe("the order of the path rules of Restricted access", () => {
  it("lets the host's closed places beat the owner's rules, and the owner's rules beat the writable places", () => {
    const d = layout();
    const policy = createSharedHostPolicy(d.shared, {
      workspaceFolders: [d.ws],
      writablePaths: ["out"],
      closedDirectories: d.closed,
    });
    const own = policy.scratchDir("own");
    const compile = (
      root: string,
      rules: { path: string; access: "none" | "read" | "write" }[],
    ) => {
      const compiled = compileAccessRoot(root, { version: ACCESS_RULES_VERSION, rules });
      if (!compiled.ok) throw new Error(compiled.reason);
      return compiled.root;
    };
    const owner = [
      compile(d.agentDir, [{ path: ".", access: "write" }]),
      compile(policy.scratchRoot!, [
        { path: ".", access: "write" },
        { path: "own/kept", access: "read" },
      ]),
      compile(d.ws, [{ path: "out/secret", access: "none" }]),
    ];
    const roots = sharedAccessRoots(owner, {
      agentDir: d.agentDir,
      dataDir: policy.dataDir,
      scratchRoot: policy.scratchRoot,
      scratchDir: own,
      readableScratch: [join(policy.scratchRoot!, "ancestor")],
      closedDirectories: policy.closedDirectories,
      workspaceFolders: [d.ws],
    });
    const table: [string, "none" | "read" | "write"][] = [
      [join(d.agentDir, "open-in-browser", "keys.json"), "none"],
      [join(policy.scratchRoot!, "other", "a.txt"), "none"],
      [join(policy.scratchRoot!, "ancestor", "a.txt"), "read"],
      [join(own, "kept", "a.txt"), "read"],
      [join(d.ws, "out", "secret", "a.txt"), "none"],
      [join(own, "a.txt"), "write"],
      [join(d.ws, "out", "a.txt"), "write"],
    ];
    for (const [target, access] of table) {
      expect(resolveAccess(target, roots).access, target).toBe(access);
    }
    const places = sharedWritePlaces(policy, "own");
    expect(sharedWriteAllowed(places, join(own, "a.txt"))).toBe(true);
    expect(sharedWriteAllowed(places, join(d.ws, "out", "a.txt"))).toBe(true);
    expect(sharedWriteAllowed(places, join(d.ws, "notes.txt"))).toBe(false);
  });
});

describe("a workspace folder in the agent directory", () => {
  it("is refused when it is the agent directory or lies inside it, and not when it holds it or lies beside it", () => {
    const { agentDir, cwd } = setup();
    const inside = join(agentDir, "skills", "x");
    mkdirSync(inside, { recursive: true });
    const beside = `${agentDir}-other`;
    mkdirSync(beside);
    expect(sharedAgentDirFolderProblem(agentDir, agentDir)).toMatch(
      /is the agent directory .* or lies inside it, where members can read nothing.*open a folder outside the agent directory\.$/,
    );
    expect(sharedAgentDirFolderProblem(inside, agentDir)).toMatch(/or lies inside it/);
    expect(sharedAgentDirFolderProblem(join(agentDir, "not-there"), agentDir)).toMatch(
      /or lies inside it/,
    );
    expect(sharedAgentDirFolderProblem(dirname(agentDir), agentDir)).toBeUndefined();
    expect(sharedAgentDirFolderProblem(cwd, agentDir)).toBeUndefined();
    expect(sharedAgentDirFolderProblem(beside, agentDir)).toBeUndefined();
  });

  it("compares by real path: a link into the agent directory is refused, a link out of it is not", () => {
    const { agentDir, cwd } = setup();
    const inside = join(agentDir, "skills", "x");
    mkdirSync(inside, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    const kind = process.platform === "win32" ? "junction" : "dir";
    const into = join(fixture!, "link-into-agent");
    const outOf = join(agentDir, "link-out");
    const agentLink = join(fixture!, "agent-link");
    symlinkSync(inside, into, kind);
    symlinkSync(cwd, outOf, kind);
    symlinkSync(agentDir, agentLink, kind);
    try {
      expect(sharedAgentDirFolderProblem(into, agentDir)).toMatch(/or lies inside it/);
      expect(sharedAgentDirFolderProblem(outOf, agentDir)).toBeUndefined();
      expect(sharedAgentDirFolderProblem(inside, agentLink)).toMatch(/or lies inside it/);
    } finally {
      rmSync(into);
      rmSync(outOf);
      rmSync(agentLink);
    }
  });

  it.runIf(process.platform === "win32")("compares case-blind on win32", () => {
    const { agentDir } = setup();
    const inside = join(agentDir, "skills", "x");
    mkdirSync(inside, { recursive: true });
    expect(sharedAgentDirFolderProblem(inside.toUpperCase(), agentDir.toLowerCase())).toMatch(
      /or lies inside it/,
    );
    expect(sharedAgentDirFolderProblem(agentDir.toUpperCase(), agentDir)).toMatch(
      /or lies inside it/,
    );
  });
});
