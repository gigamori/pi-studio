import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BLOCK_REASON_FIRST_LINE,
  CONTEXT_FILE_NAMES,
  NESTED_AGENTS_MD_CUSTOM_TYPE,
  buildBlockReason,
  buildNotice,
  createToolPathResolver,
  displayPath,
  findContextFile,
  parseBlockReason,
  readSessionRecords,
  resolveCandidates,
} from "./nested-agents-md.ts";
import { findWorkTree, type BindingState } from "./worktree-binding-core.ts";
import { createWorkTreeListCache } from "./worktree-binding-guard.ts";
import { addWorktree, initRepo, removeTree, writeText } from "./worktree-binding-test-support.ts";

describe("context file candidates", () => {
  let base: string;
  const file = (...parts: string[]) => path.join(base, ...parts);

  beforeAll(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), "nested-agents-md-")));
    writeText(file("AGENTS.md"), "cwd\n");
    writeText(file("repo", "AGENTS.md"), "repo\n");
    writeText(file("repo", "CLAUDE.md"), "repo claude\n");
    writeText(file("repo", "docs", "CLAUDE.md"), "docs\n");
    writeText(file("repo", "src", "x.ts"), "x\n");
    writeText(file("other", "AGENTS.override.md"), "override\n");
    writeText(file("other", "AGENTS.md"), "plain\n");
    mkdirSync(file("dironly", "AGENTS.md"), { recursive: true });
    writeText(file("dironly", "CLAUDE.md"), "claude\n");
  });

  afterAll(async () => {
    await removeTree(base);
  });

  it("picks one file per directory in pi's order", () => {
    expect([...CONTEXT_FILE_NAMES]).toEqual([
      "AGENTS.override.md",
      "AGENTS.md",
      "AGENTS.MD",
      "CLAUDE.md",
      "CLAUDE.MD",
    ]);
    expect(findContextFile(file("other"))).toBe(file("other", "AGENTS.override.md"));
    expect(findContextFile(file("repo"))).toBe(file("repo", "AGENTS.md"));
  });

  it("passes over a directory that has a context file's name", () => {
    expect(findContextFile(file("dironly"))).toBe(file("dironly", "CLAUDE.md"));
  });

  it("walks from the directory up to the cwd, deepest first, leaving out the cwd's own file", () => {
    expect(resolveCandidates({ lookDir: file("repo", "docs"), cwd: base })).toEqual([
      file("repo", "docs", "CLAUDE.md"),
      file("repo", "AGENTS.md"),
    ]);
    expect(resolveCandidates({ lookDir: file("repo", "src"), cwd: base })).toEqual([
      file("repo", "AGENTS.md"),
    ]);
  });

  it("finds nothing for the cwd itself, its parents or a directory outside it", () => {
    expect(resolveCandidates({ lookDir: base, cwd: base })).toEqual([]);
    expect(resolveCandidates({ lookDir: path.dirname(base), cwd: base })).toEqual([]);
    expect(resolveCandidates({ lookDir: file("repo"), cwd: file("other") })).toEqual([]);
  });

  it("walks the path of a directory that does not exist yet", () => {
    expect(resolveCandidates({ lookDir: file("repo", "new", "deeper"), cwd: base })).toEqual([
      file("repo", "AGENTS.md"),
    ]);
  });

  it("checks for the files at every call", () => {
    const seen: string[] = [];
    const exists = (candidate: string) => {
      seen.push(candidate);
      return false;
    };
    resolveCandidates({ lookDir: file("repo"), cwd: base, exists });
    resolveCandidates({ lookDir: file("repo"), cwd: base, exists });
    expect(seen.length).toBe(CONTEXT_FILE_NAMES.length * 2);
  });

  it("judges a directory of the bound worktree at the main checkout's place and returns the worktree's files", () => {
    const main = file("group", "repo");
    const bound = file("wt", "feature");
    writeText(path.join(main, "AGENTS.md"), "main\n");
    writeText(path.join(bound, "AGENTS.md"), "bound\n");
    writeText(path.join(bound, "docs", "CLAUDE.md"), "bound docs\n");
    writeText(file("group", "AGENTS.md"), "group\n");
    const binding = { root: bound, commonDir: path.join(main, ".git") };
    expect(resolveCandidates({ lookDir: path.join(bound, "docs"), cwd: base, binding })).toEqual([
      path.join(bound, "docs", "CLAUDE.md"),
      path.join(bound, "AGENTS.md"),
      file("group", "AGENTS.md"),
    ]);
  });

  it("finds nothing for a bound worktree outside the cwd whose main checkout is outside it too", () => {
    const binding = {
      root: file("wt", "feature"),
      commonDir: path.join(path.dirname(base), "elsewhere", ".git"),
    };
    expect(
      resolveCandidates({ lookDir: file("wt", "feature", "docs"), cwd: file("group"), binding }),
    ).toEqual([]);
  });
});

