import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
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

const { buildExtensionRegistrations, getChildExtensionEntriesReader } = await import("./index.ts");
const { WorktreeBindingRegistry } = await import("./worktree-binding-registry.ts");
const { createWorktreeBindingExtension } = await import("./worktree-binding.ts");
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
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
  type ExtensionCatalogEntry,
} from "@gigamori/pi-child-session-core";
import {
  addWorktree,
  initRepo,
  makeFixture,
  removeTree,
  startRig,
  type Fixture,
  type Rig,
} from "./worktree-binding-test-support.ts";

let fx: Fixture;
let base: string;
let linked: string;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
const rigs: Rig[] = [];

beforeAll(() => {
  fx = makeFixture("worktree-binding-order-");
  base = join(fx.root, "self");
  initRepo(base);
  linked = addWorktree(base, join(base, "wt", "ob"), "order-b");
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = fx.agentDir;
  process.env.PI_OFFLINE = "1";
}, 60_000);

afterAll(async () => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
  await removeTree(fx.root);
});

afterEach(() => {
  for (const rig of rigs.splice(0)) rig.dispose();
  toggles.clear();
});

interface Seen {
  label: string;
  toolName: string;
  path: unknown;
}

function observing(factory: ExtensionFactory, label: string, log: Seen[]): ExtensionFactory {
  return (pi) =>
    factory(
      new Proxy(pi, {
        get(target, property) {
          if (property === "on") {
            return (name: string, handler: (event: any, ctx: any) => unknown) => {
              if (name !== "tool_call") return (target.on as any)(name, handler);
              return (target.on as any)(name, (event: any, ctx: any) => {
                log.push({
                  label,
                  toolName: event.toolName,
                  path: (event.input as { path?: unknown }).path,
                });
                return handler(event, ctx);
              });
            };
          }
          const value = (target as any)[property];
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    );
}

async function tableRig(log: Seen[]): Promise<Rig> {
  toggles.set("workspaceSandbox.enabled", true);
  toggles.set("protectedPaths.enabled", true);
  const { registrations } = buildExtensionRegistrations({
    worktreeBindings: new WorktreeBindingRegistry(),
    projectTrusted: true,
  } as never);
  const wanted = new Set([
    "local:worktree-binding",
    "local:workspace-sandbox",
    "local:protected-paths",
  ]);
  const factories: ExtensionFactory[] = [];
  for (const registration of registrations) {
    if (!wanted.has(registration.id)) continue;
    const factory = registration.buildFactory("main");
    if (factory) factories.push(observing(factory, registration.id, log));
  }
  const rig = await startRig({
    cwd: base,
    agentDir: fx.agentDir,
    factories,
    binding: { root: linked, commonDir: join(base, ".git") },
  });
  rigs.push(rig);
  return rig;
}

describe("the order the guard runs in among the internal extensions", () => {
  it("lets protected-paths see the rewritten path, so a write to the session directory's settings reaches the bound worktree", async () => {
    folders.list = [{ fsPath: base, name: "self" }];
    mkdirSync(join(linked, ".pi"), { recursive: true });
    const log: Seen[] = [];
    const rig = await tableRig(log);
    const outcome = await rig.call("write", {
      path: join(base, ".pi", "settings.json"),
      content: "{}\n",
    });
    expect(outcome.isError).toBe(false);
    expect(readFileSync(join(linked, ".pi", "settings.json"), "utf8")).toBe("{}\n");
    expect(existsSync(join(base, ".pi", "settings.json"))).toBe(false);
    const protectedSeen = log.filter((entry) => entry.label === "local:protected-paths");
    expect(protectedSeen.at(-1)!.path).toBe(join(linked, ".pi", "settings.json"));
    const sandboxSeen = log.filter((entry) => entry.label === "local:workspace-sandbox");
    expect(sandboxSeen.at(-1)!.path).toBe(join(linked, ".pi", "settings.json"));
  }, 60_000);

  it("hands the sandbox in a multi-root workspace an absolute path in the bound worktree for a relative path", async () => {
    folders.list = [
      { fsPath: base, name: "self" },
      { fsPath: fx.other, name: "other" },
    ];
    const log: Seen[] = [];
    const rig = await tableRig(log);
    const outcome = await rig.call("write", { path: "multi-rel.txt", content: "m\n" });
    expect(outcome.isError).toBe(false);
    expect(readFileSync(join(linked, "multi-rel.txt"), "utf8")).toBe("m\n");
    const sandboxSeen = log.filter((entry) => entry.label === "local:workspace-sandbox");
    expect(sandboxSeen.at(-1)!.path).toBe(join(linked, "multi-rel.txt"));
    const order = log.filter((entry) => entry.toolName === "write").map((entry) => entry.label);
    expect(order).toEqual([
      "local:worktree-binding",
      "local:workspace-sandbox",
      "local:protected-paths",
    ]);
    expect(log.find((entry) => entry.label === "local:worktree-binding")!.path).toBe(
      "multi-rel.txt",
    );
  }, 60_000);
});

describe("the order the guard runs in among the internal extensions of a child", () => {
  const childSessions: AgentSession[] = [];

  afterEach(() => {
    for (const session of childSessions.splice(0)) session.dispose();
  });

  async function childWrite(
    log: Seen[],
    declared: string[] | undefined,
    path: string,
  ): Promise<{ isError: boolean }> {
    toggles.set("workspaceSandbox.enabled", true);
    toggles.set("protectedPaths.enabled", true);
    folders.list = [{ fsPath: base, name: "self" }];
    const registry = new WorktreeBindingRegistry();
    const sm = SessionManager.create(base, join(fx.root, "child-order-sessions"));
    const parent = await startRig({
      cwd: base,
      agentDir: fx.agentDir,
      factories: [createWorktreeBindingExtension({ context: "main", registry })],
      binding: { root: linked, commonDir: join(base, ".git") },
      sessionManager: sm,
    });
    rigs.push(parent);
    await parent.call("ls", { path: base });
    const wanted = new Set([
      "local:worktree-binding",
      "local:workspace-sandbox",
      "local:protected-paths",
    ]);
    const entries: ExtensionCatalogEntry[] = getChildExtensionEntriesReader({
      worktreeBindings: registry,
    })()
      .filter((entry) => wanted.has(entry.id))
      .map((entry): ExtensionCatalogEntry => {
        const inline = entry.factory;
        if (!inline || typeof inline === "function") return entry;
        return {
          ...entry,
          factory: { ...inline, factory: observing(inline.factory, entry.id, log) },
        };
      });
    const selection = selectExtensions(buildCatalog(entries), declared, {
      defaultAll: true,
      warn: () => undefined,
    });
    const services = await getChildServices(new Map(), {
      cwd: base,
      systemPrompt: "",
      extensionIds: selection.ids,
      additionalExtensionPaths: selection.paths,
      extensionFactories: selection.factories,
      projectTrusted: true,
    });
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-order" }] });
    services.modelRuntime.registerNativeProvider(faux.provider);
    const child = createChildSessionManager({
      kind: "subagent",
      cwd: base,
      goal: "g",
      parent: sm,
    }).sessionManager;
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: child,
      model: faux.getModel(),
      tools: ["write"],
    });
    childSessions.push(session);
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("write", { path, content: "{}\n" } as never, { id: "child-order" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("done"),
    ]);
    await session.prompt("go");
    const result = session.messages.find(
      (entry: any) => entry.role === "toolResult" && entry.toolCallId === "child-order",
    ) as any;
    return { isError: result?.isError === true };
  }

  it.each([
    ["an empty extension list", [] as string[] | undefined],
    ["no declaration", undefined],
  ])(
    "lets protected-paths and the sandbox in a child see the rewritten path, for %s",
    async (_label, declared) => {
      mkdirSync(join(linked, ".pi"), { recursive: true });
      const log: Seen[] = [];
      const outcome = await childWrite(log, declared, join(base, ".pi", "settings.json"));
      expect(outcome.isError).toBe(false);
      expect(readFileSync(join(linked, ".pi", "settings.json"), "utf8")).toBe("{}\n");
      expect(existsSync(join(base, ".pi", "settings.json"))).toBe(false);
      const order = log.filter((entry) => entry.toolName === "write").map((entry) => entry.label);
      expect(order).toEqual([
        "local:worktree-binding",
        "local:workspace-sandbox",
        "local:protected-paths",
      ]);
      expect(log.find((entry) => entry.label === "local:protected-paths")!.path).toBe(
        join(linked, ".pi", "settings.json"),
      );
      expect(log.find((entry) => entry.label === "local:workspace-sandbox")!.path).toBe(
        join(linked, ".pi", "settings.json"),
      );
    },
    60_000,
  );
});
