import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";

const toggles = new Map<string, unknown>();
const folders = vi.hoisted(() => ({ list: [] as { fsPath: string; name: string }[] }));
vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: (key: string) => toggles.get(key) }),
    get workspaceFolders() {
      return folders.list.map((folder, index) => ({
        name: folder.name,
        index,
        uri: { fsPath: folder.fsPath },
      }));
    },
  },
  window: {
    showInformationMessage: () => undefined,
    showErrorMessage: () => undefined,
    showWarningMessage: () => undefined,
    showSaveDialog: () => Promise.resolve(undefined),
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
  },
  commands: { registerCommand: () => ({ dispose() {} }) },
  Uri: {
    joinPath: (...parts: Array<{ fsPath?: string } | string>) => ({
      fsPath: parts.map((p) => (typeof p === "string" ? p : (p.fsPath ?? ""))).join("/"),
    }),
    file: (p: string) => ({ fsPath: p }),
  },
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire() {}
    dispose() {}
  },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
}));
vi.mock("../project-trust.ts", () => ({ getProjectTrust: () => "trusted" }));

const { buildExtensionRegistrations } = await import("./index.ts");
const { WorktreeBindingRegistry } = await import("./worktree-binding-registry.ts");
const { AccessRulesService } = await import("./access-rules-service.ts");
import { getAgentDir, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { MementoLike } from "../core/transport.ts";
import type { AccessRulesService as AccessRulesServiceType } from "./access-rules-service.ts";
import {
  addWorktree,
  initRepo,
  removeTree,
  startRig,
  writeText,
  type BindingData,
  type Rig,
  type ToolOutcome,
} from "./worktree-binding-test-support.ts";

const WIN32 = process.platform === "win32";

interface LocatedTool {
  file: string;
  inAgentBin: boolean;
}

function locateTool(name: string): LocatedTool | undefined {
  const file = WIN32 ? `${name}.exe` : name;
  const agentBin = join(getAgentDir(), "bin", file);
  if (existsSync(agentBin)) return { file: agentBin, inAgentBin: true };
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, file);
    if (existsSync(candidate)) return { file: candidate, inAgentBin: false };
  }
  return undefined;
}

const rgPath = locateTool("rg");
const fdPath = locateTool("fd");

let root: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
const rigs: Rig[] = [];

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-access-rules-")));
  agentDir = join(root, "agent");
  mkdirSync(join(agentDir, "bin"), { recursive: true });
  for (const tool of [rgPath, fdPath]) {
    if (tool?.inAgentBin) {
      copyFileSync(tool.file, join(agentDir, "bin", tool.file.split(/[\\/]/).at(-1)!));
    }
  }
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_OFFLINE = "1";
}, 60_000);

afterAll(async () => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
  await removeTree(root);
});

afterEach(() => {
  for (const rig of rigs.splice(0)) rig.dispose();
  toggles.clear();
  folders.list = [];
});

function memento(): MementoLike {
  const map = new Map<string, unknown>();
  return {
    get: <T>(key: string, fallback?: T) => (map.has(key) ? (map.get(key) as T) : fallback),
    update: (key: string, value: unknown) => {
      map.set(key, value);
      return Promise.resolve();
    },
  } as MementoLike;
}

interface RulesSpec {
  scratchDir?: string;
  rules: { path: string; access: "none" | "read" | "write" }[];
}

function writeRules(workspace: string, spec: RulesSpec): void {
  writeText(
    join(workspace, ".pi", "access-rules.yaml"),
    `${JSON.stringify({ version: 1, ...spec }, null, 2)}\n`,
  );
}

const MATRIX_RULES: RulesSpec = {
  scratchDir: "tmp",
  rules: [
    { path: "secret", access: "none" },
    { path: "docs", access: "read" },
    { path: "work", access: "write" },
  ],
};

function makeWorkspace(name: string, rules: RulesSpec | undefined): string {
  const workspace = join(root, name);
  writeText(join(workspace, "a.txt"), "needle top\n");
  for (const dir of ["secret", "docs", "work"]) {
    writeText(join(workspace, dir, "f.txt"), `needle ${dir}\n`);
  }
  mkdirSync(join(workspace, "tmp"), { recursive: true });
  if (rules) writeRules(workspace, rules);
  return workspace;
}

