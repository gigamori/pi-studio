import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type MockInstance,
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  type CachedServices,
  getChildServices,
  releaseChildServices,
  terminateChildSession,
} from "@gigamori/pi-child-session-core";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import {
  SessionManager,
  createAgentSessionFromServices,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { createLineEndingsExtension } from "./line-endings.ts";
import { createWorktreeBindingExtension } from "./worktree-binding.ts";
import {
  makeFixture,
  removeTree,
  startRig,
  writeText,
  type Fixture,
  type Rig,
} from "./worktree-binding-test-support.ts";

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
const rigs: Rig[] = [];

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "line-endings-it-")));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_OFFLINE = "1";
});

afterAll(async () => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
  await removeTree(root);
});

afterEach(() => {
  for (const rig of rigs.splice(0)) rig.dispose();
});

function count(bytes: Buffer, byte: number): number {
  let n = 0;
  for (const value of bytes) if (value === byte) n++;
  return n;
}

function endings(file: string): { cr: number; lf: number; bareLf: number } {
  const bytes = readFileSync(file);
  let bareLf = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0a && (i === 0 || bytes[i - 1] !== 0x0d)) bareLf++;
  }
  return { cr: count(bytes, 0x0d), lf: count(bytes, 0x0a), bareLf };
}

const lfToCrlf: ExtensionFactory = (pi) => {
  pi.on("tool_call", (event) => {
    if (event.toolName !== "write") return undefined;
    const input = event.input as { content?: unknown };
    if (typeof input.content === "string") input.content = input.content.replace(/\r?\n/g, "\r\n");
    return undefined;
  });
};

async function writeOver(factories: ExtensionFactory[], name: string): Promise<string> {
  const file = join(cwd, name);
  writeFileSync(file, "one\r\ntwo\r\n");
  const rig = await startRig({ cwd, agentDir, factories, tools: ["write"] });
  rigs.push(rig);
  const outcome = await rig.call("write", { path: file, content: "one\ntwo\nthree\n" });
  expect(outcome.isError).toBe(false);
  expect(rig.errors).toEqual([]);
  return file;
}

describe("V1: a tool_call handler's rewrite of write's content reaches the bytes on disk", () => {
  it("writes CRLF over a CRLF file when a handler converts the content, and LF without one", async () => {
    const withHandler = endings(await writeOver([lfToCrlf], "with.txt"));
    expect(withHandler.lf).toBe(3);
    expect(withHandler.cr).toBe(withHandler.lf);
    expect(withHandler.bareLf).toBe(0);

    const without = endings(await writeOver([], "without.txt"));
    expect(without.cr).toBe(0);
    expect(without.lf).toBeGreaterThanOrEqual(1);
  }, 60_000);
});

type Line = { role: string; text: string; toolCallId?: string };
type Request = Line[];
type Reply = ReturnType<typeof fauxAssistantMessage>;

const NOTICE = "<line-endings trigger=";

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c: any) => (c?.type === "text" ? c.text : "")).join("");
}

function lineOf(message: any): Line {
  return {
    role: message.role,
    text: textOf(message.content),
    ...(typeof message.toolCallId === "string" ? { toolCallId: message.toolCallId } : {}),
  };
}

const toolUse = (...calls: Array<ReturnType<typeof fauxToolCall>>) =>
  fauxAssistantMessage(calls, { stopReason: "toolUse" });

const readCall = (path: string, id: string) => fauxToolCall("read", { path }, { id });

const writeCall = (path: string, content: string, id: string) =>
  fauxToolCall("write", { path, content }, { id });

const editCall = (path: string, oldText: string, newText: string, id: string) =>
  fauxToolCall("edit", { path, edits: [{ oldText, newText }] }, { id });

const noticeCount = (request: Request) =>
  request.reduce((total, line) => total + line.text.split(NOTICE).length - 1, 0);

const noticeIndex = (request: Request) => request.findIndex((line) => line.text.includes(NOTICE));

const resultIndex = (request: Request, toolCallId: string) =>
  request.findIndex((line) => line.role === "toolResult" && line.toolCallId === toolCallId);

function put(name: string, body: string): string {
  const file = join(cwd, name);
  writeFileSync(file, body);
  return file;
}

function bytesOf(file: string): string {
  return readFileSync(file).toString("latin1");
}

async function start(factories: ExtensionFactory[], tools: string[]): Promise<Rig> {
  const rig = await startRig({ cwd, agentDir, factories, tools });
  rigs.push(rig);
  return rig;
}

