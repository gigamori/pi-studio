import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../vscode-platform.ts";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  getCurrentSystemPrompt,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
  type AgentSession,
  type ExtensionAPI,
  type ExtensionFactory,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { WORKTREE_BINDING_CUSTOM_TYPE } from "./worktree-binding-core.ts";
import {
  makeFixture,
  removeTree,
  writeText,
  type Fixture,
} from "./worktree-binding-test-support.ts";

const toggles = new Map<string, unknown>();
vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: (key: string) => toggles.get(key) }),
    workspaceFolders: undefined,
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

const TABLE_ROWS = ["local:worktree-binding", "local:env-preamble", "local:rules-directory"];
const ALWAYS_RULE = "ALWAYS-ON-RULE-5d81c7";
const CONDITIONAL_RULE = "CONDITIONAL-RULE-a3f09e";
const ENV_HEADING = "## platform";
const TIME_MARKER = "[env] current time:";
const CHANGE_MARKER = "[worktree] binding changed:";
const TIME_TYPE = "workspace-sandbox-env-time";
const CHANGE_TYPE = "pi-studio-worktree-change";
const CUSTOM_TEXT = "Continue with pkg/a.ts.";

interface ProviderRequest {
  system: string;
  conversation: string;
}

interface Rig {
  session: AgentSession;
  faux: ReturnType<typeof fauxProvider>;
  requests: ProviderRequest[];
  errors: string[];
  send: (content: string) => void;
}

let fx: Fixture;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
const sessions: AgentSession[] = [];

beforeAll(() => {
  fx = makeFixture("custom-run-it-");
  writeText(join(fx.root, ".pi", "rules", "always.md"), `${ALWAYS_RULE}\n`);
  writeText(
    join(fx.root, ".pi", "rules", "pkg.md"),
    `---\npaths:\n  - "pkg/**"\n---\n${CONDITIONAL_RULE}\n`,
  );
  writeText(join(fx.root, "pkg", "a.ts"), "export const a = 1;\n");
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
  for (const session of sessions.splice(0)) session.dispose();
  toggles.clear();
});

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const p = part as { type?: unknown; text?: unknown };
      return p.type === "text" && typeof p.text === "string" ? p.text : "";
    })
    .join("\n");
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function tableFactories(
  registry: InstanceType<typeof WorktreeBindingRegistry>,
): ExtensionFactory[] {
  toggles.set("rulesDirectory.enabled", true);
  const { registrations } = buildExtensionRegistrations({
    worktreeBindings: registry,
    projectTrusted: true,
  } as never);
  const factories: ExtensionFactory[] = [];
  for (const registration of registrations) {
    if (!TABLE_ROWS.includes(registration.id)) continue;
    const factory = registration.buildFactory("main");
    if (factory)
      factories.push(
        registration.id === process.env.MUT_ROW
          ? (pi: any) =>
              factory(
                new Proxy(pi, {
                  get(t: any, p) {
                    if (p === "on")
                      return (n: string, h: any) =>
                        t.on(
                          n,
                          n === "before_agent_start"
                            ? (e: any, c: any) =>
                                h(
                                  e.messageType === "custom"
                                    ? {
                                        type: e.type,
                                        messageType: "user",
                                        prompt: textOf(e.message.content),
                                        systemPrompt: e.systemPrompt,
                                        systemPromptOptions: e.systemPromptOptions,
                                      }
                                    : e,
                                  c,
                                )
                            : h,
                        );
                    const v = t[p];
                    return typeof v === "function" ? v.bind(t) : v;
                  },
                }),
              )
          : factory,
      );
  }
  expect(factories).toHaveLength(TABLE_ROWS.length);
  return factories;
}

async function startRig(): Promise<Rig> {
  let current: AgentSession | undefined;
  const registry = new WorktreeBindingRegistry({
    requestBinding: () => "unavailable",
    bindNow: (_sessionId, data) => {
      if (!current) return "unavailable";
      current.sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, data);
      return "written";
    },
  });
  let api: ExtensionAPI | undefined;
  const sender: ExtensionFactory = (pi) => {
    api = pi;
  };
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-a" }] });
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({
    cwd: fx.root,
    agentDir: fx.agentDir,
    modelRuntime: runtime,
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: [...tableFactories(registry), sender],
    },
  });
  const { session } = await createAgentSessionFromServices({
    services,
    model: faux.getModel(),
    sessionManager: SessionManager.inMemory(fx.root),
  });
  current = session;
  sessions.push(session);
  const errors: string[] = [];
  await session.bindExtensions({
    mode: "rpc",
    onError: (error) => {
      errors.push(`${error.event}: ${error.error}`);
    },
  });
  return {
    session,
    faux,
    requests: [],
    errors,
    send: (content) => {
      if (!api) throw new Error("the sender extension was not loaded");
      api.sendMessage({ customType: "next-step", content, display: true }, { triggerTurn: true });
    },
  };
}

