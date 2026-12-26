import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CachedServices,
  buildCatalog,
  getChildServices,
  releaseChildServices,
  selectExtensions,
  terminateChildSession,
} from "@gigamori/pi-child-session-core";
import {
  InMemoryCredentialStore,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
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

await import("../vscode-platform.ts");
const { createEnvPreambleExtension } = await import("./env-preamble.ts");
const { getChildExtensionEntries } = await import("./index.ts");
const { FactsCache } = await import("../env-facts/index.ts");

type Line = { role: string; text: string };
type Request = Line[];

const ROW = "local:line-endings";
const DEFAULT_BODY_MARKER = "Read these facts instead of falling back on training-data defaults";
const USER_MARKER = "USER-ENV-MARKER-7c2e41";
const TAGGED_WITH_OLD_LINE = `# Notes\n\n<pi-studio-env id="env">\n${USER_MARKER}\n- core.autocrlf=true: files are checked out as CRLF.\n</pi-studio-env>\n`;

let root: string;
let cwd: string;
let agentDir: string;
let savedAgentDir: string | undefined;
let savedOffline: string | undefined;
let faux: ReturnType<typeof fauxProvider>;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "line-endings-reg-it-")));
  cwd = join(root, "project");
  agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  savedOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_OFFLINE = "1";
  faux = fauxProvider({ provider: "faux" });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
  rmSync(root, { recursive: true, force: true });
});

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

const systemText = (request: Request) =>
  request
    .filter((line) => line.role === "system")
    .map((line) => line.text)
    .join("\n");

async function firstRequest(session: { prompt(text: string): Promise<void> }): Promise<Request> {
  const requests: Request[] = [];
  faux.setResponses([
    (context: { messages: unknown[] }) => {
      requests.push(context.messages.map(lineOf));
      return fauxAssistantMessage("done");
    },
  ]);
  await session.prompt("go");
  expect(requests).toHaveLength(1);
  return requests[0]!;
}

describe("D2: the child selection with the real registration rows", () => {
  const select = (declared: string[] | undefined, mandatoryOnly = false) => {
    const entries = getChildExtensionEntries({ sessionCwd: cwd });
    const catalog = buildCatalog(mandatoryOnly ? entries.filter((e) => e.mandatory) : entries);
    return {
      entries,
      selection: selectExtensions(catalog, declared, {
        defaultAll: true,
        warn: () => undefined,
      }),
    };
  };

  it("a subagent that declares no extensions, one that names others, and a side child all get the row", () => {
    for (const declared of [[], ["local:handoff"], undefined]) {
      const { selection } = select(declared, declared === undefined);
      expect(selection.ids).toContain(ROW);
      expect(selection.factories.filter((entry) => entry.name === ROW)).toHaveLength(1);
    }
  });

  it("control: a row that is not mandatory is left out of a child that declares no extensions, and the line-endings row would be too if it were not mandatory", () => {
    const { entries, selection } = select([]);
    const optional = entries.filter((e) => !e.mandatory && e.factory);
    expect(optional.length).toBeGreaterThan(0);
    for (const entry of optional) expect(selection.ids).not.toContain(entry.id);

    const demoted = entries.map((e) => (e.id === ROW ? { ...e, mandatory: false } : e));
    const without = selectExtensions(buildCatalog(demoted), [], {
      defaultAll: true,
      warn: () => undefined,
    });
    expect(without.ids).not.toContain(ROW);
  });

  async function childWrites(declared: string[], mandatory: boolean, file: string) {
    const entries = getChildExtensionEntries({ sessionCwd: cwd }).map((e) =>
      e.id === ROW ? { ...e, mandatory } : e,
    );
    const selection = selectExtensions(buildCatalog(entries), declared, {
      defaultAll: true,
      warn: () => undefined,
    });
    const rows = selection.factories.filter((entry) => entry.name === ROW);
    const services: CachedServices = await getChildServices(new Map(), {
      cwd,
      systemPrompt: "",
      extensionIds: rows.map((entry) => entry.name),
      extensionFactories: rows,
      projectTrusted: true,
      lease: true,
    });
    services.modelRuntime.registerNativeProvider(faux.provider);
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: SessionManager.inMemory(cwd),
      model: faux.getModel(),
      tools: ["write"],
    });
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("write", { path: file, content: "x\ny\n" }, { id: "w1" })],
        {
          stopReason: "toolUse",
        },
      ),
      fauxAssistantMessage("done"),
    ]);
    await session.prompt("go");
    await terminateChildSession(session, session.sessionId);
    releaseChildServices(services);
    return rows.length;
  }

  it("a child built from the selection of a declaration with no extensions writes CRLF over a CRLF file; control: the same child without the mandatory flag writes LF", async () => {
    const withRow = join(cwd, "d2-with.txt");
    writeFileSync(withRow, "a\r\nb\r\n");
    expect(await childWrites([], true, withRow)).toBe(1);
    expect(readFileSync(withRow, "latin1")).toBe("x\r\ny\r\n");

    const withoutRow = join(cwd, "d2-without.txt");
    writeFileSync(withoutRow, "a\r\nb\r\n");
    expect(await childWrites([], false, withoutRow)).toBe(0);
    expect(readFileSync(withoutRow, "latin1")).toBe("x\ny\n");
  }, 60_000);
});

