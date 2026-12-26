import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";

vi.mock("vscode", () => {
  const state: { folders: unknown; config: Record<string, unknown> } = {
    folders: undefined,
    config: {},
  };
  const extState: { ext: unknown } = { ext: undefined };
  return {
    workspace: {
      get workspaceFolders() {
        return state.folders;
      },
      getConfiguration: () => ({
        get: (k: string, d?: unknown) => (k in state.config ? state.config[k] : d),
      }),
    },
    extensions: {
      getExtension: (_id: string) => extState.ext,
    },
    __setWorkspace: (folders: unknown, config: Record<string, unknown> = {}) => {
      state.folders = folders;
      state.config = config;
    },
    __setExtension: (ext: unknown) => {
      extState.ext = ext;
    },
  };
});
vi.mock("@earendil-works/pi-coding-agent", () => {
  const shellState: { path: string | null; throws: boolean } = {
    path: "C:\\Program Files\\Git\\bin\\bash.exe",
    throws: false,
  };
  return {
    getAgentDir: () => path.join(DRIVE_ROOT, "agent"),
    getShellConfig: (customShellPath?: string) => {
      if (shellState.throws) throw new Error("No bash shell found.");
      if (customShellPath) return { shell: customShellPath, args: ["-c"] };
      return { shell: shellState.path, args: ["-c"] };
    },
    __setShell: (p: string | null, throws = false) => {
      shellState.path = p;
      shellState.throws = throws;
    },
  };
});

vi.mock("./shell-review.ts", () => {
  const state = {
    fetchCalls: 0,
    lastCall: null as null | {
      command: string;
      allowedRoots: string[];
      bundledRoots: string[];
      dialect: string;
      hasMountInfoPromise: boolean;
      checkpoint?: unknown;
      isPathAllowed: (filePath: string, cwd: string, allowedRoots: string[]) => boolean;
    },
  };
  return {
    fetchMsysMountInfo: (_shellPath: string) => {
      state.fetchCalls += 1;
      return Promise.resolve(null);
    },
    reviewShellCommand: ({
      command,
      allowedRoots,
      bundledRoots,
      isPathAllowed,
      dialect,
      mountInfoPromise,
      checkpoint,
    }: {
      command: string;
      allowedRoots: string[];
      bundledRoots: string[];
      isPathAllowed: (filePath: string, cwd: string, allowedRoots: string[]) => boolean;
      dialect: string;
      mountInfoPromise?: Promise<unknown>;
      checkpoint?: unknown;
    }) => {
      state.lastCall = {
        command,
        allowedRoots,
        bundledRoots,
        dialect,
        hasMountInfoPromise: mountInfoPromise !== undefined,
        checkpoint,
        isPathAllowed,
      };
      return Promise.resolve(mountInfoPromise).then((p) =>
        p === undefined
          ? undefined
          : Promise.resolve(p).then(() => ({ block: true, reason: "stub-block" })),
      );
    },
    __state: state,
  };
});

const {
  resolveMultiRootPath,
  resolveMultiRootInput,
  isPathAllowed,
  expandToolPath,
  resolveSearchDir,
  abspathGrepOutput,
  abspathFindOutput,
  bundledToolingRoots,
  workspaceSandboxExtension,
  createWorkspaceSandboxExtension,
  classifyShell,
  resolveConfiguredShellPath,
} = await import("./workspace-sandbox.ts");

const vscodeMock = (await import("vscode")) as unknown as {
  __setWorkspace: (folders: unknown, config?: Record<string, unknown>) => void;
  __setExtension: (ext: unknown) => void;
};

const codingAgentMock = (await import("@earendil-works/pi-coding-agent")) as unknown as {
  __setShell: (p: string | null, throws?: boolean) => void;
};

const shellReviewMock = (await import("./shell-review.ts")) as unknown as {
  __state: {
    fetchCalls: number;
    lastCall: null | {
      command: string;
      allowedRoots: string[];
      bundledRoots: string[];
      dialect: string;
      hasMountInfoPromise: boolean;
      isPathAllowed: (filePath: string, cwd: string, allowedRoots: string[]) => boolean;
    };
  };
};

const DRIVE_ROOT = process.platform === "win32" ? "C:\\" : "/";
const BBB = path.join(DRIVE_ROOT, "ws", "bbb");
const CCC = path.join(DRIVE_ROOT, "ws", "ccc");
const AGENT = path.join(DRIVE_ROOT, "agent");
const rootMap = new Map<string, string>([
  ["bbb", BBB],
  ["ccc", CCC],
]);
const allowedRoots = [BBB, CCC, AGENT];

it("requires owner confirmation for Claude WebSearch only in shared sessions", async () => {
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const pi = {
    on: (event: string, handler: (...args: any[]) => unknown) => handlers.set(event, handler),
  };
  const ctx = { cwd: BBB, sessionManager: { getSessionId: () => "fixture" } };
  const sharedHost = {
    dataDir: BBB,
    sessionsDir: BBB,
    taskflowStateDir: BBB,
    scratchDir: () => BBB,
    ownsSessionPath: () => false,
    createSettings: () => {
      throw new Error("settings were not requested");
    },
  };
  createWorkspaceSandboxExtension({ sharedHost })(pi as never);
  const event = { toolName: "claude_web_search", input: { query: "fixture" } };
  expect(await handlers.get("tool_call")?.(event, ctx)).toMatchObject({ block: true });
  workspaceSandboxExtension(pi as never);
  expect(await handlers.get("tool_call")?.(event, ctx)).toBeUndefined();
});

describe("resolveMultiRootPath (multi addressing — D2)", () => {
  it("resolves a known leading root name to abspath", () => {
    expect(resolveMultiRootPath("bbb/foo.ts", rootMap)).toBe(path.join(BBB, "foo.ts"));
    expect(resolveMultiRootPath("ccc/2.txt", rootMap)).toBe(path.join(CCC, "2.txt"));
  });

  it("supports nested segments and backslash separators", () => {
    expect(resolveMultiRootPath("bbb/sub/a.ts", rootMap)).toBe(path.join(BBB, "sub", "a.ts"));
    expect(resolveMultiRootPath("bbb\\sub\\a.ts", rootMap)).toBe(path.join(BBB, "sub", "a.ts"));
  });

  it("rejects an unknown leading root name", () => {
    expect(resolveMultiRootPath("xxx/y", rootMap)).toBeNull();
  });

  it("passes an already-absolute path through (resolved)", () => {
    const abs = path.join(BBB, "z.ts");
    expect(resolveMultiRootPath(abs, rootMap)).toBe(path.resolve(abs));
  });
});

