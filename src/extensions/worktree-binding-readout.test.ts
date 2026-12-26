import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";

const toggles = new Map<string, unknown>();
const folders = vi.hoisted(() => ({ list: [] as { fsPath: string; name: string }[] }));
const reviewCalls = vi.hoisted(() => [] as { worktree: unknown }[]);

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

vi.mock("./shell-review.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./shell-review.ts")>();
  return {
    ...actual,
    fetchMsysMountInfo: () => Promise.resolve(null),
    reviewShellCommand: (options: { worktree: unknown }) => {
      reviewCalls.push({ worktree: options.worktree });
      return Promise.resolve(undefined);
    },
  };
});

const { buildExtensionRegistrations } = await import("./index.ts");
const { WorktreeBindingRegistry } = await import("./worktree-binding-registry.ts");
const { buildShellPreamble } = await import("./worktree-binding-guard.ts");

const SESSION_ID = "session-in-table";

let base: string;

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "worktree-binding-readout-")));
  mkdirSync(join(base, ".pi", "rules"), { recursive: true });
  writeFileSync(
    join(base, ".pi", "rules", "pkg.md"),
    `---\npaths:\n  - "main/packages/**"\n---\nPACKAGE-RULE-BODY\n`,
  );
});

afterAll(async () => {
  const { removeTree } = await import("./worktree-binding-test-support.ts");
  await removeTree(base);
});

afterEach(() => {
  toggles.clear();
  reviewCalls.length = 0;
});

function boundRegistry(): InstanceType<typeof WorktreeBindingRegistry> {
  const registry = new WorktreeBindingRegistry();
  registry.register(
    SESSION_ID,
    () => ({
      kind: "bound",
      root: join(base, "wt", "feature"),
      commonDir: join(base, "main", ".git"),
      gitDir: join(base, "main", ".git", "worktrees", "feature"),
      branch: "feature",
    }),
    {},
  );
  return registry;
}

function factoryOf(id: string, registry: InstanceType<typeof WorktreeBindingRegistry>) {
  const { registrations } = buildExtensionRegistrations({
    worktreeBindings: registry,
    projectTrusted: true,
  } as never);
  const factory = registrations.find((r) => r.id === id)?.buildFactory("main");
  if (!factory) throw new Error(`${id} was not built`);
  return factory;
}

function fakePi() {
  const handlers = new Map<string, (event: any, ctx: any) => any>();
  const sendMessage = vi.fn();
  const pi = {
    on: (name: string, handler: (event: any, ctx: any) => any) => {
      handlers.set(name, handler);
    },
    sendMessage,
    getSettings: () => ({}),
  };
  const ctx = {
    cwd: base,
    isProjectTrusted: () => true,
    sessionManager: {
      getSessionId: () => SESSION_ID,
      buildSessionProjection: () => ({ entries: [] }),
    },
  };
  return { pi, handlers, sendMessage, ctx };
}

describe("the readout the registration table hands the internal extensions", () => {
  it("lets rules-directory map a bound session's paths to the main checkout", () => {
    toggles.set("rulesDirectory.enabled", true);
    const h = fakePi();
    factoryOf("local:rules-directory", boundRegistry())(h.pi as never);
    h.handlers.get("tool_result")!(
      {
        type: "tool_result",
        toolName: "read",
        toolCallId: "call-1",
        input: { path: join(base, "wt", "feature", "packages", "x", "a.ts") },
        content: [],
        isError: false,
      },
      h.ctx,
    );
    expect(h.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.sendMessage.mock.calls[0]![0].details.path).toBe("main/packages/x/a.ts");
  });

  it("lets workspace-sandbox hand shell-review the readout of a bound session", async () => {
    toggles.set("workspaceSandbox.enabled", true);
    toggles.set("workspaceSandbox.shellReview", true);
    folders.list = [{ fsPath: base, name: "root" }];
    const registry = boundRegistry();
    const h = fakePi();
    factoryOf("local:workspace-sandbox", registry)(h.pi as never);
    const body = "ls";
    await h.handlers.get("tool_call")!(
      {
        toolName: "bash",
        input: { command: `${buildShellPreamble("bash", join(base, "wt", "feature"))}${body}` },
      },
      h.ctx,
    );
    expect(reviewCalls).toHaveLength(1);
    expect(reviewCalls[0]!.worktree).toEqual({ readout: registry, exemptionCommand: body });
  });
});
