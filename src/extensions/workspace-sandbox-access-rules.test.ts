import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";

vi.mock("vscode", () => {
  const state: { folders: unknown; config: Record<string, unknown> } = {
    folders: undefined,
    config: {},
  };
  return {
    workspace: {
      get workspaceFolders() {
        return state.folders;
      },
      getConfiguration: () => ({
        get: (k: string, d?: unknown) => (k in state.config ? state.config[k] : d),
      }),
    },
    extensions: { getExtension: () => undefined },
    __setWorkspace: (folders: unknown, config: Record<string, unknown> = {}) => {
      state.folders = folders;
      state.config = config;
    },
  };
});
vi.mock("@earendil-works/pi-coding-agent", () => ({
  getAgentDir: () => path.join(tmpdir(), "sandbox-access-rules-agent"),
  getShellConfig: () => ({ shell: "bash", args: ["-c"] }),
}));

const {
  createWorkspaceSandboxExtension,
  grepLinePathCandidates,
  dropNoAccessGrepLines,
  dropNoAccessFindLines,
  accessFilterNote,
  fileToolAccessVerdict,
  requiredFileToolAccess,
} = await import("./workspace-sandbox.ts");
const { compileAccessRoot } = await import("./access-rules.ts");
import type { AccessRuleFile, CompiledAccessRoot } from "./access-rules.ts";

const vscodeMock = (await import("vscode")) as unknown as {
  __setWorkspace: (folders: unknown, config?: Record<string, unknown>) => void;
};

let base: string;
let ws: string;
let second: string;

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "sandbox-access-unit-")));
  ws = path.join(base, "ws");
  second = path.join(base, "second");
  for (const dir of [ws, second]) mkdirSync(dir, { recursive: true });
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

function compiled(root: string, file: AccessRuleFile | undefined): CompiledAccessRoot {
  const result = compileAccessRoot(root, file);
  if (!result.ok) throw new Error(result.reason);
  return result.root;
}

const RULES: AccessRuleFile = {
  version: 1,
  scratchDir: "tmp",
  rules: [
    { path: "secret", access: "none" },
    { path: "docs", access: "read" },
  ],
};

type Handlers = Record<string, (event: any, ctx: any) => Promise<any>>;

function handlers(
  folders: string[],
  reader: (() => readonly CompiledAccessRoot[]) | undefined,
): Handlers {
  vscodeMock.__setWorkspace(
    folders.map((fsPath) => ({ name: path.basename(fsPath), uri: { fsPath } })),
  );
  const result: Handlers = {};
  createWorkspaceSandboxExtension({ accessRules: reader })({
    on: (event: string, handler: any) => {
      result[event] = handler;
    },
  } as any);
  return result;
}

function grepResult(searchPath: string | undefined, text: string) {
  return {
    type: "tool_result",
    toolName: "grep",
    toolCallId: "call-1",
    isError: false,
    input: searchPath === undefined ? { pattern: "x" } : { pattern: "x", path: searchPath },
    content: [{ type: "text", text }],
  };
}

describe("requiredFileToolAccess", () => {
  it("asks write of write and edit and read of the other file tools", () => {
    expect(
      ["read", "write", "edit", "grep", "find", "ls"].map((tool) => requiredFileToolAccess(tool)),
    ).toEqual(["read", "write", "write", "read", "read", "read"]);
  });
});

describe("the file tools with no access rules", () => {
  const outputs = [
    "a.ts:1: hit\nsecret/b.ts:2: hit\n\n[100 matches limit reached. Use limit=200 for more, or refine pattern]",
    "No matches found",
  ];

  it.each([
    ["no reader", undefined],
    ["a reader with no roots", () => []],
    ["a root with no rules file", () => [compiled(ws, undefined)]],
  ])("returns grep output untouched in a single root with %s", async (_label, reader) => {
    const h = handlers([ws], reader as (() => readonly CompiledAccessRoot[]) | undefined);
    for (const text of outputs) {
      expect(await h.tool_result!(grepResult(undefined, text), { cwd: ws })).toBeUndefined();
    }
  });

  it("gives a multi-root workspace the same absolute paths as before when no root has rules", async () => {
    const withoutReader = handlers([ws, second], undefined);
    const withReader = handlers([ws, second], () => [
      compiled(ws, undefined),
      compiled(second, undefined),
    ]);
    for (const text of outputs) {
      const event = grepResult(undefined, text);
      const expected = await withoutReader.tool_result!(structuredClone(event), { cwd: ws });
      expect(await withReader.tool_result!(structuredClone(event), { cwd: ws })).toEqual(expected);
    }
  });

  it("lets every file tool through, path given or omitted, when no root has rules", async () => {
    const h = handlers([ws], () => [compiled(ws, undefined)]);
    const calls = [
      { toolName: "read", input: { path: "secret/a.txt" } },
      { toolName: "write", input: { path: "docs/a.txt" } },
      { toolName: "edit", input: { path: "docs/a.txt" } },
      { toolName: "grep", input: { pattern: "x" } },
      { toolName: "find", input: { pattern: "*" } },
      { toolName: "ls", input: {} },
    ];
    for (const call of calls) expect(await h.tool_call!(call, { cwd: ws })).toBeUndefined();
  });
});

