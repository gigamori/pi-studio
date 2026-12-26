import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";

const toggles = new Map<string, unknown>();
const notices = vi.hoisted(() => ({ warning: [] as string[] }));
vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: (key: string) => toggles.get(key) }),
    workspaceFolders: undefined,
  },
  window: {
    showInformationMessage: () => undefined,
    showErrorMessage: () => undefined,
    showWarningMessage: (message: string) => {
      notices.warning.push(message);
    },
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

const { getChildExtensionEntriesReader } = await import("./index.ts");
const { WorktreeBindingRegistry } = await import("./worktree-binding-registry.ts");
const { createWorktreeBindingExtension } = await import("./worktree-binding.ts");
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  getCurrentSystemPrompt,
} from "@earendil-works/pi-ai";
import {
  SessionManager,
  createAgentSessionFromServices,
  type AgentSession,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import {
  buildCatalog,
  createChildSessionManager,
  getChildServices,
  selectExtensions,
  terminateChildSession,
  type CachedServices,
} from "@gigamori/pi-child-session-core";
import { WORKTREE_BINDING_CUSTOM_TYPE } from "./worktree-binding-core.ts";
import {
  addWorktree,
  git,
  makeFixture,
  removeTree,
  startRig,
  writeText,
  type BindingData,
  type Fixture,
  type Rig,
} from "./worktree-binding-test-support.ts";

const ROW = "local:worktree-binding";
const CHILD_TOOLS = ["read", "write", "bash"];

let fx: Fixture;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
let registry: InstanceType<typeof WorktreeBindingRegistry>;
const rigs: Rig[] = [];
const childSessions: AgentSession[] = [];
const registeredServices = new WeakSet<CachedServices>();
let faux: ReturnType<typeof fauxProvider>;
let counter = 0;

interface Parent {
  rig: Rig;
  sm: SessionManager;
  id: string;
}

const parents = {} as {
  bound: Parent;
  boundTwo: Parent;
  plain: Parent;
  cleared: Parent;
};

async function startParent(
  label: string,
  binding: BindingData | undefined,
  into: InstanceType<typeof WorktreeBindingRegistry> = registry,
  handoffFrom?: string,
): Promise<Parent> {
  const sm = SessionManager.create(fx.root, join(fx.root, "sessions", label));
  if (handoffFrom !== undefined) {
    sm.appendCustomEntry("session-lineage", {
      kind: "handoff",
      parentSessionId: handoffFrom,
      parentSessionPath: "/path/to/old.jsonl",
      goal: "next goal",
    });
  }
  const rig = await startRig({
    cwd: fx.root,
    agentDir: fx.agentDir,
    factories: [createWorktreeBindingExtension({ context: "main", registry: into })],
    binding,
    sessionManager: sm,
  });
  rigs.push(rig);
  await rig.call("ls", { path: fx.projects });
  return { rig, sm, id: sm.getSessionId() };
}

beforeAll(async () => {
  fx = makeFixture("worktree-binding-child-");
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = fx.agentDir;
  process.env.PI_OFFLINE = "1";
  writeText(join(fx.b, "a.txt"), "B-copy\n");
  writeText(join(fx.t2, "a.txt"), "T2-copy\n");
  registry = new WorktreeBindingRegistry();
  faux = fauxProvider({ provider: "faux", models: [{ id: "faux-child" }] });
  parents.bound = await startParent("bound", { root: fx.b, commonDir: fx.commonDir });
  parents.boundTwo = await startParent("bound-two", { root: fx.t2, commonDir: fx.commonDir });
  parents.plain = await startParent("plain", undefined);
  parents.cleared = await startParent("cleared", { root: fx.b, commonDir: fx.commonDir });
  parents.cleared.sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: null });
}, 180_000);

afterAll(async () => {
  for (const rig of rigs.splice(0)) rig.dispose();
  registry.dispose();
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
  await removeTree(fx.root);
});

beforeEach(() => {
  toggles.clear();
  notices.warning.length = 0;
});

afterEach(() => {
  for (const session of childSessions.splice(0)) session.dispose();
});

