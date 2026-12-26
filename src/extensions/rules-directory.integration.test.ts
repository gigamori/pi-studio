import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CachedServices,
  getChildServices,
  releaseChildServices,
  terminateChildSession,
} from "@gigamori/pi-child-session-core";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  type ExtensionFactory,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "@earendil-works/pi-coding-agent";
import { createRulesDirectoryExtension } from "./rules-directory.ts";

vi.mock("vscode", () => ({ window: { showWarningMessage: () => undefined } }));

type Line = { role: string; text: string; toolCallId?: string };
type Request = Line[];
type InjectedDetails = { rules: string[]; toolName: string; path: string; toolCallId: string };

const MARKER = "RULE-MARKER-9f41c2";
const CONTINUE_MARKER = "CONTINUE-MARKER-3b7d";
const RULE_FILE = `---\npaths:\n  - "pkg/**"\n---\n${MARKER}\n`;

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let faux: ReturnType<typeof fauxProvider>;
let requests: Request[];
let order: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-directory-it-"));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(agentDir, { recursive: true });
  const files: Record<string, string> = {
    ".pi/rules/x.md": RULE_FILE,
    "pkg/a.ts": "export const a = 1;\n",
    "pkg/c.ts": "export const c = 3;\n",
    "other/b.ts": "export const b = 2;\n",
  };
  for (const [relative, body] of Object.entries(files)) {
    const target = join(cwd, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body);
  }
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  faux = fauxProvider({ provider: "faux" });
  requests = [];
  order = [];
});

afterEach(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  rmSync(root, { recursive: true, force: true });
});

const rulesDirectory: ExtensionFactory = createRulesDirectoryExtension({
  toolTrigger: true,
  supportClaudeRules: false,
});

const orderProbe: ExtensionFactory = (pi) => {
  const on = pi.on.bind(pi) as (event: string, handler: (event: any) => undefined) => void;
  for (const name of ["tool_execution_start", "tool_result"]) {
    on(name, (event: any) => {
      order.push(`${name}:${event.toolCallId}`);
      return undefined;
    });
  }
};

const continueOnce: ExtensionFactory = (pi) => {
  let sent = false;
  pi.on("agent_end", () => {
    if (sent) return;
    sent = true;
    pi.sendMessage({ customType: "test-continue", content: CONTINUE_MARKER, display: false });
  });
};

async function session(extensionFactories: ExtensionFactory[], settingsManager?: SettingsManager) {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    modelRuntime: runtime,
    ...(settingsManager ? { settingsManager } : {}),
    resourceLoaderOptions: {
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories,
    },
  });
  const created = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(cwd),
    model: faux.getModel(),
  });
  return created.session;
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
    ...(typeof message.toolCallId === "string" ? { toolCallId: message.toolCallId } : {}),
  };
}

type Reply = ReturnType<typeof fauxAssistantMessage>;

const step = (reply: Reply) => (context: { messages: unknown[] }) => {
  requests.push(context.messages.map(lineOf));
  return reply;
};

const toolUse = (...calls: Array<ReturnType<typeof fauxToolCall>>) =>
  fauxAssistantMessage(calls, { stopReason: "toolUse" });

const readCall = (path: string, id: string) => fauxToolCall("read", { path }, { id });

const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

const countIn = (request: Request, needle: string) =>
  request.reduce((total, line) => total + occurrences(line.text, needle), 0);

const rolesWith = (request: Request, needle: string) =>
  request.filter((line) => line.text.includes(needle)).map((line) => line.role);

const toolResultIndex = (request: Request, toolCallId: string) =>
  request.findIndex((line) => line.role === "toolResult" && line.toolCallId === toolCallId);

const ruleMessageIndex = (request: Request) =>
  request.findIndex((line) => line.role === "user" && line.text.includes(MARKER));

function injectedEntries(s: { sessionManager: { getEntries(): unknown[] } }) {
  return s.sessionManager
    .getEntries()
    .filter(
      (entry: any) => entry.type === "custom_message" && entry.customType === "rules-directory",
    ) as Array<{ details: InjectedDetails }>;
}

