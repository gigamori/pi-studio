import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import {
  type MockInstance,
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  type AgentSession,
  type ExtensionFactory,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
  createCodemodeExtension,
} from "@earendil-works/pi-coding-agent";
import { type Platform, registerPlatform } from "../core/platform.ts";
import {
  BLOCK_REASON_FIRST_LINE,
  NESTED_AGENTS_MD_CUSTOM_TYPE,
  buildBlockReason,
  createNestedAgentsMdExtension,
  displayPath,
} from "./nested-agents-md.ts";
import { WORKTREE_BINDING_CUSTOM_TYPE } from "./worktree-binding-core.ts";
import { buildShellPreamble } from "./worktree-binding-guard.ts";
import { WorktreeBindingRegistry } from "./worktree-binding-registry.ts";
import { createWorktreeBindingExtension } from "./worktree-binding.ts";
import {
  type Fixture,
  makeFixture,
  removeTree,
  writeText,
} from "./worktree-binding-test-support.ts";

type Line = { role: string; text: string };
type Reply = ReturnType<typeof fauxAssistantMessage>;

const AGENTS_BODY = "AGENTS-BODY-6c0e1d";

let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
let dirs: string[];
let rigs: Rig[];
let consoleError: MockInstance<typeof console.error>;
let runnerErrors: string[][];

beforeAll(() => {
  registerPlatform({ ui: { notify: () => undefined } } as unknown as Platform);
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_OFFLINE = "1";
});

afterAll(() => {
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
});