type ChildMode = { kind: "subagent" | "skill-fork"; declared?: string[] } | { kind: "btw" };

interface Outcome {
  text: string;
  isError: boolean;
}

interface Child {
  session: AgentSession;
  sm: SessionManager;
  id: string;
  services: CachedServices;
  prompts: string[];
  seen: unknown[];
  run(specs: { name: string; args: Record<string, unknown> }[]): Promise<Outcome[]>;
}

function selectionFor(reg: InstanceType<typeof WorktreeBindingRegistry>, mode: ChildMode) {
  const entries = getChildExtensionEntriesReader({ worktreeBindings: reg })();
  const forBtw = mode.kind === "btw";
  const catalog = buildCatalog(forBtw ? entries.filter((entry) => entry.mandatory) : entries);
  const selection = selectExtensions(catalog, forBtw ? undefined : mode.declared, {
    defaultAll: true,
    warn: () => undefined,
  });
  return selection;
}

async function startChild(options: {
  parent: SessionManager;
  mode?: ChildMode;
  registry?: InstanceType<typeof WorktreeBindingRegistry>;
  cache?: Map<string, CachedServices>;
  tools?: string[];
}): Promise<Child> {
  const mode: ChildMode = options.mode ?? { kind: "subagent", declared: [] };
  const selection = selectionFor(options.registry ?? registry, mode);
  expect(selection.ids).toContain(ROW);
  const rowFactory = selection.factories.filter((entry) => entry.name === ROW);
  expect(rowFactory).toHaveLength(1);
  const seen: unknown[] = [];
  const probe: ExtensionFactory = (pi) => {
    pi.on("before_agent_start", (_event, ctx) => {
      seen.push(ctx.sessionManager);
    });
  };
  const services = await getChildServices(options.cache ?? new Map(), {
    cwd: fx.root,
    systemPrompt: "",
    extensionIds: [ROW, "probe"],
    extensionFactories: [...rowFactory, { name: "probe", factory: probe }],
    projectTrusted: true,
  });
  if (!registeredServices.has(services)) {
    registeredServices.add(services);
    services.modelRuntime.registerNativeProvider(faux.provider);
  }
  const sm =
    mode.kind === "btw"
      ? SessionManager.inMemory(fx.root, undefined, options.parent.getBranch())
      : createChildSessionManager({
          kind: mode.kind,
          cwd: fx.root,
          goal: "child goal",
          parent: options.parent,
        }).sessionManager;
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: sm,
    model: faux.getModel(),
    tools: options.tools ?? CHILD_TOOLS,
  });
  childSessions.push(session);
  const prompts: string[] = [];
  const run = async (
    specs: { name: string; args: Record<string, unknown> }[],
  ): Promise<Outcome[]> => {
    const ids = specs.map(() => `child-call-${++counter}`);
    faux.setResponses([
      (context) => {
        prompts.push(getCurrentSystemPrompt(context.messages) ?? "");
        return fauxAssistantMessage(
          specs.map((spec, index) =>
            fauxToolCall(spec.name, spec.args as never, { id: ids[index]! }),
          ),
          { stopReason: "toolUse" },
        );
      },
      fauxAssistantMessage("done"),
    ]);
    await session.prompt("go");
    return ids.map((id) => {
      const message = session.messages.find(
        (entry: any) => entry.role === "toolResult" && entry.toolCallId === id,
      ) as any;
      return {
        text: ((message?.content ?? []) as { type: string; text?: string }[])
          .map((block) => (block.type === "text" ? (block.text ?? "") : ""))
          .join("\n"),
        isError: message?.isError === true,
      };
    });
  };
  return { session, sm, id: sm.getSessionId(), services, prompts, seen, run };
}

function writeSpec(name: string, content = "c\n") {
  return { name: "write", args: { path: join(fx.main, name), content } };
}

