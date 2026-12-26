import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";
import { compileAccessRoot } from "./access-rules.ts";
import { authorizedTaskflowPath, sharedTaskflowReadPolicy } from "./shared-taskflow-view.ts";
import { defaultWorktreeFsIo } from "./worktree-binding-core.ts";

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

const { createWorkspaceSandboxExtension, buildSharedReadRoots, isPathAllowed, sharedReadLayout } =
  await import("./workspace-sandbox.ts");
const { createSharedHostPolicy, sharedClosedDirectories } =
  await import("../core/shared-host-policy.ts");

let fixture: string;
let ws: string;
let agentDir: string;
let extra: string;

beforeEach(() => {
  fixture = realpathSync(mkdtempSync(join(tmpdir(), "pi-shared-roots-")));
  ws = join(fixture, "workspace");
  agentDir = join(fixture, "agent");
  extra = join(fixture, "extra");
  for (const dir of [
    join(ws, ".git"),
    join(ws, ".pi"),
    join(ws, ".vscode"),
    join(ws, "out"),
    join(agentDir, "sessions"),
    join(agentDir, "open-in-browser"),
    join(extra, "caddy"),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  holder.agentDir = agentDir;
  holder.folders = [{ name: "workspace", uri: { fsPath: ws } }];
  holder.config = { "workspaceSandbox.allowedPaths": [extra] };
});

afterEach(() => {
  rmSync(fixture, { recursive: true, force: true });
});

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

async function allowed(
  on: Map<string, Handler>,
  ctx: unknown,
  toolName: "read" | "write",
  path: string,
): Promise<boolean> {
  const input = toolName === "read" ? { path } : { path, content: "x" };
  const verdict = (await on.get("tool_call")!({ toolName, input }, ctx)) as
    | { block?: boolean }
    | undefined;
  return verdict?.block !== true;
}

function lineageEntry(parentId: string, parentPath: string) {
  return {
    type: "custom",
    customType: "session-lineage",
    data: { parentSessionId: parentId, parentSessionPath: parentPath },
  };
}

function table(policy: ReturnType<typeof sharedPolicy>) {
  const own = policy.scratchDir("child");
  const parentScratch = policy.scratchDir("parent");
  const other = policy.scratchDir("other");
  const subagents = join(policy.sessionsDir, "subagents");
  mkdirSync(subagents, { recursive: true });
  const grandchildFile = join(subagents, "grandchild.jsonl");
  writeFileSync(grandchildFile, "{}\n");
  const rows: [string, string, "read" | "write", boolean][] = [
    ["workspace file", join(ws, "notes.txt"), "read", true],
    ["workspace file", join(ws, "notes.txt"), "write", false],
    ["writable place", join(ws, "out", "a.txt"), "read", true],
    ["writable place", join(ws, "out", "a.txt"), "write", true],
    ["own scratch", join(own, "a.txt"), "write", true],
    ["ancestor scratch", join(parentScratch, "a.txt"), "read", true],
    ["ancestor scratch", join(parentScratch, "a.txt"), "write", false],
    ["other session scratch", join(other, "a.txt"), "read", false],
    ["other session scratch", join(other, "a.txt"), "write", false],
    [".git", join(ws, ".git", "config"), "write", false],
    [".pi", join(ws, ".pi", "settings.json"), "write", false],
    [".vscode", join(ws, ".vscode", "settings.json"), "write", false],
    [".pi/mcp.json", join(ws, ".pi", "mcp.json"), "read", false],
    ["shared history", join(policy.sessionsDir, "other.jsonl"), "read", false],
    ["taskflow state", join(policy.taskflowStateDir, "state.json"), "read", false],
    ["closed open-in-browser", join(agentDir, "open-in-browser", "keys.json"), "read", false],
    ["VS Code history", join(agentDir, "sessions", "owner.jsonl"), "read", false],
    ["agent auth.json", join(agentDir, "auth.json"), "read", false],
    ["agent settings.json", join(agentDir, "settings.json"), "read", false],
    ["allowed path", join(extra, "notes.txt"), "read", true],
    ["allowed path", join(extra, "notes.txt"), "write", false],
    ["closed dir inside allowed path", join(extra, "caddy", "Caddyfile"), "read", false],
    ["grandchild session file", grandchildFile, "read", true],
    ["grandchild session file", grandchildFile, "write", false],
  ];
  const parentFile = join(policy.sessionsDir, "parent.jsonl");
  writeFileSync(parentFile, "{}\n");
  const entries = [
    lineageEntry("parent", parentFile),
    {
      type: "message",
      details: { childSessionId: "grandchild", childSessionPath: grandchildFile },
    },
  ];
  return { rows, ctx: ctxFor("child", entries) };
}

describe("shared session read roots and write places through the file tools", () => {
  it("allows and refuses each path and operation", async () => {
    const policy = sharedPolicy();
    const on = handlers({ sharedHost: policy });
    const { rows, ctx } = table(policy);
    for (const [name, path, op, expected] of rows) {
      expect(await allowed(on, ctx, op, path), `${name} ${op}`).toBe(expected);
    }
  });

  it("allows the same operations without a shared host", async () => {
    const policy = sharedPolicy();
    const on = handlers({});
    const { rows, ctx } = table(policy);
    for (const [name, path, op] of rows) {
      if (name === "other session scratch" || name.includes("scratch")) continue;
      if (path.startsWith(extra) || path.startsWith(ws) || path.startsWith(agentDir)) {
        expect(await allowed(on, ctx, op, path), `${name} ${op}`).toBe(true);
      }
    }
  });

  it("does not make the agent directory a read root", () => {
    const policy = sharedPolicy();
    const { roots } = buildSharedReadRoots(policy, {});
    expect(roots).not.toContain(agentDir);
    expect(roots).toContain(ws);
    expect(roots).toContain(extra);
    expect(roots).toContain(join(ws, "out"));
  });

  it("lists the read roots and writable places in the system prompt", async () => {
    const policy = sharedPolicy();
    const on = handlers({ sharedHost: policy });
    const skill = join(agentDir, "skills", "fixture");
    const result = (await on.get("before_agent_start")!(
      { systemPrompt: "base", systemPromptOptions: { skills: [{ baseDir: skill }] } },
      ctxFor("first"),
    )) as { systemPrompt: string };
    const slash = (p: string) => p.replace(/\\/g, "/");
    expect(result.systemPrompt).toContain(slash(join(ws, "out")));
    expect(result.systemPrompt).toContain(slash(skill));
    expect(result.systemPrompt).not.toMatch(new RegExp(`- ${slash(agentDir)}$`, "m"));
    expect(await allowed(on, ctxFor("first"), "read", join(skill, "SKILL.md"))).toBe(true);
    expect(await allowed(on, ctxFor("first"), "read", join(agentDir, "skills", "other.md"))).toBe(
      false,
    );
  });

  it("tells the model where uploads are saved and that the files it makes become download links", async () => {
    const policy = sharedPolicy();
    const result = (await handlers({ sharedHost: policy }).get("before_agent_start")!(
      { systemPrompt: "base", systemPromptOptions: { skills: [] } },
      ctxFor("uploader"),
    )) as { systemPrompt: string };
    const slash = (p: string) => p.replace(/\\/g, "/");
    const shared = result.systemPrompt.slice(result.systemPrompt.indexOf("[Shared host]"));
    expect(shared).toContain(
      `Files the user sends are saved in ${slash(join(policy.scratchRoot!, "uploader", "uploads"))}/.`,
    );
    expect(shared).toContain(
      "Files created or changed in the scratch directory, the writable paths or the workspace are shown to the user as download links after each run, so give them names the user will recognize and write output files to the scratch directory.",
    );
    expect(shared.indexOf("download links")).toBeLessThan(shared.indexOf("Read roots:"));
    const plain = (await handlers({}).get("before_agent_start")!(
      { systemPrompt: "base", systemPromptOptions: { skills: [] } },
      ctxFor("uploader"),
    )) as { systemPrompt: string };
    expect(plain.systemPrompt).not.toContain("Files the user sends");
    expect(plain.systemPrompt).not.toContain("download links");
  });
});

describe("the shared taskflow and llm-wiki readers' path check", () => {
  const sharedReaderCheck = (cwd: string) => {
    const policy = sharedPolicy();
    const { roots } = buildSharedReadRoots(policy, {});
    return { policy, canRead: (p: string) => isPathAllowed(p, cwd, roots) };
  };

  it("judges a leading @ as part of the name, so @../x stays under the workspace and ../x does not", () => {
    const { canRead } = sharedReaderCheck(ws);
    expect(canRead("@../escape.md")).toBe(true);
    expect(canRead("@/outside/x")).toBe(true);
    expect(canRead("@sub/x.md")).toBe(true);
    expect(canRead("../escape.md")).toBe(false);
    expect(canRead(join(ws, "x.md"))).toBe(true);
  });

  it("then checks the real path, where @name is not name and an @.. entry that is not there reads nothing", () => {
    const { policy, canRead } = sharedReaderCheck(ws);
    const rootWs = compileAccessRoot(ws, { version: 1, rules: [{ path: ".", access: "read" }] });
    if (!rootWs.ok) throw new Error(rootWs.reason);
    const readPolicy = sharedTaskflowReadPolicy(
      policy.dataDir,
      agentDir,
      [rootWs.root],
      canRead,
      sharedReadLayout(policy),
    );
    const io = {
      ...defaultWorktreeFsIo,
      realpath: (p: string) => defaultWorktreeFsIo.realpath(resolve(ws, p)),
      stat: (p: string) => defaultWorktreeFsIo.stat(resolve(ws, p)),
    };
    writeFileSync(join(fixture, "escape.md"), "outside");
    mkdirSync(join(ws, "@notes"));
    writeFileSync(join(ws, "@notes", "a.md"), "inside");
    writeFileSync(join(ws, "plain.md"), "plain");

    expect(canRead("@../escape.md")).toBe(true);
    expect(authorizedTaskflowPath("@../escape.md", "file", readPolicy, io)).toBeUndefined();
    expect(authorizedTaskflowPath("@notes/a.md", "file", readPolicy, io)).toBe(
      realpathSync(join(ws, "@notes", "a.md")),
    );
    expect(authorizedTaskflowPath("notes/a.md", "file", readPolicy, io)).toBeUndefined();
    expect(authorizedTaskflowPath("@plain.md", "file", readPolicy, io)).toBeUndefined();
    expect(authorizedTaskflowPath("plain.md", "file", readPolicy, io)).toBe(
      realpathSync(join(ws, "plain.md")),
    );
  });
});