describe("rules-directory in a pi session driven by the faux provider", () => {
  it("injects the rule body once, after the toolResult of a read that matches the rule paths", async () => {
    const s = await session([rulesDirectory]);
    faux.setResponses([
      step(toolUse(readCall("pkg/a.ts", "call-1"))),
      step(fauxAssistantMessage("done")),
    ]);
    await s.prompt("go");

    expect(requests).toHaveLength(2);
    expect(countIn(requests[0]!, MARKER)).toBe(0);
    expect(countIn(requests[1]!, MARKER)).toBe(1);
    expect(rolesWith(requests[1]!, MARKER)).toEqual(["user"]);
    const toolResult = toolResultIndex(requests[1]!, "call-1");
    expect(toolResult).toBeGreaterThanOrEqual(0);
    expect(ruleMessageIndex(requests[1]!)).toBeGreaterThan(toolResult);

    const entries = injectedEntries(s);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.details).toMatchObject({
      rules: [".pi/rules/x.md"],
      toolName: "read",
      path: "pkg/a.ts",
      toolCallId: "call-1",
    });
  });

  it("injects nothing for a read outside the rule paths, while a matching read in the same session does", async () => {
    const s = await session([rulesDirectory]);
    faux.setResponses([
      step(toolUse(readCall("other/b.ts", "call-1"))),
      step(fauxAssistantMessage("done")),
    ]);
    await s.prompt("first");

    expect(requests).toHaveLength(2);
    expect(toolResultIndex(requests[1]!, "call-1")).toBeGreaterThanOrEqual(0);
    expect(countIn(requests[1]!, MARKER)).toBe(0);
    expect(injectedEntries(s)).toHaveLength(0);

    faux.setResponses([
      step(toolUse(readCall("pkg/a.ts", "call-2"))),
      step(fauxAssistantMessage("done")),
    ]);
    await s.prompt("second");

    expect(requests).toHaveLength(4);
    expect(countIn(requests[2]!, MARKER)).toBe(0);
    expect(countIn(requests[3]!, MARKER)).toBe(1);
    expect(injectedEntries(s)).toHaveLength(1);
  });

  it("injects once when two parallel reads match the same rule", async () => {
    const s = await session([rulesDirectory, orderProbe]);
    faux.setResponses([
      step(toolUse(readCall("pkg/a.ts", "call-1"), readCall("pkg/c.ts", "call-2"))),
      step(fauxAssistantMessage("done")),
    ]);
    await s.prompt("go");

    const firstResult = order.findIndex((entry) => entry.startsWith("tool_result:"));
    const secondStart = order.indexOf("tool_execution_start:call-2");
    expect(secondStart).toBeGreaterThanOrEqual(0);
    expect(firstResult).toBeGreaterThanOrEqual(0);
    expect(secondStart).toBeLessThan(firstResult);
    expect(order).toContain("tool_result:call-1");
    expect(order).toContain("tool_result:call-2");

    expect(requests).toHaveLength(2);
    expect(countIn(requests[1]!, MARKER)).toBe(1);
    const ruleMessage = ruleMessageIndex(requests[1]!);
    expect(ruleMessage).toBeGreaterThan(toolResultIndex(requests[1]!, "call-1"));
    expect(ruleMessage).toBeGreaterThan(toolResultIndex(requests[1]!, "call-2"));
    expect(injectedEntries(s)).toHaveLength(1);
  });

  it("does not add the body again when a later run in the same session reads a matching file", async () => {
    const s = await session([rulesDirectory]);
    faux.setResponses([
      step(toolUse(readCall("pkg/a.ts", "call-1"))),
      step(fauxAssistantMessage("done")),
    ]);
    await s.prompt("first");
    expect(countIn(requests[1]!, MARKER)).toBe(1);

    faux.setResponses([
      step(toolUse(readCall("pkg/a.ts", "call-2"))),
      step(fauxAssistantMessage("done")),
    ]);
    await s.prompt("second");

    expect(requests).toHaveLength(4);
    expect(countIn(requests[2]!, MARKER)).toBe(1);
    expect(toolResultIndex(requests[3]!, "call-2")).toBeGreaterThanOrEqual(0);
    expect(countIn(requests[3]!, MARKER)).toBe(1);
    expect(injectedEntries(s)).toHaveLength(1);
  });

  it("keeps the body in the system prompt only when the prompt names the file, and injects again in the next run", async () => {
    const s = await session([rulesDirectory]);
    faux.setResponses([
      step(toolUse(readCall("pkg/a.ts", "call-1"))),
      step(fauxAssistantMessage("done")),
    ]);
    await s.prompt("look at @pkg/a.ts");

    expect(requests).toHaveLength(2);
    expect(rolesWith(requests[0]!, MARKER)).toEqual(["system"]);
    expect(toolResultIndex(requests[1]!, "call-1")).toBeGreaterThanOrEqual(0);
    expect(countIn(requests[1]!, MARKER)).toBe(1);
    expect(rolesWith(requests[1]!, MARKER)).toEqual(["system"]);
    expect(injectedEntries(s)).toHaveLength(0);

    faux.setResponses([
      step(toolUse(readCall("pkg/a.ts", "call-2"))),
      step(fauxAssistantMessage("done")),
    ]);
    await s.prompt("read it again");

    expect(requests).toHaveLength(4);
    expect(countIn(requests[2]!, MARKER)).toBe(0);
    expect(countIn(requests[3]!, MARKER)).toBe(1);
    expect(rolesWith(requests[3]!, MARKER)).toEqual(["user"]);
    expect(injectedEntries(s)).toHaveLength(1);
  });

  describe("a run that continues because agent_end queued a message", () => {
    it("does not inject a rule that the system prompt already holds, in the read after the continuation", async () => {
      const s = await session([rulesDirectory, continueOnce]);
      faux.setResponses([
        step(fauxAssistantMessage("first pass")),
        step(toolUse(readCall("pkg/a.ts", "call-1"))),
        step(fauxAssistantMessage("done")),
      ]);
      await s.prompt("look at @pkg/a.ts");

      expect(faux.getPendingResponseCount()).toBe(0);
      expect(requests).toHaveLength(3);
      expect(countIn(requests[0]!, CONTINUE_MARKER)).toBe(0);
      expect(countIn(requests[1]!, CONTINUE_MARKER)).toBe(1);
      expect(toolResultIndex(requests[2]!, "call-1")).toBeGreaterThanOrEqual(0);
      for (const request of requests) {
        expect(countIn(request, MARKER)).toBe(1);
        expect(rolesWith(request, MARKER)).toEqual(["system"]);
      }
      expect(injectedEntries(s)).toHaveLength(0);
    });

    it("injects once after the continuation when the prompt names no path", async () => {
      const s = await session([rulesDirectory, continueOnce]);
      faux.setResponses([
        step(fauxAssistantMessage("first pass")),
        step(toolUse(readCall("pkg/a.ts", "call-1"))),
        step(fauxAssistantMessage("done")),
      ]);
      await s.prompt("carry on");

      expect(faux.getPendingResponseCount()).toBe(0);
      expect(requests).toHaveLength(3);
      expect(countIn(requests[1]!, CONTINUE_MARKER)).toBe(1);
      expect(countIn(requests[0]!, MARKER)).toBe(0);
      expect(countIn(requests[1]!, MARKER)).toBe(0);
      const toolResult = toolResultIndex(requests[2]!, "call-1");
      expect(toolResult).toBeGreaterThanOrEqual(0);
      expect(countIn(requests[2]!, MARKER)).toBe(1);
      expect(rolesWith(requests[2]!, MARKER)).toEqual(["user"]);
      expect(ruleMessageIndex(requests[2]!)).toBeGreaterThan(toolResult);
      expect(injectedEntries(s)).toHaveLength(1);
    });
  });
});