describe("the file tools read the access rules at each call", () => {
  it("judges the next call by the rules the reader returns then", async () => {
    let roots: readonly CompiledAccessRoot[] = [compiled(ws, RULES)];
    const h = handlers([ws], () => roots);
    const call = () =>
      h.tool_call!({ toolName: "read", input: { path: "secret/a.txt" } }, { cwd: ws });
    expect(await call()).toMatchObject({ block: true });
    roots = [compiled(ws, { version: 1, rules: [] })];
    expect(await call()).toBeUndefined();
  });

  it("judges a call another tool makes the same way as a top-level call", async () => {
    const h = handlers([ws], () => [compiled(ws, RULES)]);
    const results = [];
    for (const ids of [
      { toolCallId: "call-5" },
      { toolCallId: "call-5/1", parentToolCallId: "call-5" },
    ]) {
      results.push(
        await h.tool_call!(
          { type: "tool_call", toolName: "write", input: { path: "docs/n.txt" }, ...ids },
          { cwd: ws },
        ),
      );
    }
    expect(results[0]).toMatchObject({ block: true });
    expect(results[1]).toEqual(results[0]);
  });

  it("judges an omitted path by the session cwd", async () => {
    const h = handlers([ws], () => [compiled(ws, RULES)]);
    const secretCwd = path.join(ws, "secret");
    for (const toolName of ["grep", "find", "ls"]) {
      expect(await h.tool_call!({ toolName, input: {} }, { cwd: secretCwd })).toMatchObject({
        block: true,
      });
      expect(
        await h.tool_call!({ toolName, input: { path: "" } }, { cwd: secretCwd }),
      ).toMatchObject({
        block: true,
      });
      expect(await h.tool_call!({ toolName, input: {} }, { cwd: ws })).toBeUndefined();
    }
  });
});

describe("the reason a file-tool call is blocked for", () => {
  it("names the rule, the rules file, the access needed and the scratch directory", () => {
    const verdict = fileToolAccessVerdict("write", path.join(ws, "docs", "a.md"), [
      compiled(ws, RULES),
    ]);
    const posixWs = ws.replace(/\\/g, "/");
    expect(verdict?.block).toBe(true);
    expect(verdict?.reason).toBe(
      `[access rules] write needs write access to "${posixWs}/docs/a.md", which is read-only: ` +
        `the rule "docs": "read" in ${posixWs}/.pi/access-rules.yaml. ` +
        `Write work files and temporary files under the scratch directory: ${posixWs}/tmp.`,
    );
  });

  it("says when the rules name no scratch directory", () => {
    const verdict = fileToolAccessVerdict("read", path.join(ws, "secret"), [
      compiled(ws, { version: 1, rules: [{ path: "secret", access: "none" }] }),
    ]);
    expect(verdict?.reason).toContain('which is no-access: the rule "secret": "none"');
    expect(verdict?.reason).toMatch(/The access rules name no scratch directory\.$/);
  });

  it("tells the model that the rules file is the user's to change", () => {
    const verdict = fileToolAccessVerdict("edit", path.join(ws, ".pi", "access-rules.yaml"), [
      compiled(ws, undefined),
    ]);
    expect(verdict?.reason).toContain("is read-only: it is an access rules file");
    expect(verdict?.reason).toContain("The access rules name no scratch directory.");
  });

  it.runIf(process.platform === "win32")(
    "blocks a path whose target cannot be told from its name while rules are in effect",
    () => {
      const verdict = fileToolAccessVerdict("read", `${ws}\\docs\\...\\a.txt`, [
        compiled(ws, RULES),
      ]);
      expect(verdict?.reason).toContain("is no-access: while access rules are in effect");
    },
  );

  it("leaves a call the rules allow alone", () => {
    const roots = [compiled(ws, RULES)];
    expect(fileToolAccessVerdict("read", path.join(ws, "docs", "a.md"), roots)).toBeUndefined();
    expect(fileToolAccessVerdict("write", path.join(ws, "tmp", "a.md"), roots)).toBeUndefined();
    expect(fileToolAccessVerdict("write", path.join(second, "a.md"), roots)).toBeUndefined();
  });
});