beforeEach(() => {
  dirs = [];
  rigs = [];
  runnerErrors = [];
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  for (const rig of rigs) rig.session.dispose();
  expect(runnerErrors.flat()).toEqual([]);
  expect(
    consoleError.mock.calls.filter((call) => String(call[0]).includes("[nested-agents-md]")),
    "a handler of the extension that throws is logged and let through, so only this shows none threw",
  ).toEqual([]);
  consoleError.mockRestore();
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function put(root: string, files: Record<string, string>): void {
  for (const [relative, body] of Object.entries(files)) {
    const target = join(root, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c: any) => (c?.type === "text" ? c.text : "")).join("");
}

function lineOf(message: any): Line {
  const sections =
    message.role === "system" && message.sections
      ? Object.values(message.sections)
          .filter((v): v is string => typeof v === "string")
          .join("\n")
      : "";
  return {
    role: message.role,
    text: [textOf(message.content), sections].filter((part) => part !== "").join("\n"),
  };
}

const occurrences = (text: string, needle: string) => text.split(needle).length - 1;
const countIn = (request: Line[], needle: string) =>
  request.reduce((total, line) => total + occurrences(line.text, needle), 0);

const toolUse = (...calls: Array<ReturnType<typeof fauxToolCall>>) =>
  fauxAssistantMessage(calls, { stopReason: "toolUse" });
const readCall = (path: string, id: string) => fauxToolCall("read", { path }, { id });
const editEdits = [{ oldText: "= 1;", newText: "= 2;" }];
const editCall = (path: string, id: string) =>
  fauxToolCall("edit", { path, edits: editEdits }, { id });

interface Rig {
  session: AgentSession;
  faux: ReturnType<typeof fauxProvider>;
  requests: Line[][];
  order: string[];
  step(reply: Reply): (context: { messages: unknown[] }) => Reply;
  result(toolCallId: string): { text: string; isError: boolean; message: any };
  blocked(toolCallId: string): boolean;
  notices(): Array<{
    details: { files: string[]; path: string; toolCallId: string };
    content: unknown;
  }>;
}

interface StartOptions {
  cwd: string;
  factories?: ExtensionFactory[];
  sessionManager?: SessionManager;
  settingsManager?: SettingsManager;
  binding?: { root: string; commonDir: string };
  toolExecution?: "sequential" | "parallel";
  withExtension?: boolean;
  registry?: WorktreeBindingRegistry;
}

function orderProbe(order: string[]): ExtensionFactory {
  return (pi) => {
    const on = pi.on.bind(pi) as (event: string, handler: (event: any) => undefined) => void;
    for (const name of ["tool_call", "tool_execution_start", "tool_result"]) {
      on(name, (event: any) => {
        order.push(`${name}:${event.toolCallId}`);
        return undefined;
      });
    }
  };
}

const sequentialStub: ExtensionFactory = (pi) => {
  pi.registerTool({
    name: "bind_worktree",
    label: "bind_worktree",
    description: "Stub with the real tool's execution mode.",
    parameters: { type: "object", properties: {} },
    executionMode: "sequential",
    execute: async () => ({ content: [{ type: "text", text: "stub" }], details: undefined }),
  } as never);
};

type ShellTool = "bash" | "powershell";
interface ShellCall {
  tool: ShellTool;
  command: string;
}

const SHELL_TOOLS: readonly ShellTool[] = ["bash", "powershell"];
const STUB_OUTPUT = "STUB-RAN-5b3f";

const shellStubs =
  (received: ShellCall[]): ExtensionFactory =>
  (pi) => {
    for (const tool of SHELL_TOOLS) {
      pi.registerTool({
        name: tool,
        label: tool,
        description: `Stub of ${tool}: records the command and starts no shell.`,
        parameters: {
          type: "object",
          properties: { command: { type: "string" } },
          required: ["command"],
        },
        execute: async (_toolCallId: string, params: { command: string }) => {
          received.push({ tool, command: params.command });
          return { content: [{ type: "text", text: STUB_OUTPUT }], details: undefined };
        },
      } as never);
    }
  };

const shellCall = (tool: ShellTool, command: string, id: string) =>
  fauxToolCall(tool, { command }, { id });

function useShellStubs(rig: Rig): void {
  rig.session.setActiveToolsByName([
    ...new Set([...rig.session.getActiveToolNames(), ...SHELL_TOOLS]),
  ]);
  expect(rig.session.getActiveToolNames()).toEqual(expect.arrayContaining([...SHELL_TOOLS]));
  for (const tool of SHELL_TOOLS) {
    expect(
      rig.session.getAllTools().find((info) => info.name === tool)?.sourceInfo.source,
      `the registered stub replaces the built-in ${tool}`,
    ).not.toBe("builtin");
  }
}

async function start(options: StartOptions): Promise<Rig> {
  const agentDir = join(options.cwd, "..", `agent-${rigs.length}-${Date.now()}`);
  mkdirSync(agentDir, { recursive: true });
  dirs.push(agentDir);
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const faux = fauxProvider({ provider: "faux" });
  const requests: Line[][] = [];
  const order: string[] = [];
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const factories: ExtensionFactory[] = [orderProbe(order)];
  if (options.registry) {
    factories.push(createWorktreeBindingExtension({ context: "main", registry: options.registry }));
  }
  if (options.withExtension !== false) {
    factories.push(createNestedAgentsMdExtension({ worktreeBindings: options.registry }));
  }
  factories.push(...(options.factories ?? []));
  const services = await createAgentSessionServices({
    cwd: options.cwd,
    agentDir,
    modelRuntime: runtime,
    ...(options.settingsManager ? { settingsManager: options.settingsManager } : {}),
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: factories,
    },
  });
  const sessionManager = options.sessionManager ?? SessionManager.inMemory(options.cwd);
  if (options.binding) {
    sessionManager.appendCustomEntry(WORKTREE_BINDING_CUSTOM_TYPE, options.binding);
  }
  const { session } = await createAgentSessionFromServices({
    services,
    model: faux.getModel(),
    sessionManager,
  });
  if (options.toolExecution) session.agent.toolExecution = options.toolExecution;
  const errors: string[] = [];
  await session.bindExtensions({
    mode: "rpc",
    onError: (error) => {
      errors.push(`${error.event}: ${error.error}`);
    },
  });
  const rig: Rig = {
    session,
    faux,
    requests,
    order,
    step: (reply) => (context) => {
      requests.push(context.messages.map(lineOf));
      return reply;
    },
    result: (toolCallId) => {
      const message = session.messages.find(
        (m: any) => m.role === "toolResult" && m.toolCallId === toolCallId,
      ) as any;
      return { text: textOf(message?.content), isError: message?.isError === true, message };
    },
    blocked: (toolCallId) => {
      const { text, isError } = rig.result(toolCallId);
      return isError && text.startsWith(BLOCK_REASON_FIRST_LINE);
    },
    notices: () =>
      session.sessionManager
        .getEntries()
        .filter(
          (entry: any) =>
            entry.type === "custom_message" && entry.customType === NESTED_AGENTS_MD_CUSTOM_TYPE,
        ) as never,
  };
  rigs.push(rig);
  runnerErrors.push(errors);
  return rig;
}

describe("nested-agents-md in a pi session driven by the faux provider", () => {
  let root: string;
  let repo: string;
  let fileF: string;
  let fileX: string;
  let fileY: string;

  beforeEach(() => {
    root = tempDir("nested-agents-md-it-");
    repo = join(root, "repo");
    put(root, {
      "repo/AGENTS.md": `${AGENTS_BODY}\n`,
      "repo/src/x.ts": "export const x = 1;\n",
      "repo/src/y.ts": "export const y = 1;\n",
    });
    fileF = join(repo, "AGENTS.md");
    fileX = join(repo, "src", "x.ts");
    fileY = join(repo, "src", "y.ts");
  });

  const content = (file: string) => readFileSync(file, "utf8");
  const edited = (file: string) => content(file).includes("= 2;");
  const reasonForF = () => buildBlockReason([fileF]);

  it("blocks the edit of a parallel [read F, edit X], and lets the same edit through in the next response", async () => {
    const rig = await start({ cwd: root });
    rig.faux.setResponses([
      rig.step(toolUse(readCall("repo/AGENTS.md", "call-1"), editCall("repo/src/x.ts", "call-2"))),
      rig.step(toolUse(editCall("repo/src/x.ts", "call-3"))),
      rig.step(fauxAssistantMessage("done")),
    ]);
    await rig.session.prompt("go");

    expect(rig.order.indexOf("tool_call:call-2")).toBeGreaterThanOrEqual(0);
    expect(
      rig.order.indexOf("tool_call:call-2"),
      "parallel batch: the edit is judged before the read's result exists",
    ).toBeLessThan(rig.order.indexOf("tool_result:call-1"));

    expect(rig.requests).toHaveLength(3);
    expect(rig.result("call-1").isError).toBe(false);
    expect(rig.blocked("call-2")).toBe(true);
    expect(rig.result("call-2").text).toBe(reasonForF());
    expect(countIn(rig.requests[1]!, BLOCK_REASON_FIRST_LINE)).toBe(1);
    expect(countIn(rig.requests[1]!, displayPath(fileF))).toBeGreaterThanOrEqual(1);
    expect(
      rig.result("call-3").isError,
      "the read of F is in a response before call-3's, so F counts as read",
    ).toBe(false);
    expect(edited(fileX)).toBe(true);
    expect(rig.notices()).toEqual([]);
  });

  it("blocks again a [read F, edit X] that follows a block, and passes the edit in the response after", async () => {
    const rig = await start({ cwd: root });
    rig.faux.setResponses([
      rig.step(toolUse(editCall("repo/src/x.ts", "call-1"))),
      rig.step(toolUse(readCall("repo/AGENTS.md", "call-2"), editCall("repo/src/x.ts", "call-3"))),
      rig.step(toolUse(editCall("repo/src/x.ts", "call-4"))),
      rig.step(fauxAssistantMessage("done")),
    ]);
    await rig.session.prompt("go");

    expect(rig.requests).toHaveLength(4);
    expect(rig.blocked("call-1")).toBe(true);
    expect(rig.result("call-2").isError).toBe(false);
    expect(
      rig.blocked("call-3"),
      "call-1's block record does not let call-3 through: F is read in call-3's own response",
    ).toBe(true);
    expect(rig.result("call-3").text).toBe(reasonForF());
    expect(
      rig.result("call-4").isError,
      "the read of F is in a response before call-4's, so F counts as read",
    ).toBe(false);
    expect(edited(fileX)).toBe(true);
  });

  it("lets an edit through when the response after a block repeats it without reading", async () => {
    const rig = await start({ cwd: root });
    rig.faux.setResponses([
      rig.step(toolUse(editCall("repo/src/x.ts", "call-1"))),
      rig.step(toolUse(editCall("repo/src/x.ts", "call-2"))),
      rig.step(fauxAssistantMessage("done")),
    ]);
    await rig.session.prompt("go");

    expect(rig.requests).toHaveLength(3);
    expect(rig.blocked("call-1")).toBe(true);
    expect(rig.result("call-2").isError).toBe(false);
    expect(edited(fileX)).toBe(true);
    expect(
      rig.session.messages.some((m: any) => m.role === "toolResult" && m.toolName === "read"),
      "call-2 passes on call-1's block record alone, with F never read",
    ).toBe(false);
  });

  it("blocks both of two edits on the same candidate in one response, and passes both when repeated", async () => {
    const rig = await start({ cwd: root });
    rig.faux.setResponses([
      rig.step(toolUse(editCall("repo/src/x.ts", "call-1"), editCall("repo/src/y.ts", "call-2"))),
      rig.step(toolUse(editCall("repo/src/x.ts", "call-3"), editCall("repo/src/y.ts", "call-4"))),
      rig.step(fauxAssistantMessage("done")),
    ]);
    await rig.session.prompt("go");

    expect(rig.blocked("call-1")).toBe(true);
    expect(rig.result("call-1").text).toBe(reasonForF());
    expect(
      rig.blocked("call-2"),
      "call-1's block is in the same response, so it is no record for call-2",
    ).toBe(true);
    expect(rig.result("call-2").text).toBe(reasonForF());
    expect(rig.result("call-3").isError).toBe(false);
    expect(rig.result("call-4").isError).toBe(false);
    expect(edited(fileX)).toBe(true);
    expect(edited(fileY)).toBe(true);
  });

  describe("a bash or powershell call, run by a stub tool in place of the built-in one", () => {
    const startShell = async (options: Partial<StartOptions> = {}) => {
      const received: ShellCall[] = [];
      const rig = await start({ cwd: root, ...options, factories: [shellStubs(received)] });
      useShellStubs(rig);
      return { rig, received };
    };

    it("blocks a bash call that moves into a directory with an unread AGENTS.md, and runs it when it is made again in the next response", async () => {
      const { rig, received } = await startShell();
      rig.faux.setResponses([
        rig.step(toolUse(shellCall("bash", "cd repo && git status", "call-1"))),
        rig.step(toolUse(shellCall("bash", "cd repo && git status", "call-2"))),
        rig.step(fauxAssistantMessage("done")),
      ]);
      await rig.session.prompt("go");

      expect(rig.requests).toHaveLength(3);
      expect(rig.blocked("call-1")).toBe(true);
      expect(rig.result("call-1").text).toBe(reasonForF());
      expect(rig.result("call-2")).toMatchObject({ isError: false, text: STUB_OUTPUT });
      expect(
        received,
        "the blocked call never reaches the tool; the repeated one does, unchanged",
      ).toEqual([{ tool: "bash", command: "cd repo && git status" }]);
    });

    it("blocks a bash call whose directory comes from the shellCommandPrefix, and runs it when it is made again in the next response", async () => {
      const { rig, received } = await startShell({
        settingsManager: SettingsManager.inMemory({ shellCommandPrefix: "cd repo" }),
      });
      rig.faux.setResponses([
        rig.step(toolUse(shellCall("bash", "git status", "call-1"))),
        rig.step(toolUse(shellCall("bash", "git status", "call-2"))),
        rig.step(fauxAssistantMessage("done")),
      ]);
      await rig.session.prompt("go");

      expect(
        rig.blocked("call-1"),
        "the command alone moves nowhere, so only the prefix puts repo among the directories it reaches",
      ).toBe(true);
      expect(rig.result("call-1").text).toBe(reasonForF());
      expect(rig.result("call-2").isError).toBe(false);
      expect(
        received,
        "the stub gets the command as written; the prefix is added by the built-in tool this stub replaces",
      ).toEqual([{ tool: "bash", command: "git status" }]);
    });

    it("blocks a powershell call that moves into a directory with an unread AGENTS.md, and runs it when it is made again in the next response", async () => {
      const { rig, received } = await startShell();
      rig.faux.setResponses([
        rig.step(toolUse(shellCall("powershell", "Set-Location repo; git status", "call-1"))),
        rig.step(toolUse(shellCall("powershell", "Set-Location repo; git status", "call-2"))),
        rig.step(fauxAssistantMessage("done")),
      ]);
      await rig.session.prompt("go");

      expect(rig.requests).toHaveLength(3);
      expect(rig.blocked("call-1")).toBe(true);
      expect(rig.result("call-1").text).toBe(reasonForF());
      expect(rig.result("call-2")).toMatchObject({ isError: false, text: STUB_OUTPUT });
      expect(received).toEqual([{ tool: "powershell", command: "Set-Location repo; git status" }]);
    });
  });

  describe("a batch that runs one call at a time", () => {
    const replies = (rig: Rig, firstCalls: Array<ReturnType<typeof fauxToolCall>>) => [
      rig.step(toolUse(...firstCalls)),
      rig.step(toolUse(editCall("repo/src/x.ts", "call-next"))),
      rig.step(fauxAssistantMessage("done")),
    ];

    it("blocks the edit of [bind_worktree, read F, edit X]: a tool with executionMode sequential makes the response sequential", async () => {
      const rig = await start({ cwd: root, factories: [sequentialStub] });
      rig.faux.setResponses(
        replies(rig, [
          fauxToolCall("bind_worktree", {}, { id: "call-0" }),
          readCall("repo/AGENTS.md", "call-1"),
          editCall("repo/src/x.ts", "call-2"),
        ]),
      );
      await rig.session.prompt("go");

      expect(rig.order.indexOf("tool_result:call-1")).toBeGreaterThanOrEqual(0);
      expect(
        rig.order.indexOf("tool_result:call-1"),
        "sequential batch: the read's result is saved before the edit is judged",
      ).toBeLessThan(rig.order.indexOf("tool_call:call-2"));
      expect(rig.requests).toHaveLength(3);
      expect(rig.result("call-1").isError).toBe(false);
      expect(
        rig.blocked("call-2"),
        "the read of F is saved, but it is in the edit's own response, so F does not count as read",
      ).toBe(true);
      expect(rig.result("call-2").text).toBe(reasonForF());
      expect(
        rig.result("call-next").isError,
        "the read of F is in a response before call-next's, so F counts as read",
      ).toBe(false);
      expect(edited(fileX)).toBe(true);
    });

    it("blocks the edit of [read F, edit X] when the agent's toolExecution is sequential", async () => {
      const rig = await start({ cwd: root, toolExecution: "sequential" });
      rig.faux.setResponses(
        replies(rig, [readCall("repo/AGENTS.md", "call-1"), editCall("repo/src/x.ts", "call-2")]),
      );
      await rig.session.prompt("go");

      expect(
        rig.order.indexOf("tool_result:call-1"),
        "toolExecution sequential: the read's result is saved before the edit is judged",
      ).toBeLessThan(rig.order.indexOf("tool_call:call-2"));
      expect(rig.requests).toHaveLength(3);
      expect(
        rig.blocked("call-2"),
        "the read of F is saved, but it is in the edit's own response, so F does not count as read",
      ).toBe(true);
      expect(rig.result("call-2").text).toBe(reasonForF());
      expect(
        rig.result("call-next").isError,
        "the read of F is in a response before call-next's, so F counts as read",
      ).toBe(false);
      expect(edited(fileX)).toBe(true);
    });
  });

  it("blocks again after compaction removes the record of the block", async () => {
    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 1 },
    });
    const rig = await start({ cwd: root, settingsManager });
    rig.faux.setResponses([
      rig.step(toolUse(editCall("repo/src/x.ts", "call-1"))),
      rig.step(fauxAssistantMessage("done")),
    ]);
    await rig.session.prompt("first");
    expect(rig.blocked("call-1")).toBe(true);

    rig.faux.setResponses([rig.step(fauxAssistantMessage("a summary"))]);
    await rig.session.compact();
    const kept = rig.session.sessionManager
      .buildSessionProjection()
      .entries.flatMap((entry) => entry.messages)
      .filter((m: any) => m.role === "toolResult");
    expect(kept, "compaction drops the block's tool result from the session's projection").toEqual(
      [],
    );

    rig.faux.setResponses([
      rig.step(toolUse(editCall("repo/src/x.ts", "call-2"))),
      rig.step(toolUse(editCall("repo/src/x.ts", "call-3"))),
      rig.step(fauxAssistantMessage("done")),
    ]);
    await rig.session.prompt("second");

    expect(
      rig.blocked("call-2"),
      "with call-1's block gone from the projection, call-2 has no record",
    ).toBe(true);
    expect(rig.result("call-2").text).toBe(reasonForF());
    expect(
      rig.result("call-3").isError,
      "call-2's block is a record again, so call-3 goes through",
    ).toBe(false);
    expect(edited(fileX)).toBe(true);
  });

  it("keeps the record of a block after the session is reopened from its file", async () => {
    const sessionDir = join(root, "sessions");
    mkdirSync(sessionDir, { recursive: true });
    const first = await start({
      cwd: root,
      sessionManager: SessionManager.create(root, sessionDir),
    });
    first.faux.setResponses([
      first.step(toolUse(editCall("repo/src/x.ts", "call-1"))),
      first.step(fauxAssistantMessage("done")),
    ]);
    await first.session.prompt("first");
    expect(first.blocked("call-1")).toBe(true);
    const file = first.session.sessionManager.getSessionFile();
    expect(file).toBeDefined();
    first.session.dispose();

    const reopened = await start({
      cwd: root,
      sessionManager: SessionManager.open(file!, sessionDir),
    });
    expect(reopened.session.sessionId).toBe(first.session.sessionId);
    expect(
      reopened.blocked("call-1"),
      "the block's tool result is in the reopened session's messages",
    ).toBe(true);
    reopened.faux.setResponses([
      reopened.step(toolUse(editCall("repo/src/x.ts", "call-2"))),
      reopened.step(fauxAssistantMessage("done")),
    ]);
    await reopened.session.prompt("second");

    expect(
      reopened.result("call-2").isError,
      "a new extension instance has no memory of call-1, so only the session's tool result lets call-2 through",
    ).toBe(false);
    expect(edited(fileX)).toBe(true);
  });

  describe("a notice for a read", () => {
    it("sends one notice for two reads in one parallel batch", async () => {
      const rig = await start({ cwd: root });
      rig.faux.setResponses([
        rig.step(toolUse(readCall("repo/src/x.ts", "call-1"), readCall("repo/src/y.ts", "call-2"))),
        rig.step(fauxAssistantMessage("done")),
      ]);
      await rig.session.prompt("go");

      expect(rig.order.indexOf("tool_call:call-2")).toBeLessThan(
        rig.order.indexOf("tool_result:call-1"),
      );
      expect(rig.requests).toHaveLength(2);
      const notices = rig.notices();
      expect(notices).toHaveLength(1);
      expect(notices[0]!.details.files).toEqual([displayPath(fileF)]);
      expect(countIn(rig.requests[1]!, `<nested-agents-md trigger="read"`)).toBe(1);
      expect(countIn(rig.requests[1]!, `- ${displayPath(fileF)}`)).toBe(1);
      expect(countIn(rig.requests[0]!, `<nested-agents-md trigger=`)).toBe(0);
    });

    it("sends one notice for two reads in a sequential batch, where the first notice is not in the session yet", async () => {
      const rig = await start({ cwd: root, toolExecution: "sequential" });
      rig.faux.setResponses([
        rig.step(toolUse(readCall("repo/src/x.ts", "call-1"), readCall("repo/src/y.ts", "call-2"))),
        rig.step(fauxAssistantMessage("done")),
      ]);
      await rig.session.prompt("go");

      expect(rig.order.indexOf("tool_result:call-1")).toBeLessThan(
        rig.order.indexOf("tool_call:call-2"),
      );
      expect(rig.notices()).toHaveLength(1);
      expect(countIn(rig.requests[1]!, `- ${displayPath(fileF)}`)).toBe(1);
    });

    it("sends no notice when the response also reads the file, and none again for a later read in the same session", async () => {
      const rig = await start({ cwd: root });
      rig.faux.setResponses([
        rig.step(
          toolUse(readCall("repo/AGENTS.md", "call-1"), readCall("repo/src/x.ts", "call-2")),
        ),
        rig.step(toolUse(readCall("repo/src/y.ts", "call-3"))),
        rig.step(fauxAssistantMessage("done")),
      ]);
      await rig.session.prompt("go");

      expect(rig.notices()).toEqual([]);
    });

    it("does not stand in for a read: the edit after a notice is blocked", async () => {
      const rig = await start({ cwd: root });
      rig.faux.setResponses([
        rig.step(toolUse(readCall("repo/src/x.ts", "call-1"))),
        rig.step(toolUse(editCall("repo/src/x.ts", "call-2"))),
        rig.step(toolUse(editCall("repo/src/x.ts", "call-3"))),
        rig.step(fauxAssistantMessage("done")),
      ]);
      await rig.session.prompt("go");

      expect(rig.notices()).toHaveLength(1);
      expect(rig.blocked("call-2")).toBe(true);
      expect(rig.result("call-3").isError).toBe(false);
    });
  });

  describe("an edit a codemode script makes (the real codemode tool)", () => {
    const codemodeCall = (path: string, id: string) =>
      fauxToolCall(
        "codemode",
        {
          code: `try { await tools.edit({ path: ${JSON.stringify(path)}, edits: ${JSON.stringify(editEdits)} }); return "EDIT-OK"; } catch (e) { return "EDIT-FAILED"; }`,
        },
        { id },
      );

    const startWithCodemode = async () => {
      const rig = await start({ cwd: root, factories: [createCodemodeExtension()] });
      rig.session.setActiveToolsByName([...rig.session.getActiveToolNames(), "codemode"]);
      expect(rig.session.getActiveToolNames()).toContain("codemode");
      return rig;
    };

    const nestedCallsOf = (rig: Rig, toolCallId: string) =>
      (rig.result(toolCallId).message?.nestedCalls?.calls ?? []) as Array<Record<string, unknown>>;

    it("is blocked inside the script, and the script run again in the next response goes through", async () => {
      const rig = await startWithCodemode();
      rig.faux.setResponses([
        rig.step(toolUse(codemodeCall(fileX, "call-1"))),
        rig.step(toolUse(codemodeCall(fileX, "call-2"))),
        rig.step(fauxAssistantMessage("done")),
      ]);
      await rig.session.prompt("go");

      expect(rig.requests).toHaveLength(3);
      expect(
        rig.order,
        "the script's edit goes through the tool_call pipeline as a call of the codemode call",
      ).toContain("tool_call:call-1/1");
      expect(rig.result("call-1").isError).toBe(false);
      expect(rig.result("call-1").text).toContain("EDIT-FAILED");
      expect(
        rig.result("call-1").text,
        "the script does not print the reason, so the block can be read back only from nestedCalls",
      ).not.toContain(BLOCK_REASON_FIRST_LINE);
      expect(nestedCallsOf(rig, "call-1")).toEqual([
        expect.objectContaining({
          id: "call-1/1",
          name: "edit",
          status: "error",
          error: reasonForF(),
        }),
      ]);

      expect(rig.order).toContain("tool_call:call-2/1");
      expect(rig.result("call-2").text).toContain("EDIT-OK");
      expect(nestedCallsOf(rig, "call-2")).toEqual([
        expect.objectContaining({ id: "call-2/1", name: "edit", status: "ok" }),
      ]);
      expect(edited(fileX)).toBe(true);
      expect(
        rig.session.messages.some((m: any) => m.role === "toolResult" && m.toolName === "read"),
        "the run in the next response passes on the block recorded in call-1's nestedCalls, with F never read",
      ).toBe(false);
    });

    it("is blocked again when the script runs in the same response as a read of F", async () => {
      const rig = await startWithCodemode();
      rig.faux.setResponses([
        rig.step(toolUse(codemodeCall(fileX, "call-1"))),
        rig.step(toolUse(readCall("repo/AGENTS.md", "call-2"), codemodeCall(fileX, "call-3"))),
        rig.step(toolUse(codemodeCall(fileX, "call-4"))),
        rig.step(fauxAssistantMessage("done")),
      ]);
      await rig.session.prompt("go");

      expect(rig.result("call-1").text).toContain("EDIT-FAILED");
      expect(rig.result("call-2").isError).toBe(false);
      expect(
        rig.result("call-3").text,
        "F is read in the response of the script's outer call, so call-1's record does not let the edit through",
      ).toContain("EDIT-FAILED");
      expect(nestedCallsOf(rig, "call-3")).toEqual([
        expect.objectContaining({ id: "call-3/1", status: "error", error: reasonForF() }),
      ]);
      expect(rig.result("call-4").text).toContain("EDIT-OK");
      expect(edited(fileX)).toBe(true);
    });
  });
});