const PI_SRC = 'src=".pi/rules/x.md"';

describe("rules-directory reads .pi/rules (G2 additions)", () => {
  it("injects the .pi/rules rule after a matching read, with src .pi/rules/x.md", async () => {
    const s = await session([rulesDirectory]);
    faux.setResponses([
      step(toolUse(readCall("pkg/a.ts", "call-1"))),
      step(fauxAssistantMessage("done")),
    ]);
    await s.prompt("go");

    expect(requests).toHaveLength(2);
    expect(countIn(requests[0]!, MARKER)).toBe(0);
    expect(countIn(requests[1]!, MARKER)).toBe(1);
    expect(countIn(requests[1]!, PI_SRC)).toBe(1);
    expect(rolesWith(requests[1]!, MARKER)).toEqual(["user"]);
    const entries = injectedEntries(s);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.details.rules).toEqual([".pi/rules/x.md"]);
  });

  it("does not inject a .pi/rules rule when the project is untrusted (control: the same fixture is injected when trusted)", async () => {
    const untrusted = await session(
      [rulesDirectory],
      SettingsManager.create(cwd, agentDir, { projectTrusted: false }),
    );
    faux.setResponses([
      step(toolUse(readCall("pkg/a.ts", "call-1"))),
      step(fauxAssistantMessage("done")),
    ]);
    await untrusted.prompt("go");

    expect(requests).toHaveLength(2);
    expect(toolResultIndex(requests[1]!, "call-1")).toBeGreaterThanOrEqual(0);
    expect(countIn(requests[1]!, MARKER)).toBe(0);
    expect(injectedEntries(untrusted)).toHaveLength(0);

    requests = [];
    const trusted = await session(
      [rulesDirectory],
      SettingsManager.create(cwd, agentDir, { projectTrusted: true }),
    );
    faux.setResponses([
      step(toolUse(readCall("pkg/a.ts", "call-2"))),
      step(fauxAssistantMessage("done")),
    ]);
    await trusted.prompt("go");

    expect(requests).toHaveLength(2);
    expect(countIn(requests[1]!, MARKER)).toBe(1);
    expect(injectedEntries(trusted)).toHaveLength(1);
  });
});

