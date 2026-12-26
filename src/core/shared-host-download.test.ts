import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";

const holder = vi.hoisted(() => ({
  agentDir: "",
  folders: [] as { name: string; uri: { fsPath: string } }[],
  config: {} as Record<string, unknown>,
}));

vi.mock("vscode", () => ({
  workspace: {
    get workspaceFolders() {
      return holder.folders;
    },
    getConfiguration: () => ({
      get: (k: string, d?: unknown) => (k in holder.config ? holder.config[k] : d),
    }),
  },
  extensions: { getExtension: () => undefined },
}));

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@earendil-works/pi-coding-agent")>()),
  getAgentDir: () => holder.agentDir,
}));

const { createWorkspaceSandboxExtension, sharedSessionReadPolicy } =
  await import("../extensions/workspace-sandbox.ts");
const { createSharedHostPolicy, sharedClosedDirectories } = await import("./shared-host-policy.ts");
const { sharedDownloadDecision, sharedDownloadTarget } = await import("./shared-host-download.ts");
const { ACCESS_RULES_VERSION, compileAccessRoot } = await import("../extensions/access-rules.ts");

let fixture: string;
let ws: string;
let agentDir: string;
let extra: string;

beforeEach(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), "pi-shared-download-")));
  ws = join(fixture, "workspace");
  agentDir = join(fixture, "agent");
  extra = join(fixture, "extra");
  for (const dir of [
    join(ws, ".git"),
    join(ws, ".pi"),
    join(ws, "out"),
    join(ws, "secret"),
    join(ws, "subdir"),
    join(agentDir, "sessions"),
    join(agentDir, "open-in-browser"),
    join(extra, "caddy"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(ws, "notes.txt"), "notes");
  writeFileSync(join(ws, "both.txt"), "workspace");
  writeFileSync(join(ws, ".pi", "mcp.json"), "{}");
  writeFileSync(join(ws, "out", "a.txt"), "out");
  writeFileSync(join(ws, "secret", "s.txt"), "secret");
  writeFileSync(join(agentDir, "open-in-browser", "keys.json"), "{}");
  writeFileSync(join(extra, "notes.txt"), "extra");
  writeFileSync(join(extra, "caddy", "Caddyfile"), "caddy");
  holder.agentDir = agentDir;
  holder.folders = [{ name: "workspace", uri: { fsPath: ws } }];
  holder.config = { "workspaceSandbox.allowedPaths": [extra] };
});

afterEach(() => {
  rmSync(fixture, { recursive: true, force: true });
});

const linkKind = process.platform === "win32" ? "junction" : "dir";

function sharedPolicy() {
  const shared = join(agentDir, "pi-studio-web", "shared");
  return createSharedHostPolicy(shared, {
    workspaceFolders: [ws],
    writablePaths: ["out"],
    closedDirectories: sharedClosedDirectories({
      agentDir,
      caddyDir: join(extra, "caddy"),
      sharedDataDir: shared,
      sessionDirs: [join(agentDir, "sessions")],
    }),
  });
}

function ownerRules() {
  const compiled = compileAccessRoot(ws, {
    version: ACCESS_RULES_VERSION,
    rules: [{ path: "secret", access: "none" }],
  });
  if (!compiled.ok) throw new Error(compiled.reason);
  return [compiled.root];
}

type Handler = (event: unknown, ctx: unknown) => Promise<unknown>;

function handlers(options: Parameters<typeof createWorkspaceSandboxExtension>[0]) {
  const on = new Map<string, Handler>();
  createWorkspaceSandboxExtension(options)({
    on: (event: string, handler: Handler) => on.set(event, handler),
  } as never);
  return on;
}

function ctxFor(sessionId: string, entries: unknown[] = []) {
  return {
    cwd: ws,
    hasUI: false,
    sessionManager: { getSessionId: () => sessionId, getEntries: () => entries },
  };
}

async function readToolAllows(on: Map<string, Handler>, ctx: unknown, path: string) {
  const verdict = (await on.get("tool_call")!({ toolName: "read", input: { path } }, ctx)) as
    | { block?: boolean }
    | undefined;
  return verdict?.block !== true;
}