async function drive(rig: Rig, replies: Reply[], prompt = "go"): Promise<Request[]> {
  const requests: Request[] = [];
  rig.faux.setResponses(
    replies.map((reply) => (context: { messages: unknown[] }) => {
      requests.push(context.messages.map(lineOf));
      return reply;
    }),
  );
  await rig.session.prompt(prompt);
  expect(rig.errors).toEqual([]);
  return requests;
}

function announcements(rig: Rig): Array<{ path: string; eol: string; toolName: string }> {
  return rig.session.sessionManager
    .getEntries()
    .filter((entry: any) => entry.type === "custom_message" && entry.customType === "line-endings")
    .map((entry: any) => entry.details);
}

describe("line-endings extension in a pi session: write conversion", () => {
  it("converts a write over a CRLF file to CRLF and over an LF file to LF, and leaves a new file alone", async () => {
    const crlf = put("conv-crlf.txt", "a\r\nb\r\n");
    const lf = put("conv-lf.txt", "a\nb\n");
    const fresh = join(cwd, "conv-new.txt");
    const rig = await start([createLineEndingsExtension()], ["write"]);

    expect((await rig.call("write", { path: crlf, content: "x\ny\n" })).isError).toBe(false);
    expect((await rig.call("write", { path: lf, content: "x\r\ny\r\n" })).isError).toBe(false);
    expect((await rig.call("write", { path: fresh, content: "x\ny\r\nz\n" })).isError).toBe(false);

    expect(bytesOf(crlf)).toBe("x\r\ny\r\n");
    expect(bytesOf(lf)).toBe("x\ny\n");
    expect(bytesOf(fresh)).toBe("x\ny\r\nz\n");
    expect(rig.errors).toEqual([]);
  }, 60_000);

  it("control: without the extension the same writes land as given", async () => {
    const crlf = put("conv-ctl-crlf.txt", "a\r\nb\r\n");
    const lf = put("conv-ctl-lf.txt", "a\nb\n");
    const rig = await start([], ["write"]);

    await rig.call("write", { path: crlf, content: "x\ny\n" });
    await rig.call("write", { path: lf, content: "x\r\ny\r\n" });

    expect(bytesOf(crlf)).toBe("x\ny\n");
    expect(bytesOf(lf)).toBe("x\r\ny\r\n");
  }, 60_000);
});

describe("line-endings extension in a pi session: when the announcement arrives", () => {
  it("reaches the model after the results of a read and an edit sent in one message, not before them", async () => {
    const file = put("timing-same.txt", "one\r\ntwo\r\n");
    const rig = await start([createLineEndingsExtension()], ["read", "edit"]);

    const requests = await drive(rig, [
      toolUse(readCall(file, "r1"), editCall(file, "two", "2", "e1")),
      fauxAssistantMessage("done"),
    ]);

    expect(requests).toHaveLength(2);
    expect(noticeCount(requests[0]!)).toBe(0);
    expect(noticeCount(requests[1]!)).toBe(1);
    const at = noticeIndex(requests[1]!);
    expect(at).toBeGreaterThan(resultIndex(requests[1]!, "r1"));
    expect(at).toBeGreaterThan(resultIndex(requests[1]!, "e1"));
    expect(bytesOf(file)).toBe("one\r\n2\r\n");
    expect(announcements(rig)).toHaveLength(1);
    expect(announcements(rig)[0]).toMatchObject({ eol: "crlf" });
  }, 60_000);

  it("control: the same read and edit of an LF file announce nothing", async () => {
    const file = put("timing-same-lf.txt", "one\ntwo\n");
    const rig = await start([createLineEndingsExtension()], ["read", "edit"]);

    const requests = await drive(rig, [
      toolUse(readCall(file, "r1"), editCall(file, "two", "2", "e1")),
      fauxAssistantMessage("done"),
    ]);

    expect(requests).toHaveLength(2);
    expect(resultIndex(requests[1]!, "e1")).toBeGreaterThanOrEqual(0);
    expect(noticeCount(requests[1]!)).toBe(0);
    expect(bytesOf(file)).toBe("one\n2\n");
    expect(announcements(rig)).toHaveLength(0);
  }, 60_000);

  it("is in the context for the next turn's edit, is not repeated for that file, and comes again for another CRLF file", async () => {
    const first = put("timing-turns-a.txt", "one\r\ntwo\r\n");
    const second = put("timing-turns-b.txt", "uno\r\ndos\r\n");
    const rig = await start([createLineEndingsExtension()], ["read", "edit"]);

    const requests = await drive(rig, [
      toolUse(readCall(first, "r1")),
      toolUse(editCall(first, "two", "2", "e1")),
      toolUse(readCall(second, "r2")),
      fauxAssistantMessage("done"),
    ]);

    expect(requests).toHaveLength(4);
    expect(noticeCount(requests[0]!)).toBe(0);
    expect(noticeCount(requests[1]!)).toBe(1);
    expect(noticeCount(requests[2]!)).toBe(1);
    expect(noticeCount(requests[3]!)).toBe(2);
    expect(announcements(rig).map((entry) => entry.path)).toEqual([
      "timing-turns-a.txt",
      "timing-turns-b.txt",
    ]);

    const again = await drive(rig, [
      toolUse(editCall(first, "one", "1", "e2")),
      fauxAssistantMessage("done"),
    ]);
    expect(noticeCount(again[1]!)).toBe(2);
    expect(announcements(rig)).toHaveLength(2);
    expect(bytesOf(first)).toBe("1\r\n2\r\n");
  }, 60_000);
});

