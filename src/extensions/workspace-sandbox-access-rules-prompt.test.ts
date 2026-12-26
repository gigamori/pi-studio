import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";

vi.mock("vscode", () => {
  const state: { folders: unknown } = { folders: undefined };
  return {
    workspace: {
      get workspaceFolders() {
        return state.folders;
      },
      getConfiguration: () => ({
        get: (_k: string, d?: unknown) => d,
      }),
    },
    extensions: { getExtension: () => undefined },
    __setFolders: (folders: unknown) => {
      state.folders = folders;
    },
  };
});
vi.mock("@earendil-works/pi-coding-agent", () => ({
  getAgentDir: () => path.join(tmpdir(), "sandbox-access-prompt-agent"),
  getShellConfig: () => ({ shell: "bash", args: ["-c"] }),
}));

const { createWorkspaceSandboxExtension, bundledToolingRoots, formatAccessRulesForPrompt, POSIX } =
  await import("./workspace-sandbox.ts");
const { compileAccessRoot } = await import("./access-rules.ts");
import type { AccessRuleFile, CompiledAccessRoot } from "./access-rules.ts";

const vscodeMock = (await import("vscode")) as unknown as {
  __setFolders: (folders: unknown) => void;
};

const AGENT = path.join(tmpdir(), "sandbox-access-prompt-agent");
const BASE_PROMPT = "base system prompt";
const NO_SELF_RESTRICT = "use them normally without self-restricting. ";
const APART_FROM_RULES =
  "use them normally without self-restricting, apart from the access rules below. ";
const INTRO =
  "[Workspace Sandbox — access rules] The user has set access rules on paths in the workspace. " +
  "Follow them with every tool, shell commands included. The longest rule that covers a path " +
  "decides; a path no rule covers stays writable.";
const RULES_FILE_LINE =
  "Each workspace root's .pi/access-rules.yaml is read-only: only the user changes it.";

let base: string;
let ws: string;
let second: string;

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "sandbox-access-prompt-")));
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

type Reader = (() => readonly CompiledAccessRoot[]) | undefined;

function promptHandler(folders: string[], reader: Reader) {
  vscodeMock.__setFolders(
    folders.map((fsPath) => ({ name: path.basename(fsPath), uri: { fsPath } })),
  );
  let handler: ((event: unknown) => Promise<{ systemPrompt: string }>) | undefined;
  createWorkspaceSandboxExtension({ accessRules: reader })({
    on: (event: string, h: any) => {
      if (event === "before_agent_start") handler = h;
    },
  } as any);
  return async () =>
    (await handler!({ type: "before_agent_start", prompt: "hi", systemPrompt: BASE_PROMPT }))
      .systemPrompt;
}

function rootLine(root: string): string {
  return `  ${POSIX(path.resolve(root))}`;
}

function extraRootLines(): string {
  return [AGENT, ...bundledToolingRoots()].map(rootLine).join("\n");
}

function singlePrompt(fileToolsUse: string): string {
  return (
    BASE_PROMPT +
    `\n[Workspace Sandbox — bash only] When using the bash tool, avoid absolute paths and parent ` +
    `directory references (../). Keep bash commands within the current working directory tree. ` +
    `Exception: absolute paths that the host or an extension explicitly provides in context as ` +
    `tool locations (e.g. an injected tool/bin directory) are host-provided tooling and may be ` +
    `executed with bash. This restriction applies to bash only. File tools (read, write, edit, ` +
    `grep, find, ls) have automatic path enforcement — ${fileToolsUse}Allowed roots (file ` +
    `tools):\n${rootLine(ws)}\n${extraRootLines()}`
  );
}

function multiPrompt(): string {
  const named = [ws, second]
    .map((root) => `  ${path.basename(root)} → ${POSIX(path.resolve(root))}`)
    .join("\n");
  return (
    BASE_PROMPT +
    `\n[Workspace Sandbox — multi-root] This session spans multiple workspace roots. The Current ` +
    `working directory shown above is the primary root; relative paths in file tools (read, ` +
    `write, edit, grep, find, ls) resolve against it.\nTo access a DIFFERENT root, use an ` +
    `absolute path under that root, or a path whose first segment is a root name (e.g. ` +
    `"<root>/sub/file.ts"). Available roots:\n${named}\n${extraRootLines()}\nFor the bash tool, ` +
    `use absolute paths only — bare root names are not resolvable by the shell.`
  );
}