describe("notice and block reason text", () => {
  const files = [path.resolve("/ws/pi/pi-studio/AGENTS.md"), path.resolve("/ws/pi/AGENTS.md")];

  it("shows absolute paths with forward slashes", () => {
    expect(displayPath("C:\\aaa\\pi\\AGENTS.md")).toBe("C:/aaa/pi/AGENTS.md");
  });

  it("starts the reason with the fixed line and one '- ' line per file", () => {
    const lines = buildBlockReason(files).split("\n");
    expect(lines[0]).toBe(BLOCK_REASON_FIRST_LINE);
    expect(lines[0]).toBe(
      "nested-agents-md: not run. Instructions that apply to this call have not been read:",
    );
    expect(lines.slice(1, 3)).toEqual(files.map((f) => `- ${displayPath(f)}`));
    expect(lines[3]).toBe(
      "Read each with the read tool. Make this call again only in a later response, after you have seen their contents.",
    );
  });

  it("reads the files back from a reason", () => {
    expect(parseBlockReason(buildBlockReason(files))).toEqual(files.map(displayPath));
  });

  it("reads nothing from another error text", () => {
    expect(parseBlockReason("Blocked by user")).toEqual([]);
    expect(parseBlockReason(`x\n${buildBlockReason(files)}`)).toEqual([]);
  });

  it("leaves out the last line of a reason cut at 500 characters", () => {
    const many = Array.from({ length: 10 }, (_, k) =>
      path.resolve(`/ws/a-rather-long-directory-name-${k}/nested/AGENTS.md`),
    );
    const cut = buildBlockReason(many).slice(0, 500);
    const read = parseBlockReason(cut);
    expect(read.length).toBeGreaterThan(0);
    expect(read.length).toBeLessThan(many.length);
    expect(read).toEqual(many.slice(0, read.length).map(displayPath));
    expect(cut.split("\n").length - 1).toBe(read.length + 1);
  });

  it("writes the read notice with the trigger path and the files", () => {
    const target = path.resolve("/ws/pi/pi-studio/src/x.ts");
    expect(buildNotice(target, files.slice(0, 1))).toBe(
      [
        `<nested-agents-md trigger="read" path="${displayPath(target)}">`,
        "Instructions for this directory are not loaded:",
        `- ${displayPath(files[0]!)}`,
        "Read them with the read tool before you edit files or run commands there.",
        "</nested-agents-md>",
      ].join("\n"),
    );
  });
});