describe("children take the binding of their parent", () => {
  it.each(["subagent", "skill-fork"] as const)(
    "a %s child writes to the bound worktree for a path in the main checkout, and its first system prompt carries the binding line",
    async (kind) => {
      const child = await startChild({ parent: parents.bound.sm, mode: { kind, declared: [] } });
      const [outcome] = await child.run([writeSpec(`child-${kind}.txt`)]);
      expect(outcome!.isError).toBe(false);
      expect(readFileSync(join(fx.b, `child-${kind}.txt`), "utf8")).toBe("c\n");
      expect(existsSync(join(fx.main, `child-${kind}.txt`))).toBe(false);
      expect(child.prompts[0]).toContain(`[worktree] This session is bound to ${fx.b} (branch b).`);
      expect(child.prompts[0]).toContain(
        "Paths into other checkouts of this repository are redirected",
      );
    },
    60_000,
  );

  it("the context of the child's extension is the child's own session manager", async () => {
    const child = await startChild({ parent: parents.bound.sm });
    await child.run([writeSpec("child-identity.txt")]);
    expect(child.seen).toHaveLength(1);
    expect(child.seen[0]).toBe(child.sm);
    expect(child.seen[0]).toBe(child.session.sessionManager);
  }, 60_000);

  it("the binding row is loaded for a child whose declaration is an empty extension list, and the child has no tool to change the binding", async () => {
    const child = await startChild({
      parent: parents.bound.sm,
      mode: { kind: "subagent", declared: [] },
      tools: [...CHILD_TOOLS, "bind_worktree"],
    });
    expect(child.session.getAllTools().map((tool) => tool.name)).not.toContain("bind_worktree");
    const [outcome] = await child.run([writeSpec("child-empty-declaration.txt")]);
    expect(outcome!.isError).toBe(false);
    expect(readFileSync(join(fx.b, "child-empty-declaration.txt"), "utf8")).toBe("c\n");
  }, 60_000);

  it("a child with a declared extension list that names other extensions still gets the binding row", async () => {
    const child = await startChild({
      parent: parents.bound.sm,
      mode: { kind: "subagent", declared: ["local:handoff"] },
    });
    const [outcome] = await child.run([writeSpec("child-declared.txt")]);
    expect(outcome!.isError).toBe(false);
    expect(existsSync(join(fx.b, "child-declared.txt"))).toBe(true);
  }, 60_000);

  it("a side child reads the bound worktree's file for the main checkout's path, from the copied entries", async () => {
    const child = await startChild({
      parent: parents.bound.sm,
      mode: { kind: "btw" },
      tools: ["read"],
    });
    const [outcome] = await child.run([{ name: "read", args: { path: join(fx.main, "a.txt") } }]);
    expect(outcome!.isError).toBe(false);
    expect(outcome!.text).toContain("B-copy");
    expect(child.prompts[0]).toContain(`[worktree] This session is bound to ${fx.b}`);
  }, 60_000);

  it("a side child of a session with no binding, and of one whose last binding entry unbinds, reads the main checkout", async () => {
    for (const parent of [parents.plain, parents.cleared]) {
      const child = await startChild({ parent: parent.sm, mode: { kind: "btw" }, tools: ["read"] });
      const [outcome] = await child.run([{ name: "read", args: { path: join(fx.main, "a.txt") } }]);
      expect(outcome!.isError).toBe(false);
      expect(outcome!.text).toContain("one");
      expect(outcome!.text).not.toContain("B-copy");
      expect(child.prompts[0]).not.toContain("[worktree]");
    }
  }, 60_000);

  it("a side child of a session /handoff made, whose old session is not registered, reads the main checkout when the session has no binding", async () => {
    const parent = await startParent("handoff-plain", undefined, registry, "old-main");
    expect(registry.lookup("old-main")).toBeUndefined();
    const child = await startChild({ parent: parent.sm, mode: { kind: "btw" }, tools: ["read"] });
    const [outcome] = await child.run([{ name: "read", args: { path: join(fx.main, "a.txt") } }]);
    expect(outcome!.isError).toBe(false);
    expect(outcome!.text).toContain("one");
    expect(outcome!.text).not.toContain("B-copy");
    expect(outcome!.text).not.toContain("parent session's worktree binding is unknown");
    expect(child.prompts[0]).not.toContain("[worktree]");
    expect(notices.warning).toEqual([]);
  }, 60_000);

  it("a side child of a session /handoff made, whose old session is not registered, reads the worktree the session is bound to", async () => {
    const parent = await startParent(
      "handoff-bound",
      { root: fx.b, commonDir: fx.commonDir },
      registry,
      "old-main",
    );
    const child = await startChild({ parent: parent.sm, mode: { kind: "btw" }, tools: ["read"] });
    const [outcome] = await child.run([{ name: "read", args: { path: join(fx.main, "a.txt") } }]);
    expect(outcome!.isError).toBe(false);
    expect(outcome!.text).toContain("B-copy");
    expect(child.prompts[0]).toContain(`[worktree] This session is bound to ${fx.b}`);
    expect(notices.warning).toEqual([]);
  }, 60_000);

  it("two parents bound to different worktrees, with children from one services bundle, each get their own parent's worktree", async () => {
    const cache = new Map<string, CachedServices>();
    const first = await startChild({ parent: parents.bound.sm, cache });
    const second = await startChild({ parent: parents.boundTwo.sm, cache });
    expect(second.services).toBe(first.services);
    await first.run([writeSpec("two-first.txt", "1\n")]);
    await second.run([writeSpec("two-second.txt", "2\n")]);
    expect(readFileSync(join(fx.b, "two-first.txt"), "utf8")).toBe("1\n");
    expect(existsSync(join(fx.t2, "two-first.txt"))).toBe(false);
    expect(readFileSync(join(fx.t2, "two-second.txt"), "utf8")).toBe("2\n");
    expect(existsSync(join(fx.b, "two-second.txt"))).toBe(false);
    expect(first.prompts[0]).toContain(`bound to ${fx.b} `);
    expect(second.prompts[0]).toContain(`bound to ${fx.t2} `);
  }, 60_000);
});