function script(rig: Rig, replies: AssistantMessage[]): void {
  rig.faux.setResponses(
    replies.map((reply) => (context) => {
      const messages = context.messages as readonly { role: string; content: unknown }[];
      rig.requests.push({
        system: getCurrentSystemPrompt(context.messages),
        conversation: messages
          .filter((m) => m.role !== "system")
          .map((m) => textOf(m.content))
          .join("\n"),
      });
      return reply;
    }),
  );
}

function customMessages(rig: Rig, customType: string): string[] {
  return rig.session.sessionManager
    .getEntries()
    .filter(
      (entry: SessionEntry) =>
        entry.type === "custom_message" &&
        (entry as { customType?: string }).customType === customType,
    )
    .map((entry) => textOf((entry as { content?: unknown }).content));
}

function boundRoot(rig: Rig): string {
  const entry = rig.session.sessionManager
    .getEntries()
    .filter(
      (e: SessionEntry) =>
        e.type === "custom" &&
        (e as { customType?: string }).customType === WORKTREE_BINDING_CUSTOM_TYPE,
    )
    .at(-1);
  const root = (entry as { data?: { root?: unknown } } | undefined)?.data?.root;
  if (typeof root !== "string") throw new Error("no binding entry");
  return root;
}

describe("a run started by an idle custom message, with the bundled extensions from the registration table", () => {
  it("gets the env section, the bound line and the always-on rule, but no time message, no binding change message and no conditional rule", async () => {
    const rig = await startRig();
    script(rig, [
      fauxAssistantMessage(
        [fauxToolCall("bind_worktree", { path: fx.b, reason: "work in b" }, { id: "bind-1" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("bound"),
      fauxAssistantMessage("continued"),
      fauxAssistantMessage("carried on"),
    ]);

    await rig.session.prompt("Bind the worktree, then look at pkg/a.ts.");
    const userRun = rig.requests[0]!;
    const root = boundRoot(rig);
    expect(rig.requests).toHaveLength(2);
    expect(occurrences(userRun.system, ENV_HEADING)).toBe(1);
    expect(userRun.system).toContain(ALWAYS_RULE);
    expect(userRun.system).toContain(CONDITIONAL_RULE);
    expect(userRun.system).not.toContain("This session is bound to");
    expect(customMessages(rig, TIME_TYPE)).toHaveLength(1);
    expect(customMessages(rig, CHANGE_TYPE)).toHaveLength(0);

    rig.send(CUSTOM_TEXT);
    await rig.session.waitForIdle();
    const customRun = rig.requests[2]!;
    expect(rig.requests).toHaveLength(3);
    expect(customRun.conversation).toContain(CUSTOM_TEXT);
    expect(occurrences(customRun.system, ENV_HEADING)).toBe(1);
    expect(customRun.system).toContain(`This session is bound to ${root}`);
    expect(customRun.system).toContain(ALWAYS_RULE);
    expect(customRun.system).not.toContain(CONDITIONAL_RULE);
    expect(occurrences(customRun.conversation, TIME_MARKER)).toBe(1);
    expect(occurrences(customRun.conversation, CHANGE_MARKER)).toBe(0);
    expect(customMessages(rig, TIME_TYPE)).toHaveLength(1);
    expect(customMessages(rig, CHANGE_TYPE)).toHaveLength(0);

    await rig.session.prompt("Carry on.");
    const nextUserRun = rig.requests[3]!;
    expect(rig.requests).toHaveLength(4);
    expect(nextUserRun.system).toBe(customRun.system);
    expect(customMessages(rig, TIME_TYPE)).toHaveLength(2);
    expect(customMessages(rig, CHANGE_TYPE)).toEqual([`${CHANGE_MARKER} none → ${root}`]);
    expect(occurrences(nextUserRun.conversation, CHANGE_MARKER)).toBe(1);
    expect(rig.errors).toEqual([]);
  }, 60_000);
});