describe("line-endings extension in a pi session: parallel writes", () => {
  it("converts each of two parallel writes to its own file's endings and announces each file once", async () => {
    const one = put("par-one.txt", "a\r\nb\r\n");
    const two = put("par-two.txt", "a\r\nb\r\n");
    const lf = put("par-lf.txt", "a\nb\n");
    const rig = await start([createLineEndingsExtension()], ["write"]);

    const requests = await drive(rig, [
      toolUse(
        writeCall(one, "1\n2\n", "w1"),
        writeCall(two, "3\n4\n", "w2"),
        writeCall(lf, "5\r\n6\r\n", "w3"),
      ),
      fauxAssistantMessage("done"),
    ]);

    expect(bytesOf(one)).toBe("1\r\n2\r\n");
    expect(bytesOf(two)).toBe("3\r\n4\r\n");
    expect(bytesOf(lf)).toBe("5\n6\n");
    expect(noticeCount(requests[1]!)).toBe(2);
    expect(
      announcements(rig)
        .map((entry) => entry.path)
        .sort(),
    ).toEqual(["par-one.txt", "par-two.txt"]);
  }, 60_000);

  it("control: without the extension the same parallel writes land as given and nothing is announced", async () => {
    const one = put("par-ctl-one.txt", "a\r\nb\r\n");
    const two = put("par-ctl-two.txt", "a\r\nb\r\n");
    const rig = await start([], ["write"]);

    const requests = await drive(rig, [
      toolUse(writeCall(one, "1\n2\n", "w1"), writeCall(two, "3\n4\n", "w2")),
      fauxAssistantMessage("done"),
    ]);

    expect(bytesOf(one)).toBe("1\n2\n");
    expect(bytesOf(two)).toBe("3\n4\n");
    expect(noticeCount(requests[1]!)).toBe(0);
  }, 60_000);

  it("keeps CRLF when two parallel writes target the same CRLF file, and announces it once", async () => {
    const file = put("par-same.txt", "a\r\nb\r\n");
    const rig = await start([createLineEndingsExtension()], ["write"]);

    const requests = await drive(rig, [
      toolUse(writeCall(file, "1\n2\n", "w1"), writeCall(file, "3\n4\n", "w2")),
      fauxAssistantMessage("done"),
    ]);

    const bytes = readFileSync(file);
    const text = bytes.toString("latin1");
    expect(text === "1\r\n2\r\n" || text === "3\r\n4\r\n").toBe(true);
    expect(noticeCount(requests[1]!)).toBe(1);
    expect(announcements(rig)).toHaveLength(1);
  }, 60_000);
});

describe("line-endings extension next to worktree-binding", () => {
  let fx: Fixture;

  beforeAll(() => {
    fx = makeFixture("line-endings-wt-");
    writeText(join(fx.b, "wt-crlf.txt"), "a\r\nb\r\n");
    writeText(join(fx.main, "wt-crlf.txt"), "a\nb\n");
  }, 60_000);

  afterAll(async () => {
    await removeTree(fx.root);
  });

  async function bound(factories: ExtensionFactory[]): Promise<Rig> {
    const rig = await startRig({
      cwd: fx.root,
      agentDir,
      factories,
      tools: ["write"],
      binding: { root: fx.b, commonDir: fx.commonDir },
    });
    rigs.push(rig);
    return rig;
  }

  it("follows a path the binding redirected: the bound worktree's file decides the endings", async () => {
    const rig = await bound([
      createWorktreeBindingExtension({ context: "main" }),
      createLineEndingsExtension(),
    ]);

    const outcome = await rig.call("write", {
      path: join(fx.main, "wt-crlf.txt"),
      content: "x\ny\n",
    });

    expect(outcome.isError).toBe(false);
    expect(bytesOf(join(fx.b, "wt-crlf.txt"))).toBe("x\r\ny\r\n");
    expect(bytesOf(join(fx.main, "wt-crlf.txt"))).toBe("a\nb\n");
    expect(announcements(rig)).toMatchObject([
      { path: "wt/b/wt-crlf.txt", eol: "crlf", toolName: "write" },
    ]);
  }, 60_000);

  it("control: registered before the binding it reads the unredirected path, so the main checkout's LF file decides", async () => {
    writeText(join(fx.b, "wt-crlf.txt"), "a\r\nb\r\n");
    const rig = await bound([
      createLineEndingsExtension(),
      createWorktreeBindingExtension({ context: "main" }),
    ]);

    const outcome = await rig.call("write", {
      path: join(fx.main, "wt-crlf.txt"),
      content: "x\ny\n",
    });

    expect(outcome.isError).toBe(false);
    expect(bytesOf(join(fx.b, "wt-crlf.txt"))).toBe("x\ny\n");
    expect(announcements(rig)).toHaveLength(0);
  }, 60_000);
});