describe("records read from the session projection", () => {
  const CWD = path.resolve("/ws");
  const F = path.join(CWD, "pi", "AGENTS.md");
  const G = path.join(CWD, "pi", "docs", "AGENTS.md");
  const key = (p: string) => (process.platform === "win32" ? displayPath(p).toLowerCase() : p);
  const resolve = (raw: unknown) => (typeof raw === "string" ? path.resolve(CWD, raw) : undefined);

  const assistant = (...calls: [string, string, Record<string, unknown>][]) => ({
    sourceEntry: { type: "message" },
    messages: [
      {
        role: "assistant",
        content: calls.map(([id, name, args]) => ({ type: "toolCall", id, name, arguments: args })),
      },
    ],
  });
  const result = (id: string, toolName: string, isError: boolean, text: string, extra = {}) => ({
    sourceEntry: { type: "message" },
    messages: [
      {
        role: "toolResult",
        toolCallId: id,
        toolName,
        isError,
        content: [{ type: "text", text }],
        ...extra,
      },
    ],
  });
  const notice = (files: string[], visible: boolean) => ({
    sourceEntry: {
      type: "custom_message",
      customType: NESTED_AGENTS_MD_CUSTOM_TYPE,
      details: { files },
    },
    messages: visible ? [{ role: "custom" }] : [],
  });

  it("counts a successful read before the current response and not a failed one", () => {
    const records = readSessionRecords({
      entries: [
        assistant(["r1", "read", { path: "pi/AGENTS.md" }], ["r2", "read", { path: G }]),
        result("r1", "read", false, "content"),
        result("r2", "read", true, "ENOENT"),
        assistant(["e1", "edit", { path: "pi/x.ts" }]),
      ],
      toolCallId: "e1",
      resolve,
    });
    expect([...records.read]).toEqual([key(F)]);
    expect(records.readInResponse.size).toBe(0);
  });

  it("puts a read of the current response apart, even when its result is already saved", () => {
    const records = readSessionRecords({
      entries: [
        assistant(["r1", "read", { path: F }], ["e1", "edit", { path: "pi/x.ts" }]),
        result("r1", "read", false, "content"),
      ],
      toolCallId: "e1",
      resolve,
    });
    expect(records.read.size).toBe(0);
    expect([...records.readInResponse]).toEqual([key(F)]);
  });

  it("reads blocks before the current response from tool results and from nested calls", () => {
    const records = readSessionRecords({
      entries: [
        assistant(["e0", "edit", { path: "pi/x.ts" }], ["c0", "codemode", {}]),
        result("e0", "edit", true, buildBlockReason([F])),
        result("c0", "codemode", false, "script output", {
          nestedCalls: {
            calls: [{ id: "c0/1", name: "edit", status: "error", error: buildBlockReason([G]) }],
            complete: true,
          },
        }),
        assistant(["e1", "edit", { path: "pi/x.ts" }]),
        result("e1", "edit", true, buildBlockReason([path.join(CWD, "later", "AGENTS.md")])),
      ],
      toolCallId: "e1",
      resolve,
    });
    expect([...records.blocked].sort()).toEqual([key(F), key(G)].sort());
  });

  it("sees a notice only while it is in the projection", () => {
    const records = readSessionRecords({
      entries: [
        notice([displayPath(F)], true),
        notice([displayPath(G)], false),
        assistant(["e1", "edit", { path: "pi/x.ts" }]),
      ],
      toolCallId: "e1",
      resolve,
    });
    expect([...records.noticed]).toEqual([key(F)]);
  });

  it("takes the response holding the outer call as the current one for a nested call", () => {
    const records = readSessionRecords({
      entries: [
        assistant(["r1", "read", { path: F }], ["c1", "codemode", {}]),
        result("r1", "read", false, "content"),
        assistant(["late", "read", { path: G }]),
      ],
      toolCallId: "c1/1/2",
      parentToolCallId: "c1/1",
      resolve,
    });
    expect(records.read.size).toBe(0);
    expect([...records.readInResponse]).toEqual([key(F)]);
  });
});

describe("resolving a read path of a session bound to a worktree", () => {
  let base: string;
  let main: string;
  let linked: string;
  let state: Extract<BindingState, { kind: "bound" }>;

  beforeAll(() => {
    base = realpathSync(mkdtempSync(path.join(tmpdir(), "nested-agents-md-bound-")));
    main = path.join(base, "repo");
    initRepo(main);
    main = realpathSync(main);
    linked = addWorktree(main, path.join(base, "wt", "feature"), "feature");
    const found = findWorkTree(linked);
    if (found.kind !== "tree") throw new Error("fixture worktree not found");
    state = {
      kind: "bound",
      root: found.tree.root,
      commonDir: found.tree.commonDir,
      gitDir: found.tree.gitDir,
      branch: "feature",
    };
    writeFileSync(path.join(linked, "AGENTS.md"), "bound\n");
  });

  afterAll(async () => {
    await removeTree(base);
  });

  it("resolves a relative path under the worktree's root and a main-checkout path to the worktree", () => {
    const resolve = createToolPathResolver({ cwd: base, state, cache: createWorkTreeListCache() });
    expect(resolve("AGENTS.md")).toBe(path.join(linked, "AGENTS.md"));
    expect(resolve(path.join(main, "src", "a.ts"))).toBe(path.join(linked, "src", "a.ts"));
    expect(resolve(path.join(base, "outside.txt"))).toBe(path.join(base, "outside.txt"));
  });

  it("resolves a read to the Unicode-space variant that exists, a write as written, and keeps a leading @", () => {
    const file = path.join(base, "u v.md");
    writeFileSync(file, "x");
    try {
      const resolve = createToolPathResolver({
        cwd: base,
        state: { kind: "none" },
        cache: createWorkTreeListCache(),
      });
      expect(resolve("u\u3000v.md", "read")).toBe(file);
      expect(resolve("u\u3000v.md")).toBe(file);
      expect(resolve("u\u3000v.md", "edit")).toBe(file);
      expect(resolve("u\u3000v.md", "write")).toBe(path.join(base, "u\u3000v.md"));
      expect(resolve("@u v.md", "read")).toBe(path.join(base, "@u v.md"));
    } finally {
      rmSync(file, { force: true });
    }
  });

  it("resolves against the cwd when the session is not bound", () => {
    const resolve = createToolPathResolver({
      cwd: base,
      state: { kind: "none" },
      cache: createWorkTreeListCache(),
    });
    expect(resolve("AGENTS.md")).toBe(path.join(base, "AGENTS.md"));
    expect(resolve(42)).toBeUndefined();
  });
});