function noFolderPrompt(): string {
  return (
    BASE_PROMPT +
    `\n[Workspace Sandbox] No workspace folder is open. File and bash operations are restricted ` +
    `to the agent config directory and explicitly allowed paths:\n${extraRootLines()}`
  );
}

const READ_ONLY_ROOT: AccessRuleFile = {
  version: 1,
  scratchDir: "tmp",
  rules: [
    { path: ".", access: "read" },
    { path: "secret", access: "none" },
    { path: "build", access: "write" },
  ],
};

function readOnlyRootSection(root: string): string {
  const r = POSIX(root);
  return [
    INTRO,
    "No access — do not read, list, search or write anything under:",
    `  ${r}/secret`,
    "Read-only — read, list and search only; do not create, change or delete anything under:",
    `  ${r}`,
    "Writable inside those (a longer rule wins):",
    `  ${r}/build`,
    "Scratch directory — put work files and temporary files here:",
    `  ${r}/tmp`,
    RULES_FILE_LINE,
    `${r} is read-only as a whole: git commands that change this checkout's work tree, index or ` +
      `HEAD (add, commit, checkout, switch, reset, stash, merge, rebase, pull) are stopped there, ` +
      `and so are they in the scratch directory itself, which lies inside this checkout. ` +
      `Run such git work in a git worktree under the scratch directory (${r}/tmp). ` +
      `Writes that are not git commands may use \`cd ${r}/tmp && …\`.`,
  ].join("\n");
}

const BRANCHES = [
  { branch: "single", folders: () => [ws], noRules: () => singlePrompt(NO_SELF_RESTRICT) },
  { branch: "multi", folders: () => [ws, second], noRules: multiPrompt },
  { branch: "no-folder", folders: () => [], noRules: noFolderPrompt },
];

describe("the system prompt with no access rules", () => {
  const readers: Array<[string, () => Reader]> = [
    ["no reader", () => undefined],
    ["a reader with no roots", () => () => []],
    [
      "roots with no rules file",
      () => () => [compiled(ws, undefined), compiled(second, undefined)],
    ],
  ];

  for (const { branch, folders, noRules } of BRANCHES) {
    it.each(readers)(
      `is byte for byte the ${branch} prompt without access rules, with %s`,
      async (_label, reader) => {
        const prompt = await promptHandler(folders(), reader())();

        expect(prompt).toBe(noRules());
        expect(prompt).not.toContain("access rules");
      },
    );
  }

  it("is undefined from the section builder when no root has rules in effect", () => {
    expect(formatAccessRulesForPrompt([])).toBeUndefined();
    expect(
      formatAccessRulesForPrompt([compiled(ws, undefined), compiled(second, undefined)]),
    ).toBeUndefined();
  });
});

describe("the system prompt with access rules", () => {
  it("ends the single-root prompt with the section and uses the file tools apart from the rules", async () => {
    const prompt = await promptHandler([ws], () => [compiled(ws, READ_ONLY_ROOT)])();

    expect(prompt).toBe(`${singlePrompt(APART_FROM_RULES)}\n${readOnlyRootSection(ws)}`);
    expect(prompt).not.toContain(NO_SELF_RESTRICT);
  });

  it("ends the multi-root prompt with the section, listing only the roots that have rules", async () => {
    const prompt = await promptHandler([ws, second], () => [
      compiled(ws, READ_ONLY_ROOT),
      compiled(second, undefined),
    ])();

    expect(prompt).toBe(`${multiPrompt()}\n${readOnlyRootSection(ws)}`);
  });

  it("ends the no-folder prompt with the section the reader's roots give", async () => {
    const prompt = await promptHandler([], () => [compiled(ws, READ_ONLY_ROOT)])();

    expect(prompt).toBe(`${noFolderPrompt()}\n${readOnlyRootSection(ws)}`);
  });

  it("follows the rules the reader returns at each prompt", async () => {
    let roots: readonly CompiledAccessRoot[] = [compiled(ws, READ_ONLY_ROOT)];
    const prompt = promptHandler([ws], () => roots);

    expect(await prompt()).toContain(INTRO);
    roots = [compiled(ws, undefined)];
    expect(await prompt()).toBe(singlePrompt(NO_SELF_RESTRICT));
    roots = [compiled(ws, { version: 1, rules: [{ path: "secret", access: "none" }] })];
    expect(await prompt()).toContain(`  ${POSIX(ws)}/secret`);
  });
});