describe("grepLinePathCandidates", () => {
  it("gives every split of a grep line into a path and the rest", () => {
    expect(grepLinePathCandidates("src/a.ts:3: text")).toEqual(["src/a.ts"]);
    expect(grepLinePathCandidates("src/a.ts-3- text")).toEqual(["src/a.ts"]);
    expect(grepLinePathCandidates("dir-1- x/secret/f.txt:2: text")).toEqual([
      "dir",
      "dir-1- x/secret/f.txt",
    ]);
    expect(grepLinePathCandidates("No matches found")).toEqual([]);
  });
});

describe("dropping no-access lines from grep and find output", () => {
  const dir = path.join("C:", "ws");
  const noAccess = (p: string) => p.split(/[\\/]/).includes("secret");

  it("drops a grep line whose file is no-access and keeps the notices", () => {
    expect(
      dropNoAccessGrepLines(
        "a.ts:1: hit\nsecret/b.ts:2: hit\nsecret/b.ts-3- near\n\n[Some lines truncated to 500 chars. Use read tool to see full lines]",
        dir,
        noAccess,
      ),
    ).toEqual({
      text: "a.ts:1: hit\n\n[Some lines truncated to 500 chars. Use read tool to see full lines]",
      dropped: 2,
    });
  });

  it("drops a grep line when any split of it names a no-access file", () => {
    expect(dropNoAccessGrepLines("dir-1- x/secret/f.txt:2: text", dir, noAccess)).toEqual({
      text: "No matches found",
      dropped: 1,
    });
  });

  it("turns grep output with every line dropped into grep's own empty answer", () => {
    expect(
      dropNoAccessGrepLines("secret/b.ts:2: hit\n\n[100 matches limit reached]", dir, noAccess),
    ).toEqual({ text: "No matches found\n\n[100 matches limit reached]", dropped: 1 });
  });

  it("returns grep output with nothing to drop as it was", () => {
    const text = "a.ts:1: hit\n\n[notice]";
    expect(dropNoAccessGrepLines(text, dir, noAccess)).toEqual({ text, dropped: 0 });
  });

  it("drops find entries that are no-access, directories included, and keeps the notices", () => {
    expect(
      dropNoAccessFindLines(
        "a.txt\nsecret/\nsecret/f.txt\n[x].txt\n\n[1000 results limit reached]",
        dir,
        noAccess,
      ),
    ).toEqual({ text: "a.txt\n[x].txt\n\n[1000 results limit reached]", dropped: 2 });
  });

  it("turns find output with every entry dropped into find's own empty answer", () => {
    expect(dropNoAccessFindLines("secret/\nsecret/f.txt", dir, noAccess)).toEqual({
      text: "No files found matching pattern",
      dropped: 2,
    });
    expect(dropNoAccessFindLines("No files found matching pattern", dir, noAccess)).toEqual({
      text: "No files found matching pattern",
      dropped: 0,
    });
  });

  it("names the count in the note", () => {
    expect(accessFilterNote("grep", 1)).toBe(
      "[Access rules: 1 line under no-access paths removed]",
    );
    expect(accessFilterNote("find", 3)).toBe(
      "[Access rules: 3 entries under no-access paths removed]",
    );
  });
});

describe("the grep and find result hook with access rules", () => {
  it("drops and counts in a single root and leaves a result with nothing to drop untouched", async () => {
    const h = handlers([ws], () => [compiled(ws, RULES)]);
    const dropped = await h.tool_result!(grepResult(undefined, "a.ts:1: hit\nsecret/b.ts:2: hit"), {
      cwd: ws,
    });
    expect(dropped.content[0].text).toBe(
      "a.ts:1: hit\n\n[Access rules: 1 line under no-access paths removed]",
    );
    expect(await h.tool_result!(grepResult(undefined, "a.ts:1: hit"), { cwd: ws })).toBeUndefined();
  });

  it("leaves an error result alone", async () => {
    const h = handlers([ws, second], () => [compiled(ws, RULES)]);
    const event = { ...grepResult(undefined, "secret/b.ts:2: hit"), isError: true };
    expect(await h.tool_result!(event, { cwd: ws })).toBeUndefined();
  });
});