describe("the env system prompt no longer carries the line endings fact", () => {
  function preamble(calls: string[][]): ExtensionFactory {
    return createEnvPreambleExtension({
      deps: {
        run: async (command: string, args: string[]) => {
          calls.push([command, ...args]);
          return { kind: "exit", code: 0, stdout: "true\n" };
        },
        stat: async () => ({ dev: 1n, ino: 5n }),
      },
      cache: new FactsCache(),
      platform: "win32",
      agentDir,
    });
  }

  async function parent(factories: ExtensionFactory[]) {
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
      resourceLoaderOptions: {
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        extensionFactories: factories,
      },
    });
    const created = await createAgentSessionFromServices({
      services,
      sessionManager: SessionManager.inMemory(cwd),
      model: faux.getModel(),
    });
    return created.session;
  }

  async function child(factories: ExtensionFactory[]) {
    const services: CachedServices = await getChildServices(new Map(), {
      cwd,
      systemPrompt: "",
      extensionIds: ["local:env-preamble"],
      extensionFactories: factories,
      projectTrusted: true,
    });
    services.modelRuntime.registerNativeProvider(faux.provider);
    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: SessionManager.inMemory(cwd),
      model: faux.getModel(),
    });
    cleanups.push(() => terminateChildSession(session));
    return session;
  }

  const mentionsLineEndings = (text: string) => /autocrlf|crlf/i.test(text);

  it("the default body for a parent and a child has no autocrlf or CRLF line and starts no git, while it still carries the other facts", async () => {
    const parentCalls: string[][] = [];
    const parentSystem = systemText(await firstRequest(await parent([preamble(parentCalls)])));
    const childCalls: string[][] = [];
    const childSystem = systemText(await firstRequest(await child([preamble(childCalls)])));

    for (const [system, calls] of [
      [parentSystem, parentCalls],
      [childSystem, childCalls],
    ] as const) {
      expect(system).toContain(DEFAULT_BODY_MARKER);
      expect(system).toContain("## platform");
      expect(system).toContain("case-insensitive");
      expect(mentionsLineEndings(system)).toBe(false);
      expect(calls.some((call) => call[0] === "git" || call.includes("autocrlf"))).toBe(false);
    }
  }, 60_000);

  it("control: the same matcher finds a core.autocrlf line the user put in the env block of AGENTS.md", async () => {
    writeFileSync(join(agentDir, "AGENTS.md"), TAGGED_WITH_OLD_LINE);
    const system = systemText(await firstRequest(await parent([preamble([])])));

    expect(system).toContain(USER_MARKER);
    expect(mentionsLineEndings(system)).toBe(true);
    expect(system).not.toContain(DEFAULT_BODY_MARKER);
  }, 60_000);
});