describe("resolveMultiRootInput (ambient-restore — bare relative → primary cwd)", () => {
  it("resolves a bare relative path against the primary cwd", () => {
    expect(resolveMultiRootInput("a.txt", rootMap, BBB)).toBe(path.resolve(BBB, "a.txt"));
    expect(resolveMultiRootInput("src/a.ts", rootMap, CCC)).toBe(path.resolve(CCC, "src", "a.ts"));
  });

  it("addresses a different root when the leading segment is a known root name", () => {
    expect(resolveMultiRootInput("ccc/x.ts", rootMap, BBB)).toBe(path.join(CCC, "x.ts"));
    expect(resolveMultiRootInput("bbb/sub/a.ts", rootMap, CCC)).toBe(path.join(BBB, "sub", "a.ts"));
  });

  it("passes an already-absolute path through (resolved), ignoring cwd", () => {
    const abs = path.join(CCC, "z.ts");
    expect(resolveMultiRootInput(abs, rootMap, BBB)).toBe(path.resolve(abs));
  });

  it("expands ~ to the home dir, not cwd/~", () => {
    expect(resolveMultiRootInput("~/x.ts", rootMap, BBB)).toBe(path.join(os.homedir(), "x.ts"));
  });

  it("keeps a leading @ as part of the name", () => {
    expect(resolveMultiRootInput("@a.txt", rootMap, BBB)).toBe(path.resolve(BBB, "@a.txt"));
  });

  it("returns the file a read tool opens and the path a write tool creates", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "multi root "));
    try {
      const roots = new Map([["rr", dir]]);
      fs.writeFileSync(path.join(dir, "a b.txt"), "x");
      const spelling = "a\u3000b.txt";
      expect(resolveMultiRootInput(spelling, roots, dir, "read")).toBe(path.join(dir, "a b.txt"));
      expect(resolveMultiRootInput(`rr/${spelling}`, roots, BBB, "read")).toBe(
        path.join(dir, "a b.txt"),
      );
      expect(resolveMultiRootInput(spelling, roots, dir, "write")).toBe(path.join(dir, spelling));
      expect(resolveMultiRootInput(`rr/${spelling}`, roots, BBB, "write")).toBe(
        path.join(dir, spelling),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("composes with isPathAllowed: bare relative stays in-root, ../ escape is rejected", () => {
    expect(isPathAllowed(resolveMultiRootInput("a.txt", rootMap, BBB), BBB, allowedRoots)).toBe(
      true,
    );
    expect(isPathAllowed(resolveMultiRootInput("../../etc", rootMap, BBB), BBB, allowedRoots)).toBe(
      false,
    );
  });
});

describe("isPathAllowed", () => {
  it("allows a path inside an allowed root", () => {
    expect(isPathAllowed(path.join(BBB, "foo.ts"), BBB, allowedRoots)).toBe(true);
    expect(isPathAllowed(path.join(CCC, "deep", "x.ts"), BBB, allowedRoots)).toBe(true);
  });

  it("blocks a path outside all allowed roots", () => {
    expect(isPathAllowed("/etc/passwd", BBB, allowedRoots)).toBe(false);
    expect(isPathAllowed(path.join(DRIVE_ROOT, "other", "x"), BBB, allowedRoots)).toBe(false);
  });

  it("single mode: '.' and '..' resolve relative to cwd", () => {
    expect(isPathAllowed(".", BBB, allowedRoots)).toBe(true);
    expect(isPathAllowed("../bbb/x.ts", CCC, allowedRoots)).toBe(true);
    expect(isPathAllowed("../../etc", BBB, allowedRoots)).toBe(false);
  });

  it.runIf(process.platform === "win32")(
    "allows children of a drive-root allowedPath and the root itself (D-n)",
    () => {
      const driveRoot = "C:\\";
      expect(isPathAllowed(path.join("C:\\", "foo", "bar.ts"), driveRoot, [driveRoot])).toBe(true);
      expect(isPathAllowed(driveRoot, driveRoot, [driveRoot])).toBe(true);
      expect(isPathAllowed(path.join("D:\\", "x.ts"), driveRoot, [driveRoot])).toBe(false);
    },
  );
});

describe("workspaceSandboxExtension tool_call handler (multi-root, ambient restore)", () => {
  const TMP = path.join(DRIVE_ROOT, "home", "doc", "public", "tmp");
  const SECOND = path.join(TMP, "mr-second");

  function multiHandlers(): Record<string, any> {
    vscodeMock.__setWorkspace([
      { name: "tmp", uri: { fsPath: TMP } },
      { name: "mr-second", uri: { fsPath: SECOND } },
    ]);
    const handlers: Record<string, any> = {};
    const pi = {
      on: (evt: string, hh: any) => {
        handlers[evt] = hh;
      },
    };
    workspaceSandboxExtension(pi as any);
    return handlers;
  }

  it("bare relative path routes to the primary cwd (ctx.cwd) and is allowed", async () => {
    const h = multiHandlers();
    const input = { path: "a.txt" };
    const res = await h.tool_call({ toolName: "write", input }, { cwd: SECOND });
    expect(res).toBeUndefined();
    expect(input.path).toBe(path.join(SECOND, "a.txt"));
  });

  it("leading known root name addresses that root", async () => {
    const h = multiHandlers();
    const input = { path: "tmp/b.txt" };
    const res = await h.tool_call({ toolName: "write", input }, { cwd: SECOND });
    expect(res).toBeUndefined();
    expect(input.path).toBe(path.join(TMP, "b.txt"));
  });

  it("absolute path under a root passes through unchanged and is allowed", async () => {
    const h = multiHandlers();
    const abs = path.join(TMP, "abs.txt");
    const input = { path: abs };
    const res = await h.tool_call({ toolName: "write", input }, { cwd: SECOND });
    expect(res).toBeUndefined();
    expect(input.path).toBe(abs);
  });

  it("rewrites a relative path to the file the tool opens or creates", async () => {
    const first = fs.mkdtempSync(path.join(os.tmpdir(), "mr first "));
    const second = fs.mkdtempSync(path.join(os.tmpdir(), "mr second "));
    try {
      fs.writeFileSync(path.join(first, "a b.txt"), "x");
      fs.writeFileSync(path.join(second, "c d.txt"), "x");
      vscodeMock.__setWorkspace([
        { name: "first", uri: { fsPath: first } },
        { name: "second", uri: { fsPath: second } },
      ]);
      const h: Record<string, any> = {};
      workspaceSandboxExtension({
        on: (evt: string, hh: any) => {
          h[evt] = hh;
        },
      } as any);
      const run = async (toolName: string, spelling: string) => {
        const input = { path: spelling };
        const res = await h.tool_call({ toolName, input }, { cwd: first });
        return { res, written: input.path };
      };
      const read = await run("read", "a\u3000b.txt");
      expect(read.res).toBeUndefined();
      expect(read.written).toBe(path.join(first, "a b.txt"));
      const readOther = await run("read", "second/c\u3000d.txt");
      expect(readOther.res).toBeUndefined();
      expect(readOther.written).toBe(path.join(second, "c d.txt"));
      const write = await run("write", "a\u3000b.txt");
      expect(write.res).toBeUndefined();
      expect(write.written).toBe(path.join(first, "a\u3000b.txt"));
      const at = await run("write", "@m.md");
      expect(at.res).toBeUndefined();
      expect(at.written).toBe(path.join(first, "@m.md"));
    } finally {
      vscodeMock.__setWorkspace(undefined);
      fs.rmSync(first, { recursive: true, force: true });
      fs.rmSync(second, { recursive: true, force: true });
    }
  });

  describe("a root whose name has an ideographic space, an ASCII sibling outside the roots", () => {
    let base: string;
    let primary: string;
    let second: string;
    let handlers: Record<string, any>;

    beforeEach(() => {
      base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "mr sibling ")));
      primary = path.join(base, "ws\u3000a");
      second = path.join(base, "oth\u3000er");
      fs.mkdirSync(primary);
      fs.mkdirSync(second);
      for (const sibling of [path.join(base, "ws a"), path.join(base, "oth er")]) {
        fs.mkdirSync(path.join(sibling, "d"), { recursive: true });
        fs.writeFileSync(path.join(sibling, "secret.md"), "OUTSIDE");
        fs.writeFileSync(path.join(sibling, "d", "marker.txt"), "x");
      }
      vscodeMock.__setWorkspace([
        { name: "primary", uri: { fsPath: primary } },
        { name: "second", uri: { fsPath: second } },
      ]);
      handlers = {};
      workspaceSandboxExtension({
        on: (evt: string, hh: any) => {
          handlers[evt] = hh;
        },
      } as any);
    });

    afterEach(() => {
      vscodeMock.__setWorkspace(undefined);
      fs.rmSync(base, { recursive: true, force: true });
    });

    async function run(toolName: string, spelling: string) {
      const input = { path: spelling };
      const res = await handlers.tool_call({ toolName, input }, { cwd: primary });
      return { res, written: input.path };
    }

    it.each(["read", "edit", "ls", "grep", "find"])(
      "blocks %s of a name the primary root lacks",
      async (toolName) => {
        const spelling = toolName === "ls" ? "d" : "secret.md";
        const { res } = await run(toolName, spelling);
        expect(res?.block).toBe(true);
      },
    );

    it.each(["read", "edit"])(
      "blocks %s of a name the other root lacks, addressed by the root name",
      async (toolName) => {
        const { res } = await run(toolName, "second/secret.md");
        expect(res?.block).toBe(true);
      },
    );

    it("blocks a read of the primary root's name spelled as the root's directory", async () => {
      const { res } = await run("read", "primary/secret.md");
      expect(res?.block).toBe(true);
    });

    it("allows a read of a file the primary root has and writes that path", async () => {
      fs.writeFileSync(path.join(primary, "secret.md"), "INSIDE");
      const { res, written } = await run("read", "secret.md");
      expect(res).toBeUndefined();
      expect(written).toBe(path.join(primary, "secret.md"));
    });

    it("allows a write of a name the primary root lacks", async () => {
      const { res, written } = await run("write", "secret.md");
      expect(res).toBeUndefined();
      expect(written).toBe(path.join(primary, "secret.md"));
    });

    it("allows a read of a name that exists nowhere and leaves it in the primary root", async () => {
      const { res, written } = await run("read", "nowhere.md");
      expect(res).toBeUndefined();
      expect(written).toBe(path.join(primary, "nowhere.md"));
    });
  });

  it("../ escape outside allowed roots is blocked", async () => {
    const h = multiHandlers();
    const input = { path: "../../../../../../escape.txt" };
    const res = await h.tool_call({ toolName: "write", input }, { cwd: SECOND });
    expect(res?.block).toBe(true);
  });

  it("block reason uses forward-slash paths, not native backslashes", async () => {
    const h = multiHandlers();
    const input = { path: "../../../../../../escape.txt" };
    const res = await h.tool_call({ toolName: "write", input }, { cwd: SECOND });
    expect(res?.reason).not.toMatch(/\\/);
    expect(res?.reason).toContain("escape.txt");
  });
});