describe("the access rules section", () => {
  it("lists only what the rules name: no read-only list, scratch or git line when the root stays writable", () => {
    const section = formatAccessRulesForPrompt([
      compiled(ws, {
        version: 1,
        rules: [
          { path: "secret", access: "none" },
          { path: "src", access: "write" },
        ],
      }),
    ]);

    expect(section).toBe(
      [
        INTRO,
        "No access — do not read, list, search or write anything under:",
        `  ${POSIX(ws)}/secret`,
        RULES_FILE_LINE,
      ].join("\n"),
    );
  });

  it("says git is stopped in a read-only root with no scratch directory, without pointing at one", () => {
    const section = formatAccessRulesForPrompt([
      compiled(ws, { version: 1, rules: [{ path: ".", access: "read" }] }),
    ])!;

    expect(section.split("\n").at(-1)).toBe(
      `${POSIX(ws)} is read-only as a whole: git commands that change this checkout's work tree, ` +
        `index or HEAD (add, commit, checkout, switch, reset, stash, merge, rebase, pull) are ` +
        `stopped there.`,
    );
    expect(section).not.toContain("Scratch directory");
  });

  it("lists a path with several rules once, at the strictest of them", () => {
    const section = formatAccessRulesForPrompt([
      compiled(ws, {
        version: 1,
        rules: [
          { path: "docs", access: "read" },
          { path: "docs", access: "none" },
        ],
      }),
    ])!;

    expect(section).toContain(
      `No access — do not read, list, search or write anything under:\n  ${POSIX(ws)}/docs\n`,
    );
    expect(section).not.toContain("Read-only —");
  });

  it("lists a write rule inside a no-access path as writable, and a scratch directory under a writable root", () => {
    const section = formatAccessRulesForPrompt([
      compiled(ws, {
        version: 1,
        scratchDir: "tmp",
        rules: [
          { path: "secret", access: "none" },
          { path: "secret/public", access: "write" },
        ],
      }),
    ])!;

    expect(section).toContain(
      `Writable inside those (a longer rule wins):\n  ${POSIX(ws)}/secret/public\n`,
    );
    expect(section).toContain(
      `Scratch directory — put work files and temporary files here:\n  ${POSIX(ws)}/tmp\n`,
    );
    expect(section).not.toContain("is read-only as a whole");
  });

  it("names a folder a broken file made no access, with no git line", () => {
    const section = formatAccessRulesForPrompt([
      compiled(ws, { version: 1, rules: [{ path: ".", access: "none" }] }),
    ])!;

    expect(section).toBe(
      [
        INTRO,
        "No access — do not read, list, search or write anything under:",
        `  ${POSIX(ws)}`,
        RULES_FILE_LINE,
      ].join("\n"),
    );
  });

  it("lists the paths and scratch directories of every root that has rules", () => {
    const section = formatAccessRulesForPrompt([
      compiled(ws, READ_ONLY_ROOT),
      compiled(second, {
        version: 1,
        scratchDir: "scratch",
        rules: [{ path: "x", access: "read" }],
      }),
    ])!;

    expect(section).toContain(
      `Read-only — read, list and search only; do not create, change or delete anything under:\n  ${POSIX(ws)}\n  ${POSIX(second)}/x\n`,
    );
    expect(section).toContain(`  ${POSIX(ws)}/tmp\n  ${POSIX(second)}/scratch\n`);
    expect(section.match(/is read-only as a whole/g)).toHaveLength(1);
  });
});