describe("children of every parent are registered, so a grandchild finds its parent", () => {
  it("a grandchild of a bound child works in the same worktree and is registered under its own id", async () => {
    const child = await startChild({ parent: parents.bound.sm });
    await child.run([writeSpec("grand-prep.txt")]);
    expect(registry.lookup(child.id)).toMatchObject({ kind: "bound", root: fx.b });
    const grandchild = await startChild({ parent: child.sm });
    const [outcome] = await grandchild.run([writeSpec("grand-child.txt", "g\n")]);
    expect(outcome!.isError).toBe(false);
    expect(readFileSync(join(fx.b, "grand-child.txt"), "utf8")).toBe("g\n");
    expect(existsSync(join(fx.main, "grand-child.txt"))).toBe(false);
    expect(registry.lookup(grandchild.id)).toMatchObject({ kind: "bound", root: fx.b });
    expect(grandchild.prompts[0]).toContain(`bound to ${fx.b} `);
  }, 60_000);

  it("a child of a session with no binding runs in the session's own directory, with no stop and no notice", async () => {
    const child = await startChild({ parent: parents.plain.sm });
    const outcomes = await child.run([
      { name: "bash", args: { command: "echo from-child > plain-child-bash.txt" } },
      writeSpec("plain-child.txt", "p\n"),
    ]);
    expect(outcomes[0]!.isError).toBe(false);
    expect(outcomes[0]!.text).not.toContain("[worktree]");
    expect(existsSync(join(fx.root, "plain-child-bash.txt"))).toBe(true);
    expect(outcomes[1]!.isError).toBe(false);
    expect(readFileSync(join(fx.main, "plain-child.txt"), "utf8")).toBe("p\n");
    expect(child.prompts[0]).not.toContain("[worktree]");
    expect(notices.warning).toEqual([]);
    expect(registry.lookup(child.id)).toEqual({ kind: "none" });
  }, 60_000);

  it("a grandchild of a child of a session with no binding also runs unstopped", async () => {
    const child = await startChild({ parent: parents.plain.sm });
    await child.run([writeSpec("plain-grand-prep.txt")]);
    const grandchild = await startChild({ parent: child.sm });
    const outcomes = await grandchild.run([
      { name: "bash", args: { command: "echo from-grandchild > plain-grand-bash.txt" } },
      writeSpec("plain-grand.txt", "q\n"),
    ]);
    expect(outcomes[0]!.isError).toBe(false);
    expect(existsSync(join(fx.root, "plain-grand-bash.txt"))).toBe(true);
    expect(outcomes[1]!.isError).toBe(false);
    expect(readFileSync(join(fx.main, "plain-grand.txt"), "utf8")).toBe("q\n");
    expect(notices.warning).toEqual([]);
  }, 60_000);

  it("a child's registration is dropped when its run is terminated and made again by its next prompt, so a grandchild still finds it", async () => {
    const child = await startChild({ parent: parents.bound.sm });
    await child.run([writeSpec("rerun-first.txt")]);
    expect(registry.lookup(child.id)?.kind).toBe("bound");
    await terminateChildSession(child.session, child.id);
    expect(registry.lookup(child.id)).toBeUndefined();
    const [again] = await child.run([writeSpec("rerun-second.txt", "r\n")]);
    expect(again!.isError).toBe(false);
    expect(readFileSync(join(fx.b, "rerun-second.txt"), "utf8")).toBe("r\n");
    expect(registry.lookup(child.id)).toMatchObject({ kind: "bound", root: fx.b });
    const grandchild = await startChild({ parent: child.sm });
    const [outcome] = await grandchild.run([writeSpec("rerun-grand.txt", "s\n")]);
    expect(outcome!.isError).toBe(false);
    expect(readFileSync(join(fx.b, "rerun-grand.txt"), "utf8")).toBe("s\n");
  }, 60_000);

  it("ending a child removes only that child's registration, never a main session's, and an id nobody registered is ignored", async () => {
    const child = await startChild({ parent: parents.bound.sm });
    const sibling = await startChild({ parent: parents.boundTwo.sm });
    await child.run([writeSpec("cleanup-a.txt")]);
    await sibling.run([writeSpec("cleanup-b.txt")]);
    await terminateChildSession({ abort: () => undefined }, "never-registered");
    await terminateChildSession({ abort: () => undefined }, parents.bound.id);
    expect(registry.lookup(parents.bound.id)).toMatchObject({ kind: "bound", root: fx.b });
    expect(registry.lookup(child.id)?.kind).toBe("bound");
    await terminateChildSession(child.session, child.id);
    expect(registry.lookup(child.id)).toBeUndefined();
    expect(registry.lookup(sibling.id)).toMatchObject({ kind: "bound", root: fx.t2 });
  }, 60_000);
});