describe("workspaceSandboxExtension before_agent_start (multi-root, ambient restore)", () => {
  const TMP = path.join(DRIVE_ROOT, "home", "doc", "public", "tmp");
  const SECOND = path.join(TMP, "mr-second");

  it("retains the Current working directory line and injects multi-root guidance without 'do not guess CWD'", async () => {
    vscodeMock.__setWorkspace([
      { name: "tmp", uri: { fsPath: TMP } },
      { name: "mr-second", uri: { fsPath: SECOND } },
    ]);
    const handlers: Record<string, any> = {};
    const pi = {
      on: (evt: string, hh: any) => {
        handlers[evt] = hh;
      },
    };
    workspaceSandboxExtension(pi as any);
    const base = "system rules\nCurrent working directory: C:/ws/public/tmp/mr-second";
    const res = await handlers.before_agent_start({ messageType: "user", systemPrompt: base });
    expect(res.systemPrompt).toContain("Current working directory: C:/ws/public/tmp/mr-second");
    expect(res.systemPrompt).toContain("[Workspace Sandbox — multi-root]");
    expect(res.systemPrompt).not.toContain("Do not assume or guess a CWD");
  });
});

describe("workspaceSandboxExtension before_agent_start — allowed roots", () => {
  const SOLO = path.join(DRIVE_ROOT, "ws", "solo");
  const POSIX_FOR_TEST = (p: string): string => p.replace(/\\/g, "/");

  function handlersFor(folders: unknown[]): Record<string, any> {
    vscodeMock.__setWorkspace(folders);
    const handlers: Record<string, any> = {};
    const pi = {
      on: (evt: string, hh: any) => {
        handlers[evt] = hh;
      },
    };
    workspaceSandboxExtension(pi as any);
    return handlers;
  }

  it("single mode: allowed roots (agent dir etc.) are listed", async () => {
    const h = handlersFor([{ name: "solo", uri: { fsPath: SOLO } }]);
    const res = await h.before_agent_start({ messageType: "user", systemPrompt: "base" });
    expect(res.systemPrompt).toContain("Allowed roots (file tools):");
    expect(res.systemPrompt).toContain(POSIX_FOR_TEST(AGENT));
    expect(res.systemPrompt).toContain(POSIX_FOR_TEST(SOLO));
  });

  it("returns only its own constraint text: no message, no shell line, no time instruction", async () => {
    for (const folders of [
      [{ name: "solo", uri: { fsPath: SOLO } }],
      [],
      [
        { name: "solo", uri: { fsPath: SOLO } },
        { name: "second", uri: { fsPath: path.join(DRIVE_ROOT, "ws", "second") } },
      ],
    ]) {
      const h = handlersFor(folders);
      const res = await h.before_agent_start({ messageType: "user", systemPrompt: "base" });
      expect(res.message).toBeUndefined();
      expect(res.systemPrompt).toMatch(/^base\n\[Workspace Sandbox/);
      expect(res.systemPrompt).not.toContain("[Workspace Sandbox — shell]");
      expect(res.systemPrompt).not.toContain("current time");
    }
  });

  it("no-folder mode: allowed roots are listed", async () => {
    const h = handlersFor([]);
    const res = await h.before_agent_start({ messageType: "user", systemPrompt: "base" });
    expect(res.systemPrompt).toContain("[Workspace Sandbox] No workspace folder is open");
    expect(res.systemPrompt).toContain(POSIX_FOR_TEST(AGENT));
  });

  it("multi mode: extra roots (agent dir) fold into the SAME list, not a second one; named roots not duplicated", async () => {
    const SECOND = path.join(DRIVE_ROOT, "ws", "second");
    const h = handlersFor([
      { name: "solo", uri: { fsPath: SOLO } },
      { name: "second", uri: { fsPath: SECOND } },
    ]);
    const res = await h.before_agent_start({ messageType: "user", systemPrompt: "system rules" });
    const prompt = res.systemPrompt as string;
    expect(prompt).toContain(`solo → ${POSIX_FOR_TEST(SOLO)}`);
    expect(
      (prompt.match(new RegExp(POSIX_FOR_TEST(SOLO).replace(/[/]/g, "\\/"), "g")) ?? []).length,
    ).toBe(1);
    expect(prompt).toContain(POSIX_FOR_TEST(AGENT));
  });
});

describe("classifyShell (R5)", () => {
  beforeEach(() => {
    vi.stubEnv("SystemRoot", "C:\\Windows");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("classifies Git Bash / MSYS2 / MinGW installs as msys", () => {
    expect(classifyShell("C:\\Program Files\\Git\\bin\\bash.exe")).toBe("msys");
    expect(classifyShell("C:\\msys64\\usr\\bin\\bash.exe")).toBe("msys");
    expect(classifyShell("C:/mingw64/bin/bash.exe")).toBe("msys");
  });

  it("classifies legacy WSL bash under System32 AND Sysnative (parity with pi's isLegacyWslBashPath)", () => {
    expect(classifyShell("C:\\Windows\\System32\\bash.exe")).toBe("wsl");
    expect(classifyShell("C:\\Windows\\Sysnative\\bash.exe")).toBe("wsl");
  });

  it("classifies cygwin", () => {
    expect(classifyShell("C:\\cygwin64\\bin\\bash.exe")).toBe("cygwin");
  });

  it("does NOT classify an unrelated install whose path merely contains 'git' as msys", () => {
    expect(classifyShell("C:\\tools\\digitalis\\bash.exe")).toBe("unknown");
    expect(classifyShell("C:\\legitimate\\bin\\bash.exe")).toBe("unknown");
  });
});

describe("resolveSearchDir", () => {
  it("uses cwd when path is omitted", () => {
    expect(resolveSearchDir({}, BBB)).toBe(path.resolve(BBB));
  });
  it("resolves a relative search dir against cwd", () => {
    expect(resolveSearchDir({ path: "sub" }, BBB)).toBe(path.resolve(BBB, "sub"));
  });
  it("keeps an absolute search dir", () => {
    expect(resolveSearchDir({ path: BBB }, CCC)).toBe(path.resolve(BBB));
  });
  it("keeps a leading @ as part of the name and expands ~ the way the file tools do", () => {
    expect(resolveSearchDir({ path: "@sub" }, BBB)).toBe(path.resolve(BBB, "@sub"));
    expect(resolveSearchDir({ path: "~/proj" }, BBB)).toBe(path.resolve(os.homedir(), "proj"));
  });
  it("searches the directory a tool opens when the spelling has a Unicode space", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "search dir "));
    try {
      fs.mkdirSync(path.join(dir, "d e"));
      expect(resolveSearchDir({ path: "d\u3000e" }, dir)).toBe(path.join(dir, "d e"));
      fs.mkdirSync(path.join(dir, "d\u3000e"));
      expect(resolveSearchDir({ path: "d\u3000e" }, dir)).toBe(path.join(dir, "d\u3000e"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("abspathGrepOutput (D4=A)", () => {
  it("rewrites match and context lines to abspath (posix)", () => {
    const input = "foo.ts:5: const x = 1\nfoo.ts-4-  // ctx\nsub/b.ts:1: hi";
    const out = abspathGrepOutput(input, BBB);
    const posix = (p: string) => p.replace(/\\/g, "/");
    expect(out).toBe(
      `${posix(path.join(BBB, "foo.ts"))}:5: const x = 1\n` +
        `${posix(path.join(BBB, "foo.ts"))}-4-  // ctx\n` +
        `${posix(path.join(BBB, "sub", "b.ts"))}:1: hi`,
    );
  });

  it("leaves non-match lines untouched", () => {
    expect(abspathGrepOutput("No matches found", BBB)).toBe("No matches found");
    expect(abspathGrepOutput("[100 matches limit reached]", BBB)).toBe(
      "[100 matches limit reached]",
    );
  });
});

describe("abspathGrepOutput — grep-on-file (searchDirIsFile=true, B5-b)", () => {
  it("uses the file's own abspath instead of joining it with the matched rel path", () => {
    const fileSearchDir = path.join(BBB, "foo.ts");
    const input = "foo.ts:5: const x = 1\nfoo.ts-4-  // ctx";
    const out = abspathGrepOutput(input, fileSearchDir, true);
    const posix = (p: string) => p.replace(/\\/g, "/");
    expect(out).toBe(`${posix(fileSearchDir)}:5: const x = 1\n${posix(fileSearchDir)}-4-  // ctx`);
    const doubled = posix(path.join(fileSearchDir, "foo.ts"));
    expect(out).not.toContain(doubled);
  });

  it("defaults to false (unchanged directory-join behavior) when omitted", () => {
    const input = "foo.ts:5: const x = 1";
    const posix = (p: string) => p.replace(/\\/g, "/");
    expect(abspathGrepOutput(input, BBB)).toBe(`${posix(path.join(BBB, "foo.ts"))}:5: const x = 1`);
  });
});

describe("abspathFindOutput (D4=A)", () => {
  it("rewrites each result line to abspath (posix), preserving trailing slash", () => {
    const input = "sub/a.ts\nb.txt\ndir/";
    const out = abspathFindOutput(input, BBB);
    const posix = (p: string) => p.replace(/\\/g, "/");
    expect(out).toBe(
      `${posix(path.join(BBB, "sub", "a.ts"))}\n` +
        `${posix(path.join(BBB, "b.txt"))}\n` +
        `${posix(path.join(BBB, "dir"))}/`,
    );
  });

  it("leaves the empty-result message and notices untouched", () => {
    expect(abspathFindOutput("No files found matching pattern", BBB)).toBe(
      "No files found matching pattern",
    );
    expect(abspathFindOutput("a.ts\n\n[1000 results limit reached]", BBB)).toBe(
      `${path.join(BBB, "a.ts").replace(/\\/g, "/")}\n\n[1000 results limit reached]`,
    );
  });
});

describe("abspathFindOutput — `[`-leading result names are not mistaken for notices (B5-c)", () => {
  const posix = (p: string) => p.replace(/\\/g, "/");

  it("abspaths every result line, including `[`-leading file names, when there is no notice", () => {
    const input = "app/[id].tsx\n[slug].ts";
    const out = abspathFindOutput(input, BBB);
    expect(out).toBe(
      `${posix(path.join(BBB, "app", "[id].tsx"))}\n${posix(path.join(BBB, "[slug].ts"))}`,
    );
  });

  it("abspaths a `[`-leading result line while still passing through the trailing notice", () => {
    const input = "[id].tsx\n\n[1000 results limit reached]";
    const out = abspathFindOutput(input, BBB);
    expect(out).toBe(`${posix(path.join(BBB, "[id].tsx"))}\n\n[1000 results limit reached]`);
  });
});

describe("expandToolPath (parity with pi-mono path-utils — review H1)", () => {
  it("keeps a leading @ as part of the name", () => {
    expect(expandToolPath("@/etc/passwd")).toBe("@/etc/passwd");
    expect(expandToolPath("@rel/x.ts")).toBe("@rel/x.ts");
  });
  it("expands ~ and ~/ to the home directory", () => {
    expect(expandToolPath("~")).toBe(os.homedir());
    expect(expandToolPath("~/x")).toBe(os.homedir() + "/x");
  });
  it("expands ~\\ to the home directory on win32", () => {
    if (process.platform !== "win32") return;
    expect(expandToolPath("~\\x")).toBe(os.homedir() + "\\x");
  });
  it("converts a file:// URL via fileURLToPath", () => {
    const abs = process.platform === "win32" ? "C:\\ws\\bbb\\f.ts" : "/ws/bbb/f.ts";
    const url = pathToFileURL(abs).href;
    expect(expandToolPath(url)).toBe(abs);
  });
  it("leaves ordinary paths unchanged", () => {
    expect(expandToolPath("foo/bar.ts")).toBe("foo/bar.ts");
  });
});

describe("isPathAllowed — @/~ expansion bypass (review H1)", () => {
  it("blocks ~/… resolved to the real home dir, not cwd/~", () => {
    expect(isPathAllowed("~/.ssh/id_rsa", BBB, allowedRoots)).toBe(false);
  });
  it("judges @/abs as the name under cwd that the tools open", () => {
    expect(isPathAllowed("@/etc/passwd", BBB, allowedRoots)).toBe(true);
  });
  it("still allows an @-prefixed absolute path inside an allowed root", () => {
    expect(isPathAllowed("@" + path.join(BBB, "f.ts"), BBB, allowedRoots)).toBe(true);
  });
  it("blocks ~\\… resolved to the real home dir on win32", () => {
    if (process.platform !== "win32") return;
    expect(isPathAllowed("~\\secrets.txt", BBB, allowedRoots)).toBe(false);
  });
  it("blocks a file:// URL that resolves outside allowed roots", () => {
    const outside = process.platform === "win32" ? "C:\\other\\x" : "/other/x";
    const url = pathToFileURL(outside).href;
    expect(isPathAllowed(url, BBB, allowedRoots)).toBe(false);
  });
});

describe("isPathAllowed — sibling-root prefix collision", () => {
  it("does not allow a sibling dir sharing a root-name prefix", () => {
    const evil = path.join(DRIVE_ROOT, "ws", "bbb-evil", "x.ts");
    expect(isPathAllowed(evil, BBB, allowedRoots)).toBe(false);
  });
});

describe.runIf(process.platform === "win32")(
  "shell drive paths (/c/..., /mnt/c/..., /cygdrive/c/...) — parity with upstream normalizeWindowsShellPath",
  () => {
    const R0 = path.parse(process.cwd()).root;
    const d = R0.charAt(0).toLowerCase();
    const D = d.toUpperCase();
    const other = d === "w" ? "v" : "w";
    const WORK = path.join(R0, "work", "proj");
    const SHADOW = path.join(R0, other, "proj");
    const cfg = (value: string) => ({ get: (_key: string) => value }) as any;

    function singleRootHandlers(root: string, config: Record<string, unknown> = {}) {
      vscodeMock.__setWorkspace([{ name: "proj", uri: { fsPath: root } }], config);
      const handlers: Record<string, any> = {};
      workspaceSandboxExtension({
        on: (evt: string, hh: any) => {
          handlers[evt] = hh;
        },
      } as any);
      return handlers;
    }

    afterEach(() => {
      vscodeMock.__setWorkspace(undefined);
    });

    it("expandToolPath converts all three shell drive forms to a drive-letter path", () => {
      expect(expandToolPath(`/${d}/work/proj/a`)).toBe(`${D}:\\work\\proj\\a`);
      expect(expandToolPath(`/mnt/${d}/work/proj/a`)).toBe(`${D}:\\work\\proj\\a`);
      expect(expandToolPath(`/cygdrive/${d}/work/proj/a`)).toBe(`${D}:\\work\\proj\\a`);
    });

    it("expandToolPath maps a bare drive segment to the drive root and ignores letter case", () => {
      expect(expandToolPath(`/${d}`)).toBe(`${D}:\\`);
      expect(expandToolPath(`/${d}/`)).toBe(`${D}:\\`);
      expect(expandToolPath(`/${D}/x`)).toBe(`${D}:\\x`);
    });

    it("expandToolPath keeps a leading @ and converts nothing after it", () => {
      expect(expandToolPath(`@/${d}/work/proj/a`)).toBe(`@/${d}/work/proj/a`);
    });

    it("expandToolPath leaves UNC, backslash-bearing and multi-letter first-segment paths unchanged", () => {
      expect(expandToolPath("//server/share/a")).toBe("//server/share/a");
      expect(expandToolPath(`/${d}\\work\\a`)).toBe(`/${d}\\work\\a`);
      expect(expandToolPath("/foo/bar")).toBe("/foo/bar");
    });

    it("isPathAllowed allows a shell-form path that the tool resolves inside the root", () => {
      expect(isPathAllowed(`/${d}/work/proj/a`, WORK, [WORK])).toBe(true);
      expect(isPathAllowed(`/mnt/${d}/work/proj/a`, WORK, [WORK])).toBe(true);
      expect(isPathAllowed(`/cygdrive/${d}/work/proj/a`, WORK, [WORK])).toBe(true);
      expect(isPathAllowed(`@/${d}/work/proj/a`, WORK, [WORK])).toBe(true);
    });

    it("isPathAllowed blocks a shell-form path that the tool resolves onto another drive", () => {
      expect(isPathAllowed(`/${other}/proj/a`, SHADOW, [SHADOW])).toBe(false);
      expect(isPathAllowed(`/mnt/${other}/proj/a`, SHADOW, [SHADOW])).toBe(false);
      expect(isPathAllowed(`/cygdrive/${other}/proj/a`, SHADOW, [SHADOW])).toBe(false);
    });

    it("tool_call lets a read of a shell-form path inside the workspace through", async () => {
      const h = singleRootHandlers(WORK);
      const res = await h.tool_call(
        { toolName: "read", input: { path: `/${d}/work/proj/a.ts` } },
        { cwd: WORK },
      );
      expect(res).toBeUndefined();
    });

    it("tool_call blocks a write whose shell-form path lands on another drive", async () => {
      const h = singleRootHandlers(SHADOW);
      const res = await h.tool_call(
        { toolName: "write", input: { path: `/${other}/proj/secret.txt` } },
        { cwd: SHADOW },
      );
      expect(res?.block).toBe(true);
    });

    it("resolveConfiguredShellPath converts a shell-form pi.shellPath and keeps a Windows path", () => {
      expect(resolveConfiguredShellPath(cfg("/c/Program Files/Git/bin/bash.exe"))).toBe(
        "C:\\Program Files\\Git\\bin\\bash.exe",
      );
      expect(resolveConfiguredShellPath(cfg("/mnt/c/Windows/System32/bash.exe"))).toBe(
        "C:\\Windows\\System32\\bash.exe",
      );
      expect(resolveConfiguredShellPath(cfg("C:\\Program Files\\Git\\bin\\bash.exe"))).toBe(
        "C:\\Program Files\\Git\\bin\\bash.exe",
      );
    });

    it("the powershell review gets a path check that reads a shell-form path the way PowerShell does", async () => {
      const NESTED = path.join(R0, d, "work", "proj");
      const h = singleRootHandlers(WORK, { "workspaceSandbox.shellReview": true });
      shellReviewMock.__state.lastCall = null;
      await h.tool_call(
        { toolName: "powershell", input: { command: `Get-Content /${d}/work/proj/a` } },
        { cwd: WORK },
      );
      const call = shellReviewMock.__state.lastCall as (typeof shellReviewMock.__state)["lastCall"];
      expect(call?.dialect).toBe("powershell");
      const check = call!.isPathAllowed;
      const opensOutside =
        "PowerShell opens /<d>/work/proj/a as \\<d>\\work\\proj\\a on the current drive, outside the workspace";
      expect(check(`/${d}/work/proj/a`, WORK, [WORK]), opensOutside).toBe(false);
      expect(check(`/mnt/${d}/work/proj/a`, WORK, [WORK]), opensOutside).toBe(false);
      expect(check(`/cygdrive/${d}/work/proj/a`, WORK, [WORK]), opensOutside).toBe(false);
      expect(
        check(`/${d}/work/proj/a`, NESTED, [NESTED]),
        "PowerShell opens /<d>/work/proj/a inside a workspace at \\<d>\\work\\proj on the current drive",
      ).toBe(true);
    });

    it("the shell review keeps the drive conversion in its path check", async () => {
      codingAgentMock.__setShell("C:\\Program Files\\Git\\bin\\bash.exe");
      const h = singleRootHandlers(WORK, { "workspaceSandbox.shellReview": true });
      shellReviewMock.__state.lastCall = null;
      await h.tool_call(
        { toolName: "bash", input: { command: `cat /${d}/work/proj/a` } },
        { cwd: WORK },
      );
      const call = shellReviewMock.__state.lastCall as (typeof shellReviewMock.__state)["lastCall"];
      expect(call?.dialect).toBe("bash");
      expect(call!.isPathAllowed(`/${d}/work/proj/a`, WORK, [WORK])).toBe(true);
    });

    function multiRootHandlers() {
      vscodeMock.__setWorkspace([
        { name: "proj", uri: { fsPath: WORK } },
        { name: "other", uri: { fsPath: path.join(R0, "work", "other") } },
      ]);
      const handlers: Record<string, any> = {};
      workspaceSandboxExtension({
        on: (evt: string, hh: any) => {
          handlers[evt] = hh;
        },
      } as any);
      return handlers;
    }

    it("resolveSearchDir reads a shell-form search dir the way the file tools do", () => {
      expect(resolveSearchDir({ path: `/${d}/work/sub` }, WORK)).toBe(`${D}:\\work\\sub`);
      expect(resolveSearchDir({ path: `/mnt/${d}/work/sub` }, WORK)).toBe(`${D}:\\work\\sub`);
      expect(resolveSearchDir({ path: `/cygdrive/${d}/work/sub` }, WORK)).toBe(`${D}:\\work\\sub`);
    });

    it("resolveSearchDir lands on the directory expandToolPath names for the same path", () => {
      const inputs = [
        `/${d}/work/sub`,
        `@/${d}/work/sub`,
        `/${other}/proj/sub`,
        "sub",
        `${D}:\\work\\sub`,
      ];
      for (const p of inputs) {
        expect(resolveSearchDir({ path: p }, WORK), p).toBe(path.resolve(WORK, expandToolPath(p)));
      }
    });

    it("tool_result gives a grep match under a shell-form search dir the absolute path it really has", async () => {
      const h = multiRootHandlers();
      const res = await h.tool_result(
        {
          toolName: "grep",
          isError: false,
          input: { path: `/${d}/work/proj/sub` },
          content: [{ type: "text", text: "a.ts:5: hit" }],
        },
        { cwd: WORK },
      );
      expect(res.content[0].text).toBe(`${D}:/work/proj/sub/a.ts:5: hit`);
    });

    it("tool_result gives find results under a shell-form search dir the absolute paths they really have", async () => {
      const h = multiRootHandlers();
      const res = await h.tool_result(
        {
          toolName: "find",
          isError: false,
          input: { path: `/${d}/work/proj/sub` },
          content: [{ type: "text", text: "x.ts\ndeep/" }],
        },
        { cwd: WORK },
      );
      expect(res.content[0].text).toBe(`${D}:/work/proj/sub/x.ts\n${D}:/work/proj/sub/deep/`);
    });

    const EXTRA = path.join(R0, "extra", "dir");
    type SandboxLastCall = (typeof shellReviewMock.__state)["lastCall"];

    it.each([`/${d}/extra/dir`, `/mnt/${d}/extra/dir`, `/cygdrive/${d}/extra/dir`])(
      "an allowedPaths entry written as %s allows the directory the file tools open for that path",
      async (entry) => {
        const h = singleRootHandlers(WORK, { "workspaceSandbox.allowedPaths": [entry] });
        const read = (filePath: string) =>
          h.tool_call({ toolName: "read", input: { path: filePath } }, { cwd: WORK });
        expect(
          await read(`/${d}/extra/dir/a.ts`),
          "shell-form path inside the entry",
        ).toBeUndefined();
        expect(
          await read(path.join(EXTRA, "a.ts")),
          "drive-letter path inside the entry",
        ).toBeUndefined();
        expect(
          (await read(`/${d}/extra/dirx/a.ts`))?.block,
          "sibling that shares the entry's name prefix",
        ).toBe(true);
        expect((await read(`/${d}/extra/a.ts`))?.block, "parent of the entry").toBe(true);
      },
    );

    it("an allowedPaths entry in drive-letter form or with ~ is read as before", async () => {
      const h = singleRootHandlers(WORK, {
        "workspaceSandbox.allowedPaths": [EXTRA, "~/pi-extra"],
      });
      const read = (filePath: string) =>
        h.tool_call({ toolName: "read", input: { path: filePath } }, { cwd: WORK });
      expect(await read(path.join(EXTRA, "a.ts"))).toBeUndefined();
      expect(await read(path.join(os.homedir(), "pi-extra", "a.ts"))).toBeUndefined();
      expect((await read(path.join(R0, "extra", "other", "a.ts")))?.block).toBe(true);
    });

    it("the allowed roots shown to the model list the converted entry, not the unconverted one", async () => {
      const h = singleRootHandlers(WORK, { "workspaceSandbox.allowedPaths": [`/${d}/extra/dir`] });
      const res = await h.before_agent_start({ messageType: "user", systemPrompt: "base" });
      expect(res.systemPrompt).toContain(`  ${D}:/extra/dir`);
      expect(res.systemPrompt).not.toContain(`${D}:/${d}/extra/dir`);
    });

    it("the shell review gets the converted entry among its allowed roots", async () => {
      codingAgentMock.__setShell("C:\\Program Files\\Git\\bin\\bash.exe");
      const h = singleRootHandlers(WORK, {
        "workspaceSandbox.shellReview": true,
        "workspaceSandbox.allowedPaths": [`/${d}/extra/dir`],
      });
      shellReviewMock.__state.lastCall = null;
      await h.tool_call(
        { toolName: "bash", input: { command: `cat /${d}/extra/dir/a` } },
        { cwd: WORK },
      );
      const call = shellReviewMock.__state.lastCall as SandboxLastCall;
      expect(call?.dialect).toBe("bash");
      expect(call!.allowedRoots).toContain(EXTRA);
      expect(call!.allowedRoots).not.toContain(path.resolve(`/${d}/extra/dir`));
    });

    it("the powershell review gets the same roots array and still reads the command's own paths as PowerShell does", async () => {
      codingAgentMock.__setShell("C:\\Program Files\\Git\\bin\\bash.exe");
      const h = singleRootHandlers(WORK, {
        "workspaceSandbox.shellReview": true,
        "workspaceSandbox.allowedPaths": [`/${d}/extra/dir`],
      });
      shellReviewMock.__state.lastCall = null;
      await h.tool_call({ toolName: "bash", input: { command: "ls" } }, { cwd: WORK });
      const bashCall = shellReviewMock.__state.lastCall as SandboxLastCall;
      await h.tool_call(
        { toolName: "powershell", input: { command: "Get-Content x" } },
        { cwd: WORK },
      );
      const call = shellReviewMock.__state.lastCall as SandboxLastCall;
      expect(call?.dialect).toBe("powershell");
      expect(
        call!.allowedRoots,
        "the roots shown to the model and enforced by every check are one array",
      ).toBe(bashCall!.allowedRoots);
      expect(call!.allowedRoots).toContain(EXTRA);
      const check = call!.isPathAllowed;
      expect(
        check(`/${d}/extra/dir/a`, WORK, call!.allowedRoots),
        "PowerShell opens /<d>/extra/dir/a as \\<d>\\extra\\dir\\a on the current drive, outside the entry",
      ).toBe(false);
      expect(check(path.join(EXTRA, "a"), WORK, call!.allowedRoots)).toBe(true);
    });
  },
);

describe("bundledToolingRoots — pi-studio install dir allowlisted", () => {
  const EXT_DIR = path.join(
    DRIVE_ROOT,
    "Users",
    "1",
    ".vscode-oss",
    "extensions",
    "gigamori.pi-studio-0.1.0",
  );

  it("includes the extension install dir from the VS Code extension record", () => {
    vscodeMock.__setExtension({ extensionUri: { fsPath: EXT_DIR } });
    const roots = bundledToolingRoots();
    expect(roots).toContain(EXT_DIR);
    const binPath = path.join(
      EXT_DIR,
      "dist",
      "node_modules",
      "@gigamori/pi-llm-wiki",
      "bin",
      "llmwiki",
    );
    expect(isPathAllowed(binPath, BBB, [...allowedRoots, ...roots])).toBe(true);
    vscodeMock.__setExtension(undefined);
  });

  it("degrades cleanly when the extension record is absent (no throw)", () => {
    vscodeMock.__setExtension(undefined);
    expect(() => bundledToolingRoots()).not.toThrow();
  });
});

describe("MSYS mount fetch is lazy and memoized (M1)", () => {
  const SOLO = path.join(DRIVE_ROOT, "ws", "solo");

  function sandboxHandlers(): Record<string, any> {
    vscodeMock.__setWorkspace([{ name: "solo", uri: { fsPath: SOLO } }], {
      "workspaceSandbox.shellReview": true,
    });
    codingAgentMock.__setShell("C:\\Program Files\\Git\\bin\\bash.exe");
    const handlers: Record<string, any> = {};
    workspaceSandboxExtension({
      on: (evt: string, hh: any) => {
        handlers[evt] = hh;
      },
    } as any);
    return handlers;
  }

  it("does NOT spawn the mount probe at extension-factory time", () => {
    shellReviewMock.__state.fetchCalls = 0;
    sandboxHandlers();
    expect(shellReviewMock.__state.fetchCalls).toBe(0);
  });

  it.runIf(process.platform === "win32")(
    "spawns on the first bash tool_call, and only once across repeated calls",
    async () => {
      shellReviewMock.__state.fetchCalls = 0;
      const h = sandboxHandlers();
      expect(shellReviewMock.__state.fetchCalls).toBe(0);

      await h.tool_call({ toolName: "bash", input: { command: "ls" } }, { cwd: SOLO });
      expect(shellReviewMock.__state.fetchCalls).toBe(1);

      await h.tool_call({ toolName: "bash", input: { command: "pwd" } }, { cwd: SOLO });
      expect(shellReviewMock.__state.fetchCalls).toBe(1);
    },
  );

  it("a file tool alone never triggers the probe (bash-only concern)", async () => {
    shellReviewMock.__state.fetchCalls = 0;
    const h = sandboxHandlers();
    await h.tool_call(
      { toolName: "read", input: { path: path.join(SOLO, "a.ts") } },
      { cwd: SOLO },
    );
    expect(shellReviewMock.__state.fetchCalls).toBe(0);
  });

  it("passes allowedRoots and bundledRoots to reviewShellCommand in the right slots (no transposition)", async () => {
    const EXT_DIR = path.join(DRIVE_ROOT, "ext", "gigamori.pi-studio-0.1.0");
    vscodeMock.__setExtension({ extensionUri: { fsPath: EXT_DIR } });
    try {
      shellReviewMock.__state.lastCall = null;
      const h = sandboxHandlers();
      await h.tool_call({ toolName: "bash", input: { command: "ls" } }, { cwd: SOLO });

      const call: {
        allowedRoots: string[];
        bundledRoots: string[];
        dialect: string;
        hasMountInfoPromise: boolean;
      } | null = shellReviewMock.__state.lastCall;
      expect(call).not.toBeNull();
      expect(call!.allowedRoots).toContain(SOLO);
      expect(call!.bundledRoots).toContain(EXT_DIR);
      expect(
        call!.bundledRoots,
        "allowedRoots and bundledRoots are both string[], so a swap compiles silently and would widen the bundled-tooling exemption to every workspace path",
      ).not.toContain(SOLO);
    } finally {
      vscodeMock.__setExtension(undefined);
    }
  });
});

describe("reviewShellCommand receives the calling tool's shell dialect (M1)", () => {
  const SOLO = path.join(DRIVE_ROOT, "ws", "solo");

  type LastReviewCall = {
    command: string;
    allowedRoots: string[];
    bundledRoots: string[];
    dialect: string;
    hasMountInfoPromise: boolean;
  };

  function sandboxHandlers(): Record<string, any> {
    vscodeMock.__setWorkspace([{ name: "solo", uri: { fsPath: SOLO } }], {
      "workspaceSandbox.shellReview": true,
    });
    codingAgentMock.__setShell("C:\\Program Files\\Git\\bin\\bash.exe");
    const handlers: Record<string, any> = {};
    workspaceSandboxExtension({
      on: (evt: string, hh: any) => {
        handlers[evt] = hh;
      },
    } as any);
    return handlers;
  }

  it("a powershell tool_call reaches reviewShellCommand with dialect powershell and no mountInfoPromise", async () => {
    shellReviewMock.__state.lastCall = null;
    const h = sandboxHandlers();
    await h.tool_call(
      { toolName: "powershell", input: { command: "Get-ChildItem ." } },
      { cwd: SOLO },
    );
    const call: LastReviewCall | null = shellReviewMock.__state.lastCall;
    expect(call).not.toBeNull();
    expect(call!.dialect).toBe("powershell");
    expect(call!.hasMountInfoPromise).toBe(false);
  });

  it.runIf(process.platform === "win32")(
    "a bash tool_call reaches reviewShellCommand with dialect bash and a defined mountInfoPromise",
    async () => {
      shellReviewMock.__state.lastCall = null;
      const h = sandboxHandlers();
      await h.tool_call({ toolName: "bash", input: { command: "ls" } }, { cwd: SOLO });
      const call: LastReviewCall | null = shellReviewMock.__state.lastCall;
      expect(call).not.toBeNull();
      expect(call!.dialect).toBe("bash");
      expect(call!.hasMountInfoPromise).toBe(true);
    },
  );

  it("a session that only issues powershell calls never spawns the MSYS probe", async () => {
    shellReviewMock.__state.fetchCalls = 0;
    const h = sandboxHandlers();
    await h.tool_call(
      { toolName: "powershell", input: { command: "Get-ChildItem ." } },
      { cwd: SOLO },
    );
    await h.tool_call(
      { toolName: "powershell", input: { command: "Remove-Item x" } },
      { cwd: SOLO },
    );
    expect(shellReviewMock.__state.fetchCalls).toBe(0);
  });
});

describe("the Git Checkpoint bridge reaches reviewShellCommand only for the bash dialect", () => {
  const SOLO = path.join(DRIVE_ROOT, "ws", "solo");
  const bridge = { outlook: vi.fn(), ensure: vi.fn() };

  async function run(toolName: string, options: Record<string, unknown> | undefined) {
    vscodeMock.__setWorkspace([{ name: "solo", uri: { fsPath: SOLO } }], {
      "workspaceSandbox.shellReview": true,
    });
    codingAgentMock.__setShell("C:\\Program Files\\Git\\bin\\bash.exe");
    const handlers: Record<string, any> = {};
    createWorkspaceSandboxExtension(options as never)({
      on: (evt: string, hh: any) => {
        handlers[evt] = hh;
      },
    } as any);
    shellReviewMock.__state.lastCall = null;
    await handlers.tool_call({ toolName, input: { command: "git reset --hard" } }, { cwd: SOLO });
    return shellReviewMock.__state.lastCall as unknown as { checkpoint?: unknown } | null;
  }

  afterEach(() => {
    vscodeMock.__setWorkspace(undefined);
  });

  it("a bash tool_call passes the bridge of the options", async () => {
    const call = await run("bash", { checkpoint: bridge });
    expect(call).not.toBeNull();
    expect(call!.checkpoint).toBe(bridge);
  });

  it("a powershell tool_call gets no bridge even when the options carry one", async () => {
    const call = await run("powershell", { checkpoint: bridge });
    expect(call).not.toBeNull();
    expect(call!.checkpoint).toBeUndefined();
  });

  it("without a bridge in the options (child sessions) the review gets none", async () => {
    const call = await run("bash", { checkpoint: undefined });
    expect(call).not.toBeNull();
    expect(call!.checkpoint).toBeUndefined();
  });

  it("the default extension (no options) passes no bridge", async () => {
    const call = await run("bash", undefined);
    expect(call).not.toBeNull();
    expect(call!.checkpoint).toBeUndefined();
  });
});

describe("the shell review judges the command with the prefix the bash tool puts before it", () => {
  const SOLO = path.join(DRIVE_ROOT, "ws", "solo");
  const ctx = { cwd: SOLO, sessionManager: { getSessionId: () => "s1" } };

  const reviewedCommand = () => shellReviewMock.__state.lastCall?.command;

  function sandboxHandlers(getSettings: () => unknown, shellReview = true): Record<string, any> {
    vscodeMock.__setWorkspace([{ name: "solo", uri: { fsPath: SOLO } }], {
      "workspaceSandbox.shellReview": shellReview,
    });
    codingAgentMock.__setShell("C:\\Program Files\\Git\\bin\\bash.exe");
    const handlers: Record<string, any> = {};
    workspaceSandboxExtension({
      on: (evt: string, hh: any) => {
        handlers[evt] = hh;
      },
      getSettings,
    } as any);
    return handlers;
  }

  afterEach(() => {
    vscodeMock.__setWorkspace(undefined);
  });

  it("hands the review the prefix and the command joined as the bash tool runs them", async () => {
    shellReviewMock.__state.lastCall = null;
    const h = sandboxHandlers(() => ({ shellCommandPrefix: "source ~/.bash_aliases" }));
    await h.tool_call({ toolName: "bash", input: { command: "ls" } }, ctx);
    expect(reviewedCommand()).toBe("source ~/.bash_aliases\nls");
  });

  it("hands a powershell command to the review without the prefix", async () => {
    shellReviewMock.__state.lastCall = null;
    const h = sandboxHandlers(() => ({ shellCommandPrefix: "source ~/.bash_aliases" }));
    await h.tool_call({ toolName: "powershell", input: { command: "Get-ChildItem ." } }, ctx);
    expect(reviewedCommand()).toBe("Get-ChildItem .");
  });

  it("hands the command alone when no prefix is set", async () => {
    shellReviewMock.__state.lastCall = null;
    const h = sandboxHandlers(() => ({}));
    await h.tool_call({ toolName: "bash", input: { command: "ls" } }, ctx);
    expect(reviewedCommand()).toBe("ls");
  });

  it("does not read the settings when the shell review is off", async () => {
    shellReviewMock.__state.lastCall = null;
    const getSettings = vi.fn(() => ({ shellCommandPrefix: "source ~/.bash_aliases" }));
    const h = sandboxHandlers(getSettings, false);
    await h.tool_call({ toolName: "bash", input: { command: "ls" } }, ctx);
    expect(getSettings).not.toHaveBeenCalled();
    expect(shellReviewMock.__state.lastCall).toBeNull();
  });
});

describe("the path check handed to the shell review reads Unicode spaces as the shell does", () => {
  const NBSP = String.fromCharCode(0x00a0);
  const BASE = path.join(os.tmpdir(), "shell-space-check");
  const ROOT_ASCII = path.join(BASE, "root a b");
  const ROOT_NBSP = path.join(BASE, `root a${NBSP}b`);
  const OUTSIDE_NBSP = path.join(ROOT_NBSP, "outside", "f.txt");
  const INSIDE_ASCII = path.join(ROOT_ASCII, "inside", "f.txt");
  const FAR_AWAY = path.join(BASE, "elsewhere", "f.txt");

  type ShellCheck = (filePath: string, cwd: string, allowedRoots: string[]) => boolean;

  async function openSandbox(toolName: "bash" | "powershell") {
    vscodeMock.__setWorkspace([{ name: "ws", uri: { fsPath: ROOT_ASCII } }], {
      "workspaceSandbox.shellReview": true,
    });
    codingAgentMock.__setShell("C:\\Program Files\\Git\\bin\\bash.exe");
    const handlers: Record<string, any> = {};
    workspaceSandboxExtension({
      on: (evt: string, hh: any) => {
        handlers[evt] = hh;
      },
    } as any);
    shellReviewMock.__state.lastCall = null;
    await handlers.tool_call({ toolName, input: { command: "ls" } }, { cwd: ROOT_ASCII });
    const call = shellReviewMock.__state.lastCall as (typeof shellReviewMock.__state)["lastCall"];
    return { check: call!.isPathAllowed as ShellCheck, handlers };
  }

  afterEach(() => {
    vscodeMock.__setWorkspace(undefined);
  });

  it("expandToolPath keeps Unicode spaces", () => {
    expect(expandToolPath(`a${NBSP}b`)).toBe(`a${NBSP}b`);
  });

  it.each(["bash", "powershell"] as const)(
    "the %s review refuses a sibling directory that differs from the root only by a Unicode space",
    async (toolName) => {
      const { check } = await openSandbox(toolName);
      expect(
        check(OUTSIDE_NBSP, ROOT_ASCII, [ROOT_ASCII]),
        "the shell opens the no-break-space directory as written, which is not the root",
      ).toBe(false);
    },
  );

  it.each(["bash", "powershell"] as const)(
    "the %s review keeps allowing paths inside the root and refusing paths far outside it",
    async (toolName) => {
      const { check } = await openSandbox(toolName);
      expect(check(INSIDE_ASCII, ROOT_ASCII, [ROOT_ASCII])).toBe(true);
      expect(check(path.join("inside", "f.txt"), ROOT_ASCII, [ROOT_ASCII])).toBe(true);
      expect(check(ROOT_ASCII, ROOT_ASCII, [ROOT_ASCII])).toBe(true);
      expect(check(FAR_AWAY, ROOT_ASCII, [ROOT_ASCII])).toBe(false);
      expect(
        check(path.join(ROOT_ASCII, "..", "elsewhere", "f.txt"), ROOT_ASCII, [ROOT_ASCII]),
      ).toBe(false);
      expect(
        check(`@${FAR_AWAY}`, ROOT_ASCII, [ROOT_ASCII]),
        "the shell opens a name that starts with @ under the working directory",
      ).toBe(true);
    },
  );

  it.each(["bash", "powershell"] as const)(
    "the %s review allows a path in a root whose own name holds the Unicode space",
    async (toolName) => {
      const { check } = await openSandbox(toolName);
      expect(
        check(path.join(ROOT_NBSP, "inside", "f.txt"), ROOT_NBSP, [ROOT_NBSP]),
        "the shell opens the path as written, which is inside the root",
      ).toBe(true);
    },
  );

  describe("the file tools judge the path the tool opens", () => {
    function present(...files: string[]): () => void {
      for (const file of files) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, "x");
      }
      return () => fs.rmSync(BASE, { recursive: true, force: true });
    }

    it("read opens the converted name inside the root when the name as written is absent", async () => {
      const cleanup = present(path.join(ROOT_ASCII, "outside", "f.txt"));
      try {
        const { handlers } = await openSandbox("bash");
        const res = await handlers.tool_call(
          { toolName: "read", input: { path: OUTSIDE_NBSP } },
          { cwd: ROOT_ASCII },
        );
        expect(res, "the read tool opens the directory inside the root").toBeUndefined();
      } finally {
        cleanup();
      }
    });

    it("read opens the name as written when it is present, outside the root", async () => {
      const cleanup = present(OUTSIDE_NBSP, path.join(ROOT_ASCII, "outside", "f.txt"));
      try {
        const { handlers } = await openSandbox("bash");
        const res = await handlers.tool_call(
          { toolName: "read", input: { path: OUTSIDE_NBSP } },
          { cwd: ROOT_ASCII },
        );
        expect(res?.block).toBe(true);
      } finally {
        cleanup();
      }
    });

    it("write creates the name as written, outside the root, even when the converted name exists", async () => {
      const cleanup = present(path.join(ROOT_ASCII, "outside", "f.txt"));
      try {
        const { handlers } = await openSandbox("bash");
        const res = await handlers.tool_call(
          { toolName: "write", input: { path: OUTSIDE_NBSP, content: "x" } },
          { cwd: ROOT_ASCII },
        );
        expect(res?.block).toBe(true);
      } finally {
        cleanup();
      }
    });

    it("a path far outside the root is blocked", async () => {
      const { handlers } = await openSandbox("bash");
      const blocked = await handlers.tool_call(
        { toolName: "read", input: { path: FAR_AWAY } },
        { cwd: ROOT_ASCII },
      );
      expect(blocked?.block).toBe(true);
    });

    it("a name that starts with @ is a name under the working directory", async () => {
      const { handlers } = await openSandbox("bash");
      const res = await handlers.tool_call(
        { toolName: "write", input: { path: "@new.md", content: "x" } },
        { cwd: ROOT_ASCII },
      );
      expect(res).toBeUndefined();
      const underCwd = await handlers.tool_call(
        { toolName: "write", input: { path: `@${FAR_AWAY}`, content: "x" } },
        { cwd: ROOT_ASCII },
      );
      expect(underCwd).toBeUndefined();
    });
  });
});

describe("workspaceSandboxExtension — calls a tool makes through ctx.executeTool", () => {
  const TMP = path.join(DRIVE_ROOT, "home", "doc", "public", "tmp");
  const SECOND = path.join(TMP, "mr-second");
  const topLevel = { toolCallId: "call-5" };
  const nested = { toolCallId: "call-5/1", parentToolCallId: "call-5" };

  function handlersFor(folders: unknown[], config: Record<string, unknown> = {}) {
    vscodeMock.__setWorkspace(folders, config);
    const handlers: Record<string, any> = {};
    workspaceSandboxExtension({
      on: (evt: string, hh: any) => {
        handlers[evt] = hh;
      },
    } as any);
    return handlers;
  }

  const multiRoot = [
    { name: "tmp", uri: { fsPath: TMP } },
    { name: "mr-second", uri: { fsPath: SECOND } },
  ];

  it("rewrites a relative file path to the same absolute path and allows it", async () => {
    const h = handlersFor(multiRoot);
    const inputs = [topLevel, nested].map((ids) => {
      const input = { path: "tmp/b.txt" };
      return { ids, input };
    });
    for (const { ids, input } of inputs) {
      expect(
        await h.tool_call({ type: "tool_call", toolName: "write", input, ...ids }, { cwd: SECOND }),
      ).toBeUndefined();
    }
    expect(inputs.map((i) => i.input.path)).toEqual([
      path.join(TMP, "b.txt"),
      path.join(TMP, "b.txt"),
    ]);
  });

  it("blocks a path outside the workspace roots with the same reason", async () => {
    const h = handlersFor(multiRoot);
    const results = [];
    for (const ids of [topLevel, nested]) {
      results.push(
        await h.tool_call(
          {
            type: "tool_call",
            toolName: "write",
            input: { path: "../../../../../../escape.txt" },
            ...ids,
          },
          { cwd: SECOND },
        ),
      );
    }
    expect(results[0]).toMatchObject({ block: true });
    expect(results[1]).toEqual(results[0]);
  });

  it("gives grep output the same absolute paths", async () => {
    const h = handlersFor(multiRoot);
    const event = {
      type: "tool_result",
      toolName: "grep",
      isError: false,
      input: { path: TMP },
      content: [{ type: "text", text: "a.ts:5: hit" }],
    };
    const top = await h.tool_result({ ...event, ...topLevel }, { cwd: SECOND });
    expect(top.content[0].text).not.toBe("a.ts:5: hit");
    expect(top.content[0].text).toContain("a.ts:5: hit");
    expect(await h.tool_result({ ...event, ...nested }, { cwd: SECOND })).toEqual(top);
  });

  it("hands a shell command to the path review the same way", async () => {
    const h = handlersFor(multiRoot, { "workspaceSandbox.shellReview": true });
    const calls = [];
    for (const ids of [topLevel, nested]) {
      shellReviewMock.__state.lastCall = null;
      await h.tool_call(
        { type: "tool_call", toolName: "bash", input: { command: "cat a" }, ...ids },
        { cwd: SECOND },
      );
      const call = shellReviewMock.__state.lastCall as unknown as {
        allowedRoots: string[];
        dialect: string;
      } | null;
      calls.push(call && { allowedRoots: call.allowedRoots, dialect: call.dialect });
    }
    expect(calls[0]).toMatchObject({ dialect: "bash" });
    expect(calls[1]).toEqual(calls[0]);
    shellReviewMock.__state.lastCall = null;
    await h.tool_call(
      { type: "tool_call", toolName: "read", input: { path: "tmp/a" }, ...nested },
      { cwd: SECOND },
    );
    expect(shellReviewMock.__state.lastCall).toBeNull();
  });
});

describe("workspaceSandboxExtension input handler — root mentions (multi-root)", () => {
  const TMP = path.join(DRIVE_ROOT, "home", "doc", "public", "tmp");
  const SECOND = path.join(TMP, "mr-second");
  const abs = (root: string, rest: string) => path.join(root, rest).replace(/\\/g, "/");

  function inputHandler(folders: unknown[]) {
    vscodeMock.__setWorkspace(folders);
    const handlers: Record<string, any> = {};
    workspaceSandboxExtension({
      on: (evt: string, hh: any) => {
        handlers[evt] = hh;
      },
    } as any);
    return handlers.input as (event: any, ctx: any) => Promise<any>;
  }

  const multiRoot = [
    { name: "tmp", uri: { fsPath: TMP } },
    { name: "mr-second", uri: { fsPath: SECOND } },
  ];
  const answer = (ok: boolean) => vi.fn(async (_title: string, _message: string) => ok);
  const withUi = (confirm = answer(true)) => ({ hasUI: true, ui: { confirm } });

  it("rewrites an unquoted mention of a known root to its absolute path", async () => {
    const input = inputHandler(multiRoot);
    const res = await input({ text: "read @tmp/b.txt now" }, withUi());
    expect(res).toMatchObject({ action: "transform", text: `read ${abs(TMP, "b.txt")} now` });
  });

  it("rewrites a quoted mention of a known root and keeps the quotes around its spaces", async () => {
    const input = inputHandler(multiRoot);
    const res = await input({ text: 'read @"tmp/my notes.md" now' }, withUi());
    expect(res).toMatchObject({
      action: "transform",
      text: `read "${abs(TMP, "my notes.md")}" now`,
    });
  });

  it("rewrites a quoted mention with sub-folders and several mentions in one message", async () => {
    const input = inputHandler(multiRoot);
    const res = await input(
      { text: '@"mr-second/a dir/x y.md" and @"tmp/z.md" and @tmp/q.md' },
      withUi(),
    );
    expect(res.text).toBe(
      `"${abs(SECOND, "a dir/x y.md")}" and "${abs(TMP, "z.md")}" and ${abs(TMP, "q.md")}`,
    );
  });

  it("leaves a quoted mention of an unknown root as typed and asks before sending it", async () => {
    const confirm = answer(true);
    const input = inputHandler(multiRoot);
    const res = await input({ text: 'read @"nope/my notes.md"' }, withUi(confirm));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(String(confirm.mock.calls[0]![1])).toContain("nope");
    expect(res).toBeUndefined();
  });

  it("drops the message when the unknown quoted root is not confirmed", async () => {
    const input = inputHandler(multiRoot);
    const res = await input({ text: 'read @"nope/my notes.md"' }, withUi(answer(false)));
    expect(res).toEqual({ action: "handled" });
  });

  it("does not touch a quoted mention in a single-root workspace", async () => {
    const input = inputHandler([{ name: "tmp", uri: { fsPath: TMP } }]);
    expect(await input({ text: 'read @"tmp/my notes.md"' }, withUi())).toBeUndefined();
  });

  it("rewrites a quoted path of a known root that has no @", async () => {
    const input = inputHandler(multiRoot);
    const res = await input({ text: 'read "tmp/my notes.md" now' }, withUi());
    expect(res).toMatchObject({
      action: "transform",
      text: `read "${abs(TMP, "my notes.md")}" now`,
    });
  });

  it("rewrites several quoted paths without @ in one message, mixed with an unquoted one", async () => {
    const input = inputHandler(multiRoot);
    const res = await input(
      { text: '"mr-second/a dir/x y.md" and "tmp/z.md" and tmp/q.md' },
      withUi(),
    );
    expect(res.text).toBe(
      `"${abs(SECOND, "a dir/x y.md")}" and "${abs(TMP, "z.md")}" and ${abs(TMP, "q.md")}`,
    );
  });

  it("leaves a quoted path without @ of an unknown root alone and does not ask", async () => {
    const confirm = answer(true);
    const input = inputHandler(multiRoot);
    const res = await input({ text: 'read "nope/my notes.md"' }, withUi(confirm));
    expect(confirm).not.toHaveBeenCalled();
    expect(res).toBeUndefined();
  });

  it("returns a line with an unclosed quote unchanged, without backtracking over its slashes", async () => {
    const input = inputHandler(multiRoot);
    const text = `see "src${"/a".repeat(28)} and more`;
    const started = Date.now();
    const res = await input({ text }, withUi());
    expect(Date.now() - started).toBeLessThan(1000);
    expect(res).toBeUndefined();
  });

  it("does not touch a quoted path without @ in a single-root workspace", async () => {
    const input = inputHandler([{ name: "tmp", uri: { fsPath: TMP } }]);
    expect(await input({ text: 'read "tmp/my notes.md"' }, withUi())).toBeUndefined();
  });
});