async function serviceFor(roots: string[]): Promise<AccessRulesServiceType> {
  const service = new AccessRulesService({ store: memento() });
  await service.refresh(roots);
  return service;
}

async function sandboxRig(options: {
  cwd: string;
  service: AccessRulesServiceType;
  binding?: BindingData;
}): Promise<Rig> {
  toggles.set("workspaceSandbox.enabled", true);
  const registry = new WorktreeBindingRegistry();
  const { registrations } = buildExtensionRegistrations({
    worktreeBindings: registry,
    accessRules: options.service.effectiveRoots,
    projectTrusted: true,
  } as never);
  const wanted = new Set(["local:worktree-binding", "local:workspace-sandbox"]);
  const factories: ExtensionFactory[] = [];
  for (const registration of registrations) {
    if (!wanted.has(registration.id)) continue;
    const factory = registration.buildFactory("main");
    if (factory) factories.push(factory);
  }
  expect(factories).toHaveLength(2);
  const rig = await startRig({
    cwd: options.cwd,
    agentDir,
    factories,
    binding: options.binding,
    tools: ["read", "write", "edit", "grep", "find", "ls"],
  });
  rigs.push(rig);
  return rig;
}

type Level = "none" | "read" | "write";
const LEVEL_DIR: Record<Level, string> = { none: "secret", read: "docs", write: "work" };
const RULE_TEXT: Record<Level, string> = {
  none: '"secret": "none"',
  read: '"docs": "read"',
  write: '"work": "write"',
};

interface Row {
  tool: string;
  form: "given" | "omitted";
  args: Record<string, unknown>;
}

const ROWS: Row[] = [
  { tool: "read", form: "given", args: { path: "f.txt" } },
  { tool: "write", form: "given", args: { path: "new.txt", content: "new\n" } },
  {
    tool: "edit",
    form: "given",
    args: { path: "f.txt", edits: [{ oldText: "needle", newText: "pin" }] },
  },
  { tool: "grep", form: "given", args: { pattern: "needle", path: "." } },
  { tool: "find", form: "given", args: { pattern: "*.txt", path: "." } },
  { tool: "ls", form: "given", args: { path: "." } },
  { tool: "grep", form: "omitted", args: { pattern: "needle" } },
  { tool: "find", form: "omitted", args: { pattern: "*.txt" } },
  { tool: "ls", form: "omitted", args: {} },
];

const WRITERS = new Set(["write", "edit"]);

function toolRuns(tool: string): boolean {
  if (tool === "grep") return rgPath !== undefined;
  if (tool === "find") return fdPath !== undefined;
  return true;
}

function allows(level: Level, tool: string): boolean {
  if (level === "none") return false;
  if (level === "read") return !WRITERS.has(tool);
  return true;
}

async function runRows(cwd: string, service: AccessRulesServiceType): Promise<ToolOutcome[]> {
  const rig = await sandboxRig({ cwd, service });
  const outcomes: ToolOutcome[] = [];
  for (const row of ROWS) outcomes.push(await rig.call(row.tool, row.args));
  return outcomes;
}