describe("line-endings extension in child sessions", () => {
  async function child(
    services: CachedServices,
    provider: ReturnType<typeof fauxProvider>,
    tools: string[],
  ) {
    services.modelRuntime.registerNativeProvider(provider.provider);
    const created = await createAgentSessionFromServices({
      services,
      model: provider.getModel(),
      sessionManager: SessionManager.inMemory(cwd),
      tools,
    });
    return created.session;
  }

  const sent = (spy: MockInstance) =>
    spy.mock.calls.filter(
      (call) => (call[0] as { customType?: string }).customType === "line-endings",
    ).length;

  async function writingChild(factories: ExtensionFactory[], file: string) {
    const provider = fauxProvider({ provider: "faux-w", api: "faux-w-api" });
    const services = await getChildServices(new Map<string, CachedServices>(), {
      cwd,
      systemPrompt: "",
      extensionFactories: factories,
      lease: true,
    });
    const session = await child(services, provider, ["write"]);
    provider.setResponses([toolUse(writeCall(file, "x\ny\n", "c1")), fauxAssistantMessage("done")]);
    await session.prompt("go");
    const entries = session.sessionManager
      .getEntries()
      .filter(
        (entry: any) => entry.type === "custom_message" && entry.customType === "line-endings",
      );
    await terminateChildSession(session, session.sessionId);
    releaseChildServices(services);
    return entries.length;
  }

  it("a child converts a write over a CRLF file and announces it (control: a child without the extension writes LF)", async () => {
    const withIt = put("child-with.txt", "a\r\nb\r\n");
    expect(await writingChild([createLineEndingsExtension()], withIt)).toBe(1);
    expect(bytesOf(withIt)).toBe("x\r\ny\r\n");

    const without = put("child-without.txt", "a\r\nb\r\n");
    expect(await writingChild([], without)).toBe(0);
    expect(bytesOf(without)).toBe("x\ny\n");
  }, 60_000);

  async function runPair(lease: boolean) {
    const file = put(lease ? "pair-lease.txt" : "pair-shared.txt", "a\r\nb\r\n");
    const cache = new Map<string, CachedServices>();
    const options = {
      cwd,
      systemPrompt: "",
      extensionFactories: [createLineEndingsExtension()],
      ...(lease ? { lease: true } : {}),
    };
    const fauxA = fauxProvider({ provider: "faux-a", api: "faux-a-api" });
    const fauxB = fauxProvider({ provider: "faux-b", api: "faux-b-api" });
    const servicesA = await getChildServices(cache, options);
    const a = await child(servicesA, fauxA, ["read"]);
    const servicesB = await getChildServices(cache, options);
    const b = await child(servicesB, fauxB, ["read"]);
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

    fauxA.setResponses([toolUse(readCall(file, "call-1")), fauxAssistantMessage("done")]);
    await a.prompt("go");
    open();
    await runningB;

    const observed = {
      sameBundle: servicesA === servicesB,
      aSent: sent(sendA),
      bSent: sent(sendB),
    };
    await terminateChildSession(a, a.sessionId);
    await terminateChildSession(b, b.sessionId);
    if (lease) {
      releaseChildServices(servicesA);
      releaseChildServices(servicesB);
    }
    return observed;
  }

  it("with a lease, the announcement of child A's read reaches A and not the parallel child B", async () => {
    expect(await runPair(true)).toEqual({ sameBundle: false, aSent: 1, bSent: 0 });
  }, 60_000);

  it("control: without a lease the two children share one bundle and the announcement goes to B, the child bound last", async () => {
    expect(await runPair(false)).toMatchObject({ sameBundle: true, aSent: 0, bSent: 1 });
  }, 60_000);
});