describe("a child whose parent cannot be found", () => {
  it("stops shell calls and file calls into the repository with the reason for an unknown parent, and passes other paths, telling the user once", async () => {
    const child = await startChild({
      parent: parents.bound.sm,
      registry: new WorktreeBindingRegistry(),
    });
    const outcomes = await child.run([
      { name: "bash", args: { command: "echo hi > stub-child.txt" } },
      writeSpec("stub-child-file.txt"),
      { name: "write", args: { path: join(fx.projects, "stub-child.md"), content: "ok\n" } },
      { name: "bash", args: { command: "echo again" } },
    ]);
    expect(outcomes[0]!.isError).toBe(true);
    expect(outcomes[0]!.text).toContain("parent session's worktree binding is unknown");
    expect(existsSync(join(fx.root, "stub-child.txt"))).toBe(false);
    expect(outcomes[1]!.isError).toBe(true);
    expect(outcomes[1]!.text).toContain("parent session's worktree binding is unknown");
    expect(existsSync(join(fx.main, "stub-child-file.txt"))).toBe(false);
    expect(existsSync(join(fx.b, "stub-child-file.txt"))).toBe(false);
    expect(outcomes[2]!.isError).toBe(false);
    expect(readFileSync(join(fx.projects, "stub-child.md"), "utf8")).toBe("ok\n");
    expect(outcomes[3]!.isError).toBe(true);
    expect(notices.warning).toHaveLength(1);
    expect(notices.warning[0]).toContain("parent session's worktree binding is unknown");
    expect(child.prompts[0]).not.toContain("[worktree]");
  }, 60_000);

  it("stops the same way when the child's reader was built without any registry", async () => {
    const entries = getChildExtensionEntriesReader({})();
    const selection = selectExtensions(buildCatalog(entries), [], {
      defaultAll: true,
      warn: () => undefined,
    });
    const rowFactory = selection.factories.filter((entry) => entry.name === ROW);
    expect(rowFactory).toHaveLength(1);
    const services = await getChildServices(new Map(), {
      cwd: fx.root,
      systemPrompt: "",
      extensionIds: [ROW],
      extensionFactories: rowFactory,
      projectTrusted: true,
    });
    services.modelRuntime.registerNativeProvider(faux.provider);
    const sm = createChildSessionManager({
      kind: "subagent",
      cwd: fx.root,
      goal: "g",
      parent: parents.plain.sm,
    }).sessionManager;
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: sm,
      model: faux.getModel(),
      tools: CHILD_TOOLS,
    });
    childSessions.push(session);
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("bash", { command: "echo hi" } as never, { id: "no-registry" })],
        {
          stopReason: "toolUse",
        },
      ),
      fauxAssistantMessage("done"),
    ]);
    await session.prompt("go");
    const message = session.messages.find(
      (entry: any) => entry.role === "toolResult" && entry.toolCallId === "no-registry",
    ) as any;
    expect(message.isError).toBe(true);
    expect(JSON.stringify(message.content)).toContain(
      "parent session's worktree binding is unknown",
    );
  }, 60_000);
});