describe("the file tools under the access rules, for each tool, level and path form", () => {
  it.each(["none", "read", "write"] as Level[])(
    "judges every file tool in a %s directory by the access it needs",
    async (level) => {
      const workspace = makeWorkspace(`matrix-${level}`, MATRIX_RULES);
      folders.list = [{ fsPath: workspace, name: `matrix-${level}` }];
      const service = await serviceFor([workspace]);
      const dir = join(workspace, LEVEL_DIR[level]);
      const outcomes = await runRows(dir, service);
      const table = ROWS.map((row, index) => ({
        row: `${row.tool} ${row.form}`,
        blocked: outcomes[index]!.text.startsWith("[access rules]"),
        isError: outcomes[index]!.isError,
      }));
      expect(table).toEqual(
        ROWS.map((row) => ({
          row: `${row.tool} ${row.form}`,
          blocked: !allows(level, row.tool),
          isError: !allows(level, row.tool) || !toolRuns(row.tool),
        })),
      );
      for (const [index, row] of ROWS.entries()) {
        if (allows(level, row.tool)) continue;
        const text = outcomes[index]!.text;
        expect(text, `${row.tool} ${row.form}`).toContain(RULE_TEXT[level]);
        expect(text, `${row.tool} ${row.form}`).toContain(
          `${join(workspace, "tmp").replace(/\\/g, "/")}`,
        );
        expect(text, `${row.tool} ${row.form}`).toContain(
          `needs ${WRITERS.has(row.tool) ? "write" : "read"} access`,
        );
      }
      const written = existsSync(join(dir, "new.txt"));
      const edited = readFileSync(join(dir, "f.txt"), "utf8");
      expect({ written, edited }).toEqual(
        level === "write"
          ? { written: true, edited: `pin ${LEVEL_DIR[level]}\n` }
          : { written: false, edited: `needle ${LEVEL_DIR[level]}\n` },
      );
    },
    60_000,
  );

  it.each(["none", "read", "write"] as Level[])(
    "lets every file tool through in the %s directory when the workspace has no rules file",
    async (level) => {
      const workspace = makeWorkspace(`plain-${level}`, undefined);
      folders.list = [{ fsPath: workspace, name: `plain-${level}` }];
      const service = await serviceFor([workspace]);
      const dir = join(workspace, LEVEL_DIR[level]);
      const outcomes = await runRows(dir, service);
      expect(
        ROWS.map((row, index) => ({ row: `${row.tool} ${row.form}`, ...pick(outcomes[index]!) })),
      ).toEqual(
        ROWS.map((row) => ({ row: `${row.tool} ${row.form}`, isError: !toolRuns(row.tool) })),
      );
      expect(existsSync(join(dir, "new.txt"))).toBe(true);
      expect(readFileSync(join(dir, "f.txt"), "utf8")).toBe(`pin ${LEVEL_DIR[level]}\n`);
    },
    60_000,
  );

  it("rejects read, write and edit without a path at argument validation, before any guard", async () => {
    const workspace = makeWorkspace("omitted-required", MATRIX_RULES);
    folders.list = [{ fsPath: workspace, name: "omitted-required" }];
    const service = await serviceFor([workspace]);
    const rig = await sandboxRig({ cwd: join(workspace, "work"), service });
    const outcomes = await rig.calls([
      { name: "read", args: {} },
      { name: "write", args: { content: "x\n" } },
      { name: "edit", args: { edits: [{ oldText: "needle", newText: "pin" }] } },
    ]);
    for (const outcome of outcomes) {
      expect(outcome.isError).toBe(true);
      expect(outcome.text).not.toContain("[access rules]");
    }
  }, 60_000);

  it("keeps the rules file read-only to the agent even in a root that has no rules file", async () => {
    const workspace = makeWorkspace("rules-file-guard", undefined);
    folders.list = [{ fsPath: workspace, name: "rules-file-guard" }];
    const service = await serviceFor([workspace]);
    const rig = await sandboxRig({ cwd: workspace, service });
    const outcome = await rig.call("write", {
      path: ".pi/access-rules.yaml",
      content: '{"version":1,"rules":[]}\n',
    });
    expect(outcome.isError).toBe(true);
    expect(outcome.text).toContain("[access rules]");
    expect(outcome.text).toContain("access rules file");
    expect(existsSync(join(workspace, ".pi", "access-rules.yaml"))).toBe(false);
  }, 60_000);
});

function pick(outcome: ToolOutcome): { isError: boolean } {
  return { isError: outcome.isError };
}

function bodyLines(text: string): string[] {
  const blank = text.indexOf("\n\n");
  return (blank === -1 ? text : text.slice(0, blank))
    .split("\n")
    .filter((line) => line !== "")
    .sort();
}

function notices(text: string): string {
  const blank = text.indexOf("\n\n");
  return blank === -1 ? "" : text.slice(blank);
}

function lineFile(tool: "grep" | "find", line: string): string {
  if (tool === "find") return line.replace(/\/$/, "");
  return /^(.*?)[:-]\d+[:-] /.exec(line)?.[1] ?? line;
}

function underSecret(file: string): boolean {
  return file === "secret" || file.startsWith("secret/");
}