describe("nested-agents-md in a session bound to a worktree", () => {
  let fx: Fixture;
  let registry: WorktreeBindingRegistry;

  beforeAll(() => {
    fx = makeFixture("nested-agents-md-bound-");
    writeText(join(fx.b, "AGENTS.md"), `B-${AGENTS_BODY}\n`);
    writeText(join(fx.main, "AGENTS.md"), `MAIN-${AGENTS_BODY}\n`);
  }, 60_000);

  afterAll(async () => {
    await removeTree(fx.root);
  });

  beforeEach(() => {
    registry = new WorktreeBindingRegistry();
    writeText(join(fx.b, "src", "a.ts"), "export const a = 1;\n");
  });

  const bound = async (factories?: ExtensionFactory[]) => {
    const rig = await start({
      cwd: fx.root,
      registry,
      binding: { root: fx.b, commonDir: fx.commonDir },
      ...(factories ? { factories } : {}),
    });
    expect(
      registry.lookup(rig.session.sessionId),
      "the worktree-binding extension resolves the session's recorded binding to B",
    ).toMatchObject({ kind: "bound", root: fx.b });
    return rig;
  };

  const fileInB = () => join(fx.b, "AGENTS.md");
  const srcInB = () => join(fx.b, "src", "a.ts");
  const slashed = (absolute: string) => absolute.split(sep).join("/");
  const storedPathOf = (rig: Rig, toolCallId: string) =>
    rig.session.messages
      .flatMap((m: any) => (m.role === "assistant" && Array.isArray(m.content) ? m.content : []))
      .find((c: any) => c.type === "toolCall" && c.id === toolCallId)?.arguments?.path;

  it("notices B's AGENTS.md by its absolute path for a read through a B-relative path", async () => {
    const rig = await bound();
    rig.faux.setResponses([
      rig.step(toolUse(readCall("src/a.ts", "call-1"))),
      rig.step(fauxAssistantMessage("done")),
    ]);
    await rig.session.prompt("go");

    expect(rig.result("call-1").text).toContain("export const a = 1;");
    const notices = rig.notices();
    expect(notices).toHaveLength(1);
    expect(
      notices[0]!.details.files,
      "the notice names B's AGENTS.md by its absolute path with / separators",
    ).toEqual([slashed(fileInB())]);
    expect(isAbsolute(fileInB())).toBe(true);
    expect(notices[0]!.details.path).toBe(slashed(srcInB()));
    expect(countIn(rig.requests[1]!, `- ${slashed(fileInB())}`)).toBe(1);
    expect(countIn(rig.requests[1]!, displayPath(join(fx.main, "AGENTS.md")))).toBe(0);
  });

  it("counts a read of AGENTS.md through a B-relative path as read, for the edit through a B-relative path", async () => {
    const rig = await bound();
    rig.faux.setResponses([
      rig.step(toolUse(readCall("AGENTS.md", "call-1"))),
      rig.step(toolUse(editCall("src/a.ts", "call-2"))),
      rig.step(fauxAssistantMessage("done")),
    ]);
    await rig.session.prompt("go");

    expect(rig.requests).toHaveLength(3);
    expect(
      storedPathOf(rig, "call-1"),
      "the session keeps the read's path as the model wrote it, before the binding rewrites it",
    ).toBe("AGENTS.md");
    expect(
      rig.result("call-1").text,
      "the read resolves against B, whose AGENTS.md differs from the main checkout's",
    ).toContain(`B-${AGENTS_BODY}`);
    expect(
      rig.result("call-2").isError,
      "no block precedes call-2, so it passes only because the B-relative read counts as a read of B's AGENTS.md",
    ).toBe(false);
    expect(readFileSync(srcInB(), "utf8")).toContain("= 2;");
    expect(readFileSync(join(fx.main, "src", "a.ts"), "utf8")).toContain("= 1;");
  });

  it("blocks the edit of a bound session that has not read B's AGENTS.md, naming B's path", async () => {
    const rig = await bound();
    rig.faux.setResponses([
      rig.step(toolUse(editCall("src/a.ts", "call-1"))),
      rig.step(fauxAssistantMessage("done")),
    ]);
    await rig.session.prompt("go");

    expect(rig.blocked("call-1")).toBe(true);
    expect(rig.result("call-1").text).toBe(buildBlockReason([fileInB()]));
    expect(readFileSync(srcInB(), "utf8")).toContain("= 1;");
  });

  it.each(SHELL_TOOLS)(
    "blocks a bound session's %s call on B's AGENTS.md through the preamble the binding puts in front, and runs it when it is made again in the next response",
    async (tool) => {
      const received: ShellCall[] = [];
      const rig = await bound([shellStubs(received)]);
      useShellStubs(rig);
      rig.faux.setResponses([
        rig.step(toolUse(shellCall(tool, "git status", "call-1"))),
        rig.step(toolUse(shellCall(tool, "git status", "call-2"))),
        rig.step(fauxAssistantMessage("done")),
      ]);
      await rig.session.prompt("go");

      expect(rig.requests).toHaveLength(3);
      expect(
        rig.blocked("call-1"),
        "the command alone moves nowhere, so only the preamble the binding wrote puts B among the directories it reaches",
      ).toBe(true);
      expect(rig.result("call-1").text).toBe(buildBlockReason([fileInB()]));
      expect(rig.result("call-2")).toMatchObject({ isError: false, text: STUB_OUTPUT });
      expect(received, "only the repeated call reaches the tool").toHaveLength(1);
      expect(received[0]).toMatchObject({ tool });
      expect(received[0]!.command.startsWith(buildShellPreamble(tool, fx.b))).toBe(true);
      expect(received[0]!.command.endsWith("git status")).toBe(true);
    },
  );
});