function session(policy: ReturnType<typeof sharedPolicy>) {
  const own = policy.scratchDir("child");
  const parent = policy.scratchDir("parent");
  const kid = policy.scratchDir("kid");
  const other = policy.scratchDir("other");
  const parentFile = join(policy.sessionsDir, "parent.jsonl");
  const kidFile = join(policy.sessionsDir, "kid.jsonl");
  writeFileSync(parentFile, "{}\n");
  writeFileSync(kidFile, "{}\n");
  const entries = [
    {
      type: "custom",
      customType: "session-lineage",
      data: { parentSessionId: "parent", parentSessionPath: parentFile },
    },
    { type: "message", details: { childSessionId: "kid", childSessionPath: kidFile } },
  ];
  for (const [dir, name] of [
    [own, "a.txt"],
    [own, "only-in-scratch.txt"],
    [own, "both.txt"],
    [parent, "a.txt"],
    [kid, "a.txt"],
    [other, "a.txt"],
  ] as const) {
    writeFileSync(join(dir, name), name);
  }
  return { own, parent, kid, other, entries, ctx: ctxFor("child", entries) };
}

type Row = [name: string, path: string, expected: string, comparable: boolean];

function table(policy: ReturnType<typeof sharedPolicy>, s: ReturnType<typeof session>): Row[] {
  symlinkSync(join(agentDir, "open-in-browser"), join(s.own, "keys-link"), linkKind);
  symlinkSync(join(extra, "caddy"), join(s.own, "caddy-link"), linkKind);
  symlinkSync(ws, join(s.own, "workspace-link"), linkKind);
  writeFileSync(join(extra, "caddy", "hard-source"), "closed");
  linkSync(join(extra, "caddy", "hard-source"), join(s.own, "hard-closed.txt"));
  writeFileSync(join(ws, "hard-source.txt"), "source");
  linkSync(join(ws, "hard-source.txt"), join(ws, "notes-hard.txt"));
  return [
    ["own scratch", join(s.own, "a.txt"), "ok", true],
    ["ancestor scratch", join(s.parent, "a.txt"), "ok", true],
    ["descendant scratch", join(s.kid, "a.txt"), "ok", true],
    ["other session scratch", join(s.other, "a.txt"), "outside-read-roots", true],
    ["writable place", join(ws, "out", "a.txt"), "ok", true],
    ["workspace", join(ws, "both.txt"), "ok", true],
    ["allowed path", join(extra, "notes.txt"), "ok", true],
    ["closed directory in an allowed path", join(extra, "caddy", "Caddyfile"), "closed", true],
    [
      "closed directory outside the read roots",
      join(agentDir, "open-in-browser", "keys.json"),
      "outside-read-roots",
      true,
    ],
    ["shared history", join(policy.sessionsDir, "kid.jsonl"), "ok", true],
    ["other shared history", join(policy.sessionsDir, "parent.jsonl"), "outside-read-roots", true],
    [".pi/mcp.json", join(ws, ".pi", "mcp.json"), "closed", true],
    ["access rule none", join(ws, "secret", "s.txt"), "access-rules", true],
    ["link in scratch to a closed place", join(s.own, "keys-link", "keys.json"), "linked", true],
    [
      "link in scratch to a closed directory in a read root",
      join(s.own, "caddy-link", "Caddyfile"),
      "linked",
      true,
    ],
    ["link in scratch to the workspace", join(s.own, "workspace-link", "notes.txt"), "ok", true],
    ["hard link to a closed file", join(s.own, "hard-closed.txt"), "hard-link", false],
    ["hard link in the workspace", join(ws, "notes-hard.txt"), "hard-link", false],
    ["directory", join(ws, "subdir"), "not-a-file", false],
    ["missing", join(ws, "missing.txt"), "not-found", false],
  ];
}