describe.runIf(rgPath !== undefined && fdPath !== undefined)(
  "grep and find results with the real ripgrep and fd",
  () => {
    function makeSearchWorkspace(name: string): { workspace: string; outside: string } {
      const workspace = makeWorkspace(name, MATRIX_RULES);
      const outside = join(root, `${name}-outside`);
      writeText(join(outside, "o.txt"), "needle outside\n");
      symlinkSync(join(workspace, "secret"), join(workspace, "jsec"), "junction");
      symlinkSync(outside, join(workspace, "jout"), "junction");
      return { workspace, outside };
    }

    const SEARCHES: { name: "grep" | "find"; args: Record<string, unknown> }[] = [
      { name: "grep", args: { pattern: "needle" } },
      { name: "find", args: { pattern: "*.txt" } },
      { name: "find", args: { pattern: "*" } },
      { name: "find", args: { pattern: "**/*.txt" } },
    ];

    it("drops the lines under a no-access rule, counts them, and returns them once the rule is removed", async () => {
      const { workspace } = makeSearchWorkspace("search-control");
      folders.list = [{ fsPath: workspace, name: "search-control" }];
      const service = await serviceFor([workspace]);
      const rig = await sandboxRig({ cwd: workspace, service });
      const filtered = await rig.calls(SEARCHES);

      writeRules(workspace, {
        scratchDir: "tmp",
        rules: MATRIX_RULES.rules.filter((rule) => rule.path !== "secret"),
      });
      await service.refresh([workspace]);
      const pending = service.state(workspace)!;
      expect(pending.status).toBe("pending");
      const approved = await service.approve(workspace, pending.pendingId!);
      expect(approved.ok).toBe(true);
      const control = await rig.calls(SEARCHES);

      for (const [index, search] of SEARCHES.entries()) {
        const label = `${search.name} ${JSON.stringify(search.args)}`;
        const controlLines = bodyLines(control[index]!.text);
        const expected = controlLines.filter((line) => !underSecret(lineFile(search.name, line)));
        const removed = controlLines.length - expected.length;
        expect(removed, label).toBeGreaterThan(0);
        expect(control[index]!.text, label).not.toContain("[Access rules:");
        expect(bodyLines(filtered[index]!.text), label).toEqual(expected);
        const unit =
          search.name === "grep"
            ? removed === 1
              ? "line"
              : "lines"
            : removed === 1
              ? "entry"
              : "entries";
        expect(
          filtered[index]!.text.endsWith(
            `[Access rules: ${removed} ${unit} under no-access paths removed]`,
          ),
          label,
        ).toBe(true);
      }
    }, 60_000);

    it("judges a junction inside the workspace by the path as written, not by the place it points to", async () => {
      const { workspace } = makeSearchWorkspace("search-junction");
      folders.list = [{ fsPath: workspace, name: "search-junction" }];
      const service = await serviceFor([workspace]);
      const rig = await sandboxRig({ cwd: workspace, service });
      const [grepJunction, findJunction, findAll, readThrough, readTarget] = await rig.calls([
        { name: "grep", args: { pattern: "needle", path: "jsec" } },
        { name: "find", args: { pattern: "*.txt", path: "jsec" } },
        { name: "find", args: { pattern: "*" } },
        { name: "read", args: { path: "jsec/f.txt" } },
        { name: "read", args: { path: "secret/f.txt" } },
      ]);
      expect(grepJunction!.isError).toBe(false);
      expect(bodyLines(grepJunction!.text)).toEqual(["f.txt:1: needle secret"]);
      expect(findJunction!.isError).toBe(false);
      expect(bodyLines(findJunction!.text)).toEqual(["f.txt"]);
      const allFiles = bodyLines(findAll!.text).map((line) => lineFile("find", line));
      expect(allFiles).toEqual(expect.arrayContaining(["jsec", "jout"]));
      expect(allFiles.filter(underSecret)).toEqual([]);
      expect(readThrough!.isError).toBe(false);
      expect(readThrough!.text).toContain("needle secret");
      expect(readTarget!.isError).toBe(true);
      expect(readTarget!.text).toContain('"secret": "none"');
    }, 60_000);

    it("drops the lines before a multi-root workspace makes the paths absolute", async () => {
      const { workspace } = makeSearchWorkspace("search-multi");
      const second = makeWorkspace("search-multi-second", undefined);
      folders.list = [
        { fsPath: workspace, name: "search-multi" },
        { fsPath: second, name: "search-multi-second" },
      ];
      const service = await serviceFor([workspace, second]);
      const rig = await sandboxRig({ cwd: workspace, service });
      const [grep, find] = await rig.calls([
        { name: "grep", args: { pattern: "needle" } },
        { name: "find", args: { pattern: "*.txt" } },
      ]);
      const prefix = `${workspace.replace(/\\/g, "/")}/`;
      for (const outcome of [grep!, find!]) {
        const lines = bodyLines(outcome.text);
        expect(lines.length).toBeGreaterThan(0);
        for (const line of lines) expect(line.startsWith(prefix), line).toBe(true);
        expect(lines.filter((line) => line.startsWith(`${prefix}secret`))).toEqual([]);
        expect(outcome.text).toMatch(
          /\n\n\[Access rules: 1 (line|entry) under no-access paths removed\]$/,
        );
      }
    }, 60_000);

    it("leaves grep and find output unchanged when the workspace has no rules file", async () => {
      const workspace = makeWorkspace("search-plain", undefined);
      writeText(join(workspace, "secret", "g.txt"), "needle more\n");
      folders.list = [{ fsPath: workspace, name: "search-plain" }];
      const service = await serviceFor([workspace]);
      const guarded = await sandboxRig({ cwd: workspace, service });
      const withSandbox = await guarded.calls(SEARCHES);
      const bare = await startRig({
        cwd: workspace,
        agentDir,
        factories: [],
        tools: ["grep", "find"],
      });
      rigs.push(bare);
      const withoutSandbox = await bare.calls(SEARCHES);
      expect(
        withSandbox.map((outcome) => ({
          lines: bodyLines(outcome.text),
          notices: notices(outcome.text),
        })),
      ).toEqual(
        withoutSandbox.map((outcome) => ({
          lines: bodyLines(outcome.text),
          notices: notices(outcome.text),
        })),
      );
      expect(withSandbox.some((outcome) => outcome.text.includes("secret/"))).toBe(true);
    }, 60_000);
  },
);