describe("a child keeps the binding it started with", () => {
  it("stops when the bound worktree is removed after the child started, and is not rebound by a later change in the parent", async () => {
    const gone = addWorktree(fx.main, join(fx.root, "wt", "gone"), "gone-branch");
    const parent = await startParent("gone", { root: gone, commonDir: fx.commonDir });
    const child = await startChild({ parent: parent.sm });
    const [first] = await child.run([writeSpec("kept-first.txt")]);
    expect(first!.isError).toBe(false);
    expect(readFileSync(join(gone, "kept-first.txt"), "utf8")).toBe("c\n");
    parent.sm.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, { root: null });
    const [second] = await child.run([writeSpec("kept-second.txt")]);
    expect(second!.isError).toBe(false);
    expect(readFileSync(join(gone, "kept-second.txt"), "utf8")).toBe("c\n");
    git(fx.main, "worktree", "remove", "--force", gone);
    const [third] = await child.run([writeSpec("kept-third.txt")]);
    expect(third!.isError).toBe(true);
    expect(third!.text).toContain(gone);
    expect(third!.text).toContain("parent session");
    expect(third!.text.split(gone).join("")).not.toContain("/worktree");
    expect(third!.text).not.toContain("bind_worktree");
    expect(existsSync(join(fx.main, "kept-third.txt"))).toBe(false);
  }, 120_000);

  it("stops a command on the root of another worktree with a reason that sends the problem to the parent, and removes nothing", async () => {
    const victim = addWorktree(fx.main, join(fx.root, "wt", "victim"), "victim-branch");
    writeText(join(victim, "keep.txt"), "other\n");
    const child = await startChild({ parent: parents.bound.sm });
    const [outcome] = await child.run([
      { name: "bash", args: { command: `rm -rf ${victim.replace(/\\/g, "/")}` } },
    ]);
    expect(outcome!.isError).toBe(true);
    expect(outcome!.text).toContain("parent session");
    expect(outcome!.text).not.toContain("/worktree");
    expect(outcome!.text).not.toContain("bind_worktree");
    expect(readFileSync(join(victim, "keep.txt"), "utf8")).toBe("other\n");
    expect(existsSync(fx.b)).toBe(true);
    expect(readFileSync(join(fx.b, "a.txt"), "utf8")).toBe("B-copy\n");
  }, 120_000);
});