describe("which file a member may download through a session", () => {
  it("allows and refuses each path as the table says", async () => {
    const policy = sharedPolicy();
    const on = handlers({ sharedHost: policy, accessRules: ownerRules });
    const s = session(policy);
    await on.get("session_start")!({ type: "session_start", reason: "startup" }, s.ctx);
    const read = sharedSessionReadPolicy({ sessionId: "child", cwd: ws, entries: s.entries });
    expect(read).toBeDefined();
    const rows = table(policy, s);
    const mismatches = rows.flatMap(([name, path, expected]) => {
      const decision = sharedDownloadDecision(path, read!);
      const got = decision.ok ? "ok" : decision.reason;
      return got === expected ? [] : [`${name}: ${got}, expected ${expected}`];
    });
    expect(rows.length).toBeGreaterThan(15);
    expect(mismatches).toEqual([]);
  });

  it("gives the same answer as the read tool on every row but hard links, directories and missing files", async () => {
    const policy = sharedPolicy();
    const on = handlers({ sharedHost: policy, accessRules: ownerRules });
    const s = session(policy);
    await on.get("session_start")!({ type: "session_start", reason: "startup" }, s.ctx);
    const read = sharedSessionReadPolicy({ sessionId: "child", cwd: ws, entries: s.entries })!;
    const rows = table(policy, s);
    expect(rows.filter(([, , , comparable]) => comparable).length).toBeGreaterThan(10);
    const mismatches: string[] = [];
    for (const [name, path, , comparable] of rows) {
      const tool = await readToolAllows(on, s.ctx, path);
      const download = sharedDownloadDecision(path, read).ok;
      if (comparable && download !== tool) {
        mismatches.push(`${name}: download ${download}, read tool ${tool}`);
      } else if (name.startsWith("hard link") && !tool) {
        mismatches.push(`${name}: the read tool refused a hard link`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it("closes another session's scratch by the host's rules even inside a read root, as the read tool does", async () => {
    const shared = join(agentDir, "pi-studio-web", "shared");
    const policy = createSharedHostPolicy(shared, {
      workspaceFolders: [ws],
      scratchRoot: join(extra, "scratch-root"),
      closedDirectories: sharedClosedDirectories({
        agentDir,
        caddyDir: join(extra, "caddy"),
        sharedDataDir: shared,
        sessionDirs: [join(agentDir, "sessions")],
      }),
    });
    const on = handlers({ sharedHost: policy });
    const own = policy.scratchDir("child");
    const other = policy.scratchDir("other");
    writeFileSync(join(own, "a.txt"), "own");
    writeFileSync(join(other, "a.txt"), "other");
    const ctx = ctxFor("child");
    await on.get("session_start")!({ type: "session_start", reason: "startup" }, ctx);
    const read = sharedSessionReadPolicy({ sessionId: "child", cwd: ws, entries: [] })!;
    expect(read.readRoots).toContain(extra);
    expect(sharedDownloadDecision(join(other, "a.txt"), read)).toMatchObject({
      ok: false,
      reason: "closed",
    });
    expect(await readToolAllows(on, ctx, join(other, "a.txt"))).toBe(false);
    expect(sharedDownloadDecision(join(own, "a.txt"), read).ok).toBe(true);
    expect(await readToolAllows(on, ctx, join(own, "a.txt"))).toBe(true);
  });

  it("resolves a path the way the read tool does: as written, then the spelling variants that exist", async () => {
    const policy = sharedPolicy();
    const on = handlers({ sharedHost: policy, accessRules: ownerRules });
    const s = session(policy);
    await on.get("session_start")!({ type: "session_start", reason: "startup" }, s.ctx);
    const read = sharedSessionReadPolicy({ sessionId: "child", cwd: ws, entries: s.entries })!;
    expect(sharedDownloadTarget("@notes.txt", read)).toBe(join(ws, "@notes.txt"));
    writeFileSync(join(ws, "@notes.txt"), "at");
    expect(sharedDownloadTarget("@notes.txt", read)).toBe(join(ws, "@notes.txt"));
    expect(sharedDownloadTarget("notes\u3000.txt", read)).toBe(join(ws, "notes\u3000.txt"));
    writeFileSync(join(ws, "a b.txt"), "ascii");
    expect(sharedDownloadTarget("a\u3000b.txt", read)).toBe(join(ws, "a b.txt"));
    expect(sharedDownloadTarget(join(ws, "a\u3000b.txt"), read)).toBe(join(ws, "a b.txt"));
    writeFileSync(join(s.own, "s t.txt"), "scratch");
    expect(sharedDownloadTarget("s\u3000t.txt", read)).toBe(join(s.own, "s t.txt"));
    writeFileSync(join(ws, "a\u3000b.txt"), "written");
    expect(sharedDownloadTarget("a\u3000b.txt", read)).toBe(join(ws, "a\u3000b.txt"));
  });

  it("resolves a relative path from the working directory, then from the own scratch directory", async () => {
    const policy = sharedPolicy();
    const on = handlers({ sharedHost: policy, accessRules: ownerRules });
    const s = session(policy);
    await on.get("session_start")!({ type: "session_start", reason: "startup" }, s.ctx);
    const read = sharedSessionReadPolicy({ sessionId: "child", cwd: ws, entries: s.entries })!;
    expect(sharedDownloadTarget("notes.txt", read)).toBe(join(ws, "notes.txt"));
    expect(sharedDownloadTarget("both.txt", read)).toBe(join(ws, "both.txt"));
    expect(sharedDownloadTarget("only-in-scratch.txt", read)).toBe(
      join(s.own, "only-in-scratch.txt"),
    );
    expect(sharedDownloadTarget("nothing.txt", read)).toBe(join(ws, "nothing.txt"));
    expect(sharedDownloadTarget("~", read)).toBe(homedir());
    expect(sharedDownloadTarget(join(s.own, "a.txt"), read)).toBe(join(s.own, "a.txt"));
    expect(sharedDownloadDecision("only-in-scratch.txt", read).ok).toBe(true);
    expect(sharedDownloadDecision("nothing.txt", read)).toMatchObject({
      ok: false,
      reason: "not-found",
    });
    expect(sharedDownloadDecision("../agent/open-in-browser/keys.json", read)).toMatchObject({
      ok: false,
      reason: "outside-read-roots",
    });
  });

  it("streams the judged file: its absolute path, size and identity", async () => {
    const policy = sharedPolicy();
    const on = handlers({ sharedHost: policy });
    const s = session(policy);
    await on.get("session_start")!({ type: "session_start", reason: "startup" }, s.ctx);
    const read = sharedSessionReadPolicy({ sessionId: "child", cwd: ws, entries: s.entries })!;
    const decision = sharedDownloadDecision(join(s.own, "a.txt"), read);
    expect(decision).toMatchObject({ ok: true, path: join(s.own, "a.txt"), size: 5 });
  });
});

describe("the read policy a host reads from outside the sandbox", () => {
  it("is there from the session's start until its shutdown, and only in a shared host", async () => {
    const policy = sharedPolicy();
    const on = handlers({ sharedHost: policy, accessRules: ownerRules });
    const ctx = ctxFor("lifecycle");
    const ask = () => sharedSessionReadPolicy({ sessionId: "lifecycle", cwd: ws, entries: [] });
    expect(ask()).toBeUndefined();
    await on.get("session_start")!({ type: "session_start", reason: "startup" }, ctx);
    const read = ask();
    expect(read?.scratch).toBe(join(policy.scratchRoot!, "lifecycle"));
    expect(read?.writePlaces).toEqual([join(policy.scratchRoot!, "lifecycle"), join(ws, "out")]);
    expect(read?.ownerRootCount).toBe(1);
    expect(read?.accessRoots[0]?.root).toBe(ws);
    await on.get("session_shutdown")!({ type: "session_shutdown", reason: "quit" }, ctx);
    expect(ask()).toBeUndefined();
    const plain = handlers({});
    expect(plain.has("session_start")).toBe(false);
  });

  it("follows the skill directories of the sandbox's last prompt, as the read tool does", async () => {
    const policy = sharedPolicy();
    const skill = join(agentDir, "skills", "fixture");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "skill");
    const ctx = ctxFor("skills");
    const ask = () => sharedSessionReadPolicy({ sessionId: "skills", cwd: ws, entries: [] })!;
    const first = handlers({ sharedHost: policy });
    await first.get("session_start")!({ type: "session_start", reason: "startup" }, ctx);
    expect(sharedDownloadDecision(join(skill, "SKILL.md"), ask()).ok).toBe(false);
    await first.get("before_agent_start")!(
      { systemPrompt: "base", systemPromptOptions: { skills: [{ baseDir: skill }] } },
      ctx,
    );
    expect(sharedDownloadDecision(join(skill, "SKILL.md"), ask()).ok).toBe(true);
    expect(await readToolAllows(first, ctx, join(skill, "SKILL.md"))).toBe(true);
    const reloaded = handlers({ sharedHost: policy });
    await reloaded.get("session_start")!({ type: "session_start", reason: "reload" }, ctx);
    expect(sharedDownloadDecision(join(skill, "SKILL.md"), ask()).ok).toBe(false);
    expect(await readToolAllows(reloaded, ctx, join(skill, "SKILL.md"))).toBe(false);
    await first.get("session_shutdown")!({ type: "session_shutdown", reason: "reload" }, ctx);
    expect(sharedSessionReadPolicy({ sessionId: "skills", cwd: ws, entries: [] })).toBeDefined();
  });
});