describe("rules-directory reads .pi/rules in a child, by the parent's project trust (G2 additions)", () => {
  let savedOffline: string | undefined;

  beforeEach(() => {
    savedOffline = process.env.PI_OFFLINE;
    process.env.PI_OFFLINE = "1";
  });

  afterEach(() => {
    if (savedOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = savedOffline;
  });

  async function childRun(projectTrusted: boolean, toolCallId: string) {
    const services = await getChildServices(new Map<string, CachedServices>(), {
      cwd,
      systemPrompt: "",
      extensionFactories: [rulesDirectory],
      projectTrusted,
      lease: true,
    });
    services.modelRuntime.registerNativeProvider(faux.provider);
    const created = await createAgentSessionFromServices({
      services,
      model: faux.getModel(),
      sessionManager: SessionManager.inMemory(cwd),
    });
    const child = created.session;
    requests = [];
    faux.setResponses([
      step(toolUse(readCall("pkg/a.ts", toolCallId))),
      step(fauxAssistantMessage("done")),
    ]);
    await child.prompt("go");
    const observed = {
      requests: requests.length,
      toolResult: toolResultIndex(requests[1]!, toolCallId) >= 0,
      markerInSecondRequest: countIn(requests[1]!, MARKER),
      entries: injectedEntries(child).length,
    };
    await terminateChildSession(child, child.sessionId);
    releaseChildServices(services);
    return observed;
  }

  it("an untrusted child gets no .pi/rules rule (control: a trusted child gets it)", async () => {
    expect(await childRun(false, "call-1")).toEqual({
      requests: 2,
      toolResult: true,
      markerInSecondRequest: 0,
      entries: 0,
    });
    expect(await childRun(true, "call-2")).toEqual({
      requests: 2,
      toolResult: true,
      markerInSecondRequest: 1,
      entries: 1,
    });
  });
});

describe("rules-directory in two concurrent children on one cached services key", () => {
  let savedOffline: string | undefined;

  beforeEach(() => {
    savedOffline = process.env.PI_OFFLINE;
    process.env.PI_OFFLINE = "1";
  });

  afterEach(() => {
    if (savedOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = savedOffline;
  });

  async function child(services: CachedServices, provider: ReturnType<typeof fauxProvider>) {
    services.modelRuntime.registerNativeProvider(provider.provider);
    const created = await createAgentSessionFromServices({
      services,
      model: provider.getModel(),
      sessionManager: SessionManager.inMemory(cwd),
    });
    return created.session;
  }

  const sentRules = (spy: MockInstance) =>
    spy.mock.calls.filter(
      (call) => (call[0] as { customType?: string }).customType === "rules-directory",
    ).length;

  async function runPair(lease: boolean) {
    const cache = new Map<string, CachedServices>();
    const options = {
      cwd,
      systemPrompt: "",
      extensionFactories: [rulesDirectory],
      ...(lease ? { lease: true } : {}),
    };
    const fauxA = fauxProvider({ provider: "faux-a", api: "faux-a-api" });
    const fauxB = fauxProvider({ provider: "faux-b", api: "faux-b-api" });
    const servicesA = await getChildServices(cache, options);
    const a = await child(servicesA, fauxA);
    const servicesB = await getChildServices(cache, options);
    const b = await child(servicesB, fauxB);
    const sendA = vi.spyOn(a, "sendCustomMessage");
    const sendB = vi.spyOn(b, "sendCustomMessage");

    let enter!: () => void;
    let open!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    fauxB.setResponses([
      async () => {
        enter();
        await opened;
        return fauxAssistantMessage("b done");
      },
      fauxAssistantMessage("b follow"),
      fauxAssistantMessage("b follow"),
    ]);
    const runningB = b.prompt("hold");
    await entered;

    fauxA.setResponses([toolUse(readCall("pkg/a.ts", "call-1")), fauxAssistantMessage("done")]);
    await a.prompt("go");
    open();
    await runningB;

    const observed = {
      sameBundle: servicesA === servicesB,
      aSent: sentRules(sendA),
      bSent: sentRules(sendB),
      aEntries: injectedEntries(a).length,
    };
    await terminateChildSession(a, a.sessionId);
    await terminateChildSession(b, b.sessionId);
    if (lease) {
      releaseChildServices(servicesA);
      releaseChildServices(servicesB);
    }
    return observed;
  }

  it("with a lease, the rule matched by child A's read reaches A and not B", async () => {
    expect(await runPair(true)).toEqual({ sameBundle: false, aSent: 1, bSent: 0, aEntries: 1 });
  });

  it("control: without a lease the children share one runtime and the rule goes to B, the child bound last", async () => {
    expect(await runPair(false)).toMatchObject({ sameBundle: true, aSent: 0, bSent: 1 });
  });
});