describe("the access rules judge the path the worktree binding redirected", () => {
  it("judges a call into the main checkout by the place in the bound worktree it is sent to", async () => {
    const base = join(root, "bound-main");
    initRepo(base);
    writeText(join(base, "docs", "d.txt"), "needle docs\n");
    writeRules(base, {
      scratchDir: "tmp",
      rules: [
        { path: "src", access: "none" },
        { path: "docs", access: "read" },
      ],
    });
    const linked = addWorktree(base, join(base, "wt", "b"), "bound-b");
    mkdirSync(join(linked, "docs"), { recursive: true });
    folders.list = [{ fsPath: base, name: "bound-main" }];
    const service = await serviceFor([base]);
    const rig = await sandboxRig({
      cwd: base,
      service,
      binding: { root: linked, commonDir: join(base, ".git") },
    });
    const [readSrc, readTop, writeDocs, lsOmitted, grepOmitted] = await rig.calls([
      { name: "read", args: { path: join(base, "src", "a.ts") } },
      { name: "read", args: { path: join(base, "a.txt") } },
      { name: "write", args: { path: join(base, "docs", "n.txt"), content: "n\n" } },
      { name: "ls", args: {} },
      { name: "grep", args: { pattern: "export" } },
    ]);
    expect(readSrc!.isError).toBe(true);
    expect(readSrc!.text).toContain("[access rules]");
    expect(readSrc!.text).toContain(linked.replace(/\\/g, "/"));
    expect(readSrc!.text).toContain("another worktree");
    expect(readTop!.isError).toBe(false);
    expect(writeDocs!.isError).toBe(false);
    expect(readFileSync(join(linked, "docs", "n.txt"), "utf8")).toBe("n\n");
    expect(existsSync(join(base, "docs", "n.txt"))).toBe(false);
    expect(lsOmitted!.isError).toBe(false);
    expect(lsOmitted!.text).toContain("src/");
    expect(grepOmitted!.isError).toBe(!toolRuns("grep"));
    expect(grepOmitted!.text).not.toContain("src/a.ts");
    if (toolRuns("grep")) {
      expect(grepOmitted!.text).toContain("[Access rules: 1 line under no-access paths removed]");
    }
  }, 60_000);
});
