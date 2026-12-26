import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";
import { findWorkTree, type BindingState } from "./worktree-binding-core.ts";
import { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";
import { addWorktree, initRepo, removeTree } from "./worktree-binding-test-support.ts";

vi.mock("vscode", () => ({ window: { showWarningMessage: vi.fn() } }));

const { createRulesDirectoryExtension, mapToMainCheckout } = await import("./rules-directory.ts");

const SESSION_ID = "session-bound";

describe("rules-directory in a session bound to a worktree", () => {
  let base: string;
  let sessionCwd: string;
  let main: string;
  let linked: string;
  let boundState: Extract<BindingState, { kind: "bound" }>;

  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "rules-directory-worktree-")));
    sessionCwd = base;
    main = join(base, "pi-extensions");
    initRepo(main);
    main = realpathSync(main);
    linked = addWorktree(main, join(base, "wt", "feature"), "feature");
    mkdirSync(join(base, ".pi", "rules"), { recursive: true });
    writeFileSync(
      join(base, ".pi", "rules", "pkg.md"),
      `---\npaths:\n  - "pi-extensions/packages/**"\n---\nPACKAGE-RULE-BODY\n`,
    );
    const found = findWorkTree(linked);
    if (found.kind !== "tree") throw new Error("fixture worktree not found");
    boundState = {
      kind: "bound",
      root: found.tree.root,
      commonDir: found.tree.commonDir,
      gitDir: found.tree.gitDir,
      branch: "feature",
    };
  });

  afterAll(async () => {
    await removeTree(base);
  });

  function start(state: BindingState | undefined, withRegistry = true) {
    const handlers = new Map<string, (event: any, ctx: any) => any>();
    const sendMessage = vi.fn();
    const pi = {
      on: (name: string, handler: (event: any, ctx: any) => any) => {
        handlers.set(name, handler);
      },
      sendMessage,
    };
    const registry = new WorktreeBindingRegistry();
    if (state) registry.register(SESSION_ID, () => state, {});
    createRulesDirectoryExtension({
      toolTrigger: true,
      supportClaudeRules: false,
      worktreeBindings: withRegistry ? registry : undefined,
    })(pi as never);
    const ctx = {
      cwd: sessionCwd,
      isProjectTrusted: () => true,
      sessionManager: {
        getSessionId: () => SESSION_ID,
        buildSessionProjection: () => ({ entries: [] }),
      },
    };
    const toolResult = (toolName: string, inputPath: string) =>
      handlers.get("tool_result")!(
        {
          type: "tool_result",
          toolName,
          toolCallId: "call-1",
          input: { path: inputPath },
          content: [],
          isError: false,
        },
        ctx,
      );
    return { sendMessage, toolResult };
  }

  it.each(["read", "edit", "write"])(
    "sends the rule written with the main checkout's path for a %s inside the worktree",
    (toolName) => {
      const h = start(boundState);
      h.toolResult(toolName, join(linked, "packages", "x", "a.ts"));
      expect(h.sendMessage).toHaveBeenCalledTimes(1);
      const [message] = h.sendMessage.mock.calls[0]!;
      expect(message.details.path).toBe("pi-extensions/packages/x/a.ts");
      expect(message.details.rules).toEqual([".pi/rules/pkg.md"]);
      expect(message.content).toContain("PACKAGE-RULE-BODY");
    },
  );

  it("sends nothing for the same path when the session is not bound", () => {
    const h = start(undefined);
    h.toolResult("read", join(linked, "packages", "x", "a.ts"));
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it("sends nothing for the same path when no registry was given", () => {
    const h = start(boundState, false);
    h.toolResult("read", join(linked, "packages", "x", "a.ts"));
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it("sends nothing for a stopped binding", () => {
    const h = start({
      kind: "stopped",
      root: linked,
      commonDir: boundState.commonDir,
      cause: "root-missing",
    });
    h.toolResult("read", join(linked, "packages", "x", "a.ts"));
    expect(h.sendMessage).not.toHaveBeenCalled();
  });

  it("leaves a path outside the worktree where it is", () => {
    const h = start(boundState);
    h.toolResult("read", join(main, "packages", "y", "b.ts"));
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.sendMessage.mock.calls[0]![0].details.path).toBe("pi-extensions/packages/y/b.ts");
    const other = start(boundState);
    other.toolResult("read", join(base, "elsewhere", "packages", "z.ts"));
    expect(other.sendMessage).not.toHaveBeenCalled();
  });

  it("does not map when the worktree is the main checkout", () => {
    const state: BindingState = { ...boundState, root: main, gitDir: join(main, ".git") };
    expect(mapToMainCheckout(join(main, "packages", "x", "a.ts"), state)).toBe(
      join(main, "packages", "x", "a.ts"),
    );
    const h = start(state);
    h.toolResult("read", join(main, "packages", "x", "a.ts"));
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.sendMessage.mock.calls[0]![0].details.path).toBe("pi-extensions/packages/x/a.ts");
  });

  it("maps a path to the same place under the main checkout", () => {
    const mapped = mapToMainCheckout(join(linked, "packages", "x", "a.ts"), boundState);
    expect(mapped).toBe(join(main, "packages", "x", "a.ts"));
    expect(mapToMainCheckout(linked, boundState)).toBe(main);
  });

  it("does not map when the common dir does not belong to a main checkout", () => {
    const bare = { root: linked, commonDir: join(base, "bare-repo.git") };
    const target = join(linked, "packages", "x", "a.ts");
    expect(mapToMainCheckout(target, bare)).toBe(target);
  });

  it("does not map a sibling directory whose name starts with the worktree's name", () => {
    const sibling = join(`${linked}-copy`, "packages", "x", "a.ts");
    expect(mapToMainCheckout(sibling, boundState)).toBe(sibling);
  });
});
